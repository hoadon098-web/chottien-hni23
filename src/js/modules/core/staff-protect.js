// V24.4: cửa hàng có đặt mật khẩu riêng cho Nhân sự không.
import { lsGet } from "./diag.js";
import { STAFF_AUTH_STORAGE_KEY } from "../pure/app-keys.js";

export function getStaffAuthConfig() {
  try { return JSON.parse(lsGet(STAFF_AUTH_STORAGE_KEY) || "null"); }
  catch { return null; }
}

export function isStaffProtected() {
  const cfg = getStaffAuthConfig();
  return !!(cfg && cfg.hash);
}
