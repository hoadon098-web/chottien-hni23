// Tách từ sync-core.js (V21.2): phần riêng từng ca NV (slot) khi đồng bộ — cắt / ghép / lọc số NV theo slot. Module thuần.
import { BM_ROWS, DAY_LOG_MAX, DV_ROWS, VALID_ALL_ROW_KEYS_SET, VALID_CARD_KEYS_SET } from "./app-constants.js";
import { buildStaffErpHashes } from "./erp-hash.js";
import { clampDenomQty, clampMoneyInt, cleanIdStr, cleanTextCap, createEmptyDay, sanitizeCardClaimList, sanitizeCardPool, sanitizeCkClaimList, sanitizeStaffConfirm } from "./data-sanitize.js";
import { ccqSumOfSlot } from "./ccq-release.js";
import { sanitizeCkDvReportObj } from "./ckdv-sanitize.js";
import { reconcileOverlaySlotCkClaims } from "./ckdv-merge.js";
import { extractDayForCloud, extractDayPublicForCloud, sanitizeSharedReports } from "./sync-core.js";
import { dropDaySplit } from "./day-split.js";

/** @param {unknown} v @returns {Set<number>} */
export function toSlotSet(v) {
  return new Set((v instanceof Set ? Array.from(v) : (Array.isArray(v) ? v : [v])).map(Number).filter(x => Number.isInteger(x) && x >= 0 && x <= 8));
}
/** @param {unknown} dayRaw @param {number | string} slot @returns {Record<string, any> | null} */
export function extractStaffSlotSlice(dayRaw, slot) {
  const s = Number(slot);
  if (!Number.isInteger(s) || s < 0 || s > 8) return null;
  const d = extractDayForCloud(dayRaw);
  /** @type {Record<string, number>} */
  const vals = {};
  [...BM_ROWS, ...DV_ROWS].forEach(r => {
    const v = clampMoneyInt(d.vals?.[r.key]?.[s]);
    if (v !== 0) vals[r.key] = v;
  });
  /** @type {Record<string, unknown>} */
  const calcLog = {};
  const reSlot = new RegExp(`-${s}$`);
  Object.keys(d.calcLog || {}).forEach(lk => {
    if (reSlot.test(lk)) calcLog[lk] = d.calcLog[lk];
  });
  const ccqApplied = (d.bccsCcqItems || [])
    .filter(it => it && it.status === "applied" && Number(it.assignedStaffIdx) === s && it.id && clampMoneyInt(it.amount) !== 0)
    .map(it => ({ id: it.id, amount: clampMoneyInt(it.amount) }));
  return {
    slot: s,
    vals,
    staffDenoms: Array.isArray(d.staffDenoms[s]) ? d.staffDenoms[s].slice(0, 9) : Array(9).fill(0),
    staffNote: cleanTextCap(d.staffNotes[s] || "", 1500),
    staffShift: d.staffShifts[s] === "ca1" ? "ca1" : "ca2",
    staffConfirm: d.staffConfirms[s] || null,
    ckClaims: Array.isArray(d.ckClaims[s]) ? d.ckClaims[s] : [],
    cardClaims: Array.isArray(d.cardClaims[s]) ? d.cardClaims[s] : [],
    cardItems: (d.cardItems || []).filter(it => Number(it.staffIdx) === s),
    ...(ccqApplied.length ? { ccqApplied } : {}),
    calcLog,
    dayLog: (d.dayLog || []).slice(-10)
  };
}
/** @param {number | string} slot @param {unknown} sliceRaw @returns {HniDay} */
export function buildDayWithSingleSlotSlice(slot, sliceRaw) {
  const s = Number(slot);
  const d = extractDayForCloud(createEmptyDay());
  if (!Number.isInteger(s) || s < 0 || s > 8 || !sliceRaw || typeof sliceRaw !== "object") return d;
  const ov = applyStaffSlotOverlayToDay(d, s, { payload: JSON.stringify(sliceRaw), updatedAt: 1000 });
  ov.day.bccsCcqItems = []; // chỉ có một cột, không có danh sách khoản của ngày
  return ov.day;
}
/** @param {unknown} dayRaw @param {number | string} slot @param {any} slotNode @returns {{ day: HniDay, applied: boolean, updatedAt: number, ccqAdjusted: boolean, ckAdjusted: boolean }} */
export function applyStaffSlotOverlayToDay(dayRaw, slot, slotNode) {
  const s = Number(slot);
  const day = extractDayForCloud(dayRaw);
  if (!Number.isInteger(s) || s < 0 || s > 8 || !slotNode || typeof slotNode.payload !== "string") {
    return { day, applied: false, updatedAt: 0, ccqAdjusted: false, ckAdjusted: false };
  }
  if (day.locked) return { day, applied: false, updatedAt: 0, ccqAdjusted: false, ckAdjusted: false };
  const nodeTs = Math.max(1, Math.round(Number(slotNode.updatedAt) || 0));
  const mergedTs = Math.max(0, Math.round(Number(day.slotMergedAt?.[String(s)]) || 0));
  if (nodeTs <= mergedTs) return { day, applied: false, updatedAt: nodeTs, ccqAdjusted: false, ckAdjusted: false };
  let parsed;
  try { parsed = JSON.parse(slotNode.payload); } catch { return { day, applied: false, updatedAt: 0, ccqAdjusted: false, ckAdjusted: false }; }
  if (!parsed || typeof parsed !== "object") return { day, applied: false, updatedAt: 0, ccqAdjusted: false, ckAdjusted: false };

  const beforeStr = JSON.stringify(day);
  let valsOrDenomsChanged = false;
  let ccqAdjusted = false;
  /** @type {Record<string, number>} */
  const prevSlotVals = {};
  [...BM_ROWS, ...DV_ROWS].forEach(r => {
    prevSlotVals[r.key] = day.vals[r.key][s];
    day.vals[r.key][s] = clampMoneyInt(parsed.vals?.[r.key]);
  });
  // V28.4: tách tiền CCQ khỏi số NV gửi rồi cộng lại theo danh sách của ngày. Khoản đang chờ mà NV vừa nhận thì ghi luôn tên NV;
  // khoản Quản lý vừa giao mà NV chưa biết thì giữ cả khoản lẫn tiền.
  /** @type {HniCcqItem[]} */
  const claimed = Array.isArray(parsed.ccqApplied) ? parsed.ccqApplied.filter((/** @type {HniCcqItem} */ c) => c && c.id) : [];
  const claimedIds = new Set(claimed.map((c) => c.id)), dayIds = new Set((day.bccsCcqItems || []).map((x) => x.id));
  const nextCcq = (day.bccsCcqItems || []).map((x) => {
    if (!claimedIds.has(x.id) || (x.status === "applied" && x.assignedStaffIdx === s)) return x;
    if (x.status === "pending") return { ...x, status: "applied", applied: true, assignedStaffIdx: s };
    ccqAdjusted = true;
    return x;
  });
  claimed.filter((c) => !dayIds.has(c.id)).forEach((c) => nextCcq.push({ id: c.id, label: "", amount: clampMoneyInt(c.amount), hintStaffIdx: s, assignedStaffIdx: s, status: "applied", applied: true }));
  day.vals.dv098[s] = clampMoneyInt(day.vals.dv098[s] - claimed.reduce((sum, c) => sum + clampMoneyInt(c.amount), 0));
  day.bccsCcqItems = extractDayForCloud({ bccsCcqItems: nextCcq }).bccsCcqItems;
  day.vals.dv098[s] = clampMoneyInt(day.vals.dv098[s] + ccqSumOfSlot(day, s));
  for (let dIdx = 0; dIdx < 9; dIdx++) {
    const nd = clampDenomQty(parsed.staffDenoms?.[dIdx]);
    if (day.staffDenoms[s][dIdx] !== nd) {
      day.staffDenoms[s][dIdx] = nd;
      valsOrDenomsChanged = true;
    }
  }
  day.staffNotes[s] = cleanTextCap(parsed.staffNote || "", 1500);
  day.staffShifts[s] = parsed.staffShift === "ca1" ? "ca1" : "ca2";
  day.staffConfirms[s] = sanitizeStaffConfirm(parsed.staffConfirm);
  day.ckClaims[s] = sanitizeCkClaimList(parsed.ckClaims);
  const ckAdjusted = reconcileOverlaySlotCkClaims(day, s);
  if (ckAdjusted) valsOrDenomsChanged = true;
  const nextCardClaims = sanitizeCardClaimList(parsed.cardClaims, s);
  if (JSON.stringify(day.cardClaims[s] || []) !== JSON.stringify(nextCardClaims)) {
    valsOrDenomsChanged = true;
  }
  day.cardClaims[s] = nextCardClaims;

  const otherCards = (day.cardItems || []).filter(it => Number(it.staffIdx) !== s);
  const otherCardIds = new Set(otherCards.map(it => it && it.id ? String(it.id).trim() : "").filter(Boolean));
  const incomingCards = reconcileIncomingSlotCards(parsed.cardItems, otherCardIds, s, day.vals);
  day.cardItems = otherCards.concat(incomingCards);
  if ([...BM_ROWS, ...DV_ROWS].some(r => day.vals[r.key][s] !== prevSlotVals[r.key])) {
    valsOrDenomsChanged = true;
  }
  if (valsOrDenomsChanged) {
    dropDaySplit(day);
  }

  const reSlot = new RegExp(`-${s}$`);
  Object.keys(day.calcLog || {}).forEach(lk => { if (reSlot.test(lk)) delete day.calcLog[lk]; });
  if (parsed.calcLog && typeof parsed.calcLog === "object") {
    Object.keys(parsed.calcLog).forEach(lk => {
      const mLk = String(lk).match(/^([a-z0-9_]+)-([0-8])$/);
      if (!mLk || Number(mLk[2]) !== s || !VALID_ALL_ROW_KEYS_SET.has(mLk[1])) return;
      if (Array.isArray(parsed.calcLog[lk]) && parsed.calcLog[lk].length) {
        day.calcLog[lk] = parsed.calcLog[lk].slice(-8).map((e) => ({
          time: cleanTextCap(e?.time || "", 20),
          expr: cleanTextCap(e?.expr || "", 80),
          result: clampMoneyInt(e?.result)
        }));
      }
    });
  }

  if (Array.isArray(parsed.dayLog) && parsed.dayLog.length) {
    const seenLog = new Set();
    /** @type {any[]} */
    const allLogs = [];
    [...(day.dayLog || []), ...parsed.dayLog].forEach(it => {
      if (!it || !it.msg) return;
      const ts = Number.isFinite(Number(it.ts)) ? Math.round(Number(it.ts)) : 0;
      const who = cleanTextCap(it.who || "", 60);
      const msg = cleanTextCap(it.msg || "", 240);
      const sig = `${Math.floor(ts / 1000)}|${who}|${msg}`;
      if (seenLog.has(sig)) return;
      seenLog.add(sig);
      allLogs.push({ ts, time: cleanTextCap(it.time || "", 20), who, msg });
    });
    allLogs.sort((a, b) => a.ts - b.ts);
    day.dayLog = allLogs.slice(-DAY_LOG_MAX);
  }
  if (!day.slotMergedAt) day.slotMergedAt = {};
  day.slotMergedAt[String(s)] = nodeTs;
  return { day, applied: JSON.stringify(day) !== beforeStr || nodeTs > mergedTs, updatedAt: nodeTs, ccqAdjusted, ckAdjusted };
}
/** @param {unknown} dayRaw @returns {{ ckDvReport: unknown, sharedReports: Record<string, unknown>, cardPool: unknown[], bccsCcqItems: unknown[] }} */
export function extractSharedDaySlice(dayRaw) {
  const d = extractDayForCloud(dayRaw);
  return {
    ckDvReport: d.ckDvReport || null,
    sharedReports: d.sharedReports || {},
    cardPool: Array.isArray(d.cardPool) ? d.cardPool : [],
    bccsCcqItems: Array.isArray(d.bccsCcqItems) ? d.bccsCcqItems : []
  };
}
// V25.0: "ckTaken" = khoản CK DV từng NV đã nhận, NV ghi kèm vào dayShared để máy NV khác thấy ngay cả khi chưa có máy
// Quản lý nào mở (dayPublic chỉ do máy Quản lý ghi). Chỉ có trong bản NV ghi; ngày (HniDay) không có trường này.
/** @param {unknown} raw @returns {Record<string, string[]> | null} */
export function sanitizeCkTaken(raw) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const src = /** @type {Record<string, unknown>} */ (raw);
  /** @type {Record<string, string[]>} */
  const out = {};
  for (let s = 0; s <= 8; s++) if (Array.isArray(src[s])) out[s] = sanitizeCkClaimList(src[s]);
  return Object.keys(out).length ? out : null;
}
/** @param {unknown} dayRaw @param {unknown} slots @returns {Record<string, string[]>} */
export function pickCkTaken(dayRaw, slots) {
  const claims = /** @type {HniDay | null} */ (dayRaw)?.ckClaims;
  /** @type {Record<string, string[]>} */
  const out = {};
  Array.from(toSlotSet(slots)).sort().forEach(s => { out[s] = sanitizeCkClaimList(claims?.[s]); });
  return out;
}
// Phần dùng chung không kể "ckTaken", để so với lát cắt lấy từ ngày trên máy.
/** @param {string | undefined} payload @returns {string | undefined} */
export function sharedPayloadBody(payload) {
  if (typeof payload !== "string" || !payload.includes('"ckTaken"')) return payload;
  try {
    const o = JSON.parse(payload);
    delete o.ckTaken;
    return JSON.stringify(o);
  } catch { return payload; }
}
/** @param {any} raw @returns {{ ckDvReport: any, sharedReports: Record<string, any>, cardPool: any[], bccsCcqItems: any[], ckTaken?: Record<string, string[]> }} */
export function normalizeSharedDaySlice(raw) {
  const d = extractDayForCloud({
    ckDvReport: raw?.ckDvReport,
    sharedReports: raw?.sharedReports,
    cardPool: raw?.cardPool,
    bccsCcqItems: raw?.bccsCcqItems
  });
  const taken = sanitizeCkTaken(raw?.ckTaken);
  return taken ? { ...extractSharedDaySlice(d), ckTaken: taken } : extractSharedDaySlice(d);
}
/** @param {unknown} dayObj @param {number | string} s @returns {boolean} */
export function hasStaffSlotContent(dayObj, s) {
  const sl = extractStaffSlotSlice(dayObj, s);
  if (!sl) return false;
  return Object.keys(sl.vals || {}).length > 0
    || (Array.isArray(sl.staffDenoms) && sl.staffDenoms.some((/** @type {unknown} */ x) => (Number(x) || 0) !== 0))
    || !!(sl.staffConfirm && sl.staffConfirm.ts)
    || String(sl.staffNote || "").trim() !== ""
    || (Array.isArray(sl.ckClaims) && sl.ckClaims.length > 0)
    || (Array.isArray(sl.cardClaims) && sl.cardClaims.length > 0)
    || (Array.isArray(sl.cardItems) && sl.cardItems.length > 0);
}
/** @param {any} rawSlice @param {number | string} slot @returns {Record<string, unknown> | null} */
export function normalizeStaffSlotOwnedFields(rawSlice, slot) {
  const s = Number(slot);
  /** @type {Record<string, unknown> | null} */
  const norm = extractStaffSlotSlice(buildDayWithSingleSlotSlice(s, rawSlice), s);
  if (!norm) return null; // ô NV không hợp lệ
  if (Array.isArray(rawSlice?.ccqApplied) && rawSlice.ccqApplied.length) {
    const ccq = rawSlice.ccqApplied
      .filter((/** @type {HniCcqItem} */ c) => c && c.id && clampMoneyInt(c.amount) !== 0)
      .map((/** @type {HniCcqItem} */ c) => ({ id: String(c.id), amount: clampMoneyInt(c.amount) }));
    if (ccq.length) norm.ccqApplied = ccq;
  }
  delete norm.dayLog;
  return norm;
}
/** @param {unknown} a @param {unknown} b @param {number | string} slot @returns {boolean} */
export function isSameStaffSlotOwnedFields(a, b, slot) {
  return JSON.stringify(normalizeStaffSlotOwnedFields(a, slot)) === JSON.stringify(normalizeStaffSlotOwnedFields(b, slot));
}
/** @param {unknown} dayRaw @param {unknown} allowedSlot @returns {HniDay} */
export function scrubDayForStaffRole(dayRaw, allowedSlot) {
  const keepSet = toSlotSet(allowedSlot);
  const d = extractDayForCloud(dayRaw);
  for (let s = 0; s <= 8; s++) {
    if (keepSet.has(s)) continue;
    [...BM_ROWS, ...DV_ROWS].forEach(r => { if (d.vals[r.key]) d.vals[r.key][s] = 0; });
    if (d.staffDenoms[s]) d.staffDenoms[s] = Array(9).fill(0);
    if (d.staffNotes) d.staffNotes[s] = "";
    if (d.staffConfirms) d.staffConfirms[s] = null;
    const reSlot = new RegExp(`-${s}$`);
    Object.keys(d.calcLog || {}).forEach(lk => { if (reSlot.test(lk)) delete d.calcLog[lk]; });
  }
  dropDaySplit(d);
  d.nopN1_ERP = 0;
  d.nopN1_DV = 0;
  delete d.nopDay_ERP;
  delete d.nopDay_DV;
  d.debtOverride = { n1_erp: null, n1_dv: null, n2_erp: null, n2_dv: null };
  d.note = "";
  d.mgrReceipt = null;
  d.hd098 = null;
  if (d.dayStaffOverrides && typeof d.dayStaffOverrides === "object") {
    Object.keys(d.dayStaffOverrides).forEach(sk => {
      const ov = d.dayStaffOverrides[sk];
      if (!ov || typeof ov !== "object") return;
      ov.erpHashes = buildStaffErpHashes(ov.erpCode || "", ov.erpHashes);
      ov.erpCode = "";
    });
  }
  return d;
}
/** @param {any} pubRaw @param {HniDay} slotRaw @param {number | string} allowedSlot @returns {HniDay} */
export function buildDayFromPublicAndSlotProjection(pubRaw, slotRaw, allowedSlot) {
  const d = extractDayForCloud(createEmptyDay());
  const pub = (pubRaw && typeof pubRaw === "object") ? pubRaw : {};
  d.locked = !!pub.locked;
  d.satSubmit = (pub.satSubmit === "Có" || pub.satSubmit === "Không") ? pub.satSubmit : "";
  if (pub.shiftTimes && typeof pub.shiftTimes === "object") {
    d.shiftTimes = { ca1: cleanTextCap(pub.shiftTimes.ca1 || "15:00", 20), ca2: cleanTextCap(pub.shiftTimes.ca2 || "22:00", 20) };
  }
  if (Array.isArray(pub.staffShifts)) {
    for (let s = 0; s <= 8; s++) d.staffShifts[s] = pub.staffShifts[s] === "ca1" ? "ca1" : "ca2";
  }
  d.dayStaffOverrides = extractDayPublicForCloud({ dayStaffOverrides: pub.dayStaffOverrides || {} }).dayStaffOverrides;
  d.slotMergedAt = (pub.slotMergedAt && typeof pub.slotMergedAt === "object" && !Array.isArray(pub.slotMergedAt)) ? pub.slotMergedAt : {};
  d.sharedMergedAt = Math.max(0, Math.round(Number(pub.sharedMergedAt) || 0));
  d.sharedReports = sanitizeSharedReports(pub.sharedReports);
  d.ckDvReport = sanitizeCkDvReportObj(pub.ckDvReport);
  d.ckClaims = Array.from({ length: 9 }, (_, s) => sanitizeCkClaimList(pub.ckClaims?.[s]));
  d.cardPool = sanitizeCardPool(pub.cardPool);
  d.cardItems = extractDayForCloud({ cardItems: pub.cardItems || [] }).cardItems;
  d.cardClaims = Array.from({ length: 9 }, (_, s) => sanitizeCardClaimList(pub.cardClaims?.[s], s));
  d.bccsCcqItems = extractDayForCloud({ bccsCcqItems: pub.bccsCcqItems || [] }).bccsCcqItems;

  const s = Number(allowedSlot);
  if (Number.isInteger(s) && s >= 0 && s <= 8 && slotRaw && typeof slotRaw === "object") {
    [...BM_ROWS, ...DV_ROWS].forEach(r => { d.vals[r.key][s] = clampMoneyInt(slotRaw.vals?.[r.key]); });
    // dayPublic và daySlots tới không cùng lúc: số gốc theo cột, khoản CCQ theo danh sách chung
    const slotCcq = (Array.isArray(slotRaw.ccqApplied) ? slotRaw.ccqApplied : []).reduce((/** @type {number} */ sum, /** @type {HniCcqItem} */ c) => sum + clampMoneyInt(c?.amount), 0);
    d.vals.dv098[s] = clampMoneyInt(d.vals.dv098[s] - slotCcq + ccqSumOfSlot(d, s));
    for (let di = 0; di < 9; di++) d.staffDenoms[s][di] = clampDenomQty(slotRaw.staffDenoms?.[di]);
    d.staffNotes[s] = cleanTextCap(slotRaw.staffNote || "", 1500);
    if (slotRaw.staffShift === "ca1" || slotRaw.staffShift === "ca2") d.staffShifts[s] = slotRaw.staffShift;
    d.staffConfirms[s] = sanitizeStaffConfirm(slotRaw.staffConfirm);
    if (Array.isArray(slotRaw.ckClaims)) d.ckClaims[s] = sanitizeCkClaimList(slotRaw.ckClaims);
    if (Array.isArray(slotRaw.cardClaims)) d.cardClaims[s] = sanitizeCardClaimList(slotRaw.cardClaims, s);
    if (Object.prototype.hasOwnProperty.call(slotRaw, "cardItems") && Array.isArray(slotRaw.cardItems)) {
      const others = d.cardItems.filter(it => Number(it.staffIdx) !== s);
      const otherIds = new Set(others.map(it => it && it.id ? String(it.id).trim() : "").filter(Boolean));
      const mine = reconcileIncomingSlotCards(slotRaw.cardItems, otherIds, s, d.vals);
      d.cardItems = others.concat(mine);
    }
    if (slotRaw.calcLog && typeof slotRaw.calcLog === "object") {
      Object.keys(slotRaw.calcLog).forEach(lk => {
        const mLk = String(lk).match(/^([a-z0-9_]+)-([0-8])$/);
        if (mLk && Number(mLk[2]) === s && VALID_ALL_ROW_KEYS_SET.has(mLk[1]) && Array.isArray(slotRaw.calcLog[lk])) {
          d.calcLog[lk] = slotRaw.calcLog[lk].slice(-8);
        }
      });
    }
  }
  return extractDayForCloud(d);
}
/**
 * @param {unknown[]} rawCards
 * @param {Set<string>} otherCardIds
 * @param {number} slot
 * @param {Record<string, number[]>} valsMap
 * @returns {{ id: string, key: string, staffIdx: number, amount: number, detail: string }[]}
 */
export function reconcileIncomingSlotCards(rawCards, otherCardIds, slot, valsMap) {
  /** @type {{ id: string, key: string, staffIdx: number, amount: number, detail: string }[]} */
  const kept = [];
  const seen = new Set();
  /** @type {Record<string, { drop: number, keptSum: number, hasNeg: boolean }>} */
  const stats = {};
  (Array.isArray(rawCards) ? rawCards : []).forEach((/** @type {any} */ it) => {
    if (!it || typeof it !== "object") return;
    const k = String(it.key || "");
    if (!VALID_CARD_KEYS_SET.has(k)) return;
    const id = cleanIdStr(it.id, 64);
    if (id && seen.has(id)) return;
    if (id) seen.add(id);
    const amt = clampMoneyInt(it.amount);
    if (!stats[k]) stats[k] = { drop: 0, keptSum: 0, hasNeg: false };
    if (amt < 0) stats[k].hasNeg = true;
    if (id && otherCardIds.has(id)) { stats[k].drop += amt; return; }
    stats[k].keptSum += amt;
    kept.push({ id, key: k, staffIdx: slot, amount: amt, detail: cleanTextCap(it.detail || "", 220) });
  });
  Object.keys(stats).forEach(k => {
    const st = stats[k];
    if (st.drop === 0 || !Array.isArray(valsMap?.[k])) return;
    const curV = Number(valsMap[k][slot]) || 0;
    if (!(curV === 0 && !st.hasNeg && st.keptSum === 0)) valsMap[k][slot] = clampMoneyInt(curV - st.drop);
  });
  return kept;
}
