// V26.0: đổi 1 tháng trong bản sao lưu đêm thành file "Dữ liệu chốt tiền" đúng dạng của app (như nút Sao lưu theo tháng),
// để Admin nạp lại bằng Khôi phục dữ liệu (.json) ngay trong app, không phải vào Firebase.
// Phần của Cloudflare Worker Gateway (worker/src/index.js là điểm vào). wrangler deploy thẳng từ worker/src/index.js; build.py gom bản worker/hni23-gateway.js (không commit) cho unit test.
import { GATEWAY_VERSION } from "./00-version.js";
import { unwrapRtdbPayload } from "./02-google-auth-rtdb.js";
import { hasSingleDayMeaningfulData } from "../../src/js/modules/pure/day-has-data.js";
import { mergeDayForRestore } from "./07b-cron-merge-day.js";

/** @typedef {Record<string, CloudNodeRaw>} DayNodes */

/** Tháng có số liệu thật hay chỉ là các ngày trống do app tạo sẵn khi mở xem. @param {{ days?: DayNodes, dayStaff?: Record<string, DayNodes>, dayShared?: DayNodes } | null} month */
export function monthHasData(month) {
  if (!month) return false;
  if (Object.values(month.days || {}).some(d => hasSingleDayMeaningfulData(/** @type {HniDay} */ (unwrapRtdbPayload(d))))) return true;
  return [month.dayStaff, month.dayShared].some(v => Object.values(v || {}).some(Boolean));
}

/** null = tháng không có ngày nào. @param {string} mk @param {{ meta?: CloudNodeRaw, days?: DayNodes, dayStaff?: Record<string, DayNodes>, dayShared?: DayNodes } | null} month @param {number} savedAt */
export function buildMonthRestoreJson(mk, month, savedAt) {
  // Firebase trả nhánh có khóa số liền nhau dưới dạng mảng, phần tử thiếu là null: Object.keys vẫn cho đúng số ngày.
  const days = (month && month.days) || {}, dayStaff = (month && month.dayStaff) || {}, dayShared = (month && month.dayShared) || {};
  /** @type {Record<string, HniDay>} */
  const out = {};
  for (const dk of new Set([...Object.keys(days), ...Object.keys(dayStaff), ...Object.keys(dayShared)])) {
    if (!/^([1-9]|[12]\d|3[01])$/.test(dk) || !(days[dk] || dayStaff[dk] || dayShared[dk])) continue;
    out[dk] = mergeDayForRestore(days[dk], dayStaff[dk], dayShared[dk]);
  }
  if (!Object.keys(out).length) return null;
  const meta = unwrapRtdbPayload(month && month.meta) || {};
  return JSON.stringify({ __hni23_snapshot: true, __hni23_month_backup: mk, version: GATEWAY_VERSION, savedAt, db: { [mk]: { ...meta, days: out } } });
}
