// V22.1: tách từ 06-remote-apply-p2.js, 06-remote-apply.js để các module không còn vòng phụ thuộc (bỏ cổng core/ports.js).
// Gồm: applyRemoteDayStaffGroup, applyRemoteDaySharedNode, scheduleSafeRemoteUIRefresh, overlayCachedStaffAndSharedOnDay, applySharedOverlayToDay
import { invalidatePerfCaches } from "../core/01-core-dialogs-state-p2.js";
import { ensureMonth } from "../core/02-month-day-calc.js";
import { getChunkFnSync } from "../core/chunk-loader.js";
import { readStaffPendingSlots, swallow } from "../core/diag.js";
import { isRealStaffAccount } from "../core/session-role.js";
import { emitSignal } from "../core/signals.js";
import { getActiveStaffSelfEditIdx, getStaffWriterSlots } from "../core/staff-self-edit.js";
import { showQuickToast } from "../core/ui-toast.js";
import { updateAuthButtons } from "../app-lock/05-update-auth-buttons.js";
import { SHARED_REPORT_TYPES } from "../pure/app-constants.js";
import { CLOUD_CLIENT_ID } from "../pure/app-keys.js";
import { clampMoneyInt, createEmptyDay, isValidDayKey, isValidMonthKey, sanitizeCardPool, sanitizeHd098Obj } from "../pure/data-sanitize.js";
import { isCrmDepositAcc } from "../pure/report-bank-text.js";
import { dayHasUnprunedHeavyDetails, extractDayForCloud, sanitizeSharedReports, stripDayHeavyDetails } from "../pure/sync-core.js";
import { mergeDayThreeWay } from "../pure/sync-merge.js";
import { applyStaffSlotOverlayToDay, extractStaffSlotSlice, hasStaffSlotContent, normalizeSharedDaySlice, scrubDayForStaffRole } from "../pure/sync-slot-projection.js";
import { buildHd098FromLines } from "../pure/hd098-lines.js";
import { upsertCrmNote } from "../core/report-queries.js";
import { cloudLastSharedSyncedMap, cloudLastSlotSyncedMap, cloudLastSyncedMap, cloudPendingRemoteRender, cloudRemoteDaySharedCache, cloudRemoteDaySlotProjCache, cloudRemoteDayStaffCache, cloudStaffSlotPushBackKeys, setCloudPendingRemoteRender } from "../state/cloud-sync.js";
import { managerPreviewStaffMode } from "../state/session.js";
import { noteRemoteStaffSlotArrival } from "../core/cloud-marks.js";
import { isAuthenticatedCloudManager } from "../core/manager-guard.js";
import { isMonthPendingPruneOrPruned } from "./01-cloud-config-core.js";
import { readPendingPruneMonths } from "../core/cloud-pending.js";
import { getCloudNowMs } from "../core/cloud-clock.js";
import { ensureRemoteMonthContainer } from "./06-remote-apply.js";
import { isUserCurrentlyTyping } from "../core/active-input.js";
import { slotOf } from "../pure/day-staff.js";
import { noteRemoteDayMoneyChange } from "../core/merge-split.js";
import { isMgrSlotEdited, mergeStaffNodeIntoEditedSlot } from "./06b-mgr-slot-merge.js";
import { isUnsentOwnCcqChoice, listStaffReleasedCcq, releaseCcqItems, syncedCcqById } from "../pure/ccq-release.js";

/**
 * V28.1: tin của máy khác xếp hàng trong lúc máy này đang gửi, mà bản máy này vừa ghi còn mới hơn (đã gộp tin đó): bỏ qua,
 * không thì danh sách CK DV vừa nạp lùi về bản cũ và khoản vừa chọn bị bỏ.
 * @param {CloudPayloadNode | null | undefined} own @param {CloudPayloadNode} node
 */
const isOlderThanOwnNode = (own, node) => !!own && own.clientId === CLOUD_CLIENT_ID && (Number(node.updatedAt) || 0) < (Number(own.updatedAt) || 0);

/**
 * @param {string} mk
 * @param {string} dk
 * @param {Record<string, HniStaffSlotNode>} slotMap
 * @param {boolean} [isPartial]
 * @param {boolean} [forceSelfClientOpt]
 * @param {string} [mgrBaseStrOpt] V25.5: bản ngày TRƯỚC khi Quản lý sửa (bản NV tới trong lúc đang đẩy), để gộp 3 chiều thay vì lấy cả cột NV
 */
export function applyRemoteDayStaffGroup(mk, dk, slotMap, isPartial, forceSelfClientOpt, mgrBaseStrOpt) {
  if (!isValidMonthKey(mk) || !isValidDayKey(dk) || !slotMap || typeof slotMap !== "object") {
    return { changed: false, needsPushBack: false };
  }
  if (!cloudRemoteDayStaffCache[mk]) cloudRemoteDayStaffCache[mk] = {};
  const own = cloudRemoteDayStaffCache[mk][String(dk)] || {};
  slotMap = Object.fromEntries(Object.entries(slotMap).map(([ks, node]) => [ks, node && isOlderThanOwnNode(own[ks], node) ? own[ks] : node]));
  if (isPartial) {
    const prev = (cloudRemoteDayStaffCache[mk][String(dk)] && typeof cloudRemoteDayStaffCache[mk][String(dk)] === "object")
      ? cloudRemoteDayStaffCache[mk][String(dk)]
      : {};
    cloudRemoteDayStaffCache[mk][String(dk)] = { ...prev, ...slotMap };
  } else {
    cloudRemoteDayStaffCache[mk][String(dk)] = slotMap;
  }
  const m = ensureRemoteMonthContainer(mk);
  const existingLocal = m.days[dk] || createEmptyDay();
  const localUndo = existingLocal.undoSnapshot || null;
  const localClean = extractDayForCloud(existingLocal);
  const localCleanStr = JSON.stringify(localClean);
  const isSt = isRealStaffAccount();
  const pendSet = new Set((isSt ? (readStaffPendingSlots()[`${mk}/${dk}`] || []) : []).map(Number));
  const baseStr = (!isSt && mgrBaseStrOpt) || cloudLastSyncedMap[`${mk}/day/${dk}`];
  let baseDayParsed = null;
  if (baseStr) { try { baseDayParsed = JSON.parse(baseStr); } catch (e) { swallow(e, "06-remote-apply:209"); } }
  const baseDayObj = baseDayParsed ? extractDayForCloud(baseDayParsed) : extractDayForCloud(createEmptyDay());
  let cur = isSt ? localClean : releaseCcqFromCachedShared(localClean, mk, dk, true);
  let anyApplied = false;
  let anyCcqAdjusted = false;
  let anyCkAdjusted = false;
  let updatedBaseFromSelf = null;
  const keepSelfSlots = new Set(pendSet);
  const activeSelfS = isSt ? getActiveStaffSelfEditIdx(mk, Number(dk)) : -1;
  if (activeSelfS >= 0) keepSelfSlots.add(activeSelfS);
  for (let s = 0; s <= 8; s++) {
    const node = slotMap[String(s)];
    if (!node || typeof node.payload !== "string") continue;
    const prevSlotPayload = cloudLastSlotSyncedMap[`${mk}/dayStaff/${dk}/${s}`];
    cloudLastSlotSyncedMap[`${mk}/dayStaff/${dk}/${s}`] = node.payload;
    const slotSliceDirty = pendSet.has(s) && JSON.stringify(extractStaffSlotSlice(localClean, s)) !== JSON.stringify(extractStaffSlotSlice(baseDayObj, s));
    const slotEmptyLocal = !pendSet.has(s) && !hasStaffSlotContent(localClean, s) && (Number(localClean.slotMergedAt?.[String(s)]) || 0) === 0;
    if (node.clientId === CLOUD_CLIENT_ID && !forceSelfClientOpt && !slotEmptyLocal) continue;
    if (slotSliceDirty) {
      if (!forceSelfClientOpt) continue;
      const ovBase = applyStaffSlotOverlayToDay(updatedBaseFromSelf || baseDayObj, s, node);
      if (ovBase.applied) {
        keepSelfSlots.add(s);
        cur = mergeDayThreeWay(baseDayObj, cur, ovBase.day, true, [s]).merged;
        updatedBaseFromSelf = extractDayForCloud(scrubDayForStaffRole(ovBase.day, Array.from(keepSelfSlots)));
        if (JSON.stringify(extractDayForCloud(cur)) !== localCleanStr) anyApplied = true;
        if (ovBase.ccqAdjusted) anyCcqAdjusted = true;
        if (ovBase.ckAdjusted) anyCkAdjusted = true;
      }
      continue;
    }
    const mgrSlotLocallyTouched = !isSt && !!baseDayParsed && isMgrSlotEdited(cur, baseDayObj, s, prevSlotPayload)
      && Math.max(1, Math.round(Number(node.updatedAt) || 0)) > (Number(cur.slotMergedAt?.[String(s)]) || 0);
    if (mgrSlotLocallyTouched) {
      const ovS = mergeStaffNodeIntoEditedSlot(cur, baseDayObj, s, node);
      if (ovS.applied) {
        cur = ovS.day;
        if (JSON.stringify(extractDayForCloud(cur)) !== localCleanStr) anyApplied = true;
        noteRemoteStaffSlotArrival(mk, dk, s);
        if (ovS.ccqAdjusted) anyCcqAdjusted = true;
        if (ovS.ckAdjusted) anyCkAdjusted = true;
      }
      continue;
    }
    const ov = applyStaffSlotOverlayToDay(cur, s, node);
    if (ov.applied) {
      cur = ov.day;
      anyApplied = true;
      if (!isSt) noteRemoteStaffSlotArrival(mk, dk, s); // V15.3
      if (ov.ccqAdjusted) anyCcqAdjusted = true;
      if (ov.ckAdjusted) anyCkAdjusted = true;
      if (isSt) {
        const ovBase2 = applyStaffSlotOverlayToDay(updatedBaseFromSelf || baseDayObj, s, node);
        if (ovBase2.applied) {
          keepSelfSlots.add(s);
          updatedBaseFromSelf = extractDayForCloud(scrubDayForStaffRole(ovBase2.day, Array.from(keepSelfSlots)));
        }
      }
    }
  }
  if (!anyApplied) return { changed: false, needsPushBack: false };
  if (!isSt) cur = releaseCcqFromCachedShared(cur, mk, dk);
  if (!isSt && (readPendingPruneMonths().includes(mk) || (isMonthPendingPruneOrPruned(mk) && !dayHasUnprunedHeavyDetails(localClean)))) {
    cur = extractDayForCloud(stripDayHeavyDetails(cur).day);
  }
  const finalStr = JSON.stringify(cur);
  cur.undoSnapshot = localUndo;
  m.days[dk] = cur;
  noteRemoteDayMoneyChange(mk, dk, localClean, cur);
  const changed = finalStr !== localCleanStr;
  const syncKey = `${mk}/day/${dk}`;
  const anySlotAdjusted = !!(anyCcqAdjusted || anyCkAdjusted);
  if (isSt && !anySlotAdjusted && (!baseStr
      ? localCleanStr === JSON.stringify(extractDayForCloud(createEmptyDay()))
      : baseStr === localCleanStr)) {
    cloudLastSyncedMap[syncKey] = finalStr;
  } else if (isSt && !anySlotAdjusted && updatedBaseFromSelf) {
    cloudLastSyncedMap[syncKey] = JSON.stringify(updatedBaseFromSelf);
  }
  const needsPushBack = (!isSt || anySlotAdjusted) && !cur.locked;
  if (isSt && anySlotAdjusted && !cur.locked) {
    getStaffWriterSlots(mk, dk).forEach((/** @type {number} */ ws) => {
      const slotKey = `${mk}/dayStaff/${dk}/${ws}`;
      const curSlStr = JSON.stringify(extractStaffSlotSlice(cur, ws));
      const cachedStStr = cloudRemoteDayStaffCache?.[mk]?.[String(dk)]?.[String(ws)]?.payload;
      if (curSlStr !== cachedStStr || cur.vals.dv098[ws] !== localClean.vals.dv098[ws]) {
        cloudStaffSlotPushBackKeys.add(slotKey);
      }
    });
  }
  return { changed, needsPushBack };
}
/** Phần chung của NV tới trước cột NV: cột vừa gộp xong thì xét lại khoản CCQ NV đã bỏ nhận.
 * V28.1: xét cả TRƯỚC khi gộp (beforeMerge): NV A bỏ nhận, NV B nhận khoản đó khi không có máy Quản lý mở. Cột của B gộp trước cột của A
 * thì khoản còn mang tên A, tiền của B bị trừ và mất ở cả hai nơi.
 * @param {HniDay} day @param {string} mk @param {string} dk @param {boolean} [beforeMerge] */
function releaseCcqFromCachedShared(day, mk, dk, beforeMerge) {
  const sh = cloudRemoteDaySharedCache?.[mk]?.[String(dk)];
  if (day.locked || !sh || sh.byManager || typeof sh.payload !== "string") return day;
  try { return releaseCcqItems(day, listStaffReleasedCcq(day, JSON.parse(sh.payload).bccsCcqItems, cloudRemoteDayStaffCache?.[mk]?.[String(dk)] || {}, beforeMerge)); } catch { return day; }
}
/**
 * @param {string} mk
 * @param {string} dk
 * @param {CloudPayloadNode | null} shNode
 */
export function applyRemoteDaySharedNode(mk, dk, shNode) {
  if (!isValidMonthKey(mk) || !isValidDayKey(dk) || !shNode || typeof shNode.payload !== "string") {
    return { changed: false, needsPushBack: false };
  }
  if (isMonthPendingPruneOrPruned(mk)) {
    return { changed: false, needsPushBack: false };
  }
  if (!cloudRemoteDaySharedCache[mk]) cloudRemoteDaySharedCache[mk] = {};
  if (isOlderThanOwnNode(cloudRemoteDaySharedCache[mk][String(dk)], shNode)) return { changed: false, needsPushBack: false };
  cloudRemoteDaySharedCache[mk][String(dk)] = shNode;
  cloudLastSharedSyncedMap[`${mk}/dayShared/${dk}`] = shNode.payload;
  if (shNode.clientId === CLOUD_CLIENT_ID) return { changed: false, needsPushBack: false };
  const m = ensureRemoteMonthContainer(mk);
  const existingLocal = m.days[dk] || createEmptyDay();
  const localUndo = existingLocal.undoSnapshot || null;
  const localClean = extractDayForCloud(existingLocal);
  const localCleanStr = JSON.stringify(localClean);
  const ov = applySharedOverlayToDay(localClean, shNode, mk, dk, true);
  if (!ov.applied && !ov.needsPushBack) return { changed: false, needsPushBack: false };
  const finalStr = JSON.stringify(ov.day);
  ov.day.undoSnapshot = localUndo;
  m.days[dk] = ov.day;
  const syncKey = `${mk}/day/${dk}`;
  const isSt = isRealStaffAccount();
  const needsPushBack = ((!isSt && (!!ov.needsPushBack || finalStr !== localCleanStr)) || (isSt && !!ov.ccqAdjusted)) && !ov.day.locked;
  if (isSt) {
    if (ov.ccqAdjusted && !ov.day.locked) {
      getStaffWriterSlots(mk, dk).forEach((/** @type {number} */ ws) => {
        const curSlStr = JSON.stringify(extractStaffSlotSlice(ov.day, ws));
        const cachedStStr = cloudRemoteDayStaffCache?.[mk]?.[String(dk)]?.[String(ws)]?.payload;
        const cachedProjStr = cloudRemoteDaySlotProjCache?.[mk]?.[String(dk)]?.[String(ws)]?.payload;
        if (ov.day.vals.dv098[ws] !== localClean.vals.dv098[ws]
            || (typeof cachedStStr === "string" && curSlStr !== cachedStStr)
            || (typeof cachedProjStr === "string" && curSlStr !== cachedProjStr)) {
          cloudStaffSlotPushBackKeys.add(`${mk}/dayStaff/${dk}/${ws}`);
        }
      });
    }
    if (!needsPushBack && !ov.ccqAdjusted
        && (!cloudLastSyncedMap[syncKey]
            ? localCleanStr === JSON.stringify(extractDayForCloud(createEmptyDay()))
            : cloudLastSyncedMap[syncKey] === localCleanStr)) {
      cloudLastSyncedMap[syncKey] = finalStr;
    }
  }
  return {
    changed: finalStr !== localCleanStr,
    needsPushBack
  };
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
  emitSignal("renderTabs");
  emitSignal("render");
  const hoModal = document.getElementById("handoverModal");
  if (hoModal && hoModal.classList.contains("open")) {
    getChunkFnSync("export", "renderHandoverStaffShiftPicker")?.();
    getChunkFnSync("export", "renderHandoverPreview")?.();
  }
  // V28.0: bảng Thẻ / CK DV đang mở cũng hiện ngay yêu cầu nhân viên vừa gửi. Đang chọn NV trong ô thì để yên.
  for (const [id, fn] of [["cardPickModal", "renderCardPickModal"], ["ckDvDetailModal", "renderCkDvDetailModal"]]) {
    const el = document.getElementById(id);
    if (el?.classList.contains("open") && document.activeElement?.tagName !== "SELECT") getChunkFnSync("reports", fn)?.();
  }
}

/**
 * @param {string} mk
 * @param {string | number} dk
 * @param {HniDay} dayObj
 * @param {Set<unknown>} [protectedSlotsOpt]
 * @param {{ base: HniDay, slots: Set<number> }} [mgrEdit] V27.3: các cột Quản lý đang sửa dở -> gộp từng ô thay vì lấy cả cột NV
 */
export function overlayCachedStaffAndSharedOnDay(mk, dk, dayObj, protectedSlotsOpt, mgrEdit) {
  let cur = extractDayForCloud(dayObj);
  let overlaid = false;
  let ccqAdjusted = false;
  let ckAdjusted = false;
  const staffMap = cloudRemoteDayStaffCache?.[mk]?.[String(dk)];
  if (staffMap && typeof staffMap === "object" && !cur.locked) {
    cur = releaseCcqFromCachedShared(cur, String(mk), String(dk), true);
    for (let s = 0; s <= 8; s++) {
      if (protectedSlotsOpt && protectedSlotsOpt.has(s)) continue;
      const node = staffMap[String(s)];
      if (!node || typeof node.payload !== "string") continue;
      const ts = Math.max(1, Math.round(Number(node.updatedAt) || 0));
      const ov = (mgrEdit && mgrEdit.slots.has(s) && ts > (Number(cur.slotMergedAt?.[String(s)]) || 0))
        ? mergeStaffNodeIntoEditedSlot(cur, mgrEdit.base, s, node)
        : applyStaffSlotOverlayToDay(cur, s, node);
      if (ov.applied) {
        cur = ov.day;
        overlaid = true;
        noteRemoteStaffSlotArrival(mk, dk, s); // V15.3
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
 * @param {CloudPayloadNode | null} sharedNode
 * @param {string | number} mkOpt
 * @param {any} dkOpt
 * @param {boolean} [isLiveDay] V28.1: dayRaw là ngày đang nhập trên máy (không phải bản Cloud đang dựng), lựa chọn CCQ chưa gửi được giữ lại
 */
export function applySharedOverlayToDay(dayRaw, sharedNode, mkOpt, dkOpt, isLiveDay = false) {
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
      const idx = byId.get(x.id);
      if (idx === undefined) {
        byId.set(x.id, outPool.length);
        outPool.push(x);
      } else {
        const ex = outPool[idx];
        if (ex && (isByMgr || (ex.owner < 0 && x.owner >= 0))) {
          outPool[idx] = { ...ex, owner: x.owner, ownerName: isByMgr ? (x.ownerName ?? "") : (x.ownerName || ex.ownerName), detail: x.detail || ex.detail };
        }
      }
    });
    day.cardPool = sanitizeCardPool(outPool);
  }
  if (isSt && norm.ckTaken) {
    // V25.0: khoản CK DV các NV khác đã nhận (NV ghi kèm khi không có máy Quản lý mở); cột của mình giữ theo máy này
    const own = new Set((mkOpt && dkOpt) ? getStaffWriterSlots(mkOpt, dkOpt) : []);
    for (let s = 0; s <= 8; s++) if (norm.ckTaken[s] && !own.has(s)) day.ckClaims[s] = norm.ckTaken[s];
  }
  let ccqAdjusted = false;
  let needsPushBack = false;
  if (Array.isArray(norm.bccsCcqItems) && norm.bccsCcqItems.length) {
    const incById = new Map(norm.bccsCcqItems.filter(x => x && x.id).map(x => [x.id, x]));
    const hijackedCcqIds = new Set();
    // V28.1: máy NV cũng phải xét. Cột mình vừa gửi đã trừ tiền khoản bỏ nhận, trừ thêm lần nữa là DV 098 thành số âm.
    const released = (isSt || !isByMgr) ? listStaffReleasedCcq(day, norm.bccsCcqItems, cloudRemoteDayStaffCache?.[mkOpt]?.[String(dkOpt)] || {}) : new Map();
    const stSet = isSt ? new Set((mkOpt && dkOpt) ? getStaffWriterSlots(mkOpt, dkOpt) : [getActiveStaffSelfEditIdx(mkOpt, Number(dkOpt))].filter(x => x >= 0)) : null;
    const synced = syncedCcqById(isSt ? cloudLastSyncedMap[`${mkOpt}/day/${dkOpt}`] : "");
    const outCcq = (day.bccsCcqItems || []).map(x => {
      if (!x || !x.id || !incById.has(x.id)) return x;
      const incIt = incById.get(x.id);
      if (isLiveDay && stSet && isUnsentOwnCcqChoice(x, incIt, synced.get(x.id), stSet)) return x;
      const prevDecided = ((x.status === "applied" && slotOf(x.assignedStaffIdx) >= 0) || x.status === "skipped");
      const differs = (incIt.status !== x.status || incIt.assignedStaffIdx !== x.assignedStaffIdx);
      if (!isSt && !isByMgr && prevDecided && differs && !released.has(x.id)) {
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
    nextById.forEach((nIt, id) => {
      const pIt = prevCcqMap.get(id);
      if (released.has(id)) return; // cột NV đã trừ tiền khoản này rồi
      if (pIt && pIt.status === "applied" && slotOf(pIt.assignedStaffIdx) >= 0 && (nIt.status !== "applied" || nIt.assignedStaffIdx !== pIt.assignedStaffIdx)) {
        const oldS = slotOf(pIt.assignedStaffIdx);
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
          sp.ccqApplied.forEach((/** @type {Record<string, string>} */ c) => {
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
      && day.sharedReports?.bccs?.text) {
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
  if (!isRealStaffAccount() && !(typeof managerPreviewStaffMode !== "undefined" && managerPreviewStaffMode)) {
    const excluded = Array.isArray(day.ckDvReport?.excludedItems) ? day.ckDvReport.excludedItems : [];
    const crmItems = excluded.filter((it) => it && (it.crm || (isCrmDepositAcc(it.counterAcc))));
    if (crmItems.length) upsertCrmNote(day, crmItems);
  }
  return { day: extractDayForCloud(day), applied: true, updatedAt: nodeTs, ccqAdjusted, needsPushBack };
}
