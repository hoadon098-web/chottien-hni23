import { persistDbToLocalStorage } from "../core/01-core-dialogs-state-p2.js";
import { getMonthKey } from "../core/01-core-dialogs-state.js";
import { getCloudStoreId, getSavedCloudConfig } from "../core/cloud-config.js";
import { swallow } from "../core/diag.js";
import { isRealStaffAccount } from "../core/session-role.js";
import { getActiveStaffSelfEditIdx } from "../core/staff-self-edit.js";
import { recordCloudMonthSize } from "../core/cloud-usage.js";
import { hasSingleDayMeaningfulData } from "../pure/day-has-data.js";
import { DEFAULT_STAFF } from "../pure/app-constants.js";
import { CLOUD_CLIENT_ID } from "../pure/app-keys.js";
import { isValidDayKey, isValidMonthKey } from "../pure/data-sanitize.js";
import { vnDateParts } from "../pure/format-vn.js";
import { extractDayForCloud, extractMonthMetaForCloud } from "../pure/sync-core.js";
import { cloudForceOverwriteKeys, cloudLastSyncedMap, cloudRemoteDaySharedCache, cloudRemoteDayStaffCache, cloudSoftForceKeys, fbDb, setCloudLastSyncTimeStr, needDb } from "../state/cloud-sync.js";
import { cloudUser, managerPreviewStaffMode, needUser, setCloudReadDenied } from "../state/session.js";
import { currentMonth, currentTab, currentYear, db } from "../state/core.js";
import { clearPendingDirtyMetaMonth } from "./01-cloud-config-core.js";
import { readPendingPruneMonths, readPendingResetMonths } from "../core/cloud-pending.js";
import { getMetaPseudoBase, setMetaPseudoBase } from "../core/cloud-meta-base.js";
import { getCloudNowMs, getCloudServerTimestamp } from "../core/cloud-clock.js";
import { deleteRecentlyResetMetaBase, hasMonthCustomMeta } from "./01-has-month-custom-meta.js";
import { buildCloudSecurityPayloadObj, buildCloudSecurityPublicPayloadObj } from "./02-firebase-sdk-session.js";
import { buildCloudDayNode } from "./03-conflict-backup.js";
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
  /** @type {Record<string, unknown>} */
  const updates = {};
  /** @type {Record<string, { metaObj: ReturnType<typeof extractMonthMetaForCloud> | null, days: Record<string, HniDay>, deletedDks: string[] }>} */
  const projByMonth = {};
  // V27.3: mốc đồng bộ mới chỉ ghi khi Cloud đã nhận. Trước đây ghi trước, mất mạng giữa chừng thì máy tưởng đã gửi xong.
  /** @type {Record<string, string | null>} */
  const newBases = {};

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
            newBases[dKey] = null;
          }
          return;
        }
        monthHasRealDays = true;
        stampManagerMergedTimestamps(dClean, null, nowTs, true, mk, dk);
        const dStr = JSON.stringify(dClean);
        updates[`months/${mk}/days/${dk}`] = buildCloudDayNode(dStr, srvTs, who);
        projByMonth[mk].days[String(dk)] = dClean;
        newBases[dKey] = dStr;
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
      newBases[`${mk}/meta`] = metaStr;
    }
  });

  if (!isRealStaffAccount()) {
    const secStr = JSON.stringify(buildCloudSecurityPayloadObj());
    updates["security"] = { payload: secStr, updatedAt: srvTs, updatedBy: who, clientId: CLOUD_CLIENT_ID };
    newBases["security"] = secStr;
    const secPubStr = JSON.stringify(buildCloudSecurityPublicPayloadObj());
    updates["securityPublic"] = { payload: secPubStr, updatedAt: srvTs, updatedBy: who, clientId: CLOUD_CLIENT_ID };
    newBases["securityPublic"] = secPubStr;
  }

  await fbDb.ref(`stores/${storeId}`).update(updates);
  Object.entries(newBases).forEach(([k, v]) => { if (v === null) delete cloudLastSyncedMap[k]; else cloudLastSyncedMap[k] = v; });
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
      if (getMetaPseudoBase(pmk)) setMetaPseudoBase(pmk, null);
    }
    if (cloudRemoteDayStaffCache[pmk]) delete cloudRemoteDayStaffCache[pmk];
    if (cloudRemoteDaySharedCache[pmk]) delete cloudRemoteDaySharedCache[pmk];
  });
  persistDbToLocalStorage();
  if (!isRealStaffAccount()) {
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

/** @param {{ message?: string } | null} e */
const isDeniedErr = (e) => /permission_denied/i.test(String(e && e.message ? e.message : e || ""));

/**
 * Đọc 1 nhánh; bị Rules chặn thì trả null và gọi onDenied, lỗi khác (mạng) thì ném ra.
 * @param {string} pathStr
 * @param {() => void} [onDenied]
 */
async function readBranchOrNull(pathStr, onDenied) {
  try { return (await needDb().ref(pathStr).once("value")).val(); } catch (e) {
    if (!isDeniedErr(e)) throw e;
    if (onDenied) onDenied();
    return null;
  }
}

// Bản chiếu 1 tháng cho Nhân viên. V22.5: đọc các nhánh / các ngày CÙNG LÚC (trước đây lần lượt từng ngày, ~80 lượt nối đuôi nhau).
/**
 * @param {string} storeId
 * @param {string} mk
 * @param {number} nowMs
 * @param {() => void} onDenied
 */
async function readStaffMonthProjection(storeId, mk, nowMs, onDenied) {
  const base = `stores/${storeId}/months/${mk}`;
  const [metaStaff, dayPublic, dayShared] = await Promise.all([
    readBranchOrNull(`${base}/metaStaff`, onDenied),
    readBranchOrNull(`${base}/dayPublic`, onDenied),
    readBranchOrNull(`${base}/dayShared`)
  ]);
  if (!metaStaff && !dayPublic && !dayShared) return null;
  /** @type {Record<string, any>} */
  const mProj = { __v101Projection: true, metaStaff, dayPublic: dayPublic || {}, dayShared: dayShared || {}, daySlots: {}, dayStaff: {} };
  const mySlot = getActiveStaffSelfEditIdx(mk);
  if (mySlot < 0) return mProj;
  const vpToday = vnDateParts(nowMs);
  const dks = new Set(Object.keys(dayShared || {}).filter(isValidDayKey));
  const curOpenDay = (mk === getMonthKey() && currentTab && currentTab.startsWith("day-")) ? Number(currentTab.replace("day-", "")) : 0;
  if (curOpenDay >= 1 && curOpenDay <= 31) dks.add(String(curOpenDay));
  if (mk === vpToday.mk) dks.add(String(vpToday.day));
  const vpYest = vnDateParts(nowMs - 86400000);
  if (mk === vpToday.mk && vpYest.mk === mk) dks.add(String(vpYest.day));
  const openDks = Array.from(dks).filter(dk => !(dayPublic && dayPublic[dk] && dayPublic[dk].locked));
  await Promise.all([
    (async () => {
      try {
        const slotMonthMap = (await needDb().ref(`${base}/daySlots/${mySlot}`).once("value")).val();
        if (slotMonthMap && typeof slotMonthMap === "object") mProj.daySlots[String(mySlot)] = slotMonthMap;
      } catch (e) { swallow(e, "10-pull-auth:186"); }
    })(),
    ...openDks.map(async dk => {
      try {
        const sNode = (await needDb().ref(`${base}/dayStaff/${dk}/${mySlot}`).once("value")).val();
        if (sNode && typeof sNode.payload === "string") mProj.dayStaff[dk] = { [String(mySlot)]: sNode };
      } catch (e) { swallow(e, "10-pull-auth:203"); }
    })
  ]);
  return mProj;
}

// 1 tháng cho Quản lý / Admin: chỉ 4 nhánh app dùng (bỏ dayPublic / daySlots là bản chiếu cho NV, chiếm ~40% dung lượng).
/**
 * @param {string} storeId
 * @param {string} mk
 */
async function readManagerMonth(storeId, mk) {
  const names = ["meta", "days", "dayStaff", "dayShared"];
  const vals = await Promise.all(names.map(async n => (await needDb().ref(`stores/${storeId}/months/${mk}/${n}`).once("value")).val()));
  /** @type {Record<string, unknown>} */
  const out = {};
  names.forEach((n, i) => { if (vals[i]) out[n] = vals[i]; });
  return Object.keys(out).length ? out : null;
}

/** Tháng đang chờ nén / chờ xóa trên máy này: phải có bản Cloud trước khi đẩy tiếp. */
function pendingPruneOrResetMonths() {
  return Array.from(new Set([...readPendingPruneMonths(), ...readPendingResetMonths()])).filter(isValidMonthKey);
}

// V22.5: chỉ đọc đúng các tháng cần (tháng hiện tại lúc mở app, hoặc 1 tháng người dùng vừa mở xem).
/**
 * @param {string} storeId
 * @param {string[]} monthKeys
 * @param {boolean} withSecurity
 */
export async function readCloudMonths(storeId, monthKeys, withSecurity) {
  const isStaff = isRealStaffAccount();
  const mks = Array.from(new Set(monthKeys)).filter(isValidMonthKey);
  const nowMs = getCloudNowMs();
  let denied = false;
  /** @param {string} mk */
  const readMonth = async (mk) => {
    if (isStaff) return readStaffMonthProjection(storeId, mk, nowMs, () => { denied = true; });
    try { return await readManagerMonth(storeId, mk); } catch (e) {
      if (!isDeniedErr(e)) throw e;
      denied = true;
      return null;
    }
  };
  const [security, securityPublic, ...vals] = await Promise.all([
    withSecurity && !isStaff ? readBranchOrNull(`stores/${storeId}/security`) : null,
    withSecurity ? readBranchOrNull(`stores/${storeId}/securityPublic`) : null,
    ...mks.map(readMonth)
  ]);
  /** @type {Record<string, { meta?: unknown, metaStaff?: unknown }>} */
  const months = {};
  mks.forEach((mk, i) => { if (vals[i]) months[mk] = vals[i]; });
  return { security, securityPublic, months, queriedMonths: mks, monthsDenied: denied, anyCloudMonth: Object.keys(months).length > 0 };
}

// Lần tải đầu của phiên: chỉ tháng hiện tại (+ tháng đang chờ nén / xóa). Cloud chưa có tháng này (đầu tháng mới, kho mới)
// hoặc bị từ chối quyền thì đọc 3 tháng gần nhất như trước, để chép nhân sự tháng trước và kiểm tra quyền cho đúng.
/**
 * @param {string} storeId
 */
export async function readCloudBootBranches(storeId) {
  const mk = getMonthKey();
  const isStaff = isRealStaffAccount();
  const mks = [mk, ...(isStaff ? [vnDateParts(getCloudNowMs()).mk] : pendingPruneOrResetMonths())];
  const out = await readCloudMonths(storeId, mks, true);
  const cur = out.months[mk];
  if (out.monthsDenied || !cur || !(cur.meta || cur.metaStaff)) return readCloudStoreBranches(storeId, { recentOnly: true });
  setCloudReadDenied(false);
  return out;
}

/**
 * @param {string} storeId
 * @param {{ recentOnly?: boolean }} [opts]
 */
export async function readCloudStoreBranches(storeId, opts) {
  const recentOnly = !!(opts && opts.recentOnly);
  /** @type {Record<string, any>} */
  const out = { security: null, securityPublic: null, months: null, monthsDenied: false, anyCloudMonth: false };
  const isDenied = isDeniedErr;
  [out.security, out.securityPublic] = await Promise.all([
    isRealStaffAccount() ? null : readBranchOrNull(`stores/${storeId}/security`),
    readBranchOrNull(`stores/${storeId}/securityPublic`)
  ]);

  if (isRealStaffAccount()) {
    const mkSet = new Set();
    const span = recentOnly ? 3 : 12;
    for (let back = 0; back < span; back++) {
      let y = currentYear, mo = currentMonth - back;
      while (mo < 1) { mo += 12; y--; }
      mkSet.add(`${y}-${String(mo).padStart(2, "0")}`);
    }
    const nowMs = getCloudNowMs();
    mkSet.add(vnDateParts(nowMs).mk);
    if (isValidMonthKey(getMonthKey())) mkSet.add(getMonthKey());

    /** @type {Record<string, unknown>} */
    const projMonths = {};
    let projPermDeniedCount = 0;
    const mks = Array.from(mkSet).filter(isValidMonthKey).sort();
    const projs = await Promise.all(mks.map(mk => readStaffMonthProjection(storeId, mk, nowMs, () => { projPermDeniedCount++; })));
    mks.forEach((mk, i) => { if (projs[i]) projMonths[mk] = projs[i]; });
    const anyProjFound = Object.keys(projMonths).length > 0;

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
      let q = needDb().ref(`stores/${storeId}/months`);
      let startMk = "";
      if (recentOnly) {
        let y = currentYear, mo = currentMonth - 2;
        while (mo < 1) { mo += 12; y--; }
        startMk = `${y}-${String(mo).padStart(2, "0")}`;
        q = q.orderByKey().startAt(startMk);
      }
      const rawLegacy = (await q.once("value")).val();
      out.months = scrubLegacyMonthsForStaff(rawLegacy);
      out.queriedMonths = mks;
      out.minQueriedMk = startMk;
      out.anyCloudMonth = !!(out.months && typeof out.months === "object" && Object.keys(out.months).length);
      out.monthsDenied = false;
    } catch (legErr) {
      if (!isDenied(legErr)) throw legErr;
      // Under V10.1 rules, staff reading /months gets permission_denied when metaStaff is empty! Check role directly:
      let verifiedRole = null;
      try {
        const rv = String((await needDb().ref(`stores/${storeId}/roles/${needUser().uid}`).once("value")).val() || "").trim().toLowerCase();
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
    let q = needDb().ref(`stores/${storeId}/months`);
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
        ...readPendingPruneMonths(),
        ...readPendingResetMonths()
      ])).filter(mk => isValidMonthKey(mk) && (!startMk || mk < startMk));
      for (const emk of extraMks) {
        try {
          const ev = (await needDb().ref(`stores/${storeId}/months/${emk}`).once("value")).val();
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
      const lastSnap = await needDb().ref(`stores/${storeId}/months`).orderByKey().limitToLast(1).once("value");
      out.anyCloudMonth = !!lastSnap.val();
    }
  } catch (e) {
    if (!isDenied(e)) throw e;
    out.monthsDenied = true;
  }
  setCloudReadDenied(out.monthsDenied);
  return out;
}
