// V24.4: tên đăng nhập ngắn trên Cloud: tìm và ghi lại khi đổi mật khẩu.
import { needSdk } from "./app-globals.js";
import { getCloudStoreId, getSavedCloudConfig } from "./cloud-config.js";
import { aliasLoginBaseName, loginAliasKey } from "../pure/login-name.js";
import { deriveStretchedHashV2, sha256Hex } from "../pure/password-hash.js";
import { fbDb, needDb } from "../state/cloud-sync.js";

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
