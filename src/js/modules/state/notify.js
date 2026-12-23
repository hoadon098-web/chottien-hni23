// Kho trạng thái của nhóm notify/ (tin báo Telegram / Zalo qua Gateway). Quy ước: xem src/js/README.md.

export let gwSecretsLoadedKey = "";

/**
 * @param {typeof gwSecretsLoadedKey} v
 */
export function setGwSecretsLoadedKey(v) { return (gwSecretsLoadedKey = v); }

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
