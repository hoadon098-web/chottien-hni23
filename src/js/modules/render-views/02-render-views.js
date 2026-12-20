import { attachCloudRealtimeListeners } from "../cloud-sync/09-realtime-listeners.js";
import { getCloudNowMs } from "../cloud-sync/01-cloud-config-core.js";
import { getMonthKey } from "../core/01-core-dialogs-state.js";
import { ensureMonth, getDayMeta } from "../core/02-month-day-calc.js";
import { escXml } from "../core/ui-toast.js";
import { isStaffProtected } from "../print-export-storage/06-staff-password.js";
import { flushActiveInputBeforeAction } from "../print-export-storage/07-folder-sync-portable.js";
import { BM_ROWS, DV_ROWS } from "../pure/app-constants.js";
import { SEC2_CARD_MAX, SEC2_CARD_MIN, SEC2_GAP } from "../pure/app-keys.js";
import { hasOwn, normalizeAppYear } from "../pure/data-sanitize.js";
import { parseStrictIntIndex } from "../pure/day-staff.js";
import { vnDateParts } from "../pure/format-vn.js";
import { isConfiguredSlot } from "../pure/report-text.js";
import { closeMgrReceiptModal, renderMgrReceiptFab, renderMgrReceiptModal, renderStaffConfirmFab, updateFabBodyPadding } from "./03-confirm-receipt-fab.js";
import { renderDay } from "./04-day-view.js";
import { renderAuditView, renderMergeView } from "./06-merge-audit-views.js";
import { renderMonthSettingsContent, renderStaffPopupContent, renderStaffSettingsView, renderSummaryPopupContent, renderSummaryView, scheduleMonthStaffReview } from "./07-summary-settings-views.js";
import { cloudUser } from "../state/cloud-sync.js";
import { currentMonth, currentTab, currentYear, setCurrentMonth, setCurrentTab, setCurrentYear } from "../state/core.js";
import { setStaffConfigUnlocked } from "../state/print-export-storage.js";
import { __lastSoftUiTab, expandPaymentGroups, fabTouchTimer, sec2LastW, sec2LayoutTimer, sec2ObservedEl, sec2ResizeObs, setFabTouchTimer, setLastSoftUiTab, setSec2LastW, setSec2LayoutTimer, setSec2ObservedEl, setSec2ResizeObs, setShowAllOtherRows, setShowAllStaffCols, setShowZeroPaymentRows, setTabHistory, showAllOtherRows, showAllStaffCols, showZeroPaymentRows, tabHistory } from "../state/render.js";
import { pingDeviceStatusNow } from "../undo-auth-admin/03-device-presence.js";
import { ensureStaffIdentityVerifiedOnView, getActiveStaffSelfEditIdx, isStaffCloudAccount } from "../undo-auth-admin/06-staff-code-unlock.js";
import { blockIfStaffCloudAccount, isManagerSessionActive } from "../undo-auth-admin/07-act-as-staff.js";
import { closeMgrTodoModal, renderMgrTodoModal } from "../undo-auth-admin/08-manager-shortcuts-approvals.js";
import { appendHtml, setHtml } from "../core/safe-html.js";
import { swallow } from "../core/diag.js";

// ==================== RENDER TABS & VIEWS ====================
export function renderTabs() {
  const mTabs = ensureMonth();
  const tabsBar = document.getElementById("tabsBar");
  const shortDow = ["CN", "T2", "T3", "T4", "T5", "T6", "T7"];
  if (tabsBar) {
    let html = "";
    for (let day = 1; day <= 31; day++) {
      const meta = getDayMeta(day);
      const isActive = (currentTab === `day-${day}`);
      const isLocked = !!(mTabs.days[day] && mTabs.days[day].locked);
      const dowShort = meta.valid ? shortDow[new Date(Date.UTC(currentYear, currentMonth - 1, day)).getUTCDay()] : "—";
      const cls = [
        "day-pill",
        !meta.valid ? "invalid-day" : "",
        (meta.valid && (meta.isOff || meta.isSat)) ? "off-day" : "", // Thứ 7 cũng tô màu cuối tuần
        (meta.valid && isLocked) ? "locked-day" : "",
        isActive ? "active" : ""
      ].filter(Boolean).join(" ");
      const tip = !meta.valid
        ? `Ngày ${day}/${currentMonth}/${currentYear} không tồn tại`
        : `Ngày ${day}/${currentMonth}/${currentYear} (${meta.dowText})${isLocked ? " — Đã khóa" : ""}`;
      html += `<button type="button" class="${cls}" ${!meta.valid ? "disabled" : ""} data-act-click="switchTab('day-${day}')" title="${escXml(tip)}"><span class="dp-num">${day}</span><span class="dp-dow">${dowShort}</span></button>`;
    }
    setHtml(tabsBar, html);
  }

  const hasBack = tabHistory.length > 0;
  if (document && document.body && document.body.classList) {
    document.body.classList.toggle("has-back-btn", hasBack);
  }
  const btnBack = document.getElementById("btnHdrBack");
  if (btnBack) {
    if (hasBack) {
      btnBack.style.display = "inline-flex";
      btnBack.textContent = "⬅ Trở về";
      btnBack.title = "Quay lại màn hình trước đó";
    } else {
      btnBack.style.display = "none";
    }
  }

  const staffBackdrop = document.getElementById("staffPopupBackdrop");
  const isStaffOpen = !!(staffBackdrop && staffBackdrop.classList.contains("open"));
  const monthCfgModal = document.getElementById("monthSettingsModal");
  const isMonthCfgOpen = !!(monthCfgModal && monthCfgModal.classList.contains("open"));

  const btnFeat = document.getElementById("btnFeatureMenu");
  if (btnFeat) {
    const isSpecial = (currentTab === "audit" || currentTab === "merge" || isStaffOpen || isMonthCfgOpen);
    btnFeat.classList.toggle("is-active-tab", isSpecial);
    if (currentTab === "audit") btnFeat.textContent = "🛠️ Tính năng (Kiểm tra 31N) ▾";
    else if (currentTab === "merge") btnFeat.textContent = "🛠️ Tính năng (Nộp gộp) ▾";
    else btnFeat.textContent = "🛠️ Tính năng ▾";
  }
  const ddAudit = document.getElementById("ddItemAudit");
  if (ddAudit) ddAudit.classList.toggle("dd-active-item", currentTab === "audit");
  const ddMerge = document.getElementById("ddItemMerge");
  if (ddMerge) ddMerge.classList.toggle("dd-active-item", currentTab === "merge");
  const ddStaff = document.getElementById("ddItemStaff");
  if (ddStaff) ddStaff.classList.toggle("dd-active-item", isStaffOpen);
  const ddMonthCfg = document.getElementById("ddItemMonthCfg");
  if (ddMonthCfg) ddMonthCfg.classList.toggle("dd-active-item", isMonthCfgOpen);

  const ddStaffSub = document.getElementById("lblDdStaffSub");
  if (ddStaffSub) {
    const activeStaffCnt = (mTabs.staff || []).filter(isConfiguredSlot).length;
    ddStaffSub.textContent = `Đang có ${activeStaffCnt}/9 nhân sự${isStaffProtected() ? " • 🔒 Có MK bảo vệ" : " • Đồng bộ 31 ngày"}`;
  }
  if (isStaffOpen) {
    renderStaffPopupContent();
  }
  if (isMonthCfgOpen) {
    renderMonthSettingsContent();
  }

  const sumBackdrop = document.getElementById("summaryPopupBackdrop");
  const isSumOpen = !!(sumBackdrop && sumBackdrop.classList.contains("open"));
  const hdrSumBtn = document.getElementById("btnHeaderSummary");
  if (hdrSumBtn) {
    hdrSumBtn.classList.toggle("is-open", isSumOpen);
  }
  if (isSumOpen) {
    renderSummaryPopupContent();
  }

  const calModal = document.getElementById("calendarNavModal");
  if (calModal && calModal.classList.contains("open")) {
    renderCalendarGrid();
  }
}

export function openCalendarNavModal() {
  flushActiveInputBeforeAction();
  const calSelM = document.getElementById("calSelMonth");
  if (calSelM.options.length === 0) {
    for (let i = 1; i <= 12; i++) {
      appendHtml(calSelM, `<option value="${i}">${i}</option>`);
    }
  }
  calSelM.value = String(currentMonth);
  document.getElementById("calInpYear").value = currentYear;
  renderCalendarGrid();
  document.getElementById("calendarNavModal").classList.add("open");
}

export function closeCalendarNavModal() {
  document.getElementById("calendarNavModal").classList.remove("open");
}

export function clampCurrentTabToMonth() {
  const daysInM = new Date(Date.UTC(currentYear, currentMonth, 0)).getUTCDate();
  if (currentTab.startsWith("day-")) {
    const curD = Number(currentTab.replace("day-", "")) || 1;
    if (curD > daysInM) setCurrentTab(`day-${daysInM}`);
  }
  setTabHistory(tabHistory.filter(t => {
    if (!t || !t.startsWith("day-")) return true;
    const dNum = Number(t.replace("day-", ""));
    return dNum >= 1 && dNum <= daysInM;
  }));
}

export function onCalMonthYearChange() {
  const active = document.activeElement;
  if (active && active.id !== "calInpYear" && active.id !== "calSelMonth") {
    flushActiveInputBeforeAction();
  }
  const rawM = Math.round(Number(document.getElementById("calSelMonth").value)) || currentMonth;
  const newM = Math.max(1, Math.min(12, rawM));
  const newY = normalizeAppYear(document.getElementById("calInpYear").value, currentYear);
  setCurrentMonth(newM);
  setCurrentYear(newY);
  document.getElementById("selMonth").value = String(currentMonth);
  document.getElementById("inpYear").value = currentYear;
  document.getElementById("calInpYear").value = currentYear;
  ensureMonth();
  clampCurrentTabToMonth();
  if (cloudUser) attachCloudRealtimeListeners();
  renderTabs();
  renderApp();
  ensureStaffIdentityVerifiedOnView();
  renderCalendarGrid();
}

export function shiftCalMonth(delta) {
  flushActiveInputBeforeAction();
  let m = currentMonth + delta;
  let y = currentYear;
  if (m < 1) { m = 12; y--; }
  if (m > 12) { m = 1; y++; }
  setCurrentMonth(m);
  setCurrentYear(y);
  document.getElementById("selMonth").value = String(currentMonth);
  document.getElementById("inpYear").value = currentYear;
  document.getElementById("calSelMonth").value = String(currentMonth);
  document.getElementById("calInpYear").value = currentYear;
  ensureMonth();
  clampCurrentTabToMonth();
  if (cloudUser) attachCloudRealtimeListeners();
  renderTabs();
  renderApp();
  ensureStaffIdentityVerifiedOnView();
  renderCalendarGrid();
}

export function jumpToToday() {
  flushActiveInputBeforeAction();
  const vn = vnDateParts(getCloudNowMs());
  setCurrentMonth(vn.month);
  setCurrentYear(vn.year);
  document.getElementById("selMonth").value = String(currentMonth);
  document.getElementById("inpYear").value = currentYear;
  ensureMonth();
  if (cloudUser) attachCloudRealtimeListeners();
  selectCalendarDay(vn.day);
}

export function selectCalendarDay(dayNum) {
  const dN = parseStrictIntIndex(dayNum);
  const maxD = new Date(Date.UTC(currentYear, currentMonth, 0)).getUTCDate();
  if (!Number.isInteger(dN) || dN < 1 || dN > maxD) return;
  closeCalendarNavModal();
  switchTab(`day-${dN}`);
}

export function renderCalendarGrid() {
  const grid = document.getElementById("calGridContainer");
  if (!grid) return;
  const m = ensureMonth();
  const daysInMonth = new Date(Date.UTC(currentYear, currentMonth, 0)).getUTCDate();
  // Thứ 2 = 0 ... Chủ nhật = 6
  const firstDow = (new Date(Date.UTC(currentYear, currentMonth - 1, 1)).getUTCDay() + 6) % 7;
  const dows = ["T2", "T3", "T4", "T5", "T6", "T7", "CN"];

  let html = dows.map((d, idx) => `<div class="cal-dow ${idx >= 5 ? "weekend" : ""}">${d}</div>`).join("");
  for (let e = 0; e < firstDow; e++) {
    html += `<div class="cal-cell empty"></div>`;
  }

  for (let day = 1; day <= daysInMonth; day++) {
    const meta = getDayMeta(day);
    const isLocked = !!(m.days[day] && m.days[day].locked);
    const isActive = (currentTab === `day-${day}`);
    const cls = [
      "cal-cell",
      (meta.isOff || meta.isSat) ? "is-off" : "", // Thứ 7 tô như Chủ nhật
      isLocked ? "is-locked" : "",
      isActive ? "active" : ""
    ].filter(Boolean).join(" ");

    const subText = isLocked ? "🔒 Khóa" : (meta.isHoliday ? "Lễ" : (meta.isSat ? "T7" : (meta.isSun ? "CN" : "")));
    html += `
      <button type="button" class="${cls}" data-act-click="selectCalendarDay(${day})" title="Mở chốt tiền ngày ${day}/${currentMonth}/${currentYear}">
        <span class="cal-day-num">${day}</span>
        ${subText ? `<span class="cal-day-sub">${subText}</span>` : ""}
      </button>
    `;
  }
  setHtml(grid, html);
}

export function switchTab(t, skipHistory) {
  if (typeof t !== "string") return;
  let nextTab = "";
  if (t === "summary" || t === "staff" || t === "audit" || t === "merge") {
    nextTab = t;
  } else if (/^day-\d+$/.test(t)) {
    const dN = parseStrictIntIndex(t.slice(4));
    if (!Number.isInteger(dN) || dN < 1 || dN > 31) return;
    nextTab = `day-${dN}`;
  } else {
    return;
  }
  flushActiveInputBeforeAction();
  if (nextTab === "merge" && isStaffCloudAccount()) { blockIfStaffCloudAccount("Mở mục Nộp gộp tiền nhiều ngày (Giấy nộp tiền MB)"); return; }
  if (isStaffCloudAccount() && !nextTab.startsWith("day-")) { blockIfStaffCloudAccount("Xem bảng tổng hợp / kiểm tra cả tháng (số liệu của mọi nhân viên)"); return; }
  if (currentTab === "summary" && nextTab !== "summary" && !isManagerSessionActive()) setStaffConfigUnlocked(false);
  if (!skipHistory && nextTab !== currentTab) {
    if (tabHistory[tabHistory.length - 1] !== currentTab) {
      tabHistory.push(currentTab);
      if (tabHistory.length > 20) tabHistory.shift();
    }
  }
  setCurrentTab(nextTab); renderTabs(); renderApp();
  try { if (typeof pingDeviceStatusNow === "function") pingDeviceStatusNow(); } catch (e) { swallow(e, "02-render-views:273"); }
}

export function goBackTab() {
  const daysInM = new Date(currentYear, currentMonth, 0).getDate();
  while (tabHistory.length) {
    const prev = tabHistory.pop();
    if (!prev || prev === currentTab) continue;
    if (prev.startsWith("day-")) {
      const dNum = Number(prev.replace("day-", ""));
      if (dNum < 1 || dNum > daysInM) continue;
    }
    switchTab(prev, true);
    return;
  }
  renderTabs();
}

export function toggleAllOtherRows() { setShowAllOtherRows(!showAllOtherRows); renderApp(); }
export function toggleAllStaffCols() { setShowAllStaffCols(!showAllStaffCols); renderApp(); }
export function toggleZeroPaymentRows() {
  setShowZeroPaymentRows(!showZeroPaymentRows);
  renderApp();
}

export function hasStaffDayData(dayNum, sIdx) {
  const dN = parseStrictIntIndex(dayNum), sN = parseStrictIntIndex(sIdx);
  if (!Number.isInteger(dN) || dN < 1 || dN > 31 || !Number.isInteger(sN) || sN < 0 || sN > 8) return false;
  const m = ensureMonth();
  const d = (m && m.days && hasOwn(m.days, String(dN))) ? m.days[dN] : null;
  if (!d || typeof d !== "object") return false;
  for (const r of [...BM_ROWS, ...DV_ROWS]) {
    if (Math.round(Number(d.vals?.[r.key]?.[sN]) || 0) !== 0) return true;
  }
  const denoms = Array.isArray(d.staffDenoms?.[sN]) ? d.staffDenoms[sN] : [];
  for (let k = 0; k < denoms.length; k++) {
    if ((Number(denoms[k]) || 0) !== 0) return true;
  }
  if (Array.isArray(d.cardItems) && d.cardItems.some(it => it && it.staffIdx === sN)) {
    return true;
  }
  if (Array.isArray(d.staffNotes) && String(d.staffNotes[sN] || "").trim() !== "") {
    return true;
  }
  if (d.dayStaffOverrides && hasOwn(d.dayStaffOverrides, String(sN)) && d.dayStaffOverrides[String(sN)] && d.dayStaffOverrides[String(sN)].name) {
    return true;
  }
  return false;
}

export function getVisibleStaffIndices(dayNum) {
  const m = ensureMonth();
  // Tài khoản NV quầy CHỈ thấy cột của chính mình (sau khi nhập đúng Mã NV); chưa xác nhận Mã NV -> không thấy cột nào
  if (isStaffCloudAccount()) {
    const me = getActiveStaffSelfEditIdx(getMonthKey(), dayNum);
    return me >= 0 ? [me] : [];
  }
  const indices = [0, 1, 2, 3, 4, 5];
  for (let s = 6; s < 9; s++) {
    if (hasStaffDayData(dayNum, s) || isConfiguredSlot(m.staff[s])) {
      indices.push(s);
    }
  }
  return indices;
}

export function togglePaymentGroup(groupKey) {
  expandPaymentGroups[groupKey] = !expandPaymentGroups[groupKey];
  renderApp();
}

export function toggleAllPaymentGroups() {
  const anyOpen = expandPaymentGroups.bm || expandPaymentGroups.dv;
  expandPaymentGroups.bm = !anyOpen;
  expandPaymentGroups.dv = !anyOpen;
  renderApp();
}

export function layoutSec2Grid() {
  const grid = document.querySelector("#sec2-card .staff-grid");
  if (!grid || grid.classList.contains("is-single-staff") || document.querySelector("#sec2-card.is-collapsed")) return;
  const cards = grid.querySelectorAll(":scope > .staff-denom-card");
  const n = cards.length;
  if (!n) { grid.style.removeProperty("grid-template-columns"); grid.style.removeProperty("max-width"); return; }
  watchSec2GridWidth(grid.parentElement);
  const W = grid.parentElement.clientWidth - 2;
  // mục II đang bị ẩn (màn khóa mật khẩu / cổng đăng nhập Cloud / tab nền) → chưa đo được, để ResizeObserver tính lại khi hiện ra
  if (W <= 0) return;
  if (W < 560) { grid.style.gridTemplateColumns = "1fr"; grid.style.maxWidth = ""; grid.dataset.cols = "1"; return; }
  const fit = Math.max(1, Math.floor((W + SEC2_GAP) / (SEC2_CARD_MIN + SEC2_GAP)));
  const rows = Math.ceil(n / fit);
  const cols = Math.ceil(n / rows);
  grid.style.gridTemplateColumns = `repeat(${cols}, minmax(0, 1fr))`;
  // Ít NV trên màn hình rộng: giới hạn bề rộng thẻ & căn giữa cho gọn mắt
  const maxW = cols * SEC2_CARD_MAX + (cols - 1) * SEC2_GAP;
  grid.style.maxWidth = maxW < W ? maxW + "px" : "";
  grid.style.marginLeft = grid.style.marginRight = "auto";
  grid.dataset.cols = String(cols);
}
export function watchSec2GridWidth(el) {
  if (typeof ResizeObserver === "undefined" || !el || el === sec2ObservedEl) return;
  if (!sec2ResizeObs) {
    setSec2ResizeObs(new ResizeObserver(entries => {
      const w = Math.round(entries[entries.length - 1].contentRect.width);
      if (w === sec2LastW) return;
      setSec2LastW(w);
      requestAnimationFrame(() => { try { layoutSec2Grid(); } catch (e) { swallow(e, "02-render-views:379"); } });
    }));
  }
  if (sec2ObservedEl) sec2ResizeObs.unobserve(sec2ObservedEl);
  setSec2ObservedEl(el); setSec2LastW(-1);
  sec2ResizeObs.observe(el);
}

export function renderApp() {
  const app = document.getElementById("app");
  if (isStaffCloudAccount() && !String(currentTab).startsWith("day-")) {
    const maxD = new Date(Date.UTC(currentYear, currentMonth, 0)).getUTCDate();
    setCurrentTab("day-" + Math.min(vnDateParts(getCloudNowMs()).day, maxD)); // NV quầy chỉ được xem trang Ngày (số liệu riêng của mình)
  }
  if (typeof renderStaffConfirmFab === "function") renderStaffConfirmFab();
  if (typeof renderMgrReceiptFab === "function") renderMgrReceiptFab();
  if (typeof updateFabBodyPadding === "function") updateFabBodyPadding();
  if (currentTab === "summary") setHtml(app, renderSummaryView());
  else if (currentTab === "staff") setHtml(app, renderStaffSettingsView());
  else if (currentTab === "audit") setHtml(app, renderAuditView());
  else if (currentTab === "merge") setHtml(app, renderMergeView());
  else setHtml(app, renderDay(String(currentTab || "").replace("day-", "")));
  const sumBackdrop = document.getElementById("summaryPopupBackdrop");
  if (sumBackdrop && sumBackdrop.classList.contains("open")) {
    renderSummaryPopupContent();
  }
  const staffBackdrop = document.getElementById("staffPopupBackdrop");
  if (staffBackdrop && staffBackdrop.classList.contains("open")) {
    renderStaffPopupContent();
  }
  const monthCfgModal = document.getElementById("monthSettingsModal");
  if (monthCfgModal && monthCfgModal.classList.contains("open")) {
    renderMonthSettingsContent();
  }
  const todoModal = document.getElementById("mgrTodoModal");
  if (todoModal && todoModal.classList.contains("open")) {
    if (isStaffCloudAccount()) closeMgrTodoModal();
    else if (typeof renderMgrTodoModal === "function") renderMgrTodoModal();
  }
  const rcModal = document.getElementById("mgrReceiptModal");
  if (rcModal && rcModal.classList.contains("open")) {
    if (isStaffCloudAccount()) closeMgrReceiptModal();
    else if (typeof renderMgrReceiptModal === "function") renderMgrReceiptModal();
  }
  try { applySoftUiPolish(app); } catch (e) { swallow(e, "02-render-views:423"); }
  try { layoutSec2Grid(); } catch (e) { swallow(e, "02-render-views:424"); }
  try { scheduleMonthStaffReview(); } catch (e) { swallow(e, "02-render-views:425"); }
}

export function applySoftUiPolish(app) {
  if (!app) return;
  // Mờ các ô tổng bằng 0
  app.querySelectorAll("td").forEach(td => {
    if (td.children.length) return;
    const t = td.textContent.trim();
    td.classList.toggle("is-zero", t === "0" || t === "0 đ" || t === "0đ");
  });
  // Hiệu ứng hiện mượt chỉ khi đổi trang/ngày (không chạy lại mỗi lần nhập số)
  if (__lastSoftUiTab !== currentTab) {
    setLastSoftUiTab(currentTab);
    app.classList.remove("app-soft-in");
    void app.offsetWidth;
    app.classList.add("app-soft-in");
  }
}

// Gắn bộ nghe click nút nổi (điện thoại) và resize (trước V17.4 chạy ngay khi nạp file; nay gọi từ code cũ ngay sau vị trí cũ).
export function installRenderViewListeners() {
  document.addEventListener("click", (e) => {
    const f = e.target && e.target.closest ? e.target.closest(".fab-compact") : null;
    if (!f) return;
    const noHover = window.matchMedia && window.matchMedia("(hover: none)").matches;
    if (!noHover || f.classList.contains("is-open") || f.classList.contains("is-expanded")) return;
    e.preventDefault(); e.stopImmediatePropagation();
    document.querySelectorAll(".fab-compact.is-open").forEach(x => x.classList.remove("is-open"));
    f.classList.add("is-open");
    clearTimeout(fabTouchTimer); setFabTouchTimer(setTimeout(() => f.classList.remove("is-open"), 4000));
  }, true);
  window.addEventListener("resize", () => { clearTimeout(sec2LayoutTimer); setSec2LayoutTimer(setTimeout(() => { try { layoutSec2Grid(); } catch (e) { swallow(e, "02-render-views:457"); } }, 80)); });
}
