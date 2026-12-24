// @chunk reports
// V25.1: "Hoàn tác lần nạp trước" chỉ trả lại phần mà lần nạp đó đã đổi, giữ nguyên số nhập sau đó ở các phần khác.
import { CARD_RULES } from "./app-constants.js";

/** @typedef {{ keys: string[], fields: string[], label: string }} HniUndoPart */

/** @type {Record<string, HniUndoPart>} */
const UNDO_PARTS = {
  erp: { keys: ["erp"], fields: [], label: "ERP" },
  card: { keys: CARD_RULES.map(r => r.key), fields: ["cardItems", "cardPool", "cardClaims"], label: "Thẻ" },
  bccs: { keys: ["dv098", "bank"], fields: ["bccsCcqItems", "hd098"], label: "BCCS2 (DV 098, Bank, CCQ)" },
  ck: { keys: ["ck_dv"], fields: ["ckDvReport", "ckClaims"], label: "CK DV" },
  names: { keys: [], fields: ["dayStaffOverrides"], label: "Tên nhân viên tạm trong ngày" },
  note: { keys: [], fields: ["note"], label: "Ghi chú của Quản lý" }
};

// Chữ ký gọn của từng trường: chỉ gồm phần ảnh hưởng tới số, không phụ thuộc thứ tự hay trường phụ sau khi đồng bộ.
/** @param {string} field @param {Partial<HniDay> | null | undefined} d */
function fieldSig(field, d) {
  const v = d ? d[field] : null;
  const list = Array.isArray(v) ? v : [];
  if (field === "cardItems") return list.filter(Boolean).map(x => `${x.id}:${Number(x.staffIdx)}:${Number(x.amount) || 0}`).sort().join(",");
  if (field === "cardPool") return list.filter(Boolean).map(x => `${x.id}:${Number(x.owner)}`).sort().join(",");
  if (field === "cardClaims") return list.map((a, s) => (Array.isArray(a) ? a : []).map(c => `${s}:${c && c.id}`).sort().join(",")).filter(Boolean).join(";");
  if (field === "ckClaims") return list.map((a, s) => (Array.isArray(a) ? a : []).map(id => `${s}:${id}`).sort().join(",")).filter(Boolean).join(";");
  if (field === "bccsCcqItems") return list.filter(Boolean).map(x => `${x.id}:${x.status}:${Number(x.assignedStaffIdx)}`).sort().join(",");
  if (field === "ckDvReport") return v ? `${Number(v.total) || 0}|${(v.items || []).length}|${(v.excludedItems || []).length}` : "";
  if (field === "hd098") return v ? String((v.rows || []).length) : "";
  if (field === "dayStaffOverrides") return Object.keys(v || {}).sort().map(k => `${k}:${v[k] && v[k].name}`).join(",");
  return String(v || "");
}

/** Chữ ký từng phần của ngày (gọi trước và sau khi nạp để biết lần nạp đổi phần nào). @param {Partial<HniDay> | null | undefined} d @returns {Record<string, string>} */
export function getDayUndoSigs(d) {
  /** @type {Record<string, string>} */
  const out = {};
  Object.entries(UNDO_PARTS).forEach(([id, p]) => {
    const vals = p.keys.map(k => Array.from({ length: 9 }, (_, s) => Math.round(Number(d?.vals?.[k]?.[s]) || 0)).join(","));
    out[id] = [...vals, ...p.fields.map(f => fieldSig(f, d))].join("#");
  });
  return out;
}

/**
 * Phần nào cần trả lại, phần nào đã bị sửa sau lần nạp. Bản nháp không có `after` thì trả lại tất cả như trước.
 * @param {HniDayUndoSnapshot} snap @param {HniDay} d
 * @returns {{ restore: string[], editedLabels: string[], untouched: boolean }}
 */
export function planDayImportUndo(snap, d) {
  const ids = Object.keys(UNDO_PARTS);
  const after = snap && snap.after;
  if (!after) return { restore: ids, editedLabels: [], untouched: true };
  const before = getDayUndoSigs(snap), now = getDayUndoSigs(d);
  const restore = ids.filter(id => before[id] !== after[id]);
  return {
    restore,
    editedLabels: restore.filter(id => now[id] !== after[id]).map(id => UNDO_PARTS[id].label),
    untouched: ids.every(id => now[id] === after[id])
  };
}

/** Trả lại đúng các phần đã chọn từ bản nháp. @param {HniDay} d @param {HniDayUndoSnapshot} snap @param {string[]} partIds */
export function restoreDayUndoParts(d, snap, partIds) {
  if (!d || typeof d !== "object" || !snap || typeof snap !== "object" || !Array.isArray(partIds)) return;
  if (!d.vals || typeof d.vals !== "object") d.vals = /** @type {HniDay["vals"]} */ ({});
  partIds.forEach(id => {
    const p = Object.hasOwn(UNDO_PARTS, id) ? UNDO_PARTS[id] : null;
    if (!p) return;
    p.keys.forEach(k => {
      const old = snap.vals?.[k];
      if (Array.isArray(old)) d.vals[k] = [...old];
      if (!d.calcLog || typeof d.calcLog !== "object") d.calcLog = {};
      for (let s = 0; s < 9; s++) {
        const lk = `${k}-${s}`;
        if (snap.calcLog && snap.calcLog[lk]) d.calcLog[lk] = JSON.parse(JSON.stringify(snap.calcLog[lk]));
        else delete d.calcLog[lk];
      }
    });
    p.fields.forEach(f => {
      const v = snap[f];
      if (v === undefined) return;
      if (f === "note") d.note = String(v || "");
      else if (v) d[f] = JSON.parse(JSON.stringify(v));
      else if (f === "cardPool" || f === "cardClaims" || f === "ckClaims") delete /** @type {Partial<HniDay>} */ (d)[f];
      else d[f] = f === "ckDvReport" || f === "hd098" ? null : (f === "dayStaffOverrides" ? {} : []);
    });
  });
}
