// @chunk export
import { calcDay, ensureMonth } from "../core/02-month-day-calc.js";
import { getChunkFnSync } from "../core/chunk-loader.js";
import { setHtml } from "../core/safe-html.js";
import { isStaffCloudAccount } from "../core/session-role.js";
import { escXml } from "../core/ui-toast.js";
import { BM_ROWS, CARD_RULES, DENOMS, DV_ROWS } from "../pure/app-constants.js";
import { VIETTEL_LOGO_DATA_URI } from "../pure/app-keys.js";
import { getEffectiveStaffForDay } from "../pure/day-staff.js";
import { fmt, numberToVietnameseWords } from "../pure/format-vn.js";
import { extractBccsUserInfo, isBccsPipeHeaderStr, isReportSummaryRow, normalizeStr, parseNumberVN } from "../pure/report-text.js";
import { findCkItemById, getPendingCardAdjByStaff } from "../reports-import/00-reports-core-helpers.js";
import { activeStaffSlipCtx } from "../state/print-export-storage.js";
import { getStaffFullDisplayName } from "./00-export-core-helpers.js";

// ==================== IN PHIẾU CHỐT TIỀN CÁ NHÂN TỪNG NHÂN VIÊN (MỤC II) ====================

export function getSelectedStaffSlipManager() {
  const sel = document.getElementById("ssManagerSel");
  if (!sel) return "Lê Ngọc Toán";
  if (sel.value === "__CUSTOM__") {
    return (document.getElementById("ssManagerCustom")?.value || "").trim();
  }
  return sel.value;
}

export function onStaffSlipManagerChange() {
  const sel = document.getElementById("ssManagerSel");
  const customInp = document.getElementById("ssManagerCustom");
  if (sel && customInp) {
    customInp.style.display = sel.value === "__CUSTOM__" ? "block" : "none";
    if (sel.value === "__CUSTOM__") customInp.focus();
  }
  renderStaffSlipPreview();
}

// phiếu cá nhân in TỪNG KHOẢN phát sinh (không gộp)
/**
 * @param {HniMonth} m
 * @param {HniDay} d
 * @param {number} dayNum
 * @param {number} staffIdx
 */
export function getStaffSlipBccsLines(m, d, dayNum, staffIdx) {
  const txt = d && d.sharedReports && d.sharedReports.bccs && d.sharedReports.bccs.text;
  if (!txt) return [];
  const lines = String(txt).split(/\r?\n/);
  let hdr = null, cur = -2;
  const out = [];
  /** @param {string[]} cols @param {RegExp} re */
  const findCol = (cols, re) => cols.findIndex(c => re.test(normalizeStr(c || "").trim()));
  for (const line of lines) {
    const cols = line.split("\t");
    if (!hdr) {
      const iCode = findCol(cols, /^ma hang$|^mã hàng$/);
      if (iCode >= 0) {
        hdr = { code: iCode, name: findCol(cols, /^mat hang$|^mặt hàng$/), qty: findCol(cols, /^so luong$|^số lượng$/), vat: findCol(cols, /^tien co vat$|^tiền có vat$/), tot: findCol(cols, /^tong tien$|^tổng tiền$/), vv: findCol(cols, /^vu viec tai chinh$|^vụ việc tài chính$/) };
      }
      continue;
    }
    if (typeof isReportSummaryRow === "function" && isReportSummaryRow(cols, line)) { cur = -1; continue; }
    const c0 = String(cols[0] || "").trim();
    const isPipeHdr = (typeof isBccsPipeHeaderStr === "function" && isBccsPipeHeaderStr(c0)) || /^\d{4,}\s*\|/.test(c0);
    const hdText = /^\d{6,}$/.test(c0) && / - /.test(String(cols[1] || "")) ? `${c0} | ${String(cols[1]).trim()}` : ((extractBccsUserInfo(c0) || isPipeHdr) ? c0 : "");
    if (hdText) {
      if ((isPipeHdr || /^\d+\s*\|/.test(hdText)) && !extractBccsUserInfo(hdText)) {
        cur = -1;
      } else {
        const matchFn = getChunkFnSync("reports", "matchStaffIndex");
        try { cur = matchFn ? matchFn(hdText, m, dayNum) : -1; } catch (e) { cur = -1; }
        if (typeof cur !== "number") cur = -1;
      }
      continue;
    }
    if (cur !== staffIdx) continue;
    if (!/^\d+(\.0+)?$/.test(c0)) continue;
    const code = String(cols[hdr.code] || "").trim();
    if (!code) continue;
    /** @param {number} i */
    const pick = (i) => (i >= 0 ? parseNumberVN(cols[i]) : NaN);
    let amt = pick(hdr.vat);
    if (isNaN(amt)) amt = pick(hdr.tot);
    amt = Math.round(Number(amt) || 0);
    const qty = Math.round(Number(pick(hdr.qty)) || 0);
    if (!amt) continue;
    const name = String(cols[hdr.name] || "").trim();
    const vv = hdr.vv >= 0 ? String(cols[hdr.vv] || "") : "";
    const isBank = /^BP_/i.test(code) || /bankplus/i.test(vv);
    out.push({ text: `${code}${name && name !== code ? " – " + name : ""}${qty > 1 && qty < 1000 && !isBank ? " × " + qty : ""}`, amount: amt, bank: isBank });
  }
  return out;
}
/** @param {HniDay} d @param {string} key @param {number} staffIdx */
export function getStaffSlipCardLines(d, key, staffIdx) {
  const items = Array.isArray(d.cardItems) ? d.cardItems : [];
  return items.filter(it => it && it.key === key && Number(it.staffIdx) === staffIdx).map(it => {
    const p = String(it.detail || "").split("|").map(x => x.trim());
    const parts = [p[1], p[4], p[5]].filter(Boolean);
    return { text: parts.length ? parts.join(" • ") : (String(it.detail || "").slice(0, 80) || "Giao dịch"), amount: Math.round(Number(it.amount) || 0) };
  });
}
/** @param {HniDay} d @param {number} staffIdx */
export function getStaffSlipCkLines(d, staffIdx) {
  const ids = Array.isArray(d.ckClaims) && Array.isArray(d.ckClaims[staffIdx]) ? d.ckClaims[staffIdx] : [];
  return ids.map(id => findCkItemById(d, id)).filter(Boolean).map(it => ({
    text: [it.date, it.ref, it.desc].map(x => String(x || "").trim()).filter(Boolean).join(" • ").slice(0, 110) || "Giao dịch CK",
    amount: Math.round(Number(it.amount) || 0)
  }));
}

/** @param {number} dayNum @param {number} staffIdx */
export function buildStaffSlipData(dayNum, staffIdx) {
  const m = ensureMonth();
  const d = m.days[dayNum];
  const c = calcDay(dayNum);
  const st = getEffectiveStaffForDay(m, dayNum, staffIdx);
  const fullName = getStaffFullDisplayName(st, staffIdx);
  const cardItems = Array.isArray(d.cardItems) ? d.cardItems : [];
  const cardKeySet = new Set(CARD_RULES.map(r => r.key));

  /** @type {HniSlipItem[]} */
  const bmItems = [];
  BM_ROWS.forEach(r => {
    const val = Math.round(Number(d.vals?.[r.key]?.[staffIdx]) || 0);
    if (val === 0) return;
    let label = r.label;
    if (cardKeySet.has(r.key)) {
      const cnt = cardItems.filter(it => it.key === r.key && it.staffIdx === staffIdx).length;
      if (cnt > 0) label += ` (${cnt} khoản)`;
    }
    const details = cardKeySet.has(r.key) ? getStaffSlipCardLines(d, r.key, staffIdx) : [];
    bmItems.push({ key: r.key, label, sign: r.sign, amount: val, details });
  });
  const pendingCardAdj = Math.round(Number(typeof getPendingCardAdjByStaff === "function" ? getPendingCardAdjByStaff(d)[staffIdx] : 0) || 0);
  if (pendingCardAdj !== 0) {
    bmItems.push({
      key: "card_pending_adj",
      label: pendingCardAdj > 0
        ? "Thẻ lên hộ (chờ QL duyệt — tính tạm)"
        : "Thẻ NV khác xin nhận (chờ QL duyệt — tính tạm)",
      sign: -1,
      amount: pendingCardAdj,
      details: []
    });
  }

  /** @type {HniSlipItem[]} */
  const dvItems = [];
  DV_ROWS.forEach(r => {
    const val = Math.round(Number(d.vals?.[r.key]?.[staffIdx]) || 0);
    if (val === 0) return;
    /** @type {{ text: string; amount: number }[]} */ let details = [];
    if (r.key === "ck_dv") details = getStaffSlipCkLines(d, staffIdx);
    else if (cardKeySet.has(r.key)) details = getStaffSlipCardLines(d, r.key, staffIdx);
    else if (r.key === "dv098") details = getStaffSlipBccsLines(m, d, dayNum, staffIdx).filter(x => !x.bank);
    else if (r.key === "bank") details = getStaffSlipBccsLines(m, d, dayNum, staffIdx).filter(x => x.bank);
    let label = r.label;
    if (details.length > 1) label += ` (${details.length} khoản)`;
    dvItems.push({ key: r.key, label, sign: r.sign, amount: val, details });
  });

  const onlyNonZero = true; // phiếu NV chỉ in các mệnh giá có số tờ
  /** @type {{ denom: number; qty: number; subtotal: number }[]} */
  const denoms = [];
  let totalBills = 0;
  DENOMS.forEach((den, k) => {
    const qty = Math.max(0, Math.trunc(Number(d.staffDenoms?.[staffIdx]?.[k])) || 0);
    totalBills += qty;
    if (!onlyNonZero || qty > 0) {
      denoms.push({ denom: den, qty, subtotal: den * qty });
    }
  });

  const shiftVal = document.getElementById("ssShiftSel")?.value || "";
  const shiftLabel = shiftVal === "ca1" ? "Ca 1" : (shiftVal === "ca2" ? "Ca 2" : "(chưa chọn ca)");
  const managerName = getSelectedStaffSlipManager();
  const slipNote = (document.getElementById("ssNoteInp")?.value || "").trim();

  // mỗi khoản 1 dòng, chỉ ghi tên mục + số tiền (không ghi mã); nếu chi tiết không khớp tổng thì giữ 1 dòng tổng
  /** @param {HniSlipItem[]} arr */
  const flatten = (arr) => {
    /** @type {HniSlipItem[]} */
    const out = [];
    arr.forEach(it => {
      const det = Array.isArray(it.details) ? it.details : [];
      const sum = det.reduce((a, x) => a + (Math.round(Number(x.amount) || 0)), 0);
      const base = String(it.label).replace(/\s*\(\d+ khoản\)$/, "");
      if (false && det.length > 1 && sum === it.amount) { // mỗi mục 1 dòng tổng (gộp các khoản cùng mục), theo yêu cầu QL
        det.forEach(x => out.push({ key: it.key, label: base, sign: it.sign, amount: Math.round(Number(x.amount) || 0), details: [], split: true }));
        out.push({ key: it.key, label: `Tổng ${base} (${det.length} khoản)`, sign: it.sign, amount: sum, details: [], isSub: true }); // dòng cộng tổng từng mục
      }
      else out.push({ ...it, label: base, details: [] });
    });
    return out;
  };
  bmItems.splice(0, bmItems.length, ...flatten(bmItems));
  dvItems.splice(0, dvItems.length, ...flatten(dvItems));

  return {
    dateStr: c.meta.dateStr,
    dowText: c.meta.dowText,
    staffName: st.name || "",
    fullName,
    erpCode: isStaffCloudAccount() ? ((st.erpCode || (Array.isArray(st.erpHashes) && st.erpHashes.length)) ? "••••••" : "") : (st.erpCode || ""),
    shiftLabel,
    managerName,
    slipNote,
    bmItems,
    dvItems,
    bmCash: Math.round(c.bmCash[staffIdx] || 0),
    dvCash: Math.round(c.dvCash[staffIdx] || 0),
    staffChot: Math.round(c.staffChot[staffIdx] || 0),
    staffNop: Math.round(c.staffNop[staffIdx] || 0),
    staffDiff: Math.round(c.staffDiff[staffIdx] || 0),
    denoms,
    totalBills,
    amountWords: numberToVietnameseWords(Math.round(c.staffNop[staffIdx] || 0), false),
    printedAt: new Date().toLocaleTimeString("vi-VN", { timeZone: "Asia/Ho_Chi_Minh", hour: "2-digit", minute: "2-digit" })
  };
}

export function renderStaffSlipPreview() {
  if (!activeStaffSlipCtx) return;
  const { dayNum, staffIdx } = activeStaffSlipCtx;
  const box = document.getElementById("staffSlipPrintSheet");
  if (!box) return;
  const info = buildStaffSlipData(dayNum, staffIdx);

  let stt = 0;
  const bmRowsHtml = info.bmItems.length
    ? info.bmItems.map(it => {
        if (it.isSub) return `<tr class="ss-item-sub"><td></td><td class="u-ta-right_fw-700_fs-italic">${escXml(it.label)}:</td><td class="u-ta-right_fw-700_bt-1px-s-f618">${fmt(it.amount)}</td></tr>`;
        stt++;
        return `<tr>
          <td class="u-ta-center">${stt}</td>
          <td class="u-ta-left">${escXml(it.label)}</td>
          <td class="u-ta-right ${it.key === "erp" ? "u-fw-700" : "u-fw-400"}">${fmt(it.amount)}</td>
        </tr>${(it.details || []).map(x => `<tr class="ss-detail-row"><td></td><td class="u-ta-left_pl-14px_fs-10px_c-334155">↳ ${escXml(x.text)}</td><td class="u-ta-right_fs-10px_c-334155">${fmt(x.amount)}</td></tr>`).join("")}`;
      }).join("")
    : `<tr><td colspan="3" class="u-ta-center_fs-italic_c-475569">Không có phát sinh Bán máy (ERP) trong ca</td></tr>`;

  stt = 0; // phần Dịch vụ đánh STT lại từ 1
  const dvRowsHtml = info.dvItems.length
    ? info.dvItems.map(it => {
        if (it.isSub) return `<tr class="ss-item-sub"><td></td><td class="u-ta-right_fw-700_fs-italic">${escXml(it.label)}:</td><td class="u-ta-right_fw-700_bt-1px-s-f618">${fmt(it.amount)}</td></tr>`;
        stt++;
        return `<tr>
          <td class="u-ta-center">${stt}</td>
          <td class="u-ta-left">${escXml(it.label)}</td>
          <td class="u-ta-right ${it.key === "dv098" && !it.split ? "u-fw-700" : "u-fw-400"}">${fmt(it.amount)}</td>
        </tr>${(it.details || []).map((/** @type {HniSlipDetail} */ x) => `<tr class="ss-detail-row"><td></td><td class="u-ta-left_pl-14px_fs-10px_c-334155">↳ ${escXml(x.text)}</td><td class="u-ta-right_fs-10px_c-334155">${fmt(x.amount)}</td></tr>`).join("")}`;
      }).join("")
    : `<tr><td colspan="3" class="u-ta-center_fs-italic_c-475569">Không có phát sinh Dịch vụ (DV 098) trong ca</td></tr>`;

  const denomRowsHtml = info.denoms.length
    ? info.denoms.map((row, idx) => `
        <tr class="${row.qty > 0 ? "ss-denom-active" : ""}">
          <td class="u-ta-center">${idx + 1}</td>
          <td class="u-ta-right">${fmt(row.denom)} đ</td>
          <td class="u-ta-center">${row.qty > 0 ? row.qty : ""}</td>
          <td class="u-ta-right">${row.qty > 0 ? fmt(row.subtotal) : ""}</td>
        </tr>
      `).join("")
    : `<tr><td colspan="4" class="u-ta-center_fs-italic">Chưa nhập số lượng tờ mệnh giá</td></tr>`;

  const diffColor = info.staffDiff === 0 ? "#15803d" : (info.staffDiff > 0 ? "#047857" : "#b91c1c");
  const diffText = info.staffDiff === 0 ? "Khớp 0 đ" : (info.staffDiff > 0 ? `Thừa ${fmt(Math.abs(info.staffDiff))} đ` : `Thiếu ${fmt(Math.abs(info.staffDiff))} đ`);

  setHtml(box, `
    <div class="ss-head-row">
      <div class="u-d-flex_ai-center_g-8px">
        <img class="ss-logo-img" src="${VIETTEL_LOGO_DATA_URI}" alt="Viettel Store" />
        <div class="u-fs-11px_lh-1_25">
          <div class="u-fw-700">SIÊU THỊ VIETTEL STORE HNI23</div>
          <div>282 Minh Khai, P. Tương Mai, Hà Nội</div>
        </div>
      </div>
      <div class="u-ta-right_fs-10_5px_lh-1_25">
        <div><strong>Ngày:</strong> ${escXml(info.dateStr)} (${escXml(info.dowText)})</div>
        <div><strong>Ca:</strong> ${escXml(info.shiftLabel)} &nbsp;|&nbsp; <strong>Giờ in:</strong> ${escXml(info.printedAt)}</div>
      </div>
    </div>

    <div class="ss-title-wrap">
      <div class="ss-title-main">PHIẾU CHỐT TIỀN &amp; BÀN GIAO CA CÁ NHÂN</div>
      <div class="ss-title-sub">(Chi tiết phát sinh trong ca &amp; bảng kê mệnh giá tiền mặt bàn giao)</div>
    </div>

    <div class="ss-meta-box">
      <div><strong>Nhân viên bàn giao:</strong> ${escXml(info.fullName)}${normalizeStr(info.fullName) !== normalizeStr(info.staffName) ? ` (${escXml(info.staffName)})` : ""}</div>
      <div><strong>Mã NV ERP:</strong> ${escXml(info.erpCode || "—")}</div>
      <div><strong>Quản lý ca nhận:</strong> ${escXml(info.managerName || "................................")}</div>
      <div><strong>Ca làm việc:</strong> ${escXml(info.shiftLabel)} — Ngày ${escXml(info.dateStr)}</div>
    </div>

    <div class="ss-sec-heading">I. CÁC MỤC PHÁT SINH TRONG CA</div>
    <table class="ss-table">
      <thead>
        <tr>
          <th class="u-w-36px">STT</th>
          <th>Hạng mục phát sinh</th>
          <th class="u-w-125px">Số tiền (VNĐ)</th>
        </tr>
      </thead>
      <tbody>
        <tr class="ss-group-hdr"><td colspan="3">A. BÁN MÁY (ERP)</td></tr>
        ${bmRowsHtml}
        <tr class="ss-sub-tot">
          <td colspan="2" class="u-ta-right">Tiền mặt Bán máy (ERP) phải nộp:</td>
          <td class="u-ta-right">${fmt(info.bmCash)}</td>
        </tr>
        <tr class="ss-group-hdr"><td colspan="3">B. DỊCH VỤ (DV 098)</td></tr>
        ${dvRowsHtml}
        <tr class="ss-sub-tot">
          <td colspan="2" class="u-ta-right">Tiền mặt Dịch vụ (DV 098) phải nộp:</td>
          <td class="u-ta-right">${fmt(info.dvCash)}</td>
        </tr>
        <tr class="ss-grand-tot">
          <td colspan="2" class="u-ta-right">TỔNG TIỀN MẶT PHẢI NỘP (CHỐT CA):</td>
          <td class="u-ta-right">${fmt(info.staffChot)} đ</td>
        </tr>
      </tbody>
    </table>

    <div class="ss-sec-heading">II. BẢNG KÊ MỆNH GIÁ &amp; SỐ LƯỢNG TIỀN MẶT BÀN GIAO</div>
    <table class="ss-table">
      <thead>
        <tr>
          <th class="u-w-36px">STT</th>
          <th class="u-w-110px">Mệnh giá</th>
          <th class="u-w-76px">Số lượng tờ</th>
          <th>Thành tiền (VNĐ)</th>
        </tr>
      </thead>
      <tbody>
        ${denomRowsHtml}
        <tr class="ss-grand-tot">
          <td colspan="2" class="u-ta-center">TỔNG BÀN GIAO</td>
          <td class="u-ta-center">${info.totalBills} tờ</td>
          <td class="u-ta-right">${fmt(info.staffNop)} đ</td>
        </tr>
      </tbody>
    </table>
    <div class="u-fs-11px_m-3px-0-6px_fs-italic">
      <strong>Bằng chữ:</strong> ${escXml(info.amountWords)}
    </div>

    <div class="ss-summary-strip">
      <div class="ss-sum-cell">
        <div class="ss-sum-lbl">Phải nộp (Chốt ca)</div>
        <div class="ss-sum-val">${fmt(info.staffChot)} đ</div>
      </div>
      <div class="ss-sum-cell">
        <div class="ss-sum-lbl">Tiền mặt bàn giao</div>
        <div class="ss-sum-val u-c-1d4ed8">${fmt(info.staffNop)} đ</div>
      </div>
      <div class="ss-sum-cell">
        <div class="ss-sum-lbl">Chênh lệch</div>
        <div class="ss-sum-val" style="color:${diffColor};">${escXml(diffText)}</div>
      </div>
    </div>

    ${info.slipNote ? `<div class="u-fs-11px_mt-4px"><strong>Ghi chú:</strong> ${escXml(info.slipNote)}</div>` : ""}

    <div class="ss-sign-grid">
      <div>
        <div class="u-fw-700">NHÂN VIÊN BÀN GIAO</div>
        <div class="u-fs-italic_fs-10_5px">(Ký, ghi rõ họ tên)</div>
        <div class="ss-sign-space"></div>
        <div class="u-fw-700">${escXml(info.fullName)}</div>
      </div>
      <div>
        <div class="u-fw-700">QUẢN LÝ CA NHẬN TIỀN</div>
        <div class="u-fs-italic_fs-10_5px">(Ký, ghi rõ họ tên)</div>
        <div class="ss-sign-space"></div>
        <div class="u-fw-700">${escXml(info.managerName || "")}</div>
      </div>
    </div>
  `);
}
