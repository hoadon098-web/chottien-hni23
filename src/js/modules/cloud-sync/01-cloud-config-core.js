import { lsGet, lsRemove, lsSetStrict, swallow } from "../core/diag.js";
import { CLOUD_CLIENT_ID, PENDING_DIRTY_META_MONTHS_KEY, PENDING_MONTH_PRUNES_KEY, PENDING_MONTH_RESETS_KEY, PENDING_RESET_META_BASE_KEY, RECENTLY_RESET_META_BASE_KEY } from "../pure/app-keys.js";
import { isValidMonthKey } from "../pure/data-sanitize.js";
import { cloudForceOverwriteKeys, cloudRecentlyResetMetaBases, cloudSelfDeletedDayNodes, cloudServerTimeOffsetMs, cloudSoftForceKeys, cloudUser } from "../state/cloud-sync.js";
import { db } from "../state/core.js";
import { managerPreviewStaffMode } from "../state/undo-auth-admin.js";
import { firebaseSdk } from "../core/app-globals.js";

// mã MÁY cố định theo trình duyệt (chỉ dùng cho danh sách máy) — trước đây mỗi lần tải lại trang sinh 1 dòng máy mới, không bao giờ xóa.
// CLOUD_CLIENT_ID vẫn đổi mỗi lần mở (dùng để bỏ qua bản ghi do chính tab này gửi) — KHÔNG dùng chung.
export const HNI_DEVICE_ID = (() => {
  const K = "hni23_device_id_v1";
  try {
    const old = lsGet(K);
    if (old && /^cli_[a-z0-9_]{4,40}$/.test(old)) return old;
    const id = "cli_d" + Date.now().toString(36) + "_" + Math.random().toString(36).slice(2, 8);
    lsSetStrict(K, id);
    return id;
  } catch { return CLOUD_CLIENT_ID; }
})();

export function getCloudNowMs() {
  return Math.round(Date.now() + (cloudUser ? (Number(cloudServerTimeOffsetMs) || 0) : 0));
}
export function getCloudServerTimestamp() {
  return (typeof window !== "undefined" && firebaseSdk() && firebaseSdk().database && firebaseSdk().database.ServerValue)
    ? firebaseSdk().database.ServerValue.TIMESTAMP
    : getCloudNowMs();
}
export function readRecentlyResetMetaBasesObj() {
  try {
    const o = JSON.parse(lsGet(RECENTLY_RESET_META_BASE_KEY) || "{}");
    return (o && typeof o === "object" && !Array.isArray(o)) ? o : {};
  } catch { return {}; }
}
/**
 * @param {string | number} mk
 */
export function getRecentlyResetMetaBase(mk) {
  if (cloudRecentlyResetMetaBases.has(mk)) return cloudRecentlyResetMetaBases.get(mk);
  const obj = readRecentlyResetMetaBasesObj();
  if (Object.prototype.hasOwnProperty.call(obj, mk) && typeof obj[mk] === "string") {
    cloudRecentlyResetMetaBases.set(mk, obj[mk]);
    return obj[mk];
  }
  return undefined;
}
export function readPendingResetMonths() {
  try { const a = JSON.parse(lsGet(PENDING_MONTH_RESETS_KEY) || "[]"); return Array.isArray(a) ? a.filter(isValidMonthKey) : []; } catch { return []; }
}
export function readPendingResetMetaBaselines() {
  try { const o = JSON.parse(lsGet(PENDING_RESET_META_BASE_KEY) || "{}"); return (o && typeof o === "object" && !Array.isArray(o)) ? o : {}; } catch { return {}; }
}
export function readPendingDirtyMetaMonths() {
  try { const a = JSON.parse(lsGet(PENDING_DIRTY_META_MONTHS_KEY) || "[]"); return Array.isArray(a) ? a.filter(isValidMonthKey) : []; } catch { return []; }
}
/**
 * @param {string | number} mk
 */
export function clearPendingDirtyMetaMonth(mk) {
  if (!isValidMonthKey(mk)) return;
  const arr = readPendingDirtyMetaMonths().filter(x => x !== mk);
  try {
    if (arr.length) lsSetStrict(PENDING_DIRTY_META_MONTHS_KEY, JSON.stringify(arr));
    else lsRemove(PENDING_DIRTY_META_MONTHS_KEY);
  } catch (e) { swallow(e, "01-cloud-config-core:122"); }
}
/**
 * @param {string} mk
 */
export function clearPendingMonthResetForCloud(mk) {
  const arr = readPendingResetMonths().filter(x => x !== mk);
  try { if (arr.length) lsSetStrict(PENDING_MONTH_RESETS_KEY, JSON.stringify(arr)); else lsRemove(PENDING_MONTH_RESETS_KEY); } catch (e) { swallow(e, "01-cloud-config-core:203"); }
  try {
    const bases = readPendingResetMetaBaselines();
    if (mk in bases) {
      delete bases[mk];
      if (Object.keys(bases).length) lsSetStrict(PENDING_RESET_META_BASE_KEY, JSON.stringify(bases));
      else lsRemove(PENDING_RESET_META_BASE_KEY);
    }
  } catch (e) { swallow(e, "01-cloud-config-core:211"); }
}
export function readPendingPruneMonths() {
  try { const a = JSON.parse(lsGet(PENDING_MONTH_PRUNES_KEY) || "[]"); return Array.isArray(a) ? a.filter(isValidMonthKey) : []; } catch { return []; }
}
/**
 * @param {string | number} mk
 */
export function clearPendingMonthPruneForCloud(mk) {
  if (!isValidMonthKey(mk)) return;
  const arr = readPendingPruneMonths().filter(x => x !== mk);
  try { if (arr.length) lsSetStrict(PENDING_MONTH_PRUNES_KEY, JSON.stringify(arr)); else lsRemove(PENDING_MONTH_PRUNES_KEY); } catch (e) { swallow(e, "01-cloud-config-core:224"); }
}
/**
 * @param {string} mk
 */
export function isMonthPendingPruneOrPruned(mk) {
  if (!isValidMonthKey(mk)) return false;
  if (typeof db === "object" && db && db[mk] && Number(db[mk].prunedAt) > 0) return true;
  return readPendingPruneMonths().includes(mk);
}
/**
 * @param {string} dKey
 * @param {{ clientId?: string, updatedAt?: number, payload?: string, allowPayloadMatch?: boolean } | null} meta
 */
export function recordSelfDeletedDayNode(dKey, meta) {
  if (!dKey || !meta || typeof meta !== "object") return null;
  const now = Date.now();
  const entry = {
    clientId: String(meta.clientId || ""),
    updatedAt: Number(meta.updatedAt) || 0,
    payload: typeof meta.payload === "string" ? meta.payload : undefined,
    allowPayloadMatch: !!meta.allowPayloadMatch,
    at: now
  };
  const prev = cloudSelfDeletedDayNodes.get(dKey);
  const list = Array.isArray(prev) ? prev.filter(x => x && (now - x.at <= 30000)) : [];
  list.push(entry);
  while (list.length > 4) list.shift();
  cloudSelfDeletedDayNodes.set(dKey, list);
  return entry;
}
/**
 * @param {string} dKey
 * @param {CloudSelfDeletedEntry | null} entry
 */
export function removeSelfDeletedDayEntry(dKey, entry) {
  if (!dKey || !entry) return;
  const prev = cloudSelfDeletedDayNodes.get(dKey);
  if (!Array.isArray(prev)) return;
  const next = prev.filter(x => x !== entry);
  if (next.length) cloudSelfDeletedDayNodes.set(dKey, next);
  else cloudSelfDeletedDayNodes.delete(dKey);
}
/**
 * @param {string} dKey
 */
export function clearAllowPayloadMatchSelfDeletes(dKey) {
  if (!dKey) return;
  const prev = cloudSelfDeletedDayNodes.get(dKey);
  if (!Array.isArray(prev)) return;
  const now = Date.now();
  const next = prev.filter(x => x && !x.allowPayloadMatch && (now - x.at <= 30000));
  if (next.length) cloudSelfDeletedDayNodes.set(dKey, next);
  else cloudSelfDeletedDayNodes.delete(dKey);
}
/**
 * @param {string} dKey
 * @param {CloudPayloadNode | null} val
 */
export function isSelfDeletedDayEcho(dKey, val) {
  const prev = cloudSelfDeletedDayNodes.get(dKey);
  if (!Array.isArray(prev) || !prev.length) return false;
  const now = Date.now();
  const list = prev.filter(rec => rec && (now - rec.at <= 30000));
  if (!list.length) {
    cloudSelfDeletedDayNodes.delete(dKey);
    return false;
  }
  if (!val || typeof val !== "object") {
    if (list.length !== prev.length) cloudSelfDeletedDayNodes.set(dKey, list);
    return false;
  }
  const idx = list.findIndex(rec => {
    if (rec.allowPayloadMatch) {
      return typeof rec.payload === "string" && val.payload === rec.payload;
    }
    const sameClient = String(val.clientId || "") === rec.clientId;
    const sameTs = rec.updatedAt > 0
      ? (Number(val.updatedAt) || 0) === rec.updatedAt
      : true;
    const samePayload = (typeof rec.payload === "string")
      ? val.payload === rec.payload
      : (rec.updatedAt > 0);
    return sameClient && sameTs && samePayload;
  });
  if (idx >= 0) {
    list.splice(idx, 1);
    if (list.length) cloudSelfDeletedDayNodes.set(dKey, list);
    else cloudSelfDeletedDayNodes.delete(dKey);
    return true;
  }
  if (list.length !== prev.length) cloudSelfDeletedDayNodes.set(dKey, list);
  return false;
}

/**
 * @param {string} mk
 * @param {number} dk
 */
export function markDayForceOverwriteForCloud(mk, dk) {
  if (!cloudUser || (typeof managerPreviewStaffMode !== "undefined" && managerPreviewStaffMode)) return;
  const k = `${mk}/day/${dk}`;
  // Ngày đã nằm trong lệnh ghi đè "cứng" (khôi phục từ file) thì giữ nguyên lệnh cứng.
  if (!cloudForceOverwriteKeys.has(k)) cloudSoftForceKeys.add(k);
  cloudForceOverwriteKeys.add(k);
}
// Ghi đè "cứng" cả tháng: chỉ dùng khi người dùng đã xác nhận KHÔI PHỤC từ file (được phép đè cả ngày đã khóa).
/**
 * @param {string} mk
 */
export function markMonthForceOverwriteForCloud(mk) {
  if (!cloudUser || (typeof managerPreviewStaffMode !== "undefined" && managerPreviewStaffMode)) return;
  cloudForceOverwriteKeys.add(`${mk}/meta`);
  for (let i = 1; i <= 31; i++) {
    cloudForceOverwriteKeys.add(`${mk}/day/${i}`);
    cloudSoftForceKeys.delete(`${mk}/day/${i}`);
  }
}
export function markAllMonthsForceOverwriteForCloud() {
  Object.keys(db || {}).forEach(mk => markMonthForceOverwriteForCloud(mk));
}
