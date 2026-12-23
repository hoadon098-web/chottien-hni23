// V24.3: danh sách người nộp tiền (có sẵn và tự thêm) lưu trên máy này.
import { safeStorageSet } from "./cloud-config.js";
import { lsGet, swallow } from "./diag.js";
import { emitSignal } from "./signals.js";
import { CUSTOM_DEPOSITORS_STORAGE_KEY } from "../pure/app-keys.js";
import { hasOwn } from "../pure/data-sanitize.js";
import { DEFAULT_HNI23_FULL_ADDR, DEPOSITOR_PRESETS, isExactSafeDepositorId, normalizeCustomDepositorsList } from "../pure/deposit-split.js";
import { stripAccentsVN } from "../pure/report-text.js";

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
