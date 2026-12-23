// V24.3: ghi nhật ký chung của cửa hàng lên Cloud (ai làm gì, lúc nào).
import { firebaseSdk, needSdk } from "./app-globals.js";
import { getCloudStoreId, getSavedCloudConfig } from "./cloud-config.js";
import { getCloudRole } from "./session-role.js";
import { fbDb } from "../state/cloud-sync.js";
import { cloudUser, managerPreviewStaffMode } from "../state/session.js";

/** @param {string} action @param {string} detail */
export function auditLog(action, detail) {
  try {
    if (!fbDb || !cloudUser || !cloudUser.email || managerPreviewStaffMode || !firebaseSdk()) return;
    const storeId = getCloudStoreId(getSavedCloudConfig());
    fbDb.ref(`stores/${storeId}/audit`).push().set({
      ts: needSdk().database.ServerValue.TIMESTAMP,
      by: cloudUser.email,
      role: String(getCloudRole() || "").slice(0, 20),
      action: String(action || "").slice(0, 80),
      detail: String(detail || "").slice(0, 500)
    }).catch(err => console.warn("Không ghi được nhật ký:", err));
  } catch (err) { console.warn("auditLog", err); }
}
