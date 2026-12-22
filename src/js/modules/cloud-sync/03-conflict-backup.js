import { getCloudBaseStorageKey, safeStorageSet } from "../core/cloud-config.js";
import { lsGet, swallow } from "../core/diag.js";
import { isRealStaffAccount } from "../core/session-role.js";
import { CLOUD_CLIENT_ID, CLOUD_CONFLICT_STORAGE_KEY, META_PSEUDO_BASE_KEY } from "../pure/app-keys.js";
import { createEmptyDay, isValidMonthKey } from "../pure/data-sanitize.js";
import { extractDayForCloud, extractMonthMetaForCloud } from "../pure/sync-core.js";
import { cloudLastSyncedMap, cloudPersistedEqDbKeys, setCloudBaseMapLoadedOnce } from "../state/cloud-sync.js";
import { db } from "../state/core.js";
import { managerPreviewStaffMode } from "../state/undo-auth-admin.js";
import { getRecentlyResetMetaBase, readPendingResetMetaBaselines } from "./01-cloud-config-core.js";
import { addPendingDirtyMetaMonth, buildInheritedMetaBaselineForMonth, hasMonthCustomMeta } from "./01-has-month-custom-meta.js";
import { applyParsedCloudBaseMap } from "./03-apply-parsed-cloud-base-map.js";

// ==================== SAO LƯU XUNG ĐỘT CLOUD (không còn mất trắng số liệu nhập trên máy khi Cloud thay thế) ====================
/** @returns {CloudConflictRecord[]} */
export function getCloudConflictBackups() {
  try {
    const arr = JSON.parse(lsGet(CLOUD_CONFLICT_STORAGE_KEY) || "[]");
    return Array.isArray(arr) ? arr : [];
  } catch { return []; }
}

export function getMetaPseudoBaseMap() {
  try { const o = JSON.parse(lsGet(META_PSEUDO_BASE_KEY) || "{}"); return (o && typeof o === "object") ? o : {}; }
  catch { return {}; }
}
/**
 * @param {string} mk
 */
export function getMetaPseudoBase(mk) {
  const v = getMetaPseudoBaseMap()[mk];
  return typeof v === "string" ? v : null;
}
/**
 * @param {string | number} mk
 * @param {string | null} str
 */
export function setMetaPseudoBase(mk, str) {
  const map = getMetaPseudoBaseMap();
  if (str) map[mk] = str; else delete map[mk];
  safeStorageSet(META_PSEUDO_BASE_KEY, JSON.stringify(map));
}

/**
 * @param {string} payloadStr
 * @param {number | FbServerTimestamp} nowTs
 * @param {string} who
 */
export function buildCloudDayNode(payloadStr, nowTs, who) {
  let locked = false;
  try { locked = !!(JSON.parse(payloadStr) || {}).locked; } catch (e) { swallow(e, "03-conflict-backup:88"); }
  // byStaff do Rules bắt buộc đúng (NV = true, QL/Admin = false) -> máy QL biết chắc lần ghi nào do NV
  return { payload: payloadStr, updatedAt: nowTs, updatedBy: who, clientId: CLOUD_CLIENT_ID, locked, byStaff: isRealStaffAccount() };
}

export function loadPersistedCloudBaseMap() {
  setCloudBaseMapLoadedOnce(true);
  cloudPersistedEqDbKeys.clear();
  try {
    const raw = lsGet(getCloudBaseStorageKey());
    if (raw) {
      return applyParsedCloudBaseMap(JSON.parse(raw));
    }
  } catch (e) { swallow(e, "03-conflict-backup:221"); }
  return false;
}

/**
 * @param {unknown[]} dirtyHint
 */
export function trackDirtyMetaOnSave(dirtyHint) {
  if (typeof isRealStaffAccount === "function" && isRealStaffAccount()) return;
  if (typeof managerPreviewStaffMode !== "undefined" && managerPreviewStaffMode) return;
  const hints = Array.isArray(dirtyHint) ? dirtyHint.map(x => String(x || "").trim()) : [String(dirtyHint || "").trim()];
  const isAll = hints.some(h => !h || h === "all" || h === "__ALL__");
  const resetBases = readPendingResetMetaBaselines();
  hints.forEach(item => {
    const mm = item.match(/^((?:19|20)\d{2}-(?:0[1-9]|1[0-2]))\/meta$/);
    if (mm && db?.[mm[1]]) {
      const mkH = mm[1];
      const curMetaStr = JSON.stringify(extractMonthMetaForCloud(db[mkH]));
      const inheritedStr = JSON.stringify(buildInheritedMetaBaselineForMonth(mkH));
      if (mkH in resetBases) {
        if (curMetaStr !== resetBases[mkH] || curMetaStr !== inheritedStr) addPendingDirtyMetaMonth(mkH);
      } else {
        const rb = getRecentlyResetMetaBase(mkH);
        if (rb !== undefined) {
          if (!rb || curMetaStr !== rb || curMetaStr !== inheritedStr) addPendingDirtyMetaMonth(mkH);
        } else {
          addPendingDirtyMetaMonth(mkH);
        }
      }
    }
  });
  if (isAll && db && typeof db === "object") {
    Object.keys(db).forEach(mk => {
      if (!isValidMonthKey(mk) || !db[mk] || typeof db[mk] !== "object") return;
      const curMetaStr = JSON.stringify(extractMonthMetaForCloud(db[mk]));
      const pseudoBase = (typeof getMetaPseudoBase === "function") ? getMetaPseudoBase(mk) : null;
      const inheritedStr = JSON.stringify(buildInheritedMetaBaselineForMonth(mk));
      if (mk in resetBases) {
        if (!pseudoBase && curMetaStr === resetBases[mk] && typeof setMetaPseudoBase === "function") {
          setMetaPseudoBase(mk, curMetaStr);
        }
        if ((pseudoBase && curMetaStr !== pseudoBase) || (curMetaStr !== resetBases[mk] && curMetaStr !== inheritedStr)) {
          addPendingDirtyMetaMonth(mk);
        }
      } else if (cloudLastSyncedMap[`${mk}/meta`]) {
        if (curMetaStr !== cloudLastSyncedMap[`${mk}/meta`]) addPendingDirtyMetaMonth(mk);
      } else if (hasMonthCustomMeta(mk, db[mk]) || (pseudoBase && curMetaStr !== pseudoBase)) {
        addPendingDirtyMetaMonth(mk);
      }
    });
  }
}

export function pruneCloudBaseMap() {
  if (!cloudLastSyncedMap || typeof cloudLastSyncedMap !== "object") return;
  const emptyDayFp = JSON.stringify(extractDayForCloud(createEmptyDay()));
  Object.keys(cloudLastSyncedMap).forEach(k => {
    if (k !== "security" && k !== "securityPublic" && !/^(?:19|20)\d{2}-(?:0[1-9]|1[0-2])\/(?:meta|day\/(?:[1-9]|[12]\d|3[01]))$/.test(k)) {
      delete cloudLastSyncedMap[k];
      return;
    }
    if (k.includes("/day/") && cloudLastSyncedMap[k] === emptyDayFp) {
      delete cloudLastSyncedMap[k];
    }
  });
}
