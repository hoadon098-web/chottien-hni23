// Kho trạng thái của nhóm 06-print-export-storage/ (in, xuất, mật khẩu, đồng bộ thư mục, tự cập nhật).
// Mỗi biến chỉ đổi được qua hàm set... đi kèm (module khác không gán được biến export).
// Module khác import để đọc; muốn đổi thì gọi hàm set... tương ứng (gán thẳng biến import là lỗi của ngôn ngữ).
import { PW_RATE_LIMIT_KEY } from "../pure/app-keys.js";
import { lsGet } from "../core/diag.js";

/** @type {any} */
export let activeStaffSlipCtx = null; // { dayNum, staffIdx }
/**
 * @param {any} v
 */
export function setActiveStaffSlipCtx(v) { return (activeStaffSlipCtx = v); }

export let activeHandoverDay = 1;
/**
 * @param {number} v
 */
export function setActiveHandoverDay(v) { return (activeHandoverDay = v); }

export let activeHandoverShiftMode = "all"; // 'ca1' | 'ca2' | 'all'
/**
 * @param {string} v
 */
export function setActiveHandoverShiftMode(v) { return (activeHandoverShiftMode = v); }


export let monthBackupBannerTarget = "";
/**
 * @param {string} v
 */
export function setMonthBackupBannerTarget(v) { return (monthBackupBannerTarget = v); }

export let autoPruneBootDone = false;
/**
 * @param {boolean} v
 */
export function setAutoPruneBootDone(v) { return (autoPruneBootDone = v); }

export let resetMonthMode = "staff";
/**
 * @param {string} v
 */
export function setResetMonthMode(v) { return (resetMonthMode = v); }

/** @type {number | null} */
export let idleTimer = null;
/**
 * @param {number | null} v
 */
export function setIdleTimer(v) { return (idleTimer = v); }

/** @type {any} */
export let cachedAuthConfig;
/**
 * @param {any} v
 */
export function setCachedAuthConfig(v) { return (cachedAuthConfig = v); }

export let isUnlockingAnim = false;
/**
 * @param {boolean} v
 */
export function setIsUnlockingAnim(v) { return (isUnlockingAnim = v); }

export let lastIdleResetTs = 0;
/**
 * @param {number} v
 */
export function setLastIdleResetTs(v) { return (lastIdleResetTs = v); }

export let staffConfigUnlocked = false;
/**
 * @param {boolean} v
 */
export function setStaffConfigUnlocked(v) { return (staffConfigUnlocked = v); }

/** @type {any} */
export let syncedDirHandle = null;
/**
 * @param {any} v
 */
export function setSyncedDirHandle(v) { return (syncedDirHandle = v); }

/** @type {any} */
export let syncedFileHandle = null;
/**
 * @param {any} v
 */
export function setSyncedFileHandle(v) { return (syncedFileHandle = v); }

/** @type {any} */
export let pendingDirHandle = null;
/**
 * @param {any} v
 */
export function setPendingDirHandle(v) { return (pendingDirHandle = v); }

/** @type {any} */
export let pendingFileHandle = null;
/**
 * @param {any} v
 */
export function setPendingFileHandle(v) { return (pendingFileHandle = v); }

export let localServerActive = false;
/**
 * @param {boolean} v
 */
export function setLocalServerActive(v) { return (localServerActive = v); }

/** @type {number | null} */
export let folderSyncTimer = null;
/**
 * @param {number | null} v
 */
export function setFolderSyncTimer(v) { return (folderSyncTimer = v); }

/** @type {number | null} */
export let autoUpdateTimer = null;
/**
 * @param {number | null} v
 */
export function setAutoUpdateTimer(v) { return (autoUpdateTimer = v); }

export let autoUpdateBusy = false;
/**
 * @param {boolean} v
 */
export function setAutoUpdateBusy(v) { return (autoUpdateBusy = v); }

// Bản mới mà trình duyệt đã tải lại 2 lần vẫn chưa nhận: không tự tải lại nữa, chỉ hiện nút "Tải lại để cập nhật".
export let autoUpdateBlockedVer = "";
/**
 * @param {string} v
 */
export function setAutoUpdateBlockedVer(v) { return (autoUpdateBlockedVer = v); }

// đang mở hộp thoại xác nhận / màn hình xem trước (nạp báo cáo, nhận tiền...) thì hoãn tự cập nhật,
// tránh tải lại trang cắt ngang thao tác. Chờ tối đa 10 phút rồi mới cập nhật dù vẫn còn hộp thoại.
export let autoUpdateModalWaitSince = 0;
/**
 * @param {number} v
 */
export function setAutoUpdateModalWaitSince(v) { return (autoUpdateModalWaitSince = v); }

export let lastFolderStatusText = "";
/**
 * @param {string} v
 */
export function setLastFolderStatusText(v) { return (lastFolderStatusText = v); }

// tháng đã sao lưu chưa — xét cả nhật ký trên máy lẫn cờ trong dữ liệu tháng (đồng bộ Cloud)
export let monthBackupMigrated = new Set();
/**
 * @param {Set<any>} v
 */
export function setMonthBackupMigrated(v) { return (monthBackupMigrated = v); }

// Tháng chưa nạp về máy: đọc cờ trong meta trên Cloud (1 lần mỗi phiên, rất nhẹ)
export let monthBackupCloudChecked = new Set();
/**
 * @param {Set<any>} v
 */
export function setMonthBackupCloudChecked(v) { return (monthBackupCloudChecked = v); }

export let pwRateLimitBuckets = (() => {
  try {
    const o = JSON.parse(lsGet(PW_RATE_LIMIT_KEY) || "{}");
    /** @type {Record<string, any>} */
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
/**
 * @param {any} v
 */
export function setPwRateLimitBuckets(v) { return (pwRateLimitBuckets = v); }

// ---------- Phiếu NV: việc làm sau khi in / khi đóng (V18.4: thay window.__staffSlipAfterPrint / __staffSlipOnClose) ----------
/** @type {any} */
export let staffSlipAfterPrint = null;
/**
 * @param {Function | null} v
 */
export function setStaffSlipAfterPrint(v) { return (staffSlipAfterPrint = typeof v === "function" ? v : null); }
/** @type {any} */
export let staffSlipOnClose = null;
/**
 * @param {Function | null} v
 */
export function setStaffSlipOnClose(v) { return (staffSlipOnClose = typeof v === "function" ? v : null); }
