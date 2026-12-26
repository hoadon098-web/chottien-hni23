// V22.1: tách từ 02-render-views.js để các module không còn vòng phụ thuộc (bỏ cổng core/ports.js).
// Gồm: renderApp
import { getCloudNowMs } from "../core/cloud-clock.js";
import { swallow } from "../core/diag.js";
import { rememberLockedDebt } from "../core/locked-debt.js";
import { setHtml } from "../core/safe-html.js";
import { isStaffCloudAccount } from "../core/session-role.js";
import { onSignal } from "../core/signals.js";
import { vnDateParts } from "../pure/format-vn.js";
import { currentMonth, currentTab, currentYear, setCurrentTab } from "../state/core.js";
import { closeMgrTodoModal } from "../core/close-modals.js";
import { renderMgrTodoModal } from "../approvals/08-manager-shortcuts-approvals.js";
import { applySoftUiPolish } from "./02-render-views.js";
import { layoutSec2Grid } from "../core/sec-collapse.js";
import { closeMgrReceiptModal, renderMgrReceiptFab, renderMgrReceiptModal, renderStaffConfirmFab, updateFabBodyPadding } from "./03-confirm-receipt-fab-p2.js";
import { renderDay } from "./04-day-view.js";
import { scheduleMonthStaffReview } from "./07-summary-settings-views-p2.js";
import { renderSummaryPopupContent, renderSummaryView } from "./07-summary-settings-views.js";
import { renderAuditView, renderMergeView } from "./06b-merge-audit-screens.js";
import { renderMonthSettingsContent, renderStaffPopupContent, renderStaffSettingsView } from "./07b-staff-month-settings.js";

// Màn hình nằm ở khối tải lười (V25.4): đã tải thì vẽ ngay, chưa tải thì hiện "Đang mở…" rồi vẽ lại khi tải xong.
/** @param {HTMLElement | null} app @param {() => unknown} renderFn */
function renderLazyScreen(app, renderFn) {
  const out = renderFn();
  if (typeof out === "string") { setHtml(app, out); return; }
  const tab = currentTab;
  setHtml(app, `<div class="card" role="status">Đang mở…</div>`);
  Promise.resolve(out).then(() => { if (currentTab === tab) renderApp(); }).catch((/** @type {unknown} */ e) => {
    swallow(e, "02-render-app:lazy");
    if (currentTab === tab) setHtml(app, `<div class="card warn" role="alert">Không mở được màn hình này. Kiểm tra mạng rồi bấm lại trong 🛠️ Tính năng.</div>`);
  });
}

export function renderApp() {
  const app = document.getElementById("app");
  if (isStaffCloudAccount() && !String(currentTab).startsWith("day-")) {
    const maxD = new Date(Date.UTC(currentYear, currentMonth, 0)).getUTCDate();
    setCurrentTab("day-" + Math.min(vnDateParts(getCloudNowMs()).day, maxD)); // NV quầy chỉ được xem trang Ngày (số liệu riêng của mình)
  }
  renderStaffConfirmFab();
  renderMgrReceiptFab();
  updateFabBodyPadding();
  if (currentTab === "summary") setHtml(app, renderSummaryView());
  else if (currentTab === "staff") renderLazyScreen(app, renderStaffSettingsView);
  else if (currentTab === "audit") renderLazyScreen(app, renderAuditView);
  else if (currentTab === "merge") renderLazyScreen(app, renderMergeView);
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
    else renderMgrTodoModal();
  }
  const rcModal = document.getElementById("mgrReceiptModal");
  if (rcModal && rcModal.classList.contains("open")) {
    if (isStaffCloudAccount()) closeMgrReceiptModal();
    else renderMgrReceiptModal();
  }
  try { rememberLockedDebt(); } catch (e) { swallow(e, "02-render-app:locked-debt"); }
  try { if (app) applySoftUiPolish(app); } catch (e) { swallow(e, "02-render-views:423"); }
  try { layoutSec2Grid(); } catch (e) { swallow(e, "02-render-views:424"); }
  try { scheduleMonthStaffReview(); } catch (e) { swallow(e, "02-render-views:425"); }
}

// V22.1: tầng dưới phát tín hiệu thay vì gọi thẳng (core/signals.js)
onSignal("render", renderApp);
