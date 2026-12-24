// @chunk admin
// V25.2: tên tài khoản để hiện trong hộp hỏi / nhật ký (thay cho UID), và lời nhắc khi máy của tài khoản đó còn số chưa gửi.
import { getCloudStoreId, getSavedCloudConfig } from "../core/cloud-config.js";
import { swallow } from "../core/diag.js";
import { displayLoginName } from "../pure/login-name.js";
import { rrAccountMetaCache } from "../state/admin.js";
import { needDb } from "../state/cloud-sync.js";

/** Tên "845010 — Toán"; chưa ghi tên thì lấy tên đăng nhập trên máy gần nhất, cuối cùng mới tới UID. @param {string} uid */
export async function accountLabel(uid) {
  const cached = rrAccountMetaCache[uid]?.displayName;
  if (cached && cached !== uid) return cached;
  const base = `stores/${getCloudStoreId(getSavedCloudConfig())}`;
  try {
    const nm = String((await needDb().ref(`${base}/roleNames/${uid}`).once("value")).val() || "").trim();
    if (nm) return nm;
    const by = (await needDb().ref(`${base}/lastLogin/${uid}/by`).once("value")).val();
    if (by) return displayLoginName(String(by));
  } catch (e) { swallow(e, "02c-account-label:name"); }
  return uid;
}

/** Lời nhắc "máy còn số chưa gửi" (rỗng nếu không có). @param {string} uid */
export async function unsentWorkNote(uid) {
  try {
    const all = (await needDb().ref(`stores/${getCloudStoreId(getSavedCloudConfig())}/devices`).once("value")).val() || {};
    const lines = Object.keys(all).map(k => all[k]).filter(v => v && v.uid === uid && Number(v.pending) > 0)
      .map(v => `• ${v.label || "Máy"}: ngày ${String(v.pendingDays || "").split(",").join(", ")} tháng ${String(v.month || "").split("-").reverse().join("/")}`);
    if (!lines.length) return "";
    return `\n\n⚠️ Máy của tài khoản này còn số CHƯA gửi lên Cloud:\n${lines.join("\n")}\nNên đợi máy đó có mạng gửi xong. Nếu vẫn làm: số nhân viên nhập được giữ lại trên máy đó tới khi họ đăng nhập lại, thay đổi của Quản lý thì có thể mất.`;
  } catch (e) { swallow(e, "02c-account-label:pending"); return ""; }
}
