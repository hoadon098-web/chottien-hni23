import { APP_VERSION_IN_HTML_RE, AUTO_UPDATE_GUARD_KEY, SNAPSHOT_TS_KEY, SYNC_DATA_FILENAME } from "../pure/app-keys.js";
import { applyFullSnapshot, buildFullSnapshot, deleteStoredHandle, flushActiveInputBeforeAction, hasMeaningfulData, saveStoredHandle, syncWithDirHandle } from "./07-folder-sync-portable.js";
import { autoUpdateBlockedVer, autoUpdateBusy, autoUpdateModalWaitSince, autoUpdateTimer, folderSyncTimer, lastFolderStatusText, localServerActive, pendingDirHandle, pendingFileHandle, setAutoUpdateBlockedVer, setAutoUpdateBusy, setAutoUpdateModalWaitSince, setAutoUpdateTimer, setFolderSyncTimer, setLastFolderStatusText, setLocalServerActive, setPendingDirHandle, setPendingFileHandle, setSyncedDirHandle, setSyncedFileHandle, syncedDirHandle, syncedFileHandle } from "../state/print-export-storage.js";
import { flushPendingIdbWrites, getAppVersion } from "../core/01-core-dialogs-state.js";
import { persistDbToLocalStorage } from "../core/01-core-dialogs-state-p2.js";
import { getCustomDepositors } from "../core/03-depositors-mb-slip.js";
import { isReportRowsLocked, toggleManagerStaffPreview } from "../undo-auth-admin/07-act-as-staff.js";
import { getManagerEmailsList } from "../undo-auth-admin/02-roles-login-session.js";
import { cancelScheduledCloudPush, pushDirtyChangesToCloud } from "../cloud-sync/11-push-dirty.js";
import { escXml, showQuickToast } from "../core/ui-toast.js";
import { cloudRemoteVersionNotice, cloudUser, fbDb } from "../state/cloud-sync.js";
import { isPublicWebHost } from "../cloud-sync/05-login-gate-signout.js";
import { compareVersionStrings, noteRemoteAppVersion, renderCloudVersionBanner } from "../cloud-sync/05-login-gate-signout-p2.js";
import { db } from "../state/core.js";
import { getAuthConfig } from "./05-file-password.js";
import { getStaffAuthConfig } from "./06-staff-password.js";
import { isUserCurrentlyTyping } from "../cloud-sync/06-remote-apply.js";
import { managerPreviewStaffMode } from "../state/undo-auth-admin.js";
import { setHtml } from "../core/safe-html.js";
import { uiAlert } from "../core/ui-dialogs.js";
import { lsGet, swallow } from "../core/diag.js";

// ==================== CÓ BẢN MỚI → MỌI MÁY TỰ CẬP NHẬT (KHÔNG HỎI) ====================

export function autoUpdateCheckUrl() {
  // Máy chủ local: "/" luôn chuyển tới file bản mới nhất trong thư mục. Web: tải lại chính trang này.
  if (localServerActive) return "/";
  return location.pathname || "/";
}

export async function fetchLatestAppVersion() {
  // Máy chủ local bản cũ chỉ nhận đúng "/" (không kèm ?...) nên không thêm tham số chống cache
  const base = autoUpdateCheckUrl();
  const url = localServerActive ? base : base + (base.includes("?") ? "&" : "?") + "vcheck=" + Date.now();
  const res = await fetch(url, { cache: "no-store", credentials: "same-origin" });
  if (!res.ok || !res.body || !res.body.getReader) {
    if (!res.ok) return "";
    const txt = await res.text();
    const mm = txt.match(APP_VERSION_IN_HTML_RE);
    return mm ? mm[1] : "";
  }
  // Đọc từng phần, thấy số phiên bản là dừng (không cần tải hết file)
  const reader = res.body.getReader();
  const dec = new TextDecoder();
  let buf = "";
  let total = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.length;
      buf += dec.decode(value, { stream: true });
      const mm = buf.match(APP_VERSION_IN_HTML_RE);
      if (mm) return mm[1];
      if (buf.length > 4000) buf = buf.slice(-4000);
      if (total > 8 * 1024 * 1024) break;
    }
  } finally {
    try { reader.cancel(); } catch (e) { swallow(e, "08-auto-update:56"); }
  }
  return "";
}

export function autoUpdateGuardAllows(target) {
  try {
    const g = JSON.parse(sessionStorage.getItem(AUTO_UPDATE_GUARD_KEY) || "null");
    if (g && g.target === target && Date.now() - g.at < 10 * 60 * 1000 && g.count >= 2) return false;
    const count = (g && g.target === target && Date.now() - g.at < 10 * 60 * 1000) ? g.count + 1 : 1;
    sessionStorage.setItem(AUTO_UPDATE_GUARD_KEY, JSON.stringify({ target, at: Date.now(), count }));
  } catch (e) { swallow(e, "08-auto-update:67"); }
  return true;
}

export async function withTimeout(promise, ms) {
  return Promise.race([promise, new Promise(r => setTimeout(r, ms))]);
}

export function isAutoUpdateBlockedByOpenDialog() {
  try {
    const open = Array.from(document.querySelectorAll(".hni-dlg-bd, .modal-backdrop.open"))
      .filter(el => el.id !== "staffErpUnlockModal");
    if (!open.length) { setAutoUpdateModalWaitSince(0); return false; }
    if (!autoUpdateModalWaitSince) setAutoUpdateModalWaitSince(Date.now());
    return Date.now() - autoUpdateModalWaitSince < 10 * 60 * 1000;
  } catch { return false; }
}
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

export async function writeTextToSyncedFolder(filename, textContent) {
  if (!syncedDirHandle) throw new Error("Chưa kết nối thư mục");
  const fileHandle = await syncedDirHandle.getFileHandle(filename, { create: true });
  const writable = await fileHandle.createWritable();
  await writable.write(textContent);
  await writable.close();
}

export function refreshFolderStatusBarUI() {
  updateFolderStatusBar(lastFolderStatusText);
}

export function updateFolderStatusBar(text) {
  if (text !== undefined) setLastFolderStatusText(text);
  const bar = document.getElementById("folderStatusBar");
  const txt = document.getElementById("folderStatusText");
  const act = document.getElementById("folderStatusActions");
  if (!bar || !txt || !act) return;

  const isConnected = !!(localServerActive || syncedDirHandle || syncedFileHandle);
  const hasPending = !!(pendingDirHandle || pendingFileHandle);

  if (isConnected) {
    bar.style.display = "flex";
    bar.classList.remove("is-pending");
    txt.textContent = lastFolderStatusText || (
      localServerActive
        ? `🖥️ LOCAL SERVER đang chạy — Tự động lưu dữ liệu & mật khẩu vào [${SYNC_DATA_FILENAME}]`
        : (syncedDirHandle
            ? `📁 Đang kết nối thư mục [${syncedDirHandle.name}] — Tự động lưu dữ liệu & mật khẩu`
            : `💽 Đang gắn file Local [${syncedFileHandle.name}] — Tự động lưu dữ liệu & mật khẩu`)
    );
    let actHtml = "";
    if (pendingDirHandle) {
      actHtml += `<button type="button" class="btn-reconnect-fast" data-act-click="reconnectRememberedHandle('dir')">⚡ Kết nối lại thư mục [${escXml(pendingDirHandle.name)}]</button>`;
    }
    if (pendingFileHandle) {
      actHtml += `<button type="button" class="btn-reconnect-fast" data-act-click="reconnectRememberedHandle('file')">⚡ Kết nối lại file [${escXml(pendingFileHandle.name)}]</button>`;
    }
    if (!localServerActive || syncedDirHandle || syncedFileHandle) {
      actHtml += `<button type="button" class="btn-white btn-sm" style="border:1px solid #86efac;" data-act-click="disconnectSyncFolder()">Ngắt kết nối</button>`;
    }
    setHtml(act, actHtml);

  } else if (hasPending) {
    bar.style.display = "flex";
    bar.classList.add("is-pending");
    const parts = [];
    let actHtml = "";
    if (pendingDirHandle) {
      parts.push(`thư mục [${pendingDirHandle.name}]`);
      actHtml += `<button type="button" class="btn-reconnect-fast" data-act-click="reconnectRememberedHandle('dir')">⚡ Kết nối lại thư mục [${escXml(pendingDirHandle.name)}] (1 chạm)</button>`;
    }
    if (pendingFileHandle) {
      parts.push(`file [${pendingFileHandle.name}]`);
      actHtml += `<button type="button" class="btn-reconnect-fast" data-act-click="reconnectRememberedHandle('file')">⚡ Kết nối lại file [${escXml(pendingFileHandle.name)}] (1 chạm)</button>`;
    }
    txt.textContent = `📁 Đã ghi nhớ ${parts.join(" & ")} — Bấm nút bên phải để bật lại tự động lưu (không cần chọn lại thư mục):`;
    actHtml += `<button type="button" class="btn-white btn-sm" style="border:1px solid #fcd34d;" data-act-click="connectSyncFolder()">Đổi thư mục</button>`;
    actHtml += `<button type="button" class="btn-white btn-sm" style="border:1px solid #cbd5e1;" data-act-click="forgetRememberedHandle('all')">Quên</button>`;
    setHtml(act, actHtml);

  } else {
    bar.style.display = "none";
    bar.classList.remove("is-pending");
    setHtml(act, "");

  }
}

export async function disconnectSyncFolder() {
  setSyncedDirHandle(null);
  setSyncedFileHandle(null);
  setPendingDirHandle(null);
  setPendingFileHandle(null);
  if (!localServerActive) {
    await deleteStoredHandle("dir");
    await deleteStoredHandle("file");
    setLastFolderStatusText("");
  } else {
    await deleteStoredHandle("dir");
    await deleteStoredHandle("file");
    setLastFolderStatusText(`🖥️ LOCAL SERVER đang chạy — Tự động lưu dữ liệu & mật khẩu trực tiếp vào [${SYNC_DATA_FILENAME}] trong thư mục`);
  }
  updateFolderStatusBar(lastFolderStatusText);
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

// Gắn bộ nghe afterprint (gọi từ modules/boot/boot.js).
export function installAfterPrintListener() {
  window.addEventListener("afterprint", () => {
    document.body.classList.remove("printing-handover", "printing-staff-slip");
    const styleEl = document.getElementById("dynamic-print-page-style");
    if (styleEl) {
      styleEl.textContent = "";
    }
  });
}
