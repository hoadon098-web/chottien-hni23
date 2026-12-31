// V30.0: nhớ bản chiếu vừa ghi để không ghi lại y hệt (tách từ 07-staff-projections.js). Phần gửi dùng để bỏ qua, phần nhận xóa đi khi máy khác vừa sửa.
import { CLOUD_PROJ_CACHE_TTL_MS } from "../pure/app-keys.js";
import { cloudProjWriteCache } from "../state/cloud-sync.js";

/**
 * @param {string} key
 */
export function cloudProjCacheGet(key) {
  const e = cloudProjWriteCache.get(key);
  if (!e) return null;
  if (Date.now() - e.at > CLOUD_PROJ_CACHE_TTL_MS) { cloudProjWriteCache.delete(key); return null; }
  return e;
}

/**
 * @param {string} [mk]
 * @param {string} [dk]
 */
export function clearCloudProjWriteCache(mk, dk) {
  if (!mk) { cloudProjWriteCache.clear(); return; }
  const pre = dk === undefined || dk === null ? `${mk}/` : null;
  for (const key of Array.from(cloudProjWriteCache.keys())) {
    if (pre ? key.startsWith(pre) : (key === `${mk}/pub/${dk}` || key === `${mk}/sh/${dk}` || key.startsWith(`${mk}/slot/`) && key.endsWith(`/${dk}`))) {
      cloudProjWriteCache.delete(key);
    }
  }
}
