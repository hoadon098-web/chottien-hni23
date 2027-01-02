// V29.2: bản chia tờ của giấy nộp MB (day.splitBM, day.splitDV) — cửa duy nhất được ghi. Module thuần.
// Hai mảng luôn đi cùng nhau: null = app tự chia theo số hiện tại; mảng 9 mệnh giá = bản Quản lý đã chia.
// Số tiền hoặc số tờ của ngày đổi mà giữ bản chia cũ thì giấy nộp in sai, nên chỗ nào đổi số đều phải gọi dropDaySplit.
// Luật N trong tools/lint/architecture.mjs chặn gán thẳng .splitBM / .splitDV ở file khác.

import { manualDepositedNotes } from "./deposit-split.js";

/** @typedef {import("./sync-merge.js").MergeDayContext} MergeDayContext */
/** @typedef {number[] | null} SplitSide */
/** @typedef {{ splitBM?: SplitSide, splitDV?: SplitSide }} DaySplit */
/** @typedef {Partial<Pick<HniDay, "vals" | "staffDenoms" | "staffShifts" | "nopDay_ERP" | "nopDay_DV" | "nopDay_Den" | "satSubmit" | "debtMerge" | "debtOverride">>} SplitMoney */

/** Bỏ bản chia tờ cũ, app chia lại theo số mới. @param {DaySplit} day @returns {void} */
export function dropDaySplit(day) {
  day.splitBM = null;
  day.splitDV = null;
}

/** V30.5: số tờ đã nộp giữa ngày lấy theo tiền Ca 1, trừ khi Quản lý đã nhập tay. @param {SplitMoney | null | undefined} day @returns {boolean} đổi ca có làm đổi giấy nộp không */
export function shiftAffectsSplit(day) {
  return !!(day && (day.nopDay_ERP || day.nopDay_DV)) && !manualDepositedNotes(day);
}

/** Mọi số quyết định giấy nộp của một ngày. @param {SplitMoney | null | undefined} day @returns {string} */
export function splitMoneySig(day) {
  const d = day || {};
  return JSON.stringify([d.vals, d.staffDenoms, d.nopDay_ERP || 0, d.nopDay_DV || 0, d.nopDay_Den || 0, d.satSubmit || "",
    d.debtMerge === "on" ? d.debtOverride : 0, shiftAffectsSplit(d) ? d.staffShifts : 0]);
}

/** Ghi bản chia tờ của cả hai phiếu. @param {DaySplit} day @param {SplitSide} bm @param {SplitSide} dv @returns {void} */
export function setDaySplit(day, bm, dv) {
  day.splitBM = bm;
  day.splitDV = dv;
}

/** Chép bản chia tờ từ bản lưu trước đó (hoàn tác). @param {DaySplit} day @param {DaySplit} from @returns {void} */
export function restoreDaySplit(day, from) {
  setDaySplit(day, from.splitBM ? [...from.splitBM] : null, from.splitDV ? [...from.splitDV] : null);
}

/**
 * Gộp 3 chiều bản chia tờ khi hai máy cùng sửa một ngày. NV chỉ tự bỏ bản chia khi sửa số liệu / mệnh giá của chính mình.
 * @param {MergeDayContext} mctx @returns {void}
 */
export function mergeDaySplit(mctx) {
  if (mctx.hasStrictStaffSlot) {
    if (mctx.valsOrDenomsTouched) dropDaySplit(mctx.merged);
    return;
  }
  const { local, base, remote, merged } = mctx;
  const same = (/** @type {DaySplit} */ a, /** @type {DaySplit} */ b) => JSON.stringify([a.splitBM, a.splitDV]) === JSON.stringify([b.splitBM, b.splitDV]);
  const localChanged = !same(local, base);
  // Hai phiếu lấy từ cùng một máy: ghép phiếu BM của máy này với phiếu DV của máy kia thì cộng lại thừa hoặc thiếu tờ.
  const from = localChanged && (local.splitBM || local.splitDV || !mctx.valsOrDenomsTouched) ? local : remote;
  restoreDaySplit(merged, from);
  if (localChanged) mctx.anyLocalDiffApplied = true;
  // V30.5: số tiền sau khi gộp khác với số lúc máy đó chia tờ thì bản chia đã cũ, app chia lại.
  if ((from === remote && mctx.valsOrDenomsTouched) || splitMoneySig(from) !== splitMoneySig(merged)) dropDaySplit(merged);
}
