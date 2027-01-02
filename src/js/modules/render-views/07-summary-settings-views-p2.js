// Phần 2 của 07-summary-settings-views.js (V22.0: tách để mỗi file dưới 450 dòng code). File này chỉ import từ file gốc, file gốc không import ngược lại.
import { getCloudNowMs } from "../core/cloud-clock.js";
import { getMonthKey } from "../core/01-core-dialogs-state.js";
import { saveDB } from "../core/01-save-db.js";
import { ensureMonth } from "../core/02-month-day-calc.js";
import { swallow } from "../core/diag.js";
import { setHtml } from "../core/safe-html.js";
import { isRealStaffAccount, isStaffCloudAccount } from "../core/session-role.js";
import { emitSignal } from "../core/signals.js";
import { escXml, showQuickToast } from "../core/ui-toast.js";
import { flushActiveInputBeforeAction } from "../core/active-input.js";
import { STAFF_REVIEW_SNOOZE_KEY } from "../pure/app-keys.js";
import { vnDateParts } from "../pure/format-vn.js";
import { isConfiguredSlot, normalizeStr } from "../pure/report-text.js";
import { cloudUser, managerPreviewStaffMode, setMonthSettingsUnlocked } from "../state/session.js";
import { db } from "../state/core.js";
import { setStaffConfigUnlocked } from "../state/app-lock.js";
import { setStaffReviewTimer, staffReviewTimer } from "../state/render.js";
import { blockIfStaffCloudAccount, isManagerSessionActive } from "../core/manager-guard.js";
import { renderSummaryPopupContent } from "./07-summary-settings-views.js";
import { mustEl } from "../core/dom.js";
import { openStaffSettingsPopup } from "./07b-staff-month-settings.js";

export function closeMonthSettingsModal() {
  if (!isManagerSessionActive()) setMonthSettingsUnlocked(false);
  mustEl("monthSettingsModal").classList.remove("open");
  emitSignal("renderTabs");
}

export function closeStaffSettingsPopup() {
  if (!isManagerSessionActive()) setStaffConfigUnlocked(false);
  mustEl("staffPopupBackdrop").classList.remove("open");
  emitSignal("renderTabs");
}

export function openSummaryPopup() {
  if (blockIfStaffCloudAccount("Xem Tổng hợp cả tháng (số liệu của mọi nhân viên)")) return;
  flushActiveInputBeforeAction();
  const staffEl = document.getElementById("staffPopupBackdrop");
  if (staffEl && staffEl.classList.contains("open")) {
    if (!isManagerSessionActive()) setStaffConfigUnlocked(false);
    staffEl.classList.remove("open");
  }
  mustEl("summaryPopupBackdrop").classList.add("open");
  renderSummaryPopupContent();
  emitSignal("renderTabs");
}
// ==================== SANG THÁNG MỚI — HỎI QUẢN LÝ NHÂN SỰ CÓ THAY ĐỔI KHÔNG ====================
/** @param {string} mk */
export function getPrevMonthWithStaff(mk) {
  const keys = Object.keys(db || {}).filter(k => /^\d{4}-\d{2}$/.test(k) && k < mk && db[k] && Array.isArray(db[k].staff) && db[k].staff.length === 9).sort();
  return keys.length ? keys[keys.length - 1] : null;
}
export function realNowMonthKey() {
  return vnDateParts(getCloudNowMs()).mk;
}
/** @param {HniStaff} st */
export function staffSig(st) { return st ? `${normalizeStr(st.name || "")}|${String(st.erpCode || "").trim()}|${String(st.bccs || "").trim()}` : ""; }
export function needMonthStaffReview() {
  if (isRealStaffAccount() || isStaffCloudAccount() || managerPreviewStaffMode) return false;
  if (document.body.classList.contains("app-locked") || document.body.classList.contains("cloud-gate-locked")) return false;
  const mk = getMonthKey();
  if (mk < realNowMonthKey()) return false;            // không hỏi lại các tháng cũ
  const m = db[mk]; if (!m || Number(m.staffReviewedAt) > 0) return false;
  if (!getPrevMonthWithStaff(mk)) return false;        // tháng đầu tiên dùng app: không có gì để chép
  try { if (sessionStorage.getItem(STAFF_REVIEW_SNOOZE_KEY) === mk) return false; } catch (e) { swallow(e, "07-summary-settings-views:489"); }
  return true;
}
let staffReviewTimerMonth = "";
export function scheduleMonthStaffReview() {
  const el = document.getElementById("monthStaffReviewModal");
  if (el && el.classList.contains("open") && !needMonthStaffReview()) el.classList.remove("open");
  const need = needMonthStaffReview();
  // V30.5: đang chờ hỏi cho đúng tháng này thì để yên. Trước đây mỗi lần vẽ lại đều hẹn lại từ đầu, đang dùng app thì không bao giờ tới lượt hỏi.
  if (need && staffReviewTimer && staffReviewTimerMonth === getMonthKey()) return;
  clearTimeout(staffReviewTimer || 0);
  setStaffReviewTimer(null);
  if (!need) return;
  staffReviewTimerMonth = getMonthKey();
  // chờ Cloud kịp tải nhân sự (nếu QL khác đã xác nhận trên máy khác thì không hỏi nữa)
  setStaffReviewTimer(setTimeout(async () => {
    setStaffReviewTimer(null);
    if (!needMonthStaffReview()) return;
    if (cloudUser) {
      // V22.5: mở app không tải sẵn tháng trước nữa -> lấy nhân sự mới nhất của tháng trước rồi mới so sánh (chờ tối đa 4 giây)
      const mk = getMonthKey();
      await Promise.race([emitSignal("cloudMonthNeeded", getPrevMonthWithStaff(mk)), new Promise(r => setTimeout(r, 4000))]);
      if (getMonthKey() !== mk || !needMonthStaffReview()) return;
    }
    openMonthStaffReviewModal();
  }, typeof cloudUser !== "undefined" && cloudUser ? 2500 : 600));
}
export function openMonthStaffReviewModal() {
  const mk = getMonthKey(); const m = ensureMonth(); const pk = getPrevMonthWithStaff(mk);
  if (!pk) return;
  const prev = db[pk].staff; const [py, pm] = pk.split("-"); const [cy, cm] = mk.split("-");
  const rows = []; let diffCount = 0;
  for (let i = 0; i < 9; i++) {
    const a = prev[i], b = m.staff[i];
    const used = isConfiguredSlot(a) || isConfiguredSlot(b);
    if (!used) continue;
    const same = staffSig(a) === staffSig(b);
    if (!same) diffCount++;
    const show = isConfiguredSlot(b) ? b : a;
    rows.push(`<tr${same ? "" : ' class="msr-diff"'}><td>#${i + 1}</td><td><strong>${escXml(show.name || "")}</strong>${same ? "" : `<br><small>Tháng ${+pm}: ${escXml(a?.name || "—")}</small>`}</td><td>${escXml(String(show.erpCode || "—"))}</td><td>${escXml(String(show.bccs || "—"))}</td></tr>`);
  }
  let el = document.getElementById("monthStaffReviewModal");
  if (!el) {
    el = document.createElement("div"); el.id = "monthStaffReviewModal"; el.className = "modal-backdrop no-print";
    document.body.appendChild(el);
  }
  setHtml(el, `<div class="modal u-mw-560px">
    <h3 class="u-m-0-0-4px_c-1d4ed8">🗓️ Sang tháng ${+cm}/${cy} — Nhân sự có thay đổi không?</h3>
    <p class="u-m-0-0-10px_fs-13px_c-475569">App đã ${diffCount ? "chép" : "tự chép"} danh sách nhân sự từ <strong>tháng ${+pm}/${py}</strong>. Kiểm tra nhanh rồi chọn bên dưới.${diffCount ? ` <span class="u-c-b45309_fw-700">⚠ ${diffCount} người đang khác tháng ${+pm}.</span>` : ""}</p>
    <div class="u-mh-46vh_o-auto_b-1px-sol-e90d">
      <table class="msr-table"><thead><tr><th>#</th><th>Tên</th><th>Mã ERP</th><th>User BCCS2</th></tr></thead><tbody>${rows.join("") || `<tr><td colspan="4" class="u-ta-center_c-94a3b8">Chưa có nhân sự</td></tr>`}</tbody></table>
    </div>
    <div class="msr-actions">
      <button type="button" class="btn-green" data-act-click="confirmMonthStaffSame()">✅ ${diffCount ? `Dùng lại đúng nhân sự tháng ${+pm}` : `Không đổi — dùng như tháng ${+pm}`}</button>
      <button type="button" class="btn-blue" data-act-click="confirmMonthStaffEdit()">✏️ Có thay đổi — sửa nhân sự</button>
      <button type="button" class="btn-white u-b-1px-solid-border" data-act-click="snoozeMonthStaffReview()">Để sau</button>
    </div>
  </div>`);
  el.classList.add("open");
}
export function markMonthStaffReviewed() {
  const m = ensureMonth(); m.staffReviewedAt = Date.now();
  saveDB(`${getMonthKey()}/meta`);
  const el = document.getElementById("monthStaffReviewModal"); if (el) el.classList.remove("open");
}
export function confirmMonthStaffSame() {
  const mk = getMonthKey(); const m = ensureMonth(); const pk = getPrevMonthWithStaff(mk);
  if (pk) {
    const changed = db[pk].staff.some((st, i) => staffSig(st) !== staffSig(m.staff[i]));
    if (changed) emitSignal("undoPoint", `Dùng nhân sự tháng ${+pk.split("-")[1]} cho tháng ${+mk.split("-")[1]}`, null, "meta");
    if (changed) m.staff = JSON.parse(JSON.stringify(db[pk].staff));
  }
  markMonthStaffReviewed();
  emitSignal("renderTabs"); emitSignal("render");
  showQuickToast(`✅ Đã giữ nguyên nhân sự như tháng trước cho tháng ${+mk.split("-")[1]}`);
}
export function confirmMonthStaffEdit() {
  markMonthStaffReviewed();
  return openStaffSettingsPopup();
}
export function snoozeMonthStaffReview() {
  try { sessionStorage.setItem(STAFF_REVIEW_SNOOZE_KEY, getMonthKey()); } catch (e) { swallow(e, "07-summary-settings-views:553"); }
  const el = document.getElementById("monthStaffReviewModal"); if (el) el.classList.remove("open");
  showQuickToast("⏰ Sẽ hỏi lại lần mở app sau — sửa nhân sự: 🛠️ Tính năng → Cài đặt tháng → Nhân sự");
}
