// V24.4: nhân viên nào có số trong ngày, đã xác nhận chốt / nhận tiền chưa (chỉ đọc).
import { getMonthKey } from "./01-core-dialogs-state.js";
import { ensureMonth, calcDay } from "./02-month-day-calc.js";
import { isStaffCloudAccount } from "./session-role.js";
import { getActiveStaffSelfEditIdx } from "./staff-self-edit.js";
import { BM_ROWS, DV_ROWS } from "../pure/app-constants.js";
import { hasOwn } from "../pure/data-sanitize.js";
import { parseStrictIntIndex, getDayStaffName } from "../pure/day-staff.js";
import { isConfiguredSlot } from "../pure/report-text.js";

/** @param {number} dayNum @param {number} sIdx */
export function hasStaffDayData(dayNum, sIdx) {
  const dN = parseStrictIntIndex(dayNum), sN = parseStrictIntIndex(sIdx);
  if (!Number.isInteger(dN) || dN < 1 || dN > 31 || !Number.isInteger(sN) || sN < 0 || sN > 8) return false;
  const m = ensureMonth();
  const d = (m && m.days && hasOwn(m.days, String(dN))) ? m.days[dN] : null;
  if (!d || typeof d !== "object") return false;
  for (const r of [...BM_ROWS, ...DV_ROWS]) {
    if (Math.round(Number(d.vals?.[r.key]?.[sN]) || 0) !== 0) return true;
  }
  const denoms = Array.isArray(d.staffDenoms?.[sN]) ? d.staffDenoms[sN] : [];
  for (let k = 0; k < denoms.length; k++) {
    if ((Number(denoms[k]) || 0) !== 0) return true;
  }
  if (Array.isArray(d.cardItems) && d.cardItems.some(it => it && it.staffIdx === sN)) {
    return true;
  }
  if (Array.isArray(d.staffNotes) && String(d.staffNotes[sN] || "").trim() !== "") {
    return true;
  }
  if (d.dayStaffOverrides && hasOwn(d.dayStaffOverrides, String(sN)) && d.dayStaffOverrides[String(sN)] && d.dayStaffOverrides[String(sN)].name) {
    return true;
  }
  return false;
}

/** @param {number} dayNum */
export function getVisibleStaffIndices(dayNum) {
  const m = ensureMonth();
  // Tài khoản NV quầy CHỈ thấy cột của chính mình (sau khi nhập đúng Mã NV); chưa xác nhận Mã NV -> không thấy cột nào
  if (isStaffCloudAccount()) {
    const me = getActiveStaffSelfEditIdx(getMonthKey(), dayNum);
    return me >= 0 ? [me] : [];
  }
  const indices = [0, 1, 2, 3, 4, 5];
  for (let s = 6; s < 9; s++) {
    if (hasStaffDayData(dayNum, s) || isConfiguredSlot(m.staff[s])) {
      indices.push(s);
    }
  }
  return indices;
}

/** @param {number} dayNum @param {HniMonthCtx} [ctx] tháng khác tháng đang mở */
export function getHandoverActiveStaffIndices(dayNum, ctx) {
  const m = (ctx && ctx.m) || ensureMonth();
  const d = m.days[dayNum];
  const c = calcDay(dayNum, ctx);
  const active = [];
  for (let s = 0; s < 9; s++) {
    const bm = Math.round(Number(c.bmCash[s]) || 0);
    const dv = Math.round(Number(c.dvCash[s]) || 0);
    const nop = Math.round(Number(c.staffNop[s]) || 0);
    const hasAnyVal = [...BM_ROWS, ...DV_ROWS].some(r => Math.round(Number(d.vals[r.key]?.[s]) || 0) !== 0);
    const hasDenom = (d.staffDenoms?.[s] || []).some(cnt => (Number(cnt) || 0) > 0);
    if (bm === 0 && dv === 0 && nop === 0 && !hasAnyVal && !hasDenom) continue;
    active.push(s);
  }
  return active;
}

/** @param {HniDayCalc} c @param {number} slot */
export function getStaffConfirmSig(c, slot) {
  return `${Math.round(Number(c.staffChot[slot]) || 0)}|${Math.round(Number(c.staffNop[slot]) || 0)}`;
}

/** @param {number} dayNum @param {HniMonthCtx} [ctx] */
export function getMgrReceiptSig(dayNum, ctx) {
  const dN = parseStrictIntIndex(dayNum);
  if (!Number.isInteger(dN) || dN < 1 || dN > 31) return "";
  const c = calcDay(dN, ctx);
  return getHandoverActiveStaffIndices(dN, ctx).map(s => `${s}:${getStaffConfirmSig(c, s)}`).join(",");
}
/** V25.1: khóa lại mà số đã khác lúc nhận tiền thì bỏ mốc "đã nhận tiền" cũ, để không báo nhầm là đã nhận đủ số mới.
 * @param {HniDay} d @param {number} dayNum @param {HniMonthCtx} [ctx] @returns {string} giờ nhận tiền cũ đã bỏ ("" nếu không đổi) */
export function dropStaleMgrReceipt(d, dayNum, ctx) {
  const rc = d && d.mgrReceipt;
  if (!rc || !rc.ts || !rc.sig || rc.sig === getMgrReceiptSig(dayNum, ctx)) return "";
  d.mgrReceipt = null;
  return rc.time || "trước đó";
}

/** @param {number} dayNum */
export function getMgrReceiptStatus(dayNum) {
  const dN = parseStrictIntIndex(dayNum);
  const m = ensureMonth();
  if (!Number.isInteger(dN) || dN < 1 || dN > 31) {
    return { d: null, c: calcDay(dN), list: [], okCount: 0 };
  }
  const d = (m && m.days && hasOwn(m.days, String(dN))) ? m.days[dN] : null;
  const c = calcDay(dN);
  const active = getHandoverActiveStaffIndices(dN);
  const list = active.map(s => {
    const cf = (d && Array.isArray(d.staffConfirms)) ? d.staffConfirms[s] : null;
    const confirmed = !!(cf && cf.ts);
    const changed = confirmed && cf.sig && cf.sig !== getStaffConfirmSig(c, s);
    return { s, name: getDayStaffName(m, dN, s), cf, confirmed, changed,
      chot: Math.round(Number(c.staffChot[s]) || 0), nop: Math.round(Number(c.staffNop[s]) || 0), diff: Math.round(Number(c.staffDiff[s]) || 0) };
  });
  return { d, c, list, okCount: list.filter(x => x.confirmed && !x.changed).length };
}

/**
 * @param {{ cf?: HniStaffConfirm | null; chot: number; nop: number }} x
 */
export function isStaffDiffApproved(x) {
  const cf = x && x.cf;
  // Đã duyệt & số chốt/nộp không đổi sau khi duyệt (chữ ký = "chốt|nộp" giống getStaffConfirmSig)
  return !!(cf && Number(cf.apTs) > 0 && cf.apSig && cf.apSig === `${x.chot}|${x.nop}`);
}
