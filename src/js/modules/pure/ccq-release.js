import { clampMoneyInt } from "./data-sanitize.js";
import { dropDaySplit } from "./day-split.js";

// V27.3: Nhân viên bỏ nhận khoản CCQ (tiền chờ quyết toán của BCCS2). Module thuần.
// Bản cột NV đã trừ tiền khoản đó, nên khoản cũng phải về trạng thái chờ. Nếu máy Quản lý giữ "đã nhận" thì mất tiền ở cả hai nơi.

/**
 * V28.4: ô DV 098 của mỗi NV luôn = số gốc + tiền các khoản CCQ NV đó đang nhận. Mọi bước gộp tính riêng số gốc và danh sách khoản
 * rồi cộng lại bằng hai hàm dưới. Trước đây mỗi bước tự cộng/trừ từng khoản nên hai máy đổi cùng lúc thì bị thiếu hoặc trừ hai lần.
 * @param {HniDay} day @param {number} s @returns {number} tiền các khoản NV s đang nhận
 */
export function ccqSumOfSlot(day, s) {
  return (Array.isArray(day?.bccsCcqItems) ? day.bccsCcqItems : [])
    .reduce((sum, x) => sum + ((x && x.status === "applied" && Number(x.assignedStaffIdx) === s) ? clampMoneyInt(x.amount) : 0), 0);
}
/** Số DV 098 gốc của NV s, chưa gồm khoản CCQ. @param {HniDay} day @param {number} s */
export const ccqFreeDv098 = (day, s) => (Number(day?.vals?.dv098?.[s]) || 0) - ccqSumOfSlot(day, s);

/**
 * Thay danh sách khoản CCQ của ngày (sửa tại chỗ), số gốc giữ nguyên. Trả về các cột có số đổi.
 * @param {HniDay} day @param {HniCcqItem[]} items @param {Iterable<number>} slots các cột máy này đang giữ số
 * @returns {number[]}
 */
export function setCcqItemsKeepRaw(day, items, slots) {
  if (!day || !Array.isArray(day.vals?.dv098) || !Array.isArray(items) || typeof slots?.[Symbol.iterator] !== "function") return [];
  const raw = Array.from(slots, (s) => /** @type {[number, number]} */ ([s, ccqFreeDv098(day, s)]));
  day.bccsCcqItems = items;
  return raw.filter(([s, r]) => {
    const next = clampMoneyInt(r + ccqSumOfSlot(day, s));
    if (next === (Number(day.vals.dv098[s]) || 0)) return false;
    day.vals.dv098[s] = next;
    dropDaySplit(day);
    return true;
  }).map(([s]) => s);
}
export const ALL_STAFF_SLOTS = [0, 1, 2, 3, 4, 5, 6, 7, 8];

/**
 * Các khoản ngày đang ghi NV đã nhận, nhưng chính NV đó đã bỏ: cột NV mới nhất (đã gộp vào ngày, Quản lý chưa sửa lại) không còn khoản này.
 * @param {HniDay} day @param {HniCcqItem[]} sharedItems danh sách khoản trong phần chung NV gửi @param {Record<string, { payload?: string, updatedAt?: number }>} slotNodes
 * @param {boolean} [beforeMerge] V28.1: xét trước khi gộp cột NV (bản cột mới hơn mốc trong ngày cũng tính)
 * @param {(x: HniCcqItem, s: number, nodeTs: number) => boolean} [staffKnew] V28.4: NV đã biết khoản này mang tên mình chưa. Chưa biết thì không phải NV bỏ
 * @returns {Map<string, HniCcqItem>} mã khoản -> bản mới của khoản
 */
export function listStaffReleasedCcq(day, sharedItems, slotNodes, beforeMerge, staffKnew) {
  /** @type {Map<string, HniCcqItem>} */
  const out = new Map();
  if (!day || !Array.isArray(day.bccsCcqItems) || !Array.isArray(sharedItems)) return out;
  const incById = new Map(sharedItems.filter(x => x && x.id).map(x => [x.id, x]));
  day.bccsCcqItems.forEach(x => {
    const s = Number(x && x.assignedStaffIdx);
    if (!x || !x.id || x.status !== "applied" || !(s >= 0 && s <= 8)) return;
    const inc = incById.get(x.id);
    if (!inc || (inc.status === "applied" && Number(inc.assignedStaffIdx) === s)) return;
    const node = slotNodes ? slotNodes[String(s)] : null;
    if (!node || typeof node.payload !== "string") return;
    const nodeTs = Math.round(Number(node.updatedAt) || 0), mergedTs = Number(day.slotMergedAt?.[String(s)]) || 0;
    // V28.4: bản cột bằng mốc trong ngày là Quản lý đã gộp rồi mà vẫn để khoản này cho NV, không phải NV vừa bỏ
    if (beforeMerge ? nodeTs <= mergedTs : nodeTs !== mergedTs) return;
    if (typeof staffKnew === "function" && !staffKnew(x, s, nodeTs)) return;
    /** @type {{ ccqApplied?: HniCcqItem[] } | null} */
    let slice = null;
    try { slice = JSON.parse(node.payload); } catch { return; }
    if ((Array.isArray(slice?.ccqApplied) ? slice.ccqApplied : []).some(c => c && c.id === x.id)) return;
    out.set(x.id, inc);
  });
  return out;
}

/** Ghi trạng thái mới cho các khoản NV đã bỏ và trừ tiền khoản đó. @param {HniDay} day @param {Map<string, HniCcqItem>} released @returns {HniDay} */
export function releaseCcqItems(day, released) {
  if (!released || !released.size || !day || !Array.isArray(day.vals?.dv098) || !Array.isArray(day.bccsCcqItems)) return day;
  const out = { ...day, vals: { ...day.vals, dv098: [...day.vals.dv098] } };
  setCcqItemsKeepRaw(out, day.bccsCcqItems.map(x => (x && released.has(x.id)) ? JSON.parse(JSON.stringify(released.get(x.id))) : x), ALL_STAFF_SLOTS);
  return out;
}

/**
 * V28.1: khoản chính NV này vừa nhận hoặc vừa bỏ mà CHƯA gửi lên. Tin phần chung của máy khác còn ghi trạng thái cũ thì giữ lựa chọn của máy này,
 * không thì hai NV nhận hai khoản khác nhau cùng lúc là người gửi sau bị bỏ khoản và trừ mất tiền.
 * @param {HniCcqItem} mine @param {HniCcqItem} incoming @param {HniCcqItem | undefined} synced bản Cloud đã biết gần nhất @param {Set<number>} mySlots
 * @returns {boolean}
 */
export function isUnsentOwnCcqChoice(mine, incoming, synced, mySlots) {
  if (!mine || !incoming || !synced || !(mySlots instanceof Set)) return false;
  /** @param {HniCcqItem} x */
  const isMine = (x) => x.status === "applied" && mySlots.has(Number(x.assignedStaffIdx));
  if (isMine(mine)) return !isMine(synced) && incoming.status !== "applied" && incoming.status !== "skipped";
  return isMine(synced) && mine.status !== "applied" && isMine(incoming);
}

/** Danh sách khoản CCQ theo mã trong bản ngày đã đồng bộ gần nhất. @param {string | undefined} dayStr @returns {Map<string, HniCcqItem>} */
export function syncedCcqById(dayStr) {
  try { return new Map((JSON.parse(dayStr || "{}").bccsCcqItems || []).map((/** @type {HniCcqItem} */ x) => [x.id, x])); } catch { return new Map(); }
}
