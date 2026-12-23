// V24.3: kiểm tra quyền Quản lý / Admin và chặn thao tác không đủ quyền — nhóm nào cũng dùng (tách từ 06-staff-code-unlock.js, 07-act-as-staff.js).
import { getSavedCloudConfig } from "./cloud-config.js";
import { getCloudRole, isManagerActingAsStaff, isRealStaffAccount, isStaffCloudAccount } from "./session-role.js";
import { uiAlert } from "./ui-dialogs.js";
import { cloudServerRole, cloudUser, managerPreviewStaffMode, managerSessionUntil } from "../state/session.js";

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

/** @param {string} actionLabel */
export function blockIfStaffCloudAccount(actionLabel) {
  if (!isStaffCloudAccount()) return false;
  if (isManagerActingAsStaff()) {
    uiAlert(
      `👤 Bạn đang ở chế độ «Làm thay nhân viên» — chưa thể thực hiện thao tác Quản lý:\n` +
      `• ${actionLabel}\n\n` +
      `Hãy bấm nút [↩ Thoát làm thay] ở thanh trên cùng để quay về giao diện Quản lý.`
    );
    return true;
  }
  if (typeof managerPreviewStaffMode !== "undefined" && managerPreviewStaffMode) {
    uiAlert(
      `👁️ Bạn đang ở chế độ «Xem thử giao diện Nhân viên» — chưa thể thực hiện thao tác Quản lý:\n` +
      `• ${actionLabel}\n\n` +
      `Hãy bấm nút [↩ Thoát xem thử] ở thanh trên cùng để quay về giao diện Quản lý.`
    );
    return true;
  }
  uiAlert(
    `🚫 Tài khoản Nhân viên quầy (${cloudUser ? cloudUser.email : ""}) không có quyền thực hiện:\n` +
    `• ${actionLabel}\n\n` +
    `Vui lòng đăng nhập bằng tài khoản Firebase Quản lý để thực hiện thao tác này.`
  );
  return true;
}

export function isManagerSessionActive() {
  return managerSessionUntil > Date.now();
}

export function hasFullManagerPrivilege() {
  if (isRealStaffAccount()) return false;
  return isAuthenticatedCloudManager() || isManagerSessionActive();
}
