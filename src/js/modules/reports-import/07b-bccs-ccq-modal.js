// @chunk reports
// Hộp chia khoản "Chuyển chủ quyền không cấp SIM" (tách từ 17-import-commit-rows-p2.js, V29.3).
import { getMonthKey } from "../core/01-core-dialogs-state.js";
import { ensureMonth, isDayLocked } from "../core/02-month-day-calc.js";
import { setHtml } from "../core/safe-html.js";
import { isStaffCloudAccount } from "../core/session-role.js";
import { getActiveStaffSelfEditIdx } from "../core/staff-self-edit.js";
import { escXml, showQuickToast } from "../core/ui-toast.js";
import { getDayStaffName, getEffectiveStaffForDay, slotOf } from "../pure/day-staff.js";
import { fmt } from "../pure/format-vn.js";
import { normalizeStr } from "../pure/report-text.js";
import { getStaffFullDisplayName } from "../pure/staff-full-name.js";
import { currentMonth } from "../state/core.js";
import { setActiveBccsCcqDay } from "../state/reports-import.js";

/** @param {number} dayNum */
export function openBccsCcqModal(dayNum) {
  const m = ensureMonth();
  const d = m.days[dayNum];
  const list = (d && Array.isArray(d.bccsCcqItems)) ? d.bccsCcqItems : [];
  if (!list.length) {
    showQuickToast("ℹ️ Ngày này không có dòng Chuyển chủ quyền không cấp SIM trong báo cáo BCCS2.");
    return;
  }
  setActiveBccsCcqDay(dayNum);
  const locked = isDayLocked(dayNum);
  const totalAmt = list.reduce((s, it) => s + (Number(it.amount) || 0), 0);

  const ttl = document.getElementById("bccsCcqModalTitle");
  if (ttl) ttl.textContent = `📡 Phát hiện "Chuyển chủ quyền không cấp SIM" — Ngày ${String(dayNum).padStart(2, "0")}/${String(currentMonth).padStart(2, "0")}`;

  const desc = document.getElementById("bccsCcqModalDesc");
  if (desc) {
    setHtml(desc, locked
      ? `🔒 <strong>Ngày ${dayNum} đang khóa sổ (chỉ xem).</strong> Phát hiện <strong>${list.length}</strong> mục (tổng <strong>${fmt(totalAmt)} đ</strong>) từ báo cáo BCCS2.`
      : `Phát hiện <strong>${list.length}</strong> dòng <strong>"Chuyển chủ quyền không cấp SIM"</strong> (tổng <strong class="u-c-1d4ed8">${fmt(totalAmt)} đ</strong>) trong báo cáo BCCS2 không tự nhận diện vào nhân viên. Hãy tích chọn và chọn nhân viên thực hiện để <strong>cộng thêm vào ô DV 098</strong>:`);
  }

  const isStaffCcq = isStaffCloudAccount();
  const myCcqIdx = isStaffCcq ? getActiveStaffSelfEditIdx(getMonthKey(), dayNum) : -1;
  const tbody = document.getElementById("bccsCcqTbody");
  if (tbody) {
    setHtml(tbody, list.map((it, idx) => {
      const assignedOther = isStaffCcq && it.status === "applied" && slotOf(it.assignedStaffIdx) >= 0 && it.assignedStaffIdx !== myCcqIdx;
      const rowLocked = locked || assignedOther || (isStaffCcq && myCcqIdx < 0);
      const isChecked = isStaffCcq
        ? (it.status === "applied" && slotOf(it.assignedStaffIdx) >= 0)
        : (it.status === "pending" || it.status === "applied");
      const curSel = (it.status === "applied" && slotOf(it.assignedStaffIdx) >= 0) ? slotOf(it.assignedStaffIdx) : (isStaffCcq && myCcqIdx >= 0 ? myCcqIdx : -1);
      const hintTxt = (slotOf(it.hintStaffIdx) >= 0 && m.staff[slotOf(it.hintStaffIdx)])
        ? `<div class="u-fs-11_5px_c-64748b_mt-2px">Gợi ý gần nhất trong file: <strong>${escXml(getDayStaffName(m, dayNum, slotOf(it.hintStaffIdx)))}</strong></div>`
        : "";
      const statusBadge = it.status === "applied" && slotOf(it.assignedStaffIdx) >= 0
        ? `<span class="u-d-inline-block_ml-6px_p-d984">✓ Đã cộng → ${escXml(getDayStaffName(m, dayNum, slotOf(it.assignedStaffIdx)))}</span>`
        : (it.status === "skipped"
            ? `<span class="u-d-inline-block_ml-6px_p-7179">Đang bỏ qua</span>`
            : `<span class="u-d-inline-block_ml-6px_p-5895">Chưa cộng</span>`);

      let staffOpts = "";
      if (isStaffCcq) {
        if (assignedOther) {
          const oSt = getEffectiveStaffForDay(m, dayNum, slotOf(it.assignedStaffIdx));
          staffOpts = `<option value="${it.assignedStaffIdx}" selected>🔒 ${escXml(oSt?.name || ("NV" + (slotOf(it.assignedStaffIdx) + 1)))} (Đã nhận)</option>`;
        } else if (myCcqIdx >= 0) {
          const mySt = getEffectiveStaffForDay(m, dayNum, myCcqIdx);
          staffOpts = `<option value="${myCcqIdx}" selected>👤 ${escXml(mySt?.name || ("NV" + (myCcqIdx + 1)))} (Cột của bạn)</option>`;
        } else {
          staffOpts = `<option value="-1" selected>-- Chưa xác nhận Mã NV --</option>`;
        }
      } else {
        // V29.1: "để sau" (khoản vẫn chờ, app nhắc tiếp) tách riêng khỏi "bỏ qua"
        const isSkipped = it.status === "skipped";
        staffOpts = (it.status === "applied" && curSel >= 0 ? "" : `<option value="-1" ${curSel < 0 && !isSkipped ? "selected" : ""}>-- Chưa chọn, nhắc sau --</option>`) +
          m.staff.map((_, sIdx) => {
            const st = getEffectiveStaffForDay(m, dayNum, sIdx);
            const full = getStaffFullDisplayName(st, sIdx);
            const lbl = (full && normalizeStr(full) !== normalizeStr(st.name)) ? `${st.name} (${full})` : st.name;
            return `<option value="${sIdx}" ${sIdx === curSel ? "selected" : ""}>${escXml(lbl)}</option>`;
          }).join("") + `<option value="-2" ${isSkipped ? "selected" : ""}>🚫 Bỏ qua, không nhắc nữa</option>`;
      }

      return `
        <tr>
          <td class="center"><input type="checkbox" class="bccs-ccq-chk u-w-auto_mw-auto_t-scale-1_15" data-idx="${idx}" ${isChecked ? "checked" : ""} ${rowLocked ? "disabled" : ""} data-act-change="onBccsCcqChkToggle(${idx}, this.checked)" /></td>
          <td class="left u-ws-normal_wb-break-word">
            <strong>${escXml(it.label || "Chuyển chủ quyền không cấp SIM")}</strong>${statusBadge}
            ${hintTxt}
          </td>
          <td><strong class="u-c-1d4ed8">${fmt(it.amount)}</strong></td>
          <td><select class="bccs-ccq-staff yellow-input" data-idx="${idx}" data-on="${curSel}" data-off="${it.status === "pending" ? -1 : -2}" ${rowLocked || isStaffCcq ? "disabled" : ""} data-act-change="onBccsCcqStaffPick(${idx}, this.value)">${staffOpts}</select></td>
        </tr>
      `;
    }).join(""));
  }

  const applyBtn = document.getElementById("btnApplyBccsCcq");
  if (applyBtn) applyBtn.style.display = locked ? "none" : "inline-block";

  const bccsModalEl = document.getElementById("bccsCcqModal");
  if (bccsModalEl) {
    if (bccsModalEl.dataset) bccsModalEl.dataset.targetMk = getMonthKey();
    bccsModalEl.classList.add("open");
  }
}
