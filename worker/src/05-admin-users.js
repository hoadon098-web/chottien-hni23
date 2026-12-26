// Admin tạo tài khoản / đặt lại mật khẩu (+ nhật ký phía máy chủ).
// Phần của Cloudflare Worker Gateway (worker/src/index.js là điểm vào). wrangler deploy thẳng từ worker/src/index.js; build.py gom bản worker/hni23-gateway.js (không commit) cho unit test.
import { isSafeUid, getNowMs, isValidEmail, jsonResponse, MIN_PASSWORD_LEN } from "./01-config-http.js";
import { extractRoleString, idkitRequest, rtdbRequest } from "./02-google-auth-rtdb.js";
import { ADMIN_ROLES, verifyGatewayCaller } from "./03-caller-auth.js";

export const PUSH_CHARS = "-0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ_abcdefghijklmnopqrstuvwxyz";

/** Khóa kiểu push() của Firebase: cùng kiểu với dòng do app ghi nên nhật ký xếp đúng thứ tự thời gian. @param {number} ms */
export function auditPushKey(ms) {
  let t = Math.max(0, Math.floor(ms)), head = "";
  for (let i = 0; i < 8; i++) { head = PUSH_CHARS[t % 64] + head; t = Math.floor(t / 64); }
  return head + Array.from(crypto.getRandomValues(new Uint8Array(12)), b => PUSH_CHARS[b % 64]).join("");
}

/**
 * @param {WorkerEnv} env
 * @param {string} accessToken
 * @param {string} storeId
 * @param {string} action
 * @param {string} detail
 * @param {string} actorEmail
 * @param {WorkerDeps} [deps]
 */
export async function appendAuditLogServer(env, accessToken, storeId, action, detail, actorEmail, deps) {
  try {
    const nowMs = getNowMs(deps);
    const id = auditPushKey(nowMs);
    await rtdbRequest(env, accessToken, `stores/${storeId}/audit/${id}`, {
      method: "PUT",
      body: {
        ts: nowMs,
        time: new Date(nowMs + 7 * 3600000).toISOString().replace("T", " ").slice(0, 19),
        action: String(action || "").slice(0, 80),
        detail: String(detail || "").slice(0, 500),
        by: String(actorEmail || "gateway"),
        via: "cloudflare-worker"
      }
    }, deps);
  } catch (e) { console.warn("ghi audit admin lỗi", e && e.message); }
}

/**
 * Quyền của 1 tài khoản ở các cửa hàng KHÁC cửa hàng đang thao tác.
 * @param {WorkerEnv} env @param {{ accessToken?: string, storeId?: string }} auth @param {string} uid @param {WorkerDeps} [deps]
 * @returns {Promise<Array<{ storeId: string, role: string }>>}
 */
async function listOtherStoreRoles(env, auth, uid, deps) {
  const stores = await rtdbRequest(env, auth.accessToken, "stores", { shallow: true }, deps);
  const others = Object.keys(stores && typeof stores === "object" ? stores : {}).filter(sId => sId !== auth.storeId);
  const roles = await Promise.all(others.map(async sId => ({
    storeId: sId, role: extractRoleString(await rtdbRequest(env, auth.accessToken, `stores/${sId}/roles/${uid}`, null, deps))
  })));
  return roles.filter(r => r.role);
}

/**
 * @param {Request} request
 * @param {WorkerEnv} env
 * @param {WorkerDeps} [deps]
 */
export async function handleCreateUser(request, env, deps) {
  const body = await request.json().catch(() => null);
  if (!body || typeof body !== "object") {
    return jsonResponse({ ok: false, error: "INVALID_JSON", message: "Body JSON không hợp lệ." }, 400, request, env);
  }
  const auth = await verifyGatewayCaller(request, env, body.storeId, ADMIN_ROLES, deps);
  if (!auth.ok) return jsonResponse(auth, auth.status, request, env);

  const email = String(body.email || "").trim().toLowerCase();
  const password = String(body.password || "");
  const displayName = String(body.displayName || "").trim();
  const mustChangePw = body.mustChangePw !== false;

  if (!isValidEmail(email)) {
    return jsonResponse({ ok: false, error: "INVALID_EMAIL", message: "Email tài khoản mới không hợp lệ." }, 400, request, env);
  }
  if (password.length < MIN_PASSWORD_LEN) {
    return jsonResponse({ ok: false, error: "WEAK_PASSWORD", message: `Mật khẩu phải từ ${MIN_PASSWORD_LEN} ký tự trở lên.` }, 400, request, env);
  }

  let uid = "";
  let reclaimed = false;
  try {
    const created = await idkitRequest(env, auth.accessToken, "accounts", {
      email,
      password,
      displayName: displayName || undefined,
      emailVerified: true,
      disabled: false
    }, deps);
    uid = String(created.localId || "");
  } catch (e) {
    if (String(e.idkitMessage || "").includes("EMAIL_EXISTS")) {
      const lookup = await idkitRequest(env, auth.accessToken, "accounts:lookup", { email: [email] }, deps);
      const existing = Array.isArray(lookup.users) ? lookup.users[0] : null;
      const existingUid = existing && existing.localId ? String(existing.localId) : "";
      if (!existingUid) {
        return jsonResponse({ ok: false, error: "EMAIL_EXISTS_LOOKUP_FAILED", message: "Email đã tồn tại nhưng không tra cứu được UID." }, 409, request, env);
      }

      const thisRole = await rtdbRequest(env, auth.accessToken, `stores/${auth.storeId}/roles/${existingUid}`, null, deps);
      const thisRoleStr = extractRoleString(thisRole);
      if (thisRoleStr) {
        return jsonResponse({
          ok: false,
          error: "EMAIL_EXISTS_IN_STORE",
          uid: existingUid,
          message: `Email ${email} đã tồn tại trong cửa hàng (${thisRoleStr}). Hãy dùng nút 🔑 Đặt lại MK nếu muốn đổi mật khẩu.`
        }, 409, request, env);
      }

      // Kiểm tra an toàn: tài khoản này có đang thuộc cửa hàng khác không? Nếu không -> thu hồi sạch (safe non-region reclaim)
      const [other] = await listOtherStoreRoles(env, auth, existingUid, deps);
      if (other) {
        return jsonResponse({
          ok: false,
          error: "EMAIL_EXISTS_OTHER_STORE",
          message: `Email ${email} đang có quyền tại cửa hàng khác (${other.storeId}) — từ chối tự động chiếm dụng.`
        }, 409, request, env);
      }

      await idkitRequest(env, auth.accessToken, "accounts:update", {
        localId: existingUid,
        password,
        displayName: displayName || undefined,
        emailVerified: true,
        disabled: false
      }, deps);
      uid = existingUid;
      reclaimed = true;
    } else {
      return jsonResponse({
        ok: false,
        error: "CREATE_USER_FAILED",
        message: `Không tạo được tài khoản trên Identity Toolkit: ${e.idkitMessage || e.message}`
      }, 400, request, env);
    }
  }

  const nowMs = getNowMs(deps);
  if (mustChangePw) {
    await rtdbRequest(env, auth.accessToken, `stores/${auth.storeId}/mustChangePw/${uid}`, {
      method: "PUT",
      body: true
    }, deps);
  } else {
    await rtdbRequest(env, auth.accessToken, `stores/${auth.storeId}/mustChangePw/${uid}`, {
      method: "DELETE"
    }, deps).catch(() => {});
  }

  await appendAuditLogServer(
    env,
    auth.accessToken,
    auth.storeId,
    reclaimed ? "Tạo lại TK mồ côi qua Gateway" : "Tạo TK trực tiếp qua Gateway",
    `${email} (${displayName || "—"}) • Bắt buộc đổi MK: ${mustChangePw ? "Có" : "Không"}`,
    auth.email,
    deps
  );

  return jsonResponse({
    ok: true,
    uid,
    email,
    reclaimed,
    mustChangePw,
    createdAt: nowMs
  }, 200, request, env);
}

/**
 * @param {Request} request
 * @param {WorkerEnv} env
 * @param {WorkerDeps} [deps]
 */
export async function handleResetPassword(request, env, deps) {
  const body = await request.json().catch(() => null);
  if (!body || typeof body !== "object") {
    return jsonResponse({ ok: false, error: "INVALID_JSON", message: "Body JSON không hợp lệ." }, 400, request, env);
  }
  const auth = await verifyGatewayCaller(request, env, body.storeId, ADMIN_ROLES, deps);
  if (!auth.ok) return jsonResponse(auth, auth.status, request, env);

  const newPassword = String(body.newPassword || "");
  if (newPassword.length < MIN_PASSWORD_LEN) {
    return jsonResponse({ ok: false, error: "WEAK_PASSWORD", message: `Mật khẩu mới phải từ ${MIN_PASSWORD_LEN} ký tự trở lên.` }, 400, request, env);
  }

  let targetUid = String(body.uid || "").trim();
  let targetEmail = String(body.email || "").trim().toLowerCase();
  if (!targetUid && targetEmail) {
    const lookup = await idkitRequest(env, auth.accessToken, "accounts:lookup", { email: [targetEmail] }, deps);
    const u = Array.isArray(lookup.users) ? lookup.users[0] : null;
    if (u && u.localId) targetUid = String(u.localId);
  }
  if (!targetUid) {
    return jsonResponse({ ok: false, error: "MISSING_TARGET_UID", message: "Cần truyền uid hoặc email của tài khoản cần đặt lại mật khẩu." }, 400, request, env);
  }

  if (!isSafeUid(targetUid)) {
    return jsonResponse({ ok: false, error: "INVALID_TARGET_UID", message: "Mã tài khoản không hợp lệ." }, 400, request, env);
  }

  const [targetRole, targetNameVal] = await Promise.all([
    rtdbRequest(env, auth.accessToken, `stores/${auth.storeId}/roles/${targetUid}`, null, deps),
    rtdbRequest(env, auth.accessToken, `stores/${auth.storeId}/roleNames/${targetUid}`, null, deps).catch(() => null)
  ]);
  const targetRoleStr = extractRoleString(targetRole);
  if (!targetRoleStr) {
    return jsonResponse({
      ok: false,
      error: "TARGET_NOT_IN_STORE",
      message: "Tài khoản đích không thuộc danh sách phân quyền của cửa hàng này."
    }, 404, request, env);
  }
  // Admin không được đặt lại mật khẩu của Admin khác (Firebase Rules cũng cấm Admin sửa quyền của Admin khác).
  if (ADMIN_ROLES.includes(targetRoleStr) && targetUid !== auth.uid) {
    return jsonResponse({
      ok: false,
      error: "TARGET_IS_ADMIN",
      message: "Không thể đặt lại mật khẩu của tài khoản Admin khác. Admin đó cần tự đổi mật khẩu."
    }, 403, request, env);
  }

  // V27.3: mật khẩu dùng chung cho mọi cửa hàng của tài khoản, nên Admin ở cửa hàng khác cũng không được đặt lại từ đây.
  const adminElsewhere = targetUid === auth.uid ? null
    : (await listOtherStoreRoles(env, auth, targetUid, deps)).find(r => ADMIN_ROLES.includes(r.role.replace(/^off:/, "")));
  if (adminElsewhere) {
    return jsonResponse({
      ok: false,
      error: "TARGET_IS_ADMIN_OTHER_STORE",
      message: `Tài khoản này đang là Admin của cửa hàng khác (${adminElsewhere.storeId}). Người đó cần tự đổi mật khẩu.`
    }, 403, request, env);
  }

  // V27.3: ghi cờ bắt đổi mật khẩu và đăng xuất phiên cũ TRƯỚC, đổi mật khẩu sau. Bước nào lỗi thì mật khẩu chưa đổi và Admin thấy lỗi,
  // không còn cảnh mật khẩu đã đổi mà phiên cũ vẫn mở hoặc không bị bắt đổi.
  const mustChangePw = body.mustChangePw !== false;
  const nowMs = getNowMs(deps);
  const flagPath = `stores/${auth.storeId}/mustChangePw/${targetUid}`;
  const hadFlag = await rtdbRequest(env, auth.accessToken, flagPath, null, deps);
  /** @param {boolean} on */
  const setFlag = on => rtdbRequest(env, auth.accessToken, flagPath, on ? { method: "PUT", body: true } : { method: "DELETE" }, deps);
  await setFlag(mustChangePw);
  let updated;
  try {
    if (targetUid !== auth.uid) {
      await rtdbRequest(env, auth.accessToken, `stores/${auth.storeId}/kick/${targetUid}`, { method: "PUT", body: nowMs }, deps);
    }
    updated = await idkitRequest(env, auth.accessToken, "accounts:update", { localId: targetUid, password: newPassword, disabled: false }, deps);
  } catch (e) {
    if (Boolean(hadFlag) !== mustChangePw) await setFlag(Boolean(hadFlag)).catch(() => {});
    throw e;
  }
  if (!targetEmail && updated && updated.email) targetEmail = String(updated.email).toLowerCase();

  const targetDisplay = (targetRole && typeof targetRole === "object" && targetRole.name)
    || (typeof targetNameVal === "string" ? targetNameVal : (targetNameVal && targetNameVal.name))
    || targetEmail
    || targetUid;
  await appendAuditLogServer(
    env,
    auth.accessToken,
    auth.storeId,
    "Đặt lại MK trực tiếp qua Gateway",
    `${targetDisplay} (${targetRoleStr}) • Bắt buộc đổi MK: ${mustChangePw ? "Có" : "Không"}`,
    auth.email,
    deps
  );

  return jsonResponse({
    ok: true,
    uid: targetUid,
    email: targetEmail,
    role: targetRoleStr,
    mustChangePw,
    updatedAt: nowMs
  }, 200, request, env);
}
