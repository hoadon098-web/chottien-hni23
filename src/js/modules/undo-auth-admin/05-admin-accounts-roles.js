import { ensureMonth } from "../core/02-month-day-calc.js";
import { RR_ROLE_LABEL } from "../pure/app-keys.js";
import { applyCloudRoleBodyClass } from "./07-act-as-staff.js";
import { attachCloudRealtimeListeners } from "../cloud-sync/09-realtime-listeners.js";
import { auditLog } from "./04-late-submits-audit-backup.js";
import { blockIfNotRegion, closeStaffErpUnlockModal, isPinnedPersonalStaffAccount, isRegionManager } from "./06-staff-code-unlock.js";
import { cleanUsername, displayLoginName, normalizeLoginId, regionFindLoginAliasesFor } from "./02-roles-login-session.js";
import { clearStoredCloudVerifiedUid, getStoredCloudVerifiedRole, setStoredCloudVerifiedUid, shouldRequireCloudLoginGate, showCloudLoginGate, signOutFirebaseCloud } from "../cloud-sync/05-login-gate-signout.js";
import { cloudAccountLocked, cloudRoleFetchFailed, cloudServerRole, cloudStaffPinnedSlot, regionCreateAccountBusy, regionGrantBusy, retryRoleFetchInFlight, rrAccountMetaCache, setAcctWatchBaselineRole, setAcctWatchRoleFailed, setCloudAccountLocked, setCloudRoleFetchFailed, setCloudServerRole, setCloudServerRoleChecked, setCloudStaffPinnedSlot, setCloudStaffPinnedSlotKnown, setRegionCreateAccountBusy, setRegionGrantBusy, setRetryRoleFetchInFlight } from "../state/undo-auth-admin.js";
import { cloudAuthAttemptSeq, cloudConnected, cloudServerTimeOffsetMs, cloudUser, fbDb } from "../state/cloud-sync.js";
import { createAccountViaCloudGateway, getGatewayPublicConfig } from "./09-gateway-notify.js";
import { escXml, showQuickToast } from "../print-export-storage/03-export-excel-json.js";
import { fallbackCopyText } from "../data-mutations/08-debt-split-month-cfg.js";
import { getCloudStoreId, getSavedCloudConfig } from "../cloud-sync/02-firebase-sdk-session.js";
import { isDeviceRecordOnline } from "./03-device-presence.js";
import { readCloudStoreBranches } from "../cloud-sync/10-pull-auth.js";
import { renderApp, renderTabs } from "../render-views/02-render-views.js";
import { updateCloudStatusUI } from "../cloud-sync/15-cloud-modal-ui.js";
import { setHtml } from "../core/safe-html.js";
import { uiAlert, uiConfirm } from "../core/ui-dialogs.js";

// ==================== ADMIN TẠO TÀI KHOẢN BẰNG TÊN ĐĂNG NHẬP ====================
// Tạo tài khoản qua 1 phiên Firebase phụ -> Admin KHÔNG bị đăng xuất. Cấp quyền ngay sau khi tạo.
export function toggleRrNewStaffSlotUI() {
  const roleSel = document.getElementById("rrNewRole");
  const wrap = document.getElementById("rrNewStaffSlotWrap");
  const slotSel = document.getElementById("rrNewStaffSlot");
  const isStaff = !roleSel || roleSel.value === "staff";
  if (wrap) wrap.style.display = isStaff ? "" : "none";
  if (slotSel && typeof ensureMonth === "function") {
    const curVal = slotSel.value || "*";
    const curStaff = (ensureMonth() && Array.isArray(ensureMonth().staff)) ? ensureMonth().staff : [];
    for (let i = 0; i < 9; i++) {
      const opt = slotSel.querySelector(`option[value="${i}"]`);
      const stName = curStaff[i] && curStaff[i].name ? curStaff[i].name : `NV #${i + 1}`;
      if (opt) opt.textContent = `📌 Cá nhân — STT ${i + 1}: ${stName}`;
    }
    slotSel.value = curVal;
  }
}

export async function regionCreateAccountFromUI() {
  if (regionCreateAccountBusy) { showQuickToast("⏳ Đang tạo tài khoản — vui lòng chờ..."); return; }
  setRegionCreateAccountBusy(true);
  try { return await regionCreateAccountFromUIInner(); } finally { setRegionCreateAccountBusy(false); }
}
export async function regionCreateAccountFromUIInner() {
  if (blockIfNotRegion("Tạo tài khoản mới")) return;
  if (!fbDb || !navigator.onLine) { uiAlert("Cần có mạng và đang kết nối Cloud để tạo tài khoản."); return; }
  const userRaw = String(document.getElementById("rrNewUser")?.value || "").trim();
  const pw = String(document.getElementById("rrNewPw")?.value || "");
  const fullName = String(document.getElementById("rrNewName")?.value || "").trim();
  const role = document.getElementById("rrNewRole")?.value === "staff" ? "staff" : "manager";
  const slotRaw = String(document.getElementById("rrNewStaffSlot")?.value || "*").trim();
  const staffSlotChoice = /^[0-8]$/.test(slotRaw) ? slotRaw : "*";
  const isEmail = userRaw.indexOf("@") >= 0;
  const user = isEmail ? userRaw : cleanUsername(userRaw);
  if (!isEmail && !/^[a-z0-9][a-z0-9._-]{2,29}$/.test(user)) { uiAlert("Tên đăng nhập 3–30 ký tự, chỉ gồm chữ thường không dấu, số, dấu chấm, gạch ngang (VD: nv.lan, ql.hung)."); return; }
  if (pw.length < 6) { uiAlert("Mật khẩu tối thiểu 6 ký tự."); return; }
  const email = normalizeLoginId(user);
  const slotDesc = role === "staff" ? (staffSlotChoice === "*" ? "\n• Loại TK: 🌐 Máy chung (mọi cột)" : `\n• Loại TK: 📌 Cá nhân — STT ${Number(staffSlotChoice) + 1}`) : "";
  if (!(await uiConfirm(`Tạo tài khoản ${role === "manager" ? "QUẢN LÝ" : "NHÂN VIÊN"} cửa hàng HNI23:\n• Tên đăng nhập: ${displayLoginName(email)}\n• Tên: ${fullName || "(không ghi)"}${slotDesc}`))) return;
  const cfg = getSavedCloudConfig();
  const storeId = getCloudStoreId(cfg);
  const mustChangeEl = document.getElementById("rrNewMustChangePw");
  const mustChangePw = mustChangeEl ? !!mustChangeEl.checked : true;
  const gwUrl = (typeof getGatewayPublicConfig === "function") ? String(getGatewayPublicConfig().gatewayUrl || "").trim() : "";

  if (gwUrl && typeof createAccountViaCloudGateway === "function") {
    try {
      const res = await createAccountViaCloudGateway(storeId, {
        email,
        password: pw,
        displayName: fullName || displayLoginName(email),
        mustChangePw
      });
      const uid = res.uid;
      await regionWriteRole(uid, role, `${displayLoginName(email)}${fullName ? " — " + fullName : ""}`, staffSlotChoice);
      if (!isEmail) {
        // gỡ mọi khóa tra cứu (kể cả khóa p_ của TK mã tạm cũ) để tên này trỏ về TK vừa tạo.
        try {
          const oldAliases = await regionFindLoginAliasesFor(storeId, user);
          const upA = {};
          oldAliases.keys.forEach(k => { upA[k] = null; });
          if (Object.keys(upA).length) await fbDb.ref(`stores/${storeId}/loginAlias`).update(upA);
        } catch {}
      }
      ["rrNewUser", "rrNewPw", "rrNewName"].forEach(id => { const el = document.getElementById(id); if (el) el.value = ""; });
      try { auditLog("Tạo TK + phân quyền (Gateway)", `${displayLoginName(email)} • ${role === "manager" ? "Quản lý" : "Nhân viên"}${res.reclaimed ? " (khôi phục TK cũ)" : ""}`); } catch {}
      uiAlert(`✅ Đã tạo tài khoản trực tiếp qua Cloud Gateway và cấp quyền ${role === "manager" ? "Quản lý" : "Nhân viên"}.${res.reclaimed ? "\n(Đã khôi phục tài khoản cũ chưa gắn cửa hàng.)" : ""}\n\nGửi cho người dùng:\n• Tên đăng nhập: ${displayLoginName(email)}\n• Mật khẩu: (mật khẩu bạn vừa đặt)${mustChangePw ? "\n• Bắt buộc đổi mật khẩu ở lần đăng nhập đầu." : ""}`);
    } catch (gwErr) {
      uiAlert(`✖ Không tạo được tài khoản qua Cloud Gateway: ${gwErr && gwErr.message ? gwErr.message : gwErr}`);
    }
    loadRegionRolesList();
    return;
  }

  let tmpApp = null;
  let createdUser = null;
  try {
    tmpApp = window.firebase.initializeApp(cfg, "hni23_tao_tk_" + Date.now());
    const cred = await tmpApp.auth().createUserWithEmailAndPassword(email, pw);
    createdUser = cred.user;
    const uid = createdUser.uid;
    await regionWriteRole(uid, role, `${displayLoginName(email)}${fullName ? " — " + fullName : ""}`, staffSlotChoice);
    if (mustChangePw) {
      try { await fbDb.ref(`stores/${storeId}/mustChangePw/${uid}`).set(true); } catch {}
    }
    createdUser = null;
    if (!isEmail) {
      // gỡ mọi khóa tra cứu (kể cả khóa p_ của TK mã tạm cũ) để tên này trỏ về TK vừa tạo.
      try {
        const oldAliases = await regionFindLoginAliasesFor(storeId, user);
        const upA = {};
        oldAliases.keys.forEach(k => { upA[k] = null; });
        if (Object.keys(upA).length) await fbDb.ref(`stores/${storeId}/loginAlias`).update(upA);
      } catch {}
    }
    try { await tmpApp.auth().signOut(); } catch {}
    ["rrNewUser", "rrNewPw", "rrNewName"].forEach(id => { const el = document.getElementById(id); if (el) el.value = ""; });
    try { auditLog("Tạo tài khoản + cấp quyền", `${displayLoginName(email)} • ${role === "manager" ? "Quản lý" : "Nhân viên"}`); } catch {}
    uiAlert(`✅ Đã tạo tài khoản và cấp quyền ${role === "manager" ? "Quản lý" : "Nhân viên"}.\n\nGửi cho người dùng:\n• Tên đăng nhập: ${displayLoginName(email)}\n• Mật khẩu: (mật khẩu bạn vừa đặt)`);
  } catch (err) {
    if (createdUser) { try { await createdUser.delete(); } catch {} createdUser = null; }
    const code = err && err.code ? String(err.code) : "";
    if (code === "auth/email-already-in-use") uiAlert(`✖ Tên đăng nhập "${displayLoginName(email)}" đã có.\nMuốn đặt lại mật khẩu: xem hướng dẫn "Đặt lại mật khẩu" ngay dưới ô tạo tài khoản.`);
    else if (code === "auth/operation-not-allowed") uiAlert("✖ Firebase chưa bật đăng nhập Email/Password (Console → Authentication → Sign-in method).");
    else if (code === "auth/admin-restricted-operation") uiAlert("✖ Firebase đang TẮT tự tạo tài khoản (sign-up).\nHãy cài Cloud Gateway Worker (thẻ ⚡ bên trên) để Admin tạo TK & đặt lại MK trực tiếp không cần mở Console, hoặc tạm bật \"Enable create (sign-up)\" trong Firebase Console.");
    else if (code === "auth/weak-password") uiAlert("✖ Mật khẩu quá yếu (tối thiểu 6 ký tự).");
    else uiAlert("✖ Không tạo được tài khoản: " + (err && err.message ? err.message : err));
  } finally {
    if (tmpApp) {
      try { await tmpApp.auth().signOut(); } catch {}
      try { await tmpApp.delete(); } catch {}
    }
  }
  loadRegionRolesList();
}

export async function fetchCloudStaffPinnedSlot(storeId) {
  setCloudStaffPinnedSlot(null);
  setCloudStaffPinnedSlotKnown(false);
  if (!fbDb || !cloudUser || !cloudUser.uid) return null;
  try {
    const snap = await fbDb.ref(`stores/${storeId}/staffSlots/${cloudUser.uid}`).once("value");
    const v = snap.val();
    setCloudStaffPinnedSlotKnown(true);
    if (v === "*") setCloudStaffPinnedSlot("*");
    else if (v !== null && v !== undefined && /^[0-8]$/.test(String(v).trim())) {
      setCloudStaffPinnedSlot(Number(String(v).trim()));
    }
  } catch {}
  return cloudStaffPinnedSlot;
}

export async function fetchCloudServerRole(storeId) {
  setCloudServerRole(null);
  setCloudServerRoleChecked(false);
  setCloudRoleFetchFailed(false);
  setCloudStaffPinnedSlot(null);
  setCloudStaffPinnedSlotKnown(false);
  if (!fbDb || !cloudUser || !cloudUser.uid) return null;
  const roleSeq = (typeof cloudAuthAttemptSeq === "number") ? cloudAuthAttemptSeq : 0;
  try {
    const snap = await fbDb.ref(`stores/${storeId}/roles/${cloudUser.uid}`).once("value");
    if ((typeof cloudAuthAttemptSeq === "number" && roleSeq !== cloudAuthAttemptSeq) || !cloudUser) return null;
    const v = String(snap.val() || "").trim().toLowerCase();
    setCloudAccountLocked(v.indexOf("off:") === 0);
    if (cloudAccountLocked && typeof clearStoredCloudVerifiedUid === "function") clearStoredCloudVerifiedUid();
    setCloudServerRole((v === "region" || v === "manager" || v === "staff") ? v : null);
    if (cloudServerRole === "staff") {
      await fetchCloudStaffPinnedSlot(storeId);
      if ((typeof cloudAuthAttemptSeq === "number" && roleSeq !== cloudAuthAttemptSeq) || !cloudUser) return null;
    }
    setCloudRoleFetchFailed(false);
  } catch (err) {
    if ((typeof cloudAuthAttemptSeq === "number" && roleSeq !== cloudAuthAttemptSeq) || !cloudUser) return null;
    console.warn("Không đọc được quyền UID:", err);
    setCloudServerRole(null);
    setCloudRoleFetchFailed(true);
    try { showQuickToast("⚠️ Chưa đọc được quyền tài khoản (mạng chập chờn?) — tạm dùng quyền Nhân viên, sẽ tự kiểm tra lại khi có mạng."); } catch {}
  }
  setCloudServerRoleChecked(true);
  applyCloudRoleBodyClass();
  return cloudServerRole;
}
export async function retryCloudRoleFetchIfNeeded() {
  if (retryRoleFetchInFlight || !cloudRoleFetchFailed || !fbDb || !cloudUser || !navigator.onLine) return;
  setRetryRoleFetchInFlight(true);
  try {
    const storeId = getCloudStoreId(getSavedCloudConfig());
    const prevVerifiedRole = (typeof getStoredCloudVerifiedRole === "function") ? getStoredCloudVerifiedRole(storeId) : "";
    const role = await fetchCloudServerRole(storeId);
    if (!cloudUser) return;
    if (cloudAccountLocked) {
      if (typeof clearStoredCloudVerifiedUid === "function") clearStoredCloudVerifiedUid();
      await signOutFirebaseCloud("⏸ Tài khoản này đang bị ADMIN TẠM KHÓA.\nLiên hệ Admin để mở lại.");
      return;
    }
    if (!cloudRoleFetchFailed && !role) {
      let deniedOrRevoked = !!(prevVerifiedRole && (prevVerifiedRole === "region" || prevVerifiedRole === "manager" || prevVerifiedRole === "staff"));
      if (!deniedOrRevoked && typeof readCloudStoreBranches === "function") {
        try {
          const b = await readCloudStoreBranches(storeId, { recentOnly: true });
          if (!b || b.monthsDenied) deniedOrRevoked = true;
        } catch {
          deniedOrRevoked = true;
        }
      } else if (!deniedOrRevoked && typeof shouldRequireCloudLoginGate === "function" && shouldRequireCloudLoginGate()) {
        deniedOrRevoked = true;
      }
      if (deniedOrRevoked) {
        if (typeof clearStoredCloudVerifiedUid === "function") clearStoredCloudVerifiedUid();
        const uidTxt = (cloudUser && cloudUser.uid) ? cloudUser.uid : "";
        await signOutFirebaseCloud("⛔ Tài khoản của bạn chưa được cấp quyền hoặc vừa bị THU QUYỀN.\nĐã đăng xuất trên máy này.");
        if (typeof shouldRequireCloudLoginGate === "function" && shouldRequireCloudLoginGate() && typeof showCloudLoginGate === "function") {
          showCloudLoginGate(false, `⛔ Tài khoản chưa được Quản lý cấp quyền trên Firebase. Gửi mã UID này cho Quản lý: ${uidTxt}`);
        }
        return;
      }
      setAcctWatchBaselineRole("");
      setAcctWatchRoleFailed(false);
      return;
    }
    if (!cloudRoleFetchFailed && role) {
      setAcctWatchBaselineRole(role);
      setAcctWatchRoleFailed(false);
      if (typeof setStoredCloudVerifiedUid === "function") setStoredCloudVerifiedUid(cloudUser.uid, storeId, role);
      if ((role === "manager" || role === "region" || isPinnedPersonalStaffAccount()) && typeof closeStaffErpUnlockModal === "function") {
        closeStaffErpUnlockModal(true);
      }
      if (typeof attachCloudRealtimeListeners === "function") attachCloudRealtimeListeners();
      updateCloudStatusUI();
      if (typeof renderTabs === "function") renderTabs();
      if (typeof renderApp === "function") renderApp();
      showQuickToast("✅ Đã xác nhận lại quyền tài khoản sau khi có mạng!");
    }
  } catch {} finally {
    setRetryRoleFetchInFlight(false);
  }
}

// ==================== ADMIN — PHÂN QUYỀN TRONG APP & CHUYỂN CỬA HÀNG ====================
export function cleanUidInput(v) { return String(v || "").trim(); }
export function isValidFirebaseUid(uid) { return /^[A-Za-z0-9_-]{6,128}$/.test(uid); }
export async function loadRegionRolesList() {
  try { toggleRrNewStaffSlotUI(); } catch {}
  const box = document.getElementById("regionRolesList");
  if (!box) return;
  if (!isRegionManager() || !fbDb) { setHtml(box, ""); return; }
  const storeId = getCloudStoreId(getSavedCloudConfig());
  setHtml(box, `<span class="cfg-muted">⏳ Đang tải danh sách quyền...</span>`);
  try {
    const [rs, ns, ss, ds] = await Promise.all([
      fbDb.ref(`stores/${storeId}/roles`).once("value"),
      fbDb.ref(`stores/${storeId}/roleNames`).once("value").catch(() => null),
      fbDb.ref(`stores/${storeId}/staffSlots`).once("value").catch(() => null),
      fbDb.ref(`stores/${storeId}/devices`).once("value").catch(() => null)
    ]);
    const roles = rs.val() || {};
    const names = (ns && ns.val()) || {};
    const staffSlots = (ss && ss.val()) || {};
    const devs = (ds && ds.val()) || {};
    const adjNow = Date.now() + (Number(typeof cloudServerTimeOffsetMs !== "undefined" ? cloudServerTimeOffsetMs : 0) || 0);
    const onlineUids = new Set();
    const onlineLogins = new Set();
    Object.keys(devs).forEach(cid => {
      const rec = devs[cid];
      if (typeof isDeviceRecordOnline === "function" && isDeviceRecordOnline(cid, rec, adjNow)) {
        if (rec.uid) onlineUids.add(String(rec.uid));
        const lg = displayLoginName(rec.by || "").toLowerCase();
        if (lg) onlineLogins.add(lg);
      }
    });
    if (cloudUser && cloudUser.uid && cloudConnected && navigator.onLine) {
      onlineUids.add(String(cloudUser.uid));
      const lgMe = displayLoginName(cloudUser.email || "").toLowerCase();
      if (lgMe) onlineLogins.add(lgMe);
    }
    const curStaff = (typeof ensureMonth === "function" ? ensureMonth().staff : null) || [];
    const order = { region: 0, manager: 1, staff: 2 };
    const uids = Object.keys(roles).sort((a, b) => ((order[roles[a]] ?? 9) - (order[roles[b]] ?? 9)) || String(names[a] || a).localeCompare(String(names[b] || b)));
    if (!uids.length) { setHtml(box, `<span class="cfg-muted">Chưa có tài khoản nào.</span>`); return; }
    const rows = uids.map(uid => {
      const rRaw = String(roles[uid] || "");
      const isOff = rRaw.indexOf("off:") === 0;
      const r = isOff ? rRaw.slice(4) : rRaw;
      const nm = names[uid] ? escXml(String(names[uid])) : (uid === cloudUser.uid ? escXml(cloudUser.email || "") : `<span class="cfg-muted">(chưa ghi tên)</span>`);
      const me = uid === cloudUser.uid ? ` <span class="cfg-muted">(bạn)</span>` : "";
      const locked = r === "region" || uid === cloudUser.uid;
      const slotMissing = staffSlots[uid] === undefined || staffSlots[uid] === null;
      const pinnedRaw = !slotMissing ? String(staffSlots[uid]) : "";
      const slotOpts = (slotMissing ? [`<option value="" selected disabled>⚠️ Chưa gắn cột (chưa nhập số được — hãy chọn cột)</option>`] : [])
        .concat([`<option value="*"${pinnedRaw === "*" ? " selected" : ""}>🌐 Mọi cột (máy chung)</option>`])
        .concat(Array.from({ length: 9 }, (_, i) => {
          const stName = curStaff[i] && curStaff[i].name ? curStaff[i].name : `NV #${i + 1}`;
          return `<option value="${i}"${pinnedRaw === String(i) ? " selected" : ""}>STT ${i + 1}: ${escXml(stName)}</option>`;
        })).join("");
      const slotSelect = (!locked && r === "staff")
        ? `<div style="margin-top:4px;"><select data-rr-uid="${escXml(uid)}" data-act-change="regionChangeStaffSlot(this.dataset.rrUid, this.value)" title="Khóa tài khoản này chỉ ghi đúng 1 cột nhân viên trên Cloud">${slotOpts}</select></div>`
        : "";
      const roleCell = locked
        ? `<span class="role-badge-pill ${r === "region" ? "is-region" : (r === "staff" ? "is-staff" : "is-manager")}">${RR_ROLE_LABEL[r] || escXml(r)}</span>`
        : `<select data-rr-uid="${escXml(uid)}" data-act-change="regionChangeRole(this.dataset.rrUid, this.value)"><option value="manager"${r === "manager" ? " selected" : ""}>👑 Quản lý</option><option value="staff"${r === "staff" ? " selected" : ""}>👤 Nhân viên</option></select>${slotSelect}`;
      const uname = String(names[uid] || "").split(" — ")[0].trim();
      const canTmp = /^[a-z0-9][a-z0-9._-]{2,29}$/.test(uname);
      const isOnlineNow = onlineUids.has(uid) || (uname && onlineLogins.has(uname.toLowerCase()));
      const onBadge = isOnlineNow ? ` <span class="rr-online-badge">🟢 Đang online</span>` : "";
      rrAccountMetaCache[uid] = { uid, role: r, displayName: String(names[uid] || uid), uname };
      const act = locked ? `<span class="cfg-muted fs-min12">${r === "region" ? "Chỉ đổi trên Firebase Console" : ""}</span>`
        : `<div class="rr-acts">`
          + `<button type="button" class="btn-white btn-sm fs-min12" data-rr-uid="${escXml(uid)}" data-act-click="openRegionDirectResetPwModal(this.dataset.rrUid)">🔑 Đặt lại MK</button>`
          + (isOff
            ? `<button type="button" class="btn-white btn-sm" data-rr-uid="${escXml(uid)}" data-act-click="regionToggleLock(this.dataset.rrUid, false)">▶ Mở khóa</button>`
            : `<button type="button" class="btn-white btn-sm" data-rr-uid="${escXml(uid)}" data-act-click="regionToggleLock(this.dataset.rrUid, true)">⏸ Tạm khóa</button>`)
          + `<button type="button" class="btn-white btn-sm" data-rr-uid="${escXml(uid)}" data-act-click="regionKickSessions(this.dataset.rrUid)">⎋ Đăng xuất mọi máy</button>`
          + (canTmp ? `<button type="button" class="btn-white btn-sm" data-rr-uid="${escXml(uid)}" data-act-click="regionIssueTempCode(this.dataset.rrUid)">🎲 Mã tạm</button>` : "")
          + `<button type="button" class="btn-white btn-sm cfg-danger" data-rr-uid="${escXml(uid)}" data-act-click="regionRevokeRole(this.dataset.rrUid)">🗑️ Thu quyền</button></div>`;
      return `<tr${isOff ? ' class="rr-off"' : ""}><td><div>${nm}${me}${onBadge}${isOff ? ' <span class="rr-off-badge">⏸ Đang tạm khóa</span>' : ""}</div><div class="rr-uid">${escXml(uid)}</div></td><td>${roleCell}</td><td>${act}</td></tr>`;
    }).join("");
    setHtml(box, `<table class="rr-table"><thead><tr><th>Tài khoản</th><th>Quyền</th><th></th></tr></thead><tbody>${rows}</tbody></table>`);
  } catch (err) {
    setHtml(box, `<span style="color:#b91c1c;">✖ Không đọc được danh sách quyền: ${escXml(err && err.message ? err.message : String(err))}<br/>Kiểm tra đã dán Rules mới nhất lên Firebase chưa (Admin: Cài đặt → Phân quyền → 📋 Copy Rules Firebase).</span>`);
  }
}
// ghi quyền + cột nhân viên trong CÙNG 1 lệnh (không còn cảnh ghi cột lỗi mà bỏ qua -> TK cá nhân thành "mọi cột").
// slotOpt: "*" | "0".."8" | undefined (NV: giữ cột đang có, chưa có thì ghi rõ "*"; QL: gỡ cột).
export async function regionWriteRole(uid, role, nameOrNull, slotOpt) {
  const storeId = getCloudStoreId(getSavedCloudConfig());
  const up = {};
  up[`roles/${uid}`] = role;
  if (role === "staff") {
    let slot = /^[0-8]$/.test(String(slotOpt ?? "").trim()) ? String(slotOpt).trim() : (String(slotOpt ?? "").trim() === "*" ? "*" : "");
    if (!slot) {
      let cur = null;
      try { cur = (await fbDb.ref(`stores/${storeId}/staffSlots/${uid}`).once("value")).val(); } catch {}
      slot = (cur === "*" || /^[0-8]$/.test(String(cur ?? ""))) ? String(cur) : "*";
    }
    up[`staffSlots/${uid}`] = slot;
  } else {
    up[`staffSlots/${uid}`] = null;
  }
  await fbDb.ref(`stores/${storeId}`).update(up);
  if (nameOrNull !== null && nameOrNull !== undefined) {
    const nm = String(nameOrNull || "").trim().slice(0, 120);
    try { await fbDb.ref(`stores/${storeId}/roleNames/${uid}`).set(nm || null); } catch (e) { console.warn("Không ghi được tên gợi nhớ:", e); }
  }
}
export async function regionGrantRoleFromUI() {
  if (blockIfNotRegion("Cấp quyền tài khoản")) return;
  if (!fbDb || !navigator.onLine) { uiAlert("Cần có mạng và đang kết nối Cloud để cấp quyền."); return; }
  if (regionGrantBusy) return;
  const uid = cleanUidInput(document.getElementById("rrUidInput")?.value);
  const name = String(document.getElementById("rrNameInput")?.value || "").trim();
  const role = document.getElementById("rrRoleSelect")?.value === "staff" ? "staff" : "manager";
  if (!isValidFirebaseUid(uid)) { uiAlert("UID không hợp lệ. UID gồm chữ và số, dài khoảng 28 ký tự (copy từ màn hình 'chưa được cấp quyền' của người đó)."); return; }
  if (uid === cloudUser.uid) { uiAlert("Không tự đổi quyền của chính mình."); return; }
  const storeId = getCloudStoreId(getSavedCloudConfig());
  if (!(await uiConfirm(`Cấp quyền ${role === "manager" ? "QUẢN LÝ" : "NHÂN VIÊN"} cửa hàng ${storeId} cho:\n${name || "(chưa ghi tên)"}\nUID: ${uid}`))) return;
  setRegionGrantBusy(true);
  try {
    await regionWriteRole(uid, role, name);
    const uInp = document.getElementById("rrUidInput"); if (uInp) uInp.value = "";
    const nInp = document.getElementById("rrNameInput"); if (nInp) nInp.value = "";
    showQuickToast(`✅ Đã cấp quyền ${role === "manager" ? "Quản lý" : "Nhân viên"} cho ${name || uid}`);
    try { auditLog("Cấp quyền", `${name || uid} • ${role === "manager" ? "Quản lý" : "Nhân viên"}`); } catch {}
  } catch (err) {
    uiAlert("✖ Firebase không cho cấp quyền: " + (err && err.message ? err.message : err) + "\n\n(Tài khoản đó đang là Admin, hoặc Rules mới nhất chưa được dán lên Firebase — Phân quyền → 📋 Copy Rules Firebase.)");
  } finally {
    setRegionGrantBusy(false);
  }
  loadRegionRolesList();
}
export async function regionChangeStaffSlot(uid, slotVal) {
  if (blockIfNotRegion("Gắn cột nhân viên")) { loadRegionRolesList(); return; }
  const cleanVal = /^[0-8]$/.test(String(slotVal || "").trim()) ? String(slotVal).trim() : "*";
  const storeId = getCloudStoreId(getSavedCloudConfig());
  try {
    await fbDb.ref(`stores/${storeId}/staffSlots/${uid}`).set(cleanVal);
    showQuickToast(cleanVal === "*" ? "✅ Đã đặt chế độ mọi cột (máy chung)" : `✅ Đã gắn tài khoản vào cột STT ${Number(cleanVal) + 1}`);
    try { auditLog("Gắn cột nhân viên", `${uid} → ${cleanVal === "*" ? "Mọi cột" : ("STT " + (Number(cleanVal) + 1))}`); } catch {}
  } catch (err) {
    uiAlert("✖ Firebase không cho gắn cột nhân viên: " + (err && err.message ? err.message : err) + "\n\nKiểm tra đã dán Rules V10.0 mới nhất lên Firebase chưa.");
    loadRegionRolesList();
  }
}
export async function regionChangeRole(uid, role) {
  if (blockIfNotRegion("Đổi quyền tài khoản")) { loadRegionRolesList(); return; }
  if (!fbDb || !navigator.onLine) { uiAlert("Cần có mạng và đang kết nối Cloud để đổi quyền."); loadRegionRolesList(); return; }
  if (!uid || (cloudUser && uid === cloudUser.uid)) { uiAlert("Không tự đổi quyền của chính mình."); loadRegionRolesList(); return; }
  role = role === "staff" ? "staff" : "manager";
  if (!(await uiConfirm(`Đổi quyền tài khoản ${uid} thành ${role === "manager" ? "QUẢN LÝ" : "NHÂN VIÊN"}?`))) { loadRegionRolesList(); return; }
  const storeId = getCloudStoreId(getSavedCloudConfig());
  try {
    await regionWriteRole(uid, role, null);
    showQuickToast(role === "staff" ? "✅ Đã đổi quyền — TK đang ở chế độ 🌐 Mọi cột, hãy chọn cột nếu là TK cá nhân" : "✅ Đã đổi quyền"); try { auditLog("Đổi quyền", `${uid} → ${role === "manager" ? "Quản lý" : "Nhân viên"}`); } catch {}
  }
  catch (err) { uiAlert("✖ Firebase không cho đổi quyền: " + (err && err.message ? err.message : err)); }
  loadRegionRolesList();
}
export async function regionRevokeRole(uid) {
  if (blockIfNotRegion("Thu quyền tài khoản")) return;
  if (!(await uiConfirm(`THU QUYỀN tài khoản ${uid}?\nNgười này sẽ không mở được số liệu cửa hàng nữa.`))) return;
  const storeId = getCloudStoreId(getSavedCloudConfig());
  try {
    await fbDb.ref(`stores/${storeId}/roles/${uid}`).remove();
    try { await fbDb.ref(`stores/${storeId}/roleNames/${uid}`).remove(); } catch {}
    try { await fbDb.ref(`stores/${storeId}/staffSlots/${uid}`).remove(); } catch {}
    showQuickToast("✅ Đã thu quyền");
    try { auditLog("Thu quyền", uid); } catch {}
  } catch (err) { uiAlert("✖ Firebase không cho thu quyền: " + (err && err.message ? err.message : err)); }
  loadRegionRolesList();
}

export function getCloudUidHelpText() {
  if (!cloudUser || !cloudUser.uid) return "";
  const cfg = getSavedCloudConfig();
  const storeId = getCloudStoreId(cfg);
  return `UID tài khoản này: ${cloudUser.uid}\n\nĐể cấp quyền: Firebase Console → Realtime Database → Data → tạo nút\nstores / ${storeId} / roles / ${cloudUser.uid}\nvới giá trị "manager" (Quản lý) hoặc "staff" (NV quầy).`;
}

export function copyCloudUidToClipboard() {
  if (!cloudUser || !cloudUser.uid) { uiAlert("Hãy đăng nhập Firebase Cloud trước!"); return; }
  const uid = cloudUser.uid;
  const done = () => showQuickToast("📋 Đã copy UID: " + uid);
  try {
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(uid).then(done, () => { fallbackCopyText(uid); done(); });
    } else { fallbackCopyText(uid); done(); }
  } catch { uiAlert(getCloudUidHelpText()); }
}

// Gắn bộ nghe online (thử lấy lại vai trò) và load (báo chuyển cửa hàng) (gọi từ modules/boot/boot.js).
export function installRoleRetryAndStoreSwitchListeners() {
  window.addEventListener("online", retryCloudRoleFetchIfNeeded);
  // Sau khi trang tải lại vì vừa chuyển cửa hàng
  window.addEventListener("load", () => {
    setTimeout(() => {
      try {
        if (window.__hni23StoreSwitchError) uiAlert("⚠️ " + window.__hni23StoreSwitchError);
        else if (window.__hni23StoreSwitched) showQuickToast(`🔁 Đã chuyển sang cửa hàng ${window.__hni23StoreSwitched.to}` + (window.__hni23StoreSwitched.restored ? " (lấy lại số liệu đã cất trên máy)" : " — đang tải số liệu từ Cloud"));
      } catch {}
    }, 1200);
  });
}
