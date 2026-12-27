// @chunk reports
// V24.4: đọc báo cáo BCCS (tách từ 16-card-bccs-parsers.js).
import { sha256Hex } from "../pure/password-hash.js";
import { fmt } from "../pure/format-vn.js";
import { clampImportMoneyInt, extractBccsUserInfo, isBccsPipeHeaderStr, isReportSummaryRow, parseNumberVN, splitReportLine, stripAccentsVN } from "../pure/report-text.js";
import { extractBccsAmount, extractUnknownStaffInfo, matchStaffIndex } from "./05-staff-matching-p2.js";

/** Dòng nhóm tính vào DV 098 / Bank. So bỏ dấu vì file có thể lưu dấu tách rời. @param {string} c0 @returns {"dv" | "bank" | ""} */
function bccsGroupKind(c0) {
  const t = stripAccentsVN(c0).replace(/[:\-–—.,;\s]+$/, "");
  if (t === "ctv/dl lam dich vu") return "dv";
  return t.includes("bankplus thu tien kh tai quay") || t.includes("bankplus thu cac khoan phi cua kh") ? "bank" : "";
}

/** Dòng cuối của nhóm DV 098 bắt đầu ở `from`: chỗ tiền các dòng hàng cộng đủ số của nhóm. Không cộng đủ thì trả về -1.
 * @param {string[][]} rows @param {number} from @param {number} target @param {number} codeCol @param {number} vatCol */
function dvGroupEnd(rows, from, target, codeCol, vatCol) {
  let seen = 0;
  for (let k = from + 1; k < rows.length; k++) {
    const r = rows[k];
    if (!String(r[codeCol] || "").trim()) {
      if (isBccsPipeHeaderStr(r[0]) || bccsGroupKind(r[0] || "") || isReportSummaryRow(r, "")) return -1;
      continue;
    }
    seen += parseNumberVN(r[vatCol]) || 0;
    if (Math.round(seen) === target) return k;
  }
  return -1;
}

/** V28.5: tổng file có vào hết bảng không; tiền ngoài DV 098, Bank, chuyển chủ quyền thì ghi rõ của ai, nhóm nào.
 * @param {HniImportPayload} payload @param {number} [slot] chỉ lấy phần của một nhân viên @returns {{ ok: boolean, text: string } | null} */
export function bccsFileCheck(payload, slot = -1) {
  const chk = payload.bccsCheck;
  if (!chk) return null;
  const outs = slot >= 0 ? chk.outside.filter(o => o.slot === slot) : chk.outside;
  const total = slot >= 0 ? 0 : chk.fileTotal;
  if (!outs.length && (!total || total === chk.read)) return total ? { ok: true, text: `✓ Khớp dòng Tổng cộng của file (${fmt(total)} đ)` } : null;
  return {
    ok: false,
    text: "⚠️ " + (total ? `Tổng cộng của file ${fmt(total)} đ, app đọc được ${fmt(chk.read)} đ.` : "File có tiền chưa vào bảng.")
      + (outs.length ? "\nTiền ngoài DV 098, Bank và chuyển chủ quyền (chưa cộng cho ai):\n" + outs.map(o => `• ${o.name}: ${fmt(o.amt)} đ${o.groups ? ` (${o.groups})` : ""}`).join("\n") : "")
  };
}

// Đọc báo cáo BCCS theo NV: cộng DV 098 / BankPlus cho từng NV, lập danh sách khoản CCQ; nhận biết file BCCS tổng cửa hàng.
/** @param {HniReportCtx} rctx */
export function parseBccsReportLines(rctx) {
  rctx.knownSums = { dv098: Array(9).fill(0), bank: Array(9).fill(0) };
  let vatColIdx = -1, totalColIdx = -1, codeColIdx = -1;
  let curStaffIdx = -1;
  let curUnknownKey = null;
  rctx.hasBankInFile = false;
  const ccqIdSeen = new Map();
  const rows = rctx.lines.map(l => splitReportLine(l));
  let dvEnd = -1;
  /** @type {{ label: string, amt: number, hint: number }[]} */
  let ccqRaw = [];
  /** Dòng nhóm chuyển chủ quyền đang mở và vị trí các dòng chi tiết của nó. @type {{ at: number, sum: number } | null} */
  let ccqHead = null;
  /** Phần của nhân viên đang đọc: số trên dòng tên, số đã đọc, các nhóm cấp 1. @type {{ slot: number, name: string, amt: number, read: number, noName: boolean, groups: { name: string, amt: number, seen: number, used: boolean }[] } | null} */
  let block = null;
  // Nhóm có cả dòng nhóm lẫn dòng chi tiết cùng tên thì chỉ giữ một bên.
  const closeCcqHead = () => {
    if (ccqHead && ccqHead.sum) {
      const headAmt = ccqRaw[ccqHead.at].amt;
      if (ccqHead.sum === headAmt) ccqRaw.splice(ccqHead.at, 1);
      else if (Math.abs(ccqHead.sum) < Math.abs(headAmt)) ccqRaw.length = ccqHead.at + 1;
    }
    ccqHead = null;
  };
  const closeBlock = () => {
    closeCcqHead();
    if (block) {
      const ccqSum = ccqRaw.reduce((s, c) => s + c.amt, 0);
      rctx.bccsInfo.read += block.read + ccqSum;
      const left = Math.round(block.amt - block.read - ccqSum);
      if (left) {
        const outs = block.groups.filter(x => !x.used && x.amt);
        const named = outs.reduce((s, x) => s + x.amt, 0) === left;
        rctx.bccsInfo.outside.push({ slot: block.slot, name: block.name, amt: left, groups: named ? outs.map(x => x.name).join(", ") : "" });
      }
    }
    ccqRaw.forEach(c => {
      const ccqBase = "ccq_" + sha256Hex(`${c.amt}|${c.hint}|${stripAccentsVN(c.label).replace(/\s+/g, " ").trim()}`).slice(0, 14);
      const ccqOcc = (ccqIdSeen.get(ccqBase) || 0) + 1;
      ccqIdSeen.set(ccqBase, ccqOcc);
      rctx.knownCcqItems.push({
        id: ccqOcc > 1 ? `${ccqBase}_${ccqOcc}` : ccqBase, label: c.label, amount: c.amt, hintStaffIdx: c.hint,
        assignedStaffIdx: -1, status: "pending", applied: false
      });
    });
    ccqRaw = [];
    block = null;
    dvEnd = -1;
  };

  for (let i = 0; i < rows.length; i++) {
    const line = rctx.lines[i], cols = rows[i];
    const c0 = (cols[0] || "").trim();
    const lineNoAcc = stripAccentsVN(line);

    if (stripAccentsVN(c0) === "tt" || lineNoAcc.includes("tien co vat")) {
      cols.forEach((h, idx) => {
        const hl = stripAccentsVN(h);
        if (hl === "tien co vat") vatColIdx = idx;
        if (hl === "tong tien") totalColIdx = idx;
        if (hl === "ma hang") codeColIdx = idx;
      });
      continue;
    }

    if (isReportSummaryRow(cols, line)) {
      closeBlock();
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
      closeBlock();
      const hdrAmt = vatColIdx >= 0 ? parseNumberVN(cols[vatColIdx]) : NaN;
      if (!isNaN(hdrAmt)) block = { slot: -1, name: bccsUserObj?.fullName || bccsUserObj?.userShort || "Dòng không ghi tên nhân viên", amt: hdrAmt, read: 0, noName: !bccsUserObj, groups: [] };
      if (!bccsUserObj) {
        // Nhóm rỗng/placeholder kiểu "2200240005 | null - null": reset nhân sự hiện tại để không rò sang NV trước đó
        curStaffIdx = -1;
        curUnknownKey = null;
        continue;
      }
      rctx.bccsInfo.userHeaders++;
      curStaffIdx = matchStaffIndex(c0, rctx.m, rctx.day);
      if (block) block.slot = curStaffIdx;
      if (curStaffIdx >= 0) {
        curUnknownKey = null;
      } else {
        const unkInfo = extractUnknownStaffInfo(line, cols, -1, rctx.m, rctx.day);
        curUnknownKey = unkInfo ? rctx.getOrCreateUnknown(unkInfo).key : null;
      }
      continue;
    }

    const kind = bccsGroupKind(c0);
    const isItem = codeColIdx >= 0 && !!String(cols[codeColIdx] || "").trim();
    if (block && codeColIdx >= 0 && vatColIdx >= 0) {
      // Nhóm cấp 1 mới bắt đầu khi các dòng hàng đã cộng đủ số của nhóm trước.
      const rowAmt = parseNumberVN(cols[vatColIdx]) || 0, last = block.groups[block.groups.length - 1];
      if (isItem) { if (last) last.seen += rowAmt; }
      else if (kind || !last || Math.round(last.seen) === Math.round(last.amt)) block.groups.push({ name: c0, amt: rowAmt, seen: 0, used: !!kind && !block.noName });
    }
    if (kind) closeCcqHead();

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
      // Nằm trong nhóm DV 098 thì số DV 098 của nhân viên đã gồm khoản này.
      if (isItem && i <= dvEnd) continue;
      if (ccqAmt !== 0) {
        const matchedCol = cols.find(col => {
          const t = stripAccentsVN(col || "");
          return t.includes("chuyen chu quyen") && t.includes("khong cap sim");
        });
        const amt = clampImportMoneyInt(ccqAmt);
        if (!isItem) { closeCcqHead(); ccqHead = codeColIdx >= 0 ? { at: ccqRaw.length, sum: 0 } : null; }
        else if (ccqHead) ccqHead.sum += amt;
        const grp = block?.groups[block.groups.length - 1];
        if (grp && isItem) { grp.amt -= amt; grp.seen -= amt; } // phần còn lại của nhóm mới là tiền ngoài
        else if (grp && grp.name === c0) grp.used = true;
        ccqRaw.push({ label: (matchedCol || c0 || "Chuyển chủ quyền không cấp SIM").trim(), amt, hint: curStaffIdx >= 0 ? curStaffIdx : -1 });
      }
      continue;
    }

    const isDv = kind === "dv", isBank = kind === "bank";
    if (isBank) rctx.hasBankInFile = true;
    if (!isDv && !isBank) continue;

    const amt = clampImportMoneyInt(extractBccsAmount(cols, vatColIdx, totalColIdx));
    if (isDv) dvEnd = codeColIdx >= 0 && vatColIdx >= 0 ? dvGroupEnd(rows, i, amt, codeColIdx, vatColIdx) : -1;
    if (amt === 0) continue;
    if (block && !block.noName) block.read += amt;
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
  closeBlock();
}
