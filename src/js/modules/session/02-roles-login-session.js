import { getCloudAppCheckSiteKey, getFirebaseAppCheckToken } from "../cloud-sync/02-firebase-sdk-session.js";
import { getCloudStoreId, getSavedCloudConfig, safeStorageSet } from "../core/cloud-config.js";
import { lsGet, lsRemove, lsSet, swallow } from "../core/diag.js";
import { emitSignal } from "../core/signals.js";
import { uiAlert } from "../core/ui-dialogs.js";
import { CLOUD_ROLES_STORAGE_KEY, DIRECT_LOGIN_IDS_KEY, LEGACY_LOGIN_DOMAIN, LOGIN_DOMAIN, MIN_CLOUD_PW_LEN } from "../pure/app-keys.js";
import { deriveStretchedHashV2, sha256Hex } from "../pure/password-hash.js";
import { fbAuth, fbDb, needAuth, needDb, needAuthUser } from "../state/cloud-sync.js";
import { acctWatchKickRef, acctWatchRoleRef, cloudUser, needUser, sessionLoginPwForAlias, setAcctWatchBaselineRole, setAcctWatchKickRef, setAcctWatchRoleFailed, setAcctWatchRoleRef, setSessionLoginPwForAlias } from "../state/session.js";
import { PENDING_ALIAS_KEY_STORAGE, readPendingAliasKeyMap, showMgrSessionChip } from "./02-manager-emails.js";
import { aliasLoginBaseName, cleanUsername, displayLoginName, loginAliasKey, normalizeLoginId } from "../pure/login-name.js";
import { stopActiveDevicesWatcher } from "../admin/03-device-presence.js";
import { openV751Modal } from "../core/dyn-modal.js";
import { auditLog } from "../core/audit-log.js";
import { updateManagerSessionUI } from "./07-act-as-staff-p2.js";
import { applyCloudRoleBodyClass } from "./07-act-as-staff.js";
import { lockManagerSessionNow } from "./07-lock-manager-session-now.js";
import { stopNotifyQueueWatcher } from "../notify/09-gateway-notify-p2.js";
import { getGatewayPublicConfig, normalizeGatewayUrl } from "../notify/09-gateway-notify.js";
import { firebaseSdk, needSdk } from "../core/app-globals.js";
import { mustEl } from "../core/dom.js";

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
/** @param {string} u @param {string} [storeIdOpt] */
export function loginAliasHashKey(u, storeIdOpt) {
  const cleanU = loginAliasKey(u);
  if (!cleanU) return "";
  const sid = String(storeIdOpt || (typeof getCloudStoreId === "function" && typeof getSavedCloudConfig === "function" ? getCloudStoreId(getSavedCloudConfig()) : "HNI23") || "HNI23").trim().toUpperCase() || "HNI23";
  return "h_" + sha256Hex("hni23_alias_v1|" + sid + "|" + cleanU).slice(0, 32);
}
// V16.0 (L1): khóa tra cứu tên đăng nhập của TK "mã tạm" gắn với MẬT KHẨU (p_ = băm kéo giãn tên + mật khẩu + mã kho).
// Người lạ chỉ biết tên đăng nhập thì KHÔNG tra được email nữa. Khóa cũ (h_ / tên thường) chỉ còn để chuyển tiếp:
// đăng nhập thành công bằng khóa cũ thì app tự ghi khóa p_ mới và xóa khóa cũ.
/** @param {string} u @param {string} pw @param {string} storeIdOpt */
export function loginAliasPwKey(u, pw, storeIdOpt) {
  const cleanU = loginAliasKey(u);
  if (!cleanU || !pw) return "";
  const sid = String(storeIdOpt || (typeof getCloudStoreId === "function" && typeof getSavedCloudConfig === "function" ? getCloudStoreId(getSavedCloudConfig()) : "HNI23") || "HNI23").trim().toUpperCase() || "HNI23";
  return "p_" + deriveStretchedHashV2("hni23_alias_v2", cleanU + "|" + String(pw), sid).slice(3, 43);
}
/**
 * @param {string} gwBase
 * @param {string} storeId
 * @param {string} aliasKey
 * @param {string} [loginKey] V23.0: tên đăng nhập dạng khóa; Gateway mới dò luôn mọi kiểu khóa trong 1 yêu cầu (trả `all: true`)
 */
export async function resolveAliasViaGateway(gwBase, storeId, aliasKey, loginKey) {
  const origin = (typeof location !== "undefined" && location.origin && location.origin !== "null") ? location.origin : "";
  const url = (gwBase.startsWith("/") ? (origin + gwBase) : gwBase) + "/api/auth/resolve-alias";
  const sendReq = async (/** @type {boolean} */ forceAcRefresh) => {
    /** @type {Record<string, string>} */
    const headers = { "Content-Type": "application/json" };
    const acTok = (typeof getFirebaseAppCheckToken === "function") ? await getFirebaseAppCheckToken(!!forceAcRefresh) : "";
    if (acTok) headers["X-Firebase-AppCheck"] = acTok;
    const req = fetch(url, {
      method: "POST",
      headers,
      body: JSON.stringify(loginKey ? { storeId, aliasKey, loginKey } : { storeId, aliasKey })
    });
    // Gateway không trả lời sau 5 giây -> coi như lỗi mạng, thử email mặc định thay vì để người dùng chờ
    const res = await Promise.race([req, new Promise((_, reject) => setTimeout(() => reject(new Error("GATEWAY_TIMEOUT")), 5000))]);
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
// Địa chỉ Gateway dùng được lúc đăng nhập ("" = không có, vd mở file trên máy).
/** @param {{ gatewayUrl?: string }} cfg */
export function loginGatewayBase(cfg) {
  const gwRaw = (cfg && cfg.gatewayUrl) || (typeof getGatewayPublicConfig === "function" ? getGatewayPublicConfig().gatewayUrl : "") || "";
  const gwBase = (typeof normalizeGatewayUrl === "function") ? normalizeGatewayUrl(gwRaw) : "";
  const hasHttpOrigin = typeof location !== "undefined" && (location.protocol === "http:" || location.protocol === "https:");
  return gwBase && (!gwBase.startsWith("/") || hasHttpOrigin) ? gwBase : "";
}
// V23.0: 1 yêu cầu dò mọi kiểu khóa. Gateway bản cũ chỉ hiểu khóa đầu thì hỏi các khóa còn lại cùng lúc (trước đây 3 lượt nối đuôi).
/** @param {string} gwBase @param {string} storeId @param {{ key: string, legacy: boolean }[]} candidates @param {string} loginKey */
async function findAliasViaGateway(gwBase, storeId, candidates, loginKey) {
  const [first, ...rest] = candidates;
  if (!first) return null;
  const res = await resolveAliasViaGateway(gwBase, storeId, first.key, loginKey);
  if (res && res.ok) return { key: res.aliasKey || first.key, email: res.email };
  if (res && res.all) return null;
  const others = await Promise.all(rest.map(c => resolveAliasViaGateway(gwBase, storeId, c.key)));
  const at = others.findIndex(r => r && r.ok);
  return at >= 0 ? { key: rest[at].key, email: others[at].email } : null;
}
// V23.1: khóa tra cứu chỉ Gateway đọc được (Rules đóng quyền đọc công khai). Gateway lỗi hoặc không có thì trả email mặc định
// kèm aliasUnchecked: tài khoản thường vẫn vào được, tài khoản mã tạm được báo đúng lý do thay vì "sai mật khẩu".
/** @param {string} v @param {string} pw @returns {Promise<{ email: string, legacyKeys: string[], username?: string, aliasUnchecked?: boolean }>} */
export async function resolveLoginEmail(v, pw) {
  const s = String(v || "").trim();
  if (!s || s.indexOf("@") >= 0) return { email: s, legacyKeys: [] };
  const u = cleanUsername(s).replace(/[^a-z0-9._-]/g, "");
  const okEmail = (/** @type {string} */ em) => typeof em === "string" && /@hni23\.local$/.test(em);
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
  const found = (/** @type {string} */ key, /** @type {string} */ email) => (candidates.some(c => c.key === key && c.legacy)
    ? { email, legacyKeys: [key], username: u }
    : { email, legacyKeys: /** @type {string[]} */ ([]) });
  const gwBase = loginGatewayBase(cfg);
  if (gwBase) {
    try {
      const hit = await findAliasViaGateway(gwBase, storeId, candidates, /^[a-z0-9,_-]{3,30}$/.test(plainKey) ? plainKey : "");
      return hit && okEmail(hit.email) ? found(hit.key, hit.email) : { email: normalizeLoginId(u), legacyKeys: [] };
    } catch (err) {
      if (err && (err.status === 401 || err.status === 403 || err.status === 429)) throw err;
    }
  }
  return { email: normalizeLoginId(u), legacyKeys: [], aliasUnchecked: true };
}
// Ghi khóa tra cứu p_ của CHÍNH MÌNH (Rules chỉ cho trỏ về email của người đang đăng nhập) và xóa các khóa cũ.
/** @param {string} username @param {string} pw @param {string[]} removeKeys */
export async function writeOwnLoginAlias(username, pw, removeKeys) {
  const cu = (fbAuth && fbAuth.currentUser) || cloudUser;
  if (!fbDb || !cu || !cu.email) return false;
  const storeId = getCloudStoreId(getSavedCloudConfig());
  const email = String(cu.email).toLowerCase();
  const pKey = loginAliasPwKey(username, pw, storeId);
  if (!pKey || !/@hni23\.local$/.test(email)) return false;
  await fbDb.ref(`stores/${storeId}/loginAlias/${pKey}`).set({ email, at: needSdk().database.ServerValue.TIMESTAMP });
  for (const k of (removeKeys || [])) {
    if (k && k !== pKey) { try { await fbDb.ref(`stores/${storeId}/loginAlias/${k}`).remove(); } catch (e) { swallow(e, "02-roles-login-session:180"); } }
  }
  return true;
}
/** @param {string} storeIdOpt @param {string | null | undefined} uidOpt */
function pendingAliasScope(storeIdOpt, uidOpt) {
  const sid = String(storeIdOpt || (typeof getCloudStoreId === "function" && typeof getSavedCloudConfig === "function" ? getCloudStoreId(getSavedCloudConfig()) : "HNI23") || "HNI23").trim().toUpperCase() || "HNI23";
  const uid = String(uidOpt || (fbAuth && fbAuth.currentUser && fbAuth.currentUser.uid) || (cloudUser && cloudUser.uid) || "").trim();
  return uid ? `${sid}::${uid}` : "";
}
/** @param {string} storeIdOpt @param {string} uidOpt @param {string} aliasKey */
export function savePendingAliasKeyForForceChange(storeIdOpt, uidOpt, aliasKey) {
  try {
    const scope = pendingAliasScope(storeIdOpt, uidOpt);
    if (!scope || !/^p_[0-9a-f]{40}$/.test(String(aliasKey || "")) || typeof sessionStorage === "undefined") return;
    const map = readPendingAliasKeyMap();
    map[scope] = String(aliasKey);
    sessionStorage.setItem(PENDING_ALIAS_KEY_STORAGE, JSON.stringify(map));
  } catch (e) { swallow(e, "02-roles-login-session:204"); }
}
/** @param {string} storeIdOpt @param {string | null | undefined} uidOpt */
export function readPendingAliasKeyForForceChange(storeIdOpt, uidOpt) {
  try {
    const scope = pendingAliasScope(storeIdOpt, uidOpt);
    if (!scope) return "";
    const val = String(readPendingAliasKeyMap()[scope] || "");
    return /^p_[0-9a-f]{40}$/.test(val) ? val : "";
  } catch { return ""; }
}
/** @param {string} [storeIdOpt] @param {string | null} [uidOpt] */
export function clearPendingAliasKeyForForceChange(storeIdOpt, uidOpt) {
  try {
    if (typeof sessionStorage === "undefined") return;
    if (uidOpt) {
      const scope = pendingAliasScope(storeIdOpt || "", uidOpt);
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
/** @param {string} newPw @param {string} oldPwOpt */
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
/** @param {string} storeId @param {string} username */
export async function regionFindLoginAliasesFor(storeId, username) {
  const u = loginAliasKey(username);
  /** @type {{ keys: string[], latestEmail: string, latestAt: number }} */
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
/** @param {string} storeId @param {string} username @param {string} newPw */
export async function regionRewriteLoginAliasForNewPw(storeId, username, newPw) {
  const found = await regionFindLoginAliasesFor(storeId, username);
  if (!found.latestEmail) return false;
  /** @type {Record<string, unknown>} */
  const up = {};
  found.keys.forEach(k => { up[k] = null; });
  const pKey = loginAliasPwKey(username, newPw, storeId);
  up[pKey] = { email: found.latestEmail, at: needSdk().database.ServerValue.TIMESTAMP };
  await needDb().ref(`stores/${storeId}/loginAlias`).update(up);
  return true;
}
export function clearSessionLoginPwForAlias() {
  setSessionLoginPwForAlias("");
  clearPendingAliasKeyForForceChange();
}
// đăng nhập bằng tên: thử @hni23.vn trước, sai thì thử tài khoản cũ @hni23.local
function readDirectLoginIds() {
  try { const a = JSON.parse(lsGet(DIRECT_LOGIN_IDS_KEY) || "[]"); return Array.isArray(a) ? a : []; } catch { return []; }
}
// Tài khoản bị từ chối quyền (vd Admin đã chuyển sang tài khoản mã tạm): lần sau dò lại từ đầu.
export function forgetDirectLoginIds() { lsRemove(DIRECT_LOGIN_IDS_KEY); }
/** @param {string} v @param {string} pw */
export async function signInWithLoginId(v, pw) {
  clearSessionLoginPwForAlias();
  const s = String(v || "").trim();
  // V23.0: máy này từng vào bằng email mặc định của tên này -> thử thẳng, sai thì mới dò mã tạm như thường
  const idKey = s.indexOf("@") >= 0 ? "" : loginAliasHashKey(s);
  if (idKey && readDirectLoginIds().includes(idKey)) {
    try {
      const direct = await needAuth().signInWithEmailAndPassword(normalizeLoginId(s), pw);
      setSessionLoginPwForAlias(pw);
      return direct;
    } catch (err) {
      if (!/invalid-credential|user-not-found|wrong-password|invalid-login-credentials/.test(String(err && err.code))) throw err;
    }
  }
  const res = await resolveLoginEmail(s, pw);
  const first = res.email;
  let cred;
  try {
    cred = await needAuth().signInWithEmailAndPassword(first, pw);
  } catch (err) {
    const code = err && err.code ? String(err.code) : "";
    const notFound = code === "auth/invalid-credential" || code === "auth/user-not-found" || code === "auth/wrong-password" || code === "auth/invalid-login-credentials";
    const legacy = normalizeLoginId(s, LEGACY_LOGIN_DOMAIN);
    if (!notFound || s.indexOf("@") >= 0 || !legacy || !first.toLowerCase().endsWith("@" + LOGIN_DOMAIN)) throw err; // có mã tạm (alias) thì không thử tài khoản cũ
    try {
      const legacyCred = await needAuth().signInWithEmailAndPassword(legacy, pw);
      setSessionLoginPwForAlias(pw);
      return legacyCred;
    } catch {
      if (res.aliasUnchecked) throw new Error("Chưa kiểm tra được mã tạm vì không kết nối được máy chủ đăng nhập. Kiểm tra tên và mật khẩu; nếu tài khoản dùng mã tạm do Admin cấp thì đợi vài phút rồi thử lại.");
      throw err;
    }
  }
  setSessionLoginPwForAlias(pw);
  if (idKey && first === normalizeLoginId(s)) lsSet(DIRECT_LOGIN_IDS_KEY, JSON.stringify([idKey, ...readDirectLoginIds().filter(k => k !== idKey)].slice(0, 30)));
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
/** @param {boolean} [keepActiveDevices] */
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
/** @param {string} storeId */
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
  const bd = openV751Modal("forceChangePwModal", "🔑 Đặt mật khẩu mới", `<p class="u-m-0-0-10px">Bạn vừa đăng nhập bằng <strong>mật khẩu tạm / mật khẩu mới</strong> do Admin cấp. Hãy đặt mật khẩu cá nhân mới (≥ ${MIN_CLOUD_PW_LEN} ký tự) để tiếp tục làm việc.</p>
    <div class="pw-field-group"><label for="fcpNew">Mật khẩu mới</label><input type="password" id="fcpNew" autocomplete="new-password" /></div>
    <div class="pw-field-group"><label for="fcpNew2">Nhập lại mật khẩu mới</label><input type="password" id="fcpNew2" autocomplete="new-password" data-act-keydown="@enter submitForceChangePw()" /></div>
    <div id="fcpErr" class="u-c-b91c1c_fw-600_mh-18px_mb-6px"></div>
    <button type="button" class="btn-blue u-mh-44px_w-100pct" data-act-click="submitForceChangePw()">💾 Lưu mật khẩu mới</button>`, 420);
  bd.classList.add("v751-locked");
  const closeBtn = bd.querySelector(".modal > div > button.btn-white");
  if (closeBtn) closeBtn.remove();
  setTimeout(() => { const el = document.getElementById("fcpNew"); if (el) el.focus(); }, 60);
}
export async function submitForceChangePw() {
  const a = document.getElementById("fcpNew")?.value || "";
  const b = document.getElementById("fcpNew2")?.value || "";
  const err = mustEl("fcpErr");
  if (a.length < MIN_CLOUD_PW_LEN) { err.textContent = `Mật khẩu tối thiểu ${MIN_CLOUD_PW_LEN} ký tự.`; return; }
  if (a !== b) { err.textContent = "Hai lần nhập không khớp."; return; }
  err.textContent = "⏳ Đang lưu...";
  try {
    const oldPw = sessionLoginPwForAlias;
    await needAuthUser().updatePassword(a);
    await refreshOwnLoginAliasAfterPwChange(a, oldPw);
    clearSessionLoginPwForAlias();
    const storeId = getCloudStoreId(getSavedCloudConfig());
    await needDb().ref(`stores/${storeId}/mustChangePw/${needUser().uid}`).remove();
    try { auditLog("Đổi mật khẩu sau mã tạm", displayLoginName(needUser().email)); } catch (e) { swallow(e, "02-roles-login-session:404"); }
    const m = document.getElementById("forceChangePwModal");
    if (m) m.classList.remove("open");
    uiAlert("✅ Đã đặt mật khẩu mới. Lần sau đăng nhập bằng mật khẩu này.");
  } catch (e2) {
    err.textContent = "✖ Không lưu được: " + (e2 && e2.message ? e2.message : e2);
  }
}

// nút khóa phiên Quản lý trên chip đếm giờ.
export function lockManagerSessionFromChip() {
  lockManagerSessionNow();
  showMgrSessionChip(0);
  try { updateManagerSessionUI(); } catch (e) { swallow(e, "02-roles-login-session:451"); }
}
