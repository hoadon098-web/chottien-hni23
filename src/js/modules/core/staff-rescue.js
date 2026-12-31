// V25.2: giữ lại số nhân viên đã nhập mà CHƯA gửi được khi phiên bị đóng từ xa (Admin đăng xuất mọi máy, tạm khóa,
// đặt lại mật khẩu, đổi cột). Trước đây app xóa sạch dữ liệu trên máy lúc đăng xuất nên các số này mất luôn.
// Bản giữ gắn với TÊN ĐĂNG NHẬP (mã tạm đổi UID nhưng không đổi tên) và chỉ đưa ra khi đúng tài khoản đó đăng nhập lại.
import { lsGet, lsRemove, lsSet, readStaffPendingSlots, swallow } from "./diag.js";
import { displayLoginName } from "../pure/login-name.js";
import { STAFF_RESCUE_KEY } from "../pure/app-keys.js";
import { extractDayForCloud } from "../pure/sync-core.js";
import { createEmptyDay } from "../pure/data-sanitize.js";
import { extractStaffSlotSlice, hasStaffSlotContent, normalizeStaffSlotOwnedFields } from "../pure/sync-slot-projection.js";
import { cloudDeniedKeys, cloudLastSyncedMap } from "../state/cloud-sync.js";
import { db, setStaffRescueHandledUid, staffRescueHandledUid } from "../state/core.js";
import { cloudUser, managerPreviewStaffMode } from "../state/session.js";

const RESCUE_KEEP_MS = 14 * 86400000;

/** @param {unknown} email */
export function staffRescueOwner(email) { return displayLoginName(String(email || "")).trim().toLowerCase(); }

/** @returns {HniStaffRescueItem[]} */
export function readStaffRescueItems() {
  try {
    const arr = JSON.parse(lsGet(STAFF_RESCUE_KEY) || "[]");
    const cutoff = Date.now() - RESCUE_KEEP_MS;
    return Array.isArray(arr) ? arr.filter(x => x && x.owner && x.mk && x.dk && x.payload && Number(x.at) > cutoff) : [];
  } catch { return []; }
}

/** @param {HniStaffRescueItem[]} items */
export function writeStaffRescueItems(items) {
  if (items.length) lsSet(STAFF_RESCUE_KEY, JSON.stringify(items));
  else lsRemove(STAFF_RESCUE_KEY);
}

/** @param {unknown} email */
export function staffRescueItemsFor(email) {
  const owner = staffRescueOwner(email);
  return owner ? readStaffRescueItems().filter(x => x.owner === owner) : [];
}

/** Phần của riêng một cột nhân viên, dạng chữ để so sánh. @param {unknown} dayRaw @param {number} slot */
export function staffSlotOwnedText(dayRaw, slot) {
  return JSON.stringify(normalizeStaffSlotOwnedFields(extractStaffSlotSlice(dayRaw || createEmptyDay(), slot), slot));
}

/**
 * Cất các cột nhân viên còn chờ gửi. Trả về số ngày đã cất.
 * @param {{ skipDenied?: boolean, ownerEmail?: string }} [opts] ownerEmail: chủ của số trên máy khi khác người đang đăng nhập (V30.1). skipDenied: người dùng tự đăng xuất, ngày Cloud đã từ chối thì Quản lý đã nhận ở "Số gửi sau khóa sổ"
 */
export function stashUnsentStaffWork(opts) {
  try {
    if (managerPreviewStaffMode || !cloudUser || !cloudUser.email) return 0;
    if (!opts?.ownerEmail) setStaffRescueHandledUid(cloudUser.uid || "");
    const owner = staffRescueOwner(opts?.ownerEmail || cloudUser.email);
    const pending = readStaffPendingSlots();
    /** @type {HniStaffRescueItem[]} */
    const fresh = [];
    Object.keys(pending).forEach(k => {
      const [mk, dk] = k.split("/");
      const day = db?.[mk]?.days?.[dk];
      if (!day || !Array.isArray(pending[k])) return;
      const key = `${mk}/day/${dk}`;
      const clean = extractDayForCloud(day);
      if (opts && opts.skipDenied && cloudDeniedKeys.get(key) === JSON.stringify(clean)) return;
      const baseStr = cloudLastSyncedMap[key];
      const baseDay = baseStr ? JSON.parse(baseStr) : createEmptyDay();
      pending[k].map(Number).forEach((/** @type {number} */ slot) => {
        const base = staffSlotOwnedText(baseDay, slot);
        if (staffSlotOwnedText(clean, slot) === base) return;
        if (!baseStr && !hasStaffSlotContent(clean, slot)) return;
        fresh.push({ owner, mk, dk, slot, at: Date.now(), base, payload: JSON.stringify(extractStaffSlotSlice(clean, slot)) });
      });
    });
    if (!fresh.length) return 0;
    const same = (/** @type {HniStaffRescueItem} */ a, /** @type {HniStaffRescueItem} */ b) => a.owner === b.owner && a.mk === b.mk && a.dk === b.dk && a.slot === b.slot;
    writeStaffRescueItems(readStaffRescueItems().filter(x => !fresh.some(f => same(f, x))).concat(fresh).slice(-40));
    return new Set(fresh.map(f => `${f.mk}/${f.dk}`)).size;
  } catch (e) { swallow(e, "staff-rescue:stash"); return 0; }
}

/** Phiên mới đã đăng nhập xong: lần đóng phiên sau lại được cất số. */
export function resetStaffRescueSession() { setStaffRescueHandledUid(""); }

/** Phiên bị Firebase đóng (vd Admin đặt lại mật khẩu) mà chưa qua signOutFirebaseCloud: cất số trước khi xóa máy. */
export function stashIfSessionDropped() {
  if (cloudUser && cloudUser.uid !== staffRescueHandledUid) stashUnsentStaffWork();
}
