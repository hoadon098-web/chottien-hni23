// Cron tổng kết cuối ngày (giờ Việt Nam): đọc số ngày, soạn tin, chạy bù khi lỡ giờ.
// Phần của Cloudflare Worker Gateway (worker/src/index.js là điểm vào). wrangler deploy thẳng từ worker/src/index.js; build.py gom bản worker/hni23-gateway.js (không commit) cho unit test.
import { DEFAULT_EOD_HOUR_VN, DEFAULT_EOD_MINUTE_VN, DEFAULT_REMIND_HOUR_VN, DEFAULT_REMIND_MINUTE_VN, DEFAULT_STORE_ID_FALLBACK, DENOMS, getNowMs, getProjectId, sanitizeStoreId } from "./01-config-http.js";
import { getDbBaseUrl, getGoogleAccessToken, rtdbRequest, unwrapRtdbPayload } from "./02-google-auth-rtdb.js";
import { dispatchToChannels, getEffectiveChannelConfig, TG_MAX_TOTAL_CHARS } from "./04-notify-channels.js";
import { applyNotifyScheduleV2, runCronRemindForStore, runCronWeeklyForStore, storeNoteLines, WEEKLY_FROM_MIN_VN } from "./08-cron-weekly-remind.js";
import { slotDueAmount } from "./09-telegram-texts.js";

export function getVietnamDateParts(nowMs) {
  const vn = new Date(Number(nowMs || Date.now()) + 7 * 3600000);
  return {
    year: vn.getUTCFullYear(),
    month: vn.getUTCMonth() + 1,
    day: vn.getUTCDate(),
    hour: vn.getUTCHours(),
    minute: vn.getUTCMinutes(),
    weekday: vn.getUTCDay() // 0 = Chủ nhật, 1 = thứ Hai
  };
}

export function fmtVnd(n) {
  const v = Math.round(Number(n) || 0);
  return v.toLocaleString("vi-VN");
}

export function fmtVndSigned(n) {
  const v = Math.round(Number(n) || 0);
  return (v > 0 ? "+" : "") + v.toLocaleString("vi-VN");
}

export const CRON_BM_ROW_SIGNS = {
  erp: 1,
  mb_qr_code: -1,
  onepay: -1,
  payoo: -1,
  vnpay: -1,
  tragop_payoo_online: -1,
  vnp_online: -1,
  kredivo_online: -1,
  voucher: -1,
  momo_online: -1,
  mb_qr_online: -1,
  mb_qr_dv: -1,
  ck_nh_online: -1,
  tragop_taichinh: -1,
  thukhac_erp: 1,
  giamtru_erp: -1
};

export const CRON_DV_ROW_SIGNS = {
  dv098: 1,
  bank: 1,
  sim_online: -1,
  cuoc: 1,
  cmgs: 1,
  giamtru_dv: -1,
  thukhac_dv: 1,
  ck_dv: -1,
  cuoc_truoc: 1
};

const CRON_ALL_ROW_KEYS = [...Object.keys(CRON_BM_ROW_SIGNS), ...Object.keys(CRON_DV_ROW_SIGNS)];

// V13.2: 1 dòng ghi chú gộp cho mỗi NV (ghi chú NV + lý do lệch, không lặp), kèm số lệch để khỏi phải dò ngược lên.
function staffNoteParts(cf, noteStr) {
  // App ghi lý do lệch đã duyệt vào ghi chú NV dạng "📝 Lý do lệch -5.000đ: ..." -> tách ra để không lặp số/emoji.
  const parts = [];
  let reason = String((cf && cf.reason) || "").trim();
  String(noteStr || "").split("\n").map(l => l.trim()).filter(Boolean).forEach(l => {
    const m = l.match(/^📝\s*Lý do lệch[^:]*:\s*(.*)$/u);
    if (m) { if (!reason) reason = m[1].trim(); } else parts.push(l);
  });
  if (reason && !parts.some(x => x.toLowerCase().includes(reason.toLowerCase()))) parts.push(reason);
  return parts;
}

export function staffNoteLine(label, cf, noteStr, knownSet) {
  const parts = staffNoteParts(cf, noteStr);
  if (!parts.length) return "";
  if (knownSet) parts.forEach(x => knownSet.add(x.trim().toLowerCase()));
  const diff = Math.round(Number(cf && cf.ts ? cf.diff : 0) || 0);
  return `- ${label}${diff ? ` (${fmtVndSigned(diff)}đ)` : ""}: ${parts.join("; ").slice(0, 300)}`;
}

export function staffBmDvTxt(due) {
  return `BM ${fmtVnd(due.bm)}đ • DV ${fmtVnd(due.dv)}đ`;
}

export function staffDiffTxt(cf) {
  const diff = Math.round(Number(cf && cf.diff) || 0);
  return diff ? `lệch ${fmtVndSigned(diff)}đ` : "khớp";
}

export function buildCronEodReportText(opts) {
  const storeName = String((opts && opts.storeName) || (opts && opts.storeId) || "Cửa hàng");
  const dateStr = String((opts && opts.dateStr) || "");
  const d = (opts && opts.dayObj && typeof opts.dayObj === "object") ? opts.dayObj : {};
  const monthStaff = Array.isArray(opts && opts.monthStaff) ? opts.monthStaff : [];
  const lockedTxt = d.locked ? "🔒 Đã khóa sổ" : "🔓 Chưa khóa sổ";

  const lines = [
    `📊 TỔNG KẾT CUỐI NGÀY (TỰ ĐỘNG) — ${storeName}`,
    `📅 Ngày: ${dateStr} • ${lockedTxt}`
  ];

  const vals = (d.vals && typeof d.vals === "object") ? d.vals : {};
  const confirms = Array.isArray(d.staffConfirms) ? d.staffConfirms : Object.values(d.staffConfirms || {});
  const staffDenoms = Array.isArray(d.staffDenoms) ? d.staffDenoms : [];
  const staffNotes = Array.isArray(d.staffNotes) ? d.staffNotes : [];

  let totalBM = 0;
  let totalDV = 0;
  let totalCashSubmitted = 0;
  const staffSummary = [];
  const noteLines = [];
  const knownNotes = new Set();

  for (let i = 0; i < 9; i++) {
    const rawSt = (d.dayStaffOverrides && d.dayStaffOverrides[String(i)]) || monthStaff[i];
    const name = rawSt && typeof rawSt === "object" ? String(rawSt.name || "").trim() : String(rawSt || "").trim();
    const cf = Array.isArray(d.staffConfirms) ? d.staffConfirms[i] : (d.staffConfirms && d.staffConfirms[i]);
    const den = Array.isArray(staffDenoms[i]) ? staffDenoms[i] : null;
    const cashDenom = den ? den.reduce((acc, q, idx) => acc + (Number(q) || 0) * (DENOMS[idx] || 0), 0) : 0;
    const hasVal = Object.keys(vals).some(k => Array.isArray(vals[k]) && (Number(vals[k][i]) || 0) !== 0);
    const noteStr = String(staffNotes[i] || "").trim();

    Object.keys(CRON_BM_ROW_SIGNS).forEach(k => {
      if (Array.isArray(vals[k])) totalBM += (Number(vals[k][i]) || 0) * CRON_BM_ROW_SIGNS[k];
    });
    Object.keys(CRON_DV_ROW_SIGNS).forEach(k => {
      if (Array.isArray(vals[k])) totalDV += (Number(vals[k][i]) || 0) * CRON_DV_ROW_SIGNS[k];
    });

    totalCashSubmitted += cashDenom;
    if (cf && cf.ts) {
      staffSummary.push(`• ${name || ("NV " + (i + 1))} ${cf.time || "—"} • ${staffBmDvTxt(slotDueAmount(vals, i))} • ${staffDiffTxt(cf)}`);
    } else if (hasVal || cashDenom > 0) {
      staffSummary.push(`• ${name || ("NV " + (i + 1))} ⏳ chưa chốt • TM đã đếm ${fmtVnd(cashDenom)}đ`);
    }
    const nl = staffNoteLine(name || ("NV " + (i + 1)), cf, noteStr, knownNotes);
    if (nl) noteLines.push(nl);
  }

  const totalChot = totalBM + totalDV;
  if (totalChot !== 0) {
    lines.push(`💰 Tổng nộp: ${fmtVnd(totalChot)}đ`);
    lines.push(`📱 Bán máy: ${fmtVnd(totalBM)}đ`);
    lines.push(`🛠 Dịch vụ: ${fmtVnd(totalDV)}đ`);
    lines.push(`⚖️ Tổng lệch: ${fmtVndSigned(totalCashSubmitted - totalChot)}đ (tiền mặt NV đếm ${fmtVnd(totalCashSubmitted)}đ)`);
  } else if (totalCashSubmitted > 0) {
    lines.push(`💵 Tổng tiền mặt NV đếm: ${fmtVnd(totalCashSubmitted)}đ`);
  }
  // V13.2: dòng tổng Hóa đơn 098 đã lập trong ngày.
  const hd = (d.hd098 && Array.isArray(d.hd098.rows) && d.hd098.rows.length) ? d.hd098 : null;
  if (hd) {
    const hdSum = hd.rows.reduce((a, r) => a + (Math.round(Number(r && r.amt)) || 0), 0);
    lines.push(`🧾 Đã lập HĐ 098: ${fmtVnd(hdSum)}đ (${hd.rows.length} dòng)`);
  } else {
    lines.push("🧾 Chưa lập HĐ 098 (chưa nạp báo cáo BCCS2)");
  }
  if (staffSummary.length) {
    lines.push("");
    lines.push("👥 Chi tiết nhân viên:");
    staffSummary.forEach(l => lines.push(l));
  } else if (!confirms.some(c => c && c.ts)) {
    lines.push("👥 Chưa có dữ liệu chốt tiền của nhân viên trong ngày.");
  }

  const storeLines = storeNoteLines(d.note, knownNotes);
  if (noteLines.length || storeLines.length) {
    lines.push("");
    lines.push("📝 Ghi chú trong ngày:");
    if (storeLines.length) lines.push(`- Cửa hàng: ${storeLines.join("\n  ")}`);
    noteLines.forEach(l => lines.push(l));
  }

  return lines.join("\n").slice(0, TG_MAX_TOTAL_CHARS);
}

export function parseFiniteIntOpt(v) {
  if (v === undefined || v === null || v === "") return null;
  const n = Number(v);
  return Number.isFinite(n) ? Math.trunc(n) : null;
}

// Slot i trong days/<dk> đã có dữ liệu Quản lý nhập/gộp chưa (số, tờ tiền, ghi chú, xác nhận, claim)?
/**
 * @param {any} dayObj
 * @param {number} i
 */
function cronSlotHasManagerData(dayObj, i) {
  const vals = dayObj && dayObj.vals && typeof dayObj.vals === "object" ? dayObj.vals : {};
  for (const k of Object.keys(vals)) {
    if (Array.isArray(vals[k]) && (Number(vals[k][i]) || 0) !== 0) return true;
  }
  const denoms = Array.isArray(dayObj.staffDenoms) ? dayObj.staffDenoms[i] : null;
  if (Array.isArray(denoms) && denoms.some(q => (Number(q) || 0) !== 0)) return true;
  if (Array.isArray(dayObj.staffNotes) && String(dayObj.staffNotes[i] || "").trim()) return true;
  if (Array.isArray(dayObj.staffConfirms) && dayObj.staffConfirms[i]) return true;
  for (const ck of ["ckClaims", "cardClaims"]) {
    const list = Array.isArray(dayObj[ck]) ? dayObj[ck][i] : null;
    if (Array.isArray(list) && list.length) return true;
  }
  if (Array.isArray(dayObj.cardItems) && dayObj.cardItems.some(it => it && (typeof it.staffIdx === "number" || (typeof it.staffIdx === "string" && it.staffIdx.trim() !== "")) && Number(it.staffIdx) === i)) return true;
  return false;
}

// Gộp số NV tự nhập (dayStaff) vào ngày chưa khóa, giống cách app Quản lý gộp.
export function mergeCronDay(rawDay, rawDayStaff) {
  const unwrappedDay = unwrapRtdbPayload(rawDay);
  const dayObj = (unwrappedDay && typeof unwrappedDay === "object") ? JSON.parse(JSON.stringify(unwrappedDay)) : {};
  if (rawDayStaff && typeof rawDayStaff === "object" && !dayObj.locked) {
    if (!dayObj.vals || typeof dayObj.vals !== "object") dayObj.vals = {};
    if (!Array.isArray(dayObj.staffDenoms)) dayObj.staffDenoms = Array.from({ length: 9 }, () => Array(9).fill(0));
    if (!Array.isArray(dayObj.staffNotes)) dayObj.staffNotes = Array(9).fill("");
    if (!Array.isArray(dayObj.staffConfirms)) dayObj.staffConfirms = Array(9).fill(null);

    const dayUpdatedAt = Number(rawDay && rawDay.updatedAt) || 0;
    for (let i = 0; i < 9; i++) {
      const slotNode = rawDayStaff[String(i)];
      if (!slotNode) continue;
      const slotObj = unwrapRtdbPayload(slotNode);
      if (!slotObj || typeof slotObj !== "object") continue;
      const slotMergedAt = Number(dayObj.slotMergedAt && dayObj.slotMergedAt[String(i)]) || 0;
      const slotUpdatedAt = Number(slotNode.updatedAt) || 0;
      // slotMergedAt[i] = 0 nghĩa là Quản lý chưa từng gộp/xóa slot này (xóa luôn đóng dấu slotMergedAt > 0):
      // slot còn trống trên days/<dk> thì áp dayStaff như app Quản lý; slot đã có số Quản lý thì chỉ áp khi dayStaff mới hơn ngày.
      const shouldApply = slotMergedAt > 0
        ? slotUpdatedAt > slotMergedAt
        : (dayUpdatedAt === 0 || slotUpdatedAt >= dayUpdatedAt || !cronSlotHasManagerData(dayObj, i));
      if (shouldApply) {
        if (Array.isArray(slotObj.staffDenoms)) dayObj.staffDenoms[i] = slotObj.staffDenoms;
        if (typeof slotObj.staffNote === "string") dayObj.staffNotes[i] = slotObj.staffNote;
        if (slotObj.staffShift === "ca1" || slotObj.staffShift === "ca2") {
          if (!Array.isArray(dayObj.staffShifts)) dayObj.staffShifts = Array(9).fill("ca2");
          dayObj.staffShifts[i] = slotObj.staffShift;
        }
        if (slotObj.staffConfirm === null) dayObj.staffConfirms[i] = null;
        else if (slotObj.staffConfirm && typeof slotObj.staffConfirm === "object") dayObj.staffConfirms[i] = slotObj.staffConfirm;
        if (slotObj.vals && typeof slotObj.vals === "object") {
          for (const k of CRON_ALL_ROW_KEYS) {
            if (Array.isArray(dayObj.vals[k])) dayObj.vals[k][i] = 0;
          }
          Object.keys(slotObj.vals).forEach(k => {
            if (!Array.isArray(dayObj.vals[k])) dayObj.vals[k] = Array(9).fill(0);
            dayObj.vals[k][i] = Number(slotObj.vals[k]) || 0;
          });
        }
      }
    }
  }
  return dayObj;
}

/**
 * @param {WorkerEnv} env
 * @param {string} accessToken
 * @param {string} storeId
 * @param {string} mk
 * @param {number} day
 * @param {WorkerDeps} [deps]
 */
export async function loadCronDayData(env, accessToken, storeId, mk, day, deps) {
  // V14.2: ghi nhận lỗi đọc Firebase (khác với "chưa có dữ liệu") để Cron KHÔNG gửi báo cáo rỗng "0 đ" khi mạng chập chờn.
  const readErrors = [];
  let dataReadErrors = 0;
  const safeRead = (path) => rtdbRequest(env, accessToken, path, null, deps).catch(e => {
    readErrors.push(`${path.split("/").slice(-2).join("/")}: ${String((e && e.message) || e).slice(0, 80)}`);
    if (!/\/notifySecrets$/.test(path)) dataReadErrors++;
    return null;
  });
  const [rawDay, rawDayStaff, rawMeta, rawStaff, secCfg] = await Promise.all([
    safeRead(`stores/${storeId}/months/${mk}/days/${day}`),
    safeRead(`stores/${storeId}/months/${mk}/dayStaff/${day}`),
    safeRead(`stores/${storeId}/months/${mk}/meta`),
    safeRead(`stores/${storeId}/months/${mk}/staff`),
    safeRead(`stores/${storeId}/notifySecrets`)
  ]);

  const dayObj = mergeCronDay(rawDay, rawDayStaff);
  const metaObj = unwrapRtdbPayload(rawMeta) || {};
  const monthStaff = Array.isArray(metaObj.staff) ? metaObj.staff : (Array.isArray(rawStaff) ? rawStaff : []);
  return { dayObj, monthStaff, secCfg, readError: readErrors.length ? readErrors.join("; ") : "", dataReadError: dataReadErrors > 0 };
}

/**
 * @param {WorkerEnv} env
 * @param {string} accessToken
 * @param {WorkerDeps} [deps]
 */
export async function discoverCronStoreIds(env, accessToken, deps) {
  let storeIds = String((env && env.CRON_EOD_STORE_IDS) || "")
    .split(",")
    .map(sanitizeStoreId)
    .filter(Boolean);
  if (!storeIds.length) {
    const storesShallow = await rtdbRequest(env, accessToken, "stores", { shallow: true }, deps).catch(() => null);
    storeIds = storesShallow && typeof storesShallow === "object"
      ? Object.keys(storesShallow).map(sanitizeStoreId).filter(Boolean)
      : [];
  }
  if (!storeIds.length) {
    const dSid = sanitizeStoreId((env && env.DEFAULT_STORE_ID) || DEFAULT_STORE_ID_FALLBACK);
    if (dSid) storeIds = [dSid];
  }
  return storeIds;
}

// Danh sách NV có số liệu/tiền mặt trong ngày nhưng CHƯA bấm xác nhận chốt tiền (cùng quy tắc với tổng kết).
export function listPendingStaff(dayObj, monthStaff) {
  const d = (dayObj && typeof dayObj === "object") ? dayObj : {};
  const staff = Array.isArray(monthStaff) ? monthStaff : [];
  const vals = (d.vals && typeof d.vals === "object") ? d.vals : {};
  const staffDenoms = Array.isArray(d.staffDenoms) ? d.staffDenoms : [];
  const out = [];
  for (let i = 0; i < 9; i++) {
    const rawSt = (d.dayStaffOverrides && d.dayStaffOverrides[String(i)]) || staff[i];
    const name = rawSt && typeof rawSt === "object" ? String(rawSt.name || "").trim() : String(rawSt || "").trim();
    const cf = Array.isArray(d.staffConfirms) ? d.staffConfirms[i] : (d.staffConfirms && d.staffConfirms[i]);
    if (cf && cf.ts) continue;
    const den = Array.isArray(staffDenoms[i]) ? staffDenoms[i] : null;
    const cash = den ? den.reduce((acc, q, idx) => acc + (Number(q) || 0) * (DENOMS[idx] || 0), 0) : 0;
    const hasVal = Object.keys(vals).some(k => Array.isArray(vals[k]) && (Number(vals[k][i]) || 0) !== 0);
    if (hasVal || cash > 0) out.push({ slot: i, name: name || `NV ${i + 1}`, cash });
  }
  return out;
}

export function buildCronRemindText(opts) {
  const storeName = String((opts && opts.storeName) || (opts && opts.storeId) || "Cửa hàng");
  const pending = Array.isArray(opts && opts.pending) ? opts.pending : [];
  const lines = [
    `⏰ NHẮC CHỐT TIỀN — ${storeName}`,
    `📅 Ngày: ${String((opts && opts.dateStr) || "")} • ${String((opts && opts.timeStr) || "")}`,
    `Còn ${pending.length} nhân viên CHƯA xác nhận chốt tiền:`
  ];
  pending.forEach(p => lines.push(`• ${p.name}${p.cash > 0 ? ` (đã đếm tiền mặt ${fmtVnd(p.cash)}đ)` : ""}`));
  if (opts && opts.eodTimeStr) lines.push("", `Tổng kết tự động lúc ${opts.eodTimeStr}.`);
  return lines.join("\n").slice(0, TG_MAX_TOTAL_CHARS);
}

export function hhmm(h, m) {
  return `${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}`;
}

/**
 * @param {ScheduledEvent | null} event
 * @param {WorkerEnv} env
 * @param {WorkerDeps} [deps]
 */
export async function runScheduledEod(event, env, deps) {
  const hasSA = Boolean(getProjectId(env) && env && env.FIREBASE_CLIENT_EMAIL && env.FIREBASE_PRIVATE_KEY && getDbBaseUrl(env));
  if (!hasSA) return { ok: false, skipped: "NO_SERVICE_ACCOUNT" };

  const accessToken = await getGoogleAccessToken(env, deps);
  const nowMs = getNowMs(deps);
  const vn = getVietnamDateParts(nowMs);
  const mk = `${vn.year}-${String(vn.month).padStart(2, "0")}`;
  const dateStr = `${String(vn.day).padStart(2, "0")}/${String(vn.month).padStart(2, "0")}/${vn.year}`;

  const storeIds = await discoverCronStoreIds(env, accessToken, deps);

  const processed = [];
  for (const storeId of storeIds) {
    // V14.2: lỗi ở 1 cửa hàng không làm dừng các cửa hàng khác, và được ghi dấu để gửi lại / gửi bù.
    try {
      await runScheduledEodForStore({ env, accessToken, storeId, vn, mk, dateStr, nowMs, deps, processed });
    } catch (e) {
      const dedupeKey = `cron_eod_${vn.year}_${vn.month}_d${vn.day}`;
      processed.push({ storeId, ok: false, error: String((e && e.message) || e).slice(0, 200) });
      await markCronEodFailed(env, accessToken, storeId, dedupeKey, nowMs, { error: String((e && e.message) || e).slice(0, 200) }, deps);
    }
  }

  return { ok: true, mk, day: vn.day, processed };
}

/**
 * @param {{ env: WorkerEnv, accessToken: string, storeId: string, vn: any, mk: string, dateStr: string, nowMs: number, deps?: WorkerDeps, processed: unknown[] }} opts
 */
async function runScheduledEodForStore({ env, accessToken, storeId, vn, mk, dateStr, nowMs, deps, processed }) {
  {
    const rawSecPub = await rtdbRequest(env, accessToken, `stores/${storeId}/securityPublic`, null, deps).catch(() => null);
    const secPub = unwrapRtdbPayload(rawSecPub);
    const pubCfg = applyNotifyScheduleV2((secPub && secPub.gatewayCfg) || (rawSecPub && rawSecPub.gatewayCfg) || null);
    if (!pubCfg || !pubCfg.notifyEnabled || !pubCfg.autoCronEod) {
      processed.push({ storeId, skipped: "DISABLED" });
      return;
    }

    const cutoffHour = parseFiniteIntOpt(pubCfg.eodHourVN) ?? parseFiniteIntOpt(env && env.EOD_CRON_HOUR_VN) ?? DEFAULT_EOD_HOUR_VN;
    const cutoffMin = parseFiniteIntOpt(pubCfg.eodMinuteVN) ?? parseFiniteIntOpt(env && env.EOD_CRON_MINUTE_VN) ?? DEFAULT_EOD_MINUTE_VN;
    const nowMin = vn.hour * 60 + vn.minute;
    if (nowMin < (cutoffHour * 60 + cutoffMin)) {
      const remindHour = parseFiniteIntOpt(pubCfg.remindHourVN) ?? parseFiniteIntOpt(env && env.REMIND_CRON_HOUR_VN) ?? DEFAULT_REMIND_HOUR_VN;
      const remindMin = parseFiniteIntOpt(pubCfg.remindMinuteVN) ?? parseFiniteIntOpt(env && env.REMIND_CRON_MINUTE_VN) ?? DEFAULT_REMIND_MINUTE_VN;
      // V14.0: báo cáo cuối ngày hôm qua chưa gửi được (Telegram/mạng lỗi tới nửa đêm) -> gửi bù từ 07:00 sáng nay.
      if (nowMin >= CATCHUP_FROM_MIN_VN) {
        const yVn = getVietnamDateParts(nowMs - 86400000);
        const catchUp = await runCronEodForStore({ env, accessToken, storeId, pubCfg, vn: yVn, nowMs, deps, catchUp: true });
        if (!catchUp.skipped) processed.push(catchUp);
      }
      // V14.2: đặt sẵn dấu "chờ gửi" cho báo cáo tối nay. Nếu cả buổi tối Worker không chạy được
      // (mất quyền Firebase, sự cố Cloudflare...), sáng mai vẫn thấy dấu này để gửi bù.
      if (nowMin >= CATCHUP_FROM_MIN_VN) await markCronEodPending(env, accessToken, storeId, vn, nowMs, deps);
      // V14.2: báo cáo tuần (thứ Hai từ 08:00): tổng nộp, tổng lệch theo từng NV của tuần trước.
      if (vn.weekday === 1 && nowMin >= WEEKLY_FROM_MIN_VN && pubCfg.weeklyReport === true) {
        const wk = await runCronWeeklyForStore({ env, accessToken, storeId, pubCfg, nowMs, deps });
        if (!wk.skipped) processed.push(wk);
      }
      if (pubCfg.remindPending === false || nowMin < (remindHour * 60 + remindMin)) {
        processed.push({ storeId, skipped: "BEFORE_CUTOFF", vnTime: `${vn.hour}:${String(vn.minute).padStart(2, "0")}` });
        return;
      }
      processed.push(await runCronRemindForStore({
        env, accessToken, storeId, pubCfg, mk, vn, dateStr, nowMs, deps,
        eodTimeStr: hhmm(cutoffHour, cutoffMin)
      }));
      return;
    }

    processed.push(await runCronEodForStore({ env, accessToken, storeId, pubCfg, vn, nowMs, deps }));
  }
}


// Gửi "Tổng kết cuối ngày" của ngày vn (1 lần/ngày nhờ notifySent/cron_eod_...). catchUp = gửi bù ngày hôm qua.
// notifyFailed/cron_eod_... = báo cáo CHƯA gửi xong: { pending } (đặt sẵn từ sáng) hoặc { failedAt, progress, attempts }.
// progress ghi số phần đã gửi của từng nơi nhận (telegram:<chatId>, zalo_...:<id>) -> lần sau chỉ gửi tiếp phần/nơi còn thiếu.
const CATCHUP_FROM_MIN_VN = 7 * 60;
export const CATCHUP_MAX_ATTEMPTS = 8;
function cronEodKey(vn) { return `cron_eod_${vn.year}_${vn.month}_d${vn.day}`; }
/**
 * @param {WorkerEnv} env
 * @param {string} accessToken
 * @param {string} storeId
 * @param {unknown} vn
 * @param {number} nowMs
 * @param {WorkerDeps} [deps]
 */
async function markCronEodPending(env, accessToken, storeId, vn, nowMs, deps) {
  const key = cronEodKey(vn);
  const sent = await rtdbRequest(env, accessToken, `stores/${storeId}/notifySent/${key}`, null, deps).catch(() => null);
  if (sent && sent.ok) return;
  const cur = await rtdbRequest(env, accessToken, `stores/${storeId}/notifyFailed/${key}`, null, deps).catch(() => undefined);
  if (cur !== null) return; // đã có dấu (hoặc đọc lỗi) -> không ghi đè
  await rtdbRequest(env, accessToken, `stores/${storeId}/notifyFailed/${key}`, {
    method: "PUT", body: { pending: true, markedAt: new Date(nowMs).toISOString() }
  }, deps).catch(() => {});
}
/**
 * @param {WorkerEnv} env
 * @param {string} accessToken
 * @param {string} storeId
 * @param {string} key
 * @param {number} nowMs
 * @param {any} [extra]
 * @param {WorkerDeps} [deps]
 */
export async function markCronEodFailed(env, accessToken, storeId, key, nowMs, extra, deps) {
  const path = `stores/${storeId}/notifyFailed/${key}`;
  const cur = await rtdbRequest(env, accessToken, path, null, deps).catch(() => null);
  const prev = (cur && typeof cur === "object") ? cur : {};
  await rtdbRequest(env, accessToken, path, {
    method: "PUT",
    body: {
      failedAt: new Date(nowMs).toISOString(),
      attempts: (Number(prev.attempts) || 0) + 1,
      ...(prev.progress && typeof prev.progress === "object" ? { progress: prev.progress } : {}),
      ...(extra || {})
    }
  }, deps).catch(() => {});
}
/**
 * @param {{ env: WorkerEnv, accessToken: string, storeId: string, pubCfg: any, vn: any, nowMs: number, deps?: WorkerDeps, catchUp?: boolean }} opts
 */
async function runCronEodForStore({ env, accessToken, storeId, pubCfg, vn, nowMs, deps, catchUp }) {
  const dedupeKey = cronEodKey(vn);
  const failPath = `stores/${storeId}/notifyFailed/${dedupeKey}`;
  const failed = await rtdbRequest(env, accessToken, failPath, null, deps).catch(() => null);
  if (catchUp) {
    // Chỉ gửi bù khi có dấu "chưa gửi xong" (đặt sẵn từ sáng / lỗi tối qua), tránh gửi bù những ngày không có lịch gửi.
    if (!failed) return { storeId, skipped: "NO_CATCHUP", dedupeKey };
    if ((Number(failed.attempts) || 0) >= CATCHUP_MAX_ATTEMPTS) return { storeId, skipped: "CATCHUP_GAVE_UP", dedupeKey };
  }
  const alreadySent = await rtdbRequest(env, accessToken, `stores/${storeId}/notifySent/${dedupeKey}`, null, deps).catch(() => null);
  if (alreadySent && alreadySent.ok) return { storeId, skipped: "ALREADY_SENT", dedupeKey };
  const mk = `${vn.year}-${String(vn.month).padStart(2, "0")}`;
  const dateStr = `${String(vn.day).padStart(2, "0")}/${String(vn.month).padStart(2, "0")}/${vn.year}`;
  const { dayObj, monthStaff, secCfg, readError } = await loadCronDayData(env, accessToken, storeId, mk, vn.day, deps);
  if (readError) {
    // V14.2: đọc Firebase lỗi -> KHÔNG gửi báo cáo rỗng "0 đ"; ghi dấu để lần chạy sau (15 phút) / sáng mai gửi lại.
    await markCronEodFailed(env, accessToken, storeId, dedupeKey, nowMs, { error: `READ_FAILED ${readError}`.slice(0, 200) }, deps);
    return { storeId, ok: false, dedupeKey, readError, ...(catchUp ? { catchUp: true } : {}), channels: [] };
  }
  const channelCfg = getEffectiveChannelConfig(env, pubCfg, secCfg);
  const storeName = String(pubCfg.storeName || storeId);
  let text = buildCronEodReportText({ storeId, storeName, dateStr, dayObj, monthStaff });
  if (catchUp) text = "⏪ GỬI BÙ (tối qua chưa gửi được)\n" + text;
  // Nội dung đổi (số liệu mới / bản gửi bù) thì nơi gửi dở được gửi lại từ đầu; nơi đã nhận đủ thì không gửi lại.
  const textSig = textFingerprint(text);
  const prevProg = (failed && failed.progress && typeof failed.progress === "object") ? failed.progress : {};
  const resume = {};
  Object.keys(prevProg).forEach(k => {
    const v = prevProg[k];
    if (v && v.done) resume[decodeNotifyKey(k)] = "done";
    else if (v && v.sig === textSig && Number(v.sent) > 0) resume[decodeNotifyKey(k)] = Number(v.sent);
  });
  const results = await dispatchToChannels(channelCfg, {
    storeId,
    storeName,
    eventType: "eod_cron",
    title: `Tổng kết cuối ngày ${dateStr}${catchUp ? " (gửi bù)" : ""}`,
    text,
    resume,
    sentAt: new Date(nowMs).toISOString()
  }, deps);
  const anyOk = results.some(r => r.ok);
  const allOk = results.length > 0 && results.every(r => r.ok);
  if (allOk) {
    await rtdbRequest(env, accessToken, `stores/${storeId}/notifySent/${dedupeKey}`, {
      method: "PUT",
      body: {
        ok: true,
        eventType: "eod_cron",
        by: "worker-cron",
        sentAt: new Date(nowMs).toISOString(),
        ...(catchUp ? { catchUp: true } : {}),
        channels: results.map(r => ({ channel: r.channel, target: r.target, ok: r.ok, error: r.error || "", ...(r.skipped ? { earlier: true } : {}) }))
      }
    }, deps).catch(() => {});
    await rtdbRequest(env, accessToken, failPath, { method: "DELETE" }, deps).catch(() => {});
  } else {
    // V14.2: còn nơi nhận chưa gửi xong (kể cả khi nơi khác đã nhận) -> giữ dấu + tiến độ để chỉ gửi tiếp nơi/phần còn thiếu.
    const progress = {};
    results.forEach(r => {
      const k = encodeNotifyKey(r.key || `${r.channel}:${r.target}`);
      progress[k] = r.ok ? { done: true } : { sent: Number(r.partsSent) || 0, sig: textSig };
    });
    await rtdbRequest(env, accessToken, failPath, {
      method: "PUT",
      body: {
        failedAt: new Date(nowMs).toISOString(),
        attempts: (Number(failed && failed.attempts) || 0) + 1,
        progress,
        channels: results.map(r => ({ channel: r.channel, error: String(r.error || "").slice(0, 200) }))
      }
    }, deps).catch(() => {});
  }
  return { storeId, ok: anyOk, allOk, dedupeKey, ...(catchUp ? { catchUp: true } : {}), channels: results };
}
// Dấu vân tay ngắn của nội dung (FNV-1a 32-bit + độ dài), chỉ để biết nội dung có đổi hay không.
export function textFingerprint(text) {
  const str = String(text || "");
  let h = 0x811c9dc5;
  for (let i = 0; i < str.length; i++) { h ^= str.charCodeAt(i); h = Math.imul(h, 0x01000193) >>> 0; }
  return `${h.toString(16)}_${str.length}`;
}
// Khóa Firebase không được chứa . # $ [ ] / -> mã hóa nơi nhận (VD URL webhook) trước khi lưu tiến độ.
function encodeNotifyKey(k) {
  return String(k || "").replace(/[.#$\[\]\/%]/g, ch => "%" + ch.charCodeAt(0).toString(16).toUpperCase().padStart(2, "0")).slice(0, 700);
}
function decodeNotifyKey(k) {
  return String(k || "").replace(/%([0-9A-F]{2})/g, (_, h) => String.fromCharCode(parseInt(h, 16)));
}
