// Phần 2 của 14-push-manager-day-boot.js (V22.0: tách để mỗi file dưới 450 dòng code). File này chỉ import từ file gốc, file gốc không import ngược lại.
import { persistDbToLocalStorage } from "../core/01-core-dialogs-state-p2.js";
import { getCloudAppCheckSiteKey, getSavedCloudConfig } from "../core/cloud-config.js";
import { swallow } from "../core/diag.js";
import { showQuickToast } from "../core/ui-toast.js";
import { hasSingleDayMeaningfulData } from "../pure/day-has-data.js";
import { createEmptyDay } from "../pure/data-sanitize.js";
import { findDayCellConflicts, hasManagerBusinessDayDiff } from "../pure/sync-conflicts.js";
import { dayHasUnprunedHeavyDetails, extractDayForCloud, hasPostPruneReportDetails, stripDayHeavyDetails } from "../pure/sync-core.js";
import { mergeDayThreeWay } from "../pure/sync-merge.js";
import { cloudBootBranchesChecked, cloudDeniedKeys, cloudForceOverwriteKeys, cloudLastDayCommittedTsMap, cloudLastSyncedMap, cloudSoftForceKeys, fbAuth, fbAuthUnsubscribe, fbDb, setCloudPushNeedsRetry, setFbAuthUnsubscribe, needDb } from "../state/cloud-sync.js";
import { cloudAccountLocked, cloudAuthAttemptSeq, cloudManualSignInInProgress, cloudReadDenied, cloudRoleFetchFailed, cloudServerRole, cloudServerRoleChecked, cloudUser, isCloudGateUnlocking, managerPreviewStaffMode, setCloudAuthAttemptSeq, setCloudUser, setPreviewDeferredCloudPull } from "../state/session.js";
import { cloudPendingDirtyKeys, db } from "../state/core.js";
import { displayLoginName } from "../pure/login-name.js";
import { loginGatewayBase, stopAccountWatchers } from "../session/02-roles-login-session.js";
import { clearStaffPendingSlots } from "../core/staff-pending.js";
import { stashIfSessionDropped } from "../core/staff-rescue.js";
import { clearAllowPayloadMatchSelfDeletes } from "./01-cloud-config-core.js";
import { getCloudNowMs } from "../core/cloud-clock.js";
import { getFirebaseAppCheckToken } from "./02-firebase-sdk-session.js";
import { buildCloudDayNode, loadPersistedCloudBaseMap } from "./03-conflict-backup.js";
import { initFirebaseInstance, saveCloudConflictBackup } from "./03-persist-cloud-base-map.js";
import { clearWebBrowserCacheOnSignOut } from "../session/05-login-gate-signout-p2.js";
import { showCloudLoginGate, unlockCloudLoginGateSmooth } from "../session/05-login-gate-signout.js";
import { clearStoredCloudVerifiedUid, isCloudOfflineUidVerified, shouldRequireCloudLoginGate } from "../core/cloud-login-memo.js";
import { stampManagerMergedTimestamps } from "./06-remote-apply-p2.js";
import { detachCloudListeners } from "./06-remote-apply.js";
import { onCloudAuthenticated } from "./10-on-cloud-authenticated.js";
import { noteManagerDayCommitted, recordDayCellConflicts } from "./12-conflict-history.js";
import { dayPushAttemptGenMap, dayPushCommitGenMap, reconcileLocalDayAfterManagerPush, scheduleManagerDayPostCommitCleanups } from "./14-push-manager-day-boot.js";
import { updateCloudStatusUI } from "./15-update-cloud-status-ui.js";

// Bước 3a (Quản lý / Admin): đẩy 1 ngày đầy đủ (days/<ngày>) bằng transaction gộp 3 bên; tôn trọng khóa sổ của máy khác.
/**
 * @param {CloudPushCtx} pushCtx
 * @param {CloudDirtyDayItem} item
 */
export async function pushManagerDayItemToCloud(pushCtx, item) {
  const myAttemptGen = (dayPushAttemptGenMap.get(item.key) || 0) + 1;
  dayPushAttemptGenMap.set(item.key, myAttemptGen);
  const isExplicitPendingPrune = !!(Array.isArray(pushCtx.pendingPrunes) && pushCtx.pendingPrunes.includes(item.mk));
  const prunedAtMs = Number(db?.[item.mk]?.prunedAt) || 0;
  const isStalePrunedLocal = prunedAtMs > 0 && !dayHasUnprunedHeavyDetails(item.localObj);
  const isPendingPruneDay = isExplicitPendingPrune || isStalePrunedLocal;
  const ref = needDb().ref(`stores/${pushCtx.storeId}/months/${item.mk}/days/${item.dk}`);
  let finalMergedStr = item.localStr;
  let mergedDiffersFromLocal = false;
  let blockedByRemoteLock = false;
  let lockedRemoteObj = null;
  let readFailedDay = false;
  let txPriorRemoteObj = null;
  let emptyNoRemote = false;
  /** @type {HniDayCell[]} */
  let txCellConflicts = [];
  let txConflictRemoteBy = "";
  const softForceTx = !!(pushCtx.allowForceBatch && item.forceOverwrite && item.softForce);
  const localEmptyTx = !hasSingleDayMeaningfulData(item.localObj);

  let txRes;
  try {
  txRes = await ref.transaction((remoteNode) => {
    blockedByRemoteLock = false;
    readFailedDay = false;
    lockedRemoteObj = null;
    txPriorRemoteObj = null;
    emptyNoRemote = false;
    txCellConflicts = [];
    if ((!remoteNode || typeof remoteNode.payload !== "string") && localEmptyTx) {
      // Ngày đã không còn trên Cloud và máy này cũng trống -> không cần ghi gì.
      emptyNoRemote = true;
      return;
    }
    if ((pushCtx.allowForceBatch && item.forceOverwrite && !softForceTx) || !remoteNode || typeof remoteNode.payload !== "string") {
      let copyOut = extractDayForCloud(item.localObj);
      if (isPendingPruneDay && (isExplicitPendingPrune || !hasPostPruneReportDetails(copyOut, prunedAtMs))) {
        copyOut = extractDayForCloud(stripDayHeavyDetails(copyOut).day);
      }
      stampManagerMergedTimestamps(copyOut, null, pushCtx.nowTs, !!(copyOut.locked || item.forceOverwrite), item.mk, item.dk);
      finalMergedStr = JSON.stringify(copyOut);
      mergedDiffersFromLocal = (finalMergedStr !== item.localStr);
      return buildCloudDayNode(finalMergedStr, pushCtx.srvTs, pushCtx.who);
    }
    try {
      const baseObj = item.baseStr ? extractDayForCloud(JSON.parse(item.baseStr)) : extractDayForCloud(createEmptyDay());
      const baseStrEff = JSON.stringify(baseObj);
      const remoteObj = extractDayForCloud(JSON.parse(remoteNode.payload));
      const remoteStr = JSON.stringify(remoteObj);
      txPriorRemoteObj = remoteObj;
      const remoteHasPostPrune = !isExplicitPendingPrune && hasPostPruneReportDetails(remoteObj, prunedAtMs);
      const pruneInTx = isExplicitPendingPrune || (isStalePrunedLocal && !remoteHasPostPrune);
      const localChangedLock = (item.localObj.locked !== baseObj.locked);
      const alreadyLockedBeforePrune = !!(pruneInTx && baseObj.locked && item.localObj.locked);
      if (remoteObj.locked && !localChangedLock && !alreadyLockedBeforePrune) {
        blockedByRemoteLock = true;
        lockedRemoteObj = remoteObj;
        return;
      }
      if (softForceTx) {
        let copyOut = extractDayForCloud(item.localObj);
        if (isPendingPruneDay && (isExplicitPendingPrune || !hasPostPruneReportDetails(copyOut, prunedAtMs))) {
          copyOut = extractDayForCloud(stripDayHeavyDetails(copyOut).day);
        }
        stampManagerMergedTimestamps(copyOut, null, pushCtx.nowTs, true, item.mk, item.dk);
        finalMergedStr = JSON.stringify(copyOut);
        mergedDiffersFromLocal = (finalMergedStr !== item.localStr);
        return buildCloudDayNode(finalMergedStr, pushCtx.srvTs, pushCtx.who);
      }
      if (remoteStr === baseStrEff) {
        let copyOut = extractDayForCloud(item.localObj);
        if (pruneInTx && (isExplicitPendingPrune || !hasPostPruneReportDetails(copyOut, prunedAtMs))) {
          copyOut = extractDayForCloud(stripDayHeavyDetails(copyOut).day);
        }
        stampManagerMergedTimestamps(copyOut, baseObj, pushCtx.nowTs, !!copyOut.locked, item.mk, item.dk);
        finalMergedStr = JSON.stringify(copyOut);
        mergedDiffersFromLocal = (finalMergedStr !== item.localStr);
        return buildCloudDayNode(finalMergedStr, pushCtx.srvTs, pushCtx.who);
      }
      const res = mergeDayThreeWay(baseObj, item.localObj, remoteObj, false, -1);
      txCellConflicts = findDayCellConflicts(baseObj, item.localObj, remoteObj);
      txConflictRemoteBy = String(remoteNode.updatedBy || "");
      if (pruneInTx && (isExplicitPendingPrune || !hasPostPruneReportDetails(res.merged, prunedAtMs))) {
        res.merged = extractDayForCloud(stripDayHeavyDetails(res.merged).day);
      }
      stampManagerMergedTimestamps(res.merged, remoteObj, pushCtx.nowTs, !!res.merged.locked, item.mk, item.dk);
      finalMergedStr = JSON.stringify(res.merged);
      mergedDiffersFromLocal = (finalMergedStr !== item.localStr);
      return buildCloudDayNode(finalMergedStr, pushCtx.srvTs, pushCtx.who);
    } catch {
      readFailedDay = true;
      return;
    }
  });
  } catch (txErr) {
    const txMsg = String(txErr && txErr.message ? txErr.message : txErr || "");
    if (!/permission_denied/i.test(txMsg)) throw txErr;
    if (pushCtx.uncommittedPruneMonths) pushCtx.uncommittedPruneMonths.add(item.mk);
    cloudDeniedKeys.set(item.key, item.localStr);
    cloudPendingDirtyKeys.delete(item.key);
    saveCloudConflictBackup(item.mk, item.dk, item.localObj, "Cloud từ chối ghi (ngày đã khóa sổ / tài khoản không đủ quyền / dữ liệu quá lớn)");
    cloudForceOverwriteKeys.delete(item.key);
    cloudSoftForceKeys.delete(item.key);
    showQuickToast(`⛔ Ngày ${item.dk}/${item.mk.slice(5)}: Cloud từ chối ghi — đã cất bản máy này vào [⛑️ Sao lưu xung đột]!`);
    return;
  }
  if (readFailedDay) {
    if (pushCtx.uncommittedPruneMonths) pushCtx.uncommittedPruneMonths.add(item.mk);
    cloudDeniedKeys.set(item.key, item.localStr);
    cloudPendingDirtyKeys.delete(item.key);
    saveCloudConflictBackup(item.mk, item.dk, item.localObj, "Đọc bản trên Cloud bị lỗi — KHÔNG ghi đè, giữ bản máy này để đối chiếu");
    showQuickToast(`⚠️ Ngày ${item.dk}/${item.mk.slice(5)}: đọc bản Cloud lỗi — chưa gửi, bản máy này đã cất vào [⛑️ Sao lưu xung đột]`);
    return;
  }

  if (emptyNoRemote) {
    delete cloudLastSyncedMap[item.key];
    cloudPendingDirtyKeys.delete(item.key);
    cloudForceOverwriteKeys.delete(item.key);
    cloudSoftForceKeys.delete(item.key);
    try { clearStaffPendingSlots(item.mk, item.dk); } catch (e) { swallow(e, "14-push-manager-day-boot:149"); }
    pushCtx.anyBaseAbsorbed = true;
    return;
  }

  if (blockedByRemoteLock && lockedRemoteObj) {
    if (managerPreviewStaffMode) { setPreviewDeferredCloudPull(true); return; }
    const localUndo = db[item.mk]?.days?.[item.dk]?.undoSnapshot || null;
    const lockedRemoteHasPostPrune = !isExplicitPendingPrune && hasPostPruneReportDetails(lockedRemoteObj, prunedAtMs);
    const effectivePruneLocked = isExplicitPendingPrune || (isStalePrunedLocal && !lockedRemoteHasPostPrune);
    let baseObjForDiff = null;
    if (effectivePruneLocked && item.baseStr) {
      try { baseObjForDiff = JSON.parse(item.baseStr); } catch (e) { swallow(e, "14-push-manager-day-boot:161"); }
    }
    const localChangedBizVsBase = !effectivePruneLocked || !baseObjForDiff || hasManagerBusinessDayDiff(item.localObj, baseObjForDiff, true);
    if (localChangedBizVsBase && hasManagerBusinessDayDiff(item.localObj, lockedRemoteObj, effectivePruneLocked)) {
      saveCloudConflictBackup(item.mk, item.dk, item.localObj, "Ngày đã bị máy khác KHÓA SỔ trước khi số liệu trên máy này kịp đồng bộ");
    }
    const remoteLockedClean = extractDayForCloud(lockedRemoteObj);
    const remoteLockedCleanStr = JSON.stringify(remoteLockedClean);
    const nextLocalDay = effectivePruneLocked ? extractDayForCloud(stripDayHeavyDetails(remoteLockedClean).day) : remoteLockedClean;
    const nextLocalDayStr = JSON.stringify(nextLocalDay);
    nextLocalDay.undoSnapshot = localUndo;
    if (db[item.mk] && db[item.mk].days) {
      db[item.mk].days[item.dk] = nextLocalDay;
      persistDbToLocalStorage();
    }
    cloudLastSyncedMap[item.key] = remoteLockedCleanStr;
    pushCtx.anyBaseAbsorbed = true;
    const needsPrunePushOnLocked = effectivePruneLocked && (nextLocalDayStr !== remoteLockedCleanStr || dayHasUnprunedHeavyDetails(nextLocalDay));
    if (needsPrunePushOnLocked) {
      if (pushCtx.uncommittedPruneMonths) pushCtx.uncommittedPruneMonths.add(item.mk);
      cloudPendingDirtyKeys.add(item.key);
      setCloudPushNeedsRetry(true);
    } else {
      cloudPendingDirtyKeys.delete(item.key);
    }
    try { clearStaffPendingSlots(item.mk, item.dk); } catch (e) { swallow(e, "14-push-manager-day-boot:186"); }
    cloudForceOverwriteKeys.delete(item.key);
    cloudSoftForceKeys.delete(item.key);
    pushCtx.needUiRefresh = true;
    showQuickToast(`🔒 Ngày ${item.dk} vừa được máy khác KHÓA SỔ — đã đồng bộ lại trạng thái khóa!`);
    return;
  }

  if (txRes && txRes.committed) {
    clearAllowPayloadMatchSelfDeletes(item.key);
    cloudLastSyncedMap[item.key] = finalMergedStr;
    try {
      const dSnap = (txRes.snapshot && typeof txRes.snapshot.val === "function") ? txRes.snapshot.val() : null;
      cloudLastDayCommittedTsMap[item.key] = Number(dSnap?.updatedAt) > 0 ? Math.round(Number(dSnap.updatedAt)) : getCloudNowMs();
    } catch (e) { swallow(e, "14-push-manager-day-boot:200"); }
    const myCommitGen = (dayPushCommitGenMap.get(item.key) || 0) + 1;
    dayPushCommitGenMap.set(item.key, myCommitGen);
    const txStartCommittedTs = Number(cloudLastDayCommittedTsMap[item.key]) || 0;
    try { clearStaffPendingSlots(item.mk, item.dk); } catch (e) { swallow(e, "14-push-manager-day-boot:204"); }
    cloudForceOverwriteKeys.delete(item.key);
    cloudSoftForceKeys.delete(item.key);
    pushCtx.committedDayKeys.add(item.key);
    pushCtx.anySucceeded = true;
    noteManagerDayCommitted(item, finalMergedStr);
    if (txCellConflicts.length) recordDayCellConflicts(item.mk, item.dk, txCellConflicts, `Máy khác${txConflictRemoteBy ? " (" + displayLoginName(txConflictRemoteBy) + ")" : ""} cũng vừa sửa các ô này ra số khác — bản lưu đang giữ số của máy này.`);
    scheduleManagerDayPostCommitCleanups(pushCtx, item, finalMergedStr, softForceTx, txPriorRemoteObj, {
      attemptGen: myAttemptGen,
      commitGen: myCommitGen,
      committedTs: txStartCommittedTs
    });
    reconcileLocalDayAfterManagerPush(pushCtx, item, finalMergedStr, mergedDiffersFromLocal);
  } else if (!blockedByRemoteLock) {
    if (pushCtx.uncommittedPruneMonths) pushCtx.uncommittedPruneMonths.add(item.mk);
    cloudPendingDirtyKeys.add(item.key);
    setCloudPushNeedsRetry(true);
  }
}
// Máy chủ đã xác nhận vai trò của tài khoản này (và không bị khóa / từ chối) -> được mở app.
function isCloudRoleConfirmed() {
  return !!(cloudUser && cloudServerRoleChecked && cloudServerRole && !cloudAccountLocked && !cloudReadDenied);
}

function unlockGateIfStillLocked() {
  if (shouldRequireCloudLoginGate() && document.body.classList.contains("cloud-gate-locked") && !isCloudGateUnlocking) unlockCloudLoginGateSmooth(false);
}

/** Các mốc tự kết nối lại khi chưa hỏi được quyền tài khoản (ms). */
const BOOT_AUTH_RETRY_MS = [1500, 3000, 6000, 12000, 30000];

// V22.5: mạng chậm / đứt lúc mở app thì tự thử lại ở nền, người dùng không phải đăng nhập lại.
/**
 * @param {number} attempt
 */
function scheduleBootAuthRetry(attempt) {
  const uid = cloudUser ? cloudUser.uid : "";
  setTimeout(() => {
    if (!uid || !cloudUser || cloudUser.uid !== uid || cloudManualSignInInProgress || isCloudGateUnlocking) return;
    if (!document.body.classList.contains("cloud-gate-locked")) return;
    runBootAuth(() => {}, attempt + 1).catch(e => { swallow(e, "14-push-manager-day-boot:retry"); });
  }, BOOT_AUTH_RETRY_MS[Math.min(attempt, BOOT_AUTH_RETRY_MS.length - 1)]);
}

// Xác nhận quyền & tải số cho tài khoản đang nhớ trên máy. App mở ngay khi onCloudAuthenticated báo sẵn sàng (onReady),
// hoặc sau 6 giây nếu quyền đã xác nhận mà số chưa tải xong (tải tiếp ở nền).
/**
 * @param {(ok: boolean) => void} notifyBoot
 * @param {number} attempt 0 = lần đầu; > 0 = tự thử lại (không vẽ lại form để khỏi xóa chữ người dùng đang gõ)
 */
async function runBootAuth(notifyBoot, attempt) {
  const bootSeq = setCloudAuthAttemptSeq(cloudAuthAttemptSeq + 1);
  let opened = false;
  const openNow = () => {
    if (opened || cloudAuthAttemptSeq !== bootSeq || !isCloudRoleConfirmed()) return;
    opened = true;
    unlockGateIfStillLocked();
    notifyBoot(true);
  };
  const authRun = onCloudAuthenticated(false, { onReady: openNow }).catch(e => { console.warn("Boot cloud sync error:", e); return /** @type {unknown} */ (null); });
  let res = await Promise.race([
    authRun,
    new Promise(r => setTimeout(() => r({ __bootTimeout: true }), 6000))
  ]);
  if (res && res.__bootTimeout) {
    openNow();
    if (opened) res = await authRun;
  }
  const timedOut = !!(res && res.__bootTimeout);
  const verifiedOfflineFallback = !!(cloudRoleFetchFailed && isCloudOfflineUidVerified());
  const verifiedOk = !timedOut && !!(cloudUser && !cloudAccountLocked && !cloudReadDenied
    && !(res && (res.locked || res.denied || res.aborted || (!res.ok && !verifiedOfflineFallback)))
    && cloudServerRoleChecked && (cloudServerRole || cloudBootBranchesChecked || verifiedOfflineFallback));
  if (timedOut && cloudAuthAttemptSeq === bootSeq) {
    setCloudAuthAttemptSeq(cloudAuthAttemptSeq + 1);
    detachCloudListeners();
    stopAccountWatchers();
  }
  if (shouldRequireCloudLoginGate()) {
    if (res && (res.locked || res.denied)) {
      // handled in onCloudAuthenticated
    } else if (res && res.aborted) {
      if (!cloudUser) showCloudLoginGate(false, undefined);
    } else if (verifiedOk) {
      unlockGateIfStillLocked();
    } else if (!opened) {
      const slow = timedOut || (cloudUser && !cloudServerRoleChecked);
      if (attempt === 0) {
        showCloudLoginGate(false, slow
          ? "⚠️ Phản hồi chậm khi xác minh tài khoản — app đang tự kết nối lại, bạn chờ thêm chút hoặc đăng nhập lại."
          : "⚠️ Không thể xác minh quyền tài khoản — vui lòng kiểm tra mạng hoặc đăng nhập lại.");
      }
      if (slow || cloudRoleFetchFailed) scheduleBootAuthRetry(attempt);
    }
  }
  notifyBoot(verifiedOk);
}

// V23.0: đang hiện form đăng nhập thì mở sẵn kết nối dữ liệu, rồi xin sẵn mã App Check nếu lát nữa cần gửi cho Gateway.
// Phải kết nối TRƯỚC khi bật App Check: bật rồi thì Firebase chờ mã mới kết nối.
function warmUpCloudForLogin() {
  if (!fbDb) return;
  const cfg = getSavedCloudConfig();
  let done = false;
  try {
    const ref = fbDb.ref(".info/connected");
    /** @param {FbDataSnapshot} snap */
    const onConnected = (snap) => {
      if (done || !snap.val()) return;
      done = true;
      setTimeout(() => { try { ref.off("value", onConnected); } catch (e) { swallow(e, "14-push-manager-day-boot:warm-off"); } }, 0);
      if (getCloudAppCheckSiteKey(cfg) && loginGatewayBase(cfg)) {
        getFirebaseAppCheckToken(false).catch(e => { swallow(e, "14-push-manager-day-boot:warm-ac"); });
      }
    };
    ref.on("value", onConnected);
  } catch (e) { swallow(e, "14-push-manager-day-boot:warm"); }
}

/**
 * @param {(ok: boolean | null) => void} [onFirstAuth]
 */
export function attachCloudAuthStateListener(onFirstAuth) {
  if (!fbAuth) return;
  if (fbAuthUnsubscribe) {
    try { fbAuthUnsubscribe(); } catch (e) { swallow(e, "14-push-manager-day-boot:396"); }
    setFbAuthUnsubscribe(null);
  }
  let bootDone = false;
  setFbAuthUnsubscribe(fbAuth.onAuthStateChanged(async (user) => {
    if (!user) stashIfSessionDropped();
    setCloudUser(user || null);
    /** @param {boolean | null} ok */
    const notifyBoot = (ok) => {
      if (!bootDone && typeof onFirstAuth === "function") {
        if (ok !== null) bootDone = true;
        onFirstAuth(ok);
      }
    };
    if (user) {
      if (!cloudManualSignInInProgress) {
        notifyBoot(null);
        await runBootAuth(notifyBoot, 0);
      } else {
        notifyBoot(true);
      }
    } else {
      setCloudAuthAttemptSeq(cloudAuthAttemptSeq + 1);
      clearStoredCloudVerifiedUid();
      detachCloudListeners();
      stopAccountWatchers();
      updateCloudStatusUI();
      if (shouldRequireCloudLoginGate() && !cloudManualSignInInProgress) {
        if (bootDone) clearWebBrowserCacheOnSignOut();
        showCloudLoginGate(false, undefined);
        warmUpCloudForLogin();
      }
      notifyBoot(false);
    }
  }));
}
export async function initCloudSyncOnBoot() {
  loadPersistedCloudBaseMap();
  const cfg = getSavedCloudConfig();
  updateCloudStatusUI();
  if (!cfg) return false;
  try {
    await initFirebaseInstance(cfg, { skipAppCheck: true });
    return await new Promise(resolve => {
      let resolved = false;
      /** @type {number | null} */
      let bootWaitTimer = setTimeout(() => {
        if (!resolved) {
          resolved = true;
          updateCloudStatusUI();
          if (shouldRequireCloudLoginGate() && (!cloudUser || !cloudServerRoleChecked)) {
            showCloudLoginGate(false, "⚠️ Phản hồi chậm — vui lòng đăng nhập bằng Tên đăng nhập (hoặc Email) & Mật khẩu.");
          }
          resolve(false);
        }
      }, 4500);
      attachCloudAuthStateListener((state) => {
        if (bootWaitTimer) { clearTimeout(bootWaitTimer); bootWaitTimer = null; }
        if (state === null) return;
        if (!resolved) {
          resolved = true;
          resolve(!!state);
        }
      });
    });
  } catch (err) {
    console.warn("Firebase init offline/skipped:", err);
    updateCloudStatusUI();
    if (shouldRequireCloudLoginGate() && !cloudUser) {
      showCloudLoginGate(false, "⚠️ Không kết nối được máy chủ Firebase. Kiểm tra Internet rồi tải lại trang.");
    }
    return false;
  }
}
