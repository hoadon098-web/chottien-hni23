// Tiện ích nhẹ của nhóm báo cáo nằm ở Core để màn hình chính, tính toán ngày và đồng bộ Cloud
// không cần tải sớm chunk-reports.js (~400KB).
import { getMonthKey } from "../core/01-core-dialogs-state.js";
import { ensureChunkLoaded, getChunkFnSync } from "../core/chunk-loader.js";
import { lsSetStrict, swallow } from "../core/diag.js";
import { setHtml } from "../core/safe-html.js";
import { isStaffCloudAccount } from "../core/session-role.js";
import { escXml } from "../core/ui-toast.js";
import { sanitizeBankDeps, sanitizeCardClaimList, sanitizeCkClaimList } from "../pure/data-sanitize.js";
import { fmt, vnClockOf } from "../pure/format-vn.js";
import { currentMonth, currentYear, db } from "../state/core.js";
import { getCardPickItems } from "../pure/card-claims.js";
import { ckItemTxKey, getUnclaimedCkDvCount, getUnassignedCardPoolCount, getHd098Store, sharedPullKey, readSharedPulled } from "../core/report-queries.js";



/** @param {number} dayNum */
export function hd098DayTag(dayNum) {
  return `${String(dayNum).padStart(2, "0")}.${String(currentMonth).padStart(2, "0")}.${currentYear}`;
}

/** @param {number} dayNum */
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

/** @type {Record<string, string>} */
export const SHARED_TYPE_LABEL = { erp: "ERP", bccs: "BCCS2", card: "Thẻ" };
/** @param {number} day @param {number} slot @param {string} type @param {HniSharedReport} rep */
export function markSharedReportPulled(day, slot, type, rep) {
  try { const o = readSharedPulled(day, slot); o[type] = Number(rep && rep.uploadedAt) || 0; lsSetStrict(sharedPullKey(day, slot), JSON.stringify(o)); } catch (e) { swallow(e, "00-reports-core-helpers:64"); }
}
/** @param {number} ts */
export function fmtSharedTime(ts) {
  return vnClockOf(Number(ts) || 0).hhmm;
}
/** @param {{ type: string; rep: any }[]} list */
export function sharedReportsSummaryText(list) {
  return list.map(x => `${SHARED_TYPE_LABEL[x.type]} ${fmtSharedTime(x.rep.uploadedAt)}`).join(" • ");
}

/** @param {number} dayNum @param {string} disAttr */
export function renderManagerLatestReportsBar(dayNum, disAttr) {
  if (isStaffCloudAccount()) return "";
  const d = db?.[getMonthKey()]?.days?.[dayNum];
  if (!d || typeof d !== "object") return "";
  const sr = (d.sharedReports && typeof d.sharedReports === "object") ? d.sharedReports : {};
  const btns = [];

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
    btns.push(`<button type="button" class="btn-white btn-sm rep-pill is-card${unassCard > 0 ? " has-todo" : ""}" ${lockAttr} data-act-click="${act}" title="${escXml(`${cardMeta}${unassCard > 0 ? ` • Còn ${unassCard} khoản chưa gán vào bảng — bấm để gán cho NV` : " — bấm để xem & gán khoản cho NV"}`)}">💳 BC Thẻ${escXml(cardTime)}${unassCard > 0 ? ` • <strong>${unassCard}</strong> chưa gán` : ""}</button>`);
  }

  const ckRep = d.ckDvReport;
  const hasCkRep = !!(ckRep && typeof ckRep === "object" && ((Array.isArray(ckRep.items) && ckRep.items.length > 0) || Number(ckRep.total) > 0));
  if (hasCkRep) {
    const unclaimedCk = getUnclaimedCkDvCount(d);
    const ckTs = Number(ckRep.uploadedAt) || 0;
    const ckTime = ckTs ? ` (${fmtSharedTime(ckTs)})` : "";
    const ckMeta = `BC CK DV mới nhất: ${ckRep.fileName || "Sao kê CK DV"}${ckTs ? ` • nạp lúc ${fmtSharedTime(ckTs)}` : ""} • ${fmt(ckRep.total || 0)}đ`;
    btns.push(`<button type="button" class="btn-white btn-sm rep-pill is-ckdv${unclaimedCk > 0 ? " has-todo" : ""}" data-act-click="openCkDvDetailModal(${dayNum})" title="${escXml(`${ckMeta}${unclaimedCk > 0 ? ` • Còn ${unclaimedCk} khoản chưa NV nào nhận — bấm để gán cho NV` : " — bấm để xem & gán khoản cho NV"}`)}">🏦 BC CK DV${escXml(ckTime)}${unclaimedCk > 0 ? ` • <strong>${unclaimedCk}</strong> chưa gán` : ""}</button>`);
  }

  [["erp", "📱 BC ERP"], ["bccs", "📡 BC BCCS2"]].forEach(([type, icoLbl]) => {
    const rep = sr[type];
    if (!rep || !rep.text) return;
    const ts = Number(rep.uploadedAt) || 0;
    const tip = `${SHARED_TYPE_LABEL[type] || type.toUpperCase()} mới nhất trong ngày: ${rep.fileName || "file báo cáo"}${ts ? ` • đẩy lúc ${fmtSharedTime(ts)}` : ""}${rep.by ? ` bởi ${rep.by}` : ""} — bấm để xem đối soát / áp cho nhân viên`;
    btns.push(`<button type="button" class="btn-white btn-sm rep-pill is-${type}" ${disAttr || ""} data-act-click="managerApplyLatestSharedReport(${dayNum}, '${type}')" title="${escXml(tip)}">${icoLbl}${ts ? ` (${escXml(fmtSharedTime(ts))})` : ""}</button>`);
  });

  if (!btns.length) return "";
  return `<div class="mgr-latest-reps-wrap admin-only-ui u-d-inline-flex_g-5px_ai-c-cea9"><span class="u-fs-12px_c-475569_fw-600">📄 BC mới nhất:</span>${btns.join("")}</div>`;
}


/** @param {HniDay} d */
export function ensureCardClaimsArr(d) {
  if (!Array.isArray(d.cardClaims) || d.cardClaims.length !== 9) d.cardClaims = Array.from({ length: 9 }, (_, s) => sanitizeCardClaimList(d.cardClaims?.[s], s));
  for (let s = 0; s < 9; s++) if (!Array.isArray(d.cardClaims[s])) d.cardClaims[s] = [];
}

/** @param {HniBankTxn[]} arr */
export function ckUniqByRef(arr) {
  const seen = new Set();
  return (arr || []).filter(it => { const k = ckItemTxKey(it); if (!k.startsWith("R|")) return true; if (seen.has(k)) return false; seen.add(k); return true; });
}
/** @param {HniDay} d */
export function ensureCkClaimsArr(d) {
  if (!Array.isArray(d.ckClaims) || d.ckClaims.length !== 9) d.ckClaims = Array.from({ length: 9 }, (_, s) => sanitizeCkClaimList(d.ckClaims?.[s]));
  for (let s = 0; s < 9; s++) if (!Array.isArray(d.ckClaims[s])) d.ckClaims[s] = [];
}

/** @param {number} dayNum */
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


