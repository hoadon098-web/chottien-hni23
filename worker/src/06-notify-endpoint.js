// POST /api/notify: gửi thông báo từ app, chống gửi trùng, giới hạn NV.
// Phần của Cloudflare Worker Gateway (worker/src/index.js là điểm vào). wrangler deploy thẳng từ worker/src/index.js; build.py gom bản worker/hni23-gateway.js (không commit) cho unit test.
import { NOTIFY_MAX_ATTEMPTS, progressOf, resumeFrom, textFingerprint } from "./07d-notify-resume.js";
import { getNowMs, jsonResponse, sanitizeSafeKey } from "./01-config-http.js";
import { rtdbRequest, rtdbRequestWithMeta, unwrapRtdbPayload } from "./02-google-auth-rtdb.js";
import { ADMIN_ROLES, verifyGatewayCaller } from "./03-caller-auth.js";
import { dispatchToChannels, getEffectiveChannelConfig } from "./04-notify-channels.js";

const STAFF_NOTIFY_WINDOW_MS = 3600000;
const STAFF_NOTIFY_MAX_PER_WINDOW = 30;
const MAX_RATE_CAS_ATTEMPTS = 35;
const NOTIFY_PENDING_TTL_MS = 60000;
const MAX_DEDUPE_CAS_ATTEMPTS = 6;

// Giới hạn số thông báo mỗi Nhân viên gửi qua Worker trong 1 giờ (chống spam nhóm Telegram / Zalo).
// Bộ đếm lưu ở stores/$storeId/notifyRate/$uid; Rules không mở nhánh này cho trình duyệt nên chỉ Worker đọc/ghi được.
/**
 * @param {WorkerEnv} env
 * @param {any} auth
 * @param {WorkerDeps} [deps]
 */
async function checkStaffNotifyRate(env, auth, deps) {
  const nowMs = getNowMs(deps);
  const ratePath = `stores/${auth.storeId}/notifyRate/${auth.uid}`;
  for (let attempt = 0; attempt < MAX_RATE_CAS_ATTEMPTS; attempt++) {
    const meta = await rtdbRequestWithMeta(env, auth.accessToken, ratePath, { etag: true }, deps);
    const prev = meta.data;
    const windowStart = Number(prev && prev.windowStart) || 0;
    const count = Number(prev && prev.count) || 0;
    const inWindow = windowStart > 0 && nowMs - windowStart < STAFF_NOTIFY_WINDOW_MS;
    if (inWindow && count >= STAFF_NOTIFY_MAX_PER_WINDOW) return true;
    const next = inWindow ? { windowStart, count: count + 1 } : { windowStart: nowMs, count: 1 };
    try {
      await rtdbRequestWithMeta(env, auth.accessToken, ratePath, {
        method: "PUT",
        body: next,
        ...(meta.etag ? { ifMatch: meta.etag, etag: true } : {})
      }, deps);
      return false;
    } catch (e) {
      if (e && (e.status === 412 || e.code === "RTDB_ETAG_MISMATCH")) continue;
      throw e;
    }
  }
  return true;
}

// V15.5: khóa chống trùng do Worker tự dùng (Cron tổng kết, nhắc ca 1, báo cáo tuần, R2).
// Người gọi /api/notify không được dùng các khóa này: trước đây NV gửi dedupeKey "cron_eod_YYYY_M_dD"
// là Worker ghi notifySent đúng khóa đó -> báo cáo cuối ngày thật bị bỏ qua (ALREADY_SENT).
// NV cũng không được dùng khóa "eod_lock_…" của máy Quản lý (tin khóa sổ cuối ngày).
const RESERVED_NOTIFY_KEY_PREFIXES = ["cron_", "r2_", "drive_fail_"];
const STAFF_RESERVED_NOTIFY_KEY_PREFIXES = ["eod_lock_"];
export function isReservedNotifyDedupeKey(key, isStaffCaller) {
  const k = String(key || "").toLowerCase();
  if (!k) return false;
  if (RESERVED_NOTIFY_KEY_PREFIXES.some(p => k.startsWith(p))) return true;
  return !!isStaffCaller && STAFF_RESERVED_NOTIFY_KEY_PREFIXES.some(p => k.startsWith(p));
}

/**
 * Nơi nhận tin trả về cho người gọi. Nhân viên chỉ biết kênh nào gửi được hay lỗi gì: mã nhóm Telegram và địa chỉ Webhook Zalo
 * là cấu hình của Quản lý (nhánh notifySecrets Nhân viên không đọc được).
 * @param {unknown} list @param {boolean} isStaffCaller
 */
function channelsForCaller(list, isStaffCaller) {
  const rows = Array.isArray(list) ? list : [];
  return isStaffCaller ? rows.map((r) => { const { target: _target, key: _key, ...rest } = r || {}; return rest; }) : rows;
}

/**
 * @param {Request} request
 * @param {WorkerEnv} env
 * @param {WorkerDeps} [deps]
 */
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

  const dedupePath = dedupeKey ? `stores/${auth.storeId}/notifySent/${dedupeKey}` : "";
  const nowMs = getNowMs(deps);
  let claimed = false;
  let claimEtag = "";
  /** @type {{ progress: import("./07d-notify-resume.js").NotifyProgress, attempts: number } | null} */
  let partial = null;

  if (dedupeKey && !allowForce) {
    for (let attempt = 0; attempt < MAX_DEDUPE_CAS_ATTEMPTS; attempt++) {
      const meta = await rtdbRequestWithMeta(env, auth.accessToken, dedupePath, { etag: true }, deps);
      const prev = meta.data;
      if (prev && prev.ok) {
        return jsonResponse({
          ok: true,
          deduped: true,
          dedupeKey,
          sentAt: prev.sentAt || null,
          channels: channelsForCaller(prev.channels, isStaffCaller)
        }, 200, request, env);
      }
      if (prev && prev.pending === true) {
        const pendingAt = Number(prev.pendingAt) || 0;
        if (pendingAt > 0 && nowMs - pendingAt < NOTIFY_PENDING_TTL_MS) {
          return jsonResponse({
            ok: true,
            deduped: true,
            pending: true,
            dedupeKey,
            sentAt: null,
            channels: []
          }, 200, request, env);
        }
      }
      // V27.3: lần trước mới có 1 số nơi nhận được tin -> lần này chỉ gửi tiếp nơi còn thiếu.
      partial = prev && prev.progress ? { progress: prev.progress, attempts: Number(prev.attempts) || 0 } : null;
      const claimToken = crypto.randomUUID();
      const claimBody = {
        ...(partial || {}),
        ok: false,
        pending: true,
        pendingAt: nowMs,
        claimToken,
        eventType: String(body.eventType || "custom"),
        by: auth.email || auth.uid
      };
      try {
        const putRes = await rtdbRequestWithMeta(env, auth.accessToken, dedupePath, {
          method: "PUT",
          body: claimBody,
          ...(meta.etag ? { ifMatch: meta.etag, etag: true } : {})
        }, deps);
        claimed = true;
        claimEtag = putRes.etag || "";
        break;
      } catch (e) {
        if (e && (e.status === 412 || e.code === "RTDB_ETAG_MISMATCH")) continue;
        throw e;
      }
    }
    if (!claimed) {
      return jsonResponse({
        ok: true,
        deduped: true,
        pending: true,
        dedupeKey,
        sentAt: null,
        channels: []
      }, 200, request, env);
    }
  }

  const releasePendingClaim = async () => {
    if (!claimed) return;
    await rtdbRequestWithMeta(env, auth.accessToken, dedupePath, {
      ...(partial ? { method: "PUT", body: { ok: false, partial: true, ...partial, markedAt: new Date(nowMs).toISOString() } } : { method: "DELETE" }),
      ...(claimEtag ? { ifMatch: claimEtag } : {})
    }, deps).catch(() => {});
  };

  let results;
  let nowIso;
  try {
    if (isStaffCaller) {
      const limited = await checkStaffNotifyRate(env, auth, deps);
      if (limited) {
        await releasePendingClaim();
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
    nowIso = new Date(getNowMs(deps)).toISOString();
    results = await dispatchToChannels(channelCfg, {
      storeId: auth.storeId,
      storeName: String(body.storeName || (pubCfg && pubCfg.storeName) || auth.storeId),
      eventType: String(body.eventType || "custom"),
      title: String(body.title || ""),
      text,
      channels: body.channels,
      resume: resumeFrom(partial, textFingerprint(text)),
      sentAt: nowIso,
      extra: body.meta || null
    }, deps);
  } catch (e) {
    await releasePendingClaim();
    throw e;
  }

  if (!results.length) {
    await releasePendingClaim();
    return jsonResponse({
      ok: false,
      error: "NO_NOTIFY_CHANNELS",
      message: "Chưa cấu hình kênh Telegram hoặc Zalo trên Worker / Cửa hàng."
    }, 400, request, env);
  }

  const anyOk = results.some(r => r.ok);
  const attempts = (partial ? partial.attempts : 0) + 1;
  // Chỉ coi là xong khi mọi nơi đã nhận (hoặc đã thử quá nhiều lần mà 1 nơi vẫn hỏng).
  const isPartial = Boolean(dedupeKey && claimed && anyOk && !results.every(r => r.ok) && attempts < NOTIFY_MAX_ATTEMPTS);
  if (isPartial) {
    partial = { progress: progressOf(results, textFingerprint(text)), attempts };
    await releasePendingClaim();
  } else if (dedupeKey && anyOk) {
    await rtdbRequestWithMeta(env, auth.accessToken, dedupePath, {
      method: "PUT",
      ...(claimed && claimEtag ? { ifMatch: claimEtag } : {}),
      body: {
        ok: true,
        eventType: String(body.eventType || "custom"),
        by: auth.email || auth.uid,
        sentAt: nowIso,
        channels: results
      }
    }, deps).catch(() => {});
  } else if (claimed) {
    await releasePendingClaim();
  }

  return jsonResponse({
    ok: anyOk,
    ...(isPartial ? { partial: true } : {}),
    deduped: false,
    dedupeKey: dedupeKey || null,
    channels: channelsForCaller(results, isStaffCaller),
    sentAt: nowIso
  }, anyOk ? 200 : 502, request, env);
}
