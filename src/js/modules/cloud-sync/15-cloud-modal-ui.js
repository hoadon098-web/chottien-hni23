// Hộp Đồng bộ Cloud: thanh trạng thái Cloud, khóa/mở phần cài đặt, mật khẩu cho thao tác Cloud, chuyển thẻ trong hộp (tách từ 03-conflict-backup.js, V18.4).

import { getMonthKey, refreshStorageEngineBadge } from "../core/01-core-dialogs-state.js";
import { callChunkFn } from "../core/chunk-loader.js";
import { setHtml } from "../core/safe-html.js";
import { uiConfirm } from "../core/ui-dialogs.js";
import { fallbackCopyText } from "../data-mutations/08-debt-split-month-cfg.js";
import { escXml, showQuickToast } from "../core/ui-toast.js";
import { checkPwRateLimit, recordPwFail, resetPwFail } from "../print-export-storage/05-file-password.js";
import { getStaffAuthConfig, isStaffProtected, verifyStaffPasswordHash } from "../print-export-storage/06-staff-password.js";
import { cloudConnected, cloudInFlightKeys, cloudLastSyncTimeStr, cloudPushInFlight, cloudPushNeedsRetry, cloudSetupManualHide, cloudSetupUnlocked, cloudUser, pendingCloudPwAllowSession, pendingCloudPwCallback, setCloudSetupManualHide, setCloudSetupUnlocked, setPendingCloudPwAllowSession, setPendingCloudPwCallback } from "../state/cloud-sync.js";
import { db } from "../state/core.js";
import { cloudServerRole, cloudServerRoleChecked, managerPreviewStaffMode } from "../state/undo-auth-admin.js";
import { chkPrefGet, getManagerEmailsList } from "../undo-auth-admin/02-roles-login-session.js";
import { getActiveSessionsSummary, refreshActiveSessionsUI } from "../undo-auth-admin/03-device-presence.js";
import { blockIfNotRegion, getActiveStaffSelfEditIdx, hasFullManagerPrivilege, isAuthenticatedCloudManager, isRegionManager, isStaffCloudAccount, resetPwFieldAndEye } from "../undo-auth-admin/06-staff-code-unlock.js";
import { applyCloudRoleBodyClass, blockIfStaffCloudAccount, grantManagerSession, isManagerActingAsStaff, isManagerSessionActive, lockManagerSessionNow, updateManagerSessionUI } from "../undo-auth-admin/07-act-as-staff.js";
import { renderGatewayAndNotifyConfigUI } from "../undo-auth-admin/09-gateway-notify.js";
import { getCloudStoreId, getSavedCloudConfig, syncCloudSharedMachineCheckboxes } from "./02-firebase-sdk-session.js";
import { ensureConflictRecordsLoaded, pendingCloudCount, schedulePendingRecheck, trackPendingAge } from "./12-conflict-history.js";
import { swallow } from "../core/diag.js";

export function setCloudModalMsg(text, isErr) {
  const el = document.getElementById("cloudModalMsg");
  if (!el) return;
  el.style.color = isErr ? "#b91c1c" : "#15803d";
  el.textContent = text || "";
}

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

export function updateCloudStatusUI(modeText) {
  try { refreshCloudGuideTabVisibility(); } catch (e) { swallow(e, "15-cloud-modal-ui:149"); }
  const btn = document.getElementById("btnCloudSync");
  const bar = document.getElementById("cloudStatusBar");
  const barTxt = document.getElementById("cloudStatusText");
  const barAct = document.getElementById("cloudStatusActions");
  const card = document.getElementById("cloudModalStatusCard");
  const loginBox = document.getElementById("cloudLoginFormBox");
  const actBox = document.getElementById("cloudConnectedActionsBox");
  const cfg = getSavedCloudConfig();
  const storeId = getCloudStoreId(cfg);
  const pwNote = document.getElementById("cloudPwProtectNote");
  if (pwNote) {
    if (isStaffProtected()) {
      pwNote.style.color = "#166534";
      setHtml(pwNote, "🔒 4 nút thao tác Cloud (Đẩy/Tải/Xuất cấu hình/Tải bộ file đưa lên Web) &amp; tab Cấu hình/Phân quyền <strong>luôn yêu cầu Mật khẩu Nhân sự</strong> (kể cả Quản lý). Xem thử NV &amp; Đăng xuất không cần mật khẩu.");
    } else {
      pwNote.style.color = "#b45309";
      setHtml(pwNote, "💡 Chưa đặt Mật khẩu Nhân sự — hãy vào <strong>🛠️ Tính năng → 👥 Nhân sự</strong> đặt mật khẩu để tự động khóa 4 nút Cloud bên dưới.");
    }
  }

  applyCloudRoleBodyClass();
  updateManagerSessionUI();
  try { renderCloudSetupSummary(); } catch (e) { console.warn(e); }
  try { if (typeof refreshStorageEngineBadge === "function") refreshStorageEngineBadge(); } catch (e) { swallow(e, "15-cloud-modal-ui:173"); }
  try { if (typeof renderGatewayAndNotifyConfigUI === "function") renderGatewayAndNotifyConfigUI(); } catch (e) { swallow(e, "15-cloud-modal-ui:174"); }

  if (!cfg) {
    if (btn) {
      btn.className = "nav-tool-btn btn-cloud-idle";
      btn.textContent = "☁️ Cloud Real-time";
    }
    if (bar) bar.style.display = "none";
    if (card) {
      card.className = "cloud-status-card";
      setHtml(card, `Chưa cài đặt Firebase Cloud. Mở tab <strong>[⚙️ Cấu hình &amp; Phân quyền]</strong> để dán mã dự án (miễn phí) hoặc xem <strong>[📘 Hướng dẫn 5 phút]</strong>.`);
    }
    const dzBox0 = document.getElementById("cloudProfileDropZone");
    if (dzBox0) dzBox0.style.display = "block";
    if (loginBox) loginBox.style.display = "block";
    if (actBox) actBox.style.display = "none";
    try { if (typeof refreshActiveSessionsUI === "function") refreshActiveSessionsUI({ skipChipUpdate: true }); } catch (e) { swallow(e, "15-cloud-modal-ui:190"); }
    return;
  }
  const mgrList = getManagerEmailsList();
  const roleHintEl = document.getElementById("cloudRoleSummaryHint");
  if (roleHintEl) {
    const hasUidRole = !!(cloudUser && (cloudServerRole === "region" || cloudServerRole === "manager" || cloudServerRole === "staff"));
    if (hasUidRole) {
      roleHintEl.textContent = `✅ Tài khoản này: ${cloudServerRole === "region" ? "🌐 Admin" : (cloudServerRole === "manager" ? "👑 Quản lý" : "👤 Nhân viên quầy")} (đã cấp trên Firebase).`;
    } else if (cloudUser && cloudServerRoleChecked) {
      roleHintEl.textContent = "⚠️ Tài khoản này chưa được cấp quyền. Copy UID bên dưới và thêm vào roles trên Firebase.";
    } else if (cloudUser) {
      roleHintEl.textContent = mgrList.length
        ? `ℹ️ Đang dùng cách cũ theo email: ${mgrList.includes(String(cloudUser.email||"").toLowerCase()) ? "👑 Quản lý" : "👤 Nhân viên quầy"}.`
        : "ℹ️ Chưa xác định được quyền. Tạm chạy chế độ Nhân viên quầy.";
    } else {
      roleHintEl.textContent = "ℹ️ Đăng nhập để xem quyền của tài khoản.";
    }
    const legacyBox = document.getElementById("cloudLegacyEmailBox");
    if (legacyBox) legacyBox.style.display = hasUidRole && !mgrList.length ? "none" : "";
  }
  document.querySelectorAll(".js-store-id-text").forEach(el => { el.textContent = (typeof storeId !== "undefined" && storeId) ? storeId : "Mã kho"; });
  const uidEl = document.getElementById("cloudMyUidText");
  if (uidEl) uidEl.textContent = (cloudUser && cloudUser.uid) ? cloudUser.uid : "";

  if (cloudUser) {
    const isOnlineNow = cloudConnected && navigator.onLine;
    const isStaffRole = isStaffCloudAccount();
    // ô Cloud chỉ là TRẠNG THÁI (ai đang đăng nhập) — tách hẳn khỏi nút 🔄 chuyển vai trò để không nhầm
    const roleTag = getCloudRoleTagHtml();
    const pendingCnt = pendingCloudCount();
    const sending = !!(cloudPushInFlight || cloudInFlightKeys.size > 0);
    const staleMin = managerPreviewStaffMode ? 0 : trackPendingAge();
    schedulePendingRecheck(() => updateCloudStatusUI());
    ensureConflictRecordsLoaded();
    if (btn) {
      if (managerPreviewStaffMode) {
        btn.className = "nav-tool-btn btn-cloud-warn";
        setHtml(btn, `🔬 Test NV (Tạm dừng Cloud)`);
      } else {
        const st = !isOnlineNow ? "off" : ((pendingCnt > 0 || sending || cloudPushNeedsRetry) ? "wait" : "ok");
        btn.className = "nav-tool-btn btn-cloud-live cloud-st-" + st + (staleMin > 0 ? " cloud-st-stale" : "");
        setHtml(btn, cloudChipHtml(st, pendingCnt, roleTag, sending, storeId, staleMin));
      }
      btn.title = isOnlineNow
        ? `Đang đồng bộ thời gian thực [${storeId}]${cloudLastSyncTimeStr ? " • Lần cuối: " + cloudLastSyncTimeStr : ""}${pendingCnt > 0 ? " • Chờ gửi: " + pendingCnt : ""}`
        : `Đang mất mạng — Dữ liệu lưu tạm trên máy${pendingCnt > 0 ? " (" + pendingCnt + " thay đổi chờ gửi Cloud)" : ""}`;
    }
    if (bar && barTxt && barAct) {
      if (isOnlineNow && !modeText) {
        bar.style.display = "none";
      } else {
        bar.style.display = "flex";
        bar.className = "no-print cloud-banner-bar " + (isOnlineNow ? "is-live" : "is-offline");
        barTxt.textContent = modeText || `🟠 Đang mất mạng — Lưu tạm trên máy [${storeId}], tự đồng bộ khi có Internet`;
        setHtml(barAct, `<button type="button" class="btn-white btn-sm" style="border:1px solid #cbd5e1;" data-act-click="openCloudSyncModal()">⚙️ Quản lý Cloud</button>`);
      }
    }
    if (card) {
      const rolePill = isStaffRole
        ? `<span class="role-badge-pill is-staff">👤 Nhân viên quầy</span>`
        : (isRegionManager() ? `<span class="role-badge-pill is-region">🌐 Admin</span>` : `<span class="role-badge-pill is-manager">👑 Quản lý cửa hàng</span>`);
      card.className = "cloud-status-card " + (isOnlineNow ? "is-live" : "is-warn");
      const hideSecrets = shouldMaskCloudSecrets();
      const projDisp = hideSecrets ? "•••••••• (đã ẩn bảo mật)" : (cfg.projectId || cfg.databaseURL);
      const emailDisp = hideSecrets ? maskEmailForDisplay(cloudUser.email || "") : (cloudUser.email || "");
      setHtml(card, isOnlineNow
        ? `<span class="st-dot" aria-hidden="true"></span><strong>Đang đồng bộ thời gian thực</strong> &nbsp; ${rolePill}<br/>• Kho dữ liệu: <strong>${escXml(storeId)}</strong> &nbsp;|&nbsp; Dự án: <strong>${escXml(projDisp)}</strong><br/>• Tài khoản đang đăng nhập: <strong>${escXml(emailDisp)}</strong>${cloudLastSyncTimeStr ? `<br/>• Lần đồng bộ gần nhất: <strong>${escXml(cloudLastSyncTimeStr)}</strong>` : ""}${isStaffRole ? `<br/><span style="color:#0369a1; font-weight:600;">🛡️ Quyền Nhân viên quầy: Sau khi xác nhận Mã NV ERP, chỉ chỉnh sửa được cột của mình ở Bảng I và chỉ hiển thị Bảng kê tiền nộp của riêng bạn ở Mục II (đã ẩn Mục III–V &amp; các nút Quản trị).</span>` : ""}`
        : `<span class="st-dot st-dot--warn" aria-hidden="true"></span><strong>Đã đăng nhập (${escXml(emailDisp)}) — Đang chờ kết nối Internet</strong> ${rolePill}<br/>Bạn cứ nhập liệu bình thường, dữ liệu đang được lưu tạm trên máy và sẽ tự đẩy lên Cloud khi có mạng.`);
    }
    const dzBox = document.getElementById("cloudProfileDropZone");
    if (dzBox) dzBox.style.display = "none";
    if (loginBox) loginBox.style.display = "none";
    if (actBox) actBox.style.display = "block";
    try { if (typeof refreshActiveSessionsUI === "function") refreshActiveSessionsUI({ skipChipUpdate: true }); } catch (e) { swallow(e, "15-cloud-modal-ui:264"); }
  } else {
    if (btn) {
      btn.className = "nav-tool-btn btn-cloud-warn";
      btn.textContent = `🔑 Đăng nhập Cloud (${storeId})`;
    }
    if (bar && barTxt && barAct) {
      bar.style.display = "flex";
      bar.className = "no-print cloud-banner-bar is-offline";
      barTxt.textContent = `☁️ Đã cấu hình Firebase [${storeId}] — Bấm đăng nhập để bật đồng bộ dữ liệu thời gian thực giữa các máy:`;
      setHtml(barAct, `<button type="button" class="btn-blue btn-sm" data-act-click="openCloudSyncModal()">🔑 Đăng nhập Cloud</button>`);
    }
    if (card) {
      const projDisp = shouldMaskCloudSecrets() ? "đã ẩn bảo mật" : (cfg.projectId || cfg.databaseURL);
      card.className = "cloud-status-card is-warn";
      setHtml(card, `🔑 <strong>Đã lưu cấu hình Firebase [${escXml(storeId)}]</strong> (${escXml(projDisp)}).<br/>Hãy đăng nhập bằng Email &amp; Mật khẩu đã tạo trên Firebase Authentication (hoặc kéo thả File Cấu Hình Cloud vào khung bên dưới).`);
    }
    const dzBox = document.getElementById("cloudProfileDropZone");
    if (dzBox) dzBox.style.display = "block";
    if (loginBox) loginBox.style.display = "block";
    if (actBox) actBox.style.display = "none";
    try { if (typeof refreshActiveSessionsUI === "function") refreshActiveSessionsUI({ skipChipUpdate: true }); } catch (e) { swallow(e, "15-cloud-modal-ui:285"); }
  }
}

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

// khóa lại khung cấu hình Cloud và xóa các ô đang hiện (gọi từ ngoài thư mục 07-cloud-sync khi hết phiên Quản lý).
export function lockCloudSetupPanel() {
  setCloudSetupUnlocked(false);
  wipeCloudSetupInputsDOM();
}

export function wipeCloudSetupInputsDOM() {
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

export async function unlockCloudSetupPanel() {
  if (blockIfStaffCloudAccount("Xem & chỉnh sửa Cấu hình dự án Firebase Cloud")) return;
  if (blockIfNotRegion("Xem & chỉnh sửa Cấu hình và Phân quyền Firebase Cloud", { allowSignedOut: true })) return;
  if (isStaffProtected()) {
    requireStaffPwForCloud("Mở khóa xem & chỉnh sửa Cấu hình và Phân quyền Firebase Cloud", () => {
      setCloudSetupManualHide(false);
      setCloudSetupUnlocked(true);
      renderCloudSetupLockState();
      updateCloudStatusUI();
      showQuickToast("🔓 Đã mở khóa xem Cấu hình & Phân quyền Firebase!");
    }, { alwaysPrompt: true });
    return;
  }
  if (!(await uiConfirm("⚠️ Bạn chưa đặt Mật khẩu Nhân sự!\n\nXác nhận tạm hiện thông tin cấu hình & phân quyền dự án Firebase ngay bây giờ?"))) {
    return;
  }
  setCloudSetupManualHide(false);
  setCloudSetupUnlocked(true);
  renderCloudSetupLockState();
  updateCloudStatusUI();
}

export function lockCloudSetupPanelNow() {
  setCloudSetupUnlocked(false);
  setCloudSetupManualHide(true);
  wipeCloudSetupInputsDOM();
  if (!isAuthenticatedCloudManager() && isManagerSessionActive()) {
    lockManagerSessionNow(true);
  }
  renderCloudSetupLockState();
  updateCloudStatusUI();
  showQuickToast("🔒 Đã ẩn thông tin cấu hình dự án Firebase!");
}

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

export function openCloudSyncModal() {
  try { syncCloudSharedMachineCheckboxes(); } catch (e) { swallow(e, "15-cloud-modal-ui:490"); }
  const cfg = getSavedCloudConfig();
  setCloudSetupManualHide(false);
  setCloudSetupUnlocked(false);
  wipeCloudSetupInputsDOM();
  if (cfg) {
    switchCloudModalTab("conn");
  } else {
    switchCloudModalTab("setup");
  }
  const cpTitle = document.getElementById("cloudProfileDzTitle");
  const cpSub = document.getElementById("cloudProfileDzSub");
  if (cpTitle) cpTitle.textContent = "⚡ Kéo thả hoặc bấm chọn File Cấu Hình Cloud (.json / .txt)";
  if (cpSub) cpSub.textContent = "Tự động nhận diện mã Firebase + Email + Mật khẩu & đăng nhập đồng bộ ngay trong 1 chạm";
  setCloudModalMsg("", false);
  updateCloudStatusUI();
  refreshCloudGuideTabVisibility();
  document.getElementById("cloudSyncModal").classList.add("open");
}

export function closeCloudSyncModal() {
  setCloudSetupUnlocked(false);
  wipeCloudSetupInputsDOM();
  document.getElementById("cloudSyncModal").classList.remove("open");
}

export function copyFirebaseRules() {
  const txt = document.getElementById("firebaseRulesPreview")?.textContent || "";
  if (navigator.clipboard && navigator.clipboard.writeText) {
    navigator.clipboard.writeText(txt)
      .then(() => showQuickToast("📋 Đã copy Rules bảo mật Firebase!"))
      .catch(() => fallbackCopyText(txt));
  } else {
    fallbackCopyText(txt);
  }
}
