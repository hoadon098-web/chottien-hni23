// @chunk reports
import { getMonthKey } from "../core/01-core-dialogs-state.js";
import { saveDB } from "../core/01-save-db.js";
import { ensureMonth, isDayLocked } from "../core/02-month-day-calc.js";
import { isStaffCloudAccount } from "../core/session-role.js";
import { getActiveStaffSelfEditIdx } from "../core/staff-self-edit.js";
import { uiAlert } from "../core/ui-dialogs.js";
import { showQuickToast } from "../core/ui-toast.js";
import { invalidateMergeSplitIfInRange } from "../data-mutations/08-invalidate-merge-split-if-in-range.js";
import { getDayStaffName } from "../pure/day-staff.js";
import { fmt } from "../pure/format-vn.js";
import { clampImportMoneyInt } from "../pure/report-text.js";
import { renderApp } from "../render-views/02-render-app.js";
import { activeBccsCcqDay, setActiveBccsCcqDay } from "../state/reports-import.js";
import { undoHistoryStack } from "../state/undo-auth-admin.js";
import { pushUndoState } from "../undo-auth-admin/01-undo-redo.js";
import { ensureStaffIdentityVerifiedOnView, getStaffEditBlockReason } from "../undo-auth-admin/06-get-staff-edit-block-reason.js";
import { addDayActivityLog } from "../undo-auth-admin/07-add-day-activity-log.js";
import { clearMgrTouchedStaffOverlays } from "./00-clear-mgr-touched-staff-overlays.js";
import { notifyBccsCcqModalResolved } from "./06b-extra-staff-modal.js";

/** @param {number} [idx] @param {boolean} [checked] */
export function onBccsCcqChkToggle(idx, checked) {
  const sel = document.querySelector(`.bccs-ccq-staff[data-idx="${idx}"]`);
  if (sel) {
    sel.disabled = !checked || isStaffCloudAccount();
    if (checked && !sel.disabled && Number(sel.value) < 0) sel.focus();
  }
}

export function closeBccsCcqModal() {
  setActiveBccsCcqDay(null);
  const bccsModalEl = document.getElementById("bccsCcqModal");
  if (bccsModalEl) {
    if (bccsModalEl.dataset) delete bccsModalEl.dataset.targetMk;
    bccsModalEl.classList.remove("open");
  }
  notifyBccsCcqModalResolved();
}

export function applyBccsCcqSelection() {
  if (activeBccsCcqDay === null) return;
  const bccsModalEl = document.getElementById("bccsCcqModal");
  const targetMk = (bccsModalEl && bccsModalEl.dataset) ? bccsModalEl.dataset.targetMk : "";
  if (targetMk && getMonthKey() !== targetMk) {
    uiAlert("⚠️ Bạn vừa chuyển sang tháng khác — đã hủy cập nhật CCQ để tránh ghi nhầm tháng!");
    closeBccsCcqModal();
    return;
  }
  const dayNum = activeBccsCcqDay;
  if (isDayLocked(dayNum)) {
    uiAlert(`🔒 Ngày ${dayNum} đang khóa chỉnh sửa!`);
    return;
  }
  const m = ensureMonth();
  const d = m.days[dayNum];
  if (!d || !Array.isArray(d.bccsCcqItems) || !d.bccsCcqItems.length) {
    closeBccsCcqModal();
    return;
  }

  const isStaffCcq = isStaffCloudAccount();
  if (isStaffCcq) {
    const blk = getStaffEditBlockReason(dayNum);
    if (blk) {
      if (blk.code === "unverified") { closeBccsCcqModal(); ensureStaffIdentityVerifiedOnView(); }
      else uiAlert(blk.msg);
      return;
    }
  }
  const myCcqIdx = isStaffCcq ? getActiveStaffSelfEditIdx(getMonthKey(), dayNum) : -1;
  if (isStaffCcq && myCcqIdx < 0) {
    closeBccsCcqModal();
    ensureStaffIdentityVerifiedOnView();
    return;
  }
  /** @type {{ checked: boolean; staffIdx: any; lockedOther: boolean }[]} */
  const selections = [];
  for (let i = 0; i < d.bccsCcqItems.length; i++) {
    const it = d.bccsCcqItems[i];
    if (isStaffCcq && it.status === "applied" && it.assignedStaffIdx >= 0 && it.assignedStaffIdx !== myCcqIdx) {
      selections.push({ checked: true, staffIdx: it.assignedStaffIdx, lockedOther: true });
      continue;
    }
    const chk = document.querySelector(`.bccs-ccq-chk[data-idx="${i}"]`);
    const sel = document.querySelector(`.bccs-ccq-staff[data-idx="${i}"]`);
    const checked = !!(chk && chk.checked);
    const staffIdx = isStaffCcq ? (checked ? myCcqIdx : -1) : (sel ? Number(sel.value) : -1);
    if (checked && (isNaN(staffIdx) || staffIdx < 0 || staffIdx > 8)) {
      uiAlert(`⚠️ Vui lòng chọn nhân viên cho dòng [${it.label || "Chuyển chủ quyền không cấp SIM"}] (${fmt(it.amount)} đ), hoặc bỏ tích ô Cộng? nếu không muốn cộng!`);
      if (sel) sel.focus();
      return;
    }
    selections.push({ checked, staffIdx, lockedOther: false });
  }

  const undoTopBefore = undoHistoryStack[undoHistoryStack.length - 1];
  pushUndoState(`Cập nhật Chuyển chủ quyền không cấp SIM → DV 098 (Ngày ${dayNum})`, null, dayNum);
  let anyChanged = false;
  const touchedSlots = new Set();
  /** @type {string[]} */
  const toastParts = [];

  d.bccsCcqItems.forEach((it, i) => {
    if (selections[i].lockedOther) return;
    const amt = clampImportMoneyInt(it.amount);
    const wasApplied = (it.status === "applied" && it.assignedStaffIdx >= 0 && it.assignedStaffIdx <= 8);
    const oldIdx = wasApplied ? it.assignedStaffIdx : -1;
    const { checked: nowChecked, staffIdx: newIdx } = selections[i];

    if (wasApplied && (!nowChecked || oldIdx !== newIdx)) {
      d.vals.dv098[oldIdx] = clampImportMoneyInt((Number(d.vals.dv098[oldIdx]) || 0) - amt);
      touchedSlots.add(oldIdx);
      anyChanged = true;
    }
    if (nowChecked && (!wasApplied || oldIdx !== newIdx)) {
      d.vals.dv098[newIdx] = clampImportMoneyInt((Number(d.vals.dv098[newIdx]) || 0) + amt);
      touchedSlots.add(newIdx);
      anyChanged = true;
    }

    const oldName = oldIdx >= 0 ? getDayStaffName(m, dayNum, oldIdx) : "";
    const newName = newIdx >= 0 ? getDayStaffName(m, dayNum, newIdx) : "";

    const ccqActorTag = isStaffCloudAccount() ? "[NV chọn CCQ]" : "[BCCS2 - CCQ không cấp SIM]";
    if (nowChecked && (!wasApplied || oldIdx !== newIdx)) {
      if (wasApplied && oldIdx !== newIdx) {
        addDayActivityLog(dayNum, `📡 ${ccqActorTag} Chuyển ${fmt(amt)}đ DV 098: ${oldName} → ${newName}`);
        toastParts.push(`${fmt(amt)}đ → ${newName}`);
      } else {
        addDayActivityLog(dayNum, `📡 ${ccqActorTag} +${fmt(amt)}đ → DV 098 (${newName})`);
        toastParts.push(`+${fmt(amt)}đ → ${newName}`);
      }
    } else if (wasApplied && !nowChecked) {
      addDayActivityLog(dayNum, `📡 ${ccqActorTag} Bỏ chọn trừ lại ${fmt(amt)}đ DV 098 (${oldName})`);
      toastParts.push(`Trừ lại ${fmt(amt)}đ (${oldName})`);
    } else if (!nowChecked && it.status === "pending") {
      anyChanged = true;
    }

    it.assignedStaffIdx = nowChecked ? newIdx : -1;
    it.status = nowChecked ? "applied" : (isStaffCcq ? "pending" : "skipped");
    it.applied = nowChecked;
  });

  if (anyChanged) {
    d.splitBM = null;
    d.splitDV = null;
    const mergeInv = (typeof invalidateMergeSplitIfInRange === "function") ? !!invalidateMergeSplitIfInRange(dayNum) : false;
    const mkNow = getMonthKey();
    if (!isStaffCcq && touchedSlots.size) clearMgrTouchedStaffOverlays(mkNow, dayNum, Array.from(touchedSlots));
    saveDB(mergeInv ? [`${mkNow}/day/${dayNum}`, `${mkNow}/meta`] : `${mkNow}/day/${dayNum}`);
    renderApp();
  } else if (undoHistoryStack.length && undoHistoryStack[undoHistoryStack.length - 1] !== undoTopBefore) {
    undoHistoryStack.pop();
  }
  closeBccsCcqModal();
  if (toastParts.length) {
    showQuickToast(`📡 DV 098 (CCQ không cấp SIM): ${toastParts.join(" • ")}`);
  } else {
    showQuickToast("ℹ️ Đã lưu trạng thái Chuyển chủ quyền không cấp SIM");
  }
}
