// Phần 2 của 14-push-manager-day-boot.js: đẩy 1 ngày của Quản lý lên Cloud. V25.5: phần đăng nhập lúc mở app chuyển sang session/08-cloud-auth-boot.js.
import { noteCcqAssigned } from "./06c-ccq-staff-known.js";
import { persistDbToLocalStorage } from "../core/01-core-dialogs-state-p2.js";
import { swallow } from "../core/diag.js";
import { showQuickToast } from "../core/ui-toast.js";
import { hasSingleDayMeaningfulData } from "../pure/day-has-data.js";
import { createEmptyDay } from "../pure/data-sanitize.js";
import { findDayCellConflicts } from "../pure/sync-conflicts.js";
import { dayHasUnprunedHeavyDetails, extractDayForCloud, hasPostPruneReportDetails, stripDayHeavyDetails } from "../pure/sync-core.js";
import { wouldLoseLocalDayEdits } from "../pure/sync-lost-edits.js";
import { mergeDayThreeWay } from "../pure/sync-merge.js";
import { cloudDeniedKeys, cloudForceOverwriteKeys, cloudLastDayCommittedTsMap, cloudLastSyncedMap, cloudSoftForceKeys, setCloudPushNeedsRetry, needDb } from "../state/cloud-sync.js";
import { managerPreviewStaffMode, setPreviewDeferredCloudPull } from "../state/session.js";
import { cloudPendingDirtyKeys, db } from "../state/core.js";
import { displayLoginName } from "../pure/login-name.js";
import { clearStaffPendingSlots } from "../core/staff-pending.js";
import { clearAllowPayloadMatchSelfDeletes } from "./01-cloud-config-core.js";
import { getCloudNowMs } from "../core/cloud-clock.js";
import { buildCloudDayNode } from "./03-conflict-backup.js";
import { saveCloudConflictBackup } from "./03-persist-cloud-base-map.js";
import { rebaseAbsorbedSlots } from "./06b-mgr-slot-merge.js";
import { stampManagerMergedTimestamps } from "./06-remote-apply-p2.js";
import { noteManagerDayCommitted, recordDayCellConflicts } from "./12-conflict-history.js";
import { dayPushAttemptGenMap, dayPushCommitGenMap, reconcileLocalDayAfterManagerPush, scheduleManagerDayPostCommitCleanups } from "./14-push-manager-day-boot.js";
import { forgetCloud, rememberCloud } from "../state/cloud-known.js";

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
      // V27.3: trả về null (không phải bỏ ngang): lần gọi đầu Firebase đưa null khi máy chưa có bản nhớ tạm, bỏ ngang thì không
      // bao giờ hỏi lại máy chủ và ngày đã xóa trắng vẫn còn trên Cloud. Trả null thì máy chủ kiểm tra, có số sẽ gọi lại.
      emptyNoRemote = true;
      return null;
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
      const mergeBase = rebaseAbsorbedSlots(item.mk, item.dk, baseObj, item.localObj, remoteObj);
      const res = mergeDayThreeWay(mergeBase, item.localObj, remoteObj, false, -1);
      txCellConflicts = findDayCellConflicts(mergeBase, item.localObj, remoteObj);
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

  if (emptyNoRemote && !(txRes && txRes.committed && txRes.snapshot && txRes.snapshot.val())) {
    forgetCloud("base", [item.key]);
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
    if (item.baseStr) {
      try { baseObjForDiff = JSON.parse(item.baseStr); } catch (e) { swallow(e, "14-push-manager-day-boot:161"); }
    }
    // V27.3: xét số ĐANG có trên máy, kể cả số vừa gõ thêm trong lúc chờ Cloud trả lời.
    const liveNow = db[item.mk]?.days?.[item.dk] ? extractDayForCloud(db[item.mk].days[item.dk]) : item.localObj;
    if (wouldLoseLocalDayEdits(baseObjForDiff, liveNow, lockedRemoteObj, effectivePruneLocked)) {
      saveCloudConflictBackup(item.mk, item.dk, liveNow, "Ngày đã bị máy khác KHÓA SỔ trước khi số liệu trên máy này kịp đồng bộ");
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
    rememberCloud("base", [item.key], remoteLockedCleanStr);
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
    const prevSyncedStr = cloudLastSyncedMap[item.key];
    rememberCloud("base", [item.key], finalMergedStr);
    try {
      const dSnap = (txRes.snapshot && typeof txRes.snapshot.val === "function") ? txRes.snapshot.val() : null;
      rememberCloud("baseTs", [item.key], Number(dSnap?.updatedAt) > 0 ? Math.round(Number(dSnap.updatedAt)) : getCloudNowMs());
    } catch (e) { swallow(e, "14-push-manager-day-boot:200"); }
    const txStartCommittedTs = noteCcqAssigned(item.mk, item.dk, prevSyncedStr, finalMergedStr, Number(cloudLastDayCommittedTsMap[item.key]) || 0);
    const myCommitGen = (dayPushCommitGenMap.get(item.key) || 0) + 1;
    dayPushCommitGenMap.set(item.key, myCommitGen);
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
