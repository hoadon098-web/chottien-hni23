import { initCloudSyncOnBoot } from "./14-push-manager-day-boot.js";
import { CLOUD_CFG_STORAGE_KEY, CLOUD_PIN_ITER } from "../pure/app-keys.js";
import { getAppVersion } from "../core/01-core-dialogs-state.js";
import { blockIfNotRegion, isRealStaffAccount, isRegionManager, isStaffCloudAccount } from "../undo-auth-admin/06-staff-code-unlock.js";
import { blockIfStaffCloudAccount } from "../undo-auth-admin/07-act-as-staff.js";
import { getManagerEmailsList, saveManagerEmailsList } from "../undo-auth-admin/02-roles-login-session.js";
import { checkPwRateLimit, recordPwFail, resetPwFail } from "../print-export-storage/05-file-password.js";
import { isStaffProtected } from "../print-export-storage/06-staff-password.js";
import { cloudSetupUnlocked, cloudUser, fbAuth, setCloudConnected, setCloudSetupUnlocked, setCloudUser } from "../state/cloud-sync.js";
import { detachCloudListeners } from "./06-remote-apply.js";
import { getCloudStoreId, getSavedCloudConfig, parseFirebaseConfigInput } from "./02-firebase-sdk-session.js";
import { requireStaffPwForCloud, setCloudModalMsg, switchCloudModalTab, updateCloudStatusUI, wipeCloudSetupInputsDOM } from "./15-cloud-modal-ui.js";
import { saveCloudCfgToStorage } from "./01-cloud-config-core.js";
import { sha256Hex, timingSafeEqual } from "../pure/password-hash.js";
import { signInFirebaseCloud, submitCloudGateLogin } from "./05-login-gate-signout.js";
import { downloadBlobFile } from "../print-export-storage/07-folder-sync-portable.js";
import { showQuickToast } from "../core/ui-toast.js";
import { uiAlert, uiConfirm, uiPrompt } from "../core/ui-dialogs.js";
import { lsRemove, swallow } from "../core/diag.js";


// ==================== FILE CẤU HÌNH ĐĂNG NHẬP NHANH FIREBASE CLOUD ====================
export function bytesToB64(bytes) { let bin = ""; bytes.forEach(b => { bin += String.fromCharCode(b); }); return btoa(bin); }
export function b64ToBytes(b64) { const bin = atob(String(b64 || "")); const out = new Uint8Array(bin.length); for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i); return out; }
export const CLOUD_PIN_ITER_MIN = 10000;
export const CLOUD_PIN_ITER_MAX = 2000000;
export function clampCloudPinIter(iter) {
  const n = Number(iter);
  if (!Number.isFinite(n) || n <= 0) return CLOUD_PIN_ITER;
  return Math.max(CLOUD_PIN_ITER_MIN, Math.min(CLOUD_PIN_ITER_MAX, Math.round(n)));
}
export async function deriveCloudPinKey(pin, saltB64, iter) {
  const enc = new TextEncoder();
  const baseKey = await crypto.subtle.importKey("raw", enc.encode(String(pin)), "PBKDF2", false, ["deriveKey"]);
  return crypto.subtle.deriveKey(
    { name: "PBKDF2", salt: b64ToBytes(saltB64), iterations: clampCloudPinIter(iter), hash: "SHA-256" },
    baseKey, { name: "AES-GCM", length: 256 }, false, ["encrypt", "decrypt"]
  );
}
export async function encryptCloudSecretWithPinV2(plainStr, pin) {
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const saltB64 = bytesToB64(salt);
  const key = await deriveCloudPinKey(pin, saltB64, CLOUD_PIN_ITER);
  const ct = new Uint8Array(await crypto.subtle.encrypt({ name: "AES-GCM", iv }, key, new TextEncoder().encode(String(plainStr || ""))));
  return { pinAlgo: "pbkdf2-aesgcm-v1", pinSalt: saltB64, pinIv: bytesToB64(iv), pinIter: CLOUD_PIN_ITER, passwordEnc: bytesToB64(ct) };
}
export async function decryptCloudSecretWithPinV2(obj, pin) {
  const key = await deriveCloudPinKey(pin, obj.pinSalt, Number(obj.pinIter) || CLOUD_PIN_ITER);
  const pt = await crypto.subtle.decrypt({ name: "AES-GCM", iv: b64ToBytes(obj.pinIv) }, key, b64ToBytes(obj.passwordEnc));
  return new TextDecoder().decode(pt);
}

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
      managerEmails = parsedJson.managerEmails.map(e => String(e || "").trim().toLowerCase()).filter(e => e.includes("@"));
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
    managerEmails: []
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

export async function applyCloudProfileFromText(rawText, fileName, sourceMode) {
  if (sourceMode !== "gate" && isRealStaffAccount()) {
    setCloudModalMsg("🛡️ Tài khoản Nhân viên quầy không được nạp đè File Cấu Hình Cloud — hãy Đăng xuất trước!", true);
    return false;
  }
  const parsed = parseCloudProfileText(rawText);
  if (!parsed.ok) {
    if (sourceMode === "gate") {
      const errEl = document.getElementById("gateCloudErr");
      if (errEl) errEl.textContent = "✖ " + parsed.error;
    } else {
      setCloudModalMsg("✖ " + parsed.error, true);
      uiAlert(parsed.error);
    }
    return false;
  }

  // Nếu đang đăng nhập Cloud -> chỉ cho nạp file cấu hình khác sau khi đăng xuất (hoặc khi đã mở khóa quyền Quản lý)
  if (cloudUser && sourceMode !== "gate") {
    if (isStaffCloudAccount()) {
      uiAlert("🛡️ Bạn đang đăng nhập ở chế độ Nhân viên quầy. Vui lòng bấm [🚪 Đăng xuất Cloud] trước khi nạp file cấu hình tài khoản khác!");
      return false;
    }
    if (isStaffProtected() && !cloudSetupUnlocked) {
      uiAlert("🔒 Đang đồng bộ Cloud! Hãy mở khóa tab [⚙️ Cấu hình & Phân quyền] bằng Mật khẩu Nhân sự hoặc bấm [🚪 Đăng xuất Cloud] trước khi nạp file cấu hình khác.");
      return false;
    }
  }

  // Giải mã mật khẩu nếu file có bảo vệ bằng mã PIN
  let finalPw = parsed.password || "";
  if (parsed.pinProtected && parsed.passwordEnc && parsed.pinSalt) {
    const pin = (await uiPrompt(`🔐 File [${fileName || "cấu hình Cloud"}] được bảo vệ bằng mã PIN.\nNhập mã PIN để giải mã & tự động đăng nhập (${parsed.email || "Firebase"}):`, ""));
    if (pin === null) return false;
    const cleanPin = pin.trim();
    const waitPin = checkPwRateLimit("cloud_pin");
    if (waitPin > 0) {
      const msg = `⏳ Nhập sai mã PIN quá nhiều lần — vui lòng đợi ${waitPin} giây!`;
      if (sourceMode === "gate") {
        const errEl = document.getElementById("gateCloudErr");
        if (errEl) errEl.textContent = msg;
      } else {
        setCloudModalMsg(msg, true);
      }
      return false;
    }
    if (parsed.pinCheck && parsed.pinAlgo !== "pbkdf2-aesgcm-v1") {
      const chk = sha256Hex("HNI23_PIN_OK::" + parsed.pinSalt + "::" + cleanPin).slice(0, 16);
      if (!timingSafeEqual(chk, parsed.pinCheck)) {
        const fp = recordPwFail("cloud_pin");
        const msg = fp.locked
          ? "🔒 Nhập sai mã PIN 5 lần liên tiếp — tạm khóa trong 30 giây!"
          : `✖ Mã PIN mở file cấu hình không đúng (còn ${fp.failsLeft} lần thử)!`;
        if (sourceMode === "gate") {
          const errEl = document.getElementById("gateCloudErr");
          if (errEl) errEl.textContent = msg;
        } else {
          setCloudModalMsg(msg, true);
        }
        return false;
      }
    }
    try {
      if (parsed.pinAlgo === "pbkdf2-aesgcm-v1") {
        finalPw = await decryptCloudSecretWithPinV2(parsed, cleanPin);
      } else {
        finalPw = unxorCloudSecretWithPin(parsed.passwordEnc, cleanPin, parsed.pinSalt);
      }
      resetPwFail("cloud_pin");
    } catch {
      if (parsed.pinAlgo === "pbkdf2-aesgcm-v1") recordPwFail("cloud_pin");
      const msg = "✖ Không giải mã được mật khẩu từ file cấu hình (sai mã PIN hoặc file hỏng)!";
      if (sourceMode === "gate") {
        const errEl = document.getElementById("gateCloudErr");
        if (errEl) errEl.textContent = msg;
      } else {
        setCloudModalMsg(msg, true);
      }
      return false;
    }
  }

  // Lưu cấu hình Firebase nếu có trong file
  if (parsed.firebaseConfig) {
    const existingCfg = getSavedCloudConfig();
    let shouldSaveCfg = true;
    const cfgDiffers = !!(existingCfg && (existingCfg.databaseURL !== parsed.firebaseConfig.databaseURL || existingCfg.apiKey !== parsed.firebaseConfig.apiKey));
    if (cfgDiffers && !isRegionManager()) {
      shouldSaveCfg = false; // chỉ Admin được đổi kết nối Firebase của máy
      try { showQuickToast("🛡️ Chỉ Admin được đổi kết nối Firebase — chỉ lấy Tên đăng nhập / Mật khẩu trong file"); } catch (e) { swallow(e, "04-cloud-profile-file:369"); }
    }
    if (shouldSaveCfg && sourceMode === "gate" && existingCfg && existingCfg.databaseURL && existingCfg.databaseURL !== parsed.firebaseConfig.databaseURL) {
      shouldSaveCfg = (await uiConfirm(
        `File cấu hình trỏ tới kho dữ liệu Firebase khác với trang Web hiện tại:\n` +
        `• Hiện tại: ${existingCfg.projectId || existingCfg.databaseURL}\n` +
        `• Trong file: ${parsed.firebaseConfig.projectId || parsed.firebaseConfig.databaseURL}\n\n` +
        `[Chuyển dự án] = dùng dự án trong file • [Giữ cấu hình Web] = chỉ lấy Email/Mật khẩu.`,
        { okLabel: "Chuyển dự án", cancelLabel: "Giữ cấu hình Web" }
      ));
    }
    if (shouldSaveCfg) {
      const cfgToSave = { ...parsed.firebaseConfig };
      if (existingCfg && existingCfg.requireCloudLogin) cfgToSave.requireCloudLogin = true;
      if (existingCfg && existingCfg.appCheckSiteKey && !cfgToSave.appCheckSiteKey) cfgToSave.appCheckSiteKey = existingCfg.appCheckSiteKey;
      if (existingCfg && existingCfg.gatewayUrl && !cfgToSave.gatewayUrl) cfgToSave.gatewayUrl = existingCfg.gatewayUrl;
      saveCloudCfgToStorage(cfgToSave);
      if (sourceMode !== "gate") {
        setCloudSetupUnlocked(false);
        wipeCloudSetupInputsDOM();
      }
    }
  }

  // Nếu máy chưa có danh sách phân quyền local mà file có sẵn -> nạp sẵn (Cloud sẽ đồng bộ lại sau khi đăng nhập)
  if (Array.isArray(parsed.managerEmails) && parsed.managerEmails.length > 0 && getManagerEmailsList().length === 0) {
    saveManagerEmailsList(parsed.managerEmails, true);
  }

  if (sourceMode === "gate") {
    const emailEl = document.getElementById("gateCloudEmail");
    const pwEl = document.getElementById("gateCloudPassword");
    const errEl = document.getElementById("gateCloudErr");
    if (emailEl && parsed.email) emailEl.value = parsed.email;
    if (pwEl && finalPw) pwEl.value = finalPw;
    if (errEl) errEl.textContent = "";
    if (parsed.email && finalPw) {
      showQuickToast(`⚡ Đã nhận diện [${fileName || "File cấu hình"}] — Đang tự động đăng nhập...`);
      await submitCloudGateLogin();
    } else if (parsed.email) {
      if (errEl) { errEl.style.color = "#1d4ed8"; errEl.textContent = "✅ Đã nạp cấu hình & Email từ file. Nhập mật khẩu rồi bấm Đăng nhập!"; }
      if (pwEl) pwEl.focus();
    } else {
      if (errEl) { errEl.style.color = "#1d4ed8"; errEl.textContent = "✅ Đã nạp cấu hình Firebase! Nhập Email & Mật khẩu để đăng nhập."; }
      if (emailEl) emailEl.focus();
    }
    return true;
  }

  // Luồng Modal Cloud Real-time
  const dzTitle = document.getElementById("cloudProfileDzTitle");
  const dzSub = document.getElementById("cloudProfileDzSub");
  if (dzTitle) dzTitle.textContent = `✅ Đã nhận file: ${fileName || "Cau_Hinh_Cloud.json"}`;
  if (dzSub) dzSub.textContent = `Kho: ${parsed.storeId}${parsed.email ? " • Tài khoản: " + parsed.email : ""}`;

  // Nếu đang đăng nhập tài khoản khác -> đăng xuất nhẹ trước khi tự đăng nhập tài khoản mới trong file
  if (cloudUser && parsed.email && finalPw) {
    detachCloudListeners();
    try { if (fbAuth) await fbAuth.signOut(); } catch (e) { swallow(e, "04-cloud-profile-file:427"); }
    setCloudUser(null);
    setCloudConnected(false);
  }

  switchCloudModalTab("conn");
  updateCloudStatusUI();

  const emailInp = document.getElementById("cloudLoginEmail");
  const pwInp = document.getElementById("cloudLoginPassword");
  if (emailInp && parsed.email) emailInp.value = parsed.email;
  if (pwInp && finalPw) pwInp.value = finalPw;

  if (parsed.email && finalPw) {
    setCloudModalMsg(`⚡ Đã nhận diện cấu hình [${parsed.storeId}] & tài khoản [${parsed.email}] — Đang tự động đăng nhập...`, false);
    showQuickToast(`⚡ Đang tự động đăng nhập Cloud [${parsed.storeId}]...`);
    await signInFirebaseCloud();
  } else if (parsed.email) {
    setCloudModalMsg(`✅ Đã nạp cấu hình Firebase [${parsed.storeId}] & điền sẵn Email [${parsed.email}]. Nhập mật khẩu rồi bấm Đăng nhập!`, false);
    if (pwInp) pwInp.focus();
  } else {
    setCloudModalMsg(`✅ Đã nạp cấu hình Firebase [${parsed.storeId}]! Nhập Email & Mật khẩu bên dưới để đăng nhập.`, false);
    if (emailInp) emailInp.focus();
  }
  return true;
}

export function processCloudProfileFileObject(file, sourceMode) {
  if (!file) return;
  // ai cũng nạp được file để lấy Email / Mật khẩu; riêng việc ĐỔI kết nối Firebase chỉ Admin (kiểm tra trong applyCloudProfileFromText)
  const reader = new FileReader();
  reader.onload = () => {
    applyCloudProfileFromText(String(reader.result || ""), file.name || "Cau_Hinh_Cloud.json", sourceMode || "modal");
  };
  reader.onerror = () => {
    const msg = "✖ Không đọc được file cấu hình vừa chọn!";
    if (sourceMode === "gate") {
      const errEl = document.getElementById("gateCloudErr");
      if (errEl) errEl.textContent = msg;
    } else {
      setCloudModalMsg(msg, true);
    }
  };
  reader.readAsText(file, "UTF-8");
}

export function handleCloudProfileFileInput(e, sourceMode) {
  const file = e.target.files && e.target.files[0];
  e.target.value = "";
  if (!file) return;
  processCloudProfileFileObject(file, sourceMode || "modal");
}

export function saveFirebaseConfigFromUI() {
  if (blockIfStaffCloudAccount("Thay đổi cấu hình Firebase Cloud")) return;
  if (blockIfNotRegion("Lưu thay đổi cấu hình Firebase Cloud", { allowSignedOut: true })) return;
  const raw = document.getElementById("cloudConfigInput")?.value || "";
  const urlOv = document.getElementById("cloudDbUrlOverride")?.value || "";
  const sid = document.getElementById("cloudStoreIdInput")?.value || "HNI23";
  const cfg = parseFirebaseConfigInput(raw, urlOv, sid);
  if (!cfg.apiKey) {
    uiAlert("Chưa thấy trường [apiKey] trong đoạn mã firebaseConfig! Hãy copy đầy đủ từ Firebase Console → Project settings.");
    return;
  }
  if (!cfg.databaseURL || !/^https:\/\/.+\.firebase(database\.app|io\.com)/i.test(cfg.databaseURL)) {
    uiAlert("Thiếu hoặc sai định dạng [Database URL]!\nHãy vào Firebase Console → Realtime Database → copy đường link dạng:\nhttps://ten-du-an-default-rtdb.asia-southeast1.firebasedatabase.app\ndán vào ô số 2 rồi lưu lại.");
    return;
  }
  requireStaffPwForCloud("Lưu thay đổi cấu hình Firebase Cloud", async () => {
    saveCloudCfgToStorage(cfg);
    detachCloudListeners();
    setCloudUser(null);
    setCloudConnected(false);
    updateCloudStatusUI();
    setCloudSetupUnlocked(false);
    wipeCloudSetupInputsDOM();
    switchCloudModalTab("conn");
    setCloudModalMsg("✅ Đã lưu & khóa bảo mật cấu hình Firebase! Giờ hãy nhập Email & Mật khẩu bên dưới để đăng nhập.", false);
    await initCloudSyncOnBoot();
  }, { alwaysPrompt: true });
}

export function clearFirebaseConfig() {
  if (blockIfStaffCloudAccount("Xóa cấu hình Firebase Cloud")) return;
  if (blockIfNotRegion("Xóa cấu hình Firebase Cloud trên máy này", { allowSignedOut: true })) return;
  requireStaffPwForCloud("Xóa cấu hình Firebase Cloud trên thiết bị này", async () => {
    if (!(await uiConfirm("Tắt và xóa cấu hình Firebase Cloud trên thiết bị này? (Dữ liệu chốt tiền trên máy vẫn giữ nguyên)"))) return;
    detachCloudListeners();
    if (fbAuth && cloudUser) {
      try { fbAuth.signOut(); } catch (e) { swallow(e, "04-cloud-profile-file:516"); }
    }
    lsRemove(CLOUD_CFG_STORAGE_KEY);
    setCloudUser(null);
    setCloudConnected(false);
    updateCloudStatusUI();
    setCloudModalMsg("Đã xóa cấu hình Cloud trên thiết bị này.", false);
  }, { alwaysPrompt: true });
}

