// V26.0: nối Gateway với Google Drive của chủ cửa hàng (đăng nhập Google 1 lần) và ghi file vào đúng thư mục.
// Quyền xin là drive.file: Gateway chỉ thấy và sửa được các file / thư mục do chính nó tạo, không đọc được phần còn lại của Drive.
// Mã quyền (refresh token) nằm ở gatewayDrive/<storeId> trên Firebase, ngoài nhánh stores/ nên app không đọc được và không lọt vào bản sao lưu.
// Phần của Cloudflare Worker Gateway (worker/src/index.js là điểm vào). wrangler deploy thẳng từ worker/src/index.js; build.py gom bản worker/hni23-gateway.js (không commit) cho unit test.
import { getFetch, GOOGLE_TOKEN_URL } from "./01-config-http.js";
import { rtdbRequest } from "./02-google-auth-rtdb.js";

export const DRIVE_SCOPE = "https://www.googleapis.com/auth/drive.file";
const AUTH_URL = "https://accounts.google.com/o/oauth2/v2/auth";
const REVOKE_URL = "https://oauth2.googleapis.com/revoke";
const API = "https://www.googleapis.com/drive/v3";
const UPLOAD = "https://www.googleapis.com/upload/drive/v3";
const FOLDER_MIME = "application/vnd.google-apps.folder";

/**
 * @typedef {{ refreshToken?: string, email?: string, folderId?: string, connectedAt?: number, connectedBy?: string,
 *   reportSig?: Record<string, string>, lastReport?: string, lastReportAt?: number, lastBackup?: string, lastBackupAt?: number,
 *   lastError?: string, lastErrorAt?: number, missed?: Record<string, boolean>, monthFile?: Record<string, string>, pending?: { nonce?: string, at?: number, by?: string } }} DriveState
 */

/** @param {string} storeId */
export const drivePath = storeId => `gatewayDrive/${storeId}`;

/** @param {WorkerEnv} env @param {string} accessToken @param {string} storeId @param {WorkerDeps} [deps] @returns {Promise<DriveState>} */
export async function loadDriveState(env, accessToken, storeId, deps) {
  return (await rtdbRequest(env, accessToken, drivePath(storeId), null, deps)) || {};
}

/** @param {WorkerEnv} env @param {string} accessToken @param {string} storeId @param {Record<string, unknown>} patch @param {WorkerDeps} [deps] */
export async function patchDriveState(env, accessToken, storeId, patch, deps) {
  await rtdbRequest(env, accessToken, drivePath(storeId), { method: "PATCH", body: patch }, deps);
}

/** @param {WorkerEnv} [env] */
export function driveClient(env) {
  const id = String((env && env.GOOGLE_DRIVE_CLIENT_ID) || "").trim();
  const secret = String((env && env.GOOGLE_DRIVE_CLIENT_SECRET) || "").trim();
  return id && secret ? { id, secret } : null;
}

/** @param {string} code @param {string} message @param {number} [status] */
export function driveError(code, message, status) {
  const err = new Error(message);
  err.code = code;
  err.status = status || 502;
  return err;
}

/** @param {string} clientId @param {string} redirectUri @param {string} state */
export function buildDriveAuthUrl(clientId, redirectUri, state) {
  return `${AUTH_URL}?${new URLSearchParams({
    client_id: clientId, redirect_uri: redirectUri, response_type: "code", scope: DRIVE_SCOPE,
    access_type: "offline", prompt: "consent", state
  })}`;
}

/** @param {WorkerEnv} env @param {Record<string, string>} params @param {WorkerDeps} [deps] */
async function tokenRequest(env, params, deps) {
  const client = driveClient(env);
  if (!client) throw driveError("DRIVE_NOT_CONFIGURED", "Gateway chưa có mã ứng dụng Google (GOOGLE_DRIVE_CLIENT_ID / GOOGLE_DRIVE_CLIENT_SECRET).", 400);
  const res = await getFetch(deps)(GOOGLE_TOKEN_URL, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ ...params, client_id: client.id, client_secret: client.secret }).toString()
  });
  const data = await res.json().catch(() => ({}));
  if (res.ok && data.access_token) return data;
  if (data.error === "invalid_grant") throw driveError("DRIVE_RECONNECT", "Google không còn chấp nhận quyền đã cấp. Hãy bấm Kết nối Google Drive lại trong app.", 409);
  if (data.error === "invalid_client") throw driveError("DRIVE_BAD_CLIENT", "Mã ứng dụng Google trên Gateway không đúng (GOOGLE_DRIVE_CLIENT_ID / GOOGLE_DRIVE_CLIENT_SECRET).", 409);
  throw driveError("DRIVE_TOKEN_FAILED", `Google không cấp mã truy cập (${data.error || res.status}).`);
}

/** @param {WorkerEnv} env @param {string} code @param {string} redirectUri @param {WorkerDeps} [deps] */
export async function exchangeDriveCode(env, code, redirectUri, deps) {
  const data = await tokenRequest(env, { grant_type: "authorization_code", code, redirect_uri: redirectUri }, deps);
  if (!String(data.scope || "").split(" ").includes(DRIVE_SCOPE)) throw driveError("DRIVE_SCOPE_MISSING", "Bạn chưa đánh dấu cho phép ứng dụng lưu file vào Google Drive. Hãy kết nối lại và đánh dấu ô đó.", 400);
  if (!data.refresh_token) throw driveError("DRIVE_NO_REFRESH", "Google không trả về quyền dùng lâu dài. Hãy kết nối lại.", 400);
  return { accessToken: String(data.access_token), refreshToken: String(data.refresh_token) };
}

/** @param {WorkerEnv} env @param {string} refreshToken @param {WorkerDeps} [deps] @returns {Promise<string>} */
export async function getDriveAccessToken(env, refreshToken, deps) {
  return String((await tokenRequest(env, { grant_type: "refresh_token", refresh_token: refreshToken }, deps)).access_token);
}

/** Báo Google hủy quyền; mạng lỗi thì bỏ qua vì mã quyền phía Gateway vẫn bị xóa. @param {string} token @param {WorkerDeps} [deps] */
export async function revokeDriveToken(token, deps) {
  await getFetch(deps)(REVOKE_URL, {
    method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded" }, body: new URLSearchParams({ token }).toString()
  }).catch(e => { console.warn("hủy quyền Drive lỗi", e && e.message); });
}

/** @param {string} driveToken @param {string} url @param {RequestInit} [init] @param {WorkerDeps} [deps] */
async function driveFetch(driveToken, url, init, deps) {
  const headers = { ...((init && init.headers) || {}), Authorization: `Bearer ${driveToken}` };
  const res = await getFetch(deps)(url, { ...(init || {}), headers });
  if (res.ok) return res;
  const data = await res.json().catch(() => ({}));
  const reason = String((data && data.error && data.error.errors && data.error.errors[0] && data.error.errors[0].reason) || "");
  if (reason === "storageQuotaExceeded") throw driveError("DRIVE_FULL", "Google Drive đã hết dung lượng.", 507);
  if (reason === "accessNotConfigured") throw driveError("DRIVE_API_OFF", "Dự án Google chưa bật Google Drive API.", 409);
  throw driveError("DRIVE_API_ERROR", `Google Drive báo lỗi ${res.status}${reason ? ` (${reason})` : ""}.`, res.status);
}

/** Email tài khoản Google đang nối (để Quản trị biết file nằm ở Drive nào). @param {string} driveToken @param {WorkerDeps} [deps] */
export async function getDriveEmail(driveToken, deps) {
  const res = await driveFetch(driveToken, `${API}/about?fields=user(emailAddress)`, undefined, deps);
  const data = await res.json();
  return String((data && data.user && data.user.emailAddress) || "");
}

/** Không có parentId thì tìm thư mục theo tên trên cả Drive (quyền drive.file chỉ thấy thư mục do Gateway tạo). @param {string} driveToken @param {string} name @param {string} parentId @param {WorkerDeps} [deps] @returns {Promise<string>} */
async function findChild(driveToken, name, parentId, deps) {
  const q = `name = '${name.replace(/[\\']/g, "\\$&")}' and ${parentId ? `'${parentId}' in parents` : `mimeType = '${FOLDER_MIME}'`} and trashed = false`;
  const res = await driveFetch(driveToken, `${API}/files?${new URLSearchParams({ q, fields: "files(id)", pageSize: "1", orderBy: "createdTime" })}`, undefined, deps);
  const data = await res.json();
  return String((data.files && data.files[0] && data.files[0].id) || "");
}

/** @param {string} driveToken @param {string} name @param {string} [parentId] @param {WorkerDeps} [deps] @returns {Promise<string>} */
async function createFolder(driveToken, name, parentId, deps) {
  const res = await driveFetch(driveToken, `${API}/files?fields=id`, {
    method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ name, mimeType: FOLDER_MIME, ...(parentId ? { parents: [parentId] } : {}) })
  }, deps);
  return String((await res.json()).id);
}

/**
 * Thư mục gốc nhớ theo ID nên chủ cửa hàng đổi tên hay chuyển chỗ trên Drive vẫn dùng tiếp; đã xóa thì tạo lại.
 * Chưa nhớ ID (vừa ngắt rồi kết nối lại) thì tìm thư mục cùng tên đã tạo trước đó để không có 2 thư mục gốc.
 * @param {string} driveToken @param {string} folderId @param {string} name @param {WorkerDeps} [deps] @returns {Promise<string>}
 */
export async function ensureRootFolder(driveToken, folderId, name, deps) {
  if (folderId) {
    try {
      const res = await driveFetch(driveToken, `${API}/files/${encodeURIComponent(folderId)}?fields=id,trashed`, undefined, deps);
      if (!(await res.json()).trashed) return folderId;
    } catch (e) {
      if (!e || e.status !== 404) throw e;
    }
  }
  return (await findChild(driveToken, name, "", deps)) || createFolder(driveToken, name, undefined, deps);
}

/** @param {string} driveToken @param {string} name @param {string} parentId @param {WorkerDeps} [deps] */
export async function ensureFolder(driveToken, name, parentId, deps) {
  return (await findChild(driveToken, name, parentId, deps)) || createFolder(driveToken, name, parentId, deps);
}

/**
 * Ghi file: đã có file cùng tên trong thư mục thì thay nội dung, chưa có thì tạo.
 * @param {string} driveToken @param {{ name: string, mimeType: string, parentId: string, data: Uint8Array }} file @param {WorkerDeps} [deps]
 */
export async function putDriveFile(driveToken, { name, mimeType, parentId, data }, deps) {
  const oldId = await findChild(driveToken, name, parentId, deps);
  const start = await driveFetch(driveToken, `${UPLOAD}/files${oldId ? `/${encodeURIComponent(oldId)}` : ""}?uploadType=resumable&fields=id`, {
    method: oldId ? "PATCH" : "POST",
    headers: { "Content-Type": "application/json; charset=UTF-8", "X-Upload-Content-Type": mimeType, "X-Upload-Content-Length": String(data.length) },
    body: JSON.stringify(oldId ? {} : { name, parents: [parentId] })
  }, deps);
  const session = start.headers.get("Location");
  if (!session) throw driveError("DRIVE_API_ERROR", "Google Drive không mở được phiên tải file.");
  await driveFetch(driveToken, session, { method: "PUT", headers: { "Content-Type": mimeType }, body: /** @type {BodyInit} */ (data) }, deps);
}

