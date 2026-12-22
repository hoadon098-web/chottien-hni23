import { switchCloudModalTab } from "../cloud-sync/15-cloud-modal-ui.js";
import { invalidatePerfCaches } from "../core/01-core-dialogs-state-p2.js";
import { getMonthKey } from "../core/01-core-dialogs-state.js";
import { closeChunkModal } from "../core/chunk-loader.js";
import { safeStorageSet } from "../core/cloud-config.js";
import { lsGet, lsRemove, swallow } from "../core/diag.js";
import { isManagerActingAsStaff, isRealStaffAccount, isStaffCloudAccount } from "../core/session-role.js";
import { emitSignal } from "../core/signals.js";
import { uiAlert } from "../core/ui-dialogs.js";
import { showQuickToast } from "../core/ui-toast.js";
import { REPORT_LOCK_STORAGE_KEY } from "../pure/app-keys.js";
import { cloudUser } from "../state/cloud-sync.js";
import { currentTab, setDb } from "../state/core.js";
import { managerPreviewStaffMode, managerSessionUntil, previewSavedRealDbJson, reportUnlockTagMem, setRedoHistoryStack, setUndoHistoryStack } from "../state/undo-auth-admin.js";
import { isAuthenticatedCloudManager, isRegionManager } from "./06-staff-code-unlock-p2.js";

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

export function reportUnlockTag() { return `${getMonthKey()}|${currentTab}`; }
export function isEffectiveReportRowsLocked() {
  if (isStaffCloudAccount()) return true;
  return reportUnlockTagMem !== reportUnlockTag();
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
    if (sp && sp.style.display !== "none" && typeof switchCloudModalTab === "function") { try { switchCloudModalTab("conn"); } catch (e) { swallow(e, "07-act-as-staff:266"); } }
  }
}

/** @param {string} actionLabel */
export function blockIfStaffCloudAccount(actionLabel) {
  if (!isStaffCloudAccount()) return false;
  if (typeof isManagerActingAsStaff === "function" && isManagerActingAsStaff()) {
    uiAlert(
      `👤 Bạn đang ở chế độ «Làm thay nhân viên» — chưa thể thực hiện thao tác Quản lý:\n` +
      `• ${actionLabel}\n\n` +
      `Hãy bấm nút [↩ Thoát làm thay] ở thanh trên cùng để quay về giao diện Quản lý.`
    );
    return true;
  }
  if (typeof managerPreviewStaffMode !== "undefined" && managerPreviewStaffMode) {
    uiAlert(
      `👁️ Bạn đang ở chế độ «Xem thử giao diện Nhân viên» — chưa thể thực hiện thao tác Quản lý:\n` +
      `• ${actionLabel}\n\n` +
      `Hãy bấm nút [↩ Thoát xem thử] ở thanh trên cùng để quay về giao diện Quản lý.`
    );
    return true;
  }
  uiAlert(
    `🚫 Tài khoản Nhân viên quầy (${cloudUser ? cloudUser.email : ""}) không có quyền thực hiện:\n` +
    `• ${actionLabel}\n\n` +
    `Vui lòng đăng nhập bằng tài khoản Firebase Quản lý để thực hiện thao tác này.`
  );
  return true;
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

export function isReportRowsLocked() {
  try { return lsGet(REPORT_LOCK_STORAGE_KEY) === "1"; }
  catch { return false; }
}
/** @param {boolean} flag @param {boolean} skipSync */
export function setReportRowsLocked(flag, skipSync) {
  try {
    if (flag) safeStorageSet(REPORT_LOCK_STORAGE_KEY, "1");
    else lsRemove(REPORT_LOCK_STORAGE_KEY);
  } catch (e) { swallow(e, "07-act-as-staff:349"); }
  if (!skipSync) emitSignal("localChanged");
}

export function isManagerSessionActive() {
  return managerSessionUntil > Date.now();
}
export function hasFullManagerPrivilege() {
  if (isRealStaffAccount()) return false;
  return isAuthenticatedCloudManager() || isManagerSessionActive();
}
