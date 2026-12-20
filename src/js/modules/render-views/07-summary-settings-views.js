// Tổng hợp tháng, cài đặt Nhân viên/tháng, hỏi lại nhân sự khi sang tháng mới.
import { getCloudNowMs } from "../cloud-sync/01-cloud-config-core.js";
import { requireStaffPwForCloud } from "../cloud-sync/15-cloud-modal-ui.js";
import { getMonthKey, saveDB } from "../core/01-core-dialogs-state.js";
import { calcDay, ensureMonth } from "../core/02-month-day-calc.js";
import { escXml, showQuickToast } from "../core/ui-toast.js";
import { isStaffProtected } from "../print-export-storage/06-staff-password.js";
import { flushActiveInputBeforeAction, hasSingleDayMeaningfulData } from "../print-export-storage/07-folder-sync-portable.js";
import { BM_ROWS, CARD_RULES, DENOMS, DV_ROWS } from "../pure/app-constants.js";
import { DIFF_WARN_THRESHOLD, STAFF_REVIEW_SNOOZE_KEY } from "../pure/app-keys.js";
import { autoSplit } from "../pure/deposit-split.js";
import { fmt, vnDateParts } from "../pure/format-vn.js";
import { isConfiguredSlot, normalizeStr } from "../pure/report-text.js";
import { renderApp, renderTabs } from "./02-render-views.js";
import { cloudUser } from "../state/cloud-sync.js";
import { currentMonth, currentYear, db } from "../state/core.js";
import { setStaffConfigUnlocked, staffConfigUnlocked } from "../state/print-export-storage.js";
import { setStaffReviewTimer, setSummaryRangeSel, staffReviewTimer, summaryRangeSel } from "../state/render.js";
import { managerPreviewStaffMode, monthSettingsUnlocked, setMonthSettingsUnlocked } from "../state/undo-auth-admin.js";
import { hasFullManagerPrivilege, isRealStaffAccount, isStaffCloudAccount } from "../undo-auth-admin/06-staff-code-unlock.js";
import { blockIfStaffCloudAccount, isManagerSessionActive } from "../undo-auth-admin/07-act-as-staff.js";
import { setHtml } from "../core/safe-html.js";
import { swallow } from "../core/diag.js";

// ==================== CẢNH BÁO CHÊNH LỆCH + BIỂU ĐỒ THÁNG ====================
export function renderDiffWarnBar(c, dayHas) {
  if (!dayHas || !(c.tongNopNV > 0) || Math.abs(c.tongDiffNV) <= DIFF_WARN_THRESHOLD) return "";
  const over = c.tongDiffNV > 0;
  return `<div class="diff-warn-bar no-print" role="alert">⚠️ <strong>Cảnh báo chênh lệch:</strong> tiền NV nộp ${over ? "THỪA" : "THIẾU"} <strong>${fmt(Math.abs(c.tongDiffNV))} đ</strong> so với số phải nộp theo ERP + DV (${fmt(c.tongChot)} đ) — vượt ngưỡng ${fmt(DIFF_WARN_THRESHOLD)} đ. Kiểm tra lại báo cáo ERP / BCCS2 và bảng kê tiền.</div>`;
}
export function summaryDaysInMonth() { return new Date(Date.UTC(currentYear, currentMonth, 0)).getUTCDate(); }
export function summaryVnToday() {
  const vn = vnDateParts(getCloudNowMs());
  return { year: vn.year, month: vn.month, day: vn.day };
}
export function getSummaryDefaultRange() {
  const dim = summaryDaysInMonth();
  const t = summaryVnToday();
  if (t.year === currentYear && t.month === currentMonth) return { from: 1, to: Math.min(Math.max(t.day, 1), dim) };
  return { from: 1, to: dim };
}
export function getSummaryRange() {
  const mk = `${currentYear}-${String(currentMonth).padStart(2, "0")}`;
  if (!summaryRangeSel || summaryRangeSel.mk !== mk) return getSummaryDefaultRange();
  const dim = summaryDaysInMonth();
  let from = Math.min(Math.max(parseInt(summaryRangeSel.from, 10) || 1, 1), dim);
  let to = Math.min(Math.max(parseInt(summaryRangeSel.to, 10) || dim, 1), dim);
  if (from > to) { const x = from; from = to; to = x; }
  return { from, to };
}
export function setSummaryRange(from, to) {
  const mk = `${currentYear}-${String(currentMonth).padStart(2, "0")}`;
  let f = parseInt(from, 10), t = parseInt(to, 10);
  if (!Number.isInteger(f) || !Number.isInteger(t)) { setSummaryRangeSel(null); }
  else { if (f > t) { const x = f; f = t; t = x; } setSummaryRangeSel({ mk, from: f, to: t }); }
  if (typeof renderSummaryPopupContent === "function") renderSummaryPopupContent();
}
export function onSummaryRangeSelect(which, val) {
  const r = getSummaryRange();
  const v = parseInt(val, 10);
  if (which === "from") setSummaryRange(v, Math.max(v, r.to));
  else setSummaryRange(Math.min(v, r.from), v);
}
export function setSummaryRangePreset(kind) {
  const dim = summaryDaysInMonth();
  const def = getSummaryDefaultRange();
  if (kind === "todate") return setSummaryRange(1, def.to);
  if (kind === "today") return setSummaryRange(def.to, def.to);
  if (kind === "month") return setSummaryRange(1, dim);
  setSummaryRangeSel(null);
  renderSummaryPopupContent();
}
export function summaryRangeLabel(r) {
  const mm = String(currentMonth).padStart(2, "0");
  const dim = summaryDaysInMonth();
  if (r.from === r.to) return `ngày ${String(r.from).padStart(2, "0")}/${mm}`;
  if (r.from === 1 && r.to === dim) return `cả tháng ${mm}/${currentYear}`;
  if (r.from === 1) return `lũy kế 01 → ${String(r.to).padStart(2, "0")}/${mm}`;
  return `${String(r.from).padStart(2, "0")} → ${String(r.to).padStart(2, "0")}/${mm}`;
}
export function renderSummaryRangeBar(r) {
  const dim = summaryDaysInMonth();
  const def = getSummaryDefaultRange();
  const opts = sel => Array.from({ length: dim }, (_, k) => k + 1).map(d => `<option value="${d}" ${d === sel ? "selected" : ""}>${String(d).padStart(2, "0")}</option>`).join("");
  const isOn = (f, t) => (r.from === f && r.to === t) ? " is-active" : "";
  const t = summaryVnToday();
  const isCur = t.year === currentYear && t.month === currentMonth;
  return `
    <div class="card summary-range-bar" style="display:flex; flex-wrap:wrap; align-items:center; gap:8px; padding:10px 12px;">
      <strong style="font-size:13px;">📅 Xem tổng:</strong>
      <label style="display:inline-flex; align-items:center; gap:4px; font-size:13px;">Từ ngày
        <select id="summaryRangeFrom" style="width:auto; min-width:64px;" data-act-change="onSummaryRangeSelect('from', this.value)">${opts(r.from)}</select>
      </label>
      <label style="display:inline-flex; align-items:center; gap:4px; font-size:13px;">đến ngày
        <select id="summaryRangeTo" style="width:auto; min-width:64px;" data-act-change="onSummaryRangeSelect('to', this.value)">${opts(r.to)}</select>
      </label>
      <span style="display:inline-flex; flex-wrap:wrap; gap:6px;">
        ${isCur ? `<button type="button" class="btn-white btn-sm fs-min12${isOn(1, def.to)}" style="border:1px solid var(--border);" data-act-click="setSummaryRangePreset('todate')">Lũy kế đến hôm nay</button>
        <button type="button" class="btn-white btn-sm fs-min12${isOn(def.to, def.to)}" style="border:1px solid var(--border);" data-act-click="setSummaryRangePreset('today')">Hôm nay</button>` : ""}
        <button type="button" class="btn-white btn-sm fs-min12${isOn(1, dim)}" style="border:1px solid var(--border);" data-act-click="setSummaryRangePreset('month')">Cả tháng</button>
      </span>
      <span style="font-size:12px; color:var(--muted);">Đang xem: <strong id="summaryRangeLabel">${summaryRangeLabel(r)}</strong> (${r.to - r.from + 1} ngày)</span>
    </div>`;
}
export function renderSummaryView() {
  const range = getSummaryRange();
  let html = renderSummaryViewCore(range);
  const m = ensureMonth();
  let monthHas = false;
  for (let i = range.from; i <= range.to; i++) {
    const di = m.days[i];
    const diSafe = (di && di.note !== undefined && typeof di.note !== "string") ? { ...di, note: "" } : di;
    if (hasSingleDayMeaningfulData(diSafe)) { monthHas = true; break; }
  }
  if (!monthHas) html = html.replace(/<div class="sk-val"([^>]*)>[^<]*đ<\/div>/g, '<div class="sk-val k-empty">Chưa có số liệu</div>');
  return renderSummaryRangeBar(range) + html; // bỏ biểu đồ tiền mặt theo ngày theo yêu cầu
}
export function renderSummaryViewCore(rangeOpt) {
  const range = rangeOpt || { from: 1, to: 31 };
  const m = ensureMonth();
  let sumBM = 0, sumDV = 0, sumNop = 0, sumNopBM = 0, sumNopDV = 0;
  const dayCalcs = {};
  for (let i = range.from; i <= range.to; i++) dayCalcs[i] = calcDay(i);
  const catSums = {};
  [...BM_ROWS, ...DV_ROWS].forEach(r => { catSums[r.key] = 0; });

  for (let i = range.from; i <= range.to; i++) {
    const c = dayCalcs[i];
    if (!c.meta.valid) continue;
    sumBM += c.tongBM;
    sumDV += c.tongDV;
    sumNop += c.tongNopNV;
    // V20.1: tiền đã nộp trước trong ngày (hôm nộp 2 lần) — giấy nộp chỉ in phần còn lại nên cộng riêng.
    sumNopBM += c.nopDayERP || 0;
    sumNopDV += c.nopDayDV || 0;
    // tiền nộp thực tế tách theo bảng chia mệnh giá nộp Bán máy / Dịch vụ của từng ngày
    // ngày đã gộp vào giấy nộp của ngày sau (công nợ N-1) không cộng lần 2.
    // kiểm tra mọi ngày sau trong khoảng đang xem để tránh cộng lặp khi chuỗi gộp kết thúc ngoài khoảng.
    let isCarriedInRange = false;
    for (let j = i + 1; j <= range.to; j++) {
      const cj = dayCalcs[j];
      if (cj && cj.meta.valid && cj.debtMerged && Array.isArray(cj.debtChainAll) && cj.debtChainAll.includes(i)) {
        isCarriedInRange = true;
        break;
      }
    }
    if (!isCarriedInRange) {
      if (c.debtMerged && Array.isArray(c.debtChainAll) && c.debtChainAll.some(pd => pd < range.from)) {
        const inRangeDays = c.debtChainAll.filter(pd => pd >= range.from && pd <= range.to && dayCalcs[pd]?.meta?.valid);
        const inDenoms = Array(9).fill(0);
        let inTargetBM = 0;
        inRangeDays.forEach(pd => {
          const pc = dayCalcs[pd];
          inTargetBM += pc.tongBM || 0;
          for (let k = 0; k < 9; k++) inDenoms[k] += (Number(pc.totalDenoms?.[k]) || 0);
        });
        const inCashSum = inDenoms.reduce((s, cnt, k) => s + cnt * DENOMS[k], 0);
        const inSplitBM = autoSplit(inDenoms, inTargetBM);
        let inBM = inSplitBM.reduce((s, cnt, k) => s + cnt * DENOMS[k], 0);
        let inDV = inCashSum - inBM;
        const poolSum = (Array.isArray(c.splitPool) ? c.splitPool : []).reduce((s, cnt, k) => s + (Number(cnt) || 0) * DENOMS[k], 0);
        const remCash = poolSum - (c.sumSplitBM || 0) - (c.sumSplitDV || 0);
        if (remCash > 0) {
          const assignedTarget = Math.max(0, inCashSum - Math.min(remCash, inCashSum));
          inBM = Math.min(inBM, assignedTarget);
          inDV = Math.max(0, assignedTarget - inBM);
        } else if (remCash < 0) {
          inDV -= remCash;
        }
        sumNopBM += inBM;
        sumNopDV += inDV;
      } else {
        sumNopBM += c.sumSplitBM || 0;
        sumNopDV += c.sumSplitDV || 0;
      }
    }
    const d = m.days[i];
    [...BM_ROWS, ...DV_ROWS].forEach(r => {
      const rowTotal = (Array.isArray(d?.vals?.[r.key]) ? d.vals[r.key] : []).reduce((a, b) => a + (Number(b) || 0), 0);
      catSums[r.key] += rowTotal;
    });
  }

  // ONEPAY chuyển xuống nhóm "Trả Góp" cùng Trả Góp Tài Chính
  const TRAGOP_KEYS = ["onepay", "tragop_taichinh"];
  const cardKeys = CARD_RULES.map(r => r.key).filter(k => !TRAGOP_KEYS.includes(k));
  const otherBMKeys = ["thukhac_erp", "giamtru_erp"];
  const totalCard = cardKeys.reduce((s, k) => s + (catSums[k] || 0), 0);
  const totalTraGop = TRAGOP_KEYS.reduce((s, k) => s + (catSums[k] || 0), 0);

  const labelByKey = {};
  [...BM_ROWS, ...DV_ROWS].forEach(r => { labelByKey[r.key] = r.label; });

  return `
    <div class="card">
      <div class="card-title">
        <span>📈 Chỉ số tổng hợp — ${summaryRangeLabel(range)}</span>
        <button type="button" class="btn-white btn-sm admin-only-ui" style="border:1px solid var(--border);" data-act-click="closeSummaryPopup(); openMonthSettingsModal()">⚙️ Cài đặt đầu tháng</button>
      </div>
      <div class="summary-kpi-grid" style="margin-top:0;">
        <div class="summary-kpi-item" style="background:#f0fdf4; border-color:#86efac;">
          <div class="sk-lbl">Tiền mặt nộp bán máy</div>
          <div class="sk-val" style="color:#15803d;">${fmt(sumNopBM)} đ</div>
        </div>
        <div class="summary-kpi-item" style="background:#f0fdf4; border-color:#86efac;">
          <div class="sk-lbl">Tiền mặt nộp dịch vụ</div>
          <div class="sk-val" style="color:#15803d;">${fmt(sumNopDV)} đ</div>
        </div>
        <div class="summary-kpi-item">
          <div class="sk-lbl">Tổng doanh thu ERP</div>
          <div class="sk-val">${fmt(catSums.erp)} đ</div>
        </div>
        <div class="summary-kpi-item" style="background:#faf5ff; border-color:#e9d5ff;">
          <div class="sk-lbl">Trả Góp (ONEPAY + Tài chính)</div>
          <div class="sk-val" style="color:#7e22ce;">${fmt(totalTraGop)} đ</div>
        </div>
        <div class="summary-kpi-item" style="background:#eff6ff; border-color:#bfdbfe;">
          <div class="sk-lbl">VNPay (+ VNP-ONLINE)</div>
          <div class="sk-val" style="color:#1d4ed8;">${fmt((catSums.vnpay || 0) + (catSums.vnp_online || 0))} đ</div>
        </div>
        <div class="summary-kpi-item" style="background:#eff6ff; border-color:#bfdbfe;">
          <div class="sk-lbl">Payoo (+ Trả góp Payoo Online)</div>
          <div class="sk-val" style="color:#1d4ed8;">${fmt((catSums.payoo || 0) + (catSums.tragop_payoo_online || 0))} đ</div>
        </div>
        <div class="summary-kpi-item" style="background:#eff6ff; border-color:#bfdbfe;">
          <div class="sk-lbl">MB QR Code (+ Online)</div>
          <div class="sk-val" style="color:#1d4ed8;">${fmt((catSums.mb_qr_code || 0) + (catSums.mb_qr_online || 0))} đ</div>
        </div>
      </div>
      ${Math.abs(sumNop - sumNopBM - sumNopDV) > 0 ? `<div class="diff-warn-bar" style="margin-top:8px;">⚠️ Còn <strong>${fmt(sumNop - sumNopBM - sumNopDV)} đ</strong> tiền NV nộp chưa chia vào Bán máy / Dịch vụ (cột "Còn lại" ở bảng chia mệnh giá các ngày).</div>` : ""}
    </div>

    <div class="card">
      <div class="card-title"><span>📋 Tổng hợp chi tiết thanh toán thẻ &amp; các hạng mục khác — ${summaryRangeLabel(range)}</span></div>
      <table>
        <thead>
          <tr>
            <th class="left">Hạng mục</th>
            <th style="width:180px;">Tổng tiền (VNĐ)</th>
          </tr>
        </thead>
        <tbody>
          <tr><td colspan="2" class="row-sec">1. Thanh toán thẻ / không tiền mặt (${cardKeys.length} nhóm)</td></tr>
          ${cardKeys.map(k => `
            <tr>
              <td class="left">${labelByKey[k]}</td>
              <td><strong>${fmt(catSums[k])}</strong></td>
            </tr>
          `).join("")}
          <tr class="row-highlight">
            <td class="left">Tổng thanh toán thẻ (${cardKeys.length} nhóm)</td>
            <td>${fmt(totalCard)}</td>
          </tr>

          <tr><td colspan="2" class="row-sec">2. Trả Góp</td></tr>
          ${TRAGOP_KEYS.map(k => `
            <tr>
              <td class="left">${labelByKey[k]}</td>
              <td><strong>${fmt(catSums[k])}</strong></td>
            </tr>
          `).join("")}
          <tr class="row-highlight">
            <td class="left">Tổng Trả Góp</td>
            <td>${fmt(totalTraGop)}</td>
          </tr>

          <tr><td colspan="2" class="row-sec">3. Các hạng mục bán máy khác</td></tr>
          ${otherBMKeys.map(k => `
            <tr>
              <td class="left">${labelByKey[k]}</td>
              <td>${fmt(catSums[k])}</td>
            </tr>
          `).join("")}

          <tr><td colspan="2" class="row-sec">4. Các hạng mục dịch vụ (DV 098)</td></tr>
          ${DV_ROWS.map(r => `
            <tr>
              <td class="left">${r.label}</td>
              <td>${fmt(catSums[r.key])}</td>
            </tr>
          `).join("")}
        </tbody>
      </table>
    </div>
  `;
}

export function renderStaffSettingsView() {
  const m = ensureMonth();
  const locked = (isStaffProtected() || isStaffCloudAccount()) && !staffConfigUnlocked && !hasFullManagerPrivilege();
  return `
    <div class="card">
      <div class="card-title">
        <span>Nhân sự (đồng bộ 31 ngày &amp; nạp báo cáo tự động)</span>
        <div style="display:flex; gap:6px; flex-wrap:wrap;">
          ${(!isStaffCloudAccount() && isStaffProtected()) ? (
            (staffConfigUnlocked || isManagerSessionActive())
              ? `<button class="btn-dark btn-sm" data-act-click="lockStaffConfig()">🔒 Khóa sửa</button>`
              : `<button class="btn-blue btn-sm" data-act-click="openStaffUnlockModal()">🔓 Mở khóa sửa</button>`
          ) : ""}
          <button class="btn-amber btn-sm admin-only-ui" data-act-click="openStaffPwModal()">${isStaffProtected() ? "🔑 Đổi MK nhân sự" : "🔒 Đặt MK nhân sự"}</button>
        </div>
      </div>
      ${locked ? `
        <div style="margin-bottom:10px; padding:8px 12px; background:#fef3c7; color:#92400e; border:1px solid #fcd34d; border-radius:6px; font-size:13px; font-weight:600;">
          ${isStaffCloudAccount()
            ? "🛡️ Đang ở chế độ <strong>Nhân viên quầy</strong> (chỉ xem danh sách nhân sự). Đăng nhập bằng tài khoản Firebase Quản lý để chỉnh sửa."
            : "🔒 Đang khóa chỉnh sửa danh sách nhân sự. Bấm <strong>[🔓 Mở khóa sửa]</strong> (hoặc nút <strong>🔑 Mở khóa QL 15p</strong>) để chỉnh sửa tên, mã NV ERP hoặc User BCCS2. Nút <strong>👥</strong> xem ai làm ngày nào trong tháng."}
        </div>
      ` : `
        <div style="margin-bottom:10px; padding:8px 12px; background:#eff6ff; color:#1e40af; border:1px solid #bfdbfe; border-radius:6px; font-size:13px;">
          💡 Danh sách nhân sự được <strong>lưu riêng độc lập theo từng tháng</strong> (đang chỉnh riêng cho <strong>Tháng ${String(currentMonth).padStart(2, "0")}/${currentYear}</strong> — đổi nhân sự tháng này hoàn toàn KHÔNG ảnh hưởng tên hay số liệu tra soát của các tháng trước; các tháng sau sẽ tự kế thừa danh sách mới nhất). Có người <strong>nghỉ / người mới vào thay giữa tháng</strong>: bấm nút <strong>👥</strong> ở STT đó.
        </div>
      `}
      <table>
        <thead>
          <tr>
            <th style="width:52px;">STT</th>
            <th style="width:155px;">Tên trên bảng</th>
            <th style="width:130px;">Mã NV ERP (6 số)</th>
            <th class="left">User / Tên BCCS2</th>
            <th style="width:64px;" title="Đổi người giữa tháng / xem ai làm ngày nào">Đổi người</th>
          </tr>
        </thead>
        <tbody>
          ${m.staff.map((st, idx) => {
            const cls = locked ? "staff-locked" : "yellow-input";
            const dis = locked ? "disabled" : "";
            return `
            <tr>
              <td class="center"><strong>${idx + 1}</strong></td>
              <td><input type="text" class="${cls}" ${dis} value="${escXml(st.name)}" data-act-change="updStaffCfg(${idx},'name',this.value)" /></td>
              <td><input type="text" class="${cls}" ${dis} value="${escXml(isStaffCloudAccount() ? ((st.erpCode || (Array.isArray(st.erpHashes) && st.erpHashes.length)) ? '••••••' : '') : st.erpCode)}" data-act-change="updStaffCfg(${idx},'erpCode',this.value)" /></td>
              <td><input type="text" class="${cls}" ${dis} value="${escXml(st.bccs)}" data-act-change="updStaffCfg(${idx},'bccs',this.value)" /></td>
              <td class="center">${isStaffCloudAccount() ? "" : `<button type="button" class="btn-white btn-sm staff-slot-btn" data-slot="${idx}" title="Đổi người / Lịch sử STT ${idx + 1}" data-act-click="openStaffSlotModal(${idx})">👥</button>`}</td>
            </tr>`;
          }).join("")}
        </tbody>
      </table>
    </div>
  `;
}

export function unlockMonthSettingsEdit() {
  requireStaffPwForCloud(`Mở khóa chỉnh sửa Cài đặt đầu tháng ${String(currentMonth).padStart(2, "0")}/${currentYear}`, () => {
    setMonthSettingsUnlocked(true);
    renderMonthSettingsContent();
  });
}

export function renderMonthSettingsView() {
  const m = ensureMonth();
  const locked = (isStaffProtected() || isStaffCloudAccount()) && !monthSettingsUnlocked && !hasFullManagerPrivilege();
  const cls = locked ? "staff-locked" : "yellow-input";
  const dis = locked ? "disabled" : "";
  return `
    ${locked ? `
      <div style="margin-bottom:10px; padding:8px 10px; background:#fef3c7; color:#92400e; border:1px solid #fcd34d; border-radius:6px; font-size:13px; font-weight:600; display:flex; justify-content:space-between; align-items:center; gap:8px; flex-wrap:wrap;">
        <span>🔒 Đang khóa để tránh sửa nhầm tồn đầu tháng &amp; ngày lễ làm lệch công nợ cả 31 ngày.</span>
        <button type="button" class="btn-blue btn-sm" data-act-click="unlockMonthSettingsEdit()">🔓 Mở khóa sửa</button>
      </div>
    ` : ""}
    <div style="display:grid; grid-template-columns: repeat(auto-fit, minmax(220px, 1fr)); gap:12px;">
      <div class="pw-field-group" style="margin-bottom:0;">
        <label>Mặc định sáng Thứ 7 có nộp tiền?</label>
        <select class="${cls}" ${dis} data-act-change="updMonthCfg('defaultSatSubmit',this.value)">
          <option value="Có" ${m.defaultSatSubmit==="Có"?"selected":""}>Có nộp</option>
          <option value="Không" ${m.defaultSatSubmit==="Không"?"selected":""}>Không nộp (dồn công nợ sang CN)</option>
        </select>
      </div>
      <div class="pw-field-group" style="margin-bottom:0;">
        <label>Ngày nghỉ lễ trong tháng (cách nhau dấu phẩy):</label>
        <input type="text" class="${cls}" ${dis} value="${escXml(m.holidays.join(', '))}" placeholder="VD: 1, 2, 30" data-act-change="updHolidays(this.value)" />
      </div>
      <div class="pw-field-group" style="margin-bottom:0;">
        <label>Tồn tháng trước ERP:</label>
        <input type="text" inputmode="decimal" data-calc="1" data-raw="${Math.round(Number(m.prevERP)||0)}" draggable="false" class="${cls} calc-input" ${dis} placeholder="0" value="${fmt(m.prevERP)}" data-act-change="updMonthCfgMoney('prevERP',this.value,this)" />
      </div>
      <div class="pw-field-group" style="margin-bottom:0;">
        <label>Tồn tháng trước DV 098:</label>
        <input type="text" inputmode="decimal" data-calc="1" data-raw="${Math.round(Number(m.prevDV)||0)}" draggable="false" class="${cls} calc-input" ${dis} placeholder="0" value="${fmt(m.prevDV)}" data-act-change="updMonthCfgMoney('prevDV',this.value,this)" />
      </div>
    </div>
    <div style="margin-top:10px; display:flex; align-items:center; justify-content:space-between; gap:8px; flex-wrap:wrap;">
      <button type="button" class="btn-amber btn-sm" ${dis} data-act-click="autoPullPrevMonthDebt()" title="Tự động đọc tổng công nợ ngày cuối cùng của tháng trước để điền vào Tồn tháng trước ERP &amp; DV 098">⚡ Tự lấy tồn cuối tháng trước</button>
      <span style="font-size:11.5px; color:var(--muted);">Áp dụng cho cả <strong>Tháng ${String(currentMonth).padStart(2, "0")}/${currentYear}</strong></span>
    </div>
  `;
}

export function renderMonthSettingsContent() {
  const titleEl = document.getElementById("monthSettingsTitle");
  const box = document.getElementById("monthSettingsContent");
  if (!box) return;
  if (titleEl) titleEl.textContent = `⚙️ CÀI ĐẶT ĐẦU THÁNG — ${String(currentMonth).padStart(2, "0")}/${currentYear}`;
  setHtml(box, renderMonthSettingsView());
}

export function openMonthSettingsModal() {
  if (blockIfStaffCloudAccount("Mở Cài đặt đầu tháng")) return;
  flushActiveInputBeforeAction();
  const sumEl = document.getElementById("summaryPopupBackdrop");
  if (sumEl) sumEl.classList.remove("open");
  const staffEl = document.getElementById("staffPopupBackdrop");
  if (staffEl && staffEl.classList.contains("open")) {
    if (!isManagerSessionActive()) setStaffConfigUnlocked(false);
    staffEl.classList.remove("open");
  }
  renderMonthSettingsContent();
  document.getElementById("monthSettingsModal").classList.add("open");
  renderTabs();
}

export function closeMonthSettingsModal() {
  if (!isManagerSessionActive()) setMonthSettingsUnlocked(false);
  document.getElementById("monthSettingsModal").classList.remove("open");
  renderTabs();
}

export function openStaffSettingsPopup() {
  if (blockIfStaffCloudAccount("Xem danh sách nhân sự")) return;
  flushActiveInputBeforeAction();
  const sumEl = document.getElementById("summaryPopupBackdrop");
  if (sumEl) sumEl.classList.remove("open");
  document.getElementById("staffPopupBackdrop").classList.add("open");
  renderStaffPopupContent();
  renderTabs();
}

export function closeStaffSettingsPopup() {
  if (!isManagerSessionActive()) setStaffConfigUnlocked(false);
  document.getElementById("staffPopupBackdrop").classList.remove("open");
  renderTabs();
}

export function renderStaffPopupContent() {
  const titleEl = document.getElementById("staffPopupTitle");
  const box = document.getElementById("staffPopupContent");
  if (!box) return;
  if (titleEl) {
    titleEl.textContent = `👥 NHÂN SỰ — Tháng ${String(currentMonth).padStart(2, "0")}/${currentYear}`;
  }
  setHtml(box, renderStaffSettingsView());
}

export function openSummaryPopup() {
  if (blockIfStaffCloudAccount("Xem Tổng hợp cả tháng (số liệu của mọi nhân viên)")) return;
  flushActiveInputBeforeAction();
  const staffEl = document.getElementById("staffPopupBackdrop");
  if (staffEl && staffEl.classList.contains("open")) {
    if (!isManagerSessionActive()) setStaffConfigUnlocked(false);
    staffEl.classList.remove("open");
  }
  document.getElementById("summaryPopupBackdrop").classList.add("open");
  renderSummaryPopupContent();
  renderTabs();
}

export function closeSummaryPopup() {
  document.getElementById("summaryPopupBackdrop").classList.remove("open");
  renderTabs();
}

export function renderSummaryPopupContent() {
  const titleEl = document.getElementById("summaryPopupTitle");
  const box = document.getElementById("summaryPopupContent");
  if (!box) return;
  if (titleEl) {
    titleEl.textContent = `📊 TỔNG THÁNG — Tháng ${String(currentMonth).padStart(2, "0")}/${currentYear}`;
  }
  setHtml(box, renderSummaryView());
}

// ==================== SANG THÁNG MỚI — HỎI QUẢN LÝ NHÂN SỰ CÓ THAY ĐỔI KHÔNG ====================
export function getPrevMonthWithStaff(mk) {
  const keys = Object.keys(db || {}).filter(k => /^\d{4}-\d{2}$/.test(k) && k < mk && db[k] && Array.isArray(db[k].staff) && db[k].staff.length === 9).sort();
  return keys.length ? keys[keys.length - 1] : null;
}
export function realNowMonthKey() {
  return vnDateParts(getCloudNowMs()).mk;
}
export function staffSig(st) { return st ? `${normalizeStr(st.name || "")}|${String(st.erpCode || "").trim()}|${String(st.bccs || "").trim()}` : ""; }
export function needMonthStaffReview() {
  if (isRealStaffAccount() || isStaffCloudAccount() || managerPreviewStaffMode) return false;
  if (document.body.classList.contains("app-locked") || document.body.classList.contains("cloud-gate-locked")) return false;
  const mk = getMonthKey();
  if (mk < realNowMonthKey()) return false;            // không hỏi lại các tháng cũ
  const m = db[mk]; if (!m || Number(m.staffReviewedAt) > 0) return false;
  if (!getPrevMonthWithStaff(mk)) return false;        // tháng đầu tiên dùng app: không có gì để chép
  try { if (sessionStorage.getItem(STAFF_REVIEW_SNOOZE_KEY) === mk) return false; } catch (e) { swallow(e, "07-summary-settings-views:489"); }
  return true;
}
export function scheduleMonthStaffReview() {
  clearTimeout(staffReviewTimer);
  const el = document.getElementById("monthStaffReviewModal");
  if (el && el.classList.contains("open") && !needMonthStaffReview()) el.classList.remove("open");
  if (!needMonthStaffReview()) return;
  // chờ Cloud kịp tải nhân sự (nếu QL khác đã xác nhận trên máy khác thì không hỏi nữa)
  setStaffReviewTimer(setTimeout(() => { if (needMonthStaffReview()) openMonthStaffReviewModal(); }, typeof cloudUser !== "undefined" && cloudUser ? 2500 : 600));
}
export function openMonthStaffReviewModal() {
  const mk = getMonthKey(); const m = ensureMonth(); const pk = getPrevMonthWithStaff(mk);
  if (!pk) return;
  const prev = db[pk].staff; const [py, pm] = pk.split("-"); const [cy, cm] = mk.split("-");
  const rows = []; let diffCount = 0;
  for (let i = 0; i < 9; i++) {
    const a = prev[i], b = m.staff[i];
    const used = isConfiguredSlot(a) || isConfiguredSlot(b);
    if (!used) continue;
    const same = staffSig(a) === staffSig(b);
    if (!same) diffCount++;
    const show = isConfiguredSlot(b) ? b : a;
    rows.push(`<tr${same ? "" : ' class="msr-diff"'}><td>#${i + 1}</td><td><strong>${escXml(show.name || "")}</strong>${same ? "" : `<br><small>Tháng ${+pm}: ${escXml(a?.name || "—")}</small>`}</td><td>${escXml(String(show.erpCode || "—"))}</td><td>${escXml(String(show.bccs || "—"))}</td></tr>`);
  }
  let el = document.getElementById("monthStaffReviewModal");
  if (!el) {
    el = document.createElement("div"); el.id = "monthStaffReviewModal"; el.className = "modal-backdrop no-print";
    document.body.appendChild(el);
  }
  setHtml(el, `<div class="modal" style="max-width:560px;">
    <h3 style="margin:0 0 4px; color:#1d4ed8;">🗓️ Sang tháng ${+cm}/${cy} — Nhân sự có thay đổi không?</h3>
    <p style="margin:0 0 10px; font-size:13px; color:#475569;">App đã ${diffCount ? "chép" : "tự chép"} danh sách nhân sự từ <strong>tháng ${+pm}/${py}</strong>. Kiểm tra nhanh rồi chọn bên dưới.${diffCount ? ` <span style="color:#b45309; font-weight:700;">⚠ ${diffCount} người đang khác tháng ${+pm}.</span>` : ""}</p>
    <div style="max-height:46vh; overflow:auto; border:1px solid var(--border); border-radius:8px;">
      <table class="msr-table"><thead><tr><th>#</th><th>Tên</th><th>Mã ERP</th><th>User BCCS2</th></tr></thead><tbody>${rows.join("") || `<tr><td colspan="4" style="text-align:center; color:#94a3b8;">Chưa có nhân sự</td></tr>`}</tbody></table>
    </div>
    <div class="msr-actions">
      <button type="button" class="btn-green" data-act-click="confirmMonthStaffSame()">✅ ${diffCount ? `Dùng lại đúng nhân sự tháng ${+pm}` : `Không đổi — dùng như tháng ${+pm}`}</button>
      <button type="button" class="btn-blue" data-act-click="confirmMonthStaffEdit()">✏️ Có thay đổi — sửa nhân sự</button>
      <button type="button" class="btn-white" style="border:1px solid var(--border);" data-act-click="snoozeMonthStaffReview()">Để sau</button>
    </div>
  </div>`);
  el.classList.add("open");
}
export function markMonthStaffReviewed() {
  const m = ensureMonth(); m.staffReviewedAt = Date.now();
  saveDB(`${getMonthKey()}/meta`);
  const el = document.getElementById("monthStaffReviewModal"); if (el) el.classList.remove("open");
}
export function confirmMonthStaffSame() {
  const mk = getMonthKey(); const m = ensureMonth(); const pk = getPrevMonthWithStaff(mk);
  if (pk) {
    const changed = db[pk].staff.some((st, i) => staffSig(st) !== staffSig(m.staff[i]));
    if (changed) m.staff = JSON.parse(JSON.stringify(db[pk].staff));
  }
  markMonthStaffReviewed();
  renderTabs && renderTabs(); renderApp();
  showQuickToast(`✅ Đã giữ nguyên nhân sự như tháng trước cho tháng ${+mk.split("-")[1]}`);
}
export function confirmMonthStaffEdit() {
  markMonthStaffReviewed();
  openStaffSettingsPopup();
}
export function snoozeMonthStaffReview() {
  try { sessionStorage.setItem(STAFF_REVIEW_SNOOZE_KEY, getMonthKey()); } catch (e) { swallow(e, "07-summary-settings-views:553"); }
  const el = document.getElementById("monthStaffReviewModal"); if (el) el.classList.remove("open");
  showQuickToast("⏰ Sẽ hỏi lại lần mở app sau — sửa nhân sự: 🛠️ Tính năng → Cài đặt tháng → Nhân sự");
}
