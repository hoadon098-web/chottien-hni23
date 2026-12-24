// @chunk admin
// V25.2: thẻ cài đặt Cloud Gateway & Thông báo trong cửa sổ Cloud: vẽ form, nhớ ô đang sửa, đọc token đang lưu trên Cloud.
import { getCloudStoreId, getSavedCloudConfig } from "../core/cloud-config.js";
import { swallow } from "../core/diag.js";
import { getGatewayPublicConfig } from "../core/gateway-config.js";
import { isStaffCloudAccount } from "../core/session-role.js";
import { fbDb } from "../state/cloud-sync.js";
import { gwDirtyFields, gwSecretsLoad, gwSecretsLoadedKey, setGwDirtyFields, setGwSecretsLoad, setGwSecretsLoadedKey } from "../state/notify.js";
import { cloudUser } from "../state/session.js";

/** @param {string} id */
export function isGatewayFieldFocused(id) {
  try { return document.activeElement && document.activeElement.id === id; } catch { return false; }
}

/** Ghi giá trị vào ô, trừ ô đang gõ hoặc đã sửa mà chưa lưu. @param {string} id @param {string | boolean} val */
function setGwField(id, val) {
  const el = document.getElementById(id);
  if (!el || gwDirtyFields.has(id)) return;
  if (typeof val === "boolean") el.checked = val;
  else if (!isGatewayFieldFocused(id)) el.value = val;
}

const GW_SECRET_INPUTS = ["inpTgBotToken", "inpTgLookupIds", "inpZaloBotToken", "inpZaloWebhookSecret"];

// Theo dõi ô nào Admin đã sửa trong thẻ cài đặt thông báo (gắn 1 lần).
function watchGatewayFormEdits() {
  const card = document.getElementById("gatewayNotifyCard");
  if (!card || card.dataset.dirtyWatch || typeof card.addEventListener !== "function") return;
  card.dataset.dirtyWatch = "1";
  const mark = (/** @type {Event} */ ev) => {
    const el = /** @type {HTMLInputElement | null} */ (ev.target);
    if (el && el.id && !looksAutofilled(el)) gwDirtyFields.add(el.id);
  };
  card.addEventListener("input", mark);
  card.addEventListener("change", mark);
}

/** Trình duyệt tự điền email đăng nhập vào ô mã Zalo: không phải Admin sửa. @param {{ id: string, value?: unknown }} el */
function looksAutofilled(el) { return el.id === "inpZaloChatId" && String(el.value || "").includes("@"); }

/** Bỏ các ô sửa dở (đã lưu xong, hoặc đóng cửa sổ mà không lưu). */
export function clearGatewayFormEdits() {
  GW_SECRET_INPUTS.forEach(id => { const el = document.getElementById(id); if (el && gwDirtyFields.has(id)) el.value = ""; });
  setGwDirtyFields(new Set());
  setGwSecretsLoadedKey(""); // lần vẽ sau đọc lại token từ Cloud
}

/** @param {string} storeId */
const gwSecretsKey = (storeId) => `${storeId}:${cloudUser ? cloudUser.uid : ""}`;

/**
 * Đọc token / mã bí mật từ Cloud vào form. Trả về true khi form đang giữ đúng bản trên Cloud (lúc đó mới được lưu đè).
 * @param {{ retryNow?: boolean }} [opts]
 * @returns {Promise<boolean>}
 */
export function loadGatewaySecretsIntoForm(opts) {
  if (!fbDb || !cloudUser || isStaffCloudAccount() || !navigator.onLine) return Promise.resolve(false);
  const storeId = getCloudStoreId(getSavedCloudConfig());
  const loadKey = gwSecretsKey(storeId);
  if (gwSecretsLoadedKey === loadKey) return Promise.resolve(true);
  if (gwSecretsLoad.key === loadKey && gwSecretsLoad.run) return gwSecretsLoad.run;
  if (!(opts && opts.retryNow) && gwSecretsLoad.key === loadKey && Date.now() - gwSecretsLoad.at < 15000) return Promise.resolve(false);
  const run = fbDb.ref(`stores/${storeId}/notifySecrets`).once("value").then((/** @type {FbDataSnapshot} */ snap) => {
    if (!cloudUser || gwSecretsKey(storeId) !== loadKey) return false;
    const sec = (snap && snap.val()) || {};
    const cfg = getGatewayPublicConfig();
    if (sec.tgBotToken) setGwField("inpTgBotToken", String(sec.tgBotToken));
    if (sec.tgChatId && !cfg.tgChatId) setGwField("inpTgChatId", String(sec.tgChatId));
    if (sec.tgLookupIds) setGwField("inpTgLookupIds", String(sec.tgLookupIds));
    setGwField("chkTgLookupPrivateOnly", sec.tgLookupPrivateOnly === true);
    if (sec.zaloBotToken) setGwField("inpZaloBotToken", String(sec.zaloBotToken));
    if (sec.zaloChatId && !cfg.zaloChatId) setGwField("inpZaloChatId", String(sec.zaloChatId));
    if (sec.zaloWebhookUrl && !cfg.zaloWebhookUrl) setGwField("inpZaloWebhookUrl", String(sec.zaloWebhookUrl));
    if (sec.zaloWebhookSecret) setGwField("inpZaloWebhookSecret", String(sec.zaloWebhookSecret));
    if (sec.zaloMode) setGwField("selZaloMode", sec.zaloMode === "bot" ? "bot" : "oa");
    setGwSecretsLoadedKey(loadKey);
    return true;
  }).catch((/** @type {unknown} */ e) => { swallow(e, "09-gateway-notify:secrets"); return false; })
    .finally(() => { setGwSecretsLoad({ ...gwSecretsLoad, run: null }); });
  setGwSecretsLoad({ key: loadKey, at: Date.now(), run });
  return run;
}

/** Đóng cửa sổ mà không lưu: trả các ô về cài đặt đang dùng. */
export function discardGatewayFormEdits() {
  clearGatewayFormEdits();
  renderGatewayForm();
}

export function renderGatewayForm() {
  watchGatewayFormEdits();
  const cfg = getGatewayPublicConfig();
  /** @type {Record<string, string | boolean>} */
  const fields = {
    inpGatewayUrl: cfg.gatewayUrl || "", chkNotifyEnabled: !!cfg.notifyEnabled, chkNotifyOnStaffClose: !!cfg.notifyOnStaffClose,
    chkNotifyOnDayLock: !!cfg.notifyOnDayLock, inpDiffAlertVnd: String(cfg.diffAlertVnd), chkWeeklyReport: !!cfg.weeklyReport,
    chkErrorDigest: !!cfg.errorDigest, chkAutoCronEod: !!cfg.autoCronEod, inpNotifyEodHour: String(cfg.eodHourVN),
    inpNotifyEodMinute: String(cfg.eodMinuteVN), chkRemindPending: !!cfg.remindPending, inpRemindHour: String(cfg.remindHourVN),
    inpRemindMinute: String(cfg.remindMinuteVN), inpTgChatId: cfg.tgChatId || "", inpZaloChatId: cfg.zaloChatId || "",
    inpZaloWebhookUrl: cfg.zaloWebhookUrl || "", selZaloMode: cfg.zaloMode || "oa"
  };
  Object.keys(fields).forEach(id => setGwField(id, fields[id]));
  loadGatewaySecretsIntoForm();
}

// Telegram ID (số dương) của Quản lý được tra cứu trong chat riêng với bot. Lưu ở notifySecrets (không công khai).
/** @param {string} raw */
export function sanitizeTgLookupIds(raw) {
  return String(raw || "").split(/[\s,;]+/).map(s => s.trim()).filter(s => /^[1-9]\d{3,15}$/.test(s)).slice(0, 20).join(",");
}
