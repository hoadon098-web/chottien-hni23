// Giao diện cài đặt Gateway, đặt lại mật khẩu trực tiếp và gửi thông báo Telegram / Zalo (tách vào chunk-admin).
import { RR_ROLE_LABEL } from "../pure/app-keys.js";
import { auditLog } from "./04-late-submits-audit-backup.js";
import { isStaffCloudAccount, resetPwFieldAndEye } from "./06-staff-code-unlock.js";
import { blockIfNotRegion } from "./06-staff-code-unlock-p2.js";
import { blockIfStaffCloudAccount } from "./07-act-as-staff.js";
import { buildCloudSecurityPublicPayloadObj, getCloudStoreId, getSavedCloudConfig } from "../cloud-sync/02-firebase-sdk-session.js";
import { getCloudNowMs } from "../cloud-sync/01-cloud-config-core.js";
import { vnClockDay } from "../pure/format-vn.js";
import { getAppVersion } from "../core/01-core-dialogs-state.js";
import { cloudPendingDirtyKeys, currentMonth, currentTab, currentYear } from "../state/core.js";
import { cloudUser, fbDb } from "../state/cloud-sync.js";
import { escXml, showQuickToast } from "../core/ui-toast.js";
import { rrAccountMetaCache } from "../state/undo-auth-admin.js";
import { loadRegionRolesList } from "../core/ports.js";
import { parseStrictIntIndex } from "../pure/day-staff.js";
import { pushCloudSecNode } from "../cloud-sync/03-conflict-backup.js";
import { aliasLoginBaseName, regionRewriteLoginAliasForNewPw } from "./02-roles-login-session.js";
import { scheduleCloudDirtySync } from "../cloud-sync/11-push-dirty.js";
import { buildEndOfDayReportNotificationText, callHniCloudGateway, getGatewayPublicConfig, normalizeGatewayUrl, sanitizeTgLookupIds, saveGatewayPublicConfigLocal } from "./09-gateway-notify.js";
import { dispatchHniNotification } from "./09-gateway-notify-p2.js";
import { setHtml } from "../core/safe-html.js";
import { uiAlert } from "../core/ui-dialogs.js";
import { swallow } from "../core/diag.js";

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
export function describeAppCheckStats(data) {
  if (!data || !data.hasAppCheck) return "";
  const st = data.appCheckStats;
  const mode = data.appCheckMode === "strict" ? "bắt buộc" : "theo dõi";
  if (!st || !st.total) return ` • App Check (${mode}): chưa có số liệu 7 ngày`;
  const tail = data.appCheckMode === "strict" ? "" : (st.readyForStrict ? " — ✓ đủ điều kiện bật bắt buộc" : " — chưa nên bật bắt buộc");
  return ` • App Check (${mode}) 7 ngày: ${st.validPct}% hợp lệ / ${st.total} yêu cầu (thiếu ${st.missing}, sai ${st.invalid})${tail}`;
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
    errorDigest: !!document.getElementById("chkErrorDigest")?.checked,
    autoCronEod: !!document.getElementById("chkAutoCronEod")?.checked,
    eodHourVN: Number(document.getElementById("inpNotifyEodHour")?.value ?? 22),
    eodMinuteVN: Number(document.getElementById("inpNotifyEodMinute")?.value ?? 30),
    remindPending: !!document.getElementById("chkRemindPending")?.checked,
    remindHourVN: Number(document.getElementById("inpRemindHour")?.value ?? 16),
    notifySchedVer: 2,
    remindMinuteVN: Number(document.getElementById("inpRemindMinute")?.value ?? 0),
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
    const res = await resetPasswordViaCloudGateway(storeId, { uid, newPassword, mustChangePw });
    const aliasUser = (res && res.email)
      ? (typeof aliasLoginBaseName === "function" ? aliasLoginBaseName(res.email) : "")
      : ((typeof aliasLoginBaseName === "function" && aliasLoginBaseName(meta.uname)) || meta.uname || "");
    if (aliasUser && typeof regionRewriteLoginAliasForNewPw === "function") {
      try { await regionRewriteLoginAliasForNewPw(storeId, aliasUser, newPassword); }
      catch (e) { console.warn("Chưa cập nhật được khóa tra cứu tên đăng nhập:", e); }
    }
    try {
      auditLog("Đặt lại MK trực tiếp (Gateway)", `${meta.displayName || uid} • Bắt buộc đổi MK: ${mustChangePw ? "Có" : "Không"}`);
    } catch (e) { swallow(e, "09b-gateway-notify-ui:273"); }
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
      showQuickToast(`📤 Đã gửi báo cáo Ngày ${dayN}/${currentMonth} qua Telegram / Zalo!`);
    } else {
      throw new Error((res && res.message) || "Chưa gửi được báo cáo.");
    }
  } catch (err) {
    if (msgEl) { msgEl.style.color = "#b91c1c"; msgEl.textContent = `✖ Gửi báo cáo lỗi: ${err && err.message ? err.message : err}`; }
    uiAlert(`✖ Không gửi được báo cáo: ${err && err.message ? err.message : err}`);
  }
}
