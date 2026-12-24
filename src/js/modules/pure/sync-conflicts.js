// V18.3: so sánh ô tiền giữa các bản của 1 ngày — dùng cho
//   (1) phát hiện XUNG ĐỘT THẬT khi gộp 3 chiều (máy này và máy khác cùng sửa 1 ô, ra 2 số khác nhau),
//   (2) màn hình so sánh "Bản của bạn" ↔ "Bản trên Cloud",
//   (3) lịch sử sửa từng ngày (ai đổi ô nào, từ bao nhiêu thành bao nhiêu).
// Module thuần: chỉ tính trên dữ liệu được truyền vào, không chạm Firebase / giao diện / localStorage.
import { BM_ROWS, DENOMS, DV_ROWS } from "./app-constants.js";
import { clampMoneyInt } from "./data-sanitize.js";
import { extractDayForCloud } from "./sync-core.js";
import { extractStaffSlotSlice, normalizeStaffSlotOwnedFields } from "./sync-slot-projection.js";

const MONEY_ROWS = [...BM_ROWS, ...DV_ROWS];
const ROW_LABEL = new Map(MONEY_ROWS.map(r => [r.key, r.label]));
const SLOTS = 9;

/** @param {unknown} v @returns {number} */
const numOf = (v) => {
  const n = Number(v);
  return Number.isFinite(n) ? n : 0;
};

// Duyệt mọi ô tiền / ô mệnh giá của 1 ngày đã chuẩn hóa. Mỗi ô có mã ngắn để lưu gọn lên Cloud:
//   { t: "v", k: <hạng mục>, s: <cột NV> }   ô tiền Bảng I
//   { t: "d", s: <cột NV>, i: <chỉ số mệnh giá> }  số tờ mệnh giá
//   { t: "lock" }  trạng thái khóa sổ
/** @param {(c: HniDayCell) => void} fn */
function forEachCell(fn) {
  for (const r of MONEY_ROWS) for (let s = 0; s < SLOTS; s++) fn({ t: "v", k: r.key, s });
  for (let s = 0; s < SLOTS; s++) for (let i = 0; i < DENOMS.length; i++) fn({ t: "d", s, i });
  fn({ t: "lock" });
}

/** @param {HniDay} day @param {HniDayCell | null | undefined} c @returns {number} */
export function readDayCell(day, c) {
  if (!day || !c) return 0;
  if (c.t === "v") return numOf(day.vals?.[c.k]?.[c.s]);
  if (c.t === "d") return numOf(day.staffDenoms?.[c.s]?.[c.i]);
  if (c.t === "lock") return day.locked ? 1 : 0;
  return 0;
}

// Ghi 1 ô vào ngày (đổi trực tiếp object truyền vào). Trả về true nếu ô hợp lệ và đã ghi.
/** @param {HniDay} day @param {HniDayCell | null | undefined} c @param {unknown} value @returns {boolean} */
export function writeDayCell(day, c, value) {
  if (!day || !c) return false;
  const v = numOf(value);
  if (c.t === "v") {
    if (!ROW_LABEL.has(c.k) || !Number.isInteger(c.s) || c.s < 0 || c.s >= SLOTS) return false;
    if (!day.vals || typeof day.vals !== "object") day.vals = {};
    if (!Array.isArray(day.vals[c.k])) day.vals[c.k] = Array(SLOTS).fill(0);
    day.vals[c.k][c.s] = v;
    return true;
  }
  if (c.t === "d") {
    if (!Number.isInteger(c.s) || c.s < 0 || c.s >= SLOTS || !Number.isInteger(c.i) || c.i < 0 || c.i >= DENOMS.length) return false;
    if (!Array.isArray(day.staffDenoms)) day.staffDenoms = Array.from({ length: SLOTS }, () => Array(DENOMS.length).fill(0));
    if (!Array.isArray(day.staffDenoms[c.s])) day.staffDenoms[c.s] = Array(DENOMS.length).fill(0);
    day.staffDenoms[c.s][c.i] = Math.max(0, Math.round(v));
    return true;
  }
  return false;
}

/** @param {HniDayCell} c @returns {string} */
const cellKeyOf = (c) => c.t === "v" ? `v:${c.k}:${c.s}` : (c.t === "d" ? `d:${c.s}:${c.i}` : "lock");

// Các ô khác nhau giữa 2 bản (a → b). slotsOpt: chỉ xét các cột NV này (NV chỉ ghi cột của mình).
/** @param {unknown} aRaw @param {unknown} bRaw @param {unknown} [slotsOpt] @returns {HniDayCell[]} */
export function diffDayCells(aRaw, bRaw, slotsOpt) {
  const a = extractDayForCloud(aRaw);
  const b = extractDayForCloud(bRaw);
  const only = Array.isArray(slotsOpt) ? new Set(slotsOpt.map(Number)) : null;
  /** @type {HniDayCell[]} */
  const out = [];
  forEachCell(c => {
    if (only && c.t !== "lock" && !only.has(c.s)) return;
    if (only && c.t === "lock") return;
    const from = readDayCell(a, c), to = readDayCell(b, c);
    if (from !== to) out.push({ ...c, from, to });
  });
  return out;
}

// Xung đột THẬT: cả máy này (local) lẫn máy khác (remote) cùng đổi 1 ô so với bản gốc (base) và ra 2 số khác nhau.
// Bản gộp giữ số của máy này -> cần báo người dùng để họ chọn lại nếu số của máy kia mới đúng.
/** @param {unknown} baseRaw @param {unknown} localRaw @param {unknown} remoteRaw @param {unknown} [slotsOpt] @returns {HniDayCell[]} */
export function findDayCellConflicts(baseRaw, localRaw, remoteRaw, slotsOpt) {
  const base = extractDayForCloud(baseRaw);
  const local = extractDayForCloud(localRaw);
  const remote = extractDayForCloud(remoteRaw);
  const only = Array.isArray(slotsOpt) ? new Set(slotsOpt.map(Number)) : null;
  /** @type {HniDayCell[]} */
  const out = [];
  forEachCell(c => {
    if (c.t === "lock") return;
    if (only && !only.has(c.s)) return;
    const b = readDayCell(base, c), l = readDayCell(local, c), r = readDayCell(remote, c);
    if (l !== b && r !== b && l !== r) out.push({ ...c, mine: l, cloud: r });
  });
  return out;
}

// Tên dễ đọc của 1 ô: "ERP (Bán máy) • NV2", "Tờ 500.000 • NV2", "Khóa sổ".
/** @param {HniDayCell | null | undefined} c @param {unknown} staffNames @returns {string} */
export function describeDayCell(c, staffNames) {
  if (!c) return "";
  if (c.t === "lock") return "Khóa sổ";
  const who = (Array.isArray(staffNames) && staffNames[c.s]) ? String(staffNames[c.s]) : `NV${Number(c.s) + 1}`;
  if (c.t === "v") return `${ROW_LABEL.get(c.k) || c.k} • ${who}`;
  if (c.t === "d") return `Tờ ${Number(DENOMS[c.i] || 0).toLocaleString("vi-VN")} • ${who}`;
  return "";
}

/** @param {HniDayCell | null | undefined} c @param {unknown} v @returns {string} */
export function formatDayCellValue(c, v) {
  if (!c) return String(v ?? "");
  if (c.t === "lock") return v ? "Đã khóa" : "Mở";
  if (c.t === "d") return `${numOf(v)} tờ`;
  return `${numOf(v).toLocaleString("vi-VN")}đ`;
}

// Chuỗi gọn để lưu lên Cloud (giới hạn số ô để 1 bản ghi luôn nhỏ).
export const MAX_CELLS_PER_RECORD = 80;
/** @param {unknown} cells @returns {string} */
export function packDayCells(cells) {
  const list = Array.isArray(cells) ? cells.slice(0, MAX_CELLS_PER_RECORD) : [];
  return JSON.stringify(list.map(c => {
    /** @type {Record<string, unknown>} */
    const o = { t: c.t };
    if (c.t === "v") { o.k = c.k; o.s = c.s; }
    if (c.t === "d") { o.s = c.s; o.i = c.i; }
    for (const f of /** @type {const} */ (["from", "to", "mine", "cloud"])) if (f in c) o[f] = numOf(c[f]);
    return o;
  }));
}

/** @param {unknown} str @returns {HniDayCell[]} */
export function unpackDayCells(str) {
  let arr;
  try { arr = JSON.parse(String(str || "[]")); } catch { return []; }
  if (!Array.isArray(arr)) return [];
  /** @type {HniDayCell[]} */
  const out = [];
  for (const c of arr.slice(0, MAX_CELLS_PER_RECORD)) {
    if (!c || typeof c !== "object") continue;
    if (c.t === "v" && ROW_LABEL.has(c.k) && Number.isInteger(c.s) && c.s >= 0 && c.s < SLOTS) out.push(c);
    else if (c.t === "d" && Number.isInteger(c.s) && c.s >= 0 && c.s < SLOTS && Number.isInteger(c.i) && c.i >= 0 && c.i < DENOMS.length) out.push(c);
    else if (c.t === "lock") out.push(c);
  }
  return out;
}

/** @param {HniDayCell | null | undefined} a @param {HniDayCell | null | undefined} b @returns {boolean} */
export function sameDayCell(a, b) {
  return !!a && !!b && cellKeyOf(a) === cellKeyOf(b);
}

/** @param {unknown} localDay @param {unknown} remoteDay @param {unknown} slots @returns {boolean} */
export function hasStaffSlotMeaningfulDiff(localDay, remoteDay, slots) {
  const arr = (Array.isArray(slots) ? slots : [slots]).map(Number).filter(x => Number.isInteger(x) && x >= 0 && x <= 8);
  if (!arr.length || !localDay || !remoteDay) return false;
  for (const s of arr) {
    const ls = extractStaffSlotSlice(localDay, s);
    const rs = extractStaffSlotSlice(remoteDay, s);
    if (!ls) continue;
    const hasLocalSlotData = Object.keys(ls.vals || {}).length > 0
      || (Array.isArray(ls.staffDenoms) && ls.staffDenoms.some((/** @type {unknown} */ x) => (Number(x) || 0) !== 0))
      || !!(ls.staffConfirm && ls.staffConfirm.ts)
      || String(ls.staffNote || "").trim() !== ""
      || (Array.isArray(ls.ckClaims) && ls.ckClaims.length > 0)
      || (Array.isArray(ls.cardClaims) && ls.cardClaims.length > 0)
      || (Array.isArray(ls.cardItems) && ls.cardItems.length > 0);
    if (hasLocalSlotData && JSON.stringify(normalizeStaffSlotOwnedFields(ls, s)) !== JSON.stringify(normalizeStaffSlotOwnedFields(rs || {}, s))) {
      return true;
    }
  }
  return false;
}

/** @param {unknown} aRaw @param {unknown} bRaw @param {boolean} ignorePrunedHeavy @returns {boolean} */
export function hasManagerBusinessDayDiff(aRaw, bRaw, ignorePrunedHeavy) {
  /** @param {unknown} obj */
  const strip = (obj) => {
    /** @type {Partial<HniDay>} */
    const c = extractDayForCloud(obj);
    delete c.locked;
    delete c.autoLocked;
    delete c.mgrReceipt;
    delete c.slotMergedAt;
    delete c.sharedMergedAt;
    delete c.sharedReports;
    delete c.dayLog;
    if (ignorePrunedHeavy) {
      delete c.hd098;
      delete c.cardPool;
      delete c.calcLog;
      if (c.ckDvReport && typeof c.ckDvReport === "object") {
        const keptExcl = Array.isArray(c.ckDvReport.excludedItems)
          ? c.ckDvReport.excludedItems.filter((x) => x && x.manualExcluded === true)
          : [];
        c.ckDvReport = {
          ...c.ckDvReport,
          items: [],
          excludedItems: keptExcl,
          excludedTotal: keptExcl.reduce((/** @type {number} */ sum, it) => sum + clampMoneyInt(it?.amount), 0),
          pruned: false
        };
        delete c.ckDvReport.pTx;
      }
    }
    return JSON.stringify(c);
  };
  return strip(aRaw) !== strip(bRaw);
}






