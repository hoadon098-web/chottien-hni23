// Xác thực người gọi Gateway (ID token Firebase + quyền trong cửa hàng).
// Phần của Cloudflare Worker Gateway (worker/src/index.js là điểm vào). File deploy worker/hni23-gateway.js do build.py gom lại.
import { DEFAULT_STORE_ID_FALLBACK, sanitizeStoreId } from "./01-config-http.js";
import { extractRoleString, getGoogleAccessToken, idkitRequest, rtdbRequest } from "./02-google-auth-rtdb.js";

export const ADMIN_ROLES = ["region", "admin"];

// Đọc auth_time (giây) trong phần payload của ID token. Token đã được Identity Toolkit xác thực ở bước accounts:lookup,
// ở đây chỉ đọc mốc thời gian đăng nhập. Không đọc được thì trả 0 (bỏ qua kiểm tra kick).
export function readIdTokenAuthTimeSec(idToken) {
  try {
    const parts = String(idToken || "").split(".");
    if (parts.length !== 3) return 0;
    const b64 = parts[1].replace(/-/g, "+").replace(/_/g, "/");
    const json = JSON.parse(new TextDecoder().decode(Uint8Array.from(atob(b64 + "===".slice((b64.length + 3) % 4)), c => c.charCodeAt(0))));
    const t = Number(json && json.auth_time);
    return Number.isFinite(t) && t > 0 ? Math.floor(t) : 0;
  } catch {
    return 0;
  }
}

export async function verifyGatewayCaller(request, env, storeId, requiredRoles, deps) {
  const cleanStoreId = sanitizeStoreId(storeId || (env && env.DEFAULT_STORE_ID) || DEFAULT_STORE_ID_FALLBACK);
  if (!cleanStoreId) {
    return { ok: false, status: 400, error: "INVALID_STORE_ID", message: "storeId không hợp lệ." };
  }
  const authHeader = (request && request.headers && request.headers.get("Authorization")) || "";
  const m = /^Bearer\s+(.+)$/i.exec(authHeader.trim());
  if (!m || !m[1]) {
    return { ok: false, status: 401, error: "MISSING_AUTH_TOKEN", message: "Thiếu Authorization Bearer ID token." };
  }
  const idToken = m[1].trim();
  const accessToken = await getGoogleAccessToken(env, deps);

  let lookup;
  try {
    lookup = await idkitRequest(env, accessToken, "accounts:lookup", { idToken }, deps);
  } catch (e) {
    return {
      ok: false,
      status: 401,
      error: "INVALID_ID_TOKEN",
      message: `ID token không hợp lệ hoặc đã hết hạn (${e.idkitMessage || e.message}).`
    };
  }
  const user = Array.isArray(lookup.users) ? lookup.users[0] : null;
  if (!user || !user.localId || user.disabled) {
    return { ok: false, status: 401, error: "USER_DISABLED_OR_MISSING", message: "Tài khoản không hợp lệ hoặc đã bị vô hiệu hóa." };
  }

  const callerUid = String(user.localId);
  const callerEmail = String(user.email || "").toLowerCase();
  // V15.3: phiên đăng nhập TRƯỚC mốc "Đăng xuất mọi máy" (stores/$id/kick/$uid) không được gọi Gateway nữa.
  const authTimeSec = readIdTokenAuthTimeSec(idToken);
  if (authTimeSec > 0) {
    const kickTs = Number(await rtdbRequest(env, accessToken, `stores/${cleanStoreId}/kick/${callerUid}`, null, deps).catch(() => null)) || 0;
    if (kickTs > authTimeSec * 1000) {
      return { ok: false, status: 401, error: "SESSION_KICKED", message: "Phiên đăng nhập này đã bị Admin đăng xuất. Hãy đăng nhập lại." };
    }
  }
  const roleRec = await rtdbRequest(env, accessToken, `stores/${cleanStoreId}/roles/${callerUid}`, null, deps);
  const callerRole = extractRoleString(roleRec);

  if (!callerRole || (Array.isArray(requiredRoles) && requiredRoles.length && !requiredRoles.includes(callerRole))) {
    return {
      ok: false,
      status: 403,
      error: "FORBIDDEN_ROLE",
      message: `Tài khoản (${callerEmail || callerUid}) không có quyền thực hiện thao tác này (role hiện tại: ${callerRole || "none"}).`
    };
  }

  return {
    ok: true,
    storeId: cleanStoreId,
    uid: callerUid,
    email: callerEmail,
    role: callerRole,
    accessToken
  };
}
