// Đồng bộ Cloud (tách từ 11-push-dirty.js, V18.4): áp các nút Cloud đến trong lúc đang gửi, đẩy phần của
// nhân viên (ngày, lát dùng chung, lát theo ô NV) và tải lại lát NV mới nhất khi cần.
import { applyRemoteDayNode } from "./08-staff-active-slot.js";
import { applyRemoteDayPublicNode, applyRemoteDaySlotProjectionNode } from "./07-staff-projections.js";
import { applyRemoteDayRemoval, getCloudNowMs, handleRemoteMetaRemoved, isSelfDeletedDayEcho } from "./01-cloud-config-core.js";
import { applyRemoteMetaNode, scheduleSafeRemoteUIRefresh } from "./06-remote-apply.js";
import { applyRemoteDaySharedNode, applyRemoteDayStaffGroup } from "./06-remote-apply-p2.js";
import { extractDayForCloud } from "../pure/sync-core.js";
import { extractSharedDaySlice } from "../pure/sync-slot-projection.js";
import { mergeSharedDaySliceThreeWay } from "../pure/sync-merge-slices.js";
import { clampMoneyInt } from "../pure/data-sanitize.js";
import { getActiveStaffSelfEditIdx } from "../undo-auth-admin/06-staff-code-unlock.js";
import { CLOUD_CLIENT_ID, SNAPSHOT_TS_KEY } from "../pure/app-keys.js";
import { cloudConnected, cloudLastDayCommittedTsMap, cloudLastSharedSyncedMap, cloudLastSlotSyncedMap, cloudQueuedRemoteNodes, cloudRemoteDayPublicCache, cloudRemoteDaySharedCache, cloudRemoteDaySlotProjCache, cloudRemoteDayStaffCache, cloudStaffSlotPushBackKeys, fbDb, setCloudApplyingRemote, setCloudLastSyncTimeStr, setCloudPushNeedsRetry, setCloudQueuedRemoteNodes } from "../state/cloud-sync.js";
import { cloudPendingDirtyKeys, db } from "../state/core.js";
import { invalidatePerfCaches, persistDbToLocalStorage, safeStorageSet } from "../core/01-core-dialogs-state-p2.js";
import { managerPreviewStaffMode, setPreviewDeferredCloudPull } from "../state/undo-auth-admin.js";
import { scheduleCloudDirtySync } from "./11-push-dirty.js";
import { persistCloudBaseMap } from "./03-conflict-backup.js";
import { updateCloudStatusUI } from "./15-cloud-modal-ui-p2.js";
import { showQuickToast } from "../core/ui-toast.js";
import { syncLocalDiskOnly } from "../print-export-storage/07-folder-sync-portable.js";
import { swallow } from "../core/diag.js";

// Áp dụng các thay đổi từ Cloud đã xếp hàng trong lúc lượt đẩy chạy (listener không áp ngay để tránh đè số đang gửi).
// Trả về true nếu có nút cần đẩy ngược lại lên Cloud.
/**
 * @param {any} storeId
 * @param {any} committedDayKeys
 * @param {any} committedStaffPaths
 * @param {any} cleanedDayKeysOpt
 */
export function applyQueuedRemoteNodesAfterPush(storeId, committedDayKeys, committedStaffPaths, cleanedDayKeysOpt) {
  const queuedKeys = Object.keys(cloudQueuedRemoteNodes);
  if (queuedKeys.length && managerPreviewStaffMode) {
    setCloudQueuedRemoteNodes({});
    setPreviewDeferredCloudPull(true);
  } else if (queuedKeys.length) {
    const toApply = cloudQueuedRemoteNodes;
    setCloudQueuedRemoteNodes({});
    let qChanged = false, qTouchedBase = false, qPushBack = false;
    setCloudApplyingRemote(true);
    try {
      queuedKeys.forEach(qk => {
        const q = toApply[qk];
        if (!q) return;
        let r = { changed: false, needsPushBack: false };
        if (q.kind === "dayStaffSlotRemoved") {
          if (cloudRemoteDayStaffCache?.[q.mk]?.[String(q.dk)]) delete cloudRemoteDayStaffCache[q.mk][String(q.dk)][String(q.slot)];
          delete cloudLastSlotSyncedMap[`${q.mk}/dayStaff/${q.dk}/${q.slot}`];
        } else if (q.kind === "dayStaffRemoved") {
          if (cloudRemoteDayStaffCache[q.mk]) delete cloudRemoteDayStaffCache[q.mk][String(q.dk)];
          for (let si = 0; si <= 8; si++) delete cloudLastSlotSyncedMap[`${q.mk}/dayStaff/${q.dk}/${si}`];
        } else if (q.kind === "daySharedRemoved") {
          if (cloudRemoteDaySharedCache[q.mk]) delete cloudRemoteDaySharedCache[q.mk][String(q.dk)];
          delete cloudLastSharedSyncedMap[`${q.mk}/dayShared/${q.dk}`];
        } else if (q.kind === "daySlotRemoved") {
          if (cloudRemoteDaySlotProjCache?.[q.mk]?.[String(q.dk)]) delete cloudRemoteDaySlotProjCache[q.mk][String(q.dk)][String(q.slot)];
        } else if (q.kind === "metaRemoved") {
          if (handleRemoteMetaRemoved(q.mk, true)) r = { changed: true, needsPushBack: false };
          else qTouchedBase = true;
        } else if (q.kind === "dayRemoved" || q.kind === "dayPubRemoved") {
          const dKey = `${q.mk}/day/${q.dk}`;
          if (q.kind === "dayRemoved" && isSelfDeletedDayEcho(dKey, q.val)) {
            // Tự xóa nút trống của chính máy này (xếp hàng trong lúc đẩy) -> bỏ qua.
          } else if (committedDayKeys.has(dKey) && fbDb) {
            if (q.kind === "dayRemoved") {
              const pth = `stores/${storeId}/months/${q.mk}/days/${q.dk}`;
              fbDb.ref(pth).once("value").then((/** @type {any} */ sn) => {
                if (!sn.val() && !cloudPendingDirtyKeys.has(dKey)) {
                  if (applyRemoteDayRemoval(q.mk, q.dk)) {
                    invalidatePerfCaches(); persistDbToLocalStorage(); persistCloudBaseMap(); syncLocalDiskOnly(); updateCloudStatusUI(); scheduleSafeRemoteUIRefresh();
                  }
                }
              }).catch(() => {});
            } else {
              const checkPaths = [`stores/${storeId}/months/${q.mk}/dayPublic/${q.dk}`];
              const extraSet = committedStaffPaths.get(dKey);
              if (extraSet) extraSet.forEach((/** @type {string} */ p) => checkPaths.push(p));
              const actSlot = (typeof getActiveStaffSelfEditIdx === "function") ? getActiveStaffSelfEditIdx(q.mk, Number(q.dk)) : -1;
              if (actSlot >= 0) {
                const actP = `stores/${storeId}/months/${q.mk}/dayStaff/${q.dk}/${actSlot}`;
                if (!checkPaths.includes(actP)) checkPaths.push(actP);
              }
              Promise.all(checkPaths.map(p => fbDb.ref(p).once("value").then((/** @type {any} */ sn) => !!sn.val())))
                .then(existsArr => {
                  const pubExists = !!existsArr[0];
                  const anyStaffExists = existsArr.slice(1).some(Boolean);
                  if (!pubExists && !anyStaffExists) {
                    if (applyRemoteDayRemoval(q.mk, q.dk)) {
                      invalidatePerfCaches(); persistDbToLocalStorage(); persistCloudBaseMap(); syncLocalDiskOnly(); updateCloudStatusUI(); scheduleSafeRemoteUIRefresh();
                    }
                  } else if (!pubExists && anyStaffExists) {
                    if (cloudRemoteDayPublicCache?.[q.mk]) delete cloudRemoteDayPublicCache[q.mk][String(q.dk)];
                  }
                }).catch(() => {});
            }
          } else {
            qTouchedBase = true;
            if (applyRemoteDayRemoval(q.mk, q.dk, true)) r = { changed: true, needsPushBack: false };
          }
        } else if (q.kind === "day" && q.val && committedDayKeys.has(`${q.mk}/day/${q.dk}`)
          && (Number(q.val.updatedAt) || 0) <= (Number(cloudLastDayCommittedTsMap[`${q.mk}/day/${q.dk}`]) || 0)) {
          // Bản Cloud cũ hơn lần máy này vừa ghi xong (transaction đã gộp bản mới nhất) -> bỏ qua, không áp số cũ.
        } else if (q.val && (q.kind === "dayShared" || q.kind === "dayStaff")
          && cleanedDayKeysOpt && cleanedDayKeysOpt.has(`${q.mk}/day/${q.dk}`)) {
          const cleanedInfo = cleanedDayKeysOpt.get(`${q.mk}/day/${q.dk}`);
          if (q.kind === "dayStaff" && !cleanedInfo.hardWipe && !cleanedInfo.locked && fbDb) {
            /** @type {Record<string, any>} */
            const filtered = {};
            Object.keys(q.val || {}).forEach(sk => {
              const node = q.val[sk];
              const seenTs = Number(cleanedInfo.seenSlotMergedAt?.[String(sk)]) || 0;
              if (node && typeof node.payload === "string" && Number(node.updatedAt || 0) > seenTs) {
                filtered[sk] = node;
              }
            });
            if (Object.keys(filtered).length) {
              const pth = `stores/${storeId}/months/${q.mk}/dayStaff/${q.dk}`;
              fbDb.ref(pth).once("value").then((/** @type {any} */ sn) => {
                const live = sn && typeof sn.val === "function" ? sn.val() : null;
                if (!live || typeof live !== "object") return;
                /** @type {Record<string, any>} */
                const liveFiltered = {};
                Object.keys(filtered).forEach(sk => {
                  if (live[sk] && typeof live[sk].payload === "string") liveFiltered[sk] = live[sk];
                });
                if (!Object.keys(liveFiltered).length) return;
                let res = { changed: false, needsPushBack: false };
                setCloudApplyingRemote(true);
                try { res = applyRemoteDayStaffGroup(q.mk, q.dk, liveFiltered, true); } finally { setCloudApplyingRemote(false); }
                if (res.changed) {
                  invalidatePerfCaches(); persistDbToLocalStorage(); safeStorageSet(SNAPSHOT_TS_KEY, String(Date.now()));
                  persistCloudBaseMap(); syncLocalDiskOnly(); updateCloudStatusUI(); scheduleSafeRemoteUIRefresh();
                }
                if (res.needsPushBack) {
                  cloudPendingDirtyKeys.add(`${q.mk}/day/${q.dk}`);
                  setCloudPushNeedsRetry(true);
                  scheduleCloudDirtySync();
                }
              }).catch(() => {});
            }
          }
          return;
        } else if (q.val) {
          r = q.kind === "meta"
            ? applyRemoteMetaNode(q.mk, q.val)
            : (q.kind === "dayStaff"
              ? applyRemoteDayStaffGroup(q.mk, q.dk, q.val, !!q.isPartial)
              : (q.kind === "dayShared"
                ? applyRemoteDaySharedNode(q.mk, q.dk, q.val)
                : (q.kind === "dayPublic"
                  ? applyRemoteDayPublicNode(q.mk, q.dk, q.val)
                  : (q.kind === "daySlot"
                    ? applyRemoteDaySlotProjectionNode(q.mk, q.dk, q.slot, q.val)
                    : applyRemoteDayNode(q.mk, q.dk, q.val)))));
        }
        if (r.changed) qChanged = true;
        if (r.needsPushBack) {
          cloudPendingDirtyKeys.add((q.kind === "meta" || q.kind === "metaRemoved") ? `${q.mk}/meta` : `${q.mk}/day/${q.dk}`);
          qPushBack = true;
        }
      });
    } finally {
      setCloudApplyingRemote(false);
    }
    if (qChanged) {
      invalidatePerfCaches();
      persistDbToLocalStorage();
      safeStorageSet(SNAPSHOT_TS_KEY, String(Date.now()));
      persistCloudBaseMap();
      setCloudLastSyncTimeStr(new Date().toLocaleTimeString("vi-VN", { timeZone: "Asia/Ho_Chi_Minh" }));
      syncLocalDiskOnly();
      updateCloudStatusUI();
      scheduleSafeRemoteUIRefresh();
    } else if (qTouchedBase) {
      persistCloudBaseMap();
    }
    if (qPushBack) setCloudPushNeedsRetry(true);
    return qPushBack;
  }
  return false;
}

// Bước 3b.1: phần chung của ngày (CCQ, ...) — transaction gộp 3 bên, khoản CCQ người khác đã nhận trước thì tự trừ khỏi DV 098.
/**
 * @param {any} dayCtx
 * @param {any} item
 * @param {any} pushCtx
 */
export async function pushStaffSharedSliceToCloud(dayCtx, item, pushCtx) {
  const localSh = extractSharedDaySlice(item.localObj);
  const baseSh = extractSharedDaySlice(dayCtx.baseObj);
  const localShStr = JSON.stringify(localSh);
  const baseShStr = JSON.stringify(baseSh);
  const shKey = `${item.mk}/dayShared/${item.dk}`;
  const cachedShPayload = cloudRemoteDaySharedCache?.[item.mk]?.[item.dk]?.payload;
  if (localShStr !== baseShStr && localShStr !== cloudLastSharedSyncedMap[shKey] && localShStr !== cachedShPayload) {
    const shRef = fbDb.ref(`stores/${pushCtx.storeId}/months/${item.mk}/dayShared/${item.dk}`);
    let finalShStr = localShStr;
    let shSkipped = false;
    /** @type {any} */
    let shMergeRes = null;
    /** @type {any} */
    let latestRemoteShNode = null;
    const shTx = await shRef.transaction((/** @type {any} */ remoteShNode) => {
      shSkipped = false;
      if (!remoteShNode || typeof remoteShNode.payload !== "string") {
        const initRes = mergeSharedDaySliceThreeWay({}, localSh, {}, true, dayCtx.writerSet);
        shMergeRes = initRes;
        if (!initRes.anyChanged) { shSkipped = true; return; }
        finalShStr = JSON.stringify(initRes.merged);
        return { payload: finalShStr, updatedAt: pushCtx.srvTs, updatedBy: pushCtx.who, clientId: CLOUD_CLIENT_ID };
      }
      try {
        latestRemoteShNode = remoteShNode;
        const remoteSh = JSON.parse(remoteShNode.payload);
        const res = mergeSharedDaySliceThreeWay(baseSh, localSh, remoteSh, true, dayCtx.writerSet);
        shMergeRes = res;
        if (!res.anyChanged) { shSkipped = true; return; }
        finalShStr = JSON.stringify(res.merged);
        return { payload: finalShStr, updatedAt: pushCtx.srvTs, updatedBy: pushCtx.who, clientId: CLOUD_CLIENT_ID };
      } catch {
        return;
      }
    });
    if (shTx && shTx.committed && !shSkipped) {
      if (!cloudRemoteDaySharedCache[item.mk]) cloudRemoteDaySharedCache[item.mk] = {};
      const shSnapVal = (shTx.snapshot && typeof shTx.snapshot.val === "function") ? shTx.snapshot.val() : null;
      const shCommittedTs = Number(shSnapVal?.updatedAt) > 0 ? Math.round(Number(shSnapVal.updatedAt)) : getCloudNowMs();
      cloudRemoteDaySharedCache[item.mk][item.dk] = { payload: finalShStr, updatedAt: shCommittedTs, updatedBy: pushCtx.who, clientId: CLOUD_CLIENT_ID };
      cloudLastSharedSyncedMap[shKey] = finalShStr;
      pushCtx.addCommittedStaffPath(item.key, `stores/${pushCtx.storeId}/months/${item.mk}/dayShared/${item.dk}`);
      dayCtx.staffAnyWrite = true;
      pushCtx.anySucceeded = true;
    } else if (shSkipped && latestRemoteShNode && typeof latestRemoteShNode.payload === "string") {
      if (!cloudRemoteDaySharedCache[item.mk]) cloudRemoteDaySharedCache[item.mk] = {};
      cloudRemoteDaySharedCache[item.mk][item.dk] = latestRemoteShNode;
      cloudLastSharedSyncedMap[shKey] = latestRemoteShNode.payload;
    }
    if (shMergeRes && Array.isArray(shMergeRes.rejectedCcqClaims) && shMergeRes.rejectedCcqClaims.length) {
      const curDayLive = db?.[item.mk]?.days?.[item.dk];
      shMergeRes.rejectedCcqClaims.forEach((/** @type {any} */ rej) => {
        if (rej.slot >= 0 && rej.slot <= 8 && dayCtx.writerSet.has(rej.slot)) {
          dayCtx.rejectedCcqSlots.add(rej.slot);
          cloudStaffSlotPushBackKeys.add(`${item.mk}/dayStaff/${item.dk}/${rej.slot}`);
          item.localObj.vals.dv098[rej.slot] = clampMoneyInt((Number(item.localObj.vals.dv098[rej.slot]) || 0) - clampMoneyInt(rej.amount));
          item.localObj.splitBM = null; item.localObj.splitDV = null;
          if (curDayLive && curDayLive.vals?.dv098) {
            curDayLive.vals.dv098[rej.slot] = clampMoneyInt((Number(curDayLive.vals.dv098[rej.slot]) || 0) - clampMoneyInt(rej.amount));
            curDayLive.splitBM = null; curDayLive.splitDV = null;
          }
        }
      });
      item.localObj.bccsCcqItems = JSON.parse(JSON.stringify(shMergeRes.merged.bccsCcqItems));
      if (curDayLive) curDayLive.bccsCcqItems = JSON.parse(JSON.stringify(shMergeRes.merged.bccsCcqItems));
      item.localStr = JSON.stringify(extractDayForCloud(item.localObj));
      pushCtx.needUiRefresh = true;
      persistDbToLocalStorage();
      showQuickToast("⚠️ Khoản CCQ không cấp SIM đã có người khác nhận trước — đã tự trừ khỏi DV 098 để tránh cộng trùng!");
    }
  } else if (localShStr === cachedShPayload) {
    cloudLastSharedSyncedMap[shKey] = localShStr;
  }
}

/**
 * @param {any} dayCtx
 * @param {any} item
 */
export function buildStaffSlotCkDvOpt(dayCtx, item) {
  const mk = item.mk, dk = String(item.dk);
  let remoteCkDv = null;
  const pubNode = cloudRemoteDayPublicCache?.[mk]?.[dk];
  if (pubNode && typeof pubNode.payload === "string") {
    try {
      const p = JSON.parse(pubNode.payload);
      if (p && p.ckDvReport && typeof p.ckDvReport === "object") remoteCkDv = p.ckDvReport;
    } catch (e) { swallow(e, "13-push-staff:350"); }
  }
  if (!remoteCkDv) {
    const shNode = cloudRemoteDaySharedCache?.[mk]?.[dk];
    if (shNode && typeof shNode.payload === "string") {
      try {
        const sh = JSON.parse(shNode.payload);
        if (sh && sh.ckDvReport && typeof sh.ckDvReport === "object") remoteCkDv = sh.ckDvReport;
      } catch (e) { swallow(e, "13-push-staff:358"); }
    }
  }
  /** @type {any} */
  const bCk = dayCtx.baseObj?.ckDvReport || null;
  /** @type {any} */
  const lCk = item.localObj?.ckDvReport || null;
  const rCk = remoteCkDv || lCk || bCk;
  if (!bCk && !lCk && !rCk) return null;
  return { base: bCk, local: lCk, remote: rCk };
}

// Đọc lại bản chiếu daySlots/$s/$dk mới nhất từ Cloud (có giới hạn thời gian) để làm "bản Cloud dự phòng" khi gộp ô NV.
// Cập nhật bộ đệm bản chiếu; trả về nút mới nhất (hoặc null nếu Cloud đã xóa), giữ nguyên node khi đọc lỗi/quá giờ.
/**
 * @param {any} pushCtx
 * @param {any} item
 * @param {any} s
 * @param {any} node
 */
export async function fetchFreshStaffSlotProjection(pushCtx, item, s, node) {
  try {
    const isDisconn = (typeof cloudConnected === "boolean" && !cloudConnected)
      || (typeof navigator !== "undefined" && navigator.onLine === false);
    const projTimeoutMs = isDisconn ? 1500 : 2500;
    /** @type {number} */
    let pTid = null;
    const pRes = await Promise.race([
      fbDb.ref(`stores/${pushCtx.storeId}/months/${item.mk}/daySlots/${s}/${item.dk}`).once("value")
        .then((/** @type {any} */ sn) => {
          if (pTid) clearTimeout(pTid);
          return { ok: true, val: (sn && typeof sn.val === "function") ? sn.val() : null };
        })
        .catch(() => {
          if (pTid) clearTimeout(pTid);
          return { ok: false, timedOut: false, val: /** @type {any} */ (null) };
        }),
      new Promise(r => { pTid = setTimeout(() => r({ ok: false, timedOut: true, val: null }), projTimeoutMs); })
    ]);
    const latestCached = cloudRemoteDaySlotProjCache?.[item.mk]?.[item.dk]?.[String(s)] || null;
    if (latestCached && Number(latestCached.updatedAt || 0) > Number(node?.updatedAt || 0)) {
      node = latestCached;
    }
    if (pRes && pRes.ok) {
      const pVal = pRes.val;
      if (pVal && typeof pVal.payload === "string") {
        const cachedTs = Number(node?.updatedAt) || 0;
        const freshTs = Number(pVal.updatedAt) || 0;
        if (!node || typeof node.payload !== "string" || freshTs >= cachedTs) {
          if (!cloudRemoteDaySlotProjCache[item.mk]) cloudRemoteDaySlotProjCache[item.mk] = {};
          if (!cloudRemoteDaySlotProjCache[item.mk][item.dk]) cloudRemoteDaySlotProjCache[item.mk][item.dk] = {};
          cloudRemoteDaySlotProjCache[item.mk][item.dk][String(s)] = pVal;
          node = pVal;
        }
      } else if (!pVal) {
        if (cloudRemoteDaySlotProjCache?.[item.mk]?.[item.dk]) {
          delete cloudRemoteDaySlotProjCache[item.mk][item.dk][String(s)];
        }
        node = null;
      }
    }
  } catch (e) { swallow(e, "13-push-staff:603"); }
  return node;
}
