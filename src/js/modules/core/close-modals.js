// V24.4: đóng hộp thoại của mọi nhóm — khóa app, đăng xuất, phím Esc đều gọi, nên đặt ở lõi (chỉ gỡ lớp hiển thị và xóa ô nhập).
import { mustEl } from "./dom.js";
import { emitSignal } from "./signals.js";
import { resetPwFieldAndEye } from "./pw-field.js";
import { isStaffCloudAccount } from "./session-role.js";
import { getActiveStaffSelfEditIdx } from "./staff-self-edit.js";
import { staffSelfEditCtx } from "../state/session.js";

export function closeDepositorManagerModal() {
  mustEl("depositorManagerModal").classList.remove("open");
}

export function closeClearDataModal() {
  mustEl("clearDataModal").classList.remove("open");
}

export function closeMgrTodoModal() { const bd = document.getElementById("mgrTodoModal"); if (bd) bd.classList.remove("open"); }

export function closeCalendarNavModal() {
  mustEl("calendarNavModal").classList.remove("open");
}

export function closeDayLogModal() {
  mustEl("dayLogModal").classList.remove("open");
}

export function closeSummaryPopup() {
  mustEl("summaryPopupBackdrop").classList.remove("open");
  emitSignal("renderTabs");
}

export function closePwModal() {
  resetPwFieldAndEye("pwOldInput");
  resetPwFieldAndEye("pwNewInput");
  resetPwFieldAndEye("pwConfirmInput");
  mustEl("pwModal").classList.remove("open");
}

export function closeStaffUnlockModal() {
  resetPwFieldAndEye("staffUnlockInput");
  mustEl("staffUnlockModal").classList.remove("open");
}

export function closeStaffPwModal() {
  resetPwFieldAndEye("staffPwOldInput");
  resetPwFieldAndEye("staffPwNewInput");
  resetPwFieldAndEye("staffPwConfirmInput");
  mustEl("staffPwModal").classList.remove("open");
}

/** @param {boolean} [forceClose] */
export function closeStaffErpUnlockModal(forceClose) {
  if (!forceClose && isStaffCloudAccount() && getActiveStaffSelfEditIdx() < 0) {
    const err = document.getElementById("staffErpModalErr");
    if (err) err.textContent = "⚠️ Vui lòng nhập Mã nhân viên ERP của bạn để tiếp tục!";
    const inp = document.getElementById("staffErpCodeInput");
    if (inp) inp.focus();
    return;
  }
  staffSelfEditCtx.mandatoryOpen = false;
  const inp = document.getElementById("staffErpCodeInput");
  if (inp) resetPwFieldAndEye(inp);
  mustEl("staffErpUnlockModal").classList.remove("open");
}
