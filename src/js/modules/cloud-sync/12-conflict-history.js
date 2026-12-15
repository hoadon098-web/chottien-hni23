// V18.3: XUNG ĐỘT & LỊCH SỬ SỬA — phần đồng bộ "nói rõ" với người dùng.
//   1. Xung đột thật (máy này và máy khác cùng sửa 1 ô ra 2 số khác nhau) -> báo ngay + lưu bản ghi (máy + Cloud).
//   2. Bản cất khi Cloud thay thế số của máy này (ngày bị khóa / bị xóa / bị từ chối) -> cũng lên Cloud, Quản lý xem từ máy khác.
//   3. Màn hình so sánh "Hiện tại" ↔ "Máy ghi nhận" ↔ "Cloud lúc đó", bấm chọn số đúng cho từng ô.
//   4. Lịch sử sửa từng ngày trên Cloud (ai đổi ô nào, từ bao nhiêu thành bao nhiêu) + hoàn tác.
//   5. Cảnh báo dữ liệu chờ gửi quá lâu.
// Dữ liệu trên Firebase: stores/$s/conflicts/$mk/$id và stores/$s/history/$mk/$dk/$pushId (xem src/firebase.rules.json).
import { CLOUD_CLIENT_ID, CLOUD_CONFLICT_SEEN_KEY, CLOUD_CONFLICT_STORAGE_KEY } from "../pure/app-keys.js";
import { isValidDayKey, isValidMonthKey } from "../pure/data-sanitize.js";
import { extractDayForCloud } from "../pure/sync-core.js";
import { describeDayCell, diffDayCells, findDayCellConflicts, formatDayCellValue, packDayCells, readDayCell, unpackDayCells, writeDayCell } from "../pure/sync-conflicts.js";
import { getDayStaffName } from "../pure/day-staff.js";
import { getCloudServerTimestamp } from "./01-cloud-config-core.js";
import { getCloudStoreId, getSavedCloudConfig } from "./02-firebase-sdk-session.js";
import { getCloudConflictBackups } from "./03-conflict-backup.js";
import { cloudConflictRemoteList, cloudConnected, cloudPendingSinceTs, cloudStaleWarnedTs, cloudUser, fbDb, setCloudConflictRemoteList, setCloudPendingSinceTs, setCloudStaleWarnedTs } from "../state/cloud-sync.js";
import { cloudPendingDirtyKeys, currentTab, db } from "../state/core.js";
import { cloudServerRole, managerPreviewStaffMode } from "../state/undo-auth-admin.js";
import { getMonthKey, safeStorageSet, saveDB } from "../core/01-core-dialogs-state.js";
import { escXml, showQuickToast } from "../print-export-storage/03-export-excel-json.js";
import { isStaffCloudAccount } from "../undo-auth-admin/06-staff-code-unlock.js";
import { displayLoginName } from "../undo-auth-admin/02-roles-login-session.js";
import { auditLog } from "../undo-auth-admin/04-late-submits-audit-backup.js";
import { safeRenderApp } from "../data-mutations/04-data-mutations.js";
import { setHtml } from "../core/safe-html.js";

export const CONFLICT_LOCAL_KEEP = 30;
export const HISTORY_KEEP_PER_DAY = 40;
export const PENDING_STALE_MS = 5 * 60 * 1000;
const MODAL_ID = "conflictCenterModal";
let historyView = { mk: "", dk: "", rows: [], loading: false, err: "" };
let centerTab = "conflicts";

const storeIdNow = () => { try { return getCloudStoreId(getSavedCloudConfig()) || ""; } catch { return ""; } };
const canUseCloud = () => !!(fbDb && cloudUser && !managerPreviewStaffMode);
const isManagerLike = () => { try { return !isStaffCloudAccount(); } catch { return false; } };
export function newConflictRecordId() {
  return `${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`.replace(/[^a-z0-9_]/g, "");
}
const vnTime = (ts) => new Date(Number(ts) || Date.now()).toLocaleString("vi-VN", { timeZone: "Asia/Ho_Chi_Minh", hour12: false });
const dayLabel = (mk, dk) => `${dk}/${String(mk || "").slice(5)}`;
function staffNamesFor(mk, dk) {
  const m = db?.[mk];
  const out = [];
  for (let s = 0; s < 9; s++) { try { out.push(getDayStaffName(m, Number(dk), s) || `NV${s + 1}`); } catch { out.push(`NV${s + 1}`); } }
  return out;
}

// ---------- Bản ghi trên máy ----------
function writeLocalConflictList(list) {
  while (list.length > CONFLICT_LOCAL_KEEP) list.shift();
  safeStorageSet(CLOUD_CONFLICT_STORAGE_KEY, JSON.stringify(list));
}

// Gửi 1 bản ghi xung đột / bản cất lên Cloud để Quản lý xem được từ máy khác (lỗi mạng thì chỉ giữ trên máy).
export function uploadConflictRecordToCloud(rec) {
  if (!canUseCloud() || !rec || !isValidMonthKey(rec.mk) || !isValidDayKey(String(rec.dk))) return null;
  const sid = storeIdNow();
  if (!sid || !/^[a-z0-9_]{6,40}$/.test(String(rec.id || ""))) return null;
  const node = {
    at: getCloudServerTimestamp(), by: String(cloudUser.email || ""), dk: String(rec.dk),
    reason: String(rec.reason || "").slice(0, 300), kind: rec.kind === "conflict" ? "conflict" : "backup", clientId: CLOUD_CLIENT_ID
  };
  if (Array.isArray(rec.cells) && rec.cells.length) node.cells = packDayCells(rec.cells);
  if (rec.day) {
    const dayStr = JSON.stringify(rec.day);
    if (dayStr.length <= 490000) node.day = dayStr;
  }
  return fbDb.ref(`stores/${sid}/conflicts/${rec.mk}/${rec.id}`).set(node).catch(err => console.warn("Không gửi được bản xung đột lên Cloud:", err));
}

// Gọi ngay sau khi 1 bản ghi được lưu trên máy (saveCloudConflictBackup / recordDayCellConflicts).
export function afterConflictRecordSaved(rec) {
  try { uploadConflictRecordToCloud(rec); } catch (e) { console.warn(e); }
  updateConflictBadge();
  if (!rec || managerPreviewStaffMode) return;
  if (rec.kind === "conflict") {
    showQuickToast(`⚠️ Ngày ${dayLabel(rec.mk, rec.dk)}: máy khác cũng vừa sửa ${rec.cells.length} ô ra số khác — đang giữ số của máy này. Bấm nút ⚠️ Xung đột để xem và chọn số đúng.`);
  } else if (isManagerLike()) {
    showQuickToast(`⛑️ Ngày ${dayLabel(rec.mk, rec.dk)}: đã cất bản của máy này (${String(rec.reason || "").slice(0, 80)}). Xem ở nút ⚠️ Xung đột.`);
  }
}

// Xung đột THẬT phát hiện lúc gộp 3 chiều (xem findDayCellConflicts).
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
function readSeenTs() { return Number(localStorage.getItem(CLOUD_CONFLICT_SEEN_KEY) || 0) || 0; }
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
  for (const k of [mk, prev]) {
    try {
      const snap = await fbDb.ref(`stores/${sid}/conflicts/${k}`).limitToLast(40).once("value");
      const val = snap.val() || {};
      for (const [id, n] of Object.entries(val)) {
        if (!n || typeof n !== "object") continue;
        let day = null;
        try { day = n.day ? JSON.parse(n.day) : null; } catch {}
        out.push({ id, mk: k, dk: String(n.dk || ""), ts: Number(n.at) || 0, time: vnTime(n.at), reason: String(n.reason || ""), who: String(n.by || ""), kind: n.kind === "conflict" ? "conflict" : "backup", cells: unpackDayCells(n.cells), day });
      }
    } catch (err) { console.warn("Không đọc được bản xung đột trên Cloud:", err); }
  }
  setCloudConflictRemoteList(out);
  updateConflictBadge();
  return out;
}

// ---------- Lịch sử sửa từng ngày ----------
// changes: danh sách ô đã đổi (diffDayCells). kind: "ql" (Quản lý ghi ngày) | "nv<cột>" (NV gửi cột của mình).
export function appendDayHistoryEntry(mk, dk, changes, kind) {
  if (!canUseCloud() || !Array.isArray(changes) || !changes.length) return null;
  if (!isValidMonthKey(mk) || !isValidDayKey(String(dk))) return null;
  const sid = storeIdNow();
  const ref = fbDb.ref(`stores/${sid}/history/${mk}/${dk}`);
  const entry = { at: getCloudServerTimestamp(), by: String(cloudUser.email || ""), kind: String(kind || "ql").slice(0, 12), n: changes.length, changes: packDayCells(changes), clientId: CLOUD_CLIENT_ID };
  return ref.push(entry).then(() => {
    if (isManagerLike()) return pruneDayHistory(ref);
    return null;
  }).catch(err => console.warn("Không ghi được lịch sử sửa:", err));
}

export async function pruneDayHistory(ref) {
  const snap = await ref.once("value");
  const keys = Object.keys(snap.val() || {}).sort();
  if (keys.length <= HISTORY_KEEP_PER_DAY + 10) return 0;
  const upd = {};
  keys.slice(0, keys.length - HISTORY_KEEP_PER_DAY).forEach(k => { upd[k] = null; });
  await ref.update(upd);
  return Object.keys(upd).length;
}

// Ghi lịch sử sau khi Quản lý ghi xong 1 ngày: chỉ những ô máy này đổi (base -> local) và bản gộp giữ đúng số đó.
export function noteManagerDayCommitted(item, finalMergedStr) {
  try {
    const base = item.baseStr ? JSON.parse(item.baseStr) : {};
    let merged = null;
    try { merged = extractDayForCloud(JSON.parse(finalMergedStr)); } catch {}
    const changes = diffDayCells(base, item.localObj).filter(c => !merged || readDayCell(merged, c) === c.to);
    appendDayHistoryEntry(item.mk, item.dk, changes, "ql");
  } catch (e) { console.warn("noteManagerDayCommitted", e); }
}
export function noteStaffSlotCommitted(item, baseObj, s) {
  try { appendDayHistoryEntry(item.mk, item.dk, diffDayCells(baseObj, item.localObj, [s]), `nv${s + 1}`); } catch (e) { console.warn(e); }
}

export async function loadDayHistory(mk, dk) {
  historyView = { mk, dk: String(dk), rows: [], loading: true, err: "" };
  renderConflictCenter();
  try {
    const snap = await fbDb.ref(`stores/${storeIdNow()}/history/${mk}/${dk}`).limitToLast(HISTORY_KEEP_PER_DAY).once("value");
    const val = snap.val() || {};
    historyView.rows = Object.entries(val).map(([id, n]) => ({ id, ts: Number(n?.at) || 0, who: String(n?.by || ""), kind: String(n?.kind || ""), changes: unpackDayCells(n?.changes) }))
      .sort((a, b) => b.ts - a.ts);
  } catch (err) {
    historyView.err = String(err && err.message ? err.message : err);
  }
  historyView.loading = false;
  renderConflictCenter();
}

// ---------- Cảnh báo dữ liệu chờ gửi ----------
export function pendingCloudCount() {
  return cloudPendingDirtyKeys.has("__ALL__") ? 1 : cloudPendingDirtyKeys.size;
}
// Gọi mỗi lần cập nhật thanh trạng thái Cloud: trả về số phút đã chờ nếu quá 5 phút (0 nếu chưa quá).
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
export function schedulePendingRecheck(fn) {
  if (pendingTimer.id || !pendingCloudCount()) return;
  pendingTimer.id = setTimeout(() => { pendingTimer.id = 0; try { fn(); } catch (e) { console.warn(e); } }, 30000);
}
// Quản lý vừa đăng nhập: tải 1 lần các bản xung đột trên Cloud để huy hiệu ⚠️ đếm đúng cả bản từ máy khác.
const loadedFor = { uid: "" };
export function ensureConflictRecordsLoaded() {
  if (!canUseCloud() || !(cloudServerRole === "manager" || cloudServerRole === "region") || !cloudUser.uid || loadedFor.uid === cloudUser.uid) return;
  loadedFor.uid = cloudUser.uid;
  setTimeout(() => { loadCloudConflictRecords().catch(() => {}); }, 4000);
}

// ---------- Màn hình "⚠️ Xung đột & lịch sử sửa" ----------
function ensureCenterModal() {
  let el = document.getElementById(MODAL_ID);
  if (el) return el;
  el = document.createElement("div");
  el.className = "modal-backdrop no-print";
  el.id = MODAL_ID;
  el.setAttribute("data-act-click", "@self closeConflictCenter()");
  setHtml(el, `<div class="modal conflict-center" role="dialog" aria-modal="true" aria-labelledby="conflictCenterTitle">
    <div class="conflict-center-head">
      <h3 id="conflictCenterTitle">⚠️ Xung đột &amp; lịch sử sửa</h3>
      <span class="conflict-center-actions">
        <button type="button" class="btn-white btn-sm" data-act-click="exportCloudConflictBackups()" title="Tải các bản trên máy này về file .json">⬇ Tải file</button>
        <button type="button" class="btn-white btn-sm" data-act-click="closeConflictCenter()">✕ Đóng</button>
      </span>
    </div>
    <div class="conflict-tabs" role="tablist">
      <button type="button" role="tab" data-tab="conflicts" data-act-click="switchConflictCenterTab('conflicts')">Xung đột</button>
      <button type="button" role="tab" data-tab="history" data-act-click="switchConflictCenterTab('history')">Lịch sử sửa ngày đang xem</button>
    </div>
    <div id="conflictCenterBody" class="conflict-center-body"></div>
  </div>`);
  document.body.appendChild(el);
  return el;
}

// Đã xem: lấy mốc lớn nhất (giờ máy hoặc giờ Cloud của bản ghi mới nhất) vì giờ máy và giờ Cloud có thể lệch nhau.
function markAllConflictsSeen() {
  const maxTs = getAllConflictRecords().reduce((mx, r) => Math.max(mx, Number(r.ts) || 0), 0);
  safeStorageSet(CLOUD_CONFLICT_SEEN_KEY, String(Math.max(Date.now(), maxTs)));
  updateConflictBadge();
}

export async function openConflictCenter(tabOpt) {
  if (!isManagerLike()) { showQuickToast("Chỉ Quản lý xem được màn hình xung đột."); return; }
  centerTab = tabOpt === "history" ? "history" : "conflicts";
  const el = ensureCenterModal();
  el.classList.add("open");
  markAllConflictsSeen();
  renderConflictCenter();
  if (centerTab === "history") await openHistoryForCurrentDay();
  else { await loadCloudConflictRecords(); markAllConflictsSeen(); renderConflictCenter(); }
  updateConflictBadge();
}
export function closeConflictCenter() {
  const el = document.getElementById(MODAL_ID);
  if (el) el.classList.remove("open");
}
export async function switchConflictCenterTab(tab) {
  centerTab = tab === "history" ? "history" : "conflicts";
  renderConflictCenter();
  if (centerTab === "history") await openHistoryForCurrentDay();
}
function currentDayKey() {
  const m = /^day-(\d+)$/.exec(String(currentTab || ""));
  return m ? m[1] : "";
}
async function openHistoryForCurrentDay() {
  const dk = currentDayKey();
  if (!dk) { historyView = { mk: getMonthKey(), dk: "", rows: [], loading: false, err: "Hãy mở 1 ngày trong bảng trước." }; renderConflictCenter(); return; }
  if (!canUseCloud()) { historyView = { mk: getMonthKey(), dk, rows: [], loading: false, err: "Cần đăng nhập Cloud để xem lịch sử sửa." }; renderConflictCenter(); return; }
  await loadDayHistory(getMonthKey(), dk);
}

function liveDay(mk, dk) { return db?.[mk]?.days?.[dk] || null; }
// Các ô cần hiện cho 1 bản ghi: xung đột thì lấy sẵn; bản cất thì so với số hiện tại.
export function conflictRowsFor(rec) {
  const cur = extractDayForCloud(liveDay(rec.mk, rec.dk) || {});
  if (rec.kind === "conflict") return (rec.cells || []).map(c => ({ c, now: readDayCell(cur, c), a: c.mine, b: c.cloud }));
  if (!rec.day) return [];
  return diffDayCells(cur, rec.day).filter(c => c.t !== "lock").slice(0, 80).map(c => ({ c, now: c.from, a: c.to, b: null }));
}

function renderRecord(rec, idx) {
  const names = staffNamesFor(rec.mk, rec.dk);
  const rows = conflictRowsFor(rec);
  const locked = !!liveDay(rec.mk, rec.dk)?.locked;
  const who = rec.who ? escXml(displayLoginName(rec.who)) : "máy này";
  const labelA = rec.kind === "conflict" ? `Số máy ${who}` : "Bản đã cất";
  const labelB = "Số máy khác (Cloud)";
  const opt = (ri, side, label, c, val, cur) => {
    const isCur = val === cur;
    const act = isCur ? `<span class="cf-cur">✓ đang dùng</span>`
      : (locked ? "" : `<button type="button" class="btn-white btn-sm" data-act-click="applyConflictCell(${idx}, ${ri}, '${side}')">Dùng số này</button>`);
    return `<div class="cf-opt${isCur ? " is-cur" : ""}"><small>${label}</small><b>${escXml(formatDayCellValue(c, val))}</b>${act}</div>`;
  };
  const body = rows.length ? rows.map((r, ri) => `<div class="cf-row">
      <div class="cf-row-label"><b>${escXml(describeDayCell(r.c, names))}</b><span>Hiện tại: <b>${escXml(formatDayCellValue(r.c, r.now))}</b></span></div>
      <div class="cf-opts">${opt(ri, "a", labelA, r.c, r.a, r.now)}${rec.kind === "conflict" ? opt(ri, "b", labelB, r.c, r.b, r.now) : ""}</div>
    </div>`).join("") : `<p class="cf-empty">Không còn ô nào khác với số hiện tại.</p>`;
  return `<article class="cf-card cf-${rec.kind}">
    <div class="cf-head"><span><b>Ngày ${escXml(dayLabel(rec.mk, rec.dk))}</b> · ${escXml(rec.time || vnTime(rec.ts))} · ${who}${rec.onCloud ? " · ☁️" : ""}</span>
      <button type="button" class="btn-white btn-sm cf-del" data-act-click="dismissConflictRecord(${idx})">Xong, ẩn</button></div>
    <p class="cf-reason">${escXml(rec.reason || "")}</p>
    ${locked ? `<p class="cf-locked">🔒 Ngày đã khóa sổ — mở khóa trước nếu cần đổi số.</p>` : ""}
    ${body}
  </article>`;
}

function renderHistory() {
  const h = historyView;
  if (h.loading) return `<p class="cf-empty">Đang tải lịch sử sửa…</p>`;
  if (h.err) return `<p class="cf-empty">${escXml(h.err)}</p>`;
  if (!h.rows.length) return `<p class="cf-empty">Ngày ${escXml(dayLabel(h.mk, h.dk))} chưa có lịch sử sửa trên Cloud (lịch sử có từ V18.3).</p>`;
  const names = staffNamesFor(h.mk, h.dk);
  const locked = !!liveDay(h.mk, h.dk)?.locked;
  return `<p class="cf-sub">Ngày ${escXml(dayLabel(h.mk, h.dk))} · ${h.rows.length} lần sửa gần nhất (giữ tối đa ${HISTORY_KEEP_PER_DAY}).</p>` + h.rows.map((r, i) => `<article class="cf-card cf-hist">
    <div class="cf-head"><span><b>${escXml(vnTime(r.ts))}</b> · ${escXml(displayLoginName(r.who))} · ${escXml(r.kind.startsWith("nv") ? "NV gửi cột " + r.kind.slice(2) : "Quản lý")}</span>
      ${locked ? "" : `<button type="button" class="btn-white btn-sm cf-del" data-act-click="undoHistoryEntry(${i})">↩ Hoàn tác</button>`}</div>
    <ul>${r.changes.map(c => `<li>${escXml(describeDayCell(c, names))}: ${escXml(formatDayCellValue(c, c.from))} → <b>${escXml(formatDayCellValue(c, c.to))}</b></li>`).join("")}</ul>
  </article>`).join("");
}

export function renderConflictCenter() {
  const el = document.getElementById(MODAL_ID);
  const body = document.getElementById("conflictCenterBody");
  if (!el || !body) return;
  el.querySelectorAll(".conflict-tabs [data-tab]").forEach(b => {
    const on = b.getAttribute("data-tab") === centerTab;
    b.classList.toggle("is-active", on);
    b.setAttribute("aria-selected", on ? "true" : "false");
  });
  if (centerTab === "history") { setHtml(body, renderHistory()); return; }
  const list = getAllConflictRecords();
  setHtml(body, list.length
    ? `<p class="cf-sub">Bấm "Dùng số này" để chọn số đúng cho từng ô; số mới tự gửi lên Cloud.</p>` + list.map((r, i) => renderRecord(r, i)).join("")
    : `<p class="cf-empty">✅ Chưa có xung đột nào.</p>`);
}

function setDayCellAndSave(mk, dk, c, value, why) {
  const day = liveDay(mk, dk);
  if (!day) { showQuickToast("Ngày này không còn trên máy."); return false; }
  if (day.locked) { showQuickToast("🔒 Ngày đã khóa sổ — mở khóa trước nếu cần đổi số."); return false; }
  if (!writeDayCell(day, c, value)) return false;
  saveDB(`${mk}/day/${dk}`);
  safeRenderApp();
  try { auditLog(why, `Ngày ${dk}/${mk} • ${describeDayCell(c, staffNamesFor(mk, dk))} = ${formatDayCellValue(c, value)}`); } catch {}
  return true;
}

export function applyConflictCell(idx, rowIdx, side) {
  const rec = getAllConflictRecords()[Number(idx)];
  if (!rec) return;
  const row = conflictRowsFor(rec)[Number(rowIdx)];
  if (!row) return;
  const v = side === "b" ? row.b : row.a;
  if (v === null || v === undefined) return;
  if (setDayCellAndSave(rec.mk, rec.dk, row.c, v, "Chọn số khi xung đột")) showQuickToast(`✅ Đã đổi ${describeDayCell(row.c, staffNamesFor(rec.mk, rec.dk))} thành ${formatDayCellValue(row.c, v)}`);
  renderConflictCenter();
}

export async function dismissConflictRecord(idx) {
  const rec = getAllConflictRecords()[Number(idx)];
  if (!rec) return;
  const local = getCloudConflictBackups().filter(r => (r.id || `${r.mk}_${r.dk}_${r.ts}`) !== (rec.id || `${rec.mk}_${rec.dk}_${rec.ts}`));
  writeLocalConflictList(local);
  if (rec.onCloud && canUseCloud() && rec.id) {
    try { await fbDb.ref(`stores/${storeIdNow()}/conflicts/${rec.mk}/${rec.id}`).remove(); } catch (err) { console.warn(err); }
  }
  setCloudConflictRemoteList((cloudConflictRemoteList || []).filter(r => r.id !== rec.id));
  updateConflictBadge();
  renderConflictCenter();
}

export function undoHistoryEntry(i) {
  const h = historyView;
  const r = h.rows[Number(i)];
  if (!r) return;
  const day = liveDay(h.mk, h.dk);
  if (!day || day.locked) { showQuickToast("🔒 Ngày đã khóa sổ hoặc không còn trên máy — không hoàn tác được."); return; }
  const cur = extractDayForCloud(day);
  let done = 0, skipped = 0;
  for (const c of r.changes) {
    if (c.t === "lock") { skipped++; continue; }
    if (readDayCell(cur, c) !== c.to) { skipped++; continue; }
    if (writeDayCell(day, c, c.from)) done++;
  }
  if (!done) { showQuickToast("Không có ô nào hoàn tác được (các ô đã bị sửa tiếp sau lần này)."); return; }
  saveDB(`${h.mk}/day/${h.dk}`);
  safeRenderApp();
  try { auditLog("Hoàn tác lần sửa", `Ngày ${h.dk}/${h.mk} • ${done} ô • lần sửa lúc ${vnTime(r.ts)}`); } catch {}
  showQuickToast(`↩ Đã hoàn tác ${done} ô${skipped ? ` (bỏ qua ${skipped} ô đã bị sửa tiếp)` : ""}.`);
  setTimeout(() => { loadDayHistory(h.mk, h.dk); }, 1500);
}

