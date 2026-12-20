// @chunk admin
// Giao diện Số gửi sau khóa sổ, Nhật ký thao tác Cloud, Danh sách sao lưu Cloud & Lỗi trên các máy (tách vào chunk-admin).
import { getCloudNowMs } from "../cloud-sync/01-cloud-config-core.js";
import { callChunkFn } from "../core/chunk-loader.js";
import { getCloudStoreId, getSavedCloudConfig } from "../core/cloud-config.js";
import { getSwallowedErrors, swallow } from "../core/diag.js";
import { setHtml } from "../core/safe-html.js";
import { isRealStaffAccount } from "../core/session-role.js";
import { uiAlert, uiConfirm } from "../core/ui-dialogs.js";
import { escXml, showQuickToast } from "../core/ui-toast.js";
import { fmtBytesVN } from "../print-export-storage/00-export-core-helpers.js";
import { downloadBlobFile } from "../print-export-storage/07-folder-sync-portable.js";
import { DENOMS } from "../pure/app-constants.js";
import { cleanIdStr } from "../pure/data-sanitize.js";
import { fmt } from "../pure/format-vn.js";
import { extractDayForCloud } from "../pure/sync-core.js";
import { cloudUser, fbDb } from "../state/cloud-sync.js";
import { auditLogCachedRows, lateSubDoneKeys, lateSubItems, lateSubmitBusy, setAuditLogCachedRows, setLateSubmitBusy } from "../state/undo-auth-admin.js";
import { displayLoginName } from "./02-display-login-name.js";
import { auditLog, lateSubmitItemContentKey, localDateKey, openV751Modal, renderLateSubmitChip, visibleLateSubmitKeys } from "./04-late-submits-audit-backup.js";
import { maybeRunDailyCloudBackup } from "./04-maybe-run-daily-cloud-backup.js";
import { blockIfNotRegion } from "./06-staff-code-unlock-p2.js";
import { blockIfStaffCloudAccount } from "./07-act-as-staff.js";
import { firebaseSdk } from "../core/app-globals.js";

export function lateSubmitSummary(it) {
  try {
    const d = extractDayForCloud(JSON.parse(it.payload));
    const slots = String(it.slots || "").split(",").filter(Boolean).map(x => Number(x) - 1);
    const list = slots.length ? slots : Array.from({ length: 9 }, (_, s) => s).filter(s => (d.staffDenoms[s] || []).some(x => x > 0));
    const parts = list.map(s => {
      const nop = (d.staffDenoms[s] || []).reduce((a, c, k) => a + c * DENOMS[k], 0);
      const cf = d.staffConfirms && d.staffConfirms[s] ? " • đã bấm Xác nhận chốt" : "";
      return `STT ${s + 1}: kê nộp ${fmt(nop)} đ${cf}`;
    });
    return parts.join(" | ") || "(không có số kê tiền)";
  } catch { return "(không đọc được nội dung)"; }
}

export function openLateSubmitModal() {
  if (blockIfStaffCloudAccount("Xem số NV gửi sau khi khóa sổ")) return;
  const keys = visibleLateSubmitKeys().sort();
  const rows = keys.map(k => {
    const it = lateSubItems[k] || {};
    return `<tr><td style="white-space:nowrap;">${escXml(it.ts ? new Date(Number(it.ts)).toLocaleString("vi-VN", { timeZone: "Asia/Ho_Chi_Minh" }) : "")}</td>
      <td style="word-break:break-word;">${escXml(displayLoginName(it.by || ""))}</td>
      <td style="white-space:normal; word-break:break-word; line-height:1.45;"><strong>Ngày ${escXml(String(it.dk || ""))}/${escXml(String(it.mk || "").slice(5))}</strong><div style="font-size:12.5px; margin-top:2px;">${escXml(lateSubmitSummary(it))}</div><div class="cfg-muted" style="font-size:12px; margin-top:2px;">${escXml(it.reason || "")}</div></td>
      <td style="text-align:right; white-space:nowrap;"><div style="display:inline-flex; gap:6px; flex-wrap:wrap; justify-content:flex-end;"><button type="button" class="btn-white btn-sm" style="min-height:30px; font-size:12.5px;" data-k="${escXml(cleanIdStr(k))}" data-act-click="downloadLateSubmit(this.dataset.k)">⬇ Tải</button>
      <button type="button" class="btn-green btn-sm" style="min-height:30px; font-size:12.5px;" data-k="${escXml(cleanIdStr(k))}" data-act-click="resolveLateSubmit(this.dataset.k)">✓ Đã xử lý</button></div></td></tr>`;
  }).join("");
  const bulkBar = keys.length >= 2
    ? `<div style="display:flex; justify-content:flex-end; margin-bottom:8px;"><button type="button" class="btn-green btn-sm" style="min-height:32px; font-size:12.5px;" data-act-click="resolveAllLateSubmits()">✓ Đã xử lý tất cả (${keys.length})</button></div>`
    : "";
  openV751Modal("lateSubmitModal", "📨 Số NV gửi sau khi khóa sổ / bị Cloud từ chối", `<div class="cfg-muted" style="font-size:13px; margin-bottom:8px;">Các số này KHÔNG vào bảng chính vì ngày đã khóa sổ. Xem số NV kê, nếu đúng thì mở khóa ngày và nhập lại (hoặc nhờ NV gửi lại). Bấm "Đã xử lý" để xóa khỏi danh sách.</div>
    ${bulkBar}${keys.length ? `<div style="overflow:auto;"><table class="rr-table"><thead><tr><th>Lúc</th><th>Tài khoản</th><th>Nội dung</th><th></th></tr></thead><tbody>${rows}</tbody></table></div>` : `<div class="cfg-muted">Không còn mục nào.</div>`}`, 820);
}

export function downloadLateSubmit(k) {
  if (blockIfStaffCloudAccount("Tải số NV gửi sau khóa sổ")) return;
  const it = lateSubItems[k];
  if (!it) return;
  let pretty = it.payload;
  try { pretty = JSON.stringify({ tu: it.by, luc: it.ts, thang: it.mk, ngay: it.dk, lyDo: it.reason, duLieuNgay: JSON.parse(it.payload) }, null, 2); } catch (e) { swallow(e, "04b-audit-backup-modals:58"); }
  downloadBlobFile(pretty, `So_gui_sau_khoa_so_${it.mk}_ngay${it.dk}_${displayLoginName(it.by || "").replace(/[^a-z0-9._-]/gi, "_")}.json`, "application/json;charset=utf-8");
}

export async function markLateSubmitsDoneOnCloud(keys) {
  const storeId = getCloudStoreId(getSavedCloudConfig());
  const ts = firebaseSdk() && firebaseSdk().database ? firebaseSdk().database.ServerValue.TIMESTAMP : Date.now();
  const up = {};
  keys.forEach(k => {
    const it = lateSubItems[k] || {};
    const ck = lateSubmitItemContentKey(it);
    const mark = { ts, by: String(cloudUser && cloudUser.email || "").slice(0, 120) };
    if (ck) up[`lateSubmitsDone/${ck}`] = mark;
    up[`lateSubmitsDone/${k}`] = mark;
    up[`lateSubmits/${k}`] = null;
  });
  await fbDb.ref(`stores/${storeId}`).update(up);
  keys.forEach(k => {
    lateSubDoneKeys.add(k);
    const ck = lateSubmitItemContentKey(lateSubItems[k]);
    if (ck) lateSubDoneKeys.add(ck);
  });
}

export async function resolveLateSubmit(k) {
  if (blockIfStaffCloudAccount("Xử lý số gửi sau khóa sổ")) return;
  if (!fbDb || !cloudUser) { uiAlert("Hãy đăng nhập Cloud trước."); return; }
  if (lateSubmitBusy || !k) return;
  if (!(await uiConfirm("Đánh dấu ĐÃ XỬ LÝ và xóa mục này khỏi danh sách?"))) return;
  setLateSubmitBusy(true);
  try {
    const it = lateSubItems[k] || {};
    await markLateSubmitsDoneOnCloud([k]);
    delete lateSubItems[k];
    renderLateSubmitChip();
    try { auditLog("Xử lý số gửi sau khóa sổ", `${displayLoginName(it.by || "")} • Ngày ${it.dk}/${it.mk}`); } catch (e) { swallow(e, "04b-audit-backup-modals:93"); }
  } catch (err) {
    uiAlert("✖ Không xóa được: " + (err && err.message ? err.message : err));
  } finally {
    setLateSubmitBusy(false);
  }
}

export async function resolveAllLateSubmits() {
  if (blockIfStaffCloudAccount("Xử lý số gửi sau khóa sổ")) return;
  if (!fbDb || !cloudUser) { uiAlert("Hãy đăng nhập Cloud trước."); return; }
  if (lateSubmitBusy) return;
  const keys = visibleLateSubmitKeys().filter(Boolean);
  if (!keys.length) return;
  if (!(await uiConfirm(`Đánh dấu ĐÃ XỬ LÝ và xóa toàn bộ ${keys.length} mục khỏi danh sách?`))) return;
  setLateSubmitBusy(true);
  try {
    await markLateSubmitsDoneOnCloud(keys);
    keys.forEach(k => delete lateSubItems[k]);
    renderLateSubmitChip();
    try { auditLog("Xử lý tất cả số gửi sau khóa sổ", `${keys.length} mục`); } catch (e) { swallow(e, "04b-audit-backup-modals:113"); }
    showQuickToast(`✅ Đã xử lý ${keys.length} mục gửi sau khóa sổ`);
  } catch (err) {
    uiAlert("✖ Không xóa được: " + (err && err.message ? err.message : err));
  } finally {
    setLateSubmitBusy(false);
  }
}

export function normalizeAuditSearchText(s) {
  return String(s || "")
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/đ/g, "d")
    .trim();
}

export function isAuditWarnRow(v) {
  const act = String((v && v.action) || "");
  return /^⚠/.test(act) || /cảnh báo|tạm khóa|thu quyền|từ chối|ngoài phạm vi|xóa/i.test(act);
}

export function auditRowLocalDateKey(v) {
  const ts = Number(v && v.ts);
  if (!(ts > 0)) return "";
  return localDateKey(ts);
}

export function getFilteredAuditLogRows() {
  const q = normalizeAuditSearchText(document.getElementById("auditSearchInput")?.value || "");
  const usr = String(document.getElementById("auditUserSelect")?.value || "");
  const timeRange = String(document.getElementById("auditTimeSelect")?.value || "");
  const dateExact = String(document.getElementById("auditDateInput")?.value || "").trim();
  const warnOnly = !!document.getElementById("auditWarnOnly")?.checked;
  const nowMs = getCloudNowMs();
  const todayKey = localDateKey(nowMs);
  const cutoffMs = timeRange === "7d" ? (nowMs - 7 * 86400000)
    : (timeRange === "30d" ? (nowMs - 30 * 86400000) : 0);

  return (auditLogCachedRows || []).filter(v => {
    if (!v || typeof v !== "object") return false;
    if (warnOnly && !isAuditWarnRow(v)) return false;
    const uname = displayLoginName(v.by || "");
    if (usr && uname !== usr) return false;
    if (dateExact && auditRowLocalDateKey(v) !== dateExact) return false;
    if (timeRange === "today" && auditRowLocalDateKey(v) !== todayKey) return false;
    if (cutoffMs > 0 && !(Number(v.ts) >= cutoffMs)) return false;
    if (q) {
      const hay = normalizeAuditSearchText(`${uname} ${v.role || ""} ${v.action || ""} ${v.detail || ""}`);
      if (!hay.includes(q)) return false;
    }
    return true;
  });
}

export function renderAuditLogTable() {
  const wrap = document.getElementById("auditLogTableWrap");
  const cntEl = document.getElementById("auditFilterCount");
  if (!wrap) return;
  const total = auditLogCachedRows.length;
  const filtered = getFilteredAuditLogRows();
  if (cntEl) cntEl.textContent = `Hiển thị ${filtered.length} / ${total} dòng`;
  const roleLbl = r => r === "region" ? "Admin" : (r === "manager" ? "Quản lý" : (r === "staff" ? "Nhân viên" : r));
  if (!total) {
    setHtml(wrap, `<div class="cfg-muted">Chưa có thao tác nào được ghi.</div>`);
    return;
  }
  if (!filtered.length) {
    setHtml(wrap, `<div class="cfg-muted" style="padding:12px 0;">Không có dòng nhật ký nào khớp bộ lọc hiện tại.</div>`);
    return;
  }
  setHtml(wrap, `<div style="overflow:auto; max-height:58vh;"><table class="rr-table"><thead><tr><th>Thời gian</th><th>Tài khoản</th><th>Thao tác</th><th>Chi tiết</th></tr></thead><tbody>${filtered.map(v => {
    const warn = isAuditWarnRow(v);
    return `<tr${warn ? ' style="background:#fef2f2;"' : ""}><td style="white-space:nowrap;">${escXml(v.ts ? new Date(Number(v.ts)).toLocaleString("vi-VN", { timeZone: "Asia/Ho_Chi_Minh" }) : "")}</td><td>${escXml(displayLoginName(v.by))}<div class="cfg-muted" style="font-size:12px;">${escXml(roleLbl(v.role || ""))}</div></td><td><strong>${escXml(v.action || "")}</strong></td><td style="white-space:normal; word-break:break-word;">${escXml(v.detail || "")}</td></tr>`;
  }).join("")}</tbody></table></div>`);
}

export function resetAuditLogFilters() {
  const s = document.getElementById("auditSearchInput"); if (s) s.value = "";
  const u = document.getElementById("auditUserSelect"); if (u) u.value = "";
  const t = document.getElementById("auditTimeSelect"); if (t) t.value = "";
  const d = document.getElementById("auditDateInput"); if (d) d.value = "";
  const w = document.getElementById("auditWarnOnly"); if (w) w.checked = false;
  renderAuditLogTable();
}

export function exportFilteredAuditLogCsv() {
  const filtered = getFilteredAuditLogRows();
  if (!filtered.length) { showQuickToast("⚠️ Không có dòng nào để xuất CSV"); return; }
  const csvEsc = (val) => '"' + String(val === undefined || val === null ? "" : val).replace(/"/g, '""') + '"';
  const lines = [["Thoi gian", "Tai khoan", "Quyen", "Thao tac", "Chi tiet"].map(csvEsc).join(",")];
  filtered.forEach(v => {
    const tsStr = v.ts ? new Date(Number(v.ts)).toLocaleString("vi-VN", { timeZone: "Asia/Ho_Chi_Minh" }) : "";
    lines.push([tsStr, displayLoginName(v.by || ""), v.role || "", v.action || "", v.detail || ""].map(csvEsc).join(","));
  });
  const blob = new Blob(["\uFEFF" + lines.join("\r\n")], { type: "text/csv;charset=utf-8;" });
  const a = document.createElement("a");
  const url = URL.createObjectURL(blob);
  a.href = url;
  a.download = `Nhat_Ky_Thao_Tac_HNI23_${localDateKey()}.csv`;
  document.body.appendChild(a);
  a.click();
  setTimeout(() => { a.remove(); URL.revokeObjectURL(url); }, 1000);
  showQuickToast(`✅ Đã xuất ${filtered.length} dòng nhật ký (.csv)`);
}

export async function openCloudAuditLog() {
  if (!fbDb || !cloudUser) { uiAlert("Hãy đăng nhập Cloud trước."); return; }
  if (isRealStaffAccount()) { blockIfStaffCloudAccount("Xem nhật ký thao tác"); return; }
  const bd = openV751Modal("auditLogModal", "📜 Nhật ký thao tác (tối đa 500 dòng gần nhất)", `<div class="cfg-muted">⏳ Đang tải...</div>`, 860);
  try {
    const storeId = getCloudStoreId(getSavedCloudConfig());
    const snap = await fbDb.ref(`stores/${storeId}/audit`).orderByKey().limitToLast(500).once("value");
    const rows = [];
    snap.forEach(ch => { const v = ch.val() || {}; rows.push(v); });
    rows.reverse();
    setAuditLogCachedRows(rows);
    const users = Array.from(new Set(rows.map(r => displayLoginName(r && r.by || "")).filter(Boolean))).sort((a, b) => a.localeCompare(b));
    const barHtml = `
      <div class="audit-filter-bar">
        <input type="text" id="auditSearchInput" placeholder="🔍 Tìm thao tác, chi tiết, tài khoản..." data-act-input="renderAuditLogTable()">
        <select id="auditUserSelect" data-act-change="renderAuditLogTable()" title="Lọc theo tài khoản">
          <option value="">Tất cả tài khoản</option>
          ${users.map(u => `<option value="${escXml(u)}">${escXml(u)}</option>`).join("")}
        </select>
        <select id="auditTimeSelect" data-act-change="renderAuditLogTable()" title="Lọc nhanh khoảng thời gian">
          <option value="">Tất cả thời gian</option>
          <option value="today">Hôm nay</option>
          <option value="7d">7 ngày gần đây</option>
          <option value="30d">30 ngày gần đây</option>
        </select>
        <input type="date" id="auditDateInput" data-act-change="renderAuditLogTable()" title="Lọc đúng 1 ngày">
        <label class="audit-filter-warn-lbl"><input type="checkbox" id="auditWarnOnly" data-act-change="renderAuditLogTable()"> ⚠️ Chỉ cảnh báo</label>
        <button type="button" class="btn-white btn-sm" data-act-click="resetAuditLogFilters()">✕ Xóa lọc</button>
      </div>
      <div class="audit-filter-meta">
        <span id="auditFilterCount"></span>
        <button type="button" class="btn-white btn-sm" data-act-click="exportFilteredAuditLogCsv()">⬇ Xuất CSV</button>
      </div>
      <div id="auditLogTableWrap"></div>`;
    setHtml(bd.querySelector(".v751-body"), barHtml);
    renderAuditLogTable();
  } catch (err) {
    setHtml(bd.querySelector(".v751-body"), `<div style="color:#b91c1c;">✖ Không đọc được nhật ký: ${escXml(err && err.message ? err.message : String(err))}<br/>Kiểm tra đã dán Rules mới nhất lên Firebase chưa (Admin: Cấu hình &amp; Phân quyền → 📋 Copy Rules Firebase).</div>`);
  }
}

export async function triggerManualCloudBackupNow(btn) {
  if (blockIfNotRegion("Sao lưu Cloud ngay bây giờ")) return;
  if (btn && btn.disabled) return;
  if (btn) btn.disabled = true;
  try {
    const ok = await maybeRunDailyCloudBackup(true);
    if (ok) showQuickToast("✅ Đã tạo bản sao lưu Cloud hôm nay!");
    await openCloudBackupList();
  } finally {
    if (btn && btn.isConnected) btn.disabled = false;
  }
}

export async function openCloudBackupList() {
  if (!fbDb || !cloudUser) { uiAlert("Hãy đăng nhập Cloud trước."); return; }
  if (blockIfNotRegion("Xem & khôi phục bản sao lưu Cloud")) return;
  const bd = openV751Modal("cloudBackupModal", "🗂 Sao lưu Cloud tự động (7 ngày gần nhất)", `<div class="cfg-muted">⏳ Đang tải...</div>`, 640);
  try {
    const storeId = getCloudStoreId(getSavedCloudConfig());
    const idx = (await fbDb.ref(`stores/${storeId}/backupIndex`).once("value")).val() || {};
    const keys = Object.keys(idx).sort().reverse();
    const rows = keys.map(k => {
      const v = idx[k] || {};
      return `<tr><td><strong>${escXml(k.split("-").reverse().join("/"))}</strong><div class="cfg-muted" style="font-size:12px;">${escXml(v.createdAt ? new Date(Number(v.createdAt)).toLocaleTimeString("vi-VN", { timeZone: "Asia/Ho_Chi_Minh" }) : "")} • ${escXml(displayLoginName(v.by || ""))}</div></td>
        <td style="font-size:12.5px;">${escXml(String(v.months || "").split(",").map(x => x.slice(5) + "/" + x.slice(0, 4)).join(", "))}<div class="cfg-muted" style="font-size:12px;">${escXml(fmtBytesVN(Number(v.size) || 0))}</div></td>
        <td style="text-align:right;"><button type="button" class="btn-amber btn-sm" data-bk="${escXml(cleanIdStr(k, 20))}" data-act-click="restoreCloudBackup(this.dataset.bk, this)">↩ Khôi phục</button></td></tr>`;
    }).join("");
    setHtml(bd.querySelector(".v751-body"), `<div class="cfg-muted" style="font-size:13px; margin-bottom:8px;">Mỗi ngày, máy Quản lý / Admin đầu tiên mở web sẽ tự lưu 1 bản toàn bộ số liệu lên Cloud. Giữ 7 bản gần nhất. Chỉ Admin khôi phục được.</div>
      ${keys.length ? `<div style="overflow:auto;"><table class="rr-table"><thead><tr><th>Ngày</th><th>Các tháng</th><th></th></tr></thead><tbody>${rows}</tbody></table></div>` : `<div class="cfg-muted">Chưa có bản sao lưu nào.</div>`}
      <div class="cfg-btn-row" style="margin-top:8px;"><button type="button" class="btn-white btn-sm" data-act-click="triggerManualCloudBackupNow(this)">💾 Sao lưu ngay bây giờ</button></div>`);
  } catch (err) {
    setHtml(bd.querySelector(".v751-body"), `<div style="color:#b91c1c;">✖ Không đọc được danh sách sao lưu: ${escXml(err && err.message ? err.message : String(err))}<br/>Kiểm tra đã dán Rules mới nhất lên Firebase chưa (Admin: Cấu hình &amp; Phân quyền → 📋 Copy Rules Firebase).</div>`);
  }
}

export async function restoreCloudBackup(key, btn) {
  if (blockIfNotRegion("Khôi phục bản sao lưu Cloud")) return;
  if (!fbDb || !cloudUser) { uiAlert("Hãy đăng nhập Cloud trước."); return; }
  const k = cleanIdStr(key, 20);
  if (!k) return;
  if (btn && btn.disabled) return;
  if (btn) btn.disabled = true;
  try {
    const storeId = getCloudStoreId(getSavedCloudConfig());
    const v = (await fbDb.ref(`stores/${storeId}/backups/${k}`).once("value")).val();
    if (!v || typeof v.payload !== "string") { uiAlert("Không tìm thấy bản sao lưu " + k); return; }
    const m = document.getElementById("cloudBackupModal"); if (m) m.classList.remove("open");
    await callChunkFn("export", "processJsonFileObject", new File([v.payload], `Sao_Luu_Cloud_HNI23_${k}.json`, { type: "application/json" }));
  } catch (err) {
    uiAlert("✖ Không tải được bản sao lưu: " + (err && err.message ? err.message : err));
  } finally {
    if (btn && btn.isConnected) btn.disabled = false;
  }
}

export function groupClientErrors(rows) {
  const map = new Map();
  (rows || []).forEach(r => {
    if (!r || !r.msg) return;
    const k = `${r.msg}|${r.where || ""}`;
    const g = map.get(k) || { msg: r.msg, where: r.where || "", stack: r.stack || "", count: 0, last: 0, users: new Set(), vers: new Set() };
    g.count++;
    g.last = Math.max(g.last, Number(r.ts) || Number(r.at) || 0);
    if (r.by) g.users.add(displayLoginName(r.by));
    if (r.ver) g.vers.add(r.ver);
    if (!g.stack && r.stack) g.stack = r.stack;
    map.set(k, g);
  });
  return Array.from(map.values()).sort((a, b) => b.last - a.last);
}

// V21.4: lỗi bị bỏ qua có chủ đích trên CHÍNH máy này (swallow trong core/diag.js) — không gửi lên Cloud, chỉ để chẩn đoán.
export function renderSwallowedErrorsHtml() {
  const list = getSwallowedErrors().sort((a, b) => b.last - a.last).slice(0, 30);
  if (!list.length) return `<div class="cfg-muted" style="margin-top:10px;">Máy này: chưa có lỗi nào bị bỏ qua.</div>`;
  return `<details style="margin-top:10px;"><summary>🔎 Máy này: ${list.length} lỗi đã bỏ qua (không ảnh hưởng dữ liệu, dùng để chẩn đoán)</summary>
    <div style="overflow:auto; max-height:30vh;"><table class="rr-table"><thead><tr><th>Chỗ</th><th>Số lần</th><th>Lỗi</th></tr></thead><tbody>${
      list.map(it => `<tr><td style="font-size:12px;">${escXml(it.where)}</td><td class="center">${it.count}</td><td style="white-space:normal; word-break:break-word; font-size:12px;">${escXml(it.msg)}</td></tr>`).join("")
    }</tbody></table></div></details>`;
}

export async function openClientErrorLog() {
  if (!fbDb || !cloudUser) { uiAlert("Hãy đăng nhập Cloud trước."); return; }
  if (isRealStaffAccount()) { blockIfStaffCloudAccount("Xem lỗi trên các máy"); return; }
  const bd = openV751Modal("clientErrorModal", "🐞 Lỗi trên các máy (300 lần gần nhất)", `<div class="cfg-muted">⏳ Đang tải...</div>`, 860);
  const body = bd.querySelector(".v751-body");
  try {
    const storeId = getCloudStoreId(getSavedCloudConfig());
    const snap = await fbDb.ref(`stores/${storeId}/clientErrors`).orderByKey().limitToLast(300).once("value");
    const rows = [];
    snap.forEach(ch => { rows.push(ch.val() || {}); });
    const groups = groupClientErrors(rows);
    if (!groups.length) {
      setHtml(body, `<div class="cfg-muted">✅ Chưa có lỗi nào được ghi nhận trên các máy.</div>${renderSwallowedErrorsHtml()}`);
      return;
    }
    setHtml(body, `
      <div class="cfg-muted" style="margin-bottom:8px;">Lỗi chương trình tự ghi lại từ máy NV / Quản lý (gộp các lỗi giống nhau). Gửi ảnh màn hình mục này cho người phát triển để sửa nhanh.</div>
      <div style="overflow:auto; max-height:58vh;"><table class="rr-table"><thead><tr><th>Lần cuối</th><th>Số lần</th><th>Lỗi</th><th>Máy / bản</th></tr></thead><tbody>${
        groups.map(g => `<tr><td style="white-space:nowrap;">${escXml(g.last ? new Date(g.last).toLocaleString("vi-VN", { timeZone: "Asia/Ho_Chi_Minh" }) : "")}</td>
          <td class="center"><strong>${g.count}</strong></td>
          <td style="white-space:normal; word-break:break-word;"><strong>${escXml(g.msg)}</strong>${g.where ? `<div class="cfg-muted" style="font-size:12px;">${escXml(g.where)}</div>` : ""}${g.stack ? `<details><summary style="font-size:12px;">Chi tiết</summary><pre style="white-space:pre-wrap; font-size:11px;">${escXml(g.stack)}</pre></details>` : ""}</td>
          <td style="white-space:normal; font-size:12px;">${escXml(Array.from(g.users).join(", "))}<div class="cfg-muted">${escXml(Array.from(g.vers).join(", "))}</div></td></tr>`).join("")
      }</tbody></table></div>
      <div style="margin-top:10px; display:flex; justify-content:flex-end;"><button type="button" class="btn-white btn-sm" style="border:1px solid #fca5a5; color:#b91c1c;" data-act-click="clearClientErrorLog()">🗑 Xóa hết (đã xử lý)</button></div>${renderSwallowedErrorsHtml()}`);
  } catch (err) {
    setHtml(body, `<div style="color:#b91c1c;">✖ Không đọc được danh sách lỗi: ${escXml(err && err.message ? err.message : String(err))}<br/>Kiểm tra đã đưa Rules mới nhất lên Firebase chưa.</div>`);
  }
}

export async function clearClientErrorLog() {
  if (!fbDb || !cloudUser || isRealStaffAccount()) return;
  if (!(await uiConfirm("Xóa toàn bộ danh sách lỗi trên các máy (đánh dấu đã xử lý)?"))) return;
  try {
    const storeId = getCloudStoreId(getSavedCloudConfig());
    const snap = await fbDb.ref(`stores/${storeId}/clientErrors`).once("value");
    const up = {};
    snap.forEach(ch => { up[ch.key] = null; });
    if (Object.keys(up).length) await fbDb.ref(`stores/${storeId}/clientErrors`).update(up);
    try { auditLog("Xóa danh sách lỗi trên các máy", `${Object.keys(up).length} mục`); } catch (e) { swallow(e, "04b-audit-backup-modals:370"); }
    openClientErrorLog();
  } catch (err) {
    uiAlert("Không xóa được: " + (err && err.message ? err.message : String(err)));
  }
}
