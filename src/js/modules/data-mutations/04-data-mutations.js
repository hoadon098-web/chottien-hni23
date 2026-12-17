import { requireStaffPwForCloud } from "../cloud-sync/15-cloud-modal-ui.js";
import { getCloudNowMs } from "../cloud-sync/01-cloud-config-core.js";
import { getMonthKey, saveDB } from "../core/01-core-dialogs-state.js";
import { calcDay, ensureMonth } from "../core/02-month-day-calc.js";
import { freezeAutoDebtMerge } from "./08-debt-split-month-cfg.js";
import { escXml, showQuickToast } from "../print-export-storage/03-export-excel-json.js";
import { flushActiveInputBeforeAction, hasSingleDayMeaningfulData } from "../print-export-storage/07-folder-sync-portable.js";
import { hasOwn } from "../pure/data-sanitize.js";
import { getDayStaffName, parseStrictIntIndex } from "../pure/day-staff.js";
import { autoSplit } from "../pure/deposit-split.js";
import { fmt, fmtSigned, vnDateParts } from "../pure/format-vn.js";
import { renderApp, renderTabs } from "../render-views/02-render-views.js";
import { getMgrReceiptStatus } from "../render-views/03-confirm-receipt-fab.js";
import { callChunkFn } from "../core/chunk-loader.js";
import { countCkDvTxDuplicates, getCkClaimantsMap, getPendingCardClaimState } from "../reports-import/00-reports-core-helpers.js";
import { buildCkItemIdMap } from "../pure/ckdv-merge.js";
import { cloudBaseMapLoadedOnce, cloudConnected, cloudUser } from "../state/cloud-sync.js";
import { currentMonth, currentYear } from "../state/core.js";
import { deferRenderForBtn, pendingFocusFid, preLockGuardState, setDeferRenderForBtn, setPendingFocusFid, setPreLockGuardState } from "../state/data-mutations.js";
import { lateSubItems } from "../state/undo-auth-admin.js";
import { pushUndoState } from "../undo-auth-admin/01-undo-redo.js";
import { auditLog, openV751Modal } from "../undo-auth-admin/04-late-submits-audit-backup.js";
import { hasFullManagerPrivilege, isRegionManager, isStaffCloudAccount } from "../undo-auth-admin/06-staff-code-unlock.js";
import { addDayActivityLog, blockIfStaffCloudAccount } from "../undo-auth-admin/07-act-as-staff.js";
import { isStaffDiffApproved, mgrTodoAcceptChanged, mgrTodoApproveAllCards, mgrTodoApproveDiff, mgrTodoConfirmForStaff } from "../undo-auth-admin/08-manager-shortcuts-approvals.js";
import { getGatewayPublicConfig, maybeTriggerAutoEodOnLock } from "../undo-auth-admin/09-gateway-notify.js";
import { setHtml } from "../core/safe-html.js";
import { uiAlert, uiConfirm } from "../core/ui-dialogs.js";

// ==================== DATA MUTATIONS ====================

export function buildPreLockChecklist(dayNum) {
  const dayN = parseStrictIntIndex(dayNum);
  const emptyRes = { dayNum: dayN || 0, mk: getMonthKey(), dateStr: "", hasActivity: false, items: [], okCount: 0, warnCount: 0, errCount: 0, allClear: true };
  if (!Number.isInteger(dayN) || dayN < 1 || dayN > 31) return emptyRes;
  const m = ensureMonth();
  const d = (m && m.days && hasOwn(m.days, String(dayN))) ? m.days[dayN] : null;
  if (!d) return emptyRes;
  const mk = getMonthKey();
  const c = calcDay(dayN);
  const items = [];

  const lateKeys = (typeof lateSubItems === "object" && lateSubItems)
    ? Object.keys(lateSubItems).filter(k => lateSubItems[k] && String(lateSubItems[k].mk) === mk && Number(lateSubItems[k].dk) === dayN)
    : [];
  const hasCoreData = hasSingleDayMeaningfulData(d);
  const hasActivity = hasCoreData || lateKeys.length > 0;

  // Dữ liệu ngày đã tính sẵn cho các mục kiểm tra; mỗi bước thêm mục vào items.
  const pl = { d, dayN, m, c, items, hasActivity, lateKeys };
  // 1–5. Báo cáo, CK DV, thẻ, CCQ, số gửi sau khóa sổ
  addPreLockReportItems(pl);

  // 6–8. Xác nhận chốt ca, duyệt chênh lệch, chia mệnh giá nộp MB
  addPreLockConfirmAndSplitItems(pl);

  let okCount = 0, warnCount = 0, errCount = 0;
  items.forEach(it => {
    if (it.status === "ok") okCount++;
    else if (it.status === "warn") warnCount++;
    else errCount++;
  });
  return {
    dayNum: dayN,
    mk,
    dateStr: c.meta.dateStr || `${String(dayN).padStart(2, "0")}/${String(currentMonth).padStart(2, "0")}/${currentYear}`,
    hasActivity,
    items,
    okCount,
    warnCount,
    errCount,
    allClear: (errCount === 0 && warnCount === 0)
  };
}

// Kiểm tra trước khi khóa sổ — mục 1–5: báo cáo ERP & BCCS2, CK DV, thẻ & yêu cầu lên hộ, CCQ, số NV gửi sau khóa sổ.
export function addPreLockReportItems(pl) {
  // 1. Báo cáo ERP & BCCS2
  const hasErp = (pl.d.vals?.erp || []).some(v => (Number(v) || 0) !== 0);
  const hasDv = (pl.d.vals?.dv098 || []).some(v => (Number(v) || 0) !== 0) || (pl.d.vals?.bank || []).some(v => (Number(v) || 0) !== 0);
  if (!pl.hasActivity || (hasErp && hasDv)) {
    pl.items.push({
      id: "rep_core",
      status: "ok",
      title: "1. Báo cáo nguồn (ERP & BCCS2)",
      detail: pl.hasActivity ? "Đã có đủ số liệu ERP bán máy và BCCS2 dịch vụ/Bank." : "Ngày trống chưa phát sinh dữ liệu.",
      actions: []
    });
  } else {
    const missTxt = !hasErp && !hasDv ? "Chưa có cả ERP và BCCS2" : (!hasErp ? "Còn thiếu báo cáo ERP" : "Còn thiếu báo cáo BCCS2");
    pl.items.push({
      id: "rep_core",
      status: "warn",
      title: "1. Báo cáo nguồn (ERP & BCCS2)",
      detail: `${missTxt} dù trong ngày đã có phát sinh giao dịch.`,
      actions: [{ lbl: "📤 Nạp báo cáo", cls: "btn-blue", fn: `closePreLockGuardModal(); triggerSmartMultiUpload(${pl.dayN})` }]
    });
  }

  // 2. Chuyển khoản dịch vụ (CK DV)
  const ckRep = (pl.d.ckDvReport && typeof pl.d.ckDvReport === "object" && Array.isArray(pl.d.ckDvReport.items)) ? pl.d.ckDvReport : null;
  if (!ckRep) {
    pl.items.push({
      id: "ck_dv",
      status: "ok",
      title: "2. Chuyển khoản dịch vụ (CK DV)",
      detail: "Không phát sinh sao kê CK DV cần đối soát.",
      actions: []
    });
  } else {
    const claims = getCkClaimantsMap(pl.d);
    const dupClaim = Object.values(claims).filter(a => a.length > 1).length;
    const txDup = countCkDvTxDuplicates(ckRep.items);
    const ckManual = (pl.d.vals?.ck_dv || []).reduce((a, b) => a + (Number(b) || 0), 0);
    const ckDiff = (typeof ckRep.total === "number") ? (ckManual - ckRep.total) : 0;
    const idMapT = buildCkItemIdMap(ckRep.items);
    const unclaimed = ckRep.items.filter(it => !(claims[idMapT.get(it)] || []).length).length;
    const ckErrParts = [];
    if (dupClaim) ckErrParts.push(`${dupClaim} khoản bị 2 NV chọn trùng`);
    if (ckDiff !== 0) ckErrParts.push(`lệch sao kê ${fmtSigned(ckDiff)}đ (NV ${fmt(ckManual)}đ / BC ${fmt(ckRep.total)}đ)`);
    if (unclaimed) ckErrParts.push(`${unclaimed} khoản chưa ai nhận`);
    if (txDup) ckErrParts.push(`${txDup} dòng trùng mã GD`);
    if (!ckErrParts.length) {
      pl.items.push({ id: "ck_dv", status: "ok", title: "2. Chuyển khoản dịch vụ (CK DV)", detail: `Khớp sao kê (${fmt(ckRep.total || ckManual)}đ), không có khoản trùng/chưa nhận.`, actions: [] });
    } else {
      const ckActs = [];
      if (txDup) {
        if (pl.d.locked) ckActs.push({ lbl: "🔓 Mở khóa để xử lý", cls: "btn-amber", fn: `preLockUnlockToEdit(${pl.dayN})` });
        else ckActs.push({ lbl: "🧾 Gỡ dòng trùng", cls: "btn-blue", fn: `preLockQuickDedupeCkDv(${pl.dayN})` });
      }
      ckActs.push({ lbl: "🏦 Mở bảng CK DV", cls: "btn-white", fn: `closePreLockGuardModal(); openCkDvDetailModal(${pl.dayN})` });
      pl.items.push({
        id: "ck_dv",
        status: (dupClaim || ckDiff !== 0) ? "err" : "warn",
        title: "2. Chuyển khoản dịch vụ (CK DV)",
        detail: ckErrParts.join(" • "),
        actions: ckActs
      });
    }
  }

  // 3. Thẻ & yêu cầu Lên hộ
  const pendCard = getPendingCardClaimState(pl.d);
  const pendCardList = pendCard.list || [];
  if (!pendCardList.length) {
    pl.items.push({ id: "card_claims", status: "ok", title: "3. Thanh toán Thẻ & Lên hộ", detail: "Không còn yêu cầu lên hộ thẻ chờ duyệt.", actions: [] });
  } else {
    const dupCardCnt = pendCardList.filter(x => x.dup).length;
    const nonDupCnt = pendCardList.filter(x => !x.dup).length;
    const names = [...new Set(pendCardList.map(x => getDayStaffName(pl.m, pl.dayN, x.slot)))].join(", ");
    const cardActs = [];
    if (nonDupCnt > 0) {
      if (pl.d.locked) cardActs.push({ lbl: "🔓 Mở khóa để duyệt", cls: "btn-amber", fn: `preLockUnlockToEdit(${pl.dayN})` });
      else cardActs.push({ lbl: `✓ Duyệt (${nonDupCnt})`, cls: "btn-green", fn: `preLockQuickApproveCards(${pl.dayN})` });
    }
    cardActs.push({ lbl: "💳 Xem chi tiết Thẻ", cls: "btn-white", fn: `closePreLockGuardModal(); openCardPickModal(${pl.dayN}, true)` });
    pl.items.push({
      id: "card_claims",
      status: dupCardCnt > 0 ? "err" : "warn",
      title: "3. Thanh toán Thẻ & Lên hộ",
      detail: `${Object.keys(pendCard.byId || {}).length} khoản chờ duyệt (${names})${dupCardCnt ? ` • ${dupCardCnt} khoản bị xin trùng` : ""}.`,
      actions: cardActs
    });
  }

  // 4. BCCS2 Chuyển chủ quyền không cấp SIM (CCQ)
  const pendingCcq = (Array.isArray(pl.d.bccsCcqItems) ? pl.d.bccsCcqItems : []).filter(it => it && it.status === "pending");
  if (!pendingCcq.length) {
    pl.items.push({ id: "bccs_ccq", status: "ok", title: "4. Dòng CCQ trong BCCS2", detail: "Không còn khoản CCQ bỏ sót chưa gán nhân viên.", actions: [] });
  } else {
    const ccqSum = pendingCcq.reduce((a, it) => a + (Math.round(Number(it.amount) || 0)), 0);
    pl.items.push({
      id: "bccs_ccq",
      status: "warn",
      title: "4. Dòng CCQ trong BCCS2",
      detail: `Còn ${pendingCcq.length} dòng CCQ chưa tích gán NV (tổng ${fmt(ccqSum)}đ).`,
      actions: [{ lbl: "📡 Mở bảng CCQ", cls: "btn-blue", fn: `closePreLockGuardModal(); openBccsCcqModal(${pl.dayN})` }]
    });
  }

  // 5. Số NV gửi sau khóa sổ
  if (!pl.lateKeys.length) {
    pl.items.push({ id: "late_submits", status: "ok", title: "5. Số NV gửi sau khi khóa sổ", detail: "Không có gói số liệu gửi muộn chờ xử lý.", actions: [] });
  } else {
    pl.items.push({
      id: "late_submits",
      status: "err",
      title: "5. Số NV gửi sau khi khóa sổ",
      detail: `Có ${pl.lateKeys.length} bản gửi của nhân viên cho ngày này chưa duyệt.`,
      actions: [{ lbl: "📨 Xử lý ngay", cls: "btn-blue", fn: `closePreLockGuardModal(); openLateSubmitModal()` }]
    });
  }
}

// Kiểm tra trước khi khóa sổ — mục 6–8: xác nhận chốt ca, duyệt chênh lệch tiền mặt NV, chia mệnh giá nộp MB.
export function addPreLockConfirmAndSplitItems(pl) {
  // 6 & 7. Xác nhận chốt ca & duyệt chênh lệch tiền mặt nhân viên
  const st = getMgrReceiptStatus(pl.dayN);
  const notCf = st.list.filter(x => !x.confirmed);
  const changed = st.list.filter(x => x.changed);
  if (!st.list.length || (!notCf.length && !changed.length)) {
    pl.items.push({
      id: "staff_confirm",
      status: "ok",
      title: "6. Trạng thái Xác nhận chốt tiền NV",
      detail: st.list.length ? `${st.okCount}/${st.list.length} nhân viên có phát sinh đã xác nhận khớp.` : "Chưa có nhân viên nào phát sinh tiền mặt hôm nay.",
      actions: []
    });
  } else {
    const cfParts = [];
    if (notCf.length) cfParts.push(`${notCf.length} NV chưa xác nhận (${notCf.map(x => x.name).join(", ")})`);
    if (changed.length) cfParts.push(`${changed.length} NV sửa số sau XN (${changed.map(x => x.name).join(", ")})`);
    const cfActs = [];
    if (pl.d.locked) {
      cfActs.push({ lbl: "🔓 Mở khóa để xử lý", cls: "btn-amber", fn: `preLockUnlockToEdit(${pl.dayN})` });
      cfActs.push({ lbl: "📥 Xem bảng Nhận tiền", cls: "btn-white", fn: `closePreLockGuardModal(); openMgrReceiptModal(${pl.dayN})` });
    } else {
      if (notCf.length) cfActs.push({ lbl: `✓ XN thay (${notCf.length})`, cls: "btn-green", fn: `preLockQuickConfirmStaff(${pl.dayN})` });
      if (changed.length) cfActs.push({ lbl: `✓ Nhận số mới (${changed.length})`, cls: "btn-green", fn: `preLockQuickAcceptChanged(${pl.dayN})` });
      cfActs.push({ lbl: "📥 Bảng Nhận tiền & Duyệt", cls: "btn-white", fn: `closePreLockGuardModal(); openMgrReceiptModal(${pl.dayN})` });
    }
    pl.items.push({
      id: "staff_confirm",
      status: "warn",
      title: "6. Trạng thái Xác nhận chốt tiền NV",
      detail: cfParts.join(" • "),
      actions: cfActs
    });
  }

  const unapprovedDiffs = st.list.filter(x => x.diff !== 0 && (x.chot !== 0 || x.nop !== 0) && !isStaffDiffApproved(x));
  if (!unapprovedDiffs.length) {
    pl.items.push({
      id: "staff_diff",
      status: "ok",
      title: "7. Chênh lệch tiền mặt nhân viên",
      detail: "Toàn bộ chênh lệch đã khớp 0đ hoặc đã được Quản lý duyệt.",
      actions: []
    });
  } else {
    const diffDesc = unapprovedDiffs.map(x => `${x.name} (${fmtSigned(x.diff)}đ${x.cf && x.cf.reason ? ": " + x.cf.reason : ""})`).join(" • ");
    const diffActs = [];
    if (pl.d.locked) {
      diffActs.push({ lbl: "🔓 Mở khóa để duyệt lệch", cls: "btn-amber", fn: `preLockUnlockToEdit(${pl.dayN})` });
      diffActs.push({ lbl: "📥 Xem bảng Nhận tiền", cls: "btn-white", fn: `closePreLockGuardModal(); openMgrReceiptModal(${pl.dayN})` });
    } else {
      unapprovedDiffs.forEach(x => {
        diffActs.push({ lbl: `✓ Duyệt ${x.name} (${fmtSigned(x.diff)}đ)`, cls: "btn-blue", fn: `preLockQuickApproveSingleDiff(${pl.dayN}, ${x.s})` });
      });
      diffActs.push({ lbl: `✓ Duyệt lệch tất cả (${unapprovedDiffs.length})`, cls: "btn-green", fn: `preLockQuickApproveDiffs(${pl.dayN})` });
      diffActs.push({ lbl: "📥 Bảng Nhận tiền & Duyệt", cls: "btn-white", fn: `closePreLockGuardModal(); openMgrReceiptModal(${pl.dayN})` });
    }
    diffActs.push({ lbl: "💵 Xem Mục II", cls: "btn-white", fn: `closePreLockGuardModal(); goChecklistStep(${pl.dayN}, 2)` });
    pl.items.push({
      id: "staff_diff",
      status: "err",
      title: "7. Chênh lệch tiền mặt nhân viên",
      detail: `${unapprovedDiffs.length} NV còn lệch chưa duyệt: ${diffDesc}`,
      actions: diffActs
    });
  }

  // 8. Chia mệnh giá nộp MB (Mẫu 1111)
  if (!pl.hasActivity || (pl.c.meta.isOff && !pl.c.debtMerged) || (pl.c.tongChot <= 0 && pl.c.tongNopNV <= 0 && !pl.c.debtMerged)) {
    pl.items.push({
      id: "mb_split",
      status: "ok",
      title: "8. Chia mệnh giá Giấy nộp tiền MB",
      detail: pl.c.meta.isOff ? "Ngày nghỉ / không nộp tiền ngân hàng (tự chuyển công nợ)." : "Chưa phát sinh tiền nộp ngân hàng.",
      actions: []
    });
  } else {
    const hasNeg = (pl.c.remDenoms || []).some(x => x < 0);
    const absRem = (pl.c.remDenoms || []).reduce((a, b) => a + Math.abs(b), 0);
    const totalSplitDiff = Math.abs(pl.c.diffSplitBM || 0) + Math.abs(pl.c.diffSplitDV || 0);
    if (!hasNeg && absRem === 0 && totalSplitDiff === 0) {
      pl.items.push({
        id: "mb_split",
        status: "ok",
        title: "8. Chia mệnh giá Giấy nộp tiền MB",
        detail: `Khớp hoàn toàn 100% (BM ${fmt(pl.c.sumSplitBM)}đ • DV ${fmt(pl.c.sumSplitDV)}đ).`,
        actions: []
      });
    } else if (!hasNeg && absRem === 0 && totalSplitDiff > 0) {
      pl.items.push({
        id: "mb_split",
        status: "warn",
        title: "8. Chia mệnh giá Giấy nộp tiền MB",
        detail: `Tổng tờ khớp nhưng tiền 2 phiếu BM/DV lệch bù nhau ${fmtSigned(pl.c.diffSplitBM)}đ / ${fmtSigned(pl.c.diffSplitDV)}đ.`,
        actions: [
          ...(pl.d.locked
            ? [{ lbl: "🔓 Mở khóa để chia lại MB", cls: "btn-amber", fn: `preLockUnlockToEdit(${pl.dayN})` }]
            : [{ lbl: "⚡ Chia lại tối ưu", cls: "btn-blue", fn: `preLockQuickFixMbSplit(${pl.dayN})` }]),
          { lbl: "🧾 Xem Mục V", cls: "btn-white", fn: `closePreLockGuardModal(); goChecklistStep(${pl.dayN}, 4)` }
        ]
      });
    } else {
      pl.items.push({
        id: "mb_split",
        status: "err",
        title: "8. Chia mệnh giá Giấy nộp tiền MB",
        detail: hasNeg ? "Có mệnh giá chia vượt quá số tờ thực đếm (cột Còn lại âm)." : `Còn ${absRem} tờ tiền mặt chưa chia hết vào 2 phiếu MB.`,
        actions: [
          ...(pl.d.locked
            ? [{ lbl: "🔓 Mở khóa để chia lại MB", cls: "btn-amber", fn: `preLockUnlockToEdit(${pl.dayN})` }]
            : [{ lbl: "⚡ Tự động chia khớp", cls: "btn-green", fn: `preLockQuickFixMbSplit(${pl.dayN})` }]),
          { lbl: "🧾 Xem Mục V", cls: "btn-white", fn: `closePreLockGuardModal(); goChecklistStep(${pl.dayN}, 4)` }
        ]
      });
    }
  }
}

export function closePreLockGuardModal() {
  const bd = document.getElementById("preLockGuardModal");
  if (bd) bd.classList.remove("open");
}

export function checkPreLockTargetMk() {
  const tmk = preLockGuardState && preLockGuardState.targetMk;
  if (tmk && getMonthKey() !== tmk) {
    closePreLockGuardModal();
    return false;
  }
  return true;
}

export function renderPreLockGuardModalBody() {
  if (!checkPreLockTargetMk()) return;
  const wrap = document.getElementById("preLockGuardModalBody");
  if (!wrap) return;
  const dayNum = preLockGuardState.dayNum;
  const res = buildPreLockChecklist(dayNum);
  const m = ensureMonth();
  const d = m?.days?.[dayNum];
  const isLocked = !!(d && d.locked);
  const summaryCls = res.errCount > 0 ? "is-err" : (res.warnCount > 0 ? "is-warn" : "is-ok");
  const summaryTxt = res.allClear
    ? `✅ Đạt 8/8 hạng mục — Ngày ${res.dateStr} đã sẵn sàng khóa sổ!`
    : `⚠️ Phát hiện ${res.errCount ? res.errCount + " mục cần xử lý" : ""}${res.errCount && res.warnCount ? " • " : ""}${res.warnCount ? res.warnCount + " lưu ý" : ""} trước khi khóa sổ Ngày ${res.dateStr}.`;

  const rowsHtml = res.items.map(it => {
    const ico = it.status === "ok" ? "✅" : (it.status === "err" ? "⛔" : "⚠️");
    const actsHtml = (it.actions || []).map(a => `<button type="button" class="${escXml(a.cls)} btn-sm fs-min12" data-act-click="${escXml(a.fn)}">${escXml(a.lbl)}</button>`).join("");
    return `<div class="plg-item lv-${it.status}">
      <div class="plg-ico" aria-hidden="true">${ico}</div>
      <div class="plg-main">
        <div class="plg-title">${escXml(it.title)}</div>
        <div class="plg-detail">${escXml(it.detail)}</div>
        ${actsHtml ? `<div class="plg-acts">${actsHtml}</div>` : ""}
      </div>
    </div>`;
  }).join("");

  const nCfg = (typeof getGatewayPublicConfig === "function") ? getGatewayPublicConfig() : null;
  const eodOptHtml = (!isLocked && nCfg && nCfg.notifyEnabled)
    ? `<label class="plg-eod-chk"><input type="checkbox" id="chkPreLockSendEod" ${nCfg.notifyOnDayLock ? "checked" : ""}> <span>📤 Tự gửi Báo cáo tổng kết cuối ngày + ghi chú NV qua Telegram / Zalo ngay khi khóa</span></label>`
    : "";

  const forceBtnCls = res.allClear ? "btn-green" : (res.errCount > 0 ? "btn-danger-outline" : "btn-amber");
  const forceBtnLbl = res.allClear
    ? "🔒 Khóa sổ ngày ngay"
    : (res.errCount > 0 ? `⚠️ Vẫn khóa sổ (${res.errCount} lỗi, ${res.warnCount} lưu ý)` : `🔒 Vẫn khóa sổ (${res.warnCount} lưu ý)`);

  const lockedHintHtml = (isLocked && !res.allClear)
    ? `<div class="plg-locked-hint" style="margin:0 0 10px; padding:8px 11px; border-radius:8px; background:#fffbeb; border:1px solid #fcd34d; color:#92400e; font-size:13px; display:flex; align-items:center; justify-content:space-between; gap:8px; flex-wrap:wrap;">
        <span>🔒 <strong>Ngày ${escXml(res.dateStr)} đang KHÓA SỔ</strong> nên các nút Duyệt / Sửa nhanh đang tạm ẩn. Mở khóa để bật nút duyệt ngay tại đây:</span>
        <button type="button" class="btn-amber btn-sm fs-min12" data-act-click="preLockUnlockToEdit(${dayNum})">🔓 Mở khóa để duyệt ngay</button>
      </div>`
    : "";

  setHtml(wrap, `
    <div class="plg-banner ${summaryCls}">${escXml(summaryTxt)}</div>
    ${lockedHintHtml}
    <div class="plg-list">${rowsHtml}</div>
    ${eodOptHtml}
    <div class="modal-footer" style="margin-top:12px; display:flex; gap:8px; justify-content:flex-end; flex-wrap:wrap;">
      <button type="button" class="btn-white fs-min12" data-act-click="renderPreLockGuardModalBody()">🔄 Kiểm tra lại</button>
      <button type="button" class="btn-white fs-min12" data-act-click="closePreLockGuardModal()">Đóng</button>
      ${isLocked
        ? `<button type="button" class="btn-white fs-min12" data-act-click="closePreLockGuardModal(); toggleDayLock(${dayNum})">🔓 Mở khóa ngày</button>`
        : `<button type="button" class="${forceBtnCls} fs-min12" id="btnPreLockConfirmForce" data-act-click="confirmPreLockAndLockDay(${dayNum})">${forceBtnLbl}</button>`}
    </div>`);
}

export function openPreLockGuardModal(dayNum, opts) {
  if (blockIfStaffCloudAccount("Kiểm tra checklist trước khi khóa sổ")) return;
  flushActiveInputBeforeAction();
  const dayN = parseStrictIntIndex(dayNum);
  if (!Number.isInteger(dayN) || dayN < 1 || dayN > 31) return;
  setPreLockGuardState({ dayNum: dayN, inspectOnly: !!(opts && opts.inspectOnly), targetMk: getMonthKey() });
  openV751Modal(
    "preLockGuardModal",
    `🛡️ Checklist kiểm tra trước khi khóa sổ — Ngày ${String(dayN).padStart(2, "0")}/${String(currentMonth).padStart(2, "0")}`,
    `<div id="preLockGuardModalBody"></div>`,
    720
  );
  renderPreLockGuardModalBody();
}

export async function preLockQuickApproveCards(dayNum) {
  if (!checkPreLockTargetMk()) return;
  if (typeof mgrTodoApproveAllCards === "function") await mgrTodoApproveAllCards(dayNum, true);
  if (!checkPreLockTargetMk()) return;
  renderPreLockGuardModalBody();
}
export async function preLockQuickDedupeCkDv(dayNum) {
  if (!checkPreLockTargetMk()) return;
  await callChunkFn("reports", "managerDedupeCkDv", dayNum);
  if (!checkPreLockTargetMk()) return;
  renderPreLockGuardModalBody();
}
export async function preLockQuickConfirmStaff(dayNum) {
  if (!checkPreLockTargetMk()) return;
  if (typeof mgrTodoConfirmForStaff === "function") await mgrTodoConfirmForStaff(dayNum, -1, true);
  if (!checkPreLockTargetMk()) return;
  renderPreLockGuardModalBody();
}
export async function preLockQuickAcceptChanged(dayNum) {
  if (!checkPreLockTargetMk()) return;
  if (typeof mgrTodoAcceptChanged === "function") await mgrTodoAcceptChanged(dayNum, -1, true);
  if (!checkPreLockTargetMk()) return;
  renderPreLockGuardModalBody();
}
export async function preLockQuickApproveSingleDiff(dayNum, slot) {
  if (!checkPreLockTargetMk()) return;
  if (typeof mgrTodoApproveDiff === "function") await mgrTodoApproveDiff(dayNum, slot, true);
  if (!checkPreLockTargetMk()) return;
  renderPreLockGuardModalBody();
}
export async function preLockQuickApproveDiffs(dayNum) {
  if (!checkPreLockTargetMk()) return;
  if (typeof mgrTodoApproveDiff === "function") await mgrTodoApproveDiff(dayNum, -1, true);
  if (!checkPreLockTargetMk()) return;
  renderPreLockGuardModalBody();
}
export function preLockUnlockToEdit(dayNum) {
  if (!checkPreLockTargetMk()) return;
  closePreLockGuardModal();
  toggleDayLock(dayNum, { reopenPreLockGuard: true });
}
export function preLockQuickFixMbSplit(dayNum) {
  if (!checkPreLockTargetMk()) return;
  const dayN = parseStrictIntIndex(dayNum);
  if (!Number.isInteger(dayN) || dayN < 1 || dayN > 31) return;
  if (blockIfStaffCloudAccount("Chia lại mệnh giá MB")) return;
  const m = ensureMonth();
  const d = m?.days?.[dayN];
  if (!d || d.locked) return;
  const c = calcDay(dayN);
  const pool = c.splitPool || c.totalDenoms;
  const bm = autoSplit(pool, (typeof c.splitTargetBM === "number") ? c.splitTargetBM : c.tongBM);
  const dv = pool.map((t, i) => Math.max(0, t - bm[i]));
  pushUndoState(`Chia tối ưu MB Ngày ${dayN}`, null, dayN);
  freezeAutoDebtMerge(d, c);
  d.splitBM = bm;
  d.splitDV = dv;
  saveDB(`${getMonthKey()}/day/${dayN}`);
  renderApp();
  renderPreLockGuardModalBody();
  showQuickToast(`⚡ Đã chia lại mệnh giá nộp MB tối ưu cho Ngày ${dayN}`);
}

export function confirmPreLockAndLockDay(dayNum) {
  if (!checkPreLockTargetMk()) return;
  const chkEl = document.getElementById("chkPreLockSendEod");
  const sendEodOverride = chkEl ? !!chkEl.checked : undefined;
  const pre = buildPreLockChecklist(dayNum);
  closePreLockGuardModal();
  toggleDayLock(dayNum, {
    skipPreLockGuard: true,
    sendEodOverride,
    preLockWarnCount: (pre.errCount || 0) + (pre.warnCount || 0)
  });
}

export function toggleDayLock(day, opts) {
  const dayN = parseStrictIntIndex(day);
  if (!Number.isInteger(dayN) || dayN < 1 || dayN > 31) return;
  if (blockIfStaffCloudAccount("Khóa / Mở khóa ngày chốt sổ")) return;
  const m = ensureMonth();
  if (!m || !m.days || !hasOwn(m.days, String(dayN))) return;
  const wasLocked = !!m.days[dayN].locked;
  const targetMk = getMonthKey();
  const o = (opts && typeof opts === "object") ? opts : {};

  if (!wasLocked && !o.skipPreLockGuard) {
    const pre = buildPreLockChecklist(dayN);
    if (!pre.allClear) {
      openPreLockGuardModal(dayN);
      return;
    }
  }

  const doToggle = () => {
    if (blockIfStaffCloudAccount("Khóa / Mở khóa ngày chốt sổ")) return false;
    if (getMonthKey() !== targetMk) return false;
    const mNow = ensureMonth();
    const dNow = (mNow && mNow.days && hasOwn(mNow.days, String(dayN))) ? mNow.days[dayN] : null;
    if (!dNow || !!dNow.locked !== wasLocked) {
      renderTabs();
      renderApp();
      return false;
    }
    pushUndoState((wasLocked ? "Mở khóa" : "Khóa") + ` Ngày ${dayN}`, `meta-${dayN}-locked`, dayN); // hoàn tác chỉ trả cờ khóa của đúng ngày, không đè số NV
    if (!wasLocked) { try { freezeAutoDebtMerge(dNow, calcDay(dayN)); } catch {} }
    dNow.locked = !wasLocked;
    const warnNote = (!wasLocked && o.preLockWarnCount > 0) ? ` (bỏ qua ${o.preLockWarnCount} cảnh báo kiểm tra sổ)` : "";
    addDayActivityLog(dayN, wasLocked ? "🔓 Mở khóa chỉnh sửa ngày đã chốt" : `🔒 Khóa sổ ngày${warnNote}`);
    if (!wasLocked) { try { auditLog("Khóa sổ ngày", `Ngày ${dayN}/${currentMonth}/${currentYear}${warnNote}`); } catch {} } // V8.3.1 (mở khóa đã có nhật ký riêng)
    saveDB(`${targetMk}/day/${dayN}`);
    renderTabs();
    renderApp();
    showQuickToast(wasLocked ? `🔓 Đã mở khóa Ngày ${dayN}` : `🔒 Đã khóa sổ Ngày ${dayN}`);
    if (wasLocked && o.reopenPreLockGuard) {
      try { openPreLockGuardModal(dayN, { inspectOnly: true }); } catch {}
    }
    if (!wasLocked && typeof maybeTriggerAutoEodOnLock === "function") {
      try { maybeTriggerAutoEodOnLock(dayN, o); } catch {}
    }
    return true;
  };
  if (wasLocked) {
    if (cloudUser && cloudUser.email && !isRegionManager()) {
      const vnNow = vnDateParts(getCloudNowMs());
      const todayUtcMs = Date.UTC(vnNow.year, vnNow.month - 1, vnNow.day);
      const ageDays = Math.round((todayUtcMs - Date.UTC(currentYear, currentMonth - 1, dayN)) / 86400000);
      if (ageDays > 3) {
        uiAlert(`🔒 Ngày ${dayN}/${currentMonth} đã khóa sổ hơn 3 ngày.\nChỉ tài khoản ADMIN mới mở khóa được ngày cũ (chống sửa số liệu đã chốt).`);
        return;
      }
    }
    requireStaffPwForCloud(`Mở khóa chỉnh sửa Ngày ${dayN}/${currentMonth} đã chốt sổ`, () => { if (doToggle()) { try { auditLog("Mở khóa ngày đã chốt sổ", `Ngày ${dayN}/${currentMonth}/${currentYear}`); } catch {} } });
  } else {
    doToggle();
  }
}

export async function lockAllPastDays() {
  if (blockIfStaffCloudAccount("Khóa sổ hàng loạt các ngày trước hôm nay")) return;
  const m = ensureMonth();
  const targetMk = getMonthKey();
  const vnNow = vnDateParts(getCloudNowMs());
  const daysInM = new Date(Date.UTC(currentYear, currentMonth, 0)).getUTCDate();
  let maxDayToLock = daysInM;
  if (currentYear > vnNow.year || (currentYear === vnNow.year && currentMonth > vnNow.month)) {
    uiAlert("Tháng đang mở là tháng tương lai, chưa có ngày quá khứ để khóa!");
    return;
  }
  if (currentYear === vnNow.year && currentMonth === vnNow.month) {
    maxDayToLock = vnNow.day - 1;
  }
  if (maxDayToLock < 1) {
    uiAlert("Chưa có ngày nào trước hôm nay trong tháng này để khóa!");
    return;
  }
  const toLock = [];
  for (let i = 1; i <= maxDayToLock; i++) {
    if (m && m.days && hasOwn(m.days, String(i)) && m.days[i] && !m.days[i].locked) toLock.push(i);
  }
  if (!toLock.length) {
    showQuickToast("✅ Tất cả các ngày trước hôm nay đều đã được khóa sổ!");
    return;
  }
  if (!(await uiConfirm(`Khóa sổ hàng loạt ${toLock.length} ngày (từ Ngày ${toLock[0]} đến Ngày ${toLock[toLock.length - 1]}/${currentMonth})?

Sau khi khóa, nhân viên không thể sửa nhầm các ngày cũ (muốn mở lại phải nhập Mật khẩu Quản lý).`))) return;
  if (blockIfStaffCloudAccount("Khóa sổ hàng loạt các ngày trước hôm nay")) return;
  if (getMonthKey() !== targetMk) return;
  const mNow = ensureMonth();
  const finalLock = toLock.filter(dNum => mNow && mNow.days && hasOwn(mNow.days, String(dNum)) && mNow.days[dNum] && !mNow.days[dNum].locked);
  if (!finalLock.length) {
    showQuickToast("✅ Các ngày này đều đã được khóa sổ!");
    return;
  }
  pushUndoState(`Khóa hàng loạt ${finalLock.length} ngày cũ`);
  finalLock.forEach(dNum => {
    try { freezeAutoDebtMerge(mNow.days[dNum], calcDay(dNum)); } catch {} // giữ nguyên phiếu nộp đang gộp công nợ sau khi khóa
    mNow.days[dNum].locked = true;
    addDayActivityLog(dNum, "🔒 Khóa sổ hàng loạt các ngày đã qua");
  });
  try { auditLog("Khóa sổ hàng loạt", `${finalLock.length} ngày (${finalLock.join(", ")}) • tháng ${currentMonth}/${currentYear}`); } catch {} // V8.3.1
  saveDB(finalLock.map(dNum => `${targetMk}/day/${dNum}`));
  renderTabs();
  renderApp();
  showQuickToast(`🔒 Đã khóa sổ ${finalLock.length} ngày trước hôm nay!`);
}
// V19.0: giờ (VN) tự khóa sổ — trùng mốc Rules chặn Nhân viên (06-staff-code-unlock.js: STAFF_DAY_CUTOFF_HOUR_VN).
export const AUTO_LOCK_HOUR_VN = 23;
// Chỉ tự khóa các ngày gần đây (hôm nay sau 23h và 3 ngày trước) — ngày cũ hơn để Quản lý tự quyết như trước.
export const AUTO_LOCK_LOOKBACK_DAYS = 3;

// V19.0: danh sách ngày (thuộc tháng mk) đã quá 23h giờ VN mà chưa khóa và chưa từng được tự khóa.
// Ngày đã tự khóa 1 lần (autoLocked > 0) mà Quản lý mở lại thì KHÔNG tự khóa lại. Hàm thuần (nowMs = giờ máy chủ).
export function listDaysDueForAutoLock(monthObj, mk, nowMs) {
  const out = [];
  if (!monthObj || !monthObj.days || typeof mk !== "string" || !/^\d{4}-(0[1-9]|1[0-2])$/.test(mk)) return out;
  const y = Number(mk.slice(0, 4)), mo = Number(mk.slice(5, 7));
  const vnNow = Number(nowMs) + 7 * 3600000;
  const todayIdx = Math.floor(vnNow / 86400000);
  const afterCutoff = (vnNow % 86400000) >= AUTO_LOCK_HOUR_VN * 3600000;
  const lastIdx = afterCutoff ? todayIdx : todayIdx - 1; // ngày mới nhất đã qua 23h
  const dim = new Date(Date.UTC(y, mo, 0)).getUTCDate();
  for (let dn = 1; dn <= dim; dn++) {
    const idx = Math.floor(Date.UTC(y, mo - 1, dn) / 86400000);
    if (idx > lastIdx || idx < lastIdx - AUTO_LOCK_LOOKBACK_DAYS) continue;
    const d = hasOwn(monthObj.days, String(dn)) ? monthObj.days[dn] : null;
    if (!d || d.locked || Number(d.autoLocked) > 0) continue;
    out.push(dn);
  }
  return out;
}

// V19.0: máy Quản lý / Khu vực tự khóa sổ ngày đã quá 23h (giờ VN). Quản lý vẫn mở khóa được như khóa tay.
// Chỉ chạy khi đã tải xong dữ liệu Cloud (tránh khóa đè lên lần mở khóa từ máy khác chưa kịp tải về).
export function autoLockDaysAfterCutoff() {
  if (typeof window !== "undefined" && /** @type {any} */ (window).__hni23NoAutoLock) return [];
  if (isStaffCloudAccount() || !hasFullManagerPrivilege()) return [];
  if (cloudUser && (!cloudConnected || !cloudBaseMapLoadedOnce)) return [];
  const targetMk = getMonthKey();
  const m = ensureMonth();
  const nowMs = getCloudNowMs();
  const due = listDaysDueForAutoLock(m, targetMk, nowMs);
  if (!due.length) return [];
  due.forEach(dn => {
    const d = m.days[dn];
    try { freezeAutoDebtMerge(d, calcDay(dn)); } catch {} // giữ nguyên phiếu nộp đang gộp công nợ sau khi khóa
    d.locked = true;
    d.autoLocked = nowMs;
    addDayActivityLog(dn, `🔒 Tự khóa sổ sau ${AUTO_LOCK_HOUR_VN}h (Quản lý mở khóa được nếu cần sửa)`);
  });
  try { auditLog("Tự khóa sổ sau 23h", `Ngày ${due.join(", ")}/${currentMonth}/${currentYear}`); } catch {}
  saveDB(due.map(dn => `${targetMk}/day/${dn}`));
  renderTabs();
  renderApp();
  showQuickToast(`🔒 Đã tự khóa sổ Ngày ${due.join(", ")} (quá ${AUTO_LOCK_HOUR_VN}h). Cần sửa thì bấm Mở khóa.`);
  return due;
}

export function isDayLocked(day) {
  const dayN = parseStrictIntIndex(day);
  if (!Number.isInteger(dayN) || dayN < 1 || dayN > 31) return false;
  const m = ensureMonth();
  const dRec = (m && m.days && hasOwn(m.days, String(dayN))) ? m.days[dayN] : null;
  return !!(dRec && dRec.locked);
}

export function focusByFid(fid) {
  if (!fid) return;
  const nextEl = document.querySelector(`[data-fid="${fid}"]`);
  if (nextEl && !nextEl.disabled) {
    nextEl.focus();
    if (nextEl.scrollIntoView) {
      nextEl.scrollIntoView({ block: "nearest", inline: "nearest" });
    }
  }
}

export function safeRenderApp() {
  if (deferRenderForBtn) {
    setTimeout(() => {
      setDeferRenderForBtn(false);
      renderApp();
    }, 70);
    return;
  }
  const fid = pendingFocusFid;
  setPendingFocusFid(null);
  const prevScrollY = window.scrollY;
  const sec1Card = document.getElementById("sec1-scroll");
  const prevSec1ScrollL = sec1Card ? sec1Card.scrollLeft : 0;
  renderApp();
  const newSec1Card = document.getElementById("sec1-scroll");
  if (newSec1Card && prevSec1ScrollL > 0) newSec1Card.scrollLeft = prevSec1ScrollL;
  if (Math.abs(window.scrollY - prevScrollY) > 4) {
    window.scrollTo(window.scrollX, prevScrollY);
  }
  if (fid) {
    focusByFid(fid);
    requestAnimationFrame(() => {
      const cur = document.activeElement;
      if (!cur || cur.dataset.fid !== fid) {
        focusByFid(fid);
      }
    });
  }
}

// nút kiểm tra trước khóa sổ trên thanh ngày (inspectOnly = ngày đã khóa, chỉ xem).
export function openPreLockGuardInspect(dayNum, inspectOnly) { return openPreLockGuardModal(dayNum, { inspectOnly }); }
