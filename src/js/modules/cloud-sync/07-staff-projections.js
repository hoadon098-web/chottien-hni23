import { writeSharedUnlessStaffNewer } from "./13b-staff-slot-catchup.js";
import { swallow } from "../core/diag.js";
import { isRealStaffAccount } from "../core/session-role.js";
import { emitSignal } from "../core/signals.js";
import { hasSingleDayMeaningfulData } from "../pure/day-has-data.js";
import { CLOUD_CLIENT_ID } from "../pure/app-keys.js";
import { isValidDayKey, isValidMonthKey } from "../pure/data-sanitize.js";
import { extractDayForCloud, extractDayPublicForCloud, extractMonthMetaForCloud, extractMonthMetaStaffForCloud } from "../pure/sync-core.js";
import { extractSharedDaySlice, extractStaffSlotSlice } from "../pure/sync-slot-projection.js";
import { cloudLoadedMonths, cloudProjWriteCache, fbDb } from "../state/cloud-sync.js";
import { cloudUser, managerPreviewStaffMode } from "../state/session.js";
import { db } from "../state/core.js";
import { getCloudServerTimestamp } from "../core/cloud-clock.js";
import { clearProjectionPending, markProjectionPending } from "./07b-projection-queue.js";
import { cloudProjCacheGet, clearCloudProjWriteCache } from "./07e-projection-write-cache.js";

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

