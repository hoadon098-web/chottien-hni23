import { swallow } from "../core/diag.js";
import { isCalcInputDirty } from "../data-mutations/05-money-calc-input.js";
import { HANDLE_DB_NAME, HANDLE_STORE_NAME } from "../pure/app-keys.js";

// ==================== ĐỒNG BỘ THƯ MỤC, GHI NHỚ INDEXEDDB & ĐÓNG GÓI PORTABLE ====================

export function openHandleDB() {
  return new Promise((resolve, reject) => {
    if (typeof indexedDB === "undefined") { resolve(null); return; }
    try {
      const req = indexedDB.open(HANDLE_DB_NAME, 1);
      req.onupgradeneeded = () => {
        const idb = req.result;
        if (!idb.objectStoreNames.contains(HANDLE_STORE_NAME)) {
          idb.createObjectStore(HANDLE_STORE_NAME);
        }
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
}

/** @param {string} key @param {FileSystemFileHandle} handle */
export async function saveStoredHandle(key, handle) {
  try {
    const idb = await openHandleDB();
    if (!idb) return;
    await /** @type {Promise<void>} */ (new Promise((resolve) => {
      const tx = idb.transaction(HANDLE_STORE_NAME, "readwrite");
      tx.objectStore(HANDLE_STORE_NAME).put(handle, key);
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
    }));
    idb.close();
  } catch (e) { swallow(e, "07-folder-sync-portable:59"); }
}

/** @param {string} key */
export async function loadStoredHandle(key) {
  try {
    const idb = await openHandleDB();
    if (!idb) return null;
    const val = await new Promise((resolve) => {
      const tx = idb.transaction(HANDLE_STORE_NAME, "readonly");
      const req = tx.objectStore(HANDLE_STORE_NAME).get(key);
      req.onsuccess = () => resolve(req.result || null);
      req.onerror = () => resolve(null);
    });
    idb.close();
    return val;
  } catch {
    return null;
  }
}

/** @param {string} key */
export async function deleteStoredHandle(key) {
  try {
    const idb = await openHandleDB();
    if (!idb) return;
    await /** @type {Promise<void>} */ (new Promise((resolve) => {
      const tx = idb.transaction(HANDLE_STORE_NAME, "readwrite");
      tx.objectStore(HANDLE_STORE_NAME).delete(key);
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
    }));
    idb.close();
  } catch (e) { swallow(e, "07-folder-sync-portable:90"); }
}

/** @param {string | Uint8Array} content @param {string} filename @param {string} mime */
export function downloadBlobFile(content, filename, mime) {
  const blob = new Blob([/** @type {BlobPart} */ (content)], { type: mime });
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = filename;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 5000);
}

export function flushActiveInputBeforeAction() {
  const active = /** @type {HTMLElement} */ (document.activeElement);
  if (active && (active.tagName === "INPUT" || active.tagName === "SELECT" || active.tagName === "TEXTAREA")) {
    if (active.tagName === "TEXTAREA" || (active.tagName === "INPUT" && active.type === "text" && active.dataset.calc !== "1" && active.dataset.qty !== "1")) {
      if (active.dataset.prevVal === undefined || active.value !== active.dataset.prevVal) {
        active.dataset.prevVal = active.value;
        active.dispatchEvent(new Event("change", { bubbles: true }));
      }
      return;
    }
    if (isCalcInputDirty(active)) {
      active.dispatchEvent(new Event("change", { bubbles: true }));
    }
  }
}

/** @param {HniDay} d */
export function hasSingleDayMeaningfulData(d) {
  if (!d || typeof d !== "object") return false;
  if (d.mgrReceipt && d.mgrReceipt.ts) return true;
  if (Array.isArray(d.staffConfirms) && d.staffConfirms.some(x => x && x.ts)) return true;
  if (Array.isArray(d.ckClaims) && d.ckClaims.some(a => Array.isArray(a) && a.length)) return true;
  if (Array.isArray(d.cardClaims) && d.cardClaims.some(a => Array.isArray(a) && a.length)) return true;
  if (Array.isArray(d.cardPool) && d.cardPool.length) return true;
  if (d.locked || (d.note && d.note.trim()) || d.ckDvReport || (d.hd098 && Array.isArray(d.hd098.rows) && d.hd098.rows.length)) return true;
  if (d.sharedReports && typeof d.sharedReports === "object" && Object.values(d.sharedReports).some(sr => sr && typeof sr === "object" && String(sr.text || sr.data || "").trim() !== "")) return true;
  if (Array.isArray(d.staffNotes) && d.staffNotes.some(t => String(t || "").trim() !== "")) return true;
  if (Array.isArray(d.bccsCcqItems) && d.bccsCcqItems.length > 0) return true;
  if (d.dayStaffOverrides && Object.keys(d.dayStaffOverrides).length > 0) return true;
  if (Array.isArray(d.cardItems) && d.cardItems.length > 0) return true;
  if ((Number(d.nopN1_ERP) || 0) !== 0 || (Number(d.nopN1_DV) || 0) !== 0) return true;
  if ((Number(d.nopDay_ERP) || 0) !== 0 || (Number(d.nopDay_DV) || 0) !== 0) return true;
  if (d.debtOverride && Object.values(d.debtOverride).some((/** @type {unknown} */ v) => v !== null && v !== undefined && v !== "")) return true;
  if (d.vals && typeof d.vals === "object") {
    for (const k of Object.keys(d.vals)) {
      const arr = d.vals[k];
      if (Array.isArray(arr) && arr.some(v => (Number(v) || 0) !== 0)) return true;
    }
  }
  if (Array.isArray(d.staffDenoms)) {
    for (const row of d.staffDenoms) {
      if (Array.isArray(row) && row.some(v => (Number(v) || 0) !== 0)) return true;
    }
  }
  return false;
}

/** @param {Record<string, any>} dbObj */
export function hasMeaningfulData(dbObj) {
  if (!dbObj || typeof dbObj !== "object") return false;
  for (const mk of Object.keys(dbObj)) {
    const m = dbObj[mk];
    if (!m || typeof m !== "object") continue;
    if ((Number(m.prevERP) || 0) !== 0 || (Number(m.prevDV) || 0) !== 0) return true;
    if (Array.isArray(m.holidays) && m.holidays.length > 0) return true;
    if (m.days && typeof m.days === "object") {
      for (const dk of Object.keys(m.days)) {
        if (hasSingleDayMeaningfulData(m.days[dk])) return true;
      }
    }
  }
  return false;
}
