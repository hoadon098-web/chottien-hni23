import { BM_ROWS, DENOMS, DV_ROWS } from "../pure/app-constants.js";
import { SYNC_DATA_FILENAME } from "../pure/app-keys.js";
import { getMonthKey, saveDB } from "../core/01-core-dialogs-state.js";
import { calcDay, ensureMonth } from "../core/02-month-day-calc.js";
import { closeDepositorManagerModal } from "../core/03-depositors-mb-slip.js";
import { blockIfStaffCloudAccount, closeDayLogModal } from "../undo-auth-admin/07-act-as-staff.js";
import { closeCloudChangePwModal } from "../undo-auth-admin/02-roles-login-session.js";
import { closeStaffErpUnlockModal, getActiveStaffSelfEditIdx, isStaffCloudAccount } from "../undo-auth-admin/06-staff-code-unlock.js";
import { isActiveInputDirtyForNativeUndo, performAppRedo, performAppUndo } from "../undo-auth-admin/01-undo-redo.js";
import { closeCalendarNavModal, getVisibleStaffIndices, jumpToToday, switchTab } from "../render-views/02-render-views.js";
import { closeMonthSettingsModal, closeStaffSettingsPopup, closeSummaryPopup } from "../render-views/07-summary-settings-views.js";
import { buildFullSnapshot, downloadBlobFile, flushActiveInputBeforeAction } from "./07-folder-sync-portable.js";
import { canStoreHd098, closeHd098Modal, downloadHd098ForDay } from "../reports-import/02-hd098-invoice.js";
import { closeBccsCcqModal } from "../reports-import/07-bccs-ccq.js";
import { closeCardDetailModal, closeMonthSearchModal, openMonthSearchModal } from "../reports-import/10-month-search-card-detail.js";
import { closeCardPickModal, closeCkDvDetailModal, getPendingCardAdjByStaff } from "../reports-import/11-card-claims.js";
import { hasCalcOperator, isCalcInputDirty } from "../data-mutations/05-money-calc-input.js";
import { closeClearDataModal } from "../data-mutations/07-clear-data.js";
import { closeCloudActionPwModal, closeCloudSyncModal, requireStaffPwForCloud } from "../cloud-sync/15-cloud-modal-ui.js";
import { closeExtraStaffModal, closeManagerReconcileModal } from "../reports-import/06-import-commit.js";
import { closeHandoverModal } from "./02-handover.js";
import { closeImportJsonModal, closeResetMonthPwModal, markMonthBackedUp, monthHasLocalData, renderMonthBackupBanner } from "./04-month-backup-storage.js";
import { closePwModal } from "./05-file-password.js";
import { closeStaffPwModal, closeStaffUnlockModal } from "./06-staff-password.js";
import { closeStaffSlipModal } from "./01-staff-slip-print.js";
import { closeUploadModal } from "../reports-import/01-upload-parse-files.js";
import { cloudUser, fbDb } from "../state/cloud-sync.js";
import { currentMonth, currentTab, currentYear, db, setCurrentMonth, setCurrentYear } from "../state/core.js";
import { getDayStaffName } from "../pure/day-staff.js";
import { getSplitStatusBanner } from "../pure/deposit-split.js";
import { hniToastTimer, setHniToastTimer, syncedDirHandle } from "../state/print-export-storage.js";
import { isValidMonthKey } from "../pure/data-sanitize.js";
import { managerPreviewStaffMode } from "../state/undo-auth-admin.js";
import { pushDirtyChangesToCloud } from "../cloud-sync/11-push-dirty.js";
import { writeTextToSyncedFolder } from "./08-auto-update.js";
import { uiAlert } from "../core/ui-dialogs.js";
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
export function exportExcelOffline() {
  if (blockIfStaffCloudAccount("Xuất Excel (số liệu mọi nhân viên)")) return;
  requireStaffPwForCloud("Xuất báo cáo Excel cả tháng (.xls)", () => {
    exportExcelOfflineVerified();
  }, { alwaysPrompt: true, allowStaffWithPw: true });
}
export function exportExcelOfflineVerified() {
  flushActiveInputBeforeAction();
  const mk = getMonthKey();
  const m = ensureMonth();
  let auditRows = `<Row>${["Ngày","Thứ","TM Bán máy","TM Dịch vụ","Chốt tiền","Tiền nộp NV","Chênh lệch","CK DV (NV)","CK DV (BC)","Lệch CK DV","Kê tiền nộp","Ghi chú"].map(h=>xmlCell(h,"String","H")).join("")}</Row>`;
  let daySheets = "";

  for (let i = 1; i <= 31; i++) {
    const c = calcDay(i);
    if (!c.meta.valid) continue;
    const d = m.days[i];
    const ckManual = (d.vals.ck_dv || []).reduce((a, b) => a + (Number(b) || 0), 0);
    const hasCkRep = !!(d.ckDvReport && typeof d.ckDvReport.total === "number");
    const ckRepTotal = hasCkRep ? d.ckDvReport.total : 0;
    const ckDiff = hasCkRep ? (ckManual - ckRepTotal) : 0;
    const spStatus = (c.tongChot !== 0 || c.tongNopNV !== 0)
      ? (getSplitStatusBanner(c.diffSplitBM, c.diffSplitDV, c.remDenoms).cls === "ok" ? "Khớp" : "Lệch kê")
      : "";
    const isStExcel = isStaffCloudAccount();
    const myStExcelIdx = isStExcel ? getActiveStaffSelfEditIdx(getMonthKey(), i) : -1;
    const snExport = (Array.isArray(d.staffNotes) ? d.staffNotes : [])
      .map((t, s) => (!isStExcel || s === myStExcelIdx) && String(t || "").trim() ? `[${getDayStaffName(m, i, s)}]: ${String(t).trim()}` : "")
      .filter(Boolean);
    const auditNoteCombined = [
      (!isStaffCloudAccount() && d.note && d.note.trim()) ? d.note.trim() : "",
      ...snExport
    ].filter(Boolean).join("\n");

    auditRows += `<Row>${xmlCell("Ngày "+i)}${xmlCell(c.meta.dowText)}${xmlCell(c.tongBM,"Number","N")}${xmlCell(c.tongDV,"Number","N")}${xmlCell(c.tongChot,"Number","N")}${xmlCell(c.tongNopNV,"Number","N")}${xmlCell(c.tongDiffNV,"Number","N")}${xmlCell(ckManual,"Number","N")}${hasCkRep?xmlCell(ckRepTotal,"Number","N"):xmlCell("")}${hasCkRep?xmlCell(ckDiff,"Number","N"):xmlCell("")}${xmlCell(spStatus)}${xmlCell(auditNoteCombined,"String","Wrap")}</Row>`;
    const visIdx = getVisibleStaffIndices(i).slice();
    const pendCardArr = (typeof getPendingCardAdjByStaff === "function") ? getPendingCardAdjByStaff(d) : Array(9).fill(0);
    if (!isStExcel) {
      for (let s = 6; s <= 8; s++) {
        if (!visIdx.includes(s) && ((Number(pendCardArr[s]) || 0) !== 0 || (Number(c.bmCash[s]) || 0) !== 0)) visIdx.push(s);
      }
      visIdx.sort((a, b) => a - b);
    }
    const sumVis = (arr) => visIdx.reduce((a, idx) => a + (Number(arr?.[idx]) || 0), 0);
    let rows = `<Row>${xmlCell("Hạng mục","String","H")}${visIdx.map(idx=>xmlCell(getDayStaffName(m, i, idx),"String","H")).join("")}${xmlCell("TỔNG","String","H")}</Row>`;
    [...BM_ROWS, ...DV_ROWS].forEach(r => {
      const sum = visIdx.reduce((a, idx) => a + (Number(d.vals[r.key][idx]) || 0), 0);
      rows += `<Row>${xmlCell(r.label)}${visIdx.map(idx=>xmlCell(d.vals[r.key][idx],"Number","N")).join("")}${xmlCell(sum,"Number","N")}</Row>`;
    });
    if (visIdx.some(idx => (Number(pendCardArr[idx]) || 0) !== 0)) {
      const pendCardSum = sumVis(pendCardArr);
      rows += `<Row>${xmlCell("Thẻ lên hộ (tính tạm)")}${visIdx.map(idx=>xmlCell(Math.round(Number(pendCardArr[idx]) || 0),"Number","N")).join("")}${xmlCell(Math.round(pendCardSum),"Number","N")}</Row>`;
    }
    const totBMOut = sumVis(c.bmCash);
    const totDVOut = sumVis(c.dvCash);
    const totChotOut = sumVis(c.staffChot);
    const totNopOut = sumVis(c.staffNop);
    const totDiffOut = sumVis(c.staffDiff);
    rows += `<Row>${xmlCell("TIỀN MẶT BM","String","H")}${visIdx.map(idx=>xmlCell(c.bmCash[idx],"Number","N")).join("")}${xmlCell(totBMOut,"Number","N")}</Row>`;
    rows += `<Row>${xmlCell("TIỀN MẶT DV","String","H")}${visIdx.map(idx=>xmlCell(c.dvCash[idx],"Number","N")).join("")}${xmlCell(totDVOut,"Number","N")}</Row>`;
    rows += `<Row>${xmlCell("CHỐT TIỀN (BM + DV)","String","H")}${visIdx.map(idx=>xmlCell(c.staffChot[idx],"Number","N")).join("")}${xmlCell(totChotOut,"Number","N")}</Row>`;
    rows += `<Row>${xmlCell("TIỀN NỘP NV","String","H")}${visIdx.map(idx=>xmlCell(c.staffNop[idx],"Number","N")).join("")}${xmlCell(totNopOut,"Number","N")}</Row>`;
    rows += `<Row>${xmlCell("THỪA / THIẾU","String","H")}${visIdx.map(idx=>xmlCell(c.staffDiff[idx],"Number",c.staffDiff[idx]>=0?"OkN":"ErrN")).join("")}${xmlCell(totDiffOut,"Number",totDiffOut>=0?"OkN":"ErrN")}</Row>`;
    if (hasCkRep || ckManual !== 0) {
      rows += `<Row></Row>`;
      rows += `<Row>${xmlCell("ĐỐI SOÁT CK DV","String","H")}${xmlCell("NV nhập tay","String","H")}${xmlCell("Báo cáo Ghi có","String","H")}${xmlCell("Chênh lệch","String","H")}</Row>`;
      rows += `<Row>${xmlCell("Chuyển khoản dịch vụ")}${xmlCell(ckManual,"Number","N")}${hasCkRep?xmlCell(ckRepTotal,"Number","N"):xmlCell("Chưa nạp BC")}${hasCkRep?xmlCell(ckDiff,"Number","N"):xmlCell("")}</Row>`;
    }
    if (snExport.length) {
      rows += `<Row></Row>`;
      rows += `<Row>${xmlCell("GHI CHÚ NHÂN VIÊN TRONG CA","String","H")}${xmlCell(snExport.join("\n"),"String","Wrap")}</Row>`;
    }
    if (!isStaffCloudAccount()) {
      rows += `<Row></Row>`;
      rows += `<Row>${xmlCell("CÔNG NỢ CUỐI NGÀY","String","H")}${xmlCell("Trong ngày","String","H")}${xmlCell("N-1","String","H")}${xmlCell("N-2","String","H")}${xmlCell("Tổng công nợ","String","H")}${xmlCell("Tiền nộp N-1","String","H")}</Row>`;
      rows += `<Row>${xmlCell("ERP (Bán máy)","String","H")}${xmlCell(c.tongBM,"Number","N")}${xmlCell(c.n1_erp,"Number","N")}${xmlCell(c.n2_erp,"Number","N")}${xmlCell(c.totalDebtERP,"Number","N")}${xmlCell(d.nopN1_ERP||0,"Number","N")}</Row>`;
      rows += `<Row>${xmlCell("DV 098","String","H")}${xmlCell(c.tongDV,"Number","N")}${xmlCell(c.n1_dv,"Number","N")}${xmlCell(c.n2_dv,"Number","N")}${xmlCell(c.totalDebtDV,"Number","N")}${xmlCell(d.nopN1_DV||0,"Number","N")}</Row>`;
      if (d.note && d.note.trim()) {
        rows += `<Row>${xmlCell("Ghi chú cuối ca (QL)","String","H")}${xmlCell(d.note,"String","Wrap")}</Row>`;
      }
      rows += `<Row></Row>`;
      rows += `<Row>${xmlCell(c.debtMerged ? `CHIA MỆNH GIÁ NỘP MB (gộp công nợ ngày ${c.debtChainDays.join(", ")})` : "CHIA MỆNH GIÁ NỘP MB","String","H")}${xmlCell("Tổng tờ thực tế","String","H")}${xmlCell("Tờ nộp BM","String","H")}${xmlCell("Tiền nộp BM","String","H")}${xmlCell("Tờ nộp DV","String","H")}${xmlCell("Tiền nộp DV","String","H")}${xmlCell("Còn lại","String","H")}</Row>`;
      DENOMS.forEach((den, k) => {
        rows += `<Row>${xmlCell(den,"Number","N")}${xmlCell((c.splitPool || c.totalDenoms)[k],"Number","N")}${xmlCell(c.splitBM[k],"Number","N")}${xmlCell(c.splitBM[k]*den,"Number","N")}${xmlCell(c.splitDV[k],"Number","N")}${xmlCell(c.splitDV[k]*den,"Number","N")}${xmlCell(c.remDenoms[k],"Number","N")}</Row>`;
      });
      rows += `<Row>${xmlCell("TỔNG CỘNG","String","H")}${xmlCell((c.splitPool || c.totalDenoms).reduce((a,b)=>a+b,0),"Number","N")}${xmlCell(c.splitBM.reduce((a,b)=>a+b,0),"Number","N")}${xmlCell(c.sumSplitBM,"Number","N")}${xmlCell(c.splitDV.reduce((a,b)=>a+b,0),"Number","N")}${xmlCell(c.sumSplitDV,"Number","N")}${xmlCell(c.remDenoms.reduce((a,b)=>a+b,0),"Number","N")}</Row>`;
    }
    daySheets += `<Worksheet ss:Name="Ngay_${i}"><Table>${rows}</Table></Worksheet>`;
  }

  const xml = `<?xml version="1.0" encoding="UTF-8"?>
<?mso-application progid="Excel.Sheet"?>
<Workbook xmlns="urn:schemas-microsoft-com:office:spreadsheet" xmlns:ss="urn:schemas-microsoft-com:office:spreadsheet">
 <Styles>
  <Style ss:ID="H"><Font ss:Bold="1"/><Interior ss:Color="#E2E8F0" ss:Pattern="Solid"/></Style>
  <Style ss:ID="N"><NumberFormat ss:Format="#,##0"/></Style>
  <Style ss:ID="Wrap"><Alignment ss:Vertical="Top" ss:WrapText="1"/></Style>
  <Style ss:ID="OkN"><Font ss:Bold="1" ss:Color="#15803D"/><Interior ss:Color="#DCFCE7" ss:Pattern="Solid"/><NumberFormat ss:Format="#,##0"/></Style>
  <Style ss:ID="ErrN"><Font ss:Bold="1" ss:Color="#B91C1C"/><Interior ss:Color="#FEE2E2" ss:Pattern="Solid"/><NumberFormat ss:Format="#,##0"/></Style>
 </Styles>
 <Worksheet ss:Name="KIEM_TRA_NHANH"><Table>${auditRows}</Table></Worksheet>
 ${daySheets}
</Workbook>`;

  const fileName = `Chot_Tien_HNI23_${mk}.xls`;
  const content = "\uFEFF" + xml;
  if (syncedDirHandle) {
    writeTextToSyncedFolder(fileName, content)
      .then(() => uiAlert(`Đã xuất Excel trực tiếp vào thư mục [${syncedDirHandle.name}]:\n${fileName}`))
      .catch(() => downloadBlobFile(content, fileName, "application/vnd.ms-excel;charset=utf-8"));
  } else {
    downloadBlobFile(content, fileName, "application/vnd.ms-excel;charset=utf-8");
  }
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

export function exportJSON(fromCtrlS) {
  if (blockIfStaffCloudAccount("Tải file sao lưu dự phòng (.json)")) return;
  requireStaffPwForCloud("Sao lưu dự phòng dữ liệu (.json)", () => {
    flushActiveInputBeforeAction();
    const snap = buildFullSnapshot(false);
    const content = JSON.stringify(snap, null, 2);
    const now = new Date();
    const stamp = `${now.getFullYear()}${String(now.getMonth()+1).padStart(2,"0")}${String(now.getDate()).padStart(2,"0")}_${String(now.getHours()).padStart(2,"0")}${String(now.getMinutes()).padStart(2,"0")}`;
    const fileName = `Sao_Luu_HNI23_${getMonthKey()}_${stamp}.json`;
    downloadBlobFile(content, fileName, "application/json;charset=utf-8");
    // file sao lưu toàn bộ đã chứa các tháng trước -> tính là đã sao lưu, không nhắc nữa
    try {
      const curMk = getMonthKey();
      Object.keys((snap && snap.db) || {}).filter(k => isValidMonthKey(k) && k < curMk && monthHasLocalData(k)).forEach(k => markMonthBackedUp(k));
      renderMonthBackupBanner();
    } catch (e) {}
    if (syncedDirHandle) {
      writeTextToSyncedFolder(SYNC_DATA_FILENAME, content).catch(() => {});
    }
    showQuickToast(fromCtrlS ? "💾 Đã lưu file sao lưu JSON (Ctrl + S)" : `💾 Đã xuất file sao lưu ${fileName}`);
  }, { alwaysPrompt: true });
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
        ["cloudActionPwModal", closeCloudActionPwModal],
        ["staffErpUnlockModal", closeStaffErpUnlockModal],
        ["staffUnlockModal", closeStaffUnlockModal],
        ["staffPwModal", closeStaffPwModal],
        ["pwModal", closePwModal],
        ["resetMonthPwModal", closeResetMonthPwModal],
        ["bccsCcqModal", closeBccsCcqModal],
        ["managerReconcileModal", closeManagerReconcileModal],
        ["extraStaffModal", closeExtraStaffModal],
        ["cardDetailModal", closeCardDetailModal],
        ["ckDvDetailModal", closeCkDvDetailModal],
        ["uploadModal", closeUploadModal],
        ["importJsonModal", closeImportJsonModal],
        ["hd098Modal", closeHd098Modal],
        ["staffSlipModal", closeStaffSlipModal],
        ["handoverModal", closeHandoverModal],
        ["monthSettingsModal", closeMonthSettingsModal],
        ["calendarNavModal", closeCalendarNavModal],
        ["monthSearchModal", closeMonthSearchModal],
        ["clearDataModal", closeClearDataModal],
        ["depositorManagerModal", closeDepositorManagerModal],
        ["dayLogModal", closeDayLogModal],
        ["cloudChangePwModal", () => { if (typeof closeCloudChangePwModal === "function") closeCloudChangePwModal(); else document.getElementById("cloudChangePwModal")?.classList.remove("open"); }],
        ["cardPickModal", () => { if (typeof closeCardPickModal === "function") closeCardPickModal(); else document.getElementById("cardPickModal")?.classList.remove("open"); }],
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
      for (const extraMid of ["mgrTodoModal", "mgrReceiptModal", "importBatchSummaryModal", "monthBackupModal", "actAsStaffModal"]) {
        const extraEl = document.getElementById(extraMid);
        if (extraEl && extraEl.classList.contains("open")) {
          extraEl.classList.remove("open");
          return;
        }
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
          exportJSON(true);
        }
        return;
      }
      if (k === "k") {
        e.preventDefault();
        flushActiveInputBeforeAction();
        openMonthSearchModal();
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
        downloadHd098ForDay(Number(currentTab.replace("day-", "")) || 1);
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
