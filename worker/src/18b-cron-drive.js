// V26.0: tự lưu lên Google Drive. V26.2: chia thư mục Tháng → Ngày, mỗi thư mục ngày chứa mọi file của ngày đó:
//   <thư mục cửa hàng>/2026-12/2026-12-25/HNI23_BaoCao_2026-12-25.xlsx        — từ 23:15 (sau giờ khóa sổ 23:00), sáng hôm sau số đổi thì cập nhật lại.
//   <thư mục cửa hàng>/2026-12/2026-12-25/HNI23_SaoLuu_2026-12-25.zip         — từ 05:00 sáng 26, chép từ bản sao lưu đêm 03:00 trên R2.
//   <thư mục cửa hàng>/2026-12/2026-12-25/HNI23_DuLieuChotTien_2026-12-25.json — cùng lúc, số cả tháng tới hết ngày 25, nạp lại được trong app.
//   <thư mục cửa hàng>/2026-12/Sao luu thang/HNI23_DuLieuChotTien_2026-12.json — V27.1: sao lưu cả tháng, từ 23:00 ngày cuối tháng;
//        05:00 sáng thì ghi thêm tháng cũ chưa có file và ghi lại tháng đã hết mà số còn đổi.
// Bản sao lưu chạy sáng sớm nên mang ngày của số liệu (hôm trước), không phải ngày chạy.
// Lỗi thì lượt sau thử lại; tới 08:00 vẫn lỗi thì nhắn Telegram / Zalo, mỗi ngày 1 lần.
// Phần của Cloudflare Worker Gateway (worker/src/index.js là điểm vào). wrangler deploy thẳng từ worker/src/index.js; build.py gom bản worker/hni23-gateway.js (không commit) cho unit test.
import { getNowMs, getProjectId, withCallCount } from "./01-config-http.js";
import { getDbBaseUrl, getGoogleAccessToken, rtdbRequest, unwrapRtdbPayload } from "./02-google-auth-rtdb.js";
import { dispatchToChannels } from "./04-notify-channels.js";
import { discoverCronStoreIds, getVietnamDateParts, hhmm, loadCronDayData } from "./07-cron-eod.js";
import { textFingerprint } from "./07d-notify-resume.js";
import { loadStoreNotifyCfg } from "./10-telegram-bot.js";
import { backupDateKeyFor, backupManifestKeyFor, sha256Hex } from "./11-backup-r2.js";
import { buildXlsx, buildZip, gunzipUtf8, zipEntryFromGzip, zipEntryFromText } from "./17-xlsx-zip.js";
import { buildDayReportSheets } from "./17b-day-report-xlsx.js";
import { buildMonthRestoreJson, monthHasData } from "./17d-month-file.js";
import { driveClient, driveError, ensureFolder, ensureRootFolder, getDriveAccessToken, loadDriveState, patchDriveState, putDriveFile } from "./18-google-drive.js";

/** @typedef {{ year: number, month: number, day: number, hour: number, minute: number }} VnParts */
/** @typedef {{ env: WorkerEnv, accessToken: string, storeId: string, state: import("./18-google-drive.js").DriveState, nowMs: number, deps?: WorkerDeps, drive?: { token: string, rootId: string, folders: Record<string, string> } }} DriveCtx */

/** @typedef {{ job?: string, ok?: boolean, skipped?: string, dateKey?: string, bytes?: number, error?: string, code?: string }} DriveJobResult */

export const DRIVE_EVENING_FROM_MIN_VN = 23 * 60 + 15;
export const MONTH_END_HOUR_VN = 23;
export const DRIVE_MORNING_FROM_HOUR_VN = 5;
export const DRIVE_MORNING_UNTIL_HOUR_VN = 12;
export const DRIVE_ALERT_FROM_HOUR_VN = 8;
const MAX_REPORT_SIGS = 370;
export const MONTH_FOLDER = "Sao luu thang";
/** Mỗi lượt chỉ ghi chừng này tháng để không vượt số lần gọi mạng của Worker; còn lại thì lượt sau ghi tiếp. */
const MAX_MONTHS_PER_RUN = 4;
const MAX_MAKEUP_PER_RUN = 4;
/** V27.2: Cloudflare gói miễn phí cắt ngang lượt chạy ở lần gọi mạng thứ 51. 1 việc tốn tối đa 14 lần, nên quá mốc này thì để lượt sau làm. */
const CALLS_BEFORE_NEW_JOB = 34;
/** @param {DriveCtx} ctx */
const noRoomLeft = ctx => Boolean(ctx.deps && ctx.deps.calls && ctx.deps.calls.n > CALLS_BEFORE_NEW_JOB);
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
      // Thư mục gốc cũ đã bị xóa: quên các file đã lưu để đưa lại vào thư mục mới.
      await patchDriveState(env, accessToken, storeId, { folderId: rootId, monthFile: null, reportSig: null, lastBackup: null }, deps);
      state.monthFile = undefined;
      state.reportSig = undefined;
      state.lastBackup = undefined;
      state.folderId = rootId;
    }
    ctx.drive = { token, rootId, folders: {} };
  }
  return ctx.drive;
}

/** @param {DriveCtx} ctx @param {string} mk thư mục tháng @param {string} sub thư mục con: ngày của số liệu hoặc MONTH_FOLDER @param {string} name @param {string} mimeType @param {Uint8Array} data */
async function saveToDrive(ctx, mk, sub, name, mimeType, data) {
  const { token, rootId, folders } = await openDrive(ctx);
  // Nhớ thư mục trong cả lượt chạy: Drive có lúc chưa tìm thấy ngay thư mục vừa tạo, tìm lại sẽ tạo trùng.
  folders[mk] ||= await ensureFolder(token, mk, rootId, ctx.deps);
  const parentId = folders[`${mk}/${sub}`] ||= await ensureFolder(token, sub, folders[mk], ctx.deps);
  await putDriveFile(token, { name, mimeType, parentId, data }, ctx.deps);
}

/** Số của 1 ngày kèm dấu để biết file trên Drive còn khớp không. @param {DriveCtx} ctx @param {VnParts} vn */
async function loadReportDay({ env, accessToken, storeId, deps }, vn) {
  const dateKey = backupDateKeyFor(vn);
  const { dayObj, monthStaff, dataReadError, readError } = await loadCronDayData(env, accessToken, storeId, dateKey.slice(0, 7), vn.day, deps);
  if (dataReadError) throw driveError("RTDB_READ_FAILED", `Chưa đọc được số liệu ngày ${dateKey} (${readError}).`);
  // V27.2: dấu lấy từ đúng nội dung file Excel, nên sửa thứ không có trong báo cáo (nhật ký, phiếu in...) không bị coi là file đã cũ.
  const opts = { storeName: storeId, dayObj, monthStaff, dateStr: dateKey.split("-").reverse().join("/"), stamp: "", keepEmpty: true };
  const sig = `s2:${textFingerprint(JSON.stringify(buildDayReportSheets(opts)))}`;
  // Dấu của file do bản trước V27.2 ghi: theo toàn bộ dữ liệu của ngày.
  const oldSig = textFingerprint(JSON.stringify(["thang/ngay", dayObj, monthStaff]));
  return { dateKey, opts, sig, oldSig };
}

/** V26.3: ngày đã có báo cáo trên Drive mà số nay đã khác. Ngày chưa từng lưu thì trả về false. @param {DriveCtx} ctx @param {VnParts} vn */
export async function isDayReportStale(ctx, vn) {
  const old = (ctx.state.reportSig || {})[backupDateKeyFor(vn)];
  if (!old) return false;
  const { sig, oldSig } = await loadReportDay(ctx, vn);
  return old !== (old.startsWith("s2:") ? sig : oldSig);
}

/** @param {DriveCtx} ctx @param {VnParts} vn ngày của báo cáo */
export async function saveDayReport(ctx, vn) {
  const { env, accessToken, storeId, state, nowMs, deps } = ctx;
  const { dateKey, opts, sig } = await loadReportDay(ctx, vn);
  if (state.reportSig && state.reportSig[dateKey] === sig) return { job: "report", skipped: "UNCHANGED" };
  const now = getVietnamDateParts(nowMs);
  const sheets = buildDayReportSheets({
    ...opts,
    stamp: `${hhmm(now.hour, now.minute)} ${backupDateKeyFor(now).split("-").reverse().join("/")}`,
    keepEmpty: Boolean(state.reportSig && state.reportSig[dateKey])
  });
  if (!sheets) return { job: "report", skipped: "EMPTY_DAY" };
  const data = await buildXlsx(sheets);
  await saveToDrive(ctx, dateKey.slice(0, 7), dateKey, `${storeId}_BaoCao_${dateKey}.xlsx`, XLSX_MIME, data);
  // Nhớ dấu của từng ngày đã lưu (khoảng 1 năm) để app biết ngày cũ nào đã sửa sau khi lưu.
  state.reportSig = { ...state.reportSig, [dateKey]: sig };
  /** @type {Record<string, unknown>} */
  const patch = { [`reportSig/${dateKey}`]: sig, lastReport: [dateKey, state.lastReport || ""].sort()[1], lastReportAt: nowMs };
  for (const k of Object.keys(state.reportSig).sort().slice(0, -MAX_REPORT_SIGS)) patch[`reportSig/${k}`] = null;
  await patchDriveState(env, accessToken, storeId, patch, deps);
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

/** Mở bản sao lưu đêm trên R2; null khi cửa hàng chủ động không dùng kho R2 (R2_BACKUP = false). @param {DriveCtx} ctx @param {VnParts} vn */
async function openNightBackup({ env, storeId }, vn) {
  const bucket = env.BACKUP_BUCKET;
  if (!bucket && String(env.R2_BACKUP_EXPECTED || "").trim().toLowerCase() !== "true") return null;
  if (!bucket) throw driveError("NO_BUCKET", "Gateway không nối với kho sao lưu đêm R2 nên không có bản để chép.");
  /** @param {string} key */
  const read = async key => {
    const obj = await bucket.get(key);
    if (!obj) throw driveError("NO_NIGHT_BACKUP", `Chưa có bản sao lưu đêm ${backupDateKeyFor(vn)} trên R2.`);
    return new Uint8Array(await obj.arrayBuffer());
  };
  const manifest = JSON.parse(await gunzipUtf8(await read(backupManifestKeyFor(storeId, vn))));
  return { read, manifest };
}

/** @param {DriveCtx} ctx @param {VnParts} vn ngày chạy sao lưu đêm (số liệu tới hết hôm trước) */
export async function saveNightBackup(ctx, vn) {
  const { env, accessToken, storeId, state, nowMs, deps } = ctx;
  const dateKey = backupDateKeyFor(vn);
  if (state.lastBackup === dateKey) return { job: "backup", skipped: "ALREADY_SAVED" };
  const night = await openNightBackup(ctx, vn);
  if (!night) return { job: "backup", skipped: "NO_BUCKET" };
  const { read, manifest } = night;
  for (const k of SECRET_KEYS) if (manifest.data) delete manifest.data[k];
  const entries = [
    await zipEntryFromText("HUONG_DAN_KHOI_PHUC.txt", restoreGuide(storeId)),
    await zipEntryFromText("manifest.json", JSON.stringify(manifest))
  ];
  const dataKey = backupDateKeyFor(getVietnamDateParts(Date.UTC(vn.year, vn.month - 1, vn.day - 1))), mk = dataKey.slice(0, 7);
  for (const m of manifest.months || []) {
    const gz = await read(m.key);
    entries.push(zipEntryFromGzip(`months/${m.monthKey}.json`, gz));
    if (m.monthKey !== mk) continue;
    const json = buildMonthRestoreJson(mk, JSON.parse(await gunzipUtf8(gz)).data, Date.parse(manifest.createdAt) || nowMs);
    if (json) await saveToDrive(ctx, mk, dataKey, `${storeId}_DuLieuChotTien_${dataKey}.json`, "application/json", new TextEncoder().encode(json));
  }
  const data = buildZip(entries);
  await saveToDrive(ctx, mk, dataKey, `${storeId}_SaoLuu_${dataKey}.zip`, "application/zip", data);
  state.lastBackup = [dateKey, state.lastBackup || ""].sort()[1]; // lưu bù bản cũ thì không lùi mốc
  await patchDriveState(env, accessToken, storeId, { lastBackup: state.lastBackup, lastBackupAt: nowMs }, deps);
  return { job: "backup", ok: true, dateKey, bytes: data.length };
}

/** Ghi file sao lưu của 1 tháng (dạng "Khôi phục dữ liệu" của app) và nhớ dấu nội dung. Tháng trống thì chỉ nhớ dấu. @param {DriveCtx} ctx @param {string} mk @param {string} sig @param {Parameters<typeof buildMonthRestoreJson>[1]} data @param {number} savedAt */
async function saveMonthFile(ctx, mk, sig, data, savedAt) {
  const { env, accessToken, storeId, state, deps } = ctx;
  let bytes = 0;
  if (data && monthHasData(data)) {
    // Tháng đã "dọn cho nhẹ" trong app bị bỏ các báo cáo thô: ghi file riêng, không đè lên bản đầy đủ đã lưu trước đó.
    const pruned = Number((unwrapRtdbPayload(data.meta) || {}).prunedAt) > 0 ? "_SauKhiDon" : "";
    const file = new TextEncoder().encode(buildMonthRestoreJson(mk, data, savedAt) || "");
    await saveToDrive(ctx, mk, MONTH_FOLDER, `${storeId}_DuLieuChotTien_${mk}${pruned}.json`, "application/json", file);
    bytes = file.length;
  }
  state.monthFile = { ...state.monthFile, [mk]: sig };
  await patchDriveState(env, accessToken, storeId, { [`monthFile/${mk}`]: sig }, deps);
  return bytes;
}

/** V27.1: từ 23:00 ngày cuối tháng, lưu file sao lưu của tháng vừa hết, đọc thẳng từ Firebase. Tới hết đêm số còn đổi thì lượt sau ghi lại. @param {DriveCtx} ctx @param {VnParts} vn */
export async function saveMonthEnd(ctx, vn) {
  const { env, accessToken, storeId, state, nowMs, deps } = ctx;
  const mk = backupDateKeyFor(vn).slice(0, 7);
  const data = await rtdbRequest(env, accessToken, `stores/${storeId}/months/${mk}`, null, deps);
  const sig = await sha256Hex(JSON.stringify(data));
  if (!data || (state.monthFile || {})[mk] === sig) return { job: "monthEnd", skipped: "UNCHANGED" };
  return { job: "monthEnd", ok: true, bytes: await saveMonthFile(ctx, mk, sig, data, nowMs) };
}

/**
 * V27.1: các tháng đã hết còn trên Cloud, lấy từ bản sao lưu đêm: tháng cũ chưa có file, hoặc số đổi sau lần lưu trước
 * (kể cả số gửi sau 23:00 ngày cuối tháng). Tháng bị xóa khỏi Cloud thì file trên Drive giữ nguyên.
 * @param {DriveCtx} ctx @param {VnParts} vn ngày chạy sao lưu đêm
 */
export async function saveMonthBackups(ctx, vn) {
  const { state, nowMs } = ctx;
  const night = await openNightBackup(ctx, vn);
  if (!night) return { job: "months", skipped: "NO_BUCKET" };
  const { read, manifest } = night;
  const thisMonth = backupDateKeyFor(vn).slice(0, 7);
  /** @type {Array<{ monthKey: string, key: string, rawBytes?: number, sig?: string }>} */
  const months = manifest.months || [];
  // Bản sao lưu đêm trước V27.1 chưa có sig thì tạm dùng độ dài.
  const todo = months.map(m => ({ mk: m.monthKey, key: m.key, sig: m.sig || `len${m.rawBytes || 0}` }))
    .filter(m => /^\d{4}-(0[1-9]|1[0-2])$/.test(m.mk) && m.mk < thisMonth && (state.monthFile || {})[m.mk] !== m.sig)
    .sort((a, b) => (a.mk < b.mk ? 1 : -1)).slice(0, MAX_MONTHS_PER_RUN);
  let bytes = 0, left = todo.length;
  for (const { mk, key, sig } of todo) {
    if (noRoomLeft(ctx)) break;
    left--;
    bytes += await saveMonthFile(ctx, mk, sig, JSON.parse(await gunzipUtf8(await read(key))).data, Date.parse(manifest.createdAt) || nowMs);
  }
  if (left) return { job: "months", ok: true, bytes, skipped: "NEXT_RUN" };
  return todo.length ? { job: "months", ok: true, bytes } : { job: "months", skipped: "UNCHANGED" };
}

/** @param {string} dateKey @returns {VnParts} */
const partsOfDateKey = dateKey => getVietnamDateParts(Date.UTC(+dateKey.slice(0, 4), +dateKey.slice(5, 7) - 1, +dateKey.slice(8, 10)));

/**
 * V27.3: 1 việc theo ngày (báo cáo / bản sao lưu đêm). Lỗi thì ghi ngày đó vào danh sách còn thiếu, lưu được thì gạch đi,
 * để những ngày lỡ trong lúc Drive mất kết nối được lưu bù sau khi kết nối lại.
 * @param {DriveCtx} ctx @param {"report" | "backup"} kind @param {VnParts} vn @returns {() => Promise<DriveJobResult>}
 */
export function dayJob(ctx, kind, vn) {
  return async () => {
    const { env, accessToken, storeId, state, deps } = ctx;
    const id = `${kind}_${backupDateKeyFor(vn)}`;
    const listed = Boolean(state.missed && state.missed[id]);
    /** @param {true | null} v */
    const mark = async v => {
      const { [id]: _old, ...rest } = state.missed || {};
      state.missed = v ? { ...rest, [id]: true } : rest;
      await patchDriveState(env, accessToken, storeId, { [`missed/${id}`]: v }, deps);
    };
    try {
      const res = await (kind === "report" ? saveDayReport(ctx, vn) : saveNightBackup(ctx, vn));
      if (listed) await mark(null);
      return res;
    } catch (e) {
      // Ngày cũ không còn bản sao lưu đêm trên R2 thì không bao giờ lưu bù được nữa: bỏ khỏi danh sách.
      if (listed && e && e.code === "NO_NIGHT_BACKUP") { await mark(null); return { job: kind, skipped: "NO_NIGHT_BACKUP" }; }
      if (!listed) await mark(true).catch(e2 => { console.warn("ghi ngày Drive còn thiếu lỗi", e2 && e2.message); });
      throw e;
    }
  };
}

/** Các ngày còn thiếu, cũ trước; bỏ ngày đã có trong lượt này. Mỗi lượt làm vài ngày, còn lại để lượt sau. @param {DriveCtx} ctx @param {string[]} skipIds */
export function makeUpJobs(ctx, skipIds) {
  return Object.keys(ctx.state.missed || {}).filter(id => /^(report|backup)_\d{4}-\d{2}-\d{2}$/.test(id) && !skipIds.includes(id))
    .sort((a, b) => (a.slice(-10) < b.slice(-10) ? -1 : 1)).slice(0, MAX_MAKEUP_PER_RUN)
    .map(id => dayJob(ctx, id.startsWith("report") ? "report" : "backup", partsOfDateKey(id.slice(-10))));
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
    if (noRoomLeft(ctx)) { done.push({ ok: true, skipped: "NEXT_RUN" }); continue; }
    try {
      done.push(await job());
    } catch (e) {
      error = driveErrorText(e);
      done.push({ ok: false, error, code: (e && e.code) || "" });
    }
  }
  // Còn việc để lượt sau thì giữ lỗi cũ: tối nhìn vào lỗi này để biết còn phải làm bù.
  const more = done.some(j => j.skipped === "NEXT_RUN");
  if (error || (state.lastError && !more)) {
    await patchDriveState(env, accessToken, storeId, { lastError: error || null, lastErrorAt: error ? nowMs : null }, deps)
      .catch(e => { console.warn("ghi trạng thái Drive lỗi", e && e.message); });
  }
  return { storeId, ok: !error, ...(error ? { error } : {}), ...(more ? { more } : {}), jobs: done };
}

/**
 * Chạy trong scheduled() (Cron 15 phút/lần).
 * @param {ScheduledEvent | null} event @param {WorkerEnv} [env] @param {WorkerDeps} [runDeps]
 */
export async function runScheduledDrive(event, env, runDeps) {
  if (!env || !driveClient(env)) return { ok: true, skipped: "DRIVE_NOT_CONFIGURED" };
  if (!(getProjectId(env) && env.FIREBASE_CLIENT_EMAIL && env.FIREBASE_PRIVATE_KEY && getDbBaseUrl(env))) return { ok: false, skipped: "NO_SERVICE_ACCOUNT" };
  const deps = withCallCount(runDeps);
  const nowMs = getNowMs(deps);
  const vn = getVietnamDateParts(nowMs);
  const evening = vn.hour * 60 + vn.minute >= DRIVE_EVENING_FROM_MIN_VN;
  // Buổi sáng mỗi giờ 1 lượt là đủ (số chỉ đổi khi Quản lý sửa ngày hôm qua).
  const morning = vn.hour >= DRIVE_MORNING_FROM_HOUR_VN && vn.hour < DRIVE_MORNING_UNTIL_HOUR_VN && vn.minute < 15;
  // 23:00 ngày cuối tháng: lưu file sao lưu cả tháng, rồi mỗi lượt tới hết đêm kiểm tra lại.
  const monthEnd = vn.hour === MONTH_END_HOUR_VN && getVietnamDateParts(nowMs + 86400000).day === 1;
  if (!evening && !morning && !monthEnd) return { ok: true, skipped: "OUTSIDE_WINDOW" };

  const accessToken = await getGoogleAccessToken(env, deps);
  const processed = [];
  for (const storeId of await discoverCronStoreIds(env, accessToken, deps)) {
    try {
      const state = await loadDriveState(env, accessToken, storeId, deps);
      if (!state.refreshToken) { processed.push({ storeId, skipped: "NOT_CONNECTED" }); continue; }
      const ctx = { env, accessToken, storeId, state, nowMs, deps };
      // Việc của buổi sáng: báo cáo hôm qua, bản sao lưu đêm, các tháng cũ.
      const yesterday = getVietnamDateParts(nowMs - 86400000);
      const morningJobs = [dayJob(ctx, "report", yesterday), dayJob(ctx, "backup", vn), () => saveMonthBackups(ctx, vn)];
      const today = backupDateKeyFor(vn);
      const makeUp = makeUpJobs(ctx, [`report_${backupDateKeyFor(yesterday)}`, `report_${today}`, `backup_${today}`]);
      const res = await runDriveJobs(ctx, morning ? [...morningJobs, ...makeUp] : [
        ...(evening ? [dayJob(ctx, "report", vn)] : []),
        ...(monthEnd ? [() => saveMonthEnd(ctx, vn)] : []),
        // Buổi sáng lỗi thì tối làm bù cả 3 việc (và lỗi không bị xóa oan khi chỉ báo cáo hôm nay lưu được).
        ...(state.lastError ? morningJobs : []),
        ...makeUp
      ]);
      processed.push(res);
      if (res.error && morning && vn.hour >= DRIVE_ALERT_FROM_HOUR_VN) await alertDriveFailed(ctx, vn, res.error);
    } catch (e) {
      processed.push({ storeId, ok: false, error: driveErrorText(e) });
    }
  }
  return { ok: processed.every(p => !("ok" in p) || p.ok !== false), processed };
}
