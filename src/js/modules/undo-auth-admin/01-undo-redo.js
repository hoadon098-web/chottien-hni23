import { BM_ROWS, DV_ROWS } from "../pure/app-constants.js";
import { MAX_UNDO_STEPS, REPORT_AUTO_KEYS, STAFF_ALWAYS_OPEN_KEYS } from "../pure/app-keys.js";
import { clearCloudStaffSlotOverlay } from "../cloud-sync/06-remote-apply.js";
import { cloudUser } from "../state/cloud-sync.js";
import { createEmptyDay } from "../pure/data-sanitize.js";
import { currentMonth, currentTab, currentYear, db, setCurrentMonth, setCurrentTab, setCurrentYear } from "../state/core.js";
import { getMonthKey, saveDB } from "../core/01-core-dialogs-state.js";
import { ensureMonth } from "../core/02-month-day-calc.js";
import { ensureStaffIdentityVerifiedOnView, getActiveStaffSelfEditIdx, getStaffDayEditRestriction, isStaffCloudAccount, isStaffSlotSoftLocked } from "./06-staff-code-unlock.js";
import { extractDayForCloud, extractMonthMetaForCloud } from "../pure/sync-core.js";
import { extractStaffSlotSlice } from "../pure/sync-slot-projection.js";
import { focusByFid } from "../data-mutations/04-data-mutations.js";
import { invalidateMergeSplitIfInRange } from "../data-mutations/08-debt-split-month-cfg.js";
import { isEffectiveReportRowsLocked, isManagerActingAsStaff } from "./07-act-as-staff.js";
import { isUndoRedoApplying, redoHistoryStack, setIsUndoRedoApplying, setRedoHistoryStack, undoHistoryStack, undoStaffSlotArrivalAt } from "../state/undo-auth-admin.js";
import { attachCloudRealtimeListeners } from "../cloud-sync/09-realtime-listeners.js";
import { renderApp, renderTabs } from "../render-views/02-render-views.js";
import { showQuickToast } from "../print-export-storage/03-export-excel-json.js";
import { uiAlert } from "../core/ui-dialogs.js";

// ==================== HỆ THỐNG HOÀN TÁC NHANH CTRL + Z / CTRL + Y ====================
export function noteRemoteStaffSlotArrival(mk, dk, slot) {
  const s = Number(slot);
  if (!(s >= 0 && s <= 8)) return;
  undoStaffSlotArrivalAt[`${mk}/${dk}/${s}`] = Date.now();
}
export function staffSlotArrivedAfter(mk, dk, slot, ts) {
  return (Number(undoStaffSlotArrivalAt[`${mk}/${dk}/${Number(slot)}`]) || 0) > (Number(ts) || 0);
}

export function captureUndoPayload(dayScopeNum) {
  const mk = getMonthKey();
  const m = ensureMonth();
  if (dayScopeNum === "meta") {
    const metaSnap = (typeof extractMonthMetaForCloud === "function")
      ? extractMonthMetaForCloud(m)
      : {
          defaultSatSubmit: m.defaultSatSubmit,
          depositorKey: m.depositorKey,
          prevERP: m.prevERP,
          prevDV: m.prevDV,
          holidays: Array.isArray(m.holidays) ? [...m.holidays] : [],
          staff: JSON.parse(JSON.stringify(m.staff || [])),
          customDepositors: m.customDepositors ? JSON.parse(JSON.stringify(m.customDepositors)) : {},
          mergeFrom: m.mergeFrom,
          mergeTo: m.mergeTo,
          mergeSplitBM: m.mergeSplitBM ? [...m.mergeSplitBM] : null,
          mergeSplitDV: m.mergeSplitDV ? [...m.mergeSplitDV] : null
        };
    return {
      scope: "meta",
      dayNum: null,
      at: Date.now(),
      mk,
      month: currentMonth,
      year: currentYear,
      tab: currentTab,
      snapshotJson: JSON.stringify(metaSnap)
    };
  }
  if (typeof dayScopeNum === "number" && dayScopeNum >= 1 && dayScopeNum <= 31 && m.days && m.days[dayScopeNum]) {
    const dayClone = { ...m.days[dayScopeNum] };
    delete dayClone.undoSnapshot;
    return {
      scope: "day",
      dayNum: dayScopeNum,
      at: Date.now(),
      mk,
      month: currentMonth,
      year: currentYear,
      tab: currentTab,
      snapshotJson: JSON.stringify(dayClone)
    };
  }
  return {
    scope: "month",
    dayNum: null,
    at: Date.now(),
    mk,
    month: currentMonth,
    year: currentYear,
    tab: currentTab,
    snapshotJson: JSON.stringify(m)
  };
}

export function pushUndoState(actionLabel, focusFid, dayScopeNum) {
  if (isUndoRedoApplying) return;
  try {
    let effDay = dayScopeNum;
    if (effDay === undefined && typeof focusFid === "string") {
      const mFid = focusFid.match(/^(?:v|sd|sp|debt|meta|stnote)-(\d+)-/);
      if (mFid) effDay = Number(mFid[1]);
    }
    const entry = captureUndoPayload(effDay);
    entry.label = actionLabel || "thao tác vừa nhập";
    entry.focusFid = focusFid || null;
    undoHistoryStack.push(entry);
    if (undoHistoryStack.length > MAX_UNDO_STEPS) undoHistoryStack.shift();
    setRedoHistoryStack([]);
  } catch (err) {
    console.warn("pushUndoState error:", err);
  }
}

export function restoreStaffSlotInDay(curDay, restoredDay, myIdx) {
  if (!curDay || !restoredDay || myIdx < 0 || myIdx > 8) return false;
  if (!curDay.vals || typeof curDay.vals !== "object") curDay.vals = {};
  [...BM_ROWS, ...DV_ROWS].forEach(r => {
    if (!Array.isArray(curDay.vals[r.key]) || curDay.vals[r.key].length !== 9) curDay.vals[r.key] = Array(9).fill(0);
    if (restoredDay.vals && Array.isArray(restoredDay.vals[r.key])) {
      curDay.vals[r.key][myIdx] = Number(restoredDay.vals[r.key][myIdx]) || 0;
    }
    const lk = `${r.key}-${myIdx}`;
    if (!curDay.calcLog || typeof curDay.calcLog !== "object") curDay.calcLog = {};
    if (restoredDay.calcLog && restoredDay.calcLog[lk] !== undefined) {
      curDay.calcLog[lk] = JSON.parse(JSON.stringify(restoredDay.calcLog[lk]));
    } else {
      delete curDay.calcLog[lk];
    }
  });
  if (!Array.isArray(curDay.staffDenoms) || curDay.staffDenoms.length !== 9) {
    curDay.staffDenoms = Array.from({ length: 9 }, () => Array(9).fill(0));
  }
  if (Array.isArray(restoredDay.staffDenoms) && Array.isArray(restoredDay.staffDenoms[myIdx])) {
    curDay.staffDenoms[myIdx] = restoredDay.staffDenoms[myIdx].map(x => Number(x) || 0);
  }
  if (!Array.isArray(curDay.staffNotes) || curDay.staffNotes.length !== 9) curDay.staffNotes = Array(9).fill("");
  if (Array.isArray(restoredDay.staffNotes)) {
    curDay.staffNotes[myIdx] = String(restoredDay.staffNotes[myIdx] || "");
  }
  if (!Array.isArray(curDay.staffShifts) || curDay.staffShifts.length !== 9) curDay.staffShifts = Array(9).fill("ca2");
  if (Array.isArray(restoredDay.staffShifts)) {
    curDay.staffShifts[myIdx] = restoredDay.staffShifts[myIdx] === "ca1" ? "ca1" : "ca2";
  }
  if (!Array.isArray(curDay.staffConfirms) || curDay.staffConfirms.length !== 9) curDay.staffConfirms = Array(9).fill(null);
  if (Array.isArray(restoredDay.staffConfirms)) {
    const cf = restoredDay.staffConfirms[myIdx];
    curDay.staffConfirms[myIdx] = cf ? JSON.parse(JSON.stringify(cf)) : null;
  }
  if (!Array.isArray(curDay.ckClaims) || curDay.ckClaims.length !== 9) curDay.ckClaims = Array.from({ length: 9 }, () => []);
  if (Array.isArray(restoredDay.ckClaims)) {
    curDay.ckClaims[myIdx] = Array.isArray(restoredDay.ckClaims[myIdx]) ? [...restoredDay.ckClaims[myIdx]] : [];
  }
  if (!Array.isArray(curDay.cardClaims) || curDay.cardClaims.length !== 9) curDay.cardClaims = Array.from({ length: 9 }, () => []);
  if (Array.isArray(restoredDay.cardClaims)) {
    curDay.cardClaims[myIdx] = Array.isArray(restoredDay.cardClaims[myIdx]) ? JSON.parse(JSON.stringify(restoredDay.cardClaims[myIdx])) : [];
  }
  if (Array.isArray(restoredDay.cardItems)) {
    const others = (Array.isArray(curDay.cardItems) ? curDay.cardItems : []).filter(it => !it || Number(it.staffIdx) !== myIdx);
    const mine = restoredDay.cardItems.filter(it => it && Number(it.staffIdx) === myIdx).map(it => JSON.parse(JSON.stringify(it)));
    curDay.cardItems = others.concat(mine);
  }
  if (Array.isArray(curDay.bccsCcqItems) && Array.isArray(restoredDay.bccsCcqItems)) {
    const resMap = new Map(restoredDay.bccsCcqItems.filter(x => x && x.id).map(x => [x.id, x]));
    curDay.bccsCcqItems.forEach(it => {
      if (!it || !it.id) return;
      const rIt = resMap.get(it.id);
      if (!rIt) return;
      const curOwner = Number(it.assignedStaffIdx);
      const resOwner = Number(rIt.assignedStaffIdx);
      if ((curOwner === myIdx && (resOwner === -1 || resOwner === myIdx)) || (curOwner === -1 && resOwner === myIdx)) {
        it.assignedStaffIdx = resOwner;
        it.status = rIt.status || (resOwner >= 0 ? "applied" : "pending");
        it.applied = !!rIt.applied;
      }
    });
  }
  curDay.splitBM = null;
  curDay.splitDV = null;
  return true;
}

export function applyUndoRedoEntry(entry, isUndo) {
  if (!entry || !entry.snapshotJson) return false;
  setIsUndoRedoApplying(true);
  try {
    const revertEntry = () => {
      if (isUndo) { redoHistoryStack.pop(); undoHistoryStack.push(entry); }
      else { undoHistoryStack.pop(); redoHistoryStack.push(entry); }
    };
    const curState = captureUndoPayload(entry.scope === "day" ? entry.dayNum : (entry.scope === "meta" ? "meta" : null));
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
      const restoredMeta = JSON.parse(entry.snapshotJson);
      ["defaultSatSubmit", "depositorKey", "prevERP", "prevDV", "holidays", "staff", "customDepositors", "mergeFrom", "mergeTo", "mergeSplitBM", "mergeSplitDV"].forEach(k => {
        if (restoredMeta[k] !== undefined) targetM[k] = restoredMeta[k];
      });
      targetM.bankDeps = restoredMeta.bankDeps || null; // V15.1
      dirtySaveHint = `${entry.mk}/meta`;
    } else if (entry.scope === "day" && entry.dayNum >= 1 && entry.dayNum <= 31) {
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
    if (monthChanged && cloudUser) attachCloudRealtimeListeners();
    renderTabs();
    renderApp();
    if (entry.focusFid) {
      requestAnimationFrame(() => focusByFid(entry.focusFid));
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

// Hoàn tác / làm lại phạm vi 1 ngày: kiểm tra ngày khóa sổ / hạn sửa / cột NV rồi khôi phục dữ liệu ngày.
// Trả về false khi phải hủy (đã tự trả lại bước hoàn tác).
export function applyUndoRedoDayScope(uctx) {
  const targetM = db[uctx.entry.mk] || ensureMonth();
  const di = uctx.entry.dayNum;
  const curDay = targetM.days?.[di] || createEmptyDay();
  if (curDay.locked) {
    uiAlert(`🔒 Ngày ${di} đã được khóa sổ — hãy mở khóa trước khi hoàn tác!`);
    uctx.revertEntry();
    return false;
  }
  const restoredDay = JSON.parse(uctx.entry.snapshotJson);
  if (uctx.staffModeUndo) {
    // Chống mất dữ liệu của đồng nghiệp khi NV bấm Ctrl+Z: chỉ khôi phục đúng cột & bảng kê của NV đã xác nhận!
    const myIdx = getActiveStaffSelfEditIdx(uctx.entry.mk, di);
    if (myIdx < 0) {
      uctx.revertEntry();
      ensureStaffIdentityVerifiedOnView();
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
    if (typeof isStaffSlotSoftLocked === "function" && isStaffSlotSoftLocked(di, myIdx)) {
      uiAlert(`✅ Bạn đã xác nhận chốt tiền Ngày ${di} — bấm [✏️ Mở sửa lại] trước khi hoàn tác.`);
      uctx.revertEntry();
      return false;
    }
    const fid = String(uctx.entry.focusFid || "");
    let staffSingleApplied = false;
    if (fid) {
      const mVal = fid.match(/^v-\d+-([a-z0-9_]+)-(\d+)$/);
      const mSd = fid.match(/^sd-\d+-(\d+)-(\d+)$/);
      const mStn = fid.match(/^stnote-\d+-(\d+)$/);
      if (mVal) {
        const rowK = mVal[1], sI = Number(mVal[2]);
        if (sI !== myIdx || (typeof STAFF_ALWAYS_OPEN_KEYS !== "undefined" && !STAFF_ALWAYS_OPEN_KEYS.has(rowK))) {
          showQuickToast("🛡️ Dòng này đang khóa trên giao diện Nhân viên — không thể hoàn tác!");
          uctx.revertEntry();
          return false;
        }
        if (curDay.vals?.[rowK] && restoredDay.vals?.[rowK]) {
          curDay.vals[rowK][myIdx] = Number(restoredDay.vals[rowK][myIdx]) || 0;
          if (rowK === "ck_dv" && Array.isArray(restoredDay.ckClaims?.[myIdx])) {
            if (!Array.isArray(curDay.ckClaims) || curDay.ckClaims.length !== 9) curDay.ckClaims = Array.from({ length: 9 }, () => []);
            curDay.ckClaims[myIdx] = [...restoredDay.ckClaims[myIdx]];
          }
          const lk = `${rowK}-${myIdx}`;
          if (!curDay.calcLog || typeof curDay.calcLog !== "object") curDay.calcLog = {};
          if (restoredDay.calcLog && restoredDay.calcLog[lk] !== undefined) curDay.calcLog[lk] = JSON.parse(JSON.stringify(restoredDay.calcLog[lk]));
          else delete curDay.calcLog[lk];
          curDay.splitBM = null; curDay.splitDV = null;
          staffSingleApplied = true;
        }
      } else if (mSd) {
        const sI = Number(mSd[1]), dI = Number(mSd[2]);
        if (sI !== myIdx) {
          showQuickToast("🛡️ Bảng kê này không thuộc cột của bạn!");
          uctx.revertEntry();
          return false;
        }
        if (Array.isArray(restoredDay.staffDenoms?.[myIdx]) && Array.isArray(curDay.staffDenoms?.[myIdx])) {
          curDay.staffDenoms[myIdx][dI] = Number(restoredDay.staffDenoms[myIdx][dI]) || 0;
          curDay.splitBM = null; curDay.splitDV = null;
          staffSingleApplied = true;
        }
      } else if (mStn) {
        const sI = Number(mStn[1]);
        if (sI !== myIdx) {
          showQuickToast("🛡️ Ghi chú này không thuộc cột của bạn!");
          uctx.revertEntry();
          return false;
        }
        if (Array.isArray(restoredDay.staffNotes)) {
          if (!Array.isArray(curDay.staffNotes) || curDay.staffNotes.length !== 9) curDay.staffNotes = Array(9).fill("");
          curDay.staffNotes[myIdx] = String(restoredDay.staffNotes[myIdx] || "");
          staffSingleApplied = true;
        }
      }
    }
    if (!staffSingleApplied) {
      restoreStaffSlotInDay(curDay, restoredDay, myIdx);
    }
    targetM.days[di] = curDay;
    uctx.dirtySaveHint = `${uctx.entry.mk}/day/${di}`;
  } else {
    // Với Quản lý: nếu là hoàn tác 1 ô đơn lẻ (focusFid) -> chỉ khôi phục đúng ô đó để KHÔNG ghi đè dữ liệu NV khác đang nhập song song!
    let appliedSingleField = false;
    const touchedSlots = new Set();
    const fid = String(uctx.entry.focusFid || "");
    const mVal = fid.match(/^v-\d+-([a-z0-9_]+)-(\d+)$/);
    const mSd = fid.match(/^sd-\d+-(\d+)-(\d+)$/);
    const mSp = fid.match(/^sp-\d+-(bm|dv)-(\d+)$/);
    const mDebt = fid.match(/^debt-\d+-([a-z0-9_]+)$/);
    const mMeta = fid.match(/^meta-\d+-([a-zA-Z0-9_]+)$/);
    const mStn = fid.match(/^stnote-\d+-(\d+)$/);
    if (mVal && curDay.vals?.[mVal[1]] && restoredDay.vals?.[mVal[1]]) {
      if (typeof isEffectiveReportRowsLocked === "function" && isEffectiveReportRowsLocked() && typeof REPORT_AUTO_KEYS !== "undefined" && REPORT_AUTO_KEYS.has(mVal[1])) {
        showQuickToast("🛡️ Dòng số liệu Báo cáo đang khóa — bật công tắc [Dòng BC] sang Mở sửa trước khi hoàn tác!");
        uctx.revertEntry();
        return false;
      }
      const sI = Number(mVal[2]);
      curDay.vals[mVal[1]][sI] = Number(restoredDay.vals[mVal[1]][sI]) || 0;
      if (mVal[1] === "ck_dv" && Array.isArray(restoredDay.ckClaims?.[sI])) {
        if (!Array.isArray(curDay.ckClaims) || curDay.ckClaims.length !== 9) curDay.ckClaims = Array.from({ length: 9 }, () => []);
        curDay.ckClaims[sI] = [...restoredDay.ckClaims[sI]];
      }
      const lk = `${mVal[1]}-${sI}`;
      if (!curDay.calcLog || typeof curDay.calcLog !== "object") curDay.calcLog = {};
      if (restoredDay.calcLog && restoredDay.calcLog[lk] !== undefined) curDay.calcLog[lk] = JSON.parse(JSON.stringify(restoredDay.calcLog[lk]));
      else delete curDay.calcLog[lk];
      curDay.splitBM = null; curDay.splitDV = null;
      touchedSlots.add(sI);
      appliedSingleField = true;
    } else if (mSd && restoredDay.staffDenoms?.[Number(mSd[1])]) {
      const sI = Number(mSd[1]), dI = Number(mSd[2]);
      curDay.staffDenoms[sI][dI] = Number(restoredDay.staffDenoms[sI][dI]) || 0;
      curDay.splitBM = null; curDay.splitDV = null;
      touchedSlots.add(sI);
      appliedSingleField = true;
    } else if (mSp) {
      curDay.splitBM = restoredDay.splitBM ? [...restoredDay.splitBM] : null;
      curDay.splitDV = restoredDay.splitDV ? [...restoredDay.splitDV] : null;
      appliedSingleField = true;
    } else if (mDebt && restoredDay.debtOverride) {
      if (!curDay.debtOverride || typeof curDay.debtOverride !== "object") curDay.debtOverride = { n1_erp: null, n1_dv: null, n2_erp: null, n2_dv: null };
      curDay.debtOverride[mDebt[1]] = restoredDay.debtOverride[mDebt[1]] ?? null;
      appliedSingleField = true;
    } else if (mMeta && Object.prototype.hasOwnProperty.call(restoredDay, mMeta[1])) {
      curDay[mMeta[1]] = restoredDay[mMeta[1]];
      appliedSingleField = true;
    } else if (mStn && Array.isArray(restoredDay.staffNotes)) {
      const sI = Number(mStn[1]);
      if (!Array.isArray(curDay.staffNotes) || curDay.staffNotes.length !== 9) curDay.staffNotes = Array(9).fill("");
      curDay.staffNotes[sI] = String(restoredDay.staffNotes[sI] || "");
      touchedSlots.add(sI);
      appliedSingleField = true;
    }

    if (appliedSingleField) {
      targetM.days[di] = curDay;
      if (typeof clearCloudStaffSlotOverlay === "function") {
        touchedSlots.forEach(sI => clearCloudStaffSlotOverlay(uctx.entry.mk, di, sI));
      }
    } else {
      restoredDay.undoSnapshot = curDay.undoSnapshot || null;
      const mergedSlots = { ...(restoredDay.slotMergedAt || {}) };
      if (curDay.slotMergedAt && typeof curDay.slotMergedAt === "object") {
        Object.keys(curDay.slotMergedAt).forEach(k => {
          mergedSlots[k] = Math.max(Number(mergedSlots[k]) || 0, Number(curDay.slotMergedAt[k]) || 0);
        });
      }
      if (Object.keys(mergedSlots).length) restoredDay.slotMergedAt = mergedSlots;
      if (Number(curDay.sharedMergedAt) > 0 || Number(restoredDay.sharedMergedAt) > 0) {
        restoredDay.sharedMergedAt = Math.max(Number(curDay.sharedMergedAt) || 0, Number(restoredDay.sharedMergedAt) || 0);
      }
      // cột NV nào vừa gửi số lên SAU thao tác này -> giữ số mới của NV, không trả về ảnh chụp cũ
      const keptStaffSlots = new Set();
      for (let sI = 0; sI < 9; sI++) {
        if (staffSlotArrivedAfter(uctx.entry.mk, di, sI, uctx.entry.at) && restoreStaffSlotInDay(restoredDay, curDay, sI)) keptStaffSlots.add(sI);
      }
      if (keptStaffSlots.size) uctx.undoKeptNote = `giữ số NV vừa gửi ở ${keptStaffSlots.size} cột`;
      targetM.days[di] = restoredDay;
      if (typeof clearCloudStaffSlotOverlay === "function") {
        for (let sI = 0; sI < 9; sI++) { if (!keptStaffSlots.has(sI)) clearCloudStaffSlotOverlay(uctx.entry.mk, di, sI); }
      }
      // Ctrl+Z KHÔNG còn ép ghi đè cả ngày lên Cloud — gộp 3 chiều từng ô để không xóa số NV khác vừa nhập cùng ngày
    }
    const mergeInv = (typeof invalidateMergeSplitIfInRange === "function") ? invalidateMergeSplitIfInRange(targetM, di) : false;
    uctx.dirtySaveHint = mergeInv ? [`${uctx.entry.mk}/day/${di}`, `${uctx.entry.mk}/meta`] : `${uctx.entry.mk}/day/${di}`;
  }
}

// Hoàn tác / làm lại phạm vi cả tháng: với NV chỉ khôi phục cột của mình ở các ngày còn được sửa.
// Trả về false khi phải hủy (đã tự trả lại bước hoàn tác).
export function applyUndoRedoMonthScope(uctx) {
  const prevMonthObj = db[uctx.entry.mk] || null;
  const restoredMonthObj = JSON.parse(uctx.entry.snapshotJson);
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
      const curSlice = typeof extractStaffSlotSlice === "function" ? JSON.stringify(extractStaffSlotSlice(curDay, daySlot)) : JSON.stringify(extractDayForCloud(curDay));
      const resSlice = typeof extractStaffSlotSlice === "function" ? JSON.stringify(extractStaffSlotSlice(resDay, daySlot)) : JSON.stringify(extractDayForCloud(resDay));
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
        if (typeof isStaffSlotSoftLocked === "function" && isStaffSlotSoftLocked(di, daySlot)) {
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
    let keptLockedDays = 0, keptStaffCols = 0;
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
        for (let sI = 0; sI < 9; sI++) {
          if (staffSlotArrivedAfter(uctx.entry.mk, di, sI, uctx.entry.at) && restoreStaffSlotInDay(rD, pD, sI)) keptStaffCols++;
        }
        if (pD.slotMergedAt && typeof pD.slotMergedAt === "object") {
          const ms = { ...(rD.slotMergedAt || {}) };
          Object.keys(pD.slotMergedAt).forEach(k => { ms[k] = Math.max(Number(ms[k]) || 0, Number(pD.slotMergedAt[k]) || 0); });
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
        if (typeof clearCloudStaffSlotOverlay === "function") {
          for (let sI = 0; sI < 9; sI++) clearCloudStaffSlotOverlay(uctx.entry.mk, di, sI);
        }
      }
    }
    uctx.dirtySaveHint = undoKeys;
  }
}

export function performAppUndo() {
  if (document.body.classList.contains("app-locked") || document.body.classList.contains("cloud-gate-locked")) return false;
  if (!undoHistoryStack.length) {
    showQuickToast("ℹ️ Không còn thao tác nào để hoàn tác (Ctrl + Z)");
    return false;
  }
  const entry = undoHistoryStack.pop();
  return applyUndoRedoEntry(entry, true);
}

export function performAppRedo() {
  if (document.body.classList.contains("app-locked") || document.body.classList.contains("cloud-gate-locked")) return false;
  if (!redoHistoryStack.length) {
    showQuickToast("ℹ️ Không còn thao tác nào để làm lại (Ctrl + Y)");
    return false;
  }
  const entry = redoHistoryStack.pop();
  return applyUndoRedoEntry(entry, false);
}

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
