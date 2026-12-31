// @chunk reports
// V29.3: ghép khoản CCQ trong file mới với khoản đã có trên bảng (tách từ 06-import-commit.js).
import { stripAccentsVN } from "../pure/report-text.js";

/** @param {HniCcqItem} x */
export function ccqItemSig(x) {
  return `${stripAccentsVN(x && x.label ? x.label : "")}|${Math.round(Number(x && x.amount) || 0)}|${x && x.hintStaffIdx !== undefined ? x.hintStaffIdx : -1}`;
}

/** @param {HniCcqItem[]} prevList @param {HniCcqItem[]} incomingList */
export function matchCcqPairsDetailed(prevList, incomingList) {
  const prev = Array.isArray(prevList) ? prevList : [];
  const inc = Array.isArray(incomingList) ? incomingList : [];
  const usedPrev = new Set();
  const matchedPrevForInc = new Array(inc.length).fill(null);
  const prevIdxById = new Map();
  prev.forEach((x, idx) => {
    if (x && x.id && !prevIdxById.has(x.id)) prevIdxById.set(x.id, idx);
  });
  inc.forEach((c, idx) => {
    if (!c || !c.id) return;
    const pi = prevIdxById.get(c.id);
    if (pi !== undefined && !usedPrev.has(pi)) {
      usedPrev.add(pi);
      matchedPrevForInc[idx] = prev[pi];
    }
  });
  const prevQueueBySig = new Map();
  prev.forEach((x, idx) => {
    if (!x || usedPrev.has(idx)) return;
    const sig = ccqItemSig(x);
    if (!prevQueueBySig.has(sig)) prevQueueBySig.set(sig, []);
    prevQueueBySig.get(sig).push(idx);
  });
  inc.forEach((c, idx) => {
    if (!c || matchedPrevForInc[idx]) return;
    const sig = ccqItemSig(c);
    const q = prevQueueBySig.get(sig);
    if (q && q.length) {
      const pi = q.shift();
      usedPrev.add(pi);
      matchedPrevForInc[idx] = prev[pi];
    }
  });
  return { matched: matchedPrevForInc, usedPrev };
}

/** @param {HniCcqItem[]} prevList @param {HniCcqItem[]} incomingList */
export function matchCcqPairs(prevList, incomingList) {
  return matchCcqPairsDetailed(prevList, incomingList).matched;
}
