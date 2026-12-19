// Lõi đồng bộ thuần (tách từ sync-core.js, V18.4): GỘP 3 CHIỀU (bản gốc chung / bản máy này / bản Cloud) cho
// dữ liệu ngày, thông tin tháng, lát dùng chung và lát theo ô NV; so sánh khác biệt.
import { BM_ROWS, DAY_LOG_MAX, DV_ROWS, SHARED_REPORT_TYPES } from "./app-constants.js";
import { buildDayWithSingleSlotSlice, extractDayForCloud, extractMonthMetaForCloud, extractStaffSlotSlice, normalizeSharedDaySlice, sanitizeSharedReports, toSlotSet } from "./sync-core.js";
import { mergeCkDvReportForManager } from "./ckdv-merge.js";
import { buildStaffErpHashes } from "./erp-hash.js";
import { clampMoneyInt, sanitizeCardClaimList, sanitizeCardPool } from "./data-sanitize.js";
import { mergeClaimSetThreeWay, mergeDayCardItemsAndValsThreeWay, reconcileCkClaimsAndValsThreeWay } from "./sync-conflicts.js";

/**
 * @typedef {Object} MergeDayContext
 * @property {HniDay} base
 * @property {HniDay} local
 * @property {HniDay} remote
 * @property {HniDay} merged
 * @property {boolean} hasStrictStaffSlot
 * @property {(x: unknown) => boolean} isMySlot
 * @property {(s: number) => boolean} canWriteSlot
 * @property {(s: number) => boolean} remoteSlotDecidedNewer
 * @property {(cf: any) => number} confirmStamp
 * @property {boolean} anyLocalDiffApplied
 * @property {boolean} valsOrDenomsTouched
 */

// Gộp 3 chiều theo từng ô (BASE vs LOCAL vs REMOTE) + CÁCH LY CHẶT CHẼ QUYỀN NHÂN VIÊN THEO ĐÚNG SLOT ĐÃ XÁC NHẬN
/**
 * @param {any} baseRaw
 * @param {any} localRaw
 * @param {any} remoteRaw
 * @param {boolean} [staffWriteOnly]
 * @param {any} [allowedStaffIdx]
 * @returns {{ merged: HniDay, anyLocalDiffApplied: boolean }}
 */
export function mergeDayThreeWay(baseRaw, localRaw, remoteRaw, staffWriteOnly, allowedStaffIdx) {
  const base = extractDayForCloud(baseRaw);
  const local = extractDayForCloud(localRaw);
  /** @type {HniDay} */
  const remote = extractDayForCloud(remoteRaw);
  /** @type {HniDay} */
  const merged = JSON.parse(JSON.stringify(remote));
  let anyLocalDiffApplied = false;
  let valsOrDenomsTouched = false;

  // Fail-closed: nếu là tài khoản Nhân viên quầy mà chưa xác nhận Mã NV ERP hợp lệ -> tuyệt đối KHÔNG ghi thay đổi nào!
  const hasStrictStaffSlot = !!staffWriteOnly;
  // allowedStaffIdx có thể là 1 slot hoặc danh sách slot (các NV đã nhập trên máy dùng chung nhưng chưa kịp đồng bộ)
  const mySlots = !hasStrictStaffSlot ? [] : (Array.isArray(allowedStaffIdx) ? allowedStaffIdx : [allowedStaffIdx])
    .map(Number).filter(x => Number.isInteger(x) && x >= 0 && x <= 8);
  const mySlot = mySlots.length ? mySlots[0] : -1;
  if (hasStrictStaffSlot && mySlot < 0) {
    return { merged, anyLocalDiffApplied: false };
  }
  const isMySlot = (/** @type {unknown} */ x) => mySlots.includes(Number(x));
  const canWriteSlot = (/** @type {number} */ s) => (!hasStrictStaffSlot || isMySlot(s));
  // Máy Quản lý khác đã chốt/duyệt ô NV này MUỘN HƠN bản trên máy này (slotMergedAt mới hơn)
  // -> các trường "quyết định" của ô (xác nhận/duyệt lệch, ghi chú NV, khoản CK/thẻ NV xin nhận) lấy theo Cloud,
  // không để bản cũ (chép từ nhánh NV trước đó) đè mất dấu duyệt của máy kia.
  const remoteSlotDecidedNewer = (/** @type {number} */ s) => {
    if (hasStrictStaffSlot) return false;
    const ks = String(s);
    const rT = Number(remote.slotMergedAt?.[ks]) || 0;
    return rT > (Number(local.slotMergedAt?.[ks]) || 0) && rT > (Number(base.slotMergedAt?.[ks]) || 0);
  };
  const confirmStamp = (/** @type {any} */ cf) => (cf && typeof cf === "object") ? Math.max(Number(cf.ts) || 0, Number(cf.apTs) || 0) : 0;

  // Ngữ cảnh dùng chung cho các bước gộp bên dưới: đọc biến của lượt gộp này; 2 cờ anyLocalDiffApplied /
  // valsOrDenomsTouched ghi ngược lại đúng biến cục bộ ở đây (mỗi bước chỉ tính trên base/local/remote, không chạm trạng thái app).
  /** @type {MergeDayContext} */
  const mctx = {
    base, local, remote, merged, hasStrictStaffSlot,
    isMySlot, canWriteSlot, remoteSlotDecidedNewer, confirmStamp,
    get anyLocalDiffApplied() { return anyLocalDiffApplied; }, set anyLocalDiffApplied(v) { anyLocalDiffApplied = v; },
    get valsOrDenomsTouched() { return valsOrDenomsTouched; }, set valsOrDenomsTouched(v) { valsOrDenomsTouched = v; },
  };

  // 1–2b. Ô tiền, mệnh giá, ghi chú từng NV
  mergeDayMoneyDenomsNotes(mctx);

  // 3–4b. Công nợ chỉnh tay, phân ca, khoản CK/thẻ NV chọn, xác nhận chốt tiền
  mergeDayDebtShiftCkConfirm(mctx);

  // 5–6. Trường Quản trị, chia mệnh giá nộp MB
  mergeDayAdminAndSplit(mctx);

  // 7. Thẻ, báo cáo dùng chung, hóa đơn 098; rồi khoản CCQ BCCS & đối chiếu khoản CK DV + ô ck_dv
  mergeDayCardsAndReports(mctx);
  mergeDayBccsCcqItems(mctx);
  reconcileCkClaimsAndValsThreeWay(mctx);

  // 7b–8. Tên NV tạm, lịch sử tính nhanh, nhật ký ngày
  mergeDayOverridesCalcLogDayLog(mctx);

  merged.slotMergedAt = merged.slotMergedAt || {};
  for (let s = 0; s <= 8; s++) {
    const ks = String(s);
    const mTs = Math.max(Number(local.slotMergedAt?.[ks]) || 0, Number(remote.slotMergedAt?.[ks]) || 0);
    if (mTs > 0) merged.slotMergedAt[ks] = mTs;
  }
  merged.sharedMergedAt = Math.max(Number(local.sharedMergedAt) || 0, Number(remote.sharedMergedAt) || 0);

  return { merged, anyLocalDiffApplied };
}

// Bước 1–2b của mergeDayThreeWay: ô tiền [hạng mục][NV], mệnh giá từng NV, ghi chú riêng từng NV.
// Hàm thuần: chỉ đọc/ghi qua mctx (xem mergeDayThreeWay).
/** @param {MergeDayContext} mctx @returns {void} */
export function mergeDayMoneyDenomsNotes(mctx) {
  // 1. Gộp từng ô tiền theo [Hạng mục][Nhân viên]
  [...BM_ROWS, ...DV_ROWS].forEach(r => {
    const k = r.key;
    for (let s = 0; s < 9; s++) {
      if (!mctx.canWriteSlot(s)) continue;
      if (mctx.local.vals[k][s] !== mctx.base.vals[k][s]) {
        mctx.merged.vals[k][s] = mctx.local.vals[k][s];
        mctx.anyLocalDiffApplied = true;
        mctx.valsOrDenomsTouched = true;
      }
    }
  });

  // 2. Gộp từng ô mệnh giá theo [Nhân viên][Mệnh giá]
  for (let s = 0; s < 9; s++) {
    if (!mctx.canWriteSlot(s)) continue;
    for (let dIdx = 0; dIdx < 9; dIdx++) {
      if (mctx.local.staffDenoms[s][dIdx] !== mctx.base.staffDenoms[s][dIdx]) {
        mctx.merged.staffDenoms[s][dIdx] = mctx.local.staffDenoms[s][dIdx];
        mctx.anyLocalDiffApplied = true;
        mctx.valsOrDenomsTouched = true;
      }
    }
  }

  // 2b. Gộp Ghi chú riêng từng nhân viên theo từng slot [0..8]
  for (let s = 0; s < 9; s++) {
    if (!mctx.canWriteSlot(s)) continue;
    const ks = String(s);
    const localSlotTs = Number(mctx.local.slotMergedAt?.[ks]) || 0;
    const remoteSlotTs = Number(mctx.remote.slotMergedAt?.[ks]) || 0;
    const baseSlotTs = Number(mctx.base.slotMergedAt?.[ks]) || 0;
    if (mctx.local.staffNotes[s] !== mctx.base.staffNotes[s] && mctx.remoteSlotDecidedNewer(s)) {
      mctx.merged.staffNotes[s] = mctx.remote.staffNotes[s];
    } else if (mctx.local.staffNotes[s] !== mctx.base.staffNotes[s]) {
      if (!String(mctx.local.staffNotes[s] || "").trim()) {
        mctx.merged.staffNotes[s] = "";
      } else if (mctx.remote.staffNotes[s] !== mctx.base.staffNotes[s] && mctx.remote.staffNotes[s] !== mctx.local.staffNotes[s]) {
        const lT = String(mctx.local.staffNotes[s] || "").trim();
        const rT = String(mctx.remote.staffNotes[s] || "").trim();
        if (!rT) mctx.merged.staffNotes[s] = mctx.local.staffNotes[s];
        else if (rT.includes(lT)) mctx.merged.staffNotes[s] = mctx.remote.staffNotes[s];
        else if (lT.includes(rT)) mctx.merged.staffNotes[s] = mctx.local.staffNotes[s];
        else mctx.merged.staffNotes[s] = rT + "\n" + lT;
      } else {
        mctx.merged.staffNotes[s] = mctx.local.staffNotes[s];
      }
      mctx.anyLocalDiffApplied = true;
    } else if (!mctx.hasStrictStaffSlot && localSlotTs > remoteSlotTs && localSlotTs > baseSlotTs && mctx.local.staffNotes[s] !== mctx.remote.staffNotes[s]) {
      mctx.merged.staffNotes[s] = mctx.local.staffNotes[s];
      mctx.anyLocalDiffApplied = true;
    }
  }
}

// Bước 3–4b: công nợ N-1/N-2 chỉnh tay (QL), phân ca & bàn giao, khoản CK DV/thẻ NV chọn, xác nhận chốt tiền từng NV.
// Hàm thuần: chỉ đọc/ghi qua mctx (xem mergeDayThreeWay).
/** @param {MergeDayContext} mctx @returns {void} */
export function mergeDayDebtShiftCkConfirm(mctx) {
  // 3. Gộp từng ô công nợ N-1 / N-2 chỉnh tay (CHỈ Quản lý)
  if (!mctx.hasStrictStaffSlot) {
    ["n1_erp", "n1_dv", "n2_erp", "n2_dv"].forEach(fk => {
      if (mctx.local.debtOverride[fk] !== mctx.base.debtOverride[fk]) {
        mctx.merged.debtOverride[fk] = mctx.local.debtOverride[fk];
        mctx.anyLocalDiffApplied = true;
      }
    });
  }

  // 4. Gộp phân ca từng nhân viên (NV chỉ được đổi ca của chính mình) & giờ bàn giao ca (chỉ Quản lý)
  for (let s = 0; s < 9; s++) {
    if (!mctx.canWriteSlot(s)) continue;
    if (mctx.local.staffShifts[s] !== mctx.base.staffShifts[s]) {
      mctx.merged.staffShifts[s] = mctx.local.staffShifts[s];
      mctx.anyLocalDiffApplied = true;
    }
  }
  // 4a'. V5.6.1: Gộp yêu cầu nhận khoản thẻ lên hộ theo từng NV (gộp tập hợp 3 chiều: không hồi sinh khoản đã từ chối/duyệt)
  for (let s = 0; s < 9; s++) {
    if (!mctx.canWriteSlot(s)) continue;
    if (JSON.stringify(mctx.local.cardClaims[s]) !== JSON.stringify(mctx.base.cardClaims[s])) {
      let lCardRaw = Array.isArray(mctx.local.cardClaims[s]) ? mctx.local.cardClaims[s] : [];
      const lCardTs = Number(mctx.local.slotMergedAt?.[String(s)]) || 0;
      if (!mctx.hasStrictStaffSlot && mctx.remoteSlotDecidedNewer(s) && lCardTs > 0) {
        const bCardIds = new Set((Array.isArray(mctx.base.cardClaims[s]) ? mctx.base.cardClaims[s] : []).map((/** @type {any} */ x) => String(x?.id || "")).filter(Boolean));
        const rCardIds = new Set((Array.isArray(mctx.remote.cardClaims[s]) ? mctx.remote.cardClaims[s] : []).map((/** @type {any} */ x) => String(x?.id || "")).filter(Boolean));
        lCardRaw = lCardRaw.filter((/** @type {any} */ x) => {
          const id = String(x?.id || "");
          if (!id || bCardIds.has(id) || rCardIds.has(id)) return true;
          const cTs = Number(x?.ts) || 0;
          return !(cTs > 0 && cTs <= lCardTs);
        });
      }
      const nextCardCk = sanitizeCardClaimList(mergeClaimSetThreeWay(
        mctx.base.cardClaims[s], lCardRaw, mctx.remote.cardClaims[s],
        (/** @type {any} */ x) => (x && typeof x === "object") ? (String(x.id || "") || JSON.stringify(x)) : "",
        (/** @type {any} */ x) => ({ ...x })
      ), s);
      mctx.merged.cardClaims[s] = nextCardCk;
      if (JSON.stringify(nextCardCk) !== JSON.stringify(mctx.remote.cardClaims[s])) mctx.anyLocalDiffApplied = true;
    }
  }
  // 4b. V5.3: Gộp xác nhận chốt tiền từng NV (NV chỉ ghi được xác nhận của chính mình)
  for (let s = 0; s < 9; s++) {
    if (!mctx.canWriteSlot(s)) continue;
    if (JSON.stringify(mctx.local.staffConfirms[s]) !== JSON.stringify(mctx.base.staffConfirms[s])) {
      // cả máy này và Cloud cùng đổi xác nhận của NV -> giữ bản có mốc (xác nhận / duyệt) mới hơn; bằng nhau giữ Cloud.
      // VD: máy này chỉ có xác nhận gốc của NV, máy QL khác đã bấm "Duyệt lệch" / "Chấp nhận số mới" -> giữ bản đã duyệt.
      if (mctx.remoteSlotDecidedNewer(s)) continue;
      if (!mctx.hasStrictStaffSlot && JSON.stringify(mctx.remote.staffConfirms[s]) !== JSON.stringify(mctx.base.staffConfirms[s])) {
        const lSt = mctx.confirmStamp(mctx.local.staffConfirms[s]);
        const rSt = mctx.confirmStamp(mctx.remote.staffConfirms[s]);
        if (rSt >= lSt) continue;
      }
      const lCf = mctx.local.staffConfirms[s];
      mctx.merged.staffConfirms[s] = lCf ? { ...lCf } : null;
      mctx.anyLocalDiffApplied = true;
    }
  }
  if (!mctx.hasStrictStaffSlot) {
    ["ca1", "ca2"].forEach(tk => {
      if (mctx.local.shiftTimes[tk] !== mctx.base.shiftTimes[tk]) {
        mctx.merged.shiftTimes[tk] = mctx.local.shiftTimes[tk];
        mctx.anyLocalDiffApplied = true;
      }
    });
  }
}

// Bước 5–6: trường Quản trị (chỉ QL) và chia mệnh giá nộp MB.
// Hàm thuần: chỉ đọc/ghi qua mctx (xem mergeDayThreeWay).
/** @param {MergeDayContext} mctx @returns {void} */
export function mergeDayAdminAndSplit(mctx) {
  // 5. Gộp các trường Quản trị (CHỈ Quản lý)
  if (!mctx.hasStrictStaffSlot) {
    ["nopN1_ERP", "nopN1_DV", "nopDay_ERP", "nopDay_DV", "satSubmit", "debtMerge", "locked", "autoLocked"].forEach(f => {
      if ((mctx.local[f] ?? "") !== (mctx.base[f] ?? "")) {
        mctx.merged[f] = mctx.local[f];
        mctx.anyLocalDiffApplied = true;
      }
    });
    if (JSON.stringify(mctx.local.mgrReceipt || null) !== JSON.stringify(mctx.base.mgrReceipt || null)) {
      mctx.merged.mgrReceipt = mctx.local.mgrReceipt ? { ...mctx.local.mgrReceipt } : null;
      mctx.anyLocalDiffApplied = true;
    }
    if (mctx.local.note !== mctx.base.note) {
      const lTrim = String(mctx.local.note || "").trim();
      const rTrim = String(mctx.remote.note || "").trim();
      if (!lTrim) {
        mctx.merged.note = "";
      } else if (mctx.remote.note !== mctx.base.note && mctx.remote.note !== mctx.local.note) {
        if (!rTrim) mctx.merged.note = mctx.local.note;
        else if (rTrim.includes(lTrim)) mctx.merged.note = mctx.remote.note;
        else if (lTrim.includes(rTrim)) mctx.merged.note = mctx.local.note;
        else mctx.merged.note = rTrim + "\n" + lTrim;
      } else {
        mctx.merged.note = mctx.local.note;
      }
      mctx.anyLocalDiffApplied = true;
    }
  }

  // 6. Gộp chia mệnh giá nộp MB (NV chỉ tự reset split về auto khi sửa số liệu/mệnh giá của chính mình)
  if (mctx.hasStrictStaffSlot) {
    if (mctx.valsOrDenomsTouched) {
      mctx.merged.splitBM = null;
      mctx.merged.splitDV = null;
    }
  } else {
    if (JSON.stringify(mctx.local.splitBM) !== JSON.stringify(mctx.base.splitBM)) {
      mctx.merged.splitBM = mctx.local.splitBM ? [...mctx.local.splitBM] : (mctx.valsOrDenomsTouched ? null : mctx.remote.splitBM);
      mctx.anyLocalDiffApplied = true;
    } else if (mctx.valsOrDenomsTouched && mctx.local.splitBM === null && mctx.remote.splitBM !== null) {
      mctx.merged.splitBM = null;
    }
    if (JSON.stringify(mctx.local.splitDV) !== JSON.stringify(mctx.base.splitDV)) {
      mctx.merged.splitDV = mctx.local.splitDV ? [...mctx.local.splitDV] : (mctx.valsOrDenomsTouched ? null : mctx.remote.splitDV);
      mctx.anyLocalDiffApplied = true;
    } else if (mctx.valsOrDenomsTouched && mctx.local.splitDV === null && mctx.remote.splitDV !== null) {
      mctx.merged.splitDV = null;
    }
  }
}

/**
 * @param {any[]} basePool
 * @param {any[]} localPool
 * @param {any[]} remotePool
 * @param {boolean} isStaffMode
 * @param {any[] | null} mergedCardItemsOpt
 * @returns {any[]}
 */
export function mergeCardPoolThreeWay(basePool, localPool, remotePool, isStaffMode, mergedCardItemsOpt) {
  const baseArr = Array.isArray(basePool) ? basePool : [];
  const localArr = Array.isArray(localPool) ? localPool : [];
  const remoteArr = Array.isArray(remotePool) ? remotePool : [];
  const baseById = new Map(baseArr.map((/** @type {any} */ x) => [x.id, x]));
  const localById = new Map(localArr.map((/** @type {any} */ x) => [x.id, x]));
  const removed = isStaffMode ? new Set() : new Set([...baseById.keys()].filter(id => !localById.has(id)));
  const cardOwnerById = Array.isArray(mergedCardItemsOpt)
    ? new Map(mergedCardItemsOpt.filter((/** @type {any} */ c) => c && c.id && Number(c.staffIdx) >= 0).map((/** @type {any} */ c) => [c.id, Number(c.staffIdx)]))
    : null;
  const out = remoteArr.filter((/** @type {any} */ x) => !removed.has(x.id)).map((/** @type {any} */ rIt) => {
    const lIt = localById.get(rIt.id);
    if (!lIt || JSON.stringify(lIt) === JSON.stringify(rIt)) return rIt;
    const bIt = baseById.get(rIt.id);
    const lCh = !bIt || JSON.stringify(lIt) !== JSON.stringify(bIt);
    const rCh = !bIt || JSON.stringify(rIt) !== JSON.stringify(bIt);
    if (lCh && !rCh) return (isStaffMode && rIt.owner >= 0 && lIt.owner !== rIt.owner) ? rIt : lIt;
    if (!lCh && rCh) return rIt;
    if (cardOwnerById && cardOwnerById.has(rIt.id)) {
      const mOwn = cardOwnerById.get(rIt.id);
      if (lIt.owner === mOwn && rIt.owner !== mOwn) return lIt;
      if (rIt.owner === mOwn && lIt.owner !== mOwn) return rIt;
    }
    if (rIt.owner < 0 && lIt.owner >= 0) return lIt;
    return rIt;
  });
  const outIds = new Set(out.map((/** @type {any} */ x) => x.id));
  localArr.forEach((/** @type {any} */ x) => { if (!baseById.has(x.id) && !outIds.has(x.id)) { out.push(x); outIds.add(x.id); } });
  return sanitizeCardPool(out);
}

// Bước 7: chi tiết thẻ theo NV, kho thẻ dùng chung, báo cáo CK DV & báo cáo dùng chung, hóa đơn 098.
// Hàm thuần: chỉ đọc/ghi qua mctx (xem mergeDayThreeWay).
/** @param {MergeDayContext} mctx @returns {void} */
export function mergeDayCardsAndReports(mctx) {
  // 7. Gộp danh sách chi tiết thẻ THEO TỪNG MÃ GIAO DỊCH (3 chiều) & đồng bộ tổng ô thẻ theo phần không thuộc thẻ + tổng thẻ sau gộp
  if (mergeDayCardItemsAndValsThreeWay(mctx.base, mctx.local, mctx.remote, mctx.merged, mctx.canWriteSlot, mctx.hasStrictStaffSlot)) {
    mctx.anyLocalDiffApplied = true;
  }

  // 7b. V5.7.3: Danh sách khoản thẻ dùng chung — gộp 3 chiều theo mã (giữ chủ sở hữu khi QL gán lại / duyệt)
  if (JSON.stringify(mctx.local.cardPool) !== JSON.stringify(mctx.base.cardPool)) {
    mctx.merged.cardPool = mergeCardPoolThreeWay(mctx.base.cardPool, mctx.local.cardPool, mctx.remote.cardPool, mctx.hasStrictStaffSlot, mctx.merged.cardItems);
    mctx.anyLocalDiffApplied = true;
  }

  if (JSON.stringify(mctx.local.ckDvReport) !== JSON.stringify(mctx.base.ckDvReport)) {
    // NV được nạp file CK DV (file chung của cửa hàng) — chỉ ghi khi Cloud chưa có hoặc file của NV mới hơn
    const lUp = Number(mctx.local.ckDvReport?.uploadedAt) || 0, rUp = Number(mctx.remote.ckDvReport?.uploadedAt) || 0;
    if (mctx.hasStrictStaffSlot) {
      if (mctx.local.ckDvReport && (!mctx.remote.ckDvReport || lUp > rUp)) {
        mctx.merged.ckDvReport = mctx.local.ckDvReport;
        mctx.anyLocalDiffApplied = true;
      }
    } else {
      const ckRes = mergeCkDvReportForManager(mctx.base.ckDvReport, mctx.local.ckDvReport, mctx.remote.ckDvReport);
      mctx.merged.ckDvReport = ckRes.ckDvReport;
      if (ckRes.anyLocalDiffApplied) mctx.anyLocalDiffApplied = true;
    }
  }

  // Báo cáo dùng chung — mỗi loại giữ bản NẠP SAU CÙNG (NV cũng được ghi; chỉ QL được xóa/nén)
  {
    const ls = mctx.local.sharedReports || {}, bs = mctx.base.sharedReports || {}, rs = mctx.remote.sharedReports || {};
    if (JSON.stringify(ls) !== JSON.stringify(bs)) {
      const out = { ...rs };
      let changed = false;
      SHARED_REPORT_TYPES.forEach(t => {
        const l = ls[t];
        if (l && JSON.stringify(l) !== JSON.stringify(bs[t]) && (!rs[t] || (Number(l.uploadedAt) || 0) > (Number(rs[t].uploadedAt) || 0))) {
          out[t] = l;
          changed = true;
        } else if (!mctx.hasStrictStaffSlot && !l && bs[t] && (!rs[t] || (Number(rs[t].uploadedAt) || 0) <= (Number(bs[t].uploadedAt) || 0))) {
          if (out[t]) { delete out[t]; changed = true; }
        }
      });
      if (changed) { mctx.merged.sharedReports = sanitizeSharedReports(out); mctx.anyLocalDiffApplied = true; }
    }
  }

  // Hóa đơn 098 (chỉ QL lập khi nạp BCCS2) — NV không ghi đè
  if (!mctx.hasStrictStaffSlot && JSON.stringify(mctx.local.hd098) !== JSON.stringify(mctx.base.hd098)) {
    mctx.merged.hd098 = mctx.local.hd098;
    mctx.anyLocalDiffApplied = true;
  }
}

// Bước 7 (CCQ): gộp danh sách khoản CCQ BCCS theo mã, kèm điều chỉnh dv098 khi khoản được gán/bỏ gán NV.
// Hàm thuần: chỉ đọc/ghi qua mctx (xem mergeDayThreeWay).
/** @param {MergeDayContext} mctx @returns {void} */
export function mergeDayBccsCcqItems(mctx) {
  const localCcqChanged = JSON.stringify(mctx.local.bccsCcqItems) !== JSON.stringify(mctx.base.bccsCcqItems);
  const remoteCcqChanged = JSON.stringify(mctx.remote.bccsCcqItems) !== JSON.stringify(mctx.base.bccsCcqItems);
  if (localCcqChanged || remoteCcqChanged) {
    const baseById = new Map((mctx.base.bccsCcqItems || []).filter((/** @type {any} */ x) => x && x.id).map((/** @type {any} */ x) => [x.id, x]));
    const localById = new Map((mctx.local.bccsCcqItems || []).filter((/** @type {any} */ x) => x && x.id).map((/** @type {any} */ x) => [x.id, x]));
    const remoteById = new Map((mctx.remote.bccsCcqItems || []).filter((/** @type {any} */ x) => x && x.id).map((/** @type {any} */ x) => [x.id, x]));
    if (mctx.hasStrictStaffSlot) {
      if (localCcqChanged) {
        const outCcq = (mctx.remote.bccsCcqItems || []).map((/** @type {any} */ rIt) => {
          const lIt = rIt && rIt.id ? localById.get(rIt.id) : null;
          const bIt = rIt && rIt.id ? baseById.get(rIt.id) : null;
          if (lIt && JSON.stringify(lIt) !== JSON.stringify(bIt)) {
            if (JSON.stringify(lIt) === JSON.stringify(rIt)
                || (lIt.status === "applied" && rIt.status === "applied" && rIt.assignedStaffIdx === lIt.assignedStaffIdx)) {
              return rIt;
            }
            const rApplied = rIt.status === "applied" && rIt.assignedStaffIdx >= 0;
            const selfUnapplyOk = rApplied && lIt.status !== "applied"
              && mctx.isMySlot(rIt.assignedStaffIdx)
              && !!(bIt && bIt.status === "applied" && bIt.assignedStaffIdx === rIt.assignedStaffIdx);
            const ownedByOther = rApplied && rIt.assignedStaffIdx !== lIt.assignedStaffIdx && !selfUnapplyOk;
            const decidedSkipped = (rIt.status === "skipped");
            const bSlotBad = !!(bIt && bIt.status === "applied" && bIt.assignedStaffIdx >= 0 && !mctx.isMySlot(bIt.assignedStaffIdx));
            if (!ownedByOther && !decidedSkipped && !bSlotBad && (lIt.status !== "applied" || mctx.isMySlot(lIt.assignedStaffIdx))) {
              mctx.anyLocalDiffApplied = true;
              return JSON.parse(JSON.stringify(lIt));
            }
            if (lIt.status === "applied" && mctx.isMySlot(lIt.assignedStaffIdx) && (!bIt || bIt.status !== "applied" || bIt.assignedStaffIdx !== lIt.assignedStaffIdx)
                && mctx.local.vals.dv098[lIt.assignedStaffIdx] !== mctx.base.vals.dv098[lIt.assignedStaffIdx]) {
              mctx.merged.vals.dv098[lIt.assignedStaffIdx] = clampMoneyInt((Number(mctx.merged.vals.dv098[lIt.assignedStaffIdx]) || 0) - clampMoneyInt(lIt.amount));
              mctx.merged.splitBM = null; mctx.merged.splitDV = null;
            }
          }
          return rIt;
        });
        (mctx.local.bccsCcqItems || []).forEach((/** @type {any} */ lIt) => {
          if (lIt && lIt.id && !remoteById.has(lIt.id) && !baseById.has(lIt.id)) {
            if (lIt.status !== "applied" || mctx.isMySlot(lIt.assignedStaffIdx)) {
              outCcq.push(JSON.parse(JSON.stringify(lIt)));
              mctx.anyLocalDiffApplied = true;
            }
          }
        });
        mctx.merged.bccsCcqItems = outCcq;
      }
      const mById = new Map((mctx.merged.bccsCcqItems || []).filter((/** @type {any} */ x) => x && x.id).map((/** @type {any} */ x) => [x.id, x]));
      (mctx.base.bccsCcqItems || []).forEach((/** @type {any} */ bIt) => {
        if (!bIt || !bIt.id) return;
        const lIt = localById.get(bIt.id);
        const mIt = mById.get(bIt.id);
        if (bIt.status === "applied" && mctx.isMySlot(bIt.assignedStaffIdx)
            && lIt && lIt.status === "applied" && lIt.assignedStaffIdx === bIt.assignedStaffIdx
            && (!mIt || mIt.status !== "applied" || mIt.assignedStaffIdx !== bIt.assignedStaffIdx)
            && mctx.local.vals.dv098[bIt.assignedStaffIdx] !== mctx.base.vals.dv098[bIt.assignedStaffIdx]) {
          mctx.merged.vals.dv098[bIt.assignedStaffIdx] = clampMoneyInt((Number(mctx.merged.vals.dv098[bIt.assignedStaffIdx]) || 0) - clampMoneyInt(bIt.amount));
          mctx.merged.splitBM = null; mctx.merged.splitDV = null;
        }
      });
    } else {
      if (localCcqChanged) {
        const localIds = new Set((mctx.local.bccsCcqItems || []).filter((/** @type {any} */ x) => x && x.id).map((/** @type {any} */ x) => x.id));
        const sameIdSet = localIds.size > 0 && localIds.size === remoteById.size && [...localIds].every(id => remoteById.has(id));
        if (sameIdSet) {
          mctx.merged.bccsCcqItems = (mctx.remote.bccsCcqItems || []).map((/** @type {any} */ rIt) => {
            const lIt = rIt && rIt.id ? localById.get(rIt.id) : null;
            const bIt = rIt && rIt.id ? baseById.get(rIt.id) : null;
            if (lIt && JSON.stringify(lIt) !== JSON.stringify(bIt)) return JSON.parse(JSON.stringify(lIt));
            return rIt;
          });
        } else {
          mctx.merged.bccsCcqItems = mctx.local.bccsCcqItems;
        }
        mctx.anyLocalDiffApplied = true;
      }
      const mById = new Map((mctx.merged.bccsCcqItems || []).filter((/** @type {any} */ x) => x && x.id).map((/** @type {any} */ x) => [x.id, x]));
      (mctx.remote.bccsCcqItems || []).forEach((/** @type {any} */ rIt) => {
        if (!rIt || !rIt.id || rIt.status !== "applied" || !(rIt.assignedStaffIdx >= 0 && rIt.assignedStaffIdx <= 8)) return;
        const ro = rIt.assignedStaffIdx;
        const bIt = baseById.get(rIt.id);
        const mIt = mById.get(rIt.id);
        if ((!bIt || bIt.status !== "applied" || bIt.assignedStaffIdx !== ro) && (!mIt || mIt.status !== "applied" || mIt.assignedStaffIdx !== ro)
            && mctx.local.vals.dv098[ro] === mctx.base.vals.dv098[ro]) {
          mctx.merged.vals.dv098[ro] = clampMoneyInt((Number(mctx.merged.vals.dv098[ro]) || 0) - clampMoneyInt(rIt.amount));
          mctx.merged.splitBM = null; mctx.merged.splitDV = null;
        }
      });
      (mctx.base.bccsCcqItems || []).forEach((/** @type {any} */ bIt) => {
        if (!bIt || !bIt.id || bIt.status !== "applied" || !(bIt.assignedStaffIdx >= 0 && bIt.assignedStaffIdx <= 8)) return;
        const bo = bIt.assignedStaffIdx;
        const lIt = localById.get(bIt.id);
        const mIt = mById.get(bIt.id);
        if (lIt && lIt.status === "applied" && lIt.assignedStaffIdx === bo
            && (!mIt || mIt.status !== "applied" || mIt.assignedStaffIdx !== bo)
            && mctx.local.vals.dv098[bo] !== mctx.base.vals.dv098[bo]) {
          mctx.merged.vals.dv098[bo] = clampMoneyInt((Number(mctx.merged.vals.dv098[bo]) || 0) - clampMoneyInt(bIt.amount));
          mctx.merged.splitBM = null; mctx.merged.splitDV = null;
        }
      });
    }
  }
}

// Bước 7b–8: tên NV tạm trong ngày (QL), lịch sử tính nhanh, nhật ký thao tác ngày.
// Hàm thuần: chỉ đọc/ghi qua mctx (xem mergeDayThreeWay).
/** @param {MergeDayContext} mctx @returns {void} */
export function mergeDayOverridesCalcLogDayLog(mctx) {
  // 7b. Gộp tên nhân viên tạm trong ngày (CHỈ Quản lý mới được ghi dayStaffOverrides lên Cloud)
  if (!mctx.hasStrictStaffSlot) {
    const allOvKeys = new Set([...Object.keys(mctx.base.dayStaffOverrides || {}), ...Object.keys(mctx.local.dayStaffOverrides || {})]);
    allOvKeys.forEach(sk => {
      if (JSON.stringify(mctx.local.dayStaffOverrides[sk]) !== JSON.stringify(mctx.base.dayStaffOverrides[sk])) {
        if (!mctx.merged.dayStaffOverrides || typeof mctx.merged.dayStaffOverrides !== "object") mctx.merged.dayStaffOverrides = {};
        if (!mctx.local.dayStaffOverrides[sk]) delete mctx.merged.dayStaffOverrides[sk];
        else mctx.merged.dayStaffOverrides[sk] = JSON.parse(JSON.stringify(mctx.local.dayStaffOverrides[sk]));
        mctx.anyLocalDiffApplied = true;
      }
    });
  }

  // 7c. Gộp lịch sử tính nhanh (NV chỉ được ghi khóa calcLog thuộc cột của chính mình)
  const allLogKeys = new Set([...Object.keys(mctx.base.calcLog || {}), ...Object.keys(mctx.local.calcLog || {})]);
  allLogKeys.forEach(lk => {
    if (mctx.hasStrictStaffSlot) {
      const mLk = String(lk).match(/-([0-8])$/);
      if (!mLk || !mctx.isMySlot(mLk[1])) return;
    }
    if (JSON.stringify(mctx.local.calcLog[lk]) !== JSON.stringify(mctx.base.calcLog[lk])) {
      if (mctx.local.calcLog[lk] === undefined) delete mctx.merged.calcLog[lk];
      else mctx.merged.calcLog[lk] = Array.isArray(mctx.local.calcLog[lk]) ? mctx.local.calcLog[lk].slice(-8) : mctx.local.calcLog[lk];
      mctx.anyLocalDiffApplied = true;
    }
  });

  // 8. Gộp Nhật ký thao tác ngày (hợp nhất & loại trùng chặt theo giây + người dùng + nội dung, giữ 25 dòng mới nhất)
  const logSig = (/** @type {any} */ item) => `${Math.floor((Number(item.ts) || 0) / 1000)}|${item.who || ""}|${item.msg}`;
  const baseLogs = mctx.base.dayLog || [];
  const localLogs = mctx.local.dayLog || [];
  const remoteLogs = mctx.remote.dayLog || [];
  const prunedAllLogsLocally = !mctx.hasStrictStaffSlot && localLogs.length === 0 && baseLogs.length > 0;
  const prunedSigs = prunedAllLogsLocally ? new Set(baseLogs.filter((/** @type {any} */ x) => x && x.msg).map(logSig)) : null;
  const keptRemoteLogs = prunedSigs ? remoteLogs.filter((/** @type {any} */ x) => !x || !x.msg || !prunedSigs.has(logSig(x))) : remoteLogs;
  const combinedLogs = [...keptRemoteLogs, ...localLogs];
  if (combinedLogs.length) {
    const seen = new Set();
    /** @type {any[]} */
    const deduped = [];
    combinedLogs.forEach(item => {
      if (!item || !item.msg) return;
      const sig = logSig(item);
      if (!seen.has(sig)) {
        seen.add(sig);
        deduped.push(item);
      }
    });
    deduped.sort((a, b) => (Number(a.ts) || 0) - (Number(b.ts) || 0));
    mctx.merged.dayLog = deduped.slice(-DAY_LOG_MAX);
    if (JSON.stringify(mctx.merged.dayLog) !== JSON.stringify(remoteLogs)) {
      mctx.anyLocalDiffApplied = true;
    }
  } else {
    mctx.merged.dayLog = [];
    if (remoteLogs.length) mctx.anyLocalDiffApplied = true;
  }
}

/** @param {any} baseRaw @param {any} localRaw @param {any} remoteRaw @returns {Record<string, any>} */
export function mergeMonthMetaThreeWay(baseRaw, localRaw, remoteRaw) {
  const base = extractMonthMetaForCloud(baseRaw || {});
  const local = extractMonthMetaForCloud(localRaw || {});
  const remote = extractMonthMetaForCloud(remoteRaw || {});
  /** @type {Record<string, any>} */
  const merged = JSON.parse(JSON.stringify(remote));

  ["defaultSatSubmit", "depositorKey", "prevERP", "prevDV", "mergeFrom", "mergeTo"].forEach(f => {
    if (local[f] !== base[f]) merged[f] = local[f];
  });
  ["holidays", "mergeSplitBM", "mergeSplitDV", "bankDeps"].forEach(f => {
    if (JSON.stringify(local[f]) !== JSON.stringify(base[f])) merged[f] = local[f];
  });
  merged.staffReviewedAt = Math.max(Number(local.staffReviewedAt) || 0, Number(remote.staffReviewedAt) || 0);
  merged.backedUpAt = Math.max(Number(local.backedUpAt) || 0, Number(remote.backedUpAt) || 0);
  merged.prunedAt = Math.max(Number(local.prunedAt) || 0, Number(remote.prunedAt) || 0);
  // Gộp từng ô nhân sự (Tên / Mã ERP / User BCCS2 + erpHashes) theo từng nhân viên
  if (Array.isArray(merged.staff) && Array.isArray(local.staff) && Array.isArray(base.staff)) {
    for (let i = 0; i < 9; i++) {
      if (!merged.staff[i]) merged.staff[i] = { name: "", erpCode: "", bccs: "" };
      const lSt = /** @type {Record<string, any> | undefined} */ (local.staff[i]);
      const bSt = /** @type {Record<string, any> | undefined} */ (base.staff[i]);
      const mSt = /** @type {Record<string, any>} */ (merged.staff[i]);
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
      const hashes = (typeof buildStaffErpHashes === "function")
        ? buildStaffErpHashes(merged.staff[i].erpCode || "", baseExistingHashes)
        : (baseExistingHashes || []);
      if (hashes.length) merged.staff[i].erpHashes = hashes;
      else delete merged.staff[i].erpHashes;
    }
  }
  return merged;
}

/**
 * @param {any} baseSliceRaw
 * @param {any} localSliceRaw
 * @param {any} remoteSliceRaw
 * @param {boolean} [isStaffMode]
 * @param {any} [allowedSlotsOpt]
 * @returns {{ merged: { ckDvReport: any, sharedReports: Record<string, any>, cardPool: any[], bccsCcqItems: any[] }, anyChanged: boolean, rejectedCcqClaims: { id: string, amount: number, slot: number, winnerSlot: number }[] }}
 */
export function mergeSharedDaySliceThreeWay(baseSliceRaw, localSliceRaw, remoteSliceRaw, isStaffMode, allowedSlotsOpt) {
  const base = normalizeSharedDaySlice(baseSliceRaw || {});
  const local = normalizeSharedDaySlice(localSliceRaw || {});
  const remote = normalizeSharedDaySlice(remoteSliceRaw || {});
  const merged = JSON.parse(JSON.stringify(remote));
  let anyChanged = false;
  /** @type {{ id: string, amount: number, slot: number, winnerSlot: number }[]} */
  const rejectedCcqClaims = [];
  const allowedSet = (allowedSlotsOpt !== undefined && allowedSlotsOpt !== null) ? toSlotSet(allowedSlotsOpt) : null;

  if (JSON.stringify(local.ckDvReport) !== JSON.stringify(base.ckDvReport)) {
    const lUp = Number(local.ckDvReport?.uploadedAt) || 0, rUp = Number(remote.ckDvReport?.uploadedAt) || 0;
    if (!isStaffMode || (local.ckDvReport && (!remote.ckDvReport || lUp > rUp))) {
      merged.ckDvReport = local.ckDvReport;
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
    const baseById = new Map((base.bccsCcqItems || []).filter((/** @type {any} */ x) => x && x.id).map((/** @type {any} */ x) => [x.id, x]));
    const remoteById = new Map((remote.bccsCcqItems || []).filter((/** @type {any} */ x) => x && x.id).map((/** @type {any} */ x) => [x.id, x]));
    const outCcq = (remote.bccsCcqItems || []).map((/** @type {any} */ rIt) => {
      const lIt = (local.bccsCcqItems || []).find((/** @type {any} */ x) => x && x.id === rIt.id);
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
    (local.bccsCcqItems || []).forEach((/** @type {any} */ lIt) => {
      if (lIt && lIt.id && !remoteById.has(lIt.id) && !baseById.has(lIt.id)) {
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

/**
 * @param {any} baseSliceRaw
 * @param {any} localSliceRaw
 * @param {any} remoteSliceRaw
 * @param {number | string} slot
 * @param {any[]} [dayCcqItemsOpt]
 * @param {any} [dayCkDvOpt]
 * @returns {Record<string, any> | null}
 */
export function mergeStaffSlotSliceThreeWay(baseSliceRaw, localSliceRaw, remoteSliceRaw, slot, dayCcqItemsOpt, dayCkDvOpt) {
  const s = Number(slot);
  const bSlice = (baseSliceRaw && typeof baseSliceRaw === "object") ? baseSliceRaw : {};
  const lSlice = (localSliceRaw && typeof localSliceRaw === "object") ? localSliceRaw : {};
  const rSlice = (remoteSliceRaw && typeof remoteSliceRaw === "object") ? remoteSliceRaw : {};
  const bDay = buildDayWithSingleSlotSlice(s, bSlice);
  const lDay = buildDayWithSingleSlotSlice(s, lSlice);
  const rDay = buildDayWithSingleSlotSlice(s, rSlice);
  if (dayCkDvOpt && typeof dayCkDvOpt === "object") {
    const cloneCk = (/** @type {any} */ ck) => (ck && typeof ck === "object") ? JSON.parse(JSON.stringify(ck)) : null;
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

  const rCcqIds = new Set((Array.isArray(rSlice.ccqApplied) ? rSlice.ccqApplied : []).map((/** @type {any} */ c) => c && c.id ? String(c.id) : "").filter(Boolean));
  const ccqMap = new Map();
  [...(Array.isArray(rSlice.ccqApplied) ? rSlice.ccqApplied : []), ...(Array.isArray(lSlice.ccqApplied) ? lSlice.ccqApplied : [])].forEach(c => {
    if (!c || !c.id) return;
    const amt = clampMoneyInt(c.amount);
    if (amt !== 0) ccqMap.set(String(c.id), { id: String(c.id), amount: amt });
  });
  if (Array.isArray(dayCcqItemsOpt) && dayCcqItemsOpt.length) {
    const dayMap = new Map(dayCcqItemsOpt.filter(x => x && x.id).map(x => [x.id, x]));
    Array.from(ccqMap.keys()).forEach(id => {
      const it = dayMap.get(id);
      if (it && ((it.status === "applied" && it.assignedStaffIdx !== s) || it.status === "skipped")) {
        const cObj = ccqMap.get(id);
        if (cObj && rCcqIds.has(id) && lDay.vals.dv098[s] === bDay.vals.dv098[s]) {
          mergedDay.vals.dv098[s] = clampMoneyInt((Number(mergedDay.vals.dv098[s]) || 0) - clampMoneyInt(cObj.amount));
        }
        ccqMap.delete(id);
      }
    });
  }
  const outSlice = extractStaffSlotSlice(mergedDay, s);
  if (!outSlice) return null; // ô NV không hợp lệ
  if (ccqMap.size > 0) outSlice.ccqApplied = Array.from(ccqMap.values());
  return outSlice;
}
