// Kho trạng thái của nhóm 05-reports-import/ (nạp báo cáo, đối chiếu, tìm kiếm tháng).
// Mỗi biến chỉ đổi được qua hàm set... đi kèm (module khác không gán được biến export).
// Module khác import để đọc; muốn đổi thì gọi hàm set... tương ứng (gán thẳng biến import là lỗi của ngôn ngữ).

/** @type {number | null} */
export let reportAutoImportTimer = null;
/**
 * @param {typeof reportAutoImportTimer} v
 */
export function setReportAutoImportTimer(v) { return (reportAutoImportTimer = v); }

export let reportUploadRunning = false;
/**
 * @param {typeof reportUploadRunning} v
 */
export function setReportUploadRunning(v) { return (reportUploadRunning = v); }

/** @type {{ rows: any[], fileName: string, period: string, totalReport: number | null, targetMk?: string }} */
export let hd098State = { rows: [], fileName: "", period: "", totalReport: null };
/**
 * @param {typeof hd098State} v
 */
export function setHd098State(v) { return (hd098State = v); }

export let hd098ModalDay = 1;
/**
 * @param {typeof hd098ModalDay} v
 */
export function setHd098ModalDay(v) { return (hd098ModalDay = v); }

export let smartUploadTargetDay = 1;
/**
 * @param {typeof smartUploadTargetDay} v
 */
export function setSmartUploadTargetDay(v) { return (smartUploadTargetDay = v); }

export let sharedPullRunning = false;
/**
 * @param {typeof sharedPullRunning} v
 */
export function setSharedPullRunning(v) { return (sharedPullRunning = v); }

// 1 hộp tổng kết duy nhất khi thả nhiều file báo cáo cùng lúc
export let smartMultiImportRunning = false;
/**
 * @param {typeof smartMultiImportRunning} v
 */
export function setSmartMultiImportRunning(v) { return (smartMultiImportRunning = v); }

// V28.2: lượt đối soát ngày đã khóa sổ đang chạy (reports-import/18-locked-day-reconcile.js)
/** @type {{ mk: string, day: number, opened: boolean, note: { status: string, text: string, msgs: string[] } | null } | null} */
export let lockedReconcile = null;
/**
 * @param {typeof lockedReconcile} v
 */
export function setLockedReconcile(v) { return (lockedReconcile = v); }

/** @type {any} */
export let pendingImportState = null;
/**
 * @param {typeof pendingImportState} v
 */
export function setPendingImportState(v) { return (pendingImportState = v); }

export let lastUploadCommitOutcome = "none";
/**
 * @param {typeof lastUploadCommitOutcome} v
 */
export function setLastUploadCommitOutcome(v) { return (lastUploadCommitOutcome = v); }

/** @type {any} */
export let pendingManagerReconcileState = null;
/**
 * @param {typeof pendingManagerReconcileState} v
 */
export function setPendingManagerReconcileState(v) { return (pendingManagerReconcileState = v); }

/** @type {unknown} */
export let managerReconcileResolveFn = null;
/**
 * @param {typeof managerReconcileResolveFn} v
 */
export function setManagerReconcileResolveFn(v) { return (managerReconcileResolveFn = v); }

/** @type {unknown} */
export let extraStaffModalResolveFn = null;
/**
 * @param {typeof extraStaffModalResolveFn} v
 */
export function setExtraStaffModalResolveFn(v) { return (extraStaffModalResolveFn = v); }

/** @type {number | null} */
export let activeBccsCcqDay = null;
/**
 * @param {typeof activeBccsCcqDay} v
 */
export function setActiveBccsCcqDay(v) { return (activeBccsCcqDay = v); }

/** @type {unknown} */
export let bccsCcqModalResolveFn = null;
/**
 * @param {typeof bccsCcqModalResolveFn} v
 */
export function setBccsCcqModalResolveFn(v) { return (bccsCcqModalResolveFn = v); }

/** @type {any} */
export let activeCardDetailCtx = null;
/**
 * @param {typeof activeCardDetailCtx} v
 */
export function setActiveCardDetailCtx(v) { return (activeCardDetailCtx = v); }

export let monthSearchCategory = "all";
/**
 * @param {typeof monthSearchCategory} v
 */
export function setMonthSearchCategoryValue(v) { return (monthSearchCategory = v); }

/** @type {HniSearchRow[]} */
export let monthSearchLastResults = [];
/**
 * @param {typeof monthSearchLastResults} v
 */
export function setMonthSearchLastResults(v) { return (monthSearchLastResults = v); }

export let monthSearchPresetMode = ""; // "" | "high10m" | "all_notes" | "all_ckdv" | "all_card"
/**
 * @param {typeof monthSearchPresetMode} v
 */
export function setMonthSearchPresetMode(v) { return (monthSearchPresetMode = v); }

/** @type {{ key: string, items: any[] } | null} */
export let monthSearchCorpusCache = null; // { key, items }
/**
 * @param {typeof monthSearchCorpusCache} v
 */
export function setMonthSearchCorpusCache(v) { return (monthSearchCorpusCache = v); }

/** @type {number | null} */
export let monthSearchDebounceTimer = null;
/**
 * @param {typeof monthSearchDebounceTimer} v
 */
export function setMonthSearchDebounceTimer(v) { return (monthSearchDebounceTimer = v); }

export let monthSearchDisplayLimit = 200;
/**
 * @param {typeof monthSearchDisplayLimit} v
 */
export function setMonthSearchDisplayLimit(v) { return (monthSearchDisplayLimit = v); }

/** @type {number | null} */
export let cardDetailDebounceTimer = null;
/**
 * @param {typeof cardDetailDebounceTimer} v
 */
export function setCardDetailDebounceTimer(v) { return (cardDetailDebounceTimer = v); }

/** @type {number | null} */
export let ckDvDetailDebounceTimer = null;
/**
 * @param {typeof ckDvDetailDebounceTimer} v
 */
export function setCkDvDetailDebounceTimer(v) { return (ckDvDetailDebounceTimer = v); }

/** @type {number | null} */
export let cardPickDebounceTimer = null;
/**
 * @param {typeof cardPickDebounceTimer} v
 */
export function setCardPickDebounceTimer(v) { return (cardPickDebounceTimer = v); }

/** @type {number | null} */
export let activeCkDvDetailDay = null;
/**
 * @param {typeof activeCkDvDetailDay} v
 */
export function setActiveCkDvDetailDay(v) { return (activeCkDvDetailDay = v); }

/** @type {{ dayNum: number, onlyPending?: boolean, onlyUnassigned?: boolean, targetMk?: string } | null} */
export let cardPickCtx = null; // { dayNum, onlyPending, onlyUnassigned }
/**
 * @param {typeof cardPickCtx} v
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
 * @param {typeof bankRecPendingFiles} v
 */
export function setBankRecPendingFiles(v) { return (bankRecPendingFiles = v); }

/** @type {any} */
export let cardRecData = null; // { files: [], y, mo, rows: [...], fileTotal, otherMonth, unknownTypes }
/**
 * @param {typeof cardRecData} v
 */
export function setCardRecData(v) { return (cardRecData = v); }

// Đang chạy "Nhập NV mới" (chặn bấm 2 lần) — V18.4: thay thuộc tính confirmExtraStaffImport._busy.
export let extraStaffImportBusy = false;
/**
 * @param {boolean} v
 */
export function setExtraStaffImportBusy(v) { return (extraStaffImportBusy = !!v); }
