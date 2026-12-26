// @chunk admin
// V24.3: Admin tạo tài khoản, đặt lại mật khẩu qua Gateway (tách khỏi phần tin báo).
import { focusSoon } from "../core/dom.js";
import { blockIfNotRegion } from "../core/manager-guard.js";
import { resetPwFieldAndEye } from "../core/pw-field.js";
import { appendHtml, setHtml } from "../core/safe-html.js";
import { uiAlert } from "../core/ui-dialogs.js";
import { escXml } from "../core/ui-toast.js";
import { callHniCloudGateway } from "../notify/09-gateway-notify-p2.js";
import { getGatewayPublicConfig } from "../core/gateway-config.js";
import { RR_ROLE_LABEL } from "../pure/app-keys.js";
import { rrAccountMetaCache } from "../state/admin.js";
import { fbDb } from "../state/cloud-sync.js";
import { unsentWorkNote } from "./02c-account-label.js";

/** @param {string} storeId @param {{ email: string; password: string; displayName: string; mustChangePw: boolean }} payload */
export async function createAccountViaCloudGateway(storeId, payload) {
  return callHniCloudGateway("/api/admin/create-user", "POST", {
    storeId,
    email: payload.email,
    password: payload.password,
    displayName: payload.displayName || "",
    mustChangePw: payload.mustChangePw !== false
  });
}

/** @param {string} storeId @param {{ uid: string; email?: string; newPassword: string; mustChangePw?: boolean }} payload */
export async function resetPasswordViaCloudGateway(storeId, payload) {
  return callHniCloudGateway("/api/admin/reset-password", "POST", {
    storeId,
    uid: payload.uid || "",
    email: payload.email || "",
    newPassword: payload.newPassword,
    mustChangePw: payload.mustChangePw !== false
  });
}

/** @param {string} uid */
export function openRegionDirectResetPwModal(uid) {
  if (blockIfNotRegion("Đặt lại mật khẩu trực tiếp")) return;
  if (!fbDb || !navigator.onLine) { uiAlert("Cần có mạng và đang kết nối Cloud để đặt lại mật khẩu."); return; }
  const gwUrl = String(getGatewayPublicConfig().gatewayUrl || "").trim();
  if (!gwUrl) {
    uiAlert("⚠️ Chưa cấu hình URL Cloud Gateway Worker (thẻ ⚡ bên trên).\nNếu chưa deploy Worker, hãy dùng nút 🎲 Mã tạm cho tài khoản tên đăng nhập hoặc Firebase Console.");
    return;
  }
  const cleanUid = String(uid || "").trim();
  if (!cleanUid) return;
  const meta = rrAccountMetaCache[cleanUid] || { uid: cleanUid, role: "", displayName: cleanUid, uname: "" };
  const uidInp = document.getElementById("rrResetTargetUid");
  const infoEl = document.getElementById("rrResetTargetInfo");
  const pwInp = document.getElementById("rrResetNewPw");
  const chkEl = document.getElementById("rrResetMustChange");
  const errEl = document.getElementById("rrResetPwErr");
  if (uidInp) uidInp.value = cleanUid;
  if (infoEl) {
    setHtml(infoEl, `<strong>${escXml(meta.displayName || cleanUid)}</strong> <span class="cfg-muted">(${escXml(RR_ROLE_LABEL[meta.role] || meta.role || "Tài khoản")})</span><br><span class="fs-min12 cfg-muted">UID: <code>${escXml(cleanUid)}</code></span>`);
  }
  unsentWorkNote(cleanUid).then(note => {
    if (note && infoEl && document.getElementById("rrResetTargetUid")?.value === cleanUid) appendHtml(infoEl, `<div class="u-c-b91c1c u-ws-pre-wrap_fs-11px">${escXml(note.trim())}</div>`);
  });
  resetPwFieldAndEye("rrResetNewPw");
  if (chkEl) chkEl.checked = true;
  if (errEl) errEl.textContent = "";
  const bd = document.getElementById("regionResetPwModal");
  if (bd) bd.classList.add("open");
  focusSoon("rrResetNewPw", 60);
}

export function closeRegionDirectResetPwModal() {
  resetPwFieldAndEye("rrResetNewPw");
  const errEl = document.getElementById("rrResetPwErr");
  if (errEl) errEl.textContent = "";
  const bd = document.getElementById("regionResetPwModal");
  if (bd) bd.classList.remove("open");
}

export function fillRandomResetPw() {
  const pwInp = document.getElementById("rrResetNewPw");
  if (!pwInp) return;
  const chars = "ABCDEFGHJKLMNPQRSTUVWXYZabcdefghjkmnpqrstuvwxyz23456789";
  let rnd = "";
  const arr = (typeof crypto !== "undefined" && crypto.getRandomValues) ? crypto.getRandomValues(new Uint32Array(8)) : null;
  for (let i = 0; i < 8; i++) {
    const idx = arr ? (arr[i] % chars.length) : Math.floor(Math.random() * chars.length);
    rnd += chars[idx];
  }
  pwInp.value = rnd;
  pwInp.type = "text";
  pwInp.focus();
  pwInp.select();
}
