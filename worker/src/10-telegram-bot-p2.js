// Phần 2 của 10-telegram-bot.js (V22.0: tách để mỗi file dưới 450 dòng code). File này chỉ import từ file gốc, file gốc không import ngược lại.
import { getFetch, getNowMs, jsonResponse, sanitizeStoreId } from "./01-config-http.js";
import { getGoogleAccessToken, rtdbRequest } from "./02-google-auth-rtdb.js";
import { verifyGatewayCaller } from "./03-caller-auth.js";
import { TG_MAX_MSG_CHARS } from "./04-notify-channels.js";
import { appendAuditLogServer } from "./05-admin-users.js";
import { parseTelegramCommand, TG_BARE_CMD_ACTIONS, TG_COMMANDS, TG_WEBHOOK_PREFIX } from "./09-telegram-texts.js";
import { TG_BACK_ROW, TG_KEYBOARD_TITLE, TG_MENU_TITLE, answerTelegramCallback, answerTelegramCommand, buildTgMenuKeyboard, buildTgReplyKeyboard, keyboardActionOf, loadStoreNotifyCfg, parseTgLookupIds, tgCall, tgCallJson, tgSend, timingSafeEqualStr } from "./10-telegram-bot.js";

/**
 * @param {Request} request
 * @param {WorkerEnv} env
 * @param {WorkerDeps} [deps]
 * @param {string} [rawStoreId]
 */
export async function handleTelegramWebhook(request, env, deps, rawStoreId) {
  const storeId = sanitizeStoreId(rawStoreId);
  if (!storeId) return new Response("bad store", { status: 404 });
  const accessToken = await getGoogleAccessToken(env, deps);
  const hook = await rtdbRequest(env, accessToken, `stores/${storeId}/notifyBotHook`, null, deps).catch(() => null);
  const given = request.headers.get("X-Telegram-Bot-Api-Secret-Token") || "";
  const expectedSecret = hook && typeof hook === "object" ? hook.secret : "";
  if (!hook || !(await timingSafeEqualStr(given, expectedSecret))) return new Response("forbidden", { status: 403 });

  const update = await request.json().catch(() => null);
  const cbq = update && update.callback_query;
  const msg = cbq ? cbq.message : (update && (update.message || update.edited_message));
  const text = !cbq && msg && typeof msg.text === "string" ? msg.text : "";
  // Luôn trả 200 cho Telegram (nếu không Telegram sẽ gửi lại mãi), kể cả tin không phải lệnh.
  const okResp = () => new Response(JSON.stringify({ ok: true }), { status: 200, headers: { "Content-Type": "application/json" } });
  const bareCmd = (!cbq && update && update.message && text.startsWith("/")) ? parseTelegramCommand(text) : null;
  const kbAct = (!cbq && update && update.message)
    ? (keyboardActionOf(text) || (bareCmd && !bareCmd.args ? (TG_BARE_CMD_ACTIONS[bareCmd.cmd] || "") : ""))
    : "";
  if (!cbq && !kbAct && !text.startsWith("/")) return okResp();

  const { pubCfg, secCfg, channelCfg } = await loadStoreNotifyCfg(env, accessToken, storeId, deps);
  const allowed = String(channelCfg.tgChatId || "").split(",").map(s => s.trim()).filter(Boolean);
  const chatId = String(msg && msg.chat && msg.chat.id !== undefined ? msg.chat.id : "");
  const isPrivate = !!(msg && msg.chat && msg.chat.type === "private");
  // V13.2: chat riêng với bot (có nút ☰ Menu xanh) chỉ dành cho Telegram ID Quản lý đã cài ở ô "Tra cứu riêng".
  const lookupIds = parseTgLookupIds(secCfg && secCfg.tgLookupIds);
  // V14.0: Quản lý có thể chọn "Chỉ cho tra cứu trong chat riêng" -> nhóm chỉ nhận thông báo, không trả lời lệnh tra cứu.
  const privateOnly = !!(secCfg && secCfg.tgLookupPrivateOnly === true);
  const allowedHere = (allowed.includes(chatId) && (isPrivate || !privateOnly)) || (isPrivate && lookupIds.includes(chatId));
  if (channelCfg.tgBotToken && isPrivate && !cbq && update.message && /^\/(id|myid)(@\w+)?$/i.test(text.trim())) {
    // Ai nhắn riêng /id cũng chỉ nhận lại ID của chính mình (không lộ số liệu), để Quản lý điền vào app.
    const fromId = String(msg.from && msg.from.id !== undefined ? msg.from.id : chatId);
    await tgSend(channelCfg.tgBotToken, chatId, `🆔 Telegram ID của bạn: ${fromId}\n${allowedHere ? "✅ Đã được phép tra cứu riêng với bot." : "Gửi số này cho Quản lý để điền vào ô \"Telegram ID tra cứu riêng\" trong app."}`, null, deps).catch(() => false);
    return okResp();
  }
  if (!channelCfg.tgBotToken || !chatId || !allowedHere) {
    if (cbq && channelCfg.tgBotToken) await tgCall(channelCfg.tgBotToken, "answerCallbackQuery", { callback_query_id: cbq.id }, deps).catch(() => false);
    // V14.0: nhóm đã cài nhưng tra cứu chỉ cho chat riêng -> nhắc 1 câu và gỡ bảng nút cũ dưới khung chat nhóm.
    if (channelCfg.tgBotToken && chatId && !isPrivate && privateOnly && allowed.includes(chatId) && !cbq && update.message) {
      await tgSend(channelCfg.tgBotToken, chatId, "🔒 Tra cứu chỉ dùng trong chat riêng với bot. Nhắn riêng cho bot để tra cứu.", msg.message_id, deps, { remove_keyboard: true }).catch(() => false);
      return okResp();
    }
    // V13.3: chat riêng chưa được cài -> báo rõ thay vì im lặng (không lộ số liệu).
    if (channelCfg.tgBotToken && chatId && isPrivate && !cbq && update.message) {
      await tgSend(channelCfg.tgBotToken, chatId, `🔒 Telegram ID ${chatId} chưa được cài để tra cứu.\nQuản lý điền số này vào ô "Telegram Chat ID nhận thông báo" (hoặc ô "Telegram ID chỉ để tra cứu") trong app, bấm 💾 Lưu cấu hình rồi bấm 🤖 Bật lệnh tra cứu Telegram.`, null, deps).catch(() => false);
    }
    return okResp();
  }

  const storeName = String(pubCfg.storeName || storeId);
  const token = channelCfg.tgBotToken;

  if (kbAct) {
    let out = {};
    try {
      out = await answerTelegramCallback({ env, accessToken, storeId, storeName, data: kbAct, nowMs: getNowMs(deps), deps });
    } catch (e) {
      out = { send: { text: `⚠️ Tra cứu lỗi: ${e.message || e}` } };
    }
    // Không có tin nhắn nút để sửa: gửi tin mới (kèm nút chọn ngày / nhân viên nếu có).
    const res = out.send || out.edit;
    if (res) await tgSend(token, chatId, res.text, msg.message_id, deps, res.markup).catch(() => false);
    else if (out.toast) await tgSend(token, chatId, out.toast, msg.message_id, deps).catch(() => false);
    return okResp();
  }

  if (cbq) {
    let out = {};
    try {
      out = await answerTelegramCallback({ env, accessToken, storeId, storeName, data: cbq.data, nowMs: getNowMs(deps), deps });
    } catch (e) {
      out = { send: { text: `⚠️ Tra cứu lỗi: ${e.message || e}`, markup: { inline_keyboard: [TG_BACK_ROW] } } };
    }
    await tgCall(token, "answerCallbackQuery", { callback_query_id: cbq.id, ...(out.toast ? { text: out.toast } : {}) }, deps).catch(() => false);
    if (out.edit && String(out.edit.text || "").length > TG_MAX_MSG_CHARS) {
      // V14.0: kết quả quá dài để sửa vào tin nút -> gửi thành (nhiều) tin mới.
      await tgSend(token, chatId, out.edit.text, null, deps, out.edit.markup).catch(() => false);
    } else if (out.edit) {
      await tgCall(token, "editMessageText", {
        chat_id: chatId, message_id: msg.message_id, text: out.edit.text, reply_markup: out.edit.markup
      }, deps).catch(() => false);
    }
    if (out.send) await tgSend(token, chatId, out.send.text, null, deps, out.send.markup).catch(() => false);
    return okResp();
  }

  const parsedCmd = parseTelegramCommand(text);
  if (parsedCmd && (parsedCmd.cmd === "menu" || parsedCmd.cmd === "start")) {
    await tgSend(token, chatId, TG_MENU_TITLE, null, deps, buildTgMenuKeyboard()).catch(() => false);
    await tgSend(token, chatId, TG_KEYBOARD_TITLE, null, deps, buildTgReplyKeyboard()).catch(() => false);
    return okResp();
  }

  let reply = "";
  try {
    reply = await answerTelegramCommand({ env, accessToken, storeId, storeName, text, nowMs: getNowMs(deps), deps });
  } catch (e) {
    reply = `⚠️ Tra cứu lỗi: ${e.message || e}`;
  }
  if (reply) await tgSend(channelCfg.tgBotToken, chatId, reply, msg.message_id, deps).catch(() => false);
  return okResp();
}
function randomHex(bytes) {
  const a = new Uint8Array(bytes);
  crypto.getRandomValues(a);
  return Array.from(a, b => b.toString(16).padStart(2, "0")).join("");
}
/**
 * @param {Request} request
 * @param {WorkerEnv} env
 * @param {WorkerDeps} [deps]
 */
export async function handleTelegramWebhookSetup(request, env, deps) {
  const body = await request.json().catch(() => null);
  const auth = await verifyGatewayCaller(request, env, body?.storeId, ["region", "admin", "manager"], deps);
  if (!auth.ok) return jsonResponse(auth, auth.status || 403, request, env);
  const { secCfg, channelCfg } = await loadStoreNotifyCfg(env, auth.accessToken, auth.storeId, deps);
  if (!channelCfg.tgBotToken) {
    return jsonResponse({ ok: false, error: "NO_BOT_TOKEN", message: "Chưa cài Bot Token Telegram ở mục Thông báo." }, 400, request, env);
  }
  if (!channelCfg.tgChatId) {
    return jsonResponse({ ok: false, error: "NO_CHAT_ID", message: "Chưa cài Chat ID nhóm Telegram ở mục Thông báo." }, 400, request, env);
  }
  const secret = randomHex(24);
  const hookUrl = `${new URL(request.url).origin}${TG_WEBHOOK_PREFIX}${auth.storeId}`;
  const hookPath = `stores/${auth.storeId}/notifyBotHook`;
  let prevHook = null;
  let hadPrevRead = false;
  try {
    prevHook = await rtdbRequest(env, auth.accessToken, hookPath, null, deps);
    hadPrevRead = true;
  } catch { /* chưa đọc được webhook cũ: hadPrevRead=false, xử lý ở dưới */ }
  const restorePrevHook = async () => {
    if (!hadPrevRead) return;
    if (prevHook && typeof prevHook === "object") {
      await rtdbRequest(env, auth.accessToken, hookPath, { method: "PUT", body: prevHook }, deps).catch(() => {});
    } else {
      await rtdbRequest(env, auth.accessToken, hookPath, { method: "DELETE" }, deps).catch(() => {});
    }
  };
  await rtdbRequest(env, auth.accessToken, hookPath, {
    method: "PUT",
    body: { secret, url: hookUrl, setAt: new Date(getNowMs(deps)).toISOString(), by: auth.email || auth.uid }
  }, deps);
  const fetchImpl = getFetch(deps);
  const tgBase = `https://api.telegram.org/bot${encodeURIComponent(channelCfg.tgBotToken)}`;
  let res;
  try {
    res = await fetchImpl(`${tgBase}/setWebhook`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ url: hookUrl, secret_token: secret, allowed_updates: ["message", "edited_message", "callback_query"], drop_pending_updates: true })
    });
  } catch (e) {
    await restorePrevHook();
    throw e;
  }
  const j = await res.json().catch(() => ({}));
  if (!res.ok || j.ok === false) {
    await restorePrevHook();
    return jsonResponse({ ok: false, error: "TELEGRAM_SET_WEBHOOK_FAILED", message: j.description || `Telegram HTTP ${res.status}` }, 502, request, env);
  }
  await fetchImpl(`${tgBase}/setMyCommands`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ commands: TG_COMMANDS })
  }).catch(() => null);
  await appendAuditLogServer(env, auth.accessToken, auth.storeId, "Bật lệnh tra cứu Telegram", "", auth.email, deps).catch(() => {});

  // V13.1: gửi bảng nút cố định vào (các) nhóm đã cài và kiểm tra bot có đọc được chữ của nút không
  // (bot là Quản trị viên của nhóm, hoặc đã tắt Privacy Mode).
  const token = channelCfg.tgBotToken;
  const chatIds = String(channelCfg.tgChatId || "").split(",").map(x => x.trim()).filter(Boolean);
  const me = await tgCallJson(token, "getMe", {}, deps).catch(() => null);
  const meRes = me && me.result ? me.result : null;
  const canReadAll = !!(meRes && meRes.can_read_all_group_messages);
  const keyboardChats = [];
  const privateOnly = !!(secCfg && secCfg.tgLookupPrivateOnly === true);
  for (const cid of chatIds) {
    // V14.0: "Chỉ tra cứu trong chat riêng" -> gỡ bảng nút khỏi nhóm thay vì gửi.
    if (privateOnly && cid.charAt(0) === "-") {
      await tgSend(token, cid, "🔒 Tra cứu đã chuyển sang chat riêng với bot. Nhóm chỉ nhận thông báo.", null, deps, { remove_keyboard: true }).catch(() => null);
      keyboardChats.push({ chatId: cid, sent: false, removed: true, canReadButtons: true });
      continue;
    }
    let isAdmin = false;
    if (meRes && meRes.id && !canReadAll) {
      const mem = await tgCallJson(token, "getChatMember", { chat_id: cid, user_id: meRes.id }, deps).catch(() => null);
      const st = mem && mem.result ? mem.result.status : "";
      isAdmin = st === "administrator" || st === "creator";
    }
    const sent = await tgSend(token, cid, TG_KEYBOARD_TITLE, null, deps, buildTgReplyKeyboard()).catch(() => null);
    keyboardChats.push({ chatId: cid, sent: sent === true, canReadButtons: canReadAll || isAdmin || cid.charAt(0) !== "-" });
  }
  // V13.2: chat riêng của Quản lý: đặt nút ☰ Menu (danh sách lệnh) và gửi bảng nút.
  // Chat ID chính là ID cá nhân (số dương, không dùng nhóm) cũng được đặt nút ☰ Menu; bảng nút đã gửi ở trên.
  const privateChats = [];
  for (const pid of parseTgLookupIds(chatIds.join(","))) {
    await tgCall(token, "setChatMenuButton", { chat_id: pid, menu_button: { type: "commands" } }, deps).catch(() => false);
    privateChats.push({ chatId: pid, sent: true, main: true });
  }
  for (const pid of parseTgLookupIds(secCfg && secCfg.tgLookupIds)) {
    if (chatIds.includes(pid)) continue;
    await tgCall(token, "setChatMenuButton", { chat_id: pid, menu_button: { type: "commands" } }, deps).catch(() => false);
    const sent = await tgSend(token, pid, TG_KEYBOARD_TITLE, null, deps, buildTgReplyKeyboard()).catch(() => null);
    privateChats.push({ chatId: pid, sent: sent === true });
  }
  const needsAdmin = keyboardChats.some(k => !k.canReadButtons);
  return jsonResponse({
    ok: true,
    url: hookUrl,
    commands: TG_COMMANDS.map(c => "/" + c.command),
    keyboard: keyboardChats,
    privateChats,
    warning: needsAdmin
      ? "Bảng nút dưới khung chat đã gửi vào nhóm, nhưng bot chưa đọc được chữ khi bấm nút. Hãy đặt bot làm Quản trị viên của nhóm (Telegram → nhóm → Quản trị viên → Thêm) rồi bấm lại nút này. Nút trong /menu vẫn dùng được bình thường."
      : ""
  }, 200, request, env);
}
