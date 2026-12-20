// Phần 2 của 03-confirm-receipt-fab.js (V22.0: tách để mỗi file dưới 450 dòng code). File này chỉ import từ file gốc, file gốc không import ngược lại.
import { getMonthKey } from "../core/01-core-dialogs-state.js";
import { calcDay, ensureMonth } from "../core/02-month-day-calc.js";
import { isDayLocked } from "../data-mutations/04-data-mutations-p2.js";
import { getHandoverActiveStaffIndices } from "../print-export-storage/00-export-core-helpers.js";
import { escXml, showQuickToast } from "../core/ui-toast.js";
import { flushActiveInputBeforeAction } from "../print-export-storage/07-folder-sync-portable.js";
import { hasOwn } from "../pure/data-sanitize.js";
import { getDayStaffName, parseStrictIntIndex } from "../pure/day-staff.js";
import { fmt, fmtSigned } from "../pure/format-vn.js";
import { renderApp, renderTabs } from "./02-render-views.js";
import { currentMonth, currentTab, currentYear } from "../state/core.js";
import { mgrReceiptDay, setMgrReceiptDay } from "../state/render.js";
import { managerPreviewStaffMode } from "../state/undo-auth-admin.js";
import { finishDayDeviceCheck } from "../undo-auth-admin/03-device-presence.js";
import { getActiveStaffSelfEditIdx, getStaffDayEditRestriction, isStaffCloudAccount } from "../undo-auth-admin/06-staff-code-unlock.js";
import { blockIfStaffCloudAccount } from "../undo-auth-admin/07-act-as-staff.js";
import { commitManagerReceiptSilent, ensureV67ModalEl, isStaffDiffApproved } from "../core/ports.js";
import { setHtml } from "../core/safe-html.js";
import { swallow } from "../core/diag.js";
import { confirmStaffCashClose, getStaffConfirmSig } from "./03-confirm-receipt-fab.js";

// ==================== NÚT NỔI THU GỌN HÌNH TRÒN — di chuột vào tự bung ngang ====================
// Điện thoại (không có chuột): chạm lần 1 để bung xem chữ, chạm lần 2 mới thực hiện (tránh bấm nhầm).
export function compactFab(el) {
  if (!el) return;
  el.classList.add("fab-compact");
  if (el.dataset.cfHtml === el.innerHTML) return;
  const tmp = document.createElement("div"); setHtml(tmp, el.innerHTML);
  if (tmp.querySelector(".fab-ico")) { el.dataset.cfHtml = el.innerHTML; return; }
  const sm = tmp.querySelector("small"); const sub = sm ? sm.textContent.trim() : "";
  if (sm) sm.remove();
  const txt = tmp.textContent.replace(/\s+/g, " ").trim();
  let ico = "•", title = txt;
  const m = txt.match(/^(\S+)\s+([\s\S]+)$/);
  if (m && !/[0-9A-Za-zÀ-ỹ]/.test(m[1])) { ico = m[1]; title = m[2]; }
  setHtml(el, `<span class="fab-ico" aria-hidden="true">${escXml(ico)}</span><span class="fab-body"><b>${escXml(title)}</b>${sub ? ` <small>${escXml(sub)}</small>` : ""}</span>`);
  // V18.4: tên đọc cho trình đọc màn hình phải chứa đúng chữ đang hiện trên nút (WCAG 2.5.3 "Label in Name").
  el.setAttribute("aria-label", title + (sub ? " " + sub : ""));
  el.dataset.cfHtml = el.innerHTML;
}
export function renderStaffConfirmFab() {
  renderStaffConfirmFabInner();
  const fab = document.getElementById("staffConfirmFab");
  compactFab(fab);
  // V18.2: điện thoại — nút luôn bung, ghi rõ chữ (bấm 1 lần là mở hộp xác nhận), kiêm thanh báo thừa/thiếu luôn hiện.
  if (fab && fab.style.display !== "none" && window.matchMedia && window.matchMedia("(max-width: 640px)").matches) fab.classList.add("is-expanded");
}
export function renderMgrReceiptFab() { renderMgrReceiptFabInner(); compactFab(document.getElementById("mgrReceiptFab")); }
export function renderStaffConfirmFabInner() {
  let fab = document.getElementById("staffConfirmFab");
  const show = isStaffCloudAccount() && String(currentTab).startsWith("day-")
    && !document.body.classList.contains("cloud-gate-locked") && !document.body.classList.contains("app-locked");
  if (!show) { if (fab) { fab.style.display = "none"; fab.classList.remove("is-open"); } return; }
  if (!fab) {
    fab = document.createElement("button");
    fab.type = "button";
    fab.id = "staffConfirmFab";
    fab.className = "staff-confirm-fab no-print";
    fab.addEventListener("click", confirmStaffCashClose);
    fab.__hniBound = true;
    document.body.appendChild(fab);
  }
  if (!fab.__hniBound) { fab.addEventListener("click", confirmStaffCashClose); fab.__hniBound = true; } // nút cũ chép cứng trong index.html
  fab.style.display = "";
  const dayNum = Number(String(currentTab).replace("day-", "")) || 1;
  const slot = getActiveStaffSelfEditIdx(getMonthKey(), dayNum);
  const m = ensureMonth();
  const d = m.days[dayNum];
  fab.classList.remove("is-done", "is-warn", "is-locked", "is-expanded");
  if (slot < 0) {
    setHtml(fab, `🔑 Nhập Mã NV để chốt tiền`);
    return;
  }
  const cf = (d && Array.isArray(d.staffConfirms)) ? d.staffConfirms[slot] : null;
  const dr = getStaffDayEditRestriction(currentYear, currentMonth, dayNum);
  const c = calcDay(dayNum);
  const diff = Math.round(Number(c.staffDiff[slot]) || 0);
  if (d && d.locked) {
    fab.classList.add("is-locked");
    fab.style.cursor = "pointer";
    const rc = d.mgrReceipt && d.mgrReceipt.ts ? d.mgrReceipt : null;
    setHtml(fab, rc
      ? `📥 Quản lý đã nhận tiền lúc ${escXml(rc.time)}${cf ? `<small>Bạn chốt lúc ${escXml(cf.time)}</small>` : ""}`
      : (cf ? `🔒 Đã khóa sổ • Bạn chốt lúc ${escXml(cf.time)}` : `🔒 Ngày đã khóa sổ`));
    return;
  }
  if (!dr.allowed) {
    fab.classList.add("is-locked");
    setHtml(fab, dr.code === "after_cutoff"
      ? `🔒 Đã quá 23h — ngày đã tự khóa sửa<small>Cần sửa thì nhờ Quản lý</small>`
      : `👁️ Chỉ xem (${dr.code === "future" ? "Ngày tương lai" : "Ngày cũ"})<small>Chỉ sửa hôm nay, trước 23h</small>`);
    return;
  }
  if (cf && cf.ts) {
    const changed = cf.sig && cf.sig !== getStaffConfirmSig(c, slot);
    fab.classList.add(changed ? "is-warn" : "is-done");
    setHtml(fab, changed
      ? `⚠️ Đã sửa số sau khi chốt (${escXml(cf.time)}) — Bấm xác nhận lại`
      : `✓ Đã chốt tiền lúc ${escXml(cf.time)}<small>Đã tạm khóa sửa • Bấm để mở sửa lại</small>`);
    return;
  }
  const chotF = Math.round(Number(c.staffChot[slot]) || 0);
  const nopF = Math.round(Number(c.staffNop[slot]) || 0);
  if (diff !== 0 && (chotF !== 0 || nopF !== 0)) {
    // đang thừa/thiếu -> nút luôn mở dài (không thu thành biểu tượng) để NV thấy phải giải trình.
    fab.classList.add("is-warn", "is-expanded");
    setHtml(fab, `🚨 Giải trình chênh lệch &amp; XN chốt tiền<small>${diff > 0 ? "Đang thừa " : "Đang thiếu "}${fmt(Math.abs(diff))}đ • bắt buộc chọn lý do</small>`);
    return;
  }
  setHtml(fab, `✅ Xác nhận đã chốt tiền<small>${nopF ? `Đã đếm ${fmt(nopF)}đ • ` : ""}Tiền mặt khớp 0đ</small>`);
}
// ==================== NÚT NỔI [📥 ĐÃ NHẬN TIỀN] CHO QUẢN LÝ ====================
export function getMgrReceiptSig(dayNum) {
  const dN = parseStrictIntIndex(dayNum);
  if (!Number.isInteger(dN) || dN < 1 || dN > 31) return "";
  const c = calcDay(dN);
  return getHandoverActiveStaffIndices(dN).map(s => `${s}:${getStaffConfirmSig(c, s)}`).join(",");
}
export function getMgrReceiptStatus(dayNum) {
  const dN = parseStrictIntIndex(dayNum);
  const m = ensureMonth();
  if (!Number.isInteger(dN) || dN < 1 || dN > 31) {
    return { d: null, c: calcDay(dN), list: [], okCount: 0 };
  }
  const d = (m && m.days && hasOwn(m.days, String(dN))) ? m.days[dN] : null;
  const c = calcDay(dN);
  const active = getHandoverActiveStaffIndices(dN);
  const list = active.map(s => {
    const cf = (d && Array.isArray(d.staffConfirms)) ? d.staffConfirms[s] : null;
    const confirmed = !!(cf && cf.ts);
    const changed = confirmed && cf.sig && cf.sig !== getStaffConfirmSig(c, s);
    return { s, name: getDayStaffName(m, dN, s), cf, confirmed, changed,
      chot: Math.round(Number(c.staffChot[s]) || 0), nop: Math.round(Number(c.staffNop[s]) || 0), diff: Math.round(Number(c.staffDiff[s]) || 0) };
  });
  return { d, c, list, okCount: list.filter(x => x.confirmed && !x.changed).length };
}
export function updateFabBodyPadding() {
  const vis = ["staffConfirmFab", "mgrReceiptFab"].some(id => { const el = document.getElementById(id); return el && el.style.display !== "none"; });
  document.body.classList.toggle("has-fab", vis);
}
export function renderMgrReceiptFabInner() {
  let fab = document.getElementById("mgrReceiptFab");
  const show = !isStaffCloudAccount() && !managerPreviewStaffMode && String(currentTab).startsWith("day-")
    && !document.body.classList.contains("cloud-gate-locked") && !document.body.classList.contains("app-locked");
  if (!show) { if (fab) { fab.style.display = "none"; fab.classList.remove("is-open"); } return; }
  if (!fab) {
    fab = document.createElement("button");
    fab.type = "button";
    fab.id = "mgrReceiptFab";
    fab.className = "staff-confirm-fab mgr-receipt-fab no-print";
    fab.addEventListener("click", confirmManagerReceipt);
    fab.__hniBound = true;
    document.body.appendChild(fab);
  }
  if (!fab.__hniBound) { fab.addEventListener("click", confirmManagerReceipt); fab.__hniBound = true; } // nút cũ chép cứng trong index.html
  const dayNum = Number(String(currentTab).replace("day-", "")) || 1;
  const { d, list, okCount } = getMgrReceiptStatus(dayNum);
  if (!list.length) { fab.style.display = "none"; fab.classList.remove("is-open"); return; }
  fab.style.display = "";
  fab.classList.remove("is-done", "is-warn", "is-locked");
  const rc = d && d.mgrReceipt && d.mgrReceipt.ts ? d.mgrReceipt : null;
  if (rc && d.locked) {
    const changed = rc.sig && rc.sig !== getMgrReceiptSig(dayNum);
    fab.classList.add(changed ? "is-warn" : "is-done");
    setHtml(fab, `📥 Đã nhận tiền lúc ${escXml(rc.time)}<small>${changed ? "Số đã đổi sau khi nhận" : "Ngày đã khóa sổ"}</small>`);
    return;
  }
  if (rc && !d.locked) {
    fab.classList.add("is-warn");
    setHtml(fab, `📥 Nhận lại tiền<small>Đã mở khóa sau khi nhận lúc ${escXml(rc.time)}</small>`);
    return;
  }
  if (d && d.locked) {
    fab.classList.add("is-locked");
    setHtml(fab, `🔒 Ngày đã khóa sổ<small>Chưa ghi nhận giờ nhận tiền</small>`);
    return;
  }
  if (okCount < list.length) fab.classList.add("is-warn");
  setHtml(fab, `📥 Đã nhận tiền<small>${okCount}/${list.length} NV đã xác nhận chốt</small>`);
}
export function confirmManagerReceipt() {
  if (blockIfStaffCloudAccount("Xác nhận Quản lý đã nhận tiền")) return;
  const dayNum = Number(String(currentTab).replace("day-", "")) || 0;
  if (!dayNum) return;
  flushActiveInputBeforeAction();
  const { d, list } = getMgrReceiptStatus(dayNum);
  if (!d || !list.length) { showQuickToast("Ngày này chưa có nhân viên nào có số liệu."); return; }
  setMgrReceiptDay(dayNum);
  renderMgrReceiptModal();
  ensureV67ModalEl("mgrReceiptModal", "mgrReceiptTitle").classList.add("open");
}
// mở bảng Nhận tiền cho 1 ngày cụ thể (nút trong Pre-Lock Guard gọi, trước đây hàm này bị thiếu).
export function openMgrReceiptModal(dayNum) {
  const n = Number(dayNum) || 0;
  if (!n) return;
  setMgrReceiptDay(n);
  renderMgrReceiptModal();
  ensureV67ModalEl("mgrReceiptModal", "mgrReceiptTitle").classList.add("open");
}
export function closeMgrReceiptModal() { const bd = document.getElementById("mgrReceiptModal"); if (bd) bd.classList.remove("open"); }
export function renderMgrReceiptModal() {
  const bd = ensureV67ModalEl("mgrReceiptModal", "mgrReceiptTitle");
  const dayNum = mgrReceiptDay;
  if (!dayNum) return;
  try { flushActiveInputBeforeAction(); } catch (e) { swallow(e, "03-confirm-receipt-fab:568"); }
  const { d, list, okCount } = getMgrReceiptStatus(dayNum);
  const locked = !!(d && d.locked);
  const rc = d && d.mgrReceipt && d.mgrReceipt.ts ? d.mgrReceipt : null;
  const ds = `${String(dayNum).padStart(2, "0")}/${String(currentMonth).padStart(2, "0")}/${currentYear}`;
  const totalNop = list.reduce((a, x) => a + x.nop, 0);
  const notCf = list.filter(x => !x.confirmed);
  const changed = list.filter(x => x.changed);
  const diffPend = list.filter(x => x.diff !== 0 && (x.chot !== 0 || x.nop !== 0) && !isStaffDiffApproved(x));
  const rows = list.map(x => {
    let st, cls;
    if (!x.confirmed) { st = "⛔ Chưa xác nhận"; cls = "lv-warn"; }
    else if (x.changed) { st = `✏️ Sửa số sau XN ${escXml(x.cf.time || "")}`; cls = "lv-warn"; }
    else { st = `✓ XN ${escXml(x.cf.time || "")}${x.cf.byMgr ? " (QL)" : ""}`; cls = "lv-ok"; }
    const diffTxt = x.diff ? `<span style="color:${x.diff < 0 ? "#b91c1c" : "#b45309"};font-weight:700;">${fmtSigned(x.diff)}</span>` : `<span style="color:#15803d;">0</span>`;
    const appr = x.diff && isStaffDiffApproved(x) ? ` <span style="color:#15803d;">✓ QL duyệt</span>` : "";
    const reason = x.cf && x.cf.reason ? `<div style="font-size:12px;color:#475569;">📝 ${escXml(x.cf.reason)}</div>` : "";
    const acts = locked ? "" : [
      !x.confirmed ? `<button type="button" class="btn-white btn-sm" data-act-click="mgrTodoConfirmForStaff(${dayNum}, ${x.s}, true)">✓ XN thay</button>` : "",
      x.changed ? `<button type="button" class="btn-white btn-sm" data-act-click="mgrTodoAcceptChanged(${dayNum}, ${x.s}, true)">✓ Nhận số mới</button>` : "",
      (x.diff !== 0 && (x.chot !== 0 || x.nop !== 0) && !isStaffDiffApproved(x)) ? `<button type="button" class="btn-white btn-sm" data-act-click="mgrTodoApproveDiff(${dayNum}, ${x.s}, true)">✓ Duyệt lệch</button>` : ""
    ].join("");
    return `<tr class="${cls}"><td><strong>${escXml(x.name)}</strong>${reason}</td><td style="text-align:right;">${fmt(x.chot)}</td><td style="text-align:right;">${fmt(x.nop)}</td><td style="text-align:right;">${diffTxt}${appr}</td><td>${st}</td><td style="white-space:nowrap;">${acts}</td></tr>`;
  }).join("");
  const warn = [];
  if (notCf.length) warn.push(`Còn ${notCf.length} NV chưa bấm xác nhận chốt tiền: ${notCf.map(x => escXml(x.name)).join(", ")}. Có thể bấm <b>✓ XN thay</b> nếu đã kiểm tiền trực tiếp với NV.`);
  if (changed.length) warn.push(`${changed.length} NV đã sửa số sau khi xác nhận.`);
  if (diffPend.length) warn.push(`${diffPend.length} NV đang lệch tiền chưa được duyệt.`);
  const head = locked
    ? `<div class="v67-warnbox" style="margin-top:10px;background:#ecfdf5;border-color:#a7f3d0;color:#065f46;">${rc ? `📥 Đã nhận tiền lúc <b>${escXml(rc.time)}</b>${rc.who ? " (" + escXml(rc.who) + ")" : ""} • ` : ""}🔒 Ngày đã khóa sổ. Muốn sửa hoặc nhận lại, bấm <b>🔓 Mở khóa ngày</b>.</div>`
    : (warn.length ? `<div class="v67-warnbox" style="margin-top:10px;">⚠️ ${warn.join("<br>⚠️ ")}</div>` : `<div class="v67-warnbox" style="margin-top:10px;background:#ecfdf5;border-color:#a7f3d0;color:#065f46;">✓ Tất cả NV đã xác nhận, không còn lệch chưa duyệt. Có thể nhận tiền &amp; khóa sổ.</div>`);
  const bulk = locked ? "" : [
    notCf.length > 1 ? `<button type="button" class="btn-white" data-act-click="mgrTodoConfirmForStaff(${dayNum}, -1, true)">✓ XN thay tất cả (${notCf.length})</button>` : "",
    changed.length > 1 ? `<button type="button" class="btn-white" data-act-click="mgrTodoAcceptChanged(${dayNum}, -1, true)">✓ Nhận số mới tất cả (${changed.length})</button>` : "",
    diffPend.length > 1 ? `<button type="button" class="btn-white" data-act-click="mgrTodoApproveDiff(${dayNum}, -1, true)">✓ Duyệt lệch tất cả (${diffPend.length})</button>` : ""
  ].join("");
  setHtml(bd, `<div class="modal v67-modal" style="max-width:min(760px, calc(100vw - 16px)) !important;">
    <h3 id="mgrReceiptTitle" style="margin:0;">📥 Quản lý nhận tiền — Ngày ${ds}</h3>
    <p style="margin:6px 0 0;color:#475569;font-size:13px;">${okCount}/${list.length} NV đã xác nhận • Tổng tiền mặt nhận <strong>${fmt(totalNop)} đ</strong></p>
    ${head}
    <div style="overflow-x:auto;margin-top:10px;"><table class="mgr-rc-table" style="width:100%;border-collapse:collapse;font-size:13px;">
      <thead><tr style="background:#f1f5f9;"><th style="text-align:left;padding:5px;">Nhân viên</th><th style="text-align:right;padding:5px;">Phải nộp</th><th style="text-align:right;padding:5px;">Đã kê</th><th style="text-align:right;padding:5px;">Lệch</th><th style="text-align:left;padding:5px;">Trạng thái</th><th></th></tr></thead>
      <tbody>${rows}</tbody></table></div>
    <div class="modal-footer" style="margin-top:12px;display:flex;gap:8px;justify-content:flex-end;flex-wrap:wrap;">
      <button type="button" class="btn-white" data-act-click="closeMgrReceiptModal()">Đóng</button>
      <button type="button" class="btn-white" data-act-click="closeMgrReceiptModal(); openHandoverModal(${dayNum})" id="btnRcHandover">🧾 Biên bản bàn giao</button>
      ${bulk}
      ${locked ? `<button type="button" class="btn-white" data-act-click="closeMgrReceiptModal(); toggleDayLock(${dayNum})">🔓 Mở khóa ngày</button>`
        : `<button type="button" class="btn-blue" id="btnRcCommit" data-act-click="commitMgrReceiptFromModal(${dayNum})">📥 ${notCf.length || changed.length || diffPend.length ? "Vẫn nhận tiền" : "Nhận tiền"} &amp; khóa sổ</button>`}
    </div></div>`);
}
export async function commitMgrReceiptFromModal(dayNum) {
  const dayN = parseStrictIntIndex(dayNum);
  if (!Number.isInteger(dayN) || dayN < 1 || dayN > 31) return;
  if (blockIfStaffCloudAccount("Xác nhận Quản lý đã nhận tiền")) return;
  const targetMk = getMonthKey();
  const btn = document.getElementById("btnRcCommit");
  if (btn && btn.disabled) return;
  const st = getMgrReceiptStatus(dayN);
  const notCfCnt = st.list.length - st.okCount;
  const diffPendCnt = st.list.filter(x => x.diff !== 0 && (x.chot !== 0 || x.nop !== 0) && !isStaffDiffApproved(x)).length;
  const warnParts = [];
  if (notCfCnt > 0) warnParts.push(`${notCfCnt} NV chưa XN`);
  if (diffPendCnt > 0) warnParts.push(`${diffPendCnt} lệch chưa duyệt`);
  // bấm 2 lần khi còn NV chưa xác nhận hoặc lệch chưa duyệt (thay cho hộp confirm của trình duyệt)
  if (warnParts.length && btn && btn.dataset.armed !== "1") {
    btn.dataset.armed = "1";
    btn.textContent = `⚠️ Bấm lần nữa để nhận (${warnParts.join(", ")})`;
    btn.style.background = "#b45309";
    setTimeout(() => {
      if (btn.isConnected) {
        btn.dataset.armed = "";
        btn.style.background = "";
        btn.textContent = "📥 Vẫn nhận tiền & khóa sổ";
      }
    }, 6000);
    return;
  }
  if (btn) btn.disabled = true;
  try {
    const devOk = (typeof finishDayDeviceCheck === "function") ? await finishDayDeviceCheck(dayN) : true;
    if (!devOk) {
      if (btn && btn.isConnected) {
        btn.dataset.armed = "";
        btn.style.background = "";
      }
      return;
    }
    if (blockIfStaffCloudAccount("Xác nhận Quản lý đã nhận tiền")) return;
    if (getMonthKey() !== targetMk) { closeMgrReceiptModal(); return; }
    if (isDayLocked(dayN)) { showQuickToast("Ngày đã khóa sổ."); renderMgrReceiptModal(); return; }
    const time = commitManagerReceiptSilent(dayN, "manual");
    if (!time) { showQuickToast("Ngày đã khóa sổ."); renderMgrReceiptModal(); return; }
    closeMgrReceiptModal();
    renderTabs();
    renderApp();
    showQuickToast(`📥 Đã nhận tiền lúc ${time} • Ngày ${dayN} đã khóa sổ`);
  } finally {
    if (btn && btn.isConnected) btn.disabled = false;
  }
}
