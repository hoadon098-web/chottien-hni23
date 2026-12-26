// Đồng bộ Cloud (tách từ 11-push-dirty.js, V18.4): áp các nút Cloud đến trong lúc đang gửi, đẩy phần của
// nhân viên (ngày, lát dùng chung, lát theo ô NV) và tải lại lát NV mới nhất khi cần.
import { invalidatePerfCaches, persistDbToLocalStorage } from "../core/01-core-dialogs-state-p2.js";
import { safeStorageSet } from "../core/cloud-config.js";
import { lsSetStrict, readStaffPendingSlots, swallow } from "../core/diag.js";
import { isRealStaffAccount } from "../core/session-role.js";
import { emitSignal } from "../core/signals.js";
import { getActiveStaffSelfEditIdx } from "../core/staff-self-edit.js";
import { showQuickToast } from "../core/ui-toast.js";
import { recordCloudMonthSize } from "../core/cloud-usage.js";
import { syncLocalDiskOnly } from "../device-files/07-build-full-snapshot.js";
import { hasSingleDayMeaningfulData } from "../pure/day-has-data.js";
import { CLOUD_CLIENT_ID, SNAPSHOT_TS_KEY, STAFF_PENDING_SLOTS_KEY } from "../pure/app-keys.js";
import { clampMoneyInt, createEmptyDay, isValidDayKey } from "../pure/data-sanitize.js";
import { hasManagerBusinessDayDiff } from "../pure/sync-conflicts.js";
import { extractDayForCloud, extractMonthMetaForCloud, extractMonthMetaStaffForCloud } from "../pure/sync-core.js";
import { mergeSharedDaySliceThreeWay } from "../pure/sync-merge-slices.js";
import { extractSharedDaySlice, pickCkTaken, sharedPayloadBody } from "../pure/sync-slot-projection.js";
import { cloudConnected, cloudDeniedKeys, cloudForceOverwriteKeys, cloudHydratedFlushPending, cloudLastDayCommittedTsMap, cloudLastSharedSyncedMap, cloudLastSlotCommittedTsMap, cloudLastSlotSyncedMap, cloudLastSyncedMap, cloudQueuedRemoteNodes, cloudRemoteDayPublicCache, cloudRemoteDaySharedCache, cloudRemoteDaySlotProjCache, cloudRemoteDayStaffCache, cloudSelfDeletedDayNodes, cloudSoftForceKeys, cloudStaffSlotPushBackKeys, fbDb, setCloudApplyingRemote, setCloudLastSyncTimeStr, setCloudPushNeedsRetry, setCloudQueuedRemoteNodes, needDb } from "../state/cloud-sync.js";
import { cloudPendingDirtyKeys, db } from "../state/core.js";
import { managerPreviewStaffMode, setPreviewDeferredCloudPull } from "../state/session.js";
import { clearPendingDirtyMetaMonth, isSelfDeletedDayEcho } from "./01-cloud-config-core.js";
import { clearPendingMonthPruneForCloud } from "../core/cloud-pending.js";
import { getCloudNowMs } from "../core/cloud-clock.js";
import { addPendingDirtyMetaMonth, clearCloudDayCaches, hasMonthCustomMeta } from "./01-has-month-custom-meta.js";
import { setMetaPseudoBase } from "../core/cloud-meta-base.js";
import { persistCloudBaseMap, saveCloudConflictBackup } from "./03-persist-cloud-base-map.js";
import { applyRemoteMetaNode, ensureRemoteMonthContainer } from "./06-remote-apply.js";
import { applyRemoteDaySharedNode, applyRemoteDayStaffGroup, scheduleSafeRemoteUIRefresh } from "./06-schedule-safe-remote-uirefresh.js";
import { applyRemoteDayPublicNode, applyRemoteDaySlotProjectionNode } from "./07-staff-projections.js";
import { forgetAbsorbedShared, forgetAbsorbedStaffSlot } from "./13b-staff-slot-catchup.js";
import { applyRemoteDayNode } from "./08-apply-remote-day.js";
import { updateCloudStatusUI } from "./15-update-cloud-status-ui.js";

// Áp dụng các thay đổi từ Cloud đã xếp hàng trong lúc lượt đẩy chạy (listener không áp ngay để tránh đè số đang gửi).
// Trả về true nếu có nút cần đẩy ngược lại lên Cloud.
/**
 * @param {string} storeId
 * @param {Set<string>} committedDayKeys
 * @param {Map<string, Set<string>>} committedStaffPaths
 * @param {Map<string, CloudCleanedDayInfo>} [cleanedDayKeysOpt]
 * @param {Map<string, string>} [prePushBasesOpt] bản ngày trước khi máy Quản lý sửa, theo khóa ngày
 */
export function applyQueuedRemoteNodesAfterPush(storeId, committedDayKeys, committedStaffPaths, cleanedDayKeysOpt, prePushBasesOpt) {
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
        const cleanedInfo = cleanedDayKeysOpt ? cleanedDayKeysOpt.get(`${q.mk}/day/${q.dk}`) : undefined;
        let r = { changed: false, needsPushBack: false };
        if (q.kind === "dayStaffSlotRemoved") {
          forgetAbsorbedStaffSlot(q.mk, String(q.dk), q.slot);
        } else if (q.kind === "dayStaffRemoved") {
          if (cloudRemoteDayStaffCache[q.mk]) delete cloudRemoteDayStaffCache[q.mk][String(q.dk)];
          for (let si = 0; si <= 8; si++) delete cloudLastSlotSyncedMap[`${q.mk}/dayStaff/${q.dk}/${si}`];
        } else if (q.kind === "daySharedRemoved") {
          forgetAbsorbedShared(q.mk, String(q.dk));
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
              fbDb.ref(pth).once("value").then((sn) => {
                if (!sn.val() && !cloudPendingDirtyKeys.has(dKey)) {
                  if (applyRemoteDayRemoval(q.mk, q.dk)) {
                    invalidatePerfCaches(); persistDbToLocalStorage(); persistCloudBaseMap(); syncLocalDiskOnly(); updateCloudStatusUI(); scheduleSafeRemoteUIRefresh();
                  }
                }
              }).catch(() => {});
            } else {
              const checkPaths = [`stores/${storeId}/months/${q.mk}/dayPublic/${q.dk}`];
              const extraSet = committedStaffPaths.get(dKey);
              if (extraSet) extraSet.forEach((p) => checkPaths.push(p));
              const actSlot = getActiveStaffSelfEditIdx(q.mk, Number(q.dk));
              if (actSlot >= 0) {
                const actP = `stores/${storeId}/months/${q.mk}/dayStaff/${q.dk}/${actSlot}`;
                if (!checkPaths.includes(actP)) checkPaths.push(actP);
              }
              Promise.all(checkPaths.map(p => needDb().ref(p).once("value").then((sn) => !!sn.val())))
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
          && cleanedInfo) {
          if (q.kind === "dayStaff" && !cleanedInfo.hardWipe && !cleanedInfo.locked && fbDb) {
            /** @type {Record<string, unknown>} */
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
              fbDb.ref(pth).once("value").then((sn) => {
                const live = sn && typeof sn.val === "function" ? sn.val() : null;
                if (!live || typeof live !== "object") return;
                /** @type {Record<string, HniStaffSlotNode>} */
                const liveFiltered = {};
                Object.keys(filtered).forEach(sk => {
                  if (live[sk] && typeof live[sk].payload === "string") liveFiltered[sk] = live[sk];
                });
                if (!Object.keys(liveFiltered).length) return;
                let res = { changed: false, needsPushBack: false };
                setCloudApplyingRemote(true);
                try { res = applyRemoteDayStaffGroup(q.mk, q.dk, liveFiltered, true, false, prePushBasesOpt?.get(`${q.mk}/day/${q.dk}`)); } finally { setCloudApplyingRemote(false); }
                if (res.changed) {
                  invalidatePerfCaches(); persistDbToLocalStorage(); safeStorageSet(SNAPSHOT_TS_KEY, String(Date.now()));
                  persistCloudBaseMap(); syncLocalDiskOnly(); updateCloudStatusUI(); scheduleSafeRemoteUIRefresh();
                }
                if (res.needsPushBack) {
                  cloudPendingDirtyKeys.add(`${q.mk}/day/${q.dk}`);
                  setCloudPushNeedsRetry(true);
                  emitSignal("cloudPushSoon");
                }
              }).catch(() => {});
            }
          }
          return;
        } else if (q.val) {
          r = q.kind === "meta"
            ? applyRemoteMetaNode(q.mk, q.val)
            : (q.kind === "dayStaff"
              ? applyRemoteDayStaffGroup(q.mk, q.dk, q.val, !!q.isPartial, false, prePushBasesOpt?.get(`${q.mk}/day/${q.dk}`))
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
 * @param {CloudStaffDayCtx} dayCtx
 * @param {CloudDirtyDayItem} item
 * @param {CloudPushCtx} pushCtx
 */
export async function pushStaffSharedSliceToCloud(dayCtx, item, pushCtx) {
  const localSh = extractSharedDaySlice(item.localObj);
  const baseSh = extractSharedDaySlice(dayCtx.baseObj);
  const localShStr = JSON.stringify(localSh);
  const baseShStr = JSON.stringify(baseSh);
  const shKey = `${item.mk}/dayShared/${item.dk}`;
  const cachedShPayload = cloudRemoteDaySharedCache?.[item.mk]?.[item.dk]?.payload;
  const bodyChanged = localShStr !== baseShStr && localShStr !== sharedPayloadBody(cloudLastSharedSyncedMap[shKey]) && localShStr !== sharedPayloadBody(cachedShPayload);
  const takenLocal = pickCkTaken(item.localObj, dayCtx.writerSet), takenBase = pickCkTaken(dayCtx.baseObj, dayCtx.writerSet);
  if (bodyChanged || JSON.stringify(takenLocal) !== JSON.stringify(takenBase)) {
    // chỉ đổi khoản CK đã nhận thì gốc = số trên máy, để không ghi lại các phần khác
    const mineSh = { ...localSh, ckTaken: takenLocal }, fromSh = { ...(bodyChanged ? baseSh : localSh), ckTaken: takenBase };
    const shRef = needDb().ref(`stores/${pushCtx.storeId}/months/${item.mk}/dayShared/${item.dk}`);
    let finalShStr = localShStr;
    let shSkipped = false;
    /** @type {any} */
    let shMergeRes = null;
    let latestRemoteShNode = /** @type {CloudPayloadNode | null} */ (null);
    const shTx = await shRef.transaction((remoteShNode) => {
      shSkipped = false;
      if (!remoteShNode || typeof remoteShNode.payload !== "string") {
        // V28.1: chỉ gửi khoản CCQ mình vừa đổi. Máy vừa có mạng lại còn giữ danh sách cũ, gửi cả danh sách thì khoản người khác đã nhận bị bỏ.
        const ccqBase = bodyChanged ? { bccsCcqItems: baseSh.bccsCcqItems } : {};
        const initRes = mergeSharedDaySliceThreeWay(ccqBase, bodyChanged ? mineSh : { ckTaken: takenLocal }, {}, true, dayCtx.writerSet, true);
        shMergeRes = initRes;
        if (!initRes.anyChanged) { shSkipped = true; return; }
        finalShStr = JSON.stringify(initRes.merged);
        return { payload: finalShStr, updatedAt: pushCtx.srvTs, updatedBy: pushCtx.who, clientId: CLOUD_CLIENT_ID };
      }
      try {
        latestRemoteShNode = remoteShNode;
        const remoteSh = JSON.parse(remoteShNode.payload);
        const res = mergeSharedDaySliceThreeWay(fromSh, mineSh, remoteSh, true, dayCtx.writerSet, !remoteShNode.byManager);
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
      shMergeRes.rejectedCcqClaims.forEach((/** @type {{ id: string, amount: number, slot: number, winnerSlot: number }} */ rej) => {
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
  } else if (localShStr === sharedPayloadBody(cachedShPayload)) {
    cloudLastSharedSyncedMap[shKey] = localShStr;
  }
}

/**
 * @param {CloudStaffDayCtx} dayCtx
 * @param {CloudDirtyDayItem} item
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
  // V27.4: NV vừa nạp thêm file CK DV mà chưa có máy Quản lý mở app thì dayPublic còn danh sách cũ, danh sách mới chỉ có ở dayShared.
  // Trước đây luôn lấy bản dayPublic nên khoản mới NV vừa chọn bị coi là không tồn tại và tự bỏ chọn.
  const shNode = cloudRemoteDaySharedCache?.[mk]?.[dk];
  if (shNode && typeof shNode.payload === "string") {
    try {
      const shCk = JSON.parse(shNode.payload)?.ckDvReport;
      if (shCk && typeof shCk === "object" && (!remoteCkDv || (Number(shCk.uploadedAt) || 0) > (Number(remoteCkDv.uploadedAt) || 0))) remoteCkDv = shCk;
    } catch (e) { swallow(e, "13-push-staff:358"); }
  }
  /** @type {unknown} */
  const bCk = dayCtx.baseObj?.ckDvReport || null;
  /** @type {unknown} */
  const lCk = item.localObj?.ckDvReport || null;
  const rCk = remoteCkDv || lCk || bCk;
  if (!bCk && !lCk && !rCk) return null;
  return { base: bCk, local: lCk, remote: rCk };
}

// Đọc lại bản chiếu daySlots/$s/$dk mới nhất từ Cloud (có giới hạn thời gian) để làm "bản Cloud dự phòng" khi gộp ô NV.
// Cập nhật bộ đệm bản chiếu; trả về nút mới nhất (hoặc null nếu Cloud đã xóa), giữ nguyên node khi đọc lỗi/quá giờ.
/**
 * @param {CloudPushCtx} pushCtx
 * @param {CloudDirtyDayItem} item
 * @param {number} s
 * @param {Record<string, unknown> | null} node
 */
export async function fetchFreshStaffSlotProjection(pushCtx, item, s, node) {
  try {
    const isDisconn = (typeof cloudConnected === "boolean" && !cloudConnected)
      || (typeof navigator !== "undefined" && navigator.onLine === false);
    const projTimeoutMs = isDisconn ? 1500 : 2500;
    /** @type {number | null} */
    let pTid = null;
    const pRes = await Promise.race([
      needDb().ref(`stores/${pushCtx.storeId}/months/${item.mk}/daySlots/${s}/${item.dk}`).once("value")
        .then((sn) => {
          if (pTid) clearTimeout(pTid);
          return { ok: true, val: (sn && typeof sn.val === "function") ? sn.val() : null };
        })
        .catch(() => {
          if (pTid) clearTimeout(pTid);
          return { ok: false, timedOut: false, val: /** @type {unknown} */ (null) };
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
/**
 * @param {string | number} mk
 */
export function clearCloudMonthStateLocal(mk) {
  delete cloudRemoteDayStaffCache[mk];
  delete cloudRemoteDaySharedCache[mk];
  delete cloudRemoteDayPublicCache[mk];
  delete cloudRemoteDaySlotProjCache[mk];
  const pfx = mk + "/";
  [cloudLastSyncedMap, cloudLastSlotSyncedMap, cloudLastSlotCommittedTsMap, cloudLastSharedSyncedMap].forEach(m => {
    if (m && typeof m === "object") Object.keys(m).forEach(k => { if (k.startsWith(pfx)) delete m[k]; });
  });
  [cloudForceOverwriteKeys, cloudSoftForceKeys, cloudStaffSlotPushBackKeys, cloudPendingDirtyKeys, cloudHydratedFlushPending].forEach(st => {
    Array.from(st).forEach(k => { if (k.startsWith(pfx)) st.delete(k); });
  });
  Array.from(cloudDeniedKeys.keys()).forEach(k => { if (k.startsWith(pfx)) cloudDeniedKeys.delete(k); });
  Array.from(cloudSelfDeletedDayNodes.keys()).forEach(k => { if (k.startsWith(pfx)) cloudSelfDeletedDayNodes.delete(k); });
  Object.keys(cloudQueuedRemoteNodes).forEach(k => { if (cloudQueuedRemoteNodes[k]?.mk === mk) delete cloudQueuedRemoteNodes[k]; });
  try {
    const sp = readStaffPendingSlots();
    let chg = false;
    Object.keys(sp).forEach(k => { if (k.startsWith(pfx)) { delete sp[k]; chg = true; } });
    if (chg) lsSetStrict(STAFF_PENDING_SLOTS_KEY, JSON.stringify(sp));
  } catch (e) { swallow(e, "01-cloud-config-core:269"); }
  try { clearPendingDirtyMetaMonth(mk); } catch (e) { swallow(e, "01-cloud-config-core:270"); }
  try { clearPendingMonthPruneForCloud(mk); } catch (e) { swallow(e, "01-cloud-config-core:271"); }
  try { setMetaPseudoBase(mk, null); } catch (e) { swallow(e, "01-cloud-config-core:272"); }
  try { recordCloudMonthSize(mk, null); } catch (e) { swallow(e, "01-cloud-config-core:273"); }
}
/**
 * @param {string} mk
 * @param {string | number} dk
 * @param {boolean} [skipPersist]
 */
export function applyRemoteDayRemoval(mk, dk, skipPersist) {
  const dKey = `${mk}/day/${dk}`;
  const m = ensureRemoteMonthContainer(mk);
  const localHas = hasSingleDayMeaningfulData(m.days[dk]);
  const baseBefore = cloudLastSyncedMap[dKey];
  if (localHas) {
    try {
      // Ngày chỉ có dấu khóa / nhật ký tự khóa thì không có số nào để mất.
      if (hasManagerBusinessDayDiff(m.days[dk], baseBefore ? JSON.parse(baseBefore) : createEmptyDay(), false)) saveCloudConflictBackup(mk, dk, m.days[dk], "Ngày đã bị XÓA trên Cloud bởi máy khác trong khi máy này còn số liệu chưa đồng bộ");
    } catch (e) { swallow(e, "01-cloud-config-core:353"); }
  }
  clearCloudDayCaches(mk, dk);
  if (localHas) {
    setCloudApplyingRemote(true);
    try { m.days[dk] = createEmptyDay(); } finally { setCloudApplyingRemote(false); }
    return true;
  }
  if (!skipPersist) persistCloudBaseMap();
  return false;
}
/**
 * @param {string | number} mk
 * @param {boolean} [skipPersist]
 */
export function handleRemoteMetaRemoved(mk, skipPersist) {
  const mKey = `${mk}/meta`;
  const oldBaseMetaStr = cloudLastSyncedMap[mKey];
  const m = db?.[mk];
  if (!oldBaseMetaStr) {
    if (m && !isRealStaffAccount() && hasMonthCustomMeta(mk, m)) {
      addPendingDirtyMetaMonth(mk);
    }
    return false;
  }
  const curMetaStr = m ? JSON.stringify(isRealStaffAccount() ? extractMonthMetaStaffForCloud(m) : extractMonthMetaForCloud(m)) : "";
  const hasLocalMetaEdit = !!(m && !isRealStaffAccount() && curMetaStr !== oldBaseMetaStr);
  const hasUnsynced = hasLocalMetaEdit || !!(m && m.days && Object.keys(m.days).some(dk => isValidDayKey(dk) && m.days[dk] && hasSingleDayMeaningfulData(m.days[dk]) && (!cloudLastSyncedMap[`${mk}/day/${dk}`] || JSON.stringify(extractDayForCloud(m.days[dk])) !== cloudLastSyncedMap[`${mk}/day/${dk}`])));
  if (hasUnsynced) {
    delete cloudLastSyncedMap[mKey];
    setMetaPseudoBase(mk, null);
    if (hasLocalMetaEdit || (m && !isRealStaffAccount() && hasMonthCustomMeta(mk, m))) {
      addPendingDirtyMetaMonth(mk);
    }
    if (!skipPersist) persistCloudBaseMap();
    return false;
  }
  clearCloudMonthStateLocal(mk);
  delete db[mk];
  ensureRemoteMonthContainer(mk);
  return true;
}
