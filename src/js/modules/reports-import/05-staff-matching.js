// @chunk reports
import { extractBccsUserInfo, isBccsPipeHeaderStr, isConfiguredSlot, isPlaceholderBccsToken, normalizeStr, stripAccentsVN } from "../pure/report-text.js";
import { cleanPersonalNameSegWords, compareRankTuples, doesSlotContradictInput, extractExplicitErpCodes, extractMultiWordPersonalNames, isCustomerTaintedSegNoAcc, isNonPersonalTagToken, NON_PERSONAL_PHRASE_RE, pickBestRankedIndex, splitNameSegments } from "../pure/report-staff-names.js";
import { doesStaffMatchErpToken } from "../pure/erp-hash.js";
import { getEffectiveStaffForDay } from "../pure/day-staff.js";
import { matchStaffPrepCache } from "./04-report-text-date.js";

/** @param {HniMonth} m @param {number} dayNum */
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

  /** @type {Map<string, number>} */
  const codeExactMap = new Map();
  /** @type {HniErpMatchEntry[]} */
  const erpEntries = [];
  /** @type {HniStaffMatchEntry[]} */
  const staffEntries = [];

  for (let i = 0; i < 9; i++) {
    const st = effList[i];
    if (!st || (!isConfiguredSlot(st) && !st.isDayTemp)) continue;
    /** @type {RegExp[]} */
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
    /** @type {HniBccsForm[]} */
    const bccsInfos = [];
    /** @type {{ noAcc: string; uShort: string }[]} */
    const tkTokens = [];
    /** @type {Map<string, HniNameForm>} */
    const fullNameMap = new Map();
    /** @param {string} rawFn */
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

// Vòng 2 khi dòng có User BCCS2: khớp theo tiêu đề / tài khoản / họ tên BCCS; dòng có dấu hiệu khách hàng thì không gán.
// Trả về chỉ số NV hoặc -1 (luôn kết thúc việc dò cho dòng này).
/** @param {HniBccsInfo} bccsInfo @param {HniStaffMatchPrep} prep */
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
  /** @param {HniStaffMatchEntry} e */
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
