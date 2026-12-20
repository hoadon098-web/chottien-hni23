import { addDayActivityLog, blockIfStaffCloudAccount } from "./07-act-as-staff.js";
import { auditLog } from "./04-late-submits-audit-backup.js";
import { countCkDvTxDuplicates, getCardPickItems, getCkClaimantsMap, getPendingCardClaimState } from "../reports-import/00-reports-core-helpers.js";
import { buildCkItemIdMap } from "../pure/ckdv-merge.js";
import { getMonthKey } from "../core/01-core-dialogs-state.js";
import { saveDB } from "../core/01-core-dialogs-state-p2.js";
import { calcDay, ensureMonth } from "../core/02-month-day-calc.js";
import { isSecCollapsed } from "../core/03-depositors-mb-slip.js";
import { toggleSecCollapse } from "../core/03-depositors-mb-slip-p2.js";
import { clearCloudStaffSlotOverlay } from "../cloud-sync/06-remote-apply-p2.js";
import { cloudServerTimeOffsetMs, cloudUser } from "../state/cloud-sync.js";
import { currentMonth, currentTab, currentYear } from "../state/core.js";
import { escXml, showQuickToast } from "../core/ui-toast.js";
import { flushActiveInputBeforeAction } from "../print-export-storage/07-folder-sync-portable.js";
import { fmt, fmtSigned, vnClockOf } from "../pure/format-vn.js";
import { renderPreLockGuardModalBody } from "../data-mutations/04-data-mutations.js";
import { isDayLocked } from "../data-mutations/04-data-mutations-p2.js";
import { freezeAutoDebtMerge } from "../data-mutations/08-debt-split-month-cfg.js";
import { getDayStaffName } from "../pure/day-staff.js";
import { renderApp, switchTab } from "../render-views/02-render-views.js";
import { getStaffConfirmSig } from "../render-views/03-confirm-receipt-fab.js";
import { confirmManagerReceipt, getMgrReceiptSig, getMgrReceiptStatus, renderMgrReceiptModal } from "../render-views/03-confirm-receipt-fab-p2.js";
import { openCkDvDetailModal } from "../reports-import/11-card-claims.js";
import { managerDecideCardClaim, openCardPickModal } from "../reports-import/11-card-claims-p2.js";
import { maybeTriggerAutoEodOnLock } from "./09-gateway-notify-p2.js";
import { mgrTodoDay, setMgrTodoDay } from "../state/undo-auth-admin.js";
import { openUploadModal } from "../reports-import/01-upload-parse-files.js";
import { pushUndoState } from "./01-undo-redo.js";
import { triggerSmartMultiUpload } from "../core/ports.js";
import { setHtml } from "../core/safe-html.js";
import { uiAlert, uiConfirm } from "../core/ui-dialogs.js";
import { lsGet, lsSetStrict, swallow } from "../core/diag.js";

// ==================== RÚT GỌN BƯỚC CHO QUẢN LÝ ====================
export function flashDayTarget(el, block) {
  if (!el) return;
  if (el.scrollIntoView) el.scrollIntoView({ behavior: "smooth", block: block || "start" });
  el.classList.remove("v67-flash"); void el.offsetWidth; el.classList.add("v67-flash");
  setTimeout(() => el.classList.remove("v67-flash"), 2000);
}
export function expandSecIfCollapsed(secKey) {
  try { if (typeof isSecCollapsed === "function" && isSecCollapsed(secKey) && typeof toggleSecCollapse === "function") toggleSecCollapse(secKey); } catch (e) { swallow(e, "08-manager-shortcuts-approvals:36"); }
}
// QL2: bấm từng bước của thanh tiến độ -> đi thẳng tới việc cần làm
export function goChecklistStep(dayNum, step) {
  const m = ensureMonth(); const d = m.days[dayNum]; if (!d) return;
  const c = calcDay(dayNum);
  if (step === 1) {
    const hasErp = (d.vals.erp || []).some(v => (Number(v) || 0) !== 0);
    const hasDv = (d.vals.dv098 || []).some(v => (Number(v) || 0) !== 0) || (d.vals.bank || []).some(v => (Number(v) || 0) !== 0);
    if ((!hasErp || !hasDv) && !isDayLocked(dayNum)) {
      showQuickToast(!hasErp && !hasDv ? "📤 Chọn file ERP + BCCS2 (chọn nhiều file cùng lúc được)" : (!hasErp ? "📤 Còn thiếu báo cáo ERP — chọn file" : "📤 Còn thiếu báo cáo BCCS2 — chọn file"));
      triggerSmartMultiUpload(dayNum);
      return;
    }
    flashDayTarget(document.getElementById("sec1-card"));
    return;
  }
  if (step === 2) {
    expandSecIfCollapsed("sec2");
    setTimeout(() => {
      const card = document.getElementById("sec2-card");
      flashDayTarget(card);
      const bad = [];
      for (let s = 0; s < 9; s++) {
        const df = Math.round(Number(c.staffDiff[s]) || 0);
        if (df !== 0 && ((Number(c.staffChot[s]) || 0) !== 0 || (Number(c.staffNop[s]) || 0) !== 0)) bad.push(`${getDayStaffName(m, dayNum, s)} ${fmtSigned(df)}đ`);
      }
      if (bad.length) showQuickToast("⚠ Lệch tiền mặt: " + bad.join(" • "));
    }, 60);
    return;
  }
  if (step === 3) {
    const hasCkRep = !!(d.ckDvReport && typeof d.ckDvReport.total === "number");
    if (hasCkRep) { openCkDvDetailModal(dayNum); return; }
    if (!isDayLocked(dayNum)) { openUploadModal(dayNum, "ck_dv"); return; }
    flashDayTarget(document.getElementById("sec1-card"));
    return;
  }
  if (step === 4) { flashDayTarget(document.getElementById("print-zone")); return; }
}

// QL3: gom mọi việc cần duyệt / kiểm tra trong ngày
export function getMgrTodoItems(dayNum) {
  const out = [];
  try {
    const m = ensureMonth(); const d = m.days[dayNum];
    if (!d) return out;
    const locked = isDayLocked(dayNum);
    const c = calcDay(dayNum);
    // 1. Khoản thẻ NV xin nhận
    const pend = getPendingCardClaimState(d);
    const pendList = pend.list || [];
    if (pendList.length) {
      const dupN = pendList.filter(x => x.dup).length;
      const names = [...new Set(pendList.map(x => getDayStaffName(m, dayNum, x.slot)))].join(", ");
      out.push({ id: "card", lv: "warn", ico: "💳", title: `${Object.keys(pend.byId).length} khoản thẻ NV xin nhận chờ duyệt`,
        sub: `Người xin: ${names}${dupN ? ` • ${dupN} yêu cầu bị 2 NV cùng xin (duyệt tay)` : ""}`,
        acts: [
          ...(!locked && pendList.some(x => !x.dup) ? [{ lbl: `✓ Duyệt tất cả${dupN ? " (trừ khoản trùng)" : ""}`, cls: "btn-green", fn: `mgrTodoApproveAllCards(${dayNum})` }] : []),
          { lbl: "Xem", cls: "btn-white", fn: `closeMgrTodoModal(); openCardPickModal(${dayNum}, true)` }
        ] });
    }
    if (!locked) {
      const unassignedPool = getCardPickItems(d).filter(x => x && x.poolOnly && !pend.byId[x.id]);
      if (unassignedPool.length) {
        out.push({ id: "cardpool", lv: "warn", ico: "💳", title: `${unassignedPool.length} khoản thẻ chưa gán vào bảng NV`,
          sub: "Đã nạp từ báo cáo thẻ cuối ngày nhưng chưa gán cho nhân viên nào",
          acts: [{ lbl: "Gán cho NV", cls: "btn-blue", fn: `closeMgrTodoModal(); openCardPickModal(${dayNum}, false, true)` }] });
      }
    }
    // 2. CK DV: khoản 2 NV cùng chọn + dòng trùng mã giao dịch + lệch tổng
    const rep = d.ckDvReport && typeof d.ckDvReport === "object" ? d.ckDvReport : null;
    if (rep && Array.isArray(rep.items)) {
      const claims = getCkClaimantsMap(d);
      const dupClaim = Object.values(claims).filter(a => a.length > 1).length;
      if (dupClaim) out.push({ id: "ckdup", lv: "err", ico: "🏦", title: `${dupClaim} khoản CK DV bị 2 NV cùng chọn`, sub: "Mở bảng CK DV, bấm ✕ cạnh tên người chọn sai",
        acts: [{ lbl: "Mở bảng CK DV", cls: "btn-blue", fn: `closeMgrTodoModal(); openCkDvDetailModal(${dayNum})` }] });
      const txDup = countCkDvTxDuplicates(rep.items);
      if (txDup) out.push({ id: "cktx", lv: "warn", ico: "🧾", title: `${txDup} dòng CK DV trùng mã giao dịch`, sub: "Cùng 1 bút toán bị nạp thành 2 dòng",
        acts: locked ? [] : [{ lbl: "Gỡ dòng trùng", cls: "btn-blue", fn: `closeMgrTodoModal(); managerDedupeCkDv(${dayNum})` }] });
      const ckManual = (d.vals.ck_dv || []).reduce((a, b) => a + (Number(b) || 0), 0);
      if (typeof rep.total === "number" && ckManual !== rep.total) {
        const idMapT = buildCkItemIdMap(rep.items); const unclaimed = rep.items.filter(it => !(claims[idMapT.get(it)] || []).length).length;
        out.push({ id: "ckdiff", lv: "err", ico: "⚖️", title: `CK DV lệch báo cáo ${fmtSigned(ckManual - rep.total)}đ`, sub: `NV nhập ${fmt(ckManual)}đ • Báo cáo ${fmt(rep.total)}đ${unclaimed ? ` • ${unclaimed} khoản chưa ai nhận` : ""}`,
          acts: [{ lbl: "Mở bảng CK DV", cls: "btn-blue", fn: `closeMgrTodoModal(); openCkDvDetailModal(${dayNum})` }] });
      }
    }
    // 3. NV chưa xác nhận / sửa số sau khi xác nhận
    const st = getMgrReceiptStatus(dayNum);
    const notCf = st.list.filter(x => !x.confirmed), changed = st.list.filter(x => x.changed);
    if (!d.locked && notCf.length) out.push({ id: "nocf", lv: "warn", ico: "⏳", title: `${notCf.length}/${st.list.length} NV chưa xác nhận chốt tiền`, sub: notCf.map(x => x.name).join(", "),
      acts: [{ lbl: `✓ QL xác nhận thay (${notCf.length})`, cls: "btn-green", fn: `mgrTodoConfirmForStaff(${dayNum})` }] });
    if (!d.locked && changed.length) out.push({ id: "chg", lv: "warn", ico: "✏️", title: `${changed.length} NV sửa số sau khi xác nhận`, sub: changed.map(x => `${x.name} (XN ${x.cf.time})`).join(", "),
      acts: [{ lbl: "✓ Chấp nhận số mới", cls: "btn-green", fn: `mgrTodoAcceptChanged(${dayNum})` }] });
    // 4. NV lệch tiền mặt — V6.9: kèm lý do NV ghi + nút Duyệt lệch (đã duyệt thì không nhắc nữa)
    const diffs = st.list.filter(x => x.diff !== 0 && (x.chot !== 0 || x.nop !== 0) && !isStaffDiffApproved(x));
    if (diffs.length) out.push({ id: "cash", lv: "err", ico: "💵", title: `${diffs.length} NV lệch tiền mặt chờ duyệt`,
      sub: diffs.map(x => `${x.name}: ${fmtSigned(x.diff)}đ — ${x.cf && x.cf.reason ? "Lý do: " + x.cf.reason : (x.confirmed ? "chưa ghi lý do" : "chưa xác nhận")}`).join(" • "),
      acts: [
        ...(!d.locked ? diffs.map(x => ({ lbl: `✓ Duyệt lệch ${x.name}`, cls: "btn-green", fn: `mgrTodoApproveDiff(${dayNum}, ${x.s})` })) : []),
        ...(!d.locked && diffs.length > 1 ? [{ lbl: `✓ Duyệt tất cả (${diffs.length})`, cls: "btn-green", fn: `mgrTodoApproveDiff(${dayNum}, -1)` }] : []),
        { lbl: "Xem mục II", cls: "btn-white", fn: `closeMgrTodoModal(); goChecklistStep(${dayNum}, 2)` }
      ] });
    // 5. Thiếu báo cáo
    const hasErp = (d.vals.erp || []).some(v => (Number(v) || 0) !== 0);
    const hasDv = (d.vals.dv098 || []).some(v => (Number(v) || 0) !== 0) || (d.vals.bank || []).some(v => (Number(v) || 0) !== 0);
    if (!locked && st.list.length && (!hasErp || !hasDv)) out.push({ id: "rep", lv: "warn", ico: "📤", title: `Chưa nạp ${!hasErp && !hasDv ? "ERP & BCCS2" : (!hasErp ? "ERP" : "BCCS2")}`, sub: "Chọn nhiều file cùng lúc được",
      acts: [{ lbl: "Chọn file", cls: "btn-blue", fn: `closeMgrTodoModal(); triggerSmartMultiUpload(${dayNum})` }] });
  } catch (e) { console.warn("V6.7 todo:", e); }
  return out;
}
export function ensureV67ModalEl(id, titleId) {
  let bd = document.getElementById(id);
  if (bd) return bd;
  bd = document.createElement("div");
  bd.id = id;
  bd.className = "modal-backdrop no-print v67-dyn-modal"; // đánh dấu hộp tạo động (không chép vào file xuất web)
  bd.setAttribute("role", "dialog");
  bd.setAttribute("aria-modal", "true");
  bd.setAttribute("aria-labelledby", titleId);
  bd.addEventListener("click", (e) => { if (e.target === bd) bd.classList.remove("open"); });
  document.body.appendChild(bd);
  return bd;
}
// chuông "Cần duyệt" rung khi có việc MỚI chưa xem; bấm mở danh sách là thôi rung
export function mgrTodoSeenKey(dayNum) { return `hni_todo_seen_${getMonthKey()}_${dayNum}`; }
export function mgrTodoSig(td) { return (td || []).map(x => String(x ? `${x.id || ""}:${x.title || ""}` : "").replace(/\|/g, "/").slice(0, 160)).sort().join("|"); }
export function isMgrTodoUnseen(dayNum, td) {
  if (!td || !td.length) return false;
  let seen = [];
  try { seen = JSON.parse(lsGet(mgrTodoSeenKey(dayNum)) || "[]"); } catch (e) { swallow(e, "08-manager-shortcuts-approvals:166"); }
  const set = new Set(Array.isArray(seen) ? seen : []);
  return mgrTodoSig(td).split("|").some(k => k && !set.has(k));
}
export function markMgrTodoSeen(dayNum) {
  try {
    const sig = mgrTodoSig(getMgrTodoItems(dayNum));
    lsSetStrict(mgrTodoSeenKey(dayNum), JSON.stringify(sig ? sig.split("|") : []));
    document.querySelectorAll(".todo-bell.ringing").forEach(el => el.classList.remove("ringing"));
  } catch (e) { swallow(e, "08-manager-shortcuts-approvals:175"); }
}
export function openMgrTodoModal(dayNum) {
  if (blockIfStaffCloudAccount("Xem việc cần duyệt")) return;
  flushActiveInputBeforeAction();
  setMgrTodoDay(dayNum);
  markMgrTodoSeen(dayNum);
  renderMgrTodoModal();
  ensureV67ModalEl("mgrTodoModal", "mgrTodoTitle").classList.add("open");
}
export function closeMgrTodoModal() { const bd = document.getElementById("mgrTodoModal"); if (bd) bd.classList.remove("open"); }
export function renderMgrTodoModal() {
  const bd = ensureV67ModalEl("mgrTodoModal", "mgrTodoTitle");
  const dayNum = mgrTodoDay;
  const items = getMgrTodoItems(dayNum);
  const ds = `${String(dayNum).padStart(2, "0")}/${String(currentMonth).padStart(2, "0")}`;
  const list = items.length
    ? `<ul class="v67-list">${items.map(it => `<li class="v67-item lv-${it.lv}"><span class="v67-ico" aria-hidden="true">${it.ico}</span><div class="v67-txt"><strong>${escXml(it.title)}</strong>${it.sub ? `<small>${escXml(it.sub)}</small>` : ""}</div><div class="v67-acts">${it.acts.map(a => `<button type="button" class="${a.cls} btn-sm" data-act-click="${a.fn}">${escXml(a.lbl)}</button>`).join("")}</div></li>`).join("")}</ul>`
    : `<div class="v67-empty">✓ Ngày ${ds} không còn việc nào cần duyệt</div>`;
  setHtml(bd, `<div class="modal v67-modal">
    <h3 id="mgrTodoTitle" style="margin:0;">🔔 Việc cần duyệt — Ngày ${ds}</h3>
    ${list}
    <div class="modal-footer" style="margin-top:12px; display:flex; gap:8px; justify-content:flex-end; flex-wrap:wrap;">
      <button type="button" class="btn-white" data-act-click="closeMgrTodoModal()">Đóng</button>
      ${(() => { const dd = ensureMonth().days[dayNum]; return (dd && !dd.locked && getMgrReceiptStatus(dayNum).list.length) ? `<button type="button" class="btn-blue" data-act-click="mgrTodoOpenReceipt(${dayNum})">📥 Đã nhận tiền &amp; khóa sổ</button>` : ""; })()}
    </div></div>`);
}
// ===== các nút DUYỆT trong hộp "Cần duyệt" =====
export function isStaffDiffApproved(x) {
  const cf = x && x.cf;
  // Đã duyệt & số chốt/nộp không đổi sau khi duyệt (chữ ký = "chốt|nộp" giống getStaffConfirmSig)
  return !!(cf && Number(cf.apTs) > 0 && cf.apSig && cf.apSig === `${x.chot}|${x.nop}`);
}
export function mgrNowStamp() {
  const now = new Date(Date.now() + (cloudUser ? (Number(cloudServerTimeOffsetMs) || 0) : 0));
  return { now, time: vnClockOf(now).hhmm, who: (cloudUser && cloudUser.email) ? cloudUser.email : "Quản lý" };
}
export function mgrTodoGuard(dayNum) {
  if (blockIfStaffCloudAccount("Duyệt việc")) return null;
  const m = ensureMonth(); const d = m.days[dayNum];
  if (!d) return null;
  if (isDayLocked(dayNum)) { uiAlert("Ngày đã khóa sổ — mở khóa trước khi duyệt."); return null; }
  if (!Array.isArray(d.staffConfirms) || d.staffConfirms.length !== 9) d.staffConfirms = Array(9).fill(null);
  return { m, d };
}
export function mgrTodoAfter(dayNum, msg) {
  saveDB(`${getMonthKey()}/day/${dayNum}`);
  renderApp();
  markMgrTodoSeen(dayNum);
  renderMgrTodoModal();
  const rb = document.getElementById("mgrReceiptModal");
  if (rb && rb.classList.contains("open")) renderMgrReceiptModal();
  const pl = document.getElementById("preLockGuardModal");
  if (pl && pl.classList.contains("open") && typeof renderPreLockGuardModalBody === "function") renderPreLockGuardModalBody();
  showQuickToast(msg);
}
export async function mgrTodoApproveDiff(dayNum, slot, noAsk) {
  const g = mgrTodoGuard(dayNum); if (!g) return;
  const targetMk = getMonthKey();
  const st = getMgrReceiptStatus(dayNum);
  const list0 = st.list.filter(x => x.diff !== 0 && (x.chot !== 0 || x.nop !== 0) && !isStaffDiffApproved(x) && (slot < 0 || x.s === slot));
  if (!list0.length) return;
  const lines = list0.map(x => `• ${x.name}: ${fmtSigned(x.diff)}đ — ${x.cf && x.cf.reason ? "Lý do: " + x.cf.reason : "(chưa ghi lý do)"}`).join("\n");
  if (!noAsk && !(await uiConfirm(`DUYỆT CHÊNH LỆCH TIỀN MẶT — Ngày ${dayNum}/${currentMonth}\n\n${lines}\n\nQuản lý chấp nhận các khoản lệch này? (ghi vào nhật ký ngày)`))) return;
  if (getMonthKey() !== targetMk) return;
  const g2 = mgrTodoGuard(dayNum); if (!g2) return;
  const d = g2.d;
  const c = calcDay(dayNum);
  const list = getMgrReceiptStatus(dayNum).list.filter(x => x.diff !== 0 && (x.chot !== 0 || x.nop !== 0) && !isStaffDiffApproved(x) && (slot < 0 || x.s === slot));
  if (!list.length) return;
  pushUndoState(`QL duyệt lệch tiền (Ngày ${dayNum})`, null, dayNum);
  const { now, time, who } = mgrNowStamp();
  list.forEach(x => {
    const sig = getStaffConfirmSig(c, x.s);
    const base = (x.cf && x.cf.ts) ? { ...x.cf } : { ts: now.getTime(), time, who, sig, byMgr: true };
    base.apTs = now.getTime(); base.apBy = who; base.apSig = sig;
    base.diff = x.diff; // luôn ghi số lệch ĐANG duyệt (trước đây giữ số lệch cũ nếu NV đã sửa số sau khi xác nhận)
    d.staffConfirms[x.s] = base;
    if (typeof clearCloudStaffSlotOverlay === "function") clearCloudStaffSlotOverlay(targetMk, dayNum, x.s);
    addDayActivityLog(dayNum, `✓ QL duyệt lệch ${fmtSigned(x.diff)}đ của ${x.name} lúc ${time}${x.cf && x.cf.reason ? " (Lý do NV: " + x.cf.reason + ")" : ""}`);
  });
  mgrTodoAfter(dayNum, `✓ Đã duyệt lệch tiền cho ${list.map(x => x.name).join(", ")}`);
}
export async function mgrTodoConfirmForStaff(dayNum, slot, noAsk) {
  if (slot === undefined || slot === null) slot = -1;
  const g = mgrTodoGuard(dayNum); if (!g) return;
  const targetMk = getMonthKey();
  const list0 = getMgrReceiptStatus(dayNum).list.filter(x => !x.confirmed && (slot < 0 || x.s === slot));
  if (!list0.length) return;
  const lines = list0.map(x => `• ${x.name}: phải nộp ${fmt(x.chot)}đ • đã kê ${fmt(x.nop)}đ${x.diff ? " • lệch " + fmtSigned(x.diff) + "đ" : ""}`).join("\n");
  if (!noAsk && !(await uiConfirm(`QUẢN LÝ XÁC NHẬN CHỐT TIỀN THAY ${list0.length} NV — Ngày ${dayNum}/${currentMonth}\n\n${lines}\n\nDùng khi NV quên bấm xác nhận. NV đang lệch vẫn cần [Duyệt lệch] riêng.`))) return;
  if (getMonthKey() !== targetMk) return;
  const g2 = mgrTodoGuard(dayNum); if (!g2) return;
  const d = g2.d;
  const c = calcDay(dayNum);
  const list = getMgrReceiptStatus(dayNum).list.filter(x => !x.confirmed && (slot < 0 || x.s === slot));
  if (!list.length) return;
  pushUndoState(`QL xác nhận thay NV (Ngày ${dayNum})`, null, dayNum);
  const { now, time, who } = mgrNowStamp();
  list.forEach(x => {
    d.staffConfirms[x.s] = { ts: now.getTime(), time, who, sig: getStaffConfirmSig(c, x.s), byMgr: true, ...(x.diff ? { diff: x.diff } : {}) };
    if (typeof clearCloudStaffSlotOverlay === "function") clearCloudStaffSlotOverlay(targetMk, dayNum, x.s);
    addDayActivityLog(dayNum, `✓ QL xác nhận chốt tiền thay ${x.name} lúc ${time}`);
  });
  mgrTodoAfter(dayNum, `✓ Đã xác nhận thay ${list.length} NV`);
}
export async function mgrTodoAcceptChanged(dayNum, slot, noAsk) {
  if (slot === undefined || slot === null) slot = -1;
  const g = mgrTodoGuard(dayNum); if (!g) return;
  const targetMk = getMonthKey();
  const list0 = getMgrReceiptStatus(dayNum).list.filter(x => x.changed && (slot < 0 || x.s === slot));
  if (!list0.length) return;
  if (!noAsk && !(await uiConfirm(`Chấp nhận số mới của ${list0.map(x => x.name).join(", ")} (NV đã sửa số sau khi xác nhận)?`))) return;
  if (getMonthKey() !== targetMk) return;
  const g2 = mgrTodoGuard(dayNum); if (!g2) return;
  const d = g2.d;
  const c = calcDay(dayNum);
  const list = getMgrReceiptStatus(dayNum).list.filter(x => x.changed && (slot < 0 || x.s === slot));
  if (!list.length) return;
  pushUndoState(`QL chấp nhận số sửa sau XN (Ngày ${dayNum})`, null, dayNum);
  const { time } = mgrNowStamp();
  list.forEach(x => {
    const cf = { ...x.cf, sig: getStaffConfirmSig(c, x.s) };
    const nd = Math.round(Number(c.staffDiff[x.s]) || 0);
    if (nd) {
      cf.diff = nd;
    } else {
      delete cf.diff;
      delete cf.reason;
      delete cf.apTs;
      delete cf.apBy;
      delete cf.apSig;
      if (Array.isArray(d.staffNotes)) {
        d.staffNotes[x.s] = String(d.staffNotes[x.s] || "").split("\n").filter(l => !/^📝 Lý do lệch/.test(l.trim())).join("\n");
      }
    }
    d.staffConfirms[x.s] = cf;
    if (typeof clearCloudStaffSlotOverlay === "function") clearCloudStaffSlotOverlay(targetMk, dayNum, x.s);
    addDayActivityLog(dayNum, `✓ QL chấp nhận số mới của ${x.name} (sửa sau XN ${x.cf.time}) lúc ${time}`);
  });
  mgrTodoAfter(dayNum, `✓ Đã chấp nhận số mới của ${list.length} NV`);
}
export async function mgrTodoApproveAllCards(dayNum, noAsk) {
  if (blockIfStaffCloudAccount("Duyệt khoản thẻ lên hộ")) return;
  const targetMk = getMonthKey();
  const m = ensureMonth(); const d = m.days[dayNum];
  if (!d || isDayLocked(dayNum)) { uiAlert("Ngày đã khóa sổ — mở khóa trước khi duyệt."); return; }
  const pend = getPendingCardClaimState(d);
  const todo = (pend.list || []).filter(x => !x.dup);
  if (!todo.length) return;
  const total = todo.reduce((a, x) => a + (Math.round(Number(x.item.amount) || 0)), 0);
  const lines = todo.map(x => `• ${fmt(Math.round(Number(x.item.amount) || 0))}đ → ${getDayStaffName(m, dayNum, x.slot)}`).join("\n");
  if (!noAsk && !(await uiConfirm(`Duyệt ${todo.length} khoản thẻ (${fmt(total)}đ)?\n\n${lines}\n\nSố tiền tự chuyển sang NV xin nhận, trừ khỏi NV đang giữ.`))) return;
  if (getMonthKey() !== targetMk) return;
  if (isDayLocked(dayNum)) { uiAlert("Ngày đã khóa sổ — mở khóa trước khi duyệt."); return; }
  let doneCount = 0;
  for (const x of todo) {
    if (getMonthKey() !== targetMk) break;
    const curD = ensureMonth().days[dayNum];
    if (!curD || isDayLocked(dayNum)) break;
    const curClaims = (getPendingCardClaimState(curD).byId || {})[x.id] || [];
    if (curClaims.length !== 1 || curClaims[0].slot !== x.slot) continue;
    try {
      await managerDecideCardClaim(dayNum, x.slot, x.id, true, true);
      doneCount++;
    } catch (e) { console.warn(e); }
  }
  if (getMonthKey() !== targetMk) return;
  if (!doneCount) {
    renderMgrTodoModal();
    showQuickToast("ℹ️ Yêu cầu thẻ vừa thay đổi hoặc bị trùng — vui lòng kiểm tra lại.");
    return;
  }
  mgrTodoAfter(dayNum, `✅ Đã duyệt ${doneCount} khoản thẻ`);
}

export function commitManagerReceiptSilent(dayNum, src) {
  const { d, list, okCount } = getMgrReceiptStatus(dayNum);
  if (!d || d.locked) return false;
  const totalNop = list.reduce((a, x) => a + x.nop, 0);
  pushUndoState(`Quản lý nhận tiền (Ngày ${dayNum})`, null, dayNum);
  const now = new Date(Date.now() + (cloudUser ? (Number(cloudServerTimeOffsetMs) || 0) : 0));
  const time = vnClockOf(now).hhmm;
  d.mgrReceipt = { ts: now.getTime(), time, who: (cloudUser && cloudUser.email) ? cloudUser.email : "", sig: getMgrReceiptSig(dayNum) };
  try { freezeAutoDebtMerge(d, calcDay(dayNum)); } catch (e) { swallow(e, "08-manager-shortcuts-approvals:359"); } // giữ nguyên phiếu nộp đang gộp công nợ sau khi khóa
  d.locked = true;
  try { auditLog("Đã nhận tiền & khóa sổ", `Ngày ${dayNum}/${currentMonth}/${currentYear} • ${okCount}/${list.length} NV đã XN • Tổng ${fmt(totalNop)}đ`); } catch (e) { swallow(e, "08-manager-shortcuts-approvals:361"); } // V8.3.1
  addDayActivityLog(dayNum, `📥 Quản lý ${src === "manual" ? "xác nhận" : "hoàn tất ngày —"} đã nhận tiền lúc ${time} (${okCount}/${list.length} NV đã XN • Tổng ${fmt(totalNop)}đ) • 🔒 Khóa sổ`);
  saveDB(`${getMonthKey()}/day/${dayNum}`);
  if (typeof maybeTriggerAutoEodOnLock === "function") {
    try { maybeTriggerAutoEodOnLock(dayNum, { trigger: "mgr_receipt" }); } catch (e) { swallow(e, "08-manager-shortcuts-approvals:365"); }
  }
  return time;
}

// việc cần làm của Quản lý → mở bảng Nhận tiền của ngày đó.
export function mgrTodoOpenReceipt(dayNum) {
  closeMgrTodoModal();
  if (currentTab !== "day-" + dayNum) switchTab("day-" + dayNum);
  confirmManagerReceipt();
}
