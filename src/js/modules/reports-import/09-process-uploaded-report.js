import { addDayActivityLog } from "../undo-auth-admin/07-act-as-staff.js";
import { ckItemTxKey, ckUniqByRef, ckUniqExclByRef, clearMgrTouchedStaffOverlays, countCkDvTxDuplicates, dedupeCkDvReportItems, ensureCkClaimsArr, markSharedReportPulled, upsertCrmNote } from "./00-reports-core-helpers.js";
import { buildCkItemIdMap } from "../pure/ckdv-merge.js";
import { ckDvHash12, ckDvSigEx, cleanIdStr, cleanTextCap, parseCkDvPTx } from "../pure/data-sanitize.js";
import { CARD_RULES, SHARED_REPORT_TEXT_CAP, SHARED_REPORT_TYPES } from "../pure/app-constants.js";
import { clampImportMoneyInt, isCrmDepositAcc, parseCkDvBankReport } from "../pure/report-text.js";
import { detectReportDateFromText } from "../pure/report-date.js";
import { closeUploadModal } from "./01-upload-parse-files.js";
import { matchCcqPairs, routeManagerImportOrReconcile } from "./06-import-commit.js";
import { openExtraStaffModal } from "./06b-extra-staff-modal.js";
import { commitImportPayload, saveUnmatchedCardPoolForManager } from "./17-import-commit-rows.js";
import { currentMonth, currentYear, uploadContext } from "../state/core.js";
import { ensureMonth } from "../core/02-month-day-calc.js";
import { ensureStaffIdentityVerifiedOnView, getActiveStaffSelfEditIdx, getStaffEditBlockReason, isStaffCloudAccount, openStaffErpUnlockModal } from "../undo-auth-admin/06-staff-code-unlock.js";
import { saveDayUndoSnapshot } from "./05-staff-matching.js";
import { fmt, fmtSigned } from "../pure/format-vn.js";
import { getDayStaffName } from "../pure/day-staff.js";
import { getCloudNowMs } from "../cloud-sync/01-cloud-config-core.js";
import { getMonthKey, saveDB } from "../core/01-core-dialogs-state.js";
import { parseBccsReportLines } from "./16-card-bccs-parsers.js";
import { parseCardReportLines, parseErpReportLines } from "./15-erp-card-parsers.js";
import { handleErpProductSummaryReport } from "./08-report-parsers.js";
import { invalidateMergeSplitIfInRange } from "../data-mutations/08-debt-split-month-cfg.js";
import { isDayLocked, safeRenderApp } from "../data-mutations/04-data-mutations.js";
import { managerPreviewStaffMode, undoHistoryStack } from "../state/undo-auth-admin.js";
import { mergeCardPoolInto, openCardPickModal, openCkDvDetailModal } from "./11-card-claims.js";
import { pushUndoState } from "../undo-auth-admin/01-undo-redo.js";
import { renderApp } from "../render-views/02-render-views.js";
import { sanitizeSharedReports } from "../pure/sync-core.js";
import { setLastUploadCommitOutcome, smartMultiImportRunning } from "../state/reports-import.js";
import { showQuickToast } from "../core/ui-toast.js";
import { uiAlert, uiConfirm } from "../core/ui-dialogs.js";

export async function processUploadedReportInner() {
  if (isStaffCloudAccount() && !uploadContext.fromFile) {
    uiAlert("🛡️ Chế độ Nhân viên quầy chỉ cho phép nạp báo cáo trực tiếp từ file Excel (.xlsx / .csv)!");
    return;
  }
  const raw = document.getElementById("reportPasteArea").value.trim();
  if (!raw) { uiAlert("Chưa có dữ liệu để nạp!"); return; }

  let m = ensureMonth();
  const targetMk = (uploadContext && uploadContext.targetMk) || getMonthKey();
  if (getMonthKey() !== targetMk) { setLastUploadCommitOutcome("cancelled"); return; }
  const { day, type } = uploadContext;
  const lines = raw.split(/\r\n?|\n/).filter(l => l.trim());

  // Cảnh báo nếu ngày phát hiện trong báo cáo KHÁC ngày đang mở trên bảng hoặc là báo cáo cộng dồn nhiều ngày
  const fmtD = (dt) => `${String(dt.day).padStart(2, "0")}/${String(dt.month).padStart(2, "0")}/${dt.year}`;
  const detectedDt = detectReportDateFromText(lines, uploadContext.fileName);
  const hasDateMismatch = !!(detectedDt && (detectedDt.day !== day || detectedDt.month !== currentMonth || detectedDt.year !== currentYear));
  const isMultiRange = !!(detectedDt && detectedDt.isRange && detectedDt.fromDate && detectedDt.toDate);
  if (detectedDt && ((isMultiRange && !uploadContext.fromShared) || hasDateMismatch)) {
    const curStr = `${String(day).padStart(2, "0")}/${String(currentMonth).padStart(2, "0")}/${currentYear}`;
    let confirmMsg = "";
    if (isMultiRange) {
      confirmMsg =
        `⚠️ CẢNH BÁO BÁO CÁO NHIỀU NGÀY (CỘNG DỒN)!\n\n` +
        `• Ngày đang mở trên bảng: ${curStr}\n` +
        `• Khoảng ngày phát hiện từ ${detectedDt.source}: ${fmtD(detectedDt.fromDate)} → ${fmtD(detectedDt.toDate)}\n\n` +
        `File này gom số liệu nhiều ngày (không phải riêng 1 ngày). Nếu nạp sẽ cộng dồn nhiều ngày vào Ngày ${curStr}.\n` +
        `Bạn có chắc chắn vẫn muốn nạp vào Ngày ${curStr} không?\n` +
        `(Bấm Hủy để KHÔNG nạp — hãy xuất báo cáo theo đúng 1 ngày rồi nạp lại)`;
    } else {
      confirmMsg =
        `⚠️ CẢNH BÁO LỆCH NGÀY BÁO CÁO!\n\n` +
        `• Ngày đang mở trên bảng: ${curStr}\n` +
        `• Ngày phát hiện từ ${detectedDt.source}: ${fmtD(detectedDt)}\n\n` +
        `Bạn có chắc chắn vẫn muốn nạp báo cáo này vào Ngày ${curStr} không?\n` +
        `(Bấm Hủy để KHÔNG nạp file này — rồi mở đúng tab Ngày ${detectedDt.day} để nạp lại)`;
    }
    const okProceed = (await uiConfirm(confirmMsg));
    if (!okProceed || getMonthKey() !== targetMk) { setLastUploadCommitOutcome("cancelled"); return; }
  }
  m = ensureMonth();
  const postBlk = isStaffCloudAccount() ? getStaffEditBlockReason(day) : null;
  if (isDayLocked(day) || postBlk) {
    setLastUploadCommitOutcome("cancelled");
    if (isDayLocked(day)) uiAlert(`Ngày ${day} vừa bị khóa chỉnh sửa!`);
    else if (postBlk.code === "unverified") openStaffErpUnlockModal(true);
    else uiAlert(postBlk.msg);
    return;
  }

  if (type === "erp" && await handleErpProductSummaryReport(day, lines, uploadContext.fileName || "")) {
    return;
  }

  // Chuẩn bị bản nháp BÁO CÁO CHUNG — chỉ lưu khi dữ liệu được commit thật sự
  const sharedReportDraft = (SHARED_REPORT_TYPES.includes(type) && !uploadContext.fromShared && raw.length <= SHARED_REPORT_TEXT_CAP)
    ? (() => {
        const meIdx = isStaffCloudAccount() ? getActiveStaffSelfEditIdx(getMonthKey(), day) : -1;
        const byName = meIdx >= 0 ? getDayStaffName(m, day, meIdx) : "Quản lý";
        return { text: raw, fileName: String(uploadContext.fileName || ""), by: byName, bySlot: meIdx };
      })()
    : null;

  if (type === "ck_dv") {
    await commitCkDvBankReport(day, lines); return;
  }
  let knownMatchedRows = 0;
  const unknownMap = {};

  function getOrCreateUnknown(info) {
    if (!unknownMap[info.key]) {
      const values = type === "erp" ? { erp: 0 }
        : type === "bccs" ? { dv098: 0, bank: 0 }
        : CARD_RULES.reduce((acc, r) => { acc[r.key] = 0; return acc; }, {});
      unknownMap[info.key] = { ...info, values, total: 0, rowCount: 0, items: [] };
    }
    return unknownMap[info.key];
  }

  let knownSums = {};
  let knownCardItems = [];
  let cardPoolItems = [];
  let knownCcqItems = [];
  const bccsInfo = { userHeaders: 0, fileTotal: 0, dv: 0, bank: 0 }; // nhận diện BCCS tổng cửa hàng (không chia theo NV)
  let fileReportedTotal = null;
  let hasBankInFile = false; // chỉ dùng cho BCCS: file có mục BankPlus không

  // Ngữ cảnh dùng chung cho 3 bộ đọc dòng báo cáo (ERP / thẻ / BCCS): kết quả cộng dồn ghi ngược về biến bên trên.
  const rctx = {
    day, lines, unknownMap, getOrCreateUnknown, bccsInfo, knownCcqItems,
    get m() { return m; },
    get knownSums() { return knownSums; }, set knownSums(v) { knownSums = v; },
    get knownMatchedRows() { return knownMatchedRows; }, set knownMatchedRows(v) { knownMatchedRows = v; },
    get knownCardItems() { return knownCardItems; }, set knownCardItems(v) { knownCardItems = v; },
    get cardPoolItems() { return cardPoolItems; }, set cardPoolItems(v) { cardPoolItems = v; },
    get fileReportedTotal() { return fileReportedTotal; }, set fileReportedTotal(v) { fileReportedTotal = v; },
    get hasBankInFile() { return hasBankInFile; }, set hasBankInFile(v) { hasBankInFile = v; },
  };

  if (type === "erp") {
    parseErpReportLines(rctx);
  } else if (type === "card") {
    parseCardReportLines(rctx);
  } else if (type === "bccs") {
    parseBccsReportLines(rctx);
  }

  // File BCCS tổng cửa hàng (không có dòng "2200240005 | USER - Tên NV") -> không thể chia cho từng NV: báo rõ & đối chiếu tổng
  if (type === "bccs" && bccsInfo.userHeaders === 0) {
    setLastUploadCommitOutcome("reconciled_only");
    const dd = m.days[day];
    let curDv = 0, curBank = 0;
    if (dd && dd.vals) for (let s = 0; s < 9; s++) { curDv += Math.round(Number(dd.vals.dv098?.[s]) || 0); curBank += Math.round(Number(dd.vals.bank?.[s]) || 0); }
    const line1 = (label, f, c) => `• ${label}: file ${fmt(f)} — các NV đang có ${fmt(c)} → ` + (f === c ? "✅ KHỚP" : `⚠️ LỆCH ${c - f > 0 ? "+" : ""}${fmt(c - f)}`);
    let cmp = "";
    if (bccsInfo.dv || bccsInfo.bank || bccsInfo.fileTotal) {
      cmp = `\n\nĐối chiếu ngày ${day} (chỉ để kiểm tra, KHÔNG nạp):\n` + line1("DV 098 (CTV/ĐL làm dịch vụ)", bccsInfo.dv, curDv) +
        (bccsInfo.bank ? "\n" + line1("BankPlus thu tại quầy", bccsInfo.bank, curBank) : `\n• BankPlus: file không có mục này (các NV đang có ${fmt(curBank)})`) +
        (bccsInfo.fileTotal ? `\n• Tổng cộng file (Tiền có VAT): ${fmt(bccsInfo.fileTotal)}` : "");
    }
    closeUploadModal && closeUploadModal();
    uiAlert(`ℹ️ Đây là báo cáo BCCS TỔNG CỬA HÀNG (không chia theo từng nhân viên) nên không nạp được vào từng NV.\n\nHãy xuất báo cáo BCCS theo NHÂN VIÊN (có dòng "2200240005 | MÃ_USER - Họ tên") rồi nạp lại.${cmp}`);
    return;
  }

  const unknownList = Object.values(unknownMap).filter(u => u.total > 0);
  const payload = {
    day,
    targetMk,
    type,
    knownSums,
    knownMatchedRows,
    unknownList,
    knownCardItems,
    cardPoolItems,
    knownCcqItems,
    fileReportedTotal,
    hasBankInFile: (type !== "bccs" || !!hasBankInFile),
    sharedReportDraft: typeof sharedReportDraft !== "undefined" ? sharedReportDraft : null,
    hd098Lines: (type === "bccs" ? lines : null),
    hd098FileName: (type === "bccs" ? (uploadContext.fileName || "") : "")
  };

  // CHẾ ĐỘ USER NHÂN VIÊN: Chỉ lấy & nạp đúng dữ liệu gắn với nhân viên đang xác nhận ca — KHÔNG nạp sang nhân viên khác, KHÔNG hỏi gán NV1/NV2/NV3!
  if (isStaffCloudAccount()) {
    commitStaffUploadedReport(payload, m); return;
  }

  // CHẾ ĐỘ QUẢN LÝ: Nếu có nhân viên mới -> hỏi gán NV1/NV2/NV3 trước, sau đó tự kiểm tra đối soát với số nhân viên đã nhập!
  if (unknownList.length > 0) {
    openExtraStaffModal(payload);
    return;
  }

  if (knownMatchedRows > 0 || (type === "bccs" && knownCcqItems.length > 0)) {
    routeManagerImportOrReconcile(payload, [], false, false);
  } else if (type === "card" && Array.isArray(cardPoolItems) && cardPoolItems.length > 0 && m.days?.[day]) {
    saveUnmatchedCardPoolForManager(day, payload, m.days[day]);
    uiAlert(`Chưa khớp được nhân sự nào trong bảng NHÂN SỰ, nhưng đã lưu ${cardPoolItems.length} khoản thẻ từ file vào danh sách chờ gán (bấm «Nhận / Gán thẻ» hoặc mục Thẻ trên bảng ngày để gán trực tiếp cho nhân viên).`);
  } else {
    uiAlert("Không khớp được nhân sự nào trong bảng NHÂN SỰ và cũng không phát hiện nhân sự mới. Kiểm tra lại dữ liệu nạp.");
  }
}

// Tài khoản Nhân viên nạp báo cáo: chỉ nạp phần của chính NV đó; không có phần của mình thì lưu thành báo cáo chung
// (và danh sách thẻ / CCQ chung) để NV khác tự lấy. Không đụng số của NV khác.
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
      ? (CARD_RULES.some(r => Math.round(Number(knownSums[r.key][myIdx]) || 0) !== 0) || knownCardItems.some(it => it.staffIdx === myIdx))
      : ((Math.round(Number(knownSums.dv098[myIdx]) || 0) !== 0) || (Math.round(Number(knownSums.bank[myIdx]) || 0) !== 0) || knownCcqItems.some(it => it.hintStaffIdx === myIdx || it.hintStaffIdx < 0));

  const saveSharedDraftIfPresent = (dd) => {
    if (!payload.sharedReportDraft || !payload.sharedReportDraft.text || !dd) return false;
    if (!dd.sharedReports || typeof dd.sharedReports !== "object") dd.sharedReports = {};
    const upTs = (typeof getCloudNowMs === "function" ? getCloudNowMs() : Date.now());
    dd.sharedReports[type] = {
      text: payload.sharedReportDraft.text,
      fileName: payload.sharedReportDraft.fileName,
      uploadedAt: upTs,
      by: payload.sharedReportDraft.by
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
    renderApp();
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
          renderApp();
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

function mergeCkDvIntoOldReport(day, targetMk, d, oldRep, parsed) {
  let mergePreUndoEntry = null;
  const mergePreDaySnap = d.undoSnapshot || null;
  let fixRes = { removed: 0, removedAmt: 0, claimFix: 0, changedSlots: [] };
  let dedupeMutated = false;
  if (countCkDvTxDuplicates(oldRep.items) || (Array.isArray(oldRep.excludedItems) && ckUniqExclByRef(oldRep.excludedItems).length !== oldRep.excludedItems.length)) {
    const undoTopBefore = undoHistoryStack[undoHistoryStack.length - 1];
    pushUndoState(`Nạp Báo cáo CK DV (Ngày ${day})`, null, day);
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
  const unionBy = (oldArr, newArr) => {
    const out = oldArr.slice(); const cnt = {};
    oldArr.forEach(it => { const b = ckItemTxKey(it); cnt[b] = (cnt[b] || 0) + 1; });
    const seenNew = {}; let added = 0;
    newArr.forEach(it => {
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
  const parsedItemsActive = parsed.items.filter(it => {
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
          pushUndoState(`Ghi chú CRM CK DV (Ngày ${day})`, null, day);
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
      d.splitBM = null; d.splitDV = null;
      if (typeof invalidateMergeSplitIfInRange === "function") mergeInv = !!invalidateMergeSplitIfInRange(day);
      if (!isStaffCloudAccount()) clearMgrTouchedStaffOverlays(targetMk, day, fixRes.changedSlots);
    }
    if (dedupeMutated || crmNoteUpdated) {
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

function reconcileCkClaimsOnReplace(d, oldRep, mergedItems) {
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
    d.ckClaims[s] = prevList.filter(id => {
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
  if (!d || isDayLocked(day)) {
    setLastUploadCommitOutcome("cancelled");
    if (d && isDayLocked(day)) uiAlert(`Ngày ${day} đang khóa chỉnh sửa — mở khóa ngày trước khi nạp báo cáo!`);
    return;
  }
  // Báo cáo CK DV dùng chung cho cả ca. Đã có báo cáo thì GỘP thêm khoản mới (giữ nguyên khoản cũ
  // và các lựa chọn "Của tôi" của NV khác). Quản lý có thể chọn thay hẳn khi nạp nhầm file.
  const oldRep = d.ckDvReport && Array.isArray(d.ckDvReport.items) ? d.ckDvReport : null;
  let mergeMode = !!oldRep;
  if (oldRep && !isStaffCloudAccount()) {
    const isPrunedOld = !!oldRep.pruned;
    const oldSummary = isPrunedOld
      ? `tổng ${fmt(oldRep.total)}đ • ${parseInt(oldRep.count, 10) || oldRep.items.length} GD (đã nén chi tiết cũ) — ${oldRep.fileName || ""}`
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
  parsed.items = ckUniqByRef(parsed.items);
  parsed.excludedItems = ckUniqByRef(parsed.excludedItems || []);
  let mergedItems = parsed.items, mergedExcl = parsed.excludedItems || [], addedCount = parsed.items.length;
  let mergePreUndoEntry = null;
  let ckChangedSlots = [];
  if (mergeMode) {
    const res = mergeCkDvIntoOldReport(day, targetMk, d, latestOldRep, parsed);
    if (res.done) return;
    mergedItems = res.mergedItems;
    mergedExcl = res.mergedExcl;
    addedCount = res.addedCount;
    mergePreUndoEntry = res.mergePreUndoEntry;
    ckChangedSlots = Array.isArray(res.changedSlots) ? res.changedSlots : [];
  }
  if (!mergePreUndoEntry) {
    pushUndoState(`Nạp Báo cáo CK DV (Ngày ${day})`, null, day);
    saveDayUndoSnapshot(day, "Báo cáo CK DV (Ghi có)");
  }
  if (!mergeMode) ckChangedSlots = reconcileCkClaimsOnReplace(d, latestOldRep, mergedItems);
  const sumAmt = arr => clampImportMoneyInt(arr.reduce((a, it) => a + clampImportMoneyInt(it.amount), 0));
  const keepPrunedBase = !!(mergeMode && latestOldRep && latestOldRep.pruned);
  const prunedBaseTotal = keepPrunedBase ? Math.max(0, clampImportMoneyInt(latestOldRep.total) - sumAmt(latestOldRep.items || [])) : 0;
  const prunedBaseCount = keepPrunedBase ? Math.max(0, (parseInt(latestOldRep.count, 10) || 0) - (latestOldRep.items || []).length) : 0;
  parsed.total = clampImportMoneyInt(prunedBaseTotal + sumAmt(mergedItems));
  parsed.count = prunedBaseCount + mergedItems.length;
  parsed.items = mergedItems;
  parsed.excludedItems = mergedExcl;
  parsed.excludedTotal = sumAmt(mergedExcl);
  const upTs = (typeof getCloudNowMs === "function" ? getCloudNowMs() : Date.now());
  const nextRepId = mergeMode
    ? cleanIdStr(latestOldRep.repId, 24)
    : cleanIdStr(`r${Math.round(upTs).toString(36)}${Math.random().toString(36).slice(2, 8)}`, 24);
  const nextPTx = (keepPrunedBase && latestOldRep.pTx) ? String(latestOldRep.pTx) : "";
  d.ckDvReport = {
    total: parsed.total,
    count: parsed.count,
    fileName: cleanTextCap(mergeMode ? `${latestOldRep.fileName || ""} + ${uploadContext.fileName || "dữ liệu dán"}` : (uploadContext.fileName || "Dữ liệu dán trực tiếp"), 140),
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
    d.splitBM = null; d.splitDV = null;
    if (typeof invalidateMergeSplitIfInRange === "function") mergeInv = !!invalidateMergeSplitIfInRange(day);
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
  setLastUploadCommitOutcome("committed");
  saveDB(mergeInv ? [`${targetMk}/day/${day}`, `${targetMk}/meta`] : `${targetMk}/day/${day}`);
  renderApp();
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

