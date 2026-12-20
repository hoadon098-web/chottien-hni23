// V22.1: tách từ 02-render-views.js để các module không còn vòng phụ thuộc (bỏ cổng core/ports.js).
// Gồm: renderApp
import { getCloudNowMs } from "../cloud-sync/01-cloud-config-core.js";
import { swallow } from "../core/diag.js";
import { setHtml } from "../core/safe-html.js";
import { isStaffCloudAccount } from "../core/session-role.js";
import { onSignal } from "../core/signals.js";
import { vnDateParts } from "../pure/format-vn.js";
import { currentMonth, currentTab, currentYear, setCurrentTab } from "../state/core.js";
import { closeMgrTodoModal } from "../undo-auth-admin/08-is-staff-diff-approved.js";
import { renderMgrTodoModal } from "../undo-auth-admin/08-manager-shortcuts-approvals.js";
import { applySoftUiPolish, layoutSec2Grid } from "./02-render-views.js";
import { closeMgrReceiptModal, renderMgrReceiptFab, renderMgrReceiptModal, renderStaffConfirmFab, updateFabBodyPadding } from "./03-confirm-receipt-fab-p2.js";
import { renderDay } from "./04-day-view.js";
import { renderAuditView, renderMergeView } from "./06-merge-audit-views.js";
import { renderMonthSettingsContent, renderStaffPopupContent, scheduleMonthStaffReview } from "./07-summary-settings-views-p2.js";
import { renderStaffSettingsView, renderSummaryPopupContent, renderSummaryView } from "./07-summary-settings-views.js";

export function renderApp() {
  const app = document.getElementById("app");
  if (isStaffCloudAccount() && !String(currentTab).startsWith("day-")) {
    const maxD = new Date(Date.UTC(currentYear, currentMonth, 0)).getUTCDate();
    setCurrentTab("day-" + Math.min(vnDateParts(getCloudNowMs()).day, maxD)); // NV quầy chỉ được xem trang Ngày (số liệu riêng của mình)
  }
  if (typeof renderStaffConfirmFab === "function") renderStaffConfirmFab();
  if (typeof renderMgrReceiptFab === "function") renderMgrReceiptFab();
  if (typeof updateFabBodyPadding === "function") updateFabBodyPadding();
  if (currentTab === "summary") setHtml(app, renderSummaryView());
  else if (currentTab === "staff") setHtml(app, renderStaffSettingsView());
  else if (currentTab === "audit") setHtml(app, renderAuditView());
  else if (currentTab === "merge") setHtml(app, renderMergeView());
  else setHtml(app, renderDay(String(currentTab || "").replace("day-", "")));
  const sumBackdrop = document.getElementById("summaryPopupBackdrop");
  if (sumBackdrop && sumBackdrop.classList.contains("open")) {
    renderSummaryPopupContent();
  }
  const staffBackdrop = document.getElementById("staffPopupBackdrop");
  if (staffBackdrop && staffBackdrop.classList.contains("open")) {
    renderStaffPopupContent();
  }
  const monthCfgModal = document.getElementById("monthSettingsModal");
  if (monthCfgModal && monthCfgModal.classList.contains("open")) {
    renderMonthSettingsContent();
  }
  const todoModal = document.getElementById("mgrTodoModal");
  if (todoModal && todoModal.classList.contains("open")) {
    if (isStaffCloudAccount()) closeMgrTodoModal();
    else if (typeof renderMgrTodoModal === "function") renderMgrTodoModal();
  }
  const rcModal = document.getElementById("mgrReceiptModal");
  if (rcModal && rcModal.classList.contains("open")) {
    if (isStaffCloudAccount()) closeMgrReceiptModal();
    else if (typeof renderMgrReceiptModal === "function") renderMgrReceiptModal();
  }
  try { applySoftUiPolish(app); } catch (e) { swallow(e, "02-render-views:423"); }
  try { layoutSec2Grid(); } catch (e) { swallow(e, "02-render-views:424"); }
  try { scheduleMonthStaffReview(); } catch (e) { swallow(e, "02-render-views:425"); }
}

// V22.1: tầng dưới phát tín hiệu thay vì gọi thẳng (core/signals.js)
onSignal("render", renderApp);
