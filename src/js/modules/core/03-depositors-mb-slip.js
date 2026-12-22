// Lõi (tách từ 01-core-dialogs-state.js, V18.4): người nộp tiền (chọn / thêm / sửa / xóa), phiếu nộp tiền MB,
// thu gọn / mở rộng từng mục của bảng ngày.
import { CUSTOM_DEPOSITORS_STORAGE_KEY } from "../pure/app-keys.js";
import { hasOwn } from "../pure/data-sanitize.js";
import { DEFAULT_HNI23_FULL_ADDR, DEPOSITOR_PRESETS, isExactSafeDepositorId, normalizeCustomDepositorsList } from "../pure/deposit-split.js";
import { stripAccentsVN } from "../pure/report-text.js";
import { currentMonth, currentTab, currentYear, secCollapseDayKey, secCollapseMem, setSecCollapseDayKey } from "../state/core.js";
import { safeStorageSet } from "./cloud-config.js";
import { lsGet, swallow } from "./diag.js";
import { emitSignal } from "./signals.js";

export function getCustomDepositors() {
  try {
    const arr = JSON.parse(lsGet(CUSTOM_DEPOSITORS_STORAGE_KEY) || "[]");
    return normalizeCustomDepositorsList(arr);
  } catch {
    return [];
  }
}

/** @param {undefined[] | HniDepositor[]} list @param {boolean} [skipSync] */
export function saveCustomDepositors(list, skipSync) {
  const clean = normalizeCustomDepositorsList(list);
  try {
    safeStorageSet(CUSTOM_DEPOSITORS_STORAGE_KEY, JSON.stringify(clean));
  } catch (e) { swallow(e, "03-depositors-mb-slip:35"); }
  if (!skipSync) emitSignal("localChanged");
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

export function closeDepositorManagerModal() {
  document.getElementById("depositorManagerModal").classList.remove("open");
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
export function getSecCollapseState() {
  // mỗi khi sang ngày / tháng / năm khác -> thu nhỏ lại, chỉ mở khi bấm
  let k = "";
  try { k = `${currentYear}-${currentMonth}-${currentTab}`; } catch (e) { swallow(e, "03-depositors-mb-slip:357"); }
  if (k !== secCollapseDayKey) { setSecCollapseDayKey(k); secCollapseMem.sec2 = true; secCollapseMem.sec3 = true; }
  return secCollapseMem;
}
/** @param {string} key */
export function isSecCollapsed(key) {
  if (key !== "sec2" && key !== "sec3") return false;
  return !!getSecCollapseState()[key];
}
/** @param {string} key */
export function secCollapseBtnHtml(key) {
  // giữ nút Thu nhỏ / Mở rộng, đồng thời bấm vào chỗ trống trên thanh tiêu đề cũng thu nhỏ / mở rộng
  const col = isSecCollapsed(key);
  const lbl = col ? "Mở rộng mục này" : "Thu nhỏ mục này";
  return `<button type="button" class="btn-white btn-sm sec-collapse-btn no-print" data-sec="${key}" aria-expanded="${col ? "false" : "true"}" data-act-click="@stop toggleSecCollapse('${key}')" title="${lbl} (hoặc bấm vào chỗ trống trên thanh tiêu đề)"><span class="sec-arr" aria-hidden="true">▾</span><span class="sec-lbl">${col ? "Mở rộng" : "Thu nhỏ"}</span></button>`;
}
