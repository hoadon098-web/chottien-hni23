// Kiểu của các đối tượng trung gian (truyền giữa các bước nạp báo cáo, vẽ ngày, tìm kiếm). Chỉ phục vụ kiểm tra kiểu
// (node tools/lint/typecheck.mjs), không có code chạy.

/** Một dòng của Bảng I (BM_ROWS / DV_ROWS). */
interface HniMoneyRow { key: string; label: string; sign: number; group?: string; isSub?: boolean }



/** Thiết bị đang mở app (activeDevices). */
interface HniActiveSession {
  cid: string; isSelf: boolean; online: boolean; role: string; by?: string; at?: number; label?: string; app?: string;
  tab?: string; month?: string; [k: string]: any;
}

/** Một mục của bảng kiểm trước khi khóa sổ. */
interface HniPreLockItem { id?: string; status: string; title?: string; desc?: string; actions?: HniPreLockAction[]; [k: string]: any }
interface HniPreLockAction { cls: string; fn: string; lbl: string }

/** Một dòng nhật ký thao tác trên Cloud. */
interface HniStaffRescueItem { owner: string; mk: string; dk: string; slot: number; at: number; base: string; payload: string; }
interface HniAuditRow { by?: string; at?: number; action?: string; detail?: string; [k: string]: any }

/** Người có trong báo cáo nhưng chưa có trong 9 cột. */
interface HniUnknownStaff {
  key?: string; displayLabel?: string; shortName?: string; fullName?: string; erpCode?: string; bccs?: string; rows?: number;
  sums?: Record<string, number>; cardItems?: HniCardItem[]; ccqItems?: HniCcqItem[]; [k: string]: any;
  values: Record<string, number>; total: number; rowCount: number;
  items: { id: string; key: string; amount: number; detail?: string; _legacyId?: string }[];
}

/** Người mới được chọn cột để cộng số. */
interface HniSelectedExtra extends HniUnknownStaff { targetSlot: number; customShortName: string }

/** Khoản tiền vào khi đối chiếu (thêm vị trí ngày liên tục `abs` và đã khớp hay chưa). */
interface HniReconDep extends HniBankDep { idx?: number; abs: number; used?: boolean }

/** Một giấy nộp ngân hàng của tháng (buildBankDepositSlips). */
interface HniBankSlip { day: number; acc: string; amt: number; fromTarget: boolean; chain: number[]; exp: number; inDay?: boolean }

/** Khoản nộp đã khớp vào một giấy nộp (chỉ các trường cần hiển thị). */
interface HniSlipDep { a?: string; d: number; t: string; ref: string; amt: number; n?: 1 | boolean; crm?: 1 | boolean; desc?: string; idx?: number; abs?: number; used?: boolean }

/** Giấy nộp sau khi đối chiếu. */
interface HniBankSlipRow extends HniBankSlip {
  st: string; deps: HniSlipDep[]; groupDays: number[] | null; crmAmt: number; got?: number | null; diff?: number;
}

/** Ngày trong sao kê ngân hàng. */
interface HniYmd { y: number; mo: number; d: number }
interface HniBankTxRow extends HniYmd { t: string; ref: string; amt: number; crm?: 1 | boolean; desc?: string }
interface HniBankFile { ok?: boolean; error?: string; fileName?: string; account?: string; deposits?: HniBankTxRow[]; toP?: HniYmd | null; fromP?: HniYmd | null }

/** Một giao dịch trong báo cáo thẻ của ERP. */
interface HniCardRecRow extends HniYmd {
  maPhieu: string; hd: string; cust: string; cashier: string; cashierCode: string; cashierName: string; typeLabel: string;
  key: string; amt: number; _slot?: number; _staffName?: string;
}
interface HniCardRecFile { ok: boolean; error?: string; fileName?: string; rows?: HniCardRecRow[]; fileTotal?: number | null }
interface HniCardRecData {
  y: number; mo: number; rows: HniCardRecRow[]; files?: string[]; otherMonth?: number; unknownTypes?: Record<string, number>;
  fileTotal?: number | null;
}
interface HniCardRecDiff { s?: number; name?: string; key?: string; label?: string; rep: number; app: number; diff: number }
interface HniCardRecCase extends HniCardRecDiff { kind: string; day: number }
interface HniCardRecTx { kind: string; day: number; name: string; label: string; amt: number; ref: string; cust: string }
interface HniCardRecAppTx { key: string; amt: number; detail: string; s: number }
interface HniCardRecDay {
  day: number; st: string; rep: number; app: number; diff: number; count: number; keyDiffs: HniCardRecDiff[];
  staffDiffs: HniCardRecDiff[]; cellDiffs: HniCardRecDiff[]; repOnly: HniCardRecRow[] | null; appOnly: HniCardRecAppTx[] | null;
  hasItems: boolean;
}
/** Kết quả so báo cáo thẻ với app. */
interface HniCardRecResult {
  rows: HniCardRecDay[]; totals: { rep: number; app: number }; counts: Record<string, number>; cases: HniCardRecCase[];
  txCases: HniCardRecTx[]; approved: HniCardRecApproved[]; minD: number; maxD: number;
}
interface HniCardRecApproved { day: number; from: string; to: string; label: string; amt: number; ref: string }

/** Tên / mã của NV đã chuẩn hóa để so với dòng báo cáo (reports-import/05-staff-matching.js). */
interface HniNameForm { low: string; noAcc: string; wordCount: number; charLen: number }
interface HniBccsForm { fullHeaderNoAcc: string; uFull: string; uShort: string; fullName: string }
interface HniStaffMatchEntry {
  i: number; hasErpConfig: boolean; bccsInfos: HniBccsForm[]; tkTokens: { noAcc: string; uShort: string }[];
  fullNames: HniNameForm[]; multiWordFullNames: HniNameForm[]; fullNamesNoAcc: string[]; nameLow: string; nameNoAcc: string;
  nameWords: number;
}
interface HniErpMatchEntry { i: number; regexes: RegExp[]; hasHashes: boolean; st: HniStaff }
interface HniStaffMatchPrep { codeExactMap: Map<string, number>; erpEntries: HniErpMatchEntry[]; staffEntries: HniStaffMatchEntry[] }

/** Một từ khóa tìm kiếm đã phân tích (compileSearchTokens). */
interface HniSearchToken { raw: string; numVal: number | null; absTarget: number | null; targetStr: string; digitsOnly: string; noAcc: string }

/** Cấu hình Gateway / thông báo dùng chung (không chứa bí mật). */
interface HniGatewayConfig {
  gatewayUrl: string; notifyEnabled: boolean; notifyOnStaffClose: boolean; notifyOnDayLock: boolean; autoCronEod: boolean;
  eodHourVN: number; eodMinuteVN: number; remindPending: boolean; remindHourVN: number; remindMinuteVN: number;
  notifySchedVer: number; diffAlertVnd: number; weeklyReport: boolean; errorDigest: boolean; tgChatId: string; zaloMode: string;
  zaloChatId: string; zaloWebhookUrl: string; storeName: string;
}

/** Thông tin một lần NV chốt tiền (gửi thông báo). */
interface HniStaffCloseInfo {
  dayNum: number; slot: number; staffName: string; time?: string; ts?: number; chot: number; nop: number; diff: number;
  reason?: string; note?: string;
}

/** Yêu cầu gửi thông báo. */
interface HniNotifyOpts {
  eventType?: string; title?: string; text?: string; dedupeKey?: string; force?: boolean; meta?: unknown; storeId?: string;
  sendEodOverride?: boolean | undefined;
  /** Mở khóa vì số ngày trước đã đổi: bỏ bản chia tờ cũ. */ resplit?: boolean;
  resplit?: boolean;
}

/** Dòng lịch sử cộng / trừ nhanh của một ô. */
interface HniCalcLogEntry { time: string; expr: string; result: number }

/** Nút dữ liệu một cột NV trên Cloud (dayStaff). */
interface HniStaffSlotNode { payload?: string; updatedAt?: number; [k: string]: any }

interface HniReconcileMeta { [k: string]: any }
interface HniSharedDraft { text: string; fileName: string; by: string; bySlot: number; sums?: Record<string, number[]> }

/** Một kết quả tìm kiếm cả tháng. */
interface HniSearchRow { day: number; cat?: string; text?: string; amount?: number | null; [k: string]: any }

/** Giá trị đang hiển thị trên máy, dùng để làm sạch bản HTML mang đi. */
interface HniPortableSnap { [k: string]: any }

/** Đối số của thuộc tính data-act-*. */
type HniActArg = { v?: unknown; ref?: string; arr?: HniActArg[] };

/** Dữ liệu đã tính sẵn để vẽ một ngày (render-views/04-day-view.js). */
interface HniDayViewCtx {
  banner: { cls: "ok" | "err"; text: string; };
  c: HniDayCalc;
  d: HniDay;
  dayNum: number;
  disAttr: string;
  hasFreshShared: boolean;
  hiddenStaffColCount: number;
  isLocked: boolean;
  isStaffRole: boolean;
  kpiStripHtml: string;
  m: HniMonth;
  mgrDisAttr: string;
  realM: HniMonth;
  staffDateRestr: { allowed: boolean; code: string; msg: string; };
  staffEditBlk: { code: string; msg: string; } | null;
  staffPinned: boolean;
  staffReadOnly: boolean;
  staffSoftLocked: boolean;
  staffViewSlot: number;
  toolbarDisAttr: string;
  visibleStaffIndices: number[];
}

/** Phần dùng chung khi vẽ các dòng của Bảng I (render-views/05-day-tables.js). */
interface HniDayTableCtx {
  bmCountBadge: string;
  bmOtherNetByStaff: number[];
  bmOtherSum: number;
  bmOutsideRows: HniMoneyRow[];
  bmVisibleDetailRows: HniMoneyRow[];
  bmZeroToggleHtml: string;
  buildCalcInputHtml: (key: string, idx: number) => string;
  cardPendAdj: number[];
  cardPendCount: number;
  dv: HniDayViewCtx;
  dv098Sum: number;
  erpSum: number;
  renderDetailRow: (r: HniMoneyRow) => string;
  renderOtherRowsBlock: (rows: HniMoneyRow[], grp: string, alwaysKeys?: Set<string>) => string;
  renderOutsideRow: (r: HniMoneyRow) => string;
  repBadge: string;
  secColSpan: number;
}

/** Các bước đọc file .xlsx (reports-import/01-upload-parse-files). */
interface HniXlsxRelsCtx {
  files: Record<string, string>;
  normalizeRelTarget: (target: string) => string;
  parser: DOMParser;
  relMap: Map<string, string>;
  relWorksheetTargets: Set<string>;
  xmlTags: (root: Document | Element, name: string) => Element[];
  relSharedStringsPath: string;
  relStylesPath: string;
}

/** Bước đọc kiểu ngày của file .xlsx. */
interface HniXlsxStylesCtx {
  dateStyleIndices: Set<number>;
  files: Record<string, string>;
  isCustomDateFormatCode: (rawCode: string) => boolean;
  parser: DOMParser;
  stylesPath: string;
  xmlTags: (root: Document | Element, name: string) => Element[];
}

/** Bước đọc danh sách sheet của file .xlsx. */
interface HniXlsxSheetsCtx {
  files: Record<string, string>;
  hiddenSheets: string[];
  parser: DOMParser;
  relMap: Map<string, string>;
  visibleSheets: string[];
  xmlTags: (root: Document | Element, name: string) => Element[];
  isDate1904: boolean;
}

/** Làm sạch bản HTML mang đi trước khi lưu ra file. */
interface HniPortableCloneCtx {
  clone: HTMLElement;
  q: (sel: string) => HTMLInputElement | null;
  snap: HniPortableSnap;
  setVal: (sel: string, v: string) => void;
  setDisp: (sel: string, d: string) => void;
  setSel: (sel: string, v: number | string) => void;
  setChk: (sel: string, c: boolean) => void;
  setDis: (sel: string, d: boolean) => void;
}

/** Lập chỉ mục tìm kiếm cả tháng. */
interface HniMonthSearchCtx {
  bmCardSet: Set<string>;
  bmSet: Set<string>;
  isStaffSearch: boolean;
  m: HniMonth;
  mk: string;
  pushIndexed: (item: HniSearchRow) => void;
  rowLabelMap: Record<string, string>;
}

/** Ghép chữ chi tiết của một khoản thẻ. */
interface HniCardDetailCtx {
  amtCol: number;
  cleanCell: (ci: number, cap?: number) => string;
  cols: string[];
  compactSieuThi: (raw?: string) => string;
  effHdCaTheCol: number;
  effKhachHangCol: number;
  effLoaiTheCol: number;
  effMaPhieuCol: number;
  effNgayCol: number;
  effSieuThiCol: number;
  effThuNganCol: number;
  hdCaTheVal: string;
  isZeroFeeOrChi: (ci?: number) => boolean;
  loaiTheVal: string;
  maPhieuVal: string;
  detailText: string;
}

/** Trạng thái khi ghi báo cáo vào ngày. */
interface HniImportCtx {
  payload: HniImportPayload;
  m: HniMonth;
  d: HniDay;
  finalSums: Record<string, number[]>;
  isStaffMode: boolean;
  allowedSlotSet: Set<number> | null;
  shouldUpdateSlot: (sIdx: number) => boolean;
  appliedSlotIndices: number[];
  clearCalcLogsForKeys: (keys: string[]) => void;
  reconcileMeta: HniReconcileMeta | null;
  selectedExtras: HniSelectedExtra[];
  ccqListInPayload: HniCcqItem[];
}

/** Nhân viên nạp file không có số của mình: dữ liệu để lưu lại cho người khác. */
interface HniStaffShareCtx {
  payload: HniImportPayload;
  d: HniDay;
  myName: string;
  saveShared: (d: HniDay) => boolean;
}

/** Việc riêng của một loại báo cáo (ERP, Thẻ, BCCS2). Luồng nạp chung chỉ gọi qua đây; mục có dấu ? là loại đó không cần thì bỏ. */
interface HniReportKind {
  name: string;
  longName: string;
  /** Các dòng tiền của bảng mà loại báo cáo này ghi. */
  keys: string[];
  keysInFile?: (hasBankInFile: boolean) => string[];
  diffLabels?: Record<string, string>;
  /** Nhân viên nạp file không có số của mình vẫn lưu thành báo cáo chung. */
  sharesForOthers?: boolean;
  parse: (rctx: HniReportCtx) => void;
  /** Trả true khi file không nạp được và đã báo người dùng. */
  rejectFile?: (rctx: HniReportCtx, d: HniDay | undefined) => boolean;
  draftSums?: (sums: Record<string, number[]>, hasBankInFile: boolean) => Record<string, number[]>;
  /** File cùng loại nhưng chỉ để kiểm tra, không ghi vào bảng: xử lý xong thì trả true. */
  handleCheckOnlyFile?: (day: number, lines: string[], fileName: string) => Promise<boolean>;
  payloadFields?: (rctx: HniReportCtx, fileName: string) => Pick<HniImportPayload, "hasBankInFile" | "bccsCheck" | "hd098Lines" | "hd098FileName">;
  unknownHtml: (values: Record<string, number>) => string;
  hasStaffData: (payload: HniImportPayload, slot: number) => boolean;
  saveForOthers?: (sctx: HniStaffShareCtx) => boolean;
  takeApproved?: (d: HniDay | undefined, rctx: HniReportCtx) => NonNullable<HniImportPayload["approvedCards"]>;
  moveApproved?: (d: HniDay | undefined, payload: HniImportPayload) => NonNullable<HniImportPayload["approvedCards"]>;
  /** Khoản trong file còn chờ chọn người. */
  pendingItems?: (payload: HniImportPayload) => HniCcqItem[];
  itemsNotInDay?: (payload: HniImportPayload, d: HniDay) => HniCcqItem[];
  addNewItems?: (d: HniDay, payload: HniImportPayload) => number;
  previewItems?: (payload: HniImportPayload, extras: HniSelectedExtra[]) => HniCardItem[];
  adjustPreview?: (sums: Record<string, number[]>, payload: HniImportPayload, d: HniDay) => void;
  missesDetail?: (d: HniDay, items: HniCardItem[], slot: number) => boolean;
  storeWithReport?: (d: HniDay, payload: HniImportPayload) => void;
  storeInvoice?: (day: number, payload: HniImportPayload) => void;
  saveUnmatched?: (day: number, payload: HniImportPayload, d: HniDay) => boolean;
  write: (ictx: HniImportCtx) => void;
  parsedTotal?: (sums: Record<string, number[]>) => number;
  doneText: (ictx: HniImportCtx, notes: { fileTotal: string; staffScope: string }) => string;
  afterDone?: (ictx: HniImportCtx) => void;
}

/** Trạng thái khi đọc từng dòng báo cáo thẻ. */
interface HniCardLineCtx {
  cardHeaderExtraExcl: Set<number>;
  chiColIdx: number;
  chiFeeColIdx: number;
  findCardRuleWithCol: (cols: string[], line?: string) => { rule: { key: string; label: string; keywords: string[]; } | null; ruleColIdx: number; };
  hdCaTheColIdx: number;
  headerRowIdx: number;
  khachHangColIdx: number;
  loaiTheColIdx: number;
  maPhieuColIdx: number;
  maThuNganColIdx: number;
  ngayColIdx: number;
  rctx: HniReportCtx;
  sieuThiColIdx: number;
  stableCardId: (key: string, amt: number, detail: string, maPhieu: string, hdCaThe: string) => string;
  stableLegacyCardId: (key: string, amt: number, legacyDetail: string) => string;
  thuColIdx: number;
  thuFeeColIdx: number;
  thuNganColIdx: number;
}

/** Trạng thái khi đọc từng dòng báo cáo ERP. */
interface HniErpLineCtx {
  dsbColIdx: number;
  excludedCols: Set<number>;
  headerRowIdx: number;
  headerlessColRoles: Map<number, string>;
  hoTenColIdx: number;
  looksLikeUnitPrice: (v: number, absAmt: number) => boolean;
  maNvColIdx: number;
  matchesConfiguredErp: (codeStr: string) => boolean;
  rctx: HniReportCtx;
}

/** Đoán cột của báo cáo thẻ không có dòng tiêu đề. */
interface HniHeaderlessCtx {
  amtCol: number;
  cl: HniCardLineCtx;
  cols: string[];
  headerlessExcl: Set<number>;
  ruleColIdx: number;
  effHdCaTheCol: number;
  effKhachHangCol: number;
  effLoaiTheCol: number;
  effMaPhieuCol: number;
  effNgayCol: number;
  effSieuThiCol: number;
  effThuNganCol: number;
}

/** Cộng số của người mới vào cột đã chọn. */
interface HniExtraSumsCtx {
  applyDayTempName: boolean;
  canSaveConfig: boolean;
  d: HniDay;
  finalSums: Record<string, number[]>;
  m: HniMonth;
  replacedTempLog: string[];
  selectedExtras: HniSelectedExtra[];
  shouldUpdateSlot: (sIdx: number) => boolean;
  type: string;
  totalImportedRows: number;
}

/** Kết quả gom dần khi đọc một báo cáo. */
interface HniReportCtx {
  day: number;
  lines: string[];
  unknownMap: Record<string, HniUnknownStaff>;
  getOrCreateUnknown: (info: Partial<HniUnknownStaff>) => HniUnknownStaff;
  bccsInfo: HniBccsCheck & { userHeaders: number; dv: number; bank: number; };
  knownCcqItems: HniCcqItem[];
  m: HniMonth;
  knownSums: Record<string, number[]>;
  knownMatchedRows: number;
  knownCardItems: HniCardItem[];
  cardPoolItems: HniCardPoolItem[];
  fileReportedTotal: number | null;
  hasBankInFile: boolean;
}

/** V28.5: số trong file BCCS2 đã vào bảng chưa. outside là tiền ngoài DV 098, Bank, chuyển chủ quyền. */
interface HniBccsCheck {
  fileTotal: number;
  read: number;
  outside: { slot: number; name: string; amt: number; groups: string; }[];
}

/** Báo cáo đã đọc xong, chờ ghi vào ngày. */
interface HniImportPayload {
  day: number;
  targetMk: string;
  type: string;
  knownSums: Record<string, number[]>;
  knownMatchedRows: number;
  unknownList: HniUnknownStaff[];
  knownCardItems: HniCardItem[];
  cardPoolItems: HniCardPoolItem[];
  knownCcqItems: HniCcqItem[];
  fileReportedTotal: number | null;
  hasBankInFile: boolean;
  sharedReportDraft: HniSharedDraft | null;
  bccsCheck?: HniBccsCheck | null;
  hd098Lines: string[] | null;
  hd098FileName: string;
  approvedCards?: HniApprovedCard[];
  /** Hộp đối soát ghi đang so với file nào (V28.2). */ source?: { fileName: string; printedAt: string; savedAt: number; fromShared: boolean };
}

/** Tên người dùng BCCS đọc từ báo cáo. */
interface HniBccsInfo {
  fullHeader: string;
  userFull: string;
  userShort: string;
  fullName: string;
}

/** Báo cáo quản lý nạp chung cho NV tự lấy (day.sharedReports[loại]). */
interface HniSharedReport { text?: string; fileName?: string; uploadedAt?: number; by?: string; sums?: Record<string, number[]>; bySlot?: number; pulledBy?: Record<string, number>; [k: string]: any }

/** Giá trị của ô tại lúc bấm (các hành động chạy sau khi chờ). */
interface HniActSnap { val?: string; checked?: boolean; files?: ArrayLike<File> | null; evProxy?: any; dataset?: Record<string, string>; [k: string]: any }

/** Cấu hình mật khẩu mở app của cửa hàng. */
interface HniPwConfig { mode?: string; pwHash?: string; salt?: string; [k: string]: any }

/** Dòng chi tiết trong phiếu chốt tiền. */
interface HniSlipDetail { text: string; amount: number }

/** Một dòng tiền của phiếu chốt tiền (in / Excel). */
interface HniSlipItem { key: string; label: string; sign: number; amount: number; details: HniSlipDetail[]; isSub?: boolean; split?: boolean }

/** Việc cần làm của quản lý. */
interface HniTodoItem { id: string; lv: string; ico: string; title: string; sub: string; acts: { lbl: string; [k: string]: any }[]; [k: string]: any }

/** Cách khóa sổ một ngày. */
interface HniDayLockOpts {
  skipPreLockGuard?: boolean; preLockWarnCount?: number; reopenPreLockGuard?: boolean; trigger?: string; sendEodOverride?: boolean | undefined;
  /** Mở khóa vì số ngày trước đã đổi: bỏ bản chia tờ cũ. */ resplit?: boolean;
}

/** Báo cáo đang mở để nạp (uploadContext). */
interface HniUploadContext {
  day: number; type: string; fileName?: string; fromFile?: boolean; fromShared?: boolean; targetMk?: string;
}

/** Bản ghi hoàn tác / làm lại. */
interface HniUndoEntry {
  scope: string; dayNum: number | null; at: number; mk: string; month: number; year: number; tab: string; snapshotJson: string;
  label?: string; focusFid?: string | null; [k: string]: any;
}

/** Hộp thoại báo / hỏi / nhập (core/ui-dialogs.js). */
interface HniDialogJob {
  kind: string; msg: unknown; def?: unknown; okLabel?: string; cancelLabel?: string; noEscape?: boolean;
  resolve?: (v: any) => void;
}

/** Sự kiện chung của data-act-* (bấm, phím, kéo thả). */
type HniActEvent = Event & Partial<Pick<DragEvent, "dataTransfer" | "relatedTarget">> & Partial<Pick<KeyboardEvent, "key">> & { target: any };

/** Trạng thái khi hoàn tác / làm lại một bản ghi. */
interface HniUndoCtx {
  entry: HniUndoEntry; revertEntry: () => void; staffModeUndo: boolean; dirtySaveHint: string | string[]; undoKeptNote: string;
}

/** Nhóm / chat Telegram bot đã gặp. */
interface HniTgChat { chatId?: string | number; main?: boolean; removed?: boolean; title?: string; [k: string]: any }

/** Bản gửi trễ sau khi khóa sổ (lateSubmits). */
interface HniLateSubmit { mk?: string; dk?: string | number; payload?: string; slots?: string; at?: number; by?: string; [k: string]: any }

/** Một file trong bộ web xuất ra. */
interface HniBundleFile { name: string; data: string | Uint8Array; [k: string]: any }

/** Kết quả đối chiếu một cột NV trước khi ghi báo cáo. */
interface HniReconcileRow { sIdx: number; status: string; missingCardDetail?: boolean; [k: string]: any }

/** Một bản ghi trong IndexedDB: dữ liệu app hoặc bản gốc Cloud đã gộp. */
interface HniIdbRecord { savedAt: number; __hniIdbDb?: boolean; app?: string; storeId?: string; db?: HniDb; map?: Record<string, any> }
