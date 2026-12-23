// @chunk admin
// V24.3: người đang đăng nhập tự đổi mật khẩu Cloud (tách khỏi phần Admin quản lý tài khoản).
import { checkPwRateLimit, recordPwFail, resetPwFail } from "../app-lock/05-file-password.js";
import { isStaffProtected } from "../app-lock/06-is-staff-protected.js";
import { requireStaffPwForCloud } from "../cloud-sync/04-cloud-profile-file.js";
import { openCloudSyncModal } from "../cloud-sync/15-cloud-modal-ui-p2.js";
import { auditLog } from "../core/audit-log.js";
import { firebaseSdk, needSdk } from "../core/app-globals.js";
import { getCloudStoreId, getSavedCloudConfig } from "../core/cloud-config.js";
import { swallow } from "../core/diag.js";
import { openV751Modal } from "../core/dyn-modal.js";
import { blockIfStaffCloudAccount, isRegionManager } from "../core/manager-guard.js";
import { isManagerActingAsStaff, isPinnedPersonalStaffAccount, isRealStaffAccount, isStaffCloudAccount } from "../core/session-role.js";
import { uiAlert } from "../core/ui-dialogs.js";
import { escXml, showQuickToast } from "../core/ui-toast.js";
import { MIN_CLOUD_PW_LEN } from "../pure/app-keys.js";
import { displayLoginName } from "../pure/login-name.js";
import { clearSessionLoginPwForAlias, refreshOwnLoginAliasAfterPwChange } from "./02-roles-login-session.js";
import { fbAuth, fbDb, needAuthUser } from "../state/cloud-sync.js";
import { acctLoginTimeMs, cloudUser, managerPreviewStaffMode, needUser, setAcctLoginTimeMs } from "../state/session.js";

export function openCloudChangePwModal() {
  if ((typeof isManagerActingAsStaff === "function" && isManagerActingAsStaff())
      || (typeof managerPreviewStaffMode !== "undefined" && managerPreviewStaffMode)) {
    blockIfStaffCloudAccount("Đổi mật khẩu tài khoản đăng nhập Cloud");
    return;
  }
  if (!cloudUser || !cloudUser.email || !fbAuth || !fbAuth.currentUser) {
    uiAlert("⚠️ Bạn chưa đăng nhập tài khoản Firebase Cloud trên máy này!\nHãy đăng nhập Cloud trước khi đổi mật khẩu.");
    if (typeof openCloudSyncModal === "function") openCloudSyncModal();
    return;
  }
  if (!navigator.onLine) {
    uiAlert("⚠️ Cần có kết nối Internet để đổi mật khẩu trực tiếp trên máy chủ Firebase!");
    return;
  }
  if (typeof isRealStaffAccount === "function" && isRealStaffAccount()
      && typeof isPinnedPersonalStaffAccount === "function" && !isPinnedPersonalStaffAccount()
      && typeof isStaffProtected === "function" && isStaffProtected()) {
    requireStaffPwForCloud("Đổi mật khẩu tài khoản dùng chung tại quầy", () => renderCloudChangePwModalInner(), {
      alwaysPrompt: true,
      allowStaffWithPw: true
    });
    return;
  }
  renderCloudChangePwModalInner();
}

export function renderCloudChangePwModalInner() {
  if (!cloudUser || !cloudUser.email) return;
  const dispLogin = displayLoginName(cloudUser.email || "");
  const isStaff = (typeof isStaffCloudAccount === "function") && isStaffCloudAccount();
  const isPinned = (typeof isPinnedPersonalStaffAccount === "function") && isPinnedPersonalStaffAccount();
  const isSharedStaff = (typeof isRealStaffAccount === "function" && isRealStaffAccount()) && !isPinned;
  const roleLabel = isRegionManager()
    ? "🌐 Admin"
    : (!isStaff ? "👑 Quản lý cửa hàng" : (isPinned ? "📌 Nhân viên (TK cá nhân)" : "🖥️ Nhân viên (TK máy chung)"));
  const sharedWarnHtml = isSharedStaff
    ? `<div class="u-b-fffbeb_b-1px-solid-fcd-af71">⚠️ Đây là tài khoản <strong>DÙNG CHUNG tại quầy</strong>. Sau khi đổi mật khẩu, các máy khác dùng chung tài khoản này sẽ cần nhập mật khẩu mới ở lần đăng nhập tiếp theo.</div>`
    : "";
  const bodyHtml = `
    <div class="u-b-f8fafc_b-1px-solid-e2e-601d">
      <div>Tài khoản: <strong>${escXml(dispLogin)}</strong></div>
      <div class="u-mt-2px_fs-12px_c-64748b">Quyền: <strong>${escXml(roleLabel)}</strong></div>
    </div>
    ${sharedWarnHtml}
    <div class="pw-field-group">
      <label for="ccpCurrentPw">Mật khẩu hiện tại</label>
      <input type="password" id="ccpCurrentPw" autocomplete="current-password" placeholder="Nhập mật khẩu đang dùng" />
    </div>
    <div class="pw-field-group">
      <label for="ccpNewPw">Mật khẩu mới (≥ ${MIN_CLOUD_PW_LEN} ký tự)</label>
      <input type="password" id="ccpNewPw" autocomplete="new-password" placeholder="Tối thiểu ${MIN_CLOUD_PW_LEN} ký tự" />
    </div>
    <div class="pw-field-group">
      <label for="ccpNewPw2">Nhập lại mật khẩu mới</label>
      <input type="password" id="ccpNewPw2" autocomplete="new-password" placeholder="Nhập lại mật khẩu mới" data-act-keydown="@enter submitCloudChangePw()" />
    </div>
    <label class="u-d-inline-flex u-ai-center_g-6px_fs-13px-c410">
      <input type="checkbox" id="ccpShowPwChk" data-act-change="toggleCloudChangePwVisibility(this.checked)" />
      Hiện mật khẩu đang gõ
    </label>
    <div id="ccpErr" class="u-c-b91c1c u-fw-600_mh-18px_mb-8px_fs-13px"></div>
    <div class="u-d-flex_g-8px_jc-flex-end_fw-wrap">
      <button type="button" class="btn-white u-mh-42px" data-act-click="closeCloudChangePwModal()">Hủy</button>
      <button type="button" class="btn-blue u-mh-42px" id="btnSubmitCloudChangePw" data-act-click="submitCloudChangePw()">💾 Lưu mật khẩu mới</button>
    </div>`;
  const bd = openV751Modal("cloudChangePwModal", "🔑 Đổi mật khẩu đăng nhập Cloud", bodyHtml, 450, closeCloudChangePwModal);
  if (bd) bd.style.zIndex = "10050";
  setTimeout(() => { const el = document.getElementById("ccpCurrentPw"); if (el) el.focus(); }, 60);
}

export function closeCloudChangePwModal() {
  ["ccpCurrentPw", "ccpNewPw", "ccpNewPw2"].forEach(id => {
    const el = document.getElementById(id);
    if (el) { el.value = ""; el.type = "password"; }
  });
  const chk = document.getElementById("ccpShowPwChk");
  if (chk) chk.checked = false;
  const err = document.getElementById("ccpErr");
  if (err) { err.textContent = ""; err.style.color = "#b91c1c"; }
  const btn = document.getElementById("btnSubmitCloudChangePw");
  if (btn) btn.disabled = false;
  const m = document.getElementById("cloudChangePwModal");
  if (m) m.classList.remove("open");
}

/** @param {boolean} show */
export function toggleCloudChangePwVisibility(show) {
  const t = show ? "text" : "password";
  ["ccpCurrentPw", "ccpNewPw", "ccpNewPw2"].forEach(id => {
    const el = document.getElementById(id);
    if (el) el.type = t;
  });
}

export async function submitCloudChangePw() {
  const err = document.getElementById("ccpErr");
  const curEl = document.getElementById("ccpCurrentPw");
  const newEl = document.getElementById("ccpNewPw");
  const new2El = document.getElementById("ccpNewPw2");
  const btn = document.getElementById("btnSubmitCloudChangePw");
  if (!err) return;
  err.style.color = "#b91c1c";

  const waitSec = (typeof checkPwRateLimit === "function") ? checkPwRateLimit("cloud_change_pw") : 0;
  if (waitSec > 0) {
    err.textContent = `⏳ Nhập sai quá nhiều lần — vui lòng đợi ${waitSec} giây!`;
    return;
  }

  const curPw = curEl ? curEl.value : "";
  const newPw = newEl ? newEl.value : "";
  const newPw2 = new2El ? new2El.value : "";

  if (!curPw) {
    err.textContent = "⚠️ Vui lòng nhập mật khẩu hiện tại.";
    if (curEl) curEl.focus();
    return;
  }
  if (newPw.length < MIN_CLOUD_PW_LEN) {
    err.textContent = `⚠️ Mật khẩu mới phải có tối thiểu ${MIN_CLOUD_PW_LEN} ký tự.`;
    if (newEl) newEl.focus();
    return;
  }
  if (newPw !== newPw2) {
    err.textContent = "⚠️ Hai lần nhập mật khẩu mới không khớp.";
    if (new2El) new2El.focus();
    return;
  }
  if (newPw === curPw) {
    err.textContent = "⚠️ Mật khẩu mới phải khác mật khẩu hiện tại.";
    if (newEl) newEl.focus();
    return;
  }
  if (!cloudUser || !fbAuth || !fbAuth.currentUser) {
    err.textContent = "✖ Phiên đăng nhập Cloud không còn hiệu lực. Vui lòng đăng nhập lại.";
    return;
  }
  if (!navigator.onLine) {
    err.textContent = "⚠️ Đang mất kết nối Internet — chưa thể đổi mật khẩu lúc này.";
    return;
  }

  if (btn) btn.disabled = true;
  err.style.color = "#0369a1";
  err.textContent = "⏳ Đang xác thực & cập nhật mật khẩu trên Cloud...";
  try {
    const u = needAuthUser();
    const emailAuthProv = firebaseSdk() && needSdk().auth && needSdk().auth.EmailAuthProvider;
    if (!emailAuthProv || typeof emailAuthProv.credential !== "function") {
      throw new Error("Không tìm thấy bộ xác thực EmailAuthProvider của Firebase.");
    }
    const cred = emailAuthProv.credential(u.email || needUser().email || "", curPw);
    await u.reauthenticateWithCredential(cred);
    await u.updatePassword(newPw);
    await refreshOwnLoginAliasAfterPwChange(newPw, curPw);
    clearSessionLoginPwForAlias();

    if (typeof resetPwFail === "function") resetPwFail("cloud_change_pw");
    try {
      const t = await u.getIdTokenResult(true);
      if (t && t.authTime) setAcctLoginTimeMs(Date.parse(t.authTime) || acctLoginTimeMs);
    } catch (e) { swallow(e, "02b-admin-temp-code:178"); }
    try {
      if (fbDb) {
        const sid = getCloudStoreId(getSavedCloudConfig());
        await fbDb.ref(`stores/${sid}/mustChangePw/${u.uid}`).remove();
      }
    } catch (e) { swallow(e, "02b-admin-temp-code:184"); }
    try { auditLog("Đổi mật khẩu Cloud", displayLoginName(u.email || cloudUser.email)); } catch (e) { swallow(e, "02b-admin-temp-code:185"); }
    closeCloudChangePwModal();
    if (typeof showQuickToast === "function") showQuickToast("🔑 Đã cập nhật mật khẩu Cloud thành công!");
    uiAlert("✅ Đổi mật khẩu đăng nhập Cloud thành công!\n\n• Tài khoản hiện tại trên máy này vẫn giữ nguyên phiên làm việc.\n• Từ lần đăng nhập sau (hoặc trên máy khác), hãy dùng mật khẩu mới.");
  } catch (e) {
    if (btn) btn.disabled = false;
    err.style.color = "#b91c1c";
    const code = (e && e.code) ? String(e.code) : "";
    if (code === "auth/wrong-password" || code === "auth/invalid-credential" || code === "auth/invalid-login-credentials") {
      const f = (typeof recordPwFail === "function") ? recordPwFail("cloud_change_pw") : { locked: false, failsLeft: 4 };
      err.textContent = f.locked
        ? "🔒 Nhập sai 5 lần liên tiếp — tạm khóa trong 30 giây!"
        : `✖ Mật khẩu hiện tại không đúng (còn ${f.failsLeft} lần thử)!`;
      if (curEl) { curEl.focus(); curEl.select(); }
    } else if (code === "auth/weak-password") {
      err.textContent = `✖ Mật khẩu mới quá yếu (cần tối thiểu ${MIN_CLOUD_PW_LEN} ký tự).`;
    } else if (code === "auth/too-many-requests") {
      err.textContent = "⏳ Tài khoản tạm khóa do thử quá nhiều lần. Vui lòng đợi ít phút rồi thử lại!";
    } else if (code === "auth/network-request-failed") {
      err.textContent = "⚠️ Lỗi kết nối mạng tới máy chủ Firebase. Hãy kiểm tra Internet rồi thử lại.";
    } else {
      err.textContent = "✖ Không đổi được mật khẩu: " + (e && e.message ? e.message : String(e));
    }
  }
}
