// V24.3: báo số phiên bản của máy này lên Cloud và ghi nhận bản mới hơn thấy được.
import { getAppVersion } from "../core/01-core-dialogs-state.js";
import { getCloudServerTimestamp } from "../core/cloud-clock.js";
import { getCloudStoreId, getSavedCloudConfig } from "../core/cloud-config.js";
import { isRealStaffAccount } from "../core/session-role.js";
import { compareVersionStrings } from "../pure/version-compare.js";
import { cloudRemoteVersionNotice, fbDb, setCloudRemoteVersionNotice } from "../state/cloud-sync.js";
import { cloudUser, needUser } from "../state/session.js";

export function publishCloudVersionIfNewer() {
  if (!fbDb || !cloudUser || isRealStaffAccount()) return;
  const cfg = getSavedCloudConfig();
  if (!cfg) return;
  const storeId = getCloudStoreId(cfg);
  const vRef = fbDb.ref(`stores/${storeId}/appVersion`);
  vRef.transaction((cur) => {
    if (cur && cur.version && compareVersionStrings(cur.version, getAppVersion()) >= 0) return;
    return { version: getAppVersion(), updatedAt: getCloudServerTimestamp(), updatedBy: needUser().email || "manager" };
  }).catch(() => {});
}

// ghi nhận số bản mới thấy được (từ Cloud hoặc từ trang web) — chỉ nâng lên, không hạ xuống.
/**
 * @param {string} ver
 */
export function noteRemoteAppVersion(ver) {
  const v = String(ver || "").trim();
  if (!v) return;
  if (!cloudRemoteVersionNotice || compareVersionStrings(v, cloudRemoteVersionNotice) > 0) setCloudRemoteVersionNotice(v);
}
