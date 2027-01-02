// V24.4: chia tiền nộp gộp và công nợ gộp nhiều ngày: hủy bản chia cũ khi số thay đổi, đọc phần nợ đã chuyển.
import { cloudPendingDirtyKeys, currentMonth, currentYear, db } from "../state/core.js";
import { managerPreviewStaffMode } from "../state/session.js";
import { calcDay, ensureMonth, getDayMeta } from "./02-month-day-calc.js";
import { findNextMonthMerge } from "./prev-month-cash.js";
import { isRealStaffAccount } from "./session-role.js";
import { dropDaySplit, shiftAffectsSplit } from "../pure/day-split.js";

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

/** V28.4: nhãn "Gộp N…" cho từng ngày đã nằm trong giấy nộp khác, gồm cả cuối tháng gộp sang giấy nộp đầu tháng sau. @returns {Record<string, string>} */
export function getDebtCarriedLabels() {
  const out = Object.fromEntries(Object.entries(getDebtMergeCarriedMap()).map(([d, to]) => [d, `Gộp N${to}`]));
  const next = findNextMonthMerge(calcDay, currentYear, currentMonth);
  next?.days.forEach((d) => { out[d] = `Gộp N${next.day}/${next.month}`; });
  return out;
}

// V27.3: phiếu nộp của ngày nghỉ gộp tiền các ngày liền trước. Số của ngày trước đổi thì bản chia tờ đã lưu của các ngày
// nghỉ sau nó (chưa khóa) cũng phải bỏ để chia lại, nếu không giấy nộp in thiếu hoặc thừa tiền.
// V30.5: chuỗi nghỉ chạy qua cuối tháng (VD 31/12 rồi mùng 1) thì xét tiếp các ngày nghỉ đầu tháng sau.
/** @param {HniMonth} m @param {number} dayNum */
function clearLaterMergedSplits(m, dayNum) {
  const mk = Object.keys(db).find(k => db[k] === m) || "";
  if (!mk || !m.days || isRealStaffAccount()) return;
  const year = Number(mk.slice(0, 4)), month = Number(mk.slice(5));
  if (!clearOffDaySplits({ m, year, month }, dayNum + 1)) return;
  const next = month === 12 ? { year: year + 1, month: 1 } : { year, month: month + 1 };
  const nm = db[monthKeyOf(next.year, next.month)];
  if (nm?.days) clearOffDaySplits({ m: nm, ...next }, 1);
}

/** Bỏ bản chia tờ của các ngày nghỉ liền nhau từ ngày from. @param {HniMonthCtx} ctx @param {number} from @returns {boolean} nghỉ tới hết tháng */
function clearOffDaySplits(ctx, from) {
  for (let j = from; ; j++) {
    const meta = getDayMeta(j, ctx);
    if (!meta.valid) return true;
    if (!meta.isOff) return false;
    const d = ctx.m.days[j];
    if (!d || d.locked || d.debtMerge !== "on" || (d.splitBM == null && d.splitDV == null)) continue;
    dropDaySplit(d);
    if (!managerPreviewStaffMode) cloudPendingDirtyKeys.add(`${monthKeyOf(ctx.year, ctx.month)}/day/${j}`);
  }
}

/** @param {number} year @param {number} month */
const monthKeyOf = (year, month) => `${year}-${String(month).padStart(2, "0")}`;

/** V27.5: ngày nghỉ liền sau (VD Chủ nhật) đang cộng công nợ của ngày này; lọc theo đã khóa / chưa khóa sổ.
 * @param {number} dayNum @param {boolean} locked @returns {number[]} */
export function listLaterDebtDays(dayNum, locked) {
  const m = ensureMonth();
  /** @type {number[]} */
  const out = [];
  for (let j = dayNum + 1; j <= 31; j++) {
    const meta = getDayMeta(j);
    if (!meta.valid || !meta.isOff) break;
    if (m.days[j] && !!m.days[j].locked === locked) out.push(j);
  }
  return out;
}

/** Bỏ bản chia tờ không còn khớp sau khi số của 1 ngày đổi. Trả về true khi thông tin tháng (phiếu nộp gộp) đổi.
 * @param {HniMonth | number} mOrDay @param {number} [dayOpt] */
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
  clearLaterMergedSplits(m, dayNum);
  if (m.mergeSplitBM == null && m.mergeSplitDV == null) return false;
  const f = Number(m.mergeFrom) || 1;
  const t = Number(m.mergeTo) || 1;
  const lo = Math.min(f, t), hi = Math.max(f, t);
  if (dayNum < lo || dayNum > hi) return false;
  m.mergeSplitBM = null;
  m.mergeSplitDV = null;
  return true;
}

/** V30.5: đổi ca xong thì gọi: hôm đã nộp trước một phần, số tờ đã nộp lấy theo tiền Ca 1 nên bản chia giấy nộp cũ không còn đúng.
 * @param {HniMonth} m @param {number} dayNum @returns {string[]} các phần cần lưu */
export function saveKeysAfterShiftChange(m, dayNum) {
  const mk = monthKeyOf(currentYear, currentMonth), keys = [`${mk}/day/${dayNum}`], d = m.days[dayNum];
  if (!shiftAffectsSplit(d)) return keys;
  dropDaySplit(d);
  if (invalidateMergeSplitIfInRange(m, dayNum)) keys.push(`${mk}/meta`);
  return keys;
}

/** V27.3: số tiền của ngày đổi do nhận từ máy khác -> bỏ bản chia tờ cũ như khi Quản lý tự sửa. Chỉ máy Quản lý làm.
 * @param {string} mk @param {string | number} dk @param {HniDay} before @param {HniDay} after */
export function noteRemoteDayMoneyChange(mk, dk, before, after) {
  if (isRealStaffAccount() || managerPreviewStaffMode || !db[mk]) return;
  /** @param {HniDay} d */
  const sig = (d) => JSON.stringify([d.vals, d.staffDenoms, d.nopDay_ERP || 0, d.nopDay_DV || 0, d.nopDay_Den || 0, d.nopDay_ERP || d.nopDay_DV ? d.staffShifts : 0]);
  if (sig(before) === sig(after)) return;
  if (invalidateMergeSplitIfInRange(db[mk], Number(dk))) cloudPendingDirtyKeys.add(`${mk}/meta`);
}
