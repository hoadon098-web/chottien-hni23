// V23.1: công nợ cuối tháng trước, dùng cho nút "Tự lấy tồn cuối tháng trước" và cảnh báo đầu tháng.
import { clampMoneyInt, hasOwn, isValidMonthKey } from "../pure/data-sanitize.js";
import { currentMonth, currentYear, db } from "../state/core.js";
import { calcDay } from "./02-month-day-calc.js";

// Tháng liền trước tháng đang mở.
export function getPrevMonthRef() {
  const month = currentMonth === 1 ? 12 : currentMonth - 1;
  const year = currentMonth === 1 ? currentYear - 1 : currentYear;
  return { year, month, mk: `${year}-${String(month).padStart(2, "0")}`, lastDay: new Date(year, month, 0).getDate() };
}
// Công nợ chưa nộp cuối tháng trước theo số đang có trên máy (null = máy chưa có số tháng đó).
export function getPrevMonthClosingDebt() {
  const { year, month, mk, lastDay } = getPrevMonthRef();
  if (!isValidMonthKey(mk) || !hasOwn(db, mk) || !db[mk] || !db[mk].days) return null;
  const c = calcDay(lastDay, { m: db[mk], year, month });
  return c ? { erp: clampMoneyInt(c.totalDebtERP || 0), dv: clampMoneyInt(c.totalDebtDV || 0) } : null;
}
