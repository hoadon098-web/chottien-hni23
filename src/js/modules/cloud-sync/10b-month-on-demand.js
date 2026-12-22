// V22.5: mở app chỉ tải tháng hiện tại. Tháng khác tải từ Cloud khi người dùng mở xem (hoặc khi cần số cuối tháng trước).
import { getCloudStoreId, getSavedCloudConfig } from "../core/cloud-config.js";
import { swallow } from "../core/diag.js";
import { emitSignal, onSignal } from "../core/signals.js";
import { showQuickToast } from "../core/ui-toast.js";
import { hasMeaningfulData } from "../print-export-storage/07-folder-sync-portable.js";
import { isValidMonthKey } from "../pure/data-sanitize.js";
import { cloudAuthAttemptSeq, cloudLoadedMonths, cloudMergeHolds, cloudPushInFlight, cloudPushPromise, cloudUser, fbDb } from "../state/cloud-sync.js";
import { cloudPendingDirtyKeys, db } from "../state/core.js";
import { managerPreviewStaffMode, setPreviewDeferredCloudPull } from "../state/undo-auth-admin.js";
import { applyCloudBranchesToLocal } from "./10-pull-auth-p2.js";
import { readCloudMonths } from "./10-pull-auth.js";

/** Tháng đang tải dở -> lời hứa kết quả (bấm qua lại nhiều lần chỉ tải 1 lần). @type {Map<string, Promise<boolean>>} */
const monthLoads = new Map();

/**
 * @param {string} mk
 */
async function loadCloudMonth(mk) {
  const seq = cloudAuthAttemptSeq;
  // Không đọc xen giữa lượt đẩy: bản đọc được có thể cũ hơn số vừa đẩy xong.
  const hold = {};
  cloudMergeHolds.add(hold);
  try {
    if (cloudPushInFlight && cloudPushPromise) await cloudPushPromise;
    const branches = await readCloudMonths(getCloudStoreId(getSavedCloudConfig()), [mk], false);
    if (seq !== cloudAuthAttemptSeq || !fbDb || !cloudUser || branches.monthsDenied) return false;
    if (managerPreviewStaffMode) { setPreviewDeferredCloudPull(true); return false; }
    applyCloudBranchesToLocal(branches, { background: true });
    return true;
  } finally {
    cloudMergeHolds.delete(hold);
    if (seq === cloudAuthAttemptSeq && cloudPendingDirtyKeys.size > 0) emitSignal("cloudPushSoon");
  }
}

/**
 * Tải đủ số liệu 1 tháng từ Cloud nếu phiên này chưa tải. Trả về true khi máy đã có bản Cloud của tháng đó.
 * @param {string} mk
 * @param {{ force?: boolean }} [opts] force: tải lại dù đã tải (lấy số mới nhất trước khi tính tiền)
 * @returns {Promise<boolean>}
 */
export async function ensureCloudMonthLoaded(mk, opts) {
  if (!isValidMonthKey(mk) || !fbDb || !cloudUser || managerPreviewStaffMode) return false;
  if (cloudLoadedMonths.has(mk) && !(opts && opts.force)) return true;
  const running = monthLoads.get(mk);
  if (running) return running;
  if (!cloudMergeHolds.size && !hasMeaningfulData({ [mk]: db[mk] })) showQuickToast(`⬇️ Đang tải Tháng ${mk.slice(5)}/${mk.slice(0, 4)} từ Cloud...`);
  const p = loadCloudMonth(mk).catch(e => { swallow(e, "10b-month-on-demand:load"); return false; }).finally(() => { monthLoads.delete(mk); });
  monthLoads.set(mk, p);
  return p;
}

onSignal("cloudMonthNeeded", ensureCloudMonthLoaded);
