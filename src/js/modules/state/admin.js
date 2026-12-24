// Kho trạng thái của nhóm admin/ (tài khoản, máy đang dùng, phiếu nộp muộn, nhật ký, sao lưu Cloud). Quy ước: xem src/js/README.md.
import { lsGet, swallow } from "../core/diag.js";
import { LATE_SUBMIT_SENT_KEY } from "../pure/app-keys.js";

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



export let regionCreateAccountBusy = false;

/**
 * @param {typeof regionCreateAccountBusy} v
 */
export function setRegionCreateAccountBusy(v) { return (regionCreateAccountBusy = v); }

export let regionGrantBusy = false;

/**
 * @param {typeof regionGrantBusy} v
 */
export function setRegionGrantBusy(v) { return (regionGrantBusy = v); }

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

// Lúc Admin vừa bắt đăng xuất từng tài khoản (uid -> mốc giờ), để bảng không còn báo "Đang online".
/** @type {Record<string, number>} */
export let rrKickedAt = {};

/**
 * @param {typeof rrKickedAt} v
 */
export function setRrKickedAt(v) { return (rrKickedAt = v); }

// Thông tin tài khoản (vai trò, tên) của bảng Tài khoản khu vực, theo uid (V18.4: thay window.__rrAccountMetaCache).
/** @type {Record<string, { uid: string, role: string, displayName: string, uname: string }>} */
export let rrAccountMetaCache = {};

/**
 * @param {unknown} v
 */
export function setRrAccountMetaCache(v) { return (rrAccountMetaCache = v && typeof v === "object" ? /** @type {typeof rrAccountMetaCache} */ (v) : {}); }
