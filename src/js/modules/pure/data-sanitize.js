// Làm sạch / kiểm tra dữ liệu ngày-tháng trước khi lưu hoặc đồng bộ. Module thuần: chỉ nhận tham số, trả kết quả.

import { BANK_DEP_MAX_ITEMS, BM_ROWS, DAY_LOG_MAX, DV_ROWS, MAX_MONEY_ABS, UNSAFE_OBJ_KEYS, VALID_CARD_KEYS_SET } from "./app-constants.js";
import { vnClockOf, vnDateParts } from "./format-vn.js";

const MAX_VN_TS_MS = 8640000000000000 - 7 * 3600000;

/** @param {unknown} raw @param {number} fallbackYear @returns {number} */
export function normalizeAppYear(raw, fallbackYear) {
  const s = String(raw ?? "").trim();
  if (!s || raw === null || raw === false) return fallbackYear || vnDateParts().year;
  let y = Math.round(Number(s));
  if (!Number.isFinite(y) || y < 0 || (y === 0 && s !== "00")) return fallbackYear || vnDateParts().year;
  if (y >= 0 && y <= 99) y += 2000;
  return Math.max(2000, Math.min(2099, y));
}

/** @param {unknown} mk @returns {boolean} */
export function isValidMonthKey(mk) {
  return typeof mk === "string" && !UNSAFE_OBJ_KEYS.has(mk) && /^(?:19|20)\d{2}-(?:0[1-9]|1[0-2])$/.test(mk);
}

/** @param {unknown} dk @returns {dk is string} */
export function isValidDayKey(dk) {
  if (typeof dk !== "string" && typeof dk !== "number") return false;
  const s = String(dk);
  if (UNSAFE_OBJ_KEYS.has(s) || !/^(?:[1-9]|[12]\d|3[01])$/.test(s)) return false;
  const n = Number(s);
  return Number.isInteger(n) && n >= 1 && n <= 31;
}

/** @param {unknown} v @returns {number} */
export function clampMoneyInt(v) {
  const n = Number(v);
  if (!Number.isFinite(n)) return 0;
  const r = Math.round(n);
  if (r === 0) return 0;
  if (r > MAX_MONEY_ABS) return MAX_MONEY_ABS;
  if (r < -MAX_MONEY_ABS) return -MAX_MONEY_ABS;
  return r;
}

/** @param {unknown} v @returns {number} */
export function clampDenomQty(v) {
  const n = Number(v);
  if (!Number.isFinite(n) || n <= 0) return 0;
  return Math.min(99999, Math.floor(n));
}

/** @param {unknown} v @param {number} maxLen @returns {string} */
export function cleanTextCap(v, maxLen) {
  const s = String(v ?? "");
  return maxLen && s.length > maxLen ? s.slice(0, maxLen) : s;
}

/** @param {unknown} obj @param {string} k @returns {boolean} */
export function hasOwn(obj, k) {
  return !!obj && typeof obj === "object" && !UNSAFE_OBJ_KEYS.has(k) && Object.prototype.hasOwnProperty.call(obj, k);
}

// mã định danh (khoản thẻ, yêu cầu nhận...) chỉ giữ chữ / số / _ - . : # — chống chèn mã độc vào nút bấm
/** @param {unknown} v @param {number} [maxLen] @returns {string} */
export function cleanIdStr(v, maxLen) { return String(v ?? "").replace(/[^A-Za-z0-9_\-.:#]/g, "").slice(0, maxLen || 64); }

/** @param {HniDay} d @returns {any} */
export function safeDayForMeaningfulCheck(d) {
  if (!d || typeof d !== "object" || Array.isArray(d)) return d;
  return (d.note !== undefined && typeof d.note !== "string") ? { ...d, note: "" } : d;
}

/** @returns {HniDay} */
export function createEmptyDay() {
  /** @type {Record<string, number[]>} */
  const vals = {};
  [...BM_ROWS, ...DV_ROWS].forEach(r => { vals[r.key] = Array(9).fill(0); });
  const staffDenoms = Array.from({ length: 9 }, () => Array(9).fill(0)); // 9 staff x 9 denoms
  return {
    vals,
    staffDenoms,
    splitBM: null, // null = auto greedy; array[9] = manual/suggested
    splitDV: null,
    nopN1_ERP: 0,
    nopN1_DV: 0,
    debtOverride: { n1_erp: null, n1_dv: null, n2_erp: null, n2_dv: null },
    satSubmit: "", // "", "Có", "Không"
    debtMerge: "", // "" tự động, "on" gộp công nợ N-1/N-2 vào phiếu nộp, "off" chỉ tiền trong ngày
    note: "",
    staffNotes: Array(9).fill(""),
    locked: false,
    autoLocked: 0, // V19.0: mốc (ms) app tự khóa sổ lúc 23h giờ VN; khác 0 thì không tự khóa lại sau khi QL mở khóa
    staffShifts: Array(9).fill("ca2"),
    shiftTimes: { ca1: "15:00", ca2: "22:00" },
    ckClaims: Array.from({ length: 9 }, () => /** @type {string[]} */ ([])), // id các khoản CK DV mỗi NV tích chọn là của mình
    cardPool: [], // toàn bộ khoản thẻ trong báo cáo (mọi NV, kể cả NV chưa nạp) — dùng chung để NV tìm & nhận khoản lên hộ
    cardClaims: Array.from({ length: 9 }, () => /** @type {HniCardClaim[]} */ ([])), // khoản thẻ NV khác lên hộ mà NV này xin nhận [{id, from, ts}]
    mgrReceipt: null, // Quản lý bấm [📥 Đã nhận tiền] -> { ts, time, who, sig }
    staffConfirms: Array(9).fill(null), // NV quầy bấm [✅ Xác nhận đã chốt tiền] -> { ts, time, who }
    cardItems: [],
    ckDvReport: null,
    sharedReports: {},
    hd098: null, // dữ liệu Hóa đơn 098 lập tự động khi QL nạp BCCS2
    bccsCcqItems: [],
    dayStaffOverrides: {},
    calcLog: {},
    dayLog: [],
    undoSnapshot: null
  };
}

/** @param {unknown} str @returns {string} */
export function dedupeCsvTokens(str) {
  const parts = String(str || "").split(",").map(s => s.trim()).filter(Boolean);
  const seen = new Set();
  /** @type {string[]} */
  const out = [];
  parts.forEach(p => {
    const k = p.toLowerCase();
    if (!seen.has(k)) {
      seen.add(k);
      out.push(p);
    }
  });
  return out.join(", ");
}

/** @param {any} d @returns {number} */
export function dedupeDayDataSilent(d) {
  let fixed = 0;
  if (!d || typeof d !== "object") return 0;
  // 1. Gỡ trùng lặp cardItems theo ID trùng (không bao giờ xóa nhầm 2 giao dịch thật khác nhau chung mã phiếu)
  if (Array.isArray(d.cardItems) && d.cardItems.length > 0) {
    const seenIds = new Set();
    /** @type {unknown[]} */
    const cleanCards = [];
    d.cardItems.forEach((/** @type {HniCardItem} */ it) => {
      if (!it || typeof it !== "object" || !it.key) { fixed++; return; }
      const idKey = it.id ? String(it.id) : "";
      if (idKey && seenIds.has(idKey)) { fixed++; return; }
      if (idKey) seenIds.add(idKey);
      cleanCards.push(it);
    });
    if (cleanCards.length !== d.cardItems.length) d.cardItems = cleanCards;
  }
  // 2. Gỡ trùng lặp bccsCcqItems theo ID
  if (Array.isArray(d.bccsCcqItems) && d.bccsCcqItems.length > 0) {
    const seenCcq = new Set();
    /** @type {unknown[]} */
    const cleanCcq = [];
    d.bccsCcqItems.forEach((/** @type {HniCcqItem} */ it) => {
      if (!it || typeof it !== "object" || !it.amount) { fixed++; return; }
      const idKey = it.id ? String(it.id) : "";
      if (idKey && seenCcq.has(idKey)) { fixed++; return; }
      if (idKey) seenCcq.add(idKey);
      cleanCcq.push(it);
    });
    if (cleanCcq.length !== d.bccsCcqItems.length) d.bccsCcqItems = cleanCcq;
  }
  // 3. Gỡ trùng lặp dayLog (theo giây + người dùng + nội dung, tối đa DAY_LOG_MAX dòng)
  if (Array.isArray(d.dayLog) && d.dayLog.length > 0) {
    const seenLogs = new Set();
    /** @type {unknown[]} */
    const cleanLogs = [];
    d.dayLog.forEach((/** @type {HniDayLogEntry} */ item) => {
      if (!item || !item.msg) { fixed++; return; }
      const sec = Math.floor((Number(item.ts) || 0) / 1000);
      const sig = `${sec}|${item.who || ""}|${item.msg}`;
      if (seenLogs.has(sig)) { fixed++; return; }
      seenLogs.add(sig);
      cleanLogs.push(item);
    });
    const trimmed = cleanLogs.slice(-DAY_LOG_MAX);
    if (trimmed.length !== d.dayLog.length) {
      d.dayLog = trimmed;
      fixed++;
    }
  }
  // 4. Dọn dayStaffOverrides rỗng hoặc không hợp lệ
  if (d.dayStaffOverrides && typeof d.dayStaffOverrides === "object" && !Array.isArray(d.dayStaffOverrides)) {
    Object.keys(d.dayStaffOverrides).forEach(sk => {
      if (!/^[0-8]$/.test(sk) || !hasOwn(d.dayStaffOverrides, sk) || !d.dayStaffOverrides[sk] || typeof d.dayStaffOverrides[sk] !== "object" || !String(d.dayStaffOverrides[sk].name || "").trim()) {
        delete d.dayStaffOverrides[sk];
        fixed++;
      }
    });
  }
  // 5. Dọn calcLog trống hoặc thừa > 8 mục
  if (d.calcLog && typeof d.calcLog === "object" && !Array.isArray(d.calcLog)) {
    Object.keys(d.calcLog).forEach(lk => {
      if (UNSAFE_OBJ_KEYS.has(lk) || !hasOwn(d.calcLog, lk) || !Array.isArray(d.calcLog[lk]) || d.calcLog[lk].length === 0) {
        delete d.calcLog[lk];
        fixed++;
      } else if (d.calcLog[lk].length > 8) {
        d.calcLog[lk] = d.calcLog[lk].slice(-8);
        fixed++;
      }
    });
  }
  return fixed;
}

/** @param {HniMonth} m @returns {{ holidaysFixed: number, staffFixed: number, daysFixed: number, totalFixed: number }} */
export function dedupeMonthDataSilent(m) {
  const stats = { holidaysFixed: 0, staffFixed: 0, daysFixed: 0, totalFixed: 0 };
  if (!m || typeof m !== "object") return stats;
  if (Array.isArray(m.holidays) && m.holidays.length > 0) {
    const cleanH = Array.from(new Set(m.holidays.map((/** @type {any} */ x) => parseInt(x, 10)).filter((/** @type {number} */ n) => n >= 1 && n <= 31))).sort((a, b) => a - b);
    if (JSON.stringify(cleanH) !== JSON.stringify(m.holidays)) {
      m.holidays = cleanH;
      stats.holidaysFixed = 1;
    }
  }
  if (Array.isArray(m.staff)) {
    m.staff.forEach((/** @type {HniStaff} */ st) => {
      if (!st || typeof st !== "object") return;
      const cErp = dedupeCsvTokens(st.erpCode);
      const cBccs = dedupeCsvTokens(st.bccs);
      if (cErp !== String(st.erpCode || "")) { st.erpCode = cErp; stats.staffFixed++; }
      if (cBccs !== String(st.bccs || "")) { st.bccs = cBccs; stats.staffFixed++; }
    });
  }
  if (m.days && typeof m.days === "object") {
    for (let i = 1; i <= 31; i++) {
      if (m.days[i]) {
        const f = dedupeDayDataSilent(m.days[i]);
        if (f > 0) stats.daysFixed += f;
      }
    }
  }
  stats.totalFixed = stats.holidaysFixed + stats.staffFixed + stats.daysFixed;
  return stats;
}

/** @param {any} raw @returns {{ rows: HniHd098Row[], period: string, fileName: string, total: number | null, uploadedAt: number } | null} */
export function sanitizeHd098Obj(raw) {
  if (!raw || typeof raw !== "object" || !Array.isArray(raw.rows) || !raw.rows.length) return null;
  /** @param {unknown} v */
  const num = (v) => { const n = Number(v); return Number.isFinite(n) ? Math.max(-MAX_MONEY_ABS, Math.min(MAX_MONEY_ABS, n)) : 0; };
  const rows = raw.rows.slice(0, 300).filter((/** @type {unknown} */ r) => r && typeof r === "object").map((/** @type {any} */ r) => {
    /** @type {HniHd098Row} */
    const o = { code: cleanTextCap(String(r.code || ""), 60), name: cleanTextCap(String(r.name || ""), 200), price: num(r.price), qty: num(r.qty), amt: Math.round(num(r.amt)), cat: cleanTextCap(String(r.cat || ""), 120) };
    if (r.qtyGoc !== undefined && r.qtyGoc !== null && Number.isFinite(Number(r.qtyGoc))) o.qtyGoc = num(r.qtyGoc);
    return o;
  }).filter((/** @type {HniHd098Row} */ r) => r.name && r.amt !== 0);
  if (!rows.length) return null;
  return {
    rows,
    period: cleanTextCap(String(raw.period || ""), 60),
    fileName: cleanTextCap(String(raw.fileName || ""), 160),
    total: (raw.total !== null && raw.total !== undefined && Number.isFinite(Number(raw.total))) ? Math.round(num(raw.total)) : null,
    uploadedAt: Number(raw.uploadedAt) > 0 ? Number(raw.uploadedAt) : 0
  };
}

// Trả về các yêu cầu còn hiệu lực + phần điều chỉnh tạm cho từng ô thẻ.
// Mỗi khoản chỉ tính cho 1 người nhận (người xin sớm nhất); người xin sau bị đánh dấu trùng, không cộng.
// danh sách khoản thẻ dùng chung (pool) — gộp theo mã, không bao giờ trùng
/** @param {unknown} arr @returns {{ id: string, key: string, owner: number, ownerName: string, amount: number, detail: string }[]} */
export function sanitizeCardPool(arr) {
  /** @type {{ id: string, key: string, owner: number, ownerName: string, amount: number, detail: string }[]} */
  const out = [];
  const seen = new Set();
  (Array.isArray(arr) ? arr : []).forEach(it => {
    if (!it || typeof it !== "object") return;
    const id = cleanIdStr(it.id, 64);
    const k = String(it.key || "");
    if (!id || seen.has(id) || !VALID_CARD_KEYS_SET.has(k)) return;
    const amt = clampMoneyInt(it.amount);
    if (!amt) return;
    const ow = Number(it.owner);
    seen.add(id);
    out.push({ id, key: k, owner: (Number.isInteger(ow) && ow >= 0 && ow <= 8) ? ow : -1, ownerName: cleanTextCap(String(it.ownerName || ""), 60), amount: amt, detail: cleanTextCap(it.detail || "", 220) });
  });
  return out.slice(0, 800);
}

/** V29.0: các đoạn ngày sao kê đã phủ, nối đoạn chồng hoặc liền nhau. Ngày > số ngày của tháng là ngày của tháng sau. @param {unknown} raw @returns {Array<[number, number]>} */
export function joinDayRanges(raw) {
  const list = (Array.isArray(raw) ? raw : []).map(r => (Array.isArray(r) ? [Math.max(1, Math.trunc(Number(r[0])) || 0), Math.min(62, Math.trunc(Number(r[1])) || 0)] : [1, 0]))
    .filter(([f, t]) => f <= t).sort((a, b) => a[0] - b[0]);
  /** @type {Array<[number, number]>} */
  const out = [];
  for (const [f, t] of list) {
    const last = out[out.length - 1];
    if (last && f <= last[1] + 1) last[1] = Math.max(last[1], t);
    else out.push([f, t]);
  }
  return out;
}

/** @param {any} raw @returns {{ items: HniBankDep[], cov: Record<string, number>, rng: Record<string, Array<[number, number]>>, files: string[], at: number } | null} */
export function sanitizeBankDeps(raw) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const items = /** @type {HniBankDep[]} */ ((Array.isArray(raw.items) ? raw.items : []).map((/** @type {any} */ it) => {
    if (!it || typeof it !== "object") return null;
    const a = it.a === "bm" ? "bm" : (it.a === "dv" ? "dv" : "");
    const d = parseInt(it.d, 10);
    const amt = clampMoneyInt(it.amt);
    if (!a || !Number.isInteger(d) || d < 1 || d > 31 || !(amt > 0)) return null;
    /** @type {HniBankDep} */
    const out = { a, d, t: /^\d{1,2}:\d{2}$/.test(String(it.t || "")) ? String(it.t) : "", ref: cleanTextCap(String(it.ref || ""), 40), amt };
    if (it.n) out.n = 1; // khoản thuộc tháng SAU (dùng cho giấy nộp cuối tháng)
    if (it.crm) out.crm = 1;
    const desc = cleanTextCap(String(it.desc || ""), 60);
    if (desc) out.desc = desc;
    return out;
  }).filter(Boolean));
  items.sort((x, y) => ((x.n || 0) - (y.n || 0)) || (x.d - y.d) || String(x.t).localeCompare(String(y.t)) || x.a.localeCompare(y.a) || String(x.ref).localeCompare(String(y.ref)));
  /** @type {Record<string, number>} */
  const cov = {};
  /** @type {Record<string, Array<[number, number]>>} */
  const rng = {};
  ["bm", "dv"].forEach(k => {
    const v = parseInt(raw.cov && raw.cov[k], 10);
    if (!(Number.isInteger(v) && v >= 1 && v <= 62)) return;
    // Bản trước V29.0 chỉ lưu ngày cuối: hiểu là đã phủ từ ngày 1.
    const own = joinDayRanges(raw.rng && raw.rng[k]);
    rng[k] = own.length ? own : [[1, v]];
    cov[k] = rng[k][rng[k].length - 1][1];
  });
  if (!items.length && !Object.keys(cov).length) return null;
  const files = (Array.isArray(raw.files) ? raw.files : []).map((/** @type {unknown} */ f) => cleanTextCap(String(f || ""), 80)).filter(Boolean).slice(-8);
  return {
    items: items.slice(0, BANK_DEP_MAX_ITEMS),
    cov,
    rng,
    files,
    at: Math.max(0, Math.min(4102444800000, Math.round(Number(raw.at) || 0)))
  };
}

/** @param {any} v @returns {HniStaffConfirm | null} */
export function sanitizeStaffConfirm(v) {
  if (!v || typeof v !== "object") return null;
  const ts = Number(v.ts);
  if (!Number.isFinite(ts) || ts <= 0 || ts > MAX_VN_TS_MS) return null;
  const time = /^\d{1,2}:\d{2}$/.test(String(v.time || "")) ? String(v.time) : vnClockOf(ts).hhmm;
  /** @type {HniStaffConfirm} */
  const out = { ts: Math.round(ts), time, who: cleanTextCap(String(v.who || ""), 80), sig: cleanTextCap(String(v.sig || ""), 60) };
  // lý do chênh lệch NV nhập khi xác nhận + Quản lý duyệt lệch
  if (v.reason) out.reason = cleanTextCap(String(v.reason), 300);
  if (Number.isFinite(Number(v.diff)) && Number(v.diff) !== 0) out.diff = Math.round(Number(v.diff));
  if (Number(v.apTs) > 0) { out.apTs = Math.round(Number(v.apTs)); out.apBy = cleanTextCap(String(v.apBy || ""), 80); out.apSig = cleanTextCap(String(v.apSig || ""), 60); }
  if (v.byMgr) out.byMgr = true;
  if (v.mgrNote) out.mgrNote = cleanTextCap(String(v.mgrNote), 400);
  return out;
}

/** @param {unknown} v @param {number} slot @returns {{ id: string, from: number, ts: number }[]} */
export function sanitizeCardClaimList(v, slot) {
  if (!Array.isArray(v)) return Array.from([]);
  /** @type {{ id: string, from: number, ts: number }[]} */
  const out = [];
  v.forEach(x => {
    if (!x || typeof x !== "object") return;
    const id = cleanIdStr(x.id, 64);
    const from = Number(x.from);
    if (!id || !Number.isInteger(from) || from < -1 || from > 8 || from === slot) return;
    if (out.some(o => o.id === id)) return;
    out.push({ id, from, ts: Number.isFinite(Number(x.ts)) ? Math.round(Number(x.ts)) : 0 });
  });
  return Array.from(out.slice(0, 200));
}

/** @param {unknown} v @returns {string[]} */
export function sanitizeCkClaimList(v) {
  if (!Array.isArray(v)) return Array.from([]);
  /** @type {string[]} */
  const out = [];
  v.forEach(x => { const id = String(x || ""); if (/^[a-z0-9]{4,16}(#\d{1,3})?$/.test(id) && !out.includes(id)) out.push(id); });
  return Array.from(out.slice(0, 300));
}

/** @param {any} v @returns {HniMgrReceipt | null} */
export function sanitizeMgrReceipt(v) {
  if (!v || typeof v !== "object") return null;
  const ts = Number(v.ts);
  if (!Number.isFinite(ts) || ts <= 0 || ts > MAX_VN_TS_MS) return null;
  const time = /^\d{1,2}:\d{2}$/.test(String(v.time || "")) ? String(v.time) : vnClockOf(ts).hhmm;
  return { ts: Math.round(ts), time, who: cleanTextCap(String(v.who || ""), 80), sig: cleanTextCap(String(v.sig || ""), 400) };
}

