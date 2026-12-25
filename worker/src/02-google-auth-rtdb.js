// Lấy access token Google bằng Service Account, gọi Firebase RTDB / Identity Toolkit.
// Phần của Cloudflare Worker Gateway (worker/src/index.js là điểm vào). wrangler deploy thẳng từ worker/src/index.js; build.py gom bản worker/hni23-gateway.js (không commit) cho unit test.
import { DEFAULT_FIREBASE_DB_URL, getFetch, getNowMs, getProjectId, GOOGLE_TOKEN_URL, IDKIT_BASE, OAUTH_SCOPES, tokenCache } from "./01-config-http.js";

function base64UrlEncodeBytes(bytes) {
  let bin = "";
  for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
  return btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}

function base64UrlEncodeStr(str) {
  return base64UrlEncodeBytes(new TextEncoder().encode(str));
}

function pemToArrayBuffer(pem) {
  const cleaned = String(pem || "")
    .replace(/\\n/g, "\n")
    .replace(/-----BEGIN [^-]+-----/g, "")
    .replace(/-----END [^-]+-----/g, "")
    .replace(/\s+/g, "");
  const bin = atob(cleaned);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out.buffer;
}

async function importServiceAccountKey(pem) {
  const der = pemToArrayBuffer(pem);
  return crypto.subtle.importKey(
    "pkcs8",
    der,
    { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" },
    false,
    ["sign"]
  );
}

/**
 * @param {WorkerEnv} env
 * @param {WorkerDeps} [deps]
 */
export async function getGoogleAccessToken(env, deps) {
  const projectId = getProjectId(env);
  const clientEmail = String((env && env.FIREBASE_CLIENT_EMAIL) || "").trim();
  const privateKeyPem = String((env && env.FIREBASE_PRIVATE_KEY) || "").trim();
  if (!projectId || !clientEmail || !privateKeyPem) {
    const err = new Error("Thiếu cấu hình Service Account (FIREBASE_CLIENT_EMAIL / FIREBASE_PRIVATE_KEY) trên Worker.");
    err.status = 500;
    err.code = "WORKER_MISCONFIGURED";
    throw err;
  }

  const keyHashBuf = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(privateKeyPem));
  const keyFingerprint = Array.from(new Uint8Array(keyHashBuf), b => b.toString(16).padStart(2, "0")).join("");
  const cacheKey = `${projectId}:${clientEmail}:${keyFingerprint}`;
  const nowSec = Math.floor(getNowMs(deps) / 1000);
  const cached = tokenCache.get(cacheKey);
  if (cached && cached.accessToken && cached.expSec > nowSec + 120) {
    return cached.accessToken;
  }

  const headerB64 = base64UrlEncodeStr(JSON.stringify({ alg: "RS256", typ: "JWT" }));
  const claimB64 = base64UrlEncodeStr(JSON.stringify({
    iss: clientEmail,
    scope: OAUTH_SCOPES,
    aud: GOOGLE_TOKEN_URL,
    iat: nowSec,
    exp: nowSec + 3600
  }));
  const signingInput = `${headerB64}.${claimB64}`;
  const key = await importServiceAccountKey(privateKeyPem);
  const sigBuf = await crypto.subtle.sign(
    { name: "RSASSA-PKCS1-v1_5" },
    key,
    new TextEncoder().encode(signingInput)
  );
  const assertion = `${signingInput}.${base64UrlEncodeBytes(new Uint8Array(sigBuf))}`;

  const fetchImpl = getFetch(deps);
  const body = `grant_type=${encodeURIComponent("urn:ietf:params:oauth:grant-type:jwt-bearer")}&assertion=${encodeURIComponent(assertion)}`;
  const res = await fetchImpl(GOOGLE_TOKEN_URL, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok || !data.access_token) {
    const err = new Error(`Không lấy được Google OAuth2 Access Token (${data.error_description || data.error || res.status}).`);
    err.status = 502;
    err.code = "GOOGLE_OAUTH_FAILED";
    throw err;
  }
  const expiresIn = Math.max(300, Number(data.expires_in) || 3600);
  if (tokenCache.size >= 32) {
    for (const [k, v] of tokenCache) {
      if (!v || v.expSec <= nowSec + 120) tokenCache.delete(k);
    }
    if (tokenCache.size >= 32) {
      const oldest = tokenCache.keys().next().value;
      if (oldest !== undefined) tokenCache.delete(oldest);
    }
  }
  tokenCache.set(cacheKey, { accessToken: data.access_token, expSec: nowSec + expiresIn });
  return data.access_token;
}

/** @param {WorkerEnv} [env] */
export function getDbBaseUrl(env) {
  return String((env && env.FIREBASE_DB_URL) || DEFAULT_FIREBASE_DB_URL).trim().replace(/\/+$/, "");
}

/**
 * @param {WorkerEnv} env
 * @param {string} accessToken
 * @param {string} path
 * @param {any} [opts]
 * @param {WorkerDeps} [deps]
 */
export async function rtdbRequestWithMeta(env, accessToken, path, opts, deps) {
  const dbBase = getDbBaseUrl(env);
  if (!dbBase) {
    const err = new Error("Thiếu FIREBASE_DB_URL trên Worker.");
    err.status = 500;
    err.code = "WORKER_MISCONFIGURED";
    throw err;
  }
  const cleanPath = String(path || "").replace(/^\/+/, "");
  const query = opts && opts.shallow ? "?shallow=true&" : "?";
  const url = `${dbBase}/${cleanPath}.json${query}access_token=${encodeURIComponent(accessToken)}`;
  const fetchImpl = getFetch(deps);
  const method = (opts && opts.method) || "GET";
  const fetchOpts = { method, headers: {} };
  if (opts && opts.etag === true) {
    fetchOpts.headers["X-Firebase-ETag"] = "true";
  }
  if (opts && opts.ifMatch !== undefined && opts.ifMatch !== null && opts.ifMatch !== "") {
    fetchOpts.headers["If-Match"] = String(opts.ifMatch);
  }
  if (opts && Object.prototype.hasOwnProperty.call(opts, "body")) {
    fetchOpts.headers["Content-Type"] = "application/json";
    fetchOpts.body = JSON.stringify(opts.body);
  }
  const res = await fetchImpl(url, fetchOpts);
  let badBody = false;
  const data = await res.json().catch(() => { badBody = true; return null; });
  if (res.ok && badBody && method === "GET") {
    // V27.2: đường truyền đứt giữa chừng không được coi là "không có dữ liệu", nếu không báo cáo ra 0 đ và bản sao lưu thiếu tháng.
    const err = new Error(`RTDB GET ${cleanPath}: nội dung trả về bị đứt giữa chừng`);
    err.status = 502;
    err.code = "RTDB_BAD_BODY";
    throw err;
  }
  if (!res.ok) {
    const err = new Error((data && data.error) || `RTDB ${method} ${cleanPath} lỗi (${res.status})`);
    err.status = res.status >= 400 ? res.status : 502;
    err.code = res.status === 412 ? "RTDB_ETAG_MISMATCH" : "RTDB_ERROR";
    throw err;
  }
  const etag = (res.headers && typeof res.headers.get === "function") ? String(res.headers.get("ETag") || "") : "";
  return { data, etag };
}

/**
 * @param {WorkerEnv} env
 * @param {string} accessToken
 * @param {string} path
 * @param {unknown} [opts]
 * @param {WorkerDeps} [deps]
 */
export async function rtdbRequest(env, accessToken, path, opts, deps) {
  const { data } = await rtdbRequestWithMeta(env, accessToken, path, opts, deps);
  return data;
}

/**
 * @param {WorkerEnv} env
 * @param {string} accessToken
 * @param {string} path
 * @param {(cur: any, meta?: unknown) => unknown} updateFn
 * @param {WorkerDeps} [deps]
 * @param {number} [maxRetries]
 * @param {{ data: unknown, etag: string } | null} [initialMeta]
 */
export async function rtdbCasUpdate(env, accessToken, path, updateFn, deps, maxRetries = 6, initialMeta = null) {
  const attempts = Math.max(1, Number(maxRetries) || 6);
  for (let i = 0; i < attempts; i++) {
    const meta = (i === 0 && initialMeta) ? initialMeta : await rtdbRequestWithMeta(env, accessToken, path, { etag: true }, deps);
    const next = updateFn(meta.data, meta);
    if (next === undefined) {
      return { committed: false, aborted: true, value: meta.data };
    }
    const writeOpts = next === null
      ? { method: "DELETE", ...(meta.etag ? { ifMatch: meta.etag, etag: true } : {}) }
      : { method: "PUT", body: next, ...(meta.etag ? { ifMatch: meta.etag, etag: true } : {}) };
    try {
      const putRes = await rtdbRequestWithMeta(env, accessToken, path, writeOpts, deps);
      return { committed: true, value: next, etag: putRes.etag };
    } catch (e) {
      if (e && (e.status === 412 || e.code === "RTDB_ETAG_MISMATCH")) continue;
      throw e;
    }
  }
  return { committed: false, conflict: true };
}

/**
 * @param {WorkerEnv} env
 * @param {string} accessToken
 * @param {string} suffixPath
 * @param {unknown} bodyObj
 * @param {WorkerDeps} [deps]
 */
export async function idkitRequest(env, accessToken, suffixPath, bodyObj, deps) {
  const projectId = getProjectId(env);
  const url = `${IDKIT_BASE}/projects/${encodeURIComponent(projectId)}/${suffixPath.replace(/^\/+/, "")}`;
  const fetchImpl = getFetch(deps);
  const res = await fetchImpl(url, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "Authorization": `Bearer ${accessToken}`
    },
    body: JSON.stringify(bodyObj || {})
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const msg = (data && data.error && data.error.message) || `Identity Toolkit HTTP ${res.status}`;
    const err = new Error(msg);
    err.status = res.status;
    err.idkitMessage = msg;
    throw err;
  }
  return data;
}

export function unwrapRtdbPayload(node) {
  if (!node) return null;
  if (typeof node === "object" && typeof node.payload === "string") {
    try {
      const parsed = JSON.parse(node.payload);
      if (parsed && typeof parsed === "object") return parsed;
    } catch { /* payload hỏng: rơi xuống trả node gốc */ }
  }
  return node;
}

export function extractRoleString(roleRec) {
  if (typeof roleRec === "string") return roleRec.trim().toLowerCase();
  if (roleRec && typeof roleRec === "object") return String(roleRec.role || "").trim().toLowerCase();
  return "";
}
