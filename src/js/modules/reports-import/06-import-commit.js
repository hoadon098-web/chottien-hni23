// @chunk reports
import { emitSignal } from "../core/signals.js";
import { clearMgrTouchedStaffOverlays, markDayForceOverwriteForCloud } from "../core/cloud-marks.js";
import { requireStaffPwForCloud } from "../core/cloud-action-pw.js";
import { getMonthKey } from "../core/01-core-dialogs-state.js";
import { saveDB } from "../core/01-save-db.js";
import { ensureMonth, isDayLocked } from "../core/02-month-day-calc.js";
import { setHtml } from "../core/safe-html.js";
import { uiAlert, uiConfirm } from "../core/ui-dialogs.js";
import { escXml, showQuickToast } from "../core/ui-toast.js";
import { invalidateMergeSplitIfInRange } from "../core/merge-split.js";
import { isStaffProtected } from "../core/staff-protect.js";
import { getDayStaffName } from "../pure/day-staff.js";
import { fmt, fmtSigned } from "../pure/format-vn.js";
import { isConfiguredSlot } from "../pure/report-text.js";
import { currentMonth, currentYear } from "../state/core.js";
import { lockedReconcile, managerReconcileResolveFn, pendingManagerReconcileState, setLastUploadCommitOutcome, setManagerReconcileResolveFn, setPendingManagerReconcileState } from "../state/reports-import.js";
import { isEffectiveReportRowsLocked } from "../core/edit-guards.js";
import { blockIfStaffCloudAccount } from "../core/manager-guard.js";
import { addDayActivityLog } from "../core/activity-log.js";
import { closeUploadModal } from "./01-upload-parse-files.js";
import { mustEl } from "../core/dom.js";
import { planDayImportUndo, restoreDayUndoParts } from "../pure/day-undo-scope.js";
import { managerPreviewStaffMode } from "../state/session.js";
import { bccsFileCheck } from "./16-bccs-parser.js";
import { keepMatchedReport, noteLockedAllMatch, reconcileSourceHtml, storeSharedDraft } from "./18b-keep-report.js";
import { approvedCardLines, approvedCardsHtml } from "./18c-approved-cards.js";
import { isLockedReconcile, reconcileRowText, setLockedReconcileNote } from "./18-locked-day-reconcile.js";
import { addKindValues, comparedKeys, copyKindSums, reportKind } from "./19-report-kinds.js";
import { dropDaySplit, restoreDaySplit } from "../pure/day-split.js";

/** @param {number} dayNum */
export function undoDayImport(dayNum) {
  if (blockIfStaffCloudAccount("Hoàn tác lần nạp báo cáo")) return;
  if (isDayLocked(dayNum)) {
    uiAlert(`Ngày ${dayNum} đang khóa chỉnh sửa!`);
    return;
  }
  const startMk = getMonthKey();
  // kiểm tra lại sau khi nhập mật khẩu / bấm xác nhận — trong lúc chờ có thể đã đổi tháng hoặc ngày vừa bị khóa sổ.
  const getUndoDay = () => {
    if (getMonthKey() !== startMk) return null;
    if (isDayLocked(dayNum)) {
      uiAlert(`🔒 Ngày ${dayNum} vừa được khóa sổ — không thể hoàn tác lần nạp báo cáo!`);
      return null;
    }
    const cur = ensureMonth().days[dayNum];
    return cur && cur.undoSnapshot ? cur : null;
  };
  const doUndo = async () => {
    let d = getUndoDay();
    if (!d) return;
    const snap = d.undoSnapshot;
    const edited = planDayImportUndo(snap, d).editedLabels;
    // V25.1: chỉ hỏi khi phần sắp trả lại đã có người sửa sau lần nạp
    if (edited.length) {
      if (!(await uiConfirm(`Hoàn tác lần nạp ${snap.label || "báo cáo"} (Ngày ${dayNum})?\n\nPhần ${edited.join(", ")} đã được sửa sau lần nạp này. Các số sửa sau đó ở phần này sẽ MẤT.\nCác phần khác được giữ nguyên.`))) return;
      d = getUndoDay();
      if (!d || d.undoSnapshot !== snap) return;
    }
    const plan = planDayImportUndo(snap, d);
    emitSignal("undoPoint", `Hoàn tác nạp báo cáo (Ngày ${dayNum})`, null, dayNum);
    restoreDayUndoParts(d, snap, plan.restore);
    if (plan.untouched) restoreDaySplit(d, snap); else dropDaySplit(d);
    d.undoSnapshot = null;
    const mergeInv = !!invalidateMergeSplitIfInRange(dayNum);
    const mkNow = getMonthKey();
    clearMgrTouchedStaffOverlays(mkNow, dayNum, [0, 1, 2, 3, 4, 5, 6, 7, 8]);
    addDayActivityLog(dayNum, `↩ Hoàn tác nạp báo cáo (${snap.label || ""})`);
    markDayForceOverwriteForCloud(mkNow, dayNum);
    saveDB(mergeInv ? [`${mkNow}/day/${dayNum}`, `${mkNow}/meta`] : `${mkNow}/day/${dayNum}`);
    emitSignal("render");
    uiAlert(`Đã hoàn tác lần nạp ${snap.label || "báo cáo"} của Ngày ${dayNum}!${plan.untouched ? "" : "\n\nSố nhập sau lần nạp ở các phần khác được giữ nguyên."}`);
  };
  if (isEffectiveReportRowsLocked() && isStaffProtected()) {
    requireStaffPwForCloud(`Hoàn tác lần nạp báo cáo (Ngày ${dayNum})`, doUndo);
    return;
  }
  return doUndo();
}

/** @param {HniImportPayload} payload @param {HniSelectedExtra[]} selectedExtras @param {HniDay} dayObj */
export function buildCombinedImportPreview(payload, selectedExtras, dayObj) {
  const kind = reportKind(payload.type), extras = selectedExtras || [];
  const combinedSums = copyKindSums(kind, payload.knownSums);
  extras.forEach((item) => {
    if (item.targetSlot >= 0 && item.targetSlot <= 8) addKindValues(kind, combinedSums, item.targetSlot, item.values);
  });
  const combinedCardItems = kind.previewItems ? kind.previewItems(payload, extras) : [];
  kind.adjustPreview?.(combinedSums, payload, dayObj);
  return { combinedSums, combinedCardItems };
}

/** @param {unknown} v */
const toInt = (v) => Math.round(Number(v) || 0);

/** @param {HniDay} d @param {string} type @param {number} sIdx @param {boolean} hasBankInFile */
export function getStaffReportCurrentTotal(d, type, sIdx, hasBankInFile) {
  return d && d.vals ? getStaffReportIncomingTotal(d.vals, type, sIdx, hasBankInFile) : 0;
}

/** * @param {Record<string, number[]>} combinedSums @param {string} type @param {number} sIdx @param {boolean} hasBankInFile */
export function getStaffReportIncomingTotal(combinedSums, type, sIdx, hasBankInFile) {
  return comparedKeys(reportKind(type), hasBankInFile).reduce((s, k) => s + toInt(combinedSums[k]?.[sIdx]), 0);
}

/** @param {HniDay} d @param {string} type @param {boolean} hasBankInFile */
export function hasAnyExistingDataForReportType(d, type, hasBankInFile) {
  if (!d || !d.vals) return false;
  return comparedKeys(reportKind(type), hasBankInFile).some(k => Array.from({ length: 9 }, (_, s) => toInt(d.vals[k]?.[s])).some(v => v !== 0));
}

export function waitForManagerReconcileModalResolution() {
  return /** @type {Promise<void>} */ (new Promise(resolve => {
    if (!pendingManagerReconcileState) { resolve(); return; }
    setManagerReconcileResolveFn(resolve);
  }));
}
export function notifyManagerReconcileModalResolved() {
  const fn = managerReconcileResolveFn;
  setManagerReconcileResolveFn(null);
  if (typeof fn === "function") fn();
}

/**
 * @param {HniImportPayload} payload
 * @param {HniSelectedExtra[]} selectedExtras
 * @param {boolean} saveExtraToConfig
 * @param {boolean} replaceDayOnlyNames
 */
export function openManagerReconcileModal(payload, selectedExtras, saveExtraToConfig, replaceDayOnlyNames) {
  const targetMk = (payload && payload.targetMk) || getMonthKey();
  if (getMonthKey() !== targetMk) return;
  const m = ensureMonth();
  const { day, type, fileReportedTotal } = payload;
  const d = m.days[day];
  const { combinedSums, combinedCardItems } = buildCombinedImportPreview(payload, selectedExtras, d);
  const kind = reportKind(type), keys = comparedKeys(kind, payload.hasBankInFile);
  const dateLbl = `${String(day).padStart(2, "0")}/${String(currentMonth).padStart(2, "0")}/${currentYear}`;

  const rows = [];
  let cntOk = 0, cntDiff = 0, cntNew = 0;
  let sumCur = 0, sumInc = 0;

  for (let s = 0; s < 9; s++) {
    const curTotal = getStaffReportCurrentTotal(d, type, s, payload.hasBankInFile);
    const incTotal = getStaffReportIncomingTotal(combinedSums, type, s, payload.hasBankInFile);
    /** @type {string[]} */
    const subDiffs = [];
    keys.forEach(k => {
      const cv = toInt(d.vals[k]?.[s]), iv = toInt(combinedSums[k]?.[s]);
      if (cv !== iv && kind.diffLabels) subDiffs.push(`${kind.diffLabels[k]}: ${fmt(cv)} → ${fmt(iv)} (${fmtSigned(iv - cv)})`);
    });
    const hasSubDiff = subDiffs.length > 0;
    const curHasAny = keys.some(k => toInt(d.vals[k]?.[s]) !== 0);
    const incHasAny = keys.some(k => toInt(combinedSums[k]?.[s]) !== 0);

    if (!curHasAny && !incHasAny) continue;

    sumCur += curTotal;
    sumInc += incTotal;

    const matchedExtra = (selectedExtras || []).find(ex => ex.targetSlot === s);
    let dispName = getDayStaffName(m, day, s);
    if (matchedExtra && replaceDayOnlyNames !== false && (s >= 6 || !isConfiguredSlot(m.staff[s])) && (matchedExtra.customShortName || matchedExtra.shortName)) {
      dispName = String(matchedExtra.customShortName || matchedExtra.shortName).trim();
    }

    let status = "ok";
    let defaultChecked = false;
    if (!curHasAny && incHasAny) {
      status = "new";
      defaultChecked = true; // Cột chưa có số NV nhập -> tự tích bổ sung
      cntNew++;
    } else if (curTotal !== incTotal || hasSubDiff) {
      status = "diff";
      defaultChecked = false; // Đã có số NV nhập và bị lệch -> KHÔNG tự ghi đè, để Quản lý tự tích xác nhận!
      cntDiff++;
    } else {
      status = "ok";
      defaultChecked = false;
      cntOk++;
    }

    const missingCardDetail = status === "ok" && incHasAny && !!kind.missesDetail?.(d, combinedCardItems, s);
    rows.push({
      sIdx: s,
      dispName,
      curTotal,
      incTotal,
      diff: incTotal - curTotal,
      status,
      defaultChecked: defaultChecked || missingCardDetail,
      missingCardDetail,
      subDiffs
    });
  }

  const locked = isLockedReconcile(day);
  if (locked && !rows.some(r => r.status !== "ok")) {
    noteLockedAllMatch(payload, d, rows.length, kind.itemsNotInDay?.(payload, d) || []);
    return;
  }
  setPendingManagerReconcileState({
    payload,
    targetMk,
    selectedExtras: selectedExtras || [],
    saveExtraToConfig: !!saveExtraToConfig,
    replaceDayOnlyNames: replaceDayOnlyNames !== false,
    preview: !!managerPreviewStaffMode,
    rows
  });

  const titleEl = document.getElementById("managerReconcileTitle");
  if (titleEl) titleEl.textContent = `⚖️ ĐỐI SOÁT ${locked ? "SAU KHÓA SỔ: " : ""}${kind.longName.toUpperCase()} — NGÀY ${dateLbl}`;

  const descEl = document.getElementById("managerReconcileDesc");
  if (descEl) {
    setHtml(descEl, reconcileSourceHtml(payload) + approvedCardsHtml(m, payload) + (locked
      ? `Ngày <strong>${dateLbl}</strong> đã khóa sổ. Tích những cột muốn <strong>lấy số mới</strong>; cột không tích giữ nguyên số đã chốt. Lấy số xong app tự khóa sổ lại.`
      : `Ngày <strong>${dateLbl}</strong> đã có số liệu do nhân viên (hoặc quản lý) nhập trước đó. Hệ thống <strong>KHÔNG tự động ghi đè</strong> các cột đang lệch — hãy kiểm tra bảng đối chiếu bên dưới rồi tích chọn những cột bạn muốn cập nhật theo file Quản lý:`));
  }

  const fileChkEl = document.getElementById("managerReconcileFileCheck");
  if (fileChkEl) {
    if (typeof fileReportedTotal === "number" && !isNaN(fileReportedTotal)) {
      const fDiff = sumInc - fileReportedTotal;
      fileChkEl.style.display = "block";
      fileChkEl.className = fDiff === 0 ? "rec-file-check is-ok" : "rec-file-check is-warn";
      fileChkEl.textContent = fDiff === 0
        ? `✓ Kiểm tra tổng file báo cáo: Tổng các nhân viên bóc tách (${fmt(sumInc)} đ) KHỚP 100% dòng Tổng cộng của file (${fmt(fileReportedTotal)} đ)!`
        : `⚠️ Đối chiếu dòng Tổng cộng của file (${fmt(fileReportedTotal)} đ) vs. tổng các NV khớp (${fmt(sumInc)} đ): lệch ${fmtSigned(fDiff)} đ (có thể do bỏ qua NV lạ chưa gán).`;
    } else {
      const chk = bccsFileCheck(payload);
      fileChkEl.style.display = chk ? "block" : "none";
      fileChkEl.className = `rec-file-check is-${chk && chk.ok ? "ok" : "warn"}`;
      fileChkEl.textContent = chk ? chk.text : "";
    }
  }

  const kpiEl = document.getElementById("managerReconcileKpi");
  if (kpiEl) {
    const totalDiff = sumInc - sumCur;
    setHtml(kpiEl, `
      <div class="reconcile-kpi-card is-ok"><div class="rk-lbl">Khớp hoàn toàn</div><div class="rk-val">✓ ${cntOk} NV</div></div>
      <div class="reconcile-kpi-card ${cntDiff > 0 ? "is-err" : "is-ok"}"><div class="rk-lbl">Lệch số liệu</div><div class="rk-val">${cntDiff > 0 ? "⚠️ " + cntDiff + " NV" : "0 NV"}</div></div>
      <div class="reconcile-kpi-card is-new"><div class="rk-lbl">Chưa nhập (Mới)</div><div class="rk-val">🆕 ${cntNew} NV</div></div>
      <div class="reconcile-kpi-card ${totalDiff === 0 ? "is-ok" : "is-err"}"><div class="rk-lbl">Tổng bảng → Tổng BC</div><div class="rk-val u-fs-13px">${fmt(sumCur)} → ${fmt(sumInc)}</div></div>
    `);
  }

  const tbody = document.getElementById("managerReconcileTbody");
  if (tbody) {
    setHtml(tbody, rows.map(r => {
      const rowCls = r.status === "diff" ? "rec-row-diff" : (r.status === "new" ? "rec-row-new" : "rec-row-ok");
      const statusHtml = r.status === "ok"
        ? (r.missingCardDetail
            ? `<span class="qc-pill ok">✓ Khớp tiền 0đ</span> <span class="u-fs-11_5px_c-1d4ed8">(Tích để gắn thêm chi tiết khoản thẻ)</span>`
            : `<span class="qc-pill ok">✓ Khớp hoàn toàn 0đ</span>`)
        : (r.status === "new"
            ? `<span class="qc-pill u-b-dbeafe_c-1e40af">🆕 NV chưa nhập — tự động tích bổ sung</span>`
            : `<span class="qc-pill err">⚠️ Lệch so với số NV nhập</span>`);
      const detailHtml = r.subDiffs.length
        ? `<div class="rec-sub-list">${r.subDiffs.map(x => `• ${escXml(x)}`).join("<br/>")}</div>`
        : (r.status === "diff" && r.incTotal === 0 ? `<div class="rec-sub-list">• File Quản lý không có số của NV này (NV đã nhập tay ${fmt(r.curTotal)} đ)</div>` : "");
      const disChk = (r.status === "ok" && !r.missingCardDetail) ? "disabled" : "";
      return `
        <tr class="${rowCls}">
          <td class="center"><input type="checkbox" class="mgr-reconcile-chk" data-sidx="${r.sIdx}" data-status="${r.status}" ${r.defaultChecked ? "checked" : ""} ${disChk} data-act-change="updateManagerReconcileBtnLabel()" aria-label="Chọn ${escXml(String(r.dispName || ""))}" /></td>
          <td class="left"><strong>${escXml(r.dispName)}</strong></td>
          <td><strong>${fmt(r.curTotal)}</strong></td>
          <td><strong class="u-c-1d4ed8">${fmt(r.incTotal)}</strong></td>
          <td class="${r.diff === 0 ? "ok" : (r.status === "new" ? "" : "err")}">${r.diff === 0 ? "0" : fmtSigned(r.diff)}</td>
          <td class="left u-ws-normal">${statusHtml}${detailHtml}</td>
        </tr>
      `;
    }).join(""));
  }

  mustEl("btnCloseManagerReconcile").textContent = locked ? "✕ Bỏ qua" : "✕ Đóng (Giữ nguyên)";
  mustEl("lblSkipManagerReconcile").textContent = locked ? "Bỏ qua, giữ số đã chốt" : "Chỉ xem đối soát (Không sửa gì)";
  closeUploadModal();
  updateManagerReconcileBtnLabel();
  mustEl("managerReconcileModal").classList.add("open");
}

export function updateManagerReconcileBtnLabel() {
  const chks = Array.from(document.querySelectorAll(".mgr-reconcile-chk"));
  const checkedCnt = chks.filter(c => c.checked && !c.disabled).length;
  const diffCnt = chks.filter(c => c.dataset.status === "diff").length;
  const btn = document.getElementById("btnApplyManagerReconcile");
  const hint = document.getElementById("managerReconcileSelHint");
  if (hint) {
    hint.textContent = checkedCnt > 0
      ? `Đang chọn cập nhật ${checkedCnt} cột nhân viên`
      : (diffCnt > 0 ? "Chưa chọn cột nào — số liệu nhân viên đang được giữ nguyên" : "Tất cả cột đã khớp 100%!");
  }
  if (btn) {
    btn.disabled = (checkedCnt === 0);
    btn.textContent = checkedCnt > 0 ? `✓ ${lockedReconcile ? "Lấy số mới cho" : "Áp dụng"} ${checkedCnt} cột đã chọn` : "✓ Đã khớp / Chưa chọn cột cập nhật";
  }
}

/** @param {boolean} selectAll */
export function toggleAllManagerReconcileDiffs(selectAll) {
  document.querySelectorAll(".mgr-reconcile-chk").forEach(chk => {
    if (chk.disabled) return;
    if (chk.dataset.status === "diff") {
      chk.checked = !!selectAll;
    }
  });
  updateManagerReconcileBtnLabel();
}

// V25.1: đóng bảng đối soát mà còn cột lệch thì hỏi có giữ báo cáo này làm báo cáo mới nhất không.
// Giữ lại thì "Cần duyệt" và nhân viên tiếp tục được nhắc số lệch; nạp nhầm file thì chọn bỏ.
/** @param {{ payload: HniImportPayload, targetMk: string, rows: HniReconcileRow[], preview?: boolean }} st */
async function offerKeepReconciledReport(st) {
  const payload = st && st.payload;
  const draft = payload && payload.sharedReportDraft;
  const diffRows = ((st && st.rows) || []).filter((/** @type {HniReconcileRow} */ r) => r && r.status !== "ok");
  if (!draft || !draft.text || st.preview || isLockedReconcile(payload.day)) return;
  if (!diffRows.length) {
    if (getMonthKey() === st.targetMk && !isDayLocked(payload.day)) keepMatchedReport(payload);
    return;
  }
  /** @returns {HniDay | null} */
  const dayNow = () => (getMonthKey() === st.targetMk && !isDayLocked(payload.day) ? ensureMonth().days[payload.day] || null : null);
  if (!dayNow()) return;
  const lines = diffRows.map((/** @type {HniReconcileRow} */ r) => `• ${r.dispName}: ${fmtSigned(r.diff)}đ`).join("\n");
  const keep = await uiConfirm(`Báo cáo vừa nạp khác số trên bảng:\n\n${lines}\n\nSố trên bảng được giữ nguyên. Lưu báo cáo này làm báo cáo mới nhất để còn được nhắc đối soát?\n\nNếu nạp nhầm file, hãy bấm "Bỏ báo cáo này".`,
    { okLabel: "Lưu và nhắc lại", cancelLabel: "Bỏ báo cáo này" });
  const d = keep ? dayNow() : null;
  if (!d) return;
  storeSharedDraft(d, payload, draft);
  addDayActivityLog(payload.day, `📄 QL lưu báo cáo ${String(payload.type).toUpperCase()} mới, chưa áp dụng ${diffRows.length} cột lệch`);
  saveDB(`${getMonthKey()}/day/${payload.day}`);
  emitSignal("render");
}
/** @param {boolean} isAuditOnly */
export async function closeManagerReconcileModal(isAuditOnly) {
  const st = pendingManagerReconcileState;
  if (st) {
    setLastUploadCommitOutcome(isAuditOnly ? "reconciled_only" : "cancelled");
    if (isLockedReconcile(st.payload.day)) {
      const rows = /** @type {HniReconcileRow[]} */ (st.rows || []);
      setLockedReconcileNote("info", "Có lệch, đã bỏ qua và giữ số đã chốt", [...rows.filter(r => r.status !== "ok").map(reconcileRowText), ...approvedCardLines(ensureMonth(), st.payload)]);
    } else if (isAuditOnly) showQuickToast("⚖️ Đã đối soát xong — giữ nguyên toàn bộ số liệu nhân viên!");
  }
  setPendingManagerReconcileState(null);
  mustEl("managerReconcileModal").classList.remove("open");
  try {
    if (st) await offerKeepReconciledReport(st);
  } finally {
    notifyManagerReconcileModalResolved();
  }
}
