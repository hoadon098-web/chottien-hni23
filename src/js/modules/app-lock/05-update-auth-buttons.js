// V22.1: tách từ 05-file-password.js để các module không còn vòng phụ thuộc (bỏ cổng core/ports.js).
// Gồm: saveAuthConfig, scheduleHashUpgrade, verifyPasswordHash, verifyAppPassword, updateAuthButtons, openPwModal, removePassword
import { requireStaffPwForCloud } from "../core/cloud-action-pw.js";
import { safeStorageSet } from "../core/cloud-config.js";
import { lsRemove, swallow } from "../core/diag.js";
import { emitSignal } from "../core/signals.js";
import { uiAlert, uiConfirm } from "../core/ui-dialogs.js";
import { AUTH_STORAGE_KEY } from "../pure/app-keys.js";
import { deriveStretchedHashV2, deriveStretchedHashV3, hashPassword, sha256Hex, timingSafeEqual } from "../pure/password-hash.js";
import { idleTimer, setCachedAuthConfig } from "../state/app-lock.js";
import { updateManagerSessionUI } from "../session/07-act-as-staff-p2.js";
import { blockIfStaffCloudAccount } from "../core/manager-guard.js";
import { generateSecureSalt, getAuthConfig, isDailyPwMode, openPwModalVerified, todayDDMM } from "./05-file-password.js";
import { checkPwRateLimit, recordPwFail, resetPwFail } from "../core/pw-rate-limit.js";
import { closePwModal } from "../core/close-modals.js";
import { hashStaffPassword, saveStaffAuthConfig } from "./06-is-staff-protected.js";
import { getStaffAuthConfig } from "../core/staff-protect.js";
import { mustEl } from "../core/dom.js";

/** @param {{ salt: string; hash: string; hint: unknown; idleMinutes: number; dailyMode: boolean } | null} cfg */
export function saveAuthConfig(cfg) {
  setCachedAuthConfig(cfg || null);
  if (!cfg) lsRemove(AUTH_STORAGE_KEY);
  else safeStorageSet(AUTH_STORAGE_KEY, JSON.stringify(cfg));
  emitSignal("localChanged");
}
/**
 * @param {string} kind
 * @param {string} pw
 * @param {string} salt
 * @param {string} oldHash
 */
export function scheduleHashUpgrade(kind, pw, salt, oldHash) {
  setTimeout(() => {
    try {
      if (kind === "app") {
        const c = getAuthConfig();
        if (c && c.hash === oldHash && c.salt === salt) { const ns = generateSecureSalt(); saveAuthConfig({ ...c, salt: ns, hash: hashPassword(pw, ns) }); }
      } else {
        const c = getStaffAuthConfig();
        if (c && c.hash === oldHash && c.salt === salt) { const ns = generateSecureSalt(); saveStaffAuthConfig({ ...c, salt: ns, hash: hashStaffPassword(pw, ns) }); }
      }
    } catch (e) { swallow(e, "05-file-password:81"); }
  }, 80);
}
/** @param {string} pw @param {string} salt @param {string} storedHash */
export function verifyPasswordHash(pw, salt, storedHash) {
  const target = String(storedHash || "");
  if (!target) return false;
  if (target.startsWith("v3:")) return timingSafeEqual(deriveStretchedHashV3("HNI23_SALT", pw, salt), target);
  const okOld = target.startsWith("v2:")
    ? timingSafeEqual(deriveStretchedHashV2("HNI23_SALT", pw, salt), target)
    : timingSafeEqual(sha256Hex("HNI23_SALT::" + salt + "::" + pw), target);
  if (okOld) scheduleHashUpgrade("app", pw, salt, target);
  return okOld;
}
/** @param {string} pw @param {HniPwConfig} cfg */
export function verifyAppPassword(pw, cfg) {
  if (!cfg || !cfg.hash) return false;
  if (isDailyPwMode(cfg)) return timingSafeEqual(String(pw || "").trim(), todayDDMM());
  return verifyPasswordHash(pw, String(cfg.salt), cfg.hash);
}

export function updateAuthButtons() {
  const cfg = getAuthConfig();
  const pwTitle = document.getElementById("lblPwManageTitle");
  const btnLock = document.getElementById("btnLockNow");
  if (cfg && cfg.hash) {
    if (pwTitle) pwTitle.textContent = "Đổi mật khẩu mở file";
    if (btnLock) btnLock.style.display = "inline-flex";
  } else {
    if (pwTitle) pwTitle.textContent = "Đặt mật khẩu mở file";
    if (btnLock) btnLock.style.display = "none";
  }
  updateManagerSessionUI();
}


export function openPwModal() {
  if (blockIfStaffCloudAccount("Quản lý / Đổi mật khẩu mở file (Welcome)")) return;
  requireStaffPwForCloud("Quản lý / Đổi mật khẩu mở file (Welcome)", () => {
    openPwModalVerified();
  });
}

export async function removePassword() {
  const cfg = getAuthConfig();
  if (!cfg || !cfg.hash) return;
  const msgEl = mustEl("pwModalMsg");
  msgEl.style.color = "#b91c1c";
  const waitSec = checkPwRateLimit("app_pw");
  if (waitSec > 0) {
    msgEl.textContent = `⏳ Nhập sai quá nhiều lần — vui lòng đợi ${waitSec} giây rồi thử lại!`;
    return;
  }
  const oldPw = mustEl("pwOldInput").value;
  if (!verifyAppPassword(oldPw, cfg)) {
    const failSt = recordPwFail("app_pw");
    msgEl.textContent = failSt.locked
      ? "🔒 Đã nhập sai 5 lần liên tiếp — tạm khóa trong 30 giây!"
      : `✖ Phải nhập đúng mật khẩu hiện tại mới có thể tắt khóa! (còn ${failSt.failsLeft} lần thử)`;
    return;
  }
  resetPwFail("app_pw");
  if ((await uiConfirm("Tắt mật khẩu bảo vệ? Bất kỳ ai mở file này trên máy tính sẽ xem được dữ liệu ngay."))) {
    saveAuthConfig(null);
    if (idleTimer) clearTimeout(idleTimer);
    updateAuthButtons();
    closePwModal();
    uiAlert("Đã tắt mật khẩu bảo vệ.");
  }
}
