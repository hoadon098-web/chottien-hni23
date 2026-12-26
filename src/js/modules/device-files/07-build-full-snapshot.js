// V22.1: tách từ 07-folder-sync-portable.js để các module không còn vòng phụ thuộc (bỏ cổng core/ports.js).
// Gồm: buildFullSnapshot, applyFullSnapshot, loadEmbeddedSnapshotIfNewer, flushAllPendingBeforeLeave, syncLocalDiskOnly, markLocalUpdatedAndSync, syncWithDirHandle, syncWithFileHandle
import { cancelScheduledCloudPush, takeCloudPushRetryFlag } from "../cloud-sync/11-cancel-scheduled-cloud-push.js";
import { invalidatePerfCaches, persistDbToLocalStorage } from "../core/01-core-dialogs-state-p2.js";
import { buildCompactDbForStorage, getAppVersion, sanitizeAndValidateDb } from "../core/01-core-dialogs-state.js";
import { ensureMonth } from "../core/02-month-day-calc.js";
import { getCustomDepositors, saveCustomDepositors } from "../core/custom-depositors.js";
import { safeStorageSet } from "../core/cloud-config.js";
import { lsGet, lsRemove, swallow } from "../core/diag.js";
import { emitSignal, onSignal } from "../core/signals.js";
import { uiConfirm } from "../core/ui-dialogs.js";
import { showQuickToast } from "../core/ui-toast.js";
import { AUTH_STORAGE_KEY, SNAPSHOT_TS_KEY, STAFF_AUTH_STORAGE_KEY, STORAGE_KEY, SYNC_DATA_FILENAME } from "../pure/app-keys.js";
import { cleanTextCap } from "../pure/data-sanitize.js";
import { cloudPushInFlight, cloudPushNeedsRetry, fbDb } from "../state/cloud-sync.js";
import { cloudUser, managerPreviewStaffMode } from "../state/session.js";
import { cloudPendingDirtyKeys, db, setDb } from "../state/core.js";
import { folderSyncTimer, localServerActive, setFolderSyncTimer, setPendingDirHandle, setPendingFileHandle, setSyncedDirHandle, setSyncedFileHandle, syncedDirHandle, syncedFileHandle } from "../state/device-files.js";
import { downloadBlobFile } from "../core/download-file.js";
import { getManagerEmailsList } from "../core/manager-emails.js";
import { saveManagerEmailsList } from "../cloud-sync/04-cloud-role-class.js";
import { isRegionManager } from "../core/manager-guard.js";
import { isReportRowsLocked, setReportRowsLocked } from "../core/edit-guards.js";
import { autoSwitchToRestoredMonthIfNeeded } from "../core/restored-month.js";
import { getAuthConfig, invalidateAuthConfigCache } from "../app-lock/05-file-password.js";
import { lockAppNow } from "../app-lock/05-lock-app-now.js";
import { updateAuthButtons } from "../app-lock/05-update-auth-buttons.js";
import { getStaffAuthConfig } from "../core/staff-protect.js";
import { flushActiveInputBeforeAction } from "../core/active-input.js";
import { hasMeaningfulData } from "../pure/day-has-data.js";
import { updateFolderStatusBar, writeTextToSyncedFolder } from "./08-auto-update.js";

/** @param {boolean} [preserveZeroWhenEmpty] */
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

/** @param {any} parsed */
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

/** @param {Event} [ev] */
export function flushAllPendingBeforeLeave(ev) {
  if (managerPreviewStaffMode) return; // Tuyệt đối không gửi dữ liệu test lên Cloud hoặc Local Server khi đóng tab!
  try { flushActiveInputBeforeAction(); } catch (e) { swallow(e, "07-folder-sync-portable:241"); }
  if (cancelScheduledCloudPush()) {
    try { emitSignal("cloudPushNow", true); } catch (e) { swallow(e, "07-folder-sync-portable:243"); }
  } else if (cloudUser && fbDb && !cloudPushInFlight && (cloudPendingDirtyKeys.size > 0 || cloudPushNeedsRetry)) {
    takeCloudPushRetryFlag();
    try { emitSignal("cloudPushNow", true); } catch (e) { swallow(e, "07-folder-sync-portable:246"); }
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
  emitSignal("cloudPushSoon");
  syncLocalDiskOnly();
}

/** @param {FileSystemDirectoryHandle} dirHandle @param {boolean} isAutoReconnect */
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
      emitSignal("renderTabs");
      emitSignal("render");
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

/** @param {FileSystemFileHandle} fh @param {boolean} isAutoReconnect */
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
    emitSignal("renderTabs");
    emitSignal("render");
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

// V22.1: tầng dưới phát tín hiệu thay vì gọi thẳng (core/signals.js)
onSignal("localChanged", markLocalUpdatedAndSync);
// V27.3: tải dữ liệu đang có trên máy về thành file (đăng xuất khi còn số chưa gửi).
onSignal("saveLocalCopy", (/** @type {string} */ filename) => {
  downloadBlobFile(JSON.stringify(buildFullSnapshot(), null, 2), filename, "application/json;charset=utf-8");
  return true;
});
