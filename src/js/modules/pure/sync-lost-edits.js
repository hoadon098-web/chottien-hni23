// V27.0: máy này có số liệu mà nếu lấy bản Cloud thì sẽ MẤT hay không. Dùng chung cho mọi chỗ "cất bản máy này" khi ngày đã khóa sổ,
// để không báo nhầm khi máy chỉ đang giữ bản cũ / bản trống chưa kịp tải Cloud. Module thuần.
import { createEmptyDay } from "./data-sanitize.js";
import { diffDayCells, hasManagerBusinessDayDiff, readDayCell } from "./sync-conflicts.js";
import { extractDayForCloud } from "./sync-core.js";
import { mergeDayThreeWay } from "./sync-merge.js";
import { scrubDayForStaffRole } from "./sync-slot-projection.js";

/**
 * Ô tiền / tờ: máy này đã đổi so với mốc và khác Cloud. Phần còn lại (ghi chú, xác nhận, báo cáo...): gộp 3 chiều vào bản Cloud
 * mà ra khác bản Cloud. Không có mốc thì coi mốc là ngày trống: số 0 / ô trống trên máy không phải là số bị mất.
 * @param {unknown} baseRaw @param {unknown} localRaw @param {unknown} remoteRaw @param {boolean} [ignorePrunedHeavy]
 */
export function wouldLoseLocalDayEdits(baseRaw, localRaw, remoteRaw, ignorePrunedHeavy) {
  const base = extractDayForCloud(baseRaw || createEmptyDay());
  const local = extractDayForCloud(localRaw);
  const remote = extractDayForCloud(remoteRaw);
  const prune = !!ignorePrunedHeavy;
  if (!hasManagerBusinessDayDiff(local, base, prune) || !hasManagerBusinessDayDiff(local, remote, prune)) return false;
  if (diffDayCells(remote, local).some(c => c.t !== "lock" && readDayCell(base, c) !== c.to)) return true;
  return hasManagerBusinessDayDiff(mergeDayThreeWay(base, local, remote, false, -1).merged, remote, prune);
}

/**
 * Bản cất do app cũ báo nhầm: mọi ô tiền trong bản cất đều trống, hoặc không còn ô nào khác số đang dùng, hoặc (V30.1) chỉ là bảng rút gọn
 * của một nhân viên (đúng cột người đó, các cột khác trống); và không có nội dung nào khác bị mất.
 * @param {unknown} savedDay @param {unknown} liveDay
 */
export function isEmptyFalseBackup(savedDay, liveDay) {
  if (!savedDay || !liveDay) return false;
  /** @param {HniDayCell} c */
  const isMoney = (c) => c.t !== "lock";
  const nothingDiffers = !diffDayCells(liveDay, savedDay).some(isMoney);
  const savedIsBlank = !diffDayCells(createEmptyDay(), savedDay).some(isMoney);
  const isStaffView = () => Array.from({ length: 9 }, (_, s) => s)
    .some(s => !diffDayCells(scrubDayForStaffRole(liveDay, s), savedDay).some(isMoney));
  return (nothingDiffers || savedIsBlank || isStaffView()) && !wouldLoseLocalDayEdits(null, savedDay, liveDay);
}
