// Phần 2 của 09-gateway-notify.js (V22.0: tách để mỗi file dưới 450 dòng code). File này chỉ import từ file gốc, file gốc không import ngược lại.
import { onSignal } from "../core/signals.js";
import { getFirebaseAppCheckToken } from "../cloud-sync/02-firebase-sdk-session.js";
import { getCloudAppCheckSiteKey, getCloudStoreId, getSavedCloudConfig } from "../core/cloud-config.js";
import { getMonthKey } from "../core/01-core-dialogs-state.js";
import { lsGet, lsSetStrict, swallow } from "../core/diag.js";
import { isRealStaffAccount, isStaffCloudAccount } from "../core/session-role.js";
import { NOTIFY_QUEUE_MAX_PER_HOUR, NOTIFY_QUEUE_RATE_KEY } from "../pure/app-keys.js";
import { fmt } from "../pure/format-vn.js";
import { fbDb, needDb } from "../state/cloud-sync.js";
import { cloudUser, managerPreviewStaffMode } from "../state/session.js";
import { gwNotifyQueueRef, gwNotifyQueueStoreId, gwProcessedQueueKeys, setGwNotifyQueueRef, setGwNotifyQueueStoreId } from "../state/notify.js";
import { buildStaffCloseNotificationText, getCloudCurrentIdToken, sanitizeNotifySafeKey, sendDirectBrowserNotification } from "./09-gateway-notify.js";
import { getGatewayPublicConfig, normalizeGatewayUrl } from "../core/gateway-config.js";

/** @param {string} storeId @param {HniNotifyOpts} opts */
export async function dispatchDirectFromManagerBrowser(storeId, opts) {
  if (!fbDb || !cloudUser) return { ok: false, error: "NO_CLOUD" };
  const dedupeKey = sanitizeNotifySafeKey(opts.dedupeKey);
  if (dedupeKey && !opts.force) {
    try {
      const prev = (await fbDb.ref(`stores/${storeId}/notifySent/${dedupeKey}`).once("value")).val();
      if (prev && prev.ok) return { ok: true, deduped: true, via: "direct-manager", channels: prev.channels || [] };
    } catch (e) { swallow(e, "09-gateway-notify:364"); }
  }

  const pubCfg = getGatewayPublicConfig();
  let sec = null;
  try { sec = (await fbDb.ref(`stores/${storeId}/notifySecrets`).once("value")).val(); } catch (e) { swallow(e, "09-gateway-notify:369"); }
  const merged = {
    tgBotToken: (sec && sec.tgBotToken) || String(document.getElementById("inpTgBotToken")?.value || "").trim(),
    tgChatId: (sec && sec.tgChatId) || pubCfg.tgChatId || String(document.getElementById("inpTgChatId")?.value || "").trim(),
    zaloWebhookUrl: (sec && sec.zaloWebhookUrl) || pubCfg.zaloWebhookUrl || String(document.getElementById("inpZaloWebhookUrl")?.value || "").trim(),
    zaloWebhookSecret: (sec && sec.zaloWebhookSecret) || String(document.getElementById("inpZaloWebhookSecret")?.value || "").trim()
  };

  const results = await sendDirectBrowserNotification(merged, {
    storeId,
    storeName: pubCfg.storeName || storeId,
    eventType: opts.eventType || "custom",
    title: opts.title || "",
    text: opts.text
  });
  if (!results.length) return { ok: false, error: "NO_NOTIFY_CHANNELS", message: "Chưa cấu hình kênh Telegram hoặc Zalo." };
  const anyOk = results.some(r => r.ok);
  if (dedupeKey && anyOk) {
    try {
      await fbDb.ref(`stores/${storeId}/notifySent/${dedupeKey}`).set({
        ok: true,
        eventType: opts.eventType || "custom",
        by: cloudUser.email || cloudUser.uid,
        sentAt: new Date().toISOString(),
        channels: results
      });
    } catch (e) { swallow(e, "09-gateway-notify:395"); }
  }
  return { ok: anyOk, via: "direct-manager", deduped: false, channels: results };
}
/** @param {HniNotifyOpts} opts */
export async function dispatchHniNotification(opts) {
  /** @type {HniNotifyOpts & { forceDirectOnly?: boolean }} */
  const o = (opts && typeof opts === "object") ? opts : {};
  const text = String(o.text || "").trim();
  if (!text) return { ok: false, error: "EMPTY_TEXT" };
  if (!fbDb || !cloudUser) return { ok: false, skipped: "NO_CLOUD" };

  const storeId = getCloudStoreId(getSavedCloudConfig());
  const pubCfg = getGatewayPublicConfig();
  if (pubCfg.gatewayUrl && (!o.forceDirectOnly)) {
    try {
      const gwRes = await callHniCloudGateway("/api/notify", "POST", {
        storeId,
        storeName: pubCfg.storeName || storeId,
        eventType: o.eventType || "custom",
        title: o.title || "",
        text,
        dedupeKey: o.force ? "" : sanitizeNotifySafeKey(o.dedupeKey),
        force: !!o.force,
        meta: o.meta || null
      });
      return { ...gwRes, via: "gateway" };
    } catch (e) {
      // Worker đã từ chối vì gửi quá nhiều: không đẩy vòng qua notifyQueue (tránh lách giới hạn chống spam).
      if (isStaffCloudAccount() && !(e && e.code === "RATE_LIMITED")) {
        // Fallback nếu Worker gặp sự cố tạm: đẩy vào notifyQueue để máy Quản lý chuyển tiếp
        const qKey = sanitizeNotifySafeKey(o.dedupeKey || `q_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`);
        try {
          await fbDb.ref(`stores/${storeId}/notifyQueue/${qKey}`).set({
            eventType: String(o.eventType || "custom"),
            title: String(o.title || ""),
            text: text.slice(0, 4096),
            dedupeKey: sanitizeNotifySafeKey(o.dedupeKey),
            byUid: cloudUser.uid,
            createdAt: Date.now()
          });
          return { ok: true, via: "notify_queue_fallback" };
        } catch (e) { swallow(e, "09-gateway-notify:436"); }
      }
      throw e;
    }
  }

  if (!isStaffCloudAccount()) {
    return dispatchDirectFromManagerBrowser(storeId, o);
  }

  const qKey = sanitizeNotifySafeKey(o.dedupeKey || `q_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`);
  await fbDb.ref(`stores/${storeId}/notifyQueue/${qKey}`).set({
    eventType: String(o.eventType || "custom"),
    title: String(o.title || ""),
    text: text.slice(0, 4096),
    dedupeKey: sanitizeNotifySafeKey(o.dedupeKey),
    byUid: cloudUser.uid,
    createdAt: Date.now()
  });
  return { ok: true, via: "notify_queue" };
}
/** V28.1: tin đã tính vào giới hạn theo giờ. Lần gửi lại của cùng tin không tính thêm, không thì Telegram lỗi lâu là tin chốt ca bị xóa vì "quá giới hạn". @type {Set<string>} */
const countedQueueKeys = new Set();

/** @param {string} byUid @param {number} [nowOpt] */
export function notifyQueueSenderAllowed(byUid, nowOpt) {
  const uid = String(byUid || "").trim();
  if (!uid) return false;
  const now = Number(nowOpt) || Date.now();
  /** @type {Record<string, unknown[]>} */
  let map = {};
  try { map = JSON.parse(lsGet(NOTIFY_QUEUE_RATE_KEY) || "{}") || {}; } catch { map = {}; }
  Object.keys(map).forEach(u => {
    map[u] = (Array.isArray(map[u]) ? map[u] : []).filter(t => now - Number(t) < 3600000);
    if (!map[u].length) delete map[u];
  });
  const list = map[uid] || [];
  if (list.length >= NOTIFY_QUEUE_MAX_PER_HOUR) {
    try { lsSetStrict(NOTIFY_QUEUE_RATE_KEY, JSON.stringify(map)); } catch (e) { swallow(e, "09-gateway-notify:470"); }
    return false;
  }
  list.push(now);
  map[uid] = list;
  try { lsSetStrict(NOTIFY_QUEUE_RATE_KEY, JSON.stringify(map)); } catch (e) { swallow(e, "09-gateway-notify:475"); }
  return true;
}
export function stopNotifyQueueWatcher() {
  if (gwNotifyQueueRef) {
    try { gwNotifyQueueRef.off(); } catch (e) { swallow(e, "09-gateway-notify:481"); }
    setGwNotifyQueueRef(null);
  }
  setGwNotifyQueueStoreId("");
}
// khóa chống trùng của tin NV gửi qua hàng chờ chỉ được nằm trong vùng "staff_close_…".
// Trước đây NV đặt dedupeKey tùy ý (VD "cron_eod_2026_12_d7") -> máy Quản lý gửi hộ rồi ghi notifySent đúng khóa đó
// -> Cron tổng kết cuối ngày thấy "đã gửi" và bỏ qua.
/** @param {string} rawKey @param {string} queueKey */
export function staffQueueDedupeKey(rawKey, queueKey) {
  const a = sanitizeNotifySafeKey(rawKey);
  if (a.indexOf("staff_close_") === 0) return a;
  const b = sanitizeNotifySafeKey(queueKey);
  if (b.indexOf("staff_close_") === 0) return b;
  return sanitizeNotifySafeKey("staffq_" + b);
}
const NOTIFY_QUEUE_RETRY_MS = 5 * 60000;
const NOTIFY_QUEUE_KEEP_MS = 3 * 86400000;
const NOTIFY_PERMANENT_ERRORS = ["EMPTY_TEXT", "INVALID_TEXT", "NO_NOTIFY_CHANNELS", "RESERVED_DEDUPE_KEY"];
// Lỗi gửi có đáng thử lại không: bỏ lỗi do cấu hình / nội dung (thử lại vẫn lỗi) và tin đã quá 3 ngày.
/** @param {string | undefined} code @param {unknown} createdAt */
export function isRetryableNotifyFailure(code, createdAt) {
  if (NOTIFY_PERMANENT_ERRORS.includes(String(code || ""))) return false;
  const at = Number(createdAt) || 0;
  return at > 0 && Date.now() - at < NOTIFY_QUEUE_KEEP_MS;
}
/** @param {string} storeId */
export function startNotifyQueueWatcher(storeId) {
  if (!fbDb || !cloudUser || isRealStaffAccount() || managerPreviewStaffMode) return;
  const sId = String(storeId || "").trim();
  if (!sId) return;
  if (gwNotifyQueueRef && gwNotifyQueueStoreId === sId) return;
  stopNotifyQueueWatcher();
  setGwNotifyQueueStoreId(sId);
  const gwNotifyQueueNewRef = needDb().ref(`stores/${sId}/notifyQueue`);
  setGwNotifyQueueRef(gwNotifyQueueNewRef);
  gwNotifyQueueNewRef.on("value", async snap => {
    const val = snap ? snap.val() : null;
    if (!val || typeof val !== "object") return;
    const keys = Object.keys(val);
    for (const k of keys) {
      if (gwProcessedQueueKeys.has(k)) continue;
      const item = val[k];
      if (!item || typeof item !== "object" || !item.text) continue;
      gwProcessedQueueKeys.add(k);
      // hàng chờ do NV ghi -> chỉ chuyển tiếp đúng loại tin app tạo (NV chốt ca) và giới hạn theo từng người gửi,
      // để NV không lách giới hạn 30 tin/giờ của Gateway bằng cách nhờ máy Quản lý gửi hộ.
      if (String(item.eventType || "staff_close") !== "staff_close" || (!countedQueueKeys.has(k) && !notifyQueueSenderAllowed(item.byUid))) {
        try { await needDb().ref(`stores/${sId}/notifyQueue/${k}`).remove(); } catch (e) { swallow(e, "09-gateway-notify:518"); }
        continue;
      }
      countedQueueKeys.add(k);
      let keep = false;
      try {
        const sent = await dispatchHniNotification({
          eventType: item.eventType || "staff_close",
          title: item.title || "",
          text: item.text,
          dedupeKey: staffQueueDedupeKey(item.dedupeKey, k),
          force: false
        });
        // V27.3: Gateway báo "đang có lượt khác gửi" hoặc "mới tới một số nơi nhận" thì chưa phải đã xong: giữ tin, lát nữa hỏi lại.
        keep = (!sent.ok || !!sent.pending || !!sent.partial) && isRetryableNotifyFailure(sent.error, item.createdAt);
      } catch (e) {
        swallow(e, "09-gateway-notify:529");
        keep = isRetryableNotifyFailure(e && e.code, item.createdAt);
      }
      if (keep) {
        // Gửi lỗi tạm thời: giữ tin trong hàng chờ, 5 phút sau thử lại (hoặc máy Quản lý khác gửi thay).
        setTimeout(() => {
          gwProcessedQueueKeys.delete(k);
          if (gwNotifyQueueRef === gwNotifyQueueNewRef) { stopNotifyQueueWatcher(); startNotifyQueueWatcher(sId); }
        }, NOTIFY_QUEUE_RETRY_MS);
        continue;
      }
      try { await needDb().ref(`stores/${sId}/notifyQueue/${k}`).remove(); } catch (e) { swallow(e, "09-gateway-notify:530"); }
    }
  }, () => {});
}
// NV chốt lệch từ mức đặt trước trở lên -> báo ngay (kể cả khi tắt "Nhắn ngay khi NV xác nhận chốt").
/** @param {HniStaffCloseInfo} info @param {HniGatewayConfig} cfg */
export function isBigStaffDiff(info, cfg) {
  const thr = Math.max(0, Number(cfg && cfg.diffAlertVnd) || 0);
  return thr > 0 && Math.abs(Math.round(Number(info && info.diff) || 0)) >= thr;
}
/** @param {HniStaffCloseInfo} info */
export function maybeTriggerStaffCloseNotification(info) {
  const cfg = getGatewayPublicConfig();
  const big = isBigStaffDiff(info, cfg);
  if (!cfg.notifyEnabled || (!cfg.notifyOnStaffClose && !big)) return;
  const text = (big ? `🚨 LỆCH LỚN (từ ${fmt(cfg.diffAlertVnd)}đ trở lên)\n` : "") + buildStaffCloseNotificationText(info);
  const mk = getMonthKey();
  const dedupeKey = sanitizeNotifySafeKey(`staff_close_${mk}_d${info.dayNum}_s${info.slot}_${info.ts || Date.now()}`);
  dispatchHniNotification({
    eventType: "staff_close",
    title: `NV chốt tiền Ngày ${info.dayNum}`,
    text,
    dedupeKey,
    meta: info
  }).catch(e => {
    console.warn("Thông báo chốt ca NV chưa gửi được:", e && e.message ? e.message : e);
  });
}

/**
 * @param {string} endpointPath
 * @param {string} method
 * @param {unknown} bodyObj
 * @param {string} [overrideBaseUrl]
 * @param {{ skipAuth?: boolean }} [opts]
 */
export async function callHniCloudGateway(endpointPath, method, bodyObj, overrideBaseUrl, opts) {
  const base = normalizeGatewayUrl(overrideBaseUrl !== undefined ? overrideBaseUrl : getGatewayPublicConfig().gatewayUrl);
  if (!base) throw new Error("Chưa cấu hình URL Cloud Gateway Worker hợp lệ.");
  const path = String(endpointPath || "").startsWith("/") ? String(endpointPath) : ("/" + String(endpointPath || ""));
  const origin = (typeof location !== "undefined" && location.origin && location.origin !== "null") ? location.origin : "";
  const url = base.startsWith("/") ? (origin + base + path) : (base + path);
  const m = String(method || "POST").toUpperCase();
  const skipAuth = !!(opts && opts.skipAuth);
  let idToken = "";
  if (m !== "GET" && !skipAuth) {
    idToken = await getCloudCurrentIdToken(false);
    if (!idToken) throw new Error("Chưa lấy được Firebase ID token của phiên đăng nhập hiện tại.");
  }
  /** @param {boolean} forceAcRefresh */
  const sendReq = async (forceAcRefresh) => {
    /** @type {Record<string, string>} */
    const headers = { "Content-Type": "application/json" };
    if (m !== "GET" && !skipAuth) headers["Authorization"] = `Bearer ${idToken}`;
    if (m !== "GET") {
      const acTok = await getFirebaseAppCheckToken(!!forceAcRefresh);
      if (acTok) headers["X-Firebase-AppCheck"] = acTok;
    }
    /** @type {RequestInit} */
    const fetchOpts = { method: m, headers };
    if (m !== "GET") fetchOpts.body = JSON.stringify(bodyObj || {});
    const res = await fetch(url, fetchOpts);
    const data = await res.json().catch(() => ({}));
    return { res, data };
  };
  let { res, data } = await sendReq(false);
  if (m !== "GET" && res.status === 401 && data && data.error === "INVALID_APP_CHECK" && getCloudAppCheckSiteKey()) {
    ({ res, data } = await sendReq(true));
  }
  if (!res.ok || (data && data.ok === false)) {
    const err = new Error((data && data.message) || (data && data.error) || `Gateway HTTP ${res.status}`);
    err.code = (data && data.error) || "";
    err.status = res.status;
    throw err;
  }
  return data;
}

onSignal("staffClosed", maybeTriggerStaffCloseNotification);
