// Phần 2 của 05-login-gate-signout.js (V22.0: tách để mỗi file dưới 450 dòng code). File này chỉ import từ file gốc, file gốc không import ngược lại.
import { AUTH_STORAGE_KEY, CLOUD_ROLES_STORAGE_KEY, CLOUD_VERIFIED_UID_KEY, CUSTOM_DEPOSITORS_STORAGE_KEY, HNI_GATEWAY_PUBLIC_KEY, LOCAL_STORAGE_META_KEY, PENDING_DIRTY_META_MONTHS_KEY, PENDING_MONTH_PRUNES_KEY, PENDING_MONTH_RESETS_KEY, PENDING_RESET_META_BASE_KEY, RECENTLY_RESET_META_BASE_KEY, REPORT_LOCK_STORAGE_KEY, SNAPSHOT_TS_KEY, STAFF_AUTH_STORAGE_KEY, STORAGE_KEY } from "../pure/app-keys.js";
import { activeStaffSlipCtx, autoUpdateBlockedVer } from "../state/print-export-storage.js";
import { getAppVersion, idbClearAllRecords } from "../core/01-core-dialogs-state.js";
import { invalidatePerfCaches } from "../core/01-core-dialogs-state-p2.js";
import { applyCloudRoleBodyClass, renderActAsBanner } from "../undo-auth-admin/07-act-as-staff.js";
import { lockManagerSessionNow } from "../undo-auth-admin/07-act-as-staff-p2.js";
import { isPinnedPersonalStaffAccount, isRealStaffAccount, lockStaffSelfEditNow } from "../undo-auth-admin/06-staff-code-unlock.js";
import { clearSessionLoginPwForAlias, stopAccountWatchers } from "../undo-auth-admin/02-roles-login-session.js";
import { stopActiveDevicesWatcher, stopDeviceStatusReporter } from "../undo-auth-admin/03-device-presence.js";
import { stopLateSubmitWatcher } from "../undo-auth-admin/04-late-submits-audit-backup.js";
import { checkForNewVersionNow } from "../core/ports.js";
import { escXml, showQuickToast } from "../core/ui-toast.js";
import { closeChunkModal } from "../core/chunk-loader.js";
import { resetConflictLoaderState } from "./12-conflict-history.js";
import { invalidateAuthConfigCache } from "../print-export-storage/05-file-password.js";
import { getCloudStoreId, getSavedCloudConfig } from "./02-firebase-sdk-session.js";
import { pushDirtyChangesToCloud } from "./11-push-dirty.js";
import { auditLogCachedRows, managerActAsStaffSlot, managerPreviewStaffMode, previewSavedRealDbJson, previewSavedRedoStack, previewSavedUndoStack, setAuditLogCachedRows, setCloudAccountLocked, setCloudServerRole, setCloudServerRoleChecked, setCloudStaffPinnedSlot, setCloudStaffPinnedSlotKnown, setManagerActAsStaffSlot, setManagerPreviewStaffMode, setPreviewDeferredCloudPull, setPreviewSavedNav, setPreviewSavedRealDbJson, setPreviewSavedRedoStack, setPreviewSavedUndoStack, setRedoHistoryStack, setUndoHistoryStack } from "../state/undo-auth-admin.js";
import { clearCloudProjWriteCache } from "./07-staff-projections.js";
import { clearPersistedCloudBaseMap } from "./03-conflict-backup.js";
import { setCloudModalMsg } from "./15-cloud-modal-ui.js";
import { updateCloudStatusUI } from "./15-cloud-modal-ui-p2.js";
import { cloudAuthAttemptSeq, cloudForceOverwriteKeys, cloudHydratedFlushPending, cloudHydratingStaffSlots, cloudInFlightKeys, cloudPushInFlight, cloudPushNeedsRetry, cloudRecentlyResetMetaBases, cloudRemoteVersionNotice, cloudSoftForceKeys, cloudStaffSlotPushBackKeys, cloudSyncTimer, cloudUser, cloudVersionBannerDismissed, fbAuth, fbDb, setCloudActiveSlotHydratedOk, setCloudAuthAttemptSeq, setCloudBootBranchesChecked, setCloudConnected, setCloudLastSharedSyncedMap, setCloudLastSlotCommittedTsMap, setCloudLastSlotSyncedMap, setCloudLastSyncedMap, setCloudNextRetryAt, setCloudPermissionBlocked, setCloudPushNeedsRetry, setCloudReadDenied, setCloudRemoteDayPublicCache, setCloudRemoteDaySharedCache, setCloudRemoteDaySlotProjCache, setCloudRemoteDayStaffCache, setCloudRemoteVersionNotice, setCloudRetryBackoffMs, setCloudStaffSlotNeedsHydration, setCloudSyncTimer, setCloudUser, setCloudVersionBannerDismissed, setNoRoleWarned } from "../state/cloud-sync.js";
import { cloudPendingDirtyKeys, setDb } from "../state/core.js";
import { detachCloudListeners } from "./06-remote-apply.js";
import { getCloudServerTimestamp } from "./01-cloud-config-core.js";
import { renderApp, renderTabs } from "../render-views/02-render-views.js";
import { setHtml } from "../core/safe-html.js";
import { uiAlert, uiConfirm } from "../core/ui-dialogs.js";
import { lsKeys, lsRemove, swallow } from "../core/diag.js";
import { clearStoredCloudVerifiedUid, shouldRequireCloudLoginGate, showCloudLoginGate } from "./05-login-gate-signout.js";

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
/**
 * @param {any} [forceMsg]
 * @param {any} [opts]
 */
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
/**
 * @param {string} staffName
 */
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
/**
 * @param {any} vStr
 */
export function parseVersionNums(vStr) {
  const m = String(vStr || "").match(/(\d+)(?:\.(\d+))?(?:\.(\d+))?/);
  if (!m) return [0, 0, 0];
  return [parseInt(m[1], 10) || 0, parseInt(m[2], 10) || 0, parseInt(m[3], 10) || 0];
}
/**
 * @param {string} a
 * @param {string} b
 */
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
  vRef.transaction((/** @type {any} */ cur) => {
    if (cur && cur.version && compareVersionStrings(cur.version, getAppVersion()) >= 0) return;
    return { version: getAppVersion(), updatedAt: getCloudServerTimestamp(), updatedBy: cloudUser.email || "manager" };
  }).catch(() => {});
}
// ghi nhận số bản mới thấy được (từ Cloud hoặc từ trang web) — chỉ nâng lên, không hạ xuống.
/**
 * @param {string} ver
 */
export function noteRemoteAppVersion(ver) {
  const v = String(ver || "").trim();
  if (!v) return;
  if (!cloudRemoteVersionNotice || compareVersionStrings(v, cloudRemoteVersionNotice) > 0) setCloudRemoteVersionNotice(v);
}
