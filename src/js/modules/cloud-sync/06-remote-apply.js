import { DEFAULT_STAFF, SHARED_REPORT_TYPES } from "../pure/app-constants.js";
import { extractDayForCloud, extractMonthMetaForCloud, sanitizeSharedReports } from "../pure/sync-core.js";
import { applyStaffSlotOverlayToDay, normalizeSharedDaySlice } from "../pure/sync-slot-projection.js";
import { mergeMonthMetaThreeWay } from "../pure/sync-merge-slices.js";
import { upsertCrmNote } from "../reports-import/00-reports-core-helpers.js";
import { buildHd098FromLines } from "../reports-import/00-reports-core-helpers-p2.js";
import { clampMoneyInt, createEmptyDay, isValidMonthKey, sanitizeCardPool, sanitizeHd098Obj } from "../pure/data-sanitize.js";
import { clearPendingDirtyMetaMonth, deleteRecentlyResetMetaBase, getCloudNowMs, isMonthPendingPruneOrPruned } from "./01-cloud-config-core.js";
import { cloudApplyingRemote, cloudConnRef, cloudHydratedFlushPending, cloudInFlightKeys, cloudLastSharedSyncedMap, cloudLastSlotSyncedMap, cloudLastSyncedMap, cloudMonthDaySharedRef, cloudMonthDaysRef, cloudMonthDayStaffRef, cloudMonthMetaRef, cloudPendingRemoteRender, cloudRemoteDaySharedCache, cloudRemoteDaySlotProjCache, cloudRemoteDayStaffCache, cloudRetryInterval, cloudSecurityPublicRef, cloudSecurityRef, cloudSelfDeletedDayNodes, cloudServerTimeOffsetRef, cloudVersionRef, setCloudActiveListenIsStaff, setCloudActiveListenMonth, setCloudApplyingRemote, setCloudConnRef, setCloudMonthDaySharedRef, setCloudMonthDaysRef, setCloudMonthDayStaffRef, setCloudMonthMetaRef, setCloudPendingRemoteRender, setCloudQueuedRemoteNodes, setCloudRetryInterval, setCloudSecurityPublicRef, setCloudSecurityRef, setCloudServerTimeOffsetRef, setCloudStaffSlotNeedsHydration, setCloudVersionRef } from "../state/cloud-sync.js";
import { db } from "../state/core.js";
import { detachStaffActiveSlotListeners } from "../core/ports.js";
import { getMetaPseudoBase, setMetaPseudoBase } from "./03-conflict-backup.js";
import { noteRemoteStaffSlotArrival } from "../undo-auth-admin/01-undo-redo.js";
import { invalidatePerfCaches } from "../core/01-core-dialogs-state-p2.js";
import { ensureMonth } from "../core/02-month-day-calc.js";
import { getChunkFnSync } from "../core/chunk-loader.js";
import { getActiveStaffSelfEditIdx, getStaffWriterSlots, isRealStaffAccount } from "../undo-auth-admin/06-staff-code-unlock.js";
import { isAuthenticatedCloudManager } from "../undo-auth-admin/06-staff-code-unlock-p2.js";
import { isCrmDepositAcc } from "../pure/report-text.js";
import { managerPreviewStaffMode } from "../state/undo-auth-admin.js";
import { showQuickToast } from "../core/ui-toast.js";
import { updateAuthButtons } from "../print-export-storage/05-file-password.js";
import { renderApp, renderTabs } from "../render-views/02-render-views.js";
import { swallow } from "../core/diag.js";

// chạy fn trong lúc bật cờ "đang áp dữ liệu từ Cloud" (không đánh dấu bẩn / không đẩy ngược), luôn tắt cờ khi xong.
/**
 * @param {any} fn
 */
export function withCloudApplyingRemote(fn) {
  const prev = cloudApplyingRemote;
  setCloudApplyingRemote(true);
  try { return fn(); } finally { setCloudApplyingRemote(prev); }
}

export function detachCloudListeners() {
  try { if (cloudMonthMetaRef) cloudMonthMetaRef.off(); } catch (e) { swallow(e, "06-remote-apply:34"); }
  try { if (cloudMonthDaysRef) cloudMonthDaysRef.off(); } catch (e) { swallow(e, "06-remote-apply:35"); }
  try { if (cloudMonthDayStaffRef) cloudMonthDayStaffRef.off(); } catch (e) { swallow(e, "06-remote-apply:36"); }
  try { if (cloudMonthDaySharedRef) cloudMonthDaySharedRef.off(); } catch (e) { swallow(e, "06-remote-apply:37"); }
  try { if (cloudSecurityRef) cloudSecurityRef.off(); } catch (e) { swallow(e, "06-remote-apply:38"); }
  try { if (cloudSecurityPublicRef) cloudSecurityPublicRef.off(); } catch (e) { swallow(e, "06-remote-apply:39"); }
  try { if (cloudVersionRef) cloudVersionRef.off(); } catch (e) { swallow(e, "06-remote-apply:40"); }
  try { if (cloudConnRef) cloudConnRef.off(); } catch (e) { swallow(e, "06-remote-apply:41"); }
  try { if (cloudServerTimeOffsetRef) cloudServerTimeOffsetRef.off(); } catch (e) { swallow(e, "06-remote-apply:42"); }
  if (typeof detachStaffActiveSlotListeners === "function") detachStaffActiveSlotListeners();
  if (cloudRetryInterval) { clearInterval(cloudRetryInterval); setCloudRetryInterval(null); }
  setCloudMonthMetaRef(null);
  setCloudMonthDaysRef(null);
  setCloudMonthDayStaffRef(null);
  setCloudMonthDaySharedRef(null);
  setCloudSecurityRef(null);
  setCloudSecurityPublicRef(null);
  setCloudVersionRef(null);
  setCloudConnRef(null);
  setCloudServerTimeOffsetRef(null);
  setCloudActiveListenMonth(null);
  setCloudActiveListenIsStaff(null);
  setCloudStaffSlotNeedsHydration(false);
  cloudInFlightKeys.clear();
  cloudHydratedFlushPending.clear();
  cloudSelfDeletedDayNodes.clear();
  setCloudQueuedRemoteNodes({});
}

export function isUserCurrentlyTyping() {
  const el = document.activeElement;
  if (!el) return false;
  if (el.tagName === "TEXTAREA") return true;
  if (el.tagName === "INPUT" && !["button", "checkbox", "radio", "submit"].includes(el.type)) return true;
  return false;
}

export function scheduleSafeRemoteUIRefresh() {
  invalidatePerfCaches();
  if (isUserCurrentlyTyping()) {
    if (!cloudPendingRemoteRender) {
      showQuickToast("🔄 Có số liệu mới đồng bộ từ máy khác — rời ô đang nhập để hiển thị ngay!");
    }
    setCloudPendingRemoteRender(true);
    return;
  }
  setCloudPendingRemoteRender(false);
  ensureMonth();
  updateAuthButtons();
  renderTabs();
  renderApp();
  const hoModal = document.getElementById("handoverModal");
  if (hoModal && hoModal.classList.contains("open")) {
    getChunkFnSync("export", "renderHandoverStaffShiftPicker")?.();
    getChunkFnSync("export", "renderHandoverPreview")?.();
  }
}

/**
 * @param {string | number} mk
 */
export function ensureRemoteMonthContainer(mk) {
  if (!db[mk]) {
    db[mk] = {
      defaultSatSubmit: "Có",
      depositorKey: "toan",
      prevERP: 0,
      prevDV: 0,
      holidays: [],
      staff: JSON.parse(JSON.stringify(DEFAULT_STAFF)),
      mergeFrom: 1,
      mergeTo: 2,
      mergeSplitBM: null,
      mergeSplitDV: null,
      days: {}
    };
    for (let i = 1; i <= 31; i++) db[mk].days[i] = createEmptyDay();
  }
  return db[mk];
}

/**
 * @param {any} mk
 * @param {any} metaNode
 */
export function applyRemoteMetaNode(mk, metaNode) {
  if (!isValidMonthKey(mk) || !metaNode || typeof metaNode.payload !== "string") return { changed: false, needsPushBack: false };
  const m = ensureRemoteMonthContainer(mk);
  const metaKey = `${mk}/meta`;
  const baseMetaStr = cloudLastSyncedMap[metaKey] || getMetaPseudoBase(mk) || undefined;
  try {
    const remoteMeta = extractMonthMetaForCloud(JSON.parse(metaNode.payload));
    const remoteMetaStr = JSON.stringify(remoteMeta);
    const localMeta = extractMonthMetaForCloud(m);
    const localMetaStr = JSON.stringify(localMeta);
    if (remoteMetaStr === baseMetaStr && localMetaStr === remoteMetaStr) {
      return { changed: false, needsPushBack: false };
    }
    let needsPushBack = false;
    if (!isRealStaffAccount() && baseMetaStr && localMetaStr !== baseMetaStr && localMetaStr !== remoteMetaStr) {
      const mergedMeta = mergeMonthMetaThreeWay(JSON.parse(baseMetaStr), localMeta, remoteMeta);
      Object.assign(m, mergedMeta);
      if (JSON.stringify(extractMonthMetaForCloud(mergedMeta)) !== remoteMetaStr) needsPushBack = true;
    } else {
      const keepLocalPrunedAt = (!isRealStaffAccount() && !baseMetaStr && Number(localMeta.prunedAt) > 0 && !(Number(remoteMeta.prunedAt) > 0))
        ? Number(localMeta.prunedAt) : 0;
      const keepLocalBackedUpAt = (!isRealStaffAccount() && !baseMetaStr && Number(localMeta.backedUpAt) > Number(remoteMeta.backedUpAt))
        ? Number(localMeta.backedUpAt) : 0;
      Object.assign(m, remoteMeta);
      if (keepLocalPrunedAt > 0) { m.prunedAt = keepLocalPrunedAt; needsPushBack = true; }
      if (keepLocalBackedUpAt > 0) { m.backedUpAt = keepLocalBackedUpAt; needsPushBack = true; }
    }
    cloudLastSyncedMap[metaKey] = remoteMetaStr;
    if (!needsPushBack) {
      clearPendingDirtyMetaMonth(mk);
      deleteRecentlyResetMetaBase(mk);
    }
    if (getMetaPseudoBase(mk)) setMetaPseudoBase(mk, null);
    return { changed: localMetaStr !== JSON.stringify(extractMonthMetaForCloud(m)), needsPushBack };
  } catch {
    return { changed: false, needsPushBack: false };
  }
}

/**
 * @param {any} mk
 * @param {any} dk
 * @param {HniDay} dayObj
 * @param {Set<any>} [protectedSlotsOpt]
 */
export function overlayCachedStaffAndSharedOnDay(mk, dk, dayObj, protectedSlotsOpt) {
  let cur = extractDayForCloud(dayObj);
  let overlaid = false;
  let ccqAdjusted = false;
  let ckAdjusted = false;
  const staffMap = cloudRemoteDayStaffCache?.[mk]?.[String(dk)];
  if (staffMap && typeof staffMap === "object" && !cur.locked) {
    for (let s = 0; s <= 8; s++) {
      if (protectedSlotsOpt && protectedSlotsOpt.has(s)) continue;
      const node = staffMap[String(s)];
      if (!node || typeof node.payload !== "string") continue;
      const ov = applyStaffSlotOverlayToDay(cur, s, node);
      if (ov.applied) {
        cur = ov.day;
        overlaid = true;
        if (typeof noteRemoteStaffSlotArrival === "function") noteRemoteStaffSlotArrival(mk, dk, s); // V15.3
      }
      if (ov.ccqAdjusted) ccqAdjusted = true;
      if (ov.ckAdjusted) ckAdjusted = true;
      cloudLastSlotSyncedMap[`${mk}/dayStaff/${dk}/${s}`] = node.payload;
    }
  }
  const suppressSharedOverlay = isMonthPendingPruneOrPruned(mk);
  const shNode = cloudRemoteDaySharedCache?.[mk]?.[String(dk)];
  if (!suppressSharedOverlay && shNode && typeof shNode.payload === "string" && !cur.locked) {
    const ovSh = applySharedOverlayToDay(cur, shNode, mk, dk);
    if (ovSh.applied) {
      cur = ovSh.day;
      overlaid = true;
    }
    if (ovSh.ccqAdjusted) ccqAdjusted = true;
    cloudLastSharedSyncedMap[`${mk}/dayShared/${dk}`] = shNode.payload;
  }
  return { day: cur, overlaid, ccqAdjusted, ckAdjusted };
}

/**
 * @param {HniDay} dayRaw
 * @param {any} sharedNode
 * @param {string | number} mkOpt
 * @param {any} dkOpt
 */
export function applySharedOverlayToDay(dayRaw, sharedNode, mkOpt, dkOpt) {
  const day = extractDayForCloud(dayRaw);
  if (!sharedNode || typeof sharedNode.payload !== "string") return { day, applied: false, updatedAt: 0 };
  if (day.locked) return { day, applied: false, updatedAt: 0 };
  // V20.3: bản dayShared do máy QUẢN LÝ khác ghi (byManager) chỉ là bản chiếu cho NV — dữ liệu gốc đã nằm trong
  // nhánh days/$dk mà máy QL này nhận riêng. Nếu áp vào, sharedMergedAt đổi -> máy này đẩy lại -> ghi dayShared mới
  // -> máy QL kia lại áp... thành vòng "Đang gửi / Cập nhật trực tiếp Báo cáo" vô tận khi mở 2 máy QL cùng lúc.
  if (sharedNode.byManager && isAuthenticatedCloudManager()) return { day, applied: false, updatedAt: 0 };
  const nodeTs = Math.max(1, Math.round(Number(sharedNode.updatedAt) || 0));
  const mergedTs = Math.max(0, Math.round(Number(day.sharedMergedAt) || 0));
  if (nodeTs <= mergedTs) return { day, applied: false, updatedAt: nodeTs };
  let parsed;
  try { parsed = JSON.parse(sharedNode.payload); } catch { return { day, applied: false, updatedAt: 0 }; }
  if (!parsed || typeof parsed !== "object") return { day, applied: false, updatedAt: 0 };

  const prevCcqMap = new Map((day.bccsCcqItems || []).filter(x => x && x.id).map(x => [x.id, { ...x }]));
  const norm = normalizeSharedDaySlice(parsed);
  if (norm.ckDvReport && (!day.ckDvReport || (Number(norm.ckDvReport.uploadedAt) || 0) >= (Number(day.ckDvReport.uploadedAt) || 0))) {
    day.ckDvReport = norm.ckDvReport;
  }
  if (norm.sharedReports && typeof norm.sharedReports === "object") {
    const outSr = { ...(day.sharedReports || {}) };
    SHARED_REPORT_TYPES.forEach(t => {
      const sRep = norm.sharedReports[t];
      if (sRep && (!outSr[t] || (Number(sRep.uploadedAt) || 0) >= (Number(outSr[t].uploadedAt) || 0))) {
        outSr[t] = sRep;
      }
    });
    day.sharedReports = sanitizeSharedReports(outSr);
  }
  const isSt = isRealStaffAccount();
  const isByMgr = !!(sharedNode && sharedNode.byManager);
  if (Array.isArray(norm.cardPool) && norm.cardPool.length) {
    const outPool = [...(day.cardPool || [])];
    const byId = new Map(outPool.map((x, idx) => [x.id, idx]));
    norm.cardPool.forEach(x => {
      if (!byId.has(x.id)) {
        byId.set(x.id, outPool.length);
        outPool.push(x);
      } else {
        const idx = byId.get(x.id);
        const ex = outPool[idx];
        if (ex && (isByMgr || (ex.owner < 0 && x.owner >= 0))) {
          outPool[idx] = { ...ex, owner: x.owner, ownerName: isByMgr ? (x.ownerName ?? "") : (x.ownerName || ex.ownerName), detail: x.detail || ex.detail };
        }
      }
    });
    day.cardPool = sanitizeCardPool(outPool);
  }
  let ccqAdjusted = false;
  let needsPushBack = false;
  if (Array.isArray(norm.bccsCcqItems) && norm.bccsCcqItems.length) {
    const incById = new Map(norm.bccsCcqItems.filter(x => x && x.id).map(x => [x.id, x]));
    const hijackedCcqIds = new Set();
    const outCcq = (day.bccsCcqItems || []).map(x => {
      if (!x || !x.id || !incById.has(x.id)) return x;
      const incIt = incById.get(x.id);
      const prevDecided = ((x.status === "applied" && x.assignedStaffIdx >= 0) || x.status === "skipped");
      const differs = (incIt.status !== x.status || incIt.assignedStaffIdx !== x.assignedStaffIdx);
      if (!isSt && !isByMgr && prevDecided && differs) {
        needsPushBack = true;
        hijackedCcqIds.add(x.id);
        return x;
      }
      return JSON.parse(JSON.stringify(incIt));
    });
    const curIds = new Set(outCcq.filter(x => x && x.id).map(x => x.id));
    norm.bccsCcqItems.forEach(x => { if (x && x.id && !curIds.has(x.id)) outCcq.push(x); });
    day.bccsCcqItems = outCcq;

    const nextById = new Map(outCcq.filter(x => x && x.id).map(x => [x.id, x]));
    const stSet = isSt ? new Set((typeof getStaffWriterSlots === "function" && mkOpt && dkOpt) ? getStaffWriterSlots(mkOpt, dkOpt) : [getActiveStaffSelfEditIdx(mkOpt, Number(dkOpt))].filter(x => x >= 0)) : null;
    nextById.forEach((nIt, id) => {
      const pIt = prevCcqMap.get(id);
      if (pIt && pIt.status === "applied" && pIt.assignedStaffIdx >= 0 && (nIt.status !== "applied" || nIt.assignedStaffIdx !== pIt.assignedStaffIdx)) {
        const oldS = pIt.assignedStaffIdx;
        if (!stSet || stSet.has(oldS)) {
          day.vals.dv098[oldS] = clampMoneyInt((Number(day.vals.dv098[oldS]) || 0) - clampMoneyInt(pIt.amount));
          day.splitBM = null; day.splitDV = null; ccqAdjusted = true;
        }
      }
    });
    if (mkOpt && dkOpt && (cloudRemoteDayStaffCache?.[mkOpt]?.[String(dkOpt)] || (isSt && cloudRemoteDaySlotProjCache?.[mkOpt]?.[String(dkOpt)]))) {
      const stMap = cloudRemoteDayStaffCache?.[mkOpt]?.[String(dkOpt)] || {};
      const slotProjMap = isSt ? (cloudRemoteDaySlotProjCache?.[mkOpt]?.[String(dkOpt)] || {}) : {};
      for (let s = 0; s <= 8; s++) {
        if (isSt && (!stSet || !stSet.has(s))) continue;
        if (!isSt && (Number(day.slotMergedAt?.[String(s)]) || 0) <= 0) continue;
        const pStr = stMap[String(s)]?.payload || (isSt ? slotProjMap[String(s)]?.payload : undefined);
        if (typeof pStr !== "string") continue;
        try {
          const sp = JSON.parse(pStr);
          if (!Array.isArray(sp?.ccqApplied)) continue;
          sp.ccqApplied.forEach((/** @type {any} */ c) => {
            const pIt = c && c.id ? prevCcqMap.get(c.id) : null;
            const nIt = c && c.id ? nextById.get(c.id) : null;
            const conflicting = !!(nIt && ((nIt.status === "applied" && nIt.assignedStaffIdx !== s) || nIt.status === "skipped"));
            if (!conflicting) return;
            const amt = clampMoneyInt(c.amount);
            const pendingToDecided = (!pIt || pIt.status === "pending") && (!isSt || (amt > 0 && clampMoneyInt(day.vals.dv098[s]) >= amt));
            const unsubtractedHijack = !!(hijackedCcqIds.has(c.id)
              && amt > 0
              && clampMoneyInt(sp.vals?.dv098) >= amt
              && clampMoneyInt(day.vals.dv098[s]) >= clampMoneyInt(sp.vals?.dv098));
            if (pendingToDecided || unsubtractedHijack) {
              day.vals.dv098[s] = clampMoneyInt((Number(day.vals.dv098[s]) || 0) - amt);
              day.splitBM = null; day.splitDV = null; ccqAdjusted = true;
            }
          });
        } catch (e) { swallow(e, "06-remote-apply:535"); }
      }
    }
  }
  day.sharedMergedAt = nodeTs;
  if (!isRealStaffAccount() && !(typeof managerPreviewStaffMode !== "undefined" && managerPreviewStaffMode)
      && day.sharedReports?.bccs?.text && typeof buildHd098FromLines === "function") {
    const bccsTs = Number(day.sharedReports.bccs.uploadedAt) || 0;
    const hdTs = Number(day.hd098?.uploadedAt) || 0;
    if (!day.hd098 || bccsTs > hdTs) {
      try {
        const hdLines = day.sharedReports.bccs.text.split(/\r?\n/).filter((/** @type {string} */ l) => l.trim());
        const res = buildHd098FromLines(hdLines);
        if (res && Array.isArray(res.rows) && res.rows.length) {
          day.hd098 = sanitizeHd098Obj({
            rows: res.rows,
            period: res.period,
            fileName: day.sharedReports.bccs.fileName || "",
            total: res.totalReport,
            uploadedAt: bccsTs || getCloudNowMs()
          });
        }
      } catch (e) { swallow(e, "06-remote-apply:557"); }
    }
  }
  if (!isRealStaffAccount() && !(typeof managerPreviewStaffMode !== "undefined" && managerPreviewStaffMode)
      && typeof upsertCrmNote === "function") {
    const excluded = Array.isArray(day.ckDvReport?.excludedItems) ? day.ckDvReport.excludedItems : [];
    const crmItems = excluded.filter((/** @type {any} */ it) => it && (it.crm || (typeof isCrmDepositAcc === "function" && isCrmDepositAcc(it.counterAcc))));
    if (crmItems.length) upsertCrmNote(day, crmItems);
  }
  return { day: extractDayForCloud(day), applied: true, updatedAt: nodeTs, ccqAdjusted, needsPushBack };
}
