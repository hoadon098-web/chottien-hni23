// V24.4: đánh dấu phần số cần gửi đè lên Cloud / bỏ bản của nhân viên khi Quản lý vừa sửa (chỉ ghi dấu, việc gửi do cloud-sync/).
import { getCloudStoreId, getSavedCloudConfig } from "./cloud-config.js";
import { swallow } from "./diag.js";
import { isRealStaffAccount } from "./session-role.js";
import { isValidDayKey, isValidMonthKey } from "../pure/data-sanitize.js";
import { cloudLastSlotSyncedMap, cloudRemoteDayStaffCache, fbDb, cloudForceOverwriteKeys, cloudSoftForceKeys } from "../state/cloud-sync.js";
import { db } from "../state/core.js";
import { cloudUser, managerPreviewStaffMode } from "../state/session.js";
import { undoStaffSlotArrivalAt } from "../state/undo.js";

/**
 * @param {string} mk
 * @param {string | number} dk
 * @param {number} slot
 */
export function clearCloudStaffSlotOverlay(mk, dk, slot) {
  const s = Number(slot);
  if (!isValidMonthKey(mk) || !isValidDayKey(dk) || !Number.isInteger(s) || s < 0 || s > 8) return;
  const ks = String(s);
  const dKeyStr = String(dk);
  const rTs = Math.round(Number(cloudRemoteDayStaffCache?.[mk]?.[dKeyStr]?.[ks]?.updatedAt) || 0);
  if (cloudRemoteDayStaffCache?.[mk]?.[dKeyStr]) {
    delete cloudRemoteDayStaffCache[mk][dKeyStr][ks];
  }
  delete cloudLastSlotSyncedMap[`${mk}/dayStaff/${dKeyStr}/${ks}`];
  const dayObj = db?.[mk]?.days?.[dk];
  let seenTs = rTs;
  if (dayObj && typeof dayObj === "object") {
    if (!dayObj.slotMergedAt || typeof dayObj.slotMergedAt !== "object" || Array.isArray(dayObj.slotMergedAt)) dayObj.slotMergedAt = {};
    // V25.5: chỉ đánh dấu và xóa bản NV mà máy này ĐÃ THẤY. Trước đây lấy giờ hiện tại rồi xóa thẳng: QL sửa lúc mất mạng
    // (hoặc đúng lúc NV đang gửi) thì bản NV chưa kịp tới máy QL cũng bị xóa theo.
    const prevTs = Number(dayObj.slotMergedAt[ks]) || 0;
    seenTs = Math.max(prevTs, rTs);
    dayObj.slotMergedAt[ks] = seenTs + 1;
  }
  if (fbDb && cloudUser && !isRealStaffAccount() && !managerPreviewStaffMode) {
    try {
      const storeId = getCloudStoreId(getSavedCloudConfig());
      fbDb.ref(`stores/${storeId}/months/${mk}/dayStaff/${dKeyStr}/${ks}`)
        .transaction(/** @returns {unknown} */ (cur) => (cur && (Number(cur.updatedAt) || 0) <= seenTs ? null : undefined))
        .catch(() => {});
    } catch (e) { swallow(e, "06-remote-apply:422"); }
  }
}

/**
 * @param {string} mk
 * @param {number} dk
 */
export function markDayForceOverwriteForCloud(mk, dk) {
  if (!cloudUser || (typeof managerPreviewStaffMode !== "undefined" && managerPreviewStaffMode)) return;
  const k = `${mk}/day/${dk}`;
  // Ngày đã nằm trong lệnh ghi đè "cứng" (khôi phục từ file) thì giữ nguyên lệnh cứng.
  if (!cloudForceOverwriteKeys.has(k)) cloudSoftForceKeys.add(k);
  cloudForceOverwriteKeys.add(k);
}

/** @param {string} mk @param {string | number} dk @param {number} slot */
export function noteRemoteStaffSlotArrival(mk, dk, slot) {
  const s = Number(slot);
  if (!(s >= 0 && s <= 8)) return;
  undoStaffSlotArrivalAt[`${mk}/${dk}/${s}`] = Date.now();
}

/** @param {string} mk @param {number} dayNum @param {number[]} slots */
export function clearMgrTouchedStaffOverlays(mk, dayNum, slots) {
  if (isRealStaffAccount()) return;
  if (typeof managerPreviewStaffMode !== "undefined" && managerPreviewStaffMode) return;
  const uniq = new Set((Array.isArray(slots) ? slots : [slots]).map(Number).filter(s => Number.isInteger(s) && s >= 0 && s <= 8));
  uniq.forEach(s => clearCloudStaffSlotOverlay(mk, dayNum, s));
}

// Ghi đè "cứng" cả tháng: chỉ dùng khi người dùng đã xác nhận KHÔI PHỤC từ file (được phép đè cả ngày đã khóa).
/**
 * @param {string} mk
 */
export function markMonthForceOverwriteForCloud(mk) {
  if (!cloudUser || (typeof managerPreviewStaffMode !== "undefined" && managerPreviewStaffMode)) return;
  cloudForceOverwriteKeys.add(`${mk}/meta`);
  for (let i = 1; i <= 31; i++) {
    cloudForceOverwriteKeys.add(`${mk}/day/${i}`);
    cloudSoftForceKeys.delete(`${mk}/day/${i}`);
  }
}

export function markAllMonthsForceOverwriteForCloud() {
  Object.keys(db || {}).forEach(mk => markMonthForceOverwriteForCloud(mk));
}
