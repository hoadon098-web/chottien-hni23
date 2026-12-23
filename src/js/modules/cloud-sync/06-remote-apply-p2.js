// Phần 2 của 06-remote-apply.js (V22.0: tách để mỗi file dưới 450 dòng code). File này chỉ import từ file gốc, file gốc không import ngược lại.
import { getCloudStoreId, getSavedCloudConfig } from "../core/cloud-config.js";
import { swallow } from "../core/diag.js";
import { isRealStaffAccount } from "../core/session-role.js";
import { BM_ROWS, DV_ROWS } from "../pure/app-constants.js";
import { createEmptyDay, isValidDayKey, isValidMonthKey } from "../pure/data-sanitize.js";
import { extractSharedDaySlice } from "../pure/sync-slot-projection.js";
import { cloudLastSlotSyncedMap, cloudRemoteDaySharedCache, cloudRemoteDayStaffCache, cloudUser, fbDb } from "../state/cloud-sync.js";
import { db } from "../state/core.js";
import { managerPreviewStaffMode } from "../state/undo-auth-admin.js";
import { getCloudNowMs } from "./01-cloud-config-core.js";

/**
 * @param {HniDay} obj
 * @param {HniDay | null} baseObj
 * @param {number} nowTs
 * @param {boolean} forceAll
 * @param {string} mkOpt
 * @param {string} dkOpt
 */
export function stampManagerMergedTimestamps(obj, baseObj, nowTs, forceAll, mkOpt, dkOpt) {
  if (!obj || typeof obj !== "object") return;
  if (!obj.slotMergedAt || typeof obj.slotMergedAt !== "object" || Array.isArray(obj.slotMergedAt)) obj.slotMergedAt = {};
  const ts = Math.max(1, Math.round(Number(nowTs) || getCloudNowMs()));
  const remoteStaffMap = (mkOpt && dkOpt && cloudRemoteDayStaffCache && cloudRemoteDayStaffCache[mkOpt])
    ? (cloudRemoteDayStaffCache[mkOpt][String(dkOpt)] || null)
    : null;
  const remoteSharedTs = (mkOpt && dkOpt && cloudRemoteDaySharedCache && cloudRemoteDaySharedCache[mkOpt])
    ? Math.round(Number(cloudRemoteDaySharedCache[mkOpt][String(dkOpt)]?.updatedAt) || 0)
    : 0;
  if (obj.locked || forceAll) {
    for (let s = 0; s <= 8; s++) {
      const ks = String(s);
      const rTs = Math.round(Number(remoteStaffMap?.[ks]?.updatedAt) || 0);
      obj.slotMergedAt[ks] = Math.max(Number(obj.slotMergedAt[ks]) || 0, ts, rTs);
    }
    obj.sharedMergedAt = Math.max(Number(obj.sharedMergedAt) || 0, ts, remoteSharedTs);
    return;
  }
  const base = baseObj || createEmptyDay();
  for (let s = 0; s <= 8; s++) {
    const ks = String(s);
    let touched = JSON.stringify(obj.staffDenoms?.[s]) !== JSON.stringify(base.staffDenoms?.[s])
      || (obj.staffNotes?.[s] || "") !== (base.staffNotes?.[s] || "")
      || (obj.staffShifts?.[s] || "ca2") !== (base.staffShifts?.[s] || "ca2")
      || JSON.stringify(obj.staffConfirms?.[s] || null) !== JSON.stringify(base.staffConfirms?.[s] || null)
      || JSON.stringify(obj.ckClaims?.[s] || []) !== JSON.stringify(base.ckClaims?.[s] || [])
      || JSON.stringify(obj.cardClaims?.[s] || []) !== JSON.stringify(base.cardClaims?.[s] || []);
    if (!touched) {
      touched = [...BM_ROWS, ...DV_ROWS].some(r => (Number(obj.vals?.[r.key]?.[s]) || 0) !== (Number(base.vals?.[r.key]?.[s]) || 0));
    }
    if (!touched) {
      /** @param {unknown} arr */
      const slotCards = (arr) => (Array.isArray(arr) ? arr : []).filter(it => it && Number(it.staffIdx) === s);
      touched = JSON.stringify(slotCards(obj.cardItems)) !== JSON.stringify(slotCards(base.cardItems));
    }
    if (touched) {
      const rTs = Math.round(Number(remoteStaffMap?.[ks]?.updatedAt) || 0);
      // V20.1: đã có bản NV trên Cloud mà máy này đã đọc -> chỉ đánh dấu "đã gộp tới" đúng mốc bản NV đó.
      // Trước đây lấy giờ hiện tại của máy QL: bản NV MỚI HƠN ghi lên trong lúc QL đang gộp (chưa kịp đọc)
      // có mốc nhỏ hơn giờ QL nên bị coi là đã gộp và bị xóa -> mất lần sửa thứ 2 của NV.
      obj.slotMergedAt[ks] = Math.max(Number(obj.slotMergedAt[ks]) || 0, rTs > 0 ? rTs : ts);
    }
  }
  if (JSON.stringify(extractSharedDaySlice(obj)) !== JSON.stringify(extractSharedDaySlice(base))) {
    obj.sharedMergedAt = Math.max(Number(obj.sharedMergedAt) || 0, ts, remoteSharedTs);
  }
}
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
  if (dayObj && typeof dayObj === "object") {
    if (!dayObj.slotMergedAt || typeof dayObj.slotMergedAt !== "object" || Array.isArray(dayObj.slotMergedAt)) dayObj.slotMergedAt = {};
    dayObj.slotMergedAt[ks] = Math.max(Number(dayObj.slotMergedAt[ks]) || 0, getCloudNowMs(), rTs);
  }
  if (fbDb && cloudUser && !isRealStaffAccount() && !managerPreviewStaffMode) {
    try {
      const storeId = getCloudStoreId(getSavedCloudConfig());
      fbDb.ref(`stores/${storeId}/months/${mk}/dayStaff/${dKeyStr}/${ks}`).remove().catch(() => {});
    } catch (e) { swallow(e, "06-remote-apply:422"); }
  }
}
