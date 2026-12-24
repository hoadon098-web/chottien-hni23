// V24.4: danh sách email Quản lý lưu trên máy này.
import { lsGet } from "./diag.js";
import { CLOUD_ROLES_STORAGE_KEY } from "../pure/app-keys.js";

export function getManagerEmailsList() {
  try {
    const raw = JSON.parse(lsGet(CLOUD_ROLES_STORAGE_KEY) || "null");
    const arr = (raw && Array.isArray(raw.managerEmails)) ? raw.managerEmails : [];
    return arr.map((/** @type {Event} */ e) => String(e || "").trim().toLowerCase()).filter(Boolean);
  } catch {
    return [];
  }
}
