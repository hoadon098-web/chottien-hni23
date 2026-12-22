// Kho trạng thái của nhóm 03-undo-auth-admin/ (hoàn tác, đăng nhập, vai trò, xem thử / làm thay NV).
// Mỗi biến chỉ đổi được qua hàm set... đi kèm (module khác không gán được biến export).
// Module khác import để đọc; muốn đổi thì gọi hàm set... tương ứng (gán thẳng biến import là lỗi của ngôn ngữ).
import { LATE_SUBMIT_SENT_KEY } from "../pure/app-keys.js";
import { lsGet, swallow } from "../core/diag.js";

/** @type {HniUndoEntry[]} */
export let undoHistoryStack = [];
/**
 * @param {typeof undoHistoryStack} v
 */
export function setUndoHistoryStack(v) { return (undoHistoryStack = v); }

/** @type {HniUndoEntry[]} */
export let redoHistoryStack = [];
/**
 * @param {typeof redoHistoryStack} v
 */
export function setRedoHistoryStack(v) { return (redoHistoryStack = v); }

export let isUndoRedoApplying = false;
/**
 * @param {typeof isUndoRedoApplying} v
 */
export function setIsUndoRedoApplying(v) { return (isUndoRedoApplying = v); }

// Quyền thật do Firebase cấp theo UID tại nút stores/<Mã kho>/roles/<UID> = "manager" | "staff"
// (chỉ chủ dự án sửa được trên Firebase Console, Rules chặn mọi tài khoản tự ghi). Danh sách Email Quản lý cũ chỉ còn là dự phòng
// cho dự án chưa nâng cấp Rules V5.3 — và KHI ĐÓ một tài khoản lạ cũng không bao giờ được coi là Quản lý.
/** @type {string | null} */
export let cloudServerRole = null; // "region" (V7.5 Admin) | "manager" | "staff" | null (chưa được cấp quyền)
/**
 * @param {typeof cloudServerRole} v
 */
export function setCloudServerRole(v) { return (cloudServerRole = v); }

export let cloudServerRoleChecked = false;
/**
 * @param {typeof cloudServerRoleChecked} v
 */
export function setCloudServerRoleChecked(v) { return (cloudServerRoleChecked = v); }

/** @type {any} */
export let cloudStaffPinnedSlot = null; // null = chưa gắn, "*" = mọi cột (máy chung), 0..8 = gắn cố định 1 cột NV
/**
 * @param {typeof cloudStaffPinnedSlot} v
 */
export function setCloudStaffPinnedSlot(v) { return (cloudStaffPinnedSlot = v); }

export let cloudStaffPinnedSlotKnown = false; // đã đọc được staffSlots (phân biệt "chưa gắn cột" với "đọc lỗi mạng")
/**
 * @param {typeof cloudStaffPinnedSlotKnown} v
 */
export function setCloudStaffPinnedSlotKnown(v) { return (cloudStaffPinnedSlotKnown = v); }

export let cloudAccountLocked = false; // Admin tạm khóa (quyền dạng "off:...")
/**
 * @param {typeof cloudAccountLocked} v
 */
export function setCloudAccountLocked(v) { return (cloudAccountLocked = v); }

export let cloudRoleFetchFailed = false;
/**
 * @param {typeof cloudRoleFetchFailed} v
 */
export function setCloudRoleFetchFailed(v) { return (cloudRoleFetchFailed = v); }

/** @type {FbReference | null} */
export let acctWatchRoleRef = null;
/**
 * @param {typeof acctWatchRoleRef} v
 */
export function setAcctWatchRoleRef(v) { return (acctWatchRoleRef = v); }

/** @type {FbReference | null} */
export let acctWatchKickRef = null;
/**
 * @param {typeof acctWatchKickRef} v
 */
export function setAcctWatchKickRef(v) { return (acctWatchKickRef = v); }

export let acctLoginTimeMs = 0;
/**
 * @param {typeof acctLoginTimeMs} v
 */
export function setAcctLoginTimeMs(v) { return (acctLoginTimeMs = v); }

/** @type {string | null} */
export let acctWatchBaselineRole = null;
/**
 * @param {typeof acctWatchBaselineRole} v
 */
export function setAcctWatchBaselineRole(v) { return (acctWatchBaselineRole = v); }

export let acctWatchRoleFailed = false;
/**
 * @param {typeof acctWatchRoleFailed} v
 */
export function setAcctWatchRoleFailed(v) { return (acctWatchRoleFailed = v); }

export let regionIssueTempCodeBusy = false; // chống bấm đúp tạo 2 mã tạm / 2 user song song
/**
 * @param {typeof regionIssueTempCodeBusy} v
 */
export function setRegionIssueTempCodeBusy(v) { return (regionIssueTempCodeBusy = v); }

/** @type {number | null} */
export let devStatusTimer = null;
/**
 * @param {typeof devStatusTimer} v
 */
export function setDevStatusTimer(v) { return (devStatusTimer = v); }

/** @type {FbReference | null} */
export let devStatusRef = null;
/**
 * @param {typeof devStatusRef} v
 */
export function setDevStatusRef(v) { return (devStatusRef = v); }

export let devStatusLastSig = "";
/**
 * @param {typeof devStatusLastSig} v
 */
export function setDevStatusLastSig(v) { return (devStatusLastSig = v); }

export let devStatusLastAt = 0;
/**
 * @param {typeof devStatusLastAt} v
 */
export function setDevStatusLastAt(v) { return (devStatusLastAt = v); }

export let devSessionLoginAt = 0;
/**
 * @param {typeof devSessionLoginAt} v
 */
export function setDevSessionLoginAt(v) { return (devSessionLoginAt = v); }

/** @type {Function | null} */
export let devStatusTickFn = null;
/**
 * @param {typeof devStatusTickFn} v
 */
export function setDevStatusTickFn(v) { return (devStatusTickFn = v); }

/** @type {number | null} */
export let devPingDebounce = null;
/**
 * @param {typeof devPingDebounce} v
 */
export function setDevPingDebounce(v) { return (devPingDebounce = v); }

/** @type {FbReference | null} */
export let activeDevicesRef = null;
/**
 * @param {typeof activeDevicesRef} v
 */
export function setActiveDevicesRef(v) { return (activeDevicesRef = v); }

/** @type {Record<string, unknown>} */
export let activeDevicesMap = {};
/**
 * @param {typeof activeDevicesMap} v
 */
export function setActiveDevicesMap(v) { return (activeDevicesMap = v); }

/** @type {number | null} */
export let activeDevicesUiTimer = null;
/**
 * @param {typeof activeDevicesUiTimer} v
 */
export function setActiveDevicesUiTimer(v) { return (activeDevicesUiTimer = v); }

/** @type {Record<string, unknown>} */
export let activeRoleNamesCache = {};
/**
 * @param {typeof activeRoleNamesCache} v
 */
export function setActiveRoleNamesCache(v) { return (activeRoleNamesCache = v); }

export let lastActiveOnlineCountRendered = -1;
/**
 * @param {typeof lastActiveOnlineCountRendered} v
 */
export function setLastActiveOnlineCountRendered(v) { return (lastActiveOnlineCountRendered = v); }

// QL / Admin mở web -> xóa các dòng máy không hoạt động quá 7 ngày (Rules cho QL / Admin xóa)
export let deviceCleanupDone = false;
/**
 * @param {typeof deviceCleanupDone} v
 */
export function setDeviceCleanupDone(v) { return (deviceCleanupDone = v); }

/** @type {FbReference | null} */
export let lateSubRef = null;
/**
 * @param {typeof lateSubRef} v
 */
export function setLateSubRef(v) { return (lateSubRef = v); }

/** @type {Record<string, HniLateSubmit>} */
export let lateSubItems = {};
/**
 * @param {typeof lateSubItems} v
 */
export function setLateSubItems(v) { return (lateSubItems = v); }

export let lateSubmitBusy = false;
/**
 * @param {typeof lateSubmitBusy} v
 */
export function setLateSubmitBusy(v) { return (lateSubmitBusy = v); }

// danh sách chữ ký nội dung QL đã bấm "Đã xử lý" — lưu trên Cloud nên mọi máy QL / Admin cùng thấy.
/** @type {FbReference | null} */
export let lateSubDoneRef = null;
/**
 * @param {typeof lateSubDoneRef} v
 */
export function setLateSubDoneRef(v) { return (lateSubDoneRef = v); }

export let lateSubDoneKeys = new Set();
/**
 * @param {typeof lateSubDoneKeys} v
 */
export function setLateSubDoneKeys(v) { return (lateSubDoneKeys = v); }

export let lateSubDoneLoaded = false;
/**
 * @param {typeof lateSubDoneLoaded} v
 */
export function setLateSubDoneLoaded(v) { return (lateSubDoneLoaded = v); }

/** @type {HniAuditRow[]} */
export let auditLogCachedRows = [];
/**
 * @param {typeof auditLogCachedRows} v
 */
export function setAuditLogCachedRows(v) { return (auditLogCachedRows = v); }

export let cloudBackupDoneDay = "";
/**
 * @param {typeof cloudBackupDoneDay} v
 */
export function setCloudBackupDoneDay(v) { return (cloudBackupDoneDay = v); }

export let cloudBackupRunning = false;
/**
 * @param {typeof cloudBackupRunning} v
 */
export function setCloudBackupRunning(v) { return (cloudBackupRunning = v); }

/** @type {number | null} */
export let clientErrFlushTimer = null;
/**
 * @param {typeof clientErrFlushTimer} v
 */
export function setClientErrFlushTimer(v) { return (clientErrFlushTimer = v); }

export let regionCreateAccountBusy = false;
/**
 * @param {typeof regionCreateAccountBusy} v
 */
export function setRegionCreateAccountBusy(v) { return (regionCreateAccountBusy = v); }

export let retryRoleFetchInFlight = false;
/**
 * @param {typeof retryRoleFetchInFlight} v
 */
export function setRetryRoleFetchInFlight(v) { return (retryRoleFetchInFlight = v); }

export let regionGrantBusy = false;
/**
 * @param {typeof regionGrantBusy} v
 */
export function setRegionGrantBusy(v) { return (regionGrantBusy = v); }

export let managerPreviewStaffMode = false;
/**
 * @param {typeof managerPreviewStaffMode} v
 */
export function setManagerPreviewStaffMode(v) { return (managerPreviewStaffMode = v); }

/** @type {string | null} */
export let previewSavedRealDbJson = null;
/**
 * @param {typeof previewSavedRealDbJson} v
 */
export function setPreviewSavedRealDbJson(v) { return (previewSavedRealDbJson = v); }

/** @type {HniUndoEntry[] | null} */
export let previewSavedUndoStack = null;
/**
 * @param {typeof previewSavedUndoStack} v
 */
export function setPreviewSavedUndoStack(v) { return (previewSavedUndoStack = v); }

/** @type {HniUndoEntry[] | null} */
export let previewSavedRedoStack = null;
/**
 * @param {typeof previewSavedRedoStack} v
 */
export function setPreviewSavedRedoStack(v) { return (previewSavedRedoStack = v); }

/** @type {any} */
export let previewSavedNav = null;
/**
 * @param {typeof previewSavedNav} v
 */
export function setPreviewSavedNav(v) { return (previewSavedNav = v); }

export let previewDeferredCloudPull = false;
/**
 * @param {typeof previewDeferredCloudPull} v
 */
export function setPreviewDeferredCloudPull(v) { return (previewDeferredCloudPull = v); }

export let managerActAsStaffSlot = -1;
/**
 * @param {typeof managerActAsStaffSlot} v
 */
export function setManagerActAsStaffSlot(v) { return (managerActAsStaffSlot = v); }

// Dòng số liệu nạp từ báo cáo LUÔN KHÓA mặc định. QL bấm [Dòng BC] mới mở sửa —
// chỉ mở cho đúng ngày đang xem, trong phiên này (đổi ngày / tải lại trang là tự khóa lại).
export let reportUnlockTagMem = ""; // chỉ trong bộ nhớ – tải lại trang là tự khóa
/**
 * @param {typeof reportUnlockTagMem} v
 */
export function setReportUnlockTagMem(v) { return (reportUnlockTagMem = v); }

export let managerSessionUntil = 0;
/**
 * @param {typeof managerSessionUntil} v
 */
export function setManagerSessionUntil(v) { return (managerSessionUntil = v); }

/** @type {number | null} */
export let managerSessionTick = null;
/**
 * @param {typeof managerSessionTick} v
 */
export function setManagerSessionTick(v) { return (managerSessionTick = v); }

export let monthSettingsUnlocked = false;
/**
 * @param {typeof monthSettingsUnlocked} v
 */
export function setMonthSettingsUnlocked(v) { return (monthSettingsUnlocked = v); }

export let mgrTodoDay = 0;
/**
 * @param {typeof mgrTodoDay} v
 */
export function setMgrTodoDay(v) { return (mgrTodoDay = v); }

export let gwSecretsLoadedKey = "";
/**
 * @param {typeof gwSecretsLoadedKey} v
 */
export function setGwSecretsLoadedKey(v) { return (gwSecretsLoadedKey = v); }

/** @type {FbReference | null} */
export let gwNotifyQueueRef = null;
/**
 * @param {typeof gwNotifyQueueRef} v
 */
export function setGwNotifyQueueRef(v) { return (gwNotifyQueueRef = v); }

export let gwNotifyQueueStoreId = "";
/**
 * @param {typeof gwNotifyQueueStoreId} v
 */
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
/**
 * @param {typeof staffSelfEditCtx} v
 */
export function setStaffSelfEditCtx(v) { return (staffSelfEditCtx = v); }

// mốc giờ máy QL nhận số NV gửi lên (theo ô "tháng/ngày/cột") — để Ctrl+Z một thao tác cũ
// không trả cột NV về ảnh chụp cũ, làm mất số NV vừa gửi sau thao tác đó.
/** @type {Record<string, unknown>} */
export let undoStaffSlotArrivalAt = {};
/**
 * @param {typeof undoStaffSlotArrivalAt} v
 */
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
/**
 * @param {typeof lateSubmitSent} v
 */
export function setLateSubmitSent(v) { return (lateSubmitSent = v); }

export let gwProcessedQueueKeys = new Set();
/**
 * @param {typeof gwProcessedQueueKeys} v
 */
export function setGwProcessedQueueKeys(v) { return (gwProcessedQueueKeys = v); }

// Thông tin tài khoản (vai trò, tên) của bảng Tài khoản khu vực, theo uid (V18.4: thay window.__rrAccountMetaCache).
/** @type {Record<string, { uid: string, role: string, displayName: string, uname: string }>} */
export let rrAccountMetaCache = {};
/**
 * @param {unknown} v
 */
export function setRrAccountMetaCache(v) { return (rrAccountMetaCache = v && typeof v === "object" ? /** @type {typeof rrAccountMetaCache} */ (v) : {}); }

// Mật khẩu tạm/cũ vừa dùng để đăng nhập trong phiên hiện tại (CHỈ giữ trong RAM để xóa khóa p_ cũ khi bắt đổi MK).
export let sessionLoginPwForAlias = "";
/**
 * @param {string} v
 */
export function setSessionLoginPwForAlias(v) { return (sessionLoginPwForAlias = String(v || "")); }
