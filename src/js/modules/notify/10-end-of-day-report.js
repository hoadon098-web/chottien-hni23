// V24.3: tin tổng kết cuối ngày — soạn nội dung và tự gửi khi khóa sổ.
import { onSignal } from "../core/signals.js";
import { getMonthKey } from "../core/01-core-dialogs-state.js";
import { calcDay, ensureMonth } from "../core/02-month-day-calc.js";
import { getCloudStoreId, getSavedCloudConfig } from "../core/cloud-config.js";
import { showQuickToast } from "../core/ui-toast.js";
import { dispatchHniNotification } from "./09-gateway-notify-p2.js";
import { sanitizeNotifySafeKey } from "./09-gateway-notify.js";
import { getGatewayPublicConfig } from "../core/gateway-config.js";
import { createEmptyDay } from "../pure/data-sanitize.js";
import { buildDayNoteSummary } from "../pure/day-note-summary.js";
import { parseStrictIntIndex } from "../pure/day-staff.js";
import { fmt, fmtSigned, formatStaffNoteLine } from "../pure/format-vn.js";
import { sha256Hex } from "../pure/password-hash.js";
import { getMgrReceiptStatus } from "../core/staff-day-status.js";
import { currentMonth, currentYear } from "../state/core.js";

/** @param {number} dayNum @param {HniDayLockOpts} opts */
export function maybeTriggerAutoEodOnLock(dayNum, opts) {
  const cfg = getGatewayPublicConfig();
  /** @type {HniDayLockOpts} */
  const o = (opts && typeof opts === "object") ? opts : {};
  if (o.sendEodOverride === false) return;
  const shouldSend = (o.sendEodOverride === true) || (cfg.notifyEnabled && cfg.notifyOnDayLock);
  if (!shouldSend) return;
  const mk = getMonthKey();
  const text = buildEndOfDayReportNotificationText(dayNum, { includeEmptyNoteLine: true });
  // V27.3: khóa kèm dấu nội dung: mở khóa sửa số rồi khóa lại thì báo cáo mới được gửi, khóa lại mà số y nguyên thì không gửi trùng.
  const dedupeKey = sanitizeNotifySafeKey(`eod_lock_${mk}_d${dayNum}_${sha256Hex(text).slice(0, 12)}`);
  dispatchHniNotification({
    eventType: "eod_report",
    title: `Tổng kết cuối ngày ${dayNum}`,
    text,
    dedupeKey,
    force: o.sendEodOverride === true
  }).then(res => {
    if (res && res.ok && res.partial) warnEodNotSent(dayNum, "mới tới được một số nơi nhận, kiểm tra lại cài đặt Telegram / Zalo");
    else if (res && res.ok && res.deduped) showQuickToast(`ℹ️ Báo cáo ngày ${dayNum} đã gửi trước đó, số không đổi nên không gửi lại`);
    else if (res && res.ok) showQuickToast("✈ Đã tự gửi Báo cáo cuối ngày qua Telegram / Zalo!");
    else if (res && !res.ok && res.skipped !== "NO_CLOUD") warnEodNotSent(dayNum, res.message || res.error);
  }).catch(e => warnEodNotSent(dayNum, e && e.message));
}

// V27.2: trước đây lỗi chỉ nằm trong nhật ký trình duyệt nên Quản lý tưởng tin đã gửi.
/** @param {number} dayNum @param {string | undefined} why */
function warnEodNotSent(dayNum, why) {
  console.warn("Báo cáo cuối ngày chưa gửi được:", why);
  showQuickToast(`⚠️ Ngày ${dayNum} đã khóa sổ nhưng báo cáo CHƯA gửi được qua Telegram / Zalo${why ? `: ${why}` : ""}`);
}

/** @param {number} dayNum @param {{ includeEmptyNoteLine: boolean }} opts */
export function buildEndOfDayReportNotificationText(dayNum, opts) {
  const dayN = parseStrictIntIndex(dayNum);
  const m = ensureMonth();
  const d = (m && m.days && m.days[dayN]) ? m.days[dayN] : createEmptyDay();
  const c = calcDay(dayN);
  const st = getMgrReceiptStatus(dayN);
  const cfg = getGatewayPublicConfig();
  const storeName = cfg.storeName || getCloudStoreId(getSavedCloudConfig()) || "HNI23";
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
  /** @type {string[]} */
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

onSignal("dayClosed", maybeTriggerAutoEodOnLock);
