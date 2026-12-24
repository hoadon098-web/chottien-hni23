// V25.1: việc còn sót mà bảng "Nhận tiền & khóa sổ" phải nhắc (ngoài xác nhận chốt và lệch tiền mặt đã có sẵn trong bảng đó).
import { getLateSaleStaff } from "../core/late-report.js";
import { calcDay, ensureMonth } from "../core/02-month-day-calc.js";
import { getDayStaffName } from "../pure/day-staff.js";
import { buildPreLockChecklist } from "../data-mutations/04-data-mutations.js";

/**
 * @param {number} dayNum
 * @returns {{ id: string, title: string, detail: string }[]}
 */
export function getReceiptOpenIssues(dayNum) {
  const m = ensureMonth();
  const d = m.days[dayNum];
  if (!d) return [];
  /** @type {{ id: string, title: string, detail: string }[]} */
  const out = getLateSaleStaff(d, s => getDayStaffName(m, dayNum, s))
    .map(x => ({ id: "late_sale", title: `${x.name} có số mới sau khi đã chốt`, detail: x.text }));
  // Tiền thiếu/thừa của NV luôn kéo theo lệch phiếu MB: chỉ nhắc mục 8 khi còn tờ chưa chia hoặc chia quá số tờ.
  const splitLeft = (calcDay(dayNum).remDenoms || []).some((/** @type {number} */ x) => x !== 0);
  buildPreLockChecklist(dayNum).items.forEach(it => {
    if (it.status === "ok" || it.id === "staff_confirm" || it.id === "staff_diff" || (it.id === "mb_split" && !splitLeft)) return;
    out.push({ id: String(it.id), title: String(it.title || "").replace(/^\d+\.\s*/, ""), detail: it.detail });
  });
  return out;
}
