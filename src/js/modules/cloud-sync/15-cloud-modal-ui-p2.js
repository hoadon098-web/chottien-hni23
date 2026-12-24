// Phần 2 của 15-cloud-modal-ui.js (V22.0: tách để mỗi file dưới 450 dòng code). File này chỉ import từ file gốc, file gốc không import ngược lại.
import { getSavedCloudConfig } from "../core/cloud-config.js";
import { swallow } from "../core/diag.js";
import { emitSignal } from "../core/signals.js";
import { uiConfirm } from "../core/ui-dialogs.js";
import { showQuickToast } from "../core/ui-toast.js";
import { fallbackCopyText } from "../core/copy-text.js";
import { isStaffProtected } from "../core/staff-protect.js";
import { setCloudSetupManualHide, setCloudSetupUnlocked } from "../state/cloud-sync.js";
import { blockIfNotRegion, blockIfStaffCloudAccount } from "../core/manager-guard.js";
import { syncCloudSharedMachineCheckboxes } from "./02-firebase-sdk-session.js";
import { requireStaffPwForCloud } from "../core/cloud-action-pw.js";
import { refreshCloudGuideTabVisibility, renderCloudSetupLockState, setCloudModalMsg, switchCloudModalTab, wipeCloudSetupInputsDOM } from "./15-cloud-modal-ui.js";
import { mustEl } from "../core/dom.js";
import { callChunkFn } from "../core/chunk-loader.js";
import { gwDirtyFields } from "../state/notify.js";

// khóa lại khung cấu hình Cloud và xóa các ô đang hiện (gọi từ ngoài thư mục 07-cloud-sync khi hết phiên Quản lý).
export function lockCloudSetupPanel() {
  setCloudSetupUnlocked(false);
  wipeCloudSetupInputsDOM();
}
export async function unlockCloudSetupPanel() {
  if (blockIfStaffCloudAccount("Xem & chỉnh sửa Cấu hình dự án Firebase Cloud")) return;
  if (blockIfNotRegion("Xem & chỉnh sửa Cấu hình và Phân quyền Firebase Cloud", { allowSignedOut: true })) return;
  if (isStaffProtected()) {
    requireStaffPwForCloud("Mở khóa xem & chỉnh sửa Cấu hình và Phân quyền Firebase Cloud", () => {
      setCloudSetupManualHide(false);
      setCloudSetupUnlocked(true);
      renderCloudSetupLockState();
      emitSignal("cloudStatus");
      showQuickToast("🔓 Đã mở khóa xem Cấu hình & Phân quyền Firebase!");
    }, { alwaysPrompt: true });
    return;
  }
  if (!(await uiConfirm("⚠️ Bạn chưa đặt Mật khẩu Nhân sự!\n\nXác nhận tạm hiện thông tin cấu hình & phân quyền dự án Firebase ngay bây giờ?"))) {
    return;
  }
  setCloudSetupManualHide(false);
  setCloudSetupUnlocked(true);
  renderCloudSetupLockState();
  emitSignal("cloudStatus");
}
export function openCloudSyncModal() {
  try { syncCloudSharedMachineCheckboxes(); } catch (e) { swallow(e, "15-cloud-modal-ui:490"); }
  const cfg = getSavedCloudConfig();
  setCloudSetupManualHide(false);
  setCloudSetupUnlocked(false);
  wipeCloudSetupInputsDOM();
  if (cfg) {
    switchCloudModalTab("conn");
  } else {
    switchCloudModalTab("setup");
  }
  const cpTitle = document.getElementById("cloudProfileDzTitle");
  const cpSub = document.getElementById("cloudProfileDzSub");
  if (cpTitle) cpTitle.textContent = "⚡ Kéo thả hoặc bấm chọn File Cấu Hình Cloud (.json / .txt)";
  if (cpSub) cpSub.textContent = "Tự động nhận diện mã Firebase + Email + Mật khẩu & đăng nhập đồng bộ ngay trong 1 chạm";
  setCloudModalMsg("", false);
  emitSignal("cloudStatus");
  refreshCloudGuideTabVisibility();
  mustEl("cloudSyncModal").classList.add("open");
}
export function closeCloudSyncModal() {
  setCloudSetupUnlocked(false);
  wipeCloudSetupInputsDOM();
  if (gwDirtyFields.size) callChunkFn("admin", "discardGatewayFormEdits"); // đóng mà không lưu: trả về cài đặt đang dùng
  mustEl("cloudSyncModal").classList.remove("open");
}
export function copyFirebaseRules() {
  const txt = document.getElementById("firebaseRulesPreview")?.textContent || "";
  if (navigator.clipboard && navigator.clipboard.writeText) {
    navigator.clipboard.writeText(txt)
      .then(() => showQuickToast("📋 Đã copy Rules bảo mật Firebase!"))
      .catch(() => fallbackCopyText(txt));
  } else {
    fallbackCopyText(txt);
  }
}
