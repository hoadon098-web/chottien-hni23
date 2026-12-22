import { getCloudNowMs } from "../cloud-sync/01-cloud-config-core.js";
import { detachStaffActiveSlotListeners } from "../cloud-sync/08-detach-staff-active-slot-listeners.js";
import { cancelScheduledCloudPush } from "../cloud-sync/11-cancel-scheduled-cloud-push.js";
import { persistDbToLocalStorage } from "../core/01-core-dialogs-state-p2.js";
import { lsSetStrict, readStaffPendingSlots, swallow } from "../core/diag.js";
import { setHtml } from "../core/safe-html.js";
import { isRealStaffAccount } from "../core/session-role.js";
import { emitSignal, hasSignalListener } from "../core/signals.js";
import { STAFF_PENDING_SLOTS_KEY, STAFF_SESSION_ERP_KEY } from "../pure/app-keys.js";
import { cloudSyncTimer, cloudUser, fbDb } from "../state/cloud-sync.js";
import { cloudPendingDirtyKeys } from "../state/core.js";
import { managerPreviewStaffMode, staffSelfEditCtx } from "../state/undo-auth-admin.js";

/** @param {{ keepValue?: boolean }} [opts] @param {HTMLElement | string} inputElOrId */
export function resetPwFieldAndEye(inputElOrId, opts) {
  const inp = typeof inputElOrId === "string" ? document.getElementById(inputElOrId) : inputElOrId;
  if (!inp) return;
  inp.type = "password";
  if (!opts || opts.keepValue !== true) inp.value = "";
  const wrap = inp.closest(".pw-eye-wrap");
  const eyeBtn = wrap ? wrap.querySelector(".pw-eye-btn") : null;
  if (eyeBtn) {
    setHtml(eyeBtn, `<svg viewBox="0 0 24 24" aria-hidden="true" focusable="false" class="ui-ico solo"><path d="M1 12s4-8 11-8 11 8 11 8-4 8-11 8S1 12 1 12z"></path><circle cx="12" cy="12" r="3"></circle></svg>`);
  }
}

// V19.0: giờ (VN) tự khóa sửa ngày hôm nay với tài khoản Nhân viên — phải khớp Rules (82800000 ms = 23h).
export const STAFF_DAY_CUTOFF_HOUR_VN = 23;

/**
 * @param {number} year
 * @param {number} month
 * @param {number} dayNum
 * @param {Date} [refDate]
 */
export function getStaffDayEditRestriction(year, month, dayNum, refDate) {
  const y = Number(year), mo = Number(month), dy = Number(dayNum);
  if (!Number.isInteger(y) || !Number.isInteger(mo) || !Number.isInteger(dy) || mo < 1 || mo > 12 || dy < 1 || dy > 31) {
    return { allowed: false, code: "invalid", msg: "Ngày không hợp lệ." };
  }
  // so theo NGÀY GIỜ VIỆT NAM (UTC+7), không theo múi giờ cài trên máy — điện thoại để sai múi giờ
  // (VD UTC) trước đây chặn NV sửa ngày hôm nay từ 0h–7h sáng hoặc cho sửa nhầm ngày.
  const target = new Date(Date.UTC(y, mo - 1, dy));
  if (target.getUTCFullYear() !== y || target.getUTCMonth() !== (mo - 1) || target.getUTCDate() !== dy) {
    return { allowed: false, code: "invalid", msg: "Ngày không tồn tại trong tháng." };
  }
  const baseNow = refDate
    ? new Date(refDate)
    : new Date(getCloudNowMs());
  const baseMs = Number.isFinite(baseNow.getTime()) ? baseNow.getTime() : getCloudNowMs();
  const vnNow = new Date(baseMs + 7 * 3600000);
  const todayVnMidnight = Date.UTC(vnNow.getUTCFullYear(), vnNow.getUTCMonth(), vnNow.getUTCDate());
  const diffDays = Math.round((todayVnMidnight - target.getTime()) / 86400000);
  if (diffDays < 0) {
    return { allowed: false, code: "future", msg: "Ngày tương lai — tài khoản Nhân viên chỉ xem, không thể nhập số liệu trước ngày." };
  }
  if (diffDays > 0) {
    return { allowed: false, code: "past_too_old", msg: "Ngày đã qua — tài khoản Nhân viên chỉ được chỉnh sửa ngày hôm nay, trước " + STAFF_DAY_CUTOFF_HOUR_VN + "h (giờ Việt Nam)." };
  }
  // V19.0: tự khóa sửa ngày hôm nay từ 23h giờ VN (Rules Firebase chặn cùng mốc: (now + 7h) % 1 ngày < 23h).
  if (vnNow.getUTCHours() >= STAFF_DAY_CUTOFF_HOUR_VN) {
    return { allowed: false, code: "after_cutoff", msg: "Đã quá " + STAFF_DAY_CUTOFF_HOUR_VN + "h — ngày hôm nay đã tự khóa sửa. Cần sửa thì nhờ Quản lý." };
  }
  return { allowed: true, code: "", msg: "" };
}

/** @param {boolean} silent */
export function lockStaffSelfEditNow(silent) {
  staffSelfEditCtx.erpCode = "";
  staffSelfEditCtx.mandatoryOpen = false;
  try { sessionStorage.removeItem(STAFF_SESSION_ERP_KEY); } catch (e) { swallow(e, "06-staff-code-unlock:157"); }
  if (isRealStaffAccount()) {
    if (typeof detachStaffActiveSlotListeners === "function") detachStaffActiveSlotListeners();
    try { persistDbToLocalStorage(); } catch (e) { swallow(e, "06-staff-code-unlock:160"); }
  }
  const modal = document.getElementById("staffErpUnlockModal");
  if (modal) modal.classList.remove("open");
  if (!silent) {
    emitSignal("render");
  }
}
/** @param {string} mk @param {number | string} dk @param {number} slot */
export function addStaffPendingSlot(mk, dk, slot) {
  if (!(slot >= 0 && slot <= 8)) return;
  const o = readStaffPendingSlots(); const k = `${mk}/${dk}`;
  const arr = Array.isArray(o[k]) ? o[k] : [];
  if (!arr.includes(slot)) arr.push(slot);
  o[k] = arr;
  try { lsSetStrict(STAFF_PENDING_SLOTS_KEY, JSON.stringify(o)); } catch (e) { swallow(e, "06-staff-code-unlock:214"); }
}
/** @param {string | number} dk @param {number[]} [slotsToRemoveOpt] @param {string | number} mk */
export function clearStaffPendingSlots(mk, dk, slotsToRemoveOpt) {
  const o = readStaffPendingSlots(); const k = `${mk}/${dk}`;
  if (!(k in o)) return;
  if (slotsToRemoveOpt !== undefined && slotsToRemoveOpt !== null) {
    const rem = new Set((slotsToRemoveOpt instanceof Set ? Array.from(slotsToRemoveOpt) : (Array.isArray(slotsToRemoveOpt) ? slotsToRemoveOpt : [slotsToRemoveOpt])).map(Number));
    const kept = (Array.isArray(o[k]) ? o[k] : []).filter(s => !rem.has(Number(s)));
    if (kept.length) o[k] = kept; else delete o[k];
  } else {
    delete o[k];
  }
  try { lsSetStrict(STAFF_PENDING_SLOTS_KEY, JSON.stringify(o)); } catch (e) { swallow(e, "06-staff-code-unlock:226"); }
}
export function flushStaffPendingSyncNow() {
  if (managerPreviewStaffMode || !fbDb || !cloudUser || !hasSignalListener("cloudPushNow")) return;
  const hasPending = (typeof cloudSyncTimer !== "undefined" && cloudSyncTimer)
    || cloudPendingDirtyKeys.size > 0
    || Object.keys(readStaffPendingSlots()).length > 0;
  if (!hasPending) return;
  cancelScheduledCloudPush();
  emitSignal("cloudPushNow", true);
}

export function noteStaffActivity() {
  if (staffSelfEditCtx.erpCode) staffSelfEditCtx.lastActivity = Date.now();
}
