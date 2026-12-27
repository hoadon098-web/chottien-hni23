// Đồng bộ Cloud (tách từ 11-push-dirty.js, V18.4): đẩy 1 ngày của Quản lý lên Cloud, dọn sau khi gửi,
// ghép lại số trên máy sau khi gửi; theo dõi đăng nhập và khởi động đồng bộ lúc mở app.
import { persistDbToLocalStorage } from "../core/01-core-dialogs-state-p2.js";
import { swallow } from "../core/diag.js";
import { hasSingleDayMeaningfulData } from "../pure/day-has-data.js";
import { extractDayForCloud, stripDayHeavyDetails } from "../pure/sync-core.js";
import { mergeDayThreeWay } from "../pure/sync-merge.js";
import { cloudInFlightKeys, cloudLastDayCommittedTsMap, cloudLastSharedSyncedMap, cloudLastSlotSyncedMap, cloudLastSyncedMap, cloudRemoteDaySharedCache, cloudRemoteDayStaffCache, fbDb, setCloudPushNeedsRetry, needDb } from "../state/cloud-sync.js";
import { cloudPendingDirtyKeys, db } from "../state/core.js";
import { managerPreviewStaffMode, setPreviewDeferredCloudPull } from "../state/session.js";
import { noteRemoteDelta } from "../core/undo-remote-delta.js";
import { cleanupStaffSlotsAfterLock } from "../admin/04-late-submits-audit-backup.js";
import { showQuickToast } from "../core/ui-toast.js";
import { recordSelfDeletedDayNode, removeSelfDeletedDayEntry } from "./01-cloud-config-core.js";
import { persistCloudBaseMap } from "./03-persist-cloud-base-map.js";

export const dayPushAttemptGenMap = new Map();
export const dayPushCommitGenMap = new Map();

// Theo dõi các ô NV đã thấy (mốc slotMergedAt lớn nhất giữa bản máy này và bản Cloud ngay trước khi ghi).
/**
 * @param {any} localObj
 * @param {any} priorRemoteObj
 */
export function collectSeenSlotMergedAt(localObj, priorRemoteObj) {
  /** @type {Record<string, unknown>} */
  const seen = {};
  for (let s = 0; s <= 8; s++) {
    const ks = String(s);
    seen[ks] = Math.max(Number(localObj?.slotMergedAt?.[ks]) || 0, Number(priorRemoteObj?.slotMergedAt?.[ks]) || 0);
  }
  return seen;
}

/** Báo cáo trong dayShared mới hơn bản đã vào ngày? @param {Pick<HniDay, "ckDvReport" | "sharedReports"> | null} shared @param {HniDay} day */
function hasUnmergedReport(shared, day) {
  /** @param {{ uploadedAt?: number } | null | undefined} a @param {{ uploadedAt?: number } | null | undefined} b */
  const newer = (a, b) => Boolean(a) && (Number(a?.uploadedAt) || 0) > (Number(b?.uploadedAt) || 0);
  if (!shared) return false;
  return newer(shared.ckDvReport, day.ckDvReport)
    || Object.entries(shared.sharedReports || {}).some(([k, r]) => newer(r, (day.sharedReports || {})[k]));
}

/**
 * V27.2: dọn phần chung của ngày sau khi khóa. Báo cáo NV nạp đúng lúc khóa (chưa vào ngày) thì báo Quản lý, không xóa trong im lặng.
 * V27.3: dùng cả khi xóa trắng / hoàn tác ngày. seenTs = mốc phần chung máy này đã thấy: báo cáo cũ hơn là do Quản lý chủ động xóa.
 * @param {string} storeId @param {string} mk @param {string} dk @param {HniDay} lockedDay @param {number} [seenTs]
 */
async function removeSharedAfterLock(storeId, mk, dk, lockedDay, seenTs) {
  const ref = needDb().ref(`stores/${storeId}/months/${mk}/dayShared/${dk}`);
  const node = (await ref.once("value")).val();
  if (!node) return;
  let shared = null;
  try { shared = JSON.parse(node.payload); } catch (e) { swallow(e, "14-push-manager-day-boot:shared"); }
  const wiping = seenTs !== undefined;
  const missed = !node.byManager && (!wiping || (Number(node.updatedAt) || 0) > seenTs) && hasUnmergedReport(shared, lockedDay);
  await ref.remove();
  if (missed && wiping) showQuickToast(`⚠️ Ngày ${dk}/${mk.slice(5)}: nhân viên vừa nạp báo cáo đúng lúc xóa / hoàn tác ngày nên báo cáo đó chưa vào ngày này. Cần dùng thì nạp lại file.`);
  else if (missed) showQuickToast(`⚠️ Ngày ${dk}/${mk.slice(5)}: nhân viên nạp báo cáo đúng lúc khóa sổ nên báo cáo đó chưa vào ngày này. Cần dùng thì mở khóa rồi nạp lại file.`);
}

// Sau khi Quản lý ghi xong nhánh days/$dk: ghi nhận ngày cho bản chiếu NV và xếp lịch dọn nhánh NV / dayShared
// (ngày khóa sổ, ghi đè mềm, ngày trống, hoặc ô NV đã được gộp trong lần ghi này). Việc dọn chạy sau bước chiếu.
/**
 * @param {CloudPushCtx} pushCtx
 * @param {CloudDirtyDayItem} item
 * @param {string} finalMergedStr
 * @param {boolean} softForceTx
 * @param {any} txPriorRemoteObj
 * @param {any} commitMetaOpt
 */
export function scheduleManagerDayPostCommitCleanups(pushCtx, item, finalMergedStr, softForceTx, txPriorRemoteObj, commitMetaOpt) {
  try {
    const mergedObjCheck = JSON.parse(finalMergedStr);
    const mergedEmpty = !hasSingleDayMeaningfulData(mergedObjCheck);
    if (mergedEmpty) {
      if (!pushCtx.deletedProjDays[item.mk]) pushCtx.deletedProjDays[item.mk] = [];
      pushCtx.deletedProjDays[item.mk].push(item.dk);
    } else {
      if (!pushCtx.syncedProjDays[item.mk]) pushCtx.syncedProjDays[item.mk] = {};
      pushCtx.syncedProjDays[item.mk][item.dk] = mergedObjCheck;
    }
    if ((softForceTx || mergedEmpty) && !(mergedObjCheck && mergedObjCheck.locked)) {
      // ghi đè mềm / ngày trống: chỉ gỡ ô NV đã gộp; ô NV gửi sau mốc máy này đã thấy được chép sang
      // "Số gửi sau khóa sổ" để Quản lý xem lại, không xóa mất.
      const seenSharedTs = Math.max(Number(item.localObj.sharedMergedAt) || 0, Number(txPriorRemoteObj?.sharedMergedAt) || 0,
        Number(cloudRemoteDaySharedCache[item.mk]?.[item.dk]?.updatedAt) || 0);
      if (cloudRemoteDayStaffCache[item.mk]) delete cloudRemoteDayStaffCache[item.mk][item.dk];
      if (cloudRemoteDaySharedCache[item.mk]) delete cloudRemoteDaySharedCache[item.mk][item.dk];
      const fMk = item.mk, fDk = item.dk, fKey = item.key, fStr = finalMergedStr;
      const hasCommitMeta = !!(commitMetaOpt && typeof commitMetaOpt === "object");
      const txStartAttemptGen = hasCommitMeta ? (Number(commitMetaOpt.attemptGen) || 0) : 0;
      const txStartCommitGen = hasCommitMeta ? (Number(commitMetaOpt.commitGen) || 0) : 0;
      const txStartCommittedTs = hasCommitMeta ? (Number(commitMetaOpt.committedTs) || 0) : 0;
      const seenSlotMergedAt = collectSeenSlotMergedAt(item.localObj, txPriorRemoteObj);
      if (pushCtx.cleanedDayKeys) pushCtx.cleanedDayKeys.set(item.key, { hardWipe: false, locked: false, seenSlotMergedAt });
      pushCtx.deferredPostProjCleanups.push(async () => {
        await Promise.all([
          cleanupStaffSlotsAfterLock(pushCtx.storeId, fMk, fDk, mergedObjCheck, seenSlotMergedAt, "Số NV gửi khi Quản lý đang xóa / hoàn tác ngày — chưa vào bảng chính").catch(() => {}),
          removeSharedAfterLock(pushCtx.storeId, fMk, fDk, mergedObjCheck, seenSharedTs).catch(() => {})
        ]);
        if (mergedEmpty) {
          // Chỉ xóa nút ngày khi trên Cloud vẫn đúng là bản trống máy này vừa ghi (chưa ai ghi thêm / khóa).
          /** @type {any} */
          let pendingSelfDelEntry = null;
          await needDb().ref(`stores/${pushCtx.storeId}/months/${fMk}/days/${fDk}`).transaction(/** @returns {unknown} */ (cur) => {
            if (pendingSelfDelEntry) {
              removeSelfDeletedDayEntry(fKey, pendingSelfDelEntry);
              pendingSelfDelEntry = null;
            }
            if (!cur) return;
            if (cur.payload !== fStr || cur.locked) return;
            pendingSelfDelEntry = recordSelfDeletedDayNode(fKey, {
              clientId: String(cur.clientId || ""),
              updatedAt: Number(cur.updatedAt) || 0,
              payload: cur.payload
            });
            return null;
          }).then((r) => {
            if (r && r.committed && !(r.snapshot && r.snapshot.val())) {
              const sameBase = cloudLastSyncedMap[fKey] === fStr;
              const sameRunOrNotInFlight = pushCtx.isActive ? true : !cloudInFlightKeys.has(fKey);
              const sameCommittedTs = !hasCommitMeta || (Number(cloudLastDayCommittedTsMap[fKey]) || 0) === txStartCommittedTs;
              const sameAttemptGen = !hasCommitMeta || (dayPushAttemptGenMap.get(fKey) || 0) === txStartAttemptGen;
              const sameCommitGen = !hasCommitMeta || (dayPushCommitGenMap.get(fKey) || 0) === txStartCommitGen;
              if (sameBase && sameRunOrNotInFlight && sameCommittedTs && sameAttemptGen && sameCommitGen) {
                delete cloudLastSyncedMap[fKey];
                if (!pushCtx.isActive) persistCloudBaseMap();
              }
            } else if (pendingSelfDelEntry) {
              removeSelfDeletedDayEntry(fKey, pendingSelfDelEntry);
            }
            pendingSelfDelEntry = null;
          }).catch(() => {
            if (pendingSelfDelEntry) {
              removeSelfDeletedDayEntry(fKey, pendingSelfDelEntry);
              pendingSelfDelEntry = null;
            }
          });
        }
      });
    } else if (mergedObjCheck && mergedObjCheck.locked) {
      if (cloudRemoteDayStaffCache[item.mk]) delete cloudRemoteDayStaffCache[item.mk][item.dk];
      if (cloudRemoteDaySharedCache[item.mk]) delete cloudRemoteDaySharedCache[item.mk][item.dk];
      const lockMk = item.mk, lockDk = item.dk;
      // không xóa thẳng cả nhánh dayStaff — chỉ xóa ô đã gộp; ô NV gửi đúng lúc khóa được cứu sang lateSubmits.
      const seenSlotMergedAt = collectSeenSlotMergedAt(item.localObj, txPriorRemoteObj);
      if (pushCtx.cleanedDayKeys) pushCtx.cleanedDayKeys.set(item.key, { hardWipe: false, locked: true, seenSlotMergedAt });
      pushCtx.deferredPostProjCleanups.push(() => Promise.all([
        cleanupStaffSlotsAfterLock(pushCtx.storeId, lockMk, lockDk, mergedObjCheck, seenSlotMergedAt).catch(() => {}),
        removeSharedAfterLock(pushCtx.storeId, lockMk, lockDk, mergedObjCheck).catch(() => {})
      ]));
    } else if (mergedObjCheck) {
      for (let s = 0; s <= 8; s++) {
        const ks = String(s);
        const mergedSlotTs = Number(mergedObjCheck.slotMergedAt?.[ks]) || 0;
        const priorSlotTs = Number(txPriorRemoteObj?.slotMergedAt?.[ks]) || 0;
        const slotModifiedInTx = mergedSlotTs > priorSlotTs;
        const cachedSt = cloudRemoteDayStaffCache?.[item.mk]?.[item.dk]?.[ks];
        const cachedStStale = !!(cachedSt && mergedSlotTs > 0 && mergedSlotTs >= (Number(cachedSt.updatedAt) || 0));
        if (slotModifiedInTx || cachedStStale) {
          if (cloudRemoteDayStaffCache?.[item.mk]?.[item.dk]) delete cloudRemoteDayStaffCache[item.mk][item.dk][ks];
          delete cloudLastSlotSyncedMap[`${item.mk}/dayStaff/${item.dk}/${ks}`];
          const stRef = needDb().ref(`stores/${pushCtx.storeId}/months/${item.mk}/dayStaff/${item.dk}/${ks}`);
          pushCtx.deferredPostProjCleanups.push(() =>
            stRef.transaction(/** @returns {unknown} */ (cur) => {
              if (!cur) return;
              if ((Number(cur.updatedAt) || 0) <= mergedSlotTs) return null;
              return;
            }).catch(() => /** @type {FbDataSnapshot | null} */ (null))
          );
        }
      }
      const mergedSharedTs = Number(mergedObjCheck.sharedMergedAt) || 0;
      const priorSharedTs = Number(txPriorRemoteObj?.sharedMergedAt) || 0;
      const cachedSh = cloudRemoteDaySharedCache?.[item.mk]?.[item.dk];
      const cachedShStale = !!(cachedSh && mergedSharedTs > 0 && mergedSharedTs >= (Number(cachedSh.updatedAt) || 0));
      if (mergedSharedTs > priorSharedTs || cachedShStale) {
        if (cloudRemoteDaySharedCache?.[item.mk]) delete cloudRemoteDaySharedCache[item.mk][item.dk];
        delete cloudLastSharedSyncedMap[`${item.mk}/dayShared/${item.dk}`];
        const shRef = needDb().ref(`stores/${pushCtx.storeId}/months/${item.mk}/dayShared/${item.dk}`);
        pushCtx.deferredPostProjCleanups.push(() =>
          shRef.transaction(/** @returns {unknown} */ (cur) => {
            if (!cur) return;
            if ((Number(cur.updatedAt) || 0) <= mergedSharedTs) return null;
            return;
          }).catch(() => /** @type {FbDataSnapshot | null} */ (null))
        );
      }
    }
  } catch (e) { swallow(e, "14-push-manager-day-boot:352"); }
}

// Sau khi Quản lý ghi xong: nếu trong lúc đẩy máy này đã sửa tiếp thì gộp 3 chiều lại và hẹn đẩy lần nữa;
// nếu Cloud gộp ra khác bản máy thì lấy bản đã gộp. Giữ nguyên undoSnapshot của máy.
/**
 * @param {CloudPushCtx} pushCtx
 * @param {CloudDirtyDayItem} item
 * @param {string} finalMergedStr
 * @param {boolean} mergedDiffersFromLocal
 */
export function reconcileLocalDayAfterManagerPush(pushCtx, item, finalMergedStr, mergedDiffersFromLocal) {
  if (managerPreviewStaffMode) {
    setPreviewDeferredCloudPull(true);
  } else if (db[item.mk] && db[item.mk].days && db[item.mk].days[item.dk]) {
    const isPendingPruneDay = !!(Array.isArray(pushCtx.pendingPrunes) && pushCtx.pendingPrunes.includes(item.mk));
    const curLocalObj = extractDayForCloud(db[item.mk].days[item.dk]);
    const curLocalStr = JSON.stringify(curLocalObj);
    if (curLocalStr !== item.localStr) {
      try {
        const mergedFromServer = JSON.parse(finalMergedStr);
        let reMerged = mergeDayThreeWay(item.localObj, curLocalObj, mergedFromServer, false, -1).merged;
        if (isPendingPruneDay) reMerged = extractDayForCloud(stripDayHeavyDetails(reMerged).day);
        reMerged.undoSnapshot = db[item.mk].days[item.dk]?.undoSnapshot || null;
        db[item.mk].days[item.dk] = reMerged;
        noteRemoteDelta(item.mk, item.dk, curLocalStr, JSON.stringify(extractDayForCloud(reMerged)));
        persistDbToLocalStorage();
        pushCtx.needUiRefresh = true;
        cloudPendingDirtyKeys.add(item.key);
        setCloudPushNeedsRetry(true);
      } catch (e) { swallow(e, "14-push-manager-day-boot:375"); }
    } else {
      cloudPendingDirtyKeys.delete(item.key);
      if (mergedDiffersFromLocal) {
        try {
          const mergedObj = JSON.parse(finalMergedStr);
          mergedObj.undoSnapshot = db[item.mk].days[item.dk]?.undoSnapshot || null;
          db[item.mk].days[item.dk] = mergedObj;
          noteRemoteDelta(item.mk, item.dk, curLocalStr, JSON.stringify(extractDayForCloud(mergedObj)));
          persistDbToLocalStorage();
          pushCtx.needUiRefresh = true;
        } catch (e) { swallow(e, "14-push-manager-day-boot:385"); }
      }
    }
  } else {
    cloudPendingDirtyKeys.delete(item.key);
  }
}
