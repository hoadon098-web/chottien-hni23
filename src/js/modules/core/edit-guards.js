// V24.4: ô nào đang khóa, vì sao nhân viên chưa sửa được (chỉ đọc trạng thái).
import { getMonthKey } from "./01-core-dialogs-state.js";
import { lsGet, lsRemove, swallow } from "./diag.js";
import { isStaffCloudAccount, isManagerActingAsStaff } from "./session-role.js";
import { REPORT_LOCK_STORAGE_KEY } from "../pure/app-keys.js";
import { currentTab, db, currentYear, currentMonth } from "../state/core.js";
import { reportUnlockTagMem } from "../state/session.js";
import { isDayLocked } from "./02-month-day-calc.js";
import { getStaffDayEditRestriction } from "./staff-day-window.js";
import { getActiveStaffSelfEditIdx } from "./staff-self-edit.js";
import { safeStorageSet } from "./cloud-config.js";
import { emitSignal } from "./signals.js";

export function reportUnlockTag() { return `${getMonthKey()}|${currentTab}`; }

export function isEffectiveReportRowsLocked() {
  if (isStaffCloudAccount()) return true;
  return reportUnlockTagMem !== reportUnlockTag();
}

export function isReportRowsLocked() {
  try { return lsGet(REPORT_LOCK_STORAGE_KEY) === "1"; }
  catch { return false; }
}

/** @param {number} dayNum @param {number} slot */
export function isStaffSlotSoftLocked(dayNum, slot) {
  if (!isStaffCloudAccount() || isDayLocked(dayNum)) return false;
  const s = Number(slot);
  if (!Number.isInteger(s) || s < 0 || s > 8) return false;
  const d = (typeof db === "object" && db) ? db[getMonthKey()]?.days?.[dayNum] : null;
  const cf = (d && Array.isArray(d.staffConfirms)) ? d.staffConfirms[s] : null;
  return !!(cf && cf.ts);
}

/** @param {number} dayNum @param {number} [optSlot] */
export function getStaffEditBlockReason(dayNum, optSlot) {
  if (!isStaffCloudAccount()) return null;
  if (isDayLocked(dayNum)) {
    return { code: "day_locked", msg: `🔒 Ngày ${dayNum} đã khóa sổ — chỉ xem.` };
  }
  const activeSlot = getActiveStaffSelfEditIdx(getMonthKey(), dayNum);
  if (activeSlot < 0) {
    return { code: "unverified", msg: "🔑 Vui lòng xác nhận Mã nhân viên trước khi chỉnh sửa." };
  }
  if (optSlot !== undefined && optSlot !== null && Number(optSlot) !== activeSlot) {
    return { code: "wrong_slot", msg: "🔒 Bạn chỉ được chỉnh sửa số liệu ở cột của chính mình!" };
  }
  if (!(isManagerActingAsStaff())) {
    const dr = getStaffDayEditRestriction(currentYear, currentMonth, dayNum);
    if (!dr.allowed) {
      return { code: dr.code, msg: "🔒 " + dr.msg };
    }
  }
  if (isStaffSlotSoftLocked(dayNum, activeSlot)) {
    return { code: "confirmed_soft_lock", msg: "✅ Bạn đã xác nhận chốt tiền ngày này — bấm [✏️ Mở sửa lại] ở thanh trạng thái nếu cần chỉnh sửa." };
  }
  return null;
}

/** @param {boolean} flag @param {boolean} skipSync */
export function setReportRowsLocked(flag, skipSync) {
  try {
    if (flag) safeStorageSet(REPORT_LOCK_STORAGE_KEY, "1");
    else lsRemove(REPORT_LOCK_STORAGE_KEY);
  } catch (e) { swallow(e, "07-act-as-staff:349"); }
  if (!skipSync) emitSignal("localChanged");
}
