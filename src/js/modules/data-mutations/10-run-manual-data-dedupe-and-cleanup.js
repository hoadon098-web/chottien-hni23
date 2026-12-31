// @chunk setup
// V22.1: tách từ 02-month-day-calc.js để các module không còn vòng phụ thuộc (bỏ cổng core/ports.js).
// Gồm: runManualDataDedupeAndCleanup
import { emitSignal } from "../core/signals.js";
import { invalidateMergeSplitIfInRange } from "../core/merge-split.js";
import { dedupeMonthDataSilent } from "../pure/data-sanitize.js";
import { fmt } from "../pure/format-vn.js";
import { clearMgrTouchedStaffOverlays } from "../core/cloud-marks.js";
import { dedupeCkDvReportItems } from "../core/report-queries.js";
import { currentMonth, currentYear } from "../state/core.js";
import { blockIfStaffCloudAccount } from "../core/manager-guard.js";
import { addDayActivityLog } from "../core/activity-log.js";
import { getMonthKey } from "../core/01-core-dialogs-state.js";
import { saveDB } from "../core/01-save-db.js";
import { ensureMonth, isDayLocked } from "../core/02-month-day-calc.js";
import { showQuickToast } from "../core/ui-toast.js";
import { dropDaySplit } from "../pure/day-split.js";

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
        dropDaySplit(dd);
        invalidateMergeSplitIfInRange(m, i);
        clearMgrTouchedStaffOverlays(mk, i, r.changedSlots);
      }
    }
  }
  if (stats.totalFixed > 0) {
    saveDB("all");
    emitSignal("renderTabs");
    emitSignal("render");
    showQuickToast(`✨ Đã gỡ ${stats.totalFixed} mục trùng lặp / dữ liệu thừa trong Tháng ${currentMonth}/${currentYear}!`);
  } else {
    showQuickToast(`✅ Dữ liệu Tháng ${currentMonth}/${currentYear} đã hoàn toàn sạch, không có mục trùng lặp!`);
  }
}
