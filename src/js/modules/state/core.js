// Kho trạng thái của nhóm 01-core-dialogs-state.js (dữ liệu app, tháng/ngày đang xem, lưu IndexedDB).
// Mỗi biến chỉ đổi được qua hàm set... đi kèm (module khác không gán được biến export).
// Module khác import để đọc; muốn đổi thì gọi hàm set... tương ứng (gán thẳng biến import là lỗi của ngôn ngữ).

import { vnDateParts } from "../pure/format-vn.js";

export let clientErrCount = 0;
export function setClientErrCount(v) { return (clientErrCount = v); }

export let db;
export function setDb(v) { return (db = v); }

const _vnBoot = vnDateParts();

export let currentMonth = _vnBoot.month;
export function setCurrentMonth(v) { return (currentMonth = v); }

export let currentYear = _vnBoot.year;
export function setCurrentYear(v) { return (currentYear = v); }

export let currentTab = "day-" + _vnBoot.day;
export function setCurrentTab(v) { return (currentTab = v); }

export let uploadContext = { day: 1, type: "erp" };
export function setUploadContext(v) { return (uploadContext = v); }

export let _hniIdbConnPromise = null;
export function setHniIdbConnPromise(v) { return (_hniIdbConnPromise = v); }

export let _hniIdbReady = false;
export function setHniIdbReady(v) { return (_hniIdbReady = v); }

export let _hniIdbAvailable = typeof indexedDB !== "undefined" && indexedDB !== null;
export function setHniIdbAvailable(v) { return (_hniIdbAvailable = v); }

export let _hniIdbLastWritePromise = Promise.resolve(true);
export function setHniIdbLastWritePromise(v) { return (_hniIdbLastWritePromise = v); }

export let _hniIdbLastPersistTs = 0;
export function setHniIdbLastPersistTs(v) { return (_hniIdbLastPersistTs = v); }

export let dbDataRevision = 1;
export function setDbDataRevision(v) { return (dbDataRevision = v); }

export let calcDayRenderCache = null;
export function setCalcDayRenderCache(v) { return (calcDayRenderCache = v); }

export let secCollapseDayKey = "";
export function setSecCollapseDayKey(v) { return (secCollapseDayKey = v); }

export let clientErrQueue = [];
export function setClientErrQueue(v) { return (clientErrQueue = v); }

export let clientErrSeen = new Set();
export function setClientErrSeen(v) { return (clientErrSeen = v); }

export let cloudPendingDirtyKeys = new Set();
export function setCloudPendingDirtyKeys(v) { return (cloudPendingDirtyKeys = v); }

// bộ nhớ đệm theo từng lần gọi có optCtx (tháng khác / góc nhìn NV). Trước đây không đệm nên chuỗi ngày nghỉ dài
// (Tết) làm calcDay gọi đệ quy lặp lại theo cấp số nhân. Mỗi lần gọi ngoài tạo optCtx mới nên không dùng nhầm số cũ.
export let _calcDayCtxCache = new WeakMap();
export function setCalcDayCtxCache(v) { return (_calcDayCtxCache = v); }

// KHÔNG nhớ trạng thái nữa — mỗi lần mở web, mục II & III luôn ở dạng thu nhỏ
export let secCollapseMem = { sec2: true, sec3: true };
export function setSecCollapseMem(v) { return (secCollapseMem = v); }
