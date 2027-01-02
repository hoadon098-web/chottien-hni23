// V27.3: đổi cài đặt đầu tháng (nộp T7, ngày lễ, tồn đầu tháng) làm đổi công nợ của cả ngày ĐÃ KHÓA SỔ.
// Trước đây đổi âm thầm. Nay liệt kê ngày bị ảnh hưởng và hỏi lại trước khi ghi.
import { getMonthKey } from "../core/01-core-dialogs-state.js";
import { saveDB } from "../core/01-save-db.js";
import { calcDay, ensureMonth } from "../core/02-month-day-calc.js";
import { rememberLockedDebt } from "../core/locked-debt.js";
import { invalidateMergeSplitIfInRange } from "../core/merge-split.js";
import { emitSignal } from "../core/signals.js";
import { uiConfirm } from "../core/ui-dialogs.js";
import { currentMonth, currentYear } from "../state/core.js";
import { dropDaySplit } from "../pure/day-split.js";

/** Các ngày có công nợ hoặc số phải nộp thay đổi khi áp phần cài đặt mới. @param {HniMonth} m @param {Partial<HniMonth>} patch @returns {number[]} */
export function listDaysChangedByMonthCfg(m, patch) {
  const before = { m, year: currentYear, month: currentMonth };
  const after = { m: /** @type {HniMonth} */ ({ ...m, ...patch }), year: currentYear, month: currentMonth };
  /** @param {number} dn @param {HniMonthCtx} ctx */
  const sig = (dn, ctx) => { const c = calcDay(dn, ctx); return [c.totalDebtERP, c.totalDebtDV, c.debtMerged, c.splitTargetBM, c.splitTargetDV, c.debtChainAll, c.debtMerged ? c.splitPool : ""].join("|"); };
  return Array.from({ length: 31 }, (_, i) => i + 1).filter(dn => m.days[dn] && calcDay(dn, before).meta.valid && sig(dn, before) !== sig(dn, after));
}

/** @param {Partial<HniMonth>} patch @param {string} undoLabel @param {() => void} [done] */
export function applyMonthCfgPatch(patch, undoLabel, done) {
  const mk = getMonthKey();
  const m0 = ensureMonth();
  const write = () => {
    const m = ensureMonth();
    const changed = listDaysChangedByMonthCfg(m, patch);
    emitSignal("undoPoint", undoLabel, null, "meta");
    Object.assign(m, patch);
    const keys = [`${mk}/meta`];
    changed.forEach(dn => {
      const d = m.days[dn];
      if (d.locked || d.debtMerge !== "on" || (d.splitBM == null && d.splitDV == null)) return;
      dropDaySplit(d); // số phải nộp đã đổi -> chia tờ lại
      keys.push(`${mk}/day/${dn}`);
    });
    changed.forEach(dn => invalidateMergeSplitIfInRange(m, dn));
    rememberLockedDebt(); // đã hỏi ở trên, lúc lưu không hỏi lại
    saveDB(keys);
    emitSignal("renderTabs"); emitSignal("render");
    if (done) done();
  };
  const lockedDays = listDaysChangedByMonthCfg(m0, patch).filter(dn => m0.days[dn].locked);
  if (!lockedDays.length) { write(); return; }
  uiConfirm(`⚠️ Thay đổi này làm đổi công nợ hoặc số phải nộp của ngày ĐÃ KHÓA SỔ: ${lockedDays.join(", ")}/${currentMonth}.\n\nVẫn thay đổi?`).then(ok => {
    if (ok && getMonthKey() === mk) write();
    else emitSignal("render"); // trả ô nhập về giá trị cũ
  });
}
