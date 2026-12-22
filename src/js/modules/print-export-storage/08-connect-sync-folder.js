// V22.1: tách từ 05-login-gate-signout-p2.js, 08-auto-update.js để các module không còn vòng phụ thuộc (bỏ cổng core/ports.js).
// Gồm: renderCloudVersionBanner, performAutoUpdate, reloadToUpdateNow, checkForNewVersionNow, startAutoUpdateWatcher, initLocalServerMode, connectSyncFolder
import { compareVersionStrings, noteRemoteAppVersion } from "../cloud-sync/05-login-gate-signout-p2.js";
import { isPublicWebHost } from "../cloud-sync/05-login-gate-signout.js";
import { isUserCurrentlyTyping } from "../cloud-sync/06-remote-apply.js";
import { cancelScheduledCloudPush } from "../cloud-sync/11-cancel-scheduled-cloud-push.js";
import { pushDirtyChangesToCloud } from "../cloud-sync/11-push-dirty.js";
import { persistDbToLocalStorage } from "../core/01-core-dialogs-state-p2.js";
import { flushPendingIdbWrites, getAppVersion } from "../core/01-core-dialogs-state.js";
import { getCustomDepositors } from "../core/03-depositors-mb-slip.js";
import { lsGet, swallow } from "../core/diag.js";
import { setHtml } from "../core/safe-html.js";
import { onSignal } from "../core/signals.js";
import { uiAlert } from "../core/ui-dialogs.js";
import { escXml, showQuickToast } from "../core/ui-toast.js";
import { SNAPSHOT_TS_KEY, SYNC_DATA_FILENAME } from "../pure/app-keys.js";
import { cloudRemoteVersionNotice, cloudUser, cloudVersionBannerDismissed, fbDb } from "../state/cloud-sync.js";
import { db } from "../state/core.js";
import { autoUpdateBlockedVer, autoUpdateBusy, autoUpdateTimer, folderSyncTimer, localServerActive, setAutoUpdateBlockedVer, setAutoUpdateBusy, setAutoUpdateTimer, setFolderSyncTimer, setLocalServerActive } from "../state/print-export-storage.js";
import { managerPreviewStaffMode } from "../state/undo-auth-admin.js";
import { getManagerEmailsList } from "../undo-auth-admin/02-display-login-name.js";
import { isReportRowsLocked } from "../undo-auth-admin/07-act-as-staff.js";
import { toggleManagerStaffPreview } from "../undo-auth-admin/07-add-day-activity-log.js";
import { getAuthConfig } from "./05-file-password.js";
import { getStaffAuthConfig } from "./06-is-staff-protected.js";
import { applyFullSnapshot, buildFullSnapshot, syncWithDirHandle } from "./07-build-full-snapshot.js";
import { flushActiveInputBeforeAction, hasMeaningfulData, saveStoredHandle } from "./07-folder-sync-portable.js";
import { autoUpdateGuardAllows, fetchLatestAppVersion, isAutoUpdateBlockedByOpenDialog, updateFolderStatusBar, withTimeout } from "./08-auto-update.js";

export function renderCloudVersionBanner() {
  const bar = document.getElementById("cloudVersionBanner");
  const txt = document.getElementById("cloudVersionBannerText");
  if (!bar || !txt) return;
  if (cloudRemoteVersionNotice && cloudRemoteVersionNotice !== cloudVersionBannerDismissed && compareVersionStrings(cloudRemoteVersionNotice, getAppVersion()) > 0) {
    const onWeb = location.protocol.startsWith("http");
    // web tự cập nhật (trừ khi đã thử 2 lần không được -> chờ người dùng bấm nút)
    if (onWeb && autoUpdateBlockedVer !== cloudRemoteVersionNotice) setTimeout(checkForNewVersionNow, 1500);
    setHtml(txt, onWeb
      ? `🚀 <strong>Đã có phiên bản mới ${escXml(cloudRemoteVersionNotice)}</strong> (máy này đang chạy <strong>${escXml(getAppVersion())}</strong>). Bấm <strong>🔄 Tải lại để cập nhật</strong>, số liệu đang nhập được lưu trước khi tải lại.`
      : `🚀 <strong>Đã có phiên bản mới ${escXml(cloudRemoteVersionNotice)}</strong> trên hệ thống Cloud (máy này đang chạy <strong>${escXml(getAppVersion())}</strong>). Hãy chép file HTML bản mới nhất vào máy rồi mở lại.`);
    const btn = document.getElementById("cloudVersionReloadBtn");
    if (btn) btn.style.display = onWeb ? "" : "none";
    bar.style.display = "flex";
  } else {
    bar.style.display = "none";
  }
}

// V22.1: tầng dưới phát tín hiệu thay vì gọi thẳng (core/signals.js)
onSignal("cloudVersion", renderCloudVersionBanner);
/** @param {string} newVer @param {{ manual: boolean }} [opts] */
export async function performAutoUpdate(newVer, opts) {
  const manual = !!(opts && opts.manual);
  if (autoUpdateBusy) return;
  if (!manual && isAutoUpdateBlockedByOpenDialog()) return; // lần kiểm tra sau (30–60 giây) sẽ thử lại
  if (!manual && !autoUpdateGuardAllows(newVer)) {
    // Tránh tải lại vòng lặp nếu trình duyệt còn giữ bản cũ: chuyển sang hiện nút để người dùng tự bấm.
    setAutoUpdateBlockedVer(newVer);
    if (typeof renderCloudVersionBanner === "function") renderCloudVersionBanner();
    return;
  }
  setAutoUpdateBusy(true);
  showQuickToast(manual
    ? "🔄 Đang lưu số liệu và tải lại để cập nhật..."
    : `🚀 Có phiên bản mới ${newVer} — đang lưu số liệu và tự cập nhật...`);
  // Chờ người dùng rời ô đang nhập (tối đa 20 giây) để không cắt ngang lúc gõ
  // (Người dùng tự bấm nút thì không chờ: đang bấm nút tức là đã rời ô nhập.)
  for (let i = 0; !manual && i < 20 && isUserCurrentlyTyping(); i++) await new Promise(r => setTimeout(r, 1000));
  try { flushActiveInputBeforeAction(); } catch (e) { swallow(e, "08-auto-update:101"); }
  if (managerPreviewStaffMode) {
    try { toggleManagerStaffPreview(false); } catch (e) { swallow(e, "08-auto-update:103"); }
  }
  try {
    persistDbToLocalStorage();
    if (typeof flushPendingIdbWrites === "function") await withTimeout(flushPendingIdbWrites(), 2500);
  } catch (e) { swallow(e, "08-auto-update:108"); }
  // Lưu xong lên máy chủ local / Cloud rồi mới tải lại (số đã nằm trong bộ nhớ trình duyệt nên không mất)
  try {
    if (folderSyncTimer) { clearTimeout(folderSyncTimer); setFolderSyncTimer(null); }
    if (localServerActive) {
      await withTimeout(fetch("/api/save", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(buildFullSnapshot(), null, 2) }), 4000);
    }
  } catch (e) { swallow(e, "08-auto-update:115"); }
  try {
    if (typeof cancelScheduledCloudPush === "function") cancelScheduledCloudPush();
    if (fbDb && cloudUser) await withTimeout(pushDirtyChangesToCloud(true), 4000);
  } catch (e) { swallow(e, "08-auto-update:119"); }
  try {
    if ("serviceWorker" in navigator && navigator.serviceWorker.getRegistrations) {
      const regs = await navigator.serviceWorker.getRegistrations();
      await withTimeout(Promise.all(regs.map(r => r.update().catch(() => {}))), 3000);
    }
  } catch (e) { swallow(e, "08-auto-update:125"); }
  if (localServerActive) location.replace("/");
  else if (manual) location.replace(location.pathname + "?u=" + Date.now() + location.hash); // bỏ qua mọi bộ nhớ đệm
  else location.reload();
}

// Nút "🔄 Tải lại để cập nhật" trên thanh báo bản mới (thay cho hướng dẫn bấm Ctrl + F5, khó làm trên điện thoại).
export function reloadToUpdateNow() {
  if (!location.protocol.startsWith("http")) {
    uiAlert("Máy này đang mở file HTML trực tiếp: hãy chép file HTML bản mới nhất vào máy rồi mở lại.");
    return;
  }
  performAutoUpdate(cloudRemoteVersionNotice || autoUpdateBlockedVer || "", { manual: true });
}

export async function checkForNewVersionNow() {
  if (autoUpdateBusy) return;
  if (!location.protocol.startsWith("http")) return; // mở file trực tiếp: không tự cập nhật được
  try {
    const latest = await fetchLatestAppVersion();
    if (latest && compareVersionStrings(latest, getAppVersion()) > 0) {
      // Ghi nhận bản mới để thanh báo có nút "Tải lại để cập nhật" kể cả khi chưa đăng nhập Cloud.
      noteRemoteAppVersion(latest);
      if (autoUpdateBlockedVer === latest) return;
      await performAutoUpdate(latest);
    }
  } catch (e) { swallow(e, "08-auto-update:151"); }
}

export function startAutoUpdateWatcher() {
  if (!location.protocol.startsWith("http")) return;
  if (autoUpdateTimer) clearInterval(autoUpdateTimer);
  const everyMs = localServerActive ? 30 * 1000 : 60 * 1000;
  setAutoUpdateTimer(setInterval(checkForNewVersionNow, everyMs));
  setTimeout(checkForNewVersionNow, 5000);
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "visible") checkForNewVersionNow();
  });
}

export async function initLocalServerMode() {
  if (!location.protocol.startsWith("http") || isPublicWebHost()) return false;
  try {
    const res = await fetch("/api/load", { cache: "no-store" });
    if (!res.ok) return false;
    const data = await res.json();
    setLocalServerActive(true);
    const localTs = Number(lsGet(SNAPSHOT_TS_KEY)) || 0;
    const hasLocal = hasMeaningfulData(db) || !!(getAuthConfig() && getAuthConfig().hash) || !!(getStaffAuthConfig() && getStaffAuthConfig().hash) || getCustomDepositors().length > 0 || getManagerEmailsList().length > 0 || isReportRowsLocked();

    if (data && data.__hni23_snapshot && Number(data.savedAt) > 0) {
      if (!hasLocal || Number(data.savedAt) >= localTs) {
        applyFullSnapshot(data);
      } else {
        await fetch("/api/save", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(buildFullSnapshot(false), null, 2)
        });
      }
    } else if (hasLocal) {
      // File hni23_data_and_auth.json trên ổ cứng vừa bị xóa hoặc đang trắng -> TỰ ĐỘNG TÁI TẠO TỪ BỘ NHỚ TRÌNH DUYỆT!
      await fetch("/api/save", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(buildFullSnapshot(false), null, 2)
      });
      setTimeout(() => showQuickToast("♻️ Đã tự phục hồi file hni23_data_and_auth.json từ bộ nhớ trình duyệt!"), 500);
    }
    updateFolderStatusBar(`🖥️ LOCAL SERVER đang chạy — Tự động lưu [${SYNC_DATA_FILENAME}] & sao lưu 14 ngày trong [backup_auto/]`);
    return true;
  } catch {
    return false;
  }
}

export async function connectSyncFolder() {
  if (typeof window.showDirectoryPicker !== "function") {
    uiAlert("Trình duyệt hiện tại không hỗ trợ chọn thư mục trực tiếp (hãy dùng Google Chrome hoặc Microsoft Edge trên máy tính). Bạn vẫn có thể chạy file MO_CHOT_TIEN_LOCAL.bat hoặc dùng nút [💾 Lưu file HTML chuyển máy (.html)]!");
    return;
  }
  try {
    const dirHandle = await window.showDirectoryPicker({ mode: "readwrite" });
    await saveStoredHandle("dir", dirHandle);
    await syncWithDirHandle(dirHandle, false);
    uiAlert(`Kết nối thành công thư mục [${dirHandle.name}]!\n\nHệ thống đã GHI NHỚ thư mục này. Từ giờ mọi dữ liệu + mật khẩu tự động lưu vào file [${SYNC_DATA_FILENAME}], lần sau mở lại chỉ cần bấm 1 nút [⚡ Kết nối lại] là xong (hoặc mở qua MO_CHOT_TIEN_LOCAL.bat để tự động hoàn toàn 100%).`);
  } catch (err) {
    if (err && err.name === "AbortError") return;
    uiAlert("Không thể kết nối thư mục: " + (err ? err.message : err));
  }
}
