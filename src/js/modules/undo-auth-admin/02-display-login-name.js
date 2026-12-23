// V22.1: tách từ 02-roles-login-session.js để các module không còn vòng phụ thuộc (bỏ cổng core/ports.js).
// Gồm: getManagerEmailsList, normalizeLoginId, displayLoginName, cleanUsername, loginAliasKey, aliasLoginBaseName, PENDING_ALIAS_KEY_STORAGE, readPendingAliasKeyMap, ...
import { lsGet, lsSetStrict, swallow } from "../core/diag.js";
import { setHtml } from "../core/safe-html.js";
import { ALIAS_LOGIN_EMAIL_RE, CHK_PREF_IDS, CHK_PREF_KEY, CLOUD_ROLES_STORAGE_KEY, LEGACY_LOGIN_DOMAIN, LOGIN_DOMAIN } from "../pure/app-keys.js";

// ==================== BẢO VỆ DÒNG SỐ LIỆU BÁO CÁO & PHIÊN QUẢN LÝ + NHẬT KÝ NGÀY ====================

// ==================== PHÂN QUYỀN 2 TÀI KHOẢN FIREBASE (QUẢN LÝ vs. NHÂN VIÊN QUẦY) ====================

export function getManagerEmailsList() {
  try {
    const raw = JSON.parse(lsGet(CLOUD_ROLES_STORAGE_KEY) || "null");
    const arr = (raw && Array.isArray(raw.managerEmails)) ? raw.managerEmails : [];
    return arr.map((/** @type {Event} */ e) => String(e || "").trim().toLowerCase()).filter(Boolean);
  } catch {
    return [];
  }
}

// ==================== TÊN ĐĂNG NHẬP (không cần email thật) ====================
/** @param {string} v @param {string} [domain] */
export function normalizeLoginId(v, domain) {
  const s = String(v || "").trim();
  if (!s) return "";
  if (s.indexOf("@") >= 0) return s;
  return s.toLowerCase().replace(/[^a-z0-9._-]/g, "") + "@" + (domain || LOGIN_DOMAIN);
}
/** @param {string | null | undefined} email */
export function displayLoginName(email) {
  const e = String(email || "");
  const lo = e.toLowerCase();
  for (const d of [LOGIN_DOMAIN, LEGACY_LOGIN_DOMAIN]) {
    if (lo.endsWith("@" + d)) return e.slice(0, -(d.length + 1));
  }
  return e;
}
/** @param {string} v */
export function cleanUsername(v) { return String(v || "").trim().toLowerCase(); }

// ==================== KHÓA TẠM / ĐĂNG XUẤT TỪ XA / MÃ TẠM ====================
/** @param {string} u */
export function loginAliasKey(u) { return cleanUsername(u).replace(/[^a-z0-9._-]/g, "").replace(/\./g, ","); }
/** @param {string | null | undefined} email */
export function aliasLoginBaseName(email) {
  const m = ALIAS_LOGIN_EMAIL_RE.exec(String(email || "").trim().toLowerCase());
  return m ? m[1] : "";
}
export const PENDING_ALIAS_KEY_STORAGE = "hni23_pending_alias_key_v1";
export function readPendingAliasKeyMap() {
  try {
    if (typeof sessionStorage === "undefined") return {};
    const parsed = JSON.parse(sessionStorage.getItem(PENDING_ALIAS_KEY_STORAGE) || "{}");
    return (parsed && typeof parsed === "object" && !Array.isArray(parsed)) ? parsed : {};
  } catch { return {}; }
}

// ==================== NHỚ LỰA CHỌN CÁC Ô TÍCH ====================
/** @param {string} id @param {boolean} def */
export function chkPrefGet(id, def) {
  try { const o = JSON.parse(lsGet(CHK_PREF_KEY) || "{}"); return (o && typeof o[id] === "boolean") ? o[id] : def; } catch { return def; }
}
/** @param {string} id @param {number | string} v */
export function chkPrefSet(id, v) {
  try { const o = JSON.parse(lsGet(CHK_PREF_KEY) || "{}") || {}; o[id] = !!v; lsSetStrict(CHK_PREF_KEY, JSON.stringify(o)); } catch (e) { swallow(e, "02-roles-login-session:418"); }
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
