import { invalidatePerfCaches, persistDbToLocalStorage } from "../core/01-core-dialogs-state-p2.js";
import { getMonthKey } from "../core/01-core-dialogs-state.js";
import { getCloudStoreId, getSavedCloudConfig, safeStorageSet } from "../core/cloud-config.js";
import { swallow } from "../core/diag.js";
import { isRealStaffAccount } from "../core/session-role.js";
import { emitSignal, onSignal } from "../core/signals.js";
import { getActiveStaffSelfEditIdx } from "../core/staff-self-edit.js";
import { showQuickToast } from "../core/ui-toast.js";
import { updateAuthButtons } from "../app-lock/05-update-auth-buttons.js";
import { syncLocalDiskOnly } from "../device-files/07-build-full-snapshot.js";
import { hasSingleDayMeaningfulData } from "../pure/day-has-data.js";
import { CLOUD_CLIENT_ID, SNAPSHOT_TS_KEY } from "../pure/app-keys.js";
import { isValidDayKey, isValidMonthKey } from "../pure/data-sanitize.js";
import { cloudActiveListenIsStaff, cloudActiveListenMonth, cloudActiveListenStaffSlot, cloudActiveSlotHydratedOk, cloudConnected, cloudConnRef, cloudForceOverwriteKeys, cloudHydratedFlushPending, cloudInFlightKeys, cloudLastSharedSyncedMap, cloudLastSlotSyncedMap, cloudLastSyncedMap, cloudLastSyncTimeStr, cloudLoadedMonths, cloudMonthDaySharedRef, cloudMonthDaySlotRef, cloudMonthDaysRef, cloudMonthDayStaffRef, cloudMonthMetaRef, cloudNextRetryAt, cloudPermissionBlocked, cloudPushInFlight, cloudPushNeedsRetry, cloudQueuedRemoteNodes, cloudRemoteDaySharedCache, cloudRemoteDayStaffCache, cloudRetryInterval, cloudSecurityPublicRef, cloudSecurityRef, cloudServerTimeOffsetRef, cloudStaffSlotNeedsHydration, cloudSyncTimer, cloudVersionRef, fbDb, setCloudActiveListenIsStaff, setCloudActiveListenMonth, setCloudActiveSlotHydratedOk, setCloudApplyingRemote, setCloudConnected, setCloudConnRef, setCloudLastSyncTimeStr, setCloudMonthDaySharedRef, setCloudMonthDaysRef, setCloudMonthDayStaffRef, setCloudMonthMetaRef, setCloudNextRetryAt, setCloudPermissionBlocked, setCloudPushNeedsRetry, setCloudRemoteVersionNotice, setCloudRetryBackoffMs, setCloudRetryInterval, setCloudSecurityPublicRef, setCloudSecurityRef, setCloudServerTimeOffsetMs, setCloudServerTimeOffsetRef, setCloudStaffSlotNeedsHydration, setCloudSyncTimer, setCloudVersionRef, needDb } from "../state/cloud-sync.js";
import { cloudUser, managerPreviewStaffMode, setPreviewDeferredCloudPull } from "../state/session.js";
import { cloudPendingDirtyKeys, db } from "../state/core.js";
import { clearAllowPayloadMatchSelfDeletes, isSelfDeletedDayEcho } from "./01-cloud-config-core.js";
import { readPendingPruneMonths, readPendingResetMonths } from "../core/cloud-pending.js";
import { applyCloudSecurityPayloadObj } from "./03-apply-cloud-security-payload-obj.js";
import { persistCloudBaseMap } from "./03-persist-cloud-base-map.js";
import { applyRemoteMetaNode } from "./06-remote-apply.js";
import { applyRemoteDaySharedNode, applyRemoteDayStaffGroup, scheduleSafeRemoteUIRefresh } from "./06-schedule-safe-remote-uirefresh.js";
import { applyRemoteDayPublicNode, applyRemoteMetaStaffNode, clearCloudProjWriteCache } from "./07-staff-projections.js";
import { detachStaffActiveSlotListeners } from "./08-detach-staff-active-slot-listeners.js";
import { syncActiveStaffSlotFromCloud } from "./08-staff-active-slot.js";
import { applyRemoteDayNode } from "./08-apply-remote-day.js";
import { hasRetryablePendingPruneMonths } from "./11b-push-batch.js";
import { applyRemoteDayRemoval, handleRemoteMetaRemoved } from "./13-push-staff.js";
import { updateCloudStatusUI } from "./15-update-cloud-status-ui.js";

// Gắn các bộ nghe realtime của Firebase cho tháng đang xem.
// Thứ tự: (A) bộ nghe kết nối/bảo mật/phiên bản/vòng thử lại (gắn 1 lần cho cả phiên),
// (B) nếu đổi tháng/vai trò: gỡ bộ nghe tháng cũ, (C) gắn bộ nghe theo vai trò: NV hoặc Quản lý.
export function attachCloudRealtimeListeners() {
  if (!fbDb || !cloudUser) return;
  const cfg = getSavedCloudConfig();
  if (!cfg) return;
  const storeId = getCloudStoreId(cfg);
  const mk = getMonthKey();

  // (A)
  attachCloudSessionWatchers(storeId);

  // Nghe đồng bộ CHI TIẾT TỪNG NHÁNH (Quản lý/Admin nghe months/$mk/{meta,days,dayStaff,dayShared}; Nhân viên nghe metaStaff, dayPublic, dayShared + daySlots/$mySlot)
  if (!isValidMonthKey(mk)) return;
  const isStaffRole = isRealStaffAccount();
  if (cloudActiveListenMonth === mk && cloudActiveListenIsStaff === isStaffRole && cloudMonthMetaRef && cloudMonthDaysRef) {
    if (isStaffRole) {
      const curSlot = getActiveStaffSelfEditIdx(mk);
      if (curSlot !== cloudActiveListenStaffSlot || (curSlot >= 0 && (!cloudMonthDaySlotRef || !cloudActiveSlotHydratedOk))) {
        syncActiveStaffSlotFromCloud(mk, curSlot, { force: true }).catch(() => {});
      }
    }
    return;
  }

  // (B)
  switchCloudListenMonth(mk, isStaffRole);

  // (C)
  if (isStaffRole) attachStaffMonthListeners(storeId, mk);
  else attachManagerMonthListeners(storeId, mk);

  // V22.5: tháng chưa tải trong phiên này -> tải đủ 1 lượt (gồm cả ngày đã bị xóa trên Cloud mà bộ nghe không báo)
  // Chưa tải được tháng nào (lượt tải đầu lỗi mạng) thì để bộ nghe tự nhận số như trước.
  if (monthNotLoadedYet(mk)) emitSignal("cloudMonthNeeded", mk);
}

// Phiên này đã tải số Cloud nhưng chưa tải tháng mk (mở app chỉ tải tháng hiện tại).
/**
 * @param {string} mk
 */
function monthNotLoadedYet(mk) {
  return cloudLoadedMonths.size > 0 && !cloudLoadedMonths.has(mk);
}

// Lệch giờ máy chủ + trạng thái kết nối. V22.5: tách riêng để gắn được ngay khi mở app, trước khi tải & gộp số xong.
export function attachCloudConnectionWatchers() {
  // 0. V5.3+: Theo dõi liên tục độ lệch đồng hồ máy so với máy chủ Firebase (giờ Xác nhận chốt tiền & gộp 3 chiều dùng giờ chuẩn máy chủ)
  if (!cloudServerTimeOffsetRef) {
    try {
      const serverTimeOffsetRef = needDb().ref(".info/serverTimeOffset");
      setCloudServerTimeOffsetRef(serverTimeOffsetRef);
      serverTimeOffsetRef.on("value", (sn) => { setCloudServerTimeOffsetMs(Number(sn.val()) || 0); });
    } catch (e) { swallow(e, "09-realtime-listeners:65"); }
  }
  // 1. Theo dõi trạng thái kết nối mạng thật với Firebase (.info/connected)
  if (!cloudConnRef) {
    const connRef = needDb().ref(".info/connected");
    setCloudConnRef(connRef);
    connRef.on("value", (snap) => {
      const wasOff = !cloudConnected;
      setCloudConnected(!!snap.val());
      if (!cloudConnected) {
        setCloudActiveSlotHydratedOk(false);
        setCloudStaffSlotNeedsHydration(true);
        cloudHydratedFlushPending.clear();
      }
      if (cloudConnected && !cloudLastSyncTimeStr) {
        setCloudLastSyncTimeStr(new Date().toLocaleTimeString("vi-VN", { timeZone: "Asia/Ho_Chi_Minh" }));
      }
      updateCloudStatusUI();
      if (cloudConnected && wasOff) {
        if (managerPreviewStaffMode) {
          setPreviewDeferredCloudPull(true);
          return;
        }
        setCloudRetryBackoffMs(12000);
        setCloudNextRetryAt(0);
        setCloudPermissionBlocked(false);
        emitSignal("cloudReconnected");
        if (cloudActiveListenMonth && isRealStaffAccount()) {
          const connMk = getMonthKey();
          const curSlot = getActiveStaffSelfEditIdx(connMk);
          if (curSlot >= 0 && (!cloudMonthDaySlotRef || !cloudActiveSlotHydratedOk || curSlot !== cloudActiveListenStaffSlot)) {
            syncActiveStaffSlotFromCloud(connMk, curSlot, { force: true }).catch(() => {});
          }
        }
        if (cloudPendingDirtyKeys.size > 0 || cloudPushNeedsRetry || cloudForceOverwriteKeys.size > 0 || readPendingResetMonths().length > 0 || (!isRealStaffAccount() && readPendingPruneMonths().length > 0)) {
          emitSignal("cloudPushNow", false);
        }
      }
    });
  }
}

// (A) Bộ nghe dùng chung cả phiên: lệch giờ máy chủ, trạng thái kết nối, cấu hình bảo mật, phiên bản Cloud, vòng thử lại đẩy.
// Mỗi bộ chỉ gắn 1 lần (kiểm tra ref đã có).
/**
 * @param {string} storeId
 */
export function attachCloudSessionWatchers(storeId) {
  attachCloudConnectionWatchers();
  // 2. Nghe đồng bộ cấu hình bảo mật (2 lớp mật khẩu)
  /** @param {string} secKey */
  const makeSecListener = (secKey) => (/** @type {FbDataSnapshot} */ snap) => {
    const val = snap.val();
    if (!val || typeof val.payload !== "string") return;
    if (val.clientId === CLOUD_CLIENT_ID) return;
    if (val.payload === cloudLastSyncedMap[secKey]) return;
    if (managerPreviewStaffMode) { setPreviewDeferredCloudPull(true); return; }
    try {
      const parsed = JSON.parse(val.payload);
      setCloudApplyingRemote(true);
      applyCloudSecurityPayloadObj(parsed, secKey);
      cloudLastSyncedMap[secKey] = val.payload;
      persistCloudBaseMap();
      scheduleSafeRemoteUIRefresh();
      setCloudLastSyncTimeStr(new Date().toLocaleTimeString("vi-VN", { timeZone: "Asia/Ho_Chi_Minh" }));
      updateAuthButtons();
      updateCloudStatusUI();
    } catch (e) { swallow(e, "09-realtime-listeners:122"); } finally {
      setCloudApplyingRemote(false);
    }
  };
  if (!cloudSecurityRef && !isRealStaffAccount()) {
    // NV quầy KHÔNG được đọc nút security (chứa mã băm mật khẩu) theo Rules V5.3
    const securityRef = needDb().ref(`stores/${storeId}/security`);
    setCloudSecurityRef(securityRef);
    securityRef.on("value", makeSecListener("security"), () => {});
  }
  if (!cloudSecurityPublicRef) {
    const securityPublicRef = needDb().ref(`stores/${storeId}/securityPublic`);
    setCloudSecurityPublicRef(securityPublicRef);
    securityPublicRef.on("value", makeSecListener("securityPublic"), () => {});
  }

  // 2b. Nghe phiên bản mới nhất trên Cloud (tự cảnh báo khi máy khác đã nâng cấp lên bản mới hơn)
  if (!cloudVersionRef) {
    const versionRef = needDb().ref(`stores/${storeId}/appVersion`);
    setCloudVersionRef(versionRef);
    versionRef.on("value", (snap) => {
      const val = snap.val();
      if (val && val.version) {
        setCloudRemoteVersionNotice(String(val.version));
        emitSignal("cloudVersion");
      }
    }, () => {});
  }

  // 2c. Vòng thử lại thông minh có giãn cách (12s -> 24s -> 48s -> tối đa 60s), tự dừng nếu bị chặn quyền Rules
  if (!cloudRetryInterval) {
    setCloudRetryInterval(setInterval(() => {
      if (cloudPermissionBlocked || managerPreviewStaffMode || !cloudConnected || !navigator.onLine || cloudPushInFlight) return;
      if (Date.now() < cloudNextRetryAt) return;
      if (cloudPendingDirtyKeys.size > 0 || cloudPushNeedsRetry || cloudForceOverwriteKeys.size > 0 || readPendingResetMonths().length > 0 || hasRetryablePendingPruneMonths()) {
        setCloudPushNeedsRetry(false);
        return emitSignal("cloudPushNow", true);
      }
    }, 6000));
  }
}

// (B) Đổi tháng/vai trò đang nghe: đẩy nốt thay đổi của tháng cũ, gỡ toàn bộ bộ nghe tháng cũ, ghi nhận tháng mới.
/**
 * @param {string} mk
 * @param {boolean} isStaffRole
 */
export function switchCloudListenMonth(mk, isStaffRole) {
  if (cloudActiveListenMonth && cloudActiveListenMonth !== mk && !managerPreviewStaffMode && (cloudPendingDirtyKeys.size > 0 || cloudSyncTimer)) {
    if (cloudSyncTimer) { clearTimeout(cloudSyncTimer); setCloudSyncTimer(null); }
    emitSignal("cloudPushNow", true);
  }
  if (cloudMonthMetaRef) { try { cloudMonthMetaRef.off(); } catch (e) { swallow(e, "09-realtime-listeners:167"); } setCloudMonthMetaRef(null); }
  if (cloudMonthDaysRef) { try { cloudMonthDaysRef.off(); } catch (e) { swallow(e, "09-realtime-listeners:168"); } setCloudMonthDaysRef(null); }
  if (cloudMonthDayStaffRef) { try { cloudMonthDayStaffRef.off(); } catch (e) { swallow(e, "09-realtime-listeners:169"); } setCloudMonthDayStaffRef(null); }
  if (cloudMonthDaySharedRef) { try { cloudMonthDaySharedRef.off(); } catch (e) { swallow(e, "09-realtime-listeners:170"); } setCloudMonthDaySharedRef(null); }
  detachStaffActiveSlotListeners();
  setCloudActiveListenMonth(mk);
  setCloudActiveListenIsStaff(isStaffRole);
}

// Sau khi áp 1 nhánh từ Cloud vào máy: lưu bộ nhớ máy, cập nhật giao diện; nếu cần đẩy ngược (gộp có thay đổi của máy này) thì xếp lịch đẩy.
/**
 * @param {boolean} changed
 * @param {boolean} needsPushBack
 * @param {string} labelTxt
 * @param {string | null} dirtyPushKey
 */
export function commitCloudRemotePatch(changed, needsPushBack, labelTxt, dirtyPushKey) {
  if (changed) {
    invalidatePerfCaches();
    persistDbToLocalStorage();
    safeStorageSet(SNAPSHOT_TS_KEY, String(Date.now()));
    persistCloudBaseMap();
    setCloudLastSyncTimeStr(new Date().toLocaleTimeString("vi-VN", { timeZone: "Asia/Ho_Chi_Minh" }));
    syncLocalDiskOnly();
    updateCloudStatusUI();
    scheduleSafeRemoteUIRefresh();
    if (labelTxt) showQuickToast(`☁️ Cập nhật trực tiếp ${labelTxt} lúc ${cloudLastSyncTimeStr}`);
  }
  if (needsPushBack) {
    if (dirtyPushKey) cloudPendingDirtyKeys.add(dirtyPushKey);
    emitSignal("cloudPushSoon");
  }
}

// Nhánh dayShared/$dk bị xóa trên Cloud: bỏ bản đệm; nếu ngày đó đang được đẩy thì xếp hàng xử lý sau khi đẩy xong.
/**
 * @param {string | number} mk
 * @param {FbDataSnapshot} snap
 */
export function handleCloudDaySharedRemoved(mk, snap) {
  const dk = snap.key;
  if (!isValidDayKey(dk)) return;
  if (managerPreviewStaffMode) { setPreviewDeferredCloudPull(true); return; }
  if (cloudInFlightKeys.has(`${mk}/day/${dk}`)) {
    cloudQueuedRemoteNodes[`${mk}/dayShared/${dk}`] = { kind: "daySharedRemoved", mk, dk };
    return;
  }
  if (cloudRemoteDaySharedCache[mk]) delete cloudRemoteDaySharedCache[mk][String(dk)];
  delete cloudLastSharedSyncedMap[`${mk}/dayShared/${dk}`];
}

// (C) Nhân viên: nghe metaStaff, dayPublic, dayShared của tháng + nhánh daySlots/$cột của chính mình.
/**
 * @param {string} storeId
 * @param {string} mk
 */
export function attachStaffMonthListeners(storeId, mk) {
  const monthMetaRef = needDb().ref(`stores/${storeId}/months/${mk}/metaStaff`);
  setCloudMonthMetaRef(monthMetaRef);
  monthMetaRef.on("value", (snap) => {
    const val = snap.val();
    if (managerPreviewStaffMode) { setPreviewDeferredCloudPull(true); return; }
    if (!val) {
      if (handleRemoteMetaRemoved(mk)) commitCloudRemotePatch(true, false, `Xóa Tháng ${mk}`, null);
      return;
    }
    if (val.clientId === CLOUD_CLIENT_ID) return;
    let res = { changed: false, needsPushBack: false };
    setCloudApplyingRemote(true);
    try { res = applyRemoteMetaStaffNode(mk, val); }
    finally { setCloudApplyingRemote(false); }
    commitCloudRemotePatch(res.changed, false, `nhân sự Tháng ${mk}`, null);
  });

  /** @param {FbDataSnapshot} snap */
  const handleDayPubSnap = (snap) => {
    const dk = snap.key;
    const val = snap.val();
    if (!isValidDayKey(dk) || !val || val.clientId === CLOUD_CLIENT_ID) return;
    if (managerPreviewStaffMode) { setPreviewDeferredCloudPull(true); return; }
    const dKey = `${mk}/day/${dk}`;
    if (cloudInFlightKeys.has(dKey)) {
      cloudQueuedRemoteNodes[dKey] = { kind: "dayPublic", mk, dk, val };
      return;
    }
    let res = { changed: false, needsPushBack: false };
    setCloudApplyingRemote(true);
    try { res = applyRemoteDayPublicNode(mk, dk, val); }
    finally { setCloudApplyingRemote(false); }
    commitCloudRemotePatch(res.changed, !!res.needsPushBack, `Ngày ${dk}/${mk.slice(5)}`, dKey);
  };
  /** @param {FbDataSnapshot} snap */
  const handleDayPubRemoved = (snap) => {
    const dk = snap.key;
    if (!isValidDayKey(dk)) return;
    if (managerPreviewStaffMode) { setPreviewDeferredCloudPull(true); return; }
    const dKey = `${mk}/day/${dk}`;
    if (cloudInFlightKeys.has(dKey)) {
      cloudQueuedRemoteNodes[dKey] = { kind: "dayPubRemoved", mk, dk };
      return;
    }
    if (applyRemoteDayRemoval(mk, dk)) {
      commitCloudRemotePatch(true, false, `Xóa Ngày ${dk}/${mk.slice(5)}`, null);
    }
  };
  const monthDaysRef = needDb().ref(`stores/${storeId}/months/${mk}/dayPublic`);
  setCloudMonthDaysRef(monthDaysRef);
  monthDaysRef.on("child_added", handleDayPubSnap);
  monthDaysRef.on("child_changed", handleDayPubSnap);
  monthDaysRef.on("child_removed", handleDayPubRemoved);

  /** @param {FbDataSnapshot} snap */
  const handleStaffSharedSnap = (snap) => {
    const dk = snap.key;
    const val = snap.val();
    if (!isValidDayKey(dk) || !val || val.clientId === CLOUD_CLIENT_ID) return;
    if (managerPreviewStaffMode) { setPreviewDeferredCloudPull(true); return; }
    const dKey = `${mk}/day/${dk}`;
    if (cloudInFlightKeys.has(dKey)) {
      cloudQueuedRemoteNodes[`${mk}/dayShared/${dk}`] = { kind: "dayShared", mk, dk, val };
      return;
    }
    let res = { changed: false, needsPushBack: false };
    setCloudApplyingRemote(true);
    try { res = applyRemoteDaySharedNode(mk, dk, val); }
    finally { setCloudApplyingRemote(false); }
    commitCloudRemotePatch(res.changed, !!res.needsPushBack, res.changed ? `Báo cáo Ngày ${dk}/${mk.slice(5)}` : "", dKey);
  };
  const monthDaySharedRef = needDb().ref(`stores/${storeId}/months/${mk}/dayShared`);
  setCloudMonthDaySharedRef(monthDaySharedRef);
  monthDaySharedRef.on("child_added", handleStaffSharedSnap);
  monthDaySharedRef.on("child_changed", handleStaffSharedSnap);
  monthDaySharedRef.on("child_removed", (snap) => handleCloudDaySharedRemoved(mk, snap));

  const activeSlot = getActiveStaffSelfEditIdx(mk);
  if (activeSlot >= 0) {
    syncActiveStaffSlotFromCloud(mk, activeSlot, { attachOnly: !cloudStaffSlotNeedsHydration && !monthNotLoadedYet(mk) }).catch(() => {});
  }
}

// (C) Quản lý/Admin: nghe meta, days, dayStaff, dayShared của tháng.
/**
 * @param {string} storeId
 * @param {string} mk
 */
export function attachManagerMonthListeners(storeId, mk) {
  const monthMetaRef = needDb().ref(`stores/${storeId}/months/${mk}/meta`);
  setCloudMonthMetaRef(monthMetaRef);
  monthMetaRef.on("value", (snap) => {
    const val = snap.val();
    if (managerPreviewStaffMode) { setPreviewDeferredCloudPull(true); return; }
    const mKey = `${mk}/meta`;
    if (!val) {
      if (cloudInFlightKeys.has(mKey)) {
        cloudQueuedRemoteNodes[mKey] = { kind: "metaRemoved", mk };
        return;
      }
      if (handleRemoteMetaRemoved(mk)) commitCloudRemotePatch(true, false, `Xóa Tháng ${mk}`, null);
      return;
    }
    if (val.clientId === CLOUD_CLIENT_ID) return;
    if (cloudInFlightKeys.has(mKey)) {
      cloudQueuedRemoteNodes[mKey] = { kind: "meta", mk, val };
      return;
    }
    let res = { changed: false, needsPushBack: false };
    setCloudApplyingRemote(true);
    try { res = applyRemoteMetaNode(mk, val); }
    finally { setCloudApplyingRemote(false); }
    commitCloudRemotePatch(res.changed, res.needsPushBack, `cấu hình Tháng ${mk}`, mKey);
  });

  /** @param {FbDataSnapshot} snap */
  const handleDayChildSnap = (snap) => {
    const dk = snap.key;
    const val = snap.val();
    if (!dk || !val || val.clientId === CLOUD_CLIENT_ID) return;
    clearAllowPayloadMatchSelfDeletes(`${mk}/day/${dk}`);
    clearCloudProjWriteCache(mk, dk); // máy khác vừa sửa ngày này -> lần đẩy sau ghi đủ bản chiếu
    if (managerPreviewStaffMode) { setPreviewDeferredCloudPull(true); return; }
    const dKey = `${mk}/day/${dk}`;
    if (cloudInFlightKeys.has(dKey)) {
      cloudQueuedRemoteNodes[dKey] = { kind: "day", mk, dk, val };
      return;
    }
    let res = { changed: false, needsPushBack: false };
    setCloudApplyingRemote(true);
    try { res = applyRemoteDayNode(mk, dk, val); }
    finally { setCloudApplyingRemote(false); }
    commitCloudRemotePatch(res.changed, res.needsPushBack, `Ngày ${dk}/${mk.slice(5)}`, dKey);
  };

  /** @param {FbDataSnapshot} snap */
  const handleDayChildRemoved = (snap) => {
    const dk = snap.key;
    if (!isValidDayKey(dk)) return;
    clearCloudProjWriteCache(mk, dk);
    if (managerPreviewStaffMode) { setPreviewDeferredCloudPull(true); return; }
    const dKey = `${mk}/day/${dk}`;
    const val = (snap && typeof snap.val === "function") ? snap.val() : null;
    if (cloudInFlightKeys.has(dKey)) {
      cloudQueuedRemoteNodes[dKey] = { kind: "dayRemoved", mk, dk, val };
      return;
    }
    if (isSelfDeletedDayEcho(dKey, val)) return;
    if (applyRemoteDayRemoval(mk, dk)) {
      commitCloudRemotePatch(true, false, `Xóa Ngày ${dk}/${mk.slice(5)}`, null);
    }
  };

  const monthDaysRef = needDb().ref(`stores/${storeId}/months/${mk}/days`);
  setCloudMonthDaysRef(monthDaysRef);
  monthDaysRef.on("child_added", handleDayChildSnap);
  monthDaysRef.on("child_changed", handleDayChildSnap);
  monthDaysRef.on("child_removed", handleDayChildRemoved);

  /** @param {FbDataSnapshot} snap */
  const handleDayStaffSnap = (snap) => {
    const dk = snap.key;
    const slotMap = snap.val();
    if (!isValidDayKey(dk) || !slotMap || typeof slotMap !== "object") return;
    if (managerPreviewStaffMode) { setPreviewDeferredCloudPull(true); return; }
    const dKey = `${mk}/day/${dk}`;
    if (cloudInFlightKeys.has(dKey)) {
      cloudQueuedRemoteNodes[`${mk}/dayStaff/${dk}`] = { kind: "dayStaff", mk, dk, val: slotMap };
      return;
    }
    // M2-C3/C4: Quản lý vừa XÓA TRẮNG ngày này và lệnh xóa chưa kịp đẩy lên Cloud -> không gộp nhánh NV vào ngày đã xóa
    // (lượt đẩy sắp tới sẽ xóa cả dayStaff/${dk}).
    if (cloudForceOverwriteKeys.has(dKey) && !hasSingleDayMeaningfulData(db?.[mk]?.days?.[dk])) return;
    let res = { changed: false, needsPushBack: false };
    setCloudApplyingRemote(true);
    try { res = applyRemoteDayStaffGroup(mk, dk, slotMap); }
    finally { setCloudApplyingRemote(false); }
    commitCloudRemotePatch(res.changed, res.needsPushBack, res.changed ? `NV Ngày ${dk}/${mk.slice(5)}` : "", dKey);
  };
  /** @param {FbDataSnapshot} snap */
  const handleDayStaffRemoved = (snap) => {
    const dk = snap.key;
    if (!isValidDayKey(dk)) return;
    if (managerPreviewStaffMode) { setPreviewDeferredCloudPull(true); return; }
    if (cloudInFlightKeys.has(`${mk}/day/${dk}`)) {
      cloudQueuedRemoteNodes[`${mk}/dayStaff/${dk}`] = { kind: "dayStaffRemoved", mk, dk };
      return;
    }
    if (cloudRemoteDayStaffCache[mk]) delete cloudRemoteDayStaffCache[mk][String(dk)];
    for (let s = 0; s <= 8; s++) delete cloudLastSlotSyncedMap[`${mk}/dayStaff/${dk}/${s}`];
  };
  const monthDayStaffRef = needDb().ref(`stores/${storeId}/months/${mk}/dayStaff`);
  setCloudMonthDayStaffRef(monthDayStaffRef);
  monthDayStaffRef.on("child_added", handleDayStaffSnap);
  monthDayStaffRef.on("child_changed", handleDayStaffSnap);
  monthDayStaffRef.on("child_removed", handleDayStaffRemoved);

  /** @param {FbDataSnapshot} snap */
  const handleDaySharedSnap = (snap) => {
    const dk = snap.key;
    const val = snap.val();
    if (!isValidDayKey(dk) || !val || val.clientId === CLOUD_CLIENT_ID) return;
    if (managerPreviewStaffMode) { setPreviewDeferredCloudPull(true); return; }
    const dKey = `${mk}/day/${dk}`;
    if (cloudInFlightKeys.has(dKey)) {
      cloudQueuedRemoteNodes[`${mk}/dayShared/${dk}`] = { kind: "dayShared", mk, dk, val };
      return;
    }
    let res = { changed: false, needsPushBack: false };
    setCloudApplyingRemote(true);
    try { res = applyRemoteDaySharedNode(mk, dk, val); }
    finally { setCloudApplyingRemote(false); }
    commitCloudRemotePatch(res.changed, res.needsPushBack, res.changed ? `Báo cáo Ngày ${dk}/${mk.slice(5)}` : "", dKey);
  };
  const monthDaySharedRef = needDb().ref(`stores/${storeId}/months/${mk}/dayShared`);
  setCloudMonthDaySharedRef(monthDaySharedRef);
  monthDaySharedRef.on("child_added", handleDaySharedSnap);
  monthDaySharedRef.on("child_changed", handleDaySharedSnap);
  monthDaySharedRef.on("child_removed", (snap) => handleCloudDaySharedRemoved(mk, snap));
}

onSignal("cloudListen", attachCloudRealtimeListeners);
