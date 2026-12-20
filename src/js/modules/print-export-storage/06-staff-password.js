import { PW_MIN_LEN, STAFF_AUTH_STORAGE_KEY } from "../pure/app-keys.js";
import { safeStorageSet } from "../core/01-core-dialogs-state.js";
import { auditLog } from "../undo-auth-admin/04-late-submits-audit-backup.js";
import { blockIfStaffCloudAccount, grantManagerSession, lockManagerSessionNow, updateManagerSessionUI } from "../undo-auth-admin/07-act-as-staff.js";
import { resetPwFieldAndEye } from "../undo-auth-admin/06-staff-code-unlock.js";
import { checkPwRateLimit, generateSecureSalt, recordPwFail, resetPwFail, scheduleHashUpgrade } from "./05-file-password.js";
import { deriveStretchedHashV2, deriveStretchedHashV3, sha256Hex, timingSafeEqual } from "../pure/password-hash.js";
import { lockCloudSetupPanel, renderCloudSetupLockState, updateCloudStatusUI } from "../cloud-sync/15-cloud-modal-ui.js";
import { markLocalUpdatedAndSync } from "./07-folder-sync-portable.js";
import { setStaffConfigUnlocked } from "../state/print-export-storage.js";
import { renderApp, renderTabs } from "../render-views/02-render-views.js";
import { showQuickToast } from "../core/ui-toast.js";
import { uiAlert, uiConfirm } from "../core/ui-dialogs.js";
import { lsGet, lsRemove, swallow } from "../core/diag.js";

// ==================== MẬT KHẨU RIÊNG CHO NHÂN SỰ ====================

export function getStaffAuthConfig() {
  try { return JSON.parse(lsGet(STAFF_AUTH_STORAGE_KEY)) || null; }
  catch { return null; }
}
export function saveStaffAuthConfig(cfg) {
  if (!cfg) lsRemove(STAFF_AUTH_STORAGE_KEY);
  else safeStorageSet(STAFF_AUTH_STORAGE_KEY, JSON.stringify(cfg));
  markLocalUpdatedAndSync();
}
export function isStaffProtected() {
  const cfg = getStaffAuthConfig();
  return !!(cfg && cfg.hash);
}
export function hashStaffPassword(pw, salt) {
  return deriveStretchedHashV3("HNI23_STAFF_SALT", pw, salt);
}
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

export function lockStaffConfig() {
  lockManagerSessionNow(false);
}

export function openStaffUnlockModal() {
  if (blockIfStaffCloudAccount("Mở khóa chỉnh sửa danh sách Nhân sự")) return;
  const cfg = getStaffAuthConfig();
  if (!cfg || !cfg.hash) {
    setStaffConfigUnlocked(true);
    renderApp();
    return;
  }
  if (typeof resetPwFieldAndEye === "function") resetPwFieldAndEye("staffUnlockInput");
  else { const stInp = document.getElementById("staffUnlockInput"); if (stInp) { stInp.value = ""; stInp.type = "password"; } }
  document.getElementById("staffUnlockErr").textContent = "";
  document.getElementById("staffUnlockHint").textContent = cfg.hint ? ("Gợi ý: " + cfg.hint) : "";
  document.getElementById("staffUnlockModal").classList.add("open");
  setTimeout(() => document.getElementById("staffUnlockInput").focus(), 50);
}
export function closeStaffUnlockModal() {
  if (typeof resetPwFieldAndEye === "function") resetPwFieldAndEye("staffUnlockInput");
  document.getElementById("staffUnlockModal").classList.remove("open");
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

export function openStaffPwModal() {
  if (blockIfStaffCloudAccount("Đặt / Đổi mật khẩu Nhân sự")) return;
  const cfg = getStaffAuthConfig();
  const hasPw = !!(cfg && cfg.hash);
  document.getElementById("staffPwModalTitle").textContent = hasPw ? "🔑 Đổi mật khẩu Nhân sự" : "🔒 Đặt mật khẩu Nhân sự";
  document.getElementById("staffPwModalDesc").textContent = hasPw
    ? "Nhập mật khẩu nhân sự hiện tại để đổi mật khẩu mới (tự động cập nhật đồng bộ cho Nhân sự, Xóa tháng, Khôi phục JSON & Quản lý Cloud Real-time)."
    : "Đặt mật khẩu nhân sự để tự động bảo vệ cùng lúc: chỉnh sửa Nhân sự, Xóa dữ liệu tháng, Khôi phục JSON và các nút thao tác Quản lý Cloud Real-time.";
  document.getElementById("staffPwOldGroup").style.display = hasPw ? "block" : "none";
  document.getElementById("btnRemoveStaffPw").style.display = hasPw ? "inline-block" : "none";
  if (typeof resetPwFieldAndEye === "function") {
    resetPwFieldAndEye("staffPwOldInput");
    resetPwFieldAndEye("staffPwNewInput");
    resetPwFieldAndEye("staffPwConfirmInput");
  } else {
    document.getElementById("staffPwOldInput").value = "";
    document.getElementById("staffPwNewInput").value = "";
    document.getElementById("staffPwConfirmInput").value = "";
  }
  document.getElementById("staffPwHintInput").value = hasPw ? (cfg.hint || "") : "";
  document.getElementById("staffPwModalMsg").textContent = "";
  document.getElementById("staffPwModal").classList.add("open");
  setTimeout(() => (hasPw ? document.getElementById("staffPwOldInput") : document.getElementById("staffPwNewInput")).focus(), 50);
}
export function closeStaffPwModal() {
  if (typeof resetPwFieldAndEye === "function") {
    resetPwFieldAndEye("staffPwOldInput");
    resetPwFieldAndEye("staffPwNewInput");
    resetPwFieldAndEye("staffPwConfirmInput");
  }
  document.getElementById("staffPwModal").classList.remove("open");
}
export function saveStaffPassword() {
  const cfg = getStaffAuthConfig();
  const hasPw = !!(cfg && cfg.hash);
  const msgEl = document.getElementById("staffPwModalMsg");
  msgEl.style.color = "#b91c1c";

  if (hasPw) {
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
        : `✖ Mật khẩu nhân sự hiện tại không đúng! (còn ${failSt.failsLeft} lần thử)`;
      return;
    }
    resetPwFail("staff_pw");
  }

  const newPw = document.getElementById("staffPwNewInput").value;
  const confirmPw = document.getElementById("staffPwConfirmInput").value;
  const hint = document.getElementById("staffPwHintInput").value.trim();

  if (!newPw && hasPw) {
    cfg.hint = hint;
    saveStaffAuthConfig(cfg);
    updateCloudStatusUI();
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
    updateCloudStatusUI();
  }
  renderTabs();
  renderApp();
  uiAlert(hasPw ? "Đổi mật khẩu Nhân sự thành công!" : "Đã đặt mật khẩu khóa phần Nhân sự!");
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
