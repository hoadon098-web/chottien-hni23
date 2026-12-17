// Định dạng số tiền, giờ Việt Nam, đọc số thành chữ, ghi chú nhân viên. Module thuần.

import { getDayStaffName } from "./day-staff.js";

// giờ Việt Nam (UTC+7, không đổi giờ mùa hè) không phụ thuộc múi giờ cài trên máy.
// Điện thoại đặt sai múi giờ trước đây sẽ ghi sai giờ xác nhận và tự đoán sai Ca 1 / Ca 2.
const MAX_VN_CLOCK_MS = 8640000000000000 - 7 * 3600000;

/** @param {unknown} [dt] @returns {number} */
function resolveVnClockMs(dt) {
  if (dt instanceof Date) {
    const ms = dt.getTime();
    if (Number.isFinite(ms) && Math.abs(ms) <= MAX_VN_CLOCK_MS) return ms;
    return Date.now();
  }
  if (typeof dt === "number") {
    if (Number.isFinite(dt) && Math.abs(dt) <= MAX_VN_CLOCK_MS) return dt;
    return Date.now();
  }
  if (typeof dt === "string") {
    const s = dt.trim();
    if (s !== "") {
      const n = Number(s);
      if (Number.isFinite(n) && Math.abs(n) <= MAX_VN_CLOCK_MS) return n;
    }
  }
  return Date.now();
}

/** Ngày và giờ Việt Nam (UTC+7) của thời điểm dt. @param {unknown} [dt] @returns {{ year: number, month: number, day: number, h: number, m: number, s: number, dow: number, mk: string, isoDate: string, hhmm: string }} */
export function vnDateParts(dt) {
  const v = new Date(resolveVnClockMs(dt) + 7 * 3600000);
  const year = v.getUTCFullYear();
  const month = v.getUTCMonth() + 1;
  const day = v.getUTCDate();
  const h = v.getUTCHours();
  const m = v.getUTCMinutes();
  const s = v.getUTCSeconds();
  const dow = v.getUTCDay();
  const pad2 = (/** @type {number} */ x) => String(x).padStart(2, "0");
  const mk = `${year}-${pad2(month)}`;
  const isoDate = `${mk}-${pad2(day)}`;
  const hhmm = `${pad2(h)}:${pad2(m)}`;
  return { year, month, day, h, m, s, dow, mk, isoDate, hhmm };
}

/** Giờ Việt Nam (UTC+7) của thời điểm dt. @param {unknown} [dt] @returns {{ h: number, m: number, hhmm: string }} */
export function vnClockOf(dt) {
  const { h, m, hhmm } = vnDateParts(dt);
  return { h, m, hhmm };
}

/** @param {unknown} [dt] @returns {number} */
export function vnClockDay(dt) { return vnDateParts(dt).day; }

/** Số tiền kiểu Việt Nam (1.234.567). @param {unknown} n @returns {string} */
export function fmt(n) {
  const r = Math.round(Number(n) || 0);
  return (r === 0 ? 0 : r).toLocaleString("vi-VN");
}

/** Như fmt, có dấu + khi dương. @param {unknown} n @returns {string} */
export function fmtSigned(n) {
  const r = Math.round(Number(n) || 0);
  const v = r === 0 ? 0 : r;
  return (v > 0 ? "+" : "") + v.toLocaleString("vi-VN");
}

/** @param {unknown} n @returns {"ok" | "surplus" | "err"} */
export function getDiffClass(n) {
  const v = Math.round(Number(n) || 0);
  if (v === 0) return "ok";
  return v > 0 ? "surplus" : "err";
}

/** @param {unknown} n @returns {string} */
export function getDiffKpiClass(n) {
  const v = Math.round(Number(n) || 0);
  if (v === 0) return "kpi-ok";
  return v > 0 ? "kpi-surplus" : "kpi-err";
}

/** @param {unknown} str @returns {string} */
export function toTitleCaseVN(str) {
  return String(str || "").trim().replace(/\s+/g, " ")
    .split(" ").filter(Boolean)
    .map(w => w.charAt(0).toUpperCase() + w.slice(1).toLowerCase())
    .join(" ");
}

/** @param {number} num 0..999 @param {boolean} fullZero @returns {string} */
export function readThreeDigitsVN(num, fullZero) {
  const digits = ["không", "một", "hai", "ba", "bốn", "năm", "sáu", "bảy", "tám", "chín"];
  const tram = Math.floor(num / 100);
  const chuc = Math.floor((num % 100) / 10);
  const donvi = num % 10;
  let res = "";
  if (tram > 0 || fullZero) {
    res += digits[tram] + " trăm";
  }
  if (chuc === 0 && donvi === 0) return res.trim();
  if (chuc === 0) {
    if (res) res += " linh";
    res += " " + digits[donvi];
  } else if (chuc === 1) {
    res += " mười";
    if (donvi === 1) res += " một";
    else if (donvi === 5) res += " lăm";
    else if (donvi > 0) res += " " + digits[donvi];
  } else {
    res += " " + digits[chuc] + " mươi";
    if (donvi === 1) res += " mốt";
    else if (donvi === 4) res += " tư";
    else if (donvi === 5) res += " lăm";
    else if (donvi > 0) res += " " + digits[donvi];
  }
  return res.trim();
}

/** Đọc số tiền bằng chữ. @param {unknown} amount @param {boolean} [useNgan] @returns {string} */
export function numberToVietnameseWords(amount, useNgan) {
  const raw = Number(amount);
  if (!Number.isFinite(raw)) return "Không đồng";
  const n = Math.round(raw);
  if (n === 0) return "Không đồng";
  if (n < 0) return "Âm " + numberToVietnameseWords(Math.abs(n), useNgan).toLowerCase();
  const kWord = useNgan ? "ngàn" : "nghìn";
  const subUnits = ["", " " + kWord, " triệu"];
  const groups = [];
  let temp = n;
  while (temp > 0) {
    groups.push(temp % 1000);
    temp = Math.floor(temp / 1000);
  }
  const parts = [];
  for (let i = groups.length - 1; i >= 0; i--) {
    const g = groups[i];
    const subIdx = i % 3;
    const tyCount = Math.floor(i / 3);
    if (g > 0) {
      const needFullZero = (i < groups.length - 1);
      let chunk = readThreeDigitsVN(g, needFullZero) + subUnits[subIdx];
      if (subIdx === 0 && tyCount > 0) chunk += " tỷ".repeat(tyCount);
      parts.push(chunk);
    } else if (subIdx === 0 && tyCount > 0 && (groups[i + 1] > 0 || groups[i + 2] > 0) && parts.length > 0) {
      parts[parts.length - 1] += " tỷ".repeat(tyCount);
    }
  }
  const joined = parts.join(" ").replace(/\s+/g, " ").trim();
  return joined.charAt(0).toUpperCase() + joined.slice(1) + (useNgan ? " đồng chẵn" : " đồng chẵn./.");
}

/** @param {unknown} dateStr @returns {string} */
export function formatDateHeadingVN(dateStr) {
  const m = String(dateStr || "").match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})$/);
  if (m) {
    return `Ngày ${m[1].padStart(2, "0")} tháng ${m[2].padStart(2, "0")} năm ${m[3]}`;
  }
  return `Ngày ${dateStr}`;
}

/** @param {unknown} raw @returns {string} */
export function normalizeIssuedDateVN(raw) {
  const t = String(raw || "").trim();
  if (!t) return "";
  let m = t.match(/^(\d{1,2})[\/\.\-](\d{1,2})[\/\.\-](\d{2}|\d{4})$/);
  if (m) {
    const yy = m[3].length === 2 ? ("20" + m[3]) : m[3];
    return `${m[1].padStart(2, "0")}/${m[2].padStart(2, "0")}/${yy}`;
  }
  m = t.match(/^(\d{2})(\d{2})(\d{4})$/);
  if (m) return `${m[1]}/${m[2]}/${m[3]}`;
  return t;
}

/** @param {unknown} [dt] @returns {string} */
export function formatSlipPrintStamp(dt) {
  const p = vnDateParts(dt);
  const mon = ["Jan","Feb","Mar","Apr","May","Jun","Jul","Aug","Sep","Oct","Nov","Dec"][p.month - 1];
  let h = p.h;
  const ap = h >= 12 ? "PM" : "AM";
  h = h % 12; if (h === 0) h = 12;
  return `${mon} ${p.day}, ${p.year} ${h}:${String(p.m).padStart(2, "0")} ${ap}`;
}

// Lý do lệch NV giải trình ở bước chốt ca (cf.reason, app cũng chép vào ghi chú NV dạng "📝 Lý do lệch …: …").
// Ghi chú QL có thể đã chép lại ghi chú NV (nút "Chép vào ghi chú ca") -> bỏ các dòng chép trùng.
/** @param {unknown} noteStr @param {any} cf @returns {string[]} */
export function splitStaffNoteParts(noteStr, cf) {
  let reason = String((cf && cf.reason) || "").trim();
  /** @type {string[]} */
  const parts = [];
  String(noteStr || "").split("\n").map(l => l.trim()).filter(Boolean).forEach(l => {
    const mm = l.match(/^📝\s*Lý do lệch[^:]*:\s*(.*)$/u);
    if (mm) { if (!reason) reason = mm[1].trim(); } else parts.push(l);
  });
  if (reason && !parts.some(x => x.toLowerCase().includes(reason.toLowerCase()))) parts.push(reason);
  return parts;
}

/** @param {any} m @param {number} dayNum @param {any} d @param {number} [onlySlot] */
export function buildDayNoteSummary(m, dayNum, d, onlySlot) {
  const dd = (d && typeof d === "object") ? d : {};
  /** @type {{ s: number, name: string, diff: number, text: string }[]} */
  const staff = [];
  for (let s = 0; s < 9; s++) {
    if (typeof onlySlot === "number" && Number.isInteger(onlySlot) && onlySlot >= 0 && s !== onlySlot) continue;
    const cf = Array.isArray(dd.staffConfirms) ? dd.staffConfirms[s] : null;
    const parts = splitStaffNoteParts(Array.isArray(dd.staffNotes) ? dd.staffNotes[s] : "", cf);
    if (!parts.length) continue;
    const diff = Math.round(Number(cf && cf.ts ? cf.diff : 0) || 0);
    staff.push({ s, name: getDayStaffName(m, dayNum, s), diff, text: parts.join("; ") });
  }
  /** @type {Set<string>} */
  const known = new Set();
  staff.forEach(x => x.text.split("; ").forEach(p => known.add(p.trim().toLowerCase())));
  const mgrLines = String(typeof dd.note === "string" ? dd.note : "").split("\n").map(l => l.trim()).filter(l => {
    if (!l) return false;
    if (/^📝\s*Lý do lệch/u.test(l)) return false;
    const core = l.replace(/^[•\-]\s*[^:]{1,60}:\s*/u, "").trim().toLowerCase();
    return !(core && known.has(core));
  });
  return { mgrLines, staff };
}

/** @param {{ name: string, diff: number, text: string }} x @returns {string} */
export function formatStaffNoteLine(x) {
  return `- ${x.name}${x.diff ? ` (${fmtSigned(x.diff)}đ)` : ""}: ${x.text}`;
}
