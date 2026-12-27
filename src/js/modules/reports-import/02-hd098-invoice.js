// @chunk reports
import { emitSignal } from "../core/signals.js";
import { getCloudNowMs } from "../core/cloud-clock.js";
import { getMonthKey } from "../core/01-core-dialogs-state.js";
import { saveDB } from "../core/01-save-db.js";
import { ensureMonth, isDayLocked } from "../core/02-month-day-calc.js";
import { setHtml } from "../core/safe-html.js";
import { escXml, showQuickToast } from "../core/ui-toast.js";
import { sanitizeHd098Obj } from "../pure/data-sanitize.js";
import { fmt } from "../pure/format-vn.js";
import { hd098ModalDay, hd098State, setHd098ModalDay, setHd098State } from "../state/reports-import.js";
import { blockIfStaffCloudAccount } from "../core/manager-guard.js";
import { buildHd098FromLines, stripXmlControlChars } from "../pure/hd098-lines.js";
import { hd098DayTag } from "./00-reports-core-helpers.js";
import { canStoreHd098, getHd098Store } from "../core/report-queries.js";
import { HD098_STYLES_XML } from "./01-upload-parse-files-p2.js";
import { readReportFileToText } from "./03-smart-import.js";

// ==================== LẬP HÓA ĐƠN 098 TỪ BÁO CÁO BCCS2 (XUẤT EXCEL .xlsx THEO MẪU) ====================
// Quy tắc đọc dòng nằm ở 00-reports-core-helpers.js (buildHd098FromLines) để Core / đồng bộ dùng trực tiếp.
// ---------- Ghi file .xlsx thuần JS (ZIP không nén + CRC32), giữ nguyên định dạng của file mẫu ----------
export const HD098_CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = (c & 1) ? (0xEDB88320 ^ (c >>> 1)) : (c >>> 1); t[n] = c >>> 0; }
  return t;
})();
/** @param {Uint8Array<ArrayBuffer>} bytes */
export function hd098Crc32(bytes) {
  let c = 0xFFFFFFFF;
  for (let i = 0; i < bytes.length; i++) c = HD098_CRC_TABLE[(c ^ bytes[i]) & 0xFF] ^ (c >>> 8);
  return (c ^ 0xFFFFFFFF) >>> 0;
}
/** @param {string[][]} entries */
export function hd098ZipStore(entries) {
  const enc = new TextEncoder();
  const chunks = [], central = [];
  let offset = 0;
  const now = new Date();
  const dosTime = ((now.getHours() << 11) | (now.getMinutes() << 5) | (Math.floor(now.getSeconds() / 2))) & 0xFFFF;
  const dosDate = (((now.getFullYear() - 1980) << 9) | ((now.getMonth() + 1) << 5) | now.getDate()) & 0xFFFF;
  for (const [name, text] of entries) {
    const nameB = enc.encode(name);
    const data = enc.encode(text);
    const crc = hd098Crc32(data);
    const lh = new DataView(new ArrayBuffer(30));
    lh.setUint32(0, 0x04034b50, true); lh.setUint16(4, 20, true); lh.setUint16(6, 0x0800, true); lh.setUint16(8, 0, true);
    lh.setUint16(10, dosTime, true); lh.setUint16(12, dosDate, true); lh.setUint32(14, crc, true);
    lh.setUint32(18, data.length, true); lh.setUint32(22, data.length, true); lh.setUint16(26, nameB.length, true); lh.setUint16(28, 0, true);
    chunks.push(new Uint8Array(lh.buffer), nameB, data);
    const ch = new DataView(new ArrayBuffer(46));
    ch.setUint32(0, 0x02014b50, true); ch.setUint16(4, 20, true); ch.setUint16(6, 20, true); ch.setUint16(8, 0x0800, true); ch.setUint16(10, 0, true);
    ch.setUint16(12, dosTime, true); ch.setUint16(14, dosDate, true); ch.setUint32(16, crc, true);
    ch.setUint32(20, data.length, true); ch.setUint32(24, data.length, true); ch.setUint16(28, nameB.length, true);
    ch.setUint32(42, offset, true);
    central.push(new Uint8Array(ch.buffer), nameB);
    offset += 30 + nameB.length + data.length;
  }
  const cdSize = central.reduce((s, b) => s + b.length, 0);
  const end = new DataView(new ArrayBuffer(22));
  end.setUint32(0, 0x06054b50, true); end.setUint16(8, entries.length, true); end.setUint16(10, entries.length, true);
  end.setUint32(12, cdSize, true); end.setUint32(16, offset, true);
  return new Blob([...chunks, ...central, new Uint8Array(end.buffer)], { type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" });
}

/** @param {HniHd098Row[]} rows */
export function buildHd098XlsxBlob(rows) {
  const stripCtrl = stripXmlControlChars;
  /** @param {string} s */
  const esc = s => stripCtrl(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
  const /** @type {string[]} */ ss = [], ssIdx = new Map();
  /** @param {string} s */
  const si = (s) => { s = stripCtrl(s); if (!ssIdx.has(s)) { ssIdx.set(s, ss.length); ss.push(s); } return ssIdx.get(s); };
  const headers = ["Tên Sản phẩm", "Đơn vị tính", "Số lượng", "Đơn giá chưa VAT", "Thành tiền chưa VAT", "Thuế suất", "Tiền thuế", "Thành tiền có VAT"];
  const hStyles = [8, 7, 8, 1, 1, 1, 1, 8];
  const L = "ABCDEFGH";
  let sheetRows = `<row r="1" spans="1:8" ht="72" customHeight="1">` + headers.map((h, i) => `<c r="${L[i]}1" s="${hStyles[i]}" t="s"><v>${si(h)}</v></c>`).join("") + `</row>`;
  rows.forEach((g, k) => {
    const r = k + 2;
    const qty = Number.isFinite(Number(g && g.qty)) ? Number(g.qty) : 0;
    const amt = Number.isFinite(Number(g && g.amt)) ? Number(g.amt) : 0;
    const e = amt / 1.1, d = qty ? e / qty : 0, t = e / 10;
    sheetRows += `<row r="${r}" spans="1:8">`
      + `<c r="A${r}" s="17" t="s"><v>${si(g && g.name ? g.name : "")}</v></c>`
      + `<c r="B${r}" s="2" t="s"><v>${si("Cái")}</v></c>`
      + `<c r="C${r}" s="16"><v>${qty}</v></c>`
      + `<c r="D${r}" s="9"><f>IF(C${r}=0,0,E${r}/C${r})</f><v>${d}</v></c>`
      + `<c r="E${r}" s="10"><f>H${r}/1.1</f><v>${e}</v></c>`
      + `<c r="F${r}" s="11"><v>10</v></c>`
      + `<c r="G${r}" s="10"><f>E${r}/10</f><v>${t}</v></c>`
      + `<c r="H${r}" s="16"><v>${amt}</v></c>`
      + `</row>`;
  });
  const lastRow = rows.length + 1;
  const NS = `xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"`;
  const sheetXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<worksheet ${NS}><dimension ref="A1:H${lastRow}"/><sheetViews><sheetView tabSelected="1" zoomScale="85" zoomScaleNormal="85" workbookViewId="0"/></sheetViews><sheetFormatPr defaultRowHeight="15"/>`
    + `<cols><col min="1" max="1" width="48.140625" customWidth="1"/><col min="2" max="2" width="9.7109375" style="2" customWidth="1"/><col min="3" max="3" width="9" customWidth="1"/><col min="4" max="4" width="12" customWidth="1"/><col min="5" max="5" width="11" customWidth="1"/><col min="6" max="6" width="14.7109375" customWidth="1"/><col min="7" max="7" width="10.85546875" customWidth="1"/><col min="8" max="8" width="21.7109375" customWidth="1"/></cols>`
    + `<sheetData>${sheetRows}</sheetData><pageMargins left="0.7" right="0.7" top="0.75" bottom="0.75" header="0.3" footer="0.3"/></worksheet>`;
  const ssXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<sst xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" count="${ss.length}" uniqueCount="${ss.length}">` + ss.map(s => `<si><t xml:space="preserve">${esc(s)}</t></si>`).join("") + `</sst>`;
  const files = [
    ["[Content_Types].xml", `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/><Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/><Override PartName="/xl/sharedStrings.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sharedStrings+xml"/></Types>`],
    ["_rels/.rels", `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>`],
    ["xl/workbook.xml", `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<workbook ${NS}><bookViews><workbookView xWindow="0" yWindow="0" windowWidth="20490" windowHeight="7650"/></bookViews><sheets><sheet name="Sheet1" sheetId="1" r:id="rId1"/></sheets><calcPr calcId="162913" fullCalcOnLoad="1"/></workbook>`],
    ["xl/_rels/workbook.xml.rels", `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/><Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/><Relationship Id="rId3" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/sharedStrings" Target="sharedStrings.xml"/></Relationships>`],
    ["xl/styles.xml", HD098_STYLES_XML],
    ["xl/sharedStrings.xml", ssXml],
    ["xl/worksheets/sheet1.xml", sheetXml]
  ];
  return hd098ZipStore(files);
}

// Gọi khi QL nạp báo cáo BCCS2 cho ngày: tự lập sẵn dữ liệu Hóa đơn 098 & lưu kèm ngày đó
/**
 * @param {number} day
 * @param {string[]} lines
 * @param {string} fileName
 * @param {{ skipSave: boolean }} [opts]
 */
export function saveHd098ForDayFromLines(day, lines, fileName, opts) {
  try {
    if (!canStoreHd098()) return null;
    const res = buildHd098FromLines(lines);
    const m = ensureMonth();
    const d = m.days[day];
    if (!d) return null;
    // Báo cáo mới không còn dòng nào có tiền thì hóa đơn của báo cáo cũ cũng hết đúng.
    if (!res.rows.length) { d.hd098 = null; return null; }
    d.hd098 = sanitizeHd098Obj({ rows: res.rows, period: res.period, fileName, total: res.totalReport, uploadedAt: getCloudNowMs() });
    if (!(opts && opts.skipSave)) saveDB(`${getMonthKey()}/day/${day}`);
    return d.hd098;
  } catch (err) {
    console.warn("HĐ 098:", err && err.message);
    return null;
  }
}

/** Tổng hóa đơn khác tổng DV 098 của báo cáo thì trả về câu báo, khớp thì "". @param {HniHd098Row[]} rows @param {number | null} total */
function hd098MismatchText(rows, total) {
  const sum = rows.reduce((s, g) => s + (Number(g.amt) || 0), 0);
  return total == null || Math.round(total) === Math.round(sum) ? ""
    : `⚠️ Tổng hóa đơn ${fmt(sum)} đ KHÁC tổng DV 098 (CTV/ĐL làm dịch vụ) của báo cáo ${fmt(total)} đ — hãy kiểm tra lại trước khi up!`;
}

/** @param {HniHd098Row[]} rows @param {number} dayNum @param {number | null} [total] */
export function downloadHd098Rows(rows, dayNum, total = null) {
  if (!rows || !rows.length) return;
  const blob = buildHd098XlsxBlob(rows);
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = `LAP_HD_098_${hd098DayTag(dayNum)}.xlsx`;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 5000);
  showQuickToast(hd098MismatchText(rows, total) || `📄 Đã tải Hóa đơn 098 ngày ${hd098DayTag(dayNum)} — sẵn sàng up lên hệ thống!`);
}

/** @param {number} dayNum */
export function downloadHd098ForDay(dayNum) {
  if (blockIfStaffCloudAccount("Tải Hóa đơn 098")) return;
  const h = getHd098Store(dayNum);
  if (!h) { openHd098Modal(dayNum); return; }
  downloadHd098Rows(h.rows, dayNum, h.total);
}

/** @param {number} dayNum */
export function openHd098Modal(dayNum) {
  if (blockIfStaffCloudAccount("Xem / lập Hóa đơn 098")) return;
  const targetMk = getMonthKey();
  setHd098ModalDay(Number(dayNum) || 1);
  const h = getHd098Store(hd098ModalDay);
  setHd098State(h ? { rows: h.rows, fileName: h.fileName, period: h.period, totalReport: h.total, targetMk } : { rows: [], fileName: "", period: "", totalReport: null, targetMk });
  const ttlH = document.getElementById("hd098ModalTitle");
  if (ttlH) ttlH.textContent = `📄 Hóa đơn 098 — ngày ${hd098DayTag(hd098ModalDay)}`;
  const log = document.getElementById("hd098Log");
  if (log) {
    const bad = h ? hd098MismatchText(h.rows, h.total) : "";
    log.style.color = h && !bad ? "#15803d" : "#b45309";
    log.textContent = bad || (h
      ? `✅ Đã lấy tự động từ báo cáo BCCS2 đã nạp${h.fileName ? " (" + h.fileName + ")" : ""}${h.uploadedAt ? " lúc " + new Date(h.uploadedAt).toLocaleString("vi-VN", { timeZone: "Asia/Ho_Chi_Minh" }) : ""}.`
      : "ℹ️ Ngày này chưa nạp báo cáo BCCS2. Kéo thả file BCCS2 vào khung trên để lập Hóa đơn 098.");
  }
  const dz = document.getElementById("hd098DropZone");
  if (dz) dz.classList.remove("is-dragover", "has-file");
  const ttl = document.getElementById("hd098DropTitle");
  if (ttl) ttl.textContent = h ? "Nạp file BCCS2 khác để lập lại (không bắt buộc)" : "Kéo thả file báo cáo BCCS2 (.xlsx) vào đây";
  renderHd098Preview();
  const modalEl = document.getElementById("hd098Modal");
  if (modalEl) {
    modalEl.dataset.targetMk = targetMk;
    modalEl.dataset.openSeq = String((parseInt(modalEl.dataset.openSeq || "0", 10) || 0) + 1);
    modalEl.classList.add("open");
  }
}
export function closeHd098Modal() {
  const modalEl = document.getElementById("hd098Modal");
  if (modalEl) {
    modalEl.classList.remove("open");
    modalEl.dataset.openSeq = String((parseInt(modalEl.dataset.openSeq || "0", 10) || 0) + 1);
    modalEl.dataset.targetMk = "";
  }
  if (hd098State) hd098State.targetMk = "";
}

/** @param {File} file */
export async function processHd098File(file) {
  if (!file) return;
  const modalEl = document.getElementById("hd098Modal");
  const wasOpen = !!(modalEl && modalEl.classList.contains("open"));
  const openSeq = (modalEl && modalEl.dataset && modalEl.dataset.openSeq) || "";
  const targetMk = (hd098State && hd098State.targetMk) || (modalEl && modalEl.dataset.targetMk) || getMonthKey();
  const targetDay = hd098ModalDay;
  const isStale = () => {
    const curEl = document.getElementById("hd098Modal");
    return getMonthKey() !== targetMk || hd098ModalDay !== targetDay
      || (wasOpen && (!curEl || !curEl.classList.contains("open") || (curEl.dataset && (curEl.dataset.openSeq || "") !== openSeq)));
  };
  if (getMonthKey() !== targetMk) { closeHd098Modal(); return; }
  const log = document.getElementById("hd098Log");
  const dz = document.getElementById("hd098DropZone");
  const ttl = document.getElementById("hd098DropTitle");
  if (/\.json$/i.test(file.name || "")) {
    if (dz) dz.classList.remove("has-file");
    if (log) {
      log.style.color = "#b91c1c";
      log.textContent = "⚠️ Đây là file sao lưu (.json). Để khôi phục, hãy vào [🛠️ Tính năng → Khôi phục dữ liệu (.json)]!";
    }
    return;
  }
  try {
    if (log) { log.style.color = "#1d4ed8"; log.textContent = `⏳ Đang đọc file [${file.name}]...`; }
    const text = await readReportFileToText(file);
    if (isStale()) {
      if (getMonthKey() !== targetMk) closeHd098Modal();
      return;
    }
    const lines = text.split(/\r?\n/).filter(l => l.trim());
    const res = buildHd098FromLines(lines);
    setHd098State({ rows: res.rows, fileName: file.name, period: res.period, totalReport: res.totalReport, targetMk });
    if (dz) dz.classList.add("has-file");
    if (ttl) ttl.textContent = `Đã nhận file: ${file.name}`;
    const sum = res.rows.reduce((s, g) => s + g.amt, 0);
    const locked = isDayLocked(targetDay);
    let saved = false;
    const dayTag = `${String(targetDay).padStart(2, "0")}/${targetMk.slice(5, 7)}/${targetMk.slice(0, 4)}`;
    const otherDay = !!res.period && res.period !== dayTag;
    if (res.rows.length && canStoreHd098() && !locked && !otherDay) {
      saved = !!saveHd098ForDayFromLines(targetDay, lines, file.name);
      if (saved) emitSignal("render");
    }
    const savedTxt = otherDay ? ` • ⚠️ báo cáo của kỳ ${res.period}, không phải ngày ${dayTag}: chỉ xem trước, chưa lưu` : saved ? ` • đã lưu vào ngày ${targetDay}` : (res.rows.length && canStoreHd098() && locked ? ` • 🔒 ngày ${targetDay} đang khóa (chỉ xem trước, chưa lưu)` : "");
    if (!res.rows.length) {
      if (log) { log.style.color = "#b91c1c"; log.textContent = "⚠️ Báo cáo không có dòng nào có tiền (Tiền có VAT) để lập hóa đơn."; }
    } else if (hd098MismatchText(res.rows, res.totalReport)) {
      if (log) { log.style.color = "#b45309"; log.textContent = hd098MismatchText(res.rows, res.totalReport) + savedTxt; }
    } else if (log) {
      log.style.color = otherDay ? "#b45309" : "#15803d";
      log.textContent = `✅ ${res.rows.length} dòng hóa đơn • Tổng ${fmt(sum)} đ` + (res.totalReport != null ? " — khớp tổng DV 098 của báo cáo ✓" : "") + savedTxt;
    }
  } catch (err) {
    if (isStale()) return;
    hd098State.rows = [];
    if (dz) dz.classList.remove("has-file");
    if (log) { log.style.color = "#b91c1c"; log.textContent = "✖ " + (err && err.message ? err.message : err); }
  }
  renderHd098Preview();
}

export function renderHd098Preview() {
  const wrap = document.getElementById("hd098Preview");
  const btn = document.getElementById("btnHd098Download");
  const per = document.getElementById("hd098Period");
  const rows = hd098State.rows || [];
  if (btn) btn.disabled = !rows.length;
  if (per) per.textContent = hd098State.period ? `Kỳ báo cáo BCCS2: ${hd098State.period}` : "";
  if (!wrap) return;
  if (!rows.length) { setHtml(wrap, ""); wrap.style.display = "none"; return; }
  wrap.style.display = "block";
  /** @param {number} n */
  const f0 = n => fmt(Math.round(n));
  let sumE = 0, sumG = 0, sumH = 0;
  const body = rows.map((g, i) => {
    const qty = Number.isFinite(Number(g && g.qty)) ? Number(g.qty) : 0;
    const amt = Number.isFinite(Number(g && g.amt)) ? Number(g.amt) : 0;
    const e = amt / 1.1, d = qty ? e / qty : 0, t = e / 10;
    sumE += e; sumG += t; sumH += amt;
    const hasGoc = g && g.qtyGoc != null && Number.isFinite(Number(g.qtyGoc));
    return `<tr><td>${i + 1}</td><td class="left">${escXml(g && g.name ? g.name : "")}</td><td>Cái</td><td>${fmt(qty)}${hasGoc ? `<br><small class="u-c-b45309" title="Số lượng gốc trong BCCS">(BCCS: ${fmt(Number(g.qtyGoc))})</small>` : ""}</td><td>${f0(d)}</td><td>${f0(e)}</td><td>10</td><td>${f0(t)}</td><td><strong>${fmt(amt)}</strong></td></tr>`;
  }).join("");
  setHtml(wrap, `<table><thead><tr><th>#</th><th class="left">Tên Sản phẩm</th><th>ĐVT</th><th>Số lượng</th><th>Đơn giá chưa VAT</th><th>Thành tiền chưa VAT</th><th>Thuế suất</th><th>Tiền thuế</th><th>Thành tiền có VAT</th></tr></thead><tbody>${body}</tbody>`
    + `<tfoot><tr class="u-b-f1f5f9_fw-700"><td></td><td class="left">TỔNG CỘNG</td><td></td><td></td><td></td><td>${f0(sumE)}</td><td></td><td>${f0(sumG)}</td><td>${fmt(sumH)}</td></tr></tfoot></table>`);
}

export function downloadHd098Excel() {
  if (!hd098State.rows || !hd098State.rows.length) {
    showQuickToast("⚠️ Chưa có dữ liệu Hóa đơn 098 để tải xuống!");
    return;
  }
  downloadHd098Rows(hd098State.rows, hd098ModalDay, hd098State.totalReport);
}

/** @param {DragEvent} e */
export function hd098DragOver(e) {
  if (!e.dataTransfer || !Array.from(e.dataTransfer.types || []).includes("Files")) return;
  e.preventDefault(); e.stopPropagation();
  e.dataTransfer.dropEffect = "copy";
  document.getElementById("hd098DropZone")?.classList.add("is-dragover");
}
/** @param {FocusEvent} e */
export function hd098DragLeave(e) {
  const m = document.getElementById("hd098Modal");
  if (m && e.relatedTarget && m.contains(/** @type {Node} */ (e.relatedTarget))) return;
  document.getElementById("hd098DropZone")?.classList.remove("is-dragover");
}
/** @param {DragEvent} e */
export function hd098Drop(e) {
  if (!e.dataTransfer || !Array.from(e.dataTransfer.types || []).includes("Files")) return;
  e.preventDefault(); e.stopPropagation();
  document.getElementById("hd098DropZone")?.classList.remove("is-dragover");
  const f = e.dataTransfer.files && e.dataTransfer.files[0];
  if (f) processHd098File(f);
}
