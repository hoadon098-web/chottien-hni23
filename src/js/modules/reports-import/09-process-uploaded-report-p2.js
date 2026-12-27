// @chunk reports
// Phần 2 của 09-process-uploaded-report.js (V22.0: tách để mỗi file dưới 450 dòng code). File này chỉ import từ file gốc, file gốc không import ngược lại.
import { moveApprovedCardsToHolder, takeApprovedUnknownCards } from "../pure/card-claims.js";
import { getMonthKey } from "../core/01-core-dialogs-state.js";
import { ensureMonth } from "../core/02-month-day-calc.js";
import { isStaffCloudAccount } from "../core/session-role.js";
import { getActiveStaffSelfEditIdx } from "../core/staff-self-edit.js";
import { uiAlert, uiConfirm } from "../core/ui-dialogs.js";
import { showQuickToast } from "../core/ui-toast.js";
import { CARD_RULES, SHARED_REPORT_TEXT_CAP, SHARED_REPORT_TYPES } from "../pure/app-constants.js";
import { getDayStaffName } from "../pure/day-staff.js";
import { fmt } from "../pure/format-vn.js";
import { detectReportDateFromText } from "../pure/report-date.js";
import { currentMonth, currentYear, uploadContext } from "../state/core.js";
import { reportAutoImportTimer, reportUploadRunning, setLastUploadCommitOutcome, setReportAutoImportTimer, setReportUploadRunning } from "../state/reports-import.js";
import { openStaffErpUnlockModal } from "../session/06-get-staff-edit-block-reason.js";
import { getStaffEditBlockReason } from "../core/edit-guards.js";
import { isImportLocked, isLockedReconcile, setLockedReconcileNote } from "./18-locked-day-reconcile.js";
import { closeUploadModal } from "./01-upload-parse-files.js";
import { readReportFileToText } from "./03-smart-import.js";
import { openExtraStaffModal, routeManagerImportOrReconcile } from "./06b-extra-staff-modal.js";
import { handleErpProductSummaryReport } from "./08-report-parsers.js";
import { commitCkDvBankReport, commitStaffUploadedReport } from "./09-process-uploaded-report.js";
import { parseCardReportLines, parseErpReportLines } from "./15-erp-card-parsers.js";
import { parseBccsReportLines } from "./16-bccs-parser.js";
import { saveUnmatchedCardPoolForManager } from "./17-import-commit-rows.js";
import { mustEl } from "../core/dom.js";

/**
 * V28.2: hộp đối soát ghi rõ đang so với file nào: file vừa tải (kèm giờ in trong file) hay báo cáo đã lưu từ trước.
 * @param {HniDay | undefined} d @param {string} type @param {string[]} lines
 */
function describeReportSource(d, type, lines) {
  const printed = lines.slice(0, 15).map(l => /(?:^|[\s;,])in:?\s*(\d{1,2}\/\d{1,2}\/\d{4}\s+\d{1,2}:\d{2})/i.exec(l)).find(Boolean);
  return {
    fileName: String(uploadContext.fileName || ""),
    printedAt: printed ? printed[1] : "",
    savedAt: uploadContext.fromShared ? (Number(d?.sharedReports?.[type]?.uploadedAt) || 0) : 0,
    fromShared: !!uploadContext.fromShared
  };
}

export async function processUploadedReportInner() {
  if (isStaffCloudAccount() && !uploadContext.fromFile) {
    uiAlert("🛡️ Chế độ Nhân viên quầy chỉ cho phép nạp báo cáo trực tiếp từ file Excel (.xlsx / .csv)!");
    return;
  }
  const raw = mustEl("reportPasteArea").value.trim();
  if (!raw) { uiAlert("Chưa có dữ liệu để nạp!"); return; }

  let m = ensureMonth();
  const targetMk = (uploadContext && uploadContext.targetMk) || getMonthKey();
  if (getMonthKey() !== targetMk) { setLastUploadCommitOutcome("cancelled"); return; }
  const { day, type } = uploadContext;
  const lines = raw.split(/\r\n?|\n/).filter((/** @type {string} */ l) => l.trim());

  // Cảnh báo nếu ngày phát hiện trong báo cáo KHÁC ngày đang mở trên bảng hoặc là báo cáo cộng dồn nhiều ngày
  /** @param {{ day: number; month: number; year: number }} dt */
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
        `• Khoảng ngày phát hiện từ ${detectedDt.source}: ${fmtD(detectedDt.fromDate || detectedDt)} → ${fmtD(detectedDt.toDate || detectedDt)}\n\n` +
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
  if (isImportLocked(day) || postBlk) {
    setLastUploadCommitOutcome("cancelled");
    if (isImportLocked(day)) uiAlert(`Ngày ${day} vừa bị khóa chỉnh sửa!`);
    else if (postBlk?.code === "unverified") openStaffErpUnlockModal(true);
    else if (postBlk) uiAlert(postBlk.msg);
    return;
  }

  if (type === "erp" && await handleErpProductSummaryReport(day, lines, uploadContext.fileName || "")) {
    return;
  }

  // Chuẩn bị bản nháp BÁO CÁO CHUNG — chỉ lưu khi dữ liệu được commit thật sự
  /** @type {HniSharedDraft | null} */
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
  /** @type {Record<string, any>} */
  const unknownMap = {};

  /** @param {Partial<HniUnknownStaff>} info */
  function getOrCreateUnknown(info) {
    const key = String(info.key);
    if (!unknownMap[key]) {
      const values = type === "erp" ? { erp: 0 }
        : type === "bccs" ? { dv098: 0, bank: 0 }
        : CARD_RULES.reduce((acc, r) => { acc[r.key] = 0; return acc; }, /** @type {Record<string, number>} */ ({}));
      unknownMap[key] = { ...info, values, total: 0, rowCount: 0, items: [] };
    }
    return unknownMap[key];
  }

  let knownSums = {};
  /** @type {HniCardItem[]} */ let knownCardItems = [];
  /** @type {HniCardPoolItem[]} */ let cardPoolItems = [];
  /** @type {HniCcqItem[]} */ let knownCcqItems = [];
  /** @type {HniReportCtx["bccsInfo"]} */
  const bccsInfo = { userHeaders: 0, fileTotal: 0, dv: 0, bank: 0, read: 0, outside: [] }; // nhận diện BCCS tổng cửa hàng (không chia theo NV)
  let fileReportedTotal = /** @type {number | null} */ (null);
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
    return;
  }

  if (sharedReportDraft && type !== "card") {
    // V25.0: file BCCS không có mục BankPlus thì không ghi tổng Bank (tránh so với số 0)
    const ks = /** @type {Record<string, number[]>} */ (knownSums);
    sharedReportDraft.sums = type === "erp" ? { erp: ks.erp } : { dv098: ks.dv098, ...(hasBankInFile ? { bank: ks.bank } : {}) };
  }
  // V28.3: khoản của thu ngân chưa có trong Nhân sự nhưng đã duyệt cho NV khác thì tính cho người nhận.
  const approvedUnknown = type === "card" ? takeApprovedUnknownCards(m.days[day]?.cardItems, cardPoolItems, unknownMap, knownCardItems, knownSums) : [];
  knownMatchedRows += approvedUnknown.length;
  const unknownList = Object.values(unknownMap).filter(u => u.total > 0);
  /** @type {HniImportPayload} */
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
    source: describeReportSource(m.days[day], type, lines),
    bccsCheck: type === "bccs" ? bccsInfo : null,
    hd098Lines: (type === "bccs" ? lines : null),
    hd098FileName: (type === "bccs" ? (uploadContext.fileName || "") : "")
  };

  // CHẾ ĐỘ USER NHÂN VIÊN: Chỉ lấy & nạp đúng dữ liệu gắn với nhân viên đang xác nhận ca — KHÔNG nạp sang nhân viên khác, KHÔNG hỏi gán NV1/NV2/NV3!
  if (isStaffCloudAccount()) {
    commitStaffUploadedReport(payload, m); return;
  }

  // V28.3: khoản lên hộ Quản lý đã duyệt thì tính cho người nhận trước khi so. Máy nhân viên tự xử lý lúc ghi (commitCardImportRows).
  if (type === "card") payload.approvedCards = [...approvedUnknown, ...moveApprovedCardsToHolder(m.days[day]?.cardItems, knownCardItems, knownSums)];

  // CHẾ ĐỘ QUẢN LÝ: Nếu có nhân viên mới -> hỏi gán NV1/NV2/NV3 trước, sau đó tự kiểm tra đối soát với số nhân viên đã nhập!
  if (unknownList.length > 0) {
    openExtraStaffModal(payload);
    return;
  }

  if (knownMatchedRows > 0 || (type === "bccs" && knownCcqItems.length > 0)) {
    routeManagerImportOrReconcile(payload, [], false, false);
  } else if (isLockedReconcile(day)) {
    setLastUploadCommitOutcome("reconciled_only");
    closeUploadModal();
    setLockedReconcileNote("warn", cardPoolItems.length ? `${cardPoolItems.length} khoản thẻ trong file không khớp nhân viên nào` : "File không có số của nhân viên nào trong bảng");
  } else if (type === "card" && Array.isArray(cardPoolItems) && cardPoolItems.length > 0 && m.days?.[day]) {
    saveUnmatchedCardPoolForManager(day, payload, m.days[day]);
    uiAlert(`Chưa khớp được nhân sự nào trong bảng NHÂN SỰ, nhưng đã lưu ${cardPoolItems.length} khoản thẻ từ file vào danh sách chờ gán (bấm «Nhận / Gán thẻ» hoặc mục Thẻ trên bảng ngày để gán trực tiếp cho nhân viên).`);
  } else {
    uiAlert("Không khớp được nhân sự nào trong bảng NHÂN SỰ và cũng không phát hiện nhân sự mới. Kiểm tra lại dữ liệu nạp.");
  }
}
/** @param {File} file @param {boolean} forceAutoImport */
export async function processReportFileObject(file, forceAutoImport) {
  if (!file) return false;
  const logEl = document.getElementById("modalLog");
  const dz = document.getElementById("reportDropZone");
  const ico = document.getElementById("reportDropIcon");
  const ttl = document.getElementById("reportDropTitle");
  const sub = document.getElementById("reportDropSub");
  const name = file.name || "file";
  const lowerName = name.toLowerCase();

  if (lowerName.endsWith(".json")) {
    if (logEl) {
      logEl.style.color = "#b91c1c";
      logEl.textContent = "⚠️ Đây là file sao lưu (.json). Để khôi phục, hãy vào [🛠️ Tính năng → Khôi phục dữ liệu (.json)]!";
    }
    return false;
  }

  const modalEl = document.getElementById("uploadModal");
  const wasOpen = !!(modalEl && modalEl.classList.contains("open"));
  const openSeq = (modalEl && modalEl.dataset.openSeq) || "";
  const targetMk = (uploadContext && uploadContext.targetMk) || (modalEl && modalEl.dataset.targetMk) || getMonthKey();
  const isStale = () => getMonthKey() !== targetMk
    || (wasOpen && (!modalEl || !modalEl.classList.contains("open") || modalEl.dataset.openSeq !== openSeq));
  if (isStale()) return false;

  uploadContext.fileName = name;
  if (logEl) {
    logEl.style.color = "#1d4ed8";
    logEl.textContent = `⏳ Đang đọc file [${name}]...`;
  }

  try {
    const text = await readReportFileToText(file);
    if (isStale()) return false;
    uploadContext.fromFile = true;
    mustEl("reportPasteArea").value = text;
    const lineCount = text.split(/\r\n?|\n/).filter(l => l.trim()).length;
    if (dz) dz.classList.add("has-file");
    if (ico) ico.textContent = "✅";
    if (ttl) ttl.textContent = `Đã nhận file: ${name}`;
    if (sub) sub.textContent = `${lineCount} dòng dữ liệu • Kéo thả file khác để thay thế`;
    if (logEl) {
      logEl.style.color = "#15803d";
      logEl.textContent = `✅ Đã đọc xong file: ${name} (${lineCount} dòng).`;
    }

    if (reportAutoImportTimer) { clearTimeout(reportAutoImportTimer); setReportAutoImportTimer(null); }
    const chkAuto = document.getElementById("chkAutoImportOnFile");
    const shouldAuto = (forceAutoImport === true) || !!(chkAuto && chkAuto.checked);
    if (shouldAuto && text.trim()) {
      setReportAutoImportTimer(setTimeout(() => {
        setReportAutoImportTimer(null);
        if (isStale()) return;
        processUploadedReport();
      }, 60));
    }
    return true;
  } catch (err) {
    if (isStale()) return false;
    if (dz) dz.classList.remove("has-file");
    if (ico) ico.textContent = "⚠️";
    if (ttl) ttl.textContent = `Không đọc được file: ${name}`;
    if (sub) sub.textContent = "Kiểm tra lại định dạng hoặc copy-paste trực tiếp từ Excel";
    if (logEl) {
      logEl.style.color = "#b91c1c";
      logEl.textContent = "✖ Lỗi đọc file: " + (err ? err.message : err);
    }
    return false;
  }
}

export async function processUploadedReport() {
  if (reportUploadRunning) {
    showQuickToast("⏳ Đang xử lý nạp báo cáo, vui lòng chờ...");
    return;
  }
  setReportUploadRunning(true);
  try {
    await processUploadedReportInner();
  } finally {
    setReportUploadRunning(false);
  }
}
