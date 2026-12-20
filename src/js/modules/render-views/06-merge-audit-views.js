// Gộp nợ nhiều ngày, màn hình Gộp và Kiểm tra.
import { getMonthKey } from "../core/01-core-dialogs-state.js";
import { calcDay, ensureMonth } from "../core/02-month-day-calc.js";
import { renderMBDepositSlip } from "../core/03-depositors-mb-slip-p2.js";
import { renderDepositorSelectorBar } from "../core/03-render-depositor-selector-bar.js";
import { isStaffCloudAccount } from "../core/session-role.js";
import { getActiveStaffSelfEditIdx } from "../core/staff-self-edit.js";
import { escXml } from "../core/ui-toast.js";
import { getDebtMergeCarriedMap } from "../data-mutations/08-invalidate-merge-split-if-in-range.js";
import { DENOMS } from "../pure/app-constants.js";
import { clampDenomQty, hasOwn } from "../pure/data-sanitize.js";
import { buildDayNoteSummary } from "../pure/day-note-summary.js";
import { parseStrictIntIndex } from "../pure/day-staff.js";
import { autoSplit, getSplitStatusBanner, removeDepositedFromPool } from "../pure/deposit-split.js";
import { fmt, fmtSigned, formatStaffNoteLine, getDiffClass } from "../pure/format-vn.js";
import { currentMonth, currentYear } from "../state/core.js";

// ngày tiền phiếu nộp (gộp công nợ -> "06/12-07/12/2026")
export function getDebtMergeSlipDateStr(c) {
  if (!c || !c.debtMerged || !Array.isArray(c.debtChainDays) || c.debtChainDays.length < 2) return c ? c.meta.dateStr : "";
  const mm = String(currentMonth).padStart(2, "0");
  const a = c.debtChainDays[0], b = c.debtChainDays[c.debtChainDays.length - 1];
  return `${String(a).padStart(2, "0")}/${mm}-${String(b).padStart(2, "0")}/${mm}/${currentYear}`;
}
export function renderDebtMergeBar(dayNum, c, d, disAttr, isStaffRole) {
  if (!c || !c.meta.valid || !c.hasCarriedDebt || !Array.isArray(c.debtChainAll) || c.debtChainAll.length < 2) return "";
  const daysTxt = c.debtChainDays.join(", ");
  const btnOk = !isStaffRole && !d.locked;
  const laterDay = findDebtMergeTargetDay(dayNum);
  if (laterDay) {
    return `<div class="debt-merge-bar is-carried" style="margin-top:8px; padding:8px 10px; border:1px solid #bfdbfe; background:#eff6ff; border-radius:6px; font-size:13px;">ℹ️ Công nợ ngày này chưa nộp, được <strong>gộp vào giấy nộp Ngày ${laterDay}</strong> (<a href="#" data-act-click="@prevent switchTab('day-${laterDay}')">mở Ngày ${laterDay}</a>).</div>`;
  }
  const prevMonthNote = c.debtChainHitsPrevMonth
    ? `<div style="margin-top:4px; font-size:12px; color:#92400e;">⚠️ Công nợ có phần <strong>tồn tháng trước</strong>: số tờ tiền của tháng trước không nằm trong tháng này, kiểm tra lại số tờ khi chia.</div>` : "";
  if (c.debtMerged) {
    return `<div class="debt-merge-bar is-on" style="margin-top:8px; padding:8px 10px; border:1px solid #86efac; background:#f0fdf4; border-radius:6px; font-size:13px; display:flex; gap:8px; align-items:center; flex-wrap:wrap;">
      <span>🔗 Mục V đang <strong>GỘP công nợ</strong>: chia tờ tiền của ngày <strong>${escXml(daysTxt)}</strong> theo tổng công nợ ERP <strong>${fmt(c.splitTargetBM)} đ</strong> • DV 098 <strong>${fmt(c.splitTargetDV)} đ</strong>${c.debtMergeMode === "" ? " (tự động)" : ""}.</span>
      ${btnOk ? `<button type="button" class="btn-white btn-sm admin-only-ui" style="margin-left:auto; border:1px solid var(--border);" ${disAttr} data-act-click="setDebtMergeMode(${dayNum},'off')" title="Phiếu nộp chỉ chia tiền mặt của riêng ngày này">✂️ Chỉ nộp tiền trong ngày</button>` : ""}
      ${prevMonthNote}
    </div>`;
  }
  return `<div class="debt-merge-bar is-off" style="margin-top:8px; padding:8px 10px; border:1px solid #fcd34d; background:#fffbeb; border-radius:6px; font-size:13px; display:flex; gap:8px; align-items:center; flex-wrap:wrap;">
    <span>💡 Có công nợ N-1/N-2 chưa nộp (ngày ${escXml(daysTxt)}). Mục V đang chỉ chia tiền <strong>trong ngày</strong>.</span>
    ${btnOk ? `<button type="button" class="btn-blue btn-sm admin-only-ui" style="margin-left:auto;" ${disAttr} data-act-click="setDebtMergeMode(${dayNum},'on')" title="Cộng tờ tiền các ngày chưa nộp và chia theo tổng công nợ">🔗 Gộp công nợ vào giấy nộp</button>` : ""}
    ${prevMonthNote}
  </div>`;
}
export function findDebtMergeTargetDay(dayNum) {
  let found = 0;
  const maxDay = new Date(currentYear, currentMonth, 0).getDate();
  for (let nx = dayNum + 1; nx <= Math.min(maxDay, dayNum + 10); nx++) {
    const cn = calcDay(nx);
    if (!cn.meta.valid) break;
    if (!Array.isArray(cn.debtChainAll) || !cn.debtChainAll.includes(dayNum)) break;
    if (cn.debtMerged) found = nx; // lấy ngày CUỐI chuỗi đang gộp (VD T6 -> T7 không nộp -> CN: phiếu là CN)
    if (!cn.meta.isOff) break;
  }
  return found;
}
export function renderDebtMergeSlipNote(dayNum, c) {
  // Ngày này đã được gộp vào phiếu của ngày sau? (VD Thứ 7 không nộp -> gộp vào phiếu Chủ nhật)
  const nx = findDebtMergeTargetDay(dayNum);
  if (nx) {
    return `<div class="no-print debt-merge-carried" style="margin-bottom:8px; padding:6px 10px; background:#eff6ff; border:1px solid #bfdbfe; border-radius:6px; font-size:13px;">ℹ️ Tiền ngày này chưa nộp, đã được <strong>gộp vào giấy nộp Ngày ${nx}</strong> (<a href="#" data-act-click="@prevent switchTab('day-${nx}')">mở Ngày ${nx}</a>). Không cần in phiếu riêng ngày này.</div>`;
  }
  if (c && c.debtMerged) {
    return `<div class="no-print debt-merge-on" style="margin-bottom:8px; padding:6px 10px; background:#f0fdf4; border:1px solid #86efac; border-radius:6px; font-size:13px;">🔗 Giấy nộp gộp công nợ ngày <strong>${escXml(c.debtChainDays.join(", "))}</strong>: tổng tờ tiền các ngày này, chia theo ERP ${fmt(c.splitTargetBM)} đ • DV 098 ${fmt(c.splitTargetDV)} đ.</div>`;
  }
  return "";
}

export function renderMergeView() {
  if (isStaffCloudAccount()) {
    return `<div class="card warn" style="text-align:center; padding:26px; font-size:13px;">🛡️ Mục <strong>Nộp gộp tiền nhiều ngày (Giấy nộp tiền MB)</strong> chỉ dành cho tài khoản Quản lý.</div>`;
  }
  const m = ensureMonth();
  const maxDay = new Date(currentYear, currentMonth, 0).getDate();
  const fRaw = parseStrictIntIndex(m.mergeFrom);
  const f = Math.max(1, Math.min(maxDay, Number.isInteger(fRaw) ? fRaw : 1));
  const tRaw = parseStrictIntIndex(m.mergeTo);
  const t = Math.max(f, Math.min(maxDay, Number.isInteger(tRaw) ? tRaw : f));

  let avail = Array(9).fill(0);
  let targetBM = 0, targetDV = 0, nopDaySum = 0;
  for (let i = f; i <= t; i++) {
    const c = calcDay(i);
    if (!c.meta.valid) continue;
    targetBM += c.tongBM - (c.nopDayERP || 0);
    targetDV += c.tongDV - (c.nopDayDV || 0);
    nopDaySum += (c.nopDayERP || 0) + (c.nopDayDV || 0);
    for (let k = 0; k < 9; k++) avail[k] += c.totalDenoms[k];
  }
  avail = removeDepositedFromPool(avail, nopDaySum);

  const splitBM = (Array.isArray(m.mergeSplitBM) && m.mergeSplitBM.length === 9)
    ? Array.from({ length: 9 }, (_, i) => clampDenomQty(m.mergeSplitBM[i]))
    : autoSplit(avail, targetBM);
  const splitDV = (Array.isArray(m.mergeSplitDV) && m.mergeSplitDV.length === 9)
    ? Array.from({ length: 9 }, (_, i) => clampDenomQty(m.mergeSplitDV[i]))
    : avail.map((v, i) => clampDenomQty(v - splitBM[i]));
  const rem = avail.map((v, i) => v - splitBM[i] - splitDV[i]);
  const sumBM = splitBM.reduce((s, c, i) => s + c * DENOMS[i], 0);
  const sumDV = splitDV.reduce((s, c, i) => s + c * DENOMS[i], 0);
  const diffBM = sumBM - targetBM;
  const diffDV = sumDV - targetDV;
  const banner = getSplitStatusBanner(diffBM, diffDV, rem);

  const rangeLabel = f === t
    ? `${String(f).padStart(2,"0")}/${String(currentMonth).padStart(2,"0")}/${currentYear}`
    : `${String(f).padStart(2,"0")}/${String(currentMonth).padStart(2,"0")}-${String(t).padStart(2,"0")}/${String(currentMonth).padStart(2,"0")}/${currentYear}`;

  return `
    <div class="card no-print">
      <div class="card-title">
        <span>Nộp gộp nhiều ngày — giấy nộp tiền ngân hàng MB</span>
        <div style="display:flex; gap:6px; align-items:center; flex-wrap:wrap;">
          <label>Từ ngày:</label>
          <input type="number" min="1" max="${maxDay}" data-no-smart-zero="1" data-fid="merge-from" class="yellow-input" style="width:62px;" value="${f}" data-act-change="updMergeRange('mergeFrom',this.value)" />
          <label>Đến ngày:</label>
          <input type="number" min="1" max="${maxDay}" data-no-smart-zero="1" data-fid="merge-to" class="yellow-input" style="width:62px;" value="${t}" data-act-change="updMergeRange('mergeTo',this.value)" />
          <button class="btn-blue btn-sm admin-only-ui" data-act-click="autoFillMergeRemainingToDV(${f},${t})" title="Tự động điền toàn bộ số tờ còn lại vào phiếu Dịch vụ">⇄ Bù phần còn lại → DV</button>
          <button class="btn-white btn-sm admin-only-ui" style="border:1px solid var(--border);" data-act-click="resetMergeSplit()">Đặt lại mặc định</button>
          <button class="btn-dark btn-sm" data-act-click="printSlips()">🖨 In 2 Phiếu Gộp MB</button>
        </div>
      </div>
      <div style="font-size:13px;">
        Khoảng gộp: <strong>${rangeLabel}</strong> |
        Tổng phải nộp BM: <strong>${fmt(targetBM)} đ</strong> |
        Tổng phải nộp DV: <strong>${fmt(targetDV)} đ</strong> |
        Tổng tiền mặt đếm được: <strong>${fmt(avail.reduce((s,c,i)=>s+c*DENOMS[i],0))} đ</strong>
      </div>
    </div>

    <div class="card print-a5-portrait" id="print-zone">
      ${renderDepositorSelectorBar()}
      <div class="grid-2">
        ${renderMBDepositSlip({
          kind: "bm",
          dateStr: rangeLabel,
          splitArr: splitBM,
          sumAmount: sumBM,
          targetAmount: targetBM,
          diffAmount: diffBM,
          remDenoms: rem,
          isMerge: true,
          dayNum: f,
          disAttr: isStaffCloudAccount() ? "disabled" : ""
        })}
        ${renderMBDepositSlip({
          kind: "dv",
          dateStr: rangeLabel,
          splitArr: splitDV,
          sumAmount: sumDV,
          targetAmount: targetDV,
          diffAmount: diffDV,
          remDenoms: rem,
          isMerge: true,
          dayNum: f,
          disAttr: isStaffCloudAccount() ? "disabled" : ""
        })}
      </div>
      <div class="status-banner no-print ${banner.cls}">${banner.text}</div>
    </div>
  `;
}

export function renderAuditView() {
  if (isStaffCloudAccount()) {
    return `<div class="card"><div class="card-title"><span>🔒 Chỉ Quản lý / Admin</span></div><div style="padding:14px;color:var(--muted);">Chức năng Kiểm tra 31N chỉ dành cho Quản lý / Admin.</div></div>`;
  }
  const m = ensureMonth();
  let rows = "";
  let sumBM = 0, sumDV = 0, sumChot = 0, sumNop = 0, sumDiff = 0;
  let validDays = 0, lockedCount = 0, warnCount = 0, ckWarnCount = 0;
  const auditCarriedMap = (typeof getDebtMergeCarriedMap === "function") ? getDebtMergeCarriedMap() : {};

  for (let i = 1; i <= 31; i++) {
    const c = calcDay(i);
    if (!c.meta.valid) continue;
    validDays++;
    const d = m.days[i];
    const isLocked = !!d.locked;
    if (isLocked) lockedCount++;
    const ok50 = Math.abs(c.tongDiffNV) <= 50000;
    if (!ok50) warnCount++;
    sumBM += c.tongBM;
    sumDV += c.tongDV;
    sumChot += c.tongChot;
    sumNop += c.tongNopNV;
    sumDiff += c.tongDiffNV;

    // Trạng thái đối soát CK DV
    const ckManual = (d.vals.ck_dv || []).reduce((a, b) => a + (Number(b) || 0), 0);
    let ckCls = "", ckLabel = "—";
    if (d.ckDvReport && typeof d.ckDvReport.total === "number") {
      const ckDiff = ckManual - d.ckDvReport.total;
      if (ckDiff === 0) {
        ckCls = "ok"; ckLabel = "✓ Khớp";
      } else {
        ckCls = "err"; ckLabel = `⚠ ${fmtSigned(ckDiff)}`;
        ckWarnCount++;
      }
    } else if (ckManual > 0) {
      ckCls = "warn"; ckLabel = "Chưa nạp BC";
    }

    // Trạng thái chia mệnh giá nộp MB
    let spCls = "", spLabel = "—";
    if (hasOwn(auditCarriedMap, String(i))) {
      spCls = "ok"; spLabel = `🔗 Gộp N${auditCarriedMap[String(i)]}`;
    } else if (c.tongChot !== 0 || c.tongNopNV !== 0 || c.debtMerged) {
      const spBanner = getSplitStatusBanner(c.diffSplitBM, c.diffSplitDV, c.remDenoms);
      spCls = spBanner.cls === "ok" ? "ok" : "err";
      spLabel = spBanner.cls === "ok" ? "✓ Khớp" : "⚠ Lệch kê";
    }

    rows += `<tr>
      <td class="center"><a href="#" style="color:var(--primary); text-decoration:none; font-weight:700;" data-act-click="@prevent switchTab('day-${i}')">Ngày ${i}</a></td>
      <td class="center">${c.meta.dowText}</td>
      <td class="center"><span class="audit-lock-badge ${isLocked ? 'is-locked' : 'is-open'}">${isLocked ? '🔒 Khóa' : '🔓 Mở'}</span></td>
      <td>${fmt(c.tongBM)}</td>
      <td>${fmt(c.tongDV)}</td>
      <td>${fmt(c.tongChot)}</td>
      <td>${fmt(c.tongNopNV)}</td>
      <td class="${getDiffClass(c.tongDiffNV)}">${fmtSigned(c.tongDiffNV)}</td>
      <td class="center ${ok50?'ok':'err'}">${ok50 ? '✓ OK' : '⚠ LỆCH'}</td>
      <td class="center ${ckCls}">${ckLabel}</td>
      <td class="center ${spCls}">${spLabel}</td>
      <td class="left audit-note-cell">${(() => {
        // V20.1: Quản lý/Admin chỉ thấy ghi chú của Quản lý (bỏ dòng chép trùng), không hiện ghi chú NV.
        // Tài khoản NV không xem được ghi chú QL nên vẫn chỉ thấy dòng ghi chú của chính mình.
        const isStAudit = isStaffCloudAccount();
        const myStAuditIdx = isStAudit ? getActiveStaffSelfEditIdx(getMonthKey(), i) : -1;
        if (isStAudit && myStAuditIdx < 0) return "";
        const sum = buildDayNoteSummary(m, i, d, isStAudit ? myStAuditIdx : -1);
        if (!isStAudit) return sum.mgrLines.length ? escXml(sum.mgrLines.join("\n")) : "";
        const snParts = sum.staff.map(formatStaffNoteLine);
        return snParts.length ? `<div style="color:#0369a1; font-size:11.5px;">${escXml(snParts.join("\n"))}</div>` : "";
      })()}</td>
    </tr>`;
  }
  const sumOk = Math.abs(sumDiff) <= 50000;
  return `
    <div class="day-kpi-strip">
      <div class="day-kpi-box">
        <div class="k-lbl">Tổng tiền mặt bán máy</div>
        <div class="k-val">${fmt(sumBM)} đ</div>
      </div>
      <div class="day-kpi-box">
        <div class="k-lbl">Tổng tiền mặt dịch vụ</div>
        <div class="k-val">${fmt(sumDV)} đ</div>
      </div>
      <div class="day-kpi-box">
        <div class="k-lbl">Tiến độ khóa sổ tháng</div>
        <div class="k-val">${lockedCount}/${validDays} ngày</div>
      </div>
      <div class="day-kpi-box ${(warnCount === 0 && ckWarnCount === 0) ? 'kpi-ok' : 'kpi-err'}">
        <div class="k-lbl">Cảnh báo tiền mặt / CK DV</div>
        <div class="k-val">${(warnCount === 0 && ckWarnCount === 0) ? '0 ngày (Chuẩn)' : `${warnCount} TM • ${ckWarnCount} CK DV`}</div>
      </div>
    </div>
    <div class="card">
      <div class="card-title">
        <span>✅ KIỂM TRA NHANH 31 NGÀY — THÁNG ${String(currentMonth).padStart(2, "0")}/${currentYear} (Ngưỡng TM 50.000đ • Đối soát CK DV &amp; Kê tiền nộp)</span>
        <div style="display:flex; gap:8px; align-items:center; flex-wrap:wrap;">
          <button type="button" class="btn-green btn-sm admin-only-ui" data-act-click="lockAllPastDays()" title="Khóa sổ tất cả các ngày trước hôm nay trong tháng để nhân viên không sửa nhầm dữ liệu cũ">🔒 Khóa tất cả ngày trước hôm nay</button>
          <span class="${getDiffClass(sumDiff)}" style="padding:3px 9px; border-radius:5px; font-size:13px;">Tổng thừa/thiếu tháng: ${fmtSigned(sumDiff)} đ</span>
        </div>
      </div>
      <table class="audit-table">
        <thead>
          <tr><th>Ngày</th><th>Thứ</th><th>Khóa sổ</th><th>TM Bán máy</th><th>TM Dịch vụ</th><th>Chốt tiền</th><th>Tiền nộp NV</th><th>Chênh lệch</th><th>Tiền mặt</th><th>CK DV</th><th>Kê tiền nộp</th><th class="left">Ghi chú ca</th></tr>
        </thead>
        <tbody>
          ${rows}
          <tr class="row-total">
            <td colspan="3" class="center">Tổng cộng tháng (${validDays} ngày)</td>
            <td>${fmt(sumBM)}</td>
            <td>${fmt(sumDV)}</td>
            <td>${fmt(sumChot)}</td>
            <td>${fmt(sumNop)}</td>
            <td class="${getDiffClass(sumDiff)}">${fmtSigned(sumDiff)}</td>
            <td class="center ${sumOk ? 'ok' : 'err'}">${sumOk ? '✓ OK' : '⚠ LỆCH'}</td>
            <td class="center ${ckWarnCount === 0 ? 'ok' : 'err'}">${ckWarnCount === 0 ? '✓ OK' : ckWarnCount + ' lệch'}</td>
            <td></td>
            <td></td>
          </tr>
        </tbody>
      </table>
    </div>
  `;
}
