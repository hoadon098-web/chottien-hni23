/**
 * HNI23 Cloudflare Worker Gateway (V19.2)
 * Zero-dependency ES Module — runs on Cloudflare Workers & Node 22 tests.
 *
 * Tính năng:
 *  1) GET  /api/health                — Kiểm tra trạng thái Worker & cấu hình kênh.
 *  2) POST /api/admin/create-user     — Tạo tài khoản Firebase Auth không cần mở Console (chỉ Admin store).
 *  3) POST /api/admin/reset-password  — Đặt lại mật khẩu trực tiếp theo UID/email + cờ mustChangePw (chỉ Admin store).
 *  4) POST /api/notify                — Gửi thông báo Telegram / Zalo OA / Zalo Webhook có chống gửi trùng (dedupeKey).
 *     POST /api/admin/telegram-webhook — Bật lệnh tra cứu trong Telegram (/menu bảng nút, /nv, /ngay, /chuachot, /lech, /tongthang).
 *     POST /api/telegram/webhook/<id>  — Telegram gửi lệnh tới đây (kiểm tra secret_token + Chat ID được phép).
 *  5) scheduled() Cron Trigger        — Tự động tổng kết cuối ngày theo giờ Việt Nam (UTC+7) kèm ghi chú & lý do NV,
 *                                       nhắc sớm (mặc định 21:30) tên NV chưa xác nhận chốt tiền,
 *                                       và sao lưu toàn bộ dữ liệu cửa hàng mỗi đêm lên R2 (khi có binding BACKUP_BUCKET).
 */
// Mã nguồn chia theo chức năng trong worker/src/ (V18.3). File deploy worker/hni23-gateway.js do build.py gom lại bằng esbuild.
import { buildCorsHeaders, getNowMs, getProjectId, jsonResponse } from "./01-config-http.js";
import { getDbBaseUrl } from "./02-google-auth-rtdb.js";
import { handleCreateUser, handleResetPassword } from "./05-admin-users.js";
import { handleNotify } from "./06-notify-endpoint.js";
import { runScheduledEod } from "./07-cron-eod.js";
import { TG_WEBHOOK_PREFIX } from "./09-telegram-texts.js";
import { handleTelegramWebhook, handleTelegramWebhookSetup } from "./10-telegram-bot.js";
import { runScheduledBackup } from "./11-backup-r2.js";

// Các hàm công khai (unit test & app gọi) giữ nguyên như khi Worker còn là 1 file.
export { clearTokenCacheForTest } from "./01-config-http.js";
export { getGoogleAccessToken } from "./02-google-auth-rtdb.js";
export { readIdTokenAuthTimeSec, verifyGatewayCaller } from "./03-caller-auth.js";
export { buildTelegramPayload, buildZaloPayloads, capNotifyText, setNotifySleepForTest, splitTelegramText, TG_TRUNCATED_NOTE } from "./04-notify-channels.js";
export { isReservedNotifyDedupeKey } from "./06-notify-endpoint.js";
export { buildCronEodReportText, buildCronRemindText, listPendingStaff, runScheduledEod, textFingerprint } from "./07-cron-eod.js";
export { applyNotifyScheduleV2, buildCronShift1Text, buildWeeklyReportText } from "./08-cron-weekly-remind.js";
export { buildHd098Text, buildMonthDiffText, buildMonthTotalText, buildStaffDayText, findStaffSlots, listHd098Days, parseDayArg, parseMonthArg, parseTelegramCommand } from "./09-telegram-texts.js";
export { answerTelegramCallback, answerTelegramCommand, buildTgDayPicker, buildTgHd098DayPicker, buildTgMenuKeyboard, buildTgReplyKeyboard, buildTgStaffPicker, handleTelegramWebhook, keyboardActionOf, parseTgLookupIds, TG_KEYBOARD_BUTTONS, TG_READ_FAIL_TEXT } from "./10-telegram-bot.js";
export { backupKeyFor, backupKeysToPrune, buildBackupDrillText, buildQuotaWarnText, quotaLevelReached, runScheduledBackup, sumBucketBytes, verifyBackupRestorable } from "./11-backup-r2.js";

export async function handleGatewayRequest(request, env, ctx, deps) {
  if (request.method === "OPTIONS") {
    return new Response(null, { status: 204, headers: buildCorsHeaders(request, env) });
  }

  const url = new URL(request.url);
  const path = url.pathname.replace(/\/+$/, "") || "/";

  try {
    if (request.method === "GET" && (path === "/api/health" || path === "/health" || path === "/")) {
      return jsonResponse({
        ok: true,
        service: "hni23-gateway",
        version: "V19.2",
        hasServiceAccount: Boolean(getProjectId(env) && env && env.FIREBASE_CLIENT_EMAIL && env.FIREBASE_PRIVATE_KEY),
        hasFirebaseDb: Boolean(getDbBaseUrl(env)),
        // Chỉ là Telegram DỰ PHÒNG cài trên Worker. Từ V13.3 Bot Token / Chat ID cài trong app được ưu tiên
        // (lưu theo từng cửa hàng nên trang /health công khai không đọc tới).
        hasTelegram: Boolean(env && env.TELEGRAM_BOT_TOKEN && env.TELEGRAM_CHAT_ID),
        telegramSource: (env && env.TELEGRAM_BOT_TOKEN && env.TELEGRAM_CHAT_ID) ? "worker_fallback+app" : "app",
        hasZaloBot: Boolean(env && env.ZALO_BOT_TOKEN && env.ZALO_CHAT_ID),
        hasZaloWebhook: Boolean(env && env.ZALO_WEBHOOK_URL),
        hasBackupBucket: Boolean(env && env.BACKUP_BUCKET),
        serverTime: new Date(getNowMs(deps)).toISOString()
      }, 200, request, env);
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
    if (request.method === "POST" && path.startsWith(TG_WEBHOOK_PREFIX)) {
      return await handleTelegramWebhook(request, env, deps, path.slice(TG_WEBHOOK_PREFIX.length));
    }

    return jsonResponse({ ok: false, error: "NOT_FOUND", message: `Endpoint không tồn tại: ${request.method} ${path}` }, 404, request, env);
  } catch (e) {
    return jsonResponse({
      ok: false,
      error: e.code || "GATEWAY_ERROR",
      message: e.message || "Lỗi nội bộ Worker Gateway."
    }, e.status || 500, request, env);
  }
}

export default {
  async fetch(request, env, ctx) {
    return handleGatewayRequest(request, env, ctx);
  },
  async scheduled(event, env, ctx) {
    const promise = Promise.all([
      runScheduledEod(event, env).catch(e => ({ ok: false, error: e.message || String(e) })),
      runScheduledBackup(event, env).catch(e => ({ ok: false, error: e.message || String(e) }))
    ]);
    if (ctx && typeof ctx.waitUntil === "function") ctx.waitUntil(promise);
    return promise;
  }
};
