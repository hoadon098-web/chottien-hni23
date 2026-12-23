// Tiện ích nhẹ của nhóm xuất/lưu trữ nằm ở Core để màn hình ngày, đồng bộ Cloud và thanh nhắc sao lưu
// hoạt động mà không cần tải sớm chunk-export.js (~120KB).
import { getCloudNowMs } from "../cloud-sync/01-cloud-config-core.js";
import { saveDB } from "../core/01-save-db.js";
import { calcDay, ensureMonth } from "../core/02-month-day-calc.js";
import { callChunkFn, ensureChunkLoaded, getChunkFnSync } from "../core/chunk-loader.js";
import { getCloudStoreId, getSavedCloudConfig, safeStorageSet } from "../core/cloud-config.js";
import { lsGet, swallow } from "../core/diag.js";
import { setHtml } from "../core/safe-html.js";
import { isRealStaffAccount, isStaffCloudAccount } from "../core/session-role.js";
import { uiConfirm } from "../core/ui-dialogs.js";
import { showQuickToast } from "../core/ui-toast.js";
import { BM_ROWS, DV_ROWS } from "../pure/app-constants.js";
import { AUTO_PRUNE_PREF_KEY, CLOUD_BACKUP_WARN_BYTES, CLOUD_DAILY_BACKUP_LIMIT_BYTES, CLOUD_FREE_LIMIT_BYTES, CLOUD_USAGE_KEY, CLOUD_WARN_RATIO, MONTH_BACKUP_LOG_KEY, MONTH_BACKUP_SNOOZE_KEY, PRUNE_KEEP_RECENT_MONTHS } from "../pure/app-keys.js";
import { isValidMonthKey } from "../pure/data-sanitize.js";
import { vnDateParts } from "../pure/format-vn.js";
import { extractBccsUserInfo, normalizeStr } from "../pure/report-text.js";
import { cloudUser, fbDb } from "../state/cloud-sync.js";
import { db } from "../state/core.js";
import { autoPruneBootDone, monthBackupBannerTarget, monthBackupCloudChecked, monthBackupMigrated, setAutoPruneBootDone, setMonthBackupBannerTarget } from "../state/print-export-storage.js";
import { managerPreviewStaffMode } from "../state/undo-auth-admin.js";
import { hasMeaningfulData } from "./07-folder-sync-portable.js";

/** * @param {number} idx @param {HniStaff | null} st */
export function getStaffFullDisplayName(st, idx) {
  if (!st) return "";
  if (st.fullName && String(st.fullName).trim()) return String(st.fullName).trim();
  const bccsInfo = extractBccsUserInfo(st.bccs || "");
  if (bccsInfo && bccsInfo.fullName) return bccsInfo.fullName.trim();
  const rawBccs = (st.bccs || "").trim();
  if (rawBccs) {
    const dashParts = rawBccs.split(/\s+-\s+/);
    if (dashParts.length > 1 && /[a-zA-ZÀ-ỹ]{2,}/.test(dashParts[dashParts.length - 1])) {
      return dashParts[dashParts.length - 1].trim();
    }
    if (!rawBccs.includes("|") && !rawBccs.includes("_") && /[a-zA-ZÀ-ỹ]{2,}/.test(rawBccs)) {
      return rawBccs;
    }
  }
  /** @type {Record<string, string>} */
  const shortMap = {
    "toán": "Lê Ngọc Toán",
    "thắng": "Phạm Văn Thắng",
    "trang": "Nguyễn Thu Trang",
    "dũng béo": "Chu Việt Dũng",
    "dũng": "Chu Việt Dũng",
    "phương": "Đinh Thanh Phương",
    "đức anh": "Nguyễn Đức Anh"
  };
  const lowName = normalizeStr(st.name || "");
  if (shortMap[lowName]) return shortMap[lowName];
  return (st.name || `Nhân viên ${idx + 1}`).trim();
}

/** @param {number} dayNum */
export function getHandoverActiveStaffIndices(dayNum) {
  const m = ensureMonth();
  const d = m.days[dayNum];
  const c = calcDay(dayNum);
  const active = [];
  for (let s = 0; s < 9; s++) {
    const bm = Math.round(Number(c.bmCash[s]) || 0);
    const dv = Math.round(Number(c.dvCash[s]) || 0);
    const nop = Math.round(Number(c.staffNop[s]) || 0);
    const hasAnyVal = [...BM_ROWS, ...DV_ROWS].some(r => Math.round(Number(d.vals[r.key]?.[s]) || 0) !== 0);
    const hasDenom = (d.staffDenoms?.[s] || []).some(cnt => (Number(cnt) || 0) > 0);
    if (bm === 0 && dv === 0 && nop === 0 && !hasAnyVal && !hasDenom) continue;
    active.push(s);
  }
  return active;
}

export function isAutoPruneOldMonthsEnabled() {
  try { return lsGet(AUTO_PRUNE_PREF_KEY) !== "0"; } catch { return true; }
}
/** @param {boolean} enabled */
export function setAutoPruneOldMonthsEnabled(enabled) {
  safeStorageSet(AUTO_PRUNE_PREF_KEY, enabled ? "1" : "0");
  renderMonthBackupBanner();
  if (document.getElementById("monthBackupModal")?.classList.contains("open")) {
    const fn = getChunkFnSync("export", "renderMonthBackupModalBody");
    if (fn) fn();
  }
}

/** @param {string} mk @param {Date} [refDate] */
export function monthAgeInMonths(mk, refDate) {
  if (!isValidMonthKey(mk)) return -1;
  const parts = String(mk).split("-");
  const y = parseInt(parts[0], 10);
  const m = parseInt(parts[1], 10);
  const vn = vnDateParts(refDate != null ? refDate : getCloudNowMs());
  return (vn.year - y) * 12 + (vn.month - m);
}

/** @param {string} key @param {unknown} fallback */
export function readJsonLS(key, fallback) {
  try { const v = JSON.parse(lsGet(key) || "null"); return (v && typeof v === "object") ? v : fallback; } catch { return fallback; }
}
export function getMonthBackupLog() { return readJsonLS(MONTH_BACKUP_LOG_KEY, {}); }
/** @param {string} mk @param {boolean} [localOnly] */
export function markMonthBackedUp(mk, localOnly) {
  const ts = Date.now();
  const log = getMonthBackupLog(); log[mk] = log[mk] || ts;
  safeStorageSet(MONTH_BACKUP_LOG_KEY, JSON.stringify(log));
  if (localOnly) return;
  try {
    if (db && db[mk] && typeof db[mk] === "object" && !(Number(db[mk].backedUpAt) > 0) && !isStaffCloudAccount()) {
      db[mk].backedUpAt = ts;
      saveDB(`${mk}/meta`);
    }
  } catch (e) { swallow(e, "00-export-core-helpers:105"); }
}
/** @param {string} mk */
export function isMonthBackedUp(mk) {
  if (getMonthBackupLog()[mk]) {
    if (!monthBackupMigrated.has(mk) && db && db[mk] && !(Number(db[mk].backedUpAt) > 0) && !isStaffCloudAccount()) {
      monthBackupMigrated.add(mk);
      setTimeout(() => { try { if (!(Number(db[mk].backedUpAt) > 0)) { db[mk].backedUpAt = getMonthBackupLog()[mk] || Date.now(); saveDB(`${mk}/meta`); } } catch (e) { swallow(e, "00-export-core-helpers:111"); } }, 0);
    }
    return true;
  }
  try { if (db && db[mk] && Number(db[mk].backedUpAt) > 0) { markMonthBackedUp(mk, true); return true; } } catch (e) { swallow(e, "00-export-core-helpers:115"); }
  return false;
}
/** @param {string} mk */
export async function checkMonthBackedUpOnCloud(mk) {
  if (monthBackupCloudChecked.has(mk) || !fbDb || !cloudUser || isRealStaffAccount()) return;
  monthBackupCloudChecked.add(mk);
  try {
    const cfg = getSavedCloudConfig();
    const v = (await fbDb.ref(`stores/${getCloudStoreId(cfg)}/months/${mk}/meta/payload`).once("value")).val();
    const meta = typeof v === "string" ? JSON.parse(v) : null;
    if (meta && Number(meta.backedUpAt) > 0) { markMonthBackedUp(mk, true); renderMonthBackupBanner(); }
    if (meta && Number(meta.prunedAt) > 0 && db && db[mk]) { db[mk].prunedAt = Number(meta.prunedAt); }
  } catch (e) { swallow(e, "00-export-core-helpers:127"); }
}
export async function confirmMonthAlreadyBackedUp() {
  const mk = monthBackupBannerTarget;
  if (!isValidMonthKey(mk)) return;
  if (!(await uiConfirm(`Xác nhận ĐÃ CÓ file sao lưu tháng ${mk.split("-")[1]}/${mk.split("-")[0]} cất trên máy?\n\nWeb sẽ không nhắc tháng này nữa (trên mọi máy đăng nhập Cloud).`))) return;
  markMonthBackedUp(mk);
  renderMonthBackupBanner();
  if (document.getElementById("monthBackupModal")?.classList.contains("open")) {
    const fn = getChunkFnSync("export", "renderMonthBackupModalBody");
    if (fn) fn();
  }
}
export function getCloudUsageInfo() {
  const u = readJsonLS(CLOUD_USAGE_KEY, {});
  if (!u.months || typeof u.months !== "object") u.months = {};
  if (!Array.isArray(u.monthKeys)) u.monthKeys = [];
  return u;
}
/** @param {string} u */
export function saveCloudUsageInfo(u) { safeStorageSet(CLOUD_USAGE_KEY, JSON.stringify(u)); }
/** @param {unknown} monthVal @param {string | number} mk */
export function recordCloudMonthSize(mk, monthVal) {
  if (!isValidMonthKey(mk)) return;
  const u = getCloudUsageInfo();
  if (monthVal) {
    u.months[mk] = JSON.stringify(monthVal).length;
    if (!u.monthKeys.includes(mk)) u.monthKeys.push(mk);
  } else {
    delete u.months[mk];
    u.monthKeys = u.monthKeys.filter((/** @type {string} */ k) => k !== mk);
  }
  saveCloudUsageInfo(u);
}
/** @param {number} date */
export function prevMonthKeyOf(date) {
  const vn = vnDateParts(date != null ? date : getCloudNowMs());
  let y = vn.year, m = vn.month - 1;
  if (m === 0) { m = 12; y--; }
  return `${y}-${String(m).padStart(2, "0")}`;
}
/** @param {number | undefined} b */
export function fmtBytesVN(b) {
  const n = Number(b) || 0;
  if (n >= 1024 * 1024 * 1024) return (n / 1024 / 1024 / 1024).toFixed(2).replace(".", ",") + " GB";
  if (n >= 1024 * 1024) return (n / 1024 / 1024).toFixed(1).replace(".", ",") + " MB";
  return Math.max(1, Math.round(n / 1024)) + " KB";
}
/** @param {string} mk */
export function monthHasLocalData(mk) {
  try { return !!(db && db[mk] && hasMeaningfulData({ [mk]: db[mk] })); } catch { return false; }
}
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
export function getCloudUsageEstimate() {
  const u = getCloudUsageInfo();
  const keys = u.monthKeys.length ? u.monthKeys : Object.keys(u.months);
  const measured = keys.filter((/** @type {string} */ k) => Number(u.months[k]) > 0);
  const avg = measured.length ? measured.reduce((/** @type {number} */ a, /** @type {string} */ k) => a + Number(u.months[k]), 0) / measured.length : 0;
  const total = keys.reduce((/** @type {number} */ a, /** @type {string} */ k) => a + (Number(u.months[k]) > 0 ? Number(u.months[k]) : avg), 0);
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
  const nowMs = getCloudNowMs();
  const prevMk = prevMonthKeyOf(nowMs);
  const [py, pm] = prevMk.split("-");
  const prevHasData = monthHasLocalData(prevMk) || est.keys.includes(prevMk);
  const needPrev = prevHasData && !isMonthBackedUp(prevMk);
  if (needPrev && !monthHasLocalData(prevMk)) checkMonthBackedUpOnCloud(prevMk);
  const todayStr = vnDateParts(nowMs).isoDate;
  const snoozed = lsGet(MONTH_BACKUP_SNOOZE_KEY) === todayStr;
  const unprunedOld = est.oldMonths.filter(k => !(db && db[k] && Number(db[k].prunedAt) > 0));
  if (pruneBtn) pruneBtn.style.display = unprunedOld.length ? "inline-flex" : "none";

  if ((est.ratio >= CLOUD_WARN_RATIO || est.backupWarn) && !snoozed) {
    const oldest = est.keys.find((/** @type {string} */ k) => !isMonthBackedUp(k)) || est.oldMonths[0] || est.keys[0] || prevMk;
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
  safeStorageSet(MONTH_BACKUP_SNOOZE_KEY, vnDateParts(getCloudNowMs()).isoDate);
  renderMonthBackupBanner();
}
export function downloadBannerMonthBackup() {
  return callChunkFn("export", "downloadMonthBackup", monthBackupBannerTarget);
}
export async function maybeAutoPruneOldMonthsOnBoot() {
  if (autoPruneBootDone || isRealStaffAccount() || managerPreviewStaffMode || !fbDb || !cloudUser || !navigator.onLine) return;
  if (!isAutoPruneOldMonthsEnabled()) return;
  setAutoPruneBootDone(true);
  try {
    const keys = await refreshCloudMonthKeys();
    const list = (keys || getCloudUsageInfo().monthKeys || []).filter((/** @type {string} */ k) => monthAgeInMonths(k) >= PRUNE_KEEP_RECENT_MONTHS);
    if (!list.length) return;
    const ready = [];
    for (const mk of list) {
      if (db && db[mk] && Number(db[mk].prunedAt) > 0) continue;
      if (!isMonthBackedUp(mk)) await checkMonthBackedUpOnCloud(mk);
      if (isMonthBackedUp(mk)) ready.push(mk);
    }
    if (!ready.length) return;
    await ensureChunkLoaded("export");
    let totalSaved = 0;
    let okCount = 0;
    for (const mk of ready) {
      const r = await callChunkFn("export", "pruneOldMonthData", mk, { autoDownloadIfNeeded: false, silent: true });
      if (r && r.ok && r.savedBytes > 0) { okCount++; totalSaved += r.savedBytes; }
    }
    if (okCount > 0) {
      showQuickToast(`🧹 Tự động nén ${okCount} tháng cũ (>3 tháng, đã sao lưu) — tiết kiệm ${fmtBytesVN(totalSaved)} trên Cloud`);
    }
  } catch (err) {
    console.warn("maybeAutoPruneOldMonthsOnBoot:", err);
  }
}
