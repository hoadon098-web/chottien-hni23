// @chunk export
// Phần 2 của 02-handover.js (V22.0: tách để mỗi file dưới 450 dòng code). File này chỉ import từ file gốc, file gốc không import ngược lại.
import { prepareMbLogosForPrint } from "../core/mb-logo.js";
import { autoSignOutPersonalStaffAfterPrint } from "../session/05-login-gate-signout-p2.js";
import { ensureMonth } from "../core/02-month-day-calc.js";
import { closeChunkModal } from "../core/chunk-loader.js";
import { swallow } from "../core/diag.js";
import { isPinnedPersonalStaffAccount, isStaffCloudAccount } from "../core/session-role.js";
import { uiAlert } from "../core/ui-dialogs.js";
import { closeFeatureMenu, escXml } from "../core/ui-toast.js";
import { getDayStaffName } from "../pure/day-staff.js";
import { formatSlipPrintStamp, vnClockOf } from "../pure/format-vn.js";
import { closeMonthSettingsModal, closeStaffSettingsPopup } from "../render-views/07-summary-settings-views-p2.js";
import { closeSummaryPopup } from "../core/close-modals.js";
import { currentMonth, currentYear } from "../state/core.js";
import { activeHandoverDay, activeHandoverShiftMode, activeStaffSlipCtx, setActiveHandoverDay, setActiveHandoverShiftMode, setStaffSlipAfterPrint, setStaffSlipOnClose, staffSlipAfterPrint } from "../state/print-export-storage.js";
import { syncedDirHandle } from "../state/device-files.js";
import { chkPrefGet } from "../core/check-pref.js";
import { isStaffSlotSoftLocked } from "../core/edit-guards.js";
import { blockIfStaffCloudAccount } from "../core/manager-guard.js";
import { getHandoverActiveStaffIndices } from "../core/staff-day-status.js";
import { blockStaffSlipIfMissing, blockStaffSlipIfNotConfirmed, closeStaffSlipModal } from "./01-staff-slip-print-p2.js";
import { renderStaffSlipPreview } from "./01-staff-slip-print.js";
import { buildHandoverRowsData, renderHandoverPreview, renderHandoverStaffShiftPicker, updateHandoverModeButtons } from "./02-handover.js";
import { closeDayActionMenus, xmlCell } from "./03-export-excel-json.js";
import { flushActiveInputBeforeAction } from "../core/active-input.js";
import { downloadBlobFile } from "../core/download-file.js";
import { writeTextToSyncedFolder } from "../device-files/08-auto-update.js";
import { hniRequestPrint } from "./09-mobile-print.js";
import { mustEl } from "../core/dom.js";

/** @param {string} mode */
export function setHandoverShiftMode(mode) {
  setActiveHandoverShiftMode((mode === "ca1" || mode === "ca2") ? mode : "all");
  const m = ensureMonth();
  const d = m.days[activeHandoverDay];
  const times = (d && d.shiftTimes) ? d.shiftTimes : { ca1: "15:00", ca2: "22:00" };

  const timeInp = document.getElementById("hoTimeInput");
  const timeLbl = document.getElementById("lblHoTimeInput");
  const endNoteInp = document.getElementById("hoEndNoteInput");
  const defaultNotes = ["Cuối ca bàn giao", "Cuối ca 1 bàn giao", "Cuối ca 2 bàn giao", ""];

  if (activeHandoverShiftMode === "ca1") {
    if (timeInp) timeInp.value = times.ca1 || "15:00";
    if (timeLbl) timeLbl.textContent = "Giờ bàn giao Ca 1:";
    if (endNoteInp && defaultNotes.includes(endNoteInp.value.trim())) endNoteInp.value = "Cuối ca 1 bàn giao";
  } else if (activeHandoverShiftMode === "ca2") {
    if (timeInp) timeInp.value = times.ca2 || "22:00";
    if (timeLbl) timeLbl.textContent = "Giờ bàn giao Ca 2:";
    if (endNoteInp && defaultNotes.includes(endNoteInp.value.trim())) endNoteInp.value = "Cuối ca 2 bàn giao";
  } else {
    if (timeInp) timeInp.value = times.ca2 || "22:00";
    if (timeLbl) timeLbl.textContent = "Giờ bàn giao Ca 2 / Cuối ngày:";
    if (endNoteInp && defaultNotes.includes(endNoteInp.value.trim())) endNoteInp.value = "Cuối ca bàn giao";
  }

  updateHandoverModeButtons();
  renderHandoverStaffShiftPicker();
  renderHandoverPreview();
}
/** @param {number} dayNum */
export function openHandoverModal(dayNum) {
  if (blockIfStaffCloudAccount("In Biên bản bàn giao ca")) return;
  flushActiveInputBeforeAction();
  setActiveHandoverDay(dayNum);
  const m = ensureMonth();
  const d = m.days[dayNum];

  const sel = document.getElementById("hoManagerSelect");
  if (sel && !sel.value) sel.value = "Lê Ngọc Toán";

  if (!Array.isArray(d.staffShifts) || d.staffShifts.length !== 9) {
    d.staffShifts = Array(9).fill("ca2");
  }
  if (!d.shiftTimes) {
    d.shiftTimes = { ca1: "15:00", ca2: "22:00" };
  }

  mustEl("hoNoteInput").value = (!isStaffCloudAccount() && d && d.note) ? d.note : "";
  mustEl("chkAutoFillManager").checked = chkPrefGet("chkAutoFillManager", true);
  const chkEnd = document.getElementById("chkIncludeEndShift");
  if (chkEnd) chkEnd.checked = chkPrefGet("chkIncludeEndShift", true);

  // Mặc định mở ở Ca 1 nếu đang trước 17h và đã có NV Ca 1, ngược lại mở Cả ngày (Cuối ngày)
  const curHour = vnClockOf(Date.now()).h;
  const activeIdx = getHandoverActiveStaffIndices(dayNum);
  const hasCa1 = activeIdx.some(s => d.staffShifts[s] === "ca1");
  const initMode = (curHour < 17 && hasCa1) ? "ca1" : "all";
  setHandoverShiftMode(initMode);

  mustEl("handoverModal").classList.add("open");
}
export function closeHandoverModal() {
  document.body.classList.remove("printing-handover");
  mustEl("handoverModal").classList.remove("open");
}
export function printHandoverSheet() {
  closeFeatureMenu();
  closeDayActionMenus();
  document.body.classList.remove("printing-staff-slip");
  const mcm = document.getElementById("monthSettingsModal");
  if (mcm && mcm.classList.contains("open")) closeMonthSettingsModal();
  const spb = document.getElementById("staffPopupBackdrop");
  if (spb && spb.classList.contains("open")) closeStaffSettingsPopup();
  const sumb = document.getElementById("summaryPopupBackdrop");
  if (sumb && sumb.classList.contains("open")) closeSummaryPopup();
  const ssm = document.getElementById("staffSlipModal");
  if (ssm && ssm.classList.contains("open")) closeStaffSlipModal();
  closeChunkModal("reports", "closeBccsCcqModal", "bccsCcqModal");
  renderHandoverPreview();
  let styleEl = document.getElementById("dynamic-print-page-style");
  if (!styleEl) {
    styleEl = document.createElement("style");
    styleEl.id = "dynamic-print-page-style";
    document.head.appendChild(styleEl);
  }
  styleEl.textContent = "@media print { @page { size: A4 landscape; margin: 8mm; } }";
  document.body.classList.add("printing-handover");
  hniRequestPrint();
}
export function exportHandoverExcel() {
  const dayNum = activeHandoverDay;
  const { rows, endShiftRow, totalBM, totalDV, managerName, shiftLabel, receipt } = buildHandoverRowsData(dayNum);
  const dateTag = `${currentYear}-${String(currentMonth).padStart(2, "0")}-${String(dayNum).padStart(2, "0")}`;

  let dataRowsXml = rows.map(r => `
    <Row ss:Height="24">
      ${xmlCell(r.dateStr, "String", "C")}
      ${xmlCell(r.timeStr, "String", "C")}
      ${xmlCell(r.giver || "", "String", "C")}
      ${xmlCell(r.receiver || "", "String", "C")}
      ${xmlCell(r.bm, "Number", "N")}
      ${xmlCell(r.dv, "Number", "N")}
      ${xmlCell(r.note, "String", "L")}
    </Row>
  `).join("") + (endShiftRow ? `
    <Row ss:Height="24">
      ${xmlCell(endShiftRow.dateStr, "String", "C")}
      ${xmlCell(endShiftRow.timeStr, "String", "C")}
      ${xmlCell(endShiftRow.giver || "", "String", "TotL")}
      ${xmlCell(endShiftRow.receiver || "", "String", "TotL")}
      ${xmlCell(endShiftRow.bm, "Number", "TotN")}
      ${xmlCell(endShiftRow.dv, "Number", "TotN")}
      ${xmlCell(endShiftRow.note, "String", "L")}
    </Row>
  ` : "") + Array.from({ length: 2 }, () => `
    <Row ss:Height="34">
      ${xmlCell("", "String", "C")}${xmlCell("", "String", "C")}${xmlCell("", "String", "C")}${xmlCell("", "String", "C")}${xmlCell("", "String", "N")}${xmlCell("", "String", "N")}${xmlCell("", "String", "L")}
    </Row>
  `).join(""); // 2 dòng ghi tay (giống bản in)

  const xml = `<?xml version="1.0" encoding="UTF-8"?>
<?mso-application progid="Excel.Sheet"?>
<Workbook xmlns="urn:schemas-microsoft-com:office:spreadsheet" xmlns:ss="urn:schemas-microsoft-com:office:spreadsheet">
 <Styles>
  <Style ss:ID="Title"><Font ss:FontName="Times New Roman" ss:Size="14" ss:Bold="1"/><Alignment ss:Horizontal="Center"/></Style>
  <Style ss:ID="Sub"><Font ss:FontName="Times New Roman" ss:Size="11" ss:Italic="1"/><Alignment ss:Horizontal="Center"/></Style>
  <Style ss:ID="Top"><Font ss:FontName="Times New Roman" ss:Size="11" ss:Bold="1"/></Style>
  <Style ss:ID="TH"><Font ss:FontName="Times New Roman" ss:Size="11" ss:Bold="1"/><Alignment ss:Horizontal="Center" ss:Vertical="Center" ss:WrapText="1"/><Borders><Border ss:Position="Top" ss:LineStyle="Continuous" ss:Weight="1"/><Border ss:Position="Bottom" ss:LineStyle="Continuous" ss:Weight="1"/><Border ss:Position="Left" ss:LineStyle="Continuous" ss:Weight="1"/><Border ss:Position="Right" ss:LineStyle="Continuous" ss:Weight="1"/></Borders></Style>
  <Style ss:ID="THSub"><Font ss:FontName="Times New Roman" ss:Size="10" ss:Italic="1"/><Alignment ss:Horizontal="Center" ss:Vertical="Center"/><Borders><Border ss:Position="Top" ss:LineStyle="Continuous" ss:Weight="1"/><Border ss:Position="Bottom" ss:LineStyle="Continuous" ss:Weight="1"/><Border ss:Position="Left" ss:LineStyle="Continuous" ss:Weight="1"/><Border ss:Position="Right" ss:LineStyle="Continuous" ss:Weight="1"/></Borders></Style>
  <Style ss:ID="C"><Font ss:FontName="Times New Roman" ss:Size="11"/><Alignment ss:Horizontal="Center" ss:Vertical="Center"/><Borders><Border ss:Position="Top" ss:LineStyle="Continuous" ss:Weight="1"/><Border ss:Position="Bottom" ss:LineStyle="Continuous" ss:Weight="1"/><Border ss:Position="Left" ss:LineStyle="Continuous" ss:Weight="1"/><Border ss:Position="Right" ss:LineStyle="Continuous" ss:Weight="1"/></Borders></Style>
  <Style ss:ID="L"><Font ss:FontName="Times New Roman" ss:Size="11"/><Alignment ss:Horizontal="Left" ss:Vertical="Center" ss:WrapText="1"/><Borders><Border ss:Position="Top" ss:LineStyle="Continuous" ss:Weight="1"/><Border ss:Position="Bottom" ss:LineStyle="Continuous" ss:Weight="1"/><Border ss:Position="Left" ss:LineStyle="Continuous" ss:Weight="1"/><Border ss:Position="Right" ss:LineStyle="Continuous" ss:Weight="1"/></Borders></Style>
  <Style ss:ID="N"><Font ss:FontName="Times New Roman" ss:Size="11"/><NumberFormat ss:Format="#,##0"/><Alignment ss:Horizontal="Right" ss:Vertical="Center"/><Borders><Border ss:Position="Top" ss:LineStyle="Continuous" ss:Weight="1"/><Border ss:Position="Bottom" ss:LineStyle="Continuous" ss:Weight="1"/><Border ss:Position="Left" ss:LineStyle="Continuous" ss:Weight="1"/><Border ss:Position="Right" ss:LineStyle="Continuous" ss:Weight="1"/></Borders></Style>
  <Style ss:ID="TotL"><Font ss:FontName="Times New Roman" ss:Size="11" ss:Bold="1"/><Alignment ss:Horizontal="Center" ss:Vertical="Center"/><Borders><Border ss:Position="Top" ss:LineStyle="Continuous" ss:Weight="1"/><Border ss:Position="Bottom" ss:LineStyle="Continuous" ss:Weight="1"/><Border ss:Position="Left" ss:LineStyle="Continuous" ss:Weight="1"/><Border ss:Position="Right" ss:LineStyle="Continuous" ss:Weight="1"/></Borders></Style>
  <Style ss:ID="TotN"><Font ss:FontName="Times New Roman" ss:Size="11" ss:Bold="1"/><NumberFormat ss:Format="#,##0"/><Alignment ss:Horizontal="Right" ss:Vertical="Center"/><Borders><Border ss:Position="Top" ss:LineStyle="Continuous" ss:Weight="1"/><Border ss:Position="Bottom" ss:LineStyle="Continuous" ss:Weight="1"/><Border ss:Position="Left" ss:LineStyle="Continuous" ss:Weight="1"/><Border ss:Position="Right" ss:LineStyle="Continuous" ss:Weight="1"/></Borders></Style>
  <Style ss:ID="Sign"><Font ss:FontName="Times New Roman" ss:Size="11" ss:Bold="1"/><Alignment ss:Horizontal="Center"/></Style>
  <Style ss:ID="SignSub"><Font ss:FontName="Times New Roman" ss:Size="10" ss:Italic="1"/><Alignment ss:Horizontal="Center"/></Style>
 </Styles>
 <Worksheet ss:Name="Ban_Giao_Ca">
  <Table>
   <Column ss:Width="85"/>
   <Column ss:Width="55"/>
   <Column ss:Width="170"/>
   <Column ss:Width="170"/>
   <Column ss:Width="105"/>
   <Column ss:Width="105"/>
   <Column ss:Width="140"/>
   <Row><Cell ss:StyleID="Top"><Data ss:Type="String">TRUNG TÂM KINH DOANH THIẾT BỊ SỐ VIETTEL</Data></Cell></Row>
   <Row><Cell ss:StyleID="Top"><Data ss:Type="String">SIÊU THỊ: HNI23</Data></Cell></Row>
   <Row><Cell ss:MergeAcross="6" ss:StyleID="Title"><Data ss:Type="String">SỔ BÀN GIAO TIỀN MẶT</Data></Cell></Row>
   <Row><Cell ss:MergeAcross="6" ss:StyleID="Sub"><Data ss:Type="String">Ngày ${String(dayNum).padStart(2, "0")} Tháng ${String(currentMonth).padStart(2, "0")} Năm ${currentYear}${escXml(shiftLabel)}</Data></Cell></Row>
   <Row></Row>
   <Row ss:Height="24">
    <Cell ss:MergeDown="1" ss:StyleID="TH"><Data ss:Type="String">Ngày tháng</Data></Cell>
    <Cell ss:MergeDown="1" ss:StyleID="TH"><Data ss:Type="String">Giờ</Data></Cell>
    <Cell ss:StyleID="TH"><Data ss:Type="String">Bên giao</Data></Cell>
    <Cell ss:StyleID="TH"><Data ss:Type="String">Bên nhận</Data></Cell>
    <Cell ss:MergeAcross="1" ss:StyleID="TH"><Data ss:Type="String">Số tiền mặt kiểm kê và bàn giao</Data></Cell>
    <Cell ss:MergeDown="1" ss:StyleID="TH"><Data ss:Type="String">Ghi chú</Data></Cell>
   </Row>
   <Row ss:Height="20">
    <Cell ss:Index="3" ss:StyleID="THSub"><Data ss:Type="String">Ký, ghi rõ họ tên</Data></Cell>
    <Cell ss:StyleID="THSub"><Data ss:Type="String">Ký, ghi rõ họ tên</Data></Cell>
    <Cell ss:StyleID="TH"><Data ss:Type="String">Bán máy</Data></Cell>
    <Cell ss:StyleID="TH"><Data ss:Type="String">Dịch vụ</Data></Cell>
   </Row>
   ${dataRowsXml}
   <Row ss:Height="24">
    <Cell ss:MergeAcross="3" ss:StyleID="TotL"><Data ss:Type="String">Tổng</Data></Cell>
    ${xmlCell(totalBM, "Number", "TotN")}
    ${xmlCell(totalDV, "Number", "TotN")}
    <Cell ss:StyleID="TotL"><Data ss:Type="String"></Data></Cell>
   </Row>
   <Row></Row>
   <Row>
    <Cell ss:MergeAcross="2" ss:StyleID="Sign"><Data ss:Type="String">Kế toán</Data></Cell>
    <Cell ss:Index="6" ss:MergeAcross="1" ss:StyleID="Sign"><Data ss:Type="String">Quản lý</Data></Cell>
   </Row>
   <Row>
    <Cell ss:MergeAcross="2" ss:StyleID="SignSub"><Data ss:Type="String">(Ký ghi rõ họ tên)</Data></Cell>
    <Cell ss:Index="6" ss:MergeAcross="1" ss:StyleID="SignSub"><Data ss:Type="String">(Ký ghi rõ họ tên)</Data></Cell>
   </Row>
   <Row>${receipt ? `<Cell ss:Index="6" ss:MergeAcross="1" ss:StyleID="SignSub"><Data ss:Type="String">Đã nhận đủ tiền lúc ${escXml(receipt.time)} ngày ${String(dayNum).padStart(2, "0")}/${String(currentMonth).padStart(2, "0")}/${currentYear}</Data></Cell>` : ""}</Row>
   <Row></Row>
   <Row>
    <Cell ss:MergeAcross="2" ss:StyleID="Sign"><Data ss:Type="String">${escXml(managerName)}</Data></Cell>
    <Cell ss:Index="6" ss:MergeAcross="1" ss:StyleID="Sign"><Data ss:Type="String">${escXml(managerName)}</Data></Cell>
   </Row>
  </Table>
 </Worksheet>
</Workbook>`;

  const shiftTag = activeHandoverShiftMode === "ca1" ? "Ca1" : (activeHandoverShiftMode === "ca2" ? "Ca2" : "CuoiNgay");
  const fileName = `So_Ban_Giao_${shiftTag}_HNI23_${dateTag}.xls`;
  const content = "\uFEFF" + xml;
  if (syncedDirHandle) {
    writeTextToSyncedFolder(fileName, content)
      .then(() => uiAlert(`Đã xuất file Biên bản bàn giao ca vào thư mục [${syncedDirHandle?.name || ""}]:\n${fileName}`))
      .catch(() => downloadBlobFile(content, fileName, "application/vnd.ms-excel;charset=utf-8"));
  } else {
    downloadBlobFile(content, fileName, "application/vnd.ms-excel;charset=utf-8");
  }
}
export function printStaffSlipSheet() {
  if (!activeStaffSlipCtx) return;
  if (blockStaffSlipIfNotConfirmed()) return false;
  if (blockStaffSlipIfMissing()) return false; // V8.2.2
  const snapDay = activeStaffSlipCtx.dayNum;
  const snapSlot = activeStaffSlipCtx.staffIdx;
  let postPrintFn = null;
  if (typeof staffSlipAfterPrint === "function") {
    postPrintFn = staffSlipAfterPrint;
    setStaffSlipAfterPrint(null);
    setStaffSlipOnClose(null);
  } else if (
    isPinnedPersonalStaffAccount()
    && isStaffSlotSoftLocked(snapDay, snapSlot)
  ) {
    postPrintFn = () => {
      const nm = getDayStaffName(ensureMonth(), snapDay, snapSlot);
      try { if (activeStaffSlipCtx) closeStaffSlipModal(); } catch (e) { swallow(e, "01-staff-slip-print:511"); }
      autoSignOutPersonalStaffAfterPrint(nm);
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
    /** @type {number | null} */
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
    /** @param {number} delayMs */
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
  closeChunkModal("reports", "closeBccsCcqModal", "bccsCcqModal");
  let styleEl = document.getElementById("dynamic-print-page-style");
  if (!styleEl) {
    styleEl = document.createElement("style");
    styleEl.id = "dynamic-print-page-style";
    document.head.appendChild(styleEl);
  }
  styleEl.textContent = "@media print { @page { size: 210mm 148mm; margin: 0; } }";
  const stamp = formatSlipPrintStamp(new Date());
  document.querySelectorAll("#print-zone .mbx-stamp").forEach(el => { el.textContent = stamp; });
  const logosReady = prepareMbLogosForPrint();
  if (logosReady) return logosReady.then(() => hniRequestPrint());
  hniRequestPrint();
}
