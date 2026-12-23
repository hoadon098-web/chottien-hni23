// @chunk reports
// Bộ đọc báo cáo ERP và Báo cáo Thẻ (tách từ 09-process-uploaded-report.js để tuân thủ luật E <= 900 dòng).
import { CARD_RULES } from "../pure/app-constants.js";
import { doesStaffMatchErpToken } from "../pure/erp-hash.js";
import { sha256Hex } from "../pure/password-hash.js";
import { clampImportMoneyInt, isReportSummaryRow, normalizeStr, parseNumberVN, splitReportLine, stripAccentsVN } from "../pure/report-text.js";
import { getPreparedStaffMatcher } from "./05-staff-matching.js";
import { extractUnknownStaffInfo, matchStaffIndex } from "./05-staff-matching-p2.js";
import { handleCardReportLine } from "./16-card-bccs-parsers.js";

// Đọc báo cáo ERP (doanh thu theo mã NV): dò dòng tiêu đề / cột, cộng tiền cho từng NV đã cấu hình; NV lạ đưa vào danh sách chờ gán.
/** @param {HniReportCtx} rctx */
export function parseErpReportLines(rctx) {
  rctx.knownSums = { erp: Array(9).fill(0) };
  let headerRowIdx = -1;
  let dsbColIdx = -1;
  let maNvColIdx = -1;
  let hoTenColIdx = -1;
  const excludedCols = new Set();

  // 1. Dò CHÍNH XÁC dòng tiêu đề bảng ERP (MÃ NHÂN VIÊN, HỌ TÊN NHÂN VIÊN, SL XUẤT, SL TRẢ, DOANH SỐ BÁN)
  for (let li = 0; li < rctx.lines.length; li++) {
    const cols = splitReportLine(rctx.lines[li]);
    const nonEmptyCols = cols.filter(c => c.trim()).length;
    if (nonEmptyCols < 2) continue;
    const foundDsb = cols.findIndex(c => {
      const t = stripAccentsVN(c);
      return t === "doanh so ban" || t === "doanh so ban hang" || t === "doanh so" || (t.startsWith("doanh so ban") && !t.includes("tong hop"));
    });
    if (foundDsb >= 0) {
      headerRowIdx = li;
      dsbColIdx = foundDsb;
      let cFallbackNv = -1;
      cols.forEach((c, ci) => {
        const t = stripAccentsVN(c);
        if (t === "ma nhan vien" || t === "ma nv" || t === "manv") maNvColIdx = ci;
        else if (t === "ho ten nhan vien" || t === "ho ten" || t === "ten nhan vien" || t === "nhan vien") hoTenColIdx = ci;
        else if ((t === "nv" || t === "nvbh") && cFallbackNv < 0) cFallbackNv = ci;
        else if (
          t === "stt" || t === "tt" || t.startsWith("sl ") || t === "sl" || t.includes("so luong") ||
          t === "don gia" || t === "gia ban" || t === "chiet khau" || t === "vat" || t === "thue vat"
        ) {
          if (ci !== foundDsb) excludedCols.add(ci);
        }
      });
      if (hoTenColIdx < 0 && cFallbackNv >= 0) hoTenColIdx = cFallbackNv;
      break;
    }
  }

  const prepErp = getPreparedStaffMatcher(rctx.m, rctx.day);
  /** @param {string} codeStr */
  const matchesConfiguredErp = (codeStr) => {
    const lc = normalizeStr(codeStr);
    if (prepErp.codeExactMap.has(lc)) return true;
    return prepErp.erpEntries.some((/** @type {HniErpMatchEntry} */ entry) =>
      entry.regexes.some((/** @type {RegExp} */ re) => re.test(lc)) ||
      (entry.hasHashes && typeof doesStaffMatchErpToken === "function" && doesStaffMatchErpToken(entry.st, lc))
    );
  };
  /** @param {number} v @param {number} absAmt */
  const looksLikeUnitPrice = (v, absAmt) =>
    v >= 10000 && v % 1000 === 0 && (v < 100000 || v % 5000 === 0) && absAmt >= v && absAmt % v === 0;

  const headerlessColRoles = new Map();
  if (maNvColIdx < 0 && hoTenColIdx < 0) {
    /** @type {Map<number, { cellStr: string; absAmt: number; nameNorm: string }[]>} */
    const colStats = new Map();
    rctx.lines.forEach((line, li) => {
      if (headerRowIdx >= 0 && li <= headerRowIdx) return;
      const cols = splitReportLine(line);
      const lineNoAcc = stripAccentsVN(line);
      if (lineNoAcc.includes("doanh so ban")) return;
      if (isReportSummaryRow(cols, line)) return;
      let amt = 0, amtCol = -1;
      if (dsbColIdx >= 0) {
        const v = parseNumberVN(cols[dsbColIdx]);
        if (!isNaN(v)) { amt = clampImportMoneyInt(v); amtCol = dsbColIdx; }
      } else {
        for (let i = cols.length - 1; i >= 0; i--) {
          if (excludedCols.has(i)) continue;
          const v = parseNumberVN(cols[i]);
          if (!isNaN(v) && Math.abs(v) >= 1000) { amt = clampImportMoneyInt(v); amtCol = i; break; }
        }
      }
      if (amt === 0) return;
      let lastTextColBeforeAmt = -1;
      const textParts = [];
      const limitCi = amtCol >= 0 ? amtCol : cols.length;
      for (let ci = 0; ci < limitCi; ci++) {
        if (excludedCols.has(ci)) continue;
        const cellStr = String(cols[ci] || "").trim();
        if (!cellStr) continue;
        const strippedUnit = cellStr.replace(/(?:vnđ|vnd|[₫đ])/gi, "").trim();
        if (isNaN(parseNumberVN(cellStr)) && /[a-zA-ZÀ-ỹ]/.test(strippedUnit)) {
          lastTextColBeforeAmt = ci;
          textParts.push(cellStr);
        }
      }
      if (lastTextColBeforeAmt < 0) return;
      const nameNorm = stripAccentsVN(textParts.join(" "));
      const absAmt = Math.abs(amt);
      for (let ci = lastTextColBeforeAmt + 1; ci < limitCi; ci++) {
        if (excludedCols.has(ci)) continue;
        const cellStr = String(cols[ci] || "").trim();
        if (!cellStr) continue;
        let stats = colStats.get(ci);
        if (!stats) colStats.set(ci, stats = []);
        stats.push({ cellStr, absAmt, nameNorm });
      }
    });
    for (const [ci, entries] of colStats.entries()) {
      if (entries.some(en => /^\d{5,8}$/.test(en.cellStr) && matchesConfiguredErp(en.cellStr))) {
        headerlessColRoles.set(ci, "erp_code");
        continue;
      }
      if (entries.length >= 2) {
        if (entries.some(en => !/^\d{5,8}$/.test(en.cellStr))) {
          headerlessColRoles.set(ci, "metric");
          continue;
        }
        const byCode = new Map();
        const byName = new Map();
        let nonUnique = false;
        for (const en of entries) {
          if (!en.nameNorm) continue;
          if (!byCode.has(en.cellStr)) byCode.set(en.cellStr, new Set());
          byCode.get(en.cellStr).add(en.nameNorm);
          if (byCode.get(en.cellStr).size >= 2) { nonUnique = true; break; }
          if (!byName.has(en.nameNorm)) byName.set(en.nameNorm, new Set());
          byName.get(en.nameNorm).add(en.cellStr);
          if (byName.get(en.nameNorm).size >= 2) { nonUnique = true; break; }
        }
        if (nonUnique) {
          headerlessColRoles.set(ci, "metric");
          continue;
        }
        const allRoundDiv = entries.every(en => looksLikeUnitPrice(Number(en.cellStr), en.absAmt));
        headerlessColRoles.set(ci, allRoundDiv ? "metric" : "erp_code");
      }
    }
  }

  // Cột đã dò được + hàm kiểm tra, dùng cho từng dòng (chỉ đọc).
  const el = {
    dsbColIdx, excludedCols, headerRowIdx, headerlessColRoles, hoTenColIdx, looksLikeUnitPrice, maNvColIdx,
    matchesConfiguredErp, rctx,
  };
  rctx.lines.forEach((line, li) => {
    handleErpReportLine(el, line, li);
  });
}

// Xử lý 1 dòng của báo cáo ERP: lấy mã/họ tên NV và doanh số; cộng vào NV đã cấu hình hoặc đưa vào danh sách NV lạ.
/** @param {HniErpLineCtx} el @param {string} line @param {number} li */
export function handleErpReportLine(el, line, li) {
  if (el.headerRowIdx >= 0 && li <= el.headerRowIdx) return;
  const cols = splitReportLine(line);
  const lineNoAcc = stripAccentsVN(line);

  // Bỏ qua dòng tiêu đề lặp lại
  if (lineNoAcc.includes("doanh so ban")) return;

  // Phát hiện chính xác dòng Tổng cộng (ở bất kỳ cột đầu nào) -> lưu lại để đối chiếu tổng & KHÔNG nạp thành nhân viên!
  if (isReportSummaryRow(cols, line)) {
    if (el.dsbColIdx >= 0 && cols[el.dsbColIdx] !== undefined) {
      const tv = parseNumberVN(cols[el.dsbColIdx]);
      if (!isNaN(tv) && el.rctx.fileReportedTotal === null) el.rctx.fileReportedTotal = clampImportMoneyInt(tv);
    }
    return;
  }

  // Nếu đã nhận diện được cột MÃ NV / HỌ TÊN NV thì dòng không có cả 2 ô này chắc chắn là dòng tổng / dòng phụ -> bỏ qua!
  if (el.maNvColIdx >= 0 || el.hoTenColIdx >= 0) {
    const hasCode = el.maNvColIdx >= 0 && String(cols[el.maNvColIdx] || "").trim() !== "";
    const hasName = el.hoTenColIdx >= 0 && String(cols[el.hoTenColIdx] || "").trim() !== "";
    if (!hasCode && !hasName) return;
  }

  let amt = 0, amtCol = -1;
  if (el.dsbColIdx >= 0) {
    const v = parseNumberVN(cols[el.dsbColIdx]);
    if (!isNaN(v)) { amt = clampImportMoneyInt(v); amtCol = el.dsbColIdx; }
  } else {
    for (let i = cols.length - 1; i >= 0; i--) {
      if (el.excludedCols.has(i)) continue;
      const v = parseNumberVN(cols[i]);
      if (!isNaN(v) && Math.abs(v) >= 1000) { amt = clampImportMoneyInt(v); amtCol = i; break; }
    }
  }
  if (amt === 0) return;

  const rowExcludedCols = new Set(el.excludedCols);
  if (el.maNvColIdx < 0 && el.hoTenColIdx < 0) {
    let lastTextColBeforeAmt = -1;
    let hasStaffColBeforeAmt = false;
    let hasCodeBeforeText = false;
    const limitCi = amtCol >= 0 ? amtCol : cols.length;
    for (let ci = 0; ci < limitCi; ci++) {
      if (rowExcludedCols.has(ci)) continue;
      const cellStr = String(cols[ci] || "").trim();
      if (!cellStr) continue;
      const strippedUnit = cellStr.replace(/(?:vnđ|vnd|[₫đ])/gi, "").trim();
      if (isNaN(parseNumberVN(cellStr)) && /[a-zA-ZÀ-ỹ]/.test(strippedUnit)) {
        lastTextColBeforeAmt = ci;
        hasStaffColBeforeAmt = true;
      } else if (/^\d{5,8}$/.test(cellStr)) {
        hasStaffColBeforeAmt = true;
        if (lastTextColBeforeAmt < 0) hasCodeBeforeText = true;
      }
    }
    const absAmt = Math.abs(amt);
    for (let ci = 0; ci < cols.length; ci++) {
      if (ci === amtCol || rowExcludedCols.has(ci)) continue;
      if (amtCol >= 0 && ci > amtCol && hasStaffColBeforeAmt) {
        rowExcludedCols.add(ci);
        continue;
      }
      const cellStr = String(cols[ci] || "").trim();
      if (!cellStr) continue;
      if (!isNaN(parseNumberVN(cellStr))) {
        const isErpLikeNum = /^\d{5,8}$/.test(cellStr);
        if (!isErpLikeNum) {
          rowExcludedCols.add(ci);
        } else if (lastTextColBeforeAmt >= 0 && ci > lastTextColBeforeAmt && (amtCol < 0 || ci < amtCol)) {
          if (el.matchesConfiguredErp(cellStr)) continue;
          if (hasCodeBeforeText) {
            rowExcludedCols.add(ci);
            continue;
          }
          const role = el.headerlessColRoles.get(ci);
          if (role === "erp_code") continue;
          if (role === "metric") {
            rowExcludedCols.add(ci);
            continue;
          }
          const numV = Number(cellStr);
          let hasMatchingQty = false;
          for (let oi = lastTextColBeforeAmt + 1; oi < limitCi; oi++) {
            if (oi === ci || rowExcludedCols.has(oi)) continue;
            const q = parseNumberVN(cols[oi]);
            if (Number.isInteger(q) && q >= 2 && q * numV === absAmt) {
              hasMatchingQty = true;
              break;
            }
          }
          if (hasMatchingQty || el.looksLikeUnitPrice(numV, absAmt)) {
            rowExcludedCols.add(ci);
          }
        }
      }
    }
  }

  // CHỈ khớp nhân sự trên đúng cột MÃ NHÂN VIÊN & HỌ TÊN NHÂN VIÊN (tuyệt đối không khớp nhầm số ở cột SL XUẤT / DOANH SỐ!)
  const staffTarget = (el.maNvColIdx >= 0 || el.hoTenColIdx >= 0)
    ? [el.maNvColIdx >= 0 ? (cols[el.maNvColIdx] || "") : "", el.hoTenColIdx >= 0 ? (cols[el.hoTenColIdx] || "") : ""].filter(s => s.trim()).join(" - ")
    : cols.filter((_, ci) => ci !== amtCol && !rowExcludedCols.has(ci) && String(cols[ci] || "").trim()).join("\t");

  const sIdx = matchStaffIndex(staffTarget, el.rctx.m, el.rctx.day);
  if (sIdx >= 0) {
    el.rctx.knownSums.erp[sIdx] = clampImportMoneyInt(el.rctx.knownSums.erp[sIdx] + amt);
    el.rctx.knownMatchedRows++;
  } else {
    const unkInfo = extractUnknownStaffInfo(staffTarget, cols, amtCol, el.rctx.m, el.rctx.day, {
      codeColIdx: el.maNvColIdx,
      nameColIdx: el.hoTenColIdx,
      excludedCols: rowExcludedCols
    });
    if (unkInfo) {
      const u = el.rctx.getOrCreateUnknown(unkInfo);
      u.values.erp = clampImportMoneyInt(u.values.erp + amt);
      u.total = clampImportMoneyInt(u.total + Math.abs(amt));
      u.rowCount++;
    }
  }
}

// Đọc báo cáo thẻ: dò cột, nhận diện loại thẻ theo CARD_RULES, cộng tiền & lập danh sách khoản thẻ theo NV và danh sách chung của cửa hàng.
/** @param {HniReportCtx} rctx */
export function parseCardReportLines(rctx) {
  rctx.knownSums = {};
  CARD_RULES.forEach(r => { rctx.knownSums[r.key] = Array(9).fill(0); });
  rctx.knownCardItems = [];
  rctx.cardPoolItems = [];
  /** @type {Record<string, number>} */
  const cardIdSeen = {};
  /** @type {Record<string, number>} */
  const legacyIdSeen = {};
  // mã khoản thẻ CỐ ĐỊNH theo giao dịch (giữ đồng bộ khi nạp lại file, kèm _legacyId cho dữ liệu trước nâng cấp)
  /** @param {string} key @param {number} amt @param {string} detail @param {string} maPhieu @param {string} hdCaThe */
  const stableCardId = (key, amt, detail, maPhieu, hdCaThe) => {
    const mpNorm = stripAccentsVN(String(maPhieu || "")).replace(/\s+/g, " ").trim();
    const hdNorm = stripAccentsVN(String(hdCaThe || "")).replace(/\s+/g, " ").trim();
    const dtNorm = stripAccentsVN(String(detail || "")).replace(/\s+/g, " ").trim();
    const hashSrc = (mpNorm || hdNorm)
      ? `${key}|${amt}|${mpNorm}|${hdNorm}|${dtNorm}`
      : `${key}|${amt}|${dtNorm}`;
    const base = "c_" + sha256Hex(hashSrc).slice(0, 16);
    const n = (cardIdSeen[base] = (cardIdSeen[base] || 0) + 1);
    return n > 1 ? `${base}_${n}` : base;
  };
  /** @param {string} key @param {number} amt @param {string} legacyDetail */
  const stableLegacyCardId = (key, amt, legacyDetail) => {
    const base = "c_" + sha256Hex(`${key}|${amt}|${stripAccentsVN(String(legacyDetail || "")).replace(/\s+/g, " ").trim()}`).slice(0, 16);
    const n = (legacyIdSeen[base] = (legacyIdSeen[base] || 0) + 1);
    return n > 1 ? `${base}_${n}` : base;
  };

  // 1. Dò dòng tiêu đề, cột cấu trúc (NGÀY, MÃ PHIẾU, SIÊU THỊ, THU NGÂN, KHÁCH HÀNG, HĐ CÀ THẺ, LOẠI THẺ, TIỀN THU, TIỀN CHI) & dòng tiêu đề phụ 2 tầng
  let headerRowIdx = -1;
  let loaiTheColIdx = -1, thuColIdx = -1, chiColIdx = -1, thuNganColIdx = -1, maThuNganColIdx = -1;
  let thuFeeColIdx = -1, chiFeeColIdx = -1;
  let ngayColIdx = -1, maPhieuColIdx = -1, sieuThiColIdx = -1, khachHangColIdx = -1, hdCaTheColIdx = -1;
  const cardHeaderExtraExcl = new Set();
  for (let li = 0; li < rctx.lines.length; li++) {
    const cols = splitReportLine(rctx.lines[li]);
    if (cols.filter(c => c.trim()).length < 3) continue;
    let cLoaiThe = -1, cThu = -1, cChi = -1, cThuNgan = -1, cNvFallback = -1, cMaThuNgan = -1, cFallbackAmt = -1;
    let cNgay = -1, cMaPhieu = -1, cSieuThi = -1, cKhachHang = -1, cHdCaThe = -1;
    /** @type {number[]} */
    const cExtraExclArr = [];
    cols.forEach((c, idx) => {
      const t = stripAccentsVN(c);
      if (t === "loai the") cLoaiThe = idx;
      else if ((t === "thu ngan" || t === "nv thu ngan" || t === "nhan vien thu ngan" || t === "ten thu ngan") && cThuNgan < 0) cThuNgan = idx;
      else if ((t === "nv" || t === "nhan vien" || t === "nvbh" || t === "nhan vien ban" || t === "nhan vien ban hang" || t === "nv ban hang" || t === "nguoi ban" || t === "ten nv" || t === "ten nhan vien" || t === "ho ten nv" || t === "ho ten nhan vien" || t === "ho ten" || t === "ho va ten") && cNvFallback < 0) cNvFallback = idx;
      else if ((t === "ma nhan vien" || t === "ma nv" || t === "manv" || t === "ma thu ngan") && cMaThuNgan < 0) cMaThuNgan = idx;
      else if (t === "tien thu") cThu = idx;
      else if (t === "tien chi") cChi = idx;
      else if ((t === "so tien" || t === "thanh toan" || t === "gia tri") && cFallbackAmt < 0) cFallbackAmt = idx;
      else if ((t === "ngay" || t === "ngay gd" || t === "ngay giao dich") && cNgay < 0) cNgay = idx;
      else if ((t === "ma phieu" || t === "so phieu") && cMaPhieu < 0) cMaPhieu = idx;
      else if ((t === "sieu thi" || t === "cua hang" || t === "chi nhanh" || t === "ma sieu thi" || t === "ma cua hang" || t === "ma chi nhanh") && cSieuThi < 0) cSieuThi = idx;
      else if ((t === "khach hang" || t === "ten khach hang" || t === "ten kh" || t === "kh" || t === "ho ten kh" || t === "ho ten khach hang" || t === "ten khach" || t === "nguoi mua") && cKhachHang < 0) cKhachHang = idx;
      else if ((t === "hd ca the" || t === "ma giao dich" || t === "so tham chieu" || t === "ma hd") && cHdCaThe < 0) cHdCaThe = idx;
      else if (t === "stt" || t === "tt" || t === "ghi chu") cExtraExclArr.push(idx);
    });
    if (cLoaiThe >= 0) {
      headerRowIdx = li;
      loaiTheColIdx = cLoaiThe;
      thuNganColIdx = cThuNgan >= 0 ? cThuNgan : cNvFallback;
      maThuNganColIdx = cMaThuNgan;
      thuColIdx = cThu >= 0 ? cThu : cFallbackAmt;
      chiColIdx = cChi;
      ngayColIdx = cNgay;
      maPhieuColIdx = cMaPhieu;
      sieuThiColIdx = cSieuThi;
      khachHangColIdx = cKhachHang;
      hdCaTheColIdx = cHdCaThe;
      cExtraExclArr.forEach(ci => cardHeaderExtraExcl.add(ci));
      if (li + 1 < rctx.lines.length) {
        const subCols = splitReportLine(rctx.lines[li + 1]);
        const subNorm = subCols.map(x => stripAccentsVN(x));
        const hasSubHdr = !/^\d{1,2}\/\d{1,2}\/\d{4}/.test(String(subCols[0] || "").trim())
          && subNorm.some(t => t === "so tien" || t === "phi the");
        if (hasSubHdr) {
          if (cThu >= 0) {
            const thuEnd = cChi > cThu ? cChi : Math.min(subNorm.length, cThu + 2);
            for (let sc = cThu; sc < thuEnd; sc++) {
              if (subNorm[sc] === "so tien") thuColIdx = sc;
              else if (subNorm[sc] === "phi the") thuFeeColIdx = sc;
            }
          }
          if (cChi >= 0) {
            const chiEnd = Math.min(subNorm.length, cChi + 2);
            for (let sc = cChi; sc < chiEnd; sc++) {
              if (subNorm[sc] === "so tien") chiColIdx = sc;
              else if (subNorm[sc] === "phi the") chiFeeColIdx = sc;
            }
          }
          headerRowIdx = li + 1;
        }
      }
      break;
    }
  }

  /** @type {{ rule: { key: string; label: string; keywords: string[] }; kw: string }[]} */
  const sortedCardMatchers = [];
  CARD_RULES.forEach(r => {
    r.keywords.forEach(kw => {
      sortedCardMatchers.push({ rule: r, kw: normalizeStr(kw) });
    });
  });
  sortedCardMatchers.sort((a, b) => b.kw.length - a.kw.length);

  /** @param {string} [line] @param {string[]} cols */
  function findCardRuleWithCol(cols, line) {
    if (loaiTheColIdx >= 0 && cols[loaiTheColIdx] !== undefined) {
      const cellVal = normalizeStr(cols[loaiTheColIdx]);
      if (!cellVal) return { rule: null, ruleColIdx: loaiTheColIdx };
      const exact = CARD_RULES.find(r =>
        normalizeStr(r.label) === cellVal || r.keywords.some(kw => normalizeStr(kw) === cellVal)
      );
      if (exact) return { rule: exact, ruleColIdx: loaiTheColIdx };
      const partial = sortedCardMatchers.find(mObj => cellVal.includes(mObj.kw));
      if (partial) return { rule: partial.rule, ruleColIdx: loaiTheColIdx };
      return { rule: null, ruleColIdx: loaiTheColIdx };
    }
    for (let ci = 0; ci < cols.length; ci++) {
      const cellVal = normalizeStr(cols[ci]);
      if (!cellVal) continue;
      const exact = CARD_RULES.find(r =>
        normalizeStr(r.label) === cellVal || r.keywords.some(kw => normalizeStr(kw) === cellVal)
      );
      if (exact) return { rule: exact, ruleColIdx: ci };
    }
    for (let ci = 0; ci < cols.length; ci++) {
      const cellVal = normalizeStr(cols[ci]);
      if (!cellVal) continue;
      const partial = sortedCardMatchers.find(mObj => cellVal.includes(mObj.kw));
      if (partial) return { rule: partial.rule, ruleColIdx: ci };
    }
    const lower = normalizeStr(line);
    const found = sortedCardMatchers.find(mObj => lower.includes(mObj.kw));
    return { rule: found ? found.rule : null, ruleColIdx: -1 };
  }

  // Cột đã dò được + hàm nhận diện, dùng cho từng dòng (chỉ đọc).
  const cl = {
    cardHeaderExtraExcl, chiColIdx, chiFeeColIdx, findCardRuleWithCol, hdCaTheColIdx, headerRowIdx,
    khachHangColIdx, loaiTheColIdx, maPhieuColIdx, maThuNganColIdx, ngayColIdx, rctx, sieuThiColIdx,
    stableCardId, stableLegacyCardId, thuColIdx, thuFeeColIdx, thuNganColIdx,
  };
  rctx.lines.forEach((line, lineIdx) => {
    handleCardReportLine(cl, line, lineIdx);
  });
}
