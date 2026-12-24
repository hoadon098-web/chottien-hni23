// V24.4: chia tiền nộp gộp và công nợ gộp nhiều ngày: hủy bản chia cũ khi số thay đổi, đọc phần nợ đã chuyển.
import { calcDay, ensureMonth } from "./02-month-day-calc.js";

// ngày đang TỰ ĐỘNG gộp công nợ vào phiếu nộp -> khi QL sửa chia tờ / khóa sổ thì chốt cứng "on" để phiếu không đổi kiểu.
/** @param {HniDay} dRec @param {HniDayCalc} c */
export function freezeAutoDebtMerge(dRec, c) {
  if (dRec && c && c.debtMerged && dRec.debtMerge !== "on" && dRec.debtMerge !== "off") dRec.debtMerge = "on";
}

// ngày nào đã được GỘP vào phiếu nộp của ngày sau (để không cộng 2 lần tiền nộp trong tổng tháng).
/** @param {(dayNum?: number, optCtx?: HniMonthCtx) => HniDayCalc} [calcFn] */
export function getDebtMergeCarriedMap(calcFn) {
  /** @type {Record<string, unknown>} */
  const out = {};
  const fn = typeof calcFn === "function" ? calcFn : calcDay;
  for (let i = 1; i <= 31; i++) {
    const c = fn(i);
    if (!c || !c.meta || !c.meta.valid || !c.debtMerged) continue;
    (c.debtChainAll || c.debtChainDays || []).forEach(pd => { if (pd !== i) out[pd] = i; });
  }
  return out;
}

/** @param {HniMonth | number} mOrDay @param {number} [dayOpt] */
export function invalidateMergeSplitIfInRange(mOrDay, dayOpt) {
  let dayNum = Number(dayOpt);
  /** @type {HniMonth | null} */
  let m = null;
  if (typeof mOrDay === "number" || dayOpt === undefined) {
    dayNum = Number(mOrDay);
    m = ensureMonth();
  } else {
    m = mOrDay;
  }
  if (!m || typeof m !== "object" || !Number.isFinite(dayNum)) return false;
  if (m.mergeSplitBM == null && m.mergeSplitDV == null) return false;
  const f = Number(m.mergeFrom) || 1;
  const t = Number(m.mergeTo) || 1;
  const lo = Math.min(f, t), hi = Math.max(f, t);
  if (dayNum < lo || dayNum > hi) return false;
  m.mergeSplitBM = null;
  m.mergeSplitDV = null;
  return true;
}
