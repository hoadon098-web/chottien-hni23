// @chunk reports
// V29.3: ghi số và danh sách khoản của báo cáo Thẻ vào ngày (tách từ 17-import-commit-rows.js). Chỉ 19-kind-card.js gọi.
import { CARD_RULES } from "../pure/app-constants.js";
import { compareRankTuples } from "../pure/report-staff-names.js";
import { clampImportMoneyInt } from "../pure/report-text.js";
import { expandPaymentGroups, setShowZeroPaymentRows } from "../state/render.js";
import { mergeCardPoolInto } from "./11-card-claims.js";

// Quản lý nạp lại thẻ: khoản trùng bị bỏ ở cột NV không được ghi lần này thì trừ lại tiền đã cộng trùng (chỉ khi khoản giữ lại cần bù).
/**
 * @param {HniImportCtx} ictx
 * @param {Map<string, { idx: number }>} existingByNid
 * @param {HniCardItem[]} normalizedExistingItems
 * @param {Record<string, number[]>} preCardVals
 * @param {{ dup: HniCardItem; nid: string }[]} droppedDupItems
 */
export function handleDroppedDuplicateCardItems(ictx, droppedDupItems, existingByNid, normalizedExistingItems, preCardVals) {
  if (!ictx.isStaffMode && droppedDupItems.length) {
    const keptSumBySlotKey = new Map();
    normalizedExistingItems.forEach(it => {
      const ks = Number(it.staffIdx);
      if (!it.key || !Number.isInteger(ks) || ks < 0 || ks > 8) return;
      const mapKey = `${it.key}:${ks}`;
      keptSumBySlotKey.set(mapKey, (keptSumBySlotKey.get(mapKey) || 0) + Math.round(Number(it.amount) || 0));
    });
    const deductedDupNids = new Set();
    droppedDupItems.forEach(({ dup, nid }) => {
      const ds = Number(dup.staffIdx);
      const dk = dup.key;
      const damt = Math.round(Number(dup.amount) || 0);
      if (!dk || !Number.isInteger(ds) || ds < 0 || ds > 8 || damt === 0 || ictx.shouldUpdateSlot(ds)) return;
      if (!Array.isArray(ictx.d.vals[dk])) return;
      if (nid && deductedDupNids.has(nid)) return;
      const winEntry = nid ? existingByNid.get(nid) : null;
      const winItem = winEntry ? normalizedExistingItems[winEntry.idx] : null;
      const ws = winItem ? Number(winItem.staffIdx) : -1;
      if (!Number.isInteger(ws) || ws < 0 || ws > 8 || !ictx.shouldUpdateSlot(ws)) return;
      const preW = preCardVals[dk]?.[ws] || 0;
      const keptW = keptSumBySlotKey.get(`${dk}:${ws}`) || 0;
      const winnerNeedsBacking = damt > 0 ? (preW < keptW) : (preW > keptW);
      if (!winnerNeedsBacking) return;
      const curV = Math.round(Number(ictx.d.vals[dk][ds]) || 0);
      const keptSum = keptSumBySlotKey.get(`${dk}:${ds}`) || 0;
      if (damt > 0 && curV > keptSum) {
        ictx.d.vals[dk][ds] = Math.max(keptSum, curV - damt);
        if (nid) deductedDupNids.add(nid);
      } else if (damt < 0 && curV < keptSum) {
        ictx.d.vals[dk][ds] = Math.min(keptSum, curV - damt);
        if (nid) deductedDupNids.add(nid);
      }
    });
  }
}

// Khoản thẻ đổi sang mã mới (từ mã cũ trước nâng cấp): đổi theo trong danh sách NV đã nhận hộ, bỏ trùng.
/** @param {HniImportCtx} ictx @param {Map<string, string>} legacyToNewId */
export function remapCardClaimsToNewIds(ictx, legacyToNewId) {
  if (legacyToNewId.size && Array.isArray(ictx.d.cardClaims)) {
    for (let s = 0; s < ictx.d.cardClaims.length; s++) {
      if (!Array.isArray(ictx.d.cardClaims[s]) || !ictx.d.cardClaims[s].length) continue;
      const seenClaim = new Map();
      /** @type {HniCardClaim[]} */
      const nextClaims = [];
      ictx.d.cardClaims[s].forEach((c) => {
        if (!c || !c.id) return;
        const mapped = legacyToNewId.get(c.id) || c.id;
        const nextObj = mapped !== c.id ? { ...c, id: mapped } : c;
        if (!seenClaim.has(mapped)) {
          seenClaim.set(mapped, nextClaims.length);
          nextClaims.push(nextObj);
        } else {
          const idx = seenClaim.get(mapped);
          const prevRaw = nextClaims[idx] && nextClaims[idx].ts;
          const curRaw = nextObj.ts;
          const prevTs = Number.isFinite(Number(prevRaw)) ? Number(prevRaw) : Infinity;
          const curTs = Number.isFinite(Number(curRaw)) ? Number(curRaw) : Infinity;
          if (curTs < prevTs) nextClaims[idx] = nextObj;
        }
      });
      ictx.d.cardClaims[s] = nextClaims;
    }
  }
}

// Ghi số báo cáo thẻ vào ngày: tiền theo loại thẻ cho từng NV được phép ghi và các danh sách khoản thẻ.
/** @param {HniImportCtx} ictx */
export function commitCardImportRows(ictx) {
  /** @type {Record<string, number[]>} */
  const preCardVals = {};
  CARD_RULES.forEach(r => {
    preCardVals[r.key] = Array.from({ length: 9 }, (_, s) => clampImportMoneyInt(ictx.d.vals[r.key]?.[s]));
  });
  CARD_RULES.forEach(r => {
    ictx.appliedSlotIndices.forEach((s) => { ictx.d.vals[r.key][s] = clampImportMoneyInt(ictx.finalSums[r.key][s]); });
  });
  ictx.clearCalcLogsForKeys(CARD_RULES.map(r => r.key));
  /** @param {HniCardItem} ci */
  const stripCardTmp = (ci) => {
    if (!ci || typeof ci !== "object") return ci;
    const out = { ...ci };
    delete out._legacyId;
    return out;
  };
  const incomingCardItems = Array.isArray(ictx.payload.knownCardItems) ? ictx.payload.knownCardItems.map((ci) => ({ ...ci })) : [];
  (ictx.selectedExtras || []).forEach((item) => {
    if (Array.isArray(item.items) && item.targetSlot >= 0 && item.targetSlot <= 8) {
      item.items.forEach((ci) => incomingCardItems.push({ ...ci, staffIdx: item.targetSlot }));
    }
  });
  const legacyToNewId = new Map();
  const detailByNewId = new Map();
  incomingCardItems.forEach((ci) => {
    if (ci && ci.id && ci.detail) detailByNewId.set(ci.id, ci.detail);
    if (ci && ci._legacyId && ci.id && ci._legacyId !== ci.id && !legacyToNewId.has(ci._legacyId)) {
      legacyToNewId.set(ci._legacyId, ci.id);
    }
  });
  (Array.isArray(ictx.payload.cardPoolItems) ? ictx.payload.cardPoolItems : []).forEach((/** @type {HniCardPoolItem} */ pi) => {
    if (pi && pi.id && pi.detail && !detailByNewId.has(pi.id)) detailByNewId.set(pi.id, pi.detail);
    if (pi && pi._legacyId && pi.id && pi._legacyId !== pi.id && !legacyToNewId.has(pi._legacyId)) {
      legacyToNewId.set(pi._legacyId, pi.id);
    }
  });
  const incomingSlotsById = new Map();
  incomingCardItems.forEach((ci) => {
    if (!ci || !ci.id) return;
    const cs = Number(ci.staffIdx);
    if (!Number.isInteger(cs) || cs < 0 || cs > 8) return;
    if (!incomingSlotsById.has(ci.id)) incomingSlotsById.set(ci.id, new Set());
    incomingSlotsById.get(ci.id).add(cs);
  });
  const okModalSlots = ictx.reconcileMeta?.okModalSlots;
  const okSlotSet = new Set(
    Array.isArray(okModalSlots)
      ? okModalSlots
      : (!ictx.isStaffMode && ictx.allowedSlotSet
          ? Array.from({ length: 9 }, (_, s) => s).filter(s =>
              !ictx.shouldUpdateSlot(s)
              && CARD_RULES.some(r => preCardVals[r.key][s] !== 0)
              && CARD_RULES.every(r => preCardVals[r.key][s] === Math.round(Number(ictx.finalSums[r.key][s]) || 0))
            )
          : [])
  );
  /** @param {boolean} wasLeg @param {string} nid @param {HniCardItem} item */
  const cardDupRank = (item, wasLeg, nid) => {
    const slot = Number(item && item.staffIdx);
    const incSlots = incomingSlotsById.get(nid);
    const matchesInc = (incSlots && incSlots.has(slot)) ? 1 : 0;
    const isUnchecked = (Number.isInteger(slot) && slot >= 0 && slot <= 8 && !ictx.shouldUpdateSlot(slot)) ? 1 : 0;
    const isNonLegacy = wasLeg ? 0 : 1;
    if (ictx.isStaffMode) {
      return [isNonLegacy, isUnchecked, matchesInc];
    }
    const isOkAndInc = (okSlotSet.has(slot) && matchesInc) ? 1 : 0;
    return [isOkAndInc, isNonLegacy, isUnchecked, matchesInc];
  };
  /** @type {HniCardItem[]} */ const normalizedExistingItems = [];
  const existingByNid = new Map();
  /** @type {{ dup: HniCardItem; nid: string }[]} */
  const droppedDupItems = [];
  (Array.isArray(ictx.d.cardItems) ? ictx.d.cardItems : []).forEach(it => {
    if (!it || typeof it !== "object") return;
    const origId = it.id;
    const wasLegacy = !!(origId && legacyToNewId.has(origId));
    const nid = wasLegacy ? legacyToNewId.get(origId) : origId;
    const mapped = stripCardTmp(
      wasLegacy
        ? { ...it, id: nid, ...(detailByNewId.has(nid) ? { detail: detailByNewId.get(nid) } : {}) }
        : it
    );
    if (!nid) {
      normalizedExistingItems.push(mapped);
      return;
    }
    if (!existingByNid.has(nid)) {
      existingByNid.set(nid, { wasLegacy, idx: normalizedExistingItems.length });
      normalizedExistingItems.push(mapped);
    } else {
      const prevEntry = existingByNid.get(nid);
      const prevItem = normalizedExistingItems[prevEntry.idx];
      const prevRank = cardDupRank(prevItem, prevEntry.wasLegacy, nid);
      const curRank = cardDupRank(mapped, wasLegacy, nid);
      if (compareRankTuples(curRank, prevRank) > 0) {
        droppedDupItems.push({ dup: prevItem, nid });
        prevEntry.wasLegacy = wasLegacy;
        normalizedExistingItems[prevEntry.idx] = mapped;
      } else {
        droppedDupItems.push({ dup: mapped, nid });
      }
    }
  });
  handleDroppedDuplicateCardItems(ictx, droppedDupItems, existingByNid, normalizedExistingItems, preCardVals);
  const allowedSlots = ictx.allowedSlotSet;
  const preservedOtherItems = allowedSlots
    ? normalizedExistingItems.filter(it => it && !allowedSlots.has(Number(it.staffIdx)))
    : [];
  const filteredIncomingItems = allowedSlots
    ? incomingCardItems.filter((it) => it && allowedSlots.has(Number(it.staffIdx)))
    : incomingCardItems;
  // khoản đã được QL gán / duyệt sang NV khác (cùng mã hoặc mã legacy trước nâng cấp) -> nạp lại file KHÔNG trả khoản về người cũ, không tính 2 lần
  /** @type {Record<string, number>} */
  const prevHolder = {};
  normalizedExistingItems.forEach(it => { if (it && it.id) prevHolder[it.id] = Number(it.staffIdx); });
  /** @type {HniCardItem[]} */ const keptIncoming = [];
  filteredIncomingItems.forEach(it => {
    const h = (prevHolder[it.id] !== undefined)
      ? prevHolder[it.id]
      : (it._legacyId && prevHolder[it._legacyId] !== undefined ? prevHolder[it._legacyId] : undefined);
    const cur = Number(it.staffIdx);
    if (h === undefined || h === cur || !(h >= 0 && h <= 8)) { keptIncoming.push(stripCardTmp(it)); return; }
    const amt = clampImportMoneyInt(it.amount);
    if (!Array.isArray(ictx.d.vals[it.key])) ictx.d.vals[it.key] = Array(9).fill(0);
    ictx.d.vals[it.key][cur] = clampImportMoneyInt((Number(ictx.d.vals[it.key][cur]) || 0) - amt);
    if (ictx.appliedSlotIndices.includes(h)) {
      ictx.d.vals[it.key][h] = clampImportMoneyInt((Number(ictx.d.vals[it.key][h]) || 0) + amt);
      keptIncoming.push(stripCardTmp({ ...it, staffIdx: h }));
    }
    // ngược lại: khoản đang nằm ở NV h (được giữ nguyên trong preservedOtherItems) -> bỏ bản trùng
  });
  if (ictx.isStaffMode || !ictx.allowedSlotSet) {
    // Khoản QL đã gán / duyệt VỀ NV đang nạp (file vẫn ghi tên người cũ) -> giữ lại cho NV này, không làm mất
    const keptIds = new Set(keptIncoming.map(it => it.id));
    /** @type {Record<string, HniCardItem>} */
    const incomingById = {};
    incomingCardItems.forEach((it) => {
      if (it && it.id) incomingById[it.id] = it;
      if (it && it._legacyId && !incomingById[it._legacyId]) incomingById[it._legacyId] = it;
    });
    Object.keys(prevHolder).forEach(id => {
      const h = prevHolder[id];
      const inc = incomingById[id];
      const normId = (inc && inc.id) || legacyToNewId.get(id) || id;
      if (!inc || keptIds.has(normId) || !ictx.appliedSlotIndices.includes(h) || Number(inc.staffIdx) === h || ictx.appliedSlotIndices.includes(Number(inc.staffIdx))) return;
      const amt = clampImportMoneyInt(inc.amount);
      if (!Array.isArray(ictx.d.vals[inc.key])) ictx.d.vals[inc.key] = Array(9).fill(0);
      ictx.d.vals[inc.key][h] = clampImportMoneyInt((Number(ictx.d.vals[inc.key][h]) || 0) + amt);
      keptIncoming.push(stripCardTmp({ ...inc, id: normId, staffIdx: h }));
      keptIds.add(normId);
    });
  }
  remapCardClaimsToNewIds(ictx, legacyToNewId);
  ictx.d.cardItems = [...preservedOtherItems, ...keptIncoming];
  mergeCardPoolInto(ictx.d, ictx.payload.cardPoolItems);
  expandPaymentGroups.bm = true;
  setShowZeroPaymentRows(false);
}
