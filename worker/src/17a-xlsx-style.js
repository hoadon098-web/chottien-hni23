// V26.1: bộ kiểu ô dùng chung cho mọi trang của báo cáo Excel (màu, chữ, khung, dạng số), để các trang trông đồng bộ.
// Mỗi kiểu có tên; 17-xlsx-zip.js đổi tên thành số thứ tự trong styles.xml. Đổi giao diện file Excel thì sửa ở đây.
// Phần của Cloudflare Worker Gateway (worker/src/index.js là điểm vào). wrangler deploy thẳng từ worker/src/index.js; build.py gom bản worker/hni23-gateway.js (không commit) cho unit test.

/**
 * span: số cột ô chiếm (0 = hết chiều ngang của trang).
 * @typedef {{ v: string | number, s?: string, span?: number }} XlsxCell
 * @typedef {{ name: string, widths: number[], freezeRow?: number, rows: Array<Array<XlsxCell | null>> }} XlsxSheet
 * @typedef {{ size?: number, bold?: boolean, italic?: boolean, color?: string, fill?: string, border?: "grid", num?: string, h?: "left" | "center" | "right", indent?: number, wrap?: boolean, height?: number }} CellStyle
 */

// Trình bày như biểu mẫu kế toán: Times New Roman, kẻ khung mảnh, chỉ dòng đầu cột có nền xám. Màu đỏ chỉ dùng cho chỗ lệch hoặc thiếu.
const FONT = "Times New Roman", SIZE = 12, INK = "000000", LINE = "7F7F7F", RED = "C00000", GRAY = "E7E6E6";
// Số 0 hiện thành gạch ngang; số âm có dấu trừ. Cột chênh lệch thì giữ số 0 và ghi rõ dấu cộng.
const MONEY = '#,##0;-#,##0;"-"', DIFF = '+#,##0;-#,##0;0';

/** @type {Record<string, CellStyle>} */
export const CELL_STYLES = {
  plain: {},
  title: { size: 16, bold: true, h: "center", height: 30 },
  sub: { italic: true, h: "center", wrap: true, height: 24 },
  section: { bold: true, h: "left", height: 24 },
  info: { h: "left", wrap: true },
  infoNum: { h: "right", indent: 1, num: MONEY, bold: true },
  infoBad: { h: "right", indent: 1, color: RED, bold: true },
  head: { bold: true, fill: GRAY, border: "grid", h: "center", wrap: true, height: 34 },
  group: { bold: true, border: "grid", h: "left", indent: 1, height: 22 },
  text: { border: "grid", h: "left", indent: 1, wrap: true },
  mid: { border: "grid", h: "center" },
  num: { border: "grid", h: "right", indent: 1, num: MONEY },
  strong: { border: "grid", h: "right", indent: 1, num: MONEY, bold: true },
  diffOk: { border: "grid", h: "right", indent: 1, num: DIFF },
  diffBad: { border: "grid", h: "right", indent: 1, num: DIFF, color: RED, bold: true },
  badText: { border: "grid", h: "left", indent: 1, wrap: true, color: RED },
  badMid: { border: "grid", h: "center", color: RED },
  sumText: { bold: true, border: "grid", h: "left", indent: 1, height: 24 },
  sumBadText: { bold: true, color: RED, border: "grid", h: "left", indent: 1, height: 24 },
  sumMid: { bold: true, border: "grid", h: "center", height: 24 },
  sumNum: { bold: true, border: "grid", h: "right", indent: 1, num: MONEY, height: 24 },
  sumOk: { bold: true, border: "grid", h: "right", indent: 1, num: DIFF, height: 24 },
  sumBad: { bold: true, color: RED, border: "grid", h: "right", indent: 1, num: DIFF, height: 24 }
};
const STYLE_IDS = new Map(Object.keys(CELL_STYLES).map((k, i) => [k, i]));
/** @param {string} [name] */
export const styleId = name => STYLE_IDS.get(name || "plain") || 0;

export function buildStylesXml() {
  const fonts = [`<font><sz val="${SIZE}"/><color rgb="FF${INK}"/><name val="${FONT}"/></font>`];
  const fills = ['<fill><patternFill patternType="none"/></fill>', '<fill><patternFill patternType="gray125"/></fill>'];
  /** @type {string[]} */
  const nums = [];
  const edge = (/** @type {string} */ side) => `<${side} style="thin"><color rgb="FF${LINE}"/></${side}>`;
  const borderXml = ["<border/>", `<border>${["left", "right", "top", "bottom"].map(edge).join("")}</border>`];
  /** @param {string[]} list @param {string} xml */
  const idOf = (list, xml) => { const i = list.indexOf(xml); return i >= 0 ? i : list.push(xml) - 1; };
  const xfs = Object.values(CELL_STYLES).map(st => {
    const font = idOf(fonts, `<font>${st.bold ? "<b/>" : ""}${st.italic ? "<i/>" : ""}<sz val="${st.size || SIZE}"/><color rgb="FF${st.color || INK}"/><name val="${FONT}"/></font>`);
    const fill = st.fill ? idOf(fills, `<fill><patternFill patternType="solid"><fgColor rgb="FF${st.fill}"/></patternFill></fill>`) : 0;
    const num = st.num ? 164 + idOf(nums, st.num) : 0;
    const align = `<alignment${st.h ? ` horizontal="${st.h}"` : ""} vertical="center"${st.indent ? ` indent="${st.indent}"` : ""}${st.wrap ? ' wrapText="1"' : ""}/>`;
    return `<xf numFmtId="${num}" fontId="${font}" fillId="${fill}" borderId="${st.border ? 1 : 0}" xfId="0" applyNumberFormat="1" applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1">${align}</xf>`;
  });
  const numXml = nums.map((f, i) => `<numFmt numFmtId="${164 + i}" formatCode="${f.replace(/"/g, "&quot;")}"/>`).join("");
  /** @param {string} tag @param {string[]} list */
  const group = (tag, list) => `<${tag} count="${list.length}">${list.join("")}</${tag}>`;
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><numFmts count="${nums.length}">${numXml}</numFmts>${group("fonts", fonts)}${group("fills", fills)}${group("borders", borderXml)}<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>${group("cellXfs", xfs)}<cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles></styleSheet>`;
}

/** @param {string} v @param {string} s @returns {XlsxCell[]} */
const wide = (v, s) => [{ v, s, span: 0 }];
/** 2 dòng đầu trang: tên trang và thông tin nguồn. @param {string} title @param {string} sub @returns {XlsxCell[][]} */
export const titleRows = (title, sub) => [wide(title, "title"), wide(sub, "sub")];
/** @param {string} v */
export const section = v => wide(v, "section");
/** @param {string} v */
export const info = v => wide(v, "info");
/** @param {string} v */
export const group = v => wide(v, "group");
/** @param {string[]} names @returns {XlsxCell[]} */
export const head = names => names.map(v => ({ v, s: "head" }));
/** @param {string} s */
const words = s => (/** @type {string | number} */ v) => ({ v, s });
/** @param {string} s */
const number = s => (/** @type {number} */ v) => ({ v: Math.round(v), s });
export const text = words("text"), mid = words("mid"), num = number("num"), strong = number("strong");
export const sumText = words("sumText"), sumNum = number("sumNum");
/** Nhãn dòng tổng, gộp qua các cột không có số. @param {string} v @param {number} span @returns {XlsxCell} */
export const sumMid = (v, span) => ({ v, s: "sumMid", span });
/** Số chênh lệch: khác 0 thì màu đỏ. @param {number} v */
export const diff = v => number(Math.round(v) ? "diffBad" : "diffOk")(v);
/** @param {number} v */
export const sumDiff = v => number(Math.round(v) ? "sumBad" : "sumOk")(v);
/** @param {number[]} a */
export const total = a => a.reduce((x, y) => x + y, 0);
