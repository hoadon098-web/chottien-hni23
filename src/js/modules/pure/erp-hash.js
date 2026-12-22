// Băm mã ERP của nhân viên (eh1:...) để đồng bộ mà không lộ mã gốc. Mã cửa hàng lấy qua hàm được app cài vào
// (setErpHashStoreIdProvider), nên module không tự đọc cấu hình cloud.

import { sha256Hex } from "./password-hash.js";

/** @type {Map<string, string>} */
const erpHashMemo = new Map();
/** @type {null | (() => unknown)} */
let erpHashStoreIdProvider = null;

// App cài hàm trả mã cửa hàng đang cấu hình (đọc cấu hình cloud nằm ngoài module này).
/** @param {unknown} fn hàm trả mã cửa hàng (không phải hàm → bỏ) */
export function setErpHashStoreIdProvider(fn) {
  erpHashStoreIdProvider = typeof fn === "function" ? /** @type {() => unknown} */ (fn) : null;
  erpHashMemo.clear();
}

/** @param {unknown} storeIdOpt @returns {string} */
function resolveErpHashStoreId(storeIdOpt) {
  if (storeIdOpt) return String(storeIdOpt).trim().toUpperCase() || "HNI23";
  try {
    if (erpHashStoreIdProvider) return String(erpHashStoreIdProvider() || "HNI23").trim().toUpperCase() || "HNI23";
  } catch { /* bỏ qua có chủ đích: dữ liệu không hợp lệ thì dùng giá trị mặc định */ }
  return "HNI23";
}

/** @param {unknown} h @returns {h is string} */
export function isValidErpHashToken(h) {
  return typeof h === "string" && /^eh1:[0-9a-f]{32}$/.test(h);
}

/** Mã băm eh1:... của 1 mã ERP (theo cửa hàng). @param {unknown} rawToken @param {unknown} [storeIdOpt] @returns {string} */
export function computeErpTokenHash(rawToken, storeIdOpt) {
  const tok = String(rawToken || "").trim().toLowerCase();
  if (!tok) return "";
  const sid = resolveErpHashStoreId(storeIdOpt);
  const cacheKey = sid + "|" + tok;
  const memo = erpHashMemo.get(cacheKey);
  if (memo !== undefined) return memo;
  let acc = sha256Hex("hni23_erp_v10_1|" + sid + "|" + tok);
  for (let r = 0; r < 400; r++) {
    acc = sha256Hex(acc + ":" + r + ":" + sid);
  }
  const out = "eh1:" + acc.slice(0, 32);
  if (erpHashMemo.size > 500) erpHashMemo.clear();
  erpHashMemo.set(cacheKey, out);
  return out;
}

/** @param {unknown} erpCodeCsv @param {unknown} [existingHashes] @param {unknown} [storeIdOpt] @returns {string[]} */
export function buildStaffErpHashes(erpCodeCsv, existingHashes, storeIdOpt) {
  const cleanTokens = String(erpCodeCsv || "")
    .split(/[,\s;/|]+/)
    .map(x => x.trim().toLowerCase())
    .filter(Boolean);
  if (cleanTokens.length) {
    /** @type {string[]} */
    const out = [];
    for (const tok of cleanTokens) {
      const h = computeErpTokenHash(tok, storeIdOpt);
      if (h && !out.includes(h)) out.push(h);
      if (out.length >= 12) break;
    }
    return out;
  }
  if (Array.isArray(existingHashes)) {
    /** @type {string[]} */
    const out = [];
    for (const h of existingHashes) {
      const s = String(h || "").trim();
      if (isValidErpHashToken(s) && !out.includes(s)) out.push(s);
      if (out.length >= 12) break;
    }
    return out;
  }
  return [];
}

/** @param {HniStaff} st @param {unknown} rawCandidate @param {unknown} [storeIdOpt] @returns {boolean} */
export function doesStaffMatchErpToken(st, rawCandidate, storeIdOpt) {
  if (!st || typeof st !== "object") return false;
  const tok = String(rawCandidate || "").trim().toLowerCase();
  if (!tok) return false;
  if (st.erpCode) {
    const codes = String(st.erpCode).split(/[,\s;/|]+/).map(x => x.trim().toLowerCase()).filter(Boolean);
    if (codes.includes(tok)) return true;
  }
  if (Array.isArray(st.erpHashes) && st.erpHashes.length) {
    const candHash = computeErpTokenHash(tok, storeIdOpt);
    if (candHash && st.erpHashes.includes(candHash)) return true;
  }
  return false;
}
