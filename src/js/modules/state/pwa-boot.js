// Kho trạng thái của nhóm 08-pwa-boot.js (khởi động).
// Mỗi biến chỉ đổi được qua hàm set... đi kèm (module khác không gán được biến export).
// Module khác import để đọc; muốn đổi thì gọi hàm set... tương ứng (gán thẳng biến import là lỗi của ngôn ngữ).

// ---------- Mục "📲 Cài app lên máy này" ----------
/** @type {any} */
export let hniDeferredInstallPrompt = null;
/**
 * @param {typeof hniDeferredInstallPrompt} v
 */
export function setHniDeferredInstallPrompt(v) { return (hniDeferredInstallPrompt = v); }

// ---------- Chỉ dùng 1 tab mỗi trình duyệt (V18.4: thay window.__hni23OtherTabActive / __hni23SingleTabChannel) ----------
export let otherTabActive = false;
/**
 * @param {boolean} v
 */
export function setOtherTabActive(v) { return (otherTabActive = !!v); }
/** @type {BroadcastChannel | null} */
export let singleTabChannel = null; // giữ tham chiếu để kênh không bị thu hồi
/**
 * @param {typeof singleTabChannel} v
 */
export function setSingleTabChannel(v) { return (singleTabChannel = v); }
