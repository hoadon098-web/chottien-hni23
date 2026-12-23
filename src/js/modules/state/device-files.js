// Kho trạng thái của nhóm device-files/ (thư mục / file đồng bộ trên máy, tự cập nhật phiên bản). Quy ước: xem src/js/README.md.

/** @type {FileSystemDirectoryHandle | null} */
export let syncedDirHandle = null;

/**
 * @param {typeof syncedDirHandle} v
 */
export function setSyncedDirHandle(v) { return (syncedDirHandle = v); }

/** @type {FileSystemFileHandle | null} */
export let syncedFileHandle = null;

/**
 * @param {typeof syncedFileHandle} v
 */
export function setSyncedFileHandle(v) { return (syncedFileHandle = v); }

/** @type {FileSystemDirectoryHandle | null} */
export let pendingDirHandle = null;

/**
 * @param {typeof pendingDirHandle} v
 */
export function setPendingDirHandle(v) { return (pendingDirHandle = v); }

/** @type {FileSystemFileHandle | null} */
export let pendingFileHandle = null;

/**
 * @param {typeof pendingFileHandle} v
 */
export function setPendingFileHandle(v) { return (pendingFileHandle = v); }

export let localServerActive = false;

/**
 * @param {typeof localServerActive} v
 */
export function setLocalServerActive(v) { return (localServerActive = v); }

/** @type {number | null} */
export let folderSyncTimer = null;

/**
 * @param {typeof folderSyncTimer} v
 */
export function setFolderSyncTimer(v) { return (folderSyncTimer = v); }

/** @type {number | null} */
export let autoUpdateTimer = null;

/**
 * @param {typeof autoUpdateTimer} v
 */
export function setAutoUpdateTimer(v) { return (autoUpdateTimer = v); }

export let autoUpdateBusy = false;

/**
 * @param {typeof autoUpdateBusy} v
 */
export function setAutoUpdateBusy(v) { return (autoUpdateBusy = v); }

// Bản mới mà trình duyệt đã tải lại 2 lần vẫn chưa nhận: không tự tải lại nữa, chỉ hiện nút "Tải lại để cập nhật".
export let autoUpdateBlockedVer = "";

/**
 * @param {typeof autoUpdateBlockedVer} v
 */
export function setAutoUpdateBlockedVer(v) { return (autoUpdateBlockedVer = v); }

// đang mở hộp thoại xác nhận / màn hình xem trước (nạp báo cáo, nhận tiền...) thì hoãn tự cập nhật,
// tránh tải lại trang cắt ngang thao tác. Chờ tối đa 10 phút rồi mới cập nhật dù vẫn còn hộp thoại.
export let autoUpdateModalWaitSince = 0;

/**
 * @param {typeof autoUpdateModalWaitSince} v
 */
export function setAutoUpdateModalWaitSince(v) { return (autoUpdateModalWaitSince = v); }

export let lastFolderStatusText = "";

/**
 * @param {typeof lastFolderStatusText} v
 */
export function setLastFolderStatusText(v) { return (lastFolderStatusText = v); }
