// V22.1: tách từ 02-roles-login-session.js, 06-staff-code-unlock.js, 07-act-as-staff.js để các module không còn vòng phụ thuộc (bỏ cổng core/ports.js).
// Gồm: getCloudRole, isPinnedPersonalStaffAccount, isStaffAccountWithoutSlot, isRealStaffAccount, isStaffCloudAccount, isManagerActingAsStaff
import { cloudUser } from "../state/cloud-sync.js";
import { cloudServerRole, cloudStaffPinnedSlot, cloudStaffPinnedSlotKnown, managerActAsStaffSlot, managerPreviewStaffMode } from "../state/undo-auth-admin.js";

export function getCloudRole() {
  if (!cloudUser || !cloudUser.email) return "local";
  if (cloudServerRole === "region" || cloudServerRole === "manager" || cloudServerRole === "staff") return cloudServerRole;
  // không đọc được quyền (mạng lỗi / chưa cấp quyền) -> coi là Nhân viên (quyền thấp nhất), KHÔNG đoán theo danh sách Email cũ
  return "staff";
}

export function isPinnedPersonalStaffAccount() {
  return !managerPreviewStaffMode
    && !(typeof isManagerActingAsStaff === "function" && isManagerActingAsStaff())
    && isRealStaffAccount()
    && Number.isInteger(cloudStaffPinnedSlot)
    && cloudStaffPinnedSlot >= 0
    && cloudStaffPinnedSlot <= 8;
}

// TK Nhân viên thật, đã đọc được staffSlots nhưng chưa có cột nào (Rules không cho đọc/ghi cột NV).
export function isStaffAccountWithoutSlot() {
  return !managerPreviewStaffMode
    && !(typeof isManagerActingAsStaff === "function" && isManagerActingAsStaff())
    && isRealStaffAccount()
    && cloudStaffPinnedSlotKnown
    && cloudStaffPinnedSlot === null;
}

export function isRealStaffAccount() {
  return getCloudRole() === "staff";
}

export function isStaffCloudAccount() {
  return isRealStaffAccount() || (managerPreviewStaffMode && !isRealStaffAccount()) || (managerActAsStaffSlot >= 0 && !isRealStaffAccount());
}

// ==================== QUẢN LÝ "LÀM VIỆC THAY NV" (giao diện NV thật — số liệu LƯU & ĐỒNG BỘ thật) ====================
export function isManagerActingAsStaff() { return managerActAsStaffSlot >= 0 && !isRealStaffAccount(); }
