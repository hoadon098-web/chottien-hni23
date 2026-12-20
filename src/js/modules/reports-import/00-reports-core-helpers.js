// Tiện ích nhẹ của nhóm báo cáo nằm ở Core để màn hình chính, tính toán ngày và đồng bộ Cloud
// không cần tải sớm chunk-reports.js (~400KB).

import { SHARED_REPORT_MAX_AGE_MS, SHARED_REPORT_TYPES } from "../pure/app-constants.js";
import { sanitizeBankDeps, sanitizeCardClaimList, sanitizeCkClaimList } from "../pure/data-sanitize.js";
import { buildCkItemIdMap, ckItemBaseId } from "../pure/ckdv-merge.js";
import { fmt, vnClockOf } from "../pure/format-vn.js";
import { currentMonth, currentYear, db } from "../state/core.js";
import { managerPreviewStaffMode } from "../state/undo-auth-admin.js";
import { getMonthKey } from "../core/01-core-dialogs-state.js";
import { setHtml } from "../core/safe-html.js";
import { ensureChunkLoaded, getChunkFnSync } from "../core/chunk-loader.js";
import { getCloudNowMs } from "../cloud-sync/01-cloud-config-core.js";
import { clearCloudStaffSlotOverlay } from "../core/ports.js";
import { getActiveStaffSelfEditIdx, isRealStaffAccount, isStaffCloudAccount } from "../undo-auth-admin/06-staff-code-unlock.js";
import { escXml } from "../core/ui-toast.js";
import { lsGet, lsSetStrict, swallow } from "../core/diag.js";

export function clearMgrTouchedStaffOverlays(mk, dayNum, slots) {
  if (typeof isRealStaffAccount === "function" && isRealStaffAccount()) return;
  if (typeof managerPreviewStaffMode !== "undefined" && managerPreviewStaffMode) return;
  if (typeof clearCloudStaffSlotOverlay !== "function") return;
  const uniq = new Set((Array.isArray(slots) ? slots : [slots]).map(Number).filter(s => Number.isInteger(s) && s >= 0 && s <= 8));
  uniq.forEach(s => clearCloudStaffSlotOverlay(mk, dayNum, s));
}

export function getHd098Store(dayNum) {
  const m = db && db[getMonthKey()];
  const d = m && m.days && m.days[dayNum];
  return (d && d.hd098 && Array.isArray(d.hd098.rows) && d.hd098.rows.length) ? d.hd098 : null;
}

export function canStoreHd098() {
  return !isStaffCloudAccount() && !(typeof managerPreviewStaffMode !== "undefined" && managerPreviewStaffMode);
}

export function hd098DayTag(dayNum) {
  return `${String(dayNum).padStart(2, "0")}.${String(currentMonth).padStart(2, "0")}.${currentYear}`;
}

export function renderHd098Btn(dayNum) {
  const h = getHd098Store(dayNum);
  if (h) {
    const sum = h.rows.reduce((s, g) => s + (Number(g.amt) || 0), 0);
    const tip = `Tải file Excel Hóa đơn 098 ngày ${hd098DayTag(dayNum)} (${h.rows.length} dòng • ${fmt(sum)} đ) — lấy từ báo cáo BCCS2 đã nạp${h.fileName ? ": " + h.fileName : ""} • Phím tắt Alt + H`;
    return `<span class="hd098-btn-group admin-only-ui">`
      + `<button type="button" class="hd098-main hd098-blink" data-act-click="downloadHd098ForDay(${dayNum})" title="${escXml(tip)}"><span class="hd098-ico" aria-hidden="true">⬇</span> Tải HĐ 098</button>`
      + `<button type="button" class="hd098-eye" data-act-click="openHd098Modal(${dayNum})" title="Xem trước ${h.rows.length} dòng Hóa đơn 098 (${fmt(sum)} đ) / nạp file BCCS2 khác" aria-label="Xem trước Hóa đơn 098">👁</button>`
      + `</span>`;
  }
  return `<button type="button" class="hd098-empty admin-only-ui" data-act-click="openHd098Modal(${dayNum})" title="Chưa có dữ liệu Hóa đơn 098 — hãy nạp báo cáo BCCS2 của ngày này (hoặc bấm để chọn file BCCS2)">📄 HĐ 098 — chưa nạp</button>`;
}

export const SHARED_TYPE_LABEL = { erp: "ERP", bccs: "BCCS2", card: "Thẻ" };
export function sharedPullKey(day, slot) { return `hni23_shared_pull_${getMonthKey()}_${day}_${slot}`; }
export function readSharedPulled(day, slot) {
  try {
    const raw = lsGet(sharedPullKey(day, slot)) ?? lsGet(`hni_shared_pull_${getMonthKey()}_${day}_${slot}`);
    const o = JSON.parse(raw || "{}");
    return (o && typeof o === "object") ? o : {};
  } catch (e) { return {}; }
}
export function markSharedReportPulled(day, slot, type, rep) {
  try { const o = readSharedPulled(day, slot); o[type] = Number(rep && rep.uploadedAt) || 0; lsSetStrict(sharedPullKey(day, slot), JSON.stringify(o)); } catch (e) { swallow(e, "00-reports-core-helpers:64"); }
}
export function getSharedReportsForDay(day) {
  const m = db && db[getMonthKey()];
  const d = m && m.days ? m.days[day] : null;
  const sr = d && d.sharedReports && typeof d.sharedReports === "object" ? d.sharedReports : {};
  return SHARED_REPORT_TYPES.filter(t => sr[t] && sr[t].text).map(t => ({ type: t, rep: sr[t] }));
}
export function isSharedReportFresh(rep) {
  const up = Number(rep && rep.uploadedAt) || 0;
  const nowMs = (typeof getCloudNowMs === "function") ? getCloudNowMs() : Date.now();
  return up > 0 && (nowMs - up) <= SHARED_REPORT_MAX_AGE_MS;
}
export function getUnpulledSharedReports(day, slot) {
  const got = readSharedPulled(day, slot);
  return getSharedReportsForDay(day).filter(x => isSharedReportFresh(x.rep) && (Number(got[x.type]) || 0) < (Number(x.rep.uploadedAt) || 0));
}
export function fmtSharedTime(ts) {
  return vnClockOf(Number(ts) || 0).hhmm;
}
export function sharedReportsSummaryText(list) {
  return list.map(x => `${SHARED_TYPE_LABEL[x.type]} ${fmtSharedTime(x.rep.uploadedAt)}`).join(" • ");
}
export function renderSharedPullButton(dayNum, disAttr) {
  if (!isStaffCloudAccount()) return "";
  const slot = getActiveStaffSelfEditIdx(getMonthKey(), dayNum);
  if (slot < 0) return "";
  const any = getSharedReportsForDay(dayNum);
  if (!any.length) return "";
  const all = any.filter(x => isSharedReportFresh(x.rep));
  if (!all.length) {
    return `<span class="shared-pull-stale" title="Báo cáo chung đã quá 15 phút — hãy nạp file báo cáo mới">⏱ Báo cáo chung đã cũ (${escXml(sharedReportsSummaryText(any))}) — nạp báo cáo mới</span>`;
  }
  const fresh = getUnpulledSharedReports(dayNum, slot);
  const tip = all.map(x => `${SHARED_TYPE_LABEL[x.type]}: nạp lúc ${fmtSharedTime(x.rep.uploadedAt)} bởi ${x.rep.by || "?"}`).join("\n");
  return `<button type="button" class="shared-pull-btn${fresh.length ? " has-new" : ""}" ${disAttr} data-act-click="pullMySharedReports(${dayNum})" title="${escXml(tip)}">
      <span>⬇</span><span>Lấy dữ liệu chốt của tôi</span><small class="dz-sub">${escXml(sharedReportsSummaryText(all))}${fresh.length ? " • CÓ MỚI" : " • đã lấy"}</small>
    </button>`;
}

export function getUnassignedCardPoolCount(d) {
  return getCardPickItems(d).filter(it => it && it.id && it.poolOnly).length;
}
export function getUnclaimedCkDvCount(d) {
  const items = Array.isArray(d?.ckDvReport?.items) ? d.ckDvReport.items : [];
  if (!items.length) return 0;
  const idMap = buildCkItemIdMap(items);
  const claimsBy = getCkClaimantsMap(d);
  return items.filter(it => !(claimsBy[idMap.get(it)] || []).length).length;
}
export function renderManagerLatestReportsBar(dayNum, disAttr) {
  if (isStaffCloudAccount()) return "";
  const d = db?.[getMonthKey()]?.days?.[dayNum];
  if (!d || typeof d !== "object") return "";
  const sr = (d.sharedReports && typeof d.sharedReports === "object") ? d.sharedReports : {};
  const btns = [];
  const pillStyle = (bg, bd, fg) => `border:1px solid ${bd}; background:${bg}; color:${fg}; padding:4px 9px; border-radius:7px; font-weight:600;`;

  const hasCardItems = (Array.isArray(d.cardItems) && d.cardItems.length > 0) || (Array.isArray(d.cardPool) && d.cardPool.length > 0);
  const hasCardSr = !!(sr.card && sr.card.text);
  if (hasCardItems || hasCardSr) {
    const unassCard = getUnassignedCardPoolCount(d);
    const cardTs = Number(sr.card?.uploadedAt) || 0;
    const cardTime = cardTs ? ` (${fmtSharedTime(cardTs)})` : "";
    const cardMeta = hasCardSr
      ? `File Thẻ mới nhất: ${sr.card.fileName || "Báo cáo Thẻ"}${cardTs ? ` • đẩy lúc ${fmtSharedTime(cardTs)}` : ""}${sr.card.by ? ` bởi ${sr.card.by}` : ""}`
      : `Có ${getCardPickItems(d).length} khoản thẻ trong ngày`;
    const act = hasCardItems ? `openCardPickModal(${dayNum}, false)` : `managerApplyLatestSharedReport(${dayNum}, 'card')`;
    const lockAttr = (!hasCardItems && disAttr) ? disAttr : "";
    btns.push(`<button type="button" class="btn-white btn-sm" style="${pillStyle(unassCard > 0 ? "#eff6ff" : "#f8fafc", unassCard > 0 ? "#93c5fd" : "#cbd5e1", "#1d4ed8")}" ${lockAttr} data-act-click="${act}" title="${escXml(`${cardMeta}${unassCard > 0 ? ` • Còn ${unassCard} khoản chưa gán vào bảng — bấm để gán cho NV` : " — bấm để xem & gán khoản cho NV"}`)}">💳 BC Thẻ${escXml(cardTime)}${unassCard > 0 ? ` • <strong>${unassCard}</strong> chưa gán` : ""}</button>`);
  }

  const ckRep = d.ckDvReport;
  const hasCkRep = !!(ckRep && typeof ckRep === "object" && ((Array.isArray(ckRep.items) && ckRep.items.length > 0) || Number(ckRep.total) > 0));
  if (hasCkRep) {
    const unclaimedCk = getUnclaimedCkDvCount(d);
    const ckTs = Number(ckRep.uploadedAt) || 0;
    const ckTime = ckTs ? ` (${fmtSharedTime(ckTs)})` : "";
    const ckMeta = `BC CK DV mới nhất: ${ckRep.fileName || "Sao kê CK DV"}${ckTs ? ` • nạp lúc ${fmtSharedTime(ckTs)}` : ""} • ${fmt(ckRep.total || 0)}đ`;
    btns.push(`<button type="button" class="btn-white btn-sm" style="${pillStyle(unclaimedCk > 0 ? "#f5f3ff" : "#f8fafc", unclaimedCk > 0 ? "#c4b5fd" : "#cbd5e1", "#6d28d9")}" data-act-click="openCkDvDetailModal(${dayNum})" title="${escXml(`${ckMeta}${unclaimedCk > 0 ? ` • Còn ${unclaimedCk} khoản chưa NV nào nhận — bấm để gán cho NV` : " — bấm để xem & gán khoản cho NV"}`)}">🏦 BC CK DV${escXml(ckTime)}${unclaimedCk > 0 ? ` • <strong>${unclaimedCk}</strong> chưa gán` : ""}</button>`);
  }

  [["erp", "📱 BC ERP", "#0f766e", "#99f6e4", "#f0fdfa"], ["bccs", "📡 BC BCCS2", "#0369a1", "#bae6fd", "#f0f9ff"]].forEach(([type, icoLbl, fg, bd, bg]) => {
    const rep = sr[type];
    if (!rep || !rep.text) return;
    const ts = Number(rep.uploadedAt) || 0;
    const tip = `${SHARED_TYPE_LABEL[type] || type.toUpperCase()} mới nhất trong ngày: ${rep.fileName || "file báo cáo"}${ts ? ` • đẩy lúc ${fmtSharedTime(ts)}` : ""}${rep.by ? ` bởi ${rep.by}` : ""} — bấm để xem đối soát / áp cho nhân viên`;
    btns.push(`<button type="button" class="btn-white btn-sm" style="${pillStyle(bg, bd, fg)}" ${disAttr || ""} data-act-click="managerApplyLatestSharedReport(${dayNum}, '${type}')" title="${escXml(tip)}">${icoLbl}${ts ? ` (${escXml(fmtSharedTime(ts))})` : ""}</button>`);
  });

  if (!btns.length) return "";
  return `<div class="mgr-latest-reps-wrap admin-only-ui" style="display:inline-flex; gap:5px; align-items:center; flex-wrap:wrap;"><span style="font-size:12px; color:#475569; font-weight:600;">📄 BC mới nhất:</span>${btns.join("")}</div>`;
}

export function fmtCrmK(amt) {
  const v = Math.round(Number(amt) || 0);
  return v % 1000 === 0 ? `${(v / 1000).toLocaleString("vi-VN")}K` : `${fmt(v)}đ`;
}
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

export function ensureCardClaimsArr(d) {
  if (!Array.isArray(d.cardClaims) || d.cardClaims.length !== 9) d.cardClaims = Array.from({ length: 9 }, (_, s) => sanitizeCardClaimList(d.cardClaims?.[s], s));
  for (let s = 0; s < 9; s++) if (!Array.isArray(d.cardClaims[s])) d.cardClaims[s] = [];
}
export function getCardPickItems(d) {
  const items = (Array.isArray(d?.cardItems) ? d.cardItems : []).filter(it => it && it.id).map(it => ({ ...it, poolOnly: false }));
  const ids = new Set(items.map(it => it.id));
  (Array.isArray(d?.cardPool) ? d.cardPool : []).forEach(p => {
    if (!p || !p.id || ids.has(p.id)) return;
    ids.add(p.id);
    items.push({ id: p.id, key: p.key, staffIdx: Number.isInteger(Number(p.owner)) ? Number(p.owner) : -1, amount: p.amount, detail: p.detail, ownerName: p.ownerName || "", poolOnly: true });
  });
  return items;
}
export function getPendingCardClaimState(d) {
  const adjVals = {};
  const list = [];
  const items = getCardPickItems(d);
  if (!items.length || !Array.isArray(d?.cardClaims)) return { adjVals, list, byId: {} };
  const itemById = new Map();
  items.forEach(x => { if (x && x.id && !itemById.has(x.id)) itemById.set(x.id, x); });
  const byId = {};
  for (let s = 0; s < 9; s++) {
    (Array.isArray(d.cardClaims[s]) ? d.cardClaims[s] : []).forEach(c => {
      const it = itemById.get(c.id);
      if (!it || Number(it.staffIdx) === s) return;
      const holder = it.poolOnly ? -1 : Number(it.staffIdx);
      (byId[c.id] = byId[c.id] || []).push({ slot: s, from: holder, ts: Number(c.ts) || 0, id: c.id, item: it });
    });
  }
  Object.values(byId).forEach(arr => {
    arr.sort((a, b) => a.ts - b.ts || a.slot - b.slot);
    arr.forEach((c, i) => {
      c.dup = arr.length > 1;
      c.counted = i === 0;
      list.push(c);
      if (!c.counted) return;
      const amt = Math.round(Number(c.item.amount) || 0);
      const k = c.item.key;
      if (!adjVals[k]) adjVals[k] = Array(9).fill(0);
      adjVals[k][c.slot] += amt;
      if (c.from >= 0 && c.from <= 8) adjVals[k][c.from] -= amt;
    });
  });
  return { adjVals, list, byId };
}
export function getPendingCardAdjByStaff(d) {
  const out = Array(9).fill(0);
  const { adjVals } = getPendingCardClaimState(d);
  Object.keys(adjVals).forEach(k => adjVals[k].forEach((v, s) => { out[s] += v; }));
  return out;
}

export function ckItemTxKey(it) {
  const ref = String((it && it.ref) || "").trim().toUpperCase().replace(/\s+/g, "");
  const amt = Math.round(Number(it && it.amount) || 0);
  if (ref.length >= 6) return `R|${ref}|${amt}`;
  return `B|${ckItemBaseId(it || {})}`;
}
export function ckUniqByRef(arr) {
  const seen = new Set();
  return (arr || []).filter(it => { const k = ckItemTxKey(it); if (!k.startsWith("R|")) return true; if (seen.has(k)) return false; seen.add(k); return true; });
}
export function ckUniqExclByRef(arr) {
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
export function countCkDvTxDuplicates(items) {
  const seen = new Set(); let n = 0;
  (items || []).forEach(it => { const k = ckItemTxKey(it); if (!k.startsWith("R|")) return; if (seen.has(k)) n++; else seen.add(k); });
  return n;
}
export function getCkClaimantsMap(d) {
  const out = {};
  for (let s = 0; s < 9; s++) {
    const arr = Array.isArray(d?.ckClaims?.[s]) ? d.ckClaims[s] : [];
    arr.forEach(id => { (out[id] = out[id] || []).push(s); });
  }
  return out;
}
export function findCkItemById(d, id) {
  const items = Array.isArray(d?.ckDvReport?.items) ? d.ckDvReport.items : [];
  const map = buildCkItemIdMap(items);
  return items.find(it => map.get(it) === id) || null;
}
export function ensureCkClaimsArr(d) {
  if (!Array.isArray(d.ckClaims) || d.ckClaims.length !== 9) d.ckClaims = Array.from({ length: 9 }, (_, s) => sanitizeCkClaimList(d.ckClaims?.[s]));
  for (let s = 0; s < 9; s++) if (!Array.isArray(d.ckClaims[s])) d.ckClaims[s] = [];
}
export function dedupeCkDvReportItems(d) {
  const res = { removed: 0, removedAmt: 0, claimFix: 0, changedSlots: [] };
  const rep = d && d.ckDvReport;
  if (!rep || !Array.isArray(rep.items)) return res;
  const oldItems = rep.items;
  const oldIdMap = buildCkItemIdMap(oldItems);
  const keeperByKey = {}; const kept = []; const twinOf = new Map();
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
  const idRemap = {}; const amtById = {};
  oldItems.forEach(it => { const keeper = twinOf.get(it) || it; idRemap[oldIdMap.get(it)] = newIdMap.get(keeper); });
  kept.forEach(it => { amtById[newIdMap.get(it)] = Math.round(Number(it.amount) || 0); });
  if (Array.isArray(d.ckClaims)) {
    for (let s = 0; s < d.ckClaims.length; s++) {
      const arr = d.ckClaims[s];
      if (!Array.isArray(arr) || !arr.length) continue;
      const out = []; let dropAmt = 0;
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
    rep.count = Math.max(0, (parseInt(rep.count, 10) || 0) - (oldItems.length - kept.length));
    rep.total = Math.max(0, Math.round(Number(rep.total) || 0) - res.removedAmt);
  } else {
    rep.count = kept.length;
    rep.total = kept.reduce((a, it) => a + Math.round(Number(it.amount) || 0), 0);
  }
  return res;
}

export function renderBankDepositDayBadgeCore(dayNum) {
  try {
    if (isStaffCloudAccount()) return "";
    const m = db && db[getMonthKey()];
    if (!m || !sanitizeBankDeps(m.bankDeps)) return "";
    const fn = getChunkFnSync("reports", "renderBankDepositDayBadge");
    if (fn) return fn(dayNum);
    ensureChunkLoaded("reports").then(() => {
      const r = getChunkFnSync("reports", "renderBankDepositDayBadge");
      if (r) {
        const host = document.getElementById(`bankDayBadgeSlot-${dayNum}`);
        if (host) setHtml(host, r(dayNum));
      }
    }).catch(() => {});
    return `<div id="bankDayBadgeSlot-${dayNum}"></div>`;
  } catch {
    return "";
  }
}

export const HD098_QTY1_NAMES = ["phi phuc vu", "nap tien"];

export const stripXmlControlChars = (s) => String(s ?? "")
  .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\uFFFE\uFFFF]|[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g, "");
