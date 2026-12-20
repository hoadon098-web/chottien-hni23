import { managerReconcileResolveFn, pendingManagerReconcileState, setLastUploadCommitOutcome, setManagerReconcileResolveFn, setPendingManagerReconcileState } from "../state/reports-import.js";
import { addDayActivityLog, blockIfStaffCloudAccount, isEffectiveReportRowsLocked } from "../undo-auth-admin/07-act-as-staff.js";
import { CARD_RULES } from "../pure/app-constants.js";
import { clampImportMoneyInt, isConfiguredSlot, stripAccentsVN } from "../pure/report-text.js";
import { clearMgrTouchedStaffOverlays } from "./00-reports-core-helpers.js";
import { closeUploadModal } from "./01-upload-parse-files.js";
import { commitImportPayload } from "../core/ports.js";
import { currentMonth, currentYear } from "../state/core.js";
import { ensureMonth } from "../core/02-month-day-calc.js";
import { escXml, showQuickToast } from "../core/ui-toast.js";
import { fmt, fmtSigned } from "../pure/format-vn.js";
import { getDayStaffName } from "../pure/day-staff.js";
import { getMonthKey } from "../core/01-core-dialogs-state.js";
import { saveDB } from "../core/01-core-dialogs-state-p2.js";
import { isStaffCloudAccount } from "../undo-auth-admin/06-staff-code-unlock.js";
import { renderApp } from "../render-views/02-render-views.js";
import { invalidateMergeSplitIfInRange } from "../data-mutations/08-debt-split-month-cfg.js";
import { isDayLocked } from "../data-mutations/04-data-mutations-p2.js";
import { isStaffProtected } from "../print-export-storage/06-staff-password.js";
import { markDayForceOverwriteForCloud } from "../cloud-sync/01-cloud-config-core.js";
import { pushUndoState } from "../undo-auth-admin/01-undo-redo.js";
import { requireStaffPwForCloud } from "../cloud-sync/15-cloud-modal-ui.js";
import { setHtml } from "../core/safe-html.js";
import { uiAlert } from "../core/ui-dialogs.js";

export function undoDayImport(dayNum) {
  if (blockIfStaffCloudAccount("Hoàn tác lần nạp báo cáo")) return;
  if (isDayLocked(dayNum)) {
    uiAlert(`Ngày ${dayNum} đang khóa chỉnh sửa!`);
    return;
  }
  const startMk = getMonthKey();
  const doUndo = () => {
    // kiểm tra lại sau khi nhập mật khẩu — trong lúc chờ có thể đã đổi tháng hoặc ngày vừa bị khóa sổ.
    if (getMonthKey() !== startMk) return;
    if (isDayLocked(dayNum)) {
      uiAlert(`🔒 Ngày ${dayNum} vừa được khóa sổ — không thể hoàn tác lần nạp báo cáo!`);
      return;
    }
    const m = ensureMonth();
    const d = m.days[dayNum];
    if (!d || !d.undoSnapshot) return;
    pushUndoState(`Hoàn tác nạp báo cáo (Ngày ${dayNum})`, null, dayNum);
    const snap = d.undoSnapshot;
    d.vals = JSON.parse(JSON.stringify(snap.vals));
    d.cardItems = JSON.parse(JSON.stringify(snap.cardItems || []));
    if (snap.ckDvReport !== undefined) {
      d.ckDvReport = snap.ckDvReport ? JSON.parse(JSON.stringify(snap.ckDvReport)) : null;
    }
    if (Array.isArray(snap.bccsCcqItems)) {
      d.bccsCcqItems = JSON.parse(JSON.stringify(snap.bccsCcqItems));
    }
    if (snap.dayStaffOverrides && typeof snap.dayStaffOverrides === "object") {
      d.dayStaffOverrides = JSON.parse(JSON.stringify(snap.dayStaffOverrides));
    }
    if (snap.calcLog && typeof snap.calcLog === "object") {
      d.calcLog = JSON.parse(JSON.stringify(snap.calcLog));
    }
    if (snap.cardPool !== undefined) {
      if (snap.cardPool) d.cardPool = JSON.parse(JSON.stringify(snap.cardPool));
      else delete d.cardPool;
    }
    if (snap.cardClaims !== undefined) {
      if (snap.cardClaims) d.cardClaims = JSON.parse(JSON.stringify(snap.cardClaims));
      else delete d.cardClaims;
    }
    if (snap.ckClaims !== undefined) {
      if (snap.ckClaims) d.ckClaims = JSON.parse(JSON.stringify(snap.ckClaims));
      else delete d.ckClaims;
    }
    if (snap.hd098 !== undefined) {
      d.hd098 = snap.hd098 ? JSON.parse(JSON.stringify(snap.hd098)) : null;
    }
    if (snap.note !== undefined) {
      d.note = String(snap.note || "");
    }
    d.splitBM = snap.splitBM ? [...snap.splitBM] : null;
    d.splitDV = snap.splitDV ? [...snap.splitDV] : null;
    d.undoSnapshot = null;
    const mergeInv = (typeof invalidateMergeSplitIfInRange === "function") ? !!invalidateMergeSplitIfInRange(dayNum) : false;
    const mkNow = getMonthKey();
    clearMgrTouchedStaffOverlays(mkNow, dayNum, [0, 1, 2, 3, 4, 5, 6, 7, 8]);
    addDayActivityLog(dayNum, `↩ Hoàn tác nạp báo cáo (${snap.label || ""})`);
    markDayForceOverwriteForCloud(mkNow, dayNum);
    saveDB(mergeInv ? [`${mkNow}/day/${dayNum}`, `${mkNow}/meta`] : `${mkNow}/day/${dayNum}`);
    renderApp();
    uiAlert(`Đã hoàn tác dữ liệu Ngày ${dayNum} về trạng thái trước lần nạp báo cáo!`);
  };
  if (isEffectiveReportRowsLocked() && isStaffProtected()) {
    requireStaffPwForCloud(`Hoàn tác lần nạp báo cáo (Ngày ${dayNum})`, doUndo);
  } else {
    doUndo();
  }
}

export function ccqItemSig(x) {
  return `${stripAccentsVN(x && x.label ? x.label : "")}|${Math.round(Number(x && x.amount) || 0)}|${x && x.hintStaffIdx !== undefined ? x.hintStaffIdx : -1}`;
}

export function matchCcqPairsDetailed(prevList, incomingList) {
  const prev = Array.isArray(prevList) ? prevList : [];
  const inc = Array.isArray(incomingList) ? incomingList : [];
  const usedPrev = new Set();
  const matchedPrevForInc = new Array(inc.length).fill(null);
  const prevIdxById = new Map();
  prev.forEach((x, idx) => {
    if (x && x.id && !prevIdxById.has(x.id)) prevIdxById.set(x.id, idx);
  });
  inc.forEach((c, idx) => {
    if (!c || !c.id) return;
    const pi = prevIdxById.get(c.id);
    if (pi !== undefined && !usedPrev.has(pi)) {
      usedPrev.add(pi);
      matchedPrevForInc[idx] = prev[pi];
    }
  });
  const prevQueueBySig = new Map();
  prev.forEach((x, idx) => {
    if (!x || usedPrev.has(idx)) return;
    const sig = ccqItemSig(x);
    if (!prevQueueBySig.has(sig)) prevQueueBySig.set(sig, []);
    prevQueueBySig.get(sig).push(idx);
  });
  inc.forEach((c, idx) => {
    if (!c || matchedPrevForInc[idx]) return;
    const sig = ccqItemSig(c);
    const q = prevQueueBySig.get(sig);
    if (q && q.length) {
      const pi = q.shift();
      usedPrev.add(pi);
      matchedPrevForInc[idx] = prev[pi];
    }
  });
  return { matched: matchedPrevForInc, usedPrev };
}

export function matchCcqPairs(prevList, incomingList) {
  return matchCcqPairsDetailed(prevList, incomingList).matched;
}

export function buildCombinedImportPreview(payload, selectedExtras, dayObj) {
  const { type, knownSums } = payload;
  const combinedSums = {};
  if (type === "erp") {
    combinedSums.erp = Array.from({ length: 9 }, (_, s) => clampImportMoneyInt(knownSums.erp?.[s]));
  } else if (type === "card") {
    CARD_RULES.forEach(r => { combinedSums[r.key] = Array.from({ length: 9 }, (_, s) => clampImportMoneyInt(knownSums[r.key]?.[s])); });
  } else if (type === "bccs") {
    combinedSums.dv098 = Array.from({ length: 9 }, (_, s) => clampImportMoneyInt(knownSums.dv098?.[s]));
    combinedSums.bank = Array.from({ length: 9 }, (_, s) => clampImportMoneyInt(knownSums.bank?.[s]));
  }
  const combinedCardItems = (type === "card" && Array.isArray(payload.knownCardItems)) ? [...payload.knownCardItems] : [];
  (selectedExtras || []).forEach(item => {
    const slot = item.targetSlot;
    if (slot < 0 || slot > 8) return;
    if (type === "erp") {
      combinedSums.erp[slot] = clampImportMoneyInt(combinedSums.erp[slot] + (item.values.erp || 0));
    } else if (type === "card") {
      CARD_RULES.forEach(r => { combinedSums[r.key][slot] = clampImportMoneyInt(combinedSums[r.key][slot] + (item.values[r.key] || 0)); });
      if (Array.isArray(item.items)) {
        item.items.forEach(ci => combinedCardItems.push({ ...ci, staffIdx: slot }));
      }
    } else if (type === "bccs") {
      combinedSums.dv098[slot] = clampImportMoneyInt(combinedSums.dv098[slot] + (item.values.dv098 || 0));
      combinedSums.bank[slot] = clampImportMoneyInt(combinedSums.bank[slot] + (item.values.bank || 0));
    }
  });
  if (type === "bccs" && dayObj && Array.isArray(dayObj.bccsCcqItems) && dayObj.bccsCcqItems.length) {
    const ccqInPayload = Array.isArray(payload.knownCcqItems) ? payload.knownCcqItems : [];
    const matchedPrev = matchCcqPairs(dayObj.bccsCcqItems, ccqInPayload);
    ccqInPayload.forEach((c, idx) => {
      const prev = matchedPrev[idx];
      if (c && prev && prev.status === "applied") {
        const aIdx = Number(prev.assignedStaffIdx);
        if (Number.isInteger(aIdx) && aIdx >= 0 && aIdx <= 8) {
          combinedSums.dv098[aIdx] = clampImportMoneyInt(combinedSums.dv098[aIdx] + clampImportMoneyInt(c.amount));
        }
      }
    });
  }
  return { combinedSums, combinedCardItems };
}

export function getStaffReportCurrentTotal(d, type, sIdx, hasBankInFile) {
  if (!d || !d.vals) return 0;
  if (type === "erp") return Math.round(Number(d.vals.erp?.[sIdx]) || 0);
  if (type === "card") return CARD_RULES.reduce((s, r) => s + Math.round(Number(d.vals[r.key]?.[sIdx]) || 0), 0);
  if (type === "bccs") return Math.round(Number(d.vals.dv098?.[sIdx]) || 0) + (hasBankInFile === false ? 0 : Math.round(Number(d.vals.bank?.[sIdx]) || 0));
  return 0;
}

export function getStaffReportIncomingTotal(combinedSums, type, sIdx, hasBankInFile) {
  if (type === "erp") return Math.round(Number(combinedSums.erp?.[sIdx]) || 0);
  if (type === "card") return CARD_RULES.reduce((s, r) => s + Math.round(Number(combinedSums[r.key]?.[sIdx]) || 0), 0);
  if (type === "bccs") return Math.round(Number(combinedSums.dv098?.[sIdx]) || 0) + (hasBankInFile === false ? 0 : Math.round(Number(combinedSums.bank?.[sIdx]) || 0));
  return 0;
}

export function hasAnyExistingDataForReportType(d, type, hasBankInFile) {
  if (!d || !d.vals) return false;
  for (let s = 0; s < 9; s++) {
    if (type === "erp" && Math.round(Number(d.vals.erp?.[s]) || 0) !== 0) return true;
    if (type === "card" && CARD_RULES.some(r => Math.round(Number(d.vals[r.key]?.[s]) || 0) !== 0)) return true;
    if (type === "bccs" && (Math.round(Number(d.vals.dv098?.[s]) || 0) !== 0 || (hasBankInFile !== false && Math.round(Number(d.vals.bank?.[s]) || 0) !== 0))) return true;
  }
  return false;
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

export function routeManagerImportOrReconcile(payload, selectedExtras, saveExtraToConfig, replaceDayOnlyNames) {
  const m = ensureMonth();
  const d = m.days[payload.day];
  if (!isStaffCloudAccount() && hasAnyExistingDataForReportType(d, payload.type, payload.hasBankInFile)) {
    openManagerReconcileModal(payload, selectedExtras, saveExtraToConfig, replaceDayOnlyNames);
    return;
  }
  commitImportPayload(payload, selectedExtras, saveExtraToConfig, replaceDayOnlyNames, null);
}

export function openManagerReconcileModal(payload, selectedExtras, saveExtraToConfig, replaceDayOnlyNames) {
  const targetMk = (payload && payload.targetMk) || getMonthKey();
  if (getMonthKey() !== targetMk) return;
  const m = ensureMonth();
  const { day, type, fileReportedTotal } = payload;
  const d = m.days[day];
  const { combinedSums, combinedCardItems } = buildCombinedImportPreview(payload, selectedExtras, d);
  const typeNames = { erp: "Báo cáo ERP (Doanh số bán)", card: "Báo cáo Thanh toán Thẻ / QR", bccs: "Báo cáo BCCS2 (DV 098 & Bank)" };
  const dateLbl = `${String(day).padStart(2, "0")}/${String(currentMonth).padStart(2, "0")}/${currentYear}`;

  const rows = [];
  let cntOk = 0, cntDiff = 0, cntNew = 0;
  let sumCur = 0, sumInc = 0;

  for (let s = 0; s < 9; s++) {
    const curTotal = getStaffReportCurrentTotal(d, type, s, payload.hasBankInFile);
    const incTotal = getStaffReportIncomingTotal(combinedSums, type, s, payload.hasBankInFile);
    let subDiffs = [];
    let hasSubDiff = false;
    if (type === "card") {
      CARD_RULES.forEach(r => {
        const cv = Math.round(Number(d.vals[r.key]?.[s]) || 0);
        const iv = Math.round(Number(combinedSums[r.key]?.[s]) || 0);
        if (cv !== iv) {
          hasSubDiff = true;
          subDiffs.push(`${r.label}: ${fmt(cv)} → ${fmt(iv)} (${fmtSigned(iv - cv)})`);
        }
      });
    } else if (type === "bccs") {
      const cDv = Math.round(Number(d.vals.dv098?.[s]) || 0);
      const iDv = Math.round(Number(combinedSums.dv098?.[s]) || 0);
      const cBk = payload.hasBankInFile === false ? 0 : Math.round(Number(d.vals.bank?.[s]) || 0);
      const iBk = payload.hasBankInFile === false ? 0 : Math.round(Number(combinedSums.bank?.[s]) || 0);
      if (cDv !== iDv || cBk !== iBk) {
        hasSubDiff = true;
        if (cDv !== iDv) subDiffs.push(`DV 098: ${fmt(cDv)} → ${fmt(iDv)} (${fmtSigned(iDv - cDv)})`);
        if (cBk !== iBk) subDiffs.push(`Bank: ${fmt(cBk)} → ${fmt(iBk)} (${fmtSigned(iBk - cBk)})`);
      }
    }

    const curHasAny = (type === "card")
      ? CARD_RULES.some(r => Math.round(Number(d.vals[r.key]?.[s]) || 0) !== 0)
      : (type === "bccs"
          ? (Math.round(Number(d.vals.dv098?.[s]) || 0) !== 0 || (payload.hasBankInFile !== false && Math.round(Number(d.vals.bank?.[s]) || 0) !== 0))
          : curTotal !== 0);
    const incHasAny = (type === "card")
      ? CARD_RULES.some(r => Math.round(Number(combinedSums[r.key]?.[s]) || 0) !== 0)
      : (type === "bccs"
          ? (Math.round(Number(combinedSums.dv098?.[s]) || 0) !== 0 || (payload.hasBankInFile !== false && Math.round(Number(combinedSums.bank?.[s]) || 0) !== 0))
          : incTotal !== 0);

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

    const missingCardDetail = (type === "card" && status === "ok" && incHasAny && !(Array.isArray(d.cardItems) && d.cardItems.some(it => it.staffIdx === s)) && combinedCardItems.some(it => it.staffIdx === s));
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

  setPendingManagerReconcileState({
    payload,
    targetMk,
    selectedExtras: selectedExtras || [],
    saveExtraToConfig: !!saveExtraToConfig,
    replaceDayOnlyNames: replaceDayOnlyNames !== false,
    rows
  });

  const titleEl = document.getElementById("managerReconcileTitle");
  if (titleEl) titleEl.textContent = `⚖️ ĐỐI SOÁT ${typeNames[type].toUpperCase()} — NGÀY ${dateLbl}`;

  const descEl = document.getElementById("managerReconcileDesc");
  if (descEl) {
    setHtml(descEl, `Ngày <strong>${dateLbl}</strong> đã có số liệu do nhân viên (hoặc quản lý) nhập trước đó. Hệ thống <strong>KHÔNG tự động ghi đè</strong> các cột đang lệch — hãy kiểm tra bảng đối chiếu bên dưới rồi tích chọn những cột bạn muốn cập nhật theo file Quản lý:`);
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
      fileChkEl.style.display = "none";
    }
  }

  const kpiEl = document.getElementById("managerReconcileKpi");
  if (kpiEl) {
    const totalDiff = sumInc - sumCur;
    setHtml(kpiEl, `
      <div class="reconcile-kpi-card is-ok"><div class="rk-lbl">Khớp hoàn toàn</div><div class="rk-val">✓ ${cntOk} NV</div></div>
      <div class="reconcile-kpi-card ${cntDiff > 0 ? "is-err" : "is-ok"}"><div class="rk-lbl">Lệch số liệu</div><div class="rk-val">${cntDiff > 0 ? "⚠️ " + cntDiff + " NV" : "0 NV"}</div></div>
      <div class="reconcile-kpi-card is-new"><div class="rk-lbl">Chưa nhập (Mới)</div><div class="rk-val">🆕 ${cntNew} NV</div></div>
      <div class="reconcile-kpi-card ${totalDiff === 0 ? "is-ok" : "is-err"}"><div class="rk-lbl">Tổng bảng → Tổng BC</div><div class="rk-val" style="font-size:13px;">${fmt(sumCur)} → ${fmt(sumInc)}</div></div>
    `);
  }

  const tbody = document.getElementById("managerReconcileTbody");
  if (tbody) {
    setHtml(tbody, rows.map(r => {
      const rowCls = r.status === "diff" ? "rec-row-diff" : (r.status === "new" ? "rec-row-new" : "rec-row-ok");
      const statusHtml = r.status === "ok"
        ? (r.missingCardDetail
            ? `<span class="qc-pill ok">✓ Khớp tiền 0đ</span> <span style="font-size:11.5px; color:#1d4ed8;">(Tích để gắn thêm chi tiết khoản thẻ)</span>`
            : `<span class="qc-pill ok">✓ Khớp hoàn toàn 0đ</span>`)
        : (r.status === "new"
            ? `<span class="qc-pill" style="background:#dbeafe; color:#1e40af;">🆕 NV chưa nhập — tự động tích bổ sung</span>`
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
          <td><strong style="color:#1d4ed8;">${fmt(r.incTotal)}</strong></td>
          <td class="${r.diff === 0 ? "ok" : (r.status === "new" ? "" : "err")}">${r.diff === 0 ? "0" : fmtSigned(r.diff)}</td>
          <td class="left" style="white-space:normal;">${statusHtml}${detailHtml}</td>
        </tr>
      `;
    }).join(""));
  }

  closeUploadModal();
  updateManagerReconcileBtnLabel();
  document.getElementById("managerReconcileModal").classList.add("open");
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
    btn.textContent = checkedCnt > 0 ? `✓ Áp dụng ${checkedCnt} cột đã chọn` : "✓ Đã khớp / Chưa chọn cột cập nhật";
  }
}

export function toggleAllManagerReconcileDiffs(selectAll) {
  document.querySelectorAll(".mgr-reconcile-chk").forEach(chk => {
    if (chk.disabled) return;
    if (chk.dataset.status === "diff") {
      chk.checked = !!selectAll;
    }
  });
  updateManagerReconcileBtnLabel();
}

export function closeManagerReconcileModal(isAuditOnly) {
  if (pendingManagerReconcileState) {
    setLastUploadCommitOutcome(isAuditOnly ? "reconciled_only" : "cancelled");
    if (isAuditOnly) showQuickToast("⚖️ Đã đối soát xong — giữ nguyên toàn bộ số liệu nhân viên!");
  }
  setPendingManagerReconcileState(null);
  document.getElementById("managerReconcileModal").classList.remove("open");
  notifyManagerReconcileModalResolved();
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
  if (day && isDayLocked(day)) {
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
    .filter(r => r && r.status === "ok" && !r.missingCardDetail && !selectedSlots.includes(r.sIdx))
    .map(r => r.sIdx);
  const hasUncheckedDiffs = (st.rows || []).some(r =>
    r && (r.status !== "ok" || r.missingCardDetail) && !selectedSlots.includes(r.sIdx)
  );
  setPendingManagerReconcileState(null);
  document.getElementById("managerReconcileModal").classList.remove("open");
  commitImportPayload(st.payload, st.selectedExtras, st.saveExtraToConfig, st.replaceDayOnlyNames, selectedSlots, {
    okModalSlots,
    hasUncheckedDiffs
  });
  notifyManagerReconcileModalResolved();
}
