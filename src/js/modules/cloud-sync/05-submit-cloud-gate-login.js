// V22.1: tách từ 05-login-gate-signout.js để các module không còn vòng phụ thuộc (bỏ cổng core/ports.js).
// Gồm: signInFirebaseCloud, submitCloudGateLogin
import { getSavedCloudConfig } from "../core/cloud-config.js";
import { swallow } from "../core/diag.js";
import { isStaffCloudAccount } from "../core/session-role.js";
import { showQuickToast } from "../core/ui-toast.js";
import { cloudAuthAttemptSeq, cloudBootBranchesChecked, cloudManualSignInInProgress, cloudReadDenied, cloudUser, fbAuth, fbAuthUnsubscribe, isCloudGateUnlocking, setCloudAuthAttemptSeq, setCloudBootBranchesChecked, setCloudLastSyncedMap, setCloudManualSignInInProgress, setCloudReadDenied, setCloudUser } from "../state/cloud-sync.js";
import { cloudAccountLocked, cloudServerRole, cloudServerRoleChecked, setCloudAccountLocked, setCloudRoleFetchFailed, setCloudServerRole, setCloudServerRoleChecked } from "../state/undo-auth-admin.js";
import { forgetDirectLoginIds, signInWithLoginId, stopAccountWatchers } from "../undo-auth-admin/02-roles-login-session.js";
import { ensureStaffIdentityVerifiedOnView } from "../undo-auth-admin/06-get-staff-edit-block-reason.js";
import { lockStaffSelfEditNow, resetPwFieldAndEye } from "../undo-auth-admin/06-staff-code-unlock.js";
import { applySafeFirebasePersistence, formatFirebaseAuthErrorVN, isAppCheckEnforced } from "./02-firebase-sdk-session.js";
import { loadPersistedCloudBaseMap } from "./03-conflict-backup.js";
import { initFirebaseInstance } from "./03-persist-cloud-base-map.js";
import { clearStoredCloudVerifiedUid, unlockCloudLoginGateSmooth } from "./05-login-gate-signout.js";
import { detachCloudListeners } from "./06-remote-apply.js";
import { attachCloudRealtimeListeners } from "./09-realtime-listeners.js";
import { onCloudAuthenticated } from "./10-on-cloud-authenticated.js";
import { attachCloudAuthStateListener } from "./14-push-manager-day-boot-p2.js";
import { closeCloudSyncModal } from "./15-cloud-modal-ui-p2.js";
import { setCloudModalMsg, switchCloudModalTab } from "./15-cloud-modal-ui.js";
import { updateCloudStatusUI } from "./15-update-cloud-status-ui.js";

export async function signInFirebaseCloud() {
  const cfg = getSavedCloudConfig();
  if (!cfg) {
    switchCloudModalTab("setup");
    setCloudModalMsg("⚠️ Chưa có cấu hình Firebase. Hãy dán mã firebaseConfig trước!", true);
    return;
  }
  const email = (document.getElementById("cloudLoginEmail")?.value || "").trim();
  const pw = document.getElementById("cloudLoginPassword")?.value || "";
  if (!email || !pw) {
    setCloudModalMsg("⚠️ Hãy nhập đủ Tên đăng nhập (hoặc Email) và Mật khẩu.", true);
    return;
  }
  const btn = document.getElementById("btnCloudSignIn");
  if (btn) { btn.disabled = true; btn.textContent = "⏳ Đang kết nối..."; }
  setCloudModalMsg("⏳ Đang xác thực tài khoản Firebase...", false);
  setCloudManualSignInInProgress(true);
  setCloudAuthAttemptSeq(cloudAuthAttemptSeq + 1);
  setCloudReadDenied(false);
  setCloudAccountLocked(false);
  setCloudBootBranchesChecked(false);
  try {
    await initFirebaseInstance(cfg, { skipAppCheck: !isAppCheckEnforced(cfg) });
    if (!fbAuthUnsubscribe && typeof attachCloudAuthStateListener === "function") attachCloudAuthStateListener();
    await applySafeFirebasePersistence();
    const cred = await signInWithLoginId(email, pw);
    setCloudUser(cred.user);
    lockStaffSelfEditNow(true);
    resetPwFieldAndEye("cloudLoginPassword");
    setCloudModalMsg("✅ Đăng nhập thành công! Đang đồng bộ dữ liệu...", false);
    const authRes = await onCloudAuthenticated(true);
    if (!cloudUser || (authRes && (authRes.locked || authRes.denied || !authRes.ok)) || cloudReadDenied) {
      if (authRes && !authRes.locked && !authRes.denied && authRes.error && !cloudReadDenied) {
        try { if (fbAuth) await fbAuth.signOut(); } catch (e) { swallow(e, "05-login-gate-signout:67"); }
        detachCloudListeners();
        setCloudUser(null);
        clearStoredCloudVerifiedUid();
        setCloudModalMsg("⚠️ Không thể xác minh quyền tài khoản với máy chủ Firebase — vui lòng thử lại!", true);
      }
      return;
    }
    if (isStaffCloudAccount()) {
      closeCloudSyncModal();
      ensureStaffIdentityVerifiedOnView();
    }
  } catch (err) {
    setCloudAuthAttemptSeq(cloudAuthAttemptSeq + 1);
    setCloudModalMsg("✖ " + formatFirebaseAuthErrorVN(err), true);
  } finally {
    setCloudManualSignInInProgress(false);
    if (btn) { btn.disabled = false; btn.textContent = "🔑 Đăng nhập & Bật đồng bộ Real-time"; }
  }
}

export async function submitCloudGateLogin() {
  if (isCloudGateUnlocking || cloudManualSignInInProgress) return;
  const cfg = getSavedCloudConfig();
  const errEl = document.getElementById("gateCloudErr");
  const btn = document.getElementById("gateCloudBtn");
  const emailEl = document.getElementById("gateCloudEmail");
  const pwEl = document.getElementById("gateCloudPassword");
  if (!cfg) {
    if (errEl) { errEl.style.color = ""; errEl.textContent = "✖ Chưa có cấu hình Firebase Cloud."; }
    return;
  }
  const email = (emailEl?.value || "").trim();
  const pw = pwEl?.value || "";
  if (!email || !pw) {
    if (errEl) { errEl.style.color = ""; errEl.textContent = "⚠️ Vui lòng nhập đủ Tên đăng nhập (hoặc Email) và Mật khẩu!"; }
    return;
  }
  if (errEl) { errEl.style.color = ""; errEl.textContent = ""; }
  if (btn) { btn.disabled = true; btn.textContent = "⏳ Đang xác thực tài khoản..."; }
  setCloudManualSignInInProgress(true);
  const myLoginSeq = setCloudAuthAttemptSeq(cloudAuthAttemptSeq + 1);
  setCloudReadDenied(false);
  setCloudAccountLocked(false);
  setCloudServerRole(null);
  setCloudServerRoleChecked(false);
  setCloudRoleFetchFailed(false);
  setCloudBootBranchesChecked(false);
  let signedUid = "";
  try {
    await initFirebaseInstance(cfg, { skipAppCheck: !isAppCheckEnforced(cfg) });
    if (!fbAuthUnsubscribe && typeof attachCloudAuthStateListener === "function") attachCloudAuthStateListener();
    await applySafeFirebasePersistence();
    const cred = await signInWithLoginId(email, pw);
    setCloudUser(cred.user);
    signedUid = (cloudUser && cloudUser.uid) ? cloudUser.uid : "";
    lockStaffSelfEditNow(true);
    if (pwEl) resetPwFieldAndEye(pwEl);
    if (btn) btn.textContent = "⏳ Đang tải dữ liệu từ Cloud...";
    if (!loadPersistedCloudBaseMap()) setCloudLastSyncedMap({});
    let syncWarn = "";
    let authRes = null;
    try {
      // V22.5: mở bảng ngay khi số tháng hiện tại đã sẵn sàng, phần còn lại chạy tiếp ở nền
      authRes = await Promise.race([
        new Promise((resolve, reject) => { onCloudAuthenticated(false, { onReady: () => resolve({ ok: true }) }).then(resolve, reject); }),
        new Promise((_, reject) => setTimeout(() => reject(new Error("TIMEOUT_SYNC")), 10000))
      ]);
    } catch (syncErr) {
      console.warn("Cloud post-login sync warning:", syncErr);
      const sMsg = syncErr && syncErr.message ? syncErr.message : String(syncErr);
      if (/permission_denied/i.test(sMsg)) {
        setCloudReadDenied(true);
      } else if (!cloudServerRoleChecked || (!cloudServerRole && !cloudBootBranchesChecked)) {
        if (cloudAuthAttemptSeq === myLoginSeq) setCloudAuthAttemptSeq(cloudAuthAttemptSeq + 1);
        try { if (fbAuth) await fbAuth.signOut(); } catch (e) { swallow(e, "05-login-gate-signout:292"); }
        detachCloudListeners();
        stopAccountWatchers();
        setCloudUser(null);
        clearStoredCloudVerifiedUid();
        if (errEl) { errEl.style.color = ""; errEl.textContent = "⚠️ Máy chủ phản hồi chậm khi kiểm tra quyền tài khoản — vui lòng thử đăng nhập lại!"; }
        if (btn) { btn.disabled = false; btn.textContent = "🔑 Đăng nhập hệ thống"; }
        return;
      } else {
        syncWarn = "⚠️ Đăng nhập thành công — đang tiếp tục đồng bộ nền từ Cloud...";
        attachCloudRealtimeListeners();
        updateCloudStatusUI();
      }
    }
    if (cloudReadDenied || (authRes && authRes.denied)) {
      forgetDirectLoginIds();
      const uidTxt = (authRes && authRes.uid) || (cloudUser && cloudUser.uid) || signedUid || "";
      if (cloudAuthAttemptSeq === myLoginSeq) setCloudAuthAttemptSeq(cloudAuthAttemptSeq + 1);
      try { if (fbAuth) await fbAuth.signOut(); } catch (e) { swallow(e, "05-login-gate-signout:309"); }
      detachCloudListeners();
      stopAccountWatchers();
      setCloudUser(null);
      clearStoredCloudVerifiedUid();
      if (errEl) { errEl.style.color = ""; errEl.textContent = `⛔ Tài khoản chưa được Quản lý cấp quyền trên Firebase. Gửi mã UID này cho Quản lý: ${uidTxt}`; }
      if (btn) { btn.disabled = false; btn.textContent = "🔑 Đăng nhập hệ thống"; }
      return;
    }
    if ((authRes && authRes.locked) || cloudAccountLocked) {
      if (cloudAuthAttemptSeq === myLoginSeq) setCloudAuthAttemptSeq(cloudAuthAttemptSeq + 1);
      clearStoredCloudVerifiedUid();
      if (errEl) { errEl.style.color = ""; errEl.textContent = "⏸ Tài khoản này đang bị ADMIN TẠM KHÓA. Liên hệ Admin để mở lại."; }
      if (btn) { btn.disabled = false; btn.textContent = "🔑 Đăng nhập hệ thống"; }
      return;
    }
    if ((authRes && !authRes.ok) || !cloudUser) {
      if (cloudAuthAttemptSeq === myLoginSeq) setCloudAuthAttemptSeq(cloudAuthAttemptSeq + 1);
      try { if (fbAuth) await fbAuth.signOut(); } catch (e) { swallow(e, "05-login-gate-signout:327"); }
      detachCloudListeners();
      stopAccountWatchers();
      setCloudUser(null);
      clearStoredCloudVerifiedUid();
      if (errEl) { errEl.style.color = ""; errEl.textContent = "⚠️ Không thể xác minh quyền tài khoản với máy chủ Firebase — vui lòng kiểm tra mạng và thử lại!"; }
      if (btn) { btn.disabled = false; btn.textContent = "🔑 Đăng nhập hệ thống"; }
      return;
    }
    unlockCloudLoginGateSmooth(false);
    showQuickToast(syncWarn || "🔓 Đăng nhập Cloud thành công!");
  } catch (err) {
    setCloudAuthAttemptSeq(cloudAuthAttemptSeq + 1);
    const card = document.getElementById("cloudGateCard");
    if (card) {
      card.classList.remove("shake");
      void card.offsetWidth;
      card.classList.add("shake");
    }
    if (errEl) { errEl.style.color = ""; errEl.textContent = "✖ " + formatFirebaseAuthErrorVN(err); }
    if (btn) { btn.disabled = false; btn.textContent = "🔑 Đăng nhập hệ thống"; }
    if (pwEl) pwEl.select();
  } finally {
    setCloudManualSignInInProgress(false);
  }
}
