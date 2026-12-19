// Màn hình 1 ngày: bảng Nhân viên, lưới nộp tiền, phần Quản lý cuối trang.
import { getMonthKey } from "../core/01-core-dialogs-state.js";
import { isSecCollapsed, renderDepositorSelectorBar, renderMBDepositSlip, secCollapseBtnHtml } from "../core/03-depositors-mb-slip.js";
import { getStaffFullDisplayName } from "../print-export-storage/00-export-core-helpers.js";
import { escXml } from "../print-export-storage/03-export-excel-json.js";
import { BM_ROWS, CARD_RULES, DENOMS, DV_MANAGER_ALWAYS_SHOW_KEYS, DV_ROWS } from "../pure/app-constants.js";
import { REPORT_AUTO_KEYS, STAFF_ALWAYS_OPEN_KEYS } from "../pure/app-keys.js";
import { clampDenomQty } from "../pure/data-sanitize.js";
import { getDayStaffName, getEffectiveStaffForDay } from "../pure/day-staff.js";
import { fmt, fmtSigned, getDiffClass, splitStaffNoteParts } from "../pure/format-vn.js";
import { normalizeStr } from "../pure/report-text.js";
import { getMgrReceiptSig, getStaffConfirmSig } from "./03-confirm-receipt-fab.js";
import { getDebtMergeSlipDateStr, renderDebtMergeBar, renderDebtMergeSlipNote } from "./06-merge-audit-views.js";
import { getCkClaimantsMap, getPendingCardAdjByStaff, getPendingCardClaimState, getUnassignedCardPoolCount, getUnclaimedCkDvCount, renderBankDepositDayBadgeCore, renderHd098Btn } from "../reports-import/00-reports-core-helpers.js";
import { currentMonth } from "../state/core.js";
import { expandPaymentGroups, showAllOtherRows, showAllStaffCols, showZeroPaymentRows } from "../state/render.js";
import { getActiveStaffSelfEditIdx, isStaffSelfEditActiveFor } from "../undo-auth-admin/06-staff-code-unlock.js";
import { isEffectiveReportRowsLocked } from "../undo-auth-admin/07-act-as-staff.js";
import { isStaffDiffApproved } from "../undo-auth-admin/08-manager-shortcuts-approvals.js";

// Màn hình ngày — Bảng chốt tiền nhân viên (khung, tiêu đề cột NV, dòng tổng).
export function renderDayStaffTableHtml(dv) {
  return `    <!-- BẢNG CHỐT TIỀN NHÂN VIÊN (TỰ ĐỘNG ẨN/HIỆN NV1-NV3 THEO DỮ LIỆU) -->
    <div class="card no-print" id="sec1-card">
      <div class="card-title">
        <div style="display:flex; align-items:center; gap:8px; flex-wrap:wrap;">
          <span>I. Bảng chốt tiền bán máy &amp; dịch vụ — ngày ${dv.c.meta.dateStr} (${dv.c.meta.dowText})</span>
          ${(() => {
            // 1 công tắc thống nhất "Dòng BC: Mở sửa / Đã khóa" (thay cho Toàn quyền QL / Đang khóa dòng BC)
            const repLk = isEffectiveReportRowsLocked();
            const tip = repLk
              ? "Các dòng số liệu nạp từ báo cáo (ERP, Thẻ, DV 098) đang khóa chống gõ nhầm — bấm để mở sửa tay"
              : "Đang cho sửa tay các dòng số liệu báo cáo — bấm để khóa lại chống gõ nhầm (vẫn nạp file mới bình thường)";
            return `<button type="button" class="rep-switch admin-only-ui ${repLk ? "is-locked" : "is-open"}" role="switch" aria-checked="${repLk ? "true" : "false"}" aria-label="Khóa dòng báo cáo" data-act-click="toggleReportRowsLock(${dv.dayNum})" title="${tip}">
              <span class="rs-label">Dòng BC</span>
              <span class="rs-track" aria-hidden="true"><span class="rs-thumb"></span></span>
              <span class="rs-state">${repLk ? "Đã khóa" : "Mở sửa"}</span>
            </button>`;
          })()}
          <button type="button" class="btn-white btn-sm admin-only-ui" style="border:1px solid #cbd5e1; color:#334155;" data-act-click="openDayLogModal(${dv.dayNum})" title="Xem nhật ký thao tác trong ngày">🕒 Nhật ký (${Array.isArray(dv.d.dayLog) ? dv.d.dayLog.length : 0})</button>
        </div>
        <div style="display:flex; gap:8px; align-items:center; flex-wrap:wrap;">
          
          <button type="button" class="btn-white btn-sm" style="border:1px solid var(--border);" data-act-click="toggleAllPaymentGroups()">
            ${(expandPaymentGroups.bm || expandPaymentGroups.dv) ? '▲ Thu gọn tất cả chi tiết' : '▼ Xem chi tiết tất cả hình thức TT'}
          </button>
          ${(() => {
            if (dv.isStaffRole) {
              const myPillIdx = getActiveStaffSelfEditIdx(getMonthKey(), dv.dayNum);
              if (myPillIdx >= 0) {
                const myD = dv.c.staffDiff[myPillIdx] || 0;
                const myN = getDayStaffName(dv.m, dv.dayNum, myPillIdx);
                return `<span class="${getDiffClass(myD)} sec1-diff-badge" style="padding:3px 8px; border-radius:4px;">${myD > 0 ? 'Thừa' : (myD < 0 ? 'Thiếu' : 'Khớp')} (${escXml(myN)}): ${fmtSigned(myD)} đ</span>`;
              }
              return `<span class="sec1-diff-badge" style="padding:3px 8px; border-radius:4px; background:#f1f5f9; color:#475569; font-weight:700;">Chưa xác nhận Mã NV</span>`;
            }
            return `<span class="${getDiffClass(dv.c.tongDiffNV)} sec1-diff-badge" style="padding:3px 8px; border-radius:4px;">${dv.c.tongDiffNV > 0 ? 'Thừa tổng' : (dv.c.tongDiffNV < 0 ? 'Thiếu tổng' : 'Thừa/Thiếu tổng')}: ${fmtSigned(dv.c.tongDiffNV)} đ</span>`;
          })()}
        </div>
      </div>
      ${(!dv.isStaffRole && (dv.hiddenStaffColCount > 0 || showAllStaffCols)) ? `<div class="sec1-colbar no-print"><button type="button" class="btn-white btn-sm" data-act-click="toggleAllStaffCols()">${showAllStaffCols ? "🙈 Ẩn cột NV chưa dùng" : `👥 Hiện thêm ${dv.hiddenStaffColCount} cột NV trống`}</button></div>` : ""}
      <div class="sec1-scroll" id="sec1-scroll">
      <table id="sec1-table" class="${dv.visibleStaffIndices.length >= 7 ? 'has-extra-staff' : ''}${dv.isStaffRole ? ' staff-single' : ''}">
        <thead>
          <tr>
            <th class="left th-pay-method">Hình thức thanh toán</th>
            ${dv.visibleStaffIndices.map(idx => {
              const effSt = getEffectiveStaffForDay(dv.m, dv.dayNum, idx);
              const effFull = getStaffFullDisplayName(effSt, idx);
              const tempBadge = effSt.isDayTemp
                ? `<span class="day-temp-staff-tag" title="Nhân viên phát sinh chỉ áp dụng riêng Ngày ${dv.dayNum}/${currentMonth} (thay cho ${escXml(effSt.baseSlotName)})${effFull ? ' • ' + escXml(effFull) : ''}${(!dv.isStaffRole && effSt.erpCode) ? ' • Mã: ' + escXml(effSt.erpCode) : ''}">N${dv.dayNum}</span>`
                : "";
              const colTip = effSt.isDayTemp
                ? `NV tạm Ngày ${dv.dayNum}/${currentMonth}: ${effFull || effSt.name}${(!dv.isStaffRole && effSt.erpCode) ? ' (' + effSt.erpCode + ')' : ''}`
                : (effFull && normalizeStr(effFull) !== normalizeStr(effSt.name) ? effFull : "");
              const tipAttr = colTip ? ` title="${escXml(colTip)}"` : "";
              if (!dv.isStaffRole) return `<th${tipAttr}>${escXml(effSt.name)}${tempBadge}</th>`;
              const isSelfCol = isStaffSelfEditActiveFor(idx);
              return isSelfCol
                ? `<th class="col-self-unlocked" title="Cột của bạn — chỉ bạn được chỉnh sửa cột này">👤 ${escXml(effSt.name)}${tempBadge} <span style="font-size:11.5px; font-weight:700; color:#15803d;">(Bạn)</span></th>`
                : `<th${tipAttr}>${escXml(effSt.name)}${tempBadge}</th>`;
            }).join("")}
            <th>TỔNG</th>
          </tr>
        </thead>
        <tbody>
          ${renderDayStaffTableBodyHtml(dv)}

          <tr class="row-total">
            <td class="left">Chốt tiền (BM + DV)</td>
            ${dv.visibleStaffIndices.map(idx => `<td>${fmt(dv.c.staffChot[idx])}</td>`).join("")}
            <td>${fmt(dv.c.tongChot)}</td>
          </tr>
          <tr class="row-total">
            <td class="left">Tiền nộp (từ bảng kê NV)</td>
            ${dv.visibleStaffIndices.map(idx => `<td>${fmt(dv.c.staffNop[idx])}</td>`).join("")}
            <td>${fmt(dv.c.tongNopNV)}</td>
          </tr>
          <tr>
            <td class="left"><strong>Thừa / thiếu</strong></td>
            ${dv.visibleStaffIndices.map(idx => `<td class="${getDiffClass(dv.c.staffDiff[idx])}">${fmtSigned(dv.c.staffDiff[idx])}</td>`).join("")}
            <td class="${getDiffClass(dv.c.tongDiffNV)}">${fmtSigned(dv.c.tongDiffNV)}</td>
          </tr>
          <tr class="row-staff-confirm">
            <td class="left"><strong>✅ NV xác nhận chốt</strong></td>
            ${dv.visibleStaffIndices.map(idx => {
              const cf = Array.isArray(dv.d.staffConfirms) ? dv.d.staffConfirms[idx] : null;
              if (!cf || !cf.ts) return `<td style="color:#94a3b8;">—</td>`;
              const changed = cf.sig && cf.sig !== getStaffConfirmSig(dv.c, idx);
              // hiện lý do lệch NV ghi + trạng thái QL duyệt lệch
              const approved = Number(cf.apTs) > 0 && cf.apSig === getStaffConfirmSig(dv.c, idx);
              const tip = (cf.byMgr ? "QL xác nhận thay" : (cf.who || "")) + " • " + new Date(cf.ts).toLocaleString("vi-VN", { timeZone: "Asia/Ho_Chi_Minh" }) + (cf.reason ? "\nLý do lệch: " + cf.reason : "") + (approved ? "\nQL đã duyệt lệch: " + (cf.apBy || "") : "");
              return `<td title="${escXml(tip)}" style="font-weight:800; color:${changed ? "#b45309" : "#15803d"};">${changed ? "⚠️ " : "✓ "}${escXml(cf.time)}${cf.byMgr ? '<small style="font-weight:600; color:#64748b;"> (QL)</small>' : ""}${changed ? '<br><small style="font-weight:600;">sửa sau XN</small>' : ""}${cf.reason ? `<br><small class="cf-reason" style="font-weight:600; color:#9a3412; white-space:normal; display:inline-block; max-width:180px; text-align:right;">📝 ${escXml(cf.reason)}</small>` : ""}${approved ? '<br><small style="font-weight:700; color:#1d4ed8;">✓ QL duyệt lệch</small>' : ""}</td>`;
            }).join("")}
            ${(() => {
              const rc = dv.d.mgrReceipt && dv.d.mgrReceipt.ts ? dv.d.mgrReceipt : null;
              if (!rc) return `<td style="color:#64748b; font-size:11.5px;">QL chưa nhận</td>`;
              const changed = rc.sig && rc.sig !== getMgrReceiptSig(dv.dayNum);
              return `<td title="${escXml((rc.who || "") + " • " + new Date(rc.ts).toLocaleString("vi-VN", { timeZone: "Asia/Ho_Chi_Minh" }))}" style="font-weight:800; color:${changed ? "#b45309" : "#1d4ed8"};">📥 ${escXml(rc.time)}<br><small style="font-weight:600;">${changed ? "sửa sau khi nhận" : "QL đã nhận"}</small></td>`;
            })()}
          </tr>
        </tbody>
      </table>
      </div>
    </div>

`;
}

export function renderManagerCkDvLabelHtml(dv, rowLabel, rowSum) {
  const rep = dv.d.ckDvReport;
  if (rep && typeof rep.total === "number") {
    const diffCk = rowSum - rep.total;
    const isMatch = (diffCk === 0);
    const dupN = Object.values(getCkClaimantsMap(dv.d)).filter(a => a.length > 1).length;
    const unclaimedCkN = getUnclaimedCkDvCount(dv.d);
    const badgeText = (isMatch
      ? `🔒 BC ${fmt(rep.total)}đ ✓`
      : `🔒 BC ${fmt(rep.total)}đ · lệch ${fmtSigned(diffCk)}`) + (dupN ? ` • ⚠ ${dupN} trùng` : "");
    const tipText = isMatch
      ? `Tổng Ghi có từ file CK DV (${rep.count || 0} GD): ${fmt(rep.total)}đ — Không sửa tay, muốn cập nhật hãy Upload lại file. Đã khớp với tổng NV nhập tay! Bấm để xem chi tiết.`
      : `Tổng Ghi có từ file CK DV (${rep.count || 0} GD): ${fmt(rep.total)}đ — Không sửa tay, muốn cập nhật hãy Upload lại file. Tổng NV nhập tay đang lệch ${fmtSigned(diffCk)}đ! Bấm để xem chi tiết.`;
    const assignBtn = (!dv.isLocked && (unclaimedCkN > 0 || dupN > 0))
      ? `<button type="button" class="btn-toggle-group ckdv-assign-btn" data-act-click="openCkDvDetailModal(${dv.dayNum},'',true)" title="Mở danh sách CK DV chưa gán / trùng để gán cho nhân viên">👤 Gán NV (${unclaimedCkN ? `${unclaimedCkN} chưa nhận` : `${dupN} trùng`})</button>`
      : `<button type="button" class="btn-toggle-group ckdv-assign-btn" data-act-click="openCkDvDetailModal(${dv.dayNum})" title="Mở danh sách CK DV để gán / chuyển khoản cho nhân viên">👤 Gán NV</button>`;
    return {
      totalCellCls: isMatch ? "row-total ok" : "row-total err",
      labelCellHtml: `<div class="ckdv-label-wrap">
                    <strong>${rowLabel}</strong>
                    <button type="button" class="ckdv-ro-badge ${isMatch ? 'is-ok' : 'is-err'}" data-act-click="openCkDvDetailModal(${dv.dayNum})" title="${escXml(tipText)}">${badgeText}</button>
                    ${assignBtn}
                  </div>`
    };
  }
  return {
    totalCellCls: "row-total",
    labelCellHtml: `<div class="ckdv-label-wrap">
                    <strong>${rowLabel}</strong>
                    <button type="button" class="ckdv-ro-badge is-empty" ${dv.disAttr} data-act-click="openUploadModal(${dv.dayNum},'ck_dv')" title="Chưa nạp file CK DV — bấm để Upload báo cáo tài khoản dịch vụ (cộng cột Ghi có)">🔒 BC: Chưa nạp</button>
                  </div>`
  };
}

export function renderCardPickGroupBtnHtml(tv) {
  const d = tv.dv.d;
  const hasCards = (Array.isArray(d.cardItems) && d.cardItems.length > 0) || (Array.isArray(d.cardPool) && d.cardPool.length > 0);
  if (tv.dv.isStaffRole) {
    return hasCards
      ? `<button type="button" class="btn-toggle-group card-pick-btn" data-act-click="@stop openCardPickModal(${tv.dv.dayNum})" title="Xem toàn bộ khoản thẻ trong ngày, tìm khoản NV khác lên hộ cho bạn">🔎 Khoản thẻ NV khác lên hộ</button>`
      : "";
  }
  if (!hasCards) {
    if (tv.dv.isLocked) return "";
    if (d.sharedReports?.card?.text) {
      return `<button type="button" class="btn-toggle-group card-assign-btn" data-act-click="@stop managerApplyLatestSharedReport(${tv.dv.dayNum},'card')" title="Lấy báo cáo Thanh toán Thẻ mới nhất đã đẩy lên trong ngày để đối soát &amp; gán NV">📥 Lấy BC Thẻ mới nhất</button>`;
    }
    return `<button type="button" class="btn-toggle-group card-assign-btn" data-act-click="@stop openUploadModal(${tv.dv.dayNum},'card')" title="Nạp báo cáo Thanh toán Thẻ để gán từng khoản cho NV">⬆ Nạp BC Thẻ</button>`;
  }
  const unloadedCount = getUnassignedCardPoolCount(d);
  if (tv.cardPendCount) {
    return `<button type="button" class="btn-toggle-group card-pick-btn is-pending" data-act-click="@stop openCardPickModal(${tv.dv.dayNum}, true)" title="Có nhân viên xin nhận khoản thẻ do người khác lên hộ — bấm để duyệt">⏳ ${tv.cardPendCount} khoản thẻ chờ duyệt</button>`
      + `<button type="button" class="btn-toggle-group card-assign-btn" data-act-click="@stop openCardPickModal(${tv.dv.dayNum}, false)" title="Xem tất cả khoản thẻ trong ngày để gán / chuyển giữa các nhân viên">👤 Gán thẻ NV${unloadedCount ? ` (${unloadedCount} chưa gán)` : ""}</button>`;
  }
  return `<button type="button" class="btn-toggle-group card-pick-btn" data-act-click="@stop openCardPickModal(${tv.dv.dayNum})" title="Xem toàn bộ khoản thẻ trong ngày để gán / chuyển giữa các nhân viên">🔎 Tất cả thẻ &amp; Gán NV${unloadedCount ? ` (${unloadedCount} chưa vào bảng)` : ""}</button>`;
}

// Màn hình ngày — tính sẵn số liệu & hàm vẽ dòng cho thân Bảng chốt tiền NV.
export function renderDayStaffTableBodyHtml(dv) {
  const bmCardKeys = new Set(CARD_RULES.map(cr => cr.key));
  const bmDetailRows = BM_ROWS.filter(r => bmCardKeys.has(r.key));
  const bmOutsideRows = BM_ROWS.filter(r => r.key !== "erp" && !bmCardKeys.has(r.key));
  const dvOutsideKeys = new Set(["cuoc", "cmgs", "giamtru_dv", "thukhac_dv", "ck_dv", "cuoc_truoc"]);
  const dvDetailRows = DV_ROWS.filter(r => r.key !== "dv098" && !dvOutsideKeys.has(r.key));
  const dvOutsideRows = DV_ROWS.filter(r => dvOutsideKeys.has(r.key));
  const cardPendAdj = getPendingCardAdjByStaff(dv.d);
  const cardPendCount = Object.keys(getPendingCardClaimState(dv.d).byId).length;
  const bmOtherNetByStaff = Array(9).fill(0);
  const dvOtherNetByStaff = Array(9).fill(0);
  for (let s = 0; s < 9; s++) {
    bmDetailRows.forEach(r => { bmOtherNetByStaff[s] += (Number(dv.d.vals[r.key][s]) || 0) * r.sign; });
    dvDetailRows.forEach(r => { dvOtherNetByStaff[s] += (Number(dv.d.vals[r.key][s]) || 0) * r.sign; });
  }
  const bmOtherSum = bmOtherNetByStaff.reduce((a, b) => a + b, 0);
  const dvOtherSum = dvOtherNetByStaff.reduce((a, b) => a + b, 0);
  const dayCardItems = Array.isArray(dv.d.cardItems) ? dv.d.cardItems : [];
  const secColSpan = dv.visibleStaffIndices.length + (dv.isStaffRole ? 1 : 2);

  const calcLogs = (dv.d.calcLog && typeof dv.d.calcLog === "object") ? dv.d.calcLog : {};
  const repLocked = isEffectiveReportRowsLocked();
  const repBadge = repLocked ? `<span class="rep-lock-tag" title="Dòng số liệu báo cáo đang khóa chống gõ nhầm">🔒 BC</span>` : "";
  const buildCalcInputHtml = (key, idx) => {
    const rawNum = Math.round(Number(dv.d.vals[key][idx]) || 0);
    const isStaffRestrictedRow = dv.isStaffRole && !STAFF_ALWAYS_OPEN_KEYS.has(key);
    const isReportAuto = !dv.isStaffRole && repLocked && REPORT_AUTO_KEYS.has(key);
    const isSelfEditable = dv.isStaffRole && !dv.isLocked && !dv.staffReadOnly && isStaffSelfEditActiveFor(idx) && !isStaffRestrictedRow;
    const isCellRepLocked = dv.isStaffRole ? (!isSelfEditable || isStaffRestrictedRow) : isReportAuto;
    const cellDisAttr = (dv.isLocked || isCellRepLocked) ? "disabled" : "";
    const logs = Array.isArray(calcLogs[`${key}-${idx}`]) ? calcLogs[`${key}-${idx}`] : [];
    const logCls = (logs.length ? " has-calc-log" : "")
      + (isCellRepLocked ? " report-cell-locked" : "")
      + (isSelfEditable ? " staff-self-edit-cell" : "");
    const tipText = isSelfEditable
      ? (logs.length ? ("🔢 Lịch sử cộng/trừ nhanh:\n" + logs.map(l => `• ${l.time}: ${l.expr} = ${fmt(l.result)} đ`).join("\n")) : `✏️ Cột của bạn (${getDayStaffName(dv.m, dv.dayNum, idx)}) — mọi chỉnh sửa được lưu vào Nhật ký ngày`)
      : (dv.isStaffRole
          ? (!isStaffSelfEditActiveFor(idx)
              ? "🔒 Chỉ xem — bạn chỉ được chỉnh sửa số liệu ở cột của mình"
              : (dv.staffReadOnly && dv.staffEditBlk
                  ? dv.staffEditBlk.msg
                  : (key === "ck_dv"
                      ? "🛡️ Dòng CK DV: Bấm nút [⬆ Nạp file CK DV] hoặc [☑ Chọn CK của bạn] để tự cộng từ sao kê!"
                      : "🛡️ Dòng này khóa gõ tay trên giao diện Nhân viên — hãy nạp file báo cáo hoặc bấm [⬇ Lấy dữ liệu chốt của tôi]")))
          : (isCellRepLocked
              ? "🛡️ Dòng báo cáo đang khóa chống sửa nhầm tay — Upload lại file hoặc bật công tắc [Dòng BC] sang Mở sửa"
              : (logs.length ? ("🔢 Lịch sử cộng/trừ nhanh:\n" + logs.map(l => `• ${l.time}: ${l.expr} = ${fmt(l.result)} đ`).join("\n")) : "")));
    const tipAttr = tipText ? ` title="${escXml(tipText)}"` : "";
    return `<input type="text" inputmode="decimal" data-calc="1" data-raw="${rawNum}" draggable="false" class="calc-input${logCls}" data-fid="v-${dv.dayNum}-${key}-${idx}" placeholder="0" ${cellDisAttr}${tipAttr} value="${fmt(rawNum)}" data-act-change="updVal(${dv.dayNum},'${key}',${idx},this.value,this)" />`;
  };

  const renderDetailRow = (r) => {
    const rowSum = dv.d.vals[r.key].reduce((a, b) => a + (Number(b) || 0), 0);
    const isCardKey = bmCardKeys.has(r.key);
    return `<tr class="sub-detail-row">
                <td class="left">↳ ${r.label}</td>
                ${dv.visibleStaffIndices.map(idx => {
        if (isCardKey) {
          const cnt = dayCardItems.filter(it => it.key === r.key && it.staffIdx === idx).length;
          const badge = cnt > 0
            ? `<button type="button" class="btn-detail-badge" data-act-click="openCardDetailModal(${dv.dayNum},'${r.key}',${idx})" title="Xem chi tiết ${cnt} khoản & gán sang nhân viên khác">${cnt} khoản</button>`
            : "";
          return `<td><div class="cell-with-detail">${buildCalcInputHtml(r.key, idx)}${badge}</div></td>`;
        }
        return `<td>${buildCalcInputHtml(r.key, idx)}</td>`;
      }).join("")}
                <td class="row-total">${fmt(rowSum)}</td>
              </tr>`;
  };

  const renderOutsideRow = (r) => {
    const rowSum = dv.d.vals[r.key].reduce((a, b) => a + (Number(b) || 0), 0);
    let labelCellHtml = `<strong>${r.label}</strong>`;
    let totalCellCls = "row-total";
    if (r.key === "ck_dv" && dv.isStaffRole) {
      const realRep = dv.realM.days[dv.dayNum] && dv.realM.days[dv.dayNum].ckDvReport;
      const cnt = realRep && Array.isArray(realRep.items) ? realRep.items.length : 0;
      labelCellHtml = `<div class="ckdv-label-wrap">
                  <strong>${r.label}</strong>
                  ${realRep
          ? `<button type="button" class="ckdv-ro-badge is-ok" data-act-click="openCkDvDetailModal(${dv.dayNum})" title="Báo cáo CK DV đã có sẵn (${cnt} GD${realRep.uploadedAt ? ", nạp lúc " + new Date(realRep.uploadedAt).toLocaleTimeString("vi-VN", { timeZone: "Asia/Ho_Chi_Minh", hour: "2-digit", minute: "2-digit" }) : ""}) — không cần nạp lại, bấm để tích chọn khoản của bạn">☑ Chọn CK của bạn (${(Array.isArray(dv.realM.days[dv.dayNum].ckClaims?.[dv.staffViewSlot]) ? dv.realM.days[dv.dayNum].ckClaims[dv.staffViewSlot].length : 0)}/${cnt})</button>`
          : `<button type="button" class="ckdv-ro-badge is-empty" ${dv.toolbarDisAttr} data-act-click="openUploadModal(${dv.dayNum},'ck_dv')" title="Nạp file sao kê CK DV rồi tích chọn khoản của bạn">⬆ Nạp file CK DV</button>`}
                </div>`;
    }
    if (r.key === "ck_dv" && !dv.isStaffRole) {
      const mgrCk = renderManagerCkDvLabelHtml(dv, r.label, rowSum);
      labelCellHtml = mgrCk.labelCellHtml;
      totalCellCls = mgrCk.totalCellCls;
    }
    return `<tr>
                <td class="left">${labelCellHtml}</td>
                ${dv.visibleStaffIndices.map(idx => {
      if (r.key === "ck_dv" && !dv.isStaffRole) {
        const cnt = Array.isArray(dv.d.ckClaims?.[idx]) ? dv.d.ckClaims[idx].length : 0;
        const badge = cnt > 0
          ? `<button type="button" class="btn-detail-badge" data-act-click="openCkDvDetailModal(${dv.dayNum},'${escXml(getDayStaffName(dv.m, dv.dayNum, idx))}')" title="Xem ${cnt} khoản CK DV của ${escXml(getDayStaffName(dv.m, dv.dayNum, idx))} &amp; chuyển/gỡ">${cnt} khoản</button>`
          : "";
        return `<td><div class="cell-with-detail">${buildCalcInputHtml(r.key, idx)}${badge}</div></td>`;
      }
      return `<td>${buildCalcInputHtml(r.key, idx)}</td>`;
    }).join("")}
                <td class="${totalCellCls}">${fmt(rowSum)}</td>
              </tr>`;
  };

  // chỉ hiện các khoản phụ có số (≠ 0); các khoản = 0 gom vào 1 nút "+ Khoản khác"
  // các khoản hay dùng luôn hiện ra ngoài, không gom vào "Khoản khác"
  // Giảm trừ tiền dịch vụ & Thu khác dịch vụ gom vào "Khoản khác" (chỉ hiện khi NV có số)
  // V19.1: Trả góp tài chính / Thu khác ERP / Giảm trừ ERP luôn hiện ở màn Nhân viên; màn Quản lý chỉ hiện khi có NV phát sinh số.
  const ALWAYS_SHOW_OTHER_KEYS = dv.isStaffRole ? ["tragop_taichinh", "thukhac_erp", "giamtru_erp", "ck_dv"] : ["ck_dv"];
  const isOtherRowActive = (r) => ALWAYS_SHOW_OTHER_KEYS.includes(r.key) || dv.visibleStaffIndices.some(idx => (Number(dv.d.vals[r.key][idx]) || 0) !== 0)
    || (r.key === "ck_dv" && !!(dv.realM.days[dv.dayNum] && dv.realM.days[dv.dayNum].ckDvReport));
  const renderOtherRowsBlock = (rows, grp, alwaysKeys) => {
    const shown = showAllOtherRows ? rows : rows.filter(r => (alwaysKeys && alwaysKeys.has(r.key)) || isOtherRowActive(r));
    const hiddenRows = rows.filter(r => !shown.includes(r));
    let html = shown.map(renderOutsideRow).join("");
    if (hiddenRows.length || showAllOtherRows) {
      const names = hiddenRows.map(r => String(r.label).replace(/<[^>]*>/g, "")).join(", ");
      html += `<tr class="row-other-toggle no-print"><td colspan="${secColSpan}">
                  <button type="button" class="btn-other-rows" data-act-click="toggleAllOtherRows()" title="${escXml(names)}">${showAllOtherRows ? "− Thu gọn các khoản = 0" : `＋ Khoản khác (${hiddenRows.length}): <span>${escXml(names)}</span>`}</button>
                </td></tr>`;
    }
    return html;
  };
  const erpSum = dv.d.vals.erp.reduce((a, b) => a + (Number(b) || 0), 0);
  const dv098Sum = dv.d.vals.dv098.reduce((a, b) => a + (Number(b) || 0), 0);
  const isBmRowActive = (r) => {
    const hasNonZero = (dv.d.vals[r.key] || []).some(v => (Number(v) || 0) !== 0);
    const hasItems = dayCardItems.some(it => it.key === r.key);
    return hasNonZero || hasItems;
  };
  const activeBmRows = bmDetailRows.filter(isBmRowActive);
  const bmVisibleDetailRows = (showZeroPaymentRows || activeBmRows.length === 0) ? bmDetailRows : activeBmRows;
  const hiddenBmZeroCount = bmDetailRows.length - bmVisibleDetailRows.length;
  const bmCountBadge = activeBmRows.length > 0
    ? `${activeBmRows.length}/${bmDetailRows.length} phát sinh`
    : `${bmDetailRows.length}`;
  const bmZeroToggleHtml = hiddenBmZeroCount > 0
    ? `<button type="button" class="btn-toggle-group" style="margin-left:4px; color:#1d4ed8; border-color:#93c5fd;" data-act-click="@stop toggleZeroPaymentRows()" title="Hiện thêm các hình thức thanh toán thẻ chưa phát sinh để nhập tay">👁️ +${hiddenBmZeroCount} trống</button>`
    : (showZeroPaymentRows && activeBmRows.length > 0 && activeBmRows.length < bmDetailRows.length
        ? `<button type="button" class="btn-toggle-group" style="margin-left:4px; color:#475569;" data-act-click="@stop toggleZeroPaymentRows()" title="Ẩn các hình thức thanh toán thẻ chưa phát sinh trong ngày">🙈 Ẩn mục = 0</button>`
        : "");

  // Dữ liệu đã tính sẵn cho các phần HTML bên dưới (chỉ đọc).
  const tv = {
    bmCountBadge, bmOtherNetByStaff, bmOtherSum, bmOutsideRows, bmVisibleDetailRows,
    bmZeroToggleHtml, buildCalcInputHtml, cardPendAdj, cardPendCount, dv, dv098Sum, erpSum,
    renderDetailRow, renderOtherRowsBlock, renderOutsideRow, repBadge, secColSpan
  };
  return renderDayStaffTableRowsHtml(tv);
}

// Màn hình ngày — các dòng BM / DV / khoản khác trong thân Bảng chốt tiền NV.
export function renderDayStaffTableRowsHtml(tv) {
  return `
              <tr class="row-sec-bm"><td colspan="${tv.secColSpan}"><span class="sec-sticky-lbl">📱 Bán máy (ERP)</span></td></tr>
              <tr class="row-main-bm">
                <td class="left"><strong>ERP (Doanh số bán máy)</strong>${tv.repBadge}</td>
                ${tv.dv.visibleStaffIndices.map(idx => `<td>${tv.buildCalcInputHtml("erp", idx)}</td>`).join("")}
                <td class="row-total">${fmt(tv.erpSum)}</td>
              </tr>
              <tr class="row-group-summary" data-act-click="togglePaymentGroup('bm')" title="Bấm để xem/ẩn chi tiết 12 hình thức thanh toán thẻ">
                <td class="left">
                  <div class="grp-hdr-stack">
                    <span>Tổng thanh toán thẻ (BM)</span>
                    <div class="grp-hdr-btns">
                      ${renderCardPickGroupBtnHtml(tv)}
                      <button type="button" class="btn-toggle-group" data-act-click="@stop togglePaymentGroup('bm')">
                        ${expandPaymentGroups.bm ? `▼ Thu gọn (${tv.bmCountBadge})` : `▶ Chi tiết (${tv.bmCountBadge})`}
                      </button>
                      ${expandPaymentGroups.bm ? tv.bmZeroToggleHtml : ""}
                    </div>
                  </div>
                </td>
                ${tv.dv.visibleStaffIndices.map(idx => `<td>${fmt(-tv.bmOtherNetByStaff[idx])}</td>`).join("")}
                <td>${fmt(-tv.bmOtherSum)}</td>
              </tr>
              ${expandPaymentGroups.bm ? tv.bmVisibleDetailRows.map(tv.renderDetailRow).join("") : ""}
              ${tv.cardPendAdj.some((v, i) => v !== 0 && tv.dv.visibleStaffIndices.includes(i)) ? (() => {
                const cardPendVisSum = tv.dv.visibleStaffIndices.reduce((s, idx) => s + (tv.cardPendAdj[idx] || 0), 0);
                return `<tr class="row-card-pending">
                <td class="left">⏳ Thẻ lên hộ — tính tạm<br><small>(chờ Quản lý duyệt)</small></td>
                ${tv.dv.visibleStaffIndices.map(idx => `<td>${tv.cardPendAdj[idx] ? (tv.cardPendAdj[idx] > 0 ? "+" : "−") + fmt(Math.abs(tv.cardPendAdj[idx])) : ""}</td>`).join("")}
                <td>${cardPendVisSum ? (cardPendVisSum > 0 ? "+" : "−") + fmt(Math.abs(cardPendVisSum)) : "0"}</td>
              </tr>`;
              })() : ""}
              ${tv.renderOtherRowsBlock(tv.bmOutsideRows, "bm")}
              <tr class="row-highlight row-cash-bm">
                <td class="left">Tiền mặt bán máy (ERP)</td>
                ${tv.dv.visibleStaffIndices.map(idx => `<td>${fmt(tv.dv.c.bmCash[idx])}</td>`).join("")}
                <td>${fmt(tv.dv.c.tongBM)}</td>
              </tr>

              <tr class="row-sec-dv">${tv.dv.isStaffRole ? `<td colspan="${tv.secColSpan}"><span class="sec-sticky-lbl">📡 Dịch vụ (DV 098)</span></td>` : `<td colspan="${tv.secColSpan - 1}"><span class="sec-sticky-lbl">📡 Dịch vụ (DV 098)</span></td><td class="sec-hd098-cell">${renderHd098Btn(tv.dv.dayNum)}</td>`}</tr>
              <tr class="row-main-dv">
                <td class="left">${(() => {
                  const ccqList = Array.isArray(tv.dv.d.bccsCcqItems) ? tv.dv.d.bccsCcqItems : [];
                  if (!ccqList.length) return `<strong>DV 098</strong>${tv.repBadge}`;
                  const pendItems = ccqList.filter(it => it && it.status === "pending");
                  const appItems = ccqList.filter(it => it && it.status === "applied" && it.assignedStaffIdx >= 0);
                  const sumAmt = (arr) => arr.reduce((s, it) => s + (Number(it.amount) || 0), 0);
                  let cls = "is-skipped", chkMark = "", labelTxt = "", tipTxt = "";
                  if (pendItems.length > 0) {
                    cls = "is-pending";
                    chkMark = "";
                    labelTxt = `CCQ không cấp SIM: +${fmt(sumAmt(pendItems))}đ (Chọn NV)`;
                    tipTxt = `Phát hiện ${pendItems.length} khoản "Chuyển chủ quyền không cấp SIM" trong báo cáo BCCS2 chưa chọn nhân viên — Bấm hộp kiểm để chọn nhân viên cộng vào DV 098!`;
                  } else if (appItems.length > 0) {
                    cls = "is-applied";
                    chkMark = "✓";
                    const names = Array.from(new Set(appItems.map(it => getDayStaffName(tv.dv.m, tv.dv.dayNum, it.assignedStaffIdx)))).join(", ");
                    labelTxt = `CCQ: +${fmt(sumAmt(appItems))}đ (${names})`;
                    tipTxt = `Đã cộng ${appItems.length} khoản "Chuyển chủ quyền không cấp SIM" vào DV 098 (${names}). Bấm để xem lại, đổi nhân viên hoặc bỏ chọn.`;
                  } else {
                    cls = "is-skipped";
                    chkMark = "";
                    labelTxt = `CCQ: ${fmt(sumAmt(ccqList))}đ (Bỏ qua)`;
                    tipTxt = `Phát hiện ${ccqList.length} khoản "Chuyển chủ quyền không cấp SIM" (đang bỏ qua, chưa cộng vào DV 098). Bấm để mở lại hộp kiểm chọn nhân viên.`;
                  }
                  return `<div class="ckdv-label-wrap dv098-label-wrap">
                    <span><strong>DV 098</strong>${tv.repBadge}</span>
                    <button type="button" class="ccq-dv-badge ${cls}" data-act-click="openBccsCcqModal(${tv.dv.dayNum})" title="${escXml(tipTxt)}"><span class="ccq-chk-box">${chkMark}</span><span>${escXml(labelTxt)}</span></button>
                  </div>`;
                })()}</td>
                ${tv.dv.visibleStaffIndices.map(idx => `<td>${tv.buildCalcInputHtml("dv098", idx)}</td>`).join("")}
                <td class="row-total">${fmt(tv.dv098Sum)}</td>
              </tr>
              ${/* các mục DV hiện đúng thứ tự DV_ROWS; NV thấy đủ mọi khoản.
                   QL chỉ luôn thấy Bank (+ CK DV); Chuyển mạng giữ số, Sim đã thanh toán, Giảm trừ / Thu khác DV
                   gom vào "Khoản khác", dòng nào NV có số thì tự hiện ra */
                tv.dv.isStaffRole
                  ? DV_ROWS.filter(r => r.key !== "dv098").map(tv.renderOutsideRow).join("")
                  : tv.renderOtherRowsBlock(DV_ROWS.filter(r => r.key !== "dv098"), "dv", DV_MANAGER_ALWAYS_SHOW_KEYS)}
              <tr class="row-highlight row-cash-dv">
                <td class="left">Tiền mặt dịch vụ (DV 098)</td>
                ${tv.dv.visibleStaffIndices.map(idx => `<td>${fmt(tv.dv.c.dvCash[idx])}</td>`).join("")}
                <td>${fmt(tv.dv.c.tongDV)}</td>
              </tr>
            `;
}

// Màn hình ngày — lưới bảng kê tiền nộp từng NV (mệnh giá).
export function renderDayDepositGridHtml(dv) {
  return `    <!-- LƯỚI BẢNG KÊ TIỀN NỘP NHÂN VIÊN (QUẢN LÝ XEM ĐỦ — NHÂN VIÊN CHỈ XEM & NHẬP CỦA CHÍNH MÌNH) -->
    ${(() => {
      const myStaffIdx = dv.isStaffRole ? getActiveStaffSelfEditIdx(getMonthKey(), dv.dayNum) : -1;
      const sec2StaffIndices = dv.isStaffRole
        ? (myStaffIdx >= 0 ? [myStaffIdx] : [])
        : dv.visibleStaffIndices;
      const sec2Title = dv.isStaffRole
        ? (myStaffIdx >= 0
            ? `II. Bảng kê tiền nộp của bạn — ${escXml(getDayStaffName(dv.m, dv.dayNum, myStaffIdx))} (nhập số tờ)`
            : `II. Bảng kê tiền nộp cá nhân (chưa nhập mã NV)`)
        : `II. Bảng kê tiền nộp của ${dv.visibleStaffIndices.length} nhân viên (nhập số tờ)`;
      const singleCls = sec2StaffIndices.length === 1 ? " is-single-staff" : "";
      const STAFF_THEMES = [
        { accent: "#be123c", bg: "#fff1f2", border: "#fecdd3", text: "#881337" },
        { accent: "#1d4ed8", bg: "#eff6ff", border: "#bfdbfe", text: "#1e3a8a" },
        { accent: "#047857", bg: "#ecfdf5", border: "#a7f3d0", text: "#064e3b" },
        { accent: "#b45309", bg: "#fffbeb", border: "#fde68a", text: "#78350f" },
        { accent: "#6d28d9", bg: "#f5f3ff", border: "#ddd6fe", text: "#4c1d95" },
        { accent: "#0f766e", bg: "#f0fdfa", border: "#99f6e4", text: "#134e4a" },
        { accent: "#4338ca", bg: "#eef2ff", border: "#c7d2fe", text: "#312e81" },
        { accent: "#a21caf", bg: "#fdf4ff", border: "#f5d0fe", text: "#701a75" },
        { accent: "#334155", bg: "#f1f5f9", border: "#cbd5e1", text: "#0f172a" }
      ];
      const cardsHtml = sec2StaffIndices.length === 0
        ? `<div class="staff-verify-empty-box">
             <div style="margin-bottom:8px;">🔐 Vui lòng nhập đúng <strong>Mã nhân viên ERP</strong> của bạn để hiển thị Bảng kê tiền nộp cá nhân.</div>
             <button type="button" class="btn-blue btn-sm" data-act-click="openStaffErpUnlockModal(true)">🔑 Nhập Mã nhân viên</button>
           </div>`
        : sec2StaffIndices.map(sIdx => {
            const st = getEffectiveStaffForDay(dv.m, dv.dayNum, sIdx);
            const th = STAFF_THEMES[sIdx % STAFF_THEMES.length];
            const fullName = getStaffFullDisplayName(st, sIdx);
            const showFullSub = fullName && normalizeStr(fullName) !== normalizeStr(st.name);
            const subParts = [];
            if (st.isDayTemp) subParts.push("NV tạm Ngày " + dv.dayNum + "/" + currentMonth);
            if (showFullSub) subParts.push(fullName);
            if (st.erpCode && !dv.isStaffRole) subParts.push("Mã: " + st.erpCode);
            const diffVal = dv.c.staffDiff[sIdx];
            const diffCls = getDiffClass(diffVal);
            const diffLabel = diffVal === 0
              ? '✓ Khớp 0đ'
              : (diffVal > 0 ? ('✓ Thừa: ' + fmtSigned(diffVal) + 'đ') : ('⚠ Thiếu: ' + fmtSigned(diffVal) + 'đ'));
            const cfSlot = (dv.d && Array.isArray(dv.d.staffConfirms)) ? dv.d.staffConfirms[sIdx] : null;
            const chotR = Math.round(Number(dv.c.staffChot[sIdx]) || 0);
            const nopR = Math.round(Number(dv.c.staffNop[sIdx]) || 0);
            const hasRealDiff = Math.round(Number(diffVal) || 0) !== 0 && (chotR !== 0 || nopR !== 0);
            const isDiffAppr = hasRealDiff && typeof isStaffDiffApproved === "function"
              ? isStaffDiffApproved({ cf: cfSlot, chot: chotR, nop: nopR })
              : false;
            const sec2ReadOnly = dv.isLocked || dv.staffReadOnly;
            const sec2DisAttr = sec2ReadOnly ? "disabled" : "";
            return `
            <div class="staff-denom-card" data-chot="${Math.round(dv.c.staffChot[sIdx])}" style="border-top: 4px solid ${th.accent}; border-color: ${th.border};">
              <div class="staff-card-banner" style="background: ${th.bg}; border-bottom-color: ${th.border};">
                <div class="staff-id-left">
                  <span class="staff-num-pill" style="background: ${th.accent};">#${sIdx + 1}</span>
                  <div class="staff-name-stack">
                    <span class="staff-main-name" style="color: ${th.text};" title="${escXml(fullName)}">${escXml(st.name)}</span>
                    ${subParts.length ? `<span class="staff-sub-meta" title="${escXml(subParts.join(' • '))}">${escXml(subParts.join(" • "))}</span>` : ""}
                    <span class="staff-due">Phải nộp: <b>${fmt(dv.c.staffChot[sIdx])} đ</b></span>
                  </div>
                </div>
                <div class="staff-amt-right">
                  <div style="display:flex; align-items:center; gap:5px;">
                    <span class="staff-total-pill ${diffCls}">${fmt(dv.c.staffNop[sIdx])} đ</span>
                    ${!sec2ReadOnly && dv.c.staffNop[sIdx] > 0 ? `<button type="button" class="btn-clear-denom" data-act-click="clearStaffDenoms(${dv.dayNum},${sIdx})" title="Xóa trắng toàn bộ số tờ đã nhập của ${escXml(st.name)}">✕</button>` : ""}
                  </div>
                  <div style="display:flex; align-items:center; gap:5px; flex-wrap:wrap; justify-content:flex-end;">
                    <span class="staff-diff-tag ${diffCls}">${diffLabel}</span>
                    ${!dv.isStaffRole && hasRealDiff ? (isDiffAppr
                      ? `<span class="fs-min12" style="color:#15803d; font-weight:700; background:#dcfce7; border:1px solid #86efac; padding:2px 7px; border-radius:999px;" title="Quản lý đã duyệt khoản chênh lệch này">✓ Đã duyệt</span>`
                      : (!dv.isLocked ? `<button type="button" class="btn-green btn-sm fs-min12" style="padding:2px 8px; min-height:24px;" data-act-click="mgrTodoApproveDiff(${dv.dayNum},${sIdx},true)" title="Duyệt khoản chênh lệch tiền mặt của ${escXml(st.name)}">✓ Duyệt lệch</button>` : "")) : ""}
                    <button type="button" class="btn-print-staff-slip" data-act-click="openStaffSlipModal(${dv.dayNum},${sIdx})" title="Xem trước &amp; In phiếu chốt tiền ca của ${escXml(fullName)} (gồm các mục phát sinh, tiền mặt bàn giao &amp; mệnh giá)">🖨 In phiếu</button>
                  </div>
                </div>
              </div>
              <table>
                <colgroup>
                  <col style="width:34%;" />
                  <col style="width:24%;" />
                  <col style="width:42%;" />
                </colgroup>
                <thead><tr><th>Mệnh giá</th><th>Số tờ</th><th>Thành tiền</th></tr></thead>
                <tbody>
                  ${DENOMS.map((den, k) => {
                    const cnt = clampDenomQty(dv.d.staffDenoms[sIdx][k]);
                    return `
                    <tr class="${cnt > 0 ? 'denom-has-val' : ''}">
                      <td>${fmt(den)}</td>
                      <td><input type="text" inputmode="numeric" pattern="[0-9]*" autocomplete="off" draggable="false" data-qty="1" class="qty-input" data-fid="sd-${dv.dayNum}-${sIdx}-${k}" data-denom="${den}" placeholder="0" ${sec2DisAttr} value="${cnt}" data-act-input="previewDenomRow(this)" data-act-change="updStaffDenom(${dv.dayNum},${sIdx},${k},this.value)" /></td>
                      <td class="denom-sub-cell">${fmt(den * cnt)}</td>
                    </tr>`;
                  }).join("")}
                </tbody>
              </table>
              ${(() => {
                // bỏ ô ghi chú tự do của NV — thừa/thiếu tiền đã giải trình ở bước xác nhận chốt tiền.
                // Ghi chú đã lưu (bản cũ / lý do lệch) vẫn hiện để đọc.
                const cfN = Array.isArray(dv.d.staffConfirms) ? dv.d.staffConfirms[sIdx] : null;
                const stParts = splitStaffNoteParts(Array.isArray(dv.d.staffNotes) ? dv.d.staffNotes[sIdx] : "", cfN);
                if (!stParts.length) return "";
                return `
                  <div class="staff-card-note-box">
                    <div style="font-size:12px; color:#92400e; white-space:pre-wrap;">📝 ${escXml(stParts.join("; "))}</div>
                  </div>
                `;
              })()}
            </div>
            `;
          }).join("");
      return `
      <div class="card no-print${!dv.isStaffRole && isSecCollapsed("sec2") ? " is-collapsed" : ""}" id="sec2-card">
        <div class="card-title">
          <span>${sec2Title}${!dv.isStaffRole ? `<span class="collapse-sum"> — đã đếm ${fmt(dv.c.tongNopNV)} đ</span>` : ""}</span>
          <div class="card-title-actions">
            
            ${!dv.isStaffRole ? secCollapseBtnHtml("sec2") : ""}
          </div>
        </div>
        <div class="staff-grid${singleCls}">${cardsHtml}</div>
      </div>`;
    })()}
    ${dv.isStaffRole ? dv.kpiStripHtml.replace('class="day-kpi-strip no-print"', 'class="day-kpi-strip no-print is-compact staff-kpi-under"') : ''}
    ${dv.isStaffRole ? '</div>' : ''}

`;
}

// Màn hình ngày — phần cuối chỉ Quản lý thấy: công nợ, tiền nộp trong ngày, ghi chú, chia mệnh giá & in giấy nộp MB.
export function renderDayManagerBottomHtml(dv) {
  return `    <!-- CÔNG NỢ CUỐI NGÀY & TIỀN NỘP TRONG NGÀY & GHI CHÚ (ẨN VỚI TÀI KHOẢN NHÂN VIÊN QUẦY) -->
    ${dv.isStaffRole ? "" : `
    <div class="sec45-grid">
    <div class="sec45-left no-print">
      <div class="card${isSecCollapsed("sec3") ? " is-collapsed" : ""}" id="sec3-card">
        <div class="card-title"><span>III. Bảng kê chốt tiền tổng<span class="collapse-sum"> — ${fmt(dv.c.tongNopNV)} đ • lệch ${fmtSigned(dv.c.tongDiffNV)}</span></span>${secCollapseBtnHtml("sec3")}</div>
        <table>
          <colgroup>
            <col style="width:36%;" />
            <col style="width:26%;" />
            <col style="width:38%;" />
          </colgroup>
          <thead><tr><th>Mệnh giá</th><th>Tổng tờ</th><th>Thành tiền</th></tr></thead>
          <tbody>
            ${DENOMS.map((den, k) => `
              <tr><td>${fmt(den)} đ</td><td class="center"><strong>${dv.c.totalDenoms[k]}</strong></td><td>${fmt(den * dv.c.totalDenoms[k])}</td></tr>
            `).join("")}
            <tr class="row-total">
              <td colspan="2">Tổng tiền mặt đếm được</td>
              <td>${fmt(dv.c.tongNopNV)}</td>
            </tr>
            <tr class="${getDiffClass(dv.c.tongDiffNV)}">
              <td colspan="2">Chênh lệch tổng</td>
              <td>${fmtSigned(dv.c.tongDiffNV)}</td>
            </tr>
          </tbody>
        </table>
      </div>

      <div class="card" id="sec4-card">
        <div class="card-title">
          <span>IV. Công nợ cuối ngày, tiền nộp trong ngày &amp; ghi chú</span>
        </div>
        ${(() => {
          const renderDebtCell = (fieldKey, val, isManual, autoVal) => {
            const fid = `debt-${dv.dayNum}-${fieldKey}`;
            const roAttr = (!dv.isLocked && !dv.isStaffRole && !isManual) ? "readonly" : "";
            const cls = `debt-edit-input calc-input${isManual ? " is-manual" : ""}`;
            const tip = dv.isStaffRole
              ? "🛡️ Chế độ Nhân viên quầy: Chỉ xem công nợ (Quản lý mới được chỉnh sửa)"
              : (isManual
                  ? `Số đã chỉnh sửa tay (Tự động tính: ${fmt(autoVal)} đ) — Bấm nút ↺ để trả về tự động`
                  : `Dữ liệu lấy tự động (${fmt(autoVal)} đ) — Bấm vào ô để chỉnh sửa nếu cần`);
            const resetBtn = (!dv.isLocked && !dv.isStaffRole && isManual)
              ? `<button type="button" class="btn-debt-reset" data-act-click="resetDebtOverride(${dv.dayNum},'${fieldKey}')" title="Trả ô này về dữ liệu tự động (${fmt(autoVal)} đ)">↺</button>`
              : "";
            return `<td><div class="debt-edit-wrap">
              <input type="text" inputmode="decimal" data-calc="1" data-debt-auto="${isManual ? "0" : "1"}" data-raw="${Math.round(Number(val)||0)}" draggable="false" data-fid="${fid}" class="${cls}" ${dv.mgrDisAttr} ${roAttr} value="${fmt(val)}" title="${escXml(tip)}" data-act-click="requestEditAutoDebt(${dv.dayNum},'${fieldKey}',this)" data-act-change="updDebtOverride(${dv.dayNum},'${fieldKey}',this.value,this)" />
              ${resetBtn}
            </div></td>`;
          };
          return `
        <table class="debt-summary-table">
          <thead><tr><th class="left">Hạng mục</th><th>Trong ngày</th><th>N-1</th><th>N-2</th><th>Tổng công nợ</th></tr></thead>
          <tbody>
            <tr>
              <td class="left"><strong>ERP (Bán máy)</strong></td>
              <td>${fmt(dv.c.tongBM)}</td>
              ${renderDebtCell("n1_erp", dv.c.n1_erp, dv.c.debtManual.n1_erp, dv.c.autoDebt.n1_erp)}
              ${renderDebtCell("n2_erp", dv.c.n2_erp, dv.c.debtManual.n2_erp, dv.c.autoDebt.n2_erp)}
              <td class="row-total">${fmt(dv.c.totalDebtERP)}${dv.c.nopDayERP ? `<div class="debt-nopday-sub">đã trừ nộp ${fmt(dv.c.nopDayERP)}</div>` : ""}</td>
            </tr>
            <tr>
              <td class="left"><strong>DV 098</strong></td>
              <td>${fmt(dv.c.tongDV)}</td>
              ${renderDebtCell("n1_dv", dv.c.n1_dv, dv.c.debtManual.n1_dv, dv.c.autoDebt.n1_dv)}
              ${renderDebtCell("n2_dv", dv.c.n2_dv, dv.c.debtManual.n2_dv, dv.c.autoDebt.n2_dv)}
              <td class="row-total">${fmt(dv.c.totalDebtDV)}${dv.c.nopDayDV ? `<div class="debt-nopday-sub">đã trừ nộp ${fmt(dv.c.nopDayDV)}</div>` : ""}</td>
            </tr>
          </tbody>
        </table>`;
        })()}
        ${renderDebtMergeBar(dv.dayNum, dv.c, dv.d, dv.mgrDisAttr, dv.isStaffRole)}

        <div class="debt-nop-grid">
          <div>
            <label>Tiền nộp trong ngày ERP:</label>
            <input type="text" inputmode="decimal" data-calc="1" data-raw="${Math.round(Number(dv.d.nopDay_ERP)||0)}" draggable="false" data-fid="meta-${dv.dayNum}-nopDay_ERP" placeholder="0" ${dv.mgrDisAttr} class="yellow-input calc-input" value="${fmt(dv.d.nopDay_ERP || 0)}" data-act-change="updDayMeta(${dv.dayNum},'nopDay_ERP',this.value,this)" />
          </div>
          <div>
            <label>Tiền nộp trong ngày 098:</label>
            <input type="text" inputmode="decimal" data-calc="1" data-raw="${Math.round(Number(dv.d.nopDay_DV)||0)}" draggable="false" data-fid="meta-${dv.dayNum}-nopDay_DV" placeholder="0" ${dv.mgrDisAttr} class="yellow-input calc-input" value="${fmt(dv.d.nopDay_DV || 0)}" data-act-change="updDayMeta(${dv.dayNum},'nopDay_DV',this.value,this)" />
          </div>
        </div>
        <p class="debt-nopday-hint">💡 Hôm nào đi nộp tiền 2 lần: nhập số tiền <strong>đã nộp trước</strong> trong ngày vào 2 ô trên (ERP và 098). App trừ số này vào <strong>Tổng công nợ</strong> của ngày đó. Ngày nộp 1 lần thì để trống.</p>

        ${dv.c.meta.isSat ? `
          <div style="margin-top:8px; padding:8px; background:var(--warn-bg); border-radius:6px;">
            <label style="font-weight:700;">Sáng Thứ 7 có nộp tiền không?</label>
            <select ${dv.mgrDisAttr} class="yellow-input" style="margin-top:4px;" data-act-change="updDayMeta(${dv.dayNum},'satSubmit',this.value)">
              <option value="" ${dv.d.satSubmit===""?"selected":""}>Theo mặc định (${escXml(dv.m.defaultSatSubmit)})</option>
              <option value="Có" ${dv.d.satSubmit==="Có"?"selected":""}>Có nộp (không dồn N-2)</option>
              <option value="Không" ${dv.d.satSubmit==="Không"?"selected":""}>Không nộp (dồn nợ sang CN)</option>
            </select>
          </div>
        ` : ""}

        ${(() => {
          const STAFF_TAG_COLORS = ["#be123c","#1d4ed8","#047857","#b45309","#6d28d9","#0f766e","#4338ca","#a21caf","#334155"];
          const stNotesList = [];
          const arrSN = Array.isArray(dv.d.staffNotes) ? dv.d.staffNotes : [];
          for (let s = 0; s < 9; s++) {
            const txt = String(arrSN[s] || "").trim();
            if (txt) {
              stNotesList.push({ sIdx: s, name: getDayStaffName(dv.m, dv.dayNum, s), text: txt, color: STAFF_TAG_COLORS[s % STAFF_TAG_COLORS.length] });
            }
          }
          return `
            <div class="mgr-staff-notes-panel">
              <div class="mgr-staff-notes-head">
                <span>📋 Tổng hợp ghi chú của nhân viên trong ca (${stNotesList.length})</span>
                ${stNotesList.length > 0 && !dv.isLocked ? `<button type="button" class="btn-white btn-sm" style="border:1px solid #7dd3fc; color:#0369a1;" data-act-click="appendStaffNotesToManagerNote(${dv.dayNum})" title="Gộp nhanh toàn bộ ghi chú của nhân viên vào khung Ghi chú cuối ca của Quản lý">⬇ Chép vào ghi chú ca</button>` : ""}
              </div>
              ${stNotesList.length === 0
                ? `<div style="font-size:11.5px; color:#475569; font-style:italic;">Chưa có nhân viên nào ghi chú riêng trong ca này.</div>`
                : stNotesList.map(item => `
                    <div class="mgr-staff-note-row">
                      <span class="mgr-staff-note-tag" style="background:${item.color};">${escXml(item.name)}</span>
                      <span style="flex:1; color:#0f172a; white-space:pre-wrap;">${escXml(item.text)}</span>
                      ${!dv.isLocked ? `<button type="button" class="btn-white btn-sm" style="border:1px solid #fecaca; color:#b91c1c; padding:2px 8px; min-height:28px; font-size:12px; flex-shrink:0;" data-act-click="updStaffNote(${dv.dayNum},${item.sIdx},'')" title="Xóa ghi chú của ${escXml(item.name)} (hỗ trợ Ctrl+Z hoàn tác)">✕ Xóa</button>` : ""}
                    </div>
                  `).join("")}
            </div>
          `;
        })()}

        <div style="margin-top:10px;">
          <label style="font-weight:600;">Ghi chú cuối ca của Quản lý:</label>
          <textarea class="note-textarea" rows="4" aria-label="Ghi chú ngày (lý do chênh lệch, bàn giao ca)" data-fid="meta-${dv.dayNum}-note" ${dv.disAttr} placeholder="Nhập lý do chênh lệch, bàn giao ca hoặc ghi chú nhiều dòng..." data-act-change="updDayMeta(${dv.dayNum},'note',this.value)">${escXml(typeof dv.d.note === "string" ? dv.d.note : "")}</textarea>
        </div>
      </div>
    </div>

    <!-- V. CHIA MỆNH GIÁ & IN GIẤY NỘP TIỀN NGÂN HÀNG MB (A5 DỌC — 2 PHIẾU CẠNH NHAU, 2 TRANG CHO 2 PHIẾU) -->
    <div class="card print-a5-portrait" id="print-zone">
      <div class="card-title no-print">
        <span>V. Chia mệnh giá &amp; in giấy nộp tiền ngân hàng MB</span>
        <div style="display:flex; gap:6px; flex-wrap:wrap;">
          <button class="btn-blue btn-sm admin-only-ui" ${dv.mgrDisAttr} data-act-click="autoFillRemainingToDV(${dv.dayNum})" title="Tự động điền toàn bộ số tờ còn lại vào phiếu Dịch vụ">⇄ Bù phần còn lại → DV</button>
          <button class="btn-white btn-sm admin-only-ui" ${dv.mgrDisAttr} style="border:1px solid var(--border);" data-act-click="resetSplit(${dv.dayNum})">Đặt lại mặc định</button>
          <button class="btn-dark btn-sm" data-act-click="printSlips()">🖨 In giấy nộp tiền</button>
        </div>
      </div>

      ${renderDebtMergeSlipNote(dv.dayNum, dv.c)}
      ${dv.c.depositedBeforeAmt > 0 ? `<div class="no-print debt-nopday-slip-note">💡 Hôm nay đã nộp trước <strong>${fmt(dv.c.depositedBeforeAmt)}đ</strong> (ô Tiền nộp trong ngày ở Mục IV). Giấy nộp dưới đây chỉ in <strong>phần còn lại</strong>; app đã tách sẵn các tờ đã nộp trước ra khỏi tổng tờ: ${escXml(DENOMS.map((den, k) => dv.c.depositedDenoms[k] ? `${fmt(den)}đ × ${dv.c.depositedDenoms[k]}` : "").filter(Boolean).join(", ") || "—")}.</div>` : ""}
      ${(!dv.isStaffRole && typeof renderBankDepositDayBadgeCore === "function") ? renderBankDepositDayBadgeCore(dv.dayNum) : ""}
      ${renderDepositorSelectorBar()}

      <div class="grid-2">
        ${renderMBDepositSlip({
          kind: "bm",
          dateStr: getDebtMergeSlipDateStr(dv.c),
          splitArr: dv.c.splitBM,
          sumAmount: dv.c.sumSplitBM,
          targetAmount: dv.c.splitTargetBM,
          diffAmount: dv.c.diffSplitBM,
          remDenoms: dv.c.remDenoms,
          isMerge: false,
          dayNum: dv.dayNum,
          disAttr: dv.mgrDisAttr
        })}
        ${renderMBDepositSlip({
          kind: "dv",
          dateStr: getDebtMergeSlipDateStr(dv.c),
          splitArr: dv.c.splitDV,
          sumAmount: dv.c.sumSplitDV,
          targetAmount: dv.c.splitTargetDV,
          diffAmount: dv.c.diffSplitDV,
          remDenoms: dv.c.remDenoms,
          isMerge: false,
          dayNum: dv.dayNum,
          disAttr: dv.mgrDisAttr
        })}
      </div>

      <div class="status-banner no-print ${dv.banner.cls}">${dv.banner.text}</div>
    </div>
    </div>
    `}
  </div>
  `;
}
