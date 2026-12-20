import { getActiveLocalStoreScopeId, idbDeleteRecord, idbSetRecord } from "../core/01-core-dialogs-state.js";
import { safeStorageSet } from "../core/01-core-dialogs-state-p2.js";
import { closeDepositorManagerModal, getCustomDepositors, saveCustomDepositors } from "../core/03-depositors-mb-slip.js";
import { toroiApi } from "../core/toroi-bridge.js";
import { uiAlert, uiConfirm } from "../core/ui-dialogs.js";
import { closeChunkModal } from "../core/chunk-loader.js";
import { closeClearDataModal, detachCloudListeners, pushDirtyChangesToCloud } from "../core/ports.js";
import { closePwModal, invalidateAuthConfigCache } from "../print-export-storage/05-file-password.js";
import { closeStaffPwModal } from "../print-export-storage/06-staff-password.js";
import { downloadBlobFile, hasSingleDayMeaningfulData } from "../print-export-storage/07-folder-sync-portable.js";
import { AUTH_STORAGE_KEY, CLOUD_BASE_EQ_DB_MARKER, CLOUD_BASE_MAP_PREFIX, CLOUD_CLIENT_ID, CLOUD_CONFLICT_STORAGE_KEY, META_PSEUDO_BASE_KEY, STAFF_AUTH_STORAGE_KEY, TOROI_PRESETS_STORAGE_KEY } from "../pure/app-keys.js";
import { createEmptyDay, hasOwn, isValidDayKey, isValidMonthKey } from "../pure/data-sanitize.js";
import { sha256Hex } from "../pure/password-hash.js";
import { extractDayForCloud, extractMonthMetaForCloud } from "../pure/sync-core.js";
import { appRenderedOnce, cloudAppCheckActivatedKey, cloudBaseMapLoadedOnce, cloudHydratedFlushPending, cloudHydratingStaffSlots, cloudLastSyncedMap, cloudPersistedEqDbKeys, cloudUser, fbActiveConfigKey, fbApp, fbAuthUnsubscribe, fbDb, setCloudAppCheckActivatedKey, setCloudApplyingRemote, setCloudBaseMapLoadedOnce, setCloudLastSyncedMap, setFbActiveConfigKey, setFbApp, setFbAuth, setFbAuthUnsubscribe, setFbDb } from "../state/cloud-sync.js";
import { db } from "../state/core.js";
import { managerPreviewStaffMode } from "../state/undo-auth-admin.js";
import { saveManagerEmailsList } from "../undo-auth-admin/02-roles-login-session.js";
import { ensureStaffIdentityVerifiedOnView, isRealStaffAccount, isStaffCloudAccount } from "../undo-auth-admin/06-staff-code-unlock.js";
import { applyCloudRoleBodyClass, setReportRowsLocked } from "../undo-auth-admin/07-act-as-staff.js";
import { lockManagerSessionNow } from "../undo-auth-admin/07-act-as-staff-p2.js";
import { applyGatewayPublicConfigFromCloud } from "../undo-auth-admin/09-gateway-notify.js";
import { addPendingDirtyMetaMonth, buildInheritedMetaBaselineForMonth, getRecentlyResetMetaBase, hasMonthCustomMeta, readPendingResetMetaBaselines } from "./01-cloud-config-core.js";
import { activateAppCheckOnInstance, buildCloudSecurityPayloadObj, buildCloudSecurityPublicPayloadObj, ensureFirebaseSDKLoaded, getCloudStoreId, getSavedCloudConfig } from "./02-firebase-sdk-session.js";
import { afterConflictRecordSaved, CONFLICT_LOCAL_KEEP, newConflictRecordId, updateConflictBadge } from "./12-conflict-history.js";
import { lsGet, lsRemove, lsSetStrict, swallow } from "../core/diag.js";

// ==================== SAO LƯU XUNG ĐỘT CLOUD (không còn mất trắng số liệu nhập trên máy khi Cloud thay thế) ====================
export function getCloudConflictBackups() {
  try {
    const arr = JSON.parse(lsGet(CLOUD_CONFLICT_STORAGE_KEY) || "[]");
    return Array.isArray(arr) ? arr : [];
  } catch { return []; }
}
export function updateConflictCountLabel() {
  updateConflictBadge();
}
/**
 * @param {any} mk
 * @param {any} dk
 * @param {HniDay} dayObj
 * @param {string} reason
 */
export function saveCloudConflictBackup(mk, dk, dayObj, reason) {
  try {
    const clean = extractDayForCloud(dayObj || createEmptyDay());
    if (!hasSingleDayMeaningfulData(clean)) return;
    const list = getCloudConflictBackups();
    const sig = sha256Hex(JSON.stringify(clean)).slice(0, 24);
    if (list.some(x => x && x.mk === mk && String(x.dk) === String(dk) && x.sig === sig)) return;
    const dayCopy = { ...clean, sharedReports: {} };
    const rec = {
      id: newConflictRecordId(), kind: "backup",
      ts: Date.now(),
      time: new Date().toLocaleString("vi-VN", { timeZone: "Asia/Ho_Chi_Minh" }),
      mk, dk: String(dk), reason: String(reason || ""),
      who: (cloudUser && cloudUser.email) ? cloudUser.email : "",
      sig, day: dayCopy
    };
    list.push(rec);
    while (list.length > CONFLICT_LOCAL_KEEP) list.shift();
    safeStorageSet(CLOUD_CONFLICT_STORAGE_KEY, JSON.stringify(list));
    afterConflictRecordSaved(rec);
  } catch (err) {
    console.warn("Không lưu được bản xung đột:", err);
  }
}
export async function exportCloudConflictBackups() {
  const list = getCloudConflictBackups();
  if (!list.length) { uiAlert("Chưa có bản sao lưu xung đột nào trên máy này."); return; }
  const out = list.map(x => ({ time: x.time, thang: x.mk, ngay: x.dk, loai: x.kind === "conflict" ? "xung đột" : "bản cất", lyDo: x.reason, taiKhoan: x.who, oXungDot: x.cells || undefined, duLieuNgay: x.day }));
  downloadBlobFile(JSON.stringify(out, null, 2), `Sao_Luu_Xung_Dot_Cloud_${new Date().toISOString().slice(0, 10)}.json`, "application/json;charset=utf-8");
  if ((await uiConfirm(`Đã tải ${list.length} bản sao lưu xung đột.\n\nXóa danh sách này khỏi máy (sau khi đã cất file)?`))) {
    lsRemove(CLOUD_CONFLICT_STORAGE_KEY);
    updateConflictCountLabel();
  }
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
 * @param {any} nowTs
 * @param {any} who
 */
export function buildCloudDayNode(payloadStr, nowTs, who) {
  let locked = false;
  try { locked = !!(JSON.parse(payloadStr) || {}).locked; } catch (e) { swallow(e, "03-conflict-backup:88"); }
  // byStaff do Rules bắt buộc đúng (NV = true, QL/Admin = false) -> máy QL biết chắc lần ghi nào do NV
  return { payload: payloadStr, updatedAt: nowTs, updatedBy: who, clientId: CLOUD_CLIENT_ID, locked, byStaff: isRealStaffAccount() };
}

// Đẩy 1 nút bảo mật bằng Transaction + gộp theo từng mục (không còn "máy nào ghi sau thắng" như V5.2)
/**
 * @param {string} storeId
 * @param {string} key
 * @param {any} localObj
 * @param {number} nowTs
 * @param {any} who
 */
export async function pushCloudSecNode(storeId, key, localObj, nowTs, who) {
  const localStr = JSON.stringify(localObj);
  const baseStr = cloudLastSyncedMap[key] || null;
  let finalStr = localStr;
  let secReadFailed = false;
  const isEmptyVal = (/** @type {any[]} */ v) => v === null || v === undefined || (Array.isArray(v) && v.length === 0);
  const txRes = await fbDb.ref(`stores/${storeId}/${key}`).transaction((/** @type {any} */ remote) => {
    finalStr = localStr;
    if (!remote || typeof remote.payload !== "string") {
      return { payload: localStr, updatedAt: nowTs, updatedBy: who, clientId: CLOUD_CLIENT_ID };
    }
    let r;
    try { r = JSON.parse(remote.payload) || {}; } catch { secReadFailed = true; return; } // đọc lỗi -> không đè
    try {
      const b = baseStr ? (JSON.parse(baseStr) || {}) : null;
      const out = { ...r };
      if (key === "securityPublic") delete out.customDepositors; // gỡ CCCD khỏi nút NV đọc được
      Object.keys(localObj).forEach(f => {
        const changed = b ? (JSON.stringify(localObj[f]) !== JSON.stringify(b[f])) : !isEmptyVal(localObj[f]);
        if (changed) out[f] = localObj[f];
      });
      finalStr = JSON.stringify(out);
    } catch { finalStr = localStr; }
    if (finalStr === remote.payload) return; // Không có gì mới -> hủy ghi
    return { payload: finalStr, updatedAt: nowTs, updatedBy: who, clientId: CLOUD_CLIENT_ID };
  });
  if (secReadFailed) { console.warn("Đọc nút bảo mật trên Cloud lỗi — hủy ghi", key); return; }
  if (txRes && txRes.snapshot) {
    const v = txRes.snapshot.val();
    if (v && typeof v.payload === "string") finalStr = v.payload;
  }
  cloudLastSyncedMap[key] = finalStr;
  if (finalStr !== localStr) {
    setCloudApplyingRemote(true);
    try { applyCloudSecurityPayloadObj(JSON.parse(finalStr), key); } catch (e) { swallow(e, "03-conflict-backup:128"); } finally { setCloudApplyingRemote(false); }
    // Sau khi gộp, so sánh lại bằng payload chuẩn của máy này để không đẩy lặp vô hạn
    cloudLastSyncedMap[key] = JSON.stringify(key === "security" ? buildCloudSecurityPayloadObj() : buildCloudSecurityPublicPayloadObj());
  }
}

/**
 * @param {any} sec
 * @param {string} secKey
 */
export function applyCloudSecurityPayloadObj(sec, secKey) {
  if (!sec || typeof sec !== "object") return;
  if (sec.auth && sec.auth.hash) safeStorageSet(AUTH_STORAGE_KEY, JSON.stringify(sec.auth));
  else if (sec.auth === null) lsRemove(AUTH_STORAGE_KEY);
  invalidateAuthConfigCache();
  if (sec.staffAuth && sec.staffAuth.hash) safeStorageSet(STAFF_AUTH_STORAGE_KEY, JSON.stringify(sec.staffAuth));
  else if (sec.staffAuth === null) lsRemove(STAFF_AUTH_STORAGE_KEY);
  if (typeof sec.lockReportRows === "boolean") setReportRowsLocked(sec.lockReportRows, true);
  if (secKey === "securityPublic" && sec.toRoiPresets && toroiApi()) {
    // nhận mẫu Tờ rơi từ Cloud (máy Quản lý khác vừa lưu)
    const trp = toroiApi().cleanPresets(sec.toRoiPresets);
    if (trp) {
      safeStorageSet(TOROI_PRESETS_STORAGE_KEY, JSON.stringify(trp));
      toroiApi().post("presets", trp);
    }
  }
  if (secKey === "securityPublic" && hasOwn(sec, "gatewayCfg") && typeof applyGatewayPublicConfigFromCloud === "function") {
    try { applyGatewayPublicConfigFromCloud(sec.gatewayCfg || null); } catch (e) { swallow(e, "03-conflict-backup:151"); }
  }
  if (secKey === "securityPublic") {
    // bản cũ còn để CCCD ở nút public -> chỉ dùng để chuyển dữ liệu 1 lần cho Quản lý; NV không giữ CCCD trong máy
    if (isRealStaffAccount()) { if (getCustomDepositors().length) saveCustomDepositors([], true); }
    else if (Array.isArray(sec.customDepositors)) {
      if (getCustomDepositors().length === 0) saveCustomDepositors(sec.customDepositors, true);
      // Đẩy ngay sang nút security & gỡ khỏi securityPublic
      setTimeout(() => { try { if (fbDb && cloudUser && !isRealStaffAccount()) pushDirtyChangesToCloud(true); } catch (e) { swallow(e, "03-conflict-backup:159"); } }, 1500);
    }
  } else if (Array.isArray(sec.customDepositors)) saveCustomDepositors(sec.customDepositors, true);
  if (Array.isArray(sec.managerEmails)) saveManagerEmailsList(sec.managerEmails, true);
  applyCloudRoleBodyClass();
  if (isStaffCloudAccount()) {
    lockManagerSessionNow(true);
    closePwModal();
    closeStaffPwModal();
    closeDepositorManagerModal();
    closeClearDataModal();
    closeChunkModal("export", "closeImportJsonModal", "importJsonModal");
    if (appRenderedOnce) ensureStaffIdentityVerifiedOnView();
  }
}

export function getCloudBaseStorageKey() {
  const cfg = getSavedCloudConfig();
  return CLOUD_BASE_MAP_PREFIX + getCloudStoreId(cfg);
}

/**
 * @param {Record<string, any>} parsed
 */
export function applyParsedCloudBaseMap(parsed) {
  setCloudBaseMapLoadedOnce(true);
  cloudPersistedEqDbKeys.clear();
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return false;
  /** @type {Record<string, any>} */
  const restored = {};
  Object.keys(parsed).forEach(k => {
    const val = parsed[k];
    if (val === CLOUD_BASE_EQ_DB_MARKER) {
      const mDay = k.match(/^((?:19|20)\d{2}-(?:0[1-9]|1[0-2]))\/day\/([1-9]|[12]\d|3[01])$/);
      if (mDay) {
        const rawDay = db?.[mDay[1]]?.days?.[mDay[2]];
        if (rawDay && typeof rawDay === "object") {
          const cleanD = extractDayForCloud(rawDay);
          if (hasSingleDayMeaningfulData(cleanD)) {
            restored[k] = JSON.stringify(cleanD);
            cloudPersistedEqDbKeys.add(k);
          }
        }
        return;
      }
      const mMeta = k.match(/^((?:19|20)\d{2}-(?:0[1-9]|1[0-2]))\/meta$/);
      if (mMeta && db?.[mMeta[1]] && typeof db[mMeta[1]] === "object") {
        restored[k] = JSON.stringify(extractMonthMetaForCloud(db[mMeta[1]]));
        cloudPersistedEqDbKeys.add(k);
      }
      return;
    }
    if (typeof val === "string") restored[k] = val;
  });
  setCloudLastSyncedMap(restored);
  return true;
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
 * @param {any[]} dirtyHint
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

/**
 * @param {any} dirtyHint
 */
export function materializeCloudBaseForDirty(dirtyHint) {
  if (typeof isRealStaffAccount === "function" && isRealStaffAccount()) {
    Array.from(cloudHydratedFlushPending).forEach(k => {
      if (!cloudHydratingStaffSlots.has(k)) cloudHydratedFlushPending.delete(k);
    });
  }
  trackDirtyMetaOnSave(dirtyHint);
  if (!cloudBaseMapLoadedOnce) loadPersistedCloudBaseMap();
  if (!cloudPersistedEqDbKeys.size) return false;
  const hints = (Array.isArray(dirtyHint) ? dirtyHint : [dirtyHint])
    .map(x => String(x || "").trim())
    .filter(Boolean);
  const hitAll = hints.length === 0 || hints.some(h => h === "all" || h === "__ALL__");
  let needsRewrite = false;
  for (const k of cloudPersistedEqDbKeys) {
    if (hitAll || hints.some(h => k === h || k.startsWith(h + "/"))) {
      needsRewrite = true;
      break;
    }
  }
  if (!needsRewrite) return false;
  persistCloudBaseMap();
  return true;
}

export function persistCloudBaseMap() {
  pruneCloudBaseMap();
  const isStaff = (typeof isRealStaffAccount === "function") && isRealStaffAccount();
  /** @type {Record<string, any>} */
  const out = {};
  const nextEqKeys = new Set();
  Object.keys(cloudLastSyncedMap || {}).forEach(k => {
    const v = cloudLastSyncedMap[k];
    if (typeof v !== "string") return;
    if (!isStaff) {
      const mDay = k.match(/^((?:19|20)\d{2}-(?:0[1-9]|1[0-2]))\/day\/([1-9]|[12]\d|3[01])$/);
      if (mDay) {
        const rawDay = db?.[mDay[1]]?.days?.[mDay[2]];
        if (rawDay && typeof rawDay === "object" && JSON.stringify(extractDayForCloud(rawDay)) === v) {
          out[k] = CLOUD_BASE_EQ_DB_MARKER;
          nextEqKeys.add(k);
          return;
        }
      } else {
        const mMeta = k.match(/^((?:19|20)\d{2}-(?:0[1-9]|1[0-2]))\/meta$/);
        if (mMeta && db?.[mMeta[1]] && typeof db[mMeta[1]] === "object" && JSON.stringify(extractMonthMetaForCloud(db[mMeta[1]])) === v) {
          out[k] = CLOUD_BASE_EQ_DB_MARKER;
          nextEqKeys.add(k);
          return;
        }
      }
    }
    out[k] = v;
  });
  const baseKey = getCloudBaseStorageKey();
  const jsonOut = JSON.stringify(out);
  const syncTrackedEq = () => {
    cloudPersistedEqDbKeys.clear();
    nextEqKeys.forEach(k => cloudPersistedEqDbKeys.add(k));
  };
  if (typeof idbSetRecord === "function" && typeof indexedDB !== "undefined" && indexedDB) {
    try {
      const scope = (typeof getActiveLocalStoreScopeId === "function") ? getActiveLocalStoreScopeId() : getCloudStoreId(getSavedCloudConfig());
      idbSetRecord(`cloud_base::${scope}`, { savedAt: Date.now(), map: out }).catch(() => {});
    } catch (e) { swallow(e, "03-conflict-backup:334"); }
  }
  try {
    lsSetStrict(baseKey, jsonOut);
    syncTrackedEq();
  } catch (err) {
    try {
      const cbRaw = lsGet(CLOUD_CONFLICT_STORAGE_KEY);
      if (cbRaw) {
        const cbArr = JSON.parse(cbRaw);
        if (Array.isArray(cbArr) && cbArr.length > 5) {
          lsSetStrict(CLOUD_CONFLICT_STORAGE_KEY, JSON.stringify(cbArr.slice(-5)));
        }
      }
      lsSetStrict(baseKey, jsonOut);
      syncTrackedEq();
      return;
    } catch (e) { swallow(e, "03-conflict-backup:351"); }
    if (typeof indexedDB !== "undefined" && indexedDB) {
      try { lsRemove(baseKey); } catch (e) { swallow(e, "03-conflict-backup:353"); }
      syncTrackedEq();
      return;
    }
    console.warn("persistCloudBaseMap skipped (storage limit):", err);
  }
}

export function clearPersistedCloudBaseMap() {
  cloudPersistedEqDbKeys.clear();
  try {
    lsRemove(getCloudBaseStorageKey());
  } catch (e) { swallow(e, "03-conflict-backup:365"); }
  if (typeof idbDeleteRecord === "function" && typeof indexedDB !== "undefined" && indexedDB) {
    try {
      const scope = (typeof getActiveLocalStoreScopeId === "function") ? getActiveLocalStoreScopeId() : getCloudStoreId(getSavedCloudConfig());
      idbDeleteRecord(`cloud_base::${scope}`).catch(() => {});
    } catch (e) { swallow(e, "03-conflict-backup:370"); }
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

export function seedCloudFingerprintsFromLocal() {
  setCloudLastSyncedMap({});
  Object.keys(db || {}).forEach(mk => {
    if (!isValidMonthKey(mk)) return;
    const m = db[mk];
    if (!m || typeof m !== "object") return;
    cloudLastSyncedMap[`${mk}/meta`] = JSON.stringify(extractMonthMetaForCloud(m));
    if (m.days && typeof m.days === "object") {
      Object.keys(m.days).forEach(dk => {
        if (!isValidDayKey(dk) || !m.days[dk]) return;
        const dClean = extractDayForCloud(m.days[dk]);
        if (hasSingleDayMeaningfulData(dClean)) {
          cloudLastSyncedMap[`${mk}/day/${dk}`] = JSON.stringify(dClean);
        }
      });
    }
  });
  cloudLastSyncedMap["security"] = JSON.stringify(buildCloudSecurityPayloadObj());
  persistCloudBaseMap();
}

/**
 * @param {any} cfg
 * @param {any} [opts]
 */
export async function initFirebaseInstance(cfg, opts) {
  const skipAc = !!(opts && opts.skipAppCheck);
  await ensureFirebaseSDKLoaded(cfg, { withAppCheck: !skipAc });
  // Admin chuyển cửa hàng vẫn giữ phiên đăng nhập (tên app Firebase theo cửa hàng đăng nhập ban đầu)
  const authSid = (cfg && cfg.authStoreId) ? String(cfg.authStoreId).trim().replace(/[^a-zA-Z0-9_-]/g, "") : "";
  const appName = "hni23_" + (cfg.projectId || "default") + "_" + (authSid || getCloudStoreId(cfg));
  const cfgKey = `${cfg.apiKey}|${cfg.databaseURL}|${cfg.authDomain || ""}|${cfg.projectId || ""}|${getCloudStoreId(cfg)}|${String(cfg.appCheckSiteKey || "").trim()}`;
  const existing = (window.firebase.apps || []).find((/** @type {any} */ a) => a.name === appName);
  if (existing && fbActiveConfigKey && fbActiveConfigKey !== cfgKey) {
    detachCloudListeners();
    if (fbAuthUnsubscribe) {
      try { fbAuthUnsubscribe(); } catch (e) { swallow(e, "03-conflict-backup:420"); }
      setFbAuthUnsubscribe(null);
    }
    try { await existing.delete(); } catch (e) { swallow(e, "03-conflict-backup:423"); }
    setFbApp(null);
    setCloudAppCheckActivatedKey("");
  } else {
    setFbApp(existing || null);
  }
  if (!fbApp) {
    setFbApp(window.firebase.initializeApp({
      apiKey: cfg.apiKey,
      authDomain: cfg.authDomain || "",
      databaseURL: cfg.databaseURL,
      projectId: cfg.projectId || "",
      storageBucket: cfg.storageBucket || "",
      messagingSenderId: cfg.messagingSenderId || "",
      appId: cfg.appId || ""
    }, appName));
    setCloudAppCheckActivatedKey("");
  }
  const siteKey = String((cfg && cfg.appCheckSiteKey) || "").trim();
  const acKey = `${appName}|${siteKey}`;
  if (!skipAc && siteKey && cloudAppCheckActivatedKey !== acKey) {
    if (await activateAppCheckOnInstance(cfg)) setCloudAppCheckActivatedKey(acKey);
  }
  setFbActiveConfigKey(cfgKey);
  setFbAuth(fbApp.auth());
  setFbDb(fbApp.database());
  return true;
}
