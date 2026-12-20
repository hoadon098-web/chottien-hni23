import { getAppVersion, getMonthKey } from "../core/01-core-dialogs-state.js";
import { getCloudStoreId, getSavedCloudConfig } from "../core/cloud-config.js";
import { swallow } from "../core/diag.js";
import { setHtml } from "../core/safe-html.js";
import { isManagerActingAsStaff, isStaffCloudAccount } from "../core/session-role.js";
import { getActiveStaffSelfEditIdx } from "../core/staff-self-edit.js";
import { uiAlert, uiPrompt } from "../core/ui-dialogs.js";
import { escXml, showQuickToast } from "../core/ui-toast.js";
import { getStaffAuthConfig } from "../print-export-storage/06-is-staff-protected.js";
import { downloadBlobFile } from "../print-export-storage/07-folder-sync-portable.js";
import { CLOUD_PIN_ITER } from "../pure/app-keys.js";
import { sha256Hex } from "../pure/password-hash.js";
import { cloudUser, setPendingCloudPwAllowSession, setPendingCloudPwCallback } from "../state/cloud-sync.js";
import { db } from "../state/core.js";
import { chkPrefGet, getManagerEmailsList } from "../undo-auth-admin/02-display-login-name.js";
import { blockIfNotRegion, isRegionManager } from "../undo-auth-admin/06-staff-code-unlock-p2.js";
import { resetPwFieldAndEye } from "../undo-auth-admin/06-staff-code-unlock.js";
import { blockIfStaffCloudAccount, hasFullManagerPrivilege } from "../undo-auth-admin/07-act-as-staff.js";
import { parseFirebaseConfigInput } from "./02-firebase-sdk-session.js";
import { setCloudModalMsg } from "./15-cloud-modal-ui.js";

// ==================== FILE CẤU HÌNH ĐĂNG NHẬP NHANH FIREBASE CLOUD ====================
/**
 * @param {Uint8Array} bytes
 */
export function bytesToB64(bytes) { let bin = ""; bytes.forEach((/** @type {number} */ b) => { bin += String.fromCharCode(b); }); return btoa(bin); }
/**
 * @param {string} b64
 */
export function b64ToBytes(b64) { const bin = atob(String(b64 || "")); const out = new Uint8Array(bin.length); for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i); return out; }
export const CLOUD_PIN_ITER_MIN = 10000;
export const CLOUD_PIN_ITER_MAX = 2000000;
/**
 * @param {number} iter
 */
export function clampCloudPinIter(iter) {
  const n = Number(iter);
  if (!Number.isFinite(n) || n <= 0) return CLOUD_PIN_ITER;
  return Math.max(CLOUD_PIN_ITER_MIN, Math.min(CLOUD_PIN_ITER_MAX, Math.round(n)));
}
/**
 * @param {string} pin
 * @param {string} saltB64
 * @param {number} iter
 */
export async function deriveCloudPinKey(pin, saltB64, iter) {
  const enc = new TextEncoder();
  const baseKey = await crypto.subtle.importKey("raw", enc.encode(String(pin)), "PBKDF2", false, ["deriveKey"]);
  return crypto.subtle.deriveKey(
    { name: "PBKDF2", salt: b64ToBytes(saltB64), iterations: clampCloudPinIter(iter), hash: "SHA-256" },
    baseKey, { name: "AES-GCM", length: 256 }, false, ["encrypt", "decrypt"]
  );
}
/**
 * @param {string} plainStr
 * @param {string} pin
 */
export async function encryptCloudSecretWithPinV2(plainStr, pin) {
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const saltB64 = bytesToB64(salt);
  const key = await deriveCloudPinKey(pin, saltB64, CLOUD_PIN_ITER);
  const ct = new Uint8Array(await crypto.subtle.encrypt({ name: "AES-GCM", iv }, key, new TextEncoder().encode(String(plainStr || ""))));
  return { pinAlgo: "pbkdf2-aesgcm-v1", pinSalt: saltB64, pinIv: bytesToB64(iv), pinIter: CLOUD_PIN_ITER, passwordEnc: bytesToB64(ct) };
}
/**
 * @param {any} obj
 * @param {string} pin
 */
export async function decryptCloudSecretWithPinV2(obj, pin) {
  const key = await deriveCloudPinKey(pin, obj.pinSalt, Number(obj.pinIter) || CLOUD_PIN_ITER);
  const pt = await crypto.subtle.decrypt({ name: "AES-GCM", iv: b64ToBytes(obj.pinIv) }, key, b64ToBytes(obj.passwordEnc));
  return new TextDecoder().decode(pt);
}

/**
 * @param {string} b64Str
 * @param {string} pin
 * @param {string} salt
 */
export function unxorCloudSecretWithPin(b64Str, pin, salt) {
  const bin = atob(String(b64Str || ""));
  const keyHex = sha256Hex("HNI23_CPIN::" + salt + "::" + pin) + sha256Hex("HNI23_CPIN2::" + pin + "::" + salt);
  let utf8 = "";
  for (let i = 0; i < bin.length; i++) {
    const kByte = parseInt(keyHex.substr((i * 2) % keyHex.length, 2), 16) || 0;
    utf8 += String.fromCharCode(bin.charCodeAt(i) ^ kByte);
  }
  return decodeURIComponent(escape(utf8));
}

/**
 * @param {string} rawText
 */
export function parseCloudProfileText(rawText) {
  const txt = String(rawText || "").trim();
  if (!txt) return { ok: false, error: "File cấu hình đang trống!" };

  let parsedJson = null;
  try {
    const obj = JSON.parse(txt);
    if (obj && typeof obj === "object" && !Array.isArray(obj)) parsedJson = obj;
  } catch (e) { swallow(e, "04-cloud-profile-file:72"); }

  let fbCfg = null;
  let email = "";
  let password = "";
  let pinProtected = false;
  let pinSalt = "";
  let pinCheck = "";
  let pinAlgo = "", pinIv = "", pinIter = 0;
  let passwordEnc = "";
  let managerEmails = [];
  let storeId = "HNI23";

  if (parsedJson) {
    // Kiểm tra xem có nhầm với file sao lưu dữ liệu chốt tiền không
    if (parsedJson.__hni23_snapshot && parsedJson.db && !parsedJson.__hni23_cloud_profile && !parsedJson.firebaseConfig && !parsedJson.apiKey) {
      return { ok: false, isDataBackup: true, error: "Đây là file SAO LƯU DỮ LIỆU chốt tiền (.json), không phải file cấu hình Cloud! Hãy dùng mục [🛠️ Tính năng → 📥 Khôi phục dữ liệu (.json)]." };
    }
    const cfgSrc = (parsedJson.firebaseConfig && typeof parsedJson.firebaseConfig === "object")
      ? parsedJson.firebaseConfig
      : parsedJson;
    storeId = String(parsedJson.storeId || cfgSrc.storeId || "HNI23").trim().replace(/[^a-zA-Z0-9_-]/g, "") || "HNI23";
    const keys = ["apiKey", "authDomain", "databaseURL", "projectId", "storageBucket", "messagingSenderId", "appId", "measurementId", "appCheckSiteKey", "appCheckProvider", "gatewayUrl"];
    /** @type {Record<string, any>} */
    const extracted = {};
    keys.forEach(k => {
      if (cfgSrc[k] && typeof cfgSrc[k] === "string") extracted[k] = cfgSrc[k].trim();
    });
    if (extracted.databaseURL) extracted.databaseURL = extracted.databaseURL.replace(/\/+$/, "");
    if (extracted.apiKey || extracted.databaseURL) {
      extracted.storeId = storeId;
      fbCfg = extracted;
    }

    const loginObj = (parsedJson.login && typeof parsedJson.login === "object") ? parsedJson.login : parsedJson;
    if (typeof loginObj.email === "string") email = loginObj.email.trim();
    if (typeof loginObj.password === "string") password = loginObj.password;
    if (loginObj.pinProtected && loginObj.passwordEnc && loginObj.pinSalt) {
      pinProtected = true;
      passwordEnc = String(loginObj.passwordEnc);
      pinSalt = String(loginObj.pinSalt);
      pinCheck = String(loginObj.pinCheck || "");
      pinAlgo = String(loginObj.pinAlgo || "");
      pinIv = String(loginObj.pinIv || "");
      const rawIter = Number(loginObj.pinIter);
      pinIter = (Number.isFinite(rawIter) && rawIter > 0) ? clampCloudPinIter(rawIter) : 0;
    }
    if (Array.isArray(parsedJson.managerEmails)) {
      managerEmails = parsedJson.managerEmails.map((/** @type {unknown} */ e) => String(e || "").trim().toLowerCase()).filter((/** @type {any[]} */ e) => e.includes("@"));
    }
  } else {
    // Hỗ trợ đọc trực tiếp file .txt / .js copy từ Firebase Console (có thể kèm dòng email / password)
    const cfgParsed = parseFirebaseConfigInput(txt, "", "HNI23");
    const mStore = txt.match(/["']?storeId["']?\s*[:=]\s*["']?([a-zA-Z0-9_-]+)["']?/i);
    if (mStore && mStore[1]) cfgParsed.storeId = mStore[1].trim();
    storeId = cfgParsed.storeId || "HNI23";
    if (cfgParsed.apiKey || cfgParsed.databaseURL) fbCfg = cfgParsed;

    const mEmail = txt.match(/["']?email["']?\s*[:=]\s*["']?([^\s"',;\r\n]+@[^\s"',;\r\n]+)["']?/i);
    if (mEmail && mEmail[1]) email = mEmail[1].trim();
    const mPw = txt.match(/["']?password["']?\s*[:=]\s*["']([^"'\r\n]+)["']/i);
    if (mPw && mPw[1]) password = mPw[1];
  }

  // Phát hiện placeholder mẫu chưa điền
  if (fbCfg && /DÁN_|YOUR_|ten-du-an/i.test(`${fbCfg.apiKey || ""} ${fbCfg.databaseURL || ""}`)) {
    return { ok: false, error: "File mẫu vẫn đang chứa chữ hướng dẫn mặc định! Hãy mở file bằng Notepad điền apiKey, databaseURL, email và password thật của bạn trước khi nạp." };
  }
  if (/email_dang_nhap|mat_khau_firebase/i.test(`${email} ${password}`)) {
    email = /email_dang_nhap/i.test(email) ? "" : email;
    password = /mat_khau_firebase/i.test(password) ? "" : password;
  }

  const hasValidFb = !!(fbCfg && fbCfg.apiKey && fbCfg.databaseURL && /^https:\/\/.+\.firebase(database\.app|io\.com)/i.test(fbCfg.databaseURL));
  if (!hasValidFb && !email) {
    return { ok: false, error: "Không tìm thấy cấu hình Firebase (apiKey + databaseURL) hay Email đăng nhập hợp lệ trong file!" };
  }

  return {
    ok: true,
    firebaseConfig: hasValidFb ? fbCfg : null,
    storeId,
    email,
    password,
    pinProtected,
    passwordEnc,
    pinSalt,
    pinCheck,
    pinAlgo,
    pinIv,
    pinIter,
    managerEmails
  };
}

export function downloadCloudProfileTemplate() {
  const tpl = {
    __hni23_cloud_profile: true,
    version: getAppVersion(),
    storeId: "HNI23",
    huong_dan: "Điền mã firebaseConfig từ Firebase Console cùng Email & Mật khẩu tài khoản Firebase Authentication. Sau đó lưu lại và kéo thả file này vào mục Cloud Real-time (hoặc màn hình Đăng nhập Web) là tự nhận diện & đăng nhập ngay!",
    firebaseConfig: {
      apiKey: "DÁN_API_KEY_FIREBASE_VÀO_ĐÂY",
      authDomain: "ten-du-an.firebaseapp.com",
      databaseURL: "https://ten-du-an-default-rtdb.asia-southeast1.firebasedatabase.app",
      projectId: "ten-du-an",
      storageBucket: "ten-du-an.firebasestorage.app",
      messagingSenderId: "",
      appId: ""
    },
    login: {
      email: "email_dang_nhap_firebase@gmail.com",
      password: "mat_khau_firebase_cua_ban"
    },
    managerEmails: /** @type {string[]} */ ([])
  };
  downloadBlobFile(JSON.stringify(tpl, null, 2), "Mau_Cau_Hinh_Cloud_HNI23.json", "application/json;charset=utf-8");
  showQuickToast("📄 Đã tải file mẫu Mau_Cau_Hinh_Cloud_HNI23.json!");
}

export function exportCloudProfileFile() {
  if (blockIfStaffCloudAccount("Xuất File Cấu Hình Đăng Nhập Firebase Cloud (.json)")) return;
  if (blockIfNotRegion("Xuất File Cấu Hình Đăng Nhập Firebase Cloud (.json)")) return;
  let cfg = getSavedCloudConfig();
  const rawUi = (document.getElementById("cloudConfigInput")?.value || "").trim();
  const urlOv = (document.getElementById("cloudDbUrlOverride")?.value || "").trim();
  const sidUi = (document.getElementById("cloudStoreIdInput")?.value || "").trim() || (cfg ? getCloudStoreId(cfg) : "HNI23");
  if (!cfg && rawUi) {
    const tryCfg = parseFirebaseConfigInput(rawUi, urlOv, sidUi);
    if (tryCfg.apiKey && tryCfg.databaseURL) cfg = tryCfg;
  }
  if (!cfg || !cfg.apiKey || !cfg.databaseURL) {
    uiAlert("Chưa có cấu hình Firebase (apiKey + databaseURL)!\nHãy dán cấu hình ở tab [⚙️ Cấu hình & Phân quyền] hoặc bấm [📄 Tải File Mẫu] để tự điền.");
    return;
  }
  requireStaffPwForCloud("Xuất File Cấu Hình Đăng Nhập Firebase Cloud (.json)", () => {
    exportCloudProfileFileVerified(cfg);
  }, { alwaysPrompt: true });
}

/**
 * @param {CloudConfig} cfg
 */
export async function exportCloudProfileFileVerified(cfg) {

  const cleanFb = { ...cfg };
  const storeId = getCloudStoreId(cfg);
  delete cleanFb.storeId;
  delete cleanFb.requireCloudLogin;
  delete cleanFb.appCheckDebugToken;

  let email = (cloudUser && cloudUser.email) ? cloudUser.email : ((document.getElementById("cloudLoginEmail")?.value || "").trim());
  if (!email) {
    const askEmail = (await uiPrompt("Nhập Email tài khoản Firebase muốn lưu vào file cấu hình (có thể bỏ trống nếu chỉ lưu mã dự án):", ""));
    if (askEmail === null) return;
    email = askEmail.trim();
  }

  let password = (document.getElementById("cloudLoginPassword")?.value || "");
  if (email && !password) {
    const askPw = (await uiPrompt(
      `Nhập Mật khẩu Firebase của [${email}] để lần sau kéo thả file là TỰ ĐỘNG ĐĂNG NHẬP NGAY:\n(Để trống và bấm OK nếu chỉ muốn lưu cấu hình + Email, không lưu mật khẩu vào file)`,
      ""
    ));
    if (askPw === null) return;
    password = askPw;
  }

  /** @type {Record<string, any>} */
  const loginNode = { email };
  if (password) {
    const pin = (await uiPrompt(
      "🔐 ĐẶT MÃ PIN BẢO VỆ MẬT KHẨU TRONG FILE (bắt buộc từ V5.3):\n\n" +
      "• Nhập mã PIN tối thiểu 8 ký tự (nên có cả chữ và số) → mật khẩu Firebase được mã hóa AES-256 trong file; lần sau kéo thả chỉ cần gõ mã PIN.\n" +
      "• Để TRỐNG rồi bấm OK → file chỉ lưu cấu hình + Email, KHÔNG lưu mật khẩu (an toàn nhất).",
      ""
    ));
    if (pin === null) return;
    const cleanPin = pin.trim();
    if (cleanPin) {
      if (cleanPin.length < 8) {
        uiAlert("Mã PIN quá ngắn (cần ít nhất 8 ký tự). File sẽ KHÔNG lưu mật khẩu — hãy xuất lại nếu muốn lưu kèm mật khẩu.");
      } else if (!(window.crypto && crypto.subtle)) {
        uiAlert("Trình duyệt này không hỗ trợ mã hóa an toàn — file sẽ KHÔNG lưu mật khẩu.");
      } else {
        try {
          const encObj = await encryptCloudSecretWithPinV2(password, cleanPin);
          loginNode.pinProtected = true;
          Object.assign(loginNode, encObj);
        } catch (encErr) {
          uiAlert("Không mã hóa được mật khẩu — file sẽ KHÔNG lưu mật khẩu.");
        }
      }
    }
  }

  const profileObj = {
    __hni23_cloud_profile: true,
    version: getAppVersion(),
    createdAt: new Date().toISOString(),
    storeId,
    firebaseConfig: cleanFb,
    login: loginNode,
    managerEmails: isStaffCloudAccount() ? [] : getManagerEmailsList()
  };

  const tag = isStaffCloudAccount() ? "NV" : (email ? email.split("@")[0].replace(/[^a-zA-Z0-9_-]/g, "") : storeId);
  const fileName = `Cau_Hinh_Cloud_${storeId}_${tag}.json`;
  downloadBlobFile(JSON.stringify(profileObj, null, 2), fileName, "application/json;charset=utf-8");
  setCloudModalMsg(`✅ Đã xuất file cấu hình [${fileName}]! Lần sau chỉ cần kéo thả file này vào là tự động nhận diện & đăng nhập.`, false);
  showQuickToast(`💾 Đã tải ${fileName}!`);
}

/**
 * @param {string} actionLabel
 * @param {() => void} onVerified
 * @param {{ allowStaffSignOut?: boolean, allowStaffWithPw?: boolean, alwaysPrompt?: boolean, managerAccountOnly?: boolean }} [opts]
 */
export function requireStaffPwForCloud(actionLabel, onVerified, opts) {
  // Admin đã xác thực bằng tài khoản Firebase -> không cần Mật khẩu Nhân sự (QL đổi mật khẩu cũng không khóa được Admin)
  if (isRegionManager()) { onVerified(); return; }
  const staffCfg = getStaffAuthConfig();
  if (opts && opts.managerAccountOnly && isStaffCloudAccount()) {
    blockIfStaffCloudAccount(actionLabel);
    return;
  }
  if (!staffCfg || !staffCfg.hash) {
    if (isStaffCloudAccount() && !(opts && (opts.allowStaffSignOut || opts.allowStaffWithPw))) {
      blockIfStaffCloudAccount(actionLabel);
      return;
    }
    onVerified();
    return;
  }
  const alwaysPrompt = !!(opts && opts.alwaysPrompt);
  if (!alwaysPrompt && hasFullManagerPrivilege()) {
    onVerified();
    return;
  }
  setPendingCloudPwCallback(onVerified);
  setPendingCloudPwAllowSession(!alwaysPrompt && !isStaffCloudAccount());
  document.getElementById("cloudActionPwTitle").textContent = "🔒 Xác nhận Mật khẩu Nhân sự";
  setHtml(document.getElementById("cloudActionPwDesc"), alwaysPrompt
    ? `Thao tác <strong>${escXml(actionLabel)}</strong> <strong>luôn yêu cầu xác nhận bằng Mật khẩu Nhân sự</strong> (kể cả khi đang đăng nhập tài khoản Quản lý).`
    : `Thao tác <strong>${escXml(actionLabel)}</strong> được bảo vệ bằng <strong>Mật khẩu Nhân sự</strong> để tránh nhân viên bấm nhầm hoặc sửa sai số liệu.`);
  const inp = document.getElementById("cloudActionPwInput");
  if (inp) { inp.value = ""; inp.type = "password"; }
  const sessWrap = document.getElementById("cloudActionSessionWrap");
  if (sessWrap) sessWrap.style.display = alwaysPrompt ? "none" : "block";
  const sessChk = document.getElementById("chkRememberManagerSession");
  if (sessChk) sessChk.checked = !alwaysPrompt && chkPrefGet("chkRememberManagerSession", false); // mặc định TẮT
  document.getElementById("cloudActionPwErr").textContent = "";
  document.getElementById("cloudActionPwHint").textContent = staffCfg.hint ? ("Gợi ý: " + staffCfg.hint) : "";
  document.getElementById("cloudActionPwModal").classList.add("open");
  setTimeout(() => document.getElementById("cloudActionPwInput")?.focus(), 50);
}

export function closeCloudActionPwModal() {
  setPendingCloudPwCallback(null);
  resetPwFieldAndEye("cloudActionPwInput");
  document.getElementById("cloudActionPwModal").classList.remove("open");
}

// Ô trạng thái Cloud — chấm nhấp nháy theo trạng thái thật: XANH = online đã đồng bộ • VÀNG = đang chờ / đang gửi • ĐỎ = mất kết nối
export function getCloudRoleTagHtml() {
  const isStaffRole = isStaffCloudAccount();
  const idx = isStaffRole ? getActiveStaffSelfEditIdx() : -1;
  const nm = (idx >= 0 && db[getMonthKey()]?.staff?.[idx]?.name) ? db[getMonthKey()].staff[idx].name : "";
  return isManagerActingAsStaff() ? `QL làm thay: ${escXml(nm || "NV")}` : (isStaffRole ? `NV: ${escXml(nm || "Quầy")}` : (isRegionManager() ? "Admin" : "Quản lý"));
}
