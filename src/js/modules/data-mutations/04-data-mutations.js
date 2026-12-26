import { getLateSaleStaff } from "../core/late-report.js";
import { getMonthKey } from "../core/01-core-dialogs-state.js";
import { calcDay, ensureMonth } from "../core/02-month-day-calc.js";
import { setHtml } from "../core/safe-html.js";
import { escXml } from "../core/ui-toast.js";
import { flushActiveInputBeforeAction } from "../core/active-input.js";
import { hasSingleDayMeaningfulData } from "../pure/day-has-data.js";
import { buildCkItemIdMap } from "../pure/ckdv-merge.js";
import { hasOwn } from "../pure/data-sanitize.js";
import { getDayStaffName, parseStrictIntIndex } from "../pure/day-staff.js";
import { getSplitDiffLevel } from "../pure/deposit-split.js";
import { fmt, fmtSigned } from "../pure/format-vn.js";
import { getMgrReceiptStatus, isStaffDiffApproved } from "../core/staff-day-status.js";
import { countCkDvTxDuplicates, getCkClaimantsMap } from "../core/report-queries.js";
import { getCardPickItems, getPendingCardClaimState } from "../pure/card-claims.js";
import { currentMonth, currentYear } from "../state/core.js";
import { preLockGuardState, setPreLockGuardState } from "../state/data-mutations.js";
import { lateSubItems } from "../state/admin.js";
import { openV751Modal } from "../core/dyn-modal.js";
import { blockIfStaffCloudAccount } from "../core/manager-guard.js";
import { getGatewayPublicConfig } from "../core/gateway-config.js";

// ==================== DATA MUTATIONS ====================

/** @param {number} dayNum */
export function buildPreLockChecklist(dayNum) {
  const dayN = parseStrictIntIndex(dayNum);
  /** @type {HniPreLockItem[]} */
  const noItems = [];
  const emptyRes = { dayNum: dayN || 0, mk: getMonthKey(), dateStr: "", hasActivity: false, items: noItems, okCount: 0, warnCount: 0, errCount: 0, allClear: true };
  if (!Number.isInteger(dayN) || dayN < 1 || dayN > 31) return emptyRes;
  const m = ensureMonth();
  const d = (m && m.days && hasOwn(m.days, String(dayN))) ? m.days[dayN] : null;
  if (!d) return emptyRes;
  const mk = getMonthKey();
  const c = calcDay(dayN);
  /** @type {HniPreLockItem[]} */ const items = [];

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

  // 9. V27.5: ngày nghỉ cộng công nợ các ngày trước; ngày trước còn mở mà khóa ngày này thì số đã chốt có thể đổi sau đó.
  const openBefore = c.debtChainAll.filter(x => x !== dayN && m.days[x] && !m.days[x].locked && hasSingleDayMeaningfulData(m.days[x]));
  if (openBefore.length) {
    items.push({
      id: "open_before",
      status: "warn",
      title: "9. Ngày trước chưa khóa sổ",
      detail: `Ngày ${openBefore.join(", ")} chưa khóa sổ, công nợ ngày này đang cộng số của các ngày đó. Nên khóa các ngày đó trước.`,
      actions: []
    });
  }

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
/** @param {{ d: any; dayN: number; m: unknown; c: unknown; items: unknown[]; hasActivity: boolean; lateKeys: string[] }} pl */
export function addPreLockReportItems(pl) {
  // 1. Báo cáo ERP & BCCS2
  const hasErp = (pl.d.vals?.erp || []).some((/** @type {number | string} */ v) => (Number(v) || 0) !== 0);
  const hasDv = (pl.d.vals?.dv098 || []).some((/** @type {number | string} */ v) => (Number(v) || 0) !== 0) || (pl.d.vals?.bank || []).some((/** @type {number | string} */ v) => (Number(v) || 0) !== 0);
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
    const ckManual = (pl.d.vals?.ck_dv || []).reduce((/** @type {number} */ a, /** @type {number} */ b) => a + (Number(b) || 0), 0);
    const ckDiff = (typeof ckRep.total === "number") ? (ckManual - ckRep.total) : 0;
    const idMapT = buildCkItemIdMap(ckRep.items);
    const unclaimed = ckRep.items.filter((/** @type {string} */ it) => !(claims[idMapT.get(it) || ""] || []).length).length;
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
  const freeCards = getCardPickItems(pl.d).filter(x => x && x.poolOnly && !(pendCard.byId || {})[x.id]);
  const freeSum = freeCards.reduce((/** @type {number} */ a, x) => a + (Math.round(Number(x.amount) || 0)), 0);
  const freeTxt = freeCards.length ? `${freeCards.length} khoản thẻ chưa gán cho NV nào (${fmt(freeSum)}đ)` : "";
  const freeAct = { lbl: "💳 Gán cho NV", cls: "btn-blue", fn: `closePreLockGuardModal(); openCardPickModal(${pl.dayN}, false, true)` };
  if (!pendCardList.length && !freeCards.length) {
    pl.items.push({ id: "card_claims", status: "ok", title: "3. Thanh toán Thẻ & Lên hộ", detail: "Không còn yêu cầu lên hộ thẻ chờ duyệt, không còn khoản thẻ chưa gán.", actions: [] });
  } else if (!pendCardList.length) {
    pl.items.push({ id: "card_claims", status: "warn", title: "3. Thanh toán Thẻ & Lên hộ", detail: `${freeTxt}.`, actions: [freeAct] });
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
    if (freeCards.length) cardActs.push(freeAct);
    pl.items.push({
      id: "card_claims",
      status: dupCardCnt > 0 ? "err" : "warn",
      title: "3. Thanh toán Thẻ & Lên hộ",
      detail: `${Object.keys(pendCard.byId || {}).length} khoản chờ duyệt (${names})${dupCardCnt ? ` • ${dupCardCnt} khoản bị xin trùng` : ""}${freeTxt ? ` • ${freeTxt}` : ""}.`,
      actions: cardActs
    });
  }

  // 4. BCCS2 Chuyển chủ quyền không cấp SIM (CCQ)
  const pendingCcq = (Array.isArray(pl.d.bccsCcqItems) ? pl.d.bccsCcqItems : []).filter((/** @type {HniCardItem} */ it) => it && it.status === "pending");
  if (!pendingCcq.length) {
    pl.items.push({ id: "bccs_ccq", status: "ok", title: "4. Dòng CCQ trong BCCS2", detail: "Không còn khoản CCQ bỏ sót chưa gán nhân viên.", actions: [] });
  } else {
    const ccqSum = pendingCcq.reduce((/** @type {number} */ a, /** @type {HniCardItem} */ it) => a + (Math.round(Number(it.amount) || 0)), 0);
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
/** @param {{ d: any; dayN: number; m: unknown; c: any; items: unknown[]; hasActivity: boolean; lateKeys: string[] }} pl */
export function addPreLockConfirmAndSplitItems(pl) {
  // 6 & 7. Xác nhận chốt ca & duyệt chênh lệch tiền mặt nhân viên
  const st = getMgrReceiptStatus(pl.dayN);
  const notCf = st.list.filter(x => !x.confirmed);
  const changed = st.list.filter(x => x.changed);
  const late = getLateSaleStaff(pl.d, s => getDayStaffName(ensureMonth(), pl.dayN, s));
  if (!late.length && (!st.list.length || (!notCf.length && !changed.length))) {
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
    if (late.length) cfParts.push(`${late.length} NV có số mới sau khi chốt (${late.map(x => `${x.name}: ${x.text}`).join("; ")})`);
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
    const rem = /** @type {number[]} */ (pl.c.remDenoms || []);
    const hasNeg = rem.some(x => x < 0);
    const absRem = rem.reduce((a, b) => a + Math.abs(b), 0);
    const { amount, level } = getSplitDiffLevel(pl.c.diffSplitBM, pl.c.diffSplitDV, rem);
    // V23.3: màu theo số tiền chênh lệch (xem getSplitDiffLevel), không theo số tờ.
    const why = hasNeg
      ? "Có mệnh giá chia vượt quá số tờ thực đếm (cột Còn lại âm)"
      : (absRem > 0 ? `Còn ${absRem} tờ tiền mặt chưa chia hết vào 2 phiếu MB` : "Đã chia hết số tờ");
    const detail = amount === 0
      ? `Khớp hoàn toàn 100% (BM ${fmt(pl.c.sumSplitBM)}đ • DV ${fmt(pl.c.sumSplitDV)}đ).`
      : `Chênh lệch ${fmt(amount)}đ${level === "ok" ? " (trong mức cho phép 10.000đ)" : ""}: BM ${fmtSigned(pl.c.diffSplitBM)}đ • DV ${fmtSigned(pl.c.diffSplitDV)}đ. ${why}.`;
    pl.items.push({
      id: "mb_split",
      status: level,
      title: "8. Chia mệnh giá Giấy nộp tiền MB",
      detail,
      actions: level === "ok" ? [] : [
        ...(pl.d.locked
          ? [{ lbl: "🔓 Mở khóa để chia lại MB", cls: "btn-amber", fn: `preLockUnlockToEdit(${pl.dayN})` }]
          : [{ lbl: absRem > 0 ? "⚡ Tự động chia khớp" : "⚡ Chia lại tối ưu", cls: absRem > 0 ? "btn-green" : "btn-blue", fn: `preLockQuickFixMbSplit(${pl.dayN})` }]),
        { lbl: "🧾 Xem Mục V", cls: "btn-white", fn: `closePreLockGuardModal(); goChecklistStep(${pl.dayN}, 4)` }
      ]
    });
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

  const nCfg = getGatewayPublicConfig();
  const eodOptHtml = (!isLocked && nCfg && nCfg.notifyEnabled)
    ? `<label class="plg-eod-chk"><input type="checkbox" id="chkPreLockSendEod" ${nCfg.notifyOnDayLock ? "checked" : ""}> <span>✈ Tự gửi Báo cáo tổng kết cuối ngày + ghi chú NV qua Telegram / Zalo ngay khi khóa</span></label>`
    : "";

  const forceBtnCls = res.allClear ? "btn-green" : (res.errCount > 0 ? "btn-danger-outline" : "btn-amber");
  const forceBtnLbl = res.allClear
    ? "🔒 Khóa sổ ngày ngay"
    : (res.errCount > 0 ? `⚠️ Vẫn khóa sổ (${res.errCount} lỗi, ${res.warnCount} lưu ý)` : `🔒 Vẫn khóa sổ (${res.warnCount} lưu ý)`);

  const lockedHintHtml = (isLocked && !res.allClear)
    ? `<div class="plg-locked-hint u-m-0-0-10px_p-8px-11px_br-115c">
        <span>🔒 <strong>Ngày ${escXml(res.dateStr)} đang KHÓA SỔ</strong> nên các nút Duyệt / Sửa nhanh đang tạm ẩn. Mở khóa để bật nút duyệt ngay tại đây:</span>
        <button type="button" class="btn-amber btn-sm fs-min12" data-act-click="preLockUnlockToEdit(${dayNum})">🔓 Mở khóa để duyệt ngay</button>
      </div>`
    : "";

  setHtml(wrap, `
    <div class="plg-banner ${summaryCls}">${escXml(summaryTxt)}</div>
    ${lockedHintHtml}
    <div class="plg-list">${rowsHtml}</div>
    ${eodOptHtml}
    <div class="modal-footer u-mt-12px_d-flex_g-8px_jc-935b">
      <button type="button" class="btn-white fs-min12" data-act-click="renderPreLockGuardModalBody()">🔄 Kiểm tra lại</button>
      <button type="button" class="btn-white fs-min12" data-act-click="closePreLockGuardModal()">Đóng</button>
      ${isLocked
        ? `<button type="button" class="btn-white fs-min12" data-act-click="closePreLockGuardModal(); toggleDayLock(${dayNum})">🔓 Mở khóa ngày</button>`
        : `<button type="button" class="${forceBtnCls} fs-min12" id="btnPreLockConfirmForce" data-act-click="confirmPreLockAndLockDay(${dayNum})">${forceBtnLbl}</button>`}
    </div>`);
}

/** @param {number} dayNum @param {{ inspectOnly: boolean }} [opts] */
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
