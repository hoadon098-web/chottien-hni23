// V22.1: tách từ 03-confirm-receipt-fab-p2.js để các module không còn vòng phụ thuộc (bỏ cổng core/ports.js).
// Gồm: commitMgrReceiptFromModal
import { getMonthKey } from "../core/01-core-dialogs-state.js";
import { isDayLocked } from "../core/02-month-day-calc.js";
import { showQuickToast } from "../core/ui-toast.js";
import { parseStrictIntIndex } from "../pure/day-staff.js";
import { finishDayDeviceCheck } from "../admin/03-device-presence.js";
import { blockIfStaffCloudAccount } from "../core/manager-guard.js";
import { getMgrReceiptStatus, isStaffDiffApproved } from "../core/staff-day-status.js";
import { getReceiptOpenIssues } from "../approvals/09-receipt-issues.js";
import { commitManagerReceiptSilent } from "../approvals/08-manager-shortcuts-approvals.js";
import { renderApp } from "./02-render-app.js";
import { renderTabs } from "./02-render-views.js";
import { closeMgrReceiptModal, renderMgrReceiptModal } from "./03-confirm-receipt-fab-p2.js";

/** @param {number} dayNum */
export async function commitMgrReceiptFromModal(dayNum) {
  const dayN = parseStrictIntIndex(dayNum);
  if (!Number.isInteger(dayN) || dayN < 1 || dayN > 31) return;
  if (blockIfStaffCloudAccount("Xác nhận Quản lý đã nhận tiền")) return;
  const targetMk = getMonthKey();
  const btn = document.getElementById("btnRcCommit");
  if (btn && btn.disabled) return;
  const st = getMgrReceiptStatus(dayN);
  const notCfCnt = st.list.length - st.okCount;
  const diffPendCnt = st.list.filter(x => x.diff !== 0 && (x.chot !== 0 || x.nop !== 0) && !isStaffDiffApproved(x)).length;
  const warnParts = [];
  if (notCfCnt > 0) warnParts.push(`${notCfCnt} NV chưa XN`);
  if (diffPendCnt > 0) warnParts.push(`${diffPendCnt} lệch chưa duyệt`);
  const issues = getReceiptOpenIssues(dayN);
  if (issues.length) warnParts.push(`${issues.length} việc còn sót`);
  // bấm 2 lần khi còn NV chưa xác nhận hoặc lệch chưa duyệt (thay cho hộp confirm của trình duyệt)
  if (warnParts.length && btn && btn.dataset.armed !== "1") {
    btn.dataset.armed = "1";
    btn.textContent = `⚠️ Bấm lần nữa để nhận (${warnParts.join(", ")})`;
    btn.style.background = "#b45309";
    setTimeout(() => {
      if (btn.isConnected) {
        btn.dataset.armed = "";
        btn.style.background = "";
        btn.textContent = "📥 Vẫn nhận tiền & khóa sổ";
      }
    }, 6000);
    return;
  }
  if (btn) btn.disabled = true;
  try {
    const devOk = await finishDayDeviceCheck(dayN);
    if (!devOk) {
      if (btn && btn.isConnected) {
        btn.dataset.armed = "";
        btn.style.background = "";
      }
      return;
    }
    if (blockIfStaffCloudAccount("Xác nhận Quản lý đã nhận tiền")) return;
    if (getMonthKey() !== targetMk) { closeMgrReceiptModal(); return; }
    if (isDayLocked(dayN)) { showQuickToast("Ngày đã khóa sổ."); renderMgrReceiptModal(); return; }
    const time = commitManagerReceiptSilent(dayN, "manual", issues.length);
    if (!time) { showQuickToast("Ngày đã khóa sổ."); renderMgrReceiptModal(); return; }
    closeMgrReceiptModal();
    renderTabs();
    renderApp();
    showQuickToast(`📥 Đã nhận tiền lúc ${time} • Ngày ${dayN} ${isDayLocked(dayN) ? "đã khóa sổ" : "sẽ khóa sổ khi gửi xong số lên Cloud"}`);
  } finally {
    if (btn && btn.isConnected) btn.disabled = false;
  }
}
