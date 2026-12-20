// Đồng bộ Cloud (tách từ 11-push-dirty.js, V18.4): đẩy 1 ngày của Quản lý lên Cloud, dọn sau khi gửi,
// ghép lại số trên máy sau khi gửi; theo dõi đăng nhập và khởi động đồng bộ lúc mở app.
import { buildCloudDayNode, initFirebaseInstance, loadPersistedCloudBaseMap, persistCloudBaseMap, saveCloudConflictBackup } from "./03-conflict-backup.js";
import { updateCloudStatusUI } from "./15-cloud-modal-ui.js";
import { cleanupStaffSlotsAfterLock } from "../undo-auth-admin/04-late-submits-audit-backup.js";
import { clearStaffPendingSlots } from "../undo-auth-admin/06-staff-code-unlock.js";
import { clearStoredCloudVerifiedUid, clearWebBrowserCacheOnSignOut, isCloudOfflineUidVerified, shouldRequireCloudLoginGate, showCloudLoginGate, unlockCloudLoginGateSmooth } from "./05-login-gate-signout.js";
import { cloudAccountLocked, cloudRoleFetchFailed, cloudServerRole, cloudServerRoleChecked, managerPreviewStaffMode, setPreviewDeferredCloudPull } from "../state/undo-auth-admin.js";
import { cloudAuthAttemptSeq, cloudBootBranchesChecked, cloudDeniedKeys, cloudForceOverwriteKeys, cloudInFlightKeys, cloudLastDayCommittedTsMap, cloudLastSharedSyncedMap, cloudLastSlotSyncedMap, cloudLastSyncedMap, cloudManualSignInInProgress, cloudReadDenied, cloudRemoteDaySharedCache, cloudRemoteDayStaffCache, cloudSoftForceKeys, cloudUser, fbAuth, fbAuthUnsubscribe, fbDb, isCloudGateUnlocking, setCloudAuthAttemptSeq, setCloudPushNeedsRetry, setCloudUser, setFbAuthUnsubscribe } from "../state/cloud-sync.js";
import { cloudPendingDirtyKeys, db } from "../state/core.js";
import { createEmptyDay } from "../pure/data-sanitize.js";
import { detachCloudListeners, stampManagerMergedTimestamps } from "./06-remote-apply.js";
import { displayLoginName, stopAccountWatchers } from "../undo-auth-admin/02-roles-login-session.js";
import { dayHasUnprunedHeavyDetails, extractDayForCloud, hasPostPruneReportDetails, stripDayHeavyDetails } from "../pure/sync-core.js";
import { mergeDayThreeWay } from "../pure/sync-merge.js";
import { findDayCellConflicts, hasManagerBusinessDayDiff } from "../pure/sync-conflicts.js";
import { clearAllowPayloadMatchSelfDeletes, getCloudNowMs, recordSelfDeletedDayNode, removeSelfDeletedDayEntry } from "./01-cloud-config-core.js";
import { getSavedCloudConfig } from "./02-firebase-sdk-session.js";
import { hasSingleDayMeaningfulData } from "../print-export-storage/07-folder-sync-portable.js";
import { noteManagerDayCommitted, recordDayCellConflicts } from "./12-conflict-history.js";
import { onCloudAuthenticated } from "./10-pull-auth.js";
import { persistDbToLocalStorage } from "../core/01-core-dialogs-state.js";
import { showQuickToast } from "../core/ui-toast.js";
import { swallow } from "../core/diag.js";

const dayPushAttemptGenMap = new Map();
const dayPushCommitGenMap = new Map();

// Bước 3a (Quản lý / Admin): đẩy 1 ngày đầy đủ (days/<ngày>) bằng transaction gộp 3 bên; tôn trọng khóa sổ của máy khác.
export async function pushManagerDayItemToCloud(pushCtx, item) {
  const myAttemptGen = (dayPushAttemptGenMap.get(item.key) || 0) + 1;
  dayPushAttemptGenMap.set(item.key, myAttemptGen);
  const isExplicitPendingPrune = !!(Array.isArray(pushCtx.pendingPrunes) && pushCtx.pendingPrunes.includes(item.mk));
  const prunedAtMs = Number(db?.[item.mk]?.prunedAt) || 0;
  const isStalePrunedLocal = prunedAtMs > 0 && !dayHasUnprunedHeavyDetails(item.localObj);
  const isPendingPruneDay = isExplicitPendingPrune || isStalePrunedLocal;
  const ref = fbDb.ref(`stores/${pushCtx.storeId}/months/${item.mk}/days/${item.dk}`);
  let finalMergedStr = item.localStr;
  let mergedDiffersFromLocal = false;
  let blockedByRemoteLock = false;
  let lockedRemoteObj = null;
  let readFailedDay = false;
  let txPriorRemoteObj = null;
  let emptyNoRemote = false;
  let txCellConflicts = [];
  let txConflictRemoteBy = "";
  const softForceTx = !!(pushCtx.allowForceBatch && item.forceOverwrite && item.softForce);
  const localEmptyTx = !hasSingleDayMeaningfulData(item.localObj);

  let txRes;
  try {
  txRes = await ref.transaction(remoteNode => {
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

// Theo dõi các ô NV đã thấy (mốc slotMergedAt lớn nhất giữa bản máy này và bản Cloud ngay trước khi ghi).
export function collectSeenSlotMergedAt(localObj, priorRemoteObj) {
  const seen = {};
  for (let s = 0; s <= 8; s++) {
    const ks = String(s);
    seen[ks] = Math.max(Number(localObj?.slotMergedAt?.[ks]) || 0, Number(priorRemoteObj?.slotMergedAt?.[ks]) || 0);
  }
  return seen;
}

// Sau khi Quản lý ghi xong nhánh days/$dk: ghi nhận ngày cho bản chiếu NV và xếp lịch dọn nhánh NV / dayShared
// (ngày khóa sổ, ghi đè mềm, ngày trống, hoặc ô NV đã được gộp trong lần ghi này). Việc dọn chạy sau bước chiếu.
export function scheduleManagerDayPostCommitCleanups(pushCtx, item, finalMergedStr, softForceTx, txPriorRemoteObj, commitMetaOpt) {
  try {
    const mergedObjCheck = JSON.parse(finalMergedStr);
    const mergedEmpty = !hasSingleDayMeaningfulData(mergedObjCheck);
    if (mergedEmpty) {
      if (!pushCtx.deletedProjDays[item.mk]) pushCtx.deletedProjDays[item.mk] = [];
      pushCtx.deletedProjDays[item.mk].push(item.dk);
    } else {
      if (!pushCtx.syncedProjDays[item.mk]) pushCtx.syncedProjDays[item.mk] = {};
      pushCtx.syncedProjDays[item.mk][item.dk] = mergedObjCheck;
    }
    if ((softForceTx || mergedEmpty) && !(mergedObjCheck && mergedObjCheck.locked)) {
      // ghi đè mềm / ngày trống: chỉ gỡ ô NV đã gộp; ô NV gửi sau mốc máy này đã thấy được chép sang
      // "Số gửi sau khóa sổ" để Quản lý xem lại, không xóa mất.
      if (cloudRemoteDayStaffCache[item.mk]) delete cloudRemoteDayStaffCache[item.mk][item.dk];
      if (cloudRemoteDaySharedCache[item.mk]) delete cloudRemoteDaySharedCache[item.mk][item.dk];
      const fMk = item.mk, fDk = item.dk, fKey = item.key, fStr = finalMergedStr;
      const hasCommitMeta = !!(commitMetaOpt && typeof commitMetaOpt === "object");
      const txStartAttemptGen = hasCommitMeta ? (Number(commitMetaOpt.attemptGen) || 0) : 0;
      const txStartCommitGen = hasCommitMeta ? (Number(commitMetaOpt.commitGen) || 0) : 0;
      const txStartCommittedTs = hasCommitMeta ? (Number(commitMetaOpt.committedTs) || 0) : 0;
      const seenSlotMergedAt = collectSeenSlotMergedAt(item.localObj, txPriorRemoteObj);
      if (pushCtx.cleanedDayKeys) pushCtx.cleanedDayKeys.set(item.key, { hardWipe: false, locked: false, seenSlotMergedAt });
      pushCtx.deferredPostProjCleanups.push(async () => {
        await Promise.all([
          cleanupStaffSlotsAfterLock(pushCtx.storeId, fMk, fDk, mergedObjCheck, seenSlotMergedAt, "Số NV gửi khi Quản lý đang xóa / hoàn tác ngày — chưa vào bảng chính").catch(() => {}),
          fbDb.ref(`stores/${pushCtx.storeId}/months/${fMk}/dayShared/${fDk}`).remove().catch(() => {})
        ]);
        if (mergedEmpty) {
          // Chỉ xóa nút ngày khi trên Cloud vẫn đúng là bản trống máy này vừa ghi (chưa ai ghi thêm / khóa).
          let pendingSelfDelEntry = null;
          await fbDb.ref(`stores/${pushCtx.storeId}/months/${fMk}/days/${fDk}`).transaction(cur => {
            if (pendingSelfDelEntry) {
              removeSelfDeletedDayEntry(fKey, pendingSelfDelEntry);
              pendingSelfDelEntry = null;
            }
            if (!cur) return;
            if (cur.payload !== fStr || cur.locked) return;
            pendingSelfDelEntry = recordSelfDeletedDayNode(fKey, {
              clientId: String(cur.clientId || ""),
              updatedAt: Number(cur.updatedAt) || 0,
              payload: cur.payload
            });
            return null;
          }).then(r => {
            if (r && r.committed && !(r.snapshot && r.snapshot.val())) {
              const sameBase = cloudLastSyncedMap[fKey] === fStr;
              const sameRunOrNotInFlight = pushCtx.isActive ? true : !cloudInFlightKeys.has(fKey);
              const sameCommittedTs = !hasCommitMeta || (Number(cloudLastDayCommittedTsMap[fKey]) || 0) === txStartCommittedTs;
              const sameAttemptGen = !hasCommitMeta || (dayPushAttemptGenMap.get(fKey) || 0) === txStartAttemptGen;
              const sameCommitGen = !hasCommitMeta || (dayPushCommitGenMap.get(fKey) || 0) === txStartCommitGen;
              if (sameBase && sameRunOrNotInFlight && sameCommittedTs && sameAttemptGen && sameCommitGen) {
                delete cloudLastSyncedMap[fKey];
                if (!pushCtx.isActive) persistCloudBaseMap();
              }
            } else if (pendingSelfDelEntry) {
              removeSelfDeletedDayEntry(fKey, pendingSelfDelEntry);
            }
            pendingSelfDelEntry = null;
          }).catch(() => {
            if (pendingSelfDelEntry) {
              removeSelfDeletedDayEntry(fKey, pendingSelfDelEntry);
              pendingSelfDelEntry = null;
            }
          });
        }
      });
    } else if (mergedObjCheck && mergedObjCheck.locked) {
      if (cloudRemoteDayStaffCache[item.mk]) delete cloudRemoteDayStaffCache[item.mk][item.dk];
      if (cloudRemoteDaySharedCache[item.mk]) delete cloudRemoteDaySharedCache[item.mk][item.dk];
      const lockMk = item.mk, lockDk = item.dk;
      // không xóa thẳng cả nhánh dayStaff — chỉ xóa ô đã gộp; ô NV gửi đúng lúc khóa được cứu sang lateSubmits.
      const seenSlotMergedAt = collectSeenSlotMergedAt(item.localObj, txPriorRemoteObj);
      if (pushCtx.cleanedDayKeys) pushCtx.cleanedDayKeys.set(item.key, { hardWipe: false, locked: true, seenSlotMergedAt });
      pushCtx.deferredPostProjCleanups.push(() => Promise.all([
        cleanupStaffSlotsAfterLock(pushCtx.storeId, lockMk, lockDk, mergedObjCheck, seenSlotMergedAt).catch(() => {}),
        fbDb.ref(`stores/${pushCtx.storeId}/months/${lockMk}/dayShared/${lockDk}`).remove().catch(() => {})
      ]));
    } else if (mergedObjCheck) {
      for (let s = 0; s <= 8; s++) {
        const ks = String(s);
        const mergedSlotTs = Number(mergedObjCheck.slotMergedAt?.[ks]) || 0;
        const priorSlotTs = Number(txPriorRemoteObj?.slotMergedAt?.[ks]) || 0;
        const slotModifiedInTx = mergedSlotTs > priorSlotTs;
        const cachedSt = cloudRemoteDayStaffCache?.[item.mk]?.[item.dk]?.[ks];
        const cachedStStale = !!(cachedSt && mergedSlotTs > 0 && mergedSlotTs >= (Number(cachedSt.updatedAt) || 0));
        if (slotModifiedInTx || cachedStStale) {
          if (cloudRemoteDayStaffCache?.[item.mk]?.[item.dk]) delete cloudRemoteDayStaffCache[item.mk][item.dk][ks];
          delete cloudLastSlotSyncedMap[`${item.mk}/dayStaff/${item.dk}/${ks}`];
          const stRef = fbDb.ref(`stores/${pushCtx.storeId}/months/${item.mk}/dayStaff/${item.dk}/${ks}`);
          pushCtx.deferredPostProjCleanups.push(() =>
            stRef.transaction(cur => {
              if (!cur) return;
              if ((Number(cur.updatedAt) || 0) <= mergedSlotTs) return null;
              return;
            }).catch(() => null)
          );
        }
      }
      const mergedSharedTs = Number(mergedObjCheck.sharedMergedAt) || 0;
      const priorSharedTs = Number(txPriorRemoteObj?.sharedMergedAt) || 0;
      const cachedSh = cloudRemoteDaySharedCache?.[item.mk]?.[item.dk];
      const cachedShStale = !!(cachedSh && mergedSharedTs > 0 && mergedSharedTs >= (Number(cachedSh.updatedAt) || 0));
      if (mergedSharedTs > priorSharedTs || cachedShStale) {
        if (cloudRemoteDaySharedCache?.[item.mk]) delete cloudRemoteDaySharedCache[item.mk][item.dk];
        delete cloudLastSharedSyncedMap[`${item.mk}/dayShared/${item.dk}`];
        const shRef = fbDb.ref(`stores/${pushCtx.storeId}/months/${item.mk}/dayShared/${item.dk}`);
        pushCtx.deferredPostProjCleanups.push(() =>
          shRef.transaction(cur => {
            if (!cur) return;
            if ((Number(cur.updatedAt) || 0) <= mergedSharedTs) return null;
            return;
          }).catch(() => null)
        );
      }
    }
  } catch (e) { swallow(e, "14-push-manager-day-boot:352"); }
}

// Sau khi Quản lý ghi xong: nếu trong lúc đẩy máy này đã sửa tiếp thì gộp 3 chiều lại và hẹn đẩy lần nữa;
// nếu Cloud gộp ra khác bản máy thì lấy bản đã gộp. Giữ nguyên undoSnapshot của máy.
export function reconcileLocalDayAfterManagerPush(pushCtx, item, finalMergedStr, mergedDiffersFromLocal) {
  if (managerPreviewStaffMode) {
    setPreviewDeferredCloudPull(true);
  } else if (db[item.mk] && db[item.mk].days && db[item.mk].days[item.dk]) {
    const isPendingPruneDay = !!(Array.isArray(pushCtx.pendingPrunes) && pushCtx.pendingPrunes.includes(item.mk));
    const curLocalObj = extractDayForCloud(db[item.mk].days[item.dk]);
    const curLocalStr = JSON.stringify(curLocalObj);
    if (curLocalStr !== item.localStr) {
      try {
        const mergedFromServer = JSON.parse(finalMergedStr);
        let reMerged = mergeDayThreeWay(item.localObj, curLocalObj, mergedFromServer, false, -1).merged;
        if (isPendingPruneDay) reMerged = extractDayForCloud(stripDayHeavyDetails(reMerged).day);
        reMerged.undoSnapshot = db[item.mk].days[item.dk]?.undoSnapshot || null;
        db[item.mk].days[item.dk] = reMerged;
        persistDbToLocalStorage();
        pushCtx.needUiRefresh = true;
        cloudPendingDirtyKeys.add(item.key);
        setCloudPushNeedsRetry(true);
      } catch (e) { swallow(e, "14-push-manager-day-boot:375"); }
    } else {
      cloudPendingDirtyKeys.delete(item.key);
      if (mergedDiffersFromLocal) {
        try {
          const mergedObj = JSON.parse(finalMergedStr);
          mergedObj.undoSnapshot = db[item.mk].days[item.dk]?.undoSnapshot || null;
          db[item.mk].days[item.dk] = mergedObj;
          persistDbToLocalStorage();
          pushCtx.needUiRefresh = true;
        } catch (e) { swallow(e, "14-push-manager-day-boot:385"); }
      }
    }
  } else {
    cloudPendingDirtyKeys.delete(item.key);
  }
}

export function attachCloudAuthStateListener(onFirstAuth) {
  if (!fbAuth) return;
  if (fbAuthUnsubscribe) {
    try { fbAuthUnsubscribe(); } catch (e) { swallow(e, "14-push-manager-day-boot:396"); }
    setFbAuthUnsubscribe(null);
  }
  let bootDone = false;
  setFbAuthUnsubscribe(fbAuth.onAuthStateChanged(async user => {
    setCloudUser(user || null);
    const notifyBoot = (ok) => {
      if (!bootDone && typeof onFirstAuth === "function") {
        if (ok !== null) bootDone = true;
        onFirstAuth(ok);
      }
    };
    if (user) {
      let bootAuthRes = null;
      if (!cloudManualSignInInProgress) {
        const bootSeq = setCloudAuthAttemptSeq(cloudAuthAttemptSeq + 1);
        notifyBoot(null);
        try {
          bootAuthRes = await Promise.race([
            onCloudAuthenticated(false).catch(e => { console.warn("Boot cloud sync error:", e); return null; }),
            new Promise(r => setTimeout(() => r({ __bootTimeout: true }), 6000))
          ]);
        } catch (e) {
          console.warn("Boot cloud sync error:", e);
        }
        const timedOut = !!(bootAuthRes && bootAuthRes.__bootTimeout);
        const verifiedOfflineFallback = !!(cloudRoleFetchFailed && typeof isCloudOfflineUidVerified === "function" && isCloudOfflineUidVerified());
        const verifiedOk = !timedOut && !!(cloudUser && !cloudAccountLocked && !cloudReadDenied
          && !(bootAuthRes && (bootAuthRes.locked || bootAuthRes.denied || bootAuthRes.aborted || (!bootAuthRes.ok && !verifiedOfflineFallback)))
          && cloudServerRoleChecked && (cloudServerRole || cloudBootBranchesChecked || verifiedOfflineFallback));
        if (timedOut && !verifiedOk && cloudAuthAttemptSeq === bootSeq) {
          setCloudAuthAttemptSeq(cloudAuthAttemptSeq + 1);
          detachCloudListeners();
          stopAccountWatchers();
        }
        if (shouldRequireCloudLoginGate()) {
          if (bootAuthRes && (bootAuthRes.locked || bootAuthRes.denied)) {
            // handled in onCloudAuthenticated
          } else if (bootAuthRes && bootAuthRes.aborted) {
            if (!cloudUser) showCloudLoginGate(false, undefined);
          } else if (!verifiedOk) {
            showCloudLoginGate(false, (timedOut || (cloudUser && !cloudServerRoleChecked))
              ? "⚠️ Phản hồi chậm khi xác minh tài khoản — vui lòng kiểm tra mạng hoặc đăng nhập lại."
              : "⚠️ Không thể xác minh quyền tài khoản — vui lòng kiểm tra mạng hoặc đăng nhập lại.");
          } else if (document.body.classList.contains("cloud-gate-locked") && !isCloudGateUnlocking) {
            unlockCloudLoginGateSmooth(false);
          }
        }
        notifyBoot(verifiedOk);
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
