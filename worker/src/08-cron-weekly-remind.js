// Cron báo cáo tuần và nhắc NV chưa chốt tiền.
// Phần của Cloudflare Worker Gateway (worker/src/index.js là điểm vào). wrangler deploy thẳng từ worker/src/index.js; build.py gom bản worker/hni23-gateway.js (không commit) cho unit test.
import { DEFAULT_REMIND_HOUR_VN, DEFAULT_REMIND_MINUTE_VN } from "./01-config-http.js";
import { DENOMS } from "../../src/js/modules/pure/app-constants.js";
import { rtdbRequest } from "./02-google-auth-rtdb.js";
import { dispatchToChannels, getEffectiveChannelConfig, TG_MAX_TOTAL_CHARS } from "./04-notify-channels.js";
import { CATCHUP_MAX_ATTEMPTS, fmtVnd, fmtVndSigned, getVietnamDateParts, hhmm, listPendingStaff, loadCronDayData, markCronEodFailed, staffBmDvTxt, staffDiffTxt, staffNoteLine } from "./07-cron-eod.js";
import { confirmOf, loadMonthData, normalizeViText, slotDueAmount, staffNameAt } from "./09-telegram-texts.js";

// ===== V14.2: BÁO CÁO TUẦN =====
export const WEEKLY_FROM_MIN_VN = 8 * 60;
// entries: [{ dateStr, dayObj, monthStaff }] của 7 ngày (thứ Hai -> Chủ nhật). Gộp theo TÊN NV từng ngày
// (đổi người cùng STT giữa tuần vẫn tách đúng người).
export function buildWeeklyReportText({ storeName, fromStr, toStr, entries }) {
  const per = new Map();
  let totalDue = 0, totalDiff = 0, diffCount = 0, pending = 0, shifts = 0;
  (entries || []).forEach(({ dayObj, monthStaff }) => {
    const d = (dayObj && typeof dayObj === "object") ? dayObj : {};
    const vals = (d.vals && typeof d.vals === "object") ? d.vals : {};
    for (let i = 0; i < 9; i++) {
      const cf = confirmOf(d, i);
      const due = slotDueAmount(vals, i).total;
      const hasVal = Object.keys(vals).some(k => Array.isArray(vals[k]) && (Number(vals[k][i]) || 0) !== 0);
      if (!(cf && cf.ts) && !hasVal) continue;
      const name = staffNameAt(d, monthStaff, i) || `NV ${i + 1}`;
      const key = normalizeViText(name) || `nv${i + 1}`;
      const g = per.get(key) || { name, shifts: 0, due: 0, diff: 0, diffCount: 0, pending: 0 };
      if (cf && cf.ts) {
        const diff = Math.round(Number(cf.diff) || 0);
        g.shifts++; shifts++;
        g.due += due; totalDue += due;
        if (diff) { g.diff += diff; g.diffCount++; totalDiff += diff; diffCount++; }
      } else {
        g.pending++; pending++;
      }
      per.set(key, g);
    }
  });
  const lines = [`📅 BÁO CÁO TUẦN ${fromStr} – ${toStr} — ${storeName}`];
  if (!per.size) return lines.concat("Không có số liệu chốt tiền trong tuần.").join("\n");
  lines.push(`💰 Tổng phải nộp (ca đã chốt): ${fmtVnd(totalDue)}đ • ${shifts} ca`);
  lines.push(diffCount ? `⚖️ Tổng lệch: ${fmtVndSigned(totalDiff)}đ (${diffCount} lần)` : "⚖️ Không có lần lệch nào");
  if (pending) lines.push(`⏳ Còn ${pending} ca có số nhưng chưa xác nhận chốt tiền`);
  lines.push("", "👥 Theo nhân viên:");
  Array.from(per.values())
    .sort((a, b) => Math.abs(b.diff) - Math.abs(a.diff) || b.due - a.due)
    .forEach(g => {
      const parts = [`${g.shifts} ca`, `nộp ${fmtVnd(g.due)}đ`];
      parts.push(g.diffCount ? `lệch ${fmtVndSigned(g.diff)}đ (${g.diffCount} lần)` : "khớp");
      if (g.pending) parts.push(`${g.pending} ca chưa chốt`);
      lines.push(`• ${g.name}: ${parts.join(" • ")}`);
    });
  return lines.join("\n");
}
/**
 * @param {{ env: WorkerEnv, accessToken: string, storeId: string, pubCfg: any, nowMs: number, deps?: WorkerDeps }} opts
 */
export async function runCronWeeklyForStore({ env, accessToken, storeId, pubCfg, nowMs, deps }) {
  const mon = getVietnamDateParts(nowMs - 7 * 86400000);
  const sun = getVietnamDateParts(nowMs - 86400000);
  const dedupeKey = `cron_week_${mon.year}_${mon.month}_d${mon.day}`;
  const alreadySent = await rtdbRequest(env, accessToken, `stores/${storeId}/notifySent/${dedupeKey}`, null, deps).catch(() => null);
  if (alreadySent && alreadySent.ok) return { storeId, skipped: "ALREADY_SENT", dedupeKey };
  const failed = await rtdbRequest(env, accessToken, `stores/${storeId}/notifyFailed/${dedupeKey}`, null, deps).catch(() => null);
  if (failed && (Number(failed.attempts) || 0) >= CATCHUP_MAX_ATTEMPTS) return { storeId, skipped: "GAVE_UP", dedupeKey };
  const fmtD = p => `${String(p.day).padStart(2, "0")}/${String(p.month).padStart(2, "0")}`;
  const months = {};
  const entries = [];
  let readError = "";
  for (let k = 7; k >= 1; k--) {
    const p = getVietnamDateParts(nowMs - k * 86400000);
    const mk = `${p.year}-${String(p.month).padStart(2, "0")}`;
    if (!months[mk]) {
      months[mk] = await loadMonthData(env, accessToken, storeId, mk, deps);
      if (months[mk].readError) readError = months[mk].readError;
    }
    entries.push({ dateStr: fmtD(p), dayObj: months[mk].days[p.day] || {}, monthStaff: months[mk].monthStaff });
  }
  if (readError) {
    await markCronEodFailed(env, accessToken, storeId, dedupeKey, nowMs, { error: `READ_FAILED ${readError}`.slice(0, 200) }, deps);
    return { storeId, ok: false, dedupeKey, readError, weekly: true };
  }
  const secCfg = await rtdbRequest(env, accessToken, `stores/${storeId}/notifySecrets`, null, deps).catch(() => null);
  const storeName = String(pubCfg.storeName || storeId);
  const text = buildWeeklyReportText({ storeName, fromStr: fmtD(mon), toStr: `${fmtD(sun)}/${sun.year}`, entries });
  const results = await dispatchToChannels(getEffectiveChannelConfig(env, pubCfg, secCfg), {
    storeId, storeName, eventType: "weekly_cron", title: `Báo cáo tuần ${fmtD(mon)} – ${fmtD(sun)}`, text, sentAt: new Date(nowMs).toISOString()
  }, deps);
  const anyOk = results.some(r => r.ok);
  if (anyOk) {
    await rtdbRequest(env, accessToken, `stores/${storeId}/notifySent/${dedupeKey}`, {
      method: "PUT", body: { ok: true, eventType: "weekly_cron", by: "worker-cron", sentAt: new Date(nowMs).toISOString(), channels: results.map(r => ({ channel: r.channel, target: r.target, ok: r.ok, error: r.error || "" })) }
    }, deps).catch(() => {});
    await rtdbRequest(env, accessToken, `stores/${storeId}/notifyFailed/${dedupeKey}`, { method: "DELETE" }, deps).catch(() => {});
  } else {
    await markCronEodFailed(env, accessToken, storeId, dedupeKey, nowMs, { error: String((results[0] && results[0].error) || "NO_CHANNEL").slice(0, 200) }, deps);
  }
  return { storeId, ok: anyOk, dedupeKey, weekly: true, channels: results };
}

// V13.2: cấu hình cũ (chưa có notifySchedVer 2) theo lịch mới: chỉ 16:00 + 22:30, giống app.
export function applyNotifyScheduleV2(cfg) {
  if (!cfg || typeof cfg !== "object") return cfg;
  if (Number(cfg.notifySchedVer) === 2) return cfg;
  return {
    ...cfg,
    notifySchedVer: 2,
    remindPending: true,
    remindHourVN: DEFAULT_REMIND_HOUR_VN, remindMinuteVN: DEFAULT_REMIND_MINUTE_VN
  };
}

// Ghi chú QL có thể đã chép lại ghi chú NV (nút "Chép vào ghi chú ca") -> bỏ các dòng chép trùng.
export function storeNoteLines(note, knownSet) {
  return String(note || "").split("\n").map(l => l.trim()).filter(l => {
    if (!l || /^📝\s*Lý do lệch/u.test(l)) return false;
    const core = l.replace(/^[•\-]\s*[^:]{1,60}:\s*/u, "").trim().toLowerCase();
    return !(core && knownSet && knownSet.has(core));
  });
}

// V13.2: tin 16:00 = TỔNG KẾT CA 1: số NV ca 1 đã chốt, phải nộp (bán máy / dịch vụ), lệch từng NV, ghi chú gộp.
function staffNameOf(d, monthStaff, i) {
  const rawSt = (d.dayStaffOverrides && d.dayStaffOverrides[String(i)]) || monthStaff[i];
  const name = rawSt && typeof rawSt === "object" ? String(rawSt.name || "").trim() : String(rawSt || "").trim();
  return name;
}

export function buildCronShift1Text({ storeId, storeName, dateStr, timeStr, dayObj, monthStaff, eodTimeStr }) {
  const d = (dayObj && typeof dayObj === "object") ? dayObj : {};
  const staff = Array.isArray(monthStaff) ? monthStaff : [];
  const vals = (d.vals && typeof d.vals === "object") ? d.vals : {};
  const shifts = Array.isArray(d.staffShifts) ? d.staffShifts : [];
  const notes = Array.isArray(d.staffNotes) ? d.staffNotes : [];
  const denoms = Array.isArray(d.staffDenoms) ? d.staffDenoms : [];
  const lines = [
    `🕓 TỔNG KẾT CA 1 (${timeStr || "16:00"}) — ${String(storeName || storeId || "Cửa hàng")}`,
    `📅 Ngày: ${dateStr}${d.locked ? " • 🔒 Đã khóa sổ" : ""}`
  ];
  const rows = [];
  const noteLines = [];
  let done = 0, total = 0, diffSum = 0, bmSum = 0, dvSum = 0;
  for (let i = 0; i < 9; i++) {
    if (shifts[i] !== "ca1") continue;
    const name = staffNameOf(d, staff, i);
    const cf = Array.isArray(d.staffConfirms) ? d.staffConfirms[i] : (d.staffConfirms && d.staffConfirms[i]);
    const den = Array.isArray(denoms[i]) ? denoms[i] : null;
    const cash = den ? den.reduce((a, q, idx) => a + (Number(q) || 0) * (DENOMS[idx] || 0), 0) : 0;
    const hasVal = Object.keys(vals).some(k => Array.isArray(vals[k]) && (Number(vals[k][i]) || 0) !== 0);
    if (!name && !hasVal && !cash && !(cf && cf.ts)) continue;
    const label = name || `NV ${i + 1}`;
    total++;
    const due = slotDueAmount(vals, i);
    bmSum += due.bm;
    dvSum += due.dv;
    if (cf && cf.ts) {
      done++;
      diffSum += Math.round(Number(cf.diff) || 0);
      rows.push(`• ${label} ${cf.time || "—"} • ${staffBmDvTxt(due)} • ${staffDiffTxt(cf, due.total, cash)}`);
    } else {
      rows.push(`• ${label} ⏳ chưa chốt • TM đã đếm ${fmtVnd(cash)}đ`);
    }
    const nl = staffNoteLine(label, cf, notes[i]);
    if (nl) noteLines.push(nl);
  }
  if (!total) {
    lines.push("", "👥 Hôm nay chưa có nhân viên nào chọn Ca 1.");
  } else {
    lines.push(`👥 Ca 1: ${done}/${total} NV đã chốt tiền${done ? ` • Tổng lệch: ${fmtVndSigned(diffSum)}đ` : ""}`);
    if (bmSum || dvSum) lines.push(`💰 Tổng nộp ca 1: ${fmtVnd(bmSum + dvSum)}đ`, `📱 Bán máy: ${fmtVnd(bmSum)}đ`, `🛠 Dịch vụ: ${fmtVnd(dvSum)}đ`);
    lines.push("", ...rows);
    if (noteLines.length) lines.push("", "📝 Ghi chú ca 1:", ...noteLines);
  }
  if (eodTimeStr) lines.push("", `Tổng kết cuối ngày lúc ${eodTimeStr}.`);
  return lines.join("\n").slice(0, TG_MAX_TOTAL_CHARS);
}

/**
 * @param {{ env: WorkerEnv, accessToken: string, storeId: string, pubCfg: any, mk: string, vn: any, dateStr: string, nowMs: number, deps?: WorkerDeps, eodTimeStr?: string }} opts
 */
export async function runCronRemindForStore({ env, accessToken, storeId, pubCfg, mk, vn, dateStr, nowMs, deps, eodTimeStr }) {
  const dedupeKey = `cron_midday_${vn.year}_${vn.month}_d${vn.day}`;
  const alreadySent = await rtdbRequest(env, accessToken, `stores/${storeId}/notifySent/${dedupeKey}`, null, deps).catch(() => null);
  if (alreadySent && alreadySent.ok) return { storeId, skipped: "REMIND_ALREADY_SENT", dedupeKey };

  const { dayObj, monthStaff, secCfg, readError } = await loadCronDayData(env, accessToken, storeId, mk, vn.day, deps);
  // V15.5: đọc Firebase lỗi -> KHÔNG gửi "chưa có NV nào chọn Ca 1" sai sự thật; chưa đánh dấu đã gửi nên lượt Cron sau thử lại.
  if (readError) return { storeId, ok: false, remind: true, dedupeKey, readError, channels: [] };
  const pending = dayObj.locked ? [] : listPendingStaff(dayObj, monthStaff);

  const storeName = String(pubCfg.storeName || storeId);
  const text = buildCronShift1Text({ storeId, storeName, dateStr, timeStr: hhmm(vn.hour, vn.minute), dayObj, monthStaff, eodTimeStr });
  const results = await dispatchToChannels(getEffectiveChannelConfig(env, pubCfg, secCfg), {
    storeId,
    storeName,
    eventType: "remind_cron",
    title: `Tổng kết ca 1 ${dateStr}`,
    text,
    sentAt: new Date(nowMs).toISOString(),
    extra: { pending: pending.map(p => p.name) }
  }, deps);
  const anyOk = results.some(r => r.ok);
  if (anyOk) {
    await rtdbRequest(env, accessToken, `stores/${storeId}/notifySent/${dedupeKey}`, {
      method: "PUT",
      body: { ok: true, eventType: "remind_cron", by: "worker-cron", sentAt: new Date(nowMs).toISOString(), channels: results }
    }, deps).catch(() => {});
  }
  return { storeId, ok: anyOk, remind: true, dedupeKey, pending: pending.length, channels: results };
}
