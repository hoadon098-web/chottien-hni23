// V24.4: làm sạch báo cáo CK Dịch vụ và mã rút gọn của từng bút toán (tách từ data-sanitize.js).
// Module thuần: chỉ nhận tham số và trả kết quả.
import { clampMoneyInt, cleanIdStr, cleanTextCap } from "./data-sanitize.js";

/** @typedef {{ txH: string, sigH: string, amt: number }} CkDvPTxToken */

export const PTX_MAX_TOKENS = 1200;

/** @param {any} it @returns {string} */
export function ckDvSigEx(it) {
  return `${it?.date || ""}|${it?.counterAcc || ""}|${it?.ref || ""}|${it?.desc || ""}|${Number(it?.amount) || 0}`;
}

/** @param {any} it @returns {string} */
export function ckDvTxKey(it) {
  const ref = String(it?.ref || "").trim().toUpperCase().replace(/\s+/g, "");
  const amt = Math.round(Number(it?.amount) || 0);
  return ref.length >= 6 ? `R|${ref}|${amt}` : "";
}

/** @param {unknown} str @returns {string} */
export function ckDvHash12(str) {
  const s = String(str ?? "");
  let h1 = 0x811c9dc5, h2 = 5381;
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    h1 = Math.imul(h1 ^ c, 16777619) >>> 0;
    h2 = ((h2 * 33) ^ c) >>> 0;
  }
  return (h1 >>> 0).toString(36).padStart(6, "0").slice(-6) + (h2 >>> 0).toString(36).padStart(6, "0").slice(-6);
}

/** @param {unknown[]} arr @param {(it: unknown) => string} keyFn @returns {Map<string, number>} */
export function countCkDvByKey(arr, keyFn) {
  /** @type {Map<string, number>} */ const out = new Map();
  (Array.isArray(arr) ? arr : []).forEach(it => {
    const k = keyFn(it);
    if (k) out.set(k, (out.get(k) || 0) + 1);
  });
  return out;
}

/** @param {any} it @returns {CkDvPTxToken} */
export function ckDvItemToken(it) {
  const txK = ckDvTxKey(it);
  return { txH: txK ? ckDvHash12(txK) : "", sigH: ckDvHash12(ckDvSigEx(it)), amt: clampMoneyInt(it?.amount) };
}

/** @param {unknown} raw @returns {CkDvPTxToken[]} */
export function parseCkDvPTx(raw) {
  if (typeof raw !== "string" || !raw.trim()) return [];
  /** @type {CkDvPTxToken[]} */ const out = [];
  const parts = raw.split(",");
  for (let i = 0; i < parts.length && out.length < PTX_MAX_TOKENS; i++) {
    const m = parts[i].trim().match(/^(?:([0-9a-z]{6,14})\.|_)([0-9a-z]{6,14}):(-?\d+)$/);
    if (!m) continue;
    out.push({ txH: m[1] || "", sigH: m[2], amt: clampMoneyInt(m[3]) });
  }
  return out;
}

/** @param {CkDvPTxToken[]} tokens @returns {string} */
export function serializeCkDvPTx(tokens) {
  if (!Array.isArray(tokens) || !tokens.length) return "";
  return tokens.slice(0, PTX_MAX_TOKENS).map(t => `${t.txH ? `${t.txH}.` : "_"}${t.sigH}:${clampMoneyInt(t.amt)}`).join(",");
}

/** @param {any} raw @returns {{ total: number, count: number, fileName: string, uploadedAt: number, items: HniBankTxn[], excludedItems: HniBankTxn[], excludedTotal: number, pruned: boolean, repId?: string, pTx?: string } | null} */
export function sanitizeCkDvReportObj(raw) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const total = clampMoneyInt(raw.total);
  /** @param {any} it @param {boolean} includeReason */
  const sanitizeTx = (it, includeReason) => {
    if (!it || typeof it !== "object") return null;
    /** @type {HniBankTxn} */
    const obj = {
      date: cleanTextCap(it.date || "", 40),
      counterAcc: cleanTextCap(it.counterAcc || "", 60),
      ref: cleanTextCap(it.ref || "", 60),
      desc: cleanTextCap(it.desc || "", 260),
      amount: clampMoneyInt(it.amount)
    };
    if (includeReason) {
      obj.reason = cleanTextCap(it.reason || "", 200);
      if (it.crm) obj.crm = true;
      if (it.manualExcluded) obj.manualExcluded = true;
      if (it.excludedBy) obj.excludedBy = cleanTextCap(it.excludedBy || "", 60);
      if (Number.isFinite(Number(it.excludedAt)) && Number(it.excludedAt) > 0) obj.excludedAt = Math.round(Number(it.excludedAt));
    }
    return obj;
  };
  const items = Array.isArray(raw.items) ? /** @type {HniBankTxn[]} */ (Array.from(raw.items.map((/** @type {unknown} */ x) => sanitizeTx(x, false)).filter(Boolean).slice(0, 600))) : [];
  const excludedItems = Array.isArray(raw.excludedItems) ? /** @type {HniBankTxn[]} */ (Array.from(raw.excludedItems.map((/** @type {unknown} */ x) => sanitizeTx(x, true)).filter(Boolean).slice(0, 200))) : [];
  const repId = cleanIdStr(raw.repId, 24);
  const pTx = raw.pruned ? serializeCkDvPTx(parseCkDvPTx(raw.pTx)) : "";
  return {
    total, count: Math.max(0, parseInt(raw.count, 10) || items.length), fileName: cleanTextCap(raw.fileName || "", 140),
    uploadedAt: Number.isFinite(Number(raw.uploadedAt)) ? Math.round(Number(raw.uploadedAt)) : 0,
    items, excludedItems, excludedTotal: clampMoneyInt(raw.excludedTotal), pruned: !!raw.pruned,
    ...(repId ? { repId } : {}), ...(pTx ? { pTx } : {})
  };
}

/**
 * @param {any} bCk
 * @param {any} side
 * @param {any[]} sideAdded
 * @param {any[]} sideRestored
 * @param {unknown[]} bItemList
 * @param {Map<string, number>} dropCounts
 * @param {unknown[]} removedItemsOpt
 * @returns {{ count: number, amount: number, txDrops: Map<string, { count: number, allowZero: boolean }> }}
 */
export function detectWipedCkDvPrePruneDedupe(bCk, side, sideAdded, sideRestored, bItemList, dropCounts, removedItemsOpt) {
  /** @type {Map<string, { count: number, allowZero: boolean }>} */ const txDrops = new Map();
  const bCntVal = bCk?.pruned ? Math.max(0, parseInt(bCk.count, 10) || 0) : bItemList.length;
  const expNoDedTotal = Math.max(0, clampMoneyInt(bCk?.total) - sideAdded.reduce((a, x) => a + clampMoneyInt(x?.amount), 0) + sideRestored.reduce((a, x) => a + clampMoneyInt(x?.amount), 0));
  const expNoDedCnt = Math.max(0, bCntVal - sideAdded.length + sideRestored.length);
  const diffCnt = expNoDedCnt - Math.max(0, parseInt(side?.count, 10) || 0);
  const diffAmt = expNoDedTotal - clampMoneyInt(side?.total);
  if (diffCnt <= 0 || diffAmt < 0) return { count: 0, amount: 0, txDrops };
  const remSideDrop = countCkDvByKey(sideAdded, ckDvSigEx);
  const sideAddTxCount = countCkDvByKey(sideAdded, ckDvTxKey);
  /** @type {Set<string>} */ const seenSideTx = new Set();
  /** @type {{ it: any, fromRestored: boolean }[]} */ const sideDeduped = [];
  /** @type {{ it: any, fromRestored: boolean }[]} */ const addTwinCand = [];
  /** @param {unknown[]} arr @param {boolean} fromRest */
  const scanPool = (arr, fromRest) => {
    arr.forEach(it => {
      if (!fromRest) {
        const s = ckDvSigEx(it), sd = remSideDrop.get(s) || 0;
        if (sd > 0) { remSideDrop.set(s, sd - 1); return; }
      }
      const txK = ckDvTxKey(it);
      if (!txK) return;
      if (!seenSideTx.has(txK)) {
        seenSideTx.add(txK);
        if ((sideAddTxCount.get(txK) || 0) > 0) addTwinCand.push({ it, fromRestored: fromRest });
        return;
      }
      if (sideDeduped.length < diffCnt) sideDeduped.push({ it, fromRestored: fromRest });
    });
  };
  scanPool(bItemList, false);
  scanPool(sideRestored, true);
  if (sideDeduped.length < diffCnt && addTwinCand.length > 0) {
    const need = diffCnt - sideDeduped.length;
    const baseAmt = sideDeduped.reduce((a, x) => a + clampMoneyInt(x.it?.amount), 0);
    if (addTwinCand.length === need && baseAmt + addTwinCand.reduce((a, x) => a + clampMoneyInt(x.it?.amount), 0) === diffAmt) {
      sideDeduped.push(...addTwinCand);
    } else if (need === 1) {
      const m1 = addTwinCand.find(x => baseAmt + clampMoneyInt(x.it?.amount) === diffAmt);
      if (m1) sideDeduped.push(m1);
    }
  }
  const sideAmt = sideDeduped.reduce((a, x) => a + clampMoneyInt(x.it?.amount), 0);
  if (sideDeduped.length !== diffCnt || sideAmt !== diffAmt) return { count: 0, amount: 0, txDrops };
  const remDrop = new Map(dropCounts);
  const removedArr = Array.isArray(removedItemsOpt) ? removedItemsOpt : [];
  const remRemovedSig = countCkDvByKey(removedArr, ckDvSigEx);
  const txRem = countCkDvByKey(bItemList, ckDvTxKey);
  dropCounts.forEach((cnt, s) => {
    const sample = bItemList.find((/** @type {unknown} */ x) => ckDvSigEx(x) === s);
    const txK = sample ? ckDvTxKey(sample) : "";
    if (txK) txRem.set(txK, Math.max(0, (txRem.get(txK) || 0) - cnt));
  });
  removedArr.forEach(it => { const txK = ckDvTxKey(it); if (txK) txRem.set(txK, (txRem.get(txK) || 0) + 1); });
  const sideAddTx = countCkDvByKey(sideAdded, ckDvTxKey);
  const sideDedTx = countCkDvByKey(sideDeduped.map(x => x.it), ckDvTxKey);
  const sideRestTx = countCkDvByKey(sideRestored, ckDvTxKey);
  const bItemTxBase = countCkDvByKey(bItemList, ckDvTxKey);
  let extraCnt = 0, extraAmt = 0;
  sideDeduped.forEach(({ it, fromRestored }) => {
    const s = ckDvSigEx(it);
    if (fromRestored) {
      const rr = remRemovedSig.get(s) || 0;
      if (rr <= 0) return;
      remRemovedSig.set(s, rr - 1);
    } else {
      const d = remDrop.get(s) || 0;
      if (d > 0) { remDrop.set(s, d - 1); return; }
    }
    const txK = ckDvTxKey(it), rem = txK ? (txRem.get(txK) || 0) : 0;
    const sideLeft = txK ? ((bItemTxBase.get(txK) || 0) - (sideAddTx.get(txK) || 0) - (sideDedTx.get(txK) || 0) + (sideRestTx.get(txK) || 0)) : 1;
    const allowZero = txK ? ((sideAddTx.get(txK) || 0) > 0 && sideLeft <= 0) : false;
    if (rem <= (allowZero ? 0 : 1)) return;
    txRem.set(txK, rem - 1);
    const txH = ckDvHash12(txK);
    const prev = txDrops.get(txH);
    txDrops.set(txH, { count: (prev ? prev.count : 0) + 1, allowZero: allowZero || !!(prev && prev.allowZero) });
    extraCnt++;
    extraAmt += clampMoneyInt(it?.amount);
  });
  return { count: extraCnt, amount: extraAmt, txDrops };
}
