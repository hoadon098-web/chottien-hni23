// Tách từ ckdv-merge.js (V21.2): gộp danh sách khoản CK DV đang hoạt động theo mã (token) — bản đầy đủ và bản cũ (legacy) — cùng các hàm phụ. Module thuần.
import { clampMoneyInt } from "./data-sanitize.js";
import { ckDvItemToken, ckDvSigEx, countCkDvByKey, detectWipedCkDvPrePruneDedupe, parseCkDvPTx, PTX_MAX_TOKENS } from "./ckdv-sanitize.js";

/** @typedef {import("./ckdv-sanitize.js").CkDvPTxToken} CkDvPTxToken */
/** @typedef {{ isPTx: boolean, tok: CkDvPTxToken, item: HniBankTxn | null }} CkActiveEntry */

/** @param {CkDvPTxToken[]} arr @param {(t: CkDvPTxToken) => string} keyFn @returns {Map<string, number>} */
export function countTokensBy(arr, keyFn) {
  /** @type {Map<string, number>} */ const out = new Map();
  arr.forEach(t => { const k = keyFn(t); if (k) out.set(k, (out.get(k) || 0) + 1); });
  return out;
}
/** @param {HniCkDvReport} rep @returns {HniBankTxn[]} */
export const manOf = (rep) => (Array.isArray(rep?.excludedItems) ? rep.excludedItems : []).filter((/** @type {HniBankTxn} */ x) => x && x.manualExcluded === true);
/** @param {HniCkDvReport} rep @returns {HniBankTxn[]} */
export const autOf = (rep) => (Array.isArray(rep?.excludedItems) ? rep.excludedItems : []).filter((/** @type {HniBankTxn} */ x) => x && x.manualExcluded !== true);
/** @param {HniCkDvReport} rep @returns {HniBankTxn[]} */
export const arrOf = (rep) => (Array.isArray(rep?.items) ? rep.items : []);
/** @param {any} it @returns {HniBankTxn} */
const cloneBankItem = (it) => ({ date: String(it?.date || ""), counterAcc: String(it?.counterAcc || ""), ref: String(it?.ref || ""), desc: String(it?.desc || ""), amount: clampMoneyInt(it?.amount) });
/** @param {CkDvPTxToken} t @returns {string} */
export const sigKey = (t) => `${t.sigH}:${t.amt}`;
/** @param {string} a @param {string} b @returns {number} */
export const cmpStr = (a, b) => (a < b ? -1 : a > b ? 1 : 0);
/** @param {CkActiveEntry} e @returns {string} */
const entrySortKey = (e) => `${e.isPTx ? 1 : 0}|${e.tok.sigH}|${e.tok.amt}|${e.item?.date || ""}|${e.item?.counterAcc || ""}|${e.item?.ref || ""}|${e.item?.desc || ""}`;
/** @param {HniCkDvReport} rep @returns {CkDvPTxToken[]} */
export function activeTokensOf(rep) {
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
export function hasFullActiveTokens(rep) {
  if (!rep || typeof rep !== "object" || !rep.pruned) return true;
  const pTokens = parseCkDvPTx(rep.pTx), items = arrOf(rep), cnt = Math.max(0, parseInt(rep.count, 10) || 0);
  if (cnt > PTX_MAX_TOKENS && pTokens.length === PTX_MAX_TOKENS) return true;
  if (pTokens.length + items.length !== cnt) return false;
  return pTokens.reduce((a, t) => a + t.amt, 0) + items.reduce((a, x) => a + clampMoneyInt(x?.amount), 0) === clampMoneyInt(rep.total);
}
/** @param {HniCkDvReport} bCk @param {HniCkDvReport} rep @returns {string} */
export function ckDvAppendSuffix(bCk, rep) {
  const bFn = String(bCk?.fileName || ""), fn = String(rep?.fileName || "");
  return (bFn ? fn.startsWith(`${bFn} + `) : fn.startsWith(" + ")) ? fn.slice(bFn ? bFn.length + 3 : 3).trim() : "";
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
  /** @param {CkActiveEntry[]} baseTaken */
  const pickExtra = (baseTaken) => {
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
  /** @param {CkActiveEntry[]} sMod */
  const dropPrefix = (sMod) => bModList.length >= 2 && sMod.length === 1 && sigKey(sMod[0].tok) !== sigKey(bModList[0].tok);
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
/** @param {HniCkDvReport} bCk @param {unknown} lCk @param {unknown} rCk @param {ReturnType<typeof import("./ckdv-merge.js").mergeCkDvManualThreeWay>} manRes @param {boolean} shouldPrune @returns {{ outItems: unknown[], outPTxTokens: CkDvPTxToken[], outTotal: number, outCount: number }} */
export function mergeCkDvActiveFullTokens(bCk, lCk, rCk, manRes, shouldPrune) {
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

  /** @param {unknown} it */
  const toRestEnt = (it) => ({ isPTx: false, tok: ckDvItemToken(it), item: cloneBankItem(it) });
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
    /** @param {CkActiveEntry} e */
    const matchEnt = (e) => !e.tok.txH && sigKey(e.tok) === sg;
    /** @param {unknown} it */
    const matchIt = (it) => { const t = ckDvItemToken(it); return !t.txH && sigKey(t) === sg; };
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
/** @param {any} bCk @param {any} side @param {any[]} sideAdded @param {any[]} sideRestored @param {unknown[]} mergedAdded @param {unknown[]} removedItems @param {HniBankTxn[]} bItems @param {boolean} bWiped @returns {{ visApp: CkActiveEntry[], opaqueAmt: number, opaqueCnt: number, preDedupAmt: number, preDedupCnt: number, preTxDrops: Map<string, { count: number, allowZero: boolean }>, missBaseAmt: number, missBaseCnt: number, suffix: string }} */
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
/** @param {any} bCk @param {unknown} lCk @param {unknown} rCk @param {ReturnType<typeof import("./ckdv-merge.js").mergeCkDvManualThreeWay>} manRes @param {boolean} shouldPrune @returns {{ outItems: unknown[], outPTxTokens: CkDvPTxToken[], outTotal: number, outCount: number }} */
export function mergeCkDvActiveLegacy(bCk, lCk, rCk, manRes, shouldPrune) {
  const bItems = arrOf(bCk), bItemSigs = new Set(bItems.map(ckDvSigEx));
  const bTot = clampMoneyInt(bCk?.total), bCnt = bCk?.pruned ? Math.max(0, parseInt(bCk.count, 10) || 0) : bItems.length;
  const bOpaqueAmt = bCk?.pruned ? Math.max(0, bTot - bItems.reduce((a, x) => a + clampMoneyInt(x?.amount), 0)) : 0;
  const bOpaqueCnt = bCk?.pruned ? Math.max(0, bCnt - bItems.length) : 0;
  /** @param {any} side @param {unknown[]} added */
  const isWiped = (side, added) => !!(side?.pruned && bItems.length && arrOf(side).every(w => !bItemSigs.has(ckDvSigEx(w))) && bItems.some(x => !new Set(added.map(ckDvSigEx)).has(ckDvSigEx(x))));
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
