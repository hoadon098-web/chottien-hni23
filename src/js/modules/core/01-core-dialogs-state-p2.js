// Phần 2 của 01-core-dialogs-state.js (V22.0: tách để mỗi file dưới 450 dòng code). File này chỉ import từ file gốc, file gốc không import ngược lại.
import { emitSignal } from "./signals.js";
import { DEFAULT_STAFF } from "../pure/app-constants.js";
import { CLIENT_ERR_LOCAL_KEY, CLIENT_ERR_MAX_PER_SESSION, LOCAL_MIRROR_MAX_BYTES, LOCAL_STAFF_VIEW_KEY, LOCAL_STORAGE_META_KEY, STORAGE_KEY } from "../pure/app-keys.js";
import { hasOwn, isValidMonthKey } from "../pure/data-sanitize.js";
import { _hniIdbAvailable, _hniIdbLastPersistTs, _hniIdbLastWritePromise, clientErrCount, clientErrQueue, clientErrSeen, db, dbDataRevision, setCalcDayRenderCache, setClientErrCount, setDb, setDbDataRevision, setHniIdbLastPersistTs, setHniIdbLastWritePromise } from "../state/core.js";
import { cloudServerRole, cloudUser } from "../state/session.js";
import { otherTabActive } from "../state/pwa-boot.js";
import { monthSearchCorpusCache, setMonthSearchCorpusCache } from "../state/reports-import.js";
import { flushClientErrors } from "./client-errors.js";
import { buildCompactDbForStorage, getAppVersion, idbGetRecord, idbSetRecord, openHniIndexedDB, refreshStorageEngineBadge, sanitizeAndValidateDb, scrubCompactDbForStaffStorage } from "./01-core-dialogs-state.js";
import { getAllDepositorsMap } from "./custom-depositors.js";
import { getCloudBaseStorageKey, getCloudStoreId, getSavedCloudConfig, safeStorageSet } from "./cloud-config.js";
import { lsGet, lsRemove, lsSetStrict, swallow } from "./diag.js";
import { noteLocalSaveResult } from "./local-save-status.js";
import { shouldStoreStaffView } from "./session-role.js";

/** IndexedDB ghi hỏng: ghi đủ dữ liệu vào localStorage (lượt lưu mới hơn đã chạy thì để lượt đó lo). @param {string} jsonStr @param {number} snapTs @param {string} scope */
function saveFullToLocalStorage(jsonStr, snapTs, scope) {
  if (snapTs !== _hniIdbLastPersistTs || scope !== getActiveLocalStoreScopeId()) return true;
  try {
    lsSetStrict(STORAGE_KEY, jsonStr);
    lsSetStrict(LOCAL_STORAGE_META_KEY, JSON.stringify({ ts: snapTs, len: jsonStr.length, isPrimaryStub: false }));
    return true;
  } catch (e) { swallow(e, "01-core-dialogs-state-p2:full"); return false; }
}

export function persistDbToLocalStorage() {
  if (otherTabActive) return; // tab này đã nhường cho tab khác -> chỉ xem, không ghi
  const compact = buildCompactDbForStorage(db);
  if (shouldStoreStaffView()) {
    scrubCompactDbForStaffStorage(compact);
    // Chỉ khi máy chủ xác nhận là nhân viên: Quản lý chưa đọc được quyền cũng tạm bị coi là nhân viên.
    if (cloudServerRole === "staff" && cloudUser?.email) safeStorageSet(LOCAL_STAFF_VIEW_KEY, cloudUser.email);
  }
  const jsonStr = JSON.stringify(compact);
  const hasIdb = (typeof indexedDB !== "undefined" && indexedDB !== null && _hniIdbAvailable);
  const scope = getActiveLocalStoreScopeId();
  const snapTs = Math.max(Date.now(), _hniIdbLastPersistTs + 1);
  setHniIdbLastPersistTs(snapTs);

  if (!hasIdb) {
    const ok = safeStorageSet(STORAGE_KEY, jsonStr);
    noteLocalSaveResult(ok);
    return ok;
  }

  let mirroredOk = false;
  setHniIdbLastWritePromise(_hniIdbLastWritePromise
    .then(() => idbSetRecord(`db::${scope}`, { __hniIdbDb: true, savedAt: snapTs, app: getAppVersion(), storeId: scope, db: compact }))
    .catch(() => false)
    .then(ok => { noteLocalSaveResult(ok || mirroredOk || saveFullToLocalStorage(jsonStr, snapTs, scope)); return ok; }));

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
        const baseKey = getCloudBaseStorageKey();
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
    const parsed = JSON.parse(lsGet(STORAGE_KEY) || "null");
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
    if (shouldStoreStaffView()) {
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
    const baseLsKey = getCloudBaseStorageKey();
    const cbLsRaw = baseLsKey ? lsGet(baseLsKey) : null;
    if (cbRec && cbRec.map && typeof cbRec.map === "object" && !Array.isArray(cbRec.map)) {
      emitSignal("cloudBaseRestored", cbRec.map);
    } else if (cbLsRaw) {
      const parsedCb = JSON.parse(cbLsRaw);
      if (parsedCb && typeof parsedCb === "object" && !Array.isArray(parsedCb)) {
        await idbSetRecord(cbIdbKey, { savedAt: Date.now(), map: parsedCb });
        emitSignal("cloudBaseRestored", parsedCb);
      }
    }
  } catch (e) { swallow(e, "01-core-dialogs-state:504"); }

  refreshStorageEngineBadge();
  return { hydrated, migrated, engine: "IndexedDB" };
}
export function updateSaveIndicator() {
  // Đã ẩn thanh hiển thị trạng thái lưu theo yêu cầu tối giản giao diện V1.9
}
export function invalidatePerfCaches() {
  setDbDataRevision(dbDataRevision + 1);
  setCalcDayRenderCache(null);
  if (typeof monthSearchCorpusCache !== "undefined") setMonthSearchCorpusCache(null);
}
/** @param {string | number} mk */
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

/** @param {string} msg @param {string} where @param {string} stack */
export function recordClientError(msg, where, stack) {
  try {
    const m = String(msg == null ? "" : msg).replace(/\s+/g, " ").trim().slice(0, 300);
    if (!m || /ResizeObserver loop|^Script error\.?$/i.test(m)) return false;
    const w = String(where || "").slice(0, 200);
    const sig = m + "|" + w;
    if (clientErrSeen.has(sig) || clientErrCount >= CLIENT_ERR_MAX_PER_SESSION) return false;
    clientErrSeen.add(sig);
    setClientErrCount(clientErrCount + 1);
    const item = {
      at: Date.now(),
      msg: m,
      where: w,
      stack: String(stack || "").split("\n").slice(0, 8).join("\n").slice(0, 1200),
      ua: String((typeof navigator !== "undefined" && navigator.userAgent) || "").slice(0, 160)
    };
    clientErrQueue.push(item);
    try {
      const prev = JSON.parse(lsGet(CLIENT_ERR_LOCAL_KEY) || "[]");
      const list = (Array.isArray(prev) ? prev : []).concat([item]).slice(-30);
      lsSetStrict(CLIENT_ERR_LOCAL_KEY, JSON.stringify(list));
    } catch (e) { swallow(e, "01-core-dialogs-state:51"); }
    try { flushClientErrors(); } catch (e) { swallow(e, "01-core-dialogs-state:52"); }
    return true;
  } catch { return false; }
}
// Ghi lại lỗi chương trình (error / unhandledrejection) — gọi từ modules/boot/boot.js lúc nạp trang.
export function installClientErrorListeners() {
  if (typeof window !== "undefined" && window.addEventListener) {
    window.addEventListener("error", (e) => {
      if (!e || (e.target && e.target !== window && e.target.tagName)) return; // lỗi tải ảnh/script: bỏ qua
      const file = String(e.filename || "").split(/[\/?#]/).filter(Boolean).pop() || "";
      recordClientError(e.message || (e.error && e.error.message), file ? `${file}:${e.lineno || 0}:${e.colno || 0}` : "", e.error && e.error.stack);
    });
    window.addEventListener("unhandledrejection", (e) => {
      const r = e && e.reason;
      const msg = r && r.message ? r.message : (typeof r === "string" ? r : (r ? JSON.stringify(r).slice(0, 300) : "Promise bị từ chối"));
      if (/permission_denied|network error|client is offline|Failed to fetch/i.test(String(msg))) return; // lỗi mạng / quyền thường gặp, không phải lỗi chương trình
      recordClientError(msg, "promise", r && r.stack);
    });
  }
}

export function getActiveLocalStoreScopeId() {
  try {
    const sid = String(getCloudStoreId(getSavedCloudConfig()) || "HNI23").trim().toUpperCase();
    return sid || "HNI23";
  } catch (e) { swallow(e, "01-core-dialogs-state:229"); }
  return "HNI23";
}
