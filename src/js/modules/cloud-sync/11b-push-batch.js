// Tách từ 11-push-dirty.js (V21.2): chia lô và gửi thay đổi lên Cloud, gửi thông tin tháng của Quản lý, hoàn tất nén tháng cũ.
import { persistDbToLocalStorage } from "../core/01-core-dialogs-state-p2.js";
import { swallow } from "../core/diag.js";
import { isRealStaffAccount } from "../core/session-role.js";
import { hasSingleDayMeaningfulData } from "../pure/day-has-data.js";
import { CLOUD_CLIENT_ID } from "../pure/app-keys.js";
import { isValidDayKey } from "../pure/data-sanitize.js";
import { buildMonthClearUpdates, dayHasUnprunedHeavyDetails, extractDayForCloud, extractMonthMetaForCloud } from "../pure/sync-core.js";
import { mergeDayThreeWay } from "../pure/sync-merge.js";
import { mergeMonthMetaThreeWay } from "../pure/sync-merge-slices.js";
import { cloudDeniedKeys, cloudForceOverwriteKeys, cloudLastDayCommittedTsMap, cloudLastSharedSyncedMap, cloudLastSlotSyncedMap, cloudLastSyncedMap, cloudSoftForceKeys, fbDb, setCloudPushNeedsRetry, needDb } from "../state/cloud-sync.js";
import { cloudPendingDirtyKeys, db } from "../state/core.js";
import { managerPreviewStaffMode, setPreviewDeferredCloudPull } from "../state/session.js";
import { clearAllowPayloadMatchSelfDeletes, clearPendingDirtyMetaMonth, recordSelfDeletedDayNode } from "./01-cloud-config-core.js";
import { clearPendingMonthPruneForCloud, clearPendingMonthResetForCloud, readPendingPruneMonths } from "../core/cloud-pending.js";
import { getMetaPseudoBase, setMetaPseudoBase } from "../core/cloud-meta-base.js";
import { clearCloudDayCaches, deleteRecentlyResetMetaBase, setRecentlyResetMetaBase } from "./01-has-month-custom-meta.js";
import { buildCloudDayNode } from "./03-conflict-backup.js";
import { stampManagerMergedTimestamps } from "./06-remote-apply-p2.js";
import { forgetCloud, rememberCloud } from "../state/cloud-known.js";

// Bước 0b: chia việc của lượt đẩy. Mục ghi đè cứng (làm lại tháng, khôi phục, xóa trắng ngày) gom vào 1 lệnh update
// (pushCtx.batch*); còn lại trả về để ghi từng mục bằng transaction có gộp 3 chiều.
/**
 * @param {CloudPushCtx} pushCtx
 * @param {CloudDirtyMetaItem[]} dirtyMetas
 * @param {CloudDirtyDayItem[]} dirtyDays
 * @param {Set<string>} pendingResetSet
 * @param {boolean} staffOnlyWrite
 */
export function planCloudPushBatch(pushCtx, dirtyMetas, dirtyDays, pendingResetSet, staffOnlyWrite) {
  /** @type {CloudDirtyMetaItem[]} */
  const txMetas = [];
  /** @type {CloudDirtyDayItem[]} */
  const txDays = [];
  pushCtx.pendingResets.forEach((rmk) => {
    Object.assign(pushCtx.batchUpdates, buildMonthClearUpdates(rmk));
  });
  dirtyMetas.forEach((item) => {
    if (pushCtx.allowForceBatch && item.forceOverwrite) {
      pushCtx.batchUpdates[`months/${item.mk}/meta`] = { payload: item.localStr, updatedAt: pushCtx.srvTs, updatedBy: pushCtx.who, clientId: CLOUD_CLIENT_ID };
      pushCtx.batchMetaItems.push(item);
    } else {
      txMetas.push(item);
    }
  });
  dirtyDays.forEach((item) => {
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
/**
 * @param {CloudPushCtx} pushCtx
 */
export async function pushBatchUpdatesToCloud(pushCtx) {
  if (Object.keys(pushCtx.batchUpdates).length > 0) {
    await needDb().ref(`stores/${pushCtx.storeId}`).update(pushCtx.batchUpdates);
    pushCtx.batchMetaItems.forEach((item) => {
      rememberCloud("base", [item.key], item.localStr);
      if (getMetaPseudoBase(item.mk)) setMetaPseudoBase(item.mk, null);
      cloudForceOverwriteKeys.delete(item.key);
      clearPendingDirtyMetaMonth(item.mk);
      deleteRecentlyResetMetaBase(item.mk);
      pushCtx.syncedProjMetas[item.mk] = JSON.parse(item.localStr);
      if (!db?.[item.mk] || JSON.stringify(extractMonthMetaForCloud(db[item.mk])) === item.localStr) {
        cloudPendingDirtyKeys.delete(item.key);
      }
    });
    pushCtx.batchDayItems.forEach((item) => {
      clearAllowPayloadMatchSelfDeletes(item.key);
      rememberCloud("base", [item.key], item.localStr);
      cloudForceOverwriteKeys.delete(item.key);
      cloudSoftForceKeys.delete(item.key);
      pushCtx.committedDayKeys.add(item.key);
      pushCtx.cleanedDayKeys.set(item.key, { hardWipe: true, locked: false, seenSlotMergedAt: null });
      if (!pushCtx.syncedProjDays[item.mk]) pushCtx.syncedProjDays[item.mk] = {};
      pushCtx.syncedProjDays[item.mk][item.dk] = JSON.parse(item.localStr);
      if (db?.[item.mk]?.days?.[item.dk]) {
        const uKeep = db[item.mk].days[item.dk].undoSnapshot || null;
        let stamped = JSON.parse(item.localStr);
        // V27.3: trong lúc chờ Cloud nhận, máy này đã sửa tiếp thì gộp phần sửa thêm vào và để lượt sau gửi nốt.
        const liveNow = extractDayForCloud(db[item.mk].days[item.dk]);
        /** @param {HniDay} d */
        const sig = (d) => JSON.stringify({ ...d, slotMergedAt: null, sharedMergedAt: 0 });
        if (sig(liveNow) !== sig(stamped)) {
          stamped = extractDayForCloud(mergeDayThreeWay(stamped, liveNow, stamped, false, -1).merged);
          setCloudPushNeedsRetry(true);
        }
        stamped.undoSnapshot = uKeep;
        db[item.mk].days[item.dk] = stamped;
      }
      if (!db?.[item.mk]?.days?.[item.dk] || JSON.stringify(extractDayForCloud(db[item.mk].days[item.dk])) === item.localStr) {
        cloudPendingDirtyKeys.delete(item.key);
      }
    });
    pushCtx.batchDeletedDayItems.forEach((item) => {
      if (typeof item.baseStr === "string" && item.baseStr) {
        recordSelfDeletedDayNode(item.key, {
          clientId: CLOUD_CLIENT_ID,
          updatedAt: Number(cloudLastDayCommittedTsMap[item.key]) || 0,
          payload: item.baseStr,
          allowPayloadMatch: true
        });
      }
      clearCloudDayCaches(item.mk, item.dk);
      pushCtx.cleanedDayKeys.set(item.key, { hardWipe: true, locked: false, seenSlotMergedAt: null });
      if (!pushCtx.deletedProjDays[item.mk]) pushCtx.deletedProjDays[item.mk] = [];
      pushCtx.deletedProjDays[item.mk].push(item.dk);
      if (!db?.[item.mk]?.days?.[item.dk] || !hasSingleDayMeaningfulData(db[item.mk].days[item.dk])) {
        cloudPendingDirtyKeys.delete(item.key);
      }
    });
    pushCtx.pendingResets.forEach((rmk) => {
      if (!pushCtx.batchMetaItems.some((it) => it.mk === rmk) && (rmk in pushCtx.pendingResetMetaBases)) {
        setRecentlyResetMetaBase(rmk, pushCtx.pendingResetMetaBases[rmk]);
      }
      clearPendingMonthResetForCloud(rmk);
    });
    pushCtx.anySucceeded = true;
  }
}
// Bước 2: đẩy cấu hình 1 tháng (meta) bằng transaction gộp 3 bên.
/**
 * @param {CloudPushCtx} pushCtx
 * @param {CloudDirtyMetaItem} item
 */
export async function pushManagerMetaItemToCloud(pushCtx, item) {
  const ref = needDb().ref(`stores/${pushCtx.storeId}/months/${item.mk}/meta`);
  let finalMergedMetaStr = item.localStr;
  let mergedDiffersFromLocal = false;

  const txRes = await ref.transaction((remoteNode) => {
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
    rememberCloud("base", [item.key], finalMergedMetaStr);
    if (getMetaPseudoBase(item.mk)) setMetaPseudoBase(item.mk, null);
    cloudForceOverwriteKeys.delete(item.key);
    clearPendingDirtyMetaMonth(item.mk);
    deleteRecentlyResetMetaBase(item.mk);
    try { pushCtx.syncedProjMetas[item.mk] = JSON.parse(finalMergedMetaStr); } catch (e) { swallow(e, "11b-push-batch:157"); }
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
        } catch (e) { swallow(e, "11b-push-batch:172"); }
      } else {
        cloudPendingDirtyKeys.delete(item.key);
        if (mergedDiffersFromLocal) {
          try {
            Object.assign(db[item.mk], JSON.parse(finalMergedMetaStr));
            persistDbToLocalStorage();
            pushCtx.needUiRefresh = true;
          } catch (e) { swallow(e, "11b-push-batch:180"); }
        }
      }
    } else {
      cloudPendingDirtyKeys.delete(item.key);
    }
  } else {
    cloudPendingDirtyKeys.add(item.key);
    setCloudPushNeedsRetry(true);
  }
}
export function hasRetryablePendingPruneMonths() {
  if (isRealStaffAccount()) return false;
  const prunes = readPendingPruneMonths();
  if (!prunes.length) return false;
  const deniedKeys = Array.from(cloudDeniedKeys.keys());
  return prunes.some(pmk => {
    const pfx = `${pmk}/day/`;
    const metaKey = `${pmk}/meta`;
    const hasDenied = deniedKeys.some(k => k.startsWith(pfx) || k === metaKey);
    if (!hasDenied) return true;
    const days = db?.[pmk]?.days;
    if (!days || typeof days !== "object") return false;
    return Object.keys(days).some(dk => {
      if (!isValidDayKey(dk) || !days[dk]) return false;
      const dKey = `${pmk}/day/${dk}`;
      const dObj = extractDayForCloud(days[dk]);
      const hasBase = !!cloudLastSyncedMap[dKey];
      if (!hasSingleDayMeaningfulData(dObj) && !hasBase && !cloudForceOverwriteKeys.has(dKey)) return false;
      const dStr = JSON.stringify(dObj);
      if (cloudDeniedKeys.has(dKey) && cloudDeniedKeys.get(dKey) === dStr) return false;
      return dStr !== cloudLastSyncedMap[dKey] || cloudForceOverwriteKeys.has(dKey);
    });
  });
}
// Hoàn tất nén tháng cũ bị gián đoạn mạng trước đó: sau khi mọi ngày của tháng đã đẩy gộp 3 chiều xong,
// dọn nhánh dayStaff / dayShared cũ, đóng dấu prunedAt và đồng bộ meta lên Cloud.
/**
 * @param {CloudPushCtx} pushCtx
 * @param {string} storeId
 * @param {boolean} staffOnlyWrite
 */
export async function finalizePendingPrunedMonths(pushCtx, storeId, staffOnlyWrite) {
  if (staffOnlyWrite || !Array.isArray(pushCtx.pendingPrunes) || !pushCtx.pendingPrunes.length) return;
  for (const pmk of pushCtx.pendingPrunes) {
    if (pushCtx.uncommittedPruneMonths && pushCtx.uncommittedPruneMonths.has(pmk)) continue;
    const pfx = `${pmk}/day/`;
    const metaKey = `${pmk}/meta`;
    if (Array.from(cloudPendingDirtyKeys).some(k => k.startsWith(pfx))) continue;
    if (Array.from(cloudDeniedKeys.keys()).some(k => k.startsWith(pfx) || k === metaKey)) continue;
    if (db?.[pmk]?.days && Object.values(db[pmk].days).some(dayHasUnprunedHeavyDetails)) continue;
    await needDb().ref(`stores/${storeId}`).update({
      [`months/${pmk}/dayStaff`]: null,
      [`months/${pmk}/dayShared`]: null
    });
    forgetCloud("dayStaff", [pmk]);
    forgetCloud("dayShared", [pmk]);
    Object.keys(cloudLastSharedSyncedMap).forEach(k => { if (k.startsWith(`${pmk}/dayShared/`)) forgetCloud("sharedSent", [k]); });
    Object.keys(cloudLastSlotSyncedMap).forEach(k => { if (k.startsWith(`${pmk}/dayStaff/`)) forgetCloud("slotSent", [k]); });
    let canClearPrune = !(pushCtx.uncommittedPruneMonths && pushCtx.uncommittedPruneMonths.has(pmk));
    if (db && db[pmk] && typeof db[pmk] === "object") {
      if (!(Number(db[pmk].prunedAt) > 0)) {
        db[pmk].prunedAt = pushCtx.nowTs;
        persistDbToLocalStorage();
      }
      const metaObj = extractMonthMetaForCloud(db[pmk]);
      const metaStr = JSON.stringify(metaObj);
      if (metaStr !== cloudLastSyncedMap[metaKey]) {
        await pushManagerMetaItemToCloud(pushCtx, {
          mk: pmk,
          key: metaKey,
          localObj: metaObj,
          localStr: metaStr,
          baseStr: cloudLastSyncedMap[metaKey] || getMetaPseudoBase(pmk) || null,
          forceOverwrite: false
        });
      }
      const latestMetaStr = JSON.stringify(extractMonthMetaForCloud(db[pmk]));
      if (cloudLastSyncedMap[metaKey] !== latestMetaStr || cloudPendingDirtyKeys.has(metaKey)) {
        canClearPrune = false;
      }
    }
    if (canClearPrune && !(pushCtx.uncommittedPruneMonths && pushCtx.uncommittedPruneMonths.has(pmk))) {
      clearPendingMonthPruneForCloud(pmk);
    }
    pushCtx.anySucceeded = true;
    pushCtx.needUiRefresh = true;
  }
}
