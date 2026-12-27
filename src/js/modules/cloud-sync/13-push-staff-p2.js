// Phần 2 của 13-push-staff.js (V22.0: tách để mỗi file dưới 450 dòng code). File này chỉ import từ file gốc, file gốc không import ngược lại.
import { noteRemoteDelta } from "../core/undo-remote-delta.js";
import { persistDbToLocalStorage } from "../core/01-core-dialogs-state-p2.js";
import { readStaffPendingSlots, swallow } from "../core/diag.js";
import { getActiveStaffSelfEditIdx, getStaffWriterSlots } from "../core/staff-self-edit.js";
import { showQuickToast } from "../core/ui-toast.js";
import { CLOUD_CLIENT_ID } from "../pure/app-keys.js";
import { createEmptyDay } from "../pure/data-sanitize.js";
import { extractDayForCloud } from "../pure/sync-core.js";
import { isSameSliceExceptCcqList, mergeStaffSlotSliceThreeWay } from "../pure/sync-merge-slices.js";
import { applyStaffSlotOverlayToDay, extractSharedDaySlice, extractStaffSlotSlice, hasStaffSlotContent, isSameStaffSlotOwnedFields, scrubDayForStaffRole } from "../pure/sync-slot-projection.js";
import { cloudActiveListenStaffSlot, cloudActiveSlotHydratedOk, cloudDeniedKeys, cloudForceOverwriteKeys, cloudHydratingStaffSlots, cloudLastSlotCommittedTsMap, cloudLastSlotSyncedMap, cloudLastSyncedMap, cloudMonthDaySlotRef, cloudQueuedRemoteNodes, cloudRemoteDaySlotProjCache, cloudRemoteDayStaffCache, cloudStaffSlotPushBackKeys, fbDb, setCloudPushNeedsRetry, needDb } from "../state/cloud-sync.js";
import { cloudPendingDirtyKeys, db } from "../state/core.js";
import { sendLateSubmitToCloud } from "../admin/04-send-late-submit-to-cloud.js";
import { clearStaffPendingSlots } from "../core/staff-pending.js";
import { getCloudNowMs } from "../core/cloud-clock.js";
import { saveCloudConflictBackup } from "./03-persist-cloud-base-map.js";
import { noteStaffSlotCommitted } from "./12-conflict-history.js";
import { buildStaffSlotCkDvOpt, fetchFreshStaffSlotProjection, pushStaffSharedSliceToCloud } from "./13-push-staff.js";
import { noteStaffSlotVersion, replaceLiveStaffSlot } from "./13b-staff-slot-catchup.js";

// Bước 3b (TK Nhân viên): đẩy 1 ngày = phần chung dayShared + từng cột NV mình được ghi (dayStaff/<ngày>/<cột>).
// Cloud từ chối (khóa sổ / quá hạn / sai cột) -> lưu bản xung đột và gửi vào "📨 Số gửi sau khóa sổ" cho Quản lý.
/**
 * @param {CloudPushCtx} pushCtx
 * @param {CloudDirtyDayItem} item
 */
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
    /** @type {any[]} */
    const confirmedSlots = [];
    let anyMutatedMidPush = false;
    pushedSlotSlices.forEach((pStr, s) => {
      if (!curDbDay) { confirmedSlots.push(s); return; }
      const liveStr = JSON.stringify(extractStaffSlotSlice(extractDayForCloud(curDbDay), s));
      if (isSameSliceExceptCcqList(liveStr, pStr)) confirmedSlots.push(s);
      else anyMutatedMidPush = true;
    });
    // V25.5: báo cáo / danh sách thẻ chung nạp trong lúc đang gửi không làm đổi cột của NV -> phải so riêng,
    // nếu không ngày bị coi là đã gửi hết và phần vừa nạp không bao giờ lên Cloud.
    if (curDbDay && JSON.stringify(extractSharedDaySlice(curDbDay)) !== JSON.stringify(extractSharedDaySlice(item.localObj))) anyMutatedMidPush = true;
    try { clearStaffPendingSlots(item.mk, item.dk, confirmedSlots); } catch (e) { swallow(e, "13-push-staff:233"); }
    const remPend = (readStaffPendingSlots()[`${item.mk}/${item.dk}`] || []);
    if (itemSkippedHydrating || anyMutatedMidPush || remPend.length > 0) {
      cloudPendingDirtyKeys.add(item.key);
      setCloudPushNeedsRetry(true);
      if (anyMutatedMidPush || (!itemSkippedHydrating && remPend.length > 0)) pushCtx.nonHydratingRetryNeeded = true;
      if (anyMutatedMidPush && staffAnyWrite) advanceStaffBaseAfterPush(item, baseObj, pushedSlotSlices);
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
/**
 * V28.1: NV sửa tiếp khi lượt gửi trước chưa xong: mốc phải tiến tới bản VỪA GỬI. Giữ mốc cũ thì lượt sau coi bản vừa gửi là do máy khác
 * sửa: ghi chú bị nối cả câu cũ lẫn câu mới, thẻ / khoản CK DV vừa bỏ nhận bị nhận lại.
 * @param {CloudDirtyDayItem} item @param {HniDay} baseObj @param {Map<number, string>} pushedSlots
 */
function advanceStaffBaseAfterPush(item, baseObj, pushedSlots) {
  let base = extractDayForCloud({ ...baseObj, ...extractSharedDaySlice(item.localObj) });
  const slotTs = { ...(base.slotMergedAt || {}) };
  pushedSlots.forEach((payload, s) => {
    base = applyStaffSlotOverlayToDay({ ...base, locked: false, slotMergedAt: {} }, s, { payload, updatedAt: 1 }).day;
  });
  base.slotMergedAt = slotTs;
  cloudLastSyncedMap[item.key] = JSON.stringify(extractDayForCloud(base));
}
// Bước 3b.2: 1 cột NV (dayStaff/<ngày>/<cột>) — transaction gộp 3 bên với bản Cloud / bản chiếu daySlots.
/**
 * @param {CloudStaffDayCtx} dayCtx
 * @param {CloudDirtyDayItem} item
 * @param {CloudPushCtx} pushCtx
 * @param {number} s
 */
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
  /** @param {Record<string, unknown> | null} node */
  const getProjMergedTs = (node) => (node && typeof node.slotMergedAt === "number")
    ? Math.max(0, Math.round(node.slotMergedAt))
    : (Number(node?.updatedAt) || 0);
  let fallbackSlotProjNode = /** @type {CloudPayloadNode | null} */ (cloudRemoteDaySlotProjCache?.[item.mk]?.[item.dk]?.[String(s)] || null);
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
  let txRemoteNodeObj = /** @type {CloudPayloadNode | null} */ (null);
  let txSawRemoteSlot = false;
  let txProjUsed = false;
  const txRes = await needDb().ref(slotPath).transaction((remoteNode) => {
    txReadFailed = false;
    txNoChangeNeeded = false;
    txRemoteNodeObj = null;
    txProjUsed = false;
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
      txProjUsed = !projStaleVsCommit;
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
    txProjUsed = useProjOverStaleStaff;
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
      if (txProjUsed) noteStaffSlotVersion(slotKey, getProjMergedTs(fallbackSlotProjNode), fallbackSlotProjNode?.payload);
      noteStaffSlotVersion(slotKey, slotCommittedTs, finalSlotStr);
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
        const mergedAt = (nextMergeDay.slotMergedAt ||= {});
        if (prevTs > 0) mergedAt[String(s)] = prevTs;
        else delete mergedAt[String(s)];
        nextMergeDay.undoSnapshot = curDayLive.undoSnapshot || null;
        noteRemoteDelta(item.mk, item.dk, JSON.stringify(extractDayForCloud(curDayLive)), JSON.stringify(extractDayForCloud(nextMergeDay)));
        db[item.mk].days[item.dk] = nextMergeDay;
        dayCtx.staffAnySlotAbsorbed = true;
        pushCtx.needUiRefresh = true;
        persistDbToLocalStorage();
      } else {
        // V28.1: chỉ thay cột này. Trước đây lấy cả ngày từ bản chỉ có 1 cột nên khoản người khác đã nhận tạm biến mất trên máy.
        const liveSlice = extractStaffSlotSlice(extractDayForCloud(curDayLive), s);
        replaceLiveStaffSlot(item.mk, item.dk, s, JSON.stringify(mergeStaffSlotSliceThreeWay(sliceObj, liveSlice, JSON.parse(finalSlotStr), s, curDayLive.bccsCcqItems, curDayLive.ckDvReport)));
        dayCtx.staffAnySlotAbsorbed = true;
        pushCtx.needUiRefresh = true;
      }
    }
  } else {
    cloudPendingDirtyKeys.add(item.key);
    setCloudPushNeedsRetry(true);
    pushCtx.nonHydratingRetryNeeded = true;
  }
}
