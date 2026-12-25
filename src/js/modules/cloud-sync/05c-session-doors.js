// V25.5: các hàm cửa để phần đăng nhập (session/) báo trạng thái cho đồng bộ mà không đổi thẳng biến của đồng bộ.
import { fbAuthUnsubscribe, setCloudBootBranchesChecked, setCloudConnected, setCloudServerTimeOffsetMs, setCloudSetupManualHide, setCloudSetupUnlocked, setCloudStaffSlotNeedsHydration, setFbAuthUnsubscribe } from "../state/cloud-sync.js";
import { swallow } from "../core/diag.js";

/** Số liệu Cloud lúc mở app đã đọc được. */
export function noteCloudBootLoaded() {
  setCloudBootBranchesChecked(true);
  setCloudStaffSlotNeedsHydration(false);
}

/** Lúc mở app không đọc được số liệu Cloud. @param {boolean} denied true = bị Rules từ chối; false = lỗi mạng, cần tải lại cột của NV */
export function noteCloudBootFailed(denied) {
  setCloudBootBranchesChecked(denied);
  if (!denied) setCloudStaffSlotNeedsHydration(true);
}

/** @param {unknown} ms */
export function noteServerTimeOffset(ms) { setCloudServerTimeOffsetMs(Number(ms) || 0); }

export function noteCloudDisconnected() { setCloudConnected(false); }

export function relockCloudSetup() { setCloudSetupUnlocked(false); }

/** Người dùng tự bấm ẩn phần cấu hình Firebase. */
export function hideCloudSetupByUser() {
  setCloudSetupUnlocked(false);
  setCloudSetupManualHide(true);
}

/** Thay bộ nghe trạng thái đăng nhập của Firebase; bộ cũ được gỡ trước. @param {() => (() => void)} attach */
export function replaceAuthListener(attach) {
  if (fbAuthUnsubscribe) {
    try { fbAuthUnsubscribe(); } catch (e) { swallow(e, "14-push-manager-day-boot:396"); }
    setFbAuthUnsubscribe(null);
  }
  setFbAuthUnsubscribe(attach());
}
