// V30.4: số tờ đã mang đi nộp trong ngày (hôm nộp 2 lần) do Quản lý nhập ở Mục IV. Chưa nhập thì app lấy theo tiền Ca 1 đã đếm.
import { saveDB } from "../core/01-save-db.js";
import { getMonthKey } from "../core/01-core-dialogs-state.js";
import { calcDay, ensureMonth } from "../core/02-month-day-calc.js";
import { addDayActivityLog } from "../core/activity-log.js";
import { blockIfStaffCloudAccount } from "../core/manager-guard.js";
import { invalidateMergeSplitIfInRange } from "../core/merge-split.js";
import { safeRenderApp } from "../core/safe-render.js";
import { emitSignal } from "../core/signals.js";
import { DENOMS } from "../pure/app-constants.js";
import { clampDenomQty, hasOwn } from "../pure/data-sanitize.js";
import { dropDaySplit } from "../pure/day-split.js";
import { parseStrictIntIndex } from "../pure/day-staff.js";
import { depositedNotesForEdit } from "../pure/deposit-split.js";
import { fmt } from "../pure/format-vn.js";
import { blockIfDayLockedUI, consumePendingFocusIfNoRender, parseDenomQtyInput, restoreDenomQtyInput } from "./06-value-updates.js";

/** Ngày Quản lý được sửa, hoặc null khi đã khóa / không có quyền. @param {number} day @returns {{ n: number, m: HniMonth, d: HniDay } | null} */
function editableDay(day) {
  const n = parseStrictIntIndex(day);
  if (!Number.isInteger(n) || n < 1 || n > 31 || blockIfDayLockedUI(n)) return null;
  if (blockIfStaffCloudAccount("Nhập số tờ đã nộp trong ngày")) { emitSignal("render"); return null; }
  const m = ensureMonth();
  return m?.days && hasOwn(m.days, String(n)) && m.days[n] ? { n, m, d: m.days[n] } : null;
}

/** Số tờ đã nộp đổi thì số tờ còn lại đổi: bỏ bản chia giấy nộp cũ rồi lưu. @param {{ n: number, m: HniMonth, d: HniDay }} t */
function saveNotes({ n, m, d }) {
  dropDaySplit(d);
  const mk = getMonthKey();
  saveDB(invalidateMergeSplitIfInRange(m, n) ? [`${mk}/day/${n}`, `${mk}/meta`] : `${mk}/day/${n}`);
  safeRenderApp();
}

/** @param {number} day @param {number} idx @param {string | number} val */
export function updDepositedNote(day, idx, val) {
  const k = parseStrictIntIndex(idx);
  if (!Number.isInteger(k) || k < 0 || k > 8) return;
  const t = editableDay(day);
  if (!t) return;
  const cur = depositedNotesForEdit(calcDay(t.n));
  const parsed = parseDenomQtyInput(val), v = clampDenomQty(parsed.qty);
  if (parsed.invalid || cur[k] === v) {
    if (parsed.invalid || parsed.warned) restoreDenomQtyInput(`nd-${t.n}-${k}`, cur[k]);
    else consumePendingFocusIfNoRender();
    return;
  }
  emitSignal("undoPoint", `Số tờ ${fmt(DENOMS[k])}đ đã nộp (Ngày ${t.n})`, `meta-${t.n}-nopDay_Den`);
  addDayActivityLog(t.n, `✏️ Số tờ ${fmt(DENOMS[k])}đ đã nộp trong ngày: ${cur[k]} → ${v}`);
  cur[k] = v;
  t.d.nopDay_Den = cur;
  saveNotes(t);
}

/** Bỏ số tờ nhập tay, app lấy lại theo tiền Ca 1. @param {number} day */
export function resetDepositedNotes(day) {
  const t = editableDay(day);
  if (!t || !t.d.nopDay_Den) return;
  emitSignal("undoPoint", `Lấy lại số tờ đã nộp theo Ca 1 (Ngày ${t.n})`, `meta-${t.n}-nopDay_Den`);
  addDayActivityLog(t.n, "↺ Lấy lại số tờ đã nộp trong ngày theo tiền Ca 1");
  delete t.d.nopDay_Den;
  saveNotes(t);
}
