// Phần 2 của 10-pull-auth.js (V22.0: tách để mỗi file dưới 450 dòng code). File này chỉ import từ file gốc, file gốc không import ngược lại.
import { CLOUD_CLIENT_ID, SNAPSHOT_TS_KEY } from "../pure/app-keys.js";
import { addPendingDirtyMetaMonth, clearCloudDayCaches, clearCloudMonthStateLocal, getCloudNowMs, hasAnyCustomMetaOrDirtyStaff, hasMonthCustomMeta, readPendingDirtyMetaMonths, readPendingPruneMonths, readPendingResetMonths } from "./01-cloud-config-core.js";
import { applyCloudSecurityPayloadObj, clearPersistedCloudBaseMap, loadPersistedCloudBaseMap, persistCloudBaseMap, seedCloudFingerprintsFromLocal, setMetaPseudoBase } from "./03-conflict-backup.js";
import { requireStaffPwForCloud, setCloudModalMsg } from "./15-cloud-modal-ui.js";
import { updateCloudStatusUI } from "./15-cloud-modal-ui-p2.js";
import { applyRemoteMonthObject } from "./08-staff-active-slot.js";
import { invalidatePerfCaches, persistDbToLocalStorage, safeStorageSet } from "../core/01-core-dialogs-state-p2.js";
import { ensureMonth } from "../core/02-month-day-calc.js";
import { auditLog, startLateSubmitWatcher } from "../undo-auth-admin/04-late-submits-audit-backup.js";
import { isRealStaffAccount, isStaffCloudAccount } from "../undo-auth-admin/06-staff-code-unlock.js";
import { blockIfNotRegion } from "../undo-auth-admin/06-staff-code-unlock-p2.js";
import { blockIfStaffCloudAccount } from "../undo-auth-admin/07-act-as-staff.js";
import { checkMustChangePassword, startAccountWatchers, stopAccountWatchers } from "../undo-auth-admin/02-roles-login-session.js";
import { fetchCloudServerRole, getCloudUidHelpText } from "../undo-auth-admin/05-admin-accounts-roles.js";
import { startActiveDevicesWatcher, startDeviceStatusReporter } from "../undo-auth-admin/03-device-presence.js";
import { startNotifyQueueWatcher } from "../undo-auth-admin/09-gateway-notify-p2.js";
import { autoSwitchToRestoredMonthIfNeeded } from "../print-export-storage/03-export-excel-json.js";
import { showQuickToast } from "../core/ui-toast.js";
import { buildFullSnapshot, downloadBlobFile, flushActiveInputBeforeAction, hasMeaningfulData, hasSingleDayMeaningfulData, syncLocalDiskOnly } from "../print-export-storage/07-folder-sync-portable.js";
import { maybeAutoPruneOldMonthsOnBoot, refreshCloudMonthKeys, renderMonthBackupBanner } from "../print-export-storage/00-export-core-helpers.js";
import { backfillStaffProjectionsIfNeeded } from "./07-staff-projections.js";
import { activateAppCheckOnInstance, enforcePersonalStaffSessionPersistence, getCloudStoreId, getSavedCloudConfig } from "./02-firebase-sdk-session.js";
import { clearStoredCloudVerifiedUid, isCloudOfflineUidVerified, setStoredCloudVerifiedUid, shouldRequireCloudLoginGate, showCloudLoginGate } from "./05-login-gate-signout.js";
import { publishCloudVersionIfNewer, signOutFirebaseCloud } from "./05-login-gate-signout-p2.js";
import { cloudAccountLocked, cloudRoleFetchFailed, cloudServerRole, managerPreviewStaffMode } from "../state/undo-auth-admin.js";
import { cloudAuthAttemptSeq, cloudBootBranchesChecked, cloudForceOverwriteKeys, cloudInFlightKeys, cloudLastSyncedMap, cloudLastSyncTimeStr, cloudManualSignInInProgress, cloudUser, fbAuth, fbDb, noRoleWarned, setCloudApplyingRemote, setCloudBootBranchesChecked, setCloudLastSyncedMap, setCloudLastSyncTimeStr, setCloudPermissionBlocked, setCloudReadDenied, setCloudServerTimeOffsetMs, setCloudStaffSlotNeedsHydration, setCloudUser, setNoRoleWarned } from "../state/cloud-sync.js";
import { cloudPendingDirtyKeys, db } from "../state/core.js";
import { createEmptyDay, isValidMonthKey } from "../pure/data-sanitize.js";
import { detachCloudListeners } from "./06-remote-apply.js";
import { extractDayForCloud, extractMonthMetaForCloud, extractMonthMetaStaffForCloud } from "../pure/sync-core.js";
import { vnDateParts } from "../pure/format-vn.js";
import { scheduleCloudDirtySync } from "./11-push-dirty.js";
import { updateAuthButtons } from "../print-export-storage/05-file-password.js";
import { renderApp, renderTabs } from "../render-views/02-render-views.js";
import { attachCloudRealtimeListeners } from "./09-realtime-listeners.js";
import { uiAlert, uiConfirm, uiPrompt } from "../core/ui-dialogs.js";
import { swallow } from "../core/diag.js";
import { pushAllLocalToCloud, readCloudStoreBranches } from "./10-pull-auth.js";

/**
 * @param {any} branches
 */
export function applyCloudBranchesToLocal(branches) {
  let anyApplied = false;
  let anyNeedsPushBack = false;
  const pendingResetSet = new Set(readPendingResetMonths());
  setCloudApplyingRemote(true);
  try {
    ["security", "securityPublic"].forEach(secKey => {
      const node = branches[secKey];
      if (node && typeof node.payload === "string") {
        try {
          applyCloudSecurityPayloadObj(JSON.parse(node.payload), secKey);
          cloudLastSyncedMap[secKey] = node.payload;
          anyApplied = true;
        } catch (e) { swallow(e, "10-pull-auth:310"); }
      }
    });
    if (branches.months && typeof branches.months === "object") {
      Object.keys(branches.months).forEach(mk => {
        if (pendingResetSet.has(mk)) return;
        const res = applyRemoteMonthObject(mk, branches.months[mk]);
        if (res.changed) anyApplied = true;
        if (res.needsPushBack) {
          anyNeedsPushBack = true;
          if (Array.isArray(res.pushBackKeys) && res.pushBackKeys.length) {
            res.pushBackKeys.forEach(pk => cloudPendingDirtyKeys.add(pk));
          } else {
            cloudPendingDirtyKeys.add("__ALL__");
          }
        }
      });
    }
    if (!branches.monthsDenied && (Array.isArray(branches.queriedMonths) || typeof branches.minQueriedMk === "string")) {
      const scopeMks = new Set();
      Object.keys(cloudLastSyncedMap || {}).forEach(k => {
        const mm = k.match(/^(\d{4}-\d{2})\/(?:meta|day\/\d+)$/);
        if (mm) scopeMks.add(mm[1]);
      });
      Object.keys(db || {}).forEach(mk => {
        if (isValidMonthKey(mk)) scopeMks.add(mk);
      });
      scopeMks.forEach(mk => {
        if (pendingResetSet.has(mk)) return;
        const inScope = Array.isArray(branches.queriedMonths)
          ? branches.queriedMonths.includes(mk)
          : (branches.minQueriedMk === "" || mk >= branches.minQueriedMk);
        if (!inScope) return;
        const rm = branches.months ? branches.months[mk] : null;
        if (db[mk] && db[mk].days) {
          for (let dk = 1; dk <= 31; dk++) {
            const dStr = String(dk);
            const dKey = `${mk}/day/${dStr}`;
            if (!cloudLastSyncedMap[dKey] || cloudInFlightKeys.has(dKey) || cloudForceOverwriteKeys.has(dKey)) continue;
            const rHasDay = !!(rm && (rm.__v101Projection ? (rm.dayPublic?.[dStr] || rm.dayStaff?.[dStr] || rm.dayShared?.[dStr]) : (rm.days?.[dStr] || rm.dayStaff?.[dStr] || rm.dayShared?.[dStr])));
            if (rHasDay) continue;
            const dCur = db[mk].days[dk];
            const dHas = dCur && hasSingleDayMeaningfulData(dCur);
            if (dHas && JSON.stringify(extractDayForCloud(dCur)) !== cloudLastSyncedMap[dKey]) {
              delete cloudLastSyncedMap[dKey];
            } else {
              if (dHas) { db[mk].days[dk] = createEmptyDay(); anyApplied = true; }
              clearCloudDayCaches(mk, dStr);
            }
          }
        }
        const mKey = `${mk}/meta`;
        if (!cloudInFlightKeys.has(mKey) && !cloudForceOverwriteKeys.has(mKey)) {
          const rHasMeta = !!(rm && (rm.__v101Projection ? rm.metaStaff : rm.meta));
          if (!rHasMeta) {
            if (cloudLastSyncedMap[mKey]) {
              const oldBaseMetaStr = cloudLastSyncedMap[mKey];
              const curMetaStr = db[mk]
                ? JSON.stringify(isRealStaffAccount() ? extractMonthMetaStaffForCloud(db[mk]) : extractMonthMetaForCloud(db[mk]))
                : "";
              const hasLocalMetaEdit = !!(db[mk] && !isRealStaffAccount() && oldBaseMetaStr && curMetaStr !== oldBaseMetaStr);
              delete cloudLastSyncedMap[mKey];
              if (typeof setMetaPseudoBase === "function") setMetaPseudoBase(mk, null);
              if (hasLocalMetaEdit) {
                addPendingDirtyMetaMonth(mk);
              } else if (!hasMeaningfulData({ [mk]: db[mk] }) && !(db[mk] && !isRealStaffAccount() && (readPendingDirtyMetaMonths().includes(mk) || readPendingPruneMonths().includes(mk)))) {
                clearCloudMonthStateLocal(mk);
                delete db[mk];
                anyApplied = true;
              }
            } else if (db[mk] && !isRealStaffAccount() && hasMonthCustomMeta(mk, db[mk])) {
              addPendingDirtyMetaMonth(mk);
            }
          }
        }
      });
    }
  } finally {
    setCloudApplyingRemote(false);
  }
  if (anyApplied) {
    invalidatePerfCaches();
    persistDbToLocalStorage();
    safeStorageSet(SNAPSHOT_TS_KEY, String(Date.now()));
    persistCloudBaseMap();
    setCloudLastSyncTimeStr(new Date().toLocaleTimeString("vi-VN", { timeZone: "Asia/Ho_Chi_Minh" }));
    syncLocalDiskOnly();
    autoSwitchToRestoredMonthIfNeeded();
    ensureMonth();
    updateAuthButtons();
    renderTabs();
    renderApp();
  }
  if (anyNeedsPushBack) scheduleCloudDirtySync();
  return anyApplied;
}
/**
 * @param {boolean} silent
 * @param {any} [opts]
 */
export async function pullAllCloudToLocal(silent, opts) {
  if (!fbDb || !cloudUser) return false;
  const cfg = getSavedCloudConfig();
  if (!cfg) return false;
  const storeId = getCloudStoreId(cfg);
  const branches = await readCloudStoreBranches(storeId, opts);
  if (branches.monthsDenied) {
    showCloudNoRoleWarning();
    return false;
  }
  const anyApplied = applyCloudBranchesToLocal(branches);
  updateCloudStatusUI();
  if (!silent && anyApplied) {
    showQuickToast(`☁️ Đã tải dữ liệu từ Cloud [${storeId}]!`);
  }
  return anyApplied;
}
export function showCloudNoRoleWarning() {
  setCloudPermissionBlocked(true);
  updateCloudStatusUI("⛔ Tài khoản chưa được cấp quyền trên Firebase (roles) — dữ liệu chỉ lưu trên máy này!");
  const msg = "⛔ TÀI KHOẢN NÀY CHƯA ĐƯỢC CẤP QUYỀN TRÊN CLOUD\n\n" + getCloudUidHelpText() +
    "\n\nTrong lúc chờ cấp quyền, số liệu vẫn được lưu an toàn trên máy này và sẽ tự đồng bộ khi đăng nhập lại.";
  setCloudModalMsg(msg.replace(/\n/g, " "), true);
  try { uiAlert(msg); } catch (e) { swallow(e, "10-pull-auth:431"); }
}
/**
 * @param {boolean} isInteractiveLogin
 */
export async function onCloudAuthenticated(isInteractiveLogin) {
  if (!fbDb || !cloudUser) return { ok: false };
  const mySeq = cloudAuthAttemptSeq;
  const isStaleAuth = () => (mySeq !== cloudAuthAttemptSeq || !fbDb || !cloudUser);
  setCloudReadDenied(false);
  setCloudBootBranchesChecked(false);
  const cfg = getSavedCloudConfig();
  const storeId = getCloudStoreId(cfg);
  if (cfg && cfg.appCheckSiteKey) {
    try { await activateAppCheckOnInstance(cfg); } catch (e) { swallow(e, "10-pull-auth:443"); }
  }
  if (Object.keys(cloudLastSyncedMap || {}).length === 0) {
    loadPersistedCloudBaseMap();
  }
  try {
    await Promise.race([
      fbDb.ref(".info/serverTimeOffset").once("value").then((/** @type {any} */ sn) => { setCloudServerTimeOffsetMs(Number(sn.val()) || 0); }),
      new Promise(r => setTimeout(r, 1200))
    ]);
  } catch (e) { swallow(e, "10-pull-auth:453"); }
  if (isStaleAuth()) return { ok: false, aborted: true };
  await fetchCloudServerRole(storeId);
  if (isStaleAuth()) return { ok: false, aborted: true };
  if (cloudAccountLocked) {
    clearStoredCloudVerifiedUid();
    await signOutFirebaseCloud("⏸ Tài khoản này đang bị ADMIN TẠM KHÓA.\nLiên hệ Admin để mở lại.");
    if (shouldRequireCloudLoginGate()) showCloudLoginGate(false, "⏸ Tài khoản này đang bị ADMIN TẠM KHÓA. Liên hệ Admin để mở lại.");
    return { ok: false, locked: true };
  }
  try { await enforcePersonalStaffSessionPersistence(); } catch (e) { swallow(e, "10-pull-auth:463"); }
  if (isStaleAuth()) return { ok: false, aborted: true };

  /** @type {Record<string, any>} */
  let branches = { security: null, securityPublic: null, months: null, monthsDenied: false, anyCloudMonth: false };
  let branchesDenied = false;
  let branchesError = null;
  try {
    branches = await readCloudStoreBranches(storeId, { recentOnly: true });
    if (isStaleAuth()) return { ok: false, aborted: true };
    setCloudBootBranchesChecked(true);
    setCloudStaffSlotNeedsHydration(false);
    branchesDenied = !!branches.monthsDenied;
  } catch (bErr) {
    if (isStaleAuth()) return { ok: false, aborted: true };
    setCloudBootBranchesChecked(false);
    if (/permission_denied/i.test(String(bErr && bErr.message ? bErr.message : bErr || ""))) {
      setCloudReadDenied(true);
      setCloudBootBranchesChecked(true);
      branchesDenied = true;
    } else {
      console.warn("readCloudStoreBranches offline/error:", bErr);
      setCloudStaffSlotNeedsHydration(true);
      branchesError = bErr;
    }
  }
  if (branchesDenied) {
    clearStoredCloudVerifiedUid();
    const uidTxt = (cloudUser && cloudUser.uid) ? cloudUser.uid : "";
    if (shouldRequireCloudLoginGate()) {
      try { if (fbAuth) await fbAuth.signOut(); } catch (e) { swallow(e, "10-pull-auth:492"); }
      detachCloudListeners();
      stopAccountWatchers();
      setCloudUser(null);
      showCloudLoginGate(false, `⛔ Tài khoản chưa được Quản lý cấp quyền trên Firebase. Gửi mã UID này cho Quản lý: ${uidTxt}`);
    } else {
      showCloudNoRoleWarning();
      updateCloudStatusUI();
    }
    return { ok: false, denied: true, uid: uidTxt };
  }
  if (branchesError && !cloudServerRole && (!cloudRoleFetchFailed || !isCloudOfflineUidVerified(storeId) || cloudManualSignInInProgress)) {
    return { ok: false, error: branchesError };
  }
  if (cloudServerRole || (cloudBootBranchesChecked && !branchesDenied && !cloudRoleFetchFailed)) {
    setStoredCloudVerifiedUid(cloudUser.uid, storeId, cloudServerRole || "");
  }
  startAccountWatchers(storeId);
  try { startDeviceStatusReporter(storeId); startLateSubmitWatcher(storeId); if (typeof startActiveDevicesWatcher === "function") startActiveDevicesWatcher(storeId); if (typeof startNotifyQueueWatcher === "function") startNotifyQueueWatcher(storeId); } catch (e) { swallow(e, "10-pull-auth:510"); }
  checkMustChangePassword(storeId);
  if (!cloudServerRole && !cloudRoleFetchFailed && !noRoleWarned) {
    setNoRoleWarned(true);
    setTimeout(() => {
      try {
        uiAlert("⚠️ TÀI KHOẢN CHƯA ĐƯỢC CẤP QUYỀN THEO UID\n\nTài khoản đang tạm chạy chế độ NHÂN VIÊN QUẦY (quyền thấp nhất).\n\n" + getCloudUidHelpText() + "\n\nNhớ dán Rules mới nhất (Admin: Phân quyền → 📋 Copy Rules Firebase) để Firebase thật sự chặn tài khoản lạ.");
      } catch (e) { swallow(e, "10-pull-auth:517"); }
    }, 300);
  }
  const isStaffRole = isStaffCloudAccount();
  const pendingPrunes = (!isStaffRole && typeof readPendingPruneMonths === "function") ? readPendingPruneMonths() : [];
  const pendingResets = (!isStaffRole && typeof readPendingResetMonths === "function") ? readPendingResetMonths() : [];
  const localHasData = hasMeaningfulData(db) || (!isStaffRole && hasAnyCustomMetaOrDirtyStaff(db));

  // KHÔNG còn hỏi "OK = tải / Cancel = ĐẨY GHI ĐÈ Cloud" (bấm nhầm Cancel từng làm mất số liệu máy khác).
  // Luôn GỘP 3 chiều từng ô: số liệu Cloud mới + số liệu chưa đồng bộ trên máy này đều được giữ lại.
  applyCloudBranchesToLocal(branches);
  const localNeedsPushAfterMerge = hasMeaningfulData(db) || (!isStaffRole && hasAnyCustomMetaOrDirtyStaff(db));
  if (!branches.anyCloudMonth && !localHasData && !localNeedsPushAfterMerge && !pendingPrunes.length && !pendingResets.length) {
    seedCloudFingerprintsFromLocal();
  }
  if (isStaffRole) {
    setCloudModalMsg("✅ Đã đăng nhập chế độ Nhân viên quầy & đồng bộ dữ liệu mới nhất từ Cloud!", false);
  } else if (isInteractiveLogin) {
    setCloudModalMsg(branches.anyCloudMonth
      ? "✅ Đã gộp dữ liệu Cloud với máy này & bật đồng bộ thời gian thực!"
      : "✅ Đã bật đồng bộ — dữ liệu máy này sẽ được đẩy lên Cloud!", false);
  }

  attachCloudRealtimeListeners();
  publishCloudVersionIfNewer();
  updateCloudStatusUI();
  setTimeout(() => { refreshCloudMonthKeys(); renderMonthBackupBanner(); }, 3000);
  if (!isRealStaffAccount() && !managerPreviewStaffMode && typeof backfillStaffProjectionsIfNeeded === "function") {
    setTimeout(() => { backfillStaffProjectionsIfNeeded(storeId).catch(() => {}); }, 1800);
  }
  setTimeout(() => { try { if (typeof maybeAutoPruneOldMonthsOnBoot === "function") maybeAutoPruneOldMonthsOnBoot(); } catch (e) { swallow(e, "10-pull-auth:547"); } }, 15000);
  if (localNeedsPushAfterMerge || pendingResets.length > 0 || pendingPrunes.length > 0) {
    // Đẩy những ô còn khác bản gốc Cloud bằng Transaction gộp 3 chiều (NV quầy chỉ đẩy đúng cột của mình)
    cloudPendingDirtyKeys.add("__ALL__");
    scheduleCloudDirtySync();
  }
  return { ok: true };
}
export function manualCloudPushAll() {
  if (blockIfStaffCloudAccount("Đẩy ghi đè toàn bộ dữ liệu lên Cloud")) return;
  if (blockIfNotRegion("Đẩy ghi đè toàn bộ dữ liệu máy này lên Cloud")) return;
  try { auditLog("Đẩy ghi đè toàn bộ Cloud", "Từ máy " + CLOUD_CLIENT_ID); } catch (e) { swallow(e, "10-pull-auth:559"); }
  if (!fbDb || !cloudUser) { uiAlert("Hãy đăng nhập Firebase Cloud trước!"); return; }
  requireStaffPwForCloud("Đẩy toàn bộ dữ liệu máy này lên Cloud", async () => {
    flushActiveInputBeforeAction();
    const typed = (await uiPrompt("⚠️ ĐẨY GHI ĐÈ TOÀN BỘ CLOUD bằng dữ liệu của máy này?\n\n• Số liệu các máy khác nhập mà máy này CHƯA có sẽ BỊ MẤT.\n• Thông thường KHÔNG cần dùng nút này — app đã tự gộp từng ô.\n\nNếu chắc chắn, gõ đúng chữ: GHI DE", ""));
    if (typed === null) return;
    if (String(typed).trim().toUpperCase() !== "GHI DE") { uiAlert("Đã hủy — chưa gõ đúng chữ GHI DE."); return; }
    try {
      const vp = vnDateParts(getCloudNowMs());
      const stamp = `${vp.isoDate}-${String(vp.h).padStart(2, "0")}-${String(vp.m).padStart(2, "0")}-${String(vp.s).padStart(2, "0")}`;
      downloadBlobFile(JSON.stringify(buildFullSnapshot(), null, 2), `Truoc_Khi_Ghi_De_Cloud_${stamp}.json`, "application/json;charset=utf-8");
    } catch (e) { swallow(e, "10-pull-auth:570"); }
    try {
      setCloudModalMsg("⏳ Đang đẩy dữ liệu lên Cloud...", false);
      await pushAllLocalToCloud();
      setCloudModalMsg(`✅ Đã đẩy toàn bộ dữ liệu lên Cloud thành công lúc ${cloudLastSyncTimeStr}!`, false);
      showQuickToast("⬆️ Đã đẩy toàn bộ dữ liệu lên Cloud!");
    } catch (err) {
      setCloudModalMsg("✖ Lỗi đẩy lên Cloud: " + (err ? err.message : err), true);
    }
  }, { alwaysPrompt: true });
}
export function manualCloudPullAll() {
  if (managerPreviewStaffMode) {
    uiAlert("🔬 Đang ở chế độ Xem thử Nhân viên (Sandbox Test). Hãy bấm [↩ Thoát xem thử] để đồng bộ Cloud thật!");
    return;
  }
  if (!fbDb || !cloudUser) { uiAlert("Hãy đăng nhập Firebase Cloud trước!"); return; }
  const doPull = async () => {
    flushActiveInputBeforeAction();
    if (!(await uiConfirm("Tải TOÀN BỘ dữ liệu mới nhất từ Firebase Cloud về máy này?"))) return;
    try {
      setCloudModalMsg("⏳ Đang tải dữ liệu từ Cloud...", false);
      setCloudLastSyncedMap({});
      clearPersistedCloudBaseMap();
      const ok = await pullAllCloudToLocal(false);
      attachCloudRealtimeListeners();
      setCloudModalMsg(ok ? `✅ Đã tải xong dữ liệu từ Cloud lúc ${cloudLastSyncTimeStr}!` : "ℹ️ Chưa có dữ liệu nào trên Cloud.", false);
    } catch (err) {
      setCloudModalMsg("✖ Lỗi tải từ Cloud: " + (err ? err.message : err), true);
    }
  };
  if (isRealStaffAccount()) {
    doPull();
  } else {
    requireStaffPwForCloud("Tải toàn bộ dữ liệu từ Cloud về máy này", doPull, { alwaysPrompt: true, allowStaffWithPw: true });
  }
}
