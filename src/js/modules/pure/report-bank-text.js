// V24.4: đọc báo cáo chuyển khoản ngân hàng và nhận ra bút toán nộp tiền mặt tại quầy / máy CRM (tách từ report-text.js).
// Module thuần: chỉ nhận chữ và trả kết quả.
import { cleanTextCap } from "./data-sanitize.js";
import { clampImportMoneyInt, parseNumberVN, splitReportLine, stripAccentsVN } from "./report-text.js";

/** @param {unknown[]} cols @param {number} ghiCoColIdx @returns {boolean} */
export function isCkDvTotalOrSummaryRow(cols, ghiCoColIdx) {
  const c0 = stripAccentsVN(cols[0] || "");
  if (/^(tong|tong cong|tong ghi co|tong phat sinh|cong phat sinh|cong|so du cuoi|so du dau)/.test(c0)) return true;
  const checkBefore = cols.slice(0, Math.max(1, ghiCoColIdx)).map(c => stripAccentsVN(c)).join(" ").trim();
  if (/(^|\s)(tong cong|tong ghi co|tong phat sinh|cong phat sinh|so du cuoi|so du dau)(?=\s|:|$)/.test(checkBefore)) return true;
  if (c0.startsWith("tong:") || c0 === "tong") return true;
  return false;
}

// Tự động nhận diện mã bút toán nộp tiền mặt tại quầy (TT...) để LOẠI TRỪ, KHÔNG lấy vào dữ liệu CK DV
// TK đối ứng dạng 815118…1557 (6 số đầu 815118, 4 số cuối 1557) = Nộp tiền qua máy CRM
/** @param {unknown} counterAcc @returns {boolean} */
export function isCrmDepositAcc(counterAcc) {
  const acc = String(counterAcc || "").replace(/[\s.\-]/g, "").toUpperCase();
  return /^815118[0-9X*]*1557$/.test(acc) && acc.length >= 11;
}

/** @param {unknown} ref @param {unknown} counterAcc @param {unknown} desc @param {unknown} cols @returns {{ excluded: boolean, crm?: boolean, reason: string }} */
export function detectCounterCashDeposit(ref, counterAcc, desc, cols) {
  const refClean = String(ref || "").trim().toUpperCase();
  if (isCrmDepositAcc(counterAcc)) {
    return { excluded: true, crm: true, reason: "Nộp tiền CRM" };
  }
  // 1. Mã bút toán giao dịch quầy chuẩn ngân hàng MB (T24 Teller Transaction): TT + dãy số/ký tự (VD: TT26331404359783)
  if (/^TT[0-9A-Z]{4,}$/.test(refClean)) {
    return { excluded: true, reason: `Mã bút toán ${refClean} (nộp tiền tại quầy)` };
  }
  // 2. Dự phòng trường hợp copy-paste lệch cột: quét toàn bộ các ô trên dòng xem có mã bút toán TT + >=6 chữ số không
  if (Array.isArray(cols)) {
    for (let i = 0; i < cols.length; i++) {
      const cellUp = String(cols[i] || "").trim().toUpperCase();
      if (/^TT\d{6,}[0-9A-Z]*$/.test(cellUp)) {
        return { excluded: true, reason: `Mã bút toán ${cellUp} (nộp tiền tại quầy)` };
      }
    }
  }
  // 3. Dự phòng bổ sung: không phải bút toán FT chuyển khoản, không có TK đối ứng, và mô tả ghi rõ nộp tiền mặt tại quầy
  const accClean = String(counterAcc || "").trim();
  if (!refClean.startsWith("FT") && !accClean) {
    const descNorm = stripAccentsVN(desc || "");
    if (/\b(nop tien mat|nop tm|tai quay|nop quy|teller)\b/.test(descNorm)) {
      return { excluded: true, reason: "Giao dịch nộp tiền mặt tại quầy (không có TK đối ứng)" };
    }
  }
  return { excluded: false, reason: "" };
}

/** @param {any} lines @returns {{ ok: boolean, error?: string, total?: number, count?: number, items?: HniBankTxn[], excludedItems?: HniBankTxn[], excludedTotal?: number }} */
export function parseCkDvBankReport(lines) {
  let headerLineIdx = -1;
  let ghiCoColIdx = -1;
  let dateColIdx = -1;
  let counterAccColIdx = -1;
  let refColIdx = -1;
  let descColIdx = -1;

  for (let i = 0; i < lines.length; i++) {
    const cols = splitReportLine(lines[i]);
    const nonEmpty = cols.filter(c => c.trim()).length;
    if (nonEmpty < 2) continue;
    const foundGhiCo = cols.findIndex(c => {
      const t = stripAccentsVN(c);
      return t === "ghi co" || (t.includes("ghi co") && !t.includes("tong"));
    });
    if (foundGhiCo >= 0) {
      headerLineIdx = i;
      ghiCoColIdx = foundGhiCo;
      cols.forEach((c, idx) => {
        const t = stripAccentsVN(c);
        if (dateColIdx < 0 && t.includes("ngay giao dich")) dateColIdx = idx;
        else if (counterAccColIdx < 0 && t.includes("tai khoan doi ung")) counterAccColIdx = idx;
        else if (refColIdx < 0 && t.includes("but toan")) refColIdx = idx;
        else if (descColIdx < 0 && (t === "mo ta" || t.includes("mo ta") || t.includes("noi dung"))) descColIdx = idx;
      });
      if (dateColIdx < 0) dateColIdx = 0;
      break;
    }
  }

  // Fallback nếu người dùng copy-paste các dòng giao dịch mà không copy dòng tiêu đề
  let startIdx = headerLineIdx + 1;
  if (ghiCoColIdx < 0) {
    const looksLikeBankTable = lines.some((/** @type {unknown} */ l) => {
      const cols = splitReportLine(l);
      return cols.length >= 6 && /^\d{1,2}\/\d{1,2}\/\d{4}/.test((cols[0] || "").trim());
    });
    if (looksLikeBankTable) {
      startIdx = 0;
      dateColIdx = 0;
      ghiCoColIdx = 4;
      counterAccColIdx = 6;
      refColIdx = 7;
      descColIdx = 8;
    } else {
      return { ok: false, error: "Không tìm thấy cột [Ghi có] trong file/dữ liệu nạp! Hãy chọn đúng file Báo cáo chi tiết số dư tài khoản ngân hàng." };
    }
  }

  let totalGhiCo = 0;
  let excludedTotal = 0;
  let scannedTxRows = 0;
  /** @type {HniBankTxn[]} */
  const items = [];
  /** @type {HniBankTxn[]} */
  const excludedItems = [];

  for (let i = startIdx; i < lines.length; i++) {
    const cols = splitReportLine(lines[i]);
    if (!cols.some(c => c.trim())) continue;
    if (isCkDvTotalOrSummaryRow(cols, ghiCoColIdx)) continue;

    const rawCell = cols[ghiCoColIdx];
    const amt = parseNumberVN(rawCell);
    if (isNaN(amt)) continue;
    scannedTxRows++;

    if (amt > 0) {
      const rounded = clampImportMoneyInt(amt);
      /** @type {HniBankTxn} */
      const txObj = {
        date: dateColIdx >= 0 ? cleanTextCap((cols[dateColIdx] || "").trim(), 40) : "",
        counterAcc: counterAccColIdx >= 0 ? cleanTextCap((cols[counterAccColIdx] || "").trim(), 60) : "",
        ref: refColIdx >= 0 ? cleanTextCap((cols[refColIdx] || "").trim(), 60) : "",
        desc: descColIdx >= 0 ? cleanTextCap((cols[descColIdx] || "").trim(), 260) : "",
        amount: rounded
      };
      const cashCheck = detectCounterCashDeposit(txObj.ref, txObj.counterAcc, txObj.desc, cols);
      if (cashCheck.excluded) {
        excludedTotal = clampImportMoneyInt(excludedTotal + rounded);
        excludedItems.push({ ...txObj, reason: cashCheck.reason, ...(cashCheck.crm ? { crm: true } : {}) });
        continue;
      }
      totalGhiCo = clampImportMoneyInt(totalGhiCo + rounded);
      items.push(txObj);
    }
  }

  if (scannedTxRows === 0) {
    return { ok: false, error: "Không tìm thấy dòng giao dịch nào trong cột [Ghi có] (đã bỏ qua dòng Tổng cộng ở cuối)." };
  }

  return { ok: true, total: totalGhiCo, count: items.length, items, excludedItems, excludedTotal };
}
