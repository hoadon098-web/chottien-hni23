// Ghi số nhập vào ngày: ô tiền, mệnh giá, ghi chú Nhân viên.
import { emitSignal } from "../core/signals.js";
import { clearCloudStaffSlotOverlay } from "../core/cloud-marks.js";
import { getMonthKey } from "../core/01-core-dialogs-state.js";
import { saveDB } from "../core/01-save-db.js";
import { ensureMonth, isDayLocked } from "../core/02-month-day-calc.js";
import { isRealStaffAccount, isStaffCloudAccount } from "../core/session-role.js";
import { uiConfirm } from "../core/ui-dialogs.js";
import { showQuickToast } from "../core/ui-toast.js";
import { BM_ROWS, DENOMS, DV_ROWS, VALID_ALL_ROW_KEYS_SET } from "../pure/app-constants.js";
import { REPORT_AUTO_KEYS, STAFF_ALWAYS_OPEN_KEYS } from "../pure/app-keys.js";
import { clampDenomQty, clampMoneyInt, cleanTextCap, hasOwn } from "../pure/data-sanitize.js";
import { getDayStaffName, parseStrictIntIndex } from "../pure/day-staff.js";
import { fmt } from "../pure/format-vn.js";
import { findCkItemById } from "../core/report-queries.js";
import { pendingFocusFid, setPendingFocusFid } from "../state/core.js";
import { managerPreviewStaffMode } from "../state/session.js";
import { getStaffEditBlockReason, isEffectiveReportRowsLocked } from "../core/edit-guards.js";
import { blockIfStaffCloudAccount } from "../core/manager-guard.js";
import { addDayActivityLog } from "../core/activity-log.js";
import { focusByFid, safeRenderApp } from "../core/safe-render.js";
import { evalDenomQtyFormula, hasSplitNumbers } from "./05-calc-expression.js";
import { resolveCalcInput } from "./05-money-calc-input.js";
import { invalidateMergeSplitIfInRange } from "../core/merge-split.js";

// V25.0: số NV gõ mà âm (trước đó không âm) hoặc từ 1 tỷ thì hỏi lại trước khi ghi.
/** @param {number} next @param {number} prev */
export function isOddStaffMoney(next, prev) {
  return (next < 0 && prev >= 0) || Math.abs(next) >= 1000000000;
}
/** @param {number} day @param {string} key @param {number} sIdx @param {number | string} val @param {HTMLInputElement} el */
export async function updVal(day, key, sIdx, val, el) {
  const dayN = parseStrictIntIndex(day), sN = parseStrictIntIndex(sIdx);
  if (!Number.isInteger(dayN) || dayN < 1 || dayN > 31 || !Number.isInteger(sN) || sN < 0 || sN > 8) return;
  if (typeof key !== "string" || !VALID_ALL_ROW_KEYS_SET.has(key)) return;
  if (blockIfDayLockedUI(dayN)) return;
  let staffNow = isStaffCloudAccount();
  if (staffNow) {
    const blk = getStaffEditBlockReason(dayN, sN);
    if (blk) {
      setPendingFocusFid(null);
      showQuickToast(blk.msg);
      emitSignal("render");
      return;
    }
  }
  const isRowBlocked = staffNow
    ? !STAFF_ALWAYS_OPEN_KEYS.has(key)
    : (isEffectiveReportRowsLocked() && REPORT_AUTO_KEYS.has(key));
  if (isRowBlocked) {
    setPendingFocusFid(null);
    showQuickToast(staffNow
      ? (key === "ck_dv"
          ? "🛡️ Dòng CK DV: Hãy nạp file sao kê hoặc bấm [☑ Chọn CK của bạn] để tự cộng!"
          : "🛡️ Dòng này đang khóa trên giao diện Nhân viên — hãy nạp file báo cáo hoặc bấm [⬇ Lấy dữ liệu chốt của tôi]!")
      : "🛡️ Dòng số liệu Báo cáo đang khóa — bật công tắc [Dòng BC] sang Mở sửa để sửa tay!");
    emitSignal("render");
    return;
  }
  const m = ensureMonth();
  const targetMk = getMonthKey();
  let d = (m && m.days && hasOwn(m.days, String(dayN))) ? m.days[dayN] : null;
  if (!d || !d.vals || !Array.isArray(d.vals[key])) return;
  const oldVal = clampMoneyInt(d.vals[key][sN]);
  const parsed = el ? resolveCalcInput(el, val, oldVal) : { changed: true, value: clampMoneyInt(val), isFormula: false, exprLabel: "" };
  if (!parsed.changed) {
    setPendingFocusFid(null);
    return;
  }
  if (oldVal === parsed.value) {
    if (el && document.activeElement !== el) el.value = fmt(oldVal);
    consumePendingFocusIfNoRender();
    return;
  }
  const restoreElOnAbort = () => {
    if (!el) return;
    if (el.dataset) {
      el.dataset.raw = String(oldVal);
      el.dataset.prevVal = String(oldVal);
      delete el.dataset.resolvedOnce;
    }
    el.value = fmt(oldVal);
  };
  const rowMeta = [...BM_ROWS, ...DV_ROWS].find(r => r.key === key);
  const stName = getDayStaffName(m, dayN, sN);
  // ô CK DV phải khớp các khoản CK đã xác nhận. Xóa / giảm dưới tổng khoản đã chọn -> bỏ hết khoản đã chọn để chọn lại
  let ckClaimsReset = null;
  if (staffNow && isOddStaffMoney(parsed.value, oldVal)) {
    const lbl = rowMeta ? rowMeta.label : key;
    const ok = await uiConfirm(`Bạn vừa nhập ${fmt(parsed.value)} đ vào dòng ${lbl}.\n\n` +
      `${parsed.value < 0 ? "Đây là số ÂM" : "Số này từ 1 TỶ trở lên"}, thường là do gõ nhầm.\n\nBạn có chắc số này đúng không?`,
      { okLabel: "Đúng, ghi số này", cancelLabel: "Nhập lại" });
    // sau khi chờ bấm, ngày có thể đã khóa / đổi ca / được Cloud thay mới -> kiểm tra lại rồi mới ghi
    const dNow = ok && getMonthKey() === targetMk && isStaffCloudAccount() && !isDayLocked(dayN) && !getStaffEditBlockReason(dayN, sN)
      ? ensureMonth()?.days?.[dayN] : null;
    if (!dNow || !dNow.vals || !Array.isArray(dNow.vals[key]) || clampMoneyInt(dNow.vals[key][sN]) !== oldVal) {
      setPendingFocusFid(null); restoreElOnAbort(); emitSignal("render"); return;
    }
    d = dNow;
  }
  if (key === "ck_dv" && Array.isArray(d.ckClaims) && Array.isArray(d.ckClaims[sN]) && d.ckClaims[sN].length) {
    const myIds = d.ckClaims[sN];
    const claimSum = myIds.reduce((a, id) => { const it = findCkItemById(d, id); return a + (it ? Math.round(Number(it.amount) || 0) : 0); }, 0);
    if (parsed.value < claimSum) {
      const ok = (await uiConfirm(
        `${stName} đang xác nhận ${myIds.length} khoản CK DV, tổng ${fmt(claimSum)} đ.\n\n` +
        `Ô CK DV ${parsed.value ? "nhỏ hơn" : "bị xóa về 0"} nên các khoản đã xác nhận sẽ bị BỎ CHỌN HẾT — cần vào bảng CK DV chọn lại.\n\nTiếp tục?`));
      if (!ok) { setPendingFocusFid(null); restoreElOnAbort(); emitSignal("render"); return; }
      if (getMonthKey() !== targetMk) { setPendingFocusFid(null); restoreElOnAbort(); emitSignal("render"); return; }
      // sau await, Cloud có thể đã thay đổi vai trò / khóa sổ / thay object ngày → đọc lại & kiểm tra lại quyền rồi mới ghi
      staffNow = isStaffCloudAccount();
      if (staffNow && !STAFF_ALWAYS_OPEN_KEYS.has(key)) {
        setPendingFocusFid(null);
        restoreElOnAbort();
        blockIfStaffCloudAccount(key === "ck_dv" ? "Chỉnh sửa tay dòng CK DV" : ("Chỉnh sửa dòng " + (rowMeta ? rowMeta.label : key)));
        emitSignal("render");
        return;
      }
      if (!staffNow && isEffectiveReportRowsLocked() && REPORT_AUTO_KEYS.has(key)) {
        setPendingFocusFid(null);
        restoreElOnAbort();
        showQuickToast("🛡️ Dòng số liệu Báo cáo đang khóa — bật công tắc [Dòng BC] sang Mở sửa để sửa tay!");
        emitSignal("render");
        return;
      }
      const blkNow = isDayLocked(dayN) ? { msg: "🔒 Ngày này vừa được khóa sổ — không ghi thay đổi." } : (staffNow ? getStaffEditBlockReason(dayN, sN) : null);
      if (blkNow) { setPendingFocusFid(null); restoreElOnAbort(); showQuickToast(blkNow.msg); emitSignal("render"); return; }
      const mAfter = ensureMonth();
      d = (mAfter && mAfter.days && hasOwn(mAfter.days, String(dayN))) ? mAfter.days[dayN] : null;
      if (!d || !d.vals || !Array.isArray(d.vals[key])) { setPendingFocusFid(null); restoreElOnAbort(); emitSignal("render"); return; }
      if (!Array.isArray(d.ckClaims) || d.ckClaims.length !== 9) d.ckClaims = Array.from({ length: 9 }, () => /** @type {string[]} */ ([]));
      ckClaimsReset = (Array.isArray(d.ckClaims[sN]) && d.ckClaims[sN].length) ? d.ckClaims[sN].length : 0;
    }
  }
  const mNow = ensureMonth();
  emitSignal("undoPoint", `Nhập ${rowMeta ? rowMeta.label : key} (${stName})`, `v-${dayN}-${key}-${sN}`);
  d.vals[key][sN] = parsed.value;
  if (ckClaimsReset) {
    d.ckClaims[sN] = [];
    addDayActivityLog(dayN, `🏦 ${stName} sửa ô CK DV ${fmt(oldVal)}đ → ${fmt(parsed.value)}đ — bỏ chọn ${ckClaimsReset} khoản CK DV, cần chọn lại`);
    showQuickToast(`⚠️ Đã bỏ chọn ${ckClaimsReset} khoản CK DV của ${stName} — vào bảng CK DV chọn lại`);
  }
  if (staffNow) {
    addDayActivityLog(dayN, `✏️ [NV tự sửa] ${stName} • ${rowMeta ? rowMeta.label : key}: ${fmt(oldVal)}đ → ${fmt(parsed.value)}đ`);
  }
  if (parsed.isFormula && parsed.exprLabel) {
    if (!d.calcLog || typeof d.calcLog !== "object" || Array.isArray(d.calcLog)) d.calcLog = {};
    const logKey = `${key}-${sN}`;
    if (!Array.isArray(d.calcLog[logKey])) d.calcLog[logKey] = [];
    const nowTime = new Date().toLocaleTimeString("vi-VN", { timeZone: "Asia/Ho_Chi_Minh", hour: "2-digit", minute: "2-digit" });
    d.calcLog[logKey].push({ time: nowTime, expr: parsed.exprLabel, result: parsed.value });
    if (d.calcLog[logKey].length > 8) d.calcLog[logKey].shift();
  }
  d.splitBM = null; d.splitDV = null;
  const mergeInv = invalidateMergeSplitIfInRange(mNow, dayN);
  if (!isRealStaffAccount() && !(typeof managerPreviewStaffMode !== "undefined" && managerPreviewStaffMode)) {
    clearCloudStaffSlotOverlay(targetMk, dayN, sN);
  }
  saveDB(mergeInv ? [`${targetMk}/day/${dayN}`, `${targetMk}/meta`] : `${targetMk}/day/${dayN}`); safeRenderApp();
}
// V25.0: ô số tờ gõ sai dạng thì trả lại số cũ (hiện lại ngay cả khi màn hình không vẽ lại).
/** @param {string} fid @param {number} oldQty */
export function restoreDenomQtyInput(fid, oldQty) {
  const inpEl = /** @type {HTMLInputElement | null} */ (document.querySelector(`[data-fid="${fid}"]`));
  if (inpEl) inpEl.value = String(clampDenomQty(oldQty));
  safeRenderApp();
}
/** @param {number | string} val @returns {{ qty: number, warned: boolean, invalid?: boolean }} */
export function parseDenomQtyInput(val) {
  if (typeof val === "number") {
    if (!Number.isFinite(val)) {
      showQuickToast("⚠️ Số tờ không hợp lệ — đã tự đặt về 0!");
      return { qty: 0, warned: true };
    }
    if (val < 0) {
      showQuickToast("⚠️ Số tờ không thể âm — đã tự đặt về 0!");
      return { qty: 0, warned: true };
    }
    const floored = Math.floor(val);
    if (floored > 99999) {
      showQuickToast("⚠️ Số tờ vượt 99.999 — đã tự giới hạn để chống gõ nhầm số tiền/SĐT!");
      return { qty: 99999, warned: true };
    }
    return { qty: floored === 0 ? 0 : floored, warned: false };
  }
  const raw = String(val ?? "").trim().replace(/[−–—]/g, "-");
  if (!raw) return { qty: 0, warned: false };
  if (/^-/.test(raw)) {
    showQuickToast("⚠️ Số tờ không thể âm — đã tự đặt về 0!");
    return { qty: 0, warned: true };
  }
  if (/^[+]?\d+(?:[.,]\d+)?e[+-]?\d+$/i.test(raw)) {
    const num = Number(raw.replace(",", "."));
    if (!Number.isFinite(num) || num > 99999) {
      showQuickToast("⚠️ Số tờ vượt 99.999 — đã tự giới hạn để chống gõ nhầm số tiền/SĐT!");
      return { qty: 99999, warned: true };
    }
    if (num < 0) {
      showQuickToast("⚠️ Số tờ không thể âm — đã tự đặt về 0!");
      return { qty: 0, warned: true };
    }
    const q = Math.floor(num);
    return { qty: q === 0 ? 0 : q, warned: false };
  }
  let rawCnt = 0;
  // V25.0: "12+5" = 17 tờ. Trước đây các chữ số bị dính thành 125.
  if (/\d\s*[+\-*xX×]/.test(raw) || hasSplitNumbers(raw) || /^\d+[.,]\d+[.,]?\d*$/.test(raw)) {
    const v = evalDenomQtyFormula(raw);
    if (v === null) {
      const whole = parseInt(raw, 10) || 0;
      showQuickToast("⚠️ Số tờ phải là số nguyên (VD: 17 hoặc 12+5), đã giữ lại số cũ");
      return { qty: Math.min(99999, whole), warned: false, invalid: true };
    }
    rawCnt = v;
  } else if (/^\+?\d{1,3}(?:[.,]\d{3})+$/.test(raw)) {
    rawCnt = parseInt(raw.replace(/[^\d]/g, ""), 10) || 0;
  } else {
    const decMatch = raw.match(/^\+?(\d+)[.,]\d+$/);
    const digits = decMatch ? decMatch[1] : raw.replace(/[^\d]/g, "");
    rawCnt = parseInt(digits, 10) || 0;
  }
  if (!Number.isFinite(rawCnt) || rawCnt > 99999) {
    showQuickToast("⚠️ Số tờ vượt 99.999 — đã tự giới hạn để chống gõ nhầm số tiền/SĐT!");
    return { qty: 99999, warned: true };
  }
  const q = Math.max(0, rawCnt);
  return { qty: q === 0 ? 0 : q, warned: false };
}
/** @param {number} day @param {number} sIdx @param {number} dIdx @param {number | string} val */
export function updStaffDenom(day, sIdx, dIdx, val) {
  const dayN = parseStrictIntIndex(day), sN = parseStrictIntIndex(sIdx), dN = parseStrictIntIndex(dIdx);
  if (!Number.isInteger(dayN) || dayN < 1 || dayN > 31 || !Number.isInteger(sN) || sN < 0 || sN > 8 || !Number.isInteger(dN) || dN < 0 || dN > 8) return;
  if (blockIfDayLockedUI(dayN)) return;
  if (isStaffCloudAccount()) {
    const blk = getStaffEditBlockReason(dayN, sN);
    if (blk) {
      setPendingFocusFid(null);
      showQuickToast(blk.msg);
      emitSignal("render");
      return;
    }
  }
  const m = ensureMonth();
  const dRec = (m && m.days && hasOwn(m.days, String(dayN))) ? m.days[dayN] : null;
  if (!dRec || !Array.isArray(dRec.staffDenoms) || !Array.isArray(dRec.staffDenoms[sN])) return;
  const parsed = parseDenomQtyInput(val);
  const newCnt = clampDenomQty(parsed.qty);
  const prevRaw = dRec.staffDenoms[sN][dN];
  if (parsed.invalid) { restoreDenomQtyInput(`sd-${dayN}-${sN}-${dN}`, prevRaw); return; }
  if (Number.isInteger(prevRaw) && prevRaw === newCnt) {
    if (parsed.warned) safeRenderApp();
    else {
      if (typeof document !== "undefined" && document.querySelector) {
        const inpEl = document.querySelector(`[data-fid="sd-${dayN}-${sN}-${dN}"]`);
        if (inpEl && inpEl.value !== String(newCnt)) inpEl.value = String(newCnt);
      }
      consumePendingFocusIfNoRender();
    }
    return;
  }
  const stName = getDayStaffName(m, dayN, sN);
  emitSignal("undoPoint", `Nhập tờ ${fmt(DENOMS[dN])}đ (${stName})`, `sd-${dayN}-${sN}-${dN}`);
  dRec.staffDenoms[sN][dN] = newCnt;
  dRec.splitBM = null; dRec.splitDV = null;
  const mergeInv = invalidateMergeSplitIfInRange(m, dayN);
  if (!isRealStaffAccount() && !(typeof managerPreviewStaffMode !== "undefined" && managerPreviewStaffMode)) {
    clearCloudStaffSlotOverlay(getMonthKey(), dayN, sN);
  }
  const mk = getMonthKey();
  saveDB(mergeInv ? [`${mk}/day/${dayN}`, `${mk}/meta`] : `${mk}/day/${dayN}`); safeRenderApp();
}
/** @param {number} day @param {number} sIdx @param {number | string} val */
export function updStaffNote(day, sIdx, val) {
  const dayN = parseStrictIntIndex(day), sN = parseStrictIntIndex(sIdx);
  if (!Number.isInteger(dayN) || dayN < 1 || dayN > 31 || !Number.isInteger(sN) || sN < 0 || sN > 8) return;
  if (blockIfDayLockedUI(dayN)) return;
  if (isStaffCloudAccount()) {
    const blk = getStaffEditBlockReason(dayN, sN);
    if (blk) {
      setPendingFocusFid(null);
      showQuickToast(blk.msg);
      emitSignal("render");
      return;
    }
  }
  const m = ensureMonth();
  const d = (m && m.days && hasOwn(m.days, String(dayN))) ? m.days[dayN] : null;
  if (!d) return;
  if ((typeof val === "object" && val !== null) || typeof val === "function" || typeof val === "symbol") return;
  if (!Array.isArray(d.staffNotes) || d.staffNotes.length !== 9) d.staffNotes = Array(9).fill("");
  let rawStr = "";
  try { rawStr = typeof val === "string" ? val : String(val ?? ""); } catch { rawStr = ""; }
  const nextVal = cleanTextCap(rawStr, 1500);
  if (d.staffNotes[sN] === nextVal) return;
  const stName = getDayStaffName(m, dayN, sN);
  emitSignal("undoPoint", `Ghi chú riêng (${stName})`, `stnote-${dayN}-${sN}`, dayN);
  d.staffNotes[sN] = nextVal;
  const snippet = nextVal.trim().replace(/\s+/g, " ").slice(0, 60);
  addDayActivityLog(dayN, snippet ? `📝 [Ghi chú NV] ${stName}: ${snippet}` : `📝 [Xóa ghi chú NV] ${stName}`);
  if (!isRealStaffAccount() && !(typeof managerPreviewStaffMode !== "undefined" && managerPreviewStaffMode)) {
    clearCloudStaffSlotOverlay(getMonthKey(), dayN, sN);
  }
  saveDB(`${getMonthKey()}/day/${dayN}`);
  safeRenderApp();
}

/** @param {number} day */
export function appendStaffNotesToManagerNote(day) {
  const dayN = parseStrictIntIndex(day);
  if (!Number.isInteger(dayN) || dayN < 1 || dayN > 31) return;
  if (blockIfDayLockedUI(dayN)) return;
  if (blockIfStaffCloudAccount("Gộp ghi chú nhân viên vào Ghi chú Quản lý")) return;
  const m = ensureMonth();
  const d = (m && m.days && hasOwn(m.days, String(dayN))) ? m.days[dayN] : null;
  if (!d || !Array.isArray(d.staffNotes)) return;
  const lines = [];
  for (let s = 0; s < 9; s++) {
    const txt = String(d.staffNotes[s] || "").trim();
    if (txt) lines.push(`• ${getDayStaffName(m, dayN, s)}: ${txt}`);
  }
  if (!lines.length) return;
  const block = lines.join("\n");
  const cur = (typeof d.note === "string") ? d.note.trim() : "";
  if (cur && cur.includes(block)) {
    showQuickToast("📋 Ghi chú nhân viên đã có sẵn trong Ghi chú cuối ca!");
    return;
  }
  const nextNote = cleanTextCap(cur ? (cur + "\n" + block) : block, 4000);
  if (d.note === nextNote) return;
  emitSignal("undoPoint", `Gộp ghi chú NV vào Ghi chú ca (Ngày ${dayN})`, `meta-${dayN}-note`, dayN);
  d.note = nextNote;
  saveDB(`${getMonthKey()}/day/${dayN}`);
  emitSignal("render");
  showQuickToast("📋 Đã chép tổng hợp ghi chú nhân viên vào Ghi chú cuối ca!");
}

/** @param {number} day @param {number} sIdx */
export async function clearStaffDenoms(day, sIdx) {
  const dayN = parseStrictIntIndex(day), sN = parseStrictIntIndex(sIdx);
  if (!Number.isInteger(dayN) || dayN < 1 || dayN > 31 || !Number.isInteger(sN) || sN < 0 || sN > 8) return;
  if (blockIfDayLockedUI(dayN)) return;
  if (isStaffCloudAccount()) {
    const blk = getStaffEditBlockReason(dayN, sN);
    if (blk) {
      showQuickToast(blk.msg);
      return;
    }
  }
  const m = ensureMonth();
  const d0 = (m && m.days && hasOwn(m.days, String(dayN))) ? m.days[dayN] : null;
  if (!d0 || !Array.isArray(d0.staffDenoms)) return;
  const targetMk = getMonthKey();
  const stName = getDayStaffName(m, dayN, sN);
  if (!(await uiConfirm(`Xóa trắng toàn bộ số tờ mệnh giá đã nhập của [${stName}] trong Ngày ${dayN}?`))) return;
  if (getMonthKey() !== targetMk) return;
  if (blockIfDayLockedUI(dayN)) return;
  if (isStaffCloudAccount()) {
    const blk2 = getStaffEditBlockReason(dayN, sN);
    if (blk2) { showQuickToast(blk2.msg); return; }
  }
  const m2 = ensureMonth();
  const d2 = (m2 && m2.days && hasOwn(m2.days, String(dayN))) ? m2.days[dayN] : null;
  if (!d2 || !Array.isArray(d2.staffDenoms)) return;
  const stName2 = getDayStaffName(m2, dayN, sN);
  emitSignal("undoPoint", `Xóa bảng kê mệnh giá (${stName2})`, null, dayN);
  d2.staffDenoms[sN] = Array(9).fill(0);
  d2.splitBM = null;
  d2.splitDV = null;
  const mergeInv = invalidateMergeSplitIfInRange(m2, dayN);
  if (!isRealStaffAccount() && !(typeof managerPreviewStaffMode !== "undefined" && managerPreviewStaffMode)) {
    clearCloudStaffSlotOverlay(targetMk, dayN, sN);
  }
  saveDB(mergeInv ? [`${targetMk}/day/${dayN}`, `${targetMk}/meta`] : `${targetMk}/day/${dayN}`);
  emitSignal("render");
  showQuickToast(`🗑️ Đã xóa trắng bảng kê mệnh giá của ${stName2}`);
}

export function consumePendingFocusIfNoRender() {
  if (!pendingFocusFid) return;
  const fid = pendingFocusFid;
  setPendingFocusFid(null);
  focusByFid(fid);
}

/** @param {number} day */
export function blockIfDayLockedUI(day) {
  const dayN = parseStrictIntIndex(day);
  if (!Number.isInteger(dayN) || dayN < 1 || dayN > 31) return false;
  if (!isDayLocked(dayN)) return false;
  showQuickToast(`🔒 Ngày ${dayN} đang khóa sổ — bấm [🔓 Mở khóa để sửa] để chỉnh sửa!`);
  return true;
}
