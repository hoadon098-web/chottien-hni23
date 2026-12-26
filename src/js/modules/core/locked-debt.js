// V28.0: công nợ của ngày nghỉ (Chủ nhật, lễ, T7 không nộp) ĐÃ KHÓA SỔ được tính từ số ngày liền trước. Ngày trước còn mở
// mà sửa số thì công nợ ngày đã khóa đổi theo. Ở đây nhớ công nợ đang hiện trên màn hình để biết lần lưu nào làm nó đổi.
import { getMonthKey } from "./01-core-dialogs-state.js";
import { calcDay, ensureMonth, getDayMeta } from "./02-month-day-calc.js";

/** @typedef {{ day: number, erp: number, dv: number, pool: string }} HniLockedDebt */

/** @type {{ mk: string, days: Map<number, HniLockedDebt> }} */
let shown = { mk: "", days: new Map() };

/** @returns {typeof shown} */
function readLockedDebt() {
  const m = ensureMonth();
  /** @type {Map<number, HniLockedDebt>} */
  const days = new Map();
  for (let dn = 1; dn <= 31; dn++) {
    if (!m.days[dn] || !m.days[dn].locked) continue;
    const meta = getDayMeta(dn);
    if (!meta.valid || !meta.isOff) continue;
    const c = calcDay(dn);
    days.set(dn, { day: dn, erp: c.totalDebtERP, dv: c.totalDebtDV, pool: c.debtMerged ? c.splitPool.join(",") : "" });
  }
  return { mk: getMonthKey(), days };
}

/** Ghi nhớ công nợ hiện tại của các ngày đã khóa (gọi mỗi lần vẽ màn hình, và sau khi đã hỏi người dùng). */
export function rememberLockedDebt() { shown = readLockedDebt(); }

/** Các ngày đã khóa có công nợ hoặc số tờ phải nộp khác lần ghi nhớ trước; ghi nhớ luôn số mới.
 * @returns {{ before: HniLockedDebt, after: HniLockedDebt }[]} */
export function takeLockedDebtChanges() {
  const old = shown;
  shown = readLockedDebt();
  if (old.mk !== shown.mk) return [];
  return Array.from(shown.days.values()).flatMap(after => {
    const before = old.days.get(after.day);
    return before && (before.erp !== after.erp || before.dv !== after.dv || before.pool !== after.pool) ? [{ before, after }] : [];
  });
}
