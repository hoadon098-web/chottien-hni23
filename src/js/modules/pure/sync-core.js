// Lõi đồng bộ thuần (trước V16.4 là 07-cloud-sync/00-sync-core.js): 4 nhóm hàm
//   1. Chuẩn hóa dữ liệu ngày/tháng trước khi lên Cloud (extractDayForCloud, extractMonthMetaForCloud, ...)
//   2. Tách / ghép lát dữ liệu theo cột NV (dayStaff) và phần dùng chung (dayShared)
//   3. Gộp 3 bên: bản gốc chung, bản máy này, bản Cloud (mergeDayThreeWay và 6 bước con, mergeMonthMetaThreeWay, ...)
//   4. So sánh khác biệt có ý nghĩa (hasStaffSlotMeaningfulDiff, hasManagerBusinessDayDiff)
// Module thuần: không gọi Firebase, giao diện hay localStorage, không đọc biến trạng thái của app — chỉ nhận dữ liệu
// qua tham số và trả kết quả. ESLint (tools/lint/lint.mjs) chặn mọi tên không được import.

import { BM_ROWS, DAY_LOG_MAX, DEFAULT_STAFF, DV_ROWS, SHARED_REPORT_TEXT_CAP, SHARED_REPORT_TOTAL_CAP, SHARED_REPORT_TYPES, VALID_ALL_ROW_KEYS_SET, VALID_CARD_KEYS_SET } from "./app-constants.js";
import { buildStaffErpHashes } from "./erp-hash.js";
import { ckDvItemToken, clampDenomQty, clampMoneyInt, cleanIdStr, cleanTextCap, createEmptyDay, dedupeCsvTokens, parseCkDvPTx, sanitizeBankDeps, sanitizeCardClaimList, sanitizeCardPool, sanitizeCkClaimList, sanitizeCkDvReportObj, sanitizeHd098Obj, sanitizeMgrReceipt, sanitizeStaffConfirm, serializeCkDvPTx } from "./data-sanitize.js";
import { reconcileOverlaySlotCkClaims } from "./ckdv-merge.js";

/** @param {any} raw @returns {Record<string, { text: string, fileName: string, uploadedAt: number, by: string }>} */
export function sanitizeSharedReports(raw) {
  /** @type {Record<string, { text: string, fileName: string, uploadedAt: number, by: string }>} */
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
    });
  return out;
}

/** @param {any} rawItems @returns {{ id: string, key: string, staffIdx: number, amount: number, detail: string }[]} */
function sanitizeDayCardItems(rawItems) {
  const seen = new Set();
  /** @type {{ id: string, key: string, staffIdx: number, amount: number, detail: string }[]} */
  const out = [];
  if (!Array.isArray(rawItems)) return out;
  rawItems.forEach((/** @type {any} */ it) => {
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
  const sanitizeDebtVal = (/** @type {unknown} */ v) => (v !== null && v !== undefined && v !== "" && Number.isFinite(Number(v))) ? clampMoneyInt(v) : null;
  const rawSat = String(dayObj.satSubmit || "");
  const cleanSat = (rawSat === "Có" || rawSat === "Không") ? rawSat : "";

  const cleanCardItems = sanitizeDayCardItems(dayObj.cardItems);

  // Chuẩn hóa & chống trùng lặp bccsCcqItems
  const seenCcqIds = new Set();
  /** @type {{ id: string, label: string, amount: number, hintStaffIdx: number, assignedStaffIdx: number, status: string, applied: boolean }[]} */
  const cleanCcqItems = [];
  if (Array.isArray(dayObj.bccsCcqItems)) {
    dayObj.bccsCcqItems.forEach((/** @type {any} */ it) => {
      if (!it || typeof it !== "object") return;
      const amt = clampMoneyInt(it.amount);
      if (amt === 0) return;
      const id = cleanIdStr(it.id, 64);
      if (id && seenCcqIds.has(id)) return;
      if (id) seenCcqIds.add(id);
      const st = (it.status === "applied" || it.status === "skipped") ? it.status : "pending";
      const hIdx = Number.isInteger(Number(it.hintStaffIdx)) && Number(it.hintStaffIdx) >= -1 && Number(it.hintStaffIdx) <= 8 ? Number(it.hintStaffIdx) : -1;
      const aIdx = (st === "applied" && Number.isInteger(Number(it.assignedStaffIdx)) && Number(it.assignedStaffIdx) >= 0 && Number(it.assignedStaffIdx) <= 8) ? Number(it.assignedStaffIdx) : -1;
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
    dayObj.dayLog.forEach((/** @type {any} */ item) => {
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
            const ovHashes = (typeof buildStaffErpHashes === "function")
              ? buildStaffErpHashes(ovErp, ov.erpHashes)
              : (Array.isArray(ov.erpHashes) ? ov.erpHashes : []);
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
            out[lk] = dayObj.calcLog[lk].slice(-8).map((/** @type {any} */ e) => ({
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
  if (nopDayERP !== 0) /** @type {any} */ (clean).nopDay_ERP = nopDayERP;
  if (nopDayDV !== 0) /** @type {any} */ (clean).nopDay_DV = nopDayDV;
  return clean;
}

/** @param {any} m @returns {{ defaultSatSubmit: string, depositorKey: string, prevERP: number, prevDV: number, holidays: number[], staff: HniStaff[], mergeFrom: number, mergeTo: number, mergeSplitBM: number[] | null, mergeSplitDV: number[] | null, staffReviewedAt: number, backedUpAt: number, prunedAt: number, bankDeps: ReturnType<typeof sanitizeBankDeps>, [k: string]: any }} */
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
    const hashes = (typeof buildStaffErpHashes === "function")
      ? buildStaffErpHashes(erpCodeClean, rawSt.erpHashes)
      : (Array.isArray(rawSt.erpHashes) ? rawSt.erpHashes : []);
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
    bankDeps: (typeof sanitizeBankDeps === "function") ? sanitizeBankDeps(srcM.bankDeps) : null // sao kê nộp tiền NH để đối chiếu giấy nộp
  };
}

/** @param {any} mRaw @returns {{ defaultSatSubmit: string, holidays: number[], staff: HniStaff[] }} */
export function extractMonthMetaStaffForCloud(mRaw) {
  const meta = extractMonthMetaForCloud(mRaw);
  const srcStaff = (mRaw && Array.isArray(mRaw.staff)) ? mRaw.staff : [];
  const staff = Array.from({ length: 9 }, (_, idx) => {
    const st = meta.staff[idx] || DEFAULT_STAFF[idx];
    const rawSt = srcStaff[idx] || st;
    const hashes = (typeof buildStaffErpHashes === "function")
      ? buildStaffErpHashes(st.erpCode || rawSt.erpCode || "", st.erpHashes || rawSt.erpHashes)
      : (Array.isArray(st.erpHashes) ? st.erpHashes : []);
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

/** @param {any} dayRaw @returns {Record<string, any>} */
export function extractDayPublicForCloud(dayRaw) {
  const d = extractDayForCloud(dayRaw);
  /** @type {Record<string, HniStaff>} */
  const ovOut = {};
  if (d.dayStaffOverrides && typeof d.dayStaffOverrides === "object") {
    Object.keys(d.dayStaffOverrides).forEach(sk => {
      const idx = Number(sk);
      const ov = d.dayStaffOverrides[sk];
      if (!Number.isInteger(idx) || idx < 0 || idx > 8 || !ov || !ov.name) return;
      const hashes = (typeof buildStaffErpHashes === "function")
        ? buildStaffErpHashes(ov.erpCode || "", ov.erpHashes)
        : (Array.isArray(ov.erpHashes) ? ov.erpHashes : []);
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
    ckClaims: Array.isArray(d.ckClaims) ? d.ckClaims : Array.from({ length: 9 }, () => []),
    cardPool: Array.isArray(d.cardPool) ? d.cardPool : [],
    cardItems: Array.isArray(d.cardItems) ? d.cardItems : [],
    cardClaims: Array.isArray(d.cardClaims) ? d.cardClaims : Array.from({ length: 9 }, () => []),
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

/** @param {any} v @returns {Set<number>} */
export function toSlotSet(v) {
  return new Set((v instanceof Set ? Array.from(v) : (Array.isArray(v) ? v : [v])).map(Number).filter(x => Number.isInteger(x) && x >= 0 && x <= 8));
}

/** @param {any} dayRaw @param {number | string} slot @returns {Record<string, any> | null} */
export function extractStaffSlotSlice(dayRaw, slot) {
  const s = Number(slot);
  if (!Number.isInteger(s) || s < 0 || s > 8) return null;
  const d = extractDayForCloud(dayRaw);
  /** @type {Record<string, number>} */
  const vals = {};
  [...BM_ROWS, ...DV_ROWS].forEach(r => {
    const v = clampMoneyInt(d.vals?.[r.key]?.[s]);
    if (v !== 0) vals[r.key] = v;
  });
  /** @type {Record<string, any>} */
  const calcLog = {};
  const reSlot = new RegExp(`-${s}$`);
  Object.keys(d.calcLog || {}).forEach(lk => {
    if (reSlot.test(lk)) calcLog[lk] = d.calcLog[lk];
  });
  const ccqApplied = (d.bccsCcqItems || [])
    .filter(it => it && it.status === "applied" && Number(it.assignedStaffIdx) === s && it.id && clampMoneyInt(it.amount) !== 0)
    .map(it => ({ id: it.id, amount: clampMoneyInt(it.amount) }));
  return {
    slot: s,
    vals,
    staffDenoms: Array.isArray(d.staffDenoms[s]) ? d.staffDenoms[s].slice(0, 9) : Array(9).fill(0),
    staffNote: cleanTextCap(d.staffNotes[s] || "", 1500),
    staffShift: d.staffShifts[s] === "ca1" ? "ca1" : "ca2",
    staffConfirm: d.staffConfirms[s] || null,
    ckClaims: Array.isArray(d.ckClaims[s]) ? d.ckClaims[s] : [],
    cardClaims: Array.isArray(d.cardClaims[s]) ? d.cardClaims[s] : [],
    cardItems: (d.cardItems || []).filter(it => Number(it.staffIdx) === s),
    ...(ccqApplied.length ? { ccqApplied } : {}),
    calcLog,
    dayLog: (d.dayLog || []).slice(-10)
  };
}

/** @param {number | string} slot @param {any} sliceRaw @returns {HniDay} */
export function buildDayWithSingleSlotSlice(slot, sliceRaw) {
  const s = Number(slot);
  const d = extractDayForCloud(createEmptyDay());
  if (!Number.isInteger(s) || s < 0 || s > 8 || !sliceRaw || typeof sliceRaw !== "object") return d;
  const ov = applyStaffSlotOverlayToDay(d, s, { payload: JSON.stringify(sliceRaw), updatedAt: 1000 });
  return ov.day;
}

/** @param {any} dayRaw @param {number | string} slot @param {any} slotNode @returns {{ day: HniDay, applied: boolean, updatedAt: number, ccqAdjusted: boolean, ckAdjusted: boolean }} */
export function applyStaffSlotOverlayToDay(dayRaw, slot, slotNode) {
  const s = Number(slot);
  const day = extractDayForCloud(dayRaw);
  if (!Number.isInteger(s) || s < 0 || s > 8 || !slotNode || typeof slotNode.payload !== "string") {
    return { day, applied: false, updatedAt: 0, ccqAdjusted: false, ckAdjusted: false };
  }
  if (day.locked) return { day, applied: false, updatedAt: 0, ccqAdjusted: false, ckAdjusted: false };
  const nodeTs = Math.max(1, Math.round(Number(slotNode.updatedAt) || 0));
  const mergedTs = Math.max(0, Math.round(Number(day.slotMergedAt?.[String(s)]) || 0));
  if (nodeTs <= mergedTs) return { day, applied: false, updatedAt: nodeTs, ccqAdjusted: false, ckAdjusted: false };
  let parsed;
  try { parsed = JSON.parse(slotNode.payload); } catch { return { day, applied: false, updatedAt: 0, ccqAdjusted: false, ckAdjusted: false }; }
  if (!parsed || typeof parsed !== "object") return { day, applied: false, updatedAt: 0, ccqAdjusted: false, ckAdjusted: false };

  const beforeStr = JSON.stringify(day);
  let valsOrDenomsChanged = false;
  let ccqAdjusted = false;
  /** @type {Record<string, number>} */
  const prevSlotVals = {};
  [...BM_ROWS, ...DV_ROWS].forEach(r => {
    prevSlotVals[r.key] = day.vals[r.key][s];
    day.vals[r.key][s] = clampMoneyInt(parsed.vals?.[r.key]);
  });
  if (Array.isArray(parsed.ccqApplied) && parsed.ccqApplied.length) {
    const ccqMap = new Map((day.bccsCcqItems || []).filter(x => x && x.id).map(x => [x.id, x]));
    parsed.ccqApplied.forEach((/** @type {any} */ c) => {
      const it = c && c.id ? ccqMap.get(c.id) : null;
      if (it && ((it.status === "applied" && it.assignedStaffIdx !== s) || it.status === "skipped")) {
        day.vals.dv098[s] = clampMoneyInt((Number(day.vals.dv098[s]) || 0) - clampMoneyInt(c.amount));
        ccqAdjusted = true;
      }
    });
  }
  for (let dIdx = 0; dIdx < 9; dIdx++) {
    const nd = clampDenomQty(parsed.staffDenoms?.[dIdx]);
    if (day.staffDenoms[s][dIdx] !== nd) {
      day.staffDenoms[s][dIdx] = nd;
      valsOrDenomsChanged = true;
    }
  }
  day.staffNotes[s] = cleanTextCap(parsed.staffNote || "", 1500);
  day.staffShifts[s] = parsed.staffShift === "ca1" ? "ca1" : "ca2";
  day.staffConfirms[s] = sanitizeStaffConfirm(parsed.staffConfirm);
  day.ckClaims[s] = sanitizeCkClaimList(parsed.ckClaims);
  const ckAdjusted = reconcileOverlaySlotCkClaims(day, s);
  if (ckAdjusted) valsOrDenomsChanged = true;
  const nextCardClaims = sanitizeCardClaimList(parsed.cardClaims, s);
  if (JSON.stringify(day.cardClaims[s] || []) !== JSON.stringify(nextCardClaims)) {
    valsOrDenomsChanged = true;
  }
  day.cardClaims[s] = nextCardClaims;

  const otherCards = (day.cardItems || []).filter(it => Number(it.staffIdx) !== s);
  const otherCardIds = new Set(otherCards.map(it => it && it.id ? String(it.id).trim() : "").filter(Boolean));
  const incomingCards = reconcileIncomingSlotCards(parsed.cardItems, otherCardIds, s, day.vals);
  day.cardItems = otherCards.concat(incomingCards);
  if ([...BM_ROWS, ...DV_ROWS].some(r => day.vals[r.key][s] !== prevSlotVals[r.key])) {
    valsOrDenomsChanged = true;
  }
  if (valsOrDenomsChanged) {
    day.splitBM = null;
    day.splitDV = null;
  }

  const reSlot = new RegExp(`-${s}$`);
  Object.keys(day.calcLog || {}).forEach(lk => { if (reSlot.test(lk)) delete day.calcLog[lk]; });
  if (parsed.calcLog && typeof parsed.calcLog === "object") {
    Object.keys(parsed.calcLog).forEach(lk => {
      const mLk = String(lk).match(/^([a-z0-9_]+)-([0-8])$/);
      if (!mLk || Number(mLk[2]) !== s || !VALID_ALL_ROW_KEYS_SET.has(mLk[1])) return;
      if (Array.isArray(parsed.calcLog[lk]) && parsed.calcLog[lk].length) {
        day.calcLog[lk] = parsed.calcLog[lk].slice(-8).map((/** @type {any} */ e) => ({
          time: cleanTextCap(e?.time || "", 20),
          expr: cleanTextCap(e?.expr || "", 80),
          result: clampMoneyInt(e?.result)
        }));
      }
    });
  }

  if (Array.isArray(parsed.dayLog) && parsed.dayLog.length) {
    const seenLog = new Set();
    /** @type {any[]} */
    const allLogs = [];
    [...(day.dayLog || []), ...parsed.dayLog].forEach(it => {
      if (!it || !it.msg) return;
      const ts = Number.isFinite(Number(it.ts)) ? Math.round(Number(it.ts)) : 0;
      const who = cleanTextCap(it.who || "", 60);
      const msg = cleanTextCap(it.msg || "", 240);
      const sig = `${Math.floor(ts / 1000)}|${who}|${msg}`;
      if (seenLog.has(sig)) return;
      seenLog.add(sig);
      allLogs.push({ ts, time: cleanTextCap(it.time || "", 20), who, msg });
    });
    allLogs.sort((a, b) => a.ts - b.ts);
    day.dayLog = allLogs.slice(-DAY_LOG_MAX);
  }
  if (!day.slotMergedAt) day.slotMergedAt = {};
  day.slotMergedAt[String(s)] = nodeTs;
  return { day, applied: JSON.stringify(day) !== beforeStr || nodeTs > mergedTs, updatedAt: nodeTs, ccqAdjusted, ckAdjusted };
}

/** @param {any} dayRaw @returns {{ ckDvReport: any, sharedReports: Record<string, any>, cardPool: any[], bccsCcqItems: any[] }} */
export function extractSharedDaySlice(dayRaw) {
  const d = extractDayForCloud(dayRaw);
  return {
    ckDvReport: d.ckDvReport || null,
    sharedReports: d.sharedReports || {},
    cardPool: Array.isArray(d.cardPool) ? d.cardPool : [],
    bccsCcqItems: Array.isArray(d.bccsCcqItems) ? d.bccsCcqItems : []
  };
}

/** @param {any} raw @returns {{ ckDvReport: any, sharedReports: Record<string, any>, cardPool: any[], bccsCcqItems: any[] }} */
export function normalizeSharedDaySlice(raw) {
  const d = extractDayForCloud({
    ckDvReport: raw?.ckDvReport,
    sharedReports: raw?.sharedReports,
    cardPool: raw?.cardPool,
    bccsCcqItems: raw?.bccsCcqItems
  });
  return extractSharedDaySlice(d);
}

/** @param {any} dayObj @param {number | string} s @returns {boolean} */
export function hasStaffSlotContent(dayObj, s) {
  const sl = extractStaffSlotSlice(dayObj, s);
  if (!sl) return false;
  return Object.keys(sl.vals || {}).length > 0
    || (Array.isArray(sl.staffDenoms) && sl.staffDenoms.some((/** @type {unknown} */ x) => (Number(x) || 0) !== 0))
    || !!(sl.staffConfirm && sl.staffConfirm.ts)
    || String(sl.staffNote || "").trim() !== ""
    || (Array.isArray(sl.ckClaims) && sl.ckClaims.length > 0)
    || (Array.isArray(sl.cardClaims) && sl.cardClaims.length > 0)
    || (Array.isArray(sl.cardItems) && sl.cardItems.length > 0);
}

/** @param {any} rawSlice @param {number | string} slot @returns {Record<string, any> | null} */
export function normalizeStaffSlotOwnedFields(rawSlice, slot) {
  const s = Number(slot);
  /** @type {Record<string, any> | null} */
  const norm = extractStaffSlotSlice(buildDayWithSingleSlotSlice(s, rawSlice), s);
  if (!norm) return null; // ô NV không hợp lệ
  if (Array.isArray(rawSlice?.ccqApplied) && rawSlice.ccqApplied.length) {
    const ccq = rawSlice.ccqApplied
      .filter((/** @type {any} */ c) => c && c.id && clampMoneyInt(c.amount) !== 0)
      .map((/** @type {any} */ c) => ({ id: String(c.id), amount: clampMoneyInt(c.amount) }));
    if (ccq.length) norm.ccqApplied = ccq;
  }
  delete norm.dayLog;
  return norm;
}

/** @param {any} a @param {any} b @param {number | string} slot @returns {boolean} */
export function isSameStaffSlotOwnedFields(a, b, slot) {
  return JSON.stringify(normalizeStaffSlotOwnedFields(a, slot)) === JSON.stringify(normalizeStaffSlotOwnedFields(b, slot));
}

/** @param {any} dayRaw @param {any} allowedSlot @returns {HniDay} */
export function scrubDayForStaffRole(dayRaw, allowedSlot) {
  const keepSet = toSlotSet(allowedSlot);
  const d = extractDayForCloud(dayRaw);
  for (let s = 0; s <= 8; s++) {
    if (keepSet.has(s)) continue;
    [...BM_ROWS, ...DV_ROWS].forEach(r => { if (d.vals[r.key]) d.vals[r.key][s] = 0; });
    if (d.staffDenoms[s]) d.staffDenoms[s] = Array(9).fill(0);
    if (d.staffNotes) d.staffNotes[s] = "";
    if (d.staffConfirms) d.staffConfirms[s] = null;
    const reSlot = new RegExp(`-${s}$`);
    Object.keys(d.calcLog || {}).forEach(lk => { if (reSlot.test(lk)) delete d.calcLog[lk]; });
  }
  d.splitBM = null;
  d.splitDV = null;
  d.nopN1_ERP = 0;
  d.nopN1_DV = 0;
  delete d.nopDay_ERP;
  delete d.nopDay_DV;
  d.debtOverride = { n1_erp: null, n1_dv: null, n2_erp: null, n2_dv: null };
  d.note = "";
  d.mgrReceipt = null;
  d.hd098 = null;
  if (d.dayStaffOverrides && typeof d.dayStaffOverrides === "object") {
    Object.keys(d.dayStaffOverrides).forEach(sk => {
      const ov = d.dayStaffOverrides[sk];
      if (!ov || typeof ov !== "object") return;
      if (typeof buildStaffErpHashes === "function") ov.erpHashes = buildStaffErpHashes(ov.erpCode || "", ov.erpHashes);
      ov.erpCode = "";
    });
  }
  return d;
}

/** @param {any} pubRaw @param {any} slotRaw @param {number | string} allowedSlot @returns {HniDay} */
export function buildDayFromPublicAndSlotProjection(pubRaw, slotRaw, allowedSlot) {
  const d = extractDayForCloud(createEmptyDay());
  const pub = (pubRaw && typeof pubRaw === "object") ? pubRaw : {};
  d.locked = !!pub.locked;
  d.satSubmit = (pub.satSubmit === "Có" || pub.satSubmit === "Không") ? pub.satSubmit : "";
  if (pub.shiftTimes && typeof pub.shiftTimes === "object") {
    d.shiftTimes = { ca1: cleanTextCap(pub.shiftTimes.ca1 || "15:00", 20), ca2: cleanTextCap(pub.shiftTimes.ca2 || "22:00", 20) };
  }
  if (Array.isArray(pub.staffShifts)) {
    for (let s = 0; s <= 8; s++) d.staffShifts[s] = pub.staffShifts[s] === "ca1" ? "ca1" : "ca2";
  }
  d.dayStaffOverrides = extractDayPublicForCloud({ dayStaffOverrides: pub.dayStaffOverrides || {} }).dayStaffOverrides;
  d.slotMergedAt = (pub.slotMergedAt && typeof pub.slotMergedAt === "object" && !Array.isArray(pub.slotMergedAt)) ? pub.slotMergedAt : {};
  d.sharedMergedAt = Math.max(0, Math.round(Number(pub.sharedMergedAt) || 0));
  d.sharedReports = sanitizeSharedReports(pub.sharedReports);
  d.ckDvReport = sanitizeCkDvReportObj(pub.ckDvReport);
  d.ckClaims = Array.from({ length: 9 }, (_, s) => sanitizeCkClaimList(pub.ckClaims?.[s]));
  d.cardPool = sanitizeCardPool(pub.cardPool);
  d.cardItems = extractDayForCloud({ cardItems: pub.cardItems || [] }).cardItems;
  d.cardClaims = Array.from({ length: 9 }, (_, s) => sanitizeCardClaimList(pub.cardClaims?.[s], s));
  d.bccsCcqItems = extractDayForCloud({ bccsCcqItems: pub.bccsCcqItems || [] }).bccsCcqItems;

  const s = Number(allowedSlot);
  if (Number.isInteger(s) && s >= 0 && s <= 8 && slotRaw && typeof slotRaw === "object") {
    [...BM_ROWS, ...DV_ROWS].forEach(r => { d.vals[r.key][s] = clampMoneyInt(slotRaw.vals?.[r.key]); });
    for (let di = 0; di < 9; di++) d.staffDenoms[s][di] = clampDenomQty(slotRaw.staffDenoms?.[di]);
    d.staffNotes[s] = cleanTextCap(slotRaw.staffNote || "", 1500);
    if (slotRaw.staffShift === "ca1" || slotRaw.staffShift === "ca2") d.staffShifts[s] = slotRaw.staffShift;
    d.staffConfirms[s] = sanitizeStaffConfirm(slotRaw.staffConfirm);
    if (Array.isArray(slotRaw.ckClaims)) d.ckClaims[s] = sanitizeCkClaimList(slotRaw.ckClaims);
    if (Array.isArray(slotRaw.cardClaims)) d.cardClaims[s] = sanitizeCardClaimList(slotRaw.cardClaims, s);
    if (Object.prototype.hasOwnProperty.call(slotRaw, "cardItems") && Array.isArray(slotRaw.cardItems)) {
      const others = d.cardItems.filter(it => Number(it.staffIdx) !== s);
      const otherIds = new Set(others.map(it => it && it.id ? String(it.id).trim() : "").filter(Boolean));
      const mine = reconcileIncomingSlotCards(slotRaw.cardItems, otherIds, s, d.vals);
      d.cardItems = others.concat(mine);
    }
    if (slotRaw.calcLog && typeof slotRaw.calcLog === "object") {
      Object.keys(slotRaw.calcLog).forEach(lk => {
        const mLk = String(lk).match(/^([a-z0-9_]+)-([0-8])$/);
        if (mLk && Number(mLk[2]) === s && VALID_ALL_ROW_KEYS_SET.has(mLk[1]) && Array.isArray(slotRaw.calcLog[lk])) {
          d.calcLog[lk] = slotRaw.calcLog[lk].slice(-8);
        }
      });
    }
  }
  return extractDayForCloud(d);
}

/** @param {any} dayRaw @returns {{ day: any, savedBytes: number }} */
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
      ? out.ckDvReport.excludedItems.filter((/** @type {any} */ x) => x && x.manualExcluded === true)
      : [];
    const keptExclTotal = keptManualExcl.reduce((/** @type {number} */ sum, /** @type {any} */ it) => sum + clampMoneyInt(it?.amount), 0);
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
  out.cardPool = [];
  out.hd098 = null;
  out.calcLog = {};
  out.dayLog = [];
  const afterLen = JSON.stringify(out).length;
  return { day: out, savedBytes: Math.max(strippedHeavy ? 1 : 0, beforeLen - afterLen) };
}

/** @param {any} d @returns {boolean} */
export function dayHasUnprunedHeavyDetails(d) {
  if (!d || typeof d !== "object") return false;
  if (d.sharedReports && Object.keys(d.sharedReports).length > 0) return true;
  if (d.ckDvReport && typeof d.ckDvReport === "object") {
    if (Array.isArray(d.ckDvReport.items) && d.ckDvReport.items.length > 0) return true;
    if (Array.isArray(d.ckDvReport.excludedItems) && d.ckDvReport.excludedItems.some((/** @type {any} */ x) => x && x.manualExcluded !== true)) return true;
  }
  if (Array.isArray(d.cardPool) && d.cardPool.length > 0) return true;
  if (d.hd098) return true;
  if (d.calcLog && Object.keys(d.calcLog).length > 0) return true;
  if (Array.isArray(d.dayLog) && d.dayLog.length > 0) return true;
  return false;
}

/** @param {any} dayObj @param {number} prunedAtMs @returns {boolean} */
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
      && Object.values(dayObj.sharedReports).some((/** @type {any} */ sr) => Number(sr?.uploadedAt) > pMs)) {
    return true;
  }
  return false;
}

/**
 * @param {any[]} rawCards
 * @param {Set<string>} otherCardIds
 * @param {number} slot
 * @param {Record<string, number[]>} valsMap
 * @returns {{ id: string, key: string, staffIdx: number, amount: number, detail: string }[]}
 */
export function reconcileIncomingSlotCards(rawCards, otherCardIds, slot, valsMap) {
  /** @type {{ id: string, key: string, staffIdx: number, amount: number, detail: string }[]} */
  const kept = [];
  const seen = new Set();
  /** @type {Record<string, { drop: number, keptSum: number, hasNeg: boolean }>} */
  const stats = {};
  (Array.isArray(rawCards) ? rawCards : []).forEach((/** @type {any} */ it) => {
    if (!it || typeof it !== "object") return;
    const k = String(it.key || "");
    if (!VALID_CARD_KEYS_SET.has(k)) return;
    const id = cleanIdStr(it.id, 64);
    if (id && seen.has(id)) return;
    if (id) seen.add(id);
    const amt = clampMoneyInt(it.amount);
    if (!stats[k]) stats[k] = { drop: 0, keptSum: 0, hasNeg: false };
    if (amt < 0) stats[k].hasNeg = true;
    if (id && otherCardIds.has(id)) { stats[k].drop += amt; return; }
    stats[k].keptSum += amt;
    kept.push({ id, key: k, staffIdx: slot, amount: amt, detail: cleanTextCap(it.detail || "", 220) });
  });
  Object.keys(stats).forEach(k => {
    const st = stats[k];
    if (st.drop === 0 || !Array.isArray(valsMap?.[k])) return;
    const curV = Number(valsMap[k][slot]) || 0;
    if (!(curV === 0 && !st.hasNeg && st.keptSum === 0)) valsMap[k][slot] = clampMoneyInt(curV - st.drop);
  });
  return kept;
}
