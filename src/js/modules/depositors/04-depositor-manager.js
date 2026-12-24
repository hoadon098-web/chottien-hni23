// @chunk admin
// Bảng thêm / sửa / xóa người nộp tiền MB. V25.4: tách khỏi khối chính (app-core.js), chỉ tải khi cần.
import { DEFAULT_HNI23_FULL_ADDR, DEPOSITOR_PRESETS, MAX_CUSTOM_DEPOSITORS, isExactSafeDepositorId } from "../pure/deposit-split.js";
import { blockIfStaffCloudAccount } from "../core/manager-guard.js";
import { emitSignal } from "../core/signals.js";
import { ensureMonth } from "../core/02-month-day-calc.js";
import { escXml, showQuickToast } from "../core/ui-toast.js";
import { getAllDepositorsMap, getCustomDepositors, saveCustomDepositors } from "../core/custom-depositors.js";
import { getMonthKey } from "../core/01-core-dialogs-state.js";
import { getSelectedDepositor } from "./03-render-depositor-selector-bar.js";
import { hasOwn } from "../pure/data-sanitize.js";
import { mustEl } from "../core/dom.js";
import { normalizeIssuedDateVN, toTitleCaseVN } from "../pure/format-vn.js";
import { requireStaffPwForCloud } from "../core/cloud-action-pw.js";
import { saveDB } from "../core/01-save-db.js";
import { setHtml } from "../core/safe-html.js";
import { stripAccentsVN } from "../pure/report-text.js";
import { swallow } from "../core/diag.js";
import { uiAlert, uiConfirm } from "../core/ui-dialogs.js";

export function resetDepositorForm() {
  /** @param {string} id @param {string} v */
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

/** @param {string} id */
export function editCustomDepositor(id) {
  const item = getCustomDepositors().find(x => x.id === id) || (hasOwn(DEPOSITOR_PRESETS, id) ? { ...DEPOSITOR_PRESETS[id] } : null);
  if (!item) return;
  setTimeout(() => { try { mustEl("depFormHeading").scrollIntoView({ block: "start", behavior: "smooth" }); } catch (e) { swallow(e, "03-depositors-mb-slip:152"); } }, 30);
  mustEl("depEditId").value = item.id;
  mustEl("depInpName").value = item.signName || item.fullNameVN || "";
  mustEl("depInpIdNo").value = item.idNo || "";
  mustEl("depInpDate").value = item.issuedDate || "";
  mustEl("depInpPlace").value = item.placeVN || "Cục trưởng Cục cảnh sát QLHC về TTXH";
  mustEl("depInpPhone").value = item.phone || "";
  mustEl("depInpIssuedBy").value = item.issuedBy || "Bộ Công An";
  mustEl("depInpAddr").value = item.fullAddressVN || DEFAULT_HNI23_FULL_ADDR;
  mustEl("depFormHeading").textContent = `✏️ Đang sửa thông tin: ${item.fullNameVN}`;
  mustEl("btnDepSave").textContent = "💾 Cập nhật thông tin người nộp";
  mustEl("btnDepCancelEdit").style.display = "inline-block";
  mustEl("depInpIdNo").focus();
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
