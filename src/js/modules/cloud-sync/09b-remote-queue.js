// V30.0: hàng chờ các thay đổi Cloud tới đúng lúc máy này đang gửi ngày / tháng đó (cloudInFlightKeys) — cửa duy nhất được ghi hàng chờ.
// Áp ngay thì đè số đang gửi, nên bộ nghe gọi queueIfPushing trước; gửi xong 09c-apply-queued.js lấy ra áp.
// Cùng một nhánh mà tới nhiều lần thì bản sau thay bản trước. Luật Q trong tools/lint/architecture.mjs chặn ghi thẳng.
import { cloudInFlightKeys, cloudQueuedRemoteNodes, setCloudQueuedRemoteNodes } from "../state/cloud-sync.js";

/** @typedef {"meta" | "metaRemoved" | "day" | "dayRemoved" | "dayPublic" | "dayPubRemoved" | "dayShared" | "daySharedRemoved" | "dayStaff" | "dayStaffRemoved" | "dayStaffSlotRemoved" | "daySlot" | "daySlotRemoved"} QueuedKind */
/** Một thay đổi đang chờ. slot: chỉ có ở nhánh của một cột. @typedef {{ kind: QueuedKind, mk: string, dk?: string | number, slot?: number, isPartial?: boolean, val?: HniStaffSlotNode | null }} QueuedRemote */

/** Chỗ của thay đổi trong hàng chờ: mỗi nhánh Cloud một chỗ. @param {QueuedRemote} q @returns {string} */
function placeOf({ kind, mk, dk, slot }) {
  switch (kind) {
    case "meta": case "metaRemoved": return `${mk}/meta`;
    case "dayShared": case "daySharedRemoved": return `${mk}/dayShared/${dk}`;
    case "dayStaff": case "dayStaffRemoved": case "dayStaffSlotRemoved": return `${mk}/dayStaff/${dk}${slot === undefined ? "" : `/${slot}`}`;
    case "daySlot": case "daySlotRemoved": return `${mk}/daySlots/${slot}/${dk}`;
    default: return `${mk}/day/${dk}`;
  }
}

/** Máy đang gửi ngày (hoặc thông tin tháng) này thì xếp thay đổi vào hàng chờ. @param {QueuedRemote} q @returns {boolean} true = đã xếp, nơi gọi dừng lại */
export function queueIfPushing(q) {
  if (!cloudInFlightKeys.has(q.dk === undefined ? `${q.mk}/meta` : `${q.mk}/day/${q.dk}`)) return false;
  cloudQueuedRemoteNodes[placeOf(q)] = q;
  return true;
}

/** Lấy hết hàng chờ ra. @returns {QueuedRemote[]} */
export function takeQueuedRemote() {
  const list = /** @type {QueuedRemote[]} */ (Object.values(cloudQueuedRemoteNodes).filter(Boolean));
  setCloudQueuedRemoteNodes({});
  return list;
}

/** Đăng xuất / gỡ bộ nghe: bỏ cả hàng chờ. @returns {void} */
export function clearQueuedRemote() { setCloudQueuedRemoteNodes({}); }

/** Bỏ các thay đổi đang chờ của một tháng. @param {string | number} mk @returns {void} */
export function dropQueuedMonth(mk) {
  Object.keys(cloudQueuedRemoteNodes).forEach(k => { if (cloudQueuedRemoteNodes[k]?.mk === mk) delete cloudQueuedRemoteNodes[k]; });
}

/** Máy khác vừa xóa cả ngày và lệnh xóa đang chờ áp? @param {string} mk @param {string | number} dk */
export function isDayRemovalQueued(mk, dk) {
  const kind = cloudQueuedRemoteNodes[`${mk}/day/${dk}`]?.kind;
  return kind === "dayPubRemoved" || kind === "dayRemoved";
}

/** Nhân viên vừa ghi phần chung của ngày và bản đó đang chờ gộp? @param {string} mk @param {string | number} dk */
export function isStaffSharedQueued(mk, dk) {
  const q = cloudQueuedRemoteNodes[`${mk}/dayShared/${dk}`];
  return !!(q && q.val && !q.val.byManager);
}
