// V22.1: tách từ 10-pull-auth-p2.js để các module không còn vòng phụ thuộc (bỏ cổng core/ports.js).
// Gồm: onCloudAuthenticated
import { getMonthKey } from "../core/01-core-dialogs-state.js";
import { getCloudStoreId, getSavedCloudConfig } from "../core/cloud-config.js";
import { swallow } from "../core/diag.js";
import { isRealStaffAccount, isStaffCloudAccount } from "../core/session-role.js";
import { emitSignal } from "../core/signals.js";
import { callChunkFn } from "../core/chunk-loader.js";
import { resetStaffRescueSession, staffRescueItemsFor } from "../core/staff-rescue.js";
import { uiAlert } from "../core/ui-dialogs.js";
import { maybeAutoPruneOldMonthsOnBoot, refreshCloudMonthKeys, renderMonthBackupBanner } from "../print-export-storage/00-export-core-helpers.js";
import { hasMeaningfulData } from "../pure/day-has-data.js";
import { cloudBootBranchesChecked, cloudLastSyncedMap, cloudMergeHolds, fbAuth, fbDb } from "../state/cloud-sync.js";
import { markCloudBootBranchesUnchecked } from "../cloud-sync/05b-reset-on-signout.js";
import { noteCloudBootFailed, noteCloudBootLoaded, noteServerTimeOffset } from "../cloud-sync/05c-session-doors.js";
import { cloudAccountLocked, cloudAuthAttemptSeq, cloudManualSignInInProgress, cloudRoleFetchFailed, cloudServerRole, cloudUser, isCloudGateUnlocking, managerPreviewStaffMode, noRoleWarned, setCloudReadDenied, setCloudUser, setNoRoleWarned, setPreviewDeferredCloudPull } from "../state/session.js";
import { cloudPendingDirtyKeys, db } from "../state/core.js";
import { startAccountWatchers } from "./02-retry-cloud-role-fetch-if-needed.js";
import { checkMustChangePassword, stopAccountWatchers } from "./02-roles-login-session.js";
import { startActiveDevicesWatcher, startDeviceStatusReporter } from "../admin/03-device-presence.js";
import { startLateSubmitWatcher } from "../admin/04-late-submits-audit-backup.js";
import { fetchCloudServerRole } from "./05-admin-accounts-roles.js";
import { clearStoredCloudVerifiedUid, getCloudUidHelpText, getStoredCloudVerifiedEntry, isCloudOfflineUidVerified, setStoredCloudVerifiedUid, shouldRequireCloudLoginGate } from "../core/cloud-login-memo.js";
import { scheduleDriveDayCheck } from "../notify/09e-drive-day-update.js";
import { startNotifyQueueWatcher } from "../notify/09-gateway-notify-p2.js";
import { readPendingPruneMonths, readPendingResetMonths } from "../core/cloud-pending.js";
import { hasAnyCustomMetaOrDirtyStaff } from "../cloud-sync/01-has-month-custom-meta.js";
import { activateAppCheckOnInstance, enforcePersonalStaffSessionPersistence, isAppCheckEnforced } from "../cloud-sync/02-firebase-sdk-session.js";
import { loadPersistedCloudBaseMap } from "../cloud-sync/03-conflict-backup.js";
import { seedCloudFingerprintsFromLocal } from "../cloud-sync/03-persist-cloud-base-map.js";
import { signOutFirebaseCloud } from "./05-login-gate-signout-p2.js";
import { dropStaffViewLeftOnMachine, restoreManagerPartsOnMachine } from "./08-drop-staff-view.js";
import { publishCloudVersionIfNewer } from "../cloud-sync/05-app-version-notice.js";
import { showCloudLoginGate } from "./05-login-gate-signout.js";
import { detachCloudListeners } from "../cloud-sync/06-remote-apply.js";
import { backfillStaffProjectionsIfNeeded } from "../cloud-sync/07-staff-projections.js";
import { flushProjectionRetries } from "../cloud-sync/07c-projection-retry.js";
import { attachCloudConnectionWatchers, attachCloudRealtimeListeners } from "../cloud-sync/09-realtime-listeners.js";
import { applyCloudBranchesToLocal, showCloudNoRoleWarning } from "../cloud-sync/10-pull-auth-p2.js";
import { readCloudBootBranches } from "../cloud-sync/10-pull-auth.js";
import { setCloudModalMsg } from "../cloud-sync/15-cloud-modal-ui.js";
import { updateCloudStatusUI } from "../cloud-sync/15-update-cloud-status-ui.js";

// V22.5: máy này còn số tháng hiện tại của ĐÚNG tài khoản + ĐÚNG vai trò vừa được máy chủ xác nhận -> mở app được ngay.
/**
 * @param {string} storeId
 */
function canOpenWithLocalData(storeId) {
  const seen = getStoredCloudVerifiedEntry(storeId);
  const mk = getMonthKey();
  return !!(cloudServerRole && cloudUser && seen && seen.uid === cloudUser.uid && seen.role === cloudServerRole
    && db && db[mk] && hasMeaningfulData({ [mk]: db[mk] }));
}

/**
 * @param {string} storeId
 */
function startCloudSessionServices(storeId) {
  startAccountWatchers(storeId);
  try { startDeviceStatusReporter(storeId); startLateSubmitWatcher(storeId); startActiveDevicesWatcher(storeId); startNotifyQueueWatcher(storeId); } catch (e) { swallow(e, "10-pull-auth:510"); }
  checkMustChangePassword(storeId);
}

/**
 * Xác nhận quyền, tải & gộp số Cloud, bật đồng bộ. onReady (nếu có) được gọi 1 lần ngay khi mở app được,
 * có thể sớm hơn lúc hàm này xong: khi đó phần tải & gộp chạy tiếp ở nền và chưa đẩy gì lên Cloud (cloudMergeHolds).
 * @param {boolean} isInteractiveLogin
 * @param {{ onReady?: () => void }} [opts]
 */
export async function onCloudAuthenticated(isInteractiveLogin, opts) {
  const hold = {};
  cloudMergeHolds.add(hold);
  try {
    return await runCloudAuthenticated(isInteractiveLogin, hold, (opts && opts.onReady) || null);
  } finally {
    cloudMergeHolds.delete(hold);
  }
}

/**
 * @param {boolean} isInteractiveLogin
 * @param {object} hold
 * @param {(() => void) | null} onReady
 */
async function runCloudAuthenticated(isInteractiveLogin, hold, onReady) {
  if (!fbDb || !cloudUser) return { ok: false };
  const mySeq = cloudAuthAttemptSeq;
  const isStaleAuth = () => (mySeq !== cloudAuthAttemptSeq || !fbDb || !cloudUser);
  setCloudReadDenied(false);
  markCloudBootBranchesUnchecked();
  const cfg = getSavedCloudConfig();
  const storeId = getCloudStoreId(cfg);
  if (isAppCheckEnforced(cfg)) {
    try { await activateAppCheckOnInstance(cfg); } catch (e) { swallow(e, "10-pull-auth:443"); }
  }
  if (Object.keys(cloudLastSyncedMap || {}).length === 0) {
    loadPersistedCloudBaseMap();
  }
  const offsetReady = (async () => {
    await Promise.race([
      fbDb.ref(".info/serverTimeOffset").once("value").then((sn) => { noteServerTimeOffset(sn.val()); }),
      new Promise(r => setTimeout(r, 1200))
    ]);
  })().catch(e => { swallow(e, "10-pull-auth:453"); });
  await Promise.all([offsetReady, fetchCloudServerRole(storeId)]);
  if (isStaleAuth()) return { ok: false, aborted: true };
  // Đã kết nối xong -> xin mã App Check ở nền (chỉ khi Firebase chưa bắt buộc, xem isAppCheckEnforced)
  if (cfg && cfg.appCheckSiteKey && !isAppCheckEnforced(cfg)) {
    activateAppCheckOnInstance(cfg).catch(e => { swallow(e, "10-pull-auth:443"); });
  }
  if (cloudAccountLocked) {
    clearStoredCloudVerifiedUid();
    await signOutFirebaseCloud("⏸ Tài khoản này đang bị ADMIN TẠM KHÓA.\nLiên hệ Admin để mở lại.");
    if (shouldRequireCloudLoginGate()) showCloudLoginGate(false, "⏸ Tài khoản này đang bị ADMIN TẠM KHÓA. Liên hệ Admin để mở lại.");
    return { ok: false, locked: true };
  }
  try { await enforcePersonalStaffSessionPersistence(); } catch (e) { swallow(e, "10-pull-auth:463"); }
  if (isStaleAuth()) return { ok: false, aborted: true };

  if (!dropStaffViewLeftOnMachine(storeId)) restoreManagerPartsOnMachine();
  const openedEarly = !!(onReady && !cloudRoleFetchFailed && canOpenWithLocalData(storeId));
  if (openedEarly) {
    startCloudSessionServices(storeId);
    attachCloudConnectionWatchers(); // nút Cloud báo đúng trạng thái kết nối trong lúc tải nền
    onReady();
  }

  /** @type {Record<string, unknown>} */
  let branches = { security: null, securityPublic: null, months: null, monthsDenied: false, anyCloudMonth: false };
  let branchesDenied = false;
  let branchesError = null;
  try {
    branches = await readCloudBootBranches(storeId);
    if (isStaleAuth()) return { ok: false, aborted: true };
    noteCloudBootLoaded();
    branchesDenied = !!branches.monthsDenied;
  } catch (bErr) {
    if (isStaleAuth()) return { ok: false, aborted: true };
    if (/permission_denied/i.test(String(bErr && bErr.message ? bErr.message : bErr || ""))) {
      setCloudReadDenied(true);
      noteCloudBootFailed(true);
      branchesDenied = true;
    } else {
      console.warn("readCloudStoreBranches offline/error:", bErr);
      noteCloudBootFailed(false);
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
      showCloudLoginGate(false, `⛔ Tài khoản chưa được Admin cấp quyền. Gửi mã UID này cho Admin: ${uidTxt}`);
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
  if (!openedEarly) startCloudSessionServices(storeId);
  if (!cloudServerRole && !cloudRoleFetchFailed && !noRoleWarned) {
    setNoRoleWarned(true);
    setTimeout(() => {
      try {
        uiAlert("⚠️ TÀI KHOẢN CHƯA ĐƯỢC CẤP QUYỀN THEO UID\n\nTài khoản đang tạm chạy chế độ NHÂN VIÊN QUẦY (quyền thấp nhất).\n\n" + getCloudUidHelpText() + "\n\nNhớ dán Rules mới nhất (Admin: Phân quyền → 📋 Copy Rules Firebase) để Firebase thật sự chặn tài khoản lạ.");
      } catch (e) { swallow(e, "10-pull-auth:517"); }
    }, 300);
  }
  const isStaffRole = isStaffCloudAccount();
  const pendingPrunes = (!isStaffRole) ? readPendingPruneMonths() : [];
  const pendingResets = (!isStaffRole) ? readPendingResetMonths() : [];
  const localHasData = hasMeaningfulData(db) || (!isStaffRole && hasAnyCustomMetaOrDirtyStaff(db));

  // KHÔNG còn hỏi "OK = tải / Cancel = ĐẨY GHI ĐÈ Cloud" (bấm nhầm Cancel từng làm mất số liệu máy khác).
  // Luôn GỘP 3 chiều từng ô: số liệu Cloud mới + số liệu chưa đồng bộ trên máy này đều được giữ lại.
  if (managerPreviewStaffMode) setPreviewDeferredCloudPull(true); // vừa vào Xem thử NV trong lúc tải nền: để dành, thoát ra tự tải
  else applyCloudBranchesToLocal(branches, { background: !!onReady && hasMeaningfulData(db) && (isCloudGateUnlocking || !document.body.classList.contains("cloud-gate-locked")) });
  cloudMergeHolds.delete(hold); // gộp xong: từ đây được đẩy số lên Cloud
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
  setTimeout(() => { refreshCloudMonthKeys(); renderMonthBackupBanner(); scheduleDriveDayCheck(); }, 3000);
  if (!isRealStaffAccount() && !managerPreviewStaffMode) {
    setTimeout(() => { backfillStaffProjectionsIfNeeded(storeId).then(() => flushProjectionRetries(storeId)).catch(e => swallow(e, "10-on-cloud-authenticated:proj")); }, 1800);
  }
  setTimeout(() => { try { maybeAutoPruneOldMonthsOnBoot(); } catch (e) { swallow(e, "10-pull-auth:547"); } }, 15000);
  if (localNeedsPushAfterMerge || pendingResets.length > 0 || pendingPrunes.length > 0) {
    // Đẩy những ô còn khác bản gốc Cloud bằng Transaction gộp 3 chiều (NV quầy chỉ đẩy đúng cột của mình)
    cloudPendingDirtyKeys.add("__ALL__");
    emitSignal("cloudPushSoon");
  }
  resetStaffRescueSession();
  if (isRealStaffAccount() && staffRescueItemsFor(cloudUser.email).length) {
    callChunkFn("admin", "offerStaffRescue")?.catch?.((/** @type {unknown} */ e) => swallow(e, "10-on-cloud-authenticated:rescue"));
  }
  return { ok: true };
}
