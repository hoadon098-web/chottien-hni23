// V24.4: đọc báo cáo đã nạp trong ngày: khoản CK Dịch vụ, thẻ, hóa đơn 098, báo cáo dùng chung (chỉ đọc, không vẽ giao diện).
import { getMonthKey } from "./01-core-dialogs-state.js";
import { lsGet } from "./diag.js";
import { isStaffCloudAccount } from "./session-role.js";
import { isSharedReportFresh } from "./shared-report.js";
import { SHARED_REPORT_TYPES } from "../pure/app-constants.js";
import { getCardPickItems, getPendingCardClaimState } from "../pure/card-claims.js";
import { buildCkItemIdMap, ckItemBaseId } from "../pure/ckdv-merge.js";
import { fmt } from "../pure/format-vn.js";
import { db } from "../state/core.js";
import { managerPreviewStaffMode } from "../state/session.js";

/** @param {number} dayNum */
export function getHd098Store(dayNum) {
  const m = db && db[getMonthKey()];
  const d = m && m.days && m.days[dayNum];
  return (d && d.hd098 && Array.isArray(d.hd098.rows) && d.hd098.rows.length) ? d.hd098 : null;
}

export function canStoreHd098() {
  return !isStaffCloudAccount() && !(typeof managerPreviewStaffMode !== "undefined" && managerPreviewStaffMode);
}

/** @param {number} day @param {number} slot */
export function sharedPullKey(day, slot) { return `hni23_shared_pull_${getMonthKey()}_${day}_${slot}`; }

/** @param {number} day @param {number} slot */
export function readSharedPulled(day, slot) {
  try {
    const raw = lsGet(sharedPullKey(day, slot)) ?? lsGet(`hni_shared_pull_${getMonthKey()}_${day}_${slot}`);
    const o = JSON.parse(raw || "{}");
    return (o && typeof o === "object") ? o : {};
  } catch (e) { return {}; }
}

/** @param {number} day */
export function getSharedReportsForDay(day) {
  const m = db && db[getMonthKey()];
  const d = m && m.days ? m.days[day] : null;
  const sr = d && d.sharedReports && typeof d.sharedReports === "object" ? d.sharedReports : {};
  return SHARED_REPORT_TYPES.filter(t => sr[t] && sr[t].text).map(t => ({ type: t, rep: sr[t] }));
}

/** @param {number} day @param {number} slot */
export function getUnpulledSharedReports(day, slot) {
  const got = readSharedPulled(day, slot);
  return getSharedReportsForDay(day).filter(x => isSharedReportFresh(x.rep) && (Number(got[x.type]) || 0) < (Number(x.rep.uploadedAt) || 0));
}

/** @param {HniDay} d */
export function getUnassignedCardPoolCount(d) {
  return getCardPickItems(d).filter(it => it && it.id && it.poolOnly).length;
}

/** @param {HniDay} d */
export function getUnclaimedCkDvCount(d) {
  const items = Array.isArray(d?.ckDvReport?.items) ? d.ckDvReport.items : [];
  if (!items.length) return 0;
  const idMap = buildCkItemIdMap(items);
  const claimsBy = getCkClaimantsMap(d);
  return items.filter(it => !(claimsBy[idMap.get(it) || ""] || []).length).length;
}

/** @param {number} amt */
export function fmtCrmK(amt) {
  const v = Math.round(Number(amt) || 0);
  return v % 1000 === 0 ? `${(v / 1000).toLocaleString("vi-VN")}K` : `${fmt(v)}đ`;
}

/** @param {HniDay | { note: string }} d @param {HniBankTxn[]} crmItems */
export function upsertCrmNote(d, crmItems) {
  if (!d || !Array.isArray(crmItems) || !crmItems.length) return "";
  const total = crmItems.reduce((a, it) => a + Math.round(Number(it.amount) || 0), 0);
  const line = `Hôm nay nộp CRM ${fmtCrmK(total)}${crmItems.length > 1 ? ` (${crmItems.length} lần: ${crmItems.map(it => fmtCrmK(it.amount)).join(" + ")})` : ""}`;
  const lines = String(d.note || "").split(/\r?\n/).filter(l => !/^Hôm nay nộp CRM\b/.test(l.trim()));
  while (lines.length && !lines[lines.length - 1].trim()) lines.pop();
  lines.push(line);
  d.note = lines.join("\n").replace(/^\n+/, "");
  return line;
}

/** @param {HniDay} d */
export function getPendingCardAdjByStaff(d) {
  const out = Array(9).fill(0);
  const { adjVals } = getPendingCardClaimState(d);
  Object.keys(adjVals).forEach(k => adjVals[k].forEach((/** @type {number | string} */ v, /** @type {number} */ s) => { out[s] += v; }));
  return out;
}

/** @param {HniBankTxn} [it] */
export function ckItemTxKey(it) {
  const ref = String((it && it.ref) || "").trim().toUpperCase().replace(/\s+/g, "");
  const amt = Math.round(Number(it && it.amount) || 0);
  if (ref.length >= 6) return `R|${ref}|${amt}`;
  return `B|${ckItemBaseId(it || {})}`;
}

/** @param {HniBankTxn[]} arr */
export function ckUniqExclByRef(arr) {
  /** @type {HniBankTxn[]} */
  const out = [];
  const idxByKey = new Map();
  (arr || []).forEach(it => {
    const k = ckItemTxKey(it);
    if (!k.startsWith("R|")) { out.push(it); return; }
    if (!idxByKey.has(k)) { idxByKey.set(k, out.length); out.push(it); return; }
    const prevIdx = idxByKey.get(k);
    if (out[prevIdx]?.manualExcluded !== true && it?.manualExcluded === true) out[prevIdx] = it;
  });
  return out;
}

/** @param {HniBankTxn[]} items */
export function countCkDvTxDuplicates(items) {
  const seen = new Set(); let n = 0;
  (items || []).forEach(it => { const k = ckItemTxKey(it); if (!k.startsWith("R|")) return; if (seen.has(k)) n++; else seen.add(k); });
  return n;
}

/** @param {HniDay} d */
export function getCkClaimantsMap(d) {
  /** @type {Record<string, any>} */
  const out = {};
  for (let s = 0; s < 9; s++) {
    const arr = Array.isArray(d?.ckClaims?.[s]) ? d.ckClaims[s] : [];
    arr.forEach((id) => { (out[id] = out[id] || []).push(s); });
  }
  return out;
}

/** @param {HniDay | null} d @param {string | undefined} id */
export function findCkItemById(d, id) {
  const items = Array.isArray(d?.ckDvReport?.items) ? d.ckDvReport.items : [];
  const map = buildCkItemIdMap(items);
  return items.find(it => map.get(it) === id) || null;
}

/** @param {HniDay} d */
export function dedupeCkDvReportItems(d) {
  /** @type {{ removed: number; removedAmt: number; claimFix: number; changedSlots: number[] }} */
  const res = { removed: 0, removedAmt: 0, claimFix: 0, changedSlots: [] };
  const rep = d && d.ckDvReport;
  if (!rep || !Array.isArray(rep.items)) return res;
  const oldItems = rep.items;
  const oldIdMap = buildCkItemIdMap(oldItems);
  /** @type {Record<string, HniBankTxn>} */
  const keeperByKey = {};
  /** @type {HniBankTxn[]} */
  const kept = [];
  const twinOf = new Map();
  oldItems.forEach(it => {
    const k = ckItemTxKey(it);
    if (k.startsWith("R|") && keeperByKey[k]) { twinOf.set(it, keeperByKey[k]); res.removed++; res.removedAmt += Math.round(Number(it.amount) || 0); }
    else { if (k.startsWith("R|")) keeperByKey[k] = it; kept.push(it); }
  });
  if (Array.isArray(rep.excludedItems)) {
    const ex2 = ckUniqExclByRef(rep.excludedItems);
    if (ex2.length !== rep.excludedItems.length) { res.removed += rep.excludedItems.length - ex2.length; rep.excludedItems = ex2; rep.excludedTotal = ex2.reduce((a, it) => a + Math.round(Number(it.amount) || 0), 0); }
  }
  if (kept.length === oldItems.length) return res;
  const newIdMap = buildCkItemIdMap(kept);
  /** @type {Record<string, string>} */
  const idRemap = {};
  /** @type {Record<string, number>} */
  const amtById = {};
  oldItems.forEach(it => { const keeper = twinOf.get(it) || it; idRemap[oldIdMap.get(it) || ""] = /** @type {string} */ (newIdMap.get(keeper)); });
  kept.forEach(it => { amtById[newIdMap.get(it) || ""] = Math.round(Number(it.amount) || 0); });
  if (Array.isArray(d.ckClaims)) {
    for (let s = 0; s < d.ckClaims.length; s++) {
      const arr = d.ckClaims[s];
      if (!Array.isArray(arr) || !arr.length) continue;
      /** @type {string[]} */ const out = []; let dropAmt = 0;
      arr.forEach(id => {
        const nid = Object.prototype.hasOwnProperty.call(idRemap, id) ? idRemap[id] : id;
        if (out.includes(nid)) { dropAmt += amtById[nid] || 0; res.claimFix++; }
        else out.push(nid);
      });
      d.ckClaims[s] = out;
      if (dropAmt && d.vals && Array.isArray(d.vals.ck_dv)) {
        d.vals.ck_dv[s] = Math.max(0, Math.round(Number(d.vals.ck_dv[s]) || 0) - dropAmt);
        res.changedSlots.push(s);
      }
    }
  }
  rep.items = kept;
  if (rep.pruned) {
    rep.count = Math.max(0, (Math.trunc(Number(rep.count)) || 0) - (oldItems.length - kept.length));
    rep.total = Math.max(0, Math.round(Number(rep.total) || 0) - res.removedAmt);
  } else {
    rep.count = kept.length;
    rep.total = kept.reduce((a, it) => a + Math.round(Number(it.amount) || 0), 0);
  }
  return res;
}
