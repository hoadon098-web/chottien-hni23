// @chunk reports
// // Hộp thoại nhân viên ngoài danh sách khi nhập báo cáo + chờ hộp thoại BCCS/CCQ (tách từ 06-import-commit.js, V21.4).
import { getMonthKey } from "../core/01-core-dialogs-state.js";
import { ensureMonth } from "../core/02-month-day-calc.js";
import { swallow } from "../core/diag.js";
import { setHtml } from "../core/safe-html.js";
import { isStaffCloudAccount } from "../core/session-role.js";
import { uiAlert, uiConfirm } from "../core/ui-dialogs.js";
import { escXml } from "../core/ui-toast.js";
import { isStaffProtected } from "../core/staff-protect.js";
import { CARD_RULES } from "../pure/app-constants.js";
import { getDayStaffName, getEffectiveStaffForDay } from "../pure/day-staff.js";
import { fmt } from "../pure/format-vn.js";
import { isConfiguredSlot, normalizeStr, stripAccentsVN } from "../pure/report-text.js";
import { hasStaffDayData } from "../core/staff-day-status.js";
import { currentMonth, currentYear } from "../state/core.js";
import { staffConfigUnlocked } from "../state/app-lock.js";
import { activeBccsCcqDay, bccsCcqModalResolveFn, extraStaffImportBusy, extraStaffModalResolveFn, pendingImportState, pendingManagerReconcileState, setBccsCcqModalResolveFn, setExtraStaffImportBusy, setExtraStaffModalResolveFn, setLastUploadCommitOutcome, setPendingImportState, setPendingManagerReconcileState } from "../state/reports-import.js";
import { chkPrefGet } from "../core/check-pref.js";
import { hasFullManagerPrivilege } from "../core/manager-guard.js";
import { closeManagerReconcileModal, hasAnyExistingDataForReportType, notifyManagerReconcileModalResolved, openManagerReconcileModal } from "./06-import-commit.js";
import { isImportLocked, isLockedReconcile, logLockedReconcile, openLockedDayToWrite, reconcileRowText, setLockedReconcileNote } from "./18-locked-day-reconcile.js";
import { approvedCardLines } from "./18c-approved-cards.js";
import { commitImportPayload } from "./17-import-commit-rows-p2.js";
import { mustEl } from "../core/dom.js";

/** @param {HniImportPayload} payload */
export function openExtraStaffModal(payload) {
  const targetMk = (payload && payload.targetMk) || getMonthKey();
  const scopedPayload = (payload && payload.targetMk) ? payload : { ...payload, targetMk };
  setPendingImportState(scopedPayload);
  const m = ensureMonth();
  const { day, type, unknownList, knownMatchedRows } = scopedPayload;
  const dateLbl = `${String(day).padStart(2, "0")}/${String(currentMonth).padStart(2, "0")}`;

  setHtml(document.getElementById("extraStaffDesc"), `Đã khớp <strong>${knownMatchedRows}</strong> dòng thuộc nhân viên trong danh sách <strong>Nhân sự</strong>.<br/>` +
    `Phát sinh <strong>${unknownList.length}</strong> nhân viên mới ngoài danh sách — <strong>Xác nhận gán vào cột trống / NV phụ và tự đổi tên cột thành tên nhân viên mới trong riêng Ngày ${dateLbl}?</strong>`);

  const lblDayOnly = document.getElementById("lblReplaceNameDayOnly");
  if (lblDayOnly) {
    setHtml(lblDayOnly, `Đổi tên cột NV <strong>chỉ riêng ngày ${dateLbl}/${currentYear}</strong>`);
  }
  const btnConf = document.getElementById("btnConfirmExtraStaff");
  if (btnConf) btnConf.textContent = `✓ Xác nhận gán & thay tên trong Ngày ${dateLbl}`;

  // Tìm các ô trống ưu tiên (STT 7..9 trước, rồi STT 1..6 chưa cấu hình) và tránh gợi ý trùng cột
  const emptySlots = [];
  const ovMap = (m.days && m.days[day] && m.days[day].dayStaffOverrides) ? m.days[day].dayStaffOverrides : {};
  /** @param {number} i */
  const isSlotFreeToday = (i) => !isConfiguredSlot(m.staff[i]) && !ovMap[String(i)] && !hasStaffDayData(day, i);
  for (let i = 6; i <= 8; i++) {
    if (isSlotFreeToday(i)) emptySlots.push(i);
  }
  for (let i = 0; i <= 5; i++) {
    if (isSlotFreeToday(i)) emptySlots.push(i);
  }
  for (let i = 6; i <= 8; i++) {
    if (!isConfiguredSlot(m.staff[i]) && !emptySlots.includes(i)) emptySlots.push(i);
  }
  for (let i = 0; i <= 5; i++) {
    if (!isConfiguredSlot(m.staff[i]) && !emptySlots.includes(i)) emptySlots.push(i);
  }

  const usedShortInBatch = new Set();
  for (let s = 0; s < 9; s++) {
    const eff = getEffectiveStaffForDay(m, day, s);
    if (eff && eff.name && !/^nv[1-9]$/i.test(normalizeStr(eff.name))) {
      usedShortInBatch.add(stripAccentsVN(eff.name));
    }
  }
  const allSlotPrefOrder = [...emptySlots, 6, 7, 8, 0, 1, 2, 3, 4, 5].filter((v, i, a) => a.indexOf(v) === i);
  const usedDefaultSlots = new Set();
  const tbody = document.getElementById("extraStaffTbody");
  setHtml(tbody, unknownList.map((u, idx) => {
    let defaultSlot = allSlotPrefOrder.find(s => !usedDefaultSlots.has(s));
    if (defaultSlot === undefined) defaultSlot = 8;
    usedDefaultSlots.add(defaultSlot);
    let suggestedName = String(u.shortName || "").trim();
    if (suggestedName && usedShortInBatch.has(stripAccentsVN(suggestedName)) && u.fullName) {
      const p = u.fullName.trim().split(/\s+/);
      if (p.length >= 2) suggestedName = p.slice(-2).join(" ");
    }
    if (suggestedName && usedShortInBatch.has(stripAccentsVN(suggestedName)) && (u.erpCode || u.bccs)) {
      suggestedName = `${suggestedName} (${String(u.erpCode || u.bccs).slice(-4)})`;
    }
    if (suggestedName) usedShortInBatch.add(stripAccentsVN(suggestedName));

    let detailText = "";
    if (type === "erp") {
      detailText = `ERP: <strong>${fmt(u.values.erp)} đ</strong>`;
    } else if (type === "bccs") {
      detailText = `DV 098: <strong>${fmt(u.values.dv098)} đ</strong> | Bank: <strong>${fmt(u.values.bank)} đ</strong>`;
    } else if (type === "card") {
      detailText = CARD_RULES
        .filter(r => (u.values[r.key] || 0) !== 0)
        .map(r => `${r.label}: <strong>${fmt(u.values[r.key])} đ</strong>`)
        .join(" | ");
    }

    const orderedSlotIdx = [6, 7, 8, 0, 1, 2, 3, 4, 5];
    const slotOptions = orderedSlotIdx.map(sIdx => {
      const eff = getEffectiveStaffForDay(m, day, sIdx);
      const tag = `STT ${sIdx + 1} — ${eff.name}`;
      return `<option value="${sIdx}" ${sIdx === defaultSlot ? "selected" : ""}>${escXml(tag)}</option>`;
    }).join("");

    return `
      <tr>
        <td class="center"><input type="checkbox" class="extra-staff-chk u-w-auto_mw-auto" data-idx="${idx}" checked /></td>
        <td class="left u-ws-normal_wb-break-word"><strong>${escXml(u.displayLabel)}</strong></td>
        <td class="left u-ws-normal">${detailText}</td>
        <td><select class="extra-staff-slot yellow-input" data-idx="${idx}">${slotOptions}</select></td>
        <td><input type="text" class="extra-slot-name-input yellow-input" data-idx="${idx}" value="${escXml(suggestedName)}" placeholder="Tên hiển thị..." title="Tên sẽ thay cho cột được gán chỉ trong riêng Ngày ${dateLbl}" /></td>
      </tr>
    `;
  }).join(""));

  const chkDayOnly = document.getElementById("chkReplaceNameDayOnly");
  if (chkDayOnly) chkDayOnly.checked = chkPrefGet("chkReplaceNameDayOnly", true);

  const chkSave = mustEl("chkSaveExtraToConfig");
  const lockNote = mustEl("extraStaffLockNote");
  const lockedCfg = isStaffCloudAccount() || (isStaffProtected() && !staffConfigUnlocked && !hasFullManagerPrivilege());
  chkSave.checked = false;
  chkSave.disabled = lockedCfg;
  try { const lb = chkSave.closest("label"); if (lb) lb.style.display = isStaffCloudAccount() ? "none" : ""; } catch (e) { swallow(e, "06-import-commit:572"); } // NV không thấy ô lưu Nhân sự cả tháng (Rules cũng chặn NV ghi)
  lockNote.style.display = lockedCfg ? "inline" : "none";

  mustEl("extraStaffModal").classList.add("open");
}
export function waitForExtraStaffModalResolution() {
  return /** @type {Promise<void>} */ (new Promise(resolve => {
    if (!pendingImportState) { resolve(); return; }
    setExtraStaffModalResolveFn(resolve);
  }));
}
export function notifyExtraStaffModalResolved() {
  const fn = extraStaffModalResolveFn;
  setExtraStaffModalResolveFn(null);
  if (typeof fn === "function") fn();
}
export function closeExtraStaffModal() {
  if (pendingImportState) setLastUploadCommitOutcome("cancelled");
  setPendingImportState(null);
  mustEl("extraStaffModal").classList.remove("open");
  notifyExtraStaffModalResolved();
}
/** @param {boolean} includeChecked */
export async function confirmExtraStaffImport(includeChecked) {
  if (!pendingImportState) return;
  if (extraStaffImportBusy) return;
  const payload = pendingImportState;
  const targetMk = payload.targetMk;
  if (targetMk && getMonthKey() !== targetMk) {
    uiAlert("⚠️ Bạn vừa chuyển sang tháng khác — đã hủy nạp số liệu!");
    closeExtraStaffModal();
    return;
  }
  if (payload.day && isImportLocked(payload.day)) {
    uiAlert(`🔒 Ngày ${payload.day} đang khóa chỉnh sửa — mở khóa trước khi nạp số liệu!`);
    closeExtraStaffModal();
    return;
  }
  /** @type {HniSelectedExtra[]} */ const selectedExtras = [];
  if (includeChecked) {
    const chks = document.querySelectorAll(".extra-staff-chk");
    chks.forEach(chk => {
      if (!chk.checked) return;
      const idx = Number(chk.getAttribute("data-idx"));
      const sel = document.querySelector(`.extra-staff-slot[data-idx="${idx}"]`);
      const nameInp = document.querySelector(`.extra-slot-name-input[data-idx="${idx}"]`);
      const targetSlot = sel ? Number(sel.value) : 8;
      const u = payload.unknownList[idx];
      const customShortName = (nameInp ? nameInp.value.trim() : "") || (u && u.shortName) || "";
      selectedExtras.push({ ...u, targetSlot, customShortName });
    });
  }
  const saveCfg = includeChecked && mustEl("chkSaveExtraToConfig").checked;
  // chặn 2 người mới vào CÙNG 1 cột cả khi chỉ gán riêng ngày (trước đây chỉ chặn khi lưu cả tháng:
  // số của 2 người bị cộng chung 1 cột và chỉ còn tên người sau).
  if (!saveCfg && selectedExtras.length) {
    const seenDay = new Map();
    for (const ex of selectedExtras) {
      if (seenDay.has(ex.targetSlot)) {
        uiAlert(`⚠️ Bạn đang chọn 2 nhân viên mới (${seenDay.get(ex.targetSlot)} và ${ex.customShortName || ex.displayLabel}) vào cùng cột STT ${ex.targetSlot + 1}!\nSố tiền của 2 người sẽ bị cộng chung. Hãy chọn mỗi người 1 cột khác nhau.`);
        return;
      }
      seenDay.set(ex.targetSlot, ex.customShortName || ex.displayLabel);
    }
  }
  // người mới bị gán vào cột ĐÃ CÓ SỐ của người khác trong ngày (thường do hết cột trống, máy tự gợi ý
  // sang STT 1..6) -> số sẽ cộng chung vào người đó. Hỏi lại cho chắc, chỉ đồng ý khi đúng là cùng 1 người.
  if (selectedExtras.length) {
    const mChk = ensureMonth();
    const dayChk = payload.day;
    const clash = selectedExtras.filter(ex => {
      const sl = ex.targetSlot;
      if (!(sl >= 0 && sl <= 8) || !hasStaffDayData(dayChk, sl)) return false;
      const eff = getEffectiveStaffForDay(mChk, dayChk, sl);
      return isConfiguredSlot(mChk.staff[sl]) || (eff && eff.isDayTemp);
    });
    if (clash.length) {
      const lines = clash.map(ex => `• ${ex.customShortName || ex.displayLabel} → STT ${ex.targetSlot + 1} (${getDayStaffName(mChk, dayChk, ex.targetSlot)})`).join("\n");
      setExtraStaffImportBusy(true);
      let okMerge = false;
      try {
        okMerge = await uiConfirm(`Cột đã chọn đang có số liệu của người khác trong ngày ${dayChk}:\n${lines}\n\nNếu tiếp tục, tiền của người mới sẽ CỘNG CHUNG vào người đó. Chỉ đồng ý khi đây đúng là cùng 1 người (VD người đó có thêm 1 mã NV khác).`, { okLabel: "Đúng, cộng chung", cancelLabel: "Chọn lại cột" });
      } finally { setExtraStaffImportBusy(false); }
      if (!okMerge) return;
      if (!pendingImportState) return;
      if (targetMk && getMonthKey() !== targetMk) {
        uiAlert("⚠️ Bạn vừa chuyển sang tháng khác — đã hủy nạp số liệu!");
        closeExtraStaffModal();
        return;
      }
      if (payload.day && isImportLocked(payload.day)) {
        uiAlert(`🔒 Ngày ${payload.day} vừa bị khóa chỉnh sửa — đã hủy nạp số liệu!`);
        closeExtraStaffModal();
        return;
      }
    }
  }
  if (saveCfg && selectedExtras.length) {
    const seenSlotMap = new Map();
    for (const ex of selectedExtras) {
      if (seenSlotMap.has(ex.targetSlot)) {
        uiAlert(`⚠️ Bạn đang chọn 2 nhân viên mới (${seenSlotMap.get(ex.targetSlot)} và ${ex.customShortName || ex.displayLabel}) vào cùng cột STT ${ex.targetSlot + 1}!\nHãy chọn mỗi người 1 cột riêng hoặc bỏ tick "Lưu vào cấu hình NHÂN SỰ".`);
        return;
      }
      seenSlotMap.set(ex.targetSlot, ex.customShortName || ex.displayLabel);
    }
  }
  const replaceDayOnly = includeChecked && (document.getElementById("chkReplaceNameDayOnly")?.checked !== false);
  setPendingImportState(null);
  mustEl("extraStaffModal").classList.remove("open");
  routeManagerImportOrReconcile(payload, selectedExtras, saveCfg, replaceDayOnly);
  notifyExtraStaffModalResolved();
}
export function waitForBccsCcqModalResolution() {
  return /** @type {Promise<void>} */ (new Promise(resolve => {
    if (activeBccsCcqDay === null) { resolve(); return; }
    setBccsCcqModalResolveFn(resolve);
  }));
}
export function notifyBccsCcqModalResolved() {
  const fn = bccsCcqModalResolveFn;
  setBccsCcqModalResolveFn(null);
  if (typeof fn === "function") fn();
}

/**
 * @param {HniImportPayload} payload
 * @param {HniSelectedExtra[]} selectedExtras
 * @param {boolean} saveExtraToConfig
 * @param {boolean} replaceDayOnlyNames
 */
export function routeManagerImportOrReconcile(payload, selectedExtras, saveExtraToConfig, replaceDayOnlyNames) {
  const m = ensureMonth();
  const d = m.days[payload.day];
  if (!isStaffCloudAccount() && (isLockedReconcile(payload.day) || hasAnyExistingDataForReportType(d, payload.type, payload.hasBankInFile))) {
    openManagerReconcileModal(payload, selectedExtras, saveExtraToConfig, replaceDayOnlyNames);
    return;
  }
  commitImportPayload(payload, selectedExtras, saveExtraToConfig, replaceDayOnlyNames, null);
}

export function applyManagerReconcileSelection() {
  if (!pendingManagerReconcileState) return;
  const st = pendingManagerReconcileState;
  const targetMk = st.targetMk || (st.payload && st.payload.targetMk);
  if (targetMk && getMonthKey() !== targetMk) {
    uiAlert("⚠️ Bạn vừa chuyển sang tháng khác — đã hủy áp dụng đối soát để tránh ghi nhầm tháng!");
    closeManagerReconcileModal(false);
    return;
  }
  const day = st.payload && st.payload.day;
  if (day && isImportLocked(day)) {
    uiAlert(`🔒 Ngày ${day} đang khóa chỉnh sửa — mở khóa trước khi áp dụng số liệu!`);
    closeManagerReconcileModal(false);
    return;
  }
  const selectedSlots = Array.from(document.querySelectorAll(".mgr-reconcile-chk"))
    .filter(chk => chk.checked && !chk.disabled)
    .map(chk => Number(chk.dataset.sidx))
    .filter(n => !isNaN(n) && n >= 0 && n <= 8);

  if (!selectedSlots.length) {
    closeManagerReconcileModal(true);
    return;
  }
  const okModalSlots = (st.rows || [])
    .filter((/** @type {HniReconcileRow} */ r) => r && r.status === "ok" && !r.missingCardDetail && !selectedSlots.includes(r.sIdx))
    .map((/** @type {HniReconcileRow} */ r) => r.sIdx);
  const hasUncheckedDiffs = (st.rows || []).some((/** @type {HniReconcileRow} */ r) =>
    r && (r.status !== "ok" || r.missingCardDetail) && !selectedSlots.includes(r.sIdx)
  );
  setPendingManagerReconcileState(null);
  mustEl("managerReconcileModal").classList.remove("open");
  if (isLockedReconcile(day)) {
    const rows = /** @type {HniReconcileRow[]} */ (st.rows || []);
    const taken = rows.filter(r => selectedSlots.includes(r.sIdx)).map(reconcileRowText);
    const left = rows.filter(r => r.status !== "ok" && !selectedSlots.includes(r.sIdx)).map(r => `Bỏ qua ${reconcileRowText(r)}`);
    openLockedDayToWrite(day);
    logLockedReconcile(day, taken);
    setLockedReconcileNote("ok", "Đã lấy số mới vào bảng", [...taken, ...left, ...approvedCardLines(ensureMonth(), st.payload), `Nếu đã in giấy nộp tiền Ngày ${day}, hãy kiểm tra và in lại.`]);
  }
  commitImportPayload(st.payload, st.selectedExtras, st.saveExtraToConfig, st.replaceDayOnlyNames, selectedSlots, {
    okModalSlots,
    hasUncheckedDiffs
  });
  notifyManagerReconcileModalResolved();
}
