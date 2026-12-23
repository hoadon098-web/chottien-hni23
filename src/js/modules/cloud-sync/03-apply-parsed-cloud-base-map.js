// V22.1: tách từ 03-conflict-backup.js để các module không còn vòng phụ thuộc (bỏ cổng core/ports.js).
// Gồm: applyParsedCloudBaseMap
import { onSignal } from "../core/signals.js";
import { hasSingleDayMeaningfulData } from "../pure/day-has-data.js";
import { CLOUD_BASE_EQ_DB_MARKER } from "../pure/app-keys.js";
import { extractDayForCloud, extractMonthMetaForCloud } from "../pure/sync-core.js";
import { cloudPersistedEqDbKeys, setCloudBaseMapLoadedOnce, setCloudLastSyncedMap } from "../state/cloud-sync.js";
import { db } from "../state/core.js";

/**
 * @param {Record<string, unknown>} parsed
 */
export function applyParsedCloudBaseMap(parsed) {
  setCloudBaseMapLoadedOnce(true);
  cloudPersistedEqDbKeys.clear();
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return false;
  /** @type {Record<string, string>} */
  const restored = {};
  Object.keys(parsed).forEach(k => {
    const val = parsed[k];
    if (val === CLOUD_BASE_EQ_DB_MARKER) {
      const mDay = k.match(/^((?:19|20)\d{2}-(?:0[1-9]|1[0-2]))\/day\/([1-9]|[12]\d|3[01])$/);
      if (mDay) {
        const rawDay = db?.[mDay[1]]?.days?.[mDay[2]];
        if (rawDay && typeof rawDay === "object") {
          const cleanD = extractDayForCloud(rawDay);
          if (hasSingleDayMeaningfulData(cleanD)) {
            restored[k] = JSON.stringify(cleanD);
            cloudPersistedEqDbKeys.add(k);
          }
        }
        return;
      }
      const mMeta = k.match(/^((?:19|20)\d{2}-(?:0[1-9]|1[0-2]))\/meta$/);
      if (mMeta && db?.[mMeta[1]] && typeof db[mMeta[1]] === "object") {
        restored[k] = JSON.stringify(extractMonthMetaForCloud(db[mMeta[1]]));
        cloudPersistedEqDbKeys.add(k);
      }
      return;
    }
    if (typeof val === "string") restored[k] = val;
  });
  setCloudLastSyncedMap(restored);
  return true;
}

onSignal("cloudBaseRestored", applyParsedCloudBaseMap);
