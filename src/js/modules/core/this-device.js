// V24.4: mã của máy này và máy có dùng chung nhiều người không.
import { lsGet, lsSetStrict } from "./diag.js";
import { CLOUD_CLIENT_ID, CLOUD_SHARED_MACHINE_KEY } from "../pure/app-keys.js";

// mã MÁY cố định theo trình duyệt (chỉ dùng cho danh sách máy) — trước đây mỗi lần tải lại trang sinh 1 dòng máy mới, không bao giờ xóa.
// CLOUD_CLIENT_ID vẫn đổi mỗi lần mở (dùng để bỏ qua bản ghi do chính tab này gửi) — KHÔNG dùng chung.
export const HNI_DEVICE_ID = (() => {
  const K = "hni23_device_id_v1";
  try {
    const old = lsGet(K);
    if (old && /^cli_[a-z0-9_]{4,40}$/.test(old)) return old;
    const id = "cli_d" + Date.now().toString(36) + "_" + Math.random().toString(36).slice(2, 8);
    lsSetStrict(K, id);
    return id;
  } catch { return CLOUD_CLIENT_ID; }
})();

export function isCloudSharedMachinePref() {
  try { return lsGet(CLOUD_SHARED_MACHINE_KEY) === "1"; } catch { return false; }
}
