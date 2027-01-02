// @chunk setup
// Giao diện Trung tâm Xung đột & Lịch sử sửa ngày (tách từ 12-conflict-history.js, nay ở chunk-setup).
import { getMonthKey } from "../core/01-core-dialogs-state.js";
import { saveDB } from "../core/01-save-db.js";
import { getCloudStoreId, getSavedCloudConfig, safeStorageSet } from "../core/cloud-config.js";
import { swallow } from "../core/diag.js";
import { setHtml } from "../core/safe-html.js";
import { isStaffCloudAccount } from "../core/session-role.js";
import { escXml, showQuickToast } from "../core/ui-toast.js";
import { safeRenderApp } from "../core/safe-render.js";
import { invalidateMergeSplitIfInRange } from "../core/merge-split.js";
import { CLOUD_CONFLICT_SEEN_KEY } from "../pure/app-keys.js";
import { getDayStaffName } from "../pure/day-staff.js";
import { cellKeyOf, describeDayCell, diffDayCells, formatDayCellValue, hasAttachedItems, readDayCell, unpackDayCells, writeDayCell } from "../pure/sync-conflicts.js";
import { extractDayForCloud } from "../pure/sync-core.js";
import { fbDb, needDb } from "../state/cloud-sync.js";
import { cloudUser, managerPreviewStaffMode } from "../state/session.js";
import { currentTab, db } from "../state/core.js";
import { displayLoginName } from "../pure/login-name.js";
import { auditLog } from "../core/audit-log.js";
import { conflictKeyOf, dropConflictRecord, getAllConflictRecords, HISTORY_KEEP_PER_DAY, loadCloudConflictRecords, updateConflictBadge } from "./12-conflict-history.js";
import { dropDaySplit } from "../pure/day-split.js";

const MODAL_ID = "conflictCenterModal";
/** @type {{ mk: string, dk: string, rows: any[], loading: boolean, err: string }} */
let historyView = { mk: "", dk: "", rows: [], loading: false, err: "" };
let centerTab = "conflicts";

const storeIdNow = () => { try { return getCloudStoreId(getSavedCloudConfig()) || ""; } catch { return ""; } };
const canUseCloud = () => !!(fbDb && cloudUser && !managerPreviewStaffMode);
const isManagerLike = () => { try { return !isStaffCloudAccount(); } catch { return false; } };
/** @param {number | string} ts */
const vnTime = (ts) => new Date(Number(ts) || Date.now()).toLocaleString("vi-VN", { timeZone: "Asia/Ho_Chi_Minh", hour12: false });
/** @param {string} mk @param {string} dk */
const dayLabel = (mk, dk) => `${dk}/${String(mk || "").slice(5)}`;
/**
 * @param {string | number} mk
 * @param {string | number} dk
 */
function staffNamesFor(mk, dk) {
  const m = db?.[mk];
  const out = [];
  for (let s = 0; s < 9; s++) { try { out.push(getDayStaffName(m, Number(dk), s) || `NV${s + 1}`); } catch { out.push(`NV${s + 1}`); } }
  return out;
}

/**
 * @param {string} mk
 * @param {string} dk
 */
export async function loadDayHistory(mk, dk) {
  // V30.5: mạng chậm, ngày mở trước trả về sau: chỉ ghi vào đúng khung của ngày đó, không đổ vào ngày đang xem.
  /** @type {typeof historyView} */
  const view = { mk, dk: String(dk), rows: [], loading: true, err: "" };
  historyView = view;
  renderConflictCenter();
  try {
    const snap = await needDb().ref(`stores/${storeIdNow()}/history/${mk}/${dk}`).limitToLast(HISTORY_KEEP_PER_DAY).once("value");
    const val = snap.val() || {};
    view.rows = Object.entries(val).map(([id, n]) => ({ id, ts: Number(n?.at) || 0, who: String(n?.by || ""), kind: String(n?.kind || ""), changes: unpackDayCells(n?.changes) }))
      .sort((a, b) => b.ts - a.ts);
  } catch (err) {
    view.err = String(err && err.message ? err.message : err);
  }
  view.loading = false;
  if (historyView === view) renderConflictCenter();
}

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

function markAllConflictsSeen() {
  const maxTs = getAllConflictRecords().reduce((mx, r) => Math.max(mx, Number(r.ts) || 0), 0);
  safeStorageSet(CLOUD_CONFLICT_SEEN_KEY, String(Math.max(Date.now(), maxTs)));
  updateConflictBadge();
}

/**
 * @param {string} tabOpt
 */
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

/**
 * @param {string} tab
 */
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

/**
 * @param {string | number} mk
 * @param {string | number} dk
 */
function liveDay(mk, dk) { return db?.[mk]?.days?.[dk] || null; }

/**
 * @param {any} rec
 */
export function conflictRowsFor(rec) {
  const cur = extractDayForCloud(liveDay(rec.mk, rec.dk) || {});
  if (rec.kind === "conflict") return (rec.cells || []).map((/** @type {HniDayCell} */ c) => ({ c, now: readDayCell(cur, c), a: c.mine, b: c.cloud }));
  if (!rec.day) return [];
  return diffDayCells(cur, rec.day).filter(c => c.t !== "lock").slice(0, 80).map(c => ({ c, now: c.from, a: c.to, b: /** @type {unknown} */ (null) }));
}

/**
 * @param {any} rec
 */
function renderRecord(rec) {
  const recKey = conflictKeyOf(rec).replace(/[^\w-]/g, "");
  const names = staffNamesFor(rec.mk, rec.dk);
  const rows = conflictRowsFor(rec);
  const locked = !!liveDay(rec.mk, rec.dk)?.locked;
  const who = rec.who ? escXml(displayLoginName(rec.who)) : "máy này";
  const labelA = rec.kind === "conflict" ? `Số máy ${who}` : "Bản đã cất";
  const labelB = "Số máy khác (Cloud)";
  /** @param {string} side @param {string} label @param {HniDayCell} c @param {unknown} val @param {unknown} cur */
  const opt = (side, label, c, val, cur) => {
    const isCur = val === cur;
    const act = isCur ? `<span class="cf-cur">✓ đang dùng</span>`
      : (locked ? "" : `<button type="button" class="btn-white btn-sm" data-act-click="applyConflictCell('${recKey}', '${cellKeyOf(c)}', '${side}')">Dùng số này</button>`);
    return `<div class="cf-opt${isCur ? " is-cur" : ""}"><small>${label}</small><b>${escXml(formatDayCellValue(c, val))}</b>${act}</div>`;
  };
  const body = rows.length ? rows.map((/** @type {{ c: HniDayCell, now: unknown, a: unknown, b: unknown }} */ r) => `<div class="cf-row">
      <div class="cf-row-label"><b>${escXml(describeDayCell(r.c, names))}</b><span>Hiện tại: <b>${escXml(formatDayCellValue(r.c, r.now))}</b></span></div>
      <div class="cf-opts">${opt("a", labelA, r.c, r.a, r.now)}${rec.kind === "conflict" ? opt("b", labelB, r.c, r.b, r.now) : ""}</div>
    </div>`).join("") : `<p class="cf-empty">Không còn ô nào khác với số hiện tại.</p>`;
  return `<article class="cf-card cf-${rec.kind}">
    <div class="cf-head"><span><b>Ngày ${escXml(dayLabel(rec.mk, rec.dk))}</b> · ${escXml(rec.time || vnTime(rec.ts))} · ${who}${rec.onCloud ? " · ☁️" : ""}</span>
      <button type="button" class="btn-white btn-sm cf-del" data-act-click="dismissConflictRecord('${recKey}')">Xong, ẩn</button></div>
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
    <ul>${r.changes.map((/** @type {HniDayCell} */ c) => `<li>${escXml(describeDayCell(c, names))}: ${escXml(formatDayCellValue(c, c.from))} → <b>${escXml(formatDayCellValue(c, c.to))}</b></li>`).join("")}</ul>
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
    ? `<p class="cf-sub">Bấm "Dùng số này" để chọn số đúng cho từng ô; số mới tự gửi lên Cloud.</p>` + list.map(renderRecord).join("")
    : `<p class="cf-empty">✅ Chưa có xung đột nào.</p>`);
}

/**
 * @param {string | number} mk
 * @param {string} dk
 * @param {HniDayCell} c
 * @param {unknown} value
 * @param {string} why
 */
function setDayCellAndSave(mk, dk, c, value, why) {
  const day = liveDay(mk, dk);
  if (!day) { showQuickToast("Ngày này không còn trên máy."); return false; }
  if (day.locked) { showQuickToast("🔒 Ngày đã khóa sổ — mở khóa trước nếu cần đổi số."); return false; }
  if (!writeDayCell(day, c, value)) return false;
  dropDaySplit(day);
  const mergeInv = invalidateMergeSplitIfInRange(db?.[mk], Number(dk));
  saveDB(mergeInv ? [`${mk}/day/${dk}`, `${mk}/meta`] : `${mk}/day/${dk}`);
  safeRenderApp();
  try { auditLog(why, `Ngày ${dk}/${mk} • ${describeDayCell(c, staffNamesFor(mk, dk))} = ${formatDayCellValue(c, value)}`); } catch (e) { swallow(e, "12b-conflict-history-ui:193"); }
  return true;
}

// V27.3: nút bấm trỏ theo mã bản ghi và mã ô, không theo số thứ tự: danh sách đổi trong lúc đang xem thì không ghi nhầm vào ô khác.
/** @param {string | number} key */
function findRecord(key) {
  const list = getAllConflictRecords();
  return typeof key === "number" ? list[key] : list.find(r => conflictKeyOf(r).replace(/[^\w-]/g, "") === key);
}

/**
 * @param {string | number} recKey
 * @param {string | number} cellKey
 * @param {string} side
 */
export function applyConflictCell(recKey, cellKey, side) {
  const rec = findRecord(recKey);
  const rows = rec ? conflictRowsFor(rec) : [];
  const row = typeof cellKey === "number" ? rows[cellKey] : rows.find((/** @type {{ c: HniDayCell }} */ r) => cellKeyOf(r.c) === cellKey);
  if (!rec || !row) { showQuickToast("Danh sách vừa thay đổi, hãy xem lại rồi bấm."); renderConflictCenter(); return; }
  const v = side === "b" ? row.b : row.a;
  if (v === undefined || (v === null && (row.c.t !== "m" || (side === "b" && rec.kind !== "conflict")))) return;
  if (setDayCellAndSave(rec.mk, rec.dk, row.c, v, "Chọn số khi xung đột")) showQuickToast(`✅ Đã đổi ${describeDayCell(row.c, staffNamesFor(rec.mk, rec.dk))} thành ${formatDayCellValue(row.c, v)}`);
  renderConflictCenter();
}

/**
 * @param {string | number} recKey
 */
export async function dismissConflictRecord(recKey) {
  const rec = findRecord(recKey);
  if (!rec) return;
  const done = dropConflictRecord(rec);
  renderConflictCenter();
  await done;
}

/**
 * @param {number} i
 */
export function undoHistoryEntry(i) {
  const h = historyView;
  const r = h.rows[Number(i)];
  if (!r) return;
  const day = liveDay(h.mk, h.dk);
  if (!day || day.locked) { showQuickToast("🔒 Ngày đã khóa sổ hoặc không còn trên máy — không hoàn tác được."); return; }
  const cur = extractDayForCloud(day);
  let done = 0, skipped = 0, attached = 0;
  for (const c of r.changes) {
    if (c.t === "lock") { skipped++; continue; }
    if (readDayCell(cur, c) !== c.to) { skipped++; continue; }
    if (hasAttachedItems(cur, c)) { attached++; continue; }
    if (writeDayCell(day, c, c.from)) done++;
  }
  const attachedNote = attached ? `${attached} ô có khoản thẻ / CK / CCQ đi kèm thì không hoàn tác ở đây, hãy bỏ khoản đó trong bảng.` : "";
  if (!done && attached) { showQuickToast(`⚠️ Chưa hoàn tác: ${attachedNote}`); return; }
  if (!done) { showQuickToast("Không có ô nào hoàn tác được (các ô đã bị sửa tiếp sau lần này)."); return; }
  dropDaySplit(day);
  const mergeInv = invalidateMergeSplitIfInRange(db?.[h.mk], Number(h.dk));
  saveDB(mergeInv ? [`${h.mk}/day/${h.dk}`, `${h.mk}/meta`] : `${h.mk}/day/${h.dk}`);
  safeRenderApp();
  try { auditLog("Hoàn tác lần sửa", `Ngày ${h.dk}/${h.mk} • ${done} ô • lần sửa lúc ${vnTime(r.ts)}`); } catch (e) { swallow(e, "12b-conflict-history-ui:240"); }
  showQuickToast(`↩ Đã hoàn tác ${done} ô${skipped ? ` (bỏ qua ${skipped} ô đã bị sửa tiếp)` : ""}.${attachedNote ? ` ${attachedNote}` : ""}`);
  setTimeout(() => { loadDayHistory(h.mk, h.dk); }, 1500);
}
