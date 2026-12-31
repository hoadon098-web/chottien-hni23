// V22.1: tách từ 03-conflict-backup.js để các module không còn vòng phụ thuộc (bỏ cổng core/ports.js).
// Gồm: updateConflictCountLabel, saveCloudConflictBackup, exportCloudConflictBackups, materializeCloudBaseForDirty, persistCloudBaseMap, clearPersistedCloudBaseMap, seedCloudFingerprintsFromLocal, initFirebaseInstance
import { getActiveLocalStoreScopeId } from "../core/01-core-dialogs-state-p2.js";
import { idbDeleteRecord, idbSetRecord } from "../core/01-core-dialogs-state.js";
import { getCloudBaseStorageKey, getCloudStoreId, getSavedCloudConfig, safeStorageSet } from "../core/cloud-config.js";
import { lsGet, lsRemove, lsSetStrict, swallow } from "../core/diag.js";
import { isRealStaffAccount } from "../core/session-role.js";
import { onSignal } from "../core/signals.js";
import { uiAlert, uiConfirm } from "../core/ui-dialogs.js";
import { downloadBlobFile } from "../core/download-file.js";
import { hasSingleDayMeaningfulData } from "../pure/day-has-data.js";
import { CLOUD_BASE_EQ_DB_MARKER, CLOUD_CONFLICT_STORAGE_KEY } from "../pure/app-keys.js";
import { createEmptyDay, isValidDayKey, isValidMonthKey } from "../pure/data-sanitize.js";
import { sha256Hex } from "../pure/password-hash.js";
import { extractDayForCloud, extractMonthMetaForCloud } from "../pure/sync-core.js";
import { cloudAppCheckActivatedKey, cloudBaseMapLoadedOnce, cloudHydratedFlushPending, cloudHydratingStaffSlots, cloudLastSyncedMap, cloudPersistedEqDbKeys, fbActiveConfigKey, fbApp, fbAuthUnsubscribe, setCloudAppCheckActivatedKey, setCloudLastSyncedMap, setFbActiveConfigKey, setFbApp, setFbAuth, setFbAuthUnsubscribe, setFbDb, needApp } from "../state/cloud-sync.js";
import { cloudUser } from "../state/session.js";
import { otherTabActive } from "../state/pwa-boot.js";
import { db } from "../state/core.js";
import { activateAppCheckOnInstance, buildCloudSecurityPayloadObj, ensureFirebaseSDKLoaded } from "./02-firebase-sdk-session.js";
import { getCloudConflictBackups, loadPersistedCloudBaseMap, pruneCloudBaseMap, trackDirtyMetaOnSave } from "./03-conflict-backup.js";
import { detachCloudListeners } from "./06-remote-apply.js";
import { afterConflictRecordSaved, CONFLICT_LOCAL_KEEP, newConflictRecordId, updateConflictBadge } from "./12-conflict-history.js";
import { firebaseSdk, skipFirebaseAuthPopupFrame, needSdk } from "../core/app-globals.js";
import { rememberCloud } from "../state/cloud-known.js";

export function updateConflictCountLabel() {
  updateConflictBadge();
}
/**
 * @param {string} mk
 * @param {string | number} dk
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
      sig, day: dayCopy, chk: true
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

/**
 * @param {any} dirtyHint
 */
export function materializeCloudBaseForDirty(dirtyHint) {
  if (isRealStaffAccount()) {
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
  if (otherTabActive) return; // V30.2: tab đã nhường không ghi số xuống máy nên cũng không được ghi mốc, nếu không mốc và số lệch nhau
  pruneCloudBaseMap();
  const isStaff = isRealStaffAccount();
  /** @type {Record<string, unknown>} */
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
  if (typeof indexedDB !== "undefined" && indexedDB) {
    try {
      const scope = getActiveLocalStoreScopeId();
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
  if (typeof indexedDB !== "undefined" && indexedDB) {
    try {
      const scope = getActiveLocalStoreScopeId();
      idbDeleteRecord(`cloud_base::${scope}`).catch(() => {});
    } catch (e) { swallow(e, "03-conflict-backup:370"); }
  }
}

export function seedCloudFingerprintsFromLocal() {
  setCloudLastSyncedMap({});
  Object.keys(db || {}).forEach(mk => {
    if (!isValidMonthKey(mk)) return;
    const m = db[mk];
    if (!m || typeof m !== "object") return;
    rememberCloud("base", [`${mk}/meta`], JSON.stringify(extractMonthMetaForCloud(m)));
    if (m.days && typeof m.days === "object") {
      Object.keys(m.days).forEach(dk => {
        if (!isValidDayKey(dk) || !m.days[dk]) return;
        const dClean = extractDayForCloud(m.days[dk]);
        if (hasSingleDayMeaningfulData(dClean)) {
          rememberCloud("base", [`${mk}/day/${dk}`], JSON.stringify(dClean));
        }
      });
    }
  });
  rememberCloud("base", ["security"], JSON.stringify(buildCloudSecurityPayloadObj()));
  persistCloudBaseMap();
}

/**
 * @param {CloudConfig} cfg
 * @param {{ skipAppCheck?: boolean }} opts
 */
export async function initFirebaseInstance(cfg, opts) {
  const skipAc = !!(opts && opts.skipAppCheck);
  await ensureFirebaseSDKLoaded(cfg, { withAppCheck: !skipAc });
  // Admin chuyển cửa hàng vẫn giữ phiên đăng nhập (tên app Firebase theo cửa hàng đăng nhập ban đầu)
  const authSid = (cfg && cfg.authStoreId) ? String(cfg.authStoreId).trim().replace(/[^a-zA-Z0-9_-]/g, "") : "";
  const appName = "hni23_" + (cfg.projectId || "default") + "_" + (authSid || getCloudStoreId(cfg));
  const cfgKey = `${cfg.apiKey}|${cfg.databaseURL}|${cfg.authDomain || ""}|${cfg.projectId || ""}|${getCloudStoreId(cfg)}|${String(cfg.appCheckSiteKey || "").trim()}`;
  const existing = (needSdk().apps || []).find((a) => a.name === appName);
  if (existing && fbActiveConfigKey && fbActiveConfigKey !== cfgKey) {
    detachCloudListeners();
    if (fbAuthUnsubscribe) {
      try { fbAuthUnsubscribe(); } catch (e) { swallow(e, "03-conflict-backup:420"); }
      setFbAuthUnsubscribe(null);
    }
    try { await existing.delete?.(); } catch (e) { swallow(e, "03-conflict-backup:423"); }
    setFbApp(null);
    setCloudAppCheckActivatedKey("");
  } else {
    setFbApp(existing || null);
  }
  if (!fbApp) {
    setFbApp(needSdk().initializeApp({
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
  skipFirebaseAuthPopupFrame();
  setFbAuth(needApp().auth());
  setFbDb(needApp().database());
  return true;
}

// V22.1: bộ nhớ trình duyệt đầy khi ghi khóa khác -> chuyển bản mốc Cloud sang IndexedDB để nhường chỗ (trước đây safeStorageSet gọi thẳng)
onSignal("storageFull", (/** @type {string} */ key) => {
  const baseKey = getCloudBaseStorageKey();
  if (baseKey && key !== baseKey) persistCloudBaseMap();
});

onSignal("beforeSaveDb", materializeCloudBaseForDirty);
