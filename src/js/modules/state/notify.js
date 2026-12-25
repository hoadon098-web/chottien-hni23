// Kho trạng thái của nhóm notify/ (tin báo Telegram / Zalo qua Gateway). Quy ước: xem src/js/README.md.

export let gwSecretsLoadedKey = "";

/**
 * @param {typeof gwSecretsLoadedKey} v
 */
export function setGwSecretsLoadedKey(v) { return (gwSecretsLoadedKey = v); }

// Đang đọc notifySecrets (cùng loadKey thì dùng chung lượt đọc) và lần thử gần nhất.
/** @type {{ key: string, at: number, run: Promise<boolean> | null }} */
export let gwSecretsLoad = { key: "", at: 0, run: null };

/**
 * @param {typeof gwSecretsLoad} v
 */
export function setGwSecretsLoad(v) { return (gwSecretsLoad = v); }

// Các ô cài đặt thông báo Admin đã sửa mà chưa bấm Lưu: vẽ lại không được đè lên.
/** @type {Set<string>} */
export let gwDirtyFields = new Set();

/**
 * @param {typeof gwDirtyFields} v
 */
export function setGwDirtyFields(v) { return (gwDirtyFields = v); }

/** @type {FbReference | null} */
export let gwNotifyQueueRef = null;

/**
 * @param {typeof gwNotifyQueueRef} v
 */
export function setGwNotifyQueueRef(v) { return (gwNotifyQueueRef = v); }

export let gwNotifyQueueStoreId = "";

/**
 * @param {typeof gwNotifyQueueStoreId} v
 */
export function setGwNotifyQueueStoreId(v) { return (gwNotifyQueueStoreId = v); }

export let gwProcessedQueueKeys = new Set();

/**
 * @param {typeof gwProcessedQueueKeys} v
 */
export function setGwProcessedQueueKeys(v) { return (gwProcessedQueueKeys = v); }

// V26.3: các ngày cũ có số khác file trên Google Drive (đang hiện ở dải nhắc), hẹn giờ kiểm và cờ đang ghi (notify/09e-drive-day-update.js).
/** @type {string[]} */
export let driveDayStale = [];

/**
 * @param {typeof driveDayStale} v
 */
export function setDriveDayStale(v) { return (driveDayStale = v); }

/** @type {ReturnType<typeof setTimeout> | null} */
export let driveDayTimer = null;

/**
 * @param {typeof driveDayTimer} v
 */
export function setDriveDayTimer(v) { return (driveDayTimer = v); }

export let driveDayBusy = false;

/**
 * @param {typeof driveDayBusy} v
 */
export function setDriveDayBusy(v) { return (driveDayBusy = v); }
