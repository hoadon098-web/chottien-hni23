// V26.0: các trang chi tiết của báo cáo Excel cuối ngày: từng khoản chuyển khoản dịch vụ của mỗi NV, từng khoản thẻ, tổng hợp doanh thu và thẻ.
// V26.1: trang CK dịch vụ, Thanh toán thẻ, Hóa đơn 098 trình bày như cửa sổ cùng tên trong app.
// Mỗi trang có dòng đối chiếu tổng các khoản với số trong bảng chốt, vì số có thể được nhập tay mà không kèm khoản nào.
// Phần của Cloudflare Worker Gateway (worker/src/index.js là điểm vào). wrangler deploy thẳng từ worker/src/index.js; build.py gom bản worker/hni23-gateway.js (không commit) cho unit test.
import { CARD_RULES } from "../../src/js/modules/pure/app-constants.js";
import { getCardPickItems, getPendingCardClaimState } from "../../src/js/modules/pure/card-claims.js";
import { buildCkItemIdMap } from "../../src/js/modules/pure/ckdv-merge.js";
import { vnClockOf } from "../../src/js/modules/pure/format-vn.js";
import { group, head, info as infoRow, mid, num, section, strong, sumMid, sumNum, sumText, text, titleRows, total } from "./17a-xlsx-style.js";

/** @typedef {import("./17a-xlsx-style.js").XlsxSheet} XlsxSheet */
/** @typedef {{ slot: number, name: string }} SlotName */
/** @typedef {{ slot: number, who: string, amount: number }} OwnedItem */

const CARD_LABEL = new Map(CARD_RULES.map(r => [r.key, r.label]));
const NOBODY = "Chưa có người nhận";
/** @param {number} v */
const fmtDot = v => String(Math.round(v)).replace(/\B(?=(\d{3})+(?!\d))/g, ".");
/** @param {number} v */
const fmtDiff = v => `${v > 0 ? "+" : ""}${fmtDot(v)} đ`;
/** @param {string} dateStr @param {string} rest */
const subOf = (dateStr, rest) => `Ngày ${dateStr}${rest ? `. ${rest}` : ""}`;
/** @param {unknown} v */
const amt = v => Math.round(Number(v) || 0);
/** @param {HniDay} d @param {string} key @param {number} slot */
const valOf = (d, key, slot) => amt(d.vals && Array.isArray(d.vals[key]) ? d.vals[key][slot] : 0);
/** @param {OwnedItem[]} list @param {number} slot */
const sumOf = (list, slot) => total(list.filter(x => x.slot === slot).map(x => x.amount));

/** Bảng từng khoản chuyển khoản, trình bày như cửa sổ "Chi tiết Báo cáo CK DV" của app, kèm tổng theo từng NV. @param {HniDay} d @param {SlotName[]} names @param {string} dateStr @returns {XlsxSheet | null} */
export function ckDvSheet(d, names, dateStr) {
  const rep = d.ckDvReport && typeof d.ckDvReport === "object" ? d.ckDvReport : null;
  const items = rep && Array.isArray(rep.items) ? rep.items.filter(Boolean) : [];
  const excluded = rep && Array.isArray(rep.excludedItems) ? rep.excludedItems.filter(Boolean) : [];
  const ids = buildCkItemIdMap(items);
  /** @param {number} s */
  const claimsOf = s => (Array.isArray(d.ckClaims) && Array.isArray(d.ckClaims[s]) ? d.ckClaims[s] : []);
  const list = items.map(it => {
    const owners = names.filter(n => claimsOf(n.slot).includes(ids.get(it) || ""));
    return { it, owners: owners.map(n => n.slot), who: owners.map(n => n.name).join(", ") || NOBODY, amount: amt(it.amount) };
  });
  const used = names.filter(n => valOf(d, "ck_dv", n.slot) || list.some(x => x.owners.includes(n.slot)));
  if (!items.length && !excluded.length && !used.length) return null;

  const at = rep ? Number(rep.uploadedAt) || 0 : 0;
  const info = rep && (rep.fileName || at) ? `File nguồn: ${rep.fileName || "Báo cáo CK DV"}${at ? `, nạp lúc ${vnClockOf(at).hhmm}` : ""}` : "";
  const sumAll = total(list.map(x => x.amount)), typed = total(names.map(n => valOf(d, "ck_dv", n.slot)));
  /** @param {HniBankTxn} it */
  const bankCells = it => [mid(it.date || ""), mid(it.counterAcc || ""), mid(it.ref || ""), text(it.desc || ""), strong(amt(it.amount))];
  const heads = ["STT", "Ngày GD", "TK đối ứng", "Bút toán", "Mô tả giao dịch", "Ghi có (VNĐ)"];
  /** @type {XlsxSheet["rows"]} */
  const rows = [
    ...titleRows("CHUYỂN KHOẢN DỊCH VỤ", subOf(dateStr, info)),
    head([...heads, "NV nhận"]),
    ...list.map((x, k) => [mid(k + 1), ...bankCells(x.it), x.owners.length === 1 ? text(x.who) : { v: x.who + (x.owners.length > 1 ? " (trùng)" : ""), s: "badText" }])
  ];
  if (!list.length) rows.push(infoRow("Ngày này chưa nạp báo cáo chuyển khoản dịch vụ nên không có chi tiết từng khoản."));
  else rows.push([sumMid(`Tổng Ghi có (${list.length} GD)`, 5), sumNum(sumAll), sumText("")]);
  rows.push([sumMid("Tổng NV nhập trong bảng chốt", 5), sumNum(typed), { v: typed === sumAll ? "Khớp" : `Lệch ${fmtDiff(typed - sumAll)}`, s: typed === sumAll ? "sumText" : "sumBadText" }]);

  if (excluded.length) {
    rows.push([], section(`Đã loại trừ ${excluded.length} khoản, tổng ${fmtDot(total(excluded.map(it => amt(it.amount))))} đ (không tính vào Tổng CK DV)`), head([...heads, "Lý do"]));
    excluded.forEach((it, k) => rows.push([mid(k + 1), ...bankCells(it), text(it.reason || "")]));
  }

  rows.push([], section("Tổng theo nhân viên"), head(["STT", "Nhân viên", "Số khoản", "Tổng các khoản", "So với bảng chốt"]));
  used.forEach((n, k) => {
    const mine = list.filter(x => x.owners.includes(n.slot));
    const sum = total(mine.map(x => x.amount)), inTable = valOf(d, "ck_dv", n.slot);
    rows.push([mid(k + 1), text(n.name), mid(mine.length), strong(sum),
      inTable === sum ? { v: "Khớp", s: "text" } : { v: `Bảng chốt ghi ${fmtDot(inTable)} đ, lệch ${fmtDiff(inTable - sum)}`, s: "badText" }]);
  });
  const free = list.filter(x => !x.owners.length);
  if (free.length) rows.push([mid(""), { v: NOBODY, s: "badText" }, mid(free.length), strong(total(free.map(x => x.amount))), text("")]);
  return { name: "CK dịch vụ", widths: [6, 22, 20, 22, 70, 17, 24], freezeRow: 3, rows };
}

/** Hóa đơn 098, trình bày và tính thuế như cửa sổ "Hóa đơn 098" của app (02-hd098-invoice.js): thuế 10%, tiền trong báo cáo đã gồm VAT. @param {HniHd098} hd @param {string} dateStr @returns {XlsxSheet | null} */
export function hd098Sheet(hd, dateStr) {
  const list = hd.rows.filter(r => r && typeof r === "object").map(r => {
    const qty = Number(r.qty) || 0, amount = Number(r.amt) || 0, net = amount / 1.1;
    return { name: String(r.name || ""), qty, amount, net, price: qty ? net / qty : 0, tax: net / 10 };
  });
  if (!list.length) return null;
  const file = hd.fileName ? `Lấy từ báo cáo BCCS2: ${hd.fileName}` : "";
  /** @type {XlsxSheet["rows"]} */
  const rows = [
    ...titleRows("HÓA ĐƠN 098", subOf(dateStr, file)),
    head(["STT", "Tên sản phẩm", "ĐVT", "Số lượng", "Đơn giá chưa VAT", "Thành tiền chưa VAT", "Thuế suất", "Tiền thuế", "Thành tiền có VAT"]),
    ...list.map((r, k) => [mid(k + 1), text(r.name), mid("Cái"), num(r.qty), num(r.price), num(r.net), mid(10), num(r.tax), strong(r.amount)]),
    [sumMid("TỔNG CỘNG", 5), sumNum(total(list.map(r => r.net))), sumText(""), sumNum(total(list.map(r => r.tax))), sumNum(total(list.map(r => r.amount)))]
  ];
  return { name: "Hóa đơn 098", widths: [6, 52, 8, 11, 14, 16, 10, 14, 18], freezeRow: 3, rows };
}

/** @typedef {OwnedItem & { key: string, held: boolean, note: string, detail: string }} CardLine */

/** Mọi khoản thẻ trong ngày, cùng thứ tự với cửa sổ "Khoản thanh toán thẻ" của app: chờ duyệt, chưa vào bảng, rồi khoản đã có người giữ. @param {HniDay} d @param {SlotName[]} names @returns {CardLine[]} */
function listCardLines(d, names) {
  // Khoản NV xin nhận còn chờ duyệt đã được cộng vào số của NV đó (07b), nên ở đây cũng tính cho người xin nhận.
  /** @type {Map<string, number>} */
  const claimed = new Map(getPendingCardClaimState(d).list.filter(c => c.counted).map(c => [c.id, c.slot]));
  const list = getCardPickItems(d).filter(it => CARD_LABEL.has(it.key)).map(it => {
    const pending = claimed.get(it.id);
    const slot = pending !== undefined ? pending : Number(it.staffIdx);
    const owner = it.poolOnly && pending === undefined ? undefined : names.find(n => n.slot === slot);
    const who = owner ? owner.name : NOBODY + (it.ownerName ? ` (báo cáo ghi: ${it.ownerName})` : "");
    return { key: it.key, slot: owner ? slot : -1, who, held: !!owner, note: pending !== undefined ? "Chờ duyệt" : owner ? "" : "Chưa vào bảng", detail: String(it.detail || ""), amount: amt(it.amount) };
  });
  /** @param {CardLine} x */
  const rank = x => (x.note === "Chờ duyệt" ? 2 : x.held ? 0 : 1);
  return list.sort((x, y) => rank(y) - rank(x));
}

/** Bảng từng khoản thẻ, trình bày như cửa sổ "Khoản thanh toán thẻ" của app. @param {HniDay} d @param {SlotName[]} names @param {string} dateStr @returns {XlsxSheet | null} */
export function cardListSheet(d, names, dateStr) {
  const list = listCardLines(d, names);
  if (!list.length) return null;
  const file = d.sharedReports && typeof d.sharedReports === "object" ? d.sharedReports.card : null;
  const at = file ? Number(file.uploadedAt) || 0 : 0;
  const info = at ? `File Thẻ mới nhất: ${file.fileName || "Báo cáo Thẻ"}, nạp lúc ${vnClockOf(at).hhmm}${file.by ? ` bởi ${file.by}` : ""}` : "";
  const waiting = list.filter(x => x.note === "Chờ duyệt").length, free = list.filter(x => !x.held).length;
  /** @type {XlsxSheet["rows"]} */
  const rows = [
    ...titleRows("THANH TOÁN THẺ", subOf(dateStr, info)),
    head(["STT", "Hình thức", "Nội dung / chi tiết giao dịch", "Số tiền", "NV đang giữ", "Ghi chú"]),
    ...list.map((x, k) => [mid(k + 1), text(CARD_LABEL.get(x.key) || x.key), text(x.detail || "(Không có mô tả)"), strong(x.amount), x.held ? text(x.who) : { v: x.who, s: "badText" }, x.note ? { v: x.note, s: "badMid" } : mid("")]),
    [sumMid(`Tổng ${list.length} khoản thẻ trong ngày`, 3), sumNum(total(list.map(x => x.amount))), sumText(""), sumText("")],
    [], infoRow(`Yêu cầu chờ duyệt: ${waiting} khoản${free ? `. Chưa vào bảng: ${free} khoản` : ""}`)
  ];
  return { name: "Thanh toán thẻ", widths: [6, 20, 70, 16, 24, 18], freezeRow: 3, rows };
}

/** @param {HniDay} d @param {SlotName[]} names @param {string} dateStr @returns {XlsxSheet | null} */
export function cardSheet(d, names, dateStr) {
  const list = listCardLines(d, names);
  const keys = CARD_RULES.filter(r => names.some(n => valOf(d, r.key, n.slot)));
  if (!keys.length && !list.length && !names.some(n => valOf(d, "erp", n.slot))) return null;

  /** @param {string} title @param {(slot: number) => number} fn @param {typeof sumText} [label] @param {typeof num} [cell] @param {typeof num} [last] */
  const line = (title, fn, label = text, cell = num, last = strong) => {
    const nums = names.map(n => fn(n.slot));
    return [label(title), ...nums.map(cell), last(total(nums))];
  };
  /** @param {string} title @param {(slot: number) => number} fn */
  const sumLine = (title, fn) => line(title, fn, sumText, sumNum, sumNum);
  /** @param {number} s */
  const erp = s => valOf(d, "erp", s);
  /** @param {number} s */
  const cards = s => total(keys.map(r => valOf(d, r.key, s)));
  /** @type {XlsxSheet["rows"]} */
  const rows = [
    ...titleRows("DOANH THU VÀ THANH TOÁN THẺ", subOf(dateStr, "Đơn vị tính: đồng")),
    head(["Khoản mục", ...names.map(n => n.name), "Tổng"]),
    line("Doanh thu bán máy (ERP)", erp, text, num),
    group("Trừ các khoản thẻ"),
    ...keys.map((r, k) => line(r.label, s => valOf(d, r.key, s))),
    sumLine("Tổng thanh toán thẻ", cards),
    line("Doanh thu trừ thẻ", s => erp(s) - cards(s), sumText, sumNum, sumNum),
    [], section("Đối chiếu với trang Thanh toán thẻ"),
    line("Tổng các khoản có chi tiết", s => sumOf(list, s)),
    line("Thẻ không có khoản chi tiết", s => cards(s) - sumOf(list, s))
  ];
  return { name: "Doanh thu & thẻ", widths: [34, ...names.map(() => 18), 19], freezeRow: 3, rows };
}
