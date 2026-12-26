// V24.4: gộp 3 chiều danh sách khoản CCQ của BCCS (tách từ sync-merge.js).
// Module thuần: chỉ đọc/ghi qua mctx (xem mergeDayThreeWay).
import { clampMoneyInt } from "./data-sanitize.js";

/** @typedef {import("./sync-merge.js").MergeDayContext} MergeDayContext */

// Bước 7 (CCQ): gộp danh sách khoản CCQ BCCS theo mã, kèm điều chỉnh dv098 khi khoản được gán/bỏ gán NV.
// Hàm thuần: chỉ đọc/ghi qua mctx (xem mergeDayThreeWay).
/** @param {MergeDayContext} mctx @returns {void} */
export function mergeDayBccsCcqItems(mctx) {
  const localCcqChanged = JSON.stringify(mctx.local.bccsCcqItems) !== JSON.stringify(mctx.base.bccsCcqItems);
  const remoteCcqChanged = JSON.stringify(mctx.remote.bccsCcqItems) !== JSON.stringify(mctx.base.bccsCcqItems);
  if (localCcqChanged || remoteCcqChanged) {
    const baseById = new Map((mctx.base.bccsCcqItems || []).filter((x) => x && x.id).map((/** @type {any} */ x) => [x.id, x]));
    const localById = new Map((mctx.local.bccsCcqItems || []).filter((x) => x && x.id).map((/** @type {any} */ x) => [x.id, x]));
    const remoteById = new Map((mctx.remote.bccsCcqItems || []).filter((x) => x && x.id).map((x) => [x.id, x]));
    if (mctx.hasStrictStaffSlot) {
      if (localCcqChanged) {
        const outCcq = (mctx.remote.bccsCcqItems || []).map((/** @type {any} */ rIt) => {
          const lIt = rIt && rIt.id ? localById.get(rIt.id) : null;
          const bIt = rIt && rIt.id ? baseById.get(rIt.id) : null;
          if (lIt && JSON.stringify(lIt) !== JSON.stringify(bIt)) {
            if (JSON.stringify(lIt) === JSON.stringify(rIt)
                || (lIt.status === "applied" && rIt.status === "applied" && rIt.assignedStaffIdx === lIt.assignedStaffIdx)) {
              return rIt;
            }
            const rApplied = rIt.status === "applied" && rIt.assignedStaffIdx >= 0;
            const selfUnapplyOk = rApplied && lIt.status !== "applied"
              && mctx.isMySlot(rIt.assignedStaffIdx)
              && !!(bIt && bIt.status === "applied" && bIt.assignedStaffIdx === rIt.assignedStaffIdx);
            const ownedByOther = rApplied && rIt.assignedStaffIdx !== lIt.assignedStaffIdx && !selfUnapplyOk;
            const decidedSkipped = (rIt.status === "skipped");
            const bSlotBad = !!(bIt && bIt.status === "applied" && bIt.assignedStaffIdx >= 0 && !mctx.isMySlot(bIt.assignedStaffIdx));
            if (!ownedByOther && !decidedSkipped && !bSlotBad && (lIt.status !== "applied" || mctx.isMySlot(lIt.assignedStaffIdx))) {
              mctx.anyLocalDiffApplied = true;
              return JSON.parse(JSON.stringify(lIt));
            }
            if (lIt.status === "applied" && mctx.isMySlot(lIt.assignedStaffIdx) && (!bIt || bIt.status !== "applied" || bIt.assignedStaffIdx !== lIt.assignedStaffIdx)
                && mctx.local.vals.dv098[lIt.assignedStaffIdx] !== mctx.base.vals.dv098[lIt.assignedStaffIdx]) {
              mctx.merged.vals.dv098[lIt.assignedStaffIdx] = clampMoneyInt((Number(mctx.merged.vals.dv098[lIt.assignedStaffIdx]) || 0) - clampMoneyInt(lIt.amount));
              mctx.merged.splitBM = null; mctx.merged.splitDV = null;
            }
          }
          return rIt;
        });
        (mctx.local.bccsCcqItems || []).forEach((lIt) => {
          if (lIt && lIt.id && !remoteById.has(lIt.id) && !baseById.has(lIt.id)) {
            if (lIt.status !== "applied" || mctx.isMySlot(lIt.assignedStaffIdx)) {
              outCcq.push(JSON.parse(JSON.stringify(lIt)));
              mctx.anyLocalDiffApplied = true;
            }
          }
        });
        mctx.merged.bccsCcqItems = outCcq;
      }
      const mById = new Map((mctx.merged.bccsCcqItems || []).filter((x) => x && x.id).map((x) => [x.id, x]));
      (mctx.base.bccsCcqItems || []).forEach((/** @type {any} */ bIt) => {
        if (!bIt || !bIt.id) return;
        const lIt = localById.get(bIt.id);
        const mIt = mById.get(bIt.id);
        if (bIt.status === "applied" && mctx.isMySlot(bIt.assignedStaffIdx)
            && lIt && lIt.status === "applied" && lIt.assignedStaffIdx === bIt.assignedStaffIdx
            && (!mIt || mIt.status !== "applied" || mIt.assignedStaffIdx !== bIt.assignedStaffIdx)
            && mctx.local.vals.dv098[bIt.assignedStaffIdx] !== mctx.base.vals.dv098[bIt.assignedStaffIdx]) {
          mctx.merged.vals.dv098[bIt.assignedStaffIdx] = clampMoneyInt((Number(mctx.merged.vals.dv098[bIt.assignedStaffIdx]) || 0) - clampMoneyInt(bIt.amount));
          mctx.merged.splitBM = null; mctx.merged.splitDV = null;
        }
      });
    } else {
      if (localCcqChanged) {
        // V27.3: luôn gộp theo từng khoản. Trước đây hai máy có danh sách khác nhau thì lấy cả danh sách của máy này,
        // làm mất khoản máy kia vừa nạp hoặc vừa chia (và trừ luôn tiền của NV đã nhận khoản đó).
        /** @param {HniCcqItem} x @returns {HniCcqItem} */
        const clone = (x) => JSON.parse(JSON.stringify(x));
        const kept = (mctx.remote.bccsCcqItems || []).filter((rIt) => !(rIt && rIt.id && baseById.has(rIt.id) && !localById.has(rIt.id)))
          .map((rIt) => {
            const lIt = rIt && rIt.id ? localById.get(rIt.id) : null;
            return (lIt && JSON.stringify(lIt) !== JSON.stringify(baseById.get(rIt.id))) ? clone(lIt) : rIt;
          });
        const added = (mctx.local.bccsCcqItems || []).filter((lIt) => lIt && lIt.id && !remoteById.has(lIt.id)
          && (!baseById.has(lIt.id) || JSON.stringify(lIt) !== JSON.stringify(baseById.get(lIt.id)))).map(clone);
        mctx.merged.bccsCcqItems = [...kept, ...added];
        mctx.anyLocalDiffApplied = true;
      }
      const mById = new Map((mctx.merged.bccsCcqItems || []).filter((x) => x && x.id).map((x) => [x.id, x]));
      (mctx.remote.bccsCcqItems || []).forEach((/** @type {any} */ rIt) => {
        if (!rIt || !rIt.id || rIt.status !== "applied" || !(rIt.assignedStaffIdx >= 0 && rIt.assignedStaffIdx <= 8)) return;
        const ro = rIt.assignedStaffIdx;
        const bIt = baseById.get(rIt.id);
        const mIt = mById.get(rIt.id);
        if ((!bIt || bIt.status !== "applied" || bIt.assignedStaffIdx !== ro) && (!mIt || mIt.status !== "applied" || mIt.assignedStaffIdx !== ro)
            && mctx.local.vals.dv098[ro] === mctx.base.vals.dv098[ro]) {
          mctx.merged.vals.dv098[ro] = clampMoneyInt((Number(mctx.merged.vals.dv098[ro]) || 0) - clampMoneyInt(rIt.amount));
          mctx.merged.splitBM = null; mctx.merged.splitDV = null;
        }
      });
      (mctx.base.bccsCcqItems || []).forEach((/** @type {any} */ bIt) => {
        if (!bIt || !bIt.id || bIt.status !== "applied" || !(bIt.assignedStaffIdx >= 0 && bIt.assignedStaffIdx <= 8)) return;
        const bo = bIt.assignedStaffIdx;
        const lIt = localById.get(bIt.id);
        const mIt = mById.get(bIt.id);
        if (lIt && lIt.status === "applied" && lIt.assignedStaffIdx === bo
            && (!mIt || mIt.status !== "applied" || mIt.assignedStaffIdx !== bo)
            && mctx.local.vals.dv098[bo] !== mctx.base.vals.dv098[bo]) {
          mctx.merged.vals.dv098[bo] = clampMoneyInt((Number(mctx.merged.vals.dv098[bo]) || 0) - clampMoneyInt(bIt.amount));
          mctx.merged.splitBM = null; mctx.merged.splitDV = null;
        }
      });
    }
  }
}
