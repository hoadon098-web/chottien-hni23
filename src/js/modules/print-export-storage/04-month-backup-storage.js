import { AUTO_PRUNE_PREF_KEY, CLOUD_BACKUP_WARN_BYTES, CLOUD_CLIENT_ID, CLOUD_DAILY_BACKUP_LIMIT_BYTES, CLOUD_FREE_LIMIT_BYTES, CLOUD_USAGE_KEY, CLOUD_WARN_RATIO, MONTH_BACKUP_LOG_KEY, MONTH_BACKUP_SNOOZE_KEY, PRUNE_KEEP_RECENT_MONTHS } from "../pure/app-keys.js";
import { applyCloudProfileFromText } from "../cloud-sync/04-cloud-profile-file.js";
import { applyFullSnapshot, buildFullSnapshot, downloadBlobFile, flushActiveInputBeforeAction, hasMeaningfulData, hasSingleDayMeaningfulData, markLocalUpdatedAndSync, syncLocalDiskOnly } from "./07-folder-sync-portable.js";
import { applyRemoteMonthObject } from "../cloud-sync/08-staff-active-slot.js";
import { buildCompactDbForStorage, getAppVersion, getMonthKey, invalidatePerfCaches, persistDbToLocalStorage, safeStorageSet, sanitizeAndValidateDb, saveDB } from "../core/01-core-dialogs-state.js";
import { ensureMonth } from "../core/02-month-day-calc.js";
import { auditLog } from "../undo-auth-admin/04-late-submits-audit-backup.js";
import { blockIfNotRegion, isRealStaffAccount, isRegionManager, isStaffCloudAccount } from "../undo-auth-admin/06-staff-code-unlock.js";
import { blockIfStaffCloudAccount } from "../undo-auth-admin/07-act-as-staff.js";
import { displayLoginName } from "../undo-auth-admin/02-roles-login-session.js";
import { pushUndoState } from "../undo-auth-admin/01-undo-redo.js";
import { autoPruneBootDone, monthBackupBannerTarget, monthBackupCloudChecked, monthBackupMigrated, resetMonthMode, setAutoPruneBootDone, setMonthBackupBannerTarget, setResetMonthMode } from "../state/print-export-storage.js";
import { autoSwitchToRestoredMonthIfNeeded, escXml, showQuickToast } from "./03-export-excel-json.js";
import { buildCloudDayNode, persistCloudBaseMap, setMetaPseudoBase } from "../cloud-sync/03-conflict-backup.js";
import { openCloudSyncModal, requireStaffPwForCloud } from "../cloud-sync/15-cloud-modal-ui.js";
import { buildMonthClearUpdates, extractDayForCloud, extractMonthMetaForCloud } from "../pure/sync-core.js";
import { cancelScheduledCloudPush, scheduleCloudDirtySync } from "../cloud-sync/11-push-dirty.js";
import { checkPwRateLimit, getAuthConfig, lockAppNow, recordPwFail, resetPwFail, updateAuthButtons } from "./05-file-password.js";
import { clearCloudMonthStateLocal, clearPendingMonthResetForCloud, getCloudNowMs, getCloudServerTimestamp, markAllMonthsForceOverwriteForCloud, markMonthForceOverwriteForCloud, markMonthRecentlyReset, markMonthResetPendingForCloud, readPendingResetMonths } from "../cloud-sync/01-cloud-config-core.js";
import { cloudConnected, cloudForceOverwriteKeys, cloudLastSyncedMap, cloudRemoteDaySharedCache, cloudRemoteDayStaffCache, cloudUser, fbAuth, fbDb } from "../state/cloud-sync.js";
import { cloudPendingDirtyKeys, currentMonth, currentYear, db } from "../state/core.js";
import { getCloudStoreId, getSavedCloudConfig } from "../cloud-sync/02-firebase-sdk-session.js";
import { getStaffAuthConfig, verifyStaffPasswordHash } from "./06-staff-password.js";
import { isValidDayKey, isValidMonthKey } from "../pure/data-sanitize.js";
import { managerPreviewStaffMode } from "../state/undo-auth-admin.js";
import { stampManagerMergedTimestamps, withCloudApplyingRemote } from "../cloud-sync/06-remote-apply.js";
import { syncStaffProjectionsForMonthDays } from "../cloud-sync/07-staff-projections.js";
import { renderApp, renderTabs } from "../render-views/02-render-views.js";
import { attachCloudRealtimeListeners } from "../cloud-sync/09-realtime-listeners.js";
import { setHtml } from "../core/safe-html.js";
import { uiAlert, uiConfirm, uiPrompt } from "../core/ui-dialogs.js";

// ==================== V5.5.2 + V10.0: SAO LƯU THEO THÁNG • CẢNH BÁO DUNG LƯỢNG • DỌN THÁNG CŨ (>3 THÁNG) ====================

export function isAutoPruneOldMonthsEnabled() {
  try { return localStorage.getItem(AUTO_PRUNE_PREF_KEY) !== "0"; } catch { return true; }
}
export function setAutoPruneOldMonthsEnabled(enabled) {
  safeStorageSet(AUTO_PRUNE_PREF_KEY, enabled ? "1" : "0");
  renderMonthBackupBanner();
  if (document.getElementById("monthBackupModal")?.classList.contains("open")) renderMonthBackupModalBody();
}

export function monthAgeInMonths(mk, refDate) {
  if (!isValidMonthKey(mk)) return -1;
  const parts = String(mk).split("-");
  const y = parseInt(parts[0], 10);
  const m = parseInt(parts[1], 10);
  const d = refDate || new Date();
  return (d.getFullYear() - y) * 12 + ((d.getMonth() + 1) - m);
}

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
  } catch {}
  return bytes;
}

export function estimateMonthHeavyBytes(m) {
  if (!m || typeof m !== "object" || !m.days || typeof m.days !== "object") return 0;
  let sum = 0;
  Object.keys(m.days).forEach(dk => { sum += estimateDayHeavyBytes(m.days[dk]); });
  return sum;
}

export function pruneDayHeavyDetails(dayRaw) {
  if (!dayRaw || typeof dayRaw !== "object") return { day: dayRaw, savedBytes: 0 };
  const beforeLen = JSON.stringify(dayRaw).length;
  const out = JSON.parse(JSON.stringify(dayRaw));
  out.sharedReports = {};
  if (out.ckDvReport && typeof out.ckDvReport === "object") {
    const keptManualExcl = Array.isArray(out.ckDvReport.excludedItems)
      ? out.ckDvReport.excludedItems.filter(x => x && x.manualExcluded === true)
      : [];
    out.ckDvReport = {
      total: Number(out.ckDvReport.total) || 0,
      count: Math.max(0, parseInt(out.ckDvReport.count, 10) || (Array.isArray(out.ckDvReport.items) ? out.ckDvReport.items.length : 0)),
      fileName: String(out.ckDvReport.fileName || ""),
      uploadedAt: Number(out.ckDvReport.uploadedAt) || 0,
      items: [],
      excludedItems: keptManualExcl,
      excludedTotal: Number(out.ckDvReport.excludedTotal) || 0,
      pruned: true
    };
  }
  out.cardPool = [];
  out.hd098 = null;
  out.calcLog = {};
  out.dayLog = [];
  const afterLen = JSON.stringify(out).length;
  return { day: out, savedBytes: Math.max(0, beforeLen - afterLen) };
}

export function readJsonLS(key, fallback) {
  try { const v = JSON.parse(localStorage.getItem(key) || "null"); return (v && typeof v === "object") ? v : fallback; } catch { return fallback; }
}
export function getMonthBackupLog() { return readJsonLS(MONTH_BACKUP_LOG_KEY, {}); }
export function markMonthBackedUp(mk, localOnly) {
  const ts = Date.now();
  const log = getMonthBackupLog(); log[mk] = log[mk] || ts;
  safeStorageSet(MONTH_BACKUP_LOG_KEY, JSON.stringify(log));
  // ghi cờ "đã sao lưu" vào dữ liệu tháng -> lên Cloud, sang bản mới / máy khác không nhắc lại
  if (localOnly) return;
  try {
    if (db && db[mk] && typeof db[mk] === "object" && !(Number(db[mk].backedUpAt) > 0) && !isStaffCloudAccount()) {
      db[mk].backedUpAt = ts;
      saveDB(`${mk}/meta`);
    }
  } catch (e) {}
}
export function isMonthBackedUp(mk) {
  if (getMonthBackupLog()[mk]) {
    // Máy này đã tải từ bản cũ (chỉ ghi trên máy) -> chép cờ lên dữ liệu tháng 1 lần để máy khác / bản mới cũng biết
    if (!monthBackupMigrated.has(mk) && db && db[mk] && !(Number(db[mk].backedUpAt) > 0) && !isStaffCloudAccount()) {
      monthBackupMigrated.add(mk);
      setTimeout(() => { try { if (!(Number(db[mk].backedUpAt) > 0)) { db[mk].backedUpAt = getMonthBackupLog()[mk] || Date.now(); saveDB(`${mk}/meta`); } } catch (e) {} }, 0);
    }
    return true;
  }
  try { if (db && db[mk] && Number(db[mk].backedUpAt) > 0) { markMonthBackedUp(mk, true); return true; } } catch (e) {}
  return false;
}
export async function checkMonthBackedUpOnCloud(mk) {
  if (monthBackupCloudChecked.has(mk) || !fbDb || !cloudUser || isRealStaffAccount()) return;
  monthBackupCloudChecked.add(mk);
  try {
    const cfg = getSavedCloudConfig();
    const v = (await fbDb.ref(`stores/${getCloudStoreId(cfg)}/months/${mk}/meta/payload`).once("value")).val();
    const meta = typeof v === "string" ? JSON.parse(v) : null;
    if (meta && Number(meta.backedUpAt) > 0) { markMonthBackedUp(mk, true); renderMonthBackupBanner(); }
    if (meta && Number(meta.prunedAt) > 0 && db && db[mk]) { db[mk].prunedAt = Number(meta.prunedAt); }
  } catch (e) {}
}
// Nút "Đã sao lưu rồi" trên dải nhắc: đã cất file bằng cách khác -> không nhắc tháng này nữa
export async function confirmMonthAlreadyBackedUp() {
  const mk = monthBackupBannerTarget;
  if (!isValidMonthKey(mk)) return;
  if (!(await uiConfirm(`Xác nhận ĐÃ CÓ file sao lưu tháng ${mk.split("-")[1]}/${mk.split("-")[0]} cất trên máy?\n\nWeb sẽ không nhắc tháng này nữa (trên mọi máy đăng nhập Cloud).`))) return;
  markMonthBackedUp(mk);
  renderMonthBackupBanner();
  if (document.getElementById("monthBackupModal")?.classList.contains("open")) renderMonthBackupModalBody();
}
export function getCloudUsageInfo() {
  const u = readJsonLS(CLOUD_USAGE_KEY, {});
  if (!u.months || typeof u.months !== "object") u.months = {};
  if (!Array.isArray(u.monthKeys)) u.monthKeys = [];
  return u;
}
export function saveCloudUsageInfo(u) { safeStorageSet(CLOUD_USAGE_KEY, JSON.stringify(u)); }
export function recordCloudMonthSize(mk, monthVal) {
  if (!isValidMonthKey(mk)) return;
  const u = getCloudUsageInfo();
  if (monthVal) {
    u.months[mk] = JSON.stringify(monthVal).length;
    if (!u.monthKeys.includes(mk)) u.monthKeys.push(mk);
  } else {
    delete u.months[mk];
    u.monthKeys = u.monthKeys.filter(k => k !== mk);
  }
  saveCloudUsageInfo(u);
}
export function prevMonthKeyOf(date) {
  const d = date || new Date();
  let y = d.getFullYear(), m = d.getMonth(); // getMonth() 0-11 => tháng trước theo 1-12
  if (m === 0) { m = 12; y--; }
  return `${y}-${String(m).padStart(2, "0")}`;
}
export function fmtBytesVN(b) {
  const n = Number(b) || 0;
  if (n >= 1024 * 1024 * 1024) return (n / 1024 / 1024 / 1024).toFixed(2).replace(".", ",") + " GB";
  if (n >= 1024 * 1024) return (n / 1024 / 1024).toFixed(1).replace(".", ",") + " MB";
  return Math.max(1, Math.round(n / 1024)) + " KB";
}
export function monthHasLocalData(mk) {
  try { return !!(db && db[mk] && hasMeaningfulData({ [mk]: db[mk] })); } catch { return false; }
}

// Lấy danh sách các tháng đang có trên Cloud (chỉ lấy TÊN tháng, không tải dữ liệu — rất nhẹ)
export async function refreshCloudMonthKeys() {
  if (!fbDb || !cloudUser || isRealStaffAccount()) return null;
  try {
    const cfg = getSavedCloudConfig();
    if (!cfg || !cfg.databaseURL) return null;
    const token = await cloudUser.getIdToken();
    const url = new URL(cfg.databaseURL);
    url.pathname = url.pathname.replace(/\/+$/, "") + `/stores/${encodeURIComponent(getCloudStoreId(cfg))}/months.json`;
    url.searchParams.set("shallow", "true");
    url.searchParams.set("auth", token);
    const res = await fetch(url.toString(), { cache: "no-store" });
    if (!res.ok) return null;
    const val = await res.json();
    const keys = (val && typeof val === "object") ? Object.keys(val).filter(isValidMonthKey).sort() : [];
    const u = getCloudUsageInfo();
    u.monthKeys = keys; u.keysTs = Date.now();
    Object.keys(u.months).forEach(k => { if (!keys.includes(k)) delete u.months[k]; });
    saveCloudUsageInfo(u);
    renderMonthBackupBanner();
    return keys;
  } catch { return null; }
}

// Ước tính dung lượng Cloud: tháng đã đo thì lấy số thật, tháng chưa đo lấy trung bình các tháng đã đo
export function getCloudUsageEstimate() {
  const u = getCloudUsageInfo();
  const keys = u.monthKeys.length ? u.monthKeys : Object.keys(u.months);
  const measured = keys.filter(k => Number(u.months[k]) > 0);
  const avg = measured.length ? measured.reduce((a, k) => a + Number(u.months[k]), 0) / measured.length : 0;
  const total = keys.reduce((a, k) => a + (Number(u.months[k]) > 0 ? Number(u.months[k]) : avg), 0);
  const oldMonths = Array.from(new Set([
    ...keys,
    ...Object.keys(db || {}).filter(k => isValidMonthKey(k) && monthHasLocalData(k))
  ])).filter(k => monthAgeInMonths(k) >= PRUNE_KEEP_RECENT_MONTHS).sort();
  return {
    monthCount: keys.length,
    measuredCount: measured.length,
    total,
    ratio: total / CLOUD_FREE_LIMIT_BYTES,
    backupRatio: total / CLOUD_DAILY_BACKUP_LIMIT_BYTES,
    backupWarn: total >= CLOUD_BACKUP_WARN_BYTES,
    sizes: u.months,
    keys,
    oldMonths
  };
}

export function canShowManagerBackupUi() {
  return !isStaffCloudAccount() && !(typeof managerPreviewStaffMode !== "undefined" && managerPreviewStaffMode)
    && !document.body.classList.contains("app-locked") && !document.body.classList.contains("cloud-gate-locked");
}

export function renderMonthBackupBanner() {
  const bar = document.getElementById("monthBackupBanner");
  const txt = document.getElementById("monthBackupBannerText");
  const btn = document.getElementById("monthBackupBannerBtn");
  const pruneBtn = document.getElementById("monthBackupPruneBtn");
  if (!bar || !txt) return;
  if (!canShowManagerBackupUi()) { bar.style.display = "none"; return; }
  const est = getCloudUsageEstimate();
  const prevMk = prevMonthKeyOf(new Date());
  const [py, pm] = prevMk.split("-");
  const prevHasData = monthHasLocalData(prevMk) || est.keys.includes(prevMk);
  const needPrev = prevHasData && !isMonthBackedUp(prevMk);
  if (needPrev && !monthHasLocalData(prevMk)) checkMonthBackedUpOnCloud(prevMk);
  const todayStr = new Date().toISOString().slice(0, 10);
  const snoozed = localStorage.getItem(MONTH_BACKUP_SNOOZE_KEY) === todayStr;
  const unprunedOld = est.oldMonths.filter(k => !(db && db[k] && Number(db[k].prunedAt) > 0));
  if (pruneBtn) pruneBtn.style.display = unprunedOld.length ? "inline-flex" : "none";

  if ((est.ratio >= CLOUD_WARN_RATIO || est.backupWarn) && !snoozed) {
    const oldest = est.keys.find(k => !isMonthBackedUp(k)) || est.oldMonths[0] || est.keys[0] || prevMk;
    setMonthBackupBannerTarget(oldest);
    bar.classList.add("is-danger");
    if (est.ratio >= CLOUD_WARN_RATIO) {
      setHtml(txt, `⚠️ <strong>Firebase Cloud sắp đầy</strong>: đã dùng khoảng <strong>${fmtBytesVN(est.total)}</strong> / 1 GB (${Math.round(est.ratio * 100)}%). Hãy tải sao lưu các tháng cũ và bấm <strong>🧹 Nén tháng cũ</strong> để dọn chi tiết thừa.`);
    } else {
      setHtml(txt, `⚠️ <strong>Dung lượng gói sao lưu sắp chạm ngưỡng 9 MB</strong> (hiện ~<strong>${fmtBytesVN(est.total)}</strong> / 9 MB — ${Math.round(est.backupRatio * 100)}%). Nên nén gọn báo cáo thô các tháng cũ (&gt;3 tháng) để giữ sao lưu tự động Cloud ổn định.`);
    }
    if (btn) btn.textContent = `⬇ Tải tháng ${oldest.split("-")[1]}/${oldest.split("-")[0]}`;
    bar.style.display = "flex";
    return;
  }
  bar.classList.remove("is-danger");
  if (needPrev && !snoozed) {
    setMonthBackupBannerTarget(prevMk);
    setHtml(txt, `📦 <strong>Đã sang tháng mới</strong> — hãy tải file sao lưu dữ liệu <strong>tháng ${pm}/${py}</strong> về máy để cất giữ (phòng khi Cloud đầy hoặc gặp sự cố).`);
    if (btn) btn.textContent = `⬇ Tải sao lưu tháng ${pm}/${py}`;
    bar.style.display = "flex";
  } else {
    bar.style.display = "none";
  }
}
export function snoozeMonthBackupBanner() {
  safeStorageSet(MONTH_BACKUP_SNOOZE_KEY, new Date().toISOString().slice(0, 10));
  renderMonthBackupBanner();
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
        try { persistCloudBaseMap(); } catch {}
        if (res && res.needsPushBack) { cloudPendingDirtyKeys.add("__ALL__"); scheduleCloudDirtySync(); }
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
  const now = new Date();
  const stamp = `${now.getFullYear()}${String(now.getMonth() + 1).padStart(2, "0")}${String(now.getDate()).padStart(2, "0")}_${String(now.getHours()).padStart(2, "0")}${String(now.getMinutes()).padStart(2, "0")}`;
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
  if (m.days && typeof m.days === "object") {
    Object.keys(m.days).forEach(dk => {
      if (!m.days[dk]) return;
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
  persistDbToLocalStorage();
  syncLocalDiskOnly();

  if (fbDb && cloudUser && !isRealStaffAccount()) {
    try {
      const cfg = getSavedCloudConfig();
      const storeId = getCloudStoreId(cfg);
      const who = cloudUser.email || "manager";
      const updates = {};
      const metaObj = extractMonthMetaForCloud(m);
      const metaStr = JSON.stringify(metaObj);
      updates[`months/${mk}/meta`] = { payload: metaStr, updatedAt: srvTs, updatedBy: who, clientId: CLOUD_CLIENT_ID };
      cloudLastSyncedMap[`${mk}/meta`] = metaStr;
      const projDayMap = {};
      const deletedDks = [];
      if (m.days && typeof m.days === "object") {
        Object.keys(m.days).forEach(dk => {
          if (!isValidDayKey(dk) || !m.days[dk]) return;
          const dClean = extractDayForCloud(m.days[dk]);
          if (!hasSingleDayMeaningfulData(dClean)) {
            deletedDks.push(dk);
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
      if (typeof syncStaffProjectionsForMonthDays === "function") {
        await syncStaffProjectionsForMonthDays(storeId, mk, metaObj, projDayMap, deletedDks.length ? deletedDks : null, who);
      }
      if (cloudRemoteDayStaffCache[mk]) delete cloudRemoteDayStaffCache[mk];
      if (cloudRemoteDaySharedCache[mk]) delete cloudRemoteDaySharedCache[mk];
      const newVal = (await fbDb.ref(`stores/${storeId}/months/${mk}`).once("value")).val();
      recordCloudMonthSize(mk, newVal);
      persistCloudBaseMap();
      try { auditLog("Nén gọn tháng cũ", `${mk} • giảm ${fmtBytesVN(savedBytes)} (${prunedDays} ngày)`); } catch {}
    } catch (err) {
      console.warn("pruneOldMonthData cloud update:", err);
      // KHÔNG ghi đè cưỡng bức cả tháng khi lỗi mạng (lúc có mạng lại có thể đè số máy khác vừa sửa / ngày đã khóa).
      // Bỏ mốc đồng bộ vừa đặt rồi gửi lại theo đường gộp 3 chiều bình thường (ngày đã khóa trên Cloud được giữ nguyên).
      delete cloudLastSyncedMap[`${mk}/meta`];
      cloudPendingDirtyKeys.add(`${mk}/meta`);
      if (m.days && typeof m.days === "object") {
        Object.keys(m.days).forEach(dk => {
          if (!isValidDayKey(dk)) return;
          delete cloudLastSyncedMap[`${mk}/day/${dk}`];
          cloudPendingDirtyKeys.add(`${mk}/day/${dk}`);
        });
      }
      try { persistCloudBaseMap(); } catch {}
      if (!silent) showQuickToast("⚠️ Nén gọn trên Cloud chưa xong (lỗi mạng) — máy sẽ tự gửi lại khi có mạng, không ghi đè số máy khác.");
      scheduleCloudDirtySync();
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

export async function maybeAutoPruneOldMonthsOnBoot() {
  if (autoPruneBootDone || isRealStaffAccount() || managerPreviewStaffMode || !fbDb || !cloudUser || !navigator.onLine) return;
  if (!isAutoPruneOldMonthsEnabled()) return;
  setAutoPruneBootDone(true);
  try {
    const keys = await refreshCloudMonthKeys();
    const list = (keys || getCloudUsageInfo().monthKeys || []).filter(k => monthAgeInMonths(k) >= PRUNE_KEEP_RECENT_MONTHS);
    if (!list.length) return;
    let totalSaved = 0;
    let okCount = 0;
    for (const mk of list) {
      if (db && db[mk] && Number(db[mk].prunedAt) > 0) continue;
      if (!isMonthBackedUp(mk)) await checkMonthBackedUpOnCloud(mk);
      if (!isMonthBackedUp(mk)) continue; // Bắt buộc đã có sao lưu mới tự nén ngầm!
      const r = await pruneOldMonthData(mk, { autoDownloadIfNeeded: false, silent: true });
      if (r && r.ok && r.savedBytes > 0) { okCount++; totalSaved += r.savedBytes; }
    }
    if (okCount > 0) {
      showQuickToast(`🧹 Tự động nén ${okCount} tháng cũ (>3 tháng, đã sao lưu) — tiết kiệm ${fmtBytesVN(totalSaved)} trên Cloud`);
    }
  } catch (err) {
    console.warn("maybeAutoPruneOldMonthsOnBoot:", err);
  }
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
    document.getElementById("importJsonModal").classList.add("open");
  }, { alwaysPrompt: true });
}

export function closeImportJsonModal() {
  document.getElementById("importJsonModal").classList.remove("open");
}

export function processJsonFileObject(file) {
  if (!file) return;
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
      try {
        downloadBlobFile(JSON.stringify(buildFullSnapshot(), null, 2), `Truoc_Khi_Khoi_Phuc_${new Date().toISOString().slice(0, 19).replace(/[:T]/g, "-")}.json`, "application/json;charset=utf-8");
      } catch {}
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
        try { auditLog("Khôi phục tháng từ file", `${fileMonths.join(", ")} • ${file.name || ""}`); } catch {}
        markLocalUpdatedAndSync();
        if (cloudUser) attachCloudRealtimeListeners();
        closeImportJsonModal();
        uiAlert(`Khôi phục thành công tháng: ${fileMonths.join(", ")} (các tháng khác giữ nguyên).`);
        return;
      }
      if (blockCloudRestoreIfNotAdmin()) return;
      applyFullSnapshot(parsed);
      try { auditLog("Khôi phục từ file sao lưu", String(file.name || "")); } catch {}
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
    downloadBlobFile(JSON.stringify(one, null, 2), `Truoc_Khi_Xoa_Thang_${mk}_${new Date().toISOString().slice(0, 19).replace(/[:T]/g, "-")}.json`, "application/json;charset=utf-8");
  } catch {}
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
  try { auditLog("Xóa toàn bộ dữ liệu tháng", mk); } catch {}
  uiAlert(`Đã xóa toàn bộ dữ liệu tháng ${mk}. File sao lưu trước khi xóa đã được tải về máy.`);
}

// nút "Tải bản sao lưu" trên dải nhắc sao lưu tháng.
export function downloadBannerMonthBackup() { return downloadMonthBackup(monthBackupBannerTarget); }
