// V28.2: quy tắc chung khi mở ngày đã khóa sổ (nút Mở khóa và nút Đối soát cùng dùng).
import { getCloudNowMs } from "./cloud-clock.js";
import { isRegionManager } from "./manager-guard.js";
import { STAFF_DAY_CUTOFF_HOUR_VN } from "./staff-day-window.js";
import { vnDateParts } from "../pure/format-vn.js";
import { currentMonth, currentYear } from "../state/core.js";
import { cloudUser } from "../state/session.js";

/** Ngày đã qua mốc tự khóa sổ (23h giờ VN) chưa. @param {string} mk @param {number} dayN */
export function isPastDayCutoff(mk, dayN) {
  return getCloudNowMs() >= Date.UTC(Number(mk.slice(0, 4)), Number(mk.slice(5, 7)) - 1, dayN, STAFF_DAY_CUTOFF_HOUR_VN - 7);
}

/** Ngày khóa sổ quá 3 ngày chỉ Admin được mở. @param {number} dayN */
export function isLockedDayAdminOnly(dayN) {
  if (!cloudUser || !cloudUser.email || isRegionManager()) return false;
  const vnNow = vnDateParts(getCloudNowMs());
  const ageDays = Math.round((Date.UTC(vnNow.year, vnNow.month - 1, vnNow.day) - Date.UTC(currentYear, currentMonth - 1, dayN)) / 86400000);
  return ageDays > 3;
}
