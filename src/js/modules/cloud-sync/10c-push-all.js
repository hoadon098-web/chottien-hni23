// V30.0: đẩy ghi đè toàn bộ dữ liệu máy này lên Cloud (tách từ 10-pull-auth.js và 10-pull-auth-p2.js, hai file đó nay chỉ còn phần tải về).
import { persistDbToLocalStorage } from "../core/01-core-dialogs-state-p2.js";
import { getMonthKey } from "../core/01-core-dialogs-state.js";
import { getCloudStoreId, getSavedCloudConfig } from "../core/cloud-config.js";
import { swallow } from "../core/diag.js";
import { isRealStaffAccount } from "../core/session-role.js";
import { uiAlert, uiPrompt } from "../core/ui-dialogs.js";
import { showQuickToast } from "../core/ui-toast.js";
import { buildFullSnapshot } from "../device-files/07-build-full-snapshot.js";
import { flushActiveInputBeforeAction } from "../core/active-input.js";
import { downloadBlobFile } from "../core/download-file.js";
import { hasSingleDayMeaningfulData } from "../pure/day-has-data.js";
import { CLOUD_CLIENT_ID } from "../pure/app-keys.js";
import { isValidMonthKey, isValidDayKey } from "../pure/data-sanitize.js";
import { vnDateParts } from "../pure/format-vn.js";
import { extractDayForCloud, extractMonthMetaForCloud } from "../pure/sync-core.js";
import { cloudForceOverwriteKeys, cloudLastSyncedMap, cloudLastSyncTimeStr, fbDb, setCloudLastSyncTimeStr, cloudSoftForceKeys } from "../state/cloud-sync.js";
import { cloudUser, managerPreviewStaffMode } from "../state/session.js";
import { db } from "../state/core.js";
import { auditLog } from "../core/audit-log.js";
import { blockIfNotRegion, blockIfStaffCloudAccount } from "../core/manager-guard.js";
import { setMetaPseudoBase, getMetaPseudoBase } from "../core/cloud-meta-base.js";
import { getCloudNowMs, getCloudServerTimestamp } from "../core/cloud-clock.js";
import { hasMonthCustomMeta, deleteRecentlyResetMetaBase } from "./01-has-month-custom-meta.js";
import { persistCloudBaseMap } from "./03-persist-cloud-base-map.js";
import { requireStaffPwForCloud } from "../core/cloud-action-pw.js";
import { setCloudModalMsg } from "./15-cloud-modal-ui.js";
import { updateCloudStatusUI } from "./15-update-cloud-status-ui.js";
import { forgetCloud, rememberCloud } from "../state/cloud-known.js";
import { DEFAULT_STAFF } from "../pure/app-constants.js";
import { clearPendingDirtyMetaMonth } from "./01-cloud-config-core.js";
import { buildCloudSecurityPayloadObj, buildCloudSecurityPublicPayloadObj } from "./02-firebase-sdk-session.js";
import { buildCloudDayNode } from "./03-conflict-backup.js";
import { stampManagerMergedTimestamps } from "./06-remote-apply-p2.js";
import { syncStaffProjectionsForMonthDays } from "./07-staff-projections.js";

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
  Object.entries(newBases).forEach(([k, v]) => { if (v === null) forgetCloud("base", [k]); else rememberCloud("base", [k], v); });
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
    forgetCloud("dayStaff", [pmk]);
    forgetCloud("dayShared", [pmk]);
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
