// V27.3: máy Quản lý gộp ô Nhân viên: phân biệt ô Quản lý vừa sửa (chưa gửi) với ô chỉ chép từ bản Nhân viên gửi lên.
import { ckItemBaseId } from "../pure/ckdv-merge.js";
import { extractDayForCloud } from "../pure/sync-core.js";
import { mergeDayThreeWay } from "../pure/sync-merge.js";
import { applyStaffSlotOverlayToDay, extractStaffSlotSlice } from "../pure/sync-slot-projection.js";
import { cloudLastSlotSyncedMap } from "../state/cloud-sync.js";

/**
 * V28.1: so cột bỏ qua dayLog. Nhật ký trên máy Quản lý có dòng của người khác và bị cắt bớt khi dài nên hay khác bản Nhân viên gửi,
 * trước đây vì thế cột chỉ chép từ Nhân viên bị coi là "Quản lý vừa sửa" và số Nhân viên sửa lại bị số cũ đè.
 * @param {object | null} slice @returns {string}
 */
const sliceKey = (slice) => JSON.stringify({ ...slice, dayLog: undefined });
/** @param {HniDay} day @param {number} s */
const slotStr = (day, s) => sliceKey(extractStaffSlotSlice(day, s));
/** @param {string | undefined} payload @returns {string | null} */
function payloadKey(payload) {
  if (!payload) return null;
  try { return sliceKey(JSON.parse(payload)); } catch { return null; }
}
/** @param {HniDay} day @param {number} s */
const slotTs = (day, s) => Number(day.slotMergedAt?.[String(s)]) || 0;

/** Quản lý đã sửa cột s trên máy này mà chưa gửi? prevPayload: bản Nhân viên gần nhất máy này đã nhận.
 * @param {HniDay} day @param {HniDay} baseDay @param {number} s @param {string | undefined} prevPayload */
export function isMgrSlotEdited(day, baseDay, s, prevPayload) {
  const cur = slotStr(day, s);
  return !day.locked && cur !== slotStr(baseDay, s) && cur !== payloadKey(prevPayload);
}

/** Bản Nhân viên mới tới đúng cột Quản lý đang sửa dở: gộp 3 chiều từng ô, không lấy cả cột của Nhân viên.
 * @param {HniDay} cur @param {HniDay} baseDay @param {number} s @param {HniStaffSlotNode} node */
export function mergeStaffNodeIntoEditedSlot(cur, baseDay, s, node) {
  const baseClone = JSON.parse(JSON.stringify(baseDay));
  if (baseClone.slotMergedAt && typeof baseClone.slotMergedAt === "object") delete baseClone.slotMergedAt[String(s)];
  const ov = applyStaffSlotOverlayToDay(baseClone, s, node);
  if (!ov.applied) return { ...ov, day: cur };
  const day = mergeDayThreeWay(baseDay, cur, ov.day, false, -1).merged;
  day.ckClaims[s] = [...day.ckClaims[s], ...claimsOfUnseenFile(cur, ov.day.ckClaims[s]).filter((id) => !day.ckClaims[s].includes(id))];
  return { ...ov, day };
}

/**
 * V28.1: khoản CK DV Nhân viên chọn trong file mới mà máy này chưa nhận file đó (cột tới trước, file tới sau). Bước gộp bỏ khoản không có
 * trong file trên máy nhưng tiền vẫn cộng, nên khoản hiện "chưa ai nhận" và người khác nhận được lần nữa. Các khoản này phải giữ lại.
 * @param {HniDay} day @param {string[]} claims @returns {string[]}
 */
function claimsOfUnseenFile(day, claims) {
  const rep = day.ckDvReport;
  const known = new Set([...(rep?.items || []), ...(rep?.excludedItems || [])].map(ckItemBaseId));
  return rep?.pruned ? [] : claims.filter((id) => !known.has(id.split("#")[0]));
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
    if (!payload || cur !== payloadKey(payload) || slotTs(remote, s) <= slotTs(local, s) || cur === slotStr(base, s)) continue;
    const clone = JSON.parse(JSON.stringify(out));
    if (clone.slotMergedAt) delete clone.slotMergedAt[String(s)];
    const ov = applyStaffSlotOverlayToDay(clone, s, { payload, updatedAt: slotTs(local, s) });
    if (ov.applied && !ov.ccqAdjusted && !ov.ckAdjusted) out = ov.day;
  }
  return out === base ? base : extractDayForCloud(out);
}
