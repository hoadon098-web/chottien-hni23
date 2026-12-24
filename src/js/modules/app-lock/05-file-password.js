import { lsGet, swallow } from "../core/diag.js";
import { AUTH_STORAGE_KEY } from "../pure/app-keys.js";
import { sha256Hex } from "../pure/password-hash.js";
import { cachedAuthConfig, setCachedAuthConfig } from "../state/app-lock.js";

// ==================== BẢO MẬT MẬT KHẨU MỞ FILE (100% OFFLINE) ====================

export function invalidateAuthConfigCache() { setCachedAuthConfig(undefined); }
export function getAuthConfig() {
  if (cachedAuthConfig !== undefined) return cachedAuthConfig;
  try { setCachedAuthConfig(JSON.parse(lsGet(AUTH_STORAGE_KEY) || "null")); }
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
