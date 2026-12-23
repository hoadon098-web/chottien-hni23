// V24.3: danh sách tháng chờ gửi Cloud (xóa / cắt bớt / đổi cấu hình) và mốc cấu hình tháng, lưu trên máy này.
import { lsGet } from "./diag.js";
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



