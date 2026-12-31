// V30.0: còn tháng cũ nào chờ nén lên Cloud mà gửi lại được không (tách từ 11b-push-batch.js, vòng thử lại của bộ nghe cũng hỏi).
import { isRealStaffAccount } from "../core/session-role.js";
import { hasSingleDayMeaningfulData } from "../pure/day-has-data.js";
import { isValidDayKey } from "../pure/data-sanitize.js";
import { extractDayForCloud } from "../pure/sync-core.js";
import { cloudDeniedKeys, cloudForceOverwriteKeys, cloudLastSyncedMap } from "../state/cloud-sync.js";
import { db } from "../state/core.js";
import { readPendingPruneMonths } from "../core/cloud-pending.js";

export function hasRetryablePendingPruneMonths() {
  if (isRealStaffAccount()) return false;
  const prunes = readPendingPruneMonths();
  if (!prunes.length) return false;
  const deniedKeys = Array.from(cloudDeniedKeys.keys());
  return prunes.some(pmk => {
    const pfx = `${pmk}/day/`;
    const metaKey = `${pmk}/meta`;
    const hasDenied = deniedKeys.some(k => k.startsWith(pfx) || k === metaKey);
    if (!hasDenied) return true;
    const days = db?.[pmk]?.days;
    if (!days || typeof days !== "object") return false;
    return Object.keys(days).some(dk => {
      if (!isValidDayKey(dk) || !days[dk]) return false;
      const dKey = `${pmk}/day/${dk}`;
      const dObj = extractDayForCloud(days[dk]);
      const hasBase = !!cloudLastSyncedMap[dKey];
      if (!hasSingleDayMeaningfulData(dObj) && !hasBase && !cloudForceOverwriteKeys.has(dKey)) return false;
      const dStr = JSON.stringify(dObj);
      if (cloudDeniedKeys.has(dKey) && cloudDeniedKeys.get(dKey) === dStr) return false;
      return dStr !== cloudLastSyncedMap[dKey] || cloudForceOverwriteKeys.has(dKey);
    });
  });
}
