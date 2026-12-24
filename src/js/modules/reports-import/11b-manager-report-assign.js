// @chunk reports
import { emitSignal } from "../core/signals.js";
import { getMonthKey } from "../core/01-core-dialogs-state.js";
import { saveDB } from "../core/01-save-db.js";
import { ensureMonth, isDayLocked } from "../core/02-month-day-calc.js";
import { uiAlert, uiConfirm } from "../core/ui-dialogs.js";
import { showQuickToast } from "../core/ui-toast.js";
import { invalidateMergeSplitIfInRange } from "../core/merge-split.js";
import { getDayStaffName } from "../pure/day-staff.js";
import { fmt } from "../pure/format-vn.js";
import { setUploadContext } from "../state/core.js";
import { cardPickCtx } from "../state/reports-import.js";
import { blockIfStaffCloudAccount } from "../core/manager-guard.js";
import { addDayActivityLog } from "../core/activity-log.js";
import { addMgrNoteToConfirm } from "../core/late-report.js";
import { clearMgrTouchedStaffOverlays } from "../core/cloud-marks.js";
import { ensureCardClaimsArr } from "./00-reports-core-helpers.js";
import { getCardPickItems } from "../pure/card-claims.js";
import { openUploadModal } from "./01-upload-parse-files.js";
import { processUploadedReport } from "./09-process-uploaded-report-p2.js";
import { openCardPickModal, renderCardPickModal } from "./11-card-claims-p2.js";
import { applyCardAssignmentToDay, closeCardPickModal, getOtherCardClaimants, resolvePoolCardSuggestedSlot } from "./11-card-claims.js";

/** @param {boolean} checked */
export function setCardPickOnlyUnassigned(checked) {
  if (cardPickCtx) cardPickCtx.onlyUnassigned = !!checked;
  renderCardPickModal();
}

export function reuploadCardFromModal() {
  const dayNum = cardPickCtx ? cardPickCtx.dayNum : null;
  if (!dayNum) return;
  const targetMk = (cardPickCtx && cardPickCtx.targetMk) ? cardPickCtx.targetMk : "";
  if (targetMk && getMonthKey() !== targetMk) {
    closeCardPickModal();
    return;
  }
  if (isDayLocked(dayNum)) {
    uiAlert(`Ngày ${dayNum} đang khóa chỉnh sửa. Hãy mở khóa ngày trước khi Upload lại file Thẻ!`);
    return;
  }
  closeCardPickModal();
  openUploadModal(dayNum, "card");
}

// V25.1: NV đã chốt mà Quản lý gán / chuyển thẳng khoản thẻ thì NV thấy lời nhắn (giống khoản CK DV).
/** @param {HniMonth} m @param {HniDay} d @param {number} dayNum @param {{ amt?: number, fromIdx?: number, targetSlot?: number }} res */
function noteCardMove(m, d, dayNum, res) {
  const to = Number(res.targetSlot), from = Number(res.fromIdx), amt = fmt(res.amt || 0);
  if (from >= 0 && from <= 8) addMgrNoteToConfirm(d, from, `Quản lý chuyển khoản thẻ ${amt}đ của bạn sang ${getDayStaffName(m, dayNum, to)}`);
  addMgrNoteToConfirm(d, to, `Quản lý gán cho bạn khoản thẻ ${amt}đ`);
}

/** @param {number} dayNum @param {string} id @param {HTMLElement} el */
export async function managerAssignCard(dayNum, id, el) {
  const raw = el ? String(el.value || "") : "";
  if (el) el.value = "";
  if (raw === "") return;
  const slot = Number(raw);
  if (!Number.isInteger(slot) || slot < 0 || slot > 8) return;
  if (blockIfStaffCloudAccount("Gán khoản thẻ cho nhân viên")) return;

  const modalMk = (cardPickCtx && cardPickCtx.targetMk) ? cardPickCtx.targetMk : "";
  const targetMk = modalMk || getMonthKey();
  if (modalMk && getMonthKey() !== modalMk) { closeCardPickModal(); return; }

  let m = ensureMonth();
  let d = m.days[dayNum];
  if (!d || isDayLocked(dayNum)) { uiAlert(`🔒 Ngày ${dayNum} đang khóa chỉnh sửa — mở khóa trước khi gán khoản thẻ.`); return; }
  let pickIt = getCardPickItems(d).find(x => x && x.id === id);
  if (!pickIt) { renderCardPickModal(); return; }
  if (!pickIt.poolOnly && Number(pickIt.staffIdx) === slot) {
    showQuickToast(`ℹ️ Khoản này đang thuộc ${getDayStaffName(m, dayNum, slot)}`);
    return;
  }

  ensureCardClaimsArr(d);
  let amt = Math.round(Number(pickIt.amount) || 0);
  let toName = getDayStaffName(m, dayNum, slot);
  const otherClaimSlots = getOtherCardClaimants(d, id, slot);
  const needsConfirm = (!pickIt.poolOnly && Number(pickIt.staffIdx) >= 0) || otherClaimSlots.length > 0;
  if (needsConfirm) {
    let msg = "";
    if (!pickIt.poolOnly && Number(pickIt.staffIdx) >= 0) {
      const fromName = getDayStaffName(m, dayNum, Number(pickIt.staffIdx));
      msg = `Chuyển khoản thẻ ${fmt(amt)} đ từ ${fromName} sang ${toName}?\n${pickIt.detail || ""}\n\n• Ô thẻ của ${fromName} tự trừ ${fmt(amt)} đ\n• Ô thẻ của ${toName} tự cộng ${fmt(amt)} đ`;
    } else {
      const reqNames = otherClaimSlots.map(s => getDayStaffName(m, dayNum, s)).join(", ");
      msg = `⚠️ ${reqNames} đang xin nhận khoản thẻ ${fmt(amt)} đ này.\nVẫn gán thẳng cho ${toName}?\n${pickIt.detail || ""}`;
    }
    if (!(await uiConfirm(msg))) return;
    if (getMonthKey() !== targetMk) { closeCardPickModal(); return; }
    m = ensureMonth(); d = m.days[dayNum];
    if (!d || isDayLocked(dayNum)) { uiAlert(`🔒 Ngày ${dayNum} đang khóa chỉnh sửa.`); return; }
    pickIt = getCardPickItems(d).find(x => x && x.id === id);
    if (!pickIt || (!pickIt.poolOnly && Number(pickIt.staffIdx) === slot)) { renderCardPickModal(); return; }
    toName = getDayStaffName(m, dayNum, slot);
    amt = Math.round(Number(pickIt.amount) || 0);
  }

  const fromLabel = (!pickIt.poolOnly && Number(pickIt.staffIdx) >= 0) ? getDayStaffName(m, dayNum, Number(pickIt.staffIdx)) : "";
  emitSignal("undoPoint", `QL gán khoản thẻ ${fmt(amt)}đ → ${toName}`, null, dayNum);
  const res = applyCardAssignmentToDay(m, d, dayNum, id, slot);
  if (!res.ok) return;
  d.splitBM = null;
  d.splitDV = null;
  const mergeInv = !!invalidateMergeSplitIfInRange(dayNum);
  const mkNow = getMonthKey();
  clearMgrTouchedStaffOverlays(mkNow, dayNum, res.touchedSlots || []);
  noteCardMove(m, d, dayNum, res);
  addDayActivityLog(dayNum, fromLabel
    ? `💳 QL chuyển khoản thẻ ${fmt(res.amt)}đ: ${fromLabel} → ${toName}`
    : `💳 QL gán khoản thẻ ${fmt(res.amt)}đ → ${toName}`);
  saveDB(mergeInv ? [`${mkNow}/day/${dayNum}`, `${mkNow}/meta`] : `${mkNow}/day/${dayNum}`);
  emitSignal("render");
  renderCardPickModal();
  showQuickToast(fromLabel ? `✅ Đã chuyển khoản thẻ ${fmt(res.amt)}đ sang ${toName}` : `✅ Đã gán khoản thẻ ${fmt(res.amt)}đ cho ${toName}`);
}

/** @param {number} dayNum @param {string} id @param {number} targetSlot */
export async function managerQuickAssignPoolCard(dayNum, id, targetSlot) {
  const slot = Number(targetSlot);
  if (!Number.isInteger(slot) || slot < 0 || slot > 8) return;
  if (blockIfStaffCloudAccount("Gán nhanh khoản thẻ cho nhân viên")) return;
  const modalMk = (cardPickCtx && cardPickCtx.targetMk) ? cardPickCtx.targetMk : "";
  const targetMk = modalMk || getMonthKey();
  if (modalMk && getMonthKey() !== modalMk) { closeCardPickModal(); return; }

  let m = ensureMonth();
  let d = m.days[dayNum];
  if (!d || isDayLocked(dayNum)) { uiAlert(`🔒 Ngày ${dayNum} đang khóa chỉnh sửa.`); return; }
  let pickIt = getCardPickItems(d).find(x => x && x.id === id);
  if (!pickIt || !pickIt.poolOnly) { renderCardPickModal(); return; }

  let toName = getDayStaffName(m, dayNum, slot);
  const amt = Math.round(Number(pickIt.amount) || 0);
  const otherClaimSlots = getOtherCardClaimants(d, id, slot);
  if (otherClaimSlots.length) {
    const reqNames = otherClaimSlots.map(s => getDayStaffName(m, dayNum, s)).join(", ");
    if (!(await uiConfirm(`⚠️ ${reqNames} đang xin nhận khoản thẻ ${fmt(amt)} đ này.\nVẫn nạp cho ${toName}?`))) return;
    if (getMonthKey() !== targetMk) { closeCardPickModal(); return; }
    m = ensureMonth(); d = m.days[dayNum];
    if (!d || isDayLocked(dayNum)) { uiAlert(`🔒 Ngày ${dayNum} đang khóa chỉnh sửa.`); return; }
    pickIt = getCardPickItems(d).find(x => x && x.id === id);
    if (!pickIt || !pickIt.poolOnly) { renderCardPickModal(); return; }
    toName = getDayStaffName(m, dayNum, slot);
  }

  emitSignal("undoPoint", `QL gán khoản thẻ ${fmt(amt)}đ → ${toName}`, null, dayNum);
  const res = applyCardAssignmentToDay(m, d, dayNum, id, slot);
  if (!res.ok) return;
  d.splitBM = null;
  d.splitDV = null;
  const mergeInv = !!invalidateMergeSplitIfInRange(dayNum);
  const mkNow = getMonthKey();
  clearMgrTouchedStaffOverlays(mkNow, dayNum, res.touchedSlots || []);
  noteCardMove(m, d, dayNum, res);
  addDayActivityLog(dayNum, `💳 QL nạp khoản thẻ ${fmt(res.amt)}đ → ${toName}`);
  saveDB(mergeInv ? [`${mkNow}/day/${dayNum}`, `${mkNow}/meta`] : `${mkNow}/day/${dayNum}`);
  emitSignal("render");
  renderCardPickModal();
  showQuickToast(`✅ Đã gán ${fmt(res.amt)}đ vào ô thẻ của ${toName}`);
}

/** @param {number} dayNum */
export async function managerAssignAllMatchedPoolCards(dayNum) {
  if (blockIfStaffCloudAccount("Nạp nhanh các khoản thẻ theo tên thu ngân")) return;
  const modalMk = (cardPickCtx && cardPickCtx.targetMk) ? cardPickCtx.targetMk : "";
  const targetMk = modalMk || getMonthKey();
  if (modalMk && getMonthKey() !== modalMk) { closeCardPickModal(); return; }

  /** @param {HniMonth} mObj @param {HniDay} dObj */
  const collectMatches = (mObj, dObj) => {
    /** @type {{ id: any; slot: any; amt: number }[]} */
    const out = [];
    getCardPickItems(dObj).forEach(it => {
      if (!it || !it.id || !it.poolOnly) return;
      const s = resolvePoolCardSuggestedSlot(mObj, dayNum, it);
      if (s < 0 || getOtherCardClaimants(dObj, it.id, s).length > 0) return;
      out.push({ id: it.id, slot: s, amt: Math.round(Number(it.amount) || 0) });
    });
    return out;
  };

  let m = ensureMonth();
  let d = m.days[dayNum];
  if (!d || isDayLocked(dayNum)) { uiAlert(`🔒 Ngày ${dayNum} đang khóa chỉnh sửa.`); return; }
  let matched = collectMatches(m, d);
  if (!matched.length) {
    uiAlert("Không có khoản thẻ chưa vào bảng nào khớp tên nhân viên (hoặc đang có NV khác xin nhận). Hãy gán thủ công từng dòng ở ô «＋ Gán NV…».");
    return;
  }

  const bySlot = new Map();
  matched.forEach(x => {
    const cur = bySlot.get(x.slot) || { count: 0, total: 0 };
    cur.count++;
    cur.total += x.amt;
    bySlot.set(x.slot, cur);
  });
  const lines = Array.from(bySlot.entries())
    .sort((a, b) => a[0] - b[0])
    .map(([s, info]) => `• ${getDayStaffName(m, dayNum, s)}: ${info.count} khoản (${fmt(info.total)} đ)`);
  if (!(await uiConfirm(`Nạp nhanh ${matched.length} khoản thẻ chưa vào bảng theo tên thu ngân?\n\n${lines.join("\n")}\n\nCác khoản sẽ tự cộng vào ô thẻ tương ứng của từng nhân viên.`))) return;
  if (getMonthKey() !== targetMk) { closeCardPickModal(); return; }

  m = ensureMonth(); d = m.days[dayNum];
  if (!d || isDayLocked(dayNum)) { uiAlert(`🔒 Ngày ${dayNum} đang khóa chỉnh sửa.`); return; }
  matched = collectMatches(m, d);
  if (!matched.length) { renderCardPickModal(); return; }

  emitSignal("undoPoint", `QL nạp nhanh ${matched.length} khoản thẻ theo thu ngân (Ngày ${dayNum})`, null, dayNum);
  const allTouched = new Set();
  let appliedN = 0;
  let appliedSum = 0;
  matched.forEach(x => {
    const res = applyCardAssignmentToDay(m, d, dayNum, x.id, x.slot);
    if (res.ok) {
      noteCardMove(m, d, dayNum, res);
      appliedN++;
      appliedSum += res.amt || 0;
      (res.touchedSlots || []).forEach(s => allTouched.add(s));
    }
  });
  if (!appliedN) return;
  d.splitBM = null;
  d.splitDV = null;
  const mergeInv = !!invalidateMergeSplitIfInRange(dayNum);
  const mkNow = getMonthKey();
  clearMgrTouchedStaffOverlays(mkNow, dayNum, Array.from(allTouched));
  addDayActivityLog(dayNum, `💳 QL nạp nhanh ${appliedN} khoản thẻ theo thu ngân (${fmt(appliedSum)}đ)`);
  saveDB(mergeInv ? [`${mkNow}/day/${dayNum}`, `${mkNow}/meta`] : `${mkNow}/day/${dayNum}`);
  emitSignal("render");
  renderCardPickModal();
  showQuickToast(`✅ Đã nạp ${appliedN} khoản thẻ (${fmt(appliedSum)}đ) vào bảng`);
}

/** @param {number} dayNum @param {string} id */
export async function managerUnassignCardItem(dayNum, id) {
  if (blockIfStaffCloudAccount("Gỡ khoản thẻ khỏi nhân viên")) return;
  const modalMk = (cardPickCtx && cardPickCtx.targetMk) ? cardPickCtx.targetMk : "";
  const targetMk = modalMk || getMonthKey();
  if (modalMk && getMonthKey() !== modalMk) { closeCardPickModal(); return; }

  let m = ensureMonth();
  let d = m.days[dayNum];
  if (!d || isDayLocked(dayNum)) { uiAlert(`🔒 Ngày ${dayNum} đang khóa chỉnh sửa.`); return; }
  let it = (Array.isArray(d.cardItems) ? d.cardItems : []).find(x => x && x.id === id);
  if (!it) { renderCardPickModal(); return; }

  let fromIdx = Number(it.staffIdx);
  let amt = Math.round(Number(it.amount) || 0);
  let fromName = (fromIdx >= 0 && fromIdx <= 8) ? getDayStaffName(m, dayNum, fromIdx) : "nhân viên";
  if (!(await uiConfirm(`Gỡ khoản thẻ ${fmt(amt)} đ khỏi ${fromName} về lại danh sách chưa gán?\n${it.detail || ""}\n\nÔ thẻ của ${fromName} tự trừ ${fmt(amt)} đ.`))) return;
  if (getMonthKey() !== targetMk) { closeCardPickModal(); return; }

  m = ensureMonth(); d = m.days[dayNum];
  if (!d || isDayLocked(dayNum)) { uiAlert(`🔒 Ngày ${dayNum} đang khóa chỉnh sửa.`); return; }
  it = (Array.isArray(d.cardItems) ? d.cardItems : []).find(x => x && x.id === id);
  if (!it) { renderCardPickModal(); return; }
  fromIdx = Number(it.staffIdx);
  amt = Math.round(Number(it.amount) || 0);
  fromName = (fromIdx >= 0 && fromIdx <= 8) ? getDayStaffName(m, dayNum, fromIdx) : "nhân viên";

  emitSignal("undoPoint", `QL gỡ khoản thẻ ${fmt(amt)}đ khỏi ${fromName}`, null, dayNum);
  if (fromIdx >= 0 && fromIdx <= 8 && Array.isArray(d.vals[it.key])) {
    d.vals[it.key][fromIdx] = (Number(d.vals[it.key][fromIdx]) || 0) - amt;
  }
  d.cardItems = d.cardItems.filter(x => x && x.id !== id);

  if (!Array.isArray(d.cardPool)) d.cardPool = [];
  const poolHit = d.cardPool.find(p => p && p.id === id);
  if (poolHit) {
    poolHit.owner = -1;
    poolHit.ownerName = "";
  } else {
    d.cardPool.push({ id: it.id, key: it.key, owner: -1, ownerName: "", amount: amt, detail: it.detail || "" });
  }

  ensureCardClaimsArr(d);
  const touchedSlots = new Set();
  if (fromIdx >= 0 && fromIdx <= 8) touchedSlots.add(fromIdx);
  for (let s = 0; s < 9; s++) {
    if (d.cardClaims[s].some(c => c && c.id === id)) {
      touchedSlots.add(s);
      d.cardClaims[s] = d.cardClaims[s].filter(c => c && c.id !== id);
    }
  }

  d.splitBM = null;
  d.splitDV = null;
  const mergeInv = !!invalidateMergeSplitIfInRange(dayNum);
  const mkNow = getMonthKey();
  clearMgrTouchedStaffOverlays(mkNow, dayNum, Array.from(touchedSlots));
  addMgrNoteToConfirm(d, fromIdx, `Quản lý gỡ khoản thẻ ${fmt(amt)}đ khỏi bạn`);
  addDayActivityLog(dayNum, `💳 QL gỡ khoản thẻ ${fmt(amt)}đ khỏi ${fromName} (chờ gán lại)`);
  saveDB(mergeInv ? [`${mkNow}/day/${dayNum}`, `${mkNow}/meta`] : `${mkNow}/day/${dayNum}`);
  emitSignal("render");
  renderCardPickModal();
  showQuickToast(`✅ Đã gỡ khoản thẻ ${fmt(amt)}đ khỏi ${fromName}`);
}

/** @param {number} dayNum @param {string} type */
export async function managerApplyLatestSharedReport(dayNum, type) {
  if (blockIfStaffCloudAccount("Lấy báo cáo mới nhất trong ngày")) return;
  if (isDayLocked(dayNum)) {
    uiAlert(`🔒 Ngày ${dayNum} đang khóa chỉnh sửa — mở khóa trước khi áp dụng báo cáo.`);
    return;
  }
  const m = ensureMonth();
  const d = m.days[dayNum];
  const rep = d && d.sharedReports && d.sharedReports[type];
  if (!rep || !rep.text) {
    if (type === "card" && ((Array.isArray(d?.cardItems) && d.cardItems.length > 0) || (Array.isArray(d?.cardPool) && d.cardPool.length > 0))) {
      openCardPickModal(dayNum, false);
      return;
    }
    uiAlert("Chưa có báo cáo chung mới nhất nào được đẩy lên cho ngày này.");
    return;
  }
  const pasteEl = document.getElementById("reportPasteArea");
  if (!pasteEl) return;
  setUploadContext({ day: dayNum, type, fileName: rep.fileName || "", fromFile: true, fromShared: true, targetMk: getMonthKey() });
  pasteEl.value = rep.text;
  try {
    await processUploadedReport();
  } finally {
    const ta = document.getElementById("reportPasteArea");
    if (ta) ta.value = "";
  }
}
