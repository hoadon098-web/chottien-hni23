import { HNI_DEVICE_ID } from "../cloud-sync/01-cloud-config-core.js";
import { isCloudSharedMachinePref } from "../cloud-sync/02-firebase-sdk-session.js";
import { getAppVersion, getMonthKey } from "../core/01-core-dialogs-state.js";
import { ensureMonth } from "../core/02-month-day-calc.js";
import { getChunkFnSync } from "../core/chunk-loader.js";
import { getCloudStoreId, getSavedCloudConfig } from "../core/cloud-config.js";
import { swallow } from "../core/diag.js";
import { setHtml } from "../core/safe-html.js";
import { getCloudRole, isManagerActingAsStaff, isRealStaffAccount, isStaffCloudAccount } from "../core/session-role.js";
import { emitSignal } from "../core/signals.js";
import { getActiveStaffSelfEditIdx, getStaffWriterSlots } from "../core/staff-self-edit.js";
import { uiConfirm } from "../core/ui-dialogs.js";
import { escXml } from "../core/ui-toast.js";
import { hasSingleDayMeaningfulData } from "../print-export-storage/07-folder-sync-portable.js";
import { CLOUD_CLIENT_ID, DEVICE_ONLINE_TTL_MS } from "../pure/app-keys.js";
import { createEmptyDay } from "../pure/data-sanitize.js";
import { getDayStaffName } from "../pure/day-staff.js";
import { extractDayForCloud } from "../pure/sync-core.js";
import { extractSharedDaySlice, extractStaffSlotSlice } from "../pure/sync-slot-projection.js";
import { isHniRunningAsApp } from "../pwa-boot/08-pwa-boot.js";
import { cloudConnected, cloudDeniedKeys, cloudLastSharedSyncedMap, cloudLastSlotSyncedMap, cloudLastSyncedMap, cloudRemoteDaySharedCache, cloudRemoteDayStaffCache, cloudServerTimeOffsetMs, cloudUser, fbAuth, fbDb } from "../state/cloud-sync.js";
import { cloudPendingDirtyKeys, currentTab, db } from "../state/core.js";
import { activeDevicesMap, activeDevicesRef, activeDevicesUiTimer, cloudAccountLocked, cloudStaffPinnedSlot, deviceCleanupDone, devPingDebounce, devSessionLoginAt, devStatusLastAt, devStatusLastSig, devStatusRef, devStatusTickFn, devStatusTimer, lastActiveOnlineCountRendered, managerActAsStaffSlot, setActiveDevicesMap, setActiveDevicesRef, setActiveDevicesUiTimer, setActiveRoleNamesCache, setDeviceCleanupDone, setDevPingDebounce, setDevSessionLoginAt, setDevStatusLastAt, setDevStatusLastSig, setDevStatusRef, setDevStatusTickFn, setDevStatusTimer, setLastActiveOnlineCountRendered } from "../state/undo-auth-admin.js";
import { displayLoginName } from "./02-display-login-name.js";
import { firebaseSdk } from "../core/app-globals.js";

// ==================== TRẠNG THÁI TỪNG MÁY TRÊN CLOUD (mục 25) ====================
export function countUnsyncedDaysThisMonth() {
  /** @type {number[]} */
  const out = [];
  try {
    const mk = getMonthKey();
    const m = db[mk];
    if (!m || !m.days) return out;
    const isStaffRole = (typeof isRealStaffAccount === "function") && isRealStaffAccount();
    for (let i = 1; i <= 31; i++) {
      const d = m.days[i];
      if (!d) continue;
      const key = `${mk}/day/${i}`;
      const clean = extractDayForCloud(d);
      const str = JSON.stringify(clean);
      const base = cloudLastSyncedMap[key];
      if (cloudDeniedKeys.has(key) && cloudDeniedKeys.get(key) === str) continue; // đã gửi cho QL ở mục "số gửi sau khóa sổ"
      if (isStaffRole) {
        if (base && str === base) continue;
        if (typeof cloudPendingDirtyKeys !== "undefined" && cloudPendingDirtyKeys.has(key)) { out.push(i); continue; }
        const baseObj = base ? extractDayForCloud(JSON.parse(base)) : extractDayForCloud(createEmptyDay());
        const slots = (typeof getStaffWriterSlots === "function") ? getStaffWriterSlots(mk, i) : [];
        let staffDirty = false;
        for (const s of slots) {
          const slStr = JSON.stringify(extractStaffSlotSlice(clean, s));
          const bSlStr = JSON.stringify(extractStaffSlotSlice(baseObj, s));
          const slotSynced = (typeof cloudLastSlotSyncedMap !== "undefined") ? cloudLastSlotSyncedMap[`${mk}/dayStaff/${i}/${s}`] : undefined;
          const slotCached = (typeof cloudRemoteDayStaffCache !== "undefined") ? cloudRemoteDayStaffCache?.[mk]?.[String(i)]?.[String(s)]?.payload : undefined;
          if (slStr !== bSlStr && slStr !== slotSynced && slStr !== slotCached) { staffDirty = true; break; }
        }
        if (!staffDirty && typeof extractSharedDaySlice === "function") {
          const shStr = JSON.stringify(extractSharedDaySlice(clean));
          const bShStr = JSON.stringify(extractSharedDaySlice(baseObj));
          const shSynced = (typeof cloudLastSharedSyncedMap !== "undefined") ? cloudLastSharedSyncedMap[`${mk}/dayShared/${i}`] : undefined;
          const shCached = (typeof cloudRemoteDaySharedCache !== "undefined") ? cloudRemoteDaySharedCache?.[mk]?.[String(i)]?.payload : undefined;
          if (shStr !== bShStr && shStr !== shSynced && shStr !== shCached) staffDirty = true;
        }
        if (staffDirty) out.push(i);
      } else if (base ? (str !== base) : hasSingleDayMeaningfulData(clean)) {
        out.push(i);
      }
    }
  } catch (e) { swallow(e, "03-device-presence:65"); }
  return out;
}
export function hniDeviceLabel() {
  const ua = navigator.userAgent || "";
  const kind = /iPad/i.test(ua) ? "iPad" : (/iPhone|iPod/i.test(ua) ? "iPhone" : (/Android/i.test(ua) ? "Android" : (/Windows/i.test(ua) ? "Máy tính Windows" : (/Mac/i.test(ua) ? "Máy Mac" : "Máy tính"))));
  return kind + (isHniRunningAsApp() ? " (app)" : "");
}

export function buildCurrentDevicePresenceMeta() {
  const role = String((typeof getCloudRole === "function" ? getCloudRole() : "") || "").slice(0, 20);
  const uid = String((cloudUser && cloudUser.uid) || "").slice(0, 128);
  const tab = String((typeof currentTab !== "undefined" ? currentTab : "") || "").slice(0, 24);
  const pinnedSlot = (typeof cloudStaffPinnedSlot !== "undefined" && Number.isInteger(cloudStaffPinnedSlot) && cloudStaffPinnedSlot >= 0 && cloudStaffPinnedSlot <= 8)
    ? cloudStaffPinnedSlot : -1;
  let staffSlot = -1, staffName = "", actAsName = "";
  const curDay = /^day-(\d+)$/.test(tab) ? Number(tab.slice(4)) : 0;
  try {
    const m = (typeof ensureMonth === "function" && typeof db !== "undefined" && db) ? ensureMonth() : null;
    if (role === "staff" && typeof getActiveStaffSelfEditIdx === "function") {
      const mkArg = (typeof getMonthKey === "function") ? getMonthKey() : undefined;
      const sIdx = getActiveStaffSelfEditIdx(mkArg, curDay || undefined);
      if (Number.isInteger(sIdx) && sIdx >= 0 && sIdx <= 8) {
        staffSlot = sIdx;
        const nm = (m && curDay && typeof getDayStaffName === "function")
          ? getDayStaffName(m, curDay, sIdx)
          : (m && m.staff && m.staff[sIdx] && m.staff[sIdx].name ? m.staff[sIdx].name : "");
        staffName = String(nm || ("NV #" + (sIdx + 1))).slice(0, 60);
      }
    } else if ((role === "manager" || role === "region") && typeof isManagerActingAsStaff === "function" && isManagerActingAsStaff()) {
      const aSlot = typeof managerActAsStaffSlot !== "undefined" ? Number(managerActAsStaffSlot) : -1;
      if (Number.isInteger(aSlot) && aSlot >= 0 && aSlot <= 8) {
        const nm = (m && curDay && typeof getDayStaffName === "function")
          ? getDayStaffName(m, curDay, aSlot)
          : (m && m.staff && m.staff[aSlot] && m.staff[aSlot].name ? m.staff[aSlot].name : "");
        actAsName = String(nm || ("NV #" + (aSlot + 1))).slice(0, 60);
      }
    }
  } catch (e) { swallow(e, "03-device-presence:103"); }
  const sharedMachine = !!(typeof isCloudSharedMachinePref === "function" && isCloudSharedMachinePref());
  return { uid, role, tab, pinnedSlot, staffSlot, staffName, actAsName, sharedMachine };
}

export function pingDeviceStatusNow() {
  if (!devStatusRef || !devStatusTickFn || !cloudUser) return;
  if (devPingDebounce) { clearTimeout(devPingDebounce); setDevPingDebounce(null); }
  setDevPingDebounce(setTimeout(() => {
    setDevPingDebounce(null);
    setDevStatusLastSig("");
    try { if (typeof devStatusTickFn === "function") devStatusTickFn(); } catch (e) { swallow(e, "03-device-presence:114"); }
  }, 120));
}

export function stopDeviceStatusReporter() {
  if (devStatusTimer) { clearInterval(devStatusTimer); setDevStatusTimer(null); }
  if (devPingDebounce) { clearTimeout(devPingDebounce); setDevPingDebounce(null); }
  setDevStatusTickFn(null);
  setDevSessionLoginAt(0);
  const ref = devStatusRef;
  setDevStatusRef(null);
  if (!ref || !firebaseSdk()) return Promise.resolve();
  try {
    if (typeof ref.onDisconnect === "function") Promise.resolve(ref.onDisconnect().cancel()).catch(() => {});
  } catch (e) { swallow(e, "03-device-presence:128"); }
  try {
    const role = (typeof getCloudRole === "function") ? getCloudRole() : "";
    if (!cloudUser || (typeof fbAuth !== "undefined" && fbAuth && !fbAuth.currentUser) || cloudAccountLocked || (role !== "staff" && role !== "manager" && role !== "region")) {
      return Promise.resolve();
    }
    return Promise.resolve(ref.update({
      online: false,
      staffSlot: -1,
      staffName: "",
      actAsName: "",
      at: firebaseSdk().database.ServerValue.TIMESTAMP,
      by: cloudUser.email || ""
    })).catch(() => {});
  } catch {
    return Promise.resolve();
  }
}

/** @param {string} storeId */
export function startDeviceStatusReporter(storeId) {
  stopDeviceStatusReporter();
  if (!fbDb || !cloudUser || !cloudUser.email || !firebaseSdk()) return;
  setDevSessionLoginAt(Date.now());
  setDevStatusRef(fbDb.ref(`stores/${storeId}/devices/${HNI_DEVICE_ID}`));
  cleanupOldDeviceRecords(storeId);
  recordLastLogin(storeId);
  try {
    devStatusRef.onDisconnect().update({
      online: false,
      staffSlot: -1,
      staffName: "",
      actAsName: "",
      at: firebaseSdk().database.ServerValue.TIMESTAMP,
      by: cloudUser.email
    });
  } catch (e) { swallow(e, "03-device-presence:163"); }
  setDevStatusLastSig("");
  const tick = () => {
    if (!devStatusRef || !cloudUser) return;
    const days = countUnsyncedDaysThisMonth();
    const meta = buildCurrentDevicePresenceMeta();
    const mk = (typeof getMonthKey === "function") ? getMonthKey() : "";
    const sig = `${mk}|${days.join(",")}|${meta.role}|${meta.staffSlot}|${meta.staffName}|${meta.actAsName}|${meta.tab}|${meta.pinnedSlot}|${meta.sharedMachine ? 1 : 0}`;
    if (sig === devStatusLastSig && Date.now() - devStatusLastAt < 45000) return;
    setDevStatusLastSig(sig);
    setDevStatusLastAt(Date.now());
    devStatusRef.set({
      by: cloudUser.email,
      at: firebaseSdk().database.ServerValue.TIMESTAMP,
      online: true,
      loginAt: devSessionLoginAt,
      uid: meta.uid,
      role: meta.role,
      tab: meta.tab,
      pinnedSlot: meta.pinnedSlot,
      staffSlot: meta.staffSlot,
      staffName: meta.staffName,
      actAsName: meta.actAsName,
      sharedMachine: meta.sharedMachine,
      month: mk,
      pendingDays: days.join(",").slice(0, 120),
      pending: days.length,
      label: hniDeviceLabel().slice(0, 40),
      app: getAppVersion()
    }).catch(() => {});
  };
  setDevStatusTickFn(tick);
  tick();
  setDevStatusTimer(setInterval(tick, 15000));
}

// V20.1: ghi lần đăng nhập/vào app cuối của tài khoản (Admin xem ở Cấu hình & Phân quyền). Lỗi (Rules cũ) thì bỏ qua.
/** @param {string} storeId */
export function recordLastLogin(storeId) {
  try {
    if (!fbDb || !cloudUser || !cloudUser.uid || !cloudUser.email || !firebaseSdk()) return;
    fbDb.ref(`stores/${storeId}/lastLogin/${cloudUser.uid}`).set({
      at: firebaseSdk().database.ServerValue.TIMESTAMP,
      by: cloudUser.email
    }).catch(() => {});
  } catch (e) { swallow(e, "03-device-presence:207"); }
}

/** @param {string} cid @param {HniActiveSession} rec @param {number} [nowMsOpt] */
export function isDeviceRecordOnline(cid, rec, nowMsOpt) {
  if (!rec || typeof rec !== "object" || !rec.by) return false;
  const selfOnline = typeof cloudUser !== "undefined" && cloudUser && cloudUser.email
    && typeof cloudConnected !== "undefined" && cloudConnected
    && (typeof navigator === "undefined" || navigator.onLine !== false);
  if (typeof HNI_DEVICE_ID !== "undefined" && cid === HNI_DEVICE_ID && selfOnline && rec.by === cloudUser.email && rec.online !== false) {
    return true;
  }
  if (rec.online !== true) return false;
  const at = Number(rec.at || 0);
  if (!(at > 0)) return false;
  const adjNow = (Number(nowMsOpt) > 0 ? Number(nowMsOpt) : (Date.now() + (Number(typeof cloudServerTimeOffsetMs !== "undefined" ? cloudServerTimeOffsetMs : 0) || 0)));
  return (adjNow - at) <= DEVICE_ONLINE_TTL_MS;
}

/** @param {string} tabStr @param {string} [monthStr] */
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
  const selfRole = (typeof getCloudRole === "function") ? getCloudRole() : "";
  const isMgrSelf = !!(typeof cloudUser !== "undefined" && cloudUser && cloudUser.email && (selfRole === "manager" || selfRole === "region"));
  if (isMgrSelf && typeof HNI_DEVICE_ID !== "undefined" && !entries[HNI_DEVICE_ID] && typeof cloudConnected !== "undefined" && cloudConnected && (typeof navigator === "undefined" || navigator.onLine !== false)) {
    const meta = buildCurrentDevicePresenceMeta();
    const days = countUnsyncedDaysThisMonth();
    entries[HNI_DEVICE_ID] = {
      by: cloudUser.email,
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
      month: (typeof getMonthKey === "function") ? getMonthKey() : "",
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
    const isSelf = (typeof HNI_DEVICE_ID !== "undefined" && cid === HNI_DEVICE_ID);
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

export function stopActiveDevicesWatcher() {
  try { if (activeDevicesRef) activeDevicesRef.off(); } catch (e) { swallow(e, "03-device-presence:322"); }
  if (activeDevicesUiTimer) { clearInterval(activeDevicesUiTimer); setActiveDevicesUiTimer(null); }
  setActiveDevicesRef(null);
  setActiveDevicesMap({});
  setActiveRoleNamesCache({});
  setLastActiveOnlineCountRendered(-1);
  refreshActiveSessionsUI({ skipChipUpdate: true });
}

/** @param {string} storeId */
export function startActiveDevicesWatcher(storeId) {
  stopActiveDevicesWatcher();
  const r = (typeof getCloudRole === "function") ? getCloudRole() : "";
  if (!fbDb || !cloudUser || (r !== "manager" && r !== "region")) return;
  setActiveDevicesRef(fbDb.ref(`stores/${storeId}/devices`));
  /** @param {any} sn */
  const handleUpsert = (sn) => {
    if (!sn || !sn.key) return;
    const v = sn.val();
    if (v && typeof v === "object") activeDevicesMap[sn.key] = v;
    else delete activeDevicesMap[sn.key];
    refreshActiveSessionsUI();
  };
  activeDevicesRef.on("child_added", handleUpsert, () => {});
  activeDevicesRef.on("child_changed", handleUpsert, () => {});
  activeDevicesRef.on("child_removed", sn => {
    if (!sn || !sn.key) return;
    delete activeDevicesMap[sn.key];
    refreshActiveSessionsUI();
  }, () => {});
  if (r === "region") {
    fbDb.ref(`stores/${storeId}/roleNames`).once("value").then(sn => {
      setActiveRoleNamesCache((sn && sn.val()) || {});
      refreshActiveSessionsUI({ skipChipUpdate: true });
    }).catch(() => {});
  }
  setActiveDevicesUiTimer(setInterval(() => {
    if (typeof document !== "undefined" && document.hidden) return;
    refreshActiveSessionsUI();
  }, 20000));
  refreshActiveSessionsUI();
}

/** @param {{ skipChipUpdate: boolean }} [opts] */
export function refreshActiveSessionsUI(opts) {
  const skipChipUpdate = !!(opts && opts.skipChipUpdate);
  const canView = !!(typeof cloudUser !== "undefined" && cloudUser && typeof isStaffCloudAccount === "function" && !isStaffCloudAccount());
  const sum = canView ? getActiveSessionsSummary() : { onlineList: /** @type {HniActiveSession[]} */ ([]), offlineList: /** @type {HniActiveSession[]} */ ([]), onlineDeviceCount: 0, uniqueAccountCount: 0, roleCounts: { region: 0, manager: 0, staff: 0 } };
  const ddCnt = document.getElementById("lblDdOnlineCnt");
  if (ddCnt) ddCnt.textContent = String(sum.onlineDeviceCount);
  const btnCnt = document.getElementById("lblCloudBtnOnlineCnt");
  if (btnCnt) btnCnt.textContent = String(sum.onlineDeviceCount);
  const inlineBox = document.getElementById("cloudLiveSessionsInline");
  if (inlineBox) {
    if (!canView) {
      inlineBox.style.display = "none";
      setHtml(inlineBox, "");
    } else {
      inlineBox.style.display = "block";
      const chips = sum.onlineList.slice(0, 8).map(it => {
        const ico = it.role === "region" ? "🌐" : (it.role === "manager" ? "👑" : "👤");
        const loginNm = displayLoginName(it.by || "?");
        let extra = "";
        if (it.role === "staff") {
          if (Number.isInteger(Number(it.staffSlot)) && Number(it.staffSlot) >= 0 && it.staffName) extra = ` (${it.staffName} — STT ${Number(it.staffSlot) + 1})`;
          else if (Number.isInteger(Number(it.pinnedSlot)) && Number(it.pinnedSlot) >= 0) extra = ` (Cố định STT ${Number(it.pinnedSlot) + 1})`;
        } else if (it.actAsName) {
          extra = ` (Làm thay: ${it.actAsName})`;
        }
        return `<span class="cls-chip${it.isSelf ? " is-self" : ""}">${ico} ${escXml(loginNm + extra)} · ${escXml(it.label || "Thiết bị")}${it.isSelf ? " (Máy này)" : ""}</span>`;
      }).join("");
      const moreTxt = sum.onlineList.length > 8 ? `<span class="cls-chip">+${sum.onlineList.length - 8} thiết bị khác…</span>` : "";
      setHtml(inlineBox, `
        <div class="cls-head">
          <span><span class="st-dot" aria-hidden="true"></span>Đang đăng nhập Cloud: <strong>${sum.uniqueAccountCount} tài khoản</strong> (${sum.onlineDeviceCount} thiết bị)</span>
          <button type="button" class="btn-white btn-sm fs-min12" data-act-click="openActiveSessionsModal()">Xem chi tiết ▸</button>
        </div>
        <div class="cls-chips">${chips || '<span class="cfg-muted fs-min12">Chưa có thiết bị trực tuyến nào được ghi nhận.</span>'}${moreTxt}</div>`);
    }
  }
  const modalEl = document.getElementById("activeSessionsModal");
  if (modalEl && modalEl.classList.contains("open")) {
    const fn = getChunkFnSync("admin", "renderActiveSessionsModalBody");
    if (fn) fn();
  }
  if (!skipChipUpdate && canView && sum.onlineDeviceCount !== lastActiveOnlineCountRendered) {
    setLastActiveOnlineCountRendered(sum.onlineDeviceCount);
    emitSignal("cloudStatus");
  }
}

/** @param {string} storeId */
export async function cleanupOldDeviceRecords(storeId) {
  if (deviceCleanupDone || !fbDb || !cloudUser || isRealStaffAccount()) return;
  setDeviceCleanupDone(true);
  try {
    const all = (await fbDb.ref(`stores/${storeId}/devices`).once("value")).val() || {};
    const cutoff = Date.now() - 7 * 86400000;
    /** @type {Record<string, unknown>} */
    const upd = {};
    Object.keys(all).forEach(cid => {
      if (cid === HNI_DEVICE_ID) return;
      const at = Number((all[cid] || {}).at || 0);
      if (!at || at < cutoff) upd[cid] = null;
    });
    if (Object.keys(upd).length) await fbDb.ref(`stores/${storeId}/devices`).update(upd);
  } catch (err) { console.warn("Không dọn được danh sách máy cũ:", err && err.message ? err.message : err); }
}
/** @param {number} dayNum */
export async function finishDayDeviceCheck(dayNum) {
  try {
    if (!fbDb || !cloudUser || isRealStaffAccount()) return true;
    const storeId = getCloudStoreId(getSavedCloudConfig());
    const all = (await fbDb.ref(`stores/${storeId}/devices`).once("value")).val() || {};
    const mk = getMonthKey();
    const now = Date.now();
    /** @type {string[]} */
    const lines = [];
    Object.keys(all).forEach(cid => {
      const v = all[cid] || {};
      if (cid === HNI_DEVICE_ID || cid === CLOUD_CLIENT_ID || v.month !== mk) return;
      const days = String(v.pendingDays || "").split(",").filter(Boolean).map(Number);
      if (!days.includes(Number(dayNum))) return;
      const t = v.at ? new Date(Number(v.at)).toLocaleTimeString("vi-VN", { timeZone: "Asia/Ho_Chi_Minh", hour: "2-digit", minute: "2-digit" }) : "?";
      const off = !v.online || (now - Number(v.at || 0) > 120000);
      lines.push(`• ${displayLoginName(v.by || "?")} — ${v.label || "máy"}: ${off ? "MẤT KẾT NỐI từ " + t : "đang mở, cập nhật " + t}`);
    });
    if (!lines.length) return true;
    return await uiConfirm(`⚠️ Còn máy CHƯA GỬI XONG số của ngày ${dayNum}:\n${lines.join("\n")}\n\nKhóa sổ bây giờ thì số trên các máy này sẽ bị Cloud từ chối (Quản lý vẫn nhận được ở mục 📨 Số gửi sau khóa sổ).\n\nVẫn hoàn tất & khóa sổ?`);
  } catch { return true; }
}

// Gắn bộ nghe quay lại tab để báo máy đang dùng (gọi từ modules/boot/boot.js).
export function installDevicePresenceVisibilityListener() {
  if (typeof document !== "undefined" && typeof document.addEventListener === "function") {
    document.addEventListener("visibilitychange", () => {
      if (!document.hidden && typeof pingDeviceStatusNow === "function" && devStatusRef && cloudUser) {
        pingDeviceStatusNow();
      }
      if (!document.hidden && typeof refreshActiveSessionsUI === "function" && activeDevicesRef) {
        refreshActiveSessionsUI();
      }
    });
  }
}
