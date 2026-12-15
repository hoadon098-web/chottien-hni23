import { CARD_RULES, SHARED_REPORT_MAX_AGE_MS, SHARED_REPORT_TYPES } from "../pure/app-constants.js";
import { activeBccsCcqDay, lastUploadCommitOutcome, pendingImportState, pendingManagerReconcileState, setLastUploadCommitOutcome, setSharedPullRunning, setSmartMultiImportRunning, setSmartUploadTargetDay, sharedPullRunning, smartMultiImportRunning, smartUploadTargetDay } from "../state/reports-import.js";
import { containsWholeWord, normalizeStr, parseErpProductSummary, scanDelimitedQuotes, splitReportLine, stripAccentsVN } from "../pure/report-text.js";
import { currentMonth, currentTab, currentYear, setUploadContext } from "../state/core.js";
import { getMonthKey } from "../core/01-core-dialogs-state.js";
import { ensureMonth } from "../core/02-month-day-calc.js";
import { ensureStaffIdentityVerifiedOnView, getActiveStaffSelfEditIdx, getStaffEditBlockReason, isStaffCloudAccount } from "../undo-auth-admin/06-staff-code-unlock.js";
import { openV751Modal } from "../undo-auth-admin/04-late-submits-audit-backup.js";
import { escXml, showQuickToast } from "../print-export-storage/03-export-excel-json.js";
import { flushActiveInputBeforeAction } from "../print-export-storage/07-folder-sync-portable.js";
import { getCloudNowMs } from "../cloud-sync/01-cloud-config-core.js";
import { isDayLocked } from "../data-mutations/04-data-mutations.js";
import { parseSpreadsheetMLToTSV, parseXlsxToTSV, processReportFileObject } from "./01-upload-parse-files.js";
import { processUploadedReport } from "./08-report-parsers.js";
import { waitForBccsCcqModalResolution, waitForExtraStaffModalResolution, waitForManagerReconcileModalResolution } from "./06-import-commit.js";
import { renderApp } from "../render-views/02-render-views.js";
import { getAlertSink, setAlertSink, uiAlert } from "../core/ui-dialogs.js";

// ==================== NẠP TỰ ĐỘNG ĐA FILE 1 CHẠM (TỰ NHẬN DIỆN 4 LOẠI BÁO CÁO) ====================

export function triggerSmartMultiUpload(dayNum) {
  if (isStaffCloudAccount()) {
    const blk = getStaffEditBlockReason(dayNum);
    if (blk) {
      if (blk.code === "unverified") ensureStaffIdentityVerifiedOnView();
      else uiAlert(blk.msg);
      return;
    }
  }
  if (isDayLocked(dayNum)) {
    uiAlert(`Ngày ${dayNum} đang khóa chỉnh sửa. Hãy bấm [🔓 Mở khóa để sửa] trước khi nạp báo cáo!`);
    return;
  }
  setSmartUploadTargetDay(dayNum);
  const inp = document.getElementById("smartMultiFileInput");
  if (inp) {
    inp.value = "";
    inp.click();
  }
}

export function flattenQuotedCsvNewlines(str) {
  const s = String(str || "").replace(/\r\n?/g, "\n");
  if (!s.includes('"')) return s;
  const qCheck = scanDelimitedQuotes(s, ",", false, true);
  const useLeadingSpace = !qCheck.unclosed && !qCheck.badClose;
  let out = "", inQ = false, atFieldStart = true;
  for (let i = 0; i < s.length; i++) {
    const ch = s[i];
    if (inQ) {
      if (ch === '"') {
        if (s[i + 1] === '"') { out += '""'; i++; }
        else { inQ = false; atFieldStart = false; out += ch; }
      } else if (ch === "\\" && s[i + 1] === '"') {
        let j = i + 2;
        while (j < s.length && s[j] === " ") j++;
        const after = s[j];
        const isBoundary = after === undefined || after === "," || after === ";" || after === "\t" || after === "\n";
        if (!isBoundary) { out += '\\"'; i++; }
        else out += ch;
      } else if (ch === "\n") {
        out += " ";
      } else {
        out += ch;
      }
    } else {
      if (ch === '"') {
        if (atFieldStart) { inQ = true; atFieldStart = false; }
        out += ch;
      } else if (ch === "\n" || ch === "," || ch === ";" || ch === "\t") {
        atFieldStart = true;
        out += ch;
      } else if (useLeadingSpace && ch === " ") {
        out += ch;
      } else {
        atFieldStart = false;
        out += ch;
      }
    }
  }
  return out;
}

export async function readReportFileToText(file) {
  const name = file.name || "file";
  const lowerName = name.toLowerCase();
  const buf = await file.arrayBuffer();
  const headBytes = new Uint8Array(buf.slice(0, 4));
  const isZipMagic = (headBytes.length >= 2 && headBytes[0] === 0x50 && headBytes[1] === 0x4B);
  const isOle2Magic = (headBytes.length >= 4 && headBytes[0] === 0xD0 && headBytes[1] === 0xCF && headBytes[2] === 0x11 && headBytes[3] === 0xE0);

  if (isZipMagic || lowerName.endsWith(".xlsx")) {
    if (!isZipMagic && isOle2Magic) {
      throw new Error("Định dạng .xls nhị phân cũ (hãy lưu sang .xlsx)");
    }
    return await parseXlsxToTSV(buf);
  }
  if (isOle2Magic) {
    throw new Error("Định dạng .xls nhị phân cũ (hãy lưu sang .xlsx)");
  }
  let encoding = "utf-8";
  if (headBytes.length >= 2 && headBytes[0] === 0xFF && headBytes[1] === 0xFE) encoding = "utf-16le";
  else if (headBytes.length >= 2 && headBytes[0] === 0xFE && headBytes[1] === 0xFF) encoding = "utf-16be";
  let text = new TextDecoder(encoding).decode(buf).replace(/^\uFEFF/, "");
  if (/<(?:[a-z0-9_]+:)?Workbook[\s>]/i.test(text) && /<(?:[a-z0-9_]+:)?Row[\s>]/i.test(text)) {
    text = parseSpreadsheetMLToTSV(text);
  } else if (/<table[\s>]/i.test(text) || /<tr[\s>]/i.test(text)) {
    const doc = new DOMParser().parseFromString(text, "text/html");
    const rows = Array.from(doc.querySelectorAll("tr")).map(tr =>
      Array.from(tr.querySelectorAll("th,td")).map(td => td.textContent.trim().replace(/\s+/g, " ")).join("\t")
    );
    text = rows.join("\n");
  } else {
    const docCheck = text.includes('"') ? scanDelimitedQuotes(text, ",", false, true) : null;
    const docAllowLeadSp = !!(docCheck && !docCheck.unclosed && !docCheck.badClose);
    const topNonEmpty = text.split(/\r\n?|\n/).filter(l => l.trim()).slice(0, 25);
    let unquotedTabLines = 0, unquotedCommaLines = 0, unquotedSemiLines = 0;
    for (const l of topNonEmpty) {
      const ti = scanDelimitedQuotes(l, "\t", false, docAllowLeadSp);
      const ci = scanDelimitedQuotes(l, ",", false, docAllowLeadSp);
      const si = scanDelimitedQuotes(l, ";", false, docAllowLeadSp);
      if (ci.count > 0) unquotedCommaLines++;
      if (si.count > 0) unquotedSemiLines++;
      if (ti.count > 0 || (l.includes("\t") && ci.count === 0 && si.count === 0)) {
        unquotedTabLines++;
      }
    }
    let isTabDelimited = lowerName.endsWith(".tsv") || lowerName.endsWith(".tab");
    if (!isTabDelimited && unquotedTabLines >= 2) {
      const docTab = scanDelimitedQuotes(text, "\t", false, docAllowLeadSp);
      const docComma = scanDelimitedQuotes(text, ",", false, docAllowLeadSp);
      const docSemi = scanDelimitedQuotes(text, ";", false, docAllowLeadSp);
      const maxCsvDelims = Math.max(docComma.count, docSemi.count);
      const zeroUnquotedTabsCsv = docTab.count === 0 && maxCsvDelims > 0;
      const looksLikeMultilineCsv = !docTab.unclosed && !docTab.hasCrossLineBadClose && maxCsvDelims > docTab.count && (
        docTab.cleanQuotedNewlines > 0 || (docTab.quotedNewlines > 0 && !docTab.badClose)
      );
      isTabDelimited = !(zeroUnquotedTabsCsv || looksLikeMultilineCsv);
    }
    text = isTabDelimited ? text.replace(/\r\n?/g, "\n") : flattenQuotedCsvNewlines(text);
  }
  return text;
}

export function autoDetectReportType(lines, fileName) {
  const sample = (lines || []).slice(0, 60);
  let hasGhiCo = false, hasBankCols = false;
  let hasLoaiThe = false, hasThuChi = false;
  let hasBccsText = false, hasDsb = false;
  let hasErpStaffCol = false, hasDoanhSoCol = false;
  let hasProdTitle = false, hasMaSp = false, hasTenSp = false, hasDoanhThu = false;

  for (const l of sample) {
    const noAcc = stripAccentsVN(l);
    if (noAcc.includes("ctv/dl lam dich vu") || noAcc.includes("bankplus thu") || (noAcc.includes("chuyen chu quyen") && noAcc.includes("khong cap sim")) || noAcc.includes("tien co vat") || /^\d{6,}\s*\|/.test(l.trim())) {
      hasBccsText = true;
    }
    if (noAcc.includes("bao cao tong hop ban hang")) hasProdTitle = true;
    const cols = splitReportLine(l);
    for (const c of cols) {
      const t = stripAccentsVN(c);
      if (t === "ghi co" || (t.includes("ghi co") && !t.includes("tong"))) hasGhiCo = true;
      if (t.includes("but toan") || t.includes("tai khoan doi ung") || t === "ghi no") hasBankCols = true;
      if (t === "loai the") hasLoaiThe = true;
      if (t === "tien thu" || t === "tien chi") hasThuChi = true;
      if (t === "ma nhan vien" || t === "ma nv" || t === "manv" || t === "ho ten nhan vien" || t === "ten nhan vien" || t === "nhan vien") hasErpStaffCol = true;
      if (t === "doanh so") hasDoanhSoCol = true;
      if (t === "doanh so ban" || t === "doanh so ban hang" || (t.startsWith("doanh so ban") && !t.includes("tong hop"))) hasDsb = true;
      if (t === "ma san pham" || t === "ma sp" || t === "masp") hasMaSp = true;
      if (t === "ten san pham" || t === "ten sp" || t === "tensp") hasTenSp = true;
      if (t === "doanh thu" || t === "tong doanh thu") hasDoanhThu = true;
    }
  }
  if (hasDoanhSoCol && hasErpStaffCol) hasDsb = true;
  if (hasGhiCo && hasBankCols) return "ck_dv";
  if (hasLoaiThe || (hasThuChi && sample.some(l => CARD_RULES.some(r => r.keywords.some(kw => normalizeStr(l).includes(kw)))))) return "card";
  if (hasBccsText) return "bccs";
  if (hasDsb) return "erp";
  if (hasProdTitle || (hasMaSp && hasTenSp && hasDoanhThu)) return "erp";
  if (hasGhiCo) return "ck_dv";

  // Dự phòng theo tên file
  const fn = stripAccentsVN(fileName || "").replace(/[_-]+/g, " ").replace(/\s+/g, " ").trim();
  if (fn.includes("bccs") || fn.includes("bankplus") || fn.includes("098")) return "bccs";
  if (containsWholeWord(fn, "the") || fn.includes("card") || fn.includes("thanhtoan") || fn.includes("thanh toan") || containsWholeWord(fn, "pos")) return "card";
  if (containsWholeWord(fn, "ck") || fn.includes("sao ke") || fn.includes("so du") || containsWholeWord(fn, "mb")) return "ck_dv";
  if (fn.includes("erp") || fn.includes("doanh so") || fn.includes("ban may") || fn.includes("tong hop ban hang") || (fn.includes("tong hop") && fn.includes("ban hang"))) return "erp";
  return null;
}

// ===== LẤY DỮ LIỆU CHỐT CỦA TÔI từ báo cáo chung =====
export const SHARED_TYPE_LABEL = { erp: "ERP", bccs: "BCCS2", card: "Thẻ" };
export function sharedPullKey(day, slot) { return `hni23_shared_pull_${getMonthKey()}_${day}_${slot}`; }
export function readSharedPulled(day, slot) {
  try {
    const raw = localStorage.getItem(sharedPullKey(day, slot)) ?? localStorage.getItem(`hni_shared_pull_${getMonthKey()}_${day}_${slot}`);
    const o = JSON.parse(raw || "{}");
    return (o && typeof o === "object") ? o : {};
  } catch (e) { return {}; }
}
export function markSharedReportPulled(day, slot, type, rep) {
  try { const o = readSharedPulled(day, slot); o[type] = Number(rep && rep.uploadedAt) || 0; localStorage.setItem(sharedPullKey(day, slot), JSON.stringify(o)); } catch (e) {}
}
export function getSharedReportsForDay(day) {
  const m = ensureMonth();
  const d = m && m.days ? m.days[day] : null;
  const sr = d && d.sharedReports && typeof d.sharedReports === "object" ? d.sharedReports : {};
  return SHARED_REPORT_TYPES.filter(t => sr[t] && sr[t].text).map(t => ({ type: t, rep: sr[t] }));
}
export function isSharedReportFresh(rep) {
  const up = Number(rep && rep.uploadedAt) || 0;
  const nowMs = (typeof getCloudNowMs === "function") ? getCloudNowMs() : Date.now();
  return up > 0 && (nowMs - up) <= SHARED_REPORT_MAX_AGE_MS;
}
export function getUnpulledSharedReports(day, slot) {
  const got = readSharedPulled(day, slot);
  return getSharedReportsForDay(day).filter(x => isSharedReportFresh(x.rep) && (Number(got[x.type]) || 0) < (Number(x.rep.uploadedAt) || 0));
}
export function fmtSharedTime(ts) {
  const d = new Date(Number(ts) || 0);
  return `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
}
export function sharedReportsSummaryText(list) {
  return list.map(x => `${SHARED_TYPE_LABEL[x.type]} ${fmtSharedTime(x.rep.uploadedAt)}`).join(" • ");
}
export function renderSharedPullButton(dayNum, disAttr) {
  if (!isStaffCloudAccount()) return "";
  const slot = getActiveStaffSelfEditIdx(getMonthKey(), dayNum);
  if (slot < 0) return "";
  const any = getSharedReportsForDay(dayNum);
  if (!any.length) return "";
  const all = any.filter(x => isSharedReportFresh(x.rep));
  if (!all.length) {
    return `<span class="shared-pull-stale" title="Báo cáo chung đã quá 15 phút — hãy nạp file báo cáo mới">⏱ Báo cáo chung đã cũ (${escXml(sharedReportsSummaryText(any))}) — nạp báo cáo mới</span>`;
  }
  const fresh = getUnpulledSharedReports(dayNum, slot);
  const tip = all.map(x => `${SHARED_TYPE_LABEL[x.type]}: nạp lúc ${fmtSharedTime(x.rep.uploadedAt)} bởi ${x.rep.by || "?"}`).join("\n");
  return `<button type="button" class="shared-pull-btn${fresh.length ? " has-new" : ""}" ${disAttr} data-act-click="pullMySharedReports(${dayNum})" title="${escXml(tip)}">
      <span>⬇</span><span>Lấy dữ liệu chốt của tôi</span><small class="dz-sub">${escXml(sharedReportsSummaryText(all))}${fresh.length ? " • CÓ MỚI" : " • đã lấy"}</small>
    </button>`;
}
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
    renderApp();
    return;
  }
  setSharedPullRunning(true);
  const results = [];
  const origSink = getAlertSink();
  try {
    for (const { type, rep } of list) {
      const msgs = [];
      setAlertSink((t) => { msgs.push(String(t == null ? "" : t)); });
      try {
        setUploadContext({ day: dayNum, type, fileName: rep.fileName || "", fromFile: true, fromShared: true });
        setLastUploadCommitOutcome("none");
        document.getElementById("reportPasteArea").value = rep.text;
        await processUploadedReport();
        if (pendingImportState) await waitForExtraStaffModalResolution();
        if (pendingManagerReconcileState) await waitForManagerReconcileModalResolution();
        if (activeBccsCcqDay !== null) await waitForBccsCcqModalResolution();
      } finally {
        setAlertSink(origSink);
      }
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
  renderApp();
  if (autoMode) {
    // tự lấy khi vừa nhập mã -> chỉ hiện dòng báo nhỏ, không bắt bấm OK
    const okN = results.filter(r => r.startsWith("✅")).length;
    showQuickToast(okN ? `⬇ Đã tự lấy số của bạn từ ${okN} báo cáo chung (${sharedReportsSummaryText(list)})` : "ℹ️ Báo cáo chung chưa có số nào của bạn — hãy nạp file nếu cần");
    return;
  }
  uiAlert(`LẤY DỮ LIỆU CHỐT CỦA TÔI (Ngày ${dayNum}/${currentMonth}):\n\n` + results.join("\n"));
}

export async function processSmartMultiFiles(dayNum, fileList) {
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
  if (isDayLocked(dayNum)) {
    uiAlert(`Ngày ${dayNum} đang khóa chỉnh sửa!`);
    return;
  }
  const typeLabel = { erp: "ERP (Bán máy)", card: "Thanh Toán Thẻ", bccs: "BCCS2 Bank", ck_dv: "CK DV (Ghi có)", erp_sum: "Tổng hợp bán hàng (SP)" };
  const results = [];
  const isBatch = files.length > 1;
  if (smartMultiImportRunning) {
    showQuickToast("⏳ Đang nạp các file trước — vui lòng chờ xong rồi thả tiếp.");
    return;
  }
  setSmartMultiImportRunning(true);
  const origSink = getAlertSink();
  try {
    // Bước 1 — đọc & nhận diện tất cả file trước, rồi nạp theo thứ tự phụ thuộc
    // (ERP/BCCS/Thẻ/CK DV trước, "Tổng hợp bán hàng" theo SP sau cùng để đối chiếu với số vừa nạp).
    const jobs = [];
    for (const file of files) {
      const name = file.name || "file";
      if (name.toLowerCase().endsWith(".json")) {
        results.push({ name, type: "", status: "warn", text: "File JSON sao lưu (dùng mục Khôi phục dữ liệu)", msgs: [] });
        continue;
      }
      try {
        const text = await readReportFileToText(file);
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
      const msgs = [];
      if (isBatch) setAlertSink((t) => {
        // Đang mở hộp chọn (NV mới / đối soát / CCQ) → cảnh báo nhập liệu phải hiện ngay cho người dùng sửa.
        if (pendingImportState || pendingManagerReconcileState || activeBccsCcqDay !== null) { const cur = getAlertSink(); setAlertSink(origSink); uiAlert(t); setAlertSink(cur); return; }
        const s = String(t == null ? "" : t).trim(); if (s) msgs.push(s);
      });
      try {
        setUploadContext({ day: dayNum, type: job.type, fileName: job.name, fromFile: true });
        setLastUploadCommitOutcome("none");
        document.getElementById("reportPasteArea").value = job.text;
        await processUploadedReport();
        if (pendingImportState) await waitForExtraStaffModalResolution();
        if (pendingManagerReconcileState) await waitForManagerReconcileModalResolution();
        if (activeBccsCcqDay !== null) await waitForBccsCcqModalResolution();
        const oc = lastUploadCommitOutcome;
        const hasErrMsg = msgs.some(x => /^\s*(✖|⛔|🚫|❌)/.test(x));
        if (oc === "committed") results.push({ name: job.name, type: job.label, status: hasErrMsg ? "warn" : "ok", text: "Đã nạp vào bảng", msgs });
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
    const ta = document.getElementById("reportPasteArea"); if (ta) ta.value = "";
  }
  if (isBatch) {
    showQuickToast(`⚡ Đã xử lý xong ${files.length} file báo cáo!`);
    showImportBatchSummary(dayNum, results);
  }
  return results;
}

export const IMPORT_BATCH_STATUS = {
  ok: { ico: "✅", lbl: "Thành công", cls: "is-ok" },
  info: { ico: "⚖️", lbl: "Đối soát", cls: "is-info" },
  warn: { ico: "⚠️", lbl: "Cần xem", cls: "is-warn" },
  skip: { ico: "⏭️", lbl: "Đã hủy", cls: "is-skip" },
  unknown: { ico: "❓", lbl: "Chưa nhận diện", cls: "is-warn" },
  err: { ico: "✖", lbl: "Lỗi", cls: "is-err" }
};
export function buildImportBatchSummaryHtml(dayNum, results) {
  const list = Array.isArray(results) ? results : [];
  const cnt = {};
  list.forEach(r => { cnt[r.status] = (cnt[r.status] || 0) + 1; });
  const pills = Object.keys(IMPORT_BATCH_STATUS).filter(k => cnt[k]).map(k => {
    const st = IMPORT_BATCH_STATUS[k];
    return `<span class="ibs-pill ${st.cls}">${st.ico} ${st.lbl}: <b>${cnt[k]}</b></span>`;
  }).join("");
  const rows = list.map(r => {
    const st = IMPORT_BATCH_STATUS[r.status] || IMPORT_BATCH_STATUS.info;
    const detail = (r.msgs || []).join("\n\n").trim();
    const openAttr = (r.status !== "ok" && r.status !== "info") ? " open" : "";
    return `<div class="ibs-row ${st.cls}">
      <div class="ibs-head">
        <span class="ibs-ico" aria-hidden="true">${st.ico}</span>
        <div class="ibs-main">
          <div class="ibs-name" title="${escXml(r.name)}">${escXml(r.name)}</div>
          <div class="ibs-meta">${r.type ? `<span class="ibs-type">${escXml(r.type)}</span>` : ""}<span class="ibs-status">${escXml(r.text || st.lbl)}</span></div>
        </div>
      </div>
      ${detail ? `<details class="ibs-det"${openAttr}><summary>Chi tiết</summary><pre class="ibs-msg">${escXml(detail)}</pre></details>` : ""}
    </div>`;
  }).join("");
  return `<div class="ibs-wrap">
    <div class="ibs-sub">Ngày ${String(dayNum).padStart(2, "0")}/${String(currentMonth).padStart(2, "0")}/${currentYear} • ${list.length} file</div>
    <div class="ibs-pills">${pills}</div>
    <div class="ibs-list">${rows || '<div class="ibs-empty">Không có file nào được xử lý.</div>'}</div>
    <div class="ibs-foot"><button type="button" class="btn-blue" data-act-click="closeEl('importBatchSummaryModal')">Đã hiểu</button></div>
  </div>`;
}
export function showImportBatchSummary(dayNum, results) {
  try {
    openV751Modal("importBatchSummaryModal", `⚡ Kết quả nạp ${Array.isArray(results) ? results.length : 0} file báo cáo`, buildImportBatchSummaryHtml(dayNum, results), 680);
  } catch (e) {
    uiAlert(`KẾT QUẢ NẠP TỰ ĐỘNG (Ngày ${dayNum}/${currentMonth}):\n\n` + (results || []).map(r => `${(IMPORT_BATCH_STATUS[r.status] || {}).ico || "•"} ${r.name}${r.type ? " → " + r.type : ""}: ${r.text || ""}`).join("\n"));
  }
}

export async function handleSmartMultiFileInput(e) {
  const files = e.target.files;
  if (!files || !files.length) return;
  const arr = Array.from(files);
  e.target.value = "";
  // luôn nạp vào đúng ngày đang mở trên màn hình
  const tabDay = String(currentTab).startsWith("day-") ? (Number(String(currentTab).slice(4)) || 0) : 0;
  await processSmartMultiFiles(tabDay || smartUploadTargetDay, arr);
}

export async function handleReportFile(e) {
  const file = e.target.files && e.target.files[0];
  e.target.value = "";
  if (!file) return;
  await processReportFileObject(file, false);
}
