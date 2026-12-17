// Kho trạng thái của nhóm 05-reports-import/ (nạp báo cáo, đối chiếu, tìm kiếm tháng).
// Mỗi biến chỉ đổi được qua hàm set... đi kèm (module khác không gán được biến export).
// Module khác import để đọc; muốn đổi thì gọi hàm set... tương ứng (gán thẳng biến import là lỗi của ngôn ngữ).

export let reportAutoImportTimer = null;
export function setReportAutoImportTimer(v) { return (reportAutoImportTimer = v); }

export let reportUploadRunning = false;
export function setReportUploadRunning(v) { return (reportUploadRunning = v); }

export let hd098State = { rows: [], fileName: "", period: "", totalReport: null };
export function setHd098State(v) { return (hd098State = v); }

export let hd098ModalDay = 1;
export function setHd098ModalDay(v) { return (hd098ModalDay = v); }

export let smartUploadTargetDay = 1;
export function setSmartUploadTargetDay(v) { return (smartUploadTargetDay = v); }

export let sharedPullRunning = false;
export function setSharedPullRunning(v) { return (sharedPullRunning = v); }

// 1 hộp tổng kết duy nhất khi thả nhiều file báo cáo cùng lúc
export let smartMultiImportRunning = false;
export function setSmartMultiImportRunning(v) { return (smartMultiImportRunning = v); }

export let pendingImportState = null;
export function setPendingImportState(v) { return (pendingImportState = v); }

export let lastUploadCommitOutcome = "none";
export function setLastUploadCommitOutcome(v) { return (lastUploadCommitOutcome = v); }

export let pendingManagerReconcileState = null;
export function setPendingManagerReconcileState(v) { return (pendingManagerReconcileState = v); }

export let managerReconcileResolveFn = null;
export function setManagerReconcileResolveFn(v) { return (managerReconcileResolveFn = v); }

export let extraStaffModalResolveFn = null;
export function setExtraStaffModalResolveFn(v) { return (extraStaffModalResolveFn = v); }

export let activeBccsCcqDay = null;
export function setActiveBccsCcqDay(v) { return (activeBccsCcqDay = v); }

export let bccsCcqModalResolveFn = null;
export function setBccsCcqModalResolveFn(v) { return (bccsCcqModalResolveFn = v); }

export let activeCardDetailCtx = null;
export function setActiveCardDetailCtx(v) { return (activeCardDetailCtx = v); }

export let monthSearchCategory = "all";
export function setMonthSearchCategoryValue(v) { return (monthSearchCategory = v); }

export let monthSearchLastResults = [];
export function setMonthSearchLastResults(v) { return (monthSearchLastResults = v); }

export let monthSearchPresetMode = ""; // "" | "high10m" | "all_notes" | "all_ckdv" | "all_card"
export function setMonthSearchPresetMode(v) { return (monthSearchPresetMode = v); }

export let monthSearchCorpusCache = null; // { key, items }
export function setMonthSearchCorpusCache(v) { return (monthSearchCorpusCache = v); }

export let monthSearchDebounceTimer = null;
export function setMonthSearchDebounceTimer(v) { return (monthSearchDebounceTimer = v); }

export let monthSearchDisplayLimit = 200;
export function setMonthSearchDisplayLimit(v) { return (monthSearchDisplayLimit = v); }

export let cardDetailDebounceTimer = null;
export function setCardDetailDebounceTimer(v) { return (cardDetailDebounceTimer = v); }

export let ckDvDetailDebounceTimer = null;
export function setCkDvDetailDebounceTimer(v) { return (ckDvDetailDebounceTimer = v); }

export let cardPickDebounceTimer = null;
export function setCardPickDebounceTimer(v) { return (cardPickDebounceTimer = v); }

export let activeCkDvDetailDay = null;
export function setActiveCkDvDetailDay(v) { return (activeCkDvDetailDay = v); }

export let cardPickCtx = null; // { dayNum, onlyPending, onlyUnassigned }
export function setCardPickCtx(v) { return (cardPickCtx = v); }

export let ckDvOnlyUnclaimedFilter = false;
export function setCkDvOnlyUnclaimedFilter(v) { return (ckDvOnlyUnclaimedFilter = !!v); }

export let bankRecPendingFiles = []; // các file vừa đọc, chờ Quản lý bấm Lưu
export function setBankRecPendingFiles(v) { return (bankRecPendingFiles = v); }

export let cardRecData = null; // { files: [], y, mo, rows: [...], fileTotal, otherMonth, unknownTypes }
export function setCardRecData(v) { return (cardRecData = v); }

// Đang chạy "Nhập NV mới" (chặn bấm 2 lần) — V18.4: thay thuộc tính confirmExtraStaffImport._busy.
export let extraStaffImportBusy = false;
export function setExtraStaffImportBusy(v) { return (extraStaffImportBusy = !!v); }
