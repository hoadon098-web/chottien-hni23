// V22.1: tách từ 08-staff-active-slot.js để các module không còn vòng phụ thuộc (bỏ cổng core/ports.js).
// Gồm: detachStaffActiveSlotListeners, collectStaffHydrationDayKeys
import { getMonthKey } from "../core/01-core-dialogs-state.js";
import { readStaffPendingSlots, swallow } from "../core/diag.js";
import { isValidDayKey } from "../pure/data-sanitize.js";
import { vnDateParts } from "../pure/format-vn.js";
import { cloudHydratedFlushPending, cloudHydratingStaffSlots, cloudMonthDaySlotRef, cloudRemoteDayPublicCache, cloudRemoteDaySharedCache, cloudRemoteDayStaffCache, cloudStaffExtraRefs, setCloudActiveListenStaffSlot, setCloudActiveSlotHydratedOk, setCloudMonthDaySlotRef, setCloudStaffExtraRefs, setStaffSlotSyncSeq, staffSlotSyncSeq } from "../state/cloud-sync.js";
import { currentTab } from "../state/core.js";
import { getCloudNowMs } from "./01-cloud-config-core.js";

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
  /** @param {number} ms */
  const addDayIfMk = (ms) => {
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
