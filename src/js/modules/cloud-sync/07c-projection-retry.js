// V23.4: gửi lại bản chiếu cho Nhân viên khi lượt gửi trước bị lỗi (trước đây lỗi bị bỏ qua, máy Nhân viên thấy số cũ tới lần sửa kế tiếp).
import { getCloudStoreId, getSavedCloudConfig } from "../core/cloud-config.js";
import { swallow } from "../core/diag.js";
import { isRealStaffAccount } from "../core/session-role.js";
import { onSignal } from "../core/signals.js";
import { showQuickToast } from "../core/ui-toast.js";
import { isValidDayKey, isValidMonthKey } from "../pure/data-sanitize.js";
import { cloudUser, fbDb } from "../state/cloud-sync.js";
import { managerPreviewStaffMode } from "../state/undo-auth-admin.js";
import { syncStaffProjectionsForMonthDays } from "./07-staff-projections.js";
import { dropProjectionPending, pendingProjectionKeys } from "./07b-projection-queue.js";

const RETRY_DELAYS_MS = [5000, 20000, 60000, 300000];
const WARN_AFTER_FAILS = 2;
/** @type {{ timer: ReturnType<typeof setTimeout> | null, fails: number, running: boolean }} */
const retry = { timer: null, fails: 0, running: false };

function canPushProjections() {
  return Boolean(fbDb && cloudUser) && !isRealStaffAccount() && !managerPreviewStaffMode;
}

/** @param {string} path @returns {Promise<CloudPayloadNode & { byManager?: boolean } | null>} */
async function readNode(path) {
  if (!fbDb) throw new Error("Đã đăng xuất");
  return (await fbDb.ref(path).once("value")).val();
}

/** @param {string} path nội dung bản chính trên Cloud, null = không còn */
async function readMainPayload(path) {
  const node = await readNode(path);
  return node && typeof node.payload === "string" ? JSON.parse(node.payload) : null;
}

/** @param {string} storeId @param {string} mk @param {string[]} parts "meta" hoặc số ngày */
async function resendMonth(storeId, mk, parts) {
  const base = `stores/${storeId}/months/${mk}`;
  const dks = parts.filter(isValidDayKey);
  // Luôn dựng từ bản chính đang có trên Cloud: số trên máy này có thể đã cũ hoặc chưa gửi.
  const [meta, ...days] = await Promise.all([
    parts.includes("meta") ? readMainPayload(`${base}/meta`) : null,
    ...dks.map(dk => readMainPayload(`${base}/days/${dk}`))
  ]);
  const shared = await Promise.all(dks.map(dk => readNode(`${base}/dayShared/${dk}`)));
  const keepShared = dks.filter((_dk, i) => shared[i] && !shared[i].byManager);
  /** @type {Record<string, unknown>} */
  const dayMap = {};
  /** @type {string[]} */
  const deleted = [];
  dks.forEach((dk, i) => { if (days[i]) dayMap[dk] = days[i]; else deleted.push(dk); });
  dropProjectionPending(storeId, parts.map(p => `${mk}/${p}`));
  await syncStaffProjectionsForMonthDays(storeId, mk, meta, dayMap, deleted, "", keepShared);
}

/**
 * Gửi lại mọi bản chiếu còn trong hàng chờ. Trả về true khi hàng chờ đã hết.
 * @param {string} storeId
 */
export async function flushProjectionRetries(storeId) {
  if (!canPushProjections() || retry.running) return false;
  const keys = pendingProjectionKeys(storeId);
  if (!keys.length) return true;
  retry.running = true;
  try {
    /** @type {Record<string, string[]>} */
    const byMonth = {};
    keys.forEach(k => {
      const [mk, part] = k.split("/");
      if (isValidMonthKey(mk) && part) (byMonth[mk] = byMonth[mk] || []).push(part);
      else dropProjectionPending(storeId, [k]);
    });
    for (const mk of Object.keys(byMonth)) await resendMonth(storeId, mk, byMonth[mk]);
  } catch (e) {
    swallow(e, "07c-projection-retry:flush");
  } finally {
    retry.running = false;
  }
  const left = pendingProjectionKeys(storeId);
  if (!left.length) {
    if (retry.fails >= WARN_AFTER_FAILS) showQuickToast("✅ Máy nhân viên đã nhận được số mới.");
    retry.fails = 0;
    return true;
  }
  retry.fails++;
  if (retry.fails === WARN_AFTER_FAILS) {
    const days = left.map(k => k.split("/")).filter(p => p[1] !== "meta").map(([mk, dk]) => `${dk}/${mk.slice(5)}`);
    showQuickToast(`⚠️ Máy nhân viên chưa nhận được số mới${days.length ? ` ngày ${days.slice(0, 5).join(", ")}` : ""}. App đang tự gửi lại.`);
  }
  scheduleProjectionRetry();
  return false;
}

export function scheduleProjectionRetry() {
  if (retry.timer || retry.running) return;
  retry.timer = setTimeout(() => {
    retry.timer = null;
    flushProjectionRetries(getCloudStoreId(getSavedCloudConfig())).catch(e => swallow(e, "07c-projection-retry:timer"));
  }, RETRY_DELAYS_MS[Math.min(retry.fails, RETRY_DELAYS_MS.length - 1)]);
}

onSignal("staffProjRetry", scheduleProjectionRetry);
