// V18.3: so sánh ô tiền giữa các bản của 1 ngày — dùng cho
//   (1) phát hiện XUNG ĐỘT THẬT khi gộp 3 chiều (máy này và máy khác cùng sửa 1 ô, ra 2 số khác nhau),
//   (2) màn hình so sánh "Bản của bạn" ↔ "Bản trên Cloud",
//   (3) lịch sử sửa từng ngày (ai đổi ô nào, từ bao nhiêu thành bao nhiêu).
// Module thuần: chỉ tính trên dữ liệu được truyền vào, không chạm Firebase / giao diện / localStorage.
import { BM_ROWS, DENOMS, DV_ROWS, VALID_CARD_KEYS_SET } from "./app-constants.js";
import { clampMoneyInt, parseCkDvPTx, sanitizeCkClaimList } from "./data-sanitize.js";
import { buildCkItemIdMap, buildCkTargetInfo, ckItemBaseId, hasActiveUnprunedCkDvItems, mapCkClaimsToTarget } from "./ckdv-merge.js";
import { extractDayForCloud } from "./sync-core.js";
import { extractStaffSlotSlice, normalizeStaffSlotOwnedFields } from "./sync-slot-projection.js";

const MONEY_ROWS = [...BM_ROWS, ...DV_ROWS];
const ROW_LABEL = new Map(MONEY_ROWS.map(r => [r.key, r.label]));
const SLOTS = 9;

/** @param {unknown} v @returns {number} */
const numOf = (v) => {
  const n = Number(v);
  return Number.isFinite(n) ? n : 0;
};

// Duyệt mọi ô tiền / ô mệnh giá của 1 ngày đã chuẩn hóa. Mỗi ô có mã ngắn để lưu gọn lên Cloud:
//   { t: "v", k: <hạng mục>, s: <cột NV> }   ô tiền Bảng I
//   { t: "d", s: <cột NV>, i: <chỉ số mệnh giá> }  số tờ mệnh giá
//   { t: "lock" }  trạng thái khóa sổ
/** @param {(c: HniDayCell) => void} fn */
function forEachCell(fn) {
  for (const r of MONEY_ROWS) for (let s = 0; s < SLOTS; s++) fn({ t: "v", k: r.key, s });
  for (let s = 0; s < SLOTS; s++) for (let i = 0; i < DENOMS.length; i++) fn({ t: "d", s, i });
  fn({ t: "lock" });
}

/** @param {any} day @param {HniDayCell | null | undefined} c @returns {number} */
export function readDayCell(day, c) {
  if (!day || !c) return 0;
  if (c.t === "v") return numOf(day.vals?.[c.k]?.[c.s]);
  if (c.t === "d") return numOf(day.staffDenoms?.[c.s]?.[c.i]);
  if (c.t === "lock") return day.locked ? 1 : 0;
  return 0;
}

// Ghi 1 ô vào ngày (đổi trực tiếp object truyền vào). Trả về true nếu ô hợp lệ và đã ghi.
/** @param {any} day @param {HniDayCell | null | undefined} c @param {unknown} value @returns {boolean} */
export function writeDayCell(day, c, value) {
  if (!day || !c) return false;
  const v = numOf(value);
  if (c.t === "v") {
    if (!ROW_LABEL.has(c.k) || !Number.isInteger(c.s) || c.s < 0 || c.s >= SLOTS) return false;
    if (!day.vals || typeof day.vals !== "object") day.vals = {};
    if (!Array.isArray(day.vals[c.k])) day.vals[c.k] = Array(SLOTS).fill(0);
    day.vals[c.k][c.s] = v;
    return true;
  }
  if (c.t === "d") {
    if (!Number.isInteger(c.s) || c.s < 0 || c.s >= SLOTS || !Number.isInteger(c.i) || c.i < 0 || c.i >= DENOMS.length) return false;
    if (!Array.isArray(day.staffDenoms)) day.staffDenoms = Array.from({ length: SLOTS }, () => Array(DENOMS.length).fill(0));
    if (!Array.isArray(day.staffDenoms[c.s])) day.staffDenoms[c.s] = Array(DENOMS.length).fill(0);
    day.staffDenoms[c.s][c.i] = Math.max(0, Math.round(v));
    return true;
  }
  return false;
}

/** @param {HniDayCell} c @returns {string} */
const cellKeyOf = (c) => c.t === "v" ? `v:${c.k}:${c.s}` : (c.t === "d" ? `d:${c.s}:${c.i}` : "lock");

// Các ô khác nhau giữa 2 bản (a → b). slotsOpt: chỉ xét các cột NV này (NV chỉ ghi cột của mình).
/** @param {unknown} aRaw @param {unknown} bRaw @param {unknown} [slotsOpt] @returns {HniDayCell[]} */
export function diffDayCells(aRaw, bRaw, slotsOpt) {
  const a = extractDayForCloud(aRaw);
  const b = extractDayForCloud(bRaw);
  const only = Array.isArray(slotsOpt) ? new Set(slotsOpt.map(Number)) : null;
  /** @type {HniDayCell[]} */
  const out = [];
  forEachCell(c => {
    if (only && c.t !== "lock" && !only.has(c.s)) return;
    if (only && c.t === "lock") return;
    const from = readDayCell(a, c), to = readDayCell(b, c);
    if (from !== to) out.push({ ...c, from, to });
  });
  return out;
}

// Xung đột THẬT: cả máy này (local) lẫn máy khác (remote) cùng đổi 1 ô so với bản gốc (base) và ra 2 số khác nhau.
// Bản gộp giữ số của máy này -> cần báo người dùng để họ chọn lại nếu số của máy kia mới đúng.
/** @param {unknown} baseRaw @param {unknown} localRaw @param {unknown} remoteRaw @param {unknown} [slotsOpt] @returns {HniDayCell[]} */
export function findDayCellConflicts(baseRaw, localRaw, remoteRaw, slotsOpt) {
  const base = extractDayForCloud(baseRaw);
  const local = extractDayForCloud(localRaw);
  const remote = extractDayForCloud(remoteRaw);
  const only = Array.isArray(slotsOpt) ? new Set(slotsOpt.map(Number)) : null;
  /** @type {HniDayCell[]} */
  const out = [];
  forEachCell(c => {
    if (c.t === "lock") return;
    if (only && !only.has(c.s)) return;
    const b = readDayCell(base, c), l = readDayCell(local, c), r = readDayCell(remote, c);
    if (l !== b && r !== b && l !== r) out.push({ ...c, mine: l, cloud: r });
  });
  return out;
}

// Tên dễ đọc của 1 ô: "ERP (Bán máy) • NV2", "Tờ 500.000 • NV2", "Khóa sổ".
/** @param {HniDayCell | null | undefined} c @param {unknown} [staffNames] @returns {string} */
export function describeDayCell(c, staffNames) {
  if (!c) return "";
  if (c.t === "lock") return "Khóa sổ";
  const who = (Array.isArray(staffNames) && staffNames[c.s]) ? String(staffNames[c.s]) : `NV${Number(c.s) + 1}`;
  if (c.t === "v") return `${ROW_LABEL.get(c.k) || c.k} • ${who}`;
  if (c.t === "d") return `Tờ ${Number(DENOMS[c.i] || 0).toLocaleString("vi-VN")} • ${who}`;
  return "";
}

/** @param {HniDayCell | null | undefined} c @param {unknown} v @returns {string} */
export function formatDayCellValue(c, v) {
  if (!c) return String(v ?? "");
  if (c.t === "lock") return v ? "Đã khóa" : "Mở";
  if (c.t === "d") return `${numOf(v)} tờ`;
  return `${numOf(v).toLocaleString("vi-VN")}đ`;
}

// Chuỗi gọn để lưu lên Cloud (giới hạn số ô để 1 bản ghi luôn nhỏ).
export const MAX_CELLS_PER_RECORD = 80;
/** @param {unknown} cells @returns {string} */
export function packDayCells(cells) {
  const list = Array.isArray(cells) ? cells.slice(0, MAX_CELLS_PER_RECORD) : [];
  return JSON.stringify(list.map(c => {
    /** @type {Record<string, unknown>} */
    const o = { t: c.t };
    if (c.t === "v") { o.k = c.k; o.s = c.s; }
    if (c.t === "d") { o.s = c.s; o.i = c.i; }
    for (const f of /** @type {const} */ (["from", "to", "mine", "cloud"])) if (f in c) o[f] = numOf(c[f]);
    return o;
  }));
}

/** @param {unknown} str @returns {HniDayCell[]} */
export function unpackDayCells(str) {
  let arr;
  try { arr = JSON.parse(String(str || "[]")); } catch { return []; }
  if (!Array.isArray(arr)) return [];
  /** @type {HniDayCell[]} */
  const out = [];
  for (const c of arr.slice(0, MAX_CELLS_PER_RECORD)) {
    if (!c || typeof c !== "object") continue;
    if (c.t === "v" && ROW_LABEL.has(c.k) && Number.isInteger(c.s) && c.s >= 0 && c.s < SLOTS) out.push(c);
    else if (c.t === "d" && Number.isInteger(c.s) && c.s >= 0 && c.s < SLOTS && Number.isInteger(c.i) && c.i >= 0 && c.i < DENOMS.length) out.push(c);
    else if (c.t === "lock") out.push(c);
  }
  return out;
}

/** @param {HniDayCell | null | undefined} a @param {HniDayCell | null | undefined} b @returns {boolean} */
export function sameDayCell(a, b) {
  return !!a && !!b && cellKeyOf(a) === cellKeyOf(b);
}

/** @param {unknown} localDay @param {unknown} remoteDay @param {unknown} slots @returns {boolean} */
export function hasStaffSlotMeaningfulDiff(localDay, remoteDay, slots) {
  const arr = (Array.isArray(slots) ? slots : [slots]).map(Number).filter(x => Number.isInteger(x) && x >= 0 && x <= 8);
  if (!arr.length || !localDay || !remoteDay) return false;
  for (const s of arr) {
    const ls = extractStaffSlotSlice(localDay, s);
    const rs = extractStaffSlotSlice(remoteDay, s);
    if (!ls) continue;
    const hasLocalSlotData = Object.keys(ls.vals || {}).length > 0
      || (Array.isArray(ls.staffDenoms) && ls.staffDenoms.some((/** @type {unknown} */ x) => (Number(x) || 0) !== 0))
      || !!(ls.staffConfirm && ls.staffConfirm.ts)
      || String(ls.staffNote || "").trim() !== ""
      || (Array.isArray(ls.ckClaims) && ls.ckClaims.length > 0)
      || (Array.isArray(ls.cardClaims) && ls.cardClaims.length > 0)
      || (Array.isArray(ls.cardItems) && ls.cardItems.length > 0);
    if (hasLocalSlotData && JSON.stringify(normalizeStaffSlotOwnedFields(ls, s)) !== JSON.stringify(normalizeStaffSlotOwnedFields(rs || {}, s))) {
      return true;
    }
  }
  return false;
}

/** @param {unknown} aRaw @param {unknown} bRaw @param {boolean} [ignorePrunedHeavy] @returns {boolean} */
export function hasManagerBusinessDayDiff(aRaw, bRaw, ignorePrunedHeavy) {
  /** @param {unknown} obj */
  const strip = (obj) => {
    /** @type {Partial<HniDay>} */
    const c = extractDayForCloud(obj);
    delete c.locked;
    delete c.autoLocked;
    delete c.mgrReceipt;
    delete c.slotMergedAt;
    delete c.sharedMergedAt;
    delete c.sharedReports;
    delete c.dayLog;
    if (ignorePrunedHeavy) {
      delete c.hd098;
      delete c.cardPool;
      delete c.calcLog;
      if (c.ckDvReport && typeof c.ckDvReport === "object") {
        const keptExcl = Array.isArray(c.ckDvReport.excludedItems)
          ? c.ckDvReport.excludedItems.filter((/** @type {any} */ x) => x && x.manualExcluded === true)
          : [];
        c.ckDvReport = {
          ...c.ckDvReport,
          items: [],
          excludedItems: keptExcl,
          excludedTotal: keptExcl.reduce((/** @type {number} */ sum, /** @type {any} */ it) => sum + clampMoneyInt(it?.amount), 0),
          pruned: false
        };
        delete c.ckDvReport.pTx;
      }
    }
    return JSON.stringify(c);
  };
  return strip(aRaw) !== strip(bRaw);
}

/**
 * @template T
 * @param {T[] | null | undefined} baseArr
 * @param {T[] | null | undefined} localArr
 * @param {T[] | null | undefined} remoteArr
 * @param {(x: T) => string} keyFn
 * @param {(x: T) => T} cloneFn
 * @returns {T[]}
 */
export function mergeClaimSetThreeWay(baseArr, localArr, remoteArr, keyFn, cloneFn) {
  const bList = Array.isArray(baseArr) ? baseArr : [];
  const lList = Array.isArray(localArr) ? localArr : [];
  const rList = Array.isArray(remoteArr) ? remoteArr : [];
  /** @type {Map<string, T>} */ const bMap = new Map();
  bList.forEach(x => { const k = keyFn(x); if (k && !bMap.has(k)) bMap.set(k, x); });
  /** @type {Map<string, T>} */ const lMap = new Map();
  lList.forEach(x => { const k = keyFn(x); if (k && !lMap.has(k)) lMap.set(k, x); });
  /** @type {Map<string, T>} */ const rMap = new Map();
  rList.forEach(x => { const k = keyFn(x); if (k && !rMap.has(k)) rMap.set(k, x); });
  /** @type {T[]} */ const out = [];
  /** @type {Set<string>} */ const seen = new Set();
  rList.forEach(rIt => {
    const k = keyFn(rIt);
    if (!k || seen.has(k) || (bMap.has(k) && !lMap.has(k))) return;
    const bIt = bMap.get(k), lIt = lMap.get(k);
    const pick = (bIt && lIt && JSON.stringify(lIt) !== JSON.stringify(bIt) && JSON.stringify(rIt) === JSON.stringify(bIt)) ? lIt : rIt;
    seen.add(k);
    out.push(cloneFn(pick));
  });
  lList.forEach(lIt => {
    const k = keyFn(lIt);
    if (!k || seen.has(k) || (bMap.has(k) && !rMap.has(k))) return;
    seen.add(k);
    out.push(cloneFn(lIt));
  });
  return out;
}

/**
 * @param {HniDay} base
 * @param {HniDay} local
 * @param {HniDay} remote
 * @param {HniDay} merged
 * @param {(s: number) => boolean} canWriteSlot
 * @param {boolean} hasStrictStaffSlot
 * @returns {boolean}
 */
export function mergeDayCardItemsAndValsThreeWay(base, local, remote, merged, canWriteSlot, hasStrictStaffSlot) {
  const bCardList = Array.isArray(base.cardItems) ? base.cardItems : [];
  const lCardList = Array.isArray(local.cardItems) ? local.cardItems : [];
  const rCardList = Array.isArray(remote.cardItems) ? remote.cardItems : [];
  const lChanged = JSON.stringify(lCardList) !== JSON.stringify(bCardList);
  const rChanged = JSON.stringify(rCardList) !== JSON.stringify(bCardList);
  if (!lChanged && !rChanged) return false;

  /** @type {Map<string, any>} */ const bById = new Map();
  /** @type {Map<string, any>} */ const lById = new Map();
  /** @type {Map<string, any>} */ const rById = new Map();
  /** @type {string[]} */ const allIds = [];
  /** @type {Set<string>} */ const seenAll = new Set();
  /** @type {any[][]} */ const lNoId = Array.from({ length: 9 }, () => /** @type {unknown[]} */ ([]));
  /** @type {unknown[][]} */ const bNoId = Array.from({ length: 9 }, () => /** @type {unknown[]} */ ([]));
  /** @type {unknown[][]} */ const rNoId = Array.from({ length: 9 }, () => /** @type {unknown[]} */ ([]));
  /** @param {any[]} arr @param {Map<string, unknown>} byId @param {unknown[][]} noId @param {boolean} orderPush */
  const collect = (arr, byId, noId, orderPush) => {
    arr.forEach(it => {
      if (!it || typeof it !== "object") return;
      const cid = it.id ? String(it.id).trim() : "";
      if (cid) {
        if (!byId.has(cid)) byId.set(cid, it);
        if (orderPush && !seenAll.has(cid)) { seenAll.add(cid); allIds.push(cid); }
      } else {
        const si = Number(it.staffIdx);
        if (si >= 0 && si <= 8) noId[si].push(it);
      }
    });
  };
  collect(rCardList, rById, rNoId, true);
  collect(lCardList, lById, lNoId, true);
  collect(bCardList, bById, bNoId, true);

  /** @type {any[]} */ const mergedCards = [];
  for (let s = 0; s < 9; s++) {
    const list = (canWriteSlot(s) && JSON.stringify(lNoId[s]) !== JSON.stringify(bNoId[s])) ? lNoId[s] : rNoId[s];
    list.forEach(it => mergedCards.push({ ...it }));
  }
  allIds.forEach(cid => {
    const bIt = bById.get(cid) || null;
    const lIt = lById.get(cid) || null;
    const rIt = rById.get(cid) || null;
    /** @type {any} */
    let chosen = null;
    if (hasStrictStaffSlot) {
      if (rIt && !canWriteSlot(Number(rIt.staffIdx))) chosen = rIt;
      else if (bIt && !canWriteSlot(Number(bIt.staffIdx))) chosen = rIt;
      else if (lIt && !canWriteSlot(Number(lIt.staffIdx))) chosen = rIt;
      else {
        const lCh = JSON.stringify(lIt) !== JSON.stringify(bIt);
        const rCh = JSON.stringify(rIt) !== JSON.stringify(bIt);
        chosen = (lCh && !rCh) ? lIt : rIt;
      }
    } else {
      const lCh = JSON.stringify(lIt) !== JSON.stringify(bIt);
      const rCh = JSON.stringify(rIt) !== JSON.stringify(bIt);
      if (lCh && !rCh) chosen = lIt;
      else if (!lCh && rCh) chosen = rIt;
      else if (lCh && rCh) chosen = lIt;
      else chosen = rIt;
    }
    if (chosen) mergedCards.push({ ...chosen });
  });
  merged.cardItems = mergedCards;

  /** @param {any[]} arr */
  const cardSumMap = (arr) => {
    /** @type {Map<string, number>} */ const out = new Map();
    arr.forEach(it => {
      if (!it || typeof it !== "object") return;
      const k = String(it.key || "");
      const s = Number(it.staffIdx);
      if (!VALID_CARD_KEYS_SET.has(k) || !Number.isInteger(s) || s < 0 || s > 8) return;
      const key = `${k}|${s}`;
      out.set(key, clampMoneyInt((out.get(key) || 0) + clampMoneyInt(it.amount)));
    });
    return out;
  };
  const bSum = cardSumMap(bCardList), lSum = cardSumMap(lCardList), rSum = cardSumMap(rCardList), mSum = cardSumMap(mergedCards);
  let valsAdjusted = false;
  let valsDiffFromRemote = false;
  for (const k of VALID_CARD_KEYS_SET) {
    if (!Array.isArray(merged.vals?.[k])) continue;
    for (let s = 0; s < 9; s++) {
      if (!canWriteSlot(s)) continue;
      const ks = `${k}|${s}`;
      const bVal = clampMoneyInt(base.vals?.[k]?.[s]);
      const lVal = clampMoneyInt(local.vals?.[k]?.[s]);
      const rVal = clampMoneyInt(remote.vals?.[k]?.[s]);
      const bNon = bVal - (bSum.get(ks) || 0);
      const lNon = lVal - (lSum.get(ks) || 0);
      const rNon = rVal - (rSum.get(ks) || 0);
      const mNon = (lNon !== bNon) ? lNon : rNon;
      const nextVal = clampMoneyInt((mSum.get(ks) || 0) + mNon);
      if (nextVal !== clampMoneyInt(merged.vals[k][s])) {
        merged.vals[k][s] = nextVal;
        valsAdjusted = true;
      }
      if (nextVal !== rVal) valsDiffFromRemote = true;
    }
  }
  if (valsAdjusted || (lChanged && rChanged)) {
    merged.splitBM = null;
    merged.splitDV = null;
  }
  return lChanged && (JSON.stringify(mergedCards) !== JSON.stringify(rCardList) || valsDiffFromRemote);
}

/** @param {any} rep @returns {{ amtMap: Map<string, number>, itemById: Map<string, unknown> } | null} */
function buildSideCkMaps(rep) {
  if (!rep || typeof rep !== "object" || !Array.isArray(rep.items) || !rep.items.length) return null;
  const idMap = buildCkItemIdMap(rep.items);
  /** @type {Map<string, number>} */ const amtMap = new Map();
  /** @type {Map<string, unknown>} */ const itemById = new Map();
  rep.items.forEach((/** @type {any} */ it) => {
    const cid = idMap.get(it);
    if (!cid) return;
    amtMap.set(cid, clampMoneyInt(it?.amount));
    itemById.set(cid, it);
  });
  return { amtMap, itemById };
}

/**
 * @param {string[]} ids
 * @param {Map<string, number>} amtMap
 * @param {Map<string, number>} [fallbackAmtMap]
 * @param {Map<string, number>} [excludedBaseAmtMap]
 * @returns {number}
 */
function sumCkIdsAmt(ids, amtMap, fallbackAmtMap, excludedBaseAmtMap) {
  /** @type {Set<string>} */ const seen = new Set();
  let sum = 0;
  ids.forEach(cid => {
    if (!cid || seen.has(cid)) return;
    seen.add(cid);
    let amt = amtMap.get(cid);
    if (amt === undefined && fallbackAmtMap) {
      amt = fallbackAmtMap.get(cid);
      if (amt === undefined && cid.includes("#")) amt = fallbackAmtMap.get(cid.split("#")[0]);
    }
    if (amt === undefined && excludedBaseAmtMap) {
      amt = excludedBaseAmtMap.get(cid.split("#")[0]);
    }
    sum += amt || 0;
  });
  return clampMoneyInt(sum);
}

/**
 * @param {{ base: HniDay, local: HniDay, remote: HniDay, merged: HniDay, canWriteSlot: (s: number) => boolean, hasStrictStaffSlot: boolean, remoteSlotDecidedNewer: (s: number) => boolean, anyLocalDiffApplied: boolean, valsOrDenomsTouched: boolean }} mctx
 * @returns {void}
 */
export function reconcileCkClaimsAndValsThreeWay(mctx) {
  const { base, local, remote, merged, canWriteSlot, hasStrictStaffSlot, remoteSlotDecidedNewer } = mctx;
  const hasActiveTarget = hasActiveUnprunedCkDvItems(merged.ckDvReport);
  /** @type {Partial<HniCkDvReport>} */
  const mRep = merged.ckDvReport || {};
  const anySideHadItems = [merged.ckDvReport, local.ckDvReport, remote.ckDvReport, base.ckDvReport]
    .some(rep => rep && typeof rep === "object" && Array.isArray(rep.items) && rep.items.length > 0);
  const hasReconcileTarget = hasActiveTarget || (!!merged.ckDvReport && anySideHadItems);
  const targetInfo = hasReconcileTarget
    ? buildCkTargetInfo(Array.isArray(mRep.items) ? mRep.items : [], Array.isArray(mRep.excludedItems) ? mRep.excludedItems : [])
    : buildCkTargetInfo([], []);

  /** @type {Map<string, number>} */ const fallbackAmtMap = new Map();
  /** @type {Map<string, unknown>} */ const fallbackItemById = new Map();
  /** @type {Map<string, number>} */ const excludedBaseAmtMap = new Map();
  [merged.ckDvReport, local.ckDvReport, remote.ckDvReport, base.ckDvReport].forEach(rep => {
    if (!rep || typeof rep !== "object") return;
    const repHasItems = Array.isArray(rep.items) && rep.items.length > 0;
    if (rep.pruned && !repHasItems && !anySideHadItems) return;
    if (Array.isArray(rep.excludedItems)) {
      rep.excludedItems.forEach((/** @type {any} */ ex) => {
        if (!ex || ex.manualExcluded !== true) return;
        const bId = ckItemBaseId(ex);
        if (bId && !excludedBaseAmtMap.has(bId)) excludedBaseAmtMap.set(bId, clampMoneyInt(ex?.amount));
      });
    }
    if (!repHasItems) return;
    const idMap = buildCkItemIdMap(rep.items);
    rep.items.forEach((/** @type {any} */ it) => {
      const cid = idMap.get(it);
      if (!cid || fallbackAmtMap.has(cid)) return;
      fallbackAmtMap.set(cid, clampMoneyInt(it?.amount));
      fallbackItemById.set(cid, it);
    });
  });

  const anyReportItems = fallbackAmtMap.size > 0 || (hasReconcileTarget && excludedBaseAmtMap.size > 0);
  const bInfo = buildSideCkMaps(base.ckDvReport);
  const lInfo = buildSideCkMaps(local.ckDvReport);
  const rInfo = buildSideCkMaps(remote.ckDvReport);
  const mInfo = buildSideCkMaps(merged.ckDvReport);
  const bAmtMap = bInfo ? bInfo.amtMap : fallbackAmtMap;
  const lAmtMap = lInfo ? lInfo.amtMap : fallbackAmtMap;
  const rAmtMap = rInfo ? rInfo.amtMap : fallbackAmtMap;
  const mAmtMap = mInfo ? mInfo.amtMap : fallbackAmtMap;

  /** @type {Set<string>[]} */ const claimedBySlot = Array.from({ length: 9 }, () => new Set());
  if (hasReconcileTarget) {
    for (let s = 0; s < 9; s++) {
      const rValid = sanitizeCkClaimList(remote.ckClaims?.[s]).filter(id => targetInfo.validIds.has(id));
      if (!canWriteSlot(s)) { claimedBySlot[s] = new Set(rValid); continue; }
      const bValidSet = new Set(sanitizeCkClaimList(base.ckClaims?.[s]).filter(id => targetInfo.validIds.has(id)));
      const lValid = sanitizeCkClaimList(local.ckClaims?.[s]).filter(id => targetInfo.validIds.has(id));
      const lValidSet = new Set(lValid), rValidSet = new Set(rValid);
      rValid.forEach(id => { if (!(bValidSet.has(id) && !lValidSet.has(id))) claimedBySlot[s].add(id); });
      lValid.forEach(id => { if (!(bValidSet.has(id) && !rValidSet.has(id))) claimedBySlot[s].add(id); });
    }
  }

  const preserveUnknownIfPruned = !!mRep.pruned;
  const pTxSigs = preserveUnknownIfPruned ? new Set(parseCkDvPTx(mRep.pTx).map(t => `${t.sigH}:${t.amt}`)) : null;
  /** @param {unknown} claims @param {ReturnType<typeof buildSideCkMaps>} info @param {Set<string>} otherClaimed */
  const mapSideSlot = (claims, info, otherClaimed) =>
    hasReconcileTarget
      ? mapCkClaimsToTarget(claims, info ? info.itemById : fallbackItemById, fallbackItemById, targetInfo, otherClaimed, preserveUnknownIfPruned, pTxSigs)
      : sanitizeCkClaimList(claims);

  for (let s = 0; s < 9; s++) {
    if (!canWriteSlot(s)) continue;
    const bRaw = sanitizeCkClaimList(base.ckClaims?.[s]);
    const lRaw = sanitizeCkClaimList(local.ckClaims?.[s]);
    const rRaw = sanitizeCkClaimList(remote.ckClaims?.[s]);
    const bVal = clampMoneyInt(base.vals?.ck_dv?.[s]);
    const lVal = clampMoneyInt(local.vals?.ck_dv?.[s]);
    const rVal = clampMoneyInt(remote.vals?.ck_dv?.[s]);
    const bNon = bVal - sumCkIdsAmt(bRaw, bAmtMap, fallbackAmtMap, excludedBaseAmtMap);
    const lNon = lVal - sumCkIdsAmt(lRaw, lAmtMap, fallbackAmtMap, excludedBaseAmtMap);
    const rNon = rVal - sumCkIdsAmt(rRaw, rAmtMap, fallbackAmtMap, excludedBaseAmtMap);

    /** @type {Set<string>} */ const otherClaimed = new Set();
    for (let j = 0; j < 9; j++) { if (j !== s) claimedBySlot[j].forEach(id => otherClaimed.add(id)); }
    const bIds = mapSideSlot(bRaw, bInfo, otherClaimed);
    const lIds = mapSideSlot(lRaw, lInfo, otherClaimed);
    const rIds = mapSideSlot(rRaw, rInfo, otherClaimed);

    let lIdsForMerge = lIds;
    if (!hasStrictStaffSlot && remoteSlotDecidedNewer(s)) {
      const bSet = new Set(bIds), rSet = new Set(rIds);
      /** @type {Set<string>[]} */ const rOth = [];
      /** @type {Set<string>[]} */ const bOth = [];
      /** @type {Set<string>[]} */ const lOth = [];
      for (let j = 0; j < 9; j++) {
        if (j === s) continue;
        rOth.push(new Set(mapSideSlot(remote.ckClaims?.[j], rInfo, new Set())));
        bOth.push(new Set(mapSideSlot(base.ckClaims?.[j], bInfo, new Set())));
        lOth.push(new Set(mapSideSlot(local.ckClaims?.[j], lInfo, new Set())));
      }
      lIdsForMerge = lIds.filter(cid => {
        if (bSet.has(cid) || rSet.has(cid)) return true;
        return !rOth.some((rs, idx) => rs.has(cid) && !(bOth[idx].has(cid) && !lOth[idx].has(cid)));
      });
    }

    const nextCk = sanitizeCkClaimList(mergeClaimSetThreeWay(bIds, lIdsForMerge, rIds, (/** @type {string} */ x) => x, (/** @type {string} */ x) => x));
    claimedBySlot[s] = new Set(nextCk);
    if (!Array.isArray(merged.ckClaims)) merged.ckClaims = Array.from({ length: 9 }, () => /** @type {string[]} */ ([]));
    merged.ckClaims[s] = nextCk;

    const ckChangedFromRemote = JSON.stringify(nextCk) !== JSON.stringify(rRaw);
    if (anyReportItems) {
      const mClaimSum = sumCkIdsAmt(nextCk, mAmtMap, fallbackAmtMap, excludedBaseAmtMap);
      const mNon = (lNon !== bNon) ? lNon : rNon;
      const rawVal = clampMoneyInt(mClaimSum + mNon);
      const nextVal = (bVal >= 0 && lVal >= 0 && rVal >= 0 && rawVal < 0) ? 0 : rawVal;
      const curVal = clampMoneyInt(merged.vals?.ck_dv?.[s]);
      if (Array.isArray(merged.vals?.ck_dv) && nextVal !== curVal) {
        merged.vals.ck_dv[s] = nextVal;
        mctx.merged.splitBM = null;
        mctx.merged.splitDV = null;
        mctx.valsOrDenomsTouched = true;
      }
      if (nextVal !== rVal || ckChangedFromRemote) {
        mctx.anyLocalDiffApplied = true;
        mctx.merged.splitBM = null;
        mctx.merged.splitDV = null;
        mctx.valsOrDenomsTouched = true;
      }
    } else if (ckChangedFromRemote) {
      mctx.anyLocalDiffApplied = true;
    }
  }
}

