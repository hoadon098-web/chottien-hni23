// @chunk admin
// Phần 2 của 04-cloud-profile-file.js (V22.0: tách để mỗi file dưới 450 dòng code). File này chỉ import từ file gốc, file gốc không import ngược lại.
import { getSavedCloudConfig, saveCloudCfgToStorage } from "../core/cloud-config.js";
import { lsRemove, swallow } from "../core/diag.js";
import { isRealStaffAccount, isStaffCloudAccount } from "../core/session-role.js";
import { uiAlert, uiConfirm, uiPrompt } from "../core/ui-dialogs.js";
import { showQuickToast } from "../core/ui-toast.js";
import { checkPwRateLimit, recordPwFail, resetPwFail } from "../core/pw-rate-limit.js";
import { isStaffProtected } from "../core/staff-protect.js";
import { CLOUD_CFG_STORAGE_KEY } from "../pure/app-keys.js";
import { sha256Hex, timingSafeEqual } from "../pure/password-hash.js";
import { cloudSetupUnlocked } from "../state/cloud-sync.js";
import { noteCloudDisconnected, relockCloudSetup } from "../cloud-sync/05c-session-doors.js";
import { cloudUser, setCloudUser } from "../state/session.js";
import { getManagerEmailsList } from "../core/manager-emails.js";
import { saveManagerEmailsList } from "../cloud-sync/04-cloud-role-class.js";
import { blockIfNotRegion, blockIfStaffCloudAccount, isRegionManager } from "../core/manager-guard.js";
import { parseFirebaseConfigInput } from "../cloud-sync/02-firebase-sdk-session.js";
import { decryptCloudSecretWithPinV2, parseCloudProfileText, unxorCloudSecretWithPin } from "../cloud-sync/04-cloud-profile-file.js";
import { requireStaffPwForCloud } from "../core/cloud-action-pw.js";
import { signInFirebaseCloud, submitCloudGateLogin } from "./05-submit-cloud-gate-login.js";
import { signOutFirebaseCloud } from "./05-login-gate-signout-p2.js";
import { shouldRequireCloudLoginGate } from "../core/cloud-login-memo.js";
import { detachCloudListeners } from "../cloud-sync/06-remote-apply.js";
import { initCloudSyncOnBoot } from "./08-cloud-auth-boot.js";
import { setCloudModalMsg, switchCloudModalTab, wipeCloudSetupInputsDOM } from "../cloud-sync/15-cloud-modal-ui.js";
import { updateCloudStatusUI } from "../cloud-sync/15-update-cloud-status-ui.js";

/**
 * @param {string} rawText
 * @param {string} fileName
 * @param {string} sourceMode
 */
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
  const cfgBefore = getSavedCloudConfig();
  let cfgSaved = false;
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
      cfgSaved = true;
      if (sourceMode !== "gate") {
        relockCloudSetup();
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

  // V27.3: đang đăng nhập tài khoản khác -> đăng xuất đủ bước (gửi nốt số, hỏi khi còn số chưa gửi, dọn dữ liệu của người cũ) rồi mới vào tài khoản trong file.
  if (cloudUser && parsed.email && finalPw) {
    if (!(await signOutFirebaseCloud("", { silent: true, toastMsg: "🔒 Đã đăng xuất tài khoản cũ" }))) {
      if (cfgBefore && cfgSaved) saveCloudCfgToStorage(cfgBefore);
      setCloudModalMsg("Chưa đổi tài khoản: máy này còn số chưa gửi lên Cloud.", true);
      return false;
    }
    if (document.body.classList.contains("cloud-gate-locked")) return await applyCloudProfileFromText(rawText, fileName, "gate");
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
/**
 * @param {File} file
 * @param {string} sourceMode
 */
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
/**
 * @param {Event & { target: HTMLInputElement }} e
 * @param {string} sourceMode
 */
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
    if (cloudUser && !(await signOutFirebaseCloud("", { silent: true }))) return; // V27.3: còn số chưa gửi và chọn ở lại -> chưa đổi cấu hình
    saveCloudCfgToStorage(cfg);
    detachCloudListeners();
    setCloudUser(null);
    noteCloudDisconnected();
    updateCloudStatusUI();
    relockCloudSetup();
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
    const kept = shouldRequireCloudLoginGate() ? "Máy này sẽ đăng xuất và xóa số liệu trên máy; số trên Cloud vẫn giữ nguyên" : "Dữ liệu chốt tiền trên máy vẫn giữ nguyên";
    if (!(await uiConfirm(`Tắt và xóa cấu hình Firebase Cloud trên thiết bị này? (${kept})`))) return;
    if (cloudUser && !(await signOutFirebaseCloud("", { silent: true }))) return;
    detachCloudListeners();
    lsRemove(CLOUD_CFG_STORAGE_KEY);
    setCloudUser(null);
    noteCloudDisconnected();
    updateCloudStatusUI();
    setCloudModalMsg("Đã xóa cấu hình Cloud trên thiết bị này.", false);
  }, { alwaysPrompt: true });
}
