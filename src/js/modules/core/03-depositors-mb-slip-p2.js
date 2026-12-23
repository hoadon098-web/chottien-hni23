// Phần 2 của 03-depositors-mb-slip.js (V22.0: tách để mỗi file dưới 450 dòng code). File này chỉ import từ file gốc, file gốc không import ngược lại.
import { DENOMS } from "../pure/app-constants.js";
import { clampDenomQty } from "../pure/data-sanitize.js";
import { fmt, fmtSigned, numberToVietnameseWords } from "../pure/format-vn.js";
import { layoutSec2Grid } from "../render-views/02-render-views.js";
import { getSecCollapseState } from "./03-depositors-mb-slip.js";
import { renderMbSlipPrintPage } from "./03-render-depositor-selector-bar.js";
import { swallow } from "./diag.js";
import { escXml } from "./ui-toast.js";

/** @param {string | null} key */
export function toggleSecCollapse(key) {
  if (key !== "sec2" && key !== "sec3") return;
  const st = getSecCollapseState();
  st[key] = !st[key];
  const card = document.getElementById(key + "-card");
  if (card) {
    card.classList.toggle("is-collapsed", !!st[key]);
    // hiệu ứng trượt mở (chỉ khi người dùng bấm, không chạy lại mỗi lần vẽ lại màn hình)
    card.classList.remove("sec-anim-open");
    if (!st[key]) { void card.offsetWidth; card.classList.add("sec-anim-open"); setTimeout(() => card.classList.remove("sec-anim-open"), 450); }
  }
  document.querySelectorAll(`.sec-collapse-btn[data-sec="${key}"]`).forEach(b => {
    const lbl = st[key] ? "Mở rộng mục này" : "Thu nhỏ mục này";
    const lb = b.querySelector(".sec-lbl");
    if (lb) lb.textContent = st[key] ? "Mở rộng" : "Thu nhỏ"; else b.textContent = st[key] ? "▸ Mở rộng" : "▾ Thu nhỏ";
    b.title = lbl + " (hoặc bấm vào chỗ trống trên thanh tiêu đề)";
    b.setAttribute("aria-expanded", st[key] ? "false" : "true");
  });
  if (key === "sec2" && !st[key]) { try { layoutSec2Grid(); } catch (e) { swallow(e, "03-depositors-mb-slip:389"); } }
}
// bấm vào thanh tiêu đề mục (trừ các nút / ô nhập bên trong) để thu nhỏ hoặc mở rộng
// Bấm tiêu đề thẻ để thu/mở mục — gọi từ modules/boot/boot.js lúc nạp trang.
export function installSecCollapseClickListener() {
  document.addEventListener("click", (e) => {
    const t = e.target;
    if (!t || !t.closest) return;
    const title = t.closest(".card-title");
    if (!title) return;
    const btn = title.querySelector(".sec-collapse-btn[data-sec]");
    if (!btn) return;
    if (t.closest("button, a, input, select, textarea, label, [role=button], .day-action-dd-wrap")) return;
    if (window.getSelection && String(window.getSelection()).length) return;
    toggleSecCollapse(btn.getAttribute("data-sec"));
  });
}
/**
 * @param {{ kind: "bm" | "dv"; dateStr: string; splitArr: number[]; sumAmount: number; targetAmount: number; diffAmount: number;
 *   remDenoms: number[]; isMerge?: boolean; dayNum?: number; disAttr?: string }} slip
 */
export function renderMBDepositSlip({
  kind, // 'bm' | 'dv'
  dateStr,
  splitArr,
  sumAmount,
  targetAmount,
  diffAmount,
  remDenoms,
  isMerge,
  dayNum,
  disAttr
}) {
  const isBM = (kind === "bm");
  const sheetBadge = isBM ? "BÁN MÁY" : "DỊCH VỤ";
  const amountWords = numberToVietnameseWords(sumAmount, true);
  const sumFormattedComma = (Math.round(Number(sumAmount) || 0)).toLocaleString("en-US");
  const safeSplit = Array.from({ length: 9 }, (_, i) => clampDenomQty(Array.isArray(splitArr) ? splitArr[i] : 0));
  const totalQty = safeSplit.reduce((a, b) => a + b, 0);
  const remHasErr = !isBM && Array.isArray(remDenoms) && remDenoms.some(x => x !== 0);
  const remAbsTotal = !isBM && Array.isArray(remDenoms) ? remDenoms.reduce((a, b) => a + Math.abs(b), 0) : 0;

  return `
    <div class="mb-form1111-sheet">
      <div class="f11-screen-head no-print">
        <span class="f11-screen-badge ${isBM ? 'is-bm' : 'is-dv'}">${isBM ? '📱' : '📡'} ${sheetBadge}</span>
        <span class="f11-screen-hint">🖨 Khi in: đúng mẫu Giấy nộp tiền MB, đủ CCCD &amp; ngày cấp</span>
      </div>

      <table class="f11-amount-box">
        <tbody>
          <tr>
            <td>
              <div><strong>Bằng số</strong> <em>(in figures):</em> &nbsp;<strong class="f11-live-sum u-fs-12px">${sumFormattedComma} VND</strong> <span class="u-fs-11px_c-64748b">(= tổng các mệnh giá đã nhập ở bảng dưới)</span></div>
              <div class="u-mt-2px"><strong>Bằng chữ</strong> <em>(in words):</em> &nbsp;<span class="f11-live-words">${escXml(amountWords)}</span></div>
            </td>
          </tr>
          <tr>
            <td>
              <strong>Nội dung</strong> <em>(Detail):</em> &nbsp;<strong>HNI23 nop tien</strong>
            </td>
          </tr>
        </tbody>
      </table>

      <div class="f11-sec-title u-mb-2px">BẢNG KÊ TIỀN NỘP <span>(LIST OF CURRENCY)</span></div>
      <table class="f11-denom-table">
        <colgroup>
          <col class="col-f11-mg${isBM ? ' is-bm' : ''}" />
          <col class="col-f11-qty${isBM ? ' is-bm' : ''}" />
          <col class="col-f11-amt${isBM ? ' is-bm' : ''}" />
          ${!isBM ? `<col class="no-print u-w-12pct" />` : ""}
        </colgroup>
        <thead>
          <tr>
            <th>Mệnh giá<br/><em>Denomination</em></th>
            <th>Số lượng<br/><em>Quantity</em></th>
            <th>Thành tiền<br/><em>Amount</em></th>
            ${!isBM ? `<th class="no-print">Còn lại</th>` : ""}
          </tr>
        </thead>
        <tbody>
          ${DENOMS.map((den, i) => {
            const fid = isMerge ? `msp-${kind}-${i}` : `sp-${dayNum}-${kind}-${i}`;
            const onChangeAttr = isMerge
              ? `data-act-change="updMergeSplit('${kind}', ${i}, this.value)"`
              : `data-act-change="updSplit(${dayNum}, '${kind}', ${i}, this.value)"`;
            const qtyVal = safeSplit[i];
            const denFormatted = den.toLocaleString("en-US");
            const subFormatted = qtyVal > 0 ? (den * qtyVal).toLocaleString("en-US") : "";
            return `
              <tr>
                <td>${denFormatted}</td>
                <td class="center"><input type="text" inputmode="numeric" pattern="[0-9]*" autocomplete="off" draggable="false" data-qty="1" data-fid="${fid}" data-denom="${den}" data-en-fmt="1" placeholder="0" ${disAttr || ""} class="yellow-input qty-input u-ta-center" value="${qtyVal}" data-act-input="previewDenomRow(this)" ${onChangeAttr} /></td>
                <td class="denom-sub-cell">${subFormatted}</td>
                ${!isBM ? `<td class="no-print center ${remDenoms[i]===0?'ok':'err'}">${remDenoms[i]}</td>` : ""}
              </tr>
            `;
          }).join("")}
          <tr class="row-total">
            <td class="left"><strong>Tổng</strong> <em>(Total)</em></td>
            <td class="center f11-live-qty">${totalQty}</td>
            <td class="f11-live-total">${sumFormattedComma}</td>
            ${!isBM ? `<td class="no-print center ${!remHasErr?'ok':'err'}">${remHasErr ? (remAbsTotal + ' lệch') : 0}</td>` : ""}
          </tr>
        </tbody>
      </table>

      <div class="no-print u-mt-6px_fs-12_5px_bt-1px-1d6d">
        Tổng phải nộp ${isBM ? "BM" : "DV"}: <strong>${fmt(targetAmount)} đ</strong> |
        Chênh lệch: <strong class="${Math.abs(diffAmount)<=10000?'ok':'err'}">${fmtSigned(diffAmount)} đ</strong>
      </div>
      ${renderMbSlipPrintPage({ kind, dateStr, splitArr: safeSplit, sumAmount })}
    </div>
  `;
}
