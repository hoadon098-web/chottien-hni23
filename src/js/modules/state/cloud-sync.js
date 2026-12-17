// Kho trạng thái của nhóm 07-cloud-sync/ (đồng bộ Firebase).
// Mỗi biến chỉ đổi được qua hàm set... đi kèm (module khác không gán được biến export).
// Module khác import để đọc; muốn đổi thì gọi hàm set... tương ứng (gán thẳng biến import là lỗi của ngôn ngữ).

export let fbApp = null;
export function setFbApp(v) { return (fbApp = v); }

export let fbAuth = null;
export function setFbAuth(v) { return (fbAuth = v); }

export let fbDb = null;
export function setFbDb(v) { return (fbDb = v); }

export let fbSdkPromise = null;
export function setFbSdkPromise(v) { return (fbSdkPromise = v); }

export let cloudUser = null;
export function setCloudUser(v) { return (cloudUser = v); }

export let cloudConnected = false;
export function setCloudConnected(v) { return (cloudConnected = v); }

export let cloudMonthMetaRef = null;
export function setCloudMonthMetaRef(v) { return (cloudMonthMetaRef = v); }

export let cloudMonthDaysRef = null;
export function setCloudMonthDaysRef(v) { return (cloudMonthDaysRef = v); }

export let cloudMonthDayStaffRef = null;
export function setCloudMonthDayStaffRef(v) { return (cloudMonthDayStaffRef = v); }

export let cloudMonthDaySharedRef = null;
export function setCloudMonthDaySharedRef(v) { return (cloudMonthDaySharedRef = v); }

export let cloudMonthDaySlotRef = null;
export function setCloudMonthDaySlotRef(v) { return (cloudMonthDaySlotRef = v); }

export let cloudStaffExtraRefs = [];
export function setCloudStaffExtraRefs(v) { return (cloudStaffExtraRefs = v); }

export let cloudActiveListenStaffSlot = -1;
export function setCloudActiveListenStaffSlot(v) { return (cloudActiveListenStaffSlot = v); }

export let cloudActiveSlotHydratedOk = false;
export function setCloudActiveSlotHydratedOk(v) { return (cloudActiveSlotHydratedOk = v); }

export let cloudStaffSlotNeedsHydration = false;
export function setCloudStaffSlotNeedsHydration(v) { return (cloudStaffSlotNeedsHydration = v); }

export let cloudRemoteDayStaffCache = {};
export function setCloudRemoteDayStaffCache(v) { return (cloudRemoteDayStaffCache = v); }

export let cloudRemoteDaySharedCache = {};
export function setCloudRemoteDaySharedCache(v) { return (cloudRemoteDaySharedCache = v); }

export let cloudRemoteDayPublicCache = {};
export function setCloudRemoteDayPublicCache(v) { return (cloudRemoteDayPublicCache = v); }

export let cloudRemoteDaySlotProjCache = {};
export function setCloudRemoteDaySlotProjCache(v) { return (cloudRemoteDaySlotProjCache = v); }

export let cloudLastSlotSyncedMap = {};
export function setCloudLastSlotSyncedMap(v) { return (cloudLastSlotSyncedMap = v); }

export let cloudLastSlotCommittedTsMap = {};
export function setCloudLastSlotCommittedTsMap(v) { return (cloudLastSlotCommittedTsMap = v); }

export let cloudLastSharedSyncedMap = {};
export function setCloudLastSharedSyncedMap(v) { return (cloudLastSharedSyncedMap = v); }

export let cloudSecurityRef = null;
export function setCloudSecurityRef(v) { return (cloudSecurityRef = v); }

export let cloudSecurityPublicRef = null;
export function setCloudSecurityPublicRef(v) { return (cloudSecurityPublicRef = v); }

export let cloudServerTimeOffsetMs = 0;
export function setCloudServerTimeOffsetMs(v) { return (cloudServerTimeOffsetMs = v); }

export let cloudServerTimeOffsetRef = null;
export function setCloudServerTimeOffsetRef(v) { return (cloudServerTimeOffsetRef = v); }

export let cloudVersionRef = null;
export function setCloudVersionRef(v) { return (cloudVersionRef = v); }

export let cloudConnRef = null;
export function setCloudConnRef(v) { return (cloudConnRef = v); }

export let cloudActiveListenMonth = null;
export function setCloudActiveListenMonth(v) { return (cloudActiveListenMonth = v); }

export let cloudRetryInterval = null;
export function setCloudRetryInterval(v) { return (cloudRetryInterval = v); }

export let cloudRetryBackoffMs = 12000;
export function setCloudRetryBackoffMs(v) { return (cloudRetryBackoffMs = v); }

export let cloudNextRetryAt = 0;
export function setCloudNextRetryAt(v) { return (cloudNextRetryAt = v); }

export let cloudPermissionBlocked = false;
export function setCloudPermissionBlocked(v) { return (cloudPermissionBlocked = v); }

export let cloudRemoteVersionNotice = "";
export function setCloudRemoteVersionNotice(v) { return (cloudRemoteVersionNotice = v); }

export let cloudVersionBannerDismissed = "";
export function setCloudVersionBannerDismissed(v) { return (cloudVersionBannerDismissed = v); }

export let cloudSyncTimer = null;
export function setCloudSyncTimer(v) { return (cloudSyncTimer = v); }

export let cloudPendingRemoteRender = false;
export function setCloudPendingRemoteRender(v) { return (cloudPendingRemoteRender = v); }

export let cloudLastSyncTimeStr = "";
export function setCloudLastSyncTimeStr(v) { return (cloudLastSyncTimeStr = v); }

export let cloudLastSyncedMap = {}; // path -> JSON string fingerprint BASE (dùng cho 3-way merge chống xung đột nhiều người nhập)
export function setCloudLastSyncedMap(v) { return (cloudLastSyncedMap = v); }

export let cloudApplyingRemote = false;
export function setCloudApplyingRemote(v) { return (cloudApplyingRemote = v); }

export let cloudSetupUnlocked = false;
export function setCloudSetupUnlocked(v) { return (cloudSetupUnlocked = v); }

export let cloudSetupManualHide = false;
export function setCloudSetupManualHide(v) { return (cloudSetupManualHide = v); }

export let cloudPushInFlight = false;
export function setCloudPushInFlight(v) { return (cloudPushInFlight = v); }

export let cloudPushPromise = null;
export function setCloudPushPromise(v) { return (cloudPushPromise = v); }

export let cloudPushNeedsRetry = false;
export function setCloudPushNeedsRetry(v) { return (cloudPushNeedsRetry = v); }

export let fbAuthUnsubscribe = null;
export function setFbAuthUnsubscribe(v) { return (fbAuthUnsubscribe = v); }

export let fbActiveConfigKey = "";
export function setFbActiveConfigKey(v) { return (fbActiveConfigKey = v); }

export let cloudQueuedRemoteNodes = {};
export function setCloudQueuedRemoteNodes(v) { return (cloudQueuedRemoteNodes = v); }

export let cloudAuthPersistenceMode = ""; // "LOCAL" | "SESSION" | "NONE" | ""
export function setCloudAuthPersistenceMode(v) { return (cloudAuthPersistenceMode = v); }

export let cloudBaseMapLoadedOnce = false;
export function setCloudBaseMapLoadedOnce(v) { return (cloudBaseMapLoadedOnce = v); }

export let pendingCloudPwCallback = null;
export function setPendingCloudPwCallback(v) { return (pendingCloudPwCallback = v); }

export let pendingCloudPwAllowSession = true;
export function setPendingCloudPwAllowSession(v) { return (pendingCloudPwAllowSession = v); }

export let cloudManualSignInInProgress = false;
export function setCloudManualSignInInProgress(v) { return (cloudManualSignInInProgress = v); }

export let isCloudGateUnlocking = false;
export function setIsCloudGateUnlocking(v) { return (isCloudGateUnlocking = v); }

export let appRenderedOnce = false;
export function setAppRenderedOnce(v) { return (appRenderedOnce = v); }

export let cloudBootBranchesChecked = false;
export function setCloudBootBranchesChecked(v) { return (cloudBootBranchesChecked = v); }

export let cloudGateUnlockTimer = null;
export function setCloudGateUnlockTimer(v) { return (cloudGateUnlockTimer = v); }

export let cloudActiveListenIsStaff = null;
export function setCloudActiveListenIsStaff(v) { return (cloudActiveListenIsStaff = v); }

export let cloudAuthAttemptSeq = 0;
export function setCloudAuthAttemptSeq(v) { return (cloudAuthAttemptSeq = v); }

export let staffSlotSyncSeq = 0;
export function setStaffSlotSyncSeq(v) { return (staffSlotSyncSeq = v); }

// V5.3+: Rules KHÔNG cho đọc cả nút stores/<Mã kho> một lần -> đọc riêng từng nhánh theo quyền.
// Nhân viên CHỈ đọc metaStaff / dayPublic / dayShared (+ daySlots/$mySlot sau khi xác thực Mã NV), KHÔNG tải được doanh thu đồng nghiệp!
export let cloudReadDenied = false;
export function setCloudReadDenied(v) { return (cloudReadDenied = v); }

export let cloudForceOverwriteKeys = new Set();
export function setCloudForceOverwriteKeys(v) { return (cloudForceOverwriteKeys = v); }

// ghi đè "mềm" (Xóa trắng ngày, Hoàn tác nạp báo cáo): vẫn ghi đè bằng bản máy này nhưng KHÔNG mở khóa ngày
// đã bị máy khác khóa sổ, và số NV chưa gộp được chuyển sang "Số gửi sau khóa sổ" thay vì xóa mất.
export let cloudSoftForceKeys = new Set();
export function setCloudSoftForceKeys(v) { return (cloudSoftForceKeys = v); }

export let cloudStaffSlotPushBackKeys = new Set();
export function setCloudStaffSlotPushBackKeys(v) { return (cloudStaffSlotPushBackKeys = v); }

export let cloudInFlightKeys = new Set();
export function setCloudInFlightKeys(v) { return (cloudInFlightKeys = v); }

export let cloudHydratingStaffSlots = new Set();
export function setCloudHydratingStaffSlots(v) { return (cloudHydratingStaffSlots = v); }

export let cloudHydratedFlushPending = new Set();
export function setCloudHydratedFlushPending(v) { return (cloudHydratedFlushPending = v); }

export let cloudRecentlyResetMetaBases = new Map();
export function setCloudRecentlyResetMetaBases(v) { return (cloudRecentlyResetMetaBases = v); }

export let runtimeLoadedScripts = new Set();
export function setRuntimeLoadedScripts(v) { return (runtimeLoadedScripts = v); }

export let cloudDeniedKeys = new Map(); // key -> payload đã bị Rules từ chối (không thử lại vô hạn cho tới khi số liệu thay đổi)
export function setCloudDeniedKeys(v) { return (cloudDeniedKeys = v); }

export let cloudPersistedEqDbKeys = new Set();
export function setCloudPersistedEqDbKeys(v) { return (cloudPersistedEqDbKeys = v); }

export let cloudProjWriteCache = new Map();
export function setCloudProjWriteCache(v) { return (cloudProjWriteCache = v); }

// V18.3: mốc bắt đầu có thay đổi chờ gửi (0 = không còn gì chờ) và lần cuối đã cảnh báo "chờ quá lâu".
export let cloudPendingSinceTs = 0;
export function setCloudPendingSinceTs(v) { return (cloudPendingSinceTs = v); }

export let cloudStaleWarnedTs = 0;
export function setCloudStaleWarnedTs(v) { return (cloudStaleWarnedTs = v); }

// V18.3: bản xung đột / lịch sử sửa đã tải từ Cloud (cho màn hình so sánh).
export let cloudConflictRemoteList = [];
export function setCloudConflictRemoteList(v) { return (cloudConflictRemoteList = v); }

// V18.3: mốc Cloud (updatedAt) của lần máy này ghi xong 1 ngày (key "mk/day/dk") — bỏ bản Cloud CŨ hơn đã xếp hàng
// trong lúc đang gửi (trước đây bản cũ đó được áp sau khi ghi xong -> máy này hiện số cũ, lệch với Cloud).
export let cloudLastDayCommittedTsMap = {};
export function setCloudLastDayCommittedTsMap(v) { return (cloudLastDayCommittedTsMap = v); }

// Đã nhắc "tài khoản chưa có vai trò" trong phiên đăng nhập này chưa (V18.4: thay window.__hni23NoRoleWarned).
export let noRoleWarned = false;
export function setNoRoleWarned(v) { return (noRoleWarned = !!v); }

export let cloudAppCheckActivatedKey = "";
export function setCloudAppCheckActivatedKey(v) { return (cloudAppCheckActivatedKey = String(v || "")); }

// V19.5: ghi nhận các nút days/$dk do chính máy này vừa tự xóa (ngày trống sau mở khóa / xóa trắng ngày)
// để bỏ qua sự kiện child_removed phản hồi trễ sau khi lượt đẩy vừa kết thúc.
export let cloudSelfDeletedDayNodes = new Map();
export function setCloudSelfDeletedDayNodes(v) { return (cloudSelfDeletedDayNodes = v); }
