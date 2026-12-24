// V24.4: tính nhanh biểu thức tiền (+ - × ÷, tr, k) — chỉ đọc chữ và ra số, không chạm giao diện (tách từ 05-money-calc-input.js).
import { swallow } from "../core/diag.js";
import { fmt } from "../pure/format-vn.js";
import { stripCurrencyTokens } from "../core/active-input.js";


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

// V25.0: "50000 50000" (dán 2 số / quên dấu +) không được dính thành 5 tỷ. Chỉ nhận dấu cách khi đúng nhóm 3 số: 2 000 000.
/** @param {string} text */
export function hasSplitNumbers(text) {
  return /\d\s+\d/.test(String(text || "").replace(/(?<![\d.,])\d{1,3}(?: \d{3})+(?!\d)/g, "0"));
}

// V25.0: ô số tờ nhận phép tính (12+5, 20-3, 2x10). Trả số tờ nguyên >= 0, hoặc null khi phép tính chưa trọn / ra số âm / số lẻ.
/** @param {unknown} raw @returns {number | null} */
export function evalDenomQtyFormula(raw) {
  let s = String(raw ?? "");
  try { s = s.normalize("NFKC"); } catch (e) { swallow(e, "05-calc-expression:qty"); }
  s = s.replace(/[−–—]/g, "-").replace(/[xX×]/g, "*").trim();
  if (hasSplitNumbers(s)) return null;
  s = s.replace(/\s+/g, "").replace(/(?<=\d)[.,](?=\d{3}(?!\d))/g, "");
  if (!/^\+?\d+(?:[+\-*]\d+)*$/.test(s)) return null;
  const v = evalSafeArithmetic(s);
  return Number.isInteger(v) && v >= 0 ? v : null;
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
  if (hasSplitNumbers(trimmed)) {
    return { ok: false, value: baseNum, isFormula: true, exprLabel: trimmed, invalidReason: "Có 2 số cách nhau, muốn cộng thì gõ dấu + (VD: 50000+50000)" };
  }
  const norm = normalizeCalcExpr(trimmed, baseNum);
  if (norm.invalidReason) {
    return { ok: false, value: baseNum, isFormula: true, exprLabel: trimmed, invalidReason: norm.invalidReason };
  }
  if (/^[+-]?\d{0,3}\.\d+$/.test(norm.expr)) {
    return { ok: false, value: baseNum, isFormula: true, exprLabel: trimmed, invalidReason: "Số tiền không có số lẻ. Muốn nhập triệu thì gõ 1.5tr, nghìn thì gõ 1.5k" };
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
