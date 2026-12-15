// Kho trạng thái của nhóm 02-render-views.js (trạng thái hiển thị).
// Mỗi biến chỉ đổi được qua hàm set... đi kèm (module khác không gán được biến export).
// Module khác import để đọc; muốn đổi thì gọi hàm set... tương ứng (gán thẳng biến import là lỗi của ngôn ngữ).

export let tabHistory = [];
export function setTabHistory(v) { return (tabHistory = v); }

export let showZeroPaymentRows = false;
export function setShowZeroPaymentRows(v) { return (showZeroPaymentRows = v); }

// Bảng I gọn — ẩn các khoản phụ = 0 và cột NV chưa dùng (bấm để hiện lại)
export let showAllOtherRows = false;
export function setShowAllOtherRows(v) { return (showAllOtherRows = v); }

export let showAllStaffCols = false;
export function setShowAllStaffCols(v) { return (showAllStaffCols = v); }

export let fabTouchTimer = null;
export function setFabTouchTimer(v) { return (fabTouchTimer = v); }

// nút "Đã nhận tiền" mở hộp thoại trong trang (không dùng hộp confirm của trình duyệt):
//   - xem từng NV: phải nộp / đã kê / lệch / trạng thái xác nhận / lý do
//   - QL xác nhận thay NV chưa bấm, duyệt lệch, chấp nhận số sửa sau XN
//   - Nhận tiền & khóa sổ (kể cả khi còn NV chưa xác nhận — có cảnh báo)
export let mgrReceiptDay = 0;
export function setMgrReceiptDay(v) { return (mgrReceiptDay = v); }

// TỔNG THÁNG theo KHOẢNG NGÀY (từ ngày – đến ngày). Mặc định lũy kế từ ngày 1 đến hôm nay
// (tháng đang xem là tháng hiện tại), tháng khác mặc định cả tháng. Chọn 1 ngày: Từ = Đến.
export let summaryRangeSel = null; // { mk, from, to } — chỉ giữ cho đúng tháng đang xem
export function setSummaryRangeSel(v) { return (summaryRangeSel = v); }

export let staffReviewTimer = null;
export function setStaffReviewTimer(v) { return (staffReviewTimer = v); }

export let sec2LayoutTimer = null;
export function setSec2LayoutTimer(v) { return (sec2LayoutTimer = v); }

export let sec2ResizeObs = null;
export function setSec2ResizeObs(v) { return (sec2ResizeObs = v); }

export let sec2ObservedEl = null;
export function setSec2ObservedEl(v) { return (sec2ObservedEl = v); }

export let sec2LastW = -1;
export function setSec2LastW(v) { return (sec2LastW = v); }

export let __lastSoftUiTab = null;
export function setLastSoftUiTab(v) { return (__lastSoftUiTab = v); }

// Mở rộng nhóm dòng thanh toán BM / DV (đối tượng dùng chung, sửa thuộc tính trực tiếp).
export let expandPaymentGroups = { bm: false, dv: false };
export function setExpandPaymentGroups(v) { return (expandPaymentGroups = v); }
