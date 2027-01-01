// Chia mệnh giá nộp tiền và chuẩn hóa danh sách người nộp. Module thuần.

import { DENOMS, MAX_MONEY_ABS, UNSAFE_OBJ_KEYS } from "./app-constants.js";
import { clampDenomQty, cleanIdStr, cleanTextCap, hasOwn } from "./data-sanitize.js";
import { fmtSigned } from "./format-vn.js";
import { stripAccentsVN } from "./report-text.js";

// chia mệnh giá mặc định = cách TỐI ƯU (trước là lấy tờ to trước, phải bấm nút "Gợi ý chia tiền" mới tối ưu).
// Có bộ nhớ đệm vì hàm được gọi nhiều lần mỗi lần vẽ lại.
/** @type {Map<string, number[]>} */
const autoSplitCache = new Map();

/** Chia tờ tiền tối ưu cho số tiền target (có bộ nhớ đệm). @param {unknown} avail số tờ có [9] @param {unknown} target @returns {number[]} */
export function autoSplit(avail, target) {
  const srcAvail = Array.isArray(avail) ? avail : [];
  const availClean = Array.from({ length: 9 }, (_, i) => clampDenomQty(srcAvail[i]));
  const tgtClean = Number.isFinite(Number(target)) ? Math.round(Number(target)) : 0;
  const key = availClean.join(",") + "|" + tgtClean;
  let r = autoSplitCache.get(key);
  if (!r) { r = optimalSplit(availClean, tgtClean); if (autoSplitCache.size > 500) autoSplitCache.clear(); autoSplitCache.set(key, r); }
  return [...r];
}

/** Lấy tờ to trước. @param {number[]} avail @param {number} target @returns {number[]} */
export function greedySplit(avail, target) {
  let rem = Math.max(0, Math.round(target));
  const res = Array(9).fill(0);
  for (let i = 0; i < 9; i++) {
    const take = Math.min(avail[i], Math.floor(rem / DENOMS[i]));
    res[i] = take;
    rem -= take * DENOMS[i];
  }
  return res;
}

// Thuật toán gợi ý chia tiền tối ưu (tìm tổ hợp gần target nhất)
/** Tổ hợp tờ gần target nhất. @param {unknown} avail @param {unknown} target @returns {number[]} */
export function optimalSplit(avail, target) {
  const tgtNum = Number(target);
  if (!Number.isFinite(tgtNum) || tgtNum <= 0) return Array(9).fill(0);
  const tgt = Math.min(MAX_MONEY_ABS, Math.round(tgtNum));
  if (tgt <= 0) return Array(9).fill(0);
  const srcAvail = Array.isArray(avail) ? avail : [];
  const availClean = Array.from({ length: 9 }, (_, i) => clampDenomQty(srcAvail[i]));
  const availSum = availClean.reduce((s, c, i) => s + c * DENOMS[i], 0);
  if (availSum <= tgt) return availClean;
  let best = greedySplit(availClean, tgt);
  let bestSum = best.reduce((s, c, i) => s + c * DENOMS[i], 0);
  let bestDiff = Math.abs(bestSum - tgt);
  if (bestDiff === 0) return best;

  // Tìm kiếm nhánh cận nhẹ trên các mệnh giá lớn để giảm lệch tối đa
  const cur = Array(9).fill(0);
  let steps = 0;
  /** @param {number} idx @param {number} curSum */
  function dfs(idx, curSum) {
    if (steps++ > 8000 || bestDiff === 0) return;
    if (idx === 9) {
      const diff = Math.abs(curSum - tgt);
      if (diff < bestDiff) {
        bestDiff = diff;
        best = [...cur];
      }
      return;
    }
    const d = DENOMS[idx];
    const ideal = Math.min(availClean[idx], Math.max(0, Math.floor((tgt - curSum) / d)));
    const candidates = [ideal];
    if (ideal + 1 <= availClean[idx]) candidates.push(ideal + 1);
    if (ideal - 1 >= 0) candidates.push(ideal - 1);
    if (ideal - 2 >= 0) candidates.push(ideal - 2);
    for (const c of candidates) {
      cur[idx] = c;
      dfs(idx + 1, curSum + c * d);
    }
    cur[idx] = 0;
  }
  dfs(0, 0);
  return best;
}

/**
 * V30.4: tờ tiền đã nộp trước trong ngày. Tiền đi nộp giữa ngày là tiền ca 1 đã đếm, tiền ca 2 lúc đó chưa có,
 * nên chỉ lấy trong số tờ của ca 1. null: tờ của ca 1 không ghép đúng được số đã nộp (hoặc chưa ai chọn ca 1).
 * @param {{ staffDenoms?: unknown, staffShifts?: unknown }} day @param {number} amt @returns {number[] | null}
 */
export function depositedFromShift1(day, amt) {
  const a = Math.round(Number(amt) || 0);
  const shifts = day?.staffShifts, rows = day?.staffDenoms;
  if (!(a > 0) || !Array.isArray(rows) || !Array.isArray(shifts)) return null;
  const pool = Array(9).fill(0);
  rows.forEach((row, s) => {
    if (shifts[s] === "ca1" && Array.isArray(row)) for (let k = 0; k < 9; k++) pool[k] += clampDenomQty(row[k]);
  });
  const dep = autoSplit(pool, a);
  const sum = dep.reduce((t, c, k) => t + c * DENOMS[k], 0);
  return Math.abs(sum - a) < DENOMS[8] ? dep : null;
}

/** Số tờ đã nộp do Quản lý nhập (9 mệnh giá). null: chưa nhập. @param {{ nopDay_Den?: unknown } | null | undefined} day @returns {number[] | null} */
export function manualDepositedNotes(day) {
  const raw = day?.nopDay_Den;
  if (!Array.isArray(raw) || raw.length !== 9) return null;
  const den = raw.map(x => clampDenomQty(x));
  return den.some(x => x > 0) ? den : null;
}

/** Số tờ hiện ở bảng "Số tờ đã nộp": bản nhập tay, tờ Ca 1, hoặc ước tính từ tờ đã đếm trong ngày. @param {HniDayCalc} c @returns {number[]} */
export function depositedNotesForEdit(c) {
  return c.nopDayDenoms ? [...c.nopDayDenoms] : autoSplit(c.totalDenoms, c.nopDayERP + c.nopDayDV);
}

/** Cộng tiền nộp trước của một ngày vào phần đã biết tờ (known) hoặc phần phải đoán (rest). @param {{ known: number[], rest: number }} acc @param {HniDayCalc} c */
export function addDeposited(acc, c) {
  if (c.nopDayDenoms) c.nopDayDenoms.forEach((n, k) => { acc.known[k] += n; });
  else acc.rest += (c.nopDayERP || 0) + (c.nopDayDV || 0);
}

// V20.1: tách số tiền đã nộp trước trong ngày (hôm nộp 2 lần) ra khỏi tổng tờ trước khi chia giấy nộp phần còn lại.
/** @param {number[]} pool @param {number} amt phần chưa biết tờ, app tự đoán @param {number[]} [known] tờ đã biết chắc @returns {number[]} */
export function removeDepositedFromPool(pool, amt, known) {
  const left = known ? pool.map((t, k) => Math.max(0, t - (known[k] || 0))) : pool;
  const a = Math.round(Number(amt) || 0);
  if (!(a > 0)) return left;
  const dep = autoSplit(left, a);
  return left.map((t, k) => t - (dep[k] || 0));
}

/**
 * V27.4: một bên âm (VD khách chuyển khoản dịch vụ nhiều hơn tiền mặt dịch vụ) thì tiền mặt thật chỉ còn phần đã bù trừ:
 * lấy số âm trừ vào phiếu bên kia. Chỉ đổi số phải nộp trên phiếu, công nợ ERP / DV 098 giữ nguyên.
 * @param {number} bm @param {number} dv @returns {{ bm: number, dv: number, offset: number }} offset: dương = DV âm trừ vào phiếu ERP, âm = ERP âm trừ vào phiếu DV
 */
export function netSplitTargets(bm, dv) {
  if (bm > 0 && dv < 0) { const k = Math.min(bm, -dv); return { bm: bm - k, dv: dv + k, offset: k }; }
  if (dv > 0 && bm < 0) { const k = Math.min(dv, -bm); return { bm: bm + k, dv: dv - k, offset: -k }; }
  return { bm, dv, offset: 0 };
}

/** Tờ tiền cho phiếu ERP. DV âm đã bù trừ hết thì phiếu DV không còn gì để nộp: mọi tờ vào phiếu ERP.
 * @param {number[]} pool @param {number} targetBM @param {number} offset @returns {number[]} */
export function splitPoolForBM(pool, targetBM, offset) {
  return offset > 0 && targetBM > 0 && Array.isArray(pool) ? pool.map(t => clampDenomQty(t)) : autoSplit(pool, targetBM);
}

/**
 * V27.4: Nộp gộp nhiều ngày — cộng tờ tiền và số phải nộp các ngày from..to (đã bớt tiền nộp trước trong ngày), bù trừ bên âm.
 * @param {(day: number) => (HniDayCalc | null)} calcFn @param {number} from @param {number} to
 * @returns {{ avail: number[], bm: number, dv: number, autoBM: number[] }} autoBM: tờ tiền tự chia cho phiếu ERP
 */
export function sumMergeRange(calcFn, from, to) {
  let avail = Array(9).fill(0), bm = 0, dv = 0;
  const dep = { known: Array(9).fill(0), rest: 0 };
  for (let i = Number(from); i <= Math.min(31, Number(to)); i++) {
    const c = typeof calcFn === "function" ? calcFn(i) : null;
    if (!c?.meta?.valid) continue;
    const nopE = c.nopDayERP || 0, nopD = c.nopDayDV || 0;
    bm += c.tongBM - nopE; dv += c.tongDV - nopD;
    addDeposited(dep, c);
    avail = avail.map((x, k) => x + c.totalDenoms[k]);
  }
  avail = removeDepositedFromPool(avail, dep.rest, dep.known);
  const net = netSplitTargets(bm, dv);
  return { avail, bm: net.bm, dv: net.dv, autoBM: splitPoolForBM(avail, net.bm, net.offset) };
}

/** V23.3: ngưỡng báo màu ở mục 8 "Kiểm tra sổ": tới 10.000đ xanh, trên 10.000đ vàng, từ 100.000đ đỏ. */
export const SPLIT_DIFF_WARN_OVER = 10000;
export const SPLIT_DIFF_ERR_FROM = 100000;

/**
 * Số tiền chênh lệch khi chia giấy nộp: lấy số lớn nhất trong lệch phiếu BM, lệch phiếu DV, lệch tổng và tiền của các tờ chia thiếu / thừa.
 * @param {number} diffBM @param {number} diffDV @param {number[]} remDenoms @returns {{ amount: number, level: "ok" | "warn" | "err" }}
 */
export function getSplitDiffLevel(diffBM, diffDV, remDenoms) {
  const bm = Number(diffBM) || 0, dv = Number(diffDV) || 0;
  const remAmt = (Array.isArray(remDenoms) ? remDenoms : []).reduce((s, x, i) => s + Math.abs(Number(x) || 0) * (DENOMS[i] || 0), 0);
  const amount = Math.max(Math.abs(bm), Math.abs(dv), Math.abs(bm + dv), remAmt);
  return { amount, level: amount >= SPLIT_DIFF_ERR_FROM ? "err" : (amount > SPLIT_DIFF_WARN_OVER ? "warn" : "ok") };
}

/** @param {number} diffBM @param {number} diffDV @param {unknown} remDenoms @returns {{ cls: "ok" | "err", text: string }} */
export function getSplitStatusBanner(diffBM, diffDV, remDenoms) {
  const arr = Array.isArray(remDenoms) ? remDenoms : [Number(remDenoms) || 0];
  const hasNeg = arr.some(x => x < 0);
  const absRem = arr.reduce((a, b) => a + Math.abs(b), 0);
  if (hasNeg) {
    return { cls: "err", text: "✖ Có mệnh giá chia VƯỢT QUÁ số tờ thực tế (cột Còn lại bị âm) — Kiểm tra lại các ô báo đỏ!" };
  }
  if (absRem !== 0) {
    return { cls: "err", text: `✖ Cột CÒN LẠI chưa khớp theo từng mệnh giá (lệch ${absRem} tờ) — Chưa chia đủ số tờ thực tế!` };
  }
  if (diffBM === 0 && diffDV === 0) {
    return { cls: "ok", text: "✓ Khớp hoàn toàn mệnh giá nộp BM & DV (0đ)" };
  }
  const absBM = Math.abs(diffBM);
  const absDV = Math.abs(diffDV);
  const absTotal = Math.abs(diffBM + diffDV);
  if (absBM <= 10000 && absDV <= 10000 && absTotal <= 10000) {
    return { cls: "ok", text: `✓ Khớp mệnh giá nộp BM & DV (trong ngưỡng ≤ 10.000đ | BM: ${fmtSigned(diffBM)}đ, DV: ${fmtSigned(diffDV)}đ)` };
  }
  if (diffBM + diffDV === 0) {
    return { cls: "err", text: `⚠ Lệch mệnh giá trên 10.000đ | BM: ${fmtSigned(diffBM)}đ, DV: ${fmtSigned(diffDV)}đ — Cần đổi tiền lẻ hoặc chỉnh tay số tờ ở bảng chia` };
  }
  return { cls: "err", text: `✖ Lệch tổng tiền mặt thực tế: ${fmtSigned(diffBM + diffDV)}đ (BM: ${fmtSigned(diffBM)}đ, DV: ${fmtSigned(diffDV)}đ)` };
}

// KHÔNG ghi cứng số CCCD / SĐT / ngày cấp trong mã nguồn (file index.html đưa lên Web ai cũng xem được mã nguồn).
// Bấm [✏️ Bổ sung] trong mục Quản lý người nộp để nhập 1 lần — thông tin được lưu trong máy & đồng bộ Cloud (chỉ tài khoản được cấp quyền mới đọc được).
/** @type {Record<string, HniDepositor>} */
export const DEPOSITOR_PRESETS = {
  toan: {
    id: "toan",
    label: "LÊ NGỌC TOÁN",
    name: "LE NGOC TOAN",
    fullNameVN: "LÊ NGỌC TOÁN",
    signName: "Lê Ngọc Toán",
    idNo: "",
    issuedDate: "",
    issuedBy: "Bộ Công An",
    placeVN: "Cục trưởng Cục cảnh sát QLHC về TTXH",
    phone: "",
    address: "HNI23 282 MINH KHAI PHƯỜNG TƯƠNG MAI HÀ NỘI",
    fullAddressVN: "HNI23 - HNI, P, 282 Minh khai, Tổ dân phố 20, Phường Tương Mai, Thành phố Hà Nội"
  },
  thang: {
    id: "thang",
    label: "PHẠM VĂN THẮNG",
    name: "PHAM VAN THANG",
    fullNameVN: "PHẠM VĂN THẮNG",
    signName: "Phạm Văn Thắng",
    idNo: "",
    issuedDate: "",
    issuedBy: "Bộ Công An",
    placeVN: "Cục trưởng Cục cảnh sát QLHC về TTXH",
    phone: "",
    address: "HNI23 282 MINH KHAI PHƯỜNG TƯƠNG MAI HÀ NỘI",
    fullAddressVN: "HNI23 - HNI, P, 282 Minh khai, Tổ dân phố 20, Phường Tương Mai, Thành phố Hà Nội"
  }
};

export const DEFAULT_HNI23_FULL_ADDR = "HNI23 - HNI, P, 282 Minh khai, Tổ dân phố 20, Phường Tương Mai, Thành phố Hà Nội";

/** @param {unknown} str @returns {string} 8 ký tự hex */
export function shortFnv1aHex(str) {
  let h = 0x811c9dc5;
  const s = String(str || "");
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return (h >>> 0).toString(16).padStart(8, "0");
}

/** @param {unknown} rawId @returns {boolean} */
export function isExactSafeDepositorId(rawId) {
  const rawStr = String(rawId ?? "").trim();
  const cleaned = cleanIdStr(rawStr, 64);
  return !!(cleaned
    && cleaned === rawStr
    && !UNSAFE_OBJ_KEYS.has(cleaned)
    && !Object.prototype.hasOwnProperty.call(Object.prototype, cleaned));
}

/** @param {unknown} rawId @param {unknown} fallbackSeed @returns {string} */
export function normalizeDepositorId(rawId, fallbackSeed) {
  const rawStr = String(rawId ?? "").trim();
  if (isExactSafeDepositorId(rawStr)) return rawStr;
  return ("dep_" + shortFnv1aHex(rawStr + "|" + String(fallbackSeed || ""))).slice(0, 64);
}

/** @param {any} raw @param {Set<string>} usedIds @returns {HniDepositor | null} */
export function normalizeCustomDepositor(raw, usedIds) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const fullNameVN = cleanTextCap(String(raw.fullNameVN || "").trim(), 120);
  if (!fullNameVN) return null;
  const rawIdStr = String(raw.id ?? "").trim();
  const exactSafe = isExactSafeDepositorId(rawIdStr);
  let id = normalizeDepositorId(rawIdStr, fullNameVN + "|" + String(raw.idNo || ""));
  if (!exactSafe && usedIds) {
    const baseId = id;
    let seq = 2;
    while (usedIds.has(id) || hasOwn(DEPOSITOR_PRESETS, id)) {
      const suf = "_" + (seq++);
      id = baseId.slice(0, Math.max(1, 64 - suf.length)) + suf;
    }
  }
  if (usedIds) usedIds.add(id);
  const fullAddressVN = cleanTextCap(String(raw.fullAddressVN || "").trim(), 300) || DEFAULT_HNI23_FULL_ADDR;
  const addr = cleanTextCap(String(raw.address || "").trim(), 200)
    || (fullAddressVN.length > 52 ? "HNI23 282 MINH KHAI PHƯỜNG TƯƠNG MAI HÀ NỘI" : fullAddressVN.toUpperCase());
  return {
    id,
    name: cleanTextCap(String(raw.name || "").trim(), 120) || cleanTextCap(stripAccentsVN(fullNameVN).toUpperCase(), 120),
    fullNameVN,
    signName: cleanTextCap(String(raw.signName || "").trim(), 120) || fullNameVN,
    idNo: cleanTextCap(String(raw.idNo || "").trim(), 32),
    issuedDate: cleanTextCap(String(raw.issuedDate || "").trim(), 32),
    issuedBy: cleanTextCap(String(raw.issuedBy || "").trim(), 120) || "Bộ Công An",
    placeVN: cleanTextCap(String(raw.placeVN || "").trim(), 160) || "Hà Nội",
    phone: cleanTextCap(String(raw.phone || "").trim(), 32),
    address: addr,
    fullAddressVN
  };
}

export const MAX_CUSTOM_DEPOSITORS = 50;

/** @param {unknown} list @returns {HniDepositor[]} */
export function normalizeCustomDepositorsList(list) {
  if (!Array.isArray(list)) return [];
  /** @type {Set<string>} */
  const usedIds = new Set();
  /** @type {Map<string, HniDepositor>} */
  const byId = new Map();
  let customCount = 0;
  for (const raw of list) {
    const item = normalizeCustomDepositor(raw, usedIds);
    if (!item) continue;
    const isPreset = hasOwn(DEPOSITOR_PRESETS, item.id);
    if (byId.has(item.id)) {
      byId.delete(item.id);
      byId.set(item.id, item);
    } else if (isPreset || customCount < MAX_CUSTOM_DEPOSITORS) {
      byId.set(item.id, item);
      if (!isPreset) customCount++;
    }
  }
  return Array.from(byId.values());
}
