// @chunk reports
import { emitSignal } from "../core/signals.js";
import { getMonthKey } from "../core/01-core-dialogs-state.js";
import { saveDB } from "../core/01-save-db.js";
import { ensureMonth, isDayLocked } from "../core/02-month-day-calc.js";
import { isStaffCloudAccount } from "../core/session-role.js";
import { uiAlert } from "../core/ui-dialogs.js";
import { showQuickToast } from "../core/ui-toast.js";
import { CARD_RULES } from "../pure/app-constants.js";
import { fmt, fmtSigned } from "../pure/format-vn.js";
import { parseErpProductSummary } from "../pure/report-text.js";
import { currentMonth } from "../state/core.js";
import { setLastUploadCommitOutcome } from "../state/reports-import.js";
import { addDayActivityLog } from "../core/activity-log.js";
import { closeUploadModal } from "./01-upload-parse-files.js";

/** @param {number} day @param {string[]} lines @param {string} fileName */
export async function handleErpProductSummaryReport(day, lines, fileName) {
  const summary = parseErpProductSummary(lines);
  if (!summary) return false;
  setLastUploadCommitOutcome("reconciled_only");
  closeUploadModal();
  if (isStaffCloudAccount()) {
    uiAlert(
      `📊 File «${fileName || "Tổng hợp bán hàng"}» là Báo cáo Tổng hợp bán hàng theo SẢN PHẨM (${fmt(summary.totalRev)} đ / ${summary.itemCount} mặt hàng), không chia theo từng Nhân viên.\n\n` +
      `→ Để app tự điền số liệu cá nhân của bạn, vui lòng xuất mẫu "Báo cáo doanh số bán theo nhân viên" từ ERP.`
    );
    return true;
  }
  const m = ensureMonth();
  const d = m.days[day];
  if (!d) return true;
  const erpEnteredSum = (Array.isArray(d.vals?.erp) ? d.vals.erp : []).reduce((a, b) => a + Math.round(Number(b) || 0), 0);
  const cardTotal = CARD_RULES.reduce((sum, r) => sum + (Array.isArray(d.vals?.[r.key]) ? d.vals[r.key] : []).reduce((a, b) => a + Math.round(Number(b) || 0), 0), 0)
    + (Array.isArray(d.vals?.tragop_taichinh) ? d.vals.tragop_taichinh : []).reduce((a, b) => a + Math.round(Number(b) || 0), 0);
  const estBmCash = summary.totalRev - cardTotal;
  const diffErp = summary.totalRev - erpEnteredSum;
  if (!isDayLocked(day)) { // V28.2: đối soát ngày đã khóa thì chỉ báo số, không ghi vào ngày
    addDayActivityLog(day, `📊 Đối chiếu BC Tổng hợp bán hàng: Doanh thu SP ${fmt(summary.totalRev)}đ (${summary.itemCount} SP) | Đã nhập ERP ${fmt(erpEnteredSum)}đ (${diffErp === 0 ? "khớp 100%" : "lệch " + fmtSigned(diffErp) + "đ"})`);
    saveDB(`${getMonthKey()}/day/${day}`);
    emitSignal("render");
  }
  showQuickToast(`📊 Đối chiếu Tổng hợp SP: ${fmt(summary.totalRev)} đ (${summary.itemCount} mặt hàng)`);
  uiAlert(
    `📊 ĐỐI CHIẾU BÁO CÁO TỔNG HỢP BÁN HÀNG — Ngày ${day}/${currentMonth}\n` +
    `File: ${fileName || "Tổng hợp bán hàng"} (${summary.itemCount} mặt hàng • SL xuất: ${summary.qtyOut}${summary.qtyRet ? " • Trả: " + summary.qtyRet : ""})\n\n` +
    `• Tổng doanh thu theo SP trên file: ${fmt(summary.totalRev)} đ\n` +
    `• Tổng ERP (Bán máy) đã nhập trên bảng: ${fmt(erpEnteredSum)} đ\n` +
    `  → Chênh lệch (File − Bảng): ${diffErp === 0 ? "✅ KHỚP 100%" : `${fmtSigned(diffErp)} đ`}\n` +
    `• Tổng Thanh toán Thẻ / Trả góp BM hiện có: ${fmt(cardTotal)} đ\n` +
    `• Tiền mặt BM ước tính (Doanh thu SP − Thẻ): ${fmt(estBmCash)} đ\n\n` +
    `(Báo cáo theo sản phẩm không chứa cột Nhân viên nên số từng NV trên bảng được giữ nguyên.)`
  );
  return true;
}
