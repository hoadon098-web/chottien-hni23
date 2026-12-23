// Phần 2 của 04-data-mutations.js (V22.0: tách để mỗi file dưới 450 dòng code). File này chỉ import từ file gốc, file gốc không import ngược lại.
import { getCloudNowMs } from "../core/cloud-clock.js";
import { requireStaffPwForCloud } from "../cloud-sync/04-cloud-profile-file.js";
import { getMonthKey } from "../core/01-core-dialogs-state.js";
import { saveDB } from "../core/01-save-db.js";
import { calcDay, ensureMonth } from "../core/02-month-day-calc.js";
import { swallow } from "../core/diag.js";
import { uiAlert } from "../core/ui-dialogs.js";
import { showQuickToast } from "../core/ui-toast.js";
import { hasOwn } from "../pure/data-sanitize.js";
import { parseStrictIntIndex } from "../pure/day-staff.js";
import { vnDateParts } from "../pure/format-vn.js";
import { renderApp } from "../render-views/02-render-app.js";
import { renderTabs } from "../render-views/02-render-views.js";
import { cloudUser } from "../state/session.js";
import { currentMonth, currentYear } from "../state/core.js";
import { deferRenderForBtn, pendingFocusFid, setDeferRenderForBtn, setPendingFocusFid } from "../state/data-mutations.js";
import { pushUndoState } from "../undo/01-undo-redo.js";
import { addDayActivityLog } from "../core/activity-log.js";
import { auditLog } from "../core/audit-log.js";
import { blockIfStaffCloudAccount, isRegionManager } from "../core/manager-guard.js";
import { maybeTriggerAutoEodOnLock } from "../notify/10-end-of-day-report.js";
import { buildPreLockChecklist, checkPreLockTargetMk, closePreLockGuardModal, openPreLockGuardModal } from "./04-data-mutations.js";
import { freezeAutoDebtMerge } from "./08-invalidate-merge-split-if-in-range.js";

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

  if (!wasLocked && !o.skipPreLockGuard) {
    const pre = buildPreLockChecklist(dayN);
    if (!pre.allClear) {
      openPreLockGuardModal(dayN);
      return;
    }
  }

  const doToggle = () => {
    if (blockIfStaffCloudAccount("Khóa / Mở khóa ngày chốt sổ")) return false;
    if (getMonthKey() !== targetMk) return false;
    const mNow = ensureMonth();
    const dNow = (mNow && mNow.days && hasOwn(mNow.days, String(dayN))) ? mNow.days[dayN] : null;
    if (!dNow || !!dNow.locked !== wasLocked) {
      renderTabs();
      renderApp();
      return false;
    }
    pushUndoState((wasLocked ? "Mở khóa" : "Khóa") + ` Ngày ${dayN}`, `meta-${dayN}-locked`, dayN); // hoàn tác chỉ trả cờ khóa của đúng ngày, không đè số NV
    if (!wasLocked) { try { freezeAutoDebtMerge(dNow, calcDay(dayN)); } catch (e) { swallow(e, "04-data-mutations:506"); } }
    dNow.locked = !wasLocked;
    const warnNote = (!wasLocked && (o.preLockWarnCount || 0) > 0) ? ` (bỏ qua ${o.preLockWarnCount} cảnh báo kiểm tra sổ)` : "";
    addDayActivityLog(dayN, wasLocked ? "🔓 Mở khóa chỉnh sửa ngày đã chốt" : `🔒 Khóa sổ ngày${warnNote}`);
    if (!wasLocked) { try { auditLog("Khóa sổ ngày", `Ngày ${dayN}/${currentMonth}/${currentYear}${warnNote}`); } catch (e) { swallow(e, "04-data-mutations:510"); } } // V8.3.1 (mở khóa đã có nhật ký riêng)
    saveDB(`${targetMk}/day/${dayN}`);
    renderTabs();
    renderApp();
    showQuickToast(wasLocked ? `🔓 Đã mở khóa Ngày ${dayN}` : `🔒 Đã khóa sổ Ngày ${dayN}`);
    if (wasLocked && o.reopenPreLockGuard) {
      try { openPreLockGuardModal(dayN, { inspectOnly: true }); } catch (e) { swallow(e, "04-data-mutations:516"); }
    }
    if (!wasLocked) {
      try { maybeTriggerAutoEodOnLock(dayN, o); } catch (e) { swallow(e, "04-data-mutations:519"); }
    }
    return true;
  };
  if (wasLocked) {
    if (cloudUser && cloudUser.email && !isRegionManager()) {
      const vnNow = vnDateParts(getCloudNowMs());
      const todayUtcMs = Date.UTC(vnNow.year, vnNow.month - 1, vnNow.day);
      const ageDays = Math.round((todayUtcMs - Date.UTC(currentYear, currentMonth - 1, dayN)) / 86400000);
      if (ageDays > 3) {
        uiAlert(`🔒 Ngày ${dayN}/${currentMonth} đã khóa sổ hơn 3 ngày.\nChỉ tài khoản ADMIN mới mở khóa được ngày cũ (chống sửa số liệu đã chốt).`);
        return;
      }
    }
    requireStaffPwForCloud(`Mở khóa chỉnh sửa Ngày ${dayN}/${currentMonth} đã chốt sổ`, () => { if (doToggle()) { try { auditLog("Mở khóa ngày đã chốt sổ", `Ngày ${dayN}/${currentMonth}/${currentYear}`); } catch (e) { swallow(e, "04-data-mutations:533"); } } });
  } else {
    doToggle();
  }
}
/** @param {string} fid */
export function focusByFid(fid) {
  if (!fid) return;
  const nextEl = document.querySelector(`[data-fid="${fid}"]`);
  if (nextEl && !nextEl.disabled) {
    nextEl.focus();
    if (nextEl.scrollIntoView) {
      nextEl.scrollIntoView({ block: "nearest", inline: "nearest" });
    }
  }
}
export function safeRenderApp() {
  if (deferRenderForBtn) {
    setTimeout(() => {
      setDeferRenderForBtn(false);
      renderApp();
    }, 70);
    return;
  }
  const fid = pendingFocusFid;
  setPendingFocusFid(null);
  const prevScrollY = window.scrollY;
  const sec1Card = document.getElementById("sec1-scroll");
  const prevSec1ScrollL = sec1Card ? sec1Card.scrollLeft : 0;
  renderApp();
  const newSec1Card = document.getElementById("sec1-scroll");
  if (newSec1Card && prevSec1ScrollL > 0) newSec1Card.scrollLeft = prevSec1ScrollL;
  if (Math.abs(window.scrollY - prevScrollY) > 4) {
    window.scrollTo(window.scrollX, prevScrollY);
  }
  if (fid) {
    focusByFid(fid);
    requestAnimationFrame(() => {
      const cur = document.activeElement;
      if (!cur || cur.dataset.fid !== fid) {
        focusByFid(fid);
      }
    });
  }
}
// nút kiểm tra trước khóa sổ trên thanh ngày (inspectOnly = ngày đã khóa, chỉ xem).
/** @param {number} dayNum @param {boolean} inspectOnly */
export function openPreLockGuardInspect(dayNum, inspectOnly) { return openPreLockGuardModal(dayNum, { inspectOnly }); }
