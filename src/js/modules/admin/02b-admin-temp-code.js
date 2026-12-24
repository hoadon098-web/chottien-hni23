// @chunk admin
// Đổi mật khẩu Cloud, tạm khóa / kích đăng xuất / cấp mã tạm (tách từ 02-roles-login-session.js vào chunk-admin).
import { getCloudNowMs } from "../core/cloud-clock.js";
import { getCloudStoreId, getSavedCloudConfig } from "../core/cloud-config.js";
import { swallow } from "../core/diag.js";
import { uiAlert, uiConfirm } from "../core/ui-dialogs.js";
import { showQuickToast } from "../core/ui-toast.js";
import { LEGACY_LOGIN_DOMAIN } from "../pure/app-keys.js";
import { fbDb, needDb } from "../state/cloud-sync.js";
import { regionIssueTempCodeBusy, rrKickedAt, setRegionIssueTempCodeBusy, setRrKickedAt } from "../state/admin.js";
import { cleanUsername, displayLoginName } from "../pure/login-name.js";
import { loginAliasPwKey, regionFindLoginAliasesFor } from "../core/login-alias.js";
import { auditLog } from "../core/audit-log.js";
import { accountLabel, unsentWorkNote } from "./02c-account-label.js";
import { loadRegionRolesList } from "./05b-admin-roles-ui.js";
import { blockIfNotRegion } from "../core/manager-guard.js";
import { needSdk } from "../core/app-globals.js";






/** @param {string} uid @param {boolean} lockIt */
export async function regionToggleLock(uid, lockIt) {
  if (blockIfNotRegion("Tạm khóa / mở khóa tài khoản")) return;
  const storeId = getCloudStoreId(getSavedCloudConfig());
  const ref = needDb().ref(`stores/${storeId}/roles/${uid}`);
  try {
    const cur = String((await ref.once("value")).val() || "");
    const base = cur.indexOf("off:") === 0 ? cur.slice(4) : cur;
    if (base !== "manager" && base !== "staff") { uiAlert("Không đổi được tài khoản này."); return; }
    const who = await accountLabel(uid);
    if (!(await uiConfirm(lockIt
      ? `⏸ TẠM KHÓA tài khoản ${who}?\nNgười này bị đăng xuất ngay trên mọi máy và không xem / sửa được số liệu cho tới khi mở khóa.${await unsentWorkNote(uid)}`
      : `▶ MỞ KHÓA tài khoản ${who}?`))) return;
    await ref.set(lockIt ? "off:" + base : base);
    try { auditLog(lockIt ? "Tạm khóa tài khoản" : "Mở khóa tài khoản", who); } catch (e) { swallow(e, "02b-admin-temp-code:223"); }
    showQuickToast(lockIt ? "⏸ Đã tạm khóa tài khoản" : "▶ Đã mở khóa tài khoản");
  } catch (err) { uiAlert("✖ Firebase không cho đổi: " + (err && err.message ? err.message : err) + "\n\n(Kiểm tra đã dán Rules mới nhất chưa — Admin: Phân quyền → 📋 Copy Rules Firebase.)"); }
  loadRegionRolesList();
}

/** @param {string} uid */
export async function regionKickSessions(uid) {
  if (blockIfNotRegion("Đăng xuất tài khoản trên mọi máy")) return;
  const who = await accountLabel(uid);
  if (!(await uiConfirm(`⎋ ĐĂNG XUẤT tài khoản ${who} trên MỌI máy?\nNgười đó phải đăng nhập lại mới dùng tiếp được.${await unsentWorkNote(uid)}`))) return;
  const storeId = getCloudStoreId(getSavedCloudConfig());
  try {
    await needDb().ref(`stores/${storeId}/kick/${uid}`).set(needSdk().database.ServerValue.TIMESTAMP);
    try { auditLog("Đăng xuất từ xa", who); } catch (e) { swallow(e, "02b-admin-temp-code:235"); }
    showQuickToast("⎋ Đã yêu cầu đăng xuất trên mọi máy");
    setRrKickedAt({ ...rrKickedAt, [uid]: getCloudNowMs() });
    loadRegionRolesList();
  } catch (err) { uiAlert("✖ Firebase không cho ghi: " + (err && err.message ? err.message : err) + "\n\n(Kiểm tra đã dán Rules mới nhất chưa — Admin: Phân quyền → 📋 Copy Rules Firebase.)"); }
}

export function makeTempCode() {
  const A = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
  const r = new Uint32Array(8);
  crypto.getRandomValues(r);
  return Array.from(r, x => A[x % A.length]).join("");
}

/** @param {string} uid */
export async function regionIssueTempCode(uid) {
  if (regionIssueTempCodeBusy) { showQuickToast("⏳ Đang cấp mã tạm — vui lòng chờ..."); return; }
  setRegionIssueTempCodeBusy(true);
  try { return await regionIssueTempCodeInner(uid); } finally { setRegionIssueTempCodeBusy(false); }
}

/** @param {string} uid */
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
    if (!(await uiConfirm(`🔑 Cấp MÃ TẠM cho "${username}"?\n• Mật khẩu cũ hết dùng được, người đó bị đăng xuất trên mọi máy.\n• Đăng nhập bằng tên "${username}" + mã tạm, rồi phải đặt mật khẩu mới ngay.${await unsentWorkNote(uid)}`))) return;
    const code = makeTempCode();
    const newEmail = `${username}.t${Date.now().toString(36)}@${LEGACY_LOGIN_DOMAIN}`;
    tmpApp = needSdk().initializeApp(getSavedCloudConfig(), "hni23_ma_tam_" + Date.now());
    const cred = await tmpApp.auth().createUserWithEmailAndPassword(newEmail, code);
    createdUser = cred.user;
    const newUid = cred.user.uid;
    const TS = needSdk().database.ServerValue.TIMESTAMP;
    /** @type {Record<string, unknown>} */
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
    up[`lastLogin/${uid}`] = null;
    up[`mustChangePw/${uid}`] = null;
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
      try { await tmpApp.delete?.(); } catch (e) { swallow(e, "02b-admin-temp-code:302"); }
    }
  }
  loadRegionRolesList();
}
