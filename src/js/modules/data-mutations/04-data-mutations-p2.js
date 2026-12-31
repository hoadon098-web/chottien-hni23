// Phần 2 của 04-data-mutations.js (V22.0: tách để mỗi file dưới 450 dòng code). File này chỉ import từ file gốc, file gốc không import ngược lại.
import { emitSignal, onSignal } from "../core/signals.js";
import { getCloudNowMs } from "../core/cloud-clock.js";
import { requireStaffPwForCloud } from "../core/cloud-action-pw.js";
import { getMonthKey } from "../core/01-core-dialogs-state.js";
import { saveDB } from "../core/01-save-db.js";
import { calcDay, ensureMonth } from "../core/02-month-day-calc.js";
import { swallow } from "../core/diag.js";
import { uiAlert, uiConfirm } from "../core/ui-dialogs.js";
import { showQuickToast } from "../core/ui-toast.js";
import { hasOwn } from "../pure/data-sanitize.js";
import { parseStrictIntIndex } from "../pure/day-staff.js";
import { isDayLockPending, isDaySyncedForLock, readPendingDayLocks, setPendingDayLock } from "../core/pending-day-locks.js";
import { isStaffCloudAccount } from "../core/session-role.js";
import { cloudLoadedMonths, cloudMergeHolds } from "../state/cloud-sync.js";
import { cloudUser, managerPreviewStaffMode } from "../state/session.js";
import { currentMonth, currentYear, db } from "../state/core.js";
import { addDayActivityLog } from "../core/activity-log.js";
import { auditLog } from "../core/audit-log.js";
import { blockIfStaffCloudAccount, hasFullManagerPrivilege } from "../core/manager-guard.js";
import { buildPreLockChecklist, checkPreLockTargetMk, closePreLockGuardModal, openPreLockGuardModal } from "./04-data-mutations.js";
import { freezeAutoDebtMerge, listLaterDebtDays } from "../core/merge-split.js";
import { queueDayLock } from "../core/queue-day-lock.js";
import { dropStaleMgrReceipt } from "../core/staff-day-status.js";
import { isLockedDayAdminOnly, isPastDayCutoff } from "../core/locked-day-rules.js";
import { lockedReconcile } from "../state/reports-import.js";
import { dropDaySplit } from "../pure/day-split.js";

/** @type {{ id: ReturnType<typeof setTimeout> | 0 }} */
const lockWatch = { id: 0 };

/** @param {number} dayNum */
export function confirmPreLockAndLockDay(dayNum) {
  if (!checkPreLockTargetMk()) return;
  const chkEl = document.getElementById("chkPreLockSendEod");
  const sendEodOverride = chkEl ? !!chkEl.checked : undefined;
  const pre = buildPreLockChecklist(dayNum);
  closePreLockGuardModal();
  toggleDayLock(dayNum, {
    skipPreLockGuard: true,
    sendEodOverride,
    preLockWarnCount: (pre.errCount || 0) + (pre.warnCount || 0)
  });
}
/**
 * @param {number} day
 * @param {HniDayLockOpts} opts
 */
export function toggleDayLock(day, opts) {
  const dayN = parseStrictIntIndex(day);
  if (!Number.isInteger(dayN) || dayN < 1 || dayN > 31) return;
  if (blockIfStaffCloudAccount("Khóa / Mở khóa ngày chốt sổ")) return;
  const m = ensureMonth();
  if (!m || !m.days || !hasOwn(m.days, String(dayN))) return;
  const wasLocked = !!m.days[dayN].locked;
  const targetMk = getMonthKey();
  /** @type {HniDayLockOpts} */
  const o = (opts && typeof opts === "object") ? opts : {};

  if (!wasLocked && !opts && isDayLockPending(targetMk, dayN)) {
    setPendingDayLock(targetMk, dayN, null);
    emitSignal("render");
    showQuickToast(`Đã bỏ chờ khóa Ngày ${dayN}`);
    return;
  }
  if (!wasLocked && !o.skipPreLockGuard) {
    const pre = buildPreLockChecklist(dayN);
    if (!pre.allClear) {
      openPreLockGuardModal(dayN);
      return;
    }
  }

  // V27.5: Chủ nhật / ngày lễ đã khóa vẫn cộng công nợ của ngày này. Mở khóa để sửa thì mở cả ngày đó, không để số đã chốt đổi âm thầm.
  const linked = wasLocked ? listLaterDebtDays(dayN, true) : [];

  const doToggle = () => {
    if (blockIfStaffCloudAccount("Khóa / Mở khóa ngày chốt sổ")) return false;
    if (getMonthKey() !== targetMk) return false;
    const mNow = ensureMonth();
    const dNow = (mNow && mNow.days && hasOwn(mNow.days, String(dayN))) ? mNow.days[dayN] : null;
    if (!dNow || !!dNow.locked !== wasLocked) {
      emitSignal("renderTabs");
      emitSignal("render");
      return false;
    }
    linked.forEach(j => emitSignal("undoPoint", `Mở khóa Ngày ${j}`, `meta-${j}-locked`, j));
    emitSignal("undoPoint", (wasLocked ? "Mở khóa" : "Khóa") + ` Ngày ${dayN}`, `meta-${dayN}-locked`, dayN); // hoàn tác chỉ trả cờ khóa của đúng ngày, không đè số NV
    if (!wasLocked) { try { freezeAutoDebtMerge(dNow, calcDay(dayN)); } catch (e) { swallow(e, "04-data-mutations:506"); } }
    const oldReceipt = wasLocked ? "" : dropStaleMgrReceipt(dNow, dayN);
    dNow.locked = !wasLocked;
    // V27.3: mở khóa ngày đã qua mốc 23h thì ghi luôn mốc tự khóa, để nhịp 20 giây sau không tự khóa lại khi đang sửa.
    if (wasLocked && !(Number(dNow.autoLocked) > 0) && isPastDayCutoff(targetMk, dayN)) dNow.autoLocked = getCloudNowMs();
    if (wasLocked && o.resplit) dropDaySplit(dNow); // V28.0: số ngày trước đã đổi, bản chia tờ cũ không còn khớp
    linked.forEach(j => {
      const dj = mNow.days[j];
      if (!dj || !dj.locked) return;
      dj.locked = false;
      if (o.resplit) dropDaySplit(dj);
      if (!(Number(dj.autoLocked) > 0) && isPastDayCutoff(targetMk, j)) dj.autoLocked = getCloudNowMs();
      addDayActivityLog(j, `🔓 Mở khóa cùng Ngày ${dayN} vì công nợ ngày này lấy số của Ngày ${dayN}`);
    });
    const warnNote = (!wasLocked && (o.preLockWarnCount || 0) > 0) ? ` (bỏ qua ${o.preLockWarnCount} cảnh báo kiểm tra sổ)` : "";
    addDayActivityLog(dayN, wasLocked ? "🔓 Mở khóa chỉnh sửa ngày đã chốt" : `🔒 Khóa sổ ngày${warnNote}`);
    if (oldReceipt) addDayActivityLog(dayN, `📥 Bỏ mốc nhận tiền lúc ${oldReceipt} vì số đã đổi sau khi mở khóa`);
    if (!wasLocked) { try { auditLog("Khóa sổ ngày", `Ngày ${dayN}/${currentMonth}/${currentYear}${warnNote}`); } catch (e) { swallow(e, "04-data-mutations:510"); } } // V8.3.1 (mở khóa đã có nhật ký riêng)
    saveDB([dayN, ...linked].map(j => `${targetMk}/day/${j}`));
    emitSignal("renderTabs");
    emitSignal("render");
    const stillOpen = wasLocked ? [] : listLaterDebtDays(dayN, false).filter(j => isPastDayCutoff(targetMk, j));
    if (stillOpen.length) uiAlert(`🔒 Đã khóa sổ Ngày ${dayN}.\n\nNgày ${stillOpen.join(", ")} đang mở và cộng công nợ của Ngày ${dayN}. Kiểm tra lại giấy nộp rồi khóa sổ ngày đó. Nếu số đã đổi thì in lại giấy nộp.`);
    showQuickToast(wasLocked ? `🔓 Đã mở khóa Ngày ${[dayN, ...linked].join(", ")}` : `🔒 Đã khóa sổ Ngày ${dayN}${oldReceipt ? " • Số đã đổi, chưa ghi nhận nhận tiền lại" : ""}`);
    if (wasLocked && o.reopenPreLockGuard) {
      try { openPreLockGuardModal(dayN, { inspectOnly: true }); } catch (e) { swallow(e, "04-data-mutations:516"); }
    }
    if (!wasLocked) {
      try { emitSignal("dayClosed", dayN, o); } catch (e) { swallow(e, "04-data-mutations:519"); }
    }
    return true;
  };
  if (wasLocked) {
    if (isLockedDayAdminOnly(dayN)) {
      uiAlert(`🔒 Ngày ${dayN}/${currentMonth} đã khóa sổ hơn 3 ngày.\nChỉ tài khoản ADMIN mới mở khóa được ngày cũ (chống sửa số liệu đã chốt).`);
      return;
    }
    const askPw = () => requireStaffPwForCloud(`Mở khóa chỉnh sửa Ngày ${dayN}/${currentMonth} đã chốt sổ`, () => { if (doToggle()) { try { auditLog("Mở khóa ngày đã chốt sổ", `Ngày ${dayN}/${currentMonth}/${currentYear}`); } catch (e) { swallow(e, "04-data-mutations:533"); } } });
    if (!linked.length || o.resplit) { askPw(); return; }
    uiConfirm(`⚠️ Ngày ${linked.join(", ")}/${currentMonth} đã khóa sổ và đang cộng công nợ của Ngày ${dayN}.\n\nSửa số Ngày ${dayN} thì công nợ và giấy nộp Ngày ${linked.join(", ")} cũng đổi, nên app sẽ mở khóa cả Ngày ${linked.join(", ")}. Sửa xong hãy khóa lại các ngày này và in lại giấy nộp.\n\nTiếp tục mở khóa?`)
      .then(ok => { if (ok && getMonthKey() === targetMk) askPw(); });
  } else if (!isDaySyncedForLock(targetMk, dayN)) {
    queueDayLock(dayN, o);
    emitSignal("render");
  } else {
    setPendingDayLock(targetMk, dayN, null);
    doToggle();
  }
}

// V28.3: ngày chờ khóa của tháng khác (vd đối soát ngày 31 rồi quay lại tháng mới). Trước đây bị bỏ qua nên ngày đó mở mãi.
/** @param {string} mk @param {number} dayN @param {HniDayLockOpts} opts */
function lockOtherMonthDay(mk, dayN, opts) {
  const m = db[mk], d = m?.days?.[dayN];
  setPendingDayLock(mk, dayN, null);
  if (!d || d.locked) return;
  const year = Number(mk.slice(0, 4)), month = Number(mk.slice(5));
  const ctx = { m, year, month };
  try { freezeAutoDebtMerge(d, calcDay(dayN, ctx)); } catch (e) { swallow(e, "04-data-mutations:lock-other-month"); }
  dropStaleMgrReceipt(d, dayN, ctx);
  d.locked = true;
  addDayActivityLog(dayN, "🔒 Khóa sổ ngày (Cloud đã nhận đủ số)", m);
  auditLog("Khóa sổ ngày", `Ngày ${dayN}/${month}/${year}`);
  saveDB(`${mk}/day/${dayN}`);
  emitSignal("renderTabs");
  emitSignal("render");
  // Báo cáo cuối ngày dựng theo tháng đang mở nên không tự gửi từ đây.
  showQuickToast(`🔒 Đã khóa sổ Ngày ${dayN}/${month}${opts?.sendEodOverride === false ? "" : `. Báo cáo cuối ngày chưa gửi, mở Tháng ${month} để gửi nếu cần`}`);
}
// V27.0: thử khóa các ngày đang chờ: Cloud đã nhận hết số và máy đã có đủ bản Cloud thì khóa thật.
export function runPendingDayLocks() {
  if (managerPreviewStaffMode || isStaffCloudAccount() || !hasFullManagerPrivilege()) return;
  const mk = getMonthKey();
  for (const [key, it] of Object.entries(readPendingDayLocks())) {
    const [itMk, dayTxt] = key.split("/"), dayN = Number(dayTxt), other = itMk !== mk;
    if (other && cloudUser && !cloudMergeHolds.size && !cloudLoadedMonths.has(itMk)) emitSignal("cloudMonthNeeded", itMk);
    if (!isDaySyncedForLock(itMk, dayN, other)) continue;
    if (lockedReconcile && lockedReconcile.mk === itMk && lockedReconcile.day === dayN) continue; // V28.2: đang đối soát dở, xong mới khóa lại
    if (other) { lockOtherMonthDay(itMk, dayN, it.opts); continue; }
    setPendingDayLock(mk, dayN, null);
    if (!ensureMonth()?.days?.[dayN]?.locked) toggleDayLock(dayN, { ...it.opts, skipPreLockGuard: true });
  }
}
onSignal("dayLockQueued", () => watchPendingDayLocks(40));
/** @param {number} left số lần thử còn lại (mỗi lần cách 0,5 giây); hết thì nhịp 20 giây của app thử tiếp */
function watchPendingDayLocks(left) {
  if (lockWatch.id) clearTimeout(lockWatch.id);
  lockWatch.id = left > 0 ? setTimeout(() => {
    lockWatch.id = 0;
    runPendingDayLocks();
    if (Object.keys(readPendingDayLocks()).length) watchPendingDayLocks(left - 1);
  }, 500) : 0;
}
// nút kiểm tra trước khóa sổ trên thanh ngày (inspectOnly = ngày đã khóa, chỉ xem).
/** @param {number} dayNum @param {boolean} inspectOnly */
export function openPreLockGuardInspect(dayNum, inspectOnly) { return openPreLockGuardModal(dayNum, { inspectOnly }); }
