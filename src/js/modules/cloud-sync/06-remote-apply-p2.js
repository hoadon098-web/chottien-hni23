// Phần 2 của 06-remote-apply.js (V22.0: tách để mỗi file dưới 450 dòng code). File này chỉ import từ file gốc, file gốc không import ngược lại.
import { BM_ROWS, DV_ROWS } from "../pure/app-constants.js";
import { createEmptyDay } from "../pure/data-sanitize.js";
import { extractSharedDaySlice } from "../pure/sync-slot-projection.js";
import { cloudRemoteDaySharedCache, cloudRemoteDayStaffCache } from "../state/cloud-sync.js";
import { getCloudNowMs } from "../core/cloud-clock.js";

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
      // V25.5: chưa đọc được bản NV nào thì chỉ nhích mốc cũ lên 1, không lấy giờ hiện tại: máy QL mất mạng (hoặc mạng trễ)
      // lấy giờ hiện tại là đánh dấu "đã gộp" cả bản NV gửi trong lúc đó mà máy này chưa hề thấy -> xóa mất số của NV.
      const prevTs = Number(obj.slotMergedAt[ks]) || 0;
      obj.slotMergedAt[ks] = Math.max(prevTs, rTs > 0 ? rTs : prevTs + 1);
    }
  }
  if (JSON.stringify(extractSharedDaySlice(obj)) !== JSON.stringify(extractSharedDaySlice(base))) {
    // V25.5: như ô NV ở trên — chỉ đánh dấu tới bản dùng chung đã đọc, để báo cáo NV vừa nạp không bị coi là đã gộp.
    const prevShTs = Number(obj.sharedMergedAt) || 0;
    obj.sharedMergedAt = Math.max(prevShTs, remoteSharedTs > 0 ? remoteSharedTs : prevShTs + 1);
  }
}
