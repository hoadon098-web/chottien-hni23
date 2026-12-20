// Thông báo nhanh (toast), thoát ký tự XML/HTML, đóng menu tính năng — module gần lá, tách khỏi 03-export-excel-json.js (V21.4) để các module không phải import ngược lên nhóm xuất file (giảm vòng phụ thuộc).

/** Hẹn giờ tắt toast đang chạy (chỉ module này dùng). @type {ReturnType<typeof setTimeout>|null} */
let hniToastTimer = null;

/** Thoát ký tự cho XML/HTML (bỏ ký tự điều khiển). @param {unknown} s @returns {string} */
export function escXml(s) {
  return String(s ?? "").replace(/[\x00-\x08\x0B\x0C\x0E-\x1F]/g, "").replace(/&/g,"&amp;").replace(/</g,"&lt;").replace(/>/g,"&gt;").replace(/"/g,"&quot;").replace(/'/g,"&#39;");
}
export function closeFeatureMenu() {
  const menu = document.getElementById("featureDropdownMenu");
  if (menu) menu.classList.remove("open");
}
/** Hiện thông báo nhanh ở cuối màn hình. @param {unknown} msg */
export function showQuickToast(msg) {
  const el = document.getElementById("hniToast");
  if (!el) return;
  el.textContent = String(msg ?? "");
  el.classList.add("show");
  // V18.2: chạm để tắt (điện thoại); câu dài hiện lâu hơn để kịp đọc (2,6 → tối đa 6 giây).
  const tapEl = /** @type {HTMLElement & { __hniTapClose?: boolean }} */ (el);
  if (!tapEl.__hniTapClose) { tapEl.__hniTapClose = true; el.addEventListener("click", () => el.classList.remove("show")); }
  if (hniToastTimer) clearTimeout(hniToastTimer);
  const ms = Math.min(6000, Math.max(2600, String(msg || "").length * 45));
  hniToastTimer = setTimeout(() => {
    el.classList.remove("show");
  }, ms);
}
