// Xóa dữ liệu 1 ngày hoặc 1 Nhân viên (hộp thoại, xem trước, thực hiện).
import { getCloudNowMs, markDayForceOverwriteForCloud } from "../cloud-sync/01-cloud-config-core.js";
import { requireStaffPwForCloud } from "../cloud-sync/15-cloud-modal-ui.js";
import { clearCloudStaffSlotOverlay } from "../cloud-sync/06-remote-apply-p2.js";
import { getMonthKey } from "../core/01-core-dialogs-state.js";
import { saveDB } from "../core/01-core-dialogs-state-p2.js";
import { calcDay, ensureMonth, getDayMeta } from "../core/02-month-day-calc.js";
import { isDayLocked } from "./04-data-mutations-p2.js";
import { invalidateMergeSplitIfInRange } from "./08-debt-split-month-cfg.js";
import { getStaffFullDisplayName } from "../print-export-storage/00-export-core-helpers.js";
import { escXml, showQuickToast } from "../core/ui-toast.js";
import { flushActiveInputBeforeAction, hasSingleDayMeaningfulData } from "../print-export-storage/07-folder-sync-portable.js";
import { BM_ROWS, DV_ROWS, UNSAFE_OBJ_KEYS } from "../pure/app-constants.js";
import { createEmptyDay, hasOwn, safeDayForMeaningfulCheck } from "../pure/data-sanitize.js";
import { getDayStaffName, getEffectiveStaffForDay, parseStrictIntIndex } from "../pure/day-staff.js";
import { fmt, vnClockDay } from "../pure/format-vn.js";
import { normalizeStr } from "../pure/report-text.js";
import { hasStaffDayData, renderApp, renderTabs } from "../render-views/02-render-views.js";
import { currentMonth, currentTab, currentYear } from "../state/core.js";
import { activeClearDataTab, setActiveClearDataTab } from "../state/data-mutations.js";
import { pushUndoState } from "../undo-auth-admin/01-undo-redo.js";
import { auditLog } from "../undo-auth-admin/04-late-submits-audit-backup.js";
import { addDayActivityLog, blockIfStaffCloudAccount } from "../undo-auth-admin/07-act-as-staff.js";
import { setHtml } from "../core/safe-html.js";
import { uiAlert, uiConfirm } from "../core/ui-dialogs.js";
import { swallow } from "../core/diag.js";

// ==================== XÓA DỮ LIỆU 1 NGÀY / 1 NHÂN VIÊN (CHỈ QUẢN LÝ) ====================

export function clearSingleStaffInDayObj(dayObj, sIdx) {
  const sN = parseStrictIntIndex(sIdx);
  if (!dayObj || typeof dayObj !== "object" || Array.isArray(dayObj) || !Number.isInteger(sN) || sN < 0 || sN > 8) return false;
  [...BM_ROWS, ...DV_ROWS].forEach(r => {
    if (dayObj.vals && Array.isArray(dayObj.vals[r.key])) {
      dayObj.vals[r.key][sN] = 0;
    }
    if (dayObj.calcLog && typeof dayObj.calcLog === "object") {
      delete dayObj.calcLog[`${r.key}-${sN}`];
    }
  });
  if (Array.isArray(dayObj.staffDenoms)) {
    dayObj.staffDenoms[sN] = Array(9).fill(0);
  }
  if (!Array.isArray(dayObj.staffNotes) || dayObj.staffNotes.length !== 9) {
    dayObj.staffNotes = Array(9).fill("");
  }
  dayObj.staffNotes[sN] = "";
  if (Array.isArray(dayObj.staffShifts) && dayObj.staffShifts.length === 9) {
    dayObj.staffShifts[sN] = "ca2";
  }
  if (Array.isArray(dayObj.cardItems)) {
    dayObj.cardItems = dayObj.cardItems.filter(it => !it || it.staffIdx !== sN);
  }
  if (Array.isArray(dayObj.bccsCcqItems)) {
    dayObj.bccsCcqItems.forEach(it => {
      if (it && it.status === "applied" && it.assignedStaffIdx === sN) {
        it.assignedStaffIdx = -1;
        it.status = "pending";
        it.applied = false;
      }
    });
  }
  if (dayObj.dayStaffOverrides && typeof dayObj.dayStaffOverrides === "object") {
    delete dayObj.dayStaffOverrides[String(sN)];
  }
  if (Array.isArray(dayObj.staffConfirms) && dayObj.staffConfirms.length === 9) {
    dayObj.staffConfirms[sN] = null;
  }
  if (Array.isArray(dayObj.ckClaims) && dayObj.ckClaims.length === 9) {
    dayObj.ckClaims[sN] = [];
  }
  if (Array.isArray(dayObj.cardClaims) && dayObj.cardClaims.length === 9) {
    dayObj.cardClaims[sN] = [];
    dayObj.cardClaims = dayObj.cardClaims.map(arr => (Array.isArray(arr) ? arr.filter(c => c && Number(c.from) !== sN) : []));
  }
  dayObj.splitBM = null;
  dayObj.splitDV = null;
  return true;
}

export function doesStaffHaveAnyDayDataFull(dayNum, sIdx) {
  const dayN = parseStrictIntIndex(dayNum), sN = parseStrictIntIndex(sIdx);
  if (!Number.isInteger(dayN) || dayN < 1 || dayN > 31 || !Number.isInteger(sN) || sN < 0 || sN > 8) return false;
  const m = ensureMonth();
  const d = (m && m.days && hasOwn(m.days, String(dayN))) ? m.days[dayN] : null;
  if (!d) return false;
  if (hasStaffDayData(dayN, sN)) return true;
  if (Array.isArray(d.bccsCcqItems) && d.bccsCcqItems.some(it => it && it.status === "applied" && it.assignedStaffIdx === sN)) {
    return true;
  }
  if (d.calcLog && typeof d.calcLog === "object" && !Array.isArray(d.calcLog)) {
    const suf = `-${sN}`;
    if (Object.keys(d.calcLog).some(k => !UNSAFE_OBJ_KEYS.has(k) && hasOwn(d.calcLog, k) && k.endsWith(suf) && Array.isArray(d.calcLog[k]) && d.calcLog[k].length > 0)) {
      return true;
    }
  }
  return false;
}

export function getDefaultDayNumForClearModal(optDay) {
  const maxD = new Date(Date.UTC(currentYear, currentMonth, 0)).getUTCDate();
  if (typeof optDay === "number" && optDay >= 1 && optDay <= maxD) return optDay;
  if (currentTab && currentTab.startsWith("day-")) {
    const parsed = Number(currentTab.replace("day-", ""));
    if (parsed >= 1 && parsed <= maxD) return parsed;
  }
  return Math.max(1, Math.min(maxD, vnClockDay(getCloudNowMs())));
}

export function populateClearDataDropdowns(selectedDay, selectedStaffIdx) {
  const m = ensureMonth();
  const maxD = new Date(currentYear, currentMonth, 0).getDate();
  const dayVal = Math.max(1, Math.min(maxD, Number(selectedDay) || 1));

  const dayOptsHtml = Array.from({ length: maxD }, (_, i) => {
    const dNum = i + 1;
    const meta = getDayMeta(dNum);
    const dObj = m.days[dNum];
    const lockedTag = dObj && dObj.locked ? " 🔒 Đã khóa" : "";
    const hasTag = hasSingleDayMeaningfulData(safeDayForMeaningfulCheck(dObj)) ? " • Có DL" : " • Trống";
    return `<option value="${dNum}" ${dNum === dayVal ? "selected" : ""}>Ngày ${String(dNum).padStart(2, "0")}/${String(currentMonth).padStart(2, "0")} (${meta.dowText})${lockedTag}${hasTag}</option>`;
  }).join("");

  const sDaySel = document.getElementById("clearStaffDaySel");
  const wDaySel = document.getElementById("clearWholeDaySel");
  if (sDaySel) setHtml(sDaySel, dayOptsHtml);
  if (wDaySel) setHtml(wDaySel, dayOptsHtml);

  populateClearStaffOptions(dayVal, selectedStaffIdx);
}

export function populateClearStaffOptions(dayNum, keepStaffIdx) {
  const m = ensureMonth();
  const scope = document.getElementById("clearStaffScopeSel")?.value || "day";
  const stSel = document.getElementById("clearStaffSel");
  if (!stSel) return;
  const maxD = new Date(currentYear, currentMonth, 0).getDate();
  let curVal = (typeof keepStaffIdx === "number" && keepStaffIdx >= 0 && keepStaffIdx <= 8)
    ? keepStaffIdx
    : Number(stSel.value);
  if (isNaN(curVal) || curVal < 0 || curVal > 8) curVal = -1;

  let firstWithData = -1;
  const opts = m.staff.map((baseSt, idx) => {
    const st = (scope === "day") ? getEffectiveStaffForDay(m, dayNum, idx) : baseSt;
    const full = getStaffFullDisplayName(st, idx);
    const tempMark = (scope === "day" && st.isDayTemp) ? ` [tạm N${dayNum}]` : "";
    const namePart = (full && normalizeStr(full) !== normalizeStr(st.name)) ? `${st.name}${tempMark} (${full})` : `${st.name}${tempMark}`;
    let statusTxt = "";
    let hasAny = false;
    if (scope === "month") {
      let cntDays = 0;
      for (let d = 1; d <= maxD; d++) {
        if (doesStaffHaveAnyDayDataFull(d, idx)) cntDays++;
      }
      hasAny = cntDays > 0;
      statusTxt = hasAny ? ` • ${cntDays} ngày có DL` : " • Trống";
    } else {
      hasAny = doesStaffHaveAnyDayDataFull(dayNum, idx);
      statusTxt = hasAny ? " • Có dữ liệu" : " • Trống";
    }
    if (hasAny && firstWithData < 0) firstWithData = idx;
    return { idx, label: `#${idx + 1} ${namePart}${statusTxt}` };
  });

  if (curVal < 0) curVal = firstWithData >= 0 ? firstWithData : 0;
  setHtml(stSel, opts.map(o => `<option value="${o.idx}" ${o.idx === curVal ? "selected" : ""}>${escXml(o.label)}</option>`).join(""));
}

export function openClearDataModal(mode, optDay, optStaffIdx) {
  if (blockIfStaffCloudAccount("Xóa dữ liệu ngày / nhân viên")) return;
  flushActiveInputBeforeAction();
  const dayNum = getDefaultDayNumForClearModal(optDay);
  const scopeSel = document.getElementById("clearStaffScopeSel");
  if (scopeSel) scopeSel.value = "day";
  const staffDayWrap = document.getElementById("clearStaffDayWrap");
  if (staffDayWrap) staffDayWrap.style.display = "block";
  populateClearDataDropdowns(dayNum, typeof optStaffIdx === "number" ? optStaffIdx : -1);
  switchClearDataTab(mode === "day" ? "day" : "staff");
  document.getElementById("clearDataModal").classList.add("open");
}

export function closeClearDataModal() {
  document.getElementById("clearDataModal").classList.remove("open");
}

export function switchClearDataTab(tab) {
  setActiveClearDataTab((tab === "day") ? "day" : "staff");
  const bStaff = document.getElementById("btnClearTabStaff");
  const bDay = document.getElementById("btnClearTabDay");
  const pStaff = document.getElementById("clearTabStaffPanel");
  const pDay = document.getElementById("clearTabDayPanel");
  if (bStaff) bStaff.classList.toggle("active", activeClearDataTab === "staff");
  if (bDay) bDay.classList.toggle("active", activeClearDataTab === "day");
  if (pStaff) pStaff.style.display = activeClearDataTab === "staff" ? "block" : "none";
  if (pDay) pDay.style.display = activeClearDataTab === "day" ? "block" : "none";
  renderClearDataPreview();
}

export function onClearStaffScopeChange() {
  const scope = document.getElementById("clearStaffScopeSel")?.value || "day";
  const wrap = document.getElementById("clearStaffDayWrap");
  if (wrap) wrap.style.display = (scope === "day") ? "block" : "none";
  const dayNum = Number(document.getElementById("clearStaffDaySel")?.value) || 1;
  const curStaff = Number(document.getElementById("clearStaffSel")?.value);
  populateClearStaffOptions(dayNum, isNaN(curStaff) ? -1 : curStaff);
  renderClearDataPreview();
}

export function onClearStaffDayChange() {
  const dayNum = Number(document.getElementById("clearStaffDaySel")?.value) || 1;
  const curStaff = Number(document.getElementById("clearStaffSel")?.value);
  populateClearStaffOptions(dayNum, isNaN(curStaff) ? -1 : curStaff);
  renderClearDataPreview();
}

export function renderClearDataPreview() {
  const m = ensureMonth();
  const box = document.getElementById("clearDataPreviewBox");
  const btn = document.getElementById("btnConfirmClearData");
  if (!box || !btn) return;
  const maxD = new Date(currentYear, currentMonth, 0).getDate();

  if (activeClearDataTab === "staff") {
    const sIdxRaw = parseStrictIntIndex(document.getElementById("clearStaffSel")?.value);
    const sIdx = (Number.isInteger(sIdxRaw) && sIdxRaw >= 0 && sIdxRaw <= 8) ? sIdxRaw : 0;
    const scope = document.getElementById("clearStaffScopeSel")?.value || "day";
    const rawStaffDay = parseStrictIntIndex(document.getElementById("clearStaffDaySel")?.value);
    const curDayClear = (scope === "day") ? Math.max(1, Math.min(maxD, Number.isInteger(rawStaffDay) ? rawStaffDay : 1)) : 0;
    const st = (scope === "day") ? getEffectiveStaffForDay(m, curDayClear, sIdx) : (m.staff[sIdx] || { name: "NV" + (sIdx + 1) });
    const stName = st.name || ("NV" + (sIdx + 1));

    if (scope === "day") {
      const dayNum = curDayClear;
      const d = (m && m.days && hasOwn(m.days, String(dayNum))) ? m.days[dayNum] : null;
      const c = calcDay(dayNum);
      if (d && d.locked) {
        box.className = "clear-preview-box is-locked";
        setHtml(box, `🔒 <strong>Ngày ${String(dayNum).padStart(2, "0")}/${String(currentMonth).padStart(2, "0")} đang khóa sổ!</strong> Hãy mở khóa ngày này trước khi xóa dữ liệu của <strong>${escXml(stName)}</strong>.`);
        btn.disabled = true;
        btn.textContent = "🔒 Ngày đang khóa sổ";
        return;
      }
      if (!doesStaffHaveAnyDayDataFull(dayNum, sIdx)) {
        box.className = "clear-preview-box is-empty";
        setHtml(box, `ℹ️ Nhân viên <strong>${escXml(stName)}</strong> hiện <strong>không có dữ liệu</strong> trong Ngày ${String(dayNum).padStart(2, "0")}/${String(currentMonth).padStart(2, "0")}.`);
        btn.disabled = true;
        btn.textContent = "Không có dữ liệu để xóa";
        return;
      }
      const erpVal = Math.round(Number(d.vals?.erp?.[sIdx]) || 0);
      const cardCnt = (d.cardItems || []).filter(it => it && it.staffIdx === sIdx).length;
      const ccqCnt = (d.bccsCcqItems || []).filter(it => it && it.status === "applied" && it.assignedStaffIdx === sIdx).length;
      const hasNote = !!(Array.isArray(d.staffNotes) && String(d.staffNotes[sIdx] || "").trim());
      box.className = "clear-preview-box";
      setHtml(box, `
        <div><strong>⚠️ Sẽ xóa toàn bộ dữ liệu của [${escXml(stName)}] trong Ngày ${String(dayNum).padStart(2, "0")}/${String(currentMonth).padStart(2, "0")}/${currentYear}:</strong></div>
        <div class="clear-preview-grid">
          <div>• Doanh số ERP: <strong>${fmt(erpVal)} đ</strong></div>
          <div>• Tiền mặt BM: <strong>${fmt(c.bmCash[sIdx])} đ</strong></div>
          <div>• Tiền mặt DV: <strong>${fmt(c.dvCash[sIdx])} đ</strong></div>
          <div>• Tiền nộp Mục II: <strong>${fmt(c.staffNop[sIdx])} đ</strong></div>
          <div>• Khoản Thẻ/QR: <strong>${cardCnt} khoản</strong></div>
          <div>• Ghi chú riêng NV: <strong>${hasNote ? "Có (sẽ xóa)" : "Không"}</strong></div>
        </div>
        ${ccqCnt > 0 ? `<div style="margin-top:4px;">• Có <strong>${ccqCnt}</strong> khoản CCQ không cấp SIM đã gán cho ${escXml(stName)} → sẽ tự trả về trạng thái <strong>Chưa chọn NV</strong> để gán lại nếu cần.</div>` : ""}
      `);
      btn.disabled = false;
      btn.textContent = `🗑️ Xóa dữ liệu [${stName}] — Ngày ${dayNum}`;
    } else {
      const unlockDays = [];
      const lockedDays = [];
      let totalNopMonth = 0;
      for (let di = 1; di <= maxD; di++) {
        if (!doesStaffHaveAnyDayDataFull(di, sIdx)) continue;
        if (m.days[di] && m.days[di].locked) lockedDays.push(di);
        else {
          unlockDays.push(di);
          totalNopMonth += calcDay(di).staffNop[sIdx];
        }
      }
      if (!unlockDays.length) {
        box.className = lockedDays.length ? "clear-preview-box is-locked" : "clear-preview-box is-empty";
        setHtml(box, lockedDays.length
          ? `🔒 Nhân viên <strong>${escXml(stName)}</strong> chỉ có dữ liệu ở <strong>${lockedDays.length} ngày đã khóa sổ</strong> (Ngày ${lockedDays.join(", ")}). Hãy mở khóa các ngày đó nếu muốn xóa.`
          : `ℹ️ Nhân viên <strong>${escXml(stName)}</strong> hiện <strong>không có dữ liệu</strong> trong Tháng ${String(currentMonth).padStart(2, "0")}/${currentYear}.`);
        btn.disabled = true;
        btn.textContent = lockedDays.length ? "🔒 Các ngày có DL đều đang khóa" : "Không có dữ liệu để xóa";
        return;
      }
      box.className = "clear-preview-box";
      setHtml(box, `
        <div><strong>⚠️ Sẽ xóa dữ liệu của [${escXml(stName)}] trên ${unlockDays.length} ngày chưa khóa trong Tháng ${String(currentMonth).padStart(2, "0")}/${currentYear}:</strong></div>
        <div style="margin-top:5px;">• Các ngày sẽ xóa: <strong>Ngày ${unlockDays.join(", ")}</strong></div>
        <div>• Tổng tiền nộp Mục II sẽ xóa: <strong>${fmt(totalNopMonth)} đ</strong> (cùng toàn bộ cột Bảng I, khoản Thẻ &amp; ghi chú riêng của ${escXml(stName)})</div>
        ${lockedDays.length ? `<div style="margin-top:4px; color:#92400e;">🔒 Tự động giữ nguyên <strong>${lockedDays.length} ngày đã khóa sổ</strong> (Ngày ${lockedDays.join(", ")}).</div>` : ""}
      `);
      btn.disabled = false;
      btn.textContent = `🗑️ Xóa [${stName}] (${unlockDays.length} ngày trong tháng)`;
    }
    return;
  }

  // TAB 2: XÓA TOÀN BỘ 1 NGÀY
  const rawWholeDay = parseStrictIntIndex(document.getElementById("clearWholeDaySel")?.value);
  const dayNum = Math.max(1, Math.min(maxD, Number.isInteger(rawWholeDay) ? rawWholeDay : 1));
  const d = (m && m.days && hasOwn(m.days, String(dayNum))) ? m.days[dayNum] : null;
  const c = calcDay(dayNum);
  if (d && d.locked) {
    box.className = "clear-preview-box is-locked";
    setHtml(box, `🔒 <strong>Ngày ${String(dayNum).padStart(2, "0")}/${String(currentMonth).padStart(2, "0")} đang khóa sổ!</strong> Hãy mở khóa ngày này trước khi xóa dữ liệu.`);
    btn.disabled = true;
    btn.textContent = "🔒 Ngày đang khóa sổ";
    return;
  }
  if (!hasSingleDayMeaningfulData(safeDayForMeaningfulCheck(d))) {
    box.className = "clear-preview-box is-empty";
    setHtml(box, `ℹ️ <strong>Ngày ${String(dayNum).padStart(2, "0")}/${String(currentMonth).padStart(2, "0")}/${currentYear}</strong> hiện đang trống, không có dữ liệu để xóa.`);
    btn.disabled = true;
    btn.textContent = "Ngày đang trống";
    return;
  }
  const cardCnt = Array.isArray(d.cardItems) ? d.cardItems.length : 0;
  const hasCk = !!(d.ckDvReport && typeof d.ckDvReport.total === "number");
  const ccqCnt = Array.isArray(d.bccsCcqItems) ? d.bccsCcqItems.length : 0;
  const stNoteCnt = (Array.isArray(d.staffNotes) ? d.staffNotes : []).filter(t => String(t || "").trim()).length;
  box.className = "clear-preview-box";
  setHtml(box, `
    <div><strong>⚠️ Sẽ xóa TRẮNG toàn bộ dữ liệu Ngày ${String(dayNum).padStart(2, "0")}/${String(currentMonth).padStart(2, "0")}/${currentYear} (${escXml(c.meta.dowText)}):</strong></div>
    <div class="clear-preview-grid">
      <div>• TM Bán máy (ERP): <strong>${fmt(c.tongBM)} đ</strong></div>
      <div>• TM Dịch vụ (DV 098): <strong>${fmt(c.tongDV)} đ</strong></div>
      <div>• Tiền nộp NV (Mục II): <strong>${fmt(c.tongNopNV)} đ</strong></div>
      <div>• Khoản Thẻ/QR: <strong>${cardCnt} khoản</strong></div>
      <div>• Báo cáo CK DV: <strong>${hasCk ? fmt(d.ckDvReport.total) + " đ" : "Chưa nạp"}</strong></div>
      <div>• Ghi chú &amp; CCQ: <strong>${(typeof d.note === "string" && d.note.trim() ? "Ghi chú QL + " : "")}${stNoteCnt} GC NV • ${ccqCnt} CCQ</strong></div>
    </div>
    <div style="margin-top:4px;">Bao gồm cả bảng kê Mục I–V, tiền nộp N-1, công nợ chỉnh tay &amp; chia mệnh giá MB của ngày này.</div>
  `);
  btn.disabled = false;
  btn.textContent = `🗑️ Xóa toàn bộ Ngày ${String(dayNum).padStart(2, "0")}/${String(currentMonth).padStart(2, "0")}`;
}

export function executeClearDataAction() {
  if (blockIfStaffCloudAccount("Xóa dữ liệu ngày / nhân viên")) return;
  // nhật ký Xóa chỉ ghi SAU khi đã xác nhận xóa (trước đây ghi ngay khi bấm, kể cả khi bấm Hủy / ngày đang khóa)
  const m = ensureMonth();
  const startMk = getMonthKey();
  const maxD = new Date(currentYear, currentMonth, 0).getDate();

  if (activeClearDataTab === "staff") {
    const sIdxRaw = parseStrictIntIndex(document.getElementById("clearStaffSel")?.value);
    if (!Number.isInteger(sIdxRaw) || sIdxRaw < 0 || sIdxRaw > 8) return;
    const sIdx = sIdxRaw;
    const scope = document.getElementById("clearStaffScopeSel")?.value || "day";
    const rawStaffDay = parseStrictIntIndex(document.getElementById("clearStaffDaySel")?.value);
    const curDayExec = (scope === "day") ? Math.max(1, Math.min(maxD, Number.isInteger(rawStaffDay) ? rawStaffDay : 1)) : 0;
    const stName = (scope === "day") ? getDayStaffName(m, curDayExec, sIdx) : (m.staff[sIdx]?.name || ("NV" + (sIdx + 1)));

    if (scope === "day") {
      const dayNum = curDayExec;
      if (isDayLocked(dayNum)) {
        uiAlert(`🔒 Ngày ${dayNum} đang khóa sổ — không thể xóa dữ liệu!`);
        return;
      }
      if (!doesStaffHaveAnyDayDataFull(dayNum, sIdx)) return;

      const doClearOneStaffDay = async () => {
        if (blockIfStaffCloudAccount("Xóa dữ liệu ngày / nhân viên")) return;
        if (getMonthKey() !== startMk) return;
        if (!(await uiConfirm(`Xác nhận XÓA toàn bộ dữ liệu (Bảng I, Mệnh giá Mục II, Thẻ/QR & Ghi chú riêng) của [${stName}] trong Ngày ${String(dayNum).padStart(2, "0")}/${String(currentMonth).padStart(2, "0")}/${currentYear}?`))) {
          return;
        }
        if (blockIfStaffCloudAccount("Xóa dữ liệu ngày / nhân viên")) return;
        if (getMonthKey() !== startMk) return;
        const mNow = ensureMonth();
        const mkNow = startMk;
        if (isDayLocked(dayNum) || !mNow.days || !hasOwn(mNow.days, String(dayNum))) { uiAlert(`🔒 Ngày ${dayNum} đang khóa sổ — không thể xóa dữ liệu!`); return; }
        pushUndoState(`Xóa dữ liệu [${stName}] (Ngày ${dayNum})`, null, dayNum);
        clearSingleStaffInDayObj(mNow.days[dayNum], sIdx);
        const mergeInv = invalidateMergeSplitIfInRange(mNow, dayNum);
        if (typeof clearCloudStaffSlotOverlay === "function") clearCloudStaffSlotOverlay(mkNow, dayNum, sIdx);
        addDayActivityLog(dayNum, `🗑️ [Quản lý] Xóa toàn bộ dữ liệu của ${stName} trong Ngày ${dayNum}`);
        try { auditLog("Xóa dữ liệu 1 nhân viên", `${stName} • Ngày ${dayNum}/${currentMonth}/${currentYear}`); } catch (e) { swallow(e, "07-clear-data:382"); }
        // Không gọi markDayForceOverwriteForCloud để gộp 3 chiều theo từng ô — giữ nguyên dữ liệu NV khác đang nhập song song!
        saveDB(mergeInv ? [`${mkNow}/day/${dayNum}`, `${mkNow}/meta`] : `${mkNow}/day/${dayNum}`);
        closeClearDataModal();
        renderTabs();
        renderApp();
        showQuickToast(`🗑️ Đã xóa toàn bộ dữ liệu của [${stName}] trong Ngày ${dayNum} (bấm Ctrl+Z để hoàn tác)`);
      };
      requireStaffPwForCloud(`Xóa dữ liệu của [${stName}] trong Ngày ${dayNum}/${currentMonth}`, doClearOneStaffDay);
      return;
    }

    // Xóa 1 nhân viên trên tất cả các ngày chưa khóa trong tháng
    const targetDays = [];
    for (let di = 1; di <= maxD; di++) {
      if (doesStaffHaveAnyDayDataFull(di, sIdx) && !(m.days && hasOwn(m.days, String(di)) && m.days[di] && m.days[di].locked)) {
        targetDays.push(di);
      }
    }
    if (!targetDays.length) return;

    const doClearOneStaffMonth = async () => {
      if (blockIfStaffCloudAccount("Xóa dữ liệu ngày / nhân viên")) return;
      if (getMonthKey() !== startMk) return;
      if (!(await uiConfirm(`⚠️ Xác nhận XÓA toàn bộ dữ liệu của [${stName}] trên ${targetDays.length} ngày chưa khóa (Ngày ${targetDays.join(", ")}) trong Tháng ${String(currentMonth).padStart(2, "0")}/${currentYear}?`))) {
        return;
      }
      if (blockIfStaffCloudAccount("Xóa dữ liệu ngày / nhân viên")) return;
      if (getMonthKey() !== startMk) return;
      const mNow = ensureMonth();
      const mkNow = startMk;
      const finalDays = targetDays.filter(di => mNow.days && hasOwn(mNow.days, String(di)) && mNow.days[di] && !mNow.days[di].locked);
      if (!finalDays.length) { uiAlert("Các ngày cần xóa đều vừa được khóa sổ!"); return; }
      pushUndoState(`Xóa dữ liệu [${stName}] cả Tháng ${mkNow}`);
      try { auditLog("Xóa dữ liệu 1 nhân viên", `${stName} • ${finalDays.length} ngày (${finalDays.join(", ")}) • tháng ${currentMonth}/${currentYear}`); } catch (e) { swallow(e, "07-clear-data:416"); }
      let mergeInv = false;
      finalDays.forEach(di => {
        clearSingleStaffInDayObj(mNow.days[di], sIdx);
        if (invalidateMergeSplitIfInRange(mNow, di)) mergeInv = true;
        if (typeof clearCloudStaffSlotOverlay === "function") clearCloudStaffSlotOverlay(mkNow, di, sIdx);
        addDayActivityLog(di, `🗑️ [Quản lý] Xóa toàn bộ dữ liệu của ${stName} (Xóa theo tháng)`);
      });
      const dirtyKeys = finalDays.map(di => `${mkNow}/day/${di}`);
      if (mergeInv) dirtyKeys.push(`${mkNow}/meta`);
      saveDB(dirtyKeys);
      closeClearDataModal();
      renderTabs();
      renderApp();
      showQuickToast(`🗑️ Đã xóa dữ liệu của [${stName}] trên ${finalDays.length} ngày trong tháng (bấm Ctrl+Z để hoàn tác)`);
    };
    requireStaffPwForCloud(`Xóa dữ liệu của [${stName}] trên ${targetDays.length} ngày trong Tháng ${currentMonth}/${currentYear}`, doClearOneStaffMonth);
    return;
  }

  // TAB 2: XÓA TOÀN BỘ 1 NGÀY
  const rawWholeDayExec = parseStrictIntIndex(document.getElementById("clearWholeDaySel")?.value);
  const dayNum = Math.max(1, Math.min(maxD, Number.isInteger(rawWholeDayExec) ? rawWholeDayExec : 1));
  if (isDayLocked(dayNum)) {
    uiAlert(`🔒 Ngày ${dayNum} đang khóa sổ — hãy mở khóa ngày này trước khi xóa!`);
    return;
  }
  const dWhole = (m && m.days && hasOwn(m.days, String(dayNum))) ? m.days[dayNum] : null;
  if (!hasSingleDayMeaningfulData(safeDayForMeaningfulCheck(dWhole))) return;

  const doClearWholeDay = async () => {
    if (blockIfStaffCloudAccount("Xóa dữ liệu ngày / nhân viên")) return;
    if (getMonthKey() !== startMk) return;
    if (!(await uiConfirm(`⚠️ Xác nhận XÓA TRẮNG toàn bộ dữ liệu Ngày ${String(dayNum).padStart(2, "0")}/${String(currentMonth).padStart(2, "0")}/${currentYear}?

Toàn bộ số liệu Bảng I, Mệnh giá 6 NV, Thẻ, CK DV, CCQ, Công nợ chỉnh tay & Ghi chú ngày này sẽ về 0 (có thể bấm Ctrl+Z để hoàn tác).`))) {
      return;
    }
    if (blockIfStaffCloudAccount("Xóa dữ liệu ngày / nhân viên")) return;
    if (getMonthKey() !== startMk) return;
    const mNow = ensureMonth();
    const mkNow = startMk;
    if (isDayLocked(dayNum) || !mNow.days || !hasOwn(mNow.days, String(dayNum))) { uiAlert(`🔒 Ngày ${dayNum} vừa được khóa sổ — không thể xóa dữ liệu!`); return; }
    pushUndoState(`Xóa toàn bộ Ngày ${dayNum}/${currentMonth}`, null, dayNum);
    mNow.days[dayNum] = createEmptyDay();
    const mergeInv = invalidateMergeSplitIfInRange(mNow, dayNum);
    addDayActivityLog(dayNum, `🗑️ [Quản lý] Đã xóa trắng toàn bộ dữ liệu Ngày ${dayNum}`);
    try { auditLog("Xóa toàn bộ 1 ngày", `Ngày ${dayNum}/${currentMonth}/${currentYear}`); } catch (e) { swallow(e, "07-clear-data:463"); }
    markDayForceOverwriteForCloud(mkNow, dayNum);
    saveDB(mergeInv ? [`${mkNow}/day/${dayNum}`, `${mkNow}/meta`] : `${mkNow}/day/${dayNum}`);
    closeClearDataModal();
    renderTabs();
    renderApp();
    showQuickToast(`🗑️ Đã xóa trắng dữ liệu Ngày ${dayNum}/${currentMonth} (bấm Ctrl+Z để hoàn tác)`);
  };
  requireStaffPwForCloud(`Xóa toàn bộ dữ liệu Ngày ${dayNum}/${currentMonth}/${currentYear}`, doClearWholeDay);
}
