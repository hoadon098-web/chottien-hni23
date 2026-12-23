// V22.1: tách từ 02-roles-login-session.js, 05-admin-accounts-roles.js để các module không còn vòng phụ thuộc (bỏ cổng core/ports.js).
// Gồm: startAccountWatchers, retryCloudRoleFetchIfNeeded, installRoleRetryAndStoreSwitchListeners
import { signOutFirebaseCloud } from "../cloud-sync/05-login-gate-signout-p2.js";
import { clearStoredCloudVerifiedUid, getStoredCloudVerifiedRole, setStoredCloudVerifiedUid, shouldRequireCloudLoginGate, showCloudLoginGate } from "../cloud-sync/05-login-gate-signout.js";
import { attachCloudRealtimeListeners } from "../cloud-sync/09-realtime-listeners.js";
import { readCloudStoreBranches } from "../cloud-sync/10-pull-auth.js";
import { updateCloudStatusUI } from "../cloud-sync/15-update-cloud-status-ui.js";
import { getCloudStoreId, getSavedCloudConfig } from "../core/cloud-config.js";
import { swallow } from "../core/diag.js";
import { isPinnedPersonalStaffAccount } from "../core/session-role.js";
import { onSignal } from "../core/signals.js";
import { uiAlert } from "../core/ui-dialogs.js";
import { showQuickToast } from "../core/ui-toast.js";
import { renderApp } from "../render-views/02-render-app.js";
import { renderTabs } from "../render-views/02-render-views.js";
import { cloudUser, fbAuth, fbDb, needDb } from "../state/cloud-sync.js";
import { acctLoginTimeMs, acctWatchBaselineRole, acctWatchKickRef, acctWatchRoleFailed, acctWatchRoleRef, cloudAccountLocked, cloudRoleFetchFailed, cloudServerRole, retryRoleFetchInFlight, setAcctLoginTimeMs, setAcctWatchBaselineRole, setAcctWatchKickRef, setAcctWatchRoleFailed, setAcctWatchRoleRef, setRetryRoleFetchInFlight } from "../state/undo-auth-admin.js";
import { stopAccountWatchers } from "./02-roles-login-session.js";
import { fetchCloudServerRole } from "./05-admin-accounts-roles.js";
import { closeStaffErpUnlockModal } from "./06-get-staff-edit-block-reason.js";
import { getStoreSwitchError, getStoreSwitchResult } from "../core/app-globals.js";

/** @param {string} storeId */
export async function startAccountWatchers(storeId) {
  stopAccountWatchers(true);
  if (!fbDb || !cloudUser || !fbAuth || !fbAuth.currentUser) return;
  try { const t = await fbAuth.currentUser.getIdTokenResult(); setAcctLoginTimeMs(Date.parse(t.authTime) || 0); } catch { setAcctLoginTimeMs(0); }
  if (!fbDb || !cloudUser) return;
  const uid = cloudUser.uid;
  setAcctWatchBaselineRole(cloudServerRole || "");
  setAcctWatchRoleFailed(!!cloudRoleFetchFailed);
  const acctWatchRoleNewRef = needDb().ref(`stores/${storeId}/roles/${uid}`);
  setAcctWatchRoleRef(acctWatchRoleNewRef);
  acctWatchRoleNewRef.on("value", snap => {
    const v = String(snap.val() || "").trim().toLowerCase();
    if (v.indexOf("off:") === 0) {
      try { clearStoredCloudVerifiedUid(); } catch (e) { swallow(e, "02-roles-login-session:340"); }
      signOutFirebaseCloud("⏸ Tài khoản của bạn vừa bị ADMIN TẠM KHÓA.\nĐã đăng xuất trên máy này.");
      return;
    }
    if (!v) {
      if (acctWatchBaselineRole) {
        try { clearStoredCloudVerifiedUid(); } catch (e) { swallow(e, "02-roles-login-session:346"); }
        signOutFirebaseCloud("⛔ Tài khoản của bạn vừa bị THU QUYỀN.\nĐã đăng xuất trên máy này.");
      } else if (acctWatchRoleFailed) {
        retryCloudRoleFetchIfNeeded();
      }
      return;
    }
    if (acctWatchRoleFailed) {
      setAcctWatchBaselineRole(v);
      setAcctWatchRoleFailed(false);
      if (cloudRoleFetchFailed) retryCloudRoleFetchIfNeeded();
      return;
    }
    if (v === acctWatchBaselineRole) return;
    showQuickToast("🔁 Quyền tài khoản vừa thay đổi — đang tải lại trang...");
    setTimeout(() => location.reload(), 1500);
  }, () => {});
  const acctWatchKickNewRef = needDb().ref(`stores/${storeId}/kick/${uid}`);
  setAcctWatchKickRef(acctWatchKickNewRef);
  acctWatchKickNewRef.on("value", snap => {
    const k = Number(snap.val()) || 0;
    if (k && acctLoginTimeMs && k > acctLoginTimeMs) signOutFirebaseCloud("⎋ Admin đã yêu cầu ĐĂNG XUẤT tài khoản này trên mọi máy.\nHãy đăng nhập lại.");
  }, () => {});
}
export async function retryCloudRoleFetchIfNeeded() {
  if (retryRoleFetchInFlight || !cloudRoleFetchFailed || !fbDb || !cloudUser || !navigator.onLine) return;
  setRetryRoleFetchInFlight(true);
  try {
    const storeId = getCloudStoreId(getSavedCloudConfig());
    const prevVerifiedRole = getStoredCloudVerifiedRole(storeId);
    const role = await fetchCloudServerRole(storeId);
    if (!cloudUser) return;
    if (cloudAccountLocked) {
      clearStoredCloudVerifiedUid();
      await signOutFirebaseCloud("⏸ Tài khoản này đang bị ADMIN TẠM KHÓA.\nLiên hệ Admin để mở lại.");
      return;
    }
    if (!cloudRoleFetchFailed && !role) {
      let deniedOrRevoked = !!(prevVerifiedRole && (prevVerifiedRole === "region" || prevVerifiedRole === "manager" || prevVerifiedRole === "staff"));
      if (!deniedOrRevoked) {
        try {
          const b = await readCloudStoreBranches(storeId, { recentOnly: true });
          if (!b || b.monthsDenied) deniedOrRevoked = true;
        } catch {
          deniedOrRevoked = true;
        }
      }
      if (deniedOrRevoked) {
        clearStoredCloudVerifiedUid();
        const uidTxt = (cloudUser && cloudUser.uid) ? cloudUser.uid : "";
        await signOutFirebaseCloud("⛔ Tài khoản của bạn chưa được cấp quyền hoặc vừa bị THU QUYỀN.\nĐã đăng xuất trên máy này.");
        if (shouldRequireCloudLoginGate()) {
          showCloudLoginGate(false, `⛔ Tài khoản chưa được Quản lý cấp quyền trên Firebase. Gửi mã UID này cho Quản lý: ${uidTxt}`);
        }
        return;
      }
      setAcctWatchBaselineRole("");
      setAcctWatchRoleFailed(false);
      return;
    }
    if (!cloudRoleFetchFailed && role) {
      setAcctWatchBaselineRole(role);
      setAcctWatchRoleFailed(false);
      setStoredCloudVerifiedUid(cloudUser.uid, storeId, role);
      if ((role === "manager" || role === "region" || isPinnedPersonalStaffAccount())) {
        closeStaffErpUnlockModal(true);
      }
      attachCloudRealtimeListeners();
      updateCloudStatusUI();
      renderTabs();
      renderApp();
      showQuickToast("✅ Đã xác nhận lại quyền tài khoản sau khi có mạng!");
    }
  } catch (e) { swallow(e, "05-admin-accounts-roles:115"); } finally {
    setRetryRoleFetchInFlight(false);
  }
}

// Gắn bộ nghe online (thử lấy lại vai trò) và load (báo chuyển cửa hàng) (gọi từ modules/boot/boot.js).
export function installRoleRetryAndStoreSwitchListeners() {
  window.addEventListener("online", retryCloudRoleFetchIfNeeded);
  // Sau khi trang tải lại vì vừa chuyển cửa hàng
  window.addEventListener("load", () => {
    setTimeout(() => {
      try {
        if (getStoreSwitchError()) uiAlert("⚠️ " + getStoreSwitchError());
        else if (getStoreSwitchResult()) showQuickToast(`🔁 Đã chuyển sang cửa hàng ${getStoreSwitchResult()?.to}` + (getStoreSwitchResult()?.restored ? " (lấy lại số liệu đã cất trên máy)" : " — đang tải số liệu từ Cloud"));
      } catch (e) { swallow(e, "05-admin-accounts-roles:147"); }
    }, 1200);
  });
}

// V22.1: tầng dưới phát tín hiệu thay vì gọi thẳng (core/signals.js)
onSignal("cloudReconnected", retryCloudRoleFetchIfNeeded);
