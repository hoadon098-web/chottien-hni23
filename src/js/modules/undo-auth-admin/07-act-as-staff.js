import { DAY_LOG_MAX } from "../pure/app-constants.js";
import { MANAGER_SESSION_MS, REPORT_LOCK_STORAGE_KEY } from "../pure/app-keys.js";
import { blockIfNotRegion, closeStaffErpUnlockModal, hasFullManagerPrivilege, isAuthenticatedCloudManager, isRealStaffAccount, isRegionManager, isStaffCloudAccount, lockStaffSelfEditNow, openStaffErpUnlockModal } from "./06-staff-code-unlock.js";
import { cancelScheduledCloudPush, pushDirtyChangesToCloud, scheduleCloudDirtySync } from "../cloud-sync/11-push-dirty.js";
import { closeChunkModal } from "../core/chunk-loader.js";
import { isDayLocked } from "../data-mutations/04-data-mutations.js";
import { closeClearDataModal } from "../data-mutations/07-clear-data.js";
import { getMonthKey, invalidatePerfCaches, safeStorageSet, saveDB } from "../core/01-core-dialogs-state.js";
import { ensureMonth } from "../core/02-month-day-calc.js";
import { closeDepositorManagerModal } from "../core/03-depositors-mb-slip.js";
import { closeFeatureMenu, escXml, showQuickToast } from "../core/ui-toast.js";
import { renderApp, renderTabs } from "../render-views/02-render-views.js";
import { closeMonthSettingsModal, renderMonthSettingsContent, renderStaffPopupContent } from "../render-views/07-summary-settings-views.js";
import { closePwModal } from "../print-export-storage/05-file-password.js";
import { closeStaffPwModal, isStaffProtected, openStaffPwModal } from "../print-export-storage/06-staff-password.js";
import { cloudForceOverwriteKeys, cloudPushNeedsRetry, cloudUser, fbDb } from "../state/cloud-sync.js";
import { cloudPendingDirtyKeys, currentMonth, currentTab, currentYear, db, setCurrentMonth, setCurrentTab, setCurrentYear, setDb } from "../state/core.js";
import { flushActiveInputBeforeAction, markLocalUpdatedAndSync } from "../print-export-storage/07-folder-sync-portable.js";
import { folderSyncTimer, setFolderSyncTimer, setStaffConfigUnlocked } from "../state/print-export-storage.js";
import { getDayStaffName, getEffectiveStaffForDay } from "../pure/day-staff.js";
import { isConfiguredSlot } from "../pure/report-text.js";
import { lockCloudSetupPanel, renderCloudSetupLockState, requireStaffPwForCloud, setCloudModalMsg, switchCloudModalTab, updateCloudStatusUI } from "../cloud-sync/15-cloud-modal-ui.js";
import { managerActAsStaffSlot, managerPreviewStaffMode, managerSessionTick, managerSessionUntil, previewDeferredCloudPull, previewSavedNav, previewSavedRealDbJson, previewSavedRedoStack, previewSavedUndoStack, redoHistoryStack, reportUnlockTagMem, setManagerActAsStaffSlot, setManagerPreviewStaffMode, setManagerSessionTick, setManagerSessionUntil, setMonthSettingsUnlocked, setPreviewDeferredCloudPull, setPreviewSavedNav, setPreviewSavedRealDbJson, setPreviewSavedRedoStack, setPreviewSavedUndoStack, setRedoHistoryStack, setReportUnlockTagMem, setUndoHistoryStack, staffSelfEditCtx, undoHistoryStack } from "../state/undo-auth-admin.js";
import { pingDeviceStatusNow } from "./03-device-presence.js";
import { pullAllCloudToLocal } from "../cloud-sync/10-pull-auth.js";
import { getCloudNowMs, readPendingResetMonths } from "../cloud-sync/01-cloud-config-core.js";
import { vnDateParts } from "../pure/format-vn.js";
import { saveManagerEmailsList, showMgrSessionChip } from "./02-roles-login-session.js";
import { attachCloudRealtimeListeners } from "../cloud-sync/09-realtime-listeners.js";
import { setHtml } from "../core/safe-html.js";
import { uiAlert, uiConfirm } from "../core/ui-dialogs.js";
import { lsGet, lsRemove, swallow } from "../core/diag.js";

// ==================== QUẢN LÝ "LÀM VIỆC THAY NV" (giao diện NV thật — số liệu LƯU & ĐỒNG BỘ thật) ====================
export function isManagerActingAsStaff() { return managerActAsStaffSlot >= 0 && !isRealStaffAccount(); }
export function openActAsStaffPicker() {
  if (isRealStaffAccount()) return;
  if (managerPreviewStaffMode) { uiAlert("Đang ở chế độ Xem thử — bấm [↩ Thoát xem thử] trước."); return; }
  if (isManagerActingAsStaff()) exitActAsStaff(true);
  const m = ensureMonth();
  const dayNum = String(currentTab).startsWith("day-") ? Number(String(currentTab).replace("day-", "")) : Math.min(vnDateParts(getCloudNowMs()).day, new Date(Date.UTC(currentYear, currentMonth, 0)).getUTCDate());
  const list = [];
  for (let i = 0; i < 9; i++) {
    const st = getEffectiveStaffForDay(m, dayNum, i);
    if (!st || !isConfiguredSlot(st)) continue;
    list.push({ i, name: getDayStaffName(m, dayNum, i), code: String(st.erpCode || "").split(",")[0].trim() });
  }
  let el = document.getElementById("actAsStaffModal");
  if (!el) {
    el = document.createElement("div");
    el.className = "modal-backdrop no-print"; el.id = "actAsStaffModal";
    el.addEventListener("click", ev => { if (ev.target === el) el.classList.remove("open"); });
    document.body.appendChild(el);
  }
  setHtml(el, `<div class="modal" style="max-width:440px;">
    <h3 style="margin:0 0 6px; color:#c2410c;">👤 Làm việc thay nhân viên — Ngày ${dayNum}/${currentMonth}/${currentYear}</h3>
    <p style="margin:0 0 10px; font-size:12.5px; color:#475569;">Mở đúng giao diện nhân viên của người được chọn: nhập số, kê mệnh giá, nhận khoản lên hộ, xác nhận chốt tiền.
      Khác <em>Xem thử</em>: <strong>số liệu được LƯU &amp; ĐỒNG BỘ thật</strong>, nhật ký ngày ghi rõ "QL làm thay".</p>
    <div class="act-as-list">${list.length ? list.map(x => `<button type="button" class="act-as-item" data-act-click="enterActAsStaff(${x.i})"><strong>${escXml(x.name)}</strong><small>${x.code ? "Mã " + escXml(x.code) : "#" + (x.i + 1)}</small></button>`).join("") : `<div style="color:#94a3b8; padding:10px;">Chưa có nhân sự nào — vào ⚙️ Cài đặt tháng → Nhân sự.</div>`}</div>
    <div class="modal-footer"><button type="button" class="btn-white" style="border:1px solid var(--border);" data-act-click="closeEl('actAsStaffModal')">Đóng</button></div>
  </div>`);
  el.classList.add("open");
}
export function enterActAsStaff(slot) {
  if (isRealStaffAccount() || managerPreviewStaffMode || !(slot >= 0 && slot <= 8)) return;
  try { flushActiveInputBeforeAction(); } catch (e) { swallow(e, "07-act-as-staff:65"); }
  const md = document.getElementById("actAsStaffModal"); if (md) md.classList.remove("open");
  setManagerActAsStaffSlot(slot);
  closeFeatureMenu();
  if (!String(currentTab).startsWith("day-")) setCurrentTab("day-" + Math.min(vnDateParts(getCloudNowMs()).day, new Date(Date.UTC(currentYear, currentMonth, 0)).getUTCDate()));
  setUndoHistoryStack([]); setRedoHistoryStack([]);
  const dayNum = Number(String(currentTab).replace("day-", ""));
  const name = getDayStaffName(ensureMonth(), dayNum, slot);
  if (ensureMonth().days[dayNum] && !isDayLocked(dayNum)) {
    addDayActivityLog(dayNum, `👤 Quản lý bắt đầu làm việc thay NV ${name}`);
    saveDB(`${getMonthKey()}/day/${dayNum}`);
  }
  renderActAsBanner();
  applyCloudRoleBodyClass();
  renderTabs(); renderApp(); updateCloudStatusUI();
  try { if (typeof pingDeviceStatusNow === "function") pingDeviceStatusNow(); } catch (e) { swallow(e, "07-act-as-staff:80"); }
  showQuickToast(`👤 Đang làm việc thay NV ${name} — số liệu được lưu & đồng bộ thật`);
}
export function exitActAsStaff(silent) {
  if (managerActAsStaffSlot < 0) return;
  try { flushActiveInputBeforeAction(); } catch (e) { swallow(e, "07-act-as-staff:85"); }
  setManagerActAsStaffSlot(-1);
  setUndoHistoryStack([]); setRedoHistoryStack([]);
  renderActAsBanner();
  applyCloudRoleBodyClass();
  renderTabs(); renderApp(); updateCloudStatusUI();
  try { if (typeof pingDeviceStatusNow === "function") pingDeviceStatusNow(); } catch (e) { swallow(e, "07-act-as-staff:91"); }
  if (!silent) showQuickToast("👑 Đã về giao diện Quản lý");
}
export function renderActAsBanner() {
  let bar = document.getElementById("actAsStaffBanner");
  const on = isManagerActingAsStaff();
  if (!on) { if (bar) bar.style.display = "none"; document.body.classList.remove("acting-as-staff"); return; }
  if (!bar) {
    bar = document.createElement("div");
    bar.id = "actAsStaffBanner"; bar.className = "no-print act-as-banner";
    const anchor = document.getElementById("previewStaffBanner");
    if (anchor && anchor.parentNode) anchor.parentNode.insertBefore(bar, anchor.nextSibling); else document.body.prepend(bar);
  }
  const m = ensureMonth();
  const dayNum = String(currentTab).startsWith("day-") ? Number(String(currentTab).replace("day-", "")) : 1;
  setHtml(bar, `<span>👤 <strong>Quản lý đang làm việc thay NV ${escXml(getDayStaffName(m, dayNum, managerActAsStaffSlot))}</strong> — mọi số nhập <strong>được lưu &amp; đồng bộ thật</strong> như nhân viên tự nhập (nhật ký ghi "QL làm thay").</span>
    <div style="display:flex; gap:6px; flex-wrap:wrap;"><button type="button" class="btn-white btn-sm" data-act-click="openActAsStaffPicker()"><span class="actas-ico"><svg class="actas-svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.3" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M8 3 4 7l4 4"/><path d="M4 7h16"/><path d="m16 21 4-4-4-4"/><path d="M20 17H4"/></svg></span> Đổi NV khác</button><button type="button" class="btn-dark btn-sm" data-act-click="exitActAsStaff()"><span class="actas-ico"><svg class="actas-svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.3" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 12a9 9 0 0 1 9-9 9.75 9.75 0 0 1 6.74 2.74L21 8"/><path d="M21 3v5h-5"/><path d="M21 12a9 9 0 0 1-9 9 9.75 9.75 0 0 1-6.74-2.74L3 16"/><path d="M8 16H3v5"/></svg></span> Về Quản lý</button></div>`);
  bar.style.display = "flex";
  document.body.classList.add("acting-as-staff");
}

export function resetManagerStaffPreviewSandbox() {
  if (!managerPreviewStaffMode || previewSavedRealDbJson === null) return;
  try {
    setDb(JSON.parse(previewSavedRealDbJson));
  } catch (e) { swallow(e, "07-act-as-staff:116"); }
  setUndoHistoryStack([]);
  setRedoHistoryStack([]);
  invalidatePerfCaches();
  closeChunkModal("reports", "closeUploadModal", "uploadModal");
  closeChunkModal("reports", "closeExtraStaffModal", "extraStaffModal");
  closeChunkModal("reports", "closeBccsCcqModal", "bccsCcqModal");
  closeChunkModal("reports", "closeCardDetailModal", "cardDetailModal");
  closeChunkModal("reports", "closeCkDvDetailModal", "ckDvDetailModal");
  renderTabs();
  renderApp();
  showQuickToast("🔄 Đã xóa sạch dữ liệu & file test — đưa Sandbox về trạng thái sạch ban đầu!");
}

export function toggleManagerStaffPreview(enable) {
  if (isRealStaffAccount()) {
    setManagerPreviewStaffMode(false);
    return;
  }
  const next = (typeof enable === "boolean") ? enable : !managerPreviewStaffMode;
  if (next === managerPreviewStaffMode) return;
  if (next && isManagerActingAsStaff()) {
    uiAlert("👤 Đang ở chế độ «Làm thay nhân viên» — hãy bấm [↩ Về Quản lý] trước khi bật Xem thử giao diện NV.");
    return;
  }

  if (next) {
    // Lưu hoàn tất mọi ô đang gõ dở vào dữ liệu thật TRƯỚC khi tách sang Sandbox test
    try { flushActiveInputBeforeAction(); } catch (e) { swallow(e, "07-act-as-staff:144"); }
    cancelScheduledCloudPush();
    if (folderSyncTimer) {
      clearTimeout(folderSyncTimer);
      setFolderSyncTimer(null);
    }
    ensureMonth();
    setPreviewSavedRealDbJson(JSON.stringify(db));
    setPreviewSavedUndoStack(undoHistoryStack);
    setPreviewSavedRedoStack(redoHistoryStack);
    setPreviewSavedNav({ month: currentMonth, year: currentYear, tab: currentTab });
    setPreviewDeferredCloudPull(false);

    // Tạo bản sao độc lập hoàn toàn trong RAM để test (mọi thao tác nhập & upload file chỉ tác động bản sao này)
    setDb(JSON.parse(previewSavedRealDbJson));
    setUndoHistoryStack([]);
    setRedoHistoryStack([]);
    setManagerPreviewStaffMode(true);
    invalidatePerfCaches();

    lockStaffSelfEditNow(true);
    closeMonthSettingsModal();
    closeDepositorManagerModal();
    closeClearDataModal();
    closeChunkModal("export", "closeImportJsonModal", "importJsonModal");
    closePwModal();
    closeStaffPwModal();
    if (currentTab === "merge") {
      const maxD = new Date(Date.UTC(currentYear, currentMonth, 0)).getUTCDate();
      setCurrentTab("day-" + Math.min(maxD, vnDateParts(getCloudNowMs()).day));
    }
  } else {
    // Thoát Sandbox: HỦY toàn bộ dữ liệu test (kể cả file đã nạp thử) và khôi phục 100% dữ liệu thật
    setManagerPreviewStaffMode(false);
    closeStaffErpUnlockModal(true);
    staffSelfEditCtx.erpCode = "";
    closeChunkModal("reports", "closeUploadModal", "uploadModal");
    closeChunkModal("reports", "closeExtraStaffModal", "extraStaffModal");
    closeChunkModal("reports", "closeManagerReconcileModal", "managerReconcileModal");
    closeChunkModal("reports", "closeBccsCcqModal", "bccsCcqModal");
    closeChunkModal("reports", "closeCardDetailModal", "cardDetailModal");
    closeChunkModal("reports", "closeCkDvDetailModal", "ckDvDetailModal");
    closeChunkModal("export", "closeStaffSlipModal", "staffSlipModal");
    closeChunkModal("export", "closeHandoverModal", "handoverModal");

    if (previewSavedRealDbJson !== null) {
      try { setDb(JSON.parse(previewSavedRealDbJson)); } catch (e) { swallow(e, "07-act-as-staff:190"); }
      setPreviewSavedRealDbJson(null);
    }
    if (previewSavedUndoStack !== null) {
      setUndoHistoryStack(previewSavedUndoStack);
      setPreviewSavedUndoStack(null);
    }
    if (previewSavedRedoStack !== null) {
      setRedoHistoryStack(previewSavedRedoStack);
      setPreviewSavedRedoStack(null);
    }
    if (previewSavedNav) {
      setCurrentMonth(previewSavedNav.month);
      setCurrentYear(previewSavedNav.year);
      setCurrentTab(previewSavedNav.tab);
      const selM = document.getElementById("selMonth");
      const inpY = document.getElementById("inpYear");
      if (selM) selM.value = String(currentMonth);
      if (inpY) inpY.value = currentYear;
      setPreviewSavedNav(null);
    }
    invalidatePerfCaches();
  }

  const pBar = document.getElementById("previewStaffBanner");
  if (pBar) pBar.style.display = next ? "flex" : "none";
  applyCloudRoleBodyClass();
  renderTabs();
  renderApp();
  updateCloudStatusUI();

  if (next) {
    openStaffErpUnlockModal(true);
  } else {
    // Nếu trong lúc Quản lý test có máy khác đẩy dữ liệu thật lên Cloud -> đẩy phần chờ (cloudForceOverwriteKeys / dirty) TRƯỚC khi tải về
    if (previewDeferredCloudPull && cloudUser && fbDb) {
      setPreviewDeferredCloudPull(false);
      const needsFlush = cloudPendingDirtyKeys.size > 0 || cloudPushNeedsRetry || cloudForceOverwriteKeys.size > 0
        || (typeof readPendingResetMonths === "function" && readPendingResetMonths().length > 0);
      const flushFirst = (needsFlush && typeof pushDirtyChangesToCloud === "function")
        ? pushDirtyChangesToCloud(true).catch(() => {})
        : Promise.resolve();
      flushFirst.then(() => pullAllCloudToLocal(true)).then(() => {
        attachCloudRealtimeListeners();
        if (cloudPendingDirtyKeys.size > 0 || cloudPushNeedsRetry || cloudForceOverwriteKeys.size > 0) {
          scheduleCloudDirtySync();
        }
      }).catch(() => {});
    } else if (cloudUser && fbDb) {
      attachCloudRealtimeListeners();
      if (cloudPendingDirtyKeys.size > 0 || cloudPushNeedsRetry || cloudForceOverwriteKeys.size > 0) {
        scheduleCloudDirtySync();
      }
    }
    showQuickToast("👑 Đã thoát Xem thử & hủy toàn bộ dữ liệu test — khôi phục nguyên vẹn dữ liệu thật!");
  }
}

export function reportUnlockTag() { return `${getMonthKey()}|${currentTab}`; }
export function isEffectiveReportRowsLocked() {
  if (isStaffCloudAccount()) return true;
  return reportUnlockTagMem !== reportUnlockTag();
}
export function applyCloudRoleBodyClass() {
  const isStaff = isStaffCloudAccount();
  document.body.classList.toggle("role-staff-account", isStaff);
  // ẩn các mục chỉ dành cho Admin
  const signedIn = !!(cloudUser && cloudUser.email);
  const region = isRegionManager();
  document.body.classList.toggle("cloud-nonregion", signedIn && !region);
  document.body.classList.toggle("cloud-nonregion-strict", !region);
  document.body.classList.toggle("role-region-account", region);
  const ddCloudPw = document.getElementById("btnDdCloudChangePw");
  if (ddCloudPw) ddCloudPw.style.display = (signedIn && !isStaff) ? "" : "none";
  if (signedIn && !region) {
    const sp = document.getElementById("cloudTabSetup");
    if (sp && sp.style.display !== "none" && typeof switchCloudModalTab === "function") { try { switchCloudModalTab("conn"); } catch (e) { swallow(e, "07-act-as-staff:266"); } }
  }
}

export function blockIfStaffCloudAccount(actionLabel) {
  if (!isStaffCloudAccount()) return false;
  if (typeof isManagerActingAsStaff === "function" && isManagerActingAsStaff()) {
    uiAlert(
      `👤 Bạn đang ở chế độ «Làm thay nhân viên» — chưa thể thực hiện thao tác Quản lý:\n` +
      `• ${actionLabel}\n\n` +
      `Hãy bấm nút [↩ Thoát làm thay] ở thanh trên cùng để quay về giao diện Quản lý.`
    );
    return true;
  }
  if (typeof managerPreviewStaffMode !== "undefined" && managerPreviewStaffMode) {
    uiAlert(
      `👁️ Bạn đang ở chế độ «Xem thử giao diện Nhân viên» — chưa thể thực hiện thao tác Quản lý:\n` +
      `• ${actionLabel}\n\n` +
      `Hãy bấm nút [↩ Thoát xem thử] ở thanh trên cùng để quay về giao diện Quản lý.`
    );
    return true;
  }
  uiAlert(
    `🚫 Tài khoản Nhân viên quầy (${cloudUser ? cloudUser.email : ""}) không có quyền thực hiện:\n` +
    `• ${actionLabel}\n\n` +
    `Vui lòng đăng nhập bằng tài khoản Firebase Quản lý để thực hiện thao tác này.`
  );
  return true;
}

export function fillCurrentEmailAsManager() {
  if (!cloudUser || !cloudUser.email) {
    uiAlert("Bạn chưa đăng nhập Firebase Cloud! Hãy đăng nhập trước hoặc gõ trực tiếp Email Quản lý vào ô bên trên.");
    return;
  }
  const inp = document.getElementById("cloudManagerEmailsInput");
  if (!inp) return;
  const existing = inp.value.split(",").map(s => s.trim().toLowerCase()).filter(Boolean);
  const me = cloudUser.email.trim().toLowerCase();
  if (!existing.includes(me)) existing.push(me);
  inp.value = existing.join(", ");
}

export async function saveManagerEmailsFromUI() {
  if (blockIfStaffCloudAccount("Thay đổi danh sách phân quyền Email Quản lý")) return;
  if (blockIfNotRegion("Thay đổi phân quyền")) return;
  const inp = document.getElementById("cloudManagerEmailsInput");
  const raw = inp ? inp.value : "";
  const parsed = raw.split(/[,\n;]+/).map(s => s.trim().toLowerCase()).filter(Boolean);
  const invalid = parsed.filter(e => !e.includes("@"));
  if (invalid.length) {
    uiAlert("Email không hợp lệ: " + invalid.join(", "));
    return;
  }
  if (parsed.length > 0 && cloudUser && cloudUser.email && !parsed.includes(cloudUser.email.trim().toLowerCase())) {
    if (!(await uiConfirm(`⚠️ Email bạn đang đăng nhập (${cloudUser.email}) KHÔNG nằm trong danh sách Quản lý!\n\nNếu lưu ngay, máy này sẽ tự chuyển sang chế độ Nhân viên quầy. Bạn có chắc muốn thêm cả ${cloudUser.email} vào danh sách Quản lý không?\n• Bấm OK để tự thêm ${cloudUser.email} vào danh sách Quản lý.\n• Bấm Cancel để hủy.`))) {
      return;
    }
    parsed.push(cloudUser.email.trim().toLowerCase());
  }
  requireStaffPwForCloud("Lưu phân quyền 2 tài khoản Firebase (Quản lý vs. Nhân viên quầy)", () => {
    const saved = saveManagerEmailsList(parsed);
    if (inp) inp.value = saved.join(", ");
    updateCloudStatusUI();
    renderApp();
    if (saved.length > 0) {
      setCloudModalMsg(`✅ Đã bật phân quyền 2 tài khoản! Email Quản lý: ${saved.join(", ")}. Mọi email khác sẽ tự động vào chế độ Nhân viên quầy.`, false);
      showQuickToast("👑 Đã lưu phân quyền Quản lý / Nhân viên quầy & đồng bộ Cloud!");
    } else {
      setCloudModalMsg("ℹ️ Đã tắt phân quyền riêng (trở về chế độ mọi tài khoản có toàn quyền).", false);
      showQuickToast("ℹ️ Đã tắt phân quyền riêng");
    }
  }, { alwaysPrompt: true });
}

export function isReportRowsLocked() {
  try { return lsGet(REPORT_LOCK_STORAGE_KEY) === "1"; }
  catch { return false; }
}
export function setReportRowsLocked(flag, skipSync) {
  try {
    if (flag) safeStorageSet(REPORT_LOCK_STORAGE_KEY, "1");
    else lsRemove(REPORT_LOCK_STORAGE_KEY);
  } catch (e) { swallow(e, "07-act-as-staff:349"); }
  if (!skipSync) markLocalUpdatedAndSync();
}
export function toggleReportRowsLock(dayNum) {
  if (isStaffCloudAccount()) {
    uiAlert("🛡️ Chế độ Nhân viên quầy: KHÔNG chỉnh sửa tay được các dòng số liệu nạp từ báo cáo (ERP / Thẻ / DV 098). Hãy nạp file báo cáo.");
    return;
  }
  if (!isEffectiveReportRowsLocked()) {
    setReportUnlockTagMem("");
    if (dayNum) addDayActivityLog(dayNum, "🔒 QL khóa lại dòng số liệu Báo cáo");
    renderApp();
    showQuickToast("🔒 Dòng BC: Đã khóa — chống gõ nhầm số báo cáo");
    return;
  }
  const doUnlock = () => {
    setReportUnlockTagMem(reportUnlockTag());
    if (dayNum) addDayActivityLog(dayNum, "🔓 QL mở sửa tay dòng số liệu Báo cáo");
    renderApp();
    showQuickToast("🔓 Dòng BC: Mở sửa cho ngày này — đổi ngày hoặc tải lại trang sẽ tự khóa lại");
  };
  if (hasFullManagerPrivilege()) doUnlock();
  else requireStaffPwForCloud("Mở sửa tay dòng số liệu Báo cáo (ERP / Thẻ / BCCS2)", doUnlock);
}

export function isManagerSessionActive() {
  return managerSessionUntil > Date.now();
}
export function grantManagerSession() {
  if (isRealStaffAccount()) return;
  setManagerSessionUntil(Date.now() + MANAGER_SESSION_MS);
  setStaffConfigUnlocked(true);
  setMonthSettingsUnlocked(true);
  updateManagerSessionUI();
  if (managerSessionTick) clearInterval(managerSessionTick);
  setManagerSessionTick(setInterval(() => {
    if (!isManagerSessionActive()) {
      lockManagerSessionNow(true);
      showQuickToast("⏱️ Hết 15 phút phiên Quản lý — hệ thống đã tự khóa lại các phần bảo vệ!");
    } else {
      updateManagerSessionUI();
    }
  }, 10000));
  const msModal = document.getElementById("monthSettingsModal");
  if (msModal && msModal.classList.contains("open")) renderMonthSettingsContent();
  const spb = document.getElementById("staffPopupBackdrop");
  if (spb && spb.classList.contains("open")) renderStaffPopupContent();
  const csm = document.getElementById("cloudSyncModal");
  if (csm && csm.classList.contains("open")) {
    renderCloudSetupLockState();
    updateCloudStatusUI();
  }
  renderTabs();
  renderApp();
}
export function lockManagerSessionNow(silent) {
  setManagerSessionUntil(0);
  setStaffConfigUnlocked(false);
  setMonthSettingsUnlocked(false);
  lockCloudSetupPanel();
  if (managerSessionTick) {
    clearInterval(managerSessionTick);
    setManagerSessionTick(null);
  }
  updateManagerSessionUI();
  const msModal = document.getElementById("monthSettingsModal");
  if (msModal && msModal.classList.contains("open")) renderMonthSettingsContent();
  const spb = document.getElementById("staffPopupBackdrop");
  if (spb && spb.classList.contains("open")) renderStaffPopupContent();
  const csm = document.getElementById("cloudSyncModal");
  if (csm && csm.classList.contains("open")) {
    renderCloudSetupLockState();
    updateCloudStatusUI();
  }
  if (!silent) {
    renderTabs();
    renderApp();
    showQuickToast("🔒 Đã khóa lại tất cả các phần Quản lý!");
  }
}
export function updateManagerSessionUI() {
  showMgrSessionChip(0);
  const btn = document.getElementById("btnManagerSession");
  if (!btn) return;
  if (isStaffCloudAccount()) {
    btn.style.display = "none";
    return;
  }
  btn.style.display = "flex";
  const tEl = document.getElementById("lblMgrSessionTitle");
  const sEl = document.getElementById("lblMgrSessionSub");
  if (isAuthenticatedCloudManager()) {
    btn.className = "nav-dd-item dd-item-highlight admin-only-ui";
    if (tEl) tEl.textContent = "👑 Toàn quyền Quản lý (Đang mở)";
    if (sEl) sEl.textContent = "Đã đăng nhập tài khoản Quản lý — mọi chức năng đều mở sẵn";
  } else if (isStaffProtected() && isManagerSessionActive()) {
    const minsLeft = Math.max(1, Math.ceil((managerSessionUntil - Date.now()) / 60000));
    showMgrSessionChip(minsLeft);
    btn.className = "nav-dd-item dd-item-highlight admin-only-ui";
    if (tEl) tEl.textContent = `🔓 Quyền QL (${minsLeft}p) • Bấm để khóa`;
    if (sEl) sEl.textContent = "Đang mở khóa tất cả các phần bảo vệ (chế độ Offline)";
  } else if (isStaffProtected()) {
    btn.className = "nav-dd-item admin-only-ui";
    if (tEl) tEl.textContent = "🔑 Mở khóa QL (15 phút)";
    if (sEl) sEl.textContent = "Nhập Mật khẩu Quản lý 1 lần để mở khóa tất cả mục bảo vệ";
  } else {
    btn.className = "nav-dd-item admin-only-ui";
    if (tEl) tEl.textContent = "🔓 Đặt Mật khẩu Quản lý (Offline)";
    if (sEl) sEl.textContent = "Bảo vệ nhân sự & cấu hình khi không đăng nhập Cloud";
  }
}
export function handleManagerSessionBtnClick() {
  if (blockIfStaffCloudAccount("Mở khóa quyền Quản lý")) return;
  if (isAuthenticatedCloudManager()) {
    showQuickToast("👑 Bạn đang đăng nhập bằng tài khoản Quản lý — toàn bộ quyền Quản lý đã mở sẵn!");
    return;
  }
  if (!isStaffProtected()) {
    openStaffPwModal();
    return;
  }
  if (isManagerSessionActive()) {
    lockManagerSessionNow(false);
    return;
  }
  requireStaffPwForCloud("Mở khóa TẤT CẢ các phần Quản lý trong 15 phút", () => {
    if (!isManagerSessionActive()) grantManagerSession();
    showQuickToast("🔓 Đã mở khóa TẤT CẢ các phần Quản lý trong 15 phút!");
  });
}

export function addDayActivityLog(dayNum, msg) {
  const m = ensureMonth();
  const d = m.days[dayNum];
  if (!d) return;
  if (!Array.isArray(d.dayLog)) d.dayLog = [];
  const nowMs = getCloudNowMs();
  const timeStr = new Date(nowMs).toLocaleTimeString("vi-VN", { timeZone: "Asia/Ho_Chi_Minh", hour: "2-digit", minute: "2-digit", second: "2-digit" });
  const who = (cloudUser && cloudUser.email) ? cloudUser.email.split("@")[0] : "Máy quầy";
  const actAsPrefix = (typeof isManagerActingAsStaff === "function" && isManagerActingAsStaff()) ? `[QL làm thay ${getDayStaffName(m, dayNum, managerActAsStaffSlot)}] ` : "";
  d.dayLog.push({ ts: nowMs, time: timeStr, who, msg: actAsPrefix + String(msg || "") });
  if (d.dayLog.length > DAY_LOG_MAX) d.dayLog = d.dayLog.slice(-DAY_LOG_MAX);
}

export function openDayLogModal(dayNum) {
  if (blockIfStaffCloudAccount("Xem nhật ký thao tác ngày")) return;
  const m = ensureMonth();
  const d = m.days[dayNum];
  const logs = (d && Array.isArray(d.dayLog)) ? [...d.dayLog].reverse() : [];
  const ttl = document.getElementById("dayLogTitle");
  if (ttl) ttl.textContent = `🕒 NHẬT KÝ THAO TÁC — NGÀY ${String(dayNum).padStart(2, "0")}/${String(currentMonth).padStart(2, "0")}/${currentYear}`;
  const box = document.getElementById("dayLogContent");
  if (box) {
    if (!logs.length) {
      setHtml(box, `<div style="padding:20px; text-align:center; color:var(--muted);">Chưa ghi nhận thao tác đặc biệt nào trong ngày này.</div>`);
    } else {
      setHtml(box, logs.map(item => `
        <div class="daylog-item">
          <span class="daylog-time">${escXml(item.time || "")}</span>
          <span class="daylog-who">[${escXml(item.who || "Máy quầy")}]</span>
          <span style="color:#0f172a; font-weight:500;">${escXml(item.msg || "")}</span>
        </div>
      `).join(""));
    }
  }
  document.getElementById("dayLogModal").classList.add("open");
}
export function closeDayLogModal() {
  document.getElementById("dayLogModal").classList.remove("open");
}
