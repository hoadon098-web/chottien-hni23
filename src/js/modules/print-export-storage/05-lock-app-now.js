// V22.1: tách từ 05-file-password.js để các module không còn vòng phụ thuộc (bỏ cổng core/ports.js).
// Gồm: lockAppNowAnimated, lockAppNow, submitUnlock, resetIdleTimer, savePasswordSettings, installIdleTimerListeners
import { closeCloudActionPwModal } from "../cloud-sync/04-cloud-profile-file.js";
import { uiAlert } from "../core/ui-dialogs.js";
import { closeFeatureMenu } from "../core/ui-toast.js";
import { PW_MIN_LEN } from "../pure/app-keys.js";
import { hashPassword } from "../pure/password-hash.js";
import { idleTimer, isUnlockingAnim, lastIdleResetTs, setIdleTimer, setIsUnlockingAnim, setLastIdleResetTs } from "../state/print-export-storage.js";
import { lockStaffSelfEditNow, resetPwFieldAndEye } from "../undo-auth-admin/06-staff-code-unlock.js";
import { lockManagerSessionNow } from "../undo-auth-admin/07-lock-manager-session-now.js";
import { checkPwRateLimit, closePwModal, generateSecureSalt, getAuthConfig, isDailyPwMode, recordPwFail, resetPwFail } from "./05-file-password.js";
import { saveAuthConfig, updateAuthButtons, verifyAppPassword } from "./05-update-auth-buttons.js";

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
  if (typeof resetPwFieldAndEye === "function") resetPwFieldAndEye("unlockPwInput");
  else document.getElementById("unlockPwInput").value = "";
  document.getElementById("unlockErr").textContent = "";
  document.getElementById("unlockHint").textContent = cfg.hint ? ("Gợi ý: " + cfg.hint) : "";
  setTimeout(() => document.getElementById("unlockPwInput").focus(), 60);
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
    document.getElementById("unlockErr").textContent = `⏳ Nhập sai quá nhiều lần — vui lòng đợi ${waitSec} giây rồi thử lại!`;
    return;
  }
  const entered = document.getElementById("unlockPwInput").value;
  if (verifyAppPassword(entered, cfg)) {
    resetPwFail("app_unlock");
    setIsUnlockingAnim(true);
    const screen = document.getElementById("lockScreen");
    const iconEl = document.getElementById("lockIcon");
    const btnEl = document.getElementById("unlockBtn");
    document.getElementById("unlockErr").textContent = "";
    if (iconEl) iconEl.textContent = "🔓";
    if (btnEl) btnEl.textContent = "✓ Mở khóa thành công!";
    if (screen) screen.classList.add("unlocking");

    setTimeout(() => {
      document.body.classList.remove("app-locked");
      document.body.classList.add("app-just-unlocked");
      if (screen) screen.classList.remove("unlocking");
      if (iconEl) iconEl.textContent = "🔒";
      if (btnEl) btnEl.textContent = "Mở khóa";
      if (typeof resetPwFieldAndEye === "function") resetPwFieldAndEye("unlockPwInput");
      else document.getElementById("unlockPwInput").value = "";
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
    document.getElementById("unlockErr").textContent = failSt.locked
      ? "🔒 Đã nhập sai 5 lần liên tiếp — tạm khóa mở file trong 30 giây!"
      : `✖ Mật khẩu không đúng (còn ${failSt.failsLeft} lần thử). Vui lòng thử lại!`;
    document.getElementById("unlockPwInput").select();
  }
}

/** @param {Event} [ev] */
export function resetIdleTimer(ev) {
  const now = Date.now();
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

export function savePasswordSettings() {
  const cfg = getAuthConfig();
  const hasPw = !!(cfg && cfg.hash);
  const msgEl = document.getElementById("pwModalMsg");
  msgEl.style.color = "#b91c1c";

  if (hasPw) {
    const waitSec = checkPwRateLimit("app_pw");
    if (waitSec > 0) {
      msgEl.textContent = `⏳ Nhập sai quá nhiều lần — vui lòng đợi ${waitSec} giây rồi thử lại!`;
      return;
    }
    const oldPw = document.getElementById("pwOldInput").value;
    if (!verifyAppPassword(oldPw, cfg)) {
      const failSt = recordPwFail("app_pw");
      msgEl.textContent = failSt.locked
        ? "🔒 Đã nhập sai 5 lần liên tiếp — tạm khóa trong 30 giây!"
        : ((isDailyPwMode(cfg) ? "✖ Mật khẩu hiện tại không đúng! (đang dùng mật khẩu theo ngày: DDMM hôm nay)" : "✖ Mật khẩu hiện tại không đúng!") + ` (còn ${failSt.failsLeft} lần thử)`);
      return;
    }
    resetPwFail("app_pw");
  }

  const newPw = document.getElementById("pwNewInput").value;
  const confirmPw = document.getElementById("pwConfirmInput").value;
  const hint = document.getElementById("pwHintInput").value.trim();
  const idleMinutes = parseInt(document.getElementById("pwIdleSelect").value, 10) || 0;
  const dailyEl = document.getElementById("pwDailyChk");
  const dailyMode = dailyEl ? !!dailyEl.checked : true;

  if (dailyMode && !newPw && !confirmPw) {
    // bật mật khẩu theo ngày — không cần nhập mật khẩu mới. Giữ hash cũ (máy bản cũ vẫn dùng mật khẩu cố định).
    const base = hasPw ? Object.assign({}, cfg) : (() => { const sl = generateSecureSalt(); return { salt: sl, hash: hashPassword(generateSecureSalt(), sl) }; })();
    base.hint = hint;
    base.idleMinutes = idleMinutes;
    base.dailyMode = true;
    saveAuthConfig(base);
    updateAuthButtons();
    resetIdleTimer();
    uiAlert("Đã bật mật khẩu mở file tự đổi theo ngày.\nMật khẩu = ngày + tháng hôm nay (giờ Việt Nam), VD 30/11 → 3011, 01/12 → 0112.");
    closePwModal();
    return;
  }

  if (!newPw && hasPw) {
    // Cho phép chỉ cập nhật gợi ý / thời gian tự khóa nếu để trống mật khẩu mới
    if (!dailyMode && isDailyPwMode(cfg)) {
      msgEl.textContent = "✖ Tắt chế độ theo ngày thì phải nhập mật khẩu cố định mới!";
      return;
    }
    cfg.hint = hint;
    cfg.idleMinutes = idleMinutes;
    saveAuthConfig(cfg);
    updateAuthButtons();
    resetIdleTimer();
    uiAlert("Đã cập nhật cài đặt bảo mật (giữ nguyên mật khẩu hiện tại).");
    closePwModal();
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

  const salt = generateSecureSalt();
  saveAuthConfig({
    salt,
    hash: hashPassword(newPw, salt),
    hint,
    idleMinutes,
    dailyMode
  });
  updateAuthButtons();
  resetIdleTimer();
  if (dailyMode) uiAlert("Đã lưu. Đang bật mật khẩu theo ngày (DDMM) nên mật khẩu cố định vừa nhập chỉ dùng khi tắt chế độ này.");
  else uiAlert(hasPw ? "Đổi mật khẩu thành công!" : "Đã đặt mật khẩu bảo vệ file thành công! Từ lần mở sau sẽ yêu cầu nhập mật khẩu.");
  closePwModal();
}

// Gắn bộ nghe hoạt động để đếm giờ rảnh (gọi từ modules/boot/boot.js).
export function installIdleTimerListeners() {
  ["click", "keydown", "mousemove", "touchstart"].forEach(evt => {
    window.addEventListener(evt, resetIdleTimer, { passive: true });
  });
}
