// Ô nhập tiền: xem trước mệnh giá, tính nhanh biểu thức (+ - × ÷) an toàn trong ô tiền.
import { setHtml } from "../core/safe-html.js";
import { escXml, showQuickToast } from "../core/ui-toast.js";
import { fmt, fmtSigned, getDiffClass, numberToVietnameseWords } from "../pure/format-vn.js";
import { evalDenomQtyFormula, evalMoneyExpression } from "./05-calc-expression.js";
import { getCalcInputBaseValue, hasCalcOperator, hideCalcPreviewTip, parseCalcDisplayToRaw } from "../core/active-input.js";

// Số tờ đang gõ (để cộng thử ngay trên màn hình): "12+" tính là 12, "12+5" là 17, gõ dở / sai dạng là 0.
/** @param {unknown} text */
function liveDenomQty(text) {
  return Math.min(99999, evalDenomQtyFormula(String(text ?? "").replace(/[+\-*xX×.,]+$/, "")) ?? 0);
}

/** @param {HTMLInputElement} inp */
export function previewDenomRow(inp) {
  if (!inp) return;
  // V25.0: giữ dấu + - x và dấu chấm khi đang gõ (12+5, 1.5), không dính các chữ số lại thành số tờ khác.
  let cleaned = String(inp.value || "").replace(/[^\d+\-*xX×.,]/g, "").replace(/^0+(?=\d)/, "");
  if (/^\d{6,}$/.test(cleaned)) {
    cleaned = cleaned.slice(0, 5);
    showQuickToast("⚠️ Số tờ tối đa 99.999 tờ/mệnh giá — tránh gõ nhầm số tiền hoặc SĐT vào ô số tờ!");
  }
  if (inp.value !== cleaned) inp.value = cleaned;
  const den = Number(inp.dataset.denom) || 0;
  const cnt = liveDenomQty(cleaned);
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
      const q = liveDenomQty(el.value);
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
      liveTotal += (Number(el.dataset.denom) || 0) * liveDenomQty(el.value);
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

