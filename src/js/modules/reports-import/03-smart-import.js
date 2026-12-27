// @chunk reports
import { isDayLocked } from "../core/02-month-day-calc.js";
import { isStaffCloudAccount } from "../core/session-role.js";
import { uiAlert } from "../core/ui-dialogs.js";
import { escXml } from "../core/ui-toast.js";
import { CARD_RULES } from "../pure/app-constants.js";
import { containsWholeWord, normalizeStr, scanDelimitedQuotes, splitReportLine, stripAccentsVN } from "../pure/report-text.js";
import { currentMonth, currentYear } from "../state/core.js";
import { setSmartUploadTargetDay } from "../state/reports-import.js";
import { openV751Modal } from "../core/dyn-modal.js";
import { ensureStaffIdentityVerifiedOnView } from "../session/06-get-staff-edit-block-reason.js";
import { getStaffEditBlockReason } from "../core/edit-guards.js";
import { parseSpreadsheetMLToTSV, parseXlsxToTSV } from "./01-upload-parse-files-p2.js";

// ==================== NẠP TỰ ĐỘNG ĐA FILE 1 CHẠM (TỰ NHẬN DIỆN 4 LOẠI BÁO CÁO) ====================

/** @param {number} dayNum */
export function triggerSmartMultiUpload(dayNum) {
  if (isStaffCloudAccount()) {
    const blk = getStaffEditBlockReason(dayNum);
    if (blk) {
      if (blk.code === "unverified") ensureStaffIdentityVerifiedOnView();
      else uiAlert(blk.msg);
      return;
    }
  }
  if (isDayLocked(dayNum)) {
    uiAlert(`Ngày ${dayNum} đang khóa chỉnh sửa. Hãy bấm [🔓 Mở khóa để sửa] trước khi nạp báo cáo!`);
    return;
  }
  setSmartUploadTargetDay(dayNum);
  const inp = document.getElementById("smartMultiFileInput");
  if (inp) {
    inp.value = "";
    inp.click();
  }
}

/** @param {string} str */
export function flattenQuotedCsvNewlines(str) {
  const s = String(str || "").replace(/\r\n?/g, "\n");
  if (!s.includes('"')) return s;
  const qCheck = scanDelimitedQuotes(s, ",", false, true);
  const useLeadingSpace = !qCheck.unclosed && !qCheck.badClose;
  let out = "", inQ = false, atFieldStart = true;
  for (let i = 0; i < s.length; i++) {
    const ch = s[i];
    if (inQ) {
      if (ch === '"') {
        if (s[i + 1] === '"') { out += '""'; i++; }
        else { inQ = false; atFieldStart = false; out += ch; }
      } else if (ch === "\\" && s[i + 1] === '"') {
        let j = i + 2;
        while (j < s.length && s[j] === " ") j++;
        const after = s[j];
        const isBoundary = after === undefined || after === "," || after === ";" || after === "\t" || after === "\n";
        if (!isBoundary) { out += '\\"'; i++; }
        else out += ch;
      } else if (ch === "\n") {
        out += " ";
      } else {
        out += ch;
      }
    } else {
      if (ch === '"') {
        if (atFieldStart) { inQ = true; atFieldStart = false; }
        out += ch;
      } else if (ch === "\n" || ch === "," || ch === ";" || ch === "\t") {
        atFieldStart = true;
        out += ch;
      } else if (useLeadingSpace && ch === " ") {
        out += ch;
      } else {
        atFieldStart = false;
        out += ch;
      }
    }
  }
  return out;
}

/** @param {File} file */
export async function readReportFileToText(file) {
  const name = file.name || "file";
  const lowerName = name.toLowerCase();
  const buf = await file.arrayBuffer();
  const headBytes = new Uint8Array(buf.slice(0, 4));
  const isZipMagic = (headBytes.length >= 2 && headBytes[0] === 0x50 && headBytes[1] === 0x4B);
  const isOle2Magic = (headBytes.length >= 4 && headBytes[0] === 0xD0 && headBytes[1] === 0xCF && headBytes[2] === 0x11 && headBytes[3] === 0xE0);

  if (isZipMagic || lowerName.endsWith(".xlsx")) {
    if (!isZipMagic && isOle2Magic) {
      throw new Error("Định dạng .xls nhị phân cũ (hãy lưu sang .xlsx)");
    }
    return await parseXlsxToTSV(buf);
  }
  if (isOle2Magic) {
    throw new Error("Định dạng .xls nhị phân cũ (hãy lưu sang .xlsx)");
  }
  let encoding = "utf-8";
  if (headBytes.length >= 2 && headBytes[0] === 0xFF && headBytes[1] === 0xFE) encoding = "utf-16le";
  else if (headBytes.length >= 2 && headBytes[0] === 0xFE && headBytes[1] === 0xFF) encoding = "utf-16be";
  let text = new TextDecoder(encoding).decode(buf).replace(/^\uFEFF/, "");
  if (/<(?:[a-z0-9_]+:)?Workbook[\s>]/i.test(text) && /<(?:[a-z0-9_]+:)?Row[\s>]/i.test(text)) {
    text = parseSpreadsheetMLToTSV(text);
  } else if (/<table[\s>]/i.test(text) || /<tr[\s>]/i.test(text)) {
    const doc = new DOMParser().parseFromString(text, "text/html");
    const rows = Array.from(doc.querySelectorAll("tr")).map(tr =>
      Array.from(tr.querySelectorAll("th,td")).map(td => td.textContent.trim().replace(/\s+/g, " ")).join("\t")
    );
    text = rows.join("\n");
  } else {
    const docCheck = text.includes('"') ? scanDelimitedQuotes(text, ",", false, true) : null;
    const docAllowLeadSp = !!(docCheck && !docCheck.unclosed && !docCheck.badClose);
    const topNonEmpty = text.split(/\r\n?|\n/).filter(l => l.trim()).slice(0, 25);
    let unquotedTabLines = 0, unquotedCommaLines = 0, unquotedSemiLines = 0;
    for (const l of topNonEmpty) {
      const ti = scanDelimitedQuotes(l, "\t", false, docAllowLeadSp);
      const ci = scanDelimitedQuotes(l, ",", false, docAllowLeadSp);
      const si = scanDelimitedQuotes(l, ";", false, docAllowLeadSp);
      if (ci.count > 0) unquotedCommaLines++;
      if (si.count > 0) unquotedSemiLines++;
      if (ti.count > 0 || (l.includes("\t") && ci.count === 0 && si.count === 0)) {
        unquotedTabLines++;
      }
    }
    let isTabDelimited = lowerName.endsWith(".tsv") || lowerName.endsWith(".tab");
    if (!isTabDelimited && unquotedTabLines >= 2) {
      const docTab = scanDelimitedQuotes(text, "\t", false, docAllowLeadSp);
      const docComma = scanDelimitedQuotes(text, ",", false, docAllowLeadSp);
      const docSemi = scanDelimitedQuotes(text, ";", false, docAllowLeadSp);
      const maxCsvDelims = Math.max(docComma.count, docSemi.count);
      const zeroUnquotedTabsCsv = docTab.count === 0 && maxCsvDelims > 0;
      const looksLikeMultilineCsv = !docTab.unclosed && !docTab.hasCrossLineBadClose && maxCsvDelims > docTab.count && (
        docTab.cleanQuotedNewlines > 0 || (docTab.quotedNewlines > 0 && !docTab.badClose)
      );
      isTabDelimited = !(zeroUnquotedTabsCsv || looksLikeMultilineCsv);
    }
    text = isTabDelimited ? text.replace(/\r\n?/g, "\n") : flattenQuotedCsvNewlines(text);
  }
  return text;
}

/** @param {string[]} lines @param {string} fileName */
export function autoDetectReportType(lines, fileName) {
  const sample = (lines || []).slice(0, 60);
  let hasGhiCo = false, hasBankCols = false;
  let hasLoaiThe = false, hasThuChi = false;
  let hasBccsText = false, hasDsb = false;
  let hasErpStaffCol = false, hasDoanhSoCol = false;
  let hasProdTitle = false, hasMaSp = false, hasTenSp = false, hasDoanhThu = false;

  for (const l of sample) {
    const noAcc = stripAccentsVN(l);
    if (noAcc.includes("ctv/dl lam dich vu") || noAcc.includes("bankplus thu") || (noAcc.includes("chuyen chu quyen") && noAcc.includes("khong cap sim")) || noAcc.includes("tien co vat") || /^\d{6,}\s*\|/.test(l.trim())) {
      hasBccsText = true;
    }
    if (noAcc.includes("bao cao tong hop ban hang")) hasProdTitle = true;
    const cols = splitReportLine(l);
    for (const c of cols) {
      const t = stripAccentsVN(c);
      if (t === "ghi co" || (t.includes("ghi co") && !t.includes("tong"))) hasGhiCo = true;
      if (t.includes("but toan") || t.includes("tai khoan doi ung") || t === "ghi no") hasBankCols = true;
      if (t === "loai the") hasLoaiThe = true;
      if (t === "tien thu" || t === "tien chi") hasThuChi = true;
      if (t === "ma nhan vien" || t === "ma nv" || t === "manv" || t === "ho ten nhan vien" || t === "ten nhan vien" || t === "nhan vien") hasErpStaffCol = true;
      if (t === "doanh so") hasDoanhSoCol = true;
      if (t === "doanh so ban" || t === "doanh so ban hang" || (t.startsWith("doanh so ban") && !t.includes("tong hop"))) hasDsb = true;
      if (t === "ma san pham" || t === "ma sp" || t === "masp") hasMaSp = true;
      if (t === "ten san pham" || t === "ten sp" || t === "tensp") hasTenSp = true;
      if (t === "doanh thu" || t === "tong doanh thu") hasDoanhThu = true;
    }
  }
  if (hasDoanhSoCol && hasErpStaffCol) hasDsb = true;
  if (hasGhiCo && hasBankCols) return "ck_dv";
  if (hasLoaiThe || (hasThuChi && sample.some(l => CARD_RULES.some(r => r.keywords.some(kw => normalizeStr(l).includes(kw)))))) return "card";
  if (hasBccsText) return "bccs";
  if (hasDsb) return "erp";
  if (hasProdTitle || (hasMaSp && hasTenSp && hasDoanhThu)) return "erp";
  if (hasGhiCo) return "ck_dv";

  // Dự phòng theo tên file
  const fn = stripAccentsVN(fileName || "").replace(/[_-]+/g, " ").replace(/\s+/g, " ").trim();
  if (fn.includes("bccs") || fn.includes("bankplus") || fn.includes("098")) return "bccs";
  if (containsWholeWord(fn, "the") || fn.includes("card") || fn.includes("thanhtoan") || fn.includes("thanh toan") || containsWholeWord(fn, "pos")) return "card";
  if (containsWholeWord(fn, "ck") || fn.includes("sao ke") || fn.includes("so du") || containsWholeWord(fn, "mb")) return "ck_dv";
  if (fn.includes("erp") || fn.includes("doanh so") || fn.includes("ban may") || fn.includes("tong hop ban hang") || (fn.includes("tong hop") && fn.includes("ban hang"))) return "erp";
  return null;
}

/** @type {Record<string, { ico: string; lbl: string; cls: string }>} */
export const IMPORT_BATCH_STATUS = {
  ok: { ico: "✅", lbl: "Thành công", cls: "is-ok" },
  info: { ico: "⚖️", lbl: "Đối soát", cls: "is-info" },
  warn: { ico: "⚠️", lbl: "Cần xem", cls: "is-warn" },
  skip: { ico: "⏭️", lbl: "Đã hủy", cls: "is-skip" },
  unknown: { ico: "❓", lbl: "Chưa nhận diện", cls: "is-warn" },
  err: { ico: "✖", lbl: "Lỗi", cls: "is-err" }
};
/** @param {number} dayNum @param {{ name: unknown; type: string; status: string; text: unknown; msgs: unknown[] }[]} results */
export function buildImportBatchSummaryHtml(dayNum, results) {
  const list = Array.isArray(results) ? results : [];
  /** @type {Record<string, number>} */
  const cnt = {};
  list.forEach(r => { cnt[r.status] = (cnt[r.status] || 0) + 1; });
  const pills = Object.keys(IMPORT_BATCH_STATUS).filter(k => cnt[k]).map(k => {
    const st = IMPORT_BATCH_STATUS[k];
    return `<span class="ibs-pill ${st.cls}">${st.ico} ${st.lbl}: <b>${cnt[k]}</b></span>`;
  }).join("");
  const rows = list.map(r => {
    const st = IMPORT_BATCH_STATUS[r.status] || IMPORT_BATCH_STATUS.info;
    const detail = (r.msgs || []).join("\n\n").trim();
    const openAttr = (r.status !== "ok" && r.status !== "info") ? " open" : "";
    return `<div class="ibs-row ${st.cls}">
      <div class="ibs-head">
        <span class="ibs-ico" aria-hidden="true">${st.ico}</span>
        <div class="ibs-main">
          <div class="ibs-name" title="${escXml(r.name)}">${escXml(r.name)}</div>
          <div class="ibs-meta">${r.type ? `<span class="ibs-type">${escXml(r.type)}</span>` : ""}<span class="ibs-status">${escXml(r.text || st.lbl)}</span></div>
        </div>
      </div>
      ${detail ? `<details class="ibs-det"${openAttr}><summary>Chi tiết</summary><pre class="ibs-msg">${escXml(detail)}</pre></details>` : ""}
    </div>`;
  }).join("");
  return `<div class="ibs-wrap">
    <div class="ibs-sub">Ngày ${String(dayNum).padStart(2, "0")}/${String(currentMonth).padStart(2, "0")}/${currentYear} • ${list.length} file</div>
    <div class="ibs-pills">${pills}</div>
    <div class="ibs-list">${rows || '<div class="ibs-empty">Không có file nào được xử lý.</div>'}</div>
    <div class="ibs-foot"><button type="button" class="btn-blue" data-act-click="closeEl('importBatchSummaryModal')">Đã hiểu</button></div>
  </div>`;
}
/** @param {number} dayNum @param {{ name: unknown; type: string; status: string; text: unknown; msgs: unknown[] }[]} results @param {string} [title] */
export function showImportBatchSummary(dayNum, results, title) {
  try {
    openV751Modal("importBatchSummaryModal", title || `⚡ Kết quả nạp ${Array.isArray(results) ? results.length : 0} file báo cáo`, buildImportBatchSummaryHtml(dayNum, results), 680);
  } catch (e) {
    uiAlert(`KẾT QUẢ NẠP TỰ ĐỘNG (Ngày ${dayNum}/${currentMonth}):\n\n` + (results || []).map(r => `${(IMPORT_BATCH_STATUS[r.status] || {}).ico || "•"} ${r.name}${r.type ? " → " + r.type : ""}: ${r.text || ""}`).join("\n"));
  }
}
