// V24.4: gộp 3 chiều danh sách khoản CCQ của BCCS (tách từ sync-merge.js).
// Module thuần: chỉ đọc/ghi qua mctx (xem mergeDayThreeWay).
import { ALL_STAFF_SLOTS, ccqFreeDv098, setCcqItems, writeDv098FromRaw } from "./ccq-items.js";
import { clampMoneyInt } from "./data-sanitize.js";
import { dropDaySplit } from "./day-split.js";

/** @typedef {import("./sync-merge.js").MergeDayContext} MergeDayContext */
/** @typedef {{ bccsCcqItems: (HniCcqItem & { assignedStaffIdx: number })[] }} CcqHolder phần chung đã làm sạch: người nhận luôn là số, -1 = chưa ai */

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
        setCcqItems(mctx.merged, outCcq);
      }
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
        setCcqItems(mctx.merged, [...kept, ...added]);
        mctx.anyLocalDiffApplied = true;
      }
    }
  }
  // Số gốc (không gồm CCQ) gộp như mọi ô tiền khác, rồi cộng khoản CCQ theo danh sách đã gộp.
  ALL_STAFF_SLOTS.forEach((s) => {
    if (!mctx.canWriteSlot(s)) return;
    const lRaw = ccqFreeDv098(mctx.local, s), bRaw = ccqFreeDv098(mctx.base, s);
    if (writeDv098FromRaw(mctx.merged, s, lRaw !== bRaw ? lRaw : ccqFreeDv098(mctx.remote, s))) dropDaySplit(mctx.merged);
  });
}

/** Phần chung của ngày (dayShared): gộp danh sách khoản. NV không giành được khoản người khác đã nhận hoặc Quản lý đã bỏ qua, khoản bị từ chối ghi vào rejectedCcqClaims.
 * @param {{ base: CcqHolder, local: CcqHolder, remote: CcqHolder, merged: CcqHolder, isStaffMode: boolean, allowedSet: Set<number> | null,
 *   remotePartialCcq: boolean, rejectedCcqClaims: { id: string, amount: number, slot: number, winnerSlot: number }[] }} p @returns {boolean} máy này có thay đổi cần gửi */
export function mergeSharedCcqItems({ base, local, remote, merged, isStaffMode, allowedSet, remotePartialCcq, rejectedCcqClaims }) {
  if (JSON.stringify(local.bccsCcqItems) === JSON.stringify(base.bccsCcqItems)) return false;
  let anyChanged = false;
  const baseById = new Map((base.bccsCcqItems || []).filter((x) => x && x.id).map((x) => [x.id, x]));
  const remoteById = new Map((remote.bccsCcqItems || []).filter((x) => x && x.id).map((x) => [x.id, x]));
  const outCcq = (remote.bccsCcqItems || []).map((rIt) => {
    const lIt = (local.bccsCcqItems || []).find((x) => x && x.id === rIt.id);
    const bIt = baseById.get(rIt.id);
    if (lIt && JSON.stringify(lIt) !== JSON.stringify(bIt)) {
      if (isStaffMode) {
        if (JSON.stringify(lIt) === JSON.stringify(rIt)
            || (lIt.status === "applied" && rIt.status === "applied" && rIt.assignedStaffIdx === lIt.assignedStaffIdx)) {
          return rIt;
        }
        const rApplied = rIt.status === "applied" && rIt.assignedStaffIdx >= 0;
        const selfUnapplyOk = rApplied && lIt.status !== "applied"
          && (!allowedSet || allowedSet.has(rIt.assignedStaffIdx))
          && !!(bIt && bIt.status === "applied" && bIt.assignedStaffIdx === rIt.assignedStaffIdx);
        const ownedByOther = rApplied && rIt.assignedStaffIdx !== lIt.assignedStaffIdx && !selfUnapplyOk;
        const decidedSkipped = rIt.status === "skipped";
        const slotBad = !!(allowedSet && ((lIt.status === "applied" && !allowedSet.has(lIt.assignedStaffIdx)) || (bIt && bIt.status === "applied" && bIt.assignedStaffIdx >= 0 && !allowedSet.has(bIt.assignedStaffIdx))));
        if (ownedByOther || decidedSkipped || slotBad) {
          if (lIt.status === "applied" && lIt.assignedStaffIdx >= 0 && (!allowedSet || allowedSet.has(lIt.assignedStaffIdx)) && (!bIt || bIt.status !== "applied" || bIt.assignedStaffIdx !== lIt.assignedStaffIdx)) {
            rejectedCcqClaims.push({ id: rIt.id, amount: clampMoneyInt(lIt.amount), slot: lIt.assignedStaffIdx, winnerSlot: rIt.assignedStaffIdx });
          }
          return rIt;
        }
      }
      anyChanged = true;
      return JSON.parse(JSON.stringify(lIt));
    }
    return rIt;
  });
  (local.bccsCcqItems || []).forEach((lIt) => {
    const isNew = lIt && lIt.id && !remoteById.has(lIt.id)
      && (remotePartialCcq ? JSON.stringify(lIt) !== JSON.stringify(baseById.get(lIt.id)) : !baseById.has(lIt.id));
    if (isNew) {
      if (isStaffMode && allowedSet && lIt.status === "applied" && !allowedSet.has(lIt.assignedStaffIdx)) {
        return;
      }
      outCcq.push(JSON.parse(JSON.stringify(lIt)));
      anyChanged = true;
    }
  });
  setCcqItems(merged, outCcq);
  return anyChanged;
}
