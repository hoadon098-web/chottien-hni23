// V22.1: tách từ 07-act-as-staff-p2.js để các module không còn vòng phụ thuộc (bỏ cổng core/ports.js).
// Gồm: grantManagerSession, lockManagerSessionNow, handleManagerSessionBtnClick
import { requireStaffPwForCloud } from "../core/cloud-action-pw.js";
import { lockCloudSetupPanel } from "../cloud-sync/15-cloud-modal-ui-p2.js";
import { renderCloudSetupLockState } from "../cloud-sync/15-cloud-modal-ui.js";
import { isRealStaffAccount } from "../core/session-role.js";
import { emitSignal, onSignal } from "../core/signals.js";
import { showQuickToast } from "../core/ui-toast.js";
import { isStaffProtected } from "../core/staff-protect.js";
import { MANAGER_SESSION_MS } from "../pure/app-keys.js";
import { setStaffConfigUnlocked } from "../state/app-lock.js";
import { managerSessionTick, setManagerSessionTick, setManagerSessionUntil, setMonthSettingsUnlocked } from "../state/session.js";
import { blockIfStaffCloudAccount, isAuthenticatedCloudManager, isManagerSessionActive } from "../core/manager-guard.js";
import { updateManagerSessionUI } from "../core/manager-session-ui.js";
import { renderMonthSettingsContent, renderStaffPopupContent } from "../render-views/07b-staff-month-settings.js";
import { ensureStaffIdentityVerifiedOnView } from "./06-get-staff-edit-block-reason.js";
import { openStaffPwModal } from "../app-lock/08-staff-password-settings.js";

export function grantManagerSession() {
  if (isRealStaffAccount()) return;
  setManagerSessionUntil(Date.now() + MANAGER_SESSION_MS);
  setStaffConfigUnlocked(true);
  setMonthSettingsUnlocked(true);
  updateManagerSessionUI();
  if (managerSessionTick) clearInterval(managerSessionTick);
  setManagerSessionTick(setInterval(() => {
    if (!isManagerSessionActive()) {
      lockManagerSessionNow(true);
      showQuickToast("⏱️ Hết 15 phút phiên Quản lý — hệ thống đã tự khóa lại các phần bảo vệ!");
    } else {
      updateManagerSessionUI();
    }
  }, 10000));
  const msModal = document.getElementById("monthSettingsModal");
  if (msModal && msModal.classList.contains("open")) renderMonthSettingsContent();
  const spb = document.getElementById("staffPopupBackdrop");
  if (spb && spb.classList.contains("open")) renderStaffPopupContent();
  const csm = document.getElementById("cloudSyncModal");
  if (csm && csm.classList.contains("open")) {
    renderCloudSetupLockState();
    emitSignal("cloudStatus");
  }
  emitSignal("renderTabs");
  emitSignal("render");
}
/** @param {boolean} [silent] */
export function lockManagerSessionNow(silent) {
  setManagerSessionUntil(0);
  setStaffConfigUnlocked(false);
  setMonthSettingsUnlocked(false);
  lockCloudSetupPanel();
  if (managerSessionTick) {
    clearInterval(managerSessionTick);
    setManagerSessionTick(null);
  }
  updateManagerSessionUI();
  const msModal = document.getElementById("monthSettingsModal");
  if (msModal && msModal.classList.contains("open")) renderMonthSettingsContent();
  const spb = document.getElementById("staffPopupBackdrop");
  if (spb && spb.classList.contains("open")) renderStaffPopupContent();
  const csm = document.getElementById("cloudSyncModal");
  if (csm && csm.classList.contains("open")) {
    renderCloudSetupLockState();
    emitSignal("cloudStatus");
  }
  if (!silent) {
    emitSignal("renderTabs");
    emitSignal("render");
    showQuickToast("🔒 Đã khóa lại tất cả các phần Quản lý!");
  }
}
export function handleManagerSessionBtnClick() {
  if (blockIfStaffCloudAccount("Mở khóa quyền Quản lý")) return;
  if (isAuthenticatedCloudManager()) {
    showQuickToast("👑 Bạn đang đăng nhập bằng tài khoản Quản lý — toàn bộ quyền Quản lý đã mở sẵn!");
    return;
  }
  if (!isStaffProtected()) {
    return openStaffPwModal();
  }
  if (isManagerSessionActive()) {
    lockManagerSessionNow(false);
    return;
  }
  requireStaffPwForCloud("Mở khóa TẤT CẢ các phần Quản lý trong 15 phút", () => {
    if (!isManagerSessionActive()) grantManagerSession();
    showQuickToast("🔓 Đã mở khóa TẤT CẢ các phần Quản lý trong 15 phút!");
  });
}

// V25.5: đồng bộ Cloud thấy tài khoản này là Nhân viên -> khóa phiên Quản lý, rồi hỏi mã NV nếu app đã vẽ xong.
onSignal("staffAccountSeen", (/** @type {boolean} */ rendered) => {
  lockManagerSessionNow(true);
  if (rendered) ensureStaffIdentityVerifiedOnView();
});
