// V22.1: tách từ 15-cloud-modal-ui-p2.js, 15-cloud-modal-ui.js để các module không còn vòng phụ thuộc (bỏ cổng core/ports.js).
// Gồm: updateCloudStatusUI, lockCloudSetupPanelNow, submitCloudActionPw, cloudChipHtml
import { refreshStorageEngineBadge } from "../core/01-core-dialogs-state.js";
import { getCloudStoreId, getSavedCloudConfig } from "../core/cloud-config.js";
import { swallow } from "../core/diag.js";
import { setHtml } from "../core/safe-html.js";
import { isStaffCloudAccount } from "../core/session-role.js";
import { onSignal } from "../core/signals.js";
import { escXml, showQuickToast } from "../core/ui-toast.js";
import { checkPwRateLimit, recordPwFail, resetPwFail } from "../print-export-storage/05-file-password.js";
import { getStaffAuthConfig, isStaffProtected } from "../print-export-storage/06-is-staff-protected.js";
import { verifyStaffPasswordHash } from "../print-export-storage/06-staff-password.js";
import { cloudConnected, cloudInFlightKeys, cloudLastSyncTimeStr, cloudPushInFlight, cloudPushNeedsRetry, cloudUser, pendingCloudPwAllowSession, pendingCloudPwCallback, setCloudSetupManualHide, setCloudSetupUnlocked } from "../state/cloud-sync.js";
import { cloudServerRole, cloudServerRoleChecked, managerPreviewStaffMode } from "../state/undo-auth-admin.js";
import { getManagerEmailsList } from "../undo-auth-admin/02-display-login-name.js";
import { getActiveSessionsSummary, refreshActiveSessionsUI } from "../undo-auth-admin/03-device-presence.js";
import { isAuthenticatedCloudManager, isRegionManager } from "../undo-auth-admin/06-staff-code-unlock-p2.js";
import { updateManagerSessionUI } from "../undo-auth-admin/07-act-as-staff-p2.js";
import { applyCloudRoleBodyClass, isManagerSessionActive } from "../undo-auth-admin/07-act-as-staff.js";
import { grantManagerSession, lockManagerSessionNow } from "../undo-auth-admin/07-lock-manager-session-now.js";
import { renderGatewayAndNotifyConfigUI } from "../undo-auth-admin/09-gateway-notify.js";
import { closeCloudActionPwModal, getCloudRoleTagHtml } from "./04-cloud-profile-file.js";
import { ensureConflictRecordsLoaded, pendingCloudCount, schedulePendingRecheck, trackPendingAge } from "./12-conflict-history.js";
import { maskEmailForDisplay, refreshCloudGuideTabVisibility, renderCloudSetupLockState, renderCloudSetupSummary, shouldMaskCloudSecrets, wipeCloudSetupInputsDOM } from "./15-cloud-modal-ui.js";

/**
 * @param {string} [modeText]
 */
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

// V22.1: tầng dưới phát tín hiệu thay vì gọi thẳng (core/signals.js)
onSignal("cloudStatus", updateCloudStatusUI);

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
