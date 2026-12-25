// // Sửa nhanh trong hộp kiểm tra trước khi khóa ngày + khóa ngày tự động sau giờ chốt (tách từ 04-data-mutations.js, V21.4).
import { emitSignal } from "../core/signals.js";
import { getCloudNowMs } from "../core/cloud-clock.js";
import { getMonthKey } from "../core/01-core-dialogs-state.js";
import { saveDB } from "../core/01-save-db.js";
import { calcDay, ensureMonth } from "../core/02-month-day-calc.js";
import { callChunkFn } from "../core/chunk-loader.js";
import { swallow } from "../core/diag.js";
import { isStaffCloudAccount } from "../core/session-role.js";
import { uiAlert, uiConfirm } from "../core/ui-dialogs.js";
import { showQuickToast } from "../core/ui-toast.js";
import { hasOwn } from "../pure/data-sanitize.js";
import { parseStrictIntIndex } from "../pure/day-staff.js";
import { autoSplit } from "../pure/deposit-split.js";
import { vnDateParts } from "../pure/format-vn.js";
import { isDaySyncedForLock, setPendingDayLock } from "../core/pending-day-locks.js";
import { queueDayLock } from "../core/queue-day-lock.js";
import { cloudBaseMapLoadedOnce, cloudConnected, cloudLoadedMonths, cloudMergeHolds } from "../state/cloud-sync.js";
import { cloudUser } from "../state/session.js";
import { currentMonth, currentYear } from "../state/core.js";
import { addDayActivityLog } from "../core/activity-log.js";
import { auditLog } from "../core/audit-log.js";
import { blockIfStaffCloudAccount, hasFullManagerPrivilege } from "../core/manager-guard.js";
import { getMgrTodoItems, mgrTodoAcceptChanged, mgrTodoApproveAllCards, mgrTodoApproveDiff, mgrTodoConfirmForStaff } from "../approvals/08-manager-shortcuts-approvals.js";
import { toggleDayLock } from "./04-data-mutations-p2.js";
import { checkPreLockTargetMk, closePreLockGuardModal, renderPreLockGuardModalBody } from "./04-data-mutations.js";
import { freezeAutoDebtMerge } from "../core/merge-split.js";
import { isAutoLockDisabledForTest } from "../core/app-globals.js";
import { dropStaleMgrReceipt } from "../core/staff-day-status.js";

/** @param {number} dayNum */
export async function preLockQuickApproveCards(dayNum) {
  if (!checkPreLockTargetMk()) return;
  await mgrTodoApproveAllCards(dayNum, true);
  if (!checkPreLockTargetMk()) return;
  renderPreLockGuardModalBody();
}
/** @param {number} dayNum */
export async function preLockQuickDedupeCkDv(dayNum) {
  if (!checkPreLockTargetMk()) return;
  await callChunkFn("reports", "managerDedupeCkDv", dayNum);
  if (!checkPreLockTargetMk()) return;
  renderPreLockGuardModalBody();
}
/** @param {number} dayNum */
export async function preLockQuickConfirmStaff(dayNum) {
  if (!checkPreLockTargetMk()) return;
  await mgrTodoConfirmForStaff(dayNum, -1, true);
  if (!checkPreLockTargetMk()) return;
  renderPreLockGuardModalBody();
}
/** @param {number} dayNum */
export async function preLockQuickAcceptChanged(dayNum) {
  if (!checkPreLockTargetMk()) return;
  await mgrTodoAcceptChanged(dayNum, -1, true);
  if (!checkPreLockTargetMk()) return;
  renderPreLockGuardModalBody();
}
/** @param {number} dayNum @param {number} slot */
export async function preLockQuickApproveSingleDiff(dayNum, slot) {
  if (!checkPreLockTargetMk()) return;
  await mgrTodoApproveDiff(dayNum, slot, true);
  if (!checkPreLockTargetMk()) return;
  renderPreLockGuardModalBody();
}
/** @param {number} dayNum */
export async function preLockQuickApproveDiffs(dayNum) {
  if (!checkPreLockTargetMk()) return;
  await mgrTodoApproveDiff(dayNum, -1, true);
  if (!checkPreLockTargetMk()) return;
  renderPreLockGuardModalBody();
}
/** @param {number} dayNum */
export function preLockUnlockToEdit(dayNum) {
  if (!checkPreLockTargetMk()) return;
  closePreLockGuardModal();
  toggleDayLock(dayNum, { reopenPreLockGuard: true });
}
/** @param {number} dayNum */
export function preLockQuickFixMbSplit(dayNum) {
  if (!checkPreLockTargetMk()) return;
  const dayN = parseStrictIntIndex(dayNum);
  if (!Number.isInteger(dayN) || dayN < 1 || dayN > 31) return;
  if (blockIfStaffCloudAccount("Chia lại mệnh giá MB")) return;
  const m = ensureMonth();
  const d = m?.days?.[dayN];
  if (!d || d.locked) return;
  const c = calcDay(dayN);
  const pool = c.splitPool || c.totalDenoms;
  const bm = autoSplit(pool, (typeof c.splitTargetBM === "number") ? c.splitTargetBM : c.tongBM);
  const dv = pool.map((t, i) => Math.max(0, t - bm[i]));
  emitSignal("undoPoint", `Chia tối ưu MB Ngày ${dayN}`, null, dayN);
  freezeAutoDebtMerge(d, c);
  d.splitBM = bm;
  d.splitDV = dv;
  saveDB(`${getMonthKey()}/day/${dayN}`);
  emitSignal("render");
  renderPreLockGuardModalBody();
  showQuickToast(`⚡ Đã chia lại mệnh giá nộp MB tối ưu cho Ngày ${dayN}`);
}
export async function lockAllPastDays() {
  if (blockIfStaffCloudAccount("Khóa sổ hàng loạt các ngày trước hôm nay")) return;
  const m = ensureMonth();
  const targetMk = getMonthKey();
  const vnNow = vnDateParts(getCloudNowMs());
  const daysInM = new Date(Date.UTC(currentYear, currentMonth, 0)).getUTCDate();
  let maxDayToLock = daysInM;
  if (currentYear > vnNow.year || (currentYear === vnNow.year && currentMonth > vnNow.month)) {
    uiAlert("Tháng đang mở là tháng tương lai, chưa có ngày quá khứ để khóa!");
    return;
  }
  if (currentYear === vnNow.year && currentMonth === vnNow.month) {
    maxDayToLock = vnNow.day - 1;
  }
  if (maxDayToLock < 1) {
    uiAlert("Chưa có ngày nào trước hôm nay trong tháng này để khóa!");
    return;
  }
  const toLock = [];
  for (let i = 1; i <= maxDayToLock; i++) {
    if (m && m.days && hasOwn(m.days, String(i)) && m.days[i] && !m.days[i].locked) toLock.push(i);
  }
  if (!toLock.length) {
    showQuickToast("✅ Tất cả các ngày trước hôm nay đều đã được khóa sổ!");
    return;
  }
  const todoDays = toLock.map(dn => ({ dn, n: getMgrTodoItems(dn).length })).filter(x => x.n);
  const todoTxt = todoDays.length
    ? `\n\n⚠️ ${todoDays.length} ngày còn việc cần duyệt: ${todoDays.map(x => `Ngày ${x.dn} (${x.n} việc)`).join(", ")}. Nên xem các ngày này trước khi khóa.`
    : "";
  if (!(await uiConfirm(`Khóa sổ hàng loạt ${toLock.length} ngày (từ Ngày ${toLock[0]} đến Ngày ${toLock[toLock.length - 1]}/${currentMonth})?

Sau khi khóa, nhân viên không thể sửa nhầm các ngày cũ (muốn mở lại phải nhập Mật khẩu Quản lý).${todoTxt}`))) return;
  if (blockIfStaffCloudAccount("Khóa sổ hàng loạt các ngày trước hôm nay")) return;
  if (getMonthKey() !== targetMk) return;
  const mNow = ensureMonth();
  const stillOpen = toLock.filter(dNum => mNow && mNow.days && hasOwn(mNow.days, String(dNum)) && mNow.days[dNum] && !mNow.days[dNum].locked);
  const finalLock = stillOpen.filter(dNum => isDaySyncedForLock(targetMk, dNum));
  stillOpen.filter(dNum => !finalLock.includes(dNum)).forEach(dNum => queueDayLock(dNum, { sendEodOverride: false })); // khóa hàng loạt không gửi báo cáo cuối ngày
  if (!finalLock.length && stillOpen.length) { emitSignal("render"); return; }
  if (!finalLock.length) {
    showQuickToast("✅ Các ngày này đều đã được khóa sổ!");
    return;
  }
  emitSignal("undoPoint", `Khóa hàng loạt ${finalLock.length} ngày cũ`);
  finalLock.forEach(dNum => {
    try { freezeAutoDebtMerge(mNow.days[dNum], calcDay(dNum)); } catch (e) { swallow(e, "04-data-mutations:578"); } // giữ nguyên phiếu nộp đang gộp công nợ sau khi khóa
    dropStaleMgrReceipt(mNow.days[dNum], dNum);
    mNow.days[dNum].locked = true;
    addDayActivityLog(dNum, "🔒 Khóa sổ hàng loạt các ngày đã qua");
  });
  try { auditLog("Khóa sổ hàng loạt", `${finalLock.length} ngày (${finalLock.join(", ")}) • tháng ${currentMonth}/${currentYear}`); } catch (e) { swallow(e, "04-data-mutations:582"); } // V8.3.1
  saveDB(finalLock.map(dNum => `${targetMk}/day/${dNum}`));
  emitSignal("renderTabs");
  emitSignal("render");
  showQuickToast(`🔒 Đã khóa sổ ${finalLock.length} ngày trước hôm nay!`);
}
// V19.0: giờ (VN) tự khóa sổ — trùng mốc Rules chặn Nhân viên (06-staff-code-unlock.js: STAFF_DAY_CUTOFF_HOUR_VN).
export const AUTO_LOCK_HOUR_VN = 23;
// Chỉ tự khóa các ngày gần đây (hôm nay sau 23h và 3 ngày trước) — ngày cũ hơn để Quản lý tự quyết như trước.
export const AUTO_LOCK_LOOKBACK_DAYS = 3;
// V19.0: danh sách ngày (thuộc tháng mk) đã quá 23h giờ VN mà chưa khóa và chưa từng được tự khóa.
// Ngày đã tự khóa 1 lần (autoLocked > 0) mà Quản lý mở lại thì KHÔNG tự khóa lại. Hàm thuần (nowMs = giờ máy chủ).
/** @param {HniMonth} monthObj @param {string} mk @param {number} nowMs */
export function listDaysDueForAutoLock(monthObj, mk, nowMs) {
  /** @type {number[]} */
  const out = [];
  if (!monthObj || !monthObj.days || typeof mk !== "string" || !/^\d{4}-(0[1-9]|1[0-2])$/.test(mk)) return out;
  const y = Number(mk.slice(0, 4)), mo = Number(mk.slice(5, 7));
  const vnNow = Number(nowMs) + 7 * 3600000;
  const todayIdx = Math.floor(vnNow / 86400000);
  const afterCutoff = (vnNow % 86400000) >= AUTO_LOCK_HOUR_VN * 3600000;
  const lastIdx = afterCutoff ? todayIdx : todayIdx - 1; // ngày mới nhất đã qua 23h
  const dim = new Date(Date.UTC(y, mo, 0)).getUTCDate();
  for (let dn = 1; dn <= dim; dn++) {
    const idx = Math.floor(Date.UTC(y, mo - 1, dn) / 86400000);
    if (idx > lastIdx || idx < lastIdx - AUTO_LOCK_LOOKBACK_DAYS) continue;
    const d = hasOwn(monthObj.days, String(dn)) ? monthObj.days[dn] : null;
    if (!d || d.locked || Number(d.autoLocked) > 0) continue;
    out.push(dn);
  }
  return out;
}
// V19.0: máy Quản lý / Khu vực tự khóa sổ ngày đã quá 23h (giờ VN). Quản lý vẫn mở khóa được như khóa tay.
// Chỉ chạy khi đã tải xong dữ liệu Cloud (tránh khóa đè lên lần mở khóa từ máy khác chưa kịp tải về).
export function autoLockDaysAfterCutoff() {
  if (isAutoLockDisabledForTest()) return [];
  if (isStaffCloudAccount() || !hasFullManagerPrivilege()) return [];
  if (cloudUser && (!cloudConnected || !cloudBaseMapLoadedOnce)) return [];
  const targetMk = getMonthKey();
  const m = ensureMonth();
  const nowMs = getCloudNowMs();
  // V26.4: vừa mở app / vừa lên bản mới thì số trên máy còn cũ hoặc trống. Khóa lúc này từng sinh cảnh báo xung đột nhầm,
  // nên chỉ khóa ngày đã đọc xong từ Cloud và không còn số chờ gửi (nhịp 20 giây sau sẽ thử lại).
  const waiting = listDaysDueForAutoLock(m, targetMk, nowMs);
  const due = waiting.filter(dn => isDaySyncedForLock(targetMk, dn, true));
  if (waiting.length && cloudUser && !cloudMergeHolds.size && !cloudLoadedMonths.has(targetMk)) emitSignal("cloudMonthNeeded", targetMk);
  if (!due.length) return [];
  due.forEach(dn => {
    const d = m.days[dn];
    try { freezeAutoDebtMerge(d, calcDay(dn)); } catch (e) { swallow(e, "04-data-mutations:627"); } // giữ nguyên phiếu nộp đang gộp công nợ sau khi khóa
    dropStaleMgrReceipt(d, dn);
    d.locked = true;
    d.autoLocked = nowMs;
    setPendingDayLock(targetMk, dn, null);
    addDayActivityLog(dn, `🔒 Tự khóa sổ sau ${AUTO_LOCK_HOUR_VN}h (Quản lý mở khóa được nếu cần sửa)`);
  });
  try { auditLog("Tự khóa sổ sau 23h", `Ngày ${due.join(", ")}/${currentMonth}/${currentYear}`); } catch (e) { swallow(e, "04-data-mutations:632"); }
  saveDB(due.map(dn => `${targetMk}/day/${dn}`));
  emitSignal("renderTabs");
  emitSignal("render");
  const left = due.filter(dn => getMgrTodoItems(dn).length);
  showQuickToast(`🔒 Đã tự khóa sổ Ngày ${due.join(", ")} (quá ${AUTO_LOCK_HOUR_VN}h). ${left.length ? `Ngày ${left.join(", ")} còn việc cần duyệt.` : "Cần sửa thì bấm Mở khóa."}`);
  return due;
}
