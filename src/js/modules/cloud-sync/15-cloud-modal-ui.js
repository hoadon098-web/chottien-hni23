// Hộp Đồng bộ Cloud: thanh trạng thái Cloud, khóa/mở phần cài đặt, mật khẩu cho thao tác Cloud, chuyển thẻ trong hộp (tách từ 03-conflict-backup.js, V18.4).

import { getMonthKey } from "../core/01-core-dialogs-state.js";
import { callChunkFn } from "../core/chunk-loader.js";
import { setHtml } from "../core/safe-html.js";
import { getStaffAuthConfig, isStaffProtected, verifyStaffPasswordHash } from "../print-export-storage/06-staff-password.js";
import { escXml } from "../core/ui-toast.js";
import { checkPwRateLimit, recordPwFail, resetPwFail } from "../print-export-storage/05-file-password.js";
import { cloudConnected, cloudSetupManualHide, cloudSetupUnlocked, cloudUser, pendingCloudPwAllowSession, pendingCloudPwCallback, setPendingCloudPwAllowSession, setPendingCloudPwCallback } from "../state/cloud-sync.js";
import { db } from "../state/core.js";
import { chkPrefGet, getManagerEmailsList } from "../undo-auth-admin/02-roles-login-session.js";
import { getActiveSessionsSummary } from "../undo-auth-admin/03-device-presence.js";
import { getActiveStaffSelfEditIdx, isStaffCloudAccount, resetPwFieldAndEye } from "../undo-auth-admin/06-staff-code-unlock.js";
import { hasFullManagerPrivilege, isRegionManager } from "../undo-auth-admin/06-staff-code-unlock-p2.js";
import { blockIfStaffCloudAccount, isManagerActingAsStaff } from "../undo-auth-admin/07-act-as-staff.js";
import { grantManagerSession } from "../undo-auth-admin/07-act-as-staff-p2.js";
import { getCloudStoreId, getSavedCloudConfig } from "./02-firebase-sdk-session.js";
import { swallow } from "../core/diag.js";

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

/**
 * @param {any} actionLabel
 * @param {any} onVerified
 * @param {any} [opts]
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

export function submitCloudActionPw() {
  const staffCfg = getStaffAuthConfig();
  if (!staffCfg || !staffCfg.hash) {
    const cb = pendingCloudPwCallback;
    closeCloudActionPwModal();
    if (typeof cb === "function") cb();
    return;
  }
  const waitSec = checkPwRateLimit("staff_pw");
  if (waitSec > 0) {
    document.getElementById("cloudActionPwErr").textContent = `⏳ Nhập sai quá nhiều lần — vui lòng đợi ${waitSec} giây!`;
    return;
  }
  const inp = document.getElementById("cloudActionPwInput");
  const entered = inp ? inp.value : "";
  if (!verifyStaffPasswordHash(entered, staffCfg.salt, staffCfg.hash)) {
    const f = recordPwFail("staff_pw");
    document.getElementById("cloudActionPwErr").textContent = f.locked
      ? "🔒 Nhập sai 5 lần liên tiếp — tạm khóa trong 30 giây!"
      : `✖ Mật khẩu Quản lý / Nhân sự không đúng (còn ${f.failsLeft} lần thử)!`;
    if (inp) inp.select();
    return;
  }
  resetPwFail("staff_pw");
  const keepSession = pendingCloudPwAllowSession && !!(document.getElementById("chkRememberManagerSession")?.checked);
  if (keepSession) {
    grantManagerSession();
  }
  const cb = pendingCloudPwCallback;
  closeCloudActionPwModal();
  if (typeof cb === "function") cb();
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
      setHtml(sumEl, `<span style="grid-column:1/-1; color:#b45309; font-weight:600;">⚠️ Máy này chưa kết nối Firebase. Bấm "Thay đổi kết nối" để dán mã.</span>`);
    }
  }
  const editBox = document.getElementById("cloudSetupEditBox");
  if (editBox && !(cfg && (cfg.projectId || cfg.databaseURL))) editBox.open = true;
  const roleHintEl0 = document.getElementById("cloudRoleSummaryHint");
  if (roleHintEl0 && !cfg) roleHintEl0.textContent = "ℹ️ Kết nối Firebase và đăng nhập để xem quyền.";
}

// Ô trạng thái Cloud — chấm nhấp nháy theo trạng thái thật: XANH = online đã đồng bộ • VÀNG = đang chờ / đang gửi • ĐỎ = mất kết nối
export function getCloudRoleTagHtml() {
  const isStaffRole = isStaffCloudAccount();
  const idx = isStaffRole ? getActiveStaffSelfEditIdx() : -1;
  const nm = (idx >= 0 && db[getMonthKey()]?.staff?.[idx]?.name) ? db[getMonthKey()].staff[idx].name : "";
  return isManagerActingAsStaff() ? `QL làm thay: ${escXml(nm || "NV")}` : (isStaffRole ? `NV: ${escXml(nm || "Quầy")}` : (isRegionManager() ? "Admin" : "Quản lý"));
}

/**
 * @param {string} st
 * @param {number} pendingCnt
 * @param {string} roleTag
 * @param {boolean} sending
 * @param {string} [storeIdOpt]
 * @param {number} [staleMinOpt]
 */
export function cloudChipHtml(st, pendingCnt, roleTag, sending, storeIdOpt, staleMinOpt) {
  const staleTxt = staleMinOpt > 0 ? ` · ${staleMinOpt} phút` : "";
  const label = st === "ok" ? "Đã đồng bộ" : (st === "off" ? `Mất kết nối${pendingCnt > 0 ? " · chờ gửi " + pendingCnt : ""}${staleTxt}` : (sending ? "Đang gửi…" : (staleMinOpt > 0 ? `Chưa gửi được ${pendingCnt}${staleTxt}` : `Chờ gửi ${pendingCnt}`)));
  const sid = storeIdOpt || ((typeof getCloudStoreId === "function" && typeof getSavedCloudConfig === "function") ? getCloudStoreId(getSavedCloudConfig()) : "") || "";
  let onlinePart = "";
  if (typeof isStaffCloudAccount === "function" && !isStaffCloudAccount() && typeof getActiveSessionsSummary === "function") {
    const sum = getActiveSessionsSummary();
    if (sum && sum.onlineDeviceCount > 0) onlinePart = ` · <span class="st-dot" aria-hidden="true"></span>${sum.onlineDeviceCount} online`;
  }
  return `<span class="cloud-dot" aria-hidden="true"></span><span class="cloud-chip-txt"><b>☁️ ${sid ? `<span class="cloud-sid">${escXml(sid)}</span><span class="cloud-sep"> · </span>` : ""}<span class="cloud-st-txt">${label}</span></b><small>Đăng nhập: ${roleTag}${onlinePart}</small></span>`;
}

/**
 * @param {any} email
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
  const setEmpty = (/** @type {string} */ id) => {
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
          Toàn bộ <strong>firebaseConfig (apiKey, authDomain, appId)</strong>, <strong>Database URL</strong>, <strong>Mã kho</strong> và <strong>Phân quyền Email Quản lý</strong> luôn bị khóa ẩn — bắt buộc nhập <strong>Mật khẩu Nhân sự</strong> mỗi lần mở xem (kể cả khi đang đăng nhập tài khoản Quản lý).
        </div>
        <div class="cls-meta-pills">
          <span class="cls-pill">🏪 Kho: ${escXml(storeId)}</span>
          <span class="cls-pill">🔑 apiKey: ••••••••••••</span>
          <span class="cls-pill">🌐 Database URL: ••••••••••••</span>
        </div>
        <button type="button" class="btn-blue" data-act-click="unlockCloudSetupPanel()">🔓 Nhập Mật khẩu Nhân sự để mở khóa xem &amp; chỉnh sửa</button>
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
        <div style="display:flex; gap:8px; justify-content:center; flex-wrap:wrap;">
          <button type="button" class="btn-amber" data-act-click="openStaffPwModal()">🔒 Đặt Mật khẩu Quản lý ngay (Khuyên dùng)</button>
          <button type="button" class="btn-white" style="border:1px solid #cbd5e1; color:#334155;" data-act-click="unlockCloudSetupPanel()">👁️ Tạm hiện cấu hình (chỉ lần này)</button>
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
  if (tabKey === "setup" && isRegionManager()) setTimeout(() => { Promise.resolve(callChunkFn("admin", "loadRegionRolesList")).catch(() => {}); }, 0);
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
  btn.style.display = need ? "" : "none";
  const g = document.getElementById("cloudTabGuide");
  if (!need && g && g.style.display !== "none") switchCloudModalTab("conn");
}
