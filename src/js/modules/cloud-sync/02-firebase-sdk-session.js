import { getCustomDepositors } from "../core/03-depositors-mb-slip.js";
import { getSavedCloudConfig } from "../core/cloud-config.js";
import { lsGet, lsRemove, lsSetStrict, swallow } from "../core/diag.js";
import { isPinnedPersonalStaffAccount } from "../core/session-role.js";
import { toroiApi } from "../core/toroi-bridge.js";
import { getAuthConfig } from "../print-export-storage/05-file-password.js";
import { getStaffAuthConfig } from "../print-export-storage/06-is-staff-protected.js";
import { CLOUD_SHARED_MACHINE_KEY, FIREBASE_SDK_VER } from "../pure/app-keys.js";
import { cloudAppCheckActivatedKey, cloudAuthPersistenceMode, cloudUser, fbApp, fbAuth, fbSdkPromise, runtimeLoadedScripts, setCloudAppCheckActivatedKey, setCloudAuthPersistenceMode, setFbSdkPromise } from "../state/cloud-sync.js";
import { getManagerEmailsList } from "../undo-auth-admin/02-display-login-name.js";
import { isReportRowsLocked } from "../undo-auth-admin/07-act-as-staff.js";
import { getGatewayPublicConfig } from "../undo-auth-admin/09-gateway-notify.js";
import { firebaseSdk } from "../core/app-globals.js";

/**
 * @param {string} rawText
 * @param {string} dbUrlOverride
 * @param {string} storeIdInput
 */
export function parseFirebaseConfigInput(rawText, dbUrlOverride, storeIdInput) {
  const txt = String(rawText || "").trim();
  /** @type {Record<string, any>} */
  const cfg = {};
  const keys = ["apiKey", "authDomain", "databaseURL", "projectId", "storageBucket", "messagingSenderId", "appId", "measurementId", "appCheckSiteKey", "gatewayUrl"];
  // Thử parse JSON thuần trước
  try {
    const asJson = JSON.parse(txt);
    if (asJson && typeof asJson === "object") {
      keys.forEach(k => { if (asJson[k]) cfg[k] = String(asJson[k]).trim(); });
    }
  } catch (e) { swallow(e, "02-firebase-sdk-session:61"); }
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

/**
 * @param {string} inputId
 * @param {HTMLElement | null} btnEl
 */
export function togglePwVisibility(inputId, btnEl) {
  const inp = document.getElementById(inputId);
  if (!inp) return;
  const isPw = inp.type === "password";
  inp.type = isPw ? "text" : "password";
  if (btnEl) btnEl.textContent = isPw ? "🙈" : "👁️";
  inp.focus();
}

/**
 * @param {string} url
 */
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

/**
 * @param {CloudConfig} [cfgOpt]
 */
export function getCloudAppCheckSiteKey(cfgOpt) {
  const cfg = (cfgOpt && typeof cfgOpt === "object") ? cfgOpt : getSavedCloudConfig();
  return String((cfg && cfg.appCheckSiteKey) || "").trim();
}

/**
 * V22.5: Firebase đã bắt buộc (Enforce) App Check chưa. Chưa thì kết nối dữ liệu trước, xin mã App Check ở nền:
 * thư viện Firebase chờ mã (tối đa 60 giây) mới mở kết nối nếu App Check được bật trước khi kết nối.
 * @param {CloudConfig | null} [cfgOpt]
 */
export function isAppCheckEnforced(cfgOpt) {
  return !!(cfgOpt && cfgOpt.appCheckEnforced && getCloudAppCheckSiteKey(cfgOpt));
}

/**
 * @param {CloudConfig} cfgOpt
 * @param {{ withAppCheck?: boolean }} [opts]
 */
export async function ensureFirebaseSDKLoaded(cfgOpt, opts) {
  const base = `https://www.gstatic.com/firebasejs/${FIREBASE_SDK_VER}`;
  const needAppCheck = !!(opts && opts.withAppCheck && getCloudAppCheckSiteKey(cfgOpt));
  const coreReady = !!(firebaseSdk() && typeof firebaseSdk().initializeApp === "function"
    && typeof firebaseSdk().auth === "function"
    && typeof firebaseSdk().database === "function");
  if (!coreReady) {
    // Không chặn sớm khi mất mạng — bản Web có Service Worker (sw.js) sẽ nạp Firebase SDK từ bộ nhớ đệm để vẫn mở được Offline
    if (!fbSdkPromise) {
      setFbSdkPromise((async () => {
        // TẢI SONG SONG các file SDK (app -> auth -> database).
        // Thẻ <script async=false> chèn cùng lúc vẫn CHẠY đúng thứ tự chèn, nên app luôn chạy trước auth / database.
        const need = [];
        if (!firebaseSdk() || typeof firebaseSdk().initializeApp !== "function") need.push(`${base}/firebase-app-compat.js`);
        if (!firebaseSdk() || typeof firebaseSdk().auth !== "function") need.push(`${base}/firebase-auth-compat.js`);
        if (!firebaseSdk() || typeof firebaseSdk().database !== "function") need.push(`${base}/firebase-database-compat.js`);
        need.forEach(u => runtimeLoadedScripts.delete(u));
        await Promise.all(need.map(u => loadScriptOnce(u)));
        if (!firebaseSdk() || typeof firebaseSdk().auth !== "function" || typeof firebaseSdk().database !== "function") {
          throw new Error("Thư viện Firebase SDK chưa khởi tạo đầy đủ. Vui lòng bấm Ctrl + F5 để tải lại trang.");
        }
      })().catch(err => {
        setFbSdkPromise(null);
        throw err;
      }));
    }
    await fbSdkPromise;
  }
  if (needAppCheck && (!firebaseSdk() || typeof firebaseSdk().appCheck !== "function")) {
    const acUrl = `${base}/firebase-app-check-compat.js`;
    try { await loadScriptOnce(acUrl); } catch (e) { console.warn("App Check SDK không tải được (bỏ qua):", e); }
  }
  return true;
}

/**
 * @param {CloudConfig} cfgOpt
 */
export async function activateAppCheckOnInstance(cfgOpt) {
  const cfg = (cfgOpt && typeof cfgOpt === "object") ? cfgOpt : getSavedCloudConfig();
  const siteKey = getCloudAppCheckSiteKey(cfg);
  if (!siteKey || !fbApp) return false;
  const acKey = `${fbApp.name}|${siteKey}`;
  if (cloudAppCheckActivatedKey === acKey) return true;
  await ensureFirebaseSDKLoaded(cfg, { withAppCheck: true });
  const dbgTok = String((cfg && cfg.appCheckDebugToken) || "").trim();
  const host = (typeof location !== "undefined" && location.hostname) ? String(location.hostname).toLowerCase() : "";
  if (dbgTok && (host === "localhost" || host === "127.0.0.1" || host === "[::1]") && typeof self !== "undefined") {
    /** @type {any} */ (self).FIREBASE_APPCHECK_DEBUG_TOKEN = dbgTok === "true" ? true : dbgTok;
  }
  if (typeof fbApp.appCheck === "function") {
    try {
      const ac = fbApp.appCheck();
      // V21.0: mặc định dùng Fraud Defense (reCAPTCHA Enterprise) vì Firebase đã ngừng nhận khóa reCAPTCHA v3 mới.
      // Khóa v3 cũ vẫn dùng được khi đặt appCheckProvider = "v3" trong cấu hình Cloud.
      const acNs = firebaseSdk() && firebaseSdk().appCheck;
      const wantV3 = String((cfg && cfg.appCheckProvider) || "").trim().toLowerCase() === "v3";
      if (acNs && !wantV3 && typeof acNs.ReCaptchaEnterpriseProvider === "function") {
        ac.activate(new acNs.ReCaptchaEnterpriseProvider(siteKey), true);
      } else if (acNs && typeof acNs.ReCaptchaV3Provider === "function") {
        ac.activate(new acNs.ReCaptchaV3Provider(siteKey), true);
      } else {
        ac.activate(siteKey, true);
      }
      setCloudAppCheckActivatedKey(acKey);
      return true;
    } catch (acErr) {
      console.warn("App Check activation skipped:", acErr);
    }
  }
  return false;
}

/**
 * @param {boolean} forceRefresh
 */
export async function getFirebaseAppCheckToken(forceRefresh) {
  const cfg = getSavedCloudConfig();
  const siteKey = getCloudAppCheckSiteKey(cfg);
  if (!siteKey) return "";
  /** @type {number} */
  let tid = null;
  try {
    if (fbApp && cloudAppCheckActivatedKey !== `${fbApp.name}|${siteKey}`) {
      await activateAppCheckOnInstance(cfg);
    }
    if (fbApp && typeof fbApp.appCheck === "function") {
      const res = await Promise.race([
        Promise.resolve(fbApp.appCheck().getToken(!!forceRefresh)).finally(() => { if (tid) clearTimeout(tid); }),
        new Promise(resolve => { tid = setTimeout(() => resolve(null), 4000); })
      ]);
      return String((res && res.token) || "").trim();
    }
  } catch {
    if (tid) clearTimeout(tid);
  }
  return "";
}

export function isCloudSharedMachinePref() {
  try { return lsGet(CLOUD_SHARED_MACHINE_KEY) === "1"; } catch { return false; }
}
export function syncCloudSharedMachineCheckboxes() {
  const on = isCloudSharedMachinePref();
  ["gateSharedMachineChk", "cloudSharedMachineChk"].forEach(id => {
    const el = document.getElementById(id);
    if (el) el.checked = on;
  });
}
/**
 * @param {boolean} on
 */
export function setCloudSharedMachinePref(on) {
  try {
    if (on) lsSetStrict(CLOUD_SHARED_MACHINE_KEY, "1");
    else lsRemove(CLOUD_SHARED_MACHINE_KEY);
  } catch (e) { swallow(e, "02-firebase-sdk-session:220"); }
  syncCloudSharedMachineCheckboxes();
}

/**
 * @param {boolean} [preferSession]
 */
export async function applySafeFirebasePersistence(preferSession) {
  if (!fbAuth || !firebaseSdk() || !firebaseSdk().auth || !firebaseSdk().auth.Auth) return "";
  const P = firebaseSdk().auth.Auth.Persistence;
  const wantSession = preferSession === true || isCloudSharedMachinePref();
  const order = wantSession ? ["SESSION", "NONE"] : ["LOCAL", "SESSION", "NONE"];
  for (const mode of order) {
    try {
      await fbAuth.setPersistence(P[mode]);
      setCloudAuthPersistenceMode(mode);
      return mode;
    } catch (e) { swallow(e, "02-firebase-sdk-session:234"); }
  }
  return "";
}

// tài khoản RIÊNG của 1 nhân viên (gắn cố định 1 cột) → luôn SESSION (đóng tab/trình duyệt = đăng xuất Cloud).
// Firebase cho đổi persistence khi đang đăng nhập: phiên hiện tại được chuyển từ localStorage sang sessionStorage.
export async function enforcePersonalStaffSessionPersistence() {
  if (!fbAuth || !cloudUser || !firebaseSdk() || !firebaseSdk().auth || !firebaseSdk().auth.Auth) return false;
  if (typeof isPinnedPersonalStaffAccount !== "function" || !isPinnedPersonalStaffAccount()) return false;
  if (cloudAuthPersistenceMode === "SESSION" || cloudAuthPersistenceMode === "NONE") return true;
  try {
    await fbAuth.setPersistence(firebaseSdk().auth.Auth.Persistence.SESSION);
    setCloudAuthPersistenceMode("SESSION");
    return true;
  } catch {
    return false;
  }
}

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
  /** @type {Record<string, unknown>} */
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
