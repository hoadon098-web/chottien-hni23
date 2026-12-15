import { activeHandoverDay, activeHandoverShiftMode, setActiveHandoverDay, setActiveHandoverShiftMode, syncedDirHandle } from "../state/print-export-storage.js";
import { getMonthKey, saveDB } from "../core/01-core-dialogs-state.js";
import { calcDay, ensureMonth } from "../core/02-month-day-calc.js";
import { blockIfStaffCloudAccount } from "../undo-auth-admin/07-act-as-staff.js";
import { chkPrefGet } from "../undo-auth-admin/02-roles-login-session.js";
import { isStaffCloudAccount, isStaffSelfEditActiveFor } from "../undo-auth-admin/06-staff-code-unlock.js";
import { getVisibleStaffIndices } from "../render-views/02-render-views.js";
import { closeMonthSettingsModal, closeStaffSettingsPopup, closeSummaryPopup } from "../render-views/07-summary-settings-views.js";
import { closeBccsCcqModal } from "../reports-import/07-bccs-ccq.js";
import { closeDayActionMenus, closeFeatureMenu, escXml, showQuickToast, xmlCell } from "./03-export-excel-json.js";
import { closeStaffSlipModal } from "./01-staff-slip-print.js";
import { currentMonth, currentYear } from "../state/core.js";
import { downloadBlobFile, flushActiveInputBeforeAction } from "./07-folder-sync-portable.js";
import { extractBccsUserInfo, normalizeStr } from "../pure/report-text.js";
import { fmt, vnClockOf } from "../pure/format-vn.js";
import { getEffectiveStaffForDay } from "../pure/day-staff.js";
import { hniRequestPrint } from "./09-mobile-print.js";
import { isDayLocked } from "../data-mutations/04-data-mutations.js";
import { writeTextToSyncedFolder } from "./08-auto-update.js";
import { BM_ROWS, DV_ROWS } from "../pure/app-constants.js";
import { setHtml } from "../core/safe-html.js";
import { uiAlert } from "../core/ui-dialogs.js";

// ==================== BIÊN BẢN BÀN GIAO CA TIỀN MẶT ====================

export function getStaffFullDisplayName(st, idx) {
  if (!st) return "";
  if (st.fullName && String(st.fullName).trim()) return String(st.fullName).trim();
  // 1. Tách họ tên đầy đủ từ định dạng BCCS2: "2200240005 | USER - Họ Tên Đầy Đủ"
  const bccsInfo = extractBccsUserInfo(st.bccs || "");
  if (bccsInfo && bccsInfo.fullName) return bccsInfo.fullName.trim();

  // 2. Nếu có dấu " - " hoặc " | " trong chuỗi bccs, lấy phần tên phía sau
  const rawBccs = (st.bccs || "").trim();
  if (rawBccs) {
    const dashParts = rawBccs.split(/\s+-\s+/);
    if (dashParts.length > 1 && /[a-zA-ZÀ-ỹ]{2,}/.test(dashParts[dashParts.length - 1])) {
      return dashParts[dashParts.length - 1].trim();
    }
    if (!rawBccs.includes("|") && !rawBccs.includes("_") && /[a-zA-ZÀ-ỹ]{2,}/.test(rawBccs)) {
      return rawBccs;
    }
  }

  // 3. Nếu tên hiển thị là tên viết tắt phổ biến ở HNI23
  const shortMap = {
    "toán": "Lê Ngọc Toán",
    "thắng": "Phạm Văn Thắng",
    "trang": "Nguyễn Thu Trang",
    "dũng béo": "Chu Việt Dũng",
    "dũng": "Chu Việt Dũng",
    "phương": "Đinh Thanh Phương",
    "đức anh": "Nguyễn Đức Anh"
  };
  const lowName = normalizeStr(st.name || "");
  if (shortMap[lowName]) return shortMap[lowName];

  return (st.name || `Nhân viên ${idx + 1}`).trim();
}

export function getSelectedHandoverManager() {
  const sel = document.getElementById("hoManagerSelect");
  if (!sel) return "Lê Ngọc Toán";
  if (sel.value === "__CUSTOM__") {
    return (document.getElementById("hoManagerCustom").value || "").trim();
  }
  return sel.value;
}

export function onHandoverManagerChange() {
  const sel = document.getElementById("hoManagerSelect");
  const customInp = document.getElementById("hoManagerCustom");
  if (sel && customInp) {
    customInp.style.display = sel.value === "__CUSTOM__" ? "block" : "none";
    if (sel.value === "__CUSTOM__") customInp.focus();
  }
  renderHandoverPreview();
}

export function getHandoverActiveStaffIndices(dayNum) {
  const m = ensureMonth();
  const d = m.days[dayNum];
  const c = calcDay(dayNum);
  const active = [];
  for (let s = 0; s < 9; s++) {
    const bm = Math.round(Number(c.bmCash[s]) || 0);
    const dv = Math.round(Number(c.dvCash[s]) || 0);
    const nop = Math.round(Number(c.staffNop[s]) || 0);
    const hasAnyVal = [...BM_ROWS, ...DV_ROWS].some(r => Math.round(Number(d.vals[r.key]?.[s]) || 0) !== 0);
    const hasDenom = (d.staffDenoms?.[s] || []).some(cnt => (Number(cnt) || 0) > 0);
    if (bm === 0 && dv === 0 && nop === 0 && !hasAnyVal && !hasDenom) continue;
    active.push(s);
  }
  return active;
}

export function setHandoverStaffShift(sIdx, shiftVal) {
  if (isDayLocked(activeHandoverDay)) { showQuickToast("🔒 Ngày đã khóa sổ — không thể đổi ca!"); return; }
  if (isStaffCloudAccount() && !isStaffSelfEditActiveFor(sIdx)) {
    showQuickToast("🔒 Bạn chỉ được đổi ca làm việc của chính mình!");
    return;
  }
  const m = ensureMonth();
  const d = m.days[activeHandoverDay];
  if (!d) return;
  if (!Array.isArray(d.staffShifts) || d.staffShifts.length !== 9) {
    d.staffShifts = Array(9).fill("ca2");
  }
  d.staffShifts[sIdx] = (shiftVal === "ca1") ? "ca1" : "ca2";
  saveDB(`${getMonthKey()}/day/${activeHandoverDay}`);
  renderHandoverStaffShiftPicker();
  renderHandoverPreview();
}

export function setAllHandoverStaffShift(shiftVal) {
  if (blockIfStaffCloudAccount("Đổi ca hàng loạt cho tất cả nhân viên")) return;
  if (isDayLocked(activeHandoverDay)) { showQuickToast("🔒 Ngày đã khóa sổ — không thể đổi ca!"); return; }
  const m = ensureMonth();
  const d = m.days[activeHandoverDay];
  if (!d) return;
  const val = (shiftVal === "ca1") ? "ca1" : "ca2";
  d.staffShifts = Array(9).fill(val);
  saveDB(`${getMonthKey()}/day/${activeHandoverDay}`);
  renderHandoverStaffShiftPicker();
  renderHandoverPreview();
}

export function onHandoverTimeInput() {
  if (isDayLocked(activeHandoverDay) || isStaffCloudAccount()) { renderHandoverPreview(); return; }
  const m = ensureMonth();
  const d = m.days[activeHandoverDay];
  const val = (document.getElementById("hoTimeInput")?.value || "").trim();
  if (d) {
    if (!d.shiftTimes) d.shiftTimes = { ca1: "15:00", ca2: "22:00" };
    if (activeHandoverShiftMode === "ca1") d.shiftTimes.ca1 = val || "15:00";
    else d.shiftTimes.ca2 = val || "22:00";
    saveDB(`${getMonthKey()}/day/${activeHandoverDay}`);
  }
  renderHandoverPreview();
}

export function setHandoverShiftMode(mode) {
  setActiveHandoverShiftMode((mode === "ca1" || mode === "ca2") ? mode : "all");
  const m = ensureMonth();
  const d = m.days[activeHandoverDay];
  const times = (d && d.shiftTimes) ? d.shiftTimes : { ca1: "15:00", ca2: "22:00" };

  const timeInp = document.getElementById("hoTimeInput");
  const timeLbl = document.getElementById("lblHoTimeInput");
  const endNoteInp = document.getElementById("hoEndNoteInput");
  const defaultNotes = ["Cuối ca bàn giao", "Cuối ca 1 bàn giao", "Cuối ca 2 bàn giao", ""];

  if (activeHandoverShiftMode === "ca1") {
    if (timeInp) timeInp.value = times.ca1 || "15:00";
    if (timeLbl) timeLbl.textContent = "Giờ bàn giao Ca 1:";
    if (endNoteInp && defaultNotes.includes(endNoteInp.value.trim())) endNoteInp.value = "Cuối ca 1 bàn giao";
  } else if (activeHandoverShiftMode === "ca2") {
    if (timeInp) timeInp.value = times.ca2 || "22:00";
    if (timeLbl) timeLbl.textContent = "Giờ bàn giao Ca 2:";
    if (endNoteInp && defaultNotes.includes(endNoteInp.value.trim())) endNoteInp.value = "Cuối ca 2 bàn giao";
  } else {
    if (timeInp) timeInp.value = times.ca2 || "22:00";
    if (timeLbl) timeLbl.textContent = "Giờ bàn giao Ca 2 / Cuối ngày:";
    if (endNoteInp && defaultNotes.includes(endNoteInp.value.trim())) endNoteInp.value = "Cuối ca bàn giao";
  }

  updateHandoverModeButtons();
  renderHandoverStaffShiftPicker();
  renderHandoverPreview();
}

export function updateHandoverModeButtons() {
  const b1 = document.getElementById("btnHoModeCa1");
  const b2 = document.getElementById("btnHoModeCa2");
  const ba = document.getElementById("btnHoModeAll");
  if (b1) b1.className = "ho-mode-btn" + (activeHandoverShiftMode === "ca1" ? " active-ca1" : "");
  if (b2) b2.className = "ho-mode-btn" + (activeHandoverShiftMode === "ca2" ? " active-ca2" : "");
  if (ba) ba.className = "ho-mode-btn" + (activeHandoverShiftMode === "all" ? " active-all" : "");

  const btnPrint = document.getElementById("btnPrintHandoverSheet");
  const btnExcel = document.getElementById("btnExportHandoverExcel");
  if (btnPrint) {
    btnPrint.textContent = activeHandoverShiftMode === "ca1"
      ? "🖨 In Biên Bản Ca 1 (15:00)"
      : (activeHandoverShiftMode === "ca2" ? "🖨 In Biên Bản Ca 2 (22:00)" : "🖨 In Biên Bản Cuối Ngày (Cả 2 ca)");
  }
  if (btnExcel) {
    btnExcel.textContent = activeHandoverShiftMode === "ca1"
      ? "📥 Xuất Excel Ca 1 (.xls)"
      : (activeHandoverShiftMode === "ca2" ? "📥 Xuất Excel Ca 2 (.xls)" : "📥 Xuất Excel Cuối Ngày (.xls)");
  }
}

export function renderHandoverStaffShiftPicker() {
  const dayNum = activeHandoverDay;
  const m = ensureMonth();
  const d = m.days[dayNum];
  const c = calcDay(dayNum);
  const grid = document.getElementById("hoStaffShiftGrid");
  const sumEl = document.getElementById("hoShiftSummaryCount");
  const warnEl = document.getElementById("hoEmptyShiftWarn");
  if (!grid || !d) return;

  if (!Array.isArray(d.staffShifts) || d.staffShifts.length !== 9) {
    d.staffShifts = Array(9).fill("ca2");
  }
  let activeIndices = getHandoverActiveStaffIndices(dayNum);
  const hasRealData = activeIndices.length > 0;
  if (!hasRealData) {
    activeIndices = getVisibleStaffIndices(dayNum);
  }

  let cnt1 = 0, cnt2 = 0;
  activeIndices.forEach(s => {
    if (d.staffShifts[s] === "ca1") cnt1++;
    else cnt2++;
  });

  if (sumEl) {
    sumEl.textContent = `Ca 1: ${cnt1} NV  |  Ca 2: ${cnt2} NV`;
  }

  setHtml(grid, activeIndices.map(s => {
    const st = getEffectiveStaffForDay(m, activeHandoverDay, s);
    const sh = d.staffShifts[s] === "ca1" ? "ca1" : "ca2";
    const totalCash = Math.round((Number(c.bmCash[s]) || 0) + (Number(c.dvCash[s]) || 0));
    return `
      <div class="ho-staff-chip ${sh === "ca1" ? "is-ca1" : "is-ca2"}">
        <span class="ho-chip-name">${escXml(st.name)}</span>
        ${hasRealData ? `<span class="ho-chip-amt">(${fmt(totalCash)}đ)</span>` : ""}
        <span class="ho-chip-toggle">
          ${(() => {
            const chipDis = (isStaffCloudAccount() && !isStaffSelfEditActiveFor(s)) ? "disabled" : "";
            return `<button type="button" ${chipDis} class="${sh === "ca1" ? "sel-ca1" : ""}" data-act-click="setHandoverStaffShift(${s},'ca1')">Ca 1</button>
          <button type="button" ${chipDis} class="${sh === "ca2" ? "sel-ca2" : ""}" data-act-click="setHandoverStaffShift(${s},'ca2')">Ca 2</button>`;
          })()}
        </span>
      </div>
    `;
  }).join(""));

  if (warnEl) {
    if (activeHandoverShiftMode === "ca1" && cnt1 === 0) {
      warnEl.style.display = "block";
      warnEl.textContent = "ℹ️ Chưa có nhân viên nào được chọn ở Ca 1 — hãy bấm nút [Ca 1] cạnh tên nhân viên bên trên để đưa vào phiếu Ca 1.";
    } else if (activeHandoverShiftMode === "ca2" && cnt2 === 0) {
      warnEl.style.display = "block";
      warnEl.textContent = "ℹ️ Chưa có nhân viên nào được chọn ở Ca 2 — hãy bấm nút [Ca 2] cạnh tên nhân viên bên trên để đưa vào phiếu Ca 2.";
    } else {
      warnEl.style.display = "none";
    }
  }
}

export function openHandoverModal(dayNum) {
  if (blockIfStaffCloudAccount("In Biên bản bàn giao ca")) return;
  flushActiveInputBeforeAction();
  setActiveHandoverDay(dayNum);
  const m = ensureMonth();
  const d = m.days[dayNum];

  const sel = document.getElementById("hoManagerSelect");
  if (sel && !sel.value) sel.value = "Lê Ngọc Toán";

  if (!Array.isArray(d.staffShifts) || d.staffShifts.length !== 9) {
    d.staffShifts = Array(9).fill("ca2");
  }
  if (!d.shiftTimes) {
    d.shiftTimes = { ca1: "15:00", ca2: "22:00" };
  }

  document.getElementById("hoNoteInput").value = (!isStaffCloudAccount() && d && d.note) ? d.note : "";
  document.getElementById("chkAutoFillManager").checked = chkPrefGet("chkAutoFillManager", true);
  const chkEnd = document.getElementById("chkIncludeEndShift");
  if (chkEnd) chkEnd.checked = chkPrefGet("chkIncludeEndShift", true);

  // Mặc định mở ở Ca 1 nếu đang trước 17h và đã có NV Ca 1, ngược lại mở Cả ngày (Cuối ngày)
  const curHour = vnClockOf(Date.now()).h;
  const activeIdx = getHandoverActiveStaffIndices(dayNum);
  const hasCa1 = activeIdx.some(s => d.staffShifts[s] === "ca1");
  const initMode = (curHour < 17 && hasCa1) ? "ca1" : "all";
  setHandoverShiftMode(initMode);

  document.getElementById("handoverModal").classList.add("open");
}

export function closeHandoverModal() {
  document.body.classList.remove("printing-handover");
  document.getElementById("handoverModal").classList.remove("open");
}

export function buildHandoverRowsData(dayNum) {
  const m = ensureMonth();
  const d = m.days[dayNum];
  const c = calcDay(dayNum);
  const autoFill = document.getElementById("chkAutoFillManager") ? document.getElementById("chkAutoFillManager").checked : true;
  const managerName = autoFill ? getSelectedHandoverManager() : "";
  const inputTime = (document.getElementById("hoTimeInput")?.value || "").trim();
  const times = (d && d.shiftTimes) ? d.shiftTimes : { ca1: "15:00", ca2: "22:00" };
  const ca1Time = (activeHandoverShiftMode === "ca1" && inputTime) ? inputTime : (times.ca1 || "15:00");
  const ca2Time = (activeHandoverShiftMode !== "ca1" && inputTime) ? inputTime : (times.ca2 || "22:00");
  const noteStr = (document.getElementById("hoNoteInput")?.value || "").trim();
  const includeEndShift = document.getElementById("chkIncludeEndShift") ? document.getElementById("chkIncludeEndShift").checked : true;
  const endReceiver = (document.getElementById("hoEndReceiverInput")?.value || "").trim();
  const endNote = (document.getElementById("hoEndNoteInput")?.value || "Cuối ca bàn giao").trim();
  const dateShort = `${String(dayNum).padStart(2, "0")}/${String(currentMonth).padStart(2, "0")}/${currentYear}`;

  const shiftsArr = (Array.isArray(d.staffShifts) && d.staffShifts.length === 9) ? d.staffShifts : Array(9).fill("ca2");
  const activeIndices = getHandoverActiveStaffIndices(dayNum);

  const ca1Rows = [];
  const ca2Rows = [];
  activeIndices.forEach(s => {
    // biên bản bàn giao ghi SỐ TIỀN NỘP THỰC TẾ (tiền NV đã kê mệnh giá), không ghi số phải nộp.
    // Cột Bán máy = tiền mặt bán máy phải nộp của NV (không vượt quá tiền thực nộp); phần còn lại (gồm thừa / thiếu) vào cột Dịch vụ.
    // => Bán máy + Dịch vụ của mỗi dòng = đúng số tiền NV thực nộp.
    const nopReal = Math.round(Number(c.staffNop[s]) || 0);
    const bmMust = Math.round(Number(c.bmCash[s]) || 0);
    const bm = (bmMust > 0 && nopReal >= 0) ? Math.min(bmMust, nopReal) : bmMust;
    const dv = nopReal - bm;
    const sh = shiftsArr[s] === "ca1" ? "ca1" : "ca2";
    if (activeHandoverShiftMode === "ca1" && sh !== "ca1") return;
    if (activeHandoverShiftMode === "ca2" && sh !== "ca2") return;

    const giverFull = getStaffFullDisplayName(getEffectiveStaffForDay(m, dayNum, s), s);
    // Giờ trên biên bản = giờ NV bấm [✅ Xác nhận đã chốt tiền] (nếu có), không thì dùng giờ ca như cũ
    const cfm = (Array.isArray(d.staffConfirms) && d.staffConfirms[s] && d.staffConfirms[s].time) ? d.staffConfirms[s] : null;
    const rowObj = {
      dateStr: dateShort,
      timeStr: cfm ? cfm.time : (sh === "ca1" ? ca1Time : ca2Time),
      confirmed: !!cfm,
      giver: giverFull,
      receiver: managerName,
      bm,
      dv,
      note: noteStr,
      shift: sh
    };
    if (sh === "ca1") ca1Rows.push(rowObj);
    else ca2Rows.push(rowObj);
  });

  const rows = [...ca1Rows, ...ca2Rows];
  const endTimeStr = activeHandoverShiftMode === "ca1" ? ca1Time : ca2Time;

  if (rows.length === 0) {
    rows.push({
      dateStr: dateShort,
      timeStr: endTimeStr,
      giver: "",
      receiver: managerName,
      bm: 0,
      dv: 0,
      note: noteStr
    });
  }

  const totalBM = rows.reduce((acc, r) => acc + r.bm, 0);
  const totalDV = rows.reduce((acc, r) => acc + r.dv, 0);
  const endShiftRow = includeEndShift ? {
    dateStr: dateShort,
    timeStr: endTimeStr,
    giver: managerName,
    receiver: endReceiver,
    bm: totalBM,
    dv: totalDV,
    note: endNote
  } : null;

  const shiftLabel = activeHandoverShiftMode === "ca1"
    ? " (Ca 1)"
    : (activeHandoverShiftMode === "ca2" ? " (Ca 2)" : "");

  const receipt = (d.mgrReceipt && d.mgrReceipt.ts) ? d.mgrReceipt : null;
  return { rows, endShiftRow, totalBM, totalDV, managerName, dateShort, shiftLabel, receipt };
}

export function renderHandoverPreview() {
  const dayNum = activeHandoverDay;
  const { rows, endShiftRow, totalBM, totalDV, managerName, shiftLabel, receipt } = buildHandoverRowsData(dayNum);
  const HANDWRITE_ROWS = 2; // 2 dòng ghi tay nhận lại sáng hôm sau
  const usedCount = rows.length + (endShiftRow ? 1 : 0) + HANDWRITE_ROWS;
  // nhiều NV (từ 7 dòng số trở lên) -> dòng ghi tay thấp lại để biên bản vẫn vừa 1 trang A4 ngang
  const manyRows = (rows.length + (endShiftRow ? 1 : 0)) >= 7;
  const hwHeight = manyRows ? 30 : 44;
  try { const hs = document.getElementById("handoverPrintSheet"); if (hs) hs.classList.toggle("ho-compact", manyRows); } catch {}
  const minDisplayRows = Math.max(usedCount, 6);
  const blankCount = minDisplayRows - usedCount;

  let bodyHtml = rows.map(r => `
    <tr>
      <td style="text-align:center;">${escXml(r.dateStr)}</td>
      <td style="text-align:center;">${escXml(r.timeStr)}</td>
      <td style="text-align:center; font-weight:600;">${escXml(r.giver)}</td>
      <td style="text-align:center; font-weight:600;">${escXml(r.receiver)}</td>
      <td style="text-align:right;">${r.bm !== 0 ? fmt(r.bm) : "0"}</td>
      <td style="text-align:right;">${r.dv !== 0 ? fmt(r.dv) : "0"}</td>
      <td style="text-align:left;">${escXml(r.note)}</td>
    </tr>
  `).join("");

  if (endShiftRow) {
    bodyHtml += `
      <tr style="background:#fffbeb; font-weight:700;">
        <td style="text-align:center;">${escXml(endShiftRow.dateStr)}</td>
        <td style="text-align:center;">${escXml(endShiftRow.timeStr)}</td>
        <td style="text-align:center; font-weight:700;">${escXml(endShiftRow.giver)}</td>
        <td style="text-align:center; font-weight:700;">${escXml(endShiftRow.receiver)}</td>
        <td style="text-align:right;">${fmt(endShiftRow.bm)}</td>
        <td style="text-align:right;">${fmt(endShiftRow.dv)}</td>
        <td style="text-align:left;">${escXml(endShiftRow.note)}</td>
      </tr>
    `;
  }
  for (let i = 0; i < HANDWRITE_ROWS; i++) {
    bodyHtml += `
      <tr class="ho-handwrite-row">
        <td style="height:${hwHeight}px;">&nbsp;</td>
        <td></td>
        <td></td>
        <td></td>
        <td></td>
        <td></td>
        <td></td>
      </tr>
    `;
  }

  for (let i = 0; i < blankCount; i++) {
    bodyHtml += `
      <tr>
        <td style="height:28px;">&nbsp;</td>
        <td></td>
        <td></td>
        <td></td>
        <td></td>
        <td></td>
        <td></td>
      </tr>
    `;
  }

  setHtml(document.getElementById("handoverPrintSheet"), `
    <div style="display:flex; justify-content:space-between; align-items:flex-start; margin-bottom:6px; font-size:13px;">
      <div>
        <div style="font-weight:700;">TRUNG TÂM KINH DOANH THIẾT BỊ SỐ VIETTEL</div>
        <div style="font-weight:700; margin-top:2px;">SIÊU THỊ: HNI23</div>
      </div>
    </div>

    <div style="text-align:center; margin:8px 0 12px;">
      <div style="font-size:17px; font-weight:700; letter-spacing:0.4px;">SỔ BÀN GIAO TIỀN MẶT</div>
      <div style="font-size:13.5px; font-style:italic; margin-top:3px;">
        Ngày ${String(dayNum).padStart(2, "0")} Tháng ${String(currentMonth).padStart(2, "0")} Năm ${currentYear}${escXml(shiftLabel)}
      </div>
    </div>

    <table style="width:100%; border-collapse:collapse;">
      <thead>
        <tr>
          <th rowspan="2" style="width:92px;">Ngày tháng</th>
          <th rowspan="2" style="width:58px;">Giờ</th>
          <th style="width:215px;">Bên giao</th>
          <th style="width:215px;">Bên nhận</th>
          <th colspan="2">Số tiền mặt kiểm kê và bàn giao</th>
          <th rowspan="2">Ghi chú</th>
        </tr>
        <tr>
          <th style="font-weight:400; font-style:italic; font-size:12px;">Ký, ghi rõ họ tên</th>
          <th style="font-weight:400; font-style:italic; font-size:12px;">Ký, ghi rõ họ tên</th>
          <th style="width:115px;">Bán máy</th>
          <th style="width:115px;">Dịch vụ</th>
        </tr>
      </thead>
      <tbody>
        ${bodyHtml}
        <tr style="font-weight:700; background:#f8fafc;">
          <td colspan="4" style="text-align:center;">Tổng</td>
          <td style="text-align:right;">${fmt(totalBM)}</td>
          <td style="text-align:right;">${fmt(totalDV)}</td>
          <td></td>
        </tr>
      </tbody>
    </table>

    <div style="display:grid; grid-template-columns: 1fr 1fr; margin-top:18px; text-align:center; font-size:13.5px;">
      <div>
        <div style="font-weight:700;">Kế toán</div>
        <div style="font-style:italic; font-size:12px;">(Ký ghi rõ họ tên)</div>
        <div style="height:64px;"></div>
        <div style="font-weight:700; min-height:20px;">${escXml(managerName)}</div>
      </div>
      <div>
        <div style="font-weight:700;">Quản lý</div>
        <div style="font-style:italic; font-size:12px;">(Ký ghi rõ họ tên)</div>
        ${receipt ? `<div style="font-size:12px; margin-top:4px;">Đã nhận đủ tiền lúc <strong>${escXml(receipt.time)}</strong> ngày ${String(dayNum).padStart(2, "0")}/${String(currentMonth).padStart(2, "0")}/${currentYear}</div><div style="height:46px;"></div>` : `<div style="height:64px;"></div>`}
        <div style="font-weight:700; min-height:20px;">${escXml(managerName)}</div>
      </div>
    </div>
  `);
}

export function printHandoverSheet() {
  closeFeatureMenu();
  closeDayActionMenus();
  document.body.classList.remove("printing-staff-slip");
  const mcm = document.getElementById("monthSettingsModal");
  if (mcm && mcm.classList.contains("open")) closeMonthSettingsModal();
  const spb = document.getElementById("staffPopupBackdrop");
  if (spb && spb.classList.contains("open")) closeStaffSettingsPopup();
  const sumb = document.getElementById("summaryPopupBackdrop");
  if (sumb && sumb.classList.contains("open")) closeSummaryPopup();
  const ssm = document.getElementById("staffSlipModal");
  if (ssm && ssm.classList.contains("open")) closeStaffSlipModal();
  const ccqm = document.getElementById("bccsCcqModal");
  if (ccqm && ccqm.classList.contains("open")) closeBccsCcqModal();
  renderHandoverPreview();
  let styleEl = document.getElementById("dynamic-print-page-style");
  if (!styleEl) {
    styleEl = document.createElement("style");
    styleEl.id = "dynamic-print-page-style";
    document.head.appendChild(styleEl);
  }
  styleEl.textContent = "@media print { @page { size: A4 landscape; margin: 8mm; } }";
  document.body.classList.add("printing-handover");
  hniRequestPrint();
}

export function exportHandoverExcel() {
  const dayNum = activeHandoverDay;
  const { rows, endShiftRow, totalBM, totalDV, managerName, shiftLabel, receipt } = buildHandoverRowsData(dayNum);
  const dateTag = `${currentYear}-${String(currentMonth).padStart(2, "0")}-${String(dayNum).padStart(2, "0")}`;

  let dataRowsXml = rows.map(r => `
    <Row ss:Height="24">
      ${xmlCell(r.dateStr, "String", "C")}
      ${xmlCell(r.timeStr, "String", "C")}
      ${xmlCell(r.giver || "", "String", "C")}
      ${xmlCell(r.receiver || "", "String", "C")}
      ${xmlCell(r.bm, "Number", "N")}
      ${xmlCell(r.dv, "Number", "N")}
      ${xmlCell(r.note, "String", "L")}
    </Row>
  `).join("") + (endShiftRow ? `
    <Row ss:Height="24">
      ${xmlCell(endShiftRow.dateStr, "String", "C")}
      ${xmlCell(endShiftRow.timeStr, "String", "C")}
      ${xmlCell(endShiftRow.giver || "", "String", "TotL")}
      ${xmlCell(endShiftRow.receiver || "", "String", "TotL")}
      ${xmlCell(endShiftRow.bm, "Number", "TotN")}
      ${xmlCell(endShiftRow.dv, "Number", "TotN")}
      ${xmlCell(endShiftRow.note, "String", "L")}
    </Row>
  ` : "") + Array.from({ length: 2 }, () => `
    <Row ss:Height="34">
      ${xmlCell("", "String", "C")}${xmlCell("", "String", "C")}${xmlCell("", "String", "C")}${xmlCell("", "String", "C")}${xmlCell("", "String", "N")}${xmlCell("", "String", "N")}${xmlCell("", "String", "L")}
    </Row>
  `).join(""); // 2 dòng ghi tay (giống bản in)

  const xml = `<?xml version="1.0" encoding="UTF-8"?>
<?mso-application progid="Excel.Sheet"?>
<Workbook xmlns="urn:schemas-microsoft-com:office:spreadsheet" xmlns:ss="urn:schemas-microsoft-com:office:spreadsheet">
 <Styles>
  <Style ss:ID="Title"><Font ss:FontName="Times New Roman" ss:Size="14" ss:Bold="1"/><Alignment ss:Horizontal="Center"/></Style>
  <Style ss:ID="Sub"><Font ss:FontName="Times New Roman" ss:Size="11" ss:Italic="1"/><Alignment ss:Horizontal="Center"/></Style>
  <Style ss:ID="Top"><Font ss:FontName="Times New Roman" ss:Size="11" ss:Bold="1"/></Style>
  <Style ss:ID="TH"><Font ss:FontName="Times New Roman" ss:Size="11" ss:Bold="1"/><Alignment ss:Horizontal="Center" ss:Vertical="Center" ss:WrapText="1"/><Borders><Border ss:Position="Top" ss:LineStyle="Continuous" ss:Weight="1"/><Border ss:Position="Bottom" ss:LineStyle="Continuous" ss:Weight="1"/><Border ss:Position="Left" ss:LineStyle="Continuous" ss:Weight="1"/><Border ss:Position="Right" ss:LineStyle="Continuous" ss:Weight="1"/></Borders></Style>
  <Style ss:ID="THSub"><Font ss:FontName="Times New Roman" ss:Size="10" ss:Italic="1"/><Alignment ss:Horizontal="Center" ss:Vertical="Center"/><Borders><Border ss:Position="Top" ss:LineStyle="Continuous" ss:Weight="1"/><Border ss:Position="Bottom" ss:LineStyle="Continuous" ss:Weight="1"/><Border ss:Position="Left" ss:LineStyle="Continuous" ss:Weight="1"/><Border ss:Position="Right" ss:LineStyle="Continuous" ss:Weight="1"/></Borders></Style>
  <Style ss:ID="C"><Font ss:FontName="Times New Roman" ss:Size="11"/><Alignment ss:Horizontal="Center" ss:Vertical="Center"/><Borders><Border ss:Position="Top" ss:LineStyle="Continuous" ss:Weight="1"/><Border ss:Position="Bottom" ss:LineStyle="Continuous" ss:Weight="1"/><Border ss:Position="Left" ss:LineStyle="Continuous" ss:Weight="1"/><Border ss:Position="Right" ss:LineStyle="Continuous" ss:Weight="1"/></Borders></Style>
  <Style ss:ID="L"><Font ss:FontName="Times New Roman" ss:Size="11"/><Alignment ss:Horizontal="Left" ss:Vertical="Center" ss:WrapText="1"/><Borders><Border ss:Position="Top" ss:LineStyle="Continuous" ss:Weight="1"/><Border ss:Position="Bottom" ss:LineStyle="Continuous" ss:Weight="1"/><Border ss:Position="Left" ss:LineStyle="Continuous" ss:Weight="1"/><Border ss:Position="Right" ss:LineStyle="Continuous" ss:Weight="1"/></Borders></Style>
  <Style ss:ID="N"><Font ss:FontName="Times New Roman" ss:Size="11"/><NumberFormat ss:Format="#,##0"/><Alignment ss:Horizontal="Right" ss:Vertical="Center"/><Borders><Border ss:Position="Top" ss:LineStyle="Continuous" ss:Weight="1"/><Border ss:Position="Bottom" ss:LineStyle="Continuous" ss:Weight="1"/><Border ss:Position="Left" ss:LineStyle="Continuous" ss:Weight="1"/><Border ss:Position="Right" ss:LineStyle="Continuous" ss:Weight="1"/></Borders></Style>
  <Style ss:ID="TotL"><Font ss:FontName="Times New Roman" ss:Size="11" ss:Bold="1"/><Alignment ss:Horizontal="Center" ss:Vertical="Center"/><Borders><Border ss:Position="Top" ss:LineStyle="Continuous" ss:Weight="1"/><Border ss:Position="Bottom" ss:LineStyle="Continuous" ss:Weight="1"/><Border ss:Position="Left" ss:LineStyle="Continuous" ss:Weight="1"/><Border ss:Position="Right" ss:LineStyle="Continuous" ss:Weight="1"/></Borders></Style>
  <Style ss:ID="TotN"><Font ss:FontName="Times New Roman" ss:Size="11" ss:Bold="1"/><NumberFormat ss:Format="#,##0"/><Alignment ss:Horizontal="Right" ss:Vertical="Center"/><Borders><Border ss:Position="Top" ss:LineStyle="Continuous" ss:Weight="1"/><Border ss:Position="Bottom" ss:LineStyle="Continuous" ss:Weight="1"/><Border ss:Position="Left" ss:LineStyle="Continuous" ss:Weight="1"/><Border ss:Position="Right" ss:LineStyle="Continuous" ss:Weight="1"/></Borders></Style>
  <Style ss:ID="Sign"><Font ss:FontName="Times New Roman" ss:Size="11" ss:Bold="1"/><Alignment ss:Horizontal="Center"/></Style>
  <Style ss:ID="SignSub"><Font ss:FontName="Times New Roman" ss:Size="10" ss:Italic="1"/><Alignment ss:Horizontal="Center"/></Style>
 </Styles>
 <Worksheet ss:Name="Ban_Giao_Ca">
  <Table>
   <Column ss:Width="85"/>
   <Column ss:Width="55"/>
   <Column ss:Width="170"/>
   <Column ss:Width="170"/>
   <Column ss:Width="105"/>
   <Column ss:Width="105"/>
   <Column ss:Width="140"/>
   <Row><Cell ss:StyleID="Top"><Data ss:Type="String">TRUNG TÂM KINH DOANH THIẾT BỊ SỐ VIETTEL</Data></Cell></Row>
   <Row><Cell ss:StyleID="Top"><Data ss:Type="String">SIÊU THỊ: HNI23</Data></Cell></Row>
   <Row><Cell ss:MergeAcross="6" ss:StyleID="Title"><Data ss:Type="String">SỔ BÀN GIAO TIỀN MẶT</Data></Cell></Row>
   <Row><Cell ss:MergeAcross="6" ss:StyleID="Sub"><Data ss:Type="String">Ngày ${String(dayNum).padStart(2, "0")} Tháng ${String(currentMonth).padStart(2, "0")} Năm ${currentYear}${escXml(shiftLabel)}</Data></Cell></Row>
   <Row></Row>
   <Row ss:Height="24">
    <Cell ss:MergeDown="1" ss:StyleID="TH"><Data ss:Type="String">Ngày tháng</Data></Cell>
    <Cell ss:MergeDown="1" ss:StyleID="TH"><Data ss:Type="String">Giờ</Data></Cell>
    <Cell ss:StyleID="TH"><Data ss:Type="String">Bên giao</Data></Cell>
    <Cell ss:StyleID="TH"><Data ss:Type="String">Bên nhận</Data></Cell>
    <Cell ss:MergeAcross="1" ss:StyleID="TH"><Data ss:Type="String">Số tiền mặt kiểm kê và bàn giao</Data></Cell>
    <Cell ss:MergeDown="1" ss:StyleID="TH"><Data ss:Type="String">Ghi chú</Data></Cell>
   </Row>
   <Row ss:Height="20">
    <Cell ss:Index="3" ss:StyleID="THSub"><Data ss:Type="String">Ký, ghi rõ họ tên</Data></Cell>
    <Cell ss:StyleID="THSub"><Data ss:Type="String">Ký, ghi rõ họ tên</Data></Cell>
    <Cell ss:StyleID="TH"><Data ss:Type="String">Bán máy</Data></Cell>
    <Cell ss:StyleID="TH"><Data ss:Type="String">Dịch vụ</Data></Cell>
   </Row>
   ${dataRowsXml}
   <Row ss:Height="24">
    <Cell ss:MergeAcross="3" ss:StyleID="TotL"><Data ss:Type="String">Tổng</Data></Cell>
    ${xmlCell(totalBM, "Number", "TotN")}
    ${xmlCell(totalDV, "Number", "TotN")}
    <Cell ss:StyleID="TotL"><Data ss:Type="String"></Data></Cell>
   </Row>
   <Row></Row>
   <Row>
    <Cell ss:MergeAcross="2" ss:StyleID="Sign"><Data ss:Type="String">Kế toán</Data></Cell>
    <Cell ss:Index="6" ss:MergeAcross="1" ss:StyleID="Sign"><Data ss:Type="String">Quản lý</Data></Cell>
   </Row>
   <Row>
    <Cell ss:MergeAcross="2" ss:StyleID="SignSub"><Data ss:Type="String">(Ký ghi rõ họ tên)</Data></Cell>
    <Cell ss:Index="6" ss:MergeAcross="1" ss:StyleID="SignSub"><Data ss:Type="String">(Ký ghi rõ họ tên)</Data></Cell>
   </Row>
   <Row>${receipt ? `<Cell ss:Index="6" ss:MergeAcross="1" ss:StyleID="SignSub"><Data ss:Type="String">Đã nhận đủ tiền lúc ${escXml(receipt.time)} ngày ${String(dayNum).padStart(2, "0")}/${String(currentMonth).padStart(2, "0")}/${currentYear}</Data></Cell>` : ""}</Row>
   <Row></Row>
   <Row>
    <Cell ss:MergeAcross="2" ss:StyleID="Sign"><Data ss:Type="String">${escXml(managerName)}</Data></Cell>
    <Cell ss:Index="6" ss:MergeAcross="1" ss:StyleID="Sign"><Data ss:Type="String">${escXml(managerName)}</Data></Cell>
   </Row>
  </Table>
 </Worksheet>
</Workbook>`;

  const shiftTag = activeHandoverShiftMode === "ca1" ? "Ca1" : (activeHandoverShiftMode === "ca2" ? "Ca2" : "CuoiNgay");
  const fileName = `So_Ban_Giao_${shiftTag}_HNI23_${dateTag}.xls`;
  const content = "\uFEFF" + xml;
  if (syncedDirHandle) {
    writeTextToSyncedFolder(fileName, content)
      .then(() => uiAlert(`Đã xuất file Biên bản bàn giao ca vào thư mục [${syncedDirHandle.name}]:\n${fileName}`))
      .catch(() => downloadBlobFile(content, fileName, "application/vnd.ms-excel;charset=utf-8"));
  } else {
    downloadBlobFile(content, fileName, "application/vnd.ms-excel;charset=utf-8");
  }
}
