// @chunk reports
// Phần 2 của 11-card-claims.js (V22.0: tách để mỗi file dưới 450 dòng code). File này chỉ import từ file gốc, file gốc không import ngược lại.
import { getCloudNowMs } from "../core/cloud-clock.js";
import { getMonthKey } from "../core/01-core-dialogs-state.js";
import { saveDB } from "../core/01-save-db.js";
import { ensureMonth, isDayLocked } from "../core/02-month-day-calc.js";
import { setHtml } from "../core/safe-html.js";
import { isStaffCloudAccount } from "../core/session-role.js";
import { emitSignal } from "../core/signals.js";
import { getActiveStaffSelfEditIdx } from "../core/staff-self-edit.js";
import { uiAlert, uiConfirm } from "../core/ui-dialogs.js";
import { escXml } from "../core/ui-toast.js";
import { invalidateMergeSplitIfInRange } from "../core/merge-split.js";
import { BM_ROWS } from "../pure/app-constants.js";
import { cleanTextCap } from "../pure/data-sanitize.js";
import { getDayStaffName, getEffectiveStaffForDay } from "../pure/day-staff.js";
import { fmt } from "../pure/format-vn.js";
import { stripAccentsVN } from "../pure/report-text.js";
import { currentMonth, currentYear } from "../state/core.js";
import { cardPickCtx, setCardPickCtx } from "../state/reports-import.js";
import { openStaffErpUnlockModal } from "../session/06-get-staff-edit-block-reason.js";
import { getStaffEditBlockReason } from "../core/edit-guards.js";
import { blockIfStaffCloudAccount } from "../core/manager-guard.js";
import { addDayActivityLog } from "../core/activity-log.js";
import { clearMgrTouchedStaffOverlays } from "../core/cloud-marks.js";
import { ensureCardClaimsArr, fmtSharedTime } from "./00-reports-core-helpers.js";
import { getCardPickItems, getPendingCardClaimState } from "../pure/card-claims.js";
import { closeCardPickModal, ensureCardPickModalEl, renderCardPickActionCell, resolvePoolCardSuggestedSlot } from "./11-card-claims.js";
import { getCkAssignableSlots } from "./12-ckdv-claims.js";
import { mustEl } from "../core/dom.js";
import { addMgrNoteToConfirm } from "../core/late-report.js";

/** @param {number} dayNum @param {boolean} [onlyPending] @param {boolean} [onlyUnassigned] */
export function openCardPickModal(dayNum, onlyPending, onlyUnassigned) {
  if (isStaffCloudAccount() && getActiveStaffSelfEditIdx(getMonthKey(), dayNum) < 0) {
    openStaffErpUnlockModal(true);
    return;
  }
  const el = ensureCardPickModalEl();
  const isStaff = isStaffCloudAccount();
  setCardPickCtx({ dayNum, onlyPending: !!onlyPending, onlyUnassigned: !isStaff && !!onlyUnassigned, targetMk: getMonthKey() });
  const s = document.getElementById("cardPickSearch"); if (s) s.value = "";
  const op = document.getElementById("cardPickOnlyPending"); if (op) op.checked = !!onlyPending;
  const ou = document.getElementById("cardPickOnlyUnassigned"); if (ou) ou.checked = !isStaff && !!onlyUnassigned;
  renderCardPickModal();
  el.classList.add("open");
}
export function renderCardPickModal() {
  if (!cardPickCtx) return;
  const { dayNum } = cardPickCtx;
  const m = ensureMonth(); const d = m.days[dayNum];
  if (!d) return;
  const isStaff = isStaffCloudAccount();
  const mySlot = isStaff ? getActiveStaffSelfEditIdx(getMonthKey(), dayNum) : -1;
  const staffCardBlk = isStaff ? getStaffEditBlockReason(dayNum) : null;
  const locked = isDayLocked(dayNum) || !!staffCardBlk;
  const st = getPendingCardClaimState(d);
  const items = getCardPickItems(d);
  /** @param {number} s */
  const nameOf = s => (s >= 0 && s <= 8) ? getDayStaffName(m, dayNum, s) : "?";
  /**
   * @param {HniCardPickItem} it
   */
  const ownerLabel = it => it.poolOnly
    ? `${escXml((it.staffIdx >= 0 ? nameOf(it.staffIdx) : "") || it.ownerName || "Chưa rõ NV")}<br><small class="u-c-b45309">(chưa nạp vào bảng)</small>`
    : escXml(nameOf(Number(it.staffIdx)));
  /** @param {string} k */
  const labelOf = k => (BM_ROWS.find(r => r.key === k) || {}).label || k;

  const pendWrap = document.getElementById("cardPickPendWrap"); if (pendWrap) { pendWrap.hidden = isStaff; pendWrap.style.display = isStaff ? "none" : "flex"; }
  const unassWrap = document.getElementById("cardPickUnassignedWrap"); if (unassWrap) { unassWrap.hidden = isStaff; unassWrap.style.display = isStaff ? "none" : "flex"; }
  const actTh = document.getElementById("cardPickActTh"); if (actTh) actTh.textContent = isStaff ? "Nhận khoản / duyệt" : "Gán NV / duyệt";
  const btnUpCard = document.getElementById("btnReuploadCard");
  if (btnUpCard) { btnUpCard.style.display = isStaff ? "none" : ""; btnUpCard.disabled = locked; }

  const cardSr = d.sharedReports && d.sharedReports.card;
  const cardSrInfo = (!isStaff && cardSr && cardSr.uploadedAt)
    ? `<br>File Thẻ mới nhất: <strong>${escXml(cardSr.fileName || "Báo cáo Thẻ")}</strong> • Nạp lúc: <strong>${escXml(fmtSharedTime(cardSr.uploadedAt))}</strong>${cardSr.by ? ` bởi <strong>${escXml(cardSr.by)}</strong>` : ""}`
    : "";
  mustEl("cardPickTitle").textContent = `💳 Khoản thanh toán thẻ — Ngày ${dayNum}/${currentMonth}/${currentYear}`;
  setHtml(document.getElementById("cardPickSub"), isStaff
    ? (mySlot < 0 ? "Nhập Mã NV để chọn khoản của bạn." : `Tìm khoản thẻ do <strong>nhân viên khác lên hộ</strong> cho bạn rồi tích <strong>"Của tôi"</strong>: số tiền được tính tạm ngay vào phần chốt tiền của bạn (và trừ tạm khỏi người đang giữ). Quản lý sẽ duyệt sau để chốt chính thức.`)
    : `Chọn nhân viên ở ô <strong>«＋ Gán NV…»</strong> / <strong>«⇄ Chuyển NV…»</strong> (hoặc bấm <strong>＋ Nạp cho…</strong>) để gán trực tiếp vào bảng. Yêu cầu <strong>⏳ chờ duyệt</strong>: bấm <strong>✓ Duyệt</strong> hoặc <strong>✕ Từ chối</strong>.${cardSrInfo}`);

  const poolOnlyItems = items.filter(it => it && it.id && it.poolOnly);
  const batchBar = document.getElementById("cardPickBatchBar");
  if (batchBar) {
    if (!isStaff && poolOnlyItems.length > 0) {
      const poolSum = poolOnlyItems.reduce((s, it) => s + Math.round(Number(it.amount) || 0), 0);
      const matchedPool = poolOnlyItems.filter(it => {
        const s = resolvePoolCardSuggestedSlot(m, dayNum, it);
        return s >= 0 && !((st.byId[it.id] || []).some((/** @type {HniPendingCardClaim} */ c) => c.slot !== s));
      });
      batchBar.style.display = "flex";
      setHtml(batchBar, `<span>⏳ Còn <strong>${poolOnlyItems.length}</strong> khoản thẻ chưa nạp vào bảng (<strong>${fmt(poolSum)} đ</strong>)</span>`
        + (!locked && matchedPool.length ? `<button type="button" class="btn-blue btn-sm" data-act-click="managerAssignAllMatchedPoolCards(${dayNum})">📥 Nạp nhanh ${matchedPool.length} khoản theo tên thu ngân</button>` : ""));
    } else {
      batchBar.style.display = "none";
      setHtml(batchBar, "");
    }
  }

  const q = stripAccentsVN((document.getElementById("cardPickSearch")?.value || "").trim());
  let rows = items.filter(it => it && it.id);
  if (!isStaff && cardPickCtx.onlyPending) rows = rows.filter(it => st.byId[it.id]);
  if (!isStaff && cardPickCtx.onlyUnassigned) rows = rows.filter(it => it.poolOnly);
  if (q) rows = rows.filter((/** @type {HniCardPickItem} */ it) => {
    const hay = stripAccentsVN(`${it.detail || ""} ${labelOf(it.key)} ${nameOf(it.staffIdx)} ${it.ownerName || ""} ${Math.round(Number(it.amount) || 0)}`);
    return q.split(/\s+/).every(tk => hay.includes(tk.replace(/[.,]/g, "")) || hay.replace(/[.,]/g, "").includes(tk.replace(/[.,]/g, "")));
  });
  /** @param {HniCardPickItem} it */
  const rankOf = it => (st.byId[it.id] ? 4 : 0) + (isStaff ? ((Number(it.staffIdx) !== mySlot) ? 1 : 0) : (it.poolOnly ? 2 : 0));
  rows.sort((a, b) => rankOf(b) - rankOf(a));
  const assignSlots = isStaff ? [] : getCkAssignableSlots(m, dayNum);
  const tbody = document.getElementById("cardPickTbody");
  setHtml(tbody, rows.length ? rows.map((it, i) => {
    const claims = st.byId[it.id] || [];
    const owner = Number(it.staffIdx);
    const act = renderCardPickActionCell(m, d, dayNum, it, owner, claims, locked, isStaff, mySlot, nameOf, assignSlots);
    const rowCls = claims.length ? (claims.some(c => c.dup) ? "ck-row-dup" : "card-row-pending") : (isStaff && owner === mySlot ? "ck-row-mine" : "");
    return `<tr class="${rowCls}">
      <td class="center">${i + 1}</td>
      <td class="left">${escXml(labelOf(it.key))}</td>
      <td class="left u-ws-normal_wb-break-word">${escXml(it.detail || "(Không có mô tả)")}</td>
      <td><strong>${fmt(it.amount)}</strong></td>
      <td class="left">${ownerLabel(it)}</td>
      <td class="left">${act}</td>
    </tr>`;
  }).join("") : `<tr><td colspan="6" class="center u-p-16px_c-muted">${items.length ? "Không có khoản phù hợp." : "Chưa nạp báo cáo thanh toán thẻ cho ngày này."}</td></tr>`);
  const foot = document.getElementById("cardPickFooter");
  if (isStaff && mySlot >= 0) {
    const myClaims = st.list.filter(c => c.slot === mySlot);
    const sum = myClaims.filter(c => c.counted).reduce((a, c) => a + Math.round(Number(c.item.amount) || 0), 0);
    setHtml(foot, !myClaims.length ? "<span>Bạn chưa xin nhận khoản nào.</span>" : `<span>Bạn đang xin nhận <strong>${myClaims.length}</strong> khoản: <strong class="u-c-1d4ed8">${fmt(sum)} đ</strong> (đã tính tạm vào chốt tiền của bạn)</span><span class="u-c-b45309">⏳ Chờ Quản lý duyệt</span>`);
  } else {
    const ids = Object.keys(st.byId);
    const dup = Object.values(st.byId).filter(a => a.length > 1).length;
    const unassCnt = poolOnlyItems.length;
    setHtml(foot, `<span>⏳ Yêu cầu chờ duyệt: <strong>${ids.length}</strong> khoản${unassCnt ? ` • Chưa vào bảng: <strong class="u-c-b45309">${unassCnt}</strong>` : ""}${dup ? ` • <span class="u-c-b91c1c">⚠ ${dup} khoản bị 2 NV cùng xin</span>` : ""}</span><span>Tổng ${items.length} khoản thẻ trong ngày</span>`);
  }
}
/** @param {number} dayNum @param {string} id @param {HTMLElement} el */
export async function toggleMyCardClaim(dayNum, id, el) {
  const modalMk = (cardPickCtx && cardPickCtx.targetMk) ? cardPickCtx.targetMk : "";
  const targetMk = modalMk || getMonthKey();
  const revert = () => { if (el) el.checked = !el.checked; };
  if (modalMk && getMonthKey() !== modalMk) { revert(); closeCardPickModal(); return; }
  let m = ensureMonth(); let d = m.days[dayNum];
  const slot = getActiveStaffSelfEditIdx(targetMk, dayNum);
  if (!d) { revert(); return; }
  const blk = getStaffEditBlockReason(dayNum);
  if (blk) {
    revert();
    if (blk.code === "unverified") openStaffErpUnlockModal(true);
    else uiAlert(blk.msg);
    return;
  }
  if (slot < 0) { revert(); openStaffErpUnlockModal(true); return; }
  let it = getCardPickItems(d).find(x => x && x.id === id);
  if (!it || Number(it.staffIdx) === slot) { revert(); return; }
  ensureCardClaimsArr(d);
  const mine = d.cardClaims[slot].some(c => c.id === id);
  let amt = Math.round(Number(it.amount) || 0);
  let name = getDayStaffName(m, dayNum, slot);
  let ownerName = (Number(it.staffIdx) >= 0 ? getDayStaffName(m, dayNum, it.staffIdx) : "") || it.ownerName || "NV khác";
  if (!mine) {
    const others = (getPendingCardClaimState(d).byId[id] || []).filter((/** @type {HniPendingCardClaim} */ c) => c.slot !== slot);
    if (others.length) {
      const names = others.map((/** @type {HniPendingCardClaim} */ c) => { const stf = getEffectiveStaffForDay(m, dayNum, c.slot); return stf.name; }).join(", ");
      if (!(await uiConfirm(`⚠️ Nhân viên ${names} đã xin nhận khoản thẻ này:\n${fmt(amt)} đ • ${it.detail || ""}\n\nBạn có muốn thay đổi (xin nhận khoản này là của bạn) không?\nKhoản sẽ bị đánh dấu TRÙNG để Quản lý quyết định.`))) { revert(); return; }
      if (getMonthKey() !== targetMk) { revert(); closeCardPickModal(); return; }
      m = ensureMonth(); d = m.days[dayNum];
      if (!d) { revert(); return; }
      const postBlk = getStaffEditBlockReason(dayNum);
      if (postBlk) {
        revert();
        if (postBlk.code === "unverified") openStaffErpUnlockModal(true);
        else uiAlert(postBlk.msg);
        return;
      }
      if (getActiveStaffSelfEditIdx(targetMk, dayNum) !== slot) { revert(); return; }
      it = getCardPickItems(d).find(x => x && x.id === id);
      if (!it || Number(it.staffIdx) === slot) { revert(); renderCardPickModal(); return; }
      ensureCardClaimsArr(d);
      if (d.cardClaims[slot].some(c => c.id === id) !== mine) { revert(); renderCardPickModal(); return; }
      amt = Math.round(Number(it.amount) || 0);
      name = getDayStaffName(m, dayNum, slot);
      ownerName = (Number(it.staffIdx) >= 0 ? getDayStaffName(m, dayNum, it.staffIdx) : "") || it.ownerName || "NV khác";
    }
  }
  emitSignal("undoPoint", `${mine ? "Bỏ" : "Xin nhận"} khoản thẻ ${fmt(amt)}đ (${name})`, null, dayNum);
  const nowTs = getCloudNowMs();
  if (mine) d.cardClaims[slot] = d.cardClaims[slot].filter(c => c.id !== id);
  else d.cardClaims[slot].push({ id, from: Number(it.staffIdx), ts: nowTs });
  d.splitBM = null; d.splitDV = null;
  const mergeInv = !!invalidateMergeSplitIfInRange(dayNum);
  addDayActivityLog(dayNum, `💳 ${name} ${mine ? "bỏ xin nhận" : "xin nhận"} khoản thẻ ${fmt(amt)}đ do ${ownerName} lên hộ (chờ QL duyệt)`);
  const mkNow = getMonthKey();
  saveDB(mergeInv ? [`${mkNow}/day/${dayNum}`, `${mkNow}/meta`] : `${mkNow}/day/${dayNum}`);
  emitSignal("render");
  renderCardPickModal();
}
/**
 * @param {number} dayNum
 * @param {number} slot
 * @param {string} id
 * @param {boolean} approve
 * @param {boolean} noAsk
 */
export async function managerDecideCardClaim(dayNum, slot, id, approve, noAsk) {
  if (blockIfStaffCloudAccount("Duyệt khoản thẻ lên hộ")) return;
  const modalMk = (cardPickCtx && cardPickCtx.targetMk) ? cardPickCtx.targetMk : "";
  const targetMk = modalMk || getMonthKey();
  if (modalMk && getMonthKey() !== modalMk) { closeCardPickModal(); return; }
  let m = ensureMonth(); let d = m.days[dayNum];
  if (!d || isDayLocked(dayNum)) { uiAlert("Ngày đã khóa sổ — mở khóa trước khi duyệt."); return; }
  ensureCardClaimsArr(d);
  const claim = d.cardClaims[slot].find(c => c.id === id);
  if (!claim) return;
  const refreshAfterConfirm = () => {
    if (getMonthKey() !== targetMk) { closeCardPickModal(); return false; }
    m = ensureMonth(); d = m.days[dayNum];
    if (!d || isDayLocked(dayNum)) { uiAlert("Ngày đã khóa sổ — mở khóa trước khi duyệt."); return false; }
    ensureCardClaimsArr(d);
    if (!d.cardClaims[slot].some(c => c.id === id)) { renderCardPickModal(); return false; }
    return true;
  };
  let toName = getDayStaffName(m, dayNum, slot);
  let pickIt = getCardPickItems(d).find(x => x && x.id === id);
  if (pickIt && pickIt.poolOnly && Number(pickIt.staffIdx) !== slot) {
    // khoản chỉ có trong báo cáo chung (NV đứng tên chưa nạp) -> duyệt = đưa thẳng vào cột NV xin nhận
    let amt = Math.round(Number(pickIt.amount) || 0);
    let ownerTxt = (pickIt.staffIdx >= 0 ? getDayStaffName(m, dayNum, pickIt.staffIdx) : "") || pickIt.ownerName || "NV khác";
    if (approve) {
      if (!noAsk) {
        if (!(await uiConfirm(`Duyệt khoản thẻ ${fmt(amt)} đ (${ownerTxt} lên hộ, chưa nạp vào bảng) cho ${toName}?\n${pickIt.detail || ""}\n\n• Ô thẻ của ${toName} cộng ${fmt(amt)} đ\n• Khi ${ownerTxt} nạp báo cáo, khoản này tự bỏ qua (không tính 2 lần)`))) return;
        if (!refreshAfterConfirm()) return;
        pickIt = getCardPickItems(d).find(x => x && x.id === id);
        if (!pickIt || !pickIt.poolOnly || Number(pickIt.staffIdx) === slot) { renderCardPickModal(); return; }
        amt = Math.round(Number(pickIt.amount) || 0);
        ownerTxt = (pickIt.staffIdx >= 0 ? getDayStaffName(m, dayNum, pickIt.staffIdx) : "") || pickIt.ownerName || "NV khác";
        toName = getDayStaffName(m, dayNum, slot);
      }
      emitSignal("undoPoint", `Duyệt khoản thẻ ${fmt(amt)}đ → ${toName}`, null, dayNum);
      if (!Array.isArray(d.vals[pickIt.key])) d.vals[pickIt.key] = Array(9).fill(0);
      d.vals[pickIt.key][slot] = (Number(d.vals[pickIt.key][slot]) || 0) + amt;
      if (!Array.isArray(d.cardItems)) d.cardItems = [];
      d.cardItems.push({ id: pickIt.id, key: pickIt.key, staffIdx: slot, amount: amt, detail: pickIt.detail || "" });
      if (Array.isArray(d.cardPool)) {
        const cleanTo = cleanTextCap(toName, 60);
        d.cardPool.forEach(p => { if (p && p.id === id) { p.owner = slot; p.ownerName = cleanTo; } });
      }
      for (let s = 0; s < 9; s++) d.cardClaims[s] = d.cardClaims[s].filter(c => c.id !== id);
      clearMgrTouchedStaffOverlays(getMonthKey(), dayNum, [slot]);
      addDayActivityLog(dayNum, `✅ QL duyệt khoản thẻ ${fmt(amt)}đ (${ownerTxt} lên hộ) → ${toName}`);
    } else {
      if (!noAsk) {
        if (!(await uiConfirm(`Từ chối yêu cầu của ${toName} nhận khoản thẻ ${fmt(amt)} đ?`))) return;
        if (!refreshAfterConfirm()) return;
        toName = getDayStaffName(m, dayNum, slot);
      }
      emitSignal("undoPoint", `Từ chối khoản thẻ ${fmt(amt)}đ của ${toName}`, null, dayNum);
      d.cardClaims[slot] = d.cardClaims[slot].filter(c => c.id !== id);
      clearMgrTouchedStaffOverlays(getMonthKey(), dayNum, [slot]); // máy QL khác không gộp lại yêu cầu đã từ chối
      addMgrNoteToConfirm(d, slot, `Quản lý từ chối bạn nhận khoản thẻ ${fmt(amt)}đ`);
      addDayActivityLog(dayNum, `✕ QL từ chối ${toName} nhận khoản thẻ ${fmt(amt)}đ`);
    }
    d.splitBM = null; d.splitDV = null;
    const mergeInv = !!invalidateMergeSplitIfInRange(dayNum);
    const mkNow = getMonthKey();
    saveDB(mergeInv ? [`${mkNow}/day/${dayNum}`, `${mkNow}/meta`] : `${mkNow}/day/${dayNum}`); emitSignal("render"); renderCardPickModal();
    return;
  }
  let it = (d.cardItems || []).find(x => x && x.id === id);
  if (!it || Number(it.staffIdx) === slot) {
    d.cardClaims[slot] = d.cardClaims[slot].filter(c => c.id !== id);
    clearMgrTouchedStaffOverlays(getMonthKey(), dayNum, [slot]);
    saveDB(`${getMonthKey()}/day/${dayNum}`); emitSignal("render"); renderCardPickModal();
    return;
  }
  let amt = Math.round(Number(it.amount) || 0);
  let fromIdx = Number(it.staffIdx);
  let fromName = getDayStaffName(m, dayNum, fromIdx);
  if (approve) {
    if (!noAsk) {
      if (!(await uiConfirm(`Duyệt chuyển khoản thẻ ${fmt(amt)} đ từ ${fromName} sang ${toName}?\n${it.detail || ""}\n\n• Ô thẻ của ${fromName} tự trừ ${fmt(amt)} đ\n• Ô thẻ của ${toName} tự cộng ${fmt(amt)} đ`))) return;
      if (!refreshAfterConfirm()) return;
      it = (d.cardItems || []).find(x => x && x.id === id);
      if (!it || Number(it.staffIdx) === slot) {
        d.cardClaims[slot] = d.cardClaims[slot].filter(c => c.id !== id);
        clearMgrTouchedStaffOverlays(getMonthKey(), dayNum, [slot]);
        saveDB(`${getMonthKey()}/day/${dayNum}`); emitSignal("render"); renderCardPickModal();
        return;
      }
      amt = Math.round(Number(it.amount) || 0);
      fromIdx = Number(it.staffIdx);
      fromName = getDayStaffName(m, dayNum, fromIdx);
      toName = getDayStaffName(m, dayNum, slot);
    }
    emitSignal("undoPoint", `Duyệt khoản thẻ ${fmt(amt)}đ ${fromName} → ${toName}`, null, dayNum);
    const k = it.key;
    if (!Array.isArray(d.vals[k])) d.vals[k] = Array(9).fill(0);
    d.vals[k][fromIdx] = (Number(d.vals[k][fromIdx]) || 0) - amt;
    d.vals[k][slot] = (Number(d.vals[k][slot]) || 0) + amt;
    it.staffIdx = slot;
    if (Array.isArray(d.cardPool)) {
      const cleanTo = cleanTextCap(toName, 60);
      d.cardPool.forEach(p => { if (p && p.id === id) { p.owner = slot; p.ownerName = cleanTo; } });
    }
    // khoản đã có chủ mới -> mọi yêu cầu khác về khoản này hết hiệu lực
    for (let s = 0; s < 9; s++) d.cardClaims[s] = d.cardClaims[s].filter(c => c.id !== id);
    clearMgrTouchedStaffOverlays(getMonthKey(), dayNum, [fromIdx, slot]);
    addMgrNoteToConfirm(d, fromIdx, `Quản lý chuyển khoản thẻ ${fmt(amt)}đ của bạn sang ${toName}`);
    addMgrNoteToConfirm(d, slot, `Quản lý duyệt cho bạn khoản thẻ ${fmt(amt)}đ`);
    addDayActivityLog(dayNum, `✅ QL duyệt khoản thẻ ${fmt(amt)}đ: ${fromName} → ${toName}`);
  } else {
    if (!noAsk) {
      if (!(await uiConfirm(`Từ chối yêu cầu của ${toName} nhận khoản thẻ ${fmt(amt)} đ?\nKhoản vẫn thuộc ${fromName}.`))) return;
      if (!refreshAfterConfirm()) return;
      toName = getDayStaffName(m, dayNum, slot);
    }
    emitSignal("undoPoint", `Từ chối khoản thẻ ${fmt(amt)}đ của ${toName}`, null, dayNum);
    d.cardClaims[slot] = d.cardClaims[slot].filter(c => c.id !== id);
    clearMgrTouchedStaffOverlays(getMonthKey(), dayNum, [slot]); // V14.1
    addMgrNoteToConfirm(d, slot, `Quản lý từ chối bạn nhận khoản thẻ ${fmt(amt)}đ`);
    addDayActivityLog(dayNum, `✕ QL từ chối ${toName} nhận khoản thẻ ${fmt(amt)}đ (giữ cho ${fromName})`);
  }
  d.splitBM = null; d.splitDV = null;
  const mergeInv = !!invalidateMergeSplitIfInRange(dayNum);
  const mkNow = getMonthKey();
  saveDB(mergeInv ? [`${mkNow}/day/${dayNum}`, `${mkNow}/meta`] : `${mkNow}/day/${dayNum}`);
  emitSignal("render");
  renderCardPickModal();
}
// ô "Chỉ hiện khoản chờ duyệt" trong bảng chọn Thẻ.
/** @param {boolean} checked */
export function setCardPickOnlyPending(checked) {
  if (cardPickCtx) cardPickCtx.onlyPending = checked;
  renderCardPickModal();
}
