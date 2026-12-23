// Màn hình 1 ngày: bảng Nhân viên, lưới nộp tiền, phần Quản lý cuối trang.
import { getMonthKey } from "../core/01-core-dialogs-state.js";
import { getActiveStaffSelfEditIdx, isStaffSelfEditActiveFor } from "../core/staff-self-edit.js";
import { escXml } from "../core/ui-toast.js";
import { getStaffFullDisplayName } from "../pure/staff-full-name.js";
import { BM_ROWS, CARD_RULES, DV_MANAGER_ALWAYS_SHOW_KEYS, DV_ROWS } from "../pure/app-constants.js";
import { REPORT_AUTO_KEYS, STAFF_ALWAYS_OPEN_KEYS } from "../pure/app-keys.js";
import { getDayStaffName, getEffectiveStaffForDay, slotOf } from "../pure/day-staff.js";
import { fmt, fmtSigned, getDiffClass } from "../pure/format-vn.js";
import { normalizeStr } from "../pure/report-text.js";
import { getCkClaimantsMap, getPendingCardAdjByStaff, getUnassignedCardPoolCount, getUnclaimedCkDvCount, renderHd098Btn } from "../reports-import/00-reports-core-helpers.js";
import { getPendingCardClaimState } from "../pure/card-claims.js";
import { currentMonth } from "../state/core.js";
import { expandPaymentGroups, showAllOtherRows, showAllStaffCols, showZeroPaymentRows } from "../state/render.js";
import { isEffectiveReportRowsLocked } from "../session/07-act-as-staff.js";
import { getMgrReceiptSig } from "./03-confirm-receipt-fab-p2.js";
import { getStaffConfirmSig } from "./03-confirm-receipt-fab.js";

// Màn hình ngày — Bảng chốt tiền nhân viên (khung, tiêu đề cột NV, dòng tổng).
/** @param {HniDayViewCtx} dv */
export function renderDayStaffTableHtml(dv) {
  return `    <!-- BẢNG CHỐT TIỀN NHÂN VIÊN (TỰ ĐỘNG ẨN/HIỆN NV1-NV3 THEO DỮ LIỆU) -->
    <div class="card no-print" id="sec1-card">
      <div class="card-title">
        <div class="u-d-flex_ai-center_g-8px_fw-wrap">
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
          <button type="button" class="btn-white btn-sm admin-only-ui u-b-1px-solid-cbd5e1_c-334155" data-act-click="openDayLogModal(${dv.dayNum})" title="Xem nhật ký thao tác trong ngày">🕒 Nhật ký (${Array.isArray(dv.d.dayLog) ? dv.d.dayLog.length : 0})</button>
        </div>
        <div class="u-d-flex_g-8px_ai-center_fw-wrap">
          
          <button type="button" class="btn-white btn-sm u-b-1px-solid-border" data-act-click="toggleAllPaymentGroups()">
            ${(expandPaymentGroups.bm || expandPaymentGroups.dv) ? '▲ Thu gọn tất cả chi tiết' : '▼ Xem chi tiết tất cả hình thức TT'}
          </button>
          ${(() => {
            if (dv.isStaffRole) {
              const myPillIdx = getActiveStaffSelfEditIdx(getMonthKey(), dv.dayNum);
              if (myPillIdx >= 0) {
                const myD = dv.c.staffDiff[myPillIdx] || 0;
                const myN = getDayStaffName(dv.m, dv.dayNum, myPillIdx);
                return `<span class="${getDiffClass(myD)} sec1-diff-badge u-p-3px-8px_br-4px">${myD > 0 ? 'Thừa' : (myD < 0 ? 'Thiếu' : 'Khớp')} (${escXml(myN)}): ${fmtSigned(myD)} đ</span>`;
              }
              return `<span class="sec1-diff-badge u-p-3px-8px_br-4px_b-f1f5f-5553">Chưa xác nhận Mã NV</span>`;
            }
            return `<span class="${getDiffClass(dv.c.tongDiffNV)} sec1-diff-badge u-p-3px-8px_br-4px">${dv.c.tongDiffNV > 0 ? 'Thừa tổng' : (dv.c.tongDiffNV < 0 ? 'Thiếu tổng' : 'Thừa/Thiếu tổng')}: ${fmtSigned(dv.c.tongDiffNV)} đ</span>`;
          })()}
        </div>
      </div>
      ${(!dv.isStaffRole && (dv.hiddenStaffColCount > 0 || showAllStaffCols)) ? `<div class="sec1-colbar no-print"><button type="button" class="btn-white btn-sm" data-act-click="toggleAllStaffCols()">${showAllStaffCols ? "🙈 Ẩn cột NV chưa dùng" : `👥 Hiện thêm ${dv.hiddenStaffColCount} cột NV trống`}</button></div>` : ""}
      <div class="sec1-scroll" id="sec1-scroll">
      <table id="sec1-table" class="${dv.visibleStaffIndices.length >= 7 ? 'has-extra-staff' : ''}${dv.isStaffRole ? ' staff-single' : ''}">
        <thead>
          <tr>
            <th class="left th-pay-method">Hình thức thanh toán</th>
            ${dv.visibleStaffIndices.map((idx) => {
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
                ? `<th class="col-self-unlocked" title="Cột của bạn — chỉ bạn được chỉnh sửa cột này">👤 ${escXml(effSt.name)}${tempBadge} <span class="u-fs-11_5px_fw-700_c-15803d">(Bạn)</span></th>`
                : `<th${tipAttr}>${escXml(effSt.name)}${tempBadge}</th>`;
            }).join("")}
            <th>TỔNG</th>
          </tr>
        </thead>
        <tbody>
          ${renderDayStaffTableBodyHtml(dv)}

          <tr class="row-total">
            <td class="left">Chốt tiền (BM + DV)</td>
            ${dv.visibleStaffIndices.map((idx) => `<td>${fmt(dv.c.staffChot[idx])}</td>`).join("")}
            <td>${fmt(dv.c.tongChot)}</td>
          </tr>
          <tr class="row-total">
            <td class="left">Tiền nộp (từ bảng kê NV)</td>
            ${dv.visibleStaffIndices.map((idx) => `<td>${fmt(dv.c.staffNop[idx])}</td>`).join("")}
            <td>${fmt(dv.c.tongNopNV)}</td>
          </tr>
          <tr>
            <td class="left"><strong>Thừa / thiếu</strong></td>
            ${dv.visibleStaffIndices.map((idx) => `<td class="${getDiffClass(dv.c.staffDiff[idx])}">${fmtSigned(dv.c.staffDiff[idx])}</td>`).join("")}
            <td class="${getDiffClass(dv.c.tongDiffNV)}">${fmtSigned(dv.c.tongDiffNV)}</td>
          </tr>
          <tr class="row-staff-confirm">
            <td class="left"><strong>✅ NV xác nhận chốt</strong></td>
            ${dv.visibleStaffIndices.map((idx) => {
              const cf = Array.isArray(dv.d.staffConfirms) ? dv.d.staffConfirms[idx] : null;
              if (!cf || !cf.ts) return `<td class="u-c-64748b">—</td>`;
              const changed = cf.sig && cf.sig !== getStaffConfirmSig(dv.c, idx);
              // hiện lý do lệch NV ghi + trạng thái QL duyệt lệch
              const approved = Number(cf.apTs) > 0 && cf.apSig === getStaffConfirmSig(dv.c, idx);
              const tip = (cf.byMgr ? "QL xác nhận thay" : (cf.who || "")) + " • " + new Date(cf.ts).toLocaleString("vi-VN", { timeZone: "Asia/Ho_Chi_Minh" }) + (cf.reason ? "\nLý do lệch: " + cf.reason : "") + (approved ? "\nQL đã duyệt lệch: " + (cf.apBy || "") : "");
              return `<td title="${escXml(tip)}" class="u-fw-800 ${changed ? "u-c-b45309" : "u-c-15803d"}">${changed ? "⚠️ " : "✓ "}${escXml(cf.time)}${cf.byMgr ? '<small class="u-fw-600_c-64748b"> (QL)</small>' : ""}${changed ? '<br><small class="u-fw-600">sửa sau XN</small>' : ""}${cf.reason ? `<br><small class="cf-reason u-fw-600_c-9a3412_ws-norma-c5d9">📝 ${escXml(cf.reason)}</small>` : ""}${approved ? '<br><small class="u-fw-700_c-1d4ed8">✓ QL duyệt lệch</small>' : ""}</td>`;
            }).join("")}
            ${(() => {
              const rc = dv.d.mgrReceipt && dv.d.mgrReceipt.ts ? dv.d.mgrReceipt : null;
              if (!rc) return `<td class="u-c-64748b_fs-11_5px">QL chưa nhận</td>`;
              const changed = rc.sig && rc.sig !== getMgrReceiptSig(dv.dayNum);
              return `<td title="${escXml((rc.who || "") + " • " + new Date(rc.ts).toLocaleString("vi-VN", { timeZone: "Asia/Ho_Chi_Minh" }))}" class="u-fw-800 ${changed ? "u-c-b45309" : "u-c-1d4ed8"}">📥 ${escXml(rc.time)}<br><small class="u-fw-600">${changed ? "sửa sau khi nhận" : "QL đã nhận"}</small></td>`;
            })()}
          </tr>
        </tbody>
      </table>
      </div>
    </div>

`;
}

/** @param {HniDayViewCtx} dv @param {string} rowLabel @param {number} rowSum */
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

/** @param {HniDayTableCtx} tv */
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
/** @param {HniDayViewCtx} dv */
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
  /** @param {string} key @param {number} idx */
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
      ? (logs.length ? ("🔢 Lịch sử cộng/trừ nhanh:\n" + logs.map((/** @type {HniCalcLogEntry} */ l) => `• ${l.time}: ${l.expr} = ${fmt(l.result)} đ`).join("\n")) : `✏️ Cột của bạn (${getDayStaffName(dv.m, dv.dayNum, idx)}) — mọi chỉnh sửa được lưu vào Nhật ký ngày`)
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
              : (logs.length ? ("🔢 Lịch sử cộng/trừ nhanh:\n" + logs.map((/** @type {{ time: string; expr: string; result: number }} */ l) => `• ${l.time}: ${l.expr} = ${fmt(l.result)} đ`).join("\n")) : "")));
    const tipAttr = tipText ? ` title="${escXml(tipText)}"` : "";
    return `<input type="text" inputmode="decimal" data-calc="1" data-raw="${rawNum}" draggable="false" class="calc-input${logCls}" data-fid="v-${dv.dayNum}-${key}-${idx}" placeholder="0" ${cellDisAttr}${tipAttr} value="${fmt(rawNum)}" data-act-change="updVal(${dv.dayNum},'${key}',${idx},this.value,this)" />`;
  };

  /** @param {HniMoneyRow} r */
  const renderDetailRow = (r) => {
    const rowSum = dv.d.vals[r.key].reduce((a, b) => a + (Number(b) || 0), 0);
    const isCardKey = bmCardKeys.has(r.key);
    return `<tr class="sub-detail-row">
                <td class="left">↳ ${r.label}</td>
                ${dv.visibleStaffIndices.map((idx) => {
        if (isCardKey) {
          const cnt = dayCardItems.filter((it) => it.key === r.key && it.staffIdx === idx).length;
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

  /** @param {HniMoneyRow} r */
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
                ${dv.visibleStaffIndices.map((idx) => {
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
  /** @param {HniMoneyRow} r */
  const isOtherRowActive = (r) => ALWAYS_SHOW_OTHER_KEYS.includes(r.key) || dv.visibleStaffIndices.some((idx) => (Number(dv.d.vals[r.key][idx]) || 0) !== 0)
    || (r.key === "ck_dv" && !!(dv.realM.days[dv.dayNum] && dv.realM.days[dv.dayNum].ckDvReport));
  /** @param {HniMoneyRow[]} rows @param {string} grp @param {Set<string>} [alwaysKeys] */
  const renderOtherRowsBlock = (rows, grp, alwaysKeys) => {
    const shown = showAllOtherRows ? rows : rows.filter((r) => (alwaysKeys && alwaysKeys.has(r.key)) || isOtherRowActive(r));
    const hiddenRows = rows.filter((r) => !shown.includes(r));
    let html = shown.map(renderOutsideRow).join("");
    if (hiddenRows.length || showAllOtherRows) {
      const names = hiddenRows.map((r) => String(r.label).replace(/<[^>]*>/g, "")).join(", ");
      html += `<tr class="row-other-toggle no-print"><td colspan="${secColSpan}">
                  <button type="button" class="btn-other-rows" data-act-click="toggleAllOtherRows()" title="${escXml(names)}">${showAllOtherRows ? "− Thu gọn các khoản = 0" : `＋ Khoản khác (${hiddenRows.length}): <span>${escXml(names)}</span>`}</button>
                </td></tr>`;
    }
    return html;
  };
  const erpSum = dv.d.vals.erp.reduce((a, b) => a + (Number(b) || 0), 0);
  const dv098Sum = dv.d.vals.dv098.reduce((a, b) => a + (Number(b) || 0), 0);
  /** @param {HniMoneyRow} r */
  const isBmRowActive = (r) => {
    const hasNonZero = (dv.d.vals[r.key] || []).some((v) => (Number(v) || 0) !== 0);
    const hasItems = dayCardItems.some((it) => it.key === r.key);
    return hasNonZero || hasItems;
  };
  const activeBmRows = bmDetailRows.filter(isBmRowActive);
  const bmVisibleDetailRows = (showZeroPaymentRows || activeBmRows.length === 0) ? bmDetailRows : activeBmRows;
  const hiddenBmZeroCount = bmDetailRows.length - bmVisibleDetailRows.length;
  const bmCountBadge = activeBmRows.length > 0
    ? `${activeBmRows.length}/${bmDetailRows.length} phát sinh`
    : `${bmDetailRows.length}`;
  const bmZeroToggleHtml = hiddenBmZeroCount > 0
    ? `<button type="button" class="btn-toggle-group u-ml-4px_c-1d4ed8_bc-93c5fd" data-act-click="@stop toggleZeroPaymentRows()" title="Hiện thêm các hình thức thanh toán thẻ chưa phát sinh để nhập tay">👁️ +${hiddenBmZeroCount} trống</button>`
    : (showZeroPaymentRows && activeBmRows.length > 0 && activeBmRows.length < bmDetailRows.length
        ? `<button type="button" class="btn-toggle-group u-ml-4px_c-475569" data-act-click="@stop toggleZeroPaymentRows()" title="Ẩn các hình thức thanh toán thẻ chưa phát sinh trong ngày">🙈 Ẩn mục = 0</button>`
        : "");

  // Dữ liệu đã tính sẵn cho các phần HTML bên dưới (chỉ đọc).
  /** @type {HniDayTableCtx} */
  const tv = {
    bmCountBadge, bmOtherNetByStaff, bmOtherSum, bmOutsideRows, bmVisibleDetailRows,
    bmZeroToggleHtml, buildCalcInputHtml, cardPendAdj, cardPendCount, dv, dv098Sum, erpSum,
    renderDetailRow, renderOtherRowsBlock, renderOutsideRow, repBadge, secColSpan
  };
  return renderDayStaffTableRowsHtml(tv);
}

// Màn hình ngày — các dòng BM / DV / khoản khác trong thân Bảng chốt tiền NV.
/** @param {HniDayTableCtx} tv */
export function renderDayStaffTableRowsHtml(tv) {
  return `
              <tr class="row-sec-bm"><td colspan="${tv.secColSpan}"><span class="sec-sticky-lbl">📱 Bán máy (ERP)</span></td></tr>
              <tr class="row-main-bm">
                <td class="left"><strong>ERP (Doanh số bán máy)</strong>${tv.repBadge}</td>
                ${tv.dv.visibleStaffIndices.map((/** @type {number} */ idx) => `<td>${tv.buildCalcInputHtml("erp", idx)}</td>`).join("")}
                <td class="row-total">${fmt(tv.erpSum)}</td>
              </tr>
              <tr class="row-group-summary" data-act-click="togglePaymentGroup('bm')" title="Bấm để xem/ẩn chi tiết 12 hình thức thanh toán thẻ">
                <td class="left">
                  <div class="grp-hdr-stack">
                    <span>Tổng thanh toán thẻ (BM)</span>
                    <div class="grp-hdr-btns">
                      ${renderCardPickGroupBtnHtml(tv)}
                      <button type="button" class="btn-toggle-group" aria-expanded="${!!expandPaymentGroups.bm}" data-act-click="@stop togglePaymentGroup('bm')">
                        ${expandPaymentGroups.bm ? `▼ Thu gọn (${tv.bmCountBadge})` : `▶ Chi tiết (${tv.bmCountBadge})`}
                      </button>
                      ${expandPaymentGroups.bm ? tv.bmZeroToggleHtml : ""}
                    </div>
                  </div>
                </td>
                ${tv.dv.visibleStaffIndices.map((/** @type {number} */ idx) => `<td>${fmt(-tv.bmOtherNetByStaff[idx])}</td>`).join("")}
                <td>${fmt(-tv.bmOtherSum)}</td>
              </tr>
              ${expandPaymentGroups.bm ? tv.bmVisibleDetailRows.map(tv.renderDetailRow).join("") : ""}
              ${tv.cardPendAdj.some((/** @type {number | string} */ v, /** @type {number} */ i) => v !== 0 && tv.dv.visibleStaffIndices.includes(i)) ? (() => {
                const cardPendVisSum = tv.dv.visibleStaffIndices.reduce((/** @type {number} */ s, /** @type {number} */ idx) => s + (tv.cardPendAdj[idx] || 0), 0);
                return `<tr class="row-card-pending">
                <td class="left">⏳ Thẻ lên hộ — tính tạm<br><small>(chờ Quản lý duyệt)</small></td>
                ${tv.dv.visibleStaffIndices.map((/** @type {number} */ idx) => `<td>${tv.cardPendAdj[idx] ? (tv.cardPendAdj[idx] > 0 ? "+" : "−") + fmt(Math.abs(tv.cardPendAdj[idx])) : ""}</td>`).join("")}
                <td>${cardPendVisSum ? (cardPendVisSum > 0 ? "+" : "−") + fmt(Math.abs(cardPendVisSum)) : "0"}</td>
              </tr>`;
              })() : ""}
              ${tv.renderOtherRowsBlock(tv.bmOutsideRows, "bm")}
              <tr class="row-highlight row-cash-bm">
                <td class="left">Tiền mặt bán máy (ERP)</td>
                ${tv.dv.visibleStaffIndices.map((/** @type {number} */ idx) => `<td>${fmt(tv.dv.c.bmCash[idx])}</td>`).join("")}
                <td>${fmt(tv.dv.c.tongBM)}</td>
              </tr>

              <tr class="row-sec-dv">${tv.dv.isStaffRole ? `<td colspan="${tv.secColSpan}"><span class="sec-sticky-lbl">📡 Dịch vụ (DV 098)</span></td>` : `<td colspan="${tv.secColSpan - 1}"><span class="sec-sticky-lbl">📡 Dịch vụ (DV 098)</span></td><td class="sec-hd098-cell">${renderHd098Btn(tv.dv.dayNum)}</td>`}</tr>
              <tr class="row-main-dv">
                <td class="left">${(() => {
                  const ccqList = Array.isArray(tv.dv.d.bccsCcqItems) ? tv.dv.d.bccsCcqItems : [];
                  if (!ccqList.length) return `<strong>DV 098</strong>${tv.repBadge}`;
                  const pendItems = ccqList.filter(it => it && it.status === "pending");
                  const appItems = ccqList.filter((/** @type {HniCcqItem} */ it) => it && it.status === "applied" && slotOf(it.assignedStaffIdx) >= 0);
                  /** @param {HniCcqItem[]} arr */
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
                    const names = Array.from(new Set(appItems.map((/** @type {HniCcqItem} */ it) => getDayStaffName(tv.dv.m, tv.dv.dayNum, slotOf(it.assignedStaffIdx))))).join(", ");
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
                ${tv.dv.visibleStaffIndices.map((/** @type {number} */ idx) => `<td>${tv.buildCalcInputHtml("dv098", idx)}</td>`).join("")}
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
                ${tv.dv.visibleStaffIndices.map((/** @type {number} */ idx) => `<td>${fmt(tv.dv.c.dvCash[idx])}</td>`).join("")}
                <td>${fmt(tv.dv.c.tongDV)}</td>
              </tr>
            `;
}
