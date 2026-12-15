import { HD098_STYLES_XML } from "./01-upload-parse-files.js";
import { getMonthKey, saveDB } from "../core/01-core-dialogs-state.js";
import { ensureMonth } from "../core/02-month-day-calc.js";
import { blockIfStaffCloudAccount } from "../undo-auth-admin/07-act-as-staff.js";
import { isStaffCloudAccount } from "../undo-auth-admin/06-staff-code-unlock.js";
import { escXml, showQuickToast } from "../print-export-storage/03-export-excel-json.js";
import { getCloudNowMs } from "../cloud-sync/01-cloud-config-core.js";
import { isDayLocked } from "../data-mutations/04-data-mutations.js";
import { currentMonth, currentYear, db } from "../state/core.js";
import { fmt } from "../pure/format-vn.js";
import { hd098ModalDay, hd098State, setHd098ModalDay, setHd098State } from "../state/reports-import.js";
import { isBccsPipeHeaderStr, isReportSummaryRow, parseNumberVN, splitReportLine, stripAccentsVN } from "../pure/report-text.js";
import { managerPreviewStaffMode } from "../state/undo-auth-admin.js";
import { readReportFileToText } from "./03-smart-import.js";
import { sanitizeHd098Obj } from "../pure/data-sanitize.js";
import { renderApp } from "../render-views/02-render-views.js";
import { setHtml } from "../core/safe-html.js";

// ==================== LẬP HÓA ĐƠN 098 TỪ BÁO CÁO BCCS2 (XUẤT EXCEL .xlsx THEO MẪU) ====================
// Quy tắc (khớp file mẫu LẬP HĐ 098 của QL):
//  • Lấy mọi dòng mặt hàng (có Mã hàng) có Tiền có VAT ≠ 0 thuộc "CTV/ĐL làm dịch vụ" của TẤT CẢ nhân viên (bỏ BankPlus thu hộ).
//  • Các mục TRÙNG TÊN (cột "Mặt hàng") gộp thành 1 dòng: cộng Số lượng & Tiền có VAT.
//  • "Phí phục vụ" & "Nạp tiền": Số lượng luôn = 1.
//  • Thứ tự: theo nhóm hàng (Làm dịch vụ tại CHTT → Mặt hàng no-serial → Sim trắng...), trong nhóm xếp A→Z theo Mã hàng.
//  • Cột Excel: Tên SP | Cái | SL | =E/C | =H/1.1 | 10 | =E/10 | Tiền có VAT.
export const HD098_QTY1_NAMES = ["phi phuc vu", "nap tien"];

export const stripXmlControlChars = (s) => String(s ?? "")
  .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\uFFFE\uFFFF]|[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g, "");

export function buildHd098FromLines(lines) {
  const norm = s => stripAccentsVN(stripXmlControlChars(s)).replace(/\s+/g, " ").trim();
  const rowsArr = (lines || []).map(l => splitReportLine(l));
  let hIdx = -1, col = null;
  for (let i = 0; i < Math.min(rowsArr.length, 80); i++) {
    const n = rowsArr[i].map(norm);
    const iCode = n.indexOf("ma hang"), iName = n.indexOf("mat hang"), iAmt = n.indexOf("tien co vat");
    if (iCode >= 0 && iName >= 0 && iAmt >= 0) {
      hIdx = i;
      col = { code: iCode, name: iName, qty: n.indexOf("so luong"), price: n.indexOf("don gia"), amt: iAmt };
      break;
    }
  }
  if (hIdx < 0) throw new Error("Không thấy dòng tiêu đề (Mã hàng / Mặt hàng / Tiền có VAT). Hãy nạp đúng file BÁO CÁO DOANH THU THEO LOẠI HÀNG (BCCS2).");
  if (col.qty < 0) throw new Error("Không thấy cột \"Số lượng\" trong báo cáo.");

  let period = "";
  let fromD = "", toD = "";
  for (let i = 0; i < hIdx; i++) {
    const r = rowsArr[i];
    for (let c = 0; c < r.length; c++) {
      const t = norm(r[c]);
      const nextVal = () => { for (let k = c + 1; k < r.length; k++) if (stripXmlControlChars(r[k]).trim()) return stripXmlControlChars(r[k]).trim(); return ""; };
      if (t.startsWith("tu ngay")) fromD = nextVal();
      if (t.startsWith("den ngay")) toD = nextVal();
    }
  }
  if (fromD || toD) period = (fromD && toD && fromD !== toD) ? `${fromD} - ${toD}` : (toD || fromD);

  const cleanHdrNorm = s => norm(s).replace(/[:\-–—.,;\s]+$/g, "").trim();

  let hasDvParent = false;
  for (let i = hIdx + 1; i < rowsArr.length; i++) {
    const r = rowsArr[i];
    if (stripXmlControlChars(r[col.code]).trim()) continue;
    if (cleanHdrNorm(r[0]) === "ctv/dl lam dich vu") { hasDvParent = true; break; }
  }

  const isKnownSiblingLevel2 = (tClean) => {
    if (!tClean || tClean === "ctv/dl lam dich vu") return false;
    if (tClean.includes("bankplus")) return true;
    if (tClean.includes("ngoai 098")) return true;
    if (tClean.includes("chuyen chu quyen") && tClean.includes("khong cap sim")) return true;
    if (tClean.includes("thiet bi vien thong") || tClean.includes("thiet bi dau cuoi")) return true;
    const hasPfx = (p) => tClean === p || tClean.startsWith(p + " ") || tClean.startsWith(p + "(") || tClean.startsWith(p + "-") || tClean.startsWith(p + "/");
    if (tClean.startsWith("ban phu kien")) return true;
    const siblingServiceDomains = [
      "sme", "cntt", "cong nghe thong tin", "vas", "cloud", "giai phap", "doanh nghiep",
      "truyen hinh", "co dinh", "internet", "ftth", "camera",
      "tai chinh", "bao hiem", "gia tri gia tang", "chu ky so",
      "hoa don dien tu", "iot", "thu cuoc", "thu ho"
    ];
    for (const dom of siblingServiceDomains) {
      if (hasPfx(`dich vu ${dom}`) || hasPfx(`san pham dich vu ${dom}`)) return true;
    }
    const siblingStandaloneLabels = [
      "san pham sme", "san pham cntt", "giai phap cntt", "san pham vas",
      "san pham cloud", "cloud", "chu ky so", "hoa don dien tu",
      "thu cuoc", "giao dich thu cuoc", "ban hang tai chtt", "ban thiet bi",
      "thiet bi", "laptop", "may tinh bang", "ban hang", "kinh doanh thiet bi",
      "phu kien", "dien thoai", "may tinh", "nhom ngoai", "nhom khac",
      "xuat ban", "giao dich dai ly", "giai phap so", "san pham giai phap",
      "giai phap doanh nghiep", "truyen hinh so", "truyen hinh", "san pham truyen hinh",
      "san pham camera", "internet", "ftth", "camera", "bao hiem"
    ];
    for (const lbl of siblingStandaloneLabels) {
      if (hasPfx(lbl)) return true;
    }
    return false;
  };
  const isStaffBlockBoundaryRow = (r, first, tClean) => {
    if (!r) return true;
    if (first.includes("|") || isBccsPipeHeaderStr(first)) return true;
    if (tClean === "tong cong" || tClean === "grand total" || tClean === "total") return true;
    if (tClean === "ctv/dl lam dich vu") return true;
    if (isKnownSiblingLevel2(tClean)) return true;
    if (isReportSummaryRow(r, first)) return true;
    return false;
  };

  const groups = new Map();
  const catOrder = [];
  let curCat = "", parent = "";
  let totalReport = null, dvTotal = 0, dvHasSubtotal = false, dvAllHaveSubtotal = true;
  let staffTargetAmt = null;
  let dvTargetAmt = null, dvSeenAmt = 0, dvSeenItems = 0, dvSubcatHasNumAmt = null;
  const resetDvBlock = () => {
    parent = ""; curCat = "";
    dvTargetAmt = null; dvSeenAmt = 0; dvSeenItems = 0; dvSubcatHasNumAmt = null;
  };
  const evalTargetReturn = (hdrIdx, nextIsSubCat, targetAmt) => {
    // Tìm cuối block nhân viên hiện tại (gặp user khác / tổng cộng / nhóm L2 cùng cấp đã biết)
    let blockEnd = rowsArr.length;
    for (let k = hdrIdx + 1; k < rowsArr.length; k++) {
      const rk = rowsArr[k];
      const kCode = stripXmlControlChars(rk[col.code]).trim();
      if (kCode) continue;
      const kFirst = stripXmlControlChars(rk[0]).trim();
      const kNorm = cleanHdrNorm(kFirst);
      if (!kNorm) continue;
      if (isStaffBlockBoundaryRow(rk, kFirst, kNorm)) {
        blockEnd = k;
        break;
      }
    }
    // Thu thập các dòng hàng trực tiếp dưới R (cho tới nhóm !code tiếp theo hoặc blockEnd)
    const itemsUnderR = [];
    let itemsSumUnderR = 0;
    for (let k = hdrIdx + 1; k < blockEnd; k++) {
      const rk = rowsArr[k];
      const kCode = stripXmlControlChars(rk[col.code]).trim();
      if (!kCode) {
        if (stripXmlControlChars(rk[0]).trim()) break;
        continue;
      }
      const rawKAmt = parseNumberVN(rk[col.amt]);
      const kAmt = Number.isFinite(rawKAmt) ? rawKAmt : 0;
      itemsUnderR.push(kAmt);
      itemsSumUnderR += kAmt;
    }
    // Kiểm tra nếu đi tiếp đến hết nhóm hoặc các nhóm sau trong block có bù trừ về đúng targetAmt không
    let canReturnToTarget = false;
    let running = dvSeenAmt;
    let grpItems = 0;
    for (let k = hdrIdx + 1; k <= blockEnd; k++) {
      if (k === blockEnd) {
        if (grpItems > 0 && Math.round(running) === Math.round(targetAmt)) canReturnToTarget = true;
        break;
      }
      const rk = rowsArr[k];
      const kCode = stripXmlControlChars(rk[col.code]).trim();
      if (!kCode) {
        if (stripXmlControlChars(rk[0]).trim()) {
          if (grpItems > 0 && Math.round(running) === Math.round(targetAmt)) {
            canReturnToTarget = true;
            break;
          }
          grpItems = 0;
        }
        continue;
      }
      const rawKAmt = parseNumberVN(rk[col.amt]);
      running += Number.isFinite(rawKAmt) ? rawKAmt : 0;
      grpItems++;
    }
    return nextIsSubCat ? !canReturnToTarget : (itemsUnderR.length > 0 && Math.round(itemsSumUnderR) !== 0 && !canReturnToTarget);
  };
  // Trạng thái dò dòng mặt hàng: biến đếm/tổng ghi ngược về các biến bên trên (các hàm phụ phía trên cũng dùng chung).
  const hx = {
    catOrder, cleanHdrNorm, col, evalTargetReturn, groups, hIdx, hasDvParent, isKnownSiblingLevel2,
    isStaffBlockBoundaryRow, norm, resetDvBlock, rowsArr,
    get curCat() { return curCat; }, set curCat(v) { curCat = v; },
    get dvAllHaveSubtotal() { return dvAllHaveSubtotal; }, set dvAllHaveSubtotal(v) { dvAllHaveSubtotal = v; },
    get dvHasSubtotal() { return dvHasSubtotal; }, set dvHasSubtotal(v) { dvHasSubtotal = v; },
    get dvSeenAmt() { return dvSeenAmt; }, set dvSeenAmt(v) { dvSeenAmt = v; },
    get dvSeenItems() { return dvSeenItems; }, set dvSeenItems(v) { dvSeenItems = v; },
    get dvSubcatHasNumAmt() { return dvSubcatHasNumAmt; }, set dvSubcatHasNumAmt(v) { dvSubcatHasNumAmt = v; },
    get dvTargetAmt() { return dvTargetAmt; }, set dvTargetAmt(v) { dvTargetAmt = v; },
    get dvTotal() { return dvTotal; }, set dvTotal(v) { dvTotal = v; },
    get parent() { return parent; }, set parent(v) { parent = v; },
    get staffTargetAmt() { return staffTargetAmt; }, set staffTargetAmt(v) { staffTargetAmt = v; },
    get totalReport() { return totalReport; }, set totalReport(v) { totalReport = v; },
  };
  scanHd098ItemRows(hx);
  const rows = Array.from(groups.values()).filter(g => Number.isFinite(g.amt) && Math.round(g.amt) !== 0);
  rows.sort((a, b) => {
    const ca = catOrder.indexOf(a.cat), cb = catOrder.indexOf(b.cat);
    if (ca !== cb) return ca - cb;
    const xa = a.code.toUpperCase(), xb = b.code.toUpperCase();
    if (xa !== xb) return xa < xb ? -1 : 1;
    return 0;
  });
  // Quy tắc QL: "Phí phục vụ" & "Nạp tiền" luôn để Số lượng = 1 (BCCS ghi SL = số tiền, đơn giá 1đ)
  rows.forEach(g => {
    const safeQty = Number.isFinite(g.qty) ? g.qty : 0;
    const safeAmt = Number.isFinite(g.amt) ? g.amt : 0;
    g.qty = Math.round(safeQty * 100) / 100; g.amt = Math.round(safeAmt);
    if (HD098_QTY1_NAMES.includes(norm(g.name)) || g.price === 1) { g.qtyGoc = g.qty; g.qty = 1; }
  });
  if (hasDvParent) totalReport = (dvHasSubtotal && dvAllHaveSubtotal) ? Math.round(dvTotal) : null;
  return { rows, period, totalReport };
}

// Duyệt các dòng sau tiêu đề: nhận nhóm hàng / mặt hàng, cộng số lượng // @@DOC scanHd098ItemRows tiền theo nhóm, theo dõi khối dịch vụ và dòng tổng.
export function scanHd098ItemRows(hx) {
  for (let i = hx.hIdx + 1; i < hx.rowsArr.length; i++) {
    const r = hx.rowsArr[i];
    const code = stripXmlControlChars(r[hx.col.code]).trim();
    const first = stripXmlControlChars(r[0]).trim();
    if (!code) {
      const tClean = hx.cleanHdrNorm(first);
      if (!tClean) continue;
      if (tClean === "tong cong" || tClean === "grand total" || tClean === "total") {
        const totV = parseNumberVN(r[hx.col.amt]);
        if (Number.isFinite(totV)) hx.totalReport = totV;
        hx.staffTargetAmt = null;
        hx.resetDvBlock();
        continue;
      }
      if (first.includes("|") || isBccsPipeHeaderStr(first)) {
        const stV = parseNumberVN(stripXmlControlChars(r[hx.col.amt] || ""));
        hx.staffTargetAmt = Number.isFinite(stV) ? stV : null;
        hx.resetDvBlock();
        continue; // dòng nhân viên
      }
      if (tClean === "ctv/dl lam dich vu") {
        hx.parent = "dv"; hx.curCat = "";
        const dvAmt = parseNumberVN(r[hx.col.amt]);
        if (Number.isFinite(dvAmt)) { hx.dvTotal += dvAmt; hx.dvHasSubtotal = true; }
        else { hx.dvAllHaveSubtotal = false; }
        hx.dvTargetAmt = Number.isFinite(dvAmt) ? dvAmt : null;
        hx.dvSeenAmt = 0; hx.dvSeenItems = 0; hx.dvSubcatHasNumAmt = null;
        continue;
      }
      if (tClean.includes("bankplus")) {
        hx.resetDvBlock();
        hx.parent = "bank";
        continue; // tiền BankPlus thu hộ — không lập HĐ 098
      }
      if (hx.isKnownSiblingLevel2(tClean) || isReportSummaryRow(r, first)) {
        hx.resetDvBlock();
        continue;
      }
      if (hx.parent === "dv") {
        let nextR = null;
        for (let j = i + 1; j < hx.rowsArr.length; j++) {
          if (hx.rowsArr[j].some(x => stripXmlControlChars(x).trim())) { nextR = hx.rowsArr[j]; break; }
        }
        const nextCode = nextR ? stripXmlControlChars(nextR[hx.col.code]).trim() : "";
        const nextFirst = nextR ? stripXmlControlChars(nextR[0]).trim() : "";
        const nextNorm = nextR ? hx.cleanHdrNorm(nextFirst) : "";
        const nextIsSubCat = !!nextR && !nextCode && !hx.isStaffBlockBoundaryRow(nextR, nextFirst, nextNorm);

        const hdrRowAmt = parseNumberVN(stripXmlControlChars(r[hx.col.amt] || ""));
        const hdrHasNum = Number.isFinite(hdrRowAmt);
        if (hx.dvSeenItems === 0 && hx.dvSubcatHasNumAmt === null) {
          hx.dvSubcatHasNumAmt = hdrHasNum;
        }
        if (hx.dvTargetAmt === null) {
          if (hx.dvSeenItems > 0) {
            if (hx.staffTargetAmt !== null && Math.round(hx.dvSeenAmt) === Math.round(hx.staffTargetAmt)) {
              if (hx.evalTargetReturn(i, nextIsSubCat, hx.staffTargetAmt)) { hx.resetDvBlock(); continue; }
            } else if (hx.dvSubcatHasNumAmt !== true && hdrHasNum && Math.round(hdrRowAmt) !== 0) {
              hx.resetDvBlock();
              continue;
            }
          }
        } else if (Math.round(hx.dvSeenAmt) === Math.round(hx.dvTargetAmt)) {
          if (hx.evalTargetReturn(i, nextIsSubCat, hx.dvTargetAmt)) { hx.resetDvBlock(); continue; }
        }
      }
      if (hx.parent === "bank" || (hx.hasDvParent && hx.parent !== "dv")) continue;
      hx.curCat = first;
      if (!hx.catOrder.includes(hx.curCat)) hx.catOrder.push(hx.curCat);
      continue;
    }
    if (hx.parent === "bank" || (hx.hasDvParent && hx.parent !== "dv")) continue;
    const rawAmt = parseNumberVN(r[hx.col.amt]);
    const rawQty = parseNumberVN(r[hx.col.qty]);
    const rawPrice = hx.col.price >= 0 ? parseNumberVN(r[hx.col.price]) : 0;
    const amt = Number.isFinite(rawAmt) ? rawAmt : 0;
    const qty = Number.isFinite(rawQty) ? rawQty : 0;
    const price = Number.isFinite(rawPrice) ? rawPrice : 0;
    if (hx.parent === "dv") {
      hx.dvSeenAmt += amt;
      hx.dvSeenItems++;
    }
    if (amt === 0) continue;
    const name = stripXmlControlChars(r[hx.col.name]).trim() || code;
    const key = hx.norm(name); // các mục TRÙNG TÊN gộp thành 1 dòng
    if (!hx.groups.has(key)) hx.groups.set(key, { code, name, price, qty: 0, amt: 0, cat: hx.curCat });
    const g = hx.groups.get(key);
    if (!g.price && price) g.price = price;
    g.qty += qty;
    g.amt += amt;
  }
}

// ---------- Ghi file .xlsx thuần JS (ZIP không nén + CRC32), giữ nguyên định dạng của file mẫu ----------
export const HD098_CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = (c & 1) ? (0xEDB88320 ^ (c >>> 1)) : (c >>> 1); t[n] = c >>> 0; }
  return t;
})();
export function hd098Crc32(bytes) {
  let c = 0xFFFFFFFF;
  for (let i = 0; i < bytes.length; i++) c = HD098_CRC_TABLE[(c ^ bytes[i]) & 0xFF] ^ (c >>> 8);
  return (c ^ 0xFFFFFFFF) >>> 0;
}
export function hd098ZipStore(entries) {
  const enc = new TextEncoder();
  const chunks = [], central = [];
  let offset = 0;
  const now = new Date();
  const dosTime = ((now.getHours() << 11) | (now.getMinutes() << 5) | (Math.floor(now.getSeconds() / 2))) & 0xFFFF;
  const dosDate = (((now.getFullYear() - 1980) << 9) | ((now.getMonth() + 1) << 5) | now.getDate()) & 0xFFFF;
  for (const [name, text] of entries) {
    const nameB = enc.encode(name);
    const data = enc.encode(text);
    const crc = hd098Crc32(data);
    const lh = new DataView(new ArrayBuffer(30));
    lh.setUint32(0, 0x04034b50, true); lh.setUint16(4, 20, true); lh.setUint16(6, 0x0800, true); lh.setUint16(8, 0, true);
    lh.setUint16(10, dosTime, true); lh.setUint16(12, dosDate, true); lh.setUint32(14, crc, true);
    lh.setUint32(18, data.length, true); lh.setUint32(22, data.length, true); lh.setUint16(26, nameB.length, true); lh.setUint16(28, 0, true);
    chunks.push(new Uint8Array(lh.buffer), nameB, data);
    const ch = new DataView(new ArrayBuffer(46));
    ch.setUint32(0, 0x02014b50, true); ch.setUint16(4, 20, true); ch.setUint16(6, 20, true); ch.setUint16(8, 0x0800, true); ch.setUint16(10, 0, true);
    ch.setUint16(12, dosTime, true); ch.setUint16(14, dosDate, true); ch.setUint32(16, crc, true);
    ch.setUint32(20, data.length, true); ch.setUint32(24, data.length, true); ch.setUint16(28, nameB.length, true);
    ch.setUint32(42, offset, true);
    central.push(new Uint8Array(ch.buffer), nameB);
    offset += 30 + nameB.length + data.length;
  }
  const cdSize = central.reduce((s, b) => s + b.length, 0);
  const end = new DataView(new ArrayBuffer(22));
  end.setUint32(0, 0x06054b50, true); end.setUint16(8, entries.length, true); end.setUint16(10, entries.length, true);
  end.setUint32(12, cdSize, true); end.setUint32(16, offset, true);
  return new Blob([...chunks, ...central, new Uint8Array(end.buffer)], { type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" });
}

export function buildHd098XlsxBlob(rows) {
  const stripCtrl = stripXmlControlChars;
  const esc = s => stripCtrl(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
  const ss = [], ssIdx = new Map();
  const si = (s) => { s = stripCtrl(s); if (!ssIdx.has(s)) { ssIdx.set(s, ss.length); ss.push(s); } return ssIdx.get(s); };
  const headers = ["Tên Sản phẩm", "Đơn vị tính", "Số lượng", "Đơn giá chưa VAT", "Thành tiền chưa VAT", "Thuế suất", "Tiền thuế", "Thành tiền có VAT"];
  const hStyles = [8, 7, 8, 1, 1, 1, 1, 8];
  const L = "ABCDEFGH";
  let sheetRows = `<row r="1" spans="1:8" ht="72" customHeight="1">` + headers.map((h, i) => `<c r="${L[i]}1" s="${hStyles[i]}" t="s"><v>${si(h)}</v></c>`).join("") + `</row>`;
  rows.forEach((g, k) => {
    const r = k + 2;
    const qty = Number.isFinite(Number(g && g.qty)) ? Number(g.qty) : 0;
    const amt = Number.isFinite(Number(g && g.amt)) ? Number(g.amt) : 0;
    const e = amt / 1.1, d = qty ? e / qty : 0, t = e / 10;
    sheetRows += `<row r="${r}" spans="1:8">`
      + `<c r="A${r}" s="17" t="s"><v>${si(g && g.name ? g.name : "")}</v></c>`
      + `<c r="B${r}" s="2" t="s"><v>${si("Cái")}</v></c>`
      + `<c r="C${r}" s="16"><v>${qty}</v></c>`
      + `<c r="D${r}" s="9"><f>IF(C${r}=0,0,E${r}/C${r})</f><v>${d}</v></c>`
      + `<c r="E${r}" s="10"><f>H${r}/1.1</f><v>${e}</v></c>`
      + `<c r="F${r}" s="11"><v>10</v></c>`
      + `<c r="G${r}" s="10"><f>E${r}/10</f><v>${t}</v></c>`
      + `<c r="H${r}" s="16"><v>${amt}</v></c>`
      + `</row>`;
  });
  const lastRow = rows.length + 1;
  const NS = `xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"`;
  const sheetXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<worksheet ${NS}><dimension ref="A1:H${lastRow}"/><sheetViews><sheetView tabSelected="1" zoomScale="85" zoomScaleNormal="85" workbookViewId="0"/></sheetViews><sheetFormatPr defaultRowHeight="15"/>`
    + `<cols><col min="1" max="1" width="48.140625" customWidth="1"/><col min="2" max="2" width="9.7109375" style="2" customWidth="1"/><col min="3" max="3" width="9" customWidth="1"/><col min="4" max="4" width="12" customWidth="1"/><col min="5" max="5" width="11" customWidth="1"/><col min="6" max="6" width="14.7109375" customWidth="1"/><col min="7" max="7" width="10.85546875" customWidth="1"/><col min="8" max="8" width="21.7109375" customWidth="1"/></cols>`
    + `<sheetData>${sheetRows}</sheetData><pageMargins left="0.7" right="0.7" top="0.75" bottom="0.75" header="0.3" footer="0.3"/></worksheet>`;
  const ssXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<sst xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" count="${ss.length}" uniqueCount="${ss.length}">` + ss.map(s => `<si><t xml:space="preserve">${esc(s)}</t></si>`).join("") + `</sst>`;
  const files = [
    ["[Content_Types].xml", `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/><Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/><Override PartName="/xl/sharedStrings.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sharedStrings+xml"/></Types>`],
    ["_rels/.rels", `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>`],
    ["xl/workbook.xml", `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<workbook ${NS}><bookViews><workbookView xWindow="0" yWindow="0" windowWidth="20490" windowHeight="7650"/></bookViews><sheets><sheet name="Sheet1" sheetId="1" r:id="rId1"/></sheets><calcPr calcId="162913" fullCalcOnLoad="1"/></workbook>`],
    ["xl/_rels/workbook.xml.rels", `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/><Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/><Relationship Id="rId3" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/sharedStrings" Target="sharedStrings.xml"/></Relationships>`],
    ["xl/styles.xml", HD098_STYLES_XML],
    ["xl/sharedStrings.xml", ssXml],
    ["xl/worksheets/sheet1.xml", sheetXml]
  ];
  return hd098ZipStore(files);
}

export function getHd098Store(dayNum) {
  const m = db && db[getMonthKey()];
  const d = m && m.days && m.days[dayNum];
  return (d && d.hd098 && Array.isArray(d.hd098.rows) && d.hd098.rows.length) ? d.hd098 : null;
}

export function canStoreHd098() {
  return !isStaffCloudAccount() && !(typeof managerPreviewStaffMode !== "undefined" && managerPreviewStaffMode);
}

// Gọi khi QL nạp báo cáo BCCS2 cho ngày: tự lập sẵn dữ liệu Hóa đơn 098 & lưu kèm ngày đó
export function saveHd098ForDayFromLines(day, lines, fileName, opts) {
  try {
    if (!canStoreHd098()) return null;
    const res = buildHd098FromLines(lines);
    if (!res.rows.length) return null;
    const m = ensureMonth();
    const d = m.days[day];
    if (!d) return null;
    d.hd098 = sanitizeHd098Obj({ rows: res.rows, period: res.period, fileName, total: res.totalReport, uploadedAt: (typeof getCloudNowMs === "function" ? getCloudNowMs() : Date.now()) });
    if (!(opts && opts.skipSave)) saveDB(`${getMonthKey()}/day/${day}`);
    return d.hd098;
  } catch (err) {
    console.warn("HĐ 098:", err && err.message);
    return null;
  }
}

export function hd098DayTag(dayNum) {
  return `${String(dayNum).padStart(2, "0")}.${String(currentMonth).padStart(2, "0")}.${currentYear}`;
}

export function renderHd098Btn(dayNum) {
  const h = getHd098Store(dayNum);
  if (h) {
    const sum = h.rows.reduce((s, g) => s + (Number(g.amt) || 0), 0);
    const tip = `Tải file Excel Hóa đơn 098 ngày ${hd098DayTag(dayNum)} (${h.rows.length} dòng • ${fmt(sum)} đ) — lấy từ báo cáo BCCS2 đã nạp${h.fileName ? ": " + h.fileName : ""} • Phím tắt Alt + H`;
    return `<span class="hd098-btn-group admin-only-ui">`
      + `<button type="button" class="hd098-main hd098-blink" data-act-click="downloadHd098ForDay(${dayNum})" title="${escXml(tip)}"><span class="hd098-ico" aria-hidden="true">⬇</span> Tải HĐ 098</button>`
      + `<button type="button" class="hd098-eye" data-act-click="openHd098Modal(${dayNum})" title="Xem trước ${h.rows.length} dòng Hóa đơn 098 (${fmt(sum)} đ) / nạp file BCCS2 khác" aria-label="Xem trước Hóa đơn 098">👁</button>`
      + `</span>`;
  }
  return `<button type="button" class="hd098-empty admin-only-ui" data-act-click="openHd098Modal(${dayNum})" title="Chưa có dữ liệu Hóa đơn 098 — hãy nạp báo cáo BCCS2 của ngày này (hoặc bấm để chọn file BCCS2)">📄 HĐ 098 — chưa nạp</button>`;
}

export function downloadHd098Rows(rows, dayNum) {
  if (!rows || !rows.length) return;
  const blob = buildHd098XlsxBlob(rows);
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = `LAP_HD_098_${hd098DayTag(dayNum)}.xlsx`;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 5000);
  showQuickToast(`📄 Đã tải Hóa đơn 098 ngày ${hd098DayTag(dayNum)} — sẵn sàng up lên hệ thống!`);
}

export function downloadHd098ForDay(dayNum) {
  if (blockIfStaffCloudAccount("Tải Hóa đơn 098")) return;
  const h = getHd098Store(dayNum);
  if (!h) { openHd098Modal(dayNum); return; }
  downloadHd098Rows(h.rows, dayNum);
}

export function openHd098Modal(dayNum) {
  if (blockIfStaffCloudAccount("Xem / lập Hóa đơn 098")) return;
  setHd098ModalDay(Number(dayNum) || 1);
  const h = getHd098Store(hd098ModalDay);
  setHd098State(h ? { rows: h.rows, fileName: h.fileName, period: h.period, totalReport: h.total } : { rows: [], fileName: "", period: "", totalReport: null });
  const ttlH = document.getElementById("hd098ModalTitle");
  if (ttlH) ttlH.textContent = `📄 Hóa đơn 098 — ngày ${hd098DayTag(hd098ModalDay)}`;
  const log = document.getElementById("hd098Log");
  if (log) {
    log.style.color = h ? "#15803d" : "#b45309";
    log.textContent = h
      ? `✅ Đã lấy tự động từ báo cáo BCCS2 đã nạp${h.fileName ? " (" + h.fileName + ")" : ""}${h.uploadedAt ? " lúc " + new Date(h.uploadedAt).toLocaleString("vi-VN", { timeZone: "Asia/Ho_Chi_Minh" }) : ""}.`
      : "ℹ️ Ngày này chưa nạp báo cáo BCCS2. Kéo thả file BCCS2 vào khung trên để lập Hóa đơn 098.";
  }
  const dz = document.getElementById("hd098DropZone");
  if (dz) dz.classList.remove("is-dragover", "has-file");
  const ttl = document.getElementById("hd098DropTitle");
  if (ttl) ttl.textContent = h ? "Nạp file BCCS2 khác để lập lại (không bắt buộc)" : "Kéo thả file báo cáo BCCS2 (.xlsx) vào đây";
  renderHd098Preview();
  document.getElementById("hd098Modal").classList.add("open");
}
export function closeHd098Modal() { document.getElementById("hd098Modal").classList.remove("open"); }

export async function processHd098File(file) {
  if (!file) return;
  const log = document.getElementById("hd098Log");
  const dz = document.getElementById("hd098DropZone");
  const ttl = document.getElementById("hd098DropTitle");
  if (/\.json$/i.test(file.name || "")) {
    if (dz) dz.classList.remove("has-file");
    if (log) {
      log.style.color = "#b91c1c";
      log.textContent = "⚠️ Đây là file sao lưu (.json). Để khôi phục, hãy vào [🛠️ Tính năng → Khôi phục dữ liệu (.json)]!";
    }
    return;
  }
  try {
    if (log) { log.style.color = "#1d4ed8"; log.textContent = `⏳ Đang đọc file [${file.name}]...`; }
    const text = await readReportFileToText(file);
    const lines = text.split(/\r?\n/).filter(l => l.trim());
    const res = buildHd098FromLines(lines);
    setHd098State({ rows: res.rows, fileName: file.name, period: res.period, totalReport: res.totalReport });
    if (dz) dz.classList.add("has-file");
    if (ttl) ttl.textContent = `Đã nhận file: ${file.name}`;
    const sum = res.rows.reduce((s, g) => s + g.amt, 0);
    const locked = isDayLocked(hd098ModalDay);
    let saved = false;
    if (res.rows.length && canStoreHd098() && !locked) {
      saved = !!saveHd098ForDayFromLines(hd098ModalDay, lines, file.name);
      if (saved) renderApp();
    }
    const savedTxt = saved ? ` • đã lưu vào ngày ${hd098ModalDay}` : (res.rows.length && canStoreHd098() && locked ? ` • 🔒 ngày ${hd098ModalDay} đang khóa (chỉ xem trước, chưa lưu)` : "");
    if (!res.rows.length) {
      if (log) { log.style.color = "#b91c1c"; log.textContent = "⚠️ Báo cáo không có dòng nào có tiền (Tiền có VAT) để lập hóa đơn."; }
    } else if (res.totalReport != null && Math.round(res.totalReport) !== Math.round(sum)) {
      if (log) { log.style.color = "#b45309"; log.textContent = `⚠️ Tổng hóa đơn ${fmt(sum)} đ KHÁC tổng DV 098 (CTV/ĐL làm dịch vụ) của báo cáo ${fmt(res.totalReport)} đ — hãy kiểm tra lại trước khi up!${savedTxt}`; }
    } else if (log) {
      log.style.color = "#15803d";
      log.textContent = `✅ ${res.rows.length} dòng hóa đơn • Tổng ${fmt(sum)} đ` + (res.totalReport != null ? " — khớp tổng DV 098 của báo cáo ✓" : "") + savedTxt;
    }
  } catch (err) {
    hd098State.rows = [];
    if (dz) dz.classList.remove("has-file");
    if (log) { log.style.color = "#b91c1c"; log.textContent = "✖ " + (err && err.message ? err.message : err); }
  }
  renderHd098Preview();
}

export function renderHd098Preview() {
  const wrap = document.getElementById("hd098Preview");
  const btn = document.getElementById("btnHd098Download");
  const per = document.getElementById("hd098Period");
  const rows = hd098State.rows || [];
  if (btn) btn.disabled = !rows.length;
  if (per) per.textContent = hd098State.period ? `Kỳ báo cáo BCCS2: ${hd098State.period}` : "";
  if (!wrap) return;
  if (!rows.length) { setHtml(wrap, ""); wrap.style.display = "none"; return; }
  wrap.style.display = "block";
  const f0 = n => fmt(Math.round(n));
  let sumE = 0, sumG = 0, sumH = 0;
  const body = rows.map((g, i) => {
    const qty = Number.isFinite(Number(g && g.qty)) ? Number(g.qty) : 0;
    const amt = Number.isFinite(Number(g && g.amt)) ? Number(g.amt) : 0;
    const e = amt / 1.1, d = qty ? e / qty : 0, t = e / 10;
    sumE += e; sumG += t; sumH += amt;
    const hasGoc = g && g.qtyGoc != null && Number.isFinite(Number(g.qtyGoc));
    return `<tr><td>${i + 1}</td><td class="left">${escXml(g && g.name ? g.name : "")}</td><td>Cái</td><td>${fmt(qty)}${hasGoc ? `<br><small style="color:#b45309;" title="Số lượng gốc trong BCCS">(BCCS: ${fmt(Number(g.qtyGoc))})</small>` : ""}</td><td>${f0(d)}</td><td>${f0(e)}</td><td>10</td><td>${f0(t)}</td><td><strong>${fmt(amt)}</strong></td></tr>`;
  }).join("");
  setHtml(wrap, `<table><thead><tr><th>#</th><th class="left">Tên Sản phẩm</th><th>ĐVT</th><th>Số lượng</th><th>Đơn giá chưa VAT</th><th>Thành tiền chưa VAT</th><th>Thuế suất</th><th>Tiền thuế</th><th>Thành tiền có VAT</th></tr></thead><tbody>${body}</tbody>`
    + `<tfoot><tr style="background:#f1f5f9; font-weight:700;"><td></td><td class="left">TỔNG CỘNG</td><td></td><td></td><td></td><td>${f0(sumE)}</td><td></td><td>${f0(sumG)}</td><td>${fmt(sumH)}</td></tr></tfoot></table>`);
}

export function downloadHd098Excel() {
  if (!hd098State.rows || !hd098State.rows.length) {
    showQuickToast("⚠️ Chưa có dữ liệu Hóa đơn 098 để tải xuống!");
    return;
  }
  downloadHd098Rows(hd098State.rows, hd098ModalDay);
}

export function hd098DragOver(e) {
  if (!e.dataTransfer || !Array.from(e.dataTransfer.types || []).includes("Files")) return;
  e.preventDefault(); e.stopPropagation();
  e.dataTransfer.dropEffect = "copy";
  document.getElementById("hd098DropZone")?.classList.add("is-dragover");
}
export function hd098DragLeave(e) {
  const m = document.getElementById("hd098Modal");
  if (m && e.relatedTarget && m.contains(e.relatedTarget)) return;
  document.getElementById("hd098DropZone")?.classList.remove("is-dragover");
}
export function hd098Drop(e) {
  if (!e.dataTransfer || !Array.from(e.dataTransfer.types || []).includes("Files")) return;
  e.preventDefault(); e.stopPropagation();
  document.getElementById("hd098DropZone")?.classList.remove("is-dragover");
  const f = e.dataTransfer.files && e.dataTransfer.files[0];
  if (f) processHd098File(f);
}
