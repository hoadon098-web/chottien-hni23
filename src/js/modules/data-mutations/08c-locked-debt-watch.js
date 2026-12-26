// V28.0: sửa số ngày còn mở (VD Thứ 7) làm đổi công nợ của ngày đã khóa sổ (VD Chủ nhật) thì báo số cũ, số mới và hỏi
// mở khóa ngày đó để chia lại giấy nộp. Nghe lúc lưu nên gồm mọi đường sửa: gõ tay, nạp báo cáo, duyệt khoản, xóa, hoàn tác.
import { getMonthKey } from "../core/01-core-dialogs-state.js";
import { ensureMonth } from "../core/02-month-day-calc.js";
import { auditLog } from "../core/audit-log.js";
import { rememberLockedDebt, takeLockedDebtChanges } from "../core/locked-debt.js";
import { isStaffCloudAccount } from "../core/session-role.js";
import { onSignal } from "../core/signals.js";
import { uiConfirm } from "../core/ui-dialogs.js";
import { showQuickToast } from "../core/ui-toast.js";
import { fmt } from "../pure/format-vn.js";
import { currentMonth } from "../state/core.js";
import { toggleDayLock } from "./04-data-mutations-p2.js";

let asking = false;
/** Ngày đã chọn "Để sau": lần sửa sau chỉ hiện dòng nhắc, không hỏi lại từng ô. @type {Set<string>} */
const postponed = new Set();

/** @param {string | string[]} hint */
function askWhenLockedDebtChanged(hint) {
  const mk = getMonthKey();
  const days0 = ensureMonth().days;
  postponed.forEach(k => { if (k.startsWith(`${mk}/`) && !days0[Number(k.slice(8))]?.locked) postponed.delete(k); }); // đã mở khóa: lần khóa sau hỏi lại
  const dayEdited = (Array.isArray(hint) ? hint : [hint]).some(k => String(k || "").startsWith(`${mk}/day/`));
  if (!dayEdited || isStaffCloudAccount()) { rememberLockedDebt(); return; }
  const changes = takeLockedDebtChanges();
  if (!changes.length) return;
  const days = changes.map(x => x.after.day);
  const label = `Ngày ${days.join(", ")}`;
  const lines = changes.map(({ before: b, after: a }) => (b.erp === a.erp && b.dv === a.dv)
    ? `Ngày ${a.day}: số tờ tiền phải nộp đã đổi`
    : `Ngày ${a.day}: ERP ${fmt(b.erp)}đ → ${fmt(a.erp)}đ • DV ${fmt(b.dv)}đ → ${fmt(a.dv)}đ`);
  auditLog("Công nợ ngày đã khóa sổ đổi theo ngày trước", lines.join("; "));
  if (asking || days.every(dn => postponed.has(`${mk}/${dn}`))) {
    showQuickToast(`⚠️ Công nợ ${label} đã khóa sổ vừa đổi theo. Nhớ mở khóa để chia lại giấy nộp.`);
    return;
  }
  asking = true;
  uiConfirm(`⚠️ Số vừa sửa làm đổi công nợ của ngày ĐÃ KHÓA SỔ (tháng ${currentMonth}):\n${lines.join("\n")}\n\nMở khóa ${label} để chia lại giấy nộp? Sửa xong hãy khóa sổ và in lại giấy nộp.\n\nNếu vừa sửa nhầm: chọn Để sau rồi bấm Hoàn tác.`,
    { okLabel: `Mở khóa ${label}`, cancelLabel: "Để sau" }).then(ok => {
    asking = false;
    if (!ok) { days.forEach(dn => postponed.add(`${mk}/${dn}`)); return; }
    if (getMonthKey() !== mk) return;
    const first = days.find(dn => ensureMonth().days[dn]?.locked);
    if (first) toggleDayLock(first, { resplit: true }); // mở luôn các ngày nghỉ đã khóa liền sau
  });
}
/** Gọi 1 lần lúc mở app. */
export function installLockedDebtWatch() { onSignal("beforeSaveDb", askWhenLockedDebtChanged); }
