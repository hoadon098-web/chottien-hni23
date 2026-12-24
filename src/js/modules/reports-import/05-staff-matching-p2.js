// @chunk reports
// Phần 2 của 05-staff-matching.js (V22.0: tách để mỗi file dưới 450 dòng code). File này chỉ import từ file gốc, file gốc không import ngược lại.
import { ensureMonth } from "../core/02-month-day-calc.js";
import { getDayUndoSigs } from "../pure/day-undo-scope.js";
import { containsWholeWord, extractBccsUserInfo, isBccsPipeHeaderStr, isPlaceholderBccsToken, normalizeStr, parseNumberVN, stripAccentsVN } from "../pure/report-text.js";
import { cleanPersonalNameSegWords, compareRankTuples, doesSlotContradictInput, extractExplicitErpCodes, extractMultiWordPersonalNames, isCustomerTaintedSegNoAcc, isNonPersonalTagToken, matchesPureLetterUsernameToken, NON_PERSONAL_PHRASE_RE, pickBestRankedIndex, splitNameSegments, suggestShortStaffName } from "../pure/report-staff-names.js";
import { doesStaffMatchErpToken } from "../pure/erp-hash.js";
import { getPreparedStaffMatcher, matchStaffIndexByBccsUser } from "./05-staff-matching.js";

/** @param {string} rowText @param {HniMonth} m @param {number} dayNum */
export function matchStaffIndex(rowText, m, dayNum) {
  const trimmedRow = String(rowText || "").trim();
  if (isBccsPipeHeaderStr(trimmedRow) && !extractBccsUserInfo(trimmedRow)) return -1;
  const lower = normalizeStr(rowText);
  const noAcc = stripAccentsVN(rowText);
  const bccsInfo = extractBccsUserInfo(rowText);
  const prep = getPreparedStaffMatcher(m, dayNum);

  // Vòng 1: Khớp chính xác Mã NV ERP (O(1) qua Map trước, kèm regex ranh giới & erpHashes)
  const candSet = new Set();
  (lower.match(/[a-z0-9_.-]{3,32}/g) || []).forEach(tk => {
    candSet.add(tk);
    tk.split(/[._-]+/).forEach(sub => {
      if (sub.length >= 3) candSet.add(sub);
      const dm = sub.match(/(?<!\d)\d{3,16}(?!\d)/g);
      if (dm) dm.forEach(d => candSet.add(d));
    });
  });
  let fastHit = 99;
  for (const tk of candSet) {
    const h = prep.codeExactMap.get(tk);
    if (h !== undefined && h < fastHit) fastHit = h;
  }
  if (fastHit === 0) return 0;
  const candTokens = Array.from(candSet);
  for (let ei = 0; ei < prep.erpEntries.length; ei++) {
    const entry = prep.erpEntries[ei];
    if (entry.i >= fastHit) break;
    if (entry.regexes.some((/** @type {RegExp} */ re) => re.test(lower))) return entry.i;
    if (entry.hasHashes && candTokens.some(tok => doesStaffMatchErpToken(entry.st, tok))) return entry.i;
  }
  if (fastHit < 99) return fastHit;

  // Vòng 2: Khớp User BCCS2 hoặc Họ tên đầy đủ (hỗ trợ cả có dấu & không dấu, tuyệt đối không .includes() mơ hồ trên chuỗi pipe)
  if (bccsInfo) {
    return matchStaffIndexByBccsUser(bccsInfo, prep);
  }

  const lowerNfc = lower.normalize("NFC");
  const lowerTabNfc = String(rowText || "").toLowerCase().normalize("NFC").replace(/[^\S\t\r\n]+/g, " ").replace(/[\r\n]+/g, "\t").trim();
  const lowerNfcForName = lowerNfc.replace(/(?<=\p{L})[-–—]+(?=\p{L})/gu, " ").replace(/\s+/g, " ").trim();
  const noAccForName = stripAccentsVN(lowerNfcForName);
  const explicitErpCodes = extractExplicitErpCodes(lower);
  const multiWordNames = extractMultiWordPersonalNames(lowerTabNfc);
  const segInfos = [];
  for (const rawField of lowerTabNfc.split(/[\t|]+/)) {
    const fieldTrim = rawField.trim();
    if (!fieldTrim) continue;
    const fieldNoAcc = stripAccentsVN(fieldTrim.replace(/(?<=\p{L})[-–—]+(?=\p{L})/gu, " ").replace(/\s+/g, " ").trim());
    if (!fieldNoAcc || isCustomerTaintedSegNoAcc(fieldNoAcc)) continue;
    for (const rawSeg of splitNameSegments(fieldTrim)) {
      const rawSegNoAcc = stripAccentsVN(String(rawSeg || "").replace(/(?<=\p{L})[-–—]+(?=\p{L})/gu, " ").replace(/\s+/g, " ").trim());
      if (!rawSegNoAcc || isCustomerTaintedSegNoAcc(rawSegNoAcc)) continue;
      const wordsLow = cleanPersonalNameSegWords(rawSeg);
      if (!wordsLow.length) continue;
      const low = wordsLow.join(" ");
      const noAcc = stripAccentsVN(low);
      const wordsNoAcc = noAcc ? noAcc.split(/\s+/).filter(Boolean) : [];
      if (!wordsNoAcc.length) continue;
      if (wordsNoAcc.every(isNonPersonalTagToken)) continue;
      const isNonPersonal = NON_PERSONAL_PHRASE_RE.test(noAcc) || isNonPersonalTagToken(wordsNoAcc[0]);
      segInfos.push({ low, noAcc, wordsLow, wordsNoAcc, hasAcc: low !== noAcc, isNonPersonal });
    }
  }
  const cleanSegsNoAcc = new Set(segInfos.filter(s => !s.isNonPersonal).map(s => s.noAcc));

  // Pass 2a: Khớp fullNames across ALL slots trước (tránh uShort 3 ký tự chiếm mất họ tên đầy đủ)
  const fn2Hits = [];
  for (let si = 0; si < prep.staffEntries.length; si++) {
    const e = prep.staffEntries[si];
    if (doesSlotContradictInput(e, explicitErpCodes, multiWordNames)) continue;
    let bestSlotRank = null;
    let bestSlotFn = null;
    for (const fn of e.fullNames) {
      if (!fn.noAcc) continue;
      if (
        fn.wordCount === 1 &&
        prep.staffEntries.some((/** @type {HniStaffMatchEntry} */ o) => o.i !== e.i && o.nameNoAcc === fn.noAcc && !doesSlotContradictInput(o, explicitErpCodes, multiWordNames))
      ) {
        continue;
      }
      const isWholeExact = noAccForName === fn.noAcc;
      const isSegExact = !isWholeExact && cleanSegsNoAcc.has(fn.noAcc);
      let matchedSeg = null;
      for (const seg of segInfos) {
        if (seg.isNonPersonal && !(fn.wordCount >= 2 && seg.noAcc === fn.noAcc)) continue;
        if (seg.wordsNoAcc.length < fn.wordCount) continue;
        const tailNoAcc = seg.wordsNoAcc.slice(-fn.wordCount).join(" ");
        if (tailNoAcc !== fn.noAcc) continue;
        const tailLow = seg.wordsLow.slice(-fn.wordCount).join(" ");
        if (seg.hasAcc && tailLow !== fn.low) continue;
        matchedSeg = { seg, tailLow, exactSeg: seg.noAcc === fn.noAcc };
        if (matchedSeg.exactSeg) break;
      }
      if (!matchedSeg) continue;
      const segAcc = matchedSeg.seg.hasAcc;
      const accHit = (segAcc && matchedSeg.tailLow === fn.low) ? 1 : 0;
      const exactTier = isWholeExact ? 2 : ((isSegExact || matchedSeg.exactSeg) ? 1 : 0);
      const exact1WordLow = (!segAcc && fn.wordCount === 1 && matchedSeg.seg.wordsNoAcc.length === 1 && matchedSeg.tailLow === fn.low) ? 1 : 0;
      const rank = [exactTier, accHit, fn.wordCount, fn.charLen, accHit, (accHit || exact1WordLow) ? 1 : 0];
      if (!bestSlotRank || compareRankTuples(rank, bestSlotRank) > 0) {
        bestSlotRank = rank;
        bestSlotFn = fn;
      }
    }
    if (bestSlotRank) fn2Hits.push({ i: e.i, rank: bestSlotRank, fn: bestSlotFn });
  }
  if (fn2Hits.length > 0) {
    const sortedFn2 = [...fn2Hits].sort((a, b) => compareRankTuples(b.rank, a.rank));
    const isFn2Tie = sortedFn2.length > 1 && compareRankTuples(sortedFn2[0].rank, sortedFn2[1].rank) === 0;
    const winner = sortedFn2[0];
    const shouldDeferToV3 = winner.rank[0] === 0 && prep.staffEntries.some((/** @type {HniStaffMatchEntry} */ o) =>
      o.nameWords > winner.fn.wordCount &&
      o.nameNoAcc.endsWith(" " + winner.fn.noAcc) &&
      containsWholeWord(noAccForName, o.nameNoAcc) &&
      !doesSlotContradictInput(o, explicitErpCodes, multiWordNames)
    );
    if (!shouldDeferToV3) {
      return isFn2Tie ? -1 : winner.i;
    }
  }

  // Pass 2b: Khớp tài khoản BCCS (phân biệt token chứa _/\d vs token thuần chữ cái >=3)
  const uDistinctHits = [];
  const uPureHits = [];
  for (let si = 0; si < prep.staffEntries.length; si++) {
    const e = prep.staffEntries[si];
    if (doesSlotContradictInput(e, explicitErpCodes, multiWordNames)) continue;
    let bestDist = /** @type {number[] | null} */ (null);
    let bestPure = /** @type {number[] | null} */ (null);
    /** @param {number} tier @param {string} tok */
    const evalTok = (tok, tier) => {
      if (!tok || tok.length < 3) return;
      if (/[_\d]/.test(tok)) {
        if (!containsWholeWord(noAcc, tok)) return;
        const rank = [tier, tok.length];
        if (!bestDist || compareRankTuples(rank, bestDist) > 0) bestDist = rank;
      } else {
        if (!matchesPureLetterUsernameToken(lowerTabNfc, tok)) return;
        const rank = [tier, tok.length];
        if (!bestPure || compareRankTuples(rank, bestPure) > 0) bestPure = rank;
      }
    };
    for (const bu of e.bccsInfos) {
      evalTok(bu.uFull, 2);
      if (bu.uShort && bu.uShort.length >= 3) evalTok(bu.uShort, 1);
    }
    for (const tk of e.tkTokens) {
      if (tk.noAcc && tk.noAcc.length >= 3) evalTok(tk.noAcc, 1);
    }
    if (bestDist) uDistinctHits.push({ i: e.i, rank: bestDist });
    if (bestPure) uPureHits.push({ i: e.i, rank: bestPure });
  }
  if (uDistinctHits.length > 0) return pickBestRankedIndex(uDistinctHits);

  // Vòng 3: Khớp Tên hiển thị trên bảng (chống cướp doanh thu khi mâu thuẫn mã NV / họ tên, ưu tiên có dấu & dài nhất, trả -1 nếu trùng lặp)
  const v3Hits = [];
  for (let si = 0; si < prep.staffEntries.length; si++) {
    const e = prep.staffEntries[si];
    if (!e.nameNoAcc || !e.nameWords) continue;
    if (doesSlotContradictInput(e, explicitErpCodes, multiWordNames)) continue;
    if (multiWordNames.some(cand => containsWholeWord(cand.noAcc, e.nameNoAcc) && cand.noAcc !== e.nameNoAcc && !cand.noAcc.endsWith(" " + e.nameNoAcc))) {
      continue;
    }
    let bestV3Rank = null;
    for (const seg of segInfos) {
      if (seg.isNonPersonal) continue;
      if (seg.wordsNoAcc.length < e.nameWords) continue;
      const tailNoAcc = seg.wordsNoAcc.slice(-e.nameWords).join(" ");
      if (tailNoAcc !== e.nameNoAcc) continue;
      const tailLow = seg.wordsLow.slice(-e.nameWords).join(" ");
      const segAcc = seg.hasAcc;
      if (segAcc && tailLow !== e.nameLow) continue;
      const accHit = (segAcc && tailLow === e.nameLow) ? 1 : 0;
      const exact1WordLow = (!segAcc && e.nameWords === 1 && seg.wordsNoAcc.length === 1 && tailLow === e.nameLow) ? 1 : 0;
      const isSegExact = seg.noAcc === e.nameNoAcc ? 1 : 0;
      const isWholeExact = noAccForName === e.nameNoAcc ? 1 : 0;
      const rank = [
        isWholeExact || isSegExact ? 1 : 0,
        accHit,
        e.nameWords,
        e.nameNoAcc.length,
        accHit,
        (accHit || exact1WordLow) ? 1 : 0
      ];
      if (!bestV3Rank || compareRankTuples(rank, bestV3Rank) > 0) bestV3Rank = rank;
    }
    if (bestV3Rank) v3Hits.push({ i: e.i, rank: bestV3Rank });
  }
  if (v3Hits.length > 0) return pickBestRankedIndex(v3Hits);
  if (uPureHits.length > 0) return pickBestRankedIndex(uPureHits);
  return -1;
}
/**
 * @param {string} line
 * @param {string[]} cols
 * @param {number} amountColIdx
 * @param {HniMonth} m
 * @param {number} dayNum
 * @param {{ codeColIdx?: number; nameColIdx?: number; excludedCols?: Set<number> }} [opts]
 */
export function extractUnknownStaffInfo(line, cols, amountColIdx, m, dayNum, opts) {
  const headStr = String((cols && cols[0]) || line || "").trim();
  if (isBccsPipeHeaderStr(headStr) && !extractBccsUserInfo(headStr)) return null;
  const bccsInfo = extractBccsUserInfo(headStr);
  if (bccsInfo) {
    const fullName = bccsInfo.fullName.trim();
    return {
      key: "bccs:" + normalizeStr(bccsInfo.userFull || bccsInfo.fullName),
      displayLabel: bccsInfo.fullHeader,
      fullName,
      shortName: suggestShortStaffName(fullName, bccsInfo.userShort, m, dayNum),
      erpCode: "",
      bccs: bccsInfo.fullHeader
    };
  }
  // Nếu đã biết chính xác cột MÃ NHÂN VIÊN / HỌ TÊN NHÂN VIÊN -> CHỈ đọc trong đúng 2 cột đó, tuyệt đối KHÔNG quét cột SL XUẤT / SL TRẢ / SỐ TIỀN!
  const codeColIdx = (opts && typeof opts.codeColIdx === "number") ? opts.codeColIdx : -1;
  const nameColIdx = (opts && typeof opts.nameColIdx === "number") ? opts.nameColIdx : -1;
  const excludedCols = (opts && opts.excludedCols instanceof Set) ? opts.excludedCols : new Set();
  const unkCodeRe = /(?<![a-z0-9])(?:nv[_.-]?)?(\d{5,8})(?![a-z0-9])/i;

  if (codeColIdx >= 0 || nameColIdx >= 0) {
    const codeCell = codeColIdx >= 0 ? String(cols[codeColIdx] || "").trim() : "";
    const nameCell = nameColIdx >= 0 ? String(cols[nameColIdx] || "").trim() : "";
    if (!codeCell && !nameCell) return null;
    const cm = codeCell.match(/^\s*(\d{5,8})\s*$/) || codeCell.match(unkCodeRe) || nameCell.match(unkCodeRe);
    const erpCode = cm ? cm[1] : "";
    /** @param {string} s */
    const stripErpPrefix = (s) => erpCode
      ? String(s || "").replace(new RegExp("(?<![a-z0-9])(?:nv[_.-]?)?" + erpCode + "(?![a-z0-9])", "i"), "").replace(/^[\s\-–—:|]+/, "").replace(/[\s\-–—:|]+$/, "").trim()
      : String(s || "").trim();
    const minLetterRe = erpCode ? /[a-zA-ZÀ-ỹ]/ : /[a-zA-ZÀ-ỹ]{2,}/;
    let fullName = stripErpPrefix(nameCell);
    if ((!fullName || codeColIdx === nameColIdx) && codeCell) {
      const cleanedCode = stripErpPrefix(codeCell);
      if (minLetterRe.test(cleanedCode)) fullName = cleanedCode;
    }
    if (!minLetterRe.test(fullName)) fullName = "";
    if (!erpCode && !fullName) return null;
    const label = (erpCode && fullName) ? `${erpCode} - ${fullName}` : (fullName || `Mã NV ${erpCode}`);
    return {
      key: erpCode ? ("erp:" + erpCode) : ("name:" + stripAccentsVN(fullName)),
      displayLabel: label,
      fullName,
      shortName: suggestShortStaffName(fullName, erpCode, m, dayNum),
      erpCode,
      bccs: ""
    };
  }

  // Fallback khi dữ liệu copy-paste không có dòng tiêu đề cột: chỉ quét các cột không phải số lượng / số tiền và bỏ qua số thập phân Excel (VD: 120014.0)
  for (let i = 0; i < cols.length; i++) {
    if (i === amountColIdx || excludedCols.has(i)) continue;
    const cell = (cols[i] || "").trim();
    if (!cell || /^\d+\.0+$/.test(cell)) continue;
    const cm = cell.match(unkCodeRe);
    if (cm) {
      let label = `Mã NV ${cm[1]}`;
      let fullName = "";
      const cleaned = cell
        .replace(new RegExp("(?<![a-z0-9])(?:nv[_.-]?)?" + cm[1] + "(?![a-z0-9])", "i"), "")
        .replace(/^[\s\-–—:|]+/, "")
        .replace(/[\s\-–—:|]+$/, "")
        .trim();
      if (/[a-zA-ZÀ-ỹ]/.test(cleaned)) {
        fullName = cleaned;
        label = `${cm[1]} - ${fullName}`;
      } else if (cols[i + 1] && i + 1 !== amountColIdx && !excludedCols.has(i + 1)) {
        const nextCell = String(cols[i + 1] || "").trim();
        if (/[a-zA-ZÀ-ỹ]/.test(nextCell) && isNaN(parseNumberVN(nextCell)) && !isPlaceholderBccsToken(nextCell)) {
          fullName = nextCell;
          label = `${cm[1]} - ${fullName}`;
        }
      }
      if (!fullName) {
        for (let pi = i - 1; pi >= 0; pi--) {
          if (pi === amountColIdx || excludedCols.has(pi)) continue;
          const prevCell = String(cols[pi] || "").trim();
          if (!prevCell) continue;
          if (/[a-zA-ZÀ-ỹ]/.test(prevCell) && isNaN(parseNumberVN(prevCell)) && !isPlaceholderBccsToken(prevCell)) {
            fullName = prevCell;
            label = `${cm[1]} - ${fullName}`;
          }
          break;
        }
      }
      return {
        key: "erp:" + cm[1],
        displayLabel: label,
        fullName,
        shortName: suggestShortStaffName(fullName, cm[1], m, dayNum),
        erpCode: cm[1],
        bccs: ""
      };
    }
  }
  return null;
}
/** @param {string[]} cols @param {number} vatColIdx @param {number} totalColIdx */
export function extractBccsAmount(cols, vatColIdx, totalColIdx) {
  if (vatColIdx >= 0 && cols[vatColIdx] !== undefined) {
    const v = parseNumberVN(cols[vatColIdx]);
    if (!isNaN(v)) return v;
  }
  if (totalColIdx >= 0 && cols[totalColIdx] !== undefined) {
    const v = parseNumberVN(cols[totalColIdx]);
    if (!isNaN(v)) return v;
  }
  if (cols.length >= 11) {
    const v10 = parseNumberVN(cols[10]);
    if (!isNaN(v10)) return v10;
  }
  if (cols.length >= 9) {
    const v8 = parseNumberVN(cols[8]);
    if (!isNaN(v8)) return v8;
  }
  const nums = cols.slice(1).map(parseNumberVN).filter(n => !isNaN(n));
  if (nums.length >= 3) {
    const vat = nums[nums.length - 1];
    const preVat = nums[nums.length - 2];
    const withVat = nums[nums.length - 3];
    if (Math.abs((preVat + vat) - withVat) <= 5) return withVat;
  }
  return nums.length ? Math.max(...nums) : 0;
}
/** @param {number} dayNum @param {string} label */
export function saveDayUndoSnapshot(dayNum, label) {
  const m = ensureMonth();
  const d = m.days[dayNum];
  if (!d) return;
  d.undoSnapshot = {
    label: label || "Nạp báo cáo",
    savedAt: Date.now(),
    vals: JSON.parse(JSON.stringify(d.vals)),
    cardItems: JSON.parse(JSON.stringify(d.cardItems || [])),
    ckDvReport: d.ckDvReport ? JSON.parse(JSON.stringify(d.ckDvReport)) : null,
    bccsCcqItems: JSON.parse(JSON.stringify(d.bccsCcqItems || [])),
    dayStaffOverrides: d.dayStaffOverrides ? JSON.parse(JSON.stringify(d.dayStaffOverrides)) : {},
    calcLog: d.calcLog ? JSON.parse(JSON.stringify(d.calcLog)) : {},
    splitBM: d.splitBM ? [...d.splitBM] : null,
    splitDV: d.splitDV ? [...d.splitDV] : null,
    cardPool: d.cardPool ? JSON.parse(JSON.stringify(d.cardPool)) : null,
    cardClaims: d.cardClaims ? JSON.parse(JSON.stringify(d.cardClaims)) : null,
    ckClaims: d.ckClaims ? JSON.parse(JSON.stringify(d.ckClaims)) : null,
    hd098: d.hd098 ? JSON.parse(JSON.stringify(d.hd098)) : null,
    note: String(d.note || "")
  };
}
/** V25.1: gọi khi nạp xong, ghi lại trạng thái ngay sau lần nạp để lúc hoàn tác biết số nào được nhập thêm sau đó.
 * @param {HniDay} d */
export function markDayUndoAfter(d) {
  if (d && d.undoSnapshot) d.undoSnapshot.after = getDayUndoSigs(d);
}
