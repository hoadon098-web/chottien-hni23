// Số phiên bản hiển thị của app. Là `const` trong script thường (không phải module) vì build.py, release_tools,
// pipeline, CI và tính năng tự cập nhật dò dòng khai báo này bằng biểu thức chính quy.
// Module đọc qua getAppVersion() (src/js/modules/core/01-core-dialogs-state.js).
const APP_VERSION = "V27.2";
// Gateway (worker/src/00-version.js) import file này và đọc số qua globalThis, nên không còn chỗ nào phải chép tay số phiên bản.
globalThis.HNI_APP_VERSION = APP_VERSION;
