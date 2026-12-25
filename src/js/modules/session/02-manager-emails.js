// V24.3: khóa tên đăng nhập đang chờ đổi mật khẩu.


// ==================== KHÓA TẠM / ĐĂNG XUẤT TỪ XA / MÃ TẠM ====================
export const PENDING_ALIAS_KEY_STORAGE = "hni23_pending_alias_key_v1";
export function readPendingAliasKeyMap() {
  try {
    if (typeof sessionStorage === "undefined") return {};
    const parsed = JSON.parse(sessionStorage.getItem(PENDING_ALIAS_KEY_STORAGE) || "{}");
    return (parsed && typeof parsed === "object" && !Array.isArray(parsed)) ? parsed : {};
  } catch { return {}; }
}
