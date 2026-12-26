// @chunk admin
// V24.3: người đang đăng nhập tự đổi mật khẩu Cloud (tách khỏi phần Admin quản lý tài khoản).
import { checkPwRateLimit, recordPwFail, resetPwFail } from "../core/pw-rate-limit.js";
import { isStaffProtected } from "../core/staff-protect.js";
import { requireStaffPwForCloud } from "../core/cloud-action-pw.js";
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
import { aliasLoginBaseName, displayLoginName } from "../pure/login-name.js";
import { loginAliasPwKey } from "../core/login-alias.js";
import { clearSessionLoginPwForAlias, refreshOwnLoginAliasAfterPwChange, writeOwnLoginAlias } from "./02-roles-login-session.js";
import { mustEl } from "../core/dom.js";
import { setHtml } from "../core/safe-html.js";
import { fbAuth, fbDb, needAuthUser, needDb } from "../state/cloud-sync.js";
import { acctLoginTimeMs, cloudUser, managerPreviewStaffMode, needUser, sessionLoginPwForAlias, setAcctLoginTimeMs, setSessionLoginPwForAlias } from "../state/session.js";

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

// V27.3: tài khoản mã tạm đăng nhập bằng khóa tra cứu gắn với mật khẩu. Ghi khóa của mật khẩu mới TRƯỚC, ghi không được thì chưa đổi mật khẩu:
// trước đây đổi xong mà ghi khóa lỗi thì lần sau không vào được bằng tên.
/** @param {string} newPw @param {string} oldPw */
async function changeOwnPassword(newPw, oldPw) {
  const u = needAuthUser();
  const base = aliasLoginBaseName(u.email);
  const storeId = getCloudStoreId(getSavedCloudConfig());
  let wrote = false;
  if (base) {
    try { wrote = await writeOwnLoginAlias(base, newPw, []); }
    catch (e) { throw new Error(`chưa lưu được tên đăng nhập cho mật khẩu mới nên mật khẩu CHƯA đổi (${(e && e.message) || e}). Kiểm tra mạng rồi thử lại.`); }
  }
  try {
    await u.updatePassword(newPw);
  } catch (e) {
    // Mất mạng giữa chừng thì chưa biết máy chủ đã đổi hay chưa: giữ cả 2 khóa để mật khẩu nào cũng vào được.
    if (wrote && String(e && e.code) !== "auth/network-request-failed") {
      try { await needDb().ref(`stores/${storeId}/loginAlias/${loginAliasPwKey(base, newPw, storeId)}`).remove(); } catch (e2) { swallow(e2, "02c-change-password:alias"); }
    }
    throw e;
  }
  await refreshOwnLoginAliasAfterPwChange(newPw, oldPw);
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
    await changeOwnPassword(newPw, curPw);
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

// Vừa đăng nhập thì so thẳng; đã F5 (không còn giữ mật khẩu trong bộ nhớ) thì hỏi Firebase xem mật khẩu gõ vào có phải mật khẩu hiện tại không.
/** @param {string} pw @param {string} oldPw */
async function isSameAsCurrentPw(pw, oldPw) {
  if (oldPw) return pw === oldPw;
  const u = needAuthUser(), prov = firebaseSdk()?.auth?.EmailAuthProvider;
  if (!prov || typeof u.reauthenticateWithCredential !== "function") return false;
  try { await u.reauthenticateWithCredential(prov.credential(u.email || "", pw)); return true; } catch { return false; }
}
// Thêm ô mật khẩu tạm và nút đăng xuất vào bảng bắt đổi mật khẩu (bảng này không có nút đóng).
function askTempPw() {
  setSessionLoginPwForAlias("");
  const old = document.getElementById("fcpOld");
  if (old) { old.value = ""; old.focus(); return; }
  setHtml(mustEl("fcpOldWrap"), `<div class="pw-field-group"><label for="fcpOld">Mật khẩu tạm đang dùng</label><input type="password" id="fcpOld" autocomplete="current-password" /></div>
    <button type="button" class="btn-white u-mh-44px_w-100pct" data-act-click="signOutFirebaseCloud()">🚪 Đăng xuất</button>`);
  document.getElementById("fcpOld")?.focus();
}
export async function submitForceChangePw() {
  const a = document.getElementById("fcpNew")?.value || "";
  const b = document.getElementById("fcpNew2")?.value || "";
  const err = mustEl("fcpErr");
  if (a.length < MIN_CLOUD_PW_LEN) { err.textContent = `Mật khẩu tối thiểu ${MIN_CLOUD_PW_LEN} ký tự.`; return; }
  if (a !== b) { err.textContent = "Hai lần nhập không khớp."; return; }
  err.textContent = "⏳ Đang lưu...";
  try {
    const oldPw = sessionLoginPwForAlias || document.getElementById("fcpOld")?.value || "";
    if (await isSameAsCurrentPw(a, oldPw)) { err.textContent = "Mật khẩu mới phải KHÁC mật khẩu tạm vừa dùng để đăng nhập."; return; }
    try { await changeOwnPassword(a, oldPw); } catch (e) {
      // V27.3: Firebase chỉ cho đổi mật khẩu khi vừa đăng nhập. Để lâu / mở lại trang thì xác nhận bằng mật khẩu tạm rồi đổi tiếp.
      if (String(e && e.code) !== "auth/requires-recent-login") throw e;
      if (!oldPw) { askTempPw(); err.textContent = "Bạn đăng nhập đã lâu: nhập mật khẩu tạm đang dùng rồi bấm Lưu lại."; return; }
      await needAuthUser().reauthenticateWithCredential(needSdk().auth.EmailAuthProvider.credential(needAuthUser().email || "", oldPw));
      await changeOwnPassword(a, oldPw);
    }
    clearSessionLoginPwForAlias();
    const storeId = getCloudStoreId(getSavedCloudConfig());
    await needDb().ref(`stores/${storeId}/mustChangePw/${needUser().uid}`).remove();
    try { auditLog("Đổi mật khẩu sau mã tạm", displayLoginName(needUser().email)); } catch (e) { swallow(e, "02-roles-login-session:404"); }
    const m = document.getElementById("forceChangePwModal");
    if (m) m.classList.remove("open");
    uiAlert("✅ Đã đặt mật khẩu mới. Lần sau đăng nhập bằng mật khẩu này.");
  } catch (e2) {
    if (/wrong-password|invalid-credential|invalid-login-credentials/.test(String(e2 && e2.code))) {
      askTempPw();
      err.textContent = "✖ Mật khẩu tạm không đúng. Nhập lại, hoặc nhờ Admin cấp mã mới.";
      return;
    }
    err.textContent = "✖ Không lưu được: " + (e2 && e2.message ? e2.message : e2);
  }
}
