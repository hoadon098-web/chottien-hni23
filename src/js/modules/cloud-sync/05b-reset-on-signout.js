// V24.3: phần đồng bộ phải tự dọn khi có người đăng xuất / đăng nhập lại. Nhóm session/ chỉ gọi các hàm này,
// không đổi thẳng biến trạng thái của đồng bộ.
import { cloudForceOverwriteKeys, cloudHydratedFlushPending, cloudHydratingStaffSlots, cloudRecentlyResetMetaBases, cloudSoftForceKeys, cloudStaffSlotPushBackKeys, setCloudActiveSlotHydratedOk, setCloudBootBranchesChecked, setCloudConnected, setCloudLastSharedSyncedMap, setCloudLastSlotCommittedTsMap, setCloudLastSlotSyncedMap, setCloudLastSyncedMap, setCloudNextRetryAt, setCloudPermissionBlocked, setCloudPushNeedsRetry, setCloudRemoteDayPublicCache, setCloudRemoteDaySharedCache, setCloudRemoteDaySlotProjCache, setCloudRemoteDayStaffCache, setCloudRetryBackoffMs, setCloudStaffSlotNeedsHydration } from "../state/cloud-sync.js";
import { loadPersistedCloudBaseMap } from "./03-conflict-backup.js";
import { clearCloudProjWriteCache } from "./07e-projection-write-cache.js";

// Bản chiếu công khai theo ngày thuộc phiên cũ — bỏ đi để tài khoản kế tiếp không thấy dữ liệu chiếu cũ.
export function dropCloudProjectionCaches() {
  setCloudRemoteDayPublicCache({}); setCloudRemoteDaySlotProjCache({});
  setCloudRemoteDayStaffCache({}); setCloudRemoteDaySharedCache({});
  setCloudLastSlotSyncedMap({}); setCloudLastSlotCommittedTsMap({}); setCloudLastSharedSyncedMap({});
}

// Trang web công khai: xóa sạch mọi thứ đồng bộ đang nhớ của người vừa đăng xuất.
export function clearCloudSyncMemory() {
  setCloudLastSyncedMap({});
  dropCloudProjectionCaches();
  clearCloudProjWriteCache();
  setCloudActiveSlotHydratedOk(false);
  setCloudStaffSlotNeedsHydration(false);
  cloudForceOverwriteKeys.clear();
  cloudSoftForceKeys.clear();
  cloudStaffSlotPushBackKeys.clear();
  cloudHydratingStaffSlots.clear();
  cloudHydratedFlushPending.clear();
  cloudRecentlyResetMetaBases.clear();
  setCloudPushNeedsRetry(false);
  setCloudPermissionBlocked(false);
  setCloudRetryBackoffMs(12000);
  setCloudNextRetryAt(0);
}

export function resetCloudConnectionFlags() {
  setCloudConnected(false);
  setCloudBootBranchesChecked(false);
  setCloudActiveSlotHydratedOk(false);
  setCloudStaffSlotNeedsHydration(false);
}

// Trước mỗi lần đăng nhập: các nhánh khởi động phải được kiểm tra lại từ đầu.
export function markCloudBootBranchesUnchecked() {
  setCloudBootBranchesChecked(false);
}

// Nạp mốc đồng bộ đã lưu trên máy; chưa có thì bắt đầu từ mốc trống.
export function loadCloudBaseMapOrEmpty() {
  if (!loadPersistedCloudBaseMap()) setCloudLastSyncedMap({});
}
