import { getAppVersion } from "../core/01-core-dialogs-state.js";

// build.py thay chuỗi giữ chỗ (kể cả dấu nháy) bằng nội dung sw.template.js dạng chuỗi JSON.
const HNI_SW_TEMPLATE = "@@SW_TEMPLATE_JSON@@";

// Service Worker: mẫu đọc từ sw.template.js, build.py chèn vào hằng HNI_SW_TEMPLATE (DRY — không lặp lại 2 nơi).
export function buildWebServiceWorkerJs() {
  return String(HNI_SW_TEMPLATE || "").replace(/@@APP_VERSION@@/g, getAppVersion()).replace(/@@EXTRAS_VERSION@@/g, "1");
}
