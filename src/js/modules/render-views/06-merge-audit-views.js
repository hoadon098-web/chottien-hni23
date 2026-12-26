// Gộp nợ nhiều ngày, màn hình Gộp và Kiểm tra.
import { calcDay } from "../core/02-month-day-calc.js";
import { debtChainLabel, findNextMonthMerge } from "../core/prev-month-cash.js";
import { escXml } from "../core/ui-toast.js";
import { fmt } from "../pure/format-vn.js";
import { currentMonth, currentYear } from "../state/core.js";

// ngày tiền phiếu nộp (gộp công nợ -> "06/12-07/12/2026")
/** @param {HniDayCalc} c */
export function getDebtMergeSlipDateStr(c) {
  const prev = c?.debtMerged ? c.debtPrevCash : null;
  if (!c || !c.debtMerged || !Array.isArray(c.debtChainDays) || (c.debtChainDays.length < 2 && !prev)) return c ? c.meta.dateStr : "";
  const mm = String(currentMonth).padStart(2, "0");
  const a = prev ? prev.days[0] : c.debtChainDays[0], b = c.debtChainDays[c.debtChainDays.length - 1];
  return `${String(a).padStart(2, "0")}/${prev ? String(prev.month).padStart(2, "0") : mm}-${String(b).padStart(2, "0")}/${mm}/${currentYear}`;
}
/** @param {number} dayNum @param {HniDayCalc} c @param {HniDay} d @param {string} disAttr @param {boolean} isStaffRole */
export function renderDebtMergeBar(dayNum, c, d, disAttr, isStaffRole) {
  if (!c || !c.meta.valid || !c.hasCarriedDebt || !Array.isArray(c.debtChainAll) || (c.debtChainAll.length < 2 && !c.debtPrevCash)) return "";
  const daysTxt = debtChainLabel(c);
  const btnOk = !isStaffRole && !d.locked;
  const laterDay = findDebtMergeTargetDay(dayNum);
  if (laterDay) {
    return `<div class="debt-merge-bar is-carried u-mt-8px_p-8px-10px_b-1px-70c9">ℹ️ Công nợ ngày này chưa nộp, được <strong>gộp vào giấy nộp Ngày ${laterDay}</strong> (<a href="#" data-act-click="@prevent switchTab('day-${laterDay}')">mở Ngày ${laterDay}</a>).</div>`;
  }
  const prevMonthNote = c.debtChainHitsPrevMonth && !c.debtPrevCash?.fits
    ? `<div class="u-mt-4px_fs-12px_c-92400e">⚠️ Công nợ có phần <strong>tồn tháng trước</strong>: ${c.debtPrevCash ? "số đang ghi khác công nợ cuối tháng trước, mở Ngày 1 bấm [Lấy lại tồn tháng trước] để app tự gộp đủ tiền." : "máy chưa có số tờ tiền của tháng trước, kiểm tra lại số tờ khi chia."}</div>` : "";
  if (c.debtMerged) {
    return `<div class="debt-merge-bar is-on u-mt-8px_p-8px-10px_b-1px-3d7f">
      <span>🔗 Mục V đang <strong>GỘP công nợ</strong>: chia tờ tiền của ngày <strong>${escXml(daysTxt)}</strong> theo tổng công nợ ERP <strong>${fmt(c.splitTargetBM)} đ</strong> • DV 098 <strong>${fmt(c.splitTargetDV)} đ</strong>${c.debtMergeMode === "" ? " (tự động)" : ""}.</span>
      ${btnOk ? `<button type="button" class="btn-white btn-sm admin-only-ui u-ml-auto_b-1px-solid-border" ${disAttr} data-act-click="setDebtMergeMode(${dayNum},'off')" title="Phiếu nộp chỉ chia tiền mặt của riêng ngày này">✂️ Chỉ nộp tiền trong ngày</button>` : ""}
      ${prevMonthNote}
    </div>`;
  }
  return `<div class="debt-merge-bar is-off u-mt-8px_p-8px-10px_b-1px-97e7">
    <span>💡 Có công nợ N-1/N-2 chưa nộp (ngày ${escXml(daysTxt)}). Mục V đang chỉ chia tiền <strong>trong ngày</strong>.</span>
    ${btnOk ? `<button type="button" class="btn-blue btn-sm admin-only-ui u-ml-auto" ${disAttr} data-act-click="setDebtMergeMode(${dayNum},'on')" title="Cộng tờ tiền các ngày chưa nộp và chia theo tổng công nợ">🔗 Gộp công nợ vào giấy nộp</button>` : ""}
    ${prevMonthNote}
  </div>`;
}
/** @param {number} dayNum */
export function findDebtMergeTargetDay(dayNum) {
  let found = 0;
  const maxDay = new Date(currentYear, currentMonth, 0).getDate();
  for (let nx = dayNum + 1; nx <= Math.min(maxDay, dayNum + 10); nx++) {
    const cn = calcDay(nx);
    if (!cn.meta.valid) break;
    if (!Array.isArray(cn.debtChainAll) || !cn.debtChainAll.includes(dayNum)) break;
    if (cn.debtMerged) found = nx; // lấy ngày CUỐI chuỗi đang gộp (VD T6 -> T7 không nộp -> CN: phiếu là CN)
    if (!cn.meta.isOff) break;
  }
  return found;
}
/** @param {number} dayNum @param {HniDayCalc} c */
export function renderDebtMergeSlipNote(dayNum, c) {
  // Ngày này đã được gộp vào phiếu của ngày sau? (VD Thứ 7 không nộp -> gộp vào phiếu Chủ nhật)
  const nx = findDebtMergeTargetDay(dayNum);
  if (nx) {
    return `<div class="no-print debt-merge-carried u-mb-8px_p-6px-10px_b-eff6-1b10">ℹ️ Tiền ngày này chưa nộp, đã được <strong>gộp vào giấy nộp Ngày ${nx}</strong> (<a href="#" data-act-click="@prevent switchTab('day-${nx}')">mở Ngày ${nx}</a>). Không cần in phiếu riêng ngày này.</div>`;
  }
  const nm = findNextMonthMerge(calcDay, currentYear, currentMonth);
  if (nm && nm.days.includes(dayNum)) {
    return `<div class="no-print debt-merge-carried u-mb-8px_p-6px-10px_b-eff6-1b10">ℹ️ Tiền ngày này chưa nộp, đã được <strong>gộp vào giấy nộp Ngày ${nm.day}/${nm.month}</strong>. Không cần in phiếu riêng ngày này.</div>`;
  }
  if (c && c.debtMerged) {
    return `<div class="no-print debt-merge-on u-mb-8px_p-6px-10px_b-f0fd-6a12">🔗 Giấy nộp gộp công nợ ngày <strong>${escXml(debtChainLabel(c))}</strong>: tổng tờ tiền các ngày này, chia theo ERP ${fmt(c.splitTargetBM)} đ • DV 098 ${fmt(c.splitTargetDV)} đ.</div>`;
  }
  return "";
}
