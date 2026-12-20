import { applyCloudRoleBodyClass } from "./07-act-as-staff.js";
import { attachCloudRealtimeListeners } from "../cloud-sync/09-realtime-listeners.js";
import { closeStaffErpUnlockModal, isPinnedPersonalStaffAccount } from "./06-staff-code-unlock.js";
import { clearStoredCloudVerifiedUid, getStoredCloudVerifiedRole, setStoredCloudVerifiedUid, shouldRequireCloudLoginGate, showCloudLoginGate } from "../cloud-sync/05-login-gate-signout.js";
import { signOutFirebaseCloud } from "../cloud-sync/05-login-gate-signout-p2.js";
import { cloudAccountLocked, cloudRoleFetchFailed, cloudServerRole, cloudStaffPinnedSlot, retryRoleFetchInFlight, setAcctWatchBaselineRole, setAcctWatchRoleFailed, setCloudAccountLocked, setCloudRoleFetchFailed, setCloudServerRole, setCloudServerRoleChecked, setCloudStaffPinnedSlot, setCloudStaffPinnedSlotKnown, setRetryRoleFetchInFlight } from "../state/undo-auth-admin.js";
import { cloudAuthAttemptSeq, cloudUser, fbDb } from "../state/cloud-sync.js";
import { showQuickToast } from "../core/ui-toast.js";
import { fallbackCopyText } from "../data-mutations/08-debt-split-month-cfg.js";
import { getCloudStoreId, getSavedCloudConfig } from "../cloud-sync/02-firebase-sdk-session.js";
import { readCloudStoreBranches } from "../cloud-sync/10-pull-auth.js";
import { renderApp, renderTabs } from "../render-views/02-render-views.js";
import { updateCloudStatusUI } from "../cloud-sync/15-cloud-modal-ui-p2.js";
import { uiAlert } from "../core/ui-dialogs.js";
import { swallow } from "../core/diag.js";

// ==================== QUYỀN TÀI KHOẢN & ĐỒNG BỘ VAI TRÒ ====================

export async function fetchCloudStaffPinnedSlot(storeId) {
  setCloudStaffPinnedSlot(null);
  setCloudStaffPinnedSlotKnown(false);
  if (!fbDb || !cloudUser || !cloudUser.uid) return null;
  try {
    const snap = await fbDb.ref(`stores/${storeId}/staffSlots/${cloudUser.uid}`).once("value");
    const v = snap.val();
    setCloudStaffPinnedSlotKnown(true);
    if (v === "*") setCloudStaffPinnedSlot("*");
    else if (v !== null && v !== undefined && /^[0-8]$/.test(String(v).trim())) {
      setCloudStaffPinnedSlot(Number(String(v).trim()));
    }
  } catch (e) { swallow(e, "05-admin-accounts-roles:29"); }
  return cloudStaffPinnedSlot;
}

export async function fetchCloudServerRole(storeId) {
  setCloudServerRole(null);
  setCloudServerRoleChecked(false);
  setCloudRoleFetchFailed(false);
  setCloudStaffPinnedSlot(null);
  setCloudStaffPinnedSlotKnown(false);
  if (!fbDb || !cloudUser || !cloudUser.uid) return null;
  const roleSeq = (typeof cloudAuthAttemptSeq === "number") ? cloudAuthAttemptSeq : 0;
  try {
    const snap = await fbDb.ref(`stores/${storeId}/roles/${cloudUser.uid}`).once("value");
    if ((typeof cloudAuthAttemptSeq === "number" && roleSeq !== cloudAuthAttemptSeq) || !cloudUser) return null;
    const v = String(snap.val() || "").trim().toLowerCase();
    setCloudAccountLocked(v.indexOf("off:") === 0);
    if (cloudAccountLocked && typeof clearStoredCloudVerifiedUid === "function") clearStoredCloudVerifiedUid();
    setCloudServerRole((v === "region" || v === "manager" || v === "staff") ? v : null);
    if (cloudServerRole === "staff") {
      await fetchCloudStaffPinnedSlot(storeId);
      if ((typeof cloudAuthAttemptSeq === "number" && roleSeq !== cloudAuthAttemptSeq) || !cloudUser) return null;
    }
    setCloudRoleFetchFailed(false);
  } catch (err) {
    if ((typeof cloudAuthAttemptSeq === "number" && roleSeq !== cloudAuthAttemptSeq) || !cloudUser) return null;
    console.warn("Không đọc được quyền UID:", err);
    setCloudServerRole(null);
    setCloudRoleFetchFailed(true);
    try { showQuickToast("⚠️ Chưa đọc được quyền tài khoản (mạng chập chờn?) — tạm dùng quyền Nhân viên, sẽ tự kiểm tra lại khi có mạng."); } catch (e) { swallow(e, "05-admin-accounts-roles:58"); }
  }
  setCloudServerRoleChecked(true);
  applyCloudRoleBodyClass();
  return cloudServerRole;
}
export async function retryCloudRoleFetchIfNeeded() {
  if (retryRoleFetchInFlight || !cloudRoleFetchFailed || !fbDb || !cloudUser || !navigator.onLine) return;
  setRetryRoleFetchInFlight(true);
  try {
    const storeId = getCloudStoreId(getSavedCloudConfig());
    const prevVerifiedRole = (typeof getStoredCloudVerifiedRole === "function") ? getStoredCloudVerifiedRole(storeId) : "";
    const role = await fetchCloudServerRole(storeId);
    if (!cloudUser) return;
    if (cloudAccountLocked) {
      if (typeof clearStoredCloudVerifiedUid === "function") clearStoredCloudVerifiedUid();
      await signOutFirebaseCloud("⏸ Tài khoản này đang bị ADMIN TẠM KHÓA.\nLiên hệ Admin để mở lại.");
      return;
    }
    if (!cloudRoleFetchFailed && !role) {
      let deniedOrRevoked = !!(prevVerifiedRole && (prevVerifiedRole === "region" || prevVerifiedRole === "manager" || prevVerifiedRole === "staff"));
      if (!deniedOrRevoked && typeof readCloudStoreBranches === "function") {
        try {
          const b = await readCloudStoreBranches(storeId, { recentOnly: true });
          if (!b || b.monthsDenied) deniedOrRevoked = true;
        } catch {
          deniedOrRevoked = true;
        }
      } else if (!deniedOrRevoked && typeof shouldRequireCloudLoginGate === "function" && shouldRequireCloudLoginGate()) {
        deniedOrRevoked = true;
      }
      if (deniedOrRevoked) {
        if (typeof clearStoredCloudVerifiedUid === "function") clearStoredCloudVerifiedUid();
        const uidTxt = (cloudUser && cloudUser.uid) ? cloudUser.uid : "";
        await signOutFirebaseCloud("⛔ Tài khoản của bạn chưa được cấp quyền hoặc vừa bị THU QUYỀN.\nĐã đăng xuất trên máy này.");
        if (typeof shouldRequireCloudLoginGate === "function" && shouldRequireCloudLoginGate() && typeof showCloudLoginGate === "function") {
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
      if (typeof setStoredCloudVerifiedUid === "function") setStoredCloudVerifiedUid(cloudUser.uid, storeId, role);
      if ((role === "manager" || role === "region" || isPinnedPersonalStaffAccount()) && typeof closeStaffErpUnlockModal === "function") {
        closeStaffErpUnlockModal(true);
      }
      if (typeof attachCloudRealtimeListeners === "function") attachCloudRealtimeListeners();
      updateCloudStatusUI();
      if (typeof renderTabs === "function") renderTabs();
      if (typeof renderApp === "function") renderApp();
      showQuickToast("✅ Đã xác nhận lại quyền tài khoản sau khi có mạng!");
    }
  } catch (e) { swallow(e, "05-admin-accounts-roles:115"); } finally {
    setRetryRoleFetchInFlight(false);
  }
}

export function getCloudUidHelpText() {
  if (!cloudUser || !cloudUser.uid) return "";
  const cfg = getSavedCloudConfig();
  const storeId = getCloudStoreId(cfg);
  return `UID tài khoản này: ${cloudUser.uid}\n\nĐể cấp quyền: Firebase Console → Realtime Database → Data → tạo nút\nstores / ${storeId} / roles / ${cloudUser.uid}\nvới giá trị "manager" (Quản lý) hoặc "staff" (NV quầy).`;
}

export function copyCloudUidToClipboard() {
  if (!cloudUser || !cloudUser.uid) { uiAlert("Hãy đăng nhập Firebase Cloud trước!"); return; }
  const uid = cloudUser.uid;
  const done = () => showQuickToast("📋 Đã copy UID: " + uid);
  try {
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(uid).then(done, () => { fallbackCopyText(uid); done(); });
    } else { fallbackCopyText(uid); done(); }
  } catch { uiAlert(getCloudUidHelpText()); }
}

// Gắn bộ nghe online (thử lấy lại vai trò) và load (báo chuyển cửa hàng) (gọi từ modules/boot/boot.js).
export function installRoleRetryAndStoreSwitchListeners() {
  window.addEventListener("online", retryCloudRoleFetchIfNeeded);
  // Sau khi trang tải lại vì vừa chuyển cửa hàng
  window.addEventListener("load", () => {
    setTimeout(() => {
      try {
        if (window.__hni23StoreSwitchError) uiAlert("⚠️ " + window.__hni23StoreSwitchError);
        else if (window.__hni23StoreSwitched) showQuickToast(`🔁 Đã chuyển sang cửa hàng ${window.__hni23StoreSwitched.to}` + (window.__hni23StoreSwitched.restored ? " (lấy lại số liệu đã cất trên máy)" : " — đang tải số liệu từ Cloud"));
      } catch (e) { swallow(e, "05-admin-accounts-roles:147"); }
    }, 1200);
  });
}
