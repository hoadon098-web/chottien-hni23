// V24.3: danh sách tháng chờ gửi Cloud (xóa / cắt bớt / đổi cấu hình) và mốc cấu hình tháng, lưu trên máy này.
import { lsGet, lsSetStrict, lsRemove, swallow } from "./diag.js";
import { PENDING_DIRTY_META_MONTHS_KEY, PENDING_MONTH_PRUNES_KEY, PENDING_MONTH_RESETS_KEY, PENDING_RESET_META_BASE_KEY } from "../pure/app-keys.js";
import { isValidMonthKey } from "../pure/data-sanitize.js";

export function readPendingResetMonths() {
  try { const a = JSON.parse(lsGet(PENDING_MONTH_RESETS_KEY) || "[]"); return Array.isArray(a) ? a.filter(isValidMonthKey) : []; } catch { return []; }
}

export function readPendingResetMetaBaselines() {
  try { const o = JSON.parse(lsGet(PENDING_RESET_META_BASE_KEY) || "{}"); return (o && typeof o === "object" && !Array.isArray(o)) ? o : {}; } catch { return {}; }
}

export function readPendingDirtyMetaMonths() {
  try { const a = JSON.parse(lsGet(PENDING_DIRTY_META_MONTHS_KEY) || "[]"); return Array.isArray(a) ? a.filter(isValidMonthKey) : []; } catch { return []; }
}

export function readPendingPruneMonths() {
  try { const a = JSON.parse(lsGet(PENDING_MONTH_PRUNES_KEY) || "[]"); return Array.isArray(a) ? a.filter(isValidMonthKey) : []; } catch { return []; }
}

/**
 * @param {string} mk
 */
export function clearPendingMonthResetForCloud(mk) {
  const arr = readPendingResetMonths().filter(x => x !== mk);
  try { if (arr.length) lsSetStrict(PENDING_MONTH_RESETS_KEY, JSON.stringify(arr)); else lsRemove(PENDING_MONTH_RESETS_KEY); } catch (e) { swallow(e, "01-cloud-config-core:203"); }
  try {
    const bases = readPendingResetMetaBaselines();
    if (mk in bases) {
      delete bases[mk];
      if (Object.keys(bases).length) lsSetStrict(PENDING_RESET_META_BASE_KEY, JSON.stringify(bases));
      else lsRemove(PENDING_RESET_META_BASE_KEY);
    }
  } catch (e) { swallow(e, "01-cloud-config-core:211"); }
}

/**
 * @param {string | number} mk
 */
export function clearPendingMonthPruneForCloud(mk) {
  if (!isValidMonthKey(mk)) return;
  const arr = readPendingPruneMonths().filter(x => x !== mk);
  try { if (arr.length) lsSetStrict(PENDING_MONTH_PRUNES_KEY, JSON.stringify(arr)); else lsRemove(PENDING_MONTH_PRUNES_KEY); } catch (e) { swallow(e, "01-cloud-config-core:224"); }
}
