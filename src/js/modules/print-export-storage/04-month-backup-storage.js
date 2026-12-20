import { CLOUD_CLIENT_ID, CLOUD_WARN_RATIO, PRUNE_KEEP_RECENT_MONTHS } from "../pure/app-keys.js";
import { applyCloudProfileFromText } from "../cloud-sync/04-cloud-profile-file.js";
import { applyFullSnapshot, buildFullSnapshot, downloadBlobFile, flushActiveInputBeforeAction, hasMeaningfulData, hasSingleDayMeaningfulData, markLocalUpdatedAndSync, syncLocalDiskOnly } from "./07-folder-sync-portable.js";
import { applyRemoteMonthObject } from "../cloud-sync/08-staff-active-slot.js";
import { buildCompactDbForStorage, getAppVersion, getMonthKey, invalidatePerfCaches, persistDbToLocalStorage, sanitizeAndValidateDb, saveDB } from "../core/01-core-dialogs-state.js";
import { ensureMonth } from "../core/02-month-day-calc.js";
import { auditLog } from "../undo-auth-admin/04-late-submits-audit-backup.js";
import { blockIfNotRegion, isRealStaffAccount, isRegionManager, isStaffCloudAccount } from "../undo-auth-admin/06-staff-code-unlock.js";
import { blockIfStaffCloudAccount } from "../undo-auth-admin/07-act-as-staff.js";
import { displayLoginName } from "../undo-auth-admin/02-roles-login-session.js";
import { pushUndoState } from "../undo-auth-admin/01-undo-redo.js";
import { resetMonthMode, setResetMonthMode } from "../state/print-export-storage.js";
import { autoSwitchToRestoredMonthIfNeeded } from "./03-export-excel-json.js";
import { escXml, showQuickToast } from "../core/ui-toast.js";
import { fmtBytesVN, getCloudUsageEstimate, getMonthBackupLog, isAutoPruneOldMonthsEnabled, isMonthBackedUp, markMonthBackedUp, monthAgeInMonths, monthHasLocalData, recordCloudMonthSize, refreshCloudMonthKeys, renderMonthBackupBanner } from "./00-export-core-helpers.js";
import { buildCloudDayNode, loadPersistedCloudBaseMap, materializeCloudBaseForDirty, persistCloudBaseMap, setMetaPseudoBase } from "../cloud-sync/03-conflict-backup.js";
import { openCloudSyncModal, requireStaffPwForCloud } from "../cloud-sync/15-cloud-modal-ui.js";
import { buildMonthClearUpdates, extractDayForCloud, extractMonthMetaForCloud, stripDayHeavyDetails } from "../pure/sync-core.js";
import { cancelScheduledCloudPush, scheduleCloudDirtySync } from "../cloud-sync/11-push-dirty.js";
import { checkPwRateLimit, getAuthConfig, lockAppNow, recordPwFail, resetPwFail, updateAuthButtons } from "./05-file-password.js";
import { clearCloudMonthStateLocal, clearPendingMonthPruneForCloud, clearPendingMonthResetForCloud, getCloudNowMs, getCloudServerTimestamp, markAllMonthsForceOverwriteForCloud, markMonthForceOverwriteForCloud, markMonthPrunePendingForCloud, markMonthRecentlyReset, markMonthResetPendingForCloud, readPendingResetMonths } from "../cloud-sync/01-cloud-config-core.js";
import { cloudBaseMapLoadedOnce, cloudConnected, cloudForceOverwriteKeys, cloudLastSyncedMap, cloudRemoteDaySharedCache, cloudRemoteDayStaffCache, cloudUser, fbAuth, fbDb } from "../state/cloud-sync.js";
import { cloudPendingDirtyKeys, currentMonth, currentYear, db } from "../state/core.js";
import { getCloudStoreId, getSavedCloudConfig } from "../cloud-sync/02-firebase-sdk-session.js";
import { getStaffAuthConfig, verifyStaffPasswordHash } from "./06-staff-password.js";
import { isValidDayKey, isValidMonthKey } from "../pure/data-sanitize.js";
import { vnDateParts } from "../pure/format-vn.js";
import { managerPreviewStaffMode } from "../state/undo-auth-admin.js";
import { stampManagerMergedTimestamps, withCloudApplyingRemote } from "../cloud-sync/06-remote-apply.js";
import { syncStaffProjectionsForMonthDays } from "../cloud-sync/07-staff-projections.js";
import { renderApp, renderTabs } from "../render-views/02-render-views.js";
import { attachCloudRealtimeListeners } from "../cloud-sync/09-realtime-listeners.js";
import { setHtml } from "../core/safe-html.js";
import { uiAlert, uiConfirm, uiPrompt } from "../core/ui-dialogs.js";
import { swallow } from "../core/diag.js";

// ==================== V5.5.2 + V10.0: SAO LƯU THEO THÁNG • CẢNH BÁO DUNG LƯỢNG • DỌN THÁNG CŨ (>3 THÁNG) ====================

export function estimateDayHeavyBytes(d) {
  if (!d || typeof d !== "object") return 0;
  let bytes = 0;
  try {
    if (d.sharedReports && Object.keys(d.sharedReports).length) bytes += JSON.stringify(d.sharedReports).length;
    if (d.ckDvReport && Array.isArray(d.ckDvReport.items) && d.ckDvReport.items.length) bytes += JSON.stringify(d.ckDvReport.items).length;
    if (d.ckDvReport && Array.isArray(d.ckDvReport.excludedItems) && d.ckDvReport.excludedItems.length) bytes += JSON.stringify(d.ckDvReport.excludedItems).length;
    if (Array.isArray(d.cardPool) && d.cardPool.length) bytes += JSON.stringify(d.cardPool).length;
    if (d.hd098) bytes += JSON.stringify(d.hd098).length;
    if (d.calcLog && Object.keys(d.calcLog).length) bytes += JSON.stringify(d.calcLog).length;
    if (Array.isArray(d.dayLog) && d.dayLog.length) bytes += JSON.stringify(d.dayLog).length;
  } catch (e) { swallow(e, "04-month-backup-storage:48"); }
  return bytes;
}

export function estimateMonthHeavyBytes(m) {
  if (!m || typeof m !== "object" || !m.days || typeof m.days !== "object") return 0;
  let sum = 0;
  Object.keys(m.days).forEach(dk => { sum += estimateDayHeavyBytes(m.days[dk]); });
  return sum;
}

export function pruneDayHeavyDetails(dayRaw) {
  return stripDayHeavyDetails(dayRaw);
}

export async function downloadMonthBackupDirect(mk) {
  flushActiveInputBeforeAction();
  let fromCloud = false;
  if (fbDb && cloudUser && !isRealStaffAccount()) {
    try {
      const cfg = getSavedCloudConfig();
      const val = (await fbDb.ref(`stores/${getCloudStoreId(cfg)}/months/${mk}`).once("value")).val();
      recordCloudMonthSize(mk, val);
      if (val) {
        const res = withCloudApplyingRemote(() => applyRemoteMonthObject(mk, val));
        persistDbToLocalStorage();
        try { persistCloudBaseMap(); } catch (e) { swallow(e, "04-month-backup-storage:74"); }
        if (res && res.needsPushBack) {
          if (Array.isArray(res.pushBackKeys) && res.pushBackKeys.length) {
            res.pushBackKeys.forEach(pk => cloudPendingDirtyKeys.add(pk));
          } else {
            cloudPendingDirtyKeys.add("__ALL__");
          }
          scheduleCloudDirtySync();
        }
        fromCloud = true;
      }
    } catch (err) {
      console.warn("Không tải được tháng từ Cloud, dùng dữ liệu trên máy:", err);
    }
  }
  if (!monthHasLocalData(mk)) {
    return { ok: false, empty: true };
  }
  const compact = buildCompactDbForStorage({ [mk]: db[mk] });
  const snap = {
    __hni23_snapshot: true,
    __hni23_month_backup: mk,
    version: getAppVersion(),
    savedAt: Date.now(),
    db: compact
  };
  const vn = vnDateParts(getCloudNowMs());
  const stamp = `${vn.year}${String(vn.month).padStart(2, "0")}${String(vn.day).padStart(2, "0")}_${String(vn.h).padStart(2, "0")}${String(vn.m).padStart(2, "0")}`;
  const fileName = `Sao_Luu_Thang_HNI23_${mk}_${stamp}.json`;
  downloadBlobFile(JSON.stringify(snap, null, 2), fileName, "application/json;charset=utf-8");
  markMonthBackedUp(mk);
  renderMonthBackupBanner();
  if (document.getElementById("monthBackupModal")?.classList.contains("open")) renderMonthBackupModalBody();
  return { ok: true, fileName, fromCloud };
}

// Tải file sao lưu CHỈ 1 tháng (lấy bản mới nhất từ Cloud nếu đang đăng nhập)
export function downloadMonthBackup(mk) {
  if (!isValidMonthKey(mk)) return;
  if (blockIfStaffCloudAccount("Tải file sao lưu theo tháng (.json)")) return;
  requireStaffPwForCloud(`Tải sao lưu tháng ${mk.split("-")[1]}/${mk.split("-")[0]} (.json)`, async () => {
    const res = await downloadMonthBackupDirect(mk);
    if (!res || !res.ok) {
      uiAlert(`Tháng ${mk.split("-")[1]}/${mk.split("-")[0]} chưa có dữ liệu để sao lưu.`);
      return;
    }
    showQuickToast(`💾 Đã tải ${res.fileName}${res.fromCloud ? " (bản mới nhất từ Cloud)" : ""} — hãy cất file vào thư mục sao lưu an toàn`);
  }, { alwaysPrompt: true });
}

export async function pruneOldMonthData(mk, opts) {
  const silent = !!(opts && opts.silent);
  const autoDownloadIfNeeded = !(opts && opts.autoDownloadIfNeeded === false);
  if (!isValidMonthKey(mk) || isRealStaffAccount() || managerPreviewStaffMode) return { ok: false, skipped: "forbidden" };
  if (monthAgeInMonths(mk) < PRUNE_KEEP_RECENT_MONTHS) return { ok: false, skipped: "too_recent" };

  if (fbDb && cloudUser) {
    try {
      const cfg = getSavedCloudConfig();
      const val = (await fbDb.ref(`stores/${getCloudStoreId(cfg)}/months/${mk}`).once("value")).val();
      if (val) {
        recordCloudMonthSize(mk, val);
        withCloudApplyingRemote(() => applyRemoteMonthObject(mk, val));
      }
    } catch (err) {
      if (!silent) console.warn("pruneOldMonthData pull error:", err);
    }
  }

  if (!db || !db[mk] || !monthHasLocalData(mk)) return { ok: false, skipped: "empty" };
  const backed = isMonthBackedUp(mk);
  if (!backed) {
    if (silent || !autoDownloadIfNeeded) return { ok: false, skipped: "not_backed_up" };
    await downloadMonthBackupDirect(mk);
  }

  let savedBytes = 0;
  let prunedDays = 0;
  const m = db[mk];
  const willPushCloud = !!(fbDb && cloudUser && !isRealStaffAccount());
  const prevPrunedAt = Number(m.prunedAt) || 0;
  if (!willPushCloud && !cloudBaseMapLoadedOnce && Object.keys(cloudLastSyncedMap || {}).length === 0 && typeof loadPersistedCloudBaseMap === "function") {
    loadPersistedCloudBaseMap();
  }
  // Bản ngày TRƯỚC khi nén (dạng Cloud) — làm mốc gộp 3 chiều dự phòng nếu ghi Cloud lỗi mà ngày chưa có mốc đồng bộ.
  const prePruneDayStr = {};
  if (m.days && typeof m.days === "object") {
    Object.keys(m.days).forEach(dk => {
      if (!m.days[dk]) return;
      if (willPushCloud && isValidDayKey(dk)) prePruneDayStr[dk] = JSON.stringify(extractDayForCloud(m.days[dk]));
      const pr = pruneDayHeavyDetails(m.days[dk]);
      if (pr.savedBytes > 0) {
        m.days[dk] = pr.day;
        savedBytes += pr.savedBytes;
        prunedDays++;
      }
    });
  }
  const nowTs = (typeof getCloudNowMs === "function") ? getCloudNowMs() : Date.now();
  const srvTs = (typeof getCloudServerTimestamp === "function") ? getCloudServerTimestamp() : nowTs;
  m.prunedAt = nowTs;
  invalidatePerfCaches();
  if (!willPushCloud) {
    const materialized = (typeof materializeCloudBaseForDirty === "function") ? materializeCloudBaseForDirty(mk) : false;
    if (!materialized && typeof persistCloudBaseMap === "function" && Object.keys(cloudLastSyncedMap || {}).some(k => k.startsWith(`${mk}/`))) {
      try { persistCloudBaseMap(); } catch (e) { swallow(e, "04-month-backup-storage:179"); }
    }
  }
  persistDbToLocalStorage();
  syncLocalDiskOnly();

  if (willPushCloud) {
    const metaKey = `${mk}/meta`;
    // Mốc đồng bộ TRƯỚC khi nén: nếu ghi Cloud lỗi phải trả lại đúng mốc này (không xóa trắng) để lượt gửi lại gộp 3 chiều đúng.
    const prevMetaBase = cloudLastSyncedMap[metaKey];
    const prevDayBases = {};
    Object.keys(prePruneDayStr).forEach(dk => { prevDayBases[dk] = cloudLastSyncedMap[`${mk}/day/${dk}`]; });
    let cloudUpdateCommitted = false;
    try {
      const cfg = getSavedCloudConfig();
      const storeId = getCloudStoreId(cfg);
      const who = cloudUser.email || "manager";
      const updates = {};
      const metaObj = extractMonthMetaForCloud(m);
      const metaStr = JSON.stringify(metaObj);
      updates[`months/${mk}/meta`] = { payload: metaStr, updatedAt: srvTs, updatedBy: who, clientId: CLOUD_CLIENT_ID };
      cloudLastSyncedMap[metaKey] = metaStr;
      const projDayMap = {};
      const deletedDks = [];
      if (m.days && typeof m.days === "object") {
        Object.keys(m.days).forEach(dk => {
          if (!isValidDayKey(dk) || !m.days[dk]) return;
          const dClean = extractDayForCloud(m.days[dk]);
          if (!hasSingleDayMeaningfulData(dClean)) {
            deletedDks.push(dk);
            updates[`months/${mk}/days/${dk}`] = null;
            delete cloudLastSyncedMap[`${mk}/day/${dk}`];
            cloudForceOverwriteKeys.delete(`${mk}/day/${dk}`);
            return;
          }
          stampManagerMergedTimestamps(dClean, null, nowTs, true, mk, dk);
          const dStr = JSON.stringify(dClean);
          updates[`months/${mk}/days/${dk}`] = buildCloudDayNode(dStr, srvTs, who);
          cloudLastSyncedMap[`${mk}/day/${dk}`] = dStr;
          projDayMap[dk] = dClean;
        });
      }
      updates[`months/${mk}/dayStaff`] = null;
      updates[`months/${mk}/dayShared`] = null;
      await fbDb.ref(`stores/${storeId}`).update(updates);
      cloudUpdateCommitted = true;
      clearPendingMonthPruneForCloud(mk);
      // Cloud đã nhận bản có mốc slotMergedAt/sharedMergedAt mới -> chép mốc về ngày trên máy để bản máy khớp mốc đồng bộ
      // (nếu không, lượt quét đầy đủ kế tiếp thấy lệch và đánh dấu bẩn oan các ngày vừa nén).
      Object.keys(projDayMap).forEach(dk => {
        const local = m.days[dk];
        if (!local || typeof local !== "object") return;
        local.slotMergedAt = { ...(projDayMap[dk].slotMergedAt || {}) };
        local.sharedMergedAt = projDayMap[dk].sharedMergedAt;
      });
      persistDbToLocalStorage();
      if (typeof syncStaffProjectionsForMonthDays === "function") {
        await syncStaffProjectionsForMonthDays(storeId, mk, metaObj, projDayMap, deletedDks.length ? deletedDks : null, who);
      }
      if (cloudRemoteDayStaffCache[mk]) delete cloudRemoteDayStaffCache[mk];
      if (cloudRemoteDaySharedCache[mk]) delete cloudRemoteDaySharedCache[mk];
      const newVal = (await fbDb.ref(`stores/${storeId}/months/${mk}`).once("value")).val();
      recordCloudMonthSize(mk, newVal);
      persistCloudBaseMap();
      try { auditLog("Nén gọn tháng cũ", `${mk} • giảm ${fmtBytesVN(savedBytes)} (${prunedDays} ngày)`); } catch (e) { swallow(e, "04-month-backup-storage:243"); }
    } catch (err) {
      console.warn("pruneOldMonthData cloud update:", err);
      if (cloudUpdateCommitted) {
        // Bản nén đã lên Cloud; chỉ bước phụ (chiếu NV / đo dung lượng) lỗi -> giữ mốc đồng bộ mới.
        try { persistCloudBaseMap(); } catch (e) { swallow(e, "04-month-backup-storage:248"); }
      } else {
        // KHÔNG ghi đè cưỡng bức cả tháng khi lỗi mạng (lúc có mạng lại có thể đè số máy khác vừa sửa / ngày đã khóa).
        // Trả lại mốc đồng bộ TRƯỚC khi nén (ngày chưa có mốc thì lấy bản máy trước khi nén) rồi gửi lại theo đường gộp 3 chiều:
        // phần báo cáo thô bị xóa là thay đổi của máy này nên được áp lên Cloud, không bị bản Cloud cũ hồi sinh;
        // ngày trở thành rỗng vẫn còn mốc nên được xóa trên Cloud thay vì bị bỏ qua.
        if (typeof prevMetaBase === "string") cloudLastSyncedMap[metaKey] = prevMetaBase;
        else delete cloudLastSyncedMap[metaKey];
        cloudPendingDirtyKeys.add(metaKey);
        Object.keys(prePruneDayStr).forEach(dk => {
          const dKey = `${mk}/day/${dk}`;
          cloudLastSyncedMap[dKey] = typeof prevDayBases[dk] === "string" ? prevDayBases[dk] : prePruneDayStr[dk];
          cloudPendingDirtyKeys.add(dKey);
        });
        // Chưa nén xong trên Cloud (dayStaff / dayShared cũ còn đó) -> bỏ dấu "đã nén" & ghi nhớ dọn nốt khi đồng bộ lại.
        m.prunedAt = prevPrunedAt;
        markMonthPrunePendingForCloud(mk);
        persistDbToLocalStorage();
        try { persistCloudBaseMap(); } catch (e) { swallow(e, "04-month-backup-storage:266"); }
        if (!silent) showQuickToast("⚠️ Nén gọn trên Cloud chưa xong (lỗi mạng) — máy sẽ tự gửi lại khi có mạng, không ghi đè số máy khác.");
        scheduleCloudDirtySync();
      }
    }
  }
  renderMonthBackupBanner();
  if (document.getElementById("monthBackupModal")?.classList.contains("open")) renderMonthBackupModalBody();
  return { ok: true, mk, savedBytes, prunedDays };
}

export function pruneSingleOldMonthUI(mk) {
  if (!isValidMonthKey(mk)) return;
  if (blockIfStaffCloudAccount("Nén gọn báo cáo thô tháng cũ")) return;
  const [y, mo] = mk.split("-");
  requireStaffPwForCloud(`Nén gọn báo cáo thô tháng ${mo}/${y}`, async () => {
    const backed = isMonthBackedUp(mk);
    const msg = `Nén gọn báo cáo thô của tháng ${mo}/${y}?\n\n• Giữ NGUYÊN 100% số tiền chốt, mệnh giá, ghi chú, xác nhận & trạng thái khóa sổ.\n• Xóa chi tiết file báo cáo thô (ERP/BCCS2/Thẻ, danh sách giao dịch CK DV, nhật ký tính nhanh) để giảm dung lượng Firebase.${backed ? "" : "\n• Tháng này chưa tải sao lưu: app sẽ TỰ ĐỘNG tải file .json về máy trước khi nén!"}`;
    if (!(await uiConfirm(msg))) return;
    const res = await pruneOldMonthData(mk, { autoDownloadIfNeeded: true, silent: false });
    if (res && res.ok) {
      showQuickToast(`🧹 Đã nén gọn tháng ${mo}/${y} — tiết kiệm ${fmtBytesVN(res.savedBytes)}`);
    } else {
      showQuickToast("⚠️ Không có dữ liệu hoặc chưa đủ 3 tháng tuổi để nén.");
    }
  }, { alwaysPrompt: true });
}

export function pruneAllOldMonthsUI() {
  if (blockIfStaffCloudAccount("Nén gọn tất cả tháng cũ")) return;
  requireStaffPwForCloud("Nén gọn toàn bộ tháng cũ (>3 tháng)", async () => {
    const est = getCloudUsageEstimate();
    const targets = est.oldMonths.filter(k => !(db && db[k] && Number(db[k].prunedAt) > 0));
    if (!targets.length) {
      showQuickToast("ℹ️ Tất cả các tháng cũ (>3 tháng) đã được nén gọn.");
      return;
    }
    if (!(await uiConfirm(`Nén gọn ${targets.length} tháng cũ (>3 tháng): ${targets.map(k => k.slice(5) + "/" + k.slice(0, 4)).join(", ")}?\n\n• Số liệu chốt tiền & mệnh giá giữ nguyên 100%.\n• Tháng nào chưa sao lưu .json sẽ được tự động tải về máy trước khi nén.`))) return;
    let totalSaved = 0;
    let okCount = 0;
    for (const mk of targets) {
      const r = await pruneOldMonthData(mk, { autoDownloadIfNeeded: true, silent: false });
      if (r && r.ok) { okCount++; totalSaved += (r.savedBytes || 0); }
    }
    showQuickToast(okCount ? `🧹 Đã nén ${okCount} tháng cũ — tiết kiệm ${fmtBytesVN(totalSaved)}!` : "ℹ️ Không có thêm dữ liệu thừa cần nén.");
  }, { alwaysPrompt: true });
}

export function ensureMonthBackupModalEl() {
  let el = document.getElementById("monthBackupModal");
  if (el) return el;
  el = document.createElement("div");
  el.className = "modal-backdrop no-print";
  el.id = "monthBackupModal";
  el.addEventListener("click", e => { if (e.target === el) closeMonthBackupModal(); });
  setHtml(el, `
    <div class="modal" style="max-width:720px; max-height:90vh; overflow-y:auto;">
      <div style="display:flex; justify-content:space-between; align-items:center; gap:8px; margin-bottom:8px; padding-bottom:8px; border-bottom:1px solid var(--border);">
        <h3 style="margin:0; color:#1d4ed8;">🗓️ Sao lưu &amp; Dung lượng Firebase Cloud</h3>
        <button type="button" class="btn-white btn-sm" style="border:1px solid var(--border);" data-act-click="closeMonthBackupModal()">✕ Đóng</button>
      </div>
      <div id="monthBackupModalBody"></div>
    </div>`);
  document.body.appendChild(el);
  return el;
}
export function openMonthBackupModal() {
  if (blockIfStaffCloudAccount("Sao lưu dữ liệu theo tháng")) return;
  const el = ensureMonthBackupModalEl();
  renderMonthBackupModalBody();
  el.classList.add("open");
  refreshCloudMonthKeys().then(k => { if (k && el.classList.contains("open")) renderMonthBackupModalBody(); });
}
export function closeMonthBackupModal() {
  const el = document.getElementById("monthBackupModal");
  if (el) el.classList.remove("open");
}
export function renderMonthBackupModalBody() {
  const box = document.getElementById("monthBackupModalBody");
  if (!box) return;
  const est = getCloudUsageEstimate();
  const months = Array.from(new Set([...est.keys, ...Object.keys(db || {}).filter(k => isValidMonthKey(k) && monthHasLocalData(k))])).sort().reverse();
  months.forEach(k => isMonthBackedUp(k)); // gộp cờ đã sao lưu từ dữ liệu tháng (Cloud) vào nhật ký máy
  const log = getMonthBackupLog();
  const pct = Math.min(100, Math.round(est.ratio * 1000) / 10);
  const bkPct = Math.min(100, Math.round(est.backupRatio * 1000) / 10);
  const usageCls = est.ratio >= CLOUD_WARN_RATIO ? "is-danger" : (est.ratio >= 0.4 ? "is-warn" : "");
  const bkCls = est.backupRatio >= 0.85 ? "is-danger" : (est.backupWarn ? "is-warn" : "");
  const autoPruneChecked = isAutoPruneOldMonthsEnabled();
  const unprunedOldCnt = est.oldMonths.filter(k => !(db && db[k] && Number(db[k].prunedAt) > 0)).length;

  const cloudLine = (fbDb && cloudUser)
    ? `<div>☁️ Firebase RTDB (gói miễn phí 1 GB): đã dùng khoảng <strong>${fmtBytesVN(est.total)}</strong> (${pct.toString().replace(".", ",")}%) cho ${est.monthCount} tháng${est.measuredCount < est.monthCount ? ` — ước tính từ ${est.measuredCount} tháng đã đo` : ""}.</div>
       <div class="mbk-usage ${usageCls}"><div style="width:${Math.max(1, pct)}%"></div></div>
       <div style="margin-top:6px;">🗂️ Ngưỡng sao lưu Cloud hàng ngày (tối đa 9 MB): khoảng <strong>${fmtBytesVN(est.total)} / 9 MB</strong> (${bkPct.toString().replace(".", ",")}%).</div>
       <div class="mbk-usage ${bkCls}"><div style="width:${Math.max(1, bkPct)}%"></div></div>`
    : `<div>☁️ Chưa đăng nhập Cloud — chỉ sao lưu được dữ liệu đang có trên máy này.</div>`;

  setHtml(box, `
    <div style="font-size:13px; line-height:1.5; color:#334155;">
      ${cloudLine}
      <div style="display:flex; justify-content:space-between; align-items:center; flex-wrap:wrap; gap:8px; margin:8px 0; padding:8px 10px; background:#f8fafc; border:1px solid #e2e8f0; border-radius:8px;">
        <label style="display:inline-flex; align-items:center; gap:6px; cursor:pointer; font-weight:600; font-size:12.5px;">
          <input type="checkbox" ${autoPruneChecked ? "checked" : ""} data-act-change="setAutoPruneOldMonthsEnabled(this.checked)">
          <span>🤖 Tự động nén báo cáo thô các tháng cũ (&gt;3 tháng) ĐÃ sao lưu .json</span>
        </label>
        ${unprunedOldCnt ? `<button type="button" class="btn-amber btn-sm" data-act-click="pruneAllOldMonthsUI()">🧹 Nén ${unprunedOldCnt} tháng cũ (&gt;3 tháng)</button>` : ""}
      </div>
      <div style="color:#64748b; font-size:12px; margin-bottom:8px;">Nén gọn chỉ xóa dữ liệu file thô (ERP/BCCS2/Thẻ, danh sách giao dịch chi tiết); toàn bộ <strong>số tiền chốt, mệnh giá, công nợ, ghi chú &amp; khóa sổ giữ nguyên 100%</strong>.</div>
    </div>
    <table class="mbk-table">
      <thead><tr><th>Tháng</th><th class="num">Dung lượng</th><th>Sao lưu / Trạng thái</th><th></th></tr></thead>
      <tbody>
        ${months.length ? months.map(mk => {
          const [y, m] = mk.split("-");
          const sz = Number(est.sizes[mk]) > 0 ? fmtBytesVN(est.sizes[mk]) : (est.keys.includes(mk) ? "chưa đo" : "chỉ trên máy");
          const done = log[mk] ? new Date(log[mk]).toLocaleString("vi-VN", { timeZone: "Asia/Ho_Chi_Minh", hour: "2-digit", minute: "2-digit", day: "2-digit", month: "2-digit", year: "numeric" }) : `<span style="color:#b45309; font-weight:600;">Chưa tải</span>`;
          const isOld = monthAgeInMonths(mk) >= PRUNE_KEEP_RECENT_MONTHS;
          const isPruned = !!(db && db[mk] && Number(db[mk].prunedAt) > 0);
          const heavySz = (db && db[mk]) ? estimateMonthHeavyBytes(db[mk]) : 0;
          const pruneBadge = isPruned
            ? `<div style="font-size:11.5px; color:#15803d; font-weight:600;">✓ Đã nén gọn</div>`
            : (isOld ? `<div style="font-size:11.5px; color:#b45309;">${heavySz > 0 ? `Có thể giảm ~${fmtBytesVN(heavySz)}` : "Tháng cũ (>3 tháng)"}</div>` : "");
          const pruneAction = isOld ? ` <button type="button" class="btn-white btn-sm" data-act-click="pruneSingleOldMonthUI('${mk}')" title="Nén gọn báo cáo thô của tháng cũ">${isPruned ? "🧹 Nén lại" : "🧹 Nén gọn"}</button>` : "";
          return `<tr><td><strong>${m}/${y}</strong></td><td class="num">${sz}</td><td>${done}${pruneBadge}</td><td style="text-align:right; white-space:nowrap;"><button type="button" class="btn-blue btn-sm" data-act-click="downloadMonthBackup('${mk}')">⬇ Tải .json</button>${pruneAction}</td></tr>`;
        }).join("") : `<tr><td colspan="4" style="color:#64748b;">Chưa có tháng nào có dữ liệu.</td></tr>`}
      </tbody>
    </table>
    <div style="font-size:12px; color:#64748b; margin-top:8px;">Khôi phục: [🛠️ Tính năng → 📥 Khôi phục dữ liệu (.json)] → chọn file Sao_Luu_Thang_… — chỉ tháng trong file được thay, các tháng khác giữ nguyên.</div>
  `);
}

// khi đang dùng Cloud, khôi phục từ file = ghi đè CỨNG lên Cloud cho mọi máy (kể cả ngày đã khóa sổ)
// -> chỉ tài khoản Admin được làm. Máy không dùng Cloud thì chỉ thay dữ liệu trên máy nên vẫn cho phép.
export function blockCloudRestoreIfNotAdmin() {
  if (!(cloudUser && cloudUser.email)) return false;
  return blockIfNotRegion("Khôi phục dữ liệu từ file sao lưu (.json) khi đang bật Cloud — ghi đè số liệu (kể cả ngày đã khóa sổ) trên mọi máy");
}
export function openImportJsonModal() {
  if (blockIfStaffCloudAccount("Khôi phục dữ liệu từ file sao lưu (.json)")) return;
  if (blockCloudRestoreIfNotAdmin()) return;
  requireStaffPwForCloud("Khôi phục dữ liệu từ file sao lưu (.json)", () => {
    const logEl = document.getElementById("jsonModalLog");
    if (logEl) logEl.textContent = "";
    const dz = document.getElementById("jsonDropZone");
    if (dz) dz.classList.remove("is-dragover", "has-file");
    const modalEl = document.getElementById("importJsonModal");
    if (modalEl) {
      modalEl.dataset.openSeq = String((parseInt(modalEl.dataset.openSeq || "0", 10) || 0) + 1);
      modalEl.classList.add("open");
    }
  }, { alwaysPrompt: true });
}

export function closeImportJsonModal() {
  const modalEl = document.getElementById("importJsonModal");
  if (modalEl) {
    modalEl.classList.remove("open");
    modalEl.dataset.openSeq = String((parseInt(modalEl.dataset.openSeq || "0", 10) || 0) + 1);
  }
}

export function processJsonFileObject(file) {
  if (!file) return;
  const modalEl = document.getElementById("importJsonModal");
  const wasOpen = !!(modalEl && modalEl.classList.contains("open"));
  const openSeq = (modalEl && modalEl.dataset && modalEl.dataset.openSeq) || "";
  const isStale = () => {
    if (!wasOpen) return false;
    const curEl = document.getElementById("importJsonModal");
    return !curEl || !curEl.classList.contains("open") || (curEl.dataset && (curEl.dataset.openSeq || "") !== openSeq);
  };
  const logEl = document.getElementById("jsonModalLog");
  if (!String(file.name || "").toLowerCase().endsWith(".json")) {
    if (logEl) {
      logEl.style.color = "#b91c1c";
      logEl.textContent = "⚠️ Vui lòng chọn hoặc kéo thả đúng file sao lưu định dạng .json!";
    } else {
      uiAlert("Vui lòng chọn hoặc kéo thả đúng file sao lưu định dạng .json!");
    }
    return;
  }
  const reader = new FileReader();
  reader.onload = async () => {
    if (isStale()) return;
    try {
      const parsed = JSON.parse(String(reader.result));
      if (!parsed || typeof parsed !== "object") throw new Error("Invalid JSON");
      if (parsed.__hni23_cloud_profile || (parsed.firebaseConfig && parsed.firebaseConfig.apiKey) || (parsed.apiKey && parsed.databaseURL)) {
        closeImportJsonModal();
        openCloudSyncModal();
        applyCloudProfileFromText(reader.result, file.name, "modal");
        return;
      }
      const hasValidStructure = (parsed.__hni23_snapshot && parsed.db && typeof parsed.db === "object")
        || Object.keys(parsed).some(k => /^\d{4}-\d{2}$/.test(k));
      if (!hasValidStructure) {
        uiAlert("File JSON không đúng định dạng dữ liệu Chốt Tiền HNI23!");
        return;
      }
      if (cloudUser && cloudUser.email && blockIfNotRegion("Khôi phục từ file sao lưu khi đang bật Cloud (ghi đè Cloud cho mọi máy)")) return;
      // Xác nhận rõ ràng trước khi khôi phục (bản V5.2 ghi đè ngay lập tức cả Cloud mà không hỏi)
      const srcDb = (parsed.__hni23_snapshot && parsed.db) ? parsed.db : parsed;
      const fileMonths = Object.keys(srcDb || {}).filter(k => /^\d{4}-\d{2}$/.test(k)).sort();
      const savedAtTxt = Number(parsed.savedAt) > 0 ? new Date(Number(parsed.savedAt)).toLocaleString("vi-VN", { timeZone: "Asia/Ho_Chi_Minh" }) : "không rõ";
      const isMonthOnly = !!(parsed.__hni23_snapshot && parsed.__hni23_month_backup);
      const localOnlyMonths = isMonthOnly ? [] : Object.keys(db || {}).filter(k => /^\d{4}-\d{2}$/.test(k) && !fileMonths.includes(k) && hasMeaningfulData({ [k]: db[k] })).sort();
      const warnCloud = cloudUser ? "\n\n☁️ ĐANG BẬT CLOUD: các tháng trong file sẽ GHI ĐÈ lên Cloud cho TẤT CẢ các máy!" : "";
      const warnLost = localOnlyMonths.length ? `\n\n⚠️ Các tháng đang có trên máy nhưng KHÔNG có trong file sẽ bị xóa khỏi máy: ${localOnlyMonths.join(", ")}` : "";
      if (blockCloudRestoreIfNotAdmin()) return;
      if (!(await uiConfirm(`KHÔI PHỤC TỪ FILE [${file.name}]\n• Lưu lúc: ${savedAtTxt}\n• Các tháng trong file: ${fileMonths.join(", ") || "(trống)"}${warnLost}${warnCloud}\n\nMáy sẽ TỰ TẢI 1 file sao lưu dữ liệu hiện tại trước khi khôi phục.\nBấm OK để khôi phục, Cancel để hủy.`))) {
        return;
      }
      if (isStale()) return;
      try {
        const vp = vnDateParts(getCloudNowMs());
        const stamp = `${vp.isoDate}-${String(vp.h).padStart(2, "0")}-${String(vp.m).padStart(2, "0")}-${String(vp.s).padStart(2, "0")}`;
        downloadBlobFile(JSON.stringify(buildFullSnapshot(), null, 2), `Truoc_Khi_Khoi_Phuc_${stamp}.json`, "application/json;charset=utf-8");
      } catch (e) { swallow(e, "04-month-backup-storage:484"); }
      const hadAuthBefore = !!(getAuthConfig() && getAuthConfig().hash);
      if (isMonthOnly) {
        // file sao lưu theo tháng -> chỉ thay đúng tháng trong file, giữ nguyên các tháng khác & mật khẩu
        invalidatePerfCaches();
        const clean = sanitizeAndValidateDb(parsed.db);
        fileMonths.forEach(k => { if (clean[k]) db[k] = clean[k]; });
        persistDbToLocalStorage();
        autoSwitchToRestoredMonthIfNeeded();
        ensureMonth(); renderTabs(); renderApp();
        fileMonths.forEach(k => markMonthForceOverwriteForCloud(k));
        try { auditLog("Khôi phục tháng từ file", `${fileMonths.join(", ")} • ${file.name || ""}`); } catch (e) { swallow(e, "04-month-backup-storage:495"); }
        markLocalUpdatedAndSync();
        if (cloudUser) attachCloudRealtimeListeners();
        closeImportJsonModal();
        uiAlert(`Khôi phục thành công tháng: ${fileMonths.join(", ")} (các tháng khác giữ nguyên).`);
        return;
      }
      if (blockCloudRestoreIfNotAdmin()) return;
      applyFullSnapshot(parsed);
      try { auditLog("Khôi phục từ file sao lưu", String(file.name || "")); } catch (e) { swallow(e, "04-month-backup-storage:504"); }
      autoSwitchToRestoredMonthIfNeeded();
      ensureMonth();
      updateAuthButtons();
      renderTabs();
      renderApp();
      markAllMonthsForceOverwriteForCloud();
      markLocalUpdatedAndSync();
      if (cloudUser) attachCloudRealtimeListeners();
      closeImportJsonModal();
      const restoredMonths = Object.keys(db || {}).filter(k => /^\d{4}-\d{2}$/.test(k)).sort();
      const newAuth = getAuthConfig();
      if (!hadAuthBefore && newAuth && newAuth.hash) {
        uiAlert(`Khôi phục thành công dữ liệu (${restoredMonths.join(", ")}) và mật khẩu bảo vệ! Hệ thống sẽ khóa theo mật khẩu vừa khôi phục.`);
        lockAppNow();
      } else {
        uiAlert(`Khôi phục thành công dữ liệu các tháng: ${restoredMonths.join(", ")} (kèm cấu hình & mật khẩu nếu có)!`);
      }
    } catch {
      if (isStale()) return;
      uiAlert("File JSON không hợp lệ hoặc bị hỏng!");
    }
  };
  reader.readAsText(file, "UTF-8");
}

export function importJSON(e) {
  const file = e.target.files && e.target.files[0];
  e.target.value = "";
  if (!file) return;
  processJsonFileObject(file);
}
// Xóa trắng tháng — đang bật Cloud: CHỈ Admin + nhập lại mật khẩu đăng nhập Firebase của Admin; không Cloud: Mật khẩu Nhân sự.
// Luôn phải gõ chữ XOA và máy tự tải file sao lưu tháng trước khi xóa.
export function resetCurrentMonth() {
  if (blockIfStaffCloudAccount("Xóa toàn bộ dữ liệu tháng")) return;
  const mk = getMonthKey();
  const cloudOn = !!(cloudUser && cloudUser.email);
  if (cloudOn && blockIfNotRegion("Xóa toàn bộ dữ liệu tháng (xóa cả trên Cloud cho mọi máy)")) return;
  const staffCfg = getStaffAuthConfig();
  setResetMonthMode(cloudOn ? "firebase" : ((staffCfg && staffCfg.hash) ? "staff" : "none"));
  if (resetMonthMode === "none") { uiAlert("🔒 Xóa toàn bộ tháng cần mật khẩu.\nMáy này chưa đặt Mật khẩu Nhân sự — hãy vào 🛠️ Tính năng → 👥 Nhân sự đặt mật khẩu trước, rồi xóa lại."); return; }
  setHtml(document.getElementById("resetMonthPwDesc"), resetMonthMode === "firebase"
    ? `Xóa toàn bộ dữ liệu <strong>Tháng ${currentMonth}/${currentYear}</strong> trên máy này <strong>và trên Cloud cho mọi máy</strong>. Nhập <strong>mật khẩu đăng nhập</strong> của tài khoản Admin <strong>${escXml(displayLoginName(cloudUser.email))}</strong> để xác nhận:`
    : `Bạn đang yêu cầu xóa toàn bộ dữ liệu <strong>Tháng ${currentMonth}/${currentYear}</strong>. Nhập <strong>Mật khẩu Nhân sự</strong> để xác nhận:`);
  document.getElementById("resetMonthPwInput").value = "";
  document.getElementById("resetMonthPwErr").textContent = "";
  document.getElementById("resetMonthPwHint").textContent = (resetMonthMode === "staff" && staffCfg.hint) ? ("Gợi ý: " + staffCfg.hint) : "";
  document.getElementById("resetMonthPwModal").classList.add("open");
  setTimeout(() => document.getElementById("resetMonthPwInput").focus(), 50);
}

export function closeResetMonthPwModal() {
  document.getElementById("resetMonthPwModal").classList.remove("open");
}

export async function submitResetMonthPw() {
  const waitSec = checkPwRateLimit("reset_month_pw");
  const errEl = document.getElementById("resetMonthPwErr");
  if (waitSec > 0) { errEl.textContent = `⏳ Nhập sai quá nhiều lần — vui lòng đợi ${waitSec} giây!`; return; }
  const entered = document.getElementById("resetMonthPwInput").value;
  let ok = false;
  if (resetMonthMode === "firebase") {
    errEl.textContent = "⏳ Đang kiểm tra mật khẩu...";
    try {
      const u = fbAuth && fbAuth.currentUser;
      const cred = window.firebase.auth.EmailAuthProvider.credential(u.email, entered);
      await u.reauthenticateWithCredential(cred);
      ok = true;
    } catch (err) { ok = false; }
  } else {
    const staffCfg = getStaffAuthConfig();
    ok = !!(staffCfg && staffCfg.hash && verifyStaffPasswordHash(entered, staffCfg.salt, staffCfg.hash));
  }
  if (!ok) {
    const f = recordPwFail("reset_month_pw");
    errEl.textContent = f.locked ? "🔒 Nhập sai 5 lần liên tiếp — tạm khóa trong 30 giây!" : `✖ Mật khẩu không đúng (còn ${f.failsLeft} lần thử)! Không xóa gì.`;
    document.getElementById("resetMonthPwInput").select();
    return;
  }
  resetPwFail("reset_month_pw");
  errEl.textContent = "";
  closeResetMonthPwModal();
  finishResetMonth(getMonthKey());
}

export async function finishResetMonth(mk) {
  if (isStaffCloudAccount()) return;
  const typed = (await uiPrompt(`XÓA TOÀN BỘ dữ liệu tháng ${mk}${(cloudUser && cloudUser.email) ? " (cả trên Cloud cho MỌI máy)" : ""}.\nMáy sẽ tự tải file sao lưu tháng này về trước khi xóa.\n\nGõ chữ XOA để xác nhận:`));
  if (String(typed || "").trim().toUpperCase() !== "XOA") { showQuickToast("Đã hủy — không xóa gì."); return; }
  try {
    const snap = buildFullSnapshot();
    const one = { ...snap, __hni23_month_backup: true, db: snap.db && snap.db[mk] ? { [mk]: snap.db[mk] } : {} };
    const vp = vnDateParts(getCloudNowMs());
    const stamp = `${vp.isoDate}-${String(vp.h).padStart(2, "0")}-${String(vp.m).padStart(2, "0")}-${String(vp.s).padStart(2, "0")}`;
    downloadBlobFile(JSON.stringify(one, null, 2), `Truoc_Khi_Xoa_Thang_${mk}_${stamp}.json`, "application/json;charset=utf-8");
  } catch (e) { swallow(e, "04-month-backup-storage:600"); }
  pushUndoState(`Xóa dữ liệu Tháng ${mk}`);
  cancelScheduledCloudPush();
  if (typeof clearCloudMonthStateLocal === "function") clearCloudMonthStateLocal(mk);
  delete db[mk];
  ensureMonth();
  if (typeof setMetaPseudoBase === "function") {
    setMetaPseudoBase(mk, db[mk] ? JSON.stringify(extractMonthMetaForCloud(db[mk])) : null);
  }
  if (typeof markMonthRecentlyReset === "function") markMonthRecentlyReset(mk);
  invalidatePerfCaches();
  persistDbToLocalStorage();
  if (typeof persistCloudBaseMap === "function") persistCloudBaseMap();
  syncLocalDiskOnly();
  if (fbDb && cloudUser && typeof isRegionManager === "function" && isRegionManager() && !managerPreviewStaffMode) {
    try {
      const storeId = getCloudStoreId(getSavedCloudConfig());
      const clearUpdates = (typeof buildMonthClearUpdates === "function") ? buildMonthClearUpdates(mk) : null;
      if (clearUpdates) {
        const updP = fbDb.ref(`stores/${storeId}`).update(clearUpdates);
        if (updP && typeof updP.catch === "function") updP.catch(() => {});
        const isOfflineOrDisconn = (typeof cloudConnected === "boolean" && !cloudConnected)
          || (typeof navigator !== "undefined" && navigator.onLine === false);
        if (isOfflineOrDisconn) {
          await Promise.race([updP, new Promise((_, rej) => setTimeout(() => rej(new Error("OFFLINE_RESET_TIMEOUT")), 1500))]);
        } else {
          await updP;
        }
        if (typeof clearPendingMonthResetForCloud === "function") clearPendingMonthResetForCloud(mk);
      }
    } catch (err) {
      console.warn("finishResetMonth cloud remove:", err);
      if (typeof markMonthResetPendingForCloud === "function") markMonthResetPendingForCloud(mk);
    }
  }
  if (typeof scheduleCloudDirtySync === "function" && (cloudPendingDirtyKeys.size > 0 || cloudForceOverwriteKeys.size > 0 || (typeof readPendingResetMonths === "function" && readPendingResetMonths().length > 0))) {
    scheduleCloudDirtySync();
  }
  renderTabs();
  renderApp();
  try { auditLog("Xóa toàn bộ dữ liệu tháng", mk); } catch (e) { swallow(e, "04-month-backup-storage:640"); }
  uiAlert(`Đã xóa toàn bộ dữ liệu tháng ${mk}. File sao lưu trước khi xóa đã được tải về máy.`);
}
