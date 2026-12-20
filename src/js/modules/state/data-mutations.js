// Kho trạng thái của nhóm 04-data-mutations.js (ô đang nhập, hoãn vẽ lại).
// Mỗi biến chỉ đổi được qua hàm set... đi kèm (module khác không gán được biến export).
// Module khác import để đọc; muốn đổi thì gọi hàm set... tương ứng (gán thẳng biến import là lỗi của ngôn ngữ).

export let preLockGuardState = { dayNum: 0, inspectOnly: false };
/**
 * @param {any} v
 */
export function setPreLockGuardState(v) { return (preLockGuardState = v); }

/** @type {string | null} */
export let pendingFocusFid = null;
/**
 * @param {string | null} v
 */
export function setPendingFocusFid(v) { return (pendingFocusFid = v); }

export let deferRenderForBtn = false;
/**
 * @param {boolean} v
 */
export function setDeferRenderForBtn(v) { return (deferRenderForBtn = v); }

export let activeClearDataTab = "staff";
/**
 * @param {string} v
 */
export function setActiveClearDataTab(v) { return (activeClearDataTab = v); }
