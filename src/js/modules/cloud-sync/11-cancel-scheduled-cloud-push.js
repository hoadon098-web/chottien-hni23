// V22.1: tách từ 11-push-dirty.js để các module không còn vòng phụ thuộc (bỏ cổng core/ports.js).
// Gồm: cancelScheduledCloudPush, takeCloudPushRetryFlag
import { cloudPushNeedsRetry, cloudSyncTimer, setCloudPushNeedsRetry, setCloudSyncTimer } from "../state/cloud-sync.js";

// biến trạng thái đồng bộ chỉ được GHI trong thư mục 07-cloud-sync; phần khác của app gọi các hàm dưới đây.
// Hủy lượt đẩy đang hẹn giờ (nếu có). Trả về true nếu vừa hủy 1 lượt đang chờ.
export function cancelScheduledCloudPush() {
  if (!cloudSyncTimer) return false;
  clearTimeout(cloudSyncTimer);
  setCloudSyncTimer(null);
  return true;
}
// Lấy cờ "cần đẩy lại" và xóa cờ (người gọi tự đẩy ngay).
export function takeCloudPushRetryFlag() {
  const v = !!cloudPushNeedsRetry;
  setCloudPushNeedsRetry(false);
  return v;
}
