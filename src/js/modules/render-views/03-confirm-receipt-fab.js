// Nút nổi xác nhận đã chốt tiền (Nhân viên) và đã nhận tiền (Quản lý), kèm bảng Nhận tiền.
import { autoSignOutPersonalStaffAfterPrint } from "../cloud-sync/05-login-gate-signout-p2.js";
import { clearCloudStaffSlotOverlay } from "../cloud-sync/06-remote-apply-p2.js";
import { updateCloudStatusUI } from "../cloud-sync/15-update-cloud-status-ui.js";
import { getMonthKey } from "../core/01-core-dialogs-state.js";
import { saveDB } from "../core/01-save-db.js";
import { calcDay, ensureMonth, isDayLocked } from "../core/02-month-day-calc.js";
import { callChunkFn, closeChunkModal } from "../core/chunk-loader.js";
import { swallow } from "../core/diag.js";
import { setHtml } from "../core/safe-html.js";
import { isManagerActingAsStaff, isPinnedPersonalStaffAccount, isRealStaffAccount, isStaffCloudAccount } from "../core/session-role.js";
import { emitSignal } from "../core/signals.js";
import { getActiveStaffSelfEditIdx } from "../core/staff-self-edit.js";
import { uiAlert, uiConfirm } from "../core/ui-dialogs.js";
import { escXml, showQuickToast } from "../core/ui-toast.js";
import { flushActiveInputBeforeAction } from "../print-export-storage/07-folder-sync-portable.js";
import { hasOwn } from "../pure/data-sanitize.js";
import { getDayStaffName, parseStrictIntIndex } from "../pure/day-staff.js";
import { fmt, fmtSigned, vnClockOf } from "../pure/format-vn.js";
import { cloudServerTimeOffsetMs, cloudUser } from "../state/cloud-sync.js";
import { currentMonth, currentTab, currentYear } from "../state/core.js";
import { activeStaffSlipCtx, setStaffSlipAfterPrint, setStaffSlipOnClose } from "../state/print-export-storage.js";
import { managerPreviewStaffMode } from "../state/undo-auth-admin.js";
import { pushUndoState } from "../undo-auth-admin/01-undo-redo.js";
import { endStaffSession } from "../undo-auth-admin/06-end-staff-session.js";
import { ensureStaffIdentityVerifiedOnView, openStaffErpUnlockModal } from "../undo-auth-admin/06-get-staff-edit-block-reason.js";
import { getStaffDayEditRestriction } from "../undo-auth-admin/06-staff-code-unlock.js";
import { addDayActivityLog } from "../undo-auth-admin/07-add-day-activity-log.js";
import { ensureV67ModalEl } from "../undo-auth-admin/08-is-staff-diff-approved.js";
import { maybeTriggerStaffCloseNotification } from "../undo-auth-admin/09-gateway-notify-p2.js";
import { renderTabs } from "./02-render-views.js";

// ==================== NÚT NỔI [✅ XÁC NHẬN ĐÃ CHỐT TIỀN] CHO NHÂN VIÊN QUẦY ====================
/** @param {HniDayCalc} c @param {number} slot */
export function getStaffConfirmSig(c, slot) {
  return `${Math.round(Number(c.staffChot[slot]) || 0)}|${Math.round(Number(c.staffNop[slot]) || 0)}`;
}

/** @param {Date} dt */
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

/** @param {number} dayNum */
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
  if (!cf || !cf.ts) { emitSignal("render"); return; }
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
  if (!isStaffCloudAccount()) { emitSignal("render"); return; }
  if (getActiveStaffSelfEditIdx(targetMk, dNum) !== slot) { ensureStaffIdentityVerifiedOnView(); return; }
  const mNow = ensureMonth();
  const dNow = (mNow && mNow.days && hasOwn(mNow.days, String(dNum))) ? mNow.days[dNum] : null;
  if (!dNow || !Array.isArray(dNow.staffConfirms) || !dNow.staffConfirms[slot]) { emitSignal("render"); return; }
  pushUndoState(`Mở sửa lại sau khi chốt ${name} (Ngày ${dNum})`, null, dNum);
  dNow.staffConfirms[slot] = null;
  addDayActivityLog(dNum, `✏️ ${name} mở sửa lại sau khi đã xác nhận chốt lúc ${cf.time}`);
  if (!isRealStaffAccount() && !(typeof managerPreviewStaffMode !== "undefined" && managerPreviewStaffMode) && typeof clearCloudStaffSlotOverlay === "function") {
    clearCloudStaffSlotOverlay(targetMk, dNum, slot);
  }
  saveDB(`${targetMk}/day/${dNum}`);
  emitSignal("render");
  showQuickToast("✏️ Đã mở sửa lại — sửa xong nhớ bấm [✅ Xác nhận đã chốt tiền]!");
}

// Hộp nhập LÝ DO CHÊNH LỆCH (bắt buộc khi thừa / thiếu)
/** @param {{ mk: string; dayNum: number; slot: number; name: string; chot: number; nop: number; diff: number; prev: HniStaffConfirm | null; autoPrint?: boolean }} info */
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
  setHtml(bd, `<div class="modal v67-modal">
    <h3 id="staffDiffReasonTitle" class="u-m-0-0-6px ${isOver ? "u-c-1d4ed8" : "u-c-b91c1c"}">⚠️ Tiền mặt đang ${isOver ? "THỪA" : "THIẾU"} ${fmt(Math.abs(diff))} đ</h3>
    <div class="v67-warnbox u-mb-10px">
      <b>${escXml(name)}</b> • Ngày ${String(dayNum).padStart(2, "0")}/${String(currentMonth).padStart(2, "0")}/${currentYear}<br>
      Phải nộp: <b>${fmt(chot)} đ</b> • Đã kê mệnh giá: <b>${fmt(nop)} đ</b> • Chênh lệch: <b>${fmtSigned(diff)} đ</b>
    </div>
    <div class="u-fw-700_fs-13px_mb-6px">Lý do chênh lệch <span class="u-c-dc2626">*</span> (chọn 1 — Quản lý sẽ xem và duyệt)</div>
    <div class="u-d-flex_fd-column_g-6px">
      <label class="sdr-opt"><input type="radio" name="staffDiffReasonKind" value="le" ${preKind === "le" ? "checked" : ""} class="u-w-18px_h-18px"> ${LE}</label>
      <label class="sdr-opt"><input type="radio" name="staffDiffReasonKind" value="khac" ${preKind === "khac" ? "checked" : ""} class="u-w-18px_h-18px"> Khác (ghi rõ lý do)</label>
    </div>
    <textarea id="staffDiffReasonInput" ${preKind === "khac" ? "" : "hidden"} rows="2" maxlength="280" placeholder="Ghi rõ lý do, VD: khách nợ 200.000đ hẹn mai trả...">${escXml(oldOther)}</textarea>
    <div id="staffDiffReasonErr" class="u-c-dc2626_fs-12_5px_mh-16-83e4"></div>
    <div class="modal-footer u-mt-8px_d-flex_g-8px_jc-f-f6e3">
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
    ta.hidden = k !== "khac";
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

/**
 * @param {{ mk: string; dayNum: number; slot: number; name: string; chot: number; nop: number; diff: number; prev: HniStaffConfirm | null; autoPrint?: boolean }} info
 * @param {string} reason
 */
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
    try { emitSignal("render"); } catch (e) { swallow(e, "03-confirm-receipt-fab:338"); }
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
  /** @type {HniStaffConfirm} */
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

/**
 * @param {number} dayNum
 * @param {number} slot
 * @param {string} endNote
 * @param {boolean} printNow
 */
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
  /** @param {boolean} didPrint */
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
      emitSignal("render");
      updateCloudStatusUI();
      showQuickToast("✅ Đã xác nhận chốt tiền — bấm [🖨 In phiếu] khi cần in (in xong sẽ tự đăng xuất).");
      return;
    }
    endStaffSession("confirmed", endNote);
  };
  /** @param {KeyboardEvent} [e] */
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
