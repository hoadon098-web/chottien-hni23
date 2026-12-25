// V26.0: 2 trang chi tiết của báo cáo Excel cuối ngày: từng khoản chuyển khoản dịch vụ của mỗi NV, tổng hợp doanh thu và thanh toán thẻ.
// Mỗi trang có dòng đối chiếu tổng các khoản với số trong bảng chốt, vì số có thể được nhập tay mà không kèm khoản nào.
// Phần của Cloudflare Worker Gateway (worker/src/index.js là điểm vào). wrangler deploy thẳng từ worker/src/index.js; build.py gom bản worker/hni23-gateway.js (không commit) cho unit test.
import { CARD_RULES } from "../../src/js/modules/pure/app-constants.js";
import { getCardPickItems, getPendingCardClaimState } from "../../src/js/modules/pure/card-claims.js";
import { buildCkItemIdMap } from "../../src/js/modules/pure/ckdv-merge.js";
import { headRow, money, sumMoney, sumText, text, total } from "./17-xlsx-zip.js";

/** @typedef {import("./17-xlsx-zip.js").XlsxSheet} XlsxSheet */
/** @typedef {{ slot: number, name: string }} SlotName */
/** @typedef {{ slot: number, who: string, amount: number }} OwnedItem */

const NOBODY = "Chưa có người nhận";
/** @param {unknown} v */
const amt = v => Math.round(Number(v) || 0);
/** Khoản của NV theo thứ tự cột, khoản chưa ai nhận xuống cuối. @template {OwnedItem} T @param {T[]} list */
const bySlot = list => list.sort((a, b) => (a.slot < 0 ? 99 : a.slot) - (b.slot < 0 ? 99 : b.slot));
/** @param {HniDay} d @param {string} key @param {number} slot */
const valOf = (d, key, slot) => amt(d.vals && Array.isArray(d.vals[key]) ? d.vals[key][slot] : 0);
/** @param {OwnedItem[]} list @param {number} slot */
const sumOf = (list, slot) => total(list.filter(x => x.slot === slot).map(x => x.amount));

/** @param {HniDay} d @param {SlotName[]} names @returns {XlsxSheet | null} */
export function ckDvSheet(d, names) {
  const rep = d.ckDvReport && typeof d.ckDvReport === "object" ? d.ckDvReport : null;
  const items = rep && Array.isArray(rep.items) ? rep.items.filter(Boolean) : [];
  const excluded = rep && Array.isArray(rep.excludedItems) ? rep.excludedItems.filter(Boolean) : [];
  const ids = buildCkItemIdMap(items);
  /** @param {number} s */
  const claimsOf = s => (Array.isArray(d.ckClaims) && Array.isArray(d.ckClaims[s]) ? d.ckClaims[s] : []);
  const list = bySlot(items.map(it => {
    const owners = names.filter(n => claimsOf(n.slot).includes(ids.get(it) || ""));
    return { it, slot: owners.length ? owners[0].slot : -1, owners: owners.map(n => n.slot), who: owners.map(n => n.name).join(", ") || NOBODY, amount: amt(it.amount) };
  }));
  const used = names.filter(n => valOf(d, "ck_dv", n.slot) || list.some(x => x.owners.includes(n.slot)));
  if (!items.length && !excluded.length && !used.length) return null;

  /** @type {XlsxSheet["rows"]} */
  const rows = [
    [{ v: "CHUYỂN KHOẢN DỊCH VỤ THEO NHÂN VIÊN", s: 1 }],
    headRow(["", "Nhân viên", "Số khoản", "Tổng các khoản", "Số trong bảng chốt", "Chênh lệch"])
  ];
  used.forEach((n, k) => {
    const mine = list.filter(x => x.owners.includes(n.slot));
    const sum = total(mine.map(x => x.amount)), inTable = valOf(d, "ck_dv", n.slot);
    rows.push([text(k + 1), text(n.name), money(mine.length), money(sum), money(inTable), money(inTable - sum)]);
  });
  const free = list.filter(x => x.slot < 0);
  if (free.length) rows.push([text(""), text(NOBODY), money(free.length), money(total(free.map(x => x.amount))), text(""), text("")]);
  rows.push([sumText(""), sumText("TỔNG CỘNG"), sumMoney(list.length), sumMoney(total(list.map(x => x.amount))), sumMoney(total(used.map(n => valOf(d, "ck_dv", n.slot)))), sumText("")]);

  rows.push([], [{ v: "TỪNG KHOẢN CHUYỂN KHOẢN", s: 1 }], headRow(["STT", "Nhân viên", "Ngày giờ", "Số bút toán", "Tài khoản chuyển", "Số tiền", "Nội dung"]));
  list.forEach((x, k) => rows.push([text(k + 1), text(x.who), text(x.it.date || ""), text(x.it.ref || ""), text(x.it.counterAcc || ""), money(x.amount), text(x.it.desc || "")]));
  if (!list.length) rows.push([{ v: "Ngày này chưa nạp báo cáo chuyển khoản dịch vụ nên không có chi tiết từng khoản." }]);
  if (excluded.length) {
    rows.push([], [{ v: "KHOẢN KHÔNG TÍNH LÀ CHUYỂN KHOẢN DỊCH VỤ", s: 1 }], headRow(["STT", "Lý do", "Ngày giờ", "Số bút toán", "Tài khoản chuyển", "Số tiền", "Nội dung"]));
    excluded.forEach((it, k) => rows.push([text(k + 1), text(it.reason || ""), text(it.date || ""), text(it.ref || ""), text(it.counterAcc || ""), money(amt(it.amount)), text(it.desc || "")]));
  }
  return { name: "CK dịch vụ", widths: [6, 24, 19, 22, 22, 16, 70], rows };
}

/** @param {HniDay} d @param {SlotName[]} names @returns {XlsxSheet | null} */
export function cardSheet(d, names) {
  const label = new Map(CARD_RULES.map(r => [r.key, r.label]));
  // Khoản NV xin nhận còn chờ duyệt đã được cộng vào số của NV đó (07b), nên ở đây cũng tính cho người xin nhận.
  /** @type {Map<string, number>} */
  const claimed = new Map(getPendingCardClaimState(d).list.filter(c => c.counted).map(c => [c.id, c.slot]));
  const list = bySlot(getCardPickItems(d).filter(it => label.has(it.key)).map(it => {
    const pending = claimed.get(it.id);
    const slot = pending !== undefined ? pending : Number(it.staffIdx);
    const owner = it.poolOnly && pending === undefined ? undefined : names.find(n => n.slot === slot);
    const who = owner ? owner.name : NOBODY + (it.ownerName ? ` (báo cáo ghi: ${it.ownerName})` : "");
    return { key: it.key, slot: owner ? slot : -1, who, note: pending !== undefined ? "Chờ duyệt" : "", detail: String(it.detail || ""), amount: amt(it.amount) };
  }));
  const keys = CARD_RULES.filter(r => names.some(n => valOf(d, r.key, n.slot)));
  if (!keys.length && !list.length && !names.some(n => valOf(d, "erp", n.slot))) return null;

  /** @param {string} title @param {(slot: number) => number} fn @param {boolean} [strong] @returns {XlsxSheet["rows"][number]} */
  const line = (title, fn, strong) => {
    const nums = names.map(n => fn(n.slot));
    return [strong ? sumText(title) : text(title), ...nums.map(strong ? sumMoney : money), sumMoney(total(nums))];
  };
  /** @param {number} s */
  const cards = s => total(keys.map(r => valOf(d, r.key, s)));
  /** @type {XlsxSheet["rows"]} */
  const rows = [
    [{ v: "TỔNG HỢP DOANH THU VÀ THANH TOÁN THẺ", s: 1 }],
    headRow(["Khoản mục", ...names.map(n => n.name), "Tổng"]),
    line("Doanh thu bán máy (ERP)", s => valOf(d, "erp", s), true),
    ...keys.map(r => line(r.label, s => valOf(d, r.key, s))),
    line("Tổng thanh toán thẻ", cards, true),
    line("Doanh thu trừ thẻ", s => valOf(d, "erp", s) - cards(s), true),
    line("Tổng các khoản thẻ bên dưới", s => sumOf(list, s)),
    line("Thẻ không có khoản chi tiết", s => cards(s) - sumOf(list, s)),
    [], [{ v: "TỪNG KHOẢN THANH TOÁN THẺ", s: 1 }],
    headRow(["Nhân viên", "Loại thẻ", "Số tiền", "Chi tiết", "Ghi chú"])
  ];
  list.forEach(x => rows.push([text(x.who), text(label.get(x.key) || x.key), money(x.amount), text(x.detail), text(x.note)]));
  if (!list.length) rows.push([{ v: "Ngày này không có khoản thẻ nào kèm chi tiết." }]);
  return { name: "Doanh thu & thẻ", widths: [30, 26, 18, 50, 18, ...names.slice(3).map(() => 18)], rows };
}
