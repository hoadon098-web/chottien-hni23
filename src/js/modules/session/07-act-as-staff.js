import { invalidatePerfCaches } from "../core/01-core-dialogs-state-p2.js";
import { closeChunkModal } from "../core/chunk-loader.js";
import { swallow } from "../core/diag.js";
import { emitSignal } from "../core/signals.js";
import { uiAlert } from "../core/ui-dialogs.js";
import { showQuickToast } from "../core/ui-toast.js";
import { cloudUser, managerPreviewStaffMode, previewSavedRealDbJson } from "../state/session.js";
import { setDb } from "../state/core.js";
import { setRedoHistoryStack, setUndoHistoryStack } from "../state/undo.js";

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
