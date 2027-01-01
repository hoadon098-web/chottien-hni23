// V30.4: bảng "Số tờ đã nộp" ở Mục IV, chỉ hiện khi ngày có tiền nộp trong ngày.
import { DENOMS } from "../pure/app-constants.js";
import { depositedNotesForEdit } from "../pure/deposit-split.js";
import { fmt, fmtSigned } from "../pure/format-vn.js";

/** @param {HniDayViewCtx} dv @returns {string} */
export function renderDepositedNotesHtml(dv) {
  const c = dv.c, amt = c.nopDayERP + c.nopDayDV;
  if (!(amt > 0)) return "";
  const notes = depositedNotesForEdit(c);
  const have = c.splitPool.map((t, k) => t + c.depositedDenoms[k]); // tờ đã đếm trước khi trừ phần đã nộp
  const sum = notes.reduce((s, n, k) => s + n * DENOMS[k], 0);
  const over = DENOMS.filter((_, k) => notes[k] > have[k]);
  const gap = sum - amt, ok = Math.abs(gap) < DENOMS[8] && !over.length;
  const src = c.nopDayDenomsManual ? "Bạn đã nhập tay." : (c.nopDayDenoms ? "App điền sẵn theo tiền Ca 1 đã đếm, chỉ sửa khi khác thực tế." : "App đang ước tính, bạn nhập lại số tờ thật đã nộp.");
  const msg = over.length ? `⚠ Nhiều hơn số tờ đã đếm: ${over.map(x => fmt(x) + "đ").join(", ")}`
    : (ok ? `✓ Khớp ${fmt(amt)}đ đã nộp` : `⚠ Lệch ${fmtSigned(gap)}đ so với ${fmt(amt)}đ đã nộp`);
  return `<div class="nop-notes">
          <div class="nop-notes-head"><strong>Số tờ đã nộp (ERP + 098)</strong>${c.nopDayDenomsManual ? `<button type="button" class="btn-white btn-sm" ${dv.mgrDisAttr} data-act-click="resetDepositedNotes(${dv.dayNum})">↺ Lấy theo Ca 1</button>` : ""}</div>
          <p class="debt-nopday-hint">${src}</p>
          <table>
            <thead><tr><th>Mệnh giá</th><th>Đã đếm</th><th>Đã nộp</th><th>Thành tiền</th></tr></thead>
            <tbody>${DENOMS.map((den, k) => have[k] || notes[k] ? `
              <tr><td>${fmt(den)}</td><td class="center">${have[k]}</td><td><input type="text" inputmode="numeric" pattern="[0-9]*" autocomplete="off" draggable="false" data-qty="1" class="yellow-input qty-input" aria-label="Số tờ ${fmt(den)}đ đã nộp" data-fid="nd-${dv.dayNum}-${k}" data-denom="${den}" placeholder="0" ${dv.mgrDisAttr} value="${notes[k]}" data-act-input="previewDenomRow(this)" data-act-change="updDepositedNote(${dv.dayNum},${k},this.value)" /></td><td class="denom-sub-cell">${fmt(den * notes[k])}</td></tr>` : "").join("")}
            </tbody>
          </table>
          <div class="nop-notes-sum ${ok ? "is-ok" : "is-err"}">${msg}</div>
        </div>`;
}
