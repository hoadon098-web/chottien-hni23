// V22.1: tách từ 06-staff-code-unlock.js để các module không còn vòng phụ thuộc (bỏ cổng core/ports.js).
// Gồm: isStaffSlotSoftLocked, getStaffEditBlockReason, recordStaffPendingFromDirty, ensureStaffIdentityVerifiedOnView, openStaffErpUnlockModal, closeStaffErpUnlockModal
import { ensureMonth } from "../core/02-month-day-calc.js";
import { getCloudNowMs } from "../core/cloud-clock.js";
import { appendHtml, setHtml } from "../core/safe-html.js";
import { isRealStaffAccount, isStaffCloudAccount } from "../core/session-role.js";
import { onSignal } from "../core/signals.js";
import { getActiveStaffSelfEditIdx } from "../core/staff-self-edit.js";
import { escXml } from "../core/ui-toast.js";
import { flushActiveInputBeforeAction } from "../core/active-input.js";
import { createEmptyDay, isValidMonthKey } from "../pure/data-sanitize.js";
import { extractStaffSlotSlice } from "../pure/sync-slot-projection.js";
import { cloudLastSyncedMap } from "../state/cloud-sync.js";
import { vnDateParts } from "../pure/format-vn.js";
import { isConfiguredSlot } from "../pure/report-text.js";
import { currentMonth, currentYear, db } from "../state/core.js";
import { managerPreviewStaffMode, staffSelfEditCtx } from "../state/session.js";
import { addStaffPendingSlot } from "./06-staff-code-unlock.js";
import { resetPwFieldAndEye } from "../core/pw-field.js";
import { mustEl } from "../core/dom.js";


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
          if (s < 0 || !m.days[di]) continue;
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

function hasStaffListForMonth() {
  const m = ensureMonth();
  return !!m && Array.isArray(m.staff) && m.staff.some(st => isConfiguredSlot(st));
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
    // V25.0: đang xem tháng khác (có khi tháng đó chưa có danh sách NV) thì phải có đường quay về, không bị kẹt ở hộp này
    const vn = vnDateParts(getCloudNowMs());
    const isOtherMonth = vn.month !== currentMonth || vn.year !== currentYear;
    if (isOtherMonth && desc) {
      appendHtml(desc, `<div class="staff-other-month">📅 Bạn đang xem <strong>tháng ${currentMonth}/${currentYear}</strong>${hasStaffListForMonth() ? "" : ", tháng này <strong>chưa có danh sách nhân viên</strong> nên chưa nhập mã được"}. Bấm <strong>Về hôm nay</strong> để quay lại.</div>`);
    }
    if (cancelBtn) {
      cancelBtn.style.display = isOtherMonth ? "inline-block" : "none";
      cancelBtn.textContent = "📅 Về hôm nay";
      cancelBtn.setAttribute("data-act-click", "closeStaffErpUnlockModal(true); jumpToToday()");
    }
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
    if (cancelBtn) {
      cancelBtn.style.display = "inline-block";
      cancelBtn.textContent = "Hủy";
      cancelBtn.setAttribute("data-act-click", "closeStaffErpUnlockModal(false)");
    }
    if (altBtn) altBtn.style.display = "none";
    if (submitBtn) submitBtn.textContent = "✓ Xác nhận đổi nhân viên";
  }

  if (inp) resetPwFieldAndEye(inp);
  if (err) err.textContent = "";
  mustEl("staffErpUnlockModal").classList.add("open");
  setTimeout(() => {
    // Đang bắt đặt mật khẩu mới (mã tạm) -> không giành focus khỏi ô mật khẩu.
    if (document.querySelector("#forceChangePwModal.open")) return;
    if (inp) inp.focus();
  }, 60);
}


// V22.1: tầng dưới phát tín hiệu thay vì gọi thẳng (core/signals.js)
onSignal("staffDirty", recordStaffPendingFromDirty);
