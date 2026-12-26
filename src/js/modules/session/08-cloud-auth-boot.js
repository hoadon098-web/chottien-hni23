// V25.5: tách từ cloud-sync/14-push-manager-day-boot-p2.js: xác nhận tài khoản lúc mở app, tự thử lại khi mạng chậm.
import { getCloudAppCheckSiteKey, getSavedCloudConfig } from "../core/cloud-config.js";
import { swallow } from "../core/diag.js";
import { cloudBootBranchesChecked, fbAuth, fbDb } from "../state/cloud-sync.js";
import { replaceAuthListener } from "../cloud-sync/05c-session-doors.js";
import { cloudAccountLocked, cloudAuthAttemptSeq, cloudManualSignInInProgress, cloudReadDenied, cloudRoleFetchFailed, cloudServerRole, cloudServerRoleChecked, cloudUser, isCloudGateUnlocking, setCloudAuthAttemptSeq, setCloudUser } from "../state/session.js";
import { loginGatewayBase, stopAccountWatchers } from "./02-roles-login-session.js";
import { stashIfSessionDropped } from "../core/staff-rescue.js";
import { getFirebaseAppCheckToken } from "../cloud-sync/02-firebase-sdk-session.js";
import { loadPersistedCloudBaseMap } from "../cloud-sync/03-conflict-backup.js";
import { initFirebaseInstance } from "../cloud-sync/03-persist-cloud-base-map.js";
import { clearWebBrowserCacheOnSignOut } from "./05-login-gate-signout-p2.js";
import { showCloudLoginGate, unlockCloudLoginGateSmooth } from "./05-login-gate-signout.js";
import { clearStoredCloudVerifiedUid, isCloudOfflineUidVerified, shouldRequireCloudLoginGate } from "../core/cloud-login-memo.js";
import { detachCloudListeners } from "../cloud-sync/06-remote-apply.js";
import { onCloudAuthenticated } from "./08-on-cloud-authenticated.js";
import { updateCloudStatusUI } from "../cloud-sync/15-update-cloud-status-ui.js";

// Máy chủ đã xác nhận vai trò của tài khoản này (và không bị khóa / từ chối) -> được mở app.
function isCloudRoleConfirmed() {
  return !!(cloudUser && cloudServerRoleChecked && cloudServerRole && !cloudAccountLocked && !cloudReadDenied);
}

function unlockGateIfStillLocked() {
  if (shouldRequireCloudLoginGate() && document.body.classList.contains("cloud-gate-locked") && !isCloudGateUnlocking) unlockCloudLoginGateSmooth(true); // V27.3: phiên nhớ sẵn vẫn phải qua mật khẩu mở app
}

/** Các mốc tự kết nối lại khi chưa hỏi được quyền tài khoản (ms). */
const BOOT_AUTH_RETRY_MS = [1500, 3000, 6000, 12000, 30000];

// V22.5: mạng chậm / đứt lúc mở app thì tự thử lại ở nền, người dùng không phải đăng nhập lại.
/**
 * @param {number} attempt
 */
function scheduleBootAuthRetry(attempt) {
  const uid = cloudUser ? cloudUser.uid : "";
  setTimeout(() => {
    if (!uid || !cloudUser || cloudUser.uid !== uid || cloudManualSignInInProgress || isCloudGateUnlocking) return;
    if (!document.body.classList.contains("cloud-gate-locked")) return;
    runBootAuth(() => {}, attempt + 1).catch(e => { swallow(e, "14-push-manager-day-boot:retry"); });
  }, BOOT_AUTH_RETRY_MS[Math.min(attempt, BOOT_AUTH_RETRY_MS.length - 1)]);
}

// Xác nhận quyền & tải số cho tài khoản đang nhớ trên máy. App mở ngay khi onCloudAuthenticated báo sẵn sàng (onReady),
// hoặc sau 6 giây nếu quyền đã xác nhận mà số chưa tải xong (tải tiếp ở nền).
/**
 * @param {(ok: boolean) => void} notifyBoot
 * @param {number} attempt 0 = lần đầu; > 0 = tự thử lại (không vẽ lại form để khỏi xóa chữ người dùng đang gõ)
 */
async function runBootAuth(notifyBoot, attempt) {
  const bootSeq = setCloudAuthAttemptSeq(cloudAuthAttemptSeq + 1);
  let opened = false;
  const openNow = () => {
    if (opened || cloudAuthAttemptSeq !== bootSeq || !isCloudRoleConfirmed()) return;
    opened = true;
    unlockGateIfStillLocked();
    notifyBoot(true);
  };
  const authRun = onCloudAuthenticated(false, { onReady: openNow }).catch(e => { console.warn("Boot cloud sync error:", e); return /** @type {unknown} */ (null); });
  let res = await Promise.race([
    authRun,
    new Promise(r => setTimeout(() => r({ __bootTimeout: true }), 6000))
  ]);
  if (res && res.__bootTimeout) {
    openNow();
    if (opened) res = await authRun;
  }
  const timedOut = !!(res && res.__bootTimeout);
  const verifiedOfflineFallback = !!(cloudRoleFetchFailed && isCloudOfflineUidVerified());
  const verifiedOk = !timedOut && !!(cloudUser && !cloudAccountLocked && !cloudReadDenied
    && !(res && (res.locked || res.denied || res.aborted || (!res.ok && !verifiedOfflineFallback)))
    && cloudServerRoleChecked && (cloudServerRole || cloudBootBranchesChecked || verifiedOfflineFallback));
  if (timedOut && cloudAuthAttemptSeq === bootSeq) {
    setCloudAuthAttemptSeq(cloudAuthAttemptSeq + 1);
    detachCloudListeners();
    stopAccountWatchers();
  }
  if (shouldRequireCloudLoginGate()) {
    if (res && (res.locked || res.denied)) {
      // handled in onCloudAuthenticated
    } else if (res && res.aborted) {
      if (!cloudUser) showCloudLoginGate(false, undefined);
    } else if (verifiedOk) {
      unlockGateIfStillLocked();
    } else if (!opened) {
      const slow = timedOut || (cloudUser && !cloudServerRoleChecked);
      if (attempt === 0) {
        showCloudLoginGate(false, slow
          ? "⚠️ Phản hồi chậm khi xác minh tài khoản — app đang tự kết nối lại, bạn chờ thêm chút hoặc đăng nhập lại."
          : "⚠️ Không thể xác minh quyền tài khoản — vui lòng kiểm tra mạng hoặc đăng nhập lại.");
      }
      if (slow || cloudRoleFetchFailed) scheduleBootAuthRetry(attempt);
    }
  }
  notifyBoot(verifiedOk);
}

// V23.0: đang hiện form đăng nhập thì mở sẵn kết nối dữ liệu, rồi xin sẵn mã App Check nếu lát nữa cần gửi cho Gateway.
// Phải kết nối TRƯỚC khi bật App Check: bật rồi thì Firebase chờ mã mới kết nối.
function warmUpCloudForLogin() {
  if (!fbDb) return;
  const cfg = getSavedCloudConfig();
  let done = false;
  try {
    const ref = fbDb.ref(".info/connected");
    /** @param {FbDataSnapshot} snap */
    const onConnected = (snap) => {
      if (done || !snap.val()) return;
      done = true;
      setTimeout(() => { try { ref.off("value", onConnected); } catch (e) { swallow(e, "14-push-manager-day-boot:warm-off"); } }, 0);
      if (getCloudAppCheckSiteKey(cfg) && loginGatewayBase(cfg)) {
        getFirebaseAppCheckToken(false).catch(e => { swallow(e, "14-push-manager-day-boot:warm-ac"); });
      }
    };
    ref.on("value", onConnected);
  } catch (e) { swallow(e, "14-push-manager-day-boot:warm"); }
}

/**
 * @param {(ok: boolean | null) => void} [onFirstAuth]
 */
export function attachCloudAuthStateListener(onFirstAuth) {
  const auth = fbAuth;
  if (!auth) return;
  let bootDone = false;
  replaceAuthListener(() => auth.onAuthStateChanged(async (user) => {
    if (!user) stashIfSessionDropped();
    setCloudUser(user || null);
    /** @param {boolean | null} ok */
    const notifyBoot = (ok) => {
      if (!bootDone && typeof onFirstAuth === "function") {
        if (ok !== null) bootDone = true;
        onFirstAuth(ok);
      }
    };
    if (user) {
      if (!cloudManualSignInInProgress) {
        notifyBoot(null);
        await runBootAuth(notifyBoot, 0);
      } else {
        notifyBoot(true);
      }
    } else {
      setCloudAuthAttemptSeq(cloudAuthAttemptSeq + 1);
      clearStoredCloudVerifiedUid();
      detachCloudListeners();
      stopAccountWatchers();
      updateCloudStatusUI();
      if (shouldRequireCloudLoginGate() && !cloudManualSignInInProgress) {
        if (bootDone) clearWebBrowserCacheOnSignOut();
        showCloudLoginGate(false, undefined);
        warmUpCloudForLogin();
      }
      notifyBoot(false);
    }
  }));
}
export async function initCloudSyncOnBoot() {
  loadPersistedCloudBaseMap();
  const cfg = getSavedCloudConfig();
  updateCloudStatusUI();
  if (!cfg) return false;
  try {
    await initFirebaseInstance(cfg, { skipAppCheck: true });
    return await new Promise(resolve => {
      let resolved = false;
      /** @type {number | null} */
      let bootWaitTimer = setTimeout(() => {
        if (!resolved) {
          resolved = true;
          updateCloudStatusUI();
          if (shouldRequireCloudLoginGate() && (!cloudUser || !cloudServerRoleChecked)) {
            showCloudLoginGate(false, "⚠️ Phản hồi chậm — vui lòng đăng nhập bằng Tên đăng nhập (hoặc Email) & Mật khẩu.");
          }
          resolve(false);
        }
      }, 4500);
      attachCloudAuthStateListener((state) => {
        if (bootWaitTimer) { clearTimeout(bootWaitTimer); bootWaitTimer = null; }
        if (state === null) return;
        if (!resolved) {
          resolved = true;
          resolve(!!state);
        }
      });
    });
  } catch (err) {
    console.warn("Firebase init offline/skipped:", err);
    updateCloudStatusUI();
    if (shouldRequireCloudLoginGate() && !cloudUser) {
      showCloudLoginGate(false, "⚠️ Không kết nối được máy chủ Firebase. Kiểm tra Internet rồi tải lại trang.");
    }
    return false;
  }
}
