import { AUTH_STORAGE_KEY, CLOUD_ROLES_STORAGE_KEY, CLOUD_VERIFIED_UID_KEY, CUSTOM_DEPOSITORS_STORAGE_KEY, HNI_GATEWAY_PUBLIC_KEY, LOCAL_STORAGE_META_KEY, PENDING_DIRTY_META_MONTHS_KEY, PENDING_MONTH_PRUNES_KEY, PENDING_MONTH_RESETS_KEY, PENDING_RESET_META_BASE_KEY, RECENTLY_RESET_META_BASE_KEY, REPORT_LOCK_STORAGE_KEY, SNAPSHOT_TS_KEY, STAFF_AUTH_STORAGE_KEY, STORAGE_KEY } from "../pure/app-keys.js";
import { activeStaffSlipCtx, autoUpdateBlockedVer } from "../state/print-export-storage.js";
import { getAppVersion, idbClearAllRecords, invalidatePerfCaches, safeStorageSet } from "../core/01-core-dialogs-state.js";
import { ensureMonth } from "../core/02-month-day-calc.js";
import { applyCloudRoleBodyClass, lockManagerSessionNow, renderActAsBanner } from "../undo-auth-admin/07-act-as-staff.js";
import { ensureStaffIdentityVerifiedOnView, isPinnedPersonalStaffAccount, isRealStaffAccount, isStaffCloudAccount, lockStaffSelfEditNow, resetPwFieldAndEye } from "../undo-auth-admin/06-staff-code-unlock.js";
import { clearSessionLoginPwForAlias, signInWithLoginId, stopAccountWatchers } from "../undo-auth-admin/02-roles-login-session.js";
import { stopActiveDevicesWatcher, stopDeviceStatusReporter } from "../undo-auth-admin/03-device-presence.js";
import { stopLateSubmitWatcher } from "../undo-auth-admin/04-late-submits-audit-backup.js";
import { checkForNewVersionNow } from "../print-export-storage/08-auto-update.js";
import { closeFeatureMenu, escXml, showQuickToast } from "../core/ui-toast.js";
import { closeChunkModal } from "../core/chunk-loader.js";
import { resetConflictLoaderState } from "./12-conflict-history.js";
import { getAuthConfig, invalidateAuthConfigCache, lockAppNow, resetIdleTimer, updateAuthButtons } from "../print-export-storage/05-file-password.js";
import { renderMonthBackupBanner } from "../print-export-storage/00-export-core-helpers.js";
import { applySafeFirebasePersistence, formatFirebaseAuthErrorVN, getCloudStoreId, getSavedCloudConfig, syncCloudSharedMachineCheckboxes } from "./02-firebase-sdk-session.js";
import { pushDirtyChangesToCloud } from "./11-push-dirty.js";
import { attachCloudAuthStateListener } from "./14-push-manager-day-boot.js";
import { auditLogCachedRows, cloudAccountLocked, cloudServerRole, cloudServerRoleChecked, managerActAsStaffSlot, managerPreviewStaffMode, previewSavedRealDbJson, previewSavedRedoStack, previewSavedUndoStack, setAuditLogCachedRows, setCloudAccountLocked, setCloudRoleFetchFailed, setCloudServerRole, setCloudServerRoleChecked, setCloudStaffPinnedSlot, setCloudStaffPinnedSlotKnown, setManagerActAsStaffSlot, setManagerPreviewStaffMode, setPreviewDeferredCloudPull, setPreviewSavedNav, setPreviewSavedRealDbJson, setPreviewSavedRedoStack, setPreviewSavedUndoStack, setRedoHistoryStack, setUndoHistoryStack } from "../state/undo-auth-admin.js";
import { clearCloudProjWriteCache } from "./07-staff-projections.js";
import { clearPersistedCloudBaseMap, initFirebaseInstance, loadPersistedCloudBaseMap } from "./03-conflict-backup.js";
import { closeCloudActionPwModal, closeCloudSyncModal, setCloudModalMsg, switchCloudModalTab, updateCloudStatusUI } from "./15-cloud-modal-ui.js";
import { cloudAuthAttemptSeq, cloudBootBranchesChecked, cloudForceOverwriteKeys, cloudGateUnlockTimer, cloudHydratedFlushPending, cloudHydratingStaffSlots, cloudInFlightKeys, cloudManualSignInInProgress, cloudPushInFlight, cloudPushNeedsRetry, cloudReadDenied, cloudRecentlyResetMetaBases, cloudRemoteVersionNotice, cloudSoftForceKeys, cloudStaffSlotPushBackKeys, cloudSyncTimer, cloudUser, cloudVersionBannerDismissed, fbAuth, fbAuthUnsubscribe, fbDb, isCloudGateUnlocking, setAppRenderedOnce, setCloudActiveSlotHydratedOk, setCloudAuthAttemptSeq, setCloudBootBranchesChecked, setCloudConnected, setCloudGateUnlockTimer, setCloudLastSharedSyncedMap, setCloudLastSlotCommittedTsMap, setCloudLastSlotSyncedMap, setCloudLastSyncedMap, setCloudManualSignInInProgress, setCloudNextRetryAt, setCloudPermissionBlocked, setCloudPushNeedsRetry, setCloudReadDenied, setCloudRemoteDayPublicCache, setCloudRemoteDaySharedCache, setCloudRemoteDaySlotProjCache, setCloudRemoteDayStaffCache, setCloudRemoteVersionNotice, setCloudRetryBackoffMs, setCloudStaffSlotNeedsHydration, setCloudSyncTimer, setCloudUser, setCloudVersionBannerDismissed, setIsCloudGateUnlocking, setNoRoleWarned } from "../state/cloud-sync.js";
import { cloudPendingDirtyKeys, currentMonth, currentTab, currentYear, setCurrentTab, setDb } from "../state/core.js";
import { detachCloudListeners } from "./06-remote-apply.js";
import { getCloudServerTimestamp } from "./01-cloud-config-core.js";
import { onCloudAuthenticated } from "./10-pull-auth.js";
import { renderApp, renderTabs } from "../render-views/02-render-views.js";
import { attachCloudRealtimeListeners } from "./09-realtime-listeners.js";
import { setHtml } from "../core/safe-html.js";
import { uiAlert, uiConfirm } from "../core/ui-dialogs.js";
import { toroiApi } from "../core/toroi-bridge.js";
import { lsGet, lsKeys, lsRemove, swallow } from "../core/diag.js";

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
export function getStoredCloudVerifiedRole(storeIdOpt) {
  const e = getStoredCloudVerifiedEntry(storeIdOpt);
  return (e && cloudUser && e.uid === cloudUser.uid) ? String(e.role || "") : "";
}
export function setStoredCloudVerifiedUid(uid, storeIdOpt, roleOpt) {
  if (!uid) return;
  const sid = String(storeIdOpt || getCloudStoreId(getSavedCloudConfig()) || "").trim().toUpperCase();
  const r = String(roleOpt || "");
  safeStorageSet(CLOUD_VERIFIED_UID_KEY, JSON.stringify({ uid: String(uid), storeId: sid, role: r, at: Date.now() }));
}
export function clearStoredCloudVerifiedUid() {
  try { lsRemove(CLOUD_VERIFIED_UID_KEY); } catch (e) { swallow(e, "05-login-gate-signout:128"); }
}
export function isCloudOfflineUidVerified(storeIdOpt) {
  if (!cloudUser || !cloudUser.uid) return false;
  const e = getStoredCloudVerifiedEntry(storeIdOpt);
  return !!(e && e.uid === cloudUser.uid);
}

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

export function clearWebBrowserCacheOnSignOut() {
  // Trên trang Web công khai (Netlify): xóa sạch toàn bộ cache dữ liệu, bảo mật & phân quyền khi đăng xuất
  // để người dùng kế tiếp trên cùng trình duyệt không thể xem lại dữ liệu hay dính quyền cũ!
  if (!shouldRequireCloudLoginGate()) return;
  clearSessionLoginPwForAlias();
  setDb({});
  invalidatePerfCaches();
  invalidateAuthConfigCache();
  setCloudLastSyncedMap({});
  setCloudLastSlotSyncedMap({});
  setCloudLastSlotCommittedTsMap({});
  setCloudLastSharedSyncedMap({});
  setCloudRemoteDayStaffCache({});
  setCloudRemoteDaySharedCache({});
  setCloudRemoteDayPublicCache({}); // xóa luôn bản chiếu dayPublic/daySlots của phiên cũ
  clearCloudProjWriteCache();
  setCloudRemoteDaySlotProjCache({});
  setCloudStaffPinnedSlot(null);
  setCloudStaffPinnedSlotKnown(false);
  setCloudActiveSlotHydratedOk(false);
  setCloudStaffSlotNeedsHydration(false);
  cloudForceOverwriteKeys.clear();
  cloudSoftForceKeys.clear();
  cloudStaffSlotPushBackKeys.clear();
  cloudPendingDirtyKeys.clear();
  cloudHydratingStaffSlots.clear();
  cloudHydratedFlushPending.clear();
  cloudRecentlyResetMetaBases.clear();
  setCloudPushNeedsRetry(false);
  setCloudPermissionBlocked(false);
  setCloudRetryBackoffMs(12000);
  setCloudNextRetryAt(0);
  setUndoHistoryStack([]);
  setRedoHistoryStack([]);
  if (typeof auditLogCachedRows !== "undefined") setAuditLogCachedRows([]);
  document.body.classList.remove("role-staff-account", "role-region-account", "cloud-nonregion", "cloud-nonregion-strict");
  try {
    [
      STORAGE_KEY, SNAPSHOT_TS_KEY, AUTH_STORAGE_KEY, STAFF_AUTH_STORAGE_KEY,
      REPORT_LOCK_STORAGE_KEY, CUSTOM_DEPOSITORS_STORAGE_KEY, CLOUD_ROLES_STORAGE_KEY,
      "hni23_cloud_conflict_backups_v1", "hni23_meta_pseudo_base_v1", "hni23_staff_pending_slots_v1",
      "hni23_toroi_presets_v1", "hni23_cloud_usage_v1", "hni23_mgr_self_replock_v1",
      PENDING_MONTH_RESETS_KEY, PENDING_MONTH_PRUNES_KEY, PENDING_RESET_META_BASE_KEY, RECENTLY_RESET_META_BASE_KEY, PENDING_DIRTY_META_MONTHS_KEY, CLOUD_VERIFIED_UID_KEY
    ].forEach(k => lsRemove(k));
    lsKeys().forEach(k => {
      if (k.indexOf("hni_todo_seen_") === 0 || k.indexOf("hni23_shared_pull_") === 0) {
        lsRemove(k);
      }
    });
    if (typeof LOCAL_STORAGE_META_KEY !== "undefined") lsRemove(LOCAL_STORAGE_META_KEY);
    if (typeof HNI_GATEWAY_PUBLIC_KEY !== "undefined") lsRemove(HNI_GATEWAY_PUBLIC_KEY);
    clearPersistedCloudBaseMap();
    if (typeof idbClearAllRecords === "function" && typeof indexedDB !== "undefined" && indexedDB) {
      idbClearAllRecords().catch(() => {});
    }
  } catch (e) { swallow(e, "05-login-gate-signout:409"); }
  const appEl = document.getElementById("app");
  if (appEl) setHtml(appEl, "");
  const tabsEl = document.getElementById("tabsBar");
  if (tabsEl) setHtml(tabsEl, "");
}

export async function signOutFirebaseCloud(forceMsg, opts) {
  const o = (opts && typeof opts === "object") ? opts : {};
  const doSignOut = async () => {
    if (!o.skipFlush) {
      if (cloudSyncTimer) { clearTimeout(cloudSyncTimer); setCloudSyncTimer(null); }
      if (fbDb && cloudUser && !managerPreviewStaffMode) {
        // nếu đang có lượt gửi dở (transaction) → chờ tối đa ~8s cho xong rồi mới flush lượt cuối, tránh đăng xuất cắt ngang.
        try {
          const waitUntil = Date.now() + 8000;
          while (cloudPushInFlight && Date.now() < waitUntil) await new Promise(r => setTimeout(r, 200));
        } catch (e) { swallow(e, "05-login-gate-signout:426"); }
        try {
          await Promise.race([pushDirtyChangesToCloud(true), new Promise(r => setTimeout(r, 4500))]);
        } catch (e) { swallow(e, "05-login-gate-signout:429"); }
      }
      // V18.3: người dùng tự bấm đăng xuất mà vẫn còn số chưa gửi được -> hỏi lại, mặc định là KHÔNG đăng xuất.
      if (!forceMsg && !o.abortIfUnsynced && fbDb && cloudUser && (cloudPendingDirtyKeys.size > 0 || cloudPushNeedsRetry || cloudInFlightKeys.size > 0)) {
        const nPend = cloudPendingDirtyKeys.has("__ALL__") ? 1 : Math.max(1, cloudPendingDirtyKeys.size);
        const goOut = await uiConfirm(`⚠️ Còn ${nPend} thay đổi CHƯA gửi lên Cloud (mạng chậm hoặc mất mạng).\n\nĐăng xuất bây giờ thì máy khác sẽ không thấy các số này, và số có thể mất khi xóa dữ liệu trình duyệt.\n\nVẫn ĐĂNG XUẤT?`, { okLabel: "Vẫn đăng xuất", cancelLabel: "Ở lại chờ gửi" });
        if (!goOut) { try { updateCloudStatusUI(); } catch (e) { swallow(e, "05-login-gate-signout:435"); } return false; }
      }
      if (o.abortIfUnsynced && fbDb && cloudUser && (cloudPendingDirtyKeys.size > 0 || cloudPushNeedsRetry || cloudPushInFlight || cloudInFlightKeys.size > 0)) {
        try { renderTabs(); renderApp(); updateCloudStatusUI(); } catch (e) { swallow(e, "05-login-gate-signout:438"); }
        showQuickToast("⚠️ Mạng đang gián đoạn — giữ phiên để tự gửi nốt số chốt lên Cloud!");
        try {
          uiAlert("⚠️ Đã in phiếu nhưng mạng Internet đang gián đoạn nên trạng thái chốt tiền chưa kịp đồng bộ lên Cloud.\n\nHệ thống tạm giữ đăng nhập để tự gửi nốt ngay khi có mạng lại.");
        } catch (e) { swallow(e, "05-login-gate-signout:442"); }
        return false;
      }
    }
    setCloudAuthAttemptSeq(cloudAuthAttemptSeq + 1);
    clearSessionLoginPwForAlias();
    resetConflictLoaderState();
    clearStoredCloudVerifiedUid();
    detachCloudListeners();
    stopAccountWatchers();
    try {
      if (typeof stopActiveDevicesWatcher === "function") stopActiveDevicesWatcher();
      if (typeof stopLateSubmitWatcher === "function") stopLateSubmitWatcher();
      await Promise.race([Promise.resolve(stopDeviceStatusReporter()), new Promise(r => setTimeout(r, 1200))]);
    } catch (e) { swallow(e, "05-login-gate-signout:456"); }
    try {
      if (fbAuth) await fbAuth.signOut();
    } catch (e) { swallow(e, "05-login-gate-signout:459"); }
    // bản chiếu công khai theo ngày thuộc phiên cũ — bỏ đi để tài khoản kế tiếp không thấy dữ liệu chiếu cũ
    try {
      setCloudRemoteDayPublicCache({}); setCloudRemoteDaySlotProjCache({});
      setCloudRemoteDayStaffCache({}); setCloudRemoteDaySharedCache({});
      setCloudLastSlotSyncedMap({}); setCloudLastSlotCommittedTsMap({}); setCloudLastSharedSyncedMap({});
    } catch (e) { swallow(e, "05-login-gate-signout:465"); }
    if (managerPreviewStaffMode) {
      setManagerPreviewStaffMode(false);
      if (previewSavedRealDbJson !== null) {
        try { setDb(JSON.parse(previewSavedRealDbJson)); } catch (e) { swallow(e, "05-login-gate-signout:469"); }
        setPreviewSavedRealDbJson(null);
      }
      if (previewSavedUndoStack !== null) { setUndoHistoryStack(previewSavedUndoStack); setPreviewSavedUndoStack(null); }
      if (previewSavedRedoStack !== null) { setRedoHistoryStack(previewSavedRedoStack); setPreviewSavedRedoStack(null); }
      setPreviewSavedNav(null);
      setPreviewDeferredCloudPull(false);
    }
    const pBar = document.getElementById("previewStaffBanner");
    if (pBar) pBar.style.display = "none";
    lockManagerSessionNow(true);
    lockStaffSelfEditNow(true);
    // đăng xuất thì thoát luôn chế độ "QL làm thay NV" (trước đây người đăng nhập sau vẫn bị kẹt ở giao diện làm thay).
    if (typeof managerActAsStaffSlot !== "undefined" && managerActAsStaffSlot >= 0) {
      setManagerActAsStaffSlot(-1);
      try { if (typeof renderActAsBanner === "function") renderActAsBanner(); } catch (e) { swallow(e, "05-login-gate-signout:484"); }
    }
    setCloudUser(null);
    setCloudConnected(false);
    setCloudServerRole(null);
    setCloudServerRoleChecked(false);
    setCloudBootBranchesChecked(false);
    setCloudStaffPinnedSlot(null);
    setCloudStaffPinnedSlotKnown(false);
    setCloudActiveSlotHydratedOk(false);
    setCloudStaffSlotNeedsHydration(false);
    setCloudAccountLocked(false);
    setCloudReadDenied(false);
    setNoRoleWarned(false);
    applyCloudRoleBodyClass();
    updateCloudStatusUI();
    setCloudModalMsg("Đã đăng xuất khỏi Firebase Cloud.", false);
    if (shouldRequireCloudLoginGate()) {
      clearWebBrowserCacheOnSignOut();
      showCloudLoginGate(false, "");
      if (o.clearLoginEmail) {
        const ge = document.getElementById("gateCloudEmail");
        if (ge) ge.value = "";
      }
      showQuickToast(o.toastMsg || "🔒 Đã đăng xuất & khóa màn hình!");
    } else {
      try { renderTabs(); renderApp(); } catch (e) { swallow(e, "05-login-gate-signout:510"); }
      showQuickToast(o.toastMsg || "🔒 Đã đăng xuất khỏi Firebase Cloud!");
    }
    return true;
  };
  const msg = isRealStaffAccount()
    ? "Đăng xuất khỏi tài khoản Nhân viên quầy?"
    : "Đăng xuất khỏi tài khoản Firebase Cloud?";
  if (typeof forceMsg === "string" && forceMsg) {
    const ok = await doSignOut();
    try { uiAlert(forceMsg); } catch (e) { swallow(e, "05-login-gate-signout:520"); }
    return ok;
  }
  if (o.silent) return await doSignOut();
  if ((await uiConfirm(msg))) return await doSignOut();
  return false;
}

export async function autoSignOutPersonalStaffAfterPrint(staffName) {
  if (typeof isPinnedPersonalStaffAccount !== "function" || !isPinnedPersonalStaffAccount()) return false;
  try {
    const askBd = document.getElementById("askPrintSlipModal");
    if (askBd) askBd.classList.remove("open");
  } catch (e) { swallow(e, "05-login-gate-signout:533"); }
  try {
    if (typeof activeStaffSlipCtx !== "undefined" && activeStaffSlipCtx) closeChunkModal("export", "closeStaffSlipModal", "staffSlipModal");
  } catch (e) { swallow(e, "05-login-gate-signout:536"); }
  const label = staffName ? `${staffName} đã` : "Đã";
  return await signOutFirebaseCloud("", {
    silent: true,
    clearLoginEmail: true,
    abortIfUnsynced: true,
    toastMsg: `✅ ${label} chốt tiền, in phiếu & tự động đăng xuất Cloud!`
  });
}

export function parseVersionNums(vStr) {
  const m = String(vStr || "").match(/(\d+)(?:\.(\d+))?(?:\.(\d+))?/);
  if (!m) return [0, 0, 0];
  return [parseInt(m[1], 10) || 0, parseInt(m[2], 10) || 0, parseInt(m[3], 10) || 0];
}
export function compareVersionStrings(a, b) {
  const pa = parseVersionNums(a), pb = parseVersionNums(b);
  for (let i = 0; i < 3; i++) {
    if (pa[i] !== pb[i]) return pa[i] > pb[i] ? 1 : -1;
  }
  return 0;
}
export function renderCloudVersionBanner() {
  const bar = document.getElementById("cloudVersionBanner");
  const txt = document.getElementById("cloudVersionBannerText");
  if (!bar || !txt) return;
  if (cloudRemoteVersionNotice && cloudRemoteVersionNotice !== cloudVersionBannerDismissed && compareVersionStrings(cloudRemoteVersionNotice, getAppVersion()) > 0) {
    const onWeb = location.protocol.startsWith("http");
    // web tự cập nhật (trừ khi đã thử 2 lần không được -> chờ người dùng bấm nút)
    if (onWeb && autoUpdateBlockedVer !== cloudRemoteVersionNotice) setTimeout(checkForNewVersionNow, 1500);
    setHtml(txt, onWeb
      ? `🚀 <strong>Đã có phiên bản mới ${escXml(cloudRemoteVersionNotice)}</strong> (máy này đang chạy <strong>${escXml(getAppVersion())}</strong>). Bấm <strong>🔄 Tải lại để cập nhật</strong>, số liệu đang nhập được lưu trước khi tải lại.`
      : `🚀 <strong>Đã có phiên bản mới ${escXml(cloudRemoteVersionNotice)}</strong> trên hệ thống Cloud (máy này đang chạy <strong>${escXml(getAppVersion())}</strong>). Hãy chép file HTML bản mới nhất vào máy rồi mở lại.`);
    const btn = document.getElementById("cloudVersionReloadBtn");
    if (btn) btn.style.display = onWeb ? "" : "none";
    bar.style.display = "flex";
  } else {
    bar.style.display = "none";
  }
}
export function dismissCloudVersionBanner() {
  setCloudVersionBannerDismissed(cloudRemoteVersionNotice);
  renderCloudVersionBanner();
}
export function publishCloudVersionIfNewer() {
  if (!fbDb || !cloudUser || isRealStaffAccount()) return;
  const cfg = getSavedCloudConfig();
  if (!cfg) return;
  const storeId = getCloudStoreId(cfg);
  const vRef = fbDb.ref(`stores/${storeId}/appVersion`);
  vRef.transaction(cur => {
    if (cur && cur.version && compareVersionStrings(cur.version, getAppVersion()) >= 0) return;
    return { version: getAppVersion(), updatedAt: getCloudServerTimestamp(), updatedBy: cloudUser.email || "manager" };
  }).catch(() => {});
}

// ghi nhận số bản mới thấy được (từ Cloud hoặc từ trang web) — chỉ nâng lên, không hạ xuống.
export function noteRemoteAppVersion(ver) {
  const v = String(ver || "").trim();
  if (!v) return;
  if (!cloudRemoteVersionNotice || compareVersionStrings(v, cloudRemoteVersionNotice) > 0) setCloudRemoteVersionNotice(v);
}
