// V24.3: giờ của máy chủ Cloud (bù lệch giờ máy) — nhóm nào cũng dùng.
import { firebaseSdk, needSdk } from "./app-globals.js";
import { cloudServerTimeOffsetMs } from "../state/cloud-sync.js";
import { cloudUser } from "../state/session.js";
import { vnDateParts } from "../pure/format-vn.js";

export function getCloudNowMs() {
  return Math.round(Date.now() + (cloudUser ? (Number(cloudServerTimeOffsetMs) || 0) : 0));
}

export function getCloudServerTimestamp() {
  return (typeof window !== "undefined" && firebaseSdk() && needSdk().database && needSdk().database.ServerValue)
    ? needSdk().database.ServerValue.TIMESTAMP
    : getCloudNowMs();
}

/** @param {number} [d] */
export function localDateKey(d) {
  return vnDateParts(d != null ? d : getCloudNowMs()).isoDate;
}
