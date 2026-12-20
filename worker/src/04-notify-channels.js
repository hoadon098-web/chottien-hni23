// Kênh thông báo Telegram / Zalo: cấu hình, chia tin dài, gửi có thử lại.
// Phần của Cloudflare Worker Gateway (worker/src/index.js là điểm vào). wrangler deploy thẳng từ worker/src/index.js; build.py gom bản worker/hni23-gateway.js (không commit) cho unit test.
import { getFetch } from "./01-config-http.js";

function isHttpsUrl(raw) {
  try {
    const u = new URL(String(raw || ""));
    return u.protocol === "https:" && !!u.hostname;
  } catch {
    return false;
  }
}

/**
 * @param {WorkerEnv} env
 * @param {any} [storeGatewayCfg]
 * @param {any} [storeSecrets]
 */
export function getEffectiveChannelConfig(env, storeGatewayCfg, storeSecrets) {
  const pub = (storeGatewayCfg && typeof storeGatewayCfg === "object") ? storeGatewayCfg : {};
  const sec = (storeSecrets && typeof storeSecrets === "object") ? storeSecrets : {};

  const tgBotToken = String((env && env.TELEGRAM_BOT_TOKEN) || sec.tgBotToken || "").trim();
  // V13.3: Chat ID Quản lý cài trong app được ưu tiên (VD đổi từ nhóm sang chat riêng); TELEGRAM_CHAT_ID trên Worker chỉ là dự phòng.
  const tgChatId = String(sec.tgChatId || pub.tgChatId || (env && env.TELEGRAM_CHAT_ID) || "").trim();

  const zaloBotToken = String((env && env.ZALO_BOT_TOKEN) || sec.zaloBotToken || "").trim();
  const zaloChatId = String((env && env.ZALO_CHAT_ID) || sec.zaloChatId || pub.zaloChatId || "").trim();
  const zaloMode = String((env && env.ZALO_MODE) || pub.zaloMode || sec.zaloMode || "oa").trim().toLowerCase();
  // Secret của Worker (env.ZALO_WEBHOOK_SECRET) CHỈ gửi kèm URL webhook cũng cấu hình trên Worker.
  // URL do cửa hàng tự điền (Quản lý sửa được) chỉ dùng secret của cửa hàng và bắt buộc HTTPS,
  // tránh việc đổi URL để lấy secret của Worker.
  const envWebhookUrl = String((env && env.ZALO_WEBHOOK_URL) || "").trim();
  let zaloWebhookUrl = "";
  let zaloWebhookSecret = "";
  if (envWebhookUrl) {
    zaloWebhookUrl = envWebhookUrl;
    zaloWebhookSecret = String((env && env.ZALO_WEBHOOK_SECRET) || sec.zaloWebhookSecret || "").trim();
  } else {
    const storeUrl = String(sec.zaloWebhookUrl || pub.zaloWebhookUrl || "").trim();
    if (isHttpsUrl(storeUrl)) {
      zaloWebhookUrl = storeUrl;
      zaloWebhookSecret = String(sec.zaloWebhookSecret || "").trim();
    }
  }

  return {
    tgBotToken,
    tgChatId,
    zaloBotToken,
    zaloChatId,
    zaloMode,
    zaloWebhookUrl,
    zaloWebhookSecret
  };
}

// V14.0: tin dài hơn giới hạn 4096 ký tự của Telegram được chia thành nhiều tin theo dòng (trước đây bị cắt mất phần cuối).
export const TG_MAX_MSG_CHARS = 4096;
export const TG_MAX_TOTAL_CHARS = TG_MAX_MSG_CHARS * 4;
// V14.2: tin quá dài (vượt tổng 4 tin) không còn bị cắt im lặng: cuối tin ghi rõ còn nữa.
export const TG_TRUNCATED_NOTE = "\n… (còn nữa — xem đầy đủ trong app)";
export function capNotifyText(text, maxTotal) {
  const src = String(text || "");
  const max = Math.max(200, Number(maxTotal) || TG_MAX_TOTAL_CHARS);
  if (src.length <= max) return src;
  const cut = src.slice(0, max - TG_TRUNCATED_NOTE.length);
  const nl = cut.lastIndexOf("\n");
  return (nl > max * 0.8 ? cut.slice(0, nl) : cut) + TG_TRUNCATED_NOTE;
}
export function splitTelegramText(text, maxLen) {
  const max = Math.max(200, Number(maxLen) || TG_MAX_MSG_CHARS);
  const src = capNotifyText(text, TG_MAX_TOTAL_CHARS);
  if (src.length <= max) return [src];
  const parts = [];
  let cur = "";
  for (let line of src.split("\n")) {
    while (line.length > max) {
      if (cur) { parts.push(cur); cur = ""; }
      parts.push(line.slice(0, max));
      line = line.slice(max);
    }
    const next = cur ? cur + "\n" + line : line;
    if (next.length > max) { parts.push(cur); cur = line; } else cur = next;
  }
  if (cur) parts.push(cur);
  if (parts.length > 1) {
    const n = parts.length;
    return parts.map((p, i) => {
      const tag = `(${i + 1}/${n}) `;
      return (p.length + tag.length <= max) ? tag + p : p;
    });
  }
  return parts;
}

export function buildTelegramPayload(chatId, text) {
  return {
    chat_id: String(chatId).trim(),
    text: String(text || "").slice(0, 4096),
    disable_web_page_preview: true
  };
}

const ZALO_MAX_MSG_CHARS = 2000;
export function buildZaloPayloads(cfg, meta) {
  const reqs = [];
  const text = String((meta && meta.text) || "").slice(0, ZALO_MAX_MSG_CHARS);
  if (cfg.zaloBotToken && cfg.zaloChatId) {
    const ids = cfg.zaloChatId.split(",").map(s => s.trim()).filter(Boolean);
    ids.forEach(cid => {
      if (cfg.zaloMode === "bot") {
        reqs.push({
          channel: "zalo_bot",
          target: cid,
          url: `https://bot-api.zapps.me/bot${encodeURIComponent(cfg.zaloBotToken)}/sendMessage`,
          headers: { "Content-Type": "application/json" },
          body: { chat_id: cid, text }
        });
      } else {
        reqs.push({
          channel: "zalo_oa",
          target: cid,
          url: "https://openapi.zalo.me/v3.0/oa/message/cs",
          headers: {
            "Content-Type": "application/json",
            "access_token": cfg.zaloBotToken
          },
          body: { recipient: { user_id: cid }, message: { text } }
        });
      }
    });
  }
  if (cfg.zaloWebhookUrl) {
    const headers = { "Content-Type": "application/json" };
    if (cfg.zaloWebhookSecret) headers["X-Webhook-Secret"] = cfg.zaloWebhookSecret;
    reqs.push({
      channel: "zalo_webhook",
      target: cfg.zaloWebhookUrl,
      url: cfg.zaloWebhookUrl,
      headers,
      body: {
        storeId: (meta && meta.storeId) || "",
        storeName: (meta && meta.storeName) || "",
        eventType: (meta && meta.eventType) || "custom",
        title: (meta && meta.title) || "",
        text: String((meta && meta.text) || ""),
        sentAt: (meta && meta.sentAt) || new Date().toISOString(),
        extra: (meta && meta.extra) || null
      }
    });
  }
  return reqs;
}

// V14.2: chờ khi Telegram báo "gửi quá nhanh" (429, retry_after) / lỗi tạm thời, thử lại tối đa 2 lần.
const NOTIFY_RETRY_MAX_WAIT_S = 8;
let notifySleepOverride = null;
export function setNotifySleepForTest(fn) { notifySleepOverride = typeof fn === "function" ? fn : null; }
async function notifySleep(deps, ms) {
  if (deps && typeof deps.sleep === "function") return deps.sleep(ms);
  if (notifySleepOverride) return notifySleepOverride(ms);
  return new Promise(r => setTimeout(r, ms));
}
async function postJsonWithRetry(fetchImpl, url, headers, body, deps) {
  let last = { ok: false, error: "Network error", j: {} };
  for (let attempt = 0; attempt < 3; attempt++) {
    let res = null, j = {};
    try {
      res = await fetchImpl(url, { method: "POST", headers, body: JSON.stringify(body) });
      j = await res.json().catch(() => ({}));
    } catch (e) {
      last = { ok: false, error: (e && e.message) || "Network error", j: {} };
      if (attempt < 2) { await notifySleep(deps, 1000 * (attempt + 1)); continue; }
      return last;
    }
    last = { ok: res.ok, status: res.status, j, error: "" };
    if (res.ok) return last;
    const retryAfter = Number(j && j.parameters && j.parameters.retry_after) || 0;
    const transient = res.status === 429 || res.status >= 500;
    if (!transient || attempt >= 2) return last;
    const waitS = res.status === 429 ? (retryAfter || 1) : attempt + 1;
    if (waitS > NOTIFY_RETRY_MAX_WAIT_S) return last;
    await notifySleep(deps, waitS * 1000);
  }
  return last;
}

// payloadMeta.resume = { "telegram:<chatId>": số phần đã gửi | "done", ... } -> chỉ gửi tiếp phần còn thiếu.
// Mỗi kết quả có key / partsSent / partsTotal để lần sau gửi tiếp đúng chỗ, không gửi trùng.
export async function dispatchToChannels(channelCfg, payloadMeta, deps) {
  const fetchImpl = getFetch(deps);
  const results = [];
  const text = String(payloadMeta.text || "").trim();
  const resume = (payloadMeta.resume && typeof payloadMeta.resume === "object") ? payloadMeta.resume : {};
  const wanted = Array.isArray(payloadMeta.channels) && payloadMeta.channels.length
    ? new Set(payloadMeta.channels.map(s => String(s).toLowerCase()))
    : null;

  const sendParts = async (key, parts, sendOne) => {
    const prev = resume[key];
    if (prev === "done") return { key, ok: true, error: "", partsSent: parts.length, partsTotal: parts.length, skipped: true };
    let sent = Math.max(0, Math.min(parts.length, Number(prev) || 0));
    let error = "";
    while (sent < parts.length) {
      const r = await sendOne(parts[sent]);
      if (!r.ok) { error = r.error; break; }
      sent++;
    }
    return { key, ok: sent >= parts.length, error, partsSent: sent, partsTotal: parts.length };
  };

  if (channelCfg.tgBotToken && channelCfg.tgChatId && (!wanted || wanted.has("telegram"))) {
    const chatIds = channelCfg.tgChatId.split(",").map(s => s.trim()).filter(Boolean);
    const tgUrl = `https://api.telegram.org/bot${encodeURIComponent(channelCfg.tgBotToken)}/sendMessage`;
    const parts = splitTelegramText(text);
    for (const cid of chatIds) {
      const r = await sendParts(`telegram:${cid}`, parts, async (part) => {
        const x = await postJsonWithRetry(fetchImpl, tgUrl, { "Content-Type": "application/json" }, buildTelegramPayload(cid, part), deps);
        const ok = x.ok && x.j.ok !== false;
        return { ok, error: ok ? "" : (x.error || (x.j && x.j.description) || `HTTP ${x.status}`) };
      });
      results.push({ channel: "telegram", target: cid, ...r });
    }
  }

  // V14.2: Zalo giới hạn 2.000 ký tự/tin -> chia nhiều tin như Telegram (trước đây bị cắt mất phần cuối).
  const zaloParts = splitTelegramText(text, ZALO_MAX_MSG_CHARS);
  const zaloTemplates = buildZaloPayloads(channelCfg, { ...payloadMeta, text: zaloParts[0] || "" });
  for (const zt of zaloTemplates) {
    if (wanted && !wanted.has("zalo") && !wanted.has(zt.channel)) continue;
    const parts = zt.channel === "zalo_webhook" ? [text] : zaloParts; // webhook nhận nguyên văn như trước
    const r = await sendParts(`${zt.channel}:${zt.target}`, parts, async (part) => {
      const zr = buildZaloPayloads(channelCfg, { ...payloadMeta, text: part }).find(x => x.channel === zt.channel && x.target === zt.target) || zt;
      const x = await postJsonWithRetry(fetchImpl, zr.url, zr.headers, zr.body, deps);
      const j = x.j || {};
      const zaloErr = (j && typeof j.error === "number" && j.error !== 0) ? (j.message || `Zalo code ${j.error}`) : "";
      const ok = !!x.ok && !zaloErr;
      return { ok, error: ok ? "" : (x.error || zaloErr || j.message || `HTTP ${x.status}`) };
    });
    results.push({ channel: zt.channel, target: zt.target, ...r });
  }

  return results;
}
