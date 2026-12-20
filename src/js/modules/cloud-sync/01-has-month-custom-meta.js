// V22.1: tách từ 01-cloud-config-core.js để các module không còn vòng phụ thuộc (bỏ cổng core/ports.js).
// Gồm: setRecentlyResetMetaBase, deleteRecentlyResetMetaBase, addPendingDirtyMetaMonth, markMonthRecentlyReset, buildInheritedMetaBaselineForMonth, hasMonthCustomMeta, hasAnyCustomMetaOrDirtyStaff, markMonthResetPendingForCloud, ...
import { getInheritedTemplateForNewMonth } from "../core/01-core-dialogs-state-p2.js";
import { safeStorageSet } from "../core/cloud-config.js";
import { lsRemove, swallow } from "../core/diag.js";
import { DEFAULT_STAFF } from "../pure/app-constants.js";
import { PENDING_DIRTY_META_MONTHS_KEY, PENDING_MONTH_PRUNES_KEY, PENDING_MONTH_RESETS_KEY, PENDING_RESET_META_BASE_KEY, RECENTLY_RESET_META_BASE_KEY } from "../pure/app-keys.js";
import { isValidMonthKey } from "../pure/data-sanitize.js";
import { extractMonthMetaForCloud } from "../pure/sync-core.js";
import { cloudDeniedKeys, cloudForceOverwriteKeys, cloudLastSharedSyncedMap, cloudLastSlotCommittedTsMap, cloudLastSlotSyncedMap, cloudLastSyncedMap, cloudRecentlyResetMetaBases, cloudRemoteDayPublicCache, cloudRemoteDaySharedCache, cloudRemoteDaySlotProjCache, cloudRemoteDayStaffCache, cloudSoftForceKeys, cloudStaffSlotPushBackKeys } from "../state/cloud-sync.js";
import { db } from "../state/core.js";
import { clearStaffPendingSlots } from "../undo-auth-admin/06-staff-code-unlock.js";
import { clearPendingDirtyMetaMonth, getRecentlyResetMetaBase, readPendingDirtyMetaMonths, readPendingPruneMonths, readPendingResetMetaBaselines, readPendingResetMonths, readRecentlyResetMetaBasesObj } from "./01-cloud-config-core.js";

/**
 * @param {string} mk
 * @param {string} valStr
 */
export function setRecentlyResetMetaBase(mk, valStr) {
  if (!isValidMonthKey(mk)) return;
  const v = typeof valStr === "string" ? valStr : "";
  cloudRecentlyResetMetaBases.set(mk, v);
  try {
    const obj = readRecentlyResetMetaBasesObj();
    obj[mk] = v;
    safeStorageSet(RECENTLY_RESET_META_BASE_KEY, JSON.stringify(obj));
  } catch (e) { swallow(e, "01-cloud-config-core:85"); }
}
/**
 * @param {string | number} mk
 */
export function deleteRecentlyResetMetaBase(mk) {
  cloudRecentlyResetMetaBases.delete(mk);
  try {
    const obj = readRecentlyResetMetaBasesObj();
    if (Object.prototype.hasOwnProperty.call(obj, mk)) {
      delete obj[mk];
      if (Object.keys(obj).length) safeStorageSet(RECENTLY_RESET_META_BASE_KEY, JSON.stringify(obj));
      else lsRemove(RECENTLY_RESET_META_BASE_KEY);
    }
  } catch (e) { swallow(e, "01-cloud-config-core:96"); }
}
/**
 * @param {string | number} mk
 */
export function addPendingDirtyMetaMonth(mk) {
  if (!isValidMonthKey(mk)) return;
  deleteRecentlyResetMetaBase(mk);
  const arr = readPendingDirtyMetaMonths();
  if (!arr.includes(mk)) {
    arr.push(mk);
    safeStorageSet(PENDING_DIRTY_META_MONTHS_KEY, JSON.stringify(arr));
  }
}
/**
 * @param {string} mk
 */
export function markMonthRecentlyReset(mk) {
  if (!isValidMonthKey(mk)) return;
  try {
    const baseObj = (typeof db === "object" && db && db[mk])
      ? extractMonthMetaForCloud(db[mk])
      : buildInheritedMetaBaselineForMonth(mk);
    setRecentlyResetMetaBase(mk, JSON.stringify(baseObj));
  } catch {
    setRecentlyResetMetaBase(mk, "");
  }
  clearPendingDirtyMetaMonth(mk);
}
/**
 * @param {string | number} mk
 */
export function buildInheritedMetaBaselineForMonth(mk) {
  const tpl = (typeof getInheritedTemplateForNewMonth === "function")
    ? getInheritedTemplateForNewMonth(mk)
    : { staff: JSON.parse(JSON.stringify(DEFAULT_STAFF)), defaultSatSubmit: "Có", depositorKey: "toan" };
  return extractMonthMetaForCloud({
    defaultSatSubmit: tpl.defaultSatSubmit,
    depositorKey: tpl.depositorKey,
    prevERP: 0,
    prevDV: 0,
    holidays: [],
    staff: tpl.staff,
    mergeFrom: 1,
    mergeTo: 2,
    mergeSplitBM: null,
    mergeSplitDV: null
  });
}
/**
 * @param {string | number} mk
 * @param {any} m
 */
export function hasMonthCustomMeta(mk, m) {
  if (!isValidMonthKey(mk) || !m || typeof m !== "object") return false;
  const curStr = JSON.stringify(extractMonthMetaForCloud(m));
  const inheritedStr = JSON.stringify(buildInheritedMetaBaselineForMonth(mk));
  const resetBaseStr = getRecentlyResetMetaBase(mk);
  if (resetBaseStr !== undefined) {
    return !resetBaseStr || (curStr !== resetBaseStr && curStr !== inheritedStr);
  }
  const defaultRawStr = JSON.stringify(extractMonthMetaForCloud({}));
  return curStr !== defaultRawStr && curStr !== inheritedStr;
}
/**
 * @param {Record<string, any>} dbObj
 */
export function hasAnyCustomMetaOrDirtyStaff(dbObj) {
  if (!dbObj || typeof dbObj !== "object") return false;
  const dirtyMetaSet = new Set(readPendingDirtyMetaMonths());
  const resetSet = new Set(readPendingResetMonths());
  const resetBases = resetSet.size ? readPendingResetMetaBaselines() : {};
  for (const mk of Object.keys(dbObj)) {
    if (!isValidMonthKey(mk)) continue;
    const m = dbObj[mk];
    if (!m || typeof m !== "object") continue;
    if (dirtyMetaSet.has(mk)) return true;
    if (resetSet.has(mk)) {
      if (mk in resetBases) {
        const curStr = JSON.stringify(extractMonthMetaForCloud(m));
        const inheritedNowStr = JSON.stringify(buildInheritedMetaBaselineForMonth(mk));
        if (curStr !== resetBases[mk] && curStr !== inheritedNowStr) return true;
        continue;
      }
    }
    if (hasMonthCustomMeta(mk, m)) return true;
  }
  return false;
}
/**
 * @param {string} mk
 */
export function markMonthResetPendingForCloud(mk) {
  if (!isValidMonthKey(mk)) return;
  const arr = readPendingResetMonths();
  if (!arr.includes(mk)) { arr.push(mk); safeStorageSet(PENDING_MONTH_RESETS_KEY, JSON.stringify(arr)); }
  try {
    if (typeof extractMonthMetaForCloud === "function") {
      const bases = readPendingResetMetaBaselines();
      const baseMetaObj = (typeof db === "object" && db && db[mk])
        ? extractMonthMetaForCloud(db[mk])
        : buildInheritedMetaBaselineForMonth(mk);
      bases[mk] = JSON.stringify(baseMetaObj);
      safeStorageSet(PENDING_RESET_META_BASE_KEY, JSON.stringify(bases));
    }
  } catch (e) { swallow(e, "01-cloud-config-core:199"); }
}
/**
 * @param {string} mk
 */
export function markMonthPrunePendingForCloud(mk) {
  if (!isValidMonthKey(mk)) return;
  const arr = readPendingPruneMonths();
  if (!arr.includes(mk)) { arr.push(mk); safeStorageSet(PENDING_MONTH_PRUNES_KEY, JSON.stringify(arr)); }
}
/**
 * @param {string | number} mk
 * @param {string | number} dk
 * @param {{ keepDayBase?: boolean }} [opts]
 */
export function clearCloudDayCaches(mk, dk, opts) {
  const dStr = String(dk);
  if (!(opts && opts.keepDayBase)) delete cloudLastSyncedMap[`${mk}/day/${dStr}`];
  if (cloudRemoteDayPublicCache[mk]) delete cloudRemoteDayPublicCache[mk][dStr];
  if (cloudRemoteDaySlotProjCache[mk]) delete cloudRemoteDaySlotProjCache[mk][dStr];
  if (cloudRemoteDayStaffCache[mk]) delete cloudRemoteDayStaffCache[mk][dStr];
  if (cloudRemoteDaySharedCache[mk]) delete cloudRemoteDaySharedCache[mk][dStr];
  for (let s = 0; s <= 8; s++) {
    delete cloudLastSlotSyncedMap[`${mk}/dayStaff/${dStr}/${s}`];
    delete cloudLastSlotCommittedTsMap[`${mk}/dayStaff/${dStr}/${s}`];
    cloudStaffSlotPushBackKeys.delete(`${mk}/dayStaff/${dStr}/${s}`);
  }
  delete cloudLastSharedSyncedMap[`${mk}/dayShared/${dStr}`];
  cloudDeniedKeys.delete(`${mk}/day/${dStr}`);
  cloudForceOverwriteKeys.delete(`${mk}/day/${dStr}`);
  cloudSoftForceKeys.delete(`${mk}/day/${dStr}`);
  try { if (typeof clearStaffPendingSlots === "function") clearStaffPendingSlots(mk, dStr); } catch (e) { swallow(e, "01-cloud-config-core:247"); }
}
