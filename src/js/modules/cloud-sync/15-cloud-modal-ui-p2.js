// Phần 2 của 15-cloud-modal-ui.js (V22.0: tách để mỗi file dưới 450 dòng code). File này chỉ import từ file gốc, file gốc không import ngược lại.
import { refreshStorageEngineBadge } from "../core/01-core-dialogs-state.js";
import { setHtml } from "../core/safe-html.js";
import { uiConfirm } from "../core/ui-dialogs.js";
import { fallbackCopyText } from "../data-mutations/08-debt-split-month-cfg.js";
import { isStaffProtected } from "../print-export-storage/06-staff-password.js";
import { escXml, showQuickToast } from "../core/ui-toast.js";
import { cloudConnected, cloudInFlightKeys, cloudLastSyncTimeStr, cloudPushInFlight, cloudPushNeedsRetry, cloudUser, setCloudSetupManualHide, setCloudSetupUnlocked } from "../state/cloud-sync.js";
import { cloudServerRole, cloudServerRoleChecked, managerPreviewStaffMode } from "../state/undo-auth-admin.js";
import { getManagerEmailsList } from "../undo-auth-admin/02-roles-login-session.js";
import { refreshActiveSessionsUI } from "../undo-auth-admin/03-device-presence.js";
import { isStaffCloudAccount } from "../undo-auth-admin/06-staff-code-unlock.js";
import { blockIfNotRegion, isAuthenticatedCloudManager, isRegionManager } from "../undo-auth-admin/06-staff-code-unlock-p2.js";
import { applyCloudRoleBodyClass, blockIfStaffCloudAccount, isManagerSessionActive } from "../undo-auth-admin/07-act-as-staff.js";
import { lockManagerSessionNow, updateManagerSessionUI } from "../undo-auth-admin/07-act-as-staff-p2.js";
import { renderGatewayAndNotifyConfigUI } from "../undo-auth-admin/09-gateway-notify.js";
import { getCloudStoreId, getSavedCloudConfig, syncCloudSharedMachineCheckboxes } from "./02-firebase-sdk-session.js";
import { ensureConflictRecordsLoaded, pendingCloudCount, schedulePendingRecheck, trackPendingAge } from "./12-conflict-history.js";
import { swallow } from "../core/diag.js";
import { cloudChipHtml, getCloudRoleTagHtml, maskEmailForDisplay, refreshCloudGuideTabVisibility, renderCloudSetupLockState, renderCloudSetupSummary, requireStaffPwForCloud, setCloudModalMsg, shouldMaskCloudSecrets, switchCloudModalTab, wipeCloudSetupInputsDOM } from "./15-cloud-modal-ui.js";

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
// khóa lại khung cấu hình Cloud và xóa các ô đang hiện (gọi từ ngoài thư mục 07-cloud-sync khi hết phiên Quản lý).
export function lockCloudSetupPanel() {
  setCloudSetupUnlocked(false);
  wipeCloudSetupInputsDOM();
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
