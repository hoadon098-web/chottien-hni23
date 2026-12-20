// Phần 2 của 01-upload-parse-files.js (V22.0: tách để mỗi file dưới 450 dòng code). File này chỉ import từ file gốc, file gốc không import ngược lại.
import { readReportFileToText } from "../core/ports.js";
import { getMonthKey } from "../core/01-core-dialogs-state.js";
import { processUploadedReport } from "./08-report-parsers.js";
import { reportAutoImportTimer, setReportAutoImportTimer } from "../state/reports-import.js";
import { uploadContext } from "../state/core.js";
import { colRefToIndex, parseXlsxDateStyles, parseXlsxWorkbookRels, parseXlsxWorkbookSheets, unzipXlsxEntries } from "./01-upload-parse-files.js";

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
