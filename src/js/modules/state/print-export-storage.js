// Kho trạng thái của nhóm print-export-storage/ (in, xuất, sao lưu tháng). Mật khẩu: state/app-lock.js; file trên máy: state/device-files.js.
// Mỗi biến chỉ đổi được qua hàm set... đi kèm (module khác không gán được biến export).
// Module khác import để đọc; muốn đổi thì gọi hàm set... tương ứng (gán thẳng biến import là lỗi của ngôn ngữ).

/** @type {{ dayNum: number, staffIdx: number, mustPick?: boolean } | null} */
export let activeStaffSlipCtx = null; // { dayNum, staffIdx, mustPick }
/**
 * @param {typeof activeStaffSlipCtx} v
 */
export function setActiveStaffSlipCtx(v) { return (activeStaffSlipCtx = v); }

export let activeHandoverDay = 1;
/**
 * @param {typeof activeHandoverDay} v
 */
export function setActiveHandoverDay(v) { return (activeHandoverDay = v); }

export let activeHandoverShiftMode = "all"; // 'ca1' | 'ca2' | 'all'
/**
 * @param {typeof activeHandoverShiftMode} v
 */
export function setActiveHandoverShiftMode(v) { return (activeHandoverShiftMode = v); }


export let monthBackupBannerTarget = "";
/**
 * @param {typeof monthBackupBannerTarget} v
 */
export function setMonthBackupBannerTarget(v) { return (monthBackupBannerTarget = v); }

export let autoPruneBootDone = false;
/**
 * @param {typeof autoPruneBootDone} v
 */
export function setAutoPruneBootDone(v) { return (autoPruneBootDone = v); }

export let resetMonthMode = "staff";
/**
 * @param {typeof resetMonthMode} v
 */
export function setResetMonthMode(v) { return (resetMonthMode = v); }

















// tháng đã sao lưu chưa — xét cả nhật ký trên máy lẫn cờ trong dữ liệu tháng (đồng bộ Cloud)
export let monthBackupMigrated = new Set();
/**
 * @param {typeof monthBackupMigrated} v
 */
export function setMonthBackupMigrated(v) { return (monthBackupMigrated = v); }

// Tháng chưa nạp về máy: đọc cờ trong meta trên Cloud (1 lần mỗi phiên, rất nhẹ)
export let monthBackupCloudChecked = new Set();
/**
 * @param {typeof monthBackupCloudChecked} v
 */
export function setMonthBackupCloudChecked(v) { return (monthBackupCloudChecked = v); }


// ---------- Phiếu NV: việc làm sau khi in / khi đóng (V18.4: thay window.__staffSlipAfterPrint / __staffSlipOnClose) ----------
/** @type {(() => void) | null} */
export let staffSlipAfterPrint = null;
/**
 * @param {(() => void) | null} v
 */
export function setStaffSlipAfterPrint(v) { return (staffSlipAfterPrint = typeof v === "function" ? v : null); }
/** @type {(() => void) | null} */
export let staffSlipOnClose = null;
/**
 * @param {(() => void) | null} v
 */
export function setStaffSlipOnClose(v) { return (staffSlipOnClose = typeof v === "function" ? v : null); }
