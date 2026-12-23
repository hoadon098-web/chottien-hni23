// V22.1: tách từ 07-clear-data.js để các module không còn vòng phụ thuộc (bỏ cổng core/ports.js).
// Gồm: clearSingleStaffInDayObj, getDefaultDayNumForClearModal, closeClearDataModal
import { getCloudNowMs } from "../cloud-sync/01-cloud-config-core.js";
import { BM_ROWS, DV_ROWS } from "../pure/app-constants.js";
import { parseStrictIntIndex } from "../pure/day-staff.js";
import { vnClockDay } from "../pure/format-vn.js";
import { currentMonth, currentTab, currentYear } from "../state/core.js";
import { mustEl } from "../core/dom.js";

// ==================== XÓA DỮ LIỆU 1 NGÀY / 1 NHÂN VIÊN (CHỈ QUẢN LÝ) ====================

/** @param {HniDay} dayObj @param {number} sIdx */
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

/** @param {number} [optDay] */
export function getDefaultDayNumForClearModal(optDay) {
  const maxD = new Date(Date.UTC(currentYear, currentMonth, 0)).getUTCDate();
  if (typeof optDay === "number" && optDay >= 1 && optDay <= maxD) return optDay;
  if (currentTab && currentTab.startsWith("day-")) {
    const parsed = Number(currentTab.replace("day-", ""));
    if (parsed >= 1 && parsed <= maxD) return parsed;
  }
  return Math.max(1, Math.min(maxD, vnClockDay(getCloudNowMs())));
}

export function closeClearDataModal() {
  mustEl("clearDataModal").classList.remove("open");
}
