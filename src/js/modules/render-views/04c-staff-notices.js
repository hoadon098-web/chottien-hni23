// V25.0: các điều NV cần biết trước / sau khi chốt: có đơn mới sau chốt, Quản lý đổi khoản, khoản CK DV bị 2 người nhận.
import { getLateReportDiffs, getMyDupCkClaims, lateReportText } from "../core/late-report.js";
import { escXml } from "../core/ui-toast.js";
import { getDayStaffName } from "../pure/day-staff.js";
import { fmt } from "../pure/format-vn.js";

/** @param {HniMonth} m @param {number} dayNum @param {number} slot @returns {string} */
function dupCkText(m, dayNum, slot) {
  const dup = getMyDupCkClaims(m.days[dayNum], slot);
  if (!dup.count) return "";
  return `${dup.count} khoản CK DV bạn chọn (${fmt(dup.amount)}đ) cũng được ${dup.others.map(s => getDayStaffName(m, dayNum, s)).join(", ")} nhận. Hãy kiểm tra lại, nếu đúng của bạn thì báo Quản lý.`;
}

// Cảnh báo ghi thêm trong hộp xác nhận chốt tiền (chữ thường, mỗi dòng một ý).
/** @param {HniMonth} m @param {number} dayNum @param {number} slot @returns {string[]} */
export function getStaffCloseWarnings(m, dayNum, slot) {
  const late = getLateReportDiffs(m.days[dayNum], slot, 0);
  return [
    late.length ? `Số trên bảng khác báo cáo mới nhất: ${lateReportText(late)}. Nên bấm Lấy dữ liệu chốt của tôi (hoặc nạp báo cáo mới) trước khi chốt.` : "",
    dupCkText(m, dayNum, slot)
  ].filter(Boolean);
}

// Dòng nhắc ngay dưới thanh trạng thái của NV (ngày còn sửa được).
/** @param {HniMonth} m @param {number} dayNum @param {number} slot */
export function renderStaffNoticesHtml(m, dayNum, slot) {
  const d = m.days[dayNum];
  const cf = Array.isArray(d?.staffConfirms) ? d.staffConfirms[slot] : null;
  const late = cf && cf.ts ? getLateReportDiffs(d, slot, cf.ts) : [];
  const lines = [
    late.length ? `Có số mới sau khi bạn chốt: ${lateReportText(late)}. Bấm Mở sửa lại, lấy dữ liệu chốt mới, đếm lại tiền rồi xác nhận lại.` : "",
    ...String(cf?.mgrNote || "").split("\n").filter(Boolean).map(t => `Lúc ${t}`),
    dupCkText(m, dayNum, slot)
  ].filter(Boolean);
  return lines.map(t => `<div class="staff-status-sub staff-notice" role="status">⚠️ ${escXml(t)}</div>`).join("");
}
