// @chunk reports
// V29.3: mọi việc riêng của báo cáo ERP (Bán máy) (đọc file, ghi số vào ngày, câu thông báo). Luồng nạp chung gọi qua 19-report-kinds.js,
// nên sửa file này không ảnh hưởng loại báo cáo khác.
import { getDayStaffName } from "../pure/day-staff.js";
import { fmt } from "../pure/format-vn.js";
import { clampImportMoneyInt } from "../pure/report-text.js";
import { handleErpProductSummaryReport } from "./08-report-parsers.js";
import { parseErpReportLines } from "./15-erp-card-parsers.js";

/** @type {HniReportKind} */
export const erpKind = {
  name: "Báo cáo ERP",
  longName: "Báo cáo ERP (Doanh số bán)",
  keys: ["erp"],
  sharesForOthers: true,
  // Tổng hợp bán hàng theo sản phẩm: chỉ so tổng với ERP theo nhân viên.
  handleCheckOnlyFile: handleErpProductSummaryReport,
  parse: parseErpReportLines,
  draftSums: (sums) => ({ erp: sums.erp }),
  unknownHtml: (v) => `ERP: <strong>${fmt(v.erp)} đ</strong>`,
  hasStaffData: (payload, slot) => Math.round(Number(payload.knownSums.erp[slot]) || 0) !== 0,
  write(ictx) {
    ictx.appliedSlotIndices.forEach(s => { ictx.d.vals.erp[s] = clampImportMoneyInt(ictx.finalSums.erp[s]); });
    ictx.clearCalcLogsForKeys(["erp"]);
  },
  parsedTotal: (sums) => sums.erp.reduce((a, b) => a + b, 0),
  doneText(ictx, notes) {
    const { m, finalSums, appliedSlotIndices, payload: { day } } = ictx;
    const erpLines = appliedSlotIndices
      .map(idx => ({ name: getDayStaffName(m, day, idx), amt: finalSums.erp[idx] }))
      .filter(x => x.amt !== 0)
      .map(x => `• ${x.name}: ${fmt(x.amt)} đ`);
    const totalErp = appliedSlotIndices.reduce((s, idx) => s + (finalSums.erp[idx] || 0), 0);
    return `Nạp ERP (DOANH SỐ BÁN) thành công vào Ngày ${day}:\n\n` + (erpLines.length ? erpLines.join("\n") : "(0 đ)") + `\n\nTỔNG CẬP NHẬT: ${fmt(totalErp)} đ` + notes.fileTotal + notes.staffScope;
  }
};
