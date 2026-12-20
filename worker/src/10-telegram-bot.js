// Tra cứu Telegram: bảng nút, trả lời lệnh / nút bấm, webhook và cài webhook.
// Phần của Cloudflare Worker Gateway (worker/src/index.js là điểm vào). wrangler deploy thẳng từ worker/src/index.js; build.py gom bản worker/hni23-gateway.js (không commit) cho unit test.
import { getFetch, getNowMs, jsonResponse, sanitizeStoreId } from "./01-config-http.js";
import { getGoogleAccessToken, rtdbRequest, unwrapRtdbPayload } from "./02-google-auth-rtdb.js";
import { verifyGatewayCaller } from "./03-caller-auth.js";
import { buildTelegramPayload, getEffectiveChannelConfig, splitTelegramText, TG_MAX_MSG_CHARS } from "./04-notify-channels.js";
import { appendAuditLogServer } from "./05-admin-users.js";
import { buildCronEodReportText, buildCronRemindText, getVietnamDateParts, hhmm, listPendingStaff, loadCronDayData } from "./07-cron-eod.js";
import { buildHd098Text, buildMonthDiffText, buildMonthTotalText, buildStaffDayText, daysInMonth, findStaffSlots, fmtDate, listHd098Days, loadMonthData, monthKeyOf, parseDayArg, parseMonthArg, parseTelegramCommand, staffNameAt, TG_BARE_CMD_ACTIONS, TG_COMMANDS, TG_WEBHOOK_PREFIX } from "./09-telegram-texts.js";

// Lưới các ngày đã lập HĐ 098 trong tháng + nút sang tháng trước.
export function buildTgHd098DayPicker(ym, dayList) {
  const pm = parseYm(ym);
  const rows = [];
  let row = [];
  for (const d of dayList) {
    row.push({ text: String(d), callback_data: `hd:${ym}:${d}` });
    if (row.length === 7) { rows.push(row); row = []; }
  }
  if (row.length) rows.push(row);
  const prev = pm.month === 1 ? { year: pm.year - 1, month: 12 } : { year: pm.year, month: pm.month - 1 };
  rows.push([{ text: `◀ Tháng ${prev.month}/${prev.year}`, callback_data: `ph:${ymOf(prev)}` }, ...TG_BACK_ROW]);
  return { inline_keyboard: rows };
}

function tgHelpText(storeName) {
  return [
    `🤖 Lệnh tra cứu — ${storeName}`,
    "/homnay — tổng tiền cửa hàng hôm nay • /chonngay — chọn ngày để xem.",
    "/nv Tên [ngày] — tiền nộp của 1 nhân viên (vd: /nv An 5). Bỏ ngày = hôm nay; gõ /nv không kèm tên để chọn nhân viên.",
    "/ngay [ngày] — tổng tiền cửa hàng 1 ngày (vd: /ngay 5, /ngay 5/11).",
    "/chuachot [ngày] — ai chưa xác nhận chốt tiền (mặc định hôm nay).",
    "/lech [tháng] — các lần nhân viên lệch tiền trong tháng (vd: /lech, /lech 11).",
    "/tongthang [tháng] — tổng tiền cả tháng của cửa hàng (vd: /tongthang 11/2026).",
    "/hd098 [ngày] — Hóa đơn 098 đã lập của 1 ngày (vd: /hd098 5, /hd098 5/11).",
    "Ngày ghi số ngày trong tháng này, hoặc ngày/tháng, ngày/tháng/năm.",
    "/menu hoặc /start — bảng nút bấm để tra cứu nhanh, không cần gõ lệnh. Nút ☰ Menu cạnh khung chat cũng có sẵn các lệnh này."
  ].join("\n");
}

/**
 * @param {WorkerEnv} env
 * @param {string} accessToken
 * @param {string} storeId
 * @param {WorkerDeps} [deps]
 */
export async function loadStoreNotifyCfg(env, accessToken, storeId, deps) {
  const [rawSecPub, secCfg] = await Promise.all([
    rtdbRequest(env, accessToken, `stores/${storeId}/securityPublic`, null, deps).catch(() => null),
    rtdbRequest(env, accessToken, `stores/${storeId}/notifySecrets`, null, deps).catch(() => null)
  ]);
  const secPub = unwrapRtdbPayload(rawSecPub);
  const pubCfg = (secPub && secPub.gatewayCfg) || (rawSecPub && rawSecPub.gatewayCfg) || {};
  return { pubCfg, secCfg, channelCfg: getEffectiveChannelConfig(env, pubCfg, secCfg) };
}

// V15.5: lệnh tra cứu Telegram — đọc Firebase lỗi thì báo rõ "chưa đọc được", không trả "0đ / chưa có số liệu" sai sự thật.
export const TG_READ_FAIL_TEXT = "⚠️ Chưa đọc được số liệu từ Firebase (mạng hoặc máy chủ đang lỗi). Vui lòng thử lại sau ít phút.";
class TgLookupReadError extends Error {}
/**
 * @param {WorkerEnv} env
 * @param {string} accessToken
 * @param {string} storeId
 * @param {string} mk
 * @param {number} day
 * @param {WorkerDeps} [deps]
 */
async function loadLookupDayData(env, accessToken, storeId, mk, day, deps) {
  const r = await loadCronDayData(env, accessToken, storeId, mk, day, deps);
  if (r.dataReadError) throw new TgLookupReadError(r.readError);
  return r;
}
/**
 * @param {WorkerEnv} env
 * @param {string} accessToken
 * @param {string} storeId
 * @param {string} mk
 * @param {WorkerDeps} [deps]
 */
async function loadLookupMonthData(env, accessToken, storeId, mk, deps) {
  const r = await loadMonthData(env, accessToken, storeId, mk, deps);
  if (r.readError) throw new TgLookupReadError(r.readError);
  return r;
}
/**
 * @param {{ env: WorkerEnv, accessToken: string, storeId: string, storeName: string, text: string, nowMs: number, deps?: WorkerDeps }} args
 */
export async function answerTelegramCommand(args) {
  try {
    return await answerTelegramCommandInner(args);
  } catch (e) {
    if (e instanceof TgLookupReadError) return TG_READ_FAIL_TEXT;
    throw e;
  }
}

/**
 * @param {{ env: WorkerEnv, accessToken: string, storeId: string, storeName: string, text: string, nowMs: number, deps?: WorkerDeps }} opts
 */
async function answerTelegramCommandInner({ env, accessToken, storeId, storeName, text, nowMs, deps }) {
  const parsed = parseTelegramCommand(text);
  if (!parsed) return "";
  const vn = getVietnamDateParts(nowMs);
  const { cmd, args } = parsed;
  if (cmd === "help" || cmd === "huongdan") return tgHelpText(storeName);

  if (cmd === "ngay") {
    const p = parseDayArg(args, vn);
    if (!p) return "Ngày không hợp lệ. Ví dụ: /ngay 5 hoặc /ngay 5/11";
    const { dayObj, monthStaff } = await loadLookupDayData(env, accessToken, storeId, monthKeyOf(p), p.day, deps);
    return buildCronEodReportText({ storeId, storeName, dateStr: fmtDate(p), dayObj, monthStaff })
      .replace("📊 TỔNG KẾT CUỐI NGÀY (TỰ ĐỘNG)", "📊 TRA CỨU NGÀY");
  }

  if (cmd === "nv") {
    // Số ở cuối (5, 5/11, 5/11/2026) là ngày; phần còn lại là tên.
    const m = /^(.*?)(?:\s+(\d{1,2}(?:[/.-]\d{1,2}(?:[/.-]\d{2,4})?)?))?$/.exec(args);
    const nameQ = (m && m[1] || "").trim();
    if (!nameQ) return "Gõ tên nhân viên. Ví dụ: /nv An 5";
    const p = parseDayArg(m && m[2], vn);
    if (!p) return "Ngày không hợp lệ. Ví dụ: /nv An 5 hoặc /nv An 5/11";
    const { dayObj, monthStaff } = await loadLookupDayData(env, accessToken, storeId, monthKeyOf(p), p.day, deps);
    const found = findStaffSlots(nameQ, dayObj, monthStaff);
    if (!found.length) return `Không tìm thấy nhân viên "${nameQ}" trong ngày ${fmtDate(p)}.`;
    return found.slice(0, 3)
      .map(f => buildStaffDayText({ storeName, dateStr: fmtDate(p), dayObj, slot: f.slot, name: f.name }))
      .join("\n\n")
      .slice(0, 4096);
  }

  if (cmd === "chuachot") {
    const p = parseDayArg(args, vn);
    if (!p) return "Ngày không hợp lệ. Ví dụ: /chuachot 5";
    const { dayObj, monthStaff } = await loadLookupDayData(env, accessToken, storeId, monthKeyOf(p), p.day, deps);
    if (dayObj.locked) return `🔒 Ngày ${fmtDate(p)} đã khóa sổ.`;
    const pending = listPendingStaff(dayObj, monthStaff);
    if (!pending.length) return `✅ Ngày ${fmtDate(p)}: không còn nhân viên nào chưa xác nhận chốt tiền.`;
    return buildCronRemindText({ storeId, storeName, dateStr: fmtDate(p), timeStr: `lúc ${hhmm(vn.hour, vn.minute)}`, pending })
      .replace("⏰ NHẮC CHỐT TIỀN", "⏳ CHƯA XÁC NHẬN CHỐT TIỀN");
  }

  if (cmd === "lech" || cmd === "tongthang") {
    const pm = parseMonthArg(args, vn);
    if (!pm) return `Tháng không hợp lệ. Ví dụ: /${cmd} 11 hoặc /${cmd} 11/2026`;
    const { days, monthStaff } = await loadLookupMonthData(env, accessToken, storeId, monthKeyOf(pm), deps);
    if (cmd === "lech") return buildMonthDiffText({ storeName, year: pm.year, month: pm.month, days, monthStaff });
    const isCurrent = pm.year === vn.year && pm.month === vn.month;
    return buildMonthTotalText({ storeName, year: pm.year, month: pm.month, days, monthStaff, uptoDay: isCurrent ? vn.day : 0 });
  }

  if (cmd === "hd098" || cmd === "hd") {
    const p = parseDayArg(args, vn);
    if (!p) return "Ngày không hợp lệ. Ví dụ: /hd098 5 hoặc /hd098 5/11";
    const { dayObj } = await loadLookupDayData(env, accessToken, storeId, monthKeyOf(p), p.day, deps);
    return buildHd098Text({ storeName, dateStr: fmtDate(p), dayObj });
  }

  return "Lệnh chưa hỗ trợ. Gõ /help để xem các lệnh tra cứu.";
}

async function tgCall(token, method, body, deps) {
  const res = await getFetch(deps)(`https://api.telegram.org/bot${encodeURIComponent(token)}/${method}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body)
  });
  return res.ok;
}

async function tgCallJson(token, method, body, deps) {
  const res = await getFetch(deps)(`https://api.telegram.org/bot${encodeURIComponent(token)}/${method}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body)
  });
  return res.json().catch(() => null);
}

async function tgSend(token, chatId, text, replyTo, deps, replyMarkup) {
  const parts = splitTelegramText(text);
  let ok = true;
  for (let i = 0; i < parts.length; i++) {
    /** @type {Record<string, any>} */
    const body = { ...buildTelegramPayload(chatId, parts[i]) };
    if (replyTo && i === 0) body.reply_to_message_id = replyTo;
    if (replyMarkup && i === parts.length - 1) body.reply_markup = replyMarkup;
    ok = (await tgCall(token, "sendMessage", body, deps)) && ok;
  }
  return ok;
}

// ==================== Bảng nút tra cứu (inline keyboard) ====================
// Dùng nút gắn dưới tin nhắn (callback_query) thay vì gõ lệnh: luôn tới được bot kể cả khi bot
// bật Privacy Mode trong nhóm. Dữ liệu nút (≤ 64 byte) mang theo tháng YYYYMM để bấm lại menu cũ
// sau khi sang tháng vẫn ra đúng tháng đã chọn.
const TG_MENU_TITLE = "📋 TRA CỨU NHANH — bấm 1 nút:";

export function buildTgMenuKeyboard() {
  return {
    inline_keyboard: [
      [{ text: "📊 Hôm nay", callback_data: "td" }, { text: "📅 Chọn ngày", callback_data: "pd" }],
      [{ text: "👤 Tiền nộp NV", callback_data: "pn" }, { text: "⏳ Chưa chốt", callback_data: "cc" }],
      [{ text: "⚖️ Lệch tháng", callback_data: "lt" }, { text: "📈 Tổng tháng", callback_data: "tt" }],
      [{ text: "📄 HĐ 098", callback_data: "ph" }, { text: "❓ Hướng dẫn", callback_data: "h" }]
    ]
  };
}

const TG_BACK_ROW = [{ text: "🏠 Menu", callback_data: "m" }];

// V13.1: Bảng nút cố định dưới khung chat (reply keyboard, is_persistent). Bấm nút = gửi đúng chữ trên nút
// vào nhóm; Worker đổi chữ đó sang cùng hành động với nút trong /menu. Chỉ nhận ở nhóm đã cài (tgChatId).
// Lưu ý Telegram: bot ở chế độ Privacy Mode chỉ thấy lệnh "/...", nên bot cần là Quản trị viên của nhóm
// (hoặc tắt Privacy Mode trong BotFather) thì mới nhận được chữ của nút.
export const TG_KEYBOARD_BUTTONS = [
  ["📊 Hôm nay", "td"], ["📅 Chọn ngày", "pd"],
  ["👤 Tiền nộp NV", "pn"], ["⏳ Chưa chốt", "cc"],
  ["⚖️ Lệch tháng", "lt"], ["📈 Tổng tháng", "tt"],
  ["📄 HĐ 098", "ph"], ["❓ Hướng dẫn", "h"]
];
const TG_KEYBOARD_ACTIONS = new Map(TG_KEYBOARD_BUTTONS.map(([label, act]) => [label.replace(/\uFE0F/g, ""), act]));
const TG_KEYBOARD_TITLE = "⌨️ Đã mở bảng nút tra cứu dưới khung chat. Bấm biểu tượng bàn phím cạnh khung chat để ẩn/hiện.";

export function buildTgReplyKeyboard() {
  const rows = [];
  for (let i = 0; i < TG_KEYBOARD_BUTTONS.length; i += 2) {
    rows.push(TG_KEYBOARD_BUTTONS.slice(i, i + 2).map(([label]) => ({ text: label })));
  }
  return { keyboard: rows, is_persistent: true, resize_keyboard: true, input_field_placeholder: "Chọn tra cứu ở bảng nút…" };
}

export function parseTgLookupIds(raw) {
  return String(raw || "").split(/[\s,;]+/).map(s => s.trim()).filter(s => /^[1-9]\d{3,15}$/.test(s)).slice(0, 20);
}

export function keyboardActionOf(text) {
  return TG_KEYBOARD_ACTIONS.get(String(text || "").trim().replace(/\uFE0F/g, "")) || "";
}

function ymOf(p) {
  return `${p.year}${String(p.month).padStart(2, "0")}`;
}

function parseYm(ym) {
  const m = /^(\d{4})(\d{2})$/.exec(String(ym || ""));
  if (!m) return null;
  const year = +m[1];
  const month = +m[2];
  return month >= 1 && month <= 12 ? { year, month } : null;
}

// Lưới ngày 1..(hôm nay nếu là tháng này, hết tháng nếu tháng cũ), 7 nút/hàng, ngày mới nhất ở đầu.
export function buildTgDayPicker(prefix, ym, vn) {
  const pm = parseYm(ym);
  const last = (pm.year === vn.year && pm.month === vn.month) ? vn.day : daysInMonth(pm.year, pm.month);
  const rows = [];
  let row = [];
  for (let d = last; d >= 1; d--) {
    row.push({ text: String(d), callback_data: `${prefix}:${ym}:${d}` });
    if (row.length === 7) { rows.push(row); row = []; }
  }
  if (row.length) rows.push(row);
  rows.push(TG_BACK_ROW);
  return { inline_keyboard: rows };
}

export function buildTgStaffPicker(dayObj, monthStaff, ym) {
  const rows = [];
  let row = [];
  for (let i = 0; i < 9; i++) {
    const name = staffNameAt(dayObj, monthStaff, i);
    if (!name) continue;
    row.push({ text: `👤 ${name}`.slice(0, 40), callback_data: `n:${ym}:${i}` });
    if (row.length === 2) { rows.push(row); row = []; }
  }
  if (row.length) rows.push(row);
  rows.push(TG_BACK_ROW);
  return { inline_keyboard: rows };
}

// Trả về { edit?: {text, markup}, send?: {text, markup}, toast?: string } cho 1 lần bấm nút.
/**
 * @param {{ env: WorkerEnv, accessToken: string, storeId: string, storeName: string, data: string, nowMs: number, deps?: WorkerDeps }} args
 */
export async function answerTelegramCallback(args) {
  try {
    return await answerTelegramCallbackInner(args);
  } catch (e) {
    if (e instanceof TgLookupReadError) return { send: { text: TG_READ_FAIL_TEXT, markup: { inline_keyboard: [TG_BACK_ROW] } } };
    throw e;
  }
}

/**
 * @param {{ env: WorkerEnv, accessToken: string, storeId: string, storeName: string, data: string, nowMs: number, deps?: WorkerDeps }} opts
 */
async function answerTelegramCallbackInner({ env, accessToken, storeId, storeName, data, nowMs, deps }) {
  const vn = getVietnamDateParts(nowMs);
  const today = { year: vn.year, month: vn.month, day: vn.day };
  const curYm = ymOf(today);
  const back = { inline_keyboard: [TG_BACK_ROW] };
  const parts = String(data || "").split(":");
  const act = parts[0];

  if (act === "m") return { edit: { text: TG_MENU_TITLE, markup: buildTgMenuKeyboard() } };
  if (act === "h") return { send: { text: tgHelpText(storeName), markup: back } };

  if (act === "td" || act === "d") {
    let p = today;
    if (act === "d") {
      const pm = parseYm(parts[1]);
      const day = +parts[2];
      if (!pm || !(day >= 1 && day <= daysInMonth(pm.year, pm.month))) return { toast: "Ngày không hợp lệ" };
      p = { ...pm, day };
    }
    const { dayObj, monthStaff } = await loadLookupDayData(env, accessToken, storeId, monthKeyOf(p), p.day, deps);
    const text = buildCronEodReportText({ storeId, storeName, dateStr: fmtDate(p), dayObj, monthStaff })
      .replace("📊 TỔNG KẾT CUỐI NGÀY (TỰ ĐỘNG)", "📊 TRA CỨU NGÀY");
    return { send: { text, markup: back } };
  }

  if (act === "pd") {
    return { edit: { text: `📅 Chọn ngày tháng ${vn.month}/${vn.year} để xem tổng tiền cửa hàng:`, markup: buildTgDayPicker("d", curYm, vn) } };
  }

  if (act === "pn") {
    const { dayObj, monthStaff } = await loadLookupDayData(env, accessToken, storeId, monthKeyOf(today), today.day, deps);
    const markup = buildTgStaffPicker(dayObj, monthStaff, curYm);
    if (markup.inline_keyboard.length === 1) return { send: { text: "Tháng này chưa có danh sách nhân viên.", markup: back } };
    return { edit: { text: "👤 Chọn nhân viên:", markup } };
  }

  if (act === "n") {
    const pm = parseYm(parts[1]);
    const slot = +parts[2];
    if (!pm || !(slot >= 0 && slot < 9)) return { toast: "Nút không hợp lệ" };
    const { dayObj, monthStaff } = await loadLookupDayData(env, accessToken, storeId, monthKeyOf({ ...pm, day: 1 }), 1, deps);
    const name = staffNameAt(dayObj, monthStaff, slot) || `NV ${slot + 1}`;
    const picker = buildTgDayPicker(`nd:${slot}`, parts[1], vn);
    return { edit: { text: `👤 ${name} — chọn ngày tháng ${pm.month}/${pm.year}:`, markup: picker } };
  }

  if (act === "nd") {
    const slot = +parts[1];
    const pm = parseYm(parts[2]);
    const day = +parts[3];
    if (!pm || !(slot >= 0 && slot < 9) || !(day >= 1 && day <= daysInMonth(pm.year, pm.month))) return { toast: "Nút không hợp lệ" };
    const p = { ...pm, day };
    const { dayObj, monthStaff } = await loadLookupDayData(env, accessToken, storeId, monthKeyOf(p), p.day, deps);
    const name = staffNameAt(dayObj, monthStaff, slot) || `NV ${slot + 1}`;
    const text = buildStaffDayText({ storeName, dateStr: fmtDate(p), dayObj, slot, name });
    return { send: { text, markup: { inline_keyboard: [[{ text: `📅 Ngày khác của ${name}`.slice(0, 40), callback_data: `n:${parts[2]}:${slot}` }], TG_BACK_ROW] } } };
  }

  if (act === "ph") {
    const ym = parts[1] ? parts[1] : curYm;
    const pm = parseYm(ym);
    if (!pm || ym > curYm) return { toast: "Tháng không hợp lệ" };
    const { days } = await loadLookupMonthData(env, accessToken, storeId, monthKeyOf(pm), deps);
    const list = listHd098Days(days);
    const title = list.length
      ? `📄 Hóa đơn 098 tháng ${pm.month}/${pm.year} — chọn ngày đã lập:`
      : `📄 Tháng ${pm.month}/${pm.year} chưa có ngày nào lập Hóa đơn 098.`;
    return { edit: { text: title, markup: buildTgHd098DayPicker(ym, list) } };
  }

  if (act === "hd") {
    const pm = parseYm(parts[1]);
    const day = +parts[2];
    if (!pm || !(day >= 1 && day <= daysInMonth(pm.year, pm.month))) return { toast: "Nút không hợp lệ" };
    const p = { ...pm, day };
    const { dayObj } = await loadLookupDayData(env, accessToken, storeId, monthKeyOf(p), p.day, deps);
    const text = buildHd098Text({ storeName, dateStr: fmtDate(p), dayObj });
    return { send: { text, markup: { inline_keyboard: [[{ text: "📄 Ngày khác", callback_data: `ph:${parts[1]}` }], TG_BACK_ROW] } } };
  }

  const cmdMap = { cc: "/chuachot", lt: "/lech", tt: "/tongthang" };
  if (cmdMap[act]) {
    const text = await answerTelegramCommand({ env, accessToken, storeId, storeName, text: cmdMap[act], nowMs, deps });
    return { send: { text, markup: back } };
  }
  return { toast: "Nút đã cũ, gõ /menu để mở lại bảng nút." };
}

export async function timingSafeEqualStr(a, b) {
  const x = String(a || "");
  const y = String(b || "");
  const enc = new TextEncoder();
  const [hx, hy] = await Promise.all([
    crypto.subtle.digest("SHA-256", enc.encode(x)),
    crypto.subtle.digest("SHA-256", enc.encode(y))
  ]);
  let eq = false;
  if (typeof crypto !== "undefined" && crypto.subtle && typeof crypto.subtle.timingSafeEqual === "function") {
    eq = crypto.subtle.timingSafeEqual(hx, hy);
  } else {
    const bx = new Uint8Array(hx);
    const by = new Uint8Array(hy);
    let diff = 0;
    for (let i = 0; i < bx.length; i++) diff |= bx[i] ^ by[i];
    eq = diff === 0;
  }
  return eq && x.length > 0 && y.length > 0;
}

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
  const body = await request.json().catch(() => ({}));
  const auth = await verifyGatewayCaller(request, env, body.storeId, ["region", "admin", "manager"], deps);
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
  await appendAuditLogServer(env, auth.accessToken, auth.storeId, "telegram_webhook_set", hookUrl, auth.email, deps).catch(() => {});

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
