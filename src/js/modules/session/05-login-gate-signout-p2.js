// Phần 2 của 05-login-gate-signout.js (V22.0: tách để mỗi file dưới 450 dòng code). File này chỉ import từ file gốc, file gốc không import ngược lại.
import { invalidatePerfCaches } from "../core/01-core-dialogs-state-p2.js";
import { idbClearAllRecords } from "../core/01-core-dialogs-state.js";
import { closeChunkModal } from "../core/chunk-loader.js";
import { lsKeys, lsRemove, swallow } from "../core/diag.js";
import { setHtml } from "../core/safe-html.js";
import { isPinnedPersonalStaffAccount, isRealStaffAccount } from "../core/session-role.js";
import { emitSignal } from "../core/signals.js";
import { stashUnsentStaffWork } from "../core/staff-rescue.js";
import { countUnsyncedDaysThisMonth } from "../core/staff-pending.js";
import { uiAlert, uiConfirm } from "../core/ui-dialogs.js";
import { showQuickToast } from "../core/ui-toast.js";
import { invalidateAuthConfigCache } from "../app-lock/05-file-password.js";
import { AUTH_STORAGE_KEY, CLOUD_ROLES_STORAGE_KEY, CLOUD_VERIFIED_UID_KEY, CUSTOM_DEPOSITORS_STORAGE_KEY, HNI_GATEWAY_PUBLIC_KEY, LOCAL_STAFF_VIEW_KEY, LOCAL_STORAGE_META_KEY, PENDING_DAY_LOCKS_KEY, PENDING_DIRTY_META_MONTHS_KEY, PENDING_MONTH_PRUNES_KEY, PENDING_MONTH_RESETS_KEY, PENDING_RESET_META_BASE_KEY, RECENTLY_RESET_META_BASE_KEY, REPORT_LOCK_STORAGE_KEY, SNAPSHOT_TS_KEY, STAFF_AUTH_STORAGE_KEY, STORAGE_KEY } from "../pure/app-keys.js";
import { cloudInFlightKeys, cloudPushInFlight, cloudPushNeedsRetry, fbAuth, fbDb } from "../state/cloud-sync.js";
import { cloudAuthAttemptSeq, cloudUser, managerActAsStaffSlot, managerPreviewStaffMode, previewSavedRealDbJson, previewSavedRedoStack, previewSavedUndoStack, setCloudAccountLocked, setCloudAuthAttemptSeq, setCloudReadDenied, setCloudServerRole, setCloudServerRoleChecked, setCloudStaffPinnedSlot, setCloudStaffPinnedSlotKnown, setCloudUser, setManagerActAsStaffSlot, setManagerPreviewStaffMode, setNoRoleWarned, setPreviewDeferredCloudPull, setPreviewSavedNav, setPreviewSavedRealDbJson, setPreviewSavedRedoStack, setPreviewSavedUndoStack } from "../state/session.js";
import { cloudPendingDirtyKeys, setDb } from "../state/core.js";
import { activeStaffSlipCtx } from "../state/print-export-storage.js";
import { auditLogCachedRows, setAuditLogCachedRows } from "../state/admin.js";
import { setRedoHistoryStack, setUndoHistoryStack } from "../state/undo.js";
import { clearSessionLoginPwForAlias, stopAccountWatchers } from "./02-roles-login-session.js";
import { stopActiveDevicesWatcher, stopDeviceStatusReporter } from "../admin/03-device-presence.js";
import { stopLateSubmitWatcher } from "../admin/04-late-submits-audit-backup.js";
import { lockStaffSelfEditNow } from "./06-staff-code-unlock.js";
import { applyCloudRoleBodyClass } from "../cloud-sync/04-cloud-role-class.js";
import { renderActAsBanner } from "./07-act-as-staff-mode.js";
import { lockManagerSessionNow } from "./07-lock-manager-session-now.js";
import { clearPersistedCloudBaseMap } from "../cloud-sync/03-persist-cloud-base-map.js";
import { showCloudLoginGate } from "./05-login-gate-signout.js";
import { clearStoredCloudVerifiedUid, shouldRequireCloudLoginGate } from "../core/cloud-login-memo.js";
import { detachCloudListeners } from "../cloud-sync/06-remote-apply.js";
import { clearCloudSyncMemory, dropCloudProjectionCaches, resetCloudConnectionFlags } from "../cloud-sync/05b-reset-on-signout.js";
import { cancelScheduledCloudPush } from "../cloud-sync/11-cancel-scheduled-cloud-push.js";
import { resetConflictLoaderState } from "../cloud-sync/12-conflict-history.js";
import { setCloudModalMsg } from "../cloud-sync/15-cloud-modal-ui.js";

export function clearWebBrowserCacheOnSignOut() {
  // Trên trang Web công khai (Netlify): xóa sạch toàn bộ cache dữ liệu, bảo mật & phân quyền khi đăng xuất
  // để người dùng kế tiếp trên cùng trình duyệt không thể xem lại dữ liệu hay dính quyền cũ!
  if (!shouldRequireCloudLoginGate()) return;
  clearSessionLoginPwForAlias();
  setDb({});
  invalidatePerfCaches();
  invalidateAuthConfigCache();
  setCloudStaffPinnedSlot(null);
  setCloudStaffPinnedSlotKnown(false);
  clearCloudSyncMemory();
  cloudPendingDirtyKeys.clear();
  setUndoHistoryStack([]);
  setRedoHistoryStack([]);
  if (typeof auditLogCachedRows !== "undefined") setAuditLogCachedRows([]);
  document.body.classList.remove("role-staff-account", "role-region-account", "cloud-nonregion", "cloud-nonregion-strict");
  try {
    [
      STORAGE_KEY, LOCAL_STAFF_VIEW_KEY, SNAPSHOT_TS_KEY, AUTH_STORAGE_KEY, STAFF_AUTH_STORAGE_KEY,
      REPORT_LOCK_STORAGE_KEY, CUSTOM_DEPOSITORS_STORAGE_KEY, CLOUD_ROLES_STORAGE_KEY,
      "hni23_cloud_conflict_backups_v1", "hni23_meta_pseudo_base_v1", "hni23_staff_pending_slots_v1",
      "hni23_toroi_presets_v1", "hni23_cloud_usage_v1", "hni23_mgr_self_replock_v1", PENDING_DAY_LOCKS_KEY,
      PENDING_MONTH_RESETS_KEY, PENDING_MONTH_PRUNES_KEY, PENDING_RESET_META_BASE_KEY, RECENTLY_RESET_META_BASE_KEY, PENDING_DIRTY_META_MONTHS_KEY, CLOUD_VERIFIED_UID_KEY
    ].forEach(k => lsRemove(k));
    lsKeys().forEach(k => {
      if (k.indexOf("hni_todo_seen_") === 0 || k.indexOf("hni23_shared_pull_") === 0) {
        lsRemove(k);
      }
    });
    lsRemove(LOCAL_STORAGE_META_KEY);
    lsRemove(HNI_GATEWAY_PUBLIC_KEY);
    clearPersistedCloudBaseMap();
    if (typeof indexedDB !== "undefined" && indexedDB) {
      idbClearAllRecords().catch(() => {});
    }
  } catch (e) { swallow(e, "05-login-gate-signout:409"); }
  const appEl = document.getElementById("app");
  if (appEl) setHtml(appEl, "");
  const tabsEl = document.getElementById("tabsBar");
  if (tabsEl) setHtml(tabsEl, "");
}
// V27.3: tải toàn bộ số trên máy về thành file trước khi đăng xuất xóa máy. Không tải được thì hỏi lại, không tự xóa.
async function saveUnsentToFile() {
  try {
    const stamp = new Date().toISOString().slice(0, 19).replace(/[:T]/g, "-");
    if (emitSignal("saveLocalCopy", `So_Chua_Gui_Cloud_${stamp}.json`) !== true) throw new Error("NO_LOCAL_COPY");
    return true;
  } catch (e) {
    swallow(e, "05-login-gate-signout:unsent-file");
    return await uiConfirm("✖ Không tải được file sao lưu các số chưa gửi. Đăng xuất bây giờ sẽ MẤT các số này.\n\nVẫn ĐĂNG XUẤT?", { okLabel: "Vẫn đăng xuất", cancelLabel: "Ở lại chờ gửi" });
  }
}
/**
 * @param {string} [forceMsg]
 * @param {{ abortIfUnsynced?: boolean, clearLoginEmail?: boolean, silent?: boolean, skipFlush?: boolean, toastMsg?: string }} [opts]
 */
export async function signOutFirebaseCloud(forceMsg, opts) {
  const o = (opts && typeof opts === "object") ? opts : {};
  const doSignOut = async () => {
    // Bị đăng xuất từ xa thì Cloud đã chặn ghi, gửi thêm chỉ bị từ chối: bỏ qua lượt gửi cuối (số chưa gửi đã được cất ở trên).
    if (!o.skipFlush && !forceMsg) {
      cancelScheduledCloudPush();
      if (fbDb && cloudUser && !managerPreviewStaffMode) {
        // nếu đang có lượt gửi dở (transaction) → chờ tối đa ~8s cho xong rồi mới flush lượt cuối, tránh đăng xuất cắt ngang.
        try {
          const waitUntil = Date.now() + 8000;
          while (cloudPushInFlight && Date.now() < waitUntil) await new Promise(r => setTimeout(r, 200));
        } catch (e) { swallow(e, "05-login-gate-signout:426"); }
        try {
          await Promise.race([emitSignal("cloudPushNow", true), new Promise(r => setTimeout(r, 4500))]);
        } catch (e) { swallow(e, "05-login-gate-signout:429"); }
      }
      // V18.3: người dùng tự bấm đăng xuất mà vẫn còn số chưa gửi được -> hỏi lại, mặc định là KHÔNG đăng xuất.
      if (!o.abortIfUnsynced && fbDb && cloudUser && (cloudPendingDirtyKeys.size > 0 || cloudPushNeedsRetry || cloudInFlightKeys.size > 0)) {
        const nPend = cloudPendingDirtyKeys.has("__ALL__") ? 1 : Math.max(1, cloudPendingDirtyKeys.size);
        // V27.3: trang Web xóa dữ liệu trên máy khi đăng xuất: nói đúng điều đó, và tải số chưa gửi của Quản lý về thành file trước khi xóa.
        const willWipe = shouldRequireCloudLoginGate();
        const isStaff = isRealStaffAccount();
        const fate = !willWipe ? "số vẫn nằm trên máy này, đăng nhập lại để gửi tiếp"
          : (isStaff ? "app giữ lại phần bạn nhập trên máy này, đăng nhập lại đúng tài khoản này để đưa số trở lại bảng"
            : "app XÓA dữ liệu trên máy này. App sẽ tải về 1 file sao lưu có các số chưa gửi, nạp lại bằng Khôi phục dữ liệu (.json)");
        const goOut = await uiConfirm(`⚠️ Còn ${nPend} thay đổi CHƯA gửi lên Cloud (mạng chậm hoặc mất mạng).\n\nĐăng xuất bây giờ thì máy khác chưa thấy các số này; ${fate}.\n\nVẫn ĐĂNG XUẤT?`, { okLabel: "Vẫn đăng xuất", cancelLabel: "Ở lại chờ gửi" });
        if (!goOut) { try { emitSignal("cloudStatus"); } catch (e) { swallow(e, "05-login-gate-signout:435"); } return false; }
        if (willWipe && !isStaff && !managerPreviewStaffMode && !(await saveUnsentToFile())) return false;
      }
      if (o.abortIfUnsynced && fbDb && cloudUser && (cloudPendingDirtyKeys.size > 0 || cloudPushNeedsRetry || cloudPushInFlight || cloudInFlightKeys.size > 0)) {
        try { emitSignal("renderTabs"); emitSignal("render"); emitSignal("cloudStatus"); } catch (e) { swallow(e, "05-login-gate-signout:438"); }
        showQuickToast("⚠️ Mạng đang gián đoạn — giữ phiên để tự gửi nốt số chốt lên Cloud!");
        try {
          uiAlert("⚠️ Đã in phiếu nhưng mạng Internet đang gián đoạn nên trạng thái chốt tiền chưa kịp đồng bộ lên Cloud.\n\nHệ thống tạm giữ đăng nhập để tự gửi nốt ngay khi có mạng lại.");
        } catch (e) { swallow(e, "05-login-gate-signout:442"); }
        return false;
      }
    }
    if (!forceMsg) stashUnsentStaffWork({ skipDenied: true });
    setCloudAuthAttemptSeq(cloudAuthAttemptSeq + 1);
    clearSessionLoginPwForAlias();
    resetConflictLoaderState();
    clearStoredCloudVerifiedUid();
    detachCloudListeners();
    stopAccountWatchers();
    try {
      stopActiveDevicesWatcher();
      stopLateSubmitWatcher();
      await Promise.race([Promise.resolve(stopDeviceStatusReporter()), new Promise(r => setTimeout(r, 1200))]);
    } catch (e) { swallow(e, "05-login-gate-signout:456"); }
    try {
      if (fbAuth) await fbAuth.signOut();
    } catch (e) { swallow(e, "05-login-gate-signout:459"); }
    // bản chiếu công khai theo ngày thuộc phiên cũ — bỏ đi để tài khoản kế tiếp không thấy dữ liệu chiếu cũ
    try {
      dropCloudProjectionCaches();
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
      try { renderActAsBanner(); } catch (e) { swallow(e, "05-login-gate-signout:484"); }
    }
    setCloudUser(null);
    resetCloudConnectionFlags();
    setCloudServerRole(null);
    setCloudServerRoleChecked(false);
    setCloudStaffPinnedSlot(null);
    setCloudStaffPinnedSlotKnown(false);
    setCloudAccountLocked(false);
    setCloudReadDenied(false);
    setNoRoleWarned(false);
    applyCloudRoleBodyClass();
    emitSignal("cloudStatus");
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
      try { emitSignal("renderTabs"); emitSignal("render"); } catch (e) { swallow(e, "05-login-gate-signout:510"); }
      showQuickToast(o.toastMsg || "🔒 Đã đăng xuất khỏi Firebase Cloud!");
    }
    return true;
  };
  const msg = isRealStaffAccount()
    ? "Đăng xuất khỏi tài khoản Nhân viên quầy?"
    : "Đăng xuất khỏi tài khoản Firebase Cloud?";
  if (typeof forceMsg === "string" && forceMsg) {
    const kept = isRealStaffAccount() ? stashUnsentStaffWork() : 0;
    const lost = !kept && !isRealStaffAccount() && countUnsyncedDaysThisMonth().length > 0;
    const ok = await doSignOut();
    const tail = kept ? `\n\n💾 Có ${kept} ngày bạn nhập CHƯA gửi được. App đã giữ lại trên máy này: đăng nhập lại đúng tài khoản này, trên máy này, để đưa số trở lại bảng.`
      : (lost ? "\n\n⚠️ Máy này còn thay đổi CHƯA gửi được lên Cloud. Đăng nhập lại rồi kiểm tra số vừa sửa." : "");
    try { uiAlert(forceMsg + tail); } catch (e) { swallow(e, "05-login-gate-signout:520"); }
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
  if (!isPinnedPersonalStaffAccount()) return false;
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
