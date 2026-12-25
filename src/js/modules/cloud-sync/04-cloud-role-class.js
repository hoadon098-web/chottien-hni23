// V25.5: tách từ session/ để đồng bộ Cloud không phải gọi ngược sang phần đăng nhập.
// Gồm: applyCloudRoleBodyClass, saveManagerEmailsList
import { switchCloudModalTab } from "./15-cloud-modal-ui.js";
import { swallow } from "../core/diag.js";
import { isStaffCloudAccount } from "../core/session-role.js";
import { emitSignal } from "../core/signals.js";
import { cloudUser } from "../state/session.js";
import { isRegionManager } from "../core/manager-guard.js";
import { safeStorageSet } from "../core/cloud-config.js";
import { CLOUD_ROLES_STORAGE_KEY } from "../pure/app-keys.js";

export function applyCloudRoleBodyClass() {
  const isStaff = isStaffCloudAccount();
  document.body.classList.toggle("role-staff-account", isStaff);
  // ẩn các mục chỉ dành cho Admin
  const signedIn = !!(cloudUser && cloudUser.email);
  const region = isRegionManager();
  document.body.classList.toggle("cloud-nonregion", signedIn && !region);
  document.body.classList.toggle("cloud-nonregion-strict", !region);
  document.body.classList.toggle("role-region-account", region);
  const ddCloudPw = document.getElementById("btnDdCloudChangePw");
  if (ddCloudPw) ddCloudPw.style.display = (signedIn && !isStaff) ? "flex" : "none";
  if (signedIn && !region) {
    const sp = document.getElementById("cloudTabSetup");
    if (sp && sp.style.display !== "none") { try { switchCloudModalTab("conn"); } catch (e) { swallow(e, "07-act-as-staff:266"); } }
  }
}

/** @param {string[]} emails @param {boolean} [skipSync] */
export function saveManagerEmailsList(emails, skipSync) {
  const clean = Array.from(new Set(
    (Array.isArray(emails) ? emails : []).map(e => String(e || "").trim().toLowerCase()).filter(e => e.includes("@"))
  ));
  try {
    safeStorageSet(CLOUD_ROLES_STORAGE_KEY, JSON.stringify({ managerEmails: clean }));
  } catch (e) { swallow(e, "02-roles-login-session:38"); }
  applyCloudRoleBodyClass();
  if (!skipSync) emitSignal("localChanged");
  return clean;
}
