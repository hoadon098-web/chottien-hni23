import { applyQueuedRemoteNodesAfterPush, pushStaffDayItemToCloud } from "./13-push-staff.js";
import { buildCloudDayNode, getMetaPseudoBase, persistCloudBaseMap, pushCloudSecNode, setMetaPseudoBase } from "./03-conflict-backup.js";
import { cloudChipHtml, getCloudRoleTagHtml, updateCloudStatusUI } from "./15-cloud-modal-ui.js";
import { buildCloudSecurityPayloadObj, buildCloudSecurityPublicPayloadObj, getCloudStoreId, getSavedCloudConfig } from "./02-firebase-sdk-session.js";
import { buildInheritedMetaBaselineForMonth, clearCloudDayCaches, clearPendingDirtyMetaMonth, clearPendingMonthResetForCloud, deleteRecentlyResetMetaBase, getCloudNowMs, getCloudServerTimestamp, hasMonthCustomMeta, readPendingDirtyMetaMonths, readPendingResetMetaBaselines, readPendingResetMonths, setRecentlyResetMetaBase } from "./01-cloud-config-core.js";
import { buildMonthClearUpdates, extractDayForCloud, extractMonthMetaForCloud, extractStaffSlotSlice } from "../pure/sync-core.js";
import { mergeMonthMetaThreeWay } from "../pure/sync-merge.js";
import { CLOUD_CLIENT_ID } from "../pure/app-keys.js";
import { cloudApplyingRemote, cloudConnected, cloudDeniedKeys, cloudForceOverwriteKeys, cloudHydratedFlushPending, cloudHydratingStaffSlots, cloudInFlightKeys, cloudLastSlotSyncedMap, cloudLastSyncedMap, cloudPushInFlight, cloudPushNeedsRetry, cloudPushPromise, cloudRemoteDaySlotProjCache, cloudRemoteDayStaffCache, cloudRetryBackoffMs, cloudSoftForceKeys, cloudStaffSlotPushBackKeys, cloudSyncTimer, cloudUser, fbDb, setCloudLastSyncTimeStr, setCloudNextRetryAt, setCloudPermissionBlocked, setCloudPushInFlight, setCloudPushNeedsRetry, setCloudPushPromise, setCloudRetryBackoffMs, setCloudSyncTimer } from "../state/cloud-sync.js";
import { cloudPendingDirtyKeys, db } from "../state/core.js";
import { getStaffWriterSlots, isRealStaffAccount } from "../undo-auth-admin/06-staff-code-unlock.js";
import { hasMeaningfulData, hasSingleDayMeaningfulData, syncLocalDiskOnly } from "../print-export-storage/07-folder-sync-portable.js";
import { invalidatePerfCaches, persistDbToLocalStorage } from "../core/01-core-dialogs-state.js";
import { isValidDayKey, isValidMonthKey } from "../pure/data-sanitize.js";
import { managerPreviewStaffMode, setPreviewDeferredCloudPull } from "../state/undo-auth-admin.js";
import { pushManagerDayItemToCloud } from "./14-push-manager-day-boot.js";
import { scheduleSafeRemoteUIRefresh, stampManagerMergedTimestamps } from "./06-remote-apply.js";
import { setHtml } from "../core/safe-html.js";
import { showQuickToast } from "../print-export-storage/03-export-excel-json.js";
import { syncStaffProjectionsForMonthDays } from "./07-staff-projections.js";
import { otherTabActive } from "../state/pwa-boot.js";

// biến trạng thái đồng bộ chỉ được GHI trong thư mục 07-cloud-sync; phần khác của app gọi các hàm dưới đây.
// Hủy lượt đẩy đang hẹn giờ (nếu có). Trả về true nếu vừa hủy 1 lượt đang chờ.
export function cancelScheduledCloudPush() {
  if (!cloudSyncTimer) return false;
  clearTimeout(cloudSyncTimer);
  setCloudSyncTimer(null);
  return true;
}
// Lấy cờ "cần đẩy lại" và xóa cờ (người gọi tự đẩy ngay).
export function takeCloudPushRetryFlag() {
  const v = !!cloudPushNeedsRetry;
  setCloudPushNeedsRetry(false);
  return v;
}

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

// Gom danh sách việc cần đẩy: tháng (meta) / ngày đã đổi so với bản Cloud đã biết, và các tháng chờ "xóa dữ liệu tháng".
// Chỉ ĐỌC dữ liệu máy + bộ nhớ đồng bộ (và lấy hết hàng chờ cloudPendingDirtyKeys ra), không ghi Cloud.
export function collectCloudDirtyWork() {
  const dirtyMetas = [];
  const dirtyDays = [];
  const scanAll = (cloudPendingDirtyKeys.size === 0 || cloudPendingDirtyKeys.has("__ALL__") || cloudForceOverwriteKeys.size > 0);
  const candidateKeys = scanAll ? null : new Set(cloudPendingDirtyKeys);
  cloudPendingDirtyKeys.clear();

  const dirtyMetaMonthsSet = new Set(readPendingDirtyMetaMonths());
  const pendingResets = (!isRealStaffAccount() && typeof readPendingResetMonths === "function") ? readPendingResetMonths() : [];
  const pendingResetSet = new Set(pendingResets);
  const pendingResetMetaBases = pendingResetSet.size ? readPendingResetMetaBaselines() : {};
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
  const checkDay = (mk, m, dk) => {
    if (!isValidMonthKey(mk) || !isValidDayKey(dk) || !m || !m.days || !m.days[dk]) return;
    const dKey = `${mk}/day/${dk}`;
    const dObj = extractDayForCloud(m.days[dk]);
    const isForce = cloudForceOverwriteKeys.has(dKey);
    const hasBase = !!cloudLastSyncedMap[dKey];
    let staffSlotPushNeeded = false;
    if (isRealStaffAccount() && typeof getStaffWriterSlots === "function") {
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
      showQuickToast(`⚠️ Ngày ${dk}/${mk.slice(5)} quá lớn (${Math.round(dStr.length / 1024)}KB > 490KB) — chưa đẩy lên Cloud, hãy xóa bớt chi tiết thẻ / báo cáo thừa!`);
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
    candidateKeys.forEach(k => {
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
  return { dirtyMetas, dirtyDays, pendingResets, pendingResetSet, pendingResetMetaBases };
}

// ĐẨY THAY ĐỔI LÊN CLOUD — 1 lượt đẩy (chỉ 1 lượt chạy tại 1 thời điểm, lượt sau chờ lượt trước):
//   0. collectCloudDirtyWork(): gom tháng / ngày đã đổi so với bản Cloud đã biết (cloudLastSyncedMap).
//   1. pushBatchUpdatesToCloud(): ghi đè cứng gộp 1 lệnh (khôi phục, làm lại tháng, xóa trắng ngày).
//   2. pushManagerMetaItemToCloud(): từng tháng (meta), transaction gộp 3 bên.
//   3. Từng ngày: Quản lý -> pushManagerDayItemToCloud(); Nhân viên -> pushStaffDayItemToCloud().
//   4. Nút bảo mật, bản chiếu cho NV (syncStaffProjectionsForMonthDays), dọn dẹp sau chiếu.
//   5. finally: applyQueuedRemoteNodesAfterPush() áp các thay đổi Cloud đến trong lúc đẩy, hẹn lượt sau nếu cần.
export async function pushDirtyChangesToCloud(silent) {
  if (window.__hni23StoreSwitching) return; // đang chuyển cửa hàng -> tuyệt đối không gửi
  if (otherTabActive) return; // app đang được dùng ở tab khác của trình duyệt này
  if (window.__hni23BlockCloud) return; // máy còn kẹt số liệu cửa hàng khác -> không gửi lên HNI23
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

  const { dirtyMetas, dirtyDays, pendingResets, pendingResetSet, pendingResetMetaBases } = collectCloudDirtyWork();
  const secStr = JSON.stringify(buildCloudSecurityPayloadObj());
  const secPubStr = JSON.stringify(buildCloudSecurityPublicPayloadObj());
  const secMainDirty = (!isRealStaffAccount() && secStr !== cloudLastSyncedMap["security"]);
  const secPubDirty = (!isRealStaffAccount() && secPubStr !== cloudLastSyncedMap["securityPublic"]);
  const secDirty = secMainDirty || secPubDirty;

  if (dirtyMetas.length === 0 && dirtyDays.length === 0 && !secDirty && pendingResets.length === 0) {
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
  const committedDayKeys = new Set();
  const committedStaffPaths = new Map();
  const addCommittedStaffPath = (dKey, pth) => {
    if (!committedStaffPaths.has(dKey)) committedStaffPaths.set(dKey, new Set());
    committedStaffPaths.get(dKey).add(pth);
  };

  try {
    const batchUpdates = {};
    const batchMetaItems = [];
    const batchDayItems = [];
    const batchDeletedDayItems = [];
    const syncedProjMetas = {};
    const syncedProjDays = {};
    const deletedProjDays = {};
    const deferredPostProjCleanups = [];

    const staffOnlyWrite = isRealStaffAccount();
    const allowForceBatch = !staffOnlyWrite;
    // Ngữ cảnh dùng chung của lượt đẩy này cho các hàm con (gửi gộp, từng tháng, từng ngày NV / Quản lý):
    // getter/setter đọc & ghi thẳng vào biến cục bộ bên trên, nên mọi hàm con thấy cùng 1 trạng thái của lượt đẩy.
    const pushCtx = {
      get storeId() { return storeId; },
      get who() { return who; },
      get srvTs() { return srvTs; },
      get nowTs() { return nowTs; },
      get allowForceBatch() { return allowForceBatch; },
      get committedDayKeys() { return committedDayKeys; },
      get addCommittedStaffPath() { return addCommittedStaffPath; },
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

    if (!staffOnlyWrite && typeof syncStaffProjectionsForMonthDays === "function") {
      const projMonths = Array.from(new Set([...Object.keys(syncedProjMetas), ...Object.keys(syncedProjDays), ...Object.keys(deletedProjDays)]));
      for (const pmk of projMonths) {
        await syncStaffProjectionsForMonthDays(storeId, pmk, syncedProjMetas[pmk] || null, syncedProjDays[pmk] || null, deletedProjDays[pmk] || null, who);
      }
    }
    if (deferredPostProjCleanups.length) {
      let rmTid = null;
      await Promise.race([
        Promise.all(deferredPostProjCleanups.map(fn => fn())).then(() => { if (rmTid) clearTimeout(rmTid); }),
        new Promise(r => { rmTid = setTimeout(r, 1500); })
      ]);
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
    updateCloudStatusUI();
  } catch (err) {
    console.warn("Cloud real-time push error:", err);
    const errMsg = String(err && err.message ? err.message : err || "");
    if (/permission_denied/i.test(errMsg)) {
      setCloudPermissionBlocked(true);
      setCloudPushNeedsRetry(false);
      updateCloudStatusUI("⛔ Firebase Rules từ chối ghi dữ liệu — kiểm tra lại tab Rules trên Firebase Console!");
      showQuickToast("⛔ Firebase Rules chặn ghi — hãy kiểm tra quyền tài khoản!");
    } else {
      dirtyMetas.forEach(it => cloudPendingDirtyKeys.add(it.key));
      dirtyDays.forEach(it => cloudPendingDirtyKeys.add(it.key));
      if (secDirty || pendingResets.length) cloudPendingDirtyKeys.add("__ALL__");
      setCloudNextRetryAt(Date.now() + cloudRetryBackoffMs);
      const waitS = Math.round(cloudRetryBackoffMs / 1000);
      setCloudRetryBackoffMs(Math.min(60000, cloudRetryBackoffMs * 2));
      setCloudPushNeedsRetry(true);
      pushDeferredToBackoff = true;
      updateCloudStatusUI();
      if (!silent) showQuickToast(`⚠️ Chưa đẩy được lên Cloud (tự thử lại sau ${waitS} giây)`);
    }
  } finally {
    cloudInFlightKeys.clear();
    setCloudPushInFlight(false);
    if (applyQueuedRemoteNodesAfterPush(storeId, committedDayKeys, committedStaffPaths)) nonHydratingRetryNeeded = true;
    const waitOnActiveHydration = staffAnySkippedHydrating && !nonHydratingRetryNeeded && cloudHydratingStaffSlots.size > 0;
    if (cloudPushNeedsRetry && !waitOnActiveHydration && !pushDeferredToBackoff) {
      setCloudPushNeedsRetry(false);
      scheduleCloudDirtySync();
    }
    const doneResolve = resolvePushPromise;
    setCloudPushPromise(null);
    if (doneResolve) doneResolve();
  }
}

// Bước 0b: chia việc của lượt đẩy. Mục ghi đè cứng (làm lại tháng, khôi phục, xóa trắng ngày) gom vào 1 lệnh update
// (pushCtx.batch*); còn lại trả về để ghi từng mục bằng transaction có gộp 3 chiều.
export function planCloudPushBatch(pushCtx, dirtyMetas, dirtyDays, pendingResetSet, staffOnlyWrite) {
  const txMetas = [];
  const txDays = [];
  pushCtx.pendingResets.forEach(rmk => {
    Object.assign(pushCtx.batchUpdates, buildMonthClearUpdates(rmk));
  });
  dirtyMetas.forEach(item => {
    if (pushCtx.allowForceBatch && item.forceOverwrite) {
      pushCtx.batchUpdates[`months/${item.mk}/meta`] = { payload: item.localStr, updatedAt: pushCtx.srvTs, updatedBy: pushCtx.who, clientId: CLOUD_CLIENT_ID };
      pushCtx.batchMetaItems.push(item);
    } else {
      txMetas.push(item);
    }
  });
  dirtyDays.forEach(item => {
    const inPendingReset = pendingResetSet.has(item.mk);
    // ngày trống do xóa số (không phải khôi phục / làm lại tháng) KHÔNG xóa thẳng cả ngày trên Cloud nữa:
    // đi qua transaction để không đè ngày máy khác vừa khóa sổ và không xóa số NV khác vừa gửi mà máy này chưa nhận.
    const hardWipe = inPendingReset || (item.forceOverwrite && !item.softForce);
    if (!staffOnlyWrite && !hasSingleDayMeaningfulData(item.localObj) && hardWipe && (item.forceOverwrite || item.baseStr)) {
      pushCtx.batchUpdates[`months/${item.mk}/days/${item.dk}`] = null;
      if (!inPendingReset) {
        pushCtx.batchUpdates[`months/${item.mk}/dayStaff/${item.dk}`] = null;
        pushCtx.batchUpdates[`months/${item.mk}/dayShared/${item.dk}`] = null;
      }
      pushCtx.batchDeletedDayItems.push(item);
    } else if (pushCtx.allowForceBatch && item.forceOverwrite && !item.softForce) {
      stampManagerMergedTimestamps(item.localObj, null, pushCtx.nowTs, true, item.mk, item.dk);
      item.localStr = JSON.stringify(item.localObj);
      pushCtx.batchUpdates[`months/${item.mk}/days/${item.dk}`] = buildCloudDayNode(item.localStr, pushCtx.srvTs, pushCtx.who);
      if (!inPendingReset) {
        pushCtx.batchUpdates[`months/${item.mk}/dayStaff/${item.dk}`] = null;
        pushCtx.batchUpdates[`months/${item.mk}/dayShared/${item.dk}`] = null;
      }
      pushCtx.batchDayItems.push(item);
    } else {
      txDays.push(item);
    }
  });
  return { txMetas, txDays };
}

// Bước 1: gửi gộp 1 lệnh update cho các mục ghi đè cứng (khôi phục / làm lại tháng / xóa trắng ngày).
export async function pushBatchUpdatesToCloud(pushCtx) {
  if (Object.keys(pushCtx.batchUpdates).length > 0) {
    await fbDb.ref(`stores/${pushCtx.storeId}`).update(pushCtx.batchUpdates);
    pushCtx.batchMetaItems.forEach(item => {
      cloudLastSyncedMap[item.key] = item.localStr;
      if (typeof getMetaPseudoBase === "function" && getMetaPseudoBase(item.mk)) setMetaPseudoBase(item.mk, null);
      cloudForceOverwriteKeys.delete(item.key);
      clearPendingDirtyMetaMonth(item.mk);
      deleteRecentlyResetMetaBase(item.mk);
      pushCtx.syncedProjMetas[item.mk] = JSON.parse(item.localStr);
    });
    pushCtx.batchDayItems.forEach(item => {
      cloudLastSyncedMap[item.key] = item.localStr;
      cloudForceOverwriteKeys.delete(item.key);
      cloudSoftForceKeys.delete(item.key);
      pushCtx.committedDayKeys.add(item.key);
      if (!pushCtx.syncedProjDays[item.mk]) pushCtx.syncedProjDays[item.mk] = {};
      pushCtx.syncedProjDays[item.mk][item.dk] = JSON.parse(item.localStr);
      if (db?.[item.mk]?.days?.[item.dk]) {
        const uKeep = db[item.mk].days[item.dk].undoSnapshot || null;
        const stamped = JSON.parse(item.localStr);
        stamped.undoSnapshot = uKeep;
        db[item.mk].days[item.dk] = stamped;
      }
    });
    pushCtx.batchDeletedDayItems.forEach(item => {
      clearCloudDayCaches(item.mk, item.dk);
      if (!pushCtx.deletedProjDays[item.mk]) pushCtx.deletedProjDays[item.mk] = [];
      pushCtx.deletedProjDays[item.mk].push(item.dk);
    });
    pushCtx.pendingResets.forEach(rmk => {
      if (!pushCtx.batchMetaItems.some(it => it.mk === rmk) && (rmk in pushCtx.pendingResetMetaBases)) {
        setRecentlyResetMetaBase(rmk, pushCtx.pendingResetMetaBases[rmk]);
      }
      clearPendingMonthResetForCloud(rmk);
    });
    pushCtx.anySucceeded = true;
  }
}

// Bước 2: đẩy cấu hình 1 tháng (meta) bằng transaction gộp 3 bên.
export async function pushManagerMetaItemToCloud(pushCtx, item) {
  const ref = fbDb.ref(`stores/${pushCtx.storeId}/months/${item.mk}/meta`);
  let finalMergedMetaStr = item.localStr;
  let mergedDiffersFromLocal = false;

  const txRes = await ref.transaction(remoteNode => {
    if ((pushCtx.allowForceBatch && item.forceOverwrite) || !remoteNode || typeof remoteNode.payload !== "string") {
      finalMergedMetaStr = item.localStr;
      mergedDiffersFromLocal = false;
      return { payload: item.localStr, updatedAt: pushCtx.srvTs, updatedBy: pushCtx.who, clientId: CLOUD_CLIENT_ID };
    }
    try {
      const baseMeta = item.baseStr ? extractMonthMetaForCloud(JSON.parse(item.baseStr)) : extractMonthMetaForCloud({});
      const baseMetaStrEff = JSON.stringify(baseMeta);
      const remoteMeta = extractMonthMetaForCloud(JSON.parse(remoteNode.payload));
      const remoteStr = JSON.stringify(remoteMeta);
      if (remoteStr === baseMetaStrEff) {
        finalMergedMetaStr = item.localStr;
        mergedDiffersFromLocal = false;
        return { payload: item.localStr, updatedAt: pushCtx.srvTs, updatedBy: pushCtx.who, clientId: CLOUD_CLIENT_ID };
      }
      const merged = mergeMonthMetaThreeWay(baseMeta, item.localObj, remoteMeta);
      finalMergedMetaStr = JSON.stringify(merged);
      mergedDiffersFromLocal = (finalMergedMetaStr !== item.localStr);
      return { payload: finalMergedMetaStr, updatedAt: pushCtx.srvTs, updatedBy: pushCtx.who, clientId: CLOUD_CLIENT_ID };
    } catch {
      console.warn("Đọc cấu hình tháng trên Cloud lỗi — hủy ghi", item.key);
      return;
    }
  });

  if (txRes && txRes.committed) {
    cloudLastSyncedMap[item.key] = finalMergedMetaStr;
    if (getMetaPseudoBase(item.mk)) setMetaPseudoBase(item.mk, null);
    cloudForceOverwriteKeys.delete(item.key);
    clearPendingDirtyMetaMonth(item.mk);
    deleteRecentlyResetMetaBase(item.mk);
    try { pushCtx.syncedProjMetas[item.mk] = JSON.parse(finalMergedMetaStr); } catch {}
    pushCtx.anySucceeded = true;
    if (managerPreviewStaffMode) {
      setPreviewDeferredCloudPull(true);
    } else if (db[item.mk]) {
      const curLocalMeta = extractMonthMetaForCloud(db[item.mk]);
      const curLocalMetaStr = JSON.stringify(curLocalMeta);
      if (curLocalMetaStr !== item.localStr) {
        try {
          const serverMeta = JSON.parse(finalMergedMetaStr);
          const reMergedMeta = mergeMonthMetaThreeWay(item.localObj, curLocalMeta, serverMeta);
          Object.assign(db[item.mk], reMergedMeta);
          persistDbToLocalStorage();
          pushCtx.needUiRefresh = true;
          setCloudPushNeedsRetry(true);
        } catch {}
      } else if (mergedDiffersFromLocal) {
        try {
          Object.assign(db[item.mk], JSON.parse(finalMergedMetaStr));
          persistDbToLocalStorage();
          pushCtx.needUiRefresh = true;
        } catch {}
      }
    }
  }
}
