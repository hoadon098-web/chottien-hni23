import { emitSignal } from "../core/signals.js";
import { deriveStretchedHashV2, deriveStretchedHashV3, sha256Hex, timingSafeEqual } from "../pure/password-hash.js";
import { setStaffConfigUnlocked } from "../state/app-lock.js";
import { resetPwFieldAndEye } from "../core/pw-field.js";
import { blockIfStaffCloudAccount } from "../core/manager-guard.js";
import { scheduleHashUpgrade } from "./05-update-auth-buttons.js";
import { getStaffAuthConfig } from "../core/staff-protect.js";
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
