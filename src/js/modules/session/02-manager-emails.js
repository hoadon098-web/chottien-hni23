// V24.3: danh sách email Quản lý cũ, khóa tên đăng nhập đang chờ đổi mật khẩu và nút "Khóa ngay" của phiên Quản lý.
import { lsGet } from "../core/diag.js";
import { setHtml } from "../core/safe-html.js";
import { CLOUD_ROLES_STORAGE_KEY } from "../pure/app-keys.js";

export function getManagerEmailsList() {
  try {
    const raw = JSON.parse(lsGet(CLOUD_ROLES_STORAGE_KEY) || "null");
    const arr = (raw && Array.isArray(raw.managerEmails)) ? raw.managerEmails : [];
    return arr.map((/** @type {Event} */ e) => String(e || "").trim().toLowerCase()).filter(Boolean);
  } catch {
    return [];
  }
}

// ==================== KHÓA TẠM / ĐĂNG XUẤT TỪ XA / MÃ TẠM ====================
export const PENDING_ALIAS_KEY_STORAGE = "hni23_pending_alias_key_v1";
export function readPendingAliasKeyMap() {
  try {
    if (typeof sessionStorage === "undefined") return {};
    const parsed = JSON.parse(sessionStorage.getItem(PENDING_ALIAS_KEY_STORAGE) || "{}");
    return (parsed && typeof parsed === "object" && !Array.isArray(parsed)) ? parsed : {};
  } catch { return {}; }
}

// ---------- Nút "Khóa ngay" khi đang mở khóa Quản lý (chế độ không Cloud) ----------
/** @param {number} minsLeft */
export function showMgrSessionChip(minsLeft) {
  let el = document.getElementById("mgrSessionChip");
  if (!minsLeft) { if (el) el.remove(); return; }
  if (!el) {
    el = document.createElement("div");
    el.id = "mgrSessionChip";
    el.className = "no-print";
    setHtml(el, `<span class="msc-txt"></span><button type="button" data-act-click="lockManagerSessionFromChip()">🔒 Khóa ngay</button>`);
    document.body.appendChild(el);
  }
  /** @type {HTMLElement} */ (el.querySelector(".msc-txt")).textContent = `🔓 Đang mở khóa Quản lý (${minsLeft} phút)`;
}

