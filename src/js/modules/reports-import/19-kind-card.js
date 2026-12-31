// @chunk reports
// V29.3: mọi việc riêng của báo cáo Thẻ / QR (đọc file, ghi số vào ngày, câu thông báo). Luồng nạp chung gọi qua 19-report-kinds.js,
// nên sửa file này không ảnh hưởng loại báo cáo khác.
import { emitSignal } from "../core/signals.js";
import { getCloudNowMs } from "../core/cloud-clock.js";
import { getMonthKey } from "../core/01-core-dialogs-state.js";
import { saveDB } from "../core/01-save-db.js";
import { uiAlert } from "../core/ui-dialogs.js";
import { showQuickToast } from "../core/ui-toast.js";
import { CARD_RULES } from "../pure/app-constants.js";
import { moveApprovedCardsToHolder, takeApprovedUnknownCards } from "../pure/card-claims.js";
import { getDayStaffName } from "../pure/day-staff.js";
import { fmt } from "../pure/format-vn.js";
import { sanitizeSharedReports } from "../pure/sync-core.js";
import { uploadContext } from "../state/core.js";
import { setLastUploadCommitOutcome, smartMultiImportRunning } from "../state/reports-import.js";
import { closeUploadModal } from "./01-upload-parse-files.js";
import { openCardPickModal } from "./11-card-claims-p2.js";
import { mergeCardPoolInto } from "./11-card-claims.js";
import { parseCardReportLines } from "./15-erp-card-parsers.js";
import { commitCardImportRows } from "./19-kind-card-write.js";

/** @param {number} day @param {HniImportPayload} payload @param {HniDay} d */
export function saveUnmatchedCardPoolForManager(day, payload, d) {
  if (!d || payload?.type !== "card" || !Array.isArray(payload.cardPoolItems) || !payload.cardPoolItems.length) return false;
  const added = mergeCardPoolInto(d, payload.cardPoolItems);
  let wroteShared = false;
  if (payload.sharedReportDraft && payload.sharedReportDraft.text) {
    if (!d.sharedReports || typeof d.sharedReports !== "object") d.sharedReports = {};
    const upTs = getCloudNowMs();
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
  emitSignal("render");
  showQuickToast(`💳 Đã lưu ${payload.cardPoolItems.length} khoản thẻ vào danh sách chung — chọn nhân viên để gán vào bảng`);
  if (!smartMultiImportRunning) openCardPickModal(day, false);
  return true;
}

/** NV không có khoản thẻ nào của mình vẫn lưu danh sách chung để tìm & nhận khoản NV khác lên hộ. @param {HniStaffShareCtx} sctx */
function saveCardPoolForOthers(sctx) {
  const { payload: { day, cardPoolItems }, d, myName, saveShared } = sctx;
  if (!cardPoolItems.length) return false;
  const added = mergeCardPoolInto(d, cardPoolItems);
  const wroteShared = saveShared(d);
  if (added > 0 || wroteShared) {
    setLastUploadCommitOutcome("reconciled_only");
    saveDB(`${getMonthKey()}/day/${day}`);
  }
  closeUploadModal && closeUploadModal();
  emitSignal("render");
  uiAlert(`ℹ️ File không có khoản thẻ nào đứng tên [${myName}].\n\nĐã lưu danh sách ${cardPoolItems.length} khoản thẻ của cửa hàng — mở [🔎 Khoản thẻ NV khác lên hộ] để tích khoản người khác lên hộ cho bạn.`);
  if (!uploadContext.fromShared && !smartMultiImportRunning) openCardPickModal(day);
  return true;
}

/** @type {HniReportKind} */
export const cardKind = {
  name: "Báo cáo Thẻ",
  longName: "Báo cáo Thanh toán Thẻ / QR",
  keys: CARD_RULES.map(r => r.key),
  diffLabels: Object.fromEntries(CARD_RULES.map(r => [r.key, r.label])),
  parse: parseCardReportLines,
  unknownHtml: (v) => CARD_RULES
    .filter(r => (v[r.key] || 0) !== 0)
    .map(r => `${r.label}: <strong>${fmt(v[r.key])} đ</strong>`)
    .join(" | "),
  hasStaffData: (payload, slot) => CARD_RULES.some(r => Math.round(Number(payload.knownSums[r.key][slot]) || 0) !== 0) || payload.knownCardItems.some((it) => it.staffIdx === slot),
  saveForOthers: saveCardPoolForOthers,
  // V28.3: khoản của thu ngân chưa có trong Nhân sự nhưng đã duyệt cho NV khác thì tính cho người nhận.
  takeApproved: (d, rctx) => takeApprovedUnknownCards(d?.cardItems, rctx.cardPoolItems, rctx.unknownMap, rctx.knownCardItems, rctx.knownSums),
  // V28.3: khoản lên hộ Quản lý đã duyệt thì tính cho người nhận trước khi so. Máy nhân viên tự xử lý lúc ghi (commitCardImportRows).
  moveApproved: (d, payload) => moveApprovedCardsToHolder(d?.cardItems, payload.knownCardItems, payload.knownSums),
  previewItems(payload, extras) {
    const items = Array.isArray(payload.knownCardItems) ? [...payload.knownCardItems] : [];
    extras.forEach((item) => {
      if (item.targetSlot < 0 || item.targetSlot > 8 || !Array.isArray(item.items)) return;
      item.items.forEach((ci) => items.push({ ...ci, staffIdx: item.targetSlot }));
    });
    return items;
  },
  missesDetail: (d, items, slot) => !(Array.isArray(d.cardItems) && d.cardItems.some(it => it.staffIdx === slot)) && items.some(it => it.staffIdx === slot),
  storeWithReport(d, payload) {
    if (Array.isArray(payload.cardPoolItems) && payload.cardPoolItems.length) mergeCardPoolInto(d, payload.cardPoolItems);
  },
  saveUnmatched: saveUnmatchedCardPoolForManager,
  write: commitCardImportRows,
  parsedTotal: (sums) => CARD_RULES.reduce((s, r) => s + sums[r.key].reduce((a, b) => a + b, 0), 0),
  doneText(ictx, notes) {
    const { m, d, appliedSlotIndices, payload: { day } } = ictx;
    /** @param {number} idx */
    const slotSum = (idx) => CARD_RULES.reduce((s, r) => s + Math.round(Number(d.vals[r.key]?.[idx]) || 0), 0);
    const cardLines = appliedSlotIndices
      .map(idx => ({ name: getDayStaffName(m, day, idx), amt: slotSum(idx) }))
      .filter(x => x.amt !== 0)
      .map(x => `• ${x.name}: ${fmt(x.amt)} đ`);
    const totalCardApplied = appliedSlotIndices.reduce((s, idx) => s + slotSum(idx), 0);
    return `Nạp Báo cáo Thanh toán Thẻ thành công vào Ngày ${day}:\n\n` + (cardLines.length ? cardLines.join("\n") : "(0 đ)") + `\n\nTỔNG CẬP NHẬT: ${fmt(totalCardApplied)} đ` + notes.fileTotal + notes.staffScope;
  }
};
