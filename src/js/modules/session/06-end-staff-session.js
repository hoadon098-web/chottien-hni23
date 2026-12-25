// V22.1: tách từ 06-staff-code-unlock.js để các module không còn vòng phụ thuộc (bỏ cổng core/ports.js).
// Gồm: endStaffSession, handleStaffIdentityAltAction
import { signOutFirebaseCloud } from "./05-login-gate-signout-p2.js";
import { ensureMonth } from "../core/02-month-day-calc.js";
import { closeChunkModal } from "../core/chunk-loader.js";
import { swallow } from "../core/diag.js";
import { isManagerActingAsStaff, isPinnedPersonalStaffAccount, isRealStaffAccount, isStaffCloudAccount } from "../core/session-role.js";
import { emitSignal } from "../core/signals.js";
import { getActiveStaffSelfEditIdx } from "../core/staff-self-edit.js";
import { showQuickToast } from "../core/ui-toast.js";
import { flushActiveInputBeforeAction, hideCalcPreviewTip } from "../core/active-input.js";
import { getDayStaffName } from "../pure/day-staff.js";
import { currentTab } from "../state/core.js";
import { managerPreviewStaffMode, staffSelfEditCtx } from "../state/session.js";
import { activeStaffSlipCtx, setStaffSlipOnClose } from "../state/print-export-storage.js";
import { setRedoHistoryStack, setUndoHistoryStack } from "../state/undo.js";
import { pingDeviceStatusNow } from "../admin/03-device-presence.js";
import { openStaffErpUnlockModal } from "./06-get-staff-edit-block-reason.js";
import { closeStaffErpUnlockModal } from "../core/close-modals.js";
import { flushStaffPendingSyncNow, lockStaffSelfEditNow } from "./06-staff-code-unlock.js";
import { exitActAsStaff, toggleManagerStaffPreview } from "./07-act-as-staff-mode.js";

// Kết thúc phiên nhân viên (máy dùng chung): xóa mã NV, xóa lịch sử Hoàn tác, bắt người tiếp theo nhập mã
/** @param {string} reason @param {string} [note] */
export function endStaffSession(reason, note) {
  if (!isStaffCloudAccount()) return;
  if (isManagerActingAsStaff()) { exitActAsStaff(true); showQuickToast("✅ Đã xong phần làm thay — về giao diện Quản lý"); return; }
  setUndoHistoryStack([]);
  setRedoHistoryStack([]);
  if (isPinnedPersonalStaffAccount()) {
    if (reason === "confirmed") {
      emitSignal("renderTabs");
      emitSignal("render");
      emitSignal("cloudStatus");
      showQuickToast(note || "✅ Đã xác nhận chốt tiền — cột của bạn đã tạm khóa sửa.");
    } else if (reason === "manual") {
      signOutFirebaseCloud();
    }
    return;
  }
  // V26.5: phiếu mở sau khi chốt không có nút đóng -> hết phiên (để yên 10 phút) phải tự đóng, không để lại cho người sau
  if (activeStaffSlipCtx) { setStaffSlipOnClose(null); closeChunkModal("export", "closeStaffSlipModal", "staffSlipModal"); }
  flushActiveInputBeforeAction();
  flushStaffPendingSyncNow();
  const m = ensureMonth();
  const dayNum = String(currentTab).startsWith("day-") ? Number(String(currentTab).replace("day-", "")) : 0;
  const idx = getActiveStaffSelfEditIdx();
  const name = idx >= 0 ? (dayNum ? getDayStaffName(m, dayNum, idx) : (m.staff[idx]?.name || "")) : "";
  lockStaffSelfEditNow(true);
  try { hideCalcPreviewTip(); } catch (e) { swallow(e, "06-staff-code-unlock:193"); }
  staffSelfEditCtx.endNote = note || (reason === "idle"
    ? `⏱️ Phiên của ${name || "nhân viên trước"} đã tự kết thúc sau 10 phút không thao tác.`
    : `🚪 ${name || "Nhân viên trước"} đã kết thúc phiên.`);
  try { window.scrollTo(0, 0); } catch (e) { swallow(e, "06-staff-code-unlock:197"); }
  emitSignal("renderTabs");
  emitSignal("render");
  emitSignal("cloudStatus");
  try { pingDeviceStatusNow(); } catch (e) { swallow(e, "06-staff-code-unlock:201"); }
  openStaffErpUnlockModal(true);
}

export function handleStaffIdentityAltAction() {
  if (managerPreviewStaffMode && !isRealStaffAccount()) {
    closeStaffErpUnlockModal(true);
    toggleManagerStaffPreview(false);
    return;
  }
  closeStaffErpUnlockModal(true);
  signOutFirebaseCloud();
}
