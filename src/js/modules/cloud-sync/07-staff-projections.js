import { catchUpManagerSlotEdit, keepNewerKnownShared, ownSlotIfProjectionStale, writeSharedUnlessStaffNewer } from "./13b-staff-slot-catchup.js";
import { readStaffPendingSlots, swallow } from "../core/diag.js";
import { isRealStaffAccount } from "../core/session-role.js";
import { emitSignal } from "../core/signals.js";
import { showQuickToast } from "../core/ui-toast.js";
import { getActiveStaffSelfEditIdx, getStaffWriterSlots } from "../core/staff-self-edit.js";
import { hasSingleDayMeaningfulData } from "../pure/day-has-data.js";
import { CLOUD_CLIENT_ID, CLOUD_PROJ_CACHE_TTL_MS } from "../pure/app-keys.js";
import { clampMoneyInt, createEmptyDay, isValidDayKey, isValidMonthKey } from "../pure/data-sanitize.js";
import { hasStaffSlotMeaningfulDiff } from "../pure/sync-conflicts.js";
import { extractDayForCloud, extractDayPublicForCloud, extractMonthMetaForCloud, extractMonthMetaStaffForCloud } from "../pure/sync-core.js";
import { mergeDayThreeWay } from "../pure/sync-merge.js";
import { buildDayFromPublicAndSlotProjection, extractSharedDaySlice, extractStaffSlotSlice, scrubDayForStaffRole } from "../pure/sync-slot-projection.js";
import { cloudLastSyncedMap, cloudLoadedMonths, cloudProjWriteCache, cloudRemoteDayPublicCache, cloudRemoteDaySlotProjCache, cloudRemoteDayStaffCache, cloudStaffSlotPushBackKeys, fbDb } from "../state/cloud-sync.js";
import { cloudUser, managerPreviewStaffMode } from "../state/session.js";
import { db } from "../state/core.js";
import { sendLateSubmitToCloud } from "../admin/04-send-late-submit-to-cloud.js";
import { getCloudServerTimestamp } from "../core/cloud-clock.js";
import { saveCloudConflictBackup } from "./03-persist-cloud-base-map.js";
import { clearProjectionPending, markProjectionPending } from "./07b-projection-queue.js";
import { ensureRemoteMonthContainer } from "./06-remote-apply.js";
import { overlayCachedStaffAndSharedOnDay } from "./06-schedule-safe-remote-uirefresh.js";

/**
 * @param {string} key
 */
export function cloudProjCacheGet(key) {
  const e = cloudProjWriteCache.get(key);
  if (!e) return null;
  if (Date.now() - e.at > CLOUD_PROJ_CACHE_TTL_MS) { cloudProjWriteCache.delete(key); return null; }
  return e;
}
/**
 * @param {string} [mk]
 * @param {string} [dk]
 */
export function clearCloudProjWriteCache(mk, dk) {
  if (!mk) { cloudProjWriteCache.clear(); return; }
  const pre = dk === undefined || dk === null ? `${mk}/` : null;
  for (const key of Array.from(cloudProjWriteCache.keys())) {
    if (pre ? key.startsWith(pre) : (key === `${mk}/pub/${dk}` || key === `${mk}/sh/${dk}` || key.startsWith(`${mk}/slot/`) && key.endsWith(`/${dk}`))) {
      cloudProjWriteCache.delete(key);
    }
  }
}

/**
 * @param {string} storeId
 * @param {string} mk
 * @param {unknown} metaObjOpt
 * @param {Partial<HniDay>} dayMapOpt
 * @param {string[] | null} deletedDksOpt
 * @param {string} whoOpt
 * @param {string[]} [keepSharedDks] ngày không được ghi đè dayShared (Nhân viên vừa ghi, bản chính chưa có)
 */
export async function syncStaffProjectionsForMonthDays(storeId, mk, metaObjOpt, dayMapOpt, deletedDksOpt, whoOpt, keepSharedDks) {
  if (!fbDb || !cloudUser || isRealStaffAccount() || managerPreviewStaffMode || !isValidMonthKey(mk)) return false;
  const who = whoOpt || cloudUser.email || "manager";
  const srvTs = getCloudServerTimestamp();
  /** @type {Record<string, unknown>} */
  const up = {};
  let hasOps = false;
  if (metaObjOpt && typeof metaObjOpt === "object") {
    up[`months/${mk}/metaStaff`] = {
      payload: JSON.stringify(extractMonthMetaStaffForCloud(metaObjOpt)),
      updatedAt: srvTs,
      updatedBy: who,
      clientId: CLOUD_CLIENT_ID
    };
    hasOps = true;
  }
  /** @type {any[]} */
  const pendingCache = [];
  /** @type {import("./13b-staff-slot-catchup.js").SharedWrite[]} */
  const sharedWrites = [];
  if (dayMapOpt && typeof dayMapOpt === "object") {
    Object.keys(dayMapOpt).forEach(dk => {
      if (!isValidDayKey(dk) || !dayMapOpt[dk]) return;
      const dObj = extractDayForCloud(dayMapOpt[dk]);
      const writtenSlots = new Set();
      for (let s = 0; s <= 8; s++) {
        const slotPayload = JSON.stringify(extractStaffSlotSlice(dObj, s));
        const slotMergedTs = Math.max(0, Math.round(Number(dObj.slotMergedAt?.[String(s)]) || 0));
        const slotKey = `${mk}/slot/${s}/${dk}`;
        const slotSig = `${slotMergedTs}|${slotPayload}`;
        const prevSlot = cloudProjCacheGet(slotKey);
        if (prevSlot && prevSlot.sig === slotSig) continue;
        up[`months/${mk}/daySlots/${s}/${dk}`] = {
          payload: slotPayload,
          updatedAt: srvTs,
          slotMergedAt: slotMergedTs,
          updatedBy: who,
          clientId: CLOUD_CLIENT_ID
        };
        writtenSlots.add(s);
        pendingCache.push([slotKey, slotSig]);
        hasOps = true;
      }

      const pubObj = extractDayPublicForCloud(dObj);
      const pubPayload = JSON.stringify(pubObj);
      const pubKey = `${mk}/pub/${dk}`;
      const pubSigNoMerge = `${pubObj.locked ? 1 : 0}|${JSON.stringify({ ...pubObj, slotMergedAt: null })}`;
      const prevPub = cloudProjCacheGet(pubKey);
      let pubCanSkip = !!(prevPub && prevPub.sigNoMerge === pubSigNoMerge);
      if (pubCanSkip) {
        // Chỉ được bỏ qua khi mọi ô có slotMergedAt thay đổi đều TĂNG và đang được ghi daySlots trong lượt này
        // (máy NV lấy giá trị lớn nhất, nên giá trị giảm/xóa bắt buộc phải ghi lại dayPublic).
        const prevKeys = Object.keys(prevPub.slotMergedAt || {});
        const curKeys = Object.keys(pubObj.slotMergedAt || {});
        const allKeys = new Set([...prevKeys, ...curKeys]);
        for (const ks of allKeys) {
          const prevTs = Number(prevPub.slotMergedAt?.[ks]) || 0;
          const curTs = Number(pubObj.slotMergedAt?.[ks]) || 0;
          if (prevTs === curTs) continue;
          if (curTs < prevTs || !/^[0-8]$/.test(ks) || !writtenSlots.has(Number(ks))) { pubCanSkip = false; break; }
        }
      }
      if (!pubCanSkip) {
        up[`months/${mk}/dayPublic/${dk}`] = {
          payload: pubPayload,
          locked: !!dObj.locked,
          updatedAt: srvTs,
          updatedBy: who,
          clientId: CLOUD_CLIENT_ID
        };
        hasOps = true;
      }
      // Khi bỏ qua dayPublic, slotMergedAt mới đã tới máy NV qua daySlots/$s vừa ghi -> vẫn ghi nhận vào bộ nhớ.
      pendingCache.push([pubKey, { sigNoMerge: pubSigNoMerge, slotMergedAt: { ...(pubObj.slotMergedAt || {}) } }]);
      const hasSharedData = !dObj.locked && !keepSharedDks?.includes(dk) && (
        (Array.isArray(dObj.bccsCcqItems) && dObj.bccsCcqItems.length > 0) ||
        (Array.isArray(dObj.cardPool) && dObj.cardPool.length > 0) ||
        !!dObj.ckDvReport ||
        !!(dObj.sharedReports && typeof dObj.sharedReports === "object" && Object.keys(dObj.sharedReports).length > 0)
      );
      if (hasSharedData) {
        const shStr = JSON.stringify(extractSharedDaySlice(dObj));
        if (shStr.length <= 485000) {
          const shKey = `${mk}/sh/${dk}`;
          const prevSh = cloudProjCacheGet(shKey);
          if (!prevSh || prevSh.sig !== shStr) {
            sharedWrites.push({ dk, shKey, shStr, seenTs: Number(dObj.sharedMergedAt) || 0 });
            hasOps = true;
          }
        }
      }
    });
  }
  if (Array.isArray(deletedDksOpt)) {
    deletedDksOpt.forEach(dk => {
      if (!isValidDayKey(dk)) return;
      clearCloudProjWriteCache(mk, dk);
      up[`months/${mk}/dayPublic/${dk}`] = null;
      for (let s = 0; s <= 8; s++) up[`months/${mk}/daySlots/${s}/${dk}`] = null;
      hasOps = true;
    });
  }
  if (!hasOps) return false;
  // "months/<tháng>/<nhánh>/.../<ngày>" -> "<tháng>/<ngày>"; metaStaff -> "<tháng>/meta"
  const paths = [...Object.keys(up), ...sharedWrites.map(w => `months/${mk}/dayShared/${w.dk}`)];
  const token = markProjectionPending(storeId, Array.from(new Set(paths.map(p => `${mk}/${p.endsWith("/metaStaff") ? "meta" : p.slice(p.lastIndexOf("/") + 1)}`))));
  try {
    if (Object.keys(up).length) await fbDb.ref(`stores/${storeId}`).update(up);
    pendingCache.push(...await writeSharedUnlessStaffNewer(`stores/${storeId}/months/${mk}/dayShared`, sharedWrites, who));
    clearProjectionPending(storeId, token);
    const nowMs = Date.now();
    pendingCache.forEach(([key, val]) => {
      if (typeof val === "string") cloudProjWriteCache.set(key, { sig: val, at: nowMs });
      else cloudProjWriteCache.set(key, { ...val, at: nowMs });
    });
    return true;
  } catch (err) {
    console.warn("Staff projection sync failed, will retry:", err && err.message ? err.message : err);
    emitSignal("staffProjRetry");
    return false;
  }
}

/**
 * @param {string} storeId
 */
export async function backfillStaffProjectionsIfNeeded(storeId) {
  if (!fbDb || !cloudUser || isRealStaffAccount() || managerPreviewStaffMode) return;
  const who = cloudUser.email || "manager";
  const mks = Object.keys(db || {}).filter(isValidMonthKey).sort().slice(-3);
  for (const mk of mks) {
    const m = db[mk];
    if (!m || typeof m !== "object") continue;
    if (cloudLoadedMonths.size && !cloudLoadedMonths.has(mk)) continue; // V22.5: số trên máy của tháng này có thể đã cũ, không dựng bản chiếu từ đó
    let needsBackfill = false;
    try {
      const msSnap = await fbDb.ref(`stores/${storeId}/months/${mk}/metaStaff/updatedAt`).once("value");
      if (!msSnap.val()) needsBackfill = true;
    } catch { return; }
    if (!needsBackfill && m.days) {
      const sampleDk = Object.keys(m.days).find(dk => isValidDayKey(dk) && hasSingleDayMeaningfulData(m.days[dk]));
      if (sampleDk) {
        try {
          const dpSnap = await fbDb.ref(`stores/${storeId}/months/${mk}/dayPublic/${sampleDk}/updatedAt`).once("value");
          if (!dpSnap.val()) needsBackfill = true;
        } catch (e) { swallow(e, "07-staff-projections:172"); }
      }
    }
    if (needsBackfill) {
      clearCloudProjWriteCache(mk);
      /** @type {Record<string, unknown>} */
      const dayMap = {};
      if (m.days && typeof m.days === "object") {
        Object.keys(m.days).forEach(dk => {
          if (isValidDayKey(dk) && hasSingleDayMeaningfulData(m.days[dk])) dayMap[dk] = m.days[dk];
        });
      }
      await syncStaffProjectionsForMonthDays(storeId, mk, extractMonthMetaForCloud(m), dayMap, null, who);
    }
  }
}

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
    cloudLastSyncedMap[metaKey] = nextMetaStr;
    return { changed: curLocalSnap !== nextMetaStr, needsPushBack: false };
  } catch {
    return { changed: false, needsPushBack: false };
  }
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
  let slotCcqAdjusted = false;
  if (!ovRes.ccqAdjusted && !remoteDay.locked && Number.isInteger(keepSlot) && keepSlot >= 0 && keepSlot <= 8) {
    const slotProjNode = cloudRemoteDaySlotProjCache?.[mk]?.[String(dk)]?.[String(keepSlot)];
    if (slotProjNode && typeof slotProjNode.payload === "string") {
      try {
        const sp = JSON.parse(slotProjNode.payload);
        if (Array.isArray(sp?.ccqApplied) && sp.ccqApplied.length && Array.isArray(remoteDay.bccsCcqItems)) {
          const ccqById = new Map(remoteDay.bccsCcqItems.filter(x => x && x.id).map(x => [x.id, x]));
          const stNodeCached = cloudRemoteDayStaffCache?.[mk]?.[String(dk)]?.[String(keepSlot)];
          const stTs = Number(stNodeCached?.updatedAt) || 0;
          const projTs = (typeof slotProjNode.slotMergedAt === "number")
            ? Math.max(0, Math.round(slotProjNode.slotMergedAt))
            : (Number(slotProjNode.updatedAt) || 0);
          if (!stNodeCached || projTs >= stTs) {
            sp.ccqApplied.forEach((/** @type {Record<string, string>} */ c) => {
              const it = c && c.id ? ccqById.get(c.id) : null;
              const amt = clampMoneyInt(c?.amount);
              if (it && ((it.status === "applied" && it.assignedStaffIdx !== keepSlot) || it.status === "skipped")
                  && amt > 0 && clampMoneyInt(sp.vals?.dv098) >= amt && clampMoneyInt(remoteDay.vals.dv098[keepSlot]) >= amt) {
                remoteDay.vals.dv098[keepSlot] = clampMoneyInt((Number(remoteDay.vals.dv098[keepSlot]) || 0) - amt);
                remoteDay.splitBM = null; remoteDay.splitDV = null;
                slotCcqAdjusted = true;
              }
            });
          }
        }
      } catch (e) { swallow(e, "07-staff-projections:282"); }
    }
  }
  const anyCcqAdjusted = !!(ovRes.ccqAdjusted || slotCcqAdjusted);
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
  const dKey = `${mk}/day/${dk}`;
  const needsPushBack = !!(anySlotAdjusted && !finalDay.locked && isRealStaffAccount() && writerSlots.length > 0);
  if (!anySlotAdjusted) {
    cloudLastSyncedMap[dKey] = remoteBaseStr;
  } else {
    cloudLastSyncedMap[dKey] = preAdjBaseStr;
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
    if (!cloudRemoteDaySlotProjCache[mk]) cloudRemoteDaySlotProjCache[mk] = {};
    cloudRemoteDaySlotProjCache[mk][String(dk)] = cloudRemoteDaySlotProjCache[mk][String(dk)] || {};
    cloudRemoteDayPublicCache[mk] = cloudRemoteDayPublicCache[mk] || {};
    cloudRemoteDayPublicCache[mk][String(dk)] = pubNode;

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
  if (!cloudRemoteDaySlotProjCache[mk]) cloudRemoteDaySlotProjCache[mk] = {};
  if (!cloudRemoteDaySlotProjCache[mk][String(dk)]) cloudRemoteDaySlotProjCache[mk][String(dk)] = {};
  cloudRemoteDaySlotProjCache[mk][String(dk)][String(s)] = slotNode;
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

