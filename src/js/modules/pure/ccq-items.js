// V29.4: khoản CCQ (Chuyển chủ quyền không cấp SIM) của ngày và tiền của nó trong ô DV 098. Module thuần, cửa duy nhất được ghi:
// - danh sách day.bccsCcqItems, người nhận it.assignedStaffIdx và trạng thái it.status / it.applied,
// - ô day.vals.dv098 khi biết số gốc (ô DV 098 = số gốc + tiền các khoản NV đó đang nhận).
// Nơi khác chỉ quyết định khoản thuộc về ai, còn cộng trừ thì gọi hàm ở đây. Luật N và P trong tools/lint/architecture.mjs chặn ghi thẳng.
import { clampMoneyInt } from "./data-sanitize.js";
import { slotOf } from "./day-staff.js";
import { dropDaySplit } from "./day-split.js";

export const ALL_STAFF_SLOTS = [0, 1, 2, 3, 4, 5, 6, 7, 8];

// ---- Khoản thuộc về ai ----

/** Cột NV đang nhận khoản (đã cộng tiền), -1 = chưa ai nhận. @param {HniCcqItem | null | undefined} it @returns {number} */
export const ccqOwner = (it) => (it && it.status === "applied" ? slotOf(it.assignedStaffIdx) : -1);

/** Ghi người nhận khoản, KHÔNG đụng tới tiền. slot < 0 = không ai nhận, khoản chờ hoặc bị bỏ qua.
 * @param {HniCcqItem} it @param {number} slot @param {"pending" | "skipped"} [emptyStatus] @returns {HniCcqItem} */
export function setCcqOwner(it, slot, emptyStatus = "pending") {
  const has = slot >= 0;
  it.assignedStaffIdx = has ? slot : -1;
  it.status = has ? "applied" : emptyStatus;
  it.applied = has;
  return it;
}

/** Chép lựa chọn (ai nhận, trạng thái) từ bản khác của cùng khoản, KHÔNG đụng tới tiền. @param {HniCcqItem} it @param {HniCcqItem} from @returns {HniCcqItem} */
export function copyCcqChoice(it, from) {
  it.assignedStaffIdx = Number(from.assignedStaffIdx);
  it.status = from.status || (it.assignedStaffIdx >= 0 ? "applied" : "pending");
  it.applied = !!from.applied;
  return it;
}

/** Thay danh sách khoản của ngày, KHÔNG đụng tới tiền. @template {{ bccsCcqItems?: unknown }} T @param {T} day @param {T["bccsCcqItems"]} items @returns {void} */
export function setCcqItems(day, items) {
  day.bccsCcqItems = items;
}

// ---- Tiền ----

/** Tổng tiền một danh sách khoản. @param {unknown} list @returns {number} */
export const ccqListSum = (list) => (Array.isArray(list) ? list : []).reduce((/** @type {number} */ sum, /** @type {HniCcqItem} */ x) => sum + clampMoneyInt(x?.amount), 0);

/**
 * V28.4: ô DV 098 của mỗi NV luôn = số gốc + tiền các khoản CCQ NV đó đang nhận. Mọi bước gộp tính riêng số gốc và danh sách khoản
 * rồi cộng lại bằng hai hàm dưới. Trước đây mỗi bước tự cộng/trừ từng khoản nên hai máy đổi cùng lúc thì bị thiếu hoặc trừ hai lần.
 * @param {HniDay} day @param {number} s @returns {number} tiền các khoản NV s đang nhận
 */
export function ccqSumOfSlot(day, s) {
  return ccqListSum((Array.isArray(day?.bccsCcqItems) ? day.bccsCcqItems : []).filter((x) => ccqOwner(x) === s));
}
/** Số DV 098 gốc của NV s, chưa gồm khoản CCQ. @param {HniDay} day @param {number} s */
export const ccqFreeDv098 = (day, s) => (Number(day?.vals?.dv098?.[s]) || 0) - ccqSumOfSlot(day, s);

/** Ghi ô DV 098 của NV s = số gốc + tiền các khoản NV s đang nhận. @param {HniDay} day @param {number} s @param {number} raw số gốc @returns {boolean} số có đổi */
export function writeDv098FromRaw(day, s, raw) {
  const next = clampMoneyInt(raw + ccqSumOfSlot(day, s));
  if (next === day.vals.dv098[s]) return false;
  day.vals.dv098[s] = next;
  return true;
}

/** Cộng tiền một danh sách khoản vào ô DV 098 của NV s (cột NV gửi lên không kèm danh sách của ngày). @param {HniDay} day @param {number} s @param {unknown} list */
export function addCcqListToSlot(day, s, list) {
  day.vals.dv098[s] = clampMoneyInt((Number(day.vals.dv098[s]) || 0) + ccqListSum(list));
}

/** Chuyển khoản sang NV khác hoặc bỏ nhận (slot < 0): trừ người cũ, cộng người mới. @param {HniDay} day @param {HniCcqItem} it @param {number} slot
 * @param {"pending" | "skipped"} [emptyStatus] @returns {number[]} các cột có tiền đổi */
export function moveCcqItem(day, it, slot, emptyStatus = "pending") {
  const from = ccqOwner(it), to = slotOf(slot), amt = clampMoneyInt(it.amount), dv = day.vals.dv098;
  setCcqOwner(it, to, emptyStatus);
  if (from === to) return [];
  if (from >= 0) dv[from] = clampMoneyInt((Number(dv[from]) || 0) - amt);
  if (to >= 0) dv[to] = clampMoneyInt((Number(dv[to]) || 0) + amt);
  return [from, to].filter((s) => s >= 0);
}

/**
 * Thay danh sách khoản CCQ của ngày (sửa tại chỗ), số gốc giữ nguyên. Trả về các cột có số đổi.
 * @param {HniDay} day @param {HniCcqItem[]} items @param {Iterable<number>} slots các cột máy này đang giữ số
 * @returns {number[]}
 */
export function setCcqItemsKeepRaw(day, items, slots) {
  if (!day || !Array.isArray(day.vals?.dv098) || !Array.isArray(items) || typeof slots?.[Symbol.iterator] !== "function") return [];
  const raw = Array.from(slots, (s) => /** @type {[number, number]} */ ([s, ccqFreeDv098(day, s)]));
  setCcqItems(day, items);
  const changed = raw.filter(([s, r]) => writeDv098FromRaw(day, s, r)).map(([s]) => s);
  if (changed.length) dropDaySplit(day);
  return changed;
}

/** Xóa số của NV s (ô DV 098 đã về 0): các khoản người đó nhận quay về chờ. @param {HniDay} day @param {number} s @returns {void} */
export function unassignCcqOfClearedSlot(day, s) {
  if (Array.isArray(day.bccsCcqItems)) day.bccsCcqItems.forEach((it) => { if (it && it.status === "applied" && it.assignedStaffIdx === s) setCcqOwner(it, -1); });
}

/** Hoàn tác cột của NV s: số gốc theo bản khôi phục, tiền CCQ theo danh sách khoản sau khi khôi phục (khoản có thể đã sang người khác).
 * @param {HniDay} day @param {HniDay} restored @param {number} s @returns {void} */
export function restoreCcqOfSlot(day, restored, s) {
  if (Array.isArray(day.bccsCcqItems) && Array.isArray(restored.bccsCcqItems)) {
    const resMap = new Map(restored.bccsCcqItems.filter(x => x && x.id).map(x => [x.id, x]));
    day.bccsCcqItems.forEach(it => {
      const rIt = it && it.id ? resMap.get(it.id) : null;
      if (!rIt) return;
      const cur = Number(it.assignedStaffIdx), res = Number(rIt.assignedStaffIdx);
      if ((cur === s && (res === -1 || res === s)) || (cur === -1 && res === s)) copyCcqChoice(it, rIt);
    });
  }
  if (Array.isArray(restored.vals?.dv098)) writeDv098FromRaw(day, s, ccqFreeDv098(restored, s));
}
