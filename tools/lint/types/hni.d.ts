// Kiểu của window.HNI lấy thẳng từ modules/app-api.js: công cụ tờ rơi (src/toroi/host.js) gọi sai tên / sai tham số
// là bước kiểm tra kiểu báo lỗi. (File riêng để tầng kiểm tra chặt của module thuần không kéo theo cả app.)
declare var HNI: typeof import("../../../src/js/modules/app-api.js").HNI;
