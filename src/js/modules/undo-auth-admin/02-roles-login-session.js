import { ALIAS_LOGIN_EMAIL_RE, CHK_PREF_IDS, CHK_PREF_KEY, CLOUD_ROLES_STORAGE_KEY, LEGACY_LOGIN_DOMAIN, LOGIN_DOMAIN } from "../pure/app-keys.js";
import { acctLoginTimeMs, acctWatchBaselineRole, acctWatchKickRef, acctWatchRoleFailed, acctWatchRoleRef, cloudRoleFetchFailed, cloudServerRole, managerPreviewStaffMode, sessionLoginPwForAlias, setAcctLoginTimeMs, setAcctWatchBaselineRole, setAcctWatchKickRef, setAcctWatchRoleFailed, setAcctWatchRoleRef, setSessionLoginPwForAlias } from "../state/undo-auth-admin.js";
import { applyCloudRoleBodyClass, lockManagerSessionNow, updateManagerSessionUI } from "./07-act-as-staff.js";
import { auditLog, openV751Modal } from "./04-late-submits-audit-backup.js";
import { clearStoredCloudVerifiedUid, signOutFirebaseCloud } from "../cloud-sync/05-login-gate-signout.js";
import { cloudUser, fbAuth, fbDb } from "../state/cloud-sync.js";
import { deriveStretchedHashV2, sha256Hex } from "../pure/password-hash.js";
import { showQuickToast } from "../core/ui-toast.js";
import { getCloudAppCheckSiteKey, getCloudStoreId, getFirebaseAppCheckToken, getSavedCloudConfig } from "../cloud-sync/02-firebase-sdk-session.js";
import { retryCloudRoleFetchIfNeeded } from "./05-admin-accounts-roles.js";
import { markLocalUpdatedAndSync } from "../print-export-storage/07-folder-sync-portable.js";
import { safeStorageSet } from "../core/01-core-dialogs-state.js";
import { stopActiveDevicesWatcher } from "./03-device-presence.js";
import { getGatewayPublicConfig, normalizeGatewayUrl, stopNotifyQueueWatcher } from "./09-gateway-notify.js";
import { setHtml } from "../core/safe-html.js";
import { uiAlert, uiConfirm } from "../core/ui-dialogs.js";
import { lsGet, lsSetStrict, swallow } from "../core/diag.js";

// ==================== BẢO VỆ DÒNG SỐ LIỆU BÁO CÁO & PHIÊN QUẢN LÝ + NHẬT KÝ NGÀY ====================

// ==================== PHÂN QUYỀN 2 TÀI KHOẢN FIREBASE (QUẢN LÝ vs. NHÂN VIÊN QUẦY) ====================

export function getManagerEmailsList() {
  try {
    const raw = JSON.parse(lsGet(CLOUD_ROLES_STORAGE_KEY) || "null");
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
  } catch (e) { swallow(e, "02-roles-login-session:38"); }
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
export async function resolveAliasViaGateway(gwBase, storeId, aliasKey) {
  const origin = (typeof location !== "undefined" && location.origin && location.origin !== "null") ? location.origin : "";
  const url = (gwBase.startsWith("/") ? (origin + gwBase) : gwBase) + "/api/auth/resolve-alias";
  const sendReq = async (forceAcRefresh) => {
    const headers = { "Content-Type": "application/json" };
    const acTok = (typeof getFirebaseAppCheckToken === "function") ? await getFirebaseAppCheckToken(!!forceAcRefresh) : "";
    if (acTok) headers["X-Firebase-AppCheck"] = acTok;
    const res = await fetch(url, {
      method: "POST",
      headers,
      body: JSON.stringify({ storeId, aliasKey })
    });
    const data = await res.json().catch(() => ({}));
    return { res, data };
  };
  let { res, data } = await sendReq(false);
  if (res.status === 401 && data && data.error === "INVALID_APP_CHECK"
      && typeof getCloudAppCheckSiteKey === "function" && getCloudAppCheckSiteKey()) {
    ({ res, data } = await sendReq(true));
  }
  if (res.status === 429 || res.status === 401 || res.status === 403) {
    const err = new Error((data && data.message) || (data && data.error) || `Gateway HTTP ${res.status}`);
    err.code = (data && data.error) || "";
    err.status = res.status;
    throw err;
  }
  if (!res.ok) throw new Error((data && data.message) || `Gateway HTTP ${res.status}`);
  return data;
}
export async function resolveLoginEmail(v, pw) {
  const s = String(v || "").trim();
  if (!s || s.indexOf("@") >= 0) return { email: s, legacyKeys: [] };
  const u = cleanUsername(s).replace(/[^a-z0-9._-]/g, "");
  const okEmail = em => typeof em === "string" && /@hni23\.local$/.test(em);
  const okAlias = a => a && okEmail(a.email);
  const cfg = getSavedCloudConfig();
  const storeId = getCloudStoreId(cfg);
  const pKey = loginAliasPwKey(u, pw, storeId);
  const hKey = loginAliasHashKey(u, storeId);
  const plainKey = loginAliasKey(u);
  const candidates = [
    ...(pKey ? [{ key: pKey, legacy: false }] : []),
    ...(hKey ? [{ key: hKey, legacy: true }] : []),
    ...(plainKey ? [{ key: plainKey, legacy: true }] : [])
  ];
  const gwRaw = (cfg && cfg.gatewayUrl) || (typeof getGatewayPublicConfig === "function" ? getGatewayPublicConfig().gatewayUrl : "") || "";
  const gwBase = (typeof normalizeGatewayUrl === "function") ? normalizeGatewayUrl(gwRaw) : "";
  const hasHttpOrigin = typeof location !== "undefined" && (location.protocol === "http:" || location.protocol === "https:");
  const canUseGw = !!(gwBase && (!gwBase.startsWith("/") || hasHttpOrigin));
  if (canUseGw) {
    let gwNetworkFailed = false;
    for (const c of candidates) {
      try {
        const res = await resolveAliasViaGateway(gwBase, storeId, c.key);
        if (res && res.ok && okEmail(res.email)) {
          return c.legacy
            ? { email: res.email, legacyKeys: [c.key], username: u }
            : { email: res.email, legacyKeys: [] };
        }
      } catch (err) {
        if (err && (err.status === 401 || err.status === 403 || err.status === 429)) throw err;
        gwNetworkFailed = true;
        break;
      }
    }
    if (!gwNetworkFailed) return { email: normalizeLoginId(u), legacyKeys: [] };
  }
  try {
    if (fbDb) {
      for (const c of candidates) {
        const node = (await fbDb.ref(`stores/${storeId}/loginAlias/${c.key}`).once("value")).val();
        if (okAlias(node)) {
          return c.legacy
            ? { email: node.email, legacyKeys: [c.key], username: u }
            : { email: node.email, legacyKeys: [] };
        }
      }
    }
  } catch (e) { swallow(e, "02-roles-login-session:167"); }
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
    if (k && k !== pKey) { try { await fbDb.ref(`stores/${storeId}/loginAlias/${k}`).remove(); } catch (e) { swallow(e, "02-roles-login-session:180"); } }
  }
  return true;
}
const PENDING_ALIAS_KEY_STORAGE = "hni23_pending_alias_key_v1";
function pendingAliasScope(storeIdOpt, uidOpt) {
  const sid = String(storeIdOpt || (typeof getCloudStoreId === "function" && typeof getSavedCloudConfig === "function" ? getCloudStoreId(getSavedCloudConfig()) : "HNI23") || "HNI23").trim().toUpperCase() || "HNI23";
  const uid = String(uidOpt || (fbAuth && fbAuth.currentUser && fbAuth.currentUser.uid) || (cloudUser && cloudUser.uid) || "").trim();
  return uid ? `${sid}::${uid}` : "";
}
function readPendingAliasKeyMap() {
  try {
    if (typeof sessionStorage === "undefined") return {};
    const parsed = JSON.parse(sessionStorage.getItem(PENDING_ALIAS_KEY_STORAGE) || "{}");
    return (parsed && typeof parsed === "object" && !Array.isArray(parsed)) ? parsed : {};
  } catch { return {}; }
}
export function savePendingAliasKeyForForceChange(storeIdOpt, uidOpt, aliasKey) {
  try {
    const scope = pendingAliasScope(storeIdOpt, uidOpt);
    if (!scope || !/^p_[0-9a-f]{40}$/.test(String(aliasKey || "")) || typeof sessionStorage === "undefined") return;
    const map = readPendingAliasKeyMap();
    map[scope] = String(aliasKey);
    sessionStorage.setItem(PENDING_ALIAS_KEY_STORAGE, JSON.stringify(map));
  } catch (e) { swallow(e, "02-roles-login-session:204"); }
}
export function readPendingAliasKeyForForceChange(storeIdOpt, uidOpt) {
  try {
    const scope = pendingAliasScope(storeIdOpt, uidOpt);
    if (!scope) return "";
    const val = String(readPendingAliasKeyMap()[scope] || "");
    return /^p_[0-9a-f]{40}$/.test(val) ? val : "";
  } catch { return ""; }
}
export function clearPendingAliasKeyForForceChange(storeIdOpt, uidOpt) {
  try {
    if (typeof sessionStorage === "undefined") return;
    if (uidOpt) {
      const scope = pendingAliasScope(storeIdOpt, uidOpt);
      if (!scope) return;
      const map = readPendingAliasKeyMap();
      if (Object.prototype.hasOwnProperty.call(map, scope)) {
        delete map[scope];
        if (Object.keys(map).length) sessionStorage.setItem(PENDING_ALIAS_KEY_STORAGE, JSON.stringify(map));
        else sessionStorage.removeItem(PENDING_ALIAS_KEY_STORAGE);
      }
      return;
    }
    sessionStorage.removeItem(PENDING_ALIAS_KEY_STORAGE);
  } catch (e) { swallow(e, "02-roles-login-session:229"); }
}
// Sau khi TK mã tạm đổi mật khẩu: ghi khóa p_ theo mật khẩu mới, xóa khóa theo mật khẩu cũ (kể cả sau F5).
export async function refreshOwnLoginAliasAfterPwChange(newPw, oldPwOpt) {
  try {
    const cu = (fbAuth && fbAuth.currentUser) || cloudUser;
    const base = aliasLoginBaseName(cu && cu.email);
    if (!base) return;
    const storeId = getCloudStoreId(getSavedCloudConfig());
    const removeKeys = [];
    if (oldPwOpt) {
      const oldKey = loginAliasPwKey(base, oldPwOpt, storeId);
      if (oldKey) removeKeys.push(oldKey);
    }
    const pendingKey = readPendingAliasKeyForForceChange(storeId, cu && cu.uid);
    if (pendingKey && !removeKeys.includes(pendingKey)) removeKeys.push(pendingKey);
    const ok = await writeOwnLoginAlias(base, newPw, removeKeys);
    if (ok) clearPendingAliasKeyForForceChange(storeId, cu && cu.uid);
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
export function clearSessionLoginPwForAlias() {
  setSessionLoginPwForAlias("");
  clearPendingAliasKeyForForceChange();
}
// đăng nhập bằng tên: thử @hni23.vn trước, sai thì thử tài khoản cũ @hni23.local
export async function signInWithLoginId(v, pw) {
  clearSessionLoginPwForAlias();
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
    try {
      const legacyCred = await fbAuth.signInWithEmailAndPassword(legacy, pw);
      setSessionLoginPwForAlias(pw);
      return legacyCred;
    } catch { throw err; }
  }
  setSessionLoginPwForAlias(pw);
  const aliasBase = aliasLoginBaseName(cred?.user?.email || first);
  if (aliasBase && cred?.user?.uid) {
    const storeId = getCloudStoreId(getSavedCloudConfig());
    savePendingAliasKeyForForceChange(storeId, cred.user.uid, loginAliasPwKey(aliasBase, pw, storeId));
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
  try { if (acctWatchRoleRef) acctWatchRoleRef.off(); } catch (e) { swallow(e, "02-roles-login-session:319"); }
  try { if (acctWatchKickRef) acctWatchKickRef.off(); } catch (e) { swallow(e, "02-roles-login-session:320"); }
  if (!keepActiveDevices) {
    try { if (typeof stopActiveDevicesWatcher === "function") stopActiveDevicesWatcher(); } catch (e) { swallow(e, "02-roles-login-session:322"); }
    try { if (typeof stopNotifyQueueWatcher === "function") stopNotifyQueueWatcher(); } catch (e) { swallow(e, "02-roles-login-session:323"); }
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
      try { if (typeof clearStoredCloudVerifiedUid === "function") clearStoredCloudVerifiedUid(); } catch (e) { swallow(e, "02-roles-login-session:340"); }
      signOutFirebaseCloud("⏸ Tài khoản của bạn vừa bị ADMIN TẠM KHÓA.\nĐã đăng xuất trên máy này.");
      return;
    }
    if (!v) {
      if (acctWatchBaselineRole) {
        try { if (typeof clearStoredCloudVerifiedUid === "function") clearStoredCloudVerifiedUid(); } catch (e) { swallow(e, "02-roles-login-session:346"); }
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
    else clearPendingAliasKeyForForceChange(storeId, cloudUser.uid);
  } catch (e) { swallow(e, "02-roles-login-session:375"); }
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
    const oldPw = sessionLoginPwForAlias;
    await fbAuth.currentUser.updatePassword(a);
    await refreshOwnLoginAliasAfterPwChange(a, oldPw);
    clearSessionLoginPwForAlias();
    const storeId = getCloudStoreId(getSavedCloudConfig());
    await fbDb.ref(`stores/${storeId}/mustChangePw/${cloudUser.uid}`).remove();
    try { auditLog("Đổi mật khẩu sau mã tạm", displayLoginName(cloudUser.email)); } catch (e) { swallow(e, "02-roles-login-session:404"); }
    const m = document.getElementById("forceChangePwModal");
    if (m) m.classList.remove("open");
    uiAlert("✅ Đã đặt mật khẩu mới. Lần sau đăng nhập bằng mật khẩu này.");
  } catch (e2) {
    err.textContent = "✖ Không lưu được: " + (e2 && e2.message ? e2.message : e2);
  }
}

// ==================== NHỚ LỰA CHỌN CÁC Ô TÍCH ====================
export function chkPrefGet(id, def) {
  try { const o = JSON.parse(lsGet(CHK_PREF_KEY) || "{}"); return (o && typeof o[id] === "boolean") ? o[id] : def; } catch { return def; }
}
export function chkPrefSet(id, v) {
  try { const o = JSON.parse(lsGet(CHK_PREF_KEY) || "{}") || {}; o[id] = !!v; lsSetStrict(CHK_PREF_KEY, JSON.stringify(o)); } catch (e) { swallow(e, "02-roles-login-session:418"); }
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
  try { updateManagerSessionUI(); } catch (e) { swallow(e, "02-roles-login-session:451"); }
}
