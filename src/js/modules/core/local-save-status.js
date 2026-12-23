// V23.4: kết quả lần lưu gần nhất vào bộ nhớ trình duyệt. Lưu hỏng -> dải đỏ dưới thanh trên cùng, lưu lại được thì tự tắt.

const status = { failed: false };

export function isLocalSaveFailing() { return status.failed; }

/** @param {boolean} ok */
export function noteLocalSaveResult(ok) {
  if (status.failed === !ok) return;
  status.failed = !ok;
  const bar = document.getElementById("localSaveWarnBar");
  if (bar) bar.classList.toggle("is-on", status.failed);
}
