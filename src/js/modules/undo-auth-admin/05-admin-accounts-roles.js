import { clearStoredCloudVerifiedUid } from "../cloud-sync/05-login-gate-signout.js";
import { getCloudStoreId, getSavedCloudConfig } from "../core/cloud-config.js";
import { swallow } from "../core/diag.js";
import { uiAlert } from "../core/ui-dialogs.js";
import { showQuickToast } from "../core/ui-toast.js";
import { fallbackCopyText } from "../data-mutations/08-invalidate-merge-split-if-in-range.js";
import { cloudAuthAttemptSeq, cloudUser, fbDb } from "../state/cloud-sync.js";
import { cloudAccountLocked, cloudServerRole, cloudStaffPinnedSlot, setCloudAccountLocked, setCloudRoleFetchFailed, setCloudServerRole, setCloudServerRoleChecked, setCloudStaffPinnedSlot, setCloudStaffPinnedSlotKnown } from "../state/undo-auth-admin.js";
import { applyCloudRoleBodyClass } from "./07-act-as-staff.js";

// ==================== QUYỀN TÀI KHOẢN & ĐỒNG BỘ VAI TRÒ ====================

/** @param {string} storeId */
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

/** @param {string} storeId */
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
