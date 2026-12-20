import { SHARED_REPORT_TYPES } from "../pure/app-constants.js";
import { clearMgrTouchedStaffOverlays, fmtSharedTime, isSharedReportFresh, SHARED_TYPE_LABEL } from "./00-reports-core-helpers.js";
import { pullMySharedReports, readReportFileToText } from "./03-smart-import.js";
import { getMonthKey } from "../core/01-core-dialogs-state.js";
import { ensureMonth } from "../core/02-month-day-calc.js";
import { chkPrefGet } from "../undo-auth-admin/02-roles-login-session.js";
import { ensureStaffIdentityVerifiedOnView, getActiveStaffSelfEditIdx, getStaffEditBlockReason, isRealStaffAccount, isStaffCloudAccount } from "../undo-auth-admin/06-staff-code-unlock.js";
import { escXml } from "../core/ui-toast.js";
import { flushActiveInputBeforeAction } from "../print-export-storage/07-folder-sync-portable.js";
import { isDayLocked } from "../data-mutations/04-data-mutations.js";
import { getDayStaffName } from "../pure/day-staff.js";
import { managerPreviewStaffMode } from "../state/undo-auth-admin.js";
import { processUploadedReport } from "./08-report-parsers.js";
import { reportAutoImportTimer, setReportAutoImportTimer } from "../state/reports-import.js";
import { setUploadContext, uploadContext } from "../state/core.js";
import { setHtml } from "../core/safe-html.js";
import { uiAlert } from "../core/ui-dialogs.js";
import { swallow } from "../core/diag.js";

// ==================== UPLOAD / PARSE 3 BÁO CÁO OFFLINE ====================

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
  const titles = {
    erp: "1. Nạp Báo cáo ERP (Bán máy → Hàng ERP)",
    card: "2. Nạp Báo cáo Thẻ (Tự lọc 12 Loại thẻ chuẩn ERP & tự ẩn mục chưa phát sinh)",
    bccs: "3. Nạp Báo cáo BCCS2 (Tự lọc 2 nhóm: CTV/ĐL làm dịch vụ & BankPlus)",
    ck_dv: "4. Nạp Báo cáo CK DV (Cộng tổng cột 'Ghi có' — Đối soát Chuyển khoản dịch vụ)"
  };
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
            <div style="margin-top:6px;"><button type="button" class="btn-green btn-sm" data-act-click="closeUploadModal(); pullMySharedReports(${day}, ['${type}'])">⚡ Lấy dữ liệu ${escXml(SHARED_TYPE_LABEL[type] || type.toUpperCase())} của tôi ngay</button></div>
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
  const files = {};
  const cdByLowName = new Map();
  let pos = cdOffset;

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

export function colRefToIndex(ref) {
  const letters = (ref || "").replace(/\d+/g, "").toUpperCase();
  let n = 0;
  for (let i = 0; i < letters.length; i++) n = n * 26 + (letters.charCodeAt(i) - 64);
  return Math.max(0, n - 1);
}

export async function parseXlsxToTSV(arrayBuffer) {
  const files = await unzipXlsxEntries(arrayBuffer);
  const parser = new DOMParser();
  const xmlTags = (root, name) => {
    if (!root) return [];
    if (typeof root.getElementsByTagNameNS === "function") {
      const ns = root.getElementsByTagNameNS("*", name);
      if (ns && ns.length) return ns;
    }
    return root.getElementsByTagName(name);
  };

  // 0. Parse xl/_rels/workbook.xml.rels trước để lấy đường dẫn sharedStrings/styles/worksheets (kể cả khi đổi vị trí)
  const normalizeRelTarget = (target) => {
    let t = String(target || "").trim().replace(/\\/g, "/");
    if (!t) return "";
    if (t.startsWith("/")) t = t.slice(1);
    else t = "xl/" + t;
    const parts = [];
    t.split("/").forEach(seg => {
      if (!seg || seg === ".") return;
      if (seg === "..") parts.pop();
      else parts.push(seg);
    });
    return parts.join("/").toLowerCase();
  };
  const relMap = new Map();
  const relWorksheetTargets = new Set();
  let relSharedStringsPath = "";
  let relStylesPath = "";
  // Đọc workbook.xml.rels: đường dẫn sheet / sharedStrings / styles (ghi ngược 2 đường dẫn).
  const rlx = {
    files, normalizeRelTarget, parser, relMap, relWorksheetTargets, xmlTags,
    get relSharedStringsPath() { return relSharedStringsPath; }, set relSharedStringsPath(v) { relSharedStringsPath = v; },
    get relStylesPath() { return relStylesPath; }, set relStylesPath(v) { relStylesPath = v; },
  };
  parseXlsxWorkbookRels(rlx);

  // 1. Parse sharedStrings
  const sharedStringsPath = relSharedStringsPath || "xl/sharedstrings.xml";
  const shared = [];
  if (files[sharedStringsPath]) {
    const ssDoc = parser.parseFromString(files[sharedStringsPath], "application/xml");
    const sis = xmlTags(ssDoc, "si");
    for (let i = 0; i < sis.length; i++) {
      Array.from(xmlTags(sis[i], "rPh")).forEach(rp => {
        if (rp && rp.parentNode) rp.parentNode.removeChild(rp);
      });
      const ts = xmlTags(sis[i], "t");
      let txt = "";
      for (let j = 0; j < ts.length; j++) txt += ts[j].textContent || "";
      shared.push(txt);
    }
  }

  // 1b. Parse styles.xml để tự động chuyển số serial ngày Excel (loại trừ định dạng chỉ giờ/phút/giây)
  const isCustomDateFormatCode = (rawCode) => {
    const firstSec = String(rawCode || "").split(";")[0];
    let clean = firstSec
      .replace(/"[^"]*"/g, "")
      .replace(/\[[^\]]*\]/g, "")
      .replace(/\\./g, "")
      .replace(/(?:am\/pm|a\/p|\b(?:am|pm)\b)/gi, "");
    clean = clean.replace(/(s)\.0+/gi, "$1");
    if (/[#0?]/.test(clean)) return false;
    const stripped = clean.replace(/[^a-z]/gi, "");
    if (!stripped || /^(?:standard|general|text)$/i.test(stripped)) return false;
    if (/[a-z]/i.test(clean.replace(/[dmyhs]/gi, ""))) return false;
    if (/(?:^|[^a-z])(?:d{1,4}|y{2,4})(?:[^a-z]|$)|(?:dd|yy)/i.test(clean)) return true;
    return /m{3,5}/i.test(clean) && !/[hs]/i.test(clean);
  };
  const dateStyleIndices = new Set();
  const stylesPath = relStylesPath || "xl/styles.xml";
  // Đọc styles.xml: các kiểu ô là ngày tháng.
  const stx = {
    dateStyleIndices, files, isCustomDateFormatCode, parser, stylesPath, xmlTags,
  };
  parseXlsxDateStyles(stx);

  // 1c. Parse workbook.xml để lấy đúng thứ tự tab sheet & mốc năm 1904 nếu có

  let isDate1904 = false;
  const visibleSheets = [];
  const hiddenSheets = [];
  // Đọc workbook.xml: thứ tự sheet hiện/ẩn, mốc năm 1904 (ghi ngược isDate1904).
  const wbx = {
    files, hiddenSheets, parser, relMap, visibleSheets, xmlTags,
    get isDate1904() { return isDate1904; }, set isDate1904(v) { isDate1904 = v; },
  };
  parseXlsxWorkbookSheets(wbx);

  const formatExcelSerialDate = (serial) => {
    const rawN = Number(serial);
    if (!Number.isFinite(rawN) || rawN < 1) return null;
    const n = isDate1904 ? (rawN + 1462) : rawN;
    if (n < 20000 || n > 80000) return null;
    let utcDays = Math.floor(n) - 25569;
    const frac = n - Math.floor(n);
    const hasTime = frac > 0.0001;
    let totalMins = hasTime ? Math.round(frac * 1440) : 0;
    if (hasTime && totalMins >= 1440) {
      utcDays += Math.floor(totalMins / 1440);
      totalMins = totalMins % 1440;
    }
    const dt = new Date(utcDays * 86400 * 1000);
    if (isNaN(dt.getTime())) return null;
    const dd = String(dt.getUTCDate()).padStart(2, "0");
    const mm = String(dt.getUTCMonth() + 1).padStart(2, "0");
    const yyyy = dt.getUTCFullYear();
    if (hasTime) {
      const hh = String(Math.floor(totalMins / 60) % 24).padStart(2, "0");
      const mi = String(totalMins % 60).padStart(2, "0");
      return `${dd}/${mm}/${yyyy} ${hh}:${mi}`;
    }
    return `${dd}/${mm}/${yyyy}`;
  };

  // 2. Chọn worksheet đầu tiên theo đúng thứ tự trong workbook.xml (visible trước hidden, fallback theo số sheet2 < sheet10)
  const fallbackSheets = Object.keys(files)
    .filter(k => /^xl\/worksheets\/[^/]+\.xml$/i.test(k) || /^xl\/sheet[^/]*\.xml$/i.test(k) || relWorksheetTargets.has(k))
    .sort((a, b) => {
      const mA = a.match(/sheet(\d+)\.xml$/i);
      const mB = b.match(/sheet(\d+)\.xml$/i);
      if (mA && mB) return parseInt(mA[1], 10) - parseInt(mB[1], 10);
      if (mA) return -1;
      if (mB) return 1;
      return a < b ? -1 : (a > b ? 1 : 0);
    });
  const sheetNames = [];
  const seenSheets = new Set();
  [...visibleSheets, ...hiddenSheets, ...fallbackSheets].forEach(name => {
    if (name && files[name] && !seenSheets.has(name)) {
      seenSheets.add(name);
      sheetNames.push(name);
    }
  });
  if (!sheetNames.length) throw new Error("Không tìm thấy sheet dữ liệu trong file .xlsx");
  const shDoc = parser.parseFromString(files[sheetNames[0]], "application/xml");
  const rows = xmlTags(shDoc, "row");
  const outLines = [];

  for (let r = 0; r < rows.length; r++) {
    const cells = xmlTags(rows[r], "c");
    const rowArr = [];
    let nextCol = 0;
    for (let c = 0; c < cells.length; c++) {
      const cell = cells[c];
      const ref = cell.getAttribute("r");
      const colIdx = ref ? colRefToIndex(ref) : nextCol;
      nextCol = colIdx + 1;
      const t = cell.getAttribute("t");
      const sAttr = cell.getAttribute("s");
      let val = "";
      if (t === "s") {
        const vNode = xmlTags(cell, "v")[0];
        const idx = vNode ? parseInt(vNode.textContent, 10) : -1;
        val = idx >= 0 && idx < shared.length ? shared[idx] : "";
      } else if (t === "inlineStr") {
        Array.from(xmlTags(cell, "rPh")).forEach(rp => {
          if (rp && rp.parentNode) rp.parentNode.removeChild(rp);
        });
        const isNode = xmlTags(cell, "is")[0];
        if (isNode) {
          const ts = xmlTags(isNode, "t");
          if (ts && ts.length) {
            for (let j = 0; j < ts.length; j++) val += ts[j].textContent || "";
          } else {
            val = isNode.textContent || "";
          }
        }
      } else {
        const vNode = xmlTags(cell, "v")[0];
        val = vNode ? vNode.textContent : "";
        if (val && (!t || t === "n") && sAttr !== null && dateStyleIndices.has(parseInt(sAttr, 10))) {
          const dtTxt = formatExcelSerialDate(val);
          if (dtTxt) val = dtTxt;
        } else if (val && /^-?\d+(\.\d+)?[eE][+-]?\d+$/.test(val.trim())) {
          const numVal = Number(val.trim());
          if (!isNaN(numVal)) val = String(Math.round(numVal * 100) / 100);
        }
      }
      rowArr[colIdx] = String(val).replace(/[\r\n\t]+/g, " ").trim();
    }
    if (rowArr.some(v => v)) {
      for (let i = 0; i < rowArr.length; i++) if (rowArr[i] === undefined) rowArr[i] = "";
      outLines.push(rowArr.join("\t"));
    }
  }
  return outLines.join("\n");
}

// File .xlsx: đọc bảng liên kết của workbook để biết đường dẫn thật của sheet / sharedStrings / styles.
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

export function parseSpreadsheetMLToTSV(xmlText) {
  const parser = new DOMParser();
  const doc = parser.parseFromString(xmlText, "application/xml");
  const xmlTags = (root, name) => {
    if (!root) return [];
    if (typeof root.getElementsByTagNameNS === "function") {
      const ns = root.getElementsByTagNameNS("*", name);
      if (ns && ns.length) return ns;
    }
    return root.getElementsByTagName(name);
  };
  const xmlAttr = (el, localName) => {
    if (!el) return null;
    const ssVal = typeof el.getAttribute === "function" ? el.getAttribute("ss:" + localName) : null;
    if (ssVal !== null && ssVal !== undefined && ssVal !== "") return ssVal;
    const plainVal = typeof el.getAttribute === "function" ? el.getAttribute(localName) : null;
    if (plainVal !== null && plainVal !== undefined && plainVal !== "") return plainVal;
    const lo = String(localName || "").toLowerCase();
    const suffix = ":" + lo;
    if (el.attributes) {
      for (let ai = 0; ai < el.attributes.length; ai++) {
        const at = el.attributes[ai];
        const nm = String((at && at.name) || "").toLowerCase();
        if (nm === lo || nm.endsWith(suffix)) return at.value;
      }
    }
    return null;
  };
  const localTagName = (el) => String((el && (el.localName || (el.tagName ? el.tagName.split(":").pop() : ""))) || "").toLowerCase();
  const rows = xmlTags(doc, "Row");
  const outLines = [];
  for (let r = 0; r < rows.length; r++) {
    const cells = xmlTags(rows[r], "Cell");
    const rowArr = [];
    let colPos = 0;
    for (let c = 0; c < cells.length; c++) {
      const cell = cells[c];
      const idxAttr = xmlAttr(cell, "Index");
      if (idxAttr) {
        const target = parseInt(idxAttr, 10) - 1;
        if (target >= 0) colPos = target;
      }
      const directChildren = Array.from(cell.childNodes || []);
      const dataNode = directChildren.find(ch => ch && ch.nodeType === 1 && localTagName(ch) === "data")
        || Array.from(xmlTags(cell, "Data")).find(d => d && d.parentNode === cell)
        || null;
      const val = dataNode
        ? (dataNode.textContent || "")
        : directChildren.filter(ch => ch && ch.nodeType === 3).map(ch => ch.data ?? ch.textContent ?? "").join("");
      rowArr[colPos] = String(val).replace(/[\r\n\t]+/g, " ").trim();
      const mergeAttr = xmlAttr(cell, "MergeAcross");
      const mergeAcross = mergeAttr ? parseInt(mergeAttr, 10) : 0;
      colPos += 1 + (Number.isFinite(mergeAcross) && mergeAcross > 0 ? mergeAcross : 0);
    }
    if (rowArr.some(v => v)) {
      for (let i = 0; i < rowArr.length; i++) if (rowArr[i] === undefined) rowArr[i] = "";
      outLines.push(rowArr.join("\t"));
    }
  }
  return outLines.join("\n");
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

export async function processReportFileObject(file, forceAutoImport) {
  if (!file) return false;
  const logEl = document.getElementById("modalLog");
  const dz = document.getElementById("reportDropZone");
  const ico = document.getElementById("reportDropIcon");
  const ttl = document.getElementById("reportDropTitle");
  const sub = document.getElementById("reportDropSub");
  const name = file.name || "file";
  const lowerName = name.toLowerCase();

  if (lowerName.endsWith(".json")) {
    if (logEl) {
      logEl.style.color = "#b91c1c";
      logEl.textContent = "⚠️ Đây là file sao lưu (.json). Để khôi phục, hãy vào [🛠️ Tính năng → Khôi phục dữ liệu (.json)]!";
    }
    return false;
  }

  const modalEl = document.getElementById("uploadModal");
  const wasOpen = !!(modalEl && modalEl.classList.contains("open"));
  const openSeq = (modalEl && modalEl.dataset.openSeq) || "";
  const targetMk = (uploadContext && uploadContext.targetMk) || (modalEl && modalEl.dataset.targetMk) || getMonthKey();
  const isStale = () => getMonthKey() !== targetMk
    || (wasOpen && (!modalEl || !modalEl.classList.contains("open") || modalEl.dataset.openSeq !== openSeq));
  if (isStale()) return false;

  uploadContext.fileName = name;
  if (logEl) {
    logEl.style.color = "#1d4ed8";
    logEl.textContent = `⏳ Đang đọc file [${name}]...`;
  }

  try {
    const text = await readReportFileToText(file);
    if (isStale()) return false;
    uploadContext.fromFile = true;
    document.getElementById("reportPasteArea").value = text;
    const lineCount = text.split(/\r\n?|\n/).filter(l => l.trim()).length;
    if (dz) dz.classList.add("has-file");
    if (ico) ico.textContent = "✅";
    if (ttl) ttl.textContent = `Đã nhận file: ${name}`;
    if (sub) sub.textContent = `${lineCount} dòng dữ liệu • Kéo thả file khác để thay thế`;
    if (logEl) {
      logEl.style.color = "#15803d";
      logEl.textContent = `✅ Đã đọc xong file: ${name} (${lineCount} dòng).`;
    }

    if (reportAutoImportTimer) { clearTimeout(reportAutoImportTimer); setReportAutoImportTimer(null); }
    const chkAuto = document.getElementById("chkAutoImportOnFile");
    const shouldAuto = (forceAutoImport === true) || !!(chkAuto && chkAuto.checked);
    if (shouldAuto && text.trim()) {
      setReportAutoImportTimer(setTimeout(() => {
        setReportAutoImportTimer(null);
        if (isStale()) return;
        processUploadedReport();
      }, 60));
    }
    return true;
  } catch (err) {
    if (isStale()) return false;
    if (dz) dz.classList.remove("has-file");
    if (ico) ico.textContent = "⚠️";
    if (ttl) ttl.textContent = `Không đọc được file: ${name}`;
    if (sub) sub.textContent = "Kiểm tra lại định dạng hoặc copy-paste trực tiếp từ Excel";
    if (logEl) {
      logEl.style.color = "#b91c1c";
      logEl.textContent = "✖ Lỗi đọc file: " + (err ? err.message : err);
    }
    return false;
  }
}

export const HD098_STYLES_XML = "<?xml version=\"1.0\" encoding=\"UTF-8\" standalone=\"yes\"?>\n<styleSheet xmlns=\"http://schemas.openxmlformats.org/spreadsheetml/2006/main\" xmlns:mc=\"http://schemas.openxmlformats.org/markup-compatibility/2006\" mc:Ignorable=\"x14ac x16r2\" xmlns:x14ac=\"http://schemas.microsoft.com/office/spreadsheetml/2009/9/ac\" xmlns:x16r2=\"http://schemas.microsoft.com/office/spreadsheetml/2015/02/main\"><numFmts count=\"1\"><numFmt numFmtId=\"164\" formatCode=\"&quot;&quot;#,##0\"/></numFmts><fonts count=\"9\" x14ac:knownFonts=\"1\"><font><sz val=\"11\"/><color theme=\"1\"/><name val=\"Calibri\"/><family val=\"2\"/><scheme val=\"minor\"/></font><font><sz val=\"14\"/><name val=\"Arial\"/><family val=\"2\"/></font><font><sz val=\"10\"/><color rgb=\"FF000000\"/><name val=\"Arial\"/><family val=\"2\"/></font><font><sz val=\"10\"/><color rgb=\"FF000000\"/><name val=\"Arial\"/><family val=\"2\"/></font><font><sz val=\"11\"/><color theme=\"1\"/><name val=\"Calibri\"/><family val=\"2\"/><scheme val=\"minor\"/></font><font><b/><sz val=\"11\"/><color theme=\"1\"/><name val=\"Calibri\"/><family val=\"2\"/><scheme val=\"minor\"/></font><font><sz val=\"10\"/><color rgb=\"FF000000\"/><name val=\"Arial\"/><family val=\"2\"/></font><font><sz val=\"11\"/><color indexed=\"8\"/><name val=\"Calibri\"/><family val=\"2\"/><scheme val=\"minor\"/></font><font><sz val=\"10\"/><color rgb=\"FF000000\"/><name val=\"Arial\"/></font></fonts><fills count=\"7\"><fill><patternFill patternType=\"none\"/></fill><fill><patternFill patternType=\"gray125\"/></fill><fill><patternFill patternType=\"solid\"><fgColor rgb=\"FFFFFF00\"/><bgColor indexed=\"64\"/></patternFill></fill><fill><patternFill patternType=\"solid\"><fgColor theme=\"6\" tint=\"0.39997558519241921\"/><bgColor indexed=\"64\"/></patternFill></fill><fill><patternFill patternType=\"solid\"><fgColor rgb=\"FFFF0000\"/><bgColor indexed=\"64\"/></patternFill></fill><fill><patternFill patternType=\"solid\"><fgColor rgb=\"FF92D050\"/><bgColor indexed=\"64\"/></patternFill></fill><fill><patternFill patternType=\"solid\"><fgColor rgb=\"FFFFC000\"/><bgColor indexed=\"64\"/></patternFill></fill></fills><borders count=\"6\"><border><left/><right/><top/><bottom/><diagonal/></border><border><left style=\"thin\"><color auto=\"1\"/></left><right/><top style=\"thin\"><color auto=\"1\"/></top><bottom style=\"thin\"><color auto=\"1\"/></bottom><diagonal/></border><border><left style=\"thin\"><color rgb=\"FF808080\"/></left><right style=\"thin\"><color rgb=\"FF808080\"/></right><top style=\"thin\"><color rgb=\"FF808080\"/></top><bottom style=\"thin\"><color rgb=\"FF808080\"/></bottom><diagonal/></border><border><left style=\"thin\"><color indexed=\"64\"/></left><right style=\"thin\"><color indexed=\"64\"/></right><top style=\"thin\"><color indexed=\"64\"/></top><bottom style=\"thin\"><color indexed=\"64\"/></bottom><diagonal/></border><border><left/><right/><top/><bottom style=\"thin\"><color indexed=\"64\"/></bottom><diagonal/></border><border><left style=\"thin\"><color indexed=\"64\"/></left><right style=\"thin\"><color indexed=\"64\"/></right><top/><bottom/><diagonal/></border></borders><cellStyleXfs count=\"3\"><xf numFmtId=\"0\" fontId=\"0\" fillId=\"0\" borderId=\"0\"/><xf numFmtId=\"9\" fontId=\"4\" fillId=\"0\" borderId=\"0\" applyFont=\"0\" applyFill=\"0\" applyBorder=\"0\" applyAlignment=\"0\" applyProtection=\"0\"/><xf numFmtId=\"0\" fontId=\"7\" fillId=\"0\" borderId=\"0\"/></cellStyleXfs><cellXfs count=\"19\"><xf numFmtId=\"0\" fontId=\"0\" fillId=\"0\" borderId=\"0\" xfId=\"0\"/><xf numFmtId=\"0\" fontId=\"1\" fillId=\"2\" borderId=\"1\" xfId=\"0\" applyFont=\"1\" applyFill=\"1\" applyBorder=\"1\" applyAlignment=\"1\"><alignment horizontal=\"center\" vertical=\"center\" wrapText=\"1\"/></xf><xf numFmtId=\"0\" fontId=\"0\" fillId=\"0\" borderId=\"0\" xfId=\"0\" applyAlignment=\"1\"/><xf numFmtId=\"0\" fontId=\"0\" fillId=\"2\" borderId=\"3\" xfId=\"0\" applyFill=\"1\" applyBorder=\"1\"/><xf numFmtId=\"0\" fontId=\"5\" fillId=\"3\" borderId=\"3\" xfId=\"0\" applyFont=\"1\" applyFill=\"1\" applyBorder=\"1\"/><xf numFmtId=\"14\" fontId=\"0\" fillId=\"0\" borderId=\"4\" xfId=\"0\" applyNumberFormat=\"1\" applyBorder=\"1\" applyAlignment=\"1\"/><xf numFmtId=\"9\" fontId=\"0\" fillId=\"2\" borderId=\"3\" xfId=\"1\" applyFont=\"1\" applyFill=\"1\" applyBorder=\"1\"/><xf numFmtId=\"0\" fontId=\"1\" fillId=\"2\" borderId=\"1\" xfId=\"0\" applyFont=\"1\" applyFill=\"1\" applyBorder=\"1\" applyAlignment=\"1\"><alignment vertical=\"center\" wrapText=\"1\"/></xf><xf numFmtId=\"0\" fontId=\"1\" fillId=\"4\" borderId=\"1\" xfId=\"0\" applyFont=\"1\" applyFill=\"1\" applyBorder=\"1\" applyAlignment=\"1\"><alignment horizontal=\"center\" vertical=\"center\" wrapText=\"1\"/></xf><xf numFmtId=\"164\" fontId=\"3\" fillId=\"5\" borderId=\"2\" xfId=\"0\" applyNumberFormat=\"1\" applyFont=\"1\" applyFill=\"1\" applyBorder=\"1\" applyAlignment=\"1\"><alignment horizontal=\"right\"/></xf><xf numFmtId=\"164\" fontId=\"6\" fillId=\"5\" borderId=\"2\" xfId=\"0\" applyNumberFormat=\"1\" applyFont=\"1\" applyFill=\"1\" applyBorder=\"1\" applyAlignment=\"1\"><alignment horizontal=\"right\"/></xf><xf numFmtId=\"164\" fontId=\"2\" fillId=\"5\" borderId=\"2\" xfId=\"0\" applyNumberFormat=\"1\" applyFont=\"1\" applyFill=\"1\" applyBorder=\"1\" applyAlignment=\"1\"><alignment horizontal=\"right\"/></xf><xf numFmtId=\"0\" fontId=\"0\" fillId=\"2\" borderId=\"5\" xfId=\"0\" applyFill=\"1\" applyBorder=\"1\"/><xf numFmtId=\"0\" fontId=\"0\" fillId=\"6\" borderId=\"3\" xfId=\"0\" applyFill=\"1\" applyBorder=\"1\"/><xf numFmtId=\"9\" fontId=\"0\" fillId=\"6\" borderId=\"3\" xfId=\"1\" applyFont=\"1\" applyFill=\"1\" applyBorder=\"1\"/><xf numFmtId=\"0\" fontId=\"0\" fillId=\"6\" borderId=\"0\" xfId=\"0\" applyFill=\"1\"/><xf numFmtId=\"164\" fontId=\"8\" fillId=\"0\" borderId=\"2\" xfId=\"0\" applyNumberFormat=\"1\" applyFont=\"1\" applyBorder=\"1\" applyAlignment=\"1\"><alignment horizontal=\"right\"/></xf><xf numFmtId=\"0\" fontId=\"8\" fillId=\"0\" borderId=\"2\" xfId=\"0\" applyFont=\"1\" applyBorder=\"1\" applyAlignment=\"1\"><alignment horizontal=\"left\"/></xf><xf numFmtId=\"0\" fontId=\"5\" fillId=\"0\" borderId=\"4\" xfId=\"0\" applyFont=\"1\" applyBorder=\"1\" applyAlignment=\"1\"><alignment horizontal=\"right\"/></xf></cellXfs><cellStyles count=\"3\"><cellStyle name=\"Normal\" xfId=\"0\" builtinId=\"0\"/><cellStyle name=\"Normal 2\" xfId=\"2\"/><cellStyle name=\"Percent\" xfId=\"1\" builtinId=\"5\"/></cellStyles><dxfs count=\"1\"><dxf><font><color rgb=\"FF9C0006\"/></font><fill><patternFill><bgColor rgb=\"FFFFC7CE\"/></patternFill></fill></dxf></dxfs><tableStyles count=\"0\" defaultTableStyle=\"TableStyleMedium2\" defaultPivotStyle=\"PivotStyleLight16\"/><extLst><ext uri=\"{EB79DEF2-80B8-43e5-95BD-54CBDDF9020C}\" xmlns:x14=\"http://schemas.microsoft.com/office/spreadsheetml/2009/9/main\"><x14:slicerStyles defaultSlicerStyle=\"SlicerStyleLight1\"/></ext><ext uri=\"{9260A510-F301-46a8-8635-F512D64BE5F5}\" xmlns:x15=\"http://schemas.microsoft.com/office/spreadsheetml/2010/11/main\"><x15:timelineStyles defaultTimelineStyle=\"TimeSlicerStyleLight1\"/></ext></extLst></styleSheet>";
