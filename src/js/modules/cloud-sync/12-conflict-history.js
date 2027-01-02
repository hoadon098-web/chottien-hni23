// V18.3: XUNG ĐỘT & LỊCH SỬ SỬA — phần đồng bộ "nói rõ" với người dùng.
//   1. Xung đột thật (máy này và máy khác cùng sửa 1 ô ra 2 số khác nhau) -> báo ngay + lưu bản ghi (máy + Cloud).
//   2. Bản cất khi Cloud thay thế số của máy này (ngày bị khóa / bị xóa / bị từ chối) -> cũng lên Cloud, Quản lý xem từ máy khác.
//   3. Màn hình so sánh "Hiện tại" ↔ "Máy ghi nhận" ↔ "Cloud lúc đó", bấm chọn số đúng cho từng ô.
//   4. Lịch sử sửa từng ngày trên Cloud (ai đổi ô nào, từ bao nhiêu thành bao nhiêu) + hoàn tác.
//   5. Cảnh báo dữ liệu chờ gửi quá lâu.
// Dữ liệu trên Firebase: stores/$s/conflicts/$mk/$id và stores/$s/history/$mk/$dk/$pushId (xem src/firebase.rules.json).
import { getMonthKey } from "../core/01-core-dialogs-state.js";
import { getCloudStoreId, getSavedCloudConfig, safeStorageSet } from "../core/cloud-config.js";
import { lsGet, swallow } from "../core/diag.js";
import { isStaffCloudAccount } from "../core/session-role.js";
import { showQuickToast } from "../core/ui-toast.js";
import { CLOUD_CLIENT_ID, CLOUD_CONFLICT_DISMISSED_KEY, CLOUD_CONFLICT_SEEN_KEY, CLOUD_CONFLICT_STORAGE_KEY } from "../pure/app-keys.js";
import { isValidDayKey, isValidMonthKey } from "../pure/data-sanitize.js";
import { vnDateParts } from "../pure/format-vn.js";
import { diffDayCells, findDayCellConflicts, packDayCells, readDayCell, unpackDayCells } from "../pure/sync-conflicts.js";
import { extractDayForCloud } from "../pure/sync-core.js";
import { cloudConflictRemoteList, cloudConnected, cloudForceOverwriteKeys, cloudInFlightKeys, cloudOversizedDays, cloudLoadedMonths, cloudPendingSinceTs, cloudPushInFlight, cloudPushNeedsRetry, cloudStaleWarnedTs, fbDb, setCloudConflictRemoteList, setCloudPendingSinceTs, setCloudStaleWarnedTs, needDb } from "../state/cloud-sync.js";
import { cloudServerRole, cloudUser, managerPreviewStaffMode, needUser } from "../state/session.js";
import { cloudPendingDirtyKeys, db } from "../state/core.js";
import { displayLoginName } from "../pure/login-name.js";
import { readPendingResetMonths } from "../core/cloud-pending.js";
import { getCloudNowMs, getCloudServerTimestamp } from "../core/cloud-clock.js";
import { getCloudConflictBackups } from "./03-conflict-backup.js";
import { isEmptyFalseBackup } from "../pure/sync-lost-edits.js";

export const CONFLICT_LOCAL_KEEP = 30;
export const HISTORY_KEEP_PER_DAY = 40;
export const HISTORY_CONFLICT_KEEP_MONTHS = 6;
export const PENDING_STALE_MS = 5 * 60 * 1000;

const storeIdNow = () => { try { return getCloudStoreId(getSavedCloudConfig()) || ""; } catch { return ""; } };
const canUseCloud = () => !!(fbDb && cloudUser && !managerPreviewStaffMode);
const isManagerLike = () => { try { return !isStaffCloudAccount(); } catch { return false; } };
export function newConflictRecordId() {
  return `${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`.replace(/[^a-z0-9_]/g, "");
}
/** @param {number} ts */
const vnTime = (ts) => new Date(Number(ts) || Date.now()).toLocaleString("vi-VN", { timeZone: "Asia/Ho_Chi_Minh", hour12: false });
/** @param {string} mk @param {string | number} dk */
const dayLabel = (mk, dk) => `${dk}/${String(mk || "").slice(5)}`;

// ---------- Bản ghi trên máy ----------
/**
 * @param {CloudConflictRecord[]} list
 */
export function writeLocalConflictList(list) {
  while (list.length > CONFLICT_LOCAL_KEEP) list.shift();
  safeStorageSet(CLOUD_CONFLICT_STORAGE_KEY, JSON.stringify(list));
}

// Gửi 1 bản ghi xung đột / bản cất lên Cloud để Quản lý xem được từ máy khác (lỗi mạng thì chỉ giữ trên máy).
/**
 * @param {CloudConflictRecord} rec
 */
export function uploadConflictRecordToCloud(rec) {
  if (!canUseCloud() || !rec || !isValidMonthKey(rec.mk) || !isValidDayKey(String(rec.dk))) return null;
  const sid = storeIdNow();
  if (!sid || !/^[a-z0-9_]{6,40}$/.test(String(rec.id || ""))) return null;
  /** @type {Record<string, unknown>} */
  const node = {
    at: getCloudServerTimestamp(), by: String(needUser().email || ""), dk: String(rec.dk),
    reason: String(rec.reason || "").slice(0, 300), kind: rec.kind === "conflict" ? "conflict" : "backup", clientId: CLOUD_CLIENT_ID
  };
  if (Array.isArray(rec.cells) && rec.cells.length) node.cells = packDayCells(rec.cells);
  if (rec.chk) node.chk = true;
  if (rec.day) {
    const dayStr = JSON.stringify(rec.day);
    if (dayStr.length <= 490000) node.day = dayStr;
  }
  return needDb().ref(`stores/${sid}/conflicts/${rec.mk}/${rec.id}`).set(node).then(() => markConflictUploaded(rec.id)).catch((err) => console.warn("Không gửi được bản xung đột lên Cloud:", err));
}

/** @param {string} id */
function markConflictUploaded(id) {
  const list = getCloudConflictBackups();
  const r = list.find(x => x && x.id === id);
  if (r) { r.up = true; writeLocalConflictList(list); }
}

// ---------- Bản ghi đã bấm "Xong, ẩn" ----------
/** @returns {string[]} */
function readDismissedIds() {
  try { const a = JSON.parse(lsGet(CLOUD_CONFLICT_DISMISSED_KEY) || "[]"); return Array.isArray(a) ? a.map(String) : []; } catch { return []; }
}
/** @param {CloudConflictRecord} r */
export const conflictKeyOf = (r) => r.id || `${r.mk}_${r.dk}_${r.ts}`;

// V27.0: ẩn hẳn 1 bản ghi: nhớ mã đã ẩn, bỏ khỏi máy và xóa trên Cloud. Trước đây bấm ẩn khi danh sách Cloud chưa tải xong
// (hoặc đang mất mạng) thì bản trên Cloud còn nguyên, mở lại app là hiện lại.
/** @param {CloudConflictRecord} rec */
export async function dropConflictRecord(rec) {
  const key = conflictKeyOf(rec);
  safeStorageSet(CLOUD_CONFLICT_DISMISSED_KEY, JSON.stringify([...readDismissedIds().filter(x => x !== key), key].slice(-300)));
  writeLocalConflictList(getCloudConflictBackups().filter(r => conflictKeyOf(r) !== key));
  setCloudConflictRemoteList((cloudConflictRemoteList || []).filter(r => r.id !== rec.id));
  updateConflictBadge();
  await removeConflictFromCloud(rec);
}
/** @param {{ id: string, mk: string }} rec */
async function removeConflictFromCloud(rec) {
  const sid = storeIdNow();
  if (!canUseCloud() || !isManagerLike() || !sid || !isValidMonthKey(rec.mk) || !/^[a-z0-9_]{1,40}$/.test(String(rec.id || ""))) return;
  try { await needDb().ref(`stores/${sid}/conflicts/${rec.mk}/${rec.id}`).remove(); } catch (e) { swallow(e, "12-conflict-history:drop"); }
}

// V27.0: bản cất báo nhầm (toàn 0đ, hoặc đã giống số đang dùng) thì tự dọn. Bản có số khác thật thì giữ để Quản lý xem.
// V30.2: xét mọi bản cất. Trước đây bản do V27.0 trở đi tạo (có dấu chk) bị bỏ qua, nên báo nhầm kiểu mới không bao giờ tự mất.
// Tháng chưa mở trên máy (vd vừa sang tháng mới) thì so với ngày đang có trên Cloud.
/** @param {CloudConflictRecord} r @param {Map<string, unknown>} cloudDays ngày đã đọc từ Cloud trong lượt này */
async function isFalseBackup(r, cloudDays) {
  if (r.kind === "conflict" || !r.day) return false;
  if (cloudLoadedMonths.has(r.mk)) return isEmptyFalseBackup(r.day, db?.[r.mk]?.days?.[r.dk]);
  const key = `${r.mk}/days/${r.dk}`;
  if (!cloudDays.has(key)) {
    try {
      const node = (await needDb().ref(`stores/${storeIdNow()}/months/${key}`).once("value")).val();
      cloudDays.set(key, node && typeof node.payload === "string" ? JSON.parse(node.payload) : null);
    } catch (e) { swallow(e, "12-conflict-history:live-day"); cloudDays.set(key, null); }
  }
  return isEmptyFalseBackup(r.day, cloudDays.get(key));
}
async function dropFalseBackups() {
  const cloudDays = new Map();
  for (const r of getAllConflictRecords()) if (await isFalseBackup(r, cloudDays)) await dropConflictRecord(r);
}

// Gọi ngay sau khi 1 bản ghi được lưu trên máy (saveCloudConflictBackup / recordDayCellConflicts).
/**
 * @param {CloudConflictRecord} rec
 */
export function afterConflictRecordSaved(rec) {
  try { uploadConflictRecordToCloud(rec); } catch (e) { console.warn(e); }
  updateConflictBadge();
  if (!rec || managerPreviewStaffMode) return;
  if (rec.kind === "conflict") {
    showQuickToast(`⚠️ Ngày ${dayLabel(rec.mk, rec.dk)}: máy khác cũng vừa sửa ${(rec.cells || []).length} ô ra số khác — đang giữ số của máy này. Bấm nút ⚠️ Xung đột để xem và chọn số đúng.`);
  } else if (isManagerLike()) {
    showQuickToast(`⛑️ Ngày ${dayLabel(rec.mk, rec.dk)}: đã cất bản của máy này (${String(rec.reason || "").slice(0, 80)}). Xem ở nút ⚠️ Xung đột.`);
  }
}

// Xung đột THẬT phát hiện lúc gộp 3 chiều (xem findDayCellConflicts).
/**
 * @param {string} mk
 * @param {string} dk
 * @param {HniDayCell[]} cells
 * @param {string} reason
 */
export function recordDayCellConflicts(mk, dk, cells, reason) {
  if (!Array.isArray(cells) || !cells.length || managerPreviewStaffMode) return null;
  const list = getCloudConflictBackups();
  const sig = packDayCells(cells);
  // Cùng 1 xung đột có thể được thấy ở cả bộ nghe realtime lẫn lượt gửi -> chỉ lưu 1 lần trong 10 phút.
  if (list.some(r => r && r.kind === "conflict" && r.mk === mk && String(r.dk) === String(dk) && r.sig === sig && Date.now() - (Number(r.ts) || 0) < 600000)) return null;
  const rec = {
    id: newConflictRecordId(), ts: Date.now(), time: vnTime(Date.now()), mk, dk: String(dk),
    reason: String(reason || "Máy khác cũng vừa sửa các ô này"), who: (cloudUser && cloudUser.email) ? cloudUser.email : "",
    kind: "conflict", cells: cells.slice(0, 80), sig
  };
  list.push(rec);
  writeLocalConflictList(list);
  afterConflictRecordSaved(rec);
  return rec;
}

// Bộ nghe realtime vừa gộp bản Cloud mới vào ngày máy này đang sửa dở (base -> local và base -> remote).
/**
 * @param {string} mk
 * @param {string} dk
 * @param {unknown} baseObj
 * @param {unknown} localObj
 * @param {unknown} remoteObj
 * @param {number | number[] | null | undefined} staffSlotsOpt
 * @param {string | null | undefined} remoteBy
 */
export function noteRemoteMergeConflicts(mk, dk, baseObj, localObj, remoteObj, staffSlotsOpt, remoteBy) {
  try {
    const slots = staffSlotsOpt === null || staffSlotsOpt === undefined ? null : (Array.isArray(staffSlotsOpt) ? staffSlotsOpt : [staffSlotsOpt]);
    const cells = findDayCellConflicts(baseObj, localObj, remoteObj, slots);
    if (!cells.length) return null;
    const who = remoteBy ? ` (${displayLoginName(String(remoteBy))})` : "";
    return recordDayCellConflicts(mk, dk, cells, `Máy khác${who} cũng vừa sửa các ô này ra số khác — bản lưu đang giữ số của máy này.`);
  } catch (e) { console.warn("noteRemoteMergeConflicts", e); return null; }
}

// ---------- Huy hiệu "⚠️ Xung đột" trên thanh đầu trang ----------
function readSeenTs() { return Number(lsGet(CLOUD_CONFLICT_SEEN_KEY) || 0) || 0; }
export function getAllConflictRecords() {
  const byId = new Map();
  for (const r of getCloudConflictBackups()) if (r && r.mk) byId.set(r.id || `${r.mk}_${r.dk}_${r.ts}`, { ...r, src: "local" });
  for (const r of cloudConflictRemoteList || []) {
    if (!r || !r.id) continue;
    if (byId.has(r.id)) byId.get(r.id).onCloud = true;
    else byId.set(r.id, { ...r, src: "cloud", onCloud: true });
  }
  return [...byId.values()].sort((a, b) => (Number(b.ts) || 0) - (Number(a.ts) || 0));
}
export function countUnseenConflicts() {
  const seen = readSeenTs();
  return getAllConflictRecords().filter(r => (Number(r.ts) || 0) > seen).length;
}
export function updateConflictBadge() {
  const btn = document.getElementById("btnConflictCenter");
  const lbl = document.getElementById("lblConflictCount");
  const total = getAllConflictRecords().length;
  if (lbl) lbl.textContent = String(total);
  if (!btn) return;
  const unseen = countUnseenConflicts();
  const show = total > 0 && isManagerLike();
  btn.hidden = !show;
  btn.classList.toggle("has-unseen", unseen > 0);
  const cnt = btn.querySelector(".conflict-badge-count");
  if (cnt) cnt.textContent = String(unseen > 0 ? unseen : total);
  btn.title = unseen > 0 ? `${unseen} xung đột / bản cất mới chưa xem` : `${total} xung đột / bản cất đã lưu`;
}

// Tải các bản ghi trên Cloud của tháng đang xem + tháng trước (chỉ Quản lý / Admin đọc được).
export async function loadCloudConflictRecords() {
  if (!canUseCloud() || !isManagerLike()) return [];
  const sid = storeIdNow();
  const mk = getMonthKey();
  const [y, m] = mk.split("-").map(Number);
  const prev = m === 1 ? `${y - 1}-12` : `${y}-${String(m - 1).padStart(2, "0")}`;
  const out = [];
  const dismissed = new Set(readDismissedIds());
  /** @type {Map<string, Set<string>>} tháng đã đọc đủ -> mã còn trên Cloud */
  const complete = new Map();
  for (const k of [mk, prev]) {
    try {
      const snap = await needDb().ref(`stores/${sid}/conflicts/${k}`).limitToLast(40).once("value");
      const val = snap.val() || {};
      if (Object.keys(val).length < 40) complete.set(k, new Set(Object.keys(val)));
      for (const [id, n] of Object.entries(val)) {
        if (!n || typeof n !== "object") continue;
        if (dismissed.has(id)) { removeConflictFromCloud({ id, mk: k }); continue; } // lần ẩn trước chưa xóa được trên Cloud
        let day = null;
        try { day = n.day ? JSON.parse(n.day) : null; } catch (e) { swallow(e, "12-conflict-history:148"); }
        out.push({ id, mk: k, dk: String(n.dk || ""), ts: Number(n.at) || 0, time: vnTime(n.at), reason: String(n.reason || ""), who: String(n.by || ""), kind: n.kind === "conflict" ? "conflict" : "backup", cells: unpackDayCells(n.cells), day, chk: n.chk === true });
      }
    } catch (err) { console.warn("Không đọc được bản xung đột trên Cloud:", err); }
  }
  setCloudConflictRemoteList(out);
  // Máy khác đã bấm "Xong, ẩn" (Cloud không còn bản này) -> máy này cũng thôi báo.
  const local = getCloudConflictBackups();
  const kept = local.filter(r => !(r && r.up && complete.has(r.mk) && !complete.get(r.mk)?.has(r.id)));
  if (kept.length !== local.length) writeLocalConflictList(kept);
  await dropFalseBackups();
  updateConflictBadge();
  return cloudConflictRemoteList;
}

// ---------- Lịch sử sửa từng ngày ----------
// changes: danh sách ô đã đổi (diffDayCells). kind: "ql" (Quản lý ghi ngày) | "nv<cột>" (NV gửi cột của mình).
/**
 * @param {string} mk
 * @param {string} dk
 * @param {HniDayCell[]} changes
 * @param {string} kind
 */
export function appendDayHistoryEntry(mk, dk, changes, kind) {
  if (!canUseCloud() || !Array.isArray(changes) || !changes.length) return null;
  if (!isValidMonthKey(mk) || !isValidDayKey(String(dk))) return null;
  const sid = storeIdNow();
  const ref = needDb().ref(`stores/${sid}/history/${mk}/${dk}`);
  const entry = { at: getCloudServerTimestamp(), by: String(needUser().email || ""), kind: String(kind || "ql").slice(0, 12), n: changes.length, changes: packDayCells(changes), clientId: CLOUD_CLIENT_ID };
  return ref.push(entry).then(() => {
    if (isManagerLike()) return pruneDayHistory(ref);
    return null;
  }).catch((err) => console.warn("Không ghi được lịch sử sửa:", err));
}

/**
 * @param {FbReference} ref
 */
export async function pruneDayHistory(ref) {
  const snap = await ref.once("value");
  const keys = Object.keys(snap.val() || {}).sort();
  if (keys.length <= HISTORY_KEEP_PER_DAY + 10) return 0;
  /** @type {Record<string, unknown>} */
  const upd = {};
  keys.slice(0, keys.length - HISTORY_KEEP_PER_DAY).forEach(k => { upd[k] = null; });
  await ref.update(upd);
  return Object.keys(upd).length;
}

// Ghi lịch sử sau khi Quản lý ghi xong 1 ngày: chỉ những ô máy này đổi (base -> local) và bản gộp giữ đúng số đó.
/**
 * @param {CloudDirtyDayItem} item
 * @param {string} finalMergedStr
 */
export function noteManagerDayCommitted(item, finalMergedStr) {
  try {
    const base = item.baseStr ? JSON.parse(item.baseStr) : {};
    let merged = null;
    try { merged = extractDayForCloud(JSON.parse(finalMergedStr)); } catch (e) { swallow(e, "12-conflict-history:187"); }
    const changes = diffDayCells(base, item.localObj).filter(c => !merged || readDayCell(merged, c) === c.to);
    appendDayHistoryEntry(item.mk, item.dk, changes, "ql");
  } catch (e) { console.warn("noteManagerDayCommitted", e); }
}
/**
 * @param {CloudDirtyDayItem} item
 * @param {unknown} baseObj
 * @param {number} s
 */
export function noteStaffSlotCommitted(item, baseObj, s) {
  try { appendDayHistoryEntry(item.mk, item.dk, diffDayCells(baseObj, item.localObj, [s]), `nv${s + 1}`); } catch (e) { console.warn(e); }
}

// ---------- Cảnh báo dữ liệu chờ gửi ----------
export function pendingCloudCount() {
  const keys = new Set();
  let hasAll = false;
  cloudPendingDirtyKeys.forEach(k => {
    if (k === "__ALL__") hasAll = true;
    else if (k) keys.add(k);
  });
  if (typeof cloudInFlightKeys !== "undefined" && cloudInFlightKeys) {
    cloudInFlightKeys.forEach(k => { if (k && k !== "__ALL__") keys.add(k); });
  }
  if (typeof cloudForceOverwriteKeys !== "undefined" && cloudForceOverwriteKeys) {
    cloudForceOverwriteKeys.forEach(k => { if (k && k !== "__ALL__") keys.add(k); });
  }
  cloudOversizedDays.forEach((_, k) => keys.add(k));
  try { readPendingResetMonths().forEach(mk => { if (mk) keys.add(`${mk}/meta`); }); } catch (e) { swallow(e, "12-conflict-history:211"); }
  if (keys.size > 0) return keys.size;
  if (hasAll || cloudPushInFlight || cloudPushNeedsRetry) return 1;
  return 0;
}
// Gọi mỗi lần cập nhật thanh trạng thái Cloud: trả về số phút đã chờ nếu quá 5 phút (0 nếu chưa quá).
/**
 * @param {number} [nowOpt]
 */
export function trackPendingAge(nowOpt) {
  const now = Number(nowOpt) || Date.now();
  const cnt = pendingCloudCount();
  if (!cnt) {
    if (cloudPendingSinceTs) setCloudPendingSinceTs(0);
    return 0;
  }
  if (!cloudPendingSinceTs) setCloudPendingSinceTs(now);
  const age = now - cloudPendingSinceTs;
  if (age < PENDING_STALE_MS) return 0;
  if (!cloudStaleWarnedTs || now - cloudStaleWarnedTs > 15 * 60 * 1000) {
    setCloudStaleWarnedTs(now);
    const why = (cloudConnected && navigator.onLine) ? "Cloud chưa nhận" : "đang mất mạng";
    showQuickToast(`🔴 Còn ${cnt} thay đổi chưa gửi lên Cloud đã ${Math.floor(age / 60000)} phút (${why}). Đừng đóng app hay đăng xuất cho tới khi ô Cloud báo "Đã đồng bộ".`);
  }
  return Math.floor(age / 60000);
}

// Thanh trạng thái tự vẽ lại mỗi 30 giây khi còn thay đổi chờ gửi (để kịp chuyển đỏ sau 5 phút).
const pendingTimer = { id: 0 };
/**
 * @param {() => void} fn
 */
export function schedulePendingRecheck(fn) {
  if (pendingTimer.id || !pendingCloudCount()) return;
  pendingTimer.id = setTimeout(() => { pendingTimer.id = 0; try { fn(); } catch (e) { console.warn(e); } }, 30000);
}
/**
 * @param {number} nowMsOpt
 * @param {number} keepMonthsOpt
 */
export function computeRetentionCutoffMonthKey(nowMsOpt, keepMonthsOpt) {
  const keep = Math.max(1, Math.round(Number(keepMonthsOpt) || HISTORY_CONFLICT_KEEP_MONTHS));
  const vn = vnDateParts(Number(nowMsOpt) || getCloudNowMs());
  let y = vn.year;
  let m = vn.month - (keep - 1);
  while (m < 1) { m += 12; y--; }
  return `${y}-${String(m).padStart(2, "0")}`;
}
/**
 * @param {string | number | boolean} storeId
 * @param {string} branch
 */
async function listStoreBranchMonthKeys(storeId, branch) {
  if (!canUseCloud() || !isManagerLike()) return [];
  const cfg = getSavedCloudConfig();
  if (cfg && cfg.databaseURL && cloudUser && typeof cloudUser.getIdToken === "function") {
    try {
      const token = await cloudUser.getIdToken();
      if (token) {
        const url = new URL(cfg.databaseURL);
        url.pathname = url.pathname.replace(/\/+$/, "") + `/stores/${encodeURIComponent(storeId)}/${branch}.json`;
        url.searchParams.set("shallow", "true");
        url.searchParams.set("auth", token);
        const res = await fetch(url.toString(), { cache: "no-store" });
        if (res.ok) {
          const val = await res.json();
          if (val && typeof val === "object") return Object.keys(val).filter(isValidMonthKey).sort();
          return [];
        }
      }
    } catch (e) { swallow(e, "12-conflict-history:268"); }
  }
  try {
    const snap = await needDb().ref(`stores/${storeId}/${branch}`).once("value");
    const val = snap && snap.val ? snap.val() : null;
    return (val && typeof val === "object") ? Object.keys(val).filter(isValidMonthKey).sort() : [];
  } catch { return []; }
}
/**
 * @param {string} storeId
 * @param {string} branch
 * @param {any[]} agedMonths
 * @param {number} cutoffMsOpt
 */
async function deleteBranchAgedMonthLeaves(storeId, branch, agedMonths, cutoffMsOpt) {
  if (!agedMonths.length) return 0;
  const cutoffMs = Number(cutoffMsOpt) || 0;
  let removed = 0;
  const rootRef = needDb().ref(`stores/${storeId}/${branch}`);
  for (const mk of agedMonths) {
    try {
      const snap = await rootRef.child(mk).once("value");
      const val = snap && snap.val ? snap.val() : null;
      if (!val || typeof val !== "object") continue;
      /** @type {Record<string, unknown>} */
      const upd = {};
      if (branch === "conflicts") {
        Object.keys(val).forEach(id => {
          const rec = val[id];
          if (id && !(cutoffMs > 0 && Number(rec && rec.at) > cutoffMs)) upd[`${mk}/${id}`] = null;
        });
      } else {
        Object.keys(val).forEach(dk => {
          const dayNode = val[dk];
          if (dayNode && typeof dayNode === "object") {
            Object.keys(dayNode).forEach(id => {
              const rec = dayNode[id];
              if (id && !(cutoffMs > 0 && Number(rec && rec.at) > cutoffMs)) upd[`${mk}/${dk}/${id}`] = null;
            });
          }
        });
      }
      const keys = Object.keys(upd);
      for (let i = 0; i < keys.length; i += 200) {
        /** @type {Record<string, unknown>} */
        const chunk = {};
        keys.slice(i, i + 200).forEach(k => { chunk[k] = null; });
        await rootRef.update(chunk);
      }
      removed += keys.length;
    } catch (err) { console.warn(`Không dọn được ${branch}/${mk}:`, err); }
  }
  return removed;
}
/**
 * @param {string} storeIdOpt
 * @param {{ keepMonths?: number, nowMs?: number }} [optsOpt]
 */
export async function pruneAgedCloudHistoryAndConflicts(storeIdOpt, optsOpt) {
  if (!canUseCloud() || !isManagerLike()) return { conflictsRemoved: 0, historyRemoved: 0 };
  const sid = String(storeIdOpt || storeIdNow() || "").trim();
  if (!sid) return { conflictsRemoved: 0, historyRemoved: 0 };
  const nowMs = (optsOpt && Number(optsOpt.nowMs) > 0) ? Number(optsOpt.nowMs) : getCloudNowMs();
  const keepMonths = Math.max(1, Math.round(Number(optsOpt && optsOpt.keepMonths) || HISTORY_CONFLICT_KEEP_MONTHS));
  const cutoffMk = computeRetentionCutoffMonthKey(nowMs, keepMonths);
  const cutoffMs = nowMs - keepMonths * 30 * 86400 * 1000;
  const [cfMonths, histMonths] = await Promise.all([
    listStoreBranchMonthKeys(sid, "conflicts"),
    listStoreBranchMonthKeys(sid, "history")
  ]);
  const [conflictsRemoved, historyRemoved] = await Promise.all([
    deleteBranchAgedMonthLeaves(sid, "conflicts", cfMonths.filter(mk => mk < cutoffMk), cutoffMs),
    deleteBranchAgedMonthLeaves(sid, "history", histMonths.filter(mk => mk < cutoffMk), cutoffMs)
  ]);
  return { conflictsRemoved, historyRemoved };
}

// Quản lý vừa đăng nhập: tải 1 lần các bản xung đột trên Cloud để huy hiệu ⚠️ đếm đúng cả bản từ máy khác,
// đồng thời dọn các tháng quá hạn lưu trữ (> 6 tháng) trên Cloud.
const loadedFor = { uid: "", timer: 0 };
export function resetConflictLoaderState() {
  loadedFor.uid = "";
  if (loadedFor.timer) {
    clearTimeout(loadedFor.timer);
    loadedFor.timer = 0;
  }
}
export function ensureConflictRecordsLoaded() {
  if (!canUseCloud() || !(cloudServerRole === "manager" || cloudServerRole === "region") || !needUser().uid || loadedFor.uid === needUser().uid) return;
  loadedFor.uid = needUser().uid;
  if (loadedFor.timer) clearTimeout(loadedFor.timer);
  loadedFor.timer = setTimeout(() => {
    loadedFor.timer = 0;
    loadCloudConflictRecords().catch(() => {});
    pruneAgedCloudHistoryAndConflicts(storeIdNow()).catch(() => {});
  }, 1500);
}

