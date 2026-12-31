// V22.1: tách từ 01-cloud-config-core.js, 02-firebase-sdk-session.js, 03-conflict-backup.js, 01-core-dialogs-state-p2.js để các module không còn vòng phụ thuộc (bỏ cổng core/ports.js).
// Gồm: cloudCfgKeyStream, encodeCloudCfgForStorage, decodeCloudCfgFromStorage, saveCloudCfgToStorage, getSavedCloudConfig, getCloudStoreId, getCloudBaseStorageKey, safeStorageSet
import { CLOUD_BASE_MAP_PREFIX, CLOUD_CFG_ENC_PREFIX, CLOUD_CFG_STORAGE_KEY, STORAGE_KEY } from "../pure/app-keys.js";
import { sha256Hex } from "../pure/password-hash.js";
import { isSharedReportFresh } from "./shared-report.js";
import { db } from "../state/core.js";
import { buildCompactDbForStorage, scrubCompactDbForStaffStorage } from "./01-core-dialogs-state.js";
import { lsGet, lsRemove, lsSetStrict, swallow } from "./diag.js";
import { shouldStoreStaffView } from "./session-role.js";
import { emitSignal } from "./signals.js";
import { showQuickToast } from "./ui-toast.js";

// ==================== HỆ THỐNG ĐỒNG BỘ CLOUD REAL-TIME (FIREBASE RTDB + AUTH) ====================
/**
 * @param {number} len
 */
export function cloudCfgKeyStream(len) {
  let ks = "", i = 0;
  while (ks.length < len * 2) ks += sha256Hex("HNI23|cloud-cfg|v1|" + (i++));
  const out = new Uint8Array(len);
  for (let j = 0; j < len; j++) out[j] = parseInt(ks.substr(j * 2, 2), 16);
  return out;
}
/**
 * @param {unknown} obj
 */
export function encodeCloudCfgForStorage(obj) {
  const bytes = new TextEncoder().encode(JSON.stringify(obj || {}));
  const ks = cloudCfgKeyStream(bytes.length);
  let bin = "";
  for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i] ^ ks[i]);
  return CLOUD_CFG_ENC_PREFIX + btoa(bin);
}
/**
 * @param {string} raw
 */
export function decodeCloudCfgFromStorage(raw) {
  if (!raw) return null;
  if (!String(raw).startsWith(CLOUD_CFG_ENC_PREFIX)) return JSON.parse(raw); // bản cũ (JSON trần) vẫn đọc được
  const bin = atob(String(raw).slice(CLOUD_CFG_ENC_PREFIX.length));
  const ks = cloudCfgKeyStream(bin.length);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i) ^ ks[i];
  return JSON.parse(new TextDecoder().decode(bytes));
}
/**
 * @param {unknown} cfg
 */
export function saveCloudCfgToStorage(cfg) { return safeStorageSet(CLOUD_CFG_STORAGE_KEY, encodeCloudCfgForStorage(cfg)); }

// Nạp Firebase SDK, cấu hình Cloud đã lưu, chế độ giữ phiên đăng nhập (máy chung / máy cá nhân), thông báo lỗi Auth,
// và dựng nội dung 2 nút bảo mật (security / securityPublic). (V16.1: phần gộp số đã chuyển sang lõi thuần, nay là src/js/modules/pure/sync-core.js)
export function getSavedCloudConfig() {
  let emb = null;
  try {
    const embEl = document.getElementById("hni23-cloud-config");
    if (embEl) {
      const txt = (embEl.textContent || "").trim();
      if (txt && txt !== "{}") {
        const ep = JSON.parse(txt);
        if (ep && ep.apiKey && ep.databaseURL) emb = ep;
      }
    }
  } catch (e) { swallow(e, "02-firebase-sdk-session:26"); }
  try {
    const raw = lsGet(CLOUD_CFG_STORAGE_KEY);
    if (raw) {
      const parsed = decodeCloudCfgFromStorage(raw);
      if (parsed && parsed.apiKey && parsed.databaseURL) {
        if (!String(raw).startsWith(CLOUD_CFG_ENC_PREFIX)) saveCloudCfgToStorage(parsed); // tự nâng cấp bản lưu cũ
        if (emb && (!emb.storeId || !parsed.storeId || emb.storeId === parsed.storeId)
            && (!emb.projectId || !parsed.projectId || emb.projectId === parsed.projectId)) {
          if (emb.appCheckSiteKey && (!parsed.appCheckSiteKey || emb.requireCloudLogin)) parsed.appCheckSiteKey = emb.appCheckSiteKey;
          if (emb.appCheckEnforced) parsed.appCheckEnforced = true;
          if (emb.gatewayUrl && (!parsed.gatewayUrl || emb.requireCloudLogin)) parsed.gatewayUrl = emb.gatewayUrl;
        }
        return parsed;
      }
    }
  } catch (e) { swallow(e, "02-firebase-sdk-session:41"); }
  // Kiểm tra cấu hình nhúng sẵn trong file index.html (khi triển khai lên Web Netlify)
  return emb;
}

// web chỉ dùng cho 1 cửa hàng HNI23 (đã bỏ chuyển cửa hàng)
/**
 * @param {unknown} cfg
 */
export function getCloudStoreId(cfg) {
  return "HNI23";
}

export function getCloudBaseStorageKey() {
  const cfg = getSavedCloudConfig();
  return CLOUD_BASE_MAP_PREFIX + getCloudStoreId(cfg);
}
/** @param {string} key @param {string} val */
export function safeStorageSet(key, val) {
  try {
    lsSetStrict(key, val);
    return true;
  } catch (err) {
    try {
      const cbRaw = lsGet("hni23_cloud_conflict_backups_v1");
      if (cbRaw) {
        const cbArr = JSON.parse(cbRaw);
        if (Array.isArray(cbArr) && cbArr.length > 3) {
          lsSetStrict("hni23_cloud_conflict_backups_v1", JSON.stringify(cbArr.slice(-3)));
        }
      }
    } catch (e) { swallow(e, "01-core-dialogs-state:526"); }
    try {
      emitSignal("storageFull", key); // Cloud chuyển bản mốc sang IndexedDB để nhường chỗ (cloud-sync/03-conflict-backup.js)
    } catch (e) { swallow(e, "01-core-dialogs-state:532"); }
    try {
      lsSetStrict(key, val);
      return true;
    } catch (e) { swallow(e, "01-core-dialogs-state:536"); }
    if (key === STORAGE_KEY && db && typeof db === "object") {
      try {
        let stripped = false;
        Object.keys(db).forEach(mk => {
          const days = db[mk]?.days;
          if (!days || typeof days !== "object") return;
          Object.keys(days).forEach(dk => {
            const d = days[dk];
            if (!d || !d.sharedReports || typeof d.sharedReports !== "object") return;
            const repKeys = Object.keys(d.sharedReports);
            if (!repKeys.length) return;
            if (d.locked) {
              d.sharedReports = {};
              stripped = true;
            } else {
              repKeys.forEach(rk => {
                if (!isSharedReportFresh(d.sharedReports[rk])) {
                  delete d.sharedReports[rk];
                  stripped = true;
                }
              });
            }
          });
        });
        if (stripped) {
          const compact2 = buildCompactDbForStorage(db);
          if (shouldStoreStaffView()) {
            scrubCompactDbForStaffStorage(compact2);
          }
          val = JSON.stringify(compact2);
        }
        lsSetStrict(key, val);
        return true;
      } catch (e) { swallow(e, "01-core-dialogs-state:570"); }
      try {
        const baseKey = getCloudBaseStorageKey();
        if (baseKey) lsRemove(baseKey);
        lsRemove("hni23_cloud_conflict_backups_v1");
        lsSetStrict(key, val);
        return true;
      } catch (e) { swallow(e, "01-core-dialogs-state:577"); }
    }
    console.warn("localStorage.setItem failed for", key, err);
    try {
      showQuickToast("⚠️ Bộ nhớ trình duyệt sắp đầy — hãy tải Sao lưu (.json) hoặc bật Cloud!");
    } catch (e) { swallow(e, "01-core-dialogs-state:582"); }
    return false;
  }
}

/**
 * @param {CloudConfig} [cfgOpt]
 */
export function getCloudAppCheckSiteKey(cfgOpt) {
  const cfg = (cfgOpt && typeof cfgOpt === "object") ? cfgOpt : getSavedCloudConfig();
  return String((cfg && cfg.appCheckSiteKey) || "").trim();
}
