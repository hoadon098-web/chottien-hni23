import { CLOUD_CLIENT_ID } from "../pure/app-keys.js";
import { noteRemoteMergeConflicts } from "./12-conflict-history.js";
import { applyRemoteDayPublicNode, applyRemoteDaySlotProjectionNode, applyRemoteMetaStaffNode } from "./07-staff-projections.js";
import { applyRemoteMetaNode, ensureRemoteMonthContainer, overlayCachedStaffAndSharedOnDay, scheduleSafeRemoteUIRefresh } from "./06-remote-apply.js";
import { applyRemoteDaySharedNode, applyRemoteDayStaffGroup } from "./06-remote-apply-p2.js";
import { cloudActiveListenMonth, cloudActiveListenStaffSlot, cloudActiveSlotHydratedOk, cloudBootBranchesChecked, cloudConnected, cloudDeniedKeys, cloudForceOverwriteKeys, cloudHydratedFlushPending, cloudHydratingStaffSlots, cloudInFlightKeys, cloudLastSlotSyncedMap, cloudLastSyncedMap, cloudMonthDaySlotRef, cloudNextRetryAt, cloudPushNeedsRetry, cloudQueuedRemoteNodes, cloudRemoteDayPublicCache, cloudRemoteDaySharedCache, cloudRemoteDaySlotProjCache, cloudRemoteDayStaffCache, cloudStaffExtraRefs, cloudStaffSlotPushBackKeys, cloudSyncTimer, cloudUser, fbDb, setCloudActiveListenStaffSlot, setCloudActiveSlotHydratedOk, setCloudApplyingRemote, setCloudLastSyncTimeStr, setCloudMonthDaySlotRef, setCloudPushNeedsRetry, setCloudStaffExtraRefs, setCloudStaffSlotNeedsHydration, setStaffSlotSyncSeq, staffSlotSyncSeq } from "../state/cloud-sync.js";
import { cloudPendingDirtyKeys, currentTab } from "../state/core.js";
import { createEmptyDay, isValidDayKey, isValidMonthKey } from "../pure/data-sanitize.js";
import { dayHasUnprunedHeavyDetails, extractDayForCloud, hasPostPruneReportDetails, stripDayHeavyDetails } from "../pure/sync-core.js";
import { extractStaffSlotSlice, scrubDayForStaffRole } from "../pure/sync-slot-projection.js";
import { mergeDayThreeWay } from "../pure/sync-merge.js";
import { hasManagerBusinessDayDiff, hasStaffSlotMeaningfulDiff } from "../pure/sync-conflicts.js";
import { getMonthKey } from "../core/01-core-dialogs-state.js";
import { invalidatePerfCaches, persistDbToLocalStorage } from "../core/01-core-dialogs-state-p2.js";
import { getActiveStaffSelfEditIdx, getStaffWriterSlots, isRealStaffAccount, readStaffPendingSlots } from "../undo-auth-admin/06-staff-code-unlock.js";
import { sendLateSubmitToCloud } from "../undo-auth-admin/04-late-submits-audit-backup.js";
import { hasSingleDayMeaningfulData, syncLocalDiskOnly } from "../print-export-storage/07-folder-sync-portable.js";
import { getCloudNowMs, isMonthPendingPruneOrPruned, readPendingPruneMonths } from "./01-cloud-config-core.js";
import { getCloudStoreId, getSavedCloudConfig } from "./02-firebase-sdk-session.js";
import { vnDateParts } from "../pure/format-vn.js";
import { managerPreviewStaffMode, setPreviewDeferredCloudPull } from "../state/undo-auth-admin.js";
import { persistCloudBaseMap, saveCloudConflictBackup } from "./03-conflict-backup.js";
import { updateCloudStatusUI } from "./15-cloud-modal-ui-p2.js";
import { scheduleCloudDirtySync } from "./11-push-dirty.js";
import { swallow } from "../core/diag.js";

export function detachStaffActiveSlotListeners() {
  setStaffSlotSyncSeq(staffSlotSyncSeq + 1);
  cloudHydratingStaffSlots.clear();
  cloudHydratedFlushPending.clear();
  if (cloudMonthDaySlotRef) { try { cloudMonthDaySlotRef.off(); } catch (e) { swallow(e, "08-staff-active-slot:28"); } setCloudMonthDaySlotRef(null); }
  if (Array.isArray(cloudStaffExtraRefs) && cloudStaffExtraRefs.length) {
    cloudStaffExtraRefs.forEach(r => { try { r.off(); } catch (e) { swallow(e, "08-staff-active-slot:30"); } });
  }
  setCloudStaffExtraRefs([]);
  setCloudActiveListenStaffSlot(-1);
  setCloudActiveSlotHydratedOk(false);
}

// Danh sách ngày cần tải nhánh dayStaff của cột NV khi mở khóa: ngày đã thấy trên Cloud, ngày NV còn chờ đẩy,
// hôm nay, hôm qua (theo giờ máy chủ) và ngày đang mở — chỉ những ngày thuộc tháng mk.
/**
 * @param {string} mk
 */
export function collectStaffHydrationDayKeys(mk) {
  const initialDks = Array.from(new Set([
    ...Object.keys(cloudRemoteDayPublicCache?.[mk] || {}),
    ...Object.keys(cloudRemoteDaySharedCache?.[mk] || {}),
    ...Object.keys(cloudRemoteDayStaffCache?.[mk] || {})
  ].filter(isValidDayKey)));
  if (typeof readStaffPendingSlots === "function") {
    Object.keys(readStaffPendingSlots()).forEach(pk => {
      const pm = pk.match(/^(\d{4}-\d{2})\/(\d{1,2})$/);
      if (pm && pm[1] === mk && isValidDayKey(pm[2]) && !initialDks.includes(pm[2])) initialDks.push(pm[2]);
    });
  }
  const nowMs = getCloudNowMs();
  const addDayIfMk = (/** @type {any} */ ms) => {
    const vp = vnDateParts(ms);
    if (vp.mk === mk) {
      const ds = String(vp.day);
      if (!initialDks.includes(ds)) initialDks.push(ds);
    }
  };
  addDayIfMk(nowMs);
  addDayIfMk(nowMs - 86400000);
  const curOpenDay = (mk === getMonthKey() && currentTab && currentTab.startsWith("day-")) ? Number(currentTab.replace("day-", "")) : 0;
  if (curOpenDay >= 1 && curOpenDay <= 31) {
    const cs = String(curOpenDay);
    if (!initialDks.includes(cs)) initialDks.push(cs);
  }
  return initialDks;
}

// Tải đầy đủ cột NV s của tháng mk từ Cloud (daySlots/$s + dayStaff của các ngày liên quan) rồi áp vào máy.
// Trả { anyChanged } khi tải xong; null khi bị hủy giữa chừng (đổi cột/tháng), quá giờ hoặc lỗi — khi đó đánh dấu cần tải lại.
/**
 * @param {string} storeId
 * @param {any} mk
 * @param {any} s
 * @param {number} mySeq
 */
export async function hydrateStaffSlotFromCloud(storeId, mk, s, mySeq) {
  const hydKey = `${mk}/${s}`;
  let anyChanged = false;
  let hydOk = false;
  cloudHydratingStaffSlots.add(hydKey);
  try {
    const initialDks = collectStaffHydrationDayKeys(mk);
    const fetchStaffDay = (/** @type {string | number} */ dk) => {
      if (cloudRemoteDayPublicCache?.[mk]?.[dk]?.locked) return Promise.resolve(null);
      return fbDb.ref(`stores/${storeId}/months/${mk}/dayStaff/${dk}/${s}`).once("value")
        .then((/** @type {any} */ sn) => ({ dk, sNode: sn ? sn.val() : null }))
        .catch(() => /** @type {any} */ (null));
    };
    const isDisconn = (typeof cloudConnected === "boolean" && !cloudConnected)
      || (typeof navigator !== "undefined" && navigator.onLine === false);
    const hydTimeoutMs = isDisconn ? 1500 : 8000;
    const raceHyd = (/** @type {Promise<any>} */ p) => {
      /** @type {number} */
      let tid = null;
      return Promise.race([
        Promise.resolve(p).then(v => { if (tid) clearTimeout(tid); return v; }, err => { if (tid) clearTimeout(tid); throw err; }),
        new Promise(resolve => { tid = setTimeout(() => resolve({ __hydTimeout: true }), hydTimeoutMs); })
      ]);
    };
    const batchRes = await raceHyd(Promise.all([
      fbDb.ref(`stores/${storeId}/months/${mk}/daySlots/${s}`).once("value").catch(() => /** @type {any} */ (null)),
      Promise.all(initialDks.map(fetchStaffDay))
    ]));
    if (mySeq !== staffSlotSyncSeq) return null;
    if (!batchRes || batchRes.__hydTimeout) {
      setCloudStaffSlotNeedsHydration(true);
      return null;
    }
    const [slotMapSnap, initialStaffRes] = batchRes;
    const slotMap = slotMapSnap ? slotMapSnap.val() : null;
    if (slotMap && typeof slotMap === "object") {
      setCloudApplyingRemote(true);
      try {
        Object.keys(slotMap).forEach(dk => {
          if (!isValidDayKey(dk)) return;
          const r = applyRemoteDaySlotProjectionNode(mk, dk, s, slotMap[dk]);
          if (r.changed) anyChanged = true;
          if (r.needsPushBack) cloudPendingDirtyKeys.add(`${mk}/day/${dk}`);
        });
      } finally { setCloudApplyingRemote(false); }
    }
    const extraDks = (slotMap && typeof slotMap === "object")
      ? Object.keys(slotMap).filter(dk => isValidDayKey(dk) && !initialDks.includes(dk))
      : [];
    let extraStaffRes = [];
    let extraTimedOut = false;
    if (extraDks.length) {
      const extraRace = await raceHyd(Promise.all(extraDks.map(fetchStaffDay)));
      if (mySeq !== staffSlotSyncSeq) return null;
      if (!extraRace || extraRace.__hydTimeout) extraTimedOut = true;
      else extraStaffRes = extraRace;
    }
    const allStaffRes = [...initialStaffRes, ...extraStaffRes];
    setCloudApplyingRemote(true);
    try {
      allStaffRes.forEach(item => {
        if (!item || !item.sNode || typeof item.sNode.payload !== "string") return;
        const r = applyRemoteDayStaffGroup(mk, item.dk, { [String(s)]: item.sNode }, true, true);
        if (r.changed) anyChanged = true;
        if (r.needsPushBack) cloudPendingDirtyKeys.add(`${mk}/day/${item.dk}`);
      });
    } finally { setCloudApplyingRemote(false); }
    if (extraTimedOut) {
      setCloudStaffSlotNeedsHydration(true);
      if (anyChanged) {
        invalidatePerfCaches();
        persistDbToLocalStorage();
        persistCloudBaseMap();
        updateCloudStatusUI();
        scheduleSafeRemoteUIRefresh();
      }
      return null;
    }
    hydOk = true;
    setCloudStaffSlotNeedsHydration(false);
    return { anyChanged };
  } catch {
    if (mySeq === staffSlotSyncSeq) setCloudStaffSlotNeedsHydration(true);
    return null;
  } finally {
    if (mySeq === staffSlotSyncSeq) cloudHydratingStaffSlots.delete(hydKey);
    if (hydOk && mySeq === staffSlotSyncSeq && (cloudPendingDirtyKeys.size > 0 || cloudPushNeedsRetry || cloudSyncTimer !== null)) {
      cloudHydratedFlushPending.add(hydKey);
    }
    if ((cloudPendingDirtyKeys.size > 0 || cloudPushNeedsRetry) && !(Number(cloudNextRetryAt) > Date.now())) {
      setCloudPushNeedsRetry(false);
      scheduleCloudDirtySync();
    }
  }
}

/**
 * @param {any} mkOpt
 * @param {any} slotOpt
 * @param {any} opts
 */
export async function syncActiveStaffSlotFromCloud(mkOpt, slotOpt, opts) {
  if (!fbDb || !cloudUser || !isRealStaffAccount() || managerPreviewStaffMode) return false;
  const cfg = getSavedCloudConfig();
  if (!cfg) return false;
  const storeId = getCloudStoreId(cfg);
  const mk = isValidMonthKey(mkOpt) ? mkOpt : getMonthKey();
  const s = (slotOpt !== undefined && slotOpt !== null) ? Number(slotOpt) : getActiveStaffSelfEditIdx(mk);
  if (!Number.isInteger(s) || s < 0 || s > 8) {
    detachStaffActiveSlotListeners();
    return false;
  }
  if (!(opts && opts.force) && cloudActiveListenMonth === mk && cloudActiveListenStaffSlot === s && cloudMonthDaySlotRef && cloudActiveSlotHydratedOk) {
    return true;
  }
  detachStaffActiveSlotListeners();
  const mySeq = staffSlotSyncSeq;
  let anyChanged = false;
  let hydOk = !!(opts && opts.attachOnly && cloudBootBranchesChecked);
  if (!(opts && opts.attachOnly)) {
    const hyd = await hydrateStaffSlotFromCloud(storeId, mk, s, mySeq);
    if (!hyd) return false;
    anyChanged = hyd.anyChanged;
    hydOk = true;
  }
  if (mySeq !== staffSlotSyncSeq) return false;
  setCloudActiveListenStaffSlot(s);
  setCloudActiveSlotHydratedOk(hydOk);

  const handleSlotProjSnap = (/** @type {any} */ snap) => {
    const dk = snap.key;
    const val = snap.val();
    if (!isValidDayKey(dk) || !val || val.clientId === CLOUD_CLIENT_ID) return;
    if (managerPreviewStaffMode) { setPreviewDeferredCloudPull(true); return; }
    const dKey = `${mk}/day/${dk}`;
    if (cloudInFlightKeys.has(dKey)) {
      cloudQueuedRemoteNodes[`${mk}/daySlots/${s}/${dk}`] = { kind: "daySlot", mk, dk, slot: s, val };
      return;
    }
    let res = { changed: false, needsPushBack: false };
    setCloudApplyingRemote(true);
    try { res = applyRemoteDaySlotProjectionNode(mk, dk, s, val); }
    finally { setCloudApplyingRemote(false); }
    if (res.changed) {
      invalidatePerfCaches();
      persistDbToLocalStorage();
      persistCloudBaseMap();
      setCloudLastSyncTimeStr(new Date().toLocaleTimeString("vi-VN", { timeZone: "Asia/Ho_Chi_Minh" }));
      syncLocalDiskOnly();
      updateCloudStatusUI();
      scheduleSafeRemoteUIRefresh();
    }
    if (res.needsPushBack) {
      cloudPendingDirtyKeys.add(dKey);
      scheduleCloudDirtySync();
    }
  };
  const handleSlotProjRemoved = (/** @type {any} */ snap) => {
    const dk = snap.key;
    if (!isValidDayKey(dk)) return;
    if (managerPreviewStaffMode) { setPreviewDeferredCloudPull(true); return; }
    if (cloudInFlightKeys.has(`${mk}/day/${dk}`)) {
      cloudQueuedRemoteNodes[`${mk}/daySlots/${s}/${dk}`] = { kind: "daySlotRemoved", mk, dk, slot: s };
      return;
    }
    if (cloudRemoteDaySlotProjCache?.[mk]?.[dk]) delete cloudRemoteDaySlotProjCache[mk][dk][String(s)];
  };
  setCloudMonthDaySlotRef(fbDb.ref(`stores/${storeId}/months/${mk}/daySlots/${s}`));
  cloudMonthDaySlotRef.on("child_added", handleSlotProjSnap);
  cloudMonthDaySlotRef.on("child_changed", handleSlotProjSnap);
  cloudMonthDaySlotRef.on("child_removed", handleSlotProjRemoved);

  const watchDays = new Set();
  const nowMs = getCloudNowMs();
  const vpToday = vnDateParts(nowMs);
  if (vpToday.mk === mk) watchDays.add(String(vpToday.day));
  const vpYest = vnDateParts(nowMs - 86400000);
  if (vpYest.mk === mk) watchDays.add(String(vpYest.day));
  const curDay = (mk === getMonthKey() && currentTab && currentTab.startsWith("day-")) ? Number(currentTab.replace("day-", "")) : 0;
  if (curDay >= 1 && curDay <= 31) watchDays.add(String(curDay));

  watchDays.forEach(dk => {
    const ref = fbDb.ref(`stores/${storeId}/months/${mk}/dayStaff/${dk}/${s}`);
    ref.on("value", (/** @type {any} */ snap) => {
      const val = snap.val();
      if (managerPreviewStaffMode) { setPreviewDeferredCloudPull(true); return; }
      const dKey = `${mk}/day/${dk}`;
      if (!val) {
        if (cloudInFlightKeys.has(dKey)) {
          cloudQueuedRemoteNodes[`${mk}/dayStaff/${dk}/${s}`] = { kind: "dayStaffSlotRemoved", mk, dk, slot: s };
          return;
        }
        if (cloudRemoteDayStaffCache?.[mk]?.[String(dk)]) delete cloudRemoteDayStaffCache[mk][String(dk)][String(s)];
        delete cloudLastSlotSyncedMap[`${mk}/dayStaff/${dk}/${s}`];
        return;
      }
      if (typeof val.payload !== "string" || val.clientId === CLOUD_CLIENT_ID) return;
      if (cloudInFlightKeys.has(dKey)) {
        cloudQueuedRemoteNodes[`${mk}/dayStaff/${dk}/${s}`] = { kind: "dayStaff", mk, dk, isPartial: true, val: { [String(s)]: val } };
        return;
      }
      let res = { changed: false, needsPushBack: false };
      setCloudApplyingRemote(true);
      try { res = applyRemoteDayStaffGroup(mk, dk, { [String(s)]: val }, true); }
      finally { setCloudApplyingRemote(false); }
      if (res.changed) {
        invalidatePerfCaches();
        persistDbToLocalStorage();
        persistCloudBaseMap();
        setCloudLastSyncTimeStr(new Date().toLocaleTimeString("vi-VN", { timeZone: "Asia/Ho_Chi_Minh" }));
        syncLocalDiskOnly();
        updateCloudStatusUI();
        scheduleSafeRemoteUIRefresh();
      }
      if (res.needsPushBack) {
        cloudPendingDirtyKeys.add(dKey);
        scheduleCloudDirtySync();
      }
    });
    cloudStaffExtraRefs.push(ref);
  });

  if (anyChanged) {
    invalidatePerfCaches();
    persistDbToLocalStorage();
    persistCloudBaseMap();
    updateCloudStatusUI();
    scheduleSafeRemoteUIRefresh();
  }
  return true;
}

/**
 * @param {any} mk
 * @param {any} dk
 * @param {any} node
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
      const res = mergeDayThreeWay(effBaseObj, localClean, remoteClean, staffFlag, myAllowedSlot);
      finalDay = res.merged;
      noteRemoteMergeConflicts(mk, dk, effBaseObj, localClean, remoteClean, staffFlag ? myAllowedSlot : null, node.updatedBy);
      if (res.anyLocalDiffApplied && JSON.stringify(extractDayForCloud(finalDay)) !== remoteCleanStr) {
        if (!staffFlag) needsPushBack = true;
      }
    } else {
      const localChangedBizVsBase = !pendingPruneMonth || !baseDayStr || hasManagerBusinessDayDiff(localClean, effBaseObj, true);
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
        } else if (localChangedBizVsBase && hasManagerBusinessDayDiff(localClean, remoteClean, pendingPruneMonth)) {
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
    const ovRes = overlayCachedStaffAndSharedOnDay(mk, dk, finalDay, protSlots);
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
    cloudLastSyncedMap[key] = remoteCleanStr;
    return { changed: (finalCleanStr !== localCleanStr), needsPushBack };
  } catch {
    return { changed: false, needsPushBack: false };
  }
}

/**
 * @param {any} mk
 * @param {any} cloudMonthVal
 */
export function applyRemoteMonthObject(mk, cloudMonthVal) {
  if (!isValidMonthKey(mk) || !cloudMonthVal || typeof cloudMonthVal !== "object") return { changed: false, needsPushBack: false, pushBackKeys: [] };
  let changed = false;
  let needsPushBack = false;
  /** @type {any} */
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
