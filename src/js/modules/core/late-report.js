// V25.0: phát hiện đơn bán SAU KHI nhân viên đã chốt — so số trên bảng với báo cáo chung mới nhất (ERP / BCCS2 / Thẻ).
import { getCloudNowMs } from "./cloud-clock.js";
import { swallow } from "./diag.js";
import { findCkItemById, getCkClaimantsMap } from "./report-queries.js";
import { slotOf } from "../pure/day-staff.js";
import { getCardPickItems } from "../pure/card-claims.js";
import { fmtSigned, vnClockOf } from "../pure/format-vn.js";
import { clampMoneyInt } from "../pure/data-sanitize.js";

/** @typedef {{ type: string, label: string, diff: number, at: string }} HniLateReportDiff */

/**
 * Các dòng của 1 NV đang lệch với báo cáo chung nạp sau mốc `sinceTs` (ms). Báo cáo nạp từ bản cũ (không có `sums`) thì bỏ qua.
 * @param {HniDay | null | undefined} d
 * @param {number} slot
 * @param {number} sinceTs
 * @returns {HniLateReportDiff[]}
 */
export function getLateReportDiffs(d, slot, sinceTs) {
  /** @type {HniLateReportDiff[]} */
  const out = [];
  if (!d || !d.vals || slot < 0 || slot > 8) return out;
  try {
    const sr = d.sharedReports || {};
    /** @param {HniSharedReport | undefined} rep */
    const isNewer = (rep) => (Number(rep?.uploadedAt) || 0) > sinceTs;
    /** @param {string} type @param {string} key @param {string} label @param {number} [extra] */
    const cmp = (type, key, label, extra = 0) => {
      const rep = sr[type];
      if (!isNewer(rep) || !Array.isArray(rep.sums?.[key])) return;
      const diff = clampMoneyInt(rep.sums[key][slot]) + extra - clampMoneyInt(d.vals[key]?.[slot]);
      if (diff !== 0) out.push({ type, label, diff, at: vnClockOf(Number(rep.uploadedAt)).hhmm });
    };
    cmp("erp", "erp", "ERP");
    // DV 098 trên bảng có cộng thêm các khoản chuyển chủ quyền đã nhận, trong file thì không
    const ccq = (Array.isArray(d.bccsCcqItems) ? d.bccsCcqItems : [])
      .filter(it => it && it.status === "applied" && slotOf(it.assignedStaffIdx) === slot)
      .reduce((a, it) => a + clampMoneyInt(it.amount), 0);
    cmp("bccs", "dv098", "DV 098", ccq);
    cmp("bccs", "bank", "Bank");
    if (isNewer(sr.card)) {
      const mine = getCardPickItems(d).filter(it => it.poolOnly && Number(it.staffIdx) === slot);
      const sum = mine.reduce((a, it) => a + clampMoneyInt(it.amount), 0);
      if (sum !== 0) out.push({ type: "card", label: `Thẻ (${mine.length} khoản)`, diff: sum, at: vnClockOf(Number(sr.card.uploadedAt)).hhmm });
    }
  } catch (e) { swallow(e, "late-report"); }
  return out;
}

/** @param {HniLateReportDiff[]} diffs */
export function lateReportText(diffs) {
  return diffs.map(x => `${x.label} ${fmtSigned(x.diff)}đ (báo cáo ${x.at})`).join(", ");
}

/**
 * NV đã xác nhận chốt mà báo cáo nạp sau đó cho số khác (cho Quản lý xem).
 * @param {HniDay | null | undefined} d
 * @param {(slot: number) => string} nameOf
 * @returns {{ s: number, name: string, text: string, types: string[] }[]}
 */
export function getLateSaleStaff(d, nameOf) {
  const out = [];
  for (let s = 0; s < 9; s++) {
    const ts = Number(d?.staffConfirms?.[s]?.ts) || 0;
    const diffs = ts ? getLateReportDiffs(d, s, ts) : [];
    if (diffs.length) out.push({ s, name: nameOf(s), text: lateReportText(diffs), types: diffs.map(x => x.type) });
  }
  return out;
}

/** Ghi lời nhắn của Quản lý vào lần chốt của NV (từ chối / chuyển khoản sau khi NV đã chốt) để NV biết vì sao số đổi.
 * @param {HniDay} d @param {number} slot @param {string} text */
export function addMgrNoteToConfirm(d, slot, text) {
  const cf = Array.isArray(d?.staffConfirms) ? d.staffConfirms[slot] : null;
  if (!cf || !cf.ts) return;
  const line = `${vnClockOf(getCloudNowMs()).hhmm} ${text}`;
  cf.mgrNote = [...String(cf.mgrNote || "").split("\n").filter(Boolean), line].slice(-3).join("\n");
}

/** Khoản CK DV của NV này mà NV khác cũng đã nhận.
 * @param {HniDay | null | undefined} d @param {number} slot */
export function getMyDupCkClaims(d, slot) {
  const mine = Array.isArray(d?.ckClaims?.[slot]) ? d.ckClaims[slot] : [];
  if (!d || !mine.length) return { count: 0, amount: 0, others: /** @type {number[]} */ ([]) };
  const by = getCkClaimantsMap(d);
  const dup = mine.filter(id => (by[id] || []).length > 1);
  const others = /** @type {number[]} */ (Array.from(new Set(dup.flatMap(id => by[id]))).filter(s => s !== slot));
  return { count: dup.length, amount: dup.reduce((a, id) => a + clampMoneyInt(findCkItemById(d, id)?.amount), 0), others };
}
