// Lõi đồng bộ thuần (trước V16.4 là 07-cloud-sync/00-sync-core.js): 4 nhóm hàm
//   1. Chuẩn hóa dữ liệu ngày/tháng trước khi lên Cloud (extractDayForCloud, extractMonthMetaForCloud, ...)
//   2. (V21.2 tách sang sync-slot-projection.js) Tách / ghép lát dữ liệu theo cột NV (dayStaff) và phần dùng chung (dayShared)
//   3. Gộp 3 bên: bản gốc chung, bản máy này, bản Cloud (mergeDayThreeWay và 6 bước con, mergeMonthMetaThreeWay, ...)
//   4. So sánh khác biệt có ý nghĩa (hasStaffSlotMeaningfulDiff, hasManagerBusinessDayDiff)
// Module thuần: không gọi Firebase, giao diện hay localStorage, không đọc biến trạng thái của app — chỉ nhận dữ liệu
// qua tham số và trả kết quả. ESLint (tools/lint/lint.mjs) chặn mọi tên không được import.

import { manualDepositedNotes } from "./deposit-split.js";
import { BM_ROWS, DAY_LOG_MAX, DEFAULT_STAFF, DV_ROWS, SHARED_REPORT_TEXT_CAP, SHARED_REPORT_TOTAL_CAP, SHARED_REPORT_TYPES, VALID_ALL_ROW_KEYS_SET, VALID_CARD_KEYS_SET } from "./app-constants.js";
import { buildStaffErpHashes } from "./erp-hash.js";
import { slotOf } from "./day-staff.js";
import { clampDenomQty, clampMoneyInt, cleanIdStr, cleanTextCap, createEmptyDay, dedupeCsvTokens, sanitizeBankDeps, sanitizeCardClaimList, sanitizeCardPool, sanitizeCkClaimList, sanitizeHd098Obj, sanitizeMgrReceipt, sanitizeStaffConfirm } from "./data-sanitize.js";
import { ckDvItemToken, parseCkDvPTx, sanitizeCkDvReportObj, serializeCkDvPTx } from "./ckdv-sanitize.js";

// V25.0: tổng từng NV trong file báo cáo (tính lúc nạp), để máy khác biết có đơn mới sau khi NV đã chốt mà không phải đọc lại file.
/** @param {unknown} input @returns {Record<string, number[]> | null} */
export function sanitizeReportSums(input) {
  if (!input || typeof input !== "object" || Array.isArray(input)) return null;
  const raw = /** @type {Record<string, unknown[]>} */ (input);
  /** @type {Record<string, number[]>} */
  const out = {};
  ["erp", "dv098", "bank"].forEach(k => {
    if (Array.isArray(raw[k])) out[k] = Array.from({ length: 9 }, (_, s) => clampMoneyInt(raw[k][s]));
  });
  return Object.keys(out).length ? out : null;
}

/** @param {any} raw @returns {Record<string, { text: string, fileName: string, uploadedAt: number, by: string, sums?: Record<string, number[]> }>} */
export function sanitizeSharedReports(raw) {
  /** @type {Record<string, { text: string, fileName: string, uploadedAt: number, by: string, sums?: Record<string, number[]> }>} */
  const out = {};
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return out;
  let total = 0;
  SHARED_REPORT_TYPES.map(t => [t, raw[t]])
    .filter(([, r]) => r && typeof r === "object" && typeof r.text === "string" && r.text.trim())
    .sort((a, b) => (Number(b[1].uploadedAt) || 0) - (Number(a[1].uploadedAt) || 0))
    .forEach(([t, r]) => {
      const text = r.text.length > SHARED_REPORT_TEXT_CAP ? "" : r.text;
      if (!text || total + text.length > SHARED_REPORT_TOTAL_CAP) return;
      total += text.length;
      const up = Number(r.uploadedAt);
      out[t] = {
        text,
        fileName: cleanTextCap(String(r.fileName || ""), 120),
        uploadedAt: (Number.isFinite(up) && up > 0) ? Math.floor(up) : 0,
        by: cleanTextCap(String(r.by || ""), 60)
      };
      const sums = sanitizeReportSums(r.sums);
      if (sums) out[t].sums = sums;
    });
  return out;
}

/** @param {unknown} rawItems @returns {{ id: string, key: string, staffIdx: number, amount: number, detail: string }[]} */
function sanitizeDayCardItems(rawItems) {
  const seen = new Set();
  /** @type {{ id: string, key: string, staffIdx: number, amount: number, detail: string }[]} */
  const out = [];
  if (!Array.isArray(rawItems)) return out;
  rawItems.forEach((it) => {
    if (!it || typeof it !== "object") return;
    const k = String(it.key || "");
    const si = Number(it.staffIdx);
    if (!VALID_CARD_KEYS_SET.has(k) || !Number.isInteger(si) || si < 0 || si > 8) return;
    const id = cleanIdStr(it.id, 64);
    if (id && seen.has(id)) return;
    if (id) seen.add(id);
    out.push({ id, key: k, staffIdx: si, amount: clampMoneyInt(it.amount), detail: cleanTextCap(it.detail || "", 220) });
  });
  return out;
}

/** Bản ngày gọn để gửi lên Cloud (bỏ phần chỉ có trên máy). @param {any} dayObj @returns {HniDay} */
export function extractDayForCloud(dayObj) {
  if (!dayObj || typeof dayObj !== "object" || Array.isArray(dayObj)) {
    const empty = createEmptyDay();
    delete empty.undoSnapshot;
    return empty;
  }
  /** @param {unknown} v */
  const sanitizeDebtVal = (v) => (v !== null && v !== undefined && v !== "" && Number.isFinite(Number(v))) ? clampMoneyInt(v) : null;
  const rawSat = String(dayObj.satSubmit || "");
  const cleanSat = (rawSat === "Có" || rawSat === "Không") ? rawSat : "";

  const cleanCardItems = sanitizeDayCardItems(dayObj.cardItems);

  // Chuẩn hóa & chống trùng lặp bccsCcqItems
  const seenCcqIds = new Set();
  /** @type {{ id: string, label: string, amount: number, hintStaffIdx: number, assignedStaffIdx: number, status: string, applied: boolean }[]} */
  const cleanCcqItems = [];
  if (Array.isArray(dayObj.bccsCcqItems)) {
    dayObj.bccsCcqItems.forEach((/** @type {HniCcqItem} */ it) => {
      if (!it || typeof it !== "object") return;
      const amt = clampMoneyInt(it.amount);
      if (amt === 0) return;
      const id = cleanIdStr(it.id, 64);
      if (id && seenCcqIds.has(id)) return;
      if (id) seenCcqIds.add(id);
      const st = (it.status === "applied" || it.status === "skipped") ? it.status : "pending";
      const hIdx = slotOf(it.hintStaffIdx);
      const aIdx = st === "applied" ? slotOf(it.assignedStaffIdx) : -1;
      cleanCcqItems.push({
        id,
        label: cleanTextCap(it.label || "Chuyển chủ quyền không cấp SIM", 160),
        amount: amt,
        hintStaffIdx: hIdx,
        assignedStaffIdx: aIdx,
        status: (st === "applied" && aIdx < 0) ? "pending" : st,
        applied: (st === "applied" && aIdx >= 0)
      });
    });
  }

  // Chuẩn hóa & chống trùng lặp dayLog (tối đa DAY_LOG_MAX dòng)
  const seenDayLog = new Set();
  /** @type {{ ts: number, time: string, who: string, msg: string }[]} */
  const cleanDayLog = [];
  if (Array.isArray(dayObj.dayLog)) {
    dayObj.dayLog.forEach((/** @type {HniDayLogEntry} */ item) => {
      if (!item || typeof item !== "object" || !item.msg) return;
      const ts = Number.isFinite(Number(item.ts)) ? Math.round(Number(item.ts)) : 0;
      const who = cleanTextCap(item.who || "", 60);
      const msg = cleanTextCap(item.msg || "", 240);
      const sig = `${Math.floor(ts / 1000)}|${who}|${msg}`;
      if (seenDayLog.has(sig)) return;
      seenDayLog.add(sig);
      cleanDayLog.push({ ts, time: cleanTextCap(item.time || "", 20), who, msg });
    });
    cleanDayLog.sort((a, b) => a.ts - b.ts);
  }

  // Tách bỏ undoSnapshot (chỉ dùng nội bộ từng máy) + chuẩn hóa toàn bộ trường dữ liệu
  /** @type {HniDay} */
  const clean = {
    vals: /** @type {Record<string, number[]>} */ ({}),
    staffDenoms: Array.from({ length: 9 }, (_, s) =>
      Array.from({ length: 9 }, (_, k) => clampDenomQty(dayObj.staffDenoms?.[s]?.[k]))
    ),
    splitBM: (Array.isArray(dayObj.splitBM) && dayObj.splitBM.length === 9) ? dayObj.splitBM.map((/** @type {unknown} */ x) => clampDenomQty(x)) : null,
    splitDV: (Array.isArray(dayObj.splitDV) && dayObj.splitDV.length === 9) ? dayObj.splitDV.map((/** @type {unknown} */ x) => clampDenomQty(x)) : null,
    nopN1_ERP: clampMoneyInt(dayObj.nopN1_ERP),
    nopN1_DV: clampMoneyInt(dayObj.nopN1_DV),
    debtOverride: {
      n1_erp: sanitizeDebtVal(dayObj.debtOverride?.n1_erp),
      n1_dv: sanitizeDebtVal(dayObj.debtOverride?.n1_dv),
      n2_erp: sanitizeDebtVal(dayObj.debtOverride?.n2_erp),
      n2_dv: sanitizeDebtVal(dayObj.debtOverride?.n2_dv)
    },
    satSubmit: cleanSat,
    debtMerge: (dayObj.debtMerge === "on" || dayObj.debtMerge === "off") ? dayObj.debtMerge : "",
    note: cleanTextCap(dayObj.note || "", 4000),
    staffNotes: Array.from({ length: 9 }, (_, s) => cleanTextCap(dayObj.staffNotes?.[s] || "", 1500)),
    locked: !!dayObj.locked,
    autoLocked: Math.max(0, Math.round(Number(dayObj.autoLocked) || 0)),
    staffShifts: Array.from({ length: 9 }, (_, s) => (dayObj.staffShifts?.[s] === "ca1") ? "ca1" : "ca2"),
    staffConfirms: Array.from({ length: 9 }, (_, s) => sanitizeStaffConfirm(dayObj.staffConfirms?.[s])),
    ckClaims: Array.from({ length: 9 }, (_, s) => sanitizeCkClaimList(dayObj.ckClaims?.[s])),
    cardClaims: Array.from({ length: 9 }, (_, s) => sanitizeCardClaimList(dayObj.cardClaims?.[s], s)),
    mgrReceipt: sanitizeMgrReceipt(dayObj.mgrReceipt),
    shiftTimes: {
      ca1: cleanTextCap(dayObj.shiftTimes?.ca1 || "15:00", 20),
      ca2: cleanTextCap(dayObj.shiftTimes?.ca2 || "22:00", 20)
    },
    cardItems: cleanCardItems,
    cardPool: sanitizeCardPool(dayObj.cardPool),
    ckDvReport: (() => {
      const rep = sanitizeCkDvReportObj(dayObj.ckDvReport);
      if (Array.isArray(dayObj.ckExcludes) && dayObj.ckExcludes.length) {
        const baseRep = rep || { total: 0, count: 0, fileName: "", uploadedAt: 0, items: [], excludedItems: [], excludedTotal: 0, pruned: false };
        const mergedRep = sanitizeCkDvReportObj({
          ...baseRep,
          excludedItems: [...(baseRep.excludedItems || []), ...dayObj.ckExcludes]
        });
        if (mergedRep) {
          const seenExcl = new Set();
          mergedRep.excludedItems = mergedRep.excludedItems.filter((/** @type {HniBankTxn} */ it) => {
            const sig = `${it.date || ""}|${it.counterAcc || ""}|${it.ref || ""}|${it.desc || ""}|${it.amount || 0}`;
            if (seenExcl.has(sig)) return false;
            seenExcl.add(sig);
            return true;
          });
          mergedRep.excludedTotal = mergedRep.excludedItems.reduce((/** @type {number} */ a, /** @type {HniBankTxn} */ b) => a + (Number(b.amount) || 0), 0);
          return mergedRep;
        }
      }
      return rep;
    })(),
    sharedReports: sanitizeSharedReports(dayObj.sharedReports),
    hd098: sanitizeHd098Obj(dayObj.hd098),
    bccsCcqItems: cleanCcqItems,
    dayStaffOverrides: (() => {
      /** @type {Record<string, HniStaff>} */
      const out = {};
      if (dayObj.dayStaffOverrides && typeof dayObj.dayStaffOverrides === "object" && !Array.isArray(dayObj.dayStaffOverrides)) {
        Object.keys(dayObj.dayStaffOverrides).forEach(sk => {
          const idx = Number(sk);
          if (!Number.isInteger(idx) || idx < 0 || idx > 8) return;
          const ov = dayObj.dayStaffOverrides[sk];
          if (ov && typeof ov === "object" && ov.name && String(ov.name).trim()) {
            const ovErp = cleanTextCap(dedupeCsvTokens(ov.erpCode || ""), 60);
            const ovHashes = buildStaffErpHashes(ovErp, ov.erpHashes);
            /** @type {HniStaff} */
            const ovOut = {
              name: cleanTextCap(String(ov.name).trim(), 40),
              fullName: cleanTextCap(String(ov.fullName || "").trim(), 80),
              erpCode: ovErp,
              bccs: cleanTextCap(dedupeCsvTokens(ov.bccs || ""), 160)
            };
            if (ovHashes.length) ovOut.erpHashes = ovHashes;
            out[String(idx)] = ovOut;
          }
        });
      }
      return out;
    })(),
    calcLog: (() => {
      /** @type {Record<string, { time: string, expr: string, result: number }[]>} */
      const out = {};
      if (dayObj.calcLog && typeof dayObj.calcLog === "object" && !Array.isArray(dayObj.calcLog)) {
        Object.keys(dayObj.calcLog).forEach(lk => {
          const mLk = String(lk).match(/^([a-z0-9_]+)-([0-8])$/);
          if (!mLk || !VALID_ALL_ROW_KEYS_SET.has(mLk[1])) return;
          if (Array.isArray(dayObj.calcLog[lk]) && dayObj.calcLog[lk].length) {
            out[lk] = dayObj.calcLog[lk].slice(-8).map((e) => ({
              time: cleanTextCap(e?.time || "", 20),
              expr: cleanTextCap(e?.expr || "", 80),
              result: clampMoneyInt(e?.result)
            }));
          }
        });
      }
      return out;
    })(),
    dayLog: cleanDayLog.slice(-DAY_LOG_MAX),
    slotMergedAt: (() => {
      /** @type {Record<string, number>} */
      const out = {};
      if (dayObj.slotMergedAt && typeof dayObj.slotMergedAt === "object" && !Array.isArray(dayObj.slotMergedAt)) {
        for (let s = 0; s <= 8; s++) {
          const t = Math.round(Number(dayObj.slotMergedAt[String(s)]) || 0);
          if (t > 0) out[String(s)] = t;
        }
      }
      return out;
    })(),
    sharedMergedAt: Math.max(0, Math.round(Number(dayObj.sharedMergedAt) || 0))
  };
  [...BM_ROWS, ...DV_ROWS].forEach(r => {
    clean.vals[r.key] = Array.from({ length: 9 }, (_, s) => clampMoneyInt(dayObj.vals?.[r.key]?.[s]));
  });
  // V20.1: tiền nộp trong ngày — chỉ ghi khi khác 0 để ngày cũ không đổi dữ liệu (tránh đẩy lại cả tháng lên Cloud).
  const nopDayERP = clampMoneyInt(dayObj.nopDay_ERP);
  const nopDayDV = clampMoneyInt(dayObj.nopDay_DV);
  if (nopDayERP !== 0) /** @type {HniDay} */ (clean).nopDay_ERP = nopDayERP;
  if (nopDayDV !== 0) /** @type {HniDay} */ (clean).nopDay_DV = nopDayDV;
  const nopNotes = manualDepositedNotes(dayObj);
  if (nopNotes) /** @type {HniDay} */ (clean).nopDay_Den = nopNotes;
  return clean;
}

/** @param {any} m @returns {{ defaultSatSubmit: string, depositorKey: string, prevERP: number, prevDV: number, holidays: number[], staff: HniStaff[], mergeFrom: number, mergeTo: number, mergeSplitBM: number[] | null, mergeSplitDV: number[] | null, staffReviewedAt: number, backedUpAt: number, prunedAt: number, bankDeps: ReturnType<typeof sanitizeBankDeps>, [k: string]: unknown }} */
export function extractMonthMetaForCloud(m) {
  const srcM = (m && typeof m === "object") ? m : {};
  const hols = Array.isArray(srcM.holidays)
    ? Array.from(new Set(srcM.holidays.map((/** @type {any} */ x) => parseInt(x, 10)).filter((/** @type {number} */ n) => n >= 1 && n <= 31))).sort((a, b) => a - b)
    : [];
  const staff = Array.from({ length: 9 }, (_, idx) => {
    const rawSt = (Array.isArray(srcM.staff) && srcM.staff[idx] && typeof srcM.staff[idx] === "object")
      ? srcM.staff[idx]
      : DEFAULT_STAFF[idx];
    const erpCodeClean = cleanTextCap(dedupeCsvTokens(rawSt.erpCode || ""), 60);
    const hashes = buildStaffErpHashes(erpCodeClean, rawSt.erpHashes);
    /** @type {HniStaff} */
    const stOut = {
      name: cleanTextCap(String(rawSt.name || DEFAULT_STAFF[idx].name).trim(), 40),
      erpCode: erpCodeClean,
      bccs: cleanTextCap(dedupeCsvTokens(rawSt.bccs || ""), 180)
    };
    const fullNameClean = cleanTextCap(String(rawSt.fullName || "").trim(), 80);
    if (fullNameClean) stOut.fullName = fullNameClean;
    if (hashes.length) stOut.erpHashes = hashes;
    return stOut;
  });
  const mFrom = Math.max(1, Math.min(31, parseInt(srcM.mergeFrom, 10) || 1));
  const mTo = Math.max(mFrom, Math.min(31, parseInt(srcM.mergeTo, 10) || mFrom));
  return {
    defaultSatSubmit: (srcM.defaultSatSubmit === "Không") ? "Không" : "Có",
    depositorKey: cleanTextCap(String(srcM.depositorKey || "toan").trim(), 40) || "toan",
    prevERP: clampMoneyInt(srcM.prevERP),
    prevDV: clampMoneyInt(srcM.prevDV),
    holidays: hols,
    staff,
    mergeFrom: mFrom,
    mergeTo: mTo,
    mergeSplitBM: (Array.isArray(srcM.mergeSplitBM) && srcM.mergeSplitBM.length === 9) ? srcM.mergeSplitBM.map((/** @type {unknown} */ x) => clampDenomQty(x)) : null,
    mergeSplitDV: (Array.isArray(srcM.mergeSplitDV) && srcM.mergeSplitDV.length === 9) ? srcM.mergeSplitDV.map((/** @type {unknown} */ x) => clampDenomQty(x)) : null,
    staffReviewedAt: Math.max(0, Math.min(4102444800000, Math.round(Number(srcM.staffReviewedAt) || 0))), // QL đã xác nhận nhân sự đầu tháng
    backedUpAt: Math.max(0, Math.min(4102444800000, Math.round(Number(srcM.backedUpAt) || 0))), // đã tải sao lưu tháng này (đồng bộ Cloud -> mọi máy, mọi phiên bản)
    prunedAt: Math.max(0, Math.min(4102444800000, Math.round(Number(srcM.prunedAt) || 0))), // đã nén gọn báo cáo thô tháng cũ
    bankDeps: sanitizeBankDeps(srcM.bankDeps) // sao kê nộp tiền NH để đối chiếu giấy nộp
  };
}

/** @param {any} mRaw @returns {{ defaultSatSubmit: string, holidays: number[], staff: HniStaff[] }} */
export function extractMonthMetaStaffForCloud(mRaw) {
  const meta = extractMonthMetaForCloud(mRaw);
  const srcStaff = (mRaw && Array.isArray(mRaw.staff)) ? mRaw.staff : [];
  const staff = Array.from({ length: 9 }, (_, idx) => {
    const st = meta.staff[idx] || DEFAULT_STAFF[idx];
    const rawSt = srcStaff[idx] || st;
    const hashes = buildStaffErpHashes(st.erpCode || rawSt.erpCode || "", st.erpHashes || rawSt.erpHashes);
    return {
      name: cleanTextCap(String(st.name || DEFAULT_STAFF[idx].name).trim(), 40),
      fullName: cleanTextCap(String(st.fullName || rawSt.fullName || "").trim(), 80),
      erpCode: "",
      erpHashes: hashes,
      bccs: cleanTextCap(dedupeCsvTokens(st.bccs || ""), 180)
    };
  });
  return {
    defaultSatSubmit: (meta.defaultSatSubmit === "Không") ? "Không" : "Có",
    holidays: Array.isArray(meta.holidays) ? meta.holidays : [],
    staff
  };
}

/** @param {unknown} dayRaw @returns {Record<string, any>} */
export function extractDayPublicForCloud(dayRaw) {
  const d = extractDayForCloud(dayRaw);
  /** @type {Record<string, HniStaff>} */
  const ovOut = {};
  if (d.dayStaffOverrides && typeof d.dayStaffOverrides === "object") {
    Object.keys(d.dayStaffOverrides).forEach(sk => {
      const idx = Number(sk);
      const ov = d.dayStaffOverrides[sk];
      if (!Number.isInteger(idx) || idx < 0 || idx > 8 || !ov || !ov.name) return;
      const hashes = buildStaffErpHashes(ov.erpCode || "", ov.erpHashes);
      ovOut[String(idx)] = {
        name: cleanTextCap(String(ov.name || "").trim(), 40),
        fullName: cleanTextCap(String(ov.fullName || "").trim(), 80),
        erpCode: "",
        erpHashes: hashes,
        bccs: cleanTextCap(dedupeCsvTokens(ov.bccs || ""), 160)
      };
    });
  }
  return {
    locked: !!d.locked,
    satSubmit: d.satSubmit || "",
    shiftTimes: d.shiftTimes || { ca1: "15:00", ca2: "22:00" },
    staffShifts: Array.isArray(d.staffShifts) ? d.staffShifts.slice(0, 9) : Array(9).fill("ca2"),
    dayStaffOverrides: ovOut,
    slotMergedAt: (d.slotMergedAt && typeof d.slotMergedAt === "object") ? d.slotMergedAt : {},
    sharedMergedAt: Math.max(0, Math.round(Number(d.sharedMergedAt) || 0)),
    sharedReports: d.sharedReports || {},
    ckDvReport: d.ckDvReport || null,
    ckClaims: Array.isArray(d.ckClaims) ? d.ckClaims : Array.from({ length: 9 }, () => /** @type {string[]} */ ([])),
    cardPool: Array.isArray(d.cardPool) ? d.cardPool : [],
    cardItems: Array.isArray(d.cardItems) ? d.cardItems : [],
    cardClaims: Array.isArray(d.cardClaims) ? d.cardClaims : Array.from({ length: 9 }, () => /** @type {HniCardClaim[]} */ ([])),
    bccsCcqItems: Array.isArray(d.bccsCcqItems) ? d.bccsCcqItems : []
  };
}

/** @param {string} mk @returns {Record<string, null>} */
export function buildMonthClearUpdates(mk) {
  /** @type {Record<string, null>} */
  const up = {};
  ["meta", "metaStaff", "dayPublic", "daySlots", "dayStaff", "dayShared"].forEach(b => { up[`months/${mk}/${b}`] = null; });
  for (let dk = 1; dk <= 31; dk++) up[`months/${mk}/days/${dk}`] = null;
  return up;
}

/** @param {unknown} dayRaw @returns {{ day: any, savedBytes: number }} */
export function stripDayHeavyDetails(dayRaw) {
  if (!dayRaw || typeof dayRaw !== "object") return { day: dayRaw, savedBytes: 0 };
  const strippedHeavy = dayHasUnprunedHeavyDetails(dayRaw);
  const beforeLen = JSON.stringify(dayRaw).length;
  const out = JSON.parse(JSON.stringify(dayRaw));
  out.sharedReports = {};
  if (out.ckDvReport && typeof out.ckDvReport === "object") {
    const prevTokens = out.ckDvReport.pTx ? parseCkDvPTx(out.ckDvReport.pTx) : [];
    const itemTokens = (Array.isArray(out.ckDvReport.items) ? out.ckDvReport.items : []).map(ckDvItemToken);
    const pTx = serializeCkDvPTx([...prevTokens, ...itemTokens]);
    const repId = cleanIdStr(out.ckDvReport.repId, 24);
    const keptManualExcl = Array.isArray(out.ckDvReport.excludedItems)
      ? out.ckDvReport.excludedItems.filter((/** @type {HniBankTxn} */ x) => x && x.manualExcluded === true)
      : [];
    const keptExclTotal = keptManualExcl.reduce((/** @type {number} */ sum, /** @type {HniBankTxn} */ it) => sum + clampMoneyInt(it?.amount), 0);
    out.ckDvReport = {
      total: Number(out.ckDvReport.total) || 0,
      count: Math.max(0, parseInt(out.ckDvReport.count, 10) || (Array.isArray(out.ckDvReport.items) ? out.ckDvReport.items.length : 0)),
      fileName: String(out.ckDvReport.fileName || ""),
      uploadedAt: Number(out.ckDvReport.uploadedAt) || 0,
      items: [],
      excludedItems: keptManualExcl,
      excludedTotal: keptExclTotal,
      pruned: true,
      ...(repId ? { repId } : {}),
      ...(pTx ? { pTx } : {})
    };
  }
  out.cardPool = listClaimedPoolCards(out); // V27.3: thẻ NV đang xin nhận còn được tính vào tiền của NV, bỏ đi thì số ngày đã khóa sẽ đổi
  out.hd098 = null;
  out.calcLog = {};
  out.dayLog = [];
  const afterLen = JSON.stringify(out).length;
  return { day: out, savedBytes: Math.max(strippedHeavy ? 1 : 0, beforeLen - afterLen) };
}

/** Thẻ trong kho chung đang có NV xin nhận. @param {HniDay} d @returns {HniDay["cardPool"]} */
function listClaimedPoolCards(d) {
  const claimed = new Set((Array.isArray(d.cardClaims) ? d.cardClaims : []).flatMap(a => Array.isArray(a) ? a : []).map(c => c && c.id).filter(Boolean));
  return (Array.isArray(d.cardPool) ? d.cardPool : []).filter(x => x && claimed.has(x.id));
}

/** @param {any} d @returns {boolean} */
export function dayHasUnprunedHeavyDetails(d) {
  if (!d || typeof d !== "object") return false;
  if (d.sharedReports && Object.keys(d.sharedReports).length > 0) return true;
  if (d.ckDvReport && typeof d.ckDvReport === "object") {
    if (Array.isArray(d.ckDvReport.items) && d.ckDvReport.items.length > 0) return true;
    if (Array.isArray(d.ckDvReport.excludedItems) && d.ckDvReport.excludedItems.some((/** @type {HniBankTxn} */ x) => x && x.manualExcluded !== true)) return true;
  }
  if (Array.isArray(d.cardPool) && d.cardPool.length > listClaimedPoolCards(d).length) return true;
  if (d.hd098) return true;
  if (d.calcLog && Object.keys(d.calcLog).length > 0) return true;
  if (Array.isArray(d.dayLog) && d.dayLog.length > 0) return true;
  return false;
}

/** @param {HniDay} dayObj @param {number} prunedAtMs @returns {boolean} */
export function hasPostPruneReportDetails(dayObj, prunedAtMs) {
  const pMs = Number(prunedAtMs) || 0;
  if (!(pMs > 0) || !dayObj || typeof dayObj !== "object") return false;
  const ck = dayObj.ckDvReport;
  if (ck && typeof ck === "object" && Number(ck.uploadedAt) > pMs
      && (!ck.pruned || dayHasUnprunedHeavyDetails({ ckDvReport: ck }))) {
    return true;
  }
  if (dayObj.hd098 && typeof dayObj.hd098 === "object" && Number(dayObj.hd098.uploadedAt) > pMs) return true;
  if (dayObj.sharedReports && typeof dayObj.sharedReports === "object"
      && Object.values(dayObj.sharedReports).some((sr) => Number(sr?.uploadedAt) > pMs)) {
    return true;
  }
  return false;
}
