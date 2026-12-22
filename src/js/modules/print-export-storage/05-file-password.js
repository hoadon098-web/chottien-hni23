import { lsGet, lsRemove, lsSetStrict, swallow } from "../core/diag.js";
import { AUTH_STORAGE_KEY, PW_MIN_LEN, PW_RATE_LIMIT_KEY } from "../pure/app-keys.js";
import { sha256Hex } from "../pure/password-hash.js";
import { cachedAuthConfig, pwRateLimitBuckets, setCachedAuthConfig } from "../state/print-export-storage.js";
import { resetPwFieldAndEye } from "../undo-auth-admin/06-staff-code-unlock.js";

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
/** @param {string} bucket */
export function checkPwRateLimit(bucket) {
  const st = pwRateLimitBuckets[bucket];
  if (!st) return 0;
  const rem = st.lockUntil - Date.now();
  return rem > 0 ? Math.ceil(rem / 1000) : 0;
}
/** @param {string} bucket */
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
/** @param {string} bucket */
export function resetPwFail(bucket) {
  delete pwRateLimitBuckets[bucket];
  persistPwRateLimit();
}

// Mật khẩu mở file tự đổi theo ngày — ngày/tháng hiện tại theo giờ Việt Nam (DDMM), VD 30/11 -> "3011"
/** @param {Date} [now] */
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
/** @param {HniPwConfig} cfg */
export function isDailyPwMode(cfg) {
  return !!(cfg && cfg.hash && cfg.dailyMode !== false);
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
