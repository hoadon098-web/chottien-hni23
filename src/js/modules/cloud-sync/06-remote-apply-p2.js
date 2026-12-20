// Phần 2 của 06-remote-apply.js (V22.0: tách để mỗi file dưới 450 dòng code). File này chỉ import từ file gốc, file gốc không import ngược lại.
import { BM_ROWS, DV_ROWS } from "../pure/app-constants.js";
import { CLOUD_CLIENT_ID } from "../pure/app-keys.js";
import { dayHasUnprunedHeavyDetails, extractDayForCloud, stripDayHeavyDetails } from "../pure/sync-core.js";
import { applyStaffSlotOverlayToDay, extractSharedDaySlice, extractStaffSlotSlice, hasStaffSlotContent, scrubDayForStaffRole } from "../pure/sync-slot-projection.js";
import { mergeDayThreeWay } from "../pure/sync-merge.js";
import { createEmptyDay, isValidDayKey, isValidMonthKey } from "../pure/data-sanitize.js";
import { getCloudNowMs, isMonthPendingPruneOrPruned, readPendingPruneMonths } from "./01-cloud-config-core.js";
import { cloudLastSharedSyncedMap, cloudLastSlotSyncedMap, cloudLastSyncedMap, cloudRemoteDaySharedCache, cloudRemoteDaySlotProjCache, cloudRemoteDayStaffCache, cloudStaffSlotPushBackKeys, cloudUser, fbDb } from "../state/cloud-sync.js";
import { db } from "../state/core.js";
import { noteRemoteStaffSlotArrival } from "../undo-auth-admin/01-undo-redo.js";
import { getActiveStaffSelfEditIdx, getStaffWriterSlots, isRealStaffAccount, readStaffPendingSlots } from "../undo-auth-admin/06-staff-code-unlock.js";
import { getCloudStoreId, getSavedCloudConfig } from "./02-firebase-sdk-session.js";
import { managerPreviewStaffMode } from "../state/undo-auth-admin.js";
import { swallow } from "../core/diag.js";
import { applySharedOverlayToDay, ensureRemoteMonthContainer } from "./06-remote-apply.js";

/**
 * @param {any} mk
 * @param {any} dk
 * @param {Record<string, any>} slotMap
 * @param {boolean} [isPartial]
 * @param {boolean} [forceSelfClientOpt]
 */
export function applyRemoteDayStaffGroup(mk, dk, slotMap, isPartial, forceSelfClientOpt) {
  if (!isValidMonthKey(mk) || !isValidDayKey(dk) || !slotMap || typeof slotMap !== "object") {
    return { changed: false, needsPushBack: false };
  }
  if (!cloudRemoteDayStaffCache[mk]) cloudRemoteDayStaffCache[mk] = {};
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
  const isSt = typeof isRealStaffAccount === "function" && isRealStaffAccount();
  const pendSet = new Set((isSt && typeof readStaffPendingSlots === "function" ? (readStaffPendingSlots()[`${mk}/${dk}`] || []) : []).map(Number));
  const baseStr = cloudLastSyncedMap[`${mk}/day/${dk}`];
  let baseDayParsed = null;
  if (baseStr) { try { baseDayParsed = JSON.parse(baseStr); } catch (e) { swallow(e, "06-remote-apply:209"); } }
  const baseDayObj = baseDayParsed ? extractDayForCloud(baseDayParsed) : extractDayForCloud(createEmptyDay());
  let cur = localClean;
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
    const curSlotStr = !isSt ? JSON.stringify(extractStaffSlotSlice(cur, s)) : "";
    const mgrSlotLocallyTouched = !isSt && !cur.locked && !!baseDayParsed
      && curSlotStr !== JSON.stringify(extractStaffSlotSlice(baseDayObj, s))
      && curSlotStr !== prevSlotPayload
      && Math.max(1, Math.round(Number(node.updatedAt) || 0)) > (Number(cur.slotMergedAt?.[String(s)]) || 0);
    if (mgrSlotLocallyTouched) {
      const baseClone = JSON.parse(JSON.stringify(baseDayObj));
      if (baseClone.slotMergedAt && typeof baseClone.slotMergedAt === "object") delete baseClone.slotMergedAt[String(s)];
      const ovS = applyStaffSlotOverlayToDay(baseClone, s, node);
      if (ovS.applied) {
        cur = mergeDayThreeWay(baseDayObj, cur, ovS.day, false, -1).merged;
        if (JSON.stringify(extractDayForCloud(cur)) !== localCleanStr) anyApplied = true;
        if (typeof noteRemoteStaffSlotArrival === "function") noteRemoteStaffSlotArrival(mk, dk, s);
        if (ovS.ccqAdjusted) anyCcqAdjusted = true;
        if (ovS.ckAdjusted) anyCkAdjusted = true;
      }
      continue;
    }
    const ov = applyStaffSlotOverlayToDay(cur, s, node);
    if (ov.applied) {
      cur = ov.day;
      anyApplied = true;
      if (!isSt && typeof noteRemoteStaffSlotArrival === "function") noteRemoteStaffSlotArrival(mk, dk, s); // V15.3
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
  if (!isSt && (readPendingPruneMonths().includes(mk) || (isMonthPendingPruneOrPruned(mk) && !dayHasUnprunedHeavyDetails(localClean)))) {
    cur = extractDayForCloud(stripDayHeavyDetails(cur).day);
  }
  const finalStr = JSON.stringify(cur);
  cur.undoSnapshot = localUndo;
  m.days[dk] = cur;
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
  if (isSt && anySlotAdjusted && !cur.locked && typeof getStaffWriterSlots === "function") {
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
/**
 * @param {any} mk
 * @param {any} dk
 * @param {any} shNode
 */
export function applyRemoteDaySharedNode(mk, dk, shNode) {
  if (!isValidMonthKey(mk) || !isValidDayKey(dk) || !shNode || typeof shNode.payload !== "string") {
    return { changed: false, needsPushBack: false };
  }
  if (isMonthPendingPruneOrPruned(mk)) {
    return { changed: false, needsPushBack: false };
  }
  if (!cloudRemoteDaySharedCache[mk]) cloudRemoteDaySharedCache[mk] = {};
  cloudRemoteDaySharedCache[mk][String(dk)] = shNode;
  cloudLastSharedSyncedMap[`${mk}/dayShared/${dk}`] = shNode.payload;
  if (shNode.clientId === CLOUD_CLIENT_ID) return { changed: false, needsPushBack: false };
  const m = ensureRemoteMonthContainer(mk);
  const existingLocal = m.days[dk] || createEmptyDay();
  const localUndo = existingLocal.undoSnapshot || null;
  const localClean = extractDayForCloud(existingLocal);
  const localCleanStr = JSON.stringify(localClean);
  const ov = applySharedOverlayToDay(localClean, shNode, mk, dk);
  if (!ov.applied && !ov.needsPushBack) return { changed: false, needsPushBack: false };
  const finalStr = JSON.stringify(ov.day);
  ov.day.undoSnapshot = localUndo;
  m.days[dk] = ov.day;
  const syncKey = `${mk}/day/${dk}`;
  const isSt = typeof isRealStaffAccount === "function" && isRealStaffAccount();
  const needsPushBack = ((!isSt && (!!ov.needsPushBack || finalStr !== localCleanStr)) || (isSt && !!ov.ccqAdjusted)) && !ov.day.locked;
  if (isSt) {
    if (ov.ccqAdjusted && !ov.day.locked && typeof getStaffWriterSlots === "function") {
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
/**
 * @param {HniDay} obj
 * @param {HniDay} baseObj
 * @param {number} nowTs
 * @param {boolean} forceAll
 * @param {string} mkOpt
 * @param {string} dkOpt
 */
export function stampManagerMergedTimestamps(obj, baseObj, nowTs, forceAll, mkOpt, dkOpt) {
  if (!obj || typeof obj !== "object") return;
  if (!obj.slotMergedAt || typeof obj.slotMergedAt !== "object" || Array.isArray(obj.slotMergedAt)) obj.slotMergedAt = {};
  const ts = Math.max(1, Math.round(Number(nowTs) || getCloudNowMs()));
  const remoteStaffMap = (mkOpt && dkOpt && cloudRemoteDayStaffCache && cloudRemoteDayStaffCache[mkOpt])
    ? (cloudRemoteDayStaffCache[mkOpt][String(dkOpt)] || null)
    : null;
  const remoteSharedTs = (mkOpt && dkOpt && cloudRemoteDaySharedCache && cloudRemoteDaySharedCache[mkOpt])
    ? Math.round(Number(cloudRemoteDaySharedCache[mkOpt][String(dkOpt)]?.updatedAt) || 0)
    : 0;
  if (obj.locked || forceAll) {
    for (let s = 0; s <= 8; s++) {
      const ks = String(s);
      const rTs = Math.round(Number(remoteStaffMap?.[ks]?.updatedAt) || 0);
      obj.slotMergedAt[ks] = Math.max(Number(obj.slotMergedAt[ks]) || 0, ts, rTs);
    }
    obj.sharedMergedAt = Math.max(Number(obj.sharedMergedAt) || 0, ts, remoteSharedTs);
    return;
  }
  const base = baseObj || createEmptyDay();
  for (let s = 0; s <= 8; s++) {
    const ks = String(s);
    let touched = JSON.stringify(obj.staffDenoms?.[s]) !== JSON.stringify(base.staffDenoms?.[s])
      || (obj.staffNotes?.[s] || "") !== (base.staffNotes?.[s] || "")
      || (obj.staffShifts?.[s] || "ca2") !== (base.staffShifts?.[s] || "ca2")
      || JSON.stringify(obj.staffConfirms?.[s] || null) !== JSON.stringify(base.staffConfirms?.[s] || null)
      || JSON.stringify(obj.ckClaims?.[s] || []) !== JSON.stringify(base.ckClaims?.[s] || [])
      || JSON.stringify(obj.cardClaims?.[s] || []) !== JSON.stringify(base.cardClaims?.[s] || []);
    if (!touched) {
      touched = [...BM_ROWS, ...DV_ROWS].some(r => (Number(obj.vals?.[r.key]?.[s]) || 0) !== (Number(base.vals?.[r.key]?.[s]) || 0));
    }
    if (!touched) {
      const slotCards = (/** @type {any} */ arr) => (Array.isArray(arr) ? arr : []).filter(it => it && Number(it.staffIdx) === s);
      touched = JSON.stringify(slotCards(obj.cardItems)) !== JSON.stringify(slotCards(base.cardItems));
    }
    if (touched) {
      const rTs = Math.round(Number(remoteStaffMap?.[ks]?.updatedAt) || 0);
      // V20.1: đã có bản NV trên Cloud mà máy này đã đọc -> chỉ đánh dấu "đã gộp tới" đúng mốc bản NV đó.
      // Trước đây lấy giờ hiện tại của máy QL: bản NV MỚI HƠN ghi lên trong lúc QL đang gộp (chưa kịp đọc)
      // có mốc nhỏ hơn giờ QL nên bị coi là đã gộp và bị xóa -> mất lần sửa thứ 2 của NV.
      obj.slotMergedAt[ks] = Math.max(Number(obj.slotMergedAt[ks]) || 0, rTs > 0 ? rTs : ts);
    }
  }
  if (JSON.stringify(extractSharedDaySlice(obj)) !== JSON.stringify(extractSharedDaySlice(base))) {
    obj.sharedMergedAt = Math.max(Number(obj.sharedMergedAt) || 0, ts, remoteSharedTs);
  }
}
/**
 * @param {any} mk
 * @param {any} dk
 * @param {number} slot
 */
export function clearCloudStaffSlotOverlay(mk, dk, slot) {
  const s = Number(slot);
  if (!isValidMonthKey(mk) || !isValidDayKey(dk) || !Number.isInteger(s) || s < 0 || s > 8) return;
  const ks = String(s);
  const dKeyStr = String(dk);
  const rTs = Math.round(Number(cloudRemoteDayStaffCache?.[mk]?.[dKeyStr]?.[ks]?.updatedAt) || 0);
  if (cloudRemoteDayStaffCache?.[mk]?.[dKeyStr]) {
    delete cloudRemoteDayStaffCache[mk][dKeyStr][ks];
  }
  delete cloudLastSlotSyncedMap[`${mk}/dayStaff/${dKeyStr}/${ks}`];
  const dayObj = db?.[mk]?.days?.[dk];
  if (dayObj && typeof dayObj === "object") {
    if (!dayObj.slotMergedAt || typeof dayObj.slotMergedAt !== "object" || Array.isArray(dayObj.slotMergedAt)) dayObj.slotMergedAt = {};
    dayObj.slotMergedAt[ks] = Math.max(Number(dayObj.slotMergedAt[ks]) || 0, getCloudNowMs(), rTs);
  }
  if (fbDb && cloudUser && !isRealStaffAccount() && !managerPreviewStaffMode) {
    try {
      const storeId = getCloudStoreId(getSavedCloudConfig());
      fbDb.ref(`stores/${storeId}/months/${mk}/dayStaff/${dKeyStr}/${ks}`).remove().catch(() => {});
    } catch (e) { swallow(e, "06-remote-apply:422"); }
  }
}
