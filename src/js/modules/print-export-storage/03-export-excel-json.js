import { getMonthKey, saveDB } from "../core/01-core-dialogs-state.js";
import { closeDepositorManagerModal } from "../core/03-depositors-mb-slip.js";
import { callChunkFn, closeChunkModal } from "../core/chunk-loader.js";
import { closeDayLogModal } from "../undo-auth-admin/07-act-as-staff.js";
import { closeStaffErpUnlockModal, isStaffCloudAccount } from "../undo-auth-admin/06-staff-code-unlock.js";
import { isActiveInputDirtyForNativeUndo, performAppRedo, performAppUndo } from "../undo-auth-admin/01-undo-redo.js";
import { closeCalendarNavModal, jumpToToday, switchTab } from "../render-views/02-render-views.js";
import { closeMonthSettingsModal, closeStaffSettingsPopup, closeSummaryPopup, snoozeMonthStaffReview } from "../render-views/07-summary-settings-views.js";
import { flushActiveInputBeforeAction } from "./07-folder-sync-portable.js";
import { canStoreHd098 } from "../reports-import/00-reports-core-helpers.js";
import { hasCalcOperator, isCalcInputDirty } from "../data-mutations/05-money-calc-input.js";
import { closeClearDataModal } from "../data-mutations/07-clear-data.js";
import { closeCloudActionPwModal, closeCloudSyncModal } from "../cloud-sync/15-cloud-modal-ui.js";
import { closePwModal } from "./05-file-password.js";
import { closeStaffPwModal, closeStaffUnlockModal } from "./06-staff-password.js";
import { cloudUser, fbDb } from "../state/cloud-sync.js";
import { currentMonth, currentTab, currentYear, db, setCurrentMonth, setCurrentYear } from "../state/core.js";
import { hniToastTimer, setHniToastTimer } from "../state/print-export-storage.js";
import { managerPreviewStaffMode } from "../state/undo-auth-admin.js";
import { pushDirtyChangesToCloud } from "../cloud-sync/11-push-dirty.js";
import { toroiApi } from "../core/toroi-bridge.js";

// ==================== EXPORT EXCEL (UTF-8 BOM) & JSON ====================
export function escXml(s) {
  return String(s ?? "").replace(/[\x00-\x08\x0B\x0C\x0E-\x1F]/g, "").replace(/&/g,"&amp;").replace(/</g,"&lt;").replace(/>/g,"&gt;").replace(/"/g,"&quot;").replace(/'/g,"&#39;");
}
export function xmlCell(v, type="String", style="") {
  const safeVal = type === "Number" ? (Number.isFinite(Number(v)) ? Number(v) : 0) : v;
  const encoded = type === "String" ? escXml(safeVal).replace(/\r?\n/g, "&#10;") : escXml(safeVal);
  return `<Cell${style?` ss:StyleID="${style}"`:""}><Data ss:Type="${type}">${encoded}</Data></Cell>`;
}

export function positionDropdownSmart(wrapId, menuId) {
  const wrap = document.getElementById(wrapId);
  const menu = document.getElementById(menuId);
  if (!wrap || !menu) return;
  menu.style.left = "0";
  menu.style.right = "auto";
  requestAnimationFrame(() => {
    const rect = menu.getBoundingClientRect();
    if (rect.right > window.innerWidth - 10) {
      menu.style.left = "auto";
      menu.style.right = "0";
    }
  });
}

export function closeDayActionMenus() {
  document.querySelectorAll(".day-action-menu.open").forEach(el => el.classList.remove("open"));
}
export function toggleDayActionMenu(menuId, e) {
  if (e) e.stopPropagation();
  closeFeatureMenu();
  const target = document.getElementById(menuId);
  if (!target) return;
  const willOpen = !target.classList.contains("open");
  closeDayActionMenus();
  if (willOpen) target.classList.add("open");
}

export function toggleFeatureMenu(e) {
  if (e) e.stopPropagation();
  closeDayActionMenus();
  const menu = document.getElementById("featureDropdownMenu");
  if (!menu) return;
  const willOpen = !menu.classList.contains("open");
  menu.classList.toggle("open", willOpen);
  if (willOpen) positionDropdownSmart("featureDropdownWrap", "featureDropdownMenu");
}

export function closeFeatureMenu() {
  const menu = document.getElementById("featureDropdownMenu");
  if (menu) menu.classList.remove("open");
}

// Menu Tính năng gọn 7 mục — 4 nhóm bấm để mở danh sách con (chỉ mở 1 nhóm một lúc)
export function toggleFeatureGroup(key, e) {
  if (e) e.stopPropagation();
  document.querySelectorAll("#featureDropdownMenu .dd-group-head").forEach(h => {
    const k = h.getAttribute("data-dd-group");
    const body = document.getElementById("ddGroup-" + k);
    const open = (k === key) ? !(body && body.classList.contains("open")) : false;
    if (body) body.classList.toggle("open", open);
    h.classList.toggle("is-open", open);
    h.setAttribute("aria-expanded", open ? "true" : "false");
  });
}


export function showQuickToast(msg) {
  const el = document.getElementById("hniToast");
  if (!el) return;
  el.textContent = msg;
  el.classList.add("show");
  // V18.2: chạm để tắt (điện thoại); câu dài hiện lâu hơn để kịp đọc (2,6 → tối đa 6 giây).
  if (!el.__hniTapClose) { el.__hniTapClose = true; el.addEventListener("click", () => el.classList.remove("show")); }
  if (hniToastTimer) clearTimeout(hniToastTimer);
  const ms = Math.min(6000, Math.max(2600, String(msg || "").length * 45));
  setHniToastTimer(setTimeout(() => {
    el.classList.remove("show");
  }, ms));
}



export function autoSwitchToRestoredMonthIfNeeded() {
  const keys = Object.keys(db || {}).filter(k => /^\d{4}-\d{2}$/.test(k)).sort();
  if (!keys.length) return;
  const curMk = getMonthKey();
  if (!db[curMk]) {
    const latestMk = keys[keys.length - 1];
    const parts = latestMk.split("-");
    setCurrentYear(Number(parts[0]) || currentYear);
    setCurrentMonth(Number(parts[1]) || currentMonth);
    const selM = document.getElementById("selMonth");
    const inpY = document.getElementById("inpYear");
    if (selM) selM.value = String(currentMonth);
    if (inpY) inpY.value = currentYear;
  }
}

// Gắn bộ nghe click/phím/beforeprint (trước V17.3 chạy ngay khi nạp file; nay gọi từ modules/boot/boot.js, đúng thứ tự cũ).
export function installMenuKeyboardPrintListeners() {
  document.addEventListener("click", function(e) {
    const fWrap = document.getElementById("featureDropdownWrap");
    if (fWrap && !fWrap.contains(/** @type {Node} */ (e.target))) {
      closeFeatureMenu();
    }
    if (!e.target.closest(".day-action-dd-wrap")) {
      closeDayActionMenus();
    }
  });
  // Bộ điều phối phím tắt hợp nhất duy nhất (Ctrl+S, Ctrl+K, Ctrl+Z/Y, Alt+←/→/T, Esc)
  document.addEventListener("keydown", function(e) {
    const lockedOverlay = document.body.classList.contains("app-locked") || document.body.classList.contains("cloud-gate-locked");

    if (e.key === "Escape") {
      const active = document.activeElement;
      if (active && active.tagName === "INPUT" && active.dataset && (active.dataset.calc === "1" || active.dataset.qty === "1")) {
        if ((active.dataset.calc === "1" && hasCalcOperator(active.value)) || isCalcInputDirty(active)) return;
      }
      closeFeatureMenu();
      closeDayActionMenus();
      /** @type {Array<[string, () => void]>} */
      const modalClosers = [
        ["staffErpUnlockModal", closeStaffErpUnlockModal],
        ["cloudActionPwModal", closeCloudActionPwModal],
        ["managerReconcileModal", () => closeChunkModal("reports", "closeManagerReconcileModal", "managerReconcileModal")],
        ["clearDataModal", closeClearDataModal],
        ["staffUnlockModal", closeStaffUnlockModal],
        ["staffPwModal", closeStaffPwModal],
        ["pwModal", closePwModal],
        ["resetMonthPwModal", () => closeChunkModal("export", "closeResetMonthPwModal", "resetMonthPwModal")],
        ["mgrTodoModal", () => { const el = document.getElementById("mgrTodoModal"); if (el) el.classList.remove("open"); }],
        ["mgrReceiptModal", () => { const el = document.getElementById("mgrReceiptModal"); if (el) el.classList.remove("open"); }],
        ["importBatchSummaryModal", () => { const el = document.getElementById("importBatchSummaryModal"); if (el) el.classList.remove("open"); }],
        ["monthBackupModal", () => closeChunkModal("export", "closeMonthBackupModal", "monthBackupModal")],
        ["actAsStaffModal", () => { const el = document.getElementById("actAsStaffModal"); if (el) el.classList.remove("open"); }],
        ["bccsCcqModal", () => closeChunkModal("reports", "closeBccsCcqModal", "bccsCcqModal")],
        ["extraStaffModal", () => closeChunkModal("reports", "closeExtraStaffModal", "extraStaffModal")],
        ["cardDetailModal", () => closeChunkModal("reports", "closeCardDetailModal", "cardDetailModal")],
        ["ckDvDetailModal", () => closeChunkModal("reports", "closeCkDvDetailModal", "ckDvDetailModal")],
        ["uploadModal", () => closeChunkModal("reports", "closeUploadModal", "uploadModal")],
        ["importJsonModal", () => closeChunkModal("export", "closeImportJsonModal", "importJsonModal")],
        ["hd098Modal", () => closeChunkModal("reports", "closeHd098Modal", "hd098Modal")],
        ["staffSlipModal", () => closeChunkModal("export", "closeStaffSlipModal", "staffSlipModal")],
        ["handoverModal", () => closeChunkModal("export", "closeHandoverModal", "handoverModal")],
        ["monthSettingsModal", closeMonthSettingsModal],
        ["calendarNavModal", closeCalendarNavModal],
        ["monthSearchModal", () => closeChunkModal("reports", "closeMonthSearchModal", "monthSearchModal")],
        ["depositorManagerModal", closeDepositorManagerModal],
        ["dayLogModal", closeDayLogModal],
        ["cloudChangePwModal", () => closeChunkModal("admin", "closeCloudChangePwModal", "cloudChangePwModal")],
        ["regionResetPwModal", () => closeChunkModal("admin", "closeRegionDirectResetPwModal", "regionResetPwModal")],
        ["cardPickModal", () => closeChunkModal("reports", "closeCardPickModal", "cardPickModal")],
        ["bankReconcileModal", () => closeChunkModal("reports", "closeBankReconcileModal", "bankReconcileModal")],
        ["cardReconcileModal", () => closeChunkModal("reports", "closeCardReconcileModal", "cardReconcileModal")],
        ["conflictCenterModal", () => closeChunkModal("admin", "closeConflictCenter", "conflictCenterModal")],
        ["monthStaffReviewModal", snoozeMonthStaffReview],
        ["cloudSyncModal", closeCloudSyncModal]
      ];
      if (document.getElementById("toRoiOverlay")?.classList.contains("open") && toroiApi()) {
        toroiApi().close();
        return;
      }
      const dynOpenModals = Array.from(document.querySelectorAll(".v751-modal.open:not(.v751-locked), .v67-dyn-modal.open"));
      if (dynOpenModals.length) {
        const topM = dynOpenModals[dynOpenModals.length - 1];
        topM.classList.remove("open");
        if (typeof topM._onClose === "function") topM._onClose();
        return;
      }
      for (const [mid, closer] of modalClosers) {
        if (document.getElementById(mid)?.classList.contains("open")) {
          closer();
          return;
        }
      }
      if (document.getElementById("staffPopupBackdrop")?.classList.contains("open")) closeStaffSettingsPopup();
      if (document.getElementById("summaryPopupBackdrop")?.classList.contains("open")) closeSummaryPopup();
      return;
    }

    if (lockedOverlay) return;
    if (document.querySelector(".hni-dlg-bd, .modal-backdrop.open") || document.getElementById("toRoiOverlay")?.classList.contains("open")) return;
    const k = String(e.key || "").toLowerCase();

    if ((e.ctrlKey || e.metaKey) && !e.altKey) {
      if (k === "s") {
        e.preventDefault();
        flushActiveInputBeforeAction();
        if (managerPreviewStaffMode) {
          showQuickToast("🔬 Đang ở chế độ Xem thử (Sandbox) — dữ liệu test chỉ hiển thị tạm, không lưu máy hay đẩy Cloud!");
        } else if (isStaffCloudAccount()) {
          saveDB(`${getMonthKey()}/day/${currentTab.startsWith("day-") ? Number(currentTab.replace("day-", "")) || 1 : 1}`);
          if (fbDb && cloudUser) pushDirtyChangesToCloud(true);
          showQuickToast("☁️ Đã lưu & đồng bộ dữ liệu lên Cloud (Ctrl + S)");
        } else {
          Promise.resolve(callChunkFn("export", "exportJSON", true)).catch(err => console.warn(err));
        }
        return;
      }
      if (k === "k") {
        e.preventDefault();
        flushActiveInputBeforeAction();
        Promise.resolve(callChunkFn("reports", "openMonthSearchModal")).catch(err => console.warn(err));
        return;
      }
      const isUndo = (k === "z" && !e.shiftKey);
      const isRedo = (k === "y" && !e.shiftKey) || (k === "z" && e.shiftKey);
      if (isUndo || isRedo) {
        if (isActiveInputDirtyForNativeUndo(document.activeElement)) return;
        e.preventDefault();
        if (isUndo) performAppUndo();
        else performAppRedo();
        return;
      }
    }

    if (e.altKey && !e.ctrlKey && !e.metaKey) {
      if (e.key === "ArrowLeft" || e.key === "ArrowRight") {
        if (!currentTab.startsWith("day-")) return;
        e.preventDefault();
        const curD = Number(currentTab.replace("day-", "")) || 1;
        const maxD = new Date(currentYear, currentMonth, 0).getDate();
        const nextD = e.key === "ArrowLeft" ? Math.max(1, curD - 1) : Math.min(maxD, curD + 1);
        if (nextD !== curD) {
          flushActiveInputBeforeAction();
          switchTab("day-" + nextD);
        }
      } else if (k === "h" && currentTab.startsWith("day-") && canStoreHd098()) {
        e.preventDefault();
        Promise.resolve(callChunkFn("reports", "downloadHd098ForDay", Number(currentTab.replace("day-", "")) || 1)).catch(err => console.warn(err));
      } else if (k === "t") {
        e.preventDefault();
        flushActiveInputBeforeAction();
        jumpToToday();
        showQuickToast("📍 Đã chuyển nhanh về Hôm nay!");
      }
    }
  });
  window.addEventListener("beforeprint", () => {
    try { flushActiveInputBeforeAction(); } catch {}
    try { closeFeatureMenu(); } catch {}
    try { if (typeof closeDayActionMenus === "function") closeDayActionMenus(); } catch {}
  });
}
