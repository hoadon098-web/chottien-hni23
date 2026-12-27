// V28.4: ghi lại phần số do máy khác gửi tới sau khi ảnh chụp hoàn tác được tạo.
// Ctrl+Z trả ảnh chụp cũ về, nên phải đắp lại phần này: nếu không, khoản thẻ Quản lý vừa chuyển sang người khác bị tính hai lần,
// báo cáo nhân viên vừa nạp bị xóa, số máy khác vừa sửa quay về số cũ.
import { extractDayForCloud, extractMonthMetaForCloud } from "../pure/sync-core.js";
import { mergeDayThreeWay } from "../pure/sync-merge.js";
import { mergeMonthMetaThreeWay } from "../pure/sync-merge-slices.js";
import { hasStaffSlotMeaningfulDiff } from "../pure/sync-conflicts.js";
import { redoHistoryStack, undoHistoryStack } from "../state/undo.js";

/** @typedef {{ rev: number, mk: string, dk: string, before: string, after: string }} RemoteDelta */

/** @type {RemoteDelta[]} */
let deltas = [];
let rev = 0;

/** Mốc của ảnh chụp vừa tạo: phần gửi tới có số lớn hơn là tới sau ảnh chụp. */
export function currentRemoteRev() { return rev; }

/** @param {string} mk @param {string | number} dk số ngày hoặc "meta" @param {string} before @param {string} after bản dạng Cloud (JSON) ngay trước và ngay sau khi áp số của máy khác */
export function noteRemoteDelta(mk, dk, before, after) {
  if (before === after) return;
  const revs = [...undoHistoryStack, ...redoHistoryStack].map(e => Number(e.remoteRev) || 0);
  if (!revs.length) { deltas = []; return; }
  const oldest = Math.min(...revs), newest = Math.max(...revs);
  deltas = deltas.filter(d => d.rev > oldest);
  // Chưa có ảnh chụp nào mới hơn lần trước thì gộp hai lần làm một, để không giữ nhiều bản cùng một ngày.
  const prev = deltas.filter(d => d.mk === mk && d.dk === String(dk)).pop();
  if (prev && prev.rev > newest && prev.after === before) { prev.after = after; return; }
  deltas.push({ rev: ++rev, mk, dk: String(dk), before, after });
}

/** @param {HniUndoEntry} entry @param {string | number} dk */
const after = (entry, dk) => deltas.filter(d => d.rev > (Number(entry.remoteRev) || 0) && d.mk === entry.mk && d.dk === String(dk));

/**
 * Đắp phần máy khác gửi tới sau vào ngày lấy từ ảnh chụp. Hai bên cùng đổi một ô thì giữ số tới sau.
 * @param {HniUndoEntry} entry @param {number} dayNum @param {HniDay} snapDay
 * @returns {{ day: HniDay, slots: Set<number> }} slots: các cột Nhân viên có số tới sau
 */
export function applyRemoteDeltasToDay(entry, dayNum, snapDay) {
  /** @type {Set<number>} */
  const slots = new Set();
  let day = snapDay;
  after(entry, dayNum).forEach(d => {
    const b = JSON.parse(d.before), a = JSON.parse(d.after);
    for (let s = 0; s < 9; s++) if (hasStaffSlotMeaningfulDiff(a, b, s)) slots.add(s);
    day = mergeDayThreeWay(b, a, extractDayForCloud(day), false, -1).merged;
  });
  return { day, slots };
}

/** @param {HniUndoEntry} entry @param {Partial<HniMonth>} snapMeta @returns {Partial<HniMonth>} */
export function applyRemoteDeltasToMeta(entry, snapMeta) {
  return after(entry, "meta").reduce((m, d) => mergeMonthMetaThreeWay(JSON.parse(d.before), JSON.parse(d.after), extractMonthMetaForCloud(m)), snapMeta);
}
