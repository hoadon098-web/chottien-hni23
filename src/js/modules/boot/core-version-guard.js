import { getAppVersion } from "../core/01-core-dialogs-state.js";
import { swallow } from "../core/diag.js";

const MISMATCH_RELOAD_KEY = "hni23_core_mismatch_reload_v1";

// V23.2: index.html và app-core.js là 2 file. Mở trang đúng lúc đang lên bản mới có thể nhận trang bản cũ + mã bản mới.
// Khi đó tải lại đúng 1 lần cho mỗi bản; vẫn lệch thì chạy tiếp (không để máy tải lại mãi).
/** @returns {boolean} true: đang tải lại, đừng khởi động app */
export function reloadIfPageAndCoreMismatch() {
  try {
    const el = document.getElementById("hniCoreScript");
    const m = /[?&]v=([^&]+)/.exec((el && el.getAttribute("src")) || "");
    const ver = getAppVersion();
    if (!m || !ver || decodeURIComponent(m[1]) === ver) return false;
    if (sessionStorage.getItem(MISMATCH_RELOAD_KEY) === ver) return false;
    sessionStorage.setItem(MISMATCH_RELOAD_KEY, ver);
    location.reload();
    return true;
  } catch (e) { swallow(e, "core-version-guard:22"); }
  return false;
}
