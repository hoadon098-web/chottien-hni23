/**
 * HNI23 Cloudflare Worker Gateway (V20.2)
 * Zero-dependency ES Module — runs on Cloudflare Workers & Node 22 tests.
 *
 * Tính năng:
 *  1) GET  /api/health                — Kiểm tra trạng thái Worker & cấu hình kênh.
 *  2) POST /api/admin/create-user     — Tạo tài khoản Firebase Auth không cần mở Console (chỉ Admin store).
 *  3) POST /api/admin/reset-password  — Đặt lại mật khẩu trực tiếp theo UID/email + cờ mustChangePw (chỉ Admin store).
 *  4) POST /api/notify                — Gửi thông báo Telegram / Zalo OA / Zalo Webhook có chống gửi trùng (dedupeKey).
 *     POST /api/admin/telegram-webhook — Bật lệnh tra cứu trong Telegram (/menu bảng nút, /nv, /ngay, /chuachot, /lech, /tongthang).
 *     POST /api/telegram/webhook/<id>  — Telegram gửi lệnh tới đây (kiểm tra secret_token + Chat ID được phép).
 *  5) POST /api/auth/resolve-alias    — Tra cứu khóa bí danh đăng nhập có giới hạn tần suất & xác thực App Check tùy chọn.
 *  6) scheduled() Cron Trigger        — Tự động tổng kết cuối ngày theo giờ Việt Nam (UTC+7) kèm ghi chú & lý do NV,
 *                                       tổng kết Ca 1 lúc 16:00 cho NV chưa xác nhận chốt tiền,
 *                                       và sao lưu theo tháng lên R2 mỗi đêm (khi có binding BACKUP_BUCKET).
 */
// FILE TỰ SINH — đừng sửa tay. Sửa trong worker/src/ rồi chạy: python3 build.py


// worker/src/01-config-http.js
var GOOGLE_TOKEN_URL = "https://oauth2.googleapis.com/token";
var IDKIT_BASE = "https://identitytoolkit.googleapis.com/v1";
var OAUTH_SCOPES = [
  "https://www.googleapis.com/auth/identitytoolkit",
  "https://www.googleapis.com/auth/firebase.database",
  "https://www.googleapis.com/auth/userinfo.email"
].join(" ");
var DEFAULT_FIREBASE_PROJECT_ID = "chot-tien-hni23";
var DEFAULT_FIREBASE_DB_URL = "https://chot-tien-hni23-default-rtdb.asia-southeast1.firebasedatabase.app";
var DEFAULT_STORE_ID_FALLBACK = "HNI23";
var DEFAULT_EOD_HOUR_VN = 22;
var DEFAULT_EOD_MINUTE_VN = 30;
var DEFAULT_REMIND_HOUR_VN = 16;
var DEFAULT_REMIND_MINUTE_VN = 0;
var DEFAULT_BACKUP_HOUR_VN = 3;
var DEFAULT_BACKUP_KEEP_DAYS = 30;
var BACKUP_PREFIX = "hni23-backup";
var MIN_PASSWORD_LEN = 6;
var DENOMS = [5e5, 2e5, 1e5, 5e4, 2e4, 1e4, 5e3, 2e3, 1e3];
var tokenCache = /* @__PURE__ */ new Map();
function getProjectId(env) {
  return String(env && env.FIREBASE_PROJECT_ID || DEFAULT_FIREBASE_PROJECT_ID).trim();
}
function clearTokenCacheForTest() {
  tokenCache.clear();
}
function getFetch(deps) {
  return deps && typeof deps.fetch === "function" ? deps.fetch : globalThis.fetch;
}
function getNowMs(deps) {
  return deps && typeof deps.now === "function" ? deps.now() : Date.now();
}
function sanitizeStoreId(raw) {
  const s = String(raw || "").trim();
  return /^[a-zA-Z0-9_-]{1,64}$/.test(s) ? s : "";
}
function sanitizeSafeKey(raw) {
  const s = String(raw || "").trim();
  if (!s) return "";
  return s.replace(/[^a-zA-Z0-9_.:-]/g, "_").slice(0, 120);
}
function isValidEmail(email) {
  const s = String(email || "").trim().toLowerCase();
  return /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(s) && s.length <= 254;
}
function normalizeOrigin(origin, allowedOriginsRaw) {
  const raw = String(allowedOriginsRaw || "*").trim();
  if (!raw || raw === "*") return "*";
  const reqOrigin = String(origin || "").trim();
  const allowed = raw.split(",").map((s) => s.trim()).filter(Boolean);
  if (reqOrigin && allowed.includes(reqOrigin)) return reqOrigin;
  return allowed[0] || "*";
}
function buildCorsHeaders(request, env) {
  const reqOrigin = request && request.headers ? request.headers.get("Origin") : "";
  const rawAllowed = String(env && env.ALLOWED_ORIGINS || "*").trim();
  const isWildcard = !rawAllowed || rawAllowed === "*";
  const allowOrigin = normalizeOrigin(reqOrigin, env && env.ALLOWED_ORIGINS);
  const headers = {
    "Access-Control-Allow-Origin": allowOrigin,
    "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
    "Access-Control-Allow-Headers": "Content-Type, Authorization, X-Firebase-AppCheck",
    "Access-Control-Max-Age": "86400",
    "Cache-Control": "no-store"
  };
  if (!isWildcard && allowOrigin !== "*") {
    headers.Vary = "Origin";
  }
  return headers;
}
function jsonResponse(data, status, request, env, extraHeaders) {
  return new Response(JSON.stringify(data), {
    status: status || 200,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      ...buildCorsHeaders(request, env),
      ...extraHeaders || {}
    }
  });
}

// worker/src/02-google-auth-rtdb.js
function base64UrlEncodeBytes(bytes) {
  let bin = "";
  for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
  return btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}
function base64UrlEncodeStr(str) {
  return base64UrlEncodeBytes(new TextEncoder().encode(str));
}
function pemToArrayBuffer(pem) {
  const cleaned = String(pem || "").replace(/\\n/g, "\n").replace(/-----BEGIN [^-]+-----/g, "").replace(/-----END [^-]+-----/g, "").replace(/\s+/g, "");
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
async function getGoogleAccessToken(env, deps) {
  const projectId = getProjectId(env);
  const clientEmail = String(env && env.FIREBASE_CLIENT_EMAIL || "").trim();
  const privateKeyPem = String(env && env.FIREBASE_PRIVATE_KEY || "").trim();
  if (!projectId || !clientEmail || !privateKeyPem) {
    const err = new Error("Thiếu cấu hình Service Account (FIREBASE_CLIENT_EMAIL / FIREBASE_PRIVATE_KEY) trên Worker.");
    err.status = 500;
    err.code = "WORKER_MISCONFIGURED";
    throw err;
  }
  const keyHashBuf = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(privateKeyPem));
  const keyFingerprint = Array.from(new Uint8Array(keyHashBuf), (b) => b.toString(16).padStart(2, "0")).join("");
  const cacheKey = `${projectId}:${clientEmail}:${keyFingerprint}`;
  const nowSec = Math.floor(getNowMs(deps) / 1e3);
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
      if (oldest !== void 0) tokenCache.delete(oldest);
    }
  }
  tokenCache.set(cacheKey, { accessToken: data.access_token, expSec: nowSec + expiresIn });
  return data.access_token;
}
function getDbBaseUrl(env) {
  return String(env && env.FIREBASE_DB_URL || DEFAULT_FIREBASE_DB_URL).trim().replace(/\/+$/, "");
}
async function rtdbRequestWithMeta(env, accessToken, path, opts, deps) {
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
  const method = opts && opts.method || "GET";
  const fetchOpts = { method, headers: {} };
  if (opts && opts.etag === true) {
    fetchOpts.headers["X-Firebase-ETag"] = "true";
  }
  if (opts && opts.ifMatch !== void 0 && opts.ifMatch !== null && opts.ifMatch !== "") {
    fetchOpts.headers["If-Match"] = String(opts.ifMatch);
  }
  if (opts && Object.prototype.hasOwnProperty.call(opts, "body")) {
    fetchOpts.headers["Content-Type"] = "application/json";
    fetchOpts.body = JSON.stringify(opts.body);
  }
  const res = await fetchImpl(url, fetchOpts);
  const data = await res.json().catch(() => null);
  if (!res.ok) {
    const err = new Error(data && data.error || `RTDB ${method} ${cleanPath} lỗi (${res.status})`);
    err.status = res.status >= 400 ? res.status : 502;
    err.code = res.status === 412 ? "RTDB_ETAG_MISMATCH" : "RTDB_ERROR";
    throw err;
  }
  const etag = res.headers && typeof res.headers.get === "function" ? String(res.headers.get("ETag") || "") : "";
  return { data, etag };
}
async function rtdbRequest(env, accessToken, path, opts, deps) {
  const { data } = await rtdbRequestWithMeta(env, accessToken, path, opts, deps);
  return data;
}
async function rtdbCasUpdate(env, accessToken, path, updateFn, deps, maxRetries = 6, initialMeta = null) {
  const attempts = Math.max(1, Number(maxRetries) || 6);
  for (let i = 0; i < attempts; i++) {
    const meta = i === 0 && initialMeta ? initialMeta : await rtdbRequestWithMeta(env, accessToken, path, { etag: true }, deps);
    const next = updateFn(meta.data, meta);
    if (next === void 0) {
      return { committed: false, aborted: true, value: meta.data };
    }
    const writeOpts = next === null ? { method: "DELETE", ...meta.etag ? { ifMatch: meta.etag, etag: true } : {} } : { method: "PUT", body: next, ...meta.etag ? { ifMatch: meta.etag, etag: true } : {} };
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
async function idkitRequest(env, accessToken, suffixPath, bodyObj, deps) {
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
    const msg = data && data.error && data.error.message || `Identity Toolkit HTTP ${res.status}`;
    const err = new Error(msg);
    err.status = res.status;
    err.idkitMessage = msg;
    throw err;
  }
  return data;
}
function unwrapRtdbPayload(node) {
  if (!node) return null;
  if (typeof node === "object" && typeof node.payload === "string") {
    try {
      const parsed = JSON.parse(node.payload);
      if (parsed && typeof parsed === "object") return parsed;
    } catch {
    }
  }
  return node;
}
function extractRoleString(roleRec) {
  if (typeof roleRec === "string") return roleRec.trim().toLowerCase();
  if (roleRec && typeof roleRec === "object") return String(roleRec.role || "").trim().toLowerCase();
  return "";
}

// worker/src/03-caller-auth.js
var ADMIN_ROLES = ["region", "admin"];
function readIdTokenAuthTimeSec(idToken) {
  try {
    const parts = String(idToken || "").split(".");
    if (parts.length !== 3) return 0;
    const b64 = parts[1].replace(/-/g, "+").replace(/_/g, "/");
    const json = JSON.parse(new TextDecoder().decode(Uint8Array.from(atob(b64 + "===".slice((b64.length + 3) % 4)), (c) => c.charCodeAt(0))));
    if (!json || typeof json !== "object" || Array.isArray(json)) return 0;
    const raw = json.auth_time;
    if (typeof raw !== "number" && typeof raw !== "string") return 0;
    const t = Number(raw);
    return Number.isFinite(t) && t > 0 ? Math.floor(t) : 0;
  } catch {
    return 0;
  }
}
async function verifyGatewayCaller(request, env, storeId, requiredRoles, deps) {
  const cleanStoreId = sanitizeStoreId(storeId || env && env.DEFAULT_STORE_ID || DEFAULT_STORE_ID_FALLBACK);
  if (!cleanStoreId) {
    return { ok: false, status: 400, error: "INVALID_STORE_ID", message: "storeId không hợp lệ." };
  }
  const authHeader = request && request.headers && request.headers.get("Authorization") || "";
  const m = /^Bearer\s+(.+)$/i.exec(authHeader.trim());
  if (!m || !m[1]) {
    return { ok: false, status: 401, error: "MISSING_AUTH_TOKEN", message: "Thiếu Authorization Bearer ID token." };
  }
  const idToken = m[1].trim();
  const accessToken = await getGoogleAccessToken(env, deps);
  let lookup;
  try {
    lookup = await idkitRequest(env, accessToken, "accounts:lookup", { idToken }, deps);
  } catch (e) {
    return {
      ok: false,
      status: 401,
      error: "INVALID_ID_TOKEN",
      message: `ID token không hợp lệ hoặc đã hết hạn (${e.idkitMessage || e.message}).`
    };
  }
  const user = Array.isArray(lookup.users) ? lookup.users[0] : null;
  if (!user || !user.localId || user.disabled) {
    return { ok: false, status: 401, error: "USER_DISABLED_OR_MISSING", message: "Tài khoản không hợp lệ hoặc đã bị vô hiệu hóa." };
  }
  const callerUid = String(user.localId);
  const callerEmail = String(user.email || "").toLowerCase();
  const authTimeSec = readIdTokenAuthTimeSec(idToken);
  const validSinceSec = typeof user.validSince === "number" || typeof user.validSince === "string" ? Number(user.validSince) : 0;
  const validSinceMs = Number.isFinite(validSinceSec) && validSinceSec > 0 ? Math.floor(validSinceSec) * 1e3 : 0;
  let kickVal;
  let roleRec;
  try {
    [kickVal, roleRec] = await Promise.all([
      rtdbRequest(env, accessToken, `stores/${cleanStoreId}/kick/${callerUid}`, null, deps),
      rtdbRequest(env, accessToken, `stores/${cleanStoreId}/roles/${callerUid}`, null, deps)
    ]);
  } catch (e) {
    return {
      ok: false,
      status: e && e.status >= 400 ? e.status : 503,
      error: e && e.code || "RTDB_ERROR",
      message: "Không kiểm tra được trạng thái đăng nhập/quyền trên Firebase RTDB."
    };
  }
  const kickNum = Number(kickVal);
  const kickMs = Number.isFinite(kickNum) && kickNum > 0 ? kickNum : 0;
  const revokeBeforeMs = Math.max(kickMs, validSinceMs);
  if (revokeBeforeMs > 0 && (authTimeSec <= 0 || revokeBeforeMs > authTimeSec * 1e3)) {
    return { ok: false, status: 401, error: "SESSION_KICKED", message: "Phiên đăng nhập này đã bị Admin đăng xuất hoặc đã hết hiệu lực. Hãy đăng nhập lại." };
  }
  if (authTimeSec <= 0) {
    return { ok: false, status: 401, error: "INVALID_ID_TOKEN", message: "ID token không hợp lệ (thiếu auth_time)." };
  }
  const callerRole = extractRoleString(roleRec);
  if (!callerRole || Array.isArray(requiredRoles) && requiredRoles.length && !requiredRoles.includes(callerRole)) {
    return {
      ok: false,
      status: 403,
      error: "FORBIDDEN_ROLE",
      message: `Tài khoản (${callerEmail || callerUid}) không có quyền thực hiện thao tác này (role hiện tại: ${callerRole || "none"}).`
    };
  }
  return {
    ok: true,
    storeId: cleanStoreId,
    uid: callerUid,
    email: callerEmail,
    role: callerRole,
    accessToken
  };
}

// worker/src/05-admin-users.js
async function appendAuditLogServer(env, accessToken, storeId, action, detail, actorEmail, deps) {
  try {
    const nowMs = getNowMs(deps);
    const id = `${nowMs}_${crypto.randomUUID().slice(0, 8)}`;
    await rtdbRequest(env, accessToken, `stores/${storeId}/audit/${id}`, {
      method: "PUT",
      body: {
        ts: nowMs,
        time: new Date(nowMs + 7 * 36e5).toISOString().replace("T", " ").slice(0, 19),
        action: String(action || "").slice(0, 80),
        detail: String(detail || "").slice(0, 500),
        by: String(actorEmail || "gateway"),
        via: "cloudflare-worker"
      }
    }, deps);
  } catch {
  }
}
async function handleCreateUser(request, env, deps) {
  const body = await request.json().catch(() => null);
  if (!body || typeof body !== "object") {
    return jsonResponse({ ok: false, error: "INVALID_JSON", message: "Body JSON không hợp lệ." }, 400, request, env);
  }
  const auth = await verifyGatewayCaller(request, env, body.storeId, ADMIN_ROLES, deps);
  if (!auth.ok) return jsonResponse(auth, auth.status, request, env);
  const email = String(body.email || "").trim().toLowerCase();
  const password = String(body.password || "");
  const displayName = String(body.displayName || "").trim();
  const mustChangePw = body.mustChangePw !== false;
  if (!isValidEmail(email)) {
    return jsonResponse({ ok: false, error: "INVALID_EMAIL", message: "Email tài khoản mới không hợp lệ." }, 400, request, env);
  }
  if (password.length < MIN_PASSWORD_LEN) {
    return jsonResponse({ ok: false, error: "WEAK_PASSWORD", message: `Mật khẩu phải từ ${MIN_PASSWORD_LEN} ký tự trở lên.` }, 400, request, env);
  }
  let uid = "";
  let reclaimed = false;
  try {
    const created = await idkitRequest(env, auth.accessToken, "accounts", {
      email,
      password,
      displayName: displayName || void 0,
      emailVerified: true,
      disabled: false
    }, deps);
    uid = String(created.localId || "");
  } catch (e) {
    if (String(e.idkitMessage || "").includes("EMAIL_EXISTS")) {
      const lookup = await idkitRequest(env, auth.accessToken, "accounts:lookup", { email: [email] }, deps);
      const existing = Array.isArray(lookup.users) ? lookup.users[0] : null;
      const existingUid = existing && existing.localId ? String(existing.localId) : "";
      if (!existingUid) {
        return jsonResponse({ ok: false, error: "EMAIL_EXISTS_LOOKUP_FAILED", message: "Email đã tồn tại nhưng không tra cứu được UID." }, 409, request, env);
      }
      const thisRole = await rtdbRequest(env, auth.accessToken, `stores/${auth.storeId}/roles/${existingUid}`, null, deps);
      const thisRoleStr = extractRoleString(thisRole);
      if (thisRoleStr) {
        return jsonResponse({
          ok: false,
          error: "EMAIL_EXISTS_IN_STORE",
          uid: existingUid,
          message: `Email ${email} đã tồn tại trong cửa hàng (${thisRoleStr}). Hãy dùng nút 🔑 Đặt lại MK nếu muốn đổi mật khẩu.`
        }, 409, request, env);
      }
      const storeKeysObj = await rtdbRequest(env, auth.accessToken, "stores", { shallow: true }, deps);
      const allStoreIds = storeKeysObj && typeof storeKeysObj === "object" ? Object.keys(storeKeysObj) : [];
      for (const sId of allStoreIds) {
        if (sId === auth.storeId) continue;
        const otherRole = await rtdbRequest(env, auth.accessToken, `stores/${sId}/roles/${existingUid}`, null, deps);
        const otherRoleStr = extractRoleString(otherRole);
        if (otherRoleStr) {
          return jsonResponse({
            ok: false,
            error: "EMAIL_EXISTS_OTHER_STORE",
            message: `Email ${email} đang có quyền tại cửa hàng khác (${sId}) — từ chối tự động chiếm dụng.`
          }, 409, request, env);
        }
      }
      await idkitRequest(env, auth.accessToken, "accounts:update", {
        localId: existingUid,
        password,
        displayName: displayName || void 0,
        emailVerified: true,
        disabled: false
      }, deps);
      uid = existingUid;
      reclaimed = true;
    } else {
      return jsonResponse({
        ok: false,
        error: "CREATE_USER_FAILED",
        message: `Không tạo được tài khoản trên Identity Toolkit: ${e.idkitMessage || e.message}`
      }, 400, request, env);
    }
  }
  const nowMs = getNowMs(deps);
  if (mustChangePw) {
    await rtdbRequest(env, auth.accessToken, `stores/${auth.storeId}/mustChangePw/${uid}`, {
      method: "PUT",
      body: true
    }, deps);
  } else {
    await rtdbRequest(env, auth.accessToken, `stores/${auth.storeId}/mustChangePw/${uid}`, {
      method: "DELETE"
    }, deps).catch(() => {
    });
  }
  await appendAuditLogServer(
    env,
    auth.accessToken,
    auth.storeId,
    reclaimed ? "Tạo lại TK mồ côi qua Gateway" : "Tạo TK trực tiếp qua Gateway",
    `${email} (${displayName || "—"}) • Bắt buộc đổi MK: ${mustChangePw ? "Có" : "Không"}`,
    auth.email,
    deps
  );
  return jsonResponse({
    ok: true,
    uid,
    email,
    reclaimed,
    mustChangePw,
    createdAt: nowMs
  }, 200, request, env);
}
async function handleResetPassword(request, env, deps) {
  const body = await request.json().catch(() => null);
  if (!body || typeof body !== "object") {
    return jsonResponse({ ok: false, error: "INVALID_JSON", message: "Body JSON không hợp lệ." }, 400, request, env);
  }
  const auth = await verifyGatewayCaller(request, env, body.storeId, ADMIN_ROLES, deps);
  if (!auth.ok) return jsonResponse(auth, auth.status, request, env);
  const newPassword = String(body.newPassword || "");
  if (newPassword.length < MIN_PASSWORD_LEN) {
    return jsonResponse({ ok: false, error: "WEAK_PASSWORD", message: `Mật khẩu mới phải từ ${MIN_PASSWORD_LEN} ký tự trở lên.` }, 400, request, env);
  }
  let targetUid = String(body.uid || "").trim();
  let targetEmail = String(body.email || "").trim().toLowerCase();
  if (!targetUid && targetEmail) {
    const lookup = await idkitRequest(env, auth.accessToken, "accounts:lookup", { email: [targetEmail] }, deps);
    const u = Array.isArray(lookup.users) ? lookup.users[0] : null;
    if (u && u.localId) targetUid = String(u.localId);
  }
  if (!targetUid) {
    return jsonResponse({ ok: false, error: "MISSING_TARGET_UID", message: "Cần truyền uid hoặc email của tài khoản cần đặt lại mật khẩu." }, 400, request, env);
  }
  const [targetRole, targetNameVal] = await Promise.all([
    rtdbRequest(env, auth.accessToken, `stores/${auth.storeId}/roles/${targetUid}`, null, deps),
    rtdbRequest(env, auth.accessToken, `stores/${auth.storeId}/roleNames/${targetUid}`, null, deps).catch(() => null)
  ]);
  const targetRoleStr = extractRoleString(targetRole);
  if (!targetRoleStr) {
    return jsonResponse({
      ok: false,
      error: "TARGET_NOT_IN_STORE",
      message: "Tài khoản đích không thuộc danh sách phân quyền của cửa hàng này."
    }, 404, request, env);
  }
  if (ADMIN_ROLES.includes(targetRoleStr) && targetUid !== auth.uid) {
    return jsonResponse({
      ok: false,
      error: "TARGET_IS_ADMIN",
      message: "Không thể đặt lại mật khẩu của tài khoản Admin khác. Admin đó cần tự đổi mật khẩu."
    }, 403, request, env);
  }
  const updated = await idkitRequest(env, auth.accessToken, "accounts:update", {
    localId: targetUid,
    password: newPassword,
    disabled: false
  }, deps);
  if (!targetEmail && updated && updated.email) targetEmail = String(updated.email).toLowerCase();
  const mustChangePw = body.mustChangePw !== false;
  const nowMs = getNowMs(deps);
  if (mustChangePw) {
    await rtdbRequest(env, auth.accessToken, `stores/${auth.storeId}/mustChangePw/${targetUid}`, {
      method: "PUT",
      body: true
    }, deps);
  } else {
    await rtdbRequest(env, auth.accessToken, `stores/${auth.storeId}/mustChangePw/${targetUid}`, {
      method: "DELETE"
    }, deps).catch(() => {
    });
  }
  if (targetUid !== auth.uid) {
    await rtdbRequest(env, auth.accessToken, `stores/${auth.storeId}/kick/${targetUid}`, {
      method: "PUT",
      body: nowMs
    }, deps).catch(() => {
    });
  }
  const targetDisplay = targetRole && typeof targetRole === "object" && targetRole.name || (typeof targetNameVal === "string" ? targetNameVal : targetNameVal && targetNameVal.name) || targetEmail || targetUid;
  await appendAuditLogServer(
    env,
    auth.accessToken,
    auth.storeId,
    "Đặt lại MK trực tiếp qua Gateway",
    `${targetDisplay} (${targetRoleStr}) • Bắt buộc đổi MK: ${mustChangePw ? "Có" : "Không"}`,
    auth.email,
    deps
  );
  return jsonResponse({
    ok: true,
    uid: targetUid,
    email: targetEmail,
    role: targetRoleStr,
    mustChangePw,
    updatedAt: nowMs
  }, 200, request, env);
}

// worker/src/04-notify-channels.js
function isHttpsUrl(raw) {
  try {
    const u = new URL(String(raw || ""));
    return u.protocol === "https:" && !!u.hostname;
  } catch {
    return false;
  }
}
function getEffectiveChannelConfig(env, storeGatewayCfg, storeSecrets) {
  const pub = storeGatewayCfg && typeof storeGatewayCfg === "object" ? storeGatewayCfg : {};
  const sec = storeSecrets && typeof storeSecrets === "object" ? storeSecrets : {};
  const tgBotToken = String(env && env.TELEGRAM_BOT_TOKEN || sec.tgBotToken || "").trim();
  const tgChatId = String(sec.tgChatId || pub.tgChatId || env && env.TELEGRAM_CHAT_ID || "").trim();
  const zaloBotToken = String(env && env.ZALO_BOT_TOKEN || sec.zaloBotToken || "").trim();
  const zaloChatId = String(env && env.ZALO_CHAT_ID || sec.zaloChatId || pub.zaloChatId || "").trim();
  const zaloMode = String(env && env.ZALO_MODE || pub.zaloMode || sec.zaloMode || "oa").trim().toLowerCase();
  const envWebhookUrl = String(env && env.ZALO_WEBHOOK_URL || "").trim();
  let zaloWebhookUrl = "";
  let zaloWebhookSecret = "";
  if (envWebhookUrl) {
    zaloWebhookUrl = envWebhookUrl;
    zaloWebhookSecret = String(env && env.ZALO_WEBHOOK_SECRET || sec.zaloWebhookSecret || "").trim();
  } else {
    const storeUrl = String(sec.zaloWebhookUrl || pub.zaloWebhookUrl || "").trim();
    if (isHttpsUrl(storeUrl)) {
      zaloWebhookUrl = storeUrl;
      zaloWebhookSecret = String(sec.zaloWebhookSecret || "").trim();
    }
  }
  return {
    tgBotToken,
    tgChatId,
    zaloBotToken,
    zaloChatId,
    zaloMode,
    zaloWebhookUrl,
    zaloWebhookSecret
  };
}
var TG_MAX_MSG_CHARS = 4096;
var TG_MAX_TOTAL_CHARS = TG_MAX_MSG_CHARS * 4;
var TG_TRUNCATED_NOTE = "\n… (còn nữa — xem đầy đủ trong app)";
function capNotifyText(text, maxTotal) {
  const src = String(text || "");
  const max = Math.max(200, Number(maxTotal) || TG_MAX_TOTAL_CHARS);
  if (src.length <= max) return src;
  const cut = src.slice(0, max - TG_TRUNCATED_NOTE.length);
  const nl = cut.lastIndexOf("\n");
  return (nl > max * 0.8 ? cut.slice(0, nl) : cut) + TG_TRUNCATED_NOTE;
}
function splitTelegramText(text, maxLen) {
  const max = Math.max(200, Number(maxLen) || TG_MAX_MSG_CHARS);
  const src = capNotifyText(text, TG_MAX_TOTAL_CHARS);
  if (src.length <= max) return [src];
  const parts = [];
  let cur = "";
  for (let line of src.split("\n")) {
    while (line.length > max) {
      if (cur) {
        parts.push(cur);
        cur = "";
      }
      parts.push(line.slice(0, max));
      line = line.slice(max);
    }
    const next = cur ? cur + "\n" + line : line;
    if (next.length > max) {
      parts.push(cur);
      cur = line;
    } else cur = next;
  }
  if (cur) parts.push(cur);
  if (parts.length > 1) {
    const n = parts.length;
    return parts.map((p, i) => {
      const tag = `(${i + 1}/${n}) `;
      return p.length + tag.length <= max ? tag + p : p;
    });
  }
  return parts;
}
function buildTelegramPayload(chatId, text) {
  return {
    chat_id: String(chatId).trim(),
    text: String(text || "").slice(0, 4096),
    disable_web_page_preview: true
  };
}
var ZALO_MAX_MSG_CHARS = 2e3;
function buildZaloPayloads(cfg, meta) {
  const reqs = [];
  const text = String(meta && meta.text || "").slice(0, ZALO_MAX_MSG_CHARS);
  if (cfg.zaloBotToken && cfg.zaloChatId) {
    const ids = cfg.zaloChatId.split(",").map((s) => s.trim()).filter(Boolean);
    ids.forEach((cid) => {
      if (cfg.zaloMode === "bot") {
        reqs.push({
          channel: "zalo_bot",
          target: cid,
          url: `https://bot-api.zapps.me/bot${encodeURIComponent(cfg.zaloBotToken)}/sendMessage`,
          headers: { "Content-Type": "application/json" },
          body: { chat_id: cid, text }
        });
      } else {
        reqs.push({
          channel: "zalo_oa",
          target: cid,
          url: "https://openapi.zalo.me/v3.0/oa/message/cs",
          headers: {
            "Content-Type": "application/json",
            "access_token": cfg.zaloBotToken
          },
          body: { recipient: { user_id: cid }, message: { text } }
        });
      }
    });
  }
  if (cfg.zaloWebhookUrl) {
    const headers = { "Content-Type": "application/json" };
    if (cfg.zaloWebhookSecret) headers["X-Webhook-Secret"] = cfg.zaloWebhookSecret;
    reqs.push({
      channel: "zalo_webhook",
      target: cfg.zaloWebhookUrl,
      url: cfg.zaloWebhookUrl,
      headers,
      body: {
        storeId: meta && meta.storeId || "",
        storeName: meta && meta.storeName || "",
        eventType: meta && meta.eventType || "custom",
        title: meta && meta.title || "",
        text: String(meta && meta.text || ""),
        sentAt: meta && meta.sentAt || (/* @__PURE__ */ new Date()).toISOString(),
        extra: meta && meta.extra || null
      }
    });
  }
  return reqs;
}
var NOTIFY_RETRY_MAX_WAIT_S = 8;
var notifySleepOverride = null;
function setNotifySleepForTest(fn) {
  notifySleepOverride = typeof fn === "function" ? fn : null;
}
async function notifySleep(deps, ms) {
  if (deps && typeof deps.sleep === "function") return deps.sleep(ms);
  if (notifySleepOverride) return notifySleepOverride(ms);
  return new Promise((r) => setTimeout(r, ms));
}
async function postJsonWithRetry(fetchImpl, url, headers, body, deps) {
  let last = { ok: false, error: "Network error", j: {} };
  for (let attempt = 0; attempt < 3; attempt++) {
    let res = null, j = {};
    try {
      res = await fetchImpl(url, { method: "POST", headers, body: JSON.stringify(body) });
      j = await res.json().catch(() => ({}));
    } catch (e) {
      last = { ok: false, error: e && e.message || "Network error", j: {} };
      if (attempt < 2) {
        await notifySleep(deps, 1e3 * (attempt + 1));
        continue;
      }
      return last;
    }
    last = { ok: res.ok, status: res.status, j, error: "" };
    if (res.ok) return last;
    const retryAfter = Number(j && j.parameters && j.parameters.retry_after) || 0;
    const transient = res.status === 429 || res.status >= 500;
    if (!transient || attempt >= 2) return last;
    const waitS = res.status === 429 ? retryAfter || 1 : attempt + 1;
    if (waitS > NOTIFY_RETRY_MAX_WAIT_S) return last;
    await notifySleep(deps, waitS * 1e3);
  }
  return last;
}
async function dispatchToChannels(channelCfg, payloadMeta, deps) {
  const fetchImpl = getFetch(deps);
  const results = [];
  const text = String(payloadMeta.text || "").trim();
  const resume = payloadMeta.resume && typeof payloadMeta.resume === "object" ? payloadMeta.resume : {};
  const wanted = Array.isArray(payloadMeta.channels) && payloadMeta.channels.length ? new Set(payloadMeta.channels.map((s) => String(s).toLowerCase())) : null;
  const sendParts = async (key, parts, sendOne) => {
    const prev = resume[key];
    if (prev === "done") return { key, ok: true, error: "", partsSent: parts.length, partsTotal: parts.length, skipped: true };
    let sent = Math.max(0, Math.min(parts.length, Number(prev) || 0));
    let error = "";
    while (sent < parts.length) {
      const r = await sendOne(parts[sent]);
      if (!r.ok) {
        error = r.error;
        break;
      }
      sent++;
    }
    return { key, ok: sent >= parts.length, error, partsSent: sent, partsTotal: parts.length };
  };
  if (channelCfg.tgBotToken && channelCfg.tgChatId && (!wanted || wanted.has("telegram"))) {
    const chatIds = channelCfg.tgChatId.split(",").map((s) => s.trim()).filter(Boolean);
    const tgUrl = `https://api.telegram.org/bot${encodeURIComponent(channelCfg.tgBotToken)}/sendMessage`;
    const parts = splitTelegramText(text);
    for (const cid of chatIds) {
      const r = await sendParts(`telegram:${cid}`, parts, async (part) => {
        const x = await postJsonWithRetry(fetchImpl, tgUrl, { "Content-Type": "application/json" }, buildTelegramPayload(cid, part), deps);
        const ok = x.ok && x.j.ok !== false;
        return { ok, error: ok ? "" : x.error || x.j && x.j.description || `HTTP ${x.status}` };
      });
      results.push({ channel: "telegram", target: cid, ...r });
    }
  }
  const zaloParts = splitTelegramText(text, ZALO_MAX_MSG_CHARS);
  const zaloTemplates = buildZaloPayloads(channelCfg, { ...payloadMeta, text: zaloParts[0] || "" });
  for (const zt of zaloTemplates) {
    if (wanted && !wanted.has("zalo") && !wanted.has(zt.channel)) continue;
    const parts = zt.channel === "zalo_webhook" ? [text] : zaloParts;
    const r = await sendParts(`${zt.channel}:${zt.target}`, parts, async (part) => {
      const zr = buildZaloPayloads(channelCfg, { ...payloadMeta, text: part }).find((x2) => x2.channel === zt.channel && x2.target === zt.target) || zt;
      const x = await postJsonWithRetry(fetchImpl, zr.url, zr.headers, zr.body, deps);
      const j = x.j || {};
      const zaloErr = j && typeof j.error === "number" && j.error !== 0 ? j.message || `Zalo code ${j.error}` : "";
      const ok = !!x.ok && !zaloErr;
      return { ok, error: ok ? "" : x.error || zaloErr || j.message || `HTTP ${x.status}` };
    });
    results.push({ channel: zt.channel, target: zt.target, ...r });
  }
  return results;
}

// worker/src/06-notify-endpoint.js
var STAFF_NOTIFY_WINDOW_MS = 36e5;
var STAFF_NOTIFY_MAX_PER_WINDOW = 30;
var MAX_RATE_CAS_ATTEMPTS = 35;
var NOTIFY_PENDING_TTL_MS = 6e4;
var MAX_DEDUPE_CAS_ATTEMPTS = 6;
async function checkStaffNotifyRate(env, auth, deps) {
  const nowMs = getNowMs(deps);
  const ratePath = `stores/${auth.storeId}/notifyRate/${auth.uid}`;
  for (let attempt = 0; attempt < MAX_RATE_CAS_ATTEMPTS; attempt++) {
    const meta = await rtdbRequestWithMeta(env, auth.accessToken, ratePath, { etag: true }, deps);
    const prev = meta.data;
    const windowStart = Number(prev && prev.windowStart) || 0;
    const count = Number(prev && prev.count) || 0;
    const inWindow = windowStart > 0 && nowMs - windowStart < STAFF_NOTIFY_WINDOW_MS;
    if (inWindow && count >= STAFF_NOTIFY_MAX_PER_WINDOW) return true;
    const next = inWindow ? { windowStart, count: count + 1 } : { windowStart: nowMs, count: 1 };
    try {
      await rtdbRequestWithMeta(env, auth.accessToken, ratePath, {
        method: "PUT",
        body: next,
        ...meta.etag ? { ifMatch: meta.etag, etag: true } : {}
      }, deps);
      return false;
    } catch (e) {
      if (e && (e.status === 412 || e.code === "RTDB_ETAG_MISMATCH")) continue;
      throw e;
    }
  }
  return true;
}
var RESERVED_NOTIFY_KEY_PREFIXES = ["cron_", "r2_"];
var STAFF_RESERVED_NOTIFY_KEY_PREFIXES = ["eod_lock_"];
function isReservedNotifyDedupeKey(key, isStaffCaller) {
  const k = String(key || "").toLowerCase();
  if (!k) return false;
  if (RESERVED_NOTIFY_KEY_PREFIXES.some((p) => k.startsWith(p))) return true;
  return !!isStaffCaller && STAFF_RESERVED_NOTIFY_KEY_PREFIXES.some((p) => k.startsWith(p));
}
async function handleNotify(request, env, deps) {
  const body = await request.json().catch(() => null);
  if (!body || typeof body !== "object") {
    return jsonResponse({ ok: false, error: "INVALID_JSON", message: "Body JSON không hợp lệ." }, 400, request, env);
  }
  const auth = await verifyGatewayCaller(request, env, body.storeId, ["region", "admin", "manager", "staff"], deps);
  if (!auth.ok) return jsonResponse(auth, auth.status, request, env);
  const text = String(body.text || "").trim();
  if (!text || text.length > 4096) {
    return jsonResponse({ ok: false, error: "INVALID_TEXT", message: "Nội dung thông báo rỗng hoặc vượt quá 4096 ký tự." }, 400, request, env);
  }
  const isStaffCaller = !ADMIN_ROLES.includes(auth.role) && auth.role !== "manager";
  const allowForce = body.force === true && !isStaffCaller;
  const dedupeKey = sanitizeSafeKey(body.dedupeKey);
  if (dedupeKey && isReservedNotifyDedupeKey(dedupeKey, isStaffCaller)) {
    return jsonResponse({
      ok: false,
      error: "RESERVED_DEDUPE_KEY",
      message: "Khóa chống trùng này dành riêng cho báo cáo tự động của hệ thống."
    }, 400, request, env);
  }
  const dedupePath = dedupeKey ? `stores/${auth.storeId}/notifySent/${dedupeKey}` : "";
  const nowMs = getNowMs(deps);
  let claimed = false;
  let claimEtag = "";
  if (dedupeKey && !allowForce) {
    for (let attempt = 0; attempt < MAX_DEDUPE_CAS_ATTEMPTS; attempt++) {
      const meta = await rtdbRequestWithMeta(env, auth.accessToken, dedupePath, { etag: true }, deps);
      const prev = meta.data;
      if (prev && prev.ok) {
        return jsonResponse({
          ok: true,
          deduped: true,
          dedupeKey,
          sentAt: prev.sentAt || null,
          channels: prev.channels || []
        }, 200, request, env);
      }
      if (prev && prev.pending === true) {
        const pendingAt = Number(prev.pendingAt) || 0;
        if (pendingAt > 0 && nowMs - pendingAt < NOTIFY_PENDING_TTL_MS) {
          return jsonResponse({
            ok: true,
            deduped: true,
            pending: true,
            dedupeKey,
            sentAt: null,
            channels: []
          }, 200, request, env);
        }
      }
      const claimToken = crypto.randomUUID();
      const claimBody = {
        ok: false,
        pending: true,
        pendingAt: nowMs,
        claimToken,
        eventType: String(body.eventType || "custom"),
        by: auth.email || auth.uid
      };
      try {
        const putRes = await rtdbRequestWithMeta(env, auth.accessToken, dedupePath, {
          method: "PUT",
          body: claimBody,
          ...meta.etag ? { ifMatch: meta.etag, etag: true } : {}
        }, deps);
        claimed = true;
        claimEtag = putRes.etag || "";
        break;
      } catch (e) {
        if (e && (e.status === 412 || e.code === "RTDB_ETAG_MISMATCH")) continue;
        throw e;
      }
    }
    if (!claimed) {
      return jsonResponse({
        ok: true,
        deduped: true,
        pending: true,
        dedupeKey,
        sentAt: null,
        channels: []
      }, 200, request, env);
    }
  }
  const releasePendingClaim = async () => {
    if (!claimed) return;
    await rtdbRequestWithMeta(env, auth.accessToken, dedupePath, {
      method: "DELETE",
      ...claimEtag ? { ifMatch: claimEtag } : {}
    }, deps).catch(() => {
    });
  };
  let results;
  let nowIso;
  try {
    if (isStaffCaller) {
      const limited = await checkStaffNotifyRate(env, auth, deps);
      if (limited) {
        await releasePendingClaim();
        return jsonResponse({
          ok: false,
          error: "RATE_LIMITED",
          message: `Bạn đã gửi quá ${STAFF_NOTIFY_MAX_PER_WINDOW} thông báo trong 1 giờ. Vui lòng thử lại sau.`
        }, 429, request, env);
      }
    }
    const [rawSecPub, secCfg] = await Promise.all([
      rtdbRequest(env, auth.accessToken, `stores/${auth.storeId}/securityPublic`, null, deps).catch(() => null),
      rtdbRequest(env, auth.accessToken, `stores/${auth.storeId}/notifySecrets`, null, deps).catch(() => null)
    ]);
    const secPub = unwrapRtdbPayload(rawSecPub);
    const pubCfg = secPub && secPub.gatewayCfg || rawSecPub && rawSecPub.gatewayCfg || null;
    const channelCfg = getEffectiveChannelConfig(env, pubCfg, secCfg);
    nowIso = new Date(getNowMs(deps)).toISOString();
    results = await dispatchToChannels(channelCfg, {
      storeId: auth.storeId,
      storeName: String(body.storeName || pubCfg && pubCfg.storeName || auth.storeId),
      eventType: String(body.eventType || "custom"),
      title: String(body.title || ""),
      text,
      channels: body.channels,
      sentAt: nowIso,
      extra: body.meta || null
    }, deps);
  } catch (e) {
    await releasePendingClaim();
    throw e;
  }
  if (!results.length) {
    await releasePendingClaim();
    return jsonResponse({
      ok: false,
      error: "NO_NOTIFY_CHANNELS",
      message: "Chưa cấu hình kênh Telegram hoặc Zalo trên Worker / Cửa hàng."
    }, 400, request, env);
  }
  const anyOk = results.some((r) => r.ok);
  if (dedupeKey && anyOk) {
    await rtdbRequestWithMeta(env, auth.accessToken, dedupePath, {
      method: "PUT",
      ...claimed && claimEtag ? { ifMatch: claimEtag } : {},
      body: {
        ok: true,
        eventType: String(body.eventType || "custom"),
        by: auth.email || auth.uid,
        sentAt: nowIso,
        channels: results
      }
    }, deps).catch(() => {
    });
  } else if (claimed) {
    await releasePendingClaim();
  }
  return jsonResponse({
    ok: anyOk,
    deduped: false,
    dedupeKey: dedupeKey || null,
    channels: results,
    sentAt: nowIso
  }, anyOk ? 200 : 502, request, env);
}

// worker/src/09-telegram-texts.js
var TG_WEBHOOK_PREFIX = "/api/telegram/webhook/";
var TG_COMMANDS = [
  { command: "start", description: "🏠 Menu chính" },
  { command: "homnay", description: "📊 Hôm nay" },
  { command: "chonngay", description: "📅 Chọn ngày" },
  { command: "nv", description: "👤 Tiền nộp NV" },
  { command: "chuachot", description: "⏳ Chưa chốt" },
  { command: "lech", description: "⚖️ Lệch tháng" },
  { command: "tongthang", description: "📈 Tổng tháng" },
  { command: "hd098", description: "📄 HĐ 098" },
  { command: "help", description: "❓ Hướng dẫn" }
];
var TG_BARE_CMD_ACTIONS = { homnay: "td", chonngay: "pd", nv: "pn", hd098: "ph", hd: "ph" };
function normalizeViText(s) {
  return String(s || "").normalize("NFD").replace(/[̀-ͯ]/g, "").replace(/đ/g, "d").replace(/Đ/g, "D").toLowerCase().replace(/\s+/g, " ").trim();
}
function parseTelegramCommand(text) {
  const m = /^\/([a-zA-Z][a-zA-Z0-9_]*)(?:@[A-Za-z0-9_]+)?(?:\s+([\s\S]*))?$/.exec(String(text || "").trim());
  if (!m) return null;
  return { cmd: m[1].toLowerCase(), args: String(m[2] || "").trim() };
}
function daysInMonth(year, month) {
  return new Date(Date.UTC(year, month, 0)).getUTCDate();
}
function parseDayArg(arg, vn) {
  const s = String(arg || "").trim();
  if (!s) return { year: vn.year, month: vn.month, day: vn.day };
  const m = /^(\d{1,2})(?:[/.-](\d{1,2})(?:[/.-](\d{2,4}))?)?$/.exec(s);
  if (!m) return null;
  const day = +m[1];
  const month = m[2] ? +m[2] : vn.month;
  let year = m[3] ? +m[3] : vn.year;
  if (m[3] && m[3].length === 2) year += 2e3;
  if (!m[3] && m[2] && month > vn.month) year -= 1;
  if (month < 1 || month > 12 || day < 1 || day > daysInMonth(year, month)) return null;
  return { year, month, day };
}
function parseMonthArg(arg, vn) {
  const s = String(arg || "").trim();
  if (!s) return { year: vn.year, month: vn.month };
  const m = /^(\d{1,2})(?:[/.-](\d{2,4}))?$/.exec(s);
  if (!m) return null;
  const month = +m[1];
  let year = m[2] ? +m[2] : vn.year;
  if (m[2] && m[2].length === 2) year += 2e3;
  if (!m[2] && month > vn.month) year -= 1;
  if (month < 1 || month > 12) return null;
  return { year, month };
}
async function loadMonthData(env, accessToken, storeId, mk, deps) {
  const errs = [];
  const rd = (path) => rtdbRequest(env, accessToken, path, null, deps).catch((e) => {
    errs.push(String(e && e.message || e).slice(0, 80));
    return null;
  });
  const [rawDays, rawDayStaff, rawMeta, rawStaff] = await Promise.all([
    rd(`stores/${storeId}/months/${mk}/days`),
    rd(`stores/${storeId}/months/${mk}/dayStaff`),
    rd(`stores/${storeId}/months/${mk}/meta`),
    rd(`stores/${storeId}/months/${mk}/staff`)
  ]);
  const metaObj = unwrapRtdbPayload(rawMeta) || {};
  const monthStaff = Array.isArray(metaObj.staff) ? metaObj.staff : Array.isArray(rawStaff) ? rawStaff : [];
  const days = {};
  const keysOf = (v) => Array.isArray(v) ? v.map((x, i) => x ? String(i) : "").filter(Boolean) : Object.keys(v || {});
  const dayKeys = /* @__PURE__ */ new Set([...keysOf(rawDays), ...keysOf(rawDayStaff)]);
  for (const k of dayKeys) {
    const d = +k;
    if (!Number.isInteger(d) || d < 1 || d > 31) continue;
    days[d] = mergeCronDay(rawDays && rawDays[k], rawDayStaff && rawDayStaff[k]);
  }
  return { days, monthStaff, readError: errs.join("; ") };
}
function confirmOf(d, i) {
  return Array.isArray(d.staffConfirms) ? d.staffConfirms[i] : d.staffConfirms && d.staffConfirms[i];
}
function buildMonthDiffText({ storeName, year, month, days, monthStaff }) {
  const rows = [];
  let total = 0;
  Object.keys(days).map(Number).sort((a, b) => a - b).forEach((day) => {
    const d = days[day];
    for (let i = 0; i < 9; i++) {
      const cf = confirmOf(d, i);
      const diff = Math.round(Number(cf && cf.ts ? cf.diff : 0) || 0);
      if (!diff) continue;
      total += diff;
      rows.push(`• ${String(day).padStart(2, "0")}/${String(month).padStart(2, "0")} ${staffNameAt(d, monthStaff, i) || `NV ${i + 1}`}: ${fmtVndSigned(diff)}đ${cf.reason ? " — " + cf.reason : ""}`);
    }
  });
  const head = [`⚖️ LỆCH TIỀN THÁNG ${String(month).padStart(2, "0")}/${year} — ${storeName}`];
  if (!rows.length) return head.concat("Không có lần lệch nào trong các ca đã xác nhận.").join("\n");
  head.push(`${rows.length} lần lệch • Tổng ${fmtVndSigned(total)}đ`, "");
  let out = head.join("\n");
  for (let i = 0; i < rows.length; i++) {
    if (out.length + rows[i].length + 40 > 4096) {
      out += `
… và ${rows.length - i} lần nữa`;
      break;
    }
    out += "\n" + rows[i];
  }
  return out;
}
function buildMonthTotalText({ storeName, year, month, days, monthStaff, uptoDay }) {
  let bm = 0;
  let dv = 0;
  let cash = 0;
  let diff = 0;
  let locked = 0;
  let withData = 0;
  let pendingShifts = 0;
  const perStaff = /* @__PURE__ */ new Map();
  Object.keys(days).map(Number).filter((day) => !uptoDay || day <= uptoDay).forEach((day) => {
    const d = days[day];
    const vals = d.vals && typeof d.vals === "object" ? d.vals : {};
    let dayHas = false;
    for (let i = 0; i < 9; i++) {
      const due = slotDueAmount(vals, i);
      const den = Array.isArray(d.staffDenoms) && Array.isArray(d.staffDenoms[i]) ? d.staffDenoms[i] : null;
      const c = den ? den.reduce((acc, q, idx) => acc + (Number(q) || 0) * (DENOMS[idx] || 0), 0) : 0;
      const cf = confirmOf(d, i);
      if (!due.total && !c && !(cf && cf.ts)) continue;
      dayHas = true;
      bm += due.bm;
      dv += due.dv;
      cash += c;
      const dif = Math.round(Number(cf && cf.ts ? cf.diff : 0) || 0);
      diff += dif;
      if (!(cf && cf.ts)) pendingShifts++;
      const name = staffNameAt(d, monthStaff, i) || `NV ${i + 1}`;
      const st = perStaff.get(name) || { shifts: 0, diff: 0 };
      st.shifts++;
      st.diff += dif;
      perStaff.set(name, st);
    }
    if (dayHas) withData++;
    if (d.locked) locked++;
  });
  const lines = [
    `📈 TỔNG THÁNG ${String(month).padStart(2, "0")}/${year} — ${storeName}${uptoDay ? ` (tới ngày ${uptoDay})` : ""}`,
    `📅 ${withData} ngày có số liệu • 🔒 ${locked} ngày đã khóa sổ`
  ];
  if (!withData) return lines.concat("Chưa có số liệu chốt tiền trong tháng.").join("\n");
  lines.push(
    `💰 Phải nộp: ${fmtVnd(bm + dv)}đ (BM ${fmtVnd(bm)}đ • DV ${fmtVnd(dv)}đ)`,
    `💵 Tiền mặt NV đếm: ${fmtVnd(cash)}đ`,
    `⚖️ Tổng lệch đã xác nhận: ${fmtVndSigned(diff)}đ${pendingShifts ? ` • ⏳ ${pendingShifts} ca chưa xác nhận` : ""}`,
    "",
    "👥 Theo nhân viên (số ca • lệch):"
  );
  [...perStaff.entries()].sort((a, b) => a[1].diff - b[1].diff).forEach(([name, st]) => {
    lines.push(`• ${name}: ${st.shifts} ca • ${fmtVndSigned(st.diff)}đ`);
  });
  return lines.join("\n").slice(0, TG_MAX_TOTAL_CHARS);
}
function fmtDate(p) {
  return `${String(p.day).padStart(2, "0")}/${String(p.month).padStart(2, "0")}/${p.year}`;
}
function monthKeyOf(p) {
  return `${p.year}-${String(p.month).padStart(2, "0")}`;
}
function staffNameAt(dayObj, monthStaff, i) {
  const rawSt = dayObj && dayObj.dayStaffOverrides && dayObj.dayStaffOverrides[String(i)] || (Array.isArray(monthStaff) ? monthStaff[i] : null);
  return rawSt && typeof rawSt === "object" ? String(rawSt.name || "").trim() : String(rawSt || "").trim();
}
function findStaffSlots(query, dayObj, monthStaff) {
  const q = normalizeViText(query);
  if (!q) return [];
  const all = [];
  for (let i = 0; i < 9; i++) {
    const name = staffNameAt(dayObj, monthStaff, i);
    if (name) all.push({ slot: i, name, norm: normalizeViText(name) });
  }
  const exact = all.filter((x) => x.norm === q);
  const pick = exact.length ? exact : all.filter((x) => x.norm.includes(q) || x.norm.split(" ").includes(q));
  return pick.map(({ slot, name }) => ({ slot, name }));
}
function slotDueAmount(vals, i) {
  let bm = 0;
  let dv = 0;
  Object.keys(CRON_BM_ROW_SIGNS).forEach((k) => {
    if (Array.isArray(vals[k])) bm += (Number(vals[k][i]) || 0) * CRON_BM_ROW_SIGNS[k];
  });
  Object.keys(CRON_DV_ROW_SIGNS).forEach((k) => {
    if (Array.isArray(vals[k])) dv += (Number(vals[k][i]) || 0) * CRON_DV_ROW_SIGNS[k];
  });
  return { bm, dv, total: bm + dv };
}
function buildStaffDayText({ storeName, dateStr, dayObj, slot, name }) {
  const d = dayObj && typeof dayObj === "object" ? dayObj : {};
  const vals = d.vals && typeof d.vals === "object" ? d.vals : {};
  const cf = Array.isArray(d.staffConfirms) ? d.staffConfirms[slot] : d.staffConfirms && d.staffConfirms[slot];
  const den = Array.isArray(d.staffDenoms) && Array.isArray(d.staffDenoms[slot]) ? d.staffDenoms[slot] : null;
  const cash = den ? den.reduce((acc, q, idx) => acc + (Number(q) || 0) * (DENOMS[idx] || 0), 0) : 0;
  const due = slotDueAmount(vals, slot);
  const note = String(Array.isArray(d.staffNotes) && d.staffNotes[slot] || "").trim();
  const lines = [`👤 ${name} — ${storeName}`, `📅 Ngày ${dateStr}${d.locked ? " • 🔒 Đã khóa sổ" : ""}`];
  if (!cf && !cash && !due.total) {
    lines.push("Chưa có số liệu chốt tiền của nhân viên này trong ngày.");
    return lines.join("\n");
  }
  if (due.total) lines.push(`💰 Phải nộp: ${fmtVnd(due.total)}đ (BM ${fmtVnd(due.bm)}đ • DV ${fmtVnd(due.dv)}đ)`);
  if (cf && cf.ts) {
    const nop = cf.nop ?? cash;
    lines.push(`✅ Đã xác nhận lúc ${cf.time || "—"} • Nộp ${fmtVnd(nop)}đ`);
    lines.push(Number(cf.diff) ? `⚖️ Lệch ${fmtVndSigned(cf.diff)}đ${cf.reason ? " — " + cf.reason : ""}` : "⚖️ Khớp 0đ");
  } else {
    lines.push(`⏳ Chưa xác nhận chốt tiền • Tiền mặt đã đếm: ${fmtVnd(cash)}đ`);
  }
  if (note) lines.push(`📝 ${note}`);
  return lines.join("\n").slice(0, 4096);
}
function hd098Of(dayObj) {
  const h = dayObj && dayObj.hd098;
  return h && typeof h === "object" && Array.isArray(h.rows) && h.rows.length ? h : null;
}
function listHd098Days(days) {
  return Object.keys(days || {}).map(Number).filter((d) => Number.isInteger(d) && d >= 1 && d <= 31 && hd098Of(days[d])).sort((a, b) => b - a);
}
function fmtVnTime(ms) {
  const n = Number(ms);
  if (!(n > 0)) return "";
  const p = getVietnamDateParts(n);
  return `${hhmm(p.hour, p.minute)} ${String(p.day).padStart(2, "0")}/${String(p.month).padStart(2, "0")}/${p.year}`;
}
function buildHd098Text({ storeName, dateStr, dayObj }) {
  const h = hd098Of(dayObj);
  if (!h) return `📄 Ngày ${dateStr} chưa lập Hóa đơn 098 (chưa nạp báo cáo BCCS2 cho ngày này).`;
  const rows = h.rows.filter((r) => r && typeof r === "object");
  const sum = rows.reduce((a, r) => a + (Math.round(Number(r.amt)) || 0), 0);
  const head = [
    `📄 HÓA ĐƠN 098 — ${storeName}`,
    `📅 Ngày: ${dateStr}${h.period ? ` • Kỳ báo cáo: ${String(h.period).slice(0, 60)}` : ""}`,
    `🧾 ${rows.length} dòng • Tổng có VAT: ${fmtVnd(sum)}đ`
  ];
  const total = h.total !== null && h.total !== void 0 && Number.isFinite(Number(h.total)) ? Math.round(Number(h.total)) : null;
  if (total !== null && total !== sum) head.push(`⚠️ Tổng trên báo cáo BCCS2: ${fmtVnd(total)}đ (lệch ${fmtVndSigned(sum - total)}đ)`);
  const madeAt = fmtVnTime(h.uploadedAt);
  if (madeAt) head.push(`🕒 Lập lúc ${madeAt}${h.fileName ? ` • File: ${String(h.fileName).slice(0, 80)}` : ""}`);
  head.push("");
  const tail = "📥 Tải file Excel đầy đủ trong app (nút Tải HĐ 098 của ngày).";
  const out = head.slice();
  let used = out.join("\n").length + tail.length + 80;
  let shown = 0;
  for (const r of rows) {
    const qty = Number(r.qty) || 0;
    const line = `${shown + 1}. ${String(r.name || "").slice(0, 120)} — SL ${qty.toLocaleString("vi-VN")} — ${fmtVnd(r.amt)}đ`;
    if (used + line.length + 1 > 4e3) break;
    out.push(line);
    used += line.length + 1;
    shown++;
  }
  if (shown < rows.length) out.push(`… còn ${rows.length - shown} dòng nữa.`);
  out.push("", tail);
  return out.join("\n").slice(0, 4096);
}

// worker/src/08-cron-weekly-remind.js
var WEEKLY_FROM_MIN_VN = 8 * 60;
function buildWeeklyReportText({ storeName, fromStr, toStr, entries }) {
  const per = /* @__PURE__ */ new Map();
  let totalDue = 0, totalDiff = 0, diffCount = 0, pending = 0, shifts = 0;
  (entries || []).forEach(({ dayObj, monthStaff }) => {
    const d = dayObj && typeof dayObj === "object" ? dayObj : {};
    const vals = d.vals && typeof d.vals === "object" ? d.vals : {};
    for (let i = 0; i < 9; i++) {
      const cf = confirmOf(d, i);
      const due = slotDueAmount(vals, i).total;
      const hasVal = Object.keys(vals).some((k) => Array.isArray(vals[k]) && (Number(vals[k][i]) || 0) !== 0);
      if (!(cf && cf.ts) && !hasVal) continue;
      const name = staffNameAt(d, monthStaff, i) || `NV ${i + 1}`;
      const key = normalizeViText(name) || `nv${i + 1}`;
      const g = per.get(key) || { name, shifts: 0, due: 0, diff: 0, diffCount: 0, pending: 0 };
      if (cf && cf.ts) {
        const diff = Math.round(Number(cf.diff) || 0);
        g.shifts++;
        shifts++;
        g.due += due;
        totalDue += due;
        if (diff) {
          g.diff += diff;
          g.diffCount++;
          totalDiff += diff;
          diffCount++;
        }
      } else {
        g.pending++;
        pending++;
      }
      per.set(key, g);
    }
  });
  const lines = [`📅 BÁO CÁO TUẦN ${fromStr} – ${toStr} — ${storeName}`];
  if (!per.size) return lines.concat("Không có số liệu chốt tiền trong tuần.").join("\n");
  lines.push(`💰 Tổng phải nộp (ca đã chốt): ${fmtVnd(totalDue)}đ • ${shifts} ca`);
  lines.push(diffCount ? `⚖️ Tổng lệch: ${fmtVndSigned(totalDiff)}đ (${diffCount} lần)` : "⚖️ Không có lần lệch nào");
  if (pending) lines.push(`⏳ Còn ${pending} ca có số nhưng chưa xác nhận chốt tiền`);
  lines.push("", "👥 Theo nhân viên:");
  Array.from(per.values()).sort((a, b) => Math.abs(b.diff) - Math.abs(a.diff) || b.due - a.due).forEach((g) => {
    const parts = [`${g.shifts} ca`, `nộp ${fmtVnd(g.due)}đ`];
    parts.push(g.diffCount ? `lệch ${fmtVndSigned(g.diff)}đ (${g.diffCount} lần)` : "khớp");
    if (g.pending) parts.push(`${g.pending} ca chưa chốt`);
    lines.push(`• ${g.name}: ${parts.join(" • ")}`);
  });
  return lines.join("\n");
}
async function runCronWeeklyForStore({ env, accessToken, storeId, pubCfg, nowMs, deps }) {
  const mon = getVietnamDateParts(nowMs - 7 * 864e5);
  const sun = getVietnamDateParts(nowMs - 864e5);
  const dedupeKey = `cron_week_${mon.year}_${mon.month}_d${mon.day}`;
  const alreadySent = await rtdbRequest(env, accessToken, `stores/${storeId}/notifySent/${dedupeKey}`, null, deps).catch(() => null);
  if (alreadySent && alreadySent.ok) return { storeId, skipped: "ALREADY_SENT", dedupeKey };
  const failed = await rtdbRequest(env, accessToken, `stores/${storeId}/notifyFailed/${dedupeKey}`, null, deps).catch(() => null);
  if (failed && (Number(failed.attempts) || 0) >= CATCHUP_MAX_ATTEMPTS) return { storeId, skipped: "GAVE_UP", dedupeKey };
  const fmtD = (p) => `${String(p.day).padStart(2, "0")}/${String(p.month).padStart(2, "0")}`;
  const months = {};
  const entries = [];
  let readError = "";
  for (let k = 7; k >= 1; k--) {
    const p = getVietnamDateParts(nowMs - k * 864e5);
    const mk = `${p.year}-${String(p.month).padStart(2, "0")}`;
    if (!months[mk]) {
      months[mk] = await loadMonthData(env, accessToken, storeId, mk, deps);
      if (months[mk].readError) readError = months[mk].readError;
    }
    entries.push({ dateStr: fmtD(p), dayObj: months[mk].days[p.day] || {}, monthStaff: months[mk].monthStaff });
  }
  if (readError) {
    await markCronEodFailed(env, accessToken, storeId, dedupeKey, nowMs, { error: `READ_FAILED ${readError}`.slice(0, 200) }, deps);
    return { storeId, ok: false, dedupeKey, readError, weekly: true };
  }
  const secCfg = await rtdbRequest(env, accessToken, `stores/${storeId}/notifySecrets`, null, deps).catch(() => null);
  const storeName = String(pubCfg.storeName || storeId);
  const text = buildWeeklyReportText({ storeName, fromStr: fmtD(mon), toStr: `${fmtD(sun)}/${sun.year}`, entries });
  const results = await dispatchToChannels(getEffectiveChannelConfig(env, pubCfg, secCfg), {
    storeId,
    storeName,
    eventType: "weekly_cron",
    title: `Báo cáo tuần ${fmtD(mon)} – ${fmtD(sun)}`,
    text,
    sentAt: new Date(nowMs).toISOString()
  }, deps);
  const anyOk = results.some((r) => r.ok);
  if (anyOk) {
    await rtdbRequest(env, accessToken, `stores/${storeId}/notifySent/${dedupeKey}`, {
      method: "PUT",
      body: { ok: true, eventType: "weekly_cron", by: "worker-cron", sentAt: new Date(nowMs).toISOString(), channels: results.map((r) => ({ channel: r.channel, target: r.target, ok: r.ok, error: r.error || "" })) }
    }, deps).catch(() => {
    });
    await rtdbRequest(env, accessToken, `stores/${storeId}/notifyFailed/${dedupeKey}`, { method: "DELETE" }, deps).catch(() => {
    });
  } else {
    await markCronEodFailed(env, accessToken, storeId, dedupeKey, nowMs, { error: String(results[0] && results[0].error || "NO_CHANNEL").slice(0, 200) }, deps);
  }
  return { storeId, ok: anyOk, dedupeKey, weekly: true, channels: results };
}
function applyNotifyScheduleV2(cfg) {
  if (!cfg || typeof cfg !== "object") return cfg;
  if (Number(cfg.notifySchedVer) === 2) return cfg;
  return {
    ...cfg,
    notifySchedVer: 2,
    remindPending: true,
    remindHourVN: DEFAULT_REMIND_HOUR_VN,
    remindMinuteVN: DEFAULT_REMIND_MINUTE_VN
  };
}
function storeNoteLines(note, knownSet) {
  return String(note || "").split("\n").map((l) => l.trim()).filter((l) => {
    if (!l || /^📝\s*Lý do lệch/u.test(l)) return false;
    const core = l.replace(/^[•\-]\s*[^:]{1,60}:\s*/u, "").trim().toLowerCase();
    return !(core && knownSet && knownSet.has(core));
  });
}
function staffNameOf(d, monthStaff, i) {
  const rawSt = d.dayStaffOverrides && d.dayStaffOverrides[String(i)] || monthStaff[i];
  const name = rawSt && typeof rawSt === "object" ? String(rawSt.name || "").trim() : String(rawSt || "").trim();
  return name;
}
function buildCronShift1Text({ storeId, storeName, dateStr, timeStr, dayObj, monthStaff, eodTimeStr }) {
  const d = dayObj && typeof dayObj === "object" ? dayObj : {};
  const staff = Array.isArray(monthStaff) ? monthStaff : [];
  const vals = d.vals && typeof d.vals === "object" ? d.vals : {};
  const shifts = Array.isArray(d.staffShifts) ? d.staffShifts : [];
  const notes = Array.isArray(d.staffNotes) ? d.staffNotes : [];
  const denoms = Array.isArray(d.staffDenoms) ? d.staffDenoms : [];
  const lines = [
    `🕓 TỔNG KẾT CA 1 (${timeStr || "16:00"}) — ${String(storeName || storeId || "Cửa hàng")}`,
    `📅 Ngày: ${dateStr}${d.locked ? " • 🔒 Đã khóa sổ" : ""}`
  ];
  const rows = [];
  const noteLines = [];
  let done = 0, total = 0, diffSum = 0, bmSum = 0, dvSum = 0;
  for (let i = 0; i < 9; i++) {
    if (shifts[i] !== "ca1") continue;
    const name = staffNameOf(d, staff, i);
    const cf = Array.isArray(d.staffConfirms) ? d.staffConfirms[i] : d.staffConfirms && d.staffConfirms[i];
    const den = Array.isArray(denoms[i]) ? denoms[i] : null;
    const cash = den ? den.reduce((a, q, idx) => a + (Number(q) || 0) * (DENOMS[idx] || 0), 0) : 0;
    const hasVal = Object.keys(vals).some((k) => Array.isArray(vals[k]) && (Number(vals[k][i]) || 0) !== 0);
    if (!name && !hasVal && !cash && !(cf && cf.ts)) continue;
    const label = name || `NV ${i + 1}`;
    total++;
    const due = slotDueAmount(vals, i);
    bmSum += due.bm;
    dvSum += due.dv;
    if (cf && cf.ts) {
      done++;
      diffSum += Math.round(Number(cf.diff) || 0);
      rows.push(`• ${label} ${cf.time || "—"} • ${staffBmDvTxt(due)} • ${staffDiffTxt(cf)}`);
    } else {
      rows.push(`• ${label} ⏳ chưa chốt • TM đã đếm ${fmtVnd(cash)}đ`);
    }
    const nl = staffNoteLine(label, cf, notes[i]);
    if (nl) noteLines.push(nl);
  }
  if (!total) {
    lines.push("", "👥 Hôm nay chưa có nhân viên nào chọn Ca 1.");
  } else {
    lines.push(`👥 Ca 1: ${done}/${total} NV đã chốt tiền${done ? ` • Tổng lệch: ${fmtVndSigned(diffSum)}đ` : ""}`);
    if (bmSum || dvSum) lines.push(`💰 Tổng nộp ca 1: ${fmtVnd(bmSum + dvSum)}đ`, `📱 Bán máy: ${fmtVnd(bmSum)}đ`, `🛠 Dịch vụ: ${fmtVnd(dvSum)}đ`);
    lines.push("", ...rows);
    if (noteLines.length) lines.push("", "📝 Ghi chú ca 1:", ...noteLines);
  }
  if (eodTimeStr) lines.push("", `Tổng kết cuối ngày lúc ${eodTimeStr}.`);
  return lines.join("\n").slice(0, TG_MAX_TOTAL_CHARS);
}
async function runCronRemindForStore({ env, accessToken, storeId, pubCfg, mk, vn, dateStr, nowMs, deps, eodTimeStr }) {
  const dedupeKey = `cron_midday_${vn.year}_${vn.month}_d${vn.day}`;
  const alreadySent = await rtdbRequest(env, accessToken, `stores/${storeId}/notifySent/${dedupeKey}`, null, deps).catch(() => null);
  if (alreadySent && alreadySent.ok) return { storeId, skipped: "REMIND_ALREADY_SENT", dedupeKey };
  const { dayObj, monthStaff, secCfg, readError } = await loadCronDayData(env, accessToken, storeId, mk, vn.day, deps);
  if (readError) return { storeId, ok: false, remind: true, dedupeKey, readError, channels: [] };
  const pending = dayObj.locked ? [] : listPendingStaff(dayObj, monthStaff);
  const storeName = String(pubCfg.storeName || storeId);
  const text = buildCronShift1Text({ storeId, storeName, dateStr, timeStr: hhmm(vn.hour, vn.minute), dayObj, monthStaff, eodTimeStr });
  const results = await dispatchToChannels(getEffectiveChannelConfig(env, pubCfg, secCfg), {
    storeId,
    storeName,
    eventType: "remind_cron",
    title: `Tổng kết ca 1 ${dateStr}`,
    text,
    sentAt: new Date(nowMs).toISOString(),
    extra: { pending: pending.map((p) => p.name) }
  }, deps);
  const anyOk = results.some((r) => r.ok);
  if (anyOk) {
    await rtdbRequest(env, accessToken, `stores/${storeId}/notifySent/${dedupeKey}`, {
      method: "PUT",
      body: { ok: true, eventType: "remind_cron", by: "worker-cron", sentAt: new Date(nowMs).toISOString(), channels: results }
    }, deps).catch(() => {
    });
  }
  return { storeId, ok: anyOk, remind: true, dedupeKey, pending: pending.length, channels: results };
}

// worker/src/07-cron-eod.js
function getVietnamDateParts(nowMs) {
  const vn = new Date(Number(nowMs || Date.now()) + 7 * 36e5);
  return {
    year: vn.getUTCFullYear(),
    month: vn.getUTCMonth() + 1,
    day: vn.getUTCDate(),
    hour: vn.getUTCHours(),
    minute: vn.getUTCMinutes(),
    weekday: vn.getUTCDay()
    // 0 = Chủ nhật, 1 = thứ Hai
  };
}
function fmtVnd(n) {
  const v = Math.round(Number(n) || 0);
  return v.toLocaleString("vi-VN");
}
function fmtVndSigned(n) {
  const v = Math.round(Number(n) || 0);
  return (v > 0 ? "+" : "") + v.toLocaleString("vi-VN");
}
var CRON_BM_ROW_SIGNS = {
  erp: 1,
  mb_qr_code: -1,
  onepay: -1,
  payoo: -1,
  vnpay: -1,
  tragop_payoo_online: -1,
  vnp_online: -1,
  kredivo_online: -1,
  voucher: -1,
  momo_online: -1,
  mb_qr_online: -1,
  mb_qr_dv: -1,
  ck_nh_online: -1,
  tragop_taichinh: -1,
  thukhac_erp: 1,
  giamtru_erp: -1
};
var CRON_DV_ROW_SIGNS = {
  dv098: 1,
  bank: 1,
  sim_online: -1,
  cuoc: 1,
  cmgs: 1,
  giamtru_dv: -1,
  thukhac_dv: 1,
  ck_dv: -1,
  cuoc_truoc: 1
};
var CRON_ALL_ROW_KEYS = [...Object.keys(CRON_BM_ROW_SIGNS), ...Object.keys(CRON_DV_ROW_SIGNS)];
function staffNoteParts(cf, noteStr) {
  const parts = [];
  let reason = String(cf && cf.reason || "").trim();
  String(noteStr || "").split("\n").map((l) => l.trim()).filter(Boolean).forEach((l) => {
    const m = l.match(/^📝\s*Lý do lệch[^:]*:\s*(.*)$/u);
    if (m) {
      if (!reason) reason = m[1].trim();
    } else parts.push(l);
  });
  if (reason && !parts.some((x) => x.toLowerCase().includes(reason.toLowerCase()))) parts.push(reason);
  return parts;
}
function staffNoteLine(label, cf, noteStr, knownSet) {
  const parts = staffNoteParts(cf, noteStr);
  if (!parts.length) return "";
  if (knownSet) parts.forEach((x) => knownSet.add(x.trim().toLowerCase()));
  const diff = Math.round(Number(cf && cf.ts ? cf.diff : 0) || 0);
  return `- ${label}${diff ? ` (${fmtVndSigned(diff)}đ)` : ""}: ${parts.join("; ").slice(0, 300)}`;
}
function staffBmDvTxt(due) {
  return `BM ${fmtVnd(due.bm)}đ • DV ${fmtVnd(due.dv)}đ`;
}
function staffDiffTxt(cf) {
  const diff = Math.round(Number(cf && cf.diff) || 0);
  return diff ? `lệch ${fmtVndSigned(diff)}đ` : "khớp";
}
function buildCronEodReportText(opts) {
  const storeName = String(opts && opts.storeName || opts && opts.storeId || "Cửa hàng");
  const dateStr = String(opts && opts.dateStr || "");
  const d = opts && opts.dayObj && typeof opts.dayObj === "object" ? opts.dayObj : {};
  const monthStaff = Array.isArray(opts && opts.monthStaff) ? opts.monthStaff : [];
  const lockedTxt = d.locked ? "🔒 Đã khóa sổ" : "🔓 Chưa khóa sổ";
  const lines = [
    `📊 TỔNG KẾT CUỐI NGÀY (TỰ ĐỘNG) — ${storeName}`,
    `📅 Ngày: ${dateStr} • ${lockedTxt}`
  ];
  const vals = d.vals && typeof d.vals === "object" ? d.vals : {};
  const confirms = Array.isArray(d.staffConfirms) ? d.staffConfirms : Object.values(d.staffConfirms || {});
  const staffDenoms = Array.isArray(d.staffDenoms) ? d.staffDenoms : [];
  const staffNotes = Array.isArray(d.staffNotes) ? d.staffNotes : [];
  let totalBM = 0;
  let totalDV = 0;
  let totalCashSubmitted = 0;
  const staffSummary = [];
  const noteLines = [];
  const knownNotes = /* @__PURE__ */ new Set();
  for (let i = 0; i < 9; i++) {
    const rawSt = d.dayStaffOverrides && d.dayStaffOverrides[String(i)] || monthStaff[i];
    const name = rawSt && typeof rawSt === "object" ? String(rawSt.name || "").trim() : String(rawSt || "").trim();
    const cf = Array.isArray(d.staffConfirms) ? d.staffConfirms[i] : d.staffConfirms && d.staffConfirms[i];
    const den = Array.isArray(staffDenoms[i]) ? staffDenoms[i] : null;
    const cashDenom = den ? den.reduce((acc, q, idx) => acc + (Number(q) || 0) * (DENOMS[idx] || 0), 0) : 0;
    const hasVal = Object.keys(vals).some((k) => Array.isArray(vals[k]) && (Number(vals[k][i]) || 0) !== 0);
    const noteStr = String(staffNotes[i] || "").trim();
    Object.keys(CRON_BM_ROW_SIGNS).forEach((k) => {
      if (Array.isArray(vals[k])) totalBM += (Number(vals[k][i]) || 0) * CRON_BM_ROW_SIGNS[k];
    });
    Object.keys(CRON_DV_ROW_SIGNS).forEach((k) => {
      if (Array.isArray(vals[k])) totalDV += (Number(vals[k][i]) || 0) * CRON_DV_ROW_SIGNS[k];
    });
    totalCashSubmitted += cashDenom;
    if (cf && cf.ts) {
      staffSummary.push(`• ${name || "NV " + (i + 1)} ${cf.time || "—"} • ${staffBmDvTxt(slotDueAmount(vals, i))} • ${staffDiffTxt(cf)}`);
    } else if (hasVal || cashDenom > 0) {
      staffSummary.push(`• ${name || "NV " + (i + 1)} ⏳ chưa chốt • TM đã đếm ${fmtVnd(cashDenom)}đ`);
    }
    const nl = staffNoteLine(name || "NV " + (i + 1), cf, noteStr, knownNotes);
    if (nl) noteLines.push(nl);
  }
  const totalChot = totalBM + totalDV;
  if (totalChot !== 0) {
    lines.push(`💰 Tổng nộp: ${fmtVnd(totalChot)}đ`);
    lines.push(`📱 Bán máy: ${fmtVnd(totalBM)}đ`);
    lines.push(`🛠 Dịch vụ: ${fmtVnd(totalDV)}đ`);
    lines.push(`⚖️ Tổng lệch: ${fmtVndSigned(totalCashSubmitted - totalChot)}đ (tiền mặt NV đếm ${fmtVnd(totalCashSubmitted)}đ)`);
  } else if (totalCashSubmitted > 0) {
    lines.push(`💵 Tổng tiền mặt NV đếm: ${fmtVnd(totalCashSubmitted)}đ`);
  }
  const hd = d.hd098 && Array.isArray(d.hd098.rows) && d.hd098.rows.length ? d.hd098 : null;
  if (hd) {
    const hdSum = hd.rows.reduce((a, r) => a + (Math.round(Number(r && r.amt)) || 0), 0);
    lines.push(`🧾 Đã lập HĐ 098: ${fmtVnd(hdSum)}đ (${hd.rows.length} dòng)`);
  } else {
    lines.push("🧾 Chưa lập HĐ 098 (chưa nạp báo cáo BCCS2)");
  }
  if (staffSummary.length) {
    lines.push("");
    lines.push("👥 Chi tiết nhân viên:");
    staffSummary.forEach((l) => lines.push(l));
  } else if (!confirms.some((c) => c && c.ts)) {
    lines.push("👥 Chưa có dữ liệu chốt tiền của nhân viên trong ngày.");
  }
  const storeLines = storeNoteLines(d.note, knownNotes);
  if (noteLines.length || storeLines.length) {
    lines.push("");
    lines.push("📝 Ghi chú trong ngày:");
    if (storeLines.length) lines.push(`- Cửa hàng: ${storeLines.join("\n  ")}`);
    noteLines.forEach((l) => lines.push(l));
  }
  return lines.join("\n").slice(0, TG_MAX_TOTAL_CHARS);
}
function parseFiniteIntOpt(v) {
  if (v === void 0 || v === null || v === "") return null;
  const n = Number(v);
  return Number.isFinite(n) ? Math.trunc(n) : null;
}
function cronSlotHasManagerData(dayObj, i) {
  const vals = dayObj && dayObj.vals && typeof dayObj.vals === "object" ? dayObj.vals : {};
  for (const k of Object.keys(vals)) {
    if (Array.isArray(vals[k]) && (Number(vals[k][i]) || 0) !== 0) return true;
  }
  const denoms = Array.isArray(dayObj.staffDenoms) ? dayObj.staffDenoms[i] : null;
  if (Array.isArray(denoms) && denoms.some((q) => (Number(q) || 0) !== 0)) return true;
  if (Array.isArray(dayObj.staffNotes) && String(dayObj.staffNotes[i] || "").trim()) return true;
  if (Array.isArray(dayObj.staffConfirms) && dayObj.staffConfirms[i]) return true;
  for (const ck of ["ckClaims", "cardClaims"]) {
    const list = Array.isArray(dayObj[ck]) ? dayObj[ck][i] : null;
    if (Array.isArray(list) && list.length) return true;
  }
  if (Array.isArray(dayObj.cardItems) && dayObj.cardItems.some((it) => it && (typeof it.staffIdx === "number" || typeof it.staffIdx === "string" && it.staffIdx.trim() !== "") && Number(it.staffIdx) === i)) return true;
  return false;
}
function mergeCronDay(rawDay, rawDayStaff) {
  const unwrappedDay = unwrapRtdbPayload(rawDay);
  const dayObj = unwrappedDay && typeof unwrappedDay === "object" ? JSON.parse(JSON.stringify(unwrappedDay)) : {};
  if (rawDayStaff && typeof rawDayStaff === "object" && !dayObj.locked) {
    if (!dayObj.vals || typeof dayObj.vals !== "object") dayObj.vals = {};
    if (!Array.isArray(dayObj.staffDenoms)) dayObj.staffDenoms = Array.from({ length: 9 }, () => Array(9).fill(0));
    if (!Array.isArray(dayObj.staffNotes)) dayObj.staffNotes = Array(9).fill("");
    if (!Array.isArray(dayObj.staffConfirms)) dayObj.staffConfirms = Array(9).fill(null);
    const dayUpdatedAt = Number(rawDay && rawDay.updatedAt) || 0;
    for (let i = 0; i < 9; i++) {
      const slotNode = rawDayStaff[String(i)];
      if (!slotNode) continue;
      const slotObj = unwrapRtdbPayload(slotNode);
      if (!slotObj || typeof slotObj !== "object") continue;
      const slotMergedAt = Number(dayObj.slotMergedAt && dayObj.slotMergedAt[String(i)]) || 0;
      const slotUpdatedAt = Number(slotNode.updatedAt) || 0;
      const shouldApply = slotMergedAt > 0 ? slotUpdatedAt > slotMergedAt : dayUpdatedAt === 0 || slotUpdatedAt >= dayUpdatedAt || !cronSlotHasManagerData(dayObj, i);
      if (shouldApply) {
        if (Array.isArray(slotObj.staffDenoms)) dayObj.staffDenoms[i] = slotObj.staffDenoms;
        if (typeof slotObj.staffNote === "string") dayObj.staffNotes[i] = slotObj.staffNote;
        if (slotObj.staffShift === "ca1" || slotObj.staffShift === "ca2") {
          if (!Array.isArray(dayObj.staffShifts)) dayObj.staffShifts = Array(9).fill("ca2");
          dayObj.staffShifts[i] = slotObj.staffShift;
        }
        if (slotObj.staffConfirm === null) dayObj.staffConfirms[i] = null;
        else if (slotObj.staffConfirm && typeof slotObj.staffConfirm === "object") dayObj.staffConfirms[i] = slotObj.staffConfirm;
        if (slotObj.vals && typeof slotObj.vals === "object") {
          for (const k of CRON_ALL_ROW_KEYS) {
            if (Array.isArray(dayObj.vals[k])) dayObj.vals[k][i] = 0;
          }
          Object.keys(slotObj.vals).forEach((k) => {
            if (!Array.isArray(dayObj.vals[k])) dayObj.vals[k] = Array(9).fill(0);
            dayObj.vals[k][i] = Number(slotObj.vals[k]) || 0;
          });
        }
      }
    }
  }
  return dayObj;
}
async function loadCronDayData(env, accessToken, storeId, mk, day, deps) {
  const readErrors = [];
  let dataReadErrors = 0;
  const safeRead = (path) => rtdbRequest(env, accessToken, path, null, deps).catch((e) => {
    readErrors.push(`${path.split("/").slice(-2).join("/")}: ${String(e && e.message || e).slice(0, 80)}`);
    if (!/\/notifySecrets$/.test(path)) dataReadErrors++;
    return null;
  });
  const [rawDay, rawDayStaff, rawMeta, rawStaff, secCfg] = await Promise.all([
    safeRead(`stores/${storeId}/months/${mk}/days/${day}`),
    safeRead(`stores/${storeId}/months/${mk}/dayStaff/${day}`),
    safeRead(`stores/${storeId}/months/${mk}/meta`),
    safeRead(`stores/${storeId}/months/${mk}/staff`),
    safeRead(`stores/${storeId}/notifySecrets`)
  ]);
  const dayObj = mergeCronDay(rawDay, rawDayStaff);
  const metaObj = unwrapRtdbPayload(rawMeta) || {};
  const monthStaff = Array.isArray(metaObj.staff) ? metaObj.staff : Array.isArray(rawStaff) ? rawStaff : [];
  return { dayObj, monthStaff, secCfg, readError: readErrors.length ? readErrors.join("; ") : "", dataReadError: dataReadErrors > 0 };
}
async function discoverCronStoreIds(env, accessToken, deps) {
  let storeIds = String(env && env.CRON_EOD_STORE_IDS || "").split(",").map(sanitizeStoreId).filter(Boolean);
  if (!storeIds.length) {
    const storesShallow = await rtdbRequest(env, accessToken, "stores", { shallow: true }, deps).catch(() => null);
    storeIds = storesShallow && typeof storesShallow === "object" ? Object.keys(storesShallow).map(sanitizeStoreId).filter(Boolean) : [];
  }
  if (!storeIds.length) {
    const dSid = sanitizeStoreId(env && env.DEFAULT_STORE_ID || DEFAULT_STORE_ID_FALLBACK);
    if (dSid) storeIds = [dSid];
  }
  return storeIds;
}
function listPendingStaff(dayObj, monthStaff) {
  const d = dayObj && typeof dayObj === "object" ? dayObj : {};
  const staff = Array.isArray(monthStaff) ? monthStaff : [];
  const vals = d.vals && typeof d.vals === "object" ? d.vals : {};
  const staffDenoms = Array.isArray(d.staffDenoms) ? d.staffDenoms : [];
  const out = [];
  for (let i = 0; i < 9; i++) {
    const rawSt = d.dayStaffOverrides && d.dayStaffOverrides[String(i)] || staff[i];
    const name = rawSt && typeof rawSt === "object" ? String(rawSt.name || "").trim() : String(rawSt || "").trim();
    const cf = Array.isArray(d.staffConfirms) ? d.staffConfirms[i] : d.staffConfirms && d.staffConfirms[i];
    if (cf && cf.ts) continue;
    const den = Array.isArray(staffDenoms[i]) ? staffDenoms[i] : null;
    const cash = den ? den.reduce((acc, q, idx) => acc + (Number(q) || 0) * (DENOMS[idx] || 0), 0) : 0;
    const hasVal = Object.keys(vals).some((k) => Array.isArray(vals[k]) && (Number(vals[k][i]) || 0) !== 0);
    if (hasVal || cash > 0) out.push({ slot: i, name: name || `NV ${i + 1}`, cash });
  }
  return out;
}
function buildCronRemindText(opts) {
  const storeName = String(opts && opts.storeName || opts && opts.storeId || "Cửa hàng");
  const pending = Array.isArray(opts && opts.pending) ? opts.pending : [];
  const lines = [
    `⏰ NHẮC CHỐT TIỀN — ${storeName}`,
    `📅 Ngày: ${String(opts && opts.dateStr || "")} • ${String(opts && opts.timeStr || "")}`,
    `Còn ${pending.length} nhân viên CHƯA xác nhận chốt tiền:`
  ];
  pending.forEach((p) => lines.push(`• ${p.name}${p.cash > 0 ? ` (đã đếm tiền mặt ${fmtVnd(p.cash)}đ)` : ""}`));
  if (opts && opts.eodTimeStr) lines.push("", `Tổng kết tự động lúc ${opts.eodTimeStr}.`);
  return lines.join("\n").slice(0, TG_MAX_TOTAL_CHARS);
}
function hhmm(h, m) {
  return `${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}`;
}
async function runScheduledEod(event, env, deps) {
  const hasSA = Boolean(getProjectId(env) && env && env.FIREBASE_CLIENT_EMAIL && env.FIREBASE_PRIVATE_KEY && getDbBaseUrl(env));
  if (!hasSA) return { ok: false, skipped: "NO_SERVICE_ACCOUNT" };
  const accessToken = await getGoogleAccessToken(env, deps);
  const nowMs = getNowMs(deps);
  const vn = getVietnamDateParts(nowMs);
  const mk = `${vn.year}-${String(vn.month).padStart(2, "0")}`;
  const dateStr = `${String(vn.day).padStart(2, "0")}/${String(vn.month).padStart(2, "0")}/${vn.year}`;
  const storeIds = await discoverCronStoreIds(env, accessToken, deps);
  const processed = [];
  for (const storeId of storeIds) {
    try {
      await runScheduledEodForStore({ env, accessToken, storeId, vn, mk, dateStr, nowMs, deps, processed });
    } catch (e) {
      const dedupeKey = `cron_eod_${vn.year}_${vn.month}_d${vn.day}`;
      processed.push({ storeId, ok: false, error: String(e && e.message || e).slice(0, 200) });
      await markCronEodFailed(env, accessToken, storeId, dedupeKey, nowMs, { error: String(e && e.message || e).slice(0, 200) }, deps);
    }
  }
  return { ok: true, mk, day: vn.day, processed };
}
async function runScheduledEodForStore({ env, accessToken, storeId, vn, mk, dateStr, nowMs, deps, processed }) {
  {
    const rawSecPub = await rtdbRequest(env, accessToken, `stores/${storeId}/securityPublic`, null, deps).catch(() => null);
    const secPub = unwrapRtdbPayload(rawSecPub);
    const pubCfg = applyNotifyScheduleV2(secPub && secPub.gatewayCfg || rawSecPub && rawSecPub.gatewayCfg || null);
    if (!pubCfg || !pubCfg.notifyEnabled || !pubCfg.autoCronEod) {
      processed.push({ storeId, skipped: "DISABLED" });
      return;
    }
    const cutoffHour = parseFiniteIntOpt(pubCfg.eodHourVN) ?? parseFiniteIntOpt(env && env.EOD_CRON_HOUR_VN) ?? DEFAULT_EOD_HOUR_VN;
    const cutoffMin = parseFiniteIntOpt(pubCfg.eodMinuteVN) ?? parseFiniteIntOpt(env && env.EOD_CRON_MINUTE_VN) ?? DEFAULT_EOD_MINUTE_VN;
    const nowMin = vn.hour * 60 + vn.minute;
    if (nowMin < cutoffHour * 60 + cutoffMin) {
      const remindHour = parseFiniteIntOpt(pubCfg.remindHourVN) ?? parseFiniteIntOpt(env && env.REMIND_CRON_HOUR_VN) ?? DEFAULT_REMIND_HOUR_VN;
      const remindMin = parseFiniteIntOpt(pubCfg.remindMinuteVN) ?? parseFiniteIntOpt(env && env.REMIND_CRON_MINUTE_VN) ?? DEFAULT_REMIND_MINUTE_VN;
      if (nowMin >= CATCHUP_FROM_MIN_VN) {
        const yVn = getVietnamDateParts(nowMs - 864e5);
        const catchUp = await runCronEodForStore({ env, accessToken, storeId, pubCfg, vn: yVn, nowMs, deps, catchUp: true });
        if (!catchUp.skipped) processed.push(catchUp);
      }
      if (nowMin >= CATCHUP_FROM_MIN_VN) await markCronEodPending(env, accessToken, storeId, vn, nowMs, deps);
      if (vn.weekday === 1 && nowMin >= WEEKLY_FROM_MIN_VN && pubCfg.weeklyReport === true) {
        const wk = await runCronWeeklyForStore({ env, accessToken, storeId, pubCfg, nowMs, deps });
        if (!wk.skipped) processed.push(wk);
      }
      if (pubCfg.remindPending === false || nowMin < remindHour * 60 + remindMin) {
        processed.push({ storeId, skipped: "BEFORE_CUTOFF", vnTime: `${vn.hour}:${String(vn.minute).padStart(2, "0")}` });
        return;
      }
      processed.push(await runCronRemindForStore({
        env,
        accessToken,
        storeId,
        pubCfg,
        mk,
        vn,
        dateStr,
        nowMs,
        deps,
        eodTimeStr: hhmm(cutoffHour, cutoffMin)
      }));
      return;
    }
    processed.push(await runCronEodForStore({ env, accessToken, storeId, pubCfg, vn, nowMs, deps }));
  }
}
var CATCHUP_FROM_MIN_VN = 7 * 60;
var CATCHUP_MAX_ATTEMPTS = 8;
function cronEodKey(vn) {
  return `cron_eod_${vn.year}_${vn.month}_d${vn.day}`;
}
async function markCronEodPending(env, accessToken, storeId, vn, nowMs, deps) {
  const key = cronEodKey(vn);
  const sent = await rtdbRequest(env, accessToken, `stores/${storeId}/notifySent/${key}`, null, deps).catch(() => null);
  if (sent && sent.ok) return;
  const cur = await rtdbRequest(env, accessToken, `stores/${storeId}/notifyFailed/${key}`, null, deps).catch(() => void 0);
  if (cur !== null) return;
  await rtdbRequest(env, accessToken, `stores/${storeId}/notifyFailed/${key}`, {
    method: "PUT",
    body: { pending: true, markedAt: new Date(nowMs).toISOString() }
  }, deps).catch(() => {
  });
}
async function markCronEodFailed(env, accessToken, storeId, key, nowMs, extra, deps) {
  const path = `stores/${storeId}/notifyFailed/${key}`;
  const cur = await rtdbRequest(env, accessToken, path, null, deps).catch(() => null);
  const prev = cur && typeof cur === "object" ? cur : {};
  await rtdbRequest(env, accessToken, path, {
    method: "PUT",
    body: {
      failedAt: new Date(nowMs).toISOString(),
      attempts: (Number(prev.attempts) || 0) + 1,
      ...prev.progress && typeof prev.progress === "object" ? { progress: prev.progress } : {},
      ...extra || {}
    }
  }, deps).catch(() => {
  });
}
async function runCronEodForStore({ env, accessToken, storeId, pubCfg, vn, nowMs, deps, catchUp }) {
  const dedupeKey = cronEodKey(vn);
  const failPath = `stores/${storeId}/notifyFailed/${dedupeKey}`;
  const failed = await rtdbRequest(env, accessToken, failPath, null, deps).catch(() => null);
  if (catchUp) {
    if (!failed) return { storeId, skipped: "NO_CATCHUP", dedupeKey };
    if ((Number(failed.attempts) || 0) >= CATCHUP_MAX_ATTEMPTS) return { storeId, skipped: "CATCHUP_GAVE_UP", dedupeKey };
  }
  const alreadySent = await rtdbRequest(env, accessToken, `stores/${storeId}/notifySent/${dedupeKey}`, null, deps).catch(() => null);
  if (alreadySent && alreadySent.ok) return { storeId, skipped: "ALREADY_SENT", dedupeKey };
  const mk = `${vn.year}-${String(vn.month).padStart(2, "0")}`;
  const dateStr = `${String(vn.day).padStart(2, "0")}/${String(vn.month).padStart(2, "0")}/${vn.year}`;
  const { dayObj, monthStaff, secCfg, readError } = await loadCronDayData(env, accessToken, storeId, mk, vn.day, deps);
  if (readError) {
    await markCronEodFailed(env, accessToken, storeId, dedupeKey, nowMs, { error: `READ_FAILED ${readError}`.slice(0, 200) }, deps);
    return { storeId, ok: false, dedupeKey, readError, ...catchUp ? { catchUp: true } : {}, channels: [] };
  }
  const channelCfg = getEffectiveChannelConfig(env, pubCfg, secCfg);
  const storeName = String(pubCfg.storeName || storeId);
  let text = buildCronEodReportText({ storeId, storeName, dateStr, dayObj, monthStaff });
  if (catchUp) text = "⏪ GỬI BÙ (tối qua chưa gửi được)\n" + text;
  const textSig = textFingerprint(text);
  const prevProg = failed && failed.progress && typeof failed.progress === "object" ? failed.progress : {};
  const resume = {};
  Object.keys(prevProg).forEach((k) => {
    const v = prevProg[k];
    if (v && v.done) resume[decodeNotifyKey(k)] = "done";
    else if (v && v.sig === textSig && Number(v.sent) > 0) resume[decodeNotifyKey(k)] = Number(v.sent);
  });
  const results = await dispatchToChannels(channelCfg, {
    storeId,
    storeName,
    eventType: "eod_cron",
    title: `Tổng kết cuối ngày ${dateStr}${catchUp ? " (gửi bù)" : ""}`,
    text,
    resume,
    sentAt: new Date(nowMs).toISOString()
  }, deps);
  const anyOk = results.some((r) => r.ok);
  const allOk = results.length > 0 && results.every((r) => r.ok);
  if (allOk) {
    await rtdbRequest(env, accessToken, `stores/${storeId}/notifySent/${dedupeKey}`, {
      method: "PUT",
      body: {
        ok: true,
        eventType: "eod_cron",
        by: "worker-cron",
        sentAt: new Date(nowMs).toISOString(),
        ...catchUp ? { catchUp: true } : {},
        channels: results.map((r) => ({ channel: r.channel, target: r.target, ok: r.ok, error: r.error || "", ...r.skipped ? { earlier: true } : {} }))
      }
    }, deps).catch(() => {
    });
    await rtdbRequest(env, accessToken, failPath, { method: "DELETE" }, deps).catch(() => {
    });
  } else {
    const progress = {};
    results.forEach((r) => {
      const k = encodeNotifyKey(r.key || `${r.channel}:${r.target}`);
      progress[k] = r.ok ? { done: true } : { sent: Number(r.partsSent) || 0, sig: textSig };
    });
    await rtdbRequest(env, accessToken, failPath, {
      method: "PUT",
      body: {
        failedAt: new Date(nowMs).toISOString(),
        attempts: (Number(failed && failed.attempts) || 0) + 1,
        progress,
        channels: results.map((r) => ({ channel: r.channel, error: String(r.error || "").slice(0, 200) }))
      }
    }, deps).catch(() => {
    });
  }
  return { storeId, ok: anyOk, allOk, dedupeKey, ...catchUp ? { catchUp: true } : {}, channels: results };
}
function textFingerprint(text) {
  const str = String(text || "");
  let h = 2166136261;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 16777619) >>> 0;
  }
  return `${h.toString(16)}_${str.length}`;
}
function encodeNotifyKey(k) {
  return String(k || "").replace(/[.#$\[\]\/%]/g, (ch) => "%" + ch.charCodeAt(0).toString(16).toUpperCase().padStart(2, "0")).slice(0, 700);
}
function decodeNotifyKey(k) {
  return String(k || "").replace(/%([0-9A-F]{2})/g, (_, h) => String.fromCharCode(parseInt(h, 16)));
}

// worker/src/10-telegram-bot.js
function buildTgHd098DayPicker(ym, dayList) {
  const pm = parseYm(ym);
  const rows = [];
  let row = [];
  for (const d of dayList) {
    row.push({ text: String(d), callback_data: `hd:${ym}:${d}` });
    if (row.length === 7) {
      rows.push(row);
      row = [];
    }
  }
  if (row.length) rows.push(row);
  const prev = pm.month === 1 ? { year: pm.year - 1, month: 12 } : { year: pm.year, month: pm.month - 1 };
  rows.push([{ text: `◀ Tháng ${prev.month}/${prev.year}`, callback_data: `ph:${ymOf(prev)}` }, ...TG_BACK_ROW]);
  return { inline_keyboard: rows };
}
function tgHelpText(storeName) {
  return [
    `🤖 Lệnh tra cứu — ${storeName}`,
    "/homnay — tổng tiền cửa hàng hôm nay • /chonngay — chọn ngày để xem.",
    "/nv Tên [ngày] — tiền nộp của 1 nhân viên (vd: /nv An 5). Bỏ ngày = hôm nay; gõ /nv không kèm tên để chọn nhân viên.",
    "/ngay [ngày] — tổng tiền cửa hàng 1 ngày (vd: /ngay 5, /ngay 5/11).",
    "/chuachot [ngày] — ai chưa xác nhận chốt tiền (mặc định hôm nay).",
    "/lech [tháng] — các lần nhân viên lệch tiền trong tháng (vd: /lech, /lech 11).",
    "/tongthang [tháng] — tổng tiền cả tháng của cửa hàng (vd: /tongthang 11/2026).",
    "/hd098 [ngày] — Hóa đơn 098 đã lập của 1 ngày (vd: /hd098 5, /hd098 5/11).",
    "Ngày ghi số ngày trong tháng này, hoặc ngày/tháng, ngày/tháng/năm.",
    "/menu hoặc /start — bảng nút bấm để tra cứu nhanh, không cần gõ lệnh. Nút ☰ Menu cạnh khung chat cũng có sẵn các lệnh này."
  ].join("\n");
}
async function loadStoreNotifyCfg(env, accessToken, storeId, deps) {
  const [rawSecPub, secCfg] = await Promise.all([
    rtdbRequest(env, accessToken, `stores/${storeId}/securityPublic`, null, deps).catch(() => null),
    rtdbRequest(env, accessToken, `stores/${storeId}/notifySecrets`, null, deps).catch(() => null)
  ]);
  const secPub = unwrapRtdbPayload(rawSecPub);
  const pubCfg = secPub && secPub.gatewayCfg || rawSecPub && rawSecPub.gatewayCfg || {};
  return { pubCfg, secCfg, channelCfg: getEffectiveChannelConfig(env, pubCfg, secCfg) };
}
var TG_READ_FAIL_TEXT = "⚠️ Chưa đọc được số liệu từ Firebase (mạng hoặc máy chủ đang lỗi). Vui lòng thử lại sau ít phút.";
var TgLookupReadError = class extends Error {
};
async function loadLookupDayData(env, accessToken, storeId, mk, day, deps) {
  const r = await loadCronDayData(env, accessToken, storeId, mk, day, deps);
  if (r.dataReadError) throw new TgLookupReadError(r.readError);
  return r;
}
async function loadLookupMonthData(env, accessToken, storeId, mk, deps) {
  const r = await loadMonthData(env, accessToken, storeId, mk, deps);
  if (r.readError) throw new TgLookupReadError(r.readError);
  return r;
}
async function answerTelegramCommand(args) {
  try {
    return await answerTelegramCommandInner(args);
  } catch (e) {
    if (e instanceof TgLookupReadError) return TG_READ_FAIL_TEXT;
    throw e;
  }
}
async function answerTelegramCommandInner({ env, accessToken, storeId, storeName, text, nowMs, deps }) {
  const parsed = parseTelegramCommand(text);
  if (!parsed) return "";
  const vn = getVietnamDateParts(nowMs);
  const { cmd, args } = parsed;
  if (cmd === "help" || cmd === "huongdan") return tgHelpText(storeName);
  if (cmd === "ngay") {
    const p = parseDayArg(args, vn);
    if (!p) return "Ngày không hợp lệ. Ví dụ: /ngay 5 hoặc /ngay 5/11";
    const { dayObj, monthStaff } = await loadLookupDayData(env, accessToken, storeId, monthKeyOf(p), p.day, deps);
    return buildCronEodReportText({ storeId, storeName, dateStr: fmtDate(p), dayObj, monthStaff }).replace("📊 TỔNG KẾT CUỐI NGÀY (TỰ ĐỘNG)", "📊 TRA CỨU NGÀY");
  }
  if (cmd === "nv") {
    const m = /^(.*?)(?:\s+(\d{1,2}(?:[/.-]\d{1,2}(?:[/.-]\d{2,4})?)?))?$/.exec(args);
    const nameQ = (m && m[1] || "").trim();
    if (!nameQ) return "Gõ tên nhân viên. Ví dụ: /nv An 5";
    const p = parseDayArg(m && m[2], vn);
    if (!p) return "Ngày không hợp lệ. Ví dụ: /nv An 5 hoặc /nv An 5/11";
    const { dayObj, monthStaff } = await loadLookupDayData(env, accessToken, storeId, monthKeyOf(p), p.day, deps);
    const found = findStaffSlots(nameQ, dayObj, monthStaff);
    if (!found.length) return `Không tìm thấy nhân viên "${nameQ}" trong ngày ${fmtDate(p)}.`;
    return found.slice(0, 3).map((f) => buildStaffDayText({ storeName, dateStr: fmtDate(p), dayObj, slot: f.slot, name: f.name })).join("\n\n").slice(0, 4096);
  }
  if (cmd === "chuachot") {
    const p = parseDayArg(args, vn);
    if (!p) return "Ngày không hợp lệ. Ví dụ: /chuachot 5";
    const { dayObj, monthStaff } = await loadLookupDayData(env, accessToken, storeId, monthKeyOf(p), p.day, deps);
    if (dayObj.locked) return `🔒 Ngày ${fmtDate(p)} đã khóa sổ.`;
    const pending = listPendingStaff(dayObj, monthStaff);
    if (!pending.length) return `✅ Ngày ${fmtDate(p)}: không còn nhân viên nào chưa xác nhận chốt tiền.`;
    return buildCronRemindText({ storeId, storeName, dateStr: fmtDate(p), timeStr: `lúc ${hhmm(vn.hour, vn.minute)}`, pending }).replace("⏰ NHẮC CHỐT TIỀN", "⏳ CHƯA XÁC NHẬN CHỐT TIỀN");
  }
  if (cmd === "lech" || cmd === "tongthang") {
    const pm = parseMonthArg(args, vn);
    if (!pm) return `Tháng không hợp lệ. Ví dụ: /${cmd} 11 hoặc /${cmd} 11/2026`;
    const { days, monthStaff } = await loadLookupMonthData(env, accessToken, storeId, monthKeyOf(pm), deps);
    if (cmd === "lech") return buildMonthDiffText({ storeName, year: pm.year, month: pm.month, days, monthStaff });
    const isCurrent = pm.year === vn.year && pm.month === vn.month;
    return buildMonthTotalText({ storeName, year: pm.year, month: pm.month, days, monthStaff, uptoDay: isCurrent ? vn.day : 0 });
  }
  if (cmd === "hd098" || cmd === "hd") {
    const p = parseDayArg(args, vn);
    if (!p) return "Ngày không hợp lệ. Ví dụ: /hd098 5 hoặc /hd098 5/11";
    const { dayObj } = await loadLookupDayData(env, accessToken, storeId, monthKeyOf(p), p.day, deps);
    return buildHd098Text({ storeName, dateStr: fmtDate(p), dayObj });
  }
  return "Lệnh chưa hỗ trợ. Gõ /help để xem các lệnh tra cứu.";
}
async function tgCall(token, method, body, deps) {
  const res = await getFetch(deps)(`https://api.telegram.org/bot${encodeURIComponent(token)}/${method}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body)
  });
  return res.ok;
}
async function tgCallJson(token, method, body, deps) {
  const res = await getFetch(deps)(`https://api.telegram.org/bot${encodeURIComponent(token)}/${method}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body)
  });
  return res.json().catch(() => null);
}
async function tgSend(token, chatId, text, replyTo, deps, replyMarkup) {
  const parts = splitTelegramText(text);
  let ok = true;
  for (let i = 0; i < parts.length; i++) {
    const body = { ...buildTelegramPayload(chatId, parts[i]) };
    if (replyTo && i === 0) body.reply_to_message_id = replyTo;
    if (replyMarkup && i === parts.length - 1) body.reply_markup = replyMarkup;
    ok = await tgCall(token, "sendMessage", body, deps) && ok;
  }
  return ok;
}
var TG_MENU_TITLE = "📋 TRA CỨU NHANH — bấm 1 nút:";
function buildTgMenuKeyboard() {
  return {
    inline_keyboard: [
      [{ text: "📊 Hôm nay", callback_data: "td" }, { text: "📅 Chọn ngày", callback_data: "pd" }],
      [{ text: "👤 Tiền nộp NV", callback_data: "pn" }, { text: "⏳ Chưa chốt", callback_data: "cc" }],
      [{ text: "⚖️ Lệch tháng", callback_data: "lt" }, { text: "📈 Tổng tháng", callback_data: "tt" }],
      [{ text: "📄 HĐ 098", callback_data: "ph" }, { text: "❓ Hướng dẫn", callback_data: "h" }]
    ]
  };
}
var TG_BACK_ROW = [{ text: "🏠 Menu", callback_data: "m" }];
var TG_KEYBOARD_BUTTONS = [
  ["📊 Hôm nay", "td"],
  ["📅 Chọn ngày", "pd"],
  ["👤 Tiền nộp NV", "pn"],
  ["⏳ Chưa chốt", "cc"],
  ["⚖️ Lệch tháng", "lt"],
  ["📈 Tổng tháng", "tt"],
  ["📄 HĐ 098", "ph"],
  ["❓ Hướng dẫn", "h"]
];
var TG_KEYBOARD_ACTIONS = new Map(TG_KEYBOARD_BUTTONS.map(([label, act]) => [label.replace(/\uFE0F/g, ""), act]));
var TG_KEYBOARD_TITLE = "⌨️ Đã mở bảng nút tra cứu dưới khung chat. Bấm biểu tượng bàn phím cạnh khung chat để ẩn/hiện.";
function buildTgReplyKeyboard() {
  const rows = [];
  for (let i = 0; i < TG_KEYBOARD_BUTTONS.length; i += 2) {
    rows.push(TG_KEYBOARD_BUTTONS.slice(i, i + 2).map(([label]) => ({ text: label })));
  }
  return { keyboard: rows, is_persistent: true, resize_keyboard: true, input_field_placeholder: "Chọn tra cứu ở bảng nút…" };
}
function parseTgLookupIds(raw) {
  return String(raw || "").split(/[\s,;]+/).map((s) => s.trim()).filter((s) => /^[1-9]\d{3,15}$/.test(s)).slice(0, 20);
}
function keyboardActionOf(text) {
  return TG_KEYBOARD_ACTIONS.get(String(text || "").trim().replace(/\uFE0F/g, "")) || "";
}
function ymOf(p) {
  return `${p.year}${String(p.month).padStart(2, "0")}`;
}
function parseYm(ym) {
  const m = /^(\d{4})(\d{2})$/.exec(String(ym || ""));
  if (!m) return null;
  const year = +m[1];
  const month = +m[2];
  return month >= 1 && month <= 12 ? { year, month } : null;
}
function buildTgDayPicker(prefix, ym, vn) {
  const pm = parseYm(ym);
  const last = pm.year === vn.year && pm.month === vn.month ? vn.day : daysInMonth(pm.year, pm.month);
  const rows = [];
  let row = [];
  for (let d = last; d >= 1; d--) {
    row.push({ text: String(d), callback_data: `${prefix}:${ym}:${d}` });
    if (row.length === 7) {
      rows.push(row);
      row = [];
    }
  }
  if (row.length) rows.push(row);
  rows.push(TG_BACK_ROW);
  return { inline_keyboard: rows };
}
function buildTgStaffPicker(dayObj, monthStaff, ym) {
  const rows = [];
  let row = [];
  for (let i = 0; i < 9; i++) {
    const name = staffNameAt(dayObj, monthStaff, i);
    if (!name) continue;
    row.push({ text: `👤 ${name}`.slice(0, 40), callback_data: `n:${ym}:${i}` });
    if (row.length === 2) {
      rows.push(row);
      row = [];
    }
  }
  if (row.length) rows.push(row);
  rows.push(TG_BACK_ROW);
  return { inline_keyboard: rows };
}
async function answerTelegramCallback(args) {
  try {
    return await answerTelegramCallbackInner(args);
  } catch (e) {
    if (e instanceof TgLookupReadError) return { send: { text: TG_READ_FAIL_TEXT, markup: { inline_keyboard: [TG_BACK_ROW] } } };
    throw e;
  }
}
async function answerTelegramCallbackInner({ env, accessToken, storeId, storeName, data, nowMs, deps }) {
  const vn = getVietnamDateParts(nowMs);
  const today = { year: vn.year, month: vn.month, day: vn.day };
  const curYm = ymOf(today);
  const back = { inline_keyboard: [TG_BACK_ROW] };
  const parts = String(data || "").split(":");
  const act = parts[0];
  if (act === "m") return { edit: { text: TG_MENU_TITLE, markup: buildTgMenuKeyboard() } };
  if (act === "h") return { send: { text: tgHelpText(storeName), markup: back } };
  if (act === "td" || act === "d") {
    let p = today;
    if (act === "d") {
      const pm = parseYm(parts[1]);
      const day = +parts[2];
      if (!pm || !(day >= 1 && day <= daysInMonth(pm.year, pm.month))) return { toast: "Ngày không hợp lệ" };
      p = { ...pm, day };
    }
    const { dayObj, monthStaff } = await loadLookupDayData(env, accessToken, storeId, monthKeyOf(p), p.day, deps);
    const text = buildCronEodReportText({ storeId, storeName, dateStr: fmtDate(p), dayObj, monthStaff }).replace("📊 TỔNG KẾT CUỐI NGÀY (TỰ ĐỘNG)", "📊 TRA CỨU NGÀY");
    return { send: { text, markup: back } };
  }
  if (act === "pd") {
    return { edit: { text: `📅 Chọn ngày tháng ${vn.month}/${vn.year} để xem tổng tiền cửa hàng:`, markup: buildTgDayPicker("d", curYm, vn) } };
  }
  if (act === "pn") {
    const { dayObj, monthStaff } = await loadLookupDayData(env, accessToken, storeId, monthKeyOf(today), today.day, deps);
    const markup = buildTgStaffPicker(dayObj, monthStaff, curYm);
    if (markup.inline_keyboard.length === 1) return { send: { text: "Tháng này chưa có danh sách nhân viên.", markup: back } };
    return { edit: { text: "👤 Chọn nhân viên:", markup } };
  }
  if (act === "n") {
    const pm = parseYm(parts[1]);
    const slot = +parts[2];
    if (!pm || !(slot >= 0 && slot < 9)) return { toast: "Nút không hợp lệ" };
    const { dayObj, monthStaff } = await loadLookupDayData(env, accessToken, storeId, monthKeyOf({ ...pm, day: 1 }), 1, deps);
    const name = staffNameAt(dayObj, monthStaff, slot) || `NV ${slot + 1}`;
    const picker = buildTgDayPicker(`nd:${slot}`, parts[1], vn);
    return { edit: { text: `👤 ${name} — chọn ngày tháng ${pm.month}/${pm.year}:`, markup: picker } };
  }
  if (act === "nd") {
    const slot = +parts[1];
    const pm = parseYm(parts[2]);
    const day = +parts[3];
    if (!pm || !(slot >= 0 && slot < 9) || !(day >= 1 && day <= daysInMonth(pm.year, pm.month))) return { toast: "Nút không hợp lệ" };
    const p = { ...pm, day };
    const { dayObj, monthStaff } = await loadLookupDayData(env, accessToken, storeId, monthKeyOf(p), p.day, deps);
    const name = staffNameAt(dayObj, monthStaff, slot) || `NV ${slot + 1}`;
    const text = buildStaffDayText({ storeName, dateStr: fmtDate(p), dayObj, slot, name });
    return { send: { text, markup: { inline_keyboard: [[{ text: `📅 Ngày khác của ${name}`.slice(0, 40), callback_data: `n:${parts[2]}:${slot}` }], TG_BACK_ROW] } } };
  }
  if (act === "ph") {
    const ym = parts[1] ? parts[1] : curYm;
    const pm = parseYm(ym);
    if (!pm || ym > curYm) return { toast: "Tháng không hợp lệ" };
    const { days } = await loadLookupMonthData(env, accessToken, storeId, monthKeyOf(pm), deps);
    const list = listHd098Days(days);
    const title = list.length ? `📄 Hóa đơn 098 tháng ${pm.month}/${pm.year} — chọn ngày đã lập:` : `📄 Tháng ${pm.month}/${pm.year} chưa có ngày nào lập Hóa đơn 098.`;
    return { edit: { text: title, markup: buildTgHd098DayPicker(ym, list) } };
  }
  if (act === "hd") {
    const pm = parseYm(parts[1]);
    const day = +parts[2];
    if (!pm || !(day >= 1 && day <= daysInMonth(pm.year, pm.month))) return { toast: "Nút không hợp lệ" };
    const p = { ...pm, day };
    const { dayObj } = await loadLookupDayData(env, accessToken, storeId, monthKeyOf(p), p.day, deps);
    const text = buildHd098Text({ storeName, dateStr: fmtDate(p), dayObj });
    return { send: { text, markup: { inline_keyboard: [[{ text: "📄 Ngày khác", callback_data: `ph:${parts[1]}` }], TG_BACK_ROW] } } };
  }
  const cmdMap = { cc: "/chuachot", lt: "/lech", tt: "/tongthang" };
  if (cmdMap[act]) {
    const text = await answerTelegramCommand({ env, accessToken, storeId, storeName, text: cmdMap[act], nowMs, deps });
    return { send: { text, markup: back } };
  }
  return { toast: "Nút đã cũ, gõ /menu để mở lại bảng nút." };
}
async function timingSafeEqualStr(a, b) {
  const x = String(a || "");
  const y = String(b || "");
  const enc = new TextEncoder();
  const [hx, hy] = await Promise.all([
    crypto.subtle.digest("SHA-256", enc.encode(x)),
    crypto.subtle.digest("SHA-256", enc.encode(y))
  ]);
  let eq = false;
  if (typeof crypto !== "undefined" && crypto.subtle && typeof crypto.subtle.timingSafeEqual === "function") {
    eq = crypto.subtle.timingSafeEqual(hx, hy);
  } else {
    const bx = new Uint8Array(hx);
    const by = new Uint8Array(hy);
    let diff = 0;
    for (let i = 0; i < bx.length; i++) diff |= bx[i] ^ by[i];
    eq = diff === 0;
  }
  return eq && x.length > 0 && y.length > 0;
}
async function handleTelegramWebhook(request, env, deps, rawStoreId) {
  const storeId = sanitizeStoreId(rawStoreId);
  if (!storeId) return new Response("bad store", { status: 404 });
  const accessToken = await getGoogleAccessToken(env, deps);
  const hook = await rtdbRequest(env, accessToken, `stores/${storeId}/notifyBotHook`, null, deps).catch(() => null);
  const given = request.headers.get("X-Telegram-Bot-Api-Secret-Token") || "";
  const expectedSecret = hook && typeof hook === "object" ? hook.secret : "";
  if (!hook || !await timingSafeEqualStr(given, expectedSecret)) return new Response("forbidden", { status: 403 });
  const update = await request.json().catch(() => null);
  const cbq = update && update.callback_query;
  const msg = cbq ? cbq.message : update && (update.message || update.edited_message);
  const text = !cbq && msg && typeof msg.text === "string" ? msg.text : "";
  const okResp = () => new Response(JSON.stringify({ ok: true }), { status: 200, headers: { "Content-Type": "application/json" } });
  const bareCmd = !cbq && update && update.message && text.startsWith("/") ? parseTelegramCommand(text) : null;
  const kbAct = !cbq && update && update.message ? keyboardActionOf(text) || (bareCmd && !bareCmd.args ? TG_BARE_CMD_ACTIONS[bareCmd.cmd] || "" : "") : "";
  if (!cbq && !kbAct && !text.startsWith("/")) return okResp();
  const { pubCfg, secCfg, channelCfg } = await loadStoreNotifyCfg(env, accessToken, storeId, deps);
  const allowed = String(channelCfg.tgChatId || "").split(",").map((s) => s.trim()).filter(Boolean);
  const chatId = String(msg && msg.chat && msg.chat.id !== void 0 ? msg.chat.id : "");
  const isPrivate = !!(msg && msg.chat && msg.chat.type === "private");
  const lookupIds = parseTgLookupIds(secCfg && secCfg.tgLookupIds);
  const privateOnly = !!(secCfg && secCfg.tgLookupPrivateOnly === true);
  const allowedHere = allowed.includes(chatId) && (isPrivate || !privateOnly) || isPrivate && lookupIds.includes(chatId);
  if (channelCfg.tgBotToken && isPrivate && !cbq && update.message && /^\/(id|myid)(@\w+)?$/i.test(text.trim())) {
    const fromId = String(msg.from && msg.from.id !== void 0 ? msg.from.id : chatId);
    await tgSend(channelCfg.tgBotToken, chatId, `🆔 Telegram ID của bạn: ${fromId}
${allowedHere ? "✅ Đã được phép tra cứu riêng với bot." : 'Gửi số này cho Quản lý để điền vào ô "Telegram ID tra cứu riêng" trong app.'}`, null, deps).catch(() => false);
    return okResp();
  }
  if (!channelCfg.tgBotToken || !chatId || !allowedHere) {
    if (cbq && channelCfg.tgBotToken) await tgCall(channelCfg.tgBotToken, "answerCallbackQuery", { callback_query_id: cbq.id }, deps).catch(() => false);
    if (channelCfg.tgBotToken && chatId && !isPrivate && privateOnly && allowed.includes(chatId) && !cbq && update.message) {
      await tgSend(channelCfg.tgBotToken, chatId, "🔒 Tra cứu chỉ dùng trong chat riêng với bot. Nhắn riêng cho bot để tra cứu.", msg.message_id, deps, { remove_keyboard: true }).catch(() => false);
      return okResp();
    }
    if (channelCfg.tgBotToken && chatId && isPrivate && !cbq && update.message) {
      await tgSend(channelCfg.tgBotToken, chatId, `🔒 Telegram ID ${chatId} chưa được cài để tra cứu.
Quản lý điền số này vào ô "Telegram Chat ID nhận thông báo" (hoặc ô "Telegram ID chỉ để tra cứu") trong app, bấm 💾 Lưu cấu hình rồi bấm 🤖 Bật lệnh tra cứu Telegram.`, null, deps).catch(() => false);
    }
    return okResp();
  }
  const storeName = String(pubCfg.storeName || storeId);
  const token = channelCfg.tgBotToken;
  if (kbAct) {
    let out = {};
    try {
      out = await answerTelegramCallback({ env, accessToken, storeId, storeName, data: kbAct, nowMs: getNowMs(deps), deps });
    } catch (e) {
      out = { send: { text: `⚠️ Tra cứu lỗi: ${e.message || e}` } };
    }
    const res = out.send || out.edit;
    if (res) await tgSend(token, chatId, res.text, msg.message_id, deps, res.markup).catch(() => false);
    else if (out.toast) await tgSend(token, chatId, out.toast, msg.message_id, deps).catch(() => false);
    return okResp();
  }
  if (cbq) {
    let out = {};
    try {
      out = await answerTelegramCallback({ env, accessToken, storeId, storeName, data: cbq.data, nowMs: getNowMs(deps), deps });
    } catch (e) {
      out = { send: { text: `⚠️ Tra cứu lỗi: ${e.message || e}`, markup: { inline_keyboard: [TG_BACK_ROW] } } };
    }
    await tgCall(token, "answerCallbackQuery", { callback_query_id: cbq.id, ...out.toast ? { text: out.toast } : {} }, deps).catch(() => false);
    if (out.edit && String(out.edit.text || "").length > TG_MAX_MSG_CHARS) {
      await tgSend(token, chatId, out.edit.text, null, deps, out.edit.markup).catch(() => false);
    } else if (out.edit) {
      await tgCall(token, "editMessageText", {
        chat_id: chatId,
        message_id: msg.message_id,
        text: out.edit.text,
        reply_markup: out.edit.markup
      }, deps).catch(() => false);
    }
    if (out.send) await tgSend(token, chatId, out.send.text, null, deps, out.send.markup).catch(() => false);
    return okResp();
  }
  const parsedCmd = parseTelegramCommand(text);
  if (parsedCmd && (parsedCmd.cmd === "menu" || parsedCmd.cmd === "start")) {
    await tgSend(token, chatId, TG_MENU_TITLE, null, deps, buildTgMenuKeyboard()).catch(() => false);
    await tgSend(token, chatId, TG_KEYBOARD_TITLE, null, deps, buildTgReplyKeyboard()).catch(() => false);
    return okResp();
  }
  let reply = "";
  try {
    reply = await answerTelegramCommand({ env, accessToken, storeId, storeName, text, nowMs: getNowMs(deps), deps });
  } catch (e) {
    reply = `⚠️ Tra cứu lỗi: ${e.message || e}`;
  }
  if (reply) await tgSend(channelCfg.tgBotToken, chatId, reply, msg.message_id, deps).catch(() => false);
  return okResp();
}
function randomHex(bytes) {
  const a = new Uint8Array(bytes);
  crypto.getRandomValues(a);
  return Array.from(a, (b) => b.toString(16).padStart(2, "0")).join("");
}
async function handleTelegramWebhookSetup(request, env, deps) {
  const body = await request.json().catch(() => ({}));
  const auth = await verifyGatewayCaller(request, env, body.storeId, ["region", "admin", "manager"], deps);
  if (!auth.ok) return jsonResponse(auth, auth.status || 403, request, env);
  const { secCfg, channelCfg } = await loadStoreNotifyCfg(env, auth.accessToken, auth.storeId, deps);
  if (!channelCfg.tgBotToken) {
    return jsonResponse({ ok: false, error: "NO_BOT_TOKEN", message: "Chưa cài Bot Token Telegram ở mục Thông báo." }, 400, request, env);
  }
  if (!channelCfg.tgChatId) {
    return jsonResponse({ ok: false, error: "NO_CHAT_ID", message: "Chưa cài Chat ID nhóm Telegram ở mục Thông báo." }, 400, request, env);
  }
  const secret = randomHex(24);
  const hookUrl = `${new URL(request.url).origin}${TG_WEBHOOK_PREFIX}${auth.storeId}`;
  const hookPath = `stores/${auth.storeId}/notifyBotHook`;
  let prevHook = null;
  let hadPrevRead = false;
  try {
    prevHook = await rtdbRequest(env, auth.accessToken, hookPath, null, deps);
    hadPrevRead = true;
  } catch {
  }
  const restorePrevHook = async () => {
    if (!hadPrevRead) return;
    if (prevHook && typeof prevHook === "object") {
      await rtdbRequest(env, auth.accessToken, hookPath, { method: "PUT", body: prevHook }, deps).catch(() => {
      });
    } else {
      await rtdbRequest(env, auth.accessToken, hookPath, { method: "DELETE" }, deps).catch(() => {
      });
    }
  };
  await rtdbRequest(env, auth.accessToken, hookPath, {
    method: "PUT",
    body: { secret, url: hookUrl, setAt: new Date(getNowMs(deps)).toISOString(), by: auth.email || auth.uid }
  }, deps);
  const fetchImpl = getFetch(deps);
  const tgBase = `https://api.telegram.org/bot${encodeURIComponent(channelCfg.tgBotToken)}`;
  let res;
  try {
    res = await fetchImpl(`${tgBase}/setWebhook`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ url: hookUrl, secret_token: secret, allowed_updates: ["message", "edited_message", "callback_query"], drop_pending_updates: true })
    });
  } catch (e) {
    await restorePrevHook();
    throw e;
  }
  const j = await res.json().catch(() => ({}));
  if (!res.ok || j.ok === false) {
    await restorePrevHook();
    return jsonResponse({ ok: false, error: "TELEGRAM_SET_WEBHOOK_FAILED", message: j.description || `Telegram HTTP ${res.status}` }, 502, request, env);
  }
  await fetchImpl(`${tgBase}/setMyCommands`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ commands: TG_COMMANDS })
  }).catch(() => null);
  await appendAuditLogServer(env, auth.accessToken, auth.storeId, "telegram_webhook_set", hookUrl, auth.email, deps).catch(() => {
  });
  const token = channelCfg.tgBotToken;
  const chatIds = String(channelCfg.tgChatId || "").split(",").map((x) => x.trim()).filter(Boolean);
  const me = await tgCallJson(token, "getMe", {}, deps).catch(() => null);
  const meRes = me && me.result ? me.result : null;
  const canReadAll = !!(meRes && meRes.can_read_all_group_messages);
  const keyboardChats = [];
  const privateOnly = !!(secCfg && secCfg.tgLookupPrivateOnly === true);
  for (const cid of chatIds) {
    if (privateOnly && cid.charAt(0) === "-") {
      await tgSend(token, cid, "🔒 Tra cứu đã chuyển sang chat riêng với bot. Nhóm chỉ nhận thông báo.", null, deps, { remove_keyboard: true }).catch(() => null);
      keyboardChats.push({ chatId: cid, sent: false, removed: true, canReadButtons: true });
      continue;
    }
    let isAdmin = false;
    if (meRes && meRes.id && !canReadAll) {
      const mem = await tgCallJson(token, "getChatMember", { chat_id: cid, user_id: meRes.id }, deps).catch(() => null);
      const st = mem && mem.result ? mem.result.status : "";
      isAdmin = st === "administrator" || st === "creator";
    }
    const sent = await tgSend(token, cid, TG_KEYBOARD_TITLE, null, deps, buildTgReplyKeyboard()).catch(() => null);
    keyboardChats.push({ chatId: cid, sent: sent === true, canReadButtons: canReadAll || isAdmin || cid.charAt(0) !== "-" });
  }
  const privateChats = [];
  for (const pid of parseTgLookupIds(chatIds.join(","))) {
    await tgCall(token, "setChatMenuButton", { chat_id: pid, menu_button: { type: "commands" } }, deps).catch(() => false);
    privateChats.push({ chatId: pid, sent: true, main: true });
  }
  for (const pid of parseTgLookupIds(secCfg && secCfg.tgLookupIds)) {
    if (chatIds.includes(pid)) continue;
    await tgCall(token, "setChatMenuButton", { chat_id: pid, menu_button: { type: "commands" } }, deps).catch(() => false);
    const sent = await tgSend(token, pid, TG_KEYBOARD_TITLE, null, deps, buildTgReplyKeyboard()).catch(() => null);
    privateChats.push({ chatId: pid, sent: sent === true });
  }
  const needsAdmin = keyboardChats.some((k) => !k.canReadButtons);
  return jsonResponse({
    ok: true,
    url: hookUrl,
    commands: TG_COMMANDS.map((c) => "/" + c.command),
    keyboard: keyboardChats,
    privateChats,
    warning: needsAdmin ? "Bảng nút dưới khung chat đã gửi vào nhóm, nhưng bot chưa đọc được chữ khi bấm nút. Hãy đặt bot làm Quản trị viên của nhóm (Telegram → nhóm → Quản trị viên → Thêm) rồi bấm lại nút này. Nút trong /menu vẫn dùng được bình thường." : ""
  }, 200, request, env);
}

// worker/src/11-backup-r2.js
var BACKUP_EXCLUDED_TOP_KEYS = /* @__PURE__ */ new Set(["backups", "backupIndex", "aliasRate"]);
function backupDateKeyFor(vn) {
  return `${vn.year}-${String(vn.month).padStart(2, "0")}-${String(vn.day).padStart(2, "0")}`;
}
function backupKeyFor(storeId, vn) {
  return `${BACKUP_PREFIX}/${storeId}/${backupDateKeyFor(vn)}.json.gz`;
}
function backupPrefixFor(storeId, vn) {
  return `${BACKUP_PREFIX}/${storeId}/${backupDateKeyFor(vn)}`;
}
function backupManifestKeyFor(storeId, vn) {
  return `${backupPrefixFor(storeId, vn)}/manifest.json.gz`;
}
function backupMonthKeyFor(storeId, vn, mk) {
  return `${backupPrefixFor(storeId, vn)}/months/${mk}.json.gz`;
}
function backupKeysToPrune(keys, storeId, vn, keepDays) {
  const keep = Math.max(1, Number(keepDays) || DEFAULT_BACKUP_KEEP_DAYS);
  const todayUtc = Date.UTC(vn.year, vn.month - 1, vn.day);
  const escStore = String(storeId || "").replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const re = new RegExp(`^${BACKUP_PREFIX}/${escStore}/(\\d{4})-(\\d{2})-(\\d{2})(?:\\.json\\.gz|/(?:manifest\\.json\\.gz|months/[^/]+\\.json\\.gz))$`);
  return (Array.isArray(keys) ? keys : []).filter((k) => {
    const m = re.exec(k);
    if (!m) return false;
    const ageDays = Math.round((todayUtc - Date.UTC(+m[1], +m[2] - 1, +m[3])) / 864e5);
    return ageDays >= keep;
  });
}
var DEFAULT_BACKUP_QUOTA_GB = 10;
var BACKUP_WARN_LEVELS = [80, 100];
var MAX_R2_LIST_PAGES = 1e4;
async function listAllBucketKeys(bucket, prefix) {
  const keys = [];
  let cursor;
  for (let page = 0; page < MAX_R2_LIST_PAGES; page++) {
    const opts = prefix ? { prefix, limit: 1e3 } : { limit: 1e3 };
    if (cursor) opts.cursor = cursor;
    const res = await bucket.list(opts);
    for (const o of res && res.objects || []) {
      if (o && o.key) keys.push(o.key);
    }
    if (!res || !res.truncated || !res.cursor) break;
    cursor = res.cursor;
  }
  return keys;
}
async function sumBucketBytes(bucket) {
  let total = 0;
  let count = 0;
  let cursor;
  for (let page = 0; page < MAX_R2_LIST_PAGES; page++) {
    const res = await bucket.list(cursor ? { cursor, limit: 1e3 } : { limit: 1e3 });
    for (const o of res && res.objects || []) {
      total += Number(o.size) || 0;
      count++;
    }
    if (!res || !res.truncated || !res.cursor) break;
    cursor = res.cursor;
  }
  return { bytes: total, count };
}
function quotaLevelReached(bytes, quotaGb) {
  const quotaBytes = Math.max(1e-3, Number(quotaGb) || DEFAULT_BACKUP_QUOTA_GB) * 1024 ** 3;
  const pct = bytes / quotaBytes * 100;
  let level = 0;
  BACKUP_WARN_LEVELS.forEach((l) => {
    if (pct >= l) level = l;
  });
  return { pct, level };
}
function fmtBytesVi(n) {
  const v = Number(n) || 0;
  if (v >= 1024 ** 3) return `${(v / 1024 ** 3).toFixed(2).replace(".", ",")} GB`;
  if (v >= 1024 ** 2) return `${(v / 1024 ** 2).toFixed(1).replace(".", ",")} MB`;
  return `${Math.round(v / 1024)} KB`;
}
function buildQuotaWarnText({ storeName, bytes, count, quotaGb, pct, level, keepDays }) {
  return [
    `${level >= 100 ? "🚨" : "⚠️"} DUNG LƯỢNG SAO LƯU R2 ${level >= 100 ? "ĐÃ ĐẦY" : "SẮP ĐẦY"} — ${storeName}`,
    `💾 Đang dùng ${fmtBytesVi(bytes)} / ${quotaGb} GB (${Math.round(pct)}%) • ${count} file`,
    level >= 100 ? "Vượt gói miễn phí 10 GB của Cloudflare R2: phần vượt sẽ bị tính phí." : "Sắp vượt gói miễn phí 10 GB của Cloudflare R2.",
    `Cách giảm: đặt biến Worker BACKUP_KEEP_DAYS nhỏ hơn (đang giữ ${keepDays} ngày) hoặc xóa bớt file cũ trong bucket.`
  ].join("\n");
}
async function checkBackupQuota({ env, bucket, accessToken, storeIds, vn, nowMs, deps }) {
  const quotaGb = Number(env && env.BACKUP_QUOTA_GB) || DEFAULT_BACKUP_QUOTA_GB;
  const { bytes, count } = await sumBucketBytes(bucket);
  const { pct, level } = quotaLevelReached(bytes, quotaGb);
  const out = { bytes, count, pct: Math.round(pct * 10) / 10, level, sent: [] };
  if (!level) return out;
  const keepDays = parseFiniteIntOpt(env && env.BACKUP_KEEP_DAYS) ?? DEFAULT_BACKUP_KEEP_DAYS;
  for (const storeId of storeIds) {
    const dedupeKey = `r2_quota_${vn.year}_${vn.month}_p${level}`;
    const already = await rtdbRequest(env, accessToken, `stores/${storeId}/notifySent/${dedupeKey}`, null, deps).catch(() => null);
    if (already && already.ok) continue;
    const { pubCfg, channelCfg } = await loadStoreNotifyCfg(env, accessToken, storeId, deps);
    if (!pubCfg.notifyEnabled) continue;
    const storeName = String(pubCfg.storeName || storeId);
    const results = await dispatchToChannels(channelCfg, {
      storeId,
      storeName,
      eventType: "r2_quota",
      title: "Dung lượng sao lưu R2",
      text: buildQuotaWarnText({ storeName, bytes, count, quotaGb, pct, level, keepDays }),
      sentAt: new Date(nowMs).toISOString()
    }, deps);
    if (results.some((r) => r.ok)) {
      await rtdbRequest(env, accessToken, `stores/${storeId}/notifySent/${dedupeKey}`, {
        method: "PUT",
        body: { ok: true, eventType: "r2_quota", by: "worker-cron", level, bytes, sentAt: new Date(nowMs).toISOString() }
      }, deps).catch(() => {
      });
      out.sent.push(storeId);
    }
  }
  return out;
}
async function gzipText(text) {
  const stream = new Blob([text]).stream().pipeThrough(new CompressionStream("gzip"));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}
async function gunzipToText(bytes) {
  const stream = new Blob([bytes]).stream().pipeThrough(new DecompressionStream("gzip"));
  return new Response(stream).text();
}
async function readR2Bytes(obj) {
  if (!obj) return null;
  if (typeof obj.arrayBuffer === "function") return new Uint8Array(await obj.arrayBuffer());
  if (obj.v) return obj.v instanceof Uint8Array ? Uint8Array.from(obj.v) : new Uint8Array(obj.v);
  return null;
}
function validateMonthDays(monthObj, out) {
  const days = monthObj && monthObj.days;
  const keys = Array.isArray(days) ? days.map((x, i) => x ? i : null).filter((x) => x !== null) : Object.keys(days || {});
  for (const dk of keys) {
    const node = Array.isArray(days) ? days[dk] : days[dk];
    if (!node) continue;
    out.days++;
    if (node.payload !== void 0) {
      try {
        JSON.parse(node.payload);
      } catch {
        out.badDays++;
      }
    }
  }
}
async function verifyBackupRestorable(arg1, prefixArg, dateKeyArg, optsArg) {
  let bucket;
  let key;
  let prefix;
  let dateKey;
  let storeId;
  let live;
  if (arg1 && typeof arg1 === "object" && Object.prototype.hasOwnProperty.call(arg1, "bucket")) {
    ({ bucket, key, prefix, dateKey, storeId, live } = arg1);
  } else {
    bucket = arg1;
    prefix = prefixArg;
    dateKey = dateKeyArg;
    const o = optsArg && typeof optsArg === "object" ? optsArg : {};
    key = o.key;
    storeId = o.storeId;
    live = o.live;
  }
  const cleanPrefix = String(prefix || "").replace(/\/+$/, "");
  const cleanDate = String(dateKey || "").replace(/^\/+/, "");
  if (!storeId && cleanPrefix.startsWith(`${BACKUP_PREFIX}/`)) {
    storeId = cleanPrefix.slice(BACKUP_PREFIX.length + 1).split("/")[0] || "";
  }
  const out = { storeId: storeId || "", key: key || "", ok: false, months: 0, days: 0, badDays: 0, missingMonths: [], error: "" };
  try {
    if (!bucket || typeof bucket.get !== "function") {
      out.error = "Không đọc được file trên R2";
      return out;
    }
    let obj = null;
    if (key) {
      obj = await bucket.get(key);
    } else if (cleanPrefix && cleanDate) {
      const manifestKey = `${cleanPrefix}/${cleanDate}/manifest.json.gz`;
      const legacyKey = `${cleanPrefix}/${cleanDate}.json.gz`;
      obj = await bucket.get(manifestKey);
      if (obj) {
        key = manifestKey;
      } else {
        key = legacyKey;
        obj = await bucket.get(legacyKey);
      }
      out.key = key;
    }
    const bytes = await readR2Bytes(obj);
    if (!bytes || !bytes.length) {
      out.error = "Không đọc được file trên R2";
      return out;
    }
    const json = JSON.parse(await gunzipToText(bytes));
    const expectedStoreId = storeId || (typeof json?.storeId === "string" ? json.storeId : "");
    if (!json || json.__hni23_backup !== true || !expectedStoreId || json.storeId !== expectedStoreId || !json.data || typeof json.data !== "object") {
      out.error = "File không đúng định dạng sao lưu HNI23";
      return out;
    }
    if (!out.storeId) out.storeId = expectedStoreId;
    const isSplit = json.format === "split-v2" || Array.isArray(json.months) || String(key).endsWith("/manifest.json.gz");
    const liveMonths = live && live.months && typeof live.months === "object" ? Object.keys(live.months) : [];
    if (isSplit) {
      const entries = Array.isArray(json.months) ? json.months : [];
      const manifestDir = cleanPrefix && cleanDate ? `${cleanPrefix}/${cleanDate}` : String(key || "").endsWith("/manifest.json.gz") ? String(key).slice(0, -"/manifest.json.gz".length) : "";
      const verifiedMonths = /* @__PURE__ */ new Set();
      for (const entry of entries) {
        const mk = entry && typeof entry === "object" ? String(entry.monthKey || "") : String(entry || "");
        const validMk = Boolean(mk && !mk.includes("/") && mk !== "." && mk !== "..");
        const mKey = entry && typeof entry === "object" && entry.key ? String(entry.key) : manifestDir && validMk ? `${manifestDir}/months/${mk}.json.gz` : "";
        if (!validMk || !mKey) {
          out.error = "Manifest sao lưu thiếu thông tin tháng";
          return out;
        }
        const mObj = await bucket.get(mKey);
        const mBytes = await readR2Bytes(mObj);
        if (!mBytes || !mBytes.length) {
          out.error = `Thiếu file tháng ${mk} trên R2`;
          return out;
        }
        const mJson = JSON.parse(await gunzipToText(mBytes));
        let monthData;
        if (mJson && mJson.__hni23_backup_month === true) {
          if (mJson.storeId !== expectedStoreId || mJson.monthKey !== mk || !mJson.data || typeof mJson.data !== "object") {
            out.error = `File tháng ${mk} không đúng định dạng sao lưu HNI23`;
            return out;
          }
          monthData = mJson.data;
        } else if (mJson && typeof mJson === "object" && !Array.isArray(mJson)) {
          if (mJson.storeId !== void 0 && expectedStoreId && mJson.storeId !== expectedStoreId || mJson.monthKey !== void 0 && mJson.monthKey !== mk) {
            out.error = `File tháng ${mk} không đúng định dạng sao lưu HNI23`;
            return out;
          }
          monthData = mJson;
        } else {
          out.error = `File tháng ${mk} không đọc được`;
          return out;
        }
        out.months++;
        verifiedMonths.add(mk);
        validateMonthDays(monthData, out);
      }
      out.missingMonths = liveMonths.filter((mk) => !verifiedMonths.has(mk));
    } else {
      const months = json.data.months && typeof json.data.months === "object" ? json.data.months : {};
      out.months = Object.keys(months).length;
      for (const mk of Object.keys(months)) {
        validateMonthDays(months[mk], out);
      }
      out.missingMonths = liveMonths.filter((mk) => !hasOwnKey(months, mk));
    }
    if (!out.months) out.error = "Bản sao lưu không có tháng nào";
    else if (out.badDays) out.error = `${out.badDays} ngày không đọc được`;
    else if (out.missingMonths.length) out.error = `Thiếu tháng ${out.missingMonths.join(", ")} so với dữ liệu đang chạy`;
    out.ok = !out.error;
  } catch (e) {
    out.error = `Lỗi giải nén / đọc: ${String(e && e.message || e).slice(0, 120)}`;
  }
  return out;
}
function hasOwnKey(o, k) {
  return !!o && Object.prototype.hasOwnProperty.call(o, k);
}
function buildBackupDrillText(storeName, vn, r) {
  const mStr = `${String(vn.month).padStart(2, "0")}/${vn.year}`;
  if (r.ok) {
    return [
      `✅ KIỂM TRA KHÔI PHỤC SAO LƯU THÁNG ${mStr} — ${storeName}`,
      `File ${String(r.key).split("/").pop()} trên R2 đọc lại được: ${r.months} tháng, ${r.days} ngày dữ liệu, 0 lỗi.`,
      "Khi cần khôi phục: làm theo mục Khôi phục trong worker/README.md."
    ].join("\n");
  }
  return [
    `🚨 KIỂM TRA KHÔI PHỤC SAO LƯU THÁNG ${mStr} THẤT BẠI — ${storeName}`,
    `File: ${String(r.key || "").split("/").pop() || "—"}`,
    `Lỗi: ${r.error}`,
    "Bản sao lưu có thể không dùng được khi cần. Hãy kiểm tra R2 / Worker sớm."
  ].join("\n");
}
async function runBackupDrillForStore({ env, bucket, accessToken, storeId, key, live, vn, nowMs, deps }) {
  const dedupeKey = `r2_drill_${vn.year}_${vn.month}`;
  const sent = await rtdbRequest(env, accessToken, `stores/${storeId}/notifySent/${dedupeKey}`, null, deps).catch(() => null);
  if (sent && sent.ok) return { storeId, skipped: "DRILL_DONE" };
  const r = await verifyBackupRestorable({ bucket, key, storeId, live });
  let secPubReadFailed = false;
  const rawSecPub = await rtdbRequest(env, accessToken, `stores/${storeId}/securityPublic`, null, deps).catch(() => {
    secPubReadFailed = true;
    return null;
  });
  const secPub = unwrapRtdbPayload(rawSecPub);
  const pubCfg = secPub && secPub.gatewayCfg || rawSecPub && rawSecPub.gatewayCfg || {};
  let channels = [];
  if (pubCfg.notifyEnabled) {
    const secCfg = await rtdbRequest(env, accessToken, `stores/${storeId}/notifySecrets`, null, deps).catch(() => null);
    const storeName = String(pubCfg.storeName || storeId);
    channels = await dispatchToChannels(getEffectiveChannelConfig(env, pubCfg, secCfg), {
      storeId,
      storeName,
      eventType: "r2_drill",
      title: "Kiểm tra khôi phục sao lưu",
      text: buildBackupDrillText(storeName, vn, r),
      sentAt: new Date(nowMs).toISOString()
    }, deps);
  }
  const notifyOk = !secPubReadFailed && (!pubCfg.notifyEnabled || channels.some((c) => c.ok));
  if (notifyOk) {
    await rtdbRequest(env, accessToken, `stores/${storeId}/notifySent/${dedupeKey}`, {
      method: "PUT",
      body: { ok: true, eventType: "r2_drill", by: "worker-cron", sentAt: new Date(nowMs).toISOString(), drillOk: r.ok, months: r.months, days: r.days, error: r.error || "", channels: channels.map((c) => ({ channel: c.channel, ok: c.ok })) }
    }, deps).catch(() => {
    });
  }
  return { storeId, drill: true, ...r };
}
async function runScheduledBackup(event, env, deps) {
  const bucket = env && env.BACKUP_BUCKET;
  if (!bucket || typeof bucket.put !== "function") return { ok: false, skipped: "NO_BUCKET" };
  const hasSA = Boolean(getProjectId(env) && env && env.FIREBASE_CLIENT_EMAIL && env.FIREBASE_PRIVATE_KEY && getDbBaseUrl(env));
  if (!hasSA) return { ok: false, skipped: "NO_SERVICE_ACCOUNT" };
  const nowMs = getNowMs(deps);
  const vn = getVietnamDateParts(nowMs);
  const backupHour = parseFiniteIntOpt(env && env.BACKUP_HOUR_VN) ?? DEFAULT_BACKUP_HOUR_VN;
  if (vn.hour !== backupHour) return { ok: true, skipped: "NOT_BACKUP_HOUR" };
  const accessToken = await getGoogleAccessToken(env, deps);
  const storeIds = await discoverCronStoreIds(env, accessToken, deps);
  const keepDays = parseFiniteIntOpt(env && env.BACKUP_KEEP_DAYS) ?? DEFAULT_BACKUP_KEEP_DAYS;
  const done = [];
  const dateKey = backupDateKeyFor(vn);
  const nowIso = new Date(nowMs).toISOString();
  for (const storeId of storeIds) {
    const manifestKey = backupManifestKeyFor(storeId, vn);
    const legacyKey = backupKeyFor(storeId, vn);
    try {
      const hasManifest = Boolean(await bucket.head(manifestKey));
      const hasLegacy = !hasManifest && Boolean(await bucket.head(legacyKey));
      if (hasManifest || hasLegacy) {
        const existingKey = hasManifest ? manifestKey : legacyKey;
        done.push({ storeId, skipped: "ALREADY_BACKED_UP", key: existingKey });
        if (vn.day === 1) {
          try {
            const live = await rtdbRequest(env, accessToken, `stores/${storeId}`, { shallow: true }, deps).catch(() => null);
            const liveMonths = await rtdbRequest(env, accessToken, `stores/${storeId}/months`, { shallow: true }, deps).catch(() => null);
            const drill = await runBackupDrillForStore({ env, bucket, accessToken, storeId, key: existingKey, live: live ? { months: liveMonths || {} } : null, vn, nowMs, deps });
            if (!drill.skipped) done.push(drill);
          } catch {
          }
        }
        continue;
      }
      const topShallow = await rtdbRequest(env, accessToken, `stores/${storeId}`, { shallow: true }, deps);
      if (!topShallow || typeof topShallow !== "object") {
        done.push({ storeId, skipped: "EMPTY_STORE" });
        continue;
      }
      const topKeys = Object.keys(topShallow).filter(Boolean);
      const excludedKeys = topKeys.filter((k) => BACKUP_EXCLUDED_TOP_KEYS.has(k));
      const fetchKeys = topKeys.filter((k) => !BACKUP_EXCLUDED_TOP_KEYS.has(k));
      if (!fetchKeys.length) {
        done.push({ storeId, skipped: "EMPTY_STORE" });
        continue;
      }
      const monthEntries = [];
      let monthKeys = [];
      let totalRawBytes = 0;
      let totalGzBytes = 0;
      if (fetchKeys.includes("months")) {
        const monthsShallow = await rtdbRequest(env, accessToken, `stores/${storeId}/months`, { shallow: true }, deps);
        monthKeys = monthsShallow && typeof monthsShallow === "object" ? Object.keys(monthsShallow).filter((mk) => mk && !mk.includes("/") && mk !== "." && mk !== "..").sort() : [];
        for (const mk of monthKeys) {
          const monthVal = await rtdbRequest(env, accessToken, `stores/${storeId}/months/${encodeURIComponent(mk)}`, null, deps);
          if (monthVal === null || monthVal === void 0) continue;
          const mKey = backupMonthKeyFor(storeId, vn, mk);
          const mJson = JSON.stringify({
            __hni23_backup_month: true,
            storeId,
            path: `stores/${storeId}/months/${mk}`,
            monthKey: mk,
            createdAt: nowIso,
            data: monthVal
          });
          const mGz = await gzipText(mJson);
          await bucket.put(mKey, mGz, {
            httpMetadata: { contentType: "application/json", contentEncoding: "gzip" },
            customMetadata: { storeId, monthKey: mk, rawBytes: String(mJson.length) }
          });
          totalRawBytes += mJson.length;
          totalGzBytes += mGz.length;
          monthEntries.push({ monthKey: mk, key: mKey, rawBytes: mJson.length, gzBytes: mGz.length });
        }
      }
      const nonMonthData = {};
      for (const k of fetchKeys) {
        if (k === "months") continue;
        const val = await rtdbRequest(env, accessToken, `stores/${storeId}/${encodeURIComponent(k)}`, null, deps);
        if (val !== null && val !== void 0) nonMonthData[k] = val;
      }
      const manifestJson = JSON.stringify({
        __hni23_backup: true,
        format: "split-v2",
        storeId,
        path: `stores/${storeId}`,
        dateKey,
        createdAt: nowIso,
        excludedKeys,
        months: monthEntries,
        data: nonMonthData
      });
      const manifestGz = await gzipText(manifestJson);
      await bucket.put(manifestKey, manifestGz, {
        httpMetadata: { contentType: "application/json", contentEncoding: "gzip" },
        customMetadata: { storeId, format: "split-v2", rawBytes: String(manifestJson.length) }
      });
      totalRawBytes += manifestJson.length;
      totalGzBytes += manifestGz.length;
      const allKeys = await listAllBucketKeys(bucket, `${BACKUP_PREFIX}/${storeId}/`);
      const prune = backupKeysToPrune(allKeys, storeId, vn, keepDays);
      for (let i = 0; i < prune.length; i += 1e3) {
        await bucket.delete(prune.slice(i, i + 1e3));
      }
      done.push({
        storeId,
        ok: true,
        key: manifestKey,
        format: "split-v2",
        months: monthEntries.length,
        rawBytes: totalRawBytes,
        gzBytes: totalGzBytes,
        pruned: prune.length
      });
      if (vn.day === 1) {
        try {
          const liveObj = monthKeys.length ? { months: Object.fromEntries(monthKeys.map((mk) => [mk, true])) } : null;
          const drill = await runBackupDrillForStore({ env, bucket, accessToken, storeId, key: manifestKey, live: liveObj, vn, nowMs, deps });
          if (!drill.skipped) done.push(drill);
        } catch {
        }
      }
    } catch (e) {
      done.push({ storeId, ok: false, key: manifestKey, error: e.message || String(e) });
    }
  }
  let quota = null;
  try {
    quota = await checkBackupQuota({ env, bucket, accessToken, storeIds, vn, nowMs, deps });
  } catch (e) {
    quota = { ok: false, error: e.message || String(e) };
  }
  return { ok: done.every((d) => d.ok !== false), processed: done, quota };
}

// worker/src/12-auth-appcheck.js
var ALIAS_KEY_RE = /^(?:p_[0-9a-f]{40}|h_[0-9a-f]{32}|[a-z0-9,_-]{3,30})$/;
var APP_CHECK_JWKS_DEFAULT_URL = "https://firebaseappcheck.googleapis.com/v1/jwks";
var ALIAS_RATE_CACHE_MAX = 2e3;
var APP_CHECK_JWKS_MIN_TTL_MS = 6e4;
var APP_CHECK_JWKS_MAX_TTL_MS = 216e5;
var APP_CHECK_JWKS_DEFAULT_TTL_MS = 36e5;
var APP_CHECK_JWKS_COOLDOWN_MS = 6e4;
var PROVISIONED_STORE_CACHE_MAX = 500;
var PROVISIONED_STORE_TTL_MS = 3e5;
var aliasRateIsolateCache = /* @__PURE__ */ new Map();
var appCheckJwksCache = /* @__PURE__ */ new Map();
var provisionedStoreCache = /* @__PURE__ */ new Map();
function clearAliasRateCacheForTest() {
  aliasRateIsolateCache.clear();
  provisionedStoreCache.clear();
}
function clearAppCheckCacheForTest() {
  appCheckJwksCache.clear();
}
function parsePositiveInt(raw, fallback) {
  const n = Number(raw);
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : fallback;
}
function getClientIp(request) {
  const hdrs = request && request.headers;
  if (!hdrs || typeof hdrs.get !== "function") return "unknown";
  const cfIp = String(hdrs.get("CF-Connecting-IP") || "").trim();
  if (cfIp) return cfIp.slice(0, 64);
  const xff = String(hdrs.get("X-Forwarded-For") || "").split(",")[0].trim();
  if (xff) return xff.slice(0, 64);
  return "unknown";
}
async function sha256Hex(str) {
  const buf = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(String(str || "")));
  return Array.from(new Uint8Array(buf), (b) => b.toString(16).padStart(2, "0")).join("");
}
function peekIsolateAliasRate(cacheKey, maxCount, windowMs, nowMs) {
  const existing = aliasRateIsolateCache.get(cacheKey);
  if (existing && nowMs >= existing.windowStart && nowMs - existing.windowStart < windowMs) {
    if (existing.count >= maxCount) {
      const remainingMs = Math.max(1e3, windowMs - (nowMs - existing.windowStart));
      return { allowed: false, retryAfterSec: Math.max(1, Math.ceil(remainingMs / 1e3)) };
    }
  }
  return { allowed: true, retryAfterSec: 0 };
}
function makeRoomInIsolateAliasCache(windowMs, nowMs) {
  if (aliasRateIsolateCache.size >= ALIAS_RATE_CACHE_MAX) {
    for (const [k, v] of aliasRateIsolateCache) {
      if (!v || nowMs < v.windowStart || nowMs - v.windowStart >= windowMs) {
        aliasRateIsolateCache.delete(k);
      }
      if (aliasRateIsolateCache.size < ALIAS_RATE_CACHE_MAX) break;
    }
    while (aliasRateIsolateCache.size >= ALIAS_RATE_CACHE_MAX) {
      const oldest = aliasRateIsolateCache.keys().next().value;
      if (oldest === void 0) break;
      aliasRateIsolateCache.delete(oldest);
    }
  }
}
function bumpIsolateAliasRate(cacheKey, windowMs, nowMs) {
  const existing = aliasRateIsolateCache.get(cacheKey);
  if (existing && nowMs >= existing.windowStart && nowMs - existing.windowStart < windowMs) {
    existing.count++;
    return;
  }
  makeRoomInIsolateAliasCache(windowMs, nowMs);
  aliasRateIsolateCache.set(cacheKey, { windowStart: nowMs, count: 1 });
}
function refundIsolateAliasRate(cacheKey, windowMs, nowMs) {
  const existing = aliasRateIsolateCache.get(cacheKey);
  if (existing && nowMs >= existing.windowStart && nowMs - existing.windowStart < windowMs && existing.count > 0) {
    existing.count--;
  }
}
function markIsolateAliasExhausted(cacheKey, rateVal, maxCount, windowMs, nowMs) {
  const windowStart = Number(rateVal && rateVal.windowStart) || 0;
  if (!(windowStart > 0 && nowMs >= windowStart && nowMs - windowStart < windowMs)) return;
  const existing = aliasRateIsolateCache.get(cacheKey);
  if (existing && existing.windowStart === windowStart) {
    existing.count = Math.max(existing.count, maxCount);
    return;
  }
  if (!existing) makeRoomInIsolateAliasCache(windowMs, nowMs);
  aliasRateIsolateCache.set(cacheKey, { windowStart, count: maxCount });
}
async function ensureProvisionedStoreExists(env, accessToken, storeId, nowMs, deps) {
  const cacheKey = `${getDbBaseUrl(env)}|${storeId}`;
  const cached = provisionedStoreCache.get(cacheKey);
  if (cached && nowMs >= cached.verifiedAt && nowMs - cached.verifiedAt < PROVISIONED_STORE_TTL_MS) {
    return true;
  }
  const shallow = await rtdbRequest(env, accessToken, `stores/${storeId}`, { shallow: true }, deps);
  const exists = Boolean(shallow && typeof shallow === "object" && Object.keys(shallow).some((k) => k !== "aliasRate"));
  if (!exists) return false;
  if (provisionedStoreCache.size >= PROVISIONED_STORE_CACHE_MAX) {
    for (const [k, v] of provisionedStoreCache) {
      if (!v || nowMs < v.verifiedAt || nowMs - v.verifiedAt >= PROVISIONED_STORE_TTL_MS) {
        provisionedStoreCache.delete(k);
      }
      if (provisionedStoreCache.size < PROVISIONED_STORE_CACHE_MAX) break;
    }
    while (provisionedStoreCache.size >= PROVISIONED_STORE_CACHE_MAX) {
      const oldest = provisionedStoreCache.keys().next().value;
      if (oldest === void 0) break;
      provisionedStoreCache.delete(oldest);
    }
  }
  provisionedStoreCache.set(cacheKey, { verifiedAt: nowMs });
  return true;
}
function computeRateWindowUpdate(prev, maxCount, windowMs, nowMs) {
  const windowStart = Number(prev && prev.windowStart) || 0;
  const count = Number(prev && prev.count) || 0;
  const inWindow = windowStart > 0 && nowMs >= windowStart && nowMs - windowStart < windowMs;
  if (inWindow && count >= maxCount) {
    return void 0;
  }
  return inWindow ? { windowStart, count: count + 1 } : { windowStart: nowMs, count: 1 };
}
function retryAfterSecondsFor(val, windowMs, nowMs) {
  const windowStart = Number(val && val.windowStart) || 0;
  const remainingMs = windowStart > 0 && nowMs >= windowStart ? Math.max(1e3, windowMs - (nowMs - windowStart)) : windowMs;
  return Math.max(1, Math.ceil(remainingMs / 1e3));
}
async function handleResolveAlias(request, env, deps) {
  const body = await request.json().catch(() => null);
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    return jsonResponse({ ok: false, error: "INVALID_JSON", message: "Body JSON không hợp lệ." }, 400, request, env);
  }
  const defaultStoreId = sanitizeStoreId(env && env.DEFAULT_STORE_ID || DEFAULT_STORE_ID_FALLBACK);
  const rawStoreId = body.storeId === void 0 || body.storeId === null || body.storeId === "" ? defaultStoreId : body.storeId;
  const storeId = typeof rawStoreId === "string" ? sanitizeStoreId(rawStoreId) : "";
  if (!storeId) {
    return jsonResponse({ ok: false, error: "INVALID_STORE_ID", message: "storeId không hợp lệ." }, 400, request, env);
  }
  const aliasKey = typeof body.aliasKey === "string" ? body.aliasKey.trim() : "";
  if (!ALIAS_KEY_RE.test(aliasKey)) {
    return jsonResponse({ ok: false, error: "INVALID_ALIAS_KEY", message: "Khóa tra cứu không hợp lệ." }, 400, request, env);
  }
  const nowMs = getNowMs(deps);
  const windowMs = parsePositiveInt(env && env.ALIAS_RATE_LIMIT_WINDOW_MS, 3e5);
  const maxPerIp = parsePositiveInt(env && env.ALIAS_RATE_LIMIT_MAX, 30);
  const maxPerAlias = parsePositiveInt(env && env.ALIAS_KEY_RATE_LIMIT_MAX, 20);
  const clientIp = getClientIp(request);
  const ipCacheKey = `ip|${clientIp}`;
  const akCacheKey = `${storeId}|ak|${aliasKey}`;
  const ipRate = peekIsolateAliasRate(ipCacheKey, maxPerIp, windowMs, nowMs);
  const akRate = peekIsolateAliasRate(akCacheKey, maxPerAlias, windowMs, nowMs);
  if (!ipRate.allowed || !akRate.allowed) {
    const retryAfterSec = Math.max(ipRate.retryAfterSec, akRate.retryAfterSec, 1);
    return jsonResponse(
      { ok: false, error: "RATE_LIMITED", message: "Quá nhiều yêu cầu tra cứu mã đăng nhập. Vui lòng thử lại sau." },
      429,
      request,
      env,
      { "Retry-After": String(retryAfterSec) }
    );
  }
  bumpIsolateAliasRate(ipCacheKey, windowMs, nowMs);
  const allowedStoresRaw = String(env && env.ALLOWED_STORE_IDS || "").trim();
  if (allowedStoresRaw) {
    const allowedSet = new Set(allowedStoresRaw.split(",").map((s) => sanitizeStoreId(s)).filter(Boolean));
    if (!allowedSet.has(storeId)) {
      return jsonResponse({ ok: false, error: "STORE_NOT_ALLOWED", message: "Cửa hàng không được phép tra cứu." }, 403, request, env);
    }
  }
  const accessToken = await getGoogleAccessToken(env, deps);
  const storeExists = await ensureProvisionedStoreExists(env, accessToken, storeId, nowMs, deps);
  if (!storeExists) {
    return jsonResponse({ ok: false, error: "STORE_NOT_FOUND", message: "Cửa hàng không tồn tại." }, 404, request, env);
  }
  const [ipHashHex, akHashHex] = await Promise.all([
    sha256Hex(`alias_rl|ip|${storeId}|${clientIp}`),
    sha256Hex(`alias_rl|ak|${storeId}|${aliasKey}`)
  ]);
  const ipShard = `ip_${ipHashHex.slice(0, 16)}`;
  const akShard = `ak_${akHashHex.slice(0, 16)}`;
  const ipShardPath = `stores/${storeId}/aliasRate/${ipShard}`;
  const akShardPath = `stores/${storeId}/aliasRate/${akShard}`;
  const [ipMeta, akMeta] = await Promise.all([
    rtdbRequestWithMeta(env, accessToken, ipShardPath, { etag: true }, deps),
    rtdbRequestWithMeta(env, accessToken, akShardPath, { etag: true }, deps)
  ]);
  const ipExhausted = computeRateWindowUpdate(ipMeta.data, maxPerIp, windowMs, nowMs) === void 0;
  const akExhausted = computeRateWindowUpdate(akMeta.data, maxPerAlias, windowMs, nowMs) === void 0;
  if (ipExhausted || akExhausted) {
    const retryAfterSec = Math.max(
      ipExhausted ? retryAfterSecondsFor(ipMeta.data, windowMs, nowMs) : 1,
      akExhausted ? retryAfterSecondsFor(akMeta.data, windowMs, nowMs) : 1
    );
    if (ipExhausted) markIsolateAliasExhausted(ipCacheKey, ipMeta.data, maxPerIp, windowMs, nowMs);
    if (akExhausted) markIsolateAliasExhausted(akCacheKey, akMeta.data, maxPerAlias, windowMs, nowMs);
    if (!ipExhausted) refundIsolateAliasRate(ipCacheKey, windowMs, nowMs);
    return jsonResponse(
      { ok: false, error: "RATE_LIMITED", message: "Quá nhiều yêu cầu tra cứu mã đăng nhập. Vui lòng thử lại sau." },
      429,
      request,
      env,
      { "Retry-After": String(retryAfterSec) }
    );
  }
  const ipCas = await rtdbCasUpdate(
    env,
    accessToken,
    ipShardPath,
    (prev) => computeRateWindowUpdate(prev, maxPerIp, windowMs, nowMs),
    deps,
    6,
    ipMeta
  );
  if (!ipCas.committed) {
    if (ipCas.aborted) markIsolateAliasExhausted(ipCacheKey, ipCas.value, maxPerIp, windowMs, nowMs);
    return jsonResponse(
      { ok: false, error: "RATE_LIMITED", message: "Quá nhiều yêu cầu tra cứu mã đăng nhập. Vui lòng thử lại sau." },
      429,
      request,
      env,
      { "Retry-After": String(retryAfterSecondsFor(ipCas.value, windowMs, nowMs)) }
    );
  }
  const akCas = await rtdbCasUpdate(
    env,
    accessToken,
    akShardPath,
    (prev) => computeRateWindowUpdate(prev, maxPerAlias, windowMs, nowMs),
    deps,
    6,
    akMeta
  );
  if (!akCas.committed) {
    const committedIp = ipCas.value;
    await rtdbCasUpdate(
      env,
      accessToken,
      ipShardPath,
      (prev) => {
        const ws = Number(prev && prev.windowStart) || 0;
        const cnt = Number(prev && prev.count) || 0;
        if (!committedIp || ws !== committedIp.windowStart || cnt <= 0) return void 0;
        return cnt - 1 > 0 ? { windowStart: ws, count: cnt - 1 } : null;
      },
      deps,
      6
    ).catch(() => null);
    refundIsolateAliasRate(ipCacheKey, windowMs, nowMs);
    if (akCas.aborted) markIsolateAliasExhausted(akCacheKey, akCas.value, maxPerAlias, windowMs, nowMs);
    return jsonResponse(
      { ok: false, error: "RATE_LIMITED", message: "Quá nhiều yêu cầu tra cứu mã đăng nhập. Vui lòng thử lại sau." },
      429,
      request,
      env,
      { "Retry-After": String(retryAfterSecondsFor(akCas.value, windowMs, nowMs)) }
    );
  }
  bumpIsolateAliasRate(akCacheKey, windowMs, nowMs);
  const node = await rtdbRequest(env, accessToken, `stores/${storeId}/loginAlias/${aliasKey}`, null, deps);
  const email = node && typeof node === "object" && typeof node.email === "string" ? node.email.trim().toLowerCase() : "";
  if (email && email.length <= 80 && /^[a-z0-9._-]+@hni23\.local$/.test(email)) {
    return jsonResponse({ ok: true, email }, 200, request, env);
  }
  return jsonResponse({ ok: false, error: "ALIAS_NOT_FOUND" }, 200, request, env);
}
function getAppCheckConfig(env) {
  const projectNumber = String(env && env.FIREBASE_PROJECT_NUMBER || "").trim();
  const enforceRaw = String(env && env.APP_CHECK_ENFORCE || "").trim().toLowerCase();
  const validProject = /^\d{1,20}$/.test(projectNumber);
  if (enforceRaw === "false" || enforceRaw === "0" || enforceRaw === "off" || enforceRaw === "no" || enforceRaw === "disabled") {
    return { enabled: false, mode: "off", misconfigured: false, projectNumber };
  }
  if (enforceRaw === "soft" || enforceRaw === "optional") {
    if (!validProject) return { enabled: false, mode: "off", misconfigured: false, projectNumber };
    return { enabled: true, mode: "soft", misconfigured: false, projectNumber };
  }
  if (enforceRaw === "true" || enforceRaw === "1") {
    return { enabled: true, mode: "strict", misconfigured: !validProject, projectNumber };
  }
  if (enforceRaw === "") {
    if (!validProject) return { enabled: false, mode: "off", misconfigured: false, projectNumber };
    return { enabled: true, mode: "strict", misconfigured: false, projectNumber };
  }
  return { enabled: true, mode: "strict", misconfigured: !validProject, projectNumber };
}
function isAppCheckEnabled(env) {
  const cfg = getAppCheckConfig(env);
  return Boolean(cfg.enabled && !cfg.misconfigured);
}
function base64UrlDecodeBytes(b64u) {
  try {
    const norm = String(b64u || "").replace(/-/g, "+").replace(/_/g, "/");
    const padded = norm + "===".slice((norm.length + 3) % 4);
    const bin = atob(padded);
    const out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out;
  } catch {
    return null;
  }
}
function base64UrlDecodeJson(b64u) {
  const bytes = base64UrlDecodeBytes(b64u);
  if (!bytes) return null;
  try {
    const parsed = JSON.parse(new TextDecoder().decode(bytes));
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed : null;
  } catch {
    return null;
  }
}
function parseJwksTtlMs(cacheControl) {
  const m = /max-age\s*=\s*(\d+)/i.exec(String(cacheControl || ""));
  if (!m) return APP_CHECK_JWKS_DEFAULT_TTL_MS;
  const ms = Number(m[1]) * 1e3;
  if (!Number.isFinite(ms)) return APP_CHECK_JWKS_DEFAULT_TTL_MS;
  return Math.min(APP_CHECK_JWKS_MAX_TTL_MS, Math.max(APP_CHECK_JWKS_MIN_TTL_MS, ms));
}
async function fetchAppCheckJwks(jwksUrl, nowMs, deps) {
  const fetchImpl = getFetch(deps);
  const res = await fetchImpl(jwksUrl, { method: "GET" });
  if (!res || !res.ok) {
    const err = new Error(`JWKS HTTP ${res ? res.status : "error"}`);
    err.status = 503;
    throw err;
  }
  const data = await res.json().catch(() => null);
  if (!data || !Array.isArray(data.keys)) {
    const err = new Error("Invalid App Check JWKS payload");
    err.status = 503;
    throw err;
  }
  const keysByKid = {};
  for (const k of data.keys) {
    if (k && typeof k === "object" && typeof k.kid === "string" && k.kid) {
      keysByKid[k.kid] = k;
    }
  }
  const cacheCtl = res.headers && typeof res.headers.get === "function" ? res.headers.get("Cache-Control") : "";
  const ttlMs = parseJwksTtlMs(cacheCtl);
  const entry = { keysByKid, expiresAtMs: nowMs + ttlMs, lastFetchMs: nowMs };
  appCheckJwksCache.set(jwksUrl, entry);
  return entry;
}
async function resolveAppCheckJwk(kid, env, nowMs, deps) {
  const jwksUrl = String(env && env.APP_CHECK_JWKS_URL || APP_CHECK_JWKS_DEFAULT_URL).trim();
  const cooldownMs = parsePositiveInt(env && env.APP_CHECK_JWKS_COOLDOWN_MS, APP_CHECK_JWKS_COOLDOWN_MS);
  let entry = appCheckJwksCache.get(jwksUrl);
  const needsInitialOrExpired = !entry || nowMs >= entry.expiresAtMs || nowMs < entry.lastFetchMs;
  if (needsInitialOrExpired) {
    entry = await fetchAppCheckJwks(jwksUrl, nowMs, deps);
    return entry.keysByKid[kid] || null;
  }
  if (Object.prototype.hasOwnProperty.call(entry.keysByKid, kid)) {
    return entry.keysByKid[kid];
  }
  if (nowMs - entry.lastFetchMs >= cooldownMs) {
    entry = await fetchAppCheckJwks(jwksUrl, nowMs, deps);
    return entry.keysByKid[kid] || null;
  }
  return null;
}
var INVALID_APP_CHECK_RES = {
  ok: false,
  status: 401,
  error: "INVALID_APP_CHECK",
  message: "App Check token không hợp lệ hoặc bị thiếu."
};
async function verifyAppCheckIfEnabled(request, env, deps) {
  const cfg = getAppCheckConfig(env);
  if (!cfg.enabled) return { ok: true };
  if (cfg.misconfigured) {
    return {
      ok: false,
      status: 500,
      error: "WORKER_MISCONFIGURED",
      message: "Thiếu hoặc sai FIREBASE_PROJECT_NUMBER để xác thực Firebase App Check."
    };
  }
  const token = String(request && request.headers && request.headers.get("X-Firebase-AppCheck") || "").trim();
  if (!token) {
    return cfg.mode === "soft" ? { ok: true, skipped: true } : INVALID_APP_CHECK_RES;
  }
  if (token.length > 8192) return INVALID_APP_CHECK_RES;
  const parts = token.split(".");
  if (parts.length !== 3) return INVALID_APP_CHECK_RES;
  const [hB64, pB64, sB64] = parts;
  if (!/^[A-Za-z0-9_-]+$/.test(hB64) || !/^[A-Za-z0-9_-]+$/.test(pB64) || !/^[A-Za-z0-9_-]+$/.test(sB64)) {
    return INVALID_APP_CHECK_RES;
  }
  const header = base64UrlDecodeJson(hB64);
  const payload = base64UrlDecodeJson(pB64);
  if (!header || !payload) return INVALID_APP_CHECK_RES;
  if (header.alg !== "RS256" || typeof header.kid !== "string" || !header.kid || header.kid.length > 128 || header.typ !== void 0 && header.typ !== "JWT") {
    return INVALID_APP_CHECK_RES;
  }
  const expectedIss = `https://firebaseappcheck.googleapis.com/${cfg.projectNumber}`;
  const expectedAud = `projects/${cfg.projectNumber}`;
  const audMatch = Array.isArray(payload.aud) ? payload.aud.includes(expectedAud) : payload.aud === expectedAud;
  const sub = typeof payload.sub === "string" ? payload.sub.trim() : "";
  const expectedAppId = String(env && env.FIREBASE_APP_ID || "").trim();
  const nowMs = getNowMs(deps);
  const nowSec = Math.floor(nowMs / 1e3);
  if (payload.iss !== expectedIss || !audMatch || !sub || expectedAppId && sub !== expectedAppId || typeof payload.exp !== "number" || !Number.isFinite(payload.exp) || nowSec >= payload.exp || payload.nbf !== void 0 && (typeof payload.nbf !== "number" || !Number.isFinite(payload.nbf) || nowSec < payload.nbf) || payload.iat !== void 0 && (typeof payload.iat !== "number" || !Number.isFinite(payload.iat))) {
    return INVALID_APP_CHECK_RES;
  }
  let jwk;
  try {
    jwk = await resolveAppCheckJwk(header.kid, env, nowMs, deps);
  } catch {
    return {
      ok: false,
      status: 503,
      error: "APP_CHECK_UNAVAILABLE",
      message: "Không tải được khóa xác thực Firebase App Check."
    };
  }
  if (!jwk || jwk.kty !== "RSA" || jwk.alg && jwk.alg !== "RS256" || jwk.use && jwk.use !== "sig" || typeof jwk.n !== "string" || typeof jwk.e !== "string") {
    return INVALID_APP_CHECK_RES;
  }
  const sigBytes = base64UrlDecodeBytes(sB64);
  if (!sigBytes || !sigBytes.length) return INVALID_APP_CHECK_RES;
  try {
    const key = await crypto.subtle.importKey(
      "jwk",
      { kty: "RSA", n: jwk.n, e: jwk.e, alg: "RS256", ext: true },
      { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" },
      false,
      ["verify"]
    );
    const valid = await crypto.subtle.verify(
      "RSASSA-PKCS1-v1_5",
      key,
      sigBytes,
      new TextEncoder().encode(`${hB64}.${pB64}`)
    );
    if (!valid) return INVALID_APP_CHECK_RES;
  } catch {
    return INVALID_APP_CHECK_RES;
  }
  return { ok: true, sub };
}

// worker/src/index.js
function clearTokenCacheForTest2() {
  clearTokenCacheForTest();
  clearAliasRateCacheForTest();
  clearAppCheckCacheForTest();
}
function sanitizeErrorMessage(err) {
  const raw = String(err && err.message || err || "Unknown error").slice(0, 4096);
  return raw.replace(/-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z ]*PRIVATE KEY-----|$)/g, "[PRIVATE_KEY_REDACTED]").replace(/access_token=[^&\s"'#]+/gi, "access_token=[REDACTED]").replace(/(\/?)\bbot\d+(?::|%3A)[^/\s"'&]+/gi, "$1bot[REDACTED]").replace(/\/bot[^/\s"']+/gi, "/bot[REDACTED]").replace(/\bBearer\s+[A-Za-z0-9._~+/=:%-]+/gi, "Bearer [REDACTED]").slice(0, 300);
}
async function handleGatewayRequest(request, env, ctx, deps) {
  if (request && request.method === "OPTIONS") {
    return new Response(null, { status: 204, headers: buildCorsHeaders(request, env) });
  }
  let path = "/";
  try {
    const url = new URL(request.url);
    path = url.pathname.replace(/\/+$/, "") || "/";
    if (request.method === "GET" && (path === "/api/health" || path === "/health" || path === "/")) {
      return jsonResponse({
        ok: true,
        service: "hni23-gateway",
        version: "V20.2",
        hasServiceAccount: Boolean(getProjectId(env) && env && env.FIREBASE_CLIENT_EMAIL && env.FIREBASE_PRIVATE_KEY),
        hasFirebaseDb: Boolean(getDbBaseUrl(env)),
        // Chỉ là Telegram DỰ PHÒNG cài trên Worker. Từ V13.3 Bot Token / Chat ID cài trong app được ưu tiên
        // (lưu theo từng cửa hàng nên trang /health công khai không đọc tới).
        hasTelegram: Boolean(env && env.TELEGRAM_BOT_TOKEN && env.TELEGRAM_CHAT_ID),
        telegramSource: env && env.TELEGRAM_BOT_TOKEN && env.TELEGRAM_CHAT_ID ? "worker_fallback+app" : "app",
        hasZaloBot: Boolean(env && env.ZALO_BOT_TOKEN && env.ZALO_CHAT_ID),
        hasZaloWebhook: Boolean(env && env.ZALO_WEBHOOK_URL),
        hasBackupBucket: Boolean(env && env.BACKUP_BUCKET),
        hasAppCheck: isAppCheckEnabled(env),
        serverTime: new Date(getNowMs(deps)).toISOString()
      }, 200, request, env);
    }
    if (request.method === "POST" && path.startsWith(TG_WEBHOOK_PREFIX)) {
      return await handleTelegramWebhook(request, env, deps, path.slice(TG_WEBHOOK_PREFIX.length));
    }
    const isProtectedRoute = request.method === "POST" && (path === "/api/auth/resolve-alias" || path === "/api/admin/create-user" || path === "/api/admin/reset-password" || path === "/api/notify" || path === "/api/admin/telegram-webhook");
    if (isProtectedRoute) {
      const appCheckRes = await verifyAppCheckIfEnabled(request, env, deps);
      if (!appCheckRes.ok) {
        return jsonResponse(
          { ok: false, error: appCheckRes.error, message: appCheckRes.message },
          appCheckRes.status || 401,
          request,
          env
        );
      }
    }
    if (request.method === "POST" && path === "/api/auth/resolve-alias") {
      return await handleResolveAlias(request, env, deps);
    }
    if (request.method === "POST" && path === "/api/admin/create-user") {
      return await handleCreateUser(request, env, deps);
    }
    if (request.method === "POST" && path === "/api/admin/reset-password") {
      return await handleResetPassword(request, env, deps);
    }
    if (request.method === "POST" && path === "/api/notify") {
      return await handleNotify(request, env, deps);
    }
    if (request.method === "POST" && path === "/api/admin/telegram-webhook") {
      return await handleTelegramWebhookSetup(request, env, deps);
    }
    return jsonResponse({ ok: false, error: "NOT_FOUND", message: `Endpoint không tồn tại: ${request.method} ${path}` }, 404, request, env);
  } catch (e) {
    const rawStatus = e && Number(e.status);
    const status = Number.isFinite(rawStatus) && rawStatus >= 400 && rawStatus <= 599 ? Math.trunc(rawStatus) : 500;
    const code = e && e.code || "GATEWAY_ERROR";
    const safeMsg = sanitizeErrorMessage(e);
    const hasCustomCode = Boolean(e && e.code);
    const message = status >= 500 && !hasCustomCode ? "Lỗi nội bộ Worker Gateway." : e && e.message ? safeMsg : "Lỗi nội bộ Worker Gateway.";
    console.error(JSON.stringify({
      level: "error",
      event: "gateway_fetch_error",
      method: request && request.method ? String(request.method) : "",
      path,
      status,
      code,
      message: safeMsg
    }));
    return jsonResponse({
      ok: false,
      error: code,
      message
    }, status, request, env);
  }
}
var index_default = {
  /**
   * @param {Request} request
   * @param {WorkerEnv} env
   * @param {ExecutionContext} ctx
   */
  async fetch(request, env, ctx) {
    try {
      return await handleGatewayRequest(request, env, ctx);
    } catch (e) {
      console.error(JSON.stringify({
        level: "error",
        event: "gateway_fetch_fatal",
        method: request && request.method ? String(request.method) : "",
        status: 500,
        code: e && e.code || "GATEWAY_ERROR",
        message: sanitizeErrorMessage(e)
      }));
      return jsonResponse({ ok: false, error: "GATEWAY_ERROR", message: "Lỗi nội bộ Worker Gateway." }, 500, request, env);
    }
  },
  /**
   * @param {ScheduledEvent} event
   * @param {WorkerEnv} env
   * @param {ExecutionContext} ctx
   */
  async scheduled(event, env, ctx) {
    const runTask = (taskName, fn) => fn().then((res) => {
      if (res && res.ok === false && !res.skipped) {
        console.error(JSON.stringify({
          level: "error",
          event: "gateway_cron_partial_error",
          task: taskName,
          cron: event && event.cron || "",
          failedStores: Array.isArray(res.processed) ? res.processed.filter((p) => p && p.ok === false).map((p) => ({ storeId: p.storeId || "", error: sanitizeErrorMessage(p.error).slice(0, 150) })) : []
        }));
      }
      return res;
    }).catch((e) => {
      const safeErr = sanitizeErrorMessage(e);
      console.error(JSON.stringify({
        level: "error",
        event: "gateway_cron_error",
        task: taskName,
        cron: event && event.cron || "",
        error: safeErr
      }));
      return { ok: false, error: safeErr };
    });
    const promise = Promise.all([
      runTask("eod", () => runScheduledEod(event, env)),
      runTask("backup", () => runScheduledBackup(event, env))
    ]);
    if (ctx && typeof ctx.waitUntil === "function") ctx.waitUntil(promise);
    return promise;
  }
};
export {
  ALIAS_KEY_RE,
  BACKUP_EXCLUDED_TOP_KEYS,
  TG_KEYBOARD_BUTTONS,
  TG_READ_FAIL_TEXT,
  TG_TRUNCATED_NOTE,
  answerTelegramCallback,
  answerTelegramCommand,
  applyNotifyScheduleV2,
  backupDateKeyFor,
  backupKeyFor,
  backupKeysToPrune,
  backupManifestKeyFor,
  backupMonthKeyFor,
  backupPrefixFor,
  buildBackupDrillText,
  buildCronEodReportText,
  buildCronRemindText,
  buildCronShift1Text,
  buildHd098Text,
  buildMonthDiffText,
  buildMonthTotalText,
  buildQuotaWarnText,
  buildStaffDayText,
  buildTelegramPayload,
  buildTgDayPicker,
  buildTgHd098DayPicker,
  buildTgMenuKeyboard,
  buildTgReplyKeyboard,
  buildTgStaffPicker,
  buildWeeklyReportText,
  buildZaloPayloads,
  capNotifyText,
  clearAliasRateCacheForTest,
  clearAppCheckCacheForTest,
  clearTokenCacheForTest2 as clearTokenCacheForTest,
  index_default as default,
  findStaffSlots,
  getGoogleAccessToken,
  handleGatewayRequest,
  handleResolveAlias,
  handleTelegramWebhook,
  isAppCheckEnabled,
  isReservedNotifyDedupeKey,
  keyboardActionOf,
  listHd098Days,
  listPendingStaff,
  mergeCronDay,
  parseDayArg,
  parseMonthArg,
  parseTelegramCommand,
  parseTgLookupIds,
  quotaLevelReached,
  readIdTokenAuthTimeSec,
  rtdbCasUpdate,
  rtdbRequestWithMeta,
  runScheduledBackup,
  runScheduledEod,
  setNotifySleepForTest,
  splitTelegramText,
  sumBucketBytes,
  textFingerprint,
  timingSafeEqualStr,
  verifyAppCheckIfEnabled,
  verifyBackupRestorable,
  verifyGatewayCaller
};
