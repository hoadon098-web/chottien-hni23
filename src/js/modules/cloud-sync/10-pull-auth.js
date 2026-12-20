import { CLOUD_CLIENT_ID, SNAPSHOT_TS_KEY } from "../pure/app-keys.js";
import { DEFAULT_STAFF } from "../pure/app-constants.js";
import { addPendingDirtyMetaMonth, clearCloudDayCaches, clearCloudMonthStateLocal, clearPendingDirtyMetaMonth, deleteRecentlyResetMetaBase, getCloudNowMs, getCloudServerTimestamp, hasAnyCustomMetaOrDirtyStaff, hasMonthCustomMeta, readPendingDirtyMetaMonths, readPendingPruneMonths, readPendingResetMonths } from "./01-cloud-config-core.js";
import { applyCloudSecurityPayloadObj, buildCloudDayNode, clearPersistedCloudBaseMap, getMetaPseudoBase, loadPersistedCloudBaseMap, persistCloudBaseMap, seedCloudFingerprintsFromLocal, setMetaPseudoBase } from "./03-conflict-backup.js";
import { requireStaffPwForCloud, setCloudModalMsg, updateCloudStatusUI } from "./15-cloud-modal-ui.js";
import { applyRemoteMonthObject } from "./08-staff-active-slot.js";
import { getMonthKey, invalidatePerfCaches, persistDbToLocalStorage, safeStorageSet } from "../core/01-core-dialogs-state.js";
import { ensureMonth } from "../core/02-month-day-calc.js";
import { auditLog, startLateSubmitWatcher } from "../undo-auth-admin/04-late-submits-audit-backup.js";
import { blockIfNotRegion, getActiveStaffSelfEditIdx, isRealStaffAccount, isStaffCloudAccount } from "../undo-auth-admin/06-staff-code-unlock.js";
import { blockIfStaffCloudAccount } from "../undo-auth-admin/07-act-as-staff.js";
import { checkMustChangePassword, startAccountWatchers, stopAccountWatchers } from "../undo-auth-admin/02-roles-login-session.js";
import { fetchCloudServerRole, getCloudUidHelpText } from "../undo-auth-admin/05-admin-accounts-roles.js";
import { startActiveDevicesWatcher, startDeviceStatusReporter } from "../undo-auth-admin/03-device-presence.js";
import { startNotifyQueueWatcher } from "../undo-auth-admin/09-gateway-notify.js";
import { autoSwitchToRestoredMonthIfNeeded } from "../print-export-storage/03-export-excel-json.js";
import { showQuickToast } from "../core/ui-toast.js";
import { buildFullSnapshot, downloadBlobFile, flushActiveInputBeforeAction, hasMeaningfulData, hasSingleDayMeaningfulData, syncLocalDiskOnly } from "../print-export-storage/07-folder-sync-portable.js";
import { maybeAutoPruneOldMonthsOnBoot, recordCloudMonthSize, refreshCloudMonthKeys, renderMonthBackupBanner } from "../print-export-storage/00-export-core-helpers.js";
import { backfillStaffProjectionsIfNeeded, scrubLegacyMonthsForStaff, syncStaffProjectionsForMonthDays } from "./07-staff-projections.js";
import { activateAppCheckOnInstance, buildCloudSecurityPayloadObj, buildCloudSecurityPublicPayloadObj, enforcePersonalStaffSessionPersistence, getCloudStoreId, getSavedCloudConfig } from "./02-firebase-sdk-session.js";
import { clearStoredCloudVerifiedUid, isCloudOfflineUidVerified, publishCloudVersionIfNewer, setStoredCloudVerifiedUid, shouldRequireCloudLoginGate, showCloudLoginGate, signOutFirebaseCloud } from "./05-login-gate-signout.js";
import { cloudAccountLocked, cloudRoleFetchFailed, cloudServerRole, managerPreviewStaffMode } from "../state/undo-auth-admin.js";
import { cloudAuthAttemptSeq, cloudBootBranchesChecked, cloudForceOverwriteKeys, cloudInFlightKeys, cloudLastSyncedMap, cloudLastSyncTimeStr, cloudManualSignInInProgress, cloudRemoteDaySharedCache, cloudRemoteDayStaffCache, cloudSoftForceKeys, cloudUser, fbAuth, fbDb, noRoleWarned, setCloudApplyingRemote, setCloudBootBranchesChecked, setCloudLastSyncedMap, setCloudLastSyncTimeStr, setCloudPermissionBlocked, setCloudReadDenied, setCloudServerTimeOffsetMs, setCloudStaffSlotNeedsHydration, setCloudUser, setNoRoleWarned } from "../state/cloud-sync.js";
import { cloudPendingDirtyKeys, currentMonth, currentTab, currentYear, db } from "../state/core.js";
import { createEmptyDay, isValidDayKey, isValidMonthKey } from "../pure/data-sanitize.js";
import { detachCloudListeners, stampManagerMergedTimestamps } from "./06-remote-apply.js";
import { extractDayForCloud, extractMonthMetaForCloud, extractMonthMetaStaffForCloud } from "../pure/sync-core.js";
import { vnDateParts } from "../pure/format-vn.js";
import { scheduleCloudDirtySync } from "./11-push-dirty.js";
import { updateAuthButtons } from "../print-export-storage/05-file-password.js";
import { renderApp, renderTabs } from "../render-views/02-render-views.js";
import { attachCloudRealtimeListeners } from "./09-realtime-listeners.js";
import { uiAlert, uiConfirm, uiPrompt } from "../core/ui-dialogs.js";
import { swallow } from "../core/diag.js";

export async function pushAllLocalToCloud() {
  if (managerPreviewStaffMode) return;
  if (!fbDb || !cloudUser) return;
  const cfg = getSavedCloudConfig();
  if (!cfg) return;
  const storeId = getCloudStoreId(cfg);
  const nowTs = getCloudNowMs();
  const srvTs = getCloudServerTimestamp();
  const who = cloudUser.email || "user";
  const updates = {};
  const projByMonth = {};

  Object.keys(db || {}).forEach(mk => {
    if (!isValidMonthKey(mk)) return;
    const m = db[mk];
    if (!m || typeof m !== "object") return;
    const metaObj = extractMonthMetaForCloud(m);
    const metaStr = JSON.stringify(metaObj);
    let monthHasRealDays = false;
    projByMonth[mk] = { metaObj: null, days: {}, deletedDks: [] };
    if (m.days && typeof m.days === "object") {
      Object.keys(m.days).forEach(dk => {
        if (!isValidDayKey(dk) || !m.days[dk]) return;
        const dClean = extractDayForCloud(m.days[dk]);
        const dKey = `${mk}/day/${dk}`;
        if (!hasSingleDayMeaningfulData(dClean)) {
          // Lược bỏ ngày trống khỏi Cloud (chỉ xóa node trên Cloud nếu trước đây từng có dữ liệu)
          if (cloudLastSyncedMap[dKey]) {
            updates[`months/${mk}/days/${dk}`] = null;
            projByMonth[mk].deletedDks.push(String(dk));
            delete cloudLastSyncedMap[dKey];
          }
          return;
        }
        monthHasRealDays = true;
        stampManagerMergedTimestamps(dClean, null, nowTs, true, mk, dk);
        const dStr = JSON.stringify(dClean);
        updates[`months/${mk}/days/${dk}`] = buildCloudDayNode(dStr, srvTs, who);
        projByMonth[mk].days[String(dk)] = dClean;
        cloudLastSyncedMap[dKey] = dStr;
      });
      updates[`months/${mk}/dayStaff`] = null;
      updates[`months/${mk}/dayShared`] = null;
    }
    const staffModified = metaObj.staff.some((st, idx) =>
      st.name !== (DEFAULT_STAFF[idx]?.name || "") ||
      (st.fullName || "") !== (DEFAULT_STAFF[idx]?.fullName || "") ||
      st.erpCode !== (DEFAULT_STAFF[idx]?.erpCode || "") ||
      st.bccs !== (DEFAULT_STAFF[idx]?.bccs || "") ||
      (Array.isArray(st.erpHashes) && st.erpHashes.length > 0)
    );
    const hasMetaReal = metaObj.defaultSatSubmit !== "Có" || metaObj.depositorKey !== "toan"
      || metaObj.prevERP !== 0 || metaObj.prevDV !== 0 || metaObj.holidays.length > 0
      || metaObj.staffReviewedAt > 0 || metaObj.backedUpAt > 0 || metaObj.prunedAt > 0
      || !!metaObj.bankDeps || metaObj.mergeFrom !== 1 || metaObj.mergeTo !== 2
      || !!metaObj.mergeSplitBM || !!metaObj.mergeSplitDV
      || staffModified || hasMonthCustomMeta(mk, m);
    if (monthHasRealDays || hasMetaReal || mk === getMonthKey()) {
      updates[`months/${mk}/meta`] = { payload: metaStr, updatedAt: srvTs, updatedBy: who, clientId: CLOUD_CLIENT_ID };
      projByMonth[mk].metaObj = metaObj;
      cloudLastSyncedMap[`${mk}/meta`] = metaStr;
    }
  });

  if (!isRealStaffAccount()) {
    const secStr = JSON.stringify(buildCloudSecurityPayloadObj());
    updates["security"] = { payload: secStr, updatedAt: srvTs, updatedBy: who, clientId: CLOUD_CLIENT_ID };
    cloudLastSyncedMap["security"] = secStr;
    const secPubStr = JSON.stringify(buildCloudSecurityPublicPayloadObj());
    updates["securityPublic"] = { payload: secPubStr, updatedAt: srvTs, updatedBy: who, clientId: CLOUD_CLIENT_ID };
    cloudLastSyncedMap["securityPublic"] = secPubStr;
  }

  await fbDb.ref(`stores/${storeId}`).update(updates);
  Object.keys(projByMonth).forEach(pmk => {
    const pm = projByMonth[pmk];
    const localDays = db?.[pmk]?.days;
    if (pm && pm.days && localDays) {
      Object.keys(pm.days).forEach(dk => {
        const local = localDays[dk];
        const pushed = pm.days[dk];
        if (!local || typeof local !== "object" || !pushed) return;
        local.slotMergedAt = { ...(pushed.slotMergedAt || {}) };
        local.sharedMergedAt = pushed.sharedMergedAt;
      });
    }
    if (pm && pm.metaObj) {
      clearPendingDirtyMetaMonth(pmk);
      deleteRecentlyResetMetaBase(pmk);
      if (typeof getMetaPseudoBase === "function" && getMetaPseudoBase(pmk)) setMetaPseudoBase(pmk, null);
    }
    if (cloudRemoteDayStaffCache[pmk]) delete cloudRemoteDayStaffCache[pmk];
    if (cloudRemoteDaySharedCache[pmk]) delete cloudRemoteDaySharedCache[pmk];
  });
  persistDbToLocalStorage();
  if (!isRealStaffAccount() && typeof syncStaffProjectionsForMonthDays === "function") {
    for (const pmk of Object.keys(projByMonth)) {
      const pm = projByMonth[pmk];
      if (pm.metaObj || Object.keys(pm.days).length || pm.deletedDks.length) {
        await syncStaffProjectionsForMonthDays(storeId, pmk, pm.metaObj, pm.days, pm.deletedDks, who);
      }
    }
  }
  cloudForceOverwriteKeys.clear();
  cloudSoftForceKeys.clear();
  persistCloudBaseMap();
  setCloudLastSyncTimeStr(new Date().toLocaleTimeString("vi-VN", { timeZone: "Asia/Ho_Chi_Minh" }));
  updateCloudStatusUI();
}

export async function readCloudStoreBranches(storeId, opts) {
  const recentOnly = !!(opts && opts.recentOnly);
  const out = { security: null, securityPublic: null, months: null, monthsDenied: false, anyCloudMonth: false };
  const isDenied = (e) => /permission_denied/i.test(String(e && e.message ? e.message : e || ""));
  if (!isRealStaffAccount()) {
    try { out.security = (await fbDb.ref(`stores/${storeId}/security`).once("value")).val(); } catch (e) { if (!isDenied(e)) throw e; }
  }
  try { out.securityPublic = (await fbDb.ref(`stores/${storeId}/securityPublic`).once("value")).val(); } catch (e) { if (!isDenied(e)) throw e; }

  if (isRealStaffAccount()) {
    const mkSet = new Set();
    const span = recentOnly ? 3 : 12;
    for (let back = 0; back < span; back++) {
      let y = currentYear, mo = currentMonth - back;
      while (mo < 1) { mo += 12; y--; }
      mkSet.add(`${y}-${String(mo).padStart(2, "0")}`);
    }
    const nowMs = getCloudNowMs();
    const vpToday = vnDateParts(nowMs);
    const calMk = vpToday.mk;
    mkSet.add(calMk);
    if (isValidMonthKey(getMonthKey())) mkSet.add(getMonthKey());

    const projMonths = {};
    let anyProjFound = false;
    let projPermDeniedCount = 0;
    const mks = Array.from(mkSet).filter(isValidMonthKey).sort();
    for (const mk of mks) {
      let metaStaff = null, dayPublic = null, dayShared = null;
      try { metaStaff = (await fbDb.ref(`stores/${storeId}/months/${mk}/metaStaff`).once("value")).val(); } catch (e) { if (isDenied(e)) projPermDeniedCount++; else throw e; }
      try { dayPublic = (await fbDb.ref(`stores/${storeId}/months/${mk}/dayPublic`).once("value")).val(); } catch (e) { if (isDenied(e)) projPermDeniedCount++; else throw e; }
      try { dayShared = (await fbDb.ref(`stores/${storeId}/months/${mk}/dayShared`).once("value")).val(); } catch (e) { if (!isDenied(e)) throw e; }

      if (metaStaff || dayPublic || dayShared) {
        anyProjFound = true;
        const mProj = { __v101Projection: true, metaStaff, dayPublic: dayPublic || {}, dayShared: dayShared || {}, daySlots: {}, dayStaff: {} };
        const mySlot = getActiveStaffSelfEditIdx(mk);
        if (mySlot >= 0) {
          try {
            const slotMonthMap = (await fbDb.ref(`stores/${storeId}/months/${mk}/daySlots/${mySlot}`).once("value")).val();
            if (slotMonthMap && typeof slotMonthMap === "object") mProj.daySlots[String(mySlot)] = slotMonthMap;
          } catch (e) { swallow(e, "10-pull-auth:186"); }
          const dks = new Set(Object.keys(dayShared || {}).filter(isValidDayKey));
          const curOpenDay = (mk === getMonthKey() && currentTab && currentTab.startsWith("day-")) ? Number(currentTab.replace("day-", "")) : 0;
          if (curOpenDay >= 1 && curOpenDay <= 31) dks.add(String(curOpenDay));
          if (mk === calMk) {
            dks.add(String(vpToday.day));
            const vpYest = vnDateParts(nowMs - 86400000);
            if (vpYest.mk === mk) dks.add(String(vpYest.day));
          }
          for (const dk of dks) {
            if (dayPublic && dayPublic[dk] && dayPublic[dk].locked) continue;
            try {
              const sNode = (await fbDb.ref(`stores/${storeId}/months/${mk}/dayStaff/${dk}/${mySlot}`).once("value")).val();
              if (sNode && typeof sNode.payload === "string") {
                if (!mProj.dayStaff[dk]) mProj.dayStaff[dk] = {};
                mProj.dayStaff[dk][String(mySlot)] = sNode;
              }
            } catch (e) { swallow(e, "10-pull-auth:203"); }
          }
        }
        projMonths[mk] = mProj;
      }
    }

    if (anyProjFound) {
      out.months = projMonths;
      out.queriedMonths = mks;
      out.anyCloudMonth = true;
      out.monthsDenied = false;
      setCloudReadDenied(false);
      return out;
    }

    // Fallback tạm thời nếu cửa hàng đang dùng Rules V10.0 cũ (chưa cập nhật V10.1): đọc months rồi lọc sạch số liệu đồng nghiệp ngay lập tức
    try {
      let q = fbDb.ref(`stores/${storeId}/months`);
      let startMk = "";
      if (recentOnly) {
        let y = currentYear, mo = currentMonth - 2;
        while (mo < 1) { mo += 12; y--; }
        startMk = `${y}-${String(mo).padStart(2, "0")}`;
        q = q.orderByKey().startAt(startMk);
      }
      const rawLegacy = (await q.once("value")).val();
      out.months = (typeof scrubLegacyMonthsForStaff === "function") ? scrubLegacyMonthsForStaff(rawLegacy) : rawLegacy;
      out.queriedMonths = mks;
      out.minQueriedMk = startMk;
      out.anyCloudMonth = !!(out.months && typeof out.months === "object" && Object.keys(out.months).length);
      out.monthsDenied = false;
    } catch (legErr) {
      if (!isDenied(legErr)) throw legErr;
      // Under V10.1 rules, staff reading /months gets permission_denied when metaStaff is empty! Check role directly:
      let verifiedRole = null;
      try {
        const rv = String((await fbDb.ref(`stores/${storeId}/roles/${cloudUser.uid}`).once("value")).val() || "").trim().toLowerCase();
        if (rv === "staff" || rv === "manager" || rv === "region") verifiedRole = rv;
      } catch (e) { swallow(e, "10-pull-auth:242"); }
      out.months = {};
      out.queriedMonths = verifiedRole ? mks : null;
      out.anyCloudMonth = false;
      out.monthsDenied = !verifiedRole || projPermDeniedCount > mks.length;
    }
    setCloudReadDenied(out.monthsDenied);
    return out;
  }

  try {
    let q = fbDb.ref(`stores/${storeId}/months`);
    let startMk = "";
    if (recentOnly) {
      let y = currentYear, mo = currentMonth - 2;
      while (mo < 1) { mo += 12; y--; }
      startMk = `${y}-${String(mo).padStart(2, "0")}`;
      q = q.orderByKey().startAt(startMk);
    }
    out.months = (await q.once("value")).val();
    out.minQueriedMk = startMk;
    if (recentOnly) {
      const extraMks = Array.from(new Set([
        ...(typeof readPendingPruneMonths === "function" ? readPendingPruneMonths() : []),
        ...(typeof readPendingResetMonths === "function" ? readPendingResetMonths() : [])
      ])).filter(mk => isValidMonthKey(mk) && (!startMk || mk < startMk));
      for (const emk of extraMks) {
        try {
          const ev = (await fbDb.ref(`stores/${storeId}/months/${emk}`).once("value")).val();
          if (ev && typeof ev === "object") {
            if (!out.months || typeof out.months !== "object") out.months = {};
            out.months[emk] = ev;
          }
        } catch (ee) {
          if (!isDenied(ee)) throw ee;
        }
      }
    }
    if (out.months && typeof out.months === "object" && !isRealStaffAccount()) {
      try { Object.keys(out.months).forEach(mk => recordCloudMonthSize(mk, out.months[mk])); } catch (e) { swallow(e, "10-pull-auth:281"); }
    }
    if (out.months && typeof out.months === "object" && Object.keys(out.months).length) {
      out.anyCloudMonth = true;
    } else if (recentOnly) {
      const lastSnap = await fbDb.ref(`stores/${storeId}/months`).orderByKey().limitToLast(1).once("value");
      out.anyCloudMonth = !!lastSnap.val();
    }
  } catch (e) {
    if (!isDenied(e)) throw e;
    out.monthsDenied = true;
  }
  setCloudReadDenied(out.monthsDenied);
  return out;
}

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
      fbDb.ref(".info/serverTimeOffset").once("value").then(sn => { setCloudServerTimeOffsetMs(Number(sn.val()) || 0); }),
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
