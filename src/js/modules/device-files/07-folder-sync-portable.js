import { swallow } from "../core/diag.js";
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




