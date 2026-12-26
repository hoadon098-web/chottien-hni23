// @chunk admin
// Giao diện Admin tạo tài khoản, phân quyền và gắn cột nhân viên (tách từ 05-admin-accounts-roles.js vào chunk-admin).
import { ensureMonth } from "../core/02-month-day-calc.js";
import { getCloudStoreId, getSavedCloudConfig } from "../core/cloud-config.js";
import { swallow } from "../core/diag.js";
import { setHtml } from "../core/safe-html.js";
import { uiAlert, uiConfirm } from "../core/ui-dialogs.js";
import { escXml, showQuickToast } from "../core/ui-toast.js";
import { MIN_CLOUD_PW_LEN, RR_ROLE_LABEL } from "../pure/app-keys.js";
import { cloudConnected, cloudServerTimeOffsetMs, fbDb, needDb } from "../state/cloud-sync.js";
import { cloudUser, needUser } from "../state/session.js";
import { regionCreateAccountBusy, regionGrantBusy, rrAccountMetaCache, rrKickedAt, setRegionCreateAccountBusy, setRegionGrantBusy } from "../state/admin.js";
import { aliasLoginBaseName, cleanUsername, displayLoginName, normalizeLoginId } from "../pure/login-name.js";
import { regionFindLoginAliasesFor, regionRewriteLoginAliasForNewPw } from "../core/login-alias.js";
import { accountLabel } from "./02c-account-label.js";
import { isDeviceRecordOnline } from "./03-active-sessions-summary.js";
import { auditLog } from "../core/audit-log.js";
import { blockIfNotRegion, isRegionManager } from "../core/manager-guard.js";
import { getGatewayPublicConfig } from "../core/gateway-config.js";
import { closeRegionDirectResetPwModal, createAccountViaCloudGateway, resetPasswordViaCloudGateway } from "./05c-gateway-accounts.js";
import { needSdk } from "../core/app-globals.js";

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

// Tài khoản đang có trong cửa hàng dùng tên đăng nhập này (kể cả tài khoản mã tạm, email thật của nó khác tên). Trả về tên hiển thị hoặc "".
/** @param {string} login */
async function findAccountByLogin(login) {
  const base = `stores/${getCloudStoreId(getSavedCloudConfig())}`, want = String(login || "").toLowerCase();
  try {
    const [names, roles] = (await Promise.all(["roleNames", "roles"].map(k => needDb().ref(`${base}/${k}`).once("value")))).map(s => s.val() || {});
    const uid = Object.keys(roles).find(u => displayLoginName(String(names[u] || "").split(" — ")[0].trim()).toLowerCase() === want);
    return uid ? String(names[uid]) : "";
  } catch (e) { swallow(e, "05b-admin-roles-ui:dup"); return ""; } // không đọc được thì để bước tạo tài khoản tự báo lỗi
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
  if (pw.length < MIN_CLOUD_PW_LEN) { uiAlert(`Mật khẩu tối thiểu ${MIN_CLOUD_PW_LEN} ký tự.`); return; }
  const email = normalizeLoginId(user);
  const dup = await findAccountByLogin(displayLoginName(email));
  if (dup) { uiAlert(`✖ Tên đăng nhập "${displayLoginName(email)}" đang được dùng (${dup}).\n\nTạo trùng tên sẽ làm người đó không đăng nhập được nữa. Hãy chọn tên khác, hoặc bấm "Đặt lại MK" / "Mã tạm" ở dòng của tài khoản đó trong bảng bên dưới.`); return; }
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
        try {
          const oldAliases = await regionFindLoginAliasesFor(storeId, user);
          /** @type {Record<string, null>} */
          const upA = {};
          oldAliases.keys.forEach(k => { upA[k] = null; });
          if (Object.keys(upA).length) await fbDb.ref(`stores/${storeId}/loginAlias`).update(upA);
        } catch (e) { swallow(e, "05b-admin-roles-ui:79"); }
      }
      ["rrNewUser", "rrNewPw", "rrNewName"].forEach(id => { const el = document.getElementById(id); if (el) el.value = ""; });
      try { auditLog("Tạo TK + phân quyền (Gateway)", `${displayLoginName(email)} • ${role === "manager" ? "Quản lý" : "Nhân viên"}${res.reclaimed ? " (khôi phục TK cũ)" : ""}`); } catch (e) { swallow(e, "05b-admin-roles-ui:82"); }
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
    tmpApp = needSdk().initializeApp(cfg, "hni23_tao_tk_" + Date.now());
    const cred = await tmpApp.auth().createUserWithEmailAndPassword(email, pw);
    createdUser = cred.user;
    const uid = cred.user.uid;
    await regionWriteRole(uid, role, `${displayLoginName(email)}${fullName ? " — " + fullName : ""}`, staffSlotChoice);
    if (mustChangePw) {
      try { await fbDb.ref(`stores/${storeId}/mustChangePw/${uid}`).set(true); } catch (e) { swallow(e, "05b-admin-roles-ui:100"); }
    }
    createdUser = null;
    if (!isEmail) {
      try {
        const oldAliases = await regionFindLoginAliasesFor(storeId, user);
        /** @type {Record<string, null>} */
        const upA = {};
        oldAliases.keys.forEach(k => { upA[k] = null; });
        if (Object.keys(upA).length) await fbDb.ref(`stores/${storeId}/loginAlias`).update(upA);
      } catch (e) { swallow(e, "05b-admin-roles-ui:109"); }
    }
    try { await tmpApp.auth().signOut(); } catch (e) { swallow(e, "05b-admin-roles-ui:111"); }
    ["rrNewUser", "rrNewPw", "rrNewName"].forEach(id => { const el = document.getElementById(id); if (el) el.value = ""; });
    try { auditLog("Tạo tài khoản + cấp quyền", `${displayLoginName(email)} • ${role === "manager" ? "Quản lý" : "Nhân viên"}`); } catch (e) { swallow(e, "05b-admin-roles-ui:113"); }
    uiAlert(`✅ Đã tạo tài khoản và cấp quyền ${role === "manager" ? "Quản lý" : "Nhân viên"}.\n\nGửi cho người dùng:\n• Tên đăng nhập: ${displayLoginName(email)}\n• Mật khẩu: (mật khẩu bạn vừa đặt)`);
  } catch (err) {
    if (createdUser) { try { await createdUser.delete(); } catch (e) { swallow(e, "05b-admin-roles-ui:116"); } createdUser = null; }
    const code = err && err.code ? String(err.code) : "";
    if (code === "auth/email-already-in-use") uiAlert(`✖ Tên đăng nhập "${displayLoginName(email)}" đã có.\nMuốn đặt lại mật khẩu: xem hướng dẫn "Đặt lại mật khẩu" ngay dưới ô tạo tài khoản.`);
    else if (code === "auth/operation-not-allowed") uiAlert("✖ Firebase chưa bật đăng nhập Email/Password (Console → Authentication → Sign-in method).");
    else if (code === "auth/admin-restricted-operation") uiAlert("✖ Firebase đang TẮT tự tạo tài khoản (sign-up).\nHãy cài Cloud Gateway Worker (thẻ ⚡ bên trên) để Admin tạo TK & đặt lại MK trực tiếp không cần mở Console, hoặc tạm bật \"Enable create (sign-up)\" trong Firebase Console.");
    else if (code === "auth/weak-password") uiAlert(`✖ Mật khẩu quá yếu (tối thiểu ${MIN_CLOUD_PW_LEN} ký tự).`);
    else uiAlert("✖ Không tạo được tài khoản: " + (err && err.message ? err.message : err));
  } finally {
    if (tmpApp) {
      try { await tmpApp.auth().signOut(); } catch (e) { swallow(e, "05b-admin-roles-ui:125"); }
      try { await tmpApp.delete?.(); } catch (e) { swallow(e, "05b-admin-roles-ui:126"); }
    }
  }
  loadRegionRolesList();
}

// "08:15 19/12/2026" theo giờ Việt Nam.
/** @param {number} ts */
export function formatLastLoginTime(ts) {
  const t = Number(ts) || 0;
  if (!(t > 0)) return "";
  const d = new Date(t + 7 * 3600000);
  const p2 = (/** @type {number} */ n) => String(n).padStart(2, "0");
  return `${p2(d.getUTCHours())}:${p2(d.getUTCMinutes())} ${p2(d.getUTCDate())}/${p2(d.getUTCMonth() + 1)}/${d.getUTCFullYear()}`;
}

/** @param {string} v */
export function cleanUidInput(v) { return String(v || "").trim(); }
/** @param {string} uid */
export function isValidFirebaseUid(uid) { return /^[A-Za-z0-9_-]{6,128}$/.test(uid); }

export async function loadRegionRolesList() {
  try { toggleRrNewStaffSlotUI(); } catch (e) { swallow(e, "05b-admin-roles-ui:145"); }
  const box = document.getElementById("regionRolesList");
  if (!box) return;
  if (!isRegionManager() || !fbDb) { setHtml(box, ""); return; }
  const storeId = getCloudStoreId(getSavedCloudConfig());
  setHtml(box, `<span class="cfg-muted">⏳ Đang tải danh sách quyền...</span>`);
  try {
    const [rs, ns, ss, ds, ls] = await Promise.all([
      fbDb.ref(`stores/${storeId}/roles`).once("value"),
      fbDb.ref(`stores/${storeId}/roleNames`).once("value").catch(() => /** @type {FbDataSnapshot | null} */ (null)),
      fbDb.ref(`stores/${storeId}/staffSlots`).once("value").catch(() => /** @type {FbDataSnapshot | null} */ (null)),
      fbDb.ref(`stores/${storeId}/devices`).once("value").catch(() => /** @type {FbDataSnapshot | null} */ (null)),
      fbDb.ref(`stores/${storeId}/lastLogin`).once("value").catch(() => /** @type {FbDataSnapshot | null} */ (null))
    ]);
    const roles = rs.val() || {};
    const names = (ns && ns.val()) || {};
    const staffSlots = (ss && ss.val()) || {};
    const devs = (ds && ds.val()) || {};
    const lastLogins = (ls && ls.val()) || {};
    const adjNow = Date.now() + (Number(typeof cloudServerTimeOffsetMs !== "undefined" ? cloudServerTimeOffsetMs : 0) || 0);
    const onlineUids = new Set();
    const onlineLogins = new Set();
    // Lần đăng nhập cuối: lấy từ lastLogin/<uid>; bản cũ chưa ghi thì lấy loginAt lớn nhất trong devices (giữ 7 ngày).
    /** @type {Record<string, number>} */
    const lastLoginByUid = {};
    /** @type {Record<string, number>} */
    const lastLoginByLogin = {};
    // Tên đăng nhập theo uid, dùng khi tài khoản chưa ghi tên.
    /** @type {Record<string, string>} */
    const loginByUid = {};
    Object.keys(lastLogins).forEach(uid => {
      const at = Number(lastLogins[uid] && lastLogins[uid].at) || 0;
      if (at > 0) lastLoginByUid[uid] = at;
      if (lastLogins[uid] && lastLogins[uid].by) loginByUid[uid] = displayLoginName(lastLogins[uid].by);
    });
    Object.keys(devs).forEach(cid => {
      const rec = devs[cid];
      const lAt = Number(rec && (rec.loginAt || rec.at)) || 0;
      if (rec && lAt > 0) {
        if (rec.uid && rec.by && !loginByUid[String(rec.uid)]) loginByUid[String(rec.uid)] = displayLoginName(rec.by);
        if (rec.uid) lastLoginByUid[String(rec.uid)] = Math.max(lastLoginByUid[String(rec.uid)] || 0, lAt);
        const lgL = displayLoginName(rec.by || "").toLowerCase();
        if (lgL) lastLoginByLogin[lgL] = Math.max(lastLoginByLogin[lgL] || 0, lAt);
      }
      if (typeof isDeviceRecordOnline === "function" && isDeviceRecordOnline(cid, rec, adjNow) && !(Number(rec.at) <= (rrKickedAt[String(rec.uid)] || 0))) {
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
    /** @type {Record<string, number>} */
    const order = { region: 0, manager: 1, staff: 2 };
    const uids = Object.keys(roles).sort((a, b) => ((order[roles[a]] ?? 9) - (order[roles[b]] ?? 9)) || String(names[a] || a).localeCompare(String(names[b] || b)));
    if (!uids.length) { setHtml(box, `<span class="cfg-muted">Chưa có tài khoản nào.</span>`); return; }
    const rows = uids.map(uid => {
      const rRaw = String(roles[uid] || "");
      const isOff = rRaw.indexOf("off:") === 0;
      const r = isOff ? rRaw.slice(4) : rRaw;
      const nm = names[uid] ? escXml(String(names[uid])) : (uid === needUser().uid ? escXml(needUser().email || "") : `${loginByUid[uid] ? escXml(loginByUid[uid]) + " " : ""}<span class="cfg-muted">(chưa ghi tên)</span>`);
      const me = uid === needUser().uid ? ` <span class="cfg-muted">(bạn)</span>` : "";
      const locked = r === "region" || uid === needUser().uid;
      const slotMissing = staffSlots[uid] === undefined || staffSlots[uid] === null;
      const pinnedRaw = !slotMissing ? String(staffSlots[uid]) : "";
      const slotOpts = (slotMissing ? [`<option value="" selected disabled>⚠️ Chưa gắn cột (chưa nhập số được — hãy chọn cột)</option>`] : [])
        .concat([`<option value="*"${pinnedRaw === "*" ? " selected" : ""}>🌐 Mọi cột (máy chung)</option>`])
        .concat(Array.from({ length: 9 }, (_, i) => {
          const stName = curStaff[i] && curStaff[i].name ? curStaff[i].name : `NV #${i + 1}`;
          return `<option value="${i}"${pinnedRaw === String(i) ? " selected" : ""}>STT ${i + 1}: ${escXml(stName)}</option>`;
        })).join("");
      const slotSelect = (!locked && r === "staff")
        ? `<div class="u-mt-4px"><select data-rr-uid="${escXml(uid)}" data-act-change="regionChangeStaffSlot(this.dataset.rrUid, this.value)" title="Khóa tài khoản này chỉ ghi đúng 1 cột nhân viên trên Cloud">${slotOpts}</select></div>`
        : "";
      const roleCell = locked
        ? `<span class="role-badge-pill ${r === "region" ? "is-region" : (r === "staff" ? "is-staff" : "is-manager")}">${RR_ROLE_LABEL[r] || escXml(r)}</span>`
        : `<select data-rr-uid="${escXml(uid)}" data-act-change="regionChangeRole(this.dataset.rrUid, this.value)"><option value="manager"${r === "manager" ? " selected" : ""}>👑 Quản lý</option><option value="staff"${r === "staff" ? " selected" : ""}>👤 Nhân viên</option></select>${slotSelect}`;
      const uname = String(names[uid] || "").split(" — ")[0].trim();
      const canTmp = /^[a-z0-9][a-z0-9._-]{2,29}$/.test(uname);
      const isOnlineNow = !isOff && (onlineUids.has(uid) || (uname && onlineLogins.has(uname.toLowerCase())));
      const onBadge = isOnlineNow ? ` <span class="rr-online-badge"><span class="st-dot" aria-hidden="true"></span>Đang online</span>` : "";
      const lastAt = Math.max(lastLoginByUid[uid] || 0, (uname && lastLoginByLogin[uname.toLowerCase()]) || 0);
      const lastLoginHtml = `<div class="rr-last-login">🕒 Đăng nhập lần cuối: ${lastAt > 0 ? escXml(formatLastLoginTime(lastAt)) : "chưa có dữ liệu"}</div>`;
      rrAccountMetaCache[uid] = { uid, role: r, displayName: String(names[uid] || loginByUid[uid] || uid), uname };
      const act = locked ? `<span class="cfg-muted fs-min12">${r === "region" ? "Chỉ đổi trên Firebase Console" : ""}</span>`
        : `<div class="rr-acts">`
          + `<button type="button" class="btn-white btn-sm fs-min12" data-rr-uid="${escXml(uid)}" data-act-click="openRegionDirectResetPwModal(this.dataset.rrUid)">🔑 Đặt lại MK</button>`
          + (isOff
            ? `<button type="button" class="btn-white btn-sm" data-rr-uid="${escXml(uid)}" data-act-click="regionToggleLock(this.dataset.rrUid, false)">▶ Mở khóa</button>`
            : `<button type="button" class="btn-white btn-sm" data-rr-uid="${escXml(uid)}" data-act-click="regionToggleLock(this.dataset.rrUid, true)">⏸ Tạm khóa</button>`)
          + `<button type="button" class="btn-white btn-sm" data-rr-uid="${escXml(uid)}" data-act-click="regionKickSessions(this.dataset.rrUid)">⎋ Đăng xuất mọi máy</button>`
          + (canTmp ? `<button type="button" class="btn-white btn-sm" data-rr-uid="${escXml(uid)}" data-act-click="regionIssueTempCode(this.dataset.rrUid)">🎲 Mã tạm</button>` : "")
          + `<button type="button" class="btn-white btn-sm cfg-danger" data-rr-uid="${escXml(uid)}" data-act-click="regionRevokeRole(this.dataset.rrUid)">🗑️ Thu quyền</button></div>`;
      return `<tr${isOff ? ' class="rr-off"' : ""}><td><div>${nm}${me}${onBadge}${isOff ? ' <span class="rr-off-badge">⏸ Đang tạm khóa</span>' : ""}</div>${lastLoginHtml}<div class="rr-uid">${escXml(uid)}</div></td><td>${roleCell}</td><td>${act}</td></tr>`;
    }).join("");
    setHtml(box, `<table class="rr-table"><thead><tr><th>Tài khoản</th><th>Quyền</th><th></th></tr></thead><tbody>${rows}</tbody></table>`);
  } catch (err) {
    setHtml(box, `<span class="u-c-b91c1c">✖ Không đọc được danh sách quyền: ${escXml(err && err.message ? err.message : String(err))}<br/>Kiểm tra đã dán Rules mới nhất lên Firebase chưa (Admin: Cấu hình &amp; Phân quyền → 📋 Copy Rules Firebase).</span>`);
  }
}

/** @param {string} uid @param {string} role @param {string | null} nameOrNull @param {string} [slotOpt] @returns {Promise<boolean>} tài khoản có đang tạm khóa không */
export async function regionWriteRole(uid, role, nameOrNull, slotOpt) {
  const storeId = getCloudStoreId(getSavedCloudConfig());
  /** @type {Record<string, unknown>} */
  const up = {};
  // Đang tạm khóa thì giữ khóa: đổi / cấp quyền không được tự mở khóa tài khoản.
  const isOff = String((await needDb().ref(`stores/${storeId}/roles/${uid}`).once("value")).val() || "").indexOf("off:") === 0;
  up[`roles/${uid}`] = isOff ? `off:${role}` : role;
  if (role === "staff") {
    let slot = /^[0-8]$/.test(String(slotOpt ?? "").trim()) ? String(slotOpt).trim() : (String(slotOpt ?? "").trim() === "*" ? "*" : "");
    if (!slot) {
      let cur = null;
      try { cur = (await needDb().ref(`stores/${storeId}/staffSlots/${uid}`).once("value")).val(); } catch (e) { swallow(e, "05b-admin-roles-ui:250"); }
      slot = (cur === "*" || /^[0-8]$/.test(String(cur ?? ""))) ? String(cur) : "*";
    }
    up[`staffSlots/${uid}`] = slot;
  } else {
    up[`staffSlots/${uid}`] = null;
  }
  await needDb().ref(`stores/${storeId}`).update(up);
  if (nameOrNull !== null && nameOrNull !== undefined) {
    const nm = String(nameOrNull || "").trim().slice(0, 120);
    try { await needDb().ref(`stores/${storeId}/roleNames/${uid}`).set(nm || null); } catch (e) { console.warn("Không ghi được tên gợi nhớ:", e); }
  }
  return isOff;
}

export async function regionGrantRoleFromUI() {
  if (blockIfNotRegion("Cấp quyền tài khoản")) return;
  if (!fbDb || !navigator.onLine) { uiAlert("Cần có mạng và đang kết nối Cloud để cấp quyền."); return; }
  if (regionGrantBusy) return;
  const uid = cleanUidInput(document.getElementById("rrUidInput")?.value);
  const name = String(document.getElementById("rrNameInput")?.value || "").trim();
  const role = document.getElementById("rrRoleSelect")?.value === "staff" ? "staff" : "manager";
  if (!isValidFirebaseUid(uid)) { uiAlert("UID không hợp lệ. UID gồm chữ và số, dài khoảng 28 ký tự (copy từ màn hình 'chưa được cấp quyền' của người đó)."); return; }
  if (uid === needUser().uid) { uiAlert("Không tự đổi quyền của chính mình."); return; }
  const storeId = getCloudStoreId(getSavedCloudConfig());
  if (!(await uiConfirm(`Cấp quyền ${role === "manager" ? "QUẢN LÝ" : "NHÂN VIÊN"} cửa hàng ${storeId} cho:\n${name || "(chưa ghi tên)"}\nUID: ${uid}`))) return;
  setRegionGrantBusy(true);
  try {
    const stillOff = await regionWriteRole(uid, role, name);
    const uInp = document.getElementById("rrUidInput"); if (uInp) uInp.value = "";
    const nInp = document.getElementById("rrNameInput"); if (nInp) nInp.value = "";
    showQuickToast(`✅ Đã cấp quyền ${role === "manager" ? "Quản lý" : "Nhân viên"} cho ${name || uid}${stillOff ? " (vẫn đang tạm khóa)" : ""}`);
    try { auditLog("Cấp quyền", `${name || uid} • ${role === "manager" ? "Quản lý" : "Nhân viên"}`); } catch (e) { swallow(e, "05b-admin-roles-ui:281"); }
  } catch (err) {
    uiAlert("✖ Firebase không cho cấp quyền: " + (err && err.message ? err.message : err) + "\n\n(Tài khoản đó đang là Admin, hoặc Rules mới nhất chưa được dán lên Firebase — Phân quyền → 📋 Copy Rules Firebase.)");
  } finally {
    setRegionGrantBusy(false);
  }
  loadRegionRolesList();
}

/** @param {string} uid @param {string} slotVal */
export async function regionChangeStaffSlot(uid, slotVal) {
  if (blockIfNotRegion("Gắn cột nhân viên")) { loadRegionRolesList(); return; }
  const cleanVal = /^[0-8]$/.test(String(slotVal || "").trim()) ? String(slotVal).trim() : "*";
  const storeId = getCloudStoreId(getSavedCloudConfig());
  try {
    await needDb().ref(`stores/${storeId}/staffSlots/${uid}`).set(cleanVal);
    showQuickToast(cleanVal === "*" ? "✅ Đã đặt chế độ mọi cột (máy chung)" : `✅ Đã gắn tài khoản vào cột STT ${Number(cleanVal) + 1}`);
    try { auditLog("Gắn cột nhân viên", `${await accountLabel(uid)} → ${cleanVal === "*" ? "Mọi cột" : ("STT " + (Number(cleanVal) + 1))}`); } catch (e) { swallow(e, "05b-admin-roles-ui:297"); }
  } catch (err) {
    uiAlert("✖ Firebase không cho gắn cột nhân viên: " + (err && err.message ? err.message : err) + "\n\nKiểm tra đã dán Rules V10.0 mới nhất lên Firebase chưa.");
    loadRegionRolesList();
  }
}

/** @param {string} uid @param {string} role */
export async function regionChangeRole(uid, role) {
  if (blockIfNotRegion("Đổi quyền tài khoản")) { loadRegionRolesList(); return; }
  if (!fbDb || !navigator.onLine) { uiAlert("Cần có mạng và đang kết nối Cloud để đổi quyền."); loadRegionRolesList(); return; }
  if (!uid || (cloudUser && uid === cloudUser.uid)) { uiAlert("Không tự đổi quyền của chính mình."); loadRegionRolesList(); return; }
  role = role === "staff" ? "staff" : "manager";
  const who = await accountLabel(uid);
  if (!(await uiConfirm(`Đổi quyền tài khoản ${who} thành ${role === "manager" ? "QUẢN LÝ" : "NHÂN VIÊN"}?`))) { loadRegionRolesList(); return; }
  try {
    const stillOff = await regionWriteRole(uid, role, null);
    if (stillOff) showQuickToast("✅ Đã đổi quyền, tài khoản vẫn đang tạm khóa");
    else showQuickToast(role === "staff" ? "✅ Đã đổi quyền — TK đang ở chế độ 🌐 Mọi cột, hãy chọn cột nếu là TK cá nhân" : "✅ Đã đổi quyền"); try { auditLog("Đổi quyền", `${who} → ${role === "manager" ? "Quản lý" : "Nhân viên"}`); } catch (e) { swallow(e, "05b-admin-roles-ui:312"); }
  } catch (err) { uiAlert("✖ Firebase không cho đổi quyền: " + (err && err.message ? err.message : err)); }
  loadRegionRolesList();
}

/** @param {string} uid */
export async function regionRevokeRole(uid) {
  if (blockIfNotRegion("Thu quyền tài khoản")) return;
  const who = await accountLabel(uid);
  if (!(await uiConfirm(`THU QUYỀN tài khoản ${who}?\nNgười này sẽ không mở được số liệu cửa hàng nữa.`))) return;
  const storeId = getCloudStoreId(getSavedCloudConfig());
  try {
    // V25.3: xóa một lượt mọi thông tin còn sót, kể cả tên tra cứu đăng nhập và cờ bắt đổi mật khẩu.
    // Giữ lại dấu đăng xuất (kick) để phiên đăng nhập cũ không sống lại nếu sau này tài khoản được cấp quyền lại.
    const base = needDb().ref(`stores/${storeId}`);
    /** @type {Record<string, unknown>} */
    const up = {};
    ["roles", "roleNames", "staffSlots", "lastLogin", "mustChangePw"].forEach(b => { up[`${b}/${uid}`] = null; });
    try {
      const [last, aliases] = (await Promise.all([`lastLogin/${uid}/by`, "loginAlias"].map(p => base.child(p).once("value")))).map(sn => sn.val());
      const email = String(last || "").toLowerCase();
      if (email) Object.keys(aliases || {}).forEach(k => { if (String(aliases[k].email || "").toLowerCase() === email) up[`loginAlias/${k}`] = null; });
    } catch (e) { swallow(e, "05b-admin-roles-ui:revoke"); } // không đọc được tên tra cứu thì vẫn phải thu quyền
    await base.update(up);
    showQuickToast("✅ Đã thu quyền");
    try { auditLog("Thu quyền", who); } catch (e) { swallow(e, "05b-admin-roles-ui:327"); }
  } catch (err) { uiAlert("✖ Firebase không cho thu quyền: " + (err && err.message ? err.message : err)); }
  loadRegionRolesList();
}

export async function submitRegionDirectResetPw() {
  if (blockIfNotRegion("Đặt lại mật khẩu trực tiếp")) return;
  const uid = String(document.getElementById("rrResetTargetUid")?.value || "").trim();
  const newPassword = String(document.getElementById("rrResetNewPw")?.value || "");
  const mustChangePw = !!document.getElementById("rrResetMustChange")?.checked;
  const errEl = document.getElementById("rrResetPwErr");
  const btn = document.getElementById("btnSubmitRegionResetPw");

  if (!uid) { if (errEl) errEl.textContent = "Thiếu UID tài khoản đích."; return; }
  if (newPassword.length < MIN_CLOUD_PW_LEN) { if (errEl) errEl.textContent = `Mật khẩu mới tối thiểu ${MIN_CLOUD_PW_LEN} ký tự.`; return; }
  if (btn && btn.disabled) return;
  if (btn) btn.disabled = true;
  if (errEl) errEl.textContent = "⏳ Đang cập nhật mật khẩu trên Firebase Auth...";

  try {
    const storeId = getCloudStoreId(getSavedCloudConfig());
    /** @type {Partial<(typeof rrAccountMetaCache)[string]>} */
    const meta = rrAccountMetaCache[uid] || {};
    const res = await resetPasswordViaCloudGateway(storeId, { uid, newPassword, mustChangePw });
    const aliasUser = (res && res.email)
      ? (typeof aliasLoginBaseName === "function" ? aliasLoginBaseName(res.email) : "")
      : ((typeof aliasLoginBaseName === "function" && aliasLoginBaseName(meta.uname)) || meta.uname || "");
    let aliasErr = "";
    if (aliasUser && typeof regionRewriteLoginAliasForNewPw === "function") {
      for (let i = 1; i <= 2; i++) {
        try { await regionRewriteLoginAliasForNewPw(storeId, aliasUser, newPassword); aliasErr = ""; break; }
        catch (e) { aliasErr = String((e && e.message) || e); console.warn("Chưa cập nhật được khóa tra cứu tên đăng nhập:", e); }
      }
    }
    try {
      auditLog("Đặt lại MK trực tiếp (Gateway)", `${meta.displayName || uid} • Bắt buộc đổi MK: ${mustChangePw ? "Có" : "Không"}`);
    } catch (e) { swallow(e, "09b-gateway-notify-ui:273"); }
    closeRegionDirectResetPwModal();
    loadRegionRolesList();
    if (aliasErr) {
      uiAlert(`⚠️ Mật khẩu của ${meta.displayName || uid} ĐÃ đổi, nhưng chưa cập nhật được tên đăng nhập nên người này chưa vào được bằng tên.\n\nHãy bấm Đặt lại MK thêm 1 lần nữa (có thể dùng lại mật khẩu vừa đặt).\n\nLỗi: ${aliasErr}`);
      return;
    }
    showQuickToast("✅ Đã đặt lại mật khẩu thành công!");
    uiAlert(`✅ Đã đặt lại mật khẩu trực tiếp cho ${meta.displayName || uid}!\n\nMật khẩu mới đã có hiệu lực ngay${mustChangePw ? " (lần đăng nhập kế tiếp sẽ yêu cầu tự đổi mật khẩu cá nhân)." : "."}`);
  } catch (err) {
    if (errEl) errEl.textContent = "✖ Không đặt lại được MK: " + (err && err.message ? err.message : err);
  } finally {
    if (btn && btn.isConnected) btn.disabled = false;
  }
}
