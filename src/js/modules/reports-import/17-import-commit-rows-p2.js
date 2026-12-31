// @chunk reports
// Phần 2 của 17-import-commit-rows.js (V22.0: tách để mỗi file dưới 450 dòng code). File này chỉ import từ file gốc, file gốc không import ngược lại.
import { emitSignal } from "../core/signals.js";
import { getCloudNowMs } from "../core/cloud-clock.js";
import { getMonthKey } from "../core/01-core-dialogs-state.js";
import { saveDB } from "../core/01-save-db.js";
import { ensureMonth, isDayLocked } from "../core/02-month-day-calc.js";
import { setHtml } from "../core/safe-html.js";
import { isStaffCloudAccount } from "../core/session-role.js";
import { getActiveStaffSelfEditIdx } from "../core/staff-self-edit.js";
import { uiAlert } from "../core/ui-dialogs.js";
import { escXml, showQuickToast } from "../core/ui-toast.js";
import { invalidateMergeSplitIfInRange } from "../core/merge-split.js";
import { getStaffFullDisplayName } from "../pure/staff-full-name.js";
import { isStaffProtected } from "../core/staff-protect.js";
import { CARD_RULES } from "../pure/app-constants.js";
import { dedupeDayDataSilent } from "../pure/data-sanitize.js";
import { getDayStaffName, getEffectiveStaffForDay, slotOf } from "../pure/day-staff.js";
import { fmt, fmtSigned } from "../pure/format-vn.js";
import { compareRankTuples } from "../pure/report-staff-names.js";
import { clampImportMoneyInt, normalizeStr } from "../pure/report-text.js";
import { sanitizeSharedReports } from "../pure/sync-core.js";
import { currentMonth } from "../state/core.js";
import { staffConfigUnlocked } from "../state/app-lock.js";
import { expandPaymentGroups, setShowZeroPaymentRows } from "../state/render.js";
import { setActiveBccsCcqDay, setLastUploadCommitOutcome } from "../state/reports-import.js";
import { managerPreviewStaffMode } from "../state/session.js";
import { undoHistoryStack } from "../state/undo.js";
import { hasFullManagerPrivilege } from "../core/manager-guard.js";
import { addDayActivityLog } from "../core/activity-log.js";
import { clearMgrTouchedStaffOverlays } from "../core/cloud-marks.js";
import { markSharedReportPulled } from "./00-reports-core-helpers.js";
import { closeUploadModal } from "./01-upload-parse-files.js";
import { saveHd098ForDayFromLines } from "./02-hd098-invoice.js";
import { markDayUndoAfter, saveDayUndoSnapshot } from "./05-staff-matching-p2.js";
import { mergeCardPoolInto } from "./11-card-claims.js";
import { bccsFileCheck } from "./16-bccs-parser.js";
import { applySelectedExtraStaffToSums, commitBccsImportRows, handleDroppedDuplicateCardItems, remapCardClaimsToNewIds, saveUnmatchedCardPoolForManager } from "./17-import-commit-rows.js";
import { dropDaySplit } from "../pure/day-split.js";

/**
 * @param {HniImportPayload} payload
 * @param {HniSelectedExtra[]} selectedExtras
 * @param {boolean} saveExtraToConfig
 * @param {boolean} replaceDayOnlyNames
 * @param {number[] | null} targetSlotsFilter
 * @param {HniReconcileMeta | null} [reconcileMeta]
 */
export function commitImportPayload(payload, selectedExtras, saveExtraToConfig, replaceDayOnlyNames, targetSlotsFilter, reconcileMeta) {
  if (payload && payload.targetMk && getMonthKey() !== payload.targetMk) {
    setLastUploadCommitOutcome("cancelled");
    return;
  }
  const m = ensureMonth();
  const { day, type, knownSums, fileReportedTotal } = payload;
  const d = m.days[day];
  if (!d.dayStaffOverrides || typeof d.dayStaffOverrides !== "object") d.dayStaffOverrides = {};
  /** @type {Record<string, string>} */
  const typeNames = { erp: "Báo cáo ERP", card: "Báo cáo Thẻ", bccs: "Báo cáo BCCS2" };
  const isStaffMode = isStaffCloudAccount();
  const allowedSlotSet = Array.isArray(targetSlotsFilter)
    ? new Set(targetSlotsFilter.map(Number).filter(n => n >= 0 && n <= 8))
    : null;
  /** @param {number} sIdx */
  const shouldUpdateSlot = (sIdx) => !allowedSlotSet || allowedSlotSet.has(sIdx);

  const canSaveConfig = saveExtraToConfig && !isStaffMode && !(isStaffProtected() && !staffConfigUnlocked && !hasFullManagerPrivilege());
  const willModifyMeta = canSaveConfig && (selectedExtras || []).some(ex => ex && ex.targetSlot >= 0 && ex.targetSlot <= 8);
  const undoTopBefore = undoHistoryStack[undoHistoryStack.length - 1];
  const prevDayUndoSnapshot = d.undoSnapshot || null;
  emitSignal("undoPoint", `Nạp ${typeNames[type] || type} (Ngày ${day})`, null, willModifyMeta ? null : day);
  const undoPushedEntry = (undoHistoryStack[undoHistoryStack.length - 1] !== undoTopBefore) ? undoHistoryStack[undoHistoryStack.length - 1] : null;
  saveDayUndoSnapshot(day, typeNames[type] || type);
  let totalImportedRows = payload.knownMatchedRows;

  // Tạo bản sao tổng kết hợp (không làm biến đổi mảng gốc của payload)
  /** @type {Record<string, number[]>} */
  const finalSums = {};
  if (type === "erp") finalSums.erp = Array.from({ length: 9 }, (_, s) => clampImportMoneyInt(knownSums.erp?.[s]));
  else if (type === "card") CARD_RULES.forEach(r => { finalSums[r.key] = Array.from({ length: 9 }, (_, s) => clampImportMoneyInt(knownSums[r.key]?.[s])); });
  else if (type === "bccs") {
    finalSums.dv098 = Array.from({ length: 9 }, (_, s) => clampImportMoneyInt(knownSums.dv098?.[s]));
    finalSums.bank = Array.from({ length: 9 }, (_, s) => clampImportMoneyInt(knownSums.bank?.[s]));
  }

  // Cộng thêm các nhân sự phát sinh được Quản lý tick chọn (chỉ với các cột được phép áp dụng)
  const applyDayTempName = !isStaffMode && (replaceDayOnlyNames !== false);
  /** @type {string[]} */ const replacedTempLog = [];
  const xctx = {
    applyDayTempName, canSaveConfig, d, finalSums, m, replacedTempLog, selectedExtras, shouldUpdateSlot, type,
    get totalImportedRows() { return totalImportedRows; }, set totalImportedRows(v) { totalImportedRows = v; },
  };
  applySelectedExtraStaffToSums(xctx);

  const ccqListInPayload = (type === "bccs" && Array.isArray(payload.knownCcqItems)) ? payload.knownCcqItems : [];
  if (totalImportedRows <= 0 && ccqListInPayload.length === 0 && !reconcileMeta) {
    // không nạp gì → trả lại mốc [Hoàn tác nạp] của lần nạp thật trước đó & bỏ bước hoàn tác rỗng
    d.undoSnapshot = prevDayUndoSnapshot;
    if (undoPushedEntry && undoHistoryStack[undoHistoryStack.length - 1] === undoPushedEntry) undoHistoryStack.pop();
    if (!isStaffMode && saveUnmatchedCardPoolForManager(day, payload, d)) return;
    uiAlert("Không có dữ liệu nào được nạp vào bảng.");
    return;
  }

  /** @param {string[]} keys */
  const clearCalcLogsForKeys = (keys) => {
    if (!d.calcLog || typeof d.calcLog !== "object") return;
    keys.forEach((k) => {
      for (let s = 0; s < 9; s++) {
        if (shouldUpdateSlot(s)) delete d.calcLog[`${k}-${s}`];
      }
    });
  };

  /** @type {number[]} */
  const appliedSlotIndices = [];
  for (let s = 0; s < 9; s++) {
    if (shouldUpdateSlot(s)) appliedSlotIndices.push(s);
  }

  // Dữ liệu đã chuẩn bị cho bước ghi số theo loại báo cáo (chỉ đọc; mảng/đối tượng bên trong được ghi trực tiếp).
  const ictx = {
    payload, d, finalSums, isStaffMode, allowedSlotSet, shouldUpdateSlot, appliedSlotIndices,
    clearCalcLogsForKeys, reconcileMeta: reconcileMeta || null, selectedExtras, ccqListInPayload
  };
  if (type === "erp") {
    appliedSlotIndices.forEach(s => { d.vals.erp[s] = clampImportMoneyInt(finalSums.erp[s]); });
    clearCalcLogsForKeys(["erp"]);
  } else if (type === "card") {
    commitCardImportRows(ictx);
  } else if (type === "bccs") {
    commitBccsImportRows(ictx);
  }

  if (payload.sharedReportDraft && payload.sharedReportDraft.text) {
    if (!d.sharedReports || typeof d.sharedReports !== "object") d.sharedReports = {};
    d.sharedReports[type] = {
      text: payload.sharedReportDraft.text,
      fileName: payload.sharedReportDraft.fileName,
      uploadedAt: getCloudNowMs(),
      by: payload.sharedReportDraft.by,
      sums: payload.sharedReportDraft.sums
    };
    d.sharedReports = sanitizeSharedReports(d.sharedReports);
    if (payload.sharedReportDraft.bySlot >= 0) markSharedReportPulled(day, payload.sharedReportDraft.bySlot, type, d.sharedReports[type]);
  }
  if (type === "bccs" && Array.isArray(payload.hd098Lines) && payload.hd098Lines.length) {
    saveHd098ForDayFromLines(day, payload.hd098Lines, payload.hd098FileName || "", { skipSave: true });
  }

  dropDaySplit(d);
  const mergeInv = !!invalidateMergeSplitIfInRange(day);
  if (!isStaffMode) clearMgrTouchedStaffOverlays(getMonthKey(), day, appliedSlotIndices);
  const tempTag = replacedTempLog.length ? ` • Đổi cột ngày ${day}: ${replacedTempLog.join(", ")}` : "";
  const scopeLogTag = isStaffMode
    ? ` • [Riêng cột ${getDayStaffName(m, day, appliedSlotIndices[0])}]`
    : (allowedSlotSet ? ` • [Đối soát QL: cập nhật ${appliedSlotIndices.length} cột]` : "");
  addDayActivityLog(day, `⬆️ Nạp ${typeNames[type] || type} (${totalImportedRows} dòng)${tempTag}${scopeLogTag}`);
  dedupeDayDataSilent(d);
  markDayUndoAfter(d);
  setLastUploadCommitOutcome("committed");
  saveDB((willModifyMeta || mergeInv) ? [`${getMonthKey()}/meta`, `${getMonthKey()}/day/${day}`] : `${getMonthKey()}/day/${day}`);
  emitSignal("render");

  const testPrefix = managerPreviewStaffMode ? "[🔬 CHẾ ĐỘ TEST SANDBOX — CHỈ CHẠY THỬ, KHÔNG LƯU MÁY / KHÔNG ĐẨY CLOUD]\n\n" : "";
  const staffScopeNote = isStaffMode
    ? `\n\n(🛡️ Chế độ Nhân viên: chỉ cập nhật riêng cột [${getDayStaffName(m, day, appliedSlotIndices[0])}], giữ nguyên toàn bộ số liệu của các nhân viên khác.)`
    : (allowedSlotSet ? `\n\n(⚖️ Đối soát Quản lý: đã áp dụng ${appliedSlotIndices.length} cột đã chọn, giữ nguyên các cột không chọn.)` : "");
  const fileTotalNote = (!isStaffMode && !allowedSlotSet && typeof fileReportedTotal === "number" && !isNaN(fileReportedTotal))
    ? (() => {
        const parsedGrand = (type === "erp")
          ? finalSums.erp.reduce((/** @type {number} */ a, /** @type {number} */ b) => a + b, 0)
          : (type === "card" ? CARD_RULES.reduce((s, r) => s + finalSums[r.key].reduce((/** @type {number} */ a, /** @type {number} */ b) => a + b, 0), 0) : null);
        if (parsedGrand === null) return "";
        return parsedGrand === fileReportedTotal
          ? `\n✓ Khớp 100% dòng Tổng cộng của file (${fmt(fileReportedTotal)} đ)`
          : `\n⚠️ Dòng Tổng cộng của file: ${fmt(fileReportedTotal)} đ (chênh ${fmtSigned(parsedGrand - fileReportedTotal)} đ)`;
      })()
    : "";

  if (type === "bccs") {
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
    uiAlert(testPrefix + `Nạp BCCS2 thành công vào Ngày ${day}:\n\n` + (summaryLines.length ? summaryLines.join("\n") : "(Không có dòng CTV/BankPlus phát sinh)") + (chk ? "\n\n" + chk.text : "") + ccqAlertSuffix + staffScopeNote);
  } else if (type === "erp") {
    const erpLines = appliedSlotIndices
      .map(idx => ({ name: getDayStaffName(m, day, idx), amt: finalSums.erp[idx] }))
      .filter(x => x.amt !== 0)
      .map(x => `• ${x.name}: ${fmt(x.amt)} đ`);
    const totalErp = appliedSlotIndices.reduce((s, idx) => s + (finalSums.erp[idx] || 0), 0);
    uiAlert(testPrefix + `Nạp ERP (DOANH SỐ BÁN) thành công vào Ngày ${day}:\n\n` + (erpLines.length ? erpLines.join("\n") : "(0 đ)") + `\n\nTỔNG CẬP NHẬT: ${fmt(totalErp)} đ` + fileTotalNote + staffScopeNote);
  } else {
    const cardLines = appliedSlotIndices
      .map(idx => ({
        name: getDayStaffName(m, day, idx),
        amt: CARD_RULES.reduce((s, r) => s + Math.round(Number(d.vals[r.key]?.[idx]) || 0), 0)
      }))
      .filter(x => x.amt !== 0)
      .map(x => `• ${x.name}: ${fmt(x.amt)} đ`);
    const totalCardApplied = appliedSlotIndices.reduce((s, idx) => s + CARD_RULES.reduce((a, r) => a + Math.round(Number(d.vals[r.key]?.[idx]) || 0), 0), 0);
    uiAlert(testPrefix + `Nạp Báo cáo Thanh toán Thẻ thành công vào Ngày ${day}:\n\n` + (cardLines.length ? cardLines.join("\n") : "(0 đ)") + `\n\nTỔNG CẬP NHẬT: ${fmt(totalCardApplied)} đ` + fileTotalNote + staffScopeNote);
  }
  closeUploadModal();
  const shouldOpenCcq = (type === "bccs") && (d.bccsCcqItems || []).some(it => it && it.status === "pending" && (!isStaffMode || it.hintStaffIdx === appliedSlotIndices[0] || slotOf(it.hintStaffIdx) < 0));
  if (shouldOpenCcq) {
    openBccsCcqModal(day);
  }
}
// Ghi số báo cáo thẻ vào ngày: tiền theo loại thẻ cho từng NV được phép ghi và các danh sách khoản thẻ.
/** @param {HniImportCtx} ictx */
export function commitCardImportRows(ictx) {
  /** @type {Record<string, number[]>} */
  const preCardVals = {};
  CARD_RULES.forEach(r => {
    preCardVals[r.key] = Array.from({ length: 9 }, (_, s) => clampImportMoneyInt(ictx.d.vals[r.key]?.[s]));
  });
  CARD_RULES.forEach(r => {
    ictx.appliedSlotIndices.forEach((s) => { ictx.d.vals[r.key][s] = clampImportMoneyInt(ictx.finalSums[r.key][s]); });
  });
  ictx.clearCalcLogsForKeys(CARD_RULES.map(r => r.key));
  /** @param {HniCardItem} ci */
  const stripCardTmp = (ci) => {
    if (!ci || typeof ci !== "object") return ci;
    const out = { ...ci };
    delete out._legacyId;
    return out;
  };
  const incomingCardItems = Array.isArray(ictx.payload.knownCardItems) ? ictx.payload.knownCardItems.map((ci) => ({ ...ci })) : [];
  (ictx.selectedExtras || []).forEach((item) => {
    if (Array.isArray(item.items) && item.targetSlot >= 0 && item.targetSlot <= 8) {
      item.items.forEach((ci) => incomingCardItems.push({ ...ci, staffIdx: item.targetSlot }));
    }
  });
  const legacyToNewId = new Map();
  const detailByNewId = new Map();
  incomingCardItems.forEach((ci) => {
    if (ci && ci.id && ci.detail) detailByNewId.set(ci.id, ci.detail);
    if (ci && ci._legacyId && ci.id && ci._legacyId !== ci.id && !legacyToNewId.has(ci._legacyId)) {
      legacyToNewId.set(ci._legacyId, ci.id);
    }
  });
  (Array.isArray(ictx.payload.cardPoolItems) ? ictx.payload.cardPoolItems : []).forEach((/** @type {HniCardPoolItem} */ pi) => {
    if (pi && pi.id && pi.detail && !detailByNewId.has(pi.id)) detailByNewId.set(pi.id, pi.detail);
    if (pi && pi._legacyId && pi.id && pi._legacyId !== pi.id && !legacyToNewId.has(pi._legacyId)) {
      legacyToNewId.set(pi._legacyId, pi.id);
    }
  });
  const incomingSlotsById = new Map();
  incomingCardItems.forEach((ci) => {
    if (!ci || !ci.id) return;
    const cs = Number(ci.staffIdx);
    if (!Number.isInteger(cs) || cs < 0 || cs > 8) return;
    if (!incomingSlotsById.has(ci.id)) incomingSlotsById.set(ci.id, new Set());
    incomingSlotsById.get(ci.id).add(cs);
  });
  const okModalSlots = ictx.reconcileMeta?.okModalSlots;
  const okSlotSet = new Set(
    Array.isArray(okModalSlots)
      ? okModalSlots
      : (!ictx.isStaffMode && ictx.allowedSlotSet
          ? Array.from({ length: 9 }, (_, s) => s).filter(s =>
              !ictx.shouldUpdateSlot(s)
              && CARD_RULES.some(r => preCardVals[r.key][s] !== 0)
              && CARD_RULES.every(r => preCardVals[r.key][s] === Math.round(Number(ictx.finalSums[r.key][s]) || 0))
            )
          : [])
  );
  /** @param {boolean} wasLeg @param {string} nid @param {HniCardItem} item */
  const cardDupRank = (item, wasLeg, nid) => {
    const slot = Number(item && item.staffIdx);
    const incSlots = incomingSlotsById.get(nid);
    const matchesInc = (incSlots && incSlots.has(slot)) ? 1 : 0;
    const isUnchecked = (Number.isInteger(slot) && slot >= 0 && slot <= 8 && !ictx.shouldUpdateSlot(slot)) ? 1 : 0;
    const isNonLegacy = wasLeg ? 0 : 1;
    if (ictx.isStaffMode) {
      return [isNonLegacy, isUnchecked, matchesInc];
    }
    const isOkAndInc = (okSlotSet.has(slot) && matchesInc) ? 1 : 0;
    return [isOkAndInc, isNonLegacy, isUnchecked, matchesInc];
  };
  /** @type {HniCardItem[]} */ const normalizedExistingItems = [];
  const existingByNid = new Map();
  /** @type {{ dup: any; nid: any }[]} */
  const droppedDupItems = [];
  (Array.isArray(ictx.d.cardItems) ? ictx.d.cardItems : []).forEach(it => {
    if (!it || typeof it !== "object") return;
    const origId = it.id;
    const wasLegacy = !!(origId && legacyToNewId.has(origId));
    const nid = wasLegacy ? legacyToNewId.get(origId) : origId;
    const mapped = stripCardTmp(
      wasLegacy
        ? { ...it, id: nid, ...(detailByNewId.has(nid) ? { detail: detailByNewId.get(nid) } : {}) }
        : it
    );
    if (!nid) {
      normalizedExistingItems.push(mapped);
      return;
    }
    if (!existingByNid.has(nid)) {
      existingByNid.set(nid, { wasLegacy, idx: normalizedExistingItems.length });
      normalizedExistingItems.push(mapped);
    } else {
      const prevEntry = existingByNid.get(nid);
      const prevItem = normalizedExistingItems[prevEntry.idx];
      const prevRank = cardDupRank(prevItem, prevEntry.wasLegacy, nid);
      const curRank = cardDupRank(mapped, wasLegacy, nid);
      if (compareRankTuples(curRank, prevRank) > 0) {
        droppedDupItems.push({ dup: prevItem, nid });
        prevEntry.wasLegacy = wasLegacy;
        normalizedExistingItems[prevEntry.idx] = mapped;
      } else {
        droppedDupItems.push({ dup: mapped, nid });
      }
    }
  });
  handleDroppedDuplicateCardItems(ictx, droppedDupItems, existingByNid, normalizedExistingItems, preCardVals);
  const allowedSlots = ictx.allowedSlotSet;
  const preservedOtherItems = allowedSlots
    ? normalizedExistingItems.filter(it => it && !allowedSlots.has(Number(it.staffIdx)))
    : [];
  const filteredIncomingItems = allowedSlots
    ? incomingCardItems.filter((it) => it && allowedSlots.has(Number(it.staffIdx)))
    : incomingCardItems;
  // khoản đã được QL gán / duyệt sang NV khác (cùng mã hoặc mã legacy trước nâng cấp) -> nạp lại file KHÔNG trả khoản về người cũ, không tính 2 lần
  /** @type {Record<string, number>} */
  const prevHolder = {};
  normalizedExistingItems.forEach(it => { if (it && it.id) prevHolder[it.id] = Number(it.staffIdx); });
  /** @type {HniCardItem[]} */ const keptIncoming = [];
  filteredIncomingItems.forEach(it => {
    const h = (prevHolder[it.id] !== undefined)
      ? prevHolder[it.id]
      : (it._legacyId && prevHolder[it._legacyId] !== undefined ? prevHolder[it._legacyId] : undefined);
    const cur = Number(it.staffIdx);
    if (h === undefined || h === cur || !(h >= 0 && h <= 8)) { keptIncoming.push(stripCardTmp(it)); return; }
    const amt = clampImportMoneyInt(it.amount);
    if (!Array.isArray(ictx.d.vals[it.key])) ictx.d.vals[it.key] = Array(9).fill(0);
    ictx.d.vals[it.key][cur] = clampImportMoneyInt((Number(ictx.d.vals[it.key][cur]) || 0) - amt);
    if (ictx.appliedSlotIndices.includes(h)) {
      ictx.d.vals[it.key][h] = clampImportMoneyInt((Number(ictx.d.vals[it.key][h]) || 0) + amt);
      keptIncoming.push(stripCardTmp({ ...it, staffIdx: h }));
    }
    // ngược lại: khoản đang nằm ở NV h (được giữ nguyên trong preservedOtherItems) -> bỏ bản trùng
  });
  if (ictx.isStaffMode || !ictx.allowedSlotSet) {
    // Khoản QL đã gán / duyệt VỀ NV đang nạp (file vẫn ghi tên người cũ) -> giữ lại cho NV này, không làm mất
    const keptIds = new Set(keptIncoming.map(it => it.id));
    /** @type {Record<string, HniCardItem>} */
    const incomingById = {};
    incomingCardItems.forEach((it) => {
      if (it && it.id) incomingById[it.id] = it;
      if (it && it._legacyId && !incomingById[it._legacyId]) incomingById[it._legacyId] = it;
    });
    Object.keys(prevHolder).forEach(id => {
      const h = prevHolder[id];
      const inc = incomingById[id];
      const normId = (inc && inc.id) || legacyToNewId.get(id) || id;
      if (!inc || keptIds.has(normId) || !ictx.appliedSlotIndices.includes(h) || Number(inc.staffIdx) === h || ictx.appliedSlotIndices.includes(Number(inc.staffIdx))) return;
      const amt = clampImportMoneyInt(inc.amount);
      if (!Array.isArray(ictx.d.vals[inc.key])) ictx.d.vals[inc.key] = Array(9).fill(0);
      ictx.d.vals[inc.key][h] = clampImportMoneyInt((Number(ictx.d.vals[inc.key][h]) || 0) + amt);
      keptIncoming.push(stripCardTmp({ ...inc, id: normId, staffIdx: h }));
      keptIds.add(normId);
    });
  }
  remapCardClaimsToNewIds(ictx, legacyToNewId);
  ictx.d.cardItems = [...preservedOtherItems, ...keptIncoming];
  mergeCardPoolInto(ictx.d, ictx.payload.cardPoolItems);
  expandPaymentGroups.bm = true;
  setShowZeroPaymentRows(false);
}

/** @param {number} dayNum */
export function openBccsCcqModal(dayNum) {
  const m = ensureMonth();
  const d = m.days[dayNum];
  const list = (d && Array.isArray(d.bccsCcqItems)) ? d.bccsCcqItems : [];
  if (!list.length) {
    showQuickToast("ℹ️ Ngày này không có dòng Chuyển chủ quyền không cấp SIM trong báo cáo BCCS2.");
    return;
  }
  setActiveBccsCcqDay(dayNum);
  const locked = isDayLocked(dayNum);
  const totalAmt = list.reduce((s, it) => s + (Number(it.amount) || 0), 0);

  const ttl = document.getElementById("bccsCcqModalTitle");
  if (ttl) ttl.textContent = `📡 Phát hiện "Chuyển chủ quyền không cấp SIM" — Ngày ${String(dayNum).padStart(2, "0")}/${String(currentMonth).padStart(2, "0")}`;

  const desc = document.getElementById("bccsCcqModalDesc");
  if (desc) {
    setHtml(desc, locked
      ? `🔒 <strong>Ngày ${dayNum} đang khóa sổ (chỉ xem).</strong> Phát hiện <strong>${list.length}</strong> mục (tổng <strong>${fmt(totalAmt)} đ</strong>) từ báo cáo BCCS2.`
      : `Phát hiện <strong>${list.length}</strong> dòng <strong>"Chuyển chủ quyền không cấp SIM"</strong> (tổng <strong class="u-c-1d4ed8">${fmt(totalAmt)} đ</strong>) trong báo cáo BCCS2 không tự nhận diện vào nhân viên. Hãy tích chọn và chọn nhân viên thực hiện để <strong>cộng thêm vào ô DV 098</strong>:`);
  }

  const isStaffCcq = isStaffCloudAccount();
  const myCcqIdx = isStaffCcq ? getActiveStaffSelfEditIdx(getMonthKey(), dayNum) : -1;
  const tbody = document.getElementById("bccsCcqTbody");
  if (tbody) {
    setHtml(tbody, list.map((it, idx) => {
      const assignedOther = isStaffCcq && it.status === "applied" && slotOf(it.assignedStaffIdx) >= 0 && it.assignedStaffIdx !== myCcqIdx;
      const rowLocked = locked || assignedOther || (isStaffCcq && myCcqIdx < 0);
      const isChecked = isStaffCcq
        ? (it.status === "applied" && slotOf(it.assignedStaffIdx) >= 0)
        : (it.status === "pending" || it.status === "applied");
      const curSel = (it.status === "applied" && slotOf(it.assignedStaffIdx) >= 0) ? slotOf(it.assignedStaffIdx) : (isStaffCcq && myCcqIdx >= 0 ? myCcqIdx : -1);
      const hintTxt = (slotOf(it.hintStaffIdx) >= 0 && m.staff[slotOf(it.hintStaffIdx)])
        ? `<div class="u-fs-11_5px_c-64748b_mt-2px">Gợi ý gần nhất trong file: <strong>${escXml(getDayStaffName(m, dayNum, slotOf(it.hintStaffIdx)))}</strong></div>`
        : "";
      const statusBadge = it.status === "applied" && slotOf(it.assignedStaffIdx) >= 0
        ? `<span class="u-d-inline-block_ml-6px_p-d984">✓ Đã cộng → ${escXml(getDayStaffName(m, dayNum, slotOf(it.assignedStaffIdx)))}</span>`
        : (it.status === "skipped"
            ? `<span class="u-d-inline-block_ml-6px_p-7179">Đang bỏ qua</span>`
            : `<span class="u-d-inline-block_ml-6px_p-5895">Chưa cộng</span>`);

      let staffOpts = "";
      if (isStaffCcq) {
        if (assignedOther) {
          const oSt = getEffectiveStaffForDay(m, dayNum, slotOf(it.assignedStaffIdx));
          staffOpts = `<option value="${it.assignedStaffIdx}" selected>🔒 ${escXml(oSt?.name || ("NV" + (slotOf(it.assignedStaffIdx) + 1)))} (Đã nhận)</option>`;
        } else if (myCcqIdx >= 0) {
          const mySt = getEffectiveStaffForDay(m, dayNum, myCcqIdx);
          staffOpts = `<option value="${myCcqIdx}" selected>👤 ${escXml(mySt?.name || ("NV" + (myCcqIdx + 1)))} (Cột của bạn)</option>`;
        } else {
          staffOpts = `<option value="-1" selected>-- Chưa xác nhận Mã NV --</option>`;
        }
      } else {
        // V29.1: "để sau" (khoản vẫn chờ, app nhắc tiếp) tách riêng khỏi "bỏ qua"
        const isSkipped = it.status === "skipped";
        staffOpts = (it.status === "applied" && curSel >= 0 ? "" : `<option value="-1" ${curSel < 0 && !isSkipped ? "selected" : ""}>-- Chưa chọn, nhắc sau --</option>`) +
          m.staff.map((_, sIdx) => {
            const st = getEffectiveStaffForDay(m, dayNum, sIdx);
            const full = getStaffFullDisplayName(st, sIdx);
            const lbl = (full && normalizeStr(full) !== normalizeStr(st.name)) ? `${st.name} (${full})` : st.name;
            return `<option value="${sIdx}" ${sIdx === curSel ? "selected" : ""}>${escXml(lbl)}</option>`;
          }).join("") + `<option value="-2" ${isSkipped ? "selected" : ""}>🚫 Bỏ qua, không nhắc nữa</option>`;
      }

      return `
        <tr>
          <td class="center"><input type="checkbox" class="bccs-ccq-chk u-w-auto_mw-auto_t-scale-1_15" data-idx="${idx}" ${isChecked ? "checked" : ""} ${rowLocked ? "disabled" : ""} data-act-change="onBccsCcqChkToggle(${idx}, this.checked)" /></td>
          <td class="left u-ws-normal_wb-break-word">
            <strong>${escXml(it.label || "Chuyển chủ quyền không cấp SIM")}</strong>${statusBadge}
            ${hintTxt}
          </td>
          <td><strong class="u-c-1d4ed8">${fmt(it.amount)}</strong></td>
          <td><select class="bccs-ccq-staff yellow-input" data-idx="${idx}" data-on="${curSel}" data-off="${it.status === "pending" ? -1 : -2}" ${rowLocked || isStaffCcq ? "disabled" : ""} data-act-change="onBccsCcqStaffPick(${idx}, this.value)">${staffOpts}</select></td>
        </tr>
      `;
    }).join(""));
  }

  const applyBtn = document.getElementById("btnApplyBccsCcq");
  if (applyBtn) applyBtn.style.display = locked ? "none" : "inline-block";

  const bccsModalEl = document.getElementById("bccsCcqModal");
  if (bccsModalEl) {
    if (bccsModalEl.dataset) bccsModalEl.dataset.targetMk = getMonthKey();
    bccsModalEl.classList.add("open");
  }
}
