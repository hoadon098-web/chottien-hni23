// V22.1: tách từ 01-core-dialogs-state-p2.js để các module không còn vòng phụ thuộc (bỏ cổng core/ports.js).
// Gồm: saveDB
import { materializeCloudBaseForDirty } from "../cloud-sync/03-persist-cloud-base-map.js";
import { cloudPendingDirtyKeys } from "../state/core.js";
import { managerPreviewStaffMode } from "../state/undo-auth-admin.js";
import { invalidatePerfCaches, persistDbToLocalStorage, updateSaveIndicator } from "./01-core-dialogs-state-p2.js";
import { swallow } from "./diag.js";
import { emitSignal } from "./signals.js";

/** @param {string | string[]} dirtyHint */
export function saveDB(dirtyHint) {
  invalidatePerfCaches();
  if (typeof managerPreviewStaffMode !== "undefined" && managerPreviewStaffMode) {
    return; // Chế độ Xem thử Nhân viên (Sandbox Test): giữ toàn bộ thay đổi & file nạp trên RAM, KHÔNG lưu máy / KHÔNG đẩy Cloud!
  }
  if (dirtyHint === "local_only") {
    persistDbToLocalStorage();
    updateSaveIndicator();
    return;
  }
  if (dirtyHint === "all" || !dirtyHint) {
    cloudPendingDirtyKeys.add("__ALL__");
  } else if (Array.isArray(dirtyHint)) {
    dirtyHint.forEach(k => { if (k) cloudPendingDirtyKeys.add(String(k)); });
  } else {
    cloudPendingDirtyKeys.add(String(dirtyHint));
  }
  try { emitSignal("staffDirty", dirtyHint); } catch (e) { swallow(e, "01-core-dialogs-state:610"); }
  try { if (typeof materializeCloudBaseForDirty === "function") materializeCloudBaseForDirty(dirtyHint); } catch (e) { swallow(e, "01-core-dialogs-state:611"); }
  persistDbToLocalStorage();
  updateSaveIndicator();
  emitSignal("localChanged");
}
