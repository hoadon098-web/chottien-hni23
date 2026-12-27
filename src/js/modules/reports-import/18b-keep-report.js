// @chunk reports
// V28.2: hộp đối soát đang so với file nào, và lưu báo cáo mới thay báo cáo cũ khi số đã khớp.
import { emitSignal } from "../core/signals.js";
import { getCloudNowMs } from "../core/cloud-clock.js";
import { getMonthKey } from "../core/01-core-dialogs-state.js";
import { saveDB } from "../core/01-save-db.js";
import { ensureMonth } from "../core/02-month-day-calc.js";
import { addDayActivityLog } from "../core/activity-log.js";
import { escXml } from "../core/ui-toast.js";
import { fmt, vnDateParts } from "../pure/format-vn.js";
import { sanitizeSharedReports } from "../pure/sync-core.js";
import { setLastUploadCommitOutcome } from "../state/reports-import.js";
import { closeUploadModal } from "./01-upload-parse-files.js";
import { saveHd098ForDayFromLines } from "./02-hd098-invoice.js";
import { mergeCardPoolInto } from "./11-card-claims.js";
import { approvedCardLines } from "./18c-approved-cards.js";
import { openLockedDayToWrite, setLockedReconcileNote } from "./18-locked-day-reconcile.js";

/** Dòng ghi rõ đang so với file nào (V28.2). @param {HniImportPayload} payload */
export function reconcileSourceHtml(payload) {
  const src = payload.source;
  if (!src || (!src.fileName && !src.printedAt && !src.fromShared)) return "";
  const bits = [src.fileName ? `<strong>${escXml(src.fileName)}</strong>` : "", src.printedAt ? `in lúc <strong>${escXml(src.printedAt)}</strong>` : ""].filter(Boolean).join(" • ");
  if (!src.fromShared) return `<span class="rec-source">📄 So với file vừa tải: ${bits}</span>`;
  const at = src.savedAt ? vnDateParts(src.savedAt) : null;
  return `<span class="rec-source is-old">🕘 So với báo cáo <strong>đã lưu trước đó</strong>${at ? ` lúc <strong>${at.hhmm} ngày ${at.day}/${at.month}</strong>` : ""}${bits ? `: ${bits}` : ""}. Có file mới hơn thì tải file đó lên.</span>`;
}

/** V28.2: báo cáo mới khớp hết với bảng thì thay báo cáo cũ đã lưu. Trước đây giữ bản cũ nên "Cần duyệt" và nút BC mới nhất vẫn báo lệch.
 * @param {HniImportPayload} payload */
export function keepMatchedReport(payload) {
  const draft = payload.sharedReportDraft;
  const d = ensureMonth().days[payload.day];
  if (!draft || !draft.text || !d) return;
  storeSharedDraft(d, payload, draft);
  if (payload.type === "bccs" && Array.isArray(payload.hd098Lines) && payload.hd098Lines.length) {
    saveHd098ForDayFromLines(payload.day, payload.hd098Lines, payload.hd098FileName || "", { skipSave: true });
  }
  addDayActivityLog(payload.day, `📄 Báo cáo ${String(payload.type).toUpperCase()} mới khớp với bảng, thay báo cáo đã lưu`);
  saveDB(`${getMonthKey()}/day/${payload.day}`);
  emitSignal("render");
}
/** @param {HniDay} d @param {HniImportPayload} payload @param {HniSharedDraft} draft */
export function storeSharedDraft(d, payload, draft) {
  if (!d.sharedReports || typeof d.sharedReports !== "object") d.sharedReports = {};
  d.sharedReports[payload.type] = {
    text: draft.text, fileName: draft.fileName, uploadedAt: getCloudNowMs(), by: draft.by, ...(draft.sums ? { sums: draft.sums } : {})
  };
  d.sharedReports = sanitizeSharedReports(d.sharedReports);
  if (payload.type === "card" && Array.isArray(payload.cardPoolItems) && payload.cardPoolItems.length) mergeCardPoolInto(d, payload.cardPoolItems);
}
/** Đối soát ngày đã khóa mà mọi cột đều khớp: không hỏi gì, chỉ ghi vào bảng tổng kết.
 * @param {HniImportPayload} payload @param {HniDay} d @param {number} n @param {HniCcqItem[]} ccqNew dòng chuyển chủ quyền có trong file mà bảng chưa có */
export function noteLockedAllMatch(payload, d, n, ccqNew) {
  setLastUploadCommitOutcome("reconciled_only");
  closeUploadModal();
  // Báo cáo đã lưu khác số với file mới thì "Cần duyệt" còn nhắc lệch mãi: thay bằng file mới.
  const old = d.sharedReports ? d.sharedReports[payload.type] : null, draft = payload.sharedReportDraft;
  if (old && old.sums && draft && draft.sums && JSON.stringify(old.sums) !== JSON.stringify(sanitizeSharedReports({ [payload.type]: { ...draft, uploadedAt: 1 } })[payload.type]?.sums)) {
    openLockedDayToWrite(payload.day);
    keepMatchedReport(payload);
  }
  if (ccqNew.length) {
    setLockedReconcileNote("warn", `Khớp ${n} nhân viên, nhưng có ${ccqNew.length} dòng chuyển chủ quyền chưa có trên bảng`,
      [...ccqNew.map(c => `• ${c.label}: ${fmt(c.amount)}đ`), "Muốn cộng cho nhân viên: mở khóa ngày rồi nạp lại file này."]);
  } else setLockedReconcileNote("ok", `Khớp hết ${n} nhân viên${payload.approvedCards?.length ? ` (${payload.approvedCards.length} khoản lên hộ đã duyệt được bỏ qua)` : ""}, không phải sửa gì`, approvedCardLines(ensureMonth(), payload));
}
