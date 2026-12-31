// V29.2: bản chia tờ của giấy nộp MB (day.splitBM, day.splitDV) — cửa duy nhất được ghi. Module thuần.
// Hai mảng luôn đi cùng nhau: null = app tự chia theo số hiện tại; mảng 9 mệnh giá = bản Quản lý đã chia.
// Số tiền hoặc số tờ của ngày đổi mà giữ bản chia cũ thì giấy nộp in sai, nên chỗ nào đổi số đều phải gọi dropDaySplit.
// Luật N trong tools/lint/architecture.mjs chặn gán thẳng .splitBM / .splitDV ở file khác.

/** @typedef {import("./sync-merge.js").MergeDayContext} MergeDayContext */
/** @typedef {number[] | null} SplitSide */
/** @typedef {{ splitBM?: SplitSide, splitDV?: SplitSide }} DaySplit */

/** Bỏ bản chia tờ cũ, app chia lại theo số mới. @param {DaySplit} day @returns {void} */
export function dropDaySplit(day) {
  day.splitBM = null;
  day.splitDV = null;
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
  if (JSON.stringify(mctx.local.splitBM) !== JSON.stringify(mctx.base.splitBM)) {
    mctx.merged.splitBM = mctx.local.splitBM ? [...mctx.local.splitBM] : (mctx.valsOrDenomsTouched ? null : mctx.remote.splitBM);
    mctx.anyLocalDiffApplied = true;
  } else if (mctx.valsOrDenomsTouched && mctx.local.splitBM === null && mctx.remote.splitBM !== null) {
    mctx.merged.splitBM = null;
  }
  if (JSON.stringify(mctx.local.splitDV) !== JSON.stringify(mctx.base.splitDV)) {
    mctx.merged.splitDV = mctx.local.splitDV ? [...mctx.local.splitDV] : (mctx.valsOrDenomsTouched ? null : mctx.remote.splitDV);
    mctx.anyLocalDiffApplied = true;
  } else if (mctx.valsOrDenomsTouched && mctx.local.splitDV === null && mctx.remote.splitDV !== null) {
    mctx.merged.splitDV = null;
  }
}
