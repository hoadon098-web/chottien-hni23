import { HNI_DEVICE_ID } from "../core/this-device.js";
import { getAppVersion, getMonthKey } from "../core/01-core-dialogs-state.js";
import { getChunkFnSync } from "../core/chunk-loader.js";
import { getCloudStoreId, getSavedCloudConfig } from "../core/cloud-config.js";
import { swallow } from "../core/diag.js";
import { setHtml } from "../core/safe-html.js";
import { getCloudRole, isRealStaffAccount, isStaffCloudAccount } from "../core/session-role.js";
import { emitSignal } from "../core/signals.js";
import { uiConfirm } from "../core/ui-dialogs.js";
import { escXml } from "../core/ui-toast.js";
import { CLOUD_CLIENT_ID } from "../pure/app-keys.js";
import { fbAuth, fbDb, needDb } from "../state/cloud-sync.js";
import { cloudAccountLocked, cloudUser } from "../state/session.js";
import { activeDevicesMap, activeDevicesRef, activeDevicesUiTimer, deviceCleanupDone, devPingDebounce, devSessionLoginAt, devStatusLastAt, devStatusLastSig, devStatusRef, devStatusTickFn, devStatusTimer, lastActiveOnlineCountRendered, setActiveDevicesMap, setActiveDevicesRef, setActiveDevicesUiTimer, setActiveRoleNamesCache, setDeviceCleanupDone, setDevPingDebounce, setDevSessionLoginAt, setDevStatusLastAt, setDevStatusLastSig, setDevStatusRef, setDevStatusTickFn, setDevStatusTimer, setLastActiveOnlineCountRendered } from "../state/admin.js";
import { displayLoginName } from "../pure/login-name.js";
import { firebaseSdk, needSdk } from "../core/app-globals.js";
import { getActiveSessionsSummary } from "./03-active-sessions-summary.js";
import { hniDeviceLabel, buildCurrentDevicePresenceMeta } from "./03-this-device-info.js";
import { countUnsyncedDaysThisMonth } from "../core/staff-pending.js";
import { resetCloudLinkWatch, reviveStuckCloudLink, shouldProbeCloudNow, watchCloudReply } from "../core/cloud-link-watch.js";

// ==================== TRẠNG THÁI TỪNG MÁY TRÊN CLOUD (mục 25) ====================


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
  resetCloudLinkWatch();
  setDevSessionLoginAt(0);
  const ref = devStatusRef;
  setDevStatusRef(null);
  if (!ref || !firebaseSdk()) return Promise.resolve();
  try {
    if (typeof ref.onDisconnect === "function") Promise.resolve(ref.onDisconnect().cancel()).catch(() => {});
  } catch (e) { swallow(e, "03-device-presence:128"); }
  try {
    const role = getCloudRole();
    if (!cloudUser || (typeof fbAuth !== "undefined" && fbAuth && !fbAuth.currentUser) || cloudAccountLocked || (role !== "staff" && role !== "manager" && role !== "region")) {
      return Promise.resolve();
    }
    return Promise.resolve(ref.update({
      online: false,
      staffSlot: -1,
      staffName: "",
      actAsName: "",
      at: needSdk().database.ServerValue.TIMESTAMP,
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
  setDevStatusRef(needDb().ref(`stores/${storeId}/devices/${HNI_DEVICE_ID}`));
  cleanupOldDeviceRecords(storeId);
  recordLastLogin(storeId);
  try {
    devStatusRef?.onDisconnect().update({
      online: false,
      staffSlot: -1,
      staffName: "",
      actAsName: "",
      at: needSdk().database.ServerValue.TIMESTAMP,
      by: cloudUser.email
    });
  } catch (e) { swallow(e, "03-device-presence:163"); }
  setDevStatusLastSig("");
  const tick = () => {
    if (!devStatusRef || !cloudUser) return;
    reviveStuckCloudLink();
    const days = countUnsyncedDaysThisMonth();
    const meta = buildCurrentDevicePresenceMeta();
    const mk = getMonthKey();
    const sig = `${mk}|${days.join(",")}|${meta.role}|${meta.staffSlot}|${meta.staffName}|${meta.actAsName}|${meta.tab}|${meta.pinnedSlot}|${meta.sharedMachine ? 1 : 0}`;
    if (sig === devStatusLastSig && Date.now() - devStatusLastAt < 45000 && !shouldProbeCloudNow()) return;
    setDevStatusLastSig(sig);
    setDevStatusLastAt(Date.now());
    watchCloudReply(devStatusRef.set({
      by: cloudUser.email,
      at: needSdk().database.ServerValue.TIMESTAMP,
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
    }));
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
      at: needSdk().database.ServerValue.TIMESTAMP,
      by: cloudUser.email
    }).catch(() => {});
  } catch (e) { swallow(e, "03-device-presence:207"); }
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
  const r = getCloudRole();
  if (!fbDb || !cloudUser || (r !== "manager" && r !== "region")) return;
  const activeDevicesNewRef = needDb().ref(`stores/${storeId}/devices`);
  setActiveDevicesRef(activeDevicesNewRef);
  const handleUpsert = (/** @type {any} */ sn) => {
    if (!sn || !sn.key) return;
    const v = sn.val();
    if (v && typeof v === "object") activeDevicesMap[sn.key] = v;
    else delete activeDevicesMap[sn.key];
    refreshActiveSessionsUI();
  };
  for (const ev of /** @type {const} */ (["child_added", "child_changed"])) activeDevicesNewRef.on(ev, handleUpsert, () => {});
  activeDevicesNewRef.on("child_removed", sn => {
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
  const canView = !!(typeof cloudUser !== "undefined" && cloudUser && !isStaffCloudAccount());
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
      if (!document.hidden && devStatusRef && cloudUser) {
        pingDeviceStatusNow();
      }
      if (!document.hidden && activeDevicesRef) {
        refreshActiveSessionsUI();
      }
    });
  }
}
