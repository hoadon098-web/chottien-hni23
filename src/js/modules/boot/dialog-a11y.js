// V23.2: hộp thoại dùng được bằng bàn phím và trình đọc màn hình — áp dụng chung cho mọi khung .modal-backdrop.
//  - Khung có vai trò "dialog" + tên lấy từ tiêu đề.
//  - Mở hộp: đưa con trỏ vào hộp (nếu nơi mở chưa tự đặt vào ô nhập); đóng hộp: trả con trỏ về nút vừa bấm.
//  - Phím Tab chạy vòng trong hộp đang mở, không lọt ra trang phía sau.
//  - Phần tử role="button" không phải thẻ <button> (vùng thả file) bấm được bằng Enter / Phím cách.
// Hộp hỏi/báo của core/ui-dialogs.js tự lo phần này nên không đụng tới.

const FOCUSABLE = "a[href], button:not([disabled]), input:not([disabled]):not([type=hidden]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex='-1'])";
let titleSeq = 0;
/** Nơi con trỏ đứng trước khi mở từng hộp. @type {WeakMap<Element, HTMLElement>} */
const openerOf = new WeakMap();
/** Các hộp đang mở, hộp mở sau cùng đứng cuối. @type {HTMLElement[]} */
let openStack = [];

/** @param {Element | null} el @returns {el is HTMLElement} */
function isUsable(el) {
  return el instanceof HTMLElement && el.isConnected && el.getClientRects().length > 0;
}

/** Khung nội dung của hộp. @param {Element} backdrop @returns {HTMLElement} */
function boxOf(backdrop) {
  return /** @type {HTMLElement} */ (backdrop.querySelector(".modal") || backdrop);
}

/**
 * Gắn vai trò và tên cho hộp thoại. Vai trò đặt ở khung ngoài vì nhiều hộp vẽ lại toàn bộ nội dung bên trong.
 * @param {Element} backdrop
 */
export function labelDialog(backdrop) {
  const box = boxOf(backdrop);
  if (!box.hasAttribute("tabindex")) box.setAttribute("tabindex", "-1");
  if (!backdrop.hasAttribute("role")) backdrop.setAttribute("role", "dialog");
  backdrop.setAttribute("aria-modal", "true");
  const title = box.querySelector("h1, h2, h3");
  if (!title) return;
  // Tiêu đề hộp đứng ngay dưới tiêu đề cấp 1 của trang; mức tiêu đề đọc ra không nhảy bậc dù thẻ là <h3>.
  title.setAttribute("aria-level", "2");
  if (!title.id) title.id = `dlgTitle${++titleSeq}`;
  backdrop.setAttribute("aria-labelledby", title.id);
}

/** @param {HTMLElement} backdrop */
function onDialogOpened(backdrop) {
  labelDialog(backdrop);
  const from = document.activeElement;
  if (from instanceof HTMLElement && from !== document.body && !backdrop.contains(from)) openerOf.set(backdrop, from);
  openStack.push(backdrop);
  // Chờ nơi mở hộp tự đặt con trỏ vào ô nhập (nếu có) rồi mới đặt vào khung.
  setTimeout(() => {
    if (openStack[openStack.length - 1] !== backdrop || !backdrop.classList.contains("open")) return;
    if (!backdrop.contains(document.activeElement)) boxOf(backdrop).focus({ preventScroll: true });
  }, 120);
}

/** @param {HTMLElement} backdrop */
function onDialogClosed(backdrop) {
  openStack = openStack.filter(b => b !== backdrop);
  const back = openerOf.get(backdrop);
  openerOf.delete(backdrop);
  const cur = document.activeElement;
  const focusLost = !cur || cur === document.body || backdrop.contains(cur);
  if (focusLost && back && isUsable(back)) back.focus({ preventScroll: true });
}

/** Đối chiếu danh sách hộp đang mở với thực tế trên trang. */
export function syncOpenDialogs() {
  for (const b of openStack.slice()) if (!b.isConnected || !b.classList.contains("open")) onDialogClosed(b);
  document.querySelectorAll(".modal-backdrop.open").forEach(b => {
    if (b instanceof HTMLElement && !openStack.includes(b)) onDialogOpened(b);
  });
}

/** Giữ phím Tab trong hộp trên cùng. @param {KeyboardEvent} e */
function trapTab(e) {
  if (e.key !== "Tab" || e.defaultPrevented || document.querySelector(".hni-dlg-bd")) return;
  const top = openStack[openStack.length - 1];
  if (!top || !top.classList.contains("open")) return;
  const items = Array.from(top.querySelectorAll(FOCUSABLE)).filter(isUsable);
  if (!items.length) { e.preventDefault(); return; }
  const cur = document.activeElement;
  const first = items[0], last = items[items.length - 1];
  const outside = !cur || !top.contains(cur) || cur === boxOf(top);
  if (e.shiftKey && (outside || cur === first)) { e.preventDefault(); last.focus(); }
  else if (!e.shiftKey && (cur === last || (outside && cur !== boxOf(top)))) { e.preventDefault(); first.focus(); }
}

/** @param {KeyboardEvent} e */
function pressRoleButton(e) {
  if (e.key !== "Enter" && e.key !== " ") return;
  const t = e.target;
  if (!(t instanceof HTMLElement) || t.getAttribute("role") !== "button" || t.tagName === "BUTTON") return;
  e.preventDefault();
  t.click();
}

export function installDialogA11y() {
  document.querySelectorAll(".modal-backdrop").forEach(labelDialog);
  document.addEventListener("keydown", trapTab);
  document.addEventListener("keydown", pressRoleButton);
  if (typeof MutationObserver !== "function") return;
  // Chỉ nghe đổi lớp của khung hộp thoại và khung mới thêm thẳng vào <body>, không nghe cả bảng số liệu.
  const watchClass = new MutationObserver(list => {
    list.forEach(m => { if (m.type === "childList" && m.target instanceof Element) labelDialog(m.target); });
    syncOpenDialogs();
  });
  /** @param {Node} n */
  const watch = (n) => {
    if (n instanceof HTMLElement && n.classList.contains("modal-backdrop")) watchClass.observe(n, { childList: true, attributes: true, attributeFilter: ["class"] });
  };
  document.querySelectorAll(".modal-backdrop").forEach(watch);
  new MutationObserver(list => {
    list.forEach(m => m.addedNodes.forEach(watch));
    syncOpenDialogs();
  }).observe(document.body, { childList: true });
  syncOpenDialogs();
}
