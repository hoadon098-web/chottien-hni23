// V23.4: danh sách bản chiếu cho Nhân viên (dayPublic / daySlots / metaStaff) chưa chắc đã lên Cloud.
// Ghi vào localStorage TRƯỚC khi gửi, gửi xong mới xóa — đóng app giữa chừng thì lần đăng nhập sau gửi lại (07c-projection-retry.js).
import { lsGet, lsRemove, lsSet } from "../core/diag.js";
import { PROJ_RETRY_KEY } from "../pure/app-keys.js";

/** @returns {Record<string, Record<string, string>>} { cửa hàng: { "2026-12/12" | "2026-12/meta": mã lượt gửi } } */
function readQueue() {
  try {
    const q = JSON.parse(lsGet(PROJ_RETRY_KEY) || "{}");
    return q && typeof q === "object" && !Array.isArray(q) ? q : {};
  } catch { return {}; }
}

/** @param {string} storeId @returns {string[]} */
export function pendingProjectionKeys(storeId) {
  return Object.keys(readQueue()[storeId] || {});
}

/** Đánh dấu đang gửi, trả về mã của lượt gửi này. @param {string} storeId @param {string[]} keys */
export function markProjectionPending(storeId, keys) {
  const token = Math.random().toString(36).slice(2, 10);
  const q = readQueue();
  q[storeId] = { ...(q[storeId] || {}), ...Object.fromEntries(keys.map(k => [k, token])) };
  lsSet(PROJ_RETRY_KEY, JSON.stringify(q));
  return token;
}

/** Gửi xong: chỉ xóa mục vẫn thuộc lượt gửi này (lượt mới hơn đang gửi thì giữ). @param {string} storeId @param {string} token */
export function clearProjectionPending(storeId, token) {
  const q = readQueue();
  const own = q[storeId] || {};
  Object.keys(own).forEach(k => { if (own[k] === token) delete own[k]; });
  if (!Object.keys(own).length) delete q[storeId];
  if (Object.keys(q).length) lsSet(PROJ_RETRY_KEY, JSON.stringify(q));
  else lsRemove(PROJ_RETRY_KEY);
}

/** Bỏ các mục đã cũ của 1 tháng trước khi gửi lại bằng số mới nhất. @param {string} storeId @param {string[]} keys */
export function dropProjectionPending(storeId, keys) {
  const token = markProjectionPending(storeId, keys);
  clearProjectionPending(storeId, token);
}
