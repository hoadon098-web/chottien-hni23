// Tra cứu khóa bí danh đăng nhập (POST /api/auth/resolve-alias) & xác thực Firebase App Check tùy chọn.
// Phần của Cloudflare Worker Gateway (worker/src/index.js là điểm vào). wrangler deploy thẳng từ worker/src/index.js; build.py gom bản worker/hni23-gateway.js (không commit) cho unit test.
import { DEFAULT_STORE_ID_FALLBACK, getFetch, getNowMs, jsonResponse, sanitizeStoreId } from "./01-config-http.js";
import { getDbBaseUrl, getGoogleAccessToken, rtdbCasUpdate, rtdbRequest, rtdbRequestWithMeta } from "./02-google-auth-rtdb.js";

export const ALIAS_KEY_RE = /^(?:p_[0-9a-f]{40}|h_[0-9a-f]{32}|[a-z0-9,_-]{3,30})$/;
export const APP_CHECK_JWKS_DEFAULT_URL = "https://firebaseappcheck.googleapis.com/v1/jwks";

const ALIAS_RATE_CACHE_MAX = 2000;
const APP_CHECK_JWKS_MIN_TTL_MS = 60000;
const APP_CHECK_JWKS_MAX_TTL_MS = 21600000;
const APP_CHECK_JWKS_DEFAULT_TTL_MS = 3600000;
const APP_CHECK_JWKS_COOLDOWN_MS = 60000;

const PROVISIONED_STORE_CACHE_MAX = 500;
const PROVISIONED_STORE_TTL_MS = 300000;

const aliasRateIsolateCache = new Map();
const appCheckJwksCache = new Map();
const provisionedStoreCache = new Map();

export function clearAliasRateCacheForTest() {
  aliasRateIsolateCache.clear();
  provisionedStoreCache.clear();
}

export function clearAppCheckCacheForTest() {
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
  return Array.from(new Uint8Array(buf), b => b.toString(16).padStart(2, "0")).join("");
}

function peekIsolateAliasRate(cacheKey, maxCount, windowMs, nowMs) {
  const existing = aliasRateIsolateCache.get(cacheKey);
  if (existing && nowMs >= existing.windowStart && nowMs - existing.windowStart < windowMs) {
    if (existing.count >= maxCount) {
      const remainingMs = Math.max(1000, windowMs - (nowMs - existing.windowStart));
      return { allowed: false, retryAfterSec: Math.max(1, Math.ceil(remainingMs / 1000)) };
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
      if (oldest === undefined) break;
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

// Hoàn lại lượt isolate đã trừ khi request bị 429 KHÔNG do chính khóa này (vd. IP bị chặn vì aliasKey cạn).
function refundIsolateAliasRate(cacheKey, windowMs, nowMs) {
  const existing = aliasRateIsolateCache.get(cacheKey);
  if (existing && nowMs >= existing.windowStart && nowMs - existing.windowStart < windowMs && existing.count > 0) {
    existing.count--;
  }
}

// Ghi nhớ trong isolate rằng khóa đã cạn trên RTDB để các request sau bị chặn ngay ở bước peek (không đốt quota IP, không đọc RTDB).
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

/**
 * @param {WorkerEnv} env
 * @param {string} accessToken
 * @param {string} storeId
 * @param {number} nowMs
 * @param {WorkerDeps} [deps]
 */
async function ensureProvisionedStoreExists(env, accessToken, storeId, nowMs, deps) {
  const cacheKey = `${getDbBaseUrl(env)}|${storeId}`;
  const cached = provisionedStoreCache.get(cacheKey);
  if (cached && nowMs >= cached.verifiedAt && nowMs - cached.verifiedAt < PROVISIONED_STORE_TTL_MS) {
    return true;
  }
  const shallow = await rtdbRequest(env, accessToken, `stores/${storeId}`, { shallow: true }, deps);
  const exists = Boolean(shallow && typeof shallow === "object" && Object.keys(shallow).some(k => k !== "aliasRate"));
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
      if (oldest === undefined) break;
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
    return undefined;
  }
  return inWindow ? { windowStart, count: count + 1 } : { windowStart: nowMs, count: 1 };
}

function retryAfterSecondsFor(val, windowMs, nowMs) {
  const windowStart = Number(val && val.windowStart) || 0;
  const remainingMs = windowStart > 0 && nowMs >= windowStart
    ? Math.max(1000, windowMs - (nowMs - windowStart))
    : windowMs;
  return Math.max(1, Math.ceil(remainingMs / 1000));
}

/**
 * @param {Request} request
 * @param {WorkerEnv} env
 * @param {WorkerDeps} [deps]
 */
export async function handleResolveAlias(request, env, deps) {
  const body = await request.json().catch(() => null);
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    return jsonResponse({ ok: false, error: "INVALID_JSON", message: "Body JSON không hợp lệ." }, 400, request, env);
  }
  const defaultStoreId = sanitizeStoreId((env && env.DEFAULT_STORE_ID) || DEFAULT_STORE_ID_FALLBACK);
  const rawStoreId = (body.storeId === undefined || body.storeId === null || body.storeId === "")
    ? defaultStoreId
    : body.storeId;
  const storeId = typeof rawStoreId === "string" ? sanitizeStoreId(rawStoreId) : "";
  if (!storeId) {
    return jsonResponse({ ok: false, error: "INVALID_STORE_ID", message: "storeId không hợp lệ." }, 400, request, env);
  }
  const aliasKey = typeof body.aliasKey === "string" ? body.aliasKey.trim() : "";
  if (!ALIAS_KEY_RE.test(aliasKey)) {
    return jsonResponse({ ok: false, error: "INVALID_ALIAS_KEY", message: "Khóa tra cứu không hợp lệ." }, 400, request, env);
  }

  const nowMs = getNowMs(deps);
  const windowMs = parsePositiveInt(env && env.ALIAS_RATE_LIMIT_WINDOW_MS, 300000);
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

  const allowedStoresRaw = String((env && env.ALLOWED_STORE_IDS) || "").trim();
  if (allowedStoresRaw) {
    const allowedSet = new Set(allowedStoresRaw.split(",").map(s => sanitizeStoreId(s)).filter(Boolean));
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
  const ipExhausted = computeRateWindowUpdate(ipMeta.data, maxPerIp, windowMs, nowMs) === undefined;
  const akExhausted = computeRateWindowUpdate(akMeta.data, maxPerAlias, windowMs, nowMs) === undefined;
  if (ipExhausted || akExhausted) {
    const retryAfterSec = Math.max(
      ipExhausted ? retryAfterSecondsFor(ipMeta.data, windowMs, nowMs) : 1,
      akExhausted ? retryAfterSecondsFor(akMeta.data, windowMs, nowMs) : 1
    );
    if (ipExhausted) markIsolateAliasExhausted(ipCacheKey, ipMeta.data, maxPerIp, windowMs, nowMs);
    if (akExhausted) markIsolateAliasExhausted(akCacheKey, akMeta.data, maxPerAlias, windowMs, nowMs);
    // Bị chặn chỉ vì aliasKey đã cạn (không phải lỗi của IP này) -> hoàn lượt IP đã trừ trong isolate.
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
    prev => computeRateWindowUpdate(prev, maxPerIp, windowMs, nowMs),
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
    prev => computeRateWindowUpdate(prev, maxPerAlias, windowMs, nowMs),
    deps,
    6,
    akMeta
  );
  if (!akCas.committed) {
    // Thua cuộc đua đồng thời trên aliasKey: hoàn lại lượt IP vừa ghi lên RTDB (và isolate) để không đốt quota IP oan.
    const committedIp = ipCas.value;
    await rtdbCasUpdate(
      env,
      accessToken,
      ipShardPath,
      prev => {
        const ws = Number(prev && prev.windowStart) || 0;
        const cnt = Number(prev && prev.count) || 0;
        if (!committedIp || ws !== committedIp.windowStart || cnt <= 0) return undefined;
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
  const email = node && typeof node === "object" && typeof node.email === "string"
    ? node.email.trim().toLowerCase()
    : "";
  if (email && email.length <= 80 && /^[a-z0-9._-]+@hni23\.local$/.test(email)) {
    return jsonResponse({ ok: true, email }, 200, request, env);
  }
  return jsonResponse({ ok: false, error: "ALIAS_NOT_FOUND" }, 200, request, env);
}

// ==================== Firebase App Check tùy chọn ====================

/** @param {WorkerEnv} [env] */
function getAppCheckConfig(env) {
  const projectNumber = String((env && env.FIREBASE_PROJECT_NUMBER) || "").trim();
  const enforceRaw = String((env && env.APP_CHECK_ENFORCE) || "").trim().toLowerCase();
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

/** @param {WorkerEnv} [env] */
export function isAppCheckEnabled(env) {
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
  const ms = Number(m[1]) * 1000;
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
