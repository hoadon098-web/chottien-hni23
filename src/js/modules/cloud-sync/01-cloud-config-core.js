import { CLOUD_CFG_ENC_PREFIX, CLOUD_CFG_STORAGE_KEY, CLOUD_CLIENT_ID, PENDING_DIRTY_META_MONTHS_KEY, PENDING_MONTH_PRUNES_KEY, PENDING_MONTH_RESETS_KEY, PENDING_RESET_META_BASE_KEY, RECENTLY_RESET_META_BASE_KEY, STAFF_PENDING_SLOTS_KEY } from "../pure/app-keys.js";
import { DEFAULT_STAFF } from "../pure/app-constants.js";
import { ensureRemoteMonthContainer, getInheritedTemplateForNewMonth, hasSingleDayMeaningfulData, persistCloudBaseMap, recordCloudMonthSize, safeStorageSet, saveCloudConflictBackup, setMetaPseudoBase } from "../core/ports.js";
import { clearStaffPendingSlots, isRealStaffAccount, readStaffPendingSlots } from "../undo-auth-admin/06-staff-code-unlock.js";
import { cloudDeniedKeys, cloudForceOverwriteKeys, cloudHydratedFlushPending, cloudLastSharedSyncedMap, cloudLastSlotCommittedTsMap, cloudLastSlotSyncedMap, cloudLastSyncedMap, cloudQueuedRemoteNodes, cloudRecentlyResetMetaBases, cloudRemoteDayPublicCache, cloudRemoteDaySharedCache, cloudRemoteDaySlotProjCache, cloudRemoteDayStaffCache, cloudSelfDeletedDayNodes, cloudServerTimeOffsetMs, cloudSoftForceKeys, cloudStaffSlotPushBackKeys, cloudUser, setCloudApplyingRemote } from "../state/cloud-sync.js";
import { cloudPendingDirtyKeys, db } from "../state/core.js";
import { createEmptyDay, isValidDayKey, isValidMonthKey } from "../pure/data-sanitize.js";
import { extractDayForCloud, extractMonthMetaForCloud, extractMonthMetaStaffForCloud } from "../pure/sync-core.js";
import { sha256Hex } from "../pure/password-hash.js";
import { managerPreviewStaffMode } from "../state/undo-auth-admin.js";
import { lsGet, lsRemove, lsSetStrict, swallow } from "../core/diag.js";

// ==================== HỆ THỐNG ĐỒNG BỘ CLOUD REAL-TIME (FIREBASE RTDB + AUTH) ====================
/**
 * @param {number} len
 */
export function cloudCfgKeyStream(len) {
  let ks = "", i = 0;
  while (ks.length < len * 2) ks += sha256Hex("HNI23|cloud-cfg|v1|" + (i++));
  const out = new Uint8Array(len);
  for (let j = 0; j < len; j++) out[j] = parseInt(ks.substr(j * 2, 2), 16);
  return out;
}
/**
 * @param {any} obj
 */
export function encodeCloudCfgForStorage(obj) {
  const bytes = new TextEncoder().encode(JSON.stringify(obj || {}));
  const ks = cloudCfgKeyStream(bytes.length);
  let bin = "";
  for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i] ^ ks[i]);
  return CLOUD_CFG_ENC_PREFIX + btoa(bin);
}
/**
 * @param {string} raw
 */
export function decodeCloudCfgFromStorage(raw) {
  if (!raw) return null;
  if (!String(raw).startsWith(CLOUD_CFG_ENC_PREFIX)) return JSON.parse(raw); // bản cũ (JSON trần) vẫn đọc được
  const bin = atob(String(raw).slice(CLOUD_CFG_ENC_PREFIX.length));
  const ks = cloudCfgKeyStream(bin.length);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i) ^ ks[i];
  return JSON.parse(new TextDecoder().decode(bytes));
}
/**
 * @param {any} cfg
 */
export function saveCloudCfgToStorage(cfg) { return safeStorageSet(CLOUD_CFG_STORAGE_KEY, encodeCloudCfgForStorage(cfg)); }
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
  return (typeof window !== "undefined" && window.firebase && window.firebase.database && window.firebase.database.ServerValue)
    ? window.firebase.database.ServerValue.TIMESTAMP
    : getCloudNowMs();
}
export function readRecentlyResetMetaBasesObj() {
  try {
    const o = JSON.parse(lsGet(RECENTLY_RESET_META_BASE_KEY) || "{}");
    return (o && typeof o === "object" && !Array.isArray(o)) ? o : {};
  } catch { return {}; }
}
/**
 * @param {string} mk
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
 * @param {any} mk
 * @param {string} valStr
 */
export function setRecentlyResetMetaBase(mk, valStr) {
  if (!isValidMonthKey(mk)) return;
  const v = typeof valStr === "string" ? valStr : "";
  cloudRecentlyResetMetaBases.set(mk, v);
  try {
    const obj = readRecentlyResetMetaBasesObj();
    obj[mk] = v;
    safeStorageSet(RECENTLY_RESET_META_BASE_KEY, JSON.stringify(obj));
  } catch (e) { swallow(e, "01-cloud-config-core:85"); }
}
/**
 * @param {string} mk
 */
export function deleteRecentlyResetMetaBase(mk) {
  cloudRecentlyResetMetaBases.delete(mk);
  try {
    const obj = readRecentlyResetMetaBasesObj();
    if (Object.prototype.hasOwnProperty.call(obj, mk)) {
      delete obj[mk];
      if (Object.keys(obj).length) safeStorageSet(RECENTLY_RESET_META_BASE_KEY, JSON.stringify(obj));
      else lsRemove(RECENTLY_RESET_META_BASE_KEY);
    }
  } catch (e) { swallow(e, "01-cloud-config-core:96"); }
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
 * @param {any} mk
 */
export function addPendingDirtyMetaMonth(mk) {
  if (!isValidMonthKey(mk)) return;
  deleteRecentlyResetMetaBase(mk);
  const arr = readPendingDirtyMetaMonths();
  if (!arr.includes(mk)) {
    arr.push(mk);
    safeStorageSet(PENDING_DIRTY_META_MONTHS_KEY, JSON.stringify(arr));
  }
}
/**
 * @param {any} mk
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
 * @param {any} mk
 */
export function markMonthRecentlyReset(mk) {
  if (!isValidMonthKey(mk)) return;
  try {
    const baseObj = (typeof db === "object" && db && db[mk])
      ? extractMonthMetaForCloud(db[mk])
      : buildInheritedMetaBaselineForMonth(mk);
    setRecentlyResetMetaBase(mk, JSON.stringify(baseObj));
  } catch {
    setRecentlyResetMetaBase(mk, "");
  }
  clearPendingDirtyMetaMonth(mk);
}
/**
 * @param {string} mk
 */
export function buildInheritedMetaBaselineForMonth(mk) {
  const tpl = (typeof getInheritedTemplateForNewMonth === "function")
    ? getInheritedTemplateForNewMonth(mk)
    : { staff: JSON.parse(JSON.stringify(DEFAULT_STAFF)), defaultSatSubmit: "Có", depositorKey: "toan" };
  return extractMonthMetaForCloud({
    defaultSatSubmit: tpl.defaultSatSubmit,
    depositorKey: tpl.depositorKey,
    prevERP: 0,
    prevDV: 0,
    holidays: [],
    staff: tpl.staff,
    mergeFrom: 1,
    mergeTo: 2,
    mergeSplitBM: null,
    mergeSplitDV: null
  });
}
/**
 * @param {any} mk
 * @param {any} m
 */
export function hasMonthCustomMeta(mk, m) {
  if (!isValidMonthKey(mk) || !m || typeof m !== "object") return false;
  const curStr = JSON.stringify(extractMonthMetaForCloud(m));
  const inheritedStr = JSON.stringify(buildInheritedMetaBaselineForMonth(mk));
  const resetBaseStr = getRecentlyResetMetaBase(mk);
  if (resetBaseStr !== undefined) {
    return !resetBaseStr || (curStr !== resetBaseStr && curStr !== inheritedStr);
  }
  const defaultRawStr = JSON.stringify(extractMonthMetaForCloud({}));
  return curStr !== defaultRawStr && curStr !== inheritedStr;
}
/**
 * @param {Record<string, any>} dbObj
 */
export function hasAnyCustomMetaOrDirtyStaff(dbObj) {
  if (!dbObj || typeof dbObj !== "object") return false;
  const dirtyMetaSet = new Set(readPendingDirtyMetaMonths());
  const resetSet = new Set(readPendingResetMonths());
  const resetBases = resetSet.size ? readPendingResetMetaBaselines() : {};
  for (const mk of Object.keys(dbObj)) {
    if (!isValidMonthKey(mk)) continue;
    const m = dbObj[mk];
    if (!m || typeof m !== "object") continue;
    if (dirtyMetaSet.has(mk)) return true;
    if (resetSet.has(mk)) {
      if (mk in resetBases) {
        const curStr = JSON.stringify(extractMonthMetaForCloud(m));
        const inheritedNowStr = JSON.stringify(buildInheritedMetaBaselineForMonth(mk));
        if (curStr !== resetBases[mk] && curStr !== inheritedNowStr) return true;
        continue;
      }
    }
    if (hasMonthCustomMeta(mk, m)) return true;
  }
  return false;
}
/**
 * @param {any} mk
 */
export function markMonthResetPendingForCloud(mk) {
  if (!isValidMonthKey(mk)) return;
  const arr = readPendingResetMonths();
  if (!arr.includes(mk)) { arr.push(mk); safeStorageSet(PENDING_MONTH_RESETS_KEY, JSON.stringify(arr)); }
  try {
    if (typeof extractMonthMetaForCloud === "function") {
      const bases = readPendingResetMetaBaselines();
      const baseMetaObj = (typeof db === "object" && db && db[mk])
        ? extractMonthMetaForCloud(db[mk])
        : buildInheritedMetaBaselineForMonth(mk);
      bases[mk] = JSON.stringify(baseMetaObj);
      safeStorageSet(PENDING_RESET_META_BASE_KEY, JSON.stringify(bases));
    }
  } catch (e) { swallow(e, "01-cloud-config-core:199"); }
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
 * @param {any} mk
 */
export function markMonthPrunePendingForCloud(mk) {
  if (!isValidMonthKey(mk)) return;
  const arr = readPendingPruneMonths();
  if (!arr.includes(mk)) { arr.push(mk); safeStorageSet(PENDING_MONTH_PRUNES_KEY, JSON.stringify(arr)); }
}
/**
 * @param {any} mk
 */
export function clearPendingMonthPruneForCloud(mk) {
  if (!isValidMonthKey(mk)) return;
  const arr = readPendingPruneMonths().filter(x => x !== mk);
  try { if (arr.length) lsSetStrict(PENDING_MONTH_PRUNES_KEY, JSON.stringify(arr)); else lsRemove(PENDING_MONTH_PRUNES_KEY); } catch (e) { swallow(e, "01-cloud-config-core:224"); }
}
/**
 * @param {any} mk
 */
export function isMonthPendingPruneOrPruned(mk) {
  if (!isValidMonthKey(mk)) return false;
  if (typeof db === "object" && db && db[mk] && Number(db[mk].prunedAt) > 0) return true;
  return readPendingPruneMonths().includes(mk);
}
/**
 * @param {string | number} mk
 * @param {string | number} dk
 * @param {any} [opts]
 */
export function clearCloudDayCaches(mk, dk, opts) {
  const dStr = String(dk);
  if (!(opts && opts.keepDayBase)) delete cloudLastSyncedMap[`${mk}/day/${dStr}`];
  if (cloudRemoteDayPublicCache[mk]) delete cloudRemoteDayPublicCache[mk][dStr];
  if (cloudRemoteDaySlotProjCache[mk]) delete cloudRemoteDaySlotProjCache[mk][dStr];
  if (cloudRemoteDayStaffCache[mk]) delete cloudRemoteDayStaffCache[mk][dStr];
  if (cloudRemoteDaySharedCache[mk]) delete cloudRemoteDaySharedCache[mk][dStr];
  for (let s = 0; s <= 8; s++) {
    delete cloudLastSlotSyncedMap[`${mk}/dayStaff/${dStr}/${s}`];
    delete cloudLastSlotCommittedTsMap[`${mk}/dayStaff/${dStr}/${s}`];
    cloudStaffSlotPushBackKeys.delete(`${mk}/dayStaff/${dStr}/${s}`);
  }
  delete cloudLastSharedSyncedMap[`${mk}/dayShared/${dStr}`];
  cloudDeniedKeys.delete(`${mk}/day/${dStr}`);
  cloudForceOverwriteKeys.delete(`${mk}/day/${dStr}`);
  cloudSoftForceKeys.delete(`${mk}/day/${dStr}`);
  try { if (typeof clearStaffPendingSlots === "function") clearStaffPendingSlots(mk, dStr); } catch (e) { swallow(e, "01-cloud-config-core:247"); }
}
/**
 * @param {string | number} mk
 */
export function clearCloudMonthStateLocal(mk) {
  delete cloudRemoteDayStaffCache[mk];
  delete cloudRemoteDaySharedCache[mk];
  delete cloudRemoteDayPublicCache[mk];
  delete cloudRemoteDaySlotProjCache[mk];
  const pfx = mk + "/";
  [cloudLastSyncedMap, cloudLastSlotSyncedMap, cloudLastSlotCommittedTsMap, cloudLastSharedSyncedMap].forEach(m => {
    if (m && typeof m === "object") Object.keys(m).forEach(k => { if (k.startsWith(pfx)) delete m[k]; });
  });
  [cloudForceOverwriteKeys, cloudSoftForceKeys, cloudStaffSlotPushBackKeys, cloudPendingDirtyKeys, cloudHydratedFlushPending].forEach(st => {
    Array.from(st).forEach(k => { if (k.startsWith(pfx)) st.delete(k); });
  });
  Array.from(cloudDeniedKeys.keys()).forEach(k => { if (k.startsWith(pfx)) cloudDeniedKeys.delete(k); });
  Array.from(cloudSelfDeletedDayNodes.keys()).forEach(k => { if (k.startsWith(pfx)) cloudSelfDeletedDayNodes.delete(k); });
  Object.keys(cloudQueuedRemoteNodes).forEach(k => { if (cloudQueuedRemoteNodes[k]?.mk === mk) delete cloudQueuedRemoteNodes[k]; });
  try {
    const sp = readStaffPendingSlots();
    let chg = false;
    Object.keys(sp).forEach(k => { if (k.startsWith(pfx)) { delete sp[k]; chg = true; } });
    if (chg) lsSetStrict(STAFF_PENDING_SLOTS_KEY, JSON.stringify(sp));
  } catch (e) { swallow(e, "01-cloud-config-core:269"); }
  try { clearPendingDirtyMetaMonth(mk); } catch (e) { swallow(e, "01-cloud-config-core:270"); }
  try { clearPendingMonthPruneForCloud(mk); } catch (e) { swallow(e, "01-cloud-config-core:271"); }
  try { if (typeof setMetaPseudoBase === "function") setMetaPseudoBase(mk, null); } catch (e) { swallow(e, "01-cloud-config-core:272"); }
  try { if (typeof recordCloudMonthSize === "function") recordCloudMonthSize(mk, null); } catch (e) { swallow(e, "01-cloud-config-core:273"); }
}
/**
 * @param {any} dKey
 * @param {any} meta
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
 * @param {any} dKey
 * @param {any} entry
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
 * @param {any} val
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
 * @param {any} mk
 * @param {string | number} dk
 * @param {boolean} [skipPersist]
 */
export function applyRemoteDayRemoval(mk, dk, skipPersist) {
  const dKey = `${mk}/day/${dk}`;
  const m = ensureRemoteMonthContainer(mk);
  const localHas = hasSingleDayMeaningfulData(m.days[dk]);
  const baseBefore = cloudLastSyncedMap[dKey];
  if (localHas) {
    try {
      const curStr = JSON.stringify(extractDayForCloud(m.days[dk]));
      if (!baseBefore || curStr !== baseBefore) saveCloudConflictBackup(mk, dk, m.days[dk], "Ngày đã bị XÓA trên Cloud bởi máy khác trong khi máy này còn số liệu chưa đồng bộ");
    } catch (e) { swallow(e, "01-cloud-config-core:353"); }
  }
  clearCloudDayCaches(mk, dk);
  if (localHas) {
    setCloudApplyingRemote(true);
    try { m.days[dk] = createEmptyDay(); } finally { setCloudApplyingRemote(false); }
    return true;
  }
  if (!skipPersist) persistCloudBaseMap();
  return false;
}
/**
 * @param {string | number} mk
 * @param {boolean} [skipPersist]
 */
export function handleRemoteMetaRemoved(mk, skipPersist) {
  const mKey = `${mk}/meta`;
  const oldBaseMetaStr = cloudLastSyncedMap[mKey];
  const m = db?.[mk];
  if (!oldBaseMetaStr) {
    if (m && !isRealStaffAccount() && hasMonthCustomMeta(mk, m)) {
      addPendingDirtyMetaMonth(mk);
    }
    return false;
  }
  const curMetaStr = m ? JSON.stringify(isRealStaffAccount() ? extractMonthMetaStaffForCloud(m) : extractMonthMetaForCloud(m)) : "";
  const hasLocalMetaEdit = !!(m && !isRealStaffAccount() && curMetaStr !== oldBaseMetaStr);
  const hasUnsynced = hasLocalMetaEdit || !!(m && m.days && Object.keys(m.days).some(dk => isValidDayKey(dk) && m.days[dk] && hasSingleDayMeaningfulData(m.days[dk]) && (!cloudLastSyncedMap[`${mk}/day/${dk}`] || JSON.stringify(extractDayForCloud(m.days[dk])) !== cloudLastSyncedMap[`${mk}/day/${dk}`])));
  if (hasUnsynced) {
    delete cloudLastSyncedMap[mKey];
    if (typeof setMetaPseudoBase === "function") setMetaPseudoBase(mk, null);
    if (hasLocalMetaEdit || (m && !isRealStaffAccount() && hasMonthCustomMeta(mk, m))) {
      addPendingDirtyMetaMonth(mk);
    }
    if (!skipPersist) persistCloudBaseMap();
    return false;
  }
  clearCloudMonthStateLocal(mk);
  delete db[mk];
  ensureRemoteMonthContainer(mk);
  return true;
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

