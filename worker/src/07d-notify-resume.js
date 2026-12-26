// V27.3: gửi tin tự động cho nhiều nơi nhận mà không bỏ sót, không gửi trùng (tách từ 07-cron-eod.js, dùng chung cho báo cáo tuần, ca 1, lỗi máy).
// Chỉ ghi dấu "đã gửi" khi MỌI nơi nhận đã nhận đủ. Còn nơi lỗi thì giữ tiến độ ở notifyFailed/<khóa>, lượt sau chỉ gửi tiếp nơi còn thiếu.
// Phần của Cloudflare Worker Gateway (worker/src/index.js là điểm vào). wrangler deploy thẳng từ worker/src/index.js; build.py gom bản worker/hni23-gateway.js (không commit) cho unit test.
import { rtdbRequest } from "./02-google-auth-rtdb.js";
import { dispatchToChannels } from "./04-notify-channels.js";
import { writeSentMark } from "./07c-notify-marks.js";

/** Quá chừng này lần mà vẫn còn nơi lỗi thì thôi, tránh gọi mãi 1 nơi nhận đã hỏng. */
export const NOTIFY_MAX_ATTEMPTS = 8;

// Dấu vân tay ngắn của nội dung (FNV-1a 32-bit + độ dài), chỉ để biết nội dung có đổi hay không.
/** @param {unknown} text */
export function textFingerprint(text) {
  const str = String(text || "");
  let h = 0x811c9dc5;
  for (let i = 0; i < str.length; i++) { h ^= str.charCodeAt(i); h = Math.imul(h, 0x01000193) >>> 0; }
  return `${h.toString(16)}_${str.length}`;
}
// Khóa Firebase không được chứa . # $ [ ] / -> mã hóa nơi nhận (VD URL webhook) trước khi lưu tiến độ.
/** @param {unknown} k */
function encodeNotifyKey(k) {
  return String(k || "").replace(/[.#$\[\]\/%]/g, ch => "%" + ch.charCodeAt(0).toString(16).toUpperCase().padStart(2, "0")).slice(0, 700);
}
/** @param {unknown} k */
function decodeNotifyKey(k) {
  return String(k || "").replace(/%([0-9A-F]{2})/g, (_, h) => String.fromCharCode(parseInt(h, 16)));
}

/** @typedef {Record<string, { done?: boolean, sent?: number, sig?: string }>} NotifyProgress */
/** @typedef {{ attempts?: number, catchUpAttempts?: number, progress?: NotifyProgress }} NotifyFailed */

/** Nơi nào đã nhận đủ, nơi nào gửi dở. Nội dung đổi thì nơi gửi dở được gửi lại từ đầu. @param {{ progress?: NotifyProgress } | null | undefined} saved @param {string} sig @returns {Record<string, "done" | number>} */
export function resumeFrom(saved, sig) {
  const prev = (saved && saved.progress && typeof saved.progress === "object") ? saved.progress : {};
  /** @type {Record<string, "done" | number>} */
  const resume = {};
  Object.keys(prev).forEach(k => {
    const v = prev[k];
    if (v && v.done) resume[decodeNotifyKey(k)] = "done";
    else if (v && v.sig === sig && Number(v.sent) > 0) resume[decodeNotifyKey(k)] = Number(v.sent);
  });
  return resume;
}

/** @param {Array<{ key?: string, channel?: string, target?: string, ok?: boolean, partsSent?: number }>} results @param {string} sig @returns {NotifyProgress} */
export function progressOf(results, sig) {
  /** @type {NotifyProgress} */
  const progress = {};
  results.forEach(r => { progress[encodeNotifyKey(r.key || `${r.channel}:${r.target}`)] = r.ok ? { done: true } : { sent: Number(r.partsSent) || 0, sig }; });
  return progress;
}

/** Đã thử đủ số lần, và ít nhất 1 nơi đã nhận: coi như xong. @param {NotifyFailed | null | undefined} failed */
export function partialGaveUp(failed) {
  return Boolean(failed && (Number(failed.attempts) || 0) >= NOTIFY_MAX_ATTEMPTS && Object.values(failed.progress || {}).some(p => p && p.done));
}

/**
 * Gửi tin rồi ghi dấu. `failed` = nội dung notifyFailed/<khóa> đọc trước đó (null nếu chưa có).
 * @param {{ env: WorkerEnv, accessToken: string, storeId: string, key: string, nowMs: number, deps?: WorkerDeps, channelCfg: Parameters<typeof dispatchToChannels>[0], failed: NotifyFailed | null,
 *   payload: Record<string, unknown> & { text: string, eventType: string }, markExtra?: Record<string, unknown>, failExtra?: Record<string, unknown> }} o
 */
export async function sendAndMark({ env, accessToken, storeId, key, nowMs, deps, channelCfg, failed, payload, markExtra, failExtra }) {
  const failPath = `stores/${storeId}/notifyFailed/${key}`;
  const sig = textFingerprint(payload.text);
  const sentAt = new Date(nowMs).toISOString();
  const results = await dispatchToChannels(channelCfg, { storeId, sentAt, ...payload, resume: resumeFrom(failed, sig) }, deps);
  const anyOk = results.some(r => r.ok);
  const allOk = results.length > 0 && results.every(r => r.ok);
  if (allOk) {
    await writeSentMark(env, accessToken, storeId, key, {
      eventType: payload.eventType, sentAt, ...(markExtra || {}),
      channels: results.map(r => ({ channel: r.channel, target: r.target, ok: r.ok, error: r.error || "", ...(r.skipped ? { earlier: true } : {}) }))
    }, deps);
    if (failed) await rtdbRequest(env, accessToken, failPath, { method: "DELETE" }, deps).catch(() => {});
  } else {
    await rtdbRequest(env, accessToken, failPath, {
      method: "PUT",
      body: {
        failedAt: sentAt,
        attempts: (Number(failed && failed.attempts) || 0) + 1,
        ...(failed && failed.catchUpAttempts ? { catchUpAttempts: failed.catchUpAttempts } : {}),
        ...(failExtra || {}),
        progress: progressOf(results, sig),
        channels: results.map(r => ({ channel: r.channel, error: String(r.error || "").slice(0, 200) }))
      }
    }, deps).catch(() => {});
  }
  return { results, anyOk, allOk };
}
