// V25.3: Dọn dấu vết cũ trên Firebase mỗi đêm 04:00 giờ VN (sau khung sao lưu 03:00):
//   - audit (nhật ký thao tác): xóa hẳn dòng quá 12 tháng, CHỈ khi đêm nay đã có bản sao lưu R2 (bản đó vẫn còn các dòng này thêm 30 ngày).
//   - notifySent / notifyFailed (dấu chống gửi trùng, lượt gửi lỗi): quá 120 ngày.
//   - aliasRate / notifyRate (đếm giới hạn lượt): quá 1 ngày, đã hết tác dụng từ lâu.
// Dòng không đọc được thời gian thì giữ nguyên. Đếm được bao nhiêu dòng thì ghi vào kết quả của Cron.
// Phần của Cloudflare Worker Gateway (worker/src/index.js là điểm vào). wrangler deploy thẳng từ worker/src/index.js; build.py gom bản worker/hni23-gateway.js (không commit) cho unit test.
import { getNowMs, getProjectId } from "./01-config-http.js";
import { getDbBaseUrl, getGoogleAccessToken, rtdbRequest } from "./02-google-auth-rtdb.js";
import { PUSH_CHARS } from "./05-admin-users.js";
import { discoverCronStoreIds, getVietnamDateParts } from "./07-cron-eod.js";
import { backupKeyFor, backupManifestKeyFor } from "./11-backup-r2.js";

export const CLEANUP_HOUR_VN = 4;
export const AUDIT_KEEP_MONTHS = 12;
const DAY_MS = 86400000;
export const NOTIFY_MARK_KEEP_MS = 120 * DAY_MS;
export const RATE_KEEP_MS = DAY_MS;
const DELETE_CHUNK = 300;

/** Thời điểm nằm trong khóa nhật ký: khóa push() của Firebase hoặc kiểu cũ "<mili giây>_xxxxxxxx". 0 = không đọc được. @param {string} key */
export function auditKeyTimeMs(key) {
  const old = /^(\d{13})_/.exec(key);
  if (old) return Number(old[1]);
  if (!/^-[0-9A-Za-z_-]{19}$/.test(key)) return 0;
  let t = 0;
  for (const c of key.slice(0, 8)) t = t * 64 + PUSH_CHARS.indexOf(c);
  return t;
}

/** Mốc xóa nhật ký: đúng 12 tháng trước. @param {number} nowMs */
export function auditCutoffMs(nowMs) {
  const d = new Date(nowMs);
  d.setUTCMonth(d.getUTCMonth() - AUDIT_KEEP_MONTHS);
  return d.getTime();
}

/** Thời điểm mới nhất ghi trong 1 dấu gửi thông báo / đếm lượt (số mili giây hoặc chuỗi ISO, nằm ngay trong dấu). 0 = không có. @param {unknown} node */
export function markTimeMs(node) {
  if (!node || typeof node !== "object") return 0;
  let best = 0;
  for (const [k, v] of Object.entries(node)) {
    if (!/(At|Ms|Start|^ts|^at)$/.test(k)) continue;
    const t = typeof v === "number" ? v : (typeof v === "string" ? Date.parse(v) : 0);
    if (Number.isFinite(t) && t > best) best = t;
  }
  return best;
}

/**
 * @param {WorkerEnv} env @param {string} accessToken @param {string} storeId @param {number} nowMs @param {boolean} hasBackup @param {WorkerDeps} [deps]
 */
export async function cleanupStore(env, accessToken, storeId, nowMs, hasBackup, deps) {
  /** @type {Record<string, number>} */
  const removed = {};
  /** @param {string} branch @param {string[]} keys */
  const drop = async (branch, keys) => {
    for (let i = 0; i < keys.length; i += DELETE_CHUNK) {
      const body = Object.fromEntries(keys.slice(i, i + DELETE_CHUNK).map(k => [k, null]));
      await rtdbRequest(env, accessToken, `stores/${storeId}/${branch}`, { method: "PATCH", body }, deps);
    }
    removed[branch] = keys.length;
  };
  /** @param {string} branch @param {number} keepMs */
  const dropOldMarks = async (branch, keepMs) => {
    const all = await rtdbRequest(env, accessToken, `stores/${storeId}/${branch}`, null, deps);
    await drop(branch, Object.keys(all || {}).filter(k => { const t = markTimeMs(all[k]); return t > 0 && t < nowMs - keepMs; }));
  };

  await dropOldMarks("notifySent", NOTIFY_MARK_KEEP_MS);
  await dropOldMarks("notifyFailed", NOTIFY_MARK_KEEP_MS);
  await dropOldMarks("aliasRate", RATE_KEEP_MS);
  await dropOldMarks("notifyRate", RATE_KEEP_MS);
  if (hasBackup) {
    // Đọc nông: chỉ lấy khóa, không tải nội dung cả năm nhật ký.
    const keys = Object.keys(await rtdbRequest(env, accessToken, `stores/${storeId}/audit`, { shallow: true }, deps) || {});
    const cutoff = auditCutoffMs(nowMs);
    await drop("audit", keys.filter(k => { const t = auditKeyTimeMs(k); return t > 0 && t < cutoff; }));
  }
  return removed;
}

/**
 * Chạy trong scheduled() (Cron 15 phút/lần), chỉ làm ở lượt đầu của 04 giờ sáng VN. Lỡ lượt thì đêm sau dọn tiếp.
 * @param {ScheduledEvent | null} event @param {WorkerEnv} [env] @param {WorkerDeps} [deps]
 */
export async function runScheduledCleanup(event, env, deps) {
  if (!(getProjectId(env) && env.FIREBASE_CLIENT_EMAIL && env.FIREBASE_PRIVATE_KEY && getDbBaseUrl(env))) return { ok: false, skipped: "NO_SERVICE_ACCOUNT" };
  const nowMs = getNowMs(deps);
  const vn = getVietnamDateParts(nowMs);
  if (vn.hour !== CLEANUP_HOUR_VN || vn.minute >= 15) return { ok: true, skipped: "OUTSIDE_WINDOW" };
  const accessToken = await getGoogleAccessToken(env, deps);
  const bucket = env.BACKUP_BUCKET;
  /** @type {Array<{ storeId: string, ok: boolean, removed?: Record<string, number>, error?: string }>} */
  const processed = [];
  for (const storeId of await discoverCronStoreIds(env, accessToken, deps)) {
    try {
      const hasBackup = Boolean(bucket && (await bucket.head(backupManifestKeyFor(storeId, vn)) || await bucket.head(backupKeyFor(storeId, vn))));
      processed.push({ storeId, ok: true, removed: await cleanupStore(env, accessToken, storeId, nowMs, hasBackup, deps) });
    } catch (e) {
      processed.push({ storeId, ok: false, error: String((e && e.message) || e).slice(0, 200) });
    }
  }
  return { ok: processed.every(p => p.ok), processed };
}
