import { lsGet, lsRemove, lsSetStrict, swallow } from "../core/diag.js";
import { PENDING_DIRTY_META_MONTHS_KEY, RECENTLY_RESET_META_BASE_KEY } from "../pure/app-keys.js";
import { isValidMonthKey } from "../pure/data-sanitize.js";
import { cloudRecentlyResetMetaBases, cloudSelfDeletedDayNodes } from "../state/cloud-sync.js";
import { db } from "../state/core.js";
import { readPendingDirtyMetaMonths, readPendingPruneMonths } from "../core/cloud-pending.js";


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

