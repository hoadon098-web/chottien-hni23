// TÍN HIỆU GIỮA CÁC TẦNG (V22.1) — module lá, không import gì.
// Tầng dưới (dữ liệu, đồng bộ Cloud, phiên đăng nhập...) không gọi thẳng hàm của tầng trên (vẽ giao diện, đẩy Cloud)
// mà phát tín hiệu; tầng trên tự đăng ký nghe ngay trong module của mình (onSignal ở cuối file).
// Thay cho cổng gọi ngược core/ports.js (V21.5, 121 cổng): giờ chỉ còn 22 tín hiệu (V22.5 thêm cloudMonthNeeded, V23.4 thêm staffProjRetry, V24.3 thêm beforeSaveDb, cloudBaseRestored, V24.4 thêm undoPoint, cloudListen, dayClosed, staffClosed, V25.5 thêm staffAccountSeen, V27.0 thêm dayLockQueued, V27.3 thêm saveLocalCopy, monthsRestored) dưới đây.
// Luật J (tools/lint/architecture.mjs) cấm mọi vòng import và cấm thêm tên tín hiệu ngoài danh sách này.

/**
 * @typedef {"render" | "renderTabs" | "cloudStatus" | "cloudPushNow" | "cloudPushSoon" | "localChanged" | "staffDirty" | "cloudVersion" | "cloudReconnected" | "storageFull" | "cloudMonthNeeded" | "staffProjRetry" | "beforeSaveDb" | "cloudBaseRestored" | "undoPoint" | "cloudListen" | "dayClosed" | "dayLockQueued" | "staffClosed" | "staffAccountSeen" | "saveLocalCopy" | "monthsRestored"} SignalName
 * render        — dữ liệu đổi, cần vẽ lại màn hình chính (renderApp)
 * renderTabs    — cần vẽ lại thanh ngày / tab (renderTabs)
 * cloudStatus   — trạng thái Cloud / phiên đổi, cần vẽ lại chip Cloud (updateCloudStatusUI)
 * cloudPushNow  — cần đẩy ngay các thay đổi chưa gửi lên Cloud (pushDirtyChangesToCloud)
 * cloudPushSoon — hẹn đẩy thay đổi lên Cloud sau ít giây (scheduleCloudDirtySync)
 * localChanged  — dữ liệu trên máy vừa đổi, cần ghi dấu & đồng bộ (markLocalUpdatedAndSync)
 * staffDirty    — NV vừa sửa ô, cần ghi danh sách ô chờ gửi (recordStaffPendingFromDirty)
 * cloudVersion  — Cloud báo có bản app mới, cần hiện dải báo (renderCloudVersionBanner)
 * cloudReconnected — vừa nối lại Cloud sau khi mất mạng, cần thử lấy lại vai trò tài khoản (retryCloudRoleFetchIfNeeded)
 * cloudMonthNeeded — cần số liệu của 1 tháng chưa tải trong phiên này, tải từ Cloud về (ensureCloudMonthLoaded)
 * staffProjRetry — gửi bản chiếu cho Nhân viên bị lỗi, cần hẹn gửi lại (scheduleProjectionRetry)
 * beforeSaveDb  — sắp lưu dữ liệu xuống máy, đồng bộ cần chốt mốc Cloud của phần vừa sửa (materializeCloudBaseForDirty)
 * cloudBaseRestored — vừa đọc được mốc Cloud đã lưu trong IndexedDB, đồng bộ cần nạp lại (applyParsedCloudBaseMap)
 * undoPoint     — sắp đổi số liệu, cần chụp lại để hoàn tác được (pushUndoState)
 * cloudListen   — đổi tháng / tài khoản, cần nghe lại dữ liệu Cloud (attachCloudRealtimeListeners)
 * dayClosed     — Quản lý vừa khóa sổ / nhận tiền xong 1 ngày, cần gửi báo cáo cuối ngày (maybeTriggerAutoEodOnLock)
 * dayLockQueued — Quản lý bấm khóa khi còn số chưa gửi, cần canh lúc Cloud nhận đủ để khóa thật (runPendingDayLocks)
 * staffClosed   — Nhân viên vừa xác nhận chốt, cần gửi tin báo (maybeTriggerStaffCloseNotification)
 * staffAccountSeen — đồng bộ thấy tài khoản là Nhân viên, phần đăng nhập cần khóa quyền Quản lý / hỏi mã NV (đối số: app đã vẽ chưa)
 * saveLocalCopy — sắp đăng xuất khi còn số chưa gửi, cần tải dữ liệu trên máy về thành file (đối số: tên file; trả về true khi đã tải)
 * monthsRestored — vừa khôi phục các tháng từ file, cần kiểm lại báo cáo các ngày cũ trên Google Drive (đối số: danh sách tháng)
 * storageFull   — bộ nhớ trình duyệt đầy khi ghi khóa `key`, Cloud cần dọn / chuyển bản mốc (persistCloudBaseMap)
 */

/** @type {Map<SignalName, Function[]>} */
const listeners = new Map();

/**
 * Đăng ký hàm nghe tín hiệu (gọi 1 lần lúc nạp module tầng trên).
 * @param {SignalName} name
 * @param {Function} fn
 */
export function onSignal(name, fn) {
  const arr = listeners.get(name);
  if (arr) arr.push(fn);
  else listeners.set(name, [fn]);
}

/**
 * Phát tín hiệu: gọi lần lượt, đồng bộ, mọi hàm đang nghe; trả về kết quả của hàm nghe đầu tiên
 * (để nơi phát có thể chờ, ví dụ `await emitSignal("cloudPushNow", true)`).
 * @param {SignalName} name
 * @param {...unknown} args
 * @returns {any}
 */
export function emitSignal(name, ...args) {
  const arr = listeners.get(name);
  if (!arr || !arr.length) return undefined;
  let first;
  for (let i = 0; i < arr.length; i++) {
    const r = arr[i](...args);
    if (i === 0) first = r;
  }
  return first;
}

/** Tín hiệu đã có hàm nghe chưa (thay cho kiểu kiểm tra `typeof renderApp === "function"` cũ). @param {SignalName} name */
export function hasSignalListener(name) {
  const arr = listeners.get(name);
  return Boolean(arr && arr.length);
}
