// V24.3: hộp thoại dựng động (không có sẵn trong HTML) dùng chung cho các nhóm.
import { setHtml } from "./safe-html.js";

/**
 * @param {string} id
 * @param {string} title
 * @param {string} bodyHtml
 * @param {number} maxW
 * @param {() => void} [onClose]
 */
export function openV751Modal(id, title, bodyHtml, maxW, onClose) {
  let bd = document.getElementById(id);
  if (!bd) {
    const box = bd = document.createElement("div");
    bd.id = id;
    bd.className = "modal-backdrop no-print v751-modal";
    bd.setAttribute("role", "dialog");
    bd.setAttribute("aria-modal", "true");
    bd.addEventListener("click", e => {
      if (e.target === box && !box.classList.contains("v751-locked")) {
        if (typeof box._onClose === "function") box._onClose();
        else box.classList.remove("open");
      }
    });
    document.body.appendChild(bd);
  }
  bd._onClose = (typeof onClose === "function") ? onClose : null;
  setHtml(bd, `<div class="modal" style="max-width:min(${maxW || 760}px, calc(100vw - 16px));">
    <div class="u-d-flex_ai-center_jc-spac-75f5">
      <h3 class="u-m-0_fs-17px">${title}</h3>
      <button type="button" class="btn-white btn-sm js-v751-close">✕ Đóng</button>
    </div>
    <div class="v751-body">${bodyHtml}</div>
  </div>`);
  const closeBtn = bd.querySelector(".js-v751-close");
  if (closeBtn) closeBtn.onclick = () => {
    if (typeof bd._onClose === "function") bd._onClose();
    else bd.classList.remove("open");
  };
  bd.classList.add("open");
  return bd;
}

/** @param {string} id @param {string} titleId */
export function ensureV67ModalEl(id, titleId) {
  let bd = document.getElementById(id);
  if (bd) return bd;
  bd = document.createElement("div");
  bd.id = id;
  bd.className = "modal-backdrop no-print v67-dyn-modal"; // đánh dấu hộp tạo động (không chép vào file xuất web)
  bd.setAttribute("role", "dialog");
  bd.setAttribute("aria-modal", "true");
  bd.setAttribute("aria-labelledby", titleId);
  bd.addEventListener("click", (e) => { if (e.target === bd) bd.classList.remove("open"); });
  document.body.appendChild(bd);
  return bd;
}
