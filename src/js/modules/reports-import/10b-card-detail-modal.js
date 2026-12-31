// @chunk reports
// Popup chi tiết các khoản thẻ & gán sang nhân viên khác (tách từ 10-month-search-card-detail.js để tuân thủ luật E <= 900 dòng).
import { emitSignal } from "../core/signals.js";
import { getMonthKey } from "../core/01-core-dialogs-state.js";
import { saveDB } from "../core/01-save-db.js";
import { ensureMonth, isDayLocked } from "../core/02-month-day-calc.js";
import { setHtml } from "../core/safe-html.js";
import { isStaffCloudAccount } from "../core/session-role.js";
import { isStaffSelfEditActiveFor } from "../core/staff-self-edit.js";
import { uiAlert } from "../core/ui-dialogs.js";
import { escXml } from "../core/ui-toast.js";
import { invalidateMergeSplitIfInRange } from "../core/merge-split.js";
import { BM_ROWS } from "../pure/app-constants.js";
import { cleanIdStr, cleanTextCap } from "../pure/data-sanitize.js";
import { getDayStaffName, getEffectiveStaffForDay } from "../pure/day-staff.js";
import { fmt } from "../pure/format-vn.js";
import { stripAccentsVN } from "../pure/report-text.js";
import { currentMonth } from "../state/core.js";
import { activeCardDetailCtx, cardDetailDebounceTimer, cardPickDebounceTimer, ckDvDetailDebounceTimer, setActiveCardDetailCtx, setCardDetailDebounceTimer, setCardPickDebounceTimer, setCkDvDetailDebounceTimer } from "../state/reports-import.js";
import { blockIfStaffCloudAccount } from "../core/manager-guard.js";
import { addDayActivityLog } from "../core/activity-log.js";
import { clearMgrTouchedStaffOverlays } from "../core/cloud-marks.js";
import { compileSearchTokens } from "./10-month-search-card-detail.js";
import { renderCardPickModal } from "./11-card-claims-p2.js";
import { renderCkDvDetailModal } from "./12-ckdv-claims.js";
import { mustEl } from "../core/dom.js";
import { dropDaySplit } from "../pure/day-split.js";

/**
 * @param {number} dayNum
 * @param {string} key
 * @param {number} staffIdx
 * @param {string} presetQuery
 */
export function openCardDetailModal(dayNum, key, staffIdx, presetQuery) {
  if (isStaffCloudAccount() && !isStaffSelfEditActiveFor(staffIdx)) {
    uiAlert("🔒 Bạn chỉ được xem chi tiết thẻ của chính mình!");
    return;
  }
  setActiveCardDetailCtx({ dayNum, key, staffIdx, targetMk: getMonthKey() });
  const sEl = document.getElementById("cardDetailSearch");
  if (sEl) sEl.value = presetQuery || "";
  renderCardDetailModal();
  mustEl("cardDetailModal").classList.add("open");
}

export function closeCardDetailModal() {
  setActiveCardDetailCtx(null);
  mustEl("cardDetailModal").classList.remove("open");
}

export function debouncedRenderCardDetailModal() {
  if (cardDetailDebounceTimer) clearTimeout(cardDetailDebounceTimer);
  setCardDetailDebounceTimer(setTimeout(() => { setCardDetailDebounceTimer(null); renderCardDetailModal(); }, 120));
}
export function debouncedRenderCkDvDetailModal() {
  if (ckDvDetailDebounceTimer) clearTimeout(ckDvDetailDebounceTimer);
  setCkDvDetailDebounceTimer(setTimeout(() => { setCkDvDetailDebounceTimer(null); renderCkDvDetailModal(); }, 120));
}
export function debouncedRenderCardPickModal() {
  if (cardPickDebounceTimer) clearTimeout(cardPickDebounceTimer);
  setCardPickDebounceTimer(setTimeout(() => { setCardPickDebounceTimer(null); renderCardPickModal(); }, 120));
}

export function renderCardDetailModal() {
  if (!activeCardDetailCtx) return;
  const { dayNum, key, staffIdx } = activeCardDetailCtx;
  const m = ensureMonth();
  const d = m.days[dayNum];
  const rowMeta = BM_ROWS.find(r => r.key === key);
  const label = rowMeta ? rowMeta.label : key;
  const staffName = getDayStaffName(m, dayNum, staffIdx);
  const locked = isDayLocked(dayNum) || isStaffCloudAccount();

  const allStaffItems = (Array.isArray(d.cardItems) ? d.cardItems : []).filter(it => it.key === key && it.staffIdx === staffIdx);
  const qRaw = (document.getElementById("cardDetailSearch")?.value || "").trim();
  const qTokens = qRaw ? compileSearchTokens(qRaw.split(/\s+/).filter(Boolean)) : [];
  const items = qTokens.length
    ? allStaffItems.filter(it => {
        const hay = stripAccentsVN(it.detail || "");
        const amtStr = String(Math.abs(Math.round(Number(it.amount) || 0)));
        return qTokens.every(tk => tk.numVal !== null
          ? (amtStr.includes(tk.targetStr) || (tk.digitsOnly.length >= 3 && hay.includes(tk.digitsOnly)))
          : hay.includes(tk.noAcc));
      })
    : allStaffItems;
  const sumItems = allStaffItems.reduce((s, it) => s + (Number(it.amount) || 0), 0);

  mustEl("cardDetailTitle").textContent = `📋 Chi tiết ${label} — ${staffName} (Ngày ${dayNum}/${currentMonth})`;
  mustEl("cardDetailSub").textContent = isStaffCloudAccount()
    ? "🛡️ Chế độ Nhân viên quầy (chỉ xem). Khoản do NV khác lên hộ cho bạn: bấm nút [🔎 Khoản thẻ NV khác lên hộ] ở dòng Tổng thanh toán thẻ để xin nhận."
    : (isDayLocked(dayNum)
        ? "🔒 Ngày này đang khóa chỉnh sửa (chỉ xem). Mở khóa ngày để chuyển khoản sang nhân viên khác."
        : "Chọn nhân viên đích rồi bấm [Gán] để chuyển từng khoản sang nhân viên khác. Tổng tiền sẽ tự động cập nhật ngay.");

  // V25.0: NV chỉ xem nên không hiện cột gán (trước đây hiện ô chọn bị mờ)
  const isViewer = isStaffCloudAccount();
  mustEl("cardDetailAssignTh").hidden = isViewer;
  const tbody = document.getElementById("cardDetailTbody");
  if (items.length === 0) {
    setHtml(tbody, `<tr><td colspan="${isViewer ? 3 : 4}" class="center u-p-18px_c-muted">Không còn khoản chi tiết nào của ${escXml(staffName)} trong mục ${escXml(label)}.</td></tr>`);
  } else {
    setHtml(tbody, items.map((it, i) => {
      const options = m.staff.map((_, sIdx) => {
        if (sIdx === staffIdx) return "";
        const st = getEffectiveStaffForDay(m, dayNum, sIdx);
        return `<option value="${sIdx}">STT ${sIdx + 1} — ${escXml(st.name)}${st.isDayTemp ? " (N" + dayNum + ")" : ""}</option>`;
      }).join("");
      return `
        <tr>
          <td class="center">${i + 1}</td>
          <td class="left u-ws-normal_wb-break-word-08a3">${escXml(it.detail || "(Không có mô tả)")}</td>
          <td><strong>${fmt(it.amount)}</strong></td>
          <td${isViewer ? " hidden" : ""}>
            <div class="u-d-flex_g-4px_ai-center">
              <select id="sel-reassign-${escXml(cleanIdStr(it.id))}" class="yellow-input u-minw-120px" ${locked ? "disabled" : ""}>${options}</select>
              <button type="button" class="btn-blue btn-sm" ${locked ? "disabled" : ""} data-act-click="reassignCardItem('${escXml(cleanIdStr(it.id))}')">Gán</button>
            </div>
          </td>
        </tr>
      `;
    }).join(""));
  }

  setHtml(document.getElementById("cardDetailFooterInfo"), `
    <span>Số khoản hiện tại: <strong>${items.length}</strong> | Tổng các khoản: <strong class="u-c-1d4ed8">${fmt(sumItems)} đ</strong></span>
    <span>Giá trị ô trên bảng: <strong>${fmt(d.vals[key][staffIdx])} đ</strong></span>
  `);
}

/** @param {string} itemId */
export function reassignCardItem(itemId) {
  if (blockIfStaffCloudAccount("Gán chuyển khoản thẻ sang nhân viên khác")) return;
  if (!activeCardDetailCtx) return;
  const { dayNum, key, staffIdx, targetMk } = activeCardDetailCtx;
  if (targetMk && getMonthKey() !== targetMk) {
    closeCardDetailModal();
    return;
  }
  if (isDayLocked(dayNum)) {
    uiAlert(`Ngày ${dayNum} đang khóa chỉnh sửa!`);
    return;
  }
  const m = ensureMonth();
  const d = m.days[dayNum];
  if (!d || !Array.isArray(d.cardItems)) return;
  const item = d.cardItems.find(it => it.id === itemId);
  if (!item || item.key !== key || Number(item.staffIdx) !== staffIdx) {
    renderCardDetailModal();
    return;
  }

  const sel = document.getElementById(`sel-reassign-${cleanIdStr(itemId)}`);
  if (!sel) return;
  const targetIdx = Number(sel.value);
  if (isNaN(targetIdx) || targetIdx < 0 || targetIdx > 8 || targetIdx === staffIdx) return;

  emitSignal("undoPoint", `Gán khoản thẻ sang ${getDayStaffName(m, dayNum, targetIdx)}`, null, dayNum);
  const amt = Number(item.amount) || 0;
  item.staffIdx = targetIdx;
  if (!Array.isArray(d.vals[key])) d.vals[key] = Array(9).fill(0);
  d.vals[key][staffIdx] = (Number(d.vals[key][staffIdx]) || 0) - amt;
  d.vals[key][targetIdx] = (Number(d.vals[key][targetIdx]) || 0) + amt;
  if (Array.isArray(d.cardClaims)) {
    for (let s = 0; s < 9; s++) {
      if (Array.isArray(d.cardClaims[s])) d.cardClaims[s] = d.cardClaims[s].filter(c => !c || c.id !== itemId);
    }
  }
  if (Array.isArray(d.cardPool)) {
    const targetOwnerName = cleanTextCap(getDayStaffName(m, dayNum, targetIdx), 60);
    d.cardPool.forEach(p => {
      if (p && p.id === itemId) {
        p.owner = targetIdx;
        p.ownerName = targetOwnerName;
      }
    });
  }
  dropDaySplit(d);
  const mergeInv = !!invalidateMergeSplitIfInRange(dayNum);
  const mkNow = getMonthKey();
  clearMgrTouchedStaffOverlays(mkNow, dayNum, [staffIdx, targetIdx]);
  addDayActivityLog(dayNum, `⇄ Gán khoản thẻ ${fmt(amt)}đ từ ${getDayStaffName(m, dayNum, staffIdx)} → ${getDayStaffName(m, dayNum, targetIdx)}`);

  saveDB(mergeInv ? [`${mkNow}/day/${dayNum}`, `${mkNow}/meta`] : `${mkNow}/day/${dayNum}`);
  emitSignal("render");
  renderCardDetailModal();
}
