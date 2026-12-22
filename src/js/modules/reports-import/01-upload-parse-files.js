// @chunk reports
import { getMonthKey } from "../core/01-core-dialogs-state.js";
import { ensureMonth, isDayLocked } from "../core/02-month-day-calc.js";
import { swallow } from "../core/diag.js";
import { setHtml } from "../core/safe-html.js";
import { isStaffCloudAccount } from "../core/session-role.js";
import { getActiveStaffSelfEditIdx } from "../core/staff-self-edit.js";
import { uiAlert } from "../core/ui-dialogs.js";
import { escXml } from "../core/ui-toast.js";
import { flushActiveInputBeforeAction } from "../print-export-storage/07-folder-sync-portable.js";
import { SHARED_REPORT_TYPES } from "../pure/app-constants.js";
import { getDayStaffName } from "../pure/day-staff.js";
import { setUploadContext, uploadContext } from "../state/core.js";
import { reportAutoImportTimer, setReportAutoImportTimer } from "../state/reports-import.js";
import { managerPreviewStaffMode } from "../state/undo-auth-admin.js";
import { chkPrefGet } from "../undo-auth-admin/02-display-login-name.js";
import { ensureStaffIdentityVerifiedOnView, getStaffEditBlockReason } from "../undo-auth-admin/06-get-staff-edit-block-reason.js";
import { fmtSharedTime, isSharedReportFresh, SHARED_TYPE_LABEL } from "./00-reports-core-helpers.js";

// ==================== UPLOAD / PARSE 3 BÁO CÁO OFFLINE ====================

/** @param {number} day @param {string} type */
export function openUploadModal(day, type) {
  if (isStaffCloudAccount()) {
    const blk = getStaffEditBlockReason(day);
    if (blk) {
      if (blk.code === "unverified") ensureStaffIdentityVerifiedOnView();
      else uiAlert(blk.msg);
      return;
    }
  }
  flushActiveInputBeforeAction();
  if (isDayLocked(day)) {
    uiAlert(`Ngày ${day} đang khóa chỉnh sửa. Hãy bấm [🔓 Mở khóa để sửa] trước khi nạp báo cáo!`);
    return;
  }
  if (reportAutoImportTimer) { clearTimeout(reportAutoImportTimer); setReportAutoImportTimer(null); }
  setUploadContext({ day, type, fileName: "", fromFile: false, targetMk: getMonthKey() });
  /** @type {Record<string, string>} */
  const titles = {
    erp: "1. Nạp Báo cáo ERP (Bán máy → Hàng ERP)",
    card: "2. Nạp Báo cáo Thẻ (Tự lọc 12 Loại thẻ chuẩn ERP & tự ẩn mục chưa phát sinh)",
    bccs: "3. Nạp Báo cáo BCCS2 (Tự lọc 2 nhóm: CTV/ĐL làm dịch vụ & BankPlus)",
    ck_dv: "4. Nạp Báo cáo CK DV (Cộng tổng cột 'Ghi có' — Đối soát Chuyển khoản dịch vụ)"
  };
  /** @type {Record<string, string>} */
  const descs = {
    erp: "Chọn file .xlsx / .csv / .xls hoặc dán (Ctrl+C → Ctrl+V) bảng từ Excel/PDF. Tự động dò đúng cột [DOANH SỐ BÁN] và nhận diện theo Mã NV 6 số / Tên NV.",
    card: "Chọn file .xlsx / .csv / .xls hoặc dán bảng Báo cáo Thẻ (có cột Mã NV/Tên NV, Loại thẻ và Số tiền).",
    bccs: "Chọn trực tiếp file BCCS2 (.xlsx) hoặc dán toàn bộ bảng từ Excel. Hỗ trợ cấu trúc nhóm theo User (VD: 2200240005 | NVMAU01_HNI_NVBH_DLXNK - Nguyễn Văn A) và tự lấy đúng cột Tiền có VAT / Tổng tiền.",
    ck_dv: "Kéo thả hoặc chọn file Excel (.xlsx / .csv / .xls) Báo cáo chi tiết số dư tài khoản ngân hàng. Hệ thống TỰ CỘNG TỔNG từng dòng cột [Ghi có], tự động loại trừ mã bút toán nộp tiền tại quầy (TT...) và bỏ qua dòng TỔNG CỘNG ở cuối."
  };
  document.getElementById("modalTitle").textContent = titles[type];
  document.getElementById("modalDesc").textContent = descs[type];
  const pasteEl = document.getElementById("reportPasteArea");
  if (pasteEl) {
    pasteEl.value = "";
    if (!pasteEl.dataset.v12BoundInput) {
      pasteEl.dataset.v12BoundInput = "1";
      pasteEl.addEventListener("input", () => {
        if (uploadContext) {
          uploadContext.fromFile = false;
          uploadContext.fileName = "";
        }
      });
    }
  }
  document.getElementById("reportFileInput").value = "";
  document.getElementById("modalLog").textContent = "";
  const isStaff = isStaffCloudAccount();
  const pasteWrap = document.getElementById("reportPasteWrap");
  const staffNote = document.getElementById("uploadStaffFileOnlyNote");
  const manualBtn = document.getElementById("btnManualImportReport");
  const autoChk = document.getElementById("chkAutoImportOnFile");
  if (pasteWrap) pasteWrap.style.display = isStaff ? "none" : "block";
  if (staffNote) {
    staffNote.style.display = isStaff ? "block" : "none";
    if (managerPreviewStaffMode) {
      staffNote.style.background = "#fef3c7";
      staffNote.style.borderColor = "#f59e0b";
      staffNote.style.color = "#92400e";
      const mySbIdx = getActiveStaffSelfEditIdx(getMonthKey(), day);
      const mySbName = mySbIdx >= 0 ? getDayStaffName(ensureMonth(), day, mySbIdx) : "NV đang chọn";
      setHtml(staffNote, `🔬 <strong>Xem thử NV — ${escXml(mySbName)} (sandbox test):</strong> File nạp thử sẽ <strong>CHỈ cập nhật cột của ${escXml(mySbName)}</strong> và chỉ hiển thị tạm trên màn hình để test, KHÔNG lưu máy / KHÔNG đẩy Cloud!`);
    } else {
      staffNote.style.background = "#e0f2fe";
      staffNote.style.borderColor = "#7dd3fc";
      staffNote.style.color = "#0c4a6e";
      const myUploadIdx = getActiveStaffSelfEditIdx(getMonthKey(), day);
      const myUploadName = myUploadIdx >= 0 ? getDayStaffName(ensureMonth(), day, myUploadIdx) : "của bạn";
      const srObj = SHARED_REPORT_TYPES.includes(type) ? ensureMonth().days[day]?.sharedReports?.[type] : null;
      const freshSharedHtml = (srObj && srObj.text && isSharedReportFresh(srObj))
        ? `<div class="upload-fresh-shared-tip">
            <div>⚡ <strong>Đã có báo cáo ${escXml(SHARED_TYPE_LABEL[type] || type.toUpperCase())} chung</strong> (nạp lúc ${escXml(fmtSharedTime(srObj.uploadedAt))}${srObj.by ? ` bởi ${escXml(srObj.by)}` : ""})! Bạn nên lấy trực tiếp thay vì nạp lại file (chỉ nạp file mới nếu báo cáo chung thiếu hoặc sai):</div>
            <div class="u-mt-6px"><button type="button" class="btn-green btn-sm" data-act-click="closeUploadModal(); pullMySharedReports(${day}, ['${type}'])">⚡ Lấy dữ liệu ${escXml(SHARED_TYPE_LABEL[type] || type.toUpperCase())} của tôi ngay</button></div>
          </div>`
        : "";
      setHtml(staffNote, `${freshSharedHtml}🛡️ <strong>Chế độ Nhân viên (${escXml(myUploadName)}):</strong> File nạp lên sẽ <strong>CHỈ lấy &amp; cập nhật dữ liệu của riêng bạn (${escXml(myUploadName)})</strong>, tuyệt đối không ghi đè sang cột của nhân viên khác! (Chỉ nhận trực tiếp từ file Excel <code>.xlsx</code>, <code>.csv</code>, <code>.xls</code>).`);
    }
  }
  if (manualBtn) manualBtn.style.display = isStaff ? "none" : "inline-block";
  if (autoChk) {
    if (isStaff) { autoChk.checked = true; autoChk.disabled = true; }
    else { autoChk.disabled = false; autoChk.checked = chkPrefGet("chkAutoImportOnFile", true); }
  }
  resetReportDropZoneUI();
  const modalEl = document.getElementById("uploadModal");
  if (modalEl) {
    modalEl.dataset.targetMk = getMonthKey();
    modalEl.dataset.openSeq = String((parseInt(modalEl.dataset.openSeq || "0", 10) || 0) + 1);
    modalEl.classList.add("open");
  }
}
export function closeUploadModal() {
  if (reportAutoImportTimer) { clearTimeout(reportAutoImportTimer); setReportAutoImportTimer(null); }
  const modalEl = document.getElementById("uploadModal");
  if (modalEl) {
    modalEl.classList.remove("open");
    modalEl.dataset.openSeq = String((parseInt(modalEl.dataset.openSeq || "0", 10) || 0) + 1);
    modalEl.dataset.targetMk = "";
  }
}

// Pure-JS 100% offline XLSX reader (ZIP Central Directory + DecompressionStream)
/** @param {Uint8Array<any>} bytes */
export async function inflateRawBytes(bytes) {
  if (typeof DecompressionStream === "undefined") {
    throw new Error("Trình duyệt không hỗ trợ DecompressionStream. Hãy mở bằng Chrome/Edge bản mới hoặc dán trực tiếp từ Excel.");
  }
  const ds = new DecompressionStream("deflate-raw");
  const writer = ds.writable.getWriter();
  writer.write(bytes);
  writer.close();
  const res = await new Response(ds.readable).arrayBuffer();
  return new Uint8Array(res);
}

/** @param {ArrayBuffer} arrayBuffer */
export async function unzipXlsxEntries(arrayBuffer) {
  const view = new DataView(arrayBuffer);
  const bytes = new Uint8Array(arrayBuffer);
  // Find End of Central Directory (PK\x05\x06)
  let eocd = -1;
  for (let i = bytes.length - 22; i >= Math.max(0, bytes.length - 65558); i--) {
    if (view.getUint32(i, true) === 0x06054b50) { eocd = i; break; }
  }
  if (eocd < 0) throw new Error("File .xlsx không hợp lệ (không tìm thấy cấu trúc ZIP).");
  const cdCount = view.getUint16(eocd + 10, true);
  const cdOffset = view.getUint32(eocd + 16, true);
  const decoder = new TextDecoder("utf-8");
  /** @type {Record<string, any>} */
  const files = {};
  const cdByLowName = new Map();
  let pos = cdOffset;

  /** @param {{ lowName: string; method: number; compSize: number; localOffset: number }} entry */
  const inflateEntry = async (entry) => {
    if (!entry || entry.localOffset + 30 > bytes.length) return "";
    const lNameLen = view.getUint16(entry.localOffset + 26, true);
    const lExtraLen = view.getUint16(entry.localOffset + 28, true);
    const dataStart = entry.localOffset + 30 + lNameLen + lExtraLen;
    if (dataStart < 0 || dataStart + entry.compSize > bytes.length) return "";
    const compData = bytes.subarray(dataStart, dataStart + entry.compSize);
    const rawData = entry.method === 0 ? compData : await inflateRawBytes(compData);
    return decoder.decode(rawData);
  };

  for (let i = 0; i < cdCount; i++) {
    if (pos + 46 > bytes.length || view.getUint32(pos, true) !== 0x02014b50) break;
    const method = view.getUint16(pos + 10, true);
    const compSize = view.getUint32(pos + 20, true);
    const nameLen = view.getUint16(pos + 28, true);
    const extraLen = view.getUint16(pos + 30, true);
    const commentLen = view.getUint16(pos + 32, true);
    const localOffset = view.getUint32(pos + 42, true);
    const rawName = decoder.decode(bytes.subarray(pos + 46, pos + 46 + nameLen));
    const normName = rawName.replace(/\\/g, "/").replace(/^\/+/, "");
    pos += 46 + nameLen + extraLen + commentLen;

    const lowName = normName.toLowerCase();
    const entry = { lowName, method, compSize, localOffset };
    if (!cdByLowName.has(lowName)) cdByLowName.set(lowName, entry);

    if (
      lowName === "xl/sharedstrings.xml" ||
      lowName === "xl/styles.xml" ||
      lowName === "xl/workbook.xml" ||
      lowName === "xl/_rels/workbook.xml.rels" ||
      /^xl\/worksheets\/[^/]+\.xml$/i.test(lowName) ||
      /^xl\/sheet[^/]*\.xml$/i.test(lowName)
    ) {
      files[lowName] = await inflateEntry(entry);
    }
  }

  // Hỗ trợ worksheet đặt ở đường dẫn tùy biến được khai báo trong xl/_rels/workbook.xml.rels
  if (files["xl/_rels/workbook.xml.rels"]) {
    const relTagRe = /<(?:[a-z_][a-z0-9_.-]*:)?Relationship\b[^>]*>/gi;
    let rm;
    while ((rm = relTagRe.exec(files["xl/_rels/workbook.xml.rels"])) !== null) {
      const tag = rm[0];
      const tgtM = /\bTarget\s*=\s*["']([^"']+)["']/i.exec(tag);
      if (!tgtM) continue;
      if (/\bTargetMode\s*=\s*["']\s*external\s*["']/i.test(tag)) continue;
      const typeM = /\bType\s*=\s*["']([^"']+)["']/i.exec(tag);
      const relType = typeM ? typeM[1].toLowerCase().trim() : "";
      if (relType && !relType.endsWith("/worksheet") && !relType.endsWith("/sharedstrings") && !relType.endsWith("/styles")) continue;
      let t = String(tgtM[1] || "").trim().replace(/\\/g, "/");
      if (!t) continue;
      if (t.startsWith("/")) t = t.slice(1);
      else t = "xl/" + t;
      /** @type {string[]} */
      const segs = [];
      t.split("/").forEach(seg => {
        if (!seg || seg === ".") return;
        if (seg === "..") segs.pop();
        else segs.push(seg);
      });
      const lowTarget = segs.join("/").toLowerCase();
      if (lowTarget.endsWith(".xml") && !(lowTarget in files) && cdByLowName.has(lowTarget)) {
        files[lowTarget] = await inflateEntry(cdByLowName.get(lowTarget));
      }
    }
  }
  return files;
}

/** @param {string} ref */
export function colRefToIndex(ref) {
  const letters = (ref || "").replace(/\d+/g, "").toUpperCase();
  let n = 0;
  for (let i = 0; i < letters.length; i++) n = n * 26 + (letters.charCodeAt(i) - 64);
  return Math.max(0, n - 1);
}

// File .xlsx: đọc bảng liên kết của workbook để biết đường dẫn thật của sheet / sharedStrings / styles.
/** @param {HniXlsxRelsCtx} rlx */
export function parseXlsxWorkbookRels(rlx) {
  if (rlx.files["xl/_rels/workbook.xml.rels"]) {
    try {
      const relDoc = rlx.parser.parseFromString(rlx.files["xl/_rels/workbook.xml.rels"], "application/xml");
      const rels = rlx.xmlTags(relDoc, "Relationship");
      for (let i = 0; i < rels.length; i++) {
        const rEl = rels[i];
        const id = rEl.getAttribute("Id") || rEl.getAttribute("id") || "";
        const target = rlx.normalizeRelTarget(rEl.getAttribute("Target") || rEl.getAttribute("target") || "");
        const relType = String(rEl.getAttribute("Type") || rEl.getAttribute("type") || "").toLowerCase().trim();
        const tMode = String(rEl.getAttribute("TargetMode") || rEl.getAttribute("targetMode") || "").toLowerCase().trim();
        if (!target || tMode === "external") continue;
        if (relType.endsWith("/sharedstrings")) {
          if (!rlx.relSharedStringsPath && rlx.files[target]) rlx.relSharedStringsPath = target;
          continue;
        }
        if (relType.endsWith("/styles")) {
          if (!rlx.relStylesPath && rlx.files[target]) rlx.relStylesPath = target;
          continue;
        }
        if (relType && !relType.endsWith("/worksheet")) continue;
        if (id) {
          rlx.relMap.set(id, target);
          rlx.relWorksheetTargets.add(target);
        }
      }
    } catch (e) { swallow(e, "01-upload-parse-files:444"); }
  }
}

// File .xlsx: tìm các kiểu ô định dạng ngày tháng để đổi số serial Excel ra ngày.
/** @param {HniXlsxStylesCtx} stx */
export function parseXlsxDateStyles(stx) {
  if (stx.files[stx.stylesPath]) {
    try {
      const stDoc = stx.parser.parseFromString(stx.files[stx.stylesPath], "application/xml");
      const customDateFmtIds = new Set();
      const numFmts = stx.xmlTags(stDoc, "numFmt");
      for (let i = 0; i < numFmts.length; i++) {
        const fid = parseInt(numFmts[i].getAttribute("numFmtId") || "-1", 10);
        const rawCode = numFmts[i].getAttribute("formatCode") || "";
        if (stx.isCustomDateFormatCode(rawCode)) customDateFmtIds.add(fid);
      }
      const cellXfs = stx.xmlTags(stDoc, "cellXfs")[0];
      if (cellXfs) {
        const xfs = stx.xmlTags(cellXfs, "xf");
        for (let i = 0; i < xfs.length; i++) {
          const nid = parseInt(xfs[i].getAttribute("numFmtId") || "-1", 10);
          const isBuiltinDate = (nid >= 14 && nid <= 17) || nid === 22;
          if (isBuiltinDate || customDateFmtIds.has(nid)) {
            stx.dateStyleIndices.add(i);
          }
        }
      }
    } catch (e) { swallow(e, "01-upload-parse-files:471"); }
  }
}

// File .xlsx: đọc danh sách sheet theo đúng thứ tự tab (hiện trước, ẩn sau) và mốc ngày 1904.
/** @param {HniXlsxSheetsCtx} wbx */
export function parseXlsxWorkbookSheets(wbx) {
  if (wbx.files["xl/workbook.xml"]) {
    try {
      const wbDoc = wbx.parser.parseFromString(wbx.files["xl/workbook.xml"], "application/xml");
      const wbPr = wbx.xmlTags(wbDoc, "workbookPr")[0];
      const d1904Attr = wbPr ? String(wbPr.getAttribute("date1904") || "").toLowerCase() : "";
      wbx.isDate1904 = (d1904Attr === "1" || d1904Attr === "true");
      const shEls = wbx.xmlTags(wbDoc, "sheet");
      for (let i = 0; i < shEls.length; i++) {
        const shEl = shEls[i];
        let rId = "";
        if (typeof shEl.getAttributeNS === "function") {
          rId = shEl.getAttributeNS("http://schemas.openxmlformats.org/officeDocument/2006/relationships", "id") || "";
        }
        if (!rId) rId = shEl.getAttribute("r:id") || shEl.getAttribute("id") || "";
        if (!rId && shEl.attributes) {
          for (let ai = 0; ai < shEl.attributes.length; ai++) {
            const at = shEl.attributes[ai];
            if (at && (at.name === "r:id" || String(at.name || "").endsWith(":id"))) { rId = at.value || ""; break; }
          }
        }
        const target = wbx.relMap.get(rId);
        if (!target || !wbx.files[target]) continue;
        const st = String(shEl.getAttribute("state") || "").toLowerCase();
        if (st === "hidden" || st === "veryhidden") wbx.hiddenSheets.push(target);
        else wbx.visibleSheets.push(target);
      }
    } catch (e) { swallow(e, "01-upload-parse-files:503"); }
  }
}

export function resetReportDropZoneUI() {
  const dz = document.getElementById("reportDropZone");
  const ico = document.getElementById("reportDropIcon");
  const ttl = document.getElementById("reportDropTitle");
  const sub = document.getElementById("reportDropSub");
  if (dz) dz.classList.remove("is-dragover", "has-file");
  if (ico) ico.textContent = "📂";
  if (ttl) ttl.textContent = "Kéo thả file Excel (.xlsx, .xls, .csv) vào đây";
  if (sub) sub.textContent = "Hoặc bấm trực tiếp vào khung này để chọn file từ máy tính";
}
