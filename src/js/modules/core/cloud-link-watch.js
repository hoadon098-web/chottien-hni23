// V30.1: phát hiện đường nối Cloud bị treo: máy vẫn có mạng, Firebase vẫn tưởng đang nối nhưng không lệnh nào được trả lời.
// Lúc đó lượt gửi chờ mãi và số của máy khác cũng không về. Dấu hiệu dùng để đo: lệnh báo trạng thái máy (admin/03-device-presence.js)
// gửi đều đặn, Cloud nhận thì trả lời. Quá LINK_STUCK_MS chưa thấy trả lời thì ngắt rồi nối lại: lượt gửi đang treo bị hủy,
// thay đổi vào lại hàng chờ và được gửi ngay khi nối xong (11-push-dirty.js, 09-realtime-listeners.js).
import { cloudConnected, cloudPushInFlight, fbDb } from "../state/cloud-sync.js";
import { swallow } from "./diag.js";
import { showQuickToast } from "./ui-toast.js";

export const LINK_STUCK_MS = 30000;
const COOLDOWN_MIN_MS = 60000;
const COOLDOWN_MAX_MS = 600000;

/** Lệnh đã gửi mà Cloud chưa trả lời -> giờ gửi. @type {Map<object, number>} */
const waiting = new Map();
let lastOfflineAt = 0;
let nextResetAt = 0;
let cooldownMs = COOLDOWN_MIN_MS;

/** Theo dõi một lệnh ghi: Cloud nhận hay từ chối đều tính là đường nối còn sống. @param {Promise<unknown>} sent @param {number} [now] */
export function watchCloudReply(sent, now = Date.now()) {
  const key = {};
  waiting.set(key, now);
  const answered = () => {
    if (waiting.delete(key) && !waiting.size) cooldownMs = COOLDOWN_MIN_MS;
  };
  return sent.then(answered, answered);
}

/** Đang gửi số mà chưa có lệnh nào chờ trả lời thì nên hỏi Cloud ngay, không đợi đủ chu kỳ. */
export function shouldProbeCloudNow() { return cloudPushInFlight && waiting.size === 0; }

/** Đổi tài khoản / đăng xuất: bỏ các lệnh đang theo dõi. */
export function resetCloudLinkWatch() {
  waiting.clear();
  lastOfflineAt = 0;
  nextResetAt = 0;
  cooldownMs = COOLDOWN_MIN_MS;
}

/** Gọi đều đặn. Trả về true nếu vừa ngắt và nối lại. @param {number} [now] */
export function reviveStuckCloudLink(now = Date.now()) {
  // Đang mất mạng thật: Firebase tự nối lại, chỉ tính giờ chờ từ lúc có mạng trở lại.
  if (!fbDb || !cloudConnected || !navigator.onLine) { lastOfflineAt = now; return false; }
  if (!waiting.size || now < nextResetAt) return false;
  const oldest = Math.max(Math.min(...waiting.values()), lastOfflineAt);
  if (now - oldest < LINK_STUCK_MS) return false;
  if (typeof fbDb.goOffline !== "function" || typeof fbDb.goOnline !== "function") return false;
  nextResetAt = now + cooldownMs;
  cooldownMs = Math.min(COOLDOWN_MAX_MS, cooldownMs * 2);
  swallow(new Error("CLOUD_LINK_STUCK"), "cloud-link-watch");
  showQuickToast("🔄 Đường nối Cloud bị treo, app đang tự nối lại.");
  fbDb.goOffline();
  fbDb.goOnline();
  return true;
}
