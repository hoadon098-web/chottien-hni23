// V22.1: tách từ 06-staff-code-unlock.js để các module không còn vòng phụ thuộc (bỏ cổng core/ports.js).
// Gồm: isStaffSlotSoftLocked, getStaffEditBlockReason, recordStaffPendingFromDirty, ensureStaffIdentityVerifiedOnView, openStaffErpUnlockModal, closeStaffErpUnlockModal
import { getMonthKey } from "../core/01-core-dialogs-state.js";
import { ensureMonth, isDayLocked } from "../core/02-month-day-calc.js";
import { setHtml } from "../core/safe-html.js";
import { isManagerActingAsStaff, isRealStaffAccount, isStaffCloudAccount } from "../core/session-role.js";
import { onSignal } from "../core/signals.js";
import { getActiveStaffSelfEditIdx } from "../core/staff-self-edit.js";
import { escXml } from "../core/ui-toast.js";
import { flushActiveInputBeforeAction } from "../print-export-storage/07-folder-sync-portable.js";
import { createEmptyDay, isValidMonthKey } from "../pure/data-sanitize.js";
import { extractStaffSlotSlice } from "../pure/sync-slot-projection.js";
import { cloudLastSyncedMap } from "../state/cloud-sync.js";
import { currentMonth, currentYear, db } from "../state/core.js";
import { managerPreviewStaffMode, staffSelfEditCtx } from "../state/undo-auth-admin.js";
import { addStaffPendingSlot, getStaffDayEditRestriction, resetPwFieldAndEye } from "./06-staff-code-unlock.js";

/** @param {number} dayNum @param {number} slot */
export function isStaffSlotSoftLocked(dayNum, slot) {
  if (!isStaffCloudAccount() || isDayLocked(dayNum)) return false;
  const s = Number(slot);
  if (!Number.isInteger(s) || s < 0 || s > 8) return false;
  const d = (typeof db === "object" && db) ? db[getMonthKey()]?.days?.[dayNum] : null;
  const cf = (d && Array.isArray(d.staffConfirms)) ? d.staffConfirms[s] : null;
  return !!(cf && cf.ts);
}

/** @param {number} dayNum @param {number} [optSlot] */
export function getStaffEditBlockReason(dayNum, optSlot) {
  if (!isStaffCloudAccount()) return null;
  if (isDayLocked(dayNum)) {
    return { code: "day_locked", msg: `🔒 Ngày ${dayNum} đã khóa sổ — chỉ xem.` };
  }
  const activeSlot = getActiveStaffSelfEditIdx(getMonthKey(), dayNum);
  if (activeSlot < 0) {
    return { code: "unverified", msg: "🔑 Vui lòng xác nhận Mã nhân viên trước khi chỉnh sửa." };
  }
  if (optSlot !== undefined && optSlot !== null && Number(optSlot) !== activeSlot) {
    return { code: "wrong_slot", msg: "🔒 Bạn chỉ được chỉnh sửa số liệu ở cột của chính mình!" };
  }
  if (!(typeof isManagerActingAsStaff === "function" && isManagerActingAsStaff())) {
    const dr = getStaffDayEditRestriction(currentYear, currentMonth, dayNum);
    if (!dr.allowed) {
      return { code: dr.code, msg: "🔒 " + dr.msg };
    }
  }
  if (isStaffSlotSoftLocked(dayNum, activeSlot)) {
    return { code: "confirmed_soft_lock", msg: "✅ Bạn đã xác nhận chốt tiền ngày này — bấm [✏️ Mở sửa lại] ở thanh trạng thái nếu cần chỉnh sửa." };
  }
  return null;
}
/** @param {{ mk?: string; dk?: string | number; slot?: number; [k: string]: unknown }} dirtyHint */
export function recordStaffPendingFromDirty(dirtyHint) {
  if (!isRealStaffAccount()) return;
  const list = !dirtyHint ? ["__ALL__"] : (Array.isArray(dirtyHint) ? dirtyHint : [dirtyHint]);
  list.forEach(k => {
    if (!k) return;
    const ks = String(k);
    if (ks === "all" || ks === "__ALL__") {
      Object.keys(db || {}).forEach(mk => {
        const m = db[mk];
        if (!isValidMonthKey(mk) || !m || !m.days) return;
        for (let di = 1; di <= 31; di++) {
          const s = getActiveStaffSelfEditIdx(mk, di);
          if (s < 0 || !m.days[di] || typeof extractStaffSlotSlice !== "function") continue;
          const curSl = JSON.stringify(extractStaffSlotSlice(m.days[di], s));
          const bStr = (typeof cloudLastSyncedMap === "object" && cloudLastSyncedMap) ? cloudLastSyncedMap[`${mk}/day/${di}`] : null;
          const refDay = bStr ? JSON.parse(bStr) : createEmptyDay();
          if (curSl !== JSON.stringify(extractStaffSlotSlice(refDay, s))
              || JSON.stringify(m.days[di].sharedReports || {}) !== JSON.stringify(refDay.sharedReports || {})) addStaffPendingSlot(mk, di, s);
        }
      });
      return;
    }
    const mm = ks.match(/^(\d{4}-\d{2})\/day\/(\d{1,2})$/);
    if (mm) {
      const s = getActiveStaffSelfEditIdx(mm[1], Number(mm[2]));
      if (s >= 0) addStaffPendingSlot(mm[1], mm[2], s);
    }
  });
}

export function ensureStaffIdentityVerifiedOnView() {
  if (!isStaffCloudAccount()) return;
  if (document.body.classList.contains("app-locked") || document.body.classList.contains("cloud-gate-locked")) return;
  if (getActiveStaffSelfEditIdx() >= 0) return;
  const modal = document.getElementById("staffErpUnlockModal");
  if (modal && modal.classList.contains("open")) return;
  openStaffErpUnlockModal(true);
}

/** @param {boolean} isMandatory */
export function openStaffErpUnlockModal(isMandatory) {
  if (!isStaffCloudAccount()) return;
  flushActiveInputBeforeAction();
  const verifiedIdx = getActiveStaffSelfEditIdx();
  const mustVerify = (isMandatory === true) || (verifiedIdx < 0);
  staffSelfEditCtx.mandatoryOpen = mustVerify;

  const ttl = document.getElementById("staffErpModalTitle");
  const desc = document.getElementById("staffErpModalDesc");
  const inp = document.getElementById("staffErpCodeInput");
  const err = document.getElementById("staffErpModalErr");
  const cancelBtn = document.getElementById("btnStaffIdentityCancel");
  const altBtn = document.getElementById("btnStaffIdentityAlt");
  const submitBtn = document.getElementById("btnStaffIdentitySubmit");

  if (mustVerify) {
    if (ttl) ttl.textContent = "👤 Xác nhận Mã nhân viên";
    if (desc) {
      setHtml(desc, managerPreviewStaffMode
        ? `<strong>Chế độ xem thử Nhân viên quầy:</strong> Nhập <strong>Mã NV ERP (6 số)</strong> của bất kỳ nhân viên nào (VD: <code>123456</code>...) để xem đúng giao diện nhân viên đó thấy.`
        : `${staffSelfEditCtx.endNote ? `<div class="u-b-ecfdf5_b-1px-solid-86e-6edd">${escXml(staffSelfEditCtx.endNote)}</div>` : ""}Máy này dùng chung: mỗi người <strong>tự nhập Mã nhân viên ERP</strong> của mình để bắt đầu phiên. Bạn chỉ thấy số liệu của chính mình.`);
    }
    if (cancelBtn) cancelBtn.style.display = "none";
    if (altBtn) {
      altBtn.style.display = "inline-block";
      altBtn.textContent = managerPreviewStaffMode ? "↩ Thoát xem thử (Về QL)" : "🚪 Đăng xuất";
    }
    if (submitBtn) submitBtn.textContent = "✓ Xác nhận vào phiên làm việc";
  } else {
    const m = ensureMonth();
    const curName = m.staff[verifiedIdx]?.name || ("NV #" + (verifiedIdx + 1));
    if (ttl) ttl.textContent = "🔄 Đổi nhân viên làm việc";
    if (desc) {
      setHtml(desc, `Hiện đang làm việc với tài khoản <strong>${escXml(curName)}</strong>. Nhập <strong>Mã nhân viên ERP (6 số)</strong> của nhân viên kế tiếp để chuyển phiên làm việc:`);
    }
    if (cancelBtn) cancelBtn.style.display = "inline-block";
    if (altBtn) altBtn.style.display = "none";
    if (submitBtn) submitBtn.textContent = "✓ Xác nhận đổi nhân viên";
  }

  if (inp) resetPwFieldAndEye(inp);
  if (err) err.textContent = "";
  document.getElementById("staffErpUnlockModal").classList.add("open");
  setTimeout(() => {
    // Đang bắt đặt mật khẩu mới (mã tạm) -> không giành focus khỏi ô mật khẩu.
    if (document.querySelector("#forceChangePwModal.open")) return;
    if (inp) inp.focus();
  }, 60);
}

/** @param {boolean} [forceClose] */
export function closeStaffErpUnlockModal(forceClose) {
  if (!forceClose && isStaffCloudAccount() && getActiveStaffSelfEditIdx() < 0) {
    const err = document.getElementById("staffErpModalErr");
    if (err) err.textContent = "⚠️ Vui lòng nhập Mã nhân viên ERP của bạn để tiếp tục!";
    const inp = document.getElementById("staffErpCodeInput");
    if (inp) inp.focus();
    return;
  }
  staffSelfEditCtx.mandatoryOpen = false;
  const inp = document.getElementById("staffErpCodeInput");
  if (inp) resetPwFieldAndEye(inp);
  document.getElementById("staffErpUnlockModal").classList.remove("open");
}

// V22.1: tầng dưới phát tín hiệu thay vì gọi thẳng (core/signals.js)
onSignal("staffDirty", recordStaffPendingFromDirty);
