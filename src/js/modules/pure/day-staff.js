// Danh sách nhân viên thực tế của một ngày (theo cấu hình tháng + thay đổi trong ngày). Module thuần.

import { hasOwn } from "./data-sanitize.js";
import { isValidErpHashToken } from "./erp-hash.js";

/**
 * V23.5: STT nhân viên (0..8) của một khoản, -1 khi chưa gán. Dùng thay cho so sánh thẳng `x.assignedStaffIdx >= 0`:
 * trong JavaScript `null >= 0` là đúng và Number(null) là 0, nên khoản chưa gán từng có thể bị tính cho STT 1.
 * @param {unknown} v @returns {number}
 */
export function slotOf(v) {
  if (v === null || v === undefined || v === "" || typeof v === "boolean") return -1;
  const n = Number(v);
  return Number.isInteger(n) && n >= 0 && n <= 8 ? n : -1;
}

/**
 * Nhân viên thực tế của ô sIdx trong ngày dayNum (cấu hình tháng + đổi người trong ngày).
 * @param {any} m tháng (HniMonth, có thể thiếu trường)
 * @param {number|string} dayNum
 * @param {number|string} sIdx
 * @returns {{ name: string, fullName: string, erpCode: string, erpHashes: string[], bccs: string, isDayTemp: boolean, baseSlotName: string }}
 */
export function getEffectiveStaffForDay(m, dayNum, sIdx) {
  const sN = parseStrictIntIndex(sIdx);
  if (!Number.isInteger(sN) || sN < 0 || sN > 8) {
    return { name: "NV", fullName: "", erpCode: "", erpHashes: [], bccs: "", isDayTemp: false, baseSlotName: "NV" };
  }
  const base = (m && Array.isArray(m.staff) && m.staff[sN] && typeof m.staff[sN] === "object")
    ? m.staff[sN]
    : { name: "NV" + (sN + 1), erpCode: "", bccs: "" };
  const dN = parseStrictIntIndex(dayNum);
  const d = (Number.isInteger(dN) && dN >= 1 && dN <= 31 && m && m.days && hasOwn(m.days, String(dN))) ? m.days[dN] : null;
  const ov = (d && d.dayStaffOverrides && typeof d.dayStaffOverrides === "object" && hasOwn(d.dayStaffOverrides, String(sN)))
    ? d.dayStaffOverrides[String(sN)]
    : null;
  if (ov && typeof ov === "object" && ov.name && String(ov.name).trim()) {
    const ovHasHashes = Array.isArray(ov.erpHashes) && ov.erpHashes.length > 0;
    const baseHashes = Array.isArray(base.erpHashes) ? base.erpHashes.filter(isValidErpHashToken) : [];
    return {
      name: String(ov.name).trim(),
      fullName: String(ov.fullName || "").trim(),
      erpCode: String(ov.erpCode || base.erpCode || "").trim(),
      erpHashes: (ov.erpCode || ovHasHashes) ? (ovHasHashes ? ov.erpHashes.filter(isValidErpHashToken) : []) : baseHashes,
      bccs: String(ov.bccs || base.bccs || "").trim(),
      isDayTemp: true,
      baseSlotName: base.name || (sN >= 6 ? ("NV" + (sN - 5)) : ("NV" + (sN + 1)))
    };
  }
  return {
    name: base.name || ("NV" + (sN + 1)),
    fullName: String(base.fullName || "").trim(),
    erpCode: base.erpCode || "",
    erpHashes: Array.isArray(base.erpHashes) ? base.erpHashes.filter(isValidErpHashToken) : [],
    bccs: base.bccs || "",
    isDayTemp: false,
    baseSlotName: base.name || ("NV" + (sN + 1))
  };
}

/** @param {unknown} m @param {number|string} dayNum @param {number|string} sIdx @returns {string} */
export function getDayStaffName(m, dayNum, sIdx) {
  return getEffectiveStaffForDay(m, dayNum, sIdx).name;
}

/** Số nguyên không âm viết đúng dạng ("3", 3); sai dạng → NaN. @param {unknown} v @returns {number} */
export function parseStrictIntIndex(v) {
  if (typeof v === "number") return Number.isInteger(v) ? (v === 0 ? 0 : v) : NaN;
  if (typeof v === "string") {
    const t = v.trim();
    if (!/^\d+$/.test(t)) return NaN;
    const n = Number(t);
    return Number.isInteger(n) ? (n === 0 ? 0 : n) : NaN;
  }
  return NaN;
}
