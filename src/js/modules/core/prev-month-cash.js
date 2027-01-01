// V27.5: ngày nghỉ đầu tháng (VD Tết Dương lịch 01/01) còn giữ tiền chưa nộp của cuối tháng trước.
// Lấy tờ tiền của các ngày đó để giấy nộp đầu tháng gộp đủ, như ngày nghỉ giữa tháng.
import { clampMoneyInt, hasOwn } from "../pure/data-sanitize.js";
import { addDeposited } from "../pure/deposit-split.js";
import { db } from "../state/core.js";

/** Giữ 1 ngữ cảnh cho mỗi tháng để calcDay dùng lại được kết quả đã tính. @type {{ key: string, ctx: HniMonthCtx } | null} */
let lastCtx = null;

/** @param {number} year @param {number} month @returns {HniMonthCtx | null} */
function monthCtx(year, month) {
  const key = `${year}-${String(month).padStart(2, "0")}`;
  const m = db && hasOwn(db, key) ? db[key] : null;
  if (!m || !m.days) return null;
  if (!lastCtx || lastCtx.key !== key || lastCtx.ctx.m !== m) lastCtx = { key, ctx: { m, year, month } };
  return lastCtx.ctx;
}

/**
 * Tiền cuối tháng trước chưa nộp. null: máy chưa có số tháng trước.
 * @param {(dayNum: number, optCtx: HniMonthCtx) => HniDayCalc} calcFn @param {HniMonth} m tháng đang tính @param {number} year @param {number} month
 * @returns {HniPrevMonthCash | null}
 */
export function getPrevMonthCash(calcFn, m, year, month) {
  const py = month === 1 ? year - 1 : year, pm = month === 1 ? 12 : month - 1;
  const ctx = monthCtx(py, pm);
  if (!ctx) return null;
  const last = calcFn(new Date(py, pm, 0).getDate(), ctx);
  if (last.debtChainHitsPrevMonth) return null; // nghỉ cả tháng: không đủ số để gộp
  const denoms = Array(9).fill(0);
  const dep = { known: Array(9).fill(0), rest: 0 };
  let deposited = 0;
  last.debtChainAll.forEach(dn => {
    const c = calcFn(dn, ctx);
    for (let k = 0; k < 9; k++) denoms[k] += Number(c.totalDenoms[k]) || 0;
    deposited += (c.nopDayERP || 0) + (c.nopDayDV || 0);
    addDeposited(dep, c);
  });
  // Tồn đầu tháng chưa lấy, hoặc đã sửa tay khác đi, thì không tự gộp.
  const fits = clampMoneyInt(m.prevERP) === clampMoneyInt(last.totalDebtERP) && clampMoneyInt(m.prevDV) === clampMoneyInt(last.totalDebtDV);
  return { denoms, deposited, depositedKnown: dep.known, depositedRest: dep.rest, days: last.debtChainDays.slice(), month: pm, fits };
}

/** Tên các ngày trong giấy nộp gộp, VD "31/12, 1, 2". @param {HniDayCalc} c */
export function debtChainLabel(c) {
  const prev = c.debtMerged && c.debtPrevCash ? c.debtPrevCash.days.map(d => `${d}/${c.debtPrevCash?.month}`) : [];
  return [...prev, ...c.debtChainDays].join(", ");
}

/**
 * Tiền các ngày cuối tháng này đã được gộp vào giấy nộp nào của đầu tháng sau?
 * @param {(dayNum: number, optCtx?: HniMonthCtx) => HniDayCalc} calcFn @param {number} year @param {number} month
 * @returns {{ day: number, month: number, days: number[] } | null}
 */
export function findNextMonthMerge(calcFn, year, month) {
  const ny = month === 12 ? year + 1 : year, nm = month === 12 ? 1 : month + 1;
  const key = `${ny}-${String(nm).padStart(2, "0")}`;
  const m = db && hasOwn(db, key) ? db[key] : null;
  if (!m || !m.days) return null;
  const ctx = { m, year: ny, month: nm };
  let day = 0;
  for (let n = 1; n <= 10; n++) {
    const c = calcFn(n, ctx);
    if (!c.meta.isOff || !c.debtChainHitsPrevMonth) break;
    if (c.debtMerged && c.debtPrevCash) day = n;
  }
  if (!day) return null;
  const last = calcFn(new Date(year, month, 0).getDate());
  return { day, month: nm, days: last.debtChainAll };
}
