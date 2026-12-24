// V24.4: hỏi mật khẩu trước thao tác quan trọng (xóa, khôi phục, đổi cấu hình) — mọi nhóm đều dùng.
import { chkPrefGet } from "./check-pref.js";
import { mustEl } from "./dom.js";
import { blockIfStaffCloudAccount, hasFullManagerPrivilege, isRegionManager } from "./manager-guard.js";
import { resetPwFieldAndEye } from "./pw-field.js";
import { setHtml } from "./safe-html.js";
import { isStaffCloudAccount } from "./session-role.js";
import { getStaffAuthConfig } from "./staff-protect.js";
import { escXml } from "./ui-toast.js";
import { setPendingCloudPwAllowSession, setPendingCloudPwCallback } from "../state/core.js";

/**
 * @param {string} actionLabel
 * @param {() => void} onVerified
 * @param {{ allowStaffSignOut?: boolean, allowStaffWithPw?: boolean, alwaysPrompt?: boolean, managerAccountOnly?: boolean }} [opts]
 */
export function requireStaffPwForCloud(actionLabel, onVerified, opts) {
  // Admin đã xác thực bằng tài khoản Firebase -> không cần Mật khẩu Nhân sự (QL đổi mật khẩu cũng không khóa được Admin)
  if (isRegionManager()) { onVerified(); return; }
  const staffCfg = getStaffAuthConfig();
  if (opts && opts.managerAccountOnly && isStaffCloudAccount()) {
    blockIfStaffCloudAccount(actionLabel);
    return;
  }
  if (!staffCfg || !staffCfg.hash) {
    if (isStaffCloudAccount() && !(opts && (opts.allowStaffSignOut || opts.allowStaffWithPw))) {
      blockIfStaffCloudAccount(actionLabel);
      return;
    }
    onVerified();
    return;
  }
  const alwaysPrompt = !!(opts && opts.alwaysPrompt);
  if (!alwaysPrompt && hasFullManagerPrivilege()) {
    onVerified();
    return;
  }
  setPendingCloudPwCallback(onVerified);
  setPendingCloudPwAllowSession(!alwaysPrompt && !isStaffCloudAccount());
  mustEl("cloudActionPwTitle").textContent = "🔒 Xác nhận Mật khẩu Nhân sự";
  setHtml(document.getElementById("cloudActionPwDesc"), alwaysPrompt
    ? `Thao tác <strong>${escXml(actionLabel)}</strong> <strong>luôn yêu cầu xác nhận bằng Mật khẩu Nhân sự</strong> (kể cả khi đang đăng nhập tài khoản Quản lý).`
    : `Thao tác <strong>${escXml(actionLabel)}</strong> được bảo vệ bằng <strong>Mật khẩu Nhân sự</strong> để tránh nhân viên bấm nhầm hoặc sửa sai số liệu.`);
  const inp = document.getElementById("cloudActionPwInput");
  if (inp) { inp.value = ""; inp.type = "password"; }
  const sessWrap = document.getElementById("cloudActionSessionWrap");
  if (sessWrap) sessWrap.style.display = alwaysPrompt ? "none" : "block";
  const sessChk = document.getElementById("chkRememberManagerSession");
  if (sessChk) sessChk.checked = !alwaysPrompt && chkPrefGet("chkRememberManagerSession", false); // mặc định TẮT
  mustEl("cloudActionPwErr").textContent = "";
  mustEl("cloudActionPwHint").textContent = staffCfg.hint ? ("Gợi ý: " + staffCfg.hint) : "";
  mustEl("cloudActionPwModal").classList.add("open");
  setTimeout(() => document.getElementById("cloudActionPwInput")?.focus(), 50);
}

export function closeCloudActionPwModal() {
  setPendingCloudPwCallback(null);
  resetPwFieldAndEye("cloudActionPwInput");
  mustEl("cloudActionPwModal").classList.remove("open");
}
