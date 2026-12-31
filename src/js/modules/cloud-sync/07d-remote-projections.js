// V30.0: phần NHẬN của bản chiếu (tách từ 07-staff-projections.js): máy Nhân viên áp metaStaff, dayPublic, daySlots Quản lý gửi xuống.
import { catchUpManagerSlotEdit, keepNewerKnownShared, ownSlotIfProjectionStale } from "./13b-staff-slot-catchup.js";
import { readStaffPendingSlots, swallow } from "../core/diag.js";
import { isRealStaffAccount } from "../core/session-role.js";
import { noteRemoteDelta } from "../core/undo-remote-delta.js";
import { showQuickToast } from "../core/ui-toast.js";
import { getActiveStaffSelfEditIdx, getStaffWriterSlots } from "../core/staff-self-edit.js";
import { hasSingleDayMeaningfulData } from "../pure/day-has-data.js";
import { createEmptyDay, isValidDayKey, isValidMonthKey } from "../pure/data-sanitize.js";
import { hasStaffSlotMeaningfulDiff } from "../pure/sync-conflicts.js";
import { extractDayForCloud, extractDayPublicForCloud, extractMonthMetaStaffForCloud } from "../pure/sync-core.js";
import { mergeDayThreeWay } from "../pure/sync-merge.js";
import { buildDayFromPublicAndSlotProjection, extractStaffSlotSlice, scrubDayForStaffRole } from "../pure/sync-slot-projection.js";
import { cloudLastSyncedMap, cloudRemoteDayPublicCache, cloudRemoteDaySlotProjCache, cloudRemoteDayStaffCache, cloudStaffSlotPushBackKeys } from "../state/cloud-sync.js";
import { sendLateSubmitToCloud } from "../admin/04-send-late-submit-to-cloud.js";
import { saveCloudConflictBackup } from "./03-persist-cloud-base-map.js";
import { ensureRemoteMonthContainer } from "./06-remote-apply.js";
import { overlayCachedStaffAndSharedOnDay } from "./06-schedule-safe-remote-uirefresh.js";
import { rememberCloud } from "../state/cloud-known.js";

/**
 * @param {Record<string, any>} rawMonths
 */
export function scrubLegacyMonthsForStaff(rawMonths) {
  if (!rawMonths || typeof rawMonths !== "object") return rawMonths;
  /** @type {Record<string, unknown>} */
  const out = {};
  Object.keys(rawMonths).forEach(mk => {
    if (!isValidMonthKey(mk) || !rawMonths[mk] || typeof rawMonths[mk] !== "object") return;
    const rm = rawMonths[mk];
    /** @type {Record<string, any>} */
    const cleanM = {};
    if (rm.meta && typeof rm.meta.payload === "string") {
      try {
        const metaParsed = JSON.parse(rm.meta.payload);
        cleanM.metaStaff = { ...rm.meta, payload: JSON.stringify(extractMonthMetaStaffForCloud(metaParsed)) };
      } catch (e) { swallow(e, "07-staff-projections:199"); }
    }
    cleanM.__v101Projection = true;
    cleanM.dayPublic = {};
    cleanM.daySlots = {};
    cleanM.dayShared = (rm.dayShared && typeof rm.dayShared === "object") ? rm.dayShared : {};
    cleanM.dayStaff = {};
    const mySlot = getActiveStaffSelfEditIdx(mk);
    if (rm.days && typeof rm.days === "object") {
      Object.keys(rm.days).forEach(dk => {
        if (!isValidDayKey(dk) || !rm.days[dk] || typeof rm.days[dk].payload !== "string") return;
        try {
          const dParsed = JSON.parse(rm.days[dk].payload);
          cleanM.dayPublic[dk] = { ...rm.days[dk], payload: JSON.stringify(extractDayPublicForCloud(dParsed)), locked: !!dParsed.locked };
          if (mySlot >= 0) {
            if (!cleanM.daySlots[String(mySlot)]) cleanM.daySlots[String(mySlot)] = {};
            cleanM.daySlots[String(mySlot)][dk] = { ...rm.days[dk], payload: JSON.stringify(extractStaffSlotSlice(dParsed, mySlot)) };
          }
        } catch (e) { swallow(e, "07-staff-projections:217"); }
      });
    }
    if (mySlot >= 0 && rm.dayStaff && typeof rm.dayStaff === "object") {
      Object.keys(rm.dayStaff).forEach(dk => {
        if (rm.dayStaff[dk]?.[String(mySlot)]) {
          cleanM.dayStaff[dk] = { [String(mySlot)]: rm.dayStaff[dk][String(mySlot)] };
        }
      });
    }
    out[mk] = cleanM;
  });
  return out;
}

/**
 * @param {string} mk
 * @param {CloudPayloadNode | null} metaStaffNode
 */
export function applyRemoteMetaStaffNode(mk, metaStaffNode) {
  if (!isValidMonthKey(mk) || !metaStaffNode || typeof metaStaffNode.payload !== "string") return { changed: false, needsPushBack: false };
  const m = ensureRemoteMonthContainer(mk);
  const metaKey = `${mk}/meta`;
  try {
    const parsed = JSON.parse(metaStaffNode.payload);
    const sanitizedStaffMeta = extractMonthMetaStaffForCloud(parsed);
    const nextMetaStr = JSON.stringify(sanitizedStaffMeta);
    const curLocalSnap = JSON.stringify(extractMonthMetaStaffForCloud(m));
    m.defaultSatSubmit = sanitizedStaffMeta.defaultSatSubmit;
    m.holidays = sanitizedStaffMeta.holidays;
    m.staff = sanitizedStaffMeta.staff.map(st => ({ ...st, erpCode: "" }));
    rememberCloud("base", [metaKey], nextMetaStr);
    return { changed: curLocalSnap !== nextMetaStr, needsPushBack: false };
  } catch {
    return { changed: false, needsPushBack: false };
  }
}

/** @param {CloudPayloadNode} projNode @param {CloudPayloadNode | undefined} sentNode bản cột mình đã gửi @param {HniDay} day @param {number} slot */
function isProjCcqStale(projNode, sentNode, day, slot) {
  const projTs = typeof projNode.slotMergedAt === "number" ? projNode.slotMergedAt : (Number(projNode.updatedAt) || 0);
  if (sentNode && projTs < (Number(sentNode.updatedAt) || 0)) return false;
  try {
    const claimed = new Set((JSON.parse(String(projNode.payload))?.ccqApplied || []).map((/** @type {HniCcqItem} */ c) => c?.id));
    return (day.bccsCcqItems || []).some((x) => claimed.has(x.id) && (x.status === "skipped" || (x.status === "applied" && x.assignedStaffIdx !== slot)));
  } catch (e) { swallow(e, "07-staff-projections:ccq"); return false; }
}

/**
 * @param {string} mk
 * @param {string | number} dk
 * @param {HniDay} remoteDayRaw
 * @param {HniDay} baseDayObj
 * @param {boolean} hasLocalChanges
 * @param {HniDay} localClean
 * @param {string} localCleanStr
 * @param {unknown} localUndo
 * @param {number} keepSlot
 * @param {any[]} writerSlots
 */
export function finalizeStaffDayMerge(mk, dk, remoteDayRaw, baseDayObj, hasLocalChanges, localClean, localCleanStr, localUndo, keepSlot, writerSlots, remoteSlotKnown = true, hasBase = true) {
  if (hasBase) remoteDayRaw = keepNewerKnownShared(remoteDayRaw, baseDayObj);
  const preAdjDayObj = extractDayForCloud(scrubDayForStaffRole(remoteDayRaw, keepSlot));
  const preAdjBaseStr = JSON.stringify(preAdjDayObj);
  const ovRes = overlayCachedStaffAndSharedOnDay(mk, dk, remoteDayRaw);
  const remoteDay = ovRes.day;
  // Bản chiếu cột mình còn ghi khoản CCQ đã thuộc người khác: số trên máy đã đúng, cần gửi lại để Cloud bỏ khoản đó.
  const projNode = remoteDay.locked ? null : cloudRemoteDaySlotProjCache?.[mk]?.[String(dk)]?.[String(keepSlot)];
  const anyCcqAdjusted = !!(ovRes.ccqAdjusted || (projNode && isProjCcqStale(projNode, cloudRemoteDayStaffCache?.[mk]?.[String(dk)]?.[String(keepSlot)], remoteDay, keepSlot)));
  const anyCkAdjusted = !!ovRes.ckAdjusted;
  const anySlotAdjusted = anyCcqAdjusted || anyCkAdjusted;
  const remoteBaseStr = JSON.stringify(extractDayForCloud(scrubDayForStaffRole(remoteDay, keepSlot)));
  let finalDay;
  if (writerSlots.length > 0 && hasLocalChanges && localCleanStr !== remoteBaseStr) {
    if (!remoteDay.locked) {
      const effBaseObj = scrubDayForStaffRole(baseDayObj, keepSlot);
      finalDay = scrubDayForStaffRole(mergeDayThreeWay(effBaseObj, localClean, remoteDay, true, writerSlots).merged, writerSlots);
    } else {
      // V18.5: chỉ báo "số gửi sau khóa sổ" khi CHẮC CHẮN NV có sửa mà chưa gửi:
      // - phải biết số thật của ô NV trên Cloud (chưa nhận daySlots và máy mất mốc đồng bộ thì ô NV
      //   tạm coi là trống -> trước đây báo nhầm dù NV không sửa gì, VD "kê nộp 160.000 đ");
      // - ô NV trên máy phải khác mốc đồng bộ gần nhất (khác Cloud chỉ vì QL sửa/khóa thì không báo).
      if (remoteSlotKnown
          && (!hasBase || hasStaffSlotMeaningfulDiff(localClean, baseDayObj, writerSlots))
          && hasStaffSlotMeaningfulDiff(localClean, remoteDay, writerSlots)) {
        saveCloudConflictBackup(mk, dk, localClean, "Ngày đã được KHÓA SỔ trên Cloud — số liệu nhập trên máy này chưa kịp đồng bộ");
        try {
          Promise.resolve(sendLateSubmitToCloud(mk, dk, JSON.stringify(localClean), "Ngày đã khóa sổ trên Cloud trước khi máy này gửi kịp")).then(ok => {
            if (isRealStaffAccount()) showQuickToast(ok
              ? `🔒 Ngày ${dk} đã khóa sổ trước khi số bạn vừa nhập kịp lưu. Số đó đã gửi riêng cho Quản lý, hãy báo Quản lý kiểm tra.`
              : `⚠️ Ngày ${dk} đã khóa sổ, số bạn vừa nhập chưa gửi được. Bản trên máy đã cất vào ⛑️ Sao lưu xung đột, hãy báo Quản lý.`);
          }).catch(e => swallow(e, "07-staff-projections:late-toast"));
        } catch (e) { swallow(e, "07-staff-projections:303"); }
      }
      finalDay = scrubDayForStaffRole(remoteDay, keepSlot);
    }
  } else {
    finalDay = scrubDayForStaffRole(remoteDay, keepSlot);
  }
  const finalCleanStr = JSON.stringify(extractDayForCloud(finalDay));
  finalDay.undoSnapshot = localUndo;
  ensureRemoteMonthContainer(mk).days[dk] = finalDay;
  noteRemoteDelta(mk, dk, localCleanStr, finalCleanStr);
  const dKey = `${mk}/day/${dk}`;
  const needsPushBack = !!(anySlotAdjusted && !finalDay.locked && isRealStaffAccount() && writerSlots.length > 0);
  if (!anySlotAdjusted) {
    rememberCloud("base", [dKey], remoteBaseStr);
  } else {
    rememberCloud("base", [dKey], preAdjBaseStr);
    if (needsPushBack) {
      writerSlots.forEach((ws) => {
        const slotKey = `${mk}/dayStaff/${dk}/${ws}`;
        const curSlStr = JSON.stringify(extractStaffSlotSlice(finalDay, ws));
        const preSlStr = JSON.stringify(extractStaffSlotSlice(preAdjDayObj, ws));
        const cachedStStr = cloudRemoteDayStaffCache?.[mk]?.[String(dk)]?.[String(ws)]?.payload;
        const cachedProjStr = cloudRemoteDaySlotProjCache?.[mk]?.[String(dk)]?.[String(ws)]?.payload;
        if (curSlStr !== preSlStr
            || ((ws === keepSlot || finalDay.vals.dv098[ws] !== localClean.vals.dv098[ws])
                && ((typeof cachedStStr === "string" && curSlStr !== cachedStStr)
                    || (typeof cachedProjStr === "string" && curSlStr !== cachedProjStr)))) {
          cloudStaffSlotPushBackKeys.add(slotKey);
        }
      });
    }
  }
  return { changed: finalCleanStr !== localCleanStr, needsPushBack };
}

/**
 * @param {string} mk
 * @param {string} dk
 * @param {CloudPayloadNode | null} pubNode
 */
export function applyRemoteDayPublicNode(mk, dk, pubNode) {
  if (!isValidMonthKey(mk) || !isValidDayKey(dk) || !pubNode || typeof pubNode.payload !== "string") return { changed: false, needsPushBack: false };
  const m = ensureRemoteMonthContainer(mk);
  const baseDayStr = cloudLastSyncedMap[`${mk}/day/${dk}`];
  try {
    const pubObj = JSON.parse(pubNode.payload);
    const existingLocal = m.days[dk] || createEmptyDay();
    const localClean = extractDayForCloud(existingLocal);
    const localCleanStr = JSON.stringify(localClean);
    const mySlot = getActiveStaffSelfEditIdx(mk, Number(dk));
    const writerSlots = getStaffWriterSlots(mk, dk);
    const baseDayObj = baseDayStr ? extractDayForCloud(JSON.parse(baseDayStr)) : extractDayForCloud(createEmptyDay());
    const slotProjNode = (mySlot >= 0) ? cloudRemoteDaySlotProjCache?.[mk]?.[String(dk)]?.[String(mySlot)] : null;
    let slotRaw = null;
    if (slotProjNode && typeof slotProjNode.payload === "string") {
      try { slotRaw = JSON.parse(slotProjNode.payload); } catch (e) { swallow(e, "07-staff-projections:353"); }
    } else if (mySlot >= 0 && baseDayStr) {
      slotRaw = extractStaffSlotSlice(baseDayObj, mySlot);
    }
    slotRaw = ownSlotIfProjectionStale(mk, String(dk), mySlot, slotProjNode, Number(pubObj?.slotMergedAt?.[String(mySlot)]) || 0, baseDayStr ? baseDayObj : null) || slotRaw;
    const remoteDay = buildDayFromPublicAndSlotProjection(pubObj, slotRaw, mySlot);
    const slotProjMergedTs = (slotProjNode && typeof slotProjNode.slotMergedAt === "number")
      ? Math.max(0, Math.round(slotProjNode.slotMergedAt))
      : (Number(slotProjNode?.updatedAt) || 0);
    if (mySlot >= 0 && slotProjMergedTs > 0) {
      (remoteDay.slotMergedAt ||= {})[String(mySlot)] = Math.max(Number(remoteDay.slotMergedAt?.[String(mySlot)]) || 0, slotProjMergedTs);
    }
    rememberCloud("daySlots", [mk, dk], cloudRemoteDaySlotProjCache[mk]?.[String(dk)] || {});
    rememberCloud("dayPublic", [mk, dk], pubNode);

    const pendArr = (readStaffPendingSlots()[`${mk}/${dk}`] || []);
    const hasLocalChanges = (!baseDayStr && hasSingleDayMeaningfulData(localClean))
      || (!!baseDayStr && localCleanStr !== baseDayStr)
      || pendArr.some((/** @type {number} */ s) => hasStaffSlotMeaningfulDiff(localClean, remoteDay, s));
    // V27.5: ngày bị khóa khi còn trống thì ô NV không bao giờ có trên Cloud. Máy còn dấu "chưa gửi" của ô đang ghi
    // là chắc chắn NV có nhập -> vẫn phải cất và gửi cho QL, không được bỏ im lặng.
    const remoteSlotKnown = !!baseDayStr || writerSlots.some((/** @type {number} */ ws) => pendArr.map(Number).includes(ws)) || writerSlots.every((/** @type {number} */ ws) => {
      const pn = cloudRemoteDaySlotProjCache?.[mk]?.[String(dk)]?.[String(ws)];
      return !!(pn && typeof pn.payload === "string");
    });
    return finalizeStaffDayMerge(mk, dk, remoteDay, baseDayObj, hasLocalChanges, localClean, localCleanStr, existingLocal.undoSnapshot || null, mySlot, writerSlots, remoteSlotKnown, !!baseDayStr);
  } catch {
    return { changed: false, needsPushBack: false };
  }
}

/**
 * @param {string} mk
 * @param {string} dk
 * @param {number} slot
 * @param {CloudPayloadNode | null} slotNode
 */
export function applyRemoteDaySlotProjectionNode(mk, dk, slot, slotNode) {
  const s = Number(slot);
  if (!isValidMonthKey(mk) || !isValidDayKey(dk) || !Number.isInteger(s) || s < 0 || s > 8 || !slotNode || typeof slotNode.payload !== "string") {
    return { changed: false, needsPushBack: false };
  }
  rememberCloud("daySlots", [mk, dk, s], slotNode);
  const activeSlot = getActiveStaffSelfEditIdx(mk, Number(dk));
  if (isRealStaffAccount() && activeSlot !== s) return { changed: false, needsPushBack: false };
  const pubNode = cloudRemoteDayPublicCache?.[mk]?.[String(dk)];
  const slotTs = typeof slotNode.slotMergedAt === "number" ? Math.max(0, Math.round(slotNode.slotMergedAt)) : (Number(slotNode.updatedAt) || 0);
  if (isRealStaffAccount() && catchUpManagerSlotEdit(mk, String(dk), s, slotNode, slotTs)) {
    if (pubNode && typeof pubNode.payload === "string") applyRemoteDayPublicNode(mk, dk, pubNode);
    return { changed: true, needsPushBack: true };
  }
  if (pubNode && typeof pubNode.payload === "string") return applyRemoteDayPublicNode(mk, dk, pubNode);
  const m = ensureRemoteMonthContainer(mk);
  const existingLocal = m.days[dk] || createEmptyDay();
  const localClean = extractDayForCloud(existingLocal);
  const localCleanStr = JSON.stringify(localClean);
  try {
    const baseDayStr = cloudLastSyncedMap[`${mk}/day/${dk}`];
    const emptyCleanStr = JSON.stringify(extractDayForCloud(createEmptyDay()));
    const baseDayObj = baseDayStr ? extractDayForCloud(JSON.parse(baseDayStr)) : extractDayForCloud(createEmptyDay());
    const remoteDay = buildDayFromPublicAndSlotProjection(extractDayPublicForCloud(baseDayObj), JSON.parse(slotNode.payload), s);
    const slotNodeMergedTs = (typeof slotNode.slotMergedAt === "number")
      ? Math.max(0, Math.round(slotNode.slotMergedAt))
      : (Number(slotNode.updatedAt) || 0);
    if (slotNodeMergedTs > 0) {
      (remoteDay.slotMergedAt ||= {})[String(s)] = Math.max(Number(remoteDay.slotMergedAt?.[String(s)]) || 0, slotNodeMergedTs);
    }
    const writerSlots = getStaffWriterSlots(mk, dk);
    const hasLocalChanges = !baseDayStr ? (localCleanStr !== emptyCleanStr) : (localCleanStr !== baseDayStr);
    return finalizeStaffDayMerge(mk, dk, remoteDay, baseDayObj, hasLocalChanges, localClean, localCleanStr, existingLocal.undoSnapshot || null, s, writerSlots, true, !!baseDayStr);
  } catch {
    return { changed: false, needsPushBack: false };
  }
}
