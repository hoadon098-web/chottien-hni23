import { HNI_GATEWAY_PUBLIC_KEY, NOTIFY_QUEUE_MAX_PER_HOUR, NOTIFY_QUEUE_RATE_KEY, RR_ROLE_LABEL } from "../pure/app-keys.js";
import { auditLog } from "./04-late-submits-audit-backup.js";
import { blockIfNotRegion, isRealStaffAccount, isStaffCloudAccount, resetPwFieldAndEye } from "./06-staff-code-unlock.js";
import { blockIfStaffCloudAccount } from "./07-act-as-staff.js";
import { buildCloudSecurityPublicPayloadObj, getCloudStoreId, getSavedCloudConfig } from "../cloud-sync/02-firebase-sdk-session.js";
import { buildDayNoteSummary, fmt, fmtSigned, formatStaffNoteLine } from "../pure/format-vn.js";
import { getAppVersion, getMonthKey, safeStorageSet } from "../core/01-core-dialogs-state.js";
import { calcDay, ensureMonth } from "../core/02-month-day-calc.js";
import { cloudPendingDirtyKeys, currentMonth, currentTab, currentYear } from "../state/core.js";
import { cloudUser, fbAuth, fbDb } from "../state/cloud-sync.js";
import { createEmptyDay } from "../pure/data-sanitize.js";
import { escXml, showQuickToast } from "../print-export-storage/03-export-excel-json.js";
import { getMgrReceiptStatus } from "../render-views/03-confirm-receipt-fab.js";
import { gwNotifyQueueRef, gwNotifyQueueStoreId, gwProcessedQueueKeys, gwSecretsLoadedKey, managerPreviewStaffMode, rrAccountMetaCache, setGwNotifyQueueRef, setGwNotifyQueueStoreId, setGwSecretsLoadedKey } from "../state/undo-auth-admin.js";
import { loadRegionRolesList } from "./05-admin-accounts-roles.js";
import { parseStrictIntIndex } from "../pure/day-staff.js";
import { pushCloudSecNode } from "../cloud-sync/03-conflict-backup.js";
import { regionRewriteLoginAliasForNewPw } from "./02-roles-login-session.js";
import { scheduleCloudDirtySync } from "../cloud-sync/11-push-dirty.js";
import { setHtml } from "../core/safe-html.js";
import { uiAlert } from "../core/ui-dialogs.js";

// ==================== CLOUD GATEWAY, ĐẶT LẠI MK TRỰC TIẾP & THÔNG BÁO TELEGRAM / ZALO ====================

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
    weeklyReport: true,
    tgChatId: "",
    zaloMode: "oa",
    zaloChatId: "",
    zaloWebhookUrl: "",
    storeName: "HNI23"
  };
}

// Telegram ID (số dương) của Quản lý được tra cứu trong chat riêng với bot. Lưu ở notifySecrets (không công khai).
export function sanitizeTgLookupIds(raw) {
  return String(raw || "").split(/[\s,;]+/).map(s => s.trim()).filter(s => /^[1-9]\d{3,15}$/.test(s)).slice(0, 20).join(",");
}

export function normalizeGatewayUrl(raw) {
  const s = String(raw || "").trim().replace(/\/+$/, "");
  if (!s) return "";
  if (/^\/__mock_gateway__\/[a-zA-Z0-9_.-]+$/i.test(s)) return s;
  if (/^https:\/\/[^\s]+$/i.test(s)) return s;
  if (/^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?(\/[^\s]*)?$/i.test(s)) return s;
  return "";
}

export function sanitizeGatewayPublicConfig(raw) {
  const def = getDefaultGatewayPublicConfig();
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
    remindHourVN: (src.remindHourVN !== undefined && src.remindHourVN !== null && src.remindHourVN !== "" && Number.isInteger(rhRaw)) ? Math.max(0, Math.min(23, rhRaw)) : def.remindHourVN,
    remindMinuteVN: (src.remindMinuteVN !== undefined && src.remindMinuteVN !== null && src.remindMinuteVN !== "" && Number.isInteger(rmRaw)) ? Math.max(0, Math.min(59, rmRaw)) : def.remindMinuteVN,
    // báo ngay khi NV chốt lệch từ mức này trở lên (0 = tắt); báo cáo tuần sáng thứ Hai.
    diffAlertVnd: (src.diffAlertVnd === undefined || src.diffAlertVnd === null || src.diffAlertVnd === "") ? def.diffAlertVnd : Math.max(0, Math.min(1000000000, Math.round(Number(src.diffAlertVnd) || 0))),
    weeklyReport: src.weeklyReport !== false,
    tgChatId: String(src.tgChatId || "").trim().slice(0, 200),
    zaloMode: String(src.zaloMode || "oa").trim().toLowerCase() === "bot" ? "bot" : "oa",
    zaloChatId: String(src.zaloChatId || "").trim().slice(0, 200),
    zaloWebhookUrl: normalizeGatewayUrl(src.zaloWebhookUrl || "") || (/^https:\/\/[^\s]+$/i.test(String(src.zaloWebhookUrl || "").trim()) ? String(src.zaloWebhookUrl).trim().slice(0, 500) : ""),
    storeName: String(src.storeName || def.storeName).trim().slice(0, 80) || def.storeName
  };
}

export function getGatewayPublicConfig() {
  try {
    const raw = localStorage.getItem(HNI_GATEWAY_PUBLIC_KEY);
    if (!raw) return getDefaultGatewayPublicConfig();
    return sanitizeGatewayPublicConfig(JSON.parse(raw));
  } catch {
    return getDefaultGatewayPublicConfig();
  }
}

export function saveGatewayPublicConfigLocal(cfg) {
  const clean = sanitizeGatewayPublicConfig(cfg);
  try {
    if (typeof safeStorageSet === "function") safeStorageSet(HNI_GATEWAY_PUBLIC_KEY, JSON.stringify(clean));
    else localStorage.setItem(HNI_GATEWAY_PUBLIC_KEY, JSON.stringify(clean));
  } catch {}
  return clean;
}

export function applyGatewayPublicConfigFromCloud(rawCfg) {
  const clean = saveGatewayPublicConfigLocal(rawCfg || getDefaultGatewayPublicConfig());
  renderGatewayAndNotifyConfigUI();
  return clean;
}

export function isGatewayFieldFocused(id) {
  try { return document.activeElement && document.activeElement.id === id; } catch { return false; }
}

export function renderGatewayAndNotifyConfigUI() {
  const cfg = getGatewayPublicConfig();
  const setInp = (id, val) => {
    const el = document.getElementById(id);
    if (el && !isGatewayFieldFocused(id)) el.value = val;
  };
  const setChk = (id, checked) => {
    const el = document.getElementById(id);
    if (el) el.checked = !!checked;
  };
  setInp("inpGatewayUrl", cfg.gatewayUrl || "");
  setChk("chkNotifyEnabled", cfg.notifyEnabled);
  setChk("chkNotifyOnStaffClose", cfg.notifyOnStaffClose);
  setChk("chkNotifyOnDayLock", cfg.notifyOnDayLock);
  setInp("inpDiffAlertVnd", String(cfg.diffAlertVnd));
  setChk("chkWeeklyReport", cfg.weeklyReport);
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

export async function getCloudCurrentIdToken(forceRefresh) {
  const cur = (typeof fbAuth !== "undefined" && fbAuth && fbAuth.currentUser) ? fbAuth.currentUser : cloudUser;
  if (!cur) return "";
  if (typeof cur.getIdToken === "function") {
    try { return String((await cur.getIdToken(!!forceRefresh)) || ""); } catch { return ""; }
  }
  return cur.uid ? ("mock_idtoken_" + cur.uid) : "";
}

export async function callHniCloudGateway(endpointPath, method, bodyObj, overrideBaseUrl) {
  const base = normalizeGatewayUrl(overrideBaseUrl !== undefined ? overrideBaseUrl : getGatewayPublicConfig().gatewayUrl);
  if (!base) throw new Error("Chưa cấu hình URL Cloud Gateway Worker hợp lệ.");
  const path = String(endpointPath || "").startsWith("/") ? String(endpointPath) : ("/" + String(endpointPath || ""));
  const origin = (typeof location !== "undefined" && location.origin && location.origin !== "null") ? location.origin : "";
  const url = base.startsWith("/") ? (origin + base + path) : (base + path);
  const headers = { "Content-Type": "application/json" };
  if (method !== "GET") {
    const idToken = await getCloudCurrentIdToken(false);
    if (!idToken) throw new Error("Chưa lấy được Firebase ID token của phiên đăng nhập hiện tại.");
    headers["Authorization"] = `Bearer ${idToken}`;
  }
  const fetchOpts = { method: method || "POST", headers };
  if (method !== "GET") fetchOpts.body = JSON.stringify(bodyObj || {});
  const res = await fetch(url, fetchOpts);
  const data = await res.json().catch(() => ({}));
  if (!res.ok || (data && data.ok === false)) {
    const err = new Error((data && data.message) || (data && data.error) || `Gateway HTTP ${res.status}`);
    err.code = (data && data.error) || "";
    err.status = res.status;
    throw err;
  }
  return data;
}

export async function testCloudGatewayFromUI() {
  const raw = document.getElementById("inpGatewayUrl")?.value || getGatewayPublicConfig().gatewayUrl || "";
  const stEl = document.getElementById("gwHealthStatus");
  const cleanUrl = normalizeGatewayUrl(raw);
  if (!cleanUrl) {
    if (stEl) { stEl.style.color = "#b91c1c"; stEl.textContent = "✖ URL Gateway phải bắt đầu bằng https:// (hoặc http://localhost)."; }
    return;
  }
  if (stEl) { stEl.style.color = "#475569"; stEl.textContent = "⏳ Đang kiểm tra kết nối Worker..."; }
  try {
    const data = await callHniCloudGateway("/api/health", "GET", null, cleanUrl);
    if (stEl) {
      stEl.style.color = "#15803d";
      const parts = [
        data.hasServiceAccount ? "✓ Service Account" : "⚠️ Thiếu Service Account",
        data.hasFirebaseDb ? "✓ RTDB" : "⚠️ Thiếu RTDB",
        // Telegram cài trong app (Bot Token + Chat ID) được ưu tiên; Secret trên Worker chỉ là dự phòng.
        (String(document.getElementById("inpTgBotToken")?.value || "").trim() && (String(document.getElementById("inpTgChatId")?.value || "").trim() || String(document.getElementById("inpTgLookupIds")?.value || "").trim()))
          ? "✓ Telegram (cài trong app)"
          : (data.hasTelegram ? "✓ Telegram (dự phòng trên Worker)" : "⚠️ Chưa cài Telegram"),
        (data.hasZaloBot || data.hasZaloWebhook) ? "✓ Zalo Secret" : ""
      ].filter(Boolean).join(" • ");
      stEl.textContent = `✅ Gateway hoạt động (${data.version || "V12.3"}): ${parts}`;
    }
  } catch (err) {
    if (stEl) {
      stEl.style.color = "#b91c1c";
      stEl.textContent = `✖ Không kết nối được Gateway: ${err && err.message ? err.message : err}`;
    }
  }
}

export async function saveGatewayAndNotifyConfigFromUI() {
  if (blockIfStaffCloudAccount("Lưu cấu hình Cloud Gateway & Thông báo")) return;
  const msgEl = document.getElementById("gwNotifyStatusMsg");
  const rawGw = String(document.getElementById("inpGatewayUrl")?.value || "").trim();
  const normGw = normalizeGatewayUrl(rawGw);
  if (rawGw && !normGw) {
    uiAlert("⚠️ URL Cloud Gateway không hợp lệ. Phải bắt đầu bằng https://... (hoặc http://localhost...).");
    return;
  }
  const rawZaloWh = String(document.getElementById("inpZaloWebhookUrl")?.value || "").trim();
  const normZaloWh = normalizeGatewayUrl(rawZaloWh) || (/^https:\/\/[^\s]+$/i.test(rawZaloWh) ? rawZaloWh : "");
  if (rawZaloWh && !normZaloWh) {
    uiAlert("⚠️ URL Webhook Zalo không hợp lệ. Phải bắt đầu bằng https://...");
    return;
  }

  const storeId = getCloudStoreId(getSavedCloudConfig());
  const pubCfg = saveGatewayPublicConfigLocal({
    gatewayUrl: normGw,
    notifyEnabled: !!document.getElementById("chkNotifyEnabled")?.checked,
    notifyOnStaffClose: !!document.getElementById("chkNotifyOnStaffClose")?.checked,
    notifyOnDayLock: !!document.getElementById("chkNotifyOnDayLock")?.checked,
    diffAlertVnd: Number(String(document.getElementById("inpDiffAlertVnd")?.value ?? "200000").replace(/[^\d]/g, "") || 0),
    weeklyReport: !!document.getElementById("chkWeeklyReport")?.checked,
    autoCronEod: !!document.getElementById("chkAutoCronEod")?.checked,
    eodHourVN: Number(document.getElementById("inpNotifyEodHour")?.value ?? 22),
    eodMinuteVN: Number(document.getElementById("inpNotifyEodMinute")?.value ?? 30),
    remindPending: !!document.getElementById("chkRemindPending")?.checked,
    remindHourVN: Number(document.getElementById("inpRemindHour")?.value ?? 16),
    notifySchedVer: 2,
    remindMinuteVN: Number(document.getElementById("inpRemindMinute")?.value ?? 30),
    tgChatId: String(document.getElementById("inpTgChatId")?.value || "").trim(),
    zaloMode: document.getElementById("selZaloMode")?.value === "bot" ? "bot" : "oa",
    zaloChatId: String(document.getElementById("inpZaloChatId")?.value || "").trim(),
    zaloWebhookUrl: normZaloWh,
    storeName: storeId || "HNI23"
  });

  if (fbDb && cloudUser && navigator.onLine) {
    try {
      const secretsObj = {
        tgBotToken: String(document.getElementById("inpTgBotToken")?.value || "").trim(),
        tgChatId: pubCfg.tgChatId,
        tgLookupIds: sanitizeTgLookupIds(document.getElementById("inpTgLookupIds")?.value),
        // bật thì Worker không trả lời lệnh tra cứu trong nhóm (chỉ chat riêng của ID đã cài).
        tgLookupPrivateOnly: !!document.getElementById("chkTgLookupPrivateOnly")?.checked,
        zaloMode: pubCfg.zaloMode,
        zaloBotToken: String(document.getElementById("inpZaloBotToken")?.value || "").trim(),
        zaloChatId: pubCfg.zaloChatId,
        zaloWebhookUrl: pubCfg.zaloWebhookUrl,
        zaloWebhookSecret: String(document.getElementById("inpZaloWebhookSecret")?.value || "").trim(),
        updatedAt: Date.now(),
        updatedBy: cloudUser.email || cloudUser.uid
      };
      await fbDb.ref(`stores/${storeId}/notifySecrets`).set(secretsObj);
      if (typeof pushCloudSecNode === "function") {
        await pushCloudSecNode(storeId, "securityPublic", buildCloudSecurityPublicPayloadObj(), Date.now(), cloudUser.email || "manager");
      } else if (typeof cloudPendingDirtyKeys !== "undefined") {
        cloudPendingDirtyKeys.add("securityPublic");
        if (typeof scheduleCloudDirtySync === "function") scheduleCloudDirtySync();
      }
      if (msgEl) { msgEl.style.color = "#15803d"; msgEl.textContent = "✅ Đã lưu cấu hình Gateway & Thông báo lên Cloud."; }
    } catch (err) {
      if (msgEl) { msgEl.style.color = "#b45309"; msgEl.textContent = `⚠️ Đã lưu trên máy này, lỗi đồng bộ Cloud: ${err && err.message ? err.message : err}`; }
    }
  } else if (msgEl) {
    msgEl.style.color = "#15803d";
    msgEl.textContent = "✅ Đã lưu cấu hình Gateway & Thông báo trên máy này.";
  }
  showQuickToast("✅ Đã lưu cấu hình Gateway & Thông báo!");
}

// bật lệnh tra cứu trong Telegram (/nv, /ngay). Worker đăng ký webhook với Telegram kèm secret riêng.
export async function enableTelegramLookupFromUI() {
  const msgEl = document.getElementById("gwNotifyStatusMsg");
  const setMsg = (color, text) => { if (msgEl) { msgEl.style.color = color; msgEl.textContent = text; } };
  if (!getGatewayPublicConfig().gatewayUrl) {
    setMsg("#b91c1c", "✖ Chưa cài URL Cloud Gateway: điền URL Worker rồi bấm 💾 Lưu cấu hình trước.");
    return;
  }
  if (!fbDb || !cloudUser || isStaffCloudAccount()) {
    setMsg("#b91c1c", "✖ Cần đăng nhập Cloud bằng tài khoản Quản lý hoặc Admin.");
    return;
  }
  const btn = document.getElementById("btnEnableTgLookup");
  if (btn) btn.disabled = true;
  setMsg("#1d4ed8", "⏳ Đang kết nối lệnh tra cứu với Telegram...");
  try {
    const storeId = getCloudStoreId(getSavedCloudConfig());
    const data = await callHniCloudGateway("/api/admin/telegram-webhook", "POST", { storeId });
    // nói đúng nơi nhận (chat riêng hay nhóm) và liệt kê ID đã gửi bảng nút để dễ kiểm tra.
    const kbIds = [...(Array.isArray(data.keyboard) ? data.keyboard : []), ...(Array.isArray(data.privateChats) ? data.privateChats.filter(x => !x.main) : [])]
      .filter(k => k && k.sent).map(k => String(k.chatId));
    const allPrivate = kbIds.length > 0 && kbIds.every(id => id.charAt(0) !== "-");
    const whereTxt = !kbIds.length ? "Telegram" : (allPrivate ? "chat riêng với bot" : (kbIds.some(id => id.charAt(0) !== "-") ? "nhóm và chat riêng" : "nhóm Telegram"));
    const tgOkMsg = `✅ Đã bật tra cứu và gửi bảng nút cố định dưới khung chat vào ${whereTxt}${kbIds.length ? ` (ID ${kbIds.join(", ")})` : ""}. Gõ /menu để mở lại bảng nút, hoặc gõ lệnh ${(data.commands || ["/nv", "/ngay", "/help"]).filter(c => c !== "/menu").join(", ")} (vd: /nv An 5).`;
    const removedGroups = (Array.isArray(data.keyboard) ? data.keyboard : []).filter(k => k && k.removed).map(k => String(k.chatId));
    const tgOkMsgFull = removedGroups.length ? `${tgOkMsg} 🔒 Nhóm ${removedGroups.join(", ")} chỉ nhận thông báo (đã gỡ bảng nút tra cứu).` : tgOkMsg;
    if (data.warning) setMsg("#b45309", `${tgOkMsgFull} ⚠️ ${data.warning}`);
    else setMsg("#15803d", tgOkMsgFull);
    showQuickToast("✅ Đã bật lệnh tra cứu Telegram!");
  } catch (err) {
    setMsg("#b91c1c", `✖ Chưa bật được: ${err && err.message ? err.message : err}`);
  } finally {
    if (btn) btn.disabled = false;
  }
}

export async function createAccountViaCloudGateway(storeId, payload) {
  return callHniCloudGateway("/api/admin/create-user", "POST", {
    storeId,
    email: payload.email,
    password: payload.password,
    displayName: payload.displayName || "",
    mustChangePw: payload.mustChangePw !== false
  });
}

export async function resetPasswordViaCloudGateway(storeId, payload) {
  return callHniCloudGateway("/api/admin/reset-password", "POST", {
    storeId,
    uid: payload.uid || "",
    email: payload.email || "",
    newPassword: payload.newPassword,
    mustChangePw: payload.mustChangePw !== false
  });
}

export function openRegionDirectResetPwModal(uid) {
  if (blockIfNotRegion("Đặt lại mật khẩu trực tiếp")) return;
  if (!fbDb || !navigator.onLine) { uiAlert("Cần có mạng và đang kết nối Cloud để đặt lại mật khẩu."); return; }
  const gwUrl = String(getGatewayPublicConfig().gatewayUrl || "").trim();
  if (!gwUrl) {
    uiAlert("⚠️ Chưa cấu hình URL Cloud Gateway Worker (thẻ ⚡ bên trên).\nNếu chưa deploy Worker, hãy dùng nút 🎲 Mã tạm cho tài khoản tên đăng nhập hoặc Firebase Console.");
    return;
  }
  const cleanUid = String(uid || "").trim();
  if (!cleanUid) return;
  const meta = rrAccountMetaCache[cleanUid] || { uid: cleanUid, role: "", displayName: cleanUid, uname: "" };
  const uidInp = document.getElementById("rrResetTargetUid");
  const infoEl = document.getElementById("rrResetTargetInfo");
  const pwInp = document.getElementById("rrResetNewPw");
  const chkEl = document.getElementById("rrResetMustChange");
  const errEl = document.getElementById("rrResetPwErr");
  if (uidInp) uidInp.value = cleanUid;
  if (infoEl) {
    setHtml(infoEl, `<strong>${escXml(meta.displayName || cleanUid)}</strong> <span class="cfg-muted">(${escXml(RR_ROLE_LABEL[meta.role] || meta.role || "Tài khoản")})</span><br><span class="fs-min12 cfg-muted">UID: <code>${escXml(cleanUid)}</code></span>`);
  }
  if (typeof resetPwFieldAndEye === "function") resetPwFieldAndEye("rrResetNewPw");
  else if (pwInp) { pwInp.value = ""; pwInp.type = "password"; }
  if (chkEl) chkEl.checked = true;
  if (errEl) errEl.textContent = "";
  const bd = document.getElementById("regionResetPwModal");
  if (bd) bd.classList.add("open");
  setTimeout(() => { if (pwInp) pwInp.focus(); }, 60);
}

export function closeRegionDirectResetPwModal() {
  if (typeof resetPwFieldAndEye === "function") resetPwFieldAndEye("rrResetNewPw");
  const errEl = document.getElementById("rrResetPwErr");
  if (errEl) errEl.textContent = "";
  const bd = document.getElementById("regionResetPwModal");
  if (bd) bd.classList.remove("open");
}

export function fillRandomResetPw() {
  const pwInp = document.getElementById("rrResetNewPw");
  if (!pwInp) return;
  const chars = "ABCDEFGHJKLMNPQRSTUVWXYZabcdefghjkmnpqrstuvwxyz23456789";
  let rnd = "";
  const arr = (typeof crypto !== "undefined" && crypto.getRandomValues) ? crypto.getRandomValues(new Uint32Array(8)) : null;
  for (let i = 0; i < 8; i++) {
    const idx = arr ? (arr[i] % chars.length) : Math.floor(Math.random() * chars.length);
    rnd += chars[idx];
  }
  pwInp.value = rnd;
  pwInp.type = "text";
  pwInp.focus();
  pwInp.select();
}

export async function submitRegionDirectResetPw() {
  if (blockIfNotRegion("Đặt lại mật khẩu trực tiếp")) return;
  const uid = String(document.getElementById("rrResetTargetUid")?.value || "").trim();
  const newPassword = String(document.getElementById("rrResetNewPw")?.value || "");
  const mustChangePw = !!document.getElementById("rrResetMustChange")?.checked;
  const errEl = document.getElementById("rrResetPwErr");
  const btn = document.getElementById("btnSubmitRegionResetPw");

  if (!uid) { if (errEl) errEl.textContent = "Thiếu UID tài khoản đích."; return; }
  if (newPassword.length < 6) { if (errEl) errEl.textContent = "Mật khẩu mới tối thiểu 6 ký tự."; return; }
  if (btn && btn.disabled) return;
  if (btn) btn.disabled = true;
  if (errEl) errEl.textContent = "⏳ Đang cập nhật mật khẩu trên Firebase Auth...";

  try {
    const storeId = getCloudStoreId(getSavedCloudConfig());
    const meta = rrAccountMetaCache[uid] || {};
    await resetPasswordViaCloudGateway(storeId, { uid, newPassword, mustChangePw });
    // V16.0 (L1): TK cấp bằng mã tạm tra email qua khóa gắn mật khẩu -> ghi lại khóa theo mật khẩu mới.
    if (meta.uname && typeof regionRewriteLoginAliasForNewPw === "function") {
      try { await regionRewriteLoginAliasForNewPw(storeId, meta.uname, newPassword); }
      catch (e) { console.warn("Chưa cập nhật được khóa tra cứu tên đăng nhập:", e); }
    }
    try {
      auditLog("Đặt lại MK trực tiếp (Gateway)", `${meta.displayName || uid} • Bắt buộc đổi MK: ${mustChangePw ? "Có" : "Không"}`);
    } catch {}
    closeRegionDirectResetPwModal();
    loadRegionRolesList();
    showQuickToast("✅ Đã đặt lại mật khẩu thành công!");
    uiAlert(`✅ Đã đặt lại mật khẩu trực tiếp cho ${meta.displayName || uid}!\n\nMật khẩu mới đã có hiệu lực ngay${mustChangePw ? " (lần đăng nhập kế tiếp sẽ yêu cầu tự đổi mật khẩu cá nhân)." : "."}`);
  } catch (err) {
    if (errEl) errEl.textContent = "✖ Không đặt lại được MK: " + (err && err.message ? err.message : err);
  } finally {
    if (btn && btn.isConnected) btn.disabled = false;
  }
}

export function sanitizeNotifySafeKey(raw) {
  return String(raw || "").trim().replace(/[^a-zA-Z0-9_.:-]/g, "_").slice(0, 120);
}

export function buildStaffCloseNotificationText(info) {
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

export function buildEndOfDayReportNotificationText(dayNum, opts) {
  const dayN = parseStrictIntIndex(dayNum);
  const m = ensureMonth();
  const d = (m && m.days && m.days[dayN]) ? m.days[dayN] : createEmptyDay();
  const c = calcDay(dayN);
  const st = getMgrReceiptStatus(dayN);
  const cfg = getGatewayPublicConfig();
  const storeName = cfg.storeName || ((typeof getCloudStoreId === "function" && typeof getSavedCloudConfig === "function") ? getCloudStoreId(getSavedCloudConfig()) : "") || "HNI23";
  const dStr = `${String(dayN).padStart(2, "0")}/${String(currentMonth).padStart(2, "0")}/${currentYear}`;
  const lockTxt = d.locked ? "🔒 Đã khóa sổ" : "🔓 Chưa khóa sổ";

  const lines = [
    `📊 BÁO CÁO TỔNG KẾT CUỐI NGÀY — ${storeName}`,
    `📅 Ngày: ${dStr} • ${lockTxt}`,
    `💰 Tổng nộp: ${fmt(c.tongChot)}đ`,
    `📱 Bán máy: ${fmt(c.tongBM)}đ`,
    `🛠 Dịch vụ: ${fmt(c.tongDV)}đ`,
    `⚖️ Tổng lệch: ${fmtSigned(c.tongDiffNV)}đ (tiền mặt NV đếm ${fmt(c.tongNopNV)}đ)`
  ];

  // dòng NV gọn (BM/DV/lệch); lý do lệch & ghi chú chỉ ghi 1 lần ở "Ghi chú trong ngày".
  const staffLines = [];
  const list = Array.isArray(st && st.list) ? st.list : [];
  list.forEach(x => {
    const bm = Math.round(Number(c.bmCash && c.bmCash[x.s]) || 0);
    const dv = Math.round(Number(c.dvCash && c.dvCash[x.s]) || 0);
    if (x.confirmed) {
      const cfTime = (x.cf && x.cf.time) ? x.cf.time : "—";
      staffLines.push(`• ${x.name} ${cfTime} • BM ${fmt(bm)}đ • DV ${fmt(dv)}đ • ${x.diff ? `lệch ${fmtSigned(x.diff)}đ` : "khớp"}`);
    } else {
      staffLines.push(`• ${x.name} ⏳ chưa chốt • BM ${fmt(bm)}đ • DV ${fmt(dv)}đ • TM đã đếm ${fmt(x.nop)}đ`);
    }
  });
  const noteSum = buildDayNoteSummary(m, dayN, d, -1);

  if (staffLines.length) {
    lines.push("");
    lines.push("👥 Chi tiết nhân viên:");
    staffLines.forEach(l => lines.push(l));
  }
  if (noteSum.mgrLines.length || noteSum.staff.length) {
    lines.push("");
    lines.push("📝 Ghi chú trong ngày:");
    if (noteSum.mgrLines.length) lines.push(`- Cửa hàng: ${noteSum.mgrLines.join("\n  ")}`);
    noteSum.staff.forEach(x => lines.push(formatStaffNoteLine(x)));
  } else if (opts && opts.includeEmptyNoteLine) {
    lines.push("");
    lines.push("📝 Ghi chú: Không có ghi chú phát sinh.");
  }

  return lines.join("\n").slice(0, 4096);
}

export async function sendDirectBrowserNotification(channelCfg, meta) {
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

export async function dispatchDirectFromManagerBrowser(storeId, opts) {
  if (!fbDb || !cloudUser) return { ok: false, error: "NO_CLOUD" };
  const dedupeKey = sanitizeNotifySafeKey(opts.dedupeKey);
  if (dedupeKey && !opts.force) {
    try {
      const prev = (await fbDb.ref(`stores/${storeId}/notifySent/${dedupeKey}`).once("value")).val();
      if (prev && prev.ok) return { ok: true, deduped: true, via: "direct-manager", channels: prev.channels || [] };
    } catch {}
  }

  const pubCfg = getGatewayPublicConfig();
  let sec = null;
  try { sec = (await fbDb.ref(`stores/${storeId}/notifySecrets`).once("value")).val(); } catch {}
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
    } catch {}
  }
  return { ok: anyOk, via: "direct-manager", deduped: false, channels: results };
}

export async function dispatchHniNotification(opts) {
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
        } catch {}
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

export function notifyQueueSenderAllowed(byUid, nowOpt) {
  const uid = String(byUid || "").trim();
  if (!uid) return false;
  const now = Number(nowOpt) || Date.now();
  let map = {};
  try { map = JSON.parse(localStorage.getItem(NOTIFY_QUEUE_RATE_KEY) || "{}") || {}; } catch { map = {}; }
  Object.keys(map).forEach(u => {
    map[u] = (Array.isArray(map[u]) ? map[u] : []).filter(t => now - Number(t) < 3600000);
    if (!map[u].length) delete map[u];
  });
  const list = map[uid] || [];
  if (list.length >= NOTIFY_QUEUE_MAX_PER_HOUR) {
    try { localStorage.setItem(NOTIFY_QUEUE_RATE_KEY, JSON.stringify(map)); } catch {}
    return false;
  }
  list.push(now);
  map[uid] = list;
  try { localStorage.setItem(NOTIFY_QUEUE_RATE_KEY, JSON.stringify(map)); } catch {}
  return true;
}

export function stopNotifyQueueWatcher() {
  if (gwNotifyQueueRef) {
    try { gwNotifyQueueRef.off(); } catch {}
    setGwNotifyQueueRef(null);
  }
  setGwNotifyQueueStoreId("");
}

// khóa chống trùng của tin NV gửi qua hàng chờ chỉ được nằm trong vùng "staff_close_…".
// Trước đây NV đặt dedupeKey tùy ý (VD "cron_eod_2026_12_d7") -> máy Quản lý gửi hộ rồi ghi notifySent đúng khóa đó
// -> Cron tổng kết cuối ngày thấy "đã gửi" và bỏ qua.
export function staffQueueDedupeKey(rawKey, queueKey) {
  const a = sanitizeNotifySafeKey(rawKey);
  if (a.indexOf("staff_close_") === 0) return a;
  const b = sanitizeNotifySafeKey(queueKey);
  if (b.indexOf("staff_close_") === 0) return b;
  return sanitizeNotifySafeKey("staffq_" + b);
}

export function startNotifyQueueWatcher(storeId) {
  if (!fbDb || !cloudUser || isRealStaffAccount() || managerPreviewStaffMode) return;
  const sId = String(storeId || "").trim();
  if (!sId) return;
  if (gwNotifyQueueRef && gwNotifyQueueStoreId === sId) return;
  stopNotifyQueueWatcher();
  setGwNotifyQueueStoreId(sId);
  setGwNotifyQueueRef(fbDb.ref(`stores/${sId}/notifyQueue`));
  gwNotifyQueueRef.on("value", async snap => {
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
      if (String(item.eventType || "staff_close") !== "staff_close" || !notifyQueueSenderAllowed(item.byUid)) {
        try { await fbDb.ref(`stores/${sId}/notifyQueue/${k}`).remove(); } catch {}
        continue;
      }
      try {
        await dispatchHniNotification({
          eventType: item.eventType || "staff_close",
          title: item.title || "",
          text: item.text,
          dedupeKey: staffQueueDedupeKey(item.dedupeKey, k),
          force: false
        });
      } catch {}
      try { await fbDb.ref(`stores/${sId}/notifyQueue/${k}`).remove(); } catch {}
    }
  }, () => {});
}

// NV chốt lệch từ mức đặt trước trở lên -> báo ngay (kể cả khi tắt "Nhắn ngay khi NV xác nhận chốt").
export function isBigStaffDiff(info, cfg) {
  const thr = Math.max(0, Number(cfg && cfg.diffAlertVnd) || 0);
  return thr > 0 && Math.abs(Math.round(Number(info && info.diff) || 0)) >= thr;
}
export function maybeTriggerStaffCloseNotification(info) {
  const cfg = getGatewayPublicConfig();
  const big = isBigStaffDiff(info, cfg);
  if (!cfg.notifyEnabled || (!cfg.notifyOnStaffClose && !big)) return;
  const text = (big ? `🚨 LỆCH LỚN (từ ${fmt(cfg.diffAlertVnd)}đ trở lên)\n` : "") + buildStaffCloseNotificationText(info);
  const mk = (typeof getMonthKey === "function") ? getMonthKey() : "";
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

export function maybeTriggerAutoEodOnLock(dayNum, opts) {
  const cfg = getGatewayPublicConfig();
  const o = (opts && typeof opts === "object") ? opts : {};
  if (o.sendEodOverride === false) return;
  const shouldSend = (o.sendEodOverride === true) || (cfg.notifyEnabled && cfg.notifyOnDayLock);
  if (!shouldSend) return;
  const mk = (typeof getMonthKey === "function") ? getMonthKey() : "";
  const dedupeKey = sanitizeNotifySafeKey(`eod_lock_${mk}_d${dayNum}`);
  const text = buildEndOfDayReportNotificationText(dayNum, { includeEmptyNoteLine: true });
  dispatchHniNotification({
    eventType: "eod_report",
    title: `Tổng kết cuối ngày ${dayNum}`,
    text,
    dedupeKey,
    force: o.sendEodOverride === true
  }).then(res => {
    if (res && res.ok && !res.deduped) showQuickToast("📤 Đã tự gửi Báo cáo cuối ngày qua Telegram / Zalo!");
  }).catch(e => {
    console.warn("Báo cáo cuối ngày chưa gửi được:", e && e.message ? e.message : e);
  });
}

export async function sendTestNotificationFromUI() {
  if (blockIfStaffCloudAccount("Gửi tin thử Telegram / Zalo")) return;
  const msgEl = document.getElementById("gwNotifyStatusMsg");
  if (!fbDb || !cloudUser) { uiAlert("Hãy đăng nhập Cloud trước."); return; }
  if (msgEl) { msgEl.style.color = "#475569"; msgEl.textContent = "⏳ Đang gửi tin thử..."; }
  try {
    await saveGatewayAndNotifyConfigFromUI();
    const storeId = getCloudStoreId(getSavedCloudConfig());
    const text = `🔔 TIN THỬ TỪ CHỐT TIỀN HNI23 (${getAppVersion()})\n🏪 Kho: ${storeId}\n👤 Người thử: ${cloudUser.email || cloudUser.uid}\n🕒 Lúc: ${new Date().toLocaleString("vi-VN", { timeZone: "Asia/Ho_Chi_Minh" })}`;
    const res = await dispatchHniNotification({
      eventType: "test",
      title: "Tin thử HNI23",
      text,
      force: true
    });
    if (res && res.ok) {
      if (msgEl) { msgEl.style.color = "#15803d"; msgEl.textContent = `✅ Đã gửi tin thử thành công (${res.via || "ok"})!`; }
      showQuickToast("✅ Đã gửi tin thử Telegram / Zalo!");
    } else {
      throw new Error((res && res.message) || "Không có kênh nào phản hồi OK.");
    }
  } catch (err) {
    if (msgEl) { msgEl.style.color = "#b91c1c"; msgEl.textContent = `✖ Gửi tin thử thất bại: ${err && err.message ? err.message : err}`; }
  }
}

export async function sendManualEndOfDayNotification(optDayNum) {
  if (blockIfStaffCloudAccount("Gửi báo cáo tổng kết cuối ngày")) return;
  if (!fbDb || !cloudUser) { uiAlert("Hãy đăng nhập Cloud trước khi gửi báo cáo."); return; }
  let dayN = parseStrictIntIndex(optDayNum);
  if (!Number.isInteger(dayN) || dayN < 1 || dayN > 31) {
    if (typeof currentTab === "string" && currentTab.startsWith("day-")) dayN = parseStrictIntIndex(currentTab.slice(4));
    if (!Number.isInteger(dayN) || dayN < 1 || dayN > 31) dayN = new Date().getDate();
  }
  const msgEl = document.getElementById("gwNotifyStatusMsg");
  if (msgEl) { msgEl.style.color = "#475569"; msgEl.textContent = `⏳ Đang gửi báo cáo Ngày ${dayN}...`; }
  try {
    const text = buildEndOfDayReportNotificationText(dayN, { includeEmptyNoteLine: true });
    const res = await dispatchHniNotification({
      eventType: "eod_report",
      title: `Tổng kết Ngày ${dayN}/${currentMonth}/${currentYear}`,
      text,
      force: true
    });
    if (res && res.ok) {
      if (msgEl) { msgEl.style.color = "#15803d"; msgEl.textContent = `✅ Đã gửi báo cáo Ngày ${dayN}/${currentMonth} thành công!`; }
      showQuickToast(`📤 Đã gửi báo cáo Ngày ${dayN}/${currentMonth} qua Telegram / Zalo!`);
    } else {
      throw new Error((res && res.message) || "Chưa gửi được báo cáo.");
    }
  } catch (err) {
    if (msgEl) { msgEl.style.color = "#b91c1c"; msgEl.textContent = `✖ Gửi báo cáo lỗi: ${err && err.message ? err.message : err}`; }
    uiAlert(`✖ Không gửi được báo cáo: ${err && err.message ? err.message : err}`);
  }
}
