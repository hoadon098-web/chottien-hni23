// V23.2: Canh sao lưu đêm. Tới 07:00 giờ VN mà bản sao lưu hôm nay chưa có trên R2 thì chạy bù 1 lần;
// chạy bù vẫn hỏng thì nhắn Telegram / Zalo để Quản lý biết ngay (trước đây lỗi chỉ nằm trong nhật ký Cloudflare).
// V24.5: Gateway bị mất kết nối kho R2 (thiếu BACKUP_BUCKET dù R2_BACKUP_EXPECTED = "true") cũng nhắn, trước đây bỏ qua im lặng.
// Phần của Cloudflare Worker Gateway (worker/src/index.js là điểm vào). wrangler deploy thẳng từ worker/src/index.js; build.py gom bản worker/hni23-gateway.js (không commit) cho unit test.
import { getNowMs, getProjectId } from "./01-config-http.js";
import { getDbBaseUrl, getGoogleAccessToken, rtdbRequest } from "./02-google-auth-rtdb.js";
import { dispatchToChannels } from "./04-notify-channels.js";
import { discoverCronStoreIds, getVietnamDateParts } from "./07-cron-eod.js";
import { loadStoreNotifyCfg } from "./10-telegram-bot.js";
import { backupKeyFor, backupManifestKeyFor, runScheduledBackup } from "./11-backup-r2.js";

export const BACKUP_WATCH_FROM_HOUR_VN = 7;
export const BACKUP_WATCH_UNTIL_HOUR_VN = 12;

/** @param {R2Bucket} bucket @param {string} storeId @param {{ year: number, month: number, day: number }} vn */
async function hasTodayBackup(bucket, storeId, vn) {
  return Boolean(await bucket.head(backupManifestKeyFor(storeId, vn)) || await bucket.head(backupKeyFor(storeId, vn)));
}

/** @param {{ storeName?: string, vn?: { year?: number, month?: number, day?: number }, error?: string, noBucket?: boolean }} opts */
export function buildBackupMissedText(opts) {
  const { storeName = "", vn, error, noBucket } = opts || {};
  const d = vn || {};
  const dateStr = `${String(d.day || "?").padStart(2, "0")}/${String(d.month || "?").padStart(2, "0")}/${d.year || "?"}`;
  return [
    `🚨 SAO LƯU ĐÊM ${dateStr} THẤT BẠI — ${storeName}`,
    `Lỗi: ${error || "không rõ"}`,
    (noBucket ? "Các đêm tới cũng sẽ không có bản sao lưu cho tới khi nối lại kho." : "Hệ thống đã thử chạy bù nhưng chưa được.") + " Dữ liệu trên Cloud vẫn còn nguyên, chỉ thiếu bản sao lưu của hôm nay.",
    "Cách xử lý: trong app bấm Sao lưu để tải 1 bản về máy, rồi kiểm tra R2 / Worker trên Cloudflare."
  ].join("\n");
}

/** Mã lỗi gọn, không kèm địa chỉ hay khóa bí mật. @param {any} e */
function shortError(e) {
  return String((e && e.message) || e || "").replace(/https?:\/\/\S+/g, "[địa chỉ]").replace(/access_token=\S+/gi, "[khóa]").slice(0, 200);
}

/**
 * Chạy trong scheduled() (Cron 15 phút/lần); chỉ làm việc từ 07:00 tới 11:59 giờ VN, mỗi ngày báo tối đa 1 lần cho mỗi cửa hàng.
 * @param {ScheduledEvent | null} event
 * @param {WorkerEnv} [env]
 * @param {WorkerDeps} [deps]
 */
export async function runScheduledBackupWatch(event, env, deps) {
  const bucket = env && env.BACKUP_BUCKET;
  const noBucket = !bucket || typeof bucket.head !== "function";
  // Cửa hàng chủ động tắt sao lưu (R2_BACKUP = false khi deploy) thì không nhắn.
  if (noBucket && String((env && env.R2_BACKUP_EXPECTED) || "").trim().toLowerCase() !== "true") return { ok: true, skipped: "NO_BUCKET" };
  if (!(getProjectId(env) && env.FIREBASE_CLIENT_EMAIL && env.FIREBASE_PRIVATE_KEY && getDbBaseUrl(env))) return { ok: false, skipped: "NO_SERVICE_ACCOUNT" };
  const nowMs = getNowMs(deps);
  const vn = getVietnamDateParts(nowMs);
  if (vn.hour < BACKUP_WATCH_FROM_HOUR_VN || vn.hour >= BACKUP_WATCH_UNTIL_HOUR_VN) return { ok: true, skipped: "OUTSIDE_WINDOW" };

  const accessToken = await getGoogleAccessToken(env, deps);
  const storeIds = await discoverCronStoreIds(env, accessToken, deps);
  const dedupeKey = `r2_missed_${vn.year}_${vn.month}_d${vn.day}`;
  const missing = [];
  for (const storeId of storeIds) {
    if (!noBucket && await hasTodayBackup(bucket, storeId, vn)) continue;
    const sent = await rtdbRequest(env, accessToken, `stores/${storeId}/notifySent/${dedupeKey}`, null, deps).catch(() => null);
    if (!(sent && sent.ok)) missing.push(storeId);
  }
  if (!missing.length) return { ok: true, processed: [] };

  /** @type {Array<{ storeId: string, ok?: boolean, skipped?: string, error?: string }>} */
  let retried = [];
  let runError = noBucket ? "Gateway không còn nối với kho sao lưu R2" : "";
  if (!noBucket) {
    try {
      const res = await runScheduledBackup({ hniBackupRetry: true }, env, deps);
      retried = ("processed" in res && res.processed) || [];
    } catch (e) {
      runError = shortError(e);
    }
  }

  const processed = [];
  for (const storeId of missing) {
    const row = retried.find(r => r.storeId === storeId);
    // V27.3: bản sao lưu nhiều tháng đang làm dở, lượt sau làm tiếp: chưa phải hỏng.
    if (row && row.skipped === "NEXT_RUN") { processed.push({ storeId, ok: true, skipped: "NEXT_RUN" }); continue; }
    if (row && row.skipped === "EMPTY_STORE") { processed.push({ storeId, skipped: "EMPTY_STORE" }); continue; }
    if (!noBucket && await hasTodayBackup(bucket, storeId, vn).catch(() => false)) { processed.push({ storeId, ok: true, recovered: true }); continue; }
    const error = shortError((row && row.error) || runError || "không thấy file sao lưu trên R2");
    const { pubCfg, channelCfg } = await loadStoreNotifyCfg(env, accessToken, storeId, deps);
    let alerted = false;
    if (pubCfg.notifyEnabled) {
      const storeName = String(pubCfg.storeName || storeId);
      const results = await dispatchToChannels(channelCfg, {
        storeId, storeName, eventType: "r2_missed", title: "Sao lưu đêm thất bại",
        text: buildBackupMissedText({ storeName, vn, error, noBucket }), sentAt: new Date(nowMs).toISOString()
      }, deps);
      alerted = results.some(r => r.ok);
      if (alerted) {
        await rtdbRequest(env, accessToken, `stores/${storeId}/notifySent/${dedupeKey}`, {
          method: "PUT", body: { ok: true, eventType: "r2_missed", by: "worker-cron", error, sentAt: new Date(nowMs).toISOString() }
        }, deps).catch(() => {});
      }
    }
    processed.push({ storeId, ok: false, error, alerted });
  }
  return { ok: processed.every(p => p.ok !== false), processed };
}
