// V22.3: điểm DUY NHẤT module đọc tên của app nằm ngoài khối module trên window (luật I của architecture.mjs):
//   - window.firebase: Firebase compat SDK do script gstatic gắn (nạp lười trong cloud-sync/02-firebase-sdk-session.js).
//   - Cờ đổi cửa hàng do src/js/00-store-switch-guard.js đặt TRƯỚC khi khối module chạy.
//   - window.gapi: Firebase Auth tìm tên này khi khởi động (V22.5, xem skipFirebaseAuthPopupFrame).
//   - window.__hni23NoAutoLock: E2E tắt tự khóa sổ 23h (đặt từ add_init_script).
// Module khác import các hàm dưới đây thay vì chạm thẳng window.<tên>, nên kiểu của các tên này khai một chỗ.

/** Firebase compat SDK (undefined khi chưa nạp). @returns {FbNamespace | undefined} */
export function firebaseSdk() {
  return typeof window !== "undefined" ? window.firebase : undefined;
}

/** V23.5: SDK khi đã chắc nạp xong; chưa nạp thì ném lỗi rõ nghĩa. @returns {FbNamespace} */
export function needSdk() {
  const sdk = firebaseSdk();
  if (!sdk) throw new Error("Chưa nạp được thư viện Firebase");
  return sdk;
}

/**
 * V22.5: trên điện thoại / Safari, Firebase Auth luôn mở sẵn khung của Google (apis.google.com) cho kiểu đăng nhập bằng
 * cửa sổ popup rồi MỚI báo trạng thái đăng nhập. App chỉ dùng tên + mật khẩu nên báo "không có" ngay để khỏi chờ.
 * Gọi trước khi tạo fbApp.auth().
 */
export function skipFirebaseAuthPopupFrame() {
  if (typeof window === "undefined" || window.gapi) return;
  window.gapi = { load: (_name, opts) => { if (opts && typeof opts.ontimeout === "function") opts.ontimeout(); } };
}

/** Đang chuyển cửa hàng: tuyệt đối không gửi Cloud. */
export function isStoreSwitching() {
  return typeof window !== "undefined" && !!window.__hni23StoreSwitching;
}

/** Máy còn kẹt số liệu cửa hàng khác: không gửi Cloud. */
export function isCloudBlockedByStoreSwitch() {
  return typeof window !== "undefined" && !!window.__hni23BlockCloud;
}

/** Kết quả lần chuyển cửa hàng vừa rồi (null nếu không chuyển). */
export function getStoreSwitchResult() {
  return (typeof window !== "undefined" && window.__hni23StoreSwitched) || null;
}

/** Lỗi khi chuyển cửa hàng (chuỗi rỗng nếu không lỗi). */
export function getStoreSwitchError() {
  return (typeof window !== "undefined" && window.__hni23StoreSwitchError) || "";
}

/** E2E tắt tự khóa sổ 23h. */
export function isAutoLockDisabledForTest() {
  return typeof window !== "undefined" && !!window.__hni23NoAutoLock;
}
