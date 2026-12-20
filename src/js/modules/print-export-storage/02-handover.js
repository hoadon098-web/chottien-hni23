import { activeHandoverDay, activeHandoverShiftMode } from "../state/print-export-storage.js";
import { getMonthKey } from "../core/01-core-dialogs-state.js";
import { saveDB } from "../core/01-core-dialogs-state-p2.js";
import { calcDay, ensureMonth } from "../core/02-month-day-calc.js";
import { blockIfStaffCloudAccount } from "../undo-auth-admin/07-act-as-staff.js";
import { isStaffCloudAccount, isStaffSelfEditActiveFor } from "../undo-auth-admin/06-staff-code-unlock.js";
import { getVisibleStaffIndices } from "../render-views/02-render-views.js";
import { getHandoverActiveStaffIndices, getStaffFullDisplayName } from "./00-export-core-helpers.js";
import { escXml, showQuickToast } from "../core/ui-toast.js";
import { currentMonth, currentYear } from "../state/core.js";
import { fmt } from "../pure/format-vn.js";
import { getEffectiveStaffForDay } from "../pure/day-staff.js";
import { isDayLocked } from "../data-mutations/04-data-mutations-p2.js";
import { setHtml } from "../core/safe-html.js";
import { swallow } from "../core/diag.js";

// ==================== BIÊN BẢN BÀN GIAO CA TIỀN MẶT ====================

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
  try { const hs = document.getElementById("handoverPrintSheet"); if (hs) hs.classList.toggle("ho-compact", manyRows); } catch (e) { swallow(e, "02-handover:333"); }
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
