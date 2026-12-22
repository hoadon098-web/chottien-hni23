// V21.2: Cron tóm tắt "Lỗi trên các máy" (stores/<id>/clientErrors) gửi Telegram / Zalo mỗi sáng.
// Phần của Cloudflare Worker Gateway (worker/src/index.js là điểm vào). wrangler deploy thẳng từ worker/src/index.js; build.py gom bản worker/hni23-gateway.js (không commit) cho unit test.
// Chỉ chạy khi Quản lý bật "errorDigest" trong Cấu hình Gateway (mặc định TẮT) và chỉ gửi khi 24 giờ qua có lỗi.
// Mỗi ngày gửi tối đa 1 lần (notifySent/cron_err_<năm>_<tháng>_d<ngày>), thử lại tới 12:00 nếu gửi lỗi.
import { getNowMs, getProjectId } from "./01-config-http.js";
import { getDbBaseUrl, getGoogleAccessToken, rtdbRequest, unwrapRtdbPayload } from "./02-google-auth-rtdb.js";
import { dispatchToChannels, getEffectiveChannelConfig } from "./04-notify-channels.js";
import { discoverCronStoreIds, getVietnamDateParts } from "./07-cron-eod.js";
import { applyNotifyScheduleV2 } from "./08-cron-weekly-remind.js";

export const ERROR_DIGEST_FROM_MIN_VN = 8 * 60;
export const ERROR_DIGEST_UNTIL_MIN_VN = 12 * 60;
export const ERROR_DIGEST_WINDOW_MS = 24 * 3600 * 1000;
export const ERROR_DIGEST_MAX_GROUPS = 8;

/** Ẩn phần tên trước @ của email (chỉ giữ 3 ký tự đầu) để tin nhắn nhóm không lộ địa chỉ đầy đủ. @param {unknown} email */
export function maskEmail(email) {
  const s = String(email || "").trim();
  const at = s.indexOf("@");
  if (at <= 0) return s.slice(0, 3) + (s.length > 3 ? "…" : "");
  return s.slice(0, Math.min(3, at)) + "…";
}

/**
 * Gộp các lỗi giống nhau (cùng nội dung + vị trí) trong khoảng [sinceMs, untilMs], mới nhất trước.
 * @param {unknown} raw nhánh clientErrors đọc từ RTDB ({ <pushKey>: { ts, msg, where, by, ver, role } })
 * @param {number} sinceMs
 * @param {number} untilMs
 */
export function groupClientErrorsForDigest(raw, sinceMs, untilMs) {
  /** @type {Map<string, { msg: string, where: string, count: number, last: number, users: Set<string>, vers: Set<string> }>} */
  const map = new Map();
  const rows = raw && typeof raw === "object" ? Object.values(raw) : [];
  for (const r of rows) {
    if (!r || typeof r !== "object") continue;
    const ts = Number(r.ts) || Number(r.at) || 0;
    if (!ts || ts < sinceMs || ts > untilMs) continue;
    const msg = String(r.msg || "").slice(0, 300);
    if (!msg) continue;
    const where = String(r.where || "").slice(0, 200);
    const k = `${msg}|${where}`;
    const g = map.get(k) || { msg, where, count: 0, last: 0, users: new Set(), vers: new Set() };
    g.count++;
    g.last = Math.max(g.last, ts);
    if (r.by) g.users.add(maskEmail(r.by));
    if (r.ver) g.vers.add(String(r.ver).slice(0, 20));
    map.set(k, g);
  }
  return Array.from(map.values()).sort((a, b) => (b.count - a.count) || (b.last - a.last));
}

/**
 * @param {{ storeName: string, dateStr: string, groups: ReturnType<typeof groupClientErrorsForDigest> }} opts
 */
export function buildClientErrorDigestText({ storeName, dateStr, groups }) {
  const total = groups.reduce((s, g) => s + g.count, 0);
  const lines = [
    `🐞 LỖI TRÊN CÁC MÁY — ${storeName}`,
    `24 giờ tới sáng ${dateStr}: ${total} lần, ${groups.length} loại lỗi.`,
    ""
  ];
  groups.slice(0, ERROR_DIGEST_MAX_GROUPS).forEach((g, i) => {
    const vn = getVietnamDateParts(g.last);
    const lastStr = `${String(vn.hour).padStart(2, "0")}:${String(vn.minute).padStart(2, "0")} ${String(vn.day).padStart(2, "0")}/${String(vn.month).padStart(2, "0")}`;
    lines.push(`${i + 1}. ${g.msg} (${g.count} lần, gần nhất ${lastStr})`);
    if (g.where) lines.push(`   Vị trí: ${g.where}`);
    const who = Array.from(g.users).slice(0, 4).join(", ");
    const vers = Array.from(g.vers).slice(0, 3).join(", ");
    if (who || vers) lines.push(`   Máy: ${who || "?"}${vers ? ` • bản ${vers}` : ""}`);
  });
  if (groups.length > ERROR_DIGEST_MAX_GROUPS) lines.push(`… và ${groups.length - ERROR_DIGEST_MAX_GROUPS} loại lỗi khác.`);
  lines.push("", "Xem đủ chi tiết: app → ☁️ Cloud → 🐞 Lỗi trên các máy.");
  return lines.join("\n");
}

/**
 * @param {{ env: WorkerEnv, accessToken: string, storeId: string, vn: any, nowMs: number, deps?: WorkerDeps }} opts
 */
export async function runClientErrorDigestForStore({ env, accessToken, storeId, vn, nowMs, deps }) {
  const rawSecPub = await rtdbRequest(env, accessToken, `stores/${storeId}/securityPublic`, null, deps).catch(() => null);
  const secPub = unwrapRtdbPayload(rawSecPub);
  const pubCfg = applyNotifyScheduleV2((secPub && secPub.gatewayCfg) || (rawSecPub && rawSecPub.gatewayCfg) || null);
  if (!pubCfg || !pubCfg.notifyEnabled || pubCfg.errorDigest !== true) return { storeId, skipped: "DISABLED" };
  const dedupeKey = `cron_err_${vn.year}_${vn.month}_d${vn.day}`;
  const alreadySent = await rtdbRequest(env, accessToken, `stores/${storeId}/notifySent/${dedupeKey}`, null, deps).catch(() => null);
  if (alreadySent && alreadySent.ok) return { storeId, skipped: "ALREADY_SENT", dedupeKey };
  const raw = await rtdbRequest(env, accessToken, `stores/${storeId}/clientErrors`, null, deps);
  const groups = groupClientErrorsForDigest(raw, nowMs - ERROR_DIGEST_WINDOW_MS, nowMs);
  if (!groups.length) {
    // Không có lỗi: ghi dấu đã xét để các lượt Cron sau trong buổi sáng không đọc lại.
    await rtdbRequest(env, accessToken, `stores/${storeId}/notifySent/${dedupeKey}`, {
      method: "PUT", body: { ok: true, eventType: "client_error_digest", by: "worker-cron", sentAt: new Date(nowMs).toISOString(), empty: true }
    }, deps).catch(() => {});
    return { storeId, skipped: "NO_ERRORS", dedupeKey };
  }
  const storeName = String(pubCfg.storeName || storeId);
  const dateStr = `${String(vn.day).padStart(2, "0")}/${String(vn.month).padStart(2, "0")}/${vn.year}`;
  const secCfg = await rtdbRequest(env, accessToken, `stores/${storeId}/notifySecrets`, null, deps).catch(() => null);
  const text = buildClientErrorDigestText({ storeName, dateStr, groups });
  const results = await dispatchToChannels(getEffectiveChannelConfig(env, pubCfg, secCfg), {
    storeId, storeName, eventType: "client_error_digest", title: `Lỗi trên các máy ${dateStr}`, text, sentAt: new Date(nowMs).toISOString()
  }, deps);
  const anyOk = results.some(r => r.ok);
  if (anyOk) {
    await rtdbRequest(env, accessToken, `stores/${storeId}/notifySent/${dedupeKey}`, {
      method: "PUT", body: { ok: true, eventType: "client_error_digest", by: "worker-cron", sentAt: new Date(nowMs).toISOString(), groups: groups.length, channels: results.map(r => ({ channel: r.channel, ok: r.ok, error: r.error || "" })) }
    }, deps).catch(() => {});
  }
  return { storeId, ok: anyOk, dedupeKey, groups: groups.length, channels: results };
}

/**
 * Chạy trong scheduled() (Cron 15 phút/lần) song song với tổng kết cuối ngày; chỉ làm việc từ 08:00 tới 12:00 giờ VN.
 * @param {unknown} event @param {WorkerEnv} env @param {WorkerDeps} [deps]
 */
export async function runScheduledClientErrorDigest(event, env, deps) {
  const hasSA = Boolean(getProjectId(env) && env && env.FIREBASE_CLIENT_EMAIL && env.FIREBASE_PRIVATE_KEY && getDbBaseUrl(env));
  if (!hasSA) return { ok: false, skipped: "NO_SERVICE_ACCOUNT" };
  const nowMs = getNowMs(deps);
  const vn = getVietnamDateParts(nowMs);
  const nowMin = vn.hour * 60 + vn.minute;
  if (nowMin < ERROR_DIGEST_FROM_MIN_VN || nowMin >= ERROR_DIGEST_UNTIL_MIN_VN) return { ok: true, skipped: "OUTSIDE_WINDOW" };
  const accessToken = await getGoogleAccessToken(env, deps);
  const storeIds = await discoverCronStoreIds(env, accessToken, deps);
  const processed = [];
  for (const storeId of storeIds) {
    try {
      processed.push(await runClientErrorDigestForStore({ env, accessToken, storeId, vn, nowMs, deps }));
    } catch (e) {
      processed.push({ storeId, ok: false, error: String((e && e.message) || e).slice(0, 200) });
    }
  }
  return { ok: processed.every(p => p.ok !== false), processed };
}
