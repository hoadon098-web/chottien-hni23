import { getCloudStoreId, getSavedCloudConfig, safeStorageSet } from "../core/cloud-config.js";
import { lsGet, lsSetStrict, swallow } from "../core/diag.js";
import { isStaffCloudAccount } from "../core/session-role.js";
import { HNI_GATEWAY_PUBLIC_KEY } from "../pure/app-keys.js";
import { fmt, fmtSigned } from "../pure/format-vn.js";
import { cloudUser, fbAuth, fbDb } from "../state/cloud-sync.js";
import { currentMonth, currentYear } from "../state/core.js";
import { gwSecretsLoadedKey, setGwSecretsLoadedKey } from "../state/undo-auth-admin.js";

// ==================== CLOUD GATEWAY, ĐẶT LẠI MK TRỰC TIẾP & THÔNG BÁO TELEGRAM / ZALO ====================

/** @returns {HniGatewayConfig} */
export function getDefaultGatewayPublicConfig() {
  return {
    gatewayUrl: "",
    notifyEnabled: false,
    notifyOnStaffClose: false,
    notifyOnDayLock: false,
    autoCronEod: true,
    eodHourVN: 22,
    eodMinuteVN: 30,
    remindPending: true,
    remindHourVN: 16,
    remindMinuteVN: 0,
    notifySchedVer: 2,
    diffAlertVnd: 200000,
    weeklyReport: true, errorDigest: false, // V21.2: errorDigest = tóm tắt lỗi trên các máy mỗi sáng (mặc định tắt)
    tgChatId: "",
    zaloMode: "oa",
    zaloChatId: "",
    zaloWebhookUrl: "",
    storeName: "HNI23"
  };
}

// Telegram ID (số dương) của Quản lý được tra cứu trong chat riêng với bot. Lưu ở notifySecrets (không công khai).
/** @param {string} raw */
export function sanitizeTgLookupIds(raw) {
  return String(raw || "").split(/[\s,;]+/).map(s => s.trim()).filter(s => /^[1-9]\d{3,15}$/.test(s)).slice(0, 20).join(",");
}

/** @param {string} raw */
export function normalizeGatewayUrl(raw) {
  const s = String(raw || "").trim().replace(/\/+$/, "");
  if (!s) return "";
  if (/^\/__mock_gateway__\/[a-zA-Z0-9_.-]+$/i.test(s)) return s;
  if (/^https:\/\/[^\s]+$/i.test(s)) return s;
  if (/^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?(\/[^\s]*)?$/i.test(s)) return s;
  return "";
}

/** @param {unknown} raw */
export function sanitizeGatewayPublicConfig(raw) {
  const def = getDefaultGatewayPublicConfig();
  /** @type {Partial<HniGatewayConfig>} */
  const src = (raw && typeof raw === "object") ? raw : {};
  const hRaw = Number(src.eodHourVN);
  const mRaw = Number(src.eodMinuteVN);
  const rhRaw = Number(src.remindHourVN);
  const rmRaw = Number(src.remindMinuteVN);
  // lịch thông báo mới = chỉ 2 lần/ngày (16:00 báo cáo giữa ngày, 22:30 tổng kết cuối ngày).
  // Cấu hình cũ (chưa có notifySchedVer 2) được chuyển sang lịch mới: tắt tin nhắn theo từng lần NV chốt / khóa sổ.
  if (Number(src.notifySchedVer) !== 2) {
    return sanitizeGatewayPublicConfig({
      ...src,
      notifySchedVer: 2,
      notifyOnStaffClose: false,
      notifyOnDayLock: false,
      remindPending: true,
      remindHourVN: 16, remindMinuteVN: 0
    });
  }
  return {
    notifySchedVer: 2,
    gatewayUrl: normalizeGatewayUrl(src.gatewayUrl || ""),
    notifyEnabled: !!src.notifyEnabled,
    notifyOnStaffClose: src.notifyOnStaffClose !== false,
    notifyOnDayLock: src.notifyOnDayLock !== false,
    autoCronEod: !!src.autoCronEod,
    eodHourVN: Number.isInteger(hRaw) ? Math.max(0, Math.min(23, hRaw)) : def.eodHourVN,
    eodMinuteVN: Number.isInteger(mRaw) ? Math.max(0, Math.min(59, mRaw)) : def.eodMinuteVN,
    remindPending: src.remindPending !== false,
    remindHourVN: (src.remindHourVN !== undefined && src.remindHourVN !== null && /** @type {unknown} */ (src.remindHourVN) !== "" && Number.isInteger(rhRaw)) ? Math.max(0, Math.min(23, rhRaw)) : def.remindHourVN,
    remindMinuteVN: (src.remindMinuteVN !== undefined && src.remindMinuteVN !== null && /** @type {unknown} */ (src.remindMinuteVN) !== "" && Number.isInteger(rmRaw)) ? Math.max(0, Math.min(59, rmRaw)) : def.remindMinuteVN,
    // báo ngay khi NV chốt lệch từ mức này trở lên (0 = tắt); báo cáo tuần sáng thứ Hai.
    diffAlertVnd: (src.diffAlertVnd === undefined || src.diffAlertVnd === null || /** @type {unknown} */ (src.diffAlertVnd) === "") ? def.diffAlertVnd : Math.max(0, Math.min(1000000000, Math.round(Number(src.diffAlertVnd) || 0))),
    weeklyReport: src.weeklyReport !== false, errorDigest: src.errorDigest === true,
    tgChatId: String(src.tgChatId || "").trim().slice(0, 200),
    zaloMode: String(src.zaloMode || "oa").trim().toLowerCase() === "bot" ? "bot" : "oa",
    zaloChatId: String(src.zaloChatId || "").trim().slice(0, 200),
    zaloWebhookUrl: normalizeGatewayUrl(src.zaloWebhookUrl || "") || (/^https:\/\/[^\s]+$/i.test(String(src.zaloWebhookUrl || "").trim()) ? String(src.zaloWebhookUrl).trim().slice(0, 500) : ""),
    storeName: String(src.storeName || def.storeName).trim().slice(0, 80) || def.storeName
  };
}

export function getGatewayPublicConfig() {
  let base = null;
  try {
    const raw = lsGet(HNI_GATEWAY_PUBLIC_KEY);
    if (raw) base = sanitizeGatewayPublicConfig(JSON.parse(raw));
  } catch (e) { swallow(e, "09-gateway-notify:101"); }
  if (!base) base = getDefaultGatewayPublicConfig();
  if (!base.gatewayUrl && typeof getSavedCloudConfig === "function") {
    try {
      const fbCfg = getSavedCloudConfig();
      if (fbCfg && fbCfg.gatewayUrl) base.gatewayUrl = normalizeGatewayUrl(fbCfg.gatewayUrl);
    } catch (e) { swallow(e, "09-gateway-notify:107"); }
  }
  return base;
}

/** @param {Partial<HniGatewayConfig>} cfg */
export function saveGatewayPublicConfigLocal(cfg) {
  const clean = sanitizeGatewayPublicConfig(cfg);
  try {
    if (typeof safeStorageSet === "function") safeStorageSet(HNI_GATEWAY_PUBLIC_KEY, JSON.stringify(clean));
    else lsSetStrict(HNI_GATEWAY_PUBLIC_KEY, JSON.stringify(clean));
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

/** @param {string} raw */
export function sanitizeNotifySafeKey(raw) {
  return String(raw || "").trim().replace(/[^a-zA-Z0-9_.:-]/g, "_").slice(0, 120);
}

/** @param {HniStaffCloseInfo} info */
export function buildStaffCloseNotificationText(info) {
  /** @type {Partial<HniStaffCloseInfo>} */
  const i = (info && typeof info === "object") ? info : {};
  const cfg = getGatewayPublicConfig();
  const storeName = cfg.storeName || ((typeof getCloudStoreId === "function" && typeof getSavedCloudConfig === "function") ? getCloudStoreId(getSavedCloudConfig()) : "") || "HNI23";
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
