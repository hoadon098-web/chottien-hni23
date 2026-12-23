// V22.1: tách từ 03-depositors-mb-slip.js để các module không còn vòng phụ thuộc (bỏ cổng core/ports.js).
// Gồm: getSelectedDepositor, updDepositor, openDepositorManagerModal, renderDepositorManagerList, deleteCustomDepositor, saveCustomDepositorFromForm, renderDepositorSelectorBar, renderMbSlipPrintPage
import { requireStaffPwForCloud } from "../cloud-sync/04-cloud-profile-file.js";
import { DENOMS } from "../pure/app-constants.js";
import { MB_SLIP_DETAIL, MB_SLIP_LOGO_SRC } from "../pure/app-keys.js";
import { clampDenomQty, hasOwn } from "../pure/data-sanitize.js";
import { DEFAULT_HNI23_FULL_ADDR, DEPOSITOR_PRESETS, isExactSafeDepositorId, MAX_CUSTOM_DEPOSITORS } from "../pure/deposit-split.js";
import { formatDateHeadingVN, normalizeIssuedDateVN, numberToVietnameseWords, toTitleCaseVN } from "../pure/format-vn.js";
import { stripAccentsVN } from "../pure/report-text.js";
import { pushUndoState } from "../undo/01-undo-redo.js";
import { blockIfStaffCloudAccount } from "../core/manager-guard.js";
import { getMonthKey } from "../core/01-core-dialogs-state.js";
import { saveDB } from "../core/01-save-db.js";
import { ensureMonth } from "../core/02-month-day-calc.js";
import { editCustomDepositor, resetDepositorForm } from "./03-depositors-mb-slip.js";
import { getAllDepositorsMap, getCustomDepositors, saveCustomDepositors } from "../core/custom-depositors.js";
import { swallow } from "../core/diag.js";
import { setHtml } from "../core/safe-html.js";
import { isStaffCloudAccount } from "../core/session-role.js";
import { emitSignal } from "../core/signals.js";
import { uiAlert, uiConfirm } from "../core/ui-dialogs.js";
import { escXml, showQuickToast } from "../core/ui-toast.js";
import { mustEl } from "../core/dom.js";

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
  pushUndoState(`Đổi người nộp tiền MB`, null, "meta");
  m.depositorKey = nextKey;
  saveDB(`${getMonthKey()}/meta`);
  emitSignal("render");
}

/** @param {boolean} editSelected */
export function openDepositorManagerModal(editSelected) {
  if (blockIfStaffCloudAccount("Quản lý / Thêm Người nộp tiền tùy chỉnh")) return;
  requireStaffPwForCloud("Quản lý danh sách Người nộp tiền ngân hàng MB", () => {
    resetDepositorForm();
    renderDepositorManagerList();
    mustEl("depositorManagerModal").classList.add("open");
    // mở sẵn form sửa người đang chọn, con trỏ đặt vào ô CCCD
    if (editSelected) {
      const dep = getSelectedDepositor();
      if (dep) {
        editCustomDepositor(dep.id);
        const f = document.getElementById("depInpIdNo");
        if (f) { f.focus(); try { f.select(); } catch (e) { swallow(e, "03-depositors-mb-slip:94"); } }
      }
    }
  });
}

export function renderDepositorManagerList() {
  const box = document.getElementById("depositorListBox");
  if (!box) return;
  const all = Object.values(getAllDepositorsMap());
  const curDep = getSelectedDepositor();
  setHtml(box, all.map(dep => `
    <div class="dep-list-item">
      <div class="u-mw-0">
        <div>
          <strong>${escXml(dep.fullNameVN)}</strong>
          <span class="${dep.isCustom ? "dep-badge-custom" : "dep-badge-default"}">${dep.isCustom ? "Tùy chỉnh" : "Mặc định sẵn"}</span>
        </div>
        <div class="u-fs-11_5px_c-64748b_mt-2px">
          CCCD: <strong>${escXml(dep.idNo || "—")}</strong> • Cấp: ${escXml(dep.issuedDate || "—")} (${escXml(dep.placeVN || "—")}) • SĐT: ${escXml(dep.phone || "—")}
        </div>
      </div>
      <div class="u-d-flex_g-5px_fs-0">
        <button type="button" class="btn-white btn-sm u-b-1px-solid-93c5fd_c-1d4ed8" data-dep-id="${escXml(dep.id)}" data-act-click="editCustomDepositor(this.dataset.depId)">${dep.isCustom || dep.hasSavedInfo ? "✏️ Sửa" : "✏️ Bổ sung"}</button>
        ${dep.isCustom ? `<button type="button" class="btn-white btn-sm u-b-1px-solid-fca5a5_c-b91c1c" data-dep-id="${escXml(dep.id)}" data-act-click="deleteCustomDepositor(this.dataset.depId)">🗑️ Xóa</button>` : ""}
        ${curDep && curDep.id === dep.id
          ? `<button type="button" class="btn-green btn-sm" disabled>✓ Đang chọn</button>`
          : `<button type="button" class="btn-white btn-sm u-b-1px-solid-border" data-dep-id="${escXml(dep.id)}" data-act-click="updDepositor(this.dataset.depId); closeDepositorManagerModal()">Chọn</button>`}
      </div>
    </div>
  `).join(""));
}

/** @param {string} id */
export async function deleteCustomDepositor(id) {
  if (blockIfStaffCloudAccount("Quản lý danh sách Người nộp tiền")) return;
  if (typeof id !== "string" || hasOwn(DEPOSITOR_PRESETS, id)) return;
  const list = getCustomDepositors();
  const target = list.find(x => x.id === id);
  if (!target) return;
  if (!(await uiConfirm(`Xóa người nộp tùy chỉnh [${target.fullNameVN}] khỏi danh sách?`))) return;
  if (blockIfStaffCloudAccount("Quản lý danh sách Người nộp tiền")) return;
  const freshList = getCustomDepositors();
  const next = freshList.filter(x => x.id !== id);
  saveCustomDepositors(next);
  const m = ensureMonth();
  if (m.depositorKey === id) {
    m.depositorKey = "toan";
    saveDB(`${getMonthKey()}/meta`);
  }
  renderDepositorManagerList();
  emitSignal("render");
  showQuickToast(`🗑️ Đã xóa người nộp: ${target.fullNameVN}`);
}

export async function saveCustomDepositorFromForm() {
  if (blockIfStaffCloudAccount("Quản lý danh sách Người nộp tiền")) return;
  const rawName = (document.getElementById("depInpName")?.value || "").trim();
  const idNo = (document.getElementById("depInpIdNo")?.value || "").replace(/\D/g, "").slice(0, 12);
  const issuedDate = normalizeIssuedDateVN(document.getElementById("depInpDate")?.value || "");
  const placeVN = (document.getElementById("depInpPlace")?.value || "").trim() || "Cục trưởng Cục cảnh sát QLHC về TTXH";
  const phone = (document.getElementById("depInpPhone")?.value || "").trim();
  const issuedBy = (document.getElementById("depInpIssuedBy")?.value || "").trim() || "Bộ Công An";
  const fullAddressVN = (document.getElementById("depInpAddr")?.value || "").trim() || DEFAULT_HNI23_FULL_ADDR;

  if (!rawName) { uiAlert("Vui lòng nhập Họ và tên người nộp tiền!"); return; }
  if (!idNo) { uiAlert("Vui lòng nhập số CCCD / CMND của người nộp tiền!"); return; }
  if (!/^(\d{9}|\d{12})$/.test(idNo) && !(await uiConfirm(`Số CCCD "${idNo}" có ${idNo.length} chữ số (CCCD thường có 12 số). Vẫn lưu?`))) return;
  if (blockIfStaffCloudAccount("Quản lý danh sách Người nộp tiền")) return;
  if (!issuedDate) { uiAlert("Vui lòng nhập Ngày cấp CCCD (VD: 15/08/2024) — ngân hàng yêu cầu trên Giấy nộp tiền."); return; }

  const rawEditId = (document.getElementById("depEditId")?.value || "").trim();
  const editId = isExactSafeDepositorId(rawEditId) ? rawEditId : "";
  const list = getCustomDepositors();
  const idx = editId ? list.findIndex(x => x.id === editId) : -1;
  const isPresetEdit = !!(editId && hasOwn(DEPOSITOR_PRESETS, editId));
  const customCount = list.filter(x => x && !hasOwn(DEPOSITOR_PRESETS, x.id)).length;
  if (idx < 0 && !isPresetEdit && customCount >= MAX_CUSTOM_DEPOSITORS) {
    uiAlert(`Danh sách người nộp tùy chỉnh đã đạt tối đa ${MAX_CUSTOM_DEPOSITORS} người. Vui lòng sửa hoặc xóa bớt trước khi thêm mới!`);
    return;
  }
  const existingIds = new Set(list.map(x => x.id));
  let id = editId;
  if (!id) {
    const baseId = "dep_" + Date.now().toString(36) + "_" + Math.floor(Math.random() * 1679616).toString(36).padStart(4, "0");
    id = baseId;
    let seq = 2;
    while (existingIds.has(id) || hasOwn(DEPOSITOR_PRESETS, id)) {
      const suf = "_" + (seq++);
      id = baseId.slice(0, Math.max(1, 40 - suf.length)) + suf;
    }
  }

  const fullNameVN = rawName.toUpperCase();
  const signName = toTitleCaseVN(rawName);
  const asciiName = stripAccentsVN(rawName).toUpperCase();

  const newObj = {
    id,
    name: asciiName,
    fullNameVN,
    signName,
    idNo,
    issuedDate,
    issuedBy,
    placeVN,
    phone,
    address: fullAddressVN.length > 52 ? "HNI23 282 MINH KHAI PHƯỜNG TƯƠNG MAI HÀ NỘI" : fullAddressVN.toUpperCase(),
    fullAddressVN
  };

  if (idx >= 0) list[idx] = newObj;
  else list.push(newObj);

  saveCustomDepositors(list);
  const m = ensureMonth();
  m.depositorKey = id;
  saveDB(`${getMonthKey()}/meta`);

  resetDepositorForm();
  renderDepositorManagerList();
  emitSignal("render");
  showQuickToast(`✅ Đã lưu & chọn người nộp: ${fullNameVN}`);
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
          <img class="mbx-logo" src="${MB_SLIP_LOGO_SRC}" alt="MB" />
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
