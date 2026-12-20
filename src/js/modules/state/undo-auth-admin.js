// Kho trạng thái của nhóm 03-undo-auth-admin/ (hoàn tác, đăng nhập, vai trò, xem thử / làm thay NV).
// Mỗi biến chỉ đổi được qua hàm set... đi kèm (module khác không gán được biến export).
// Module khác import để đọc; muốn đổi thì gọi hàm set... tương ứng (gán thẳng biến import là lỗi của ngôn ngữ).
import { LATE_SUBMIT_SENT_KEY } from "../pure/app-keys.js";
import { lsGet, swallow } from "../core/diag.js";

export let undoHistoryStack = [];
export function setUndoHistoryStack(v) { return (undoHistoryStack = v); }

export let redoHistoryStack = [];
export function setRedoHistoryStack(v) { return (redoHistoryStack = v); }

export let isUndoRedoApplying = false;
export function setIsUndoRedoApplying(v) { return (isUndoRedoApplying = v); }

// Quyền thật do Firebase cấp theo UID tại nút stores/<Mã kho>/roles/<UID> = "manager" | "staff"
// (chỉ chủ dự án sửa được trên Firebase Console, Rules chặn mọi tài khoản tự ghi). Danh sách Email Quản lý cũ chỉ còn là dự phòng
// cho dự án chưa nâng cấp Rules V5.3 — và KHI ĐÓ một tài khoản lạ cũng không bao giờ được coi là Quản lý.
export let cloudServerRole = null; // "region" (V7.5 Admin) | "manager" | "staff" | null (chưa được cấp quyền)
export function setCloudServerRole(v) { return (cloudServerRole = v); }

export let cloudServerRoleChecked = false;
export function setCloudServerRoleChecked(v) { return (cloudServerRoleChecked = v); }

export let cloudStaffPinnedSlot = null; // null = chưa gắn, "*" = mọi cột (máy chung), 0..8 = gắn cố định 1 cột NV
export function setCloudStaffPinnedSlot(v) { return (cloudStaffPinnedSlot = v); }

export let cloudStaffPinnedSlotKnown = false; // đã đọc được staffSlots (phân biệt "chưa gắn cột" với "đọc lỗi mạng")
export function setCloudStaffPinnedSlotKnown(v) { return (cloudStaffPinnedSlotKnown = v); }

export let cloudAccountLocked = false; // Admin tạm khóa (quyền dạng "off:...")
export function setCloudAccountLocked(v) { return (cloudAccountLocked = v); }

export let cloudRoleFetchFailed = false;
export function setCloudRoleFetchFailed(v) { return (cloudRoleFetchFailed = v); }

export let acctWatchRoleRef = null;
export function setAcctWatchRoleRef(v) { return (acctWatchRoleRef = v); }

export let acctWatchKickRef = null;
export function setAcctWatchKickRef(v) { return (acctWatchKickRef = v); }

export let acctLoginTimeMs = 0;
export function setAcctLoginTimeMs(v) { return (acctLoginTimeMs = v); }

export let acctWatchBaselineRole = null;
export function setAcctWatchBaselineRole(v) { return (acctWatchBaselineRole = v); }

export let acctWatchRoleFailed = false;
export function setAcctWatchRoleFailed(v) { return (acctWatchRoleFailed = v); }

export let regionIssueTempCodeBusy = false; // chống bấm đúp tạo 2 mã tạm / 2 user song song
export function setRegionIssueTempCodeBusy(v) { return (regionIssueTempCodeBusy = v); }

export let devStatusTimer = null;
export function setDevStatusTimer(v) { return (devStatusTimer = v); }

export let devStatusRef = null;
export function setDevStatusRef(v) { return (devStatusRef = v); }

export let devStatusLastSig = "";
export function setDevStatusLastSig(v) { return (devStatusLastSig = v); }

export let devStatusLastAt = 0;
export function setDevStatusLastAt(v) { return (devStatusLastAt = v); }

export let devSessionLoginAt = 0;
export function setDevSessionLoginAt(v) { return (devSessionLoginAt = v); }

export let devStatusTickFn = null;
export function setDevStatusTickFn(v) { return (devStatusTickFn = v); }

export let devPingDebounce = null;
export function setDevPingDebounce(v) { return (devPingDebounce = v); }

export let activeDevicesRef = null;
export function setActiveDevicesRef(v) { return (activeDevicesRef = v); }

export let activeDevicesMap = {};
export function setActiveDevicesMap(v) { return (activeDevicesMap = v); }

export let activeDevicesUiTimer = null;
export function setActiveDevicesUiTimer(v) { return (activeDevicesUiTimer = v); }

export let activeRoleNamesCache = {};
export function setActiveRoleNamesCache(v) { return (activeRoleNamesCache = v); }

export let lastActiveOnlineCountRendered = -1;
export function setLastActiveOnlineCountRendered(v) { return (lastActiveOnlineCountRendered = v); }

// QL / Admin mở web -> xóa các dòng máy không hoạt động quá 7 ngày (Rules cho QL / Admin xóa)
export let deviceCleanupDone = false;
export function setDeviceCleanupDone(v) { return (deviceCleanupDone = v); }

export let lateSubRef = null;
export function setLateSubRef(v) { return (lateSubRef = v); }

export let lateSubItems = {};
export function setLateSubItems(v) { return (lateSubItems = v); }

export let lateSubmitBusy = false;
export function setLateSubmitBusy(v) { return (lateSubmitBusy = v); }

// danh sách chữ ký nội dung QL đã bấm "Đã xử lý" — lưu trên Cloud nên mọi máy QL / Admin cùng thấy.
export let lateSubDoneRef = null;
export function setLateSubDoneRef(v) { return (lateSubDoneRef = v); }

export let lateSubDoneKeys = new Set();
export function setLateSubDoneKeys(v) { return (lateSubDoneKeys = v); }

export let lateSubDoneLoaded = false;
export function setLateSubDoneLoaded(v) { return (lateSubDoneLoaded = v); }

export let auditLogCachedRows = [];
export function setAuditLogCachedRows(v) { return (auditLogCachedRows = v); }

export let cloudBackupDoneDay = "";
export function setCloudBackupDoneDay(v) { return (cloudBackupDoneDay = v); }

export let cloudBackupRunning = false;
export function setCloudBackupRunning(v) { return (cloudBackupRunning = v); }

export let clientErrFlushTimer = null;
export function setClientErrFlushTimer(v) { return (clientErrFlushTimer = v); }

export let regionCreateAccountBusy = false;
export function setRegionCreateAccountBusy(v) { return (regionCreateAccountBusy = v); }

export let retryRoleFetchInFlight = false;
export function setRetryRoleFetchInFlight(v) { return (retryRoleFetchInFlight = v); }

export let regionGrantBusy = false;
export function setRegionGrantBusy(v) { return (regionGrantBusy = v); }

export let managerPreviewStaffMode = false;
export function setManagerPreviewStaffMode(v) { return (managerPreviewStaffMode = v); }

export let previewSavedRealDbJson = null;
export function setPreviewSavedRealDbJson(v) { return (previewSavedRealDbJson = v); }

export let previewSavedUndoStack = null;
export function setPreviewSavedUndoStack(v) { return (previewSavedUndoStack = v); }

export let previewSavedRedoStack = null;
export function setPreviewSavedRedoStack(v) { return (previewSavedRedoStack = v); }

export let previewSavedNav = null;
export function setPreviewSavedNav(v) { return (previewSavedNav = v); }

export let previewDeferredCloudPull = false;
export function setPreviewDeferredCloudPull(v) { return (previewDeferredCloudPull = v); }

export let managerActAsStaffSlot = -1;
export function setManagerActAsStaffSlot(v) { return (managerActAsStaffSlot = v); }

// Dòng số liệu nạp từ báo cáo LUÔN KHÓA mặc định. QL bấm [Dòng BC] mới mở sửa —
// chỉ mở cho đúng ngày đang xem, trong phiên này (đổi ngày / tải lại trang là tự khóa lại).
export let reportUnlockTagMem = ""; // chỉ trong bộ nhớ – tải lại trang là tự khóa
export function setReportUnlockTagMem(v) { return (reportUnlockTagMem = v); }

export let managerSessionUntil = 0;
export function setManagerSessionUntil(v) { return (managerSessionUntil = v); }

export let managerSessionTick = null;
export function setManagerSessionTick(v) { return (managerSessionTick = v); }

export let monthSettingsUnlocked = false;
export function setMonthSettingsUnlocked(v) { return (monthSettingsUnlocked = v); }

export let mgrTodoDay = 0;
export function setMgrTodoDay(v) { return (mgrTodoDay = v); }

export let gwSecretsLoadedKey = "";
export function setGwSecretsLoadedKey(v) { return (gwSecretsLoadedKey = v); }

export let gwNotifyQueueRef = null;
export function setGwNotifyQueueRef(v) { return (gwNotifyQueueRef = v); }

export let gwNotifyQueueStoreId = "";
export function setGwNotifyQueueStoreId(v) { return (gwNotifyQueueStoreId = v); }

// Phiên NV tự nhập (mã ERP, lần thao tác cuối, khóa tạm khi nhập sai) — đối tượng dùng chung, sửa thuộc tính trực tiếp.
export let staffSelfEditCtx = {
  erpCode: "",
  lastActivity: 0,
  endNote: "",
  mandatoryOpen: false,
  fails: 0,
  lockUntil: 0
};
export function setStaffSelfEditCtx(v) { return (staffSelfEditCtx = v); }

// mốc giờ máy QL nhận số NV gửi lên (theo ô "tháng/ngày/cột") — để Ctrl+Z một thao tác cũ
// không trả cột NV về ảnh chụp cũ, làm mất số NV vừa gửi sau thao tác đó.
export let undoStaffSlotArrivalAt = {};
export function setUndoStaffSlotArrivalAt(v) { return (undoStaffSlotArrivalAt = v); }

export let lateSubmitSent = (() => {
  try {
    const arr = JSON.parse(lsGet(LATE_SUBMIT_SENT_KEY) || "[]");
    if (Array.isArray(arr)) {
      return new Set(arr.filter(x => typeof x === "string" && x).slice(-120));
    }
  } catch (e) { swallow(e, "undo-auth-admin:203"); }
  return new Set();
})();
export function setLateSubmitSent(v) { return (lateSubmitSent = v); }

export let gwProcessedQueueKeys = new Set();
export function setGwProcessedQueueKeys(v) { return (gwProcessedQueueKeys = v); }

// Thông tin tài khoản (vai trò, tên) của bảng Tài khoản khu vực, theo uid (V18.4: thay window.__rrAccountMetaCache).
export let rrAccountMetaCache = {};
export function setRrAccountMetaCache(v) { return (rrAccountMetaCache = v && typeof v === "object" ? v : {}); }

// Mật khẩu tạm/cũ vừa dùng để đăng nhập trong phiên hiện tại (CHỈ giữ trong RAM để xóa khóa p_ cũ khi bắt đổi MK).
export let sessionLoginPwForAlias = "";
export function setSessionLoginPwForAlias(v) { return (sessionLoginPwForAlias = String(v || "")); }
