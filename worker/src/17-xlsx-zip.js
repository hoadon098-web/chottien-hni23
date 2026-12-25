// V26.0: đóng gói file .zip và .xlsx cho phần lưu lên Google Drive (17b, 18, 18b). Không dùng thư viện ngoài.
// Dữ liệu nén bằng gzip có sẵn của Worker; bỏ phần đầu / cuối gzip là ra đúng khối nén mà .zip cần, kèm sẵn mã CRC32.
// Phần của Cloudflare Worker Gateway (worker/src/index.js là điểm vào). wrangler deploy thẳng từ worker/src/index.js; build.py gom bản worker/hni23-gateway.js (không commit) cho unit test.

/** @typedef {{ name: string, data: Uint8Array, crc: number, rawSize: number }} ZipEntry */

const GZIP_HEAD = 10;
const GZIP_TAIL = 8;
const UTF8_NAME_FLAG = 0x0800;
const METHOD_DEFLATE = 8;
/** 01/01/2026 theo cách ghi ngày của .zip (ngày thật nằm ở tên file và trên Drive). */
const ZIP_DATE = ((2026 - 1980) << 9) | (1 << 5) | 1;

/** @param {string} text */
export async function gzipUtf8(text) {
  const stream = new Blob([text]).stream().pipeThrough(new CompressionStream("gzip"));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

/** @param {Uint8Array} gz */
export async function gunzipUtf8(gz) {
  const stream = new Blob([/** @type {BlobPart} */ (gz)]).stream().pipeThrough(new DecompressionStream("gzip"));
  return new Response(stream).text();
}

/** Chuyển 1 khối gzip thành 1 file trong .zip mà không phải giải nén. @param {string} name @param {Uint8Array} gz @returns {ZipEntry} */
export function zipEntryFromGzip(name, gz) {
  if (gz.length < GZIP_HEAD + GZIP_TAIL || gz[0] !== 0x1f || gz[1] !== 0x8b || gz[2] !== METHOD_DEFLATE || gz[3] !== 0) {
    throw new Error(`File sao lưu ${name} không đúng dạng gzip`);
  }
  const tail = new DataView(gz.buffer, gz.byteOffset + gz.length - GZIP_TAIL, GZIP_TAIL);
  return { name, data: gz.subarray(GZIP_HEAD, gz.length - GZIP_TAIL), crc: tail.getUint32(0, true), rawSize: tail.getUint32(4, true) };
}

/** @param {string} name @param {string} text */
export async function zipEntryFromText(name, text) {
  return zipEntryFromGzip(name, await gzipUtf8(text));
}

/** @param {ZipEntry[]} entries @returns {Uint8Array} */
export function buildZip(entries) {
  const enc = new TextEncoder();
  const items = entries.map(e => ({ ...e, nameBytes: enc.encode(e.name), offset: 0 }));
  const total = items.reduce((a, e) => a + 30 + 46 + e.nameBytes.length * 2 + e.data.length, 22);
  const out = new Uint8Array(total);
  const dv = new DataView(out.buffer);
  let at = 0;
  /** Phần chung của đầu mục (từ "phiên bản cần để giải nén" tới "độ dài phần thêm"). @param {number} p @param {typeof items[number]} e */
  const common = (p, e) => {
    dv.setUint16(p, 20, true);
    dv.setUint16(p + 2, UTF8_NAME_FLAG, true);
    dv.setUint16(p + 4, METHOD_DEFLATE, true);
    dv.setUint16(p + 8, ZIP_DATE, true);
    dv.setUint32(p + 10, e.crc, true);
    dv.setUint32(p + 14, e.data.length, true);
    dv.setUint32(p + 18, e.rawSize, true);
    dv.setUint16(p + 22, e.nameBytes.length, true);
  };
  for (const e of items) {
    e.offset = at;
    dv.setUint32(at, 0x04034b50, true);
    common(at + 4, e);
    out.set(e.nameBytes, at + 30);
    out.set(e.data, at + 30 + e.nameBytes.length);
    at += 30 + e.nameBytes.length + e.data.length;
  }
  const dirAt = at;
  for (const e of items) {
    dv.setUint32(at, 0x02014b50, true);
    dv.setUint16(at + 4, 20, true);
    common(at + 6, e);
    dv.setUint32(at + 42, e.offset, true);
    out.set(e.nameBytes, at + 46);
    at += 46 + e.nameBytes.length;
  }
  dv.setUint32(at, 0x06054b50, true);
  dv.setUint16(at + 8, items.length, true);
  dv.setUint16(at + 10, items.length, true);
  dv.setUint32(at + 12, at - dirAt, true);
  dv.setUint32(at + 16, dirAt, true);
  return out;
}

/** @param {unknown} s */
function xmlText(s) {
  return String(s ?? "")
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\uFFFE\uFFFF]|[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g, "")
    .replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}

/** @param {number} i 0 = A */
function colName(i) {
  let s = "";
  for (let n = i + 1; n > 0; n = Math.floor((n - 1) / 26)) s = String.fromCharCode(65 + ((n - 1) % 26)) + s;
  return s;
}

/**
 * Kiểu ô: 0 thường, 1 tiêu đề lớn, 2 đầu cột, 3 số tiền, 4 dòng tổng (số), 5 dòng tổng (chữ), 6 chữ tự xuống dòng.
 * @typedef {{ v: string | number, s?: number }} XlsxCell
 * @typedef {{ name: string, widths: number[], freezeRow?: number, rows: Array<Array<XlsxCell | null>> }} XlsxSheet
 */
const STYLES_XML = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><fonts count="4"><font><sz val="11"/><name val="Calibri"/></font><font><b/><sz val="14"/><name val="Calibri"/></font><font><b/><sz val="11"/><color rgb="FFFFFFFF"/><name val="Calibri"/></font><font><b/><sz val="11"/><name val="Calibri"/></font></fonts><fills count="4"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill><fill><patternFill patternType="solid"><fgColor rgb="FF1E3A8A"/></patternFill></fill><fill><patternFill patternType="solid"><fgColor rgb="FFFEF3C7"/></patternFill></fill></fills><borders count="2"><border/><border><left style="thin"><color rgb="FFCBD5E1"/></left><right style="thin"><color rgb="FFCBD5E1"/></right><top style="thin"><color rgb="FFCBD5E1"/></top><bottom style="thin"><color rgb="FFCBD5E1"/></bottom></border></borders><cellStyleXfs count="1"><xf/></cellStyleXfs><cellXfs count="7"><xf/><xf fontId="1" applyFont="1"/><xf fontId="2" fillId="2" borderId="1" applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1"><alignment horizontal="center" vertical="center" wrapText="1"/></xf><xf numFmtId="3" borderId="1" applyNumberFormat="1" applyBorder="1" applyAlignment="1"><alignment vertical="top"/></xf><xf numFmtId="3" fontId="3" fillId="3" borderId="1" applyNumberFormat="1" applyFont="1" applyFill="1" applyBorder="1"/><xf fontId="3" fillId="3" borderId="1" applyFont="1" applyFill="1" applyBorder="1"/><xf borderId="1" applyBorder="1" applyAlignment="1"><alignment vertical="top" wrapText="1"/></xf></cellXfs></styleSheet>`;

// Ô theo kiểu, dùng chung cho các trang báo cáo.
/** @param {string[]} names @returns {XlsxCell[]} */
export const headRow = names => names.map(v => ({ v, s: 2 }));
/** @param {number} v @returns {XlsxCell} */
export const money = v => ({ v: Math.round(v), s: 3 });
/** @param {number} v @returns {XlsxCell} */
export const sumMoney = v => ({ v: Math.round(v), s: 4 });
/** @param {string | number} v @returns {XlsxCell} */
export const text = v => ({ v, s: 6 });
/** @param {string} v @returns {XlsxCell} */
export const sumText = v => ({ v, s: 5 });
/** @param {number[]} a */
export const total = a => a.reduce((x, y) => x + y, 0);

/** @param {XlsxSheet} sheet */
function sheetXml(sheet) {
  const cols = sheet.widths.map((w, i) => `<col min="${i + 1}" max="${i + 1}" width="${w}" customWidth="1"/>`).join("");
  const rows = sheet.rows.map((cells, r) => {
    const body = cells.map((c, i) => {
      if (!c) return "";
      const at = `r="${colName(i)}${r + 1}" s="${c.s || 0}"`;
      if (typeof c.v === "number") return `<c ${at}><v>${Number.isFinite(c.v) ? c.v : 0}</v></c>`;
      return `<c ${at} t="inlineStr"><is><t xml:space="preserve">${xmlText(c.v)}</t></is></c>`;
    }).join("");
    return `<row r="${r + 1}">${body}</row>`;
  }).join("");
  const pane = sheet.freezeRow
    ? `<pane ySplit="${sheet.freezeRow}" topLeftCell="A${sheet.freezeRow + 1}" activePane="bottomLeft" state="frozen"/>`
    : "";
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetPr><pageSetUpPr fitToPage="1"/></sheetPr><sheetViews><sheetView workbookViewId="0">${pane}</sheetView></sheetViews><cols>${cols}</cols><sheetData>${rows}</sheetData><pageSetup paperSize="9" orientation="landscape" fitToWidth="1" fitToHeight="0"/></worksheet>`;
}

/** @param {XlsxSheet[]} sheets */
export async function buildXlsx(sheets) {
  const relNs = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
  const mainType = "application/vnd.openxmlformats-officedocument.spreadsheetml";
  const head = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n`;
  const parts = [
    ["[Content_Types].xml", `${head}<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="${mainType}.sheet.main+xml"/><Override PartName="/xl/styles.xml" ContentType="${mainType}.styles+xml"/>${sheets.map((_, i) => `<Override PartName="/xl/worksheets/sheet${i + 1}.xml" ContentType="${mainType}.worksheet+xml"/>`).join("")}</Types>`],
    ["_rels/.rels", `${head}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="${relNs}/officeDocument" Target="xl/workbook.xml"/></Relationships>`],
    ["xl/workbook.xml", `${head}<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="${relNs}"><sheets>${sheets.map((s, i) => `<sheet name="${xmlText(s.name)}" sheetId="${i + 1}" r:id="rId${i + 1}"/>`).join("")}</sheets></workbook>`],
    ["xl/_rels/workbook.xml.rels", `${head}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${sheets.map((_, i) => `<Relationship Id="rId${i + 1}" Type="${relNs}/worksheet" Target="worksheets/sheet${i + 1}.xml"/>`).join("")}<Relationship Id="rId${sheets.length + 1}" Type="${relNs}/styles" Target="styles.xml"/></Relationships>`],
    ["xl/styles.xml", STYLES_XML],
    ...sheets.map((s, i) => [`xl/worksheets/sheet${i + 1}.xml`, sheetXml(s)])
  ];
  const entries = [];
  for (const [name, text] of parts) entries.push(await zipEntryFromText(name, text));
  return buildZip(entries);
}
