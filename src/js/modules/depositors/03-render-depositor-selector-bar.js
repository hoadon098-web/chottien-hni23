// V22.1: tách từ 03-depositors-mb-slip.js để các module không còn vòng phụ thuộc (bỏ cổng core/ports.js).
// Gồm: getSelectedDepositor, updDepositor, renderDepositorSelectorBar, renderMbSlipPrintPage (bảng thêm / sửa người nộp ở 04-depositor-manager.js)
import { DENOMS } from "../pure/app-constants.js";
import { mbLogoSrc } from "../core/mb-logo.js";
import { MB_SLIP_DETAIL } from "../pure/app-keys.js";
import { clampDenomQty, hasOwn } from "../pure/data-sanitize.js";
import { DEFAULT_HNI23_FULL_ADDR } from "../pure/deposit-split.js";
import { formatDateHeadingVN, numberToVietnameseWords } from "../pure/format-vn.js";
import { blockIfStaffCloudAccount } from "../core/manager-guard.js";
import { getMonthKey } from "../core/01-core-dialogs-state.js";
import { saveDB } from "../core/01-save-db.js";
import { ensureMonth } from "../core/02-month-day-calc.js";
import { getAllDepositorsMap } from "../core/custom-depositors.js";
import { isStaffCloudAccount } from "../core/session-role.js";
import { emitSignal } from "../core/signals.js";
import { escXml } from "../core/ui-toast.js";

export function getSelectedDepositor() {
  const m = ensureMonth();
  const all = getAllDepositorsMap();
  const key = (m.depositorKey && hasOwn(all, m.depositorKey)) ? m.depositorKey : "toan";
  return all[key];
}

/** @param {number | string} val */
export function updDepositor(val) {
  if (blockIfStaffCloudAccount("Thay đổi Người nộp tiền ngân hàng MB")) { emitSignal("render"); return; }
  const m = ensureMonth();
  const all = getAllDepositorsMap();
  const nextKey = (typeof val === "string" && hasOwn(all, val)) ? val : "toan";
  if (m.depositorKey === nextKey) return;
  emitSignal("undoPoint", `Đổi người nộp tiền MB`, null, "meta");
  m.depositorKey = nextKey;
  saveDB(`${getMonthKey()}/meta`);
  emitSignal("render");
}

export function renderDepositorSelectorBar() {
  const dep = getSelectedDepositor();
  const allDeps = Object.values(getAllDepositorsMap());
  const isStaff = isStaffCloudAccount();
  const depDis = isStaff ? "disabled" : "";
  const missing = !dep.idNo || !dep.issuedDate;
  // CCCD / ngày cấp nhập trong hộp [✏️ Thêm / Sửa] — ở đây chỉ hiện tóm tắt (NV không thấy CCCD)
  const idSummary = isStaff ? "" : (missing
    ? `<span class="dep-id-sum is-missing">⚠ Chưa có CCCD / ngày cấp — bấm ✏️ Thêm / Sửa để nhập</span>`
    : ""); // không hiện CCCD / ngày cấp / SĐT — chỉ cần chọn người nộp
  return `
    <div class="depositor-bar no-print">
      <label for="selDepositor">👤 Người nộp tiền:</label>
      <select id="selDepositor" ${depDis} data-act-change="updDepositor(this.value)">
        ${allDeps.map(item => `<option value="${escXml(item.id)}" ${dep.id === item.id ? "selected" : ""}>${escXml(item.fullNameVN)}</option>`).join("")}
      </select>
      <button type="button" class="btn-white btn-sm admin-only-ui u-b-1px-solid-cbd5e1_c-1d4ed8" data-act-click="openDepositorManagerModal(true)" title="Nhập / sửa CCCD, ngày cấp, nơi cấp, SĐT, địa chỉ của người nộp tiền">✏️ Thêm / Sửa</button>
      ${idSummary}
    </div>
  `;
}

/** @param {{ kind: any; dateStr: unknown; splitArr: number[]; sumAmount: unknown }} opts */
export function renderMbSlipPrintPage({ kind, dateStr, splitArr, sumAmount }) {
  const dep = getSelectedDepositor();
  const isBM = (kind === "bm");
  const receiverName = isBM
    ? "CÔNG TY TNHH MTV TỔNG CÔNG TY TM VÀ XNK VIETTEL"
    : "TTKD THIET BI SO - CN CT TNHH MTV TCT TM VA XNK VIETTEL";
  const accountNo = isBM ? "VACXNKVT2HNI23" : "8151185191557";
  const bankName = isBM ? "NH TMCP Quân Đội CN Hoàng Quốc Việt" : "Ngân hàng TMCP Quân Đội CN Hoàng Quốc Việt";
  /** @param {number} n */
  const enNum = n => (Math.round(Number(n) || 0)).toLocaleString("en-US");
  const safeSplit = Array.from({ length: 9 }, (_, i) => clampDenomQty(Array.isArray(splitArr) ? splitArr[i] : 0));
  const sum = DENOMS.reduce((acc, den, i) => acc + den * safeSplit[i], 0) || Math.round(Number(sumAmount) || 0);
  const totalQty = safeSplit.reduce((acc, q) => acc + q, 0);
  const addr = String(dep.fullAddressVN || DEFAULT_HNI23_FULL_ADDR).replace(/^HNI23 - HNI, P,/, "HNI23 - HNI , P,");
  return `
    <div class="mbx-page" aria-hidden="true">
      <div class="mbx-left">
        <div class="mbx-head">
          <img class="mbx-logo" src="${mbLogoSrc()}" alt="MB" />
          <div class="mbx-title">
            <div class="mbx-t1">GIẤY NỘP TIỀN</div>
            <div class="mbx-t2">(Deposit Slip)</div>
            <div class="mbx-t3">${escXml(formatDateHeadingVN(dateStr))}</div>
          </div>
        </div>
        <div class="mbx-sec">THÔNG TIN NGƯỜI NỘP <i>(Depositor):</i></div>
        <div class="mbx-ln">Người nộp tiền <i>(Depositor):</i> ${escXml(dep.fullNameVN || "")}</div>
        <div class="mbx-ln">CMT/HC <i>(ID/PCC No):</i> ${escXml(dep.idNo || "")}&nbsp;&nbsp; Ngày cấp <i>(Date):</i> ${escXml(dep.issuedDate || "")}</div>
        <div class="mbx-ln mbx-2col"><div>Nơi cấp <i>(Place):</i> ${escXml(dep.placeVN || "")}</div><div>Điện thoại <i>(Phone):</i> ${escXml(dep.phone || "")}</div></div>
        <div class="mbx-ln">Địa chỉ <i>(Address):</i> ${escXml(addr)}</div>
        <div class="mbx-sec mbx-gap">THÔNG TIN NGƯỜI NHẬN TIỀN <i>(Beneficiary):</i></div>
        <div class="mbx-ln mbx-tight">Tên tài khoản/Người nhận tiền <i>(Acc/Receiver):</i></div>
        <div class="mbx-ln"><b>${escXml(receiverName)}</b></div>
        <div class="mbx-ln">Số tài khoản/CMT/HC <i>(ID/PP No):</i> ${escXml(accountNo)}</div>
        <div class="mbx-ln mbx-2col"><div>Ngày cấp <i>(Date):</i></div><div>Nơi cấp <i>(Place):</i></div></div>
        <div class="mbx-ln">Tại ngân hàng <i>(At bank):</i> ${escXml(bankName)}</div>
        <div class="mbx-ln mbx-gap">Tỉnh TP <i>(Province):</i> Hà Nội</div>
        <div class="mbx-sec mbx-sec3">PHẦN DÀNH CHO NGÂN HÀNG <i>(For Bank use only):</i></div>
        <div class="mbx-ln">Số tiền nộp <i>(Deposit amount):</i></div>
        <div class="mbx-ln">Phí ngân hàng <i>(charge):</i></div>
        <div class="mbx-ln">Tổng số tiền ghi có <i>(Credit amount):</i></div>
        <div class="mbx-sign">
          <div><b>Người nộp tiền</b><i>(Depositor)</i></div>
          <div><b>Giao dịch viên</b><i>(Teller)</i></div>
          <div><b>Kiểm ngân</b><i>(Cashier)</i></div>
          <div><b>Kiểm soát</b><i>(Supervisor)</i></div>
        </div>
      </div>
      <div class="mbx-right">
        <div class="mbx-ln">Liên <i>(Slip):</i> Liên 2</div>
        <div class="mbx-ln">Mã GDV <i>(Teller ID):</i></div>
        <div class="mbx-ln">Số bút toán <i>(Ref):</i></div>
        <div class="mbx-ln mbx-amt-head">SỐ TIỀN <i>(With amount)</i>&nbsp;&nbsp; Loại tiền: VND</div>
        <div class="mbx-ln mbx-fig-lbl">Bằng số <i>(in figures)</i></div>
        <div class="mbx-fig">${enNum(sum)}</div>
        <div class="mbx-ln mbx-words">Bằng chữ <i>(in words)</i> <b>${escXml(numberToVietnameseWords(sum, true))}</b></div>
        <div class="mbx-ln mbx-detail-lbl">Nội dung <i>(Detail):</i></div>
        <div class="mbx-ln">${escXml(MB_SLIP_DETAIL[kind] || "")}</div>
        <div class="mbx-list-title">BẢNG KÊ TIỀN NỘP (LIST OF CURRENCY)</div>
        <table class="mbx-tbl">
          <colgroup><col class="u-w-37pct"><col class="u-w-26pct"><col class="u-w-37pct"></colgroup>
          <thead><tr><th>Mệnh giá<br/>Denomination</th><th>Số lượng<br/>Quantity</th><th>Thành tiền<br/>Amount</th></tr></thead>
          <tbody>
            ${DENOMS.map((den, i) => {
              const q = safeSplit[i];
              return `<tr><td>${enNum(den)}</td><td>${q > 0 ? q : ""}</td><td>${q > 0 ? enNum(den * q) : ""}</td></tr>`;
            }).join("")}
            <tr class="mbx-total"><td><b>Tổng (Total)</b></td><td>${totalQty || ""}</td><td>${sum ? enNum(sum) : ""}</td></tr>
          </tbody>
        </table>
      </div>
      <div class="mbx-stamp"></div>
    </div>
  `;
}
