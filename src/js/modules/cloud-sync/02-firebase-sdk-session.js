import { getCustomDepositors } from "../core/03-depositors-mb-slip.js";
import { CLOUD_CFG_ENC_PREFIX, CLOUD_CFG_STORAGE_KEY, CLOUD_SHARED_MACHINE_KEY, FIREBASE_SDK_VER } from "../pure/app-keys.js";
import { cloudAuthPersistenceMode, cloudUser, fbAuth, fbSdkPromise, runtimeLoadedScripts, setCloudAuthPersistenceMode, setFbSdkPromise } from "../state/cloud-sync.js";
import { decodeCloudCfgFromStorage, saveCloudCfgToStorage } from "./01-cloud-config-core.js";
import { getManagerEmailsList } from "../undo-auth-admin/02-roles-login-session.js";
import { isPinnedPersonalStaffAccount } from "../undo-auth-admin/06-staff-code-unlock.js";
import { isReportRowsLocked } from "../undo-auth-admin/07-act-as-staff.js";
import { getAuthConfig } from "../print-export-storage/05-file-password.js";
import { getStaffAuthConfig } from "../print-export-storage/06-staff-password.js";
import { getGatewayPublicConfig } from "../undo-auth-admin/09-gateway-notify.js";
import { toroiApi } from "../core/toroi-bridge.js";

// Nạp Firebase SDK, cấu hình Cloud đã lưu, chế độ giữ phiên đăng nhập (máy chung / máy cá nhân), thông báo lỗi Auth,
// và dựng nội dung 2 nút bảo mật (security / securityPublic). (V16.1: phần gộp số đã chuyển sang lõi thuần, nay là src/js/modules/pure/sync-core.js)
export function getSavedCloudConfig() {
  try {
    const raw = localStorage.getItem(CLOUD_CFG_STORAGE_KEY);
    if (raw) {
      const parsed = decodeCloudCfgFromStorage(raw);
      if (parsed && parsed.apiKey && parsed.databaseURL) {
        if (!String(raw).startsWith(CLOUD_CFG_ENC_PREFIX)) saveCloudCfgToStorage(parsed); // tự nâng cấp bản lưu cũ
        return parsed;
      }
    }
  } catch {}
  // Kiểm tra cấu hình nhúng sẵn trong file index.html (khi triển khai lên Web Netlify)
  try {
    const embEl = document.getElementById("hni23-cloud-config");
    if (embEl) {
      const txt = (embEl.textContent || "").trim();
      if (txt && txt !== "{}") {
        const parsed = JSON.parse(txt);
        if (parsed && parsed.apiKey && parsed.databaseURL) return parsed;
      }
    }
  } catch {}
  return null;
}

// web chỉ dùng cho 1 cửa hàng HNI23 (đã bỏ chuyển cửa hàng)
export function getCloudStoreId(cfg) {
  return "HNI23";
}

export function parseFirebaseConfigInput(rawText, dbUrlOverride, storeIdInput) {
  const txt = String(rawText || "").trim();
  const cfg = {};
  const keys = ["apiKey", "authDomain", "databaseURL", "projectId", "storageBucket", "messagingSenderId", "appId", "measurementId"];
  // Thử parse JSON thuần trước
  try {
    const asJson = JSON.parse(txt);
    if (asJson && typeof asJson === "object") {
      keys.forEach(k => { if (asJson[k]) cfg[k] = String(asJson[k]).trim(); });
    }
  } catch {}
  // Nếu là đoạn JS copy thẳng từ Firebase Console -> trích xuất chính xác từng trường
  keys.forEach(k => {
    if (cfg[k]) return;
    const re = new RegExp(`["']?${k}["']?\\s*:\\s*["']([^"']+)["']`);
    const m = txt.match(re);
    if (m && m[1]) cfg[k] = m[1].trim();
  });
  const overrideUrl = String(dbUrlOverride || "").trim().replace(/\/+$/, "");
  if (overrideUrl) cfg.databaseURL = overrideUrl;
  if (cfg.databaseURL) cfg.databaseURL = cfg.databaseURL.replace(/\/+$/, "");
  cfg.storeId = String(storeIdInput || "HNI23").trim().replace(/[^a-zA-Z0-9_-]/g, "") || "HNI23";
  return cfg;
}

export function togglePwVisibility(inputId, btnEl) {
  const inp = document.getElementById(inputId);
  if (!inp) return;
  const isPw = inp.type === "password";
  inp.type = isPw ? "text" : "password";
  if (btnEl) btnEl.textContent = isPw ? "🙈" : "👁️";
  inp.focus();
}

export function loadScriptOnce(url) {
  return /** @type {Promise<void>} */ (new Promise((resolve, reject) => {
    if (runtimeLoadedScripts.has(url)) {
      resolve();
      return;
    }
    // Xóa thẻ cũ nếu lỡ bị clone từ bản HTML trước để bảo đảm tải đúng thứ tự tuần tự (app -> auth -> database)
    document.querySelectorAll(`script[src="${url}"]`).forEach(old => old.remove());
    const s = document.createElement("script");
    s.src = url;
    s.async = false;
    s.dataset.dynamicSdk = "1";
    s.onload = () => {
      runtimeLoadedScripts.add(url);
      resolve();
    };
    s.onerror = () => {
      s.remove();
      reject(new Error("Không tải được thư viện Firebase (kiểm tra kết nối Internet hoặc tường lửa)."));
    };
    document.head.appendChild(s);
  }));
}

export async function ensureFirebaseSDKLoaded() {
  if (window.firebase && typeof window.firebase.initializeApp === "function"
      && typeof window.firebase.auth === "function"
      && typeof window.firebase.database === "function") {
    return true;
  }
  // Không chặn sớm khi mất mạng — bản Web có Service Worker (sw.js) sẽ nạp Firebase SDK từ bộ nhớ đệm để vẫn mở được Offline
  if (!fbSdkPromise) {
    setFbSdkPromise((async () => {
      const base = `https://www.gstatic.com/firebasejs/${FIREBASE_SDK_VER}`;
      // TẢI SONG SONG 3 file SDK (trước đây tải lần lượt app -> auth -> database: 3 lượt chờ mạng).
      // Thẻ <script async=false> chèn cùng lúc vẫn CHẠY đúng thứ tự chèn, nên app luôn chạy trước auth / database.
      const need = [];
      if (!window.firebase || typeof window.firebase.initializeApp !== "function") need.push(`${base}/firebase-app-compat.js`);
      if (!window.firebase || typeof window.firebase.auth !== "function") need.push(`${base}/firebase-auth-compat.js`);
      if (!window.firebase || typeof window.firebase.database !== "function") need.push(`${base}/firebase-database-compat.js`);
      need.forEach(u => runtimeLoadedScripts.delete(u));
      await Promise.all(need.map(u => loadScriptOnce(u)));
      if (!window.firebase || typeof window.firebase.auth !== "function" || typeof window.firebase.database !== "function") {
        throw new Error("Thư viện Firebase SDK chưa khởi tạo đầy đủ. Vui lòng bấm Ctrl + F5 để tải lại trang.");
      }
    })().catch(err => {
      setFbSdkPromise(null);
      throw err;
    }));
  }
  await fbSdkPromise;
  return true;
}

export function isCloudSharedMachinePref() {
  try { return localStorage.getItem(CLOUD_SHARED_MACHINE_KEY) === "1"; } catch { return false; }
}
export function syncCloudSharedMachineCheckboxes() {
  const on = isCloudSharedMachinePref();
  ["gateSharedMachineChk", "cloudSharedMachineChk"].forEach(id => {
    const el = document.getElementById(id);
    if (el) el.checked = on;
  });
}
export function setCloudSharedMachinePref(on) {
  try {
    if (on) localStorage.setItem(CLOUD_SHARED_MACHINE_KEY, "1");
    else localStorage.removeItem(CLOUD_SHARED_MACHINE_KEY);
  } catch {}
  syncCloudSharedMachineCheckboxes();
}

export async function applySafeFirebasePersistence(preferSession) {
  if (!fbAuth || !window.firebase || !window.firebase.auth || !window.firebase.auth.Auth) return "";
  const P = window.firebase.auth.Auth.Persistence;
  const wantSession = preferSession === true || isCloudSharedMachinePref();
  const order = wantSession ? ["SESSION", "NONE"] : ["LOCAL", "SESSION", "NONE"];
  for (const mode of order) {
    try {
      await fbAuth.setPersistence(P[mode]);
      setCloudAuthPersistenceMode(mode);
      return mode;
    } catch {}
  }
  return "";
}

// tài khoản RIÊNG của 1 nhân viên (gắn cố định 1 cột) → luôn SESSION (đóng tab/trình duyệt = đăng xuất Cloud).
// Firebase cho đổi persistence khi đang đăng nhập: phiên hiện tại được chuyển từ localStorage sang sessionStorage.
export async function enforcePersonalStaffSessionPersistence() {
  if (!fbAuth || !cloudUser || !window.firebase || !window.firebase.auth || !window.firebase.auth.Auth) return false;
  if (typeof isPinnedPersonalStaffAccount !== "function" || !isPinnedPersonalStaffAccount()) return false;
  if (cloudAuthPersistenceMode === "SESSION" || cloudAuthPersistenceMode === "NONE") return true;
  try {
    await fbAuth.setPersistence(window.firebase.auth.Auth.Persistence.SESSION);
    setCloudAuthPersistenceMode("SESSION");
    return true;
  } catch {
    return false;
  }
}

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

// Tách 2 nút bảo mật trên Cloud:
//  • security       (CHỈ Quản lý đọc/ghi): mã băm mật khẩu mở file, mật khẩu Nhân sự, danh sách Email Quản lý cũ
//  • securityPublic (mọi tài khoản được cấp quyền đọc, chỉ Quản lý ghi): khóa dòng báo cáo, danh sách người nộp tiền
// danh sách người nộp tiền (có CCCD, SĐT) chuyển sang nút security — tài khoản Nhân viên KHÔNG đọc được nữa.
export function buildCloudSecurityPayloadObj() {
  return {
    auth: getAuthConfig(),
    staffAuth: getStaffAuthConfig(),
    managerEmails: getManagerEmailsList(),
    customDepositors: getCustomDepositors()
  };
}
export function buildCloudSecurityPublicPayloadObj() {
  const out = {
    lockReportRows: isReportRowsLocked()
  };
  // mẫu Tiêu đề / Dòng quảng cáo / Lời chào của Tờ rơi (chỉ gửi khi máy này đã có mẫu lưu, tránh đè mẫu của máy khác bằng mẫu mặc định)
  const trp = toroiApi()?.getPresetsLocal() || null;
  if (trp) out.toRoiPresets = trp;
  if (typeof getGatewayPublicConfig === "function") {
    const gw = getGatewayPublicConfig();
    if (gw) out.gatewayCfg = gw;
  }
  return out;
}
