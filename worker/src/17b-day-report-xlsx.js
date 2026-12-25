// V26.0: soạn file Excel báo cáo cuối ngày (lưu lên Google Drive). Số lấy từ cùng nguồn với tin tổng kết Telegram (loadCronDayData).
// Phần của Cloudflare Worker Gateway (worker/src/index.js là điểm vào). wrangler deploy thẳng từ worker/src/index.js; build.py gom bản worker/hni23-gateway.js (không commit) cho unit test.
import { BM_ROWS, DENOMS, DV_ROWS } from "../../src/js/modules/pure/app-constants.js";
import { slotDueAmount } from "./09-telegram-texts.js";
import { buildXlsx, headRow, money, sumMoney, sumText, text, total } from "./17-xlsx-zip.js";
import { cardSheet, ckDvSheet } from "./17c-day-report-payments.js";

/** @typedef {import("./17-xlsx-zip.js").XlsxSheet} XlsxSheet */
/** @typedef {{ slot: number, name: string, bm: number, dv: number, due: number, cash: number, den: number[], cf: HniStaffConfirm | null, note: string }} ReportStaff */

const SLOTS = 9;
/** @typedef {string | { name?: string }} StaffRef */

/** @param {HniDay} d @param {StaffRef[]} monthStaff @param {number} i */
function slotName(d, monthStaff, i) {
  const st = (d.dayStaffOverrides && d.dayStaffOverrides[String(i)]) || monthStaff[i];
  return String((st && typeof st === "object" ? st.name : st) || "").trim() || `NV ${i + 1}`;
}

/** Các cột nhân viên có số, tiền, ghi chú hoặc đã chốt trong ngày. @param {HniDay} dayObj @param {StaffRef[]} monthStaff @returns {ReportStaff[]} */
export function listReportStaff(dayObj, monthStaff) {
  const d = dayObj;
  const vals = d.vals && typeof d.vals === "object" ? d.vals : {};
  const out = [];
  for (let i = 0; i < SLOTS; i++) {
    const name = slotName(d, monthStaff, i);
    const denRaw = d.staffDenoms && Array.isArray(d.staffDenoms[i]) ? d.staffDenoms[i] : [];
    const den = DENOMS.map((_, k) => Number(denRaw[k]) || 0);
    const cash = total(den.map((q, k) => q * DENOMS[k]));
    const cf = (d.staffConfirms && d.staffConfirms[i] && d.staffConfirms[i].ts) ? d.staffConfirms[i] : null;
    const reason = String((cf && cf.reason) || "").trim();
    const own = String((d.staffNotes && d.staffNotes[i]) || "").trim();
    const note = reason && !own.toLowerCase().includes(reason.toLowerCase()) ? [own, reason].filter(Boolean).join("; ") : own;
    const hasVal = Object.keys(vals).some(k => Array.isArray(vals[k]) && Number(vals[k][i]));
    if (!hasVal && !cash && !cf && !note) continue;
    const due = slotDueAmount(vals, i);
    out.push({ slot: i, name, bm: due.bm, dv: due.dv, due: due.total, cash, den, cf, note });
  }
  return out;
}

/** @param {HniDay} dayObj @param {ReportStaff[]} staff @param {string} title @param {string} stamp @returns {XlsxSheet} */
function summarySheet(dayObj, staff, title, stamp) {
  /** @type {XlsxSheet["rows"]} */
  const rows = [
    [{ v: title, s: 1 }],
    [{ v: `${dayObj.locked ? "Đã khóa sổ" : "Chưa khóa sổ"} • Lập lúc ${stamp}` }],
    [],
    headRow(["STT", "Nhân viên", "Giờ chốt", "Bán máy", "Dịch vụ", "Tổng phải nộp", "Tiền mặt đã đếm", "Chênh lệch", "Ghi chú"])
  ];
  staff.forEach((p, k) => rows.push([
    text(k + 1), text(p.name), text(p.cf ? String(p.cf.time || "Đã chốt") : "Chưa chốt"),
    money(p.bm), money(p.dv), money(p.due), money(p.cash), money(p.cash - p.due), text(p.note)
  ]));
  const sum = (/** @type {"bm" | "dv" | "due" | "cash"} */ k) => total(staff.map(p => p[k]));
  rows.push([sumText(""), sumText("TỔNG CỘNG"), sumText(""), sumMoney(sum("bm")), sumMoney(sum("dv")), sumMoney(sum("due")), sumMoney(sum("cash")), sumMoney(sum("cash") - sum("due")), sumText("")]);
  const note = String(dayObj.note || "").trim();
  if (note) rows.push([], [{ v: "Ghi chú cửa hàng:" }], ...note.split("\n").map(l => [{ v: l }]));
  return { name: "Tổng kết", widths: [6, 24, 12, 16, 16, 16, 17, 14, 48], freezeRow: 4, rows };
}

/** @param {HniDay} dayObj @param {ReportStaff[]} staff @returns {XlsxSheet} */
function detailSheet(dayObj, staff) {
  const vals = dayObj.vals || {};
  /** @type {XlsxSheet["rows"]} */
  const rows = [headRow(["Khoản mục", "Cộng / trừ", ...staff.map(p => p.name), "Tổng"])];
  for (const [label, list, key] of /** @type {const} */ ([["TỔNG BÁN MÁY", BM_ROWS, "bm"], ["TỔNG DỊCH VỤ", DV_ROWS, "dv"]])) {
    for (const r of list) {
      const nums = staff.map(p => Number(vals[r.key] && vals[r.key][p.slot]) || 0);
      if (nums.some(Boolean)) rows.push([text(r.label), text(r.sign > 0 ? "+" : "−"), ...nums.map(money), sumMoney(total(nums))]);
    }
    rows.push([sumText(label), sumText(""), ...staff.map(p => sumMoney(p[key])), sumMoney(total(staff.map(p => p[key])))]);
  }
  rows.push([sumText("TỔNG PHẢI NỘP"), sumText(""), ...staff.map(p => sumMoney(p.due)), sumMoney(total(staff.map(p => p.due)))]);
  return { name: "Chi tiết", widths: [30, 11, ...staff.map(() => 17), 17], freezeRow: 1, rows };
}

/** @param {ReportStaff[]} staff @returns {XlsxSheet} */
function cashSheet(staff) {
  /** @type {XlsxSheet["rows"]} */
  const rows = [headRow(["Mệnh giá", ...staff.map(p => p.name), "Tổng số tờ", "Thành tiền"])];
  DENOMS.forEach((d, k) => {
    const n = total(staff.map(p => p.den[k]));
    rows.push([money(d), ...staff.map(p => money(p.den[k])), sumMoney(n), sumMoney(n * d)]);
  });
  const all = total(staff.map(p => p.cash));
  rows.push([sumText("TỔNG TIỀN"), ...staff.map(p => sumMoney(p.cash)), sumText(""), sumMoney(all)]);
  return { name: "Tiền mặt", widths: [14, ...staff.map(() => 17), 13, 18], freezeRow: 1, rows };
}

/** @param {HniHd098Row[]} list @returns {XlsxSheet} */
function hd098Sheet(list) {
  /** @type {XlsxSheet["rows"]} */
  const rows = [headRow(["STT", "Mã hàng", "Mặt hàng", "Số lượng", "Tiền có VAT"])];
  list.forEach((r, k) => rows.push([text(k + 1), text(String(r.code || "")), text(String(r.name || "")), money(Number(r.qty) || 0), money(Number(r.amt) || 0)]));
  rows.push([sumText(""), sumText(""), sumText("TỔNG CỘNG"), sumText(""), sumMoney(total(list.map(r => Math.round(Number(r.amt) || 0))))]);
  return { name: "Hóa đơn 098", widths: [6, 20, 48, 12, 18], freezeRow: 1, rows };
}

/**
 * null = ngày chưa có số liệu nào, không cần tạo file.
 * @param {{ storeName: string, dateStr: string, stamp: string, dayObj: HniDay, monthStaff: StaffRef[] }} opts
 * @returns {XlsxSheet[] | null}
 */
export function buildDayReportSheets(opts) {
  const { storeName = "", dateStr = "", stamp = "" } = opts || {};
  // Dữ liệu trên Firebase có thể hỏng: thiếu ngày hoặc danh sách NV thì coi như trống, không ném lỗi.
  const dayObj = /** @type {HniDay} */ (opts && opts.dayObj && typeof opts.dayObj === "object" ? opts.dayObj : {});
  const monthStaff = opts && Array.isArray(opts.monthStaff) ? opts.monthStaff : [];
  const staff = listReportStaff(dayObj, monthStaff);
  const hasItems = [...(Array.isArray(dayObj.ckClaims) ? dayObj.ckClaims : []).map((ids, slot) => (Array.isArray(ids) && ids.length ? slot : -1)),
    ...(Array.isArray(dayObj.cardItems) ? dayObj.cardItems : []).map(it => (it ? Number(it.staffIdx) : -1)),
    ...(Array.isArray(dayObj.cardClaims) ? dayObj.cardClaims : []).map((ids, slot) => (Array.isArray(ids) && ids.length ? slot : -1))];
  const names = Array.from({ length: SLOTS }, (_, slot) => ({ slot, name: slotName(dayObj, monthStaff, slot) }))
    .filter(n => staff.some(p => p.slot === n.slot) || hasItems.includes(n.slot));
  const payments = [ckDvSheet(dayObj, names), cardSheet(dayObj, names)].filter(s => s !== null);
  const hd = dayObj.hd098 && Array.isArray(dayObj.hd098.rows) ? dayObj.hd098.rows.filter((/** @type {unknown} */ r) => r && typeof r === "object") : [];
  if (!staff.length && !hd.length && !payments.length && !String(dayObj.note || "").trim()) return null;
  const sheets = [summarySheet(dayObj, staff, `BÁO CÁO CUỐI NGÀY ${dateStr} — ${storeName}`, stamp)];
  if (staff.length) sheets.push(detailSheet(dayObj, staff));
  sheets.push(...payments);
  if (staff.length) sheets.push(cashSheet(staff));
  if (hd.length) sheets.push(hd098Sheet(hd));
  return sheets;
}

/** @param {Parameters<typeof buildDayReportSheets>[0]} opts */
export async function buildDayReportXlsx(opts) {
  const sheets = buildDayReportSheets(opts);
  return sheets ? buildXlsx(sheets) : null;
}
