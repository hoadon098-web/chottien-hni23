// V26.3: sửa số của ngày cũ đã có báo cáo trên Google Drive thì hiện dải nhắc hỏi có cập nhật file không.
// Ngày hôm nay và số hôm qua sửa trước 10:00 thì Gateway tự ghi lại (worker/src/18b-cron-drive.js), không cần hỏi.
// Gateway so số trên Cloud với dấu của file đã lưu, nên chỉ hỏi khi thật sự khác. Chờ sửa xong mới kiểm, không hỏi sau từng ô.
import { getCloudNowMs } from "../core/cloud-clock.js";
import { getCloudStoreId, getSavedCloudConfig } from "../core/cloud-config.js";
import { lsGet, lsRemove, lsSet, swallow } from "../core/diag.js";
import { getGatewayPublicConfig } from "../core/gateway-config.js";
import { isStaffCloudAccount } from "../core/session-role.js";
import { emitSignal, onSignal } from "../core/signals.js";
import { showQuickToast } from "../core/ui-toast.js";
import { DRIVE_DAY_PENDING_KEY } from "../pure/app-keys.js";
import { vnDateParts } from "../pure/format-vn.js";
import { extractDayForCloud } from "../pure/sync-core.js";
import { cloudLastSyncedMap, cloudPushInFlight } from "../state/cloud-sync.js";
import { cloudPendingDirtyKeys, db } from "../state/core.js";
import { driveDayBusy, driveDayStale, driveDayTimer, setDriveDayBusy, setDriveDayStale, setDriveDayTimer } from "../state/notify.js";
import { cloudUser, managerPreviewStaffMode } from "../state/session.js";
import { callHniCloudGateway } from "./09-gateway-notify-p2.js";

/** Chờ chừng này sau lần sửa cuối mới kiểm. */
const CHECK_DELAY_MS = 15000;
const AUTO_UPDATE_UNTIL_HOUR = 10;
const MAX_DAYS_SHOWN = 5;

/** Chỉ Admin / Quản lý, không lúc xem thử NV hay đang khóa màn hình. */
function canUpdateDriveDay() {
  const cls = document.body.classList;
  return !isStaffCloudAccount() && !managerPreviewStaffMode && !cls.contains("app-locked") && !cls.contains("cloud-gate-locked");
}

/** @returns {string[]} */
function readPendingDays() {
  try {
    const v = JSON.parse(lsGet(DRIVE_DAY_PENDING_KEY) || "[]");
    return Array.isArray(v) ? v.filter(k => /^\d{4}-\d{2}-\d{2}$/.test(String(k))) : [];
  } catch (e) { swallow(e, "09e-drive-day:pending"); return []; }
}

/** @param {string[]} days */
function writePendingDays(days) {
  if (days.length) lsSet(DRIVE_DAY_PENDING_KEY, JSON.stringify(days));
  else lsRemove(DRIVE_DAY_PENDING_KEY);
}

/** @param {string} dateKey */
const dropPendingDay = (dateKey) => writePendingDays(readPendingDays().filter(k => k !== dateKey));

/** @param {string} dateKey */
const showDay = (dateKey) => dateKey.split("-").reverse().join("/");

/** Các ngày cũ (cần hỏi) trong danh sách khóa vừa lưu, ví dụ "2026-12/day/5". @param {unknown} hint @param {number} nowMs @returns {string[]} */
export function oldDaysFromHint(hint, nowMs) {
  const now = vnDateParts(nowMs);
  // Trước 10:00 thì hôm qua còn được Gateway tự ghi lại nên chỉ hỏi từ hôm kia trở về trước.
  const limit = now.h < AUTO_UPDATE_UNTIL_HOUR ? vnDateParts(nowMs - 86400000).isoDate : now.isoDate;
  /** @type {string[]} */
  const out = [];
  for (const k of Array.isArray(hint) ? hint : [hint]) {
    const m = /^(\d{4}-\d{2})\/day\/(\d{1,2})$/.exec(String(k));
    const dateKey = m ? `${m[1]}-${m[2].padStart(2, "0")}` : "";
    if (dateKey && dateKey < limit) out.push(dateKey);
  }
  return out;
}

/** Khóa ngày của các ngày có số trong 1 tháng; onlyChanged: chỉ lấy ngày khác với bản đang có trên Cloud. @param {string} mk @param {boolean} onlyChanged */
function dayKeysOfMonth(mk, onlyChanged) {
  const days = (db && db[mk] && db[mk].days) || {};
  const nums = new Set(Object.keys(days));
  Object.keys(cloudLastSyncedMap).forEach(k => { if (k.startsWith(`${mk}/day/`)) nums.add(k.slice(12)); });
  return [...nums].map(d => `${mk}/day/${d}`).filter(k => {
    const d = days[Number(k.slice(12))];
    return !onlyChanged || !d || JSON.stringify(extractDayForCloud(d)) !== cloudLastSyncedMap[k];
  });
}

/** V27.3: lưu "tất cả" (dọn số trùng) hoặc đổi danh sách nhân viên của tháng cũng làm báo cáo các ngày cũ sai, không chỉ sửa từng ngày. @param {unknown} hint */
function expandHint(hint) {
  return (Array.isArray(hint) ? hint : [hint]).flatMap(h => {
    if (h === "all") return Object.keys(db || {}).filter(mk => /^\d{4}-\d{2}$/.test(mk)).flatMap(mk => dayKeysOfMonth(mk, true));
    const m = /^(\d{4}-\d{2})\/meta$/.exec(String(h));
    if (!m) return [h];
    let old = "";
    try { old = JSON.stringify(JSON.parse(cloudLastSyncedMap[String(h)] || "{}").staff || null); } catch { return []; }
    return old !== "null" && old !== JSON.stringify((db[m[1]] && db[m[1]].staff) || null) ? dayKeysOfMonth(m[1], false) : [];
  });
}

/** Khôi phục từ file: mọi ngày cũ của các tháng đó đều có thể khác file trên Drive. @param {string[]} months */
function noteRestoredMonths(months) { noteOldDayEdit(months.flatMap(mk => dayKeysOfMonth(mk, false))); }

/** @param {unknown} hint */
function noteOldDayEdit(hint) {
  const days = oldDaysFromHint(expandHint(hint), getCloudNowMs());
  if (!days.length || !canUpdateDriveDay() || !getGatewayPublicConfig().gatewayUrl) return;
  writePendingDays([...new Set([...readPendingDays(), ...days])].sort());
  scheduleDriveDayCheck();
}

export function scheduleDriveDayCheck() {
  if (!readPendingDays().length) return;
  if (driveDayTimer) clearTimeout(driveDayTimer);
  setDriveDayTimer(setTimeout(() => { setDriveDayTimer(null); checkDriveDays(); }, CHECK_DELAY_MS));
}

/** @param {string} action @param {string} dateKey */
const callDriveDay = (action, dateKey) => callHniCloudGateway("/api/admin/drive", "POST", { storeId: getCloudStoreId(getSavedCloudConfig()), action, dateKey });

export async function checkDriveDays() {
  const days = readPendingDays();
  if (!days.length || !cloudUser || !canUpdateDriveDay() || driveDayBusy) return;
  // Số chưa lên Cloud thì Gateway chưa thấy: chờ gửi xong rồi mới kiểm.
  if (cloudPushInFlight || cloudPendingDirtyKeys.size) { scheduleDriveDayCheck(); return; }
  /** @type {string[]} */
  const stale = [];
  for (const dateKey of days) {
    try {
      const res = await callDriveDay("checkDay", dateKey);
      if (driveDayTimer) return; // vừa sửa thêm trong lúc hỏi: lượt hẹn sau kiểm lại từ đầu
      if (res && res.stale) stale.push(dateKey);
      else dropPendingDay(dateKey);
    } catch (e) { swallow(e, "09e-drive-day:check"); } // mất mạng: ngày vẫn nằm trong danh sách chờ, lần mở app sau kiểm lại
  }
  setDriveDayStale(stale);
  renderDriveDayBanner();
}

export function renderDriveDayBanner() {
  const bar = document.getElementById("driveDayBanner");
  const txt = document.getElementById("driveDayBannerText");
  const btn = /** @type {HTMLButtonElement | null} */ (document.getElementById("driveDayBannerBtn"));
  if (!bar || !txt) return;
  const show = driveDayStale.length > 0 && canUpdateDriveDay();
  bar.style.display = show ? "flex" : "none";
  if (!show) return;
  const more = driveDayStale.length - MAX_DAYS_SHOWN;
  txt.textContent = `📁 Số liệu ngày ${driveDayStale.slice(0, MAX_DAYS_SHOWN).map(showDay).join(", ")}${more > 0 ? ` và ${more} ngày khác` : ""} đã đổi so với file báo cáo trên Google Drive. Cập nhật file luôn không?`;
  if (btn) { btn.disabled = driveDayBusy; btn.textContent = driveDayBusy ? "⏳ Đang cập nhật..." : "⬆ Cập nhật lên Drive"; }
}

/** Ẩn dải nhắc; lần mở app sau hoặc khi sửa tiếp ngày cũ thì hỏi lại. */
export function snoozeDriveDayBanner() {
  setDriveDayStale([]);
  renderDriveDayBanner();
}

export async function updateDriveDaysFromBanner() {
  if (driveDayBusy || !driveDayStale.length) return;
  setDriveDayBusy(true);
  renderDriveDayBanner();
  /** @type {string[]} */
  const saved = [];
  /** @type {string[]} */
  const empty = [];
  let error = "";
  try {
    await emitSignal("cloudPushNow", true);
    if (cloudPendingDirtyKeys.size) error = "Số vừa sửa chưa gửi được lên Cloud. Chờ có mạng rồi bấm lại.";
    for (const dateKey of error ? [] : driveDayStale) {
      const res = await callDriveDay("saveDay", dateKey);
      (res && res.skipped === "EMPTY_DAY" ? empty : saved).push(dateKey);
      dropPendingDay(dateKey);
    }
  } catch (e) { error = e instanceof Error ? e.message : String(e); }
  setDriveDayStale(driveDayStale.filter(k => !saved.includes(k) && !empty.includes(k)));
  setDriveDayBusy(false);
  renderDriveDayBanner();
  showQuickToast([
    saved.length ? `✅ Đã cập nhật báo cáo ngày ${saved.map(showDay).join(", ")} lên Google Drive.` : "",
    empty.length ? `⚠️ Ngày ${empty.map(showDay).join(", ")} không còn số liệu nên file cũ trên Drive giữ nguyên.` : "",
    error ? `⚠️ Chưa cập nhật được lên Drive: ${error}` : ""
  ].filter(Boolean).join(" "));
}

onSignal("beforeSaveDb", noteOldDayEdit);
onSignal("monthsRestored", noteRestoredMonths);
