// V22.1: tách từ 06-staff-password.js để các module không còn vòng phụ thuộc (bỏ cổng core/ports.js).
// Gồm: lockStaffConfig, submitStaffUnlock, removeStaffPassword
import { updateCloudStatusUI } from "../cloud-sync/15-update-cloud-status-ui.js";
import { uiAlert, uiConfirm } from "../core/ui-dialogs.js";
import { showQuickToast } from "../core/ui-toast.js";
import { renderApp } from "../render-views/02-render-app.js";
import { renderTabs } from "../render-views/02-render-views.js";
import { setStaffConfigUnlocked } from "../state/print-export-storage.js";
import { grantManagerSession, lockManagerSessionNow } from "../undo-auth-admin/07-lock-manager-session-now.js";
import { checkPwRateLimit, recordPwFail, resetPwFail } from "./05-file-password.js";
import { getStaffAuthConfig, saveStaffAuthConfig } from "./06-is-staff-protected.js";
import { closeStaffPwModal, closeStaffUnlockModal, verifyStaffPasswordHash } from "./06-staff-password.js";

export function lockStaffConfig() {
  lockManagerSessionNow(false);
}
export function submitStaffUnlock() {
  const cfg = getStaffAuthConfig();
  if (!cfg || !cfg.hash) {
    setStaffConfigUnlocked(true);
    closeStaffUnlockModal();
    renderTabs();
    renderApp();
    return;
  }
  const waitSec = checkPwRateLimit("staff_pw");
  if (waitSec > 0) {
    document.getElementById("staffUnlockErr").textContent = `⏳ Nhập sai quá nhiều lần — vui lòng đợi ${waitSec} giây!`;
    return;
  }
  const entered = document.getElementById("staffUnlockInput").value;
  if (verifyStaffPasswordHash(entered, cfg.salt, cfg.hash)) {
    resetPwFail("staff_pw");
    closeStaffUnlockModal();
    grantManagerSession();
    showQuickToast("🔓 Đã mở khóa tất cả các phần Quản lý trong 15 phút!");
  } else {
    const f = recordPwFail("staff_pw");
    document.getElementById("staffUnlockErr").textContent = f.locked
      ? "🔒 Nhập sai 5 lần liên tiếp — tạm khóa trong 30 giây!"
      : `✖ Mật khẩu phần nhân sự không đúng (còn ${f.failsLeft} lần thử)!`;
    document.getElementById("staffUnlockInput").select();
  }
}

export async function removeStaffPassword() {
  const cfg = getStaffAuthConfig();
  if (!cfg || !cfg.hash) return;
  const msgEl = document.getElementById("staffPwModalMsg");
  msgEl.style.color = "#b91c1c";
  const waitSec = checkPwRateLimit("staff_pw");
  if (waitSec > 0) {
    msgEl.textContent = `⏳ Nhập sai quá nhiều lần — vui lòng đợi ${waitSec} giây rồi thử lại!`;
    return;
  }
  const oldPw = document.getElementById("staffPwOldInput").value;
  if (!verifyStaffPasswordHash(oldPw, cfg.salt, cfg.hash)) {
    const failSt = recordPwFail("staff_pw");
    msgEl.textContent = failSt.locked
      ? "🔒 Đã nhập sai 5 lần liên tiếp — tạm khóa trong 30 giây!"
      : `✖ Phải nhập đúng mật khẩu nhân sự hiện tại mới tắt được khóa! (còn ${failSt.failsLeft} lần thử)`;
    return;
  }
  resetPwFail("staff_pw");
  if ((await uiConfirm("Tắt mật khẩu phần Nhân sự?"))) {
    saveStaffAuthConfig(null);
    lockManagerSessionNow(true);
    closeStaffPwModal();
    renderTabs();
    renderApp();
    updateCloudStatusUI();
    uiAlert("Đã tắt mật khẩu phần Nhân sự (đồng thời tắt khóa mật khẩu ở Quản lý Cloud).");
  }
}
