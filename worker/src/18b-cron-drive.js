// V26.0: tự lưu lên Google Drive, chia thư mục theo tháng:
//   <thư mục cửa hàng>/2026-12/Bao cao cuoi ngay/HNI23_BaoCao_2026-12-25.xlsx  — từ 23:15 (sau giờ khóa sổ 23:00), sáng hôm sau số đổi thì cập nhật lại.
//   <thư mục cửa hàng>/2026-12/Sao luu du lieu/HNI23_SaoLuu_2026-12-25.zip     — từ 05:00, chép từ bản sao lưu đêm 03:00 trên R2.
//   <thư mục cửa hàng>/2026-12/Sao luu du lieu/HNI23_DuLieuChotTien_2026-12-25.json — cùng lúc, số cả tháng tới hết hôm qua, nạp lại được trong app.
// Lỗi thì lượt sau thử lại; tới 08:00 vẫn lỗi thì nhắn Telegram / Zalo, mỗi ngày 1 lần.
// Phần của Cloudflare Worker Gateway (worker/src/index.js là điểm vào). wrangler deploy thẳng từ worker/src/index.js; build.py gom bản worker/hni23-gateway.js (không commit) cho unit test.
import { getNowMs, getProjectId } from "./01-config-http.js";
import { getDbBaseUrl, getGoogleAccessToken, rtdbRequest } from "./02-google-auth-rtdb.js";
import { dispatchToChannels } from "./04-notify-channels.js";
import { discoverCronStoreIds, getVietnamDateParts, hhmm, loadCronDayData, textFingerprint } from "./07-cron-eod.js";
import { loadStoreNotifyCfg } from "./10-telegram-bot.js";
import { backupDateKeyFor, backupManifestKeyFor } from "./11-backup-r2.js";
import { buildZip, gunzipUtf8, zipEntryFromGzip, zipEntryFromText } from "./17-xlsx-zip.js";
import { buildDayReportXlsx } from "./17b-day-report-xlsx.js";
import { buildMonthRestoreJson } from "./17d-month-file.js";
import { driveClient, driveError, ensureFolder, ensureRootFolder, getDriveAccessToken, loadDriveState, patchDriveState, putDriveFile } from "./18-google-drive.js";

/** @typedef {{ year: number, month: number, day: number, hour: number, minute: number }} VnParts */
/** @typedef {{ env: WorkerEnv, accessToken: string, storeId: string, state: import("./18-google-drive.js").DriveState, nowMs: number, deps?: WorkerDeps, drive?: { token: string, rootId: string } }} DriveCtx */

/** @typedef {{ job?: string, ok?: boolean, skipped?: string, dateKey?: string, bytes?: number, error?: string, code?: string }} DriveJobResult */

export const DRIVE_EVENING_FROM_MIN_VN = 23 * 60 + 15;
export const DRIVE_MORNING_FROM_HOUR_VN = 5;
export const DRIVE_MORNING_UNTIL_HOUR_VN = 12;
export const DRIVE_ALERT_FROM_HOUR_VN = 8;
const REPORT_FOLDER = "Bao cao cuoi ngay";
const BACKUP_FOLDER = "Sao luu du lieu";
const XLSX_MIME = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";
/** Token Telegram / Zalo của cửa hàng: không đưa lên Drive. */
const SECRET_KEYS = ["notifySecrets", "notifyBotHook"];

/** @param {string} storeId */
export const driveRootName = storeId => `Chot tien ${storeId}`;

/** Chỉ xin mã truy cập và kiểm tra thư mục gốc khi thật sự có file cần ghi. @param {DriveCtx} ctx */
async function openDrive(ctx) {
  if (!ctx.drive) {
    const { env, accessToken, storeId, state, deps } = ctx;
    const token = await getDriveAccessToken(env, String(state.refreshToken), deps);
    const rootId = await ensureRootFolder(token, String(state.folderId || ""), driveRootName(storeId), deps);
    if (rootId !== state.folderId) {
      await patchDriveState(env, accessToken, storeId, { folderId: rootId }, deps);
      state.folderId = rootId;
    }
    ctx.drive = { token, rootId };
  }
  return ctx.drive;
}

/** @param {DriveCtx} ctx @param {string} dateKey @param {string} folder @param {string} name @param {string} mimeType @param {Uint8Array} data */
async function saveToDrive(ctx, dateKey, folder, name, mimeType, data) {
  const { token, rootId } = await openDrive(ctx);
  const monthId = await ensureFolder(token, dateKey.slice(0, 7), rootId, ctx.deps);
  const parentId = await ensureFolder(token, folder, monthId, ctx.deps);
  await putDriveFile(token, { name, mimeType, parentId, data }, ctx.deps);
}

/** @param {DriveCtx} ctx @param {VnParts} vn ngày của báo cáo */
export async function saveDayReport(ctx, vn) {
  const { env, accessToken, storeId, state, nowMs, deps } = ctx;
  const dateKey = backupDateKeyFor(vn);
  const { dayObj, monthStaff, dataReadError, readError } = await loadCronDayData(env, accessToken, storeId, dateKey.slice(0, 7), vn.day, deps);
  if (dataReadError) throw driveError("RTDB_READ_FAILED", `Chưa đọc được số liệu ngày ${dateKey} (${readError}).`);
  const sig = textFingerprint(JSON.stringify([dayObj, monthStaff]));
  if (state.reportSig && state.reportSig[dateKey] === sig) return { job: "report", skipped: "UNCHANGED" };
  const now = getVietnamDateParts(nowMs);
  const data = await buildDayReportXlsx({
    storeName: storeId, dayObj, monthStaff,
    dateStr: dateKey.split("-").reverse().join("/"),
    stamp: `${hhmm(now.hour, now.minute)} ${backupDateKeyFor(now).split("-").reverse().join("/")}`
  });
  if (!data) return { job: "report", skipped: "EMPTY_DAY" };
  await saveToDrive(ctx, dateKey, REPORT_FOLDER, `${storeId}_BaoCao_${dateKey}.xlsx`, XLSX_MIME, data);
  // Chỉ nhớ dấu của ngày này: mỗi buổi chỉ xét đúng 1 ngày.
  state.reportSig = { [dateKey]: sig };
  await patchDriveState(env, accessToken, storeId, { reportSig: state.reportSig, lastReport: dateKey, lastReportAt: nowMs }, deps);
  return { job: "report", ok: true, dateKey, bytes: data.length };
}

/** @param {string} storeId */
const restoreGuide = storeId => [
  `BẢN SAO LƯU DỮ LIỆU ${storeId}`, "",
  "months/<tháng>.json : số liệu chốt tiền từng tháng. manifest.json : tài khoản, phân quyền, nhật ký, cài đặt.",
  "Token Telegram / Zalo không nằm trong file này, khôi phục cả cửa hàng thì phải điền lại trong app.", "",
  "Cách dễ nhất: dùng file ..._DuLieuChotTien_... nằm cùng thư mục, nạp trong app bằng Khôi phục dữ liệu (.json).",
  "Nếu tháng cần lấy không có file đó: mở months/<tháng>.json, lấy phần \"data\" lưu thành file .json riêng, rồi vào",
  `Firebase Console > Realtime Database > stores/${storeId}/months/<tháng> > Import JSON.`,
  "Import sẽ GHI ĐÈ nhánh đó: tải (Export JSON) bản đang có về trước khi làm."
].join("\r\n");

/** @param {DriveCtx} ctx @param {VnParts} vn */
export async function saveNightBackup(ctx, vn) {
  const { env, accessToken, storeId, state, nowMs, deps } = ctx;
  const dateKey = backupDateKeyFor(vn);
  if (state.lastBackup === dateKey) return { job: "backup", skipped: "ALREADY_SAVED" };
  const bucket = env.BACKUP_BUCKET;
  if (!bucket) throw driveError("NO_BUCKET", "Gateway không nối với kho sao lưu đêm R2 nên không có bản để chép.");
  /** @param {string} key */
  const read = async key => {
    const obj = await bucket.get(key);
    if (!obj) throw driveError("NO_NIGHT_BACKUP", `Chưa có bản sao lưu đêm ${dateKey} trên R2.`);
    return new Uint8Array(await obj.arrayBuffer());
  };
  const manifest = JSON.parse(await gunzipUtf8(await read(backupManifestKeyFor(storeId, vn))));
  for (const k of SECRET_KEYS) if (manifest.data) delete manifest.data[k];
  const entries = [
    await zipEntryFromText("HUONG_DAN_KHOI_PHUC.txt", restoreGuide(storeId)),
    await zipEntryFromText("manifest.json", JSON.stringify(manifest))
  ];
  const mk = backupDateKeyFor(getVietnamDateParts(nowMs - 86400000)).slice(0, 7);
  for (const m of manifest.months || []) {
    const gz = await read(m.key);
    entries.push(zipEntryFromGzip(`months/${m.monthKey}.json`, gz));
    if (m.monthKey !== mk) continue;
    const json = buildMonthRestoreJson(mk, JSON.parse(await gunzipUtf8(gz)).data, Date.parse(manifest.createdAt) || nowMs);
    if (json) await saveToDrive(ctx, dateKey, BACKUP_FOLDER, `${storeId}_DuLieuChotTien_${dateKey}.json`, "application/json", new TextEncoder().encode(json));
  }
  const data = buildZip(entries);
  await saveToDrive(ctx, dateKey, BACKUP_FOLDER, `${storeId}_SaoLuu_${dateKey}.zip`, "application/zip", data);
  state.lastBackup = dateKey;
  await patchDriveState(env, accessToken, storeId, { lastBackup: dateKey, lastBackupAt: nowMs }, deps);
  return { job: "backup", ok: true, dateKey, bytes: data.length };
}

/** @param {unknown} e */
export function driveErrorText(e) {
  return String((e instanceof Error && e.message) || e || "").replace(/https?:\/\/\S+/g, "[địa chỉ]").replace(/access_token=\S+/gi, "[khóa]").slice(0, 200);
}

/** @param {DriveCtx} ctx @param {VnParts} vn @param {string} error */
async function alertDriveFailed({ env, accessToken, storeId, nowMs, deps }, vn, error) {
  const markPath = `stores/${storeId}/notifySent/drive_fail_${vn.year}_${vn.month}_d${vn.day}`;
  const sent = await rtdbRequest(env, accessToken, markPath, null, deps).catch(() => null);
  if (sent && sent.ok) return;
  const { pubCfg, channelCfg } = await loadStoreNotifyCfg(env, accessToken, storeId, deps);
  if (!pubCfg.notifyEnabled) return;
  const storeName = String(pubCfg.storeName || storeId);
  const sentAt = new Date(nowMs).toISOString();
  const results = await dispatchToChannels(channelCfg, {
    storeId, storeName, eventType: "drive_fail", title: "Chưa lưu được lên Google Drive", sentAt,
    text: [
      `⚠️ CHƯA LƯU ĐƯỢC LÊN GOOGLE DRIVE — ${storeName}`, `Lỗi: ${error}`,
      "Số liệu trong app vẫn còn nguyên. Cách xử lý: Admin mở Cloud → Cấu hình & Phân quyền → Google Drive, bấm Kiểm tra."
    ].join("\n")
  }, deps);
  if (!results.some(r => r.ok)) return;
  await rtdbRequest(env, accessToken, markPath, { method: "PUT", body: { ok: true, eventType: "drive_fail", by: "worker-cron", error, sentAt } }, deps)
    .catch(e => { console.warn("ghi dấu báo lỗi Drive lỗi", e && e.message); });
}

/** Chạy từng việc, việc này lỗi không chặn việc kia. @param {DriveCtx} ctx @param {Array<() => Promise<DriveJobResult>>} jobs */
export async function runDriveJobs(ctx, jobs) {
  const { env, accessToken, storeId, state, nowMs, deps } = ctx;
  /** @type {DriveJobResult[]} */
  const done = [];
  let error = "";
  for (const job of jobs) {
    try {
      done.push(await job());
    } catch (e) {
      error = driveErrorText(e);
      done.push({ ok: false, error, code: (e && e.code) || "" });
    }
  }
  if (error || state.lastError) {
    await patchDriveState(env, accessToken, storeId, { lastError: error || null, lastErrorAt: error ? nowMs : null }, deps)
      .catch(e => { console.warn("ghi trạng thái Drive lỗi", e && e.message); });
  }
  return { storeId, ok: !error, ...(error ? { error } : {}), jobs: done };
}

/**
 * Chạy trong scheduled() (Cron 15 phút/lần).
 * @param {ScheduledEvent | null} event @param {WorkerEnv} [env] @param {WorkerDeps} [deps]
 */
export async function runScheduledDrive(event, env, deps) {
  if (!env || !driveClient(env)) return { ok: true, skipped: "DRIVE_NOT_CONFIGURED" };
  if (!(getProjectId(env) && env.FIREBASE_CLIENT_EMAIL && env.FIREBASE_PRIVATE_KEY && getDbBaseUrl(env))) return { ok: false, skipped: "NO_SERVICE_ACCOUNT" };
  const nowMs = getNowMs(deps);
  const vn = getVietnamDateParts(nowMs);
  const evening = vn.hour * 60 + vn.minute >= DRIVE_EVENING_FROM_MIN_VN;
  // Buổi sáng mỗi giờ 1 lượt là đủ (số chỉ đổi khi Quản lý sửa ngày hôm qua).
  const morning = vn.hour >= DRIVE_MORNING_FROM_HOUR_VN && vn.hour < DRIVE_MORNING_UNTIL_HOUR_VN && vn.minute < 15;
  if (!evening && !morning) return { ok: true, skipped: "OUTSIDE_WINDOW" };

  const accessToken = await getGoogleAccessToken(env, deps);
  const processed = [];
  for (const storeId of await discoverCronStoreIds(env, accessToken, deps)) {
    try {
      const state = await loadDriveState(env, accessToken, storeId, deps);
      if (!state.refreshToken) { processed.push({ storeId, skipped: "NOT_CONNECTED" }); continue; }
      const ctx = { env, accessToken, storeId, state, nowMs, deps };
      const res = await runDriveJobs(ctx, evening
        ? [() => saveDayReport(ctx, vn)]
        : [() => saveDayReport(ctx, getVietnamDateParts(nowMs - 86400000)), () => saveNightBackup(ctx, vn)]);
      processed.push(res);
      if (res.error && morning && vn.hour >= DRIVE_ALERT_FROM_HOUR_VN) await alertDriveFailed(ctx, vn, res.error);
    } catch (e) {
      processed.push({ storeId, ok: false, error: driveErrorText(e) });
    }
  }
  return { ok: processed.every(p => !("ok" in p) || p.ok !== false), processed };
}
