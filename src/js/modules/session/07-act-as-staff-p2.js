// Phần 2 của 07-act-as-staff.js (V22.0: tách để mỗi file dưới 450 dòng code). File này chỉ import từ file gốc, file gốc không import ngược lại.
import { isStaffCloudAccount } from "../core/session-role.js";
import { isStaffProtected } from "../app-lock/06-is-staff-protected.js";
import { managerSessionUntil } from "../state/session.js";
import { showMgrSessionChip } from "./02-manager-emails.js";
import { isAuthenticatedCloudManager, isManagerSessionActive } from "../core/manager-guard.js";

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
