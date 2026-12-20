// Phần 2 của 07-summary-settings-views.js (V22.0: tách để mỗi file dưới 450 dòng code). File này chỉ import từ file gốc, file gốc không import ngược lại.
import { getCloudNowMs } from "../cloud-sync/01-cloud-config-core.js";
import { flushActiveInputBeforeAction } from "../print-export-storage/07-folder-sync-portable.js";
import { isStaffProtected } from "../print-export-storage/06-staff-password.js";
import { renderApp, renderTabs } from "./02-render-views.js";
import { requireStaffPwForCloud } from "../cloud-sync/15-cloud-modal-ui.js";
import { getMonthKey } from "../core/01-core-dialogs-state.js";
import { saveDB } from "../core/01-core-dialogs-state-p2.js";
import { ensureMonth } from "../core/02-month-day-calc.js";
import { escXml, showQuickToast } from "../core/ui-toast.js";
import { STAFF_REVIEW_SNOOZE_KEY } from "../pure/app-keys.js";
import { fmt, vnDateParts } from "../pure/format-vn.js";
import { isConfiguredSlot, normalizeStr } from "../pure/report-text.js";
import { cloudUser } from "../state/cloud-sync.js";
import { currentMonth, currentYear, db } from "../state/core.js";
import { setStaffConfigUnlocked } from "../state/print-export-storage.js";
import { setStaffReviewTimer, staffReviewTimer } from "../state/render.js";
import { managerPreviewStaffMode, monthSettingsUnlocked, setMonthSettingsUnlocked } from "../state/undo-auth-admin.js";
import { isRealStaffAccount, isStaffCloudAccount } from "../undo-auth-admin/06-staff-code-unlock.js";
import { hasFullManagerPrivilege } from "../undo-auth-admin/06-staff-code-unlock-p2.js";
import { blockIfStaffCloudAccount, isManagerSessionActive } from "../undo-auth-admin/07-act-as-staff.js";
import { setHtml } from "../core/safe-html.js";
import { swallow } from "../core/diag.js";
import { renderStaffSettingsView, renderSummaryPopupContent } from "./07-summary-settings-views.js";

export function unlockMonthSettingsEdit() {
  requireStaffPwForCloud(`Mở khóa chỉnh sửa Cài đặt đầu tháng ${String(currentMonth).padStart(2, "0")}/${currentYear}`, () => {
    setMonthSettingsUnlocked(true);
    renderMonthSettingsContent();
  });
}
export function renderMonthSettingsView() {
  const m = ensureMonth();
  const locked = (isStaffProtected() || isStaffCloudAccount()) && !monthSettingsUnlocked && !hasFullManagerPrivilege();
  const cls = locked ? "staff-locked" : "yellow-input";
  const dis = locked ? "disabled" : "";
  return `
    ${locked ? `
      <div style="margin-bottom:10px; padding:8px 10px; background:#fef3c7; color:#92400e; border:1px solid #fcd34d; border-radius:6px; font-size:13px; font-weight:600; display:flex; justify-content:space-between; align-items:center; gap:8px; flex-wrap:wrap;">
        <span>🔒 Đang khóa để tránh sửa nhầm tồn đầu tháng &amp; ngày lễ làm lệch công nợ cả 31 ngày.</span>
        <button type="button" class="btn-blue btn-sm" data-act-click="unlockMonthSettingsEdit()">🔓 Mở khóa sửa</button>
      </div>
    ` : ""}
    <div style="display:grid; grid-template-columns: repeat(auto-fit, minmax(220px, 1fr)); gap:12px;">
      <div class="pw-field-group" style="margin-bottom:0;">
        <label>Mặc định sáng Thứ 7 có nộp tiền?</label>
        <select class="${cls}" ${dis} data-act-change="updMonthCfg('defaultSatSubmit',this.value)">
          <option value="Có" ${m.defaultSatSubmit==="Có"?"selected":""}>Có nộp</option>
          <option value="Không" ${m.defaultSatSubmit==="Không"?"selected":""}>Không nộp (dồn công nợ sang CN)</option>
        </select>
      </div>
      <div class="pw-field-group" style="margin-bottom:0;">
        <label>Ngày nghỉ lễ trong tháng (cách nhau dấu phẩy):</label>
        <input type="text" class="${cls}" ${dis} value="${escXml(m.holidays.join(', '))}" placeholder="VD: 1, 2, 30" data-act-change="updHolidays(this.value)" />
      </div>
      <div class="pw-field-group" style="margin-bottom:0;">
        <label>Tồn tháng trước ERP:</label>
        <input type="text" inputmode="decimal" data-calc="1" data-raw="${Math.round(Number(m.prevERP)||0)}" draggable="false" class="${cls} calc-input" ${dis} placeholder="0" value="${fmt(m.prevERP)}" data-act-change="updMonthCfgMoney('prevERP',this.value,this)" />
      </div>
      <div class="pw-field-group" style="margin-bottom:0;">
        <label>Tồn tháng trước DV 098:</label>
        <input type="text" inputmode="decimal" data-calc="1" data-raw="${Math.round(Number(m.prevDV)||0)}" draggable="false" class="${cls} calc-input" ${dis} placeholder="0" value="${fmt(m.prevDV)}" data-act-change="updMonthCfgMoney('prevDV',this.value,this)" />
      </div>
    </div>
    <div style="margin-top:10px; display:flex; align-items:center; justify-content:space-between; gap:8px; flex-wrap:wrap;">
      <button type="button" class="btn-amber btn-sm" ${dis} data-act-click="autoPullPrevMonthDebt()" title="Tự động đọc tổng công nợ ngày cuối cùng của tháng trước để điền vào Tồn tháng trước ERP &amp; DV 098">⚡ Tự lấy tồn cuối tháng trước</button>
      <span style="font-size:11.5px; color:var(--muted);">Áp dụng cho cả <strong>Tháng ${String(currentMonth).padStart(2, "0")}/${currentYear}</strong></span>
    </div>
  `;
}
export function renderMonthSettingsContent() {
  const titleEl = document.getElementById("monthSettingsTitle");
  const box = document.getElementById("monthSettingsContent");
  if (!box) return;
  if (titleEl) titleEl.textContent = `⚙️ CÀI ĐẶT ĐẦU THÁNG — ${String(currentMonth).padStart(2, "0")}/${currentYear}`;
  setHtml(box, renderMonthSettingsView());
}
export function openMonthSettingsModal() {
  if (blockIfStaffCloudAccount("Mở Cài đặt đầu tháng")) return;
  flushActiveInputBeforeAction();
  const sumEl = document.getElementById("summaryPopupBackdrop");
  if (sumEl) sumEl.classList.remove("open");
  const staffEl = document.getElementById("staffPopupBackdrop");
  if (staffEl && staffEl.classList.contains("open")) {
    if (!isManagerSessionActive()) setStaffConfigUnlocked(false);
    staffEl.classList.remove("open");
  }
  renderMonthSettingsContent();
  document.getElementById("monthSettingsModal").classList.add("open");
  renderTabs();
}
export function closeMonthSettingsModal() {
  if (!isManagerSessionActive()) setMonthSettingsUnlocked(false);
  document.getElementById("monthSettingsModal").classList.remove("open");
  renderTabs();
}
export function openStaffSettingsPopup() {
  if (blockIfStaffCloudAccount("Xem danh sách nhân sự")) return;
  flushActiveInputBeforeAction();
  const sumEl = document.getElementById("summaryPopupBackdrop");
  if (sumEl) sumEl.classList.remove("open");
  document.getElementById("staffPopupBackdrop").classList.add("open");
  renderStaffPopupContent();
  renderTabs();
}
export function closeStaffSettingsPopup() {
  if (!isManagerSessionActive()) setStaffConfigUnlocked(false);
  document.getElementById("staffPopupBackdrop").classList.remove("open");
  renderTabs();
}
export function renderStaffPopupContent() {
  const titleEl = document.getElementById("staffPopupTitle");
  const box = document.getElementById("staffPopupContent");
  if (!box) return;
  if (titleEl) {
    titleEl.textContent = `👥 NHÂN SỰ — Tháng ${String(currentMonth).padStart(2, "0")}/${currentYear}`;
  }
  setHtml(box, renderStaffSettingsView());
}
export function openSummaryPopup() {
  if (blockIfStaffCloudAccount("Xem Tổng hợp cả tháng (số liệu của mọi nhân viên)")) return;
  flushActiveInputBeforeAction();
  const staffEl = document.getElementById("staffPopupBackdrop");
  if (staffEl && staffEl.classList.contains("open")) {
    if (!isManagerSessionActive()) setStaffConfigUnlocked(false);
    staffEl.classList.remove("open");
  }
  document.getElementById("summaryPopupBackdrop").classList.add("open");
  renderSummaryPopupContent();
  renderTabs();
}
export function closeSummaryPopup() {
  document.getElementById("summaryPopupBackdrop").classList.remove("open");
  renderTabs();
}
// ==================== SANG THÁNG MỚI — HỎI QUẢN LÝ NHÂN SỰ CÓ THAY ĐỔI KHÔNG ====================
export function getPrevMonthWithStaff(mk) {
  const keys = Object.keys(db || {}).filter(k => /^\d{4}-\d{2}$/.test(k) && k < mk && db[k] && Array.isArray(db[k].staff) && db[k].staff.length === 9).sort();
  return keys.length ? keys[keys.length - 1] : null;
}
export function realNowMonthKey() {
  return vnDateParts(getCloudNowMs()).mk;
}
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
export function scheduleMonthStaffReview() {
  clearTimeout(staffReviewTimer);
  const el = document.getElementById("monthStaffReviewModal");
  if (el && el.classList.contains("open") && !needMonthStaffReview()) el.classList.remove("open");
  if (!needMonthStaffReview()) return;
  // chờ Cloud kịp tải nhân sự (nếu QL khác đã xác nhận trên máy khác thì không hỏi nữa)
  setStaffReviewTimer(setTimeout(() => { if (needMonthStaffReview()) openMonthStaffReviewModal(); }, typeof cloudUser !== "undefined" && cloudUser ? 2500 : 600));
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
  setHtml(el, `<div class="modal" style="max-width:560px;">
    <h3 style="margin:0 0 4px; color:#1d4ed8;">🗓️ Sang tháng ${+cm}/${cy} — Nhân sự có thay đổi không?</h3>
    <p style="margin:0 0 10px; font-size:13px; color:#475569;">App đã ${diffCount ? "chép" : "tự chép"} danh sách nhân sự từ <strong>tháng ${+pm}/${py}</strong>. Kiểm tra nhanh rồi chọn bên dưới.${diffCount ? ` <span style="color:#b45309; font-weight:700;">⚠ ${diffCount} người đang khác tháng ${+pm}.</span>` : ""}</p>
    <div style="max-height:46vh; overflow:auto; border:1px solid var(--border); border-radius:8px;">
      <table class="msr-table"><thead><tr><th>#</th><th>Tên</th><th>Mã ERP</th><th>User BCCS2</th></tr></thead><tbody>${rows.join("") || `<tr><td colspan="4" style="text-align:center; color:#94a3b8;">Chưa có nhân sự</td></tr>`}</tbody></table>
    </div>
    <div class="msr-actions">
      <button type="button" class="btn-green" data-act-click="confirmMonthStaffSame()">✅ ${diffCount ? `Dùng lại đúng nhân sự tháng ${+pm}` : `Không đổi — dùng như tháng ${+pm}`}</button>
      <button type="button" class="btn-blue" data-act-click="confirmMonthStaffEdit()">✏️ Có thay đổi — sửa nhân sự</button>
      <button type="button" class="btn-white" style="border:1px solid var(--border);" data-act-click="snoozeMonthStaffReview()">Để sau</button>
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
    if (changed) m.staff = JSON.parse(JSON.stringify(db[pk].staff));
  }
  markMonthStaffReviewed();
  renderTabs && renderTabs(); renderApp();
  showQuickToast(`✅ Đã giữ nguyên nhân sự như tháng trước cho tháng ${+mk.split("-")[1]}`);
}
export function confirmMonthStaffEdit() {
  markMonthStaffReviewed();
  openStaffSettingsPopup();
}
export function snoozeMonthStaffReview() {
  try { sessionStorage.setItem(STAFF_REVIEW_SNOOZE_KEY, getMonthKey()); } catch (e) { swallow(e, "07-summary-settings-views:553"); }
  const el = document.getElementById("monthStaffReviewModal"); if (el) el.classList.remove("open");
  showQuickToast("⏰ Sẽ hỏi lại lần mở app sau — sửa nhân sự: 🛠️ Tính năng → Cài đặt tháng → Nhân sự");
}
