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
 * Bản cất do app cũ báo nhầm: mọi ô tiền trong bản cất đều trống, hoặc không còn ô nào khác số đang dùng, và không có nội dung nào khác bị mất;
 * hoặc (V30.1) chỉ là bảng rút gọn của một nhân viên, xem isStaffViewOfDay.
 * @param {unknown} savedDay @param {unknown} liveDay
 */
export function isEmptyFalseBackup(savedDay, liveDay) {
  if (!savedDay || !liveDay) return false;
  /** @param {HniDayCell} c */
  const isMoney = (c) => c.t !== "lock";
  const nothingDiffers = !diffDayCells(liveDay, savedDay).some(isMoney);
  const savedIsBlank = !diffDayCells(createEmptyDay(), savedDay).some(isMoney);
  if ((nothingDiffers || savedIsBlank) && !wouldLoseLocalDayEdits(null, withManagerPartsOf(savedDay, liveDay), liveDay)) return true;
  return isStaffViewOfDay(savedDay, liveDay);
}

/**
 * V30.2: phần Quản lý mà app cũ tự bỏ khi lưu xuống máy (mã ERP của người thay ca) không phải số bị mất: lấy lại theo bản đang dùng.
 * @param {unknown} savedDay @param {unknown} liveDay
 */
function withManagerPartsOf(savedDay, liveDay) {
  const saved = extractDayForCloud(savedDay), live = extractDayForCloud(liveDay);
  for (const [sk, ov] of Object.entries(saved.dayStaffOverrides || {})) {
    if (ov && !ov.erpCode && live.dayStaffOverrides?.[sk]) saved.dayStaffOverrides[sk] = live.dayStaffOverrides[sk];
  }
  return saved;
}

/**
 * V30.2: bản cất chỉ là bảng rút gọn của một nhân viên: số tiền và tờ tiền của người đó giống hệt bản đang dùng, mọi cột khác trống,
 * không có ghi chú nào khác. Ngày đã khóa sổ thì xác nhận chốt, khoản đã nhận trong bản cất không dùng vào việc gì nữa.
 * @param {unknown} savedDay @param {unknown} liveDay
 */
function isStaffViewOfDay(savedDay, liveDay) {
  const saved = extractDayForCloud(savedDay), live = extractDayForCloud(liveDay);
  if (!live.locked || saved.note) return false;
  if (saved.staffNotes.some((t, s) => t && t !== live.staffNotes[s])) return false;
  return Array.from({ length: 9 }, (_, s) => s)
    .some(s => !diffDayCells(scrubDayForStaffRole(live, s), saved).some(c => c.t !== "lock"));
}

/**
 * V30.2: bản trên máy bị app cũ lưu thiếu phần Quản lý (ghi chú ngày, Hóa đơn 098, dấu nhận tiền, mã ERP người thay ca bị bỏ cùng lúc)
 * thì trả lại bản đủ theo mốc; các sửa đổi khác trên máy giữ nguyên. Không phải trường hợp đó thì trả về null.
 * @param {unknown} baseRaw @param {unknown} localRaw @returns {HniDay | null}
 */
export function restoreManagerParts(baseRaw, localRaw) {
  const base = extractDayForCloud(baseRaw), local = extractDayForCloud(localRaw);
  if (local.note || local.hd098 || local.mgrReceipt) return null;
  const baseOv = base.dayStaffOverrides || {}, localOv = local.dayStaffOverrides || {};
  const codes = Object.keys(baseOv).filter(sk => baseOv[sk]?.erpCode && localOv[sk]);
  if (codes.some(sk => localOv[sk].erpCode)) return null;
  // Một mình ghi chú trống thì có thể do Quản lý tự xóa: chỉ nhận khi mất mã ERP, hoặc mất cùng lúc cả ba phần.
  if (!codes.length && !(base.note && base.hd098 && base.mgrReceipt)) return null;
  local.note = base.note;
  local.hd098 = base.hd098;
  local.mgrReceipt = base.mgrReceipt;
  codes.forEach(sk => { localOv[sk].erpCode = baseOv[sk].erpCode; localOv[sk].erpHashes = baseOv[sk].erpHashes; });
  return extractDayForCloud(local);
}
