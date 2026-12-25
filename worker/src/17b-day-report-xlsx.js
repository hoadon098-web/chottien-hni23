// V26.0: soạn file Excel báo cáo cuối ngày (lưu lên Google Drive). Số lấy từ cùng nguồn với tin tổng kết Telegram (loadCronDayData).
// Phần của Cloudflare Worker Gateway (worker/src/index.js là điểm vào). wrangler deploy thẳng từ worker/src/index.js; build.py gom bản worker/hni23-gateway.js (không commit) cho unit test.
import { BM_ROWS, DENOMS, DV_ROWS } from "../../src/js/modules/pure/app-constants.js";
import { slotDueAmount } from "./09-telegram-texts.js";
import { diff, group, head, info, mid, num, section, strong, sumDiff, sumMid, sumNum, sumText, text, titleRows, total } from "./17a-xlsx-style.js";
import { cardListSheet, cardSheet, ckDvSheet, hd098Sheet } from "./17c-day-report-payments.js";

/** @typedef {import("./17a-xlsx-style.js").XlsxSheet} XlsxSheet */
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

/** @param {HniDay} dayObj @param {ReportStaff[]} staff @param {string} title @param {string} storeName @param {string} stamp @returns {XlsxSheet} */
function summarySheet(dayObj, staff, title, storeName, stamp) {
  const sum = (/** @type {"bm" | "dv" | "due" | "cash"} */ k) => total(staff.map(p => p[k]));
  const gap = Math.round(sum("cash") - sum("due")), done = staff.filter(p => p.cf).length;
  const erp = dayObj.vals && Array.isArray(dayObj.vals.erp) ? total(dayObj.vals.erp.map(v => Number(v) || 0)) : 0;
  /** @type {XlsxSheet["rows"]} */
  const rows = [...titleRows(title, `${storeName ? `Cửa hàng ${storeName}, ` : ""}${dayObj.locked ? "đã khóa sổ" : "chưa khóa sổ"}, lập lúc ${stamp}. Đơn vị tính: đồng`)];
  if (staff.length) {
    rows.push(head(["STT", "Nhân viên", "Giờ chốt", "Bán máy", "Dịch vụ", "Tổng phải nộp", "Tiền mặt đã đếm", "Chênh lệch", "Ghi chú"]));
    staff.forEach((p, k) => rows.push([
      mid(k + 1), text(p.name), p.cf ? mid(String(p.cf.time || "Đã chốt")) : { v: "Chưa chốt", s: "badMid" },
      num(p.bm), num(p.dv), strong(p.due), strong(p.cash), diff(p.cash - p.due), text(p.note)
    ]));
    rows.push([sumMid("TỔNG CỘNG", 3), sumNum(sum("bm")), sumNum(sum("dv")), sumNum(sum("due")), sumNum(sum("cash")), sumDiff(gap), sumText("")]);
    rows.push([], [{ v: "Doanh thu bán máy (ERP):", s: "info", span: 3 }, { v: erp, s: "infoNum" }],
      [{ v: "Số nhân viên đã chốt:", s: "info", span: 3 }, { v: `${done}/${staff.length}`, s: done === staff.length ? "infoNum" : "infoBad" }]);
  }
  const note = String(dayObj.note || "").trim();
  if (note) rows.push([], section("Ghi chú cửa hàng"), ...note.split("\n").map(info));
  return { name: "Tổng kết", widths: [6, 22, 13, 17, 17, 17, 18, 16, 42], rows };
}

/** @param {HniDay} dayObj @param {ReportStaff[]} staff @param {string} dateStr @returns {XlsxSheet} */
function detailSheet(dayObj, staff, dateStr) {
  const vals = dayObj.vals || {};
  /** @type {XlsxSheet["rows"]} */
  const rows = [...titleRows("CHI TIẾT THEO NHÂN VIÊN", `Ngày ${dateStr}. Đơn vị tính: đồng`), head(["Khoản mục", ...staff.map(p => p.name), "Tổng"])];
  for (const [title, label, list, key] of /** @type {const} */ ([["I. BÁN MÁY", "Tổng bán máy", BM_ROWS, "bm"], ["II. DỊCH VỤ", "Tổng dịch vụ", DV_ROWS, "dv"]])) {
    const used = list.map(r => ({ r, nums: staff.map(p => Number(vals[r.key] && vals[r.key][p.slot]) || 0) })).filter(x => x.nums.some(Boolean));
    rows.push(group(title));
    used.forEach(({ r, nums }) => rows.push([text(r.label), ...nums.map(num), strong(total(nums))]));
    rows.push([sumText(label), ...staff.map(p => sumNum(p[key])), sumNum(total(staff.map(p => p[key])))]);
  }
  rows.push([sumText("TỔNG PHẢI NỘP"), ...staff.map(p => sumNum(p.due)), sumNum(total(staff.map(p => p.due)))]);
  return { name: "Chi tiết", widths: [34, ...staff.map(() => 18), 19], freezeRow: 3, rows };
}

/** @param {ReportStaff[]} staff @param {string} dateStr @returns {XlsxSheet} */
function cashSheet(staff, dateStr) {
  const all = total(staff.map(p => p.cash));
  /** @type {XlsxSheet["rows"]} */
  const rows = [...titleRows("KIỂM KÊ TIỀN MẶT", `Ngày ${dateStr}. Cột nhân viên ghi số tờ đã đếm`), head(["Mệnh giá", ...staff.map(p => p.name), "Tổng số tờ", "Thành tiền"])];
  DENOMS.forEach((d, k) => {
    const n = total(staff.map(p => p.den[k]));
    rows.push([strong(d), ...staff.map(p => num(p.den[k])), strong(n), strong(n * d)]);
  });
  rows.push([sumText("TỔNG TIỀN"), ...staff.map(p => sumNum(p.cash)), sumText(""), sumNum(all)]);
  return { name: "Tiền mặt", widths: [16, ...staff.map(() => 18), 14, 20], freezeRow: 3, rows };
}

/**
 * null = ngày chưa có số liệu nào, không cần tạo file.
 * @param {{ storeName: string, dateStr: string, stamp: string, dayObj: HniDay, monthStaff: StaffRef[], keepEmpty?: boolean }} opts keepEmpty: đã có file của ngày này, nay ngày bị xóa hết số thì vẫn ghi lại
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
  const payments = [ckDvSheet(dayObj, names, dateStr), cardListSheet(dayObj, names, dateStr), cardSheet(dayObj, names, dateStr)].filter(s => s !== null);
  const hd = dayObj.hd098 && Array.isArray(dayObj.hd098.rows) ? hd098Sheet(dayObj.hd098, dateStr) : null;
  if (!staff.length && !hd && !payments.length && !String(dayObj.note || "").trim()) {
    if (!opts || !opts.keepEmpty) return null;
    return [{ name: "Tổng kết", widths: [60], rows: [...titleRows(`BÁO CÁO CUỐI NGÀY ${dateStr}`, `Cửa hàng ${storeName}, lập lúc ${stamp}`), info("Ngày này không còn số liệu trong app.")] }];
  }
  const sheets = [summarySheet(dayObj, staff, `BÁO CÁO CUỐI NGÀY ${dateStr}`, storeName, stamp)];
  if (staff.length) sheets.push(detailSheet(dayObj, staff, dateStr));
  sheets.push(...payments);
  if (staff.length) sheets.push(cashSheet(staff, dateStr));
  if (hd) sheets.push(hd);
  return sheets;
}
