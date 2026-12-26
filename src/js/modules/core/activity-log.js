// V24.3: nhật ký thao tác của từng ngày.
import { isManagerActingAsStaff } from "./session-role.js";
import { cloudUser, managerActAsStaffSlot } from "../state/session.js";
import { ensureMonth } from "./02-month-day-calc.js";
import { getCloudNowMs } from "./cloud-clock.js";
import { DAY_LOG_MAX } from "../pure/app-constants.js";
import { getDayStaffName } from "../pure/day-staff.js";


/** @param {number} dayNum @param {string} msg @param {HniMonth} [monthObj] tháng khác tháng đang mở */
export function addDayActivityLog(dayNum, msg, monthObj) {
  const m = monthObj || ensureMonth();
  const d = m.days[dayNum];
  if (!d) return;
  if (!Array.isArray(d.dayLog)) d.dayLog = [];
  const nowMs = getCloudNowMs();
  const timeStr = new Date(nowMs).toLocaleTimeString("vi-VN", { timeZone: "Asia/Ho_Chi_Minh", hour: "2-digit", minute: "2-digit", second: "2-digit" });
  const who = (cloudUser && cloudUser.email) ? cloudUser.email.split("@")[0] : "Máy quầy";
  const actAsPrefix = (isManagerActingAsStaff()) ? `[QL làm thay ${getDayStaffName(m, dayNum, managerActAsStaffSlot)}] ` : "";
  d.dayLog.push({ ts: nowMs, time: timeStr, who, msg: actAsPrefix + String(msg || "") });
  if (d.dayLog.length > DAY_LOG_MAX) d.dayLog = d.dayLog.slice(-DAY_LOG_MAX);
}
