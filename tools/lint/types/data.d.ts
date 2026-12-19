// Kiểu dữ liệu chốt tiền (V18.4) — dùng trong JSDoc của module thuần (src/js/modules/pure). Chỉ phục vụ bước kiểm
// tra kiểu (node tools/lint/typecheck.mjs); không có code chạy. Trường "?" là trường chỉ có khi cần (không lưu rỗng).

/** Ô nhân viên của tháng (meta.staff[0..8]). */
interface HniStaff {
  name: string;
  fullName?: string;
  erpCode: string;
  /** Mã ERP đã băm (eh1:...) — đồng bộ không lộ mã gốc. */
  erpHashes?: string[];
  bccs: string;
}

/** NV quầy bấm "Xác nhận đã chốt tiền" (day.staffConfirms[i]). */
interface HniStaffConfirm {
  ts: number;
  time: string;
  who: string;
  sig: string;
  reason?: string;
  diff?: number;
  apTs?: number;
  apBy?: string;
  apSig?: string;
  byMgr?: boolean;
}

/** Quản lý bấm "Đã nhận tiền" (day.mgrReceipt). */
interface HniMgrReceipt { ts: number; time: string; who: string; sig: string; [k: string]: any }

/** Khoản nộp ngân hàng đã nạp để đối chiếu (month.bankDeps.items). */
interface HniBankDep { a: "bm" | "dv"; d: number; t: string; ref: string; amt: number; n?: 1; crm?: 1; desc?: string }

/** Dòng giao dịch ngân hàng của báo cáo chuyển khoản (ckDvReport). */
interface HniBankTxn {
  date: string; counterAcc: string; ref: string; desc: string; amount: number;
  reason?: string; crm?: boolean; manualExcluded?: boolean; excludedBy?: string; excludedAt?: number;
}

/** Dòng Hóa đơn 098. */
interface HniHd098Row { code: string; name: string; price: number; qty: number; amt: number; cat: string; qtyGoc?: number }

/** Một ngày của tháng (createEmptyDay). Trường đồng bộ thêm sau (slotMergedAt...) là tùy chọn. */
interface HniDay {
  vals: Record<string, number[]>;
  staffDenoms: number[][];
  splitBM: number[] | null;
  splitDV: number[] | null;
  nopN1_ERP: number;
  nopN1_DV: number;
  /** V20.1: tiền đã nộp trong ngày (trừ vào tổng công nợ ngày đó); chỉ có khi khác 0 */
  nopDay_ERP?: number;
  nopDay_DV?: number;
  debtOverride: Record<string, number | null>;
  satSubmit: string;
  debtMerge: string;
  autoLocked: number;
  note: string;
  staffNotes: string[];
  locked: boolean;
  staffShifts: string[];
  shiftTimes: Record<string, string>;
  ckClaims: any[][];
  cardPool: any[];
  cardClaims: any[][];
  mgrReceipt: HniMgrReceipt | null;
  staffConfirms: (HniStaffConfirm | null)[];
  cardItems: any[];
  ckDvReport: any;
  sharedReports: Record<string, any>;
  hd098: any;
  bccsCcqItems: any[];
  dayStaffOverrides: Record<string, any>;
  calcLog: Record<string, any>;
  dayLog: any[];
  /** Chỉ có trên máy (không gửi lên Cloud). */
  undoSnapshot?: any;
  /** Lúc gộp lần cuối theo cột NV (đồng bộ). */
  slotMergedAt?: Record<string, number>;
  /** Lúc gộp lần cuối phần dùng chung của ngày. */
  sharedMergedAt?: number;
  [k: string]: any;
}

/** Một tháng (db["YYYY-MM"]). */
interface HniMonth {
  staff: HniStaff[];
  days: Record<string, HniDay>;
  [k: string]: any;
}

/** Người nộp tiền (giấy nộp tiền ngân hàng). */
interface HniDepositor {
  id: string; label?: string; name: string; fullNameVN: string; signName: string; idNo: string; issuedDate: string;
  issuedBy: string; placeVN: string; phone: string; address: string; fullAddressVN: string;
  /** Người nộp do cửa hàng tự thêm (không phải mẫu có sẵn) — gắn khi hiển thị danh sách. */
  isCustom?: boolean;
  /** Đã có đủ CCCD / ngày cấp đã lưu. */
  hasSavedInfo?: boolean;
}

/** Một ô so sánh khi đồng bộ (pure/sync-conflicts.js): ô tiền Bảng I, ô số tờ mệnh giá, hoặc khóa sổ. */
type HniDayCell =
  | { t: "v"; k: string; s: number; from?: number; to?: number; mine?: number; cloud?: number }
  | { t: "d"; s: number; i: number; from?: number; to?: number; mine?: number; cloud?: number }
  | { t: "lock"; from?: number; to?: number; mine?: number; cloud?: number };
