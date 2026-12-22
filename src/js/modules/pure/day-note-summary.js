// Tóm tắt ghi chú NV trong ngày (tách từ format-vn.js, V21.5) — để format-vn.js không phải import day-staff.js (bỏ vòng format-vn → day-staff → data-sanitize → format-vn). Module thuần.
import { getDayStaffName } from "./day-staff.js";
import { splitStaffNoteParts } from "./format-vn.js";

/** @param {unknown} m @param {number} dayNum @param {any} d @param {number} [onlySlot] */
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
