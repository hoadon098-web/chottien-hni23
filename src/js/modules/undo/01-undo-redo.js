import { onSignal } from "../core/signals.js";
import { clearCloudStaffSlotOverlay } from "../core/cloud-marks.js";
import { getMonthKey } from "../core/01-core-dialogs-state.js";
import { ensureMonth } from "../core/02-month-day-calc.js";
import { isManagerActingAsStaff } from "../core/session-role.js";
import { getActiveStaffSelfEditIdx } from "../core/staff-self-edit.js";
import { uiAlert } from "../core/ui-dialogs.js";
import { showQuickToast } from "../core/ui-toast.js";
import { invalidateMergeSplitIfInRange } from "../core/merge-split.js";
import { BM_ROWS, DV_ROWS } from "../pure/app-constants.js";
import { MAX_UNDO_STEPS, REPORT_AUTO_KEYS, STAFF_ALWAYS_OPEN_KEYS } from "../pure/app-keys.js";
import { ccqFreeDv098, ccqSumOfSlot } from "../pure/ccq-release.js";
import { createEmptyDay } from "../pure/data-sanitize.js";
import { extractMonthMetaForCloud } from "../pure/sync-core.js";
import { currentMonth, currentTab, currentYear, db } from "../state/core.js";
import { applyRemoteDeltasToDay, currentRemoteRev } from "../core/undo-remote-delta.js";
import { isUndoRedoApplying, setRedoHistoryStack, undoHistoryStack } from "../state/undo.js";
import { ensureStaffIdentityVerifiedOnView } from "../session/06-get-staff-edit-block-reason.js";
import { isEffectiveReportRowsLocked, isStaffSlotSoftLocked } from "../core/edit-guards.js";
import { getStaffDayEditRestriction } from "../core/staff-day-window.js";

// ==================== HỆ THỐNG HOÀN TÁC NHANH CTRL + Z / CTRL + Y ====================
/** @param {string | number | null | undefined} dayScopeNum @returns {HniUndoEntry} */
export function captureUndoPayload(dayScopeNum) {
  const mk = getMonthKey();
  const m = ensureMonth();
  if (dayScopeNum === "meta") {
    const metaSnap = extractMonthMetaForCloud(m);
    return {
      scope: "meta",
      dayNum: null,
      at: Date.now(),
      remoteRev: currentRemoteRev(),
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
      remoteRev: currentRemoteRev(),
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
    remoteRev: currentRemoteRev(),
    mk,
    month: currentMonth,
    year: currentYear,
    tab: currentTab,
    snapshotJson: JSON.stringify(m)
  };
}

/** @param {string} actionLabel @param {string | null} [focusFid] @param {string | number | null} [dayScopeNum] */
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
  // V28.4: số gốc theo bản khôi phục, tiền CCQ theo danh sách khoản sau khi khôi phục (khoản có thể đã sang người khác)
  const rawDv098 = Array.isArray(restoredDay.vals?.dv098) ? ccqFreeDv098(restoredDay, myIdx) : 0;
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
  if (Array.isArray(restoredDay.vals?.dv098)) curDay.vals.dv098[myIdx] = rawDv098 + ccqSumOfSlot(curDay, myIdx);
  curDay.splitBM = null;
  curDay.splitDV = null;
  return true;
}

/** V29.0: tiền của ngày đã về y như trước lần sửa thì trả lại cả bản chia tờ lần sửa đó đã bỏ.
 * Ngày nộp gộp thì không: bản chia còn phụ thuộc các ngày trước. @param {HniDay} a @param {HniDay} b */
function isSameDayCash(a, b) {
  const sig = (/** @type {HniDay} */ d) => JSON.stringify([d.vals, d.staffDenoms, d.debtOverride, d.debtMerge, d.satSubmit, d.nopDay_ERP, d.nopDay_DV]);
  return a.debtMerge !== "on" && sig(a) === sig(b);
}

// Hoàn tác / làm lại phạm vi 1 ngày: kiểm tra ngày khóa sổ / hạn sửa / cột NV rồi khôi phục dữ liệu ngày.
// Trả về false khi phải hủy (đã tự trả lại bước hoàn tác).
/** @param {HniUndoCtx} uctx */
export function applyUndoRedoDayScope(uctx) {
  const targetM = db[uctx.entry.mk] || ensureMonth();
  const di = Number(uctx.entry.dayNum);
  const curDay = targetM.days?.[di] || createEmptyDay();
  if (curDay.locked) {
    uiAlert(`🔒 Ngày ${di} đã được khóa sổ — hãy mở khóa trước khi hoàn tác!`);
    uctx.revertEntry();
    return false;
  }
  const { day: restoredDay, slots: arrivedSlots } = applyRemoteDeltasToDay(uctx.entry, di, JSON.parse(uctx.entry.snapshotJson));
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
    if (isStaffSlotSoftLocked(di, myIdx)) {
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
        if (sI !== myIdx || (!STAFF_ALWAYS_OPEN_KEYS.has(rowK))) {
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
      if (isEffectiveReportRowsLocked() && REPORT_AUTO_KEYS.has(mVal[1])) {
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
      if (mMeta[1] === "satSubmit" || mMeta[1].startsWith("nopDay_")) { curDay.splitBM = null; curDay.splitDV = null; } // V27.3
      appliedSingleField = true;
    } else if (mStn && Array.isArray(restoredDay.staffNotes)) {
      const sI = Number(mStn[1]);
      if (!Array.isArray(curDay.staffNotes) || curDay.staffNotes.length !== 9) curDay.staffNotes = Array(9).fill("");
      curDay.staffNotes[sI] = String(restoredDay.staffNotes[sI] || "");
      touchedSlots.add(sI);
      appliedSingleField = true;
    }

    if (appliedSingleField) {
      if (!curDay.splitBM && !curDay.splitDV && isSameDayCash(curDay, restoredDay)) { curDay.splitBM = restoredDay.splitBM || null; curDay.splitDV = restoredDay.splitDV || null; }
      targetM.days[di] = curDay;
      touchedSlots.forEach(sI => clearCloudStaffSlotOverlay(uctx.entry.mk, di, sI));
    } else {
      restoredDay.undoSnapshot = curDay.undoSnapshot || null;
      const mergedSlots = { ...(restoredDay.slotMergedAt || {}) };
      const curMerged = curDay.slotMergedAt;
      if (curMerged && typeof curMerged === "object") {
        Object.keys(curMerged).forEach(k => {
          mergedSlots[k] = Math.max(Number(mergedSlots[k]) || 0, Number(curMerged[k]) || 0);
        });
      }
      if (Object.keys(mergedSlots).length) restoredDay.slotMergedAt = mergedSlots;
      if (Number(curDay.sharedMergedAt) > 0 || Number(restoredDay.sharedMergedAt) > 0) {
        restoredDay.sharedMergedAt = Math.max(Number(curDay.sharedMergedAt) || 0, Number(restoredDay.sharedMergedAt) || 0);
      }
      // cột NV nào vừa gửi số lên SAU thao tác này -> số mới của NV đã được đắp vào restoredDay
      if (arrivedSlots.size) uctx.undoKeptNote = `giữ số NV vừa gửi ở ${arrivedSlots.size} cột`;
      targetM.days[di] = restoredDay;
      for (let sI = 0; sI < 9; sI++) clearCloudStaffSlotOverlay(uctx.entry.mk, di, sI);
      // Ctrl+Z KHÔNG còn ép ghi đè cả ngày lên Cloud — gộp 3 chiều từng ô để không xóa số NV khác vừa nhập cùng ngày
    }
    const mergeInv = invalidateMergeSplitIfInRange(targetM, di);
    uctx.dirtySaveHint = mergeInv ? [`${uctx.entry.mk}/day/${di}`, `${uctx.entry.mk}/meta`] : `${uctx.entry.mk}/day/${di}`;
  }
}

onSignal("undoPoint", pushUndoState);
