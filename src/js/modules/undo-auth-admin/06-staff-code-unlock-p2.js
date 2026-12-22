// Phần 2 của 06-staff-code-unlock.js (V22.0: tách để mỗi file dưới 450 dòng code). File này chỉ import từ file gốc, file gốc không import ngược lại.
import { getSavedCloudConfig } from "../core/cloud-config.js";
import { getCloudRole } from "../core/session-role.js";
import { uiAlert } from "../core/ui-dialogs.js";
import { cloudUser } from "../state/cloud-sync.js";
import { cloudServerRole } from "../state/undo-auth-admin.js";

export function isAuthenticatedCloudManager() {
  const r = getCloudRole();
  return !!(cloudUser && cloudUser.email && (r === "manager" || r === "region"));
}
// Admin = mọi quyền Quản lý + cấu hình / phân quyền / tải về / chuyển cửa hàng
export function isRegionManager() {
  return !!(cloudUser && cloudUser.email && cloudServerRole === "region");
}
/** @param {string} actionLabel @param {{ allowSignedOut: boolean }} [opts] */
export function blockIfNotRegion(actionLabel, opts) {
  const allowSignedOut = !!(opts && opts.allowSignedOut);
  if (isRegionManager()) return false;
  if (allowSignedOut && !(cloudUser && cloudUser.email) && !getSavedCloudConfig()) return false; // chỉ máy CHƯA có cấu hình mới được nạp khi chưa đăng nhập // máy mới chưa đăng nhập: vẫn được nạp cấu hình để đăng nhập
  uiAlert(
    `🚫 Chỉ tài khoản ADMIN mới được:\n• ${actionLabel}\n\n` +
    (cloudUser && cloudUser.email ? `Tài khoản đang đăng nhập (${cloudUser.email}) là ${getCloudRole() === "staff" ? "Nhân viên quầy" : "Quản lý cửa hàng"}.` : "Hãy đăng nhập Firebase Cloud bằng tài khoản Admin.")
  );
  return true;
}
