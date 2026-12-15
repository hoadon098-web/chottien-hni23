import { activeBccsCcqDay, setActiveBccsCcqDay } from "../state/reports-import.js";
import { getMonthKey, saveDB } from "../core/01-core-dialogs-state.js";
import { ensureMonth } from "../core/02-month-day-calc.js";
import { addDayActivityLog } from "../undo-auth-admin/07-act-as-staff.js";
import { ensureStaffIdentityVerifiedOnView, getActiveStaffSelfEditIdx, getStaffEditBlockReason, isStaffCloudAccount } from "../undo-auth-admin/06-staff-code-unlock.js";
import { pushUndoState } from "../undo-auth-admin/01-undo-redo.js";
import { escXml, showQuickToast } from "../print-export-storage/03-export-excel-json.js";
import { getStaffFullDisplayName } from "../print-export-storage/02-handover.js";
import { isDayLocked } from "../data-mutations/04-data-mutations.js";
import { invalidateMergeSplitIfInRange } from "../data-mutations/08-debt-split-month-cfg.js";
import { clampImportMoneyInt, normalizeStr } from "../pure/report-text.js";
import { clearMgrTouchedStaffOverlays } from "./01-upload-parse-files.js";
import { currentMonth } from "../state/core.js";
import { fmt } from "../pure/format-vn.js";
import { getDayStaffName, getEffectiveStaffForDay } from "../pure/day-staff.js";
import { notifyBccsCcqModalResolved } from "./06-import-commit.js";
import { undoHistoryStack } from "../state/undo-auth-admin.js";
import { renderApp } from "../render-views/02-render-views.js";
import { setHtml } from "../core/safe-html.js";
import { uiAlert } from "../core/ui-dialogs.js";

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
      : `Phát hiện <strong>${list.length}</strong> dòng <strong>"Chuyển chủ quyền không cấp SIM"</strong> (tổng <strong style="color:#1d4ed8;">${fmt(totalAmt)} đ</strong>) trong báo cáo BCCS2 không tự nhận diện vào nhân viên. Hãy tích chọn và chọn nhân viên thực hiện để <strong>cộng thêm vào ô DV 098</strong>:`);
  }

  const isStaffCcq = isStaffCloudAccount();
  const myCcqIdx = isStaffCcq ? getActiveStaffSelfEditIdx(getMonthKey(), dayNum) : -1;
  const tbody = document.getElementById("bccsCcqTbody");
  if (tbody) {
    setHtml(tbody, list.map((it, idx) => {
      const assignedOther = isStaffCcq && it.status === "applied" && it.assignedStaffIdx >= 0 && it.assignedStaffIdx !== myCcqIdx;
      const rowLocked = locked || assignedOther || (isStaffCcq && myCcqIdx < 0);
      const isChecked = isStaffCcq
        ? (it.status === "applied" && it.assignedStaffIdx >= 0)
        : (it.status === "pending" || it.status === "applied");
      const curSel = (it.status === "applied" && it.assignedStaffIdx >= 0) ? it.assignedStaffIdx : (isStaffCcq && myCcqIdx >= 0 ? myCcqIdx : -1);
      const hintTxt = (it.hintStaffIdx >= 0 && m.staff[it.hintStaffIdx])
        ? `<div style="font-size:11.5px; color:#64748b; margin-top:2px;">Gợi ý gần nhất trong file: <strong>${escXml(getDayStaffName(m, dayNum, it.hintStaffIdx))}</strong></div>`
        : "";
      const statusBadge = it.status === "applied" && it.assignedStaffIdx >= 0
        ? `<span style="display:inline-block; margin-left:6px; padding:1px 6px; border-radius:4px; font-size:11.5px; font-weight:700; background:#dcfce7; color:#166534;">✓ Đã cộng → ${escXml(getDayStaffName(m, dayNum, it.assignedStaffIdx))}</span>`
        : (it.status === "skipped"
            ? `<span style="display:inline-block; margin-left:6px; padding:1px 6px; border-radius:4px; font-size:11.5px; font-weight:700; background:#f1f5f9; color:#475569;">Đang bỏ qua</span>`
            : `<span style="display:inline-block; margin-left:6px; padding:1px 6px; border-radius:4px; font-size:11.5px; font-weight:700; background:#fef3c7; color:#92400e;">Chưa cộng</span>`);

      let staffOpts = "";
      if (isStaffCcq) {
        if (assignedOther) {
          const oSt = getEffectiveStaffForDay(m, dayNum, it.assignedStaffIdx);
          staffOpts = `<option value="${it.assignedStaffIdx}" selected>🔒 ${escXml(oSt?.name || ("NV" + (it.assignedStaffIdx + 1)))} (Đã nhận)</option>`;
        } else if (myCcqIdx >= 0) {
          const mySt = getEffectiveStaffForDay(m, dayNum, myCcqIdx);
          staffOpts = `<option value="${myCcqIdx}" selected>👤 ${escXml(mySt?.name || ("NV" + (myCcqIdx + 1)))} (Cột của bạn)</option>`;
        } else {
          staffOpts = `<option value="-1" selected>-- Chưa xác nhận Mã NV --</option>`;
        }
      } else {
        staffOpts = `<option value="-1" ${curSel < 0 ? "selected" : ""}>-- Chọn nhân viên --</option>` +
          m.staff.map((_, sIdx) => {
            const st = getEffectiveStaffForDay(m, dayNum, sIdx);
            const full = getStaffFullDisplayName(st, sIdx);
            const lbl = (full && normalizeStr(full) !== normalizeStr(st.name)) ? `${st.name} (${full})` : st.name;
            return `<option value="${sIdx}" ${sIdx === curSel ? "selected" : ""}>${escXml(lbl)}</option>`;
          }).join("");
      }

      return `
        <tr>
          <td class="center"><input type="checkbox" class="bccs-ccq-chk" data-idx="${idx}" ${isChecked ? "checked" : ""} ${rowLocked ? "disabled" : ""} data-act-change="onBccsCcqChkToggle(${idx}, this.checked)" style="width:auto; min-width:auto; transform:scale(1.15);" /></td>
          <td class="left" style="white-space:normal; word-break:break-word;">
            <strong>${escXml(it.label || "Chuyển chủ quyền không cấp SIM")}</strong>${statusBadge}
            ${hintTxt}
          </td>
          <td><strong style="color:#1d4ed8;">${fmt(it.amount)}</strong></td>
          <td><select class="bccs-ccq-staff yellow-input" data-idx="${idx}" ${rowLocked || !isChecked || isStaffCcq ? "disabled" : ""}>${staffOpts}</select></td>
        </tr>
      `;
    }).join(""));
  }

  const applyBtn = document.getElementById("btnApplyBccsCcq");
  if (applyBtn) applyBtn.style.display = locked ? "none" : "inline-block";

  document.getElementById("bccsCcqModal").classList.add("open");
}

export function onBccsCcqChkToggle(idx, checked) {
  const sel = document.querySelector(`.bccs-ccq-staff[data-idx="${idx}"]`);
  if (sel) {
    sel.disabled = !checked || isStaffCloudAccount();
    if (checked && !sel.disabled && Number(sel.value) < 0) sel.focus();
  }
}

export function closeBccsCcqModal() {
  setActiveBccsCcqDay(null);
  document.getElementById("bccsCcqModal").classList.remove("open");
  notifyBccsCcqModalResolved();
}

export function applyBccsCcqSelection() {
  if (activeBccsCcqDay === null) return;
  const dayNum = activeBccsCcqDay;
  if (isDayLocked(dayNum)) {
    uiAlert(`🔒 Ngày ${dayNum} đang khóa chỉnh sửa!`);
    return;
  }
  const m = ensureMonth();
  const d = m.days[dayNum];
  if (!d || !Array.isArray(d.bccsCcqItems) || !d.bccsCcqItems.length) {
    closeBccsCcqModal();
    return;
  }

  const isStaffCcq = isStaffCloudAccount();
  if (isStaffCcq) {
    const blk = getStaffEditBlockReason(dayNum);
    if (blk) {
      if (blk.code === "unverified") { closeBccsCcqModal(); ensureStaffIdentityVerifiedOnView(); }
      else uiAlert(blk.msg);
      return;
    }
  }
  const myCcqIdx = isStaffCcq ? getActiveStaffSelfEditIdx(getMonthKey(), dayNum) : -1;
  if (isStaffCcq && myCcqIdx < 0) {
    closeBccsCcqModal();
    ensureStaffIdentityVerifiedOnView();
    return;
  }
  const selections = [];
  for (let i = 0; i < d.bccsCcqItems.length; i++) {
    const it = d.bccsCcqItems[i];
    if (isStaffCcq && it.status === "applied" && it.assignedStaffIdx >= 0 && it.assignedStaffIdx !== myCcqIdx) {
      selections.push({ checked: true, staffIdx: it.assignedStaffIdx, lockedOther: true });
      continue;
    }
    const chk = document.querySelector(`.bccs-ccq-chk[data-idx="${i}"]`);
    const sel = document.querySelector(`.bccs-ccq-staff[data-idx="${i}"]`);
    const checked = !!(chk && chk.checked);
    const staffIdx = isStaffCcq ? (checked ? myCcqIdx : -1) : (sel ? Number(sel.value) : -1);
    if (checked && (isNaN(staffIdx) || staffIdx < 0 || staffIdx > 8)) {
      uiAlert(`⚠️ Vui lòng chọn nhân viên cho dòng [${it.label || "Chuyển chủ quyền không cấp SIM"}] (${fmt(it.amount)} đ), hoặc bỏ tích ô Cộng? nếu không muốn cộng!`);
      if (sel) sel.focus();
      return;
    }
    selections.push({ checked, staffIdx, lockedOther: false });
  }

  const undoTopBefore = undoHistoryStack[undoHistoryStack.length - 1];
  pushUndoState(`Cập nhật Chuyển chủ quyền không cấp SIM → DV 098 (Ngày ${dayNum})`, null, dayNum);
  let anyChanged = false;
  const touchedSlots = new Set();
  const toastParts = [];

  d.bccsCcqItems.forEach((it, i) => {
    if (selections[i].lockedOther) return;
    const amt = clampImportMoneyInt(it.amount);
    const wasApplied = (it.status === "applied" && it.assignedStaffIdx >= 0 && it.assignedStaffIdx <= 8);
    const oldIdx = wasApplied ? it.assignedStaffIdx : -1;
    const { checked: nowChecked, staffIdx: newIdx } = selections[i];

    if (wasApplied && (!nowChecked || oldIdx !== newIdx)) {
      d.vals.dv098[oldIdx] = clampImportMoneyInt((Number(d.vals.dv098[oldIdx]) || 0) - amt);
      touchedSlots.add(oldIdx);
      anyChanged = true;
    }
    if (nowChecked && (!wasApplied || oldIdx !== newIdx)) {
      d.vals.dv098[newIdx] = clampImportMoneyInt((Number(d.vals.dv098[newIdx]) || 0) + amt);
      touchedSlots.add(newIdx);
      anyChanged = true;
    }

    const oldName = oldIdx >= 0 ? getDayStaffName(m, dayNum, oldIdx) : "";
    const newName = newIdx >= 0 ? getDayStaffName(m, dayNum, newIdx) : "";

    const ccqActorTag = isStaffCloudAccount() ? "[NV chọn CCQ]" : "[BCCS2 - CCQ không cấp SIM]";
    if (nowChecked && (!wasApplied || oldIdx !== newIdx)) {
      if (wasApplied && oldIdx !== newIdx) {
        addDayActivityLog(dayNum, `📡 ${ccqActorTag} Chuyển ${fmt(amt)}đ DV 098: ${oldName} → ${newName}`);
        toastParts.push(`${fmt(amt)}đ → ${newName}`);
      } else {
        addDayActivityLog(dayNum, `📡 ${ccqActorTag} +${fmt(amt)}đ → DV 098 (${newName})`);
        toastParts.push(`+${fmt(amt)}đ → ${newName}`);
      }
    } else if (wasApplied && !nowChecked) {
      addDayActivityLog(dayNum, `📡 ${ccqActorTag} Bỏ chọn trừ lại ${fmt(amt)}đ DV 098 (${oldName})`);
      toastParts.push(`Trừ lại ${fmt(amt)}đ (${oldName})`);
    } else if (!nowChecked && it.status === "pending") {
      anyChanged = true;
    }

    it.assignedStaffIdx = nowChecked ? newIdx : -1;
    it.status = nowChecked ? "applied" : (isStaffCcq ? "pending" : "skipped");
    it.applied = nowChecked;
  });

  if (anyChanged) {
    d.splitBM = null;
    d.splitDV = null;
    if (typeof invalidateMergeSplitIfInRange === "function") invalidateMergeSplitIfInRange(dayNum);
    if (!isStaffCcq && touchedSlots.size) clearMgrTouchedStaffOverlays(getMonthKey(), dayNum, Array.from(touchedSlots));
    saveDB(`${getMonthKey()}/day/${dayNum}`);
    renderApp();
  } else if (undoHistoryStack.length && undoHistoryStack[undoHistoryStack.length - 1] !== undoTopBefore) {
    undoHistoryStack.pop();
  }
  closeBccsCcqModal();
  if (toastParts.length) {
    showQuickToast(`📡 DV 098 (CCQ không cấp SIM): ${toastParts.join(" • ")}`);
  } else {
    showQuickToast("ℹ️ Đã lưu trạng thái Chuyển chủ quyền không cấp SIM");
  }
}

export function fmtCrmK(amt) {
  const v = Math.round(Number(amt) || 0);
  return v % 1000 === 0 ? `${(v / 1000).toLocaleString("vi-VN")}K` : `${fmt(v)}đ`;
}
// Ghi / cập nhật 1 dòng "Hôm nay nộp CRM ..." trong Ghi chú cuối ca của ngày (không ghi lặp khi nạp lại file)
export function upsertCrmNote(d, crmItems) {
  if (!d || !Array.isArray(crmItems) || !crmItems.length) return "";
  const total = crmItems.reduce((a, it) => a + Math.round(Number(it.amount) || 0), 0);
  const line = `Hôm nay nộp CRM ${fmtCrmK(total)}${crmItems.length > 1 ? ` (${crmItems.length} lần: ${crmItems.map(it => fmtCrmK(it.amount)).join(" + ")})` : ""}`;
  const lines = String(d.note || "").split(/\r?\n/).filter(l => !/^Hôm nay nộp CRM\b/.test(l.trim()));
  while (lines.length && !lines[lines.length - 1].trim()) lines.pop();
  lines.push(line);
  d.note = lines.join("\n").replace(/^\n+/, "");
  return line;
}
