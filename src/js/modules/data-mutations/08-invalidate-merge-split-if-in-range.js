// V22.1: tách từ 08-debt-split-month-cfg.js để các module không còn vòng phụ thuộc (bỏ cổng core/ports.js).
// Gồm: fallbackCopyText, requestEditAutoDebt, freezeAutoDebtMerge, getDebtMergeCarriedMap, invalidateMergeSplitIfInRange
import { requireStaffPwForCloud } from "../core/cloud-action-pw.js";
import { getMonthKey } from "../core/01-core-dialogs-state.js";
import { isDayLocked } from "../core/02-month-day-calc.js";
import { isStaffCloudAccount } from "../core/session-role.js";
import { uiConfirm } from "../core/ui-dialogs.js";
import { parseStrictIntIndex } from "../pure/day-staff.js";
import { blockIfStaffCloudAccount } from "../core/manager-guard.js";
import { parseCalcDisplayToRaw } from "../core/active-input.js";


/** @param {number} day @param {string} field @param {HTMLElement} el */
export async function requestEditAutoDebt(day, field, el) {
  const dayN = parseStrictIntIndex(day);
  if (!el || !Number.isInteger(dayN) || dayN < 1 || dayN > 31) return;
  if (field !== "n1_erp" && field !== "n1_dv" && field !== "n2_erp" && field !== "n2_dv") return;
  if (isDayLocked(dayN)) return;
  if (isStaffCloudAccount()) { el.blur(); blockIfStaffCloudAccount("Chỉnh sửa công nợ N-1 / N-2"); return; }
  if (!el.readOnly) return;
  const targetMk = getMonthKey();
  if (!(await uiConfirm("Dữ liệu này được lấy tự động bạn có muốn sửa"))) {
    el.blur();
    return;
  }
  if (getMonthKey() !== targetMk || isDayLocked(dayN) || isStaffCloudAccount()) {
    el.blur();
    return;
  }
  /** @type {Record<string, string>} */
  const labels = { n1_erp: "N-1 ERP", n1_dv: "N-1 DV 098", n2_erp: "N-2 ERP", n2_dv: "N-2 DV 098" };
  requireStaffPwForCloud(`Sửa tay công nợ tự động ${labels[field]} (Ngày ${dayN})`, () => {
    if (getMonthKey() !== targetMk || isDayLocked(dayN) || isStaffCloudAccount()) return;
    if (el.isConnected === false) return;
    el.readOnly = false;
    el.dataset.debtAuto = "0";
    const rawNum = (el.dataset.raw !== undefined && el.dataset.raw !== "")
      ? (Math.round(Number(el.dataset.raw)) || 0)
      : parseCalcDisplayToRaw(el.value);
    el.dataset.raw = String(rawNum);
    el.dataset.prevVal = String(rawNum);
    el.value = rawNum === 0 ? "" : String(rawNum);
    el.focus();
    if (rawNum !== 0) el.select();
  });
}
