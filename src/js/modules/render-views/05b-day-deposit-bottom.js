// Tách từ 05-day-tables.js (V21.2): lưới mệnh giá tiền nộp và phần cuối bảng ngày của Quản lý.
import { getMonthKey } from "../core/01-core-dialogs-state.js";
import { renderMBDepositSlip } from "../core/03-depositors-mb-slip-p2.js";
import { isSecCollapsed, secCollapseBtnHtml } from "../core/03-depositors-mb-slip.js";
import { renderDepositorSelectorBar } from "../core/03-render-depositor-selector-bar.js";
import { getActiveStaffSelfEditIdx } from "../core/staff-self-edit.js";
import { escXml } from "../core/ui-toast.js";
import { getStaffFullDisplayName } from "../print-export-storage/00-export-core-helpers.js";
import { DENOMS } from "../pure/app-constants.js";
import { clampDenomQty } from "../pure/data-sanitize.js";
import { getDayStaffName, getEffectiveStaffForDay } from "../pure/day-staff.js";
import { fmt, fmtSigned, getDiffClass, splitStaffNoteParts } from "../pure/format-vn.js";
import { normalizeStr } from "../pure/report-text.js";
import { renderBankDepositDayBadgeCore } from "../reports-import/00-reports-core-helpers.js";
import { currentMonth } from "../state/core.js";
import { isStaffDiffApproved } from "../undo-auth-admin/08-is-staff-diff-approved.js";
import { getDebtMergeSlipDateStr, renderDebtMergeBar, renderDebtMergeSlipNote } from "./06-merge-audit-views.js";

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
