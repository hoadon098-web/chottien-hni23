// V24.4: ô tiền đang gõ dở: nhận biết có thay đổi chưa ghi và ghi nhận trước khi chạy thao tác khác.
import { swallow } from "./diag.js";
import { clampMoneyInt } from "../pure/data-sanitize.js";

/** @param {string} raw */
export function hasCalcOperator(raw) {
  let s = String(raw ?? "");
  try { s = s.normalize("NFKC"); } catch (e) { swallow(e, "05-money-calc-input:72"); }
  s = s.trim();
  if (!s) return false;
  // Số âm đơn thuần (VD: -50000 hoặc -50.000) là số thường, không phải phép tính
  if (/^[-−–—]\s*\d[\d.,\s]*$/.test(s)) return false;
  return /^[=+*×/÷:]/.test(s)
    || /[+\-−–—*×/÷:()]/.test(s.slice(1))
    || /(?:\d(?:[.,]\d+)?)\s*(?:k|tr|trieu|triệu)\b/i.test(s)
    || /\d+tr\d{1,3}\b/i.test(s);
}

// làm sạch số tiền dán / gõ từ nơi khác trước khi tính
/** @param {string} str @param {string} suffixPad */
export function stripCurrencyTokens(str, suffixPad) {
  let s = String(str ?? "");
  if (/^\s*(?:vnđ|vnd|đồng|dong|đ|₫)\s*$/i.test(s)) return "";
  const pad = suffixPad || "";
  // Hậu tố đứng sau số, đơn vị (k/tr/trieu/triệu) hoặc ngoặc đóng; không đứng trước chữ/gạch dưới/chữ số (chặn 1đ50, địa50)
  s = s.replace(/((?:\d|\d\s*(?:k|tr|trieu|triệu)|\)))\s*(?:vnđ|vnd|đồng|dong|đ|₫)(?![a-zA-ZÀ-ỹ_\d])/gi, "$1" + pad);
  // Tiền tố đứng trước số hoặc dấu âm gắn liền số; không đứng sau chữ/gạch dưới/chữ số (chặn vnd + 50000, 1đ50, abcđ50)
  s = s.replace(/(?<![a-zA-ZÀ-ỹ_])(?<!\d)(?:vnđ|vnd|đồng|dong|đ|₫)(?=\s*[-−–—]?\d)/gi, "");
  return s;
}

/** @param {HTMLElement} el @param {number} [fallbackVal] */
export function getCalcInputBaseValue(el, fallbackVal) {
  if (typeof fallbackVal === "number" && Number.isFinite(fallbackVal)) {
    return Math.round(fallbackVal);
  }
  if (el && el.dataset) {
    if (el.dataset.raw !== undefined && el.dataset.raw !== "") {
      const n = Number(el.dataset.raw);
      if (Number.isFinite(n)) return Math.round(n);
    }
    if (el.dataset.prevVal !== undefined && el.dataset.prevVal !== "") {
      return parseCalcDisplayToRaw(el.dataset.prevVal);
    }
  }
  return 0;
}

/** @param {HTMLElement} el */
export function isCalcInputDirty(el) {
  if (!el) return false;
  if (el.id === "inpYear" || el.id === "calInpYear" || el.id === "selMonth" || el.id === "calSelMonth" || el.tagName === "SELECT") {
    return false;
  }
  if (el.dataset && el.dataset.calc === "1") {
    const trimmed = String(el.value || "").trim();
    if (hasCalcOperator(trimmed)) return true;
    const baseNum = getCalcInputBaseValue(el);
    const curNum = trimmed === "" ? 0 : parseCalcDisplayToRaw(trimmed);
    return curNum !== baseNum;
  }
  if (el.dataset && el.dataset.qty === "1") {
    const curInt = Math.max(0, parseInt(String(el.value || "").replace(/[^\d]/g, ""), 10) || 0);
    const prevInt = Math.max(0, parseInt(String(el.dataset.prevVal ?? "0").replace(/[^\d]/g, ""), 10) || 0);
    return curInt !== prevInt;
  }
  if (el.tagName === "TEXTAREA") {
    return el.dataset.prevVal === undefined || el.value !== el.dataset.prevVal;
  }
  const norm = el.value.trim() === "" ? "0" : el.value.trim();
  return el.dataset.prevVal === undefined || norm !== String(el.dataset.prevVal).trim();
}

export function hideCalcPreviewTip() {
  const tip = document.getElementById("calcPreviewTip");
  if (tip) tip.style.display = "none";
}

/** @param {string} str */
export function parseCalcDisplayToRaw(str) {
  let s = String(str ?? "");
  try { s = s.normalize("NFKC"); } catch (e) { swallow(e, "05-money-calc-input:436"); }
  s = s.trim();
  if (!s) return 0;
  let cleaned = stripCurrencyTokens(s.replace(/[−–—]/g, "-"), "")
    .replace(/\s+/g, "");
  let prev = "";
  while (prev !== cleaned) {
    prev = cleaned;
    cleaned = cleaned.replace(/(?<=\d)[.,](?=\d{3}(?!\d))/g, "");
  }
  const n = Number(cleaned.replace(",", "."));
  return clampMoneyInt(n);
}

/** @param {HTMLElement | null} el */
export function isNumericOrCalcInput(el) {
  return !!(el && el.tagName === "INPUT" && (el.type === "number" || el.dataset.calc === "1" || el.dataset.qty === "1"));
}

export function flushActiveInputBeforeAction() {
  const active = /** @type {HTMLElement} */ (document.activeElement);
  if (active && (active.tagName === "INPUT" || active.tagName === "SELECT" || active.tagName === "TEXTAREA")) {
    if (active.tagName === "TEXTAREA" || (active.tagName === "INPUT" && active.type === "text" && active.dataset.calc !== "1" && active.dataset.qty !== "1")) {
      if (active.dataset.prevVal === undefined || active.value !== active.dataset.prevVal) {
        active.dataset.prevVal = active.value;
        active.dispatchEvent(new Event("change", { bubbles: true }));
      }
      return;
    }
    if (isCalcInputDirty(active)) {
      active.dispatchEvent(new Event("change", { bubbles: true }));
    }
  }
}

export function isUserCurrentlyTyping() {
  const el = document.activeElement;
  if (!el) return false;
  if (el.tagName === "TEXTAREA") return true;
  if (el.tagName === "INPUT" && !["button", "checkbox", "radio", "submit"].includes(el.type)) return true;
  return false;
}
