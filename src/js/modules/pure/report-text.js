// Đọc chữ trong file báo cáo: tách dòng, nhận ngày, đọc số kiểu Việt Nam, tách tên nhân viên, đọc báo cáo CK DV / ERP.
// Module thuần: chỉ nhận chữ và trả kết quả, không đọc trạng thái app.

import { MAX_MONEY_ABS } from "./app-constants.js";
import { clampMoneyInt, cleanTextCap } from "./data-sanitize.js";

export const IMPORT_MAX_MONEY_ABS = (typeof MAX_MONEY_ABS === "number" && Number.isFinite(MAX_MONEY_ABS) && MAX_MONEY_ABS > 0) ? MAX_MONEY_ABS : 1000000000000;

/** @param {unknown} v @returns {number} */
export function clampImportMoneyInt(v) {
  if (typeof clampMoneyInt === "function") return clampMoneyInt(v);
  const n = Number(v);
  if (!Number.isFinite(n)) return 0;
  const r = Math.round(n);
  if (r === 0) return 0;
  if (r > IMPORT_MAX_MONEY_ABS) return IMPORT_MAX_MONEY_ABS;
  if (r < -IMPORT_MAX_MONEY_ABS) return -IMPORT_MAX_MONEY_ABS;
  return r;
}

/**
 * @param {unknown} str
 * @param {string} chTarget
 * @param {boolean} [useTargetOnlyStop]
 * @param {boolean} [allowLeadingSpace]
 * @returns {{ count: number, unclosed: boolean, badClose: boolean, quotedNewlines: number, cleanQuotedNewlines: number, hasCrossLineBadClose: boolean, quotedTargets: number }}
 */
export function scanDelimitedQuotes(str, chTarget, useTargetOnlyStop, allowLeadingSpace) {
  const s = String(str || "");
  let n = 0, inQuotes = false, atFieldStart = true, badClose = false, quotedNewlines = 0, quotedTargets = 0;
  let spanNewlines = 0, spanBadClose = false, cleanQuotedNewlines = 0, hasCrossLineBadClose = false;
  for (let i = 0; i < s.length; i++) {
    const ch = s[i];
    if (inQuotes) {
      if (ch === '"') {
        if (s[i + 1] === '"') {
          i++;
        } else {
          inQuotes = false;
          atFieldStart = false;
          let j = i + 1;
          while (j < s.length && s[j] === " ") j++;
          if (j < s.length) {
            if (useTargetOnlyStop) {
              if (s[j] !== chTarget && s[j] !== "\r" && s[j] !== "\n") { badClose = true; spanBadClose = true; }
            } else if (s[j] !== "," && s[j] !== ";" && s[j] !== "\t" && s[j] !== "\r" && s[j] !== "\n") {
              badClose = true;
              spanBadClose = true;
            }
          }
          if (spanNewlines > 0) {
            if (spanBadClose) hasCrossLineBadClose = true;
            else cleanQuotedNewlines += spanNewlines;
          }
        }
      } else if (ch === "\\" && s[i + 1] === '"') {
        let j = i + 2;
        while (j < s.length && s[j] === " ") j++;
        const after = s[j];
        const isBoundary = after === undefined || after === "\r" || after === "\n"
          || (useTargetOnlyStop ? after === chTarget : (after === "," || after === ";" || after === "\t"));
        if (!isBoundary) i++;
      } else if (ch === "\n" || (ch === "\r" && s[i + 1] !== "\n")) {
        quotedNewlines++;
        spanNewlines++;
      } else if (ch === chTarget) {
        quotedTargets++;
      }
    } else {
      if (ch === '"') {
        if (atFieldStart) {
          inQuotes = true;
          atFieldStart = false;
          spanNewlines = 0;
          spanBadClose = false;
        }
      } else if (ch === chTarget) {
        n++;
        atFieldStart = true;
      } else if (ch === "," || ch === ";" || ch === "\t" || ch === "\r" || ch === "\n") {
        atFieldStart = true;
      } else if (allowLeadingSpace && ch === " ") {
        // giữ nguyên atFieldStart khi dấu ngoặc toàn chuỗi hợp lệ
      } else {
        atFieldStart = false;
      }
    }
  }
  return { count: n, unclosed: inQuotes, badClose, quotedNewlines, cleanQuotedNewlines, hasCrossLineBadClose, quotedTargets };
}

// Tách cột chuẩn cho TSV (Excel .xlsx), CSV dấu chấm phẩy (;), và CSV dấu phẩy chuẩn RFC-4180 (có dấu ngoặc kép "13,129,656")
/** @param {unknown} line @returns {string[]} */
export function splitReportLine(line) {
  const s = String(line || "");
  const qCheck = s.includes('"') ? scanDelimitedQuotes(s, ",", false, true) : null;
  const allowLeadSp = !!(qCheck && !qCheck.unclosed && !qCheck.badClose);
  /** @param {string} str @param {string} chTarget */
  const countUnquoted = (str, chTarget) => scanDelimitedQuotes(str, chTarget, true, allowLeadSp);
  /** @param {string} str @param {string} delim */
  const parseDelimited = (str, delim) => {
    /** @type {string[]} */
    const out = [];
    let cur = "", inQuotes = false, atFieldStart = true;
    for (let i = 0; i < str.length; i++) {
      const ch = str[i];
      if (inQuotes) {
        if (ch === '"') {
          if (str[i + 1] === '"') { cur += '"'; i++; }
          else { inQuotes = false; atFieldStart = false; }
        } else if (ch === "\\" && str[i + 1] === '"') {
          let j = i + 2;
          while (j < str.length && str[j] === " ") j++;
          const after = str[j];
          if (after !== undefined && after !== delim && after !== "\r" && after !== "\n") {
            cur += '"';
            i++;
          } else {
            cur += ch;
          }
        } else {
          cur += ch;
        }
      } else {
        if (ch === '"') {
          if (atFieldStart) {
            inQuotes = true;
            atFieldStart = false;
          } else {
            cur += ch;
            atFieldStart = false;
          }
        } else if (ch === delim) {
          out.push(cur.trim());
          cur = "";
          atFieldStart = true;
        } else if (allowLeadSp && ch === " ") {
          cur += ch;
        } else {
          cur += ch;
          atFieldStart = false;
        }
      }
    }
    out.push(cur.trim());
    return out;
  };
  const tabInfo = countUnquoted(s, "\t");
  const semiInfo = countUnquoted(s, ";");
  const commaInfo = countUnquoted(s, ",");
  if (tabInfo.count > 0) {
    return (tabInfo.unclosed || tabInfo.badClose || tabInfo.quotedTargets > 0) ? s.split("\t") : parseDelimited(s, "\t");
  }
  if (semiInfo.count > 0 && semiInfo.count >= commaInfo.count) return parseDelimited(s, ";");
  if (commaInfo.count > 0) return parseDelimited(s, ",");
  if (s.includes("\t")) return s.split("\t");
  return [s.trim()];
}

/** @param {unknown} str @returns {number} */
export function parseNumberVN(str) {
  if (str === null || str === undefined) return NaN;
  let s = String(str).trim().replace(/[\u2212\u2013\u2014]/g, "-");
  if (!s || /[/:]/.test(s)) return NaN;
  const parenMatch = /^\(\s*([^()]+?)\s*\)$/.exec(s);
  if (parenMatch) {
    const inner = parseNumberVN(parenMatch[1]);
    return Number.isFinite(inner) ? -Math.abs(inner) : NaN;
  }
  s = s.replace(/^[₫đ]\s*(?=[\d-])/i, "")
       .replace(/(?:^|\s)(?:vnđ|vnd)(?=\s|$|[-\d])/gi, " ")
       .replace(/(?:vnđ|vnd|[₫đ])(?=\s|$|-)/gi, "")
       .trim();
  if (!s) return NaN;
  let negTrail = false;
  if (!s.startsWith("-") && /^(.+?)\s*-$/.test(s)) {
    negTrail = true;
    s = s.replace(/\s*-$/, "").trim();
  }
  if (!s) return NaN;
  // Hỗ trợ số dạng khoa học (VD: 7.1298E7) hoặc số chuẩn Excel (VD: 71298000.0), tránh nhầm "500.000" kiểu nghìn VN thành 500
  if (/^-?\d+(\.\d+)?([eE][+-]?\d+)?$/.test(s) && !/^-?\d{1,3}\.\d{3}$/.test(s)) {
    const n = Number(s);
    return Number.isFinite(n) ? (negTrail ? -Math.abs(n) : n) : NaN;
  }
  // Bỏ qua chuỗi có chữ cái (không phải số)
  if (/[a-zA-ZÀ-ỹ]/.test(s)) return NaN;
  const clean = s.replace(/[^\d.,-]/g, "");
  if (!clean || clean === "-") return NaN;
  const normalized = clean.replace(/[.,](?=\d{3}(\D|$))/g, "").replace(",", ".");
  const n = Number(normalized);
  return Number.isFinite(n) ? (negTrail ? -Math.abs(n) : n) : NaN;
}

/** @param {unknown} s @returns {string} */
export function normalizeStr(s) {
  return String(s || "").toLowerCase().replace(/\s+/g, " ").trim();
}

/** @param {unknown} val @returns {boolean} */
export function isPlaceholderBccsToken(val) {
  let n = stripAccentsVN(val);
  if (!n) return true;
  n = n.replace(/(?<=^|[^a-z0-9])n\s*[\/.\-]\s*a(?=$|[^a-z0-9])/g, "na");
  const words = n.split(/[^a-z0-9]+/).filter(Boolean);
  if (!words.length) return true;
  const ph = new Set(["null", "undefined", "na", "none"]);
  return words.every(w => ph.has(w));
}

/** @param {unknown} headerText @returns {boolean} */
export function isBccsPipeHeaderStr(headerText) {
  return /^\d{4,}\s*\|/.test(String(headerText || "").trim());
}

/** @param {unknown} headerText @returns {{ fullHeader: string, userFull: string, userShort: string, fullName: string } | null} */
export function extractBccsUserInfo(headerText) {
  // Dạng: "2200240005 | NVMAU01_HNI_NVBH_DLXNK - Nguyễn Văn A"
  const m = String(headerText || "").trim().match(/^\d{4,}\s*\|\s*(.+)$/);
  if (!m) return null;
  const fullHeader = m[0].trim();
  const rhs = m[1].trim();
  let rawUserFull = rhs;
  let rawFullName = "";
  const spaceDashIdx = rhs.search(/\s+-\s+/);
  if (spaceDashIdx >= 0) {
    rawUserFull = rhs.slice(0, spaceDashIdx).trim();
    rawFullName = rhs.slice(spaceDashIdx).replace(/^\s+-\s+/, "").trim();
  } else {
    const dashIdx = rhs.indexOf("-");
    if (dashIdx >= 0) {
      rawUserFull = rhs.slice(0, dashIdx).trim();
      rawFullName = rhs.slice(dashIdx + 1).trim();
    }
  }
  const userShortRaw = rawUserFull ? rawUserFull.split("_")[0].trim() : "";
  const userBad = isPlaceholderBccsToken(rawUserFull) || isPlaceholderBccsToken(userShortRaw);
  const nameBad = isPlaceholderBccsToken(rawFullName);
  if (userBad && nameBad) return null;
  const userFull = userBad ? "" : rawUserFull;
  const userShort = userFull ? userFull.split("_")[0].trim() : "";
  const fullName = nameBad ? "" : rawFullName;
  if (!userFull && !fullName) return null;
  return { fullHeader, userFull, userShort, fullName };
}

/** @param {any} st @returns {boolean} */
export function isConfiguredSlot(st) {
  if (!st) return false;
  const hasCode = !!(st.erpCode && st.erpCode.trim()) || (Array.isArray(st.erpHashes) && st.erpHashes.length > 0);
  const hasBccs = !!(st.bccs && st.bccs.trim());
  const nm = normalizeStr(st.name);
  const hasRealName = !!(nm && !/^nv\s*\d$/.test(nm));
  return hasCode || hasBccs || hasRealName;
}

/** @param {unknown} s @returns {string} */
export function stripAccentsVN(s) {
  return normalizeStr(s).normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/đ/g, "d");
}

/** @param {unknown} haystack @param {unknown} needle @returns {boolean} */
export function containsWholeWord(haystack, needle) {
  const n = String(needle || "");
  if (!n) return false;
  const esc = n.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return new RegExp(`(^|[^a-z0-9])${esc}($|[^a-z0-9])`).test(String(haystack || ""));
}

/** @param {unknown} haystack @param {unknown} needle @returns {boolean} */
export function containsWholeWordVN(haystack, needle) {
  const h = String(haystack || "").normalize("NFC");
  const n = String(needle || "").normalize("NFC");
  if (!h || !n) return false;
  const esc = n.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return new RegExp(`(?:^|[^\\p{L}\\p{N}])${esc}(?:$|[^\\p{L}\\p{N}])`, "u").test(h);
}

// Nhận diện chính xác dòng TỔNG CỘNG / TỒN TIỀN / TIÊU ĐỀ PHỤ ở BẤT KỲ cột nhãn nào (chống lấy nhầm dòng Tổng thành nhân viên!)
/** @param {unknown} cols @param {unknown} [line] @returns {boolean} */
export function isReportSummaryRow(cols, line) {
  /** @type {string[]} */
  const checkCells = [];
  if (Array.isArray(cols)) {
    for (let i = 0; i < Math.min(cols.length, 4); i++) {
      const c = String(cols[i] || "").trim();
      if (c) checkCells.push(stripAccentsVN(c));
    }
  }
  if (!checkCells.length && line) {
    checkCells.push(stripAccentsVN(line));
  }
  for (const t of checkCells) {
    const clean = t.replace(/[:\-–—.,]+$/g, "").trim();
    if (!clean) continue;
    if (
      clean === "tong" ||
      clean === "cong" ||
      clean === "total" ||
      clean === "subtotal" ||
      clean === "grand total" ||
      clean.startsWith("tong cong") ||
      clean.startsWith("tong so") ||
      clean.startsWith("tong tien") ||
      clean.startsWith("tong doanh so") ||
      clean.startsWith("tong doanh thu") ||
      clean.startsWith("tong thanh toan") ||
      clean.startsWith("tong phat sinh") ||
      clean.startsWith("cong nhom") ||
      clean.startsWith("ton tien") ||
      clean.startsWith("so du") ||
      /^tong\s*[:(]/.test(t) ||
      /^cong\s*[:(]/.test(t)
    ) {
      return true;
    }
  }
  return false;
}

/** @param {unknown[]} cols @param {number} ghiCoColIdx @returns {boolean} */
export function isCkDvTotalOrSummaryRow(cols, ghiCoColIdx) {
  const c0 = stripAccentsVN(cols[0] || "");
  if (/^(tong|tong cong|tong ghi co|tong phat sinh|cong phat sinh|cong|so du cuoi|so du dau)/.test(c0)) return true;
  const checkBefore = cols.slice(0, Math.max(1, ghiCoColIdx)).map(c => stripAccentsVN(c)).join(" ").trim();
  if (/(^|\s)(tong cong|tong ghi co|tong phat sinh|cong phat sinh|so du cuoi|so du dau)(?=\s|:|$)/.test(checkBefore)) return true;
  if (c0.startsWith("tong:") || c0 === "tong") return true;
  return false;
}

// Tự động nhận diện mã bút toán nộp tiền mặt tại quầy (TT...) để LOẠI TRỪ, KHÔNG lấy vào dữ liệu CK DV
// TK đối ứng dạng 815118…1557 (6 số đầu 815118, 4 số cuối 1557) = Nộp tiền qua máy CRM
/** @param {unknown} counterAcc @returns {boolean} */
export function isCrmDepositAcc(counterAcc) {
  const acc = String(counterAcc || "").replace(/[\s.\-]/g, "").toUpperCase();
  return /^815118[0-9X*]*1557$/.test(acc) && acc.length >= 11;
}

/** @param {unknown} ref @param {unknown} counterAcc @param {unknown} desc @param {unknown} [cols] @returns {{ excluded: boolean, crm?: boolean, reason: string }} */
export function detectCounterCashDeposit(ref, counterAcc, desc, cols) {
  const refClean = String(ref || "").trim().toUpperCase();
  if (isCrmDepositAcc(counterAcc)) {
    return { excluded: true, crm: true, reason: "Nộp tiền CRM" };
  }
  // 1. Mã bút toán giao dịch quầy chuẩn ngân hàng MB (T24 Teller Transaction): TT + dãy số/ký tự (VD: TT26331404359783)
  if (/^TT[0-9A-Z]{4,}$/.test(refClean)) {
    return { excluded: true, reason: `Mã bút toán ${refClean} (nộp tiền tại quầy)` };
  }
  // 2. Dự phòng trường hợp copy-paste lệch cột: quét toàn bộ các ô trên dòng xem có mã bút toán TT + >=6 chữ số không
  if (Array.isArray(cols)) {
    for (let i = 0; i < cols.length; i++) {
      const cellUp = String(cols[i] || "").trim().toUpperCase();
      if (/^TT\d{6,}[0-9A-Z]*$/.test(cellUp)) {
        return { excluded: true, reason: `Mã bút toán ${cellUp} (nộp tiền tại quầy)` };
      }
    }
  }
  // 3. Dự phòng bổ sung: không phải bút toán FT chuyển khoản, không có TK đối ứng, và mô tả ghi rõ nộp tiền mặt tại quầy
  const accClean = String(counterAcc || "").trim();
  if (!refClean.startsWith("FT") && !accClean) {
    const descNorm = stripAccentsVN(desc || "");
    if (/\b(nop tien mat|nop tm|tai quay|nop quy|teller)\b/.test(descNorm)) {
      return { excluded: true, reason: "Giao dịch nộp tiền mặt tại quầy (không có TK đối ứng)" };
    }
  }
  return { excluded: false, reason: "" };
}

/** @param {any} lines @returns {{ ok: boolean, error?: string, total?: number, count?: number, items?: HniBankTxn[], excludedItems?: HniBankTxn[], excludedTotal?: number }} */
export function parseCkDvBankReport(lines) {
  let headerLineIdx = -1;
  let ghiCoColIdx = -1;
  let dateColIdx = -1;
  let counterAccColIdx = -1;
  let refColIdx = -1;
  let descColIdx = -1;

  for (let i = 0; i < lines.length; i++) {
    const cols = splitReportLine(lines[i]);
    const nonEmpty = cols.filter(c => c.trim()).length;
    if (nonEmpty < 2) continue;
    const foundGhiCo = cols.findIndex(c => {
      const t = stripAccentsVN(c);
      return t === "ghi co" || (t.includes("ghi co") && !t.includes("tong"));
    });
    if (foundGhiCo >= 0) {
      headerLineIdx = i;
      ghiCoColIdx = foundGhiCo;
      cols.forEach((c, idx) => {
        const t = stripAccentsVN(c);
        if (dateColIdx < 0 && t.includes("ngay giao dich")) dateColIdx = idx;
        else if (counterAccColIdx < 0 && t.includes("tai khoan doi ung")) counterAccColIdx = idx;
        else if (refColIdx < 0 && t.includes("but toan")) refColIdx = idx;
        else if (descColIdx < 0 && (t === "mo ta" || t.includes("mo ta") || t.includes("noi dung"))) descColIdx = idx;
      });
      if (dateColIdx < 0) dateColIdx = 0;
      break;
    }
  }

  // Fallback nếu người dùng copy-paste các dòng giao dịch mà không copy dòng tiêu đề
  let startIdx = headerLineIdx + 1;
  if (ghiCoColIdx < 0) {
    const looksLikeBankTable = lines.some((/** @type {unknown} */ l) => {
      const cols = splitReportLine(l);
      return cols.length >= 6 && /^\d{1,2}\/\d{1,2}\/\d{4}/.test((cols[0] || "").trim());
    });
    if (looksLikeBankTable) {
      startIdx = 0;
      dateColIdx = 0;
      ghiCoColIdx = 4;
      counterAccColIdx = 6;
      refColIdx = 7;
      descColIdx = 8;
    } else {
      return { ok: false, error: "Không tìm thấy cột [Ghi có] trong file/dữ liệu nạp! Hãy chọn đúng file Báo cáo chi tiết số dư tài khoản ngân hàng." };
    }
  }

  let totalGhiCo = 0;
  let excludedTotal = 0;
  let scannedTxRows = 0;
  /** @type {HniBankTxn[]} */
  const items = [];
  /** @type {HniBankTxn[]} */
  const excludedItems = [];

  for (let i = startIdx; i < lines.length; i++) {
    const cols = splitReportLine(lines[i]);
    if (!cols.some(c => c.trim())) continue;
    if (isCkDvTotalOrSummaryRow(cols, ghiCoColIdx)) continue;

    const rawCell = cols[ghiCoColIdx];
    const amt = parseNumberVN(rawCell);
    if (isNaN(amt)) continue;
    scannedTxRows++;

    if (amt > 0) {
      const rounded = clampImportMoneyInt(amt);
      /** @type {HniBankTxn} */
      const txObj = {
        date: dateColIdx >= 0 ? cleanTextCap((cols[dateColIdx] || "").trim(), 40) : "",
        counterAcc: counterAccColIdx >= 0 ? cleanTextCap((cols[counterAccColIdx] || "").trim(), 60) : "",
        ref: refColIdx >= 0 ? cleanTextCap((cols[refColIdx] || "").trim(), 60) : "",
        desc: descColIdx >= 0 ? cleanTextCap((cols[descColIdx] || "").trim(), 260) : "",
        amount: rounded
      };
      const cashCheck = detectCounterCashDeposit(txObj.ref, txObj.counterAcc, txObj.desc, cols);
      if (cashCheck.excluded) {
        excludedTotal = clampImportMoneyInt(excludedTotal + rounded);
        excludedItems.push({ ...txObj, reason: cashCheck.reason, ...(cashCheck.crm ? { crm: true } : {}) });
        continue;
      }
      totalGhiCo = clampImportMoneyInt(totalGhiCo + rounded);
      items.push(txObj);
    }
  }

  if (scannedTxRows === 0) {
    return { ok: false, error: "Không tìm thấy dòng giao dịch nào trong cột [Ghi có] (đã bỏ qua dòng Tổng cộng ở cuối)." };
  }

  return { ok: true, total: totalGhiCo, count: items.length, items, excludedItems, excludedTotal };
}

/** @param {any} lines @returns {{ isProductSummary: true, totalRev: number, itemsSum: number, summaryRev: number | null, itemCount: number, qtyOut: number, qtyRet: number } | null} */
export function parseErpProductSummary(lines) {
  let hasProductTitle = false;
  let headerRowIdx = -1;
  let maSpCol = -1, tenSpCol = -1, revCol = -1, qtyOutCol = -1, qtyRetCol = -1;
  let hasStaffCol = false;
  for (let i = 0; i < Math.min((lines || []).length, 60); i++) {
    const lineNoAcc = stripAccentsVN(lines[i]);
    if (lineNoAcc.includes("bao cao tong hop ban hang")) hasProductTitle = true;
    const cols = splitReportLine(lines[i]);
    cols.forEach(c => {
      const t = stripAccentsVN(c);
      if (t === "ma nhan vien" || t === "ho ten nhan vien" || t === "ten nhan vien" || t === "nhan vien ban" || t === "thu ngan" || t === "nguoi tao") hasStaffCol = true;
    });
    if (headerRowIdx < 0 && cols.filter(c => c.trim()).length >= 3) {
      let cMa = -1, cTen = -1, cRev = -1, cOut = -1, cRet = -1;
      cols.forEach((c, ci) => {
        const t = stripAccentsVN(c);
        if (t === "ma san pham" || t === "ma sp" || t === "masp") cMa = ci;
        else if (t === "ten san pham" || t === "ten sp" || t === "tensp") cTen = ci;
        else if (t === "doanh thu" || t === "tong doanh thu" || t === "thanh tien") cRev = ci;
        else if (t === "sl xuat" || t === "so luong xuat") cOut = ci;
        else if (t === "sl tra" || t === "so luong tra") cRet = ci;
      });
      if (cRev >= 0 && (cMa >= 0 || cTen >= 0)) {
        headerRowIdx = i;
        maSpCol = cMa; tenSpCol = cTen; revCol = cRev; qtyOutCol = cOut; qtyRetCol = cRet;
      }
    }
  }
  if (hasStaffCol || headerRowIdx < 0 || revCol < 0 || (!hasProductTitle && (maSpCol < 0 || tenSpCol < 0))) return null;
  let itemCount = 0, itemsSum = 0, qtyOut = 0, qtyRet = 0;
  /** @type {number | null} */
  let summaryRev = null;
  for (let i = headerRowIdx + 1; i < lines.length; i++) {
    const line = lines[i];
    const lineNoAcc = stripAccentsVN(line);
    if ((lineNoAcc.includes("ma san pham") || lineNoAcc.includes("ten san pham")) && lineNoAcc.includes("doanh thu")) continue;
    const cols = splitReportLine(line);
    if (isReportSummaryRow(cols, line)) {
      const v = parseNumberVN(cols[revCol]);
      if (!isNaN(v) && summaryRev === null) summaryRev = clampImportMoneyInt(v);
      continue;
    }
    const code = maSpCol >= 0 ? String(cols[maSpCol] || "").trim() : "";
    const name = tenSpCol >= 0 ? String(cols[tenSpCol] || "").trim() : "";
    if (!code && !name) continue;
    const rev = parseNumberVN(cols[revCol]);
    if (isNaN(rev)) continue;
    itemCount++;
    itemsSum = clampImportMoneyInt(itemsSum + clampImportMoneyInt(rev));
    if (qtyOutCol >= 0) { const q = parseNumberVN(cols[qtyOutCol]); if (!isNaN(q)) qtyOut += Math.round(q); }
    if (qtyRetCol >= 0) { const q = parseNumberVN(cols[qtyRetCol]); if (!isNaN(q)) qtyRet += Math.round(q); }
  }
  if (!itemCount && summaryRev === null) return null;
  const totalRev = clampImportMoneyInt((summaryRev !== null && (itemsSum === 0 || Math.abs(summaryRev) >= Math.abs(itemsSum))) ? summaryRev : itemsSum);
  return { isProductSummary: true, totalRev, itemsSum, summaryRev, itemCount, qtyOut, qtyRet };
}
