import { ALIAS_LOGIN_EMAIL_RE, CHK_PREF_IDS, CHK_PREF_KEY, CLOUD_ROLES_STORAGE_KEY, LEGACY_LOGIN_DOMAIN, LOGIN_DOMAIN } from "../pure/app-keys.js";
import { acctLoginTimeMs, acctWatchBaselineRole, acctWatchKickRef, acctWatchRoleFailed, acctWatchRoleRef, cloudRoleFetchFailed, cloudServerRole, managerPreviewStaffMode, regionIssueTempCodeBusy, setAcctLoginTimeMs, setAcctWatchBaselineRole, setAcctWatchKickRef, setAcctWatchRoleFailed, setAcctWatchRoleRef, setRegionIssueTempCodeBusy } from "../state/undo-auth-admin.js";
import { applyCloudRoleBodyClass, blockIfStaffCloudAccount, isManagerActingAsStaff, lockManagerSessionNow, updateManagerSessionUI } from "./07-act-as-staff.js";
import { auditLog, openV751Modal } from "./04-late-submits-audit-backup.js";
import { blockIfNotRegion, isPinnedPersonalStaffAccount, isRealStaffAccount, isRegionManager, isStaffCloudAccount } from "./06-staff-code-unlock.js";
import { checkPwRateLimit, recordPwFail, resetPwFail } from "../print-export-storage/05-file-password.js";
import { clearStoredCloudVerifiedUid, signOutFirebaseCloud } from "../cloud-sync/05-login-gate-signout.js";
import { cloudUser, fbAuth, fbDb } from "../state/cloud-sync.js";
import { deriveStretchedHashV2, sha256Hex } from "../pure/password-hash.js";
import { escXml, showQuickToast } from "../print-export-storage/03-export-excel-json.js";
import { getCloudStoreId, getSavedCloudConfig } from "../cloud-sync/02-firebase-sdk-session.js";
import { isStaffProtected } from "../print-export-storage/06-staff-password.js";
import { loadRegionRolesList, retryCloudRoleFetchIfNeeded } from "./05-admin-accounts-roles.js";
import { markLocalUpdatedAndSync } from "../print-export-storage/07-folder-sync-portable.js";
import { openCloudSyncModal, requireStaffPwForCloud } from "../cloud-sync/15-cloud-modal-ui.js";
import { safeStorageSet } from "../core/01-core-dialogs-state.js";
import { stopActiveDevicesWatcher } from "./03-device-presence.js";
import { stopNotifyQueueWatcher } from "./09-gateway-notify.js";
import { setHtml } from "../core/safe-html.js";
import { uiAlert, uiConfirm } from "../core/ui-dialogs.js";

// ==================== BẢO VỆ DÒNG SỐ LIỆU BÁO CÁO & PHIÊN QUẢN LÝ + NHẬT KÝ NGÀY ====================

// ==================== PHÂN QUYỀN 2 TÀI KHOẢN FIREBASE (QUẢN LÝ vs. NHÂN VIÊN QUẦY) ====================

export function getManagerEmailsList() {
  try {
    const raw = JSON.parse(localStorage.getItem(CLOUD_ROLES_STORAGE_KEY) || "null");
    const arr = (raw && Array.isArray(raw.managerEmails)) ? raw.managerEmails : [];
    return arr.map(e => String(e || "").trim().toLowerCase()).filter(Boolean);
  } catch {
    return [];
  }
}

export function saveManagerEmailsList(emails, skipSync) {
  const clean = Array.from(new Set(
    (Array.isArray(emails) ? emails : []).map(e => String(e || "").trim().toLowerCase()).filter(e => e.includes("@"))
  ));
  try {
    safeStorageSet(CLOUD_ROLES_STORAGE_KEY, JSON.stringify({ managerEmails: clean }));
  } catch {}
  applyCloudRoleBodyClass();
  if (!skipSync) markLocalUpdatedAndSync();
  return clean;
}

export function getCloudRole() {
  if (!cloudUser || !cloudUser.email) return "local";
  if (cloudServerRole === "region" || cloudServerRole === "manager" || cloudServerRole === "staff") return cloudServerRole;
  // không đọc được quyền (mạng lỗi / chưa cấp quyền) -> coi là Nhân viên (quyền thấp nhất), KHÔNG đoán theo danh sách Email cũ
  return "staff";
}

// ==================== TÊN ĐĂNG NHẬP (không cần email thật) ====================
export function normalizeLoginId(v, domain) {
  const s = String(v || "").trim();
  if (!s) return "";
  if (s.indexOf("@") >= 0) return s;
  return s.toLowerCase().replace(/[^a-z0-9._-]/g, "") + "@" + (domain || LOGIN_DOMAIN);
}
export function displayLoginName(email) {
  const e = String(email || "");
  const lo = e.toLowerCase();
  for (const d of [LOGIN_DOMAIN, LEGACY_LOGIN_DOMAIN]) {
    if (lo.endsWith("@" + d)) return e.slice(0, -(d.length + 1));
  }
  return e;
}
export function cleanUsername(v) { return String(v || "").trim().toLowerCase(); }

// ==================== KHÓA TẠM / ĐĂNG XUẤT TỪ XA / MÃ TẠM ====================
export function loginAliasKey(u) { return cleanUsername(u).replace(/[^a-z0-9._-]/g, "").replace(/\./g, ","); }
export function loginAliasHashKey(u, storeIdOpt) {
  const cleanU = loginAliasKey(u);
  if (!cleanU) return "";
  const sid = String(storeIdOpt || (typeof getCloudStoreId === "function" && typeof getSavedCloudConfig === "function" ? getCloudStoreId(getSavedCloudConfig()) : "HNI23") || "HNI23").trim().toUpperCase() || "HNI23";
  return "h_" + sha256Hex("hni23_alias_v1|" + sid + "|" + cleanU).slice(0, 32);
}
// V16.0 (L1): khóa tra cứu tên đăng nhập của TK "mã tạm" gắn với MẬT KHẨU (p_ = băm kéo giãn tên + mật khẩu + mã kho).
// Người lạ chỉ biết tên đăng nhập thì KHÔNG tra được email nữa. Khóa cũ (h_ / tên thường) chỉ còn để chuyển tiếp:
// đăng nhập thành công bằng khóa cũ thì app tự ghi khóa p_ mới và xóa khóa cũ.
export function loginAliasPwKey(u, pw, storeIdOpt) {
  const cleanU = loginAliasKey(u);
  if (!cleanU || !pw) return "";
  const sid = String(storeIdOpt || (typeof getCloudStoreId === "function" && typeof getSavedCloudConfig === "function" ? getCloudStoreId(getSavedCloudConfig()) : "HNI23") || "HNI23").trim().toUpperCase() || "HNI23";
  return "p_" + deriveStretchedHashV2("hni23_alias_v2", cleanU + "|" + String(pw), sid).slice(3, 43);
}
export function aliasLoginBaseName(email) {
  const m = ALIAS_LOGIN_EMAIL_RE.exec(String(email || "").trim().toLowerCase());
  return m ? m[1] : "";
}
export async function resolveLoginEmail(v, pw) {
  const s = String(v || "").trim();
  if (!s || s.indexOf("@") >= 0) return { email: s, legacyKeys: [] };
  const u = cleanUsername(s).replace(/[^a-z0-9._-]/g, "");
  const okAlias = a => a && typeof a.email === "string" && /@hni23\.local$/.test(a.email);
  try {
    if (fbDb) {
      const storeId = getCloudStoreId(getSavedCloudConfig());
      const pKey = loginAliasPwKey(u, pw, storeId);
      if (pKey) {
        const pa = (await fbDb.ref(`stores/${storeId}/loginAlias/${pKey}`).once("value")).val();
        if (okAlias(pa)) return { email: pa.email, legacyKeys: [] };
      }
      const hKey = loginAliasHashKey(u, storeId);
      if (hKey) {
        const ha = (await fbDb.ref(`stores/${storeId}/loginAlias/${hKey}`).once("value")).val();
        if (okAlias(ha)) return { email: ha.email, legacyKeys: [hKey], username: u };
      }
      const plainKey = loginAliasKey(u);
      const a = (await fbDb.ref(`stores/${storeId}/loginAlias/${plainKey}`).once("value")).val();
      if (okAlias(a)) return { email: a.email, legacyKeys: [plainKey], username: u };
    }
  } catch {}
  return { email: normalizeLoginId(u), legacyKeys: [] };
}
// Ghi khóa tra cứu p_ của CHÍNH MÌNH (Rules chỉ cho trỏ về email của người đang đăng nhập) và xóa các khóa cũ.
export async function writeOwnLoginAlias(username, pw, removeKeys) {
  const cu = (fbAuth && fbAuth.currentUser) || cloudUser;
  if (!fbDb || !cu || !cu.email) return false;
  const storeId = getCloudStoreId(getSavedCloudConfig());
  const email = String(cu.email).toLowerCase();
  const pKey = loginAliasPwKey(username, pw, storeId);
  if (!pKey || !/@hni23\.local$/.test(email)) return false;
  await fbDb.ref(`stores/${storeId}/loginAlias/${pKey}`).set({ email, at: window.firebase.database.ServerValue.TIMESTAMP });
  for (const k of (removeKeys || [])) {
    if (k && k !== pKey) { try { await fbDb.ref(`stores/${storeId}/loginAlias/${k}`).remove(); } catch {} }
  }
  return true;
}
// Sau khi TK mã tạm đổi mật khẩu: ghi khóa p_ theo mật khẩu mới, xóa khóa theo mật khẩu cũ (nếu biết).
export async function refreshOwnLoginAliasAfterPwChange(newPw, oldPwOpt) {
  try {
    const cu = (fbAuth && fbAuth.currentUser) || cloudUser;
    const base = aliasLoginBaseName(cu && cu.email);
    if (!base) return;
    const storeId = getCloudStoreId(getSavedCloudConfig());
    const oldKey = oldPwOpt ? loginAliasPwKey(base, oldPwOpt, storeId) : "";
    await writeOwnLoginAlias(base, newPw, oldKey ? [oldKey] : []);
  } catch (e) { console.warn("Không cập nhật được khóa tra cứu tên đăng nhập:", e); }
}
// Admin: tìm mọi khóa tra cứu đang trỏ về TK mã tạm của 1 tên đăng nhập (đọc cả nhánh — Rules chỉ cho Admin).
export async function regionFindLoginAliasesFor(storeId, username) {
  const u = loginAliasKey(username);
  const out = { keys: [], latestEmail: "", latestAt: -1 };
  if (!u || !fbDb) return out;
  const hKey = loginAliasHashKey(u, storeId);
  out.keys.push(u);
  if (hKey) out.keys.push(hKey);
  const all = (await fbDb.ref(`stores/${storeId}/loginAlias`).once("value")).val() || {};
  const base = u.replace(/,/g, ".");
  Object.keys(all).forEach(k => {
    const em = all[k] && typeof all[k].email === "string" ? all[k].email.toLowerCase() : "";
    if (aliasLoginBaseName(em) !== base) return;
    if (!out.keys.includes(k)) out.keys.push(k);
    const at = Number(all[k].at) || 0;
    if (at > out.latestAt) { out.latestAt = at; out.latestEmail = em; }
  });
  return out;
}
// Admin vừa đặt lại MK qua Gateway cho TK mã tạm: thay mọi khóa cũ bằng 1 khóa p_ theo mật khẩu mới.
export async function regionRewriteLoginAliasForNewPw(storeId, username, newPw) {
  const found = await regionFindLoginAliasesFor(storeId, username);
  if (!found.latestEmail) return false;
  const up = {};
  found.keys.forEach(k => { up[k] = null; });
  const pKey = loginAliasPwKey(username, newPw, storeId);
  up[pKey] = { email: found.latestEmail, at: window.firebase.database.ServerValue.TIMESTAMP };
  await fbDb.ref(`stores/${storeId}/loginAlias`).update(up);
  return true;
}
// đăng nhập bằng tên: thử @hni23.vn trước, sai thì thử tài khoản cũ @hni23.local
export async function signInWithLoginId(v, pw) {
  const s = String(v || "").trim();
  const res = await resolveLoginEmail(s, pw);
  const first = res.email;
  let cred;
  try {
    cred = await fbAuth.signInWithEmailAndPassword(first, pw);
  } catch (err) {
    const code = err && err.code ? String(err.code) : "";
    const notFound = code === "auth/invalid-credential" || code === "auth/user-not-found" || code === "auth/wrong-password" || code === "auth/invalid-login-credentials";
    const legacy = normalizeLoginId(s, LEGACY_LOGIN_DOMAIN);
    if (!notFound || s.indexOf("@") >= 0 || !legacy || !first.toLowerCase().endsWith("@" + LOGIN_DOMAIN)) throw err; // có mã tạm (alias) thì không thử tài khoản cũ
    try { return await fbAuth.signInWithEmailAndPassword(legacy, pw); } catch { throw err; }
  }
  // vào được bằng khóa tra cứu kiểu cũ -> chuyển sang khóa p_ (gắn mật khẩu) và xóa khóa cũ, không chặn đăng nhập.
  if (res.legacyKeys && res.legacyKeys.length && res.username) {
    const u = res.username;
    setTimeout(() => {
      writeOwnLoginAlias(u, pw, res.legacyKeys).catch(e => console.warn("Chưa chuyển được khóa tra cứu tên đăng nhập:", e));
    }, 0);
  }
  return cred;
}
export function stopAccountWatchers(keepActiveDevices) {
  try { if (acctWatchRoleRef) acctWatchRoleRef.off(); } catch {}
  try { if (acctWatchKickRef) acctWatchKickRef.off(); } catch {}
  if (!keepActiveDevices) {
    try { if (typeof stopActiveDevicesWatcher === "function") stopActiveDevicesWatcher(); } catch {}
    try { if (typeof stopNotifyQueueWatcher === "function") stopNotifyQueueWatcher(); } catch {}
  }
  setAcctWatchRoleRef(null); setAcctWatchKickRef(null);
  setAcctWatchBaselineRole(null); setAcctWatchRoleFailed(false);
}
export async function startAccountWatchers(storeId) {
  stopAccountWatchers(true);
  if (!fbDb || !cloudUser || !fbAuth || !fbAuth.currentUser) return;
  try { const t = await fbAuth.currentUser.getIdTokenResult(); setAcctLoginTimeMs(Date.parse(t.authTime) || 0); } catch { setAcctLoginTimeMs(0); }
  if (!fbDb || !cloudUser) return;
  const uid = cloudUser.uid;
  setAcctWatchBaselineRole(cloudServerRole || "");
  setAcctWatchRoleFailed(!!cloudRoleFetchFailed);
  setAcctWatchRoleRef(fbDb.ref(`stores/${storeId}/roles/${uid}`));
  acctWatchRoleRef.on("value", snap => {
    const v = String(snap.val() || "").trim().toLowerCase();
    if (v.indexOf("off:") === 0) {
      try { if (typeof clearStoredCloudVerifiedUid === "function") clearStoredCloudVerifiedUid(); } catch {}
      signOutFirebaseCloud("⏸ Tài khoản của bạn vừa bị ADMIN TẠM KHÓA.\nĐã đăng xuất trên máy này.");
      return;
    }
    if (!v) {
      if (acctWatchBaselineRole) {
        try { if (typeof clearStoredCloudVerifiedUid === "function") clearStoredCloudVerifiedUid(); } catch {}
        signOutFirebaseCloud("⛔ Tài khoản của bạn vừa bị THU QUYỀN.\nĐã đăng xuất trên máy này.");
      } else if (acctWatchRoleFailed && typeof retryCloudRoleFetchIfNeeded === "function") {
        retryCloudRoleFetchIfNeeded();
      }
      return;
    }
    if (acctWatchRoleFailed) {
      setAcctWatchBaselineRole(v);
      setAcctWatchRoleFailed(false);
      if (cloudRoleFetchFailed && typeof retryCloudRoleFetchIfNeeded === "function") retryCloudRoleFetchIfNeeded();
      return;
    }
    if (v === acctWatchBaselineRole) return;
    showQuickToast("🔁 Quyền tài khoản vừa thay đổi — đang tải lại trang...");
    setTimeout(() => location.reload(), 1500);
  }, () => {});
  setAcctWatchKickRef(fbDb.ref(`stores/${storeId}/kick/${uid}`));
  acctWatchKickRef.on("value", snap => {
    const k = Number(snap.val()) || 0;
    if (k && acctLoginTimeMs && k > acctLoginTimeMs) signOutFirebaseCloud("⎋ Admin đã yêu cầu ĐĂNG XUẤT tài khoản này trên mọi máy.\nHãy đăng nhập lại.");
  }, () => {});
}
export async function checkMustChangePassword(storeId) {
  try {
    if (!fbDb || !cloudUser) return;
    const v = (await fbDb.ref(`stores/${storeId}/mustChangePw/${cloudUser.uid}`).once("value")).val();
    if (v) showForceChangePwModal();
  } catch {}
}
export function showForceChangePwModal() {
  // Đã mở rồi (checkMustChangePassword có thể chạy lại khi đồng bộ lại) -> giữ nguyên, không xóa mật khẩu người dùng đang gõ.
  if (document.querySelector("#forceChangePwModal.open")) return;
  const bd = openV751Modal("forceChangePwModal", "🔑 Đặt mật khẩu mới", `<p style="margin:0 0 10px;">Bạn vừa đăng nhập bằng <strong>mật khẩu tạm / mật khẩu mới</strong> do Admin cấp. Hãy đặt mật khẩu cá nhân mới (≥ 6 ký tự) để tiếp tục làm việc.</p>
    <div class="pw-field-group"><label for="fcpNew">Mật khẩu mới</label><input type="password" id="fcpNew" autocomplete="new-password" /></div>
    <div class="pw-field-group"><label for="fcpNew2">Nhập lại mật khẩu mới</label><input type="password" id="fcpNew2" autocomplete="new-password" data-act-keydown="@enter submitForceChangePw()" /></div>
    <div id="fcpErr" style="color:#b91c1c; font-weight:600; min-height:18px; margin-bottom:6px;"></div>
    <button type="button" class="btn-blue" style="min-height:44px; width:100%;" data-act-click="submitForceChangePw()">💾 Lưu mật khẩu mới</button>`, 420);
  bd.classList.add("v751-locked");
  const closeBtn = bd.querySelector(".modal > div > button.btn-white");
  if (closeBtn) closeBtn.remove();
  setTimeout(() => { const el = document.getElementById("fcpNew"); if (el) el.focus(); }, 60);
}
export async function submitForceChangePw() {
  const a = document.getElementById("fcpNew")?.value || "";
  const b = document.getElementById("fcpNew2")?.value || "";
  const err = document.getElementById("fcpErr");
  if (a.length < 6) { err.textContent = "Mật khẩu tối thiểu 6 ký tự."; return; }
  if (a !== b) { err.textContent = "Hai lần nhập không khớp."; return; }
  err.textContent = "⏳ Đang lưu...";
  try {
    await fbAuth.currentUser.updatePassword(a);
    await refreshOwnLoginAliasAfterPwChange(a);
    const storeId = getCloudStoreId(getSavedCloudConfig());
    await fbDb.ref(`stores/${storeId}/mustChangePw/${cloudUser.uid}`).remove();
    try { auditLog("Đổi mật khẩu sau mã tạm", displayLoginName(cloudUser.email)); } catch {}
    const m = document.getElementById("forceChangePwModal");
    if (m) m.classList.remove("open");
    uiAlert("✅ Đã đặt mật khẩu mới. Lần sau đăng nhập bằng mật khẩu này.");
  } catch (e2) {
    err.textContent = "✖ Không lưu được: " + (e2 && e2.message ? e2.message : e2);
  }
}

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
    const emailAuthProv = window.firebase && window.firebase.auth && window.firebase.auth.EmailAuthProvider;
    if (!emailAuthProv || typeof emailAuthProv.credential !== "function") {
      throw new Error("Không tìm thấy bộ xác thực EmailAuthProvider của Firebase.");
    }
    const cred = emailAuthProv.credential(u.email || cloudUser.email, curPw);
    await u.reauthenticateWithCredential(cred);
    await u.updatePassword(newPw);
    await refreshOwnLoginAliasAfterPwChange(newPw, curPw);

    if (typeof resetPwFail === "function") resetPwFail("cloud_change_pw");
    try {
      const t = await u.getIdTokenResult(true);
      if (t && t.authTime) setAcctLoginTimeMs(Date.parse(t.authTime) || acctLoginTimeMs);
    } catch {}
    try {
      if (fbDb) {
        const sid = getCloudStoreId(getSavedCloudConfig());
        await fbDb.ref(`stores/${sid}/mustChangePw/${u.uid}`).remove();
      }
    } catch {}
    try { auditLog("Đổi mật khẩu Cloud", displayLoginName(u.email || cloudUser.email)); } catch {}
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
    try { auditLog(lockIt ? "Tạm khóa tài khoản" : "Mở khóa tài khoản", uid); } catch {}
    showQuickToast(lockIt ? "⏸ Đã tạm khóa tài khoản" : "▶ Đã mở khóa tài khoản");
  } catch (err) { uiAlert("✖ Firebase không cho đổi: " + (err && err.message ? err.message : err) + "\n\n(Kiểm tra đã dán Rules mới nhất chưa — Admin: Phân quyền → 📋 Copy Rules Firebase.)"); }
  loadRegionRolesList();
}
export async function regionKickSessions(uid) {
  if (blockIfNotRegion("Đăng xuất tài khoản trên mọi máy")) return;
  if (!(await uiConfirm(`⎋ ĐĂNG XUẤT tài khoản ${uid} trên MỌI máy?\nNgười đó phải đăng nhập lại mới dùng tiếp được.`))) return;
  const storeId = getCloudStoreId(getSavedCloudConfig());
  try {
    await fbDb.ref(`stores/${storeId}/kick/${uid}`).set(window.firebase.database.ServerValue.TIMESTAMP);
    try { auditLog("Đăng xuất từ xa", uid); } catch {}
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
    tmpApp = window.firebase.initializeApp(getSavedCloudConfig(), "hni23_ma_tam_" + Date.now());
    const cred = await tmpApp.auth().createUserWithEmailAndPassword(newEmail, code);
    createdUser = cred.user;
    const newUid = createdUser.uid;
    const TS = window.firebase.database.ServerValue.TIMESTAMP;
    const up = {};
    up[`roles/${newUid}`] = roleRaw.indexOf("off:") === 0 ? roleRaw : role;
    up[`roleNames/${newUid}`] = nameFull;
    if (prevSlot === "*" || /^[0-8]$/.test(prevSlot)) {
      up[`staffSlots/${newUid}`] = prevSlot;
      up[`staffSlots/${uid}`] = null;
    }
    // V16.0 (L1): gỡ mọi khóa tra cứu cũ của tên này, ghi khóa p_ gắn với mã tạm (không biết mã thì không tra ra email).
    const oldAliases = await regionFindLoginAliasesFor(storeId, username);
    oldAliases.keys.forEach(k => { up[`loginAlias/${k}`] = null; });
    up[`loginAlias/${loginAliasPwKey(username, code, storeId)}`] = { email: newEmail, at: TS };
    up[`mustChangePw/${newUid}`] = true;
    up[`roles/${uid}`] = null;
    up[`roleNames/${uid}`] = null;
    up[`kick/${uid}`] = TS;
    await base.update(up);
    createdUser = null;
    try { await tmpApp.auth().signOut(); } catch {}
    try { auditLog("Cấp mã tạm đăng nhập", username); } catch {}
    uiAlert(`✅ MÃ TẠM cho "${username}":\n\n      ${code}\n\nGửi riêng cho người đó. Đăng nhập: tên "${username}" + mã trên, sau đó web bắt đặt mật khẩu mới.`);
  } catch (err) {
    if (createdUser) { try { await createdUser.delete(); } catch {} createdUser = null; }
    const ecode = err && err.code ? String(err.code) : "";
    if (ecode === "auth/admin-restricted-operation") uiAlert("✖ Firebase đang TẮT tạo tài khoản (sign-up) nên không cấp được mã tạm.\nVào Console → Authentication → Settings → User actions → tick \"Enable create (sign-up)\" → Save, rồi thử lại.");
    else uiAlert("✖ Không cấp được mã tạm: " + (err && err.message ? err.message : err) + "\n\n(Kiểm tra đã dán Rules mới nhất chưa — Admin: Phân quyền → 📋 Copy Rules Firebase.)");
  } finally {
    if (tmpApp) {
      try { await tmpApp.auth().signOut(); } catch {}
      try { await tmpApp.delete(); } catch {}
    }
  }
  loadRegionRolesList();
}

// ==================== NHỚ LỰA CHỌN CÁC Ô TÍCH ====================
export function chkPrefGet(id, def) {
  try { const o = JSON.parse(localStorage.getItem(CHK_PREF_KEY) || "{}"); return (o && typeof o[id] === "boolean") ? o[id] : def; } catch { return def; }
}
export function chkPrefSet(id, v) {
  try { const o = JSON.parse(localStorage.getItem(CHK_PREF_KEY) || "{}") || {}; o[id] = !!v; localStorage.setItem(CHK_PREF_KEY, JSON.stringify(o)); } catch {}
}

// ---------- Nút "Khóa ngay" khi đang mở khóa Quản lý (chế độ không Cloud) ----------
export function showMgrSessionChip(minsLeft) {
  let el = document.getElementById("mgrSessionChip");
  if (!minsLeft) { if (el) el.remove(); return; }
  if (!el) {
    el = document.createElement("div");
    el.id = "mgrSessionChip";
    el.className = "no-print";
    setHtml(el, `<span class="msc-txt"></span><button type="button" data-act-click="lockManagerSessionFromChip()">🔒 Khóa ngay</button>`);
    document.body.appendChild(el);
  }
  el.querySelector(".msc-txt").textContent = `🔓 Đang mở khóa Quản lý (${minsLeft} phút)`;
}

// Khôi phục ô 'đúng số tiền' khi trang nạp xong (trước V17.5 chạy ngay khi nạp file; nay gọi từ modules/boot/boot.js, đúng thứ tự cũ).
export function installMonthSearchPrefOnLoad() {
  document.addEventListener("change", (e) => {
    const t = e.target;
    if (t && t.type === "checkbox" && CHK_PREF_IDS.includes(t.id) && !t.disabled) chkPrefSet(t.id, t.checked);
  }, true);
  window.addEventListener("DOMContentLoaded", () => {
    const ex = document.getElementById("chkMonthSearchExactAmt");
    if (ex) ex.checked = chkPrefGet("chkMonthSearchExactAmt", false);
  });
}

// nút khóa phiên Quản lý trên chip đếm giờ.
export function lockManagerSessionFromChip() {
  lockManagerSessionNow();
  showMgrSessionChip(0);
  try { updateManagerSessionUI(); } catch {}
}
