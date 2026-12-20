import { _hniIdbAvailable, _hniIdbConnPromise, _hniIdbLastPersistTs, _hniIdbLastWritePromise, _hniIdbReady, clientErrCount, clientErrQueue, clientErrSeen, cloudPendingDirtyKeys, currentMonth, currentYear, db, dbDataRevision, setCalcDayRenderCache, setClientErrCount, setDb, setDbDataRevision, setHniIdbAvailable, setHniIdbConnPromise, setHniIdbLastPersistTs, setHniIdbLastWritePromise, setHniIdbReady } from "../state/core.js";
import { applyParsedCloudBaseMap, getCloudBaseStorageKey, materializeCloudBaseForDirty, persistCloudBaseMap } from "../cloud-sync/03-conflict-backup.js";
import { buildStaffErpHashes } from "../pure/erp-hash.js";
import { cleanIdStr, createEmptyDay, hasOwn, isValidMonthKey } from "../pure/data-sanitize.js";
import { CLIENT_ERR_LOCAL_KEY, CLIENT_ERR_MAX_PER_SESSION, HNI_IDB_NAME, HNI_IDB_STORE, HNI_IDB_VERSION, LOCAL_MIRROR_MAX_BYTES, LOCAL_STORAGE_META_KEY, STORAGE_KEY, VIETTEL_LOGO_DATA_URI } from "../pure/app-keys.js";
import { DEFAULT_STAFF, UNSAFE_OBJ_KEYS } from "../pure/app-constants.js";
import { extractDayForCloud, extractMonthMetaForCloud } from "../pure/sync-core.js";
import { flushClientErrors } from "../undo-auth-admin/04-late-submits-audit-backup.js";
import { getAllDepositorsMap } from "./03-depositors-mb-slip.js";
import { getCloudStoreId, getSavedCloudConfig } from "../cloud-sync/02-firebase-sdk-session.js";
import { hasSingleDayMeaningfulData, markLocalUpdatedAndSync } from "../print-export-storage/07-folder-sync-portable.js";
import { isRealStaffAccount, recordStaffPendingFromDirty } from "../undo-auth-admin/06-staff-code-unlock.js";
import { isSharedReportFresh } from "../reports-import/00-reports-core-helpers.js";
import { managerPreviewStaffMode } from "../state/undo-auth-admin.js";
import { monthSearchCorpusCache, setMonthSearchCorpusCache } from "../state/reports-import.js";
import { readPendingDirtyMetaMonths, readPendingPruneMonths, readPendingResetMonths } from "../cloud-sync/01-cloud-config-core.js";
import { setHtml } from "./safe-html.js";
import { showQuickToast } from "./ui-toast.js";
import { otherTabActive } from "../state/pwa-boot.js";
import { lsGet, lsRemove, lsSetStrict, swallow } from "./diag.js";

/* global APP_VERSION -- hằng trong src/js/app-version.js (script thường, nạp trước khối module) */
export function getAppVersion() { return APP_VERSION; }

export function applyViettelLogos() {
  document.querySelectorAll('img[data-vs-logo="1"]').forEach(img => {
    if (!img.getAttribute("src")) img.setAttribute("src", VIETTEL_LOGO_DATA_URI);
  });
}

export function recordClientError(msg, where, stack) {
  try {
    const m = String(msg == null ? "" : msg).replace(/\s+/g, " ").trim().slice(0, 300);
    if (!m || /ResizeObserver loop|^Script error\.?$/i.test(m)) return false;
    const w = String(where || "").slice(0, 200);
    const sig = m + "|" + w;
    if (clientErrSeen.has(sig) || clientErrCount >= CLIENT_ERR_MAX_PER_SESSION) return false;
    clientErrSeen.add(sig);
    setClientErrCount(clientErrCount + 1);
    const item = {
      at: Date.now(),
      msg: m,
      where: w,
      stack: String(stack || "").split("\n").slice(0, 8).join("\n").slice(0, 1200),
      ua: String((typeof navigator !== "undefined" && navigator.userAgent) || "").slice(0, 160)
    };
    clientErrQueue.push(item);
    try {
      const prev = JSON.parse(lsGet(CLIENT_ERR_LOCAL_KEY) || "[]");
      const list = (Array.isArray(prev) ? prev : []).concat([item]).slice(-30);
      lsSetStrict(CLIENT_ERR_LOCAL_KEY, JSON.stringify(list));
    } catch (e) { swallow(e, "01-core-dialogs-state:51"); }
    try { if (typeof flushClientErrors === "function") flushClientErrors(); } catch (e) { swallow(e, "01-core-dialogs-state:52"); }
    return true;
  } catch { return false; }
}
// Ghi lại lỗi chương trình (error / unhandledrejection) — gọi từ modules/boot/boot.js lúc nạp trang.
export function installClientErrorListeners() {
  if (typeof window !== "undefined" && window.addEventListener) {
    window.addEventListener("error", (e) => {
      if (!e || (e.target && e.target !== window && e.target.tagName)) return; // lỗi tải ảnh/script: bỏ qua
      const file = String(e.filename || "").split(/[\/?#]/).filter(Boolean).pop() || "";
      recordClientError(e.message || (e.error && e.error.message), file ? `${file}:${e.lineno || 0}:${e.colno || 0}` : "", e.error && e.error.stack);
    });
    window.addEventListener("unhandledrejection", (e) => {
      const r = e && e.reason;
      const msg = r && r.message ? r.message : (typeof r === "string" ? r : (r ? JSON.stringify(r).slice(0, 300) : "Promise bị từ chối"));
      if (/permission_denied|network error|client is offline|Failed to fetch/i.test(String(msg))) return; // lỗi mạng / quyền thường gặp, không phải lỗi chương trình
      recordClientError(msg, "promise", r && r.stack);
    });
  }
}
export function nextHniAppVersion(verStr) {
  const m = String(verStr || getAppVersion()).trim().match(/^V?(\d+)\.(\d+)(?:\.\d+)?$/i);
  if (!m) return "V10.0";
  const major = parseInt(m[1], 10);
  const minor = parseInt(m[2], 10);
  if (minor >= 5) return `V${major + 1}.0`;
  return `V${major}.${minor + 1}`;
}

export function getMonthKey() {
  return `${currentYear}-${String(currentMonth).padStart(2, "0")}`;
}

// Chuẩn hóa & lọc sạch toàn bộ DB chống khóa độc hại (__proto__), số NaN/tràn, ngày lỗi
export function sanitizeAndValidateDb(rawDb) {
  const out = {};
  if (!rawDb || typeof rawDb !== "object" || Array.isArray(rawDb)) return out;
  Object.keys(rawDb).forEach(mk => {
    if (!isValidMonthKey(mk)) return;
    const rawM = rawDb[mk];
    if (!rawM || typeof rawM !== "object" || Array.isArray(rawM)) return;
    const meta = extractMonthMetaForCloud(rawM);
    const rawDepKey = String(meta.depositorKey || "").trim();
    const cleanDepKey = cleanIdStr(rawDepKey, 64);
    meta.depositorKey = (cleanDepKey && cleanDepKey === rawDepKey && !UNSAFE_OBJ_KEYS.has(cleanDepKey) && !Object.prototype.hasOwnProperty.call(Object.prototype, cleanDepKey))
      ? cleanDepKey
      : "toan";
    const days = {};
    for (let i = 1; i <= 31; i++) {
      const rawD = (rawM.days && typeof rawM.days === "object") ? (rawM.days[i] || rawM.days[String(i)]) : null;
      if (rawD && typeof rawD === "object") {
        const cleanD = extractDayForCloud(rawD);
        cleanD.undoSnapshot = null;
        days[i] = cleanD;
      } else {
        days[i] = createEmptyDay();
      }
    }
    out[mk] = { ...meta, days };
  });
  return out;
}

// Lược bỏ dữ liệu thừa (undoSnapshot & ngày trống hoàn toàn) trước khi lưu ổ cứng / localStorage / xuất JSON (tiết kiệm 50–75% dung lượng!)
export function buildCompactDbForStorage(dbObj) {
  const compact = {};
  if (!dbObj || typeof dbObj !== "object") return compact;
  const isLiveDb = (typeof db !== "undefined" && dbObj === db);
  let pendingDirtyMetaSet = null;
  let pendingResetSet = null;
  let pendingPruneSet = null;
  if (isLiveDb) {
    try {
      if (typeof readPendingDirtyMetaMonths === "function") {
        pendingDirtyMetaSet = new Set(readPendingDirtyMetaMonths());
      }
      if (typeof readPendingResetMonths === "function") {
        pendingResetSet = new Set(readPendingResetMonths());
      }
      if (typeof readPendingPruneMonths === "function") {
        pendingPruneSet = new Set(readPendingPruneMonths());
      }
    } catch (e) { swallow(e, "01-core-dialogs-state:134"); }
  }
  const monthKeys = Object.keys(dbObj).filter(isValidMonthKey).sort();
  let prevTpl = {
    staffJson: JSON.stringify(DEFAULT_STAFF),
    defaultSatSubmit: "Có",
    depositorKey: "toan"
  };
  monthKeys.forEach(mk => {
    const m = dbObj[mk];
    if (!m || typeof m !== "object") return;
    const meta = extractMonthMetaForCloud(m);
    const compactDays = {};
    let hasDayData = false;
    if (m.days && typeof m.days === "object") {
      for (let i = 1; i <= 31; i++) {
        const d = m.days[i] || m.days[String(i)];
        if (!d) continue;
        const cleanD = extractDayForCloud(d);
        if (hasSingleDayMeaningfulData(cleanD)) {
          compactDays[i] = cleanD;
          hasDayData = true;
        }
      }
    }
    const isCurActiveMonth = (mk === getMonthKey());
    const hasMetaData = meta.prevERP !== 0 || meta.prevDV !== 0 || meta.holidays.length > 0
      || meta.defaultSatSubmit !== "Có" || meta.depositorKey !== "toan"
      || (Number(meta.staffReviewedAt) || 0) > 0 || (Number(meta.backedUpAt) || 0) > 0
      || (Number(meta.prunedAt) || 0) > 0 || !!meta.bankDeps
      || meta.mergeFrom !== 1 || meta.mergeTo !== 2
      || !!meta.mergeSplitBM || !!meta.mergeSplitDV;
    const staffJson = JSON.stringify(meta.staff);
    const staffDiffersFromDefault = staffJson !== JSON.stringify(DEFAULT_STAFF);
    const hasPendingDirtyMeta = !!(pendingDirtyMetaSet && pendingDirtyMetaSet.has(mk));
    const isPendingReset = !!(pendingResetSet && pendingResetSet.has(mk));
    const isPendingPrune = !!(pendingPruneSet && pendingPruneSet.has(mk));
    const differsFromInherited = !isPendingReset && (
      staffJson !== prevTpl.staffJson
      || meta.defaultSatSubmit !== prevTpl.defaultSatSubmit
      || meta.depositorKey !== prevTpl.depositorKey
    );
    if (hasDayData || hasMetaData || staffDiffersFromDefault || isCurActiveMonth || hasPendingDirtyMeta || isPendingPrune || differsFromInherited) {
      compact[mk] = { ...meta, days: compactDays };
      prevTpl = {
        staffJson,
        defaultSatSubmit: meta.defaultSatSubmit,
        depositorKey: meta.depositorKey
      };
    }
  });
  return compact;
}

export function scrubCompactDbForStaffStorage(compactObj) {
  if (!compactObj || typeof compactObj !== "object") return compactObj;
  Object.keys(compactObj).forEach(mk => {
    const m = compactObj[mk];
    if (!m || typeof m !== "object") return;
    m.prevERP = 0;
    m.prevDV = 0;
    if (Array.isArray(m.staff)) {
      m.staff.forEach(st => {
        if (!st || typeof st !== "object") return;
        st.erpHashes = buildStaffErpHashes(st.erpCode, st.erpHashes);
        st.erpCode = "";
      });
    }
    if (m.days && typeof m.days === "object") {
      Object.keys(m.days).forEach(dk => {
        const d = m.days[dk];
        if (!d || typeof d !== "object") return;
        if (d.dayStaffOverrides && typeof d.dayStaffOverrides === "object") {
          Object.keys(d.dayStaffOverrides).forEach(sk => {
            const ov = d.dayStaffOverrides[sk];
            if (!ov || typeof ov !== "object") return;
            ov.erpHashes = buildStaffErpHashes(ov.erpCode, ov.erpHashes);
            ov.erpCode = "";
          });
        }
        d.hd098 = null;
        d.note = "";
        d.mgrReceipt = null;
      });
    }
  });
  return compactObj;
}

export function getActiveLocalStoreScopeId() {
  try {
    if (typeof getCloudStoreId === "function" && typeof getSavedCloudConfig === "function") {
      const sid = String(getCloudStoreId(getSavedCloudConfig()) || "HNI23").trim().toUpperCase();
      return sid || "HNI23";
    }
  } catch (e) { swallow(e, "01-core-dialogs-state:229"); }
  return "HNI23";
}

export function getStorageEngineStatus() {
  const idbAvail = (typeof indexedDB !== "undefined" && indexedDB !== null && _hniIdbAvailable);
  return {
    engine: (idbAvail && _hniIdbReady) ? "IndexedDB" : (idbAvail ? "IndexedDB (khởi tạo)" : "localStorage"),
    idbAvailable: idbAvail,
    idbReady: _hniIdbReady,
    monthsCount: (db && typeof db === "object") ? Object.keys(db).filter(isValidMonthKey).length : 0
  };
}

export function refreshStorageEngineBadge() {
  try {
    const el = document.getElementById("idbStorageBadge");
    if (!el) return;
    const st = getStorageEngineStatus();
    const mc = st.monthsCount;
    el.textContent = st.idbReady
      ? `💾 Bộ nhớ cục bộ: IndexedDB (dung lượng lớn${mc ? " • " + mc + " tháng đang lưu" : ""})`
      : `💾 Bộ nhớ cục bộ: ${st.engine}`;
  } catch (e) { swallow(e, "01-core-dialogs-state:252"); }
}

export function openHniIndexedDB() {
  if (typeof indexedDB === "undefined" || !indexedDB) {
    setHniIdbAvailable(false);
    return Promise.resolve(null);
  }
  if (_hniIdbConnPromise) return _hniIdbConnPromise;
  setHniIdbConnPromise(new Promise(resolve => {
    try {
      const req = indexedDB.open(HNI_IDB_NAME, HNI_IDB_VERSION);
      req.onupgradeneeded = () => {
        try {
          const conn = req.result;
          if (conn && !conn.objectStoreNames.contains(HNI_IDB_STORE)) {
            conn.createObjectStore(HNI_IDB_STORE);
          }
        } catch (e) { swallow(e, "01-core-dialogs-state:270"); }
      };
      req.onsuccess = () => {
        const conn = req.result;
        setHniIdbReady(!!conn);
        if (conn && typeof conn.onclose === "undefined") {
          try { conn.onversionchange = () => { try { conn.close(); } catch (e) { swallow(e, "01-core-dialogs-state:276"); } setHniIdbConnPromise(null); setHniIdbReady(false); }; } catch (e) { swallow(e, "01-core-dialogs-state:276"); }
        }
        resolve(conn || null);
      };
      req.onerror = () => {
        setHniIdbAvailable(false);
        setHniIdbConnPromise(null);
        resolve(null);
      };
      req.onblocked = () => resolve(null);
    } catch {
      setHniIdbAvailable(false);
      setHniIdbConnPromise(null);
      resolve(null);
    }
  }));
  return _hniIdbConnPromise;
}

export async function idbGetRecord(key) {
  const conn = await openHniIndexedDB();
  if (!conn) return undefined;
  return new Promise(resolve => {
    try {
      const tx = conn.transaction(HNI_IDB_STORE, "readonly");
      const req = tx.objectStore(HNI_IDB_STORE).get(String(key));
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => resolve(undefined);
    } catch {
      resolve(undefined);
    }
  });
}

export async function idbSetRecord(key, val) {
  const conn = await openHniIndexedDB();
  if (!conn) return false;
  return new Promise(resolve => {
    try {
      const tx = conn.transaction(HNI_IDB_STORE, "readwrite");
      tx.objectStore(HNI_IDB_STORE).put(val, String(key));
      tx.oncomplete = () => resolve(true);
      tx.onerror = () => resolve(false);
      tx.onabort = () => resolve(false);
    } catch {
      resolve(false);
    }
  });
}

export async function idbDeleteRecord(key) {
  const conn = await openHniIndexedDB();
  if (!conn) return false;
  return new Promise(resolve => {
    try {
      const tx = conn.transaction(HNI_IDB_STORE, "readwrite");
      tx.objectStore(HNI_IDB_STORE).delete(String(key));
      tx.oncomplete = () => resolve(true);
      tx.onerror = () => resolve(false);
      tx.onabort = () => resolve(false);
    } catch {
      resolve(false);
    }
  });
}

export async function idbClearAllRecords() {
  const conn = await openHniIndexedDB();
  if (!conn) return false;
  return new Promise(resolve => {
    try {
      const tx = conn.transaction(HNI_IDB_STORE, "readwrite");
      tx.objectStore(HNI_IDB_STORE).clear();
      tx.oncomplete = () => resolve(true);
      tx.onerror = () => resolve(false);
      tx.onabort = () => resolve(false);
    } catch {
      resolve(false);
    }
  });
}

export function flushPendingIdbWrites() {
  return _hniIdbLastWritePromise;
}

export function persistDbToLocalStorage() {
  if (otherTabActive) return; // tab này đã nhường cho tab khác -> chỉ xem, không ghi
  const compact = buildCompactDbForStorage(db);
  if (typeof isRealStaffAccount === "function" && isRealStaffAccount()) {
    scrubCompactDbForStaffStorage(compact);
  }
  const jsonStr = JSON.stringify(compact);
  const hasIdb = (typeof indexedDB !== "undefined" && indexedDB !== null && _hniIdbAvailable);
  const scope = getActiveLocalStoreScopeId();
  const snapTs = Math.max(Date.now(), _hniIdbLastPersistTs + 1);
  setHniIdbLastPersistTs(snapTs);

  if (!hasIdb) {
    return safeStorageSet(STORAGE_KEY, jsonStr);
  }

  setHniIdbLastWritePromise(_hniIdbLastWritePromise
    .then(() => idbSetRecord(`db::${scope}`, { __hniIdbDb: true, savedAt: snapTs, app: getAppVersion(), storeId: scope, db: compact }))
    .catch(() => false));

  let mirroredOk = false;
  if (jsonStr.length <= LOCAL_MIRROR_MAX_BYTES) {
    try {
      lsSetStrict(STORAGE_KEY, jsonStr);
      lsSetStrict(LOCAL_STORAGE_META_KEY, JSON.stringify({ ts: snapTs, len: jsonStr.length, isPrimaryStub: false }));
      mirroredOk = true;
    } catch (e) { swallow(e, "01-core-dialogs-state:388"); }
  }
  if (!mirroredOk) {
    const stub = JSON.stringify({ __idbPrimary: true, savedAt: snapTs, storeId: scope });
    try {
      lsSetStrict(STORAGE_KEY, stub);
      lsSetStrict(LOCAL_STORAGE_META_KEY, JSON.stringify({ ts: snapTs, len: stub.length, isPrimaryStub: true }));
    } catch {
      try {
        const baseKey = (typeof getCloudBaseStorageKey === "function") ? getCloudBaseStorageKey() : "";
        if (baseKey) lsRemove(baseKey);
        lsRemove("hni23_cloud_conflict_backups_v1");
        lsSetStrict(STORAGE_KEY, stub);
        lsSetStrict(LOCAL_STORAGE_META_KEY, JSON.stringify({ ts: snapTs, len: stub.length, isPrimaryStub: true }));
      } catch (e) { swallow(e, "01-core-dialogs-state:402"); }
    }
  }
  refreshStorageEngineBadge();
  return true;
}

export function loadDB() {
  try {
    const parsed = JSON.parse(lsGet(STORAGE_KEY));
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed) || parsed.__idbPrimary) return {};
    return parsed;
  } catch {
    return {};
  }
}

export async function hydrateDbFromIndexedDB() {
  if (typeof indexedDB === "undefined" || !indexedDB || !_hniIdbAvailable) {
    refreshStorageEngineBadge();
    return { hydrated: false, migrated: false, engine: "localStorage" };
  }
  const conn = await openHniIndexedDB();
  if (!conn) {
    refreshStorageEngineBadge();
    return { hydrated: false, migrated: false, engine: "localStorage" };
  }
  const scope = getActiveLocalStoreScopeId();
  const dbKey = `db::${scope}`;
  let rec = null;
  try { rec = await idbGetRecord(dbKey); } catch { rec = null; }

  let lsRaw = null;
  let lsObj = null;
  let lsMeta = null;
  try {
    lsRaw = lsGet(STORAGE_KEY);
    if (lsRaw) {
      const p = JSON.parse(lsRaw);
      if (p && typeof p === "object" && !Array.isArray(p)) lsObj = p;
    }
    const mRaw = lsGet(LOCAL_STORAGE_META_KEY);
    if (mRaw) lsMeta = JSON.parse(mRaw);
  } catch (e) { swallow(e, "01-core-dialogs-state:445"); }

  const lsIsReal = !!(lsObj && !lsObj.__idbPrimary);
  const lsWasExternalEdit = !!(lsIsReal && lsRaw && (!lsMeta || lsMeta.isPrimaryStub || lsMeta.len !== lsRaw.length));
  const idbHasDb = !!(rec && rec.__hniIdbDb && rec.db && typeof rec.db === "object" && !Array.isArray(rec.db));
  const lsNewerThanIdb = !!(lsIsReal && lsMeta && typeof lsMeta.ts === "number" && (!idbHasDb || lsMeta.ts > (Number(rec.savedAt) || 0)));

  let hydrated = false;
  let migrated = false;
  if (idbHasDb && !lsWasExternalEdit && !lsNewerThanIdb) {
    setDb(sanitizeAndValidateDb(rec.db));
    invalidatePerfCaches();
    hydrated = true;
    const savedAt = Number(rec.savedAt) || Date.now();
    if (savedAt > _hniIdbLastPersistTs) setHniIdbLastPersistTs(savedAt);
  } else if (lsIsReal && (Object.keys(lsObj).length > 0 || !idbHasDb)) {
    setDb(sanitizeAndValidateDb(lsObj));
    invalidatePerfCaches();
    const compact = buildCompactDbForStorage(db);
    if (typeof isRealStaffAccount === "function" && isRealStaffAccount()) {
      scrubCompactDbForStaffStorage(compact);
    }
    const snapTs = Math.max(Date.now(), _hniIdbLastPersistTs + 1);
    setHniIdbLastPersistTs(snapTs);
    await idbSetRecord(dbKey, { __hniIdbDb: true, savedAt: snapTs, app: getAppVersion(), storeId: scope, db: compact });
    const jsonStr = JSON.stringify(compact);
    try {
      if (jsonStr.length <= LOCAL_MIRROR_MAX_BYTES) {
        lsSetStrict(LOCAL_STORAGE_META_KEY, JSON.stringify({ ts: snapTs, len: jsonStr.length, isPrimaryStub: false }));
      } else {
        const stub = JSON.stringify({ __idbPrimary: true, savedAt: snapTs, storeId: scope });
        lsSetStrict(STORAGE_KEY, stub);
        lsSetStrict(LOCAL_STORAGE_META_KEY, JSON.stringify({ ts: snapTs, len: stub.length, isPrimaryStub: true }));
      }
    } catch (e) { swallow(e, "01-core-dialogs-state:479"); }
    migrated = !idbHasDb;
    hydrated = true;
  } else if (!idbHasDb) {
    const curKeys = (db && typeof db === "object") ? Object.keys(db).filter(isValidMonthKey) : [];
    if (curKeys.length > 0) {
      await idbSetRecord(dbKey, { __hniIdbDb: true, savedAt: Date.now(), app: getAppVersion(), storeId: scope, db: buildCompactDbForStorage(db) });
    }
  }

  // Hydrate or migrate persisted Cloud baseline fingerprints
  try {
    const cbIdbKey = `cloud_base::${scope}`;
    const cbRec = await idbGetRecord(cbIdbKey);
    const baseLsKey = (typeof getCloudBaseStorageKey === "function") ? getCloudBaseStorageKey() : "";
    const cbLsRaw = baseLsKey ? lsGet(baseLsKey) : null;
    if (cbRec && cbRec.map && typeof cbRec.map === "object" && !Array.isArray(cbRec.map)) {
      if (typeof applyParsedCloudBaseMap === "function") applyParsedCloudBaseMap(cbRec.map);
    } else if (cbLsRaw) {
      const parsedCb = JSON.parse(cbLsRaw);
      if (parsedCb && typeof parsedCb === "object" && !Array.isArray(parsedCb)) {
        await idbSetRecord(cbIdbKey, { savedAt: Date.now(), map: parsedCb });
        if (typeof applyParsedCloudBaseMap === "function") applyParsedCloudBaseMap(parsedCb);
      }
    }
  } catch (e) { swallow(e, "01-core-dialogs-state:504"); }

  refreshStorageEngineBadge();
  return { hydrated, migrated, engine: "IndexedDB" };
}
export function updateSaveIndicator() {
  // Đã ẩn thanh hiển thị trạng thái lưu theo yêu cầu tối giản giao diện V1.9
}

export function safeStorageSet(key, val) {
  try {
    lsSetStrict(key, val);
    return true;
  } catch (err) {
    try {
      const cbRaw = lsGet("hni23_cloud_conflict_backups_v1");
      if (cbRaw) {
        const cbArr = JSON.parse(cbRaw);
        if (Array.isArray(cbArr) && cbArr.length > 3) {
          lsSetStrict("hni23_cloud_conflict_backups_v1", JSON.stringify(cbArr.slice(-3)));
        }
      }
    } catch (e) { swallow(e, "01-core-dialogs-state:526"); }
    try {
      const baseKey = (typeof getCloudBaseStorageKey === "function") ? getCloudBaseStorageKey() : "";
      if (baseKey && key !== baseKey && typeof persistCloudBaseMap === "function") {
        persistCloudBaseMap();
      }
    } catch (e) { swallow(e, "01-core-dialogs-state:532"); }
    try {
      lsSetStrict(key, val);
      return true;
    } catch (e) { swallow(e, "01-core-dialogs-state:536"); }
    if (key === STORAGE_KEY && db && typeof db === "object") {
      try {
        let stripped = false;
        Object.keys(db).forEach(mk => {
          const days = db[mk]?.days;
          if (!days || typeof days !== "object") return;
          Object.keys(days).forEach(dk => {
            const d = days[dk];
            if (!d || !d.sharedReports || typeof d.sharedReports !== "object") return;
            const repKeys = Object.keys(d.sharedReports);
            if (!repKeys.length) return;
            if (d.locked) {
              d.sharedReports = {};
              stripped = true;
            } else if (typeof isSharedReportFresh === "function") {
              repKeys.forEach(rk => {
                if (!isSharedReportFresh(d.sharedReports[rk])) {
                  delete d.sharedReports[rk];
                  stripped = true;
                }
              });
            }
          });
        });
        if (stripped) {
          const compact2 = buildCompactDbForStorage(db);
          if (typeof isRealStaffAccount === "function" && isRealStaffAccount()) {
            scrubCompactDbForStaffStorage(compact2);
          }
          val = JSON.stringify(compact2);
        }
        lsSetStrict(key, val);
        return true;
      } catch (e) { swallow(e, "01-core-dialogs-state:570"); }
      try {
        const baseKey = (typeof getCloudBaseStorageKey === "function") ? getCloudBaseStorageKey() : "";
        if (baseKey) lsRemove(baseKey);
        lsRemove("hni23_cloud_conflict_backups_v1");
        lsSetStrict(key, val);
        return true;
      } catch (e) { swallow(e, "01-core-dialogs-state:577"); }
    }
    console.warn("localStorage.setItem failed for", key, err);
    try {
      showQuickToast("⚠️ Bộ nhớ trình duyệt sắp đầy — hãy tải Sao lưu (.json) hoặc bật Cloud!");
    } catch (e) { swallow(e, "01-core-dialogs-state:582"); }
    return false;
  }
}

export function invalidatePerfCaches() {
  setDbDataRevision(dbDataRevision + 1);
  setCalcDayRenderCache(null);
  if (typeof monthSearchCorpusCache !== "undefined") setMonthSearchCorpusCache(null);
}

export function saveDB(dirtyHint) {
  invalidatePerfCaches();
  if (typeof managerPreviewStaffMode !== "undefined" && managerPreviewStaffMode) {
    return; // Chế độ Xem thử Nhân viên (Sandbox Test): giữ toàn bộ thay đổi & file nạp trên RAM, KHÔNG lưu máy / KHÔNG đẩy Cloud!
  }
  if (dirtyHint === "local_only") {
    persistDbToLocalStorage();
    updateSaveIndicator();
    return;
  }
  if (dirtyHint === "all" || !dirtyHint) {
    cloudPendingDirtyKeys.add("__ALL__");
  } else if (Array.isArray(dirtyHint)) {
    dirtyHint.forEach(k => { if (k) cloudPendingDirtyKeys.add(String(k)); });
  } else {
    cloudPendingDirtyKeys.add(String(dirtyHint));
  }
  try { recordStaffPendingFromDirty(dirtyHint); } catch (e) { swallow(e, "01-core-dialogs-state:610"); }
  try { if (typeof materializeCloudBaseForDirty === "function") materializeCloudBaseForDirty(dirtyHint); } catch (e) { swallow(e, "01-core-dialogs-state:611"); }
  persistDbToLocalStorage();
  updateSaveIndicator();
  markLocalUpdatedAndSync();
}

export function getInheritedTemplateForNewMonth(mk) {
  // Khi tạo 1 tháng mới, kế thừa bản sao ĐỘC LẬP danh sách nhân sự từ tháng gần nhất trước đó (k < mk)
  // giúp tháng mới tự dùng nhân sự mới nhất mà KHÔNG ảnh hưởng dữ liệu / tên nhân sự của các tháng cũ!
  const prevKeys = Object.keys(db || {})
    .filter(k => isValidMonthKey(k) && k < mk && hasOwn(db, k) && db[k] && Array.isArray(db[k].staff) && db[k].staff.length === 9)
    .sort();
  if (prevKeys.length) {
    const srcMonth = db[prevKeys[prevKeys.length - 1]];
    const allDeps = getAllDepositorsMap();
    const staff = Array.from({ length: 9 }, (_, i) => {
      const st = srcMonth.staff[i];
      return (st && typeof st === "object" && !Array.isArray(st))
        ? JSON.parse(JSON.stringify(st))
        : { ...DEFAULT_STAFF[i] };
    });
    return {
      staff,
      defaultSatSubmit: srcMonth.defaultSatSubmit === "Không" ? "Không" : "Có",
      depositorKey: (typeof srcMonth.depositorKey === "string" && hasOwn(allDeps, srcMonth.depositorKey)) ? srcMonth.depositorKey : "toan"
    };
  }
  return {
    staff: JSON.parse(JSON.stringify(DEFAULT_STAFF)),
    defaultSatSubmit: "Có",
    depositorKey: "toan"
  };
}
