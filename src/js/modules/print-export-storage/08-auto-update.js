import { swallow } from "../core/diag.js";
import { setHtml } from "../core/safe-html.js";
import { escXml } from "../core/ui-toast.js";
import { APP_VERSION_IN_HTML_RE, AUTO_UPDATE_GUARD_KEY, SYNC_DATA_FILENAME } from "../pure/app-keys.js";
import { autoUpdateModalWaitSince, lastFolderStatusText, localServerActive, pendingDirHandle, pendingFileHandle, setAutoUpdateModalWaitSince, setLastFolderStatusText, setPendingDirHandle, setPendingFileHandle, setSyncedDirHandle, setSyncedFileHandle, syncedDirHandle, syncedFileHandle } from "../state/print-export-storage.js";
import { deleteStoredHandle } from "./07-folder-sync-portable.js";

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

/** @param {string} target */
export function autoUpdateGuardAllows(target) {
  try {
    const g = JSON.parse(sessionStorage.getItem(AUTO_UPDATE_GUARD_KEY) || "null");
    if (g && g.target === target && Date.now() - g.at < 10 * 60 * 1000 && g.count >= 2) return false;
    const count = (g && g.target === target && Date.now() - g.at < 10 * 60 * 1000) ? g.count + 1 : 1;
    sessionStorage.setItem(AUTO_UPDATE_GUARD_KEY, JSON.stringify({ target, at: Date.now(), count }));
  } catch (e) { swallow(e, "08-auto-update:67"); }
  return true;
}

/** @param {Promise<unknown>} promise @param {number} ms */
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

/** @param {string} filename @param {string} textContent */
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

/** @param {string} text */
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
            : `💽 Đang gắn file Local [${syncedFileHandle?.name || ""}] — Tự động lưu dữ liệu & mật khẩu`)
    );
    let actHtml = "";
    if (pendingDirHandle) {
      actHtml += `<button type="button" class="btn-reconnect-fast" data-act-click="reconnectRememberedHandle('dir')">⚡ Kết nối lại thư mục [${escXml(pendingDirHandle.name)}]</button>`;
    }
    if (pendingFileHandle) {
      actHtml += `<button type="button" class="btn-reconnect-fast" data-act-click="reconnectRememberedHandle('file')">⚡ Kết nối lại file [${escXml(pendingFileHandle.name)}]</button>`;
    }
    if (!localServerActive || syncedDirHandle || syncedFileHandle) {
      actHtml += `<button type="button" class="btn-white btn-sm u-b-1px-solid-86efac" data-act-click="disconnectSyncFolder()">Ngắt kết nối</button>`;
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
    actHtml += `<button type="button" class="btn-white btn-sm u-b-1px-solid-fcd34d" data-act-click="connectSyncFolder()">Đổi thư mục</button>`;
    actHtml += `<button type="button" class="btn-white btn-sm u-b-1px-solid-cbd5e1" data-act-click="forgetRememberedHandle('all')">Quên</button>`;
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
