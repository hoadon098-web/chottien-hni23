// V22.1: tách từ 08-manager-shortcuts-approvals.js để các module không còn vòng phụ thuộc (bỏ cổng core/ports.js).
// Gồm: dấu "đã xem" của việc cần duyệt, chữ ký duyệt lệch, kiểm tra trước khi duyệt.
import { getMonthKey } from "../core/01-core-dialogs-state.js";
import { ensureMonth, isDayLocked } from "../core/02-month-day-calc.js";
import { lsGet, swallow } from "../core/diag.js";
import { uiAlert } from "../core/ui-dialogs.js";
import { vnClockOf } from "../pure/format-vn.js";
import { cloudServerTimeOffsetMs } from "../state/cloud-sync.js";
import { cloudUser } from "../state/session.js";
import { blockIfStaffCloudAccount } from "../core/manager-guard.js";

// ==================== RÚT GỌN BƯỚC CHO QUẢN LÝ ====================
// chuông "Cần duyệt" rung khi có việc MỚI chưa xem; bấm mở danh sách là thôi rung
/** @param {number} dayNum */
export function mgrTodoSeenKey(dayNum) { return `hni_todo_seen_${getMonthKey()}_${dayNum}`; }
/** @param {HniTodoItem[]} td */
export function mgrTodoSig(td) { return (td || []).map(x => String(x ? `${x.id || ""}:${x.title || ""}` : "").replace(/\|/g, "/").slice(0, 160)).sort().join("|"); }
/** @param {number} dayNum @param {HniTodoItem[]} td */
export function isMgrTodoUnseen(dayNum, td) {
  if (!td || !td.length) return false;
  let seen = [];
  try { seen = JSON.parse(lsGet(mgrTodoSeenKey(dayNum)) || "[]"); } catch (e) { swallow(e, "08-manager-shortcuts-approvals:166"); }
  const set = new Set(Array.isArray(seen) ? seen : []);
  return mgrTodoSig(td).split("|").some((/** @type {string} */ k) => k && !set.has(k));
}
export function closeMgrTodoModal() { const bd = document.getElementById("mgrTodoModal"); if (bd) bd.classList.remove("open"); }
// ===== các nút DUYỆT trong hộp "Cần duyệt" =====
/**
 * @param {{ s: number; name: string; cf: any; confirmed: boolean; changed: boolean; chot: number; nop: number; diff: number } | { cf: unknown; chot: number; nop: number }} x
 */
export function isStaffDiffApproved(x) {
  const cf = x && x.cf;
  // Đã duyệt & số chốt/nộp không đổi sau khi duyệt (chữ ký = "chốt|nộp" giống getStaffConfirmSig)
  return !!(cf && Number(cf.apTs) > 0 && cf.apSig && cf.apSig === `${x.chot}|${x.nop}`);
}
export function mgrNowStamp() {
  const now = new Date(Date.now() + (cloudUser ? (Number(cloudServerTimeOffsetMs) || 0) : 0));
  return { now, time: vnClockOf(now).hhmm, who: (cloudUser && cloudUser.email) ? cloudUser.email : "Quản lý" };
}
/** @param {number} dayNum */
export function mgrTodoGuard(dayNum) {
  if (blockIfStaffCloudAccount("Duyệt việc")) return null;
  const m = ensureMonth(); const d = m.days[dayNum];
  if (!d) return null;
  if (isDayLocked(dayNum)) { uiAlert("Ngày đã khóa sổ — mở khóa trước khi duyệt."); return null; }
  if (!Array.isArray(d.staffConfirms) || d.staffConfirms.length !== 9) d.staffConfirms = Array(9).fill(null);
  return { m, d };
}
