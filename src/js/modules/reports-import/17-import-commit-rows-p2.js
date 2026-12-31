// @chunk reports
// Phần 2 của 17-import-commit-rows.js (V22.0: tách để mỗi file dưới 450 dòng code). File này chỉ import từ file gốc, file gốc không import ngược lại.
import { emitSignal } from "../core/signals.js";
import { getCloudNowMs } from "../core/cloud-clock.js";
import { getMonthKey } from "../core/01-core-dialogs-state.js";
import { saveDB } from "../core/01-save-db.js";
import { ensureMonth } from "../core/02-month-day-calc.js";
import { isStaffCloudAccount } from "../core/session-role.js";
import { uiAlert } from "../core/ui-dialogs.js";
import { invalidateMergeSplitIfInRange } from "../core/merge-split.js";
import { isStaffProtected } from "../core/staff-protect.js";
import { dedupeDayDataSilent } from "../pure/data-sanitize.js";
import { getDayStaffName } from "../pure/day-staff.js";
import { fmt, fmtSigned } from "../pure/format-vn.js";
import { sanitizeSharedReports } from "../pure/sync-core.js";
import { staffConfigUnlocked } from "../state/app-lock.js";
import { setLastUploadCommitOutcome } from "../state/reports-import.js";
import { managerPreviewStaffMode } from "../state/session.js";
import { undoHistoryStack } from "../state/undo.js";
import { hasFullManagerPrivilege } from "../core/manager-guard.js";
import { addDayActivityLog } from "../core/activity-log.js";
import { clearMgrTouchedStaffOverlays } from "../core/cloud-marks.js";
import { markSharedReportPulled } from "./00-reports-core-helpers.js";
import { closeUploadModal } from "./01-upload-parse-files.js";
import { markDayUndoAfter, saveDayUndoSnapshot } from "./05-staff-matching-p2.js";
import { applySelectedExtraStaffToSums } from "./17-import-commit-rows.js";
import { copyKindSums, reportKind } from "./19-report-kinds.js";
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
  const kind = reportKind(type);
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
  emitSignal("undoPoint", `Nạp ${kind.name} (Ngày ${day})`, null, willModifyMeta ? null : day);
  const undoPushedEntry = (undoHistoryStack[undoHistoryStack.length - 1] !== undoTopBefore) ? undoHistoryStack[undoHistoryStack.length - 1] : null;
  saveDayUndoSnapshot(day, kind.name);
  let totalImportedRows = payload.knownMatchedRows;

  // Tạo bản sao tổng kết hợp (không làm biến đổi mảng gốc của payload)
  const finalSums = copyKindSums(kind, knownSums);

  // Cộng thêm các nhân sự phát sinh được Quản lý tick chọn (chỉ với các cột được phép áp dụng)
  const applyDayTempName = !isStaffMode && (replaceDayOnlyNames !== false);
  /** @type {string[]} */ const replacedTempLog = [];
  const xctx = {
    applyDayTempName, canSaveConfig, d, finalSums, m, replacedTempLog, selectedExtras, shouldUpdateSlot, type,
    get totalImportedRows() { return totalImportedRows; }, set totalImportedRows(v) { totalImportedRows = v; },
  };
  applySelectedExtraStaffToSums(xctx);

  const pendingItems = kind.pendingItems ? kind.pendingItems(payload) : [];
  if (totalImportedRows <= 0 && pendingItems.length === 0 && !reconcileMeta) {
    // không nạp gì → trả lại mốc [Hoàn tác nạp] của lần nạp thật trước đó & bỏ bước hoàn tác rỗng
    d.undoSnapshot = prevDayUndoSnapshot;
    if (undoPushedEntry && undoHistoryStack[undoHistoryStack.length - 1] === undoPushedEntry) undoHistoryStack.pop();
    if (!isStaffMode && kind.saveUnmatched?.(day, payload, d)) return;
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
    payload, m, d, finalSums, isStaffMode, allowedSlotSet, shouldUpdateSlot, appliedSlotIndices,
    clearCalcLogsForKeys, reconcileMeta: reconcileMeta || null, selectedExtras, ccqListInPayload: pendingItems
  };
  kind.write(ictx);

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
  kind.storeInvoice?.(day, payload);

  dropDaySplit(d);
  const mergeInv = !!invalidateMergeSplitIfInRange(day);
  if (!isStaffMode) clearMgrTouchedStaffOverlays(getMonthKey(), day, appliedSlotIndices);
  const tempTag = replacedTempLog.length ? ` • Đổi cột ngày ${day}: ${replacedTempLog.join(", ")}` : "";
  const scopeLogTag = isStaffMode
    ? ` • [Riêng cột ${getDayStaffName(m, day, appliedSlotIndices[0])}]`
    : (allowedSlotSet ? ` • [Đối soát QL: cập nhật ${appliedSlotIndices.length} cột]` : "");
  addDayActivityLog(day, `⬆️ Nạp ${kind.name} (${totalImportedRows} dòng)${tempTag}${scopeLogTag}`);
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
        if (!kind.parsedTotal) return "";
        const parsedGrand = kind.parsedTotal(finalSums);
        return parsedGrand === fileReportedTotal
          ? `\n✓ Khớp 100% dòng Tổng cộng của file (${fmt(fileReportedTotal)} đ)`
          : `\n⚠️ Dòng Tổng cộng của file: ${fmt(fileReportedTotal)} đ (chênh ${fmtSigned(parsedGrand - fileReportedTotal)} đ)`;
      })()
    : "";

  uiAlert(testPrefix + kind.doneText(ictx, { fileTotal: fileTotalNote, staffScope: staffScopeNote }));
  closeUploadModal();
  kind.afterDone?.(ictx);
}
