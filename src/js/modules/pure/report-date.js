// @chunk reports
// Nhận ngày của báo cáo từ nội dung (Từ ngày … đến ngày …, ngày in, dòng giao dịch) hoặc tên file. Module thuần (tách từ report-text.js, V18.4).

// Tự động dò Ngày/Tháng/Năm từ nội dung hoặc tên file báo cáo để cảnh báo nếu nạp nhầm sang ngày khác hoặc file nhiều ngày
export const DATE_DETECT_PH_SEP = "[\\s:\\-–—,\"';]+";

export const DATE_DETECT_PH_TIME = "\\d{1,2}:\\d{2}(?::\\d{2})?";

export const DATE_DETECT_PH_DATE = "(?:ng[àa]y[\\s:\\-]+)?\\d{1,2}[\\/\\-.]\\d{1,2}[\\/\\-.]\\d{2,4}(?:\\s+\\d{1,2}:\\d{2}(?::\\d{2})?)?";

export const DATE_DETECT_PRINT_HEADER_RE = new RegExp(
  "(?:^|(?<=[\\s,;|\"']))(?:ng[àa]y\\s+(?:in|xu[ấa]t)|(?:in|xu[ấa]t)\\s+(?:b[áa]o\\s+c[áa]o\\s+)?(?:ng[àa]y|l[úu]c|gi[ờo])|th[ờơo]i\\s*gian\\s+(?:in|xu[ấa]t)|(?:l[úu]c|gi[ờo])\\s+(?:in|xu[ấa]t))(?:\\s+b[áa]o\\s+c[áa]o)?" +
  `(?:${DATE_DETECT_PH_SEP}(?:${DATE_DETECT_PH_TIME}(?:(?:[,;\\-–—\"']+[ ]*|[ ]+)${DATE_DETECT_PH_DATE})?|${DATE_DETECT_PH_DATE}))?`,
  "gi"
);

export const DATE_DETECT_MASK_CHUNGTU_RE1 = /(?<![a-zA-ZÀ-ỹ])(?:(?:s[ốo]|m[ãa]|ng[àa]y|lo[ạa]i)\s+)?ch[ứu]ng\s+t[ừu](?:\s+ng[àa]y)?(?![a-zA-ZÀ-ỹ])/gi;

export const DATE_DETECT_MASK_CHUNGTU_RE2 = /(?<![a-z0-9])(?:(?:so|ma|ngay|loai)\s+)?chung\s+tu(?:\s+ngay)?(?![a-z0-9])/gi;

export const DATE_DETECT_SEP = "[\\s:\\-–—,\"';]+";

export const DATE_DETECT_BOUNDARY_LB = "(?:^|(?<=[\\s,;|\"'()]))";

export const DATE_DETECT_FROM_CORE = "(?:(?:t[ừu]|tu)\\s+ng[àa]y|(?:t[ừu]|tu)(?=[ \\u00A0\"'\\r\\n]*(?:[:\\-–—,;\t]|\\d{1,2}[\\/\\-]\\d{1,2}[\\/\\-]20\\d{2})))";

export const DATE_DETECT_FROM_LBL = `${DATE_DETECT_BOUNDARY_LB}${DATE_DETECT_FROM_CORE}`;

export const DATE_DETECT_TO_LBL = "(?:(?:đ[ếe]n|den|t[ớo]i|toi)(?:\\s+ng[àa]y)?)";

export const DATE_DETECT_MID_GAP = "[\\s\"',;]*";

export const DATE_DETECT_ONE_LINE_RANGE_RE = new RegExp(
  `${DATE_DETECT_FROM_LBL}${DATE_DETECT_SEP}(\\d{1,2})[\\/\\-](\\d{1,2})[\\/\\-](20\\d{2})(?:\\s+\\d{1,2}:\\d{2}(?::\\d{2})?)?${DATE_DETECT_MID_GAP}(?:[-–—>]+\\s*(?:${DATE_DETECT_TO_LBL}${DATE_DETECT_SEP})?|${DATE_DETECT_TO_LBL}${DATE_DETECT_SEP})(\\d{1,2})[\\/\\-](\\d{1,2})[\\/\\-](20\\d{2})`,
  "i"
);

export const DATE_DETECT_FROM_RE = new RegExp(`${DATE_DETECT_FROM_LBL}${DATE_DETECT_SEP}(\\d{1,2})[\\/\\-](\\d{1,2})[\\/\\-](20\\d{2})`, "i");

export const DATE_DETECT_TO_RE = new RegExp(`${DATE_DETECT_BOUNDARY_LB}${DATE_DETECT_TO_LBL}${DATE_DETECT_SEP}(\\d{1,2})[\\/\\-](\\d{1,2})[\\/\\-](20\\d{2})`, "i");

export const DATE_DETECT_STRIP_RANGE_RE = new RegExp(`${DATE_DETECT_BOUNDARY_LB}(?:${DATE_DETECT_FROM_CORE}|${DATE_DETECT_TO_LBL})${DATE_DETECT_SEP}\\d{1,2}[\\/\\-]\\d{1,2}[\\/\\-]20\\d{2}`, "gi");

export const DATE_DETECT_SINGLE_RE = new RegExp(`${DATE_DETECT_BOUNDARY_LB}ng[àa]y(?:\\s+(?:b[áa]o\\s+c[áa]o|l[ậa]p|giao\\s+d[ịi]ch))?${DATE_DETECT_SEP}(\\d{1,2})[\\/\\-](\\d{1,2})[\\/\\-](20\\d{2})`, "i");

export const DATE_DETECT_COL_A_RE = /^\s*["']?(\d{1,2})[\/\-](\d{1,2})[\/\-](20\d{2})(?=$|[\s"'T,;:_])/;

/** @typedef {{ day: number, month: number, year: number }} DMY */

/**
 * Tự động dò ngày/tháng/năm của báo cáo từ nội dung hoặc tên file.
 * @param {unknown} lines
 * @param {unknown} fileName
 * @returns {{ day: number, month: number, year: number, source: string, isRange: boolean, fromDate?: DMY, toDate?: DMY } | null}
 */
export function detectReportDateFromText(lines, fileName) {
  /** @param {number} d @param {number} m @param {number} y */
  const isValidDMY = (d, m, y) => {
    if (y < 2020 || y > 2099 || m < 1 || m > 12 || d < 1 || d > 31) return false;
    const dt = new Date(y, m - 1, d);
    return dt.getFullYear() === y && (dt.getMonth() + 1) === m && dt.getDate() === d;
  };
  const allLines = Array.isArray(lines) ? lines : [];
  const topLines = allLines.slice(0, 80);
  const printHeaderRe = DATE_DETECT_PRINT_HEADER_RE;
  /** @param {unknown} str */
  const maskChungTu = (str) => String(str || "")
    .replace(DATE_DETECT_MASK_CHUNGTU_RE1, " chung_tu ")
    .replace(DATE_DETECT_MASK_CHUNGTU_RE2, " chung_tu ");
  const reOneLineRange = DATE_DETECT_ONE_LINE_RANGE_RE;
  const reFrom = DATE_DETECT_FROM_RE;
  const reTo = DATE_DETECT_TO_RE;
  const reStripRange = DATE_DETECT_STRIP_RANGE_RE;
  const reSingle = DATE_DETECT_SINGLE_RE;

  // Ưu tiên 1: Dòng "Từ ngày / Đến ngày: DD/MM/YYYY" hoặc "Ngày ...: DD/MM/YYYY" ở phần đầu báo cáo
  /** @typedef {{ day: number, month: number, year: number }} DMY */
  /** @type {DMY | null} */ let fromDate = null;
  /** @type {DMY | null} */ let toDate = null;
  /** @type {DMY | null} */ let singleDate = null;
  for (const l of topLines) {
    const cleanLine = maskChungTu(String(l || "").normalize("NFC").replace(printHeaderRe, " "));
    if (!fromDate && !toDate) {
      const mOneLineRange = cleanLine.match(reOneLineRange);
      if (mOneLineRange) {
        const d1 = parseInt(mOneLineRange[1], 10), mo1 = parseInt(mOneLineRange[2], 10), y1 = parseInt(mOneLineRange[3], 10);
        const d2 = parseInt(mOneLineRange[4], 10), mo2 = parseInt(mOneLineRange[5], 10), y2 = parseInt(mOneLineRange[6], 10);
        if (isValidDMY(d1, mo1, y1)) fromDate = { day: d1, month: mo1, year: y1 };
        if (isValidDMY(d2, mo2, y2)) toDate = { day: d2, month: mo2, year: y2 };
      }
    }
    if (!fromDate) {
      const mf = cleanLine.match(reFrom);
      if (mf) {
        const d = parseInt(mf[1], 10), mo = parseInt(mf[2], 10), y = parseInt(mf[3], 10);
        if (isValidDMY(d, mo, y)) fromDate = { day: d, month: mo, year: y };
      }
    }
    if (!toDate) {
      const mt = cleanLine.match(reTo);
      if (mt) {
        const d = parseInt(mt[1], 10), mo = parseInt(mt[2], 10), y = parseInt(mt[3], 10);
        if (isValidDMY(d, mo, y)) toDate = { day: d, month: mo, year: y };
      }
    }
    if (!singleDate) {
      const strippedRange = cleanLine.replace(reStripRange, " ");
      const ms = strippedRange.match(reSingle);
      if (ms) {
        const d = parseInt(ms[1], 10), mo = parseInt(ms[2], 10), y = parseInt(ms[3], 10);
        if (isValidDMY(d, mo, y)) singleDate = { day: d, month: mo, year: y };
      }
    }
  }
  if (fromDate && toDate) {
    if (fromDate.day !== toDate.day || fromDate.month !== toDate.month || fromDate.year !== toDate.year) {
      return { day: fromDate.day, month: fromDate.month, year: fromDate.year, source: "nội dung báo cáo", isRange: true, fromDate, toDate };
    }
    return { ...fromDate, source: "nội dung báo cáo", isRange: false };
  }
  const one = fromDate || toDate;
  if (one) {
    return { ...one, source: "nội dung báo cáo", isRange: false };
  }
  if (singleDate) {
    return { ...singleDate, source: "nội dung báo cáo", isRange: false };
  }
  // Ưu tiên 2: Dòng giao dịch có ngày ở cột đầu (VD: 27/11/2026 08:24) — quét toàn bộ dòng để không bỏ sót chuyển ngày sau dòng 80
  /** @type {DMY | null} */ let firstTx = null;
  /** @type {DMY | null} */ let minTx = null;
  /** @type {DMY | null} */ let maxTx = null;
  let minTxKey = Infinity, maxTxKey = -Infinity;
  for (let li = 0; li < allLines.length; li++) {
    const ln = String(allLines[li] || "");
    const m2 = ln.match(DATE_DETECT_COL_A_RE);
    if (m2) {
      const d = parseInt(m2[1], 10), mo = parseInt(m2[2], 10), y = parseInt(m2[3], 10);
      if (isValidDMY(d, mo, y)) {
        const dt = { day: d, month: mo, year: y };
        const key = y * 10000 + mo * 100 + d;
        if (!firstTx) firstTx = dt;
        if (key < minTxKey) { minTxKey = key; minTx = dt; }
        if (key > maxTxKey) { maxTxKey = key; maxTx = dt; }
      }
    }
  }
  if (firstTx) {
    if (minTx && maxTx && minTxKey !== maxTxKey) {
      return { day: minTx.day, month: minTx.month, year: minTx.year, source: "dòng giao dịch", isRange: true, fromDate: minTx, toDate: maxTx };
    }
    return { ...firstTx, source: "dòng giao dịch", isRange: false };
  }
  // Ưu tiên 3: Ngày trong tên file (2026-12-06, 06-12-2026, YYYYMMDD 20261206 / 202612060958 / 20261206095841, DDMMYYYY 06122026)
  const fn = String(fileName || "");
  if (fn) {
    for (const mIso of fn.matchAll(/(?<!\d)(20\d{2})[-_.](\d{1,2})[-_.](\d{1,2})(?!\d)/g)) {
      const y = parseInt(mIso[1], 10), mo = parseInt(mIso[2], 10), d = parseInt(mIso[3], 10);
      if (isValidDMY(d, mo, y)) return { day: d, month: mo, year: y, source: "tên file", isRange: false };
    }
    for (const mDmySep of fn.matchAll(/(?<!\d)(\d{1,2})[-_.](\d{1,2})[-_.](20\d{2})(?!\d)/g)) {
      const d = parseInt(mDmySep[1], 10), mo = parseInt(mDmySep[2], 10), y = parseInt(mDmySep[3], 10);
      if (isValidDMY(d, mo, y)) return { day: d, month: mo, year: y, source: "tên file", isRange: false };
    }
    for (const mYmd of fn.matchAll(/(?<!\d)(20\d{2})(0[1-9]|1[0-2])(0[1-9]|[12]\d|3[01])(?=(?!\d)|(?:[01]\d|2[0-3])[0-5]\d(?:[0-5]\d)?(?!\d))/g)) {
      const y = parseInt(mYmd[1], 10), mo = parseInt(mYmd[2], 10), d = parseInt(mYmd[3], 10);
      if (isValidDMY(d, mo, y)) return { day: d, month: mo, year: y, source: "tên file", isRange: false };
    }
    for (const mCompact of fn.matchAll(/(?<!\d)(0[1-9]|[12]\d|3[01])(0[1-9]|1[0-2])(20\d{2})(?!\d)/g)) {
      const d = parseInt(mCompact[1], 10), mo = parseInt(mCompact[2], 10), y = parseInt(mCompact[3], 10);
      if (isValidDMY(d, mo, y)) return { day: d, month: mo, year: y, source: "tên file", isRange: false };
    }
  }
  return null;
}
