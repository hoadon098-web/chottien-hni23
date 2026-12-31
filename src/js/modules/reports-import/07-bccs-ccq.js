// @chunk reports
import { emitSignal } from "../core/signals.js";
import { getMonthKey } from "../core/01-core-dialogs-state.js";
import { saveDB } from "../core/01-save-db.js";
import { ensureMonth, isDayLocked } from "../core/02-month-day-calc.js";
import { isStaffCloudAccount } from "../core/session-role.js";
import { getActiveStaffSelfEditIdx } from "../core/staff-self-edit.js";
import { uiAlert } from "../core/ui-dialogs.js";
import { showQuickToast } from "../core/ui-toast.js";
import { invalidateMergeSplitIfInRange } from "../core/merge-split.js";
import { getDayStaffName, slotOf } from "../pure/day-staff.js";
import { fmt } from "../pure/format-vn.js";
import { clampImportMoneyInt } from "../pure/report-text.js";
import { activeBccsCcqDay, setActiveBccsCcqDay } from "../state/reports-import.js";
import { undoHistoryStack } from "../state/undo.js";
import { ensureStaffIdentityVerifiedOnView } from "../session/06-get-staff-edit-block-reason.js";
import { getStaffEditBlockReason } from "../core/edit-guards.js";
import { addDayActivityLog } from "../core/activity-log.js";
import { clearMgrTouchedStaffOverlays } from "../core/cloud-marks.js";
import { notifyBccsCcqModalResolved } from "./06b-extra-staff-modal.js";
import { dropDaySplit } from "../pure/day-split.js";

/** V29.1: giá trị ô chọn người khi Quản lý chủ động bỏ qua khoản. Ô chưa chọn (-1) là để sau: khoản vẫn chờ và app nhắc tiếp. */
const CCQ_PICK_SKIP = -2;

/** @param {number} idx @param {boolean} checked */
export function onBccsCcqChkToggle(idx, checked) {
  const sel = document.querySelector(`.bccs-ccq-staff[data-idx="${idx}"]`);
  if (!sel) return;
  if (isStaffCloudAccount()) { sel.disabled = true; return; }
  // Bỏ tích: khoản đang chờ thì vẫn chờ, khoản đã cộng thì thành bỏ qua. Tích lại: trở về người đang nhận.
  if (!checked) sel.value = sel.dataset?.off || "-1";
  else if (Number(sel.value) < 0) {
    sel.value = sel.dataset?.on || "-1";
    if (Number(sel.value) < 0) sel.focus();
  }
}

/** Chọn người thì tự tích ô Cộng?, chọn để sau hoặc bỏ qua thì tự bỏ tích. @param {number} idx @param {string} value */
export function onBccsCcqStaffPick(idx, value) {
  const chk = document.querySelector(`.bccs-ccq-chk[data-idx="${idx}"]`);
  if (chk) chk.checked = Number(value) >= 0;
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
  /** @type {{ checked: boolean; staffIdx: number; lockedOther: boolean; status: "applied" | "pending" | "skipped" }[]} */
  const selections = [];
  let unpickedIdx = -1; // dòng đầu tiên Quản lý tích mà chưa chọn người
  for (let i = 0; i < d.bccsCcqItems.length; i++) {
    const it = d.bccsCcqItems[i];
    if (isStaffCcq && it.status === "applied" && slotOf(it.assignedStaffIdx) >= 0 && it.assignedStaffIdx !== myCcqIdx) {
      selections.push({ checked: true, staffIdx: slotOf(it.assignedStaffIdx), lockedOther: true, status: "applied" });
      continue;
    }
    const chk = document.querySelector(`.bccs-ccq-chk[data-idx="${i}"]`);
    const sel = document.querySelector(`.bccs-ccq-staff[data-idx="${i}"]`);
    const ticked = !!(chk && chk.checked);
    const picked = isStaffCcq ? (ticked ? myCcqIdx : -1) : (sel ? Number(sel.value) : -1);
    const checked = ticked && picked >= 0 && picked <= 8;
    if (ticked && !checked && unpickedIdx < 0) unpickedIdx = i;
    // V29.1: chỉ "bỏ qua" khi Quản lý chọn bỏ qua hoặc gỡ khoản đã cộng. Chưa biết người nhận thì khoản vẫn chờ, app nhắc tiếp.
    const skip = !isStaffCcq && !ticked && (picked === CCQ_PICK_SKIP || it.status === "applied");
    selections.push({ checked, staffIdx: checked ? picked : -1, lockedOther: false, status: checked ? "applied" : (skip ? "skipped" : "pending") });
  }
  if (unpickedIdx >= 0) {
    const it = d.bccsCcqItems[unpickedIdx];
    // Còn dòng khác vừa được chọn thì lưu dòng đó, dòng này để chờ. Không có gì để lưu thì nhắc chọn người.
    const hasOther = selections.some((s, i) => !s.lockedOther && i !== unpickedIdx
      && (s.status !== d.bccsCcqItems[i].status || (s.checked && s.staffIdx !== slotOf(d.bccsCcqItems[i].assignedStaffIdx))));
    if (it.status === "applied" || !hasOther) {
      uiAlert(`⚠️ Vui lòng chọn nhân viên cho dòng [${it.label || "Chuyển chủ quyền không cấp SIM"}] (${fmt(it.amount)} đ). Chưa biết ai làm thì bấm "Để sau", app sẽ nhắc lại.`);
      document.querySelector(`.bccs-ccq-staff[data-idx="${unpickedIdx}"]`)?.focus();
      return;
    }
  }

  const undoTopBefore = undoHistoryStack[undoHistoryStack.length - 1];
  emitSignal("undoPoint", `Cập nhật Chuyển chủ quyền không cấp SIM → DV 098 (Ngày ${dayNum})`, null, dayNum);
  let anyChanged = false;
  const touchedSlots = new Set();
  /** @type {string[]} */
  const toastParts = [];

  d.bccsCcqItems.forEach((it, i) => {
    if (selections[i].lockedOther) return;
    const amt = clampImportMoneyInt(it.amount);
    const wasApplied = (it.status === "applied" && slotOf(it.assignedStaffIdx) >= 0 && slotOf(it.assignedStaffIdx) <= 8);
    const oldIdx = wasApplied ? slotOf(it.assignedStaffIdx) : -1;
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
    } else if (it.status !== selections[i].status) {
      anyChanged = true;
      if (!isStaffCcq) addDayActivityLog(dayNum, `📡 ${ccqActorTag} ${selections[i].status === "skipped" ? "Bỏ qua, không nhắc nữa" : "Chờ chọn nhân viên"}: ${fmt(amt)}đ`);
    }

    it.assignedStaffIdx = nowChecked ? newIdx : -1;
    it.status = selections[i].status;
    it.applied = nowChecked;
  });

  if (anyChanged) {
    dropDaySplit(d);
    const mergeInv = !!invalidateMergeSplitIfInRange(dayNum);
    const mkNow = getMonthKey();
    if (!isStaffCcq && touchedSlots.size) clearMgrTouchedStaffOverlays(mkNow, dayNum, Array.from(touchedSlots));
    saveDB(mergeInv ? [`${mkNow}/day/${dayNum}`, `${mkNow}/meta`] : `${mkNow}/day/${dayNum}`);
    emitSignal("render");
  } else if (undoHistoryStack.length && undoHistoryStack[undoHistoryStack.length - 1] !== undoTopBefore) {
    undoHistoryStack.pop();
  }
  closeBccsCcqModal();
  const waiting = isStaffCcq ? 0 : d.bccsCcqItems.filter(it => it.status === "pending").length;
  if (waiting) toastParts.push(`Còn ${waiting} khoản chưa chọn nhân viên, app sẽ nhắc tiếp`);
  if (toastParts.length) {
    showQuickToast(`📡 DV 098 (CCQ không cấp SIM): ${toastParts.join(" • ")}`);
  } else {
    showQuickToast("ℹ️ Đã lưu trạng thái Chuyển chủ quyền không cấp SIM");
  }
}
