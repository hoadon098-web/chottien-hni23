// V24.4: gộp 3 chiều các khoản thẻ và khoản CK Dịch vụ mà nhân viên nhận (tách từ sync-conflicts.js).
// Module thuần: chỉ tính trên dữ liệu được truyền vào.
import { VALID_CARD_KEYS_SET } from "./app-constants.js";
import { buildCkItemIdMap, buildCkTargetInfo, ckItemBaseId, hasActiveUnprunedCkDvItems, mapCkClaimsToTarget } from "./ckdv-merge.js";
import { parseCkDvPTx } from "./ckdv-sanitize.js";
import { clampMoneyInt, sanitizeCkClaimList } from "./data-sanitize.js";

/**
 * @template T
 * @param {T[] | null | undefined} baseArr
 * @param {T[] | null | undefined} localArr
 * @param {T[] | null | undefined} remoteArr
 * @param {(x: T) => string} keyFn
 * @param {(x: T) => T} cloneFn
 * @returns {T[]}
 */
export function mergeClaimSetThreeWay(baseArr, localArr, remoteArr, keyFn, cloneFn) {
  const bList = Array.isArray(baseArr) ? baseArr : [];
  const lList = Array.isArray(localArr) ? localArr : [];
  const rList = Array.isArray(remoteArr) ? remoteArr : [];
  /** @type {Map<string, T>} */ const bMap = new Map();
  bList.forEach(x => { const k = keyFn(x); if (k && !bMap.has(k)) bMap.set(k, x); });
  /** @type {Map<string, T>} */ const lMap = new Map();
  lList.forEach(x => { const k = keyFn(x); if (k && !lMap.has(k)) lMap.set(k, x); });
  /** @type {Map<string, T>} */ const rMap = new Map();
  rList.forEach(x => { const k = keyFn(x); if (k && !rMap.has(k)) rMap.set(k, x); });
  /** @type {T[]} */ const out = [];
  /** @type {Set<string>} */ const seen = new Set();
  rList.forEach(rIt => {
    const k = keyFn(rIt);
    if (!k || seen.has(k) || (bMap.has(k) && !lMap.has(k))) return;
    const bIt = bMap.get(k), lIt = lMap.get(k);
    const pick = (bIt && lIt && JSON.stringify(lIt) !== JSON.stringify(bIt) && JSON.stringify(rIt) === JSON.stringify(bIt)) ? lIt : rIt;
    seen.add(k);
    out.push(cloneFn(pick));
  });
  lList.forEach(lIt => {
    const k = keyFn(lIt);
    if (!k || seen.has(k) || (bMap.has(k) && !rMap.has(k))) return;
    seen.add(k);
    out.push(cloneFn(lIt));
  });
  return out;
}

/**
 * @param {HniDay} base
 * @param {HniDay} local
 * @param {HniDay} remote
 * @param {HniDay} merged
 * @param {(s: number) => boolean} canWriteSlot
 * @param {boolean} hasStrictStaffSlot
 * @returns {boolean}
 */
export function mergeDayCardItemsAndValsThreeWay(base, local, remote, merged, canWriteSlot, hasStrictStaffSlot) {
  const bCardList = Array.isArray(base.cardItems) ? base.cardItems : [];
  const lCardList = Array.isArray(local.cardItems) ? local.cardItems : [];
  const rCardList = Array.isArray(remote.cardItems) ? remote.cardItems : [];
  const lChanged = JSON.stringify(lCardList) !== JSON.stringify(bCardList);
  const rChanged = JSON.stringify(rCardList) !== JSON.stringify(bCardList);
  if (!lChanged && !rChanged) return false;

  /** @type {Map<string, HniCardItem>} */ const bById = new Map();
  /** @type {Map<string, HniCardItem>} */ const lById = new Map();
  /** @type {Map<string, HniCardItem>} */ const rById = new Map();
  /** @type {string[]} */ const allIds = [];
  /** @type {Set<string>} */ const seenAll = new Set();
  /** @type {any[][]} */ const lNoId = Array.from({ length: 9 }, () => /** @type {unknown[]} */ ([]));
  /** @type {unknown[][]} */ const bNoId = Array.from({ length: 9 }, () => /** @type {unknown[]} */ ([]));
  /** @type {unknown[][]} */ const rNoId = Array.from({ length: 9 }, () => /** @type {unknown[]} */ ([]));
  /** @param {HniCardItem[]} arr @param {Map<string, unknown>} byId @param {unknown[][]} noId @param {boolean} orderPush */
  const collect = (arr, byId, noId, orderPush) => {
    arr.forEach(it => {
      if (!it || typeof it !== "object") return;
      const cid = it.id ? String(it.id).trim() : "";
      if (cid) {
        if (!byId.has(cid)) byId.set(cid, it);
        if (orderPush && !seenAll.has(cid)) { seenAll.add(cid); allIds.push(cid); }
      } else {
        const si = Number(it.staffIdx);
        if (si >= 0 && si <= 8) noId[si].push(it);
      }
    });
  };
  collect(rCardList, rById, rNoId, true);
  collect(lCardList, lById, lNoId, true);
  collect(bCardList, bById, bNoId, true);

  /** @type {HniCardItem[]} */ const mergedCards = [];
  for (let s = 0; s < 9; s++) {
    const list = (canWriteSlot(s) && JSON.stringify(lNoId[s]) !== JSON.stringify(bNoId[s])) ? lNoId[s] : rNoId[s];
    list.forEach(it => mergedCards.push({ ...it }));
  }
  allIds.forEach(cid => {
    const bIt = bById.get(cid) || null;
    const lIt = lById.get(cid) || null;
    const rIt = rById.get(cid) || null;
    /** @type {any} */
    let chosen = null;
    if (hasStrictStaffSlot) {
      if (rIt && !canWriteSlot(Number(rIt.staffIdx))) chosen = rIt;
      else if (bIt && !canWriteSlot(Number(bIt.staffIdx))) chosen = rIt;
      else if (lIt && !canWriteSlot(Number(lIt.staffIdx))) chosen = rIt;
      else {
        const lCh = JSON.stringify(lIt) !== JSON.stringify(bIt);
        const rCh = JSON.stringify(rIt) !== JSON.stringify(bIt);
        chosen = (lCh && !rCh) ? lIt : rIt;
      }
    } else {
      const lCh = JSON.stringify(lIt) !== JSON.stringify(bIt);
      const rCh = JSON.stringify(rIt) !== JSON.stringify(bIt);
      if (lCh && !rCh) chosen = lIt;
      else if (!lCh && rCh) chosen = rIt;
      else if (lCh && rCh) chosen = lIt;
      else chosen = rIt;
    }
    if (chosen) mergedCards.push({ ...chosen });
  });
  merged.cardItems = mergedCards;

  /** @param {HniCardItem[]} arr */
  const cardSumMap = (arr) => {
    /** @type {Map<string, number>} */ const out = new Map();
    arr.forEach(it => {
      if (!it || typeof it !== "object") return;
      const k = String(it.key || "");
      const s = Number(it.staffIdx);
      if (!VALID_CARD_KEYS_SET.has(k) || !Number.isInteger(s) || s < 0 || s > 8) return;
      const key = `${k}|${s}`;
      out.set(key, clampMoneyInt((out.get(key) || 0) + clampMoneyInt(it.amount)));
    });
    return out;
  };
  const bSum = cardSumMap(bCardList), lSum = cardSumMap(lCardList), rSum = cardSumMap(rCardList), mSum = cardSumMap(mergedCards);
  let valsAdjusted = false;
  let valsDiffFromRemote = false;
  for (const k of VALID_CARD_KEYS_SET) {
    if (!Array.isArray(merged.vals?.[k])) continue;
    for (let s = 0; s < 9; s++) {
      if (!canWriteSlot(s)) continue;
      const ks = `${k}|${s}`;
      const bVal = clampMoneyInt(base.vals?.[k]?.[s]);
      const lVal = clampMoneyInt(local.vals?.[k]?.[s]);
      const rVal = clampMoneyInt(remote.vals?.[k]?.[s]);
      const bNon = bVal - (bSum.get(ks) || 0);
      const lNon = lVal - (lSum.get(ks) || 0);
      const rNon = rVal - (rSum.get(ks) || 0);
      const mNon = (lNon !== bNon) ? lNon : rNon;
      const nextVal = clampMoneyInt((mSum.get(ks) || 0) + mNon);
      if (nextVal !== clampMoneyInt(merged.vals[k][s])) {
        merged.vals[k][s] = nextVal;
        valsAdjusted = true;
      }
      if (nextVal !== rVal) valsDiffFromRemote = true;
    }
  }
  if (valsAdjusted || (lChanged && rChanged)) {
    merged.splitBM = null;
    merged.splitDV = null;
  }
  return lChanged && (JSON.stringify(mergedCards) !== JSON.stringify(rCardList) || valsDiffFromRemote);
}

/** @param {any} rep @returns {{ amtMap: Map<string, number>, itemById: Map<string, unknown> } | null} */
function buildSideCkMaps(rep) {
  if (!rep || typeof rep !== "object" || !Array.isArray(rep.items) || !rep.items.length) return null;
  const idMap = buildCkItemIdMap(rep.items);
  /** @type {Map<string, number>} */ const amtMap = new Map();
  /** @type {Map<string, unknown>} */ const itemById = new Map();
  rep.items.forEach((/** @type {HniBankTxn} */ it) => {
    const cid = idMap.get(it);
    if (!cid) return;
    amtMap.set(cid, clampMoneyInt(it?.amount));
    itemById.set(cid, it);
  });
  return { amtMap, itemById };
}

/**
 * @param {string[]} ids
 * @param {Map<string, number>} amtMap
 * @param {Map<string, number>} fallbackAmtMap
 * @param {Map<string, number>} excludedBaseAmtMap
 * @returns {number}
 */
function sumCkIdsAmt(ids, amtMap, fallbackAmtMap, excludedBaseAmtMap) {
  /** @type {Set<string>} */ const seen = new Set();
  let sum = 0;
  ids.forEach(cid => {
    if (!cid || seen.has(cid)) return;
    seen.add(cid);
    let amt = amtMap.get(cid);
    if (amt === undefined && fallbackAmtMap) {
      amt = fallbackAmtMap.get(cid);
      if (amt === undefined && cid.includes("#")) amt = fallbackAmtMap.get(cid.split("#")[0]);
    }
    if (amt === undefined && excludedBaseAmtMap) {
      amt = excludedBaseAmtMap.get(cid.split("#")[0]);
    }
    sum += amt || 0;
  });
  return clampMoneyInt(sum);
}

/**
 * @param {{ base: HniDay, local: HniDay, remote: HniDay, merged: HniDay, canWriteSlot: (s: number) => boolean, hasStrictStaffSlot: boolean, remoteSlotDecidedNewer: (s: number) => boolean, anyLocalDiffApplied: boolean, valsOrDenomsTouched: boolean }} mctx
 * @returns {void}
 */
export function reconcileCkClaimsAndValsThreeWay(mctx) {
  const { base, local, remote, merged, canWriteSlot, hasStrictStaffSlot, remoteSlotDecidedNewer } = mctx;
  const hasActiveTarget = hasActiveUnprunedCkDvItems(merged.ckDvReport);
  /** @type {Partial<HniCkDvReport>} */
  const mRep = merged.ckDvReport || {};
  const anySideHadItems = [merged.ckDvReport, local.ckDvReport, remote.ckDvReport, base.ckDvReport]
    .some(rep => rep && typeof rep === "object" && Array.isArray(rep.items) && rep.items.length > 0);
  const hasReconcileTarget = hasActiveTarget || (!!merged.ckDvReport && anySideHadItems);
  const targetInfo = hasReconcileTarget
    ? buildCkTargetInfo(Array.isArray(mRep.items) ? mRep.items : [], Array.isArray(mRep.excludedItems) ? mRep.excludedItems : [])
    : buildCkTargetInfo([], []);

  /** @type {Map<string, number>} */ const fallbackAmtMap = new Map();
  /** @type {Map<string, unknown>} */ const fallbackItemById = new Map();
  /** @type {Map<string, number>} */ const excludedBaseAmtMap = new Map();
  [merged.ckDvReport, local.ckDvReport, remote.ckDvReport, base.ckDvReport].forEach(rep => {
    if (!rep || typeof rep !== "object") return;
    const repHasItems = Array.isArray(rep.items) && rep.items.length > 0;
    if (rep.pruned && !repHasItems && !anySideHadItems) return;
    if (Array.isArray(rep.excludedItems)) {
      rep.excludedItems.forEach((ex) => {
        if (!ex || ex.manualExcluded !== true) return;
        const bId = ckItemBaseId(ex);
        if (bId && !excludedBaseAmtMap.has(bId)) excludedBaseAmtMap.set(bId, clampMoneyInt(ex?.amount));
      });
    }
    if (!repHasItems) return;
    const idMap = buildCkItemIdMap(rep.items);
    rep.items.forEach((it) => {
      const cid = idMap.get(it);
      if (!cid || fallbackAmtMap.has(cid)) return;
      fallbackAmtMap.set(cid, clampMoneyInt(it?.amount));
      fallbackItemById.set(cid, it);
    });
  });

  const anyReportItems = fallbackAmtMap.size > 0 || (hasReconcileTarget && excludedBaseAmtMap.size > 0);
  const bInfo = buildSideCkMaps(base.ckDvReport);
  const lInfo = buildSideCkMaps(local.ckDvReport);
  const rInfo = buildSideCkMaps(remote.ckDvReport);
  const mInfo = buildSideCkMaps(merged.ckDvReport);
  const bAmtMap = bInfo ? bInfo.amtMap : fallbackAmtMap;
  const lAmtMap = lInfo ? lInfo.amtMap : fallbackAmtMap;
  const rAmtMap = rInfo ? rInfo.amtMap : fallbackAmtMap;
  const mAmtMap = mInfo ? mInfo.amtMap : fallbackAmtMap;

  /** @type {Set<string>[]} */ const claimedBySlot = Array.from({ length: 9 }, () => new Set());
  if (hasReconcileTarget) {
    for (let s = 0; s < 9; s++) {
      const rValid = sanitizeCkClaimList(remote.ckClaims?.[s]).filter(id => targetInfo.validIds.has(id));
      if (!canWriteSlot(s)) { claimedBySlot[s] = new Set(rValid); continue; }
      const bValidSet = new Set(sanitizeCkClaimList(base.ckClaims?.[s]).filter(id => targetInfo.validIds.has(id)));
      const lValid = sanitizeCkClaimList(local.ckClaims?.[s]).filter(id => targetInfo.validIds.has(id));
      const lValidSet = new Set(lValid), rValidSet = new Set(rValid);
      rValid.forEach(id => { if (!(bValidSet.has(id) && !lValidSet.has(id))) claimedBySlot[s].add(id); });
      lValid.forEach(id => { if (!(bValidSet.has(id) && !rValidSet.has(id))) claimedBySlot[s].add(id); });
    }
  }

  const preserveUnknownIfPruned = !!mRep.pruned;
  const pTxSigs = preserveUnknownIfPruned ? new Set(parseCkDvPTx(mRep.pTx).map(t => `${t.sigH}:${t.amt}`)) : null;
  /** @param {unknown} claims @param {ReturnType<typeof buildSideCkMaps>} info @param {Set<string>} otherClaimed */
  const mapSideSlot = (claims, info, otherClaimed) =>
    hasReconcileTarget
      ? mapCkClaimsToTarget(claims, info ? info.itemById : fallbackItemById, fallbackItemById, targetInfo, otherClaimed, preserveUnknownIfPruned, pTxSigs)
      : sanitizeCkClaimList(claims);

  for (let s = 0; s < 9; s++) {
    if (!canWriteSlot(s)) continue;
    const bRaw = sanitizeCkClaimList(base.ckClaims?.[s]);
    const lRaw = sanitizeCkClaimList(local.ckClaims?.[s]);
    const rRaw = sanitizeCkClaimList(remote.ckClaims?.[s]);
    const bVal = clampMoneyInt(base.vals?.ck_dv?.[s]);
    const lVal = clampMoneyInt(local.vals?.ck_dv?.[s]);
    const rVal = clampMoneyInt(remote.vals?.ck_dv?.[s]);
    const bNon = bVal - sumCkIdsAmt(bRaw, bAmtMap, fallbackAmtMap, excludedBaseAmtMap);
    const lNon = lVal - sumCkIdsAmt(lRaw, lAmtMap, fallbackAmtMap, excludedBaseAmtMap);
    const rNon = rVal - sumCkIdsAmt(rRaw, rAmtMap, fallbackAmtMap, excludedBaseAmtMap);

    /** @type {Set<string>} */ const otherClaimed = new Set();
    for (let j = 0; j < 9; j++) { if (j !== s) claimedBySlot[j].forEach(id => otherClaimed.add(id)); }
    const bIds = mapSideSlot(bRaw, bInfo, otherClaimed);
    const lIds = mapSideSlot(lRaw, lInfo, otherClaimed);
    const rIds = mapSideSlot(rRaw, rInfo, otherClaimed);

    let lIdsForMerge = lIds;
    if (!hasStrictStaffSlot && remoteSlotDecidedNewer(s)) {
      const bSet = new Set(bIds), rSet = new Set(rIds);
      /** @type {Set<string>[]} */ const rOth = [];
      /** @type {Set<string>[]} */ const bOth = [];
      /** @type {Set<string>[]} */ const lOth = [];
      for (let j = 0; j < 9; j++) {
        if (j === s) continue;
        rOth.push(new Set(mapSideSlot(remote.ckClaims?.[j], rInfo, new Set())));
        bOth.push(new Set(mapSideSlot(base.ckClaims?.[j], bInfo, new Set())));
        lOth.push(new Set(mapSideSlot(local.ckClaims?.[j], lInfo, new Set())));
      }
      lIdsForMerge = lIds.filter(cid => {
        if (bSet.has(cid) || rSet.has(cid)) return true;
        return !rOth.some((rs, idx) => rs.has(cid) && !(bOth[idx].has(cid) && !lOth[idx].has(cid)));
      });
    }

    const nextCk = sanitizeCkClaimList(mergeClaimSetThreeWay(bIds, lIdsForMerge, rIds, (/** @type {string} */ x) => x, (/** @type {string} */ x) => x));
    claimedBySlot[s] = new Set(nextCk);
    if (!Array.isArray(merged.ckClaims)) merged.ckClaims = Array.from({ length: 9 }, () => /** @type {string[]} */ ([]));
    merged.ckClaims[s] = nextCk;

    const ckChangedFromRemote = JSON.stringify(nextCk) !== JSON.stringify(rRaw);
    if (anyReportItems) {
      const mClaimSum = sumCkIdsAmt(nextCk, mAmtMap, fallbackAmtMap, excludedBaseAmtMap);
      const mNon = (lNon !== bNon) ? lNon : rNon;
      const rawVal = clampMoneyInt(mClaimSum + mNon);
      const nextVal = (bVal >= 0 && lVal >= 0 && rVal >= 0 && rawVal < 0) ? 0 : rawVal;
      const curVal = clampMoneyInt(merged.vals?.ck_dv?.[s]);
      if (Array.isArray(merged.vals?.ck_dv) && nextVal !== curVal) {
        merged.vals.ck_dv[s] = nextVal;
        mctx.merged.splitBM = null;
        mctx.merged.splitDV = null;
        mctx.valsOrDenomsTouched = true;
      }
      if (nextVal !== rVal || ckChangedFromRemote) {
        mctx.anyLocalDiffApplied = true;
        mctx.merged.splitBM = null;
        mctx.merged.splitDV = null;
        mctx.valsOrDenomsTouched = true;
      }
    } else if (ckChangedFromRemote) {
      mctx.anyLocalDiffApplied = true;
    }
  }
}
