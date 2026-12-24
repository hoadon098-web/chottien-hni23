// @chunk admin
// Bảng Nhân sự và Cài đặt đầu tháng. V25.4: tách khỏi khối chính (app-core.js), chỉ tải khi cần.
import { blockIfStaffCloudAccount, hasFullManagerPrivilege, isManagerSessionActive } from "../core/manager-guard.js";
import { currentMonth, currentYear } from "../state/core.js";
import { emitSignal } from "../core/signals.js";
import { ensureMonth } from "../core/02-month-day-calc.js";
import { escXml } from "../core/ui-toast.js";
import { flushActiveInputBeforeAction } from "../core/active-input.js";
import { fmt } from "../pure/format-vn.js";
import { isStaffCloudAccount } from "../core/session-role.js";
import { isStaffProtected } from "../core/staff-protect.js";
import { monthSettingsUnlocked, setMonthSettingsUnlocked } from "../state/session.js";
import { mustEl } from "../core/dom.js";
import { requireStaffPwForCloud } from "../core/cloud-action-pw.js";
import { setHtml } from "../core/safe-html.js";
import { setStaffConfigUnlocked, staffConfigUnlocked } from "../state/app-lock.js";

export function renderStaffSettingsView() {
  const m = ensureMonth();
  const locked = (isStaffProtected() || isStaffCloudAccount()) && !staffConfigUnlocked && !hasFullManagerPrivilege();
  return `
    <div class="card">
      <div class="card-title">
        <span>Nhân sự (đồng bộ 31 ngày &amp; nạp báo cáo tự động)</span>
        <div class="u-d-flex_g-6px_fw-wrap">
          ${(!isStaffCloudAccount() && isStaffProtected()) ? (
            (staffConfigUnlocked || isManagerSessionActive())
              ? `<button class="btn-dark btn-sm" data-act-click="lockStaffConfig()">🔒 Khóa sửa</button>`
              : `<button class="btn-blue btn-sm" data-act-click="openStaffUnlockModal()">🔓 Mở khóa sửa</button>`
          ) : ""}
          <button class="btn-amber btn-sm admin-only-ui" data-act-click="openStaffPwModal()">${isStaffProtected() ? "🔑 Đổi MK nhân sự" : "🔒 Đặt MK nhân sự"}</button>
        </div>
      </div>
      ${locked ? `
        <div class="u-mb-10px_p-8px-12px_b-fef-4102">
          ${isStaffCloudAccount()
            ? "🛡️ Đang ở chế độ <strong>Nhân viên quầy</strong> (chỉ xem danh sách nhân sự). Đăng nhập bằng tài khoản Firebase Quản lý để chỉnh sửa."
            : "🔒 Đang khóa chỉnh sửa danh sách nhân sự. Bấm <strong>[🔓 Mở khóa sửa]</strong> (hoặc nút <strong>🔑 Mở khóa QL 15p</strong>) để chỉnh sửa tên, mã NV ERP hoặc User BCCS2. Nút <strong>👥</strong> xem ai làm ngày nào trong tháng."}
        </div>
      ` : `
        <div class="u-mb-10px_p-8px-12px_b-eff-9129">
          💡 Danh sách nhân sự được <strong>lưu riêng độc lập theo từng tháng</strong> (đang chỉnh riêng cho <strong>Tháng ${String(currentMonth).padStart(2, "0")}/${currentYear}</strong> — đổi nhân sự tháng này hoàn toàn KHÔNG ảnh hưởng tên hay số liệu tra soát của các tháng trước; các tháng sau sẽ tự kế thừa danh sách mới nhất). Có người <strong>nghỉ / người mới vào thay giữa tháng</strong>: bấm nút <strong>👥</strong> ở STT đó.
        </div>
      `}
      <table>
        <thead>
          <tr>
            <th class="u-w-52px">STT</th>
            <th class="u-w-155px">Tên trên bảng</th>
            <th class="u-w-130px">Mã NV ERP (6 số)</th>
            <th class="left">User / Tên BCCS2</th>
            <th class="u-w-64px" title="Đổi người giữa tháng / xem ai làm ngày nào">Đổi người</th>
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
      <div class="u-mb-10px_p-8px-10px_b-fef-0d75">
        <span>🔒 Đang khóa để tránh sửa nhầm tồn đầu tháng &amp; ngày lễ làm lệch công nợ cả 31 ngày.</span>
        <button type="button" class="btn-blue btn-sm" data-act-click="unlockMonthSettingsEdit()">🔓 Mở khóa sửa</button>
      </div>
    ` : ""}
    <div class="u-d-grid_gtc-repeat-auto-f-aaef">
      <div class="pw-field-group u-mb-0">
        <label for="cfgSatSubmit">Mặc định sáng Thứ 7 có nộp tiền?</label>
        <select id="cfgSatSubmit" class="${cls}" ${dis} data-act-change="updMonthCfg('defaultSatSubmit',this.value)">
          <option value="Có" ${m.defaultSatSubmit==="Có"?"selected":""}>Có nộp</option>
          <option value="Không" ${m.defaultSatSubmit==="Không"?"selected":""}>Không nộp (dồn công nợ sang CN)</option>
        </select>
      </div>
      <div class="pw-field-group u-mb-0">
        <label>Ngày nghỉ lễ trong tháng (cách nhau dấu phẩy):</label>
        <input type="text" class="${cls}" ${dis} value="${escXml((m.holidays || []).join(', '))}" placeholder="VD: 1, 2, 30" data-act-change="updHolidays(this.value)" />
      </div>
      <div class="pw-field-group u-mb-0">
        <label>Tồn tháng trước ERP:</label>
        <input type="text" inputmode="decimal" data-calc="1" data-raw="${Math.round(Number(m.prevERP)||0)}" draggable="false" class="${cls} calc-input" ${dis} placeholder="0" value="${fmt(m.prevERP)}" data-act-change="updMonthCfgMoney('prevERP',this.value,this)" />
      </div>
      <div class="pw-field-group u-mb-0">
        <label>Tồn tháng trước DV 098:</label>
        <input type="text" inputmode="decimal" data-calc="1" data-raw="${Math.round(Number(m.prevDV)||0)}" draggable="false" class="${cls} calc-input" ${dis} placeholder="0" value="${fmt(m.prevDV)}" data-act-change="updMonthCfgMoney('prevDV',this.value,this)" />
      </div>
    </div>
    <div class="u-mt-10px_d-flex_ai-center-f193">
      <button type="button" class="btn-amber btn-sm" ${dis} data-act-click="autoPullPrevMonthDebt()" title="Tự động đọc tổng công nợ ngày cuối cùng của tháng trước để điền vào Tồn tháng trước ERP &amp; DV 098">⚡ Tự lấy tồn cuối tháng trước</button>
      <span class="u-fs-11_5px_c-muted">Áp dụng cho cả <strong>Tháng ${String(currentMonth).padStart(2, "0")}/${currentYear}</strong></span>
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
  mustEl("monthSettingsModal").classList.add("open");
  emitSignal("renderTabs");
}

export function openStaffSettingsPopup() {
  if (blockIfStaffCloudAccount("Xem danh sách nhân sự")) return;
  flushActiveInputBeforeAction();
  const sumEl = document.getElementById("summaryPopupBackdrop");
  if (sumEl) sumEl.classList.remove("open");
  mustEl("staffPopupBackdrop").classList.add("open");
  renderStaffPopupContent();
  emitSignal("renderTabs");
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
