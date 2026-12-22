// V22.1: tách từ 03-conflict-backup.js để các module không còn vòng phụ thuộc (bỏ cổng core/ports.js).
// Gồm: pushCloudSecNode, applyCloudSecurityPayloadObj
import { closeDepositorManagerModal, getCustomDepositors, saveCustomDepositors } from "../core/03-depositors-mb-slip.js";
import { closeChunkModal } from "../core/chunk-loader.js";
import { safeStorageSet } from "../core/cloud-config.js";
import { lsRemove, swallow } from "../core/diag.js";
import { isRealStaffAccount, isStaffCloudAccount } from "../core/session-role.js";
import { emitSignal } from "../core/signals.js";
import { toroiApi } from "../core/toroi-bridge.js";
import { closeClearDataModal } from "../data-mutations/07-close-clear-data-modal.js";
import { closePwModal, invalidateAuthConfigCache } from "../print-export-storage/05-file-password.js";
import { closeStaffPwModal } from "../print-export-storage/06-staff-password.js";
import { AUTH_STORAGE_KEY, CLOUD_CLIENT_ID, STAFF_AUTH_STORAGE_KEY, TOROI_PRESETS_STORAGE_KEY } from "../pure/app-keys.js";
import { hasOwn } from "../pure/data-sanitize.js";
import { appRenderedOnce, cloudLastSyncedMap, cloudUser, fbDb, setCloudApplyingRemote } from "../state/cloud-sync.js";
import { saveManagerEmailsList } from "../undo-auth-admin/02-roles-login-session.js";
import { ensureStaffIdentityVerifiedOnView } from "../undo-auth-admin/06-get-staff-edit-block-reason.js";
import { applyCloudRoleBodyClass, setReportRowsLocked } from "../undo-auth-admin/07-act-as-staff.js";
import { lockManagerSessionNow } from "../undo-auth-admin/07-lock-manager-session-now.js";
import { applyGatewayPublicConfigFromCloud } from "../undo-auth-admin/09-gateway-notify.js";
import { buildCloudSecurityPayloadObj, buildCloudSecurityPublicPayloadObj } from "./02-firebase-sdk-session.js";

// Đẩy 1 nút bảo mật bằng Transaction + gộp theo từng mục (không còn "máy nào ghi sau thắng" như V5.2)
/**
 * @param {string} storeId
 * @param {string} key
 * @param {Record<string, any>} localObj
 * @param {number | FbServerTimestamp} nowTs
 * @param {string} who
 */
export async function pushCloudSecNode(storeId, key, localObj, nowTs, who) {
  const localStr = JSON.stringify(localObj);
  const baseStr = cloudLastSyncedMap[key] || null;
  let finalStr = localStr;
  let secReadFailed = false;
  /** @param {unknown[]} v */
  const isEmptyVal = (v) => v === null || v === undefined || (Array.isArray(v) && v.length === 0);
  const txRes = await fbDb.ref(`stores/${storeId}/${key}`).transaction((remote) => {
    finalStr = localStr;
    if (!remote || typeof remote.payload !== "string") {
      return { payload: localStr, updatedAt: nowTs, updatedBy: who, clientId: CLOUD_CLIENT_ID };
    }
    let r;
    try { r = JSON.parse(remote.payload) || {}; } catch { secReadFailed = true; return; } // đọc lỗi -> không đè
    try {
      const b = baseStr ? (JSON.parse(baseStr) || {}) : null;
      const out = { ...r };
      if (key === "securityPublic") delete out.customDepositors; // gỡ CCCD khỏi nút NV đọc được
      Object.keys(localObj).forEach(f => {
        const changed = b ? (JSON.stringify(localObj[f]) !== JSON.stringify(b[f])) : !isEmptyVal(localObj[f]);
        if (changed) out[f] = localObj[f];
      });
      finalStr = JSON.stringify(out);
    } catch { finalStr = localStr; }
    if (finalStr === remote.payload) return; // Không có gì mới -> hủy ghi
    return { payload: finalStr, updatedAt: nowTs, updatedBy: who, clientId: CLOUD_CLIENT_ID };
  });
  if (secReadFailed) { console.warn("Đọc nút bảo mật trên Cloud lỗi — hủy ghi", key); return; }
  if (txRes && txRes.snapshot) {
    const v = txRes.snapshot.val();
    if (v && typeof v.payload === "string") finalStr = v.payload;
  }
  cloudLastSyncedMap[key] = finalStr;
  if (finalStr !== localStr) {
    setCloudApplyingRemote(true);
    try { applyCloudSecurityPayloadObj(JSON.parse(finalStr), key); } catch (e) { swallow(e, "03-conflict-backup:128"); } finally { setCloudApplyingRemote(false); }
    // Sau khi gộp, so sánh lại bằng payload chuẩn của máy này để không đẩy lặp vô hạn
    cloudLastSyncedMap[key] = JSON.stringify(key === "security" ? buildCloudSecurityPayloadObj() : buildCloudSecurityPublicPayloadObj());
  }
}

/**
 * @param {any} sec
 * @param {string} secKey
 */
export function applyCloudSecurityPayloadObj(sec, secKey) {
  if (!sec || typeof sec !== "object") return;
  if (sec.auth && sec.auth.hash) safeStorageSet(AUTH_STORAGE_KEY, JSON.stringify(sec.auth));
  else if (sec.auth === null) lsRemove(AUTH_STORAGE_KEY);
  invalidateAuthConfigCache();
  if (sec.staffAuth && sec.staffAuth.hash) safeStorageSet(STAFF_AUTH_STORAGE_KEY, JSON.stringify(sec.staffAuth));
  else if (sec.staffAuth === null) lsRemove(STAFF_AUTH_STORAGE_KEY);
  if (typeof sec.lockReportRows === "boolean") setReportRowsLocked(sec.lockReportRows, true);
  if (secKey === "securityPublic" && sec.toRoiPresets && toroiApi()) {
    // nhận mẫu Tờ rơi từ Cloud (máy Quản lý khác vừa lưu)
    const trp = toroiApi().cleanPresets(sec.toRoiPresets);
    if (trp) {
      safeStorageSet(TOROI_PRESETS_STORAGE_KEY, JSON.stringify(trp));
      toroiApi().post("presets", trp);
    }
  }
  if (secKey === "securityPublic" && hasOwn(sec, "gatewayCfg") && typeof applyGatewayPublicConfigFromCloud === "function") {
    try { applyGatewayPublicConfigFromCloud(sec.gatewayCfg || null); } catch (e) { swallow(e, "03-conflict-backup:151"); }
  }
  if (secKey === "securityPublic") {
    // bản cũ còn để CCCD ở nút public -> chỉ dùng để chuyển dữ liệu 1 lần cho Quản lý; NV không giữ CCCD trong máy
    if (isRealStaffAccount()) { if (getCustomDepositors().length) saveCustomDepositors([], true); }
    else if (Array.isArray(sec.customDepositors)) {
      if (getCustomDepositors().length === 0) saveCustomDepositors(sec.customDepositors, true);
      // Đẩy ngay sang nút security & gỡ khỏi securityPublic
      setTimeout(() => { try { if (fbDb && cloudUser && !isRealStaffAccount()) emitSignal("cloudPushNow", true); } catch (e) { swallow(e, "03-conflict-backup:159"); } }, 1500);
    }
  } else if (Array.isArray(sec.customDepositors)) saveCustomDepositors(sec.customDepositors, true);
  if (Array.isArray(sec.managerEmails)) saveManagerEmailsList(sec.managerEmails, true);
  applyCloudRoleBodyClass();
  if (isStaffCloudAccount()) {
    lockManagerSessionNow(true);
    closePwModal();
    closeStaffPwModal();
    closeDepositorManagerModal();
    closeClearDataModal();
    closeChunkModal("export", "closeImportJsonModal", "importJsonModal");
    if (appRenderedOnce) ensureStaffIdentityVerifiedOnView();
  }
}
