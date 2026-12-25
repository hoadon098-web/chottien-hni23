// V27.2: dấu "đã gửi" của các tin tự động (stores/<id>/notifySent/<khóa>). Dấu quyết định có gửi lại hay không nên phải chắc chắn:
// không đọc được dấu thì chưa gửi (lượt Cron sau thử lại), ghi dấu lỗi thì ghi lại ngay, tránh gửi 1 tin nhiều lần.
// Phần của Cloudflare Worker Gateway (worker/src/index.js là điểm vào). wrangler deploy thẳng từ worker/src/index.js; build.py gom bản worker/hni23-gateway.js (không commit) cho unit test.
import { rtdbRequest } from "./02-google-auth-rtdb.js";

const MARK_WRITE_TRIES = 3;

/**
 * @param {WorkerEnv} env @param {string} accessToken @param {string} storeId @param {string} key @param {WorkerDeps} [deps]
 * @returns {Promise<"sent" | "none" | "unknown">} unknown: đọc Firebase lỗi, chưa biết đã gửi hay chưa
 */
export async function readSentMark(env, accessToken, storeId, key, deps) {
  try {
    const mark = await rtdbRequest(env, accessToken, `stores/${storeId}/notifySent/${key}`, null, deps);
    return mark && mark.ok ? "sent" : "none";
  } catch (e) {
    console.warn("đọc dấu đã gửi lỗi", key, e && e.message);
    return "unknown";
  }
}

/**
 * @param {WorkerEnv} env @param {string} accessToken @param {string} storeId @param {string} key @param {Record<string, unknown>} body @param {WorkerDeps} [deps]
 * @returns {Promise<boolean>} đã ghi được dấu
 */
export async function writeSentMark(env, accessToken, storeId, key, body, deps) {
  for (let i = 1; i <= MARK_WRITE_TRIES; i++) {
    try {
      await rtdbRequest(env, accessToken, `stores/${storeId}/notifySent/${key}`, { method: "PUT", body: { ok: true, by: "worker-cron", ...body } }, deps);
      return true;
    } catch (e) {
      console.warn("ghi dấu đã gửi lỗi", key, `lần ${i}`, e && e.message);
    }
  }
  return false;
}
