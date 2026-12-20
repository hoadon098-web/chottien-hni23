// Lõi (tách từ 01-core-dialogs-state.js, V18.4): người nộp tiền (chọn / thêm / sửa / xóa), phiếu nộp tiền MB,
// thu gọn / mở rộng từng mục của bảng ngày.
import { blockIfStaffCloudAccount } from "../undo-auth-admin/07-act-as-staff.js";
import { clampDenomQty, hasOwn } from "../pure/data-sanitize.js";
import { currentMonth, currentTab, currentYear, secCollapseDayKey, secCollapseMem, setSecCollapseDayKey } from "../state/core.js";
import { CUSTOM_DEPOSITORS_STORAGE_KEY, MB_SLIP_DETAIL, MB_SLIP_LOGO_SRC } from "../pure/app-keys.js";
import { DEFAULT_HNI23_FULL_ADDR, DEPOSITOR_PRESETS, MAX_CUSTOM_DEPOSITORS, isExactSafeDepositorId, normalizeCustomDepositorsList } from "../pure/deposit-split.js";
import { DENOMS } from "../pure/app-constants.js";
import { getMonthKey, safeStorageSet, saveDB } from "./01-core-dialogs-state.js";
import { ensureMonth } from "./02-month-day-calc.js";
import { escXml, showQuickToast } from "./ui-toast.js";
import { fmt, fmtSigned, formatDateHeadingVN, normalizeIssuedDateVN, numberToVietnameseWords, toTitleCaseVN } from "../pure/format-vn.js";
import { isStaffCloudAccount } from "../undo-auth-admin/06-staff-code-unlock.js";
import { layoutSec2Grid, renderApp } from "../render-views/02-render-views.js";
import { markLocalUpdatedAndSync } from "../print-export-storage/07-folder-sync-portable.js";
import { pushUndoState } from "../undo-auth-admin/01-undo-redo.js";
import { requireStaffPwForCloud } from "../cloud-sync/15-cloud-modal-ui.js";
import { setHtml } from "./safe-html.js";
import { stripAccentsVN } from "../pure/report-text.js";
import { uiAlert, uiConfirm } from "./ui-dialogs.js";
import { lsGet, swallow } from "./diag.js";

export function getCustomDepositors() {
  try {
    const arr = JSON.parse(lsGet(CUSTOM_DEPOSITORS_STORAGE_KEY) || "[]");
    return normalizeCustomDepositorsList(arr);
  } catch {
    return [];
  }
}

export function saveCustomDepositors(list, skipSync) {
  const clean = normalizeCustomDepositorsList(list);
  try {
    safeStorageSet(CUSTOM_DEPOSITORS_STORAGE_KEY, JSON.stringify(clean));
  } catch (e) { swallow(e, "03-depositors-mb-slip:35"); }
  if (!skipSync) markLocalUpdatedAndSync();
}

export function getAllDepositorsMap() {
  const map = { ...DEPOSITOR_PRESETS };
  getCustomDepositors().forEach(item => {
    if (!item || !isExactSafeDepositorId(item.id)) return;
    map[item.id] = {
      id: item.id,
      isCustom: !hasOwn(DEPOSITOR_PRESETS, item.id),
      hasSavedInfo: true,
      label: `${item.fullNameVN}${item.idNo ? " (" + item.idNo + ")" : ""}`,
      name: item.name || stripAccentsVN(item.fullNameVN).toUpperCase(),
      fullNameVN: item.fullNameVN,
      signName: item.signName || item.fullNameVN,
      idNo: item.idNo || "",
      issuedDate: item.issuedDate || "",
      issuedBy: item.issuedBy || "Bộ Công An",
      placeVN: item.placeVN || "Hà Nội",
      phone: item.phone || "",
      address: item.address || "HNI23 282 MINH KHAI PHƯỜNG TƯƠNG MAI HÀ NỘI",
      fullAddressVN: item.fullAddressVN || DEFAULT_HNI23_FULL_ADDR
    };
  });
  return map;
}

export function getSelectedDepositor() {
  const m = ensureMonth();
  const all = getAllDepositorsMap();
  const key = (m.depositorKey && hasOwn(all, m.depositorKey)) ? m.depositorKey : "toan";
  return all[key];
}

export function updDepositor(val) {
  if (blockIfStaffCloudAccount("Thay đổi Người nộp tiền ngân hàng MB")) { renderApp(); return; }
  const m = ensureMonth();
  const all = getAllDepositorsMap();
  const nextKey = (typeof val === "string" && hasOwn(all, val)) ? val : "toan";
  if (m.depositorKey === nextKey) return;
  pushUndoState(`Đổi người nộp tiền MB`, null, "meta");
  m.depositorKey = nextKey;
  saveDB(`${getMonthKey()}/meta`);
  renderApp();
}

export function openDepositorManagerModal(editSelected) {
  if (blockIfStaffCloudAccount("Quản lý / Thêm Người nộp tiền tùy chỉnh")) return;
  requireStaffPwForCloud("Quản lý danh sách Người nộp tiền ngân hàng MB", () => {
    resetDepositorForm();
    renderDepositorManagerList();
    document.getElementById("depositorManagerModal").classList.add("open");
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

export function closeDepositorManagerModal() {
  document.getElementById("depositorManagerModal").classList.remove("open");
}

export function resetDepositorForm() {
  const setVal = (id, v) => { const el = document.getElementById(id); if (el) el.value = v; };
  setVal("depEditId", "");
  setVal("depInpName", "");
  setVal("depInpIdNo", "");
  setVal("depInpDate", "");
  setVal("depInpPlace", "Cục trưởng Cục cảnh sát QLHC về TTXH");
  setVal("depInpPhone", "");
  setVal("depInpIssuedBy", "Bộ Công An");
  setVal("depInpAddr", DEFAULT_HNI23_FULL_ADDR);
  const head = document.getElementById("depFormHeading");
  if (head) head.textContent = "➕ Thêm người nộp tiền mới:";
  const btn = document.getElementById("btnDepSave");
  if (btn) btn.textContent = "💾 Lưu người nộp & Chọn dùng ngay";
  const cancelBtn = document.getElementById("btnDepCancelEdit");
  if (cancelBtn) cancelBtn.style.display = "none";
}

export function renderDepositorManagerList() {
  const box = document.getElementById("depositorListBox");
  if (!box) return;
  const all = Object.values(getAllDepositorsMap());
  const curDep = getSelectedDepositor();
  setHtml(box, all.map(dep => `
    <div class="dep-list-item">
      <div style="min-width:0;">
        <div>
          <strong>${escXml(dep.fullNameVN)}</strong>
          <span class="${dep.isCustom ? "dep-badge-custom" : "dep-badge-default"}">${dep.isCustom ? "Tùy chỉnh" : "Mặc định sẵn"}</span>
        </div>
        <div style="font-size:11.5px; color:#64748b; margin-top:2px;">
          CCCD: <strong>${escXml(dep.idNo || "—")}</strong> • Cấp: ${escXml(dep.issuedDate || "—")} (${escXml(dep.placeVN || "—")}) • SĐT: ${escXml(dep.phone || "—")}
        </div>
      </div>
      <div style="display:flex; gap:5px; flex-shrink:0;">
        <button type="button" class="btn-white btn-sm" style="border:1px solid #93c5fd; color:#1d4ed8;" data-dep-id="${escXml(dep.id)}" data-act-click="editCustomDepositor(this.dataset.depId)">${dep.isCustom || dep.hasSavedInfo ? "✏️ Sửa" : "✏️ Bổ sung"}</button>
        ${dep.isCustom ? `<button type="button" class="btn-white btn-sm" style="border:1px solid #fca5a5; color:#b91c1c;" data-dep-id="${escXml(dep.id)}" data-act-click="deleteCustomDepositor(this.dataset.depId)">🗑️ Xóa</button>` : ""}
        ${curDep && curDep.id === dep.id
          ? `<button type="button" class="btn-green btn-sm" disabled>✓ Đang chọn</button>`
          : `<button type="button" class="btn-white btn-sm" style="border:1px solid var(--border);" data-dep-id="${escXml(dep.id)}" data-act-click="updDepositor(this.dataset.depId); closeDepositorManagerModal()">Chọn</button>`}
      </div>
    </div>
  `).join(""));
}

export function editCustomDepositor(id) {
  const item = getCustomDepositors().find(x => x.id === id) || (hasOwn(DEPOSITOR_PRESETS, id) ? { ...DEPOSITOR_PRESETS[id] } : null);
  if (!item) return;
  setTimeout(() => { try { document.getElementById("depFormHeading").scrollIntoView({ block: "start", behavior: "smooth" }); } catch (e) { swallow(e, "03-depositors-mb-slip:152"); } }, 30);
  document.getElementById("depEditId").value = item.id;
  document.getElementById("depInpName").value = item.signName || item.fullNameVN || "";
  document.getElementById("depInpIdNo").value = item.idNo || "";
  document.getElementById("depInpDate").value = item.issuedDate || "";
  document.getElementById("depInpPlace").value = item.placeVN || "Cục trưởng Cục cảnh sát QLHC về TTXH";
  document.getElementById("depInpPhone").value = item.phone || "";
  document.getElementById("depInpIssuedBy").value = item.issuedBy || "Bộ Công An";
  document.getElementById("depInpAddr").value = item.fullAddressVN || DEFAULT_HNI23_FULL_ADDR;
  document.getElementById("depFormHeading").textContent = `✏️ Đang sửa thông tin: ${item.fullNameVN}`;
  document.getElementById("btnDepSave").textContent = "💾 Cập nhật thông tin người nộp";
  document.getElementById("btnDepCancelEdit").style.display = "inline-block";
  document.getElementById("depInpIdNo").focus();
}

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
  renderApp();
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
  renderApp();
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
      <button type="button" class="btn-white btn-sm admin-only-ui" style="border:1px solid #cbd5e1; color:#1d4ed8;" data-act-click="openDepositorManagerModal(true)" title="Nhập / sửa CCCD, ngày cấp, nơi cấp, SĐT, địa chỉ của người nộp tiền">✏️ Thêm / Sửa</button>
      ${idSummary}
    </div>
  `;
}

export function renderMbSlipPrintPage({ kind, dateStr, splitArr, sumAmount }) {
  const dep = getSelectedDepositor();
  const isBM = (kind === "bm");
  const receiverName = isBM
    ? "CÔNG TY TNHH MTV TỔNG CÔNG TY TM VÀ XNK VIETTEL"
    : "TTKD THIET BI SO - CN CT TNHH MTV TCT TM VA XNK VIETTEL";
  const accountNo = isBM ? "VACXNKVT2HNI23" : "8151185191557";
  const bankName = isBM ? "NH TMCP Quân Đội CN Hoàng Quốc Việt" : "Ngân hàng TMCP Quân Đội CN Hoàng Quốc Việt";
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
          <colgroup><col style="width:37%"><col style="width:26%"><col style="width:37%"></colgroup>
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
export function getSecCollapseState() {
  // mỗi khi sang ngày / tháng / năm khác -> thu nhỏ lại, chỉ mở khi bấm
  let k = "";
  try { k = `${currentYear}-${currentMonth}-${currentTab}`; } catch (e) { swallow(e, "03-depositors-mb-slip:357"); }
  if (k !== secCollapseDayKey) { setSecCollapseDayKey(k); secCollapseMem.sec2 = true; secCollapseMem.sec3 = true; }
  return secCollapseMem;
}
export function isSecCollapsed(key) {
  if (key !== "sec2" && key !== "sec3") return false;
  return !!getSecCollapseState()[key];
}
export function secCollapseBtnHtml(key) {
  // giữ nút Thu nhỏ / Mở rộng, đồng thời bấm vào chỗ trống trên thanh tiêu đề cũng thu nhỏ / mở rộng
  const col = isSecCollapsed(key);
  const lbl = col ? "Mở rộng mục này" : "Thu nhỏ mục này";
  return `<button type="button" class="btn-white btn-sm sec-collapse-btn no-print" data-sec="${key}" aria-expanded="${col ? "false" : "true"}" data-act-click="@stop toggleSecCollapse('${key}')" title="${lbl} (hoặc bấm vào chỗ trống trên thanh tiêu đề)"><span class="sec-arr" aria-hidden="true">▾</span><span class="sec-lbl">${col ? "Mở rộng" : "Thu nhỏ"}</span></button>`;
}
export function toggleSecCollapse(key) {
  if (key !== "sec2" && key !== "sec3") return;
  const st = getSecCollapseState();
  st[key] = !st[key];
  const card = document.getElementById(key + "-card");
  if (card) {
    card.classList.toggle("is-collapsed", !!st[key]);
    // hiệu ứng trượt mở (chỉ khi người dùng bấm, không chạy lại mỗi lần vẽ lại màn hình)
    card.classList.remove("sec-anim-open");
    if (!st[key]) { void card.offsetWidth; card.classList.add("sec-anim-open"); setTimeout(() => card.classList.remove("sec-anim-open"), 450); }
  }
  document.querySelectorAll(`.sec-collapse-btn[data-sec="${key}"]`).forEach(b => {
    const lbl = st[key] ? "Mở rộng mục này" : "Thu nhỏ mục này";
    const lb = b.querySelector(".sec-lbl");
    if (lb) lb.textContent = st[key] ? "Mở rộng" : "Thu nhỏ"; else b.textContent = st[key] ? "▸ Mở rộng" : "▾ Thu nhỏ";
    b.title = lbl + " (hoặc bấm vào chỗ trống trên thanh tiêu đề)";
    b.setAttribute("aria-expanded", st[key] ? "false" : "true");
  });
  if (key === "sec2" && !st[key]) { try { layoutSec2Grid(); } catch (e) { swallow(e, "03-depositors-mb-slip:389"); } }
}
// bấm vào thanh tiêu đề mục (trừ các nút / ô nhập bên trong) để thu nhỏ hoặc mở rộng
// Bấm tiêu đề thẻ để thu/mở mục — gọi từ modules/boot/boot.js lúc nạp trang.
export function installSecCollapseClickListener() {
  document.addEventListener("click", (e) => {
    const t = e.target;
    if (!t || !t.closest) return;
    const title = t.closest(".card-title");
    if (!title) return;
    const btn = title.querySelector(".sec-collapse-btn[data-sec]");
    if (!btn) return;
    if (t.closest("button, a, input, select, textarea, label, [role=button], .day-action-dd-wrap")) return;
    if (window.getSelection && String(window.getSelection()).length) return;
    toggleSecCollapse(btn.getAttribute("data-sec"));
  });
}

export function renderMBDepositSlip({
  kind, // 'bm' | 'dv'
  dateStr,
  splitArr,
  sumAmount,
  targetAmount,
  diffAmount,
  remDenoms,
  isMerge,
  dayNum,
  disAttr
}) {
  const isBM = (kind === "bm");
  const sheetBadge = isBM ? "BÁN MÁY" : "DỊCH VỤ";
  const amountWords = numberToVietnameseWords(sumAmount, true);
  const sumFormattedComma = (Math.round(Number(sumAmount) || 0)).toLocaleString("en-US");
  const safeSplit = Array.from({ length: 9 }, (_, i) => clampDenomQty(Array.isArray(splitArr) ? splitArr[i] : 0));
  const totalQty = safeSplit.reduce((a, b) => a + b, 0);
  const remHasErr = !isBM && Array.isArray(remDenoms) && remDenoms.some(x => x !== 0);
  const remAbsTotal = !isBM && Array.isArray(remDenoms) ? remDenoms.reduce((a, b) => a + Math.abs(b), 0) : 0;

  return `
    <div class="mb-form1111-sheet">
      <div class="f11-screen-head no-print">
        <span class="f11-screen-badge ${isBM ? 'is-bm' : 'is-dv'}">${isBM ? '📱' : '📡'} ${sheetBadge}</span>
        <span class="f11-screen-hint">🖨 Khi in: đúng mẫu Giấy nộp tiền MB, đủ CCCD &amp; ngày cấp</span>
      </div>

      <table class="f11-amount-box">
        <tbody>
          <tr>
            <td>
              <div><strong>Bằng số</strong> <em>(in figures):</em> &nbsp;<strong style="font-size:12px;" class="f11-live-sum">${sumFormattedComma} VND</strong> <span style="font-size:11px; color:#64748b;">(= tổng các mệnh giá đã nhập ở bảng dưới)</span></div>
              <div style="margin-top:2px;"><strong>Bằng chữ</strong> <em>(in words):</em> &nbsp;<span class="f11-live-words">${escXml(amountWords)}</span></div>
            </td>
          </tr>
          <tr>
            <td>
              <strong>Nội dung</strong> <em>(Detail):</em> &nbsp;<strong>HNI23 nop tien</strong>
            </td>
          </tr>
        </tbody>
      </table>

      <div class="f11-sec-title" style="margin-bottom:2px;">BẢNG KÊ TIỀN NỘP <span>(LIST OF CURRENCY)</span></div>
      <table class="f11-denom-table">
        <colgroup>
          <col class="col-f11-mg" style="width:${isBM ? '34%' : '31%'};" />
          <col class="col-f11-qty" style="width:${isBM ? '28%' : '24%'};" />
          <col class="col-f11-amt" style="width:${isBM ? '38%' : '33%'};" />
          ${!isBM ? `<col class="no-print" style="width:12%;" />` : ""}
        </colgroup>
        <thead>
          <tr>
            <th>Mệnh giá<br/><em>Denomination</em></th>
            <th>Số lượng<br/><em>Quantity</em></th>
            <th>Thành tiền<br/><em>Amount</em></th>
            ${!isBM ? `<th class="no-print">Còn lại</th>` : ""}
          </tr>
        </thead>
        <tbody>
          ${DENOMS.map((den, i) => {
            const fid = isMerge ? `msp-${kind}-${i}` : `sp-${dayNum}-${kind}-${i}`;
            const onChangeAttr = isMerge
              ? `data-act-change="updMergeSplit('${kind}', ${i}, this.value)"`
              : `data-act-change="updSplit(${dayNum}, '${kind}', ${i}, this.value)"`;
            const qtyVal = safeSplit[i];
            const denFormatted = den.toLocaleString("en-US");
            const subFormatted = qtyVal > 0 ? (den * qtyVal).toLocaleString("en-US") : "";
            return `
              <tr>
                <td>${denFormatted}</td>
                <td class="center"><input type="text" inputmode="numeric" pattern="[0-9]*" autocomplete="off" draggable="false" data-qty="1" data-fid="${fid}" data-denom="${den}" data-en-fmt="1" placeholder="0" ${disAttr || ""} class="yellow-input qty-input" style="text-align:center;" value="${qtyVal}" data-act-input="previewDenomRow(this)" ${onChangeAttr} /></td>
                <td class="denom-sub-cell">${subFormatted}</td>
                ${!isBM ? `<td class="no-print center ${remDenoms[i]===0?'ok':'err'}">${remDenoms[i]}</td>` : ""}
              </tr>
            `;
          }).join("")}
          <tr class="row-total">
            <td class="left"><strong>Tổng</strong> <em>(Total)</em></td>
            <td class="center f11-live-qty">${totalQty}</td>
            <td class="f11-live-total">${sumFormattedComma}</td>
            ${!isBM ? `<td class="no-print center ${!remHasErr?'ok':'err'}">${remHasErr ? (remAbsTotal + ' lệch') : 0}</td>` : ""}
          </tr>
        </tbody>
      </table>

      <div class="no-print" style="margin-top:6px; font-size:12.5px; border-top:1px dashed #cbd5e1; padding-top:4px;">
        Tổng phải nộp ${isBM ? "BM" : "DV"}: <strong>${fmt(targetAmount)} đ</strong> |
        Chênh lệch: <strong class="${Math.abs(diffAmount)<=10000?'ok':'err'}">${fmtSigned(diffAmount)} đ</strong>
      </div>
      ${renderMbSlipPrintPage({ kind, dateStr, splitArr: safeSplit, sumAmount })}
    </div>
  `;
}
