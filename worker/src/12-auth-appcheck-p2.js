// Phần 2 của 12-auth-appcheck.js (V22.0: tách để mỗi file dưới 450 dòng code). File này chỉ import từ file gốc, file gốc không import ngược lại.
import { getFetch, getNowMs } from "./01-config-http.js";
import { APP_CHECK_JWKS_COOLDOWN_MS, APP_CHECK_JWKS_DEFAULT_URL, appCheckJwksCache, base64UrlDecodeBytes, base64UrlDecodeJson, getAppCheckConfig, parseJwksTtlMs, parsePositiveInt } from "./12-auth-appcheck.js";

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
/**
 * @param {string} kid
 * @param {WorkerEnv} env
 * @param {number} nowMs
 * @param {WorkerDeps} [deps]
 */
async function resolveAppCheckJwk(kid, env, nowMs, deps) {
  const jwksUrl = String((env && env.APP_CHECK_JWKS_URL) || APP_CHECK_JWKS_DEFAULT_URL).trim();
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
const INVALID_APP_CHECK_RES = {
  ok: false,
  status: 401,
  error: "INVALID_APP_CHECK",
  message: "App Check token không hợp lệ hoặc bị thiếu."
};
/**
 * @param {Request} request
 * @param {WorkerEnv} env
 * @param {WorkerDeps} [deps]
 */
export async function verifyAppCheckIfEnabled(request, env, deps) {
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

  const token = String((request && request.headers && request.headers.get("X-Firebase-AppCheck")) || "").trim();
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

  if (
    header.alg !== "RS256"
    || typeof header.kid !== "string"
    || !header.kid
    || header.kid.length > 128
    || (header.typ !== undefined && header.typ !== "JWT")
  ) {
    return INVALID_APP_CHECK_RES;
  }

  const expectedIss = `https://firebaseappcheck.googleapis.com/${cfg.projectNumber}`;
  const expectedAud = `projects/${cfg.projectNumber}`;
  const audMatch = Array.isArray(payload.aud)
    ? payload.aud.includes(expectedAud)
    : payload.aud === expectedAud;
  const sub = typeof payload.sub === "string" ? payload.sub.trim() : "";
  const expectedAppId = String((env && env.FIREBASE_APP_ID) || "").trim();
  const nowMs = getNowMs(deps);
  const nowSec = Math.floor(nowMs / 1000);

  if (
    payload.iss !== expectedIss
    || !audMatch
    || !sub
    || (expectedAppId && sub !== expectedAppId)
    || typeof payload.exp !== "number"
    || !Number.isFinite(payload.exp)
    || nowSec >= payload.exp
    || (payload.nbf !== undefined && (typeof payload.nbf !== "number" || !Number.isFinite(payload.nbf) || nowSec < payload.nbf))
    || (payload.iat !== undefined && (typeof payload.iat !== "number" || !Number.isFinite(payload.iat)))
  ) {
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
  if (
    !jwk
    || jwk.kty !== "RSA"
    || (jwk.alg && jwk.alg !== "RS256")
    || (jwk.use && jwk.use !== "sig")
    || typeof jwk.n !== "string"
    || typeof jwk.e !== "string"
  ) {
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
