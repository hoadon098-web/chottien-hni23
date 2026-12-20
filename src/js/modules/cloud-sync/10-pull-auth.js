import { persistDbToLocalStorage } from "../core/01-core-dialogs-state-p2.js";
import { getMonthKey } from "../core/01-core-dialogs-state.js";
import { getCloudStoreId, getSavedCloudConfig } from "../core/cloud-config.js";
import { swallow } from "../core/diag.js";
import { isRealStaffAccount } from "../core/session-role.js";
import { getActiveStaffSelfEditIdx } from "../core/staff-self-edit.js";
import { recordCloudMonthSize } from "../print-export-storage/00-export-core-helpers.js";
import { hasSingleDayMeaningfulData } from "../print-export-storage/07-folder-sync-portable.js";
import { DEFAULT_STAFF } from "../pure/app-constants.js";
import { CLOUD_CLIENT_ID } from "../pure/app-keys.js";
import { isValidDayKey, isValidMonthKey } from "../pure/data-sanitize.js";
import { vnDateParts } from "../pure/format-vn.js";
import { extractDayForCloud, extractMonthMetaForCloud } from "../pure/sync-core.js";
import { cloudForceOverwriteKeys, cloudLastSyncedMap, cloudRemoteDaySharedCache, cloudRemoteDayStaffCache, cloudSoftForceKeys, cloudUser, fbDb, setCloudLastSyncTimeStr, setCloudReadDenied } from "../state/cloud-sync.js";
import { currentMonth, currentTab, currentYear, db } from "../state/core.js";
import { managerPreviewStaffMode } from "../state/undo-auth-admin.js";
import { clearPendingDirtyMetaMonth, getCloudNowMs, getCloudServerTimestamp, readPendingPruneMonths, readPendingResetMonths } from "./01-cloud-config-core.js";
import { deleteRecentlyResetMetaBase, hasMonthCustomMeta } from "./01-has-month-custom-meta.js";
import { buildCloudSecurityPayloadObj, buildCloudSecurityPublicPayloadObj } from "./02-firebase-sdk-session.js";
import { buildCloudDayNode, getMetaPseudoBase, setMetaPseudoBase } from "./03-conflict-backup.js";
import { persistCloudBaseMap } from "./03-persist-cloud-base-map.js";
import { stampManagerMergedTimestamps } from "./06-remote-apply-p2.js";
import { scrubLegacyMonthsForStaff, syncStaffProjectionsForMonthDays } from "./07-staff-projections.js";
import { updateCloudStatusUI } from "./15-update-cloud-status-ui.js";

export async function pushAllLocalToCloud() {
  if (managerPreviewStaffMode) return;
  if (!fbDb || !cloudUser) return;
  const cfg = getSavedCloudConfig();
  if (!cfg) return;
  const storeId = getCloudStoreId(cfg);
  const nowTs = getCloudNowMs();
  const srvTs = getCloudServerTimestamp();
  const who = cloudUser.email || "user";
  /** @type {Record<string, any>} */
  const updates = {};
  /** @type {Record<string, any>} */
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

/**
 * @param {string} storeId
 * @param {{ recentOnly?: boolean }} [opts]
 */
export async function readCloudStoreBranches(storeId, opts) {
  const recentOnly = !!(opts && opts.recentOnly);
  /** @type {Record<string, any>} */
  const out = { security: null, securityPublic: null, months: null, monthsDenied: false, anyCloudMonth: false };
  const isDenied = (/** @type {{ message?: string } | null} */ e) => /permission_denied/i.test(String(e && e.message ? e.message : e || ""));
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

    /** @type {Record<string, any>} */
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
        /** @type {Record<string, any>} */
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
      /** @type {FbQuery} */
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
    /** @type {FbQuery} */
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
