// V22.1: tách từ 02-roles-login-session.js, 06-staff-code-unlock.js, 07-act-as-staff.js để các module không còn vòng phụ thuộc (bỏ cổng core/ports.js).
// Gồm: getCloudRole, isPinnedPersonalStaffAccount, isStaffAccountWithoutSlot, isRealStaffAccount, isStaffCloudAccount, isManagerActingAsStaff, shouldStoreStaffView
import { lsGet } from "./diag.js";
import { CLOUD_VERIFIED_UID_KEY } from "../pure/app-keys.js";
import { cloudServerRole, cloudStaffPinnedSlot, cloudStaffPinnedSlotKnown, cloudUser, managerActAsStaffSlot, managerPreviewStaffMode } from "../state/session.js";

export function getCloudRole() {
  if (!cloudUser || !cloudUser.email) return "local";
  if (cloudServerRole === "region" || cloudServerRole === "manager" || cloudServerRole === "staff") return cloudServerRole;
  // không đọc được quyền (mạng lỗi / chưa cấp quyền) -> coi là Nhân viên (quyền thấp nhất), KHÔNG đoán theo danh sách Email cũ
  return "staff";
}

export function isPinnedPersonalStaffAccount() {
  return !managerPreviewStaffMode
    && !(isManagerActingAsStaff())
    && isRealStaffAccount()
    && Number.isInteger(cloudStaffPinnedSlot)
    && cloudStaffPinnedSlot >= 0
    && cloudStaffPinnedSlot <= 8;
}

// TK Nhân viên thật, đã đọc được staffSlots nhưng chưa có cột nào (Rules không cho đọc/ghi cột NV).
export function isStaffAccountWithoutSlot() {
  return !managerPreviewStaffMode
    && !(isManagerActingAsStaff())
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

/**
 * Số lưu xuống máy có phải bỏ phần Quản lý (ghi chú ngày, Hóa đơn 098, mã ERP...) không. V30.2: mỗi lần mở app, trước khi máy chủ
 * trả lời quyền, Quản lý cũng tạm bị coi là nhân viên. Lưu đúng lúc đó thì máy mất các phần này, lần mở sau app tưởng Quản lý vừa xóa.
 * Tài khoản đã được xác nhận là Quản lý trên máy này thì vẫn lưu đủ.
 */
export function shouldStoreStaffView() {
  if (!cloudUser || !cloudUser.email || cloudServerRole === "manager" || cloudServerRole === "region") return false;
  if (cloudServerRole === "staff") return true;
  try {
    const seen = JSON.parse(lsGet(CLOUD_VERIFIED_UID_KEY) || "null"); // xem setStoredCloudVerifiedUid (cloud-login-memo.js)
    return !(seen && seen.uid === cloudUser.uid && (seen.role === "manager" || seen.role === "region"));
  } catch { return true; }
}
