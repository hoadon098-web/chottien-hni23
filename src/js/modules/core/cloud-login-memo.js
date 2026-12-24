// V24.4: máy này đã xác nhận tài khoản nào với Cloud, khi nào phải hiện cổng đăng nhập.
import { getCloudStoreId, getSavedCloudConfig, safeStorageSet } from "./cloud-config.js";
import { lsGet, lsRemove, swallow } from "./diag.js";
import { isPublicWebHost } from "./web-host.js";
import { CLOUD_VERIFIED_UID_KEY } from "../pure/app-keys.js";
import { cloudUser } from "../state/session.js";

export function shouldRequireCloudLoginGate() {
  const cfg = getSavedCloudConfig();
  if (!cfg) return false;
  return !!(cfg.requireCloudLogin || isPublicWebHost());
}

/**
 * @param {unknown} storeIdOpt
 */
export function getStoredCloudVerifiedEntry(storeIdOpt) {
  try {
    const raw = lsGet(CLOUD_VERIFIED_UID_KEY);
    if (!raw) return null;
    const sid = String(storeIdOpt || getCloudStoreId(getSavedCloudConfig()) || "").trim().toUpperCase();
    if (raw.startsWith("{")) {
      const o = JSON.parse(raw);
      if (o && o.uid && (!o.storeId || !sid || o.storeId === sid)) {
        return { uid: String(o.uid), storeId: String(o.storeId || ""), role: String(o.role || "") };
      }
      return null;
    }
    return { uid: String(raw), storeId: "", role: "" };
  } catch { return null; }
}

/**
 * @param {string} uid
 * @param {string} storeIdOpt
 * @param {string} roleOpt
 */
export function setStoredCloudVerifiedUid(uid, storeIdOpt, roleOpt) {
  if (!uid) return;
  const sid = String(storeIdOpt || getCloudStoreId(getSavedCloudConfig()) || "").trim().toUpperCase();
  const r = String(roleOpt || "");
  safeStorageSet(CLOUD_VERIFIED_UID_KEY, JSON.stringify({ uid: String(uid), storeId: sid, role: r, at: Date.now() }));
}

export function clearStoredCloudVerifiedUid() {
  try { lsRemove(CLOUD_VERIFIED_UID_KEY); } catch (e) { swallow(e, "05-login-gate-signout:128"); }
}

/**
 * @param {string} [storeIdOpt]
 */
export function isCloudOfflineUidVerified(storeIdOpt) {
  if (!cloudUser || !cloudUser.uid) return false;
  const e = getStoredCloudVerifiedEntry(storeIdOpt);
  return !!(e && e.uid === cloudUser.uid);
}

export function getCloudUidHelpText() {
  if (!cloudUser || !cloudUser.uid) return "";
  const cfg = getSavedCloudConfig();
  const storeId = getCloudStoreId(cfg);
  return `UID tài khoản này: ${cloudUser.uid}\n\nĐể cấp quyền: Firebase Console → Realtime Database → Data → tạo nút\nstores / ${storeId} / roles / ${cloudUser.uid}\nvới giá trị "manager" (Quản lý) hoặc "staff" (NV quầy).`;
}
