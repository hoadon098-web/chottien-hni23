// V24.4: ô nhân viên sửa mà chưa gửi: gỡ khỏi danh sách chờ, đếm ngày chưa gửi trong tháng.
import { lsSetStrict, readStaffPendingSlots, swallow } from "./diag.js";
import { STAFF_PENDING_SLOTS_KEY } from "../pure/app-keys.js";
import { getMonthKey } from "./01-core-dialogs-state.js";
import { isRealStaffAccount } from "./session-role.js";
import { getStaffWriterSlots } from "./staff-self-edit.js";
import { createEmptyDay } from "../pure/data-sanitize.js";
import { hasSingleDayMeaningfulData } from "../pure/day-has-data.js";
import { extractDayForCloud } from "../pure/sync-core.js";
import { extractSharedDaySlice, extractStaffSlotSlice, sharedPayloadBody } from "../pure/sync-slot-projection.js";
import { cloudDeniedKeys, cloudLastSharedSyncedMap, cloudLastSlotSyncedMap, cloudLastSyncedMap, cloudRemoteDaySharedCache, cloudRemoteDayStaffCache } from "../state/cloud-sync.js";
import { cloudPendingDirtyKeys, db } from "../state/core.js";

/** @param {string} mk @param {number | string} dk @param {number} slot */
export function addStaffPendingSlot(mk, dk, slot) {
  if (!(slot >= 0 && slot <= 8)) return;
  const o = readStaffPendingSlots(); const k = `${mk}/${dk}`;
  const arr = Array.isArray(o[k]) ? o[k] : [];
  if (!arr.includes(slot)) arr.push(slot);
  o[k] = arr;
  try { lsSetStrict(STAFF_PENDING_SLOTS_KEY, JSON.stringify(o)); } catch (e) { swallow(e, "06-staff-code-unlock:214"); }
}

/** @param {string | number} dk @param {number[]} [slotsToRemoveOpt] @param {string | number} mk */
export function clearStaffPendingSlots(mk, dk, slotsToRemoveOpt) {
  const o = readStaffPendingSlots(); const k = `${mk}/${dk}`;
  if (!(k in o)) return;
  if (slotsToRemoveOpt !== undefined && slotsToRemoveOpt !== null) {
    const rem = new Set((slotsToRemoveOpt instanceof Set ? Array.from(slotsToRemoveOpt) : (Array.isArray(slotsToRemoveOpt) ? slotsToRemoveOpt : [slotsToRemoveOpt])).map(Number));
    const kept = (Array.isArray(o[k]) ? o[k] : []).filter(s => !rem.has(Number(s)));
    if (kept.length) o[k] = kept; else delete o[k];
  } else {
    delete o[k];
  }
  try { lsSetStrict(STAFF_PENDING_SLOTS_KEY, JSON.stringify(o)); } catch (e) { swallow(e, "06-staff-code-unlock:226"); }
}

export function countUnsyncedDaysThisMonth() {
  /** @type {number[]} */
  const out = [];
  try {
    const mk = getMonthKey();
    const m = db[mk];
    if (!m || !m.days) return out;
    const isStaffRole = isRealStaffAccount();
    for (let i = 1; i <= 31; i++) {
      const d = m.days[i];
      if (!d) continue;
      const key = `${mk}/day/${i}`;
      const clean = extractDayForCloud(d);
      const str = JSON.stringify(clean);
      const base = cloudLastSyncedMap[key];
      if (cloudDeniedKeys.has(key) && cloudDeniedKeys.get(key) === str) continue; // đã gửi cho QL ở mục "số gửi sau khóa sổ"
      if (isStaffRole) {
        if (base && str === base) continue;
        if (typeof cloudPendingDirtyKeys !== "undefined" && cloudPendingDirtyKeys.has(key)) { out.push(i); continue; }
        const baseObj = base ? extractDayForCloud(JSON.parse(base)) : extractDayForCloud(createEmptyDay());
        const slots = getStaffWriterSlots(mk, i);
        let staffDirty = false;
        for (const s of slots) {
          const slStr = JSON.stringify(extractStaffSlotSlice(clean, s));
          const bSlStr = JSON.stringify(extractStaffSlotSlice(baseObj, s));
          const slotSynced = (typeof cloudLastSlotSyncedMap !== "undefined") ? cloudLastSlotSyncedMap[`${mk}/dayStaff/${i}/${s}`] : undefined;
          const slotCached = (typeof cloudRemoteDayStaffCache !== "undefined") ? cloudRemoteDayStaffCache?.[mk]?.[String(i)]?.[String(s)]?.payload : undefined;
          if (slStr !== bSlStr && slStr !== slotSynced && slStr !== slotCached) { staffDirty = true; break; }
        }
        if (!staffDirty) {
          const shStr = JSON.stringify(extractSharedDaySlice(clean));
          const bShStr = JSON.stringify(extractSharedDaySlice(baseObj));
          const shSynced = (typeof cloudLastSharedSyncedMap !== "undefined") ? sharedPayloadBody(cloudLastSharedSyncedMap[`${mk}/dayShared/${i}`]) : undefined;
          const shCached = (typeof cloudRemoteDaySharedCache !== "undefined") ? sharedPayloadBody(cloudRemoteDaySharedCache?.[mk]?.[String(i)]?.payload) : undefined;
          if (shStr !== bShStr && shStr !== shSynced && shStr !== shCached) staffDirty = true;
        }
        if (staffDirty) out.push(i);
      } else if (base ? (str !== base) : hasSingleDayMeaningfulData(clean)) {
        out.push(i);
      }
    }
  } catch (e) { swallow(e, "03-device-presence:65"); }
  return out;
}
