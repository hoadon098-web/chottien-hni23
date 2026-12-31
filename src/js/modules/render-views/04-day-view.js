// Màn hình 1 ngày: khung chính, thanh nạp báo cáo, KPI tiến độ.
import { renderStaffNoticesHtml } from "./04c-staff-notices.js";
import { getMonthKey } from "../core/01-core-dialogs-state.js";
import { isDayLockPending } from "../core/pending-day-locks.js";
import { calcDay, ensureMonth } from "../core/02-month-day-calc.js";
import { isPinnedPersonalStaffAccount, isStaffCloudAccount } from "../core/session-role.js";
import { getActiveStaffSelfEditIdx } from "../core/staff-self-edit.js";
import { escXml } from "../core/ui-toast.js";
import { getStaffFullDisplayName } from "../pure/staff-full-name.js";
import { hasSingleDayMeaningfulData } from "../pure/day-has-data.js";
import { BM_ROWS, DV_ROWS } from "../pure/app-constants.js";
import { createEmptyDay, hasOwn } from "../pure/data-sanitize.js";
import { getDayStaffName, getEffectiveStaffForDay, parseStrictIntIndex } from "../pure/day-staff.js";
import { getSplitStatusBanner } from "../pure/deposit-split.js";
import { fmt, fmtSigned, getDiffKpiClass } from "../pure/format-vn.js";
import { isConfiguredSlot, normalizeStr } from "../pure/report-text.js";
import { renderSharedPullButton } from "../reports-import/00-clear-mgr-touched-staff-overlays.js";
import { renderManagerLatestReportsBar } from "../reports-import/00-reports-core-helpers.js";
import { getHd098Store, getSharedReportsForDay } from "../core/report-queries.js";
import { isSharedReportFresh } from "../core/shared-report.js";
import { currentMonth, currentYear } from "../state/core.js";
import { showAllStaffCols } from "../state/render.js";
import { getStaffEditBlockReason, isStaffSlotSoftLocked } from "../core/edit-guards.js";
import { getStaffDayEditRestriction } from "../core/staff-day-window.js";
import { isMgrTodoUnseen } from "../approvals/08-is-staff-diff-approved.js";
import { getMgrTodoItems } from "../approvals/08-manager-shortcuts-approvals.js";
import { getStaffConfirmSig, getVisibleStaffIndices, hasStaffDayData } from "../core/staff-day-status.js";
import { renderDayStaffTableHtml } from "./05-day-tables.js";
import { renderDayDepositGridHtml, renderDayManagerBottomHtml } from "./05b-day-deposit-bottom.js";
import { renderDiffWarnBar } from "./07-summary-settings-views.js";
import { dropDaySplit } from "../pure/day-split.js";
import { setCcqItems } from "../pure/ccq-items.js";

// Bản xem riêng tư cho NV quầy — số liệu của NV khác & số tổng của cửa hàng được làm trống trước khi hiển thị
/** @param {HniDay} dayObj @param {number} slot */
export function buildStaffPrivateDayView(dayObj, slot) {
  const v = JSON.parse(JSON.stringify(dayObj || createEmptyDay()));
  /** @param {number} s */
  const keep = (s) => slot >= 0 && s === slot;
  if (!v.vals || typeof v.vals !== "object") v.vals = {};
  [...BM_ROWS, ...DV_ROWS].forEach(r => {
    if (!Array.isArray(v.vals[r.key])) v.vals[r.key] = Array(9).fill(0);
    for (let s = 0; s < 9; s++) if (!keep(s)) v.vals[r.key][s] = 0;
  });
  v.staffDenoms = Array.from({ length: 9 }, (_, s) => keep(s) && Array.isArray(v.staffDenoms?.[s]) ? v.staffDenoms[s] : Array(9).fill(0));
  v.staffNotes = Array.from({ length: 9 }, (_, s) => keep(s) ? (v.staffNotes?.[s] || "") : "");
  // khoản NV này đang xin nhận (đang nằm ở NV khác) vẫn cần để tính tạm cho chính NV này -> đưa vào danh sách chung
  if (slot >= 0) {
    const myClaimIds = new Set((Array.isArray(v.cardClaims?.[slot]) ? v.cardClaims[slot] : []).map(c => c && c.id));
    const pool = Array.isArray(v.cardPool) ? v.cardPool : [];
    const poolIds = new Set(pool.map((/** @type {HniCardClaim} */ p) => p && p.id));
    (Array.isArray(v.cardItems) ? v.cardItems : []).forEach((/** @type {HniCardItem} */ it) => {
      if (it && myClaimIds.has(it.id) && !keep(Number(it.staffIdx)) && !poolIds.has(it.id)) pool.push({ id: it.id, key: it.key, owner: Number(it.staffIdx), ownerName: "", amount: it.amount, detail: it.detail });
    });
    v.cardPool = pool;
  }
  v.cardItems = (Array.isArray(v.cardItems) ? v.cardItems : []).filter((/** @type {HniCardItem} */ it) => it && keep(Number(it.staffIdx)));
  setCcqItems(v, (Array.isArray(v.bccsCcqItems) ? v.bccsCcqItems : []).filter((/** @type {HniCardItem} */ it) => it && (it.status === "applied" ? keep(Number(it.assignedStaffIdx)) : (Number(it.hintStaffIdx) < 0 || keep(Number(it.hintStaffIdx))))));
  v.ckDvReport = null;
  v.hd098 = null;
  dropDaySplit(v);
  v.note = "";
  v.dayLog = [];
  /** @type {Record<string, unknown>} */
  const ov = {};
  if (v.dayStaffOverrides && slot >= 0 && v.dayStaffOverrides[String(slot)]) ov[String(slot)] = v.dayStaffOverrides[String(slot)];
  v.dayStaffOverrides = ov;
  /** @type {Record<string, unknown>} */
  const cl = {};
  Object.keys(v.calcLog || {}).forEach(k => { if (slot >= 0 && new RegExp(`-${slot}$`).test(k)) cl[k] = v.calcLog[k]; });
  v.calcLog = cl;
  return v;
}

/** @param {string} rawDayNum */
export function renderDay(rawDayNum) {
  const dayNum = parseStrictIntIndex(rawDayNum);
  if (!Number.isInteger(dayNum) || dayNum < 1 || dayNum > 31) {
    return `<div class="card err u-ta-center_p-30px_fs-15px">
      ⛔ NGÀY ${escXml(String(rawDayNum ?? ""))}/${currentMonth}/${currentYear} KHÔNG TỒN TẠI TRONG THÁNG — ĐÃ KHÓA NHẬP LIỆU.
    </div>`;
  }
  const realM = ensureMonth();
  const staffViewSlot = isStaffCloudAccount() ? getActiveStaffSelfEditIdx(getMonthKey(), dayNum) : -2;
  const baseDay = (realM && realM.days && hasOwn(realM.days, String(dayNum))) ? realM.days[dayNum] : createEmptyDay();
  const m = (staffViewSlot === -2) ? realM : { ...realM, days: { ...realM.days, [dayNum]: buildStaffPrivateDayView(baseDay, staffViewSlot) } };
  const d = (m && m.days && hasOwn(m.days, String(dayNum))) ? m.days[dayNum] : createEmptyDay();
  const c = (staffViewSlot === -2) ? calcDay(dayNum) : calcDay(dayNum, { m, year: currentYear, month: currentMonth });

  if (!c.meta.valid) {
    return `<div class="card err u-ta-center_p-30px_fs-15px">
      ⛔ NGÀY ${escXml(String(dayNum))}/${currentMonth}/${currentYear} KHÔNG TỒN TẠI TRONG THÁNG — ĐÃ KHÓA NHẬP LIỆU.
    </div>`;
  }

  const banner = getSplitStatusBanner(c.diffSplitBM, c.diffSplitDV, c.remDenoms);
  const isLocked = !!d.locked;
  const isStaffRole = isStaffCloudAccount();
  const staffPinned = isStaffRole && isPinnedPersonalStaffAccount();
  const staffDateRestr = isStaffRole ? getStaffDayEditRestriction(currentYear, currentMonth, dayNum) : { allowed: true, code: "", msg: "" };
  const staffSoftLocked = isStaffRole && staffViewSlot >= 0 && isStaffSlotSoftLocked(dayNum, staffViewSlot);
  const staffEditBlk = isStaffRole ? getStaffEditBlockReason(dayNum, staffViewSlot >= 0 ? staffViewSlot : undefined) : null;
  const staffReadOnly = isStaffRole && !!staffEditBlk;
  const disAttr = isLocked ? "disabled" : "";
  const toolbarDisAttr = (isLocked || staffReadOnly) ? "disabled" : "";
  const mgrDisAttr = (isLocked || isStaffRole) ? "disabled" : "";
  const hasFreshShared = isStaffRole && getSharedReportsForDay(dayNum).some(x => isSharedReportFresh(x.rep));
  const allVisibleStaffIndices = getVisibleStaffIndices(dayNum);
  let visibleStaffIndices = allVisibleStaffIndices;
  if (!isStaffRole && !showAllStaffCols) {
    const used = allVisibleStaffIndices.filter(s => hasStaffDayData(dayNum, s) || isConfiguredSlot(getEffectiveStaffForDay(realM, dayNum, s)));
    visibleStaffIndices = used.length ? used : allVisibleStaffIndices.slice(0, 3);
  }
  const hiddenStaffColCount = isStaffRole ? 0 : (allVisibleStaffIndices.length - visibleStaffIndices.length);

  // NV quầy -> khối tóm tắt nằm dưới Bảng II (cột phải), Quản lý giữ trên cùng
  const kpiStripHtml = (() => {
      const kpiSelfIdx = isStaffRole ? getActiveStaffSelfEditIdx(getMonthKey(), dayNum) : -1;
      if (isStaffRole) {
        if (kpiSelfIdx >= 0) {
          const kpiName = getDayStaffName(m, dayNum, kpiSelfIdx);
          const myBM = c.bmCash[kpiSelfIdx] || 0;
          const myDV = c.dvCash[kpiSelfIdx] || 0;
          const myNop = c.staffNop[kpiSelfIdx] || 0;
          const myDiff = c.staffDiff[kpiSelfIdx] || 0;
          const diffLbl = myDiff > 0
            ? `Thừa tiền của bạn (${escXml(kpiName)})`
            : (myDiff < 0 ? `Thiếu tiền của bạn (${escXml(kpiName)})` : `Thừa / thiếu của bạn (${escXml(kpiName)})`);
          return `
    <div class="day-kpi-strip no-print">
      <div class="day-kpi-box">
        <div class="k-lbl">Tiền mặt bán máy (ERP) — ${escXml(kpiName)}</div>
        <div class="k-val">${fmt(myBM)} đ</div>
      </div>
      <div class="day-kpi-box">
        <div class="k-lbl">Tiền mặt dịch vụ (DV 098) — ${escXml(kpiName)}</div>
        <div class="k-val">${fmt(myDV)} đ</div>
      </div>
      <div class="day-kpi-box">
        <div class="k-lbl">Tiền nộp của bạn (${escXml(kpiName)})</div>
        <div class="k-val">${fmt(myNop)} đ</div>
      </div>
      <div class="day-kpi-box ${getDiffKpiClass(myDiff)}">
        <div class="k-lbl">${diffLbl}</div>
        <div class="k-val">${fmtSigned(myDiff)} đ</div>
      </div>
    </div>`;
        }
        return `
    <div class="day-kpi-strip no-print">
      <div class="day-kpi-box">
        <div class="k-lbl">Tiền mặt bán máy (ERP) — cá nhân</div>
        <div class="k-val u-c-64748b_fs-13px">Chưa xác nhận Mã NV</div>
      </div>
      <div class="day-kpi-box">
        <div class="k-lbl">Tiền mặt dịch vụ (DV 098) — cá nhân</div>
        <div class="k-val u-c-64748b_fs-13px">Chưa xác nhận Mã NV</div>
      </div>
      <div class="day-kpi-box">
        <div class="k-lbl">Tiền nộp của bạn</div>
        <div class="k-val u-c-64748b_fs-13px">Chưa xác nhận Mã NV</div>
      </div>
      <div class="day-kpi-box">
        <div class="k-lbl">Thừa / thiếu của bạn</div>
        <div class="k-val u-c-64748b_fs-13px">Chưa xác nhận Mã NV</div>
      </div>
    </div>`;
      }
      const dSafe = (d && d.note !== undefined && typeof d.note !== "string") ? { ...d, note: "" } : d;
      const dayHas = hasSingleDayMeaningfulData(dSafe);
      /** @param {number} v @param {boolean} [signed] */
      const kv = (v, signed) => dayHas ? `<div class="k-val">${signed ? fmtSigned(v) : fmt(v)} đ</div>` : `<div class="k-val k-empty">Chưa có số liệu</div>`;
      return `
    <div class="day-kpi-strip no-print">
      <div class="day-kpi-box${dayHas ? "" : " is-empty"}">
        <div class="k-lbl">Tiền mặt bán máy (ERP)</div>
        ${kv(c.tongBM)}
      </div>
      <div class="day-kpi-box${dayHas ? "" : " is-empty"}">
        <div class="k-lbl">Tiền mặt dịch vụ (DV 098)</div>
        ${kv(c.tongDV)}
      </div>
      <div class="day-kpi-box${dayHas ? "" : " is-empty"}">
        <div class="k-lbl">Tiền nộp nhân viên</div>
        ${kv(c.tongNopNV)}
      </div>
      <div class="day-kpi-box ${dayHas ? getDiffKpiClass(c.tongDiffNV) : "is-empty"}">
        <div class="k-lbl">${c.tongDiffNV > 0 ? 'Thừa tiền tổng' : (c.tongDiffNV < 0 ? 'Thiếu tiền tổng' : 'Thừa / thiếu tổng')}</div>
        ${kv(c.tongDiffNV, true)}
      </div>
    </div>${renderDiffWarnBar(c, dayHas)}`;
    })();

  // Dữ liệu đã tính sẵn cho các phần HTML bên dưới (chỉ đọc).
  const dv = {
    banner, c, d, dayNum, disAttr, hasFreshShared, hiddenStaffColCount, isLocked, isStaffRole, kpiStripHtml, m,
    mgrDisAttr, realM, staffDateRestr, staffEditBlk, staffPinned, staffReadOnly, staffSoftLocked,
    staffViewSlot, toolbarDisAttr, visibleStaffIndices
  };
  return renderDayUploadBarHtml(dv)
    + renderDayKpiProgressHtml(dv)
    + renderDayStaffTableHtml(dv)
    + renderDayDepositGridHtml(dv)
    + renderDayManagerBottomHtml(dv);
}

// Màn hình ngày — thanh nạp báo cáo và nút thao tác (trên cùng).
/** @param {HniDayViewCtx} dv */
export function renderDayUploadBarHtml(dv) {
  return `
  <div class="${(dv.isLocked || dv.staffReadOnly) ? 'day-readonly' : ''}">
    <div class="upload-bar no-print ${dv.isStaffRole ? "is-staff-big" : ""}" id="dayUploadBar" data-smart-day="${dv.dayNum}">
      <span class="day-toolbar-date">📅 Ngày ${dv.c.meta.dateStr} (${dv.c.meta.dowText})</span>

      <div class="day-action-dd-wrap">
        <button type="button" class="btn-white btn-sm u-b-1px-solid-cbd5e1" ${dv.toolbarDisAttr} data-act-click="toggleDayActionMenu('dayUploadMenu', event)" title="Chọn nạp từng loại báo cáo riêng lẻ (ERP, Thẻ, BCCS2, CK DV)">⬆ Nạp lẻ ▾</button>
        <div class="day-action-menu" id="dayUploadMenu">
          <button type="button" class="day-dd-btn upload-drop-btn" data-upload-day="${dv.dayNum}" data-upload-type="erp" ${dv.toolbarDisAttr} data-act-click="closeDayActionMenus(); openUploadModal(${dv.dayNum},'erp')">
            <span>📱</span><div><strong>Báo cáo ERP (Bán máy)</strong><small>Cột Doanh số bán theo Mã NV 6 số</small></div>
          </button>
          <button type="button" class="day-dd-btn upload-drop-btn" data-upload-day="${dv.dayNum}" data-upload-type="card" ${dv.toolbarDisAttr} data-act-click="closeDayActionMenus(); openUploadModal(${dv.dayNum},'card')">
            <span>💳</span><div><strong>Báo cáo Thanh toán Thẻ / QR</strong><small>Tự lọc 12 nhóm thẻ &amp; chi tiết từng khoản</small></div>
          </button>
          <button type="button" class="day-dd-btn upload-drop-btn" data-upload-day="${dv.dayNum}" data-upload-type="bccs" ${dv.toolbarDisAttr} data-act-click="closeDayActionMenus(); openUploadModal(${dv.dayNum},'bccs')">
            <span>📡</span><div><strong>Báo cáo BCCS2 (DV 098 &amp; Bank)</strong><small>Tự tách CTV/ĐL làm dịch vụ &amp; BankPlus</small></div>
          </button>
          <button type="button" class="day-dd-btn upload-drop-btn" data-upload-day="${dv.dayNum}" data-upload-type="ck_dv" ${dv.toolbarDisAttr} data-act-click="closeDayActionMenus(); openUploadModal(${dv.dayNum},'ck_dv')">
            <span>🏦</span><div><strong>Báo cáo CK DV (Ghi có)</strong><small>Tự loại bút toán nộp quầy TT...</small></div>
          </button>
        </div>
      </div>

      <button type="button" class="day-inline-dropzone${dv.hasFreshShared ? " is-secondary-when-shared" : ""}" ${dv.toolbarDisAttr} data-act-click="triggerSmartMultiUpload(${dv.dayNum})" title="${dv.hasFreshShared ? "Đã có báo cáo chung mới — nên ưu tiên bấm [⬇ Lấy dữ liệu chốt của tôi], chỉ nạp file mới khi file cũ sai/thiếu" : "Kéo thả 1–4 file Excel (ERP, Thẻ, BCCS2, CK DV) vào đây hoặc bấm để chọn file — tự nhận diện từng loại và nạp luôn"}">
        <span>📤</span><span>Kéo thả file hoặc tải lên</span><small class="dz-sub">ERP • Thẻ • BCCS2 • CK DV</small>
      </button>
      ${renderSharedPullButton(dv.dayNum, dv.toolbarDisAttr)}
      ${renderManagerLatestReportsBar(dv.dayNum, dv.disAttr)}

      <div class="day-actions u-ml-auto_d-flex_g-6px_ai-33a2">
        <div class="day-action-dd-wrap admin-only-ui">
          <button type="button" class="btn-dark btn-sm" data-act-click="toggleDayActionMenu('dayPrintMenu', event)" title="In Biên bản bàn giao ca hoặc Giấy nộp tiền MB">🖨 In &amp; Báo cáo ▾</button>
          <div class="day-action-menu align-right" id="dayPrintMenu">
            <button type="button" class="day-dd-btn" data-act-click="closeDayActionMenus(); openHandoverModal(${dv.dayNum})">
              <span>📋</span><div><strong>Biên bản bàn giao ca</strong><small>Ca 1 / Ca 2 / Cuối ngày + Xuất Excel</small></div>
            </button>
            <button type="button" class="day-dd-btn admin-only-ui" data-act-click="closeDayActionMenus(); printSlips()">
              <span>🏦</span><div><strong>In giấy nộp tiền MB</strong><small>Bán máy &amp; Dịch vụ</small></div>
            </button>
            ${dv.isLocked ? `<button type="button" class="day-dd-btn admin-only-ui" id="btnSendEodNotifyMenu" data-act-click="closeDayActionMenus(); sendManualEndOfDayNotification(${dv.dayNum})">
              <span>✈</span><div><strong>Gửi lại báo cáo cuối ngày</strong><small>Qua Telegram / Zalo</small></div>
            </button>` : ""}
          </div>
        </div>
        <div class="day-action-dd-wrap admin-only-ui">
          <button type="button" class="btn-danger-outline btn-sm" ${dv.disAttr} data-act-click="toggleDayActionMenu('dayClearMenu', event)" title="Xóa dữ liệu của 1 nhân viên hoặc xóa trắng toàn bộ Ngày ${dv.dayNum} (Chỉ Quản lý)">🗑️ Xóa ▾</button>
          <div class="day-action-menu align-right" id="dayClearMenu">
            <button type="button" class="day-dd-btn is-danger" ${dv.disAttr} data-act-click="closeDayActionMenus(); openClearDataModal('staff', ${dv.dayNum})">
              <span>👤</span><div><strong>Xóa dữ liệu 1 nhân viên...</strong><small>Xóa Bảng I, Mệnh giá, Thẻ &amp; Ghi chú của 1 NV (trong ngày hoặc cả tháng)</small></div>
            </button>
            <button type="button" class="day-dd-btn is-danger" ${dv.disAttr} data-act-click="closeDayActionMenus(); openClearDataModal('day', ${dv.dayNum})">
              <span>🗓️</span><div><strong>Xóa toàn bộ Ngày ${String(dv.dayNum).padStart(2, "0")}/${String(currentMonth).padStart(2, "0")}</strong><small>Đặt lại toàn bộ dữ liệu ngày này về trống (có hỗ trợ Ctrl + Z)</small></div>
            </button>
          </div>
        </div>
        <button type="button" class="btn-white btn-sm admin-only-ui u-b-1px-solid-93c5fd_c-1d4ed8" id="btnPreLockCheck" data-act-click="openPreLockGuardInspect(${dv.dayNum}, ${dv.isLocked ? 'true' : 'false'})" title="Chạy checklist 8 hạng mục kiểm tra trước khi khóa sổ">
          🛡️ Kiểm tra sổ
        </button>
        ${dv.isLocked ? `<button type="button" class="btn-blue btn-sm admin-only-ui" id="btnLockedReconcile" data-act-click="startLockedReconcile(${dv.dayNum})" title="Tải các file báo cáo mới nhất để so với số đã chốt của ngày ${dv.dayNum}, rồi chọn lấy số mới hoặc bỏ qua">
          ⚖️ Đối soát
        </button>` : `<button type="button" class="btn-white btn-sm admin-only-ui u-b-1px-solid-86efac_c-15803d" id="btnSendEodNotify" data-act-click="sendManualEndOfDayNotification(${dv.dayNum})" title="Gửi ngay báo cáo chốt tiền cuối ngày + ghi chú nhân viên qua Telegram / Zalo">
          ✈ Gửi báo cáo
        </button>`}
        <button type="button" class="${dv.isLocked ? 'btn-green' : 'btn-white btn-lock-day'} btn-sm admin-only-ui" data-act-click="toggleDayLock(${dv.dayNum})" title="Khóa hoặc mở khóa chỉnh sửa cho ngày ${dv.dayNum}">
          ${dv.isLocked ? '🔒 Đã khóa ngày' : (isDayLockPending(getMonthKey(), dv.dayNum) ? '⏳ Chờ khóa' : '🔓 Khóa ngày')}
        </button>
      </div>
    </div>
`;
}

// V18.4: biểu tượng SVG cho các bước tiến độ (thay ký tự ✓ ✖ ⏳ ○ để đồng bộ bộ icon của app).
/** @type {Record<string, string>} */
const PILL_ICO = {
  "✓": '<path d="m5 12.5 4.5 4.5L19 7.5"/>',
  "✖": '<path d="M6 6l12 12M18 6 6 18"/>',
  "⏳": '<circle cx="12" cy="12" r="9.5"/><path d="M12 7v5l3 2"/>',
  "○": '<circle cx="12" cy="12" r="8"/>'
};
const PILL_RE = /^(✓|✖|⏳|○)\s*/u;
/** @param {string} body @param {string} [cls] */
const svgIco = (body, cls = "") => `<svg class="ui-ico${cls ? " " + cls : ""}" viewBox="0 0 24 24" aria-hidden="true" focusable="false">${body}</svg>`;
/** @param {string} txt */
function pillHtml(txt) {
  const m = PILL_RE.exec(txt);
  return m ? `${svgIco(PILL_ICO[m[1]])}<span>${txt.slice(m[0].length)}</span>` : txt;
}
const BELL_ICO = '<path d="M6 8a6 6 0 0 1 12 0c0 7 3 9 3 9H3s3-2 3-9"/><path d="M10.3 21a1.9 1.9 0 0 0 3.4 0"/>';

// Màn hình ngày — khối tóm tắt (Quản lý) và tiến độ nạp báo cáo / chốt ngày.
/** @param {HniDayViewCtx} dv */
export function renderDayKpiProgressHtml(dv) {
  return `
    ${dv.isStaffRole ? "" : dv.kpiStripHtml}

    ${dv.isStaffRole ? "" : (() => {
      const hasErpVal = (dv.d.vals.erp || []).some((v) => (Number(v) || 0) !== 0);
      const hasDvVal = (dv.d.vals.dv098 || []).some((v) => (Number(v) || 0) !== 0) || (dv.d.vals.bank || []).some((v) => (Number(v) || 0) !== 0);
      const repCls = (hasErpVal && hasDvVal) ? "is-ok" : ((hasErpVal || hasDvVal) ? "is-warn" : "");
      const repTxt = (hasErpVal && hasDvVal) ? "✓ 1. ERP & BCCS2" : (hasErpVal ? "⏳ 1. Thiếu BCCS2" : (hasDvVal ? "⏳ 1. Thiếu ERP" : "○ 1. Chưa nạp BC"));

      const hasCashAct = (dv.c.tongChot !== 0 || dv.c.tongNopNV !== 0);
      const cashOk = Math.abs(dv.c.tongDiffNV) <= 50000;
      const cashCls = !hasCashAct ? "" : (cashOk ? "is-ok" : "is-err");
      const cashTxt = !hasCashAct ? "○ 2. Chưa đếm tiền" : (cashOk ? (dv.c.tongDiffNV === 0 ? "✓ 2. Tiền mặt khớp 0đ" : `✓ 2. TM ${fmtSigned(dv.c.tongDiffNV)}đ`) : `✖ 2. Lệch TM ${fmtSigned(dv.c.tongDiffNV)}đ`);

      const ckManual = (dv.d.vals.ck_dv || []).reduce((a, b) => a + (Number(b) || 0), 0);
      const ckRepTotal = dv.d.ckDvReport?.total;
      const hasCkRep = typeof ckRepTotal === "number";
      const ckCls = hasCkRep ? ((ckManual === ckRepTotal) ? "is-ok" : "is-err") : (ckManual > 0 ? "is-warn" : "");
      const ckTxt = hasCkRep
        ? ((ckManual === ckRepTotal) ? "✓ 3. CK DV khớp BC" : `✖ 3. Lệch CK DV ${fmtSigned(ckManual - ckRepTotal)}đ`)
        : (ckManual > 0 ? "⏳ 3. Chưa nạp BC CK DV" : "○ 3. CK DV (0đ)");

      const spOk = (dv.banner.cls === "ok");
      const spCls = !hasCashAct ? "" : (spOk ? "is-ok" : "is-err");
      const spTxt = !hasCashAct ? "○ 4. Kê tiền nộp" : (spOk ? "✓ 4. Kê tiền nộp khớp" : "✖ 4. Lệch kê tiền nộp");

      return `
      <div class="day-checklist-bar no-print">
        <strong class="u-c-475569_mr-2px">📋 Tiến độ chốt ngày:</strong>
        <button type="button" class="chk-pill ${repCls}" data-act-click="goChecklistStep(${dv.dayNum}, 1)" title="${repCls === "is-ok" ? "Xem Bảng I" : "Bấm để chọn file báo cáo ERP / BCCS2 nạp ngay"}">${pillHtml(repTxt)}</button>
        <button type="button" class="chk-pill ${cashCls}" data-act-click="goChecklistStep(${dv.dayNum}, 2)" title="Nhảy tới bảng đếm tiền mặt (mục II), tô sáng NV đang lệch">${pillHtml(cashTxt)}</button>
        <button type="button" class="chk-pill ${ckCls}" data-act-click="goChecklistStep(${dv.dayNum}, 3)" title="${hasCkRep ? "Mở bảng chi tiết CK DV" : "Bấm để nạp báo cáo CK DV"}">${pillHtml(ckTxt)}</button>
        <button type="button" class="chk-pill ${spCls}" data-act-click="goChecklistStep(${dv.dayNum}, 4)" title="Nhảy tới mục V — chia mệnh giá &amp; in giấy nộp">${pillHtml(spTxt)}</button>
        ${(() => { const hh = getHd098Store(dv.dayNum); return hh
          ? `<button type="button" class="chk-pill is-ok" data-act-click="downloadHd098ForDay(${dv.dayNum})" title="Bấm để tải file Excel Hóa đơn 098 (Alt + H)">${pillHtml(`✓ 5. HĐ 098 sẵn sàng (${hh.rows.length} dòng)`)} ⬇</button>`
          : `<button type="button" class="chk-pill" data-act-click="openHd098Modal(${dv.dayNum})" title="Nạp báo cáo BCCS2 để tự lập Hóa đơn 098">${pillHtml("○ 5. HĐ 098 chưa có")}</button>`; })()}
        <span class="chk-bar-actions">
          ${(() => { const td = getMgrTodoItems(dv.dayNum); const n = td.length; return `<button type="button" class="chk-todo-btn ${n ? "has-todo" : "is-clear"}" data-act-click="openMgrTodoModal(${dv.dayNum})" title="Gom mọi việc cần Quản lý duyệt / kiểm tra trong ngày">${n ? `<span class="todo-bell${isMgrTodoUnseen(dv.dayNum, td) ? " ringing" : ""}">${svgIco(BELL_ICO)}</span> Cần duyệt <b>${n}</b>` : `${svgIco(PILL_ICO["✓"])}<span>Không có việc cần duyệt</span>`}</button>`; })()}
        </span>
      </div>`;
    })()}

    ${dv.d.undoSnapshot && !dv.isStaffRole ? `
      <div class="undo-banner no-print">
        <span>↩ Đã lưu bản nháp trước khi nạp báo cáo (${escXml(dv.d.undoSnapshot.label || "")}). Lỡ nạp nhầm file có thể hoàn tác ngay.</span>
        <button type="button" class="btn-blue btn-sm" ${dv.disAttr} data-act-click="undoDayImport(${dv.dayNum})">↩ Hoàn tác lần nạp trước</button>
      </div>
    ` : ""}

    ${dv.isLocked ? `
      <div class="day-locked-banner no-print">
        <span>🔒 Ngày ${dv.dayNum} đã khóa chỉnh sửa</span>
        <button class="btn-white btn-sm admin-only-ui u-b-1px-solid-86efac_c-166534" data-act-click="toggleDayLock(${dv.dayNum})">🔓 Mở khóa để sửa</button>
      </div>
    ` : ""}

    ${dv.isStaffRole ? (() => {
      if (dv.staffViewSlot < 0) {
        return `
          <div class="staff-status-strip is-ro no-print">
            <div class="staff-status-left">
              <span class="st-pill is-ro">🔑 Chưa xác nhận Mã nhân viên</span>
              <span>Nhập đúng Mã NV ERP của bạn để xem &amp; nhập số liệu cá nhân.</span>
            </div>
            <div class="staff-status-actions">
              <button type="button" class="btn-blue btn-sm" data-act-click="openStaffErpUnlockModal(true)">🔑 Nhập Mã nhân viên</button>
            </div>
          </div>`;
      }
      const stObj = getEffectiveStaffForDay(dv.m, dv.dayNum, dv.staffViewSlot);
      const selfName = stObj?.name || ("NV #" + (dv.staffViewSlot + 1));
      const selfFull = getStaffFullDisplayName(stObj, dv.staffViewSlot);
      const displayLabel = (selfFull && normalizeStr(selfFull) !== normalizeStr(selfName)) ? `${selfFull} (${selfName})` : selfName;
      const cf = Array.isArray(dv.d.staffConfirms) ? dv.d.staffConfirms[dv.staffViewSlot] : null;
      const myChot = Math.round(Number(dv.c.staffChot[dv.staffViewSlot]) || 0);
      const myNop = Math.round(Number(dv.c.staffNop[dv.staffViewSlot]) || 0);
      const myDiff = Math.round(Number(dv.c.staffDiff[dv.staffViewSlot]) || 0);
      const changed = !!(cf && cf.ts && cf.sig && cf.sig !== getStaffConfirmSig(dv.c, dv.staffViewSlot));

      let stripCls = "";
      let pillCls = "is-open";
      let pillTxt = "📝 Chưa xác nhận chốt tiền";
      if (dv.isLocked) {
        stripCls = "is-locked";
        pillCls = "is-locked";
        pillTxt = cf && cf.ts ? `🔒 Đã khóa sổ (bạn chốt ${cf.time})` : "🔒 Quản lý đã khóa sổ";
      } else if (!dv.staffDateRestr.allowed) {
        stripCls = "is-ro";
        pillCls = "is-ro";
        pillTxt = dv.staffDateRestr.code === "after_cutoff" ? "🔒 Đã quá 23h — tự khóa sửa" : `👁️ Chỉ xem (${dv.staffDateRestr.code === "future" ? "Ngày tương lai" : "Ngày cũ"})`;
      } else if (dv.staffSoftLocked) {
        stripCls = changed ? "is-warn" : "is-done";
        pillCls = changed ? "is-warn" : "is-done";
        pillTxt = changed ? `⚠️ Đã sửa sau chốt (${cf?.time || ""})` : `✓ Đã xác nhận chốt lúc ${cf?.time || ""}`;
      } else if (myDiff !== 0 && (myChot !== 0 || myNop !== 0)) {
        stripCls = "is-warn";
        pillCls = "is-warn";
        pillTxt = `⚠️ Đang ${myDiff > 0 ? "thừa" : "thiếu"} ${fmt(Math.abs(myDiff))} đ • Chưa chốt`;
      }

      const acctBadge = dv.staffPinned
        ? `<span class="staff-acct-badge is-pinned" title="Tài khoản cá nhân gắn cố định vào cột của bạn">📌 TK cá nhân</span>`
        : `<span class="staff-acct-badge" title="Tài khoản máy dùng chung theo phiên Mã NV">🖥️ Máy chung</span>`;

      const actionBtns = [];
      if (!dv.isLocked && dv.staffDateRestr.allowed) {
        if (dv.staffSoftLocked) {
          actionBtns.push(`<button type="button" class="btn-white btn-sm u-b-1px-solid-93c5fd_c-1d4ed8" data-act-click="unlockMyStaffConfirmToEdit(${dv.dayNum})" title="Gỡ trạng thái đã chốt để sửa lại số liệu ngày ${dv.dayNum}">✏️ Mở sửa lại</button>`);
          actionBtns.push(`<button type="button" class="btn-blue btn-sm" data-act-click="openStaffSlipModal(${dv.dayNum},${dv.staffViewSlot})" title="Xem trước &amp; In phiếu bàn giao tiền ca của bạn">🖨 In phiếu</button>`);
        } else {
          actionBtns.push(`<button type="button" class="btn-green btn-sm" data-act-click="confirmStaffCashClose()" title="Xác nhận số liệu chốt tiền &amp; tạm khóa sửa cột của bạn">✅ Xác nhận chốt</button>`);
        }
      }
      if (!dv.staffPinned) {
        actionBtns.push(`<button type="button" class="btn-white btn-sm u-b-1px-solid-fca5a5_c-b91c1c" data-act-click="endStaffSession('manual')">🚪 Đổi NV</button>`);
      } else {
        actionBtns.push(`<button type="button" class="btn-white btn-sm u-b-1px-solid-93c5fd_c-1d4ed8" data-act-click="openCloudChangePwModal()" title="Đổi mật khẩu tài khoản Cloud cá nhân của bạn">🔑 Đổi mật khẩu</button>`);
        actionBtns.push(`<button type="button" class="btn-white btn-sm u-b-1px-solid-cbd5e1_c-334155" data-act-click="signOutFirebaseCloud()" title="Đăng xuất tài khoản Cloud cá nhân trên máy này">⎋ Đăng xuất</button>`);
      }

      const subNotice = (!dv.isLocked && !dv.staffDateRestr.allowed)
        ? `<div class="staff-status-sub">👁️ ${escXml(dv.staffDateRestr.msg)}</div>`
        : (dv.staffSoftLocked && !dv.isLocked
            ? (dv.staffPinned
                ? `<div class="staff-status-sub">🛡️ Số liệu cột của bạn đã xác nhận chốt &amp; tạm khóa sửa. Bấm <strong>🖨 In phiếu</strong> để in phiếu bàn giao (in xong hệ thống sẽ tự đăng xuất Cloud) hoặc <strong>✏️ Mở sửa lại</strong> nếu cần chỉnh sửa.</div>`
                : `<div class="staff-status-sub">🛡️ Số liệu cột của bạn đang tạm khóa để tránh sửa nhầm sau khi chốt. Bấm <strong>✏️ Mở sửa lại</strong> nếu cần chỉnh sửa.</div>`)
            : "");

      return `
        <div class="staff-status-strip ${stripCls} no-print">
          <div class="staff-status-top">
            <div class="staff-status-left">
              <span>👤 <strong>${escXml(displayLabel)}</strong></span>
              ${acctBadge}
              <span class="st-pill ${pillCls}">${escXml(pillTxt)}</span>
            </div>
            <div class="staff-status-actions">${actionBtns.join("")}</div>
          </div>
          ${subNotice}${!dv.isLocked && dv.staffDateRestr.allowed ? renderStaffNoticesHtml(dv.m, dv.dayNum, dv.staffViewSlot) : ""}
        </div>`;
    })() : ""}

    ${dv.isStaffRole ? '<div class="staff-side-row">' : ''}
`;
}


