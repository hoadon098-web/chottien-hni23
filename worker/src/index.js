/**
 * HNI23 Cloudflare Worker Gateway
 * Zero-dependency ES Module — runs on Cloudflare Workers & Node 22 tests.
 *
 * Tính năng:
 *  1) GET  /api/health                — Kiểm tra trạng thái Worker & cấu hình kênh.
 *  2) POST /api/admin/create-user     — Tạo tài khoản Firebase Auth không cần mở Console (chỉ Admin store).
 *  3) POST /api/admin/reset-password  — Đặt lại mật khẩu trực tiếp theo UID/email + cờ mustChangePw (chỉ Admin store).
 *  4) POST /api/notify                — Gửi thông báo Telegram / Zalo OA / Zalo Webhook có chống gửi trùng (dedupeKey).
 *     POST /api/admin/telegram-webhook — Bật lệnh tra cứu trong Telegram (/menu bảng nút, /nv, /ngay, /chuachot, /lech, /tongthang).
 *     POST /api/telegram/webhook/<id>  — Telegram gửi lệnh tới đây (kiểm tra secret_token + Chat ID được phép).
 *     POST /api/admin/drive            — Kết nối / kiểm tra / ngắt Google Drive (chỉ Admin); GET /api/drive/callback là trang Google gọi về.
 *  5) POST /api/auth/resolve-alias    — Tra cứu khóa bí danh đăng nhập có giới hạn tần suất & xác thực App Check tùy chọn.
 *  6) scheduled() Cron Trigger        — Tự động tổng kết cuối ngày theo giờ Việt Nam (UTC+7) kèm ghi chú & lý do NV,
 *                                       tổng kết Ca 1 lúc 16:00 cho NV chưa xác nhận chốt tiền,
 *                                       sao lưu theo tháng lên R2 mỗi đêm (khi có binding BACKUP_BUCKET),
 *                                       07:00 chưa thấy bản sao lưu đêm thì chạy bù, vẫn hỏng thì nhắn Telegram/Zalo (V23.2),
 *                                       lưu báo cáo Excel và bản sao lưu lên Google Drive khi Admin đã kết nối (V26.0),
 *                                       và (V21.2, khi bật) tóm tắt lỗi trên các máy lúc 08:00.
 */
// Mã nguồn chia theo chức năng trong worker/src/ (V21.3). wrangler deploy thẳng từ worker/src/index.js; build.py gom bản worker/hni23-gateway.js (không commit) cho unit test và để dán vào Cloudflare Dashboard.
import { GATEWAY_VERSION } from "./00-version.js";
import { buildCorsHeaders, clearTokenCacheForTest as clearOAuthTokenCacheForTest, getNowMs, getProjectId, jsonResponse, withCallCount } from "./01-config-http.js";
import { getDbBaseUrl } from "./02-google-auth-rtdb.js";
import { handleCreateUser, handleResetPassword } from "./05-admin-users.js";
import { handleNotify } from "./06-notify-endpoint.js";
import { runScheduledEod } from "./07-cron-eod.js";
import { runScheduledClientErrorDigest } from "./13-cron-client-errors.js";
import { classifyAppCheckResult, loadAppCheckSummary, recordAppCheckOutcome } from "./14-appcheck-stats.js";
import { TG_WEBHOOK_PREFIX } from "./09-telegram-texts.js";
import { handleTelegramWebhook, handleTelegramWebhookSetup } from "./10-telegram-bot-p2.js";
import { runScheduledBackup } from "./11-backup-r2.js";
import { runScheduledCleanup } from "./16-cron-cleanup.js";
import { runScheduledBackupWatch } from "./15-cron-backup-watch.js";
import { runScheduledDrive } from "./18b-cron-drive.js";
import { DRIVE_CALLBACK_PATH, handleDriveAdmin, handleDriveCallback } from "./18c-drive-endpoints.js";
import { clearAliasRateCacheForTest, clearAppCheckCacheForTest, handleResolveAlias, isAppCheckEnabled } from "./12-auth-appcheck.js";
import { verifyAppCheckIfEnabled } from "./12-auth-appcheck-p2.js";

export function clearTokenCacheForTest() {
  clearOAuthTokenCacheForTest();
  clearAliasRateCacheForTest();
  clearAppCheckCacheForTest();
}

// Các hàm công khai (unit test & app gọi) giữ nguyên như khi Worker còn là 1 file.
export { getGoogleAccessToken, rtdbCasUpdate, rtdbRequestWithMeta } from "./02-google-auth-rtdb.js";
export { readIdTokenAuthTimeSec, verifyGatewayCaller } from "./03-caller-auth.js";
export { buildTelegramPayload, buildZaloPayloads, capNotifyText, setNotifySleepForTest, splitTelegramText, TG_TRUNCATED_NOTE } from "./04-notify-channels.js";
export { isReservedNotifyDedupeKey } from "./06-notify-endpoint.js";
export { buildCronEodReportText, buildCronRemindText, listPendingStaff, loadCronDayData, runScheduledEod } from "./07-cron-eod.js";
export { textFingerprint } from "./07d-notify-resume.js";
export { mergeCronDay } from "./07b-cron-merge-day.js";
export { applyNotifyScheduleV2, buildCronShift1Text, buildWeeklyReportText } from "./08-cron-weekly-remind.js";
export { buildClientErrorDigestText, groupClientErrorsForDigest, maskEmail, runScheduledClientErrorDigest } from "./13-cron-client-errors.js";
export { classifyAppCheckResult, recordAppCheckOutcome, summarizeAppCheckStats, vnDateKey } from "./14-appcheck-stats.js";
export { buildHd098Text, buildMonthDiffText, buildMonthTotalText, buildStaffDayText, findStaffSlots, listHd098Days, loadMonthData, parseDayArg, parseMonthArg, parseTelegramCommand } from "./09-telegram-texts.js";
export { answerTelegramCallback, answerTelegramCommand, buildTgDayPicker, buildTgHd098DayPicker, buildTgMenuKeyboard, buildTgReplyKeyboard, buildTgStaffPicker, keyboardActionOf, parseTgLookupIds, TG_KEYBOARD_BUTTONS, TG_READ_FAIL_TEXT, timingSafeEqualStr } from "./10-telegram-bot.js";
export { handleTelegramWebhook } from "./10-telegram-bot-p2.js";
export { BACKUP_EXCLUDED_TOP_KEYS, backupDateKeyFor, backupKeyFor, backupKeysToPrune, backupManifestKeyFor, backupMonthKeyFor, backupPrefixFor, buildQuotaWarnText, quotaLevelReached, runScheduledBackup, sumBucketBytes } from "./11-backup-r2.js";
export { buildBackupDrillText, verifyBackupRestorable } from "./11b-backup-drill.js";
export { buildBackupMissedText, runScheduledBackupWatch } from "./15-cron-backup-watch.js";
export { runScheduledCleanup } from "./16-cron-cleanup.js";
export { buildDayReportSheets } from "./17b-day-report-xlsx.js";
export { buildMonthRestoreJson } from "./17d-month-file.js";
export { runScheduledDrive } from "./18b-cron-drive.js";
export { ALIAS_KEY_RE, clearAliasRateCacheForTest, clearAppCheckCacheForTest, handleResolveAlias, isAppCheckEnabled } from "./12-auth-appcheck.js";
export { verifyAppCheckIfEnabled } from "./12-auth-appcheck-p2.js";

function sanitizeErrorMessage(err) {
  const raw = String((err && err.message) || err || "Unknown error").slice(0, 4096);
  return raw
    .replace(/-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z ]*PRIVATE KEY-----|$)/g, "[PRIVATE_KEY_REDACTED]")
    .replace(/access_token=[^&\s"'#]+/gi, "access_token=[REDACTED]")
    .replace(/(\/?)\bbot\d+(?::|%3A)[^/\s"'&]+/gi, "$1bot[REDACTED]")
    .replace(/\/bot[^/\s"']+/gi, "/bot[REDACTED]")
    .replace(/\bBearer\s+[A-Za-z0-9._~+/=:%-]+/gi, "Bearer [REDACTED]")
    .slice(0, 300);
}

/**
 * @param {Request} request
 * @param {WorkerEnv} env
 * @param {ExecutionContext} [ctx]
 * @param {WorkerDeps} [deps]
 */
export async function handleGatewayRequest(request, env, ctx, deps) {
  if (request && request.method === "OPTIONS") {
    return new Response(null, { status: 204, headers: buildCorsHeaders(request, env) });
  }

  let path = "/";
  try {
    const url = new URL(request.url);
    path = url.pathname.replace(/\/+$/, "") || "/";

    if (request.method === "GET" && (path === "/api/health" || path === "/health" || path === "/")) {
      // V21.3: ?appcheck=1 -> kèm thống kê App Check 7 ngày (để biết khi nào bật bắt buộc được).
      const wantStats = url.searchParams.get("appcheck") === "1" && isAppCheckEnabled(env);
      const appCheckStats = wantStats ? await loadAppCheckSummary(env, deps) : undefined;
      return jsonResponse({
        ok: true,
        service: "hni23-gateway",
        version: GATEWAY_VERSION,
        hasServiceAccount: Boolean(getProjectId(env) && env && env.FIREBASE_CLIENT_EMAIL && env.FIREBASE_PRIVATE_KEY),
        hasFirebaseDb: Boolean(getDbBaseUrl(env)),
        // Chỉ là Telegram DỰ PHÒNG cài trên Worker. Từ V13.3 Bot Token / Chat ID cài trong app được ưu tiên
        // (lưu theo từng cửa hàng nên trang /health công khai không đọc tới).
        hasTelegram: Boolean(env && env.TELEGRAM_BOT_TOKEN && env.TELEGRAM_CHAT_ID),
        telegramSource: (env && env.TELEGRAM_BOT_TOKEN && env.TELEGRAM_CHAT_ID) ? "worker_fallback+app" : "app",
        hasZaloBot: Boolean(env && env.ZALO_BOT_TOKEN && env.ZALO_CHAT_ID),
        hasZaloWebhook: Boolean(env && env.ZALO_WEBHOOK_URL),
        hasBackupBucket: Boolean(env && env.BACKUP_BUCKET),
        hasAppCheck: isAppCheckEnabled(env),
        appCheckMode: isAppCheckEnabled(env) ? (String((env && env.APP_CHECK_ENFORCE) || "").trim().toLowerCase() === "soft" ? "soft" : "strict") : "off",
        ...(appCheckStats ? { appCheckStats } : {}),
        serverTime: new Date(getNowMs(deps)).toISOString()
      }, 200, request, env);
    }

    if (request.method === "POST" && path.startsWith(TG_WEBHOOK_PREFIX)) {
      return await handleTelegramWebhook(request, env, deps, path.slice(TG_WEBHOOK_PREFIX.length));
    }

    if (request.method === "GET" && path === DRIVE_CALLBACK_PATH) {
      return await handleDriveCallback(request, env, deps);
    }

    const isProtectedRoute = request.method === "POST" && (
      path === "/api/auth/resolve-alias"
      || path === "/api/admin/create-user"
      || path === "/api/admin/reset-password"
      || path === "/api/notify"
      || path === "/api/admin/telegram-webhook"
      || path === "/api/admin/drive"
    );
    if (isProtectedRoute) {
      const appCheckRes = await verifyAppCheckIfEnabled(request, env, deps);
      if (isAppCheckEnabled(env)) {
        const rec = recordAppCheckOutcome(env, classifyAppCheckResult(appCheckRes), deps);
        if (ctx && typeof ctx.waitUntil === "function") ctx.waitUntil(rec); else await rec;
      }
      if (!appCheckRes.ok) {
        return jsonResponse(
          { ok: false, error: appCheckRes.error, message: appCheckRes.message },
          appCheckRes.status || 401,
          request,
          env
        );
      }
    }

    if (request.method === "POST" && path === "/api/auth/resolve-alias") {
      return await handleResolveAlias(request, env, deps);
    }
    if (request.method === "POST" && path === "/api/admin/create-user") {
      return await handleCreateUser(request, env, deps);
    }
    if (request.method === "POST" && path === "/api/admin/reset-password") {
      return await handleResetPassword(request, env, deps);
    }
    if (request.method === "POST" && path === "/api/notify") {
      return await handleNotify(request, env, deps);
    }
    if (request.method === "POST" && path === "/api/admin/telegram-webhook") {
      return await handleTelegramWebhookSetup(request, env, deps);
    }
    if (request.method === "POST" && path === "/api/admin/drive") {
      return await handleDriveAdmin(request, env, deps);
    }

    return jsonResponse({ ok: false, error: "NOT_FOUND", message: `Endpoint không tồn tại: ${request.method} ${path}` }, 404, request, env);
  } catch (e) {
    const rawStatus = e && Number(e.status);
    const status = (Number.isFinite(rawStatus) && rawStatus >= 400 && rawStatus <= 599) ? Math.trunc(rawStatus) : 500;
    const code = (e && e.code) || "GATEWAY_ERROR";
    const safeMsg = sanitizeErrorMessage(e);
    const hasCustomCode = Boolean(e && e.code);
    const message = (status >= 500 && !hasCustomCode)
      ? "Lỗi nội bộ Worker Gateway."
      : ((e && e.message) ? safeMsg : "Lỗi nội bộ Worker Gateway.");
    console.error(JSON.stringify({
      level: "error",
      event: "gateway_fetch_error",
      method: request && request.method ? String(request.method) : "",
      path,
      status,
      code,
      message: safeMsg
    }));
    return jsonResponse({
      ok: false,
      error: code,
      message
    }, status, request, env);
  }
}

export default {
  /**
   * @param {Request} request
   * @param {WorkerEnv} env
   * @param {ExecutionContext} ctx
   */
  async fetch(request, env, ctx) {
    try {
      return await handleGatewayRequest(request, env, ctx);
    } catch (e) {
      console.error(JSON.stringify({
        level: "error",
        event: "gateway_fetch_fatal",
        method: request && request.method ? String(request.method) : "",
        status: 500,
        code: (e && e.code) || "GATEWAY_ERROR",
        message: sanitizeErrorMessage(e)
      }));
      return jsonResponse({ ok: false, error: "GATEWAY_ERROR", message: "Lỗi nội bộ Worker Gateway." }, 500, request, env);
    }
  },
  /**
   * @param {ScheduledEvent} event
   * @param {WorkerEnv} env
   * @param {ExecutionContext} ctx
   */
  async scheduled(event, env, ctx) {
    const runTask = (taskName, fn) => fn().then(res => {
      if (res && res.ok === false && !res.skipped) {
        console.error(JSON.stringify({
          level: "error",
          event: "gateway_cron_partial_error",
          task: taskName,
          cron: (event && event.cron) || "",
          failedStores: Array.isArray(res.processed)
            ? res.processed.filter(p => p && p.ok === false).map(p => ({ storeId: p.storeId || "", error: sanitizeErrorMessage(p.error).slice(0, 150) }))
            : []
        }));
      }
      return res;
    }).catch(e => {
      const safeErr = sanitizeErrorMessage(e);
      console.error(JSON.stringify({
        level: "error",
        event: "gateway_cron_error",
        task: taskName,
        cron: (event && event.cron) || "",
        error: safeErr
      }));
      return { ok: false, error: safeErr };
    });
    // V27.2: Drive chạy sau cùng và biết các việc trước đã gọi mạng bao nhiêu lần, để cả lượt không vượt giới hạn của Cloudflare.
    const deps = withCallCount();
    const promise = Promise.all([
      runTask("eod", () => runScheduledEod(event, env, deps)),
      runTask("backup", () => runScheduledBackup(event, env, deps)),
      runTask("error_digest", () => runScheduledClientErrorDigest(event, env, deps)),
      runTask("backup_watch", () => runScheduledBackupWatch(event, env, deps)),
      runTask("cleanup", () => runScheduledCleanup(event, env, deps))
    ]).then(async done => [...done, await runTask("drive", () => runScheduledDrive(event, env, deps))]);
    if (ctx && typeof ctx.waitUntil === "function") ctx.waitUntil(promise);
    return promise;
  }
};
