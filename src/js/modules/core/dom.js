// V23.5: lấy phần tử CỐ ĐỊNH của trang (khung trong src/html/body.html hoặc hộp vừa dựng xong) — chắc chắn phải có.
// Thiếu thì báo lỗi nói rõ mã phần tử thay vì "Cannot set properties of null". Luật K của tools/lint/architecture.mjs
// kiểm mọi mã viết thẳng trong mustEl("...") có thật trong HTML của app, nên gõ sai mã là CI chặn ngay.
// Phần tử có thể vắng mặt (hộp chưa mở, tab khác) thì vẫn dùng document.getElementById và tự kiểm null.

/** @param {string} id @returns {HTMLElement} */
export function mustEl(id) {
  const el = document.getElementById(id);
  if (!el) throw new Error(`Thiếu phần tử #${id} trên trang`);
  return el;
}

/** Đưa con trỏ vào ô đầu của hộp vừa mở. V28.0: nếu người dùng đã kịp bấm vào ô khác trong hộp thì để yên; trước đây con trỏ
 * bị kéo về ô đầu, chữ gõ cho ô sau rơi vào ô đầu. @param {string} id @param {number} [ms] */
export function focusSoon(id, ms = 50) {
  setTimeout(() => {
    const el = document.getElementById(id);
    const cur = document.activeElement;
    const box = el?.closest?.(".modal-backdrop");
    if (!el || (cur && cur !== el && /^(INPUT|SELECT|TEXTAREA)$/.test(cur.tagName) && box?.contains(cur))) return;
    el.focus();
  }, ms);
}

/**
 * Phần tử phát ra sự kiện. e.target có thể là document / nút chữ (không có closest) — khi đó trả thẻ <html> để
 * các lệnh .closest(...) phía sau trả null như bấm ra ngoài, không ném lỗi.
 * Chỉ dùng cho bộ nghe gắn thẳng (addEventListener). Hàm gọi qua data-act với ô chọn file nhận BẢN CHỤP của ô
 * (snapEventTarget trong ui-actions.js, không có closest) nên phải dùng thẳng e.target.
 * @param {Event} e @returns {HTMLElement}
 */
export function evEl(e) {
  const t = e.target;
  return t && typeof t.closest === "function" ? /** @type {HTMLElement} */ (t) : document.documentElement;
}

/** Dữ liệu kéo thả của sự kiện dragover / drop (trình duyệt luôn gửi kèm). @param {DragEvent} e @returns {DataTransfer} */
export function dropData(e) {
  if (!e.dataTransfer) throw new Error("Sự kiện kéo thả không kèm dữ liệu");
  return e.dataTransfer;
}
