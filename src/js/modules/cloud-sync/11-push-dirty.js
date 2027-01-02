import { invalidatePerfCaches } from "../core/01-core-dialogs-state-p2.js";
import { getCloudStoreId, getSavedCloudConfig } from "../core/cloud-config.js";
import { setHtml } from "../core/safe-html.js";
import { isRealStaffAccount } from "../core/session-role.js";
import { onSignal } from "../core/signals.js";
import { getStaffWriterSlots } from "../core/staff-self-edit.js";
import { showQuickToast } from "../core/ui-toast.js";
import { syncLocalDiskOnly } from "../device-files/07-build-full-snapshot.js";
import { hasMeaningfulData, hasSingleDayMeaningfulData } from "../pure/day-has-data.js";
import { createEmptyDay, isValidDayKey, isValidMonthKey } from "../pure/data-sanitize.js";
import { extractDayForCloud, extractMonthMetaForCloud } from "../pure/sync-core.js";
import { applyStaffSlotOverlayToDay, extractStaffSlotSlice } from "../pure/sync-slot-projection.js";
import { cloudApplyingRemote, cloudConnected, cloudDeniedKeys, cloudForceOverwriteKeys, cloudHydratedFlushPending, cloudHydratingStaffSlots, cloudInFlightKeys, cloudLastSlotSyncedMap, cloudLastSyncedMap, cloudMergeHolds, cloudOversizedDays, cloudPermissionBlocked, cloudPushInFlight, cloudPushNeedsRetry, cloudPushPromise, cloudRemoteDaySlotProjCache, cloudRemoteDayStaffCache, cloudRetryBackoffMs, cloudSoftForceKeys, cloudStaffSlotPushBackKeys, cloudSyncTimer, fbDb, setCloudLastSyncTimeStr, setCloudNextRetryAt, setCloudPermissionBlocked, setCloudPushInFlight, setCloudPushNeedsRetry, setCloudPushPromise, setCloudRetryBackoffMs, setCloudSyncTimer } from "../state/cloud-sync.js";
import { cloudUser, managerPreviewStaffMode } from "../state/session.js";
import { cloudPendingDirtyKeys, db } from "../state/core.js";
import { otherTabActive } from "../state/pwa-boot.js";
import { readPendingDirtyMetaMonths, readPendingPruneMonths, readPendingResetMetaBaselines, readPendingResetMonths } from "../core/cloud-pending.js";
import { getMetaPseudoBase } from "../core/cloud-meta-base.js";
import { getCloudNowMs, getCloudServerTimestamp } from "../core/cloud-clock.js";
import { buildInheritedMetaBaselineForMonth, hasMonthCustomMeta } from "./01-has-month-custom-meta.js";
import { buildCloudSecurityPayloadObj, buildCloudSecurityPublicPayloadObj } from "./02-firebase-sdk-session.js";
import { pushCloudSecNode } from "./03-apply-cloud-security-payload-obj.js";
import { persistCloudBaseMap } from "./03-persist-cloud-base-map.js";
import { scheduleSafeRemoteUIRefresh } from "./06-schedule-safe-remote-uirefresh.js";
import { syncStaffProjectionsForMonthDays } from "./07-staff-projections.js";
import { finalizePendingPrunedMonths, planCloudPushBatch, pushBatchUpdatesToCloud, pushManagerMetaItemToCloud } from "./11b-push-batch.js";
import { pushStaffDayItemToCloud } from "./13-push-staff-p2.js";
import { isStaffSharedQueued } from "./09b-remote-queue.js";
import { applyQueuedRemoteNodesAfterPush } from "./09c-apply-queued.js";
import { pushManagerDayItemToCloud } from "./14-push-manager-day-boot-p2.js";
import { cloudChipHtml, updateCloudStatusUI } from "./15-update-cloud-status-ui.js";
import { isCloudBlockedByStoreSwitch, isStoreSwitching } from "../core/app-globals.js";
import { getCloudRoleTagHtml } from "./04-cloud-role-tag.js";

export function scheduleCloudDirtySync() {
  if (managerPreviewStaffMode || cloudApplyingRemote || !fbDb || !cloudUser) return;
  setCloudPermissionBlocked(false);
  setCloudNextRetryAt(0);
  if (cloudSyncTimer) clearTimeout(cloudSyncTimer);
  const btn = document.getElementById("btnCloudSync");
  const pendingCnt = cloudPendingDirtyKeys.has("__ALL__") ? 0 : cloudPendingDirtyKeys.size;
  if (btn && cloudConnected) {
    btn.className = "nav-tool-btn btn-cloud-live cloud-st-wait";
    setHtml(btn, cloudChipHtml("wait", pendingCnt, getCloudRoleTagHtml(), true));
  } else if (btn && !cloudConnected && cloudUser) {
    updateCloudStatusUI();
  }
  setCloudSyncTimer(setTimeout(() => {
    setCloudSyncTimer(null);
    pushDirtyChangesToCloud(true);
  }, 250));
}

// V25.5: báo cáo NV vừa nạp, đang xếp hàng chờ gộp -> chưa ghi đè dayShared, lượt đẩy sau (đã gộp) mới ghi.
/** @param {string} mk @param {string[]} dks */
function daysWithQueuedStaffShared(mk, dks) {
  return dks.filter(dk => isStaffSharedQueued(mk, dk));
}

// V25.5: bản ngày trước khi QL sửa; bản NV tới trong lúc đang đẩy được gộp với bản này để không mất số của bên nào.
// Số NV mà máy này đã gộp (chưa kịp đẩy lại) cũng tính vào bản gốc, nếu không nó bị coi là QL tự sửa và đè lên số NV gửi sau.
/** @param {CloudDirtyDayItem[]} dirtyDays @returns {Map<string, string>} */
function snapshotPrePushBases(dirtyDays) {
  if (isRealStaffAccount()) return new Map();
  return new Map(dirtyDays.map(it => {
    let base = extractDayForCloud(it.baseStr ? JSON.parse(it.baseStr) : createEmptyDay());
    for (const [ks, node] of Object.entries(cloudRemoteDayStaffCache?.[it.mk]?.[it.dk] || {})) {
      const ts = Math.round(Number(node?.updatedAt) || 0);
      if (!ts || ts !== Number(it.localObj.slotMergedAt?.[ks])) continue; // máy này chưa gộp bản đó
      if (base.slotMergedAt) delete base.slotMergedAt[ks];
      base = applyStaffSlotOverlayToDay(base, Number(ks), node).day;
    }
    return [it.key, JSON.stringify(base)];
  }));
}

// Gom danh sách việc cần đẩy: tháng (meta) / ngày đã đổi so với bản Cloud đã biết, và các tháng chờ "xóa dữ liệu tháng".
// Chỉ ĐỌC dữ liệu máy + bộ nhớ đồng bộ (và lấy hết hàng chờ cloudPendingDirtyKeys ra), không ghi Cloud.
export function collectCloudDirtyWork() {
  /** @type {CloudDirtyMetaItem[]} */
  const dirtyMetas = [];
  /** @type {CloudDirtyDayItem[]} */
  const dirtyDays = [];
  const hadAll = cloudPendingDirtyKeys.has("__ALL__");
  const snapshotKeys = Array.from(cloudPendingDirtyKeys);
  const scanAll = (cloudPendingDirtyKeys.size === 0 || hadAll || cloudForceOverwriteKeys.size > 0);
  const warnedSizes = new Map(cloudOversizedDays);
  if (scanAll) cloudOversizedDays.clear();
  const candidateKeys = scanAll ? null : new Set(cloudPendingDirtyKeys);
  /** @type {unknown[]} */
  const cleanCheckedKeys = [];

  const dirtyMetaMonthsSet = new Set(readPendingDirtyMetaMonths());
  const pendingResets = (!isRealStaffAccount()) ? readPendingResetMonths() : [];
  const pendingResetSet = new Set(pendingResets);
  const pendingPrunes = (!isRealStaffAccount()) ? readPendingPruneMonths() : [];
  const pendingResetMetaBases = pendingResetSet.size ? readPendingResetMetaBaselines() : {};
  /** @param {string} mk @param {HniMonth} m */
  const checkMeta = (mk, m) => {
    if (!m || typeof m !== "object" || isRealStaffAccount() || pendingResetSet.has(mk)) return;
    const metaKey = `${mk}/meta`;
    const isForce = cloudForceOverwriteKeys.has(metaKey);
    const isDirtyMeta = dirtyMetaMonthsSet.has(mk);
    const isCustomMeta = hasMonthCustomMeta(mk, m);
    if (!cloudLastSyncedMap[metaKey] && !isForce && !isDirtyMeta && !isCustomMeta && (!candidateKeys || !candidateKeys.has(metaKey)) && !hasMeaningfulData({ [mk]: m })) return;
    const metaObj = extractMonthMetaForCloud(m);
    const metaStr = JSON.stringify(metaObj);
    if (metaStr !== cloudLastSyncedMap[metaKey] || isForce || isDirtyMeta) {
      dirtyMetas.push({
        mk,
        key: metaKey,
        localObj: metaObj,
        localStr: metaStr,
        baseStr: cloudLastSyncedMap[metaKey] || getMetaPseudoBase(mk) || null,
        forceOverwrite: isForce
      });
    }
  };
  /** @param {string} mk @param {HniMonth} m @param {string} dk */
  const checkDay = (mk, m, dk) => {
    cloudOversizedDays.delete(`${mk}/day/${dk}`); // còn quá lớn thì ghi lại ở dưới
    if (!isValidMonthKey(mk) || !isValidDayKey(dk) || !m || !m.days || !m.days[dk]) return;
    const dKey = `${mk}/day/${dk}`;
    const dObj = extractDayForCloud(m.days[dk]);
    const isForce = cloudForceOverwriteKeys.has(dKey);
    const hasBase = !!cloudLastSyncedMap[dKey];
    let staffSlotPushNeeded = false;
    if (isRealStaffAccount()) {
      const wSlots = getStaffWriterSlots(mk, dk);
      for (const ws of wSlots) {
        const slotKey = `${mk}/dayStaff/${dk}/${ws}`;
        const slotPushForced = cloudStaffSlotPushBackKeys.has(slotKey);
        const cachedS = cloudLastSlotSyncedMap[slotKey];
        const knownS = (typeof cachedS === "string")
          ? cachedS
          : (slotPushForced
              ? (cloudRemoteDayStaffCache?.[mk]?.[dk]?.[String(ws)]?.payload
                 || cloudRemoteDaySlotProjCache?.[mk]?.[dk]?.[String(ws)]?.payload
                 || null)
              : null);
        if (slotPushForced || (typeof knownS === "string" && knownS !== JSON.stringify(extractStaffSlotSlice(dObj, ws)))) {
          staffSlotPushNeeded = true;
          break;
        }
      }
    }
    if (!hasSingleDayMeaningfulData(dObj) && !hasBase && !isForce && !staffSlotPushNeeded) return;
    const dStr = JSON.stringify(dObj);
    if (cloudDeniedKeys.has(dKey)) {
      if (cloudDeniedKeys.get(dKey) === dStr) return;
      cloudDeniedKeys.delete(dKey);
    }
    if (dStr.length > 490000) {
      if (warnedSizes.get(dKey) !== dStr.length) showQuickToast(`⚠️ Ngày ${dk}/${mk.slice(5)} quá lớn (${Math.round(dStr.length / 1024)}KB > 490KB) — chưa đẩy lên Cloud, hãy xóa bớt chi tiết thẻ / báo cáo thừa!`);
      cloudOversizedDays.set(dKey, dStr.length);
      return;
    }
    if (dStr !== cloudLastSyncedMap[dKey] || isForce || staffSlotPushNeeded) {
      dirtyDays.push({
        mk,
        dk: String(dk),
        key: dKey,
        localObj: dObj,
        localStr: dStr,
        baseStr: cloudLastSyncedMap[dKey] || null,
        forceOverwrite: isForce,
        softForce: isForce && cloudSoftForceKeys.has(dKey)
      });
    }
  };

  if (scanAll) {
    Object.keys(db || {}).forEach(mk => {
      const m = db[mk];
      if (!m || typeof m !== "object") return;
      if (m.days && typeof m.days === "object") {
        Object.keys(m.days).forEach(dk => checkDay(mk, m, dk));
      }
      checkMeta(mk, m);
    });
  } else {
    (candidateKeys || []).forEach(k => {
      const dm = k.match(/^(\d{4}-\d{2})\/day\/(\d+)$/);
      if (dm) { checkDay(dm[1], db[dm[1]], dm[2]); return; }
      const mm = k.match(/^(\d{4}-\d{2})\/meta$/);
      if (mm) { checkMeta(mm[1], db[mm[1]]); return; }
    });
  }

  if (!isRealStaffAccount() && pendingResetSet.size > 0) {
    pendingResetSet.forEach(rmk => {
      const m = db?.[rmk];
      if (!m || typeof m !== "object") return;
      if (m.days && typeof m.days === "object") {
        Object.keys(m.days).forEach(dk => {
          if (!isValidDayKey(dk) || !m.days[dk]) return;
          if (hasSingleDayMeaningfulData(m.days[dk]) && !dirtyDays.some(it => it.mk === rmk && it.dk === String(dk))) {
            checkDay(rmk, m, dk);
          }
        });
      }
      dirtyDays.forEach(it => {
        if (it.mk === rmk) { it.forceOverwrite = true; it.softForce = false; it.baseStr = null; }
      });
      const rmkHasMeaningfulDays = dirtyDays.some(it => it.mk === rmk && hasSingleDayMeaningfulData(it.localObj));
      const rMetaObj = extractMonthMetaForCloud(m);
      const rMetaStr = JSON.stringify(rMetaObj);
      const inheritedNowStr = JSON.stringify(buildInheritedMetaBaselineForMonth(rmk));
      const metaChangedSinceReset = (rmk in pendingResetMetaBases)
        ? (dirtyMetaMonthsSet.has(rmk) || (rMetaStr !== pendingResetMetaBases[rmk] && rMetaStr !== inheritedNowStr))
        : (dirtyMetaMonthsSet.has(rmk) || hasMonthCustomMeta(rmk, m));
      if ((rmkHasMeaningfulDays || metaChangedSinceReset || hasMeaningfulData({ [rmk]: m })) && !dirtyMetas.some(it => it.mk === rmk)) {
        dirtyMetas.push({
          mk: rmk,
          key: `${rmk}/meta`,
          localObj: rMetaObj,
          localStr: rMetaStr,
          baseStr: null,
          forceOverwrite: true
        });
      }
      dirtyMetas.forEach(it => {
        if (it.mk === rmk) { it.forceOverwrite = true; it.baseStr = null; }
      });
    });
  }
  const dirtyKeySet = new Set([...dirtyMetas.map(it => it.key), ...dirtyDays.map(it => it.key)]);
  snapshotKeys.forEach(k => {
    if (k !== "__ALL__" && !dirtyKeySet.has(k)) cleanCheckedKeys.push(k);
  });
  cleanCheckedKeys.forEach(k => cloudPendingDirtyKeys.delete(k));
  return { dirtyMetas, dirtyDays, pendingResets, pendingResetSet, pendingPrunes, pendingResetMetaBases, hadAll, snapshotKeys };
}

// ĐẨY THAY ĐỔI LÊN CLOUD — 1 lượt đẩy (chỉ 1 lượt chạy tại 1 thời điểm, lượt sau chờ lượt trước):
//   0. collectCloudDirtyWork(): gom tháng / ngày đã đổi so với bản Cloud đã biết (cloudLastSyncedMap).
//   1. pushBatchUpdatesToCloud(): ghi đè cứng gộp 1 lệnh (khôi phục, làm lại tháng, xóa trắng ngày).
//   2. pushManagerMetaItemToCloud(): từng tháng (meta), transaction gộp 3 bên.
//   3. Từng ngày: Quản lý -> pushManagerDayItemToCloud(); Nhân viên -> pushStaffDayItemToCloud().
//   4. Nút bảo mật, bản chiếu cho NV (syncStaffProjectionsForMonthDays), dọn dẹp sau chiếu.
//   5. finally: applyQueuedRemoteNodesAfterPush() áp các thay đổi Cloud đến trong lúc đẩy, hẹn lượt sau nếu cần.
/**
 * @param {boolean} silent
 */
export async function pushDirtyChangesToCloud(silent) {
  if (isStoreSwitching()) return; // đang chuyển cửa hàng -> tuyệt đối không gửi
  if (otherTabActive) return; // app đang được dùng ở tab khác của trình duyệt này
  if (cloudMergeHolds.size) return; // V22.5: đang tải số Cloud về gộp, thay đổi vẫn nằm trong hàng chờ và được đẩy ngay khi gộp xong
  if (isCloudBlockedByStoreSwitch()) return; // máy còn kẹt số liệu cửa hàng khác -> không gửi lên HNI23
  if (managerPreviewStaffMode || cloudApplyingRemote || !fbDb || !cloudUser) return;
  if (cloudPushInFlight) {
    setCloudPushNeedsRetry(true);
    return cloudPushPromise ? await cloudPushPromise : undefined;
  }
  const cfg = getSavedCloudConfig();
  if (!cfg) return;
  const storeId = getCloudStoreId(cfg);
  const nowTs = getCloudNowMs();
  const srvTs = getCloudServerTimestamp();
  const who = cloudUser.email || "user";

  const { dirtyMetas, dirtyDays, pendingResets, pendingResetSet, pendingPrunes, pendingResetMetaBases, hadAll } = collectCloudDirtyWork();
  const secStr = JSON.stringify(buildCloudSecurityPayloadObj());
  const secPubStr = JSON.stringify(buildCloudSecurityPublicPayloadObj());
  const secMainDirty = (!isRealStaffAccount() && secStr !== cloudLastSyncedMap["security"]);
  const secPubDirty = (!isRealStaffAccount() && secPubStr !== cloudLastSyncedMap["securityPublic"]);
  const secDirty = secMainDirty || secPubDirty;

  if (dirtyMetas.length === 0 && dirtyDays.length === 0 && !secDirty && pendingResets.length === 0 && pendingPrunes.length === 0) {
    if (hadAll) cloudPendingDirtyKeys.delete("__ALL__");
    updateCloudStatusUI();
    return;
  }

  let resolvePushPromise = null;
  setCloudPushPromise(new Promise(r => { resolvePushPromise = r; }));
  setCloudPushInFlight(true);
  const flushHydratedSlotKeys = new Set(cloudHydratedFlushPending);
  cloudHydratedFlushPending.clear();
  dirtyMetas.forEach(it => cloudInFlightKeys.add(it.key));
  dirtyDays.forEach(it => cloudInFlightKeys.add(it.key));
  let anySucceeded = false;
  let anyBaseAbsorbed = false;
  let needUiRefresh = false;
  let staffAnySkippedHydrating = false;
  let nonHydratingRetryNeeded = false;
  let pushDeferredToBackoff = false;
  let permStatusMsg = "";
  let pushRunActive = true;
  /** @type {Set<string>} */
  const committedDayKeys = new Set();
  /** @type {Map<string, Set<string>>} */
  const committedStaffPaths = new Map();
  const cleanedDayKeys = new Map();
  const prePushBases = snapshotPrePushBases(dirtyDays);
  const uncommittedPruneMonths = new Set();
  /** @param {string} dKey @param {string} pth */
  const addCommittedStaffPath = (dKey, pth) => {
    committedStaffPaths.set(dKey, (committedStaffPaths.get(dKey) || new Set()).add(pth));
  };

  try {
    /** @type {Record<string, unknown>} */
    const batchUpdates = {};
    /** @type {CloudDirtyMetaItem[]} */
    const batchMetaItems = [];
    /** @type {CloudDirtyDayItem[]} */
    const batchDayItems = [];
    /** @type {CloudDirtyDayItem[]} */
    const batchDeletedDayItems = [];
    /** @type {CloudPushCtx["syncedProjMetas"]} */
    const syncedProjMetas = {};
    /** @type {Record<string, Record<string, HniDay>>} */
    const syncedProjDays = {};
    /** @type {Record<string, string[]>} */
    const deletedProjDays = {};
    /** @type {(() => unknown)[]} */
    const deferredPostProjCleanups = [];

    const staffOnlyWrite = isRealStaffAccount();
    const allowForceBatch = !staffOnlyWrite;
    // Ngữ cảnh dùng chung của lượt đẩy này cho các hàm con (gửi gộp, từng tháng, từng ngày NV / Quản lý):
    // getter/setter đọc & ghi thẳng vào biến cục bộ bên trên, nên mọi hàm con thấy cùng 1 trạng thái của lượt đẩy.
    /** @type {CloudPushCtx} */
    const pushCtx = {
      get storeId() { return storeId; },
      get who() { return who; },
      get srvTs() { return srvTs; },
      get nowTs() { return nowTs; },
      get allowForceBatch() { return allowForceBatch; },
      get isActive() { return pushRunActive; },
      get committedDayKeys() { return committedDayKeys; },
      get addCommittedStaffPath() { return addCommittedStaffPath; },
      get cleanedDayKeys() { return cleanedDayKeys; },
      get uncommittedPruneMonths() { return uncommittedPruneMonths; },
      get flushHydratedSlotKeys() { return flushHydratedSlotKeys; },
      get syncedProjDays() { return syncedProjDays; },
      get deletedProjDays() { return deletedProjDays; },
      get deferredPostProjCleanups() { return deferredPostProjCleanups; },
      get syncedProjMetas() { return syncedProjMetas; },
      get batchUpdates() { return batchUpdates; },
      get batchMetaItems() { return batchMetaItems; },
      get batchDayItems() { return batchDayItems; },
      get batchDeletedDayItems() { return batchDeletedDayItems; },
      get pendingResets() { return pendingResets; },
      get pendingPrunes() { return pendingPrunes; },
      get pendingResetMetaBases() { return pendingResetMetaBases; },
      get anySucceeded() { return anySucceeded; }, set anySucceeded(v) { anySucceeded = v; },
      get anyBaseAbsorbed() { return anyBaseAbsorbed; }, set anyBaseAbsorbed(v) { anyBaseAbsorbed = v; },
      get needUiRefresh() { return needUiRefresh; }, set needUiRefresh(v) { needUiRefresh = v; },
      get staffAnySkippedHydrating() { return staffAnySkippedHydrating; }, set staffAnySkippedHydrating(v) { staffAnySkippedHydrating = v; },
      get nonHydratingRetryNeeded() { return nonHydratingRetryNeeded; }, set nonHydratingRetryNeeded(v) { nonHydratingRetryNeeded = v; }
    };
    const { txMetas, txDays } = planCloudPushBatch(pushCtx, dirtyMetas, dirtyDays, pendingResetSet, staffOnlyWrite);

    await pushBatchUpdatesToCloud(pushCtx);

    for (const item of txMetas) {
      await pushManagerMetaItemToCloud(pushCtx, item);
    }

    for (const item of txDays) {
      if (staffOnlyWrite) await pushStaffDayItemToCloud(pushCtx, item);
      else await pushManagerDayItemToCloud(pushCtx, item);
    }

    if (secMainDirty) {
      await pushCloudSecNode(storeId, "security", buildCloudSecurityPayloadObj(), srvTs, who);
      anySucceeded = true;
    }
    if (secPubDirty) {
      await pushCloudSecNode(storeId, "securityPublic", buildCloudSecurityPublicPayloadObj(), srvTs, who);
      anySucceeded = true;
    }

    if (!staffOnlyWrite) {
      const projMonths = Array.from(new Set([...Object.keys(syncedProjMetas), ...Object.keys(syncedProjDays), ...Object.keys(deletedProjDays)]));
      for (const pmk of projMonths) {
        await syncStaffProjectionsForMonthDays(storeId, pmk, syncedProjMetas[pmk] || null, syncedProjDays[pmk] || null, deletedProjDays[pmk] || null, who, daysWithQueuedStaffShared(pmk, Object.keys(syncedProjDays[pmk] || {})));
      }
    }
    if (deferredPostProjCleanups.length) {
      /** @type {number | null} */
      let rmTid = null;
      const cleanupTimeoutMs = (cloudConnected && (typeof navigator === "undefined" || navigator.onLine !== false)) ? 5000 : 1500;
      await Promise.race([
        Promise.all(deferredPostProjCleanups.map(fn => fn())).then(() => { if (rmTid) clearTimeout(rmTid); }),
        new Promise(r => { rmTid = setTimeout(r, cleanupTimeoutMs); })
      ]);
    }
    await finalizePendingPrunedMonths(pushCtx, storeId, staffOnlyWrite);

    if (hadAll && !nonHydratingRetryNeeded && !cloudPushNeedsRetry) {
      cloudPendingDirtyKeys.delete("__ALL__");
    }
    if (anySucceeded) {
      setCloudRetryBackoffMs(12000);
      setCloudNextRetryAt(0);
      setCloudPermissionBlocked(false);
      persistCloudBaseMap();
      setCloudLastSyncTimeStr(new Date().toLocaleTimeString("vi-VN", { timeZone: "Asia/Ho_Chi_Minh" }));
    } else if (anyBaseAbsorbed) {
      persistCloudBaseMap();
    }
    if (needUiRefresh) {
      invalidatePerfCaches();
      syncLocalDiskOnly();
      scheduleSafeRemoteUIRefresh();
    }
  } catch (err) {
    console.warn("Cloud real-time push error:", err);
    const errMsg = String(err && err.message ? err.message : err || "");
    if (/permission_denied/i.test(errMsg)) {
      setCloudPermissionBlocked(true);
      setCloudPushNeedsRetry(false);
      permStatusMsg = "⛔ Firebase Rules từ chối ghi dữ liệu — kiểm tra lại tab Rules trên Firebase Console!";
      showQuickToast("⛔ Firebase Rules chặn ghi — hãy kiểm tra quyền tài khoản!");
    } else {
      dirtyMetas.forEach(it => cloudPendingDirtyKeys.add(it.key));
      dirtyDays.forEach(it => cloudPendingDirtyKeys.add(it.key));
      if (secDirty || pendingResets.length || pendingPrunes.length) cloudPendingDirtyKeys.add("__ALL__");
      setCloudNextRetryAt(Date.now() + cloudRetryBackoffMs);
      const waitS = Math.round(cloudRetryBackoffMs / 1000);
      setCloudRetryBackoffMs(Math.min(60000, cloudRetryBackoffMs * 2));
      setCloudPushNeedsRetry(true);
      pushDeferredToBackoff = true;
      if (!silent) showQuickToast(`⚠️ Chưa đẩy được lên Cloud (tự thử lại sau ${waitS} giây)`);
    }
  } finally {
    pushRunActive = false;
    cloudInFlightKeys.clear();
    setCloudPushInFlight(false);
    if (applyQueuedRemoteNodesAfterPush(storeId, committedDayKeys, committedStaffPaths, cleanedDayKeys, prePushBases)) nonHydratingRetryNeeded = true;
    const waitOnActiveHydration = staffAnySkippedHydrating && !nonHydratingRetryNeeded && cloudHydratingStaffSlots.size > 0;
    if ((cloudPushNeedsRetry || (cloudPendingDirtyKeys.size > 0 && !cloudSyncTimer && !cloudPermissionBlocked)) && !waitOnActiveHydration && !pushDeferredToBackoff) {
      setCloudPushNeedsRetry(false);
      scheduleCloudDirtySync();
    }
    updateCloudStatusUI(permStatusMsg || undefined);
    const doneResolve = /** @type {(() => void) | null} */ (resolvePushPromise);
    setCloudPushPromise(null);
    if (doneResolve) doneResolve();
  }
}

// V22.1: tầng dưới phát tín hiệu thay vì gọi thẳng (core/signals.js)
onSignal("cloudPushNow", pushDirtyChangesToCloud);
onSignal("cloudPushSoon", scheduleCloudDirtySync);
