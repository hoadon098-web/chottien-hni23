import { ensureMonth } from "../core/02-month-day-calc.js";
import { containsWholeWord, extractBccsUserInfo, isBccsPipeHeaderStr, isConfiguredSlot, isPlaceholderBccsToken, normalizeStr, parseNumberVN, stripAccentsVN } from "../pure/report-text.js";
import { NON_PERSONAL_PHRASE_RE, cleanPersonalNameSegWords, compareRankTuples, doesSlotContradictInput, extractExplicitErpCodes, extractMultiWordPersonalNames, isCustomerTaintedSegNoAcc, isNonPersonalTagToken, matchesPureLetterUsernameToken, pickBestRankedIndex, splitNameSegments, suggestShortStaffName } from "../pure/report-staff-names.js";
import { doesStaffMatchErpToken } from "../pure/erp-hash.js";
import { getEffectiveStaffForDay } from "../pure/day-staff.js";
import { matchStaffPrepCache } from "./04-report-text-date.js";


export function getPreparedStaffMatcher(m, dayNum) {
  const baseStaff = (m && Array.isArray(m.staff)) ? m.staff : [];
  const effList = Array.from({ length: 9 }, (_, i) => {
    const rawEff = dayNum ? getEffectiveStaffForDay(m, dayNum, i) : baseStaff[i];
    if (!rawEff) return null;
    const baseSt = baseStaff[i];
    const effFullName = String(rawEff.fullName || "").trim()
      || (!rawEff.isDayTemp && baseSt && baseSt.fullName ? String(baseSt.fullName).trim() : "");
    return effFullName !== (rawEff.fullName || "") ? { ...rawEff, fullName: effFullName } : rawEff;
  });
  const sig = effList.map(st => {
    if (!st) return "";
    const hs = Array.isArray(st.erpHashes) ? st.erpHashes.join(",") : "";
    return `${st.name || ""}|${st.fullName || ""}|${st.erpCode || ""}|${st.bccs || ""}|${hs}|${st.isDayTemp ? 1 : 0}`;
  }).join("§");
  if (matchStaffPrepCache.has(sig)) return matchStaffPrepCache.get(sig);

  const codeExactMap = new Map();
  const erpEntries = [];
  const staffEntries = [];

  for (let i = 0; i < 9; i++) {
    const st = effList[i];
    if (!st || (!isConfiguredSlot(st) && !st.isDayTemp)) continue;
    const regexes = [];
    if (st.erpCode) {
      const codes = String(st.erpCode).split(/[,\s;/|]+/).map(x => normalizeStr(x)).filter(Boolean);
      codes.forEach(code => {
        if (!codeExactMap.has(code)) codeExactMap.set(code, i);
        const esc = code.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
        const re = /^\d+$/.test(code) ? new RegExp(`(?<!\\d)${esc}(?!\\d)`) : new RegExp(`(?<![a-z0-9])${esc}(?![a-z0-9])`);
        regexes.push(re);
      });
    }
    const hasHashes = Array.isArray(st.erpHashes) && st.erpHashes.length > 0 && typeof doesStaffMatchErpToken === "function";
    const hasErpConfig = !!(st.erpCode && String(st.erpCode).trim()) || (Array.isArray(st.erpHashes) && st.erpHashes.length > 0);
    if (regexes.length || hasHashes) erpEntries.push({ i, regexes, hasHashes, st });

    const tkList = st.bccs ? String(st.bccs).split(",").map(x => normalizeStr(x)).filter(Boolean) : [];
    const bccsInfos = [];
    const tkTokens = [];
    const fullNameMap = new Map();
    const addFullName = (rawFn) => {
      const lowClean = normalizeStr(rawFn).normalize("NFC").replace(/(?<=\p{L})[-–—]+(?=\p{L})/gu, " ").replace(/\s+/g, " ").trim();
      const noAccClean = stripAccentsVN(lowClean);
      if (!noAccClean || isPlaceholderBccsToken(noAccClean)) return;
      const key = `${lowClean}|${noAccClean}`;
      if (fullNameMap.has(key)) return;
      const wordCount = noAccClean.split(/\s+/).filter(Boolean).length;
      fullNameMap.set(key, { low: lowClean, noAcc: noAccClean, wordCount, charLen: noAccClean.length });
    };
    if (st.fullName) addFullName(st.fullName);
    tkList.forEach(tk => {
      if (isPlaceholderBccsToken(tk)) return;
      if (isBccsPipeHeaderStr(tk) && !extractBccsUserInfo(tk)) return;
      const cfgInfo = extractBccsUserInfo(tk);
      if (cfgInfo) {
        const uFull = stripAccentsVN(cfgInfo.userFull);
        const uShort = stripAccentsVN(cfgInfo.userShort);
        const fullName = stripAccentsVN(cfgInfo.fullName);
        const fullHeaderNoAcc = stripAccentsVN(cfgInfo.fullHeader);
        bccsInfos.push({ fullHeaderNoAcc, uFull, uShort, fullName });
        if (cfgInfo.fullName) addFullName(cfgInfo.fullName);
      } else {
        const tkNoAcc = stripAccentsVN(tk);
        if (!tkNoAcc) return;
        if (tkNoAcc.includes(" ")) {
          addFullName(tk);
        } else {
          tkTokens.push({ noAcc: tkNoAcc, uShort: tkNoAcc.split("_")[0] || "" });
        }
      }
    });

    let nameLow = "", nameNoAcc = "", nameWords = 0;
    if (st.name) {
      const nm = normalizeStr(st.name).normalize("NFC").replace(/(?<=\p{L})[-–—]+(?=\p{L})/gu, " ").replace(/\s+/g, " ").trim();
      if (!/^nv\s*[1-9]$/.test(nm)) {
        nameLow = nm;
        nameNoAcc = stripAccentsVN(nm);
        nameWords = nameNoAcc ? nameNoAcc.split(/\s+/).filter(Boolean).length : 0;
      }
    }
    const fullNames = Array.from(fullNameMap.values());
    const multiWordFullNames = fullNames.filter(fn => fn.wordCount >= 2);
    const fullNamesNoAcc = Array.from(new Set(fullNames.map(fn => fn.noAcc)));
    staffEntries.push({
      i,
      hasErpConfig,
      bccsInfos,
      tkTokens,
      fullNames,
      multiWordFullNames,
      fullNamesNoAcc,
      nameLow,
      nameNoAcc,
      nameWords
    });
  }

  const prep = { codeExactMap, erpEntries, staffEntries };
  if (matchStaffPrepCache.size >= 48) {
    const firstKey = matchStaffPrepCache.keys().next().value;
    if (firstKey !== undefined) matchStaffPrepCache.delete(firstKey);
  }
  matchStaffPrepCache.set(sig, prep);
  return prep;
}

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
    if (entry.regexes.some(re => re.test(lower))) return entry.i;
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
        prep.staffEntries.some(o => o.i !== e.i && o.nameNoAcc === fn.noAcc && !doesSlotContradictInput(o, explicitErpCodes, multiWordNames))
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
    const shouldDeferToV3 = winner.rank[0] === 0 && prep.staffEntries.some(o =>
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
    let bestDist = null;
    let bestPure = null;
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

// Vòng 2 khi dòng có User BCCS2: khớp theo tiêu đề / tài khoản / họ tên BCCS; dòng có dấu hiệu khách hàng thì không gán.
// Trả về chỉ số NV hoặc -1 (luôn kết thúc việc dò cho dòng này).
export function matchStaffIndexByBccsUser(bccsInfo, prep) {
  const bHeaderNoAcc = stripAccentsVN(bccsInfo.fullHeader);
  const bFull = stripAccentsVN(bccsInfo.userFull);
  const bShort = stripAccentsVN(bccsInfo.userShort);
  const bNameRawLow = normalizeStr(bccsInfo.fullName).normalize("NFC").replace(/\s+/g, " ").trim();
  const bNameLow = bNameRawLow.replace(/(?<=\p{L})[-–—]+(?=\p{L})/gu, " ").replace(/\s+/g, " ").trim();
  const bNameRawSegs = splitNameSegments(bNameRawLow);
  const bHasCustomerMarker = bNameRawSegs.some(seg => {
    const segNoAcc = stripAccentsVN(String(seg || "").replace(/(?<=\p{L})[-–—]+(?=\p{L})/gu, " ").replace(/\s+/g, " ").trim());
    return !!segNoAcc && isCustomerTaintedSegNoAcc(segNoAcc);
  });
  if (bHasCustomerMarker) return -1;
  const bNameCleanSegs = [];
  for (const seg of bNameRawSegs) {
    const cleanWords = cleanPersonalNameSegWords(seg);
    if (!cleanWords.length) continue;
    const segLow = cleanWords.join(" ");
    const segNoAcc = stripAccentsVN(segLow);
    const wordsNoAcc = segNoAcc ? segNoAcc.split(/\s+/).filter(Boolean) : [];
    if (!wordsNoAcc.length) continue;
    if (wordsNoAcc.every(isNonPersonalTagToken)) continue;
    if (bNameRawSegs.length >= 2 && (NON_PERSONAL_PHRASE_RE.test(segNoAcc) || isNonPersonalTagToken(wordsNoAcc[0]))) continue;
    bNameCleanSegs.push(segLow);
  }
  const bNameEffLow = bNameCleanSegs.length === 1 ? bNameCleanSegs[0] : (bNameCleanSegs.length === 0 ? "" : bNameLow);
  const bNameEff = stripAccentsVN(bNameEffLow);
  const bName = stripAccentsVN(bNameLow);
  const bIsAccented = bNameEffLow !== bNameEff;
  const bccsErpCodes = extractExplicitErpCodes([bFull, bNameRawLow].filter(Boolean).join(" "));
  const bMultiWordNames = extractMultiWordPersonalNames(bNameRawLow);
  const bNameContradicts1Word = (e) => {
    if (!bNameEff || bNameEff.includes(" ")) return false;
    if (e.multiWordFullNames.length > 0) {
      const ok = e.multiWordFullNames.some(fn => {
        const lastW = fn.noAcc.split(/\s+/).pop();
        if (lastW !== bNameEff) return false;
        if (bIsAccented && fn.low !== fn.noAcc) {
          const lastLow = fn.low.split(/\s+/).pop();
          if (lastLow !== bNameEffLow) return false;
        }
        return true;
      });
      if (!ok) return true;
    } else if (e.nameNoAcc && e.nameNoAcc !== bNameEff && !e.nameNoAcc.endsWith(" " + bNameEff)) {
      return true;
    }
    return false;
  };

  // Ưu tiên 1: Khớp chính xác định danh tài khoản BCCS (header / userFull / userShort / token tài khoản)
  for (let si = 0; si < prep.staffEntries.length; si++) {
    const e = prep.staffEntries[si];
    if (e.bccsInfos.some(bu => bu.fullHeaderNoAcc && bu.fullHeaderNoAcc === bHeaderNoAcc)) return e.i;
  }
  if (bFull) {
    const bFullHits = [];
    for (let si = 0; si < prep.staffEntries.length; si++) {
      const e = prep.staffEntries[si];
      if (!(e.bccsInfos.some(bu => bu.uFull && bu.uFull === bFull) || e.tkTokens.some(tk => tk.noAcc === bFull))) continue;
      if (doesSlotContradictInput(e, bccsErpCodes, bMultiWordNames) || bNameContradicts1Word(e)) continue;
      bFullHits.push(e.i);
    }
    if (bFullHits.length === 1) return bFullHits[0];
    if (bFullHits.length > 1) return -1;
  }
  if (bShort) {
    const bShortHits = [];
    for (let si = 0; si < prep.staffEntries.length; si++) {
      const e = prep.staffEntries[si];
      const matchedShort =
        e.bccsInfos.some(bu => bu.uShort && bu.uShort === bShort && (bu.uShort.length >= 3 || bu.uShort === bFull)) ||
        e.tkTokens.some(tk => tk.uShort && tk.uShort === bShort && (tk.uShort.length >= 3 || tk.uShort === bFull));
      if (!matchedShort) continue;
      if (doesSlotContradictInput(e, bccsErpCodes, bMultiWordNames) || bNameContradicts1Word(e)) continue;
      bShortHits.push(e.i);
    }
    if (bShortHits.length === 1) return bShortHits[0];
    if (bShortHits.length > 1) return -1;
  }

  // Ưu tiên 2: Chỉ khớp tên khi khớp CHÍNH XÁC họ tên đầy đủ (>=2 từ, hoặc 1 từ khi không có user BCCS & không xung đột)
  if (bNameEff) {
    if (bNameEff.includes(" ")) {
      const fnHits = [];
      for (let si = 0; si < prep.staffEntries.length; si++) {
        const e = prep.staffEntries[si];
        if (e.hasErpConfig && bccsErpCodes.length > 0) continue;
        let bestRank = null;
        for (const fn of e.fullNames) {
          if (fn.noAcc !== bNameEff) continue;
          if (bIsAccented && fn.low !== fn.noAcc && fn.low !== bNameEffLow) continue;
          const rank = [1, (bIsAccented && fn.low === bNameEffLow) ? 1 : 0, fn.wordCount, fn.charLen, (bIsAccented && fn.low === bNameEffLow) ? 1 : 0];
          if (!bestRank || compareRankTuples(rank, bestRank) > 0) bestRank = rank;
        }
        if (bestRank) fnHits.push({ i: e.i, rank: bestRank });
      }
      if (fnHits.length > 0) return pickBestRankedIndex(fnHits);

      const bWordsLow = bNameEffLow.split(/\s+/).filter(Boolean);
      const bWordsNoAcc = bNameEff.split(/\s+/).filter(Boolean);
      if (!NON_PERSONAL_PHRASE_RE.test(bNameEff) && !isNonPersonalTagToken(bWordsNoAcc[0])) {
        const fbHits = [];
        for (let si = 0; si < prep.staffEntries.length; si++) {
          const e = prep.staffEntries[si];
          if (!(e.bccsInfos.length === 0 && e.tkTokens.length === 0 && e.fullNamesNoAcc.length === 0 && e.nameNoAcc)) continue;
          if (e.hasErpConfig && bccsErpCodes.length > 0) continue;
          if (!e.nameWords || bWordsNoAcc.length < e.nameWords) continue;
          const tailNoAcc = bWordsNoAcc.slice(-e.nameWords).join(" ");
          if (tailNoAcc !== e.nameNoAcc) continue;
          const tailLow = bWordsLow.slice(-e.nameWords).join(" ");
          const accWord = (bIsAccented && tailLow === e.nameLow) ? 1 : 0;
          if (bIsAccented && !accWord) continue;
          const rank = [bNameEff === e.nameNoAcc ? 1 : 0, accWord, e.nameWords, e.nameNoAcc.length, accWord];
          fbHits.push({ i: e.i, rank });
        }
        if (fbHits.length > 0) return pickBestRankedIndex(fbHits);
      }
    } else if (!bShort && !bFull) {
      const fnHits = [];
      for (let si = 0; si < prep.staffEntries.length; si++) {
        const e = prep.staffEntries[si];
        if (e.hasErpConfig && bccsErpCodes.length > 0) continue;
        let bestRank = null;
        for (const fn of e.fullNames) {
          if (fn.noAcc !== bNameEff) continue;
          if (bIsAccented && fn.low !== fn.noAcc && fn.low !== bNameEffLow) continue;
          const rank = [1, (bIsAccented && fn.low === bNameEffLow) ? 1 : 0, fn.wordCount, fn.charLen, (bIsAccented && fn.low === bNameEffLow) ? 1 : 0];
          if (!bestRank || compareRankTuples(rank, bestRank) > 0) bestRank = rank;
        }
        if (bestRank) fnHits.push({ i: e.i, rank: bestRank });
      }
      if (fnHits.length > 0) return pickBestRankedIndex(fnHits);

      const shortHits = [];
      for (let si = 0; si < prep.staffEntries.length; si++) {
        const e = prep.staffEntries[si];
        if (!e.nameNoAcc || e.nameNoAcc !== bNameEff) continue;
        if (e.hasErpConfig && bccsErpCodes.length > 0) continue;
        const accWord = (bIsAccented && bNameEffLow === e.nameLow) ? 1 : 0;
        if (bIsAccented && !accWord) continue;
        shortHits.push({ i: e.i, rank: [1, accWord, e.nameWords, e.nameNoAcc.length, bNameEffLow === e.nameLow ? 1 : 0] });
      }
      return pickBestRankedIndex(shortHits);
    }
  }
  return -1;
}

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
