import { AUTH_STORAGE_KEY, PW_MIN_LEN, PW_RATE_LIMIT_KEY } from "../pure/app-keys.js";
import { safeStorageSet } from "../core/01-core-dialogs-state.js";
import { blockIfStaffCloudAccount, lockManagerSessionNow, updateManagerSessionUI } from "../undo-auth-admin/07-act-as-staff.js";
import { lockStaffSelfEditNow, resetPwFieldAndEye } from "../undo-auth-admin/06-staff-code-unlock.js";
import { cachedAuthConfig, idleTimer, isUnlockingAnim, lastIdleResetTs, pwRateLimitBuckets, setCachedAuthConfig, setIdleTimer, setIsUnlockingAnim, setLastIdleResetTs } from "../state/print-export-storage.js";
import { closeCloudActionPwModal, requireStaffPwForCloud } from "../cloud-sync/15-cloud-modal-ui.js";
import { closeFeatureMenu } from "../core/ui-toast.js";
import { deriveStretchedHashV2, deriveStretchedHashV3, hashPassword, sha256Hex, timingSafeEqual } from "../pure/password-hash.js";
import { getStaffAuthConfig, hashStaffPassword, saveStaffAuthConfig } from "./06-staff-password.js";
import { markLocalUpdatedAndSync } from "./07-folder-sync-portable.js";
import { uiAlert, uiConfirm } from "../core/ui-dialogs.js";
import { lsGet, lsRemove, lsSetStrict, swallow } from "../core/diag.js";

// ==================== BẢO MẬT MẬT KHẨU MỞ FILE (100% OFFLINE) ====================

export function invalidateAuthConfigCache() { setCachedAuthConfig(undefined); }
export function getAuthConfig() {
  if (cachedAuthConfig !== undefined) return cachedAuthConfig;
  try { setCachedAuthConfig(JSON.parse(lsGet(AUTH_STORAGE_KEY)) || null); }
  catch { setCachedAuthConfig(null); }
  return cachedAuthConfig;
}
// Tạo muối mã hóa ngẫu nhiên chuẩn mật mã học (CSPRNG 128-bit)
export function generateSecureSalt() {
  try {
    if (window.crypto && typeof window.crypto.getRandomValues === "function") {
      const buf = new Uint8Array(16);
      window.crypto.getRandomValues(buf);
      return Array.from(buf).map(b => b.toString(16).padStart(2, "0")).join("");
    }
  } catch (e) { swallow(e, "05-file-password:30"); }
  return sha256Hex(Math.random() + "::" + Date.now() + "::" + Math.random()).slice(0, 32);
}

export function persistPwRateLimit() {
  try {
    const keys = Object.keys(pwRateLimitBuckets);
    if (!keys.length) lsRemove(PW_RATE_LIMIT_KEY);
    else lsSetStrict(PW_RATE_LIMIT_KEY, JSON.stringify(pwRateLimitBuckets));
  } catch (e) { swallow(e, "05-file-password:39"); }
}
export function checkPwRateLimit(bucket) {
  const st = pwRateLimitBuckets[bucket];
  if (!st) return 0;
  const rem = st.lockUntil - Date.now();
  return rem > 0 ? Math.ceil(rem / 1000) : 0;
}
export function recordPwFail(bucket) {
  if (!pwRateLimitBuckets[bucket]) pwRateLimitBuckets[bucket] = { fails: 0, lockUntil: 0 };
  const st = pwRateLimitBuckets[bucket];
  st.fails++;
  if (st.fails >= 5) {
    st.lockUntil = Date.now() + 30000;
    st.fails = 0;
    persistPwRateLimit();
    return { locked: true, secLeft: 30, failsLeft: 0 };
  }
  persistPwRateLimit();
  return { locked: false, secLeft: 0, failsLeft: 5 - st.fails };
}
export function resetPwFail(bucket) {
  delete pwRateLimitBuckets[bucket];
  persistPwRateLimit();
}

export function saveAuthConfig(cfg) {
  setCachedAuthConfig(cfg || null);
  if (!cfg) lsRemove(AUTH_STORAGE_KEY);
  else safeStorageSet(AUTH_STORAGE_KEY, JSON.stringify(cfg));
  markLocalUpdatedAndSync();
}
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

// Mật khẩu mở file tự đổi theo ngày — ngày/tháng hiện tại theo giờ Việt Nam (DDMM), VD 30/11 -> "3011"
export function todayDDMM(now) {
  const d = now instanceof Date ? now : new Date();
  try {
    const parts = new Intl.DateTimeFormat("en-GB", { timeZone: "Asia/Ho_Chi_Minh", day: "2-digit", month: "2-digit" }).formatToParts(d);
    const dd = (parts.find(x => x.type === "day") || {}).value;
    const mm = (parts.find(x => x.type === "month") || {}).value;
    if (dd && mm) return dd + mm;
  } catch (e) { swallow(e, "05-file-password:103"); }
  const vn = new Date(d.getTime() + 7 * 3600 * 1000);
  return String(vn.getUTCDate()).padStart(2, "0") + String(vn.getUTCMonth() + 1).padStart(2, "0");
}
export function isDailyPwMode(cfg) {
  return !!(cfg && cfg.hash && cfg.dailyMode !== false);
}
export function verifyAppPassword(pw, cfg) {
  if (!cfg || !cfg.hash) return false;
  if (isDailyPwMode(cfg)) return timingSafeEqual(String(pw || "").trim(), todayDDMM());
  return verifyPasswordHash(pw, cfg.salt, cfg.hash);
}

export function updateAuthButtons() {
  const cfg = getAuthConfig();
  const pwTitle = document.getElementById("lblPwManageTitle");
  const btnLock = document.getElementById("btnLockNow");
  if (cfg && cfg.hash) {
    if (pwTitle) pwTitle.textContent = "Đổi mật khẩu mở file";
    if (btnLock) btnLock.style.display = "inline-block";
  } else {
    if (pwTitle) pwTitle.textContent = "Đặt mật khẩu mở file";
    if (btnLock) btnLock.style.display = "none";
  }
  updateManagerSessionUI();
}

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


export function openPwModal() {
  if (blockIfStaffCloudAccount("Quản lý / Đổi mật khẩu mở file (Welcome)")) return;
  requireStaffPwForCloud("Quản lý / Đổi mật khẩu mở file (Welcome)", () => {
    openPwModalVerified();
  });
}

export function openPwModalVerified() {
  const cfg = getAuthConfig();
  const hasPw = !!(cfg && cfg.hash);
  document.getElementById("pwModalTitle").textContent = hasPw ? "🔑 Đổi mật khẩu mở file" : "🔒 Đặt mật khẩu mở file";
  document.getElementById("pwModalDesc").textContent = hasPw
    ? "Nhập mật khẩu hiện tại để đổi sang mật khẩu mới hoặc tắt khóa bảo vệ."
    : "Đặt mật khẩu để yêu cầu xác thực mỗi khi mở file này trên trình duyệt.";
  document.getElementById("pwOldGroup").style.display = hasPw ? "block" : "none";
  document.getElementById("btnRemovePw").style.display = hasPw ? "inline-block" : "none";
  if (typeof resetPwFieldAndEye === "function") {
    resetPwFieldAndEye("pwOldInput");
    resetPwFieldAndEye("pwNewInput");
    resetPwFieldAndEye("pwConfirmInput");
  } else {
    document.getElementById("pwOldInput").value = "";
    document.getElementById("pwNewInput").value = "";
    document.getElementById("pwConfirmInput").value = "";
  }
  document.getElementById("pwHintInput").value = hasPw ? (cfg.hint || "") : "";
  document.getElementById("pwIdleSelect").value = hasPw ? String(cfg.idleMinutes || 0) : "0";
  const dailyChk = document.getElementById("pwDailyChk");
  if (dailyChk) dailyChk.checked = hasPw ? isDailyPwMode(cfg) : true;
  document.getElementById("pwOldInput").placeholder = (hasPw && isDailyPwMode(cfg)) ? "Nhập mật khẩu hôm nay (DDMM)..." : "Nhập mật khẩu hiện tại...";
  syncPwDailyUI();
  document.getElementById("pwModalMsg").textContent = "";
  document.getElementById("pwModal").classList.add("open");
  setTimeout(() => (hasPw ? document.getElementById("pwOldInput") : document.getElementById("pwNewInput")).focus(), 50);
}

export function syncPwDailyUI() {
  const chk = document.getElementById("pwDailyChk");
  const on = chk ? chk.checked : true;
  const note = document.getElementById("pwDailyNote");
  if (note) note.style.display = on ? "block" : "none";
  const lbl = document.getElementById("pwNewLabel");
  if (lbl) lbl.textContent = on ? "Mật khẩu cố định dự phòng (tuỳ chọn, chỉ dùng khi tắt chế độ theo ngày):" : `Mật khẩu mới (tối thiểu ${PW_MIN_LEN} ký tự):`;
}

export function closePwModal() {
  if (typeof resetPwFieldAndEye === "function") {
    resetPwFieldAndEye("pwOldInput");
    resetPwFieldAndEye("pwNewInput");
    resetPwFieldAndEye("pwConfirmInput");
  }
  document.getElementById("pwModal").classList.remove("open");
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

export async function removePassword() {
  const cfg = getAuthConfig();
  if (!cfg || !cfg.hash) return;
  const msgEl = document.getElementById("pwModalMsg");
  msgEl.style.color = "#b91c1c";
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

// Gắn bộ nghe hoạt động để đếm giờ rảnh (gọi từ modules/boot/boot.js).
export function installIdleTimerListeners() {
  ["click", "keydown", "mousemove", "touchstart"].forEach(evt => {
    window.addEventListener(evt, resetIdleTimer, { passive: true });
  });
}
