// V27.0: Quản lý bấm khóa ngày khi số chưa gửi hết lên Cloud -> ghi "chờ khóa", gửi xong mới khóa thật (data-mutations/04-data-mutations-p2.js).
import { getSavedCloudConfig } from "./cloud-config.js";
import { lsGet, lsRemove, lsSetStrict, swallow } from "./diag.js";
import { PENDING_DAY_LOCKS_KEY } from "../pure/app-keys.js";
import { cloudConnected, cloudForceOverwriteKeys, cloudInFlightKeys, cloudLoadedMonths, cloudMergeHolds } from "../state/cloud-sync.js";
import { cloudUser } from "../state/session.js";
import { cloudPendingDirtyKeys } from "../state/core.js";

const KEEP_MS = 3 * 86400000; // quá 3 ngày thì bỏ, tránh khóa bất ngờ một ngày cũ

/** @returns {Record<string, { at: number, opts: HniDayLockOpts }>} */
export function readPendingDayLocks() {
  try {
    const o = JSON.parse(lsGet(PENDING_DAY_LOCKS_KEY) || "{}");
    if (!o || typeof o !== "object" || Array.isArray(o)) return {};
    return Object.fromEntries(Object.entries(o).filter(([, v]) => v && Date.now() - (Number(v.at) || 0) < KEEP_MS));
  } catch { return {}; }
}

/** @param {string} mk @param {number} dayNum */
export function isDayLockPending(mk, dayNum) { return !!readPendingDayLocks()[`${mk}/${dayNum}`]; }

/** @param {string} mk @param {number} dayNum @param {HniDayLockOpts | null} opts null: bỏ chờ khóa */
export function setPendingDayLock(mk, dayNum, opts) {
  const all = readPendingDayLocks();
  if (opts) all[`${mk}/${dayNum}`] = { at: Date.now(), opts };
  else delete all[`${mk}/${dayNum}`];
  try {
    if (Object.keys(all).length) lsSetStrict(PENDING_DAY_LOCKS_KEY, JSON.stringify(all));
    else lsRemove(PENDING_DAY_LOCKS_KEY);
  } catch (e) { swallow(e, "pending-day-locks:save"); }
}

/**
 * Số của ngày trên máy này đã gửi hết và máy đã nhận đủ bản Cloud? Máy không dùng Cloud thì luôn được khóa.
 * @param {string} mk @param {number} dayNum @param {boolean} [auto] tự khóa: bắt buộc đã đăng nhập và đã đọc tháng này từ Cloud
 */
export function isDaySyncedForLock(mk, dayNum, auto) {
  if (!cloudUser) return !auto || !getSavedCloudConfig();
  if (!cloudConnected || navigator.onLine === false || cloudMergeHolds.size) return false;
  if (!cloudLoadedMonths.has(mk) && (auto || cloudLoadedMonths.size)) return false;
  const key = `${mk}/day/${dayNum}`;
  return ![cloudPendingDirtyKeys, cloudInFlightKeys, cloudForceOverwriteKeys].some(s => s.has(key) || s.has("__ALL__"));
}
