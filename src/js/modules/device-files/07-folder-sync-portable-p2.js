// Phần 2 của 07-folder-sync-portable.js (V22.0: tách để mỗi file dưới 450 dòng code). File này chỉ import từ file gốc, file gốc không import ngược lại.
import { loadPersistedCloudBaseMap } from "../cloud-sync/03-conflict-backup.js";
import { isPublicWebHost } from "../cloud-sync/05-login-gate-signout.js";
import { scheduleSafeRemoteUIRefresh } from "../cloud-sync/06-schedule-safe-remote-uirefresh.js";
import { updateCloudStatusUI } from "../cloud-sync/15-update-cloud-status-ui.js";
import { invalidatePerfCaches } from "../core/01-core-dialogs-state-p2.js";
import { sanitizeAndValidateDb } from "../core/01-core-dialogs-state.js";
import { ensureMonth } from "../core/02-month-day-calc.js";
import { getCloudBaseStorageKey } from "../core/cloud-config.js";
import { swallow } from "../core/diag.js";
import { isLocalSaveFailing } from "../core/local-save-status.js";
import { uiAlert, uiConfirm } from "../core/ui-dialogs.js";
import { showQuickToast } from "../core/ui-toast.js";
import { AUTH_STORAGE_KEY, CLOUD_ROLES_STORAGE_KEY, CUSTOM_DEPOSITORS_STORAGE_KEY, REPORT_LOCK_STORAGE_KEY, STAFF_AUTH_STORAGE_KEY, STORAGE_KEY, SYNC_DATA_FILENAME } from "../pure/app-keys.js";
import { renderApp } from "../render-views/02-render-app.js";
import { renderTabs } from "../render-views/02-render-views.js";
import { cloudPushInFlight, cloudUser, fbDb } from "../state/cloud-sync.js";
import { setDb } from "../state/core.js";
import { pendingDirHandle, pendingFileHandle, setPendingDirHandle, setPendingFileHandle, setSyncedDirHandle, setSyncedFileHandle } from "../state/device-files.js";
import { managerPreviewStaffMode, setPreviewSavedRealDbJson } from "../state/undo-auth-admin.js";
import { countUnsyncedDaysThisMonth } from "../undo-auth-admin/03-device-presence.js";
import { applyCloudRoleBodyClass } from "../undo-auth-admin/07-act-as-staff.js";
import { autoSwitchToRestoredMonthIfNeeded } from "../print-export-storage/03-export-excel-json.js";
import { getAuthConfig, invalidateAuthConfigCache } from "../app-lock/05-file-password.js";
import { lockAppNow } from "../app-lock/05-lock-app-now.js";
import { updateAuthButtons } from "../app-lock/05-update-auth-buttons.js";
import { applyFullSnapshot, buildFullSnapshot, flushAllPendingBeforeLeave, syncWithDirHandle, syncWithFileHandle } from "./07-build-full-snapshot.js";
import { deleteStoredHandle, loadStoredHandle, saveStoredHandle } from "./07-folder-sync-portable.js";
import { refreshFolderStatusBarUI, updateFolderStatusBar } from "./08-auto-update.js";
import { connectSyncFolder } from "./08-connect-sync-folder.js";
import { isStoreSwitching } from "../core/app-globals.js";

export async function restoreRememberedHandles() {
  if (typeof indexedDB === "undefined" || isPublicWebHost()) return;
  try {
    const savedDir = await loadStoredHandle("dir");
    if (savedDir && typeof savedDir.queryPermission === "function") {
      const perm = await savedDir.queryPermission({ mode: "readwrite" });
      if (perm === "granted") {
        await syncWithDirHandle(savedDir, true);
      } else {
        setPendingDirHandle(savedDir);
      }
    }
    const savedFile = await loadStoredHandle("file");
    if (savedFile && typeof savedFile.queryPermission === "function") {
      const perm = await savedFile.queryPermission({ mode: "readwrite" });
      if (perm === "granted") {
        await syncWithFileHandle(savedFile, true);
      } else {
        setPendingFileHandle(savedFile);
      }
    }
  } catch (err) {
    console.warn("Không thể đọc thư mục đã ghi nhớ:", err);
  }
  refreshFolderStatusBarUI();
}
/** @param {string} kind */
export async function reconnectRememberedHandle(kind) {
  const handle = (kind === "dir") ? pendingDirHandle : pendingFileHandle;
  if (!handle || typeof handle.requestPermission !== "function") {
    if (kind === "dir") connectSyncFolder();
    else connectSingleLocalFile();
    return;
  }
  try {
    const perm = await handle.requestPermission({ mode: "readwrite" });
    if (perm !== "granted") {
      showQuickToast("⚠️ Trình duyệt chưa cấp quyền truy cập thư mục.");
      return;
    }
    if (kind === "dir") {
      await syncWithDirHandle(/** @type {FileSystemDirectoryHandle} */ (handle), true);
    } else {
      await syncWithFileHandle(/** @type {FileSystemFileHandle} */ (handle), true);
    }
  } catch (err) {
    if (err && err.name === "AbortError") return;
    uiAlert("Không thể kết nối lại: " + (err ? err.message : err));
  }
}
/** @param {string} kind */
export async function forgetRememberedHandle(kind) {
  if (kind === "dir" || kind === "all") {
    setSyncedDirHandle(null);
    setPendingDirHandle(null);
    await deleteStoredHandle("dir");
  }
  if (kind === "file" || kind === "all") {
    setSyncedFileHandle(null);
    setPendingFileHandle(null);
    await deleteStoredHandle("file");
  }
  refreshFolderStatusBarUI();
}
export async function connectSingleLocalFile() {
  if (typeof window.showSaveFilePicker !== "function") {
    uiAlert("Trình duyệt hiện tại không hỗ trợ lưu trực tiếp vào file local. Hãy dùng Google Chrome / Microsoft Edge bản mới hoặc chạy file MO_CHOT_TIEN_LOCAL.bat trong thư mục!");
    return;
  }
  try {
    const choice = (await uiConfirm(
      "Chọn cách gắn file Local (.json) trên ổ cứng:\n\n" +
      "• [Mở file có sẵn] = MỞ file .json có sẵn (nạp dữ liệu & mật khẩu cũ rồi tự động lưu tiếp vào file đó).\n" +
      "• [Tạo file mới] = TẠO file .json mới trên ổ cứng và tự động lưu mọi thay đổi vào đó.",
      { okLabel: "Mở file có sẵn", cancelLabel: "Tạo file mới", noEscape: true }
    ));
    let fh = null;
    if (choice && typeof window.showOpenFilePicker === "function") {
      const [opened] = await window.showOpenFilePicker({
        types: [{ description: "HNI23 Data JSON", accept: { "application/json": [".json"] } }],
        multiple: false
      });
      fh = opened;
      const file = await fh.getFile();
      const txt = await file.text();
      if (txt && txt.trim()) {
        const parsed = JSON.parse(txt);
        const hadAuthBefore = !!(getAuthConfig() && getAuthConfig().hash);
        applyFullSnapshot(parsed);
        autoSwitchToRestoredMonthIfNeeded();
        ensureMonth();
        updateAuthButtons();
        renderTabs();
        renderApp();
        const newAuth = getAuthConfig();
        if (!hadAuthBefore && newAuth && newAuth.hash) lockAppNow();
      }
    } else {
      fh = await window.showSaveFilePicker({
        suggestedName: SYNC_DATA_FILENAME,
        types: [{ description: "HNI23 Data JSON", accept: { "application/json": [".json"] } }]
      });
      const writable = await fh.createWritable();
      await writable.write(JSON.stringify(buildFullSnapshot(), null, 2));
      await writable.close();
    }
    setSyncedFileHandle(fh);
    setPendingFileHandle(null);
    await saveStoredHandle("file", fh);
    updateFolderStatusBar(`💽 Đã gắn file Local [${fh.name}] — Mọi thay đổi & mật khẩu tự động lưu thẳng vào file này`);
  } catch (err) {
    if (err && err.name === "AbortError") return;
    uiAlert("Không thể gắn file local: " + (err ? err.message : err));
  }
}
// Gắn bộ nghe rời trang / ẩn tab / localStorage từ tab khác (gọi từ modules/boot/boot.js).
export function installLeaveAndStorageListeners() {
  window.addEventListener("beforeunload", flushAllPendingBeforeLeave);
  // còn số chưa gửi lên Cloud -> trình duyệt hỏi lại trước khi đóng
  window.addEventListener("beforeunload", (ev) => {
    try {
      if (managerPreviewStaffMode || isStoreSwitching()) return;
      if (isLocalSaveFailing() && !(cloudUser && fbDb)) { ev.preventDefault(); ev.returnValue = "Số vừa nhập chưa lưu được vào máy — vẫn đóng?"; return; }
      if (!cloudUser || !fbDb) return;
      if (countUnsyncedDaysThisMonth().length > 0 || cloudPushInFlight) { ev.preventDefault(); ev.returnValue = "Còn số chưa gửi lên Cloud — vẫn đóng?"; }
    } catch (e) { swallow(e, "07-folder-sync-portable:517"); }
  });
  document.addEventListener("visibilitychange", function() {
    if (document.visibilityState === "hidden") {
      flushAllPendingBeforeLeave();
    }
  });
  // Đồng bộ giữa nhiều tab mở cùng lúc trên CÙNG 1 trình duyệt (tránh Tab 1 và Tab 2 ghi đè localStorage nhau)
  window.addEventListener("storage", function(e) {
    if (!e || !e.key) return;
    if (e.key === STORAGE_KEY && e.newValue) {
      if (managerPreviewStaffMode) {
        setPreviewSavedRealDbJson(e.newValue);
        return;
      }
      try {
        const parsed = JSON.parse(e.newValue);
        if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
          setDb(sanitizeAndValidateDb(parsed));
          invalidatePerfCaches();
          if (!document.body.classList.contains("cloud-gate-locked")) {
            scheduleSafeRemoteUIRefresh();
          }
        }
      } catch (e) { swallow(e, "07-folder-sync-portable:541"); }
    } else if (
      e.key === AUTH_STORAGE_KEY ||
      e.key === STAFF_AUTH_STORAGE_KEY ||
      e.key === REPORT_LOCK_STORAGE_KEY ||
      e.key === CUSTOM_DEPOSITORS_STORAGE_KEY ||
      e.key === CLOUD_ROLES_STORAGE_KEY
    ) {
      invalidateAuthConfigCache();
      invalidatePerfCaches();
      applyCloudRoleBodyClass();
      updateAuthButtons();
      updateCloudStatusUI();
      if (!document.body.classList.contains("cloud-gate-locked")) {
        scheduleSafeRemoteUIRefresh();
      }
    } else if (e.key === getCloudBaseStorageKey()) {
      loadPersistedCloudBaseMap();
    }
  });
}
