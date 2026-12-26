// V22.1: tách từ 05-file-password.js để các module không còn vòng phụ thuộc (bỏ cổng core/ports.js).
// Gồm: lockAppNowAnimated, lockAppNow, submitUnlock, resetIdleTimer, installIdleTimerListeners
import { closeCloudActionPwModal } from "../core/cloud-action-pw.js";
import { closeFeatureMenu } from "../core/ui-toast.js";
import { idleTimer, isUnlockingAnim, lastIdleResetTs, setIdleTimer, setIsUnlockingAnim, setLastIdleResetTs } from "../state/app-lock.js";
import { lockStaffSelfEditNow } from "../session/06-staff-code-unlock.js";
import { resetPwFieldAndEye } from "../core/pw-field.js";
import { lockManagerSessionNow } from "../session/07-lock-manager-session-now.js";
import { getAuthConfig } from "./05-file-password.js";
import { checkPwRateLimit, recordPwFail, resetPwFail } from "../core/pw-rate-limit.js";
import { verifyAppPassword } from "./05-update-auth-buttons.js";
import { mustEl } from "../core/dom.js";

// ổ khóa động — đóng lại rồi mới khóa màn hình
export function lockAppNowAnimated() {
  const b = document.getElementById("btnLockNow");
  const reduce = window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  if (!b || reduce) { lockAppNow(); return; }
  b.classList.add("lk-closing");
  setTimeout(() => { b.classList.remove("lk-closing"); lockAppNow(); }, 380);
}

export function lockAppNow() {
  const cfg = getAuthConfig();
  if (!cfg || !cfg.hash) return;
  setIsUnlockingAnim(false);
  lockManagerSessionNow(true);
  lockStaffSelfEditNow(true);
  closeFeatureMenu();
  closeCloudActionPwModal();
  const mcm = document.getElementById("monthSettingsModal");
  if (mcm) mcm.classList.remove("open");
  const spb = document.getElementById("staffPopupBackdrop");
  if (spb) spb.classList.remove("open");
  const sumb = document.getElementById("summaryPopupBackdrop");
  if (sumb) sumb.classList.remove("open");
  const screen = document.getElementById("lockScreen");
  const iconEl = document.getElementById("lockIcon");
  const titleEl = document.getElementById("lockTitle");
  const btnEl = document.getElementById("unlockBtn");
  if (screen) screen.classList.remove("unlocking");
  if (iconEl) iconEl.textContent = "🔒";
  if (titleEl) titleEl.textContent = "Welcome";
  if (btnEl) btnEl.textContent = "Mở khóa";
  document.body.classList.remove("app-just-unlocked");
  document.body.classList.add("app-locked");
  resetPwFieldAndEye("unlockPwInput");
  mustEl("unlockErr").textContent = "";
  mustEl("unlockHint").textContent = cfg.hint ? ("Gợi ý: " + cfg.hint) : "";
  setTimeout(() => mustEl("unlockPwInput").focus(), 60);
}

export function submitUnlock() {
  if (isUnlockingAnim) return;
  const cfg = getAuthConfig();
  if (!cfg || !cfg.hash) {
    document.body.classList.remove("app-locked");
    return;
  }
  const waitSec = checkPwRateLimit("app_unlock");
  if (waitSec > 0) {
    mustEl("unlockErr").textContent = `⏳ Nhập sai quá nhiều lần — vui lòng đợi ${waitSec} giây rồi thử lại!`;
    return;
  }
  const entered = mustEl("unlockPwInput").value;
  if (verifyAppPassword(entered, cfg)) {
    resetPwFail("app_unlock");
    setIsUnlockingAnim(true);
    const screen = document.getElementById("lockScreen");
    const iconEl = document.getElementById("lockIcon");
    const btnEl = document.getElementById("unlockBtn");
    mustEl("unlockErr").textContent = "";
    if (iconEl) iconEl.textContent = "🔓";
    if (btnEl) btnEl.textContent = "✓ Mở khóa thành công!";
    if (screen) screen.classList.add("unlocking");

    setTimeout(() => {
      document.body.classList.remove("app-locked");
      document.body.classList.add("app-just-unlocked");
      if (screen) screen.classList.remove("unlocking");
      if (iconEl) iconEl.textContent = "🔒";
      if (btnEl) btnEl.textContent = "Mở khóa";
      resetPwFieldAndEye("unlockPwInput");
      setIsUnlockingAnim(false);
      resetIdleTimer();
      setTimeout(() => document.body.classList.remove("app-just-unlocked"), 600);
    }, 460);
  } else {
    const card = document.getElementById("lockCard");
    if (card) {
      card.classList.remove("shake");
      void card.offsetWidth;
      card.classList.add("shake");
    }
    const failSt = recordPwFail("app_unlock");
    mustEl("unlockErr").textContent = failSt.locked
      ? "🔒 Đã nhập sai 5 lần liên tiếp — tạm khóa mở file trong 30 giây!"
      : `✖ Mật khẩu không đúng (còn ${failSt.failsLeft} lần thử). Vui lòng thử lại!`;
    mustEl("unlockPwInput").select();
  }
}

// V27.3: máy ngủ / điện thoại tắt màn hình thì hẹn giờ ngừng chạy. Quay lại mà đã quá giờ rảnh thì khóa ngay, không đếm lại từ đầu.
function lockIfIdleTooLong() {
  const cfg = getAuthConfig();
  if (!cfg || !cfg.hash || !cfg.idleMinutes || !lastIdleResetTs || isUnlockingAnim || document.body.classList.contains("app-locked")) return false;
  if (Date.now() - lastIdleResetTs <= cfg.idleMinutes * 60000) return false;
  lockAppNow();
  return true;
}

/** @param {Event} [ev] */
export function resetIdleTimer(ev) {
  const now = Date.now();
  if (ev && lockIfIdleTooLong()) return;
  if (ev && ev.type === "mousemove" && (now - lastIdleResetTs) < 5000) return;
  setLastIdleResetTs(now);
  const cfg = getAuthConfig();
  if (!cfg || !cfg.hash || !cfg.idleMinutes || document.body.classList.contains("app-locked")) {
    if (idleTimer) { clearTimeout(idleTimer); setIdleTimer(null); }
    return;
  }
  if (idleTimer) clearTimeout(idleTimer);
  setIdleTimer(setTimeout(() => {
    lockAppNow();
  }, cfg.idleMinutes * 60 * 1000));
}

// Gắn bộ nghe hoạt động để đếm giờ rảnh (gọi từ modules/boot/boot.js).
export function installIdleTimerListeners() {
  ["click", "keydown", "mousemove", "touchstart"].forEach(evt => {
    window.addEventListener(evt, resetIdleTimer, { passive: true });
  });
  document.addEventListener("visibilitychange", () => { if (!document.hidden) lockIfIdleTooLong(); });
}
