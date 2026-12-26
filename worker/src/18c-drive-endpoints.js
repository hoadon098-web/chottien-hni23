// V26.0: các lệnh Google Drive từ app (chỉ Admin) và trang Google gọi về sau khi chủ cửa hàng đồng ý.
//   POST /api/admin/drive        { storeId, action: "status" | "connect" | "run" | "disconnect" }
//        V26.3, cả Quản lý:   { storeId, action: "checkDay" | "saveDay", dateKey: "2026-12-20" }
//   GET  /api/drive/callback     Google chuyển trình duyệt về đây kèm code + state (state dùng 1 lần, hết hạn sau 15 phút)
// Phần của Cloudflare Worker Gateway (worker/src/index.js là điểm vào). wrangler deploy thẳng từ worker/src/index.js; build.py gom bản worker/hni23-gateway.js (không commit) cho unit test.
import { getNowMs, jsonResponse, sanitizeStoreId, withCallCount } from "./01-config-http.js";
import { getGoogleAccessToken, rtdbCasUpdate, rtdbRequest } from "./02-google-auth-rtdb.js";
import { ADMIN_ROLES, verifyGatewayCaller } from "./03-caller-auth.js";
import { appendAuditLogServer } from "./05-admin-users.js";
import { getVietnamDateParts } from "./07-cron-eod.js";
import { backupDateKeyFor } from "./11-backup-r2.js";
import { buildDriveAuthUrl, driveClient, drivePath, ensureRootFolder, exchangeDriveCode, getDriveEmail, loadDriveState, patchDriveState, revokeDriveToken } from "./18-google-drive.js";
import { dayJob, DRIVE_MORNING_FROM_HOUR_VN, driveErrorText, driveRootName, isDayReportStale, makeUpJobs, runDriveJobs, saveDayReport, saveMonthBackups } from "./18b-cron-drive.js";

export const DRIVE_CALLBACK_PATH = "/api/drive/callback";
const STATE_TTL_MS = 15 * 60 * 1000;

/** Phần trạng thái được phép trả về app (không có mã quyền). @param {WorkerEnv} env @param {import("./18-google-drive.js").DriveState} st */
function publicStatus(env, st) {
  return {
    ok: true, configured: Boolean(driveClient(env)), connected: Boolean(st.refreshToken), email: st.email || "",
    folderUrl: st.folderId ? `https://drive.google.com/drive/folders/${encodeURIComponent(st.folderId)}` : "",
    lastReport: st.lastReport || "", lastReportAt: st.lastReportAt || 0,
    lastBackup: st.lastBackup || "", lastBackupAt: st.lastBackupAt || 0,
    lastError: st.lastError || "", lastErrorAt: st.lastErrorAt || 0
  };
}

/** Ngày hợp lệ và không ở tương lai. @param {unknown} raw @param {number} nowMs */
function parseReportDay(raw, nowMs) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(raw || ""));
  if (!m) return null;
  const vn = getVietnamDateParts(Date.UTC(+m[1], +m[2] - 1, +m[3]));
  return backupDateKeyFor(vn) === m[0] && m[0] <= backupDateKeyFor(getVietnamDateParts(nowMs)) ? vn : null;
}

/** V26.3: sửa số của ngày cũ thì app hỏi file trên Drive còn khớp không (checkDay) và ghi lại file ngày đó (saveDay). @param {import("./18b-cron-drive.js").DriveCtx} ctx @param {{ action?: string, dateKey?: unknown }} body */
async function runDriveDay(ctx, body) {
  const vn = parseReportDay(body.dateKey, ctx.nowMs);
  if (!vn) return { status: 400, body: { ok: false, error: "BAD_DATE", message: "Ngày không hợp lệ." } };
  const ready = Boolean(driveClient(ctx.env) && ctx.state.refreshToken);
  try {
    if (body.action === "checkDay") return { status: 200, body: { ok: true, stale: ready && await isDayReportStale(ctx, vn) } };
    if (!ready) return { status: 409, body: { ok: false, error: "DRIVE_NOT_CONNECTED", message: "Chưa kết nối Google Drive." } };
    return { status: 200, body: { ok: true, ...(await saveDayReport(ctx, vn)) } };
  } catch (e) {
    return { status: 502, body: { ok: false, error: (e && e.code) || "DRIVE_FAILED", message: driveErrorText(e) } };
  }
}

/** @param {Request} request @param {WorkerEnv} env @param {WorkerDeps} [runDeps] */
export async function handleDriveAdmin(request, env, runDeps) {
  const deps = withCallCount(runDeps);
  const body = await request.json().catch(() => null);
  if (!body || typeof body !== "object") return jsonResponse({ ok: false, error: "INVALID_JSON", message: "Body JSON không hợp lệ." }, 400, request, env);
  const isDayAction = body.action === "checkDay" || body.action === "saveDay";
  const auth = await verifyGatewayCaller(request, env, body.storeId, isDayAction ? [...ADMIN_ROLES, "manager"] : ADMIN_ROLES, deps);
  if (!auth.ok) return jsonResponse(auth, auth.status, request, env);
  const { accessToken, storeId } = auth;
  const nowMs = getNowMs(deps);
  const redirectUri = new URL(request.url).origin + DRIVE_CALLBACK_PATH;
  const state = await loadDriveState(env, accessToken, storeId, deps);

  if (isDayAction) {
    const res = await runDriveDay({ env, accessToken, storeId, state, nowMs, deps }, body);
    return jsonResponse(res.body, res.status, request, env);
  }
  if (body.action === "status") return jsonResponse({ ...publicStatus(env, state), redirectUri }, 200, request, env);
  if (body.action === "disconnect") {
    if (state.refreshToken) await revokeDriveToken(state.refreshToken, deps);
    await rtdbRequest(env, accessToken, drivePath(storeId), { method: "DELETE" }, deps);
    await appendAuditLogServer(env, accessToken, storeId, "Ngắt Google Drive", "Ngừng tự lưu báo cáo và sao lưu lên Google Drive", auth.email, deps);
    return jsonResponse({ ...publicStatus(env, {}), redirectUri }, 200, request, env);
  }
  const client = driveClient(env);
  if (!client) return jsonResponse({ ok: false, error: "DRIVE_NOT_CONFIGURED", message: "Gateway chưa có mã ứng dụng Google (GOOGLE_DRIVE_CLIENT_ID / GOOGLE_DRIVE_CLIENT_SECRET)." }, 400, request, env);
  if (body.action === "connect") {
    const nonce = Array.from(crypto.getRandomValues(new Uint8Array(24)), b => b.toString(16).padStart(2, "0")).join("");
    await patchDriveState(env, accessToken, storeId, { pending: { nonce, at: nowMs, by: auth.email } }, deps);
    return jsonResponse({ ok: true, authUrl: buildDriveAuthUrl(client.id, redirectUri, `${storeId}.${nonce}`) }, 200, request, env);
  }
  if (body.action === "run") {
    if (!state.refreshToken) return jsonResponse({ ok: false, error: "DRIVE_NOT_CONNECTED", message: "Chưa kết nối Google Drive." }, 409, request, env);
    const ctx = { env, accessToken, storeId, state, nowMs, deps };
    const vn = getVietnamDateParts(nowMs);
    state.reportSig = undefined; // bấm tay thì luôn ghi lại file, kể cả khi số chưa đổi
    state.lastBackup = "";
    if (state.monthFile) await patchDriveState(env, accessToken, storeId, { monthFile: null }, deps);
    state.monthFile = undefined;
    // Trước 05:00 bản sao lưu đêm nay có thể chưa có: lấy bản đêm trước, bản mới sẽ tự chép lúc 05:00.
    const backupVn = vn.hour < DRIVE_MORNING_FROM_HOUR_VN ? getVietnamDateParts(nowMs - 86400000) : vn;
    const res = await runDriveJobs(ctx, [
      dayJob(ctx, "report", vn), dayJob(ctx, "backup", backupVn), () => saveMonthBackups(ctx, backupVn),
      ...makeUpJobs(ctx, [`report_${backupDateKeyFor(vn)}`, `backup_${backupDateKeyFor(backupVn)}`]) // V27.3: lưu bù các ngày lỡ lúc mất kết nối
    ]);
    const fresh = await loadDriveState(env, accessToken, storeId, deps);
    return jsonResponse({ ...publicStatus(env, fresh), jobs: res.jobs, more: Boolean(res.more), redirectUri }, 200, request, env);
  }
  return jsonResponse({ ok: false, error: "BAD_ACTION", message: "Lệnh Google Drive không hợp lệ." }, 400, request, env);
}

/** @param {boolean} ok @param {string} message */
function callbackPage(ok, message) {
  const safe = message.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
  return new Response(`<!DOCTYPE html><html lang="vi"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Google Drive</title><style>body{font:16px/1.5 system-ui,sans-serif;max-width:32rem;margin:15vh auto;padding:0 1.25rem;color:#0f172a}</style></head><body><h1>${ok ? "✅ Đã kết nối Google Drive" : "✖ Chưa kết nối được"}</h1><p>${safe}</p><p>Bạn có thể đóng trang này và quay lại app.</p></body></html>`, {
    status: ok ? 200 : 400,
    headers: {
      "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store", "Referrer-Policy": "no-referrer", "X-Content-Type-Options": "nosniff",
      "Content-Security-Policy": "default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'; base-uri 'none'"
    }
  });
}

/** @param {Request} request @param {WorkerEnv} env @param {WorkerDeps} [deps] */
export async function handleDriveCallback(request, env, deps) {
  const url = new URL(request.url);
  const [rawStore, nonce] = String(url.searchParams.get("state") || "").split(".");
  const storeId = sanitizeStoreId(rawStore);
  const expired = "Yêu cầu kết nối không đúng hoặc đã quá 15 phút. Hãy bấm Kết nối Google Drive lại trong app.";
  if (!storeId || !/^[0-9a-f]{48}$/.test(nonce || "")) return callbackPage(false, expired);
  const accessToken = await getGoogleAccessToken(env, deps);
  const nowMs = getNowMs(deps);
  // Xóa mã chờ ngay khi dùng để 1 đường link chỉ dùng được 1 lần. Mã sai thì để nguyên mã đang chờ.
  let by = "";
  const taken = await rtdbCasUpdate(env, accessToken, `${drivePath(storeId)}/pending`, (/** @type {{ nonce?: string, at?: number, by?: string } | null} */ cur) => {
    if (!cur || cur.nonce !== nonce) return undefined;
    by = String(cur.by || "");
    return nowMs - Number(cur.at) > STATE_TTL_MS ? undefined : null;
  }, deps);
  if (!taken.committed) return callbackPage(false, expired);
  const code = url.searchParams.get("code");
  if (!code) return callbackPage(false, "Bạn đã bấm Hủy hoặc Google không cho phép. Dữ liệu và cài đặt cũ giữ nguyên.");
  try {
    const old = await loadDriveState(env, accessToken, storeId, deps);
    const { accessToken: driveToken, refreshToken } = await exchangeDriveCode(env, code, url.origin + DRIVE_CALLBACK_PATH, deps);
    const email = await getDriveEmail(driveToken, deps);
    // Đổi sang tài khoản Google khác thì tạo thư mục mới ở tài khoản đó.
    const folderId = await ensureRootFolder(driveToken, old.email === email ? String(old.folderId || "") : "", driveRootName(storeId), deps);
    // Vẫn thư mục cũ thì giữ dấu các báo cáo đã lưu, để sửa ngày cũ vẫn được hỏi cập nhật.
    const keep = old.folderId === folderId ? { reportSig: old.reportSig, monthFile: old.monthFile } : {};
    await rtdbRequest(env, accessToken, drivePath(storeId), { method: "PUT", body: { refreshToken, email, folderId, connectedAt: nowMs, connectedBy: by, ...keep } }, deps);
    await appendAuditLogServer(env, accessToken, storeId, "Kết nối Google Drive", `Tự lưu báo cáo và sao lưu vào Drive của ${email}`, by, deps);
    return callbackPage(true, `Báo cáo cuối ngày và bản sao lưu sẽ tự lưu vào thư mục "${driveRootName(storeId)}" trong Drive của ${email}.`);
  } catch (e) {
    return callbackPage(false, driveErrorText(e));
  }
}
