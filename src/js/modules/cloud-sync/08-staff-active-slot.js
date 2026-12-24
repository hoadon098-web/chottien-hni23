import { invalidatePerfCaches, persistDbToLocalStorage } from "../core/01-core-dialogs-state-p2.js";
import { getMonthKey } from "../core/01-core-dialogs-state.js";
import { getCloudStoreId, getSavedCloudConfig } from "../core/cloud-config.js";
import { isRealStaffAccount } from "../core/session-role.js";
import { emitSignal } from "../core/signals.js";
import { getActiveStaffSelfEditIdx } from "../core/staff-self-edit.js";
import { syncLocalDiskOnly } from "../device-files/07-build-full-snapshot.js";
import { CLOUD_CLIENT_ID } from "../pure/app-keys.js";
import { isValidDayKey, isValidMonthKey } from "../pure/data-sanitize.js";
import { vnDateParts } from "../pure/format-vn.js";
import { cloudActiveListenMonth, cloudActiveListenStaffSlot, cloudActiveSlotHydratedOk, cloudBootBranchesChecked, cloudConnected, cloudHydratedFlushPending, cloudHydratingStaffSlots, cloudInFlightKeys, cloudLastSlotSyncedMap, cloudMonthDaySlotRef, cloudNextRetryAt, cloudPushNeedsRetry, cloudQueuedRemoteNodes, cloudRemoteDayPublicCache, cloudRemoteDaySlotProjCache, cloudRemoteDayStaffCache, cloudStaffExtraRefs, cloudSyncTimer, fbDb, setCloudActiveListenStaffSlot, setCloudActiveSlotHydratedOk, setCloudApplyingRemote, setCloudLastSyncTimeStr, setCloudMonthDaySlotRef, setCloudPushNeedsRetry, setCloudStaffSlotNeedsHydration, staffSlotSyncSeq, needDb } from "../state/cloud-sync.js";
import { cloudUser, managerPreviewStaffMode, setPreviewDeferredCloudPull } from "../state/session.js";
import { cloudPendingDirtyKeys, currentTab } from "../state/core.js";
import { getCloudNowMs } from "../core/cloud-clock.js";
import { persistCloudBaseMap } from "./03-persist-cloud-base-map.js";
import { applyRemoteDayStaffGroup, scheduleSafeRemoteUIRefresh } from "./06-schedule-safe-remote-uirefresh.js";
import { applyRemoteDaySlotProjectionNode } from "./07-staff-projections.js";
import { collectStaffHydrationDayKeys, detachStaffActiveSlotListeners } from "./08-detach-staff-active-slot-listeners.js";
import { updateCloudStatusUI } from "./15-update-cloud-status-ui.js";

// Tải đầy đủ cột NV s của tháng mk từ Cloud (daySlots/$s + dayStaff của các ngày liên quan) rồi áp vào máy.
// Trả { anyChanged } khi tải xong; null khi bị hủy giữa chừng (đổi cột/tháng), quá giờ hoặc lỗi — khi đó đánh dấu cần tải lại.
/**
 * @param {string} storeId
 * @param {string} mk
 * @param {number} s
 * @param {number} mySeq
 */
export async function hydrateStaffSlotFromCloud(storeId, mk, s, mySeq) {
  const hydKey = `${mk}/${s}`;
  let anyChanged = false;
  let hydOk = false;
  cloudHydratingStaffSlots.add(hydKey);
  try {
    const initialDks = collectStaffHydrationDayKeys(mk);
    /** @param {string | number} dk */
    const fetchStaffDay = (dk) => {
      if (cloudRemoteDayPublicCache?.[mk]?.[dk]?.locked) return Promise.resolve(null);
      return needDb().ref(`stores/${storeId}/months/${mk}/dayStaff/${dk}/${s}`).once("value")
        .then((sn) => ({ dk, sNode: sn ? sn.val() : null }))
        .catch(() => /** @type {FbDataSnapshot | null} */ (null));
    };
    const isDisconn = (typeof cloudConnected === "boolean" && !cloudConnected)
      || (typeof navigator !== "undefined" && navigator.onLine === false);
    const hydTimeoutMs = isDisconn ? 1500 : 8000;
    /** @param {Promise<unknown>} p */
    const raceHyd = (p) => {
      /** @type {number | null} */
      let tid = null;
      return Promise.race([
        Promise.resolve(p).then(v => { if (tid) clearTimeout(tid); return v; }, err => { if (tid) clearTimeout(tid); throw err; }),
        new Promise(resolve => { tid = setTimeout(() => resolve({ __hydTimeout: true }), hydTimeoutMs); })
      ]);
    };
    const batchRes = await raceHyd(Promise.all([
      needDb().ref(`stores/${storeId}/months/${mk}/daySlots/${s}`).once("value").catch(() => /** @type {FbDataSnapshot | null} */ (null)),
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
      emitSignal("cloudPushSoon");
    }
  }
}

/**
 * @param {any} mkOpt
 * @param {unknown} slotOpt
 * @param {{ attachOnly?: boolean, force?: boolean }} opts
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

  /** @param {FbDataSnapshot} snap */
  const handleSlotProjSnap = (snap) => {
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
      emitSignal("cloudPushSoon");
    }
  };
  /** @param {FbDataSnapshot} snap */
  const handleSlotProjRemoved = (snap) => {
    const dk = snap.key;
    if (!isValidDayKey(dk)) return;
    if (managerPreviewStaffMode) { setPreviewDeferredCloudPull(true); return; }
    if (cloudInFlightKeys.has(`${mk}/day/${dk}`)) {
      cloudQueuedRemoteNodes[`${mk}/daySlots/${s}/${dk}`] = { kind: "daySlotRemoved", mk, dk, slot: s };
      return;
    }
    if (cloudRemoteDaySlotProjCache?.[mk]?.[dk]) delete cloudRemoteDaySlotProjCache[mk][dk][String(s)];
  };
  const monthDaySlotRef = needDb().ref(`stores/${storeId}/months/${mk}/daySlots/${s}`);
  setCloudMonthDaySlotRef(monthDaySlotRef);
  for (const ev of /** @type {const} */ (["child_added", "child_changed"])) monthDaySlotRef.on(ev, handleSlotProjSnap);
  monthDaySlotRef.on("child_removed", handleSlotProjRemoved);

  const watchDays = new Set();
  const nowMs = getCloudNowMs();
  const vpToday = vnDateParts(nowMs);
  if (vpToday.mk === mk) watchDays.add(String(vpToday.day));
  const vpYest = vnDateParts(nowMs - 86400000);
  if (vpYest.mk === mk) watchDays.add(String(vpYest.day));
  const curDay = (mk === getMonthKey() && currentTab && currentTab.startsWith("day-")) ? Number(currentTab.replace("day-", "")) : 0;
  if (curDay >= 1 && curDay <= 31) watchDays.add(String(curDay));

  watchDays.forEach(dk => {
    const ref = needDb().ref(`stores/${storeId}/months/${mk}/dayStaff/${dk}/${s}`);
    ref.on("value", (snap) => {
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
        emitSignal("cloudPushSoon");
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


