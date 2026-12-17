// Nợ chuyển ngày, chia tiền nộp MB/DV, gộp nhiều ngày, cài đặt tháng và ngày lễ.
import { requireStaffPwForCloud } from "../cloud-sync/15-cloud-modal-ui.js";
import { getMonthKey, saveDB } from "../core/01-core-dialogs-state.js";
import { calcDay, ensureMonth } from "../core/02-month-day-calc.js";
import { getAllDepositorsMap } from "../core/03-depositors-mb-slip.js";
import { isDayLocked, safeRenderApp } from "./04-data-mutations.js";
import { blockIfDayLockedUI, consumePendingFocusIfNoRender, parseCalcDisplayToRaw, resolveCalcInput } from "./05-money-calc-input.js";
import { parseDenomQtyInput } from "./06-value-updates.js";
import { showQuickToast } from "../print-export-storage/03-export-excel-json.js";
import { isStaffProtected } from "../print-export-storage/06-staff-password.js";
import { DENOMS } from "../pure/app-constants.js";
import { clampDenomQty, clampMoneyInt, cleanTextCap, hasOwn, isValidMonthKey } from "../pure/data-sanitize.js";
import { parseStrictIntIndex } from "../pure/day-staff.js";
import { autoSplit } from "../pure/deposit-split.js";
import { fmt } from "../pure/format-vn.js";
import { renderApp, renderTabs } from "../render-views/02-render-views.js";
import { currentMonth, currentYear, db } from "../state/core.js";
import { setPendingFocusFid } from "../state/data-mutations.js";
import { monthSettingsUnlocked } from "../state/undo-auth-admin.js";
import { pushUndoState } from "../undo-auth-admin/01-undo-redo.js";
import { hasFullManagerPrivilege, isStaffCloudAccount } from "../undo-auth-admin/06-staff-code-unlock.js";
import { addDayActivityLog, blockIfStaffCloudAccount } from "../undo-auth-admin/07-act-as-staff.js";
import { uiAlert, uiConfirm, uiPrompt } from "../core/ui-dialogs.js";

export async function fallbackCopyText(text) {
  const ta = document.createElement("textarea");
  ta.value = text;
  ta.style.position = "fixed";
  ta.style.opacity = "0";
  document.body.appendChild(ta);
  ta.select();
  try {
    document.execCommand("copy");
    showQuickToast("📋 Đã copy vào bộ nhớ tạm.");
  } catch {
    (await uiPrompt("Copy nội dung bên dưới:", text));
  }
  document.body.removeChild(ta);
}

export async function requestEditAutoDebt(day, field, el) {
  const dayN = parseStrictIntIndex(day);
  if (!el || !Number.isInteger(dayN) || dayN < 1 || dayN > 31) return;
  if (field !== "n1_erp" && field !== "n1_dv" && field !== "n2_erp" && field !== "n2_dv") return;
  if (isDayLocked(dayN)) return;
  if (isStaffCloudAccount()) { el.blur(); blockIfStaffCloudAccount("Chỉnh sửa công nợ N-1 / N-2"); return; }
  if (!el.readOnly) return;
  const targetMk = getMonthKey();
  if (!(await uiConfirm("Dữ liệu này được lấy tự động bạn có muốn sửa"))) {
    el.blur();
    return;
  }
  if (getMonthKey() !== targetMk || isDayLocked(dayN) || isStaffCloudAccount()) {
    el.blur();
    return;
  }
  const labels = { n1_erp: "N-1 ERP", n1_dv: "N-1 DV 098", n2_erp: "N-2 ERP", n2_dv: "N-2 DV 098" };
  requireStaffPwForCloud(`Sửa tay công nợ tự động ${labels[field]} (Ngày ${dayN})`, () => {
    if (getMonthKey() !== targetMk || isDayLocked(dayN) || isStaffCloudAccount()) return;
    if (el.isConnected === false) return;
    el.readOnly = false;
    el.dataset.debtAuto = "0";
    const rawNum = (el.dataset.raw !== undefined && el.dataset.raw !== "")
      ? (Math.round(Number(el.dataset.raw)) || 0)
      : parseCalcDisplayToRaw(el.value);
    el.dataset.raw = String(rawNum);
    el.dataset.prevVal = String(rawNum);
    el.value = rawNum === 0 ? "" : String(rawNum);
    el.focus();
    if (rawNum !== 0) el.select();
  });
}

export function updDebtOverride(day, field, val, el) {
  const dayN = parseStrictIntIndex(day);
  if (!Number.isInteger(dayN) || dayN < 1 || dayN > 31) return;
  if (field !== "n1_erp" && field !== "n1_dv" && field !== "n2_erp" && field !== "n2_dv") return;
  if (blockIfDayLockedUI(dayN)) return;
  if (el && el.readOnly) return;
  if (blockIfStaffCloudAccount("Chỉnh sửa công nợ N-1 / N-2")) { renderApp(); return; }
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
  pushUndoState(`Sửa công nợ ${labels[field]} (Ngày ${dayN})`, `debt-${dayN}-${field}`);
  d.debtOverride[field] = parsed.value;
  addDayActivityLog(dayN, `✏️ Sửa tay công nợ ${labels[field]} → ${fmt(parsed.value)}đ`);
  saveDB(`${getMonthKey()}/day/${dayN}`);
  renderTabs();
  safeRenderApp();
}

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
    pushUndoState(`Trả về tự động ${labels[field]} (Ngày ${dayN})`, `debt-${dayN}-${field}`, dayN);
    d.debtOverride[field] = null;
    addDayActivityLog(dayN, `↺ Trả công nợ ${labels[field]} về tự động`);
    saveDB(`${targetMk}/day/${dayN}`);
    renderTabs();
    renderApp();
    showQuickToast(`↺ Đã trả ${labels[field]} về dữ liệu tự động`);
  });
}

export function fillNopN1FromPrevDay(day) {
  const dayN = parseStrictIntIndex(day);
  if (!Number.isInteger(dayN) || dayN < 1 || dayN > 31) return;
  if (blockIfDayLockedUI(dayN)) return;
  if (blockIfStaffCloudAccount("Điền Tiền nộp N-1 từ hôm qua")) return;
  const m = ensureMonth();
  const d = (m && m.days && hasOwn(m.days, String(dayN))) ? m.days[dayN] : null;
  if (!d) return;
  let erpAmt = 0, dvAmt = 0, srcLabel = "";
  if (dayN > 1) {
    const prev = calcDay(dayN - 1);
    erpAmt = clampMoneyInt(prev.totalDebtERP || 0);
    dvAmt = clampMoneyInt(prev.totalDebtDV || 0);
    srcLabel = `Ngày ${dayN - 1}/${currentMonth}`;
  } else {
    erpAmt = clampMoneyInt(m.prevERP || 0);
    dvAmt = clampMoneyInt(m.prevDV || 0);
    srcLabel = "Tồn tháng trước";
  }
  pushUndoState(`Điền Tiền nộp N-1 từ ${srcLabel} (Ngày ${dayN})`, null, dayN);
  d.nopN1_ERP = erpAmt;
  d.nopN1_DV = dvAmt;
  saveDB(`${getMonthKey()}/day/${dayN}`);
  renderApp();
  showQuickToast(`⚡ Đã điền Tiền nộp N-1 từ ${srcLabel}: ERP ${fmt(erpAmt)}đ • DV ${fmt(dvAmt)}đ`);
}

export function autoPullPrevMonthDebt() {
  if (blockIfStaffCloudAccount("Tự lấy tồn đầu tháng từ tháng trước")) return;
  if (isStaffProtected() && !monthSettingsUnlocked && !hasFullManagerPrivilege()) { uiAlert("Cài đặt đầu tháng đang khóa — hãy bấm Mở khóa sửa trước!"); return; }
  let prevM = currentMonth - 1;
  let prevY = currentYear;
  if (prevM < 1) { prevM = 12; prevY--; }
  const prevMk = `${prevY}-${String(prevM).padStart(2, "0")}`;
  if (!isValidMonthKey(prevMk) || !hasOwn(db, prevMk) || !db[prevMk] || !db[prevMk].days) {
    uiAlert(`Không tìm thấy dữ liệu Tháng ${String(prevM).padStart(2, "0")}/${prevY} để lấy tồn cuối tháng!`);
    return;
  }
  const lastDay = new Date(prevY, prevM, 0).getDate();
  const lastCalc = calcDay(lastDay, { m: db[prevMk], year: prevY, month: prevM });
  if (!lastCalc) return;
  const m = ensureMonth();
  pushUndoState(`Lấy tồn cuối Tháng ${String(prevM).padStart(2, "0")}/${prevY}`, null, "meta");
  m.prevERP = clampMoneyInt(lastCalc.totalDebtERP || 0);
  m.prevDV = clampMoneyInt(lastCalc.totalDebtDV || 0);
  saveDB(`${getMonthKey()}/meta`);
  renderTabs();
  renderApp();
  showQuickToast(`⚡ Đã lấy tồn ngày ${lastDay}/${prevM}: ERP ${fmt(m.prevERP)}đ • DV ${fmt(m.prevDV)}đ`);
}

export function updDayMeta(day, field, val, el) {
  const dayN = parseStrictIntIndex(day);
  if (!Number.isInteger(dayN) || dayN < 1 || dayN > 31) return;
  if (field !== "note" && field !== "satSubmit" && field !== "nopN1_ERP" && field !== "nopN1_DV") return;
  if (blockIfDayLockedUI(dayN)) return;
  if (isStaffCloudAccount()) { blockIfStaffCloudAccount("Chỉnh sửa Mục IV (Công nợ / Tiền nộp N-1 / Ghi chú Quản lý)"); renderApp(); return; }
  const m = ensureMonth();
  const dRec = (m && m.days && hasOwn(m.days, String(dayN))) ? m.days[dayN] : null;
  if (!dRec) return;
  const fieldLabels = { note: "Ghi chú cuối ca", satSubmit: "Nộp tiền Thứ 7", nopN1_ERP: "Tiền nộp N-1 ERP", nopN1_DV: "Tiền nộp N-1 DV" };
  if (field === "note") {
    if ((typeof val === "object" && val !== null) || typeof val === "function" || typeof val === "symbol") return;
    let rawStr = "";
    try { rawStr = typeof val === "string" ? val : String(val ?? ""); } catch { rawStr = ""; }
    const nextNote = cleanTextCap(rawStr, 4000);
    if (dRec.note === nextNote) return;
    pushUndoState(`Sửa ${fieldLabels.note} (Ngày ${dayN})`, `meta-${dayN}-note`);
    dRec.note = nextNote;
  } else if (field === "satSubmit") {
    if (val !== "" && val !== "Có" && val !== "Không") return;
    if (dRec.satSubmit === val) return;
    pushUndoState(`Sửa ${fieldLabels.satSubmit} (Ngày ${dayN})`, `meta-${dayN}-satSubmit`);
    dRec.satSubmit = val;
  } else {
    const oldMetaVal = clampMoneyInt(dRec[field]);
    const parsed = el ? resolveCalcInput(el, val, oldMetaVal) : { changed: true, value: clampMoneyInt(val) };
    if (!parsed.changed) { setPendingFocusFid(null); return; }
    if (oldMetaVal === parsed.value) { consumePendingFocusIfNoRender(); return; }
    pushUndoState(`Sửa ${fieldLabels[field] || field} (Ngày ${dayN})`, `meta-${dayN}-${field}`);
    dRec[field] = parsed.value;
  }
  saveDB(`${getMonthKey()}/day/${dayN}`); if (field === "satSubmit") renderTabs(); safeRenderApp();
}
export function updSplit(day, side, idx, val) {
  const dayN = parseStrictIntIndex(day), idxN = parseStrictIntIndex(idx);
  if (!Number.isInteger(dayN) || dayN < 1 || dayN > 31 || (side !== "bm" && side !== "dv") || !Number.isInteger(idxN) || idxN < 0 || idxN > 8) return;
  if (blockIfDayLockedUI(dayN)) return;
  if (blockIfStaffCloudAccount("Chỉnh sửa chia mệnh giá nộp MB")) { renderApp(); return; }
  const m = ensureMonth();
  const dRec = (m && m.days && hasOwn(m.days, String(dayN))) ? m.days[dayN] : null;
  if (!dRec) return;
  const c = calcDay(dayN);
  const parsed = parseDenomQtyInput(val);
  const v = clampDenomQty(parsed.qty);
  const curRaw = side === "bm" ? c.splitBM[idxN] : c.splitDV[idxN];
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
  pushUndoState(`Chia mệnh giá ${fmt(DENOMS[idxN])}đ (${side === "bm" ? "BM" : "DV"})`, `sp-${dayN}-${side}-${idxN}`);
  freezeAutoDebtMerge(dRec, c);
  const safeSrcBM = (Array.isArray(dRec.splitBM) && dRec.splitBM.length === 9) ? dRec.splitBM : c.splitBM;
  const safeSrcDV = (Array.isArray(dRec.splitDV) && dRec.splitDV.length === 9) ? dRec.splitDV : c.splitDV;
  dRec.splitBM = Array.from({ length: 9 }, (_, i) => clampDenomQty(safeSrcBM[i]));
  dRec.splitDV = Array.from({ length: 9 }, (_, i) => clampDenomQty(safeSrcDV[i]));
  if (side === "bm") dRec.splitBM[idxN] = v;
  else dRec.splitDV[idxN] = v;
  saveDB(`${getMonthKey()}/day/${dayN}`); safeRenderApp();
}
export function autoFillRemainingToDV(day) {
  const dayN = parseStrictIntIndex(day);
  if (!Number.isInteger(dayN) || dayN < 1 || dayN > 31) return;
  if (blockIfDayLockedUI(dayN)) return;
  if (blockIfStaffCloudAccount("Chỉnh sửa chia mệnh giá nộp MB")) { renderApp(); return; }
  const m = ensureMonth();
  const dRec = (m && m.days && hasOwn(m.days, String(dayN))) ? m.days[dayN] : null;
  if (!dRec) return;
  pushUndoState(`Bù phần còn lại → DV (Ngày ${dayN})`, null, dayN);
  const c = calcDay(dayN);
  const bm = (Array.isArray(dRec.splitBM) && dRec.splitBM.length === 9)
    ? Array.from({ length: 9 }, (_, i) => clampDenomQty(dRec.splitBM[i]))
    : [...c.splitBM];
  freezeAutoDebtMerge(dRec, c);
  dRec.splitBM = bm;
  dRec.splitDV = Array.from({ length: 9 }, (_, i) => clampDenomQty((Number((c.splitPool || c.totalDenoms)[i]) || 0) - bm[i]));
  saveDB(`${getMonthKey()}/day/${dayN}`); renderApp();
}
// ngày đang TỰ ĐỘNG gộp công nợ vào phiếu nộp -> khi QL sửa chia tờ / khóa sổ thì chốt cứng "on" để phiếu không đổi kiểu.
export function freezeAutoDebtMerge(dRec, c) {
  if (dRec && c && c.debtMerged && dRec.debtMerge !== "on" && dRec.debtMerge !== "off") dRec.debtMerge = "on";
}
export function setDebtMergeMode(day, mode) {
  const dayN = parseStrictIntIndex(day);
  if (!Number.isInteger(dayN) || dayN < 1 || dayN > 31) return;
  if (mode !== "on" && mode !== "off") return;
  if (blockIfDayLockedUI(dayN)) return;
  if (blockIfStaffCloudAccount("Gộp công nợ vào giấy nộp tiền")) { renderApp(); return; }
  const m = ensureMonth();
  const dRec = (m && m.days && hasOwn(m.days, String(dayN))) ? m.days[dayN] : null;
  if (!dRec) return;
  pushUndoState(mode === "on" ? `Gộp công nợ N-1 vào giấy nộp (Ngày ${dayN})` : `Chỉ nộp tiền trong ngày (Ngày ${dayN})`, null, dayN);
  dRec.debtMerge = mode;
  dRec.splitBM = null; dRec.splitDV = null; // đổi kho tờ tiền -> chia lại tự động
  try { addDayActivityLog(dayN, mode === "on" ? "🔗 Gộp công nợ N-1/N-2 vào chia mệnh giá & giấy nộp" : "✂️ Chỉ chia tiền trong ngày (không gộp công nợ)"); } catch {}
  saveDB(`${getMonthKey()}/day/${dayN}`); renderApp();
  const c = calcDay(dayN);
  if (mode === "on" && c.debtMerged) showQuickToast(`🔗 Phiếu nộp Ngày ${dayN} = tiền ngày ${c.debtChainDays.join(", ")} • ERP ${fmt(c.splitTargetBM)}đ • DV ${fmt(c.splitTargetDV)}đ`);
}
// ngày nào đã được GỘP vào phiếu nộp của ngày sau (để không cộng 2 lần tiền nộp trong tổng tháng).
export function getDebtMergeCarriedMap(calcFn) {
  const out = {};
  const fn = typeof calcFn === "function" ? calcFn : calcDay;
  for (let i = 1; i <= 31; i++) {
    const c = fn(i);
    if (!c || !c.meta || !c.meta.valid || !c.debtMerged) continue;
    (c.debtChainAll || c.debtChainDays || []).forEach(pd => { if (pd !== i) out[pd] = i; });
  }
  return out;
}
export function resetSplit(day) {
  const dayN = parseStrictIntIndex(day);
  if (!Number.isInteger(dayN) || dayN < 1 || dayN > 31) return;
  if (blockIfDayLockedUI(dayN)) return;
  if (blockIfStaffCloudAccount("Đặt lại chia mệnh giá nộp MB")) { renderApp(); return; }
  const m = ensureMonth();
  const dRec = (m && m.days && hasOwn(m.days, String(dayN))) ? m.days[dayN] : null;
  if (!dRec) return;
  pushUndoState(`Đặt lại chia tiền (Ngày ${dayN})`, null, dayN);
  dRec.splitBM = null; dRec.splitDV = null;
  saveDB(`${getMonthKey()}/day/${dayN}`); renderApp();
}
export function invalidateMergeSplitIfInRange(mOrDay, dayOpt) {
  let m = mOrDay, dayNum = Number(dayOpt);
  if (typeof mOrDay === "number" || dayOpt === undefined) {
    dayNum = Number(mOrDay);
    m = ensureMonth();
  }
  if (!m || typeof m !== "object" || !Number.isFinite(dayNum)) return false;
  if (m.mergeSplitBM == null && m.mergeSplitDV == null) return false;
  const f = Number(m.mergeFrom) || 1;
  const t = Number(m.mergeTo) || 1;
  const lo = Math.min(f, t), hi = Math.max(f, t);
  if (dayNum < lo || dayNum > hi) return false;
  m.mergeSplitBM = null;
  m.mergeSplitDV = null;
  return true;
}
export function updMergeRange(field, val) {
  if (field !== "mergeFrom" && field !== "mergeTo") return;
  if (blockIfStaffCloudAccount("Thay đổi khoảng ngày nộp gộp MB")) { renderApp(); return; }
  const m = ensureMonth();
  const maxDay = new Date(currentYear, currentMonth, 0).getDate();
  const syncMergeRangeDom = (fVal, tVal) => {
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
  pushUndoState("Đổi khoảng ngày nộp gộp", "msp-bm-0", "meta");
  m.mergeFrom = nextFrom;
  m.mergeTo = nextTo;
  m.mergeSplitBM = null; m.mergeSplitDV = null;
  saveDB(`${getMonthKey()}/meta`); safeRenderApp();
}
export function resetMergeSplit() {
  if (blockIfStaffCloudAccount("Đặt lại chia tiền nộp gộp")) { renderApp(); return; }
  pushUndoState(`Đặt lại chia tiền gộp`, null, "meta");
  const m = ensureMonth();
  m.mergeSplitBM = null; m.mergeSplitDV = null;
  saveDB(`${getMonthKey()}/meta`); renderApp();
}
export function autoFillMergeRemainingToDV(f, t) {
  const fN = parseStrictIntIndex(f), tN = parseStrictIntIndex(t);
  if (!Number.isInteger(fN) || !Number.isInteger(tN) || fN < 1 || tN < 1 || fN > 31 || tN > 31) return;
  if (blockIfStaffCloudAccount("Chỉnh sửa chia tiền nộp gộp")) { renderApp(); return; }
  const maxDay = new Date(currentYear, currentMonth, 0).getDate();
  const lo = Math.max(1, Math.min(maxDay, Math.min(fN, tN)));
  const hi = Math.max(lo, Math.min(maxDay, Math.max(fN, tN)));
  pushUndoState(`Bù phần còn lại gộp → DV`, null, "meta");
  const m = ensureMonth();
  const avail = Array(9).fill(0);
  let targetBM = 0;
  for (let i = lo; i <= hi; i++) {
    const c = calcDay(i);
    if (!c.meta.valid) continue;
    targetBM += c.tongBM;
    for (let k = 0; k < 9; k++) avail[k] += c.totalDenoms[k];
  }
  const bm = (Array.isArray(m.mergeSplitBM) && m.mergeSplitBM.length === 9)
    ? Array.from({ length: 9 }, (_, i) => clampDenomQty(m.mergeSplitBM[i]))
    : autoSplit(avail, targetBM);
  m.mergeSplitBM = bm;
  m.mergeSplitDV = avail.map((v, i) => clampDenomQty(v - bm[i]));
  saveDB(`${getMonthKey()}/meta`); renderApp();
}
export function updMergeSplit(side, idx, val) {
  const idxN = parseStrictIntIndex(idx);
  if ((side !== "bm" && side !== "dv") || !Number.isInteger(idxN) || idxN < 0 || idxN > 8) return;
  if (blockIfStaffCloudAccount("Chỉnh sửa chia tiền nộp gộp")) { renderApp(); return; }
  const m = ensureMonth();
  const maxDay = new Date(currentYear, currentMonth, 0).getDate();
  const f = Math.max(1, Math.min(maxDay, Number(m.mergeFrom) || 1));
  const t = Math.max(f, Math.min(maxDay, Number(m.mergeTo) || f));
  const avail = Array(9).fill(0);
  let targetBM = 0;
  for (let i = f; i <= t; i++) {
    const c = calcDay(i);
    if (!c.meta.valid) continue;
    targetBM += c.tongBM;
    for (let k = 0; k < 9; k++) avail[k] += c.totalDenoms[k];
  }
  const bmArr = (Array.isArray(m.mergeSplitBM) && m.mergeSplitBM.length === 9) ? Array.from({ length: 9 }, (_, i) => clampDenomQty(m.mergeSplitBM[i])) : autoSplit(avail, targetBM);
  const dvArr = (Array.isArray(m.mergeSplitDV) && m.mergeSplitDV.length === 9) ? Array.from({ length: 9 }, (_, i) => clampDenomQty(m.mergeSplitDV[i])) : avail.map((v, i) => clampDenomQty(v - bmArr[i]));
  const parsed = parseDenomQtyInput(val);
  const v = clampDenomQty(parsed.qty);
  const curRaw = side === "bm" ? bmArr[idxN] : dvArr[idxN];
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
  pushUndoState(`Chia tiền gộp ${fmt(DENOMS[idxN])}đ (${side === "bm" ? "BM" : "DV"})`, `msp-${side}-${idxN}`, "meta");
  m.mergeSplitBM = bmArr;
  m.mergeSplitDV = dvArr;
  if (side === "bm") m.mergeSplitBM[idxN] = v;
  else m.mergeSplitDV[idxN] = v;
  saveDB(`${getMonthKey()}/meta`); safeRenderApp();
}
export function updMonthCfg(field, val) {
  if (blockIfStaffCloudAccount("Thay đổi Cài đặt đầu tháng")) { renderApp(); return; }
  if (isStaffProtected() && !monthSettingsUnlocked && !hasFullManagerPrivilege()) { uiAlert("Cài đặt đầu tháng đang khóa!"); renderApp(); return; }
  let nextVal;
  if (field === "defaultSatSubmit") {
    if (val !== "Có" && val !== "Không") { renderApp(); return; }
    nextVal = val;
  } else if (field === "depositorKey") {
    if (typeof val !== "string" || !hasOwn(getAllDepositorsMap(), val)) { renderApp(); return; }
    nextVal = val;
  } else if (field === "prevERP" || field === "prevDV") {
    if (typeof val !== "number" || !Number.isFinite(val)) { renderApp(); return; }
    nextVal = clampMoneyInt(val);
  } else if (field === "holidays") {
    if (!Array.isArray(val)) { renderApp(); return; }
    nextVal = Array.from(new Set(
      val.map(parseStrictIntIndex).filter(n => Number.isInteger(n) && n >= 1 && n <= 31)
    )).sort((a, b) => a - b);
  } else {
    return;
  }
  const m = ensureMonth();
  if (field === "holidays" ? (JSON.stringify(m.holidays) === JSON.stringify(nextVal)) : (m[field] === nextVal)) return;
  pushUndoState(`Sửa cài đặt đầu tháng`, null, "meta");
  m[field] = nextVal; saveDB(`${getMonthKey()}/meta`); renderTabs(); renderApp();
}
export function updMonthCfgMoney(field, val, el) {
  if (field !== "prevERP" && field !== "prevDV") return;
  if (blockIfStaffCloudAccount("Thay đổi Tồn tháng trước ERP/DV")) { renderApp(); return; }
  if (isStaffProtected() && !monthSettingsUnlocked && !hasFullManagerPrivilege()) {
    uiAlert("Cài đặt đầu tháng đang khóa — hãy bấm Mở khóa sửa trước!");
    if (el) el.value = fmt(Math.round(Number(ensureMonth()[field]) || 0));
    renderApp();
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
export function updHolidays(val) {
  if (blockIfStaffCloudAccount("Thay đổi danh sách ngày nghỉ lễ")) { renderApp(); return; }
  if (isStaffProtected() && !monthSettingsUnlocked && !hasFullManagerPrivilege()) { uiAlert("Cài đặt đầu tháng đang khóa!"); renderApp(); return; }
  let tokens;
  if (Array.isArray(val)) tokens = val;
  else if (typeof val === "string") tokens = val.split(/[,\s;/|]+/);
  else if (typeof val === "number") tokens = [val];
  else { renderApp(); return; }
  const m = ensureMonth();
  const nextHols = Array.from(new Set(
    tokens.map(parseStrictIntIndex).filter(n => Number.isInteger(n) && n >= 1 && n <= 31)
  )).sort((a, b) => a - b);
  const curHols = Array.isArray(m.holidays) ? m.holidays : [];
  if (JSON.stringify(nextHols) === JSON.stringify(curHols)) { renderApp(); return; }
  pushUndoState(`Sửa danh sách ngày nghỉ lễ`, null, "meta");
  m.holidays = nextHols;
  saveDB(`${getMonthKey()}/meta`); renderTabs(); renderApp();
}
