// V22.1: tách từ 00-reports-core-helpers.js để các module không còn vòng phụ thuộc (bỏ cổng core/ports.js).
// Gồm: clearMgrTouchedStaffOverlays, renderSharedPullButton
import { getMonthKey } from "../core/01-core-dialogs-state.js";
import { isStaffCloudAccount } from "../core/session-role.js";
import { getActiveStaffSelfEditIdx } from "../core/staff-self-edit.js";
import { getStaffEditBlockReason } from "../core/edit-guards.js";
import { escXml } from "../core/ui-toast.js";
import { fmtSharedTime, SHARED_TYPE_LABEL, sharedReportsSummaryText } from "./00-reports-core-helpers.js";
import { getSharedReportsForDay, getUnpulledSharedReports } from "../core/report-queries.js";
import { isSharedReportFresh } from "../core/shared-report.js";

/** @param {number} dayNum @param {string} disAttr */
export function renderSharedPullButton(dayNum, disAttr) {
  if (!isStaffCloudAccount()) return "";
  const slot = getActiveStaffSelfEditIdx(getMonthKey(), dayNum);
  if (slot < 0) return "";
  // V25.0: ngày chỉ xem (đã khóa sổ / ngày cũ / quá 23h) thì không nhắc lấy hay nạp báo cáo nữa
  if (["day_locked", "past_too_old", "future", "after_cutoff"].includes(getStaffEditBlockReason(dayNum)?.code || "")) return "";
  const any = getSharedReportsForDay(dayNum);
  if (!any.length) return "";
  const all = any.filter(x => isSharedReportFresh(x.rep));
  if (!all.length) {
    return `<span class="shared-pull-stale" title="Báo cáo chung đã quá 15 phút — hãy nạp file báo cáo mới">⏱ Báo cáo chung đã cũ (${escXml(sharedReportsSummaryText(any))}) — nạp báo cáo mới</span>`;
  }
  const fresh = getUnpulledSharedReports(dayNum, slot);
  const tip = all.map(x => `${SHARED_TYPE_LABEL[x.type]}: nạp lúc ${fmtSharedTime(x.rep.uploadedAt)} bởi ${x.rep.by || "?"}`).join("\n");
  return `<button type="button" class="shared-pull-btn${fresh.length ? " has-new" : ""}" ${disAttr} data-act-click="pullMySharedReports(${dayNum})" title="${escXml(tip)}">
      <span>⬇</span><span>Lấy dữ liệu chốt của tôi</span><small class="dz-sub">${escXml(sharedReportsSummaryText(all))}${fresh.length ? " • CÓ MỚI" : " • đã lấy"}</small>
    </button>`;
}
