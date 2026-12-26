// @chunk admin
// Giao diện cài đặt Gateway, đặt lại mật khẩu trực tiếp và gửi thông báo Telegram / Zalo (tách vào chunk-admin).
import { getCloudNowMs } from "../core/cloud-clock.js";
import { buildCloudSecurityPublicPayloadObj } from "../cloud-sync/02-firebase-sdk-session.js";
import { pushCloudSecNode } from "../cloud-sync/03-apply-cloud-security-payload-obj.js";
import { getAppVersion } from "../core/01-core-dialogs-state.js";
import { getCloudStoreId, getSavedCloudConfig } from "../core/cloud-config.js";
import { swallow } from "../core/diag.js";
import { isStaffCloudAccount } from "../core/session-role.js";
import { uiAlert } from "../core/ui-dialogs.js";
import { showQuickToast } from "../core/ui-toast.js";
import { parseStrictIntIndex } from "../pure/day-staff.js";
import { vnClockDay } from "../pure/format-vn.js";
import { fbDb } from "../state/cloud-sync.js";
import { cloudUser } from "../state/session.js";
import { currentMonth, currentTab, currentYear } from "../state/core.js";
import { blockIfStaffCloudAccount } from "../core/manager-guard.js";
import { buildEndOfDayReportNotificationText } from "./10-end-of-day-report.js";
import { callHniCloudGateway, dispatchHniNotification } from "./09-gateway-notify-p2.js";
import { clearGatewayFormEdits, loadGatewaySecretsIntoForm, sanitizeTgLookupIds } from "./09c-gateway-form.js";
import { saveGatewayPublicConfigLocal } from "./09-gateway-notify.js";
import { getGatewayPublicConfig, normalizeGatewayUrl } from "../core/gateway-config.js";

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
    if (data && data.hasAppCheck) {
      try { const st = await callHniCloudGateway("/api/health?appcheck=1", "GET", null, cleanUrl); if (st && st.appCheckStats) Object.assign(data, { appCheckMode: st.appCheckMode, appCheckStats: st.appCheckStats }); } catch (e) { swallow(e, "09b-gateway-notify-ui:35"); }
    }
    if (stEl) {
      stEl.style.color = "#15803d";
      const parts = [
        data.hasServiceAccount ? "✓ Service Account" : "⚠️ Thiếu Service Account",
        data.hasFirebaseDb ? "✓ RTDB" : "⚠️ Thiếu RTDB",
        (String(document.getElementById("inpTgBotToken")?.value || "").trim() && (String(document.getElementById("inpTgChatId")?.value || "").trim() || String(document.getElementById("inpTgLookupIds")?.value || "").trim()))
          ? "✓ Telegram (cài trong app)"
          : (data.hasTelegram ? "✓ Telegram (dự phòng trên Worker)" : "⚠️ Chưa cài Telegram"),
        (data.hasZaloBot || data.hasZaloWebhook) ? "✓ Zalo Secret" : ""
      ].filter(Boolean).join(" • ");
      stEl.textContent = `✅ Gateway hoạt động (${data.version || getAppVersion()}): ${parts}${describeAppCheckStats(data)}`;
    }
  } catch (err) {
    if (stEl) {
      stEl.style.color = "#b91c1c";
      stEl.textContent = `✖ Không kết nối được Gateway: ${err && err.message ? err.message : err}`;
    }
  }
}

// V21.3: tóm tắt App Check 7 ngày từ /api/health?appcheck=1 — cho biết đã bật bắt buộc được chưa.
/** @param {any} data */
export function describeAppCheckStats(data) {
  if (!data || !data.hasAppCheck) return "";
  const st = data.appCheckStats;
  const mode = data.appCheckMode === "strict" ? "bắt buộc" : "theo dõi";
  if (!st || !st.total) return ` • App Check (${mode}): chưa có số liệu 7 ngày`;
  const tail = data.appCheckMode === "strict" ? "" : (st.readyForStrict ? " — ✓ đủ điều kiện bật bắt buộc" : " — chưa nên bật bắt buộc");
  return ` • App Check (${mode}) 7 ngày: ${st.validPct}% hợp lệ / ${st.total} yêu cầu (thiếu ${st.missing}, sai ${st.invalid})${tail}`;
}

export async function saveGatewayAndNotifyConfigFromUI() {
  if (blockIfStaffCloudAccount("Lưu cấu hình Cloud Gateway & Thông báo")) return false;
  const msgEl = document.getElementById("gwNotifyStatusMsg");
  const rawGw = String(document.getElementById("inpGatewayUrl")?.value || "").trim();
  const normGw = normalizeGatewayUrl(rawGw);
  if (rawGw && !normGw) {
    uiAlert("⚠️ URL Cloud Gateway không hợp lệ. Phải bắt đầu bằng https://... (hoặc http://localhost...).");
    return false;
  }
  const rawZaloWh = String(document.getElementById("inpZaloWebhookUrl")?.value || "").trim();
  const normZaloWh = normalizeGatewayUrl(rawZaloWh) || (/^https:\/\/[^\s]+$/i.test(rawZaloWh) ? rawZaloWh : "");
  if (rawZaloWh && !normZaloWh) {
    uiAlert("⚠️ URL Webhook Zalo không hợp lệ. Phải bắt đầu bằng https://...");
    return false;
  }
  // Mã Zalo không bao giờ là email: trình duyệt hay tự điền email đăng nhập vào ô này.
  const rawZaloId = String(document.getElementById("inpZaloChatId")?.value || "").trim();
  const zaloChatId = rawZaloId.includes("@") ? "" : rawZaloId;
  // Chưa đọc được token đang lưu trên Cloud mà ghi đè thì mất token: phải đọc xong mới lưu.
  const toCloud = !!(fbDb && cloudUser && navigator.onLine);
  if (toCloud && !(await loadGatewaySecretsIntoForm({ retryNow: true }))) {
    if (msgEl) { msgEl.style.color = "#b91c1c"; msgEl.textContent = "✖ CHƯA lưu: không đọc được token đang lưu trên Cloud."; }
    uiAlert("✖ CHƯA lưu cài đặt: app không đọc được token Telegram / Zalo đang lưu trên Cloud, lưu lúc này sẽ xóa mất token.\n\nKiểm tra mạng rồi bấm Lưu lại. Các ô bạn vừa sửa vẫn được giữ.");
    return false;
  }
  /** Ô số để trống thì dùng giá trị mặc định, không hiểu thành 0. @param {string} id */
  const numIn = (id) => { const v = String(document.getElementById(id)?.value ?? "").trim(); return v === "" ? undefined : Number(v); };

  const storeId = getCloudStoreId(getSavedCloudConfig());
  const pubCfg = saveGatewayPublicConfigLocal({
    gatewayUrl: normGw,
    notifyEnabled: !!document.getElementById("chkNotifyEnabled")?.checked,
    notifyOnStaffClose: !!document.getElementById("chkNotifyOnStaffClose")?.checked,
    notifyOnDayLock: !!document.getElementById("chkNotifyOnDayLock")?.checked,
    diffAlertVnd: Number(String(document.getElementById("inpDiffAlertVnd")?.value ?? "200000").replace(/[^\d]/g, "") || 0),
    weeklyReport: !!document.getElementById("chkWeeklyReport")?.checked,
    errorDigest: !!document.getElementById("chkErrorDigest")?.checked,
    autoCronEod: !!document.getElementById("chkAutoCronEod")?.checked,
    eodHourVN: numIn("inpNotifyEodHour"),
    eodMinuteVN: numIn("inpNotifyEodMinute"),
    remindPending: !!document.getElementById("chkRemindPending")?.checked,
    remindHourVN: numIn("inpRemindHour"),
    notifySchedVer: 2,
    remindMinuteVN: numIn("inpRemindMinute"),
    tgChatId: String(document.getElementById("inpTgChatId")?.value || "").trim(),
    zaloMode: document.getElementById("selZaloMode")?.value === "bot" ? "bot" : "oa",
    zaloChatId,
    zaloWebhookUrl: normZaloWh,
    storeName: storeId || "HNI23"
  });

  if (toCloud && fbDb && cloudUser) {
    try {
      const secretsObj = {
        tgBotToken: String(document.getElementById("inpTgBotToken")?.value || "").trim(),
        tgChatId: pubCfg.tgChatId,
        tgLookupIds: sanitizeTgLookupIds(document.getElementById("inpTgLookupIds")?.value),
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
      await pushCloudSecNode(storeId, "securityPublic", buildCloudSecurityPublicPayloadObj(), Date.now(), cloudUser.email || "manager");
      if (msgEl) { msgEl.style.color = "#15803d"; msgEl.textContent = "✅ Đã lưu cấu hình Gateway & Thông báo lên Cloud."; }
      clearGatewayFormEdits();
      loadGatewaySecretsIntoForm({ retryNow: true });
    } catch (err) {
      if (msgEl) { msgEl.style.color = "#b45309"; msgEl.textContent = `⚠️ Đã lưu trên máy này, lỗi đồng bộ Cloud: ${err && err.message ? err.message : err}`; }
      return false;
    }
  } else if (msgEl) {
    msgEl.style.color = "#15803d";
    msgEl.textContent = "✅ Đã lưu cấu hình Gateway & Thông báo trên máy này.";
  }
  showQuickToast("✅ Đã lưu cấu hình Gateway & Thông báo!");
  const usedGw = getGatewayPublicConfig().gatewayUrl;
  if (normGw && usedGw !== normGw && msgEl) msgEl.textContent += ` Địa chỉ Gateway giữ theo bản Web đang chạy: ${usedGw}`;
  return true;
}

export async function enableTelegramLookupFromUI() {
  const msgEl = document.getElementById("gwNotifyStatusMsg");
  /** @param {string} color @param {string} text */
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
    const kbIds = [...(Array.isArray(data.keyboard) ? data.keyboard : []), ...(Array.isArray(data.privateChats) ? data.privateChats.filter((/** @type {HniTgChat} */ x) => !x.main) : [])]
      .filter(k => k && k.sent).map(k => String(k.chatId));
    const allPrivate = kbIds.length > 0 && kbIds.every(id => id.charAt(0) !== "-");
    const whereTxt = !kbIds.length ? "Telegram" : (allPrivate ? "chat riêng với bot" : (kbIds.some(id => id.charAt(0) !== "-") ? "nhóm và chat riêng" : "nhóm Telegram"));
    const tgOkMsg = `✅ Đã bật tra cứu và gửi bảng nút cố định dưới khung chat vào ${whereTxt}${kbIds.length ? ` (ID ${kbIds.join(", ")})` : ""}. Gõ /menu để mở lại bảng nút, hoặc gõ lệnh ${(data.commands || ["/nv", "/ngay", "/help"]).filter((/** @type {string} */ c) => c !== "/menu").join(", ")} (vd: /nv An 5).`;
    const removedGroups = (Array.isArray(data.keyboard) ? data.keyboard : []).filter((/** @type {HniTgChat} */ k) => k && k.removed).map((/** @type {HniTgChat} */ k) => String(k.chatId));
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






export async function sendTestNotificationFromUI() {
  if (blockIfStaffCloudAccount("Gửi tin thử Telegram / Zalo")) return;
  const msgEl = document.getElementById("gwNotifyStatusMsg");
  if (!fbDb || !cloudUser) { uiAlert("Hãy đăng nhập Cloud trước."); return; }
  if (msgEl) { msgEl.style.color = "#475569"; msgEl.textContent = "⏳ Đang gửi tin thử..."; }
  try {
    if (!(await saveGatewayAndNotifyConfigFromUI())) return;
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

/** @param {number} [optDayNum] */
export async function sendManualEndOfDayNotification(optDayNum) {
  if (blockIfStaffCloudAccount("Gửi báo cáo tổng kết cuối ngày")) return;
  if (!fbDb || !cloudUser) { uiAlert("Hãy đăng nhập Cloud trước khi gửi báo cáo."); return; }
  let dayN = parseStrictIntIndex(optDayNum);
  if (!Number.isInteger(dayN) || dayN < 1 || dayN > 31) {
    if (typeof currentTab === "string" && currentTab.startsWith("day-")) dayN = parseStrictIntIndex(currentTab.slice(4));
    if (!Number.isInteger(dayN) || dayN < 1 || dayN > 31) dayN = vnClockDay(getCloudNowMs());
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
      showQuickToast(`✈ Đã gửi báo cáo Ngày ${dayN}/${currentMonth} qua Telegram / Zalo!`);
    } else {
      throw new Error((res && res.message) || "Chưa gửi được báo cáo.");
    }
  } catch (err) {
    if (msgEl) { msgEl.style.color = "#b91c1c"; msgEl.textContent = `✖ Gửi báo cáo lỗi: ${err && err.message ? err.message : err}`; }
    uiAlert(`✖ Không gửi được báo cáo: ${err && err.message ? err.message : err}`);
  }
}
