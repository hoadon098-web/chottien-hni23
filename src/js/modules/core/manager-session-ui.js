// V25.5: nút và chip phiên mở khóa Quản lý (tách từ session/, chỉ vẽ giao diện nên để ở tầng nền).
// Gồm: showMgrSessionChip, updateManagerSessionUI
import { setHtml } from "./safe-html.js";
import { isStaffCloudAccount } from "./session-role.js";
import { isStaffProtected } from "./staff-protect.js";
import { managerSessionUntil } from "../state/session.js";
import { isAuthenticatedCloudManager, isManagerSessionActive } from "./manager-guard.js";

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

export function updateManagerSessionUI() {
  showMgrSessionChip(0);
  const btn = document.getElementById("btnManagerSession");
  if (!btn) return;
  if (isStaffCloudAccount()) {
    btn.style.display = "none";
    return;
  }
  btn.style.display = "flex";
  const tEl = document.getElementById("lblMgrSessionTitle");
  const sEl = document.getElementById("lblMgrSessionSub");
  if (isAuthenticatedCloudManager()) {
    btn.className = "nav-dd-item dd-item-highlight admin-only-ui";
    if (tEl) tEl.textContent = "👑 Toàn quyền Quản lý (Đang mở)";
    if (sEl) sEl.textContent = "Đã đăng nhập tài khoản Quản lý — mọi chức năng đều mở sẵn";
  } else if (isStaffProtected() && isManagerSessionActive()) {
    const minsLeft = Math.max(1, Math.ceil((managerSessionUntil - Date.now()) / 60000));
    showMgrSessionChip(minsLeft);
    btn.className = "nav-dd-item dd-item-highlight admin-only-ui";
    if (tEl) tEl.textContent = `🔓 Quyền QL (${minsLeft}p) • Bấm để khóa`;
    if (sEl) sEl.textContent = "Đang mở khóa tất cả các phần bảo vệ (chế độ Offline)";
  } else if (isStaffProtected()) {
    btn.className = "nav-dd-item admin-only-ui";
    if (tEl) tEl.textContent = "🔑 Mở khóa QL (15 phút)";
    if (sEl) sEl.textContent = "Nhập Mật khẩu Quản lý 1 lần để mở khóa tất cả mục bảo vệ";
  } else {
    btn.className = "nav-dd-item admin-only-ui";
    if (tEl) tEl.textContent = "🔓 Đặt Mật khẩu Quản lý (Offline)";
    if (sEl) sEl.textContent = "Bảo vệ nhân sự & cấu hình khi không đăng nhập Cloud";
  }
}
