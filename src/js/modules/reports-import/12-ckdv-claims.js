// @chunk reports
import { getMonthKey } from "../core/01-core-dialogs-state.js";
import { saveDB } from "../core/01-save-db.js";
import { ensureMonth, isDayLocked } from "../core/02-month-day-calc.js";
import { appendHtml, setHtml } from "../core/safe-html.js";
import { isStaffCloudAccount } from "../core/session-role.js";
import { emitSignal } from "../core/signals.js";
import { getActiveStaffSelfEditIdx } from "../core/staff-self-edit.js";
import { uiAlert, uiConfirm } from "../core/ui-dialogs.js";
import { escXml, showQuickToast } from "../core/ui-toast.js";
import { invalidateMergeSplitIfInRange } from "../core/merge-split.js";
import { buildCkItemIdMap } from "../pure/ckdv-merge.js";
import { getDayStaffName, getEffectiveStaffForDay } from "../pure/day-staff.js";
import { fmt, fmtSigned } from "../pure/format-vn.js";
import { isConfiguredSlot, stripAccentsVN } from "../pure/report-text.js";
import { isCrmDepositAcc } from "../pure/report-bank-text.js";
import { hasStaffDayData } from "../core/staff-day-status.js";
import { currentMonth, currentYear } from "../state/core.js";
import { activeCkDvDetailDay, ckDvOnlyUnclaimedFilter, setCkDvOnlyUnclaimedFilter } from "../state/reports-import.js";
import { openStaffErpUnlockModal } from "../session/06-get-staff-edit-block-reason.js";
import { getStaffEditBlockReason } from "../core/edit-guards.js";
import { blockIfStaffCloudAccount } from "../core/manager-guard.js";
import { addDayActivityLog } from "../core/activity-log.js";
import { clearMgrTouchedStaffOverlays } from "../core/cloud-marks.js";
import { ensureCkClaimsArr } from "./00-reports-core-helpers.js";
import { countCkDvTxDuplicates, dedupeCkDvReportItems, findCkItemById, getCkClaimantsMap } from "../core/report-queries.js";
import { compileSearchTokens } from "./10-month-search-card-detail.js";
import { mustEl } from "../core/dom.js";
import { addMgrNoteToConfirm } from "../core/late-report.js";

// ==================== NV TÍCH CHỌN KHOẢN CK DV CỦA MÌNH ====================
export function getCkDvActionTargetMk() {
  const el = document.getElementById("ckDvDetailModal");
  if (el && el.classList && el.classList.contains("open") && el.dataset && el.dataset.targetMk) {
    return el.dataset.targetMk;
  }
  return "";
}
/** @param {number} dayNum */
export async function managerDedupeCkDv(dayNum) {
  if (blockIfStaffCloudAccount("Gỡ khoản CK DV trùng mã giao dịch")) return;
  const modalMk = getCkDvActionTargetMk();
  const targetMk = modalMk || getMonthKey();
  if (modalMk && getMonthKey() !== modalMk) return;
  let m = ensureMonth(); let d = m.days[dayNum];
  if (!d || !d.ckDvReport) return;
  if (isDayLocked(dayNum)) { uiAlert("Ngày đã khóa sổ — mở khóa trước khi sửa."); return; }
  const n = countCkDvTxDuplicates(d.ckDvReport.items);
  if (!n) { showQuickToast("✅ Báo cáo CK DV không có khoản trùng mã giao dịch"); return; }
  if (!(await uiConfirm(`Gỡ ${n} dòng trùng mã giao dịch (bút toán) trong Báo cáo CK DV ngày ${dayNum}?\n\nMỗi mã bút toán chỉ giữ 1 dòng. Khoản NV đã chọn ở dòng trùng sẽ chuyển sang dòng giữ lại.`))) return;
  if (getMonthKey() !== targetMk) return;
  m = ensureMonth(); d = m.days[dayNum];
  if (!d || !d.ckDvReport) { renderCkDvDetailModal(); return; }
  if (isDayLocked(dayNum)) { uiAlert("Ngày đã khóa sổ — mở khóa trước khi sửa."); return; }
  const nNow = countCkDvTxDuplicates(d.ckDvReport.items);
  if (!nNow) { renderCkDvDetailModal(); showQuickToast("✅ Báo cáo CK DV không có khoản trùng mã giao dịch"); return; }
  emitSignal("undoPoint", `Gỡ ${nNow} khoản CK DV trùng mã (Ngày ${dayNum})`, null, dayNum);
  const r = dedupeCkDvReportItems(d);
  d.splitBM = null; d.splitDV = null;
  const mergeInv = !!invalidateMergeSplitIfInRange(dayNum);
  if (r.changedSlots && r.changedSlots.length) clearMgrTouchedStaffOverlays(targetMk, dayNum, r.changedSlots);
  addDayActivityLog(dayNum, `🏦 Gỡ ${r.removed} khoản CK DV trùng mã giao dịch (−${fmt(r.removedAmt)}đ) → BC ${fmt(d.ckDvReport.total)}đ`);
  saveDB(mergeInv ? [`${targetMk}/day/${dayNum}`, `${targetMk}/meta`] : `${targetMk}/day/${dayNum}`);
  emitSignal("render");
  renderCkDvDetailModal();
  showQuickToast(`✅ Đã gỡ ${r.removed} khoản trùng — BC CK DV: ${fmt(d.ckDvReport.total)} đ`);
}
/** @param {boolean} checked */
export function setCkDvOnlyUnclaimed(checked) {
  setCkDvOnlyUnclaimedFilter(!!checked);
  renderCkDvDetailModal();
}

// Quản lý gán (hoặc chuyển) 1 khoản CK DV cho nhân viên — ô CK DV của NV tự cộng / trừ theo
/** @param {HniMonth} m @param {number} dayNum */
export function getCkAssignableSlots(m, dayNum) {
  const out = [];
  for (let s = 0; s < 9; s++) {
    if (hasStaffDayData(dayNum, s) || isConfiguredSlot(getEffectiveStaffForDay(m, dayNum, s))) out.push(s);
  }
  return out.length ? out : [0, 1, 2, 3, 4, 5, 6, 7, 8];
}
/** @param {number} dayNum @param {string} id @param {HTMLElement} el */
export async function managerAssignCk(dayNum, id, el) {
  const raw = el ? String(el.value || "") : "";
  if (el) el.value = "";
  if (raw === "") return;
  const slot = Number(raw);
  if (isNaN(slot)) return;
  if (blockIfStaffCloudAccount("Gán khoản CK DV cho nhân viên")) return;
  const modalMk = getCkDvActionTargetMk();
  const targetMk = modalMk || getMonthKey();
  if (modalMk && getMonthKey() !== modalMk) return;
  let m = ensureMonth(); let d = m.days[dayNum];
  if (!d || slot < 0 || slot > 8) return;
  if (isDayLocked(dayNum)) { uiAlert("🔒 Ngày đã khóa sổ — mở khóa trước khi gán khoản."); return; }
  let it = findCkItemById(d, id);
  if (!it) return;
  ensureCkClaimsArr(d);
  let amt = Math.round(Number(it.amount) || 0);
  let name = getDayStaffName(m, dayNum, slot);
  if (d.ckClaims[slot].includes(id)) { showQuickToast(`ℹ️ Khoản ${fmt(amt)}đ đã là của ${name}`); return; }
  let others = (getCkClaimantsMap(d)[id] || []).filter((/** @type {number} */ s) => s !== slot);
  if (others.length) {
    const names = others.map((/** @type {string} */ s) => getDayStaffName(m, dayNum, s)).join(", ");
    if (!(await uiConfirm(`Khoản ${fmt(amt)} đ đang thuộc ${names}.\nChuyển khoản này sang ${name}?\n\nÔ CK DV của ${names} tự trừ ${fmt(amt)} đ, của ${name} tự cộng ${fmt(amt)} đ.`))) return;
    if (getMonthKey() !== targetMk) return;
    m = ensureMonth(); d = m.days[dayNum];
    if (!d || isDayLocked(dayNum)) { uiAlert("🔒 Ngày đã khóa sổ — mở khóa trước khi gán khoản."); return; }
    it = findCkItemById(d, id);
    if (!it) { renderCkDvDetailModal(); return; }
    ensureCkClaimsArr(d);
    amt = Math.round(Number(it.amount) || 0);
    name = getDayStaffName(m, dayNum, slot);
    if (d.ckClaims[slot].includes(id)) { renderCkDvDetailModal(); showQuickToast(`ℹ️ Khoản ${fmt(amt)}đ đã là của ${name}`); return; }
    others = (getCkClaimantsMap(d)[id] || []).filter((/** @type {number} */ s) => s !== slot);
  }
  emitSignal("undoPoint", `QL gán khoản CK DV ${fmt(amt)}đ cho ${name}`, null, dayNum);
  if (!Array.isArray(d.vals.ck_dv)) d.vals.ck_dv = Array(9).fill(0);
  others.forEach((/** @type {number} */ s) => {
    d.ckClaims[s] = d.ckClaims[s].filter(x => x !== id);
    d.vals.ck_dv[s] = Math.max(0, Math.round(Number(d.vals.ck_dv[s]) || 0) - amt);
  });
  d.ckClaims[slot].push(id);
  d.vals.ck_dv[slot] = Math.max(0, Math.round(Number(d.vals.ck_dv[slot]) || 0) + amt);
  d.splitBM = null; d.splitDV = null;
  const mergeInv = !!invalidateMergeSplitIfInRange(dayNum);
  const mkNow = getMonthKey();
  clearMgrTouchedStaffOverlays(mkNow, dayNum, [...others, slot]);
  others.forEach((/** @type {number} */ s) => addMgrNoteToConfirm(d, s, `Quản lý chuyển khoản CK DV ${fmt(amt)}đ của bạn sang ${name}`));
  addMgrNoteToConfirm(d, slot, `Quản lý gán cho bạn khoản CK DV ${fmt(amt)}đ`);
  addDayActivityLog(dayNum, `🏦 QL gán khoản CK DV ${fmt(amt)}đ (${it.ref || it.date || ""})${others.length ? " từ " + others.map((/** @type {string} */ s) => getDayStaffName(m, dayNum, s)).join(", ") : ""} → ${name}`);
  saveDB(mergeInv ? [`${mkNow}/day/${dayNum}`, `${mkNow}/meta`] : `${mkNow}/day/${dayNum}`);
  emitSignal("render");
  renderCkDvDetailModal();
}
/** @param {number} dayNum @param {string} id @param {HTMLElement} el */
export async function toggleMyCkClaim(dayNum, id, el) {
  const modalMk = getCkDvActionTargetMk();
  const targetMk = modalMk || getMonthKey();
  const revert = () => { if (el) el.checked = !el.checked; };
  if (modalMk && getMonthKey() !== modalMk) { revert(); return; }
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
  let it = findCkItemById(d, id);
  if (!it) { revert(); return; }
  ensureCkClaimsArr(d);
  let amt = Math.round(Number(it.amount) || 0);
  const mine = d.ckClaims[slot].includes(id);
  let name = getDayStaffName(m, dayNum, slot);
  if (!mine) {
    const others = (getCkClaimantsMap(d)[id] || []).filter((/** @type {string} */ s) => s !== slot);
    if (others.length) {
      const names = others.map((/** @type {string} */ s) => { const st = getEffectiveStaffForDay(m, dayNum, s); return st.name; }).join(", ");
      if (!(await uiConfirm(`⚠️ Nhân viên ${names} đã xác nhận khoản này là của họ:\n${fmt(amt)} đ • ${it.date || ""} • ${it.desc || ""}\n\nBạn có muốn thay đổi (nhận khoản này là của bạn) không?\nKhoản sẽ bị đánh dấu TRÙNG để Quản lý quyết định cuối cùng.`))) { revert(); return; }
      if (getMonthKey() !== targetMk) { revert(); return; }
      m = ensureMonth(); d = m.days[dayNum];
      if (!d) { revert(); return; }
      const postBlk = getStaffEditBlockReason(dayNum);
      if (postBlk) {
        revert();
        if (postBlk.code === "unverified") openStaffErpUnlockModal(true);
        else uiAlert(postBlk.msg);
        return;
      }
      if (getActiveStaffSelfEditIdx(getMonthKey(), dayNum) !== slot) { revert(); return; }
      it = findCkItemById(d, id);
      if (!it) { revert(); renderCkDvDetailModal(); return; }
      ensureCkClaimsArr(d);
      if (d.ckClaims[slot].includes(id) !== mine) { revert(); renderCkDvDetailModal(); return; }
      amt = Math.round(Number(it.amount) || 0);
      name = getDayStaffName(m, dayNum, slot);
    }
  }
  emitSignal("undoPoint", `${mine ? "Bỏ" : "Chọn"} khoản CK DV ${fmt(amt)}đ (${name})`, null, dayNum);
  if (mine) d.ckClaims[slot] = d.ckClaims[slot].filter(x => x !== id);
  else d.ckClaims[slot].push(id);
  if (!Array.isArray(d.vals.ck_dv)) d.vals.ck_dv = Array(9).fill(0);
  d.vals.ck_dv[slot] = Math.max(0, Math.round(Number(d.vals.ck_dv[slot]) || 0) + (mine ? -amt : amt));
  d.splitBM = null; d.splitDV = null;
  const mergeInv = !!invalidateMergeSplitIfInRange(dayNum);
  addDayActivityLog(dayNum, `🏦 ${name} ${mine ? "bỏ chọn" : "chọn"} khoản CK DV ${fmt(amt)}đ (${it.ref || it.date || ""}) → CK DV = ${fmt(d.vals.ck_dv[slot])}đ`);
  const mkNow = getMonthKey();
  saveDB(mergeInv ? [`${mkNow}/day/${dayNum}`, `${mkNow}/meta`] : `${mkNow}/day/${dayNum}`);
  emitSignal("render");
  renderCkDvDetailModal();
}

export function renderCkDvDetailModal() {
  if (!activeCkDvDetailDay) return;
  const dayNum = activeCkDvDetailDay;
  const m = ensureMonth();
  const d = m.days[dayNum];
  const rep = d && d.ckDvReport;
  const locked = isDayLocked(dayNum);

  const btnRe = document.getElementById("btnReuploadCkDv");
  const isStaffViewer = isStaffCloudAccount();
  const staffCkBlk = isStaffViewer ? getStaffEditBlockReason(dayNum) : null;
  const staffCkDis = locked || !!staffCkBlk;
  if (btnRe) {
    btnRe.disabled = isStaffViewer ? staffCkDis : locked;
    btnRe.style.display = "";
    // báo cáo dùng chung — nạp thêm chỉ GỘP khoản mới, không mất khoản & lựa chọn cũ
    btnRe.textContent = rep ? "⬆ Nạp thêm file mới (chỉ khi có giao dịch mới)" : "⬆ Nạp file CK DV";
  }

  mustEl("ckDvDetailTitle").textContent = `🏦 Chi tiết Báo cáo CK DV (Cộng cột Ghi có) — Ngày ${dayNum}/${currentMonth}/${currentYear}`;

  const tbody = document.getElementById("ckDvDetailTbody");
  const subEl = mustEl("ckDvDetailSub");
  const footEl = document.getElementById("ckDvDetailFooterInfo");
  const unclWrap = document.getElementById("ckDvUnclaimedWrap");
  if (unclWrap) { unclWrap.hidden = !rep || isStaffViewer; unclWrap.style.display = rep && !isStaffViewer ? "inline-flex" : "none"; }
  const unclCb = document.getElementById("ckDvOnlyUnclaimed");
  if (unclCb) unclCb.checked = !!ckDvOnlyUnclaimedFilter;
  const claimTh = document.getElementById("ckDvClaimTh");
  if (claimTh) claimTh.textContent = isStaffViewer ? "NV xác nhận" : "NV nhận / Gán NV";

  if (!rep) {
    subEl.textContent = "Chưa nạp file Báo cáo CK DV cho ngày này.";
    setHtml(tbody, `<tr><td colspan="7" class="center u-p-18px_c-muted">Chưa có dữ liệu. Bấm hoặc kéo thả file vào nút [⬆ Upload CK DV] để nạp báo cáo.</td></tr>`);
    const exb = document.getElementById("ckDvExcludedBox");
    if (exb) { exb.style.display = "none"; setHtml(exb, ""); }
    setHtml(footEl, "");
    return;
  }

  const timeStr = rep.uploadedAt ? new Date(rep.uploadedAt).toLocaleString("vi-VN", { timeZone: "Asia/Ho_Chi_Minh" }) : "";
  const lastCkLog = Array.isArray(d.dayLog)
    ? [...d.dayLog].reverse().find(x => x && x.who && (/CK\s*DV/i.test(String(x.msg || "")) || (rep.fileName && String(x.msg || "").includes(rep.fileName))))
    : null;
  const whoStr = lastCkLog && lastCkLog.who ? ` • Người đẩy: <strong>${escXml(lastCkLog.who)}</strong>` : "";
  setHtml(subEl, isStaffViewer
    ? `☑ Tích <strong>«Của tôi»</strong> cho các khoản chuyển khoản của bạn — số tiền tự cộng vào ô CK DV ở Bảng I (ô này không gõ tay).` + `<br/>File nguồn: <strong>${escXml(rep.fileName || "")}</strong>${timeStr ? ` • Nạp lúc: <strong>${escXml(timeStr)}</strong>` : ""}${whoStr}`
    : `👤 <strong>Gán / Chuyển khoản cho NV:</strong> chọn tên ở ô <strong>«＋ Gán NV…»</strong> cuối mỗi dòng (ô CK DV của NV tự cộng); bấm ✕ trên tên NV để gỡ.` +
    `<br/>🔒 <strong>Chế độ chỉ đọc (không sửa tay):</strong> Tổng tiền được cộng trực tiếp từ từng dòng cột <strong>Ghi có</strong> (bỏ qua dòng Tổng cộng cuối file). Có giao dịch mới thì bấm <strong>[⬆ Nạp thêm file mới]</strong> — chỉ gộp thêm khoản mới, không mất khoản cũ.` +
    `<br/>File nguồn: <strong>${escXml(rep.fileName || "")}</strong>${timeStr ? ` • Nạp lúc: <strong>${escXml(timeStr)}</strong>` : ""}${whoStr}`);

  const allItems = Array.isArray(rep.items) ? rep.items : [];
  const idMap = buildCkItemIdMap(allItems);
  const claimsBy = getCkClaimantsMap(d);

  const qRaw = (document.getElementById("ckDvDetailSearch")?.value || "").trim();
  const qTokens = qRaw ? compileSearchTokens(qRaw.split(/\s+/).filter(Boolean)) : [];
  const qFiltered = qTokens.length
    ? allItems.filter(it => {
        const cid = idMap.get(it) || "";
        const claimNames = (claimsBy[cid] || []).map((/** @type {HniPendingCardClaim} */ c) => {
          const slotIdx = typeof c === "number" ? c : Number(c?.slot);
          const st = Number.isInteger(slotIdx) ? getEffectiveStaffForDay(m, dayNum, slotIdx) : null;
          return `${st?.name || ""} ${st?.fullName || ""}`.trim();
        }).filter(Boolean).join(" ");
        const hay = stripAccentsVN(`${it.date || ""} ${it.counterAcc || ""} ${it.ref || ""} ${it.desc || ""} ${claimNames}`);
        const amtStr = String(Math.abs(Math.round(Number(it.amount) || 0)));
        return qTokens.every(tk => tk.numVal !== null
          ? (amtStr.includes(tk.targetStr) || (tk.digitsOnly.length >= 3 && hay.includes(tk.digitsOnly)))
          : hay.includes(tk.noAcc));
      })
    : allItems;
  const items = (!isStaffViewer && ckDvOnlyUnclaimedFilter)
    ? qFiltered.filter(it => (claimsBy[idMap.get(it) || ""] || []).length !== 1)
    : qFiltered;
  const mySlotCk = isStaffViewer ? getActiveStaffSelfEditIdx(getMonthKey(), dayNum) : -1;
  const assignSlots = isStaffViewer ? [] : getCkAssignableSlots(m, dayNum);
  const txDupN = countCkDvTxDuplicates(allItems);
  if (txDupN && !isStaffViewer) {
    appendHtml(subEl, `<div class="ck-txdup-box">⚠ Có <strong>${txDupN}</strong> dòng trùng mã giao dịch (cùng 1 bút toán bị nạp thành 2 dòng).${locked ? " Mở khóa ngày để gỡ." : ` <button type="button" data-act-click="managerDedupeCkDv(${dayNum})">Gỡ dòng trùng</button>`}</div>`);
  } else if (txDupN) {
    appendHtml(subEl, `<div class="ck-txdup-box">⚠ Có ${txDupN} dòng trùng mã giao dịch — báo Quản lý gỡ, đừng chọn cả 2 dòng.</div>`);
  }
  /** @param {HniBankTxn} it */
  const claimCell = (it) => {
    const id = idMap.get(it);
    const who = claimsBy[id || ""] || [];
    /** @param {string[]} list */
    const chips = (list) => list.map(s => `<span class="ck-claim-chip${who.length > 1 ? " is-dup" : ""}">${escXml(getDayStaffName(m, dayNum, s))}${!isStaffViewer && !locked ? `<button type="button" title="Bỏ khoản này khỏi ${escXml(getDayStaffName(m, dayNum, s))}" data-act-click="managerRemoveCkClaim(${dayNum},${s},'${id}')">✕</button>` : ""}</span>`).join("");
    if (isStaffViewer) {
      const mine = mySlotCk >= 0 && who.includes(mySlotCk);
      const others = who.filter((/** @type {string} */ s) => s !== mySlotCk);
      return `<label class="ck-claim-check"><input type="checkbox" ${mine ? "checked" : ""} ${(staffCkDis || mySlotCk < 0) ? "disabled" : ""} data-act-change="toggleMyCkClaim(${dayNum},'${id}',this)"> Của tôi</label>${others.length ? `<div class="ck-claim-others">${chips(others)}</div>` : ""}`;
    }
    // Quản lý gán / chuyển khoản cho NV ngay tại đây; V10.0: khoản chưa ai nhận có nút ghi chú & bỏ khỏi DS
    const assignSel = (!locked && assignSlots.length)
      ? `<select class="ck-assign-sel" aria-label="Gán khoản ${fmt(it.amount)} đồng cho nhân viên" data-act-change="managerAssignCk(${dayNum},'${id}',this)"><option value="">${who.length ? "⇄ Chuyển NV…" : "＋ Gán NV…"}</option>${assignSlots.filter(s => !who.includes(s)).map(s => `<option value="${s}">${escXml(getDayStaffName(m, dayNum, s))}</option>`).join("")}</select>`
      : "";
    const exclBtn = (!locked && who.length === 0)
      ? `<div><button type="button" class="ck-excl-btn" data-act-click="managerExcludeCkItem(${dayNum},'${id}')" title="Ghi chú lý do và bỏ khoản không có ai nhận này ra khỏi danh sách CK DV">🚫 Bỏ khỏi DS</button></div>`
      : "";
    return (who.length ? `${who.length > 1 ? '<div class="ck-dup-flag">⚠ Trùng</div>' : ""}${chips(who)}` : (locked ? `<span class="u-c-94a3b8">—</span>` : "")) + (assignSel ? `<div>${assignSel}</div>` : "") + exclBtn;
  };
  if (items.length === 0) {
    setHtml(tbody, `<tr><td colspan="7" class="center u-p-18px_c-muted">${allItems.length === 0 ? "Tất cả khoản trong ngày đã được loại trừ khỏi danh sách." : "Không có giao dịch chuyển khoản Ghi có nào khớp từ khóa tìm kiếm."}</td></tr>`);
  } else {
    setHtml(tbody, items.map((it, idx) => `
      <tr class="${(claimsBy[idMap.get(it) || ""] || []).length > 1 ? "ck-row-dup" : ((isStaffViewer && (claimsBy[idMap.get(it) || ""] || []).includes(mySlotCk)) ? "ck-row-mine" : "")}">
        <td class="center">${idx + 1}</td>
        <td class="center u-fs-11_5px">${escXml(it.date || "")}</td>
        <td class="center u-fs-11_5px">${escXml(it.counterAcc || "—")}</td>
        <td class="center u-fs-11_5px">${escXml(it.ref || "")}</td>
        <td class="left u-ws-normal_wb-break-word-08a3">${escXml(it.desc || "")}</td>
        <td><strong>${fmt(it.amount)}</strong></td>
        <td class="left">${claimCell(it)}</td>
      </tr>
    `).join(""));
  }

  const exclBox = document.getElementById("ckDvExcludedBox");
  const exclItems = Array.isArray(rep.excludedItems) ? rep.excludedItems : [];
  if (exclBox) {
    if (exclItems.length > 0) {
      const exclSum = exclItems.reduce((s, it) => s + (Number(it.amount) || 0), 0);
      exclBox.style.display = "block";
      setHtml(exclBox, `<strong>🚫 Đã loại trừ ${exclItems.length} khoản (Tổng: ${fmt(exclSum)} đ — KHÔNG tính vào Tổng CK DV):</strong><ul>` +
        exclItems.map((it, idx) => {
          if (it.manualExcluded) {
            const byMeta = it.excludedBy ? ` • ${escXml(it.excludedBy)}` : "";
            const atMeta = it.excludedAt ? ` • ${escXml(new Date(Number(it.excludedAt)).toLocaleTimeString("vi-VN", { timeZone: "Asia/Ho_Chi_Minh", hour: "2-digit", minute: "2-digit" }))}` : "";
            const acts = (!isStaffViewer && !locked)
              ? `<button type="button" class="ck-excl-act-btn" data-act-click="managerEditExcludedCkNote(${dayNum},${idx})">✏️ Sửa ghi chú</button><button type="button" class="ck-excl-act-btn" data-act-click="managerRestoreExcludedCkItem(${dayNum},${idx})">↩ Đưa lại vào DS</button>`
              : "";
            return `<li class="ck-excl-manual">👤 <strong>QL bỏ khỏi DS</strong>${byMeta}${atMeta} • <strong>${escXml(it.ref || "(Không mã)")}</strong> • ${escXml(it.date || "")} • <strong>${fmt(it.amount)} đ</strong>${it.desc ? ` — ${escXml(it.desc)}` : ""}<br/>📝 <strong>Ghi chú:</strong> ${escXml(it.reason || "")} ${acts}</li>`;
          }
          return `<li>${(it.crm || isCrmDepositAcc(it.counterAcc)) ? "🏧 <strong>Nộp tiền CRM</strong> • " : ""}<strong>${escXml(it.ref || "(Không mã)")}</strong> • ${escXml(it.date || "")} • <strong>${fmt(it.amount)} đ</strong> — ${escXml(it.desc || "")}</li>`;
        }).join("") +
        `</ul>`);
    } else {
      exclBox.style.display = "none";
      setHtml(exclBox, "");
    }
  }

  if (isStaffViewer) {
    const mySlot = getActiveStaffSelfEditIdx(getMonthKey(), dayNum);
    const mine = mySlot >= 0 ? Math.round(Number(d.vals.ck_dv?.[mySlot]) || 0) : 0;
    const myIds = mySlot >= 0 && Array.isArray(d.ckClaims?.[mySlot]) ? d.ckClaims[mySlot] : [];
    const myIdSet = new Set(myIds);
    const myClaimSum = allItems.filter(it => myIdSet.has(idMap.get(it) || "")).reduce((a, it) => a + (Number(it.amount) || 0), 0);
    setHtml(footEl, `
      <span>Danh sách: <strong>${allItems.length} GD</strong></span>
      <span>Bạn đã chọn ${myIds.length} khoản: <strong class="u-fs-13px_c-15803d">${fmt(myClaimSum)} đ</strong></span>
      <span>Ô CK DV của bạn: <strong class="u-fs-13px">${fmt(mine)} đ</strong></span>
      <span class="u-c-64748b">Tích "Của tôi" thì ô CK DV tự cộng, bỏ tích thì tự trừ.</span>`);
    return;
  }
  const manualSum = (d.vals.ck_dv || []).reduce((a, b) => a + (Number(b) || 0), 0);
  const diff = manualSum - rep.total;
  const dupCount = Object.values(claimsBy).filter(a => a.length > 1).length;
  const unclaimedCount = allItems.filter(it => !(claimsBy[idMap.get(it) || ""] || []).length).length;
  const isMatch = (diff === 0);
  setHtml(footEl, `
    <span>🔒 Tổng Ghi có (File BC — ${allItems.length} GD): <strong class="u-c-6d28d9_fs-13px">${fmt(rep.total)} đ</strong></span>
    <span>Tổng NV nhập tay: <strong class="u-fs-13px">${fmt(manualSum)} đ</strong></span>
    <span class="${isMatch ? 'ok' : 'err'} u-p-3px-8px_br-5px">${isMatch ? '✓ Khớp 0 đ' : '⚠ Lệch: ' + fmtSigned(diff) + ' đ'}</span>
    ${dupCount ? `<span class="err u-p-3px-8px_br-5px">⚠ ${dupCount} khoản bị 2 NV cùng chọn — bấm ✕ để bỏ khỏi người không đúng</span>` : ""}
    ${unclaimedCount ? `<span class="u-c-b45309">${unclaimedCount} khoản chưa NV nào chọn</span>` : ""}
  `);
}
