// V24.4: tóm tắt các máy đang mở app từ bản ghi trên Cloud (tách từ 03-device-presence.js).
import { buildCurrentDevicePresenceMeta, hniDeviceLabel } from "./03-this-device-info.js";
import { countUnsyncedDaysThisMonth } from "../core/staff-pending.js";
import { HNI_DEVICE_ID } from "../core/this-device.js";
import { getAppVersion, getMonthKey } from "../core/01-core-dialogs-state.js";
import { getCloudRole } from "../core/session-role.js";
import { DEVICE_ONLINE_TTL_MS } from "../pure/app-keys.js";
import { displayLoginName } from "../pure/login-name.js";
import { activeDevicesMap, devSessionLoginAt } from "../state/admin.js";
import { cloudConnected, cloudServerTimeOffsetMs } from "../state/cloud-sync.js";
import { cloudUser, needUser } from "../state/session.js";

/** @param {string} cid @param {HniActiveSession} rec @param {number} nowMsOpt */
export function isDeviceRecordOnline(cid, rec, nowMsOpt) {
  if (!rec || typeof rec !== "object" || !rec.by) return false;
  const selfOnline = typeof cloudUser !== "undefined" && cloudUser && cloudUser.email
    && typeof cloudConnected !== "undefined" && cloudConnected
    && (typeof navigator === "undefined" || navigator.onLine !== false);
  if (cid === HNI_DEVICE_ID && selfOnline && rec.by === needUser().email && rec.online !== false) {
    return true;
  }
  if (rec.online !== true) return false;
  const at = Number(rec.at || 0);
  if (!(at > 0)) return false;
  const adjNow = (Number(nowMsOpt) > 0 ? Number(nowMsOpt) : (Date.now() + (Number(typeof cloudServerTimeOffsetMs !== "undefined" ? cloudServerTimeOffsetMs : 0) || 0)));
  return (adjNow - at) <= DEVICE_ONLINE_TTL_MS;
}

/** @param {string} tabStr @param {string} monthStr */
export function formatDeviceTabLabel(tabStr, monthStr) {
  const s = String(tabStr || "").trim();
  if (/^day-\d+$/.test(s)) return `Ngày ${s.slice(4)}${monthStr ? " (" + monthStr + ")" : ""}`;
  if (s === "audit") return "Kiểm tra 31 ngày";
  if (s === "merge") return "Nộp gộp nhiều ngày";
  if (s === "summary") return "Tổng tháng";
  return s || (monthStr ? `Tháng ${monthStr}` : "Chưa rõ màn hình");
}

/** @param {number} ts @param {number} nowMsOpt */
export function formatRelativeSessionTime(ts, nowMsOpt) {
  const t = Number(ts || 0);
  if (!(t > 0)) return "không rõ";
  const adjNow = (Number(nowMsOpt) > 0 ? Number(nowMsOpt) : (Date.now() + (Number(typeof cloudServerTimeOffsetMs !== "undefined" ? cloudServerTimeOffsetMs : 0) || 0)));
  const diff = Math.max(0, adjNow - t);
  if (diff < 20000) return "vừa xong";
  const sec = Math.floor(diff / 1000);
  if (sec < 60) return `${sec} giây trước`;
  const min = Math.floor(sec / 60);
  if (min < 60) return `${min} phút trước`;
  const hr = Math.floor(min / 60);
  if (hr < 24) return `${hr} giờ trước`;
  return new Date(t).toLocaleString("vi-VN", { timeZone: "Asia/Ho_Chi_Minh" });
}

/** @param {number} [nowMsOpt] */
export function getActiveSessionsSummary(nowMsOpt) {
  const adjNow = (Number(nowMsOpt) > 0 ? Number(nowMsOpt) : (Date.now() + (Number(typeof cloudServerTimeOffsetMs !== "undefined" ? cloudServerTimeOffsetMs : 0) || 0)));
  /** @type {Record<string, any>} */
  const entries = {};
  Object.keys(activeDevicesMap || {}).forEach(cid => {
    if (activeDevicesMap[cid] && typeof activeDevicesMap[cid] === "object") {
      entries[cid] = activeDevicesMap[cid];
    }
  });
  const selfRole = getCloudRole();
  const isMgrSelf = !!(typeof cloudUser !== "undefined" && cloudUser && cloudUser.email && (selfRole === "manager" || selfRole === "region"));
  if (isMgrSelf && !entries[HNI_DEVICE_ID] && typeof cloudConnected !== "undefined" && cloudConnected && (typeof navigator === "undefined" || navigator.onLine !== false)) {
    const meta = buildCurrentDevicePresenceMeta();
    const days = countUnsyncedDaysThisMonth();
    entries[HNI_DEVICE_ID] = {
      by: needUser().email,
      at: adjNow,
      online: true,
      loginAt: devSessionLoginAt || adjNow,
      uid: meta.uid,
      role: meta.role,
      tab: meta.tab,
      pinnedSlot: meta.pinnedSlot,
      staffSlot: meta.staffSlot,
      staffName: meta.staffName,
      actAsName: meta.actAsName,
      sharedMachine: meta.sharedMachine,
      month: getMonthKey(),
      pendingDays: days.join(",").slice(0, 120),
      pending: days.length,
      label: hniDeviceLabel().slice(0, 40),
      app: getAppVersion()
    };
  }
  /** @type {Record<string, number>} */
  const roleRank = { region: 0, manager: 1, staff: 2 };
  /** @type {HniActiveSession[]} */ const onlineList = [];
  /** @type {HniActiveSession[]} */ const offlineList = [];
  const uniqueAccounts = new Set();
  const roleCounts = { region: 0, manager: 0, staff: 0, other: 0 };
  Object.keys(entries).forEach(cid => {
    const rec = entries[cid];
    if (!rec || !rec.by) return;
    const isSelf = (cid === HNI_DEVICE_ID);
    const on = isDeviceRecordOnline(cid, rec, adjNow);
    const r = String(rec.role || "").trim();
    const item = { cid, isSelf, online: on, role: r, ...rec };
    if (on) {
      onlineList.push(item);
      uniqueAccounts.add(String(displayLoginName(rec.by) || rec.by).toLowerCase());
      if (r === "region") roleCounts.region++;
      else if (r === "manager") roleCounts.manager++;
      else if (r === "staff") roleCounts.staff++;
      else roleCounts.other++;
    } else {
      offlineList.push(item);
    }
  });
  onlineList.sort((a, b) => {
    if (a.isSelf !== b.isSelf) return a.isSelf ? -1 : 1;
    const rr = (roleRank[a.role] ?? 9) - (roleRank[b.role] ?? 9);
    if (rr !== 0) return rr;
    return Number(b.at || 0) - Number(a.at || 0);
  });
  offlineList.sort((a, b) => Number(b.at || 0) - Number(a.at || 0));
  return {
    onlineList,
    offlineList,
    onlineDeviceCount: onlineList.length,
    uniqueAccountCount: uniqueAccounts.size,
    roleCounts
  };
}
