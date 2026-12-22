import { ensureMonth } from "../core/02-month-day-calc.js";
import { getCloudStoreId, getSavedCloudConfig, safeStorageSet } from "../core/cloud-config.js";
import { lsGet, lsRemove, swallow } from "../core/diag.js";
import { emitSignal } from "../core/signals.js";
import { toroiApi } from "../core/toroi-bridge.js";
import { closeFeatureMenu } from "../core/ui-toast.js";
import { renderMonthBackupBanner } from "../print-export-storage/00-export-core-helpers.js";
import { getAuthConfig } from "../print-export-storage/05-file-password.js";
import { lockAppNow, resetIdleTimer } from "../print-export-storage/05-lock-app-now.js";
import { updateAuthButtons } from "../print-export-storage/05-update-auth-buttons.js";
import { CLOUD_VERIFIED_UID_KEY } from "../pure/app-keys.js";
import { cloudGateUnlockTimer, cloudUser, setAppRenderedOnce, setCloudGateUnlockTimer, setIsCloudGateUnlocking } from "../state/cloud-sync.js";
import { currentMonth, currentTab, currentYear, setCurrentTab } from "../state/core.js";
import { ensureStaffIdentityVerifiedOnView } from "../undo-auth-admin/06-get-staff-edit-block-reason.js";
import { resetPwFieldAndEye } from "../undo-auth-admin/06-staff-code-unlock.js";
import { syncCloudSharedMachineCheckboxes } from "./02-firebase-sdk-session.js";
import { closeCloudActionPwModal } from "./04-cloud-profile-file.js";
import { closeCloudSyncModal } from "./15-cloud-modal-ui-p2.js";

export function isPublicWebHost() {
  const proto = String(location.protocol || "").toLowerCase();
  const host = String(location.hostname || "").toLowerCase();
  if (proto !== "http:" && proto !== "https:") return false;
  if (!host || host === "localhost" || host === "127.0.0.1" || host === "[::1]" || host.endsWith(".local")) return false;
  return true;
}

export function shouldRequireCloudLoginGate() {
  const cfg = getSavedCloudConfig();
  if (!cfg) return false;
  return !!(cfg.requireCloudLogin || isPublicWebHost());
}

/**
 * @param {unknown} storeIdOpt
 */
export function getStoredCloudVerifiedEntry(storeIdOpt) {
  try {
    const raw = lsGet(CLOUD_VERIFIED_UID_KEY);
    if (!raw) return null;
    const sid = String(storeIdOpt || getCloudStoreId(getSavedCloudConfig()) || "").trim().toUpperCase();
    if (raw.startsWith("{")) {
      const o = JSON.parse(raw);
      if (o && o.uid && (!o.storeId || !sid || o.storeId === sid)) {
        return { uid: String(o.uid), storeId: String(o.storeId || ""), role: String(o.role || "") };
      }
      return null;
    }
    return { uid: String(raw), storeId: "", role: "" };
  } catch { return null; }
}
/**
 * @param {string} storeIdOpt
 */
export function getStoredCloudVerifiedRole(storeIdOpt) {
  const e = getStoredCloudVerifiedEntry(storeIdOpt);
  return (e && cloudUser && e.uid === cloudUser.uid) ? String(e.role || "") : "";
}
/**
 * @param {string} uid
 * @param {string} storeIdOpt
 * @param {string} roleOpt
 */
export function setStoredCloudVerifiedUid(uid, storeIdOpt, roleOpt) {
  if (!uid) return;
  const sid = String(storeIdOpt || getCloudStoreId(getSavedCloudConfig()) || "").trim().toUpperCase();
  const r = String(roleOpt || "");
  safeStorageSet(CLOUD_VERIFIED_UID_KEY, JSON.stringify({ uid: String(uid), storeId: sid, role: r, at: Date.now() }));
}
export function clearStoredCloudVerifiedUid() {
  try { lsRemove(CLOUD_VERIFIED_UID_KEY); } catch (e) { swallow(e, "05-login-gate-signout:128"); }
}
/**
 * @param {string} [storeIdOpt]
 */
export function isCloudOfflineUidVerified(storeIdOpt) {
  if (!cloudUser || !cloudUser.uid) return false;
  const e = getStoredCloudVerifiedEntry(storeIdOpt);
  return !!(e && e.uid === cloudUser.uid);
}

/**
 * @param {boolean} isChecking
 * @param {string} errMsg
 */
export function showCloudLoginGate(isChecking, errMsg) {
  setIsCloudGateUnlocking(false);
  if (cloudGateUnlockTimer) { clearTimeout(cloudGateUnlockTimer); setCloudGateUnlockTimer(null); }
  toroiApi()?.close();
  closeFeatureMenu();
  closeCloudSyncModal();
  closeCloudActionPwModal();
  const gate = document.getElementById("cloudLoginGate");
  const chkBox = document.getElementById("gateCheckingBox");
  const formBox = document.getElementById("gateFormBox");
  const errEl = document.getElementById("gateCloudErr");
  const icoEl = document.getElementById("gateLockIcon");
  const btnEl = document.getElementById("gateCloudBtn");
  const cfg = getSavedCloudConfig();
  const storeId = getCloudStoreId(cfg);
  const subEl = document.getElementById("gateCloudSub");
  if (subEl) {
    const sub = `Kho dữ liệu [${storeId}] được bảo vệ bởi Firebase Cloud. Nhập Tên đăng nhập (hoặc Email) & Mật khẩu được cấp để mở bảng chốt tiền.`;
    if (subEl.textContent !== sub) subEl.textContent = sub; // chữ có sẵn trong trang thì không vẽ lại
  }
  if (gate) gate.classList.remove("unlocking");
  if (icoEl) icoEl.textContent = "🔐";
  if (btnEl) { btnEl.disabled = false; btnEl.textContent = "🔑 Đăng nhập hệ thống"; }
  if (chkBox) chkBox.style.display = isChecking ? "block" : "none";
  if (formBox) { formBox.style.display = "block"; formBox.classList.toggle("is-waiting", !!isChecking); } // giữ chỗ sẵn, khung không nhảy
  try { syncCloudSharedMachineCheckboxes(); } catch (e) { swallow(e, "05-login-gate-signout:160"); }
  if (errEl && errMsg !== undefined) { errEl.style.color = ""; errEl.textContent = errMsg || ""; }
  document.body.classList.remove("app-just-unlocked");
  document.body.classList.add("cloud-gate-locked");
  if (!isChecking) {
    const emailEl = document.getElementById("gateCloudEmail");
    const pwEl = document.getElementById("gateCloudPassword");
    if (pwEl) {
      if (typeof resetPwFieldAndEye === "function") resetPwFieldAndEye(pwEl);
      else pwEl.value = "";
    }
    setTimeout(() => {
      if (emailEl && !emailEl.value.trim()) emailEl.focus();
      else if (pwEl) pwEl.focus();
    }, 60);
  }
}

export function renderAuthorizedAppView() {
  ensureMonth();
  const selM = document.getElementById("selMonth");
  const inpY = document.getElementById("inpYear");
  if (selM) selM.value = String(currentMonth);
  if (inpY) inpY.value = currentYear;
  const maxInitDay = new Date(currentYear, currentMonth, 0).getDate();
  if (currentTab.startsWith("day-")) {
    const d0 = Number(currentTab.replace("day-", "")) || 1;
    if (d0 > maxInitDay) setCurrentTab(`day-${maxInitDay}`);
  }
  emitSignal("renderTabs");
  emitSignal("render");
  updateAuthButtons();
  emitSignal("cloudStatus");
  setAppRenderedOnce(true);
  ensureStaffIdentityVerifiedOnView();
  try { renderMonthBackupBanner(); } catch (e) { swallow(e, "05-login-gate-signout:195"); }
}

/**
 * @param {boolean} applyAppLockAfter
 */
export function unlockCloudLoginGateSmooth(applyAppLockAfter) {
  const gate = document.getElementById("cloudLoginGate");
  const icoEl = document.getElementById("gateLockIcon");
  const btnEl = document.getElementById("gateCloudBtn");
  const isVisible = document.body.classList.contains("cloud-gate-locked");
  renderAuthorizedAppView();
  if (!isVisible) {
    if (applyAppLockAfter) {
      const authCfg = getAuthConfig();
      if (authCfg && authCfg.hash) lockAppNow();
    }
    return;
  }
  if (cloudGateUnlockTimer) { clearTimeout(cloudGateUnlockTimer); setCloudGateUnlockTimer(null); }
  setIsCloudGateUnlocking(true);
  if (icoEl) icoEl.textContent = "🔓";
  if (btnEl) btnEl.textContent = "✓ Đăng nhập thành công!";
  if (gate) gate.classList.add("unlocking");
  setCloudGateUnlockTimer(setTimeout(() => {
    setCloudGateUnlockTimer(null);
    document.body.classList.remove("cloud-gate-locked");
    document.body.classList.add("app-just-unlocked");
    if (gate) gate.classList.remove("unlocking");
    if (icoEl) icoEl.textContent = "🔐";
    if (btnEl) { btnEl.disabled = false; btnEl.textContent = "🔑 Đăng nhập hệ thống"; }
    setIsCloudGateUnlocking(false);
    if (applyAppLockAfter) {
      const authCfg = getAuthConfig();
      if (authCfg && authCfg.hash) {
        lockAppNow();
      } else {
        resetIdleTimer();
      }
    } else {
      resetIdleTimer();
    }
    ensureStaffIdentityVerifiedOnView();
    setTimeout(() => document.body.classList.remove("app-just-unlocked"), 600);
  }, 160));
}
