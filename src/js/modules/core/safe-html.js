// V18.4: CỬA DUY NHẤT để chèn chuỗi HTML vào trang. Kiểm tra kiến trúc (tools/lint/architecture.mjs, luật H) cấm
// gán .innerHTML / .outerHTML, insertAdjacentHTML, document.write ở mọi nơi khác.
//   setHtml(el, html)    thay toàn bộ nội dung của el (thay cho el.innerHTML = html)
//   appendHtml(el, html) thêm vào cuối el (thay cho el.innerHTML += html)
// Chuỗi được dựng thành cây DOM trong <template> (không chạy gì, không tải ảnh), lọc theo pure/html-safety.js
// (gỡ <script>/<iframe>..., thuộc tính on...=, đường dẫn javascript:), rồi mới gắn vào trang.
// Giá trị do người dùng / Cloud đưa vào vẫn phải thoát bằng escXml() như cũ — bộ lọc là lớp bảo vệ thứ hai.
import { isUnsafeHtmlAttr, isUnsafeHtmlTag } from "../pure/html-safety.js";

const SVG_NS = "http://www.w3.org/2000/svg";
let blockedCount = 0;

export function getBlockedHtmlCount() { return blockedCount; }

/** @param {DocumentFragment} root */
function sanitizeTree(root) {
  let removed = 0;
  for (const el of Array.from(root.querySelectorAll("*"))) {
    if (!root.contains(el)) continue; // đã bị gỡ cùng thẻ cha
    if (isUnsafeHtmlTag(el.localName)) { el.remove(); removed++; continue; }
    for (const a of Array.from(el.attributes)) {
      if (isUnsafeHtmlAttr(a.name, a.value)) { el.removeAttribute(a.name); removed++; }
    }
    const tpl = /** @type {HTMLTemplateElement} */ (el);
    if (el.localName === "template" && tpl.content) removed += sanitizeTree(tpl.content);
  }
  return removed;
}

// Trả về DocumentFragment đã lọc, hoặc null nếu môi trường không có <template> (kiểm thử Node dùng DOM giả).
/** @param {string} markup @param {Element} el */
function parseSafeFragment(el, markup) {
  if (typeof document === "undefined" || typeof document.createElement !== "function") return null;
  const t = document.createElement("template");
  if (!t || !t.content || typeof t.content.querySelectorAll !== "function") return null;
  const inSvg = el && el.namespaceURI === SVG_NS && el.localName !== "foreignObject";
  t.innerHTML = inSvg ? `<svg xmlns="${SVG_NS}">${markup}</svg>` : markup;
  const removed = sanitizeTree(t.content);
  if (removed) {
    blockedCount += removed;
    console.warn(`[HNI] Đã gỡ ${removed} thẻ/thuộc tính HTML không an toàn trước khi hiển thị.`);
  }
  if (!inSvg) return t.content;
  const frag = document.createDocumentFragment();
  const svg = t.content.firstElementChild;
  while (svg && svg.firstChild) frag.appendChild(svg.firstChild);
  return frag;
}

/** @param {Element | null | undefined} el phần tử vắng mặt thì bỏ qua @param {string} markup */
export function setHtml(el, markup) {
  if (!el) return;
  const s = markup == null ? "" : String(markup);
  if (typeof el.replaceChildren === "function") {
    if (!s) { el.replaceChildren(); return; }
    const frag = parseSafeFragment(el, s);
    if (frag) { el.replaceChildren(frag); return; }
  }
  el.innerHTML = s;
}

/** @param {Element | null | undefined} el @param {string} markup */
export function appendHtml(el, markup) {
  if (!el) return;
  const s = markup == null ? "" : String(markup);
  if (!s) return;
  if (typeof el.append === "function") {
    const frag = parseSafeFragment(el, s);
    if (frag) { el.append(frag); return; }
  }
  el.innerHTML += s;
}
