// V24.3: nhân viên được sửa ngày nào, tới mấy giờ (khớp Firebase Rules).
import { getCloudNowMs } from "./cloud-clock.js";

// V19.0: giờ (VN) tự khóa sửa ngày hôm nay với tài khoản Nhân viên — phải khớp Rules (82800000 ms = 23h).
export const STAFF_DAY_CUTOFF_HOUR_VN = 23;

/**
 * @param {number} year
 * @param {number} month
 * @param {number} dayNum
 * @param {Date} [refDate]
 */
export function getStaffDayEditRestriction(year, month, dayNum, refDate) {
  const y = Number(year), mo = Number(month), dy = Number(dayNum);
  if (!Number.isInteger(y) || !Number.isInteger(mo) || !Number.isInteger(dy) || mo < 1 || mo > 12 || dy < 1 || dy > 31) {
    return { allowed: false, code: "invalid", msg: "Ngày không hợp lệ." };
  }
  // so theo NGÀY GIỜ VIỆT NAM (UTC+7), không theo múi giờ cài trên máy — điện thoại để sai múi giờ
  // (VD UTC) trước đây chặn NV sửa ngày hôm nay từ 0h–7h sáng hoặc cho sửa nhầm ngày.
  const target = new Date(Date.UTC(y, mo - 1, dy));
  if (target.getUTCFullYear() !== y || target.getUTCMonth() !== (mo - 1) || target.getUTCDate() !== dy) {
    return { allowed: false, code: "invalid", msg: "Ngày không tồn tại trong tháng." };
  }
  const baseNow = refDate
    ? new Date(refDate)
    : new Date(getCloudNowMs());
  const baseMs = Number.isFinite(baseNow.getTime()) ? baseNow.getTime() : getCloudNowMs();
  const vnNow = new Date(baseMs + 7 * 3600000);
  const todayVnMidnight = Date.UTC(vnNow.getUTCFullYear(), vnNow.getUTCMonth(), vnNow.getUTCDate());
  const diffDays = Math.round((todayVnMidnight - target.getTime()) / 86400000);
  if (diffDays < 0) {
    return { allowed: false, code: "future", msg: "Ngày tương lai — tài khoản Nhân viên chỉ xem, không thể nhập số liệu trước ngày." };
  }
  if (diffDays > 0) {
    return { allowed: false, code: "past_too_old", msg: "Ngày đã qua — tài khoản Nhân viên chỉ được chỉnh sửa ngày hôm nay, trước " + STAFF_DAY_CUTOFF_HOUR_VN + "h (giờ Việt Nam)." };
  }
  // V19.0: tự khóa sửa ngày hôm nay từ 23h giờ VN (Rules Firebase chặn cùng mốc: (now + 7h) % 1 ngày < 23h).
  if (vnNow.getUTCHours() >= STAFF_DAY_CUTOFF_HOUR_VN) {
    return { allowed: false, code: "after_cutoff", msg: "Đã quá " + STAFF_DAY_CUTOFF_HOUR_VN + "h — ngày hôm nay đã tự khóa sửa. Cần sửa thì nhờ Quản lý." };
  }
  return { allowed: true, code: "", msg: "" };
}
