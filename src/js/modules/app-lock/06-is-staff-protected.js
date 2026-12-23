// V22.1: tách từ 06-staff-password.js để các module không còn vòng phụ thuộc (bỏ cổng core/ports.js).
// Gồm: getStaffAuthConfig, saveStaffAuthConfig, isStaffProtected, hashStaffPassword
import { safeStorageSet } from "../core/cloud-config.js";
import { lsGet, lsRemove } from "../core/diag.js";
import { emitSignal } from "../core/signals.js";
import { STAFF_AUTH_STORAGE_KEY } from "../pure/app-keys.js";
import { deriveStretchedHashV3 } from "../pure/password-hash.js";

// ==================== MẬT KHẨU RIÊNG CHO NHÂN SỰ ====================

export function getStaffAuthConfig() {
  try { return JSON.parse(lsGet(STAFF_AUTH_STORAGE_KEY) || "null"); }
  catch { return null; }
}
/** @param {{ salt: string; hash: string; hint: unknown } | null} cfg */
export function saveStaffAuthConfig(cfg) {
  if (!cfg) lsRemove(STAFF_AUTH_STORAGE_KEY);
  else safeStorageSet(STAFF_AUTH_STORAGE_KEY, JSON.stringify(cfg));
  emitSignal("localChanged");
}
export function isStaffProtected() {
  const cfg = getStaffAuthConfig();
  return !!(cfg && cfg.hash);
}
/** @param {string} pw @param {string} salt */
export function hashStaffPassword(pw, salt) {
  return deriveStretchedHashV3("HNI23_STAFF_SALT", pw, salt);
}
