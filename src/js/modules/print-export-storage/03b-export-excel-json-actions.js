// @chunk export
// Xuất Excel (.xls) và Xuất sao lưu JSON (tách từ 03-export-excel-json.js vào chunk-export).
import { debtChainLabel } from "../core/prev-month-cash.js";
import { getCloudNowMs } from "../core/cloud-clock.js";
import { requireStaffPwForCloud } from "../core/cloud-action-pw.js";
import { getMonthKey } from "../core/01-core-dialogs-state.js";
import { calcDay, ensureMonth } from "../core/02-month-day-calc.js";
import { swallow } from "../core/diag.js";
import { isStaffCloudAccount } from "../core/session-role.js";
import { getActiveStaffSelfEditIdx } from "../core/staff-self-edit.js";
import { uiAlert } from "../core/ui-dialogs.js";
import { showQuickToast } from "../core/ui-toast.js";
import { getDebtCarriedLabels } from "../core/merge-split.js";
import { BM_ROWS, DENOMS, DV_ROWS } from "../pure/app-constants.js";
import { SYNC_DATA_FILENAME } from "../pure/app-keys.js";
import { hasOwn, isValidMonthKey } from "../pure/data-sanitize.js";
import { getDayStaffName } from "../pure/day-staff.js";
import { getSplitStatusBanner } from "../pure/deposit-split.js";
import { vnDateParts } from "../pure/format-vn.js";
import { getVisibleStaffIndices } from "../core/staff-day-status.js";
import { getPendingCardAdjByStaff } from "../core/report-queries.js";
import { cloudLoadedMonths } from "../state/cloud-sync.js";
import { syncedDirHandle } from "../state/device-files.js";
import { cloudUser } from "../state/session.js";
import { blockIfStaffCloudAccount } from "../core/manager-guard.js";
import { markMonthBackedUp, monthHasLocalData, renderMonthBackupBanner } from "./00-export-core-helpers.js";
import { xmlCell } from "./03-export-excel-json.js";
import { buildFullSnapshot } from "../device-files/07-build-full-snapshot.js";
import { flushActiveInputBeforeAction } from "../core/active-input.js";
import { downloadBlobFile } from "../core/download-file.js";
import { writeTextToSyncedFolder } from "../device-files/08-auto-update.js";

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
  const auditCarriedMap = getDebtCarriedLabels();

  for (let i = 1; i <= 31; i++) {
    const c = calcDay(i);
    if (!c.meta.valid) continue;
    const d = m.days[i];
    const ckManual = (d.vals.ck_dv || []).reduce((a, b) => a + (Number(b) || 0), 0);
    const hasCkRep = !!(d.ckDvReport && typeof d.ckDvReport.total === "number");
    const ckRepTotal = hasCkRep ? (d.ckDvReport?.total || 0) : 0;
    const ckDiff = hasCkRep ? (ckManual - ckRepTotal) : 0;
    let spStatus = "";
    if (hasOwn(auditCarriedMap, String(i))) {
      spStatus = auditCarriedMap[String(i)];
    } else if (c.tongChot !== 0 || c.tongNopNV !== 0 || c.debtMerged) {
      spStatus = getSplitStatusBanner(c.diffSplitBM, c.diffSplitDV, c.remDenoms).cls === "ok" ? "Khớp" : "Lệch kê";
    }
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
    const pendCardArr = getPendingCardAdjByStaff(d);
    if (!isStExcel) {
      for (let s = 6; s <= 8; s++) {
        if (!visIdx.includes(s) && ((Number(pendCardArr[s]) || 0) !== 0 || (Number(c.bmCash[s]) || 0) !== 0)) visIdx.push(s);
      }
      visIdx.sort((a, b) => a - b);
    }
    /** @param {number[]} arr */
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
      rows += `<Row>${xmlCell("CÔNG NỢ CUỐI NGÀY","String","H")}${xmlCell("Trong ngày","String","H")}${xmlCell("N-1","String","H")}${xmlCell("N-2","String","H")}${xmlCell("Tổng công nợ","String","H")}${xmlCell("Đã nộp trong ngày","String","H")}</Row>`;
      rows += `<Row>${xmlCell("ERP (Bán máy)","String","H")}${xmlCell(c.tongBM,"Number","N")}${xmlCell(c.n1_erp,"Number","N")}${xmlCell(c.n2_erp,"Number","N")}${xmlCell(c.totalDebtERP,"Number","N")}${xmlCell(d.nopDay_ERP||0,"Number","N")}</Row>`;
      rows += `<Row>${xmlCell("DV 098","String","H")}${xmlCell(c.tongDV,"Number","N")}${xmlCell(c.n1_dv,"Number","N")}${xmlCell(c.n2_dv,"Number","N")}${xmlCell(c.totalDebtDV,"Number","N")}${xmlCell(d.nopDay_DV||0,"Number","N")}</Row>`;
      if (d.note && d.note.trim()) {
        rows += `<Row>${xmlCell("Ghi chú cuối ca (QL)","String","H")}${xmlCell(d.note,"String","Wrap")}</Row>`;
      }
      rows += `<Row></Row>`;
      rows += `<Row>${xmlCell(c.debtMerged ? `CHIA MỆNH GIÁ NỘP MB (gộp công nợ ngày ${debtChainLabel(c)})` : "CHIA MỆNH GIÁ NỘP MB","String","H")}${xmlCell("Tổng tờ thực tế","String","H")}${xmlCell("Tờ nộp BM","String","H")}${xmlCell("Tiền nộp BM","String","H")}${xmlCell("Tờ nộp DV","String","H")}${xmlCell("Tiền nộp DV","String","H")}${xmlCell("Còn lại","String","H")}</Row>`;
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
      .then(() => uiAlert(`Đã xuất Excel trực tiếp vào thư mục [${syncedDirHandle?.name || ""}]:\n${fileName}`))
      .catch(() => downloadBlobFile(content, fileName, "application/vnd.ms-excel;charset=utf-8"));
  } else {
    downloadBlobFile(content, fileName, "application/vnd.ms-excel;charset=utf-8");
  }
}

/** @param {boolean} fromCtrlS */
export function exportJSON(fromCtrlS) {
  if (blockIfStaffCloudAccount("Tải file sao lưu dự phòng (.json)")) return;
  requireStaffPwForCloud("Sao lưu dự phòng dữ liệu (.json)", () => {
    flushActiveInputBeforeAction();
    const snap = buildFullSnapshot(false);
    const content = JSON.stringify(snap, null, 2);
    const vn = vnDateParts(getCloudNowMs());
    const stamp = `${vn.year}${String(vn.month).padStart(2,"0")}${String(vn.day).padStart(2,"0")}_${String(vn.h).padStart(2,"0")}${String(vn.m).padStart(2,"0")}`;
    const fileName = `Sao_Luu_HNI23_${getMonthKey()}_${stamp}.json`;
    downloadBlobFile(content, fileName, "application/json;charset=utf-8");
    try {
      const curMk = getMonthKey();
      Object.keys((snap && snap.db) || {}).filter(k => isValidMonthKey(k) && k < curMk && monthHasLocalData(k)
        && (!cloudUser || cloudLoadedMonths.has(k))) // tháng chưa tải bản mới từ Cloud: file có thể thiếu số mới, chưa tính là đã sao lưu
        .forEach(k => markMonthBackedUp(k));
      renderMonthBackupBanner();
    } catch (e) { swallow(e, "03b-export-excel-json-actions:158"); }
    if (syncedDirHandle) {
      writeTextToSyncedFolder(SYNC_DATA_FILENAME, content).catch(() => {});
    }
    showQuickToast(fromCtrlS ? "💾 Đã lưu file sao lưu JSON (Ctrl + S)" : `💾 Đã xuất file sao lưu ${fileName}`);
  }, { alwaysPrompt: true });
}
