// V22.1: tách từ 00-reports-core-helpers.js để các module không còn vòng phụ thuộc (bỏ cổng core/ports.js).
// Gồm: clearMgrTouchedStaffOverlays, renderSharedPullButton
import { clearCloudStaffSlotOverlay } from "../cloud-sync/06-remote-apply-p2.js";
import { getMonthKey } from "../core/01-core-dialogs-state.js";
import { isRealStaffAccount, isStaffCloudAccount } from "../core/session-role.js";
import { getActiveStaffSelfEditIdx } from "../core/staff-self-edit.js";
import { escXml } from "../core/ui-toast.js";
import { managerPreviewStaffMode } from "../state/undo-auth-admin.js";
import { fmtSharedTime, getSharedReportsForDay, getUnpulledSharedReports, isSharedReportFresh, SHARED_TYPE_LABEL, sharedReportsSummaryText } from "./00-reports-core-helpers.js";

/** @param {string} mk @param {number} dayNum @param {number[]} slots */
export function clearMgrTouchedStaffOverlays(mk, dayNum, slots) {
  if (typeof isRealStaffAccount === "function" && isRealStaffAccount()) return;
  if (typeof managerPreviewStaffMode !== "undefined" && managerPreviewStaffMode) return;
  if (typeof clearCloudStaffSlotOverlay !== "function") return;
  const uniq = new Set((Array.isArray(slots) ? slots : [slots]).map(Number).filter(s => Number.isInteger(s) && s >= 0 && s <= 8));
  uniq.forEach(s => clearCloudStaffSlotOverlay(mk, dayNum, s));
}
/** @param {number} dayNum @param {string} disAttr */
export function renderSharedPullButton(dayNum, disAttr) {
  if (!isStaffCloudAccount()) return "";
  const slot = getActiveStaffSelfEditIdx(getMonthKey(), dayNum);
  if (slot < 0) return "";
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
