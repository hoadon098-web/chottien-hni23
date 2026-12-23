import { swallow } from "./diag.js";
// V24.3: app đang chạy ở đâu — trang web công khai hay máy trong cửa hàng, trình duyệt hay app đã cài.

export function isPublicWebHost() {
  const proto = String(location.protocol || "").toLowerCase();
  const host = String(location.hostname || "").toLowerCase();
  if (proto !== "http:" && proto !== "https:") return false;
  if (!host || host === "localhost" || host === "127.0.0.1" || host === "[::1]" || host.endsWith(".local")) return false;
  return true;
}

export function isHniRunningAsApp() {
  try {
    if (window.matchMedia && (window.matchMedia("(display-mode: standalone)").matches
      || window.matchMedia("(display-mode: window-controls-overlay)").matches
      || window.matchMedia("(display-mode: minimal-ui)").matches)) return true;
  } catch (e) { swallow(e, "08-pwa-boot:324"); }
  return window.navigator.standalone === true;
}
