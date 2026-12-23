// V24.3: nhớ lựa chọn của các ô tích trên máy này.
import { lsGet, lsSetStrict, swallow } from "./diag.js";
import { CHK_PREF_IDS, CHK_PREF_KEY } from "../pure/app-keys.js";

/** @param {string} id @param {boolean} def */
export function chkPrefGet(id, def) {
  try { const o = JSON.parse(lsGet(CHK_PREF_KEY) || "{}"); return (o && typeof o[id] === "boolean") ? o[id] : def; } catch { return def; }
}

/** @param {string} id @param {number | string} v */
export function chkPrefSet(id, v) {
  try { const o = JSON.parse(lsGet(CHK_PREF_KEY) || "{}") || {}; o[id] = !!v; lsSetStrict(CHK_PREF_KEY, JSON.stringify(o)); } catch (e) { swallow(e, "02-roles-login-session:418"); }
}

// Khôi phục ô 'đúng số tiền' khi trang nạp xong (trước V17.5 chạy ngay khi nạp file; nay gọi từ modules/boot/boot.js, đúng thứ tự cũ).
export function installMonthSearchPrefOnLoad() {
  document.addEventListener("change", (e) => {
    const t = e.target;
    if (t && t.id && t.type === "checkbox" && CHK_PREF_IDS.includes(t.id) && !t.disabled) chkPrefSet(t.id, t.checked);
  }, true);
  const restore = () => {
    const ex = document.getElementById("chkMonthSearchExactAmt");
    if (ex) ex.checked = chkPrefGet("chkMonthSearchExactAmt", false);
  };
  // app-core.js tải lại sau khi mạng rớt thì DOMContentLoaded đã qua rồi
  if (document.readyState === "complete") restore(); else window.addEventListener("DOMContentLoaded", restore);
}
