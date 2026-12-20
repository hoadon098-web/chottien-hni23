// Đồng bộ Cloud (tách từ 11-push-dirty.js, V18.4): áp các nút Cloud đến trong lúc đang gửi, đẩy phần của
// nhân viên (ngày, lát dùng chung, lát theo ô NV) và tải lại lát NV mới nhất khi cần.
import { applyRemoteDayNode } from "./08-staff-active-slot.js";
import { applyRemoteDayPublicNode, applyRemoteDaySlotProjectionNode } from "./07-staff-projections.js";
import { applyRemoteDayRemoval, getCloudNowMs, handleRemoteMetaRemoved, isSelfDeletedDayEcho } from "./01-cloud-config-core.js";
import { applyRemoteDaySharedNode, applyRemoteDayStaffGroup, applyRemoteMetaNode, scheduleSafeRemoteUIRefresh } from "./06-remote-apply.js";
import { extractDayForCloud } from "../pure/sync-core.js";
import { applyStaffSlotOverlayToDay, buildDayWithSingleSlotSlice, extractSharedDaySlice, extractStaffSlotSlice, hasStaffSlotContent, isSameStaffSlotOwnedFields, scrubDayForStaffRole } from "../pure/sync-slot-projection.js";
import { mergeDayThreeWay } from "../pure/sync-merge.js";
import { mergeSharedDaySliceThreeWay, mergeStaffSlotSliceThreeWay } from "../pure/sync-merge-slices.js";
import { clampMoneyInt, createEmptyDay } from "../pure/data-sanitize.js";
import { clearStaffPendingSlots, getActiveStaffSelfEditIdx, getStaffWriterSlots, readStaffPendingSlots } from "../undo-auth-admin/06-staff-code-unlock.js";
import { CLOUD_CLIENT_ID, SNAPSHOT_TS_KEY } from "../pure/app-keys.js";
import { cloudActiveListenStaffSlot, cloudActiveSlotHydratedOk, cloudConnected, cloudDeniedKeys, cloudForceOverwriteKeys, cloudHydratingStaffSlots, cloudLastDayCommittedTsMap, cloudLastSharedSyncedMap, cloudLastSlotCommittedTsMap, cloudLastSlotSyncedMap, cloudLastSyncedMap, cloudMonthDaySlotRef, cloudQueuedRemoteNodes, cloudRemoteDayPublicCache, cloudRemoteDaySharedCache, cloudRemoteDaySlotProjCache, cloudRemoteDayStaffCache, cloudStaffSlotPushBackKeys, fbDb, setCloudApplyingRemote, setCloudLastSyncTimeStr, setCloudPushNeedsRetry, setCloudQueuedRemoteNodes } from "../state/cloud-sync.js";
import { cloudPendingDirtyKeys, db } from "../state/core.js";
import { invalidatePerfCaches, persistDbToLocalStorage, safeStorageSet } from "../core/01-core-dialogs-state.js";
import { managerPreviewStaffMode, setPreviewDeferredCloudPull } from "../state/undo-auth-admin.js";
import { noteStaffSlotCommitted } from "./12-conflict-history.js";
import { scheduleCloudDirtySync } from "./11-push-dirty.js";
import { persistCloudBaseMap, saveCloudConflictBackup } from "./03-conflict-backup.js";
import { updateCloudStatusUI } from "./15-cloud-modal-ui.js";
import { sendLateSubmitToCloud } from "../undo-auth-admin/04-late-submits-audit-backup.js";
import { showQuickToast } from "../core/ui-toast.js";
import { syncLocalDiskOnly } from "../print-export-storage/07-folder-sync-portable.js";
import { swallow } from "../core/diag.js";

// Áp dụng các thay đổi từ Cloud đã xếp hàng trong lúc lượt đẩy chạy (listener không áp ngay để tránh đè số đang gửi).
// Trả về true nếu có nút cần đẩy ngược lại lên Cloud.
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
              fbDb.ref(pth).once("value").then(sn => {
                if (!sn.val() && !cloudPendingDirtyKeys.has(dKey)) {
                  if (applyRemoteDayRemoval(q.mk, q.dk)) {
                    invalidatePerfCaches(); persistDbToLocalStorage(); persistCloudBaseMap(); syncLocalDiskOnly(); updateCloudStatusUI(); scheduleSafeRemoteUIRefresh();
                  }
                }
              }).catch(() => {});
            } else {
              const checkPaths = [`stores/${storeId}/months/${q.mk}/dayPublic/${q.dk}`];
              const extraSet = committedStaffPaths.get(dKey);
              if (extraSet) extraSet.forEach(p => checkPaths.push(p));
              const actSlot = (typeof getActiveStaffSelfEditIdx === "function") ? getActiveStaffSelfEditIdx(q.mk, Number(q.dk)) : -1;
              if (actSlot >= 0) {
                const actP = `stores/${storeId}/months/${q.mk}/dayStaff/${q.dk}/${actSlot}`;
                if (!checkPaths.includes(actP)) checkPaths.push(actP);
              }
              Promise.all(checkPaths.map(p => fbDb.ref(p).once("value").then(sn => !!sn.val())))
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
              fbDb.ref(pth).once("value").then(sn => {
                const live = sn && typeof sn.val === "function" ? sn.val() : null;
                if (!live || typeof live !== "object") return;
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

// Bước 3b (TK Nhân viên): đẩy 1 ngày = phần chung dayShared + từng cột NV mình được ghi (dayStaff/<ngày>/<cột>).
// Cloud từ chối (khóa sổ / quá hạn / sai cột) -> lưu bản xung đột và gửi vào "📨 Số gửi sau khóa sổ" cho Quản lý.
export async function pushStaffDayItemToCloud(pushCtx, item) {
  const myVerifiedStaffSlot = getStaffWriterSlots(item.mk, item.dk);
  if (!myVerifiedStaffSlot.length) return;
  const baseObj = item.baseStr ? extractDayForCloud(JSON.parse(item.baseStr)) : extractDayForCloud(createEmptyDay());
  let staffDenied = false;
  let staffAnyWrite = false;
  let staffAnySlotAbsorbed = false;
  let staffOversized = false;
  let itemSkippedHydrating = false;
  const pushedSlotSlices = new Map();
  const rejectedCcqSlots = new Set();
  const writerSet = new Set(myVerifiedStaffSlot);
  // Ngữ cảnh của 1 NGÀY đang đẩy (dùng chung cho phần chung dayShared và từng cột dayStaff).
  const dayCtx = {
    get baseObj() { return baseObj; },
    get writerSet() { return writerSet; },
    get pushedSlotSlices() { return pushedSlotSlices; },
    get rejectedCcqSlots() { return rejectedCcqSlots; },
    get staffAnyWrite() { return staffAnyWrite; }, set staffAnyWrite(v) { staffAnyWrite = v; },
    get staffAnySlotAbsorbed() { return staffAnySlotAbsorbed; }, set staffAnySlotAbsorbed(v) { staffAnySlotAbsorbed = v; },
    get staffOversized() { return staffOversized; }, set staffOversized(v) { staffOversized = v; },
    get itemSkippedHydrating() { return itemSkippedHydrating; }, set itemSkippedHydrating(v) { itemSkippedHydrating = v; }
  };

  try {
    await pushStaffSharedSliceToCloud(dayCtx, item, pushCtx);

    for (const s of myVerifiedStaffSlot) {
      await pushStaffSlotSliceToCloud(dayCtx, item, pushCtx, s);
    }
  } catch (staffErr) {
    const sMsg = String(staffErr && staffErr.message ? staffErr.message : staffErr || "");
    if (!/permission_denied/i.test(sMsg)) throw staffErr;
    staffDenied = true;
    cloudDeniedKeys.set(item.key, item.localStr);
    cloudPendingDirtyKeys.delete(item.key);
    saveCloudConflictBackup(item.mk, item.dk, item.localObj, "Cloud từ chối ghi nhánh NV (ngày đã khóa sổ / quá hạn sửa — NV chỉ sửa hôm nay trước 23h / sai cột phân quyền)");
    cloudForceOverwriteKeys.delete(item.key);
    showQuickToast(`⛔ Ngày ${item.dk}/${item.mk.slice(5)}: Cloud từ chối ghi — đã gửi bản này cho Quản lý xem (📨 Số gửi sau khóa sổ)`);
    try { sendLateSubmitToCloud(item.mk, item.dk, item.localStr, "Cloud từ chối ghi nhánh NV (ngày đã khóa sổ / quá hạn sửa — NV chỉ sửa hôm nay trước 23h / sai cột phân quyền)"); } catch (e) { swallow(e, "13-push-staff:219"); }
  }

  if (!staffDenied && !staffOversized) {
    if (staffAnyWrite) pushCtx.committedDayKeys.add(item.key);
    const curDbDay = db?.[item.mk]?.days?.[item.dk];
    const confirmedSlots = [];
    let anyMutatedMidPush = false;
    pushedSlotSlices.forEach((pStr, s) => {
      if (!curDbDay) { confirmedSlots.push(s); return; }
      const liveStr = JSON.stringify(extractStaffSlotSlice(extractDayForCloud(curDbDay), s));
      if (liveStr === pStr) confirmedSlots.push(s);
      else anyMutatedMidPush = true;
    });
    try { clearStaffPendingSlots(item.mk, item.dk, confirmedSlots); } catch (e) { swallow(e, "13-push-staff:233"); }
    const remPend = (typeof readStaffPendingSlots === "function") ? (readStaffPendingSlots()[`${item.mk}/${item.dk}`] || []) : [];
    if (itemSkippedHydrating || anyMutatedMidPush || remPend.length > 0) {
      cloudPendingDirtyKeys.add(item.key);
      setCloudPushNeedsRetry(true);
      if (anyMutatedMidPush || (!itemSkippedHydrating && remPend.length > 0)) pushCtx.nonHydratingRetryNeeded = true;
    } else {
      cloudForceOverwriteKeys.delete(item.key);
      const activeSlotNow = getActiveStaffSelfEditIdx(item.mk, Number(item.dk));
      if (curDbDay) {
        const undoKeep = curDbDay.undoSnapshot || null;
        const scrubbed = scrubDayForStaffRole(curDbDay, activeSlotNow);
        const scrubbedStr = JSON.stringify(scrubbed);
        const curCleanStr = JSON.stringify(extractDayForCloud(curDbDay));
        if (scrubbedStr !== curCleanStr) {
          scrubbed.undoSnapshot = undoKeep;
          db[item.mk].days[item.dk] = scrubbed;
          persistDbToLocalStorage();
          pushCtx.needUiRefresh = true;
        }
        if (staffAnyWrite || staffAnySlotAbsorbed) {
          cloudLastSyncedMap[item.key] = scrubbedStr;
          if (!staffAnyWrite) pushCtx.anyBaseAbsorbed = true;
        }
      } else if (staffAnyWrite) {
        cloudLastSyncedMap[item.key] = item.localStr;
      }
      cloudPendingDirtyKeys.delete(item.key);
    }
  } else if (staffOversized) {
    cloudPendingDirtyKeys.delete(item.key);
  }
}

// Bước 3b.1: phần chung của ngày (CCQ, ...) — transaction gộp 3 bên, khoản CCQ người khác đã nhận trước thì tự trừ khỏi DV 098.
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
    let shMergeRes = null;
    let latestRemoteShNode = null;
    const shTx = await shRef.transaction(remoteShNode => {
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
      shMergeRes.rejectedCcqClaims.forEach(rej => {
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

function buildStaffSlotCkDvOpt(dayCtx, item) {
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
  const bCk = dayCtx.baseObj?.ckDvReport || null;
  const lCk = item.localObj?.ckDvReport || null;
  const rCk = remoteCkDv || lCk || bCk;
  if (!bCk && !lCk && !rCk) return null;
  return { base: bCk, local: lCk, remote: rCk };
}

// Bước 3b.2: 1 cột NV (dayStaff/<ngày>/<cột>) — transaction gộp 3 bên với bản Cloud / bản chiếu daySlots.
export async function pushStaffSlotSliceToCloud(dayCtx, item, pushCtx, s) {
  if (cloudHydratingStaffSlots.has(`${item.mk}/${s}`)) {
    cloudPendingDirtyKeys.add(item.key);
    setCloudPushNeedsRetry(true);
    pushCtx.staffAnySkippedHydrating = true;
    dayCtx.itemSkippedHydrating = true;
    return;
  }
  const sliceObj = extractStaffSlotSlice(item.localObj, s);
  const baseSliceObj = extractStaffSlotSlice(dayCtx.baseObj, s);
  const sliceStr = JSON.stringify(sliceObj);
  const baseSliceStr = JSON.stringify(baseSliceObj);
  const slotKey = `${item.mk}/dayStaff/${item.dk}/${s}`;
  const isSlotPushBack = cloudStaffSlotPushBackKeys.has(slotKey);
  const lastSlotStr = cloudLastSlotSyncedMap[slotKey] || null;
  const cachedSlotPayload = cloudRemoteDayStaffCache?.[item.mk]?.[item.dk]?.[String(s)]?.payload;
  const cachedProjPayloadForKnown = isSlotPushBack ? cloudRemoteDaySlotProjCache?.[item.mk]?.[item.dk]?.[String(s)]?.payload : undefined;
  const cloudKnownSlotStr = (typeof lastSlotStr === "string")
    ? lastSlotStr
    : (typeof cachedSlotPayload === "string"
        ? cachedSlotPayload
        : (typeof cachedProjPayloadForKnown === "string" ? cachedProjPayloadForKnown : null));
  if (!isSlotPushBack
      && ((cloudKnownSlotStr !== null ? sliceStr === cloudKnownSlotStr : (sliceStr === baseSliceStr && !item.forceOverwrite))
          || sliceStr === lastSlotStr || sliceStr === cachedSlotPayload)) {
    if (sliceStr === cachedSlotPayload) cloudLastSlotSyncedMap[slotKey] = sliceStr;
    dayCtx.pushedSlotSlices.set(s, sliceStr);
    return;
  }
  if (sliceStr.length > 118000) {
    dayCtx.staffOversized = true;
    showQuickToast(`⚠️ Cột NV #${s + 1} Ngày ${item.dk}/${item.mk.slice(5)} quá lớn (>118KB) — chưa gửi lên Cloud!`);
    return;
  }
  const slotPath = `stores/${pushCtx.storeId}/months/${item.mk}/dayStaff/${item.dk}/${s}`;
  const lastCommittedSlotTs = Number(cloudLastSlotCommittedTsMap[slotKey]) || 0;
  const getProjMergedTs = (node) => (node && typeof node.slotMergedAt === "number")
    ? Math.max(0, Math.round(node.slotMergedAt))
    : (Number(node?.updatedAt) || 0);
  let fallbackSlotProjNode = cloudRemoteDaySlotProjCache?.[item.mk]?.[item.dk]?.[String(s)] || null;
  let fallbackSlotProjObj = null;
  const skipFreshSlotProjFetch = !isSlotPushBack
    && cloudActiveSlotHydratedOk
    && !!cloudMonthDaySlotRef
    && cloudActiveListenStaffSlot === s
    && pushCtx.flushHydratedSlotKeys.has(`${item.mk}/${s}`)
    && !(fallbackSlotProjNode && lastCommittedSlotTs > 0 && getProjMergedTs(fallbackSlotProjNode) < lastCommittedSlotTs);
  if (!skipFreshSlotProjFetch) {
    fallbackSlotProjNode = await fetchFreshStaffSlotProjection(pushCtx, item, s, fallbackSlotProjNode);
  }
  if (fallbackSlotProjNode && typeof fallbackSlotProjNode.payload === "string") {
    try {
      const pParsed = JSON.parse(fallbackSlotProjNode.payload);
      if (pParsed && typeof pParsed === "object") fallbackSlotProjObj = pParsed;
    } catch (e) { swallow(e, "13-push-staff:423"); }
  }
  const slotCkDvOpt = buildStaffSlotCkDvOpt(dayCtx, item);
  let finalSlotStr = sliceStr;
  let txReadFailed = false;
  let txNoChangeNeeded = false;
  let txRemoteNodeObj = null;
  let txSawRemoteSlot = false;
  const txRes = await fbDb.ref(slotPath).transaction(remoteNode => {
    txReadFailed = false;
    txNoChangeNeeded = false;
    txRemoteNodeObj = null;
    if (!remoteNode || typeof remoteNode.payload !== "string") {
      // M2-C3/C4: ngày đã có trên Cloud (lượt thử trước còn thấy nhánh NV, hoặc có bản chiếu daySlots), nay nhánh biến mất VÀ Quản lý đã XÓA cả ngày
      // (dayPublic bị xóa, đang xếp hàng chờ áp dụng) -> không tạo lại nhánh NV trên ngày đã xóa;
      // số liệu cục bộ được giữ trong bản sao xung đột khi áp dụng lệnh xóa.
      const qRemoved = cloudQueuedRemoteNodes[`${item.mk}/day/${item.dk}`];
      if ((txSawRemoteSlot || fallbackSlotProjObj) && qRemoved && (qRemoved.kind === "dayPubRemoved" || qRemoved.kind === "dayRemoved")) {
        txNoChangeNeeded = true;
        return;
      }
      const projMergedTs = getProjMergedTs(fallbackSlotProjNode);
      const projStaleVsCommit = !!(lastCommittedSlotTs > 0 && projMergedTs < lastCommittedSlotTs);
      if (fallbackSlotProjObj && !projStaleVsCommit) {
        const mergedFromProj = mergeStaffSlotSliceThreeWay(baseSliceObj, sliceObj, fallbackSlotProjObj, s, item.localObj.bccsCcqItems, slotCkDvOpt);
        finalSlotStr = JSON.stringify(mergedFromProj);
        if (dayCtx.rejectedCcqSlots.has(s) && isSameStaffSlotOwnedFields(sliceObj, baseSliceObj, s)
            && isSameStaffSlotOwnedFields(mergedFromProj, fallbackSlotProjObj, s)) {
          txNoChangeNeeded = true;
          return;
        }
        return { payload: finalSlotStr, updatedAt: pushCtx.srvTs, updatedBy: pushCtx.who, clientId: CLOUD_CLIENT_ID, slot: s };
      }
      if (dayCtx.rejectedCcqSlots.has(s) && isSameStaffSlotOwnedFields(sliceObj, baseSliceObj, s) && !hasStaffSlotContent(item.localObj, s)) {
        txNoChangeNeeded = true;
        return;
      }
      finalSlotStr = sliceStr;
      return { payload: sliceStr, updatedAt: pushCtx.srvTs, updatedBy: pushCtx.who, clientId: CLOUD_CLIENT_ID, slot: s };
    }
    txRemoteNodeObj = remoteNode;
    txSawRemoteSlot = true;
    let remoteSliceObj;
    try { remoteSliceObj = JSON.parse(remoteNode.payload); } catch {
      txReadFailed = true;
      return;
    }
    if (!remoteSliceObj || typeof remoteSliceObj !== "object") {
      txReadFailed = true;
      return;
    }
    const fallbackProjMergedTs = getProjMergedTs(fallbackSlotProjNode);
    const useProjOverStaleStaff = !!(
      fallbackSlotProjObj
      && fallbackSlotProjNode
      && fallbackProjMergedTs > (Number(remoteNode.updatedAt) || 0)
    );
    const effRemoteSliceObj = useProjOverStaleStaff ? fallbackSlotProjObj : remoteSliceObj;
    const mergedSliceObj = mergeStaffSlotSliceThreeWay(baseSliceObj, sliceObj, effRemoteSliceObj, s, item.localObj.bccsCcqItems, slotCkDvOpt);
    finalSlotStr = JSON.stringify(mergedSliceObj);
    if (!useProjOverStaleStaff && finalSlotStr === remoteNode.payload) {
      txNoChangeNeeded = true;
      return;
    }
    return { payload: finalSlotStr, updatedAt: pushCtx.srvTs, updatedBy: pushCtx.who, clientId: CLOUD_CLIENT_ID, slot: s };
  });
  if (txReadFailed) {
    console.warn("Đọc nhánh NV trên Cloud lỗi — hủy ghi", slotKey);
    cloudPendingDirtyKeys.add(item.key);
    setCloudPushNeedsRetry(true);
    pushCtx.nonHydratingRetryNeeded = true;
    return;
  }
  if (txNoChangeNeeded || (txRes && txRes.committed)) {
    if (txRes && txRes.committed) {
      if (!cloudRemoteDayStaffCache[item.mk]) cloudRemoteDayStaffCache[item.mk] = {};
      if (!cloudRemoteDayStaffCache[item.mk][item.dk]) cloudRemoteDayStaffCache[item.mk][item.dk] = {};
      const slotSnapVal = (txRes.snapshot && typeof txRes.snapshot.val === "function") ? txRes.snapshot.val() : null;
      const slotCommittedTs = Number(slotSnapVal?.updatedAt) > 0 ? Math.round(Number(slotSnapVal.updatedAt)) : getCloudNowMs();
      cloudRemoteDayStaffCache[item.mk][item.dk][String(s)] = { payload: finalSlotStr, updatedAt: slotCommittedTs, updatedBy: pushCtx.who, clientId: CLOUD_CLIENT_ID, slot: s };
      cloudLastSlotCommittedTsMap[slotKey] = slotCommittedTs;
    } else if (txNoChangeNeeded && txRemoteNodeObj) {
      if (!cloudRemoteDayStaffCache[item.mk]) cloudRemoteDayStaffCache[item.mk] = {};
      if (!cloudRemoteDayStaffCache[item.mk][item.dk]) cloudRemoteDayStaffCache[item.mk][item.dk] = {};
      cloudRemoteDayStaffCache[item.mk][item.dk][String(s)] = txRemoteNodeObj;
      if (Number(txRemoteNodeObj.updatedAt) > 0) {
        cloudLastSlotCommittedTsMap[slotKey] = Math.max(Number(cloudLastSlotCommittedTsMap[slotKey]) || 0, Math.round(Number(txRemoteNodeObj.updatedAt)));
      }
    } else if (txNoChangeNeeded && !txRemoteNodeObj) {
      if (cloudRemoteDayStaffCache?.[item.mk]?.[item.dk]) {
        delete cloudRemoteDayStaffCache[item.mk][item.dk][String(s)];
      }
    }
    cloudLastSlotSyncedMap[slotKey] = finalSlotStr;
    cloudStaffSlotPushBackKeys.delete(slotKey);
    dayCtx.pushedSlotSlices.set(s, finalSlotStr);
    if (txRes && txRes.committed) {
      noteStaffSlotCommitted(item, dayCtx.baseObj, s);
      pushCtx.addCommittedStaffPath(item.key, slotPath);
      dayCtx.staffAnyWrite = true;
      pushCtx.anySucceeded = true;
    }
    const curDayLive = db?.[item.mk]?.days?.[item.dk];
    if (curDayLive && finalSlotStr !== sliceStr) {
      const liveSliceBefore = JSON.stringify(extractStaffSlotSlice(extractDayForCloud(curDayLive), s));
      if (liveSliceBefore === sliceStr) {
        const prevTs = Number(curDayLive.slotMergedAt?.[String(s)]) || 0;
        const nextMergeDay = applyStaffSlotOverlayToDay(
          extractDayForCloud(curDayLive),
          s,
          { payload: finalSlotStr, updatedAt: Math.max(pushCtx.nowTs, prevTs + 1) }
        ).day;
        if (prevTs > 0) nextMergeDay.slotMergedAt[String(s)] = prevTs;
        else delete nextMergeDay.slotMergedAt[String(s)];
        nextMergeDay.undoSnapshot = curDayLive.undoSnapshot || null;
        db[item.mk].days[item.dk] = nextMergeDay;
        dayCtx.staffAnySlotAbsorbed = true;
        pushCtx.needUiRefresh = true;
        persistDbToLocalStorage();
      } else {
        const bD = buildDayWithSingleSlotSlice(s, sliceObj);
        const lD = extractDayForCloud(curDayLive);
        const rD = buildDayWithSingleSlotSlice(s, JSON.parse(finalSlotStr));
        const reMerged = mergeDayThreeWay(bD, lD, rD, true, [s]).merged;
        reMerged.undoSnapshot = curDayLive.undoSnapshot || null;
        db[item.mk].days[item.dk] = reMerged;
        dayCtx.staffAnySlotAbsorbed = true;
        pushCtx.needUiRefresh = true;
        persistDbToLocalStorage();
      }
    }
  } else {
    cloudPendingDirtyKeys.add(item.key);
    setCloudPushNeedsRetry(true);
    pushCtx.nonHydratingRetryNeeded = true;
  }
}

// Đọc lại bản chiếu daySlots/$s/$dk mới nhất từ Cloud (có giới hạn thời gian) để làm "bản Cloud dự phòng" khi gộp ô NV.
// Cập nhật bộ đệm bản chiếu; trả về nút mới nhất (hoặc null nếu Cloud đã xóa), giữ nguyên node khi đọc lỗi/quá giờ.
export async function fetchFreshStaffSlotProjection(pushCtx, item, s, node) {
  try {
    const isDisconn = (typeof cloudConnected === "boolean" && !cloudConnected)
      || (typeof navigator !== "undefined" && navigator.onLine === false);
    const projTimeoutMs = isDisconn ? 1500 : 2500;
    let pTid = null;
    const pRes = await Promise.race([
      fbDb.ref(`stores/${pushCtx.storeId}/months/${item.mk}/daySlots/${s}/${item.dk}`).once("value")
        .then(sn => {
          if (pTid) clearTimeout(pTid);
          return { ok: true, val: (sn && typeof sn.val === "function") ? sn.val() : null };
        })
        .catch(() => {
          if (pTid) clearTimeout(pTid);
          return { ok: false, timedOut: false, val: null };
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
