import { detachStaffActiveSlotListeners } from "../cloud-sync/08-detach-staff-active-slot-listeners.js";
import { cancelScheduledCloudPush } from "../cloud-sync/11-cancel-scheduled-cloud-push.js";
import { persistDbToLocalStorage } from "../core/01-core-dialogs-state-p2.js";
import { lsSetStrict, readStaffPendingSlots, swallow } from "../core/diag.js";
import { isRealStaffAccount } from "../core/session-role.js";
import { emitSignal, hasSignalListener } from "../core/signals.js";
import { STAFF_PENDING_SLOTS_KEY, STAFF_SESSION_ERP_KEY } from "../pure/app-keys.js";
import { cloudSyncTimer, fbDb } from "../state/cloud-sync.js";
import { cloudUser, managerPreviewStaffMode, staffSelfEditCtx } from "../state/session.js";
import { cloudPendingDirtyKeys } from "../state/core.js";




/** @param {boolean} silent */
export function lockStaffSelfEditNow(silent) {
  staffSelfEditCtx.erpCode = "";
  staffSelfEditCtx.mandatoryOpen = false;
  try { sessionStorage.removeItem(STAFF_SESSION_ERP_KEY); } catch (e) { swallow(e, "06-staff-code-unlock:157"); }
  if (isRealStaffAccount()) {
    detachStaffActiveSlotListeners();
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
