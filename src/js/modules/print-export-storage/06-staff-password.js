import { lockCloudSetupPanel } from "../cloud-sync/15-cloud-modal-ui-p2.js";
import { renderCloudSetupLockState } from "../cloud-sync/15-cloud-modal-ui.js";
import { swallow } from "../core/diag.js";
import { emitSignal } from "../core/signals.js";
import { uiAlert } from "../core/ui-dialogs.js";
import { PW_MIN_LEN } from "../pure/app-keys.js";
import { deriveStretchedHashV2, deriveStretchedHashV3, sha256Hex, timingSafeEqual } from "../pure/password-hash.js";
import { setStaffConfigUnlocked } from "../state/print-export-storage.js";
import { auditLog } from "../undo-auth-admin/04-late-submits-audit-backup.js";
import { resetPwFieldAndEye } from "../undo-auth-admin/06-staff-code-unlock.js";
import { updateManagerSessionUI } from "../undo-auth-admin/07-act-as-staff-p2.js";
import { blockIfStaffCloudAccount } from "../undo-auth-admin/07-act-as-staff.js";
import { checkPwRateLimit, generateSecureSalt, recordPwFail, resetPwFail } from "./05-file-password.js";
import { scheduleHashUpgrade } from "./05-update-auth-buttons.js";
import { getStaffAuthConfig, hashStaffPassword, saveStaffAuthConfig } from "./06-is-staff-protected.js";
import { mustEl } from "../core/dom.js";

/** @param {string} pw @param {string} salt @param {string} storedHash */
export function verifyStaffPasswordHash(pw, salt, storedHash) {
  const target = String(storedHash || "");
  if (!target) return false;
  if (target.startsWith("v3:")) return timingSafeEqual(deriveStretchedHashV3("HNI23_STAFF_SALT", pw, salt), target);
  const okOld = target.startsWith("v2:")
    ? timingSafeEqual(deriveStretchedHashV2("HNI23_STAFF_SALT", pw, salt), target)
    : timingSafeEqual(sha256Hex("HNI23_STAFF_SALT::" + salt + "::" + pw), target);
  if (okOld) scheduleHashUpgrade("staff", pw, salt, target);
  return okOld;
}

export function openStaffUnlockModal() {
  if (blockIfStaffCloudAccount("Mở khóa chỉnh sửa danh sách Nhân sự")) return;
  const cfg = getStaffAuthConfig();
  if (!cfg || !cfg.hash) {
    setStaffConfigUnlocked(true);
    emitSignal("render");
    return;
  }
  resetPwFieldAndEye("staffUnlockInput");
  mustEl("staffUnlockErr").textContent = "";
  mustEl("staffUnlockHint").textContent = cfg.hint ? ("Gợi ý: " + cfg.hint) : "";
  mustEl("staffUnlockModal").classList.add("open");
  setTimeout(() => mustEl("staffUnlockInput").focus(), 50);
}
export function closeStaffUnlockModal() {
  resetPwFieldAndEye("staffUnlockInput");
  mustEl("staffUnlockModal").classList.remove("open");
}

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
export function closeStaffPwModal() {
  resetPwFieldAndEye("staffPwOldInput");
  resetPwFieldAndEye("staffPwNewInput");
  resetPwFieldAndEye("staffPwConfirmInput");
  mustEl("staffPwModal").classList.remove("open");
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
