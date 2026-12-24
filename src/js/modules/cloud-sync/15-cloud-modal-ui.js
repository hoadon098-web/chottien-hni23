// Hộp Đồng bộ Cloud: thanh trạng thái Cloud, khóa/mở phần cài đặt, mật khẩu cho thao tác Cloud, chuyển thẻ trong hộp (tách từ 03-conflict-backup.js, V18.4).
import { callChunkFn } from "../core/chunk-loader.js";
import { getCloudStoreId, getSavedCloudConfig } from "../core/cloud-config.js";
import { swallow } from "../core/diag.js";
import { setHtml } from "../core/safe-html.js";
import { isStaffCloudAccount } from "../core/session-role.js";
import { escXml } from "../core/ui-toast.js";
import { isStaffProtected } from "../core/staff-protect.js";
import { cloudConnected, cloudSetupManualHide, cloudSetupUnlocked } from "../state/cloud-sync.js";
import { cloudUser } from "../state/session.js";
import { getManagerEmailsList } from "../core/manager-emails.js";
import { isRegionManager } from "../core/manager-guard.js";
import { renderGatewayAndNotifyConfigUI } from "../notify/09-gateway-notify.js";

/**
 * @param {string} text
 * @param {boolean} isErr
 */
export function setCloudModalMsg(text, isErr) {
  const el = document.getElementById("cloudModalMsg");
  if (!el) return;
  el.style.color = isErr ? "#b91c1c" : "#15803d";
  el.textContent = text || "";
}

export function renderCloudSetupSummary() {
  const cfg = getSavedCloudConfig();
  const storeId = getCloudStoreId(cfg);
  const sumEl = document.getElementById("cloudSetupSummary");
  if (sumEl) {
    if (cfg && (cfg.projectId || cfg.databaseURL)) {
      const online = !!(cloudUser && cloudConnected && navigator.onLine);
      setHtml(sumEl, `<b>Trạng thái</b><span>${online ? '<span class="st-dot" aria-hidden="true"></span>Đang kết nối' : (cloudUser ? '<span class="st-dot st-dot--warn" aria-hidden="true"></span>Mất mạng, lưu tạm trên máy' : '<span class="st-dot st-dot--off" aria-hidden="true"></span>Chưa đăng nhập')}</span>`
        + `<b>Dự án</b><span>${escXml(cfg.projectId || "(chưa có)")}</span>`
        + `<b>Mã kho</b><span>${escXml(storeId)}</span>`
        + (cloudUser && cloudUser.email ? `<b>Tài khoản</b><span>${escXml(cloudUser.email)}</span>` : ""));
    } else {
      setHtml(sumEl, `<span class="u-gc-1--1_c-b45309_fw-600">⚠️ Máy này chưa kết nối Firebase. Bấm "Thay đổi kết nối" để dán mã.</span>`);
    }
  }
  const editBox = document.getElementById("cloudSetupEditBox");
  if (editBox && !(cfg && (cfg.projectId || cfg.databaseURL))) editBox.open = true;
  const roleHintEl0 = document.getElementById("cloudRoleSummaryHint");
  if (roleHintEl0 && !cfg) roleHintEl0.textContent = "ℹ️ Kết nối Firebase và đăng nhập để xem quyền.";
}

/**
 * @param {string} email
 */
export function maskEmailForDisplay(email) {
  const s = String(email || "").trim();
  const at = s.indexOf("@");
  if (at <= 1) return s ? "••••" : "";
  const local = s.slice(0, at);
  const domain = s.slice(at);
  const head = local.slice(0, Math.min(2, local.length));
  return head + "***" + domain;
}

export function shouldMaskCloudSecrets() {
  const cfg = getSavedCloudConfig();
  if (!cfg) return false;
  if (isStaffCloudAccount()) return true;
  if (cloudSetupManualHide) return true;
  return !cloudSetupUnlocked;
}

export function wipeCloudSetupInputsDOM() {
  /** @param {string} id */
  const setEmpty = (id) => {
    const el = document.getElementById(id);
    if (el) el.value = "";
  };
  setEmpty("cloudConfigInput");
  setEmpty("cloudDbUrlOverride");
  setEmpty("cloudStoreIdInput");
  setEmpty("cloudManagerEmailsInput");
}

export function populateCloudSetupInputsDOM() {
  const cfg = getSavedCloudConfig();
  const cfgInp = document.getElementById("cloudConfigInput");
  const urlInp = document.getElementById("cloudDbUrlOverride");
  const sidInp = document.getElementById("cloudStoreIdInput");
  const mgrInp = document.getElementById("cloudManagerEmailsInput");
  if (mgrInp) mgrInp.value = getManagerEmailsList().join(", ");
  if (cfg) {
    const cleanForDisplay = { ...cfg };
    delete cleanForDisplay.storeId;
    delete cleanForDisplay.requireCloudLogin;
    delete cleanForDisplay.appCheckDebugToken;
    if (cfgInp) cfgInp.value = JSON.stringify(cleanForDisplay, null, 2);
    if (urlInp) urlInp.value = cfg.databaseURL || "";
    if (sidInp) sidInp.value = getCloudStoreId(cfg);
  } else {
    if (cfgInp) cfgInp.value = "";
    if (urlInp) urlInp.value = "";
    if (sidInp) sidInp.value = "HNI23";
  }
}

export function renderCloudSetupLockState() {
  const shield = document.getElementById("cloudSetupLockShield");
  const wrap = document.getElementById("cloudSetupFieldsWrap");
  const bar = document.getElementById("cloudSetupUnlockedBar");
  if (!shield || !wrap) return;

  const cfg = getSavedCloudConfig();
  const storeId = getCloudStoreId(cfg);

  // Chưa cấu hình bao giờ -> mở trống cho lần cài đặt đầu tiên
  if (!cfg) {
    shield.style.display = "none";
    setHtml(shield, "");
    wrap.style.display = "block";
    if (bar) bar.style.display = "none";
    populateCloudSetupInputsDOM();
    return;
  }

  // Tài khoản Nhân viên quầy -> khóa tuyệt đối + xóa trắng DOM
  if (isStaffCloudAccount()) {
    wipeCloudSetupInputsDOM();
    wrap.style.display = "none";
    shield.className = "cloud-lock-shield";
    shield.style.display = "block";
    setHtml(shield, `
      <div class="cls-icon">🛡️</div>
      <div class="cls-title">Cấu hình dự án Firebase đã bị khóa với tài khoản Nhân viên quầy</div>
      <div class="cls-desc">Chỉ tài khoản Firebase Quản lý mới được phép xem hoặc thay đổi <code>firebaseConfig</code>, <code>Database URL</code> và phân quyền.</div>
    `);
    return;
  }

  // Đang khóa bảo mật (chưa xác thực Quản lý)
  if (shouldMaskCloudSecrets()) {
    wipeCloudSetupInputsDOM();
    wrap.style.display = "none";
    shield.style.display = "block";
    const hasMgrPw = isStaffProtected();
    shield.className = "cloud-lock-shield" + (hasMgrPw ? "" : " is-warn-no-pw");
    if (hasMgrPw) {
      setHtml(shield, `
        <div class="cls-icon">🔒</div>
        <div class="cls-title">Thông tin dự án Firebase đang được khóa bảo mật</div>
        <div class="cls-desc">
          Toàn bộ <strong>firebaseConfig (apiKey, authDomain, appId)</strong>, <strong>Database URL</strong>, <strong>Mã kho</strong> và <strong>Phân quyền Email Quản lý</strong> luôn bị khóa ẩn — bắt buộc nhập <strong>Mật khẩu Nhân sự</strong> mỗi lần mở xem (kể cả khi đang đăng nhập tài khoản Quản lý). Admin thì mở thẳng.
        </div>
        <div class="cls-meta-pills">
          <span class="cls-pill">🏪 Kho: ${escXml(storeId)}</span>
          <span class="cls-pill">🔑 apiKey: ••••••••••••</span>
          <span class="cls-pill">🌐 Database URL: ••••••••••••</span>
        </div>
        <button type="button" class="btn-blue" data-act-click="unlockCloudSetupPanel()">🔓 ${isRegionManager() ? "Mở khóa" : "Nhập Mật khẩu Nhân sự để mở khóa"} xem &amp; chỉnh sửa</button>
      `);
    } else {
      setHtml(shield, `
        <div class="cls-icon">🛡️</div>
        <div class="cls-title">Đang tạm ẩn cấu hình dự án Firebase (chưa đặt mật khẩu quản lý)</div>
        <div class="cls-desc">
          Thông tin dự án đang được che tạm để tránh nhân viên nhìn thấy khi bấm nhầm. Để <strong>khóa cứng bằng mật khẩu</strong> (bắt buộc nhập MK Quản lý mới xem/xuất được cấu hình), hãy đặt Mật khẩu Quản lý ngay!
        </div>
        <div class="cls-meta-pills">
          <span class="cls-pill">🏪 Kho: ${escXml(storeId)}</span>
          <span class="cls-pill">🔑 apiKey: ••••••••••••</span>
          <span class="cls-pill">🌐 Database URL: ••••••••••••</span>
        </div>
        <div class="u-d-flex_g-8px_jc-center_fw-wrap">
          <button type="button" class="btn-amber" data-act-click="openStaffPwModal()">🔒 Đặt Mật khẩu Quản lý ngay (Khuyên dùng)</button>
          <button type="button" class="btn-white u-b-1px-solid-cbd5e1_c-334155" data-act-click="unlockCloudSetupPanel()">👁️ Tạm hiện cấu hình (chỉ lần này)</button>
        </div>
      `);
    }
    return;
  }

  // Đã mở khóa hợp lệ -> nạp dữ liệu vào các ô & hiển thị thanh khóa nhanh
  shield.style.display = "none";
  setHtml(shield, "");
  wrap.style.display = "block";
  if (bar) bar.style.display = "flex";
  populateCloudSetupInputsDOM();
}

/**
 * @param {string} tabKey
 */
export function switchCloudModalTab(tabKey) {
  if (tabKey === "setup" && isStaffCloudAccount()) tabKey = "conn";
  if (tabKey === "setup" && cloudUser && cloudUser.email && !isRegionManager()) tabKey = "conn"; // chỉ Admin
  if (tabKey === "setup" && isRegionManager()) setTimeout(() => { renderGatewayAndNotifyConfigUI(); Promise.resolve(callChunkFn("admin", "loadRegionRolesList")).catch(() => {}); }, 0);
  ["conn", "setup", "guide"].forEach(k => {
    const pane = document.getElementById("cloudTab" + k.charAt(0).toUpperCase() + k.slice(1));
    const btn = document.getElementById("btnCloudTab" + k.charAt(0).toUpperCase() + k.slice(1));
    if (pane) pane.style.display = (k === tabKey) ? "block" : "none";
    if (btn) btn.classList.toggle("active", k === tabKey);
  });
  if (tabKey === "setup") {
    renderCloudSetupLockState();
  }
}

// tab Hướng dẫn Netlify + Firebase chỉ hiện khi CHƯA có cấu hình Cloud hoặc CHƯA đăng nhập
export function refreshCloudGuideTabVisibility() {
  const btn = document.getElementById("btnCloudTabGuide");
  if (!btn) return;
  let need = true;
  try { need = !getSavedCloudConfig() || !(cloudUser && cloudUser.email); } catch (e) { swallow(e, "15-cloud-modal-ui:483"); }
  btn.style.display = need ? "inline-block" : "none";
  const g = document.getElementById("cloudTabGuide");
  if (!need && g && g.style.display !== "none") switchCloudModalTab("conn");
}
