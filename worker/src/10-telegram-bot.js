// Tra cứu Telegram: bảng nút, trả lời lệnh / nút bấm, webhook và cài webhook.
// Phần của Cloudflare Worker Gateway (worker/src/index.js là điểm vào). wrangler deploy thẳng từ worker/src/index.js; build.py gom bản worker/hni23-gateway.js (không commit) cho unit test.
import { getFetch } from "./01-config-http.js";
import { rtdbRequest, unwrapRtdbPayload } from "./02-google-auth-rtdb.js";
import { buildTelegramPayload, getEffectiveChannelConfig, splitTelegramText } from "./04-notify-channels.js";
import { buildCronEodReportText, buildCronRemindText, getVietnamDateParts, hhmm, listPendingStaff, loadCronDayData } from "./07-cron-eod.js";
import { buildHd098Text, buildMonthDiffText, buildMonthTotalText, buildStaffDayText, daysInMonth, findStaffSlots, fmtDate, listHd098Days, loadMonthData, monthKeyOf, parseDayArg, parseMonthArg, parseTelegramCommand, staffNameAt } from "./09-telegram-texts.js";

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

export async function tgCall(token, method, body, deps) {
  const res = await getFetch(deps)(`https://api.telegram.org/bot${encodeURIComponent(token)}/${method}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body)
  });
  return res.ok;
}

export async function tgCallJson(token, method, body, deps) {
  const res = await getFetch(deps)(`https://api.telegram.org/bot${encodeURIComponent(token)}/${method}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body)
  });
  return res.json().catch(() => null);
}

export async function tgSend(token, chatId, text, replyTo, deps, replyMarkup) {
  const parts = splitTelegramText(text);
  let ok = true;
  for (let i = 0; i < parts.length; i++) {
    /** @type {Record<string, unknown>} */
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
export const TG_MENU_TITLE = "📋 TRA CỨU NHANH — bấm 1 nút:";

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

export const TG_BACK_ROW = [{ text: "🏠 Menu", callback_data: "m" }];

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
export const TG_KEYBOARD_TITLE = "⌨️ Đã mở bảng nút tra cứu dưới khung chat. Bấm biểu tượng bàn phím cạnh khung chat để ẩn/hiện.";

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
    // Tháng này: tên của hôm nay, như lúc bấm chọn (có thể là người làm thay). Tháng cũ: tên trong danh sách của tháng.
    const isNow = parts[1] === curYm;
    const { dayObj, monthStaff } = await loadLookupDayData(env, accessToken, storeId, monthKeyOf({ ...pm, day: 1 }), isNow ? today.day : 1, deps);
    const name = staffNameAt(isNow ? dayObj : null, monthStaff, slot) || `NV ${slot + 1}`;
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
