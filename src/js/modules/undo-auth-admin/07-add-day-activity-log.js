// V22.1: tách từ 07-act-as-staff.js để các module không còn vòng phụ thuộc (bỏ cổng core/ports.js).
// Gồm: openActAsStaffPicker, enterActAsStaff, exitActAsStaff, renderActAsBanner, toggleManagerStaffPreview, saveManagerEmailsFromUI, toggleReportRowsLock, addDayActivityLog
import { getCloudNowMs, readPendingResetMonths } from "../cloud-sync/01-cloud-config-core.js";
import { requireStaffPwForCloud } from "../cloud-sync/04-cloud-profile-file.js";
import { attachCloudRealtimeListeners } from "../cloud-sync/09-realtime-listeners.js";
import { pullAllCloudToLocal } from "../cloud-sync/10-pull-auth-p2.js";
import { cancelScheduledCloudPush } from "../cloud-sync/11-cancel-scheduled-cloud-push.js";
import { setCloudModalMsg } from "../cloud-sync/15-cloud-modal-ui.js";
import { updateCloudStatusUI } from "../cloud-sync/15-update-cloud-status-ui.js";
import { invalidatePerfCaches } from "../core/01-core-dialogs-state-p2.js";
import { getMonthKey } from "../core/01-core-dialogs-state.js";
import { saveDB } from "../core/01-save-db.js";
import { ensureMonth, isDayLocked } from "../core/02-month-day-calc.js";
import { closeDepositorManagerModal } from "../core/03-depositors-mb-slip.js";
import { closeChunkModal } from "../core/chunk-loader.js";
import { swallow } from "../core/diag.js";
import { setHtml } from "../core/safe-html.js";
import { isManagerActingAsStaff, isRealStaffAccount, isStaffCloudAccount } from "../core/session-role.js";
import { emitSignal, hasSignalListener } from "../core/signals.js";
import { uiAlert, uiConfirm } from "../core/ui-dialogs.js";
import { closeFeatureMenu, escXml, showQuickToast } from "../core/ui-toast.js";
import { closeClearDataModal } from "../data-mutations/07-close-clear-data-modal.js";
import { closePwModal } from "../print-export-storage/05-file-password.js";
import { closeStaffPwModal } from "../print-export-storage/06-staff-password.js";
import { flushActiveInputBeforeAction } from "../print-export-storage/07-folder-sync-portable.js";
import { DAY_LOG_MAX } from "../pure/app-constants.js";
import { getDayStaffName, getEffectiveStaffForDay } from "../pure/day-staff.js";
import { vnDateParts } from "../pure/format-vn.js";
import { isConfiguredSlot } from "../pure/report-text.js";
import { renderTabs } from "../render-views/02-render-views.js";
import { closeMonthSettingsModal } from "../render-views/07-summary-settings-views-p2.js";
import { cloudForceOverwriteKeys, cloudPushNeedsRetry, cloudUser, fbDb } from "../state/cloud-sync.js";
import { cloudPendingDirtyKeys, currentMonth, currentTab, currentYear, db, setCurrentMonth, setCurrentTab, setCurrentYear, setDb } from "../state/core.js";
import { folderSyncTimer, setFolderSyncTimer } from "../state/print-export-storage.js";
import { managerActAsStaffSlot, managerPreviewStaffMode, previewDeferredCloudPull, previewSavedNav, previewSavedRealDbJson, previewSavedRedoStack, previewSavedUndoStack, redoHistoryStack, setManagerActAsStaffSlot, setManagerPreviewStaffMode, setPreviewDeferredCloudPull, setPreviewSavedNav, setPreviewSavedRealDbJson, setPreviewSavedRedoStack, setPreviewSavedUndoStack, setRedoHistoryStack, setReportUnlockTagMem, setUndoHistoryStack, staffSelfEditCtx, undoHistoryStack } from "../state/undo-auth-admin.js";
import { saveManagerEmailsList } from "./02-roles-login-session.js";
import { pingDeviceStatusNow } from "./03-device-presence.js";
import { closeStaffErpUnlockModal, openStaffErpUnlockModal } from "./06-get-staff-edit-block-reason.js";
import { blockIfNotRegion } from "./06-staff-code-unlock-p2.js";
import { lockStaffSelfEditNow } from "./06-staff-code-unlock.js";
import { applyCloudRoleBodyClass, blockIfStaffCloudAccount, hasFullManagerPrivilege, isEffectiveReportRowsLocked, reportUnlockTag } from "./07-act-as-staff.js";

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
  setHtml(el, `<div class="modal u-mw-440px">
    <h3 class="u-m-0-0-6px_c-c2410c">👤 Làm việc thay nhân viên — Ngày ${dayNum}/${currentMonth}/${currentYear}</h3>
    <p class="u-m-0-0-10px_fs-12_5px_c-475569">Mở đúng giao diện nhân viên của người được chọn: nhập số, kê mệnh giá, nhận khoản lên hộ, xác nhận chốt tiền.
      Khác <em>Xem thử</em>: <strong>số liệu được LƯU &amp; ĐỒNG BỘ thật</strong>, nhật ký ngày ghi rõ "QL làm thay".</p>
    <div class="act-as-list">${list.length ? list.map(x => `<button type="button" class="act-as-item" data-act-click="enterActAsStaff(${x.i})"><strong>${escXml(x.name)}</strong><small>${x.code ? "Mã " + escXml(x.code) : "#" + (x.i + 1)}</small></button>`).join("") : `<div class="u-c-94a3b8_p-10px">Chưa có nhân sự nào — vào ⚙️ Cài đặt tháng → Nhân sự.</div>`}</div>
    <div class="modal-footer"><button type="button" class="btn-white u-b-1px-solid-border" data-act-click="closeEl('actAsStaffModal')">Đóng</button></div>
  </div>`);
  el.classList.add("open");
}
/** @param {number} [slot] */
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
  renderTabs(); emitSignal("render"); updateCloudStatusUI();
  try { if (typeof pingDeviceStatusNow === "function") pingDeviceStatusNow(); } catch (e) { swallow(e, "07-act-as-staff:80"); }
  showQuickToast(`👤 Đang làm việc thay NV ${name} — số liệu được lưu & đồng bộ thật`);
}
/** @param {boolean} silent */
export function exitActAsStaff(silent) {
  if (managerActAsStaffSlot < 0) return;
  try { flushActiveInputBeforeAction(); } catch (e) { swallow(e, "07-act-as-staff:85"); }
  setManagerActAsStaffSlot(-1);
  setUndoHistoryStack([]); setRedoHistoryStack([]);
  renderActAsBanner();
  applyCloudRoleBodyClass();
  renderTabs(); emitSignal("render"); updateCloudStatusUI();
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
    <div class="u-d-flex_g-6px_fw-wrap"><button type="button" class="btn-white btn-sm" data-act-click="openActAsStaffPicker()"><span class="actas-ico"><svg class="actas-svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.3" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M8 3 4 7l4 4"/><path d="M4 7h16"/><path d="m16 21 4-4-4-4"/><path d="M20 17H4"/></svg></span> Đổi NV khác</button><button type="button" class="btn-dark btn-sm" data-act-click="exitActAsStaff()"><span class="actas-ico"><svg class="actas-svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.3" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 12a9 9 0 0 1 9-9 9.75 9.75 0 0 1 6.74 2.74L21 8"/><path d="M21 3v5h-5"/><path d="M21 12a9 9 0 0 1-9 9 9.75 9.75 0 0 1-6.74-2.74L3 16"/><path d="M8 16H3v5"/></svg></span> Về Quản lý</button></div>`);
  bar.style.display = "flex";
  document.body.classList.add("acting-as-staff");
}

/** @param {boolean} enable */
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
  emitSignal("render");
  updateCloudStatusUI();

  if (next) {
    openStaffErpUnlockModal(true);
  } else {
    // Nếu trong lúc Quản lý test có máy khác đẩy dữ liệu thật lên Cloud -> đẩy phần chờ (cloudForceOverwriteKeys / dirty) TRƯỚC khi tải về
    if (previewDeferredCloudPull && cloudUser && fbDb) {
      setPreviewDeferredCloudPull(false);
      const needsFlush = cloudPendingDirtyKeys.size > 0 || cloudPushNeedsRetry || cloudForceOverwriteKeys.size > 0
        || (typeof readPendingResetMonths === "function" && readPendingResetMonths().length > 0);
      const flushFirst = (needsFlush && hasSignalListener("cloudPushNow"))
        ? emitSignal("cloudPushNow", true).catch(() => {})
        : Promise.resolve();
      flushFirst.then(() => pullAllCloudToLocal(true)).then(() => {
        attachCloudRealtimeListeners();
        if (cloudPendingDirtyKeys.size > 0 || cloudPushNeedsRetry || cloudForceOverwriteKeys.size > 0) {
          emitSignal("cloudPushSoon");
        }
      }).catch(() => {});
    } else if (cloudUser && fbDb) {
      attachCloudRealtimeListeners();
      if (cloudPendingDirtyKeys.size > 0 || cloudPushNeedsRetry || cloudForceOverwriteKeys.size > 0) {
        emitSignal("cloudPushSoon");
      }
    }
    showQuickToast("👑 Đã thoát Xem thử & hủy toàn bộ dữ liệu test — khôi phục nguyên vẹn dữ liệu thật!");
  }
}

export async function saveManagerEmailsFromUI() {
  if (blockIfStaffCloudAccount("Thay đổi danh sách phân quyền Email Quản lý")) return;
  if (blockIfNotRegion("Thay đổi phân quyền")) return;
  const inp = document.getElementById("cloudManagerEmailsInput");
  const raw = inp ? inp.value : "";
  const parsed = raw.split(/[,\n;]+/).map((/** @type {string} */ s) => s.trim().toLowerCase()).filter(Boolean);
  const invalid = parsed.filter((/** @type {string} */ e) => !e.includes("@"));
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
    emitSignal("render");
    if (saved.length > 0) {
      setCloudModalMsg(`✅ Đã bật phân quyền 2 tài khoản! Email Quản lý: ${saved.join(", ")}. Mọi email khác sẽ tự động vào chế độ Nhân viên quầy.`, false);
      showQuickToast("👑 Đã lưu phân quyền Quản lý / Nhân viên quầy & đồng bộ Cloud!");
    } else {
      setCloudModalMsg("ℹ️ Đã tắt phân quyền riêng (trở về chế độ mọi tài khoản có toàn quyền).", false);
      showQuickToast("ℹ️ Đã tắt phân quyền riêng");
    }
  }, { alwaysPrompt: true });
}
/** @param {number} [dayNum] */
export function toggleReportRowsLock(dayNum) {
  if (isStaffCloudAccount()) {
    uiAlert("🛡️ Chế độ Nhân viên quầy: KHÔNG chỉnh sửa tay được các dòng số liệu nạp từ báo cáo (ERP / Thẻ / DV 098). Hãy nạp file báo cáo.");
    return;
  }
  if (!isEffectiveReportRowsLocked()) {
    setReportUnlockTagMem("");
    if (dayNum) addDayActivityLog(dayNum, "🔒 QL khóa lại dòng số liệu Báo cáo");
    emitSignal("render");
    showQuickToast("🔒 Dòng BC: Đã khóa — chống gõ nhầm số báo cáo");
    return;
  }
  const doUnlock = () => {
    setReportUnlockTagMem(reportUnlockTag());
    if (dayNum) addDayActivityLog(dayNum, "🔓 QL mở sửa tay dòng số liệu Báo cáo");
    emitSignal("render");
    showQuickToast("🔓 Dòng BC: Mở sửa cho ngày này — đổi ngày hoặc tải lại trang sẽ tự khóa lại");
  };
  if (hasFullManagerPrivilege()) doUnlock();
  else requireStaffPwForCloud("Mở sửa tay dòng số liệu Báo cáo (ERP / Thẻ / BCCS2)", doUnlock);
}

/** @param {number} dayNum @param {string} msg */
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
