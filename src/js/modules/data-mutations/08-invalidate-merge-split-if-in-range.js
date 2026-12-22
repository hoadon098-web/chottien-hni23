// V22.1: tách từ 08-debt-split-month-cfg.js để các module không còn vòng phụ thuộc (bỏ cổng core/ports.js).
// Gồm: fallbackCopyText, requestEditAutoDebt, freezeAutoDebtMerge, getDebtMergeCarriedMap, invalidateMergeSplitIfInRange
import { requireStaffPwForCloud } from "../cloud-sync/04-cloud-profile-file.js";
import { getMonthKey } from "../core/01-core-dialogs-state.js";
import { calcDay, ensureMonth, isDayLocked } from "../core/02-month-day-calc.js";
import { isStaffCloudAccount } from "../core/session-role.js";
import { uiConfirm, uiPrompt } from "../core/ui-dialogs.js";
import { showQuickToast } from "../core/ui-toast.js";
import { parseStrictIntIndex } from "../pure/day-staff.js";
import { blockIfStaffCloudAccount } from "../undo-auth-admin/07-act-as-staff.js";
import { parseCalcDisplayToRaw } from "./05-money-calc-input.js";

/** @param {string} text */
export async function fallbackCopyText(text) {
  const ta = document.createElement("textarea");
  ta.value = text;
  ta.style.position = "fixed";
  ta.style.opacity = "0";
  document.body.appendChild(ta);
  ta.select();
  try {
    document.execCommand("copy");
    showQuickToast("📋 Đã copy vào bộ nhớ tạm.");
  } catch {
    (await uiPrompt("Copy nội dung bên dưới:", text));
  }
  document.body.removeChild(ta);
}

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
// ngày đang TỰ ĐỘNG gộp công nợ vào phiếu nộp -> khi QL sửa chia tờ / khóa sổ thì chốt cứng "on" để phiếu không đổi kiểu.
/** @param {HniDay} dRec @param {HniDayCalc} c */
export function freezeAutoDebtMerge(dRec, c) {
  if (dRec && c && c.debtMerged && dRec.debtMerge !== "on" && dRec.debtMerge !== "off") dRec.debtMerge = "on";
}
// ngày nào đã được GỘP vào phiếu nộp của ngày sau (để không cộng 2 lần tiền nộp trong tổng tháng).
/** @param {(dayNum?: number, optCtx?: HniMonthCtx) => HniDayCalc} [calcFn] */
export function getDebtMergeCarriedMap(calcFn) {
  /** @type {Record<string, unknown>} */
  const out = {};
  const fn = typeof calcFn === "function" ? calcFn : calcDay;
  for (let i = 1; i <= 31; i++) {
    const c = fn(i);
    if (!c || !c.meta || !c.meta.valid || !c.debtMerged) continue;
    (c.debtChainAll || c.debtChainDays || []).forEach(pd => { if (pd !== i) out[pd] = i; });
  }
  return out;
}
/** @param {HniMonth | number} mOrDay @param {number} [dayOpt] */
export function invalidateMergeSplitIfInRange(mOrDay, dayOpt) {
  let dayNum = Number(dayOpt);
  /** @type {HniMonth | null} */
  let m = null;
  if (typeof mOrDay === "number" || dayOpt === undefined) {
    dayNum = Number(mOrDay);
    m = ensureMonth();
  } else {
    m = mOrDay;
  }
  if (!m || typeof m !== "object" || !Number.isFinite(dayNum)) return false;
  if (m.mergeSplitBM == null && m.mergeSplitDV == null) return false;
  const f = Number(m.mergeFrom) || 1;
  const t = Number(m.mergeTo) || 1;
  const lo = Math.min(f, t), hi = Math.max(f, t);
  if (dayNum < lo || dayNum > hi) return false;
  m.mergeSplitBM = null;
  m.mergeSplitDV = null;
  return true;
}
