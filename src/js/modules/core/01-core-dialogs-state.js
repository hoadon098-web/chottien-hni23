import { readPendingDirtyMetaMonths, readPendingPruneMonths, readPendingResetMonths } from "../cloud-sync/01-cloud-config-core.js";
import { hasSingleDayMeaningfulData } from "../print-export-storage/07-folder-sync-portable.js";
import { DEFAULT_STAFF, UNSAFE_OBJ_KEYS } from "../pure/app-constants.js";
import { HNI_IDB_NAME, HNI_IDB_STORE, HNI_IDB_VERSION, VIETTEL_LOGO_DATA_URI } from "../pure/app-keys.js";
import { cleanIdStr, createEmptyDay, isValidMonthKey } from "../pure/data-sanitize.js";
import { buildStaffErpHashes } from "../pure/erp-hash.js";
import { extractDayForCloud, extractMonthMetaForCloud } from "../pure/sync-core.js";
import { _hniIdbAvailable, _hniIdbConnPromise, _hniIdbLastWritePromise, _hniIdbReady, currentMonth, currentYear, db, setHniIdbAvailable, setHniIdbConnPromise, setHniIdbReady } from "../state/core.js";
import { swallow } from "./diag.js";

/* global APP_VERSION -- hằng trong src/js/app-version.js (script thường, nạp trước khối module) */
export function getAppVersion() { return APP_VERSION; }

export function applyViettelLogos() {
  document.querySelectorAll('img[data-vs-logo="1"]').forEach(img => {
    if (!img.getAttribute("src")) img.setAttribute("src", VIETTEL_LOGO_DATA_URI);
  });
}
/** @param {string} verStr */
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
/** @param {HniDb} rawDb */
export function sanitizeAndValidateDb(rawDb) {
  /** @type {HniDb} */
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
    /** @type {Record<string, unknown>} */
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
    out[mk] = /** @type {HniMonth} */ ({ ...meta, days });
  });
  return out;
}

// Lược bỏ dữ liệu thừa (undoSnapshot & ngày trống hoàn toàn) trước khi lưu ổ cứng / localStorage / xuất JSON (tiết kiệm 50–75% dung lượng!)
/** @param {HniDb} dbObj */
export function buildCompactDbForStorage(dbObj) {
  /** @type {HniDb} */
  const compact = {};
  if (!dbObj || typeof dbObj !== "object") return compact;
  const isLiveDb = (typeof db !== "undefined" && dbObj === db);
  let pendingDirtyMetaSet = null;
  let pendingResetSet = null;
  let pendingPruneSet = null;
  if (isLiveDb) {
    try {
      pendingDirtyMetaSet = new Set(readPendingDirtyMetaMonths());
      pendingResetSet = new Set(readPendingResetMonths());
      pendingPruneSet = new Set(readPendingPruneMonths());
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
    /** @type {Record<string, unknown>} */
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
      compact[mk] = /** @type {HniMonth} */ ({ ...meta, days: compactDays });
      prevTpl = {
        staffJson,
        defaultSatSubmit: meta.defaultSatSubmit,
        depositorKey: meta.depositorKey
      };
    }
  });
  return compact;
}

/** @param {HniDb} compactObj */
export function scrubCompactDbForStaffStorage(compactObj) {
  if (!compactObj || typeof compactObj !== "object") return compactObj;
  Object.keys(compactObj).forEach(mk => {
    const m = compactObj[mk];
    if (!m || typeof m !== "object") return;
    m.prevERP = 0;
    m.prevDV = 0;
    if (Array.isArray(m.staff)) {
      m.staff.forEach((/** @type {HniStaff} */ st) => {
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

/** @param {string} key */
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

/** @param {string} key @param {HniIdbRecord} val */
export async function idbSetRecord(key, val) {
  if (await idbPutOnce(key, val)) return true;
  // V23.4: trình duyệt (nhất là iPhone) hay đóng kết nối ngầm khi app nằm nền -> mở lại rồi ghi thêm 1 lần.
  setHniIdbConnPromise(null);
  return idbPutOnce(key, val);
}
/** @param {string} key @param {unknown} val @returns {Promise<boolean>} */
async function idbPutOnce(key, val) {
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

/** @param {string} key */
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
