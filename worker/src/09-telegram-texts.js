// Tra cứu Telegram: đọc lệnh, soạn nội dung trả lời (ngày, tháng, NV, hóa đơn 098).
// Phần của Cloudflare Worker Gateway (worker/src/index.js là điểm vào). wrangler deploy thẳng từ worker/src/index.js; build.py gom bản worker/hni23-gateway.js (không commit) cho unit test.
import { DENOMS } from "../../src/js/modules/pure/app-constants.js";
import { rtdbRequest, unwrapRtdbPayload } from "./02-google-auth-rtdb.js";
import { TG_MAX_TOTAL_CHARS } from "./04-notify-channels.js";
import { changedAfterConfirm, CRON_BM_ROW_SIGNS, CRON_DV_ROW_SIGNS, currentDiff, fmtVnd, fmtVndSigned, getVietnamDateParts, hhmm } from "./07-cron-eod.js";
import { mergeCronDay } from "./07b-cron-merge-day.js";

// ==================== Lệnh tra cứu trong Telegram (webhook) ====================
// Quản lý bấm "🤖 Bật lệnh tra cứu Telegram" trong app -> Worker gọi setWebhook với secret_token riêng.
// Telegram gửi tin nhắn tới /api/telegram/webhook/<storeId>; Worker chỉ trả lời trong các nhóm/chat
// đã cài ở mục Thông báo (tgChatId), người lạ nhắn riêng cho bot không nhận được gì.
export const TG_WEBHOOK_PREFIX = "/api/telegram/webhook/";
// V13.4: danh sách ☰ Menu ngắn gọn có biểu tượng, giống bảng nút; bấm là ra kết quả / nút chọn, không cần gõ thêm.
// Lệnh gõ kèm tham số vẫn dùng được như cũ (VD /nv An 5, /ngay 5/11, /hd098 7).
export const TG_COMMANDS = [
  { command: "start", description: "🏠 Menu chính" },
  { command: "homnay", description: "📊 Hôm nay" },
  { command: "chonngay", description: "📅 Chọn ngày" },
  { command: "nv", description: "👤 Tiền nộp NV" },
  { command: "chuachot", description: "⏳ Chưa chốt" },
  { command: "lech", description: "⚖️ Lệch tháng" },
  { command: "tongthang", description: "📈 Tổng tháng" },
  { command: "hd098", description: "📄 HĐ 098" },
  { command: "help", description: "❓ Hướng dẫn" }
];
// Lệnh không kèm tham số -> chạy như bấm nút tương ứng ở bảng nút.
export const TG_BARE_CMD_ACTIONS = { homnay: "td", chonngay: "pd", nv: "pn", hd098: "ph", hd: "ph" };

export function normalizeViText(s) {
  return String(s || "").normalize("NFD").replace(/[̀-ͯ]/g, "")
    .replace(/đ/g, "d").replace(/Đ/g, "D").toLowerCase().replace(/\s+/g, " ").trim();
}

export function parseTelegramCommand(text) {
  const m = /^\/([a-zA-Z][a-zA-Z0-9_]*)(?:@[A-Za-z0-9_]+)?(?:\s+([\s\S]*))?$/.exec(String(text || "").trim());
  if (!m) return null;
  return { cmd: m[1].toLowerCase(), args: String(m[2] || "").trim() };
}

export function daysInMonth(year, month) {
  return new Date(Date.UTC(year, month, 0)).getUTCDate();
}

// "" -> hôm nay; "5" -> ngày 5 tháng này; "5/11" -> 5/11 (tháng lớn hơn tháng hiện tại thì là năm trước); "5/11/2026".
export function parseDayArg(arg, vn) {
  const s = String(arg || "").trim();
  if (!s) return { year: vn.year, month: vn.month, day: vn.day };
  const m = /^(\d{1,2})(?:[/.-](\d{1,2})(?:[/.-](\d{2,4}))?)?$/.exec(s);
  if (!m) return null;
  const day = +m[1];
  const month = m[2] ? +m[2] : vn.month;
  let year = m[3] ? +m[3] : vn.year;
  if (m[3] && m[3].length === 2) year += 2000;
  if (!m[3] && m[2] && month > vn.month) year -= 1;
  if (month < 1 || month > 12 || day < 1 || day > daysInMonth(year, month)) return null;
  return { year, month, day };
}

// "" -> tháng này; "11" -> tháng 11 (lớn hơn tháng hiện tại thì là năm trước); "11/2026".
export function parseMonthArg(arg, vn) {
  const s = String(arg || "").trim();
  if (!s) return { year: vn.year, month: vn.month };
  const m = /^(\d{1,2})(?:[/.-](\d{2,4}))?$/.exec(s);
  if (!m) return null;
  const month = +m[1];
  let year = m[2] ? +m[2] : vn.year;
  if (m[2] && m[2].length === 2) year += 2000;
  if (!m[2] && month > vn.month) year -= 1;
  if (month < 1 || month > 12) return null;
  return { year, month };
}

/**
 * @param {WorkerEnv} env
 * @param {string} accessToken
 * @param {string} storeId
 * @param {string} mk
 * @param {WorkerDeps} [deps]
 */
export async function loadMonthData(env, accessToken, storeId, mk, deps) {
  const errs = [];
  const rd = (path) => rtdbRequest(env, accessToken, path, null, deps).catch(e => { errs.push(String((e && e.message) || e).slice(0, 80)); return null; });
  const [rawDays, rawDayStaff, rawDayShared, rawMeta] = await Promise.all([
    rd(`stores/${storeId}/months/${mk}/days`),
    rd(`stores/${storeId}/months/${mk}/dayStaff`),
    rd(`stores/${storeId}/months/${mk}/dayShared`),
    rd(`stores/${storeId}/months/${mk}/meta`)
  ]);
  const metaObj = unwrapRtdbPayload(rawMeta) || {};
  const monthStaff = Array.isArray(metaObj.staff) ? metaObj.staff : [];
  const days = {};
  const keysOf = v => (Array.isArray(v) ? v.map((x, i) => (x ? String(i) : "")).filter(Boolean) : Object.keys(v || {}));
  const dayKeys = new Set([...keysOf(rawDays), ...keysOf(rawDayStaff)]);
  for (const k of dayKeys) {
    const d = +k;
    if (!Number.isInteger(d) || d < 1 || d > 31) continue;
    days[d] = mergeCronDay(rawDays && rawDays[k], rawDayStaff && rawDayStaff[k], rawDayShared && rawDayShared[k]);
  }
  return { days, monthStaff, readError: errs.join("; ") };
}

export function confirmOf(d, i) {
  return Array.isArray(d.staffConfirms) ? d.staffConfirms[i] : (d.staffConfirms && d.staffConfirms[i]);
}

export function buildMonthDiffText({ storeName, year, month, days, monthStaff }) {
  const rows = [];
  let total = 0;
  Object.keys(days).map(Number).sort((a, b) => a - b).forEach(day => {
    const d = days[day];
    for (let i = 0; i < 9; i++) {
      const cf = confirmOf(d, i);
      const diff = cf && cf.ts ? currentDiff(cf, slotDueAmount(d.vals || {}, i).total, slotCash(d, i)) : 0;
      if (!diff) continue;
      total += diff;
      rows.push(`• ${String(day).padStart(2, "0")}/${String(month).padStart(2, "0")} ${staffNameAt(d, monthStaff, i) || `NV ${i + 1}`}: ${fmtVndSigned(diff)}đ${cf.reason ? " — " + cf.reason : ""}`);
    }
  });
  const head = [`⚖️ LỆCH TIỀN THÁNG ${String(month).padStart(2, "0")}/${year} — ${storeName}`];
  if (!rows.length) return head.concat("Không có lần lệch nào trong các ca đã xác nhận.").join("\n");
  head.push(`${rows.length} lần lệch • Tổng ${fmtVndSigned(total)}đ`, "");
  let out = head.join("\n");
  for (let i = 0; i < rows.length; i++) {
    if (out.length + rows[i].length + 40 > 4096) {
      out += `\n… và ${rows.length - i} lần nữa`;
      break;
    }
    out += "\n" + rows[i];
  }
  return out;
}

export function buildMonthTotalText({ storeName, year, month, days, monthStaff, uptoDay }) {
  let bm = 0;
  let dv = 0;
  let cash = 0;
  let diff = 0;
  let locked = 0;
  let withData = 0;
  let pendingShifts = 0;
  const perStaff = new Map();
  Object.keys(days).map(Number).filter(day => !uptoDay || day <= uptoDay).forEach(day => {
    const d = days[day];
    const vals = (d.vals && typeof d.vals === "object") ? d.vals : {};
    let dayHas = false;
    for (let i = 0; i < 9; i++) {
      const due = slotDueAmount(vals, i);
      const c = slotCash(d, i);
      const cf = confirmOf(d, i);
      if (!due.bm && !due.dv && !c && !(cf && cf.ts)) continue; // V29.0: BM và DV bù trừ nhau vẫn phải tính
      dayHas = true;
      bm += due.bm;
      dv += due.dv;
      cash += c;
      const dif = cf && cf.ts ? currentDiff(cf, due.total, c) : 0;
      diff += dif;
      if (!(cf && cf.ts)) pendingShifts++;
      const name = staffNameAt(d, monthStaff, i) || `NV ${i + 1}`;
      const st = perStaff.get(name) || { shifts: 0, diff: 0 };
      st.shifts++;
      st.diff += dif;
      perStaff.set(name, st);
    }
    if (dayHas) withData++;
    if (d.locked) locked++;
  });
  const lines = [
    `📈 TỔNG THÁNG ${String(month).padStart(2, "0")}/${year} — ${storeName}${uptoDay ? ` (tới ngày ${uptoDay})` : ""}`,
    `📅 ${withData} ngày có số liệu • 🔒 ${locked} ngày đã khóa sổ`
  ];
  if (!withData) return lines.concat("Chưa có số liệu chốt tiền trong tháng.").join("\n");
  lines.push(
    `💰 Phải nộp: ${fmtVnd(bm + dv)}đ (BM ${fmtVnd(bm)}đ • DV ${fmtVnd(dv)}đ)`,
    `💵 Tiền mặt NV đếm: ${fmtVnd(cash)}đ`,
    `⚖️ Tổng lệch đã xác nhận: ${fmtVndSigned(diff)}đ${pendingShifts ? ` • ⏳ ${pendingShifts} ca chưa xác nhận` : ""}`,
    "",
    "👥 Theo nhân viên (số ca • lệch):"
  );
  [...perStaff.entries()].sort((a, b) => a[1].diff - b[1].diff).forEach(([name, st]) => {
    lines.push(`• ${name}: ${st.shifts} ca • ${fmtVndSigned(st.diff)}đ`);
  });
  return lines.join("\n").slice(0, TG_MAX_TOTAL_CHARS);
}

export function fmtDate(p) {
  return `${String(p.day).padStart(2, "0")}/${String(p.month).padStart(2, "0")}/${p.year}`;
}

export function monthKeyOf(p) {
  return `${p.year}-${String(p.month).padStart(2, "0")}`;
}

export function staffNameAt(dayObj, monthStaff, i) {
  const rawSt = (dayObj && dayObj.dayStaffOverrides && dayObj.dayStaffOverrides[String(i)]) || (Array.isArray(monthStaff) ? monthStaff[i] : null);
  return rawSt && typeof rawSt === "object" ? String(rawSt.name || "").trim() : String(rawSt || "").trim();
}

// Tìm NV theo tên (không dấu, không phân biệt hoa thường). Trùng khớp hoàn toàn được ưu tiên.
export function findStaffSlots(query, dayObj, monthStaff) {
  const q = normalizeViText(query);
  if (!q) return [];
  const all = [];
  for (let i = 0; i < 9; i++) {
    const name = staffNameAt(dayObj, monthStaff, i);
    if (name) all.push({ slot: i, name, norm: normalizeViText(name) });
  }
  const exact = all.filter(x => x.norm === q);
  const pick = exact.length ? exact : all.filter(x => x.norm.includes(q) || x.norm.split(" ").includes(q));
  return pick.map(({ slot, name }) => ({ slot, name }));
}

// Tiền mặt NV i đã đếm.
export function slotCash(d, i) {
  const den = d && Array.isArray(d.staffDenoms) && Array.isArray(d.staffDenoms[i]) ? d.staffDenoms[i] : null;
  return den ? den.reduce((acc, q, idx) => acc + (Number(q) || 0) * (DENOMS[idx] || 0), 0) : 0;
}

export function slotDueAmount(vals, i) {
  let bm = 0;
  let dv = 0;
  Object.keys(CRON_BM_ROW_SIGNS).forEach(k => { if (Array.isArray(vals[k])) bm += (Number(vals[k][i]) || 0) * CRON_BM_ROW_SIGNS[k]; });
  Object.keys(CRON_DV_ROW_SIGNS).forEach(k => { if (Array.isArray(vals[k])) dv += (Number(vals[k][i]) || 0) * CRON_DV_ROW_SIGNS[k]; });
  return { bm, dv, total: bm + dv };
}

export function buildStaffDayText({ storeName, dateStr, dayObj, slot, name }) {
  const d = (dayObj && typeof dayObj === "object") ? dayObj : {};
  const vals = (d.vals && typeof d.vals === "object") ? d.vals : {};
  const cf = Array.isArray(d.staffConfirms) ? d.staffConfirms[slot] : (d.staffConfirms && d.staffConfirms[slot]);
  const cash = slotCash(d, slot);
  const due = slotDueAmount(vals, slot);
  const note = String((Array.isArray(d.staffNotes) && d.staffNotes[slot]) || "").trim();
  const lines = [`👤 ${name} — ${storeName}`, `📅 Ngày ${dateStr}${d.locked ? " • 🔒 Đã khóa sổ" : ""}`];
  if (!cf && !cash && !due.bm && !due.dv) {
    lines.push("Chưa có số liệu chốt tiền của nhân viên này trong ngày.");
    return lines.join("\n");
  }
  if (due.bm || due.dv) lines.push(`💰 Phải nộp: ${fmtVnd(due.total)}đ (BM ${fmtVnd(due.bm)}đ • DV ${fmtVnd(due.dv)}đ)`);
  if (cf && cf.ts) {
    const changed = changedAfterConfirm(cf, due.total, cash);
    const nop = changed ? cash : cf.nop ?? cash;
    const diff = currentDiff(cf, due.total, cash);
    lines.push(`✅ Đã xác nhận lúc ${cf.time || "—"} • Nộp ${fmtVnd(nop)}đ`);
    if (changed) lines.push("⚠️ Số đã đổi sau khi chốt, đang ghi theo số hiện tại");
    lines.push(diff ? `⚖️ Lệch ${fmtVndSigned(diff)}đ${cf.reason ? " — " + cf.reason : ""}` : "⚖️ Khớp 0đ");
  } else {
    lines.push(`⏳ Chưa xác nhận chốt tiền • Tiền mặt đã đếm: ${fmtVnd(cash)}đ`);
  }
  if (note) lines.push(`📝 ${note}`);
  return lines.join("\n").slice(0, 4096);
}

// ==================== V12.6: Tra cứu Hóa đơn 098 theo ngày đã lập ====================
// App Quản lý tự lập HĐ 098 khi nạp báo cáo BCCS2 của ngày và lưu ở day.hd098 { rows, period, fileName, total, uploadedAt }.
function hd098Of(dayObj) {
  const h = dayObj && dayObj.hd098;
  return (h && typeof h === "object" && Array.isArray(h.rows) && h.rows.length) ? h : null;
}

// Các ngày trong tháng đã có HĐ 098 (mới nhất trước).
export function listHd098Days(days) {
  return Object.keys(days || {})
    .map(Number)
    .filter(d => Number.isInteger(d) && d >= 1 && d <= 31 && hd098Of(days[d]))
    .sort((a, b) => b - a);
}

function fmtVnTime(ms) {
  const n = Number(ms);
  if (!(n > 0)) return "";
  const p = getVietnamDateParts(n);
  return `${hhmm(p.hour, p.minute)} ${String(p.day).padStart(2, "0")}/${String(p.month).padStart(2, "0")}/${p.year}`;
}

export function buildHd098Text({ storeName, dateStr, dayObj }) {
  const h = hd098Of(dayObj);
  if (!h) return `📄 Ngày ${dateStr} chưa lập Hóa đơn 098 (chưa nạp báo cáo BCCS2 cho ngày này).`;
  const rows = h.rows.filter(r => r && typeof r === "object");
  const sum = rows.reduce((a, r) => a + (Math.round(Number(r.amt)) || 0), 0);
  const head = [
    `📄 HÓA ĐƠN 098 — ${storeName}`,
    `📅 Ngày: ${dateStr}${h.period ? ` • Kỳ báo cáo: ${String(h.period).slice(0, 60)}` : ""}`,
    `🧾 ${rows.length} dòng • Tổng có VAT: ${fmtVnd(sum)}đ`
  ];
  const total = (h.total !== null && h.total !== undefined && Number.isFinite(Number(h.total))) ? Math.round(Number(h.total)) : null;
  if (total !== null && total !== sum) head.push(`⚠️ Tổng trên báo cáo BCCS2: ${fmtVnd(total)}đ (lệch ${fmtVndSigned(sum - total)}đ)`);
  const madeAt = fmtVnTime(h.uploadedAt);
  if (madeAt) head.push(`🕒 Lập lúc ${madeAt}${h.fileName ? ` • File: ${String(h.fileName).slice(0, 80)}` : ""}`);
  head.push("");
  const tail = "📥 Tải file Excel đầy đủ trong app (nút Tải HĐ 098 của ngày).";
  const out = head.slice();
  let used = out.join("\n").length + tail.length + 80;
  let shown = 0;
  for (const r of rows) {
    const qty = Number(r.qty) || 0;
    const line = `${shown + 1}. ${String(r.name || "").slice(0, 120)} — SL ${qty.toLocaleString("vi-VN")} — ${fmtVnd(r.amt)}đ`;
    if (used + line.length + 1 > 4000) break;
    out.push(line);
    used += line.length + 1;
    shown++;
  }
  if (shown < rows.length) out.push(`… còn ${rows.length - shown} dòng nữa.`);
  out.push("", tail);
  return out.join("\n").slice(0, 4096);
}
