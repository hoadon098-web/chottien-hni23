import { BM_ROWS, CARD_RULES, DENOMS, DV_ROWS } from "../pure/app-constants.js";
import { VIETTEL_LOGO_DATA_URI } from "../pure/app-keys.js";
import { activeStaffSlipCtx, setActiveStaffSlipCtx, setStaffSlipAfterPrint, setStaffSlipOnClose, staffSlipAfterPrint, staffSlipOnClose, syncedDirHandle } from "../state/print-export-storage.js";
import { getMonthKey, saveDB } from "../core/01-core-dialogs-state.js";
import { calcDay, ensureMonth } from "../core/02-month-day-calc.js";
import { addDayActivityLog } from "../undo-auth-admin/07-act-as-staff.js";
import { getStaffDayEditRestriction, isPinnedPersonalStaffAccount, isRealStaffAccount, isStaffCloudAccount, isStaffSelfEditActiveFor, isStaffSlotSoftLocked } from "../undo-auth-admin/06-staff-code-unlock.js";
import { pushUndoState } from "../undo-auth-admin/01-undo-redo.js";
import { closeMonthSettingsModal, closeStaffSettingsPopup, closeSummaryPopup } from "../render-views/07-summary-settings-views.js";
import { autoSignOutPersonalStaffAfterPrint } from "../cloud-sync/05-login-gate-signout.js";
import { cleanTextCap } from "../pure/data-sanitize.js";
import { clearCloudStaffSlotOverlay } from "../cloud-sync/06-remote-apply.js";
import { closeChunkModal, ensureChunkLoaded, getChunkFnSync } from "../core/chunk-loader.js";
import { closeDayActionMenus, xmlCell } from "./03-export-excel-json.js";
import { closeFeatureMenu, escXml } from "../core/ui-toast.js";
import { closeHandoverModal } from "./02-handover.js";
import { getStaffFullDisplayName } from "./00-export-core-helpers.js";
import { currentMonth, currentYear } from "../state/core.js";
import { downloadBlobFile, flushActiveInputBeforeAction } from "./07-folder-sync-portable.js";
import { extractBccsUserInfo, isBccsPipeHeaderStr, isReportSummaryRow, normalizeStr, parseNumberVN, stripAccentsVN } from "../pure/report-text.js";
import { findCkItemById, getPendingCardAdjByStaff } from "../reports-import/00-reports-core-helpers.js";
import { fmt, numberToVietnameseWords } from "../pure/format-vn.js";
import { getDayStaffName, getEffectiveStaffForDay } from "../pure/day-staff.js";
import { hniRequestPrint } from "./09-mobile-print.js";
import { isDayLocked, safeRenderApp } from "../data-mutations/04-data-mutations.js";
import { managerPreviewStaffMode } from "../state/undo-auth-admin.js";
import { writeTextToSyncedFolder } from "./08-auto-update.js";
import { setHtml } from "../core/safe-html.js";
import { uiAlert } from "../core/ui-dialogs.js";
import { swallow } from "../core/diag.js";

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

export function onStaffSlipShiftChange() {
  if (!activeStaffSlipCtx) return;
  const { dayNum, staffIdx } = activeStaffSlipCtx;
  const sel = document.getElementById("ssShiftSel");
  if (!sel || !sel.value) { renderStaffSlipPreview(); return; } // chưa chọn ca -> không lưu
  const val = (sel.value === "ca1") ? "ca1" : "ca2";
  const canStaffShiftSave = !isStaffCloudAccount()
    || (isStaffSelfEditActiveFor(staffIdx) && getStaffDayEditRestriction(currentYear, currentMonth, dayNum).allowed);
  if (!isDayLocked(dayNum) && canStaffShiftSave) {
    const m = ensureMonth();
    const d = m.days[dayNum];
    if (d) {
      if (!Array.isArray(d.staffShifts) || d.staffShifts.length !== 9) d.staffShifts = Array(9).fill("ca2");
      if (d.staffShifts[staffIdx] !== val) {
        d.staffShifts[staffIdx] = val;
        saveDB(`${getMonthKey()}/day/${dayNum}`);
      }
    }
  }
  renderStaffSlipPreview();
}

export function onStaffSlipNoteChange() {
  if (!activeStaffSlipCtx) return;
  const { dayNum, staffIdx } = activeStaffSlipCtx;
  if (isDayLocked(dayNum)) return;
  const canSave = !isRealStaffAccount() || (
    (typeof isStaffSlotSoftLocked !== "function" || !isStaffSlotSoftLocked(dayNum, staffIdx))
    && isStaffSelfEditActiveFor(staffIdx)
    && getStaffDayEditRestriction(currentYear, currentMonth, dayNum).allowed
  );
  if (!canSave) return;
  const m = ensureMonth();
  const d = m.days[dayNum];
  if (!d) return;
  if (!Array.isArray(d.staffNotes) || d.staffNotes.length !== 9) d.staffNotes = Array(9).fill("");
  const noteEl = document.getElementById("ssNoteInp");
  const nextVal = cleanTextCap(String(noteEl ? noteEl.value : ""), 1500);
  if (d.staffNotes[staffIdx] === nextVal) return;
  const stName = getDayStaffName(m, dayNum, staffIdx);
  pushUndoState(`Ghi chú phiếu (${stName})`, `stnote-${dayNum}-${staffIdx}`, dayNum);
  d.staffNotes[staffIdx] = nextVal;
  if (noteEl) noteEl.dataset.prevVal = nextVal;
  const snippet = nextVal.trim().replace(/\s+/g, " ").slice(0, 60);
  addDayActivityLog(dayNum, snippet ? `📝 [Ghi chú NV] ${stName}: ${snippet}` : `📝 [Xóa ghi chú NV] ${stName}`);
  if (!isRealStaffAccount() && !(typeof managerPreviewStaffMode !== "undefined" && managerPreviewStaffMode) && typeof clearCloudStaffSlotOverlay === "function") {
    clearCloudStaffSlotOverlay(getMonthKey(), dayNum, staffIdx);
  }
  saveDB(`${getMonthKey()}/day/${dayNum}`);
  safeRenderApp();
}

export function openStaffSlipModal(dayNum, staffIdx) {
  if (isStaffCloudAccount() && !isStaffSelfEditActiveFor(staffIdx)) {
    uiAlert("🔒 Bạn chỉ được xem và in phiếu chốt tiền của chính mình!");
    return;
  }
  flushActiveInputBeforeAction();
  setActiveStaffSlipCtx({ dayNum, staffIdx });
  const m = ensureMonth();
  const d = m.days[dayNum];
  const st = getEffectiveStaffForDay(m, dayNum, staffIdx);
  const fullName = getStaffFullDisplayName(st, staffIdx);

  const ttl = document.getElementById("staffSlipModalTitle");
  if (ttl) ttl.textContent = `🖨 PHIẾU CHỐT TIỀN CÁ NHÂN — ${fullName.toUpperCase()} (Ngày ${String(dayNum).padStart(2, "0")}/${String(currentMonth).padStart(2, "0")}/${currentYear})`;

  const shiftSel = document.getElementById("ssShiftSel");
  if (shiftSel) shiftSel.value = ""; // bắt buộc tự chọn ca mỗi lần in
  const mgrSel = document.getElementById("ssManagerSel");
  if (mgrSel) { mgrSel.value = ""; const ci = document.getElementById("ssManagerCustom"); if (ci) { ci.value = ""; ci.style.display = "none"; } }
  const noteInp = document.getElementById("ssNoteInp");
  if (noteInp) {
    noteInp.value = (d && Array.isArray(d.staffNotes) && d.staffNotes[staffIdx]) ? d.staffNotes[staffIdx] : "";
    noteInp.dataset.prevVal = noteInp.value;
    noteInp.readOnly = isDayLocked(dayNum) || (isRealStaffAccount() && typeof isStaffSlotSoftLocked === "function" && isStaffSlotSoftLocked(dayNum, staffIdx));
  }

  renderStaffSlipPreview();
  document.getElementById("staffSlipModal").classList.add("open");
  if (d && d.sharedReports && d.sharedReports.bccs && d.sharedReports.bccs.text && !getChunkFnSync("reports", "matchStaffIndex")) {
    ensureChunkLoaded("reports").then(() => {
      if (activeStaffSlipCtx && activeStaffSlipCtx.dayNum === dayNum && activeStaffSlipCtx.staffIdx === staffIdx) {
        renderStaffSlipPreview();
      }
    }).catch(() => {});
  }
}

export function closeStaffSlipModal() {
  try { flushActiveInputBeforeAction(); } catch (e) { swallow(e, "01-staff-slip-print:141"); }
  document.body.classList.remove("printing-staff-slip");
  setActiveStaffSlipCtx(null);
  document.getElementById("staffSlipModal").classList.remove("open");
  setStaffSlipAfterPrint(null);
  if (staffSlipOnClose) { const f = staffSlipOnClose; setStaffSlipOnClose(null); try { f(); } catch (e) { swallow(e, "01-staff-slip-print:146"); } }
}

// phiếu cá nhân in TỪNG KHOẢN phát sinh (không gộp)
export function getStaffSlipBccsLines(m, d, dayNum, staffIdx) {
  const txt = d && d.sharedReports && d.sharedReports.bccs && d.sharedReports.bccs.text;
  if (!txt) return [];
  const lines = String(txt).split(/\r?\n/);
  let hdr = null, cur = -2;
  const out = [];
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
export function getStaffSlipCardLines(d, key, staffIdx) {
  const items = Array.isArray(d.cardItems) ? d.cardItems : [];
  return items.filter(it => it && it.key === key && Number(it.staffIdx) === staffIdx).map(it => {
    const p = String(it.detail || "").split("|").map(x => x.trim());
    const parts = [p[1], p[4], p[5]].filter(Boolean);
    return { text: parts.length ? parts.join(" • ") : (String(it.detail || "").slice(0, 80) || "Giao dịch"), amount: Math.round(Number(it.amount) || 0) };
  });
}
export function getStaffSlipCkLines(d, staffIdx) {
  const ids = Array.isArray(d.ckClaims) && Array.isArray(d.ckClaims[staffIdx]) ? d.ckClaims[staffIdx] : [];
  return ids.map(id => findCkItemById(d, id)).filter(Boolean).map(it => ({
    text: [it.date, it.ref, it.desc].map(x => String(x || "").trim()).filter(Boolean).join(" • ").slice(0, 110) || "Giao dịch CK",
    amount: Math.round(Number(it.amount) || 0)
  }));
}

export function buildStaffSlipData(dayNum, staffIdx) {
  const m = ensureMonth();
  const d = m.days[dayNum];
  const c = calcDay(dayNum);
  const st = getEffectiveStaffForDay(m, dayNum, staffIdx);
  const fullName = getStaffFullDisplayName(st, staffIdx);
  const cardItems = Array.isArray(d.cardItems) ? d.cardItems : [];
  const cardKeySet = new Set(CARD_RULES.map(r => r.key));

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

  const dvItems = [];
  DV_ROWS.forEach(r => {
    const val = Math.round(Number(d.vals?.[r.key]?.[staffIdx]) || 0);
    if (val === 0) return;
    let details = [];
    if (r.key === "ck_dv") details = getStaffSlipCkLines(d, staffIdx);
    else if (cardKeySet.has(r.key)) details = getStaffSlipCardLines(d, r.key, staffIdx);
    else if (r.key === "dv098") details = getStaffSlipBccsLines(m, d, dayNum, staffIdx).filter(x => !x.bank);
    else if (r.key === "bank") details = getStaffSlipBccsLines(m, d, dayNum, staffIdx).filter(x => x.bank);
    let label = r.label;
    if (details.length > 1) label += ` (${details.length} khoản)`;
    dvItems.push({ key: r.key, label, sign: r.sign, amount: val, details });
  });

  const onlyNonZero = true; // phiếu NV chỉ in các mệnh giá có số tờ
  const denoms = [];
  let totalBills = 0;
  DENOMS.forEach((den, k) => {
    const qty = Math.max(0, parseInt(d.staffDenoms?.[staffIdx]?.[k], 10) || 0);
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
  const flatten = (arr) => {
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
        if (it.isSub) return `<tr class="ss-item-sub"><td></td><td style="text-align:right; font-weight:700; font-style:italic;">${escXml(it.label)}:</td><td style="text-align:right; font-weight:700; border-top:1px solid #64748b;">${fmt(it.amount)}</td></tr>`;
        stt++;
        return `<tr>
          <td style="text-align:center;">${stt}</td>
          <td style="text-align:left;">${escXml(it.label)}</td>
          <td style="text-align:right; font-weight:${it.key === "erp" ? "700" : "400"};">${fmt(it.amount)}</td>
        </tr>${(it.details || []).map(x => `<tr class="ss-detail-row"><td></td><td style="text-align:left; padding-left:14px; font-size:10px; color:#334155;">↳ ${escXml(x.text)}</td><td style="text-align:right; font-size:10px; color:#334155;">${fmt(x.amount)}</td></tr>`).join("")}`;
      }).join("")
    : `<tr><td colspan="3" style="text-align:center; font-style:italic; color:#475569;">Không có phát sinh Bán máy (ERP) trong ca</td></tr>`;

  stt = 0; // phần Dịch vụ đánh STT lại từ 1
  const dvRowsHtml = info.dvItems.length
    ? info.dvItems.map(it => {
        if (it.isSub) return `<tr class="ss-item-sub"><td></td><td style="text-align:right; font-weight:700; font-style:italic;">${escXml(it.label)}:</td><td style="text-align:right; font-weight:700; border-top:1px solid #64748b;">${fmt(it.amount)}</td></tr>`;
        stt++;
        return `<tr>
          <td style="text-align:center;">${stt}</td>
          <td style="text-align:left;">${escXml(it.label)}</td>
          <td style="text-align:right; font-weight:${it.key === "dv098" && !it.split ? "700" : "400"};">${fmt(it.amount)}</td>
        </tr>${(it.details || []).map(x => `<tr class="ss-detail-row"><td></td><td style="text-align:left; padding-left:14px; font-size:10px; color:#334155;">↳ ${escXml(x.text)}</td><td style="text-align:right; font-size:10px; color:#334155;">${fmt(x.amount)}</td></tr>`).join("")}`;
      }).join("")
    : `<tr><td colspan="3" style="text-align:center; font-style:italic; color:#475569;">Không có phát sinh Dịch vụ (DV 098) trong ca</td></tr>`;

  const denomRowsHtml = info.denoms.length
    ? info.denoms.map((row, idx) => `
        <tr class="${row.qty > 0 ? "ss-denom-active" : ""}">
          <td style="text-align:center;">${idx + 1}</td>
          <td style="text-align:right;">${fmt(row.denom)} đ</td>
          <td style="text-align:center;">${row.qty > 0 ? row.qty : ""}</td>
          <td style="text-align:right;">${row.qty > 0 ? fmt(row.subtotal) : ""}</td>
        </tr>
      `).join("")
    : `<tr><td colspan="4" style="text-align:center; font-style:italic;">Chưa nhập số lượng tờ mệnh giá</td></tr>`;

  const diffColor = info.staffDiff === 0 ? "#15803d" : (info.staffDiff > 0 ? "#047857" : "#b91c1c");
  const diffText = info.staffDiff === 0 ? "Khớp 0 đ" : (info.staffDiff > 0 ? `Thừa ${fmt(Math.abs(info.staffDiff))} đ` : `Thiếu ${fmt(Math.abs(info.staffDiff))} đ`);

  setHtml(box, `
    <div class="ss-head-row">
      <div style="display:flex; align-items:center; gap:8px;">
        <img class="ss-logo-img" src="${VIETTEL_LOGO_DATA_URI}" alt="Viettel Store" />
        <div style="font-size:11px; line-height:1.25;">
          <div style="font-weight:700;">SIÊU THỊ VIETTEL STORE HNI23</div>
          <div>282 Minh Khai, P. Tương Mai, Hà Nội</div>
        </div>
      </div>
      <div style="text-align:right; font-size:10.5px; line-height:1.25;">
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
          <th style="width:36px;">STT</th>
          <th>Hạng mục phát sinh</th>
          <th style="width:125px;">Số tiền (VNĐ)</th>
        </tr>
      </thead>
      <tbody>
        <tr class="ss-group-hdr"><td colspan="3">A. BÁN MÁY (ERP)</td></tr>
        ${bmRowsHtml}
        <tr class="ss-sub-tot">
          <td colspan="2" style="text-align:right;">Tiền mặt Bán máy (ERP) phải nộp:</td>
          <td style="text-align:right;">${fmt(info.bmCash)}</td>
        </tr>
        <tr class="ss-group-hdr"><td colspan="3">B. DỊCH VỤ (DV 098)</td></tr>
        ${dvRowsHtml}
        <tr class="ss-sub-tot">
          <td colspan="2" style="text-align:right;">Tiền mặt Dịch vụ (DV 098) phải nộp:</td>
          <td style="text-align:right;">${fmt(info.dvCash)}</td>
        </tr>
        <tr class="ss-grand-tot">
          <td colspan="2" style="text-align:right;">TỔNG TIỀN MẶT PHẢI NỘP (CHỐT CA):</td>
          <td style="text-align:right;">${fmt(info.staffChot)} đ</td>
        </tr>
      </tbody>
    </table>

    <div class="ss-sec-heading">II. BẢNG KÊ MỆNH GIÁ &amp; SỐ LƯỢNG TIỀN MẶT BÀN GIAO</div>
    <table class="ss-table">
      <thead>
        <tr>
          <th style="width:36px;">STT</th>
          <th style="width:110px;">Mệnh giá</th>
          <th style="width:76px;">Số lượng tờ</th>
          <th>Thành tiền (VNĐ)</th>
        </tr>
      </thead>
      <tbody>
        ${denomRowsHtml}
        <tr class="ss-grand-tot">
          <td colspan="2" style="text-align:center;">TỔNG BÀN GIAO</td>
          <td style="text-align:center;">${info.totalBills} tờ</td>
          <td style="text-align:right;">${fmt(info.staffNop)} đ</td>
        </tr>
      </tbody>
    </table>
    <div style="font-size:11px; margin:3px 0 6px; font-style:italic;">
      <strong>Bằng chữ:</strong> ${escXml(info.amountWords)}
    </div>

    <div class="ss-summary-strip">
      <div class="ss-sum-cell">
        <div class="ss-sum-lbl">Phải nộp (Chốt ca)</div>
        <div class="ss-sum-val">${fmt(info.staffChot)} đ</div>
      </div>
      <div class="ss-sum-cell">
        <div class="ss-sum-lbl">Tiền mặt bàn giao</div>
        <div class="ss-sum-val" style="color:#1d4ed8;">${fmt(info.staffNop)} đ</div>
      </div>
      <div class="ss-sum-cell">
        <div class="ss-sum-lbl">Chênh lệch</div>
        <div class="ss-sum-val" style="color:${diffColor};">${escXml(diffText)}</div>
      </div>
    </div>

    ${info.slipNote ? `<div style="font-size:11px; margin-top:4px;"><strong>Ghi chú:</strong> ${escXml(info.slipNote)}</div>` : ""}

    <div class="ss-sign-grid">
      <div>
        <div style="font-weight:700;">NHÂN VIÊN BÀN GIAO</div>
        <div style="font-style:italic; font-size:10.5px;">(Ký, ghi rõ họ tên)</div>
        <div class="ss-sign-space"></div>
        <div style="font-weight:700;">${escXml(info.fullName)}</div>
      </div>
      <div>
        <div style="font-weight:700;">QUẢN LÝ CA NHẬN TIỀN</div>
        <div style="font-style:italic; font-size:10.5px;">(Ký, ghi rõ họ tên)</div>
        <div class="ss-sign-space"></div>
        <div style="font-weight:700;">${escXml(info.managerName || "")}</div>
      </div>
    </div>
  `);
}

export function staffSlipMissingFields() {
  const miss = [];
  if (!(document.getElementById("ssShiftSel")?.value)) miss.push("Ca làm việc");
  if (!getSelectedStaffSlipManager()) miss.push("Quản lý nhận tiền");
  return miss;
}
export function blockStaffSlipIfMissing() {
  const miss = staffSlipMissingFields();
  if (!miss.length) return false;
  uiAlert(`⚠️ Bạn chưa chọn ${miss.join(" và ")}.\nKhông thể in phiếu — hãy chọn ở phía trên phiếu rồi bấm In lại.`).then(() => {
    const el = document.getElementById(miss[0] === "Ca làm việc" ? "ssShiftSel" : (document.getElementById("ssManagerSel")?.value === "__CUSTOM__" ? "ssManagerCustom" : "ssManagerSel"));
    if (el) { el.classList.add("ss-required-miss"); setTimeout(() => el.classList.remove("ss-required-miss"), 2500); try { el.focus(); } catch (e) { swallow(e, "01-staff-slip-print:489"); } }
  });
  return true;
}
export function printStaffSlipSheet() {
  if (!activeStaffSlipCtx) return;
  if (blockStaffSlipIfMissing()) return false; // V8.2.2
  const snapDay = activeStaffSlipCtx.dayNum;
  const snapSlot = activeStaffSlipCtx.staffIdx;
  let postPrintFn = null;
  if (typeof staffSlipAfterPrint === "function") {
    postPrintFn = staffSlipAfterPrint;
    setStaffSlipAfterPrint(null);
    setStaffSlipOnClose(null);
  } else if (
    typeof isPinnedPersonalStaffAccount === "function"
    && isPinnedPersonalStaffAccount()
    && typeof isStaffSlotSoftLocked === "function"
    && isStaffSlotSoftLocked(snapDay, snapSlot)
  ) {
    postPrintFn = () => {
      const nm = getDayStaffName(ensureMonth(), snapDay, snapSlot);
      try { if (activeStaffSlipCtx) closeStaffSlipModal(); } catch (e) { swallow(e, "01-staff-slip-print:511"); }
      if (typeof autoSignOutPersonalStaffAfterPrint === "function") autoSignOutPersonalStaffAfterPrint(nm);
    };
  }
  closeFeatureMenu();
  closeDayActionMenus();
  document.body.classList.remove("printing-handover");
  const mcm = document.getElementById("monthSettingsModal");
  if (mcm && mcm.classList.contains("open")) closeMonthSettingsModal();
  const spb = document.getElementById("staffPopupBackdrop");
  if (spb && spb.classList.contains("open")) closeStaffSettingsPopup();
  const sumb = document.getElementById("summaryPopupBackdrop");
  if (sumb && sumb.classList.contains("open")) closeSummaryPopup();
  const hom = document.getElementById("handoverModal");
  if (hom && hom.classList.contains("open")) closeHandoverModal();
  closeChunkModal("reports", "closeBccsCcqModal", "bccsCcqModal");

  renderStaffSlipPreview();
  let styleEl = document.getElementById("dynamic-print-page-style");
  if (!styleEl) {
    styleEl = document.createElement("style");
    styleEl.id = "dynamic-print-page-style";
    document.head.appendChild(styleEl);
  }
  styleEl.textContent = "@media print { @page { size: A5 portrait; margin: 6mm; } }";
  document.body.classList.add("printing-staff-slip");
  if (postPrintFn) {
    let printHandled = false;
    let fbTimer = null;
    const runPostPrint = () => {
      if (printHandled) return;
      printHandled = true;
      window.removeEventListener("afterprint", onAfterPrint);
      if (fbTimer) { clearTimeout(fbTimer); fbTimer = null; }
      setTimeout(() => { try { postPrintFn(); } catch (e) { console.error(e); } }, 150);
    };
    const onAfterPrint = () => runPostPrint();
    window.addEventListener("afterprint", onAfterPrint);
    hniRequestPrint();
    const schedulePostPrintFallback = (delayMs) => {
      fbTimer = setTimeout(() => {
        if (printHandled) return;
        const inPrintMedia = !!(window.matchMedia && window.matchMedia("print").matches);
        if (inPrintMedia) {
          schedulePostPrintFallback(800);
          return;
        }
        document.body.classList.remove("printing-staff-slip");
        runPostPrint();
      }, delayMs);
    };
    schedulePostPrintFallback(900);
  } else {
    hniRequestPrint();
  }
}

export function exportStaffSlipExcel() {
  if (!activeStaffSlipCtx) return;
  if (blockStaffSlipIfMissing()) return; // V8.2.2
  const { dayNum, staffIdx } = activeStaffSlipCtx;
  const info = buildStaffSlipData(dayNum, staffIdx);
  const dateTag = `${currentYear}-${String(currentMonth).padStart(2, "0")}-${String(dayNum).padStart(2, "0")}`;
  const nameTag = stripAccentsVN(info.staffName || "NV").replace(/[^a-z0-9]+/g, "_").replace(/^_|_$/g, "").toUpperCase() || "NV";

  let rowsXml = "";
  let stt = 0;
  rowsXml += `<Row><Cell ss:MergeAcross="3" ss:StyleID="Title"><Data ss:Type="String">PHIẾU CHỐT TIỀN &amp; BÀN GIAO CA CÁ NHÂN — VIETTEL STORE HNI23</Data></Cell></Row>`;
  rowsXml += `<Row><Cell ss:MergeAcross="3" ss:StyleID="Sub"><Data ss:Type="String">Ngày ${escXml(info.dateStr)} (${escXml(info.dowText)}) • ${escXml(info.shiftLabel)}</Data></Cell></Row>`;
  rowsXml += `<Row>${xmlCell("Nhân viên:", "String", "B")}${xmlCell(info.fullName, "String", "B")}${xmlCell("Mã NV ERP:", "String", "B")}${xmlCell(info.erpCode || "—")}</Row>`;
  rowsXml += `<Row>${xmlCell("Quản lý ca nhận:", "String", "B")}${xmlCell(info.managerName || "")}${xmlCell("Ghi chú:", "String", "B")}${xmlCell(info.slipNote || "")}</Row>`;
  rowsXml += `<Row></Row>`;

  rowsXml += `<Row>${xmlCell("I. CÁC MỤC PHÁT SINH TRONG CA", "String", "Sec")}${xmlCell("", "String", "Sec")}${xmlCell("", "String", "Sec")}${xmlCell("", "String", "Sec")}</Row>`;
  rowsXml += `<Row>${xmlCell("STT", "String", "H")}${xmlCell("Hạng mục phát sinh", "String", "H")}${xmlCell("", "String", "H")}${xmlCell("Số tiền (VNĐ)", "String", "H")}</Row>`;
  info.bmItems.forEach(it => {
    if (it.isSub) { rowsXml += `<Row>${xmlCell("", "String", "SubRow")}${xmlCell(it.label, "String", "SubRow")}${xmlCell("", "String", "SubRow")}${xmlCell(it.amount, "Number", "SubN")}</Row>`; return; }
    stt++;
    rowsXml += `<Row>${xmlCell(stt, "Number", "C")}${xmlCell(it.label)}${xmlCell("", "String", "C")}${xmlCell(it.amount, "Number", "N")}</Row>`;
    (it.details || []).forEach(x => { rowsXml += `<Row>${xmlCell("", "String", "C")}${xmlCell("   ↳ " + x.text)}${xmlCell("", "String", "C")}${xmlCell(x.amount, "Number", "N")}</Row>`; });
  });
  rowsXml += `<Row>${xmlCell("", "String", "SubRow")}${xmlCell("Tiền mặt Bán máy (ERP) phải nộp", "String", "SubRow")}${xmlCell("", "String", "SubRow")}${xmlCell(info.bmCash, "Number", "SubN")}</Row>`;
  stt = 0; // V7.1.1
  info.dvItems.forEach(it => {
    if (it.isSub) { rowsXml += `<Row>${xmlCell("", "String", "SubRow")}${xmlCell(it.label, "String", "SubRow")}${xmlCell("", "String", "SubRow")}${xmlCell(it.amount, "Number", "SubN")}</Row>`; return; }
    stt++;
    rowsXml += `<Row>${xmlCell(stt, "Number", "C")}${xmlCell(it.label)}${xmlCell("", "String", "C")}${xmlCell(it.amount, "Number", "N")}</Row>`;
    (it.details || []).forEach(x => { rowsXml += `<Row>${xmlCell("", "String", "C")}${xmlCell("   ↳ " + x.text)}${xmlCell("", "String", "C")}${xmlCell(x.amount, "Number", "N")}</Row>`; });
  });
  rowsXml += `<Row>${xmlCell("", "String", "SubRow")}${xmlCell("Tiền mặt Dịch vụ (DV 098) phải nộp", "String", "SubRow")}${xmlCell("", "String", "SubRow")}${xmlCell(info.dvCash, "Number", "SubN")}</Row>`;
  rowsXml += `<Row>${xmlCell("", "String", "Tot")}${xmlCell("TỔNG TIỀN MẶT PHẢI NỘP (CHỐT CA)", "String", "Tot")}${xmlCell("", "String", "Tot")}${xmlCell(info.staffChot, "Number", "TotN")}</Row>`;
  rowsXml += `<Row></Row>`;

  rowsXml += `<Row>${xmlCell("II. BẢNG KÊ MỆNH GIÁ & SỐ LƯỢNG TIỀN MẶT BÀN GIAO", "String", "Sec")}${xmlCell("", "String", "Sec")}${xmlCell("", "String", "Sec")}${xmlCell("", "String", "Sec")}</Row>`;
  rowsXml += `<Row>${xmlCell("STT", "String", "H")}${xmlCell("Mệnh giá (VNĐ)", "String", "H")}${xmlCell("Số lượng tờ", "String", "H")}${xmlCell("Thành tiền (VNĐ)", "String", "H")}</Row>`;
  info.denoms.forEach((row, idx) => {
    rowsXml += `<Row>${xmlCell(idx + 1, "Number", "C")}${xmlCell(row.denom, "Number", "N")}${xmlCell(row.qty, "Number", "C")}${xmlCell(row.subtotal, "Number", "N")}</Row>`;
  });
  rowsXml += `<Row>${xmlCell("", "String", "Tot")}${xmlCell("TỔNG TIỀN MẶT BÀN GIAO", "String", "Tot")}${xmlCell(info.totalBills, "Number", "TotC")}${xmlCell(info.staffNop, "Number", "TotN")}</Row>`;
  rowsXml += `<Row>${xmlCell("Bằng chữ:", "String", "B")}<Cell ss:MergeAcross="2"><Data ss:Type="String">${escXml(info.amountWords)}</Data></Cell></Row>`;
  rowsXml += `<Row>${xmlCell("CHÊNH LỆCH (THỪA / THIẾU):", "String", "B")}${xmlCell("", "String", "B")}${xmlCell("", "String", "B")}${xmlCell(info.staffDiff, "Number", info.staffDiff >= 0 ? "OkN" : "ErrN")}</Row>`;

  const xml = `<?xml version="1.0" encoding="UTF-8"?>
<?mso-application progid="Excel.Sheet"?>
<Workbook xmlns="urn:schemas-microsoft-com:office:spreadsheet" xmlns:ss="urn:schemas-microsoft-com:office:spreadsheet">
 <Styles>
  <Style ss:ID="Title"><Font ss:Bold="1" ss:Size="13"/><Alignment ss:Horizontal="Center"/></Style>
  <Style ss:ID="Sub"><Font ss:Italic="1" ss:Size="10"/><Alignment ss:Horizontal="Center"/></Style>
  <Style ss:ID="B"><Font ss:Bold="1"/></Style>
  <Style ss:ID="Sec"><Font ss:Bold="1" ss:Color="#1E3A8A"/><Interior ss:Color="#DBEAFE" ss:Pattern="Solid"/></Style>
  <Style ss:ID="H"><Font ss:Bold="1"/><Interior ss:Color="#E2E8F0" ss:Pattern="Solid"/><Alignment ss:Horizontal="Center"/></Style>
  <Style ss:ID="C"><Alignment ss:Horizontal="Center"/></Style>
  <Style ss:ID="N"><NumberFormat ss:Format="#,##0"/></Style>
  <Style ss:ID="SubRow"><Font ss:Bold="1"/><Interior ss:Color="#F8FAFC" ss:Pattern="Solid"/></Style>
  <Style ss:ID="SubN"><Font ss:Bold="1"/><Interior ss:Color="#F8FAFC" ss:Pattern="Solid"/><NumberFormat ss:Format="#,##0"/></Style>
  <Style ss:ID="Tot"><Font ss:Bold="1"/><Interior ss:Color="#DBEAFE" ss:Pattern="Solid"/></Style>
  <Style ss:ID="TotC"><Font ss:Bold="1"/><Interior ss:Color="#DBEAFE" ss:Pattern="Solid"/><Alignment ss:Horizontal="Center"/></Style>
  <Style ss:ID="TotN"><Font ss:Bold="1"/><Interior ss:Color="#DBEAFE" ss:Pattern="Solid"/><NumberFormat ss:Format="#,##0"/></Style>
  <Style ss:ID="OkN"><Font ss:Bold="1" ss:Color="#15803D"/><Interior ss:Color="#DCFCE7" ss:Pattern="Solid"/><NumberFormat ss:Format="#,##0"/></Style>
  <Style ss:ID="ErrN"><Font ss:Bold="1" ss:Color="#B91C1C"/><Interior ss:Color="#FEE2E2" ss:Pattern="Solid"/><NumberFormat ss:Format="#,##0"/></Style>
 </Styles>
 <Worksheet ss:Name="Phieu_NV">
  <Table>
   <Column ss:Width="42"/>
   <Column ss:Width="215"/>
   <Column ss:Width="85"/>
   <Column ss:Width="120"/>
   ${rowsXml}
  </Table>
 </Worksheet>
</Workbook>`;

  const fileName = `Phieu_Chot_Tien_${nameTag}_${dateTag}.xls`;
  const content = "\uFEFF" + xml;
  if (syncedDirHandle) {
    writeTextToSyncedFolder(fileName, content)
      .then(() => uiAlert(`Đã xuất Phiếu chốt tiền cá nhân vào thư mục [${syncedDirHandle.name}]:\n${fileName}`))
      .catch(() => downloadBlobFile(content, fileName, "application/vnd.ms-excel;charset=utf-8"));
  } else {
    downloadBlobFile(content, fileName, "application/vnd.ms-excel;charset=utf-8");
  }
}
