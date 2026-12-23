// V24.3: mốc cấu hình tháng tạm tính trên máy này, dùng khi trộn với bản trên Cloud.
import { safeStorageSet } from "./cloud-config.js";
import { lsGet } from "./diag.js";
import { META_PSEUDO_BASE_KEY } from "../pure/app-keys.js";

export function getMetaPseudoBaseMap() {
  try { const o = JSON.parse(lsGet(META_PSEUDO_BASE_KEY) || "{}"); return (o && typeof o === "object") ? o : {}; }
  catch { return {}; }
}

/**
 * @param {string} mk
 */
export function getMetaPseudoBase(mk) {
  const v = getMetaPseudoBaseMap()[mk];
  return typeof v === "string" ? v : null;
}

/**
 * @param {string | number} mk
 * @param {string | null} str
 */
export function setMetaPseudoBase(mk, str) {
  const map = getMetaPseudoBaseMap();
  if (str) map[mk] = str; else delete map[mk];
  safeStorageSet(META_PSEUDO_BASE_KEY, JSON.stringify(map));
}
