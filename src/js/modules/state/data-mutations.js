// Kho trạng thái của nhóm 04-data-mutations.js (ô đang nhập, hoãn vẽ lại).
// Mỗi biến chỉ đổi được qua hàm set... đi kèm (module khác không gán được biến export).
// Module khác import để đọc; muốn đổi thì gọi hàm set... tương ứng (gán thẳng biến import là lỗi của ngôn ngữ).

export let preLockGuardState = { dayNum: 0, inspectOnly: false };
export function setPreLockGuardState(v) { return (preLockGuardState = v); }

export let pendingFocusFid = null;
export function setPendingFocusFid(v) { return (pendingFocusFid = v); }

export let deferRenderForBtn = false;
export function setDeferRenderForBtn(v) { return (deferRenderForBtn = v); }

export let activeClearDataTab = "staff";
export function setActiveClearDataTab(v) { return (activeClearDataTab = v); }
