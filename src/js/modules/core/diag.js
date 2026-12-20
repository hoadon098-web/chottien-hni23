import { STAFF_PENDING_SLOTS_KEY } from "../pure/app-keys.js";

// V21.4: chẩn đoán lỗi bị bỏ qua + truy cập localStorage an toàn.
// Module lá: KHÔNG import module nào khác, nên mọi module (kể cả state/) dùng được mà không tạo vòng phụ thuộc.
//
// 1) swallow(err, where): thay cho `catch {}` rỗng. Lỗi vẫn được bỏ qua như trước (không đổi hành vi), nhưng được ghi
//    vào bộ đệm vòng trong bộ nhớ (tối đa SWALLOW_MAX mục, gộp lỗi trùng) để màn hình Lỗi trên các máy xem được.
//    Luật lint [K] (tools/lint/architecture.mjs) cấm catch rỗng mới.
// 2) lsGet / lsSet / lsRemove / lsSetStrict: mọi đọc/ghi localStorage đi qua đây. Trình duyệt chặn bộ nhớ (chế độ riêng
//    tư, file:// trên vài máy) hay bộ nhớ đầy đều được xử lý thống nhất. Luật lint [L] cấm gọi localStorage trực tiếp.

export const SWALLOW_MAX = 60;

/** @type {{ where: string, msg: string, count: number, first: number, last: number }[]} */
const swallowed = [];

/**
 * Ghi nhận một lỗi bị bỏ qua có chủ đích. Không bao giờ ném lỗi.
 * @param {unknown} err
 * @param {string} where nhãn chỗ xảy ra (tên file:dòng hoặc tên hàm)
 */
export function swallow(err, where) {
  try {
    const w = String(where || "?").slice(0, 120);
    const e = /** @type {any} */ (err);
    const msg = String(e && e.message != null ? e.message : e).replace(/\s+/g, " ").slice(0, 200);
    const now = Date.now();
    for (let i = 0; i < swallowed.length; i++) {
      const it = swallowed[i];
      if (it.where === w && it.msg === msg) { it.count++; it.last = now; return; }
    }
    swallowed.push({ where: w, msg, count: 1, first: now, last: now });
    if (swallowed.length > SWALLOW_MAX) swallowed.shift();
  } catch (_) { /* không được ném lỗi từ trong bộ ghi lỗi */ }
}

/** Danh sách lỗi đã bỏ qua (bản sao, mới nhất cuối). */
export function getSwallowedErrors() {
  return swallowed.map(it => ({ ...it }));
}

export function clearSwallowedErrors() {
  swallowed.length = 0;
}

/** @returns {Storage|null} */
function store() {
  try { return typeof localStorage !== "undefined" ? localStorage : null; } catch (e) { swallow(e, "diag:store"); return null; }
}

/**
 * Đọc localStorage; lỗi hoặc không có → null (không ném lỗi).
 * @param {string} key
 * @returns {string|null}
 */
export function lsGet(key) {
  const s = store();
  if (!s) return null;
  try { return s.getItem(key); } catch (e) { swallow(e, "lsGet:" + key); return null; }
}

/**
 * Ghi localStorage; trả về true nếu ghi được (không ném lỗi).
 * @param {string} key
 * @param {string} val
 */
export function lsSet(key, val) {
  const s = store();
  if (!s) return false;
  try { s.setItem(key, val); return true; } catch (e) { swallow(e, "lsSet:" + key); return false; }
}

/**
 * Ghi localStorage và NÉM lỗi khi không ghi được (bộ nhớ đầy…) — dùng khi chỗ gọi cần tự xử lý lỗi đó.
 * @param {string} key
 * @param {string} val
 */
export function lsSetStrict(key, val) {
  const s = store();
  if (!s) throw new Error("localStorage không dùng được");
  s.setItem(key, val);
}

/**
 * Xóa một khóa localStorage; trả về true nếu xóa được (không ném lỗi).
 * @param {string} key
 */
export function lsRemove(key) {
  const s = store();
  if (!s) return false;
  try { s.removeItem(key); return true; } catch (e) { swallow(e, "lsRemove:" + key); return false; }
}

/** Danh sách mọi khóa đang có trong localStorage. */
export function lsKeys() {
  const s = store();
  if (!s) return [];
  try {
    /** @type {string[]} */
    const out = [];
    for (let i = 0; i < s.length; i++) { const k = s.key(i); if (k != null) out.push(k); }
    return out;
  } catch (e) { swallow(e, "lsKeys"); return []; }
}

export function readStaffPendingSlots() {
  try { const o = JSON.parse(lsGet(STAFF_PENDING_SLOTS_KEY) || "{}"); return (o && typeof o === "object") ? o : {}; } catch { return {}; }
}
