// @chunk admin
// Đổi mật khẩu Cloud, tạm khóa / kích đăng xuất / cấp mã tạm (tách từ 02-roles-login-session.js vào chunk-admin).
import { requireStaffPwForCloud } from "../cloud-sync/04-cloud-profile-file.js";
import { openCloudSyncModal } from "../cloud-sync/15-cloud-modal-ui-p2.js";
import { getCloudStoreId, getSavedCloudConfig } from "../core/cloud-config.js";
import { swallow } from "../core/diag.js";
import { isManagerActingAsStaff, isPinnedPersonalStaffAccount, isRealStaffAccount, isStaffCloudAccount } from "../core/session-role.js";
import { uiAlert, uiConfirm } from "../core/ui-dialogs.js";
import { escXml, showQuickToast } from "../core/ui-toast.js";
import { checkPwRateLimit, recordPwFail, resetPwFail } from "../print-export-storage/05-file-password.js";
import { isStaffProtected } from "../print-export-storage/06-is-staff-protected.js";
import { LEGACY_LOGIN_DOMAIN } from "../pure/app-keys.js";
import { cloudUser, fbAuth, fbDb } from "../state/cloud-sync.js";
import { acctLoginTimeMs, managerPreviewStaffMode, regionIssueTempCodeBusy, setAcctLoginTimeMs, setRegionIssueTempCodeBusy } from "../state/undo-auth-admin.js";
import { cleanUsername, displayLoginName } from "./02-display-login-name.js";
import { clearSessionLoginPwForAlias, loginAliasPwKey, refreshOwnLoginAliasAfterPwChange, regionFindLoginAliasesFor } from "./02-roles-login-session.js";
import { auditLog, openV751Modal } from "./04-late-submits-audit-backup.js";
import { loadRegionRolesList } from "./05b-admin-roles-ui.js";
import { blockIfNotRegion, isRegionManager } from "./06-staff-code-unlock-p2.js";
import { blockIfStaffCloudAccount } from "./07-act-as-staff.js";
import { firebaseSdk } from "../core/app-globals.js";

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
    ? `<div style="background:#fffbeb; border:1px solid #fcd34d; color:#92400e; border-radius:8px; padding:8px 10px; font-size:12.5px; line-height:1.45; margin-bottom:10px;">⚠️ Đây là tài khoản <strong>DÙNG CHUNG tại quầy</strong>. Sau khi đổi mật khẩu, các máy khác dùng chung tài khoản này sẽ cần nhập mật khẩu mới ở lần đăng nhập tiếp theo.</div>`
    : "";
  const bodyHtml = `
    <div style="background:#f8fafc; border:1px solid #e2e8f0; border-radius:8px; padding:8px 10px; margin-bottom:10px; font-size:13px; color:#334155;">
      <div>Tài khoản: <strong>${escXml(dispLogin)}</strong></div>
      <div style="margin-top:2px; font-size:12px; color:#64748b;">Quyền: <strong>${escXml(roleLabel)}</strong></div>
    </div>
    ${sharedWarnHtml}
    <div class="pw-field-group">
      <label for="ccpCurrentPw">Mật khẩu hiện tại</label>
      <input type="password" id="ccpCurrentPw" autocomplete="current-password" placeholder="Nhập mật khẩu đang dùng" />
    </div>
    <div class="pw-field-group">
      <label for="ccpNewPw">Mật khẩu mới (≥ 6 ký tự)</label>
      <input type="password" id="ccpNewPw" autocomplete="new-password" placeholder="Tối thiểu 6 ký tự" />
    </div>
    <div class="pw-field-group">
      <label for="ccpNewPw2">Nhập lại mật khẩu mới</label>
      <input type="password" id="ccpNewPw2" autocomplete="new-password" placeholder="Nhập lại mật khẩu mới" data-act-keydown="@enter submitCloudChangePw()" />
    </div>
    <label style="display:inline-flex; align-items:center; gap:6px; font-size:13px; color:#475569; cursor:pointer; margin:4px 0 8px;">
      <input type="checkbox" id="ccpShowPwChk" data-act-change="toggleCloudChangePwVisibility(this.checked)" />
      Hiện mật khẩu đang gõ
    </label>
    <div id="ccpErr" style="color:#b91c1c; font-weight:600; min-height:18px; margin-bottom:8px; font-size:13px;"></div>
    <div style="display:flex; gap:8px; justify-content:flex-end; flex-wrap:wrap;">
      <button type="button" class="btn-white" style="min-height:42px;" data-act-click="closeCloudChangePwModal()">Hủy</button>
      <button type="button" class="btn-blue" id="btnSubmitCloudChangePw" style="min-height:42px;" data-act-click="submitCloudChangePw()">💾 Lưu mật khẩu mới</button>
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
  if (newPw.length < 6) {
    err.textContent = "⚠️ Mật khẩu mới phải có tối thiểu 6 ký tự.";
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
    const u = fbAuth.currentUser;
    const emailAuthProv = firebaseSdk() && firebaseSdk().auth && firebaseSdk().auth.EmailAuthProvider;
    if (!emailAuthProv || typeof emailAuthProv.credential !== "function") {
      throw new Error("Không tìm thấy bộ xác thực EmailAuthProvider của Firebase.");
    }
    const cred = emailAuthProv.credential(u.email || cloudUser.email, curPw);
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
      err.textContent = "✖ Mật khẩu mới quá yếu (cần tối thiểu 6 ký tự).";
    } else if (code === "auth/too-many-requests") {
      err.textContent = "⏳ Tài khoản tạm khóa do thử quá nhiều lần. Vui lòng đợi ít phút rồi thử lại!";
    } else if (code === "auth/network-request-failed") {
      err.textContent = "⚠️ Lỗi kết nối mạng tới máy chủ Firebase. Hãy kiểm tra Internet rồi thử lại.";
    } else {
      err.textContent = "✖ Không đổi được mật khẩu: " + (e && e.message ? e.message : String(e));
    }
  }
}

export async function regionToggleLock(uid, lockIt) {
  if (blockIfNotRegion("Tạm khóa / mở khóa tài khoản")) return;
  const storeId = getCloudStoreId(getSavedCloudConfig());
  const ref = fbDb.ref(`stores/${storeId}/roles/${uid}`);
  try {
    const cur = String((await ref.once("value")).val() || "");
    const base = cur.indexOf("off:") === 0 ? cur.slice(4) : cur;
    if (base !== "manager" && base !== "staff") { uiAlert("Không đổi được tài khoản này."); return; }
    if (!(await uiConfirm(lockIt
      ? `⏸ TẠM KHÓA tài khoản ${uid}?\nNgười này bị đăng xuất ngay trên mọi máy và không xem / sửa được số liệu cho tới khi mở khóa.`
      : `▶ MỞ KHÓA tài khoản ${uid}?`))) return;
    await ref.set(lockIt ? "off:" + base : base);
    try { auditLog(lockIt ? "Tạm khóa tài khoản" : "Mở khóa tài khoản", uid); } catch (e) { swallow(e, "02b-admin-temp-code:223"); }
    showQuickToast(lockIt ? "⏸ Đã tạm khóa tài khoản" : "▶ Đã mở khóa tài khoản");
  } catch (err) { uiAlert("✖ Firebase không cho đổi: " + (err && err.message ? err.message : err) + "\n\n(Kiểm tra đã dán Rules mới nhất chưa — Admin: Phân quyền → 📋 Copy Rules Firebase.)"); }
  loadRegionRolesList();
}

export async function regionKickSessions(uid) {
  if (blockIfNotRegion("Đăng xuất tài khoản trên mọi máy")) return;
  if (!(await uiConfirm(`⎋ ĐĂNG XUẤT tài khoản ${uid} trên MỌI máy?\nNgười đó phải đăng nhập lại mới dùng tiếp được.`))) return;
  const storeId = getCloudStoreId(getSavedCloudConfig());
  try {
    await fbDb.ref(`stores/${storeId}/kick/${uid}`).set(firebaseSdk().database.ServerValue.TIMESTAMP);
    try { auditLog("Đăng xuất từ xa", uid); } catch (e) { swallow(e, "02b-admin-temp-code:235"); }
    showQuickToast("⎋ Đã yêu cầu đăng xuất trên mọi máy");
  } catch (err) { uiAlert("✖ Firebase không cho ghi: " + (err && err.message ? err.message : err) + "\n\n(Kiểm tra đã dán Rules mới nhất chưa — Admin: Phân quyền → 📋 Copy Rules Firebase.)"); }
}

export function makeTempCode() {
  const A = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
  const r = new Uint32Array(8);
  crypto.getRandomValues(r);
  return Array.from(r, x => A[x % A.length]).join("");
}

export async function regionIssueTempCode(uid) {
  if (regionIssueTempCodeBusy) { showQuickToast("⏳ Đang cấp mã tạm — vui lòng chờ..."); return; }
  setRegionIssueTempCodeBusy(true);
  try { return await regionIssueTempCodeInner(uid); } finally { setRegionIssueTempCodeBusy(false); }
}

export async function regionIssueTempCodeInner(uid) {
  if (blockIfNotRegion("Cấp mã tạm đăng nhập")) return;
  if (!fbDb || !navigator.onLine) { uiAlert("Cần có mạng và đang kết nối Cloud."); return; }
  const storeId = getCloudStoreId(getSavedCloudConfig());
  const base = fbDb.ref(`stores/${storeId}`);
  let tmpApp = null;
  let createdUser = null;
  try {
    const roleRaw = String((await base.child(`roles/${uid}`).once("value")).val() || "");
    const nameFull = String((await base.child(`roleNames/${uid}`).once("value")).val() || "");
    const prevSlot = String((await base.child(`staffSlots/${uid}`).once("value")).val() || "").trim();
    const username = cleanUsername(displayLoginName(nameFull.split(" — ")[0].trim()));
    const role = (roleRaw.indexOf("off:") === 0 ? roleRaw.slice(4) : roleRaw);
    if (!/^[a-z0-9][a-z0-9._-]{2,29}$/.test(username) || (role !== "manager" && role !== "staff")) { uiAlert("Chỉ cấp mã tạm cho tài khoản tạo bằng tên đăng nhập (Quản lý / Nhân viên)."); return; }
    if (!(await uiConfirm(`🔑 Cấp MÃ TẠM cho "${username}"?\n• Mật khẩu cũ hết dùng được, người đó bị đăng xuất trên mọi máy.\n• Đăng nhập bằng tên "${username}" + mã tạm, rồi phải đặt mật khẩu mới ngay.`))) return;
    const code = makeTempCode();
    const newEmail = `${username}.t${Date.now().toString(36)}@${LEGACY_LOGIN_DOMAIN}`;
    tmpApp = firebaseSdk().initializeApp(getSavedCloudConfig(), "hni23_ma_tam_" + Date.now());
    const cred = await tmpApp.auth().createUserWithEmailAndPassword(newEmail, code);
    createdUser = cred.user;
    const newUid = createdUser.uid;
    const TS = firebaseSdk().database.ServerValue.TIMESTAMP;
    const up = {};
    up[`roles/${newUid}`] = roleRaw.indexOf("off:") === 0 ? roleRaw : role;
    up[`roleNames/${newUid}`] = nameFull;
    if (prevSlot === "*" || /^[0-8]$/.test(prevSlot)) {
      up[`staffSlots/${newUid}`] = prevSlot;
      up[`staffSlots/${uid}`] = null;
    }
    const oldAliases = await regionFindLoginAliasesFor(storeId, username);
    oldAliases.keys.forEach(k => { up[`loginAlias/${k}`] = null; });
    up[`loginAlias/${loginAliasPwKey(username, code, storeId)}`] = { email: newEmail, at: TS };
    up[`mustChangePw/${newUid}`] = true;
    up[`roles/${uid}`] = null;
    up[`roleNames/${uid}`] = null;
    up[`kick/${uid}`] = TS;
    await base.update(up);
    createdUser = null;
    try { await tmpApp.auth().signOut(); } catch (e) { swallow(e, "02b-admin-temp-code:291"); }
    try { auditLog("Cấp mã tạm đăng nhập", username); } catch (e) { swallow(e, "02b-admin-temp-code:292"); }
    uiAlert(`✅ MÃ TẠM cho "${username}":\n\n      ${code}\n\nGửi riêng cho người đó. Đăng nhập: tên "${username}" + mã trên, sau đó web bắt đặt mật khẩu mới.`);
  } catch (err) {
    if (createdUser) { try { await createdUser.delete(); } catch (e) { swallow(e, "02b-admin-temp-code:295"); } createdUser = null; }
    const ecode = err && err.code ? String(err.code) : "";
    if (ecode === "auth/admin-restricted-operation") uiAlert("✖ Firebase đang TẮT tạo tài khoản (sign-up) nên không cấp được mã tạm.\nVào Console → Authentication → Settings → User actions → tick \"Enable create (sign-up)\" → Save, rồi thử lại.");
    else uiAlert("✖ Không cấp được mã tạm: " + (err && err.message ? err.message : err) + "\n\n(Kiểm tra đã dán Rules mới nhất chưa — Admin: Phân quyền → 📋 Copy Rules Firebase.)");
  } finally {
    if (tmpApp) {
      try { await tmpApp.auth().signOut(); } catch (e) { swallow(e, "02b-admin-temp-code:301"); }
      try { await tmpApp.delete(); } catch (e) { swallow(e, "02b-admin-temp-code:302"); }
    }
  }
  loadRegionRolesList();
}
