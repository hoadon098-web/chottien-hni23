// @chunk export
import { emitSignal } from "../core/signals.js";
import { clearPendingMonthPruneForCloud } from "../core/cloud-pending.js";
import { getCloudNowMs, getCloudServerTimestamp } from "../core/cloud-clock.js";
import { markMonthPrunePendingForCloud } from "../cloud-sync/01-has-month-custom-meta.js";
import { buildCloudDayNode, loadPersistedCloudBaseMap } from "../cloud-sync/03-conflict-backup.js";
import { materializeCloudBaseForDirty, persistCloudBaseMap } from "../cloud-sync/03-persist-cloud-base-map.js";
import { requireStaffPwForCloud } from "../core/cloud-action-pw.js";
import { stampManagerMergedTimestamps } from "../cloud-sync/06-remote-apply-p2.js";
import { withCloudApplyingRemote } from "../cloud-sync/06-remote-apply.js";
import { syncStaffProjectionsForMonthDays } from "../cloud-sync/07-staff-projections.js";
import { applyRemoteMonthObject } from "../cloud-sync/08-apply-remote-day.js";
import { invalidatePerfCaches, persistDbToLocalStorage } from "../core/01-core-dialogs-state-p2.js";
import { buildCompactDbForStorage, getAppVersion } from "../core/01-core-dialogs-state.js";
import { getCloudStoreId, getSavedCloudConfig } from "../core/cloud-config.js";
import { swallow } from "../core/diag.js";
import { setHtml } from "../core/safe-html.js";
import { isRealStaffAccount } from "../core/session-role.js";
import { uiAlert, uiConfirm } from "../core/ui-dialogs.js";
import { showQuickToast } from "../core/ui-toast.js";
import { CLOUD_CLIENT_ID, CLOUD_WARN_RATIO, PRUNE_KEEP_RECENT_MONTHS } from "../pure/app-keys.js";
import { isValidDayKey, isValidMonthKey } from "../pure/data-sanitize.js";
import { fmtBytesVN, vnDateParts } from "../pure/format-vn.js";
import { extractDayForCloud, extractMonthMetaForCloud, stripDayHeavyDetails } from "../pure/sync-core.js";
import { cloudBaseMapLoadedOnce, cloudForceOverwriteKeys, cloudLastSyncedMap, cloudRemoteDaySharedCache, cloudRemoteDayStaffCache, fbDb, needDb } from "../state/cloud-sync.js";
import { cloudUser, managerPreviewStaffMode, needUser } from "../state/session.js";
import { cloudPendingDirtyKeys, db } from "../state/core.js";
import { auditLog } from "../core/audit-log.js";
import { blockIfNotRegion, blockIfStaffCloudAccount } from "../core/manager-guard.js";
import { getCloudUsageEstimate, getMonthBackupLog, isAutoPruneOldMonthsEnabled, isMonthBackedUp, markMonthBackedUp, monthAgeInMonths, monthHasLocalData, refreshCloudMonthKeys, renderMonthBackupBanner } from "./00-export-core-helpers.js";
import { recordCloudMonthSize } from "../core/cloud-usage.js";
import { syncLocalDiskOnly } from "../device-files/07-build-full-snapshot.js";
import { flushActiveInputBeforeAction } from "../core/active-input.js";
import { downloadBlobFile } from "../core/download-file.js";
import { hasSingleDayMeaningfulData } from "../pure/day-has-data.js";

// ==================== V5.5.2 + V10.0: SAO LƯU THEO THÁNG • CẢNH BÁO DUNG LƯỢNG • DỌN THÁNG CŨ (>3 THÁNG) ====================

/** @param {HniDay} d */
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

/** @param {HniMonth} m */
export function estimateMonthHeavyBytes(m) {
  if (!m || typeof m !== "object" || !m.days || typeof m.days !== "object") return 0;
  let sum = 0;
  Object.keys(m.days).forEach(dk => { sum += estimateDayHeavyBytes(m.days[dk]); });
  return sum;
}

/** @param {HniDay} dayRaw */
export function pruneDayHeavyDetails(dayRaw) {
  return stripDayHeavyDetails(dayRaw);
}

/** @param {string} mk */
export async function downloadMonthBackupDirect(mk) {
  flushActiveInputBeforeAction();
  let fromCloud = false;
  let cloudFailed = false;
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
          emitSignal("cloudPushSoon");
        }
        fromCloud = true;
      }
    } catch (err) {
      cloudFailed = true;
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
  // File chỉ có số trên máy (không đọc được Cloud) có thể thiếu số mới -> không tính là đã sao lưu, để tháng không bị tự nén.
  if (!cloudFailed) markMonthBackedUp(mk);
  renderMonthBackupBanner();
  if (document.getElementById("monthBackupModal")?.classList.contains("open")) renderMonthBackupModalBody();
  return { ok: true, fileName, fromCloud, cloudFailed };
}

// Tải file sao lưu CHỈ 1 tháng (lấy bản mới nhất từ Cloud nếu đang đăng nhập)
/** @param {string} mk */
export function downloadMonthBackup(mk) {
  if (!isValidMonthKey(mk)) return;
  if (blockIfStaffCloudAccount("Tải file sao lưu theo tháng (.json)")) return;
  requireStaffPwForCloud(`Tải sao lưu tháng ${mk.split("-")[1]}/${mk.split("-")[0]} (.json)`, async () => {
    const res = await downloadMonthBackupDirect(mk);
    if (!res || !res.ok) {
      uiAlert(`Tháng ${mk.split("-")[1]}/${mk.split("-")[0]} chưa có dữ liệu để sao lưu.`);
      return;
    }
    if (res.cloudFailed) {
      uiAlert(`⚠️ Không đọc được Cloud (mạng lỗi).\n\nFile ${res.fileName} chỉ có số đang lưu trên máy này, có thể thiếu số mới. Khi có mạng, hãy tải lại.`);
      return;
    }
    showQuickToast(`💾 Đã tải ${res.fileName}${res.fromCloud ? " (bản mới nhất từ Cloud)" : ""} — hãy cất file vào thư mục sao lưu an toàn`);
  }, { alwaysPrompt: true });
}

/** @param {string} mk @param {{ autoDownloadIfNeeded: boolean; silent: boolean }} opts */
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
      // Máy có thể còn số cũ: nén tiếp sẽ ghi đè số mới trên Cloud và xóa phần nhân viên gửi -> dừng, lần sau làm lại.
      if (!silent) console.warn("pruneOldMonthData pull error:", err);
      return { ok: false, skipped: "pull_failed" };
    }
  }

  if (!db || !db[mk] || !monthHasLocalData(mk)) return { ok: false, skipped: "empty" };
  const backed = isMonthBackedUp(mk);
  if (!backed) {
    if (silent || !autoDownloadIfNeeded) return { ok: false, skipped: "not_backed_up" };
    const bk = await downloadMonthBackupDirect(mk);
    if (bk && bk.cloudFailed) return { ok: false, skipped: "pull_failed" };
  }

  let savedBytes = 0;
  let prunedDays = 0;
  const m = db[mk];
  const willPushCloud = !!(fbDb && cloudUser && !isRealStaffAccount());
  const prevPrunedAt = Number(m.prunedAt) || 0;
  if (!willPushCloud && !cloudBaseMapLoadedOnce && Object.keys(cloudLastSyncedMap || {}).length === 0) {
    loadPersistedCloudBaseMap();
  }
  // Bản ngày TRƯỚC khi nén (dạng Cloud) — làm mốc gộp 3 chiều dự phòng nếu ghi Cloud lỗi mà ngày chưa có mốc đồng bộ.
  /** @type {Record<string, string>} */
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
  const nowTs = getCloudNowMs();
  const srvTs = getCloudServerTimestamp();
  m.prunedAt = nowTs;
  invalidatePerfCaches();
  if (!willPushCloud) {
    const materialized = materializeCloudBaseForDirty(mk);
    if (!materialized && Object.keys(cloudLastSyncedMap || {}).some(k => k.startsWith(`${mk}/`))) {
      try { persistCloudBaseMap(); } catch (e) { swallow(e, "04-month-backup-storage:179"); }
    }
  }
  persistDbToLocalStorage();
  syncLocalDiskOnly();

  if (willPushCloud) {
    const metaKey = `${mk}/meta`;
    // Mốc đồng bộ TRƯỚC khi nén: nếu ghi Cloud lỗi phải trả lại đúng mốc này (không xóa trắng) để lượt gửi lại gộp 3 chiều đúng.
    const prevMetaBase = cloudLastSyncedMap[metaKey];
    /** @type {Record<string, unknown>} */
    const prevDayBases = {};
    Object.keys(prePruneDayStr).forEach(dk => { prevDayBases[dk] = cloudLastSyncedMap[`${mk}/day/${dk}`]; });
    let cloudUpdateCommitted = false;
    try {
      const cfg = getSavedCloudConfig();
      const storeId = getCloudStoreId(cfg);
      const who = needUser().email || "manager";
      /** @type {Record<string, unknown>} */
      const updates = {};
      const metaObj = extractMonthMetaForCloud(m);
      const metaStr = JSON.stringify(metaObj);
      updates[`months/${mk}/meta`] = { payload: metaStr, updatedAt: srvTs, updatedBy: who, clientId: CLOUD_CLIENT_ID };
      cloudLastSyncedMap[metaKey] = metaStr;
      /** @type {Record<string, HniDay>} */
      const projDayMap = {};
      /** @type {string[]} */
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
      await needDb().ref(`stores/${storeId}`).update(updates);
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
      await syncStaffProjectionsForMonthDays(storeId, mk, metaObj, projDayMap, deletedDks.length ? deletedDks : null, who);
      if (cloudRemoteDayStaffCache[mk]) delete cloudRemoteDayStaffCache[mk];
      if (cloudRemoteDaySharedCache[mk]) delete cloudRemoteDaySharedCache[mk];
      const newVal = (await needDb().ref(`stores/${storeId}/months/${mk}`).once("value")).val();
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
        emitSignal("cloudPushSoon");
      }
    }
  }
  renderMonthBackupBanner();
  if (document.getElementById("monthBackupModal")?.classList.contains("open")) renderMonthBackupModalBody();
  return { ok: true, mk, savedBytes, prunedDays };
}

/** @param {string} mk */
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
    } else if (res && res.skipped === "pull_failed") {
      showQuickToast("⚠️ Không đọc được Cloud nên chưa nén. Số liệu giữ nguyên, hãy thử lại khi có mạng.");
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
    let failCount = 0;
    for (const mk of targets) {
      const r = await pruneOldMonthData(mk, { autoDownloadIfNeeded: true, silent: false });
      if (r && r.ok) { okCount++; totalSaved += (r.savedBytes || 0); }
      else if (r && r.skipped === "pull_failed") failCount++;
    }
    if (failCount) {
      showQuickToast(`⚠️ ${okCount ? `Đã nén ${okCount} tháng. ` : ""}Còn ${failCount} tháng chưa nén vì không đọc được Cloud, hãy thử lại khi có mạng.`);
      return;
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
    <div class="modal u-mw-720px_mh-90vh_oy-auto">
      <div class="u-d-flex_jc-space-between-0122">
        <h3 class="u-m-0_c-1d4ed8">🗓️ Sao lưu &amp; Dung lượng Firebase Cloud</h3>
        <button type="button" class="btn-white btn-sm u-b-1px-solid-border" data-act-click="closeMonthBackupModal()">✕ Đóng</button>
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
       <div class="u-mt-6px">🗂️ Ngưỡng sao lưu Cloud hàng ngày (tối đa 9 MB): khoảng <strong>${fmtBytesVN(est.total)} / 9 MB</strong> (${bkPct.toString().replace(".", ",")}%).</div>
       <div class="mbk-usage ${bkCls}"><div style="width:${Math.max(1, bkPct)}%"></div></div>`
    : `<div>☁️ Chưa đăng nhập Cloud — chỉ sao lưu được dữ liệu đang có trên máy này.</div>`;

  setHtml(box, `
    <div class="u-fs-13px_lh-1_5_c-334155">
      ${cloudLine}
      <div class="u-d-flex_jc-space-between-995e">
        <label class="u-d-inline-flex u-ai-center_g-6px_c-pointe-ff84">
          <input type="checkbox" ${autoPruneChecked ? "checked" : ""} data-act-change="setAutoPruneOldMonthsEnabled(this.checked)">
          <span>🤖 Tự động nén báo cáo thô các tháng cũ (&gt;3 tháng) ĐÃ sao lưu .json</span>
        </label>
        ${unprunedOldCnt ? `<button type="button" class="btn-amber btn-sm" data-act-click="pruneAllOldMonthsUI()">🧹 Nén ${unprunedOldCnt} tháng cũ (&gt;3 tháng)</button>` : ""}
      </div>
      <div class="u-c-64748b_fs-12px_mb-8px">Nén gọn chỉ xóa dữ liệu file thô (ERP/BCCS2/Thẻ, danh sách giao dịch chi tiết); toàn bộ <strong>số tiền chốt, mệnh giá, công nợ, ghi chú &amp; khóa sổ giữ nguyên 100%</strong>.</div>
    </div>
    <table class="mbk-table">
      <thead><tr><th>Tháng</th><th class="num">Dung lượng</th><th>Sao lưu / Trạng thái</th><th><span class="ui-sr">Thao tác</span></th></tr></thead>
      <tbody>
        ${months.length ? months.map(mk => {
          const [y, m] = mk.split("-");
          const sz = Number(est.sizes[mk]) > 0 ? fmtBytesVN(est.sizes[mk]) : (est.keys.includes(mk) ? "chưa đo" : "chỉ trên máy");
          const done = log[mk] ? new Date(log[mk]).toLocaleString("vi-VN", { timeZone: "Asia/Ho_Chi_Minh", hour: "2-digit", minute: "2-digit", day: "2-digit", month: "2-digit", year: "numeric" }) : `<span class="u-c-b45309_fw-600">Chưa tải</span>`;
          const isOld = monthAgeInMonths(mk) >= PRUNE_KEEP_RECENT_MONTHS;
          const isPruned = !!(db && db[mk] && Number(db[mk].prunedAt) > 0);
          const heavySz = (db && db[mk]) ? estimateMonthHeavyBytes(db[mk]) : 0;
          const pruneBadge = isPruned
            ? `<div class="u-fs-11_5px_c-15803d_fw-600">✓ Đã nén gọn</div>`
            : (isOld ? `<div class="u-fs-11_5px_c-b45309">${heavySz > 0 ? `Có thể giảm ~${fmtBytesVN(heavySz)}` : "Tháng cũ (>3 tháng)"}</div>` : "");
          const pruneAction = isOld ? ` <button type="button" class="btn-white btn-sm" data-act-click="pruneSingleOldMonthUI('${mk}')" title="Nén gọn báo cáo thô của tháng cũ">${isPruned ? "🧹 Nén lại" : "🧹 Nén gọn"}</button>` : "";
          return `<tr><td><strong>${m}/${y}</strong></td><td class="num">${sz}</td><td>${done}${pruneBadge}</td><td class="u-ta-right_ws-nowrap"><button type="button" class="btn-blue btn-sm" data-act-click="downloadMonthBackup('${mk}')">⬇ Tải .json</button>${pruneAction}</td></tr>`;
        }).join("") : `<tr><td colspan="4" class="u-c-64748b">Chưa có tháng nào có dữ liệu.</td></tr>`}
      </tbody>
    </table>
    <div class="u-fs-12px_c-64748b_mt-8px">Khôi phục: [🛠️ Tính năng → 📥 Khôi phục dữ liệu (.json)] → chọn file Sao_Luu_Thang_… — chỉ tháng trong file được thay, các tháng khác giữ nguyên.</div>
  `);
}

// khi đang dùng Cloud, khôi phục từ file = ghi đè CỨNG lên Cloud cho mọi máy (kể cả ngày đã khóa sổ)
// -> chỉ tài khoản Admin được làm. Máy không dùng Cloud thì chỉ thay dữ liệu trên máy nên vẫn cho phép.
export function blockCloudRestoreIfNotAdmin() {
  if (!(cloudUser && cloudUser.email)) return false;
  return blockIfNotRegion("Khôi phục dữ liệu từ file sao lưu (.json) khi đang bật Cloud — ghi đè số liệu (kể cả ngày đã khóa sổ) trên mọi máy");
}
