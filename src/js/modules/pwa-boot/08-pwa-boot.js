import { isHniRunningAsApp, isPublicWebHost } from "../core/web-host.js";
import { detachCloudListeners } from "../cloud-sync/06-remote-apply.js";
import { cancelScheduledCloudPush } from "../cloud-sync/11-cancel-scheduled-cloud-push.js";
import { swallow } from "../core/diag.js";
import { setHtml } from "../core/safe-html.js";
import { emitSignal } from "../core/signals.js";
import { uiAlert } from "../core/ui-dialogs.js";
import { showQuickToast } from "../core/ui-toast.js";
import { CLOUD_CLIENT_ID } from "../pure/app-keys.js";
import { fbDb } from "../state/cloud-sync.js";
import { cloudUser } from "../state/session.js";
import { hniDeferredInstallPrompt, otherTabActive, setHniDeferredInstallPrompt, setOtherTabActive, setSingleTabChannel } from "../state/pwa-boot.js";

// ==================== BẢN WEB CÀI ĐƯỢC NHƯ APP (PWA) ====================

export function registerWebServiceWorkerIfAny() {
  try {
    if (!isPublicWebHost() || !("serviceWorker" in navigator)) return;
    navigator.serviceWorker.register("sw.js", { updateViaCache: "none" })
      .then(reg => { try { reg.update(); } catch (e) { swallow(e, "08-pwa-boot:56"); } })
      .catch(() => {});
  } catch (e) { swallow(e, "08-pwa-boot:58"); }
}

export function hniDeviceKind() {
  const ua = navigator.userAgent || "";
  const isIOS = /iPad|iPhone|iPod/.test(ua) || (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);
  if (isIOS) return "ios";
  if (/Android/i.test(ua)) return "android";
  return "pc";
}

export function refreshHniInstallMenuItem() {
  const item = document.getElementById("ddItemInstallApp");
  if (!item) return;
  const show = isPublicWebHost() && !isHniRunningAsApp();
  item.style.display = show ? "flex" : "none";
  const sub = document.getElementById("lblDdInstallSub");
  if (sub && show) {
    const kind = hniDeviceKind();
    sub.textContent = hniDeferredInstallPrompt
      ? "Bấm để cài • mở như ứng dụng riêng, dùng chung dữ liệu Cloud với web"
      : (kind === "ios" ? "iPhone/iPad: xem cách thêm vào Màn hình chính (Safari)" : "Xem cách cài từ menu trình duyệt");
  }
}

export function initHniInstallApp() {
  window.addEventListener("beforeinstallprompt", e => {
    e.preventDefault();
    setHniDeferredInstallPrompt(e);
    refreshHniInstallMenuItem();
  });
  window.addEventListener("appinstalled", () => {
    setHniDeferredInstallPrompt(null);
    refreshHniInstallMenuItem();
    showQuickToast("✅ Đã cài app Chốt Tiền — mở bằng biểu tượng trên màn hình / menu Start.");
  });
  refreshHniInstallMenuItem();
}

export async function installHniApp() {
  if (hniDeferredInstallPrompt) {
    const ev = hniDeferredInstallPrompt;
    setHniDeferredInstallPrompt(null);
    try {
      await ev.prompt();
      const choice = await ev.userChoice;
      if (choice && choice.outcome === "accepted") showQuickToast("⏳ Đang cài app Chốt Tiền...");
    } catch (e) { swallow(e, "08-pwa-boot:372"); }
    refreshHniInstallMenuItem();
    return;
  }
  const kind = hniDeviceKind();
  if (kind === "ios") {
    uiAlert("Cài app trên iPhone / iPad:\n\n1. Mở trang này bằng SAFARI (không dùng Zalo / Chrome).\n2. Bấm nút Chia sẻ (ô vuông có mũi tên ↑).\n3. Chọn \"Thêm vào MH chính\" → bấm \"Thêm\".\n4. Mở app bằng biểu tượng Chốt Tiền HNI23 trên màn hình chính, đăng nhập Cloud 1 lần.");
  } else if (kind === "android") {
    uiAlert("Cài app trên Android:\n\n1. Mở trang này bằng CHROME.\n2. Bấm dấu 3 chấm ⋮ góc trên bên phải.\n3. Chọn \"Thêm vào màn hình chính\" (hoặc \"Cài đặt ứng dụng\") → \"Cài đặt\".\n4. Mở app bằng biểu tượng Chốt Tiền trên màn hình chính.");
  } else {
    uiAlert("Cài app trên máy tính (Chrome / Edge):\n\n• Chrome: bấm biểu tượng Cài đặt (màn hình có mũi tên ↓) ở cuối thanh địa chỉ → \"Cài đặt\".\n  Hoặc dấu 3 chấm ⋮ → \"Truyền, lưu và chia sẻ\" → \"Cài đặt trang dưới dạng ứng dụng\".\n• Edge: dấu 3 chấm … → \"Ứng dụng\" → \"Cài đặt trang web này dưới dạng ứng dụng\".\n\nNếu không thấy mục cài: tải lại trang (Ctrl + F5) rồi thử lại.");
  }
}

// Mạng có lại: cập nhật trạng thái Cloud và đẩy số chưa gửi — gọi từ modules/boot/boot.js lúc nạp trang.
export function installOnlineListener() {
  window.addEventListener("online", () => {
    emitSignal("cloudStatus");
    if (fbDb && cloudUser) emitSignal("cloudPushNow", true);
  });
}
// Mất mạng: cập nhật trạng thái Cloud — gọi từ modules/boot/boot.js lúc nạp trang.
export function installOfflineListener() {
  window.addEventListener("offline", () => {
    emitSignal("cloudStatus");
  });
}

// INIT
// ===== CHỈ 1 TAB ĐƯỢC SỬA TRÊN MỖI TRÌNH DUYỆT =====
// Trước đây mở app ở 2 tab: tab này lưu thì tab kia bị thay toàn bộ dữ liệu -> số vừa sửa (lúc mất mạng) có thể mất,
// 2 tab cùng đẩy Cloud với chung mốc đồng bộ. Nay tab mở sau (hoặc tab bấm "Dùng tab này") được sửa; các tab khác khóa lại chỉ xem.
// Một tab ghi dữ liệu (BroadcastChannel) — gọi từ modules/boot/boot.js lúc nạp trang.
export function installSingleWriterTabGuard() {
  (function () {
    if (typeof window === "undefined" || typeof BroadcastChannel === "undefined" || typeof document === "undefined") return;
    let ch;
    try { ch = new BroadcastChannel("hni23_single_writer_tab"); } catch { return; }
    const myId = (typeof CLOUD_CLIENT_ID === "string" && CLOUD_CLIENT_ID) || ("tab_" + Date.now().toString(36) + Math.random().toString(36).slice(2, 6));
    function showOverlay() {
      let el = document.getElementById("otherTabOverlay");
      if (!el) {
        el = document.createElement("div");
        el.id = "otherTabOverlay";
        el.setAttribute("role", "alertdialog");
        el.style.cssText = "position:fixed;inset:0;z-index:2147483000;background:rgba(15,23,42,.72);display:flex;align-items:center;justify-content:center;padding:16px;";
        setHtml(el, '<div class="u-b-fff_br-12px_mw-420px_p-e1d0">'
          + '<div class="u-fs-34px">🗂️</div><strong>Ứng dụng đang mở ở tab khác</strong>'
          + '<p class="u-m-8px-0-14px_c-475569">Để không ghi đè số liệu của nhau, mỗi trình duyệt chỉ sửa ở 1 tab. Tab này tạm khóa, mọi thay đổi ở đây sẽ không được lưu.</p>'
          + '<button type="button" class="btn-blue u-mh-44px_w-100pct" id="otherTabTakeOverBtn">Dùng tab này (tải lại)</button></div>');
        document.body.appendChild(el);
        const btn = document.getElementById("otherTabTakeOverBtn");
        if (btn) btn.addEventListener("click", function () { try { location.reload(); } catch (e) { swallow(e, "08-pwa-boot:424"); } });
      }
      el.style.display = "flex";
    }
    function lockThisTab() {
      if (otherTabActive) return;
      setOtherTabActive(true);
      try { cancelScheduledCloudPush(); } catch (e) { swallow(e, "08-pwa-boot:431"); }
      try { detachCloudListeners(); } catch (e) { swallow(e, "08-pwa-boot:432"); }
      if (document.body) showOverlay(); else document.addEventListener("DOMContentLoaded", showOverlay);
    }
    ch.onmessage = function (e) {
      const d = e && e.data;
      if (d && d.type === "claim" && d.id !== myId) lockThisTab();
    };
    // Trước khi nhường, tab cũ đã lưu xong mọi thay đổi vào máy (lưu ngay khi sửa) -> tab mới đọc được bản mới nhất.
    try { ch.postMessage({ type: "claim", id: myId }); } catch (e) { swallow(e, "08-pwa-boot:440"); }
    setSingleTabChannel(ch);
  })();
}
