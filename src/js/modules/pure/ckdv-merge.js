// Gộp 3 chiều bất biến thứ tự (order-independent) cho Báo cáo CK DV (ckDvReport) & đối chiếu mã giao dịch / chữ ký / mã vị trí #k.
// Module thuần: không chạm DOM / Firebase / localStorage / trạng thái toàn cục.
import { ckDvHash12, ckDvItemToken, ckDvSigEx, ckDvTxKey, clampMoneyInt, cleanIdStr, countCkDvByKey, detectWipedCkDvPrePruneDedupe, parseCkDvPTx, PTX_MAX_TOKENS, sanitizeCkClaimList, sanitizeCkDvReportObj, serializeCkDvPTx } from "./data-sanitize.js";

/** @typedef {import("./data-sanitize.js").CkDvPTxToken} CkDvPTxToken */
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

/** @param {any[]} items @returns {Map<any, string>} */
export function buildCkItemIdMap(items) {
  /** @type {Map<any, string>} */ const map = new Map();
  /** @type {Map<string, number>} */ const seen = new Map();
  (Array.isArray(items) ? items : []).forEach(it => {
    const b = ckItemBaseId(it), cnt = (seen.get(b) || 0) + 1;
    seen.set(b, cnt);
    map.set(it, cnt > 1 ? `${b}#${cnt}` : b);
  });
  return map;
}

/** @param {CkDvPTxToken[]} arr @param {(t: CkDvPTxToken) => string} keyFn @returns {Map<string, number>} */
function countTokensBy(arr, keyFn) {
  /** @type {Map<string, number>} */ const out = new Map();
  arr.forEach(t => { const k = keyFn(t); if (k) out.set(k, (out.get(k) || 0) + 1); });
  return out;
}

/** @param {any} rep @returns {any[]} */
const manOf = (rep) => (Array.isArray(rep?.excludedItems) ? rep.excludedItems : []).filter((/** @type {any} */ x) => x && x.manualExcluded === true);
/** @param {any} rep @returns {any[]} */
const autOf = (rep) => (Array.isArray(rep?.excludedItems) ? rep.excludedItems : []).filter((/** @type {any} */ x) => x && x.manualExcluded !== true);
/** @param {any} rep @returns {any[]} */
const arrOf = (rep) => (Array.isArray(rep?.items) ? rep.items : []);
/** @param {any} it @returns {HniBankTxn} */
const cloneBankItem = (it) => ({ date: String(it?.date || ""), counterAcc: String(it?.counterAcc || ""), ref: String(it?.ref || ""), desc: String(it?.desc || ""), amount: clampMoneyInt(it?.amount) });
/** @param {CkDvPTxToken} t @returns {string} */
const sigKey = (t) => `${t.sigH}:${t.amt}`;
/** @param {string} a @param {string} b @returns {number} */
const cmpStr = (a, b) => (a < b ? -1 : a > b ? 1 : 0);
/** @param {CkActiveEntry} e @returns {string} */
const entrySortKey = (e) => `${e.isPTx ? 1 : 0}|${e.tok.sigH}|${e.tok.amt}|${e.item?.date || ""}|${e.item?.counterAcc || ""}|${e.item?.ref || ""}|${e.item?.desc || ""}`;

/** @param {any} rep @returns {CkDvPTxToken[]} */
function activeTokensOf(rep) {
  const pTokens = rep?.pruned ? parseCkDvPTx(rep?.pTx) : [];
  return [...pTokens, ...arrOf(rep).map(ckDvItemToken)];
}

/** @param {any} rep @returns {CkActiveEntry[]} */
function activeEntriesOf(rep) {
  /** @type {CkActiveEntry[]} */ const out = [];
  if (rep?.pruned) parseCkDvPTx(rep?.pTx).forEach(tok => out.push({ isPTx: true, tok: { ...tok }, item: null }));
  arrOf(rep).forEach(it => out.push({ isPTx: false, tok: ckDvItemToken(it), item: cloneBankItem(it) }));
  return out;
}

/** @param {any} rep @returns {boolean} */
function hasFullActiveTokens(rep) {
  if (!rep || typeof rep !== "object" || !rep.pruned) return true;
  const pTokens = parseCkDvPTx(rep.pTx), items = arrOf(rep), cnt = Math.max(0, parseInt(rep.count, 10) || 0);
  if (cnt > PTX_MAX_TOKENS && pTokens.length === PTX_MAX_TOKENS) return true;
  if (pTokens.length + items.length !== cnt) return false;
  return pTokens.reduce((a, t) => a + t.amt, 0) + items.reduce((a, x) => a + clampMoneyInt(x?.amount), 0) === clampMoneyInt(rep.total);
}

/** @param {any[]} baseMan @param {any[]} sideMan @returns {{ matchedSideByBase: (any | null)[], addedSide: any[] }} */
export function alignCkDvManualExcl(baseMan, sideMan) {
  /** @param {any} it @returns {string} */
  const fullSig = (it) => `${ckDvSigEx(it)}|${it?.reason || ""}|${it?.excludedBy || ""}|${Number(it?.excludedAt) || 0}`;
  /** @type {boolean[]} */ const usedBase = new Array(baseMan.length).fill(false);
  /** @type {boolean[]} */ const usedSide = new Array(sideMan.length).fill(false);
  /** @type {(any | null)[]} */ const matchedSideByBase = new Array(baseMan.length).fill(null);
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

/** @param {any} bCk @param {any} side @returns {boolean} */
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

/** @param {any} bCk @param {any} side @param {any[]} sideAdded @param {{ idx: number, it: any }[]} sideMissingEntries @param {any[]} bItemList @returns {Set<number>} */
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
  /** @type {{ idx: number, it: any }[]} */ const restDups = [];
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

/** @param {any} bCk @param {any} lCk @param {any} rCk @param {any[]} bMan @param {any[]} lMan @param {any[]} rMan @param {any[]} bItemList @returns {{ mergedManual: any[], addedItems: any[], removedItems: any[], lAlign: { matchedSideByBase: (any | null)[], addedSide: any[] }, rAlign: { matchedSideByBase: (any | null)[], addedSide: any[] }, lRestoredList: any[], rRestoredList: any[], lDedupedList: any[], rDedupedList: any[], lRealArr: boolean[], rRealArr: boolean[], lDedupedArr: boolean[], rDedupedArr: boolean[] }} */
export function mergeCkDvManualThreeWay(bCk, lCk, rCk, bMan, lMan, rMan, bItemList) {
  const lUp = Number(lCk?.uploadedAt) || 0, rUp = Number(rCk?.uploadedAt) || 0;
  /** @param {any} it @returns {string} */
  const fullManSig = (it) => `${ckDvSigEx(it)}|${it?.reason || ""}|${it?.excludedBy || ""}|${Number(it?.excludedAt) || 0}`;
  const pickMeta = (/** @type {any} */ a, /** @type {any} */ b) => {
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
  const buildSideInfo = (/** @type {any} */ side, /** @type {any[]} */ sideAdded, /** @type {(any | null)[]} */ matchArr) => {
    /** @type {Map<string, number>} */ const restBudget = new Map();
    /** @type {Map<string, number>} */ const sigSpare = new Map();
    if (hasFullActiveTokens(side)) {
      const sToks = activeTokensOf(side), sAddToks = sideAdded.map(ckDvItemToken);
      const sAddTx = countTokensBy(sAddToks, t => t.txH), sAddSig = countTokensBy(sAddToks, sigKey);
      countTokensBy(sToks, t => t.txH).forEach((cnt, txH) => { const k = Math.max(0, (bBaseTx.get(txH) || 0) - (sAddTx.get(txH) || 0)); if (cnt > k) restBudget.set(txH, cnt - k); });
      countTokensBy(sToks, sigKey).forEach((cnt, sg) => { const k = Math.max(0, (bBaseSig.get(sg) || 0) - (sAddSig.get(sg) || 0)); if (cnt > k) sigSpare.set(sg, cnt - k); });
    }
    /** @type {{ idx: number, it: any }[]} */ const missing = [];
    bMan.forEach((bIt, idx) => { if (!matchArr[idx]) missing.push({ idx, it: bIt }); });
    const prunedDeduped = (side?.pruned && !hasFullActiveTokens(side)) ? detectPrunedCkDvRestoredDedupe(bCk, side, sideAdded, missing, bItemList) : new Set();
    return { restBudget, sigSpare, prunedDeduped };
  };
  const lInfo = buildSideInfo(lCk, lAlign.addedSide, lAlign.matchedSideByBase);
  const rInfo = buildSideInfo(rCk, rAlign.addedSide, rAlign.matchedSideByBase);
  const resolveRest = (/** @type {any} */ side, /** @type {ReturnType<typeof buildSideInfo>} */ info, /** @type {(any | null)[]} */ matchArr) => {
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

  /** @type {any[]} */ const mergedManual = [];
  /** @type {any[]} */ const addedItems = [];
  /** @type {any[]} */ const removedItems = [];
  /** @type {any[]} */ const lRestoredList = [];
  /** @type {any[]} */ const rRestoredList = [];
  /** @type {any[]} */ const lDedupedList = [];
  /** @type {any[]} */ const rDedupedList = [];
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
  /** @type {any[]} */ const combinedAdded = [];
  const pairAdded = (/** @type {(x: any) => string} */ sigFn) => lSorted.forEach((lIt, li) => {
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

/** @param {any} bCk @param {any} rep @returns {string} */
function ckDvAppendSuffix(bCk, rep) {
  const bFn = String(bCk?.fileName || ""), fn = String(rep?.fileName || "");
  return (bFn ? fn.startsWith(`${bFn} + `) : fn.startsWith(" + ")) ? fn.slice(bFn ? bFn.length + 3 : 3).trim() : "";
}

/** @param {any} bCk @param {any} lCk @param {any} rCk @returns {string} */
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

/** @param {CkActiveEntry[]} source @param {CkActiveEntry[]} target @returns {CkActiveEntry[]} */
function intersectActiveBySig(source, target) {
  const rem = countTokensBy(target.map(e => e.tok), sigKey);
  /** @type {CkActiveEntry[]} */ const out = [];
  source.forEach(e => { const sg = sigKey(e.tok), c = rem.get(sg) || 0; if (c > 0) { rem.set(sg, c - 1); out.push(e); } });
  return out;
}

/** @param {CkActiveEntry[]} source @param {CkDvPTxToken[]} drops @returns {CkActiveEntry[]} */
function subtractTokensFromEntries(source, drops) {
  const remSig = countTokensBy(drops, sigKey);
  /** @type {CkActiveEntry[]} */ const mid = [];
  source.forEach(e => { const sg = sigKey(e.tok), c = remSig.get(sg) || 0; if (c > 0) { remSig.set(sg, c - 1); return; } mid.push(e); });
  let remTx = 0; remSig.forEach(v => { remTx += v; });
  return remTx > 0 ? mid.slice(remTx) : mid;
}

/** @param {{ bList: CkActiveEntry[], lList: CkActiveEntry[], rList: CkActiveEntry[], bImmCnt: number, bManCnt: number, lAddExcl: CkDvPTxToken[], rAddExcl: CkDvPTxToken[], mAdded: CkDvPTxToken[], uRestEntries: CkActiveEntry[], lRealCount: number, rRealCount: number, lDedManCount: number, rDedManCount: number }} ctx @returns {CkActiveEntry[]} */
function resolveTxHGroupFull(ctx) {
  const { bList, lList, rList, bImmCnt, bManCnt, lAddExcl, rAddExcl, mAdded, uRestEntries, lRealCount, rRealCount, lDedManCount, rDedManCount } = ctx;
  const bAct = bList.length, lAct = lList.length, rAct = rList.length;
  const allAppSorted = [...lList, ...rList].sort((a, b) => cmpStr(entrySortKey(a), entrySortKey(b)));

  if (bAct === 0 && bManCnt === 0) {
    const need = Math.max(0, Math.max(lAct + lAddExcl.length, rAct + rAddExcl.length) - mAdded.length);
    /** @type {CkActiveEntry[]} */ const deduped = [];
    const seenSig = new Map();
    allAppSorted.forEach(e => {
      if (deduped.length >= need) return;
      const sg = sigKey(e.tok), cur = seenSig.get(sg) || 0;
      const lim = Math.max(lList.filter(x => sigKey(x.tok) === sg).length, rList.filter(x => sigKey(x.tok) === sg).length);
      if (cur < lim) { seenSig.set(sg, cur + 1); deduped.push(e); }
    });
    return deduped;
  }

  const extraApp = Math.max(Math.max(0, lAct + lAddExcl.length - bAct - lRealCount), Math.max(0, rAct + rAddExcl.length - bAct - rRealCount));
  const pickExtra = (/** @type {CkActiveEntry[]} */ baseTaken) => {
    if (extraApp <= 0) return [];
    const used = countTokensBy(baseTaken.map(e => e.tok), sigKey);
    /** @type {CkActiveEntry[]} */ const extras = [];
    allAppSorted.forEach(e => {
      if (extras.length >= extraApp) return;
      const sg = sigKey(e.tok), u = used.get(sg) || 0;
      if (u > 0) { used.set(sg, u - 1); return; }
      extras.push(e);
    });
    return extras;
  };

  const lLostActive = Math.max(0, (bAct + lRealCount - lAddExcl.length) - lAct);
  const rLostActive = Math.max(0, (bAct + rRealCount - rAddExcl.length) - rAct);
  const bImmList = bList.slice(0, bImmCnt), bModList = bList.slice(bImmCnt);

  if (lLostActive === 0 && rLostActive === 0) {
    const lSwap = Math.min(Math.min(lRealCount, lAddExcl.length), (rAct >= 1 ? rDedManCount : 0));
    const rSwap = Math.min(Math.min(rRealCount, rAddExcl.length), (lAct >= 1 ? lDedManCount : 0));
    const effDrops = mAdded.slice().sort((a, b) => cmpStr(sigKey(a), sigKey(b))).slice(Math.min(mAdded.length, lSwap + rSwap));
    const out = [...bImmList, ...subtractTokensFromEntries(bModList, effDrops), ...uRestEntries];
    return [...out, ...pickExtra(out)];
  }
  if (lAct === 0 || rAct === 0) {
    const out = uRestEntries.slice(0, Math.max(0, uRestEntries.length - mAdded.length));
    return [...out, ...pickExtra(out)];
  }

  const lMod = lList.slice(bImmCnt), rMod = rList.slice(bImmCnt);
  const dropPrefix = (/** @type {CkActiveEntry[]} */ sMod) => bModList.length >= 2 && sMod.length === 1 && sigKey(sMod[0].tok) !== sigKey(bModList[0].tok);
  const lActiveDed = lLostActive > 0 && Math.max(0, lAct - bImmCnt) === 1 && !(bManCnt > 0 && lRealCount === 0 && dropPrefix(lMod));
  const rActiveDed = rLostActive > 0 && Math.max(0, rAct - bImmCnt) === 1 && !(bManCnt > 0 && rRealCount === 0 && dropPrefix(rMod));
  const netRest = Math.max(0, uRestEntries.length - mAdded.length);
  if (lActiveDed || rActiveDed) {
    const targetBase = Math.max(0, Math.min(lAct, rAct) - bImmCnt);
    let keptMod = subtractTokensFromEntries(bModList, mAdded);
    const remRest = uRestEntries.slice();
    while (keptMod.length < targetBase && remRest.length > 0) { const nr = remRest.shift(); if (nr) keptMod.push(nr); }
    if (keptMod.length > targetBase) keptMod = keptMod.slice(0, targetBase);
    const out = [...bImmList, ...keptMod, ...remRest.slice(0, Math.min(remRest.length, netRest))];
    return [...out, ...pickExtra(out)];
  }
  const interBase = subtractTokensFromEntries(intersectActiveBySig(intersectActiveBySig(bModList, lMod), rMod), mAdded);
  const out = [...bImmList, ...interBase, ...uRestEntries.slice(0, netRest)];
  return [...out, ...pickExtra(out)];
}

/** @param {any} bCk @param {any} lCk @param {any} rCk @param {ReturnType<typeof mergeCkDvManualThreeWay>} manRes @param {boolean} shouldPrune @returns {{ outItems: any[], outPTxTokens: CkDvPTxToken[], outTotal: number, outCount: number }} */
function mergeCkDvActiveFullTokens(bCk, lCk, rCk, manRes, shouldPrune) {
  const bEntries = activeEntriesOf(bCk), lEntries = activeEntriesOf(lCk), rEntries = activeEntriesOf(rCk);
  const bImmTotal = bCk.pruned ? parseCkDvPTx(bCk.pTx).length : 0, bMan = manOf(bCk);
  /** @type {Set<string>} */ const noRefSigs = new Set();
  /** @type {Set<string>} */ const txHashes = new Set();
  [...bEntries, ...lEntries, ...rEntries].forEach(e => { if (e.tok.txH) txHashes.add(e.tok.txH); else noRefSigs.add(sigKey(e.tok)); });
  [...bMan, ...manRes.lAlign.addedSide, ...manRes.rAlign.addedSide].forEach(it => { const t = ckDvItemToken(it); if (t.txH) txHashes.add(t.txH); else noRefSigs.add(sigKey(t)); });

  /** @type {CkActiveEntry[]} */ const resolvedEntries = [];
  /** @type {string[]} */ const orderedTxH = [];
  /** @type {Set<string>} */ const seenTx = new Set();
  bEntries.forEach(e => { if (e.tok.txH && !seenTx.has(e.tok.txH)) { seenTx.add(e.tok.txH); orderedTxH.push(e.tok.txH); } });
  Array.from(txHashes).sort(cmpStr).forEach(h => { if (!seenTx.has(h)) { seenTx.add(h); orderedTxH.push(h); } });

  const toRestEnt = (/** @type {any} */ it) => ({ isPTx: false, tok: ckDvItemToken(it), item: cloneBankItem(it) });
  orderedTxH.forEach(txH => {
    const bList = bEntries.filter(e => e.tok.txH === txH);
    let bImmCnt = 0;
    for (let i = 0; i < bImmTotal && i < bEntries.length; i++) if (bEntries[i].tok.txH === txH) bImmCnt++;
    const bManIdxs = bMan.map((it, idx) => (ckDvItemToken(it).txH === txH ? idx : -1)).filter(idx => idx >= 0);
    resolveTxHGroupFull({
      bList, lList: lEntries.filter(e => e.tok.txH === txH), rList: rEntries.filter(e => e.tok.txH === txH),
      bImmCnt, bManCnt: bManIdxs.length,
      lAddExcl: manRes.lAlign.addedSide.filter(it => ckDvItemToken(it).txH === txH).map(ckDvItemToken),
      rAddExcl: manRes.rAlign.addedSide.filter(it => ckDvItemToken(it).txH === txH).map(ckDvItemToken),
      mAdded: manRes.addedItems.filter(it => ckDvItemToken(it).txH === txH).map(ckDvItemToken),
      uRestEntries: manRes.removedItems.filter(it => ckDvItemToken(it).txH === txH).map(toRestEnt),
      lRealCount: bManIdxs.filter(idx => manRes.lRealArr[idx]).length, rRealCount: bManIdxs.filter(idx => manRes.rRealArr[idx]).length,
      lDedManCount: bManIdxs.filter(idx => manRes.lDedupedArr[idx]).length, rDedManCount: bManIdxs.filter(idx => manRes.rDedupedArr[idx]).length
    }).forEach(e => resolvedEntries.push(e));
  });

  /** @type {string[]} */ const orderedNoRef = [];
  /** @type {Set<string>} */ const seenNoRef = new Set();
  bEntries.forEach(e => { const sg = sigKey(e.tok); if (!e.tok.txH && !seenNoRef.has(sg)) { seenNoRef.add(sg); orderedNoRef.push(sg); } });
  Array.from(noRefSigs).sort(cmpStr).forEach(sg => { if (!seenNoRef.has(sg)) { seenNoRef.add(sg); orderedNoRef.push(sg); } });

  orderedNoRef.forEach(sg => {
    const matchEnt = (/** @type {CkActiveEntry} */ e) => !e.tok.txH && sigKey(e.tok) === sg;
    const matchIt = (/** @type {any} */ it) => { const t = ckDvItemToken(it); return !t.txH && sigKey(t) === sg; };
    const bList = bEntries.filter(matchEnt), lList = lEntries.filter(matchEnt), rList = rEntries.filter(matchEnt);
    const bCnt = bList.length;
    const lAddMan = manRes.lAlign.addedSide.filter(matchIt).length, rAddMan = manRes.rAlign.addedSide.filter(matchIt).length;
    const lRest = manRes.lRestoredList.filter(matchIt).length, rRest = manRes.rRestoredList.filter(matchIt).length;
    const lApp = Math.max(0, lList.length + lAddMan - bCnt - lRest), rApp = Math.max(0, rList.length + rAddMan - bCnt - rRest);
    const lMiss = Math.max(0, bCnt + lRest - lAddMan - lList.length), rMiss = Math.max(0, bCnt + rRest - rAddMan - rList.length);
    const uAddMan = manRes.addedItems.filter(matchIt).length, uRestList = manRes.removedItems.filter(matchIt).map(toRestEnt);
    const targetCnt = Math.max(0, bCnt + Math.max(lApp, rApp) + uRestList.length - Math.max(uAddMan, lMiss, rMiss));
    const appPool = [...lList, ...rList].sort((a, b) => cmpStr(entrySortKey(a), entrySortKey(b)));
    const combined = [...bList.slice(0, Math.max(0, bCnt - Math.max(uAddMan, lMiss, rMiss))), ...uRestList];
    while (combined.length < targetCnt && appPool.length > 0) { const nx = appPool.shift(); if (nx) combined.push(nx); }
    combined.slice(0, targetCnt).forEach(e => resolvedEntries.push(e));
  });

  const wipeItemsOnPrune = shouldPrune && !bCk.pruned;
  /** @type {CkDvPTxToken[]} */ const outPTxTokens = [];
  /** @type {HniBankTxn[]} */ const outItems = [];
  resolvedEntries.forEach(e => { if (e.isPTx || wipeItemsOnPrune || !e.item) outPTxTokens.push({ ...e.tok }); else outItems.push(e.item); });
  return {
    outItems, outPTxTokens,
    outTotal: outPTxTokens.reduce((a, t) => a + t.amt, 0) + outItems.reduce((a, x) => a + clampMoneyInt(x.amount), 0),
    outCount: outPTxTokens.length + outItems.length
  };
}

/** @param {any} bCk @param {any} side @param {any[]} sideAdded @param {any[]} sideRestored @param {any[]} mergedAdded @param {any[]} removedItems @param {any[]} bItems @param {boolean} bWiped @returns {{ visApp: CkActiveEntry[], opaqueAmt: number, opaqueCnt: number, preDedupAmt: number, preDedupCnt: number, preTxDrops: Map<string, { count: number, allowZero: boolean }>, missBaseAmt: number, missBaseCnt: number, suffix: string }} */
function analyzeLegacySide(bCk, side, sideAdded, sideRestored, mergedAdded, removedItems, bItems, bWiped) {
  const sFull = hasFullActiveTokens(side), sEntries = activeEntriesOf(side);
  const bBaseRem = countTokensBy(bItems.map(ckDvItemToken), sigKey), sRestRem = countTokensBy(sideRestored.map(ckDvItemToken), sigKey);
  /** @type {CkActiveEntry[]} */ const visApp = [];
  sEntries.forEach(e => {
    if (e.isPTx && !sFull) return;
    const sg = sigKey(e.tok), rb = bBaseRem.get(sg) || 0;
    if (rb > 0) { bBaseRem.set(sg, rb - 1); return; }
    const rr = sRestRem.get(sg) || 0;
    if (rr > 0) { sRestRem.set(sg, rr - 1); return; }
    visApp.push(e);
  });
  const visAmt = visApp.reduce((a, e) => a + e.tok.amt, 0), visCnt = visApp.length;
  let missBaseAmt = 0, missBaseCnt = 0;
  const sideAllToks = new Set([...sEntries.map(e => sigKey(e.tok)), ...sideAdded.map(it => sigKey(ckDvItemToken(it)))]);
  bItems.forEach(it => { if (!sideAllToks.has(sigKey(ckDvItemToken(it)))) { missBaseAmt += clampMoneyInt(it?.amount); missBaseCnt += 1; } });

  let preDedupAmt = 0, preDedupCnt = 0;
  /** @type {Map<string, { count: number, allowZero: boolean }>} */ let preTxDrops = new Map();
  if (side?.pruned && !sFull && bItems.length > 0) {
    const pre = detectWipedCkDvPrePruneDedupe(bCk, side, sideAdded, sideRestored, bItems, countCkDvByKey(mergedAdded, ckDvSigEx), removedItems);
    preDedupAmt = pre.amount; preDedupCnt = pre.count; preTxDrops = pre.txDrops;
  } else if (sFull && !bCk?.pruned && bItems.length > 0) {
    const bTx = countTokensBy(bItems.map(ckDvItemToken), t => t.txH), sAddTx = countTokensBy(sideAdded.map(ckDvItemToken), t => t.txH);
    const sRestTx = countTokensBy(sideRestored.map(ckDvItemToken), t => t.txH), sActTx = countTokensBy(sEntries.map(e => e.tok), t => t.txH);
    bTx.forEach((bC, txH) => { const exp = bC - (sAddTx.get(txH) || 0) + (sRestTx.get(txH) || 0), got = sActTx.get(txH) || 0; if (exp > got) preTxDrops.set(txH, { count: exp - got, allowZero: got === 0 }); });
  }

  let opaqueAmt = 0, opaqueCnt = 0;
  if (side?.pruned && !sFull) {
    const bTot = clampMoneyInt(bCk?.total), bCnt = bCk?.pruned ? Math.max(0, parseInt(bCk.count, 10) || 0) : bItems.length;
    const sTot = clampMoneyInt(side?.total), sCnt = Math.max(0, parseInt(side?.count, 10) || 0), bItemSigs = new Set(bItems.map(ckDvSigEx));
    const sExclBase = sideAdded.filter(it => bItemSigs.has(ckDvSigEx(it)));
    opaqueAmt = (sTot - bTot) + sExclBase.reduce((a, it) => a + clampMoneyInt(it?.amount), 0) - sideRestored.reduce((a, it) => a + clampMoneyInt(it?.amount), 0) - visAmt + preDedupAmt;
    opaqueCnt = (sCnt - bCnt) + sExclBase.length - sideRestored.length - visCnt + preDedupCnt;
    if (bWiped && opaqueAmt < 0 && preDedupAmt === 0 && !bCk?.pruned) { opaqueAmt = 0; opaqueCnt = 0; }
  }
  return { visApp, opaqueAmt, opaqueCnt, preDedupAmt, preDedupCnt, preTxDrops, missBaseAmt, missBaseCnt, suffix: ckDvAppendSuffix(bCk, side) };
}

/** @param {any} bCk @param {any} lCk @param {any} rCk @param {ReturnType<typeof mergeCkDvManualThreeWay>} manRes @param {boolean} shouldPrune @returns {{ outItems: any[], outPTxTokens: CkDvPTxToken[], outTotal: number, outCount: number }} */
function mergeCkDvActiveLegacy(bCk, lCk, rCk, manRes, shouldPrune) {
  const bItems = arrOf(bCk), bItemSigs = new Set(bItems.map(ckDvSigEx));
  const bTot = clampMoneyInt(bCk?.total), bCnt = bCk?.pruned ? Math.max(0, parseInt(bCk.count, 10) || 0) : bItems.length;
  const bOpaqueAmt = bCk?.pruned ? Math.max(0, bTot - bItems.reduce((a, x) => a + clampMoneyInt(x?.amount), 0)) : 0;
  const bOpaqueCnt = bCk?.pruned ? Math.max(0, bCnt - bItems.length) : 0;
  const isWiped = (/** @type {any} */ side, /** @type {any[]} */ added) => !!(side?.pruned && bItems.length && arrOf(side).every(w => !bItemSigs.has(ckDvSigEx(w))) && bItems.some(x => !new Set(added.map(ckDvSigEx)).has(ckDvSigEx(x))));
  const lWiped = isWiped(lCk, manRes.lAlign.addedSide), rWiped = isWiped(rCk, manRes.rAlign.addedSide);
  const lAna = analyzeLegacySide(bCk, lCk, manRes.lAlign.addedSide, manRes.lRestoredList, manRes.addedItems, manRes.removedItems, bItems, lWiped);
  const rAna = analyzeLegacySide(bCk, rCk, manRes.rAlign.addedSide, manRes.rRestoredList, manRes.addedItems, manRes.removedItems, bItems, rWiped);

  const baseExclDrops = manRes.addedItems.filter(it => bItemSigs.has(ckDvSigEx(it))).map(ckDvItemToken);
  /** @type {CkActiveEntry[]} */
  let keptBase = subtractTokensFromEntries(bItems.map(it => ({ isPTx: false, tok: ckDvItemToken(it), item: cloneBankItem(it) })), baseExclDrops);
  /** @type {Map<string, { count: number, allowZero: boolean }>} */ const combinedDrops = new Map();
  [lAna.preTxDrops, rAna.preTxDrops].forEach(mp => mp.forEach((v, txH) => {
    const prev = combinedDrops.get(txH);
    combinedDrops.set(txH, { count: Math.max(prev ? prev.count : 0, v.count), allowZero: !!(prev?.allowZero || v.allowZero) });
  }));
  if (combinedDrops.size > 0) {
    /** @type {CkActiveEntry[]} */ const afterDed = [];
    const seenTx = new Set();
    keptBase.forEach(e => {
      const dr = e.tok.txH ? combinedDrops.get(e.tok.txH) : null;
      if (dr && dr.count > 0 && (dr.allowZero || seenTx.has(e.tok.txH))) { dr.count -= 1; return; }
      if (e.tok.txH) seenTx.add(e.tok.txH);
      afterDed.push(e);
    });
    keptBase = afterDed;
  }
  const addAmt = manRes.addedItems.reduce((a, x) => a + clampMoneyInt(x?.amount), 0);
  const missSub = (lAna.opaqueAmt < 0 && lAna.opaqueAmt === -lAna.missBaseAmt && lAna.opaqueCnt === -lAna.missBaseCnt && rAna.opaqueAmt >= 0) ? Math.max(0, lAna.missBaseCnt - manRes.addedItems.length) : 0;
  const missSubAmt = missSub > 0 ? Math.max(0, lAna.missBaseAmt - addAmt) : 0;
  const missSubR = (rAna.opaqueAmt < 0 && rAna.opaqueAmt === -rAna.missBaseAmt && rAna.opaqueCnt === -rAna.missBaseCnt && lAna.opaqueAmt >= 0) ? Math.max(0, rAna.missBaseCnt - manRes.addedItems.length) : 0;
  const missSubRAmt = missSubR > 0 ? Math.max(0, rAna.missBaseAmt - addAmt) : 0;

  const restEntries = manRes.removedItems.map(it => ({ isPTx: false, tok: ckDvItemToken(it), item: cloneBankItem(it) }));
  /** @type {CkActiveEntry[]} */ const mergedVisApp = [];
  const seenVisTx = new Set(), seenVisSig = new Map();
  [...lAna.visApp, ...rAna.visApp].sort((a, b) => cmpStr(entrySortKey(a), entrySortKey(b))).forEach(e => {
    if (e.tok.txH) { if (!seenVisTx.has(e.tok.txH)) { seenVisTx.add(e.tok.txH); mergedVisApp.push(e); } }
    else {
      const sg = sigKey(e.tok), c = seenVisSig.get(sg) || 0, lim = Math.max(lAna.visApp.filter(x => sigKey(x.tok) === sg).length, rAna.visApp.filter(x => sigKey(x.tok) === sg).length);
      if (c < lim) { seenVisSig.set(sg, c + 1); mergedVisApp.push(e); }
    }
  });
  const visAmt = mergedVisApp.reduce((a, e) => a + e.tok.amt, 0), visCnt = mergedVisApp.length;

  const lOpPos = lAna.opaqueAmt > 0 || lAna.opaqueCnt > 0, rOpPos = rAna.opaqueAmt > 0 || rAna.opaqueCnt > 0;
  const sameSufLR = !!(lAna.suffix && rAna.suffix && lAna.suffix === rAna.suffix && lAna.suffix !== "dữ liệu dán");
  const lDupVis = !!(lOpPos && lAna.suffix && lAna.suffix !== "dữ liệu dán" && (lAna.suffix === rAna.suffix || !rOpPos) && lAna.opaqueAmt === visAmt && lAna.opaqueCnt === visCnt);
  const rDupVis = !!(rOpPos && rAna.suffix && rAna.suffix !== "dữ liệu dán" && (rAna.suffix === lAna.suffix || !lOpPos) && rAna.opaqueAmt === visAmt && rAna.opaqueCnt === visCnt);
  let opAppAmt = 0, opAppCnt = 0;
  if (lOpPos && rOpPos && sameSufLR && lAna.opaqueAmt === rAna.opaqueAmt && lAna.opaqueCnt === rAna.opaqueCnt && !lDupVis && !rDupVis) {
    opAppAmt = lAna.opaqueAmt; opAppCnt = lAna.opaqueCnt;
  } else {
    if (lOpPos && !lDupVis) { opAppAmt += lAna.opaqueAmt; opAppCnt += lAna.opaqueCnt; }
    if (rOpPos && !rDupVis) { opAppAmt += rAna.opaqueAmt; opAppCnt += rAna.opaqueCnt; }
  }

  const combinedEntries = [...keptBase, ...restEntries, ...mergedVisApp];
  const wipeItemsOnPrune = shouldPrune && (!bCk.pruned || lWiped || rWiped);
  /** @type {HniBankTxn[]} */ const outItems = [];
  /** @type {CkDvPTxToken[]} */ const outPTxTokens = [];
  if (wipeItemsOnPrune) combinedEntries.forEach(e => outPTxTokens.push({ ...e.tok }));
  else combinedEntries.forEach(e => { if (e.item) outItems.push(e.item); else outPTxTokens.push({ ...e.tok }); });
  return {
    outItems, outPTxTokens,
    outTotal: Math.max(0, bOpaqueAmt + keptBase.reduce((a, e) => a + e.tok.amt, 0) + restEntries.reduce((a, e) => a + e.tok.amt, 0) + visAmt + opAppAmt - missSubAmt - missSubRAmt),
    outCount: Math.max(0, bOpaqueCnt + keptBase.length + restEntries.length + visCnt + opAppCnt - missSub - missSubR - (bCk?.pruned ? 0 : Math.max(0, baseExclDrops.length - (bItems.length - keptBase.length))))
  };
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
  const ckContentKey = (/** @type {any} */ x) => {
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
  /** @type {any[]} */ const autoExcl = [];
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

/** @param {any} rep @returns {boolean} */
export function hasActiveUnprunedCkDvItems(rep) {
  if (!rep || typeof rep !== "object" || !Array.isArray(rep.items)) return false;
  if (rep.pruned) return rep.items.length > 0;
  return rep.items.length > 0 || (Array.isArray(rep.excludedItems) && rep.excludedItems.length > 0) || Boolean(rep.fileName);
}

/** @param {any[]} items @param {any[]} excludedItems @returns {{ validIds: Set<string>, baseToIds: Map<string, string[]>, txToIds: Map<string, string[]>, excludedBaseIds: Set<string>, excludedSigs: Set<string>, amtById: Map<string, number> }} */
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
 * @param {any} claimIds @param {Map<string, any>} sourceById @param {Map<string, any>} fallbackById @param {ReturnType<typeof buildCkTargetInfo>} targetInfo @param {Set<string>} otherClaimedSet
 * @param {boolean} [preserveUnknownOpt] @param {Set<string> | null} [pTxSigsOpt] @returns {string[]}
 */
export function mapCkClaimsToTarget(claimIds, sourceById, fallbackById, targetInfo, otherClaimedSet, preserveUnknownOpt, pTxSigsOpt) {
  /** @type {string[]} */ const out = [];
  /** @type {Set<string>} */ const seen = new Set();
  const pickFrom = (/** @type {string[] | undefined} */ cands) => (!cands || !cands.length) ? "" : (cands.find(c => !seen.has(c) && !otherClaimedSet.has(c)) || cands.find(c => !seen.has(c)) || "");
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
      const exMatch = exclList.find((/** @type {any} */ ex) => ex && ex.manualExcluded === true && ckItemBaseId(ex) === baseId);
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
