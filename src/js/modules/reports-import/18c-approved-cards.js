// @chunk reports
// V28.3: khoản thẻ NV này lên hộ, NV kia nhận và Quản lý đã duyệt: tính cho người nhận, chỉ ghi chú chứ không báo lệch.
import { escXml } from "../core/ui-toast.js";
import { CARD_RULES } from "../pure/app-constants.js";
import { getDayStaffName } from "../pure/day-staff.js";
import { fmt } from "../pure/format-vn.js";
import { stripAccentsVN } from "../pure/report-text.js";

/** @param {HniMonth} m @param {number} day @param {HniApprovedCard} c */
function approvedCardText(m, day, c) {
  const label = (CARD_RULES.find(r => r.key === c.key) || { label: c.key }).label;
  return `${label} ${fmt(c.amt)}đ: ${c.from >= 0 ? getDayStaffName(m, day, c.from) : (c.fromName || "Người chưa có trong Nhân sự")} lên, ${getDayStaffName(m, day, c.to)} nhận`;
}
/** Từng dòng cho bảng tổng kết. @param {HniMonth} m @param {HniImportPayload} payload @returns {string[]} */
export function approvedCardLines(m, payload) {
  const list = payload.approvedCards || [];
  return list.length ? [`🤝 ${list.length} khoản lên hộ Quản lý đã duyệt, bỏ qua:`, ...list.map(c => `• ${approvedCardText(m, payload.day, c)}`)] : [];
}
/** Khung ghi chú trong hộp đối soát. @param {HniMonth} m @param {HniImportPayload} payload */
export function approvedCardsHtml(m, payload) {
  const [head, ...rows] = approvedCardLines(m, payload);
  return head ? `<span class="rec-source is-approved"><strong>${escXml(head)}</strong><br>${rows.map(escXml).join("<br>")}</span>` : "";
}

/**
 * Đối chiếu thẻ cả tháng: giao dịch nào (cùng mã phiếu, loại thẻ, số tiền) đang nằm ở cột NV khác thì tính cho người đó.
 * @param {HniCardItem[] | undefined} dayItems @param {HniCardRecRow[]} rows dòng báo cáo của ngày, đã có _slot
 * @returns {Map<HniCardRecRow, number>} dòng báo cáo -> cột người nhận
 */
export function matchApprovedCardRows(dayItems, rows) {
  /** @param {unknown} s */
  const norm = s => stripAccentsVN(String(s || "")).replace(/\s+/g, "");
  const items = (Array.isArray(dayItems) ? dayItems : []).filter(it => it && it.key).map(it => ({ it, ref: norm(it.detail) }));
  const used = new Set();
  /** @param {HniCardRecRow} r @param {boolean} same */
  const take = (r, same) => {
    const mp = norm(r.maPhieu);
    const i = mp ? items.findIndex(({ it, ref }, k) => !used.has(k) && it.key === r.key && Math.round(Number(it.amount) || 0) === r.amt
      && ref.includes(mp) && (Number(it.staffIdx) === r._slot) === same) : -1;
    if (i >= 0) used.add(i);
    return i;
  };
  const left = rows.filter(r => take(r, true) < 0); // khoản còn đúng người đứng tên thì giữ
  /** @type {Map<HniCardRecRow, number>} */
  const out = new Map();
  left.forEach(r => {
    const i = take(r, false), to = i >= 0 ? Number(items[i].it.staffIdx) : -1;
    if (to >= 0 && to <= 8) out.set(r, to);
  });
  return out;
}

/** Bảng khoản lên hộ đã duyệt trong Đối chiếu thẻ cả tháng. @param {HniCardRecApproved[]} list */
export function approvedMonthHtml(list) {
  if (!list.length) return "";
  return `<div data-card-case="approved" class="u-mt-10px">
      <div class="u-fw-700">🤝 Khoản lên hộ Quản lý đã duyệt (${list.length}) <small class="u-fw-400_c-64748b">— đã tính cho người nhận, không báo lệch</small></div>
      <div class="tbl-scroll u-ox-auto"><table class="u-mt-4px">
        <thead><tr><th class="u-w-50px">Ngày</th><th class="left">Người lên</th><th class="left">Người nhận</th><th class="left">Loại thẻ</th><th class="u-w-120px">Số tiền</th><th class="left">Mã phiếu</th></tr></thead>
        <tbody>${list.map(x => `<tr><td><strong>${x.day}</strong></td><td class="left">${escXml(x.from)}</td><td class="left">${escXml(x.to)}</td><td class="left">${escXml(x.label)}</td><td>${fmt(x.amt)}</td><td class="left"><small>${escXml(x.ref)}</small></td></tr>`).join("")}</tbody>
      </table></div></div>`;
}
