// Lõi (tách từ 01-core-dialogs-state.js, V18.4): tạo tháng mới theo mẫu tháng trước, dọn trùng dữ liệu,
// thông tin ngày (getDayMeta) và tính số liệu 1 ngày (calcDay).
import { getPrevMonthCash } from "./prev-month-cash.js";
import { setMetaPseudoBase } from "./cloud-meta-base.js";
import { BM_ROWS, DEFAULT_STAFF, DENOMS, DV_ROWS } from "../pure/app-constants.js";
import { clampDenomQty, clampMoneyInt, createEmptyDay, dedupeMonthDataSilent, hasOwn } from "../pure/data-sanitize.js";
import { parseStrictIntIndex } from "../pure/day-staff.js";
import { addDeposited, depositedFromShift1, manualDepositedNotes, netSplitTargets, removeDepositedFromPool, splitPoolForBM } from "../pure/deposit-split.js";
import { extractMonthMetaForCloud } from "../pure/sync-core.js";
import { getPendingCardClaimState } from "../pure/card-claims.js";
import { _calcDayCtxCache, calcDayRenderCache, currentMonth, currentYear, db, dbDataRevision, setCalcDayRenderCache } from "../state/core.js";
import { getInheritedTemplateForNewMonth } from "./01-core-dialogs-state-p2.js";
import { getMonthKey } from "./01-core-dialogs-state.js";
import { saveDB } from "./01-save-db.js";
import { getAllDepositorsMap } from "./custom-depositors.js";
import { swallow } from "./diag.js";
import { setCcqItems } from "../pure/ccq-items.js";

/** @returns {HniMonth} */
export function ensureMonth() {
  const mk = getMonthKey();
  if (!db[mk]) {
    const tpl = getInheritedTemplateForNewMonth(mk);
    db[mk] = {
      defaultSatSubmit: tpl.defaultSatSubmit,
      depositorKey: tpl.depositorKey,
      prevERP: 0,
      prevDV: 0,
      holidays: [],
      staff: tpl.staff,
      mergeFrom: 1,
      mergeTo: 2,
      mergeSplitBM: null,
      mergeSplitDV: null,
      days: {}
    };
    for (let i = 1; i <= 31; i++) db[mk].days[i] = createEmptyDay();
    try { setMetaPseudoBase(mk, JSON.stringify(extractMonthMetaForCloud(db[mk]))); } catch (e) { swallow(e, "02-month-day-calc:37"); }
    saveDB("local_only");
  }
  let migrated = false;
  if (typeof db[mk].depositorKey !== "string" || !db[mk].depositorKey || !hasOwn(getAllDepositorsMap(), db[mk].depositorKey)) {
    db[mk].depositorKey = "toan";
    migrated = true;
  }
  if (typeof db[mk].defaultSatSubmit !== "string" || !db[mk].defaultSatSubmit) {
    db[mk].defaultSatSubmit = "Có";
    migrated = true;
  }
  if (!Array.isArray(db[mk].holidays)) {
    db[mk].holidays = [];
    migrated = true;
  }
  if (!Array.isArray(db[mk].staff) || db[mk].staff.length !== 9) {
    const oldStaff = Array.isArray(db[mk].staff) ? db[mk].staff : [];
    db[mk].staff = Array.from({ length: 9 }, (_, idx) => {
      const st = oldStaff[idx];
      return (st && typeof st === "object" && !Array.isArray(st)) ? st : { ...DEFAULT_STAFF[idx] };
    });
    migrated = true;
  } else {
    for (let si = 0; si < 9; si++) {
      const st = db[mk].staff[si];
      if (!st || typeof st !== "object" || Array.isArray(st)) {
        db[mk].staff[si] = { ...DEFAULT_STAFF[si] };
        migrated = true;
      }
    }
  }
  if (!db[mk].days || typeof db[mk].days !== "object" || Array.isArray(db[mk].days)) {
    db[mk].days = {};
    migrated = true;
  }
  /** @type {Record<string, string>} */
  const legacyKeyMap = {
    mbqr: "mb_qr_code",
    pos: "payoo",
    tragop: "onepay",
    kredivo: "kredivo_online"
  };
  for (let i = 1; i <= 31; i++) {
    if (!hasOwn(db[mk].days, String(i)) || !db[mk].days[i] || typeof db[mk].days[i] !== "object" || Array.isArray(db[mk].days[i])) {
      db[mk].days[i] = createEmptyDay();
      migrated = true;
    } else {
      let dayObj = db[mk].days[i];
      if (!dayObj.vals || typeof dayObj.vals !== "object" || Array.isArray(dayObj.vals)) {
        const emptyD = createEmptyDay();
        dayObj = { ...emptyD, ...dayObj, vals: emptyD.vals };
        db[mk].days[i] = dayObj;
        migrated = true;
      }
      Object.keys(legacyKeyMap).forEach(oldK => {
        const newK = legacyKeyMap[oldK];
        if (Array.isArray(dayObj.vals[oldK]) && !Array.isArray(dayObj.vals[newK])) {
          dayObj.vals[newK] = [...dayObj.vals[oldK]];
          delete dayObj.vals[oldK];
          migrated = true;
        }
      });
      if (Array.isArray(dayObj.vals.homecredit) || Array.isArray(dayObj.vals.samfinance)) {
        const baseArr = Array.isArray(dayObj.vals.tragop_taichinh) && dayObj.vals.tragop_taichinh.length === 9
          ? [...dayObj.vals.tragop_taichinh]
          : Array(9).fill(0);
        for (let s = 0; s < 9; s++) {
          baseArr[s] = (Number(baseArr[s]) || 0)
            + (Number(dayObj.vals.homecredit?.[s]) || 0)
            + (Number(dayObj.vals.samfinance?.[s]) || 0);
        }
        dayObj.vals.tragop_taichinh = baseArr;
        delete dayObj.vals.homecredit;
        delete dayObj.vals.samfinance;
        migrated = true;
      }
      [...BM_ROWS, ...DV_ROWS].forEach(r => {
        if (!Array.isArray(dayObj.vals[r.key]) || dayObj.vals[r.key].length !== 9) {
          dayObj.vals[r.key] = Array(9).fill(0);
          migrated = true;
        }
      });
      if (!Array.isArray(dayObj.staffDenoms) || dayObj.staffDenoms.length !== 9 || dayObj.staffDenoms.some(row => !Array.isArray(row) || row.length !== 9)) {
        dayObj.staffDenoms = Array.from({ length: 9 }, (_, s) => {
          const row = Array.isArray(dayObj.staffDenoms?.[s]) ? dayObj.staffDenoms[s] : [];
          return Array.from({ length: 9 }, (_, k) => clampDenomQty(row[k]));
        });
        migrated = true;
      }
      if (!Array.isArray(dayObj.staffConfirms) || dayObj.staffConfirms.length !== 9) {
        dayObj.staffConfirms = Array.from({ length: 9 }, (_, s) => Array.isArray(dayObj.staffConfirms) ? (dayObj.staffConfirms[s] || null) : null);
        migrated = true;
      }
      if (!Array.isArray(dayObj.ckClaims) || dayObj.ckClaims.length !== 9 || dayObj.ckClaims.some(c => !Array.isArray(c))) {
        dayObj.ckClaims = Array.from({ length: 9 }, (_, s) => Array.isArray(dayObj.ckClaims?.[s]) ? dayObj.ckClaims[s] : []);
        migrated = true;
      }
      if (!Array.isArray(dayObj.cardClaims) || dayObj.cardClaims.length !== 9 || dayObj.cardClaims.some(c => !Array.isArray(c))) {
        dayObj.cardClaims = Array.from({ length: 9 }, (_, s) => Array.isArray(dayObj.cardClaims?.[s]) ? dayObj.cardClaims[s] : []);
        migrated = true;
      }
      if (Array.isArray(dayObj.cardItems)) {
        dayObj.cardItems.forEach(it => {
          if (it && legacyKeyMap[it.key]) {
            it.key = legacyKeyMap[it.key];
            migrated = true;
          }
        });
      }
      if (!Array.isArray(dayObj.staffShifts) || dayObj.staffShifts.length !== 9) {
        dayObj.staffShifts = Array(9).fill("ca2");
        migrated = true;
      }
      if (!dayObj.shiftTimes || typeof dayObj.shiftTimes !== "object" || Array.isArray(dayObj.shiftTimes)) {
        dayObj.shiftTimes = { ca1: "15:00", ca2: "22:00" };
        migrated = true;
      }
      if (dayObj.ckDvReport === undefined) {
        dayObj.ckDvReport = null;
        migrated = true;
      }
      if (!Array.isArray(dayObj.bccsCcqItems)) {
        setCcqItems(dayObj, []);
        migrated = true;
      }
      if (!dayObj.dayStaffOverrides || typeof dayObj.dayStaffOverrides !== "object" || Array.isArray(dayObj.dayStaffOverrides)) {
        dayObj.dayStaffOverrides = {};
        migrated = true;
      }
      if (!dayObj.calcLog || typeof dayObj.calcLog !== "object" || Array.isArray(dayObj.calcLog)) {
        dayObj.calcLog = {};
        migrated = true;
      }
      if (!dayObj.debtOverride || typeof dayObj.debtOverride !== "object" || Array.isArray(dayObj.debtOverride)) {
        dayObj.debtOverride = { n1_erp: null, n1_dv: null, n2_erp: null, n2_dv: null };
        migrated = true;
      }
      if (!Array.isArray(dayObj.staffNotes) || dayObj.staffNotes.length !== 9) {
        dayObj.staffNotes = Array(9).fill("");
        migrated = true;
      }
      if (typeof dayObj.note !== "string") {
        dayObj.note = "";
        migrated = true;
      }
      if (typeof dayObj.satSubmit !== "string") {
        dayObj.satSubmit = "";
        migrated = true;
      }
      if (dayObj.debtMerge !== "" && dayObj.debtMerge !== "on" && dayObj.debtMerge !== "off") {
        dayObj.debtMerge = "";
        migrated = true;
      }
      if (typeof dayObj.autoLocked !== "number" || !Number.isFinite(dayObj.autoLocked) || dayObj.autoLocked < 0) {
        dayObj.autoLocked = 0;
        migrated = true;
      }
      if (!Array.isArray(dayObj.dayLog)) {
        dayObj.dayLog = [];
        migrated = true;
      }
    }
  }
  const cleanedStats = dedupeMonthDataSilent(db[mk]);
  if (cleanedStats.totalFixed > 0) migrated = true;
  if (migrated) saveDB("local_only");
  return db[mk];
}

/** @param {number} [dayNum] @param {HniMonthCtx} [optCtx] @returns {HniDayMeta} */
export function getDayMeta(dayNum, optCtx) {
  const m = (optCtx && optCtx.m) ? optCtx.m : ensureMonth();
  const y = (optCtx && optCtx.year) ? optCtx.year : currentYear;
  const mo = (optCtx && optCtx.month) ? optCtx.month : currentMonth;
  const daysInMonth = new Date(y, mo, 0).getDate();
  const dN = (typeof dayNum === "number")
    ? dayNum
    : ((typeof dayNum === "string" && /^\d+$/.test(String(dayNum).trim())) ? Number(String(dayNum).trim()) : NaN);
  if (!Number.isInteger(dN) || dN < 1 || dN > daysInMonth) return { valid: false, dowText: "", isHoliday: false, isSat: false, isSun: false, isOff: false };
  const dt = new Date(y, mo - 1, dN);
  const dow = dt.getDay();
  const names = ["Chủ nhật", "Thứ 2", "Thứ 3", "Thứ 4", "Thứ 5", "Thứ 6", "Thứ 7"];
  const hols = Array.isArray(m.holidays) ? m.holidays : [];
  const isHoliday = hols.includes(dN);
  const isSat = (dow === 6);
  const isSun = (dow === 0);
  const dayRec = (m.days && hasOwn(m.days, String(dN))) ? m.days[dN] : null;
  const satChoice = (dayRec && dayRec.satSubmit) ? dayRec.satSubmit : (m.defaultSatSubmit || "Có");
  const isOff = isSun || isHoliday || (isSat && satChoice !== "Có");
  return {
    valid: true,
    dateStr: `${String(dN).padStart(2,"0")}/${String(mo).padStart(2,"0")}/${y}`,
    dowText: names[dow] + (isHoliday ? " (Lễ)" : ""),
    isHoliday, isSat, isSun, isOff, satChoice
  };
}

/** @param {number} [dayNum] @param {HniMonthCtx} [optCtx] @returns {HniDayCalc} */
export function calcDay(dayNum, optCtx) {
  const dN = (typeof dayNum === "number")
    ? dayNum
    : ((typeof dayNum === "string" && /^\d+$/.test(String(dayNum).trim())) ? Number(String(dayNum).trim()) : NaN);
  let ctxCache = null;
  if (optCtx && typeof optCtx === "object") {
    ctxCache = _calcDayCtxCache.get(optCtx);
    if (!ctxCache || ctxCache.rev !== dbDataRevision) {
      ctxCache = { rev: dbDataRevision, map: new Map() };
      _calcDayCtxCache.set(optCtx, ctxCache);
    }
    if (ctxCache.map.has(dN)) return ctxCache.map.get(dN);
  }
  const meta = getDayMeta(dN, optCtx);
  const useCache = !optCtx && meta.valid;
  const cacheKey = useCache ? `${currentYear}-${currentMonth}-${dbDataRevision}-${dN}` : "";
  if (useCache && calcDayRenderCache && calcDayRenderCache[cacheKey]) {
    return calcDayRenderCache[cacheKey];
  }
  const m = (optCtx && optCtx.m) ? optCtx.m : ensureMonth();
  const rawDayRec = (meta.valid && m && m.days && hasOwn(m.days, String(dN))) ? m.days[dN] : null;
  const d = (rawDayRec && typeof rawDayRec === "object" && !Array.isArray(rawDayRec)) ? rawDayRec : createEmptyDay();

  const bmCash = Array(9).fill(0);
  const dvCash = Array(9).fill(0);
  const staffChot = Array(9).fill(0);
  const staffNop = Array(9).fill(0);
  const staffDiff = Array(9).fill(0);
  const totalDenoms = Array(9).fill(0);

  // khoản thẻ NV khác lên hộ đang chờ QL duyệt -> tính TẠM ngay cho NV nhận (+) và trừ khỏi NV đang giữ (−)
  // => tổng cửa hàng không đổi, không bao giờ bị tính 2 lần.
  const cardAdj = getPendingCardClaimState(d).adjVals;
  for (let s = 0; s < 9; s++) {
    let b = 0, v = 0;
    BM_ROWS.forEach(r => b += (clampMoneyInt(d.vals?.[r.key]?.[s]) + (cardAdj[r.key] ? clampMoneyInt(cardAdj[r.key][s]) : 0)) * r.sign);
    DV_ROWS.forEach(r => v += clampMoneyInt(d.vals?.[r.key]?.[s]) * r.sign);
    bmCash[s] = b;
    dvCash[s] = v;
    staffChot[s] = b + v;

    let nop = 0;
    for (let k = 0; k < 9; k++) {
      const cnt = clampDenomQty(d.staffDenoms?.[s]?.[k]);
      totalDenoms[k] += cnt;
      nop += cnt * DENOMS[k];
    }
    staffNop[s] = nop;
    staffDiff[s] = nop - staffChot[s];
  }

  const tongBM = bmCash.reduce((a, b) => a + b, 0);
  const tongDV = dvCash.reduce((a, b) => a + b, 0);
  const tongChot = tongBM + tongDV;
  const tongNopNV = staffNop.reduce((a, b) => a + b, 0);
  const tongDiffNV = tongNopNV - tongChot;

  // Công nợ N-1 / N-2 (Tự động + cho phép chỉnh sửa thủ công có xác nhận trong V2.3)
  let auto_n1_erp = 0, auto_n1_dv = 0, auto_n2_erp = 0, auto_n2_dv = 0;
  if (meta.valid && meta.isOff) {
    if (dN === 1) {
      auto_n1_erp = clampMoneyInt(m.prevERP);
      auto_n1_dv = clampMoneyInt(m.prevDV);
    } else {
      const prev = calcDay(dN - 1, optCtx);
      // V20.1: hôm trước đã nộp bớt trong ngày (nộp 2 lần) -> phần dồn sang ngày nghỉ chỉ còn số chưa nộp.
      auto_n1_erp = prev.tongBM - (prev.nopDayERP || 0);
      auto_n1_dv = prev.tongDV - (prev.nopDayDV || 0);
      if (prev.meta.isOff && dN >= 2) {
        auto_n2_erp = prev.n1_erp + prev.n2_erp;
        auto_n2_dv = prev.n1_dv + prev.n2_dv;
      }
    }
  }
  const ov = (d.debtOverride && typeof d.debtOverride === "object") ? d.debtOverride : {};
  /** @param {string} k */
  const hasOv = (k) => {
    /** @type {unknown} */
    const v = ov[k];
    return v !== null && v !== undefined && v !== "" && Number.isFinite(Number(v));
  };
  const debtManual = {
    n1_erp: hasOv("n1_erp"),
    n1_dv: hasOv("n1_dv"),
    n2_erp: hasOv("n2_erp"),
    n2_dv: hasOv("n2_dv")
  };
  const autoDebt = {
    n1_erp: auto_n1_erp,
    n1_dv: auto_n1_dv,
    n2_erp: auto_n2_erp,
    n2_dv: auto_n2_dv
  };
  const n1_erp = debtManual.n1_erp ? clampMoneyInt(ov.n1_erp) : auto_n1_erp;
  const n1_dv  = debtManual.n1_dv  ? clampMoneyInt(ov.n1_dv)  : auto_n1_dv;
  const n2_erp = debtManual.n2_erp ? clampMoneyInt(ov.n2_erp) : auto_n2_erp;
  const n2_dv  = debtManual.n2_dv  ? clampMoneyInt(ov.n2_dv)  : auto_n2_dv;

  // V20.1: tiền đã nộp trong ngày (hôm đi nộp 2 lần) — trừ vào tổng công nợ cuối ngày.
  const nopDayERP = clampMoneyInt(d.nopDay_ERP);
  const nopDayDV = clampMoneyInt(d.nopDay_DV);
  const manualNotes = nopDayERP + nopDayDV > 0 ? manualDepositedNotes(d) : null;
  const nopDayDenoms = manualNotes || depositedFromShift1(d, nopDayERP + nopDayDV);

  // GỘP CÔNG NỢ N-1/N-2 VÀO PHIẾU NỘP. Ngày "không nộp" (CN, lễ, T7 không nộp) cộng dồn công nợ ngày trước;
  // tiền mặt của các ngày đó vẫn nằm trong két -> khi chia mệnh giá & in giấy nộp của ngày cuối chuỗi, lấy TỔNG tờ tiền
  // của cả chuỗi ngày và chia theo TỔNG công nợ (ERP / DV 098). debtMerge: "" = tự động, "on" = luôn gộp, "off" = chỉ tiền trong ngày.
  const debtChainDays = [dN];
  let debtChainHitsPrevMonth = false;
  if (meta.valid) {
    let cur = dN, curMeta = meta;
    while (curMeta.valid && curMeta.isOff) {
      if (cur - 1 < 1) { debtChainHitsPrevMonth = true; break; }
      cur -= 1;
      debtChainDays.push(cur);
      curMeta = getDayMeta(cur, optCtx);
    }
  }
  const hasCarriedDebt = [n1_erp, n1_dv, n2_erp, n2_dv].some(v => v !== 0); // V27.3: ERP và DV bù trừ nhau về 0 thì vẫn là còn công nợ
  const debtMergeMode = (d.debtMerge === "on" || d.debtMerge === "off") ? d.debtMerge : "";
  const hasManualSplit = (Array.isArray(d.splitBM) && d.splitBM.length === 9) || (Array.isArray(d.splitDV) && d.splitDV.length === 9);
  // V27.5: chuỗi nghỉ chạm đầu tháng thì gộp luôn tiền cuối tháng trước, miễn là tồn đầu tháng khớp công nợ cuối tháng trước.
  const debtPrevCash = debtChainHitsPrevMonth && hasCarriedDebt ? getPrevMonthCash(calcDay, m, optCtx?.year || currentYear, optCtx?.month || currentMonth) : null;
  const hasEarlierCash = debtChainDays.length > 1 || !!debtPrevCash;
  const debtMergeAuto = hasCarriedDebt && hasEarlierCash && (!debtChainHitsPrevMonth || !!debtPrevCash?.fits) && !d.locked && !hasManualSplit;
  const debtMerged = hasEarlierCash && hasCarriedDebt && (debtMergeMode === "on" || (debtMergeMode === "" && debtMergeAuto));
  let splitPool = totalDenoms;
  let depositedBeforeAmt = 0; // tiền đã nộp trước trong ngày của các ngày trong chuỗi gộp (không kể ngày này)
  const dep = { known: Array(9).fill(0), rest: 0 };
  const debtChainShown = [dN]; // các ngày trong chuỗi CÓ tiền (để hiển thị; ngày trống không ghi ra)
  if (debtChainDays.length > 1) {
    if (debtMerged) splitPool = totalDenoms.slice();
    debtChainDays.slice(1).forEach(pd => {
      const pc = calcDay(pd, optCtx);
      const hasMoney = pc.tongBM !== 0 || pc.tongDV !== 0 || pc.totalDenoms.some(x => x);
      if (hasMoney) debtChainShown.push(pd);
      if (debtMerged) {
        for (let k = 0; k < 9; k++) splitPool[k] += (Number(pc.totalDenoms[k]) || 0);
        depositedBeforeAmt += (pc.nopDayERP || 0) + (pc.nopDayDV || 0);
        addDeposited(dep, pc);
      }
    });
  }
  if (debtMerged && debtPrevCash) {
    splitPool = splitPool.map((t, k) => t + debtPrevCash.denoms[k]);
    depositedBeforeAmt += debtPrevCash.deposited;
    dep.rest += debtPrevCash.depositedRest;
    debtPrevCash.depositedKnown.forEach((n, k) => { dep.known[k] += n; });
  }
  // V20.1: hôm nộp 2 lần — giấy nộp cuối ngày chỉ in PHẦN CÒN LẠI. Tờ tiền NV đã đếm vẫn gồm cả số đã nộp trước,
  // nên tách bớt đúng số đã nộp trước (của ngày này + các ngày trong chuỗi gộp) khỏi tổng tờ rồi mới chia BM / DV.
  // V30.4: trừ đúng tờ của ca 1 khi ghép được, chỉ phần không ghép được mới phải đoán.
  depositedBeforeAmt += nopDayERP + nopDayDV;
  addDeposited(dep, /** @type {HniDayCalc} */ ({ nopDayDenoms, nopDayERP, nopDayDV }));
  const cashBefore = splitPool;
  if (depositedBeforeAmt > 0) splitPool = removeDepositedFromPool(splitPool, dep.rest, dep.known);
  const depositedDenoms = cashBefore.map((t, k) => t - splitPool[k]);
  const net = netSplitTargets((debtMerged ? (tongBM + n1_erp + n2_erp) : tongBM) - nopDayERP,
    (debtMerged ? (tongDV + n1_dv + n2_dv) : tongDV) - nopDayDV);
  const splitTargetBM = net.bm, splitTargetDV = net.dv;

  // Chia mệnh giá BM / DV
  const splitBM = (Array.isArray(d.splitBM) && d.splitBM.length === 9)
    ? Array.from({ length: 9 }, (_, i) => clampDenomQty(d.splitBM?.[i]))
    : splitPoolForBM(splitPool, splitTargetBM, net.offset);
  const splitDV = (Array.isArray(d.splitDV) && d.splitDV.length === 9)
    ? Array.from({ length: 9 }, (_, i) => clampDenomQty(d.splitDV?.[i]))
    : splitPool.map((t, i) => Math.max(0, t - splitBM[i]));
  const remDenoms = splitPool.map((t, i) => t - splitBM[i] - splitDV[i]);

  const sumSplitBM = splitBM.reduce((s, c, i) => s + c * DENOMS[i], 0);
  const sumSplitDV = splitDV.reduce((s, c, i) => s + c * DENOMS[i], 0);
  const diffSplitBM = sumSplitBM - splitTargetBM;
  const diffSplitDV = sumSplitDV - splitTargetDV;

  const resultObj = {
    meta, bmCash, dvCash, staffChot, staffNop, staffDiff,
    totalDenoms, tongBM, tongDV, tongChot, tongNopNV, tongDiffNV,
    n1_erp, n1_dv, n2_erp, n2_dv, autoDebt, debtManual,
    nopDayERP, nopDayDV, nopDayDenoms, nopDayDenomsManual: !!manualNotes,
    totalDebtERP: tongBM + n1_erp + n2_erp - nopDayERP,
    totalDebtDV: tongDV + n1_dv + n2_dv - nopDayDV,
    splitBM, splitDV, remDenoms, sumSplitBM, sumSplitDV, diffSplitBM, diffSplitDV,
    splitPool, splitTargetBM, splitTargetDV, splitOffset: net.offset, depositedDenoms, depositedBeforeAmt, depositedGuessed: dep.rest > 0,
    debtMerged, debtMergeMode, debtMergeAuto, hasCarriedDebt,
    debtChainDays: debtChainShown.sort((a, b) => a - b), debtChainAll: debtChainDays.slice().sort((a, b) => a - b), debtChainHitsPrevMonth, debtPrevCash
  };
  if (useCache) {
    const renderCache = calcDayRenderCache || setCalcDayRenderCache({}) || {};
    renderCache[cacheKey] = resultObj;
  }
  if (ctxCache) ctxCache.map.set(dN, resultObj);
  return resultObj;
}
/** @param {number | null | undefined} day */
export function isDayLocked(day) {
  const dayN = parseStrictIntIndex(day);
  if (!Number.isInteger(dayN) || dayN < 1 || dayN > 31) return false;
  const m = ensureMonth();
  const dRec = (m && m.days && hasOwn(m.days, String(dayN))) ? m.days[dayN] : null;
  return !!(dRec && dRec.locked);
}
