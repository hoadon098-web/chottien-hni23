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
  /** Tên chỉ dùng cho riêng ngày này (dayStaffOverrides). */
  isDayTemp?: boolean;
  baseSlotName?: string;
}

/** NV quầy bấm "Xác nhận đã chốt tiền" (day.staffConfirms[i]). */
interface HniStaffConfirm {
  ts: number;
  time: string;
  who: string;
  sig: string;
  reason?: string;
  diff?: number;
  chot?: number;
  nop?: number;
  apTs?: number;
  apBy?: string;
  apSig?: string;
  byMgr?: boolean;
  /** V25.0: Quản lý đổi khoản của NV sau khi NV đã chốt, mỗi dòng một việc. */
  mgrNote?: string;
}

/** Quản lý bấm "Đã nhận tiền" (day.mgrReceipt). */
interface HniMgrReceipt { ts: number; time: string; who: string; sig: string; [k: string]: any }

/** Khoản nộp ngân hàng đã nạp để đối chiếu (month.bankDeps.items). */
interface HniBankDeps { items: HniBankDep[]; cov: Record<string, number>; rng?: Record<string, Array<[number, number]>>; files?: string[]; at?: number }
interface HniBankDep { a: "bm" | "dv"; d: number; t: string; ref: string; amt: number; n?: 1; crm?: 1; desc?: string }

/** Dòng giao dịch ngân hàng của báo cáo chuyển khoản (ckDvReport). */
interface HniBankTxn {
  date: string; counterAcc: string; ref: string; desc: string; amount: number;
  reason?: string; crm?: boolean; manualExcluded?: boolean; excludedBy?: string; excludedAt?: number;
}

/** Dòng Hóa đơn 098. */
interface HniHd098Row { code: string; name: string; price: number; qty: number; amt: number; cat: string; qtyGoc?: number }

/** Trạng thái khi quét các dòng Hóa đơn 098. */
interface HniHd098ScanCtx {
  catOrder: string[];
  cleanHdrNorm: (s: string) => string;
  col: { code: number; name: number; qty: number; price: number; amt: number; };
  evalTargetReturn: (hdrIdx: number, nextIsSubCat: boolean, targetAmt: number) => boolean;
  groups: Map<string, HniHd098Row>;
  hIdx: number;
  hasDvParent: boolean;
  isKnownSiblingLevel2: (tClean: string) => boolean;
  isStaffBlockBoundaryRow: (r: string[], first: string, tClean: string) => boolean;
  norm: (s: string) => string;
  resetDvBlock: () => void;
  rowsArr: string[][];
  curCat: string;
  dvAllHaveSubtotal: boolean;
  dvHasSubtotal: boolean;
  dvSeenAmt: number;
  dvSeenItems: number;
  dvSubcatHasNumAmt: boolean | null;
  dvTargetAmt: number | null;
  dvTotal: number;
  parent: string;
  staffTargetAmt: number | null;
  totalReport: number | null;
}

/** Khoản thẻ / khoản thu của một NV (day.cardItems). `key` là dòng của Bảng I (the, bs_the...). */
interface HniCardItem {
  id: string; key: string; staffIdx: number; amount: number; detail?: string;
  /** Mã tạm sinh từ dữ liệu bản cũ (chưa có id). */
  _wasLegacy?: boolean;
  _legacyId?: string;
  [k: string]: unknown;
}

/** Khoản thẻ dùng chung của ngày (day.cardPool); owner = -1 khi chưa biết NV. */
interface HniCardPoolItem { id: string; key: string; owner: number; ownerName: string; amount: number; detail?: string; _legacyId?: string }

/** Khoản thẻ NV khác lên hộ mà NV này xin nhận (day.cardClaims[i]). */
interface HniCardClaim { id: string; from: number; ts: number }

/** Khoản CCQ / BCCS chờ gán (day.bccsCcqItems). */
interface HniCcqItem {
  id: string; status: string; amount: number; assignedStaffIdx?: number | null; hintStaffIdx?: number | null;
  key?: string; label?: string; detail?: string; ts?: number;
  /** Bản cũ: đã áp dụng (nay dùng status === "applied"). */
  applied?: boolean;
}

/** Báo cáo chuyển khoản dịch vụ của ngày (day.ckDvReport). */
interface HniCkDvReport {
  total: number; count: number; fileName: string; uploadedAt: number; items: HniBankTxn[];
  excludedItems?: HniBankTxn[]; excludedTotal?: number; pruned?: boolean; repId?: string; pTx?: any;
  [k: string]: any;
}

/** Một dòng nhật ký của ngày (day.dayLog). */
interface HniDayLogEntry { ts: number; time: string; who: string; msg: string; [k: string]: any }

/** Hóa đơn 098 của ngày (day.hd098). */
interface HniHd098 { rows: HniHd098Row[]; [k: string]: any }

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
  /** V30.4: số tờ đã mang đi nộp trong ngày (9 mệnh giá) do Quản lý nhập; không có = lấy theo Ca 1 */
  nopDay_Den?: number[];
  debtOverride: Record<string, number | null>;
  satSubmit: string;
  debtMerge: string;
  autoLocked: number;
  note: string;
  staffNotes: string[];
  locked: boolean;
  staffShifts: string[];
  shiftTimes: Record<string, string>;
  ckClaims: string[][];
  cardPool: HniCardPoolItem[];
  cardClaims: HniCardClaim[][];
  mgrReceipt: HniMgrReceipt | null;
  staffConfirms: (HniStaffConfirm | null)[];
  cardItems: HniCardItem[];
  ckDvReport: HniCkDvReport | null;
  sharedReports: Record<string, any>;
  hd098: HniHd098 | null;
  bccsCcqItems: HniCcqItem[];
  dayStaffOverrides: Record<string, any>;
  calcLog: Record<string, any>;
  dayLog: HniDayLogEntry[];
  /** Chỉ có trên máy (không gửi lên Cloud). */
  undoSnapshot?: any;
  /** Lúc gộp lần cuối theo cột NV (đồng bộ). */
  slotMergedAt?: Record<string, number>;
  /** Lúc gộp lần cuối phần dùng chung của ngày. */
  sharedMergedAt?: number;
  [k: string]: any;
}

/** Bản nháp của ngày trước lần nạp báo cáo; `after` là chữ ký từng phần ngay sau khi nạp. */
interface HniDayUndoSnapshot extends Partial<HniDay> { label?: string; savedAt?: number; after?: Record<string, string> }

/** Một tháng (db["YYYY-MM"]). */
interface HniMonth {
  staff: HniStaff[];
  days: Record<string, HniDay>;
  defaultSatSubmit?: string;
  depositorKey?: string;
  prevERP?: number;
  prevDV?: number;
  holidays?: number[];
  mergeFrom?: number;
  mergeTo?: number;
  mergeSplitBM?: number[] | null;
  mergeSplitDV?: number[] | null;
  [k: string]: any;
}

/** Toàn bộ dữ liệu app: khóa "YYYY-MM" là tháng. */
type HniDb = Record<string, HniMonth>;

/** Tính cho tháng khác tháng đang xem. */
interface HniMonthCtx { m: HniMonth; year: number; month: number }

/** Thông tin lịch của một ngày (getDayMeta). */
interface HniDayMeta {
  valid: boolean; dowText: string; isHoliday: boolean; isSat: boolean; isSun: boolean; isOff: boolean;
  dateStr?: string; satChoice?: string;
}

interface HniDebtSet<T> { n1_erp: T; n1_dv: T; n2_erp: T; n2_dv: T }

/** Tiền chưa nộp cuối tháng trước, gộp vào giấy nộp ngày nghỉ đầu tháng (V27.5). fits: khớp tồn đầu tháng đang ghi. */
interface HniPrevMonthCash { denoms: number[]; deposited: number; depositedKnown: number[]; depositedRest: number; days: number[]; month: number; fits: boolean }

/** Kết quả tính tiền một ngày (calcDay). */
interface HniDayCalc extends HniDebtSet<number> {
  meta: HniDayMeta;
  bmCash: number[]; dvCash: number[]; staffChot: number[]; staffNop: number[]; staffDiff: number[]; totalDenoms: number[];
  tongBM: number; tongDV: number; tongChot: number; tongNopNV: number; tongDiffNV: number;
  autoDebt: HniDebtSet<number>; debtManual: HniDebtSet<boolean>;
  nopDayERP: number; nopDayDV: number; nopDayDenoms: number[] | null; nopDayDenomsManual: boolean; totalDebtERP: number; totalDebtDV: number;
  splitBM: number[]; splitDV: number[]; remDenoms: number[];
  sumSplitBM: number; sumSplitDV: number; diffSplitBM: number; diffSplitDV: number;
  splitPool: number[]; splitTargetBM: number; splitTargetDV: number; splitOffset: number; depositedDenoms: number[]; depositedBeforeAmt: number; depositedGuessed: boolean;
  debtMerged: boolean; debtMergeMode: string; debtMergeAuto: boolean; hasCarriedDebt: boolean;
  debtChainDays: number[]; debtChainAll: number[]; debtChainHitsPrevMonth: boolean; debtPrevCash: HniPrevMonthCash | null;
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
  | { t: "m"; k: string; from?: number | null; to?: number | null; mine?: number | null; cloud?: number | null }
  | { t: "lock"; from?: number; to?: number; mine?: number; cloud?: number };

/** Khoản thẻ đang chờ quản lý duyệt chuyển (getPendingCardClaimState). */
interface HniPendingCardClaim {
  slot: number; from: number; ts: number; id: string; item: HniCardPickItem; dup?: boolean; counted?: boolean;
}
/** Khoản thẻ trong danh sách chọn: của NV hoặc chỉ có trong kho chung. */
interface HniCardPickItem extends HniCardItem { poolOnly?: boolean; ownerName?: string }

/** Khoản thẻ lên hộ Quản lý đã duyệt (V28.3): cột người lên, cột người nhận. */
interface HniApprovedCard { from: number; fromName?: string; to: number; key: string; amt: number; detail: string }
