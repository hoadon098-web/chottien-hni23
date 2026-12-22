// @chunk reports
// Nạp báo cáo (tách từ 06-import-commit.js, V18.4): ghi số đã nạp vào ngày (commitImportPayload), cộng NV
// phát sinh, ghi dòng BCCS / thẻ, xử lý thẻ trùng bị bỏ và chuyển giải trình thẻ sang mã thẻ mới.
import { getCloudNowMs } from "../cloud-sync/01-cloud-config-core.js";
import { getMonthKey } from "../core/01-core-dialogs-state.js";
import { saveDB } from "../core/01-save-db.js";
import { showQuickToast } from "../core/ui-toast.js";
import { CARD_RULES } from "../pure/app-constants.js";
import { dedupeCsvTokens } from "../pure/data-sanitize.js";
import { buildStaffErpHashes } from "../pure/erp-hash.js";
import { clampImportMoneyInt, isConfiguredSlot, normalizeStr } from "../pure/report-text.js";
import { sanitizeSharedReports } from "../pure/sync-core.js";
import { renderApp } from "../render-views/02-render-app.js";
import { setLastUploadCommitOutcome, smartMultiImportRunning } from "../state/reports-import.js";
import { closeUploadModal } from "./01-upload-parse-files.js";
import { matchCcqPairs, matchCcqPairsDetailed } from "./06-import-commit.js";
import { openCardPickModal } from "./11-card-claims-p2.js";
import { mergeCardPoolInto } from "./11-card-claims.js";

/** @param {number} day @param {HniImportPayload} payload @param {HniDay} [d] */
export function saveUnmatchedCardPoolForManager(day, payload, d) {
  if (!d || payload?.type !== "card" || !Array.isArray(payload.cardPoolItems) || !payload.cardPoolItems.length) return false;
  const added = mergeCardPoolInto(d, payload.cardPoolItems);
  let wroteShared = false;
  if (payload.sharedReportDraft && payload.sharedReportDraft.text) {
    if (!d.sharedReports || typeof d.sharedReports !== "object") d.sharedReports = {};
    const upTs = (typeof getCloudNowMs === "function" ? getCloudNowMs() : Date.now());
    d.sharedReports.card = {
      text: payload.sharedReportDraft.text,
      fileName: payload.sharedReportDraft.fileName,
      uploadedAt: upTs,
      by: payload.sharedReportDraft.by
    };
    d.sharedReports = sanitizeSharedReports(d.sharedReports);
    wroteShared = true;
  }
  setLastUploadCommitOutcome("reconciled_only");
  if (added > 0 || wroteShared) saveDB(`${getMonthKey()}/day/${day}`);
  closeUploadModal();
  renderApp();
  showQuickToast(`💳 Đã lưu ${payload.cardPoolItems.length} khoản thẻ vào danh sách chung — chọn nhân viên để gán vào bảng`);
  if (!smartMultiImportRunning) openCardPickModal(day, false);
  return true;
}

// Cộng số của các NV lạ mà Quản lý đã chọn gán vào cột (chỉ cột được phép ghi); tùy chọn lưu tên vào cấu hình
// hoặc đổi tên tạm trong ngày.
/** @param {HniExtraSumsCtx} xctx */
export function applySelectedExtraStaffToSums(xctx) {
  (xctx.selectedExtras || []).forEach((item) => {
    const slot = item.targetSlot;
    if (slot < 0 || slot > 8 || !xctx.shouldUpdateSlot(slot)) return;
    if (xctx.type === "erp") {
      xctx.finalSums.erp[slot] = clampImportMoneyInt(xctx.finalSums.erp[slot] + (item.values.erp || 0));
    } else if (xctx.type === "card") {
      CARD_RULES.forEach(r => {
        xctx.finalSums[r.key][slot] = clampImportMoneyInt(xctx.finalSums[r.key][slot] + (item.values[r.key] || 0));
      });
    } else if (xctx.type === "bccs") {
      xctx.finalSums.dv098[slot] = clampImportMoneyInt(xctx.finalSums.dv098[slot] + (item.values.dv098 || 0));
      xctx.finalSums.bank[slot] = clampImportMoneyInt(xctx.finalSums.bank[slot] + (item.values.bank || 0));
    }
    xctx.totalImportedRows += item.rowCount || 1;

    const chosenName = String(item.customShortName || item.shortName || "").trim();
    if (xctx.canSaveConfig) {
      if (item.bccs) {
        if (!xctx.m.staff[slot].bccs) xctx.m.staff[slot].bccs = item.bccs;
        else if (!normalizeStr(xctx.m.staff[slot].bccs).includes(normalizeStr(item.bccs))) {
          xctx.m.staff[slot].bccs = dedupeCsvTokens(`${xctx.m.staff[slot].bccs}, ${item.bccs}`);
        }
      }
      if (item.erpCode) {
        const otherErpSet = new Set();
        for (let oi = 0; oi < 9; oi++) {
          if (oi === slot) continue;
          String(xctx.m.staff[oi]?.erpCode || "").split(/[,\s;/|]+/).forEach(c => { const cn = normalizeStr(c); if (cn) otherErpSet.add(cn); });
        }
        const safeCodes = String(item.erpCode).split(/[,\s;/|]+/).filter(c => { const cn = normalizeStr(c); return cn && !otherErpSet.has(cn); });
        if (safeCodes.length) {
          xctx.m.staff[slot].erpCode = dedupeCsvTokens([xctx.m.staff[slot].erpCode, ...safeCodes].filter(Boolean).join(", "));
          xctx.m.staff[slot].erpHashes = buildStaffErpHashes(xctx.m.staff[slot].erpCode, xctx.m.staff[slot].erpHashes);
        }
      }
      if (item.fullName && !String(xctx.m.staff[slot].fullName || "").trim()) {
        xctx.m.staff[slot].fullName = String(item.fullName).trim();
      }
      if ((/^nv[1-9]$/i.test(normalizeStr(xctx.m.staff[slot].name)) || !isConfiguredSlot(xctx.m.staff[slot])) && chosenName) {
        xctx.m.staff[slot].name = chosenName;
      }
      delete xctx.d.dayStaffOverrides[String(slot)];
    } else if (xctx.applyDayTempName && (slot >= 6 || !isConfiguredSlot(xctx.m.staff[slot])) && chosenName) {
      const prevOv = xctx.d.dayStaffOverrides[String(slot)] || {};
      const nextErp = dedupeCsvTokens([prevOv.erpCode, item.erpCode].filter(Boolean).join(", "));
      const nextBccs = dedupeCsvTokens([prevOv.bccs, item.bccs].filter(Boolean).join(", "));
      xctx.d.dayStaffOverrides[String(slot)] = {
        name: chosenName,
        fullName: String(item.fullName || prevOv.fullName || "").trim(),
        erpCode: nextErp,
        erpHashes: buildStaffErpHashes(nextErp, prevOv.erpHashes),
        bccs: nextBccs
      };
      xctx.replacedTempLog.push(`${xctx.m.staff[slot]?.name || (slot >= 6 ? ("NV" + (slot - 5)) : ("NV" + (slot + 1)))}→${chosenName}`);
    }
  });
}

// Ghi số báo cáo BCCS vào ngày: DV 098 / BankPlus cho từng NV được phép ghi và danh sách khoản CCQ.
/** @param {HniImportCtx} ictx */
export function commitBccsImportRows(ictx) {
  ictx.appliedSlotIndices.forEach((s) => {
    ictx.d.vals.dv098[s] = clampImportMoneyInt(ictx.finalSums.dv098[s]);
    if (ictx.payload.hasBankInFile !== false) ictx.d.vals.bank[s] = clampImportMoneyInt(ictx.finalSums.bank[s]);
  });
  const prevCcq = Array.isArray(ictx.d.bccsCcqItems) ? ictx.d.bccsCcqItems : [];
  /** @param {HniCcqItem[]} list */
  const mergeCcqListPreserve = (list) => {
    const matched = matchCcqPairs(prevCcq, list);
    return JSON.parse(JSON.stringify(list)).map((/** @type {HniCcqItem} */ c, /** @type {number} */ idx) => {
      const prev = matched[idx];
      if (prev && (prev.status === "applied" || prev.status === "skipped")) {
        c.status = prev.status;
        c.applied = !!prev.applied;
        c.assignedStaffIdx = Number(prev.assignedStaffIdx);
      }
      return c;
    });
  };
  if (ictx.isStaffMode) {
    // Giữ nguyên các khoản CCQ đã gán cho nhân viên khác; chỉ bổ sung khoản mới thuộc nhân viên này nếu chưa có
    const mySlot = ictx.appliedSlotIndices[0];
    const myCcqIncoming = ictx.ccqListInPayload.filter((it) => it && (it.hintStaffIdx === mySlot || it.hintStaffIdx < 0));
    if (myCcqIncoming.length > 0) {
      const matched = matchCcqPairs(prevCcq, myCcqIncoming);
      const toAdd = myCcqIncoming.filter((it, idx) => it && !matched[idx]);
      if (toAdd.length) ictx.d.bccsCcqItems = [...prevCcq, ...JSON.parse(JSON.stringify(toAdd))];
    }
  } else if (!ictx.allowedSlotSet || ictx.appliedSlotIndices.length === 9) {
    ictx.d.bccsCcqItems = mergeCcqListPreserve(ictx.ccqListInPayload);
  } else {
    const okSlotSet = new Set(Array.isArray(ictx.reconcileMeta && ictx.reconcileMeta.okModalSlots) ? ictx.reconcileMeta.okModalSlots : []);
    const hasUncheckedDiffs = ictx.reconcileMeta ? !!ictx.reconcileMeta.hasUncheckedDiffs : true;
    /** @param {number} s */
    const isSlotReconciled = (s) => ictx.shouldUpdateSlot(s) || okSlotSet.has(s);
    const { matched, usedPrev } = matchCcqPairsDetailed(prevCcq, ictx.ccqListInPayload);
    const keptPrev = prevCcq.filter((prev, pIdx) => {
      if (!prev) return false;
      if (usedPrev.has(pIdx)) return true;
      if (prev.status === "applied") {
        const aIdx = Number(prev.assignedStaffIdx);
        return Number.isInteger(aIdx) && aIdx >= 0 && aIdx <= 8 && !isSlotReconciled(aIdx);
      }
      const hIdx = Number(prev.hintStaffIdx);
      if (Number.isInteger(hIdx) && hIdx >= 0 && hIdx <= 8) return !isSlotReconciled(hIdx);
      return hasUncheckedDiffs;
    });
    const toAdd = ictx.ccqListInPayload.filter((c, idx) => c && !matched[idx]);
    ictx.d.bccsCcqItems = [
      ...JSON.parse(JSON.stringify(keptPrev)),
      ...JSON.parse(JSON.stringify(toAdd))
    ];
  }
  if (Array.isArray(ictx.d.bccsCcqItems)) {
    ictx.d.bccsCcqItems.forEach((it) => {
      if (it && it.status === "applied" && it.assignedStaffIdx >= 0 && it.assignedStaffIdx <= 8 && ictx.shouldUpdateSlot(it.assignedStaffIdx)) {
        const ccqAmt = clampImportMoneyInt(it.amount);
        ictx.d.vals.dv098[it.assignedStaffIdx] = clampImportMoneyInt((Number(ictx.d.vals.dv098[it.assignedStaffIdx]) || 0) + ccqAmt);
        ictx.finalSums.dv098[it.assignedStaffIdx] = clampImportMoneyInt((Number(ictx.finalSums.dv098[it.assignedStaffIdx]) || 0) + ccqAmt);
      }
    });
  }
  ictx.clearCalcLogsForKeys(ictx.payload.hasBankInFile !== false ? ["dv098", "bank"] : ["dv098"]);
}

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
