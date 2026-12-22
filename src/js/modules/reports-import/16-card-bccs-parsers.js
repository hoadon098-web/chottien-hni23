// @chunk reports
// Nạp báo cáo (tách từ 09-process-uploaded-report.js, V18.4): đọc báo cáo thẻ không có dòng tiêu đề,
// ghép chi tiết thẻ, đọc báo cáo BCCS.
import { clampImportMoneyInt, extractBccsUserInfo, isBccsPipeHeaderStr, isReportSummaryRow, normalizeStr, parseNumberVN, splitReportLine, stripAccentsVN } from "../pure/report-text.js";
import { isPlausibleVnSyllableNoAcc } from "../pure/report-staff-names.js";
import { extractBccsAmount, extractUnknownStaffInfo, matchStaffIndex } from "./05-staff-matching-p2.js";
import { getDayStaffName } from "../pure/day-staff.js";
import { sha256Hex } from "../pure/password-hash.js";

// Xử lý 1 dòng của báo cáo thẻ: nhận diện loại thẻ, NV thu ngân, số tiền; cộng vào NV đã biết hoặc NV lạ; lập khoản thẻ.
/** @param {HniCardLineCtx} cl @param {string} line @param {number} lineIdx */
export function handleCardReportLine(cl, line, lineIdx) {
  if (cl.headerRowIdx >= 0 && lineIdx <= cl.headerRowIdx) return;
  const cols = splitReportLine(line);
  const c0NoAcc = stripAccentsVN(cols[0] || "");
  const isSummary = isReportSummaryRow(cols, line);
  if (c0NoAcc === "ngay" || isSummary) {
    const isBalanceRow = /^(ton tien|so du)\b/.test(c0NoAcc) || cols.slice(0, 4).some(c => /^(ton tien|so du)\b/.test(stripAccentsVN(c)));
    if (!isBalanceRow && isSummary && cl.thuColIdx >= 0) {
      const thuV = parseNumberVN(cols[cl.thuColIdx]);
      const chiV = cl.chiColIdx >= 0 ? parseNumberVN(cols[cl.chiColIdx]) : NaN;
      if (Number.isFinite(thuV) || Number.isFinite(chiV)) {
        const netTot = clampImportMoneyInt((Number.isFinite(thuV) ? thuV : 0) - (Number.isFinite(chiV) ? Math.abs(chiV) : 0));
        if (cl.rctx.fileReportedTotal === null) cl.rctx.fileReportedTotal = netTot;
      }
    }
    return;
  }

  const { rule, ruleColIdx } = cl.findCardRuleWithCol(cols, line);
  if (!rule) return;

  let amt = 0, amtCol = -1;
  if (cl.thuColIdx >= 0) {
    const thuVal = parseNumberVN(cols[cl.thuColIdx]);
    const chiVal = cl.chiColIdx >= 0 ? parseNumberVN(cols[cl.chiColIdx]) : NaN;
    const thuNum = isNaN(thuVal) ? 0 : clampImportMoneyInt(thuVal);
    const chiNum = isNaN(chiVal) ? 0 : clampImportMoneyInt(Math.abs(chiVal));
    amt = clampImportMoneyInt(thuNum - chiNum);
    amtCol = thuNum !== 0 ? cl.thuColIdx : (cl.chiColIdx >= 0 ? cl.chiColIdx : cl.thuColIdx);
  } else {
    for (let i = cols.length - 1; i >= 0; i--) {
      const v = parseNumberVN(cols[i]);
      if (!isNaN(v) && Math.abs(v) >= 1000) { amt = clampImportMoneyInt(v); amtCol = i; break; }
    }
  }
  if (amt === 0) return;

  if (cl.thuNganColIdx >= 0 || cl.maThuNganColIdx >= 0) {
    const hasThuNgan = cl.thuNganColIdx >= 0 && String(cols[cl.thuNganColIdx] || "").trim() !== "";
    const hasMaThuNgan = cl.maThuNganColIdx >= 0 && String(cols[cl.maThuNganColIdx] || "").trim() !== "";
    if (!hasThuNgan && !hasMaThuNgan) return;
  }

  let effNgayCol = cl.ngayColIdx, effMaPhieuCol = cl.maPhieuColIdx, effSieuThiCol = cl.sieuThiColIdx;
  let effThuNganCol = cl.thuNganColIdx, effKhachHangCol = cl.khachHangColIdx, effHdCaTheCol = cl.hdCaTheColIdx, effLoaiTheCol = cl.loaiTheColIdx;
  const headerlessExcl = new Set();
  // File không có dòng tiêu đề: đoán vị trí các cột (ghi ngược vào eff*Col).
  const hctx = {
    amtCol, cl, cols, headerlessExcl, ruleColIdx,
    get effHdCaTheCol() { return effHdCaTheCol; }, set effHdCaTheCol(v) { effHdCaTheCol = v; },
    get effKhachHangCol() { return effKhachHangCol; }, set effKhachHangCol(v) { effKhachHangCol = v; },
    get effLoaiTheCol() { return effLoaiTheCol; }, set effLoaiTheCol(v) { effLoaiTheCol = v; },
    get effMaPhieuCol() { return effMaPhieuCol; }, set effMaPhieuCol(v) { effMaPhieuCol = v; },
    get effNgayCol() { return effNgayCol; }, set effNgayCol(v) { effNgayCol = v; },
    get effSieuThiCol() { return effSieuThiCol; }, set effSieuThiCol(v) { effSieuThiCol = v; },
    get effThuNganCol() { return effThuNganCol; }, set effThuNganCol(v) { effThuNganCol = v; },
  };
  detectHeaderlessCardColumns(hctx);

  /** @param {number} [ci] */
  const isZeroFeeOrChi = (ci) => {
    if (ci !== cl.thuFeeColIdx && ci !== cl.chiColIdx && ci !== cl.chiFeeColIdx && ci !== cl.thuColIdx) return false;
    const nv = parseNumberVN(cols[ci]);
    return Number.isFinite(nv) && nv === 0;
  };
  /** @param {number} [ci] @param {number} [cap] */
  const cleanCell = (ci, cap) => {
    if (ci < 0 || ci >= cols.length) return "";
    const s = String(cols[ci] || "").replace(/\|/g, "/").trim().replace(/\s+/g, " ");
    return cap && s.length > cap ? s.slice(0, cap).trim() : s;
  };
  /** @param {string} [raw] */
  const compactSieuThi = (raw) => {
    if (!raw) return "";
    const dash = raw.indexOf("-");
    const head = dash > 0 ? raw.slice(0, dash).trim() : raw;
    return (head && head.length <= 20) ? head : raw.slice(0, 20).trim();
  };
  const maPhieuVal = cleanCell(effMaPhieuCol, 44);
  const hdCaTheVal = cleanCell(effHdCaTheCol, 54);
  const loaiTheVal = cleanCell(effLoaiTheCol, 32);

  let detailText = "";
  // Dựng dòng mô tả khoản thẻ (giữ đúng vị trí các phần cho phiếu in NV).
  const dctx = {
    amtCol, cleanCell, cols, compactSieuThi, effHdCaTheCol, effKhachHangCol, effLoaiTheCol, effMaPhieuCol, effNgayCol, effSieuThiCol, effThuNganCol, hdCaTheVal, isZeroFeeOrChi, loaiTheVal, maPhieuVal,
    get detailText() { return detailText; }, set detailText(v) { detailText = v; },
  };
  buildCardDetailText(dctx);

  const cardExcludedCols = new Set(
    [amtCol, cl.thuFeeColIdx, cl.chiColIdx, cl.chiFeeColIdx, effNgayCol, effMaPhieuCol, effSieuThiCol, effHdCaTheCol, effLoaiTheCol, ...cl.cardHeaderExtraExcl, ...headerlessExcl]
      .filter(x => x >= 0)
  );
  const nonCustCardCols = effKhachHangCol >= 0 ? new Set([...cardExcludedCols, effKhachHangCol]) : cardExcludedCols;
  const hasExplicitCashier = cl.maThuNganColIdx >= 0 || effThuNganCol >= 0;
  const explicitTarget = hasExplicitCashier
    ? [cl.maThuNganColIdx >= 0 ? String(cols[cl.maThuNganColIdx] || "").trim() : "", effThuNganCol >= 0 ? String(cols[effThuNganCol] || "").trim() : ""].filter(Boolean).join(" - ")
    : "";
  const nonCustTarget = !hasExplicitCashier
    ? cols.filter((_, ci) => !nonCustCardCols.has(ci) && String(cols[ci] || "").trim()).join("\t")
    : "";
  const genericCardTarget = !hasExplicitCashier
    ? (cols.filter((_, ci) => !cardExcludedCols.has(ci) && String(cols[ci] || "").trim()).join("\t") || line)
    : "";
  const allowGenericFallback = !(cl.headerRowIdx < 0 && effKhachHangCol >= 0);
  const matchTarget = hasExplicitCashier
    ? explicitTarget
    : (nonCustTarget || (allowGenericFallback ? genericCardTarget : ""));
  let sIdx = matchTarget ? matchStaffIndex(matchTarget, cl.rctx.m, cl.rctx.day) : -1;
  if (sIdx < 0 && !hasExplicitCashier && allowGenericFallback && nonCustTarget && genericCardTarget && genericCardTarget !== nonCustTarget) {
    sIdx = matchStaffIndex(genericCardTarget, cl.rctx.m, cl.rctx.day);
  }
  const cardDetail = detailText || line.replace(/\|/g, "/").slice(0, 220);
  const cardId = cl.stableCardId(rule.key, amt, cardDetail, maPhieuVal, hdCaTheVal);
  const legacyDetail = cols.filter((c, ci) => ci !== amtCol && String(c || "").trim()).join(" | ").slice(0, 180) || line.slice(0, 180);
  const legacyCardId = cl.stableLegacyCardId(rule.key, amt, legacyDetail);
  const ownerText = String(hasExplicitCashier ? explicitTarget : "").trim().replace(/^\d+\s*-\s*/, "");
  /** @type {HniCardPoolItem} */
  const poolObj = { id: cardId, key: rule.key, owner: sIdx, ownerName: sIdx >= 0 ? getDayStaffName(cl.rctx.m, cl.rctx.day, sIdx) : ownerText, amount: amt, detail: cardDetail };
  if (legacyCardId !== cardId) poolObj._legacyId = legacyCardId;
  cl.rctx.cardPoolItems.push(poolObj);
  if (sIdx >= 0) {
    cl.rctx.knownSums[rule.key][sIdx] = clampImportMoneyInt(cl.rctx.knownSums[rule.key][sIdx] + amt);
    /** @type {HniCardItem} */
    const itemObj = {
      id: cardId,
      key: rule.key,
      staffIdx: sIdx,
      amount: amt,
      detail: cardDetail
    };
    if (legacyCardId !== cardId) itemObj._legacyId = legacyCardId;
    cl.rctx.knownCardItems.push(itemObj);
    cl.rctx.knownMatchedRows++;
  } else {
    const unkExcluded = (!hasExplicitCashier && nonCustTarget) ? nonCustCardCols : cardExcludedCols;
    const unkOpts = hasExplicitCashier
      ? {
          codeColIdx: cl.maThuNganColIdx >= 0 ? cl.maThuNganColIdx : effThuNganCol,
          nameColIdx: effThuNganCol >= 0 ? effThuNganCol : cl.maThuNganColIdx
        }
      : { excludedCols: unkExcluded };
    const unkInfo = extractUnknownStaffInfo(
      matchTarget,
      cols,
      amtCol,
      cl.rctx.m,
      cl.rctx.day,
      unkOpts
    );
    if (unkInfo) {
      const u = cl.rctx.getOrCreateUnknown(unkInfo);
      u.values[rule.key] = clampImportMoneyInt(u.values[rule.key] + amt);
      u.total = clampImportMoneyInt(u.total + Math.abs(amt));
      u.rowCount++;
      /** @type {Omit<HniCardItem, "staffIdx">} */
      const uItem = {
        id: cardId,
        key: rule.key,
        amount: amt,
        detail: cardDetail
      };
      if (legacyCardId !== cardId) uItem._legacyId = legacyCardId;
      u.items.push(uItem);
    }
  }
}

// Báo cáo thẻ không có dòng tiêu đề: đoán cột ngày / mã phiếu / siêu thị / thu ngân / khách hàng / HĐ cà thẻ / loại thẻ từ nội dung ô.
/** @param {HniHeaderlessCtx} hctx */
export function detectHeaderlessCardColumns(hctx) {
  if (hctx.cl.headerRowIdx < 0) {
    const firstColStr = String(hctx.cols[0] || "").trim();
    const firstColIsDate = /^\d{1,2}[\/\-]\d{1,2}[\/\-](?:20)?\d{2}(?:\s+\d{1,2}:\d{2}(?::\d{2})?)?$/.test(firstColStr);
    /** @param {string} sNoAcc */
    const isHeaderlessStoreTag = (sNoAcc) => {
      if (!/^\d{5,8}\s*[-–—]\s*[a-z]/i.test(sNoAcc)) return false;
      const tail = sNoAcc.replace(/^\d{5,8}\s*[-–—]\s*/, "").trim();
      if (!tail) return false;
      const tailCore = tail.replace(/(?:\s*\([^)]*\)\s*)+$/, "").trim() || tail;
      if (/^(?:sieu\s*thi|cua\s*hang(?!\s+truong\b)|chi\s*nhanh)\b/.test(tailCore)) return true;
      if (/\d/.test(tailCore)) return true;
      const tokens = tailCore.split(/[\s\-–—]+/).filter(Boolean);
      if (!tokens.length) return false;
      if (tokens.every(w => !isPlausibleVnSyllableNoAcc(w))) return true;
      if (tokens.some(w => /^(?:st|ch|cn|shop|store|pos|tt|viettel|hni\d*)$/i.test(w))) return true;
      return false;
    };
    if (hctx.cols.length >= 8 && hctx.ruleColIdx === 6 && hctx.amtCol >= 7 && firstColIsDate) {
      hctx.effNgayCol = 0; hctx.effMaPhieuCol = 1; hctx.effSieuThiCol = 2; hctx.effThuNganCol = 3;
      hctx.effKhachHangCol = 4; hctx.effHdCaTheCol = 5; hctx.effLoaiTheCol = 6;
    } else if (hctx.cols.length >= 7 && hctx.ruleColIdx === 5 && hctx.amtCol >= 6 && firstColIsDate) {
      hctx.effNgayCol = 0; hctx.effMaPhieuCol = 1; hctx.effHdCaTheCol = 4; hctx.effLoaiTheCol = 5;
      const c2Str = String(hctx.cols[2] || "").trim();
      const c2NoAcc = stripAccentsVN(c2Str);
      const c3NoAcc = stripAccentsVN(hctx.cols[3] || "");
      const c2StoreTag = isHeaderlessStoreTag(c2NoAcc);
      const c2StorePrefix = /^(?:sieu thi|cua hang(?!\s+truong\b)|chi nhanh|st|ch|cn|shop|store)\b|^hni\d+/i.test(c2NoAcc);
      const c2BareStoreDigits = /^\d{5,8}$/.test(c2Str) && matchStaffIndex(c2Str, hctx.cl.rctx.m, hctx.cl.rctx.day) < 0
        && String(hctx.cols[3] || "").trim() !== "" && !/^(?:khach|kh\b)/i.test(c3NoAcc);
      if (c2StoreTag || c2StorePrefix || c2BareStoreDigits) {
        hctx.effSieuThiCol = 2;
        hctx.effThuNganCol = 3;
        hctx.effKhachHangCol = -1;
      } else {
        hctx.effSieuThiCol = -1;
        hctx.effThuNganCol = 2;
        hctx.effKhachHangCol = 3;
      }
    } else if (hctx.cols.length >= 6 && hctx.ruleColIdx === 4 && hctx.amtCol >= 5 && firstColIsDate) {
      hctx.effNgayCol = 0; hctx.effMaPhieuCol = 1; hctx.effHdCaTheCol = -1; hctx.effLoaiTheCol = 4;
      const c2Str = String(hctx.cols[2] || "").trim();
      const c2NoAcc = stripAccentsVN(c2Str);
      const c3NoAcc = stripAccentsVN(hctx.cols[3] || "");
      const c2StoreTag = isHeaderlessStoreTag(c2NoAcc);
      const c2StorePrefix = /^(?:sieu thi|cua hang(?!\s+truong\b)|chi nhanh|st|ch|cn|shop|store)\b|^hni\d+/i.test(c2NoAcc);
      const c2BareStoreDigits = /^\d{5,8}$/.test(c2Str) && matchStaffIndex(c2Str, hctx.cl.rctx.m, hctx.cl.rctx.day) < 0
        && String(hctx.cols[3] || "").trim() !== "" && !/^(?:khach|kh\b)/i.test(c3NoAcc);
      if (c2StoreTag || c2StorePrefix || c2BareStoreDigits) {
        hctx.effSieuThiCol = 2;
        hctx.effThuNganCol = 3;
        hctx.effKhachHangCol = -1;
      } else {
        hctx.effSieuThiCol = -1;
        hctx.effThuNganCol = 2;
        hctx.effKhachHangCol = 3;
      }
    }
    hctx.cols.forEach((c, ci) => {
      const s = String(c || "").trim();
      if (!s) return;
      if (ci === hctx.ruleColIdx) { hctx.headerlessExcl.add(ci); return; }
      if (/^\d{1,2}[\/\-]\d{1,2}[\/\-](?:20)?\d{2}(?:\s+\d{1,2}:\d{2}(?::\d{2})?)?$/.test(s)) {
        hctx.headerlessExcl.add(ci); return;
      }
      if (/^-?0+(?:\.0+)?$/.test(s)) { hctx.headerlessExcl.add(ci); return; }
      const numV = parseNumberVN(s);
      if (!isNaN(numV) && ci > hctx.amtCol) { hctx.headerlessExcl.add(ci); return; }
      const sNoAcc = stripAccentsVN(s);
      if (isHeaderlessStoreTag(sNoAcc)) {
        hctx.headerlessExcl.add(ci);
      }
    });
  }
}

// Dựng chuỗi mô tả 1 khoản thẻ theo các cột đã biết (định dạng cố định, phiếu in NV đọc lại theo vị trí).
/** @param {HniCardDetailCtx} dctx */
export function buildCardDetailText(dctx) {
  if (dctx.effLoaiTheCol >= 0 && dctx.effMaPhieuCol >= 0 && dctx.effHdCaTheCol >= 0 && dctx.effThuNganCol >= 0 && dctx.effKhachHangCol >= 0) {
    // Giữ nguyên vị trí p[1]=MÃ PHIẾU, p[4]=KHÁCH HÀNG, p[5]=HĐ CÀ THẺ cho getStaffSlipCardLines (06-print-export-storage/01-staff-slip-print.js)
    const usedCols = new Set([dctx.amtCol, dctx.effNgayCol, dctx.effMaPhieuCol, dctx.effSieuThiCol, dctx.effThuNganCol, dctx.effKhachHangCol, dctx.effHdCaTheCol, dctx.effLoaiTheCol]);
    const p0 = dctx.cleanCell(dctx.effNgayCol, 19) || "-";
    const p1 = dctx.maPhieuVal || "-";
    const p5 = dctx.hdCaTheVal || "-";
    const p6 = dctx.loaiTheVal || "-";
    const rawP2 = dctx.compactSieuThi(dctx.cleanCell(dctx.effSieuThiCol)) || "-";
    const rawP3 = dctx.cleanCell(dctx.effThuNganCol) || "-";
    const rawP4 = dctx.cleanCell(dctx.effKhachHangCol) || "-";
    const rem = Math.max(0, 220 - 18 - (p0.length + p1.length + p5.length + p6.length));
    let p2 = rawP2, p3 = rawP3, p4 = rawP4;
    if (rawP2.length + rawP3.length + rawP4.length > rem) {
      const cap2 = Math.max(1, Math.min(rawP2.length, 14, Math.floor(rem * 0.2)));
      p2 = rawP2.slice(0, cap2).trim() || "-";
      const rem34 = Math.max(0, rem - p2.length);
      if (rawP3.length + rawP4.length > rem34) {
        const min4 = Math.min(rawP4.length, 12);
        const min3 = Math.min(rawP3.length, 12);
        if (rawP3.length <= Math.floor(rem34 / 2)) {
          p3 = rawP3;
          p4 = rawP4.slice(0, Math.max(1, rem34 - p3.length)).trim() || "-";
        } else if (rawP4.length <= Math.floor(rem34 / 2)) {
          p4 = rawP4;
          p3 = rawP3.slice(0, Math.max(1, rem34 - p4.length)).trim() || "-";
        } else {
          const cap3 = Math.max(min3, Math.min(rawP3.length, Math.floor(rem34 * 0.42), rem34 - min4));
          p3 = rawP3.slice(0, cap3).trim() || "-";
          const cap4 = Math.max(1, rem34 - p3.length);
          p4 = rawP4.slice(0, cap4).trim() || "-";
        }
      }
    }
    dctx.detailText = [p0, p1, p2, p3, p4, p5, p6].join(" | ");
    dctx.cols.forEach((c, ci) => {
      if (usedCols.has(ci) || dctx.isZeroFeeOrChi(ci)) return;
      const v = String(c || "").replace(/\|/g, "/").trim().replace(/\s+/g, " ");
      if (v && dctx.detailText.length + 3 + v.length <= 220) dctx.detailText += " | " + v;
    });
  } else {
    const criticalCols = [
      { ci: dctx.effMaPhieuCol, cap: 44 },
      { ci: dctx.effHdCaTheCol, cap: 54 },
      { ci: dctx.effLoaiTheCol, cap: 32 }
    ].filter((x, pos, arr) => x.ci >= 0 && x.ci !== dctx.amtCol && arr.findIndex(y => y.ci === x.ci) === pos);
    const secondaryCols = [dctx.effThuNganCol, dctx.effKhachHangCol, dctx.effNgayCol]
      .filter((ci, pos, arr) => ci >= 0 && ci !== dctx.amtCol && !criticalCols.some(x => x.ci === ci) && arr.indexOf(ci) === pos);
    const usedSet = new Set([dctx.amtCol, dctx.effSieuThiCol, ...criticalCols.map(x => x.ci), ...secondaryCols]);
    /** @type {string[]} */ const critParts = [];
    criticalCols.forEach(x => {
      const v = dctx.cleanCell(x.ci, x.cap);
      if (v) critParts.push(v);
    });
    const secParts = [];
    secondaryCols.forEach(ci => {
      const v = dctx.cleanCell(ci, ci === dctx.effKhachHangCol ? 60 : 40);
      if (v) secParts.push(v);
    });
    dctx.cols.forEach((c, ci) => {
      if (usedSet.has(ci) || dctx.isZeroFeeOrChi(ci)) return;
      const v = String(c || "").replace(/\|/g, "/").trim().replace(/\s+/g, " ");
      if (v) secParts.push(v);
    });
    if (dctx.effSieuThiCol >= 0 && dctx.effSieuThiCol !== dctx.amtCol && !criticalCols.some(x => x.ci === dctx.effSieuThiCol) && !secondaryCols.includes(dctx.effSieuThiCol)) {
      const stShort = dctx.compactSieuThi(dctx.cleanCell(dctx.effSieuThiCol));
      if (stShort) secParts.push(stShort);
    }
    dctx.detailText = critParts.join(" | ");
    for (let si = 0; si < secParts.length; si++) {
      const part = secParts[si];
      const sep = dctx.detailText ? " | " : "";
      const avail = 220 - dctx.detailText.length - sep.length;
      if (avail <= 0) break;
      if (part.length <= avail) {
        dctx.detailText += sep + part;
      } else if (avail >= 8) {
        dctx.detailText += sep + part.slice(0, avail).trim();
      }
    }
  }
}

// Đọc báo cáo BCCS theo NV: cộng DV 098 / BankPlus cho từng NV, lập danh sách khoản CCQ; nhận biết file BCCS tổng cửa hàng.
/** @param {HniReportCtx} rctx */
export function parseBccsReportLines(rctx) {
  rctx.knownSums = { dv098: Array(9).fill(0), bank: Array(9).fill(0) };
  let vatColIdx = -1, totalColIdx = -1;
  let curStaffIdx = -1;
  let curUnknownKey = null;
  rctx.hasBankInFile = false;
  const ccqIdSeen = new Map();

  for (const line of rctx.lines) {
    const cols = splitReportLine(line);
    const c0 = (cols[0] || "").trim();
    const c0Low = normalizeStr(c0);
    const lineNoAcc = stripAccentsVN(line);

    if (c0Low === "tt" || lineNoAcc.includes("tien co vat")) {
      cols.forEach((h, idx) => {
        const hl = stripAccentsVN(h);
        if (hl === "tien co vat") vatColIdx = idx;
        if (hl === "tong tien") totalColIdx = idx;
      });
      continue;
    }

    if (isReportSummaryRow(cols, line)) {
      if (lineNoAcc.includes("tong cong")) {
        const tAmt = clampImportMoneyInt(extractBccsAmount(cols, vatColIdx, totalColIdx));
        if (tAmt) rctx.bccsInfo.fileTotal = tAmt;
      }
      curStaffIdx = -1;
      curUnknownKey = null;
      continue;
    }

    const bccsUserObj = extractBccsUserInfo(c0);
    if (bccsUserObj || isBccsPipeHeaderStr(c0)) {
      if (!bccsUserObj) {
        // Nhóm rỗng/placeholder kiểu "2200240005 | null - null": reset nhân sự hiện tại để không rò sang NV trước đó
        curStaffIdx = -1;
        curUnknownKey = null;
        continue;
      }
      rctx.bccsInfo.userHeaders++;
      curStaffIdx = matchStaffIndex(c0, rctx.m, rctx.day);
      if (curStaffIdx >= 0) {
        curUnknownKey = null;
      } else {
        const unkInfo = extractUnknownStaffInfo(line, cols, -1, rctx.m, rctx.day);
        curUnknownKey = unkInfo ? rctx.getOrCreateUnknown(unkInfo).key : null;
      }
      continue;
    }

    // Phát hiện riêng dòng "Chuyển chủ quyền không cấp SIM" (không tự cộng vào nhân viên -> hiện hộp kiểm bên DV 098 để hỏi & chọn NV!)
    const isCcqNoSim = (lineNoAcc.includes("chuyen chu quyen") && lineNoAcc.includes("khong cap sim"));
    if (isCcqNoSim) {
      let ccqAmt = extractBccsAmount(cols, vatColIdx, totalColIdx);
      if (!ccqAmt) {
        const mInline = line.match(/sim[^0-9\-]*(-?\d[\d.,]*)/i);
        if (mInline) {
          const vIn = parseNumberVN(mInline[1]);
          if (!isNaN(vIn) && Math.abs(vIn) >= 1000) ccqAmt = vIn;
        }
      }
      if (ccqAmt !== 0) {
        const matchedCol = cols.find(col => {
          const t = stripAccentsVN(col || "");
          return t.includes("chuyen chu quyen") && t.includes("khong cap sim");
        });
        const ccqLabel = (matchedCol || c0 || "Chuyển chủ quyền không cấp SIM").trim();
        const ccqAmtInt = clampImportMoneyInt(ccqAmt);
        const ccqBase = "ccq_" + sha256Hex(`${ccqAmtInt}|${curStaffIdx}|${stripAccentsVN(ccqLabel).replace(/\s+/g, " ").trim()}`).slice(0, 14);
        const ccqOcc = (ccqIdSeen.get(ccqBase) || 0) + 1;
        ccqIdSeen.set(ccqBase, ccqOcc);
        const ccqId = ccqOcc > 1 ? `${ccqBase}_${ccqOcc}` : ccqBase;
        rctx.knownCcqItems.push({
          id: ccqId,
          label: ccqLabel,
          amount: ccqAmtInt,
          hintStaffIdx: curStaffIdx >= 0 ? curStaffIdx : -1,
          assignedStaffIdx: -1,
          status: "pending",
          applied: false
        });
      }
      continue;
    }

    const isDv = (c0Low === "ctv/đl làm dịch vụ");
    const isBank = (
      c0Low.includes("bankplus thu tiền kh tại quầy") ||
      c0Low.includes("bankplus thu các khoản phí của kh")
    );
    if (isBank) rctx.hasBankInFile = true;
    if (!isDv && !isBank) continue;

    const amt = clampImportMoneyInt(extractBccsAmount(cols, vatColIdx, totalColIdx));
    if (amt === 0) continue;
    if (isDv) rctx.bccsInfo.dv = clampImportMoneyInt(rctx.bccsInfo.dv + amt); else rctx.bccsInfo.bank = clampImportMoneyInt(rctx.bccsInfo.bank + amt);

    if (curStaffIdx >= 0) {
      if (isDv) rctx.knownSums.dv098[curStaffIdx] = clampImportMoneyInt(rctx.knownSums.dv098[curStaffIdx] + amt);
      if (isBank) rctx.knownSums.bank[curStaffIdx] = clampImportMoneyInt(rctx.knownSums.bank[curStaffIdx] + amt);
      rctx.knownMatchedRows++;
    } else if (curUnknownKey && rctx.unknownMap[curUnknownKey]) {
      const u = rctx.unknownMap[curUnknownKey];
      if (isDv) u.values.dv098 = clampImportMoneyInt(u.values.dv098 + amt);
      if (isBank) u.values.bank = clampImportMoneyInt(u.values.bank + amt);
      u.total = clampImportMoneyInt(u.total + Math.abs(amt));
      u.rowCount++;
    }
  }
}
