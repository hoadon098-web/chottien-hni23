// V24.4: lời báo lỗi đăng nhập Firebase bằng tiếng Việt. Module thuần.

/**
 * @param {FbError | null | undefined} err
 */
export function formatFirebaseAuthErrorVN(err) {
  const code = err && err.code ? String(err.code) : "";
  const rawMsg = err && err.message ? String(err.message) : String(err || "");
  if (code === "auth/invalid-credential" || code === "auth/wrong-password" || code === "auth/user-not-found" || code === "auth/invalid-login-credentials") {
    return "Sai Tên đăng nhập / Email hoặc Mật khẩu! (Lưu ý: đây là tài khoản tạo trong Firebase Authentication → Users, khác với mật khẩu mở file Welcome — bấm biểu tượng 👁️ để kiểm tra gõ dấu tiếng Việt/Caps Lock).";
  }
  if (code === "auth/invalid-email") {
    return "Định dạng Email chưa hợp lệ (ví dụ: ten@gmail.com).";
  }
  if (code === "auth/user-disabled") {
    return "Tài khoản này đang bị tạm khóa trên Firebase Authentication.";
  }
  if (code === "auth/too-many-requests") {
    return "Bạn đã nhập sai quá nhiều lần. Vui lòng đợi vài phút rồi thử lại.";
  }
  if (code === "auth/network-request-failed") {
    return "Lỗi kết nối mạng tới máy chủ Firebase. Kiểm tra Internet rồi thử lại.";
  }
  if (code === "auth/operation-not-allowed") {
    return "Chưa bật phương thức đăng nhập Email/Password trên Firebase Console → Authentication → Sign-in method.";
  }
  if (code === "auth/api-key-not-valid.-please-pass-a-valid-api-key." || code === "auth/invalid-api-key") {
    return "Mã apiKey trong cấu hình Firebase chưa đúng. Hãy kiểm tra lại firebaseConfig.";
  }
  return code ? `${rawMsg} (${code})` : rawMsg;
}
