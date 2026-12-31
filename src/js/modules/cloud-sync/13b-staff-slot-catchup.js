// V28.1: máy Nhân viên gửi cột của mình đúng lúc Quản lý vừa sửa một ô trong cột đó (bản gửi chưa kịp có số Quản lý sửa).
// Máy Quản lý nhận cả cột của Nhân viên nên số Quản lý sửa bị mất. Ở đây máy Nhân viên nhận ra và gộp số đó rồi gửi lại.
import { persistDbToLocalStorage } from "../core/01-core-dialogs-state-p2.js";
import { getCloudServerTimestamp } from "../core/cloud-clock.js";
import { swallow } from "../core/diag.js";
import { isRealStaffAccount } from "../core/session-role.js";
import { addStaffPendingSlot } from "../core/staff-pending.js";
import { noteRemoteDelta } from "../core/undo-remote-delta.js";
import { createEmptyDay } from "../pure/data-sanitize.js";
import { extractDayForCloud } from "../pure/sync-core.js";
import { mergeStaffSlotSliceThreeWay } from "../pure/sync-merge-slices.js";
import { applyStaffSlotOverlayToDay, extractStaffSlotSlice } from "../pure/sync-slot-projection.js";
import { CLOUD_CLIENT_ID } from "../pure/app-keys.js";
import { cloudLastSharedSyncedMap, cloudLastSlotCommittedTsMap, cloudLastSlotSyncedMap, cloudRemoteDayPublicCache, cloudRemoteDaySharedCache, cloudRemoteDaySlotProjCache, cloudRemoteDayStaffCache, needDb } from "../state/cloud-sync.js";
import { db } from "../state/core.js";
import { setCcqItems } from "../pure/ccq-items.js";

/**
 * Các bản của cột mình mà máy này đã gửi hoặc đã nhận về, kèm mốc giờ. Bản chiếu mang mốc T là "bản của mình tới mốc T + phần Quản lý sửa",
 * nên so với đúng bản có mốc gần T nhất thì ra được phần Quản lý sửa, không nhầm số cũ của chính mình là số Quản lý sửa.
 * Khóa "tháng/dayStaff/ngày/cột". @type {Map<string, { ts: number, payload: string }[]>}
 */
const knownSlotVersions = new Map();

/** @param {string} slotKey @param {number} ts @param {string | undefined} payload bỏ trống = Cloud chưa có ngày này */
export function noteStaffSlotVersion(slotKey, ts, payload) {
  const s = slotKey.slice(slotKey.lastIndexOf("/") + 1);
  const list = knownSlotVersions.get(slotKey) || [];
  list.push({ ts, payload: payload || JSON.stringify(extractStaffSlotSlice(createEmptyDay(), s)) });
  knownSlotVersions.set(slotKey, list.slice(-20));
}

/** Bản có mốc lớn nhất không vượt quá ts; cùng mốc thì lấy bản ghi nhận sau. @param {string} slotKey @param {number} ts */
function versionUpTo(slotKey, ts) {
  return (knownSlotVersions.get(slotKey) || []).reduce((best, v) => (v.ts <= ts && (!best || v.ts >= best.ts) ? v : best), /** @type {{ ts: number, payload: string } | null} */ (null));
}

/** Thay đúng cột s của ngày đang có trên máy, giữ nguyên các phần khác và mốc đã gộp. @param {string} mk @param {string} dk @param {number} s @param {string} payload */
export function replaceLiveStaffSlot(mk, dk, s, payload) {
  const cur = db[mk].days[dk];
  const clean = extractDayForCloud(cur);
  const keepTs = { ...(clean.slotMergedAt || {}) };
  const next = applyStaffSlotOverlayToDay({ ...clean, slotMergedAt: {} }, s, { payload, updatedAt: 1 }).day;
  next.slotMergedAt = keepTs;
  next.undoSnapshot = cur.undoSnapshot || null;
  db[mk].days[dk] = next;
  noteRemoteDelta(mk, dk, JSON.stringify(clean), JSON.stringify(extractDayForCloud(next)));
  persistDbToLocalStorage();
}

/**
 * Bản chiếu mới của cột mình vừa tới. Trả về true nếu có số Quản lý sửa mà bản mình đã gửi chưa có: đã gộp vào máy, cần gửi lại.
 * @param {string} mk @param {string} dk @param {number} s @param {CloudPayloadNode} node @param {number} projMergedTs
 */
export function catchUpManagerSlotEdit(mk, dk, s, node, projMergedTs) {
  const slotKey = `${mk}/dayStaff/${dk}/${s}`;
  const sentTs = Math.max(Number(cloudLastSlotCommittedTsMap[slotKey]) || 0, Number(cloudRemoteDayStaffCache?.[mk]?.[dk]?.[String(s)]?.updatedAt) || 0);
  const base = versionUpTo(slotKey, projMergedTs);
  const payload = String(node.payload);
  noteStaffSlotVersion(slotKey, projMergedTs, payload);
  const day = db?.[mk]?.days?.[dk];
  if (projMergedTs >= sentTs || !base || base.payload === payload || !day || day.locked) return false;
  const live = extractStaffSlotSlice(day, s);
  const merged = JSON.stringify(mergeStaffSlotSliceThreeWay(JSON.parse(base.payload), live, JSON.parse(payload), s, day.bccsCcqItems, day.ckDvReport));
  if (merged === JSON.stringify(live)) return false;
  replaceLiveStaffSlot(mk, dk, s, merged);
  addStaffPendingSlot(mk, dk, s);
  return true;
}

/**
 * Bản cột mình trên Cloud vừa bị Quản lý dọn (đã gộp xong). Tin dọn của bản TRƯỚC có thể tới sau khi mình đã gửi bản mới hơn:
 * bản mới chưa được gộp thì giữ lại, nếu không máy quên mất số vừa gửi và lấy lại số cũ.
 * @param {string} mk @param {string} dk @param {number | string} s
 */
export function forgetAbsorbedStaffSlot(mk, dk, s) {
  const ks = String(s), own = cloudRemoteDayStaffCache?.[mk]?.[dk]?.[ks];
  const proj = cloudRemoteDaySlotProjCache?.[mk]?.[dk]?.[ks];
  if (own && own.clientId === CLOUD_CLIENT_ID && proj && typeof proj.slotMergedAt === "number" && proj.slotMergedAt < (Number(own.updatedAt) || 0)) return;
  if (own) delete cloudRemoteDayStaffCache[mk][dk][ks];
  delete cloudLastSlotSyncedMap[`${mk}/dayStaff/${dk}/${ks}`];
}

/** Như trên, cho phần chung của ngày (file CK DV, báo cáo, CCQ). @param {string} mk @param {string} dk */
export function forgetAbsorbedShared(mk, dk) {
  const own = cloudRemoteDaySharedCache?.[mk]?.[dk], pub = cloudRemoteDayPublicCache?.[mk]?.[dk];
  if (own && isRealStaffAccount() && typeof pub?.payload === "string") {
    try { if ((Number(JSON.parse(pub.payload).sharedMergedAt) || 0) < (Number(own.updatedAt) || 0)) return; } catch (e) { swallow(e, "13b:shared"); }
  }
  if (own) delete cloudRemoteDaySharedCache[mk][dk];
  delete cloudLastSharedSyncedMap[`${mk}/dayShared/${dk}`];
}

/**
 * Ngày Cloud (dayPublic) máy này đang giữ cũ hơn phần chung đã nhận trước đó, vì máy vừa có mạng lại hoặc tin dayPublic còn xếp hàng:
 * giữ các file và khoản CCQ mới hơn mà máy đã biết. Không thì file CK DV lùi về bản cũ và khoản vừa chọn (chỉ có trong file mới) bị bỏ.
 * @param {HniDay} remoteDay @param {HniDay} baseDay bản Cloud máy đã biết gần nhất @returns {HniDay}
 */
export function keepNewerKnownShared(remoteDay, baseDay) {
  if (remoteDay.locked || (Number(remoteDay.sharedMergedAt) || 0) >= (Number(baseDay.sharedMergedAt) || 0)) return remoteDay;
  /** @param {{ uploadedAt?: number } | null | undefined} r */
  const at = (r) => Number(r?.uploadedAt) || 0;
  const out = { ...remoteDay, sharedReports: { ...(remoteDay.sharedReports || {}) } };
  if (at(baseDay.ckDvReport) > at(out.ckDvReport)) out.ckDvReport = baseDay.ckDvReport;
  Object.entries(baseDay.sharedReports || {}).forEach(([t, r]) => { if (at(r) > at(out.sharedReports[t])) out.sharedReports[t] = r; });
  const have = new Set((out.bccsCcqItems || []).map((x) => x?.id));
  setCcqItems(out, [...(out.bccsCcqItems || []), ...(baseDay.bccsCcqItems || []).filter((x) => x && !have.has(x.id))]);
  return out;
}

/** @typedef {{ dk: string, shKey: string, shStr: string, seenTs: number }} SharedWrite seenTs: mốc phần chung đã gộp vào ngày */
/**
 * V28.1: Nhân viên vừa ghi phần chung (nạp file CK DV, báo cáo) mà máy này chưa kịp nhận thì không ghi đè, nếu không file vừa nạp mất ở mọi máy.
 * Bản đó sẽ tới máy này ngay sau, được gộp vào ngày rồi mới chiếu lại.
 * @param {string} path nhánh dayShared của tháng @param {SharedWrite[]} writes @param {string} who
 * @returns {Promise<[string, string][]>} các bản đã ghi thật: [khóa, nội dung]
 */
export async function writeSharedUnlessStaffNewer(path, writes, who) {
  const done = await Promise.all(writes.map(async ({ dk, shStr, seenTs }) => {
    const node = { payload: shStr, updatedAt: getCloudServerTimestamp(), updatedBy: who, clientId: CLOUD_CLIENT_ID, byManager: true };
    const res = await needDb().ref(`${path}/${dk}`).transaction((/** @type {CloudPayloadNode | null} */ cur) => (cur && !cur.byManager && (Number(cur.updatedAt) || 0) > seenTs) ? undefined : node);
    return !!res?.committed;
  }));
  return writes.filter((_, i) => done[i]).map((w) => [w.shKey, w.shStr]);
}

/**
 * dayPublic tới trước daySlots thì bản chiếu cột mình đang giữ còn cũ. Quản lý đã gộp bản mình gửi rồi, nên lấy bản mình
 * đã gửi (hoặc mốc đồng bộ), không lùi về số cũ rồi tưởng số mình vừa gửi là của người khác. null = bản chiếu đang giữ dùng được.
 * @param {string} mk @param {string} dk @param {number} s @param {CloudPayloadNode | null | undefined} projNode
 * @param {number} pubSlotTs mốc cột mình trong dayPublic @param {HniDay | null} baseDay
 */
export function ownSlotIfProjectionStale(mk, dk, s, projNode, pubSlotTs, baseDay) {
  const projTs = projNode?.slotMergedAt;
  if (typeof projTs !== "number" || projTs >= pubSlotTs) return null;
  const sent = cloudRemoteDayStaffCache?.[mk]?.[dk]?.[String(s)];
  const sentTs = Number(sent?.updatedAt) || 0;
  if (typeof sent?.payload === "string" && sentTs <= pubSlotTs && sentTs > projTs) {
    try { return JSON.parse(sent.payload); } catch (e) { swallow(e, "13b:sent"); }
  }
  return baseDay ? extractStaffSlotSlice(baseDay, s) : null;
}
