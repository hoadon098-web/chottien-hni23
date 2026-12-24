// V25.4: tách từ 04-cloud-profile-file.js (file đó đã chuyển sang khối tải lười); nhãn vai trò hiện trên ô trạng thái Cloud nên ở khối chính.
import { db } from "../state/core.js";
import { escXml } from "../core/ui-toast.js";
import { getActiveStaffSelfEditIdx } from "../core/staff-self-edit.js";
import { getMonthKey } from "../core/01-core-dialogs-state.js";
import { isManagerActingAsStaff, isStaffCloudAccount } from "../core/session-role.js";
import { isRegionManager } from "../core/manager-guard.js";

// Ô trạng thái Cloud — chấm nhấp nháy theo trạng thái thật: XANH = online đã đồng bộ • VÀNG = đang chờ / đang gửi • ĐỎ = mất kết nối
export function getCloudRoleTagHtml() {
  const isStaffRole = isStaffCloudAccount();
  const idx = isStaffRole ? getActiveStaffSelfEditIdx() : -1;
  const nm = (idx >= 0 && db[getMonthKey()]?.staff?.[idx]?.name) ? db[getMonthKey()].staff[idx].name : "";
  return isManagerActingAsStaff() ? `QL làm thay: ${escXml(nm || "NV")}` : (isStaffRole ? `NV: ${escXml(nm || "Quầy")}` : (isRegionManager() ? "Admin" : "Quản lý"));
}
