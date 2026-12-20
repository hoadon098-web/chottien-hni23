import { CLOUD_VERIFIED_UID_KEY } from "../pure/app-keys.js";
import { safeStorageSet } from "../core/01-core-dialogs-state-p2.js";
import { ensureMonth } from "../core/02-month-day-calc.js";
import { ensureStaffIdentityVerifiedOnView, isStaffCloudAccount, lockStaffSelfEditNow, resetPwFieldAndEye } from "../undo-auth-admin/06-staff-code-unlock.js";
import { signInWithLoginId, stopAccountWatchers } from "../undo-auth-admin/02-roles-login-session.js";
import { attachCloudAuthStateListener, attachCloudRealtimeListeners, onCloudAuthenticated } from "../core/ports.js";
import { closeFeatureMenu, showQuickToast } from "../core/ui-toast.js";
import { getAuthConfig, lockAppNow, resetIdleTimer, updateAuthButtons } from "../print-export-storage/05-file-password.js";
import { renderMonthBackupBanner } from "../print-export-storage/00-export-core-helpers.js";
import { applySafeFirebasePersistence, formatFirebaseAuthErrorVN, getCloudStoreId, getSavedCloudConfig, syncCloudSharedMachineCheckboxes } from "./02-firebase-sdk-session.js";
import { cloudAccountLocked, cloudServerRole, cloudServerRoleChecked, setCloudAccountLocked, setCloudRoleFetchFailed, setCloudServerRole, setCloudServerRoleChecked } from "../state/undo-auth-admin.js";
import { initFirebaseInstance, loadPersistedCloudBaseMap } from "./03-conflict-backup.js";
import { closeCloudActionPwModal, setCloudModalMsg, switchCloudModalTab } from "./15-cloud-modal-ui.js";
import { closeCloudSyncModal, updateCloudStatusUI } from "./15-cloud-modal-ui-p2.js";
import { cloudAuthAttemptSeq, cloudBootBranchesChecked, cloudGateUnlockTimer, cloudManualSignInInProgress, cloudReadDenied, cloudUser, fbAuth, fbAuthUnsubscribe, isCloudGateUnlocking, setAppRenderedOnce, setCloudAuthAttemptSeq, setCloudBootBranchesChecked, setCloudGateUnlockTimer, setCloudLastSyncedMap, setCloudManualSignInInProgress, setCloudReadDenied, setCloudUser, setIsCloudGateUnlocking } from "../state/cloud-sync.js";
import { currentMonth, currentTab, currentYear, setCurrentTab } from "../state/core.js";
import { detachCloudListeners } from "./06-remote-apply.js";
import { renderApp, renderTabs } from "../render-views/02-render-views.js";
import { toroiApi } from "../core/toroi-bridge.js";
import { lsGet, lsRemove, swallow } from "../core/diag.js";

export async function signInFirebaseCloud() {
  const cfg = getSavedCloudConfig();
  if (!cfg) {
    switchCloudModalTab("setup");
    setCloudModalMsg("⚠️ Chưa có cấu hình Firebase. Hãy dán mã firebaseConfig trước!", true);
    return;
  }
  const email = (document.getElementById("cloudLoginEmail")?.value || "").trim();
  const pw = document.getElementById("cloudLoginPassword")?.value || "";
  if (!email || !pw) {
    setCloudModalMsg("⚠️ Hãy nhập đủ Tên đăng nhập (hoặc Email) và Mật khẩu.", true);
    return;
  }
  const btn = document.getElementById("btnCloudSignIn");
  if (btn) { btn.disabled = true; btn.textContent = "⏳ Đang kết nối..."; }
  setCloudModalMsg("⏳ Đang xác thực tài khoản Firebase...", false);
  setCloudManualSignInInProgress(true);
  setCloudAuthAttemptSeq(cloudAuthAttemptSeq + 1);
  setCloudReadDenied(false);
  setCloudAccountLocked(false);
  setCloudBootBranchesChecked(false);
  try {
    await initFirebaseInstance(cfg);
    if (!fbAuthUnsubscribe && typeof attachCloudAuthStateListener === "function") attachCloudAuthStateListener();
    await applySafeFirebasePersistence();
    const cred = await signInWithLoginId(email, pw);
    setCloudUser(cred.user);
    lockStaffSelfEditNow(true);
    resetPwFieldAndEye("cloudLoginPassword");
    setCloudModalMsg("✅ Đăng nhập thành công! Đang đồng bộ dữ liệu...", false);
    const authRes = await onCloudAuthenticated(true);
    if (!cloudUser || (authRes && (authRes.locked || authRes.denied || !authRes.ok)) || cloudReadDenied) {
      if (authRes && !authRes.locked && !authRes.denied && authRes.error && !cloudReadDenied) {
        try { if (fbAuth) await fbAuth.signOut(); } catch (e) { swallow(e, "05-login-gate-signout:67"); }
        detachCloudListeners();
        setCloudUser(null);
        clearStoredCloudVerifiedUid();
        setCloudModalMsg("⚠️ Không thể xác minh quyền tài khoản với máy chủ Firebase — vui lòng thử lại!", true);
      }
      return;
    }
    if (isStaffCloudAccount()) {
      closeCloudSyncModal();
      ensureStaffIdentityVerifiedOnView();
    }
  } catch (err) {
    setCloudAuthAttemptSeq(cloudAuthAttemptSeq + 1);
    setCloudModalMsg("✖ " + formatFirebaseAuthErrorVN(err), true);
  } finally {
    setCloudManualSignInInProgress(false);
    if (btn) { btn.disabled = false; btn.textContent = "🔑 Đăng nhập & Bật đồng bộ Real-time"; }
  }
}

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
 * @param {any} storeIdOpt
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
 * @param {any} uid
 * @param {string} storeIdOpt
 * @param {any} roleOpt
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
    subEl.textContent = `Kho dữ liệu [${storeId}] được bảo vệ bởi Firebase Cloud. Nhập Tên đăng nhập (hoặc Email) & Mật khẩu được cấp để mở bảng chốt tiền.`;
  }
  if (gate) gate.classList.remove("unlocking");
  if (icoEl) icoEl.textContent = "🔐";
  if (btnEl) { btnEl.disabled = false; btnEl.textContent = "🔑 Đăng nhập hệ thống"; }
  if (chkBox) chkBox.style.display = isChecking ? "block" : "none";
  if (formBox) formBox.style.display = isChecking ? "none" : "block";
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
  renderTabs();
  renderApp();
  updateAuthButtons();
  updateCloudStatusUI();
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
  }, 420));
}

export async function submitCloudGateLogin() {
  if (isCloudGateUnlocking || cloudManualSignInInProgress) return;
  const cfg = getSavedCloudConfig();
  const errEl = document.getElementById("gateCloudErr");
  const btn = document.getElementById("gateCloudBtn");
  const emailEl = document.getElementById("gateCloudEmail");
  const pwEl = document.getElementById("gateCloudPassword");
  if (!cfg) {
    if (errEl) { errEl.style.color = ""; errEl.textContent = "✖ Chưa có cấu hình Firebase Cloud."; }
    return;
  }
  const email = (emailEl?.value || "").trim();
  const pw = pwEl?.value || "";
  if (!email || !pw) {
    if (errEl) { errEl.style.color = ""; errEl.textContent = "⚠️ Vui lòng nhập đủ Tên đăng nhập (hoặc Email) và Mật khẩu!"; }
    return;
  }
  if (errEl) { errEl.style.color = ""; errEl.textContent = ""; }
  if (btn) { btn.disabled = true; btn.textContent = "⏳ Đang xác thực tài khoản..."; }
  setCloudManualSignInInProgress(true);
  const myLoginSeq = setCloudAuthAttemptSeq(cloudAuthAttemptSeq + 1);
  setCloudReadDenied(false);
  setCloudAccountLocked(false);
  setCloudServerRole(null);
  setCloudServerRoleChecked(false);
  setCloudRoleFetchFailed(false);
  setCloudBootBranchesChecked(false);
  let signedUid = "";
  try {
    await initFirebaseInstance(cfg);
    if (!fbAuthUnsubscribe && typeof attachCloudAuthStateListener === "function") attachCloudAuthStateListener();
    await applySafeFirebasePersistence();
    const cred = await signInWithLoginId(email, pw);
    setCloudUser(cred.user);
    signedUid = (cloudUser && cloudUser.uid) ? cloudUser.uid : "";
    lockStaffSelfEditNow(true);
    if (pwEl) resetPwFieldAndEye(pwEl);
    if (btn) btn.textContent = "⏳ Đang tải dữ liệu từ Cloud...";
    if (!loadPersistedCloudBaseMap()) setCloudLastSyncedMap({});
    let syncWarn = "";
    let authRes = null;
    try {
      authRes = await Promise.race([
        onCloudAuthenticated(false),
        new Promise((_, reject) => setTimeout(() => reject(new Error("TIMEOUT_SYNC")), 10000))
      ]);
    } catch (syncErr) {
      console.warn("Cloud post-login sync warning:", syncErr);
      const sMsg = syncErr && syncErr.message ? syncErr.message : String(syncErr);
      if (/permission_denied/i.test(sMsg)) {
        setCloudReadDenied(true);
      } else if (!cloudServerRoleChecked || (!cloudServerRole && !cloudBootBranchesChecked)) {
        if (cloudAuthAttemptSeq === myLoginSeq) setCloudAuthAttemptSeq(cloudAuthAttemptSeq + 1);
        try { if (fbAuth) await fbAuth.signOut(); } catch (e) { swallow(e, "05-login-gate-signout:292"); }
        detachCloudListeners();
        stopAccountWatchers();
        setCloudUser(null);
        clearStoredCloudVerifiedUid();
        if (errEl) { errEl.style.color = ""; errEl.textContent = "⚠️ Máy chủ phản hồi chậm khi kiểm tra quyền tài khoản — vui lòng thử đăng nhập lại!"; }
        if (btn) { btn.disabled = false; btn.textContent = "🔑 Đăng nhập hệ thống"; }
        return;
      } else {
        syncWarn = "⚠️ Đăng nhập thành công — đang tiếp tục đồng bộ nền từ Cloud...";
        attachCloudRealtimeListeners();
        updateCloudStatusUI();
      }
    }
    if (cloudReadDenied || (authRes && authRes.denied)) {
      const uidTxt = (authRes && authRes.uid) || (cloudUser && cloudUser.uid) || signedUid || "";
      if (cloudAuthAttemptSeq === myLoginSeq) setCloudAuthAttemptSeq(cloudAuthAttemptSeq + 1);
      try { if (fbAuth) await fbAuth.signOut(); } catch (e) { swallow(e, "05-login-gate-signout:309"); }
      detachCloudListeners();
      stopAccountWatchers();
      setCloudUser(null);
      clearStoredCloudVerifiedUid();
      if (errEl) { errEl.style.color = ""; errEl.textContent = `⛔ Tài khoản chưa được Quản lý cấp quyền trên Firebase. Gửi mã UID này cho Quản lý: ${uidTxt}`; }
      if (btn) { btn.disabled = false; btn.textContent = "🔑 Đăng nhập hệ thống"; }
      return;
    }
    if ((authRes && authRes.locked) || cloudAccountLocked) {
      if (cloudAuthAttemptSeq === myLoginSeq) setCloudAuthAttemptSeq(cloudAuthAttemptSeq + 1);
      clearStoredCloudVerifiedUid();
      if (errEl) { errEl.style.color = ""; errEl.textContent = "⏸ Tài khoản này đang bị ADMIN TẠM KHÓA. Liên hệ Admin để mở lại."; }
      if (btn) { btn.disabled = false; btn.textContent = "🔑 Đăng nhập hệ thống"; }
      return;
    }
    if ((authRes && !authRes.ok) || !cloudUser) {
      if (cloudAuthAttemptSeq === myLoginSeq) setCloudAuthAttemptSeq(cloudAuthAttemptSeq + 1);
      try { if (fbAuth) await fbAuth.signOut(); } catch (e) { swallow(e, "05-login-gate-signout:327"); }
      detachCloudListeners();
      stopAccountWatchers();
      setCloudUser(null);
      clearStoredCloudVerifiedUid();
      if (errEl) { errEl.style.color = ""; errEl.textContent = "⚠️ Không thể xác minh quyền tài khoản với máy chủ Firebase — vui lòng kiểm tra mạng và thử lại!"; }
      if (btn) { btn.disabled = false; btn.textContent = "🔑 Đăng nhập hệ thống"; }
      return;
    }
    unlockCloudLoginGateSmooth(false);
    showQuickToast(syncWarn || "🔓 Đăng nhập Cloud thành công!");
  } catch (err) {
    setCloudAuthAttemptSeq(cloudAuthAttemptSeq + 1);
    const card = document.getElementById("cloudGateCard");
    if (card) {
      card.classList.remove("shake");
      void card.offsetWidth;
      card.classList.add("shake");
    }
    if (errEl) { errEl.style.color = ""; errEl.textContent = "✖ " + formatFirebaseAuthErrorVN(err); }
    if (btn) { btn.disabled = false; btn.textContent = "🔑 Đăng nhập hệ thống"; }
    if (pwEl) pwEl.select();
  } finally {
    setCloudManualSignInInProgress(false);
  }
}
