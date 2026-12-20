// V22.1: tách từ 10-pull-auth-p2.js để các module không còn vòng phụ thuộc (bỏ cổng core/ports.js).
// Gồm: onCloudAuthenticated
import { getCloudStoreId, getSavedCloudConfig } from "../core/cloud-config.js";
import { swallow } from "../core/diag.js";
import { isRealStaffAccount, isStaffCloudAccount } from "../core/session-role.js";
import { emitSignal } from "../core/signals.js";
import { uiAlert } from "../core/ui-dialogs.js";
import { maybeAutoPruneOldMonthsOnBoot, refreshCloudMonthKeys, renderMonthBackupBanner } from "../print-export-storage/00-export-core-helpers.js";
import { hasMeaningfulData } from "../print-export-storage/07-folder-sync-portable.js";
import { cloudAuthAttemptSeq, cloudBootBranchesChecked, cloudLastSyncedMap, cloudManualSignInInProgress, cloudUser, fbAuth, fbDb, noRoleWarned, setCloudBootBranchesChecked, setCloudReadDenied, setCloudServerTimeOffsetMs, setCloudStaffSlotNeedsHydration, setCloudUser, setNoRoleWarned } from "../state/cloud-sync.js";
import { cloudPendingDirtyKeys, db } from "../state/core.js";
import { cloudAccountLocked, cloudRoleFetchFailed, cloudServerRole, managerPreviewStaffMode } from "../state/undo-auth-admin.js";
import { startAccountWatchers } from "../undo-auth-admin/02-retry-cloud-role-fetch-if-needed.js";
import { checkMustChangePassword, stopAccountWatchers } from "../undo-auth-admin/02-roles-login-session.js";
import { startActiveDevicesWatcher, startDeviceStatusReporter } from "../undo-auth-admin/03-device-presence.js";
import { startLateSubmitWatcher } from "../undo-auth-admin/04-late-submits-audit-backup.js";
import { fetchCloudServerRole, getCloudUidHelpText } from "../undo-auth-admin/05-admin-accounts-roles.js";
import { startNotifyQueueWatcher } from "../undo-auth-admin/09-gateway-notify-p2.js";
import { readPendingPruneMonths, readPendingResetMonths } from "./01-cloud-config-core.js";
import { hasAnyCustomMetaOrDirtyStaff } from "./01-has-month-custom-meta.js";
import { activateAppCheckOnInstance, enforcePersonalStaffSessionPersistence } from "./02-firebase-sdk-session.js";
import { loadPersistedCloudBaseMap } from "./03-conflict-backup.js";
import { seedCloudFingerprintsFromLocal } from "./03-persist-cloud-base-map.js";
import { publishCloudVersionIfNewer, signOutFirebaseCloud } from "./05-login-gate-signout-p2.js";
import { clearStoredCloudVerifiedUid, isCloudOfflineUidVerified, setStoredCloudVerifiedUid, shouldRequireCloudLoginGate, showCloudLoginGate } from "./05-login-gate-signout.js";
import { detachCloudListeners } from "./06-remote-apply.js";
import { backfillStaffProjectionsIfNeeded } from "./07-staff-projections.js";
import { attachCloudRealtimeListeners } from "./09-realtime-listeners.js";
import { applyCloudBranchesToLocal, showCloudNoRoleWarning } from "./10-pull-auth-p2.js";
import { readCloudStoreBranches } from "./10-pull-auth.js";
import { setCloudModalMsg } from "./15-cloud-modal-ui.js";
import { updateCloudStatusUI } from "./15-update-cloud-status-ui.js";

/**
 * @param {boolean} isInteractiveLogin
 */
export async function onCloudAuthenticated(isInteractiveLogin) {
  if (!fbDb || !cloudUser) return { ok: false };
  const mySeq = cloudAuthAttemptSeq;
  const isStaleAuth = () => (mySeq !== cloudAuthAttemptSeq || !fbDb || !cloudUser);
  setCloudReadDenied(false);
  setCloudBootBranchesChecked(false);
  const cfg = getSavedCloudConfig();
  const storeId = getCloudStoreId(cfg);
  if (cfg && cfg.appCheckSiteKey) {
    try { await activateAppCheckOnInstance(cfg); } catch (e) { swallow(e, "10-pull-auth:443"); }
  }
  if (Object.keys(cloudLastSyncedMap || {}).length === 0) {
    loadPersistedCloudBaseMap();
  }
  try {
    await Promise.race([
      fbDb.ref(".info/serverTimeOffset").once("value").then((/** @type {any} */ sn) => { setCloudServerTimeOffsetMs(Number(sn.val()) || 0); }),
      new Promise(r => setTimeout(r, 1200))
    ]);
  } catch (e) { swallow(e, "10-pull-auth:453"); }
  if (isStaleAuth()) return { ok: false, aborted: true };
  await fetchCloudServerRole(storeId);
  if (isStaleAuth()) return { ok: false, aborted: true };
  if (cloudAccountLocked) {
    clearStoredCloudVerifiedUid();
    await signOutFirebaseCloud("⏸ Tài khoản này đang bị ADMIN TẠM KHÓA.\nLiên hệ Admin để mở lại.");
    if (shouldRequireCloudLoginGate()) showCloudLoginGate(false, "⏸ Tài khoản này đang bị ADMIN TẠM KHÓA. Liên hệ Admin để mở lại.");
    return { ok: false, locked: true };
  }
  try { await enforcePersonalStaffSessionPersistence(); } catch (e) { swallow(e, "10-pull-auth:463"); }
  if (isStaleAuth()) return { ok: false, aborted: true };

  /** @type {Record<string, any>} */
  let branches = { security: null, securityPublic: null, months: null, monthsDenied: false, anyCloudMonth: false };
  let branchesDenied = false;
  let branchesError = null;
  try {
    branches = await readCloudStoreBranches(storeId, { recentOnly: true });
    if (isStaleAuth()) return { ok: false, aborted: true };
    setCloudBootBranchesChecked(true);
    setCloudStaffSlotNeedsHydration(false);
    branchesDenied = !!branches.monthsDenied;
  } catch (bErr) {
    if (isStaleAuth()) return { ok: false, aborted: true };
    setCloudBootBranchesChecked(false);
    if (/permission_denied/i.test(String(bErr && bErr.message ? bErr.message : bErr || ""))) {
      setCloudReadDenied(true);
      setCloudBootBranchesChecked(true);
      branchesDenied = true;
    } else {
      console.warn("readCloudStoreBranches offline/error:", bErr);
      setCloudStaffSlotNeedsHydration(true);
      branchesError = bErr;
    }
  }
  if (branchesDenied) {
    clearStoredCloudVerifiedUid();
    const uidTxt = (cloudUser && cloudUser.uid) ? cloudUser.uid : "";
    if (shouldRequireCloudLoginGate()) {
      try { if (fbAuth) await fbAuth.signOut(); } catch (e) { swallow(e, "10-pull-auth:492"); }
      detachCloudListeners();
      stopAccountWatchers();
      setCloudUser(null);
      showCloudLoginGate(false, `⛔ Tài khoản chưa được Quản lý cấp quyền trên Firebase. Gửi mã UID này cho Quản lý: ${uidTxt}`);
    } else {
      showCloudNoRoleWarning();
      updateCloudStatusUI();
    }
    return { ok: false, denied: true, uid: uidTxt };
  }
  if (branchesError && !cloudServerRole && (!cloudRoleFetchFailed || !isCloudOfflineUidVerified(storeId) || cloudManualSignInInProgress)) {
    return { ok: false, error: branchesError };
  }
  if (cloudServerRole || (cloudBootBranchesChecked && !branchesDenied && !cloudRoleFetchFailed)) {
    setStoredCloudVerifiedUid(cloudUser.uid, storeId, cloudServerRole || "");
  }
  startAccountWatchers(storeId);
  try { startDeviceStatusReporter(storeId); startLateSubmitWatcher(storeId); if (typeof startActiveDevicesWatcher === "function") startActiveDevicesWatcher(storeId); if (typeof startNotifyQueueWatcher === "function") startNotifyQueueWatcher(storeId); } catch (e) { swallow(e, "10-pull-auth:510"); }
  checkMustChangePassword(storeId);
  if (!cloudServerRole && !cloudRoleFetchFailed && !noRoleWarned) {
    setNoRoleWarned(true);
    setTimeout(() => {
      try {
        uiAlert("⚠️ TÀI KHOẢN CHƯA ĐƯỢC CẤP QUYỀN THEO UID\n\nTài khoản đang tạm chạy chế độ NHÂN VIÊN QUẦY (quyền thấp nhất).\n\n" + getCloudUidHelpText() + "\n\nNhớ dán Rules mới nhất (Admin: Phân quyền → 📋 Copy Rules Firebase) để Firebase thật sự chặn tài khoản lạ.");
      } catch (e) { swallow(e, "10-pull-auth:517"); }
    }, 300);
  }
  const isStaffRole = isStaffCloudAccount();
  const pendingPrunes = (!isStaffRole && typeof readPendingPruneMonths === "function") ? readPendingPruneMonths() : [];
  const pendingResets = (!isStaffRole && typeof readPendingResetMonths === "function") ? readPendingResetMonths() : [];
  const localHasData = hasMeaningfulData(db) || (!isStaffRole && hasAnyCustomMetaOrDirtyStaff(db));

  // KHÔNG còn hỏi "OK = tải / Cancel = ĐẨY GHI ĐÈ Cloud" (bấm nhầm Cancel từng làm mất số liệu máy khác).
  // Luôn GỘP 3 chiều từng ô: số liệu Cloud mới + số liệu chưa đồng bộ trên máy này đều được giữ lại.
  applyCloudBranchesToLocal(branches);
  const localNeedsPushAfterMerge = hasMeaningfulData(db) || (!isStaffRole && hasAnyCustomMetaOrDirtyStaff(db));
  if (!branches.anyCloudMonth && !localHasData && !localNeedsPushAfterMerge && !pendingPrunes.length && !pendingResets.length) {
    seedCloudFingerprintsFromLocal();
  }
  if (isStaffRole) {
    setCloudModalMsg("✅ Đã đăng nhập chế độ Nhân viên quầy & đồng bộ dữ liệu mới nhất từ Cloud!", false);
  } else if (isInteractiveLogin) {
    setCloudModalMsg(branches.anyCloudMonth
      ? "✅ Đã gộp dữ liệu Cloud với máy này & bật đồng bộ thời gian thực!"
      : "✅ Đã bật đồng bộ — dữ liệu máy này sẽ được đẩy lên Cloud!", false);
  }

  attachCloudRealtimeListeners();
  publishCloudVersionIfNewer();
  updateCloudStatusUI();
  setTimeout(() => { refreshCloudMonthKeys(); renderMonthBackupBanner(); }, 3000);
  if (!isRealStaffAccount() && !managerPreviewStaffMode && typeof backfillStaffProjectionsIfNeeded === "function") {
    setTimeout(() => { backfillStaffProjectionsIfNeeded(storeId).catch(() => {}); }, 1800);
  }
  setTimeout(() => { try { if (typeof maybeAutoPruneOldMonthsOnBoot === "function") maybeAutoPruneOldMonthsOnBoot(); } catch (e) { swallow(e, "10-pull-auth:547"); } }, 15000);
  if (localNeedsPushAfterMerge || pendingResets.length > 0 || pendingPrunes.length > 0) {
    // Đẩy những ô còn khác bản gốc Cloud bằng Transaction gộp 3 chiều (NV quầy chỉ đẩy đúng cột của mình)
    cloudPendingDirtyKeys.add("__ALL__");
    emitSignal("cloudPushSoon");
  }
  return { ok: true };
}
