// V22.1: tách từ boot.js để các module không còn vòng phụ thuộc (bỏ cổng core/ports.js).
// Gồm: runLoadTimeSetup, init
import { isCloudOfflineUidVerified, renderAuthorizedAppView, shouldRequireCloudLoginGate, showCloudLoginGate } from "../cloud-sync/05-login-gate-signout.js";
import { attachCloudRealtimeListeners } from "../cloud-sync/09-realtime-listeners.js";
import { initCloudSyncOnBoot } from "../cloud-sync/14-push-manager-day-boot-p2.js";
import { installDialogA11y } from "./dialog-a11y.js";
import { hydrateDbFromIndexedDB, installClientErrorListeners, loadDB } from "../core/01-core-dialogs-state-p2.js";
import { applyViettelLogos, sanitizeAndValidateDb } from "../core/01-core-dialogs-state.js";
import { ensureMonth } from "../core/02-month-day-calc.js";
import { installSecCollapseClickListener } from "../core/03-depositors-mb-slip-p2.js";
import { getCloudStoreId, getSavedCloudConfig } from "../core/cloud-config.js";
import { lsRemove, swallow } from "../core/diag.js";
import { appendHtml, setHtml } from "../core/safe-html.js";
import { installUiActions } from "../core/ui-actions.js";
import { installMenuKeyboardPrintListeners } from "../print-export-storage/03-install-menu-keyboard-print-listeners.js";
import { getAuthConfig } from "../print-export-storage/05-file-password.js";
import { installIdleTimerListeners, lockAppNow } from "../print-export-storage/05-lock-app-now.js";
import { loadEmbeddedSnapshotIfNewer } from "../print-export-storage/07-build-full-snapshot.js";
import { installLeaveAndStorageListeners, restoreRememberedHandles } from "../print-export-storage/07-folder-sync-portable-p2.js";
import { flushActiveInputBeforeAction } from "../print-export-storage/07-folder-sync-portable.js";
import { installAfterPrintListener } from "../print-export-storage/08-auto-update.js";
import { initLocalServerMode, startAutoUpdateWatcher } from "../print-export-storage/08-connect-sync-folder.js";
import { SEC_COLLAPSE_KEY } from "../pure/app-keys.js";
import { normalizeAppYear } from "../pure/data-sanitize.js";
import { setErpHashStoreIdProvider } from "../pure/erp-hash.js";
import { initHniInstallApp, installOfflineListener, installOnlineListener, installSingleWriterTabGuard, registerWebServiceWorkerIfAny } from "../pwa-boot/08-pwa-boot.js";
import { installFocusAndEnterKeyHandlers, installNumberKeyHandlers, installSmartZeroInputHandlers } from "../pwa-boot/09-input-key-handlers.js";
import { installJsonCloudGateDropHandlers, installReportFileDropHandlers } from "../pwa-boot/10-file-drop-handlers.js";
import { renderApp } from "../render-views/02-render-app.js";
import { clampCurrentTabToMonth, installRenderViewListeners, renderTabs } from "../render-views/02-render-views.js";
import { cloudBootBranchesChecked, cloudReadDenied, cloudUser } from "../state/cloud-sync.js";
import { currentMonth, currentYear, db, setCurrentMonth, setCurrentYear, setDb } from "../state/core.js";
import { cloudAccountLocked, cloudRoleFetchFailed, cloudServerRole, cloudServerRoleChecked } from "../state/undo-auth-admin.js";
import { installMonthSearchPrefOnLoad } from "../undo-auth-admin/02-display-login-name.js";
import { installRoleRetryAndStoreSwitchListeners } from "../undo-auth-admin/02-retry-cloud-role-fetch-if-needed.js";
import { installDevicePresenceVisibilityListener } from "../undo-auth-admin/03-device-presence.js";
import { startDailyCloudBackupTimer } from "../undo-auth-admin/04-maybe-run-daily-cloud-backup.js";
import { ensureStaffIdentityVerifiedOnView } from "../undo-auth-admin/06-get-staff-edit-block-reason.js";
import { installStaffSessionGuards } from "../undo-auth-admin/06-submit-staff-erp-unlock.js";

// ==================== KHỞI ĐỘNG APP ====================
// Trước V18.0 phần này là code cũ chạy chung phạm vi toàn cục (01-core-dialogs-state.js + 08-pwa-boot.js).
// main.js gọi runLoadTimeSetup() rồi init() ngay khi script nạp, đúng thứ tự cũ.

// Các việc chạy lúc nạp trang, theo đúng thứ tự cũ: lõi (01) → hiển thị (02) → đăng nhập/quản trị (03) →
// in/xuất/lưu trữ (06) → khởi động (08).
export function runLoadTimeSetup() {
  installUiActions();
  applyViettelLogos();
  installClientErrorListeners();

  // Băm mã ERP (modules/pure/erp-hash.js) cần mã cửa hàng đang cấu hình: cài hàm đọc cấu hình cloud vào module.
  setErpHashStoreIdProvider(() => (
    typeof getCloudStoreId === "function" && typeof getSavedCloudConfig === "function"
      ? getCloudStoreId(getSavedCloudConfig())
      : "HNI23"
  ));
  setDb(loadDB());

  try { lsRemove(SEC_COLLAPSE_KEY); } catch (e) { swallow(e, "boot:49"); }
  installSecCollapseClickListener();
  installRenderViewListeners();
  installMonthSearchPrefOnLoad();
  installDevicePresenceVisibilityListener();
  startDailyCloudBackupTimer();
  installRoleRetryAndStoreSwitchListeners();
  installStaffSessionGuards();
  installMenuKeyboardPrintListeners();
  installIdleTimerListeners();
  installLeaveAndStorageListeners();
  installAfterPrintListener();
  installOnlineListener();
  installOfflineListener();
  installSingleWriterTabGuard();
  installDialogA11y();
}

// Khởi động app: nạp dữ liệu IndexedDB, kiểm tra đăng nhập Cloud, vẽ giao diện.
export async function init() {
  try {
    if (typeof hydrateDbFromIndexedDB === "function") await hydrateDbFromIndexedDB();
  } catch (e) { console.warn("hydrateDbFromIndexedDB:", e); }
  try {
    if (db && typeof db === "object" && Object.keys(db).length > 0) {
      setDb(sanitizeAndValidateDb(db));
    }
  } catch { setDb({}); }
  loadEmbeddedSnapshotIfNewer();
  registerWebServiceWorkerIfAny();
  initHniInstallApp(); // mục "Cài app lên máy này"
  if (shouldRequireCloudLoginGate()) {
    showCloudLoginGate(true, "");
  }
  try { await initLocalServerMode(); } catch (e) { console.warn("initLocalServerMode:", e); }
  try { await restoreRememberedHandles(); } catch (e) { console.warn("restoreRememberedHandles:", e); }
  try { await initCloudSyncOnBoot(); } catch (e) { console.warn("initCloudSyncOnBoot:", e); }
  startAutoUpdateWatcher(); // có bản mới → tự cập nhật, không hỏi
  const selM = document.getElementById("selMonth");
  for (let i = 1; i <= 12; i++) {
    appendHtml(selM, `<option value="${i}" ${i===currentMonth?"selected":""}>${i}</option>`);
  }
  document.getElementById("inpYear").value = currentYear;
  selM.addEventListener("change", () => {
    flushActiveInputBeforeAction();
    setCurrentMonth(Number(selM.value));
    ensureMonth();
    clampCurrentTabToMonth();
    if (cloudUser) attachCloudRealtimeListeners();
    renderTabs();
    renderApp();
  ensureStaffIdentityVerifiedOnView();
  });
  document.getElementById("inpYear").addEventListener("change", (e) => {
    flushActiveInputBeforeAction();
    setCurrentYear(normalizeAppYear(e.target.value, currentYear));
    e.target.value = String(currentYear);
    ensureMonth();
    clampCurrentTabToMonth();
    if (cloudUser) attachCloudRealtimeListeners();
    renderTabs();
    renderApp();
  ensureStaffIdentityVerifiedOnView();
  });

  // 1. SMART ZERO INPUT:
  //    - Phân biệt click vào mũi tên tăng/giảm (spinner ở mép phải ~18px) với click vào vùng nhập số.
  //    - Click hoặc Enter/Tab vào ô đang là 0 -> TỰ ĐỘNG XÓA RỖNG để gõ số mới ngay (không dính 05 hay 50).
  //    - Click vào ô khác 0 -> TỰ ĐỘNG BÔI ĐEN toàn bộ để gõ đè nhanh.
  //    - Rời ô mà không gõ gì -> tự trả lại 0.
  installSmartZeroInputHandlers();

  // Xử lý phím trong ô số & ô tính nhanh (cho phép + - * / k ở ô tiền; Esc hủy phép tính; Enter tính ngay cả ngoài bảng)
  installNumberKeyHandlers();

  // 3. GIỮ FOCUS KHI CLICK SANG Ô KHÁC & CHỐNG BẤM TRƯỢT NÚT KHI ĐANG SỬA Ô SỐ
  const appEl = document.getElementById("app");
  // bấm vào bất cứ chỗ nào không phải ô nhập có data-fid (vùng trống, tiêu đề mục, ô năm, modal…) -> quên "ô sẽ focus".
  // Trước đây giá trị cũ còn sót lại: gõ số ở ô A rồi bấm ra ngoài, app lưu ô A xong lại kéo con trỏ về ô A ("nảy"),
  // gõ tiếp là đè mất số cũ.
  installFocusAndEnterKeyHandlers(appEl);

  // 5. HỆ THỐNG KÉO THẢ FILE TOÀN DIỆN:
  //    - Chặn trình duyệt tự mở/tải lại file khi người dùng kéo thả vào cửa sổ web.
  //    - Hỗ trợ kéo thả trong Modal Upload (ERP, Thanh toán, BCCS2, CK DV),
  //      trực tiếp lên 4 nút Upload trên thanh công cụ ngày,
  //      trong Modal Khôi phục JSON, và trực tiếp lên nút Sao lưu & khôi phục.

  installReportFileDropHandlers(appEl);

  // 5c. Kéo thả trong Modal Khôi phục JSON (#importJsonModal)
  installJsonCloudGateDropHandlers();

  const cloudOfflineVerifiedOk = !!(cloudRoleFetchFailed && typeof isCloudOfflineUidVerified === "function" && isCloudOfflineUidVerified());
  if (shouldRequireCloudLoginGate() && (!cloudUser || cloudAccountLocked || cloudReadDenied || !cloudServerRoleChecked || (!cloudServerRole && !cloudBootBranchesChecked && !cloudOfflineVerifiedOk))) {
    // Đang trên link Web công khai và chưa đăng nhập Firebase -> GIỮ KHÓA TUYỆT ĐỐI, KHÔNG render dữ liệu hay giao diện bên trong!
    const appEl0 = document.getElementById("app");
    if (appEl0) setHtml(appEl0, "");
    const tabsEl0 = document.getElementById("tabsBar");
    if (tabsEl0) setHtml(tabsEl0, "");
    showCloudLoginGate(false, undefined);
    return;
  }

  if (document.body.classList.contains("cloud-gate-locked")) {
    document.body.classList.remove("cloud-gate-locked");
  }
  renderAuthorizedAppView();
  const authCfg = getAuthConfig();
  if (authCfg && authCfg.hash) {
    lockAppNow();
  }
}
