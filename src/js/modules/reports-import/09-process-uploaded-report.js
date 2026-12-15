import { addDayActivityLog } from "../undo-auth-admin/07-act-as-staff.js";
import { buildCkItemIdMap, ckItemTxKey, ckUniqByRef, countCkDvTxDuplicates, dedupeCkDvReportItems, ensureCkClaimsArr } from "./12-ckdv-claims.js";
import { CARD_RULES, SHARED_REPORT_TEXT_CAP, SHARED_REPORT_TYPES } from "../pure/app-constants.js";
import { clampImportMoneyInt, isCrmDepositAcc, isReportSummaryRow, normalizeStr, parseCkDvBankReport, parseNumberVN, splitReportLine, stripAccentsVN } from "../pure/report-text.js";
import { detectReportDateFromText } from "../pure/report-date.js";
import { clearMgrTouchedStaffOverlays, closeUploadModal } from "./01-upload-parse-files.js";
import { matchCcqPairs, openExtraStaffModal, routeManagerImportOrReconcile } from "./06-import-commit.js";
import { commitImportPayload } from "./17-import-commit-rows.js";
import { currentMonth, currentYear, uploadContext } from "../state/core.js";
import { doesStaffMatchErpToken } from "../pure/erp-hash.js";
import { ensureMonth } from "../core/02-month-day-calc.js";
import { ensureStaffIdentityVerifiedOnView, getActiveStaffSelfEditIdx, getStaffEditBlockReason, isStaffCloudAccount, openStaffErpUnlockModal } from "../undo-auth-admin/06-staff-code-unlock.js";
import { extractUnknownStaffInfo, getPreparedStaffMatcher, matchStaffIndex, saveDayUndoSnapshot } from "./05-staff-matching.js";
import { fmt, fmtSigned } from "../pure/format-vn.js";
import { getCloudNowMs } from "../cloud-sync/01-cloud-config-core.js";
import { getDayStaffName } from "../pure/day-staff.js";
import { getMonthKey, saveDB } from "../core/01-core-dialogs-state.js";
import { handleCardReportLine, parseBccsReportLines } from "./16-card-bccs-parsers.js";
import { handleErpProductSummaryReport } from "./08-report-parsers.js";
import { invalidateMergeSplitIfInRange } from "../data-mutations/08-debt-split-month-cfg.js";
import { isDayLocked, safeRenderApp } from "../data-mutations/04-data-mutations.js";
import { managerPreviewStaffMode, undoHistoryStack } from "../state/undo-auth-admin.js";
import { markSharedReportPulled } from "./03-smart-import.js";
import { mergeCardPoolInto, openCardPickModal, openCkDvDetailModal } from "./11-card-claims.js";
import { pushUndoState } from "../undo-auth-admin/01-undo-redo.js";
import { renderApp } from "../render-views/02-render-views.js";
import { sanitizeSharedReports } from "../pure/sync-core.js";
import { setLastUploadCommitOutcome, smartMultiImportRunning } from "../state/reports-import.js";
import { sha256Hex } from "../pure/password-hash.js";
import { showQuickToast } from "../print-export-storage/03-export-excel-json.js";
import { upsertCrmNote } from "./07-bccs-ccq.js";
import { uiAlert, uiConfirm } from "../core/ui-dialogs.js";

export async function processUploadedReportInner() {
  if (isStaffCloudAccount() && !uploadContext.fromFile) {
    uiAlert("🛡️ Chế độ Nhân viên quầy chỉ cho phép nạp báo cáo trực tiếp từ file Excel (.xlsx / .csv)!");
    return;
  }
  const raw = document.getElementById("reportPasteArea").value.trim();
  if (!raw) { uiAlert("Chưa có dữ liệu để nạp!"); return; }

  let m = ensureMonth();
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
    if (!okProceed) { setLastUploadCommitOutcome("cancelled"); return; }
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

// Nạp báo cáo CK DV ngân hàng (dùng chung cả ca): gộp với báo cáo đã có hoặc thay hẳn (Quản lý chọn), ghi ngày, báo kết quả đối chiếu.
export async function commitCkDvBankReport(day, lines) {
  let m = ensureMonth();
  const parsed = parseCkDvBankReport(lines);
  if (!parsed.ok) {
    uiAlert(parsed.error);
    return;
  }
  m = ensureMonth();
  let d = m.days[day];
  // Báo cáo CK DV dùng chung cho cả ca. Đã có báo cáo thì GỘP thêm khoản mới (giữ nguyên khoản cũ
  // và các lựa chọn "Của tôi" của NV khác). Quản lý có thể chọn thay hẳn khi nạp nhầm file.
  const oldRep = d.ckDvReport && Array.isArray(d.ckDvReport.items) ? d.ckDvReport : null;
  let mergeMode = !!oldRep;
  if (oldRep && !isStaffCloudAccount()) {
    mergeMode = (await uiConfirm(
      `Ngày ${day} đã có báo cáo CK DV (${oldRep.items.length} GD — ${oldRep.fileName || ""}).\n\n` +
      `• [Gộp thêm] = GỘP các giao dịch mới vào báo cáo cũ (giữ các khoản NV đã tích chọn)\n` +
      `• [Thay hẳn] = THAY HẲN bằng file mới (dùng khi nạp nhầm file)`,
      { okLabel: "Gộp thêm", cancelLabel: "Thay hẳn", noEscape: true }
    ));
    m = ensureMonth();
    d = m.days[day];
    if (isDayLocked(day)) {
      setLastUploadCommitOutcome("cancelled");
      uiAlert(`Ngày ${day} vừa bị khóa chỉnh sửa — đã hủy nạp báo cáo CK DV!`);
      return;
    }
  }
  // trong cùng 1 file, mỗi mã bút toán chỉ lấy 1 dòng
  parsed.items = ckUniqByRef(parsed.items);
  parsed.excludedItems = ckUniqByRef(parsed.excludedItems || []);
  let mergedItems = parsed.items, mergedExcl = parsed.excludedItems || [], addedCount = parsed.items.length;
  let mergePreUndoEntry = null;
  const mergePreDaySnap = d.undoSnapshot || null;
  if (mergeMode) {
    // gỡ luôn khoản trùng mã đã lỡ lưu từ các lần nạp trước (giữ khoản NV đã chọn) — ghi undo trước khi sửa dữ liệu
    let fixRes = { removed: 0, removedAmt: 0, claimFix: 0, changedSlots: [] };
    let dedupeMutated = false;
    if (countCkDvTxDuplicates(oldRep.items) || (Array.isArray(oldRep.excludedItems) && ckUniqByRef(oldRep.excludedItems).length !== oldRep.excludedItems.length)) {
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
    // so khoản theo Mã bút toán + số tiền (trước đây so cả cột TK đối ứng nên cùng 1 GD
    // mà file này ghi tên người nộp, file kia ghi số TK bị tính thành 2 khoản)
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
    const parsedItemsActive = parsed.items.filter(it => !prevExclKeys.has(ckItemTxKey(it)));
    const u1 = unionBy(oldRep.items, parsedItemsActive);
    const u2 = unionBy(Array.isArray(oldRep.excludedItems) ? oldRep.excludedItems : [], parsed.excludedItems || []);
    mergedItems = u1.out; mergedExcl = u2.out; addedCount = u1.added;
    if (u1.added === 0 && u2.added === 0) {
      // vẫn ghi dòng nộp CRM nếu ghi chú chưa có & lưu các thay đổi dedupe trước khi thoát sớm
      let crmNoteUpdated = false;
      const crmOld = u2.out.filter(it => it.crm || isCrmDepositAcc(it.counterAcc));
      const canWriteCrmNoteOld = !isStaffCloudAccount() && !(typeof managerPreviewStaffMode !== "undefined" && managerPreviewStaffMode);
      if (crmOld.length && canWriteCrmNoteOld) {
        const before = String(d.note || "");
        const tmp = { note: before };
        const lnPreview = upsertCrmNote(tmp, crmOld);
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
      if (dedupeMutated && fixRes.changedSlots && fixRes.changedSlots.length) {
        d.splitBM = null; d.splitDV = null;
        if (typeof invalidateMergeSplitIfInRange === "function") invalidateMergeSplitIfInRange(day);
        if (!isStaffCloudAccount()) clearMgrTouchedStaffOverlays(getMonthKey(), day, fixRes.changedSlots);
      }
      if (dedupeMutated || crmNoteUpdated) {
        saveDB(`${getMonthKey()}/day/${day}`);
        safeRenderApp();
      }
      setLastUploadCommitOutcome("reconciled_only");
      closeUploadModal();
      showQuickToast("✅ Báo cáo CK DV đã có đủ các giao dịch này — không cần nạp lại, chỉ cần tích chọn khoản của bạn");
      if (!smartMultiImportRunning && !uploadContext.fromShared) openCkDvDetailModal(day);
      return;
    }
  }
  if (!mergePreUndoEntry) {
    pushUndoState(`Nạp Báo cáo CK DV (Ngày ${day})`, null, day);
    saveDayUndoSnapshot(day, "Báo cáo CK DV (Ghi có)");
  }
  const ckChangedSlots = [];
  if (!mergeMode && oldRep && Array.isArray(d.ckClaims)) {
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
  }
  const sumAmt = arr => clampImportMoneyInt(arr.reduce((a, it) => a + clampImportMoneyInt(it.amount), 0));
  parsed.total = sumAmt(mergedItems);
  parsed.count = mergedItems.length;
  parsed.items = mergedItems;
  parsed.excludedItems = mergedExcl;
  parsed.excludedTotal = sumAmt(mergedExcl);
  d.ckDvReport = {
    total: parsed.total,
    count: parsed.count,
    fileName: mergeMode ? `${oldRep.fileName || ""} + ${uploadContext.fileName || "dữ liệu dán"}`.slice(0, 140) : (uploadContext.fileName || "Dữ liệu dán trực tiếp"),
    uploadedAt: (typeof getCloudNowMs === "function" ? getCloudNowMs() : Date.now()),
    items: parsed.items,
    excludedItems: parsed.excludedItems || [],
    excludedTotal: parsed.excludedTotal || 0
  };
  if (!mergeMode || ckChangedSlots.length) {
    d.splitBM = null; d.splitDV = null;
    if (typeof invalidateMergeSplitIfInRange === "function") invalidateMergeSplitIfInRange(day);
    if (ckChangedSlots.length && !isStaffCloudAccount()) clearMgrTouchedStaffOverlays(getMonthKey(), day, ckChangedSlots);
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
  saveDB(`${getMonthKey()}/day/${day}`);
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

// Đọc báo cáo ERP (doanh thu theo mã NV): dò dòng tiêu đề / cột, cộng tiền cho từng NV đã cấu hình; NV lạ đưa vào danh sách chờ gán.
export function parseErpReportLines(rctx) {
  rctx.knownSums = { erp: Array(9).fill(0) };
  let headerRowIdx = -1;
  let dsbColIdx = -1;
  let maNvColIdx = -1;
  let hoTenColIdx = -1;
  const excludedCols = new Set();

  // 1. Dò CHÍNH XÁC dòng tiêu đề bảng ERP (MÃ NHÂN VIÊN, HỌ TÊN NHÂN VIÊN, SL XUẤT, SL TRẢ, DOANH SỐ BÁN)
  for (let li = 0; li < rctx.lines.length; li++) {
    const cols = splitReportLine(rctx.lines[li]);
    const nonEmptyCols = cols.filter(c => c.trim()).length;
    if (nonEmptyCols < 2) continue;
    const foundDsb = cols.findIndex(c => {
      const t = stripAccentsVN(c);
      return t === "doanh so ban" || t === "doanh so ban hang" || t === "doanh so" || (t.startsWith("doanh so ban") && !t.includes("tong hop"));
    });
    if (foundDsb >= 0) {
      headerRowIdx = li;
      dsbColIdx = foundDsb;
      let cFallbackNv = -1;
      cols.forEach((c, ci) => {
        const t = stripAccentsVN(c);
        if (t === "ma nhan vien" || t === "ma nv" || t === "manv") maNvColIdx = ci;
        else if (t === "ho ten nhan vien" || t === "ho ten" || t === "ten nhan vien" || t === "nhan vien") hoTenColIdx = ci;
        else if ((t === "nv" || t === "nvbh") && cFallbackNv < 0) cFallbackNv = ci;
        else if (
          t === "stt" || t === "tt" || t.startsWith("sl ") || t === "sl" || t.includes("so luong") ||
          t === "don gia" || t === "gia ban" || t === "chiet khau" || t === "vat" || t === "thue vat"
        ) {
          if (ci !== foundDsb) excludedCols.add(ci);
        }
      });
      if (hoTenColIdx < 0 && cFallbackNv >= 0) hoTenColIdx = cFallbackNv;
      break;
    }
  }

  const prepErp = getPreparedStaffMatcher(rctx.m, rctx.day);
  const matchesConfiguredErp = (codeStr) => {
    const lc = normalizeStr(codeStr);
    if (prepErp.codeExactMap.has(lc)) return true;
    return prepErp.erpEntries.some(entry =>
      entry.regexes.some(re => re.test(lc)) ||
      (entry.hasHashes && typeof doesStaffMatchErpToken === "function" && doesStaffMatchErpToken(entry.st, lc))
    );
  };
  const looksLikeUnitPrice = (v, absAmt) =>
    v >= 10000 && v % 1000 === 0 && (v < 100000 || v % 5000 === 0) && absAmt >= v && absAmt % v === 0;

  const headerlessColRoles = new Map();
  if (maNvColIdx < 0 && hoTenColIdx < 0) {
    const colStats = new Map();
    rctx.lines.forEach((line, li) => {
      if (headerRowIdx >= 0 && li <= headerRowIdx) return;
      const cols = splitReportLine(line);
      const lineNoAcc = stripAccentsVN(line);
      if (lineNoAcc.includes("doanh so ban")) return;
      if (isReportSummaryRow(cols, line)) return;
      let amt = 0, amtCol = -1;
      if (dsbColIdx >= 0) {
        const v = parseNumberVN(cols[dsbColIdx]);
        if (!isNaN(v)) { amt = clampImportMoneyInt(v); amtCol = dsbColIdx; }
      } else {
        for (let i = cols.length - 1; i >= 0; i--) {
          if (excludedCols.has(i)) continue;
          const v = parseNumberVN(cols[i]);
          if (!isNaN(v) && Math.abs(v) >= 1000) { amt = clampImportMoneyInt(v); amtCol = i; break; }
        }
      }
      if (amt === 0) return;
      let lastTextColBeforeAmt = -1;
      const textParts = [];
      const limitCi = amtCol >= 0 ? amtCol : cols.length;
      for (let ci = 0; ci < limitCi; ci++) {
        if (excludedCols.has(ci)) continue;
        const cellStr = String(cols[ci] || "").trim();
        if (!cellStr) continue;
        const strippedUnit = cellStr.replace(/(?:vnđ|vnd|[₫đ])/gi, "").trim();
        if (isNaN(parseNumberVN(cellStr)) && /[a-zA-ZÀ-ỹ]/.test(strippedUnit)) {
          lastTextColBeforeAmt = ci;
          textParts.push(cellStr);
        }
      }
      if (lastTextColBeforeAmt < 0) return;
      const nameNorm = stripAccentsVN(textParts.join(" "));
      const absAmt = Math.abs(amt);
      for (let ci = lastTextColBeforeAmt + 1; ci < limitCi; ci++) {
        if (excludedCols.has(ci)) continue;
        const cellStr = String(cols[ci] || "").trim();
        if (!cellStr) continue;
        if (!colStats.has(ci)) colStats.set(ci, []);
        colStats.get(ci).push({ cellStr, absAmt, nameNorm });
      }
    });
    for (const [ci, entries] of colStats.entries()) {
      if (entries.some(en => /^\d{5,8}$/.test(en.cellStr) && matchesConfiguredErp(en.cellStr))) {
        headerlessColRoles.set(ci, "erp_code");
        continue;
      }
      if (entries.length >= 2) {
        if (entries.some(en => !/^\d{5,8}$/.test(en.cellStr))) {
          headerlessColRoles.set(ci, "metric");
          continue;
        }
        const byCode = new Map();
        const byName = new Map();
        let nonUnique = false;
        for (const en of entries) {
          if (!en.nameNorm) continue;
          if (!byCode.has(en.cellStr)) byCode.set(en.cellStr, new Set());
          byCode.get(en.cellStr).add(en.nameNorm);
          if (byCode.get(en.cellStr).size >= 2) { nonUnique = true; break; }
          if (!byName.has(en.nameNorm)) byName.set(en.nameNorm, new Set());
          byName.get(en.nameNorm).add(en.cellStr);
          if (byName.get(en.nameNorm).size >= 2) { nonUnique = true; break; }
        }
        if (nonUnique) {
          headerlessColRoles.set(ci, "metric");
          continue;
        }
        const allRoundDiv = entries.every(en => looksLikeUnitPrice(Number(en.cellStr), en.absAmt));
        headerlessColRoles.set(ci, allRoundDiv ? "metric" : "erp_code");
      }
    }
  }

  // Cột đã dò được + hàm kiểm tra, dùng cho từng dòng (chỉ đọc).
  const el = {
    dsbColIdx, excludedCols, headerRowIdx, headerlessColRoles, hoTenColIdx, looksLikeUnitPrice, maNvColIdx,
    matchesConfiguredErp, rctx,
  };
  rctx.lines.forEach((line, li) => {
    handleErpReportLine(el, line, li);
  });
}

// Xử lý 1 dòng của báo cáo ERP: lấy mã/họ tên NV và doanh số; cộng vào NV đã cấu hình hoặc đưa vào danh sách NV lạ.
export function handleErpReportLine(el, line, li) {
  if (el.headerRowIdx >= 0 && li <= el.headerRowIdx) return;
  const cols = splitReportLine(line);
  const lineNoAcc = stripAccentsVN(line);

  // Bỏ qua dòng tiêu đề lặp lại
  if (lineNoAcc.includes("doanh so ban")) return;

  // Phát hiện chính xác dòng Tổng cộng (ở bất kỳ cột đầu nào) -> lưu lại để đối chiếu tổng & KHÔNG nạp thành nhân viên!
  if (isReportSummaryRow(cols, line)) {
    if (el.dsbColIdx >= 0 && cols[el.dsbColIdx] !== undefined) {
      const tv = parseNumberVN(cols[el.dsbColIdx]);
      if (!isNaN(tv) && el.rctx.fileReportedTotal === null) el.rctx.fileReportedTotal = clampImportMoneyInt(tv);
    }
    return;
  }

  // Nếu đã nhận diện được cột MÃ NV / HỌ TÊN NV thì dòng không có cả 2 ô này chắc chắn là dòng tổng / dòng phụ -> bỏ qua!
  if (el.maNvColIdx >= 0 || el.hoTenColIdx >= 0) {
    const hasCode = el.maNvColIdx >= 0 && String(cols[el.maNvColIdx] || "").trim() !== "";
    const hasName = el.hoTenColIdx >= 0 && String(cols[el.hoTenColIdx] || "").trim() !== "";
    if (!hasCode && !hasName) return;
  }

  let amt = 0, amtCol = -1;
  if (el.dsbColIdx >= 0) {
    const v = parseNumberVN(cols[el.dsbColIdx]);
    if (!isNaN(v)) { amt = clampImportMoneyInt(v); amtCol = el.dsbColIdx; }
  } else {
    for (let i = cols.length - 1; i >= 0; i--) {
      if (el.excludedCols.has(i)) continue;
      const v = parseNumberVN(cols[i]);
      if (!isNaN(v) && Math.abs(v) >= 1000) { amt = clampImportMoneyInt(v); amtCol = i; break; }
    }
  }
  if (amt === 0) return;

  const rowExcludedCols = new Set(el.excludedCols);
  if (el.maNvColIdx < 0 && el.hoTenColIdx < 0) {
    let lastTextColBeforeAmt = -1;
    let hasStaffColBeforeAmt = false;
    let hasCodeBeforeText = false;
    const limitCi = amtCol >= 0 ? amtCol : cols.length;
    for (let ci = 0; ci < limitCi; ci++) {
      if (rowExcludedCols.has(ci)) continue;
      const cellStr = String(cols[ci] || "").trim();
      if (!cellStr) continue;
      const strippedUnit = cellStr.replace(/(?:vnđ|vnd|[₫đ])/gi, "").trim();
      if (isNaN(parseNumberVN(cellStr)) && /[a-zA-ZÀ-ỹ]/.test(strippedUnit)) {
        lastTextColBeforeAmt = ci;
        hasStaffColBeforeAmt = true;
      } else if (/^\d{5,8}$/.test(cellStr)) {
        hasStaffColBeforeAmt = true;
        if (lastTextColBeforeAmt < 0) hasCodeBeforeText = true;
      }
    }
    const absAmt = Math.abs(amt);
    for (let ci = 0; ci < cols.length; ci++) {
      if (ci === amtCol || rowExcludedCols.has(ci)) continue;
      if (amtCol >= 0 && ci > amtCol && hasStaffColBeforeAmt) {
        rowExcludedCols.add(ci);
        continue;
      }
      const cellStr = String(cols[ci] || "").trim();
      if (!cellStr) continue;
      if (!isNaN(parseNumberVN(cellStr))) {
        const isErpLikeNum = /^\d{5,8}$/.test(cellStr);
        if (!isErpLikeNum) {
          rowExcludedCols.add(ci);
        } else if (lastTextColBeforeAmt >= 0 && ci > lastTextColBeforeAmt && (amtCol < 0 || ci < amtCol)) {
          if (el.matchesConfiguredErp(cellStr)) continue;
          if (hasCodeBeforeText) {
            rowExcludedCols.add(ci);
            continue;
          }
          const role = el.headerlessColRoles.get(ci);
          if (role === "erp_code") continue;
          if (role === "metric") {
            rowExcludedCols.add(ci);
            continue;
          }
          const numV = Number(cellStr);
          let hasMatchingQty = false;
          for (let oi = lastTextColBeforeAmt + 1; oi < limitCi; oi++) {
            if (oi === ci || rowExcludedCols.has(oi)) continue;
            const q = parseNumberVN(cols[oi]);
            if (Number.isInteger(q) && q >= 2 && q * numV === absAmt) {
              hasMatchingQty = true;
              break;
            }
          }
          if (hasMatchingQty || el.looksLikeUnitPrice(numV, absAmt)) {
            rowExcludedCols.add(ci);
          }
        }
      }
    }
  }

  // CHỈ khớp nhân sự trên đúng cột MÃ NHÂN VIÊN & HỌ TÊN NHÂN VIÊN (tuyệt đối không khớp nhầm số ở cột SL XUẤT / DOANH SỐ!)
  const staffTarget = (el.maNvColIdx >= 0 || el.hoTenColIdx >= 0)
    ? [el.maNvColIdx >= 0 ? (cols[el.maNvColIdx] || "") : "", el.hoTenColIdx >= 0 ? (cols[el.hoTenColIdx] || "") : ""].filter(s => s.trim()).join(" - ")
    : cols.filter((_, ci) => ci !== amtCol && !rowExcludedCols.has(ci) && String(cols[ci] || "").trim()).join("\t");

  const sIdx = matchStaffIndex(staffTarget, el.rctx.m, el.rctx.day);
  if (sIdx >= 0) {
    el.rctx.knownSums.erp[sIdx] = clampImportMoneyInt(el.rctx.knownSums.erp[sIdx] + amt);
    el.rctx.knownMatchedRows++;
  } else {
    const unkInfo = extractUnknownStaffInfo(staffTarget, cols, amtCol, el.rctx.m, el.rctx.day, {
      codeColIdx: el.maNvColIdx,
      nameColIdx: el.hoTenColIdx,
      excludedCols: rowExcludedCols
    });
    if (unkInfo) {
      const u = el.rctx.getOrCreateUnknown(unkInfo);
      u.values.erp = clampImportMoneyInt(u.values.erp + amt);
      u.total = clampImportMoneyInt(u.total + Math.abs(amt));
      u.rowCount++;
    }
  }
}

// Đọc báo cáo thẻ: dò cột, nhận diện loại thẻ theo CARD_RULES, cộng tiền & lập danh sách khoản thẻ theo NV và danh sách chung của cửa hàng.
export function parseCardReportLines(rctx) {
  rctx.knownSums = {};
  CARD_RULES.forEach(r => { rctx.knownSums[r.key] = Array(9).fill(0); });
  rctx.knownCardItems = [];
  rctx.cardPoolItems = [];
  const cardIdSeen = {};
  const legacyIdSeen = {};
  // mã khoản thẻ CỐ ĐỊNH theo giao dịch (giữ đồng bộ khi nạp lại file, kèm _legacyId cho dữ liệu trước nâng cấp)
  const stableCardId = (key, amt, detail, maPhieu, hdCaThe) => {
    const mpNorm = stripAccentsVN(String(maPhieu || "")).replace(/\s+/g, " ").trim();
    const hdNorm = stripAccentsVN(String(hdCaThe || "")).replace(/\s+/g, " ").trim();
    const dtNorm = stripAccentsVN(String(detail || "")).replace(/\s+/g, " ").trim();
    const hashSrc = (mpNorm || hdNorm)
      ? `${key}|${amt}|${mpNorm}|${hdNorm}|${dtNorm}`
      : `${key}|${amt}|${dtNorm}`;
    const base = "c_" + sha256Hex(hashSrc).slice(0, 16);
    const n = (cardIdSeen[base] = (cardIdSeen[base] || 0) + 1);
    return n > 1 ? `${base}_${n}` : base;
  };
  const stableLegacyCardId = (key, amt, legacyDetail) => {
    const base = "c_" + sha256Hex(`${key}|${amt}|${stripAccentsVN(String(legacyDetail || "")).replace(/\s+/g, " ").trim()}`).slice(0, 16);
    const n = (legacyIdSeen[base] = (legacyIdSeen[base] || 0) + 1);
    return n > 1 ? `${base}_${n}` : base;
  };

  // 1. Dò dòng tiêu đề, cột cấu trúc (NGÀY, MÃ PHIẾU, SIÊU THỊ, THU NGÂN, KHÁCH HÀNG, HĐ CÀ THẺ, LOẠI THẺ, TIỀN THU, TIỀN CHI) & dòng tiêu đề phụ 2 tầng
  let headerRowIdx = -1;
  let loaiTheColIdx = -1, thuColIdx = -1, chiColIdx = -1, thuNganColIdx = -1, maThuNganColIdx = -1;
  let thuFeeColIdx = -1, chiFeeColIdx = -1;
  let ngayColIdx = -1, maPhieuColIdx = -1, sieuThiColIdx = -1, khachHangColIdx = -1, hdCaTheColIdx = -1;
  const cardHeaderExtraExcl = new Set();
  for (let li = 0; li < rctx.lines.length; li++) {
    const cols = splitReportLine(rctx.lines[li]);
    if (cols.filter(c => c.trim()).length < 3) continue;
    let cLoaiThe = -1, cThu = -1, cChi = -1, cThuNgan = -1, cNvFallback = -1, cMaThuNgan = -1, cFallbackAmt = -1;
    let cNgay = -1, cMaPhieu = -1, cSieuThi = -1, cKhachHang = -1, cHdCaThe = -1;
    const cExtraExclArr = [];
    cols.forEach((c, idx) => {
      const t = stripAccentsVN(c);
      if (t === "loai the") cLoaiThe = idx;
      else if ((t === "thu ngan" || t === "nv thu ngan" || t === "nhan vien thu ngan" || t === "ten thu ngan") && cThuNgan < 0) cThuNgan = idx;
      else if ((t === "nv" || t === "nhan vien" || t === "nvbh" || t === "nhan vien ban" || t === "nhan vien ban hang" || t === "nv ban hang" || t === "nguoi ban" || t === "ten nv" || t === "ten nhan vien" || t === "ho ten nv" || t === "ho ten nhan vien" || t === "ho ten" || t === "ho va ten") && cNvFallback < 0) cNvFallback = idx;
      else if ((t === "ma nhan vien" || t === "ma nv" || t === "manv" || t === "ma thu ngan") && cMaThuNgan < 0) cMaThuNgan = idx;
      else if (t === "tien thu") cThu = idx;
      else if (t === "tien chi") cChi = idx;
      else if ((t === "so tien" || t === "thanh toan" || t === "gia tri") && cFallbackAmt < 0) cFallbackAmt = idx;
      else if ((t === "ngay" || t === "ngay gd" || t === "ngay giao dich") && cNgay < 0) cNgay = idx;
      else if ((t === "ma phieu" || t === "so phieu") && cMaPhieu < 0) cMaPhieu = idx;
      else if ((t === "sieu thi" || t === "cua hang" || t === "chi nhanh" || t === "ma sieu thi" || t === "ma cua hang" || t === "ma chi nhanh") && cSieuThi < 0) cSieuThi = idx;
      else if ((t === "khach hang" || t === "ten khach hang" || t === "ten kh" || t === "kh" || t === "ho ten kh" || t === "ho ten khach hang" || t === "ten khach" || t === "nguoi mua") && cKhachHang < 0) cKhachHang = idx;
      else if ((t === "hd ca the" || t === "ma giao dich" || t === "so tham chieu" || t === "ma hd") && cHdCaThe < 0) cHdCaThe = idx;
      else if (t === "stt" || t === "tt" || t === "ghi chu") cExtraExclArr.push(idx);
    });
    if (cLoaiThe >= 0) {
      headerRowIdx = li;
      loaiTheColIdx = cLoaiThe;
      thuNganColIdx = cThuNgan >= 0 ? cThuNgan : cNvFallback;
      maThuNganColIdx = cMaThuNgan;
      thuColIdx = cThu >= 0 ? cThu : cFallbackAmt;
      chiColIdx = cChi;
      ngayColIdx = cNgay;
      maPhieuColIdx = cMaPhieu;
      sieuThiColIdx = cSieuThi;
      khachHangColIdx = cKhachHang;
      hdCaTheColIdx = cHdCaThe;
      cExtraExclArr.forEach(ci => cardHeaderExtraExcl.add(ci));
      if (li + 1 < rctx.lines.length) {
        const subCols = splitReportLine(rctx.lines[li + 1]);
        const subNorm = subCols.map(x => stripAccentsVN(x));
        const hasSubHdr = !/^\d{1,2}\/\d{1,2}\/\d{4}/.test(String(subCols[0] || "").trim())
          && subNorm.some(t => t === "so tien" || t === "phi the");
        if (hasSubHdr) {
          if (cThu >= 0) {
            const thuEnd = cChi > cThu ? cChi : Math.min(subNorm.length, cThu + 2);
            for (let sc = cThu; sc < thuEnd; sc++) {
              if (subNorm[sc] === "so tien") thuColIdx = sc;
              else if (subNorm[sc] === "phi the") thuFeeColIdx = sc;
            }
          }
          if (cChi >= 0) {
            const chiEnd = Math.min(subNorm.length, cChi + 2);
            for (let sc = cChi; sc < chiEnd; sc++) {
              if (subNorm[sc] === "so tien") chiColIdx = sc;
              else if (subNorm[sc] === "phi the") chiFeeColIdx = sc;
            }
          }
          headerRowIdx = li + 1;
        }
      }
      break;
    }
  }

  const sortedCardMatchers = [];
  CARD_RULES.forEach(r => {
    r.keywords.forEach(kw => {
      sortedCardMatchers.push({ rule: r, kw: normalizeStr(kw) });
    });
  });
  sortedCardMatchers.sort((a, b) => b.kw.length - a.kw.length);

  function findCardRuleWithCol(cols, line) {
    if (loaiTheColIdx >= 0 && cols[loaiTheColIdx] !== undefined) {
      const cellVal = normalizeStr(cols[loaiTheColIdx]);
      if (!cellVal) return { rule: null, ruleColIdx: loaiTheColIdx };
      const exact = CARD_RULES.find(r =>
        normalizeStr(r.label) === cellVal || r.keywords.some(kw => normalizeStr(kw) === cellVal)
      );
      if (exact) return { rule: exact, ruleColIdx: loaiTheColIdx };
      const partial = sortedCardMatchers.find(mObj => cellVal.includes(mObj.kw));
      if (partial) return { rule: partial.rule, ruleColIdx: loaiTheColIdx };
      return { rule: null, ruleColIdx: loaiTheColIdx };
    }
    for (let ci = 0; ci < cols.length; ci++) {
      const cellVal = normalizeStr(cols[ci]);
      if (!cellVal) continue;
      const exact = CARD_RULES.find(r =>
        normalizeStr(r.label) === cellVal || r.keywords.some(kw => normalizeStr(kw) === cellVal)
      );
      if (exact) return { rule: exact, ruleColIdx: ci };
    }
    for (let ci = 0; ci < cols.length; ci++) {
      const cellVal = normalizeStr(cols[ci]);
      if (!cellVal) continue;
      const partial = sortedCardMatchers.find(mObj => cellVal.includes(mObj.kw));
      if (partial) return { rule: partial.rule, ruleColIdx: ci };
    }
    const lower = normalizeStr(line);
    const found = sortedCardMatchers.find(mObj => lower.includes(mObj.kw));
    return { rule: found ? found.rule : null, ruleColIdx: -1 };
  }

  // Cột đã dò được + hàm nhận diện, dùng cho từng dòng (chỉ đọc).
  const cl = {
    cardHeaderExtraExcl, chiColIdx, chiFeeColIdx, findCardRuleWithCol, hdCaTheColIdx, headerRowIdx,
    khachHangColIdx, loaiTheColIdx, maPhieuColIdx, maThuNganColIdx, ngayColIdx, rctx, sieuThiColIdx,
    stableCardId, stableLegacyCardId, thuColIdx, thuFeeColIdx, thuNganColIdx,
  };
  rctx.lines.forEach((line, lineIdx) => {
    handleCardReportLine(cl, line, lineIdx);
  });
}

