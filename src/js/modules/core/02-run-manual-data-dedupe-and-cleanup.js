// V22.1: tách từ 02-month-day-calc.js để các module không còn vòng phụ thuộc (bỏ cổng core/ports.js).
// Gồm: runManualDataDedupeAndCleanup
import { invalidateMergeSplitIfInRange } from "../data-mutations/08-invalidate-merge-split-if-in-range.js";
import { dedupeMonthDataSilent } from "../pure/data-sanitize.js";
import { fmt } from "../pure/format-vn.js";
import { renderApp } from "../render-views/02-render-app.js";
import { renderTabs } from "../render-views/02-render-views.js";
import { clearMgrTouchedStaffOverlays } from "../reports-import/00-clear-mgr-touched-staff-overlays.js";
import { dedupeCkDvReportItems } from "../reports-import/00-reports-core-helpers.js";
import { currentMonth, currentYear } from "../state/core.js";
import { blockIfStaffCloudAccount } from "../undo-auth-admin/07-act-as-staff.js";
import { addDayActivityLog } from "../undo-auth-admin/07-add-day-activity-log.js";
import { getMonthKey } from "./01-core-dialogs-state.js";
import { saveDB } from "./01-save-db.js";
import { ensureMonth, isDayLocked } from "./02-month-day-calc.js";
import { showQuickToast } from "./ui-toast.js";

export function runManualDataDedupeAndCleanup() {
  if (blockIfStaffCloudAccount("Gỡ trùng lặp & dọn sạch dữ liệu tháng")) return;
  const m = ensureMonth();
  const mk = getMonthKey();
  const stats = dedupeMonthDataSilent(m);
  // gỡ cả khoản CK DV trùng mã giao dịch (bỏ qua ngày đã khóa sổ)
  if (m.days && typeof m.days === "object") {
    for (let i = 1; i <= 31; i++) {
      const dd = m.days[i];
      if (!dd || !dd.ckDvReport || isDayLocked(i)) continue;
      const r = dedupeCkDvReportItems(dd);
      if (r.removed) { stats.totalFixed += r.removed; addDayActivityLog(i, `🏦 Gỡ ${r.removed} khoản CK DV trùng mã giao dịch (−${fmt(r.removedAmt)}đ)`); }
      if (r.changedSlots && r.changedSlots.length) {
        dd.splitBM = null;
        dd.splitDV = null;
        if (typeof invalidateMergeSplitIfInRange === "function") invalidateMergeSplitIfInRange(m, i);
        if (typeof clearMgrTouchedStaffOverlays === "function") clearMgrTouchedStaffOverlays(mk, i, r.changedSlots);
      }
    }
  }
  if (stats.totalFixed > 0) {
    saveDB("all");
    renderTabs();
    renderApp();
    showQuickToast(`✨ Đã gỡ ${stats.totalFixed} mục trùng lặp / dữ liệu thừa trong Tháng ${currentMonth}/${currentYear}!`);
  } else {
    showQuickToast(`✅ Dữ liệu Tháng ${currentMonth}/${currentYear} đã hoàn toàn sạch, không có mục trùng lặp!`);
  }
}
