// V24.3: xóa ô mật khẩu và trả nút con mắt về trạng thái ẩn.
import { setHtml } from "./safe-html.js";

/** @param {{ keepValue?: boolean }} [opts] @param {HTMLElement | string} inputElOrId */
export function resetPwFieldAndEye(inputElOrId, opts) {
  const inp = typeof inputElOrId === "string" ? document.getElementById(inputElOrId) : inputElOrId;
  if (!inp) return;
  inp.type = "password";
  if (!opts || opts.keepValue !== true) inp.value = "";
  const wrap = inp.closest(".pw-eye-wrap");
  const eyeBtn = wrap ? wrap.querySelector(".pw-eye-btn") : null;
  if (eyeBtn) {
    setHtml(eyeBtn, `<svg viewBox="0 0 24 24" aria-hidden="true" focusable="false" class="ui-ico solo"><path d="M1 12s4-8 11-8 11 8 11 8-4 8-11 8S1 12 1 12z"></path><circle cx="12" cy="12" r="3"></circle></svg>`);
  }
}
