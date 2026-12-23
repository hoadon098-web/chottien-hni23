// Lõi (tách từ 01-core-dialogs-state.js, V18.4): người nộp tiền (chọn / thêm / sửa / xóa), phiếu nộp tiền MB,
// thu gọn / mở rộng từng mục của bảng ngày.
import { hasOwn } from "../pure/data-sanitize.js";
import { DEFAULT_HNI23_FULL_ADDR, DEPOSITOR_PRESETS } from "../pure/deposit-split.js";
import { swallow } from "../core/diag.js";
import { mustEl } from "../core/dom.js";
import { getCustomDepositors } from "../core/custom-depositors.js";




export function closeDepositorManagerModal() {
  mustEl("depositorManagerModal").classList.remove("open");
}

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
