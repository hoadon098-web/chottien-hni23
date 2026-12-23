// V24.3: chép chữ vào bộ nhớ tạm khi trình duyệt không cho dùng clipboard.
import { uiPrompt } from "./ui-dialogs.js";
import { showQuickToast } from "./ui-toast.js";

/** @param {string} text */
export async function fallbackCopyText(text) {
  const ta = document.createElement("textarea");
  ta.value = text;
  ta.style.position = "fixed";
  ta.style.opacity = "0";
  document.body.appendChild(ta);
  ta.select();
  try {
    document.execCommand("copy");
    showQuickToast("📋 Đã copy vào bộ nhớ tạm.");
  } catch {
    (await uiPrompt("Copy nội dung bên dưới:", text));
  }
  document.body.removeChild(ta);
}
