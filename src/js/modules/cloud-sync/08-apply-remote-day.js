// V24.4: áp một ngày / một tháng nhận từ Cloud vào số liệu trên máy (tách từ 08-staff-active-slot.js).
import { sendLateSubmitToCloud } from "../admin/04-send-late-submit-to-cloud.js";
import { isMonthPendingPruneOrPruned } from "./01-cloud-config-core.js";
import { saveCloudConflictBackup } from "./03-persist-cloud-base-map.js";
import { isMgrSlotEdited, rebaseAbsorbedSlots } from "./06b-mgr-slot-merge.js";
import { applyRemoteMetaNode, ensureRemoteMonthContainer } from "./06-remote-apply.js";
import { applyRemoteDaySharedNode, applyRemoteDayStaffGroup, overlayCachedStaffAndSharedOnDay } from "./06-schedule-safe-remote-uirefresh.js";
import { applyRemoteDayPublicNode, applyRemoteMetaStaffNode } from "./07-staff-projections.js";
import { noteRemoteMergeConflicts } from "./12-conflict-history.js";
import { readPendingPruneMonths } from "../core/cloud-pending.js";
import { swallow } from "../core/diag.js";
import { noteRemoteDelta } from "../core/undo-remote-delta.js";
import { noteRemoteDayMoneyChange } from "../core/merge-split.js";
import { isRealStaffAccount } from "../core/session-role.js";
import { getActiveStaffSelfEditIdx, getStaffWriterSlots } from "../core/staff-self-edit.js";
import { createEmptyDay, isValidDayKey, isValidMonthKey } from "../pure/data-sanitize.js";
import { hasSingleDayMeaningfulData } from "../pure/day-has-data.js";
import { hasStaffSlotMeaningfulDiff } from "../pure/sync-conflicts.js";
import { dayHasUnprunedHeavyDetails, extractDayForCloud, hasPostPruneReportDetails, stripDayHeavyDetails } from "../pure/sync-core.js";
import { mergeDayThreeWay } from "../pure/sync-merge.js";
import { wouldLoseLocalDayEdits } from "../pure/sync-lost-edits.js";
import { extractStaffSlotSlice, scrubDayForStaffRole } from "../pure/sync-slot-projection.js";
import { cloudDeniedKeys, cloudForceOverwriteKeys, cloudLastSlotSyncedMap, cloudLastSyncedMap, cloudRemoteDayPublicCache, cloudRemoteDaySharedCache, cloudRemoteDaySlotProjCache, cloudRemoteDayStaffCache, cloudStaffSlotPushBackKeys } from "../state/cloud-sync.js";
import { cloudPendingDirtyKeys } from "../state/core.js";

/**
 * @param {string} mk
 * @param {string} dk
 * @param {CloudPayloadNode | null} node
 */
export function applyRemoteDayNode(mk, dk, node) {
  if (!isValidMonthKey(mk) || !isValidDayKey(dk) || !node || typeof node.payload !== "string") return { changed: false, needsPushBack: false };
  const m = ensureRemoteMonthContainer(mk);
  const key = `${mk}/day/${dk}`;
  const baseDayStr = cloudLastSyncedMap[key];
  try {
    let remoteClean = extractDayForCloud(JSON.parse(node.payload));
    if (isRealStaffAccount()) {
      remoteClean = scrubDayForStaffRole(remoteClean, getActiveStaffSelfEditIdx(mk, Number(dk)));
    }
    const remoteCleanStr = JSON.stringify(remoteClean);
    const existingLocal = m.days[dk] || createEmptyDay();
    const localUndo = existingLocal.undoSnapshot || null;
    const localClean = extractDayForCloud(existingLocal);
    const localCleanStr = JSON.stringify(localClean);
    const suppressSharedOverlay = isMonthPendingPruneOrPruned(mk);
    const isExplicitPendingPrune = !isRealStaffAccount() && readPendingPruneMonths().includes(mk);
    const prunedAtMs = Number(m?.prunedAt) || 0;
    const remoteHasPostPruneReport = hasPostPruneReportDetails(remoteClean, prunedAtMs);
    const pendingPruneMonth = isExplicitPendingPrune || (!isRealStaffAccount() && suppressSharedOverlay && !dayHasUnprunedHeavyDetails(localClean) && !remoteHasPostPruneReport);
    const hasStaffOrSharedCache = !!(cloudRemoteDayStaffCache?.[mk]?.[String(dk)] || (!suppressSharedOverlay && cloudRemoteDaySharedCache?.[mk]?.[String(dk)]));
    if (remoteCleanStr === baseDayStr && localCleanStr === remoteCleanStr && !hasStaffOrSharedCache && !(pendingPruneMonth && dayHasUnprunedHeavyDetails(localClean))) {
      if (cloudDeniedKeys.has(key)) cloudDeniedKeys.delete(key);
      return { changed: false, needsPushBack: false };
    }
    let finalDay;
    let needsPushBack = false;
    const effBaseObj = baseDayStr ? extractDayForCloud(JSON.parse(baseDayStr)) : extractDayForCloud(createEmptyDay());
    const alreadyLockedBeforePrune = !!(pendingPruneMonth && effBaseObj.locked && localClean.locked && remoteClean.locked);
    const localHasOfflineUnbased = (!baseDayStr && hasSingleDayMeaningfulData(localClean));
    if ((baseDayStr && localCleanStr !== baseDayStr && localCleanStr !== remoteCleanStr && (!remoteClean.locked || alreadyLockedBeforePrune))
      || (localHasOfflineUnbased && localCleanStr !== remoteCleanStr && !remoteClean.locked)) {
      const staffFlag = isRealStaffAccount();
      const myAllowedSlot = staffFlag ? getStaffWriterSlots(mk, dk) : -1;
      const mergeBase = staffFlag ? effBaseObj : rebaseAbsorbedSlots(mk, dk, effBaseObj, localClean, remoteClean);
      const res = mergeDayThreeWay(mergeBase, localClean, remoteClean, staffFlag, myAllowedSlot);
      finalDay = res.merged;
      noteRemoteMergeConflicts(mk, dk, mergeBase, localClean, remoteClean, staffFlag ? myAllowedSlot : null, node.updatedBy);
      if (res.anyLocalDiffApplied && JSON.stringify(extractDayForCloud(finalDay)) !== remoteCleanStr) {
        if (!staffFlag) needsPushBack = true;
      }
    } else {
      if (remoteClean.locked && localCleanStr !== remoteCleanStr && localCleanStr !== (baseDayStr || "") && hasSingleDayMeaningfulData(localClean)
          && (localHasOfflineUnbased || (baseDayStr && localCleanStr !== baseDayStr))) {
        if (isRealStaffAccount()) {
          const stSlots = getStaffWriterSlots(mk, dk);
          // V18.5: ô NV trên máy giống mốc đồng bộ gần nhất = NV không sửa gì -> không báo nhầm.
          const slotChangedVsBase = !baseDayStr || hasStaffSlotMeaningfulDiff(localClean, effBaseObj, stSlots);
          if (slotChangedVsBase && hasStaffSlotMeaningfulDiff(localClean, remoteClean, stSlots)) {
            saveCloudConflictBackup(mk, dk, localClean, "Ngày đã được KHÓA SỔ trên Cloud — số liệu nhập trên máy này chưa kịp đồng bộ");
            try { sendLateSubmitToCloud(mk, dk, JSON.stringify(localClean), "Ngày đã khóa sổ trên Cloud trước khi máy này gửi kịp"); } catch (e) { swallow(e, "08-staff-active-slot:347"); } // V8.0 mục 26
          }
        } else if (wouldLoseLocalDayEdits(effBaseObj, localClean, remoteClean, pendingPruneMonth)) {
          saveCloudConflictBackup(mk, dk, localClean, "Ngày đã được KHÓA SỔ trên Cloud — số liệu nhập trên máy này chưa kịp đồng bộ");
        }
      }
      finalDay = remoteClean;
    }
    const stFlag = isRealStaffAccount();
    const writerSlots = stFlag ? getStaffWriterSlots(mk, dk) : null;
    const protSlots = new Set();
    if (stFlag && writerSlots) {
      writerSlots.forEach((/** @type {string | number} */ s) => {
        if (JSON.stringify(extractStaffSlotSlice(localClean, s)) !== JSON.stringify(extractStaffSlotSlice(effBaseObj, s))) protSlots.add(s);
      });
    }
    // V27.3: cột Quản lý đang sửa dở (chưa gửi) thì gộp từng ô với bản NV mới, không để bản NV đè cả cột.
    const editedSlots = (stFlag || !baseDayStr) ? [] : Array.from({ length: 9 }, (_, s) => s)
      .filter(s => isMgrSlotEdited(localClean, effBaseObj, s, cloudLastSlotSyncedMap[`${mk}/dayStaff/${dk}/${s}`]));
    const ovRes = overlayCachedStaffAndSharedOnDay(mk, dk, finalDay, protSlots, editedSlots.length ? { base: effBaseObj, slots: new Set(editedSlots) } : undefined);
    finalDay = stFlag ? scrubDayForStaffRole(ovRes.day, writerSlots) : ovRes.day;
    if (pendingPruneMonth) {
      finalDay = extractDayForCloud(stripDayHeavyDetails(finalDay).day);
    }
    if (((ovRes.overlaid && !stFlag) || (ovRes.ccqAdjusted && stFlag)) && !finalDay.locked) {
      needsPushBack = true;
    }
    if (stFlag && ovRes.ccqAdjusted && !finalDay.locked && writerSlots) {
      writerSlots.forEach((/** @type {number} */ ws) => {
        const curSlStr = JSON.stringify(extractStaffSlotSlice(finalDay, ws));
        const cachedStStr = cloudRemoteDayStaffCache?.[mk]?.[String(dk)]?.[String(ws)]?.payload;
        if (finalDay.vals.dv098[ws] !== localClean.vals.dv098[ws]
            || (typeof cachedStStr === "string" && curSlStr !== cachedStStr)) {
          cloudStaffSlotPushBackKeys.add(`${mk}/dayStaff/${dk}/${ws}`);
        }
      });
    }
    const finalCleanStr = JSON.stringify(extractDayForCloud(finalDay));
    if (pendingPruneMonth && finalCleanStr !== remoteCleanStr) {
      needsPushBack = true;
    }
    if (cloudDeniedKeys.has(key) && (needsPushBack || finalCleanStr === remoteCleanStr)) {
      cloudDeniedKeys.delete(key);
      if (needsPushBack) cloudPendingDirtyKeys.add(key);
    }
    finalDay.undoSnapshot = localUndo;
    m.days[dk] = finalDay;
    noteRemoteDelta(mk, dk, localCleanStr, finalCleanStr);
    if (ovRes.overlaid) noteRemoteDayMoneyChange(mk, dk, remoteClean, finalDay);
    cloudLastSyncedMap[key] = remoteCleanStr;
    return { changed: (finalCleanStr !== localCleanStr), needsPushBack };
  } catch {
    return { changed: false, needsPushBack: false };
  }
}

/**
 * @param {string} mk
 * @param {any} cloudMonthVal
 */
export function applyRemoteMonthObject(mk, cloudMonthVal) {
  if (!isValidMonthKey(mk) || !cloudMonthVal || typeof cloudMonthVal !== "object") return { changed: false, needsPushBack: false, pushBackKeys: [] };
  let changed = false;
  let needsPushBack = false;
  /** @type {string[]} */
  const pushBackKeys = [];
  ensureRemoteMonthContainer(mk);
  if (cloudMonthVal.dayStaff && typeof cloudMonthVal.dayStaff === "object") {
    cloudRemoteDayStaffCache[mk] = cloudMonthVal.dayStaff;
  }
  if (cloudMonthVal.dayShared && typeof cloudMonthVal.dayShared === "object") {
    cloudRemoteDaySharedCache[mk] = cloudMonthVal.dayShared;
  }
  if (cloudMonthVal.__v101Projection) {
    if (cloudMonthVal.dayPublic && typeof cloudMonthVal.dayPublic === "object") {
      cloudRemoteDayPublicCache[mk] = cloudMonthVal.dayPublic;
    }
    if (cloudMonthVal.daySlots && typeof cloudMonthVal.daySlots === "object") {
      Object.keys(cloudMonthVal.daySlots).forEach(s => {
        const dm = cloudMonthVal.daySlots[s];
        if (!dm || typeof dm !== "object") return;
        if (!cloudRemoteDaySlotProjCache[mk]) cloudRemoteDaySlotProjCache[mk] = {};
        Object.keys(dm).forEach(dk => {
          if (!isValidDayKey(dk)) return;
          if (!cloudRemoteDaySlotProjCache[mk][dk]) cloudRemoteDaySlotProjCache[mk][dk] = {};
          cloudRemoteDaySlotProjCache[mk][dk][String(s)] = dm[dk];
        });
      });
    }
    if (cloudMonthVal.metaStaff && !cloudForceOverwriteKeys.has(`${mk}/meta`)) {
      const mr = applyRemoteMetaStaffNode(mk, cloudMonthVal.metaStaff);
      if (mr.changed) changed = true;
    }
    const allProjDks = new Set([
      ...Object.keys(cloudMonthVal.dayPublic || {}),
      ...Object.keys(cloudMonthVal.dayShared || {}),
      ...Object.keys(cloudMonthVal.dayStaff || {})
    ]);
    allProjDks.forEach(dk => {
      if (!isValidDayKey(dk) || cloudForceOverwriteKeys.has(`${mk}/day/${dk}`)) return;
      if (cloudMonthVal.dayPublic && cloudMonthVal.dayPublic[dk]) {
        const dr = applyRemoteDayPublicNode(mk, dk, cloudMonthVal.dayPublic[dk]);
        if (dr.changed) changed = true;
        if (dr.needsPushBack) { needsPushBack = true; pushBackKeys.push(`${mk}/day/${dk}`); }
      } else {
        if (cloudMonthVal.dayStaff && cloudMonthVal.dayStaff[dk]) {
          const sr = applyRemoteDayStaffGroup(mk, dk, cloudMonthVal.dayStaff[dk]);
          if (sr.changed) changed = true;
          if (sr.needsPushBack) { needsPushBack = true; pushBackKeys.push(`${mk}/day/${dk}`); }
        }
        if (cloudMonthVal.dayShared && cloudMonthVal.dayShared[dk] && !isMonthPendingPruneOrPruned(mk)) {
          const shr = applyRemoteDaySharedNode(mk, dk, cloudMonthVal.dayShared[dk]);
          if (shr.changed) changed = true;
          if (shr.needsPushBack) { needsPushBack = true; pushBackKeys.push(`${mk}/day/${dk}`); }
        }
      }
    });
    return { changed, needsPushBack, pushBackKeys: Array.from(new Set(pushBackKeys)) };
  }

  if (cloudMonthVal.meta && !cloudForceOverwriteKeys.has(`${mk}/meta`)) {
    const mr = applyRemoteMetaNode(mk, cloudMonthVal.meta);
    if (mr.changed) changed = true;
    if (mr.needsPushBack) { needsPushBack = true; pushBackKeys.push(`${mk}/meta`); }
  }
  const allDks = new Set([
    ...Object.keys(cloudMonthVal.days || {}),
    ...Object.keys(cloudMonthVal.dayStaff || {}),
    ...Object.keys(cloudMonthVal.dayShared || {})
  ]);
  allDks.forEach(dk => {
    if (!isValidDayKey(dk) || cloudForceOverwriteKeys.has(`${mk}/day/${dk}`)) return;
    if (cloudMonthVal.days && cloudMonthVal.days[dk]) {
      const dr = applyRemoteDayNode(mk, dk, cloudMonthVal.days[dk]);
      if (dr.changed) changed = true;
      if (dr.needsPushBack) { needsPushBack = true; pushBackKeys.push(`${mk}/day/${dk}`); }
    } else {
      if (cloudMonthVal.dayStaff && cloudMonthVal.dayStaff[dk]) {
        const sr = applyRemoteDayStaffGroup(mk, dk, cloudMonthVal.dayStaff[dk]);
        if (sr.changed) changed = true;
        if (sr.needsPushBack) { needsPushBack = true; pushBackKeys.push(`${mk}/day/${dk}`); }
      }
      if (cloudMonthVal.dayShared && cloudMonthVal.dayShared[dk] && !isMonthPendingPruneOrPruned(mk)) {
        const shr = applyRemoteDaySharedNode(mk, dk, cloudMonthVal.dayShared[dk]);
        if (shr.changed) changed = true;
        if (shr.needsPushBack) { needsPushBack = true; pushBackKeys.push(`${mk}/day/${dk}`); }
      }
    }
  });
  return { changed, needsPushBack, pushBackKeys: Array.from(new Set(pushBackKeys)) };
}
