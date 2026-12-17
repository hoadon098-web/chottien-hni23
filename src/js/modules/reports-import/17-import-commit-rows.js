// Nạp báo cáo (tách từ 06-import-commit.js, V18.4): ghi số đã nạp vào ngày (commitImportPayload), cộng NV
// phát sinh, ghi dòng BCCS / thẻ, xử lý thẻ trùng bị bỏ và chuyển giải trình thẻ sang mã thẻ mới.
import { addDayActivityLog } from "../undo-auth-admin/07-act-as-staff.js";
import { buildStaffErpHashes } from "../pure/erp-hash.js";
import { CARD_RULES } from "../pure/app-constants.js";
import { clampImportMoneyInt, isConfiguredSlot, normalizeStr } from "../pure/report-text.js";
import { compareRankTuples } from "../pure/report-staff-names.js";
import { clearMgrTouchedStaffOverlays, markSharedReportPulled } from "./00-reports-core-helpers.js";
import { closeUploadModal } from "./01-upload-parse-files.js";
import { dedupeCsvTokens, dedupeDayDataSilent } from "../pure/data-sanitize.js";
import { ensureMonth } from "../core/02-month-day-calc.js";
import { expandPaymentGroups, setShowZeroPaymentRows } from "../state/render.js";
import { fmt, fmtSigned } from "../pure/format-vn.js";
import { getCloudNowMs } from "../cloud-sync/01-cloud-config-core.js";
import { getDayStaffName } from "../pure/day-staff.js";
import { getMonthKey, saveDB } from "../core/01-core-dialogs-state.js";
import { hasFullManagerPrivilege, isStaffCloudAccount } from "../undo-auth-admin/06-staff-code-unlock.js";
import { invalidateMergeSplitIfInRange } from "../data-mutations/08-debt-split-month-cfg.js";
import { isStaffProtected } from "../print-export-storage/06-staff-password.js";
import { managerPreviewStaffMode, undoHistoryStack } from "../state/undo-auth-admin.js";
import { matchCcqPairs, matchCcqPairsDetailed } from "./06-import-commit.js";
import { mergeCardPoolInto, openCardPickModal } from "./11-card-claims.js";
import { openBccsCcqModal } from "./07-bccs-ccq.js";
import { pushUndoState } from "../undo-auth-admin/01-undo-redo.js";
import { renderApp } from "../render-views/02-render-views.js";
import { sanitizeSharedReports } from "../pure/sync-core.js";
import { saveDayUndoSnapshot } from "./05-staff-matching.js";
import { saveHd098ForDayFromLines } from "./02-hd098-invoice.js";
import { setLastUploadCommitOutcome, smartMultiImportRunning } from "../state/reports-import.js";
import { staffConfigUnlocked } from "../state/print-export-storage.js";
import { showQuickToast } from "../print-export-storage/03-export-excel-json.js";
import { uiAlert } from "../core/ui-dialogs.js";

export function saveUnmatchedCardPoolForManager(day, payload, d) {
  if (!d || payload?.type !== "card" || !Array.isArray(payload.cardPoolItems) || !payload.cardPoolItems.length) return false;
  const added = mergeCardPoolInto(d, payload.cardPoolItems);
  let wroteShared = false;
  if (payload.sharedReportDraft && payload.sharedReportDraft.text) {
    if (!d.sharedReports || typeof d.sharedReports !== "object") d.sharedReports = {};
    const upTs = (typeof getCloudNowMs === "function" ? getCloudNowMs() : Date.now());
    d.sharedReports.card = {
      text: payload.sharedReportDraft.text,
      fileName: payload.sharedReportDraft.fileName,
      uploadedAt: upTs,
      by: payload.sharedReportDraft.by
    };
    d.sharedReports = sanitizeSharedReports(d.sharedReports);
    wroteShared = true;
  }
  setLastUploadCommitOutcome("reconciled_only");
  if (added > 0 || wroteShared) saveDB(`${getMonthKey()}/day/${day}`);
  closeUploadModal();
  renderApp();
  showQuickToast(`💳 Đã lưu ${payload.cardPoolItems.length} khoản thẻ vào danh sách chung — chọn nhân viên để gán vào bảng`);
  if (!smartMultiImportRunning) openCardPickModal(day, false);
  return true;
}

export function commitImportPayload(payload, selectedExtras, saveExtraToConfig, replaceDayOnlyNames, targetSlotsFilter, reconcileMeta) {
  if (payload && payload.targetMk && getMonthKey() !== payload.targetMk) {
    setLastUploadCommitOutcome("cancelled");
    return;
  }
  const m = ensureMonth();
  const { day, type, knownSums, fileReportedTotal } = payload;
  const d = m.days[day];
  if (!d.dayStaffOverrides || typeof d.dayStaffOverrides !== "object") d.dayStaffOverrides = {};
  const typeNames = { erp: "Báo cáo ERP", card: "Báo cáo Thẻ", bccs: "Báo cáo BCCS2" };
  const isStaffMode = isStaffCloudAccount();
  const allowedSlotSet = Array.isArray(targetSlotsFilter)
    ? new Set(targetSlotsFilter.map(Number).filter(n => n >= 0 && n <= 8))
    : null;
  const shouldUpdateSlot = (sIdx) => !allowedSlotSet || allowedSlotSet.has(sIdx);

  const canSaveConfig = saveExtraToConfig && !isStaffMode && !(isStaffProtected() && !staffConfigUnlocked && !hasFullManagerPrivilege());
  const willModifyMeta = canSaveConfig && (selectedExtras || []).some(ex => ex && ex.targetSlot >= 0 && ex.targetSlot <= 8);
  const undoTopBefore = undoHistoryStack[undoHistoryStack.length - 1];
  const prevDayUndoSnapshot = d.undoSnapshot || null;
  pushUndoState(`Nạp ${typeNames[type] || type} (Ngày ${day})`, null, willModifyMeta ? null : day);
  const undoPushedEntry = (undoHistoryStack[undoHistoryStack.length - 1] !== undoTopBefore) ? undoHistoryStack[undoHistoryStack.length - 1] : null;
  saveDayUndoSnapshot(day, typeNames[type] || type);
  let totalImportedRows = payload.knownMatchedRows;

  // Tạo bản sao tổng kết hợp (không làm biến đổi mảng gốc của payload)
  const finalSums = {};
  if (type === "erp") finalSums.erp = Array.from({ length: 9 }, (_, s) => clampImportMoneyInt(knownSums.erp?.[s]));
  else if (type === "card") CARD_RULES.forEach(r => { finalSums[r.key] = Array.from({ length: 9 }, (_, s) => clampImportMoneyInt(knownSums[r.key]?.[s])); });
  else if (type === "bccs") {
    finalSums.dv098 = Array.from({ length: 9 }, (_, s) => clampImportMoneyInt(knownSums.dv098?.[s]));
    finalSums.bank = Array.from({ length: 9 }, (_, s) => clampImportMoneyInt(knownSums.bank?.[s]));
  }

  // Cộng thêm các nhân sự phát sinh được Quản lý tick chọn (chỉ với các cột được phép áp dụng)
  const applyDayTempName = !isStaffMode && (replaceDayOnlyNames !== false);
  const replacedTempLog = [];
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

  const clearCalcLogsForKeys = (keys) => {
    if (!d.calcLog || typeof d.calcLog !== "object") return;
    keys.forEach(k => {
      for (let s = 0; s < 9; s++) {
        if (shouldUpdateSlot(s)) delete d.calcLog[`${k}-${s}`];
      }
    });
  };

  const appliedSlotIndices = [];
  for (let s = 0; s < 9; s++) {
    if (shouldUpdateSlot(s)) appliedSlotIndices.push(s);
  }

  // Dữ liệu đã chuẩn bị cho bước ghi số theo loại báo cáo (chỉ đọc; mảng/đối tượng bên trong được ghi trực tiếp).
  const ictx = {
    payload, d, finalSums, isStaffMode, allowedSlotSet, shouldUpdateSlot, appliedSlotIndices,
    clearCalcLogsForKeys, reconcileMeta, selectedExtras, ccqListInPayload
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
      uploadedAt: (typeof getCloudNowMs === "function" ? getCloudNowMs() : Date.now()),
      by: payload.sharedReportDraft.by
    };
    d.sharedReports = sanitizeSharedReports(d.sharedReports);
    if (payload.sharedReportDraft.bySlot >= 0) markSharedReportPulled(day, payload.sharedReportDraft.bySlot, type, d.sharedReports[type]);
  }
  if (type === "bccs" && Array.isArray(payload.hd098Lines) && payload.hd098Lines.length) {
    saveHd098ForDayFromLines(day, payload.hd098Lines, payload.hd098FileName || "", { skipSave: true });
  }

  d.splitBM = null;
  d.splitDV = null;
  const mergeInv = (typeof invalidateMergeSplitIfInRange === "function") ? !!invalidateMergeSplitIfInRange(day) : false;
  if (!isStaffMode) clearMgrTouchedStaffOverlays(getMonthKey(), day, appliedSlotIndices);
  const tempTag = replacedTempLog.length ? ` • Đổi cột ngày ${day}: ${replacedTempLog.join(", ")}` : "";
  const scopeLogTag = isStaffMode
    ? ` • [Riêng cột ${getDayStaffName(m, day, appliedSlotIndices[0])}]`
    : (allowedSlotSet ? ` • [Đối soát QL: cập nhật ${appliedSlotIndices.length} cột]` : "");
  addDayActivityLog(day, `⬆️ Nạp ${typeNames[type] || type} (${totalImportedRows} dòng)${tempTag}${scopeLogTag}`);
  dedupeDayDataSilent(d);
  setLastUploadCommitOutcome("committed");
  saveDB((willModifyMeta || mergeInv) ? [`${getMonthKey()}/meta`, `${getMonthKey()}/day/${day}`] : `${getMonthKey()}/day/${day}`);
  renderApp();

  const testPrefix = managerPreviewStaffMode ? "[🔬 CHẾ ĐỘ TEST SANDBOX — CHỈ CHẠY THỬ, KHÔNG LƯU MÁY / KHÔNG ĐẨY CLOUD]\n\n" : "";
  const staffScopeNote = isStaffMode
    ? `\n\n(🛡️ Chế độ Nhân viên: chỉ cập nhật riêng cột [${getDayStaffName(m, day, appliedSlotIndices[0])}], giữ nguyên toàn bộ số liệu của các nhân viên khác.)`
    : (allowedSlotSet ? `\n\n(⚖️ Đối soát Quản lý: đã áp dụng ${appliedSlotIndices.length} cột đã chọn, giữ nguyên các cột không chọn.)` : "");
  const fileTotalNote = (!isStaffMode && !allowedSlotSet && typeof fileReportedTotal === "number" && !isNaN(fileReportedTotal))
    ? (() => {
        const parsedGrand = (type === "erp")
          ? finalSums.erp.reduce((a, b) => a + b, 0)
          : (type === "card" ? CARD_RULES.reduce((s, r) => s + finalSums[r.key].reduce((a, b) => a + b, 0), 0) : null);
        if (parsedGrand === null) return "";
        return parsedGrand === fileReportedTotal
          ? `\n✓ Khớp 100% dòng Tổng cộng của file (${fmt(fileReportedTotal)} đ)`
          : `\n⚠️ Dòng Tổng cộng của file: ${fmt(fileReportedTotal)} đ (chênh ${fmtSigned(parsedGrand - fileReportedTotal)} đ)`;
      })()
    : "";

  if (type === "bccs") {
    const bankPreserved = payload.hasBankInFile === false;
    const summaryLines = appliedSlotIndices
      .map(idx => ({ name: getDayStaffName(m, day, idx), dv: finalSums.dv098[idx], bk: bankPreserved ? Math.round(Number(d.vals.bank?.[idx]) || 0) : finalSums.bank[idx] }))
      .filter(x => x.dv !== 0 || x.bk !== 0)
      .map(x => `• ${x.name}: DV 098 = ${fmt(x.dv)} đ | Bank${bankPreserved ? " (giữ nguyên)" : ""} = ${fmt(x.bk)} đ | Tổng = ${fmt(x.dv + x.bk)} đ`);
    const relevantCcq = isStaffMode
      ? (d.bccsCcqItems || []).filter(it => it && (it.hintStaffIdx === appliedSlotIndices[0] || it.hintStaffIdx < 0))
      : (d.bccsCcqItems || []);
    const pendingRelevantCcq = relevantCcq.filter(it => it && it.status === "pending");
    const ccqTotal = pendingRelevantCcq.reduce((s, it) => s + (Number(it.amount) || 0), 0);
    const ccqAlertSuffix = pendingRelevantCcq.length > 0
      ? `\n\n⚠️ PHÁT HIỆN ${pendingRelevantCcq.length} DÒNG "CHUYỂN CHỦ QUYỀN KHÔNG CẤP SIM" (${fmt(ccqTotal)} đ)!\n→ Hệ thống sẽ mở ngay hộp kiểm bên DV 098 để bạn chọn nhân viên cộng thêm.`
      : (relevantCcq.length > 0 ? `\n\nℹ️ ${relevantCcq.length} dòng "Chuyển chủ quyền không cấp SIM" giữ nguyên trạng thái đã chọn trước đó.` : "");
    uiAlert(testPrefix + `Nạp BCCS2 thành công vào Ngày ${day}:\n\n` + (summaryLines.length ? summaryLines.join("\n") : "(Không có dòng CTV/BankPlus phát sinh)") + ccqAlertSuffix + staffScopeNote);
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
  const shouldOpenCcq = (type === "bccs") && (d.bccsCcqItems || []).some(it => it && it.status === "pending" && (!isStaffMode || it.hintStaffIdx === appliedSlotIndices[0] || it.hintStaffIdx < 0));
  if (shouldOpenCcq) {
    openBccsCcqModal(day);
  }
}

// Cộng số của các NV lạ mà Quản lý đã chọn gán vào cột (chỉ cột được phép ghi); tùy chọn lưu tên vào cấu hình
// hoặc đổi tên tạm trong ngày.
export function applySelectedExtraStaffToSums(xctx) {
  (xctx.selectedExtras || []).forEach(item => {
    const slot = item.targetSlot;
    if (slot < 0 || slot > 8 || !xctx.shouldUpdateSlot(slot)) return;
    if (xctx.type === "erp") {
      xctx.finalSums.erp[slot] = clampImportMoneyInt(xctx.finalSums.erp[slot] + (item.values.erp || 0));
    } else if (xctx.type === "card") {
      CARD_RULES.forEach(r => {
        xctx.finalSums[r.key][slot] = clampImportMoneyInt(xctx.finalSums[r.key][slot] + (item.values[r.key] || 0));
      });
    } else if (xctx.type === "bccs") {
      xctx.finalSums.dv098[slot] = clampImportMoneyInt(xctx.finalSums.dv098[slot] + (item.values.dv098 || 0));
      xctx.finalSums.bank[slot] = clampImportMoneyInt(xctx.finalSums.bank[slot] + (item.values.bank || 0));
    }
    xctx.totalImportedRows += item.rowCount || 1;

    const chosenName = String(item.customShortName || item.shortName || "").trim();
    if (xctx.canSaveConfig) {
      if (item.bccs) {
        if (!xctx.m.staff[slot].bccs) xctx.m.staff[slot].bccs = item.bccs;
        else if (!normalizeStr(xctx.m.staff[slot].bccs).includes(normalizeStr(item.bccs))) {
          xctx.m.staff[slot].bccs = dedupeCsvTokens(`${xctx.m.staff[slot].bccs}, ${item.bccs}`);
        }
      }
      if (item.erpCode) {
        const otherErpSet = new Set();
        for (let oi = 0; oi < 9; oi++) {
          if (oi === slot) continue;
          String(xctx.m.staff[oi]?.erpCode || "").split(/[,\s;/|]+/).forEach(c => { const cn = normalizeStr(c); if (cn) otherErpSet.add(cn); });
        }
        const safeCodes = String(item.erpCode).split(/[,\s;/|]+/).filter(c => { const cn = normalizeStr(c); return cn && !otherErpSet.has(cn); });
        if (safeCodes.length) {
          xctx.m.staff[slot].erpCode = dedupeCsvTokens([xctx.m.staff[slot].erpCode, ...safeCodes].filter(Boolean).join(", "));
          xctx.m.staff[slot].erpHashes = buildStaffErpHashes(xctx.m.staff[slot].erpCode, xctx.m.staff[slot].erpHashes);
        }
      }
      if (item.fullName && !String(xctx.m.staff[slot].fullName || "").trim()) {
        xctx.m.staff[slot].fullName = String(item.fullName).trim();
      }
      if ((/^nv[1-9]$/i.test(normalizeStr(xctx.m.staff[slot].name)) || !isConfiguredSlot(xctx.m.staff[slot])) && chosenName) {
        xctx.m.staff[slot].name = chosenName;
      }
      delete xctx.d.dayStaffOverrides[String(slot)];
    } else if (xctx.applyDayTempName && (slot >= 6 || !isConfiguredSlot(xctx.m.staff[slot])) && chosenName) {
      const prevOv = xctx.d.dayStaffOverrides[String(slot)] || {};
      const nextErp = dedupeCsvTokens([prevOv.erpCode, item.erpCode].filter(Boolean).join(", "));
      const nextBccs = dedupeCsvTokens([prevOv.bccs, item.bccs].filter(Boolean).join(", "));
      xctx.d.dayStaffOverrides[String(slot)] = {
        name: chosenName,
        fullName: String(item.fullName || prevOv.fullName || "").trim(),
        erpCode: nextErp,
        erpHashes: buildStaffErpHashes(nextErp, prevOv.erpHashes),
        bccs: nextBccs
      };
      xctx.replacedTempLog.push(`${xctx.m.staff[slot]?.name || (slot >= 6 ? ("NV" + (slot - 5)) : ("NV" + (slot + 1)))}→${chosenName}`);
    }
  });
}

// Ghi số báo cáo BCCS vào ngày: DV 098 / BankPlus cho từng NV được phép ghi và danh sách khoản CCQ.
export function commitBccsImportRows(ictx) {
  ictx.appliedSlotIndices.forEach(s => {
    ictx.d.vals.dv098[s] = clampImportMoneyInt(ictx.finalSums.dv098[s]);
    if (ictx.payload.hasBankInFile !== false) ictx.d.vals.bank[s] = clampImportMoneyInt(ictx.finalSums.bank[s]);
  });
  const prevCcq = Array.isArray(ictx.d.bccsCcqItems) ? ictx.d.bccsCcqItems : [];
  const mergeCcqListPreserve = (list) => {
    const matched = matchCcqPairs(prevCcq, list);
    return JSON.parse(JSON.stringify(list)).map((c, idx) => {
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
    const myCcqIncoming = ictx.ccqListInPayload.filter(it => it && (it.hintStaffIdx === mySlot || it.hintStaffIdx < 0));
    if (myCcqIncoming.length > 0) {
      const matched = matchCcqPairs(prevCcq, myCcqIncoming);
      const toAdd = myCcqIncoming.filter((it, idx) => it && !matched[idx]);
      if (toAdd.length) ictx.d.bccsCcqItems = [...prevCcq, ...JSON.parse(JSON.stringify(toAdd))];
    }
  } else if (!ictx.allowedSlotSet || ictx.appliedSlotIndices.length === 9) {
    ictx.d.bccsCcqItems = mergeCcqListPreserve(ictx.ccqListInPayload);
  } else {
    const okSlotSet = new Set(Array.isArray(ictx.reconcileMeta && ictx.reconcileMeta.okModalSlots) ? ictx.reconcileMeta.okModalSlots : []);
    const hasUncheckedDiffs = ictx.reconcileMeta ? !!ictx.reconcileMeta.hasUncheckedDiffs : true;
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
    ictx.d.bccsCcqItems.forEach(it => {
      if (it && it.status === "applied" && it.assignedStaffIdx >= 0 && it.assignedStaffIdx <= 8 && ictx.shouldUpdateSlot(it.assignedStaffIdx)) {
        const ccqAmt = clampImportMoneyInt(it.amount);
        ictx.d.vals.dv098[it.assignedStaffIdx] = clampImportMoneyInt((Number(ictx.d.vals.dv098[it.assignedStaffIdx]) || 0) + ccqAmt);
        ictx.finalSums.dv098[it.assignedStaffIdx] = clampImportMoneyInt((Number(ictx.finalSums.dv098[it.assignedStaffIdx]) || 0) + ccqAmt);
      }
    });
  }
  ictx.clearCalcLogsForKeys(ictx.payload.hasBankInFile !== false ? ["dv098", "bank"] : ["dv098"]);
}

// Ghi số báo cáo thẻ vào ngày: tiền theo loại thẻ cho từng NV được phép ghi và các danh sách khoản thẻ.
export function commitCardImportRows(ictx) {
  const preCardVals = {};
  CARD_RULES.forEach(r => {
    preCardVals[r.key] = Array.from({ length: 9 }, (_, s) => clampImportMoneyInt(ictx.d.vals[r.key]?.[s]));
  });
  CARD_RULES.forEach(r => {
    ictx.appliedSlotIndices.forEach(s => { ictx.d.vals[r.key][s] = clampImportMoneyInt(ictx.finalSums[r.key][s]); });
  });
  ictx.clearCalcLogsForKeys(CARD_RULES.map(r => r.key));
  const stripCardTmp = (ci) => {
    if (!ci || typeof ci !== "object") return ci;
    const out = { ...ci };
    delete out._legacyId;
    return out;
  };
  const incomingCardItems = Array.isArray(ictx.payload.knownCardItems) ? ictx.payload.knownCardItems.map(ci => ({ ...ci })) : [];
  (ictx.selectedExtras || []).forEach(item => {
    if (Array.isArray(item.items) && item.targetSlot >= 0 && item.targetSlot <= 8) {
      item.items.forEach(ci => incomingCardItems.push({ ...ci, staffIdx: item.targetSlot }));
    }
  });
  const legacyToNewId = new Map();
  const detailByNewId = new Map();
  incomingCardItems.forEach(ci => {
    if (ci && ci.id && ci.detail) detailByNewId.set(ci.id, ci.detail);
    if (ci && ci._legacyId && ci.id && ci._legacyId !== ci.id && !legacyToNewId.has(ci._legacyId)) {
      legacyToNewId.set(ci._legacyId, ci.id);
    }
  });
  (Array.isArray(ictx.payload.cardPoolItems) ? ictx.payload.cardPoolItems : []).forEach(pi => {
    if (pi && pi.id && pi.detail && !detailByNewId.has(pi.id)) detailByNewId.set(pi.id, pi.detail);
    if (pi && pi._legacyId && pi.id && pi._legacyId !== pi.id && !legacyToNewId.has(pi._legacyId)) {
      legacyToNewId.set(pi._legacyId, pi.id);
    }
  });
  const incomingSlotsById = new Map();
  incomingCardItems.forEach(ci => {
    if (!ci || !ci.id) return;
    const cs = Number(ci.staffIdx);
    if (!Number.isInteger(cs) || cs < 0 || cs > 8) return;
    if (!incomingSlotsById.has(ci.id)) incomingSlotsById.set(ci.id, new Set());
    incomingSlotsById.get(ci.id).add(cs);
  });
  const okSlotSet = new Set(
    Array.isArray(ictx.reconcileMeta && ictx.reconcileMeta.okModalSlots)
      ? ictx.reconcileMeta.okModalSlots
      : (!ictx.isStaffMode && ictx.allowedSlotSet
          ? Array.from({ length: 9 }, (_, s) => s).filter(s =>
              !ictx.shouldUpdateSlot(s)
              && CARD_RULES.some(r => preCardVals[r.key][s] !== 0)
              && CARD_RULES.every(r => preCardVals[r.key][s] === Math.round(Number(ictx.finalSums[r.key][s]) || 0))
            )
          : [])
  );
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
  const normalizedExistingItems = [];
  const existingByNid = new Map();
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
  const preservedOtherItems = ictx.allowedSlotSet
    ? normalizedExistingItems.filter(it => it && !ictx.allowedSlotSet.has(Number(it.staffIdx)))
    : [];
  const filteredIncomingItems = ictx.allowedSlotSet
    ? incomingCardItems.filter(it => it && ictx.allowedSlotSet.has(Number(it.staffIdx)))
    : incomingCardItems;
  // khoản đã được QL gán / duyệt sang NV khác (cùng mã hoặc mã legacy trước nâng cấp) -> nạp lại file KHÔNG trả khoản về người cũ, không tính 2 lần
  const prevHolder = {};
  normalizedExistingItems.forEach(it => { if (it && it.id) prevHolder[it.id] = Number(it.staffIdx); });
  const keptIncoming = [];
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
    const incomingById = {};
    incomingCardItems.forEach(it => {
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

// Quản lý nạp lại thẻ: khoản trùng bị bỏ ở cột NV không được ghi lần này thì trừ lại tiền đã cộng trùng (chỉ khi khoản giữ lại cần bù).
export function handleDroppedDuplicateCardItems(ictx, droppedDupItems, existingByNid, normalizedExistingItems, preCardVals) {
  if (!ictx.isStaffMode && droppedDupItems.length) {
    const keptSumBySlotKey = new Map();
    normalizedExistingItems.forEach(it => {
      const ks = Number(it.staffIdx);
      if (!it.key || !Number.isInteger(ks) || ks < 0 || ks > 8) return;
      const mapKey = `${it.key}:${ks}`;
      keptSumBySlotKey.set(mapKey, (keptSumBySlotKey.get(mapKey) || 0) + Math.round(Number(it.amount) || 0));
    });
    const deductedDupNids = new Set();
    droppedDupItems.forEach(({ dup, nid }) => {
      const ds = Number(dup.staffIdx);
      const dk = dup.key;
      const damt = Math.round(Number(dup.amount) || 0);
      if (!dk || !Number.isInteger(ds) || ds < 0 || ds > 8 || damt === 0 || ictx.shouldUpdateSlot(ds)) return;
      if (!Array.isArray(ictx.d.vals[dk])) return;
      if (nid && deductedDupNids.has(nid)) return;
      const winEntry = nid ? existingByNid.get(nid) : null;
      const winItem = winEntry ? normalizedExistingItems[winEntry.idx] : null;
      const ws = winItem ? Number(winItem.staffIdx) : -1;
      if (!Number.isInteger(ws) || ws < 0 || ws > 8 || !ictx.shouldUpdateSlot(ws)) return;
      const preW = preCardVals[dk]?.[ws] || 0;
      const keptW = keptSumBySlotKey.get(`${dk}:${ws}`) || 0;
      const winnerNeedsBacking = damt > 0 ? (preW < keptW) : (preW > keptW);
      if (!winnerNeedsBacking) return;
      const curV = Math.round(Number(ictx.d.vals[dk][ds]) || 0);
      const keptSum = keptSumBySlotKey.get(`${dk}:${ds}`) || 0;
      if (damt > 0 && curV > keptSum) {
        ictx.d.vals[dk][ds] = Math.max(keptSum, curV - damt);
        if (nid) deductedDupNids.add(nid);
      } else if (damt < 0 && curV < keptSum) {
        ictx.d.vals[dk][ds] = Math.min(keptSum, curV - damt);
        if (nid) deductedDupNids.add(nid);
      }
    });
  }
}

// Khoản thẻ đổi sang mã mới (từ mã cũ trước nâng cấp): đổi theo trong danh sách NV đã nhận hộ, bỏ trùng.
export function remapCardClaimsToNewIds(ictx, legacyToNewId) {
  if (legacyToNewId.size && Array.isArray(ictx.d.cardClaims)) {
    for (let s = 0; s < ictx.d.cardClaims.length; s++) {
      if (!Array.isArray(ictx.d.cardClaims[s]) || !ictx.d.cardClaims[s].length) continue;
      const seenClaim = new Map();
      const nextClaims = [];
      ictx.d.cardClaims[s].forEach(c => {
        if (!c || !c.id) return;
        const mapped = legacyToNewId.get(c.id) || c.id;
        const nextObj = mapped !== c.id ? { ...c, id: mapped } : c;
        if (!seenClaim.has(mapped)) {
          seenClaim.set(mapped, nextClaims.length);
          nextClaims.push(nextObj);
        } else {
          const idx = seenClaim.get(mapped);
          const prevRaw = nextClaims[idx] && nextClaims[idx].ts;
          const curRaw = nextObj.ts;
          const prevTs = Number.isFinite(Number(prevRaw)) ? Number(prevRaw) : Infinity;
          const curTs = Number.isFinite(Number(curRaw)) ? Number(curRaw) : Infinity;
          if (curTs < prevTs) nextClaims[idx] = nextObj;
        }
      });
      ictx.d.cardClaims[s] = nextClaims;
    }
  }
}
