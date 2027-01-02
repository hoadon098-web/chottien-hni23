// Kho trạng thái của nhóm 07-cloud-sync/ (đồng bộ Firebase).
// Mỗi biến chỉ đổi được qua hàm set... đi kèm (module khác không gán được biến export).
// Module khác import để đọc; muốn đổi thì gọi hàm set... tương ứng (gán thẳng biến import là lỗi của ngôn ngữ).

/** @type {FbApp | null} */
export let fbApp = null;
/**
 * @param {typeof fbApp} v
 */
export function setFbApp(v) { return (fbApp = v); }
/** V23.5: Firebase app đang dùng — gọi khi đã chắc có kết nối; chưa có thì ném lỗi rõ nghĩa (nơi gọi bắt lỗi như mất mạng). @returns {FbApp} */
export function needApp() {
  if (!fbApp) throw new Error("Chưa kết nối Cloud (fbApp)");
  return fbApp;
}

/** @type {FbAuth | null} */
export let fbAuth = null;
/**
 * @param {typeof fbAuth} v
 */
export function setFbAuth(v) { return (fbAuth = v); }
/** V23.5: phần đăng nhập Firebase đang dùng — gọi khi đã chắc có kết nối; chưa có thì ném lỗi rõ nghĩa (nơi gọi bắt lỗi như mất mạng). @returns {FbAuth} */
export function needAuth() {
  if (!fbAuth) throw new Error("Chưa kết nối Cloud (fbAuth)");
  return fbAuth;
}

/** @type {FbDatabase | null} */
export let fbDb = null;
/**
 * @param {typeof fbDb} v
 */
export function setFbDb(v) { return (fbDb = v); }
/** V23.5: Realtime Database đang dùng — gọi khi đã chắc có kết nối; chưa có thì ném lỗi rõ nghĩa (nơi gọi bắt lỗi như mất mạng). @returns {FbDatabase} */
export function needDb() {
  if (!fbDb) throw new Error("Chưa kết nối Cloud (fbDb)");
  return fbDb;
}

/** @type {Promise<void> | null} */
export let fbSdkPromise = null;
/**
 * @param {typeof fbSdkPromise} v
 */
export function setFbSdkPromise(v) { return (fbSdkPromise = v); }

/** V23.5: tài khoản đang đăng nhập trong Firebase Auth (đổi mật khẩu, xác thực lại). @returns {FbUser} */
export function needAuthUser() {
  const u = needAuth().currentUser;
  if (!u) throw new Error("Chưa đăng nhập Cloud (currentUser)");
  return u;
}

export let cloudConnected = false;
/**
 * @param {typeof cloudConnected} v
 */
export function setCloudConnected(v) { return (cloudConnected = v); }

/** @type {FbReference | null} */
export let cloudMonthMetaRef = null;
/**
 * @param {typeof cloudMonthMetaRef} v
 */
export function setCloudMonthMetaRef(v) { return (cloudMonthMetaRef = v); }

/** @type {FbReference | null} */
export let cloudMonthDaysRef = null;
/**
 * @param {typeof cloudMonthDaysRef} v
 */
export function setCloudMonthDaysRef(v) { return (cloudMonthDaysRef = v); }

/** @type {FbReference | null} */
export let cloudMonthDayStaffRef = null;
/**
 * @param {typeof cloudMonthDayStaffRef} v
 */
export function setCloudMonthDayStaffRef(v) { return (cloudMonthDayStaffRef = v); }

/** @type {FbReference | null} */
export let cloudMonthDaySharedRef = null;
/**
 * @param {typeof cloudMonthDaySharedRef} v
 */
export function setCloudMonthDaySharedRef(v) { return (cloudMonthDaySharedRef = v); }

/** @type {FbReference | null} */
export let cloudMonthDaySlotRef = null;
/**
 * @param {typeof cloudMonthDaySlotRef} v
 */
export function setCloudMonthDaySlotRef(v) { return (cloudMonthDaySlotRef = v); }

/** @type {FbReference[]} */
export let cloudStaffExtraRefs = [];
/**
 * @param {typeof cloudStaffExtraRefs} v
 */
export function setCloudStaffExtraRefs(v) { return (cloudStaffExtraRefs = v); }

export let cloudActiveListenStaffSlot = -1;
/**
 * @param {typeof cloudActiveListenStaffSlot} v
 */
export function setCloudActiveListenStaffSlot(v) { return (cloudActiveListenStaffSlot = v); }

export let cloudActiveSlotHydratedOk = false;
/**
 * @param {typeof cloudActiveSlotHydratedOk} v
 */
export function setCloudActiveSlotHydratedOk(v) { return (cloudActiveSlotHydratedOk = v); }

export let cloudStaffSlotNeedsHydration = false;
/**
 * @param {typeof cloudStaffSlotNeedsHydration} v
 */
export function setCloudStaffSlotNeedsHydration(v) { return (cloudStaffSlotNeedsHydration = v); }

/** @type {Record<string, Record<string, Record<string, CloudPayloadNode>>>} */
export let cloudRemoteDayStaffCache = {};
/**
 * @param {typeof cloudRemoteDayStaffCache} v
 */
export function setCloudRemoteDayStaffCache(v) { return (cloudRemoteDayStaffCache = v); }

/** @type {Record<string, Record<string, CloudPayloadNode>>} */
export let cloudRemoteDaySharedCache = {};
/**
 * @param {typeof cloudRemoteDaySharedCache} v
 */
export function setCloudRemoteDaySharedCache(v) { return (cloudRemoteDaySharedCache = v); }

/** @type {Record<string, Record<string, CloudPayloadNode>>} */
export let cloudRemoteDayPublicCache = {};
/**
 * @param {typeof cloudRemoteDayPublicCache} v
 */
export function setCloudRemoteDayPublicCache(v) { return (cloudRemoteDayPublicCache = v); }

/** @type {Record<string, Record<string, Record<string, CloudPayloadNode>>>} */
export let cloudRemoteDaySlotProjCache = {};
/**
 * @param {typeof cloudRemoteDaySlotProjCache} v
 */
export function setCloudRemoteDaySlotProjCache(v) { return (cloudRemoteDaySlotProjCache = v); }

/** @type {Record<string, string>} */
export let cloudLastSlotSyncedMap = {};
/**
 * @param {typeof cloudLastSlotSyncedMap} v
 */
export function setCloudLastSlotSyncedMap(v) { return (cloudLastSlotSyncedMap = v); }

/** @type {Record<string, number>} */
export let cloudLastSlotCommittedTsMap = {};
/**
 * @param {typeof cloudLastSlotCommittedTsMap} v
 */
export function setCloudLastSlotCommittedTsMap(v) { return (cloudLastSlotCommittedTsMap = v); }

/** @type {Record<string, string>} */
export let cloudLastSharedSyncedMap = {};
/**
 * @param {typeof cloudLastSharedSyncedMap} v
 */
export function setCloudLastSharedSyncedMap(v) { return (cloudLastSharedSyncedMap = v); }

/** @type {FbReference | null} */
export let cloudSecurityRef = null;
/**
 * @param {typeof cloudSecurityRef} v
 */
export function setCloudSecurityRef(v) { return (cloudSecurityRef = v); }

/** @type {FbReference | null} */
export let cloudSecurityPublicRef = null;
/**
 * @param {typeof cloudSecurityPublicRef} v
 */
export function setCloudSecurityPublicRef(v) { return (cloudSecurityPublicRef = v); }

export let cloudServerTimeOffsetMs = 0;
/**
 * @param {typeof cloudServerTimeOffsetMs} v
 */
export function setCloudServerTimeOffsetMs(v) { return (cloudServerTimeOffsetMs = v); }

/** @type {FbReference | null} */
export let cloudServerTimeOffsetRef = null;
/**
 * @param {typeof cloudServerTimeOffsetRef} v
 */
export function setCloudServerTimeOffsetRef(v) { return (cloudServerTimeOffsetRef = v); }

/** @type {FbReference | null} */
export let cloudVersionRef = null;
/**
 * @param {typeof cloudVersionRef} v
 */
export function setCloudVersionRef(v) { return (cloudVersionRef = v); }

/** @type {FbReference | null} */
export let cloudConnRef = null;
/**
 * @param {typeof cloudConnRef} v
 */
export function setCloudConnRef(v) { return (cloudConnRef = v); }

/** @type {string | null} */
export let cloudActiveListenMonth = null;
/**
 * @param {typeof cloudActiveListenMonth} v
 */
export function setCloudActiveListenMonth(v) { return (cloudActiveListenMonth = v); }

/** @type {number | null} */
export let cloudRetryInterval = null;
/**
 * @param {typeof cloudRetryInterval} v
 */
export function setCloudRetryInterval(v) { return (cloudRetryInterval = v); }

export let cloudRetryBackoffMs = 12000;
/**
 * @param {typeof cloudRetryBackoffMs} v
 */
export function setCloudRetryBackoffMs(v) { return (cloudRetryBackoffMs = v); }

export let cloudNextRetryAt = 0;
/**
 * @param {typeof cloudNextRetryAt} v
 */
export function setCloudNextRetryAt(v) { return (cloudNextRetryAt = v); }

export let cloudPermissionBlocked = false;
/**
 * @param {typeof cloudPermissionBlocked} v
 */
export function setCloudPermissionBlocked(v) { return (cloudPermissionBlocked = v); }

export let cloudRemoteVersionNotice = "";
/**
 * @param {typeof cloudRemoteVersionNotice} v
 */
export function setCloudRemoteVersionNotice(v) { return (cloudRemoteVersionNotice = v); }

export let cloudVersionBannerDismissed = "";
/**
 * @param {typeof cloudVersionBannerDismissed} v
 */
export function setCloudVersionBannerDismissed(v) { return (cloudVersionBannerDismissed = v); }

/** @type {number | null} */
export let cloudSyncTimer = null;
/**
 * @param {typeof cloudSyncTimer} v
 */
export function setCloudSyncTimer(v) { return (cloudSyncTimer = v); }

export let cloudPendingRemoteRender = false;
/**
 * @param {typeof cloudPendingRemoteRender} v
 */
export function setCloudPendingRemoteRender(v) { return (cloudPendingRemoteRender = v); }

export let cloudLastSyncTimeStr = "";
/**
 * @param {typeof cloudLastSyncTimeStr} v
 */
export function setCloudLastSyncTimeStr(v) { return (cloudLastSyncTimeStr = v); }

/** @type {Record<string, string>} */
export let cloudLastSyncedMap = {}; // path -> JSON string fingerprint BASE (dùng cho 3-way merge chống xung đột nhiều người nhập)
/**
 * @param {typeof cloudLastSyncedMap} v
 */
export function setCloudLastSyncedMap(v) { return (cloudLastSyncedMap = v); }

export let cloudApplyingRemote = false;
/**
 * @param {typeof cloudApplyingRemote} v
 */
export function setCloudApplyingRemote(v) { return (cloudApplyingRemote = v); }

export let cloudSetupUnlocked = false;
/**
 * @param {typeof cloudSetupUnlocked} v
 */
export function setCloudSetupUnlocked(v) { return (cloudSetupUnlocked = v); }

export let cloudSetupManualHide = false;
/**
 * @param {typeof cloudSetupManualHide} v
 */
export function setCloudSetupManualHide(v) { return (cloudSetupManualHide = v); }

export let cloudPushInFlight = false;
/**
 * @param {typeof cloudPushInFlight} v
 */
export function setCloudPushInFlight(v) { return (cloudPushInFlight = v); }

/** @type {Promise<unknown> | null} */
export let cloudPushPromise = null;
/**
 * @param {typeof cloudPushPromise} v
 */
export function setCloudPushPromise(v) { return (cloudPushPromise = v); }

export let cloudPushNeedsRetry = false;
/**
 * @param {typeof cloudPushNeedsRetry} v
 */
export function setCloudPushNeedsRetry(v) { return (cloudPushNeedsRetry = v); }

/** @type {Function | null} */
export let fbAuthUnsubscribe = null;
/**
 * @param {typeof fbAuthUnsubscribe} v
 */
export function setFbAuthUnsubscribe(v) { return (fbAuthUnsubscribe = v); }

export let fbActiveConfigKey = "";
/**
 * @param {typeof fbActiveConfigKey} v
 */
export function setFbActiveConfigKey(v) { return (fbActiveConfigKey = v); }

/** @type {Record<string, HniStaffSlotNode>} */
export let cloudQueuedRemoteNodes = {};
/**
 * @param {typeof cloudQueuedRemoteNodes} v
 */
export function setCloudQueuedRemoteNodes(v) { return (cloudQueuedRemoteNodes = v); }

export let cloudAuthPersistenceMode = ""; // "LOCAL" | "SESSION" | "NONE" | ""
/**
 * @param {typeof cloudAuthPersistenceMode} v
 */
export function setCloudAuthPersistenceMode(v) { return (cloudAuthPersistenceMode = v); }

export let cloudBaseMapLoadedOnce = false;
/**
 * @param {typeof cloudBaseMapLoadedOnce} v
 */
export function setCloudBaseMapLoadedOnce(v) { return (cloudBaseMapLoadedOnce = v); }






export let cloudBootBranchesChecked = false;
/**
 * @param {typeof cloudBootBranchesChecked} v
 */
export function setCloudBootBranchesChecked(v) { return (cloudBootBranchesChecked = v); }


/** @type {boolean | null} */
export let cloudActiveListenIsStaff = null;
/**
 * @param {typeof cloudActiveListenIsStaff} v
 */
export function setCloudActiveListenIsStaff(v) { return (cloudActiveListenIsStaff = v); }


export let staffSlotSyncSeq = 0;
/**
 * @param {typeof staffSlotSyncSeq} v
 */
export function setStaffSlotSyncSeq(v) { return (staffSlotSyncSeq = v); }


export let cloudForceOverwriteKeys = new Set();
/**
 * @param {typeof cloudForceOverwriteKeys} v
 */
export function setCloudForceOverwriteKeys(v) { return (cloudForceOverwriteKeys = v); }

// V30.5: ngày quá lớn nên chưa gửi được -> số ký tự lần đã nhắc. Chỉ để ô Cloud không báo nhầm "Đã đồng bộ";
// không nằm trong hàng chờ gửi, vì hàng chờ còn số thì sao lưu hằng ngày, lưu Drive và đăng xuất đều dừng lại chờ.
/** @type {Map<string, number>} */
export let cloudOversizedDays = new Map();
/**
 * @param {typeof cloudOversizedDays} v
 */
export function setCloudOversizedDays(v) { return (cloudOversizedDays = v); }

// ghi đè "mềm" (Xóa trắng ngày, Hoàn tác nạp báo cáo): vẫn ghi đè bằng bản máy này nhưng KHÔNG mở khóa ngày
// đã bị máy khác khóa sổ, và số NV chưa gộp được chuyển sang "Số gửi sau khóa sổ" thay vì xóa mất.
export let cloudSoftForceKeys = new Set();
/**
 * @param {typeof cloudSoftForceKeys} v
 */
export function setCloudSoftForceKeys(v) { return (cloudSoftForceKeys = v); }

export let cloudStaffSlotPushBackKeys = new Set();
/**
 * @param {typeof cloudStaffSlotPushBackKeys} v
 */
export function setCloudStaffSlotPushBackKeys(v) { return (cloudStaffSlotPushBackKeys = v); }

export let cloudInFlightKeys = new Set();
/**
 * @param {typeof cloudInFlightKeys} v
 */
export function setCloudInFlightKeys(v) { return (cloudInFlightKeys = v); }

export let cloudHydratingStaffSlots = new Set();
/**
 * @param {typeof cloudHydratingStaffSlots} v
 */
export function setCloudHydratingStaffSlots(v) { return (cloudHydratingStaffSlots = v); }

export let cloudHydratedFlushPending = new Set();
/**
 * @param {typeof cloudHydratedFlushPending} v
 */
export function setCloudHydratedFlushPending(v) { return (cloudHydratedFlushPending = v); }

export let cloudRecentlyResetMetaBases = new Map();
/**
 * @param {typeof cloudRecentlyResetMetaBases} v
 */
export function setCloudRecentlyResetMetaBases(v) { return (cloudRecentlyResetMetaBases = v); }

export let runtimeLoadedScripts = new Set();
/**
 * @param {typeof runtimeLoadedScripts} v
 */
export function setRuntimeLoadedScripts(v) { return (runtimeLoadedScripts = v); }

export let cloudDeniedKeys = new Map(); // key -> payload đã bị Rules từ chối (không thử lại vô hạn cho tới khi số liệu thay đổi)
/**
 * @param {typeof cloudDeniedKeys} v
 */
export function setCloudDeniedKeys(v) { return (cloudDeniedKeys = v); }

export let cloudPersistedEqDbKeys = new Set();
/**
 * @param {typeof cloudPersistedEqDbKeys} v
 */
export function setCloudPersistedEqDbKeys(v) { return (cloudPersistedEqDbKeys = v); }

export let cloudProjWriteCache = new Map();
/**
 * @param {typeof cloudProjWriteCache} v
 */
export function setCloudProjWriteCache(v) { return (cloudProjWriteCache = v); }

// V18.3: mốc bắt đầu có thay đổi chờ gửi (0 = không còn gì chờ) và lần cuối đã cảnh báo "chờ quá lâu".
export let cloudPendingSinceTs = 0;
/**
 * @param {typeof cloudPendingSinceTs} v
 */
export function setCloudPendingSinceTs(v) { return (cloudPendingSinceTs = v); }

export let cloudStaleWarnedTs = 0;
/**
 * @param {typeof cloudStaleWarnedTs} v
 */
export function setCloudStaleWarnedTs(v) { return (cloudStaleWarnedTs = v); }

// V18.3: bản xung đột / lịch sử sửa đã tải từ Cloud (cho màn hình so sánh).
/** @type {CloudConflictRecord[]} */
export let cloudConflictRemoteList = [];
/**
 * @param {typeof cloudConflictRemoteList} v
 */
export function setCloudConflictRemoteList(v) { return (cloudConflictRemoteList = v); }

// V18.3: mốc Cloud (updatedAt) của lần máy này ghi xong 1 ngày (key "mk/day/dk") — bỏ bản Cloud CŨ hơn đã xếp hàng
// trong lúc đang gửi (trước đây bản cũ đó được áp sau khi ghi xong -> máy này hiện số cũ, lệch với Cloud).
/** @type {Record<string, number>} */
export let cloudLastDayCommittedTsMap = {};
/**
 * @param {typeof cloudLastDayCommittedTsMap} v
 */
export function setCloudLastDayCommittedTsMap(v) { return (cloudLastDayCommittedTsMap = v); }


export let cloudAppCheckActivatedKey = "";
/**
 * @param {string} v
 */
export function setCloudAppCheckActivatedKey(v) { return (cloudAppCheckActivatedKey = String(v || "")); }

// V19.5: ghi nhận các nút days/$dk do chính máy này vừa tự xóa (ngày trống sau mở khóa / xóa trắng ngày)
// để bỏ qua sự kiện child_removed phản hồi trễ sau khi lượt đẩy vừa kết thúc.
/** @type {Map<string, CloudSelfDeletedEntry[]>} */
export let cloudSelfDeletedDayNodes = new Map();
/**
 * @param {typeof cloudSelfDeletedDayNodes} v
 */
export function setCloudSelfDeletedDayNodes(v) { return (cloudSelfDeletedDayNodes = v); }

// V22.5: các lượt "tải số Cloud về gộp" đang chạy (lần đầu của phiên, hoặc 1 tháng vừa mở xem). Còn lượt nào thì CHƯA đẩy
// gì lên Cloud: thay đổi nằm trong hàng chờ, đẩy ngay khi gộp xong (giữ đúng thứ tự: tải về gộp trước, đẩy lên sau).
/** @type {Set<object>} */
export let cloudMergeHolds = new Set();
/**
 * @param {typeof cloudMergeHolds} v
 */
export function setCloudMergeHolds(v) { return (cloudMergeHolds = v); }

// V22.5: các tháng đã tải đủ từ Cloud trong phiên này (mở app chỉ tải tháng hiện tại, tháng khác tải khi mở xem).
/** @type {Set<string>} */
export let cloudLoadedMonths = new Set();
/**
 * @param {typeof cloudLoadedMonths} v
 */
export function setCloudLoadedMonths(v) { return (cloudLoadedMonths = v); }
