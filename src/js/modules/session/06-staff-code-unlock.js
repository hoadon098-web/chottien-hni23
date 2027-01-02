import { detachStaffActiveSlotListeners } from "../cloud-sync/08-detach-staff-active-slot-listeners.js";
import { cancelScheduledCloudPush } from "../cloud-sync/11-cancel-scheduled-cloud-push.js";
import { persistDbToLocalStorage } from "../core/01-core-dialogs-state-p2.js";
import { readStaffPendingSlots, swallow } from "../core/diag.js";
import { isRealStaffAccount } from "../core/session-role.js";
import { emitSignal, hasSignalListener } from "../core/signals.js";
import { STAFF_SESSION_ERP_KEY } from "../pure/app-keys.js";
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
  staffSelfEditCtx.lastTouch = Date.now();
  if (staffSelfEditCtx.erpCode) staffSelfEditCtx.lastActivity = Date.now();
}
