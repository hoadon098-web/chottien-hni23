// V24.3: cuộn tới, làm nháy và mở mục đang thu gọn trên bảng.
import { toggleSecCollapse } from "./03-depositors-mb-slip-p2.js";
import { isSecCollapsed } from "./03-depositors-mb-slip.js";
import { swallow } from "./diag.js";

/** @param {HTMLElement | Element | null} el @param {string} [block] */
export function flashDayTarget(el, block) {
  if (!el) return;
  if (el.scrollIntoView) el.scrollIntoView({ behavior: "smooth", block: /** @type {ScrollLogicalPosition} */ (block || "start") });
  el.classList.remove("v67-flash"); void el.offsetWidth; el.classList.add("v67-flash");
  setTimeout(() => el.classList.remove("v67-flash"), 2000);
}

/** @param {string} secKey */
export function expandSecIfCollapsed(secKey) {
  try { if (isSecCollapsed(secKey)) toggleSecCollapse(secKey); } catch (e) { swallow(e, "08-manager-shortcuts-approvals:36"); }
}
