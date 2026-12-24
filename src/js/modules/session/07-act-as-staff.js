import { switchCloudModalTab } from "../cloud-sync/15-cloud-modal-ui.js";
import { invalidatePerfCaches } from "../core/01-core-dialogs-state-p2.js";
import { closeChunkModal } from "../core/chunk-loader.js";
import { swallow } from "../core/diag.js";
import { isStaffCloudAccount } from "../core/session-role.js";
import { emitSignal } from "../core/signals.js";
import { uiAlert } from "../core/ui-dialogs.js";
import { showQuickToast } from "../core/ui-toast.js";
import { cloudUser, managerPreviewStaffMode, previewSavedRealDbJson } from "../state/session.js";
import { setDb } from "../state/core.js";
import { setRedoHistoryStack, setUndoHistoryStack } from "../state/undo.js";
import { isRegionManager } from "../core/manager-guard.js";

export function resetManagerStaffPreviewSandbox() {
  if (!managerPreviewStaffMode || previewSavedRealDbJson === null) return;
  try {
    setDb(JSON.parse(previewSavedRealDbJson));
  } catch (e) { swallow(e, "07-act-as-staff:116"); }
  setUndoHistoryStack([]);
  setRedoHistoryStack([]);
  invalidatePerfCaches();
  closeChunkModal("reports", "closeUploadModal", "uploadModal");
  closeChunkModal("reports", "closeExtraStaffModal", "extraStaffModal");
  closeChunkModal("reports", "closeBccsCcqModal", "bccsCcqModal");
  closeChunkModal("reports", "closeCardDetailModal", "cardDetailModal");
  closeChunkModal("reports", "closeCkDvDetailModal", "ckDvDetailModal");
  emitSignal("renderTabs");
  emitSignal("render");
  showQuickToast("🔄 Đã xóa sạch dữ liệu & file test — đưa Sandbox về trạng thái sạch ban đầu!");
}

export function applyCloudRoleBodyClass() {
  const isStaff = isStaffCloudAccount();
  document.body.classList.toggle("role-staff-account", isStaff);
  // ẩn các mục chỉ dành cho Admin
  const signedIn = !!(cloudUser && cloudUser.email);
  const region = isRegionManager();
  document.body.classList.toggle("cloud-nonregion", signedIn && !region);
  document.body.classList.toggle("cloud-nonregion-strict", !region);
  document.body.classList.toggle("role-region-account", region);
  const ddCloudPw = document.getElementById("btnDdCloudChangePw");
  if (ddCloudPw) ddCloudPw.style.display = (signedIn && !isStaff) ? "flex" : "none";
  if (signedIn && !region) {
    const sp = document.getElementById("cloudTabSetup");
    if (sp && sp.style.display !== "none") { try { switchCloudModalTab("conn"); } catch (e) { swallow(e, "07-act-as-staff:266"); } }
  }
}


export function fillCurrentEmailAsManager() {
  if (!cloudUser || !cloudUser.email) {
    uiAlert("Bạn chưa đăng nhập Firebase Cloud! Hãy đăng nhập trước hoặc gõ trực tiếp Email Quản lý vào ô bên trên.");
    return;
  }
  const inp = document.getElementById("cloudManagerEmailsInput");
  if (!inp) return;
  const existing = inp.value.split(",").map((/** @type {string} */ s) => s.trim().toLowerCase()).filter(Boolean);
  const me = cloudUser.email.trim().toLowerCase();
  if (!existing.includes(me)) existing.push(me);
  inp.value = existing.join(", ");
}


