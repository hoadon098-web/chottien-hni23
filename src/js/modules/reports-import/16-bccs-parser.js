// @chunk reports
// V24.4: đọc báo cáo BCCS (tách từ 16-card-bccs-parsers.js).
import { sha256Hex } from "../pure/password-hash.js";
import { clampImportMoneyInt, extractBccsUserInfo, isBccsPipeHeaderStr, isReportSummaryRow, normalizeStr, parseNumberVN, splitReportLine, stripAccentsVN } from "../pure/report-text.js";
import { extractBccsAmount, extractUnknownStaffInfo, matchStaffIndex } from "./05-staff-matching-p2.js";

// Đọc báo cáo BCCS theo NV: cộng DV 098 / BankPlus cho từng NV, lập danh sách khoản CCQ; nhận biết file BCCS tổng cửa hàng.
/** @param {HniReportCtx} rctx */
export function parseBccsReportLines(rctx) {
  rctx.knownSums = { dv098: Array(9).fill(0), bank: Array(9).fill(0) };
  let vatColIdx = -1, totalColIdx = -1;
  let curStaffIdx = -1;
  let curUnknownKey = null;
  rctx.hasBankInFile = false;
  const ccqIdSeen = new Map();

  for (const line of rctx.lines) {
    const cols = splitReportLine(line);
    const c0 = (cols[0] || "").trim();
    const c0Low = normalizeStr(c0);
    const lineNoAcc = stripAccentsVN(line);

    if (c0Low === "tt" || lineNoAcc.includes("tien co vat")) {
      cols.forEach((h, idx) => {
        const hl = stripAccentsVN(h);
        if (hl === "tien co vat") vatColIdx = idx;
        if (hl === "tong tien") totalColIdx = idx;
      });
      continue;
    }

    if (isReportSummaryRow(cols, line)) {
      if (lineNoAcc.includes("tong cong")) {
        const tAmt = clampImportMoneyInt(extractBccsAmount(cols, vatColIdx, totalColIdx));
        if (tAmt) rctx.bccsInfo.fileTotal = tAmt;
      }
      curStaffIdx = -1;
      curUnknownKey = null;
      continue;
    }

    const bccsUserObj = extractBccsUserInfo(c0);
    if (bccsUserObj || isBccsPipeHeaderStr(c0)) {
      if (!bccsUserObj) {
        // Nhóm rỗng/placeholder kiểu "2200240005 | null - null": reset nhân sự hiện tại để không rò sang NV trước đó
        curStaffIdx = -1;
        curUnknownKey = null;
        continue;
      }
      rctx.bccsInfo.userHeaders++;
      curStaffIdx = matchStaffIndex(c0, rctx.m, rctx.day);
      if (curStaffIdx >= 0) {
        curUnknownKey = null;
      } else {
        const unkInfo = extractUnknownStaffInfo(line, cols, -1, rctx.m, rctx.day);
        curUnknownKey = unkInfo ? rctx.getOrCreateUnknown(unkInfo).key : null;
      }
      continue;
    }

    // Phát hiện riêng dòng "Chuyển chủ quyền không cấp SIM" (không tự cộng vào nhân viên -> hiện hộp kiểm bên DV 098 để hỏi & chọn NV!)
    const isCcqNoSim = (lineNoAcc.includes("chuyen chu quyen") && lineNoAcc.includes("khong cap sim"));
    if (isCcqNoSim) {
      let ccqAmt = extractBccsAmount(cols, vatColIdx, totalColIdx);
      if (!ccqAmt) {
        const mInline = line.match(/sim[^0-9\-]*(-?\d[\d.,]*)/i);
        if (mInline) {
          const vIn = parseNumberVN(mInline[1]);
          if (!isNaN(vIn) && Math.abs(vIn) >= 1000) ccqAmt = vIn;
        }
      }
      if (ccqAmt !== 0) {
        const matchedCol = cols.find(col => {
          const t = stripAccentsVN(col || "");
          return t.includes("chuyen chu quyen") && t.includes("khong cap sim");
        });
        const ccqLabel = (matchedCol || c0 || "Chuyển chủ quyền không cấp SIM").trim();
        const ccqAmtInt = clampImportMoneyInt(ccqAmt);
        const ccqBase = "ccq_" + sha256Hex(`${ccqAmtInt}|${curStaffIdx}|${stripAccentsVN(ccqLabel).replace(/\s+/g, " ").trim()}`).slice(0, 14);
        const ccqOcc = (ccqIdSeen.get(ccqBase) || 0) + 1;
        ccqIdSeen.set(ccqBase, ccqOcc);
        const ccqId = ccqOcc > 1 ? `${ccqBase}_${ccqOcc}` : ccqBase;
        rctx.knownCcqItems.push({
          id: ccqId,
          label: ccqLabel,
          amount: ccqAmtInt,
          hintStaffIdx: curStaffIdx >= 0 ? curStaffIdx : -1,
          assignedStaffIdx: -1,
          status: "pending",
          applied: false
        });
      }
      continue;
    }

    const isDv = (c0Low === "ctv/đl làm dịch vụ");
    const isBank = (
      c0Low.includes("bankplus thu tiền kh tại quầy") ||
      c0Low.includes("bankplus thu các khoản phí của kh")
    );
    if (isBank) rctx.hasBankInFile = true;
    if (!isDv && !isBank) continue;

    const amt = clampImportMoneyInt(extractBccsAmount(cols, vatColIdx, totalColIdx));
    if (amt === 0) continue;
    if (isDv) rctx.bccsInfo.dv = clampImportMoneyInt(rctx.bccsInfo.dv + amt); else rctx.bccsInfo.bank = clampImportMoneyInt(rctx.bccsInfo.bank + amt);

    if (curStaffIdx >= 0) {
      if (isDv) rctx.knownSums.dv098[curStaffIdx] = clampImportMoneyInt(rctx.knownSums.dv098[curStaffIdx] + amt);
      if (isBank) rctx.knownSums.bank[curStaffIdx] = clampImportMoneyInt(rctx.knownSums.bank[curStaffIdx] + amt);
      rctx.knownMatchedRows++;
    } else if (curUnknownKey && rctx.unknownMap[curUnknownKey]) {
      const u = rctx.unknownMap[curUnknownKey];
      if (isDv) u.values.dv098 = clampImportMoneyInt(u.values.dv098 + amt);
      if (isBank) u.values.bank = clampImportMoneyInt(u.values.bank + amt);
      u.total = clampImportMoneyInt(u.total + Math.abs(amt));
      u.rowCount++;
    }
  }
}
