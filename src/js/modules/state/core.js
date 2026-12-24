// Kho trạng thái của nhóm 01-core-dialogs-state.js (dữ liệu app, tháng/ngày đang xem, lưu IndexedDB).
// Mỗi biến chỉ đổi được qua hàm set... đi kèm (module khác không gán được biến export).
// Module khác import để đọc; muốn đổi thì gọi hàm set... tương ứng (gán thẳng biến import là lỗi của ngôn ngữ).

import { vnDateParts } from "../pure/format-vn.js";

export let clientErrCount = 0;
/**
 * @param {typeof clientErrCount} v
 */
export function setClientErrCount(v) { return (clientErrCount = v); }

/** @type {HniDb} */
export let db;
/**
 * @param {typeof db} v
 */
export function setDb(v) { return (db = v); }

const _vnBoot = vnDateParts();

export let currentMonth = _vnBoot.month;
/**
 * @param {typeof currentMonth} v
 */
export function setCurrentMonth(v) { return (currentMonth = v); }

export let currentYear = _vnBoot.year;
/**
 * @param {typeof currentYear} v
 */
export function setCurrentYear(v) { return (currentYear = v); }

export let currentTab = "day-" + _vnBoot.day;
/**
 * @param {typeof currentTab} v
 */
export function setCurrentTab(v) { return (currentTab = v); }

/** @type {HniUploadContext} */
export let uploadContext = { day: 1, type: "erp" };
/**
 * @param {typeof uploadContext} v
 */
export function setUploadContext(v) { return (uploadContext = v); }

/** @type {Promise<IDBDatabase | null> | null} */
export let _hniIdbConnPromise = null;
/**
 * @param {typeof _hniIdbConnPromise} v
 */
export function setHniIdbConnPromise(v) { return (_hniIdbConnPromise = v); }

export let _hniIdbReady = false;
/**
 * @param {typeof _hniIdbReady} v
 */
export function setHniIdbReady(v) { return (_hniIdbReady = v); }

export let _hniIdbAvailable = typeof indexedDB !== "undefined" && indexedDB !== null;
/**
 * @param {typeof _hniIdbAvailable} v
 */
export function setHniIdbAvailable(v) { return (_hniIdbAvailable = v); }

export let _hniIdbLastWritePromise = Promise.resolve(true);
/**
 * @param {typeof _hniIdbLastWritePromise} v
 */
export function setHniIdbLastWritePromise(v) { return (_hniIdbLastWritePromise = v); }

export let _hniIdbLastPersistTs = 0;
/**
 * @param {typeof _hniIdbLastPersistTs} v
 */
export function setHniIdbLastPersistTs(v) { return (_hniIdbLastPersistTs = v); }

export let dbDataRevision = 1;
/**
 * @param {typeof dbDataRevision} v
 */
export function setDbDataRevision(v) { return (dbDataRevision = v); }

/** @type {Record<string, HniDayCalc> | null} */
export let calcDayRenderCache = null;
/**
 * @param {typeof calcDayRenderCache} v
 */
export function setCalcDayRenderCache(v) { return (calcDayRenderCache = v); }

export let secCollapseDayKey = "";
/**
 * @param {typeof secCollapseDayKey} v
 */
export function setSecCollapseDayKey(v) { return (secCollapseDayKey = v); }

/** @type {any[]} */
export let clientErrQueue = [];
/**
 * @param {typeof clientErrQueue} v
 */
export function setClientErrQueue(v) { return (clientErrQueue = v); }

export let clientErrSeen = new Set();
/**
 * @param {typeof clientErrSeen} v
 */
export function setClientErrSeen(v) { return (clientErrSeen = v); }

export let cloudPendingDirtyKeys = new Set();
/**
 * @param {typeof cloudPendingDirtyKeys} v
 */
export function setCloudPendingDirtyKeys(v) { return (cloudPendingDirtyKeys = v); }

// bộ nhớ đệm theo từng lần gọi có optCtx (tháng khác / góc nhìn NV). Trước đây không đệm nên chuỗi ngày nghỉ dài
// (Tết) làm calcDay gọi đệ quy lặp lại theo cấp số nhân. Mỗi lần gọi ngoài tạo optCtx mới nên không dùng nhầm số cũ.
export let _calcDayCtxCache = new WeakMap();
/**
 * @param {typeof _calcDayCtxCache} v
 */
export function setCalcDayCtxCache(v) { return (_calcDayCtxCache = v); }

// KHÔNG nhớ trạng thái nữa — mỗi lần mở web, mục II & III luôn ở dạng thu nhỏ
export let secCollapseMem = { sec2: true, sec3: true };
/**
 * @param {typeof secCollapseMem} v
 */
export function setSecCollapseMem(v) { return (secCollapseMem = v); }

/** @type {number | null} */
export let clientErrFlushTimer = null;

/**
 * @param {typeof clientErrFlushTimer} v
 */
export function setClientErrFlushTimer(v) { return (clientErrFlushTimer = v); }

/** @type {ResizeObserver | null} */
export let sec2ResizeObs = null;

/**
 * @param {typeof sec2ResizeObs} v
 */
export function setSec2ResizeObs(v) { return (sec2ResizeObs = v); }

/** @type {Element | null} */
export let sec2ObservedEl = null;

/**
 * @param {typeof sec2ObservedEl} v
 */
export function setSec2ObservedEl(v) { return (sec2ObservedEl = v); }

export let sec2LastW = -1;

/**
 * @param {typeof sec2LastW} v
 */
export function setSec2LastW(v) { return (sec2LastW = v); }

/** @type {(() => unknown) | null} */
export let pendingCloudPwCallback = null;

/**
 * @param {typeof pendingCloudPwCallback} v
 */
export function setPendingCloudPwCallback(v) { return (pendingCloudPwCallback = v); }

export let pendingCloudPwAllowSession = true;

/**
 * @param {typeof pendingCloudPwAllowSession} v
 */
export function setPendingCloudPwAllowSession(v) { return (pendingCloudPwAllowSession = v); }

/** @type {string | null} */
export let pendingFocusFid = null;

/**
 * @param {typeof pendingFocusFid} v
 */
export function setPendingFocusFid(v) { return (pendingFocusFid = v); }

export let deferRenderForBtn = false;

/**
 * @param {typeof deferRenderForBtn} v
 */
export function setDeferRenderForBtn(v) { return (deferRenderForBtn = v); }

// UID của phiên đã cất số chưa gửi (tránh cất 2 lần khi chính app gọi đăng xuất).
export let staffRescueHandledUid = "";
/**
 * @param {typeof staffRescueHandledUid} v
 */
export function setStaffRescueHandledUid(v) { return (staffRescueHandledUid = v); }
