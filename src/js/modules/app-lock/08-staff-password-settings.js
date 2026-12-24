// @chunk admin
// Hộp thoại đặt / đổi mật khẩu Nhân sự. V25.4: tách khỏi khối chính (app-core.js), chỉ tải khi cần.
// Phần kiểm tra mật khẩu Nhân sự vẫn ở khối chính (06-staff-password.js).
import { PW_MIN_LEN } from "../pure/app-keys.js";
import { auditLog } from "../core/audit-log.js";
import { blockIfStaffCloudAccount } from "../core/manager-guard.js";
import { checkPwRateLimit, recordPwFail, resetPwFail } from "../core/pw-rate-limit.js";
import { closeStaffPwModal } from "../core/close-modals.js";
import { emitSignal } from "../core/signals.js";
import { generateSecureSalt } from "./05-file-password.js";
import { getStaffAuthConfig } from "../core/staff-protect.js";
import { hashStaffPassword, saveStaffAuthConfig } from "./06-is-staff-protected.js";
import { lockCloudSetupPanel } from "../cloud-sync/15-cloud-modal-ui-p2.js";
import { mustEl } from "../core/dom.js";
import { renderCloudSetupLockState } from "../cloud-sync/15-cloud-modal-ui.js";
import { resetPwFieldAndEye } from "../core/pw-field.js";
import { setStaffConfigUnlocked } from "../state/app-lock.js";
import { swallow } from "../core/diag.js";
import { uiAlert } from "../core/ui-dialogs.js";
import { updateManagerSessionUI } from "../session/07-act-as-staff-p2.js";
import { verifyStaffPasswordHash } from "./06-staff-password.js";

export function openStaffPwModal() {
  if (blockIfStaffCloudAccount("Đặt / Đổi mật khẩu Nhân sự")) return;
  const cfg = getStaffAuthConfig();
  const hasPw = !!(cfg && cfg.hash);
  mustEl("staffPwModalTitle").textContent = hasPw ? "🔑 Đổi mật khẩu Nhân sự" : "🔒 Đặt mật khẩu Nhân sự";
  mustEl("staffPwModalDesc").textContent = hasPw
    ? "Nhập mật khẩu nhân sự hiện tại để đổi mật khẩu mới (tự động cập nhật đồng bộ cho Nhân sự, Xóa tháng, Khôi phục JSON & Quản lý Cloud Real-time)."
    : "Đặt mật khẩu nhân sự để tự động bảo vệ cùng lúc: chỉnh sửa Nhân sự, Xóa dữ liệu tháng, Khôi phục JSON và các nút thao tác Quản lý Cloud Real-time.";
  mustEl("staffPwOldGroup").style.display = hasPw ? "block" : "none";
  mustEl("btnRemoveStaffPw").style.display = hasPw ? "inline-block" : "none";
  resetPwFieldAndEye("staffPwOldInput");
  resetPwFieldAndEye("staffPwNewInput");
  resetPwFieldAndEye("staffPwConfirmInput");
  mustEl("staffPwHintInput").value = hasPw ? (cfg.hint || "") : "";
  mustEl("staffPwModalMsg").textContent = "";
  mustEl("staffPwModal").classList.add("open");
  setTimeout(() => mustEl(hasPw ? "staffPwOldInput" : "staffPwNewInput").focus(), 50);
}

export function saveStaffPassword() {
  const cfg = getStaffAuthConfig();
  const hasPw = !!(cfg && cfg.hash);
  const msgEl = mustEl("staffPwModalMsg");
  msgEl.style.color = "#b91c1c";

  if (hasPw) {
    const waitSec = checkPwRateLimit("staff_pw");
    if (waitSec > 0) {
      msgEl.textContent = `⏳ Nhập sai quá nhiều lần — vui lòng đợi ${waitSec} giây rồi thử lại!`;
      return;
    }
    const oldPw = mustEl("staffPwOldInput").value;
    if (!verifyStaffPasswordHash(oldPw, cfg.salt, cfg.hash)) {
      const failSt = recordPwFail("staff_pw");
      msgEl.textContent = failSt.locked
        ? "🔒 Đã nhập sai 5 lần liên tiếp — tạm khóa trong 30 giây!"
        : `✖ Mật khẩu nhân sự hiện tại không đúng! (còn ${failSt.failsLeft} lần thử)`;
      return;
    }
    resetPwFail("staff_pw");
  }

  const newPw = mustEl("staffPwNewInput").value;
  const confirmPw = mustEl("staffPwConfirmInput").value;
  const hint = mustEl("staffPwHintInput").value.trim();

  if (!newPw && hasPw) {
    cfg.hint = hint;
    saveStaffAuthConfig(cfg);
    emitSignal("cloudStatus");
    uiAlert("Đã cập nhật gợi ý mật khẩu nhân sự.");
    closeStaffPwModal();
    return;
  }
  if (newPw.length < PW_MIN_LEN) {
    msgEl.textContent = `✖ Mật khẩu mới phải có ít nhất ${PW_MIN_LEN} ký tự!`;
    return;
  }
  if (newPw !== confirmPw) {
    msgEl.textContent = "✖ Mật khẩu nhập lại không khớp!";
    return;
  }

  try { auditLog("Đổi Mật khẩu Nhân sự", ""); } catch (e) { swallow(e, "06-staff-password:172"); }
  const salt = generateSecureSalt();
  saveStaffAuthConfig({
    salt,
    hash: hashStaffPassword(newPw, salt),
    hint
  });
  setStaffConfigUnlocked(false);
  lockCloudSetupPanel();
  updateManagerSessionUI();
  closeStaffPwModal();
  const csmPw = document.getElementById("cloudSyncModal");
  if (csmPw && csmPw.classList.contains("open")) {
    renderCloudSetupLockState();
    emitSignal("cloudStatus");
  }
  emitSignal("renderTabs");
  emitSignal("render");
  uiAlert(hasPw ? "Đổi mật khẩu Nhân sự thành công!" : "Đã đặt mật khẩu khóa phần Nhân sự!");
}
