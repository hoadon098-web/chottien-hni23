// @chunk reports
// V22.1: tách từ 03-smart-import.js để các module không còn vòng phụ thuộc (bỏ cổng core/ports.js).
// Gồm: pullMySharedReports, processSmartMultiFiles, handleSmartMultiFileInput, handleReportFile
import { emitSignal } from "../core/signals.js";
import { getMonthKey } from "../core/01-core-dialogs-state.js";
import { isDayLocked } from "../core/02-month-day-calc.js";
import { isStaffCloudAccount } from "../core/session-role.js";
import { getActiveStaffSelfEditIdx } from "../core/staff-self-edit.js";
import { getAlertSink, setAlertSink, uiAlert } from "../core/ui-dialogs.js";
import { showQuickToast } from "../core/ui-toast.js";
import { flushActiveInputBeforeAction } from "../core/active-input.js";
import { parseErpProductSummary } from "../pure/report-text.js";
import { currentMonth, currentTab, setUploadContext } from "../state/core.js";
import { activeBccsCcqDay, lastUploadCommitOutcome, pendingImportState, pendingManagerReconcileState, setLastUploadCommitOutcome, setSharedPullRunning, setSmartMultiImportRunning, sharedPullRunning, smartMultiImportRunning, smartUploadTargetDay } from "../state/reports-import.js";
import { ensureStaffIdentityVerifiedOnView } from "../session/06-get-staff-edit-block-reason.js";
import { getStaffEditBlockReason } from "../core/edit-guards.js";
import { fmtSharedTime, markSharedReportPulled, SHARED_TYPE_LABEL, sharedReportsSummaryText } from "./00-reports-core-helpers.js";
import { getSharedReportsForDay } from "../core/report-queries.js";
import { isSharedReportFresh } from "../core/shared-report.js";
import { autoDetectReportType, readReportFileToText, showImportBatchSummary } from "./03-smart-import.js";
import { beginLockedReconcile, finishLockedReconcile, takeLockedReconcileNote } from "./18-locked-day-reconcile.js";
import { waitForManagerReconcileModalResolution } from "./06-import-commit.js";
import { waitForBccsCcqModalResolution, waitForExtraStaffModalResolution } from "./06b-extra-staff-modal.js";
import { processReportFileObject, processUploadedReport } from "./09-process-uploaded-report-p2.js";
import { mustEl } from "../core/dom.js";

// ===== LẤY DỮ LIỆU CHỐT CỦA TÔI từ báo cáo chung =====
/** @param {number} dayNum @param {string[]} onlyTypes @param {{ auto: boolean }} opts */
export async function pullMySharedReports(dayNum, onlyTypes, opts) {
  const autoMode = !!(opts && opts.auto);
  if (sharedPullRunning) return;
  if (!isStaffCloudAccount()) return;
  const blk = getStaffEditBlockReason(dayNum);
  if (blk) {
    if (!autoMode) {
      if (blk.code === "unverified") ensureStaffIdentityVerifiedOnView();
      else uiAlert(blk.msg);
    }
    return;
  }
  flushActiveInputBeforeAction();
  const slot = getActiveStaffSelfEditIdx(getMonthKey(), dayNum);
  let list = getSharedReportsForDay(dayNum);
  if (Array.isArray(onlyTypes)) list = list.filter(x => onlyTypes.includes(x.type));
  if (!list.length) { uiAlert("Chưa có báo cáo chung nào cho ngày này. Hãy nạp file báo cáo."); return; }
  const stale = list.filter(x => !isSharedReportFresh(x.rep));
  list = list.filter(x => isSharedReportFresh(x.rep));
  if (!list.length) {
    uiAlert(`⏱ Báo cáo chung đã quá 15 phút (${sharedReportsSummaryText(stale)}).\n\nĐể số liệu chính xác, hãy xuất và NẠP BÁO CÁO MỚI. Báo cáo bạn nạp sẽ thành báo cáo chung mới cho các bạn khác.`);
    emitSignal("render");
    return;
  }
  setSharedPullRunning(true);
  const targetMk = getMonthKey();
  const results = [];
  const origSink = getAlertSink();
  try {
    for (const { type, rep } of list) {
      if (getMonthKey() !== targetMk) break;
      /** @type {string[]} */
      const msgs = [];
      setAlertSink((t) => {
        if (pendingImportState || pendingManagerReconcileState || activeBccsCcqDay !== null) {
          const cur = getAlertSink();
          setAlertSink(origSink);
          try { uiAlert(t); } finally { setAlertSink(cur); }
          return;
        }
        msgs.push(String(t == null ? "" : t));
      });
      try {
        setUploadContext({ day: dayNum, type, fileName: rep.fileName || "", fromFile: true, fromShared: true, targetMk });
        setLastUploadCommitOutcome("none");
        mustEl("reportPasteArea").value = rep.text;
        await processUploadedReport();
        if (pendingImportState) await waitForExtraStaffModalResolution();
        if (pendingManagerReconcileState) await waitForManagerReconcileModalResolution();
        if (activeBccsCcqDay !== null) await waitForBccsCcqModalResolution();
      } finally {
        setAlertSink(origSink);
      }
      if (getMonthKey() !== targetMk) break;
      const lbl = `${SHARED_TYPE_LABEL[type]} (nạp lúc ${fmtSharedTime(rep.uploadedAt)})`;
      if (lastUploadCommitOutcome === "committed") {
        markSharedReportPulled(dayNum, slot, type, rep);
        results.push(`✅ ${lbl}: đã điền số vào cột của bạn`);
      } else if (lastUploadCommitOutcome === "reconciled_only") {
        markSharedReportPulled(dayNum, slot, type, rep);
        results.push(`ℹ️ ${lbl}: đã cập nhật danh sách chung (không có số riêng của bạn)`);
      } else if (lastUploadCommitOutcome === "cancelled") {
        results.push(`⏭️ ${lbl}: đã hủy`);
      } else {
        markSharedReportPulled(dayNum, slot, type, rep);
        const why = msgs.filter(Boolean).join(" ").replace(/\s+/g, " ").trim();
        results.push(`ℹ️ ${lbl}: không có số nào của bạn${why ? " — " + why.slice(0, 160) : ""}`);
      }
    }
  } finally {
    setAlertSink(origSink);
    setSharedPullRunning(false);
    const ta = document.getElementById("reportPasteArea"); if (ta) ta.value = "";
  }
  stale.forEach(x => results.push(`⏱ ${SHARED_TYPE_LABEL[x.type]} (nạp lúc ${fmtSharedTime(x.rep.uploadedAt)}): quá 15 phút, không lấy — hãy nạp báo cáo mới`));
  emitSignal("render");
  if (autoMode) {
    // tự lấy khi vừa nhập mã -> chỉ hiện dòng báo nhỏ, không bắt bấm OK
    const okN = results.filter(r => r.startsWith("✅")).length;
    showQuickToast(okN ? `⬇ Đã tự lấy số của bạn từ ${okN} báo cáo chung (${sharedReportsSummaryText(list)})` : "ℹ️ Báo cáo chung chưa có số nào của bạn — hãy nạp file nếu cần");
    return;
  }
  uiAlert(`LẤY DỮ LIỆU CHỐT CỦA TÔI (Ngày ${dayNum}/${currentMonth}):\n\n` + results.join("\n"));
}

/** @param {number} dayNum @param {FileList | File[]} fileList @param {{ lockedDay?: boolean }} [opts] lockedDay: đối soát ngày đã khóa sổ (V28.2) */
export async function processSmartMultiFiles(dayNum, fileList, opts) {
  if (isStaffCloudAccount()) {
    const blk = getStaffEditBlockReason(dayNum);
    if (blk) {
      if (blk.code === "unverified") ensureStaffIdentityVerifiedOnView();
      else uiAlert(blk.msg);
      return;
    }
  }
  const files = Array.from(fileList || []).filter(Boolean);
  if (!files.length) return;
  flushActiveInputBeforeAction();
  const lockedMode = !!(opts && opts.lockedDay) && isDayLocked(dayNum);
  if (isDayLocked(dayNum) && !lockedMode) {
    uiAlert(`Ngày ${dayNum} đang khóa chỉnh sửa!`);
    return;
  }
  const typeLabel = { erp: "ERP (Bán máy)", card: "Thanh Toán Thẻ", bccs: "BCCS2 Bank", ck_dv: "CK DV (Ghi có)", erp_sum: "Tổng hợp bán hàng (SP)" };
  const results = [];
  const isBatch = files.length > 1 || lockedMode;
  if (smartMultiImportRunning) {
    showQuickToast("⏳ Đang nạp các file trước — vui lòng chờ xong rồi thả tiếp.");
    return;
  }
  if (lockedMode && !beginLockedReconcile(dayNum)) return;
  setSmartMultiImportRunning(true);
  const targetMk = getMonthKey();
  const origSink = getAlertSink();
  try {
    // Bước 1 — đọc & nhận diện tất cả file trước, rồi nạp theo thứ tự phụ thuộc
    // (ERP/BCCS/Thẻ/CK DV trước, "Tổng hợp bán hàng" theo SP sau cùng để đối chiếu với số vừa nạp).
    const jobs = [];
    for (const file of files) {
      if (getMonthKey() !== targetMk) break;
      const name = file.name || "file";
      if (name.toLowerCase().endsWith(".json")) {
        results.push({ name, type: "", status: "warn", text: "File JSON sao lưu (dùng mục Khôi phục dữ liệu)", msgs: [] });
        continue;
      }
      try {
        const text = await readReportFileToText(file);
        if (getMonthKey() !== targetMk) break;
        const lines = text.split(/\r\n?|\n/).filter(l => l.trim());
        const detectedType = autoDetectReportType(lines, name);
        if (!detectedType) {
          results.push({ name, type: "", status: "unknown", text: "Không tự nhận diện được loại báo cáo (hãy nạp qua từng nút riêng)", msgs: [] });
          if (!isBatch) {
            uiAlert(`❓ File «${name}» chưa tự nhận diện được thuộc mẫu báo cáo nào (ERP / BCCS2 / Thẻ / Sao kê CK DV).\n\nBạn có thể bấm nút Upload tương ứng (ERP, BCCS2, Thẻ, CK DV) trong ngày để chọn đúng loại báo cáo.`);
          }
          continue;
        }
        const isProdSum = detectedType === "erp" && !!parseErpProductSummary(lines);
        const prio = { erp: 1, bccs: 2, card: 3, ck_dv: 4 }[detectedType] || 5;
        jobs.push({ name, text, type: detectedType, label: isProdSum ? typeLabel.erp_sum : typeLabel[detectedType], prio: isProdSum ? 9 : prio });
      } catch (err) {
        const em = err && err.message ? err.message : String(err);
        results.push({ name, type: "", status: "err", text: em, msgs: [] });
        if (!isBatch) uiAlert(`✖ Lỗi đọc file «${name}»:\n${em}`);
      }
    }
    jobs.sort((a, b) => a.prio - b.prio);

    // Bước 2 — nạp lần lượt; khi nạp nhiều file thì gom thông báo của từng file vào 1 bảng tổng kết.
    for (const job of jobs) {
      if (getMonthKey() !== targetMk) break;
      /** @type {string[]} */
      const msgs = [];
      if (isBatch) setAlertSink((t) => {
        // Đang mở hộp chọn (NV mới / đối soát / CCQ) → cảnh báo nhập liệu phải hiện ngay cho người dùng sửa.
        if (pendingImportState || pendingManagerReconcileState || activeBccsCcqDay !== null) { const cur = getAlertSink(); setAlertSink(origSink); uiAlert(t); setAlertSink(cur); return; }
        const s = String(t == null ? "" : t).trim(); if (s) msgs.push(s);
      });
      try {
        setUploadContext({ day: dayNum, type: job.type, fileName: job.name, fromFile: true, targetMk });
        setLastUploadCommitOutcome("none");
        mustEl("reportPasteArea").value = job.text;
        await processUploadedReport();
        if (pendingImportState) await waitForExtraStaffModalResolution();
        if (pendingManagerReconcileState) await waitForManagerReconcileModalResolution();
        if (activeBccsCcqDay !== null) await waitForBccsCcqModalResolution();
        if (getMonthKey() !== targetMk) break;
        const oc = lastUploadCommitOutcome;
        const lockedNote = lockedMode ? takeLockedReconcileNote() : null;
        const hasErrMsg = msgs.some(x => /^\s*(✖|⛔|🚫|❌)/.test(x));
        if (lockedNote) results.push({ name: job.name, type: job.label, ...lockedNote });
        else if (oc === "committed") results.push({ name: job.name, type: job.label, status: hasErrMsg ? "warn" : "ok", text: "Đã nạp vào bảng", msgs });
        else if (oc === "reconciled_only") results.push({ name: job.name, type: job.label, status: "info", text: "Đã đối soát (giữ nguyên số NV)", msgs });
        else if (oc === "cancelled") results.push({ name: job.name, type: job.label, status: "skip", text: "Đã hủy nạp", msgs });
        else {
          results.push({ name: job.name, type: job.label, status: "warn", text: "Không có dòng mới nào được nạp", msgs });
          if (!isBatch) showQuickToast(`⚠️ ${job.name}: Không có dòng mới nào được nạp`);
        }
      } catch (err) {
        const em = err && err.message ? err.message : String(err);
        results.push({ name: job.name, type: job.label, status: "err", text: em, msgs });
        if (!isBatch) uiAlert(`✖ Lỗi nạp file «${job.name}»:\n${em}`);
      } finally {
        setAlertSink(origSink);
      }
    }
  } finally {
    setAlertSink(origSink);
    setSmartMultiImportRunning(false);
    if (lockedMode) finishLockedReconcile();
    const ta = document.getElementById("reportPasteArea"); if (ta) ta.value = "";
  }
  if (isBatch && getMonthKey() === targetMk) {
    showQuickToast(`⚡ Đã xử lý xong ${files.length} file báo cáo!`);
    showImportBatchSummary(dayNum, results, lockedMode ? "⚖️ Kết quả đối soát sau khóa sổ" : "");
  }
  return results;
}

/** @param {Event} e */
export async function handleSmartMultiFileInput(e) {
  const files = /** @type {HTMLInputElement} */ (e.target).files;
  if (!files || !files.length) return;
  const arr = Array.from(files);
  /** @type {HTMLInputElement} */ (e.target).value = "";
  // luôn nạp vào đúng ngày đang mở trên màn hình
  const tabDay = String(currentTab).startsWith("day-") ? (Number(String(currentTab).slice(4)) || 0) : 0;
  const day = tabDay || smartUploadTargetDay;
  await processSmartMultiFiles(day, arr, { lockedDay: isDayLocked(day) && !isStaffCloudAccount() });
}

/** @param {Event} e */
export async function handleReportFile(e) {
  const file = /** @type {HTMLInputElement} */ (e.target).files?.[0];
  /** @type {HTMLInputElement} */ (e.target).value = "";
  if (!file) return;
  await processReportFileObject(file, false);
}
