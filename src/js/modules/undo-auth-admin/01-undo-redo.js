import { clearCloudStaffSlotOverlay } from "../cloud-sync/06-remote-apply-p2.js";
import { getMonthKey } from "../core/01-core-dialogs-state.js";
import { ensureMonth } from "../core/02-month-day-calc.js";
import { isManagerActingAsStaff } from "../core/session-role.js";
import { getActiveStaffSelfEditIdx } from "../core/staff-self-edit.js";
import { uiAlert } from "../core/ui-dialogs.js";
import { showQuickToast } from "../core/ui-toast.js";
import { invalidateMergeSplitIfInRange } from "../data-mutations/08-invalidate-merge-split-if-in-range.js";
import { BM_ROWS, DV_ROWS } from "../pure/app-constants.js";
import { MAX_UNDO_STEPS, REPORT_AUTO_KEYS, STAFF_ALWAYS_OPEN_KEYS } from "../pure/app-keys.js";
import { createEmptyDay } from "../pure/data-sanitize.js";
import { extractMonthMetaForCloud } from "../pure/sync-core.js";
import { currentMonth, currentTab, currentYear, db } from "../state/core.js";
import { isUndoRedoApplying, setRedoHistoryStack, undoHistoryStack, undoStaffSlotArrivalAt } from "../state/undo-auth-admin.js";
import { ensureStaffIdentityVerifiedOnView, isStaffSlotSoftLocked } from "./06-get-staff-edit-block-reason.js";
import { getStaffDayEditRestriction } from "./06-staff-code-unlock.js";
import { isEffectiveReportRowsLocked } from "./07-act-as-staff.js";

// ==================== HỆ THỐNG HOÀN TÁC NHANH CTRL + Z / CTRL + Y ====================
/** @param {string} mk @param {string | number} dk @param {number} slot */
export function noteRemoteStaffSlotArrival(mk, dk, slot) {
  const s = Number(slot);
  if (!(s >= 0 && s <= 8)) return;
  undoStaffSlotArrivalAt[`${mk}/${dk}/${s}`] = Date.now();
}
/**
 * @param {string} mk
 * @param {number} dk
 * @param {number} slot
 * @param {number} ts
 */
export function staffSlotArrivedAfter(mk, dk, slot, ts) {
  return (Number(undoStaffSlotArrivalAt[`${mk}/${dk}/${Number(slot)}`]) || 0) > (Number(ts) || 0);
}

/** @param {string | number} dayScopeNum @returns {HniUndoEntry} */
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

/** @param {string} actionLabel @param {string} [focusFid] @param {string | number} [dayScopeNum] */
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

/** @param {HniDay} curDay @param {HniDay} restoredDay @param {number} myIdx */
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
  if (!Array.isArray(curDay.ckClaims) || curDay.ckClaims.length !== 9) curDay.ckClaims = Array.from({ length: 9 }, () => /** @type {string[]} */ ([]));
  if (Array.isArray(restoredDay.ckClaims)) {
    curDay.ckClaims[myIdx] = Array.isArray(restoredDay.ckClaims[myIdx]) ? [...restoredDay.ckClaims[myIdx]] : [];
  }
  if (!Array.isArray(curDay.cardClaims) || curDay.cardClaims.length !== 9) curDay.cardClaims = Array.from({ length: 9 }, () => /** @type {HniCardClaim[]} */ ([]));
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

// Hoàn tác / làm lại phạm vi 1 ngày: kiểm tra ngày khóa sổ / hạn sửa / cột NV rồi khôi phục dữ liệu ngày.
// Trả về false khi phải hủy (đã tự trả lại bước hoàn tác).
/** @param {HniUndoCtx} uctx */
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
            if (!Array.isArray(curDay.ckClaims) || curDay.ckClaims.length !== 9) curDay.ckClaims = Array.from({ length: 9 }, () => /** @type {string[]} */ ([]));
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
        if (!Array.isArray(curDay.ckClaims) || curDay.ckClaims.length !== 9) curDay.ckClaims = Array.from({ length: 9 }, () => /** @type {string[]} */ ([]));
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
