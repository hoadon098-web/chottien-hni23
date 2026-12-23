// V24.0: ghi nhận ô đang gõ dở trước khi chạy một thao tác khác (khóa sổ, in, đồng bộ...).
import { isCalcInputDirty } from "./05-money-calc-input.js";

export function flushActiveInputBeforeAction() {
  const active = /** @type {HTMLElement} */ (document.activeElement);
  if (active && (active.tagName === "INPUT" || active.tagName === "SELECT" || active.tagName === "TEXTAREA")) {
    if (active.tagName === "TEXTAREA" || (active.tagName === "INPUT" && active.type === "text" && active.dataset.calc !== "1" && active.dataset.qty !== "1")) {
      if (active.dataset.prevVal === undefined || active.value !== active.dataset.prevVal) {
        active.dataset.prevVal = active.value;
        active.dispatchEvent(new Event("change", { bubbles: true }));
      }
      return;
    }
    if (isCalcInputDirty(active)) {
      active.dispatchEvent(new Event("change", { bubbles: true }));
    }
  }
}
