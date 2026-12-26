// Hằng số, đọc cấu hình môi trường, CORS và trả JSON.
// Phần của Cloudflare Worker Gateway (worker/src/index.js là điểm vào). wrangler deploy thẳng từ worker/src/index.js; build.py gom bản worker/hni23-gateway.js (không commit) cho unit test.

export const GOOGLE_TOKEN_URL = "https://oauth2.googleapis.com/token";
export const IDKIT_BASE = "https://identitytoolkit.googleapis.com/v1";
export const OAUTH_SCOPES = [
  "https://www.googleapis.com/auth/identitytoolkit",
  "https://www.googleapis.com/auth/firebase.database",
  "https://www.googleapis.com/auth/userinfo.email"
].join(" ");

const DEFAULT_FIREBASE_PROJECT_ID = "chot-tien-hni23";
export const DEFAULT_FIREBASE_DB_URL = "https://chot-tien-hni23-default-rtdb.asia-southeast1.firebasedatabase.app";
export const DEFAULT_STORE_ID_FALLBACK = "HNI23";
export const DEFAULT_EOD_HOUR_VN = 22;
export const DEFAULT_EOD_MINUTE_VN = 30;
export const DEFAULT_REMIND_HOUR_VN = 16;
export const DEFAULT_REMIND_MINUTE_VN = 0;
export const DEFAULT_BACKUP_HOUR_VN = 3;
export const DEFAULT_BACKUP_KEEP_DAYS = 30;
export const BACKUP_PREFIX = "hni23-backup";

export const MIN_PASSWORD_LEN = 8;
export const tokenCache = new Map();

/** @param {WorkerEnv} [env] */
export function getProjectId(env) {
  return String((env && env.FIREBASE_PROJECT_ID) || DEFAULT_FIREBASE_PROJECT_ID).trim();
}

export function clearTokenCacheForTest() {
  tokenCache.clear();
}

export function getFetch(deps) {
  return (deps && typeof deps.fetch === "function") ? deps.fetch : globalThis.fetch;
}

/** Đếm số lần gọi mạng của cả lượt chạy: Cloudflare gói miễn phí chỉ cho 50 lần mỗi lượt. @param {WorkerDeps} [deps] @returns {WorkerDeps & { calls: { n: number } }} */
export function withCallCount(deps) {
  if (deps && deps.calls) return { ...deps, calls: deps.calls };
  const calls = { n: 0 };
  return { ...deps, calls, fetch: (url, init) => { calls.n++; return getFetch(deps)(url, init); } };
}

export function getNowMs(deps) {
  return (deps && typeof deps.now === "function") ? deps.now() : Date.now();
}

export function sanitizeStoreId(raw) {
  const s = String(raw || "").trim();
  return /^[a-zA-Z0-9_-]{1,64}$/.test(s) ? s : "";
}

export function sanitizeSafeKey(raw) {
  const s = String(raw || "").trim();
  if (!s) return "";
  return s.replace(/[^a-zA-Z0-9_:-]/g, "_").slice(0, 120); // dấu chấm bị Firebase cấm trong tên khóa
}

/** Mã tài khoản Firebase được ghép vào đường dẫn RTDB: chỉ nhận chữ, số, "_", "-" để không trỏ sang nhánh khác. @param {unknown} raw */
export function isSafeUid(raw) {
  return /^[A-Za-z0-9_-]{1,128}$/.test(String(raw || ""));
}

export function isValidEmail(email) {
  const s = String(email || "").trim().toLowerCase();
  return /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(s) && s.length <= 254;
}

function normalizeOrigin(origin, allowedOriginsRaw) {
  const raw = String(allowedOriginsRaw || "*").trim();
  if (!raw || raw === "*") return "*";
  const reqOrigin = String(origin || "").trim();
  const allowed = raw.split(",").map(s => s.trim()).filter(Boolean);
  if (reqOrigin && allowed.includes(reqOrigin)) return reqOrigin;
  return allowed[0] || "*";
}

/**
 * @param {Request} request
 * @param {WorkerEnv} [env]
 */
export function buildCorsHeaders(request, env) {
  const reqOrigin = request && request.headers ? request.headers.get("Origin") : "";
  const rawAllowed = String((env && env.ALLOWED_ORIGINS) || "*").trim();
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

/**
 * @param {unknown} data
 * @param {number} [status]
 * @param {Request} [request]
 * @param {WorkerEnv} [env]
 * @param {Record<string, string>} [extraHeaders]
 */
export function jsonResponse(data, status, request, env, extraHeaders) {
  return new Response(JSON.stringify(data), {
    status: status || 200,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      ...buildCorsHeaders(request, env),
      ...(extraHeaders || {})
    }
  });
}
