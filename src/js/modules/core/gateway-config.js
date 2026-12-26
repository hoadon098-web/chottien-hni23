// V24.4: cấu hình Gateway (địa chỉ, bật tin báo) lưu trên máy này.
import { getSavedCloudConfig } from "./cloud-config.js";
import { lsGet, swallow } from "./diag.js";
import { HNI_GATEWAY_PUBLIC_KEY } from "../pure/app-keys.js";

/** @returns {HniGatewayConfig} */
export function getDefaultGatewayPublicConfig() {
  return {
    gatewayUrl: "",
    notifyEnabled: false,
    notifyOnStaffClose: false,
    notifyOnDayLock: false,
    autoCronEod: true,
    eodHourVN: 22,
    eodMinuteVN: 30,
    remindPending: true,
    remindHourVN: 16,
    remindMinuteVN: 0,
    notifySchedVer: 2,
    diffAlertVnd: 200000,
    weeklyReport: true, errorDigest: false, // V21.2: errorDigest = tóm tắt lỗi trên các máy mỗi sáng (mặc định tắt)
    tgChatId: "",
    zaloMode: "oa",
    zaloChatId: "",
    zaloWebhookUrl: "",
    storeName: "HNI23"
  };
}

/** @param {string} raw */
export function normalizeGatewayUrl(raw) {
  const s = String(raw || "").trim().replace(/\/+$/, "");
  if (!s) return "";
  if (/^\/__mock_gateway__\/[a-zA-Z0-9_.-]+$/i.test(s)) return s;
  if (/^https:\/\/[^\s]+$/i.test(s)) return s;
  if (/^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?(\/[^\s]*)?$/i.test(s)) return s;
  return "";
}

/** @param {unknown} raw */
export function sanitizeGatewayPublicConfig(raw) {
  const def = getDefaultGatewayPublicConfig();
  /** @type {Partial<HniGatewayConfig>} */
  const src = (raw && typeof raw === "object") ? raw : {};
  const hRaw = Number(src.eodHourVN);
  const mRaw = Number(src.eodMinuteVN);
  const rhRaw = Number(src.remindHourVN);
  const rmRaw = Number(src.remindMinuteVN);
  // lịch thông báo mới = chỉ 2 lần/ngày (16:00 báo cáo giữa ngày, 22:30 tổng kết cuối ngày).
  // Cấu hình cũ (chưa có notifySchedVer 2) được chuyển sang lịch mới: tắt tin nhắn theo từng lần NV chốt / khóa sổ.
  if (Number(src.notifySchedVer) !== 2) {
    return sanitizeGatewayPublicConfig({
      ...src,
      notifySchedVer: 2,
      notifyOnStaffClose: false,
      notifyOnDayLock: false,
      remindPending: true,
      remindHourVN: 16, remindMinuteVN: 0
    });
  }
  return {
    notifySchedVer: 2,
    gatewayUrl: normalizeGatewayUrl(src.gatewayUrl || ""),
    notifyEnabled: !!src.notifyEnabled,
    notifyOnStaffClose: src.notifyOnStaffClose !== false,
    notifyOnDayLock: src.notifyOnDayLock !== false,
    autoCronEod: !!src.autoCronEod,
    eodHourVN: Number.isInteger(hRaw) ? Math.max(0, Math.min(23, hRaw)) : def.eodHourVN,
    eodMinuteVN: Number.isInteger(mRaw) ? Math.max(0, Math.min(hRaw >= 23 ? 45 : 59, mRaw)) : def.eodMinuteVN, // V27.3: lượt gửi cuối trong ngày của Gateway là 23:45
    remindPending: src.remindPending !== false,
    remindHourVN: (src.remindHourVN !== undefined && src.remindHourVN !== null && /** @type {unknown} */ (src.remindHourVN) !== "" && Number.isInteger(rhRaw)) ? Math.max(0, Math.min(23, rhRaw)) : def.remindHourVN,
    remindMinuteVN: (src.remindMinuteVN !== undefined && src.remindMinuteVN !== null && /** @type {unknown} */ (src.remindMinuteVN) !== "" && Number.isInteger(rmRaw)) ? Math.max(0, Math.min(59, rmRaw)) : def.remindMinuteVN,
    // báo ngay khi NV chốt lệch từ mức này trở lên (0 = tắt); báo cáo tuần sáng thứ Hai.
    diffAlertVnd: (src.diffAlertVnd === undefined || src.diffAlertVnd === null || /** @type {unknown} */ (src.diffAlertVnd) === "") ? def.diffAlertVnd : Math.max(0, Math.min(1000000000, Math.round(Number(src.diffAlertVnd) || 0))),
    weeklyReport: src.weeklyReport !== false, errorDigest: src.errorDigest === true,
    tgChatId: String(src.tgChatId || "").trim().slice(0, 200),
    zaloMode: String(src.zaloMode || "oa").trim().toLowerCase() === "bot" ? "bot" : "oa",
    zaloChatId: String(src.zaloChatId || "").trim().slice(0, 200),
    zaloWebhookUrl: normalizeGatewayUrl(src.zaloWebhookUrl || "") || (/^https:\/\/[^\s]+$/i.test(String(src.zaloWebhookUrl || "").trim()) ? String(src.zaloWebhookUrl).trim().slice(0, 500) : ""),
    storeName: String(src.storeName || def.storeName).trim().slice(0, 80) || def.storeName
  };
}

export function getGatewayPublicConfig() {
  let base = null;
  try {
    const raw = lsGet(HNI_GATEWAY_PUBLIC_KEY);
    if (raw) base = sanitizeGatewayPublicConfig(JSON.parse(raw));
  } catch (e) { swallow(e, "09-gateway-notify:101"); }
  if (!base) base = getDefaultGatewayPublicConfig();
  // V27.3: bản Web có sẵn địa chỉ Gateway thì luôn dùng địa chỉ đó. Địa chỉ trong cấu hình Cloud do Quản lý ghi được, không được phép
  // chuyển mã đăng nhập của người khác sang máy chủ lạ.
  try {
    const fbCfg = getSavedCloudConfig();
    if (fbCfg && fbCfg.gatewayUrl && (!base.gatewayUrl || fbCfg.requireCloudLogin)) base.gatewayUrl = normalizeGatewayUrl(fbCfg.gatewayUrl) || base.gatewayUrl;
  } catch (e) { swallow(e, "09-gateway-notify:107"); }
  return base;
}
