// V28.4: phân biệt "Nhân viên bỏ nhận khoản CCQ" với "Nhân viên chưa hề biết Quản lý vừa giao khoản đó".
// Cả hai trường hợp cột Nhân viên gửi lên đều không có khoản này. Trước đây luôn coi là bỏ nhận nên lựa chọn của Quản lý bị mất.
import { swallow } from "../core/diag.js";
import { syncedCcqById } from "../pure/ccq-release.js";
import { cloudLastSyncedMap } from "../state/cloud-sync.js";

/** Khoản Nhân viên đã từng gửi là mình nhận: "tháng/ngày/NV/mã". @type {Set<string>} */
const claimedByStaff = new Set();
/** Lúc khoản Quản lý giao lên tới Cloud: "tháng/ngày/NV/mã" -> giờ máy chủ. @type {Map<string, number>} */
const assignedAt = new Map();
/** @param {string} mk @param {string | number} dk @param {number | string} s @param {string} id */
const keyOf = (mk, dk, s, id) => `${mk}/${dk}/${s}/${id}`;

/** @param {CloudPayloadNode | null | undefined} node @returns {HniCcqItem[]} */
function claimsOf(node) {
  if (typeof node?.payload !== "string" || !node.payload.includes("ccqApplied")) return [];
  try { return JSON.parse(node.payload).ccqApplied || []; } catch (e) { swallow(e, "06c:claims"); return []; }
}

/** Ghi nhớ các khoản có trong cột Nhân viên vừa tới. @param {string} mk @param {string | number} dk @param {Record<string, CloudPayloadNode>} slotMap */
export function noteStaffCcqClaims(mk, dk, slotMap) {
  Object.entries(slotMap).forEach(([s, node]) => claimsOf(node).forEach((c) => { if (c?.id) claimedByStaff.add(keyOf(mk, dk, s, c.id)); }));
}

/** Quản lý vừa ghi ngày lên Cloud: ghi giờ cho các khoản mới giao trong lần này. @param {string} mk @param {string} dk @param {string | undefined} beforeStr @param {string} afterStr @param {number} ts */
export function noteCcqAssigned(mk, dk, beforeStr, afterStr, ts) {
  const before = syncedCcqById(beforeStr);
  syncedCcqById(afterStr).forEach((x, id) => {
    if (x.status !== "applied" || (before.get(id)?.status === "applied" && before.get(id)?.assignedStaffIdx === x.assignedStaffIdx)) return;
    assignedAt.set(keyOf(mk, dk, Number(x.assignedStaffIdx), id), ts);
  });
  return ts;
}

/**
 * Lúc gửi cột này, Nhân viên đã biết khoản đang mang tên mình chưa?
 * @param {string} mk @param {string | number} dk @returns {(x: HniCcqItem, s: number, nodeTs: number) => boolean}
 */
export function staffKnewCcq(mk, dk) {
  const synced = syncedCcqById(cloudLastSyncedMap[`${mk}/day/${dk}`]);
  return (x, s, nodeTs) => {
    const key = keyOf(mk, dk, s, x.id), known = synced.get(x.id);
    if (claimedByStaff.has(key)) return true;
    if (known && !(known.status === "applied" && Number(known.assignedStaffIdx) === s)) {
      assignedAt.set(key, Math.max(nodeTs, assignedAt.get(key) || 0)); // bản cột này gửi khi chưa biết, lần xét sau cũng vậy
      return false;
    }
    return nodeTs > (assignedAt.get(key) || 0);
  };
}

/** Khoản do chính Nhân viên nhận (có trong cột đang gửi), chưa vào ngày trên Cloud: phần chung quyết định ai nhận trước. @param {CloudPayloadNode | undefined} node @param {HniCcqItem} x @param {HniCcqItem | undefined} synced */
export function isUnconfirmedStaffClaim(node, x, synced) {
  if (synced && synced.status !== "pending") return false;
  return claimsOf(node).some((c) => c?.id === x.id);
}
