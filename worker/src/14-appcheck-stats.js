// V21.3: Đếm số yêu cầu tới Gateway có / thiếu / sai mã Firebase App Check theo ngày (giờ VN) để biết khi nào
// bật được chế độ bắt buộc (APP_CHECK_ENFORCE = "strict") mà không chặn nhầm máy nào.
// Phần của Cloudflare Worker Gateway (worker/src/index.js là điểm vào). wrangler deploy thẳng từ worker/src/index.js; build.py gom bản worker/hni23-gateway.js (không commit) cho unit test.
// Lưu ở gatewayStats/appCheck/<yyyy-mm-dd> = { valid, missing, invalid } (Service Account ghi, app không đọc trực tiếp:
// /api/health trả tổng 7 ngày). Giữ 14 ngày gần nhất.
import { getNowMs, getProjectId } from "./01-config-http.js";
import { getDbBaseUrl, getGoogleAccessToken, rtdbCasUpdate, rtdbRequest } from "./02-google-auth-rtdb.js";
import { getVietnamDateParts } from "./07-cron-eod.js";

export const APP_CHECK_STATS_PATH = "gatewayStats/appCheck";
export const APP_CHECK_STATS_KEEP_DAYS = 14;
export const APP_CHECK_READY_MIN_REQUESTS = 20;
export const APP_CHECK_READY_MIN_PCT = 99;

/** Ngày gần nhất bản chạy này đã dọn số cũ. */
let lastCleanupDay = "";

/** @param {number} ms */
export function vnDateKey(ms) {
  const p = getVietnamDateParts(ms);
  return `${p.year}-${String(p.month).padStart(2, "0")}-${String(p.day).padStart(2, "0")}`;
}

/** Kết quả kiểm tra App Check của 1 yêu cầu -> "valid" | "missing" | "invalid". @param {{ ok: boolean, skipped?: boolean }} res */
export function classifyAppCheckResult(res) {
  if (!res || !res.ok) return "invalid";
  return res.skipped ? "missing" : "valid";
}

/** @param {WorkerEnv} env */
function hasServiceAccount(env) {
  return Boolean(getProjectId(env) && env && env.FIREBASE_CLIENT_EMAIL && env.FIREBASE_PRIVATE_KEY && getDbBaseUrl(env));
}

/**
 * Cộng 1 vào ô của ngày hôm nay (CAS theo ETag, không mất số khi 2 yêu cầu ghi cùng lúc). Lỗi thì bỏ qua (chỉ là thống kê).
 * @param {WorkerEnv} env @param {"valid" | "missing" | "invalid"} outcome @param {WorkerDeps} [deps]
 */
export async function recordAppCheckOutcome(env, outcome, deps) {
  if (!hasServiceAccount(env)) return false;
  try {
    const nowMs = getNowMs(deps);
    const accessToken = await getGoogleAccessToken(env, deps);
    const key = vnDateKey(nowMs);
    await rtdbCasUpdate(env, accessToken, `${APP_CHECK_STATS_PATH}/${key}`, (cur) => {
      const c = cur && typeof cur === "object" ? cur : {};
      return {
        valid: Math.max(0, Number(c.valid) || 0) + (outcome === "valid" ? 1 : 0),
        missing: Math.max(0, Number(c.missing) || 0) + (outcome === "missing" ? 1 : 0),
        invalid: Math.max(0, Number(c.invalid) || 0) + (outcome === "invalid" ? 1 : 0)
      };
    }, deps);
    // Dọn ngày cũ hơn 14 ngày. V28.1: mỗi bản chạy của Worker chỉ dọn 1 lần mỗi ngày, trước đây yêu cầu nào cũng đọc thêm 1 lượt.
    if (lastCleanupDay === key) return true;
    lastCleanupDay = key;
    const all = await rtdbRequest(env, accessToken, APP_CHECK_STATS_PATH, { shallow: true }, deps).catch(() => null);
    const keys = all && typeof all === "object" ? Object.keys(all).sort() : [];
    const drop = keys.slice(0, Math.max(0, keys.length - APP_CHECK_STATS_KEEP_DAYS));
    for (const k of drop) {
      await rtdbRequest(env, accessToken, `${APP_CHECK_STATS_PATH}/${k}`, { method: "DELETE" }, deps).catch(() => {});
    }
    return true;
  } catch {
    return false;
  }
}

/**
 * Tổng 7 ngày gần nhất + đánh giá đã sẵn sàng bật bắt buộc chưa.
 * @param {unknown} raw nhánh gatewayStats/appCheck @param {number} nowMs
 */
export function summarizeAppCheckStats(raw, nowMs) {
  const days = [];
  for (let k = 0; k < 7; k++) days.push(vnDateKey(nowMs - k * 86400000));
  let valid = 0, missing = 0, invalid = 0;
  for (const d of days) {
    const v = raw && typeof raw === "object" ? raw[d] : null;
    if (!v || typeof v !== "object") continue;
    valid += Math.max(0, Number(v.valid) || 0);
    missing += Math.max(0, Number(v.missing) || 0);
    invalid += Math.max(0, Number(v.invalid) || 0);
  }
  const total = valid + missing + invalid;
  const validPct = total ? Math.floor((valid / total) * 1000) / 10 : 0;
  return {
    days: 7, total, valid, missing, invalid, validPct,
    readyForStrict: total >= APP_CHECK_READY_MIN_REQUESTS && validPct >= APP_CHECK_READY_MIN_PCT
  };
}

/** @param {WorkerEnv} env @param {WorkerDeps} [deps] */
export async function loadAppCheckSummary(env, deps) {
  if (!hasServiceAccount(env)) return null;
  try {
    const accessToken = await getGoogleAccessToken(env, deps);
    const raw = await rtdbRequest(env, accessToken, APP_CHECK_STATS_PATH, null, deps);
    return summarizeAppCheckStats(raw, getNowMs(deps));
  } catch {
    return null;
  }
}
