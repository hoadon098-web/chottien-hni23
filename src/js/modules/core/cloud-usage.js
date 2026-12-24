// V24.4: dung lượng từng tháng trên Cloud, ghi nhớ trên máy này.
import { safeStorageSet } from "./cloud-config.js";
import { lsGet } from "./diag.js";
import { CLOUD_USAGE_KEY } from "../pure/app-keys.js";
import { isValidMonthKey } from "../pure/data-sanitize.js";

/** @param {string} key @param {unknown} fallback */
export function readJsonLS(key, fallback) {
  try { const v = JSON.parse(lsGet(key) || "null"); return (v && typeof v === "object") ? v : fallback; } catch { return fallback; }
}

export function getCloudUsageInfo() {
  const u = readJsonLS(CLOUD_USAGE_KEY, {});
  if (!u.months || typeof u.months !== "object") u.months = {};
  if (!Array.isArray(u.monthKeys)) u.monthKeys = [];
  return u;
}

/** @param {string} u */
export function saveCloudUsageInfo(u) { safeStorageSet(CLOUD_USAGE_KEY, JSON.stringify(u)); }

/** @param {unknown} monthVal @param {string | number} mk */
export function recordCloudMonthSize(mk, monthVal) {
  if (!isValidMonthKey(mk)) return;
  const u = getCloudUsageInfo();
  if (monthVal) {
    u.months[mk] = JSON.stringify(monthVal).length;
    if (!u.monthKeys.includes(mk)) u.monthKeys.push(mk);
  } else {
    delete u.months[mk];
    u.monthKeys = u.monthKeys.filter((/** @type {string} */ k) => k !== mk);
  }
  saveCloudUsageInfo(u);
}
