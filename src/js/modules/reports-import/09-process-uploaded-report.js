// @chunk reports
import { emitSignal } from "../core/signals.js";
import { getCloudNowMs } from "../core/cloud-clock.js";
import { getMonthKey } from "../core/01-core-dialogs-state.js";
import { saveDB } from "../core/01-save-db.js";
import { ensureMonth, isDayLocked } from "../core/02-month-day-calc.js";
import { isStaffCloudAccount } from "../core/session-role.js";
import { getActiveStaffSelfEditIdx } from "../core/staff-self-edit.js";
import { uiAlert, uiConfirm } from "../core/ui-dialogs.js";
import { showQuickToast } from "../core/ui-toast.js";
import { safeRenderApp } from "../core/safe-render.js";
import { invalidateMergeSplitIfInRange } from "../core/merge-split.js";
import { CARD_RULES } from "../pure/app-constants.js";
import { buildCkItemIdMap } from "../pure/ckdv-merge.js";
import { cleanIdStr, cleanTextCap } from "../pure/data-sanitize.js";
import { ckDvHash12, ckDvSigEx, parseCkDvPTx } from "../pure/ckdv-sanitize.js";
import { getDayStaffName, slotOf } from "../pure/day-staff.js";
import { fmt, fmtSigned } from "../pure/format-vn.js";
import { clampImportMoneyInt } from "../pure/report-text.js";
import { isCrmDepositAcc, parseCkDvBankReport } from "../pure/report-bank-text.js";
import { sanitizeSharedReports } from "../pure/sync-core.js";
import { uploadContext } from "../state/core.js";
import { setLastUploadCommitOutcome, smartMultiImportRunning } from "../state/reports-import.js";
import { managerPreviewStaffMode } from "../state/session.js";
import { undoHistoryStack } from "../state/undo.js";
import { ensureStaffIdentityVerifiedOnView } from "../session/06-get-staff-edit-block-reason.js";
import { addDayActivityLog } from "../core/activity-log.js";
import { clearMgrTouchedStaffOverlays } from "../core/cloud-marks.js";
import { ckUniqByRef, ensureCkClaimsArr, markSharedReportPulled } from "./00-reports-core-helpers.js";
import { ckItemTxKey, ckUniqExclByRef, countCkDvTxDuplicates, dedupeCkDvReportItems, upsertCrmNote } from "../core/report-queries.js";
import { isImportLocked, isLockedReconcile, reviewLockedCkDv } from "./18-locked-day-reconcile.js";
import { closeUploadModal } from "./01-upload-parse-files.js";
import { markDayUndoAfter, saveDayUndoSnapshot } from "./05-staff-matching-p2.js";
import { matchCcqPairs } from "./06-import-commit.js";
import { openCardPickModal } from "./11-card-claims-p2.js";
import { mergeCardPoolInto, openCkDvDetailModal } from "./11-card-claims.js";
import { commitImportPayload } from "./17-import-commit-rows-p2.js";
import { dropDaySplit } from "../pure/day-split.js";

// Tài khoản Nhân viên nạp báo cáo: chỉ nạp phần của chính NV đó; không có phần của mình thì lưu thành báo cáo chung
// (và danh sách thẻ / CCQ chung) để NV khác tự lấy. Không đụng số của NV khác.
/** @param {HniImportPayload} payload @param {HniMonth} m */
export function commitStaffUploadedReport(payload, m) {
  const { day, type, knownSums, knownMatchedRows, unknownList, knownCardItems, cardPoolItems, knownCcqItems } = payload;
  const myIdx = getActiveStaffSelfEditIdx(getMonthKey(), day);
  if (myIdx < 0) {
    ensureStaffIdentityVerifiedOnView();
    return;
  }
  const myName = getDayStaffName(m, day, myIdx);
  const hasMyData = (type === "erp")
    ? (Math.round(Number(knownSums.erp[myIdx]) || 0) !== 0)
    : (type === "card")
      ? (CARD_RULES.some(r => Math.round(Number(knownSums[r.key][myIdx]) || 0) !== 0) || knownCardItems.some((it) => it.staffIdx === myIdx))
      : ((Math.round(Number(knownSums.dv098[myIdx]) || 0) !== 0) || (Math.round(Number(knownSums.bank[myIdx]) || 0) !== 0) || knownCcqItems.some((it) => it.hintStaffIdx === myIdx || slotOf(it.hintStaffIdx) < 0));

  /** @param {HniDay} dd */
  const saveSharedDraftIfPresent = (dd) => {
    if (!payload.sharedReportDraft || !payload.sharedReportDraft.text || !dd) return false;
    if (!dd.sharedReports || typeof dd.sharedReports !== "object") dd.sharedReports = {};
    const upTs = getCloudNowMs();
    dd.sharedReports[type] = {
      text: payload.sharedReportDraft.text,
      fileName: payload.sharedReportDraft.fileName,
      uploadedAt: upTs,
      by: payload.sharedReportDraft.by,
      sums: payload.sharedReportDraft.sums
    };
    dd.sharedReports = sanitizeSharedReports(dd.sharedReports);
    const storedRep = dd.sharedReports[type];
    if (storedRep && payload.sharedReportDraft.bySlot >= 0) {
      markSharedReportPulled(day, payload.sharedReportDraft.bySlot, type, storedRep);
    }
    return !!(storedRep && storedRep.uploadedAt === Math.floor(upTs));
  };

  if (!hasMyData && type === "card" && cardPoolItems.length) {
    // NV không có khoản thẻ nào của mình vẫn lưu danh sách chung để tìm & nhận khoản NV khác lên hộ
    const dd = m.days[day];
    const added = mergeCardPoolInto(dd, cardPoolItems);
    const wroteShared = saveSharedDraftIfPresent(dd);
    if (added > 0 || wroteShared) {
      setLastUploadCommitOutcome("reconciled_only");
      saveDB(`${getMonthKey()}/day/${day}`);
    }
    closeUploadModal && closeUploadModal();
    emitSignal("render");
    uiAlert(`ℹ️ File không có khoản thẻ nào đứng tên [${myName}].\n\nĐã lưu danh sách ${cardPoolItems.length} khoản thẻ của cửa hàng — mở [🔎 Khoản thẻ NV khác lên hộ] để tích khoản người khác lên hộ cho bạn.`);
    if (!uploadContext.fromShared && !smartMultiImportRunning) openCardPickModal(day);
    return;
  }
  if (!hasMyData) {
    let wroteShared = false;
    let ccqAdded = 0;
    const hasOtherStaffData = (knownMatchedRows > 0 || unknownList.length > 0 || (type === "bccs" && knownCcqItems.length > 0));
    if ((type === "erp" || type === "bccs") && hasOtherStaffData) {
      const dd = m.days[day];
      if (dd) {
        wroteShared = saveSharedDraftIfPresent(dd);
        if (type === "bccs" && knownCcqItems.length) {
          const prevCcq = Array.isArray(dd.bccsCcqItems) ? dd.bccsCcqItems : [];
          const matched = matchCcqPairs(prevCcq, knownCcqItems);
          const toAdd = knownCcqItems.filter((x, idx) => x && !matched[idx]);
          if (toAdd.length) {
            dd.bccsCcqItems = [...prevCcq, ...JSON.parse(JSON.stringify(toAdd))];
            ccqAdded = toAdd.length;
            wroteShared = true;
          }
        }
        if (wroteShared || ccqAdded > 0) {
          setLastUploadCommitOutcome("reconciled_only");
          saveDB(`${getMonthKey()}/day/${day}`);
          closeUploadModal && closeUploadModal();
          emitSignal("render");
        }
      }
    }
    if (wroteShared || ccqAdded > 0) {
      uiAlert(`ℹ️ Không tìm thấy dữ liệu phát sinh nào của [${myName}] trong file vừa nạp!\n\n✅ Đã lưu thành báo cáo chung của ngày để các nhân viên khác tự lấy dữ liệu của mình.\n(Chế độ Nhân viên: giữ nguyên toàn bộ số liệu của các nhân viên khác.)`);
    } else {
      uiAlert(`ℹ️ Không tìm thấy dữ liệu phát sinh nào của [${myName}] trong file vừa nạp!

(Chế độ Nhân viên: chỉ lấy dữ liệu gắn với chính bạn — giữ nguyên toàn bộ số liệu của các nhân viên khác.)`);
    }
    return;
  }
  commitImportPayload(payload, [], false, false, [myIdx]);
  return;
}

/**
 * @param {HniCkDvReport} oldRep
 * @param {{ ok: boolean; error?: string; total?: number; count?: number; items?: HniBankTxn[]; excludedItems?: HniBankTxn[]; excludedTotal?: number }} parsed
 * @param {number} day
 * @param {string} targetMk
 * @param {HniDay} d
 */
function mergeCkDvIntoOldReport(day, targetMk, d, oldRep, parsed) {
  let mergePreUndoEntry = null;
  const mergePreDaySnap = d.undoSnapshot || null;
  /** @type {{ removed: number; removedAmt: number; claimFix: number; changedSlots: number[] }} */
    let fixRes = { removed: 0, removedAmt: 0, claimFix: 0, changedSlots: [] };
  let dedupeMutated = false;
  if (countCkDvTxDuplicates(oldRep.items) || (Array.isArray(oldRep.excludedItems) && ckUniqExclByRef(oldRep.excludedItems).length !== oldRep.excludedItems.length)) {
    const undoTopBefore = undoHistoryStack[undoHistoryStack.length - 1];
    emitSignal("undoPoint", `Nạp Báo cáo CK DV (Ngày ${day})`, null, day);
    if (undoHistoryStack[undoHistoryStack.length - 1] !== undoTopBefore) {
      mergePreUndoEntry = undoHistoryStack[undoHistoryStack.length - 1];
    }
    saveDayUndoSnapshot(day, "Báo cáo CK DV (Ghi có)");
    fixRes = dedupeCkDvReportItems(d);
    dedupeMutated = !!(fixRes.removed > 0 || fixRes.claimFix > 0 || (fixRes.changedSlots && fixRes.changedSlots.length > 0));
    if (fixRes.removed) addDayActivityLog(day, `🏦 Gỡ ${fixRes.removed} khoản CK DV trùng mã giao dịch đã lưu trước đó`);
    if (!dedupeMutated) {
      d.undoSnapshot = mergePreDaySnap;
      if (mergePreUndoEntry && undoHistoryStack[undoHistoryStack.length - 1] === mergePreUndoEntry) undoHistoryStack.pop();
      mergePreUndoEntry = null;
    }
  }
  /** @param {HniBankTxn[]} newArr @param {HniBankTxn[]} oldArr */
  const unionBy = (oldArr, newArr) => {
    const out = oldArr.slice();
    /** @type {Record<string, number>} */
    const cnt = {};
    oldArr.forEach(it => { const b = ckItemTxKey(it); cnt[b] = (cnt[b] || 0) + 1; });
    /** @type {Record<string, number>} */
    const seenNew = {}; let added = 0;
    newArr.forEach((it) => {
      const b = ckItemTxKey(it); seenNew[b] = (seenNew[b] || 0) + 1;
      const isNew = b.startsWith("R|") ? (!cnt[b] && seenNew[b] === 1) : (seenNew[b] > (cnt[b] || 0));
      if (isNew) { out.push(it); added++; }
    });
    return { out, added };
  };
  const prevExclKeys = new Set((Array.isArray(oldRep.excludedItems) ? oldRep.excludedItems : []).map(ckItemTxKey));
  const prunedTxSet = (oldRep.pruned && oldRep.pTx)
    ? new Set(parseCkDvPTx(oldRep.pTx).map(t => t.txH).filter(Boolean))
    : null;
  const prunedSigRem = new Map();
  if (oldRep.pruned && oldRep.pTx) {
    parseCkDvPTx(oldRep.pTx).forEach(t => {
      if (!t.txH) {
        const sg = `${t.sigH}:${t.amt}`;
        prunedSigRem.set(sg, (prunedSigRem.get(sg) || 0) + 1);
      }
    });
  }
  const parsedItemsActive = (parsed.items || []).filter((it) => {
    const tk = ckItemTxKey(it);
    if (prevExclKeys.has(tk)) return false;
    if (prunedTxSet && tk.startsWith("R|") && prunedTxSet.has(ckDvHash12(tk))) return false;
    if (!tk.startsWith("R|") && prunedSigRem.size > 0) {
      const sg = `${ckDvHash12(ckDvSigEx(it))}:${clampImportMoneyInt(it?.amount)}`;
      const rem = prunedSigRem.get(sg) || 0;
      if (rem > 0) { prunedSigRem.set(sg, rem - 1); return false; }
    }
    return true;
  });
  const u1 = unionBy(oldRep.items, parsedItemsActive);
  const u2 = unionBy(Array.isArray(oldRep.excludedItems) ? oldRep.excludedItems : [], parsed.excludedItems || []);
  if (u1.added === 0 && u2.added === 0) {
    let crmNoteUpdated = false;
    const crmOld = u2.out.filter(it => it.crm || isCrmDepositAcc(it.counterAcc));
    const canWriteCrmNoteOld = !isStaffCloudAccount() && !(typeof managerPreviewStaffMode !== "undefined" && managerPreviewStaffMode);
    if (crmOld.length && canWriteCrmNoteOld) {
      const before = String(d.note || "");
      const tmp = { note: before };
      upsertCrmNote(tmp, crmOld);
      if (String(tmp.note || "") !== before) {
        if (!mergePreUndoEntry) {
          emitSignal("undoPoint", `Ghi chú CRM CK DV (Ngày ${day})`, null, day);
          saveDayUndoSnapshot(day, "Báo cáo CK DV (Ghi có)");
          mergePreUndoEntry = undoHistoryStack[undoHistoryStack.length - 1];
        }
        const ln = upsertCrmNote(d, crmOld);
        addDayActivityLog(day, `🏧 ${ln} (tự ghi vào Ghi chú cuối ca)`);
        crmNoteUpdated = true;
      }
    }
    let mergeInv = false;
    if (dedupeMutated && fixRes.changedSlots && fixRes.changedSlots.length) {
      dropDaySplit(d);
      mergeInv = !!invalidateMergeSplitIfInRange(day);
      if (!isStaffCloudAccount()) clearMgrTouchedStaffOverlays(targetMk, day, fixRes.changedSlots);
    }
    if (dedupeMutated || crmNoteUpdated) {
      markDayUndoAfter(d);
      saveDB(mergeInv ? [`${targetMk}/day/${day}`, `${targetMk}/meta`] : `${targetMk}/day/${day}`);
      safeRenderApp();
    }
    setLastUploadCommitOutcome("reconciled_only");
    closeUploadModal();
    showQuickToast("✅ Báo cáo CK DV đã có đủ các giao dịch này — không cần nạp lại, chỉ cần tích chọn khoản của bạn");
    if (!smartMultiImportRunning && !uploadContext.fromShared) openCkDvDetailModal(day);
    return { done: true };
  }
  return { done: false, mergedItems: u1.out, mergedExcl: u2.out, addedCount: u1.added, mergePreUndoEntry, changedSlots: fixRes.changedSlots || [] };
}

/** @param {HniDay} d @param {HniCkDvReport | null} oldRep @param {HniBankTxn[]} mergedItems */
function reconcileCkClaimsOnReplace(d, oldRep, mergedItems) {
  /** @type {number[]} */
  const ckChangedSlots = [];
  if (!oldRep || !Array.isArray(d.ckClaims)) return ckChangedSlots;
  const oldIdMap = buildCkItemIdMap(oldRep.items || []);
  const oldAmtById = new Map();
  (oldRep.items || []).forEach(it => oldAmtById.set(oldIdMap.get(it), Math.round(Number(it.amount) || 0)));
  const newIdMap = buildCkItemIdMap(mergedItems);
  const newAmtById = new Map();
  mergedItems.forEach(it => newAmtById.set(newIdMap.get(it), Math.round(Number(it.amount) || 0)));
  ensureCkClaimsArr(d);
  if (!Array.isArray(d.vals.ck_dv)) d.vals.ck_dv = Array(9).fill(0);
  for (let s = 0; s < 9; s++) {
    const prevList = Array.isArray(d.ckClaims[s]) ? d.ckClaims[s] : [];
    let dropAmt = 0;
    d.ckClaims[s] = prevList.filter((id) => {
      const keep = newAmtById.has(id) && newAmtById.get(id) === oldAmtById.get(id);
      if (!keep) dropAmt += oldAmtById.get(id) || 0;
      return keep;
    });
    if (dropAmt > 0) {
      d.vals.ck_dv[s] = Math.max(0, Math.round(Number(d.vals.ck_dv[s]) || 0) - dropAmt);
      ckChangedSlots.push(s);
    }
  }
  return ckChangedSlots;
}

// Nạp báo cáo CK DV ngân hàng (dùng chung cả ca): gộp với báo cáo đã có hoặc thay hẳn (Quản lý chọn), ghi ngày, báo kết quả đối chiếu.
/** @param {number} day @param {string[]} lines */
export async function commitCkDvBankReport(day, lines) {
  const targetMk = (uploadContext && uploadContext.targetMk) || getMonthKey();
  if (getMonthKey() !== targetMk) {
    setLastUploadCommitOutcome("cancelled");
    return;
  }
  let m = ensureMonth();
  const parsed = parseCkDvBankReport(lines);
  if (!parsed.ok) {
    uiAlert(parsed.error);
    return;
  }
  m = ensureMonth();
  let d = m.days[day];
  if (!d || isImportLocked(day)) {
    setLastUploadCommitOutcome("cancelled");
    if (d && isImportLocked(day)) uiAlert(`Ngày ${day} đang khóa chỉnh sửa — mở khóa ngày trước khi nạp báo cáo!`);
    return;
  }
  // Báo cáo CK DV dùng chung cho cả ca. Đã có báo cáo thì GỘP thêm khoản mới (giữ nguyên khoản cũ
  // và các lựa chọn "Của tôi" của NV khác). Quản lý có thể chọn thay hẳn khi nạp nhầm file.
  const oldRep = d.ckDvReport && Array.isArray(d.ckDvReport.items) ? d.ckDvReport : null;
  let mergeMode = !!oldRep;
  if (isLockedReconcile(day)) {
    if (!(await reviewLockedCkDv(day, oldRep, ckUniqByRef(parsed.items || [])))) {
      setLastUploadCommitOutcome("reconciled_only");
      closeUploadModal();
      return;
    }
    m = ensureMonth();
    d = m.days[day];
  } else if (oldRep && !isStaffCloudAccount()) {
    const isPrunedOld = !!oldRep.pruned;
    const oldSummary = isPrunedOld
      ? `tổng ${fmt(oldRep.total)}đ • ${Math.trunc(Number(oldRep.count)) || oldRep.items.length} GD (đã nén chi tiết cũ) — ${oldRep.fileName || ""}`
      : `${oldRep.items.length} GD — ${oldRep.fileName || ""}`;
    const prunedWarn = isPrunedOld
      ? `\n⚠️ Lưu ý: dữ liệu chi tiết tháng cũ đã được nén gọn — [Gộp thêm] sẽ cộng thêm khoản mới lên trên tổng ${fmt(oldRep.total)}đ cũ; nếu chọn [Thay hẳn] sẽ XÓA tổng cũ để thay bằng file mới.`
      : "";
    mergeMode = (await uiConfirm(
      `Ngày ${day} đã có báo cáo CK DV (${oldSummary}).${prunedWarn}\n\n` +
      `• [Gộp thêm] = GỘP các giao dịch mới vào báo cáo cũ (giữ các khoản NV đã tích chọn)\n` +
      `• [Thay hẳn] = THAY HẲN bằng file mới (dùng khi nạp nhầm file)`,
      { okLabel: "Gộp thêm", cancelLabel: "Thay hẳn", noEscape: true }
    ));
    if (getMonthKey() !== targetMk) {
      setLastUploadCommitOutcome("cancelled");
      uiAlert("⚠️ Bạn vừa chuyển sang tháng khác — đã hủy nạp báo cáo CK DV!");
      return;
    }
    m = ensureMonth();
    d = m.days[day];
    if (!d || isDayLocked(day)) {
      setLastUploadCommitOutcome("cancelled");
      uiAlert(`Ngày ${day} vừa bị khóa chỉnh sửa — đã hủy nạp báo cáo CK DV!`);
      return;
    }
  }
  const latestOldRep = (d.ckDvReport && Array.isArray(d.ckDvReport.items)) ? d.ckDvReport : null;
  if (!latestOldRep) mergeMode = false;
  // trong cùng 1 file, mỗi mã bút toán chỉ lấy 1 dòng
  const parsedItems = ckUniqByRef(parsed.items || []);
  parsed.items = parsedItems;
  parsed.excludedItems = ckUniqByRef(parsed.excludedItems || []);
  let mergedItems = parsedItems, mergedExcl = parsed.excludedItems || [], addedCount = parsedItems.length;
  let mergePreUndoEntry = null;
  /** @type {number[]} */
    let ckChangedSlots = [];
  if (mergeMode && latestOldRep) {
    const res = mergeCkDvIntoOldReport(day, targetMk, d, latestOldRep, parsed);
    if (res.done) return;
    mergedItems = res.mergedItems || [];
    mergedExcl = res.mergedExcl || [];
    addedCount = res.addedCount || 0;
    mergePreUndoEntry = res.mergePreUndoEntry;
    ckChangedSlots = Array.isArray(res.changedSlots) ? res.changedSlots : [];
  }
  if (!mergePreUndoEntry) {
    emitSignal("undoPoint", `Nạp Báo cáo CK DV (Ngày ${day})`, null, day);
    saveDayUndoSnapshot(day, "Báo cáo CK DV (Ghi có)");
  }
  if (!mergeMode) ckChangedSlots = reconcileCkClaimsOnReplace(d, latestOldRep, mergedItems);
  /** @param {HniBankTxn[]} arr */
  const sumAmt = arr => clampImportMoneyInt(arr.reduce((a, it) => a + clampImportMoneyInt(it.amount), 0));
  const keepPrunedBase = !!(mergeMode && latestOldRep && latestOldRep.pruned);
  const prunedBaseTotal = keepPrunedBase ? Math.max(0, clampImportMoneyInt(latestOldRep.total) - sumAmt(latestOldRep.items || [])) : 0;
  const prunedBaseCount = keepPrunedBase ? Math.max(0, (Math.trunc(Number(latestOldRep.count)) || 0) - (latestOldRep.items || []).length) : 0;
  parsed.total = clampImportMoneyInt(prunedBaseTotal + sumAmt(mergedItems));
  parsed.count = prunedBaseCount + mergedItems.length;
  parsed.items = mergedItems;
  parsed.excludedItems = mergedExcl;
  parsed.excludedTotal = sumAmt(mergedExcl);
  const upTs = getCloudNowMs();
  const nextRepId = mergeMode && latestOldRep
    ? cleanIdStr(latestOldRep.repId, 24)
    : cleanIdStr(`r${Math.round(upTs).toString(36)}${Math.random().toString(36).slice(2, 8)}`, 24);
  const nextPTx = (keepPrunedBase && latestOldRep.pTx) ? String(latestOldRep.pTx) : "";
  d.ckDvReport = {
    total: parsed.total,
    count: parsed.count,
    fileName: cleanTextCap(mergeMode && latestOldRep ? `${latestOldRep.fileName || ""} + ${uploadContext.fileName || "dữ liệu dán"}` : (uploadContext.fileName || "Dữ liệu dán trực tiếp"), 140),
    uploadedAt: upTs,
    items: parsed.items,
    excludedItems: parsed.excludedItems || [],
    excludedTotal: parsed.excludedTotal || 0,
    ...(keepPrunedBase ? { pruned: true } : {}),
    ...(nextRepId ? { repId: nextRepId } : {}),
    ...(nextPTx ? { pTx: nextPTx } : {})
  };
  let mergeInv = false;
  if (!mergeMode || ckChangedSlots.length) {
    dropDaySplit(d);
    mergeInv = !!invalidateMergeSplitIfInRange(day);
    if (ckChangedSlots.length && !isStaffCloudAccount()) clearMgrTouchedStaffOverlays(targetMk, day, ckChangedSlots);
  }
  addDayActivityLog(day, mergeMode
    ? `🏦 Nạp thêm CK DV: +${addedCount} GD mới → ${fmt(parsed.total)}đ (${parsed.count} GD)`
    : `🏦 Nạp Báo cáo CK DV: ${fmt(parsed.total)}đ (${parsed.count} GD)`);
  // tự ghi "Hôm nay nộp CRM ..." vào Ghi chú cuối ca
  const crmItems = (parsed.excludedItems || []).filter(it => it.crm || isCrmDepositAcc(it.counterAcc));
  const canWriteCrmNote = !isStaffCloudAccount() && !(typeof managerPreviewStaffMode !== "undefined" && managerPreviewStaffMode);
  const crmLine = canWriteCrmNote ? upsertCrmNote(d, crmItems) : "";
  if (crmLine) addDayActivityLog(day, `🏧 ${crmLine} (tự ghi vào Ghi chú cuối ca)`);
  markDayUndoAfter(d);
  setLastUploadCommitOutcome("committed");
  saveDB(mergeInv ? [`${targetMk}/day/${day}`, `${targetMk}/meta`] : `${targetMk}/day/${day}`);
  emitSignal("render");
  closeUploadModal();

  const manualSum = (d.vals.ck_dv || []).reduce((a, b) => a + (Number(b) || 0), 0);
  const diff = manualSum - parsed.total;
  const statusMsg = diff === 0
    ? "✅ KHỚP HOÀN TOÀN với tổng Chuyển khoản dịch vụ nhân viên nhập tay!"
    : `⚠️ Đang LỆCH ${fmtSigned(diff)} đ so với tổng Chuyển khoản dịch vụ nhân viên nhập tay (${fmt(manualSum)} đ).`;
  const exclCount = (parsed.excludedItems || []).length;
  const exclNote = exclCount > 0
    ? `\n• Tự động loại trừ nộp tiền tại quầy / CRM (${exclCount} bút toán): ${fmt(parsed.excludedTotal)} đ (KHÔNG tính vào dữ liệu)`
    : "";
  const crmNoteMsg = crmLine ? `\n• 🏧 ${crmLine} — đã tự ghi vào Ghi chú cuối ca` : "";
  showQuickToast(mergeMode
    ? `🏦 Đã gộp thêm ${addedCount} giao dịch mới — CK DV: ${fmt(parsed.total)} đ (${parsed.count} GD)`
    : `🏦 CK DV: ${fmt(parsed.total)} đ (${parsed.count} GD)${exclCount > 0 ? ` • Đã loại ${exclCount} nộp quầy` : ""}`);
  if (isStaffCloudAccount()) { if (!smartMultiImportRunning && !uploadContext.fromShared) openCkDvDetailModal(day); return; } // NV nạp xong -> mở danh sách để tích chọn khoản của mình (trừ lúc đang batch/shared)
  uiAlert(
    (managerPreviewStaffMode ? "[🔬 CHẾ ĐỘ TEST SANDBOX — CHỈ CHẠY THỬ, KHÔNG LƯU MÁY / KHÔNG ĐẨY CLOUD]\n\n" : "") +
    `Nạp Báo cáo CK DV thành công cho Ngày ${day}:\n\n` +
    `• Tổng cộng cột [Ghi có] hợp lệ (${parsed.count} giao dịch CK): ${fmt(parsed.total)} đ` +
    `${exclNote}${crmNoteMsg}\n` +
    `• Tổng NV nhập tay (Chuyển khoản dịch vụ): ${fmt(manualSum)} đ\n` +
    `• Đối soát: ${statusMsg}\n\n` +
    `(Số báo cáo hiển thị khóa chỉ đọc cạnh mục "Chuyển khoản dịch vụ". Có giao dịch mới thì nạp thêm file — app chỉ gộp thêm khoản mới, giữ nguyên các khoản NV đã tích chọn.)`
  );
  return;
}

