// Phần 2 của 07-act-as-staff.js (V22.0: tách để mỗi file dưới 450 dòng code). File này chỉ import từ file gốc, file gốc không import ngược lại.
import { ensureMonth } from "../core/02-month-day-calc.js";
import { setHtml } from "../core/safe-html.js";
import { isStaffCloudAccount } from "../core/session-role.js";
import { escXml } from "../core/ui-toast.js";
import { isStaffProtected } from "../print-export-storage/06-is-staff-protected.js";
import { currentMonth, currentYear } from "../state/core.js";
import { managerSessionUntil } from "../state/undo-auth-admin.js";
import { showMgrSessionChip } from "./02-display-login-name.js";
import { isAuthenticatedCloudManager } from "./06-staff-code-unlock-p2.js";
import { blockIfStaffCloudAccount, isManagerSessionActive } from "./07-act-as-staff.js";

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
export function openDayLogModal(dayNum) {
  if (blockIfStaffCloudAccount("Xem nhật ký thao tác ngày")) return;
  const m = ensureMonth();
  const d = m.days[dayNum];
  const logs = (d && Array.isArray(d.dayLog)) ? [...d.dayLog].reverse() : [];
  const ttl = document.getElementById("dayLogTitle");
  if (ttl) ttl.textContent = `🕒 NHẬT KÝ THAO TÁC — NGÀY ${String(dayNum).padStart(2, "0")}/${String(currentMonth).padStart(2, "0")}/${currentYear}`;
  const box = document.getElementById("dayLogContent");
  if (box) {
    if (!logs.length) {
      setHtml(box, `<div style="padding:20px; text-align:center; color:var(--muted);">Chưa ghi nhận thao tác đặc biệt nào trong ngày này.</div>`);
    } else {
      setHtml(box, logs.map(item => `
        <div class="daylog-item">
          <span class="daylog-time">${escXml(item.time || "")}</span>
          <span class="daylog-who">[${escXml(item.who || "Máy quầy")}]</span>
          <span style="color:#0f172a; font-weight:500;">${escXml(item.msg || "")}</span>
        </div>
      `).join(""));
    }
  }
  document.getElementById("dayLogModal").classList.add("open");
}
export function closeDayLogModal() {
  document.getElementById("dayLogModal").classList.remove("open");
}
