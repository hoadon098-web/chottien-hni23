// V30.0: gửi xong thì áp các thay đổi Cloud đã xếp hàng trong lúc gửi (tách từ 13-push-staff.js). Mỗi loại thay đổi một hàm trong HANDLERS.
import { invalidatePerfCaches, persistDbToLocalStorage } from "../core/01-core-dialogs-state-p2.js";
import { safeStorageSet } from "../core/cloud-config.js";
import { emitSignal } from "../core/signals.js";
import { getActiveStaffSelfEditIdx } from "../core/staff-self-edit.js";
import { syncLocalDiskOnly } from "../device-files/07-build-full-snapshot.js";
import { SNAPSHOT_TS_KEY } from "../pure/app-keys.js";
import { forgetCloud } from "../state/cloud-known.js";
import { cloudLastDayCommittedTsMap, fbDb, needDb, setCloudApplyingRemote, setCloudLastSyncTimeStr, setCloudPushNeedsRetry } from "../state/cloud-sync.js";
import { cloudPendingDirtyKeys } from "../state/core.js";
import { managerPreviewStaffMode, setPreviewDeferredCloudPull } from "../state/session.js";
import { isSelfDeletedDayEcho } from "./01-cloud-config-core.js";
import { persistCloudBaseMap } from "./03-persist-cloud-base-map.js";
import { applyRemoteMetaNode } from "./06-remote-apply.js";
import { applyRemoteDaySharedNode, applyRemoteDayStaffGroup, scheduleSafeRemoteUIRefresh } from "./06-schedule-safe-remote-uirefresh.js";
import { applyRemoteDayPublicNode, applyRemoteDaySlotProjectionNode } from "./07d-remote-projections.js";
import { applyRemoteDayNode } from "./08-apply-remote-day.js";
import { takeQueuedRemote } from "./09b-remote-queue.js";
import { applyRemoteDayRemoval, handleRemoteMetaRemoved } from "./08c-remote-removal.js";
import { forgetAbsorbedShared, forgetAbsorbedStaffSlot } from "./13b-staff-slot-catchup.js";
import { updateCloudStatusUI } from "./15-update-cloud-status-ui.js";

/** @typedef {import("./09b-remote-queue.js").QueuedRemote} QueuedRemote */
/** Lượt gửi vừa xong. @typedef {{ storeId: string, committedDayKeys: Set<string>, committedStaffPaths: Map<string, Set<string>>, cleanedDayKeys?: Map<string, CloudCleanedDayInfo>, prePushBases?: Map<string, string> }} PushDone */
/** touchedBase: chỉ mốc gộp đổi, số trên máy không đổi. @typedef {{ changed: boolean, needsPushBack: boolean, touchedBase?: boolean }} ApplyResult */

/** @type {ApplyResult} */
const NOTHING = { changed: false, needsPushBack: false };
/** @param {QueuedRemote} q */
const dayKeyOf = (q) => `${q.mk}/day/${q.dk}`;

/** Số trên máy vừa đổi theo Cloud: lưu máy, lưu mốc gộp, vẽ lại. @param {{ snapshotTs?: boolean, syncTime?: boolean }} [opts] */
function saveAfterRemote(opts = {}) {
  invalidatePerfCaches();
  persistDbToLocalStorage();
  if (opts.snapshotTs) safeStorageSet(SNAPSHOT_TS_KEY, String(Date.now()));
  persistCloudBaseMap();
  if (opts.syncTime) setCloudLastSyncTimeStr(new Date().toLocaleTimeString("vi-VN", { timeZone: "Asia/Ho_Chi_Minh" }));
  syncLocalDiskOnly();
  updateCloudStatusUI();
  scheduleSafeRemoteUIRefresh();
}

/** Bản chính của ngày bị xóa trong lúc máy này vừa ghi ngày đó: đọc lại Cloud, đúng là không còn thì mới xóa trên máy. @param {QueuedRemote} q @param {PushDone} done */
function removeDayIfReallyGone(q, done) {
  needDb().ref(`stores/${done.storeId}/months/${q.mk}/days/${q.dk}`).once("value").then((sn) => {
    if (!sn.val() && !cloudPendingDirtyKeys.has(dayKeyOf(q)) && applyRemoteDayRemoval(q.mk, String(q.dk))) saveAfterRemote();
  }).catch(() => {});
}

/** Như trên cho máy Nhân viên: chỉ xóa khi bản chung và mọi cột vừa gửi đều không còn. @param {QueuedRemote} q @param {PushDone} done */
function removeStaffDayIfReallyGone(q, done) {
  const month = `stores/${done.storeId}/months/${q.mk}`;
  const staffPaths = new Set(done.committedStaffPaths.get(dayKeyOf(q)) || []);
  const actSlot = getActiveStaffSelfEditIdx(q.mk, Number(q.dk));
  if (actSlot >= 0) staffPaths.add(`${month}/dayStaff/${q.dk}/${actSlot}`);
  Promise.all([`${month}/dayPublic/${q.dk}`, ...staffPaths].map(p => needDb().ref(p).once("value").then((sn) => !!sn.val())))
    .then(([pubExists, ...staffExists]) => {
      if (pubExists) return;
      if (staffExists.some(Boolean)) forgetCloud("dayPublic", [q.mk, String(q.dk)]);
      else if (applyRemoteDayRemoval(q.mk, String(q.dk))) saveAfterRemote();
    }).catch(() => {});
}

/** @param {QueuedRemote} q @param {PushDone} done @returns {ApplyResult} */
function applyDayRemoved(q, done) {
  // Tự xóa nút trống của chính máy này (xếp hàng trong lúc đẩy) -> bỏ qua.
  if (q.kind === "dayRemoved" && isSelfDeletedDayEcho(dayKeyOf(q), q.val)) return NOTHING;
  if (done.committedDayKeys.has(dayKeyOf(q)) && fbDb) {
    if (q.kind === "dayRemoved") removeDayIfReallyGone(q, done);
    else removeStaffDayIfReallyGone(q, done);
    return NOTHING;
  }
  return { changed: applyRemoteDayRemoval(q.mk, String(q.dk), true), needsPushBack: false, touchedBase: true };
}

/** Lượt gửi vừa dọn nhánh Nhân viên của ngày này: chỉ gộp cột Nhân viên gửi SAU bản đã gộp, và chỉ khi cột đó còn trên Cloud.
 * @param {QueuedRemote} q @param {PushDone} done @param {CloudCleanedDayInfo} cleaned */
function applyStaffSentAfterClean(q, done, cleaned) {
  if (cleaned.hardWipe || cleaned.locked || !fbDb) return;
  const val = q.val || {};
  const newer = Object.keys(val).filter(sk => {
    const node = val[sk];
    return node && typeof node.payload === "string" && Number(node.updatedAt || 0) > (Number(cleaned.seenSlotMergedAt?.[String(sk)]) || 0);
  });
  if (!newer.length) return;
  fbDb.ref(`stores/${done.storeId}/months/${q.mk}/dayStaff/${q.dk}`).once("value").then((sn) => {
    const live = sn && typeof sn.val === "function" ? sn.val() : null;
    if (!live || typeof live !== "object") return;
    const still = Object.fromEntries(newer.filter(sk => live[sk] && typeof live[sk].payload === "string").map(sk => [sk, live[sk]]));
    if (!Object.keys(still).length) return;
    let res = NOTHING;
    setCloudApplyingRemote(true);
    try { res = applyRemoteDayStaffGroup(q.mk, String(q.dk), still, true, false, done.prePushBases?.get(dayKeyOf(q))); } finally { setCloudApplyingRemote(false); }
    if (res.changed) saveAfterRemote({ snapshotTs: true });
    if (res.needsPushBack) {
      cloudPendingDirtyKeys.add(dayKeyOf(q));
      setCloudPushNeedsRetry(true);
      emitSignal("cloudPushSoon");
    }
  }).catch(() => {});
}

/** @type {Record<import("./09b-remote-queue.js").QueuedKind, (q: QueuedRemote, done: PushDone) => ApplyResult>} */
const HANDLERS = {
  meta: (q) => (q.val ? applyRemoteMetaNode(q.mk, q.val) : NOTHING),
  metaRemoved: (q) => (handleRemoteMetaRemoved(q.mk, true) ? { changed: true, needsPushBack: false } : { ...NOTHING, touchedBase: true }),
  day(q, done) {
    // Bản Cloud cũ hơn lần máy này vừa ghi xong (transaction đã gộp bản mới nhất) -> bỏ qua, không áp số cũ.
    const older = done.committedDayKeys.has(dayKeyOf(q)) && (Number(q.val?.updatedAt) || 0) <= (Number(cloudLastDayCommittedTsMap[dayKeyOf(q)]) || 0);
    return q.val && !older ? applyRemoteDayNode(q.mk, String(q.dk), q.val) : NOTHING;
  },
  dayRemoved: applyDayRemoved,
  dayPubRemoved: applyDayRemoved,
  dayPublic: (q) => (q.val ? applyRemoteDayPublicNode(q.mk, String(q.dk), q.val) : NOTHING),
  dayShared: (q, done) => (q.val && !done.cleanedDayKeys?.get(dayKeyOf(q)) ? applyRemoteDaySharedNode(q.mk, String(q.dk), q.val) : NOTHING),
  daySharedRemoved(q) { forgetAbsorbedShared(q.mk, String(q.dk)); return NOTHING; },
  dayStaff(q, done) {
    const cleaned = done.cleanedDayKeys?.get(dayKeyOf(q));
    if (!q.val) return NOTHING;
    if (cleaned) { applyStaffSentAfterClean(q, done, cleaned); return NOTHING; }
    return applyRemoteDayStaffGroup(q.mk, String(q.dk), q.val, !!q.isPartial, false, done.prePushBases?.get(dayKeyOf(q)));
  },
  dayStaffRemoved(q) {
    forgetCloud("dayStaff", [q.mk, String(q.dk)]);
    for (let s = 0; s <= 8; s++) forgetCloud("slotSent", [`${q.mk}/dayStaff/${q.dk}/${s}`]);
    return NOTHING;
  },
  dayStaffSlotRemoved(q) { forgetAbsorbedStaffSlot(q.mk, String(q.dk), Number(q.slot)); return NOTHING; },
  daySlot: (q) => (q.val ? applyRemoteDaySlotProjectionNode(q.mk, String(q.dk), Number(q.slot), q.val) : NOTHING),
  daySlotRemoved(q) { forgetCloud("daySlots", [q.mk, String(q.dk), Number(q.slot)]); return NOTHING; }
};

/**
 * Áp hàng chờ sau khi gửi xong. Trả về true nếu có ngày cần gửi lại lên Cloud.
 * @param {string} storeId
 * @param {Set<string>} committedDayKeys
 * @param {Map<string, Set<string>>} committedStaffPaths
 * @param {Map<string, CloudCleanedDayInfo>} [cleanedDayKeys]
 * @param {Map<string, string>} [prePushBases] bản ngày trước khi máy Quản lý sửa, theo khóa ngày
 */
export function applyQueuedRemoteNodesAfterPush(storeId, committedDayKeys, committedStaffPaths, cleanedDayKeys, prePushBases) {
  const queued = takeQueuedRemote();
  if (!queued.length) return false;
  if (managerPreviewStaffMode) { setPreviewDeferredCloudPull(true); return false; }
  const done = { storeId, committedDayKeys, committedStaffPaths, cleanedDayKeys, prePushBases };
  let changed = false, touchedBase = false, pushBack = false;
  setCloudApplyingRemote(true);
  try {
    queued.forEach(q => {
      const r = HANDLERS[q.kind] ? HANDLERS[q.kind](q, done) : NOTHING;
      if (r.changed) changed = true;
      if (r.touchedBase) touchedBase = true;
      if (r.needsPushBack) {
        cloudPendingDirtyKeys.add(q.kind === "meta" ? `${q.mk}/meta` : dayKeyOf(q));
        pushBack = true;
      }
    });
  } finally {
    setCloudApplyingRemote(false);
  }
  if (changed) saveAfterRemote({ snapshotTs: true, syncTime: true });
  else if (touchedBase) persistCloudBaseMap();
  if (pushBack) setCloudPushNeedsRetry(true);
  return pushBack;
}
