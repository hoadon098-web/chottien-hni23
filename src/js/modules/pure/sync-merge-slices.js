// Tách từ sync-merge.js (V21.2): gộp 3 chiều thông tin tháng, lát dùng chung (dayShared) và lát theo ô NV (dayStaff). Module thuần.
import { SHARED_REPORT_TYPES } from "./app-constants.js";
import { extractMonthMetaForCloud, sanitizeSharedReports } from "./sync-core.js";
import { buildDayWithSingleSlotSlice, extractStaffSlotSlice, normalizeSharedDaySlice, toSlotSet } from "./sync-slot-projection.js";
import { buildStaffErpHashes } from "./erp-hash.js";
import { clampMoneyInt, sanitizeBankDeps } from "./data-sanitize.js";
import { mergeCkDvReportForStaff } from "./ckdv-merge.js";
import { mergeCardPoolThreeWay, mergeDayThreeWay } from "./sync-merge.js";

/** V27.3: gộp 2 danh sách theo từng phần tử: giữ phần máy kia thêm, bỏ phần máy này xóa. @template T @param {T[]} base @param {T[]} local @param {T[]} remote @param {(x: T) => string} keyOf @returns {T[]} */
function mergeListThreeWay(base, local, remote, keyOf) {
  const bKeys = new Set(base.map(keyOf)), lKeys = new Set(local.map(keyOf)), rKeys = new Set(remote.map(keyOf));
  return [...remote.filter(x => !bKeys.has(keyOf(x)) || lKeys.has(keyOf(x))), ...local.filter(x => !bKeys.has(keyOf(x)) && !rKeys.has(keyOf(x)))];
}

/** Sao kê nộp tiền ngân hàng: hai máy cùng nạp file thì giữ khoản của cả hai. Máy này bấm xóa hết thì xóa.
 * @param {HniBankDeps | null} base @param {HniBankDeps | null} local @param {HniBankDeps | null} remote */
function mergeBankDepsThreeWay(base, local, remote) {
  if (JSON.stringify(local) === JSON.stringify(base)) return remote;
  if (!local || !remote || JSON.stringify(remote) === JSON.stringify(base)) return local;
  const b = base || { items: [], files: [], cov: {}, at: 0 };
  /** @param {string} k */
  const rngOf = k => [...(local.rng?.[k] || []), ...(remote.rng?.[k] || [])];
  return sanitizeBankDeps({
    items: mergeListThreeWay(b.items, local.items, remote.items, it => [it.a, it.n || 0, it.d, it.t, String(it.ref || "").toUpperCase(), it.amt].join("|")),
    files: mergeListThreeWay(b.files || [], local.files || [], remote.files || [], String),
    cov: Object.fromEntries(["bm", "dv"].map(k => [k, Math.max(Number(local.cov?.[k]) || 0, Number(remote.cov?.[k]) || 0)])),
    rng: { bm: rngOf("bm"), dv: rngOf("dv") },
    at: Math.max(Number(local.at) || 0, Number(remote.at) || 0)
  });
}

/** @param {unknown} baseRaw @param {unknown} localRaw @param {unknown} remoteRaw @returns {Record<string, unknown>} */
export function mergeMonthMetaThreeWay(baseRaw, localRaw, remoteRaw) {
  const base = extractMonthMetaForCloud(baseRaw || {});
  const local = extractMonthMetaForCloud(localRaw || {});
  const remote = extractMonthMetaForCloud(remoteRaw || {});
  /** @type {Record<string, unknown>} */
  const merged = JSON.parse(JSON.stringify(remote));

  ["defaultSatSubmit", "depositorKey", "prevERP", "prevDV", "mergeFrom", "mergeTo"].forEach(f => {
    if (local[f] !== base[f]) merged[f] = local[f];
  });
  ["mergeSplitBM", "mergeSplitDV"].forEach(f => {
    if (JSON.stringify(local[f]) !== JSON.stringify(base[f])) merged[f] = local[f];
  });
  merged.holidays = mergeListThreeWay(base.holidays, local.holidays, remote.holidays, String).sort((a, b) => a - b);
  merged.bankDeps = mergeBankDepsThreeWay(base.bankDeps, local.bankDeps, remote.bankDeps);
  merged.staffReviewedAt = Math.max(Number(local.staffReviewedAt) || 0, Number(remote.staffReviewedAt) || 0);
  merged.backedUpAt = Math.max(Number(local.backedUpAt) || 0, Number(remote.backedUpAt) || 0);
  merged.prunedAt = Math.max(Number(local.prunedAt) || 0, Number(remote.prunedAt) || 0);
  // Gộp từng ô nhân sự (Tên / Mã ERP / User BCCS2 + erpHashes) theo từng nhân viên
  if (Array.isArray(merged.staff) && Array.isArray(local.staff) && Array.isArray(base.staff)) {
    for (let i = 0; i < 9; i++) {
      if (!merged.staff[i]) merged.staff[i] = { name: "", erpCode: "", bccs: "" };
      const lSt = /** @type {Record<string, any> | undefined} */ (local.staff[i]);
      const bSt = /** @type {Record<string, any> | undefined} */ (base.staff[i]);
      const mSt = /** @type {Record<string, unknown>} */ (merged.staff[i]);
      ["name", "fullName", "erpCode", "bccs"].forEach(sf => {
        if ((lSt?.[sf] || "") !== (bSt?.[sf] || "")) {
          const nextVal = lSt?.[sf] || "";
          if (sf === "fullName" && !nextVal) delete mSt.fullName;
          else mSt[sf] = nextVal;
        }
      });
      const localClearedErp = !String(local?.staff?.[i]?.erpCode || "").trim()
        && !!(String(base?.staff?.[i]?.erpCode || remote?.staff?.[i]?.erpCode || "").trim());
      const mergedErpCode = String(merged.staff[i].erpCode || "").trim();
      const baseExistingHashes = (localClearedErp && !mergedErpCode)
        ? null
        : (merged.staff[i].erpCode !== (remote.staff[i]?.erpCode || "")
            ? local.staff[i]?.erpHashes
            : (remote.staff[i]?.erpHashes || local.staff[i]?.erpHashes));
      const hashes = buildStaffErpHashes(merged.staff[i].erpCode || "", baseExistingHashes);
      if (hashes.length) merged.staff[i].erpHashes = hashes;
      else delete merged.staff[i].erpHashes;
    }
  }
  return merged;
}
/**
 * @param {unknown} baseSliceRaw
 * @param {unknown} localSliceRaw
 * @param {unknown} remoteSliceRaw
 * @param {boolean} isStaffMode
 * @param {unknown} allowedSlotsOpt
 * @param {boolean} [remotePartialCcq] V28.1: bản Cloud do Nhân viên ghi có thể chỉ gồm vài khoản CCQ; khoản không có trong đó không phải là khoản đã xóa
 * @returns {{ merged: { ckDvReport: unknown, sharedReports: Record<string, unknown>, cardPool: unknown[], bccsCcqItems: unknown[], ckTaken?: Record<string, string[]> }, anyChanged: boolean, rejectedCcqClaims: { id: string, amount: number, slot: number, winnerSlot: number }[] }}
 */
export function mergeSharedDaySliceThreeWay(baseSliceRaw, localSliceRaw, remoteSliceRaw, isStaffMode, allowedSlotsOpt, remotePartialCcq = false) {
  const base = normalizeSharedDaySlice(baseSliceRaw || {});
  const local = normalizeSharedDaySlice(localSliceRaw || {});
  const remote = normalizeSharedDaySlice(remoteSliceRaw || {});
  const merged = JSON.parse(JSON.stringify(remote));
  let anyChanged = false;
  /** @type {{ id: string, amount: number, slot: number, winnerSlot: number }[]} */
  const rejectedCcqClaims = [];
  const allowedSet = (allowedSlotsOpt !== undefined && allowedSlotsOpt !== null) ? toSlotSet(allowedSlotsOpt) : null;

  if (isStaffMode && local.ckTaken) {
    const lt = local.ckTaken, bt = base.ckTaken || {}, rt = remote.ckTaken || {};
    Object.keys(lt).forEach(s => {
      if (allowedSet && !allowedSet.has(Number(s))) return;
      const l = JSON.stringify(lt[s]);
      if (l === JSON.stringify(bt[s] || []) || l === JSON.stringify(rt[s] || [])) return;
      merged.ckTaken = { ...(merged.ckTaken || {}), [s]: lt[s] };
      anyChanged = true;
    });
  }
  if (JSON.stringify(local.ckDvReport) !== JSON.stringify(base.ckDvReport)) {
    const ck = isStaffMode ? mergeCkDvReportForStaff(base.ckDvReport, local.ckDvReport, remote.ckDvReport) : local.ckDvReport;
    if (!isStaffMode || JSON.stringify(ck) !== JSON.stringify(remote.ckDvReport)) {
      merged.ckDvReport = ck;
      anyChanged = true;
    }
  }
  {
    const ls = local.sharedReports || {}, bs = base.sharedReports || {}, rs = remote.sharedReports || {};
    if (JSON.stringify(ls) !== JSON.stringify(bs)) {
      const out = { ...rs };
      let changed = false;
      SHARED_REPORT_TYPES.forEach(t => {
        const l = ls[t];
        if (l && JSON.stringify(l) !== JSON.stringify(bs[t]) && (!rs[t] || (Number(l.uploadedAt) || 0) > (Number(rs[t].uploadedAt) || 0))) {
          out[t] = l;
          changed = true;
        } else if (!isStaffMode && !l && bs[t] && (!rs[t] || (Number(rs[t].uploadedAt) || 0) <= (Number(bs[t].uploadedAt) || 0))) {
          if (out[t]) { delete out[t]; changed = true; }
        }
      });
      if (changed) { merged.sharedReports = sanitizeSharedReports(out); anyChanged = true; }
    }
  }
  if (JSON.stringify(local.cardPool) !== JSON.stringify(base.cardPool)) {
    merged.cardPool = mergeCardPoolThreeWay(base.cardPool, local.cardPool, remote.cardPool, !!isStaffMode, null);
    anyChanged = true;
  }
  if (JSON.stringify(local.bccsCcqItems) !== JSON.stringify(base.bccsCcqItems)) {
    const baseById = new Map((base.bccsCcqItems || []).filter((x) => x && x.id).map((x) => [x.id, x]));
    const remoteById = new Map((remote.bccsCcqItems || []).filter((x) => x && x.id).map((x) => [x.id, x]));
    const outCcq = (remote.bccsCcqItems || []).map((rIt) => {
      const lIt = (local.bccsCcqItems || []).find((x) => x && x.id === rIt.id);
      const bIt = baseById.get(rIt.id);
      if (lIt && JSON.stringify(lIt) !== JSON.stringify(bIt)) {
        if (isStaffMode) {
          if (JSON.stringify(lIt) === JSON.stringify(rIt)
              || (lIt.status === "applied" && rIt.status === "applied" && rIt.assignedStaffIdx === lIt.assignedStaffIdx)) {
            return rIt;
          }
          const rApplied = rIt.status === "applied" && rIt.assignedStaffIdx >= 0;
          const selfUnapplyOk = rApplied && lIt.status !== "applied"
            && (!allowedSet || allowedSet.has(rIt.assignedStaffIdx))
            && !!(bIt && bIt.status === "applied" && bIt.assignedStaffIdx === rIt.assignedStaffIdx);
          const ownedByOther = rApplied && rIt.assignedStaffIdx !== lIt.assignedStaffIdx && !selfUnapplyOk;
          const decidedSkipped = rIt.status === "skipped";
          const slotBad = !!(allowedSet && ((lIt.status === "applied" && !allowedSet.has(lIt.assignedStaffIdx)) || (bIt && bIt.status === "applied" && bIt.assignedStaffIdx >= 0 && !allowedSet.has(bIt.assignedStaffIdx))));
          if (ownedByOther || decidedSkipped || slotBad) {
            if (lIt.status === "applied" && lIt.assignedStaffIdx >= 0 && (!allowedSet || allowedSet.has(lIt.assignedStaffIdx)) && (!bIt || bIt.status !== "applied" || bIt.assignedStaffIdx !== lIt.assignedStaffIdx)) {
              rejectedCcqClaims.push({ id: rIt.id, amount: clampMoneyInt(lIt.amount), slot: lIt.assignedStaffIdx, winnerSlot: rIt.assignedStaffIdx });
            }
            return rIt;
          }
        }
        anyChanged = true;
        return JSON.parse(JSON.stringify(lIt));
      }
      return rIt;
    });
    (local.bccsCcqItems || []).forEach((lIt) => {
      const isNew = lIt && lIt.id && !remoteById.has(lIt.id)
        && (remotePartialCcq ? JSON.stringify(lIt) !== JSON.stringify(baseById.get(lIt.id)) : !baseById.has(lIt.id));
      if (isNew) {
        if (isStaffMode && allowedSet && lIt.status === "applied" && !allowedSet.has(lIt.assignedStaffIdx)) {
          return;
        }
        outCcq.push(JSON.parse(JSON.stringify(lIt)));
        anyChanged = true;
      }
    });
    merged.bccsCcqItems = outCcq;
  }
  return { merged: normalizeSharedDaySlice(merged), anyChanged, rejectedCcqClaims };
}
/** Cột NV với số DV 098 chưa gồm khoản CCQ. @param {{ vals?: Record<string, number>, ccqApplied?: HniCcqItem[] }} slice */
function withoutCcq(slice) {
  const { ccqApplied, ...rest } = slice;
  if (!Array.isArray(ccqApplied) || !ccqApplied.length) return slice;
  const sum = ccqApplied.reduce((/** @type {number} */ t, /** @type {HniCcqItem} */ c) => t + clampMoneyInt(c?.amount), 0);
  return { ...rest, vals: { ...(slice.vals || {}), dv098: clampMoneyInt((Number(slice.vals?.dv098) || 0) - sum) } };
}
/**
 * @param {unknown} baseSliceRaw
 * @param {any} localSliceRaw
 * @param {any} remoteSliceRaw
 * @param {number | string} slot
 * @param {HniCcqItem[]} dayCcqItemsOpt
 * @param {any} dayCkDvOpt
 * @returns {Record<string, unknown> | null}
 */
export function mergeStaffSlotSliceThreeWay(baseSliceRaw, localSliceRaw, remoteSliceRaw, slot, dayCcqItemsOpt, dayCkDvOpt) {
  const s = Number(slot);
  const bSlice = (baseSliceRaw && typeof baseSliceRaw === "object") ? baseSliceRaw : {};
  const lSlice = (localSliceRaw && typeof localSliceRaw === "object") ? localSliceRaw : {};
  const rSlice = (remoteSliceRaw && typeof remoteSliceRaw === "object") ? remoteSliceRaw : {};
  // V28.4: gộp số DV 098 gốc riêng, tiền CCQ cộng lại sau theo danh sách khoản đã gộp
  const bDay = buildDayWithSingleSlotSlice(s, withoutCcq(bSlice));
  const lDay = buildDayWithSingleSlotSlice(s, withoutCcq(lSlice));
  const rDay = buildDayWithSingleSlotSlice(s, withoutCcq(rSlice));
  if (dayCkDvOpt && typeof dayCkDvOpt === "object") {
    /** @param {unknown} ck */
    const cloneCk = (ck) => (ck && typeof ck === "object") ? JSON.parse(JSON.stringify(ck)) : null;
    if ("base" in dayCkDvOpt || "local" in dayCkDvOpt || "remote" in dayCkDvOpt) {
      bDay.ckDvReport = cloneCk(dayCkDvOpt.base);
      lDay.ckDvReport = cloneCk(dayCkDvOpt.local);
      rDay.ckDvReport = cloneCk(dayCkDvOpt.remote);
    } else {
      bDay.ckDvReport = cloneCk(dayCkDvOpt);
      lDay.ckDvReport = cloneCk(dayCkDvOpt);
      rDay.ckDvReport = cloneCk(dayCkDvOpt);
    }
  }
  const mergedDay = mergeDayThreeWay(bDay, lDay, rDay, true, [s]).merged;

  const ccqMap = new Map();
  [...(Array.isArray(rSlice.ccqApplied) ? rSlice.ccqApplied : []), ...(Array.isArray(lSlice.ccqApplied) ? lSlice.ccqApplied : [])].forEach(c => {
    if (!c || !c.id) return;
    const amt = clampMoneyInt(c.amount);
    if (amt !== 0) ccqMap.set(String(c.id), { id: String(c.id), amount: amt });
  });
  // V27.3: khoản có ở mốc mà cột trên máy này không còn = NV vừa bỏ nhận (tiền đã trừ) -> không lấy lại từ bản Cloud.
  /** @param {{ ccqApplied?: HniCcqItem[] }} sl @returns {Set<string>} */
  const idsOf = (sl) => new Set((Array.isArray(sl.ccqApplied) ? sl.ccqApplied : []).map((c) => c && c.id ? String(c.id) : "").filter(Boolean));
  const lCcqIds = idsOf(lSlice);
  const rCcqIds = idsOf(rSlice);
  const dayMap = new Map((Array.isArray(dayCcqItemsOpt) ? dayCcqItemsOpt : []).filter(x => x && x.id).map(x => [x.id, x]));
  // V28.4: bản Cloud không còn khoản ở mốc = Quản lý đã lấy lại, trừ khi ngày trên máy vẫn ghi khoản này của mình.
  idsOf(bSlice).forEach(id => {
    const it = dayMap.get(id);
    if (!lCcqIds.has(id) || (!rCcqIds.has(id) && !(it && it.status === "applied" && it.assignedStaffIdx === s))) ccqMap.delete(id);
  });
  if (dayMap.size) {
    Array.from(ccqMap.keys()).forEach(id => {
      const it = dayMap.get(id);
      if (it && ((it.status === "applied" && it.assignedStaffIdx !== s) || it.status === "skipped")) {
        ccqMap.delete(id);
      }
    });
  }
  mergedDay.vals.dv098[s] = clampMoneyInt(mergedDay.vals.dv098[s] + Array.from(ccqMap.values()).reduce((sum, c) => sum + c.amount, 0));
  const outSlice = extractStaffSlotSlice(mergedDay, s);
  if (!outSlice) return null; // ô NV không hợp lệ
  if (ccqMap.size === 0) return outSlice;
  // Thứ tự trường và thứ tự khoản CCQ phải Y HỆT extractStaffSlotSlice: nơi gọi so sánh bằng chuỗi JSON,
  // lệch thứ tự thì máy NV tưởng số vừa đổi giữa chừng và gửi lại mãi.
  const dayOrder = (Array.isArray(dayCcqItemsOpt) ? dayCcqItemsOpt : []).map(x => String(x?.id || ""));
  /** @param {{ id: string }} c */
  const rank = (c) => { const i = dayOrder.indexOf(c.id); return i < 0 ? dayOrder.length : i; };
  const { calcLog, dayLog, ...head } = outSlice;
  delete head.ccqApplied;
  return { ...head, ccqApplied: Array.from(ccqMap.values()).sort((a, b) => rank(a) - rank(b)), calcLog, dayLog };
}

/**
 * Hai phần số của 1 NV có giống nhau không, bỏ qua danh sách `ccqApplied`.
 * Danh sách này suy ra từ phần chung của ngày; Cloud có thể còn giữ khoản mà ngày trên máy đã bỏ.
 * NV chọn hay bỏ chọn CCQ luôn làm đổi `vals.dv098`, nên thay đổi thật vẫn được nhận ra.
 * @param {string} aStr
 * @param {string} bStr
 */
export function isSameSliceExceptCcqList(aStr, bStr) {
  if (aStr === bStr) return true;
  /** @param {string} str */
  const strip = (str) => { const o = JSON.parse(str); if (o) delete o.ccqApplied; return JSON.stringify(o); };
  try { return strip(aStr) === strip(bStr); } catch { return false; }
}
