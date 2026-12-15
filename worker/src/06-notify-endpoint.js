// POST /api/notify: gửi thông báo từ app, chống gửi trùng, giới hạn NV.
// Phần của Cloudflare Worker Gateway (worker/src/index.js là điểm vào). File deploy worker/hni23-gateway.js do build.py gom lại.
import { getNowMs, jsonResponse, sanitizeSafeKey } from "./01-config-http.js";
import { rtdbRequest, unwrapRtdbPayload } from "./02-google-auth-rtdb.js";
import { ADMIN_ROLES, verifyGatewayCaller } from "./03-caller-auth.js";
import { dispatchToChannels, getEffectiveChannelConfig } from "./04-notify-channels.js";

const STAFF_NOTIFY_WINDOW_MS = 3600000;
const STAFF_NOTIFY_MAX_PER_WINDOW = 30;

// Giới hạn số thông báo mỗi Nhân viên gửi qua Worker trong 1 giờ (chống spam nhóm Telegram / Zalo).
// Bộ đếm lưu ở stores/$storeId/notifyRate/$uid; Rules không mở nhánh này cho trình duyệt nên chỉ Worker đọc/ghi được.
async function checkStaffNotifyRate(env, auth, deps) {
  const nowMs = getNowMs(deps);
  const ratePath = `stores/${auth.storeId}/notifyRate/${auth.uid}`;
  const prev = await rtdbRequest(env, auth.accessToken, ratePath, null, deps).catch(() => null);
  const windowStart = Number(prev && prev.windowStart) || 0;
  const count = Number(prev && prev.count) || 0;
  const inWindow = windowStart > 0 && nowMs - windowStart < STAFF_NOTIFY_WINDOW_MS;
  if (inWindow && count >= STAFF_NOTIFY_MAX_PER_WINDOW) return true;
  const next = inWindow ? { windowStart, count: count + 1 } : { windowStart: nowMs, count: 1 };
  await rtdbRequest(env, auth.accessToken, ratePath, { method: "PUT", body: next }, deps).catch(() => {});
  return false;
}

// V15.5: khóa chống trùng do Worker tự dùng (Cron tổng kết, nhắc ca 1, báo cáo tuần, R2).
// Người gọi /api/notify không được dùng các khóa này: trước đây NV gửi dedupeKey "cron_eod_YYYY_M_dD"
// là Worker ghi notifySent đúng khóa đó -> báo cáo cuối ngày thật bị bỏ qua (ALREADY_SENT).
// NV cũng không được dùng khóa "eod_lock_…" của máy Quản lý (tin khóa sổ cuối ngày).
const RESERVED_NOTIFY_KEY_PREFIXES = ["cron_", "r2_"];
const STAFF_RESERVED_NOTIFY_KEY_PREFIXES = ["eod_lock_"];
export function isReservedNotifyDedupeKey(key, isStaffCaller) {
  const k = String(key || "").toLowerCase();
  if (!k) return false;
  if (RESERVED_NOTIFY_KEY_PREFIXES.some(p => k.startsWith(p))) return true;
  return !!isStaffCaller && STAFF_RESERVED_NOTIFY_KEY_PREFIXES.some(p => k.startsWith(p));
}

export async function handleNotify(request, env, deps) {
  const body = await request.json().catch(() => null);
  if (!body || typeof body !== "object") {
    return jsonResponse({ ok: false, error: "INVALID_JSON", message: "Body JSON không hợp lệ." }, 400, request, env);
  }
  const auth = await verifyGatewayCaller(request, env, body.storeId, ["region", "admin", "manager", "staff"], deps);
  if (!auth.ok) return jsonResponse(auth, auth.status, request, env);

  const text = String(body.text || "").trim();
  if (!text || text.length > 4096) {
    return jsonResponse({ ok: false, error: "INVALID_TEXT", message: "Nội dung thông báo rỗng hoặc vượt quá 4096 ký tự." }, 400, request, env);
  }

  const isStaffCaller = !ADMIN_ROLES.includes(auth.role) && auth.role !== "manager";
  // Chỉ Quản lý / Admin được gửi lại bỏ qua chống trùng (force). Nhân viên luôn bị chống trùng và giới hạn tần suất.
  const allowForce = body.force === true && !isStaffCaller;
  const dedupeKey = sanitizeSafeKey(body.dedupeKey);
  if (dedupeKey && isReservedNotifyDedupeKey(dedupeKey, isStaffCaller)) {
    return jsonResponse({
      ok: false,
      error: "RESERVED_DEDUPE_KEY",
      message: "Khóa chống trùng này dành riêng cho báo cáo tự động của hệ thống."
    }, 400, request, env);
  }
  if (dedupeKey && !allowForce) {
    const prev = await rtdbRequest(env, auth.accessToken, `stores/${auth.storeId}/notifySent/${dedupeKey}`, null, deps).catch(() => null);
    if (prev && prev.ok) {
      return jsonResponse({
        ok: true,
        deduped: true,
        dedupeKey,
        sentAt: prev.sentAt || null,
        channels: prev.channels || []
      }, 200, request, env);
    }
  }

  if (isStaffCaller) {
    const limited = await checkStaffNotifyRate(env, auth, deps);
    if (limited) {
      return jsonResponse({
        ok: false,
        error: "RATE_LIMITED",
        message: `Bạn đã gửi quá ${STAFF_NOTIFY_MAX_PER_WINDOW} thông báo trong 1 giờ. Vui lòng thử lại sau.`
      }, 429, request, env);
    }
  }

  const [rawSecPub, secCfg] = await Promise.all([
    rtdbRequest(env, auth.accessToken, `stores/${auth.storeId}/securityPublic`, null, deps).catch(() => null),
    rtdbRequest(env, auth.accessToken, `stores/${auth.storeId}/notifySecrets`, null, deps).catch(() => null)
  ]);
  const secPub = unwrapRtdbPayload(rawSecPub);
  const pubCfg = (secPub && secPub.gatewayCfg) || (rawSecPub && rawSecPub.gatewayCfg) || null;

  const channelCfg = getEffectiveChannelConfig(env, pubCfg, secCfg);
  const nowIso = new Date(getNowMs(deps)).toISOString();
  const results = await dispatchToChannels(channelCfg, {
    storeId: auth.storeId,
    storeName: String(body.storeName || (pubCfg && pubCfg.storeName) || auth.storeId),
    eventType: String(body.eventType || "custom"),
    title: String(body.title || ""),
    text,
    channels: body.channels,
    sentAt: nowIso,
    extra: body.meta || null
  }, deps);

  if (!results.length) {
    return jsonResponse({
      ok: false,
      error: "NO_NOTIFY_CHANNELS",
      message: "Chưa cấu hình kênh Telegram hoặc Zalo trên Worker / Cửa hàng."
    }, 400, request, env);
  }

  const anyOk = results.some(r => r.ok);
  if (dedupeKey && anyOk) {
    await rtdbRequest(env, auth.accessToken, `stores/${auth.storeId}/notifySent/${dedupeKey}`, {
      method: "PUT",
      body: {
        ok: true,
        eventType: String(body.eventType || "custom"),
        by: auth.email || auth.uid,
        sentAt: nowIso,
        channels: results
      }
    }, deps).catch(() => {});
  }

  return jsonResponse({
    ok: anyOk,
    deduped: false,
    dedupeKey: dedupeKey || null,
    channels: results,
    sentAt: nowIso
  }, anyOk ? 200 : 502, request, env);
}
