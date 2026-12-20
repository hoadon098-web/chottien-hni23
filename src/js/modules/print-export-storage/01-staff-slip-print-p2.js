// Phần 2 của 01-staff-slip-print.js (V22.0: tách để mỗi file dưới 450 dòng code). File này chỉ import từ file gốc, file gốc không import ngược lại.
import { activeStaffSlipCtx, setActiveStaffSlipCtx, setStaffSlipAfterPrint, setStaffSlipOnClose, staffSlipAfterPrint, staffSlipOnClose, syncedDirHandle } from "../state/print-export-storage.js";
import { getMonthKey } from "../core/01-core-dialogs-state.js";
import { saveDB } from "../core/01-core-dialogs-state-p2.js";
import { ensureMonth } from "../core/02-month-day-calc.js";
import { addDayActivityLog } from "../undo-auth-admin/07-act-as-staff.js";
import { getStaffDayEditRestriction, isPinnedPersonalStaffAccount, isRealStaffAccount, isStaffCloudAccount, isStaffSelfEditActiveFor, isStaffSlotSoftLocked } from "../undo-auth-admin/06-staff-code-unlock.js";
import { pushUndoState } from "../undo-auth-admin/01-undo-redo.js";
import { closeMonthSettingsModal, closeStaffSettingsPopup, closeSummaryPopup } from "../render-views/07-summary-settings-views-p2.js";
import { autoSignOutPersonalStaffAfterPrint } from "../cloud-sync/05-login-gate-signout-p2.js";
import { cleanTextCap } from "../pure/data-sanitize.js";
import { clearCloudStaffSlotOverlay } from "../cloud-sync/06-remote-apply-p2.js";
import { closeChunkModal, ensureChunkLoaded, getChunkFnSync } from "../core/chunk-loader.js";
import { closeDayActionMenus, xmlCell } from "./03-export-excel-json.js";
import { closeFeatureMenu, escXml } from "../core/ui-toast.js";
import { closeHandoverModal } from "../core/ports.js";
import { getStaffFullDisplayName } from "./00-export-core-helpers.js";
import { currentMonth, currentYear } from "../state/core.js";
import { downloadBlobFile, flushActiveInputBeforeAction } from "./07-folder-sync-portable.js";
import { stripAccentsVN } from "../pure/report-text.js";
import { getDayStaffName, getEffectiveStaffForDay } from "../pure/day-staff.js";
import { hniRequestPrint } from "./09-mobile-print.js";
import { isDayLocked, safeRenderApp } from "../data-mutations/04-data-mutations-p2.js";
import { managerPreviewStaffMode } from "../state/undo-auth-admin.js";
import { writeTextToSyncedFolder } from "./08-auto-update.js";
import { uiAlert } from "../core/ui-dialogs.js";
import { swallow } from "../core/diag.js";
import { buildStaffSlipData, getSelectedStaffSlipManager, renderStaffSlipPreview } from "./01-staff-slip-print.js";

export function onStaffSlipShiftChange() {
  if (!activeStaffSlipCtx) return;
  const { dayNum, staffIdx } = activeStaffSlipCtx;
  const sel = document.getElementById("ssShiftSel");
  if (!sel || !sel.value) { renderStaffSlipPreview(); return; } // chưa chọn ca -> không lưu
  const val = (sel.value === "ca1") ? "ca1" : "ca2";
  const canStaffShiftSave = !isStaffCloudAccount()
    || (isStaffSelfEditActiveFor(staffIdx) && getStaffDayEditRestriction(currentYear, currentMonth, dayNum).allowed);
  if (!isDayLocked(dayNum) && canStaffShiftSave) {
    const m = ensureMonth();
    const d = m.days[dayNum];
    if (d) {
      if (!Array.isArray(d.staffShifts) || d.staffShifts.length !== 9) d.staffShifts = Array(9).fill("ca2");
      if (d.staffShifts[staffIdx] !== val) {
        d.staffShifts[staffIdx] = val;
        saveDB(`${getMonthKey()}/day/${dayNum}`);
      }
    }
  }
  renderStaffSlipPreview();
}
export function onStaffSlipNoteChange() {
  if (!activeStaffSlipCtx) return;
  const { dayNum, staffIdx } = activeStaffSlipCtx;
  if (isDayLocked(dayNum)) return;
  const canSave = !isRealStaffAccount() || (
    (typeof isStaffSlotSoftLocked !== "function" || !isStaffSlotSoftLocked(dayNum, staffIdx))
    && isStaffSelfEditActiveFor(staffIdx)
    && getStaffDayEditRestriction(currentYear, currentMonth, dayNum).allowed
  );
  if (!canSave) return;
  const m = ensureMonth();
  const d = m.days[dayNum];
  if (!d) return;
  if (!Array.isArray(d.staffNotes) || d.staffNotes.length !== 9) d.staffNotes = Array(9).fill("");
  const noteEl = document.getElementById("ssNoteInp");
  const nextVal = cleanTextCap(String(noteEl ? noteEl.value : ""), 1500);
  if (d.staffNotes[staffIdx] === nextVal) return;
  const stName = getDayStaffName(m, dayNum, staffIdx);
  pushUndoState(`Ghi chú phiếu (${stName})`, `stnote-${dayNum}-${staffIdx}`, dayNum);
  d.staffNotes[staffIdx] = nextVal;
  if (noteEl) noteEl.dataset.prevVal = nextVal;
  const snippet = nextVal.trim().replace(/\s+/g, " ").slice(0, 60);
  addDayActivityLog(dayNum, snippet ? `📝 [Ghi chú NV] ${stName}: ${snippet}` : `📝 [Xóa ghi chú NV] ${stName}`);
  if (!isRealStaffAccount() && !(typeof managerPreviewStaffMode !== "undefined" && managerPreviewStaffMode) && typeof clearCloudStaffSlotOverlay === "function") {
    clearCloudStaffSlotOverlay(getMonthKey(), dayNum, staffIdx);
  }
  saveDB(`${getMonthKey()}/day/${dayNum}`);
  safeRenderApp();
}
export function openStaffSlipModal(dayNum, staffIdx) {
  if (isStaffCloudAccount() && !isStaffSelfEditActiveFor(staffIdx)) {
    uiAlert("🔒 Bạn chỉ được xem và in phiếu chốt tiền của chính mình!");
    return;
  }
  flushActiveInputBeforeAction();
  setActiveStaffSlipCtx({ dayNum, staffIdx });
  const m = ensureMonth();
  const d = m.days[dayNum];
  const st = getEffectiveStaffForDay(m, dayNum, staffIdx);
  const fullName = getStaffFullDisplayName(st, staffIdx);

  const ttl = document.getElementById("staffSlipModalTitle");
  if (ttl) ttl.textContent = `🖨 PHIẾU CHỐT TIỀN CÁ NHÂN — ${fullName.toUpperCase()} (Ngày ${String(dayNum).padStart(2, "0")}/${String(currentMonth).padStart(2, "0")}/${currentYear})`;

  const shiftSel = document.getElementById("ssShiftSel");
  if (shiftSel) shiftSel.value = ""; // bắt buộc tự chọn ca mỗi lần in
  const mgrSel = document.getElementById("ssManagerSel");
  if (mgrSel) { mgrSel.value = ""; const ci = document.getElementById("ssManagerCustom"); if (ci) { ci.value = ""; ci.style.display = "none"; } }
  const noteInp = document.getElementById("ssNoteInp");
  if (noteInp) {
    noteInp.value = (d && Array.isArray(d.staffNotes) && d.staffNotes[staffIdx]) ? d.staffNotes[staffIdx] : "";
    noteInp.dataset.prevVal = noteInp.value;
    noteInp.readOnly = isDayLocked(dayNum) || (isRealStaffAccount() && typeof isStaffSlotSoftLocked === "function" && isStaffSlotSoftLocked(dayNum, staffIdx));
  }

  renderStaffSlipPreview();
  document.getElementById("staffSlipModal").classList.add("open");
  if (d && d.sharedReports && d.sharedReports.bccs && d.sharedReports.bccs.text && !getChunkFnSync("reports", "matchStaffIndex")) {
    ensureChunkLoaded("reports").then(() => {
      if (activeStaffSlipCtx && activeStaffSlipCtx.dayNum === dayNum && activeStaffSlipCtx.staffIdx === staffIdx) {
        renderStaffSlipPreview();
      }
    }).catch(() => {});
  }
}
export function closeStaffSlipModal() {
  try { flushActiveInputBeforeAction(); } catch (e) { swallow(e, "01-staff-slip-print:141"); }
  document.body.classList.remove("printing-staff-slip");
  setActiveStaffSlipCtx(null);
  document.getElementById("staffSlipModal").classList.remove("open");
  setStaffSlipAfterPrint(null);
  if (staffSlipOnClose) { const f = staffSlipOnClose; setStaffSlipOnClose(null); try { f(); } catch (e) { swallow(e, "01-staff-slip-print:146"); } }
}
export function staffSlipMissingFields() {
  const miss = [];
  if (!(document.getElementById("ssShiftSel")?.value)) miss.push("Ca làm việc");
  if (!getSelectedStaffSlipManager()) miss.push("Quản lý nhận tiền");
  return miss;
}
export function blockStaffSlipIfMissing() {
  const miss = staffSlipMissingFields();
  if (!miss.length) return false;
  uiAlert(`⚠️ Bạn chưa chọn ${miss.join(" và ")}.\nKhông thể in phiếu — hãy chọn ở phía trên phiếu rồi bấm In lại.`).then(() => {
    const el = document.getElementById(miss[0] === "Ca làm việc" ? "ssShiftSel" : (document.getElementById("ssManagerSel")?.value === "__CUSTOM__" ? "ssManagerCustom" : "ssManagerSel"));
    if (el) { el.classList.add("ss-required-miss"); setTimeout(() => el.classList.remove("ss-required-miss"), 2500); try { el.focus(); } catch (e) { swallow(e, "01-staff-slip-print:489"); } }
  });
  return true;
}
export function printStaffSlipSheet() {
  if (!activeStaffSlipCtx) return;
  if (blockStaffSlipIfMissing()) return false; // V8.2.2
  const snapDay = activeStaffSlipCtx.dayNum;
  const snapSlot = activeStaffSlipCtx.staffIdx;
  let postPrintFn = null;
  if (typeof staffSlipAfterPrint === "function") {
    postPrintFn = staffSlipAfterPrint;
    setStaffSlipAfterPrint(null);
    setStaffSlipOnClose(null);
  } else if (
    typeof isPinnedPersonalStaffAccount === "function"
    && isPinnedPersonalStaffAccount()
    && typeof isStaffSlotSoftLocked === "function"
    && isStaffSlotSoftLocked(snapDay, snapSlot)
  ) {
    postPrintFn = () => {
      const nm = getDayStaffName(ensureMonth(), snapDay, snapSlot);
      try { if (activeStaffSlipCtx) closeStaffSlipModal(); } catch (e) { swallow(e, "01-staff-slip-print:511"); }
      if (typeof autoSignOutPersonalStaffAfterPrint === "function") autoSignOutPersonalStaffAfterPrint(nm);
    };
  }
  closeFeatureMenu();
  closeDayActionMenus();
  document.body.classList.remove("printing-handover");
  const mcm = document.getElementById("monthSettingsModal");
  if (mcm && mcm.classList.contains("open")) closeMonthSettingsModal();
  const spb = document.getElementById("staffPopupBackdrop");
  if (spb && spb.classList.contains("open")) closeStaffSettingsPopup();
  const sumb = document.getElementById("summaryPopupBackdrop");
  if (sumb && sumb.classList.contains("open")) closeSummaryPopup();
  const hom = document.getElementById("handoverModal");
  if (hom && hom.classList.contains("open")) closeHandoverModal();
  closeChunkModal("reports", "closeBccsCcqModal", "bccsCcqModal");

  renderStaffSlipPreview();
  let styleEl = document.getElementById("dynamic-print-page-style");
  if (!styleEl) {
    styleEl = document.createElement("style");
    styleEl.id = "dynamic-print-page-style";
    document.head.appendChild(styleEl);
  }
  styleEl.textContent = "@media print { @page { size: A5 portrait; margin: 6mm; } }";
  document.body.classList.add("printing-staff-slip");
  if (postPrintFn) {
    let printHandled = false;
    let fbTimer = null;
    const runPostPrint = () => {
      if (printHandled) return;
      printHandled = true;
      window.removeEventListener("afterprint", onAfterPrint);
      if (fbTimer) { clearTimeout(fbTimer); fbTimer = null; }
      setTimeout(() => { try { postPrintFn(); } catch (e) { console.error(e); } }, 150);
    };
    const onAfterPrint = () => runPostPrint();
    window.addEventListener("afterprint", onAfterPrint);
    hniRequestPrint();
    const schedulePostPrintFallback = (delayMs) => {
      fbTimer = setTimeout(() => {
        if (printHandled) return;
        const inPrintMedia = !!(window.matchMedia && window.matchMedia("print").matches);
        if (inPrintMedia) {
          schedulePostPrintFallback(800);
          return;
        }
        document.body.classList.remove("printing-staff-slip");
        runPostPrint();
      }, delayMs);
    };
    schedulePostPrintFallback(900);
  } else {
    hniRequestPrint();
  }
}
export function exportStaffSlipExcel() {
  if (!activeStaffSlipCtx) return;
  if (blockStaffSlipIfMissing()) return; // V8.2.2
  const { dayNum, staffIdx } = activeStaffSlipCtx;
  const info = buildStaffSlipData(dayNum, staffIdx);
  const dateTag = `${currentYear}-${String(currentMonth).padStart(2, "0")}-${String(dayNum).padStart(2, "0")}`;
  const nameTag = stripAccentsVN(info.staffName || "NV").replace(/[^a-z0-9]+/g, "_").replace(/^_|_$/g, "").toUpperCase() || "NV";

  let rowsXml = "";
  let stt = 0;
  rowsXml += `<Row><Cell ss:MergeAcross="3" ss:StyleID="Title"><Data ss:Type="String">PHIẾU CHỐT TIỀN &amp; BÀN GIAO CA CÁ NHÂN — VIETTEL STORE HNI23</Data></Cell></Row>`;
  rowsXml += `<Row><Cell ss:MergeAcross="3" ss:StyleID="Sub"><Data ss:Type="String">Ngày ${escXml(info.dateStr)} (${escXml(info.dowText)}) • ${escXml(info.shiftLabel)}</Data></Cell></Row>`;
  rowsXml += `<Row>${xmlCell("Nhân viên:", "String", "B")}${xmlCell(info.fullName, "String", "B")}${xmlCell("Mã NV ERP:", "String", "B")}${xmlCell(info.erpCode || "—")}</Row>`;
  rowsXml += `<Row>${xmlCell("Quản lý ca nhận:", "String", "B")}${xmlCell(info.managerName || "")}${xmlCell("Ghi chú:", "String", "B")}${xmlCell(info.slipNote || "")}</Row>`;
  rowsXml += `<Row></Row>`;

  rowsXml += `<Row>${xmlCell("I. CÁC MỤC PHÁT SINH TRONG CA", "String", "Sec")}${xmlCell("", "String", "Sec")}${xmlCell("", "String", "Sec")}${xmlCell("", "String", "Sec")}</Row>`;
  rowsXml += `<Row>${xmlCell("STT", "String", "H")}${xmlCell("Hạng mục phát sinh", "String", "H")}${xmlCell("", "String", "H")}${xmlCell("Số tiền (VNĐ)", "String", "H")}</Row>`;
  info.bmItems.forEach(it => {
    if (it.isSub) { rowsXml += `<Row>${xmlCell("", "String", "SubRow")}${xmlCell(it.label, "String", "SubRow")}${xmlCell("", "String", "SubRow")}${xmlCell(it.amount, "Number", "SubN")}</Row>`; return; }
    stt++;
    rowsXml += `<Row>${xmlCell(stt, "Number", "C")}${xmlCell(it.label)}${xmlCell("", "String", "C")}${xmlCell(it.amount, "Number", "N")}</Row>`;
    (it.details || []).forEach(x => { rowsXml += `<Row>${xmlCell("", "String", "C")}${xmlCell("   ↳ " + x.text)}${xmlCell("", "String", "C")}${xmlCell(x.amount, "Number", "N")}</Row>`; });
  });
  rowsXml += `<Row>${xmlCell("", "String", "SubRow")}${xmlCell("Tiền mặt Bán máy (ERP) phải nộp", "String", "SubRow")}${xmlCell("", "String", "SubRow")}${xmlCell(info.bmCash, "Number", "SubN")}</Row>`;
  stt = 0; // V7.1.1
  info.dvItems.forEach(it => {
    if (it.isSub) { rowsXml += `<Row>${xmlCell("", "String", "SubRow")}${xmlCell(it.label, "String", "SubRow")}${xmlCell("", "String", "SubRow")}${xmlCell(it.amount, "Number", "SubN")}</Row>`; return; }
    stt++;
    rowsXml += `<Row>${xmlCell(stt, "Number", "C")}${xmlCell(it.label)}${xmlCell("", "String", "C")}${xmlCell(it.amount, "Number", "N")}</Row>`;
    (it.details || []).forEach(x => { rowsXml += `<Row>${xmlCell("", "String", "C")}${xmlCell("   ↳ " + x.text)}${xmlCell("", "String", "C")}${xmlCell(x.amount, "Number", "N")}</Row>`; });
  });
  rowsXml += `<Row>${xmlCell("", "String", "SubRow")}${xmlCell("Tiền mặt Dịch vụ (DV 098) phải nộp", "String", "SubRow")}${xmlCell("", "String", "SubRow")}${xmlCell(info.dvCash, "Number", "SubN")}</Row>`;
  rowsXml += `<Row>${xmlCell("", "String", "Tot")}${xmlCell("TỔNG TIỀN MẶT PHẢI NỘP (CHỐT CA)", "String", "Tot")}${xmlCell("", "String", "Tot")}${xmlCell(info.staffChot, "Number", "TotN")}</Row>`;
  rowsXml += `<Row></Row>`;

  rowsXml += `<Row>${xmlCell("II. BẢNG KÊ MỆNH GIÁ & SỐ LƯỢNG TIỀN MẶT BÀN GIAO", "String", "Sec")}${xmlCell("", "String", "Sec")}${xmlCell("", "String", "Sec")}${xmlCell("", "String", "Sec")}</Row>`;
  rowsXml += `<Row>${xmlCell("STT", "String", "H")}${xmlCell("Mệnh giá (VNĐ)", "String", "H")}${xmlCell("Số lượng tờ", "String", "H")}${xmlCell("Thành tiền (VNĐ)", "String", "H")}</Row>`;
  info.denoms.forEach((row, idx) => {
    rowsXml += `<Row>${xmlCell(idx + 1, "Number", "C")}${xmlCell(row.denom, "Number", "N")}${xmlCell(row.qty, "Number", "C")}${xmlCell(row.subtotal, "Number", "N")}</Row>`;
  });
  rowsXml += `<Row>${xmlCell("", "String", "Tot")}${xmlCell("TỔNG TIỀN MẶT BÀN GIAO", "String", "Tot")}${xmlCell(info.totalBills, "Number", "TotC")}${xmlCell(info.staffNop, "Number", "TotN")}</Row>`;
  rowsXml += `<Row>${xmlCell("Bằng chữ:", "String", "B")}<Cell ss:MergeAcross="2"><Data ss:Type="String">${escXml(info.amountWords)}</Data></Cell></Row>`;
  rowsXml += `<Row>${xmlCell("CHÊNH LỆCH (THỪA / THIẾU):", "String", "B")}${xmlCell("", "String", "B")}${xmlCell("", "String", "B")}${xmlCell(info.staffDiff, "Number", info.staffDiff >= 0 ? "OkN" : "ErrN")}</Row>`;

  const xml = `<?xml version="1.0" encoding="UTF-8"?>
<?mso-application progid="Excel.Sheet"?>
<Workbook xmlns="urn:schemas-microsoft-com:office:spreadsheet" xmlns:ss="urn:schemas-microsoft-com:office:spreadsheet">
 <Styles>
  <Style ss:ID="Title"><Font ss:Bold="1" ss:Size="13"/><Alignment ss:Horizontal="Center"/></Style>
  <Style ss:ID="Sub"><Font ss:Italic="1" ss:Size="10"/><Alignment ss:Horizontal="Center"/></Style>
  <Style ss:ID="B"><Font ss:Bold="1"/></Style>
  <Style ss:ID="Sec"><Font ss:Bold="1" ss:Color="#1E3A8A"/><Interior ss:Color="#DBEAFE" ss:Pattern="Solid"/></Style>
  <Style ss:ID="H"><Font ss:Bold="1"/><Interior ss:Color="#E2E8F0" ss:Pattern="Solid"/><Alignment ss:Horizontal="Center"/></Style>
  <Style ss:ID="C"><Alignment ss:Horizontal="Center"/></Style>
  <Style ss:ID="N"><NumberFormat ss:Format="#,##0"/></Style>
  <Style ss:ID="SubRow"><Font ss:Bold="1"/><Interior ss:Color="#F8FAFC" ss:Pattern="Solid"/></Style>
  <Style ss:ID="SubN"><Font ss:Bold="1"/><Interior ss:Color="#F8FAFC" ss:Pattern="Solid"/><NumberFormat ss:Format="#,##0"/></Style>
  <Style ss:ID="Tot"><Font ss:Bold="1"/><Interior ss:Color="#DBEAFE" ss:Pattern="Solid"/></Style>
  <Style ss:ID="TotC"><Font ss:Bold="1"/><Interior ss:Color="#DBEAFE" ss:Pattern="Solid"/><Alignment ss:Horizontal="Center"/></Style>
  <Style ss:ID="TotN"><Font ss:Bold="1"/><Interior ss:Color="#DBEAFE" ss:Pattern="Solid"/><NumberFormat ss:Format="#,##0"/></Style>
  <Style ss:ID="OkN"><Font ss:Bold="1" ss:Color="#15803D"/><Interior ss:Color="#DCFCE7" ss:Pattern="Solid"/><NumberFormat ss:Format="#,##0"/></Style>
  <Style ss:ID="ErrN"><Font ss:Bold="1" ss:Color="#B91C1C"/><Interior ss:Color="#FEE2E2" ss:Pattern="Solid"/><NumberFormat ss:Format="#,##0"/></Style>
 </Styles>
 <Worksheet ss:Name="Phieu_NV">
  <Table>
   <Column ss:Width="42"/>
   <Column ss:Width="215"/>
   <Column ss:Width="85"/>
   <Column ss:Width="120"/>
   ${rowsXml}
  </Table>
 </Worksheet>
</Workbook>`;

  const fileName = `Phieu_Chot_Tien_${nameTag}_${dateTag}.xls`;
  const content = "\uFEFF" + xml;
  if (syncedDirHandle) {
    writeTextToSyncedFolder(fileName, content)
      .then(() => uiAlert(`Đã xuất Phiếu chốt tiền cá nhân vào thư mục [${syncedDirHandle.name}]:\n${fileName}`))
      .catch(() => downloadBlobFile(content, fileName, "application/vnd.ms-excel;charset=utf-8"));
  } else {
    downloadBlobFile(content, fileName, "application/vnd.ms-excel;charset=utf-8");
  }
}
