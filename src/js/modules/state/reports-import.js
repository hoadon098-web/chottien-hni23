// Kho trạng thái của nhóm 05-reports-import/ (nạp báo cáo, đối chiếu, tìm kiếm tháng).
// Mỗi biến chỉ đổi được qua hàm set... đi kèm (module khác không gán được biến export).
// Module khác import để đọc; muốn đổi thì gọi hàm set... tương ứng (gán thẳng biến import là lỗi của ngôn ngữ).

/** @type {number | null} */
export let reportAutoImportTimer = null;
/**
 * @param {number | null} v
 */
export function setReportAutoImportTimer(v) { return (reportAutoImportTimer = v); }

export let reportUploadRunning = false;
/**
 * @param {boolean} v
 */
export function setReportUploadRunning(v) { return (reportUploadRunning = v); }

/** @type {{ rows: any[], fileName: string, period: string, totalReport: any, targetMk?: string }} */
export let hd098State = { rows: [], fileName: "", period: "", totalReport: null };
/**
 * @param {any} v
 */
export function setHd098State(v) { return (hd098State = v); }

export let hd098ModalDay = 1;
/**
 * @param {number} v
 */
export function setHd098ModalDay(v) { return (hd098ModalDay = v); }

export let smartUploadTargetDay = 1;
/**
 * @param {number} v
 */
export function setSmartUploadTargetDay(v) { return (smartUploadTargetDay = v); }

export let sharedPullRunning = false;
/**
 * @param {boolean} v
 */
export function setSharedPullRunning(v) { return (sharedPullRunning = v); }

// 1 hộp tổng kết duy nhất khi thả nhiều file báo cáo cùng lúc
export let smartMultiImportRunning = false;
/**
 * @param {boolean} v
 */
export function setSmartMultiImportRunning(v) { return (smartMultiImportRunning = v); }

/** @type {any} */
export let pendingImportState = null;
/**
 * @param {any} v
 */
export function setPendingImportState(v) { return (pendingImportState = v); }

export let lastUploadCommitOutcome = "none";
/**
 * @param {string} v
 */
export function setLastUploadCommitOutcome(v) { return (lastUploadCommitOutcome = v); }

/** @type {any} */
export let pendingManagerReconcileState = null;
/**
 * @param {any} v
 */
export function setPendingManagerReconcileState(v) { return (pendingManagerReconcileState = v); }

/** @type {any} */
export let managerReconcileResolveFn = null;
/**
 * @param {Function | null} v
 */
export function setManagerReconcileResolveFn(v) { return (managerReconcileResolveFn = v); }

/** @type {any} */
export let extraStaffModalResolveFn = null;
/**
 * @param {Function | null} v
 */
export function setExtraStaffModalResolveFn(v) { return (extraStaffModalResolveFn = v); }

/** @type {any} */
export let activeBccsCcqDay = null;
/**
 * @param {any} v
 */
export function setActiveBccsCcqDay(v) { return (activeBccsCcqDay = v); }

/** @type {any} */
export let bccsCcqModalResolveFn = null;
/**
 * @param {Function | null} v
 */
export function setBccsCcqModalResolveFn(v) { return (bccsCcqModalResolveFn = v); }

/** @type {any} */
export let activeCardDetailCtx = null;
/**
 * @param {any} v
 */
export function setActiveCardDetailCtx(v) { return (activeCardDetailCtx = v); }

export let monthSearchCategory = "all";
/**
 * @param {string} v
 */
export function setMonthSearchCategoryValue(v) { return (monthSearchCategory = v); }

/** @type {any[]} */
export let monthSearchLastResults = [];
/**
 * @param {any[]} v
 */
export function setMonthSearchLastResults(v) { return (monthSearchLastResults = v); }

export let monthSearchPresetMode = ""; // "" | "high10m" | "all_notes" | "all_ckdv" | "all_card"
/**
 * @param {string} v
 */
export function setMonthSearchPresetMode(v) { return (monthSearchPresetMode = v); }

/** @type {any} */
export let monthSearchCorpusCache = null; // { key, items }
/**
 * @param {any} v
 */
export function setMonthSearchCorpusCache(v) { return (monthSearchCorpusCache = v); }

/** @type {number | null} */
export let monthSearchDebounceTimer = null;
/**
 * @param {number | null} v
 */
export function setMonthSearchDebounceTimer(v) { return (monthSearchDebounceTimer = v); }

export let monthSearchDisplayLimit = 200;
/**
 * @param {number} v
 */
export function setMonthSearchDisplayLimit(v) { return (monthSearchDisplayLimit = v); }

/** @type {number | null} */
export let cardDetailDebounceTimer = null;
/**
 * @param {number | null} v
 */
export function setCardDetailDebounceTimer(v) { return (cardDetailDebounceTimer = v); }

/** @type {number | null} */
export let ckDvDetailDebounceTimer = null;
/**
 * @param {number | null} v
 */
export function setCkDvDetailDebounceTimer(v) { return (ckDvDetailDebounceTimer = v); }

/** @type {number | null} */
export let cardPickDebounceTimer = null;
/**
 * @param {number | null} v
 */
export function setCardPickDebounceTimer(v) { return (cardPickDebounceTimer = v); }

/** @type {any} */
export let activeCkDvDetailDay = null;
/**
 * @param {any} v
 */
export function setActiveCkDvDetailDay(v) { return (activeCkDvDetailDay = v); }

/** @type {any} */
export let cardPickCtx = null; // { dayNum, onlyPending, onlyUnassigned }
/**
 * @param {any} v
 */
export function setCardPickCtx(v) { return (cardPickCtx = v); }

export let ckDvOnlyUnclaimedFilter = false;
/**
 * @param {boolean} v
 */
export function setCkDvOnlyUnclaimedFilter(v) { return (ckDvOnlyUnclaimedFilter = !!v); }

/** @type {any[]} */
export let bankRecPendingFiles = []; // các file vừa đọc, chờ Quản lý bấm Lưu
/**
 * @param {any[]} v
 */
export function setBankRecPendingFiles(v) { return (bankRecPendingFiles = v); }

/** @type {any} */
export let cardRecData = null; // { files: [], y, mo, rows: [...], fileTotal, otherMonth, unknownTypes }
/**
 * @param {any} v
 */
export function setCardRecData(v) { return (cardRecData = v); }

// Đang chạy "Nhập NV mới" (chặn bấm 2 lần) — V18.4: thay thuộc tính confirmExtraStaffImport._busy.
export let extraStaffImportBusy = false;
/**
 * @param {boolean} v
 */
export function setExtraStaffImportBusy(v) { return (extraStaffImportBusy = !!v); }
