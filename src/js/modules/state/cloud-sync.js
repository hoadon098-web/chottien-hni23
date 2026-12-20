// Kho trạng thái của nhóm 07-cloud-sync/ (đồng bộ Firebase).
// Mỗi biến chỉ đổi được qua hàm set... đi kèm (module khác không gán được biến export).
// Module khác import để đọc; muốn đổi thì gọi hàm set... tương ứng (gán thẳng biến import là lỗi của ngôn ngữ).

/** @type {any} */
export let fbApp = null;
/**
 * @param {any} v
 */
export function setFbApp(v) { return (fbApp = v); }

/** @type {any} */
export let fbAuth = null;
/**
 * @param {any} v
 */
export function setFbAuth(v) { return (fbAuth = v); }

/** @type {any} */
export let fbDb = null;
/**
 * @param {any} v
 */
export function setFbDb(v) { return (fbDb = v); }

/** @type {any} */
export let fbSdkPromise = null;
/**
 * @param {Promise<void> | null} v
 */
export function setFbSdkPromise(v) { return (fbSdkPromise = v); }

/** @type {any} */
export let cloudUser = null;
/**
 * @param {any} v
 */
export function setCloudUser(v) { return (cloudUser = v); }

export let cloudConnected = false;
/**
 * @param {boolean} v
 */
export function setCloudConnected(v) { return (cloudConnected = v); }

/** @type {any} */
export let cloudMonthMetaRef = null;
/**
 * @param {any} v
 */
export function setCloudMonthMetaRef(v) { return (cloudMonthMetaRef = v); }

/** @type {any} */
export let cloudMonthDaysRef = null;
/**
 * @param {any} v
 */
export function setCloudMonthDaysRef(v) { return (cloudMonthDaysRef = v); }

/** @type {any} */
export let cloudMonthDayStaffRef = null;
/**
 * @param {any} v
 */
export function setCloudMonthDayStaffRef(v) { return (cloudMonthDayStaffRef = v); }

/** @type {any} */
export let cloudMonthDaySharedRef = null;
/**
 * @param {any} v
 */
export function setCloudMonthDaySharedRef(v) { return (cloudMonthDaySharedRef = v); }

/** @type {any} */
export let cloudMonthDaySlotRef = null;
/**
 * @param {any} v
 */
export function setCloudMonthDaySlotRef(v) { return (cloudMonthDaySlotRef = v); }

/** @type {any[]} */
export let cloudStaffExtraRefs = [];
/**
 * @param {any[]} v
 */
export function setCloudStaffExtraRefs(v) { return (cloudStaffExtraRefs = v); }

export let cloudActiveListenStaffSlot = -1;
/**
 * @param {number} v
 */
export function setCloudActiveListenStaffSlot(v) { return (cloudActiveListenStaffSlot = v); }

export let cloudActiveSlotHydratedOk = false;
/**
 * @param {boolean} v
 */
export function setCloudActiveSlotHydratedOk(v) { return (cloudActiveSlotHydratedOk = v); }

export let cloudStaffSlotNeedsHydration = false;
/**
 * @param {boolean} v
 */
export function setCloudStaffSlotNeedsHydration(v) { return (cloudStaffSlotNeedsHydration = v); }

/** @type {Record<string, any>} */
export let cloudRemoteDayStaffCache = {};
/**
 * @param {any} v
 */
export function setCloudRemoteDayStaffCache(v) { return (cloudRemoteDayStaffCache = v); }

/** @type {Record<string, any>} */
export let cloudRemoteDaySharedCache = {};
/**
 * @param {any} v
 */
export function setCloudRemoteDaySharedCache(v) { return (cloudRemoteDaySharedCache = v); }

/** @type {Record<string, any>} */
export let cloudRemoteDayPublicCache = {};
/**
 * @param {any} v
 */
export function setCloudRemoteDayPublicCache(v) { return (cloudRemoteDayPublicCache = v); }

/** @type {Record<string, any>} */
export let cloudRemoteDaySlotProjCache = {};
/**
 * @param {any} v
 */
export function setCloudRemoteDaySlotProjCache(v) { return (cloudRemoteDaySlotProjCache = v); }

/** @type {Record<string, any>} */
export let cloudLastSlotSyncedMap = {};
/**
 * @param {any} v
 */
export function setCloudLastSlotSyncedMap(v) { return (cloudLastSlotSyncedMap = v); }

/** @type {Record<string, any>} */
export let cloudLastSlotCommittedTsMap = {};
/**
 * @param {any} v
 */
export function setCloudLastSlotCommittedTsMap(v) { return (cloudLastSlotCommittedTsMap = v); }

/** @type {Record<string, any>} */
export let cloudLastSharedSyncedMap = {};
/**
 * @param {any} v
 */
export function setCloudLastSharedSyncedMap(v) { return (cloudLastSharedSyncedMap = v); }

/** @type {any} */
export let cloudSecurityRef = null;
/**
 * @param {any} v
 */
export function setCloudSecurityRef(v) { return (cloudSecurityRef = v); }

/** @type {any} */
export let cloudSecurityPublicRef = null;
/**
 * @param {any} v
 */
export function setCloudSecurityPublicRef(v) { return (cloudSecurityPublicRef = v); }

export let cloudServerTimeOffsetMs = 0;
/**
 * @param {number} v
 */
export function setCloudServerTimeOffsetMs(v) { return (cloudServerTimeOffsetMs = v); }

/** @type {any} */
export let cloudServerTimeOffsetRef = null;
/**
 * @param {any} v
 */
export function setCloudServerTimeOffsetRef(v) { return (cloudServerTimeOffsetRef = v); }

/** @type {any} */
export let cloudVersionRef = null;
/**
 * @param {any} v
 */
export function setCloudVersionRef(v) { return (cloudVersionRef = v); }

/** @type {any} */
export let cloudConnRef = null;
/**
 * @param {any} v
 */
export function setCloudConnRef(v) { return (cloudConnRef = v); }

/** @type {any} */
export let cloudActiveListenMonth = null;
/**
 * @param {string | null} v
 */
export function setCloudActiveListenMonth(v) { return (cloudActiveListenMonth = v); }

/** @type {number | null} */
export let cloudRetryInterval = null;
/**
 * @param {number | null} v
 */
export function setCloudRetryInterval(v) { return (cloudRetryInterval = v); }

export let cloudRetryBackoffMs = 12000;
/**
 * @param {number} v
 */
export function setCloudRetryBackoffMs(v) { return (cloudRetryBackoffMs = v); }

export let cloudNextRetryAt = 0;
/**
 * @param {number} v
 */
export function setCloudNextRetryAt(v) { return (cloudNextRetryAt = v); }

export let cloudPermissionBlocked = false;
/**
 * @param {boolean} v
 */
export function setCloudPermissionBlocked(v) { return (cloudPermissionBlocked = v); }

export let cloudRemoteVersionNotice = "";
/**
 * @param {string} v
 */
export function setCloudRemoteVersionNotice(v) { return (cloudRemoteVersionNotice = v); }

export let cloudVersionBannerDismissed = "";
/**
 * @param {string} v
 */
export function setCloudVersionBannerDismissed(v) { return (cloudVersionBannerDismissed = v); }

/** @type {number | null} */
export let cloudSyncTimer = null;
/**
 * @param {number | null} v
 */
export function setCloudSyncTimer(v) { return (cloudSyncTimer = v); }

export let cloudPendingRemoteRender = false;
/**
 * @param {boolean} v
 */
export function setCloudPendingRemoteRender(v) { return (cloudPendingRemoteRender = v); }

export let cloudLastSyncTimeStr = "";
/**
 * @param {string} v
 */
export function setCloudLastSyncTimeStr(v) { return (cloudLastSyncTimeStr = v); }

/** @type {Record<string, any>} */
export let cloudLastSyncedMap = {}; // path -> JSON string fingerprint BASE (dùng cho 3-way merge chống xung đột nhiều người nhập)
/**
 * @param {any} v
 */
export function setCloudLastSyncedMap(v) { return (cloudLastSyncedMap = v); }

export let cloudApplyingRemote = false;
/**
 * @param {boolean} v
 */
export function setCloudApplyingRemote(v) { return (cloudApplyingRemote = v); }

export let cloudSetupUnlocked = false;
/**
 * @param {boolean} v
 */
export function setCloudSetupUnlocked(v) { return (cloudSetupUnlocked = v); }

export let cloudSetupManualHide = false;
/**
 * @param {boolean} v
 */
export function setCloudSetupManualHide(v) { return (cloudSetupManualHide = v); }

export let cloudPushInFlight = false;
/**
 * @param {boolean} v
 */
export function setCloudPushInFlight(v) { return (cloudPushInFlight = v); }

/** @type {any} */
export let cloudPushPromise = null;
/**
 * @param {Promise<any> | null} v
 */
export function setCloudPushPromise(v) { return (cloudPushPromise = v); }

export let cloudPushNeedsRetry = false;
/**
 * @param {boolean} v
 */
export function setCloudPushNeedsRetry(v) { return (cloudPushNeedsRetry = v); }

/** @type {Function | null} */
export let fbAuthUnsubscribe = null;
/**
 * @param {any} v
 */
export function setFbAuthUnsubscribe(v) { return (fbAuthUnsubscribe = v); }

export let fbActiveConfigKey = "";
/**
 * @param {string} v
 */
export function setFbActiveConfigKey(v) { return (fbActiveConfigKey = v); }

/** @type {Record<string, any>} */
export let cloudQueuedRemoteNodes = {};
/**
 * @param {any} v
 */
export function setCloudQueuedRemoteNodes(v) { return (cloudQueuedRemoteNodes = v); }

export let cloudAuthPersistenceMode = ""; // "LOCAL" | "SESSION" | "NONE" | ""
/**
 * @param {string} v
 */
export function setCloudAuthPersistenceMode(v) { return (cloudAuthPersistenceMode = v); }

export let cloudBaseMapLoadedOnce = false;
/**
 * @param {boolean} v
 */
export function setCloudBaseMapLoadedOnce(v) { return (cloudBaseMapLoadedOnce = v); }

/** @type {any} */
export let pendingCloudPwCallback = null;
/**
 * @param {any} v
 */
export function setPendingCloudPwCallback(v) { return (pendingCloudPwCallback = v); }

export let pendingCloudPwAllowSession = true;
/**
 * @param {boolean} v
 */
export function setPendingCloudPwAllowSession(v) { return (pendingCloudPwAllowSession = v); }

export let cloudManualSignInInProgress = false;
/**
 * @param {boolean} v
 */
export function setCloudManualSignInInProgress(v) { return (cloudManualSignInInProgress = v); }

export let isCloudGateUnlocking = false;
/**
 * @param {boolean} v
 */
export function setIsCloudGateUnlocking(v) { return (isCloudGateUnlocking = v); }

export let appRenderedOnce = false;
/**
 * @param {boolean} v
 */
export function setAppRenderedOnce(v) { return (appRenderedOnce = v); }

export let cloudBootBranchesChecked = false;
/**
 * @param {boolean} v
 */
export function setCloudBootBranchesChecked(v) { return (cloudBootBranchesChecked = v); }

/** @type {number | null} */
export let cloudGateUnlockTimer = null;
/**
 * @param {number | null} v
 */
export function setCloudGateUnlockTimer(v) { return (cloudGateUnlockTimer = v); }

/** @type {boolean | null} */
export let cloudActiveListenIsStaff = null;
/**
 * @param {boolean | null} v
 */
export function setCloudActiveListenIsStaff(v) { return (cloudActiveListenIsStaff = v); }

export let cloudAuthAttemptSeq = 0;
/**
 * @param {number} v
 */
export function setCloudAuthAttemptSeq(v) { return (cloudAuthAttemptSeq = v); }

export let staffSlotSyncSeq = 0;
/**
 * @param {number} v
 */
export function setStaffSlotSyncSeq(v) { return (staffSlotSyncSeq = v); }

// V5.3+: Rules KHÔNG cho đọc cả nút stores/<Mã kho> một lần -> đọc riêng từng nhánh theo quyền.
// Nhân viên CHỈ đọc metaStaff / dayPublic / dayShared (+ daySlots/$mySlot sau khi xác thực Mã NV), KHÔNG tải được doanh thu đồng nghiệp!
export let cloudReadDenied = false;
/**
 * @param {boolean} v
 */
export function setCloudReadDenied(v) { return (cloudReadDenied = v); }

export let cloudForceOverwriteKeys = new Set();
/**
 * @param {Set<any>} v
 */
export function setCloudForceOverwriteKeys(v) { return (cloudForceOverwriteKeys = v); }

// ghi đè "mềm" (Xóa trắng ngày, Hoàn tác nạp báo cáo): vẫn ghi đè bằng bản máy này nhưng KHÔNG mở khóa ngày
// đã bị máy khác khóa sổ, và số NV chưa gộp được chuyển sang "Số gửi sau khóa sổ" thay vì xóa mất.
export let cloudSoftForceKeys = new Set();
/**
 * @param {Set<any>} v
 */
export function setCloudSoftForceKeys(v) { return (cloudSoftForceKeys = v); }

export let cloudStaffSlotPushBackKeys = new Set();
/**
 * @param {Set<any>} v
 */
export function setCloudStaffSlotPushBackKeys(v) { return (cloudStaffSlotPushBackKeys = v); }

export let cloudInFlightKeys = new Set();
/**
 * @param {Set<any>} v
 */
export function setCloudInFlightKeys(v) { return (cloudInFlightKeys = v); }

export let cloudHydratingStaffSlots = new Set();
/**
 * @param {Set<any>} v
 */
export function setCloudHydratingStaffSlots(v) { return (cloudHydratingStaffSlots = v); }

export let cloudHydratedFlushPending = new Set();
/**
 * @param {Set<any>} v
 */
export function setCloudHydratedFlushPending(v) { return (cloudHydratedFlushPending = v); }

export let cloudRecentlyResetMetaBases = new Map();
/**
 * @param {Map<any, any>} v
 */
export function setCloudRecentlyResetMetaBases(v) { return (cloudRecentlyResetMetaBases = v); }

export let runtimeLoadedScripts = new Set();
/**
 * @param {Set<any>} v
 */
export function setRuntimeLoadedScripts(v) { return (runtimeLoadedScripts = v); }

export let cloudDeniedKeys = new Map(); // key -> payload đã bị Rules từ chối (không thử lại vô hạn cho tới khi số liệu thay đổi)
/**
 * @param {Map<any, any>} v
 */
export function setCloudDeniedKeys(v) { return (cloudDeniedKeys = v); }

export let cloudPersistedEqDbKeys = new Set();
/**
 * @param {Set<any>} v
 */
export function setCloudPersistedEqDbKeys(v) { return (cloudPersistedEqDbKeys = v); }

export let cloudProjWriteCache = new Map();
/**
 * @param {Map<any, any>} v
 */
export function setCloudProjWriteCache(v) { return (cloudProjWriteCache = v); }

// V18.3: mốc bắt đầu có thay đổi chờ gửi (0 = không còn gì chờ) và lần cuối đã cảnh báo "chờ quá lâu".
export let cloudPendingSinceTs = 0;
/**
 * @param {number} v
 */
export function setCloudPendingSinceTs(v) { return (cloudPendingSinceTs = v); }

export let cloudStaleWarnedTs = 0;
/**
 * @param {number} v
 */
export function setCloudStaleWarnedTs(v) { return (cloudStaleWarnedTs = v); }

// V18.3: bản xung đột / lịch sử sửa đã tải từ Cloud (cho màn hình so sánh).
/** @type {any[]} */
export let cloudConflictRemoteList = [];
/**
 * @param {any[]} v
 */
export function setCloudConflictRemoteList(v) { return (cloudConflictRemoteList = v); }

// V18.3: mốc Cloud (updatedAt) của lần máy này ghi xong 1 ngày (key "mk/day/dk") — bỏ bản Cloud CŨ hơn đã xếp hàng
// trong lúc đang gửi (trước đây bản cũ đó được áp sau khi ghi xong -> máy này hiện số cũ, lệch với Cloud).
/** @type {Record<string, any>} */
export let cloudLastDayCommittedTsMap = {};
/**
 * @param {any} v
 */
export function setCloudLastDayCommittedTsMap(v) { return (cloudLastDayCommittedTsMap = v); }

// Đã nhắc "tài khoản chưa có vai trò" trong phiên đăng nhập này chưa (V18.4: thay window.__hni23NoRoleWarned).
export let noRoleWarned = false;
/**
 * @param {boolean} v
 */
export function setNoRoleWarned(v) { return (noRoleWarned = !!v); }

export let cloudAppCheckActivatedKey = "";
/**
 * @param {string} v
 */
export function setCloudAppCheckActivatedKey(v) { return (cloudAppCheckActivatedKey = String(v || "")); }

// V19.5: ghi nhận các nút days/$dk do chính máy này vừa tự xóa (ngày trống sau mở khóa / xóa trắng ngày)
// để bỏ qua sự kiện child_removed phản hồi trễ sau khi lượt đẩy vừa kết thúc.
export let cloudSelfDeletedDayNodes = new Map();
/**
 * @param {Map<any, any>} v
 */
export function setCloudSelfDeletedDayNodes(v) { return (cloudSelfDeletedDayNodes = v); }
