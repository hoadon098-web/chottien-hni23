import { AUTH_STORAGE_KEY, HANDLE_DB_NAME, HANDLE_STORE_NAME, SNAPSHOT_TS_KEY, STAFF_AUTH_STORAGE_KEY, STORAGE_KEY, SYNC_DATA_FILENAME } from "../pure/app-keys.js";
import { buildCompactDbForStorage, getAppVersion, sanitizeAndValidateDb } from "../core/01-core-dialogs-state.js";
import { invalidatePerfCaches, persistDbToLocalStorage, safeStorageSet } from "../core/01-core-dialogs-state-p2.js";
import { ensureMonth } from "../core/02-month-day-calc.js";
import { getCustomDepositors, saveCustomDepositors } from "../core/03-depositors-mb-slip.js";
import { isReportRowsLocked, setReportRowsLocked } from "../undo-auth-admin/07-act-as-staff.js";
import { getManagerEmailsList, saveManagerEmailsList } from "../undo-auth-admin/02-roles-login-session.js";
import { isRegionManager } from "../undo-auth-admin/06-staff-code-unlock-p2.js";
import { autoSwitchToRestoredMonthIfNeeded, cancelScheduledCloudPush, isCalcInputDirty, pushDirtyChangesToCloud, scheduleCloudDirtySync, takeCloudPushRetryFlag, updateFolderStatusBar, writeTextToSyncedFolder } from "../core/ports.js";
import { getStaffAuthConfig } from "./06-staff-password.js";
import { showQuickToast } from "../core/ui-toast.js";
import { cleanTextCap } from "../pure/data-sanitize.js";
import { cloudPendingDirtyKeys, db, setDb } from "../state/core.js";
import { cloudPushInFlight, cloudPushNeedsRetry, cloudUser, fbDb } from "../state/cloud-sync.js";
import { folderSyncTimer, localServerActive, setFolderSyncTimer, setPendingDirHandle, setPendingFileHandle, setSyncedDirHandle, setSyncedFileHandle, syncedDirHandle, syncedFileHandle } from "../state/print-export-storage.js";
import { getAuthConfig, invalidateAuthConfigCache, lockAppNow, updateAuthButtons } from "./05-file-password.js";
import { managerPreviewStaffMode } from "../state/undo-auth-admin.js";
import { renderApp, renderTabs } from "../render-views/02-render-views.js";
import { uiConfirm } from "../core/ui-dialogs.js";
import { lsGet, lsRemove, swallow } from "../core/diag.js";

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

export function downloadBlobFile(content, filename, mime) {
  const blob = new Blob([content], { type: mime });
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = filename;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 5000);
}

export function flushActiveInputBeforeAction() {
  const active = document.activeElement;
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
  if (d.debtOverride && Object.values(d.debtOverride).some(v => v !== null && v !== undefined && v !== "")) return true;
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

export function buildFullSnapshot(preserveZeroWhenEmpty) {
  const auth = getAuthConfig();
  const staffAuth = getStaffAuthConfig();
  const compactDb = buildCompactDbForStorage(db);
  const hasReal = hasMeaningfulData(compactDb) || !!(auth && auth.hash) || !!(staffAuth && staffAuth.hash) || getCustomDepositors().length > 0 || getManagerEmailsList().length > 0 || isReportRowsLocked();
  return {
    __hni23_snapshot: true,
    version: getAppVersion(),
    savedAt: (preserveZeroWhenEmpty && !hasReal) ? 0 : Date.now(),
    db: compactDb,
    auth: auth,
    staffAuth: staffAuth,
    lockReportRows: isReportRowsLocked(),
    // KHÔNG ghi danh sách người nộp (CCCD, SĐT) vào file sao lưu — vẫn còn trên Cloud (nút chỉ Quản lý đọc)
    managerEmails: getManagerEmailsList()
  };
}

export function applyFullSnapshot(parsed) {
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new Error("Invalid snapshot");
  invalidatePerfCaches();
  invalidateAuthConfigCache();
  if (parsed.__hni23_snapshot && parsed.db && typeof parsed.db === "object") {
    setDb(sanitizeAndValidateDb(parsed.db));
    persistDbToLocalStorage();
    if (parsed.auth && typeof parsed.auth === "object" && parsed.auth.hash && parsed.auth.salt) {
      safeStorageSet(AUTH_STORAGE_KEY, JSON.stringify({
        salt: String(parsed.auth.salt),
        hash: String(parsed.auth.hash),
        hint: cleanTextCap(parsed.auth.hint || "", 120),
        idleMinutes: Math.max(0, Math.min(180, parseInt(parsed.auth.idleMinutes, 10) || 0)),
        ...(parsed.auth.dailyMode === false ? { dailyMode: false } : { dailyMode: true })
      }));
    } else if (parsed.auth === null) {
      lsRemove(AUTH_STORAGE_KEY);
    }
    if (parsed.staffAuth && typeof parsed.staffAuth === "object" && parsed.staffAuth.hash && parsed.staffAuth.salt) {
      safeStorageSet(STAFF_AUTH_STORAGE_KEY, JSON.stringify({
        salt: String(parsed.staffAuth.salt),
        hash: String(parsed.staffAuth.hash),
        hint: cleanTextCap(parsed.staffAuth.hint || "", 120)
      }));
    } else if (parsed.staffAuth === null) {
      lsRemove(STAFF_AUTH_STORAGE_KEY);
    }
    if (typeof parsed.lockReportRows === "boolean") setReportRowsLocked(parsed.lockReportRows, true);
    if (Array.isArray(parsed.customDepositors)) saveCustomDepositors(parsed.customDepositors, true);
    if (Array.isArray(parsed.managerEmails) && !(cloudUser && cloudUser.email && !isRegionManager())) saveManagerEmailsList(parsed.managerEmails, true);
    safeStorageSet(SNAPSHOT_TS_KEY, String(Number(parsed.savedAt) || Date.now()));
  } else {
    // Tương thích file JSON backup bản cũ (chỉ chứa db)
    setDb(sanitizeAndValidateDb(parsed));
    persistDbToLocalStorage();
    safeStorageSet(SNAPSHOT_TS_KEY, String(Date.now()));
  }
}

export function loadEmbeddedSnapshotIfNewer() {
  const el = document.getElementById("hni23-embedded-data");
  if (!el) return;
  try {
    const raw = (el.textContent || "").trim();
    if (!raw || raw === "{}") return;
    const snap = JSON.parse(raw);
    if (!snap || !snap.__hni23_snapshot || !snap.savedAt) return;
    const localTs = Number(lsGet(SNAPSHOT_TS_KEY)) || 0;
    const hasLocalData = !!lsGet(STORAGE_KEY) || !!lsGet(AUTH_STORAGE_KEY) || hasMeaningfulData(db);
    if (!hasLocalData || snap.savedAt > localTs) {
      applyFullSnapshot(snap);
    }
  } catch (err) {
    console.warn("Không đọc được dữ liệu nhúng:", err);
  }
}

export function flushAllPendingBeforeLeave(ev) {
  if (managerPreviewStaffMode) return; // Tuyệt đối không gửi dữ liệu test lên Cloud hoặc Local Server khi đóng tab!
  try { flushActiveInputBeforeAction(); } catch (e) { swallow(e, "07-folder-sync-portable:241"); }
  if (cancelScheduledCloudPush()) {
    try { pushDirtyChangesToCloud(true); } catch (e) { swallow(e, "07-folder-sync-portable:243"); }
  } else if (cloudUser && fbDb && !cloudPushInFlight && (cloudPendingDirtyKeys.size > 0 || cloudPushNeedsRetry)) {
    takeCloudPushRetryFlag();
    try { pushDirtyChangesToCloud(true); } catch (e) { swallow(e, "07-folder-sync-portable:246"); }
  }
  if (folderSyncTimer) {
    clearTimeout(folderSyncTimer);
    setFolderSyncTimer(null);
    const jsonText = JSON.stringify(buildFullSnapshot(), null, 2);
    if (localServerActive && typeof navigator.sendBeacon === "function") {
      try {
        navigator.sendBeacon("/api/save", new Blob([jsonText], { type: "application/json" }));
      } catch (e) { swallow(e, "07-folder-sync-portable:255"); }
    }
  }
}



export function syncLocalDiskOnly() {
  if (managerPreviewStaffMode) return;
  if (!syncedDirHandle && !syncedFileHandle && !localServerActive) return;
  if (folderSyncTimer) clearTimeout(folderSyncTimer);
  setFolderSyncTimer(setTimeout(async () => {
    setFolderSyncTimer(null);
    const jsonText = JSON.stringify(buildFullSnapshot(), null, 2);
    const t = new Date().toLocaleTimeString("vi-VN", { timeZone: "Asia/Ho_Chi_Minh" });
    try {
      if (localServerActive) {
        const resp = await fetch("/api/save", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: jsonText
        });
        if (resp.ok) {
          updateFolderStatusBar(`🖥️ LOCAL SERVER đang chạy — Đã tự động lưu thẳng vào file [${SYNC_DATA_FILENAME}] trong thư mục lúc ${t}`);
        }
      }
      if (syncedDirHandle) {
        await writeTextToSyncedFolder(SYNC_DATA_FILENAME, jsonText);
        updateFolderStatusBar(`📁 Đang kết nối thư mục [${syncedDirHandle.name}] — Tự động lưu dữ liệu & mật khẩu lúc ${t}`);
      }
      if (syncedFileHandle) {
        const writable = await syncedFileHandle.createWritable();
        await writable.write(jsonText);
        await writable.close();
        updateFolderStatusBar(`💽 Đang gắn file Local [${syncedFileHandle.name}] — Tự động lưu dữ liệu & mật khẩu lúc ${t}`);
      }
    } catch (err) {
      console.warn("Auto-sync local error:", err);
    }
  }, 300));
}

export function markLocalUpdatedAndSync() {
  if (managerPreviewStaffMode) return;
  safeStorageSet(SNAPSHOT_TS_KEY, String(Date.now()));
  scheduleCloudDirtySync();
  syncLocalDiskOnly();
}

export async function syncWithDirHandle(dirHandle, isAutoReconnect) {
  setSyncedDirHandle(dirHandle);
  setPendingDirHandle(null);
  let folderSnap = null;
  try {
    const existingHandle = await dirHandle.getFileHandle(SYNC_DATA_FILENAME);
    const existingFile = await existingHandle.getFile();
    const text = await existingFile.text();
    const parsed = JSON.parse(text);
    if (parsed && parsed.__hni23_snapshot && parsed.savedAt) folderSnap = parsed;
  } catch {
    // File chưa tồn tại hoặc trống
  }

  const localTs = Number(lsGet(SNAPSHOT_TS_KEY)) || 0;
  const hasLocal = !!lsGet(STORAGE_KEY) || !!lsGet(AUTH_STORAGE_KEY);

  if (folderSnap) {
    const folderIsNewer = !hasLocal || folderSnap.savedAt > localTs;
    const shouldLoadFromFolder = isAutoReconnect
      ? folderIsNewer
      : (folderIsNewer || (await uiConfirm(
          `Thư mục [${dirHandle.name}] đã có file dữ liệu (${SYNC_DATA_FILENAME}).\n\n• [Nạp từ thư mục] = NẠP dữ liệu & mật khẩu từ thư mục này vào web.\n• [Ghi đè thư mục] = GHI ĐÈ dữ liệu đang mở hiện tại vào thư mục.`,
          { okLabel: "Nạp từ thư mục", cancelLabel: "Ghi đè thư mục", noEscape: true }
        )));
    if (shouldLoadFromFolder) {
      const hadAuthBefore = !!(getAuthConfig() && getAuthConfig().hash);
      applyFullSnapshot(folderSnap);
      autoSwitchToRestoredMonthIfNeeded();
      ensureMonth();
      updateAuthButtons();
      renderTabs();
      renderApp();
      updateFolderStatusBar(`📁 Đã đồng bộ dữ liệu & mật khẩu từ thư mục [${dirHandle.name}] — Mọi thay đổi tự động lưu vào đây`);
      if (isAutoReconnect) showQuickToast(`📁 Đã kết nối lại & đồng bộ từ thư mục [${dirHandle.name}]`);
      const newAuth = getAuthConfig();
      if (!hadAuthBefore && newAuth && newAuth.hash) {
        lockAppNow();
      }
      return;
    }
  }

  await writeTextToSyncedFolder(SYNC_DATA_FILENAME, JSON.stringify(buildFullSnapshot(), null, 2));
  updateFolderStatusBar(`📁 Đang kết nối thư mục [${dirHandle.name}] — Tự động lưu vào ${SYNC_DATA_FILENAME} & xuất Excel trực tiếp vào đây`);
  if (isAutoReconnect) {
    showQuickToast(`📁 Đã kết nối lại thư mục [${dirHandle.name}]!`);
  }
}

export async function syncWithFileHandle(fh, isAutoReconnect) {
  setSyncedFileHandle(fh);
  setPendingFileHandle(null);
  let fileSnap = null;
  try {
    const file = await fh.getFile();
    const txt = await file.text();
    if (txt && txt.trim()) {
      const parsed = JSON.parse(txt);
      if (parsed && typeof parsed === "object") fileSnap = parsed;
    }
  } catch (e) { swallow(e, "07-folder-sync-portable:365"); }

  const localTs = Number(lsGet(SNAPSHOT_TS_KEY)) || 0;
  const hasLocal = !!lsGet(STORAGE_KEY) || !!lsGet(AUTH_STORAGE_KEY);

  if (fileSnap && (!hasLocal || (fileSnap.savedAt && fileSnap.savedAt > localTs))) {
    const hadAuthBefore = !!(getAuthConfig() && getAuthConfig().hash);
    applyFullSnapshot(fileSnap);
    autoSwitchToRestoredMonthIfNeeded();
    ensureMonth();
    updateAuthButtons();
    renderTabs();
    renderApp();
    updateFolderStatusBar(`💽 Đã đồng bộ từ file Local [${fh.name}] — Mọi thay đổi tự động lưu thẳng vào file này`);
    if (isAutoReconnect) showQuickToast(`💽 Đã kết nối lại file [${fh.name}]`);
    const newAuth = getAuthConfig();
    if (!hadAuthBefore && newAuth && newAuth.hash) lockAppNow();
    return;
  }

  const writable = await fh.createWritable();
  await writable.write(JSON.stringify(buildFullSnapshot(), null, 2));
  await writable.close();
  updateFolderStatusBar(`💽 Đang gắn file Local [${fh.name}] — Mọi thay đổi & mật khẩu tự động lưu thẳng vào file này`);
  if (isAutoReconnect) showQuickToast(`💽 Đã kết nối lại file [${fh.name}]!`);
}
