// Hằng số dùng chung của app (mệnh giá, dòng báo cáo, khóa hợp lệ, giới hạn). Module thuần: không đọc trạng thái app, không chạm giao diện.

export const DENOMS = [500000, 200000, 100000, 50000, 20000, 10000, 5000, 2000, 1000];

export const BM_ROWS = [
  { key: "erp", label: "ERP (Bán máy)", sign: 1 },
  { key: "mb_qr_code", label: "MB QR Code", sign: -1 },
  { key: "onepay", label: "ONEPAY", sign: -1 },
  { key: "payoo", label: "Payoo", sign: -1 },
  { key: "vnpay", label: "VNPay", sign: -1 },
  { key: "tragop_payoo_online", label: "Trả góp Payoo Online", sign: -1 },
  { key: "vnp_online", label: "VNP-ONLINE", sign: -1 },
  { key: "kredivo_online", label: "Kredivo Online", sign: -1 },
  { key: "voucher", label: "Thanh toán bằng voucher", sign: -1 },
  { key: "momo_online", label: "MoMo Online", sign: -1 },
  { key: "mb_qr_online", label: "MB QR Code - Online", sign: -1 },
  { key: "mb_qr_dv", label: "MB QR Code dịch vụ", sign: -1 },
  { key: "ck_nh_online", label: "Chuyển khoản NH online", sign: -1 },
  { key: "tragop_taichinh", label: "Trả Góp Tài Chính", sign: -1 },
  { key: "thukhac_erp", label: "Thu khác ERP", sign: 1 },
  { key: "giamtru_erp", label: "Giảm trừ tiền ERP", sign: -1 }
];

export const DV_ROWS = [
  // thứ tự hiển thị mục Dịch vụ (DV 098) theo yêu cầu; đổi tên "CMGS" -> "Chuyển mạng giữ số" (giữ nguyên key "cmgs")
  { key: "dv098", label: "DV 098", sign: 1 },
  { key: "bank", label: "Bank (BankPlus)", sign: 1 },
  { key: "cuoc", label: "Cước", sign: 1 },
  { key: "cuoc_truoc", label: "Cước đóng trước", sign: 1 },
  { key: "cmgs", label: "Chuyển mạng giữ số", sign: 1 },
  { key: "sim_online", label: "Sim đã thanh toán", sign: -1 },
  { key: "giamtru_dv", label: "Giảm trừ tiền dịch vụ", sign: -1 },
  { key: "thukhac_dv", label: "Thu khác dịch vụ", sign: 1 },
  { key: "ck_dv", label: "Chuyển khoản dịch vụ", sign: -1 }
];

// giao diện Quản lý chỉ luôn hiện các dòng DV này; các dòng khác (Cước, Cước đóng trước, Chuyển mạng giữ số,
// Sim đã thanh toán, Giảm trừ tiền dịch vụ, Thu khác dịch vụ) gom vào "Khoản khác" và chỉ hiện khi có NV phát sinh số.
export const DV_MANAGER_ALWAYS_SHOW_KEYS = new Set(["bank", "ck_dv"]);

// KHÔNG ghi cứng Mã ERP / User BCCS trong mã nguồn (tránh lộ trên Web & tránh mạo danh khi xác nhận Mã NV).
// Danh sách nhân sự thật được lưu trong cấu hình từng tháng (đã đồng bộ Cloud) — tháng mới tự kế thừa từ tháng trước.
/** @type {HniStaff[]} */
export const DEFAULT_STAFF = [
  { name: "NV1", erpCode: "", bccs: "" },
  { name: "NV2", erpCode: "", bccs: "" },
  { name: "NV3", erpCode: "", bccs: "" },
  { name: "NV4", erpCode: "", bccs: "" },
  { name: "NV5", erpCode: "", bccs: "" },
  { name: "NV6", erpCode: "", bccs: "" },
  { name: "NV7", erpCode: "", bccs: "" },
  { name: "NV8", erpCode: "", bccs: "" },
  { name: "NV9", erpCode: "", bccs: "" }
];

export const CARD_RULES = [
  { key: "mb_qr_code", label: "MB QR Code", keywords: ["mb qr code", "mbqr"] },
  { key: "onepay", label: "ONEPAY", keywords: ["onepay"] },
  { key: "payoo", label: "Payoo", keywords: ["payoo"] },
  { key: "vnpay", label: "VNPay", keywords: ["vnpay"] },
  { key: "tragop_payoo_online", label: "Trả góp Payoo Online", keywords: ["trả góp payoo online"] },
  { key: "vnp_online", label: "VNP-ONLINE", keywords: ["vnp-online", "vnp online"] },
  { key: "kredivo_online", label: "Kredivo Online", keywords: ["kredivo online", "kredivo"] },
  { key: "voucher", label: "Thanh toán bằng voucher", keywords: ["thanh toán bằng voucher", "voucher"] },
  { key: "momo_online", label: "MoMo Online", keywords: ["momo online", "momo"] },
  { key: "mb_qr_online", label: "MB QR Code - Online", keywords: ["mb qr code - online"] },
  { key: "mb_qr_dv", label: "MB QR Code dịch vụ", keywords: ["mb qr code dịch vụ"] },
  { key: "ck_nh_online", label: "Chuyển khoản NH online", keywords: ["chuyển khoản nh online"] }
];

// nhật ký mỗi ngày giữ 80 dòng gần nhất (trước 25 dòng: ngày nhiều thao tác bị mất các dòng đầu ngày).
export const DAY_LOG_MAX = 80;

export const UNSAFE_OBJ_KEYS = new Set(["__proto__", "constructor", "prototype"]);

export const VALID_CARD_KEYS_SET = new Set(CARD_RULES.map(r => r.key));

export const VALID_ALL_ROW_KEYS_SET = new Set([...BM_ROWS, ...DV_ROWS].map(r => r.key));

export const MAX_MONEY_ABS = 1000000000000; // 1.000 tỷ VNĐ — chống số tràn / NaN / Infinity

export const BANK_DEP_MAX_ITEMS = 400; // nâng từ 300; vượt mức thì báo rõ số khoản bị bỏ (trước đây cắt bớt không báo)

// Báo cáo nạp 1 lần dùng chung cả ca (ERP / BCCS2 / Thẻ) — NV khác bấm "Lấy dữ liệu chốt của tôi"
export const SHARED_REPORT_TYPES = ["erp", "bccs", "card"];

export const SHARED_REPORT_TEXT_CAP = 120000;

export const SHARED_REPORT_TOTAL_CAP = 260000;

// Báo cáo chung quá 15 phút -> không cho lấy, phải nạp báo cáo mới
export const SHARED_REPORT_MAX_AGE_MS = 15 * 60 * 1000;

// Ngày lễ cố định (dương lịch) ngân hàng nghỉ: { tháng: [ngày] }. Tết Âm lịch, Giỗ Tổ đổi theo năm nên vẫn nhập tay.
/** @type {Record<number, number[]>} */
export const BANK_FIXED_HOLIDAYS = { 1: [1], 4: [30], 5: [1], 9: [2] };
