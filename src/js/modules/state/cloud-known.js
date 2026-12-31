// V29.5: những gì máy này BIẾT về Cloud (bản nhận gần nhất và bản đã gửi) — cửa duy nhất được ghi. Đọc thì vẫn import thẳng từ cloud-sync.js.
// Gộp 3 chiều dựa vào các bảng này để biết ai vừa sửa. Ghi thiếu một bảng là máy tưởng số vừa đổi (gửi lại mãi) hoặc tưởng chưa đổi (mất số).
// Luật Q trong tools/lint/architecture.mjs chặn gán hoặc xóa thẳng phần tử của các bảng này ở file khác.
import {
  cloudLastDayCommittedTsMap, cloudLastSharedSyncedMap, cloudLastSlotCommittedTsMap, cloudLastSlotSyncedMap, cloudLastSyncedMap,
  cloudRemoteDayPublicCache, cloudRemoteDaySharedCache, cloudRemoteDaySlotProjCache, cloudRemoteDayStaffCache
} from "./cloud-sync.js";

/** @typedef {"base" | "baseTs" | "slotSent" | "slotTs" | "sharedSent" | "dayStaff" | "dayShared" | "dayPublic" | "daySlots"} CloudTable */

/** Tên bảng -> bảng đang dùng (đọc lại mỗi lần vì đăng xuất thì cả bảng được thay). @type {Record<CloudTable, () => Record<string, unknown>>} */
const TABLES = {
  base: () => cloudLastSyncedMap,               // [khóa] bản chung cuối cùng của tháng / ngày / bảo mật, làm mốc gộp 3 chiều
  baseTs: () => cloudLastDayCommittedTsMap,     // [khóa] giờ máy này ghi xong ngày đó
  slotSent: () => cloudLastSlotSyncedMap,       // [khóa] cột Nhân viên đã gửi / đã nhận
  slotTs: () => cloudLastSlotCommittedTsMap,    // [khóa] giờ máy này ghi xong cột đó
  sharedSent: () => cloudLastSharedSyncedMap,   // [khóa] phần chung của ngày đã gửi / đã nhận
  dayStaff: () => cloudRemoteDayStaffCache,     // [tháng, ngày, cột] nút Cloud Nhân viên ghi
  dayShared: () => cloudRemoteDaySharedCache,   // [tháng, ngày] nút phần chung
  dayPublic: () => cloudRemoteDayPublicCache,   // [tháng, ngày] bản Quản lý gửi cho mọi người
  daySlots: () => cloudRemoteDaySlotProjCache   // [tháng, ngày, cột] bản Quản lý gửi cho từng cột
};

/** Ghi nhận bản Cloud. Chưa có tháng / ngày trong bảng thì tự tạo.
 * @param {CloudTable} table @param {(string | number)[]} path @param {unknown} value @returns {void} */
export function rememberCloud(table, path, value) {
  let o = TABLES[table]();
  path.slice(0, -1).forEach((k) => { o = /** @type {Record<string, unknown>} */ (o[k] || (o[k] = {})); });
  o[path[path.length - 1]] = value;
}

/** Quên bản Cloud (cả tháng, cả ngày hoặc một cột, tùy path dài hay ngắn). Không có sẵn thì thôi.
 * @param {CloudTable} table @param {(string | number)[]} path @returns {void} */
export function forgetCloud(table, path) {
  /** @type {Record<string, unknown> | undefined} */
  let o = TABLES[table]();
  for (const k of path.slice(0, -1)) o = /** @type {Record<string, unknown> | undefined} */ (o?.[k]);
  if (o) delete o[path[path.length - 1]];
}

/** Quên mọi mục có khóa bắt đầu bằng prefix (dùng cho các bảng một tầng: base, slotSent, slotTs, sharedSent). @param {CloudTable} table @param {string} prefix @returns {void} */
export function forgetCloudPrefix(table, prefix) {
  const t = TABLES[table]();
  Object.keys(t).forEach((k) => { if (k.startsWith(prefix)) delete t[k]; });
}
