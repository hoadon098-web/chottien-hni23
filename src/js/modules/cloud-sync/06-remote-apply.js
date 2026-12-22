import { swallow } from "../core/diag.js";
import { isRealStaffAccount } from "../core/session-role.js";
import { DEFAULT_STAFF } from "../pure/app-constants.js";
import { createEmptyDay, isValidMonthKey } from "../pure/data-sanitize.js";
import { extractMonthMetaForCloud } from "../pure/sync-core.js";
import { mergeMonthMetaThreeWay } from "../pure/sync-merge-slices.js";
import { cloudApplyingRemote, cloudConnRef, cloudHydratedFlushPending, cloudInFlightKeys, cloudLastSyncedMap, cloudMonthDaySharedRef, cloudMonthDaysRef, cloudMonthDayStaffRef, cloudMonthMetaRef, cloudRetryInterval, cloudSecurityPublicRef, cloudSecurityRef, cloudSelfDeletedDayNodes, cloudServerTimeOffsetRef, cloudVersionRef, setCloudActiveListenIsStaff, setCloudActiveListenMonth, setCloudApplyingRemote, setCloudConnRef, setCloudMonthDaySharedRef, setCloudMonthDaysRef, setCloudMonthDayStaffRef, setCloudMonthMetaRef, setCloudQueuedRemoteNodes, setCloudRetryInterval, setCloudSecurityPublicRef, setCloudSecurityRef, setCloudServerTimeOffsetRef, setCloudStaffSlotNeedsHydration, setCloudVersionRef, cloudLoadedMonths, cloudMergeHolds } from "../state/cloud-sync.js";
import { db } from "../state/core.js";
import { clearPendingDirtyMetaMonth } from "./01-cloud-config-core.js";
import { deleteRecentlyResetMetaBase } from "./01-has-month-custom-meta.js";
import { getMetaPseudoBase, setMetaPseudoBase } from "./03-conflict-backup.js";
import { detachStaffActiveSlotListeners } from "./08-detach-staff-active-slot-listeners.js";

// chạy fn trong lúc bật cờ "đang áp dữ liệu từ Cloud" (không đánh dấu bẩn / không đẩy ngược), luôn tắt cờ khi xong.
/**
 * @template T
 * @param {() => T} fn
 * @returns {T}
 */
export function withCloudApplyingRemote(fn) {
  const prev = cloudApplyingRemote;
  setCloudApplyingRemote(true);
  try { return fn(); } finally { setCloudApplyingRemote(prev); }
}

export function detachCloudListeners() {
  try { if (cloudMonthMetaRef) cloudMonthMetaRef.off(); } catch (e) { swallow(e, "06-remote-apply:34"); }
  try { if (cloudMonthDaysRef) cloudMonthDaysRef.off(); } catch (e) { swallow(e, "06-remote-apply:35"); }
  try { if (cloudMonthDayStaffRef) cloudMonthDayStaffRef.off(); } catch (e) { swallow(e, "06-remote-apply:36"); }
  try { if (cloudMonthDaySharedRef) cloudMonthDaySharedRef.off(); } catch (e) { swallow(e, "06-remote-apply:37"); }
  try { if (cloudSecurityRef) cloudSecurityRef.off(); } catch (e) { swallow(e, "06-remote-apply:38"); }
  try { if (cloudSecurityPublicRef) cloudSecurityPublicRef.off(); } catch (e) { swallow(e, "06-remote-apply:39"); }
  try { if (cloudVersionRef) cloudVersionRef.off(); } catch (e) { swallow(e, "06-remote-apply:40"); }
  try { if (cloudConnRef) cloudConnRef.off(); } catch (e) { swallow(e, "06-remote-apply:41"); }
  try { if (cloudServerTimeOffsetRef) cloudServerTimeOffsetRef.off(); } catch (e) { swallow(e, "06-remote-apply:42"); }
  if (typeof detachStaffActiveSlotListeners === "function") detachStaffActiveSlotListeners();
  if (cloudRetryInterval) { clearInterval(cloudRetryInterval); setCloudRetryInterval(null); }
  setCloudMonthMetaRef(null);
  setCloudMonthDaysRef(null);
  setCloudMonthDayStaffRef(null);
  setCloudMonthDaySharedRef(null);
  setCloudSecurityRef(null);
  setCloudSecurityPublicRef(null);
  setCloudVersionRef(null);
  setCloudConnRef(null);
  setCloudServerTimeOffsetRef(null);
  setCloudActiveListenMonth(null);
  setCloudActiveListenIsStaff(null);
  setCloudStaffSlotNeedsHydration(false);
  cloudInFlightKeys.clear();
  cloudHydratedFlushPending.clear();
  cloudSelfDeletedDayNodes.clear();
  setCloudQueuedRemoteNodes({});
  cloudLoadedMonths.clear();
  cloudMergeHolds.clear();
}

export function isUserCurrentlyTyping() {
  const el = document.activeElement;
  if (!el) return false;
  if (el.tagName === "TEXTAREA") return true;
  if (el.tagName === "INPUT" && !["button", "checkbox", "radio", "submit"].includes(el.type)) return true;
  return false;
}

/**
 * @param {string | number} mk
 */
export function ensureRemoteMonthContainer(mk) {
  if (!db[mk]) {
    db[mk] = {
      defaultSatSubmit: "Có",
      depositorKey: "toan",
      prevERP: 0,
      prevDV: 0,
      holidays: [],
      staff: JSON.parse(JSON.stringify(DEFAULT_STAFF)),
      mergeFrom: 1,
      mergeTo: 2,
      mergeSplitBM: null,
      mergeSplitDV: null,
      days: {}
    };
    for (let i = 1; i <= 31; i++) db[mk].days[i] = createEmptyDay();
  }
  return db[mk];
}

/**
 * @param {string} mk
 * @param {CloudPayloadNode | null} metaNode
 */
export function applyRemoteMetaNode(mk, metaNode) {
  if (!isValidMonthKey(mk) || !metaNode || typeof metaNode.payload !== "string") return { changed: false, needsPushBack: false };
  const m = ensureRemoteMonthContainer(mk);
  const metaKey = `${mk}/meta`;
  const baseMetaStr = cloudLastSyncedMap[metaKey] || getMetaPseudoBase(mk) || undefined;
  try {
    const remoteMeta = extractMonthMetaForCloud(JSON.parse(metaNode.payload));
    const remoteMetaStr = JSON.stringify(remoteMeta);
    const localMeta = extractMonthMetaForCloud(m);
    const localMetaStr = JSON.stringify(localMeta);
    if (remoteMetaStr === baseMetaStr && localMetaStr === remoteMetaStr) {
      return { changed: false, needsPushBack: false };
    }
    let needsPushBack = false;
    if (!isRealStaffAccount() && baseMetaStr && localMetaStr !== baseMetaStr && localMetaStr !== remoteMetaStr) {
      const mergedMeta = mergeMonthMetaThreeWay(JSON.parse(baseMetaStr), localMeta, remoteMeta);
      Object.assign(m, mergedMeta);
      if (JSON.stringify(extractMonthMetaForCloud(mergedMeta)) !== remoteMetaStr) needsPushBack = true;
    } else {
      const keepLocalPrunedAt = (!isRealStaffAccount() && !baseMetaStr && Number(localMeta.prunedAt) > 0 && !(Number(remoteMeta.prunedAt) > 0))
        ? Number(localMeta.prunedAt) : 0;
      const keepLocalBackedUpAt = (!isRealStaffAccount() && !baseMetaStr && Number(localMeta.backedUpAt) > Number(remoteMeta.backedUpAt))
        ? Number(localMeta.backedUpAt) : 0;
      Object.assign(m, remoteMeta);
      if (keepLocalPrunedAt > 0) { m.prunedAt = keepLocalPrunedAt; needsPushBack = true; }
      if (keepLocalBackedUpAt > 0) { m.backedUpAt = keepLocalBackedUpAt; needsPushBack = true; }
    }
    cloudLastSyncedMap[metaKey] = remoteMetaStr;
    if (!needsPushBack) {
      clearPendingDirtyMetaMonth(mk);
      deleteRecentlyResetMetaBase(mk);
    }
    if (getMetaPseudoBase(mk)) setMetaPseudoBase(mk, null);
    return { changed: localMetaStr !== JSON.stringify(extractMonthMetaForCloud(m)), needsPushBack };
  } catch {
    return { changed: false, needsPushBack: false };
  }
}
