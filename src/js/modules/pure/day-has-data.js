// V24.0: ngày / tháng có số liệu thật hay chưa — tách khỏi nhóm lưu trữ vì đồng bộ, hoàn tác, hiển thị đều dùng.

/** @param {HniDay} d */
export function hasSingleDayMeaningfulData(d) {
  if (!d || typeof d !== "object") return false;
  if (d.mgrReceipt && d.mgrReceipt.ts) return true;
  if (Array.isArray(d.staffConfirms) && d.staffConfirms.some(x => x && x.ts)) return true;
  if (Array.isArray(d.ckClaims) && d.ckClaims.some(a => Array.isArray(a) && a.length)) return true;
  if (Array.isArray(d.cardClaims) && d.cardClaims.some(a => Array.isArray(a) && a.length)) return true;
  if (Array.isArray(d.cardPool) && d.cardPool.length) return true;
  if (d.locked || (d.note && d.note.trim()) || d.ckDvReport || (d.hd098 && Array.isArray(d.hd098.rows) && d.hd098.rows.length)) return true;
  if (d.satSubmit || d.debtMerge === "on" || d.debtMerge === "off") return true; // V27.3: chọn "Không nộp" cho T7 chưa có số thì vẫn phải lưu
  if (d.sharedReports && typeof d.sharedReports === "object" && Object.values(d.sharedReports).some(sr => sr && typeof sr === "object" && String(sr.text || sr.data || "").trim() !== "")) return true;
  if (Array.isArray(d.staffNotes) && d.staffNotes.some(t => String(t || "").trim() !== "")) return true;
  if (Array.isArray(d.bccsCcqItems) && d.bccsCcqItems.length > 0) return true;
  if (d.dayStaffOverrides && Object.keys(d.dayStaffOverrides).length > 0) return true;
  if (Array.isArray(d.cardItems) && d.cardItems.length > 0) return true;
  if ((Number(d.nopN1_ERP) || 0) !== 0 || (Number(d.nopN1_DV) || 0) !== 0) return true;
  if ((Number(d.nopDay_ERP) || 0) !== 0 || (Number(d.nopDay_DV) || 0) !== 0) return true;
  if (d.debtOverride && Object.values(d.debtOverride).some((/** @type {unknown} */ v) => v !== null && v !== undefined && v !== "")) return true;
  if (d.vals && typeof d.vals === "object") {
    for (const k of Object.keys(d.vals)) {
      const arr = d.vals[k];
      if (Array.isArray(arr) && arr.some(v => (Number(v) || 0) !== 0)) return true;
    }
  }
  if (Array.isArray(d.staffDenoms)) {
    for (const row of d.staffDenoms) {
      if (Array.isArray(row) && row.some(v => (Number(v) || 0) !== 0)) return true;
    }
  }
  return false;
}

/** @param {HniDb} dbObj */
export function hasMeaningfulData(dbObj) {
  if (!dbObj || typeof dbObj !== "object") return false;
  for (const mk of Object.keys(dbObj)) {
    const m = dbObj[mk];
    if (!m || typeof m !== "object") continue;
    if ((Number(m.prevERP) || 0) !== 0 || (Number(m.prevDV) || 0) !== 0) return true;
    if (Array.isArray(m.holidays) && m.holidays.length > 0) return true;
    if (m.days && typeof m.days === "object") {
      for (const dk of Object.keys(m.days)) {
        if (hasSingleDayMeaningfulData(m.days[dk])) return true;
      }
    }
  }
  return false;
}
