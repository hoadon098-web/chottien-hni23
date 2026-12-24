// @chunk reports
// Nhận tên / mã nhân viên trong báo cáo (bỏ chức danh, tên cửa hàng, so khớp không dấu) và gợi ý tên ngắn. Module thuần (tách từ report-text.js, V18.4).

import { getEffectiveStaffForDay } from "./day-staff.js";
import { containsWholeWord, containsWholeWordVN, stripAccentsVN } from "./report-text.js";

/** @param {unknown} lowerStr @returns {string[]} */
export function extractExplicitErpCodes(lowerStr) {
  const s = String(lowerStr || "");
  /** @type {string[]} */
  const out = [];
  const re = /(?<![a-z0-9])(?:nv[_.-]?)?(\d{5,8})(?![a-z0-9])/g;
  let m;
  while ((m = re.exec(s)) !== null) {
    out.push(m[1]);
  }
  return out;
}

export const NON_PERSONAL_PHRASE_RE = /(?:^| )(sieu thi|cua hang|chi nhanh|cong ty|khach hang|bao cao|doanh thu|doanh so|nhan vien|thu ngan|nguoi tao|giao dich|thanh toan|khong cung cap|nop tien|tien mat|chuyen khoan|tra gop|ban hang|ban may|dich vu|tai quay|phu kien|phi phuc vu|hoa mang|doi sim|mat hang|san pham|dien thoai|sim trang|khach le|vang lai|hoa don|chung tu|ghi chu|ho so|ma phieu|tong cong|tong so|tong tien|ho tro|kiem tra|thong tin|don hang|xu ly|cap nhat|chi tiet|huong dan|hoan tien|giao hang|nhan hang|kiem ke|doi soat|xac nhan|ghi nhan|thu viec|chinh thuc|thuc tap|thuc tap sinh|hoc viec|thoi vu|cong tac vien|ban thoi gian|toan thoi gian|tang cuong|kiem nhiem|nghi phep|nghi viec|da nghi)(?:$| )/;

export const NON_PERSONAL_TAG_TOKENS = new Set([
  "st", "ch", "cn", "tt", "hni", "hcm", "dad", "vtp", "xnk", "dlxnk",
  "ptst", "nvbh", "cskh", "gdv", "ctv", "ql", "nv", "bh", "pos", "shop",
  "store", "temp", "intern", "probation", "admin", "manager", "fulltime",
  "parttime", "online", "offline", "kh", "bccs", "bccs2", "erp"
]);

/** @param {unknown} wNoAcc @returns {boolean} */
export function isNonPersonalTagToken(wNoAcc) {
  const s = String(wNoAcc || "");
  return !!s && (/\d/.test(s) || NON_PERSONAL_TAG_TOKENS.has(s));
}

/** @param {unknown} sNo @returns {boolean} */
export function isCustomerTaintedSegNoAcc(sNo) {
  const t = String(sNo || "");
  return /^(?:khach(?:\s+(?:hang|le|vip))?|vang\s*lai|ten\s*kh|nguoi\s*mua)\b/.test(t) ||
    /(?:^| )(?:khach hang|khach le|vang lai)(?:$| )/.test(t);
}

export const VN_SYLLABLE_NO_ACC_RE = /^(?:b|ch|c|d|gh|gi(?=[aeiouy])|g|h|kh|k|l|m|ngh|ng|nh|n|ph|p|qu(?=[aeiouy])|r|s|th|tr|t|v|x)?[aeiouy]{1,3}(?:ng|nh|ch|[mnptc])?$/;

/** @param {unknown} tok @returns {boolean} */
export function isPlausibleVnSyllableNoAcc(tok) {
  const t = String(tok || "").trim();
  return t.length >= 1 && t.length <= 7 && VN_SYLLABLE_NO_ACC_RE.test(t);
}

export const HYPHEN_SPLIT_ROLE_SINGLE = new Set([
  "nv", "nvbh", "ctv", "gdv", "cskh", "ql", "user", "acc", "tk", "stt",
  "seller", "cashier", "sale", "staff", "lead", "shop", "store", "pos", "kh",
  "admin", "manager", "temp", "intern", "probation", "fulltime", "parttime"
]);

export const HYPHEN_SPLIT_ROLE_MULTI = new Set([
  "nhan vien", "thu ngan", "nguoi tao", "tai khoan", "ban hang", "tu van",
  "ky thuat", "thu quy", "ban may", "dich vu", "truong ca", "quan ly",
  "phu trach", "to truong", "giao dich", "cham soc", "khach hang",
  "cua hang", "sieu thi", "chi nhanh", "giao dich vien", "cua hang truong",
  "nguoi ban hang", "nhan vien ban", "nguoi ban", "tu van vien", "ky thuat vien",
  "ca sang", "ca chieu", "ca toi", "ca dem", "ca gay",
  "hanh chinh", "ca hanh chinh", "full time", "part time",
  "thu viec", "chinh thuc", "thuc tap", "thuc tap sinh", "hoc viec", "thoi vu",
  "cong tac vien", "ban thoi gian", "toan thoi gian", "tang cuong",
  "kiem nhiem", "nghi phep", "nghi viec", "da nghi"
]);

/** @param {unknown} lowerNfc @returns {string[]} */
export function splitNameSegments(lowerNfc) {
  const baseChunks = String(lowerNfc || "")
    .normalize("NFC")
    .split(/[\t|()\[\],:;\/]+|(?:\s+[-–—]\s+)|(?:(?<=\d)[-–—]\s*)|(?:\s*[-–—](?=\d))/)
    .map(s => s.trim())
    .filter(Boolean);
  /** @type {string[]} */
  const out = [];
  for (const chunk of baseChunks) {
    if (!/[-–—]/.test(chunk)) {
      out.push(chunk);
      continue;
    }
    const dashRe = /[-–—]+/g;
    let segStart = 0;
    let dm;
    while ((dm = dashRe.exec(chunk)) !== null) {
      const idx = dm.index;
      const before = chunk.slice(segStart, idx).trim();
      const after = chunk.slice(idx + dm[0].length).trim();
      const leftText = stripAccentsVN(before);
      const leftWords = leftText.split(/\s+/).filter(Boolean);
      const leftLast = leftWords[leftWords.length - 1] || "";
      const leftLast2 = leftWords.length >= 2 ? leftWords.slice(-2).join(" ") : "";
      const leftLast3 = leftWords.length >= 3 ? leftWords.slice(-3).join(" ") : "";

      const rightNoAcc = stripAccentsVN(after);
      const rightBeforeNextDash = rightNoAcc.split(/[-–—]/)[0].trim();
      const rightWords = rightBeforeNextDash.split(/\s+/).filter(Boolean);
      const rightFirst = rightWords[0] || "";
      const rightFirst2 = rightWords.length >= 2 ? rightWords.slice(0, 2).join(" ") : "";
      const rightFirst3 = rightWords.length >= 3 ? rightWords.slice(0, 3).join(" ") : "";

      const shouldSplit =
        !leftLast || !rightFirst ||
        !isPlausibleVnSyllableNoAcc(leftLast) ||
        !isPlausibleVnSyllableNoAcc(rightFirst) ||
        HYPHEN_SPLIT_ROLE_SINGLE.has(leftLast) ||
        HYPHEN_SPLIT_ROLE_SINGLE.has(rightFirst) ||
        HYPHEN_SPLIT_ROLE_MULTI.has(leftLast2) ||
        HYPHEN_SPLIT_ROLE_MULTI.has(leftLast3) ||
        HYPHEN_SPLIT_ROLE_MULTI.has(rightFirst2) ||
        HYPHEN_SPLIT_ROLE_MULTI.has(rightFirst3) ||
        /^(?:ca|quay|to|nhom)\s*\d+\b/.test(rightBeforeNextDash) ||
        /(?:^|\s)(?:ca|quay|to|nhom)\s*\d+$/.test(leftText);

      if (shouldSplit) {
        if (before) out.push(before);
        segStart = idx + dm[0].length;
      }
    }
    const tail = chunk.slice(segStart).trim();
    if (tail) out.push(tail);
  }
  return out;
}

export const ROLE1_STRIP_WORDS = new Set([
  "nv", "nvbh", "user", "acc", "tk", "stt", "seller", "cashier",
  "ctv", "gdv", "cskh", "ql", "sale", "staff", "lead",
  "intern", "probation", "admin", "manager", "fulltime", "parttime"
]);

export const ROLE2_LEAD_PHRASES = new Set([
  "nhan vien", "thu ngan", "nguoi tao", "tai khoan", "ban hang",
  "tu van", "ky thuat", "thu quy", "ban may", "dich vu",
  "truong ca", "quan ly", "phu trach", "to truong", "giao dich",
  "cham soc", "nguoi ban",
  "ca sang", "ca chieu", "ca toi", "ca dem", "ca gay",
  "hanh chinh", "full time", "part time",
  "thu viec", "chinh thuc", "thuc tap", "hoc viec", "thoi vu",
  "tang cuong", "kiem nhiem", "nghi phep", "nghi viec", "da nghi"
]);

export const ROLE2_TRAIL_PHRASES = new Set([
  "nhan vien", "thu ngan", "nguoi tao", "tai khoan", "ban hang",
  "tu van", "ky thuat", "thu quy", "ban may", "dich vu",
  "truong ca", "quan ly", "phu trach", "to truong", "giao dich",
  "cham soc", "nguoi ban",
  "ca sang", "ca chieu", "ca toi", "ca dem", "ca gay",
  "hanh chinh", "full time", "part time",
  "thu viec", "chinh thuc", "thuc tap", "hoc viec", "thoi vu",
  "tang cuong", "kiem nhiem", "nghi phep", "nghi viec", "da nghi"
]);

export const ROLE3_STRIP_PHRASES = new Set([
  "giao dich vien", "cua hang truong", "nguoi ban hang",
  "tu van vien", "ky thuat vien", "ca hanh chinh",
  "thuc tap sinh", "cong tac vien", "ban thoi gian", "toan thoi gian"
]);

/** @param {unknown} rawSeg @returns {string[]} */
export function cleanPersonalNameSegWords(rawSeg) {
  const normSeg = String(rawSeg || "")
    .normalize("NFC")
    .replace(/(?<=\p{L})[-–—]+(?=\p{L})/gu, " ")
    .trim();
  const words = normSeg
    .split(/\s+/)
    .map(w => w.replace(/[.,;!?]+$/g, ""))
    .filter(Boolean);
  while (words.length) {
    const w0 = words[0];
    const w0No = stripAccentsVN(w0);
    const w0Role = w0No.replace(/\.+$/, "");
    if (/^\d+(?:[.,]\d+)?["'.]?$/.test(w0) || /^nv[_.-]?\d+$/i.test(w0No)) {
      words.shift();
      continue;
    }
    if (ROLE1_STRIP_WORDS.has(w0Role)) {
      words.shift();
      continue;
    }
    if (words.length >= 3) {
      const w012 = `${w0Role} ${stripAccentsVN(words[1]).replace(/\.+$/, "")} ${stripAccentsVN(words[2]).replace(/\.+$/, "")}`;
      if (ROLE3_STRIP_PHRASES.has(w012)) {
        words.splice(0, 3);
        continue;
      }
    }
    if (words.length >= 2) {
      const w1Role = stripAccentsVN(words[1]).replace(/\.+$/, "");
      const w01 = `${w0Role} ${w1Role}`;
      if (ROLE2_LEAD_PHRASES.has(w01)) {
        words.splice(0, 2);
        continue;
      }
      if (/^(?:ca|quay|to|nhom|st|ch|cn|kho|phong)$/.test(w0Role) && /^\d+$/.test(w1Role)) {
        words.splice(0, 2);
        continue;
      }
    }
    break;
  }
  while (words.length) {
    const wn = words[words.length - 1];
    const wnNo = stripAccentsVN(wn);
    const wnRole = wnNo.replace(/\.+$/, "");
    if (/^\d+(?:[.,]\d+)?["'.]?$/.test(wn) || /^nv[_.-]?\d+$/i.test(wnNo)) {
      words.pop();
      continue;
    }
    if (ROLE1_STRIP_WORDS.has(wnRole)) {
      words.pop();
      continue;
    }
    if (words.length >= 3) {
      const p2 = stripAccentsVN(words[words.length - 3]).replace(/\.+$/, "");
      const p1 = stripAccentsVN(words[words.length - 2]).replace(/\.+$/, "");
      if (ROLE3_STRIP_PHRASES.has(`${p2} ${p1} ${wnRole}`)) {
        words.splice(-3, 3);
        continue;
      }
    }
    if (words.length >= 2) {
      const prevRole = stripAccentsVN(words[words.length - 2]).replace(/\.+$/, "");
      const prevCur = `${prevRole} ${wnRole}`;
      if (ROLE2_TRAIL_PHRASES.has(prevCur)) {
        words.splice(-2, 2);
        continue;
      }
      if (/^(?:ca|quay|to|nhom|st|ch|cn|kho|phong)$/.test(prevRole) && /^\d+$/.test(wnRole)) {
        words.splice(-2, 2);
        continue;
      }
    }
    break;
  }
  return words;
}

/** @typedef {{ low: string, noAcc: string, words: string[] }} MultiWordPersonalName */

/** @param {unknown} lowerNfc @returns {MultiWordPersonalName[]} */
export function extractMultiWordPersonalNames(lowerNfc) {
  const fields = String(lowerNfc || "").normalize("NFC").split(/[\t|\r\n]+/).map(s => s.trim()).filter(Boolean);
  /** @type {MultiWordPersonalName[]} */
  const out = [];
  for (const field of fields) {
    const fieldNoAcc = stripAccentsVN(field.replace(/(?<=\p{L})[-–—]+(?=\p{L})/gu, " ").replace(/\s+/g, " ").trim());
    if (!fieldNoAcc || isCustomerTaintedSegNoAcc(fieldNoAcc)) continue;
    const segs = splitNameSegments(field);
    for (const rawSeg of segs) {
      const rawSegNoAcc = stripAccentsVN(String(rawSeg || "").replace(/(?<=\p{L})[-–—]+(?=\p{L})/gu, " ").replace(/\s+/g, " ").trim());
      if (!rawSegNoAcc || isCustomerTaintedSegNoAcc(rawSegNoAcc)) continue;
      const words = cleanPersonalNameSegWords(rawSeg);
      if (words.length < 2 || words.length > 8) continue;
      if (!words.every(w => /^\p{L}{1,10}$/u.test(w))) continue;
      const low = words.join(" ");
      const noAcc = stripAccentsVN(low);
      if (!noAcc || NON_PERSONAL_PHRASE_RE.test(noAcc)) continue;
      const w0Low = words[0];
      const w0NoAcc = stripAccentsVN(w0Low);
      if (w0NoAcc === "khach" || isNonPersonalTagToken(w0NoAcc) || w0Low === "chị" || w0Low === "cô" || w0Low === "chú" || w0Low === "bác" || w0Low === "ông" || w0Low === "bà") continue;
      out.push({ low, noAcc, words });
    }
  }
  return out;
}

/** @param {unknown} lowerNfc @param {unknown} needleNoAcc @returns {boolean} */
export function matchedSegHasAccents(lowerNfc, needleNoAcc) {
  if (!lowerNfc || !needleNoAcc) return false;
  const segs = splitNameSegments(lowerNfc);
  let matchedAny = false;
  for (const rawSeg of segs) {
    const cleanWords = cleanPersonalNameSegWords(rawSeg);
    const cleanedLow = cleanWords.join(" ");
    const segLow = cleanedLow || String(rawSeg || "").normalize("NFC").trim();
    const segNoAcc = stripAccentsVN(segLow);
    if (!segNoAcc || !containsWholeWord(segNoAcc, needleNoAcc)) continue;
    matchedAny = true;
    if (segLow !== segNoAcc) return true;
  }
  if (matchedAny) return false;
  return lowerNfc !== stripAccentsVN(lowerNfc);
}

/** @param {unknown} lowerNfc @param {unknown} tok @returns {boolean} */
export function matchesPureLetterUsernameToken(lowerNfc, tok) {
  const t = String(tok || "");
  if (!t || !containsWholeWordVN(lowerNfc, t)) return false;
  const segs = splitNameSegments(lowerNfc);
  for (const rawSeg of segs) {
    const words = cleanPersonalNameSegWords(rawSeg);
    if (words.length === 1 && words[0] === t) return true;
  }
  return false;
}

/**
 * @param {any} e
 * @param {string[]} explicitErpCodes
 * @param {MultiWordPersonalName[]} multiWordNames
 * @returns {boolean}
 */
export function doesSlotContradictInput(e, explicitErpCodes, multiWordNames) {
  if (e.hasErpConfig && explicitErpCodes.length > 0) return true;
  if (e.multiWordFullNames.length > 0 && multiWordNames.length > 0) {
    for (const cand of multiWordNames) {
      const candAcc = cand.low !== cand.noAcc;
      const ok = e.multiWordFullNames.some((/** @type {MultiWordPersonalName} */ fn) => {
        const noAccMatch = fn.noAcc === cand.noAcc || fn.noAcc.endsWith(" " + cand.noAcc);
        if (!noAccMatch) return false;
        if (candAcc && fn.low !== fn.noAcc) {
          return fn.low === cand.low || fn.low.endsWith(" " + cand.low);
        }
        return true;
      });
      if (!ok) return true;
    }
  }
  return false;
}

/** @param {number[]} a @param {number[]} b @returns {number} */
export function compareRankTuples(a, b) {
  const len = Math.max(a.length, b.length);
  for (let i = 0; i < len; i++) {
    const va = a[i] || 0;
    const vb = b[i] || 0;
    if (va !== vb) return va > vb ? 1 : -1;
  }
  return 0;
}

/** @param {{ i: number, rank: number[] }[]} hits @returns {number} */
export function pickBestRankedIndex(hits) {
  if (!hits || !hits.length) return -1;
  if (hits.length === 1) return hits[0].i;
  const sorted = [...hits].sort((a, b) => compareRankTuples(b.rank, a.rank));
  if (compareRankTuples(sorted[0].rank, sorted[1].rank) === 0) return -1;
  return sorted[0].i;
}

/** @param {unknown} fullName @param {string} fallbackCode @param {HniMonth} m @param {number | string} dayNum @returns {string} */
export function suggestShortStaffName(fullName, fallbackCode, m, dayNum) {
  const clean = String(fullName || "").trim().replace(/\s+/g, " ");
  if (!clean) return fallbackCode || "";
  const parts = clean.split(" ").filter(Boolean);
  if (parts.length <= 1) return clean;
  const given = parts[parts.length - 1];
  const givenNoAcc = stripAccentsVN(given);
  const existingNames = new Set();
  if (m && Array.isArray(m.staff)) {
    for (let i = 0; i < 9; i++) {
      const eff = dayNum ? getEffectiveStaffForDay(m, dayNum, i) : m.staff[i];
      if (eff && eff.name) existingNames.add(stripAccentsVN(eff.name));
    }
  }
  if (existingNames.has(givenNoAcc) && parts.length >= 2) {
    return parts.slice(-2).join(" ");
  }
  return given;
}
