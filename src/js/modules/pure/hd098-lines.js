import { isBccsPipeHeaderStr, isReportSummaryRow, parseNumberVN, splitReportLine, stripAccentsVN } from "./report-text.js";
// V24.4: đọc báo cáo doanh thu theo loại hàng thành hóa đơn dịch vụ 098. Module thuần: chỉ nhận chữ và trả kết quả.

export const HD098_QTY1_NAMES = ["phi phuc vu", "nap tien"];

/** @param {string} [s] */
export const stripXmlControlChars = (s) => String(s ?? "")
  .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\uFFFE\uFFFF]|[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g, "");

/** @param {string[]} lines */
export function buildHd098FromLines(lines) {
  /** @param {string} [s] */
  const norm = s => stripAccentsVN(stripXmlControlChars(s)).replace(/\s+/g, " ").trim();
  const rowsArr = (lines || []).map(l => splitReportLine(l));
  let hIdx = -1;
  /** @type {HniHd098ScanCtx["col"] | null} */
  let col = null;
  for (let i = 0; i < Math.min(rowsArr.length, 80); i++) {
    const n = rowsArr[i].map(norm);
    const iCode = n.indexOf("ma hang"), iName = n.indexOf("mat hang"), iAmt = n.indexOf("tien co vat");
    if (iCode >= 0 && iName >= 0 && iAmt >= 0) {
      hIdx = i;
      col = { code: iCode, name: iName, qty: n.indexOf("so luong"), price: n.indexOf("don gia"), amt: iAmt };
      break;
    }
  }
  if (hIdx < 0 || !col) throw new Error("Không thấy dòng tiêu đề (Mã hàng / Mặt hàng / Tiền có VAT). Hãy nạp đúng file BÁO CÁO DOANH THU THEO LOẠI HÀNG (BCCS2).");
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

  /** @param {string} s */
  const cleanHdrNorm = s => norm(s).replace(/[:\-–—.,;\s]+$/g, "").trim();

  let hasDvParent = false;
  for (let i = hIdx + 1; i < rowsArr.length; i++) {
    const r = rowsArr[i];
    if (stripXmlControlChars(r[col.code]).trim()) continue;
    if (cleanHdrNorm(r[0]) === "ctv/dl lam dich vu") { hasDvParent = true; break; }
  }

  /** @param {string} tClean */
  const isKnownSiblingLevel2 = (tClean) => {
    if (!tClean || tClean === "ctv/dl lam dich vu") return false;
    if (tClean.includes("bankplus")) return true;
    if (tClean.includes("ngoai 098")) return true;
    if (tClean.includes("chuyen chu quyen") && tClean.includes("khong cap sim")) return true;
    if (tClean.includes("thiet bi vien thong") || tClean.includes("thiet bi dau cuoi")) return true;
    /** @param {string} p */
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
  /** @param {string[]} r @param {string} first @param {string} tClean */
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
  /** @type {string[]} */ const catOrder = [];
  let curCat = "", parent = "";
  let totalReport = /** @type {number | null} */ (null), dvTotal = 0, dvHasSubtotal = false, dvAllHaveSubtotal = true;
  /** @type {number | null} */ let staffTargetAmt = null;
  /** @type {number | null} */
  let dvTargetAmt = null;
  let dvSeenAmt = 0, dvSeenItems = 0;
  /** @type {boolean | null} */
  let dvSubcatHasNumAmt = null;
  const resetDvBlock = () => {
    parent = ""; curCat = "";
    dvTargetAmt = null; dvSeenAmt = 0; dvSeenItems = 0; dvSubcatHasNumAmt = null;
  };
  /** @param {number} hdrIdx @param {boolean} nextIsSubCat @param {number} targetAmt */
  const evalTargetReturn = (hdrIdx, nextIsSubCat, targetAmt) => {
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
  rows.forEach(g => {
    const safeQty = Number.isFinite(g.qty) ? g.qty : 0;
    const safeAmt = Number.isFinite(g.amt) ? g.amt : 0;
    g.qty = Math.round(safeQty * 100) / 100; g.amt = Math.round(safeAmt);
    if (HD098_QTY1_NAMES.includes(norm(g.name)) || g.price === 1) { g.qtyGoc = g.qty; g.qty = 1; }
  });
  if (hasDvParent) totalReport = (dvHasSubtotal && dvAllHaveSubtotal) ? Math.round(dvTotal) : null;
  return { rows, period, totalReport };
}

// Duyệt các dòng sau tiêu đề: nhận nhóm hàng / mặt hàng, cộng số lượng tiền theo nhóm, theo dõi khối dịch vụ và dòng tổng.
/** @param {HniHd098ScanCtx} hx */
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
        continue;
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
        continue;
      }
      if (hx.isKnownSiblingLevel2(tClean) || isReportSummaryRow(r, first)) {
        hx.resetDvBlock();
        continue;
      }
      if (hx.parent === "dv") {
        /** @type {string[] | null} */
        let nextR = null;
        for (let j = i + 1; j < hx.rowsArr.length; j++) {
          if (hx.rowsArr[j].some((x) => stripXmlControlChars(x).trim())) { nextR = hx.rowsArr[j]; break; }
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
    const key = hx.norm(name);
    let g = hx.groups.get(key);
    if (!g) hx.groups.set(key, g = { code, name, price, qty: 0, amt: 0, cat: hx.curCat });
    if (!g.price && price) g.price = price;
    g.qty += qty;
    g.amt += amt;
  }
}
