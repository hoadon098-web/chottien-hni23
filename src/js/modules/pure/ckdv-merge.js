// Gộp 3 chiều bất biến thứ tự (order-independent) cho Báo cáo CK DV (ckDvReport) & đối chiếu mã giao dịch / chữ ký / mã vị trí #k.
// Module thuần: không chạm DOM / Firebase / localStorage / trạng thái toàn cục.
import { clampMoneyInt, cleanIdStr, sanitizeCkClaimList } from "./data-sanitize.js";
import { ckDvItemToken, ckDvSigEx, ckDvTxKey, countCkDvByKey, parseCkDvPTx, sanitizeCkDvReportObj, serializeCkDvPTx } from "./ckdv-sanitize.js";
import { activeTokensOf, arrOf, autOf, ckDvAppendSuffix, cmpStr, countTokensBy, hasFullActiveTokens, manOf, mergeCkDvActiveFullTokens, mergeCkDvActiveLegacy, sigKey } from "./ckdv-merge-tokens.js";

/** @typedef {import("./ckdv-sanitize.js").CkDvPTxToken} CkDvPTxToken */
/** @typedef {{ isPTx: boolean, tok: CkDvPTxToken, item: HniBankTxn | null }} CkActiveEntry */

/** @param {any} it @returns {string} */
export function ckItemBaseId(it) {
  const str = `${it?.date || ""}|${it?.counterAcc || ""}|${it?.ref || ""}|${Math.round(Number(it?.amount) || 0)}|${it?.desc || ""}`;
  let h1 = 0x811c9dc5, h2 = 5381;
  for (let i = 0; i < str.length; i++) {
    const c = str.charCodeAt(i);
    h1 = Math.imul(h1 ^ c, 16777619) >>> 0;
    h2 = ((h2 * 33) ^ c) >>> 0;
  }
  return (h1.toString(36) + h2.toString(36)).slice(0, 14);
}

/** @param {unknown[]} items @returns {Map<unknown, string>} */
export function buildCkItemIdMap(items) {
  /** @type {Map<unknown, string>} */ const map = new Map();
  /** @type {Map<string, number>} */ const seen = new Map();
  (Array.isArray(items) ? items : []).forEach(it => {
    const b = ckItemBaseId(it), cnt = (seen.get(b) || 0) + 1;
    seen.set(b, cnt);
    map.set(it, cnt > 1 ? `${b}#${cnt}` : b);
  });
  return map;
}

/** @param {unknown[]} baseMan @param {unknown[]} sideMan @returns {{ matchedSideByBase: (unknown | null)[], addedSide: any[] }} */
export function alignCkDvManualExcl(baseMan, sideMan) {
  /** @param {any} it @returns {string} */
  const fullSig = (it) => `${ckDvSigEx(it)}|${it?.reason || ""}|${it?.excludedBy || ""}|${Number(it?.excludedAt) || 0}`;
  /** @type {boolean[]} */ const usedBase = new Array(baseMan.length).fill(false);
  /** @type {boolean[]} */ const usedSide = new Array(sideMan.length).fill(false);
  /** @type {(unknown | null)[]} */ const matchedSideByBase = new Array(baseMan.length).fill(null);
  sideMan.forEach((sIt, si) => {
    const fs = fullSig(sIt), bi = baseMan.findIndex((bIt, idx) => !usedBase[idx] && fullSig(bIt) === fs);
    if (bi >= 0) { usedBase[bi] = true; usedSide[si] = true; matchedSideByBase[bi] = sIt; }
  });
  sideMan.forEach((sIt, si) => {
    if (usedSide[si]) return;
    const sg = ckDvSigEx(sIt), bi = baseMan.findIndex((bIt, idx) => !usedBase[idx] && ckDvSigEx(bIt) === sg);
    if (bi >= 0) { usedBase[bi] = true; usedSide[si] = true; matchedSideByBase[bi] = sIt; }
  });
  return { matchedSideByBase, addedSide: sideMan.filter((_, si) => !usedSide[si]) };
}

/** @param {any} bCk @param {any} side @returns {boolean} */
export function isCkDvReportSideUpload(bCk, side) {
  if (bCk?.repId && side?.repId && String(bCk.repId) !== String(side.repId)) return true;
  if (String(side?.fileName || "") !== String(bCk?.fileName || "")) return true;
  if (bCk?.pruned && !side?.pruned) return true;
  const baseItems = arrOf(bCk), sideItems = arrOf(side), baseMan = manOf(bCk), sideMan = manOf(side);
  const baseAutSig = countCkDvByKey(autOf(bCk), ckDvSigEx);
  for (const [s, cnt] of countCkDvByKey(autOf(side), ckDvSigEx).entries()) if (cnt > (baseAutSig.get(s) || 0)) return true;
  const align = alignCkDvManualExcl(baseMan, sideMan);
  const restMan = baseMan.filter((_, i) => !align.matchedSideByBase[i]);

  if (hasFullActiveTokens(bCk) && hasFullActiveTokens(side)) {
    const bAll = [...activeTokensOf(bCk), ...baseMan.map(ckDvItemToken)];
    const sAll = [...activeTokensOf(side), ...sideMan.map(ckDvItemToken)];
    const bSigCnt = countTokensBy(bAll, sigKey), sSigCnt = countTokensBy(sAll, sigKey);
    for (const [sg, cnt] of sSigCnt.entries()) if (cnt > (bSigCnt.get(sg) || 0)) return true;
    const bTxCnt = countTokensBy(bAll, t => t.txH), sTxCnt = countTokensBy(sAll, t => t.txH);
    const sPTxTx = side?.pruned ? countTokensBy(parseCkDvPTx(side.pTx), t => t.txH) : null;
    for (const [sg, bCnt] of bSigCnt.entries()) {
      if ((sSigCnt.get(sg) || 0) >= bCnt) continue;
      const sample = bAll.find(t => sigKey(t) === sg);
      if (!sample || !sample.txH) return true;
      const maxDedupedTx = (sPTxTx ? (sPTxTx.get(sample.txH) || 0) : 0) + 2;
      const sTx = sTxCnt.get(sample.txH) || 0;
      if (!((bTxCnt.get(sample.txH) || 0) >= 2 && sTx >= 1 && sTx <= maxDedupedTx)) return true;
    }
    return false;
  }

  const bCntVal = bCk?.pruned ? Math.max(0, parseInt(bCk.count, 10) || 0) : baseItems.length;
  const sCntVal = Math.max(0, parseInt(side?.count, 10) || 0), sTotVal = clampMoneyInt(side?.total);
  const restSum = restMan.reduce((a, x) => a + clampMoneyInt(x?.amount), 0);
  const addSum = align.addedSide.reduce((a, x) => a + clampMoneyInt(x?.amount), 0);
  const maxTot = clampMoneyInt(bCk?.total) + restSum - addSum, maxCnt = bCntVal + restMan.length - align.addedSide.length;
  if (sTotVal > maxTot || sCntVal > maxCnt) return true;
  const allowedSig = countCkDvByKey(bCk?.pruned ? [...baseItems, ...restMan] : restMan, ckDvSigEx);
  for (const [s, cnt] of countCkDvByKey(sideItems, ckDvSigEx).entries()) if (cnt > (allowedSig.get(s) || 0)) return true;
  if (baseItems.length === 0 && sideItems.length === 0 && (sTotVal < maxTot || sCntVal < maxCnt)) {
    if (![...countCkDvByKey(restMan, ckDvTxKey).values()].some(c => c >= 2)) return true;
  } else if (!bCk?.pruned && sideItems.length === 0 && (sTotVal < maxTot || sCntVal < maxCnt)) {
    if (![...countCkDvByKey([...baseItems, ...restMan], ckDvTxKey).values()].some(c => c >= 2)) return true;
  }
  return false;
}

/** @param {any} bCk @param {any} side @returns {boolean} */
export function isCkDvSideAppend(bCk, side) {
  if (bCk?.repId && side?.repId && String(bCk.repId) !== String(side.repId)) return false;
  const bName = String(bCk?.fileName || ""), sName = String(side?.fileName || "");
  const isTrunc138 = (bName.length === 138 || bName.length === 139) && sName.length === 140 && sName === `${bName} + `.slice(0, 140);
  if ((bName ? sName.startsWith(`${bName} + `) : sName.startsWith(" + ")) || isTrunc138) return true;
  const sameFn140 = bName.length >= 140 && sName === bName;
  const sameRepIdUpload = !!(bCk?.repId && side?.repId && String(bCk.repId) === String(side.repId) && isCkDvReportSideUpload(bCk, side));
  if ((!sameFn140 && !sameRepIdUpload) || !isCkDvReportSideUpload(bCk, side)) return false;

  const bItems = arrOf(bCk), sideAll = [...arrOf(side), ...manOf(side), ...autOf(side)];
  if (side?.pruned) {
    if (hasFullActiveTokens(bCk) && hasFullActiveTokens(side)) {
      const bPool = activeTokensOf(bCk);
      const bPoolCnt = countTokensBy([...bPool, ...manOf(bCk).map(ckDvItemToken), ...autOf(bCk).map(ckDvItemToken)], t => t.txH || sigKey(t));
      const sPoolCnt = countTokensBy([...activeTokensOf(side), ...manOf(side).map(ckDvItemToken), ...autOf(side).map(ckDvItemToken)], t => t.txH || sigKey(t));
      let hasNew = false;
      for (const [k, cnt] of sPoolCnt.entries()) if (cnt > (bPoolCnt.get(k) || 0)) { hasNew = true; break; }
      if (!hasNew) return false;
      return sameRepIdUpload || bPool.every(t => (sPoolCnt.get(t.txH || sigKey(t)) || 0) >= 1);
    }
    if (!bCk?.pruned || arrOf(side).length > 0 || autOf(side).length > autOf(bCk).length) return true;
    const align = alignCkDvManualExcl(manOf(bCk), manOf(side));
    const restSum = manOf(bCk).reduce((a, x, i) => a + (align.matchedSideByBase[i] ? 0 : clampMoneyInt(x?.amount)), 0);
    const restCnt = manOf(bCk).filter((_, i) => !align.matchedSideByBase[i]).length;
    const addSum = align.addedSide.reduce((a, x) => a + clampMoneyInt(x?.amount), 0);
    return clampMoneyInt(side?.total) > clampMoneyInt(bCk?.total) + restSum - addSum
      || (parseInt(side?.count, 10) || 0) > (parseInt(bCk?.count, 10) || 0) + restCnt - align.addedSide.length;
  }
  if (bCk?.pruned && bItems.length === 0) return sameRepIdUpload;
  const sAllSigs = new Set(sideAll.map(ckDvSigEx)), sAllTx = new Set(sideAll.map(ckDvTxKey).filter(Boolean));
  if (bItems.length > 0) return bItems.every(x => sAllSigs.has(ckDvSigEx(x)) || (!!ckDvTxKey(x) && sAllTx.has(ckDvTxKey(x))));
  const bMan = manOf(bCk);
  return bMan.length > 0 && bMan.every(x => sAllSigs.has(ckDvSigEx(x)) || (!!ckDvTxKey(x) && sAllTx.has(ckDvTxKey(x))));
}

/** @param {HniCkDvReport} bCk @param {HniCkDvReport} side @returns {boolean} */
export function isCkDvSideReplace(bCk, side) {
  if (bCk?.repId && side?.repId) return String(bCk.repId) !== String(side.repId);
  if (!isCkDvReportSideUpload(bCk, side) || isCkDvSideAppend(bCk, side)) return false;
  const bMan = manOf(bCk);
  if (bMan.length > 0) {
    const bManSigs = new Set(bMan.map(ckDvSigEx));
    if (manOf(side).some(x => bManSigs.has(ckDvSigEx(x)))) return false;
  }
  return true;
}

/** @param {any} bCk @param {any} side @param {any[]} sideAdded @param {{ idx: number, it: any }[]} sideMissingEntries @param {unknown[]} bItemList @returns {Set<number>} */
function detectPrunedCkDvRestoredDedupe(bCk, side, sideAdded, sideMissingEntries, bItemList) {
  /** @type {Set<number>} */ const dedupedSet = new Set();
  if (!side?.pruned || !sideMissingEntries.length) return dedupedSet;
  const bCntVal = bCk?.pruned ? Math.max(0, parseInt(bCk.count, 10) || 0) : bItemList.length;
  const expNoDedTotal = Math.max(0, clampMoneyInt(bCk?.total) - sideAdded.reduce((a, x) => a + clampMoneyInt(x?.amount), 0) + sideMissingEntries.reduce((a, x) => a + clampMoneyInt(x.it?.amount), 0));
  const expNoDedCnt = Math.max(0, bCntVal - sideAdded.length + sideMissingEntries.length);
  const diffCnt = expNoDedCnt - Math.max(0, parseInt(side?.count, 10) || 0), diffAmt = expNoDedTotal - clampMoneyInt(side?.total);
  if (diffCnt <= 0 || diffAmt < 0) return dedupedSet;

  const remSideDrop = countCkDvByKey(sideAdded, ckDvSigEx);
  /** @type {Set<string>} */ const seenSideTx = new Set();
  /** @type {{ idx: number, it: any }[]} */ const baseDups = [];
  bItemList.forEach(it => {
    const s = ckDvSigEx(it), sd = remSideDrop.get(s) || 0;
    if (sd > 0) { remSideDrop.set(s, sd - 1); return; }
    const txK = ckDvTxKey(it);
    if (!txK) return;
    if (!seenSideTx.has(txK)) { seenSideTx.add(txK); return; }
    baseDups.push({ idx: -1, it });
  });
  /** @type {{ idx: number, it: unknown }[]} */ const restDups = [];
  sideMissingEntries.forEach(ent => {
    const txK = ckDvTxKey(ent.it);
    if (!txK) return;
    if (!seenSideTx.has(txK)) { seenSideTx.add(txK); return; }
    restDups.push(ent);
  });
  const combined = [...baseDups, ...restDups];
  if (combined.length >= diffCnt) {
    const picked = combined.slice(0, diffCnt);
    if (picked.reduce((a, x) => a + clampMoneyInt(x.it?.amount), 0) === diffAmt) {
      picked.forEach(x => { if (x.idx >= 0) dedupedSet.add(x.idx); });
      return dedupedSet;
    }
  }
  if (bCk?.pruned && bItemList.length === 0) {
    const txMiss = sideMissingEntries.filter(ent => !!ckDvTxKey(ent.it));
    if (txMiss.length === diffCnt && txMiss.reduce((a, x) => a + clampMoneyInt(x.it?.amount), 0) === diffAmt) txMiss.forEach(x => dedupedSet.add(x.idx));
  }
  return dedupedSet;
}

/** @param {HniCkDvReport} bCk @param {HniCkDvReport} lCk @param {HniCkDvReport} rCk @param {HniBankTxn[]} bMan @param {unknown[]} lMan @param {unknown[]} rMan @param {unknown[]} bItemList @returns {{ mergedManual: any[], addedItems: any[], removedItems: unknown[], lAlign: { matchedSideByBase: (unknown | null)[], addedSide: unknown[] }, rAlign: { matchedSideByBase: (unknown | null)[], addedSide: unknown[] }, lRestoredList: unknown[], rRestoredList: unknown[], lDedupedList: unknown[], rDedupedList: unknown[], lRealArr: boolean[], rRealArr: boolean[], lDedupedArr: boolean[], rDedupedArr: boolean[] }} */
export function mergeCkDvManualThreeWay(bCk, lCk, rCk, bMan, lMan, rMan, bItemList) {
  const lUp = Number(lCk?.uploadedAt) || 0, rUp = Number(rCk?.uploadedAt) || 0;
  /** @param {any} it @returns {string} */
  const fullManSig = (it) => `${ckDvSigEx(it)}|${it?.reason || ""}|${it?.excludedBy || ""}|${Number(it?.excludedAt) || 0}`;
  /** @param {any} a @param {unknown} b */
  const pickMeta = (a, b) => {
    const fa = fullManSig(a), fb = fullManSig(b);
    if (fa === fb) return a;
    if (rUp !== lUp) return rUp > lUp ? b : a;
    return cmpStr(fb, fa) >= 0 ? b : a;
  };
  const lRep = isCkDvSideReplace(bCk, lCk), rRep = isCkDvSideReplace(bCk, rCk);
  const rawLAlign = alignCkDvManualExcl(bMan, lMan), rawRAlign = alignCkDvManualExcl(bMan, rMan);
  const lAlign = (lRep && !rRep) ? { matchedSideByBase: bMan.map(x => ({ ...x })), addedSide: [] } : rawLAlign;
  const rAlign = (rRep && !lRep) ? { matchedSideByBase: bMan.map(x => ({ ...x })), addedSide: [] } : rawRAlign;

  const bBaseTokens = (bCk?.pruned && hasFullActiveTokens(bCk)) ? activeTokensOf(bCk) : bItemList.map(ckDvItemToken);
  const bBaseTx = countTokensBy(bBaseTokens, t => t.txH), bBaseSig = countTokensBy(bBaseTokens, sigKey);
  /** @param {HniCkDvReport} side @param {unknown[]} sideAdded @param {(unknown | null)[]} matchArr */
  const buildSideInfo = (side, sideAdded, matchArr) => {
    /** @type {Map<string, number>} */ const restBudget = new Map();
    /** @type {Map<string, number>} */ const sigSpare = new Map();
    if (hasFullActiveTokens(side)) {
      const sToks = activeTokensOf(side), sAddToks = sideAdded.map(ckDvItemToken);
      const sAddTx = countTokensBy(sAddToks, t => t.txH), sAddSig = countTokensBy(sAddToks, sigKey);
      countTokensBy(sToks, t => t.txH).forEach((cnt, txH) => { const k = Math.max(0, (bBaseTx.get(txH) || 0) - (sAddTx.get(txH) || 0)); if (cnt > k) restBudget.set(txH, cnt - k); });
      countTokensBy(sToks, sigKey).forEach((cnt, sg) => { const k = Math.max(0, (bBaseSig.get(sg) || 0) - (sAddSig.get(sg) || 0)); if (cnt > k) sigSpare.set(sg, cnt - k); });
    }
    /** @type {{ idx: number, it: unknown }[]} */ const missing = [];
    bMan.forEach((bIt, idx) => { if (!matchArr[idx]) missing.push({ idx, it: bIt }); });
    const prunedDeduped = (side?.pruned && !hasFullActiveTokens(side)) ? detectPrunedCkDvRestoredDedupe(bCk, side, sideAdded, missing, bItemList) : new Set();
    return { restBudget, sigSpare, prunedDeduped };
  };
  const lInfo = buildSideInfo(lCk, lAlign.addedSide, lAlign.matchedSideByBase);
  const rInfo = buildSideInfo(rCk, rAlign.addedSide, rAlign.matchedSideByBase);
  /** @param {HniCkDvReport} side @param {ReturnType<typeof buildSideInfo>} info @param {(unknown | null)[]} matchArr */
  const resolveRest = (side, info, matchArr) => {
    const out = new Array(bMan.length).fill(false);
    if (side?.pruned && !hasFullActiveTokens(side)) { bMan.forEach((_, idx) => { if (!matchArr[idx] && !info.prunedDeduped.has(idx)) out[idx] = true; }); return out; }
    [true, false].forEach(preferSig => bMan.forEach((bIt, idx) => {
      if (matchArr[idx] || out[idx]) return;
      const tok = ckDvItemToken(bIt), sg = sigKey(tok), sp = info.sigSpare.get(sg) || 0;
      if (!tok.txH) { if (sp > 0) { info.sigSpare.set(sg, sp - 1); out[idx] = true; } return; }
      if (preferSig && sp <= 0) return;
      const remB = info.restBudget.get(tok.txH) || 0;
      if (remB > 0) { info.restBudget.set(tok.txH, remB - 1); if (sp > 0) info.sigSpare.set(sg, sp - 1); out[idx] = true; }
    }));
    return out;
  };
  const lRealArr = resolveRest(lCk, lInfo, lAlign.matchedSideByBase), rRealArr = resolveRest(rCk, rInfo, rAlign.matchedSideByBase);

  /** @type {unknown[]} */ const mergedManual = [];
  /** @type {unknown[]} */ const addedItems = [];
  /** @type {unknown[]} */ const removedItems = [];
  /** @type {unknown[]} */ const lRestoredList = [];
  /** @type {unknown[]} */ const rRestoredList = [];
  /** @type {unknown[]} */ const lDedupedList = [];
  /** @type {unknown[]} */ const rDedupedList = [];
  /** @type {boolean[]} */ const lDedupedArr = new Array(bMan.length).fill(false);
  /** @type {boolean[]} */ const rDedupedArr = new Array(bMan.length).fill(false);
  bMan.forEach((bIt, idx) => {
    const lIt = lAlign.matchedSideByBase[idx], rIt = rAlign.matchedSideByBase[idx];
    if (!lIt || !rIt) {
      const lReal = lRealArr[idx], rReal = rRealArr[idx], lDed = !lIt && !lReal, rDed = !rIt && !rReal;
      if (lDed) { lDedupedArr[idx] = true; lDedupedList.push(bIt); }
      if (rDed) { rDedupedArr[idx] = true; rDedupedList.push(bIt); }
      if (lReal) lRestoredList.push(bIt);
      if (rReal) rRestoredList.push(bIt);
      if ((lReal && !rDed) || (rReal && !lDed)) removedItems.push(bIt);
    } else {
      const lc = JSON.stringify(lIt) !== JSON.stringify(bIt), rc = JSON.stringify(rIt) !== JSON.stringify(bIt);
      mergedManual.push({ ...((lc !== rc) ? (lc ? lIt : rIt) : pickMeta(lIt, rIt)) });
    }
  });

  const lSorted = lAlign.addedSide.slice().sort((a, b) => cmpStr(fullManSig(a), fullManSig(b)));
  const rSorted = rAlign.addedSide.slice().sort((a, b) => cmpStr(fullManSig(a), fullManSig(b)));
  /** @type {boolean[]} */ const usedL = new Array(lSorted.length).fill(false);
  /** @type {boolean[]} */ const usedR = new Array(rSorted.length).fill(false);
  /** @type {unknown[]} */ const combinedAdded = [];
  /** @param {(x: unknown) => string} sigFn */
  const pairAdded = (sigFn) => lSorted.forEach((lIt, li) => {
    if (usedL[li]) return;
    const sg = sigFn(lIt), ri = rSorted.findIndex((rIt, idx) => !usedR[idx] && sigFn(rIt) === sg);
    if (ri >= 0) { usedL[li] = true; usedR[ri] = true; combinedAdded.push({ ...pickMeta(lIt, rSorted[ri]) }); }
  });
  pairAdded(fullManSig); pairAdded(ckDvSigEx);
  lSorted.forEach((lIt, li) => { if (!usedL[li]) combinedAdded.push({ ...lIt }); });
  rSorted.forEach((rIt, ri) => { if (!usedR[ri]) combinedAdded.push({ ...rIt }); });
  combinedAdded.sort((a, b) => cmpStr(`${ckDvSigEx(a)}|${fullManSig(a)}`, `${ckDvSigEx(b)}|${fullManSig(b)}`));
  combinedAdded.forEach(it => { mergedManual.push(it); addedItems.push(it); });
  return { mergedManual, addedItems, removedItems, lAlign, rAlign, lRestoredList, rRestoredList, lDedupedList, rDedupedList, lRealArr, rRealArr, lDedupedArr, rDedupedArr };
}

/** @param {HniCkDvReport} bCk @param {HniCkDvReport} lCk @param {HniCkDvReport} rCk @returns {string} */
function mergeCkDvFileNames(bCk, lCk, rCk) {
  const bName = String(bCk?.fileName || ""), lName = String(lCk?.fileName || ""), rName = String(rCk?.fileName || "");
  if (lName === rName) return lName;
  if (lName === bName) return rName;
  if (rName === bName) return lName;
  const sL = ckDvAppendSuffix(bCk, lCk), sR = ckDvAppendSuffix(bCk, rCk);
  if (sL && sR) {
    if (sL === sR) return cmpStr(lName, rName) <= 0 ? lName : rName;
    return (bName ? `${bName} + ${[sL, sR].sort(cmpStr).join(" + ")}` : [sL, sR].sort(cmpStr).join(" + ")).slice(0, 140);
  }
  return cmpStr(lName, rName) >= 0 ? lName : rName;
}

/** @param {any} bCk @param {any} lCk @param {any} rCk @returns {{ ckDvReport: any, anyLocalDiffApplied: boolean }} */
export function mergeCkDvReportForManager(bCk, lCk, rCk) {
  const lUp = Number(lCk?.uploadedAt) || 0, rUp = Number(rCk?.uploadedAt) || 0, bUp = Number(bCk?.uploadedAt) || 0;
  if (!lCk) return (!rCk || (bCk && rUp <= bUp)) ? { ckDvReport: null, anyLocalDiffApplied: !!bCk } : { ckDvReport: rCk, anyLocalDiffApplied: false };
  if (!rCk) {
    const localPrunedOnly = !!(lCk.pruned && !bCk?.pruned && bCk && lUp <= bUp);
    return localPrunedOnly ? { ckDvReport: rCk, anyLocalDiffApplied: false } : { ckDvReport: lCk, anyLocalDiffApplied: true };
  }
  if (!bCk) {
    const useR = rUp !== lUp ? rUp > lUp : cmpStr(JSON.stringify(rCk), JSON.stringify(lCk)) >= 0;
    return useR ? { ckDvReport: rCk, anyLocalDiffApplied: false } : { ckDvReport: lCk, anyLocalDiffApplied: true };
  }
  const lRep = isCkDvSideReplace(bCk, lCk), rRep = isCkDvSideReplace(bCk, rCk);
  if (lRep || rRep) {
    const pickR = (rUp !== lUp) ? (rUp > lUp) : (lRep !== rRep ? rRep : cmpStr(JSON.stringify(rCk), JSON.stringify(lCk)) >= 0);
    const out = sanitizeCkDvReportObj(pickR ? rCk : lCk);
    return { ckDvReport: out, anyLocalDiffApplied: JSON.stringify(out) !== JSON.stringify(rCk) };
  }
  /** @param {unknown} x */
  const ckContentKey = (x) => {
    const s = sanitizeCkDvReportObj(x);
    return s ? JSON.stringify({ ...s, uploadedAt: 0 }) : "";
  };
  const bKey = ckContentKey(bCk), lKey = ckContentKey(lCk), rKey = ckContentKey(rCk);
  if (lKey === bKey && lUp <= rUp) {
    const out = sanitizeCkDvReportObj(rCk);
    return { ckDvReport: out, anyLocalDiffApplied: JSON.stringify(out) !== JSON.stringify(rCk) };
  }
  if (lKey === bKey || rKey === bKey || lKey === rKey) {
    const baseSrc = (lKey === bKey) ? rCk : lCk;
    const out = sanitizeCkDvReportObj({ ...sanitizeCkDvReportObj(baseSrc), uploadedAt: Math.max(lUp, rUp) });
    return { ckDvReport: out, anyLocalDiffApplied: JSON.stringify(out) !== JSON.stringify(rCk) };
  }

  const bMan = manOf(bCk), bItemList = arrOf(bCk);
  const manRes = mergeCkDvManualThreeWay(bCk, lCk, rCk, bMan, manOf(lCk), manOf(rCk), bItemList);
  const shouldPrune = !!(lCk.pruned || rCk.pruned);
  const activeRes = (hasFullActiveTokens(bCk) && hasFullActiveTokens(lCk) && hasFullActiveTokens(rCk))
    ? mergeCkDvActiveFullTokens(bCk, lCk, rCk, manRes, shouldPrune)
    : mergeCkDvActiveLegacy(bCk, lCk, rCk, manRes, shouldPrune);

  const bAut = autOf(bCk), lAut = autOf(lCk), rAut = autOf(rCk), bAutSigs = new Set(bAut.map(ckDvSigEx));
  const lAutMap = new Map(lAut.map(x => [ckDvSigEx(x), x])), rAutMap = new Map(rAut.map(x => [ckDvSigEx(x), x]));
  /** @type {unknown[]} */ const autoExcl = [];
  if (!(!bCk.pruned && shouldPrune)) {
    /** @type {Set<string>} */ const seenAuto = new Set();
    bAut.forEach(x => { const sg = ckDvSigEx(x); if (lAutMap.has(sg) && rAutMap.has(sg) && !seenAuto.has(sg)) { seenAuto.add(sg); autoExcl.push({ ...x }); } });
    [...lAut, ...rAut].filter(x => !bAutSigs.has(ckDvSigEx(x))).sort((a, b) => cmpStr(ckDvSigEx(a), ckDvSigEx(b)))
      .forEach(x => { const sg = ckDvSigEx(x); if (!seenAuto.has(sg)) { seenAuto.add(sg); autoExcl.push({ ...x }); } });
  }
  const outExcl = [...manRes.mergedManual, ...autoExcl];
  const repIds = [bCk.repId, lCk.repId, rCk.repId].map(x => cleanIdStr(x, 24)).filter(Boolean).sort(cmpStr);
  const repId = cleanIdStr(bCk.repId || repIds[0] || "", 24), outPTx = shouldPrune ? serializeCkDvPTx(activeRes.outPTxTokens) : "";
  const out = sanitizeCkDvReportObj({
    fileName: mergeCkDvFileNames(bCk, lCk, rCk),
    total: Math.max(0, activeRes.outTotal), count: Math.max(0, activeRes.outCount), uploadedAt: Math.max(lUp, rUp),
    items: activeRes.outItems, excludedItems: outExcl, excludedTotal: outExcl.reduce((a, b) => a + clampMoneyInt(b?.amount), 0),
    pruned: shouldPrune, ...(repId ? { repId } : {}), ...(outPTx ? { pTx: outPTx } : {})
  });
  return { ckDvReport: out, anyLocalDiffApplied: JSON.stringify(out) !== JSON.stringify(rCk) };
}

/**
 * V28.1: máy Nhân viên vừa nạp file CK DV trong lúc Cloud đã có bản khác (Quản lý loại khoản, người khác nạp thêm). Trước đây bản nạp sau thay
 * hẳn bản kia nên khoản Quản lý đã loại quay lại danh sách, hoặc phần vừa nạp bị mất. Giờ gộp như máy Quản lý; thiếu gốc thì lấy bản mới hơn.
 * @param {HniCkDvReport | null} bCk @param {HniCkDvReport | null} lCk @param {HniCkDvReport | null} rCk @returns {HniCkDvReport | null}
 */
export function mergeCkDvReportForStaff(bCk, lCk, rCk) {
  if (!lCk || !rCk) return lCk || rCk;
  if (!bCk) return (Number(lCk.uploadedAt) || 0) > (Number(rCk.uploadedAt) || 0) ? lCk : rCk;
  return mergeCkDvReportForManager(bCk, lCk, rCk).ckDvReport;
}

/** @param {any} rep @returns {boolean} */
export function hasActiveUnprunedCkDvItems(rep) {
  if (!rep || typeof rep !== "object" || !Array.isArray(rep.items)) return false;
  if (rep.pruned) return rep.items.length > 0;
  return rep.items.length > 0 || (Array.isArray(rep.excludedItems) && rep.excludedItems.length > 0) || Boolean(rep.fileName);
}

/** @param {HniBankTxn[]} items @param {HniBankTxn[]} excludedItems @returns {{ validIds: Set<string>, baseToIds: Map<string, string[]>, txToIds: Map<string, string[]>, excludedBaseIds: Set<string>, excludedSigs: Set<string>, amtById: Map<string, number> }} */
export function buildCkTargetInfo(items, excludedItems) {
  const list = Array.isArray(items) ? items : [], idMap = buildCkItemIdMap(list);
  /** @type {Set<string>} */ const validIds = new Set();
  /** @type {Map<string, string[]>} */ const baseToIds = new Map();
  /** @type {Map<string, string[]>} */ const txToIds = new Map();
  /** @type {Map<string, number>} */ const amtById = new Map();
  list.forEach(it => {
    const cid = idMap.get(it);
    if (!cid) return;
    validIds.add(cid); amtById.set(cid, clampMoneyInt(it?.amount));
    const bId = ckItemBaseId(it), bArr = baseToIds.get(bId) || []; bArr.push(cid); baseToIds.set(bId, bArr);
    const txK = ckDvTxKey(it);
    if (txK.startsWith("R|")) { const tArr = txToIds.get(txK) || []; tArr.push(cid); txToIds.set(txK, tArr); }
  });
  /** @type {Set<string>} */ const excludedBaseIds = new Set();
  /** @type {Set<string>} */ const excludedSigs = new Set();
  (Array.isArray(excludedItems) ? excludedItems : []).forEach(ex => {
    if (!ex || ex.manualExcluded !== true) return;
    excludedBaseIds.add(ckItemBaseId(ex)); excludedSigs.add(ckDvSigEx(ex));
  });
  return { validIds, baseToIds, txToIds, excludedBaseIds, excludedSigs, amtById };
}

/**
 * @param {unknown} claimIds @param {Map<string, unknown>} sourceById @param {Map<string, unknown>} fallbackById @param {ReturnType<typeof buildCkTargetInfo>} targetInfo @param {Set<string>} otherClaimedSet
 * @param {boolean} preserveUnknownOpt @param {Set<string> | null} pTxSigsOpt @returns {string[]}
 */
export function mapCkClaimsToTarget(claimIds, sourceById, fallbackById, targetInfo, otherClaimedSet, preserveUnknownOpt, pTxSigsOpt) {
  /** @type {string[]} */ const out = [];
  /** @type {Set<string>} */ const seen = new Set();
  /** @param {string[] | undefined} cands */
  const pickFrom = (cands) => (!cands || !cands.length) ? "" : (cands.find(c => !seen.has(c) && !otherClaimedSet.has(c)) || cands.find(c => !seen.has(c)) || "");
  sanitizeCkClaimList(claimIds).forEach(cid => {
    if (targetInfo.validIds.has(cid)) { if (!seen.has(cid)) { seen.add(cid); out.push(cid); } return; }
    const baseId = cid.split("#")[0], bCands = targetInfo.baseToIds.get(baseId);
    if (bCands && bCands.length) { const picked = pickFrom(bCands); if (picked) { seen.add(picked); out.push(picked); } return; }
    const origIt = sourceById.get(cid) || fallbackById.get(cid);
    if (origIt) {
      if (preserveUnknownOpt && pTxSigsOpt && pTxSigsOpt.has(sigKey(ckDvItemToken(origIt)))) { if (!seen.has(cid)) { seen.add(cid); out.push(cid); } return; }
      if (targetInfo.excludedBaseIds.has(baseId) || targetInfo.excludedSigs.has(ckDvSigEx(origIt))) return;
      const txK = ckDvTxKey(origIt);
      if (txK.startsWith("R|")) { const picked = pickFrom(targetInfo.txToIds.get(txK)); if (picked) { seen.add(picked); out.push(picked); } return; }
    }
    if (preserveUnknownOpt && !seen.has(cid)) { seen.add(cid); out.push(cid); }
  });
  return out;
}

/** @param {any} day @param {number} s @returns {boolean} */
export function reconcileOverlaySlotCkClaims(day, s) {
  if (!hasActiveUnprunedCkDvItems(day?.ckDvReport) || !Array.isArray(day?.ckClaims)) return false;
  const rep = day.ckDvReport, exclList = Array.isArray(rep.excludedItems) ? rep.excludedItems : [];
  const targetInfo = buildCkTargetInfo(rep.items, exclList);
  const pTxSigs = rep.pruned ? new Set(parseCkDvPTx(rep.pTx).map(sigKey)) : null;
  /** @type {Set<string>} */ const otherClaimed = new Set();
  for (let j = 0; j < 9; j++) if (j !== s) sanitizeCkClaimList(day.ckClaims[j]).forEach(id => otherClaimed.add(id));
  const prevCk = sanitizeCkClaimList(day.ckClaims[s]);
  /** @type {string[]} */ const nextCk = [];
  /** @type {Set<string>} */ const seen = new Set();
  let dropAmt = 0;
  prevCk.forEach(cid => {
    if (targetInfo.validIds.has(cid)) { if (!seen.has(cid)) { seen.add(cid); nextCk.push(cid); } return; }
    const baseId = cid.split("#")[0], cands = targetInfo.baseToIds.get(baseId);
    if (cands && cands.length) {
      const cand = cands.find(c => !seen.has(c) && !otherClaimed.has(c)) || cands.find(c => !seen.has(c));
      if (cand) { seen.add(cand); nextCk.push(cand); } else dropAmt += targetInfo.amtById.get(cands[0]) || 0;
      return;
    }
    if (targetInfo.excludedBaseIds.has(baseId)) {
      const exMatch = exclList.find((/** @type {HniBankTxn} */ ex) => ex && ex.manualExcluded === true && ckItemBaseId(ex) === baseId);
      if (exMatch && pTxSigs && pTxSigs.has(sigKey(ckDvItemToken(exMatch)))) { if (!seen.has(cid)) { seen.add(cid); nextCk.push(cid); } return; }
      dropAmt += clampMoneyInt(exMatch?.amount);
      return;
    }
    if (!seen.has(cid)) { seen.add(cid); nextCk.push(cid); }
  });
  if (JSON.stringify(nextCk) === JSON.stringify(prevCk) && dropAmt === 0) return false;
  day.ckClaims[s] = nextCk;
  if (dropAmt !== 0 && Array.isArray(day.vals?.ck_dv)) {
    const curV = clampMoneyInt(day.vals.ck_dv[s]), nextV = clampMoneyInt(curV - dropAmt);
    day.vals.ck_dv[s] = (curV >= 0 && nextV < 0) ? 0 : nextV;
  }
  return true;
}
