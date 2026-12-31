// V30.0: ngày hoặc tháng bị máy khác xóa trên Cloud (tách từ 13-push-staff.js): cất số chưa gửi rồi mới xóa trên máy.
import { lsSetStrict, readStaffPendingSlots, swallow } from "../core/diag.js";
import { isRealStaffAccount } from "../core/session-role.js";
import { recordCloudMonthSize } from "../core/cloud-usage.js";
import { hasSingleDayMeaningfulData } from "../pure/day-has-data.js";
import { STAFF_PENDING_SLOTS_KEY } from "../pure/app-keys.js";
import { createEmptyDay, isValidDayKey } from "../pure/data-sanitize.js";
import { hasManagerBusinessDayDiff } from "../pure/sync-conflicts.js";
import { extractDayForCloud, extractMonthMetaForCloud, extractMonthMetaStaffForCloud } from "../pure/sync-core.js";
import { cloudDeniedKeys, cloudForceOverwriteKeys, cloudHydratedFlushPending, cloudLastSyncedMap, cloudSelfDeletedDayNodes, cloudSoftForceKeys, cloudStaffSlotPushBackKeys, setCloudApplyingRemote } from "../state/cloud-sync.js";
import { cloudPendingDirtyKeys, db } from "../state/core.js";
import { clearPendingDirtyMetaMonth } from "./01-cloud-config-core.js";
import { clearPendingMonthPruneForCloud } from "../core/cloud-pending.js";
import { addPendingDirtyMetaMonth, clearCloudDayCaches, hasMonthCustomMeta } from "./01-has-month-custom-meta.js";
import { setMetaPseudoBase } from "../core/cloud-meta-base.js";
import { persistCloudBaseMap, saveCloudConflictBackup } from "./03-persist-cloud-base-map.js";
import { ensureRemoteMonthContainer } from "./06-remote-apply.js";
import { forgetCloud, forgetCloudPrefix } from "../state/cloud-known.js";
import { dropQueuedMonth } from "./09b-remote-queue.js";

/**
 * @param {string | number} mk
 */
export function clearCloudMonthStateLocal(mk) {
  forgetCloud("dayStaff", [mk]);
  forgetCloud("dayShared", [mk]);
  forgetCloud("dayPublic", [mk]);
  forgetCloud("daySlots", [mk]);
  const pfx = mk + "/";
  for (const t of /** @type {const} */ (["base", "slotSent", "slotTs", "sharedSent"])) forgetCloudPrefix(t, pfx);
  [cloudForceOverwriteKeys, cloudSoftForceKeys, cloudStaffSlotPushBackKeys, cloudPendingDirtyKeys, cloudHydratedFlushPending].forEach(st => {
    Array.from(st).forEach(k => { if (k.startsWith(pfx)) st.delete(k); });
  });
  Array.from(cloudDeniedKeys.keys()).forEach(k => { if (k.startsWith(pfx)) cloudDeniedKeys.delete(k); });
  Array.from(cloudSelfDeletedDayNodes.keys()).forEach(k => { if (k.startsWith(pfx)) cloudSelfDeletedDayNodes.delete(k); });
  dropQueuedMonth(mk);
  try {
    const sp = readStaffPendingSlots();
    let chg = false;
    Object.keys(sp).forEach(k => { if (k.startsWith(pfx)) { delete sp[k]; chg = true; } });
    if (chg) lsSetStrict(STAFF_PENDING_SLOTS_KEY, JSON.stringify(sp));
  } catch (e) { swallow(e, "01-cloud-config-core:269"); }
  try { clearPendingDirtyMetaMonth(mk); } catch (e) { swallow(e, "01-cloud-config-core:270"); }
  try { clearPendingMonthPruneForCloud(mk); } catch (e) { swallow(e, "01-cloud-config-core:271"); }
  try { setMetaPseudoBase(mk, null); } catch (e) { swallow(e, "01-cloud-config-core:272"); }
  try { recordCloudMonthSize(mk, null); } catch (e) { swallow(e, "01-cloud-config-core:273"); }
}

/**
 * @param {string} mk
 * @param {string | number} dk
 * @param {boolean} [skipPersist]
 */
export function applyRemoteDayRemoval(mk, dk, skipPersist) {
  const dKey = `${mk}/day/${dk}`;
  const m = ensureRemoteMonthContainer(mk);
  const localHas = hasSingleDayMeaningfulData(m.days[dk]);
  const baseBefore = cloudLastSyncedMap[dKey];
  if (localHas) {
    try {
      // Ngày chỉ có dấu khóa / nhật ký tự khóa thì không có số nào để mất.
      if (hasManagerBusinessDayDiff(m.days[dk], baseBefore ? JSON.parse(baseBefore) : createEmptyDay(), false)) saveCloudConflictBackup(mk, dk, m.days[dk], "Ngày đã bị XÓA trên Cloud bởi máy khác trong khi máy này còn số liệu chưa đồng bộ");
    } catch (e) { swallow(e, "01-cloud-config-core:353"); }
  }
  clearCloudDayCaches(mk, dk);
  if (localHas) {
    setCloudApplyingRemote(true);
    try { m.days[dk] = createEmptyDay(); } finally { setCloudApplyingRemote(false); }
    return true;
  }
  if (!skipPersist) persistCloudBaseMap();
  return false;
}

/**
 * @param {string | number} mk
 * @param {boolean} [skipPersist]
 */
export function handleRemoteMetaRemoved(mk, skipPersist) {
  const mKey = `${mk}/meta`;
  const oldBaseMetaStr = cloudLastSyncedMap[mKey];
  const m = db?.[mk];
  if (!oldBaseMetaStr) {
    if (m && !isRealStaffAccount() && hasMonthCustomMeta(mk, m)) {
      addPendingDirtyMetaMonth(mk);
    }
    return false;
  }
  const curMetaStr = m ? JSON.stringify(isRealStaffAccount() ? extractMonthMetaStaffForCloud(m) : extractMonthMetaForCloud(m)) : "";
  const hasLocalMetaEdit = !!(m && !isRealStaffAccount() && curMetaStr !== oldBaseMetaStr);
  const hasUnsynced = hasLocalMetaEdit || !!(m && m.days && Object.keys(m.days).some(dk => isValidDayKey(dk) && m.days[dk] && hasSingleDayMeaningfulData(m.days[dk]) && (!cloudLastSyncedMap[`${mk}/day/${dk}`] || JSON.stringify(extractDayForCloud(m.days[dk])) !== cloudLastSyncedMap[`${mk}/day/${dk}`])));
  if (hasUnsynced) {
    forgetCloud("base", [mKey]);
    setMetaPseudoBase(mk, null);
    if (hasLocalMetaEdit || (m && !isRealStaffAccount() && hasMonthCustomMeta(mk, m))) {
      addPendingDirtyMetaMonth(mk);
    }
    if (!skipPersist) persistCloudBaseMap();
    return false;
  }
  clearCloudMonthStateLocal(mk);
  delete db[mk];
  ensureRemoteMonthContainer(mk);
  return true;
}
