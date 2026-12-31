// @chunk reports
// V29.3: mọi việc riêng của báo cáo BCCS2 (DV 098, Bank, CCQ) (đọc file, ghi số vào ngày, câu thông báo). Luồng nạp chung gọi qua 19-report-kinds.js,
// nên sửa file này không ảnh hưởng loại báo cáo khác.
import { uiAlert } from "../core/ui-dialogs.js";
import { getDayStaffName, slotOf } from "../pure/day-staff.js";
import { fmt } from "../pure/format-vn.js";
import { clampImportMoneyInt } from "../pure/report-text.js";
import { setLastUploadCommitOutcome } from "../state/reports-import.js";
import { closeUploadModal } from "./01-upload-parse-files.js";
import { saveHd098ForDayFromLines } from "./02-hd098-invoice.js";
import { openBccsCcqModal } from "./07b-bccs-ccq-modal.js";
import { bccsFileCheck, parseBccsReportLines } from "./16-bccs-parser.js";
import { matchCcqPairs, matchCcqPairsDetailed } from "./19-ccq-match.js";

// Ghi số báo cáo BCCS vào ngày: DV 098 / BankPlus cho từng NV được phép ghi và danh sách khoản CCQ.
/** @param {HniImportCtx} ictx */
export function commitBccsImportRows(ictx) {
  ictx.appliedSlotIndices.forEach((s) => {
    ictx.d.vals.dv098[s] = clampImportMoneyInt(ictx.finalSums.dv098[s]);
    if (ictx.payload.hasBankInFile !== false) ictx.d.vals.bank[s] = clampImportMoneyInt(ictx.finalSums.bank[s]);
  });
  const prevCcq = Array.isArray(ictx.d.bccsCcqItems) ? ictx.d.bccsCcqItems : [];
  /** @param {HniCcqItem[]} list */
  const mergeCcqListPreserve = (list) => {
    const matched = matchCcqPairs(prevCcq, list);
    return JSON.parse(JSON.stringify(list)).map((/** @type {HniCcqItem} */ c, /** @type {number} */ idx) => {
      const prev = matched[idx];
      if (prev && (prev.status === "applied" || prev.status === "skipped")) {
        c.status = prev.status;
        c.applied = !!prev.applied;
        c.assignedStaffIdx = Number(prev.assignedStaffIdx);
      }
      return c;
    });
  };
  if (ictx.isStaffMode) {
    // Giữ nguyên các khoản CCQ đã gán cho nhân viên khác; chỉ bổ sung khoản mới thuộc nhân viên này nếu chưa có
    const mySlot = ictx.appliedSlotIndices[0];
    const myCcqIncoming = ictx.ccqListInPayload.filter((it) => it && (it.hintStaffIdx === mySlot || slotOf(it.hintStaffIdx) < 0));
    if (myCcqIncoming.length > 0) {
      const matched = matchCcqPairs(prevCcq, myCcqIncoming);
      const toAdd = myCcqIncoming.filter((it, idx) => it && !matched[idx]);
      if (toAdd.length) ictx.d.bccsCcqItems = [...prevCcq, ...JSON.parse(JSON.stringify(toAdd))];
    }
  } else if (!ictx.allowedSlotSet || ictx.appliedSlotIndices.length === 9) {
    ictx.d.bccsCcqItems = mergeCcqListPreserve(ictx.ccqListInPayload);
  } else {
    const okSlotSet = new Set(ictx.reconcileMeta?.okModalSlots || []);
    const hasUncheckedDiffs = ictx.reconcileMeta ? !!ictx.reconcileMeta.hasUncheckedDiffs : true;
    /** @param {number} s */
    const isSlotReconciled = (s) => ictx.shouldUpdateSlot(s) || okSlotSet.has(s);
    const { matched, usedPrev } = matchCcqPairsDetailed(prevCcq, ictx.ccqListInPayload);
    const keptPrev = prevCcq.filter((prev, pIdx) => {
      if (!prev) return false;
      if (usedPrev.has(pIdx)) return true;
      if (prev.status === "applied") {
        const aIdx = Number(prev.assignedStaffIdx);
        return Number.isInteger(aIdx) && aIdx >= 0 && aIdx <= 8 && !isSlotReconciled(aIdx);
      }
      const hIdx = Number(prev.hintStaffIdx);
      if (Number.isInteger(hIdx) && hIdx >= 0 && hIdx <= 8) return !isSlotReconciled(hIdx);
      return hasUncheckedDiffs;
    });
    const toAdd = ictx.ccqListInPayload.filter((c, idx) => c && !matched[idx]);
    ictx.d.bccsCcqItems = [
      ...JSON.parse(JSON.stringify(keptPrev)),
      ...JSON.parse(JSON.stringify(toAdd))
    ];
  }
  if (Array.isArray(ictx.d.bccsCcqItems)) {
    ictx.d.bccsCcqItems.forEach((it) => {
      if (it && it.status === "applied" && slotOf(it.assignedStaffIdx) >= 0 && slotOf(it.assignedStaffIdx) <= 8 && ictx.shouldUpdateSlot(slotOf(it.assignedStaffIdx))) {
        const ccqAmt = clampImportMoneyInt(it.amount);
        ictx.d.vals.dv098[slotOf(it.assignedStaffIdx)] = clampImportMoneyInt((Number(ictx.d.vals.dv098[slotOf(it.assignedStaffIdx)]) || 0) + ccqAmt);
        ictx.finalSums.dv098[slotOf(it.assignedStaffIdx)] = clampImportMoneyInt((Number(ictx.finalSums.dv098[slotOf(it.assignedStaffIdx)]) || 0) + ccqAmt);
      }
    });
  }
  ictx.clearCalcLogsForKeys(ictx.payload.hasBankInFile !== false ? ["dv098", "bank"] : ["dv098"]);
}

/** File BCCS tổng cửa hàng (không có dòng "2200240005 | USER - Tên NV") không chia được cho từng NV: báo rõ & đối chiếu tổng.
 * @param {HniReportCtx} rctx @param {HniDay | undefined} dd */
function rejectStoreWideFile(rctx, dd) {
  const { bccsInfo, day } = rctx;
  if (bccsInfo.userHeaders !== 0) return false;
  setLastUploadCommitOutcome("reconciled_only");
  let curDv = 0, curBank = 0;
  if (dd && dd.vals) for (let s = 0; s < 9; s++) { curDv += Math.round(Number(dd.vals.dv098?.[s]) || 0); curBank += Math.round(Number(dd.vals.bank?.[s]) || 0); }
  /** @param {string} label @param {number} f @param {number} c */
  const line1 = (label, f, c) => `• ${label}: file ${fmt(f)} — các NV đang có ${fmt(c)} → ` + (f === c ? "✅ KHỚP" : `⚠️ LỆCH ${c - f > 0 ? "+" : ""}${fmt(c - f)}`);
  let cmp = "";
  if (bccsInfo.dv || bccsInfo.bank || bccsInfo.fileTotal) {
    cmp = `\n\nĐối chiếu ngày ${day} (chỉ để kiểm tra, KHÔNG nạp):\n` + line1("DV 098 (CTV/ĐL làm dịch vụ)", bccsInfo.dv, curDv) +
      (bccsInfo.bank ? "\n" + line1("BankPlus thu tại quầy", bccsInfo.bank, curBank) : `\n• BankPlus: file không có mục này (các NV đang có ${fmt(curBank)})`) +
      (bccsInfo.fileTotal ? `\n• Tổng cộng file (Tiền có VAT): ${fmt(bccsInfo.fileTotal)}` : "");
  }
  closeUploadModal && closeUploadModal();
  uiAlert(`ℹ️ Đây là báo cáo BCCS TỔNG CỬA HÀNG (không chia theo từng nhân viên) nên không nạp được vào từng NV.\n\nHãy xuất báo cáo BCCS theo NHÂN VIÊN (có dòng "2200240005 | MÃ_USER - Họ tên") rồi nạp lại.${cmp}`);
  return true;
}

/** Khoản CCQ trong file. @param {HniImportPayload} payload @returns {HniCcqItem[]} */
const ccqOf = (payload) => (Array.isArray(payload.knownCcqItems) ? payload.knownCcqItems : []);

/** @type {HniReportKind} */
export const bccsKind = {
  name: "Báo cáo BCCS2",
  longName: "Báo cáo BCCS2 (DV 098 & Bank)",
  keys: ["dv098", "bank"],
  // File không có mục BankPlus thì không so và không ghi dòng Bank.
  keysInFile: (hasBankInFile) => (hasBankInFile === false ? ["dv098"] : ["dv098", "bank"]),
  diffLabels: { dv098: "DV 098", bank: "Bank" },
  sharesForOthers: true,
  parse: parseBccsReportLines,
  rejectFile: rejectStoreWideFile,
  // V25.0: file BCCS không có mục BankPlus thì không ghi tổng Bank (tránh so với số 0)
  draftSums: (sums, hasBankInFile) => ({ dv098: sums.dv098, ...(hasBankInFile ? { bank: sums.bank } : {}) }),
  payloadFields: (rctx, fileName) => ({ hasBankInFile: !!rctx.hasBankInFile, bccsCheck: rctx.bccsInfo, hd098Lines: rctx.lines, hd098FileName: fileName }),
  unknownHtml: (v) => `DV 098: <strong>${fmt(v.dv098)} đ</strong> | Bank: <strong>${fmt(v.bank)} đ</strong>`,
  hasStaffData: (payload, slot) => (Math.round(Number(payload.knownSums.dv098[slot]) || 0) !== 0) || (Math.round(Number(payload.knownSums.bank[slot]) || 0) !== 0)
    || payload.knownCcqItems.some((it) => it.hintStaffIdx === slot || slotOf(it.hintStaffIdx) < 0),
  pendingItems: ccqOf,
  itemsNotInDay(payload, d) {
    const matched = matchCcqPairs(d.bccsCcqItems || [], ccqOf(payload));
    return ccqOf(payload).filter((c, i) => c && !matched[i]);
  },
  addNewItems(d, payload) {
    const toAdd = bccsKind.itemsNotInDay?.(payload, d) || [];
    if (toAdd.length) d.bccsCcqItems = [...(Array.isArray(d.bccsCcqItems) ? d.bccsCcqItems : []), ...JSON.parse(JSON.stringify(toAdd))];
    return toAdd.length;
  },
  // Khoản CCQ đã chia trên bảng thì cộng vào người đang nhận trước khi so.
  adjustPreview(sums, payload, d) {
    if (!d || !Array.isArray(d.bccsCcqItems) || !d.bccsCcqItems.length) return;
    const matchedPrev = matchCcqPairs(d.bccsCcqItems, ccqOf(payload));
    ccqOf(payload).forEach((c, idx) => {
      const prev = matchedPrev[idx];
      if (!c || !prev || prev.status !== "applied") return;
      const aIdx = Number(prev.assignedStaffIdx);
      if (Number.isInteger(aIdx) && aIdx >= 0 && aIdx <= 8) sums.dv098[aIdx] = clampImportMoneyInt(sums.dv098[aIdx] + clampImportMoneyInt(c.amount));
    });
  },
  storeInvoice(day, payload) {
    if (Array.isArray(payload.hd098Lines) && payload.hd098Lines.length) saveHd098ForDayFromLines(day, payload.hd098Lines, payload.hd098FileName || "", { skipSave: true });
  },
  write: commitBccsImportRows,
  doneText(ictx, notes) {
    const { m, d, payload, finalSums, isStaffMode, appliedSlotIndices } = ictx, { day } = payload;
    const bankPreserved = payload.hasBankInFile === false;
    const chk = bccsFileCheck(payload, isStaffMode ? appliedSlotIndices[0] : -1);
    const summaryLines = appliedSlotIndices
      .map(idx => ({ name: getDayStaffName(m, day, idx), dv: finalSums.dv098[idx], bk: bankPreserved ? Math.round(Number(d.vals.bank?.[idx]) || 0) : finalSums.bank[idx] }))
      .filter(x => x.dv !== 0 || x.bk !== 0)
      .map(x => `• ${x.name}: DV 098 = ${fmt(x.dv)} đ | Bank${bankPreserved ? " (giữ nguyên)" : ""} = ${fmt(x.bk)} đ | Tổng = ${fmt(x.dv + x.bk)} đ`);
    const relevantCcq = isStaffMode
      ? (d.bccsCcqItems || []).filter(it => it && (it.hintStaffIdx === appliedSlotIndices[0] || slotOf(it.hintStaffIdx) < 0))
      : (d.bccsCcqItems || []);
    const pendingRelevantCcq = relevantCcq.filter(it => it && it.status === "pending");
    const ccqTotal = pendingRelevantCcq.reduce((s, it) => s + (Number(it.amount) || 0), 0);
    const ccqAlertSuffix = pendingRelevantCcq.length > 0
      ? `\n\n⚠️ PHÁT HIỆN ${pendingRelevantCcq.length} DÒNG "CHUYỂN CHỦ QUYỀN KHÔNG CẤP SIM" (${fmt(ccqTotal)} đ)!\n→ Hệ thống sẽ mở ngay hộp kiểm bên DV 098 để bạn chọn nhân viên cộng thêm.`
      : (relevantCcq.length > 0 ? `\n\nℹ️ ${relevantCcq.length} dòng "Chuyển chủ quyền không cấp SIM" giữ nguyên trạng thái đã chọn trước đó.` : "");
    return `Nạp BCCS2 thành công vào Ngày ${day}:\n\n` + (summaryLines.length ? summaryLines.join("\n") : "(Không có dòng CTV/BankPlus phát sinh)") + (chk ? "\n\n" + chk.text : "") + ccqAlertSuffix + notes.staffScope;
  },
  afterDone(ictx) {
    const { d, isStaffMode, appliedSlotIndices } = ictx;
    if ((d.bccsCcqItems || []).some(it => it && it.status === "pending" && (!isStaffMode || it.hintStaffIdx === appliedSlotIndices[0] || slotOf(it.hintStaffIdx) < 0))) openBccsCcqModal(ictx.payload.day);
  }
};
