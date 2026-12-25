import { getLateSaleStaff } from "../core/late-report.js";
import { clearCloudStaffSlotOverlay } from "../core/cloud-marks.js";
import { getMonthKey } from "../core/01-core-dialogs-state.js";
import { saveDB } from "../core/01-save-db.js";
import { calcDay, ensureMonth, isDayLocked } from "../core/02-month-day-calc.js";
import { lsSetStrict, swallow } from "../core/diag.js";
import { setHtml } from "../core/safe-html.js";
import { emitSignal } from "../core/signals.js";
import { uiAlert, uiConfirm } from "../core/ui-dialogs.js";
import { escXml, showQuickToast } from "../core/ui-toast.js";
import { renderPreLockGuardModalBody } from "../data-mutations/04-data-mutations.js";
import { freezeAutoDebtMerge } from "../core/merge-split.js";
import { flushActiveInputBeforeAction } from "../core/active-input.js";
import { buildCkItemIdMap } from "../pure/ckdv-merge.js";
import { getDayStaffName } from "../pure/day-staff.js";
import { fmt, fmtSigned, vnClockOf } from "../pure/format-vn.js";
import { switchTab } from "../render-views/02-render-views.js";
import { confirmManagerReceipt, renderMgrReceiptModal } from "../render-views/03-confirm-receipt-fab-p2.js";
import { getMgrReceiptSig, getMgrReceiptStatus, getStaffConfirmSig, isStaffDiffApproved } from "../core/staff-day-status.js";
import { countCkDvTxDuplicates, getCkClaimantsMap } from "../core/report-queries.js";
import { getCardPickItems, getPendingCardClaimState } from "../pure/card-claims.js";
import { openUploadModal } from "../reports-import/01-upload-parse-files.js";
import { triggerSmartMultiUpload } from "../reports-import/03-smart-import.js";
import { managerDecideCardClaim } from "../reports-import/11-card-claims-p2.js";
import { openCkDvDetailModal } from "../reports-import/11-card-claims.js";
import { cloudServerTimeOffsetMs } from "../state/cloud-sync.js";
import { cloudUser } from "../state/session.js";
import { currentMonth, currentTab, currentYear } from "../state/core.js";
import { mgrTodoDay, setMgrTodoDay } from "../state/approvals.js";
import { addDayActivityLog } from "../core/activity-log.js";
import { auditLog } from "../core/audit-log.js";
import { isDaySyncedForLock, setPendingDayLock } from "../core/pending-day-locks.js";
import { queueDayLock } from "../core/queue-day-lock.js";
import { blockIfStaffCloudAccount } from "../core/manager-guard.js";
import { mgrNowStamp, mgrTodoGuard, mgrTodoSeenKey, mgrTodoSig } from "./08-is-staff-diff-approved.js";
import { closeMgrTodoModal } from "../core/close-modals.js";
import { expandSecIfCollapsed, flashDayTarget } from "../core/focus-section.js";
import { ensureV67ModalEl } from "../core/dyn-modal.js";

// QL2: bấm từng bước của thanh tiến độ -> đi thẳng tới việc cần làm
/** @param {number} dayNum @param {number} step */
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
/** @param {number} dayNum */
export function getMgrTodoItems(dayNum) {
  /** @type {{ id: string; lv: string; ico: string; title: string; sub: string; acts: { lbl: string; cls: string; fn: string }[] }[]} */
  const out = [];
  try {
    const m = ensureMonth(); const d = m.days[dayNum];
    if (!d) return out;
    const locked = isDayLocked(dayNum);
    // V25.1: ngày đã khóa vẫn nhắc việc còn sót, nút đổi thành mở khóa. Riêng việc NV chưa xác nhận / thiếu báo cáo
    // chỉ nhắc khi máy tự khóa lúc 23h (Quản lý tự khóa thì đã thấy các việc này trong bảng kiểm tra).
    const unlockAct = [{ lbl: "🔓 Mở khóa để xử lý", cls: "btn-amber", fn: `closeMgrTodoModal(); toggleDayLock(${dayNum})` }];
    const showBasics = !locked || (Number(d.autoLocked) > 0 && !(d.mgrReceipt && d.mgrReceipt.ts));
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
    const unassignedPool = getCardPickItems(d).filter(x => x && x.poolOnly && !pend.byId[x.id]);
    if (unassignedPool.length) {
      out.push({ id: "cardpool", lv: "warn", ico: "💳", title: `${unassignedPool.length} khoản thẻ chưa gán vào bảng NV`,
        sub: "Đã nạp từ báo cáo thẻ cuối ngày nhưng chưa gán cho nhân viên nào",
        acts: locked ? unlockAct : [{ lbl: "Gán cho NV", cls: "btn-blue", fn: `closeMgrTodoModal(); openCardPickModal(${dayNum}, false, true)` }] });
    }
    // 1b. V25.1: dòng chuyển chủ quyền không cấp SIM chưa gán
    const ccq = (Array.isArray(d.bccsCcqItems) ? d.bccsCcqItems : []).filter(it => it && it.status === "pending");
    if (ccq.length) {
      out.push({ id: "ccq", lv: "warn", ico: "📡", title: `${ccq.length} dòng chuyển chủ quyền (CCQ) chưa gán NV`,
        sub: `Tổng ${fmt(ccq.reduce((a, it) => a + (Math.round(Number(it.amount) || 0)), 0))}đ, chưa cộng vào DV 098 của ai`,
        acts: locked ? unlockAct : [{ lbl: "Mở bảng CCQ", cls: "btn-blue", fn: `closeMgrTodoModal(); openBccsCcqModal(${dayNum})` }] });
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
        const idMapT = buildCkItemIdMap(rep.items); const unclaimed = rep.items.filter(it => !(claims[idMapT.get(it) || ""] || []).length).length;
        out.push({ id: "ckdiff", lv: "err", ico: "⚖️", title: `CK DV lệch báo cáo ${fmtSigned(ckManual - rep.total)}đ`, sub: `NV nhập ${fmt(ckManual)}đ • Báo cáo ${fmt(rep.total)}đ${unclaimed ? ` • ${unclaimed} khoản chưa ai nhận` : ""}`,
          acts: [{ lbl: "Mở bảng CK DV", cls: "btn-blue", fn: `closeMgrTodoModal(); openCkDvDetailModal(${dayNum})` }] });
      }
    }
    // 3. NV chưa xác nhận / sửa số sau khi xác nhận
    const st = getMgrReceiptStatus(dayNum);
    const notCf = st.list.filter(x => !x.confirmed), changed = st.list.filter(x => x.changed);
    if (showBasics && notCf.length) out.push({ id: "nocf", lv: "warn", ico: "⏳", title: `${notCf.length}/${st.list.length} NV chưa xác nhận chốt tiền`, sub: notCf.map(x => x.name).join(", "),
      acts: locked ? unlockAct : [{ lbl: `✓ QL xác nhận thay (${notCf.length})`, cls: "btn-green", fn: `mgrTodoConfirmForStaff(${dayNum})` }] });
    if (showBasics && changed.length) out.push({ id: "chg", lv: "warn", ico: "✏️", title: `${changed.length} NV sửa số sau khi xác nhận`, sub: changed.map(x => `${x.name} (XN ${x.cf?.time || ""})`).join(", "),
      acts: locked ? unlockAct : [{ lbl: "✓ Chấp nhận số mới", cls: "btn-green", fn: `mgrTodoAcceptChanged(${dayNum})` }] });
    // 3b. V25.0: có đơn / khoản mới sau khi NV đã chốt
    const late = getLateSaleStaff(d, s => getDayStaffName(m, dayNum, s));
    if (late.length) {
      const lbl = /** @type {Record<string, string>} */ ({ erp: "ERP", bccs: "BCCS2", card: "Thẻ" });
      out.push({ id: "latesale", lv: "err", ico: "🛒", title: `${late.length} NV có số mới sau khi đã chốt`, sub: late.map(x => `${x.name}: ${x.text}`).join(" • "),
        acts: locked ? unlockAct : [...new Set(late.flatMap(x => x.types))].map(t => ({ lbl: `Đối soát BC ${lbl[t]} mới`, cls: "btn-blue", fn: `closeMgrTodoModal(); managerApplyLatestSharedReport(${dayNum},'${t}')` })) });
    }
    // 4. NV lệch tiền mặt — V6.9: kèm lý do NV ghi + nút Duyệt lệch (đã duyệt thì không nhắc nữa)
    const diffs = st.list.filter(x => x.diff !== 0 && (x.chot !== 0 || x.nop !== 0) && !isStaffDiffApproved(x));
    if (diffs.length) out.push({ id: "cash", lv: "err", ico: "💵", title: `${diffs.length} NV lệch tiền mặt chờ duyệt`,
      sub: diffs.map(x => `${x.name}: ${fmtSigned(x.diff)}đ — ${diffReasonText(x, x.confirmed ? "chưa ghi lý do" : "chưa xác nhận")}`).join(" • "),
      acts: [
        ...(!d.locked ? diffs.map(x => ({ lbl: `✓ Duyệt lệch ${x.name}`, cls: "btn-green", fn: `mgrTodoApproveDiff(${dayNum}, ${x.s})` })) : []),
        ...(!d.locked && diffs.length > 1 ? [{ lbl: `✓ Duyệt tất cả (${diffs.length})`, cls: "btn-green", fn: `mgrTodoApproveDiff(${dayNum}, -1)` }] : []),
        { lbl: "Xem mục II", cls: "btn-white", fn: `closeMgrTodoModal(); goChecklistStep(${dayNum}, 2)` }
      ] });
    // 5. Thiếu báo cáo
    const hasErp = (d.vals.erp || []).some(v => (Number(v) || 0) !== 0);
    const hasDv = (d.vals.dv098 || []).some(v => (Number(v) || 0) !== 0) || (d.vals.bank || []).some(v => (Number(v) || 0) !== 0);
    if (showBasics && st.list.length && (!hasErp || !hasDv)) out.push({ id: "rep", lv: "warn", ico: "📤", title: `Chưa nạp ${!hasErp && !hasDv ? "ERP & BCCS2" : (!hasErp ? "ERP" : "BCCS2")}`, sub: "Chọn nhiều file cùng lúc được",
      acts: locked ? unlockAct : [{ lbl: "Chọn file", cls: "btn-blue", fn: `closeMgrTodoModal(); triggerSmartMultiUpload(${dayNum})` }] });
  } catch (e) { console.warn("V6.7 todo:", e); }
  return out;
}
/** Lý do lệch NV đã ghi. V25.1: số lệch đã khác lúc ghi lý do thì nói rõ là lý do cũ.
 * @param {{ cf: HniStaffConfirm | null, diff: number }} x @param {string} none */
function diffReasonText(x, none) {
  if (!x.cf || !x.cf.reason) return none;
  const old = Math.round(Number(x.cf.diff) || 0);
  return old && old !== x.diff ? `Lý do cũ (lúc lệch ${fmtSigned(old)}đ): ${x.cf.reason}` : `Lý do: ${x.cf.reason}`;
}
/** @param {number} dayNum */
export function markMgrTodoSeen(dayNum) {
  try {
    const sig = mgrTodoSig(getMgrTodoItems(dayNum));
    lsSetStrict(mgrTodoSeenKey(dayNum), JSON.stringify(sig ? sig.split("|") : []));
    document.querySelectorAll(".todo-bell.ringing").forEach(el => el.classList.remove("ringing"));
  } catch (e) { swallow(e, "08-manager-shortcuts-approvals:175"); }
}
/** @param {number} dayNum */
export function openMgrTodoModal(dayNum) {
  if (blockIfStaffCloudAccount("Xem việc cần duyệt")) return;
  flushActiveInputBeforeAction();
  setMgrTodoDay(dayNum);
  markMgrTodoSeen(dayNum);
  renderMgrTodoModal();
  ensureV67ModalEl("mgrTodoModal", "mgrTodoTitle").classList.add("open");
}
export function renderMgrTodoModal() {
  const bd = ensureV67ModalEl("mgrTodoModal", "mgrTodoTitle");
  const dayNum = mgrTodoDay;
  const items = getMgrTodoItems(dayNum);
  const ds = `${String(dayNum).padStart(2, "0")}/${String(currentMonth).padStart(2, "0")}`;
  const list = items.length
    ? `<ul class="v67-list">${items.map(it => `<li class="v67-item lv-${it.lv}"><span class="v67-ico" aria-hidden="true">${it.ico}</span><div class="v67-txt"><strong>${escXml(it.title)}</strong>${it.sub ? `<small>${escXml(it.sub)}</small>` : ""}</div><div class="v67-acts">${it.acts.map(a => `<button type="button" class="${a.cls} btn-sm" data-act-click="${a.fn}">${escXml(a.lbl)}</button>`).join("")}</div></li>`).join("")}</ul>`
    : `<div class="v67-empty">✓ Ngày ${ds} không còn việc nào cần duyệt</div>`;
  setHtml(bd, `<div class="modal v67-modal">
    <h3 id="mgrTodoTitle" class="u-m-0">🔔 Việc cần duyệt — Ngày ${ds}</h3>
    ${list}
    <div class="modal-footer u-mt-12px_d-flex_g-8px_jc-935b">
      <button type="button" class="btn-white" data-act-click="closeMgrTodoModal()">Đóng</button>
      ${(() => { const dd = ensureMonth().days[dayNum]; return (dd && !dd.locked && getMgrReceiptStatus(dayNum).list.length) ? `<button type="button" class="btn-blue" data-act-click="mgrTodoOpenReceipt(${dayNum})">📥 Đã nhận tiền &amp; khóa sổ</button>` : ""; })()}
    </div></div>`);
}
/** @param {number} dayNum @param {string} msg */
export function mgrTodoAfter(dayNum, msg) {
  saveDB(`${getMonthKey()}/day/${dayNum}`);
  emitSignal("render");
  markMgrTodoSeen(dayNum);
  renderMgrTodoModal();
  const rb = document.getElementById("mgrReceiptModal");
  if (rb && rb.classList.contains("open")) renderMgrReceiptModal();
  const pl = document.getElementById("preLockGuardModal");
  if (pl && pl.classList.contains("open")) renderPreLockGuardModalBody();
  showQuickToast(msg);
}
/** @param {number} dayNum @param {number} slot @param {boolean} noAsk */
export async function mgrTodoApproveDiff(dayNum, slot, noAsk) {
  const g = mgrTodoGuard(dayNum); if (!g) return;
  const targetMk = getMonthKey();
  const st = getMgrReceiptStatus(dayNum);
  const list0 = st.list.filter(x => x.diff !== 0 && (x.chot !== 0 || x.nop !== 0) && !isStaffDiffApproved(x) && (slot < 0 || x.s === slot));
  if (!list0.length) return;
  const lines = list0.map(x => `• ${x.name}: ${fmtSigned(x.diff)}đ — ${diffReasonText(x, "(chưa ghi lý do)")}`).join("\n");
  if (!noAsk && !(await uiConfirm(`DUYỆT CHÊNH LỆCH TIỀN MẶT — Ngày ${dayNum}/${currentMonth}\n\n${lines}\n\nQuản lý chấp nhận các khoản lệch này? (ghi vào nhật ký ngày)`))) return;
  if (getMonthKey() !== targetMk) return;
  const g2 = mgrTodoGuard(dayNum); if (!g2) return;
  const d = g2.d;
  const c = calcDay(dayNum);
  const list = getMgrReceiptStatus(dayNum).list.filter(x => x.diff !== 0 && (x.chot !== 0 || x.nop !== 0) && !isStaffDiffApproved(x) && (slot < 0 || x.s === slot));
  if (!list.length) return;
  emitSignal("undoPoint", `QL duyệt lệch tiền (Ngày ${dayNum})`, null, dayNum);
  const { now, time, who } = mgrNowStamp();
  list.forEach(x => {
    const sig = getStaffConfirmSig(c, x.s);
    const base = (x.cf && x.cf.ts) ? { ...x.cf } : { ts: now.getTime(), time, who, sig, byMgr: true };
    base.apTs = now.getTime(); base.apBy = who; base.apSig = sig;
    base.diff = x.diff; // luôn ghi số lệch ĐANG duyệt (trước đây giữ số lệch cũ nếu NV đã sửa số sau khi xác nhận)
    d.staffConfirms[x.s] = base;
    clearCloudStaffSlotOverlay(targetMk, dayNum, x.s);
    addDayActivityLog(dayNum, `✓ QL duyệt lệch ${fmtSigned(x.diff)}đ của ${x.name} lúc ${time}${x.cf && x.cf.reason ? ` (NV ghi: ${diffReasonText(x, "")})` : ""}`);
  });
  mgrTodoAfter(dayNum, `✓ Đã duyệt lệch tiền cho ${list.map(x => x.name).join(", ")}`);
}
/** @param {number} dayNum @param {number} slot @param {boolean} noAsk */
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
  emitSignal("undoPoint", `QL xác nhận thay NV (Ngày ${dayNum})`, null, dayNum);
  const { now, time, who } = mgrNowStamp();
  list.forEach(x => {
    d.staffConfirms[x.s] = { ts: now.getTime(), time, who, sig: getStaffConfirmSig(c, x.s), byMgr: true, ...(x.diff ? { diff: x.diff } : {}) };
    clearCloudStaffSlotOverlay(targetMk, dayNum, x.s);
    addDayActivityLog(dayNum, `✓ QL xác nhận chốt tiền thay ${x.name} lúc ${time}`);
  });
  mgrTodoAfter(dayNum, `✓ Đã xác nhận thay ${list.length} NV`);
}
/** @param {number} dayNum @param {number} slot @param {boolean} noAsk */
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
  emitSignal("undoPoint", `QL chấp nhận số sửa sau XN (Ngày ${dayNum})`, null, dayNum);
  const { time } = mgrNowStamp();
  list.forEach(x => {
    const cf = { ...x.cf, sig: getStaffConfirmSig(c, x.s) };
    const nd = Math.round(Number(c.staffDiff[x.s]) || 0);
    const oldReason = String(cf.reason || "");
    const reasonStale = nd !== Math.round(Number(cf.diff) || 0);
    if (nd) cf.diff = nd; else delete cf.diff;
    // số lệch đã đổi thì lý do và lần duyệt cũ không còn đúng cho số mới
    if (!nd || reasonStale) {
      delete cf.reason;
      delete cf.apTs;
      delete cf.apBy;
      delete cf.apSig;
      if (Array.isArray(d.staffNotes)) {
        d.staffNotes[x.s] = String(d.staffNotes[x.s] || "").split("\n").filter(l => !/^📝 Lý do lệch/.test(l.trim())).join("\n");
      }
    }
    d.staffConfirms[x.s] = /** @type {HniStaffConfirm} */ (cf);
    clearCloudStaffSlotOverlay(targetMk, dayNum, x.s);
    addDayActivityLog(dayNum, `✓ QL chấp nhận số mới của ${x.name} (sửa sau XN ${x.cf?.time || ""}) lúc ${time}${oldReason && !cf.reason ? ` • Bỏ lý do cũ: ${oldReason}` : ""}`);
  });
  mgrTodoAfter(dayNum, `✓ Đã chấp nhận số mới của ${list.length} NV`);
}
/** @param {number} dayNum @param {boolean} noAsk */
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

/** @param {number} dayNum @param {string} src @param {number} [skipped] số việc còn sót Quản lý đã chọn bỏ qua */
export function commitManagerReceiptSilent(dayNum, src, skipped = 0) {
  const { d, list, okCount } = getMgrReceiptStatus(dayNum);
  if (!d || d.locked) return false;
  const totalNop = list.reduce((a, x) => a + x.nop, 0);
  emitSignal("undoPoint", `Quản lý nhận tiền (Ngày ${dayNum})`, null, dayNum);
  const now = new Date(Date.now() + (cloudUser ? (Number(cloudServerTimeOffsetMs) || 0) : 0));
  const time = vnClockOf(now).hhmm;
  d.mgrReceipt = { ts: now.getTime(), time, who: (cloudUser && cloudUser.email) ? cloudUser.email : "", sig: getMgrReceiptSig(dayNum) };
  try { freezeAutoDebtMerge(d, calcDay(dayNum)); } catch (e) { swallow(e, "08-manager-shortcuts-approvals:359"); } // giữ nguyên phiếu nộp đang gộp công nợ sau khi khóa
  // V26.4: còn số chưa gửi lên Cloud thì ghi nhận tiền trước, gửi xong mới khóa.
  const lockNow = isDaySyncedForLock(getMonthKey(), dayNum);
  if (lockNow) d.locked = true;
  try { auditLog(lockNow ? "Đã nhận tiền & khóa sổ" : "Đã nhận tiền, chờ khóa sổ", `Ngày ${dayNum}/${currentMonth}/${currentYear} • ${okCount}/${list.length} NV đã XN • Tổng ${fmt(totalNop)}đ`); } catch (e) { swallow(e, "08-manager-shortcuts-approvals:361"); } // V8.3.1
  addDayActivityLog(dayNum, `📥 Quản lý ${src === "manual" ? "xác nhận" : "hoàn tất ngày —"} đã nhận tiền lúc ${time} (${okCount}/${list.length} NV đã XN • Tổng ${fmt(totalNop)}đ) • ${lockNow ? "🔒 Khóa sổ" : "⏳ Chờ gửi hết số rồi khóa sổ"}${skipped ? ` (bỏ qua ${skipped} việc còn sót)` : ""}`);
  saveDB(`${getMonthKey()}/day/${dayNum}`);
  if (!lockNow) { queueDayLock(dayNum, { trigger: "mgr_receipt" }); return time; }
  setPendingDayLock(getMonthKey(), dayNum, null);
  try { emitSignal("dayClosed", dayNum, { trigger: "mgr_receipt" }); } catch (e) { swallow(e, "08-manager-shortcuts-approvals:365"); }
  return time;
}

// việc cần làm của Quản lý → mở bảng Nhận tiền của ngày đó.
/** @param {number} dayNum */
export function mgrTodoOpenReceipt(dayNum) {
  closeMgrTodoModal();
  if (currentTab !== "day-" + dayNum) switchTab("day-" + dayNum);
  confirmManagerReceipt();
}

