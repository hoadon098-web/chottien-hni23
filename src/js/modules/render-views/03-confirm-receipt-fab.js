// Nút nổi xác nhận đã chốt tiền (Nhân viên) và đã nhận tiền (Quản lý), kèm bảng Nhận tiền.
import { updateCloudStatusUI } from "../cloud-sync/15-cloud-modal-ui.js";
import { autoSignOutPersonalStaffAfterPrint } from "../cloud-sync/05-login-gate-signout.js";
import { clearCloudStaffSlotOverlay } from "../cloud-sync/06-remote-apply.js";
import { getMonthKey, saveDB } from "../core/01-core-dialogs-state.js";
import { calcDay, ensureMonth } from "../core/02-month-day-calc.js";
import { isDayLocked } from "../data-mutations/04-data-mutations.js";
import { callChunkFn, closeChunkModal } from "../core/chunk-loader.js";
import { getHandoverActiveStaffIndices } from "../print-export-storage/00-export-core-helpers.js";
import { escXml, showQuickToast } from "../core/ui-toast.js";
import { flushActiveInputBeforeAction } from "../print-export-storage/07-folder-sync-portable.js";
import { hasOwn } from "../pure/data-sanitize.js";
import { getDayStaffName, parseStrictIntIndex } from "../pure/day-staff.js";
import { fmt, fmtSigned, vnClockOf } from "../pure/format-vn.js";
import { renderApp, renderTabs } from "./02-render-views.js";
import { cloudServerTimeOffsetMs, cloudUser } from "../state/cloud-sync.js";
import { currentMonth, currentTab, currentYear } from "../state/core.js";
import { activeStaffSlipCtx, setStaffSlipAfterPrint, setStaffSlipOnClose } from "../state/print-export-storage.js";
import { mgrReceiptDay, setMgrReceiptDay } from "../state/render.js";
import { managerPreviewStaffMode } from "../state/undo-auth-admin.js";
import { pushUndoState } from "../undo-auth-admin/01-undo-redo.js";
import { finishDayDeviceCheck } from "../undo-auth-admin/03-device-presence.js";
import { endStaffSession, ensureStaffIdentityVerifiedOnView, getActiveStaffSelfEditIdx, getStaffDayEditRestriction, isPinnedPersonalStaffAccount, isRealStaffAccount, isStaffCloudAccount, openStaffErpUnlockModal } from "../undo-auth-admin/06-staff-code-unlock.js";
import { addDayActivityLog, blockIfStaffCloudAccount, isManagerActingAsStaff } from "../undo-auth-admin/07-act-as-staff.js";
import { commitManagerReceiptSilent, ensureV67ModalEl, isStaffDiffApproved } from "../undo-auth-admin/08-manager-shortcuts-approvals.js";
import { maybeTriggerStaffCloseNotification } from "../undo-auth-admin/09-gateway-notify.js";
import { setHtml } from "../core/safe-html.js";
import { uiAlert, uiConfirm } from "../core/ui-dialogs.js";
import { swallow } from "../core/diag.js";

// ==================== NÚT NỔI [✅ XÁC NHẬN ĐÃ CHỐT TIỀN] CHO NHÂN VIÊN QUẦY ====================
export function getStaffConfirmSig(c, slot) {
  return `${Math.round(Number(c.staffChot[slot]) || 0)}|${Math.round(Number(c.staffNop[slot]) || 0)}`;
}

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

export function guessShiftByTime(dt) {
  const c = vnClockOf(dt || new Date());
  return (c.h * 60 + c.m) < (18 * 60 + 30) ? "ca1" : "ca2";
}

export async function confirmStaffCashClose() {
  if (!isStaffCloudAccount()) return;
  const dayNum = parseStrictIntIndex(String(currentTab || "").replace("day-", ""));
  if (!Number.isInteger(dayNum) || dayNum < 1 || dayNum > 31) return;
  const targetMk = getMonthKey();
  const slot = getActiveStaffSelfEditIdx(targetMk, dayNum);
  if (slot < 0) { openStaffErpUnlockModal(true); return; }
  if (isDayLocked(dayNum)) {
    if (isPinnedPersonalStaffAccount()) {
      uiAlert("🔒 Ngày này đã được Quản lý khóa sổ — không thể xác nhận / sửa nữa.");
      return;
    }
    if ((await uiConfirm("🔒 Ngày này đã được Quản lý khóa sổ — không thể xác nhận / sửa nữa.\n\nBạn có muốn KẾT THÚC PHIÊN để người khác dùng máy không?"))) {
      if (isStaffCloudAccount() && !isPinnedPersonalStaffAccount()) endStaffSession("manual");
    }
    return;
  }
  if (!(typeof isManagerActingAsStaff === "function" && isManagerActingAsStaff())) {
    const dr = getStaffDayEditRestriction(currentYear, currentMonth, dayNum);
    if (!dr.allowed) {
      uiAlert("🔒 " + dr.msg);
      return;
    }
  }
  flushActiveInputBeforeAction();
  const m = ensureMonth();
  const d = (m && m.days && hasOwn(m.days, String(dayNum))) ? m.days[dayNum] : null;
  if (!d) return;
  const c = calcDay(dayNum);
  const name = getDayStaffName(m, dayNum, slot);
  const chot = Math.round(Number(c.staffChot[slot]) || 0);
  const nop = Math.round(Number(c.staffNop[slot]) || 0);
  const diff = Math.round(Number(c.staffDiff[slot]) || 0);
  const prev = Array.isArray(d.staffConfirms) ? d.staffConfirms[slot] : null;
  if (prev && prev.ts) {
    const changed = prev.sig && prev.sig !== getStaffConfirmSig(c, slot);
    if (!changed) {
      await unlockMyStaffConfirmToEdit(dayNum);
      return;
    }
  }
  const info = { mk: targetMk, dayNum, slot, name, chot, nop, diff, prev };
  // đang THỪA / THIẾU -> bắt buộc nhập lý do chênh lệch trước khi xác nhận
  if (diff !== 0 && (chot !== 0 || nop !== 0)) { openStaffDiffReasonModal(info); return; }
  let msg = `✅ XÁC NHẬN ĐÃ CHỐT TIỀN — ${name}\nNgày ${String(dayNum).padStart(2, "0")}/${String(currentMonth).padStart(2, "0")}/${currentYear}\n\n` +
    `• Tiền phải nộp (chốt BM + DV): ${fmt(chot)} đ\n• Tiền mặt đã kê mệnh giá: ${fmt(nop)} đ\n• Thừa / Thiếu: ${fmtSigned(diff)} đ`;
  if (chot === 0 && nop === 0) msg += "\n\n⚠️ Bạn chưa có số liệu nào trong ngày này!";
  if (prev && prev.time) msg += `\n\n(Bạn đã xác nhận lúc ${prev.time} — số liệu vừa thay đổi, bấm [Xác nhận] để xác nhận lại)`;
  msg += "\n\nSau khi xác nhận, cột của bạn sẽ tạm khóa chỉnh sửa để tránh sửa nhầm (bấm [✏️ Mở sửa lại] nếu cần).";
  if (!(await uiConfirm(msg, { okLabel: "✅ Xác nhận", cancelLabel: "Quay lại kiểm tra" }))) return;
  finalizeStaffCashClose(info, "");
}

export async function unlockMyStaffConfirmToEdit(dayNum) {
  if (!isStaffCloudAccount()) return;
  let dNum;
  if (dayNum !== undefined && dayNum !== null) {
    dNum = parseStrictIntIndex(dayNum);
  } else {
    dNum = parseStrictIntIndex(String(currentTab || "").replace("day-", ""));
  }
  if (!Number.isInteger(dNum) || dNum < 1 || dNum > 31) return;
  const targetMk = getMonthKey();
  const slot = getActiveStaffSelfEditIdx(targetMk, dNum);
  if (slot < 0) { ensureStaffIdentityVerifiedOnView(); return; }
  if (isDayLocked(dNum)) {
    uiAlert("🔒 Ngày này đã được Quản lý khóa sổ — không thể mở sửa lại.");
    return;
  }
  if (!(typeof isManagerActingAsStaff === "function" && isManagerActingAsStaff())) {
    const dr = getStaffDayEditRestriction(currentYear, currentMonth, dNum);
    if (!dr.allowed) {
      uiAlert("🔒 " + dr.msg);
      return;
    }
  }
  const m = ensureMonth();
  const d = (m && m.days && hasOwn(m.days, String(dNum))) ? m.days[dNum] : null;
  const cf = (d && Array.isArray(d.staffConfirms)) ? d.staffConfirms[slot] : null;
  if (!cf || !cf.ts) { renderApp(); return; }
  const name = getDayStaffName(m, dNum, slot);
  const ok = await uiConfirm(
    `✏️ MỞ SỬA LẠI — ${name}\n\n` +
    `Bạn đã xác nhận chốt tiền lúc ${cf.time}.\n` +
    `Mở sửa lại sẽ tạm gỡ trạng thái ĐÃ CHỐT để bạn chỉnh sửa số liệu (sửa xong nhớ bấm [✅ Xác nhận đã chốt tiền] lại).\n\n` +
    `Tiếp tục mở sửa?`
  );
  if (!ok) return;
  if (getMonthKey() !== targetMk) return;
  // sau await, Cloud có thể đã thay object ngày / QL đã khóa sổ → đọc lại rồi mới ghi
  if (isDayLocked(dNum)) { uiAlert("🔒 Ngày này vừa được Quản lý khóa sổ — không thể mở sửa lại."); return; }
  if (!(typeof isManagerActingAsStaff === "function" && isManagerActingAsStaff())) {
    const dr2 = getStaffDayEditRestriction(currentYear, currentMonth, dNum);
    if (!dr2.allowed) { uiAlert("🔒 " + dr2.msg); return; }
  }
  if (!isStaffCloudAccount()) { renderApp(); return; }
  if (getActiveStaffSelfEditIdx(targetMk, dNum) !== slot) { ensureStaffIdentityVerifiedOnView(); return; }
  const mNow = ensureMonth();
  const dNow = (mNow && mNow.days && hasOwn(mNow.days, String(dNum))) ? mNow.days[dNum] : null;
  if (!dNow || !Array.isArray(dNow.staffConfirms) || !dNow.staffConfirms[slot]) { renderApp(); return; }
  pushUndoState(`Mở sửa lại sau khi chốt ${name} (Ngày ${dNum})`, null, dNum);
  dNow.staffConfirms[slot] = null;
  addDayActivityLog(dNum, `✏️ ${name} mở sửa lại sau khi đã xác nhận chốt lúc ${cf.time}`);
  if (!isRealStaffAccount() && !(typeof managerPreviewStaffMode !== "undefined" && managerPreviewStaffMode) && typeof clearCloudStaffSlotOverlay === "function") {
    clearCloudStaffSlotOverlay(targetMk, dNum, slot);
  }
  saveDB(`${targetMk}/day/${dNum}`);
  renderApp();
  showQuickToast("✏️ Đã mở sửa lại — sửa xong nhớ bấm [✅ Xác nhận đã chốt tiền]!");
}

// Hộp nhập LÝ DO CHÊNH LỆCH (bắt buộc khi thừa / thiếu)
export function openStaffDiffReasonModal(info) {
  const bd = ensureV67ModalEl("staffDiffReasonModal", "staffDiffReasonTitle");
  const { dayNum, name, chot, nop, diff, prev } = info;
  const isOver = diff > 0;
  const oldReason = (prev && prev.reason) ? String(prev.reason) : "";
  // chỉ 2 lựa chọn theo yêu cầu QL — "Chênh lệch tiền lẻ" hoặc "Khác (ghi rõ lý do)"
  const LE = "Chênh lệch tiền lẻ";
  const oldIsLe = oldReason === LE;
  const oldOther = (!oldReason || oldIsLe) ? "" : oldReason.replace(/^Khác:\s*/, "");
  const preKind = oldIsLe ? "le" : (oldReason ? "khac" : "");
  const optStyle = "display:flex; align-items:center; gap:8px; padding:9px 11px; border:1.5px solid #cbd5e1; border-radius:10px; cursor:pointer; font-size:14.5px; font-weight:600; background:#fff;";
  setHtml(bd, `<div class="modal v67-modal">
    <h3 id="staffDiffReasonTitle" style="margin:0 0 6px; color:${isOver ? "#1d4ed8" : "#b91c1c"};">⚠️ Tiền mặt đang ${isOver ? "THỪA" : "THIẾU"} ${fmt(Math.abs(diff))} đ</h3>
    <div class="v67-warnbox" style="margin-bottom:10px;">
      <b>${escXml(name)}</b> • Ngày ${String(dayNum).padStart(2, "0")}/${String(currentMonth).padStart(2, "0")}/${currentYear}<br>
      Phải nộp: <b>${fmt(chot)} đ</b> • Đã kê mệnh giá: <b>${fmt(nop)} đ</b> • Chênh lệch: <b>${fmtSigned(diff)} đ</b>
    </div>
    <div style="font-weight:700; font-size:13px; margin-bottom:6px;">Lý do chênh lệch <span style="color:#dc2626;">*</span> (chọn 1 — Quản lý sẽ xem và duyệt)</div>
    <div style="display:flex; flex-direction:column; gap:6px;">
      <label class="sdr-opt" style="${optStyle}"><input type="radio" name="staffDiffReasonKind" value="le" ${preKind === "le" ? "checked" : ""} style="width:18px;height:18px;"> ${LE}</label>
      <label class="sdr-opt" style="${optStyle}"><input type="radio" name="staffDiffReasonKind" value="khac" ${preKind === "khac" ? "checked" : ""} style="width:18px;height:18px;"> Khác (ghi rõ lý do)</label>
    </div>
    <textarea id="staffDiffReasonInput" rows="2" maxlength="280" style="width:100%; box-sizing:border-box; font-size:15px; padding:8px; margin-top:6px; height:76px !important; min-height:0 !important; resize:vertical; border:1.5px solid #cbd5e1; border-radius:10px; ${preKind === "khac" ? "" : "display:none;"}" placeholder="Ghi rõ lý do, VD: khách nợ 200.000đ hẹn mai trả...">${escXml(oldOther)}</textarea>
    <div id="staffDiffReasonErr" style="color:#dc2626; font-size:12.5px; min-height:16px; margin-top:2px;"></div>
    <div class="modal-footer" style="margin-top:8px; display:flex; gap:8px; justify-content:flex-end; flex-wrap:wrap;">
      <button type="button" class="btn-white" data-act-click="closeEl('staffDiffReasonModal')">↩ Quay lại kiểm tra</button>
      <button type="button" class="btn-green" id="btnStaffDiffReasonOk" disabled>✅ Xác nhận chốt tiền &amp; in phiếu</button>
    </div></div>`);
  bd.classList.add("open");
  const ta = document.getElementById("staffDiffReasonInput");
  const errEl = document.getElementById("staffDiffReasonErr");
  const kindNow = () => { const r = bd.querySelector('input[name="staffDiffReasonKind"]:checked'); return r ? r.value : ""; };
  const okBtn = document.getElementById("btnStaffDiffReasonOk");
  // nút chỉ sáng khi đã chọn "Chênh lệch tiền lẻ", hoặc chọn "Khác" và đã ghi lý do.
  const isReady = () => { const k = kindNow(); return k === "le" || (k === "khac" && String(ta.value || "").replace(/\s+/g, " ").trim().length >= 3); };
  const syncOk = () => { okBtn.disabled = !isReady(); okBtn.title = okBtn.disabled ? "Chọn lý do (nếu chọn Khác thì ghi rõ lý do) để bật nút" : ""; };
  ta.addEventListener("input", syncOk);
  const paint = () => {
    const k = kindNow();
    bd.querySelectorAll(".sdr-opt").forEach(l => { const on = l.querySelector("input").checked; l.style.borderColor = on ? "#16a34a" : "#cbd5e1"; l.style.background = on ? "#f0fdf4" : "#fff"; });
    ta.style.display = k === "khac" ? "" : "none";
    errEl.textContent = "";
    if (k === "khac") setTimeout(() => { try { ta.focus(); ta.setSelectionRange(ta.value.length, ta.value.length); } catch (e) { swallow(e, "03-confirm-receipt-fab:286"); } }, 30);
    syncOk();
  };
  bd.querySelectorAll('input[name="staffDiffReasonKind"]').forEach(r => r.addEventListener("change", paint));
  paint();
  document.getElementById("btnStaffDiffReasonOk").onclick = () => {
    const k = kindNow();
    if (!k) { errEl.textContent = "Hãy chọn 1 lý do chênh lệch rồi mới xác nhận."; return; }
    let reason = LE;
    if (k === "khac") {
      const t = String(ta.value || "").replace(/\s+/g, " ").trim();
      if (t.length < 3) { errEl.textContent = "Đã chọn Khác thì phải ghi rõ lý do (ít nhất vài chữ)."; ta.focus(); return; }
      reason = "Khác: " + t;
    }
    bd.classList.remove("open");
    finalizeStaffCashClose({ ...info, autoPrint: true }, reason);
  };
}

export function finalizeStaffCashClose(info, reason) {
  if (!info || typeof info !== "object") return;
  const dayNum = parseStrictIntIndex(info.dayNum), slot = parseStrictIntIndex(info.slot);
  if (!Number.isInteger(dayNum) || dayNum < 1 || dayNum > 31 || !Number.isInteger(slot) || slot < 0 || slot > 8) return;
  if (info.mk && getMonthKey() !== info.mk) {
    showQuickToast("⚠️ Phiên nhân viên / ngày đang xem đã thay đổi — chưa ghi xác nhận.");
    return;
  }
  const { name, chot, nop, diff } = info;
  const m = ensureMonth();
  const d = (m && m.days && hasOwn(m.days, String(dayNum))) ? m.days[dayNum] : null;
  if (!d || isDayLocked(dayNum)) {
    if (d) uiAlert("🔒 Ngày này vừa được Quản lý khóa sổ — không thể xác nhận nữa.");
    return;
  }
  if (!(typeof isManagerActingAsStaff === "function" && isManagerActingAsStaff())) {
    const dr = getStaffDayEditRestriction(currentYear, currentMonth, dayNum);
    if (!dr.allowed) {
      uiAlert("🔒 " + dr.msg);
      return;
    }
  }
  // trong lúc hộp xác nhận đang mở, số liệu có thể đổi (Cloud kéo về / QL sửa) → kiểm tra lại trước khi ghi xác nhận
  if (getActiveStaffSelfEditIdx(getMonthKey(), dayNum) !== slot || String(currentTab) !== `day-${dayNum}`) {
    showQuickToast("⚠️ Phiên nhân viên / ngày đang xem đã thay đổi — chưa ghi xác nhận.");
    return;
  }
  const c = calcDay(dayNum);
  const chotNow = Math.round(Number(c.staffChot[slot]) || 0);
  const nopNow = Math.round(Number(c.staffNop[slot]) || 0);
  const diffNow = Math.round(Number(c.staffDiff[slot]) || 0);
  if (chotNow !== chot || nopNow !== nop || diffNow !== diff) {
    showQuickToast("⚠️ Số liệu vừa thay đổi trong lúc xác nhận — vui lòng kiểm tra và xác nhận lại.");
    try { renderApp(); } catch (e) { swallow(e, "03-confirm-receipt-fab:338"); }
    setTimeout(() => { try { confirmStaffCashClose(); } catch (e) { swallow(e, "03-confirm-receipt-fab:339"); } }, 300);
    return;
  }
  pushUndoState(`Xác nhận chốt tiền ${name} (Ngày ${dayNum})`, null, dayNum);
  if (!Array.isArray(d.staffConfirms) || d.staffConfirms.length !== 9) d.staffConfirms = Array(9).fill(null);
  const now = new Date(Date.now() + (cloudUser ? (Number(cloudServerTimeOffsetMs) || 0) : 0));
  const time = vnClockOf(now).hhmm;
  // tự ghi đúng ca theo giờ chốt (trước 18:30 = Ca 1, từ 18:30 = Ca 2) — phiếu in vẫn đổi được
  const autoShift = guessShiftByTime(now);
  if (!Array.isArray(d.staffShifts) || d.staffShifts.length !== 9) d.staffShifts = Array(9).fill("ca2");
  if (d.staffShifts[slot] !== autoShift) d.staffShifts[slot] = autoShift;
  const cf = { ts: now.getTime(), time, who: (cloudUser && cloudUser.email) ? cloudUser.email : "", sig: getStaffConfirmSig(c, slot) };
  if (diff !== 0) cf.diff = diff;
  if (!Array.isArray(d.staffNotes) || d.staffNotes.length !== 9) d.staffNotes = Array(9).fill("");
  const keepNotes = String(d.staffNotes[slot] || "").split("\n").filter(l => !/^📝 Lý do lệch/.test(l.trim()));
  if (reason) {
    cf.reason = reason;
    // Ghi luôn vào Ghi chú của NV (QL thấy ở "Tổng hợp ghi chú" & phiếu in)
    keepNotes.push(`📝 Lý do lệch ${fmtSigned(diff)}đ: ${reason}`);
  }
  d.staffNotes[slot] = keepNotes.filter(Boolean).join("\n").slice(0, 500);
  d.staffConfirms[slot] = cf;
  addDayActivityLog(dayNum, `✅ ${name} xác nhận đã chốt tiền lúc ${time} (Chốt ${fmt(chot)}đ • Nộp ${fmt(nop)}đ • ${diff === 0 ? "Khớp" : "Lệch " + fmtSigned(diff) + "đ"})${reason ? " • Lý do: " + reason : ""}`);
  if (!isRealStaffAccount() && !(typeof managerPreviewStaffMode !== "undefined" && managerPreviewStaffMode) && typeof clearCloudStaffSlotOverlay === "function") {
    clearCloudStaffSlotOverlay(getMonthKey(), dayNum, slot);
  }
  saveDB(`${getMonthKey()}/day/${dayNum}`);
  if (typeof maybeTriggerStaffCloseNotification === "function") {
    try {
      const mInfo = ensureMonth();
      const dInfo = mInfo && mInfo.days ? mInfo.days[dayNum] : null;
      const cInfo = calcDay(dayNum);
      const cfInfo = (dInfo && Array.isArray(dInfo.staffConfirms)) ? dInfo.staffConfirms[slot] : null;
      const closeChot = Math.round(Number(cfInfo?.chot ?? cInfo.staffChot?.[slot] ?? chot) || 0);
      const closeNop = Math.round(Number(cfInfo?.nop ?? cInfo.staffNop?.[slot] ?? nop) || 0);
      const closeDiff = Math.round(Number(cfInfo?.diff ?? cInfo.staffDiff?.[slot] ?? diff) || (closeNop - closeChot));
      const staffNote = (dInfo && Array.isArray(dInfo.staffNotes)) ? String(dInfo.staffNotes[slot] || "").trim() : "";
      maybeTriggerStaffCloseNotification({
        dayNum,
        slot,
        staffName: name,
        time,
        ts: Number(cfInfo?.ts) || Date.now(),
        chot: closeChot,
        nop: closeNop,
        diff: closeDiff,
        reason: String(cfInfo?.reason || reason || "").trim(),
        note: staffNote
      });
    } catch (e) { swallow(e, "03-confirm-receipt-fab:388"); }
  }
  showQuickToast(`✅ ${name} đã xác nhận chốt tiền lúc ${time}`);
  // hỏi in phiếu bàn giao tiền — Có: in rồi kết thúc phiên • Không: kết thúc phiên luôn
  // chốt kèm giải trình chênh lệch -> mở phiếu in luôn (nút đã ghi "& in phiếu").
  askPrintHandoverSlipThenEnd(dayNum, slot, `✅ ${name} đã xác nhận chốt tiền lúc ${time}. Phiên đã kết thúc, số liệu đã được lưu.`, !!info.autoPrint);
}

export function askPrintHandoverSlipThenEnd(dayNum, slot, endNote, printNow) {
  const isPinned = isPinnedPersonalStaffAccount();
  let bd = document.getElementById("askPrintSlipModal");
  if (!bd) {
    bd = document.createElement("div");
    bd.id = "askPrintSlipModal";
    bd.className = "modal-backdrop no-print";
    bd.setAttribute("role", "dialog");
    bd.setAttribute("aria-modal", "true");
    bd.setAttribute("aria-labelledby", "askPrintSlipTitle");
    setHtml(bd, `<div class="modal ask-print-modal">
      <h3 id="askPrintSlipTitle">🖨 In phiếu bàn giao tiền?</h3>
      <p id="askPrintSlipDesc"></p>
      <div class="modal-footer ask-print-actions">
        <button type="button" class="btn-white" id="btnAskPrintNo">Không, kết thúc phiên</button>
        <button type="button" class="btn-blue" id="btnAskPrintYes">🖨 Có, in phiếu</button>
      </div>
    </div>`);
    document.body.appendChild(bd);
  }
  const desc = bd.querySelector("#askPrintSlipDesc");
  const noBtn = bd.querySelector("#btnAskPrintNo");
  if (desc) {
    desc.textContent = isPinned
      ? "Bạn đã xác nhận chốt tiền. Bấm «🖨 Có, in phiếu» để mở phiếu bàn giao ca — sau khi in xong, hệ thống sẽ tự động đăng xuất tài khoản Cloud cá nhân của bạn."
      : "Bạn đã xác nhận chốt tiền. Bạn có muốn in phiếu bàn giao tiền không?";
  }
  if (noBtn) noBtn.textContent = isPinned ? "Chưa in (giữ màn hình)" : "Không, kết thúc phiên";
  let done = false;
  const finish = (didPrint) => {
    if (done) return; done = true;
    bd.classList.remove("open");
    document.removeEventListener("keydown", onKey, true);
    setStaffSlipAfterPrint(null);
    setStaffSlipOnClose(null);
    try { if (activeStaffSlipCtx) closeChunkModal("export", "closeStaffSlipModal", "staffSlipModal"); } catch (e) { swallow(e, "03-confirm-receipt-fab:431"); }
    if (isPinned) {
      if (didPrint) {
        const stName = getDayStaffName(ensureMonth(), dayNum, slot);
        autoSignOutPersonalStaffAfterPrint(stName);
        return;
      }
      renderTabs();
      renderApp();
      updateCloudStatusUI();
      showQuickToast("✅ Đã xác nhận chốt tiền — bấm [🖨 In phiếu] khi cần in (in xong sẽ tự đăng xuất).");
      return;
    }
    endStaffSession("confirmed", endNote);
  };
  const onKey = (e) => { if (e.key === "Escape") { e.preventDefault(); finish(false); } };
  bd.querySelector("#btnAskPrintNo").onclick = () => finish(false);
  bd.querySelector("#btnAskPrintYes").onclick = async () => {
    bd.classList.remove("open");
    // hộp hỏi đã đóng -> gỡ phím Esc của hộp này (trước đây Esc khi đang ở phiếu / cảnh báo làm kết thúc phiên luôn)
    document.removeEventListener("keydown", onKey, true);
    try {
      await callChunkFn("export", "openStaffSlipModal", dayNum, slot);
      if (activeStaffSlipCtx) {
        setStaffSlipAfterPrint(() => finish(true));
        setStaffSlipOnClose(() => finish(false));
        // KHÔNG gọi in ngay (ca + quản lý đang trống -> luôn báo lỗi). NV chọn ca + quản lý rồi bấm In.
        showQuickToast("👉 Chọn Ca làm việc và Quản lý nhận tiền rồi bấm 🖨 In Phiếu Chốt Tiền");
        setTimeout(() => { const s = document.getElementById("ssShiftSel"); if (s) { s.classList.add("ss-required-miss"); setTimeout(() => s.classList.remove("ss-required-miss"), 2500); try { s.focus(); } catch (e) { swallow(e, "03-confirm-receipt-fab:459"); } } }, 120);
        return;
      }
    } catch (e) { console.error(e); }
    finish(false);
  };
  document.addEventListener("keydown", onKey, true);
  if (printNow) { bd.querySelector("#btnAskPrintYes").onclick(); return; }
  bd.classList.add("open");
  setTimeout(() => { const y = bd.querySelector("#btnAskPrintYes"); if (y) y.focus(); }, 50);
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
