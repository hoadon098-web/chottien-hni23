// Ô nhập tiền: xem trước mệnh giá, tính nhanh biểu thức (+ - × ÷) an toàn trong ô tiền.
import { swallow } from "../core/diag.js";
import { setHtml } from "../core/safe-html.js";
import { escXml, showQuickToast } from "../core/ui-toast.js";
import { clampMoneyInt } from "../pure/data-sanitize.js";
import { fmt, fmtSigned, getDiffClass, numberToVietnameseWords } from "../pure/format-vn.js";

/** @param {HTMLInputElement} inp */
export function previewDenomRow(inp) {
  if (!inp) return;
  let cleaned = String(inp.value || "").replace(/[^\d]/g, "").replace(/^0+(?=\d)/, "");
  if (cleaned.length > 5) {
    cleaned = cleaned.slice(0, 5);
    showQuickToast("⚠️ Số tờ tối đa 99.999 tờ/mệnh giá — tránh gõ nhầm số tiền hoặc SĐT vào ô số tờ!");
  }
  if (inp.value !== cleaned) inp.value = cleaned;
  const den = Number(inp.dataset.denom) || 0;
  const cnt = Math.min(99999, Math.max(0, parseInt(cleaned, 10) || 0));
  const tr = inp.closest("tr");
  if (!tr) return;
  const subCell = tr.querySelector(".denom-sub-cell");
  if (subCell) {
    if (inp.dataset.enFmt === "1") {
      subCell.textContent = cnt > 0 ? (den * cnt).toLocaleString("en-US") : "";
    } else {
      subCell.textContent = fmt(den * cnt);
    }
  }
  // giấy nộp tiền MB — cập nhật ngay "Bằng số / Bằng chữ / Tổng" theo đúng các mệnh giá đang gõ
  const slipSheet = tr.closest(".mb-form1111-sheet");
  if (slipSheet) {
    let liveSum = 0, liveQty = 0;
    slipSheet.querySelectorAll("input[data-denom]").forEach((el) => {
      const q = Math.min(99999, Math.max(0, parseInt(String(el.value || "").replace(/[^\d]/g, ""), 10) || 0));
      liveQty += q; liveSum += q * (Number(el.dataset.denom) || 0);
    });
    /** @param {string} sel @param {string} t */
    const setT = (sel, t) => { const e = slipSheet.querySelector(sel); if (e) e.textContent = t; };
    setT(".f11-live-sum", liveSum.toLocaleString("en-US") + " VND");
    setT(".f11-live-words", numberToVietnameseWords(liveSum, true));
    setT(".f11-live-qty", String(liveQty));
    setT(".f11-live-total", liveSum.toLocaleString("en-US"));
  }
  const staffCard = tr.closest(".staff-denom-card");
  if (staffCard) {
    tr.classList.toggle("denom-has-val", cnt > 0);
    let liveTotal = 0;
    staffCard.querySelectorAll('input[data-denom]').forEach((el) => {
      liveTotal += (Number(el.dataset.denom) || 0) * Math.min(99999, Math.max(0, parseInt(String(el.value || "").replace(/[^\d]/g, ""), 10) || 0));
    });
    const chot = Number(staffCard.dataset.chot) || 0;
    const liveDiff = liveTotal - chot;
    const diffCls = getDiffClass(liveDiff);
    const totPill = staffCard.querySelector(".staff-total-pill");
    if (totPill) {
      totPill.textContent = fmt(liveTotal) + " đ";
      totPill.className = "staff-total-pill " + diffCls;
    }
    const diffTag = staffCard.querySelector(".staff-diff-tag");
    if (diffTag) {
      diffTag.textContent = liveDiff === 0
        ? "✓ Khớp 0đ"
        : (liveDiff > 0 ? ("✓ Thừa: " + fmtSigned(liveDiff) + "đ") : ("⚠ Thiếu: " + fmtSigned(liveDiff) + "đ"));
      diffTag.className = "staff-diff-tag " + diffCls;
    }
  }
}

// ==================== TÍNH NHANH TRONG Ô TIỀN CHUẨN XÁC TUYỆT ĐỐI ====================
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

/** @param {string} raw @param {number} prevVal */
export function normalizeCalcExpr(raw, prevVal) {
  let s = String(raw ?? "");
  try { s = s.normalize("NFKC"); } catch (e) { swallow(e, "05-money-calc-input:125"); }
  s = s.trim();
  if (!s) return { expr: "0", isRelative: false, forceAbsolute: false, isFormula: false, invalidReason: "" };

  let forceAbsolute = false;
  if (s.startsWith("=")) {
    forceAbsolute = true;
    s = s.slice(1).trim();
  }
  // Chuẩn hóa ký tự toán học, trừ Unicode (– — −), đơn vị tiền tệ (đ / vnđ / vnd) và khoảng trắng
  s = stripCurrencyTokens(s.replace(/[−–—]/g, "-"), "")
    .replace(/[×xX]/g, "*")
    .replace(/[÷:]/g, "/")
    .replace(/\s+/g, "");

  if (!s) return { expr: "0", isRelative: false, forceAbsolute, isFormula: forceAbsolute, invalidReason: "" };

  // Tách dấu ngăn cách hàng nghìn chuẩn Việt (VD: 75.000, 1.500.000, 35,000) — lặp để bắt cả 1.000.000.000
  let prevLoop = "";
  while (prevLoop !== s) {
    prevLoop = s;
    s = s.replace(/(?<=\d)[.,](?=\d{3}(?!\d))/g, "");
  }

  // Nếu còn dấu phẩy thập phân -> đổi sang chấm (làm trước khi validate và bung k/tr)
  s = s.replace(/,/g, ".");

  // Chống gõ nhầm dấu chấm hàng nghìn sai số lượng chữ số 0 (VD: 75.0000 hoặc 35.00 -> tránh biến thành 75đ / 35đ!)
  if (/\d+\.(?:0{2,}|\d{4,})(?![\da-zA-ZÀ-ỹ])/.test(s)) {
    return {
      expr: "",
      isRelative: false,
      forceAbsolute,
      isFormula: true,
      rawTail: s,
      baseNum: Math.round(Number(prevVal) || 0),
      invalidReason: "Sai định dạng dấu chấm hàng nghìn (VD: gõ 75000 hoặc 75.000, không gõ 75.0000)"
    };
  }

  // Hỗ trợ dạng "2tr5" (= 2.500.000), "1tr25" (= 1.250.000), "1tr500" (= 1.500.000)
  s = s.replace(/(?<![\d.])(\d+)tr(\d{1,3})(?![a-zA-ZÀ-ỹ\d])/gi, (_, w, f) => String(Math.round(Number(`${w}.${f}`) * 1000000)));
  // Hỗ trợ "1.5tr", "1,5tr", "2trieu", "2triệu"
  s = s.replace(/(\d+(?:\.\d+)?)(?:triệu|trieu|tr)(?![a-zA-ZÀ-ỹ\d])/gi, (_, n) => String(Math.round(Number(n) * 1000000)));

  // Hỗ trợ viết tắt "k" / "K" = nghìn đồng (VD: 35k, 35.5k, 35,5k)
  s = s.replace(/(\d+(?:\.\d+)?)[kK](?![a-zA-ZÀ-ỹ\d])/g, (_, n) => String(Math.round(Number(n) * 1000)));

  // Gộp dấu ++ trùng nhau (VD: lỡ gõ +35000++75000 -> +35000+75000) và bỏ dấu + thừa ở đầu chuỗi
  s = s.replace(/\+{2,}/g, "+").replace(/^\++/, "");
  if (!s) return { expr: "0", isRelative: false, forceAbsolute, isFormula: forceAbsolute, rawTail: "", baseNum: Math.round(Number(prevVal) || 0), invalidReason: "" };

  // Chặn toán tử treo ở cuối (VD: 75000+35000+) hoặc dấu nhân/chia mở đầu không hợp lệ (*35000)
  if (/^[*/]/.test(s)) {
    return {
      expr: "",
      isRelative: false,
      forceAbsolute,
      isFormula: true,
      rawTail: s,
      baseNum: Math.round(Number(prevVal) || 0),
      invalidReason: "Thiếu số đứng trước dấu nhân/chia"
    };
  }
  if (/[+\-*/(]$/.test(s)) {
    return {
      expr: "",
      isRelative: false,
      forceAbsolute,
      isFormula: true,
      rawTail: s,
      baseNum: Math.round(Number(prevVal) || 0),
      invalidReason: "Phép tính chưa hoàn chỉnh (còn dấu toán tử ở cuối)"
    };
  }

  // V3.9 WYSIWYG: KHÔNG BAO GIỜ tự cộng ngầm số cũ (prevVal) khi người dùng đã xóa số cũ khỏi ô!
  // Muốn cộng/trừ tiếp vào số cũ, chỉ cần bấm thẳng + - * / khi ô đang bôi đen -> số cũ sẽ hiện rõ trong ô (VD: 645280+).
  const baseNum = Number.isFinite(Number(prevVal)) ? Math.round(Number(prevVal)) : 0;
  const expr = s;
  const isFormula = forceAbsolute || /[+\-*/()]/.test(s.slice(1)) || /(?:k|tr|trieu|triệu)/i.test(String(raw));
  return { expr, isRelative: false, forceAbsolute, isFormula, rawTail: s, baseNum, invalidReason: "" };
}

/** @param {string} expr */
export function tokenizeArithmetic(expr) {
  const tokens = [];
  let i = 0;
  while (i < expr.length) {
    const ch = expr[i];
    if (/\s/.test(ch)) { i++; continue; }
    if (/[0-9.]/.test(ch)) {
      let numStr = "";
      let dotCount = 0;
      while (i < expr.length && /[0-9.]/.test(expr[i])) {
        if (expr[i] === ".") dotCount++;
        if (dotCount > 1) return null;
        numStr += expr[i++];
      }
      if (numStr === ".") return null;
      const numVal = Number(numStr);
      if (!Number.isFinite(numVal)) return null;
      tokens.push({ type: "num", val: numVal, raw: numStr });
      continue;
    }
    if ("+-*/()".includes(ch)) {
      tokens.push({ type: "op", val: ch });
      i++;
      continue;
    }
    return null;
  }
  return tokens;
}

/** @param {string} expr */
export function evalSafeArithmetic(expr) {
  // Tokenizer & Recursive Descent Parser (không dùng eval, 100% an toàn & chính xác thứ tự nhân/chia trước cộng/trừ)
  if (typeof expr !== "string" || expr.length > 500) return NaN;
  const tokens = tokenizeArithmetic(expr) || [];
  if (!tokens.length) return NaN;

  let pos = 0;
  function peek() { return tokens[pos]; }
  function consume() { return tokens[pos++]; }

  /** @param {number} depth @returns {number} */
  function parseExpr(depth) {
    let left = parseTerm(depth);
    while (peek() && peek().type === "op" && (peek().val === "+" || peek().val === "-")) {
      const op = consume().val;
      const right = parseTerm(depth);
      left = (op === "+") ? (left + right) : (left - right);
    }
    return left;
  }
  /** @param {number} depth @returns {number} */
  function parseTerm(depth) {
    let left = parseFactor(depth);
    while (peek() && peek().type === "op" && (peek().val === "*" || peek().val === "/")) {
      const op = consume().val;
      const right = parseFactor(depth);
      if (op === "/") {
        if (right === 0) return NaN;
        left = left / right;
      } else {
        left = left * right;
      }
    }
    return left;
  }
  /** @param {number} depth @returns {number} */
  function parseFactor(depth) {
    const d = depth || 0;
    if (d > 64) return NaN;
    const t = peek();
    if (!t) return NaN;
    if (t.type === "op" && (t.val === "+" || t.val === "-")) {
      consume();
      const v = parseFactor(d + 1);
      return t.val === "-" ? -v : v;
    }
    if (t.type === "op" && t.val === "(") {
      consume();
      const v = parseExpr(d + 1);
      if (!peek() || peek().type !== "op" || peek().val !== ")") return NaN;
      consume();
      return v;
    }
    if (t.type === "num") {
      consume();
      return Number(t.val);
    }
    return NaN;
  }

  const out = parseExpr(0);
  if (pos !== tokens.length || !Number.isFinite(out)) return NaN;
  const r = Math.round(out);
  return r === 0 ? 0 : r;
}

/** @param {string} expr */
export function formatReadableCalcExpr(expr) {
  // Chuyển biểu thức thực tế (VD: 75000+35000+35000 hoặc 75000+(35*1000)+(35*1000)) thành chuỗi dễ đọc 100% chuẩn xác
  let simplified = String(expr || "")
    .replace(/\((\d+(?:\.\d+)?)\*1000000\)/g, (_, n) => String(Math.round(Number(n) * 1000000)))
    .replace(/\((\d+(?:\.\d+)?)\*1000\)/g, (_, n) => String(Math.round(Number(n) * 1000)));
  const tokens = tokenizeArithmetic(simplified);
  if (!tokens || !tokens.length) return String(expr || "");
  const parts = [];
  for (let i = 0; i < tokens.length; i++) {
    const t = tokens[i];
    if (t.type === "num") {
      parts.push(Number.isInteger(t.val) ? fmt(t.val) : String(t.val));
    } else if (t.val === "(" || t.val === ")") {
      parts.push(t.val);
    } else {
      const prev = tokens[i - 1];
      const isUnary = (!prev || (prev.type === "op" && prev.val !== ")"));
      const pretty = t.val === "*" ? "×" : (t.val === "/" ? "÷" : t.val);
      if (isUnary) parts.push(pretty);
      else parts.push(` ${pretty} `);
    }
  }
  return parts.join("").replace(/\(\s+/g, "(").replace(/\s+\)/g, ")").replace(/\s{2,}/g, " ").trim();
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
/** @param {string} raw */
export function cleanMoneyInputText(raw) {
  let t = String(raw ?? "");
  try { t = t.normalize("NFKC"); } catch (e) { swallow(e, "05-money-calc-input:340"); }          // chữ số toàn chiều rộng (１２３) từ bàn phím điện thoại
  t = t.replace(/[\u00a0\u2007\u202f]/g, " ");          // khoảng trắng đặc biệt khi copy từ Excel / web
  t = stripCurrencyTokens(t, " ");                      // bỏ đơn vị tiền: 250.000đ, 50kđ, 1tr5đ, 500.000 VNĐ, đ50.000, ₫500.000
  t = t.trim();
  // 5.000.000,00 hoặc 5,000,000.00 (số lẻ ,00 của Excel / ngân hàng) -> 5.000.000
  const m = t.match(/^([+-]?\d{1,3}(?:([.,])\d{3})+)([.,])0{1,2}$/);
  if (m && m[2] !== m[3]) t = m[1];
  return t;
}
/** @param {string} raw @param {number} prevVal */
export function evalMoneyExpression(raw, prevVal) {
  if (/[\t\r\n]/.test(String(raw ?? "").trim())) {
    const bn = Number.isFinite(Number(prevVal)) ? Math.round(Number(prevVal)) : 0;
    return { ok: false, value: bn, isFormula: true, exprLabel: String(raw).trim().slice(0, 40), invalidReason: "Đang dán nhiều ô cùng lúc — mỗi ô chỉ dán 1 số" };
  }
  const trimmed = cleanMoneyInputText(raw);
  if (!trimmed && String(raw ?? "").trim()) {
    const bn = Number.isFinite(Number(prevVal)) ? Math.round(Number(prevVal)) : 0;
    return { ok: false, value: bn, isFormula: true, exprLabel: String(raw).trim(), invalidReason: "Chưa có số tiền" };
  }
  const baseNum = Number.isFinite(Number(prevVal)) ? Math.round(Number(prevVal)) : 0;
  if (!trimmed) {
    return { ok: true, value: 0, isFormula: false, exprLabel: "0", invalidReason: "" };
  }
  const norm = normalizeCalcExpr(trimmed, baseNum);
  if (norm.invalidReason) {
    return { ok: false, value: baseNum, isFormula: true, exprLabel: trimmed, invalidReason: norm.invalidReason };
  }
  if (/\/0+(?:\.0+)?(?![\d.])/.test(norm.expr)) {
    return { ok: false, value: baseNum, isFormula: true, exprLabel: trimmed, invalidReason: "Không thể chia cho 0" };
  }
  const val = evalSafeArithmetic(norm.expr);
  if (!Number.isFinite(val)) {
    return { ok: false, value: baseNum, isFormula: true, exprLabel: trimmed, invalidReason: "Phép tính chưa hợp lệ" };
  }
  if (Math.abs(val) > 99000000000) {
    return { ok: false, value: baseNum, isFormula: true, exprLabel: trimmed, invalidReason: "Số tiền vượt quá giới hạn an toàn (99 tỷ) — kiểm tra xem có gõ nhầm SĐT/mã đơn không" };
  }
  const exprLabel = norm.isFormula ? formatReadableCalcExpr(norm.expr) : fmt(val);
  return { ok: true, value: val, isFormula: norm.isFormula, exprLabel, invalidReason: "" };
}

export function hideCalcPreviewTip() {
  const tip = document.getElementById("calcPreviewTip");
  if (tip) tip.style.display = "none";
}

/** @param {HTMLElement} el */
export function updateCalcPreviewTip(el) {
  const tip = document.getElementById("calcPreviewTip");
  if (!tip || !el || el.dataset.calc !== "1") return;
  const raw = el.value.trim();
  const prev = getCalcInputBaseValue(el);
  const showFormula = hasCalcOperator(raw);
  el.classList.toggle("is-formula-editing", showFormula);
  if (!showFormula) {
    tip.style.display = "none";
    return;
  }
  const res = evalMoneyExpression(raw, prev);
  if (res.ok) {
    tip.classList.remove("is-err");
    setHtml(tip, `🔢 ${escXml(res.exprLabel)} = <strong>${fmt(res.value)} đ</strong><span class="calc-hint-enter">⏎ Enter</span>`);
  } else {
    tip.classList.add("is-err");
    setHtml(tip, `🔢 ${escXml(res.invalidReason || "Đang nhập phép tính...")}`);
  }
  const rect = el.getBoundingClientRect();
  const vw = Math.max(200, window.innerWidth || document.documentElement.clientWidth || 375);
  const vh = Math.max(200, window.innerHeight || document.documentElement.clientHeight || 600);
  tip.style.left = "8px";
  tip.style.top = "0px";
  tip.style.right = "auto";
  tip.style.maxWidth = Math.max(120, vw - 16) + "px";
  tip.style.display = "block";
  const tipW = Math.ceil((tip.getBoundingClientRect && tip.getBoundingClientRect().width) || tip.offsetWidth || 220);
  let left = Math.max(8, Math.round(rect.left));
  if (left + tipW > vw - 8) left = Math.max(8, Math.floor(vw - tipW - 8));
  tip.style.left = left + "px";
  tip.style.maxWidth = Math.max(120, vw - left - 8) + "px";
  if (tip.getBoundingClientRect) {
    const rAfter = tip.getBoundingClientRect();
    if (rAfter.width > 0 && rAfter.right > vw - 8) {
      left = Math.max(8, Math.floor(vw - Math.ceil(rAfter.width) - 8));
      tip.style.left = left + "px";
      tip.style.maxWidth = Math.max(120, vw - left - 8) + "px";
    }
  }
  const finalRect = tip.getBoundingClientRect ? tip.getBoundingClientRect() : null;
  const wrappedH = Math.ceil((finalRect && finalRect.height) || tip.offsetHeight || 28);
  let top = Math.round(rect.top - wrappedH - 6);
  if (top < 6) top = Math.round(rect.bottom + 6);
  if (top + wrappedH > vh - 6) top = Math.max(6, Math.round(vh - wrappedH - 6));
  tip.style.top = top + "px";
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

/** @param {HTMLElement} el @param {number} authoritativePrev @param {string | number} rawVal */
export function resolveCalcInput(el, rawVal, authoritativePrev) {
  const prev = getCalcInputBaseValue(el, authoritativePrev);
  const rawStr = String(rawVal ?? "").trim();
  // Chống chạy trùng 2 lần (VD: synthetic change lúc Enter + native blur change ngay sau đó)
  if (el && el.dataset && el.dataset.resolvedOnce !== undefined && el.dataset.resolvedOnce === rawStr && !hasCalcOperator(rawStr)) {
    delete el.dataset.resolvedOnce;
    const sameVal = parseCalcDisplayToRaw(rawStr);
    if (sameVal === prev) {
      return { changed: false, value: prev, isFormula: false, exprLabel: "" };
    }
  }
  const res = evalMoneyExpression(String(rawVal), prev);
  hideCalcPreviewTip();
  if (el) el.classList.remove("is-formula-editing");
  if (!res.ok) {
    if (el) {
      el.dataset.raw = String(prev);
      el.dataset.prevVal = String(prev);
      el.dataset.resolvedOnce = (document.activeElement === el) ? String(prev) : fmt(prev);
      el.value = el.dataset.resolvedOnce;
    }
    showQuickToast("⚠️ " + (res.invalidReason || "Phép tính chưa hợp lệ") + " — đã giữ nguyên số cũ (" + fmt(prev) + " đ)");
    return { changed: false, value: prev, isFormula: false, exprLabel: "" };
  }
  if (el) {
    el.dataset.raw = String(res.value);
    el.dataset.prevVal = String(res.value);
    const dispVal = (document.activeElement === el) ? String(res.value) : fmt(res.value);
    el.dataset.resolvedOnce = dispVal;
    el.value = dispVal;
  }
  if (res.isFormula) {
    showQuickToast(`🔢 ${res.exprLabel} = ${fmt(res.value)} đ`);
  }
  return { changed: true, value: res.value, isFormula: res.isFormula, exprLabel: res.exprLabel };
}

/** @param {HTMLElement | null} el */
export function isNumericOrCalcInput(el) {
  return !!(el && el.tagName === "INPUT" && (el.type === "number" || el.dataset.calc === "1" || el.dataset.qty === "1"));
}
