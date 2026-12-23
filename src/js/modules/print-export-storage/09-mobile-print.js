// @chunk export
import { uiAlert, uiConfirm } from "../core/ui-dialogs.js";
import { hniPrintViaPdf, snapshotPrintPage } from "./10-print-pdf.js";
import { swallow } from "../core/diag.js";

// ==================== NÚT IN TRÊN ĐIỆN THOẠI ====================
// window.print() bị trình duyệt bỏ qua KHÔNG báo lỗi khi:
//   • mở link trong trình duyệt nhúng của Zalo / Facebook / Messenger… (Android WebView, iOS WKWebView),
//   • iPhone/iPad mở app đã "Thêm vào MH chính" (chế độ toàn màn hình của Safari).
// Khi đó bấm In "không có gì xảy ra". hniRequestPrint() vẫn gọi in như cũ, nhưng trên điện thoại nếu hộp thoại in
// không mở ra thì hiện hướng dẫn + nút mở trang bằng Chrome / Safari (2 trình duyệt này in được bình thường).
// V19.1: app đã cài trên iPhone và trình duyệt nhúng in thẳng bằng PDF + bảng Chia sẻ (10-print-pdf.js), không phải mở trình duyệt.

export function hniPrintEnv() {
  const ua = navigator.userAgent || "";
  const isIOS = /iPad|iPhone|iPod/.test(ua) || (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);
  const isAndroid = /Android/i.test(ua);
  const inAppName = /Zalo/i.test(ua) ? "Zalo"
    : (/FBAN|FBAV|FB_IAB|FBIOS|Messenger/i.test(ua) ? "Facebook / Messenger"
      : (/Instagram|TikTok|Line\/|MicroMessenger|CocCoc.*wv/i.test(ua) ? "ứng dụng đang mở link" : ""));
  const isAndroidWebView = isAndroid && /;\s*wv\)/.test(ua);
  const iosStandalone = isIOS && window.navigator.standalone === true;
  return {
    isIOS,
    isAndroid,
    isMobile: isIOS || isAndroid,
    inAppName: inAppName || (isAndroidWebView ? "ứng dụng đang mở link" : ""),
    iosStandalone
  };
}

/** @param {{ isIOS: boolean; isAndroid: boolean; isMobile: boolean; inAppName: string; iosStandalone: boolean }} env */
export function hniOpenInSystemBrowserUrl(env) {
  const href = String(location.href || "").split("#")[0];
  if (!/^https?:\/\//i.test(href)) return "";
  if (env.isAndroid) {
    // intent:// mở đúng trang này bằng Chrome (máy không có Chrome thì Android tự hỏi trình duyệt khác).
    const scheme = href.startsWith("https") ? "https" : "http";
    return "intent://" + href.replace(/^https?:\/\//i, "") + "#Intent;scheme=" + scheme + ";package=com.android.chrome;S.browser_fallback_url=" + encodeURIComponent(href) + ";end";
  }
  if (env.isIOS) return href.replace(/^http(s?):\/\//i, "x-safari-http$1://"); // iOS 17+: mở thẳng Safari
  return "";
}

/**
 * @param {{ isIOS: boolean; isAndroid: boolean; isMobile: boolean; inAppName: string; iosStandalone: boolean }} env
 * @param {{ setup: { w: number; h: number; margin: number }; css: string; htmlClass: string; bodyClass: string; bodyHtml: string } | null} snap
 */
export function hniShowMobilePrintHelp(env, snap) {
  if (snap) {
    // V19.1: đã chụp sẵn bản in -> mời in bằng PDF ngay trong app
    uiConfirm("⚠ Hộp thoại in chưa mở được trên trình duyệt này.\nApp sẽ tạo file PDF để bạn bấm In (AirPrint) hoặc gửi Zalo / lưu Tệp.",
      { okLabel: "Tạo PDF để in", cancelLabel: "Đóng" }).then(go => { if (go) hniPrintViaPdf(snap); });
    return;
  }
  const where = env.inAppName
    ? `Bạn đang mở web bên trong ${env.inAppName} — trình duyệt nhúng này không cho in.`
    : (env.iosStandalone
      ? "Trên iPhone/iPad, app đã thêm vào Màn hình chính không mở được hộp thoại in."
      : "Trình duyệt đang dùng không mở được hộp thoại in.");
  const browser = env.isIOS ? "Safari" : "Chrome";
  const howTo = env.isIOS
    ? "Cách in: mở trang bằng Safari → đăng nhập → bấm In lại (hoặc nút Chia sẻ ⬆ → In)."
    : "Cách in: mở trang bằng Chrome → đăng nhập → bấm In lại (hoặc menu ⋮ → Chia sẻ → In).";
  const url = hniOpenInSystemBrowserUrl(env);
  const msg = `⚠ Hộp thoại in chưa mở được.\n${where}\n\n${howTo}`;
  if (!url) { uiAlert(msg); return; }
  uiConfirm(msg, { okLabel: `Mở bằng ${browser}`, cancelLabel: "Đóng" }).then(go => {
    if (!go) return;
    try { location.href = url; } catch (e) { console.error(e); }
  });
}

// Gọi thay cho window.print() ở mọi nút In.
export function hniRequestPrint() {
  const env = hniPrintEnv();
  // V19.1: app đã cài trên iPhone / trình duyệt nhúng chắc chắn không in được -> in bằng PDF + bảng Chia sẻ
  if (env.iosStandalone || env.inAppName) { hniPrintViaPdf(); return; }
  // Điện thoại: chụp sẵn bản in để nếu hộp thoại in không mở thì vẫn tạo PDF đúng nội dung
  let snap = null;
  if (env.isMobile) { try { snap = snapshotPrintPage(); } catch (e) { console.error(e); } }
  let opened = false;
  const mark = () => { opened = true; };
  const onVis = () => { if (document.visibilityState === "hidden") opened = true; };
  let mql = null;
  /** @param {{ matches?: boolean }} [e] */
  const onMql = (e) => { if (e && e.matches) opened = true; };
  window.addEventListener("beforeprint", mark);
  window.addEventListener("afterprint", mark);
  window.addEventListener("blur", mark);
  document.addEventListener("visibilitychange", onVis);
  try {
    mql = window.matchMedia ? window.matchMedia("print") : null;
    if (mql && mql.addEventListener) mql.addEventListener("change", onMql);
  } catch (e) { mql = null; }
  const cleanup = () => {
    window.removeEventListener("beforeprint", mark);
    window.removeEventListener("afterprint", mark);
    window.removeEventListener("blur", mark);
    document.removeEventListener("visibilitychange", onVis);
    try { if (mql && mql.removeEventListener) mql.removeEventListener("change", onMql); } catch (e) { swallow(e, "09-mobile-print:93"); }
  };
  let failed = false;
  try {
    if (typeof window.print === "function") window.print();
    else failed = true;
  } catch (e) {
    console.error(e);
    failed = true;
  }
  // Máy tính: window.print() chặn luồng tới khi đóng hộp thoại in, không cần kiểm tra thêm.
  if (!env.isMobile && !failed) { cleanup(); return; }
  setTimeout(() => {
    cleanup();
    if (opened && !failed) return;
    // Không mở được hộp thoại in: gỡ trạng thái "đang in" để màn hình không kẹt giao diện in.
    document.body.classList.remove("printing-handover", "printing-staff-slip");
    hniShowMobilePrintHelp(env, snap);
  }, 1800);
}
