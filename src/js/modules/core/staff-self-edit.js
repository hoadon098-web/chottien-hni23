// V22.1: tách từ 06-staff-code-unlock.js để các module không còn vòng phụ thuộc (bỏ cổng core/ports.js).
// Gồm: getActiveStaffSelfEditIdx, isStaffSelfEditActiveFor, getStaffWriterSlots
import { isValidMonthKey } from "../pure/data-sanitize.js";
import { getEffectiveStaffForDay } from "../pure/day-staff.js";
import { doesStaffMatchErpToken } from "../pure/erp-hash.js";
import { currentTab, db } from "../state/core.js";
import { cloudStaffPinnedSlot, managerActAsStaffSlot, staffSelfEditCtx } from "../state/undo-auth-admin.js";
import { ensureMonth } from "./02-month-day-calc.js";
import { readStaffPendingSlots } from "./diag.js";
import { isManagerActingAsStaff, isPinnedPersonalStaffAccount, isStaffCloudAccount } from "./session-role.js";

/** @param {string | number} [optMk] @param {number} [optDayNum] */
export function getActiveStaffSelfEditIdx(optMk, optDayNum) {
  if (!isStaffCloudAccount()) return -1;
  if (isManagerActingAsStaff()) return managerActAsStaffSlot;
  if (isPinnedPersonalStaffAccount()) return cloudStaffPinnedSlot;
  // Không tự khôi phục mã NV của phiên trước (máy & tài khoản dùng chung) — mỗi lần mở app phải nhập lại
  const code = String(staffSelfEditCtx.erpCode || "").trim().toLowerCase();
  if (!code) return -1;
  const m = (optMk && isValidMonthKey(optMk) && db[optMk]) ? db[optMk] : ensureMonth();
  if (!m || !Array.isArray(m.staff)) return -1;
  const effDay = (typeof optDayNum === "number" && optDayNum >= 1 && optDayNum <= 31)
    ? optDayNum
    : ((currentTab && currentTab.startsWith("day-")) ? Number(currentTab.replace("day-", "")) : 0);
  for (let i = 0; i < 9; i++) {
    const st = (effDay >= 1 && effDay <= 31) ? getEffectiveStaffForDay(m, effDay, i) : m.staff[i];
    if (doesStaffMatchErpToken(st, code)) return i;
  }
  return -1;
}

/** @param {number | undefined} sIdx */
export function isStaffSelfEditActiveFor(sIdx) {
  return isStaffCloudAccount() && getActiveStaffSelfEditIdx() === Number(sIdx);
}
/** @param {string | number} mk @param {number | string} dk */
export function getStaffWriterSlots(mk, dk) {
  const o = readStaffPendingSlots();
  const out = Array.isArray(o[`${mk}/${dk}`]) ? o[`${mk}/${dk}`].slice() : [];
  const cur = getActiveStaffSelfEditIdx(mk, Number(dk));
  if (cur >= 0 && !out.includes(cur)) out.push(cur);
  if (Number.isInteger(cloudStaffPinnedSlot) && cloudStaffPinnedSlot >= 0 && cloudStaffPinnedSlot <= 8) {
    return out.filter((/** @type {string} */ s) => s === cloudStaffPinnedSlot);
  }
  return out;
}
