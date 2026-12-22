// @chunk admin
// Cửa sổ danh sách thiết bị đang đăng nhập Cloud (tách từ 03-device-presence.js vào chunk-admin).
import { HNI_DEVICE_ID } from "../cloud-sync/01-cloud-config-core.js";
import { getCloudStoreId, getSavedCloudConfig } from "../core/cloud-config.js";
import { setHtml } from "../core/safe-html.js";
import { isRealStaffAccount } from "../core/session-role.js";
import { uiAlert } from "../core/ui-dialogs.js";
import { escXml, showQuickToast } from "../core/ui-toast.js";
import { cloudServerTimeOffsetMs, cloudUser, fbDb } from "../state/cloud-sync.js";
import { activeDevicesMap, activeRoleNamesCache, setActiveDevicesMap, setActiveRoleNamesCache } from "../state/undo-auth-admin.js";
import { displayLoginName } from "./02-display-login-name.js";
import { regionKickSessions } from "./02b-admin-temp-code.js";
import { formatDeviceTabLabel, formatRelativeSessionTime, getActiveSessionsSummary, refreshActiveSessionsUI } from "./03-device-presence.js";
import { openV751Modal } from "./04-late-submits-audit-backup.js";
import { isRegionManager } from "./06-staff-code-unlock-p2.js";
import { blockIfStaffCloudAccount } from "./07-act-as-staff.js";

export function renderActiveSessionsModalBody() {
  const wrap = document.getElementById("activeSessionsModalBody");
  if (!wrap) return;
  const adjNow = Date.now() + (Number(typeof cloudServerTimeOffsetMs !== "undefined" ? cloudServerTimeOffsetMs : 0) || 0);
  const sum = getActiveSessionsSummary(adjNow);
  const isReg = (typeof isRegionManager === "function") && isRegionManager();
  const mgrAndAdminCnt = (sum.roleCounts.region || 0) + (sum.roleCounts.manager || 0);
  /** @param {HniActiveSession} it @param {boolean} isOn */
  const renderCard = (it, isOn) => {
    const r = it.role || "";
    const rolePill = r === "region"
      ? `<span class="role-badge-pill is-region">🌐 Admin</span>`
      : (r === "manager" ? `<span class="role-badge-pill is-manager">👑 Quản lý</span>` : `<span class="role-badge-pill is-staff">👤 Nhân viên</span>`);
    const loginNm = displayLoginName(it.by || "?");
    const cachedFull = it.uid && activeRoleNamesCache[it.uid] ? String(activeRoleNamesCache[it.uid]) : "";
    const fullSuffix = cachedFull && cachedFull.toLowerCase() !== loginNm.toLowerCase() ? ` <span class="cfg-muted u-fw-500">(${escXml(cachedFull)})</span>` : "";
    const tags = [];
    if (r === "staff") {
      if (Number.isInteger(Number(it.staffSlot)) && Number(it.staffSlot) >= 0) {
        tags.push(`<span class="as-tag is-staff-on">👤 Đang mở ca: ${escXml(it.staffName || ("NV #" + (Number(it.staffSlot) + 1)))} (STT ${Number(it.staffSlot) + 1})</span>`);
      } else {
        tags.push(`<span class="as-tag">⏳ Chưa nhập Mã NV ERP</span>`);
      }
      if (Number.isInteger(Number(it.pinnedSlot)) && Number(it.pinnedSlot) >= 0) {
        tags.push(`<span class="as-tag">📌 Cố định STT ${Number(it.pinnedSlot) + 1}</span>`);
      } else {
        tags.push(`<span class="as-tag">🌐 Máy quầy dùng chung</span>`);
      }
    } else if (it.actAsName) {
      tags.push(`<span class="as-tag is-staff-on">🔄 Đang làm thay: ${escXml(it.actAsName)}</span>`);
    }
    if (it.sharedMachine) tags.push(`<span class="as-tag">🖥️ Tự đăng xuất khi đóng tab</span>`);
    if (it.tab || it.month) tags.push(`<span class="as-tag">📍 ${escXml(formatDeviceTabLabel(it.tab, it.month))}</span>`);
    if (isOn) {
      const pendCnt = Number(it.pending || 0);
      tags.push(pendCnt > 0
        ? `<span class="as-tag is-pending">⏳ Chờ đồng bộ: ${pendCnt} ngày (${escXml(it.pendingDays || "")})</span>`
        : `<span class="as-tag is-synced">✓ Đã đồng bộ</span>`);
    }
    const canKick = isReg && it.uid && typeof cloudUser !== "undefined" && cloudUser && it.uid !== cloudUser.uid && isOn;
    const kickBtn = canKick
      ? `<button type="button" class="btn-white btn-sm cfg-danger fs-min12" data-as-uid="${escXml(it.uid)}" data-act-click="regionKickFromSessionsModal(this.dataset.asUid)">⎋ Đăng xuất từ xa</button>`
      : "";
    const loginTimeTxt = it.loginAt ? new Date(Number(it.loginAt)).toLocaleTimeString("vi-VN", { timeZone: "Asia/Ho_Chi_Minh", hour: "2-digit", minute: "2-digit" }) : "";
    return `
      <div class="as-card${it.isSelf ? " is-self" : ""}${isOn ? "" : " is-offline"}">
        <div class="as-head">
          <div class="as-title">
            <span class="as-dot${isOn ? "" : " is-off"}" aria-hidden="true"></span>
            <span>${escXml(loginNm)}${fullSuffix}</span>
            ${rolePill}
            ${it.isSelf ? `<span class="as-tag u-b-dbeafe_c-1d4ed8_bc-93c5fd">Máy này</span>` : ""}
          </div>
          ${kickBtn}
        </div>
        <div class="as-meta">
          💻 <strong>${escXml(it.label || "Thiết bị")}</strong>
          ${it.app ? ` • Bản <strong>${escXml(it.app)}</strong>` : ""}
          • ${isOn ? "Hoạt động" : "Ngắt kết nối"}: <strong>${escXml(formatRelativeSessionTime(it.at, adjNow))}</strong>
          ${loginTimeTxt ? ` • Đăng nhập lúc ${escXml(loginTimeTxt)}` : ""}
        </div>
        ${tags.length ? `<div class="as-tags">${tags.join("")}</div>` : ""}
      </div>`;
  };
  const onlineHtml = sum.onlineList.length
    ? sum.onlineList.map(it => renderCard(it, true)).join("")
    : `<div class="v67-empty u-c-475569_b-f8fafc_bc-e2e8f0">Hiện chưa ghi nhận thiết bị nào đang hoạt động.</div>`;
  const offlineHtml = sum.offlineList.length
    ? `<details class="as-off-details"><summary><span class="st-dot st-dot--off" aria-hidden="true"></span>Thiết bị đã đăng xuất / mất kết nối gần đây (${sum.offlineList.length})</summary><div class="as-list u-mt-8px">${sum.offlineList.slice(0, 20).map(it => renderCard(it, false)).join("")}</div></details>`
    : "";
  setHtml(wrap, `
    <div class="as-summary-bar">
      <div class="as-kpis">
        <span class="as-kpi-pill is-online"><span class="st-dot" aria-hidden="true"></span>${sum.onlineDeviceCount} đang online (${sum.uniqueAccountCount} tài khoản)</span>
        <span class="as-kpi-pill is-mgr">👑 Quản lý/Admin: ${mgrAndAdminCnt}</span>
        <span class="as-kpi-pill is-staff">👤 Nhân viên: ${sum.roleCounts.staff || 0}</span>
      </div>
      <div class="as-actions">
        <button type="button" class="btn-white btn-sm fs-min12" data-act-click="refreshActiveSessionsFromCloud()">🔄 Làm mới</button>
        ${sum.offlineList.length ? `<button type="button" class="btn-white btn-sm fs-min12" data-act-click="cleanupOfflineDeviceRecords()">🧹 Dọn máy đã thoát</button>` : ""}
      </div>
    </div>
    <div class="as-list">${onlineHtml}</div>
    ${offlineHtml}`);
}

export async function refreshActiveSessionsFromCloud() {
  if (!fbDb || !cloudUser) { uiAlert("Hãy đăng nhập Cloud trước."); return; }
  if (isRealStaffAccount()) { blockIfStaffCloudAccount("Xem danh sách tài khoản đang đăng nhập"); return; }
  const storeId = getCloudStoreId(getSavedCloudConfig());
  try {
    const [ds, ns] = await Promise.all([
      fbDb.ref(`stores/${storeId}/devices`).once("value"),
      isRegionManager() ? fbDb.ref(`stores/${storeId}/roleNames`).once("value").catch(() => /** @type {null} */ (null)) : Promise.resolve(null)
    ]);
    setActiveDevicesMap((ds && ds.val()) || {});
    if (ns && ns.val()) setActiveRoleNamesCache(ns.val());
    refreshActiveSessionsUI();
    showQuickToast("🔄 Đã cập nhật danh sách tài khoản đang đăng nhập");
  } catch (err) {
    showQuickToast("✖ Không tải được danh sách thiết bị: " + (err && err.message ? err.message : err));
  }
}

export async function cleanupOfflineDeviceRecords() {
  if (!fbDb || !cloudUser || isRealStaffAccount()) return;
  const storeId = getCloudStoreId(getSavedCloudConfig());
  const sum = getActiveSessionsSummary();
  /** @type {Record<string, unknown>} */
  const upd = {};
  (sum.offlineList || []).forEach(it => {
    if (it && it.cid && (typeof HNI_DEVICE_ID === "undefined" || it.cid !== HNI_DEVICE_ID)) upd[it.cid] = null;
  });
  if (!Object.keys(upd).length) { showQuickToast("✓ Không còn thiết bị offline cần dọn"); return; }
  try {
    await fbDb.ref(`stores/${storeId}/devices`).update(upd);
    Object.keys(upd).forEach(cid => { delete activeDevicesMap[cid]; });
    refreshActiveSessionsUI();
    showQuickToast(`🧹 Đã dọn ${Object.keys(upd).length} thiết bị đã thoát`);
  } catch (err) {
    uiAlert("✖ Không dọn được danh sách thiết bị: " + (err && err.message ? err.message : err));
  }
}

/** @param {string} [uid] */
export async function regionKickFromSessionsModal(uid) {
  await regionKickSessions(uid);
  renderActiveSessionsModalBody();
}

export async function openActiveSessionsModal() {
  if (!fbDb || !cloudUser) { uiAlert("Hãy đăng nhập Cloud trước."); return; }
  if (isRealStaffAccount()) { blockIfStaffCloudAccount("Xem danh sách tài khoản đang đăng nhập"); return; }
  openV751Modal(
    "activeSessionsModal",
    '<span class="st-dot" aria-hidden="true"></span>Tài khoản & thiết bị đang đăng nhập',
    `<div id="activeSessionsModalBody"><div class="cfg-muted">⏳ Đang tải...</div></div>`,
    820
  );
  renderActiveSessionsModalBody();
  try {
    const storeId = getCloudStoreId(getSavedCloudConfig());
    const [ds, ns] = await Promise.all([
      fbDb.ref(`stores/${storeId}/devices`).once("value"),
      isRegionManager() ? fbDb.ref(`stores/${storeId}/roleNames`).once("value").catch(() => /** @type {null} */ (null)) : Promise.resolve(null)
    ]);
    setActiveDevicesMap((ds && ds.val()) || {});
    if (ns && ns.val()) setActiveRoleNamesCache(ns.val());
    refreshActiveSessionsUI();
  } catch (err) {
    const wrap = document.getElementById("activeSessionsModalBody");
    if (wrap) setHtml(wrap, `<div class="u-c-b91c1c">✖ Không đọc được danh sách thiết bị đang đăng nhập: ${escXml(err && err.message ? err.message : String(err))}<br/>Kiểm tra kết nối mạng hoặc Firebase Rules (nhánh <code>devices</code>).</div>`);
  }
}
