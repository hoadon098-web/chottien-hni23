// V25.5: tách từ cloud-sync/15-update-cloud-status-ui.js.
// Gồm: lockCloudSetupPanelNow, submitCloudActionPw
import { showQuickToast } from "../core/ui-toast.js";
import { checkPwRateLimit, recordPwFail, resetPwFail } from "../core/pw-rate-limit.js";
import { getStaffAuthConfig } from "../core/staff-protect.js";
import { verifyStaffPasswordHash } from "../app-lock/06-staff-password.js";
import { hideCloudSetupByUser } from "../cloud-sync/05c-session-doors.js";
import { pendingCloudPwAllowSession, pendingCloudPwCallback } from "../state/core.js";
import { isAuthenticatedCloudManager, isManagerSessionActive } from "../core/manager-guard.js";
import { grantManagerSession, lockManagerSessionNow } from "./07-lock-manager-session-now.js";
import { closeCloudActionPwModal } from "../core/cloud-action-pw.js";
import { renderCloudSetupLockState, wipeCloudSetupInputsDOM } from "../cloud-sync/15-cloud-modal-ui.js";
import { mustEl } from "../core/dom.js";
import { updateCloudStatusUI } from "../cloud-sync/15-update-cloud-status-ui.js";

export function lockCloudSetupPanelNow() {
  hideCloudSetupByUser();
  wipeCloudSetupInputsDOM();
  if (!isAuthenticatedCloudManager() && isManagerSessionActive()) {
    lockManagerSessionNow(true);
  }
  renderCloudSetupLockState();
  updateCloudStatusUI();
  showQuickToast("🔒 Đã ẩn thông tin cấu hình dự án Firebase!");
}

export function submitCloudActionPw() {
  const staffCfg = getStaffAuthConfig();
  if (!staffCfg || !staffCfg.hash) {
    const cb = pendingCloudPwCallback;
    closeCloudActionPwModal();
    if (typeof cb === "function") cb();
    return;
  }
  const waitSec = checkPwRateLimit("staff_pw");
  if (waitSec > 0) {
    mustEl("cloudActionPwErr").textContent = `⏳ Nhập sai quá nhiều lần — vui lòng đợi ${waitSec} giây!`;
    return;
  }
  const inp = document.getElementById("cloudActionPwInput");
  const entered = inp ? inp.value : "";
  if (!verifyStaffPasswordHash(entered, staffCfg.salt, staffCfg.hash)) {
    const f = recordPwFail("staff_pw");
    mustEl("cloudActionPwErr").textContent = f.locked
      ? "🔒 Nhập sai 5 lần liên tiếp — tạm khóa trong 30 giây!"
      : `✖ Mật khẩu Quản lý / Nhân sự không đúng (còn ${f.failsLeft} lần thử)!`;
    if (inp) inp.select();
    return;
  }
  resetPwFail("staff_pw");
  const keepSession = pendingCloudPwAllowSession && !!(document.getElementById("chkRememberManagerSession")?.checked);
  if (keepSession) {
    grantManagerSession();
  }
  const cb = pendingCloudPwCallback;
  closeCloudActionPwModal();
  if (typeof cb === "function") cb();
}
