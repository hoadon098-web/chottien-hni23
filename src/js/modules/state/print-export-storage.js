// Kho trạng thái của nhóm 06-print-export-storage/ (in, xuất, mật khẩu, đồng bộ thư mục, tự cập nhật).
// Mỗi biến chỉ đổi được qua hàm set... đi kèm (module khác không gán được biến export).
// Module khác import để đọc; muốn đổi thì gọi hàm set... tương ứng (gán thẳng biến import là lỗi của ngôn ngữ).
import { PW_RATE_LIMIT_KEY } from "../pure/app-keys.js";

export let activeStaffSlipCtx = null; // { dayNum, staffIdx }
export function setActiveStaffSlipCtx(v) { return (activeStaffSlipCtx = v); }

export let activeHandoverDay = 1;
export function setActiveHandoverDay(v) { return (activeHandoverDay = v); }

export let activeHandoverShiftMode = "all"; // 'ca1' | 'ca2' | 'all'
export function setActiveHandoverShiftMode(v) { return (activeHandoverShiftMode = v); }

export let hniToastTimer = null;
export function setHniToastTimer(v) { return (hniToastTimer = v); }

export let monthBackupBannerTarget = "";
export function setMonthBackupBannerTarget(v) { return (monthBackupBannerTarget = v); }

export let autoPruneBootDone = false;
export function setAutoPruneBootDone(v) { return (autoPruneBootDone = v); }

export let resetMonthMode = "staff";
export function setResetMonthMode(v) { return (resetMonthMode = v); }

export let idleTimer = null;
export function setIdleTimer(v) { return (idleTimer = v); }

export let cachedAuthConfig;
export function setCachedAuthConfig(v) { return (cachedAuthConfig = v); }

export let isUnlockingAnim = false;
export function setIsUnlockingAnim(v) { return (isUnlockingAnim = v); }

export let lastIdleResetTs = 0;
export function setLastIdleResetTs(v) { return (lastIdleResetTs = v); }

export let staffConfigUnlocked = false;
export function setStaffConfigUnlocked(v) { return (staffConfigUnlocked = v); }

export let syncedDirHandle = null;
export function setSyncedDirHandle(v) { return (syncedDirHandle = v); }

export let syncedFileHandle = null;
export function setSyncedFileHandle(v) { return (syncedFileHandle = v); }

export let pendingDirHandle = null;
export function setPendingDirHandle(v) { return (pendingDirHandle = v); }

export let pendingFileHandle = null;
export function setPendingFileHandle(v) { return (pendingFileHandle = v); }

export let localServerActive = false;
export function setLocalServerActive(v) { return (localServerActive = v); }

export let folderSyncTimer = null;
export function setFolderSyncTimer(v) { return (folderSyncTimer = v); }

export let autoUpdateTimer = null;
export function setAutoUpdateTimer(v) { return (autoUpdateTimer = v); }

export let autoUpdateBusy = false;
export function setAutoUpdateBusy(v) { return (autoUpdateBusy = v); }

// Bản mới mà trình duyệt đã tải lại 2 lần vẫn chưa nhận: không tự tải lại nữa, chỉ hiện nút "Tải lại để cập nhật".
export let autoUpdateBlockedVer = "";
export function setAutoUpdateBlockedVer(v) { return (autoUpdateBlockedVer = v); }

// đang mở hộp thoại xác nhận / màn hình xem trước (nạp báo cáo, nhận tiền...) thì hoãn tự cập nhật,
// tránh tải lại trang cắt ngang thao tác. Chờ tối đa 10 phút rồi mới cập nhật dù vẫn còn hộp thoại.
export let autoUpdateModalWaitSince = 0;
export function setAutoUpdateModalWaitSince(v) { return (autoUpdateModalWaitSince = v); }

export let lastFolderStatusText = "";
export function setLastFolderStatusText(v) { return (lastFolderStatusText = v); }

// tháng đã sao lưu chưa — xét cả nhật ký trên máy lẫn cờ trong dữ liệu tháng (đồng bộ Cloud)
export let monthBackupMigrated = new Set();
export function setMonthBackupMigrated(v) { return (monthBackupMigrated = v); }

// Tháng chưa nạp về máy: đọc cờ trong meta trên Cloud (1 lần mỗi phiên, rất nhẹ)
export let monthBackupCloudChecked = new Set();
export function setMonthBackupCloudChecked(v) { return (monthBackupCloudChecked = v); }

export let pwRateLimitBuckets = (() => {
  try {
    const o = JSON.parse(localStorage.getItem(PW_RATE_LIMIT_KEY) || "{}");
    const out = {};
    if (o && typeof o === "object") {
      Object.keys(o).forEach(k => {
        const v = o[k];
        if (!v || typeof v !== "object") return;
        const fails = Math.max(0, Math.min(5, Number(v.fails) || 0));
        const lockUntil = Number(v.lockUntil) || 0;
        // chặn giá trị khóa bất thường (> 1 phút tới) do sửa tay localStorage
        out[k] = { fails, lockUntil: Math.min(lockUntil, Date.now() + 60000) };
      });
    }
    return out;
  } catch { return {}; }
})();
export function setPwRateLimitBuckets(v) { return (pwRateLimitBuckets = v); }

// ---------- Phiếu NV: việc làm sau khi in / khi đóng (V18.4: thay window.__staffSlipAfterPrint / __staffSlipOnClose) ----------
export let staffSlipAfterPrint = null;
export function setStaffSlipAfterPrint(v) { return (staffSlipAfterPrint = typeof v === "function" ? v : null); }
export let staffSlipOnClose = null;
export function setStaffSlipOnClose(v) { return (staffSlipOnClose = typeof v === "function" ? v : null); }
