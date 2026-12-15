import { APP_VERSION_IN_HTML_RE, AUTO_UPDATE_GUARD_KEY, SNAPSHOT_TS_KEY, SYNC_DATA_FILENAME } from "../pure/app-keys.js";
import { DEFAULT_HNI23_FULL_ADDR } from "../pure/deposit-split.js";
import { applyFullSnapshot, buildFullSnapshot, deleteStoredHandle, flushActiveInputBeforeAction, hasMeaningfulData, saveStoredHandle, syncWithDirHandle } from "./07-folder-sync-portable.js";
import { autoUpdateBlockedVer, autoUpdateBusy, autoUpdateModalWaitSince, autoUpdateTimer, folderSyncTimer, lastFolderStatusText, localServerActive, pendingDirHandle, pendingFileHandle, setAutoUpdateBlockedVer, setAutoUpdateBusy, setAutoUpdateModalWaitSince, setAutoUpdateTimer, setFolderSyncTimer, setLastFolderStatusText, setLocalServerActive, setPendingDirHandle, setPendingFileHandle, setSyncedDirHandle, setSyncedFileHandle, syncedDirHandle, syncedFileHandle } from "../state/print-export-storage.js";
import { flushPendingIdbWrites, getAppVersion, persistDbToLocalStorage } from "../core/01-core-dialogs-state.js";
import { getCustomDepositors } from "../core/03-depositors-mb-slip.js";
import { blockIfStaffCloudAccount, isReportRowsLocked, toggleManagerStaffPreview } from "../undo-auth-admin/07-act-as-staff.js";
import { getManagerEmailsList } from "../undo-auth-admin/02-roles-login-session.js";
import { closeMonthSettingsModal, closeStaffSettingsPopup, closeSummaryPopup } from "../render-views/07-summary-settings-views.js";
import { cancelScheduledCloudPush, pushDirtyChangesToCloud } from "../cloud-sync/11-push-dirty.js";
import { closeBccsCcqModal } from "../reports-import/07-bccs-ccq.js";
import { closeDayActionMenus, closeFeatureMenu, escXml, showQuickToast } from "./03-export-excel-json.js";
import { closeHandoverModal } from "./02-handover.js";
import { closeStaffSlipModal } from "./01-staff-slip-print.js";
import { cloudRemoteVersionNotice, cloudUser, fbDb } from "../state/cloud-sync.js";
import { compareVersionStrings, isPublicWebHost, noteRemoteAppVersion, renderCloudVersionBanner } from "../cloud-sync/05-login-gate-signout.js";
import { db } from "../state/core.js";
import { formatSlipPrintStamp } from "../pure/format-vn.js";
import { getAuthConfig } from "./05-file-password.js";
import { getSavedCloudConfig } from "../cloud-sync/02-firebase-sdk-session.js";
import { getStaffAuthConfig } from "./06-staff-password.js";
import { hniRequestPrint } from "./09-mobile-print.js";
import { isUserCurrentlyTyping } from "../cloud-sync/06-remote-apply.js";
import { managerPreviewStaffMode } from "../state/undo-auth-admin.js";
import { setHtml } from "../core/safe-html.js";
import { uiAlert } from "../core/ui-dialogs.js";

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
    try { reader.cancel(); } catch {}
  }
  return "";
}

export function autoUpdateGuardAllows(target) {
  try {
    const g = JSON.parse(sessionStorage.getItem(AUTO_UPDATE_GUARD_KEY) || "null");
    if (g && g.target === target && Date.now() - g.at < 10 * 60 * 1000 && g.count >= 2) return false;
    const count = (g && g.target === target && Date.now() - g.at < 10 * 60 * 1000) ? g.count + 1 : 1;
    sessionStorage.setItem(AUTO_UPDATE_GUARD_KEY, JSON.stringify({ target, at: Date.now(), count }));
  } catch {}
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
  try { flushActiveInputBeforeAction(); } catch {}
  if (managerPreviewStaffMode) {
    try { toggleManagerStaffPreview(false); } catch {}
  }
  try {
    persistDbToLocalStorage();
    if (typeof flushPendingIdbWrites === "function") await withTimeout(flushPendingIdbWrites(), 2500);
  } catch {}
  // Lưu xong lên máy chủ local / Cloud rồi mới tải lại (số đã nằm trong bộ nhớ trình duyệt nên không mất)
  try {
    if (folderSyncTimer) { clearTimeout(folderSyncTimer); setFolderSyncTimer(null); }
    if (localServerActive) {
      await withTimeout(fetch("/api/save", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(buildFullSnapshot(), null, 2) }), 4000);
    }
  } catch {}
  try {
    if (typeof cancelScheduledCloudPush === "function") cancelScheduledCloudPush();
    if (fbDb && cloudUser) await withTimeout(pushDirtyChangesToCloud(true), 4000);
  } catch {}
  try {
    if ("serviceWorker" in navigator && navigator.serviceWorker.getRegistrations) {
      const regs = await navigator.serviceWorker.getRegistrations();
      await withTimeout(Promise.all(regs.map(r => r.update().catch(() => {}))), 3000);
    }
  } catch {}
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
  } catch {}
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
    const localTs = Number(localStorage.getItem(SNAPSHOT_TS_KEY)) || 0;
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

export function buildCleanPortableHTMLString(snap, cloudCfgOverride) {
  const safeJson = JSON.stringify(snap).replace(/<\//g, "<\\/");
  const clone = /** @type {HTMLElement} */ (document.documentElement.cloneNode(true));
  const q = (sel) => clone.querySelector(sel);
  const setVal = (sel, v) => {
    const el = q(sel);
    if (!el) return;
    el.value = v;
    if (el.tagName === "INPUT" || el.tagName === "TEXTAREA") el.setAttribute("value", v);
    if (el.tagName === "TEXTAREA") el.textContent = v;
  };
  const setDisp = (sel, d) => { const el = q(sel); if (el) el.style.display = d; };
  const setSel = (sel, v) => {
    const el = q(sel);
    if (!el) return;
    el.value = v;
    el.querySelectorAll("option").forEach(o => { if (o.value === v) o.setAttribute("selected", ""); else o.removeAttribute("selected"); });
  };
  const setChk = (sel, c) => {
    const el = q(sel);
    if (!el) return;
    el.checked = !!c;
    if (c) el.setAttribute("checked", ""); else el.removeAttribute("checked");
  };
  const setDis = (sel, d) => {
    const el = q(sel);
    if (!el) return;
    el.disabled = !!d;
    if (d) el.setAttribute("disabled", ""); else el.removeAttribute("disabled");
  };

  const cloneBody = q("body");
  if (cloneBody) {
    cloneBody.classList.remove(
      "app-locked", "app-just-unlocked", "printing-handover", "printing-staff-slip",
      "cloud-gate-locked", "role-staff-account", "role-region-account", "cloud-nonregion",
      "cloud-nonregion-strict", "acting-as-staff", "has-fab", "has-back-btn", "toroi-open"
    );
    if (cloudCfgOverride && cloudCfgOverride.requireCloudLogin) cloneBody.classList.add("cloud-gate-locked");
  }
  // Bản sao trang và các hàm phụ thao tác trên nó, dùng cho 2 bước dọn bên dưới.
  const px = { clone, q, snap, setVal, setDisp, setSel, setChk, setDis };
  resetPortableCloneVisibility(px);

  resetPortableCloneTextsAndInputs(px);

  const setCls = (sel, cls) => { const el = q(sel); if (el) el.className = cls; };
  setCls("#managerReconcileFileCheck", "");
  setCls("#btnManagerSession", "nav-dd-item admin-only-ui");
  setCls("#cloudModalStatusCard", "cloud-status-card");
  setCls("#btnClearTabStaff", "clear-tab-btn active");
  setCls("#btnClearTabDay", "clear-tab-btn");
  setCls("#btnCloudTabConn", "cloud-tab-btn active");
  setCls("#btnCloudTabSetup", "cloud-tab-btn admin-only-ui region-only-ui");
  setCls("#btnCloudTabGuide", "cloud-tab-btn");
  setCls("#btnHoModeCa1", "ho-mode-btn");
  setCls("#btnHoModeCa2", "ho-mode-btn");
  setCls("#btnHoModeAll", "ho-mode-btn");
  const cBtn = q("#btnCloudSync");
  if (cBtn) { cBtn.className = "nav-tool-btn btn-cloud-idle"; cBtn.title = "Kết nối & đồng bộ Firebase Cloud"; }
  const se = q("#cloudSetupEditBox"); if (se) se.removeAttribute("open");
  const le = q("#cloudLegacyEmailBox"); if (le) le.removeAttribute("open");
  const cc = q("#hni23-cloud-config");
  if (cc) {
    const cfgToEmbed = (cloudCfgOverride !== undefined) ? cloudCfgOverride : getSavedCloudConfig();
    cc.textContent = cfgToEmbed ? JSON.stringify(cfgToEmbed).replace(/<\//g, "<\\/") : "{}";
  }
  const emb = q("#hni23-embedded-data");
  if (emb) emb.textContent = safeJson;

  return "\uFEFF<!DOCTYPE html>\n" + clone.outerHTML;
}

// File HTML xuất mang đi: đưa bản sao trang về trạng thái mặc định — đóng hộp thoại/menu, xóa nội dung động, ẩn/hiện đúng mục.
export function resetPortableCloneVisibility(px) {
  px.clone.querySelectorAll(".modal-backdrop").forEach(el => el.classList.remove("open"));
  ["#cloudLoginGate", "#lockScreen"].forEach(s => { const el = px.q(s); if (el) el.classList.remove("unlocking"); });
  ["#btnHeaderSummary", "#btnFeatureMenu"].forEach(s => { const el = px.q(s); if (el) el.classList.remove("is-active-tab", "is-open"); });
  ["#monthSettingsModal", "#featureDropdownMenu", "#toRoiOverlay", "#ddGroup-cfg", "#ddGroup-bk", "#ddGroup-sec", "#ddGroup-clean"]
    .forEach(s => { const el = px.q(s); if (el) el.classList.remove("open"); });
  px.clone.querySelectorAll(".dd-group-body").forEach(el => el.classList.remove("open"));
  px.clone.querySelectorAll(".dd-group-head").forEach(el => { el.classList.remove("is-open"); el.setAttribute("aria-expanded", "false"); });
  px.clone.querySelectorAll(".dd-active-item").forEach(el => el.classList.remove("dd-active-item"));
  ["#ddItemAudit", "#ddItemMerge", "#ddItemStaff", "#ddItemMonthCfg"].forEach(s => { const el = px.q(s); if (el) el.classList.remove("dd-active-item"); });
  ["#folderStatusBar", "#hniToast"].forEach(s => { const el = px.q(s); if (el) el.classList.remove("is-pending", "show"); });
  const cTip = px.q("#calcPreviewTip"); if (cTip) cTip.classList.remove("is-err");
  ["#reportDropZone", "#jsonDropZone", "#hd098DropZone", "#cloudProfileDropZone", "#cloudGateCard"].forEach(s => {
    const el = px.q(s);
    if (el) el.classList.remove("is-dragover", "has-file");
  });
  ["#mgrReceiptFab", "#staffConfirmFab", "#staffEndSessionBtn", "#askPrintSlipModal", "#actAsStaffModal", "#actAsStaffBanner",
   "#cardPickModal", "#dlgBlockedBar", "#dynamic-print-page-style", "#lateSubmitChip", "#mgrSessionChip", "#monthBackupModal",
   "#monthStaffReviewModal", ".staff-confirm-fab", ".staff-end-session-btn", ".hni-dlg-bd", ".v751-modal", ".v67-dyn-modal",
   "[data-hni-pwa]", 'script[src*="firebasejs"]', 'script[data-dynamic-sdk="1"]']
    .forEach(sel => px.clone.querySelectorAll(sel).forEach(el => el.remove()));

  [
    "#tabsBar", "#calGridContainer", "#handoverPrintSheet", "#staffSlipPrintSheet", "#hoStaffShiftGrid",
    "#summaryPopupContent", "#staffPopupContent", "#monthSettingsContent", "#app", "#monthSearchStaffSel",
    "#monthSearchResultsBox", "#monthSearchSummaryBar", "#depositorListBox", "#dayLogBody", "#dayLogList",
    "#monthBackupBannerText", "#folderStatusActions", "#ckDvDetailTbody", "#ckDvExcludedBox",
    "#cardDetailTbody", "#extraStaffTbody", "#bccsCcqTbody", "#selMonth", "#dayLogContent", "#managerReconcileTbody",
    "#clearDataPreviewBox", "#regionRolesList", "#clearStaffSel", "#clearStaffDaySel", "#clearWholeDaySel",
    "#calSelMonth", "#extraStaffDesc", "#managerReconcileDesc", "#cloudActionPwDesc", "#resetMonthPwDesc",
    "#bccsCcqModalDesc", "#hd098Preview", "#cloudStatusText", "#cloudStatusActions", "#cloudPwProtectNote",
    "#hoShiftSummaryCount", "#hoEmptyShiftWarn", "#cardDetailFooterInfo", "#ckDvDetailFooterInfo", "#toRoiFrameHost",
    "#calcPreviewTip", "#cloudLiveSessionsInline", "#gwHealthStatus", "#gwNotifyStatusMsg",
    "#rrCreateErr", "#rrResetTargetInfo", "#rrResetPwErr"
  ].forEach(s => { const el = px.q(s); if (el) setHtml(el, ""); });

  const rrSlotSel = px.q("#rrNewStaffSlot");
  if (rrSlotSel) {
    setHtml(rrSlotSel, '<option value="*">🌐 Máy chung (mọi cột)</option>'
      + Array.from({ length: 9 }, (_, i) => `<option value="${i}">📌 Cá nhân — STT ${i + 1}</option>`).join(""));
  }

  [
    "#gateCloudErr", "#cloudVersionBannerText", "#modalLog", "#jsonModalLog", "#staffErpModalDesc", "#staffErpModalErr",
    "#hd098Log", "#hd098Period", "#managerReconcileKpi", "#managerReconcileFileCheck", "#cloudMyUidText",
    "#cloudModalMsg", "#hniToast", "#resetMonthPwHint", "#resetMonthPwErr", "#cloudActionPwHint", "#cloudActionPwErr",
    "#pwModalMsg", "#staffPwModalMsg", "#staffUnlockHint", "#staffUnlockErr", "#unlockHint", "#unlockErr",
    "#modalDesc", "#managerReconcileSelHint", "#cardDetailSub", "#ckDvDetailSub", "#lblDdStaffSub",
    "#pwModalDesc", "#staffPwModalDesc", "#lblMgrSessionSub", "#folderStatusText"
  ].forEach(s => { const el = px.q(s); if (el) el.textContent = ""; });
  ["#lblDdOnlineCnt", "#lblCloudBtnOnlineCnt"].forEach(s => { const el = px.q(s); if (el) el.textContent = "0"; });

  [
    "#gateCloudEmail", "#depEditId", "#depInpName", "#depInpIdNo", "#depInpDate", "#depInpPhone", "#monthSearchInput",
    "#cloudLoginEmail", "#cloudConfigInput", "#cloudDbUrlOverride", "#rrNewUser", "#rrNewPw", "#rrNewName",
    "#inpGatewayUrl", "#inpTgBotToken", "#inpTgChatId", "#inpTgLookupIds", "#inpZaloBotToken", "#inpZaloChatId", "#inpZaloWebhookUrl",
    "#inpZaloWebhookSecret", "#rrResetTargetUid", "#rrResetNewPw",
    "#rrUidInput", "#rrNameInput", "#cloudManagerEmailsInput", "#reportPasteArea", "#pwHintInput", "#staffPwHintInput",
    "#cardDetailSearch", "#ckDvDetailSearch", "#ssManagerCustom", "#ssNoteInp", "#hoManagerCustom", "#hoNoteInput",
    "#hoEndReceiverInput", "#calInpYear", "#inpYear", "#unlockPwInput", "#gateCloudPassword", "#cloudLoginPassword",
    "#staffUnlockInput", "#cloudActionPwInput", "#staffErpCodeInput", "#pwOldInput", "#pwNewInput", "#pwConfirmInput",
    "#staffPwOldInput", "#staffPwNewInput", "#staffPwConfirmInput", "#resetMonthPwInput"
  ].forEach(s => px.setVal(s, ""));
  ["#inpNotifyEodHour", "#inpNotifyEodMinute"].forEach((s, i) => px.setVal(s, i === 0 ? "22" : "30"));
  ["#inpRemindHour", "#inpRemindMinute"].forEach((s, i) => px.setVal(s, i === 0 ? "21" : "30"));
  const selZalo = px.q("#selZaloMode"); if (selZalo) selZalo.value = "oa";
  ["#chkNotifyEnabled", "#chkAutoCronEod", "#chkTgLookupPrivateOnly"].forEach(s => { const el = px.q(s); if (el) el.checked = false; });
  ["#chkNotifyOnStaffClose", "#chkNotifyOnDayLock", "#chkRemindPending", "#rrNewMustChangePw", "#rrResetMustChange"].forEach(s => { const el = px.q(s); if (el) el.checked = true; });

  [
    "#monthBackupBanner", "#monthBackupPruneBtn", "#folderStatusBar", "#calcPreviewTip", "#previewStaffBanner", "#cloudVersionBanner",
    "#ddItemInstallApp", "#btnDdCloudChangePw", "#cloudConnectedActionsBox", "#cloudLiveSessionsInline", "#cloudStatusBar", "#btnDepCancelEdit",
    "#uploadStaffFileOnlyNote", "#extraStaffLockNote", "#managerReconcileFileCheck", "#pwOldGroup", "#btnRemovePw",
    "#staffPwOldGroup", "#btnRemoveStaffPw", "#btnStaffIdentityAlt", "#hd098Preview", "#ssManagerCustom",
    "#hoManagerCustom", "#hoEmptyShiftWarn", "#btnHdrBack", "#gateFormBox", "#cloudTabSetup", "#cloudTabGuide",
    "#cloudSetupLockShield", "#cloudSetupUnlockedBar", "#clearTabDayPanel", "#cloudLegacyEmailBox", "#btnCloudTabGuide",
    "#btnMonthSearchClear", "#rrNewStaffSlotWrap"
  ].forEach(s => px.setDisp(s, "none"));

  [
    "#cloudProfileDropZone", "#cloudLoginFormBox", "#clearStaffDayWrap", "#reportPasteWrap",
    "#cloudActionSessionWrap", "#gateCheckingBox", "#cloudSetupFieldsWrap", "#cloudTabConn", "#pwDailyNote"
  ].forEach(s => px.setDisp(s, "block"));

  ["#clearTabStaffPanel", "#btnManualImportReport", "#btnStaffIdentityCancel", "#btnApplyBccsCcq", "#btnCloudTabConn", "#btnCloudTabSetup"]
    .forEach(s => px.setDisp(s, ""));
  px.setDisp("#btnLockNow", (px.snap && px.snap.auth && px.snap.auth.hash) ? "inline-block" : "none");
}

// File HTML xuất mang đi: trả các nhãn, ô nhập, lựa chọn, ô tích về giá trị mặc định; xóa mật khẩu đã gõ.
export function resetPortableCloneTextsAndInputs(px) {
  const txtMap = {
    "#lockIcon": "🔒", "#unlockBtn": "Mở khóa", "#btnFeatureMenu": "🛠️ Tính năng ▾",
    "#cloudRoleSummaryHint": "ℹ️ Đăng nhập để xem quyền của tài khoản.", "#btnCloudSync": "☁️ Cloud",
    "#idbStorageBadge": "💾 Bộ nhớ cục bộ: IndexedDB",
    "#lblConflictCount": "0", "#msCntAll": "0", "#msCntCard": "0", "#msCntCkDv": "0", "#msCntVal": "0", "#msCntNote": "0",
    "#btnConfirmClearData": "🗑️ Xác nhận xóa", "#depFormHeading": "➕ Thêm người nộp tiền mới:",
    "#btnDepSave": "💾 Lưu người nộp & Chọn dùng ngay", "#modalTitle": "Nạp dữ liệu báo cáo",
    "#reportDropIcon": "📂",
    "#reportDropTitle": "Kéo thả file Excel (.xlsx, .xls, .csv) vào đây",
    "#reportDropSub": "Hoặc bấm trực tiếp vào khung này để chọn file từ máy tính",
    "#btnConfirmExtraStaff": "✓ Xác nhận gán & thay tên trong ngày này",
    "#managerReconcileTitle": "⚖️ Đối soát số liệu báo cáo quản lý vs. nhân viên",
    "#btnApplyManagerReconcile": "✓ Áp dụng các cột đã chọn",
    "#cloudActionPwTitle": "🔒 Xác nhận mật khẩu Nhân sự", "#pwModalTitle": "Quản lý mật khẩu mở file",
    "#lblPwManageTitle": "Đổi mật khẩu mở file", "#pwNewLabel": "Mật khẩu mới (tối thiểu 6 ký tự):",
    "#staffPwModalTitle": "Quản lý mật khẩu Nhân sự", "#lockTitle": "Welcome",
    "#lockSub": "Nhập mật khẩu để mở bảng chốt tiền Siêu thị HNI23.", "#staffErpModalTitle": "👤 Xác nhận Mã nhân viên",
    "#btnStaffIdentitySubmit": "✓ Xác nhận mã nhân viên", "#cardDetailTitle": "Chi tiết các khoản thanh toán",
    "#ckDvDetailTitle": "🏦 Chi tiết Báo cáo Chuyển khoản dịch vụ (Ghi có)",
    "#bccsCcqModalTitle": '📡 Phát hiện "Chuyển chủ quyền không cấp SIM" (BCCS2 → DV 098)',
    "#dayLogTitle": "🕒 Nhật ký thao tác trong ngày", "#hd098ModalTitle": "📄 Hóa đơn 098",
    "#hd098DropTitle": "Kéo thả file báo cáo BCCS2 (.xlsx) vào đây",
    "#staffSlipModalTitle": "🖨️ Phiếu chốt tiền & bàn giao ca cá nhân",
    "#monthSearchTitle": "🔍 Tìm kiếm giao dịch toàn tháng (31 ngày)",
    "#staffPopupTitle": "👥 Nhân sự", "#summaryPopupTitle": "📊 TỔNG THÁNG", "#monthSettingsTitle": "⚙️ Cài đặt đầu tháng",
    "#lblMgrSessionTitle": "👑 Toàn quyền Quản lý (Đang mở)",
    "#btnHoModeCa1": "☀️ Ca 1 (15:00)", "#btnHoModeCa2": "🌙 Ca 2 (22:00)", "#btnHoModeAll": "📋 Cuối ngày (Cả 2 ca)",
    "#lblHoTimeInput": "Giờ bàn giao:",
    "#btnExportHandoverExcel": "📥 Xuất file Excel Biên bản (.xls)",
    "#btnPrintHandoverSheet": "🖨️ In Biên Bản Bàn Giao Ca",
    "#lblDdInstallSub": "Mở như ứng dụng riêng, có biểu tượng trên màn hình • dùng chung dữ liệu Cloud với web",
    "#btnCloudSignIn": "🔑 Đăng nhập & Bật đồng bộ Real-time",
    "#cloudProfileDzTitle": "⚡ Kéo thả hoặc bấm chọn File Cấu Hình Cloud (.json / .txt)",
    "#cloudProfileDzSub": "Tự động nhận diện mã Firebase + Email + Mật khẩu & đăng nhập đồng bộ ngay trong 1 chạm",
    "#gateCloudSub": "Kho dữ liệu [HNI23] được bảo vệ bởi Firebase Cloud. Nhập Tên đăng nhập (hoặc Email) & Mật khẩu được cấp để mở bảng chốt tiền.",
    "#gateLockIcon": "🔐", "#gateCloudBtn": "🔑 Đăng nhập hệ thống",
    "#cloudModalStatusCard": "⚪ Chưa đăng nhập Firebase Cloud.",
    "#monthBackupBannerBtn": "⬇ Tải sao lưu"
  };
  Object.keys(txtMap).forEach(s => { const el = px.q(s); if (el) el.textContent = txtMap[s]; });

  const htmlMap = {
    "#uploadStaffFileOnlyNote": "🛡️ <strong>Nhân viên quầy:</strong> chỉ nạp file báo cáo Excel, không sửa tay nội dung file.",
    "#lblReplaceNameDayOnly": "Đổi tên cột NV <strong>chỉ riêng ngày này</strong>",
    "#cloudSetupSummary": "<b>Trạng thái</b><span>⚪ Chưa đăng nhập</span>",
    "#pwDailyNote": "Mật khẩu = ngày + tháng hôm nay theo giờ Việt Nam. VD ngày 30/11 là <b>3011</b>, ngày 01/12 là <b>0112</b>. Tự đổi lúc 0h mỗi ngày."
  };
  Object.keys(htmlMap).forEach(s => { const el = px.q(s); if (el) setHtml(el, htmlMap[s]); });

  const valMap = {
    "#depInpPlace": "Cục trưởng Cục cảnh sát QLHC về TTXH", "#depInpIssuedBy": "Bộ Công An",
    "#depInpAddr": DEFAULT_HNI23_FULL_ADDR, "#hoTimeInput": "15:00", "#hoEndNoteInput": "Cuối ca bàn giao",
    "#monthSearchFromDay": "1", "#monthSearchToDay": "31", "#cloudStoreIdInput": "HNI23"
  };
  Object.keys(valMap).forEach(s => px.setVal(s, valMap[s]));

  const selMap = {
    "#clearStaffScopeSel": "day", "#pwIdleSelect": "0", "#ssShiftSel": "", "#ssManagerSel": "",
    "#hoManagerSelect": "Lê Ngọc Toán", "#rrNewRole": "staff", "#rrNewStaffSlot": "*", "#rrRoleSelect": "manager"
  };
  Object.keys(selMap).forEach(s => px.setSel(s, selMap[s]));

  const chkMap = {
    "#gateSharedMachineChk": false, "#cloudSharedMachineChk": false, "#chkSaveExtraToConfig": false,
    "#chkRememberManagerSession": false, "#chkMonthSearchExactAmt": false, "#chkAutoImportOnFile": true,
    "#chkReplaceNameDayOnly": true, "#pwDailyChk": true, "#chkIncludeEndShift": true, "#chkAutoFillManager": true
  };
  Object.keys(chkMap).forEach(s => px.setChk(s, chkMap[s]));

  const disMap = {
    "#chkAutoImportOnFile": false, "#chkSaveExtraToConfig": false, "#btnConfirmClearData": false,
    "#btnReuploadCkDv": false, "#btnApplyBccsCcq": false, "#gateCloudBtn": false, "#btnHd098Download": true,
    "#btnApplyManagerReconcile": false, "#btnCloudSignIn": false
  };
  Object.keys(disMap).forEach(s => px.setDis(s, disMap[s]));

  ["gateCloudPassword", "unlockPwInput", "cloudLoginPassword", "staffUnlockInput", "cloudActionPwInput", "staffErpCodeInput", "pwOldInput", "pwNewInput", "pwConfirmInput", "staffPwOldInput", "staffPwNewInput", "staffPwConfirmInput", "resetMonthPwInput"]
    .forEach(id => { const el = px.q(`#${id}`); if (el) el.setAttribute("type", "password"); });
  px.clone.querySelectorAll('input[type="password"]').forEach(el => { el.value = ""; el.setAttribute("value", ""); });
  px.clone.querySelectorAll('img[data-vs-logo="1"]').forEach(el => el.setAttribute("src", ""));
  px.clone.querySelectorAll(".pw-eye-btn").forEach(el => { el.textContent = "👁"; });
}

export function printSlips() {
  if (blockIfStaffCloudAccount("In 2 Giấy nộp tiền ngân hàng MB")) return;
  flushActiveInputBeforeAction();
  closeFeatureMenu();
  closeDayActionMenus();
  document.body.classList.remove("printing-handover", "printing-staff-slip");
  const spb = document.getElementById("staffPopupBackdrop");
  if (spb && spb.classList.contains("open")) closeStaffSettingsPopup();
  const sumb = document.getElementById("summaryPopupBackdrop");
  if (sumb && sumb.classList.contains("open")) closeSummaryPopup();
  const mcm = document.getElementById("monthSettingsModal");
  if (mcm && mcm.classList.contains("open")) closeMonthSettingsModal();
  const hom = document.getElementById("handoverModal");
  if (hom && hom.classList.contains("open")) closeHandoverModal();
  const ssm = document.getElementById("staffSlipModal");
  if (ssm && ssm.classList.contains("open")) closeStaffSlipModal();
  const ccqm = document.getElementById("bccsCcqModal");
  if (ccqm && ccqm.classList.contains("open")) closeBccsCcqModal();
  let styleEl = document.getElementById("dynamic-print-page-style");
  if (!styleEl) {
    styleEl = document.createElement("style");
    styleEl.id = "dynamic-print-page-style";
    document.head.appendChild(styleEl);
  }
  styleEl.textContent = "@media print { @page { size: 210mm 148mm; margin: 0; } }";
  const stamp = formatSlipPrintStamp(new Date());
  document.querySelectorAll("#print-zone .mbx-stamp").forEach(el => { el.textContent = stamp; });
  hniRequestPrint();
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
