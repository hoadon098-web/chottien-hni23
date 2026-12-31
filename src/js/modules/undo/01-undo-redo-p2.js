// Phần 2 của 01-undo-redo.js (V22.0: tách để mỗi file dưới 450 dòng code). File này chỉ import từ file gốc, file gốc không import ngược lại.
import { emitSignal } from "../core/signals.js";
import { clearCloudStaffSlotOverlay } from "../core/cloud-marks.js";
import { saveDB } from "../core/01-save-db.js";
import { ensureMonth } from "../core/02-month-day-calc.js";
import { isManagerActingAsStaff, isStaffCloudAccount } from "../core/session-role.js";
import { getActiveStaffSelfEditIdx } from "../core/staff-self-edit.js";
import { uiAlert } from "../core/ui-dialogs.js";
import { showQuickToast } from "../core/ui-toast.js";
import { focusByFid } from "../core/safe-render.js";
import { MAX_UNDO_STEPS } from "../pure/app-keys.js";
import { extractDayForCloud } from "../pure/sync-core.js";
import { extractStaffSlotSlice } from "../pure/sync-slot-projection.js";
import { cloudUser } from "../state/session.js";
import { currentMonth, currentYear, db, setCurrentMonth, setCurrentTab, setCurrentYear } from "../state/core.js";
import { applyRemoteDeltasToDay, applyRemoteDeltasToMeta } from "../core/undo-remote-delta.js";
import { redoHistoryStack, setIsUndoRedoApplying, undoHistoryStack } from "../state/undo.js";
import { applyUndoRedoDayScope, captureUndoPayload, restoreStaffSlotInDay } from "./01-undo-redo.js";
import { ensureStaffIdentityVerifiedOnView } from "../session/06-get-staff-edit-block-reason.js";
import { isStaffSlotSoftLocked } from "../core/edit-guards.js";
import { getStaffDayEditRestriction } from "../core/staff-day-window.js";

/** @param {boolean} isUndo @param {HniUndoEntry} entry */
export function applyUndoRedoEntry(entry, isUndo) {
  if (!entry || !entry.snapshotJson) return false;
  setIsUndoRedoApplying(true);
  try {
    const revertEntry = () => {
      if (isUndo) { redoHistoryStack.pop(); undoHistoryStack.push(entry); }
      else { undoHistoryStack.pop(); redoHistoryStack.push(entry); }
    };
    const curState = captureUndoPayload(entry.scope === "day" ? entry.dayNum : (entry.scope === "meta" ? "meta" : null), entry);
    curState.label = entry.label;
    curState.focusFid = entry.focusFid;
    if (isUndo) {
      redoHistoryStack.push(curState);
      if (redoHistoryStack.length > MAX_UNDO_STEPS) redoHistoryStack.shift();
    } else {
      undoHistoryStack.push(curState);
      if (undoHistoryStack.length > MAX_UNDO_STEPS) undoHistoryStack.shift();
    }

    const staffModeUndo = isStaffCloudAccount();
    /** @type {string | string[]} */
    let dirtySaveHint = "all";
    let undoKeptNote = "";

    // Ngữ cảnh cho 2 nhánh khôi phục (ngày / cả tháng): trả về false = hủy (đã tự trả lại trạng thái).
    const uctx = {
      entry, revertEntry, staffModeUndo,
      get dirtySaveHint() { return dirtySaveHint; }, set dirtySaveHint(v) { dirtySaveHint = v; },
      get undoKeptNote() { return undoKeptNote; }, set undoKeptNote(v) { undoKeptNote = v; },
    };

    if (entry.scope === "meta") {
      if (staffModeUndo) {
        uiAlert("🚫 Nhân viên không được hoàn tác cài đặt tháng.");
        revertEntry();
        return false;
      }
      const targetM = db[entry.mk] || ensureMonth();
      const restoredMeta = applyRemoteDeltasToMeta(entry, JSON.parse(entry.snapshotJson));
      ["defaultSatSubmit", "depositorKey", "prevERP", "prevDV", "holidays", "staff", "customDepositors", "mergeFrom", "mergeTo", "mergeSplitBM", "mergeSplitDV"].forEach(k => {
        if (restoredMeta[k] !== undefined) targetM[k] = restoredMeta[k];
      });
      targetM.bankDeps = restoredMeta.bankDeps || null; // V15.1
      dirtySaveHint = `${entry.mk}/meta`;
    } else if (entry.scope === "day" && entry.dayNum && entry.dayNum >= 1 && entry.dayNum <= 31) {
      if (applyUndoRedoDayScope(uctx) === false) return false;
    } else {
      if (applyUndoRedoMonthScope(uctx) === false) return false;
    }
    const monthChanged = (currentMonth !== entry.month || currentYear !== entry.year);
    setCurrentMonth(entry.month);
    setCurrentYear(entry.year);
    const selM = document.getElementById("selMonth");
    const inpY = document.getElementById("inpYear");
    if (selM) selM.value = String(currentMonth);
    if (inpY) inpY.value = currentYear;
    if (entry.tab) setCurrentTab(entry.tab);

    saveDB(dirtySaveHint);
    if (monthChanged && cloudUser) emitSignal("cloudListen");
    emitSignal("renderTabs");
    emitSignal("render");
    const fid = entry.focusFid;
    if (fid) {
      requestAnimationFrame(() => focusByFid(fid));
    }

    const rem = undoHistoryStack.length;
    if (isUndo) {
      showQuickToast(`↩ Đã hoàn tác: ${entry.label} (Ctrl+Z • còn ${rem} bước)${undoKeptNote ? " • " + undoKeptNote : ""}`);
    } else {
      showQuickToast(`↪ Đã làm lại: ${entry.label} (Ctrl+Y)`);
    }
    return true;
  } catch (err) {
    console.warn("applyUndoRedoEntry error:", err);
    return false;
  } finally {
    setIsUndoRedoApplying(false);
  }
}
// Hoàn tác / làm lại phạm vi cả tháng: với NV chỉ khôi phục cột của mình ở các ngày còn được sửa.
// Trả về false khi phải hủy (đã tự trả lại bước hoàn tác).
/** @param {HniUndoCtx} uctx */
export function applyUndoRedoMonthScope(uctx) {
  const prevMonthObj = db[uctx.entry.mk] || null;
  const restoredMonthObj = JSON.parse(uctx.entry.snapshotJson);
  Object.assign(restoredMonthObj, applyRemoteDeltasToMeta(uctx.entry, restoredMonthObj));
  let keptStaffCols = 0;
  for (let di = 1; di <= 31; di++) {
    if (!restoredMonthObj.days?.[di]) continue;
    const { day, slots } = applyRemoteDeltasToDay(uctx.entry, di, restoredMonthObj.days[di]);
    restoredMonthObj.days[di] = day;
    keptStaffCols += slots.size;
  }
  if (uctx.staffModeUndo && prevMonthObj && prevMonthObj.days && restoredMonthObj.days) {
    const changedDays = [];
    let anySlotResolved = false;
    for (let di = 1; di <= 31; di++) {
      const curDay = prevMonthObj.days[di];
      const resDay = restoredMonthObj.days[di];
      if (!curDay || !resDay) continue;
      const daySlot = getActiveStaffSelfEditIdx(uctx.entry.mk, di);
      if (daySlot < 0) continue;
      anySlotResolved = true;
      const curSlice = JSON.stringify(extractStaffSlotSlice(curDay, daySlot));
      const resSlice = JSON.stringify(extractStaffSlotSlice(resDay, daySlot));
      if (curSlice !== resSlice) {
        if (curDay.locked) {
          uiAlert(`🔒 Ngày ${di} đã được khóa sổ — không thể hoàn tác!`);
          uctx.revertEntry();
          return false;
        }
        if (!isManagerActingAsStaff()) {
          const dr = getStaffDayEditRestriction(uctx.entry.year, uctx.entry.month, di);
          if (!dr.allowed) {
            uiAlert("🔒 " + dr.msg);
            uctx.revertEntry();
            return false;
          }
        }
        if (isStaffSlotSoftLocked(di, daySlot)) {
          uiAlert(`✅ Bạn đã xác nhận chốt tiền Ngày ${di} — bấm [✏️ Mở sửa lại] trước khi hoàn tác.`);
          uctx.revertEntry();
          return false;
        }
        changedDays.push({ di, slot: daySlot });
      }
    }
    if (!anySlotResolved && getActiveStaffSelfEditIdx(uctx.entry.mk) < 0) {
      uctx.revertEntry();
      ensureStaffIdentityVerifiedOnView();
      return false;
    }
    changedDays.forEach(({ di, slot }) => { restoreStaffSlotInDay(prevMonthObj.days[di], restoredMonthObj.days[di], slot); });
    uctx.dirtySaveHint = changedDays.map(x => `${uctx.entry.mk}/day/${x.di}`);
  } else {
    let keptLockedDays = 0;
    if (prevMonthObj && prevMonthObj.days) {
      if (!restoredMonthObj.days || typeof restoredMonthObj.days !== "object") restoredMonthObj.days = {};
      for (let di = 1; di <= 31; di++) {
        const pD = prevMonthObj.days[di];
        if (!pD) continue;
        // Ctrl+Z cả tháng KHÔNG mở khóa ngày đang khóa sổ (mở khóa phải qua nút 🔓 có mật khẩu / giới hạn Admin)
        if (pD.locked) {
          if (JSON.stringify(extractDayForCloud(pD)) !== JSON.stringify(extractDayForCloud(restoredMonthObj.days[di]))) keptLockedDays++;
          restoredMonthObj.days[di] = pD;
          continue;
        }
        const rD = restoredMonthObj.days[di];
        if (!rD) continue;
        const pDMerged = pD.slotMergedAt;
        if (pDMerged && typeof pDMerged === "object") {
          const ms = { ...(rD.slotMergedAt || {}) };
          Object.keys(pDMerged).forEach(k => { ms[k] = Math.max(Number(ms[k]) || 0, Number(pDMerged[k]) || 0); });
          rD.slotMergedAt = ms;
        }
        if (Number(pD.sharedMergedAt) > 0 || Number(rD.sharedMergedAt) > 0) {
          rD.sharedMergedAt = Math.max(Number(pD.sharedMergedAt) || 0, Number(rD.sharedMergedAt) || 0);
        }
      }
    }
    if (keptLockedDays || keptStaffCols) {
      uctx.undoKeptNote = [keptLockedDays ? `giữ nguyên ${keptLockedDays} ngày đang khóa sổ (mở khóa bằng nút 🔓)` : "", keptStaffCols ? `giữ số NV vừa gửi ở ${keptStaffCols} cột` : ""].filter(Boolean).join(", ");
    }
    db[uctx.entry.mk] = restoredMonthObj;
    // Hoàn tác cả tháng cũng gộp 3 chiều từng ô (không ép ghi đè) -> không xóa số liệu máy khác vừa nhập
    const undoKeys = [`${uctx.entry.mk}/meta`];
    for (let di = 1; di <= 31; di++) {
      const curS = JSON.stringify(extractDayForCloud(prevMonthObj?.days?.[di]));
      const resS = JSON.stringify(extractDayForCloud(restoredMonthObj.days?.[di]));
      if (curS !== resS) {
        undoKeys.push(`${uctx.entry.mk}/day/${di}`);
        for (let sI = 0; sI < 9; sI++) clearCloudStaffSlotOverlay(uctx.entry.mk, di, sI);
      }
    }
    uctx.dirtySaveHint = undoKeys;
  }
}
export function performAppUndo() {
  if (document.body.classList.contains("app-locked") || document.body.classList.contains("cloud-gate-locked")) return false;
  const entry = undoHistoryStack.pop();
  if (!entry) {
    showQuickToast("ℹ️ Không còn thao tác nào để hoàn tác (Ctrl + Z)");
    return false;
  }
  return applyUndoRedoEntry(entry, true);
}
export function performAppRedo() {
  if (document.body.classList.contains("app-locked") || document.body.classList.contains("cloud-gate-locked")) return false;
  const entry = redoHistoryStack.pop();
  if (!entry) {
    showQuickToast("ℹ️ Không còn thao tác nào để làm lại (Ctrl + Y)");
    return false;
  }
  return applyUndoRedoEntry(entry, false);
}
/** @param {Element | null} el */
export function isActiveInputDirtyForNativeUndo(el) {
  if (!el) return false;
  if (el.tagName === "TEXTAREA") return true;
  if (el.tagName !== "INPUT") return false;
  if (["button", "checkbox", "radio", "submit", "file"].includes(el.type)) return false;
  // Nếu đang mở modal mật khẩu / cloud / tìm kiếm -> nhường Ctrl+Z mặc định của ô text đó
  if (el.closest(".modal-backdrop.open") && !el.closest("#monthSettingsModal") && !el.closest("#staffPopupBackdrop")) return true;
  // Nếu ô đang gõ dở (khác với giá trị ban đầu lúc focus vào ô) -> nhường Ctrl+Z cho trình duyệt sửa ký tự đang gõ
  if (el.dataset && el.dataset.prevVal !== undefined) {
    const curNorm = el.value.trim() === "" ? "0" : el.value.trim();
    const prevRaw = String(el.dataset.prevVal).trim();
    if (curNorm !== prevRaw) return true;
  }
  return false;
}
