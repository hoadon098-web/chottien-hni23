// Kho trạng thái của nhóm 04-data-mutations.js (ô đang nhập, hoãn vẽ lại).
// Mỗi biến chỉ đổi được qua hàm set... đi kèm (module khác không gán được biến export).
// Module khác import để đọc; muốn đổi thì gọi hàm set... tương ứng (gán thẳng biến import là lỗi của ngôn ngữ).

/** @type {{ dayNum: number; inspectOnly: boolean; targetMk?: string }} */
export let preLockGuardState = { dayNum: 0, inspectOnly: false };
/**
 * @param {typeof preLockGuardState} v
 */
export function setPreLockGuardState(v) { return (preLockGuardState = v); }

/** @type {string | null} */
export let pendingFocusFid = null;
/**
 * @param {typeof pendingFocusFid} v
 */
export function setPendingFocusFid(v) { return (pendingFocusFid = v); }

export let deferRenderForBtn = false;
/**
 * @param {typeof deferRenderForBtn} v
 */
export function setDeferRenderForBtn(v) { return (deferRenderForBtn = v); }

export let activeClearDataTab = "staff";
/**
 * @param {typeof activeClearDataTab} v
 */
export function setActiveClearDataTab(v) { return (activeClearDataTab = v); }
