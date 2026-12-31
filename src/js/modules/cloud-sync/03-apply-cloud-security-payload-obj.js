// V22.1: tách từ 03-conflict-backup.js để các module không còn vòng phụ thuộc (bỏ cổng core/ports.js).
// Gồm: pushCloudSecNode, applyCloudSecurityPayloadObj
import { closeClearDataModal, closeDepositorManagerModal, closePwModal, closeStaffPwModal } from "../core/close-modals.js";
import { getCustomDepositors, saveCustomDepositors } from "../core/custom-depositors.js";
import { closeChunkModal } from "../core/chunk-loader.js";
import { safeStorageSet } from "../core/cloud-config.js";
import { lsRemove, swallow } from "../core/diag.js";
import { isRealStaffAccount, isStaffCloudAccount } from "../core/session-role.js";
import { emitSignal } from "../core/signals.js";
import { toroiApi } from "../core/toroi-bridge.js";
import { invalidateAuthConfigCache } from "../app-lock/05-file-password.js";
import { AUTH_STORAGE_KEY, CLOUD_CLIENT_ID, STAFF_AUTH_STORAGE_KEY, TOROI_PRESETS_STORAGE_KEY } from "../pure/app-keys.js";
import { hasOwn } from "../pure/data-sanitize.js";
import { cloudLastSyncedMap, fbDb, setCloudApplyingRemote, needDb } from "../state/cloud-sync.js";
import { appRenderedOnce, cloudUser } from "../state/session.js";
import { saveManagerEmailsList } from "./04-cloud-role-class.js";
import { applyCloudRoleBodyClass } from "./04-cloud-role-class.js";
import { setReportRowsLocked } from "../core/edit-guards.js";
import { applyGatewayPublicConfigFromCloud } from "../notify/09-gateway-notify.js";
import { buildCloudSecurityPayloadObj, buildCloudSecurityPublicPayloadObj } from "./02-firebase-sdk-session.js";
import { rememberCloud } from "../state/cloud-known.js";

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
  const txRes = await needDb().ref(`stores/${storeId}/${key}`).transaction((remote) => {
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
  rememberCloud("base", [key], finalStr);
  if (finalStr !== localStr) {
    setCloudApplyingRemote(true);
    try { applyCloudSecurityPayloadObj(JSON.parse(finalStr), key); } catch (e) { swallow(e, "03-conflict-backup:128"); } finally { setCloudApplyingRemote(false); }
    // Sau khi gộp, so sánh lại bằng payload chuẩn của máy này để không đẩy lặp vô hạn
    rememberCloud("base", [key], JSON.stringify(key === "security" ? buildCloudSecurityPayloadObj() : buildCloudSecurityPublicPayloadObj()));
  }
}

/**
 * V27.3: nhận cấu hình bảo mật từ Cloud nhưng giữ mục máy này vừa đổi mà chưa gửi (VD thêm người nộp tiền lúc mất mạng).
 * Mốc đồng bộ được ghi lại theo từng mục: mục còn chờ gửi giữ mốc là số của Cloud, để lượt đẩy sau thấy khác và gửi tiếp.
 * @param {string} payload @param {string} secKey
 * @returns {boolean} true: còn mục của máy này chờ gửi
 */
export function applyCloudSecurityKeepingLocalEdits(payload, secKey) {
  const remote = JSON.parse(payload) || {};
  /** @returns {Record<string, unknown>} */
  const build = () => secKey === "security" ? buildCloudSecurityPayloadObj() : buildCloudSecurityPublicPayloadObj();
  /** @type {Record<string, unknown>} */
  let base = {};
  try { base = JSON.parse(cloudLastSyncedMap[secKey] || "{}") || {}; } catch (e) { swallow(e, "03-apply-security:base"); }
  const local = build();
  // Máy khác cũng vừa đổi đúng mục đó thì theo Cloud như trước.
  const kept = isRealStaffAccount() ? [] : Object.keys(local).filter(f => hasOwn(base, f)
    && JSON.stringify(local[f]) !== JSON.stringify(base[f]) && JSON.stringify(remote[f]) === JSON.stringify(base[f]));
  const next = { ...remote };
  kept.forEach(f => { next[f] = local[f]; });
  applyCloudSecurityPayloadObj(next, secKey);
  const now = build();
  kept.forEach(f => { now[f] = hasOwn(remote, f) ? remote[f] : null; });
  rememberCloud("base", [secKey], kept.length ? JSON.stringify(now) : payload);
  return kept.length > 0;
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
  const toroi = toroiApi();
  if (secKey === "securityPublic" && sec.toRoiPresets && toroi) {
    // nhận mẫu Tờ rơi từ Cloud (máy Quản lý khác vừa lưu)
    const trp = toroi.cleanPresets(sec.toRoiPresets);
    if (trp) {
      safeStorageSet(TOROI_PRESETS_STORAGE_KEY, JSON.stringify(trp));
      toroi.post("presets", trp);
    }
  }
  if (secKey === "securityPublic" && hasOwn(sec, "gatewayCfg")) {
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
    closePwModal();
    closeStaffPwModal();
    closeDepositorManagerModal();
    closeClearDataModal();
    closeChunkModal("export", "closeImportJsonModal", "importJsonModal");
    emitSignal("staffAccountSeen", appRenderedOnce); // phần đăng nhập khóa quyền Quản lý và hỏi mã NV
  }
}
