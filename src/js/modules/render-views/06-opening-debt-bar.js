// V23.1: cảnh báo đầu tháng trên màn hình ngày của Quản lý — tồn tháng trước trống / lệch, ngày lễ cố định chưa đánh dấu nghỉ.
import { getPrevMonthClosingDebt, getPrevMonthRef } from "../core/prev-month-debt.js";
import { emitSignal } from "../core/signals.js";
import { BANK_FIXED_HOLIDAYS } from "../pure/app-constants.js";
import { fmt } from "../pure/format-vn.js";
import { cloudLoadedMonths } from "../state/cloud-sync.js";
import { cloudAuthAttemptSeq, cloudUser } from "../state/session.js";
import { currentMonth } from "../state/core.js";

/** Tháng trước đã xin tải trong phiên đăng nhập này (mỗi tháng chỉ xin 1 lần). @type {Set<string>} */
const requestedMonths = new Set();

/** @param {string} mk */
function requestPrevMonth(mk) {
  const key = `${cloudAuthAttemptSeq}|${mk}`;
  if (requestedMonths.has(key)) return;
  requestedMonths.add(key);
  setTimeout(async () => {
    const ok = await emitSignal("cloudMonthNeeded", mk);
    // Đang gõ dở thì không vẽ lại; cảnh báo hiện ở lần vẽ kế tiếp.
    if (ok && !/^(INPUT|TEXTAREA|SELECT)$/.test(document.activeElement?.tagName || "")) emitSignal("render");
  }, 0);
}

/** @param {string} html @param {string} button */
function warnBar(html, button) {
  return `<div class="debt-merge-bar opening-debt-bar u-mt-8px_p-8px-10px_b-1px-97e7" role="status"><span>⚠️ ${html}</span>${button}</div>`;
}

/** @param {number} dayNum @param {HniDayCalc} c @param {HniDay} d @param {string} disAttr @param {boolean} isStaffRole */
export function renderOpeningDebtBar(dayNum, c, d, disAttr, isStaffRole) {
  if (isStaffRole || !c || !c.meta.valid) return "";
  // data-act-click phải ghi thẳng tên hàm: tools/lint/gen-app-api.mjs đọc chữ này để sinh danh sách nút bấm.
  const btnAttrs = `type="button" class="btn-blue btn-sm admin-only-ui u-ml-auto" ${disAttr}`;
  const dayTxt = `${String(dayNum).padStart(2, "0")}/${String(currentMonth).padStart(2, "0")}`;

  if (!c.meta.isOff) {
    if (d.locked || !(BANK_FIXED_HOLIDAYS[currentMonth] || []).includes(dayNum)) return "";
    return warnBar(`Ngày <strong>${dayTxt}</strong> là ngày lễ, ngân hàng nghỉ, nhưng chưa được đặt là ngày nghỉ. Công nợ hôm trước sẽ không được cộng dồn.`,
      `<button ${btnAttrs} data-act-click="markDayHoliday(${dayNum})">📅 Đặt là ngày nghỉ lễ</button>`);
  }

  if (c.debtChainHitsPrevMonth && cloudUser && !cloudLoadedMonths.has(getPrevMonthRef().mk)) requestPrevMonth(getPrevMonthRef().mk);
  if (dayNum !== 1 || c.debtManual.n1_erp || c.debtManual.n1_dv) return "";
  const prev = getPrevMonthRef();
  const prevTxt = `${prev.lastDay}/${String(prev.month).padStart(2, "0")}`;
  const pullBtn = d.locked ? "" : `<button ${btnAttrs} data-act-click="autoPullPrevMonthDebt()">⚡ Lấy lại tồn tháng trước</button>`;
  const pending = Boolean(cloudUser) && !cloudLoadedMonths.has(prev.mk);
  if (pending) requestPrevMonth(prev.mk);
  const closing = pending ? null : getPrevMonthClosingDebt();
  if (!closing) {
    if (!pending || c.n1_erp || c.n1_dv) return "";
    return warnBar(`Tồn tháng trước đang là <strong>0 đ</strong> và chưa đối chiếu được với số cuối ngày ${prevTxt}.`, pullBtn);
  }
  if (closing.erp === c.n1_erp && closing.dv === c.n1_dv) return "";
  return warnBar(`Tồn tháng trước đang ghi ERP <strong>${fmt(c.n1_erp)} đ</strong> • DV 098 <strong>${fmt(c.n1_dv)} đ</strong>, nhưng công nợ cuối ngày ${prevTxt} là ERP <strong>${fmt(closing.erp)} đ</strong> • DV 098 <strong>${fmt(closing.dv)} đ</strong>.`, pullBtn);
}
