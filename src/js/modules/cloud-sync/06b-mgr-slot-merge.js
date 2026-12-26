// V27.3: máy Quản lý gộp ô Nhân viên: phân biệt ô Quản lý vừa sửa (chưa gửi) với ô chỉ chép từ bản Nhân viên gửi lên.
import { extractDayForCloud } from "../pure/sync-core.js";
import { mergeDayThreeWay } from "../pure/sync-merge.js";
import { applyStaffSlotOverlayToDay, extractStaffSlotSlice } from "../pure/sync-slot-projection.js";
import { cloudLastSlotSyncedMap } from "../state/cloud-sync.js";

/** @param {HniDay} day @param {number} s */
const slotStr = (day, s) => JSON.stringify(extractStaffSlotSlice(day, s));
/** @param {HniDay} day @param {number} s */
const slotTs = (day, s) => Number(day.slotMergedAt?.[String(s)]) || 0;

/** Quản lý đã sửa cột s trên máy này mà chưa gửi? prevPayload: bản Nhân viên gần nhất máy này đã nhận.
 * @param {HniDay} day @param {HniDay} baseDay @param {number} s @param {string | undefined} prevPayload */
export function isMgrSlotEdited(day, baseDay, s, prevPayload) {
  const cur = slotStr(day, s);
  return !day.locked && cur !== slotStr(baseDay, s) && cur !== prevPayload;
}

/** Bản Nhân viên mới tới đúng cột Quản lý đang sửa dở: gộp 3 chiều từng ô, không lấy cả cột của Nhân viên.
 * @param {HniDay} cur @param {HniDay} baseDay @param {number} s @param {HniStaffSlotNode} node */
export function mergeStaffNodeIntoEditedSlot(cur, baseDay, s, node) {
  const baseClone = JSON.parse(JSON.stringify(baseDay));
  if (baseClone.slotMergedAt && typeof baseClone.slotMergedAt === "object") delete baseClone.slotMergedAt[String(s)];
  const ov = applyStaffSlotOverlayToDay(baseClone, s, node);
  return ov.applied ? { ...ov, day: mergeDayThreeWay(baseDay, cur, ov.day, false, -1).merged } : { ...ov, day: cur };
}

/**
 * Cột trên máy này chỉ là bản Nhân viên đã nhận (Quản lý không sửa) mà bản Cloud đã gộp bản Nhân viên MỚI HƠN:
 * đưa cột đó vào mốc, để bước gộp coi là "máy này không đổi" và lấy số mới của Cloud.
 * @param {string} mk @param {string} dk @param {HniDay} base @param {HniDay} local @param {HniDay} remote @returns {HniDay}
 */
export function rebaseAbsorbedSlots(mk, dk, base, local, remote) {
  if (base.locked) return base;
  let out = base;
  for (let s = 0; s <= 8; s++) {
    const payload = cloudLastSlotSyncedMap[`${mk}/dayStaff/${dk}/${s}`];
    const cur = slotStr(local, s);
    if (!payload || cur !== payload || slotTs(remote, s) <= slotTs(local, s) || cur === slotStr(base, s)) continue;
    const clone = JSON.parse(JSON.stringify(out));
    if (clone.slotMergedAt) delete clone.slotMergedAt[String(s)];
    const ov = applyStaffSlotOverlayToDay(clone, s, { payload, updatedAt: slotTs(local, s) });
    if (ov.applied && !ov.ccqAdjusted && !ov.ckAdjusted) out = ov.day;
  }
  return out === base ? base : extractDayForCloud(out);
}
