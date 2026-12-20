// Phần 2 của 01-core-dialogs-state.js (V22.0: tách để mỗi file dưới 450 dòng code). File này chỉ import từ file gốc, file gốc không import ngược lại.
import { _hniIdbAvailable, _hniIdbLastPersistTs, _hniIdbLastWritePromise, cloudPendingDirtyKeys, db, dbDataRevision, setCalcDayRenderCache, setDb, setDbDataRevision, setHniIdbLastPersistTs, setHniIdbLastWritePromise } from "../state/core.js";
import { applyParsedCloudBaseMap, getAllDepositorsMap, getCloudBaseStorageKey, markLocalUpdatedAndSync, materializeCloudBaseForDirty, persistCloudBaseMap } from "./ports.js";
import { isRealStaffAccount, recordStaffPendingFromDirty } from "../undo-auth-admin/06-staff-code-unlock.js";
import { isSharedReportFresh } from "../reports-import/00-reports-core-helpers.js";
import { hasOwn, isValidMonthKey } from "../pure/data-sanitize.js";
import { LOCAL_MIRROR_MAX_BYTES, LOCAL_STORAGE_META_KEY, STORAGE_KEY } from "../pure/app-keys.js";
import { DEFAULT_STAFF } from "../pure/app-constants.js";
import { managerPreviewStaffMode } from "../state/undo-auth-admin.js";
import { monthSearchCorpusCache, setMonthSearchCorpusCache } from "../state/reports-import.js";
import { showQuickToast } from "./ui-toast.js";
import { otherTabActive } from "../state/pwa-boot.js";
import { lsGet, lsRemove, lsSetStrict, swallow } from "./diag.js";
import { buildCompactDbForStorage, getActiveLocalStoreScopeId, getAppVersion, idbGetRecord, idbSetRecord, openHniIndexedDB, refreshStorageEngineBadge, sanitizeAndValidateDb, scrubCompactDbForStaffStorage } from "./01-core-dialogs-state.js";

export function persistDbToLocalStorage() {
  if (otherTabActive) return; // tab này đã nhường cho tab khác -> chỉ xem, không ghi
  const compact = buildCompactDbForStorage(db);
  if (typeof isRealStaffAccount === "function" && isRealStaffAccount()) {
    scrubCompactDbForStaffStorage(compact);
  }
  const jsonStr = JSON.stringify(compact);
  const hasIdb = (typeof indexedDB !== "undefined" && indexedDB !== null && _hniIdbAvailable);
  const scope = getActiveLocalStoreScopeId();
  const snapTs = Math.max(Date.now(), _hniIdbLastPersistTs + 1);
  setHniIdbLastPersistTs(snapTs);

  if (!hasIdb) {
    return safeStorageSet(STORAGE_KEY, jsonStr);
  }

  setHniIdbLastWritePromise(_hniIdbLastWritePromise
    .then(() => idbSetRecord(`db::${scope}`, { __hniIdbDb: true, savedAt: snapTs, app: getAppVersion(), storeId: scope, db: compact }))
    .catch(() => false));

  let mirroredOk = false;
  if (jsonStr.length <= LOCAL_MIRROR_MAX_BYTES) {
    try {
      lsSetStrict(STORAGE_KEY, jsonStr);
      lsSetStrict(LOCAL_STORAGE_META_KEY, JSON.stringify({ ts: snapTs, len: jsonStr.length, isPrimaryStub: false }));
      mirroredOk = true;
    } catch (e) { swallow(e, "01-core-dialogs-state:388"); }
  }
  if (!mirroredOk) {
    const stub = JSON.stringify({ __idbPrimary: true, savedAt: snapTs, storeId: scope });
    try {
      lsSetStrict(STORAGE_KEY, stub);
      lsSetStrict(LOCAL_STORAGE_META_KEY, JSON.stringify({ ts: snapTs, len: stub.length, isPrimaryStub: true }));
    } catch {
      try {
        const baseKey = (typeof getCloudBaseStorageKey === "function") ? getCloudBaseStorageKey() : "";
        if (baseKey) lsRemove(baseKey);
        lsRemove("hni23_cloud_conflict_backups_v1");
        lsSetStrict(STORAGE_KEY, stub);
        lsSetStrict(LOCAL_STORAGE_META_KEY, JSON.stringify({ ts: snapTs, len: stub.length, isPrimaryStub: true }));
      } catch (e) { swallow(e, "01-core-dialogs-state:402"); }
    }
  }
  refreshStorageEngineBadge();
  return true;
}
export function loadDB() {
  try {
    const parsed = JSON.parse(lsGet(STORAGE_KEY));
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed) || parsed.__idbPrimary) return {};
    return parsed;
  } catch {
    return {};
  }
}
export async function hydrateDbFromIndexedDB() {
  if (typeof indexedDB === "undefined" || !indexedDB || !_hniIdbAvailable) {
    refreshStorageEngineBadge();
    return { hydrated: false, migrated: false, engine: "localStorage" };
  }
  const conn = await openHniIndexedDB();
  if (!conn) {
    refreshStorageEngineBadge();
    return { hydrated: false, migrated: false, engine: "localStorage" };
  }
  const scope = getActiveLocalStoreScopeId();
  const dbKey = `db::${scope}`;
  let rec = null;
  try { rec = await idbGetRecord(dbKey); } catch { rec = null; }

  let lsRaw = null;
  let lsObj = null;
  let lsMeta = null;
  try {
    lsRaw = lsGet(STORAGE_KEY);
    if (lsRaw) {
      const p = JSON.parse(lsRaw);
      if (p && typeof p === "object" && !Array.isArray(p)) lsObj = p;
    }
    const mRaw = lsGet(LOCAL_STORAGE_META_KEY);
    if (mRaw) lsMeta = JSON.parse(mRaw);
  } catch (e) { swallow(e, "01-core-dialogs-state:445"); }

  const lsIsReal = !!(lsObj && !lsObj.__idbPrimary);
  const lsWasExternalEdit = !!(lsIsReal && lsRaw && (!lsMeta || lsMeta.isPrimaryStub || lsMeta.len !== lsRaw.length));
  const idbHasDb = !!(rec && rec.__hniIdbDb && rec.db && typeof rec.db === "object" && !Array.isArray(rec.db));
  const lsNewerThanIdb = !!(lsIsReal && lsMeta && typeof lsMeta.ts === "number" && (!idbHasDb || lsMeta.ts > (Number(rec.savedAt) || 0)));

  let hydrated = false;
  let migrated = false;
  if (idbHasDb && !lsWasExternalEdit && !lsNewerThanIdb) {
    setDb(sanitizeAndValidateDb(rec.db));
    invalidatePerfCaches();
    hydrated = true;
    const savedAt = Number(rec.savedAt) || Date.now();
    if (savedAt > _hniIdbLastPersistTs) setHniIdbLastPersistTs(savedAt);
  } else if (lsIsReal && (Object.keys(lsObj).length > 0 || !idbHasDb)) {
    setDb(sanitizeAndValidateDb(lsObj));
    invalidatePerfCaches();
    const compact = buildCompactDbForStorage(db);
    if (typeof isRealStaffAccount === "function" && isRealStaffAccount()) {
      scrubCompactDbForStaffStorage(compact);
    }
    const snapTs = Math.max(Date.now(), _hniIdbLastPersistTs + 1);
    setHniIdbLastPersistTs(snapTs);
    await idbSetRecord(dbKey, { __hniIdbDb: true, savedAt: snapTs, app: getAppVersion(), storeId: scope, db: compact });
    const jsonStr = JSON.stringify(compact);
    try {
      if (jsonStr.length <= LOCAL_MIRROR_MAX_BYTES) {
        lsSetStrict(LOCAL_STORAGE_META_KEY, JSON.stringify({ ts: snapTs, len: jsonStr.length, isPrimaryStub: false }));
      } else {
        const stub = JSON.stringify({ __idbPrimary: true, savedAt: snapTs, storeId: scope });
        lsSetStrict(STORAGE_KEY, stub);
        lsSetStrict(LOCAL_STORAGE_META_KEY, JSON.stringify({ ts: snapTs, len: stub.length, isPrimaryStub: true }));
      }
    } catch (e) { swallow(e, "01-core-dialogs-state:479"); }
    migrated = !idbHasDb;
    hydrated = true;
  } else if (!idbHasDb) {
    const curKeys = (db && typeof db === "object") ? Object.keys(db).filter(isValidMonthKey) : [];
    if (curKeys.length > 0) {
      await idbSetRecord(dbKey, { __hniIdbDb: true, savedAt: Date.now(), app: getAppVersion(), storeId: scope, db: buildCompactDbForStorage(db) });
    }
  }

  // Hydrate or migrate persisted Cloud baseline fingerprints
  try {
    const cbIdbKey = `cloud_base::${scope}`;
    const cbRec = await idbGetRecord(cbIdbKey);
    const baseLsKey = (typeof getCloudBaseStorageKey === "function") ? getCloudBaseStorageKey() : "";
    const cbLsRaw = baseLsKey ? lsGet(baseLsKey) : null;
    if (cbRec && cbRec.map && typeof cbRec.map === "object" && !Array.isArray(cbRec.map)) {
      if (typeof applyParsedCloudBaseMap === "function") applyParsedCloudBaseMap(cbRec.map);
    } else if (cbLsRaw) {
      const parsedCb = JSON.parse(cbLsRaw);
      if (parsedCb && typeof parsedCb === "object" && !Array.isArray(parsedCb)) {
        await idbSetRecord(cbIdbKey, { savedAt: Date.now(), map: parsedCb });
        if (typeof applyParsedCloudBaseMap === "function") applyParsedCloudBaseMap(parsedCb);
      }
    }
  } catch (e) { swallow(e, "01-core-dialogs-state:504"); }

  refreshStorageEngineBadge();
  return { hydrated, migrated, engine: "IndexedDB" };
}
export function updateSaveIndicator() {
  // Đã ẩn thanh hiển thị trạng thái lưu theo yêu cầu tối giản giao diện V1.9
}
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
      const baseKey = (typeof getCloudBaseStorageKey === "function") ? getCloudBaseStorageKey() : "";
      if (baseKey && key !== baseKey && typeof persistCloudBaseMap === "function") {
        persistCloudBaseMap();
      }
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
            } else if (typeof isSharedReportFresh === "function") {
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
          if (typeof isRealStaffAccount === "function" && isRealStaffAccount()) {
            scrubCompactDbForStaffStorage(compact2);
          }
          val = JSON.stringify(compact2);
        }
        lsSetStrict(key, val);
        return true;
      } catch (e) { swallow(e, "01-core-dialogs-state:570"); }
      try {
        const baseKey = (typeof getCloudBaseStorageKey === "function") ? getCloudBaseStorageKey() : "";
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
export function invalidatePerfCaches() {
  setDbDataRevision(dbDataRevision + 1);
  setCalcDayRenderCache(null);
  if (typeof monthSearchCorpusCache !== "undefined") setMonthSearchCorpusCache(null);
}
export function saveDB(dirtyHint) {
  invalidatePerfCaches();
  if (typeof managerPreviewStaffMode !== "undefined" && managerPreviewStaffMode) {
    return; // Chế độ Xem thử Nhân viên (Sandbox Test): giữ toàn bộ thay đổi & file nạp trên RAM, KHÔNG lưu máy / KHÔNG đẩy Cloud!
  }
  if (dirtyHint === "local_only") {
    persistDbToLocalStorage();
    updateSaveIndicator();
    return;
  }
  if (dirtyHint === "all" || !dirtyHint) {
    cloudPendingDirtyKeys.add("__ALL__");
  } else if (Array.isArray(dirtyHint)) {
    dirtyHint.forEach(k => { if (k) cloudPendingDirtyKeys.add(String(k)); });
  } else {
    cloudPendingDirtyKeys.add(String(dirtyHint));
  }
  try { recordStaffPendingFromDirty(dirtyHint); } catch (e) { swallow(e, "01-core-dialogs-state:610"); }
  try { if (typeof materializeCloudBaseForDirty === "function") materializeCloudBaseForDirty(dirtyHint); } catch (e) { swallow(e, "01-core-dialogs-state:611"); }
  persistDbToLocalStorage();
  updateSaveIndicator();
  markLocalUpdatedAndSync();
}
export function getInheritedTemplateForNewMonth(mk) {
  // Khi tạo 1 tháng mới, kế thừa bản sao ĐỘC LẬP danh sách nhân sự từ tháng gần nhất trước đó (k < mk)
  // giúp tháng mới tự dùng nhân sự mới nhất mà KHÔNG ảnh hưởng dữ liệu / tên nhân sự của các tháng cũ!
  const prevKeys = Object.keys(db || {})
    .filter(k => isValidMonthKey(k) && k < mk && hasOwn(db, k) && db[k] && Array.isArray(db[k].staff) && db[k].staff.length === 9)
    .sort();
  if (prevKeys.length) {
    const srcMonth = db[prevKeys[prevKeys.length - 1]];
    const allDeps = getAllDepositorsMap();
    const staff = Array.from({ length: 9 }, (_, i) => {
      const st = srcMonth.staff[i];
      return (st && typeof st === "object" && !Array.isArray(st))
        ? JSON.parse(JSON.stringify(st))
        : { ...DEFAULT_STAFF[i] };
    });
    return {
      staff,
      defaultSatSubmit: srcMonth.defaultSatSubmit === "Không" ? "Không" : "Có",
      depositorKey: (typeof srcMonth.depositorKey === "string" && hasOwn(allDeps, srcMonth.depositorKey)) ? srcMonth.depositorKey : "toan"
    };
  }
  return {
    staff: JSON.parse(JSON.stringify(DEFAULT_STAFF)),
    defaultSatSubmit: "Có",
    depositorKey: "toan"
  };
}
