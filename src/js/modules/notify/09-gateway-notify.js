import { getCloudStoreId, getSavedCloudConfig, safeStorageSet } from "../core/cloud-config.js";
import { swallow } from "../core/diag.js";
import { isStaffCloudAccount } from "../core/session-role.js";
import { HNI_GATEWAY_PUBLIC_KEY } from "../pure/app-keys.js";
import { fmt, fmtSigned } from "../pure/format-vn.js";
import { fbAuth, fbDb } from "../state/cloud-sync.js";
import { cloudUser } from "../state/session.js";
import { currentMonth, currentYear } from "../state/core.js";
import { gwSecretsLoadedKey, setGwSecretsLoadedKey } from "../state/notify.js";
import { getDefaultGatewayPublicConfig, sanitizeGatewayPublicConfig, getGatewayPublicConfig } from "../core/gateway-config.js";

// ==================== CLOUD GATEWAY, ĐẶT LẠI MK TRỰC TIẾP & THÔNG BÁO TELEGRAM / ZALO ====================


// Telegram ID (số dương) của Quản lý được tra cứu trong chat riêng với bot. Lưu ở notifySecrets (không công khai).
/** @param {string} raw */
export function sanitizeTgLookupIds(raw) {
  return String(raw || "").split(/[\s,;]+/).map(s => s.trim()).filter(s => /^[1-9]\d{3,15}$/.test(s)).slice(0, 20).join(",");
}




/** @param {Partial<HniGatewayConfig>} cfg */
export function saveGatewayPublicConfigLocal(cfg) {
  const clean = sanitizeGatewayPublicConfig(cfg);
  try {
    safeStorageSet(HNI_GATEWAY_PUBLIC_KEY, JSON.stringify(clean));
  } catch (e) { swallow(e, "09-gateway-notify:117"); }
  return clean;
}

/** @param {Partial<HniGatewayConfig> | null} rawCfg */
export function applyGatewayPublicConfigFromCloud(rawCfg) {
  const clean = saveGatewayPublicConfigLocal(rawCfg || getDefaultGatewayPublicConfig());
  renderGatewayAndNotifyConfigUI();
  return clean;
}

/** @param {string} id */
export function isGatewayFieldFocused(id) {
  try { return document.activeElement && document.activeElement.id === id; } catch { return false; }
}

export function renderGatewayAndNotifyConfigUI() {
  const cfg = getGatewayPublicConfig();
  /** @param {string} id @param {string} val */
  const setInp = (id, val) => {
    const el = document.getElementById(id);
    if (el && !isGatewayFieldFocused(id)) el.value = val;
  };
  /** @param {string} id @param {boolean} checked */
  const setChk = (id, checked) => {
    const el = document.getElementById(id);
    if (el) el.checked = !!checked;
  };
  setInp("inpGatewayUrl", cfg.gatewayUrl || "");
  setChk("chkNotifyEnabled", cfg.notifyEnabled);
  setChk("chkNotifyOnStaffClose", cfg.notifyOnStaffClose);
  setChk("chkNotifyOnDayLock", cfg.notifyOnDayLock);
  setInp("inpDiffAlertVnd", String(cfg.diffAlertVnd));
  setChk("chkWeeklyReport", cfg.weeklyReport); setChk("chkErrorDigest", cfg.errorDigest);
  setChk("chkAutoCronEod", cfg.autoCronEod);
  setInp("inpNotifyEodHour", String(cfg.eodHourVN));
  setInp("inpNotifyEodMinute", String(cfg.eodMinuteVN));
  setChk("chkRemindPending", cfg.remindPending);
  setInp("inpRemindHour", String(cfg.remindHourVN));
  setInp("inpRemindMinute", String(cfg.remindMinuteVN));
  setInp("inpTgChatId", cfg.tgChatId || "");
  setInp("inpZaloChatId", cfg.zaloChatId || "");
  setInp("inpZaloWebhookUrl", cfg.zaloWebhookUrl || "");
  const selZ = document.getElementById("selZaloMode");
  if (selZ && !isGatewayFieldFocused("selZaloMode")) selZ.value = cfg.zaloMode || "oa";

  if (fbDb && cloudUser && !isStaffCloudAccount() && navigator.onLine) {
    const storeId = getCloudStoreId(getSavedCloudConfig());
    const loadKey = `${storeId}:${cloudUser.uid}`;
    if (gwSecretsLoadedKey !== loadKey) {
      setGwSecretsLoadedKey(loadKey);
      fbDb.ref(`stores/${storeId}/notifySecrets`).once("value").then(snap => {
        const sec = snap ? snap.val() : null;
        if (!sec || typeof sec !== "object") return;
        if (sec.tgBotToken) setInp("inpTgBotToken", String(sec.tgBotToken));
        if (sec.tgChatId && !cfg.tgChatId) setInp("inpTgChatId", String(sec.tgChatId));
        if (sec.tgLookupIds) setInp("inpTgLookupIds", String(sec.tgLookupIds));
        { const chkPo = document.getElementById("chkTgLookupPrivateOnly"); if (chkPo) chkPo.checked = sec.tgLookupPrivateOnly === true; }
        if (sec.zaloBotToken) setInp("inpZaloBotToken", String(sec.zaloBotToken));
        if (sec.zaloChatId && !cfg.zaloChatId) setInp("inpZaloChatId", String(sec.zaloChatId));
        if (sec.zaloWebhookUrl && !cfg.zaloWebhookUrl) setInp("inpZaloWebhookUrl", String(sec.zaloWebhookUrl));
        if (sec.zaloWebhookSecret) setInp("inpZaloWebhookSecret", String(sec.zaloWebhookSecret));
        if (sec.zaloMode && selZ && !isGatewayFieldFocused("selZaloMode")) selZ.value = sec.zaloMode === "bot" ? "bot" : "oa";
      }).catch(() => {});
    }
  }
}

/** @param {boolean} forceRefresh */
export async function getCloudCurrentIdToken(forceRefresh) {
  const cur = (typeof fbAuth !== "undefined" && fbAuth && fbAuth.currentUser) ? fbAuth.currentUser : cloudUser;
  if (!cur) return "";
  if (typeof cur.getIdToken === "function") {
    try { return String((await cur.getIdToken(!!forceRefresh)) || ""); } catch { return ""; }
  }
  return cur.uid ? ("mock_idtoken_" + cur.uid) : "";
}

/** @param {string | undefined} raw */
export function sanitizeNotifySafeKey(raw) {
  return String(raw || "").trim().replace(/[^a-zA-Z0-9_.:-]/g, "_").slice(0, 120);
}

/** @param {HniStaffCloseInfo} info */
export function buildStaffCloseNotificationText(info) {
  /** @type {Partial<HniStaffCloseInfo>} */
  const i = (info && typeof info === "object") ? info : {};
  const cfg = getGatewayPublicConfig();
  const storeName = cfg.storeName || getCloudStoreId(getSavedCloudConfig()) || "HNI23";
  const dStr = `${String(i.dayNum || "").padStart(2, "0")}/${String(currentMonth).padStart(2, "0")}/${currentYear}`;
  const diff = Math.round(Number(i.diff) || 0);
  const diffLine = diff === 0
    ? "✅ Khớp hoàn toàn (0đ)"
    : `⚠️ Lệch ${fmtSigned(diff)}đ${i.reason ? ` — Lý do: ${i.reason}` : ""}`;
  const lines = [
    `💵 NHÂN VIÊN CHỐT TIỀN — ${storeName}`,
    `👤 Nhân viên: ${i.staffName || "Nhân viên"}`,
    `📅 Ngày: ${dStr} • 🕒 Chốt lúc: ${i.time || "—"}`,
    `💰 Phải nộp (Chốt): ${fmt(i.chot || 0)}đ`,
    `🧾 Tiền mặt đếm: ${fmt(i.nop || 0)}đ`,
    `⚖️ Chênh lệch: ${diffLine}`
  ];
  if (String(i.note || "").trim()) lines.push(`📝 Ghi chú NV: ${String(i.note).trim()}`);
  return lines.join("\n").slice(0, 4096);
}

/**
 * @param {{ tgBotToken: any; tgChatId: unknown; zaloWebhookUrl: any; zaloWebhookSecret: any }} channelCfg
 * @param {{ storeId: unknown; storeName: unknown; eventType: unknown; title: unknown; text: unknown }} meta
 */
export async function sendDirectBrowserNotification(channelCfg, meta) {
  /** @type {Array<{ channel: string; target: string; ok: boolean; error: unknown } | { channel: string; target: unknown; ok: boolean; error: string } | { channel: string; target: unknown; ok: boolean; error: unknown }>} */
  const results = [];
  const text = String((meta && meta.text) || "").trim();
  if (!text) return results;

  if (channelCfg.tgBotToken && channelCfg.tgChatId) {
    const chatIds = String(channelCfg.tgChatId).split(",").map(s => s.trim()).filter(Boolean);
    for (const cid of chatIds) {
      try {
        const res = await fetch(`https://api.telegram.org/bot${encodeURIComponent(channelCfg.tgBotToken)}/sendMessage`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ chat_id: cid, text: text.slice(0, 4096), disable_web_page_preview: true })
        });
        const j = await res.json().catch(() => ({}));
        const ok = res.ok && j.ok !== false;
        results.push({ channel: "telegram", target: cid, ok, error: ok ? "" : (j.description || `HTTP ${res.status}`) });
      } catch (e) {
        results.push({ channel: "telegram", target: cid, ok: false, error: e.message || "Network error" });
      }
    }
  }

  if (channelCfg.zaloWebhookUrl) {
    try {
      /** @type {Record<string, string>} */
      const headers = { "Content-Type": "application/json" };
      if (channelCfg.zaloWebhookSecret) headers["X-Webhook-Secret"] = channelCfg.zaloWebhookSecret;
      const res = await fetch(channelCfg.zaloWebhookUrl, {
        method: "POST",
        headers,
        body: JSON.stringify({
          storeId: meta.storeId || "",
          storeName: meta.storeName || "",
          eventType: meta.eventType || "custom",
          title: meta.title || "",
          text,
          sentAt: new Date().toISOString()
        })
      });
      const ok = res.ok;
      results.push({ channel: "zalo_webhook", target: channelCfg.zaloWebhookUrl, ok, error: ok ? "" : `HTTP ${res.status}` });
    } catch (e) {
      results.push({ channel: "zalo_webhook", target: channelCfg.zaloWebhookUrl, ok: false, error: e.message || "Network error" });
    }
  }

  return results;
}
