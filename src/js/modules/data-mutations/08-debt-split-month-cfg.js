// Nợ chuyển ngày, chia tiền nộp MB/DV, gộp nhiều ngày, cài đặt tháng và ngày lễ.
import { requireStaffPwForCloud } from "../core/cloud-action-pw.js";
import { getMonthKey } from "../core/01-core-dialogs-state.js";
import { invalidatePerfCaches } from "../core/01-core-dialogs-state-p2.js";
import { saveDB } from "../core/01-save-db.js";
import { calcDay, ensureMonth } from "../core/02-month-day-calc.js";
import { getAllDepositorsMap } from "../core/custom-depositors.js";
import { debtChainLabel } from "../core/prev-month-cash.js";
import { swallow } from "../core/diag.js";
import { getPrevMonthClosingDebt, getPrevMonthRef } from "../core/prev-month-debt.js";
import { isStaffCloudAccount } from "../core/session-role.js";
import { emitSignal, hasSignalListener } from "../core/signals.js";
import { uiAlert, uiConfirm } from "../core/ui-dialogs.js";
import { showQuickToast } from "../core/ui-toast.js";
import { isStaffProtected } from "../core/staff-protect.js";
import { DENOMS } from "../pure/app-constants.js";
import { clampDenomQty, clampMoneyInt, cleanTextCap, hasOwn, isValidMonthKey } from "../pure/data-sanitize.js";
import { parseStrictIntIndex } from "../pure/day-staff.js";
import { sumMergeRange } from "../pure/deposit-split.js";
import { fmt } from "../pure/format-vn.js";
import { cloudUser, monthSettingsUnlocked } from "../state/session.js";
import { currentMonth, currentYear, db, setPendingFocusFid } from "../state/core.js";
import { blockIfStaffCloudAccount, hasFullManagerPrivilege } from "../core/manager-guard.js";
import { addDayActivityLog } from "../core/activity-log.js";
import { safeRenderApp } from "../core/safe-render.js";
import { resolveCalcInput } from "./05-money-calc-input.js";
import { blockIfDayLockedUI, consumePendingFocusIfNoRender, parseDenomQtyInput, restoreDenomQtyInput } from "./06-value-updates.js";
import { freezeAutoDebtMerge, invalidateMergeSplitIfInRange } from "../core/merge-split.js";
import { applyMonthCfgPatch } from "./08b-month-cfg-guard.js";
import { dropDaySplit, setDaySplit } from "../pure/day-split.js";

/** V29.0: sửa công nợ làm đổi số phải nộp của giấy nộp gộp (ngày này và các ngày nghỉ liền sau) thì bỏ bản chia tờ đã lưu để chia lại.
 * Ngày không nộp gộp thì giữ nguyên bản Quản lý đã chia. Trả về các phần cần lưu. @param {HniMonth} m @param {HniDay} d @param {number} dayN @param {HniDayCalc} before @returns {string[]} */
function dropSplitAfterDebtChange(m, d, dayN, before) {
  const mk = getMonthKey(), keys = [`${mk}/day/${dayN}`];
  invalidatePerfCaches();
  const now = calcDay(dayN);
  if (now.splitTargetBM === before.splitTargetBM && now.splitTargetDV === before.splitTargetDV && now.totalDebtERP === before.totalDebtERP && now.totalDebtDV === before.totalDebtDV) return keys;
  if (now.debtMerged || before.debtMerged) dropDaySplit(d);
  if (invalidateMergeSplitIfInRange(m, dayN)) keys.push(`${mk}/meta`);
  return keys;
}

/** @param {number} day @param {string} field @param {string} val @param {HTMLInputElement} el */
export function updDebtOverride(day, field, val, el) {
  const dayN = parseStrictIntIndex(day);
  if (!Number.isInteger(dayN) || dayN < 1 || dayN > 31) return;
  if (field !== "n1_erp" && field !== "n1_dv" && field !== "n2_erp" && field !== "n2_dv") return;
  if (blockIfDayLockedUI(dayN)) return;
  if (el && el.readOnly) return;
  if (blockIfStaffCloudAccount("Chỉnh sửa công nợ N-1 / N-2")) { emitSignal("render"); return; }
  const m = ensureMonth();
  const d = (m && m.days && hasOwn(m.days, String(dayN))) ? m.days[dayN] : null;
  if (!d) return;
  const curCalc = calcDay(dayN);
  const curDebtVal = Math.round(Number(curCalc[field]) || 0);
  const parsed = el ? resolveCalcInput(el, val, curDebtVal) : { changed: true, value: clampMoneyInt(val) };
  if (!parsed.changed) { setPendingFocusFid(null); return; }
  if (!d.debtOverride || typeof d.debtOverride !== "object" || Array.isArray(d.debtOverride)) {
    d.debtOverride = { n1_erp: null, n1_dv: null, n2_erp: null, n2_dv: null };
  }
  const labels = { n1_erp: "N-1 ERP", n1_dv: "N-1 DV 098", n2_erp: "N-2 ERP", n2_dv: "N-2 DV 098" };
  emitSignal("undoPoint", `Sửa công nợ ${labels[field]} (Ngày ${dayN})`, `debt-${dayN}-${field}`);
  d.debtOverride[field] = parsed.value;
  addDayActivityLog(dayN, `✏️ Sửa tay công nợ ${labels[field]} → ${fmt(parsed.value)}đ`);
  saveDB(dropSplitAfterDebtChange(m, d, dayN, curCalc));
  emitSignal("renderTabs");
  safeRenderApp();
}

/** @param {number} day @param {string} field */
export function resetDebtOverride(day, field) {
  const dayN = parseStrictIntIndex(day);
  if (!Number.isInteger(dayN) || dayN < 1 || dayN > 31) return;
  if (field !== "n1_erp" && field !== "n1_dv" && field !== "n2_erp" && field !== "n2_dv") return;
  if (blockIfDayLockedUI(dayN)) return;
  if (blockIfStaffCloudAccount("Đặt lại công nợ N-1 / N-2")) return;
  const targetMk = getMonthKey();
  const labels = { n1_erp: "N-1 ERP", n1_dv: "N-1 DV 098", n2_erp: "N-2 ERP", n2_dv: "N-2 DV 098" };
  requireStaffPwForCloud(`Trả ô công nợ ${labels[field]} về tự động (Ngày ${dayN})`, () => {
    if (getMonthKey() !== targetMk) return;
    if (blockIfDayLockedUI(dayN)) return;
    if (blockIfStaffCloudAccount("Đặt lại công nợ N-1 / N-2")) return;
    const m = ensureMonth();
    const d = (m && m.days && hasOwn(m.days, String(dayN))) ? m.days[dayN] : null;
    if (!d || !d.debtOverride || typeof d.debtOverride !== "object" || Array.isArray(d.debtOverride)) return;
    if (d.debtOverride[field] === null) return;
    emitSignal("undoPoint", `Trả về tự động ${labels[field]} (Ngày ${dayN})`, `debt-${dayN}-${field}`, dayN);
    const before = calcDay(dayN);
    d.debtOverride[field] = null;
    addDayActivityLog(dayN, `↺ Trả công nợ ${labels[field]} về tự động`);
    saveDB(dropSplitAfterDebtChange(m, d, dayN, before));
    emitSignal("renderTabs");
    emitSignal("render");
    showQuickToast(`↺ Đã trả ${labels[field]} về dữ liệu tự động`);
  });
}

// V22.5: mở app không tải sẵn tháng trước nữa -> lấy bản Cloud mới nhất của tháng trước rồi mới tính tồn.
export async function autoPullPrevMonthDebt() {
  if (blockIfStaffCloudAccount("Tự lấy tồn đầu tháng từ tháng trước")) return;
  if (isStaffProtected() && !monthSettingsUnlocked && !hasFullManagerPrivilege()) { uiAlert("Cài đặt đầu tháng đang khóa — hãy bấm Mở khóa sửa trước!"); return; }
  const { year: prevY, month: prevM, mk: prevMk, lastDay } = getPrevMonthRef();
  if (cloudUser && hasSignalListener("cloudMonthNeeded")) {
    const mkBefore = getMonthKey();
    const fresh = await Promise.race([
      emitSignal("cloudMonthNeeded", prevMk, { force: true }),
      new Promise(r => setTimeout(() => r(false), 15000))
    ]);
    if (!fresh && !(await uiConfirm(`⚠️ Chưa tải được số mới nhất của Tháng ${String(prevM).padStart(2, "0")}/${prevY} từ Cloud (mạng chậm hoặc mất mạng).\n\nVẫn lấy tồn theo số đang lưu trên máy này?`))) return;
    if (getMonthKey() !== mkBefore) return; // đã chuyển sang tháng khác trong lúc chờ
  }
  const closing = getPrevMonthClosingDebt();
  if (!closing) {
    uiAlert(`Không tìm thấy dữ liệu Tháng ${String(prevM).padStart(2, "0")}/${prevY} để lấy tồn cuối tháng!`);
    return;
  }
  applyMonthCfgPatch({ prevERP: closing.erp, prevDV: closing.dv }, `Lấy tồn cuối Tháng ${String(prevM).padStart(2, "0")}/${prevY}`, () =>
    showQuickToast(`⚡ Đã lấy tồn ngày ${lastDay}/${prevM}: ERP ${fmt(closing.erp)}đ • DV ${fmt(closing.dv)}đ`));
}

/** @param {number} day @param {string} field @param {string | number} val @param {HTMLInputElement} [el] */
export function updDayMeta(day, field, val, el) {
  const dayN = parseStrictIntIndex(day);
  if (!Number.isInteger(dayN) || dayN < 1 || dayN > 31) return;
  if (field !== "note" && field !== "satSubmit" && field !== "nopN1_ERP" && field !== "nopN1_DV" && field !== "nopDay_ERP" && field !== "nopDay_DV") return;
  if (blockIfDayLockedUI(dayN)) return;
  if (isStaffCloudAccount()) { blockIfStaffCloudAccount("Chỉnh sửa Mục IV (Công nợ / Tiền nộp trong ngày / Ghi chú Quản lý)"); emitSignal("render"); return; }
  const m = ensureMonth();
  const dRec = (m && m.days && hasOwn(m.days, String(dayN))) ? m.days[dayN] : null;
  if (!dRec) return;
  /** @type {Record<string, string>} */
  const fieldLabels = { note: "Ghi chú cuối ca", satSubmit: "Nộp tiền Thứ 7", nopN1_ERP: "Tiền nộp N-1 ERP", nopN1_DV: "Tiền nộp N-1 DV", nopDay_ERP: "Tiền nộp trong ngày ERP", nopDay_DV: "Tiền nộp trong ngày 098" };
  if (field === "note") {
    if ((typeof val === "object" && val !== null) || typeof val === "function" || typeof val === "symbol") return;
    let rawStr = "";
    try { rawStr = typeof val === "string" ? val : String(val ?? ""); } catch { rawStr = ""; }
    const nextNote = cleanTextCap(rawStr, 4000);
    if (dRec.note === nextNote) return;
    emitSignal("undoPoint", `Sửa ${fieldLabels.note} (Ngày ${dayN})`, `meta-${dayN}-note`);
    dRec.note = nextNote;
  } else if (field === "satSubmit") {
    if (val !== "" && val !== "Có" && val !== "Không") return;
    if (dRec.satSubmit === val) return;
    emitSignal("undoPoint", `Sửa ${fieldLabels.satSubmit} (Ngày ${dayN})`, `meta-${dayN}-satSubmit`);
    dRec.satSubmit = val;
  } else {
    const oldMetaVal = clampMoneyInt(dRec[field]);
    const parsed = el ? resolveCalcInput(el, val, oldMetaVal) : { changed: true, value: clampMoneyInt(val) };
    if (!parsed.changed) { setPendingFocusFid(null); return; }
    if (oldMetaVal === parsed.value) { consumePendingFocusIfNoRender(); return; }
    emitSignal("undoPoint", `Sửa ${fieldLabels[field] || field} (Ngày ${dayN})`, `meta-${dayN}-${field}`);
    if ((field === "nopDay_ERP" || field === "nopDay_DV") && parsed.value === 0) delete dRec[field];
    else dRec[field] = parsed.value;
    if (!dRec.nopDay_ERP && !dRec.nopDay_DV) delete dRec.nopDay_Den; // V30.4: không còn nộp trong ngày thì bỏ luôn số tờ đã nhập
  }
  // V27.3: đổi tiền nộp trong ngày hoặc đổi "nộp T7" là đổi số tiền phải nộp -> bỏ bản chia tờ cũ, cả phiếu gộp của ngày sau.
  let metaChanged = false;
  if (field === "satSubmit" || field === "nopDay_ERP" || field === "nopDay_DV") {
    dropDaySplit(dRec);
    metaChanged = invalidateMergeSplitIfInRange(m, dayN);
  }
  saveDB(metaChanged ? [`${getMonthKey()}/day/${dayN}`, `${getMonthKey()}/meta`] : `${getMonthKey()}/day/${dayN}`); if (field === "satSubmit") emitSignal("renderTabs"); safeRenderApp();
}
/** @param {number} day @param {string} side @param {number} idx @param {string | number} val */
export function updSplit(day, side, idx, val) {
  const dayN = parseStrictIntIndex(day), idxN = parseStrictIntIndex(idx);
  if (!Number.isInteger(dayN) || dayN < 1 || dayN > 31 || (side !== "bm" && side !== "dv") || !Number.isInteger(idxN) || idxN < 0 || idxN > 8) return;
  if (blockIfDayLockedUI(dayN)) return;
  if (blockIfStaffCloudAccount("Chỉnh sửa chia mệnh giá nộp MB")) { emitSignal("render"); return; }
  const m = ensureMonth();
  const dRec = (m && m.days && hasOwn(m.days, String(dayN))) ? m.days[dayN] : null;
  if (!dRec) return;
  const c = calcDay(dayN);
  const parsed = parseDenomQtyInput(val);
  const v = clampDenomQty(parsed.qty);
  const curRaw = side === "bm" ? c.splitBM[idxN] : c.splitDV[idxN];
  if (parsed.invalid) { restoreDenomQtyInput(`sp-${dayN}-${side}-${idxN}`, curRaw); return; }
  if (Number.isInteger(curRaw) && curRaw === v) {
    if (parsed.warned) safeRenderApp();
    else {
      if (typeof document !== "undefined" && document.querySelector) {
        const inpEl = document.querySelector(`[data-fid="sp-${dayN}-${side}-${idxN}"]`);
        if (inpEl && inpEl.value !== String(v)) inpEl.value = String(v);
      }
      consumePendingFocusIfNoRender();
    }
    return;
  }
  emitSignal("undoPoint", `Chia mệnh giá ${fmt(DENOMS[idxN])}đ (${side === "bm" ? "BM" : "DV"})`, `sp-${dayN}-${side}-${idxN}`);
  freezeAutoDebtMerge(dRec, c);
  const safeSrcBM = (Array.isArray(dRec.splitBM) && dRec.splitBM.length === 9) ? dRec.splitBM : c.splitBM;
  const safeSrcDV = (Array.isArray(dRec.splitDV) && dRec.splitDV.length === 9) ? dRec.splitDV : c.splitDV;
  const newBM = Array.from({ length: 9 }, (_, i) => clampDenomQty(safeSrcBM[i]));
  const newDV = Array.from({ length: 9 }, (_, i) => clampDenomQty(safeSrcDV[i]));
  if (side === "bm") newBM[idxN] = v;
  else newDV[idxN] = v;
  setDaySplit(dRec, newBM, newDV);
  saveDB(`${getMonthKey()}/day/${dayN}`); safeRenderApp();
}
/** @param {number} day */
export function autoFillRemainingToDV(day) {
  const dayN = parseStrictIntIndex(day);
  if (!Number.isInteger(dayN) || dayN < 1 || dayN > 31) return;
  if (blockIfDayLockedUI(dayN)) return;
  if (blockIfStaffCloudAccount("Chỉnh sửa chia mệnh giá nộp MB")) { emitSignal("render"); return; }
  const m = ensureMonth();
  const dRec = (m && m.days && hasOwn(m.days, String(dayN))) ? m.days[dayN] : null;
  if (!dRec) return;
  emitSignal("undoPoint", `Bù phần còn lại → DV (Ngày ${dayN})`, null, dayN);
  const c = calcDay(dayN);
  const bm = (Array.isArray(dRec.splitBM) && dRec.splitBM.length === 9)
    ? Array.from({ length: 9 }, (_, i) => clampDenomQty(dRec.splitBM?.[i]))
    : [...c.splitBM];
  freezeAutoDebtMerge(dRec, c);
  setDaySplit(dRec, bm, Array.from({ length: 9 }, (_, i) => clampDenomQty((Number((c.splitPool || c.totalDenoms)[i]) || 0) - bm[i])));
  saveDB(`${getMonthKey()}/day/${dayN}`); emitSignal("render");
}
/** @param {number} day @param {string} mode */
export function setDebtMergeMode(day, mode) {
  const dayN = parseStrictIntIndex(day);
  if (!Number.isInteger(dayN) || dayN < 1 || dayN > 31) return;
  if (mode !== "on" && mode !== "off") return;
  if (blockIfDayLockedUI(dayN)) return;
  if (blockIfStaffCloudAccount("Gộp công nợ vào giấy nộp tiền")) { emitSignal("render"); return; }
  const m = ensureMonth();
  const dRec = (m && m.days && hasOwn(m.days, String(dayN))) ? m.days[dayN] : null;
  if (!dRec) return;
  emitSignal("undoPoint", mode === "on" ? `Gộp công nợ N-1 vào giấy nộp (Ngày ${dayN})` : `Chỉ nộp tiền trong ngày (Ngày ${dayN})`, null, dayN);
  dRec.debtMerge = mode;
  dropDaySplit(dRec); // đổi kho tờ tiền -> chia lại tự động
  try { addDayActivityLog(dayN, mode === "on" ? "🔗 Gộp công nợ N-1/N-2 vào chia mệnh giá & giấy nộp" : "✂️ Chỉ chia tiền trong ngày (không gộp công nợ)"); } catch (e) { swallow(e, "08-debt-split-month-cfg:251"); }
  saveDB(`${getMonthKey()}/day/${dayN}`); emitSignal("render");
  const c = calcDay(dayN);
  if (mode === "on" && c.debtMerged) showQuickToast(`🔗 Phiếu nộp Ngày ${dayN} = tiền ngày ${debtChainLabel(c)} • ERP ${fmt(c.splitTargetBM)}đ • DV ${fmt(c.splitTargetDV)}đ`);
}
/** @param {number} day */
export function resetSplit(day) {
  const dayN = parseStrictIntIndex(day);
  if (!Number.isInteger(dayN) || dayN < 1 || dayN > 31) return;
  if (blockIfDayLockedUI(dayN)) return;
  if (blockIfStaffCloudAccount("Đặt lại chia mệnh giá nộp MB")) { emitSignal("render"); return; }
  const m = ensureMonth();
  const dRec = (m && m.days && hasOwn(m.days, String(dayN))) ? m.days[dayN] : null;
  if (!dRec) return;
  emitSignal("undoPoint", `Đặt lại chia tiền (Ngày ${dayN})`, null, dayN);
  dropDaySplit(dRec);
  saveDB(`${getMonthKey()}/day/${dayN}`); emitSignal("render");
}
/** @param {string} field @param {string | number} val */
export function updMergeRange(field, val) {
  if (field !== "mergeFrom" && field !== "mergeTo") return;
  if (blockIfStaffCloudAccount("Thay đổi khoảng ngày nộp gộp MB")) { emitSignal("render"); return; }
  const m = ensureMonth();
  const maxDay = new Date(currentYear, currentMonth, 0).getDate();
  const syncMergeRangeDom = (/** @type {number} */ fVal, /** @type {number} */ tVal) => {
    if (typeof document === "undefined" || !document.querySelector) return;
    const fEl = document.querySelector('[data-fid="merge-from"]');
    const tEl = document.querySelector('[data-fid="merge-to"]');
    if (fEl && fEl.value !== String(fVal)) fEl.value = String(fVal);
    if (tEl && tEl.value !== String(tVal)) tEl.value = String(tVal);
  };
  const curFromParsed = parseStrictIntIndex(m.mergeFrom);
  const curFrom = Math.max(1, Math.min(maxDay, Number.isInteger(curFromParsed) ? curFromParsed : 1));
  const curToParsed = parseStrictIntIndex(m.mergeTo);
  const curTo = Math.max(curFrom, Math.min(maxDay, Number.isInteger(curToParsed) ? curToParsed : curFrom));
  const n = parseStrictIntIndex(val);
  if (!Number.isInteger(n)) {
    syncMergeRangeDom(curFrom, curTo);
    safeRenderApp();
    return;
  }
  const clamped = Math.max(1, Math.min(maxDay, n));
  const peerField = field === "mergeFrom" ? "mergeTo" : "mergeFrom";
  const peerParsed = parseStrictIntIndex(m[peerField]);
  const peerCur = Math.max(1, Math.min(maxDay, Number.isInteger(peerParsed) ? peerParsed : clamped));
  const nextFrom = field === "mergeFrom" ? clamped : Math.min(clamped, peerCur);
  const nextTo = field === "mergeTo" ? clamped : Math.max(clamped, peerCur);
  if (m.mergeFrom === nextFrom && m.mergeTo === nextTo) {
    syncMergeRangeDom(nextFrom, nextTo);
    safeRenderApp();
    return;
  }
  emitSignal("undoPoint", "Đổi khoảng ngày nộp gộp", "msp-bm-0", "meta");
  m.mergeFrom = nextFrom;
  m.mergeTo = nextTo;
  m.mergeSplitBM = null; m.mergeSplitDV = null;
  saveDB(`${getMonthKey()}/meta`); safeRenderApp();
}
export function resetMergeSplit() {
  if (blockIfStaffCloudAccount("Đặt lại chia tiền nộp gộp")) { emitSignal("render"); return; }
  emitSignal("undoPoint", `Đặt lại chia tiền gộp`, null, "meta");
  const m = ensureMonth();
  m.mergeSplitBM = null; m.mergeSplitDV = null;
  saveDB(`${getMonthKey()}/meta`); emitSignal("render");
}
/** @param {number} f @param {number} t */
export function autoFillMergeRemainingToDV(f, t) {
  const fN = parseStrictIntIndex(f), tN = parseStrictIntIndex(t);
  if (!Number.isInteger(fN) || !Number.isInteger(tN) || fN < 1 || tN < 1 || fN > 31 || tN > 31) return;
  if (blockIfStaffCloudAccount("Chỉnh sửa chia tiền nộp gộp")) { emitSignal("render"); return; }
  const maxDay = new Date(currentYear, currentMonth, 0).getDate();
  const lo = Math.max(1, Math.min(maxDay, Math.min(fN, tN)));
  const hi = Math.max(lo, Math.min(maxDay, Math.max(fN, tN)));
  emitSignal("undoPoint", `Bù phần còn lại gộp → DV`, null, "meta");
  const m = ensureMonth();
  const { avail, autoBM } = sumMergeRange(calcDay, lo, hi);
  const bm = (Array.isArray(m.mergeSplitBM) && m.mergeSplitBM.length === 9)
    ? Array.from({ length: 9 }, (_, i) => clampDenomQty(m.mergeSplitBM?.[i]))
    : autoBM;
  m.mergeSplitBM = bm;
  m.mergeSplitDV = avail.map((v, i) => clampDenomQty(v - bm[i]));
  saveDB(`${getMonthKey()}/meta`); emitSignal("render");
}
/** @param {string} side @param {number} idx @param {string | number} val */
export function updMergeSplit(side, idx, val) {
  const idxN = parseStrictIntIndex(idx);
  if ((side !== "bm" && side !== "dv") || !Number.isInteger(idxN) || idxN < 0 || idxN > 8) return;
  if (blockIfStaffCloudAccount("Chỉnh sửa chia tiền nộp gộp")) { emitSignal("render"); return; }
  const m = ensureMonth();
  const maxDay = new Date(currentYear, currentMonth, 0).getDate();
  const f = Math.max(1, Math.min(maxDay, Number(m.mergeFrom) || 1));
  const t = Math.max(f, Math.min(maxDay, Number(m.mergeTo) || f));
  const { avail, autoBM } = sumMergeRange(calcDay, f, t);
  const bmArr = (Array.isArray(m.mergeSplitBM) && m.mergeSplitBM.length === 9) ? Array.from({ length: 9 }, (_, i) => clampDenomQty(m.mergeSplitBM?.[i])) : autoBM;
  const dvArr = (Array.isArray(m.mergeSplitDV) && m.mergeSplitDV.length === 9) ? Array.from({ length: 9 }, (_, i) => clampDenomQty(m.mergeSplitDV?.[i])) : avail.map((v, i) => clampDenomQty(v - bmArr[i]));
  const parsed = parseDenomQtyInput(val);
  const v = clampDenomQty(parsed.qty);
  const curRaw = side === "bm" ? bmArr[idxN] : dvArr[idxN];
  if (parsed.invalid) { restoreDenomQtyInput(`msp-${side}-${idxN}`, curRaw); return; }
  if (Number.isInteger(curRaw) && curRaw === v) {
    if (parsed.warned) safeRenderApp();
    else {
      if (typeof document !== "undefined" && document.querySelector) {
        const inpEl = document.querySelector(`[data-fid="msp-${side}-${idxN}"]`);
        if (inpEl && inpEl.value !== String(v)) inpEl.value = String(v);
      }
      consumePendingFocusIfNoRender();
    }
    return;
  }
  emitSignal("undoPoint", `Chia tiền gộp ${fmt(DENOMS[idxN])}đ (${side === "bm" ? "BM" : "DV"})`, `msp-${side}-${idxN}`, "meta");
  m.mergeSplitBM = bmArr;
  m.mergeSplitDV = dvArr;
  if (side === "bm") m.mergeSplitBM[idxN] = v;
  else m.mergeSplitDV[idxN] = v;
  saveDB(`${getMonthKey()}/meta`); safeRenderApp();
}
/** @param {string} field @param {string | number | number[]} val */
export function updMonthCfg(field, val) {
  if (blockIfStaffCloudAccount("Thay đổi Cài đặt đầu tháng")) { emitSignal("render"); return; }
  if (isStaffProtected() && !monthSettingsUnlocked && !hasFullManagerPrivilege()) { uiAlert("Cài đặt đầu tháng đang khóa!"); emitSignal("render"); return; }
  let nextVal;
  if (field === "defaultSatSubmit") {
    if (val !== "Có" && val !== "Không") { emitSignal("render"); return; }
    nextVal = val;
  } else if (field === "depositorKey") {
    if (typeof val !== "string" || !hasOwn(getAllDepositorsMap(), val)) { emitSignal("render"); return; }
    nextVal = val;
  } else if (field === "prevERP" || field === "prevDV") {
    if (typeof val !== "number" || !Number.isFinite(val)) { emitSignal("render"); return; }
    nextVal = clampMoneyInt(val);
  } else if (field === "holidays") {
    if (!Array.isArray(val)) { emitSignal("render"); return; }
    nextVal = Array.from(new Set(
      val.map(parseStrictIntIndex).filter(n => Number.isInteger(n) && n >= 1 && n <= 31)
    )).sort((a, b) => a - b);
  } else {
    return;
  }
  const m = ensureMonth();
  if (field === "holidays" ? (JSON.stringify(m.holidays) === JSON.stringify(nextVal)) : (m[field] === nextVal)) return;
  applyMonthCfgPatch({ [field]: nextVal }, `Sửa cài đặt đầu tháng`);
}
/** @param {string} field @param {string} val @param {HTMLInputElement} el */
export function updMonthCfgMoney(field, val, el) {
  if (field !== "prevERP" && field !== "prevDV") return;
  if (blockIfStaffCloudAccount("Thay đổi Tồn tháng trước ERP/DV")) { emitSignal("render"); return; }
  if (isStaffProtected() && !monthSettingsUnlocked && !hasFullManagerPrivilege()) {
    uiAlert("Cài đặt đầu tháng đang khóa — hãy bấm Mở khóa sửa trước!");
    if (el) el.value = fmt(Math.round(Number(ensureMonth()[field]) || 0));
    emitSignal("render");
    return;
  }
  const m = ensureMonth();
  const oldVal = clampMoneyInt(m[field]);
  const parsed = el ? resolveCalcInput(el, val, oldVal) : { changed: true, value: clampMoneyInt(val) };
  if (!parsed.changed) return;
  if (oldVal === parsed.value) {
    if (el && document.activeElement !== el) el.value = fmt(oldVal);
    return;
  }
  updMonthCfg(field, parsed.value);
}
// Nút "Đặt là ngày nghỉ lễ" trên màn hình ngày: thêm 1 ngày, giữ các ngày nghỉ đã nhập.
/** @param {number} day */
export function markDayHoliday(day) {
  const cur = ensureMonth().holidays;
  updHolidays([...(Array.isArray(cur) ? cur : []), day]);
}
/** @param {string | number | number[]} val */
export function updHolidays(val) {
  if (blockIfStaffCloudAccount("Thay đổi danh sách ngày nghỉ lễ")) { emitSignal("render"); return; }
  if (isStaffProtected() && !monthSettingsUnlocked && !hasFullManagerPrivilege()) { uiAlert("Cài đặt đầu tháng đang khóa!"); emitSignal("render"); return; }
  let tokens;
  if (Array.isArray(val)) tokens = val;
  else if (typeof val === "string") tokens = val.split(/[,\s;/|]+/);
  else if (typeof val === "number") tokens = [val];
  else { emitSignal("render"); return; }
  const m = ensureMonth();
  const nextHols = Array.from(new Set(
    tokens.map(parseStrictIntIndex).filter(n => Number.isInteger(n) && n >= 1 && n <= 31)
  )).sort((a, b) => a - b);
  const curHols = Array.isArray(m.holidays) ? m.holidays : [];
  if (JSON.stringify(nextHols) === JSON.stringify(curHols)) { emitSignal("render"); return; }
  applyMonthCfgPatch({ holidays: nextHols }, `Sửa danh sách ngày nghỉ lễ`);
}
