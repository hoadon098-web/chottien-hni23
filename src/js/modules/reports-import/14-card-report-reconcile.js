import { getMonthKey } from "../core/01-core-dialogs-state.js";
import { ensureMonth } from "../core/02-month-day-calc.js";
import { CARD_RULES } from "../pure/app-constants.js";
import { blockIfStaffCloudAccount } from "../undo-auth-admin/07-act-as-staff.js";
import { escXml, showQuickToast } from "../core/ui-toast.js";
import { flushActiveInputBeforeAction } from "../print-export-storage/07-folder-sync-portable.js";
import { cardRecData, setCardRecData } from "../state/reports-import.js";
import { clampMoneyInt } from "../pure/data-sanitize.js";
import { currentMonth, currentYear } from "../state/core.js";
import { fmt, fmtSigned } from "../pure/format-vn.js";
import { getDayStaffName } from "../pure/day-staff.js";
import { getPendingCardClaimState } from "./00-reports-core-helpers.js";
import { matchStaffIndex } from "./05-staff-matching.js";
import { normalizeStr, parseNumberVN, splitReportLine, stripAccentsVN } from "../pure/report-text.js";
import { parseBankTxDateTime } from "./13-bank-deposit-reconcile.js";
import { readReportFileToText } from "./03-smart-import.js";
import { setHtml } from "../core/safe-html.js";
import { uiAlert } from "../core/ui-dialogs.js";
import { swallow } from "../core/diag.js";

// ===== ĐỐI CHIẾU BÁO CÁO THANH TOÁN THẺ (file "BÁO CÁO THANH TOÁN THẺ" nhiều ngày ↔ số thẻ đã nhập từng ngày) =====
// • Quản lý nạp 1 hoặc nhiều file báo cáo thẻ (xuất cả tháng / nhiều ngày cũng được).
// • So từng ngày: tổng từng loại thẻ (12 nhóm) và tổng thẻ từng nhân viên (theo cột THU NGÂN) với số đã nhập trong app.
// • Ngày đã nạp chi tiết khoản thẻ (cardItems) -> chỉ ra từng giao dịch có trong báo cáo mà app chưa có và ngược lại.
// • Chỉ đọc để đối chiếu: KHÔNG ghi gì vào dữ liệu ngày. Dữ liệu file giữ trong phiên làm việc (tải lại trang thì nạp lại file).

export const cardRecFilter = { status: "all", from: 1, to: 31, view: "case" };

export const CARD_REC_STATUS = {
  ok: { ico: "✅", txt: "Khớp", cls: "#15803d", bg: "#f0fdf4" },
  staff: { ico: "🔀", txt: "Tổng khớp, lệch người nhập", cls: "#1d4ed8", bg: "#eff6ff" },
  diff: { ico: "⚠️", txt: "Lệch số tiền", cls: "#b45309", bg: "#fffbeb" },
  missing: { ico: "🚨", txt: "App chưa nhập thẻ", cls: "#b91c1c", bg: "#fef2f2" },
  extra: { ico: "❓", txt: "Báo cáo không có thẻ", cls: "#b91c1c", bg: "#fef2f2" }
};

export function cardRecRuleKeyOf(label) {
  const v = normalizeStr(label);
  if (!v) return "";
  const exact = CARD_RULES.find(r => normalizeStr(r.label) === v || r.keywords.some(kw => normalizeStr(kw) === v));
  if (exact) return exact.key;
  const matchers = [];
  CARD_RULES.forEach(r => r.keywords.forEach(kw => matchers.push({ key: r.key, kw: normalizeStr(kw) })));
  matchers.sort((a, b) => b.kw.length - a.kw.length);
  const hit = matchers.find(x => x.kw && v.includes(x.kw));
  return hit ? hit.key : "";
}
export function cardRecLabel(key) {
  const r = CARD_RULES.find(x => x.key === key);
  return r ? r.label : key;
}
export function cardRecNormRef(s) {
  return stripAccentsVN(String(s || "")).replace(/[^a-z0-9]/g, "");
}

// Đọc 1 file báo cáo thanh toán thẻ (nhiều ngày) -> danh sách giao dịch.
export function parseCardPaymentReportMulti(lines, fileName) {
  const src = Array.isArray(lines) ? lines : [];
  let hdr = -1;
  const col = { ngay: -1, maPhieu: -1, thuNgan: -1, khach: -1, hd: -1, loai: -1, thu: -1, chi: -1 };
  for (let li = 0; li < Math.min(src.length, 60); li++) {
    const cols = splitReportLine(src[li]).map(c => stripAccentsVN(c).replace(/\s+/g, " ").trim());
    const iLoai = cols.findIndex(c => c === "loai the");
    const iNgay = cols.findIndex(c => c === "ngay" || c === "ngay giao dich");
    if (iLoai < 0 || iNgay < 0) continue;
    hdr = li;
    col.ngay = iNgay;
    col.loai = iLoai;
    col.maPhieu = cols.findIndex(c => c === "ma phieu");
    col.thuNgan = cols.findIndex(c => c === "thu ngan" || c === "nhan vien");
    col.khach = cols.findIndex(c => c === "khach hang");
    col.hd = cols.findIndex(c => c.includes("hd ca the") || c.includes("hoa don ca the"));
    col.thu = cols.findIndex(c => c === "tien thu");
    col.chi = cols.findIndex(c => c === "tien chi");
    if (col.thu < 0) col.thu = cols.findIndex(c => c === "so tien");
    break;
  }
  if (hdr < 0 || col.thu < 0) {
    return { ok: false, error: "Không thấy dòng tiêu đề NGÀY / LOẠI THẺ / TIỀN THU — đây có phải file \"Báo cáo thanh toán thẻ\" không?" };
  }
  const rows = [];
  let fileTotal = null;
  for (let li = hdr + 1; li < src.length; li++) {
    const cols = splitReportLine(src[li]);
    const c0 = stripAccentsVN(cols[0] || "").trim();
    if (c0.startsWith("tong cong")) {
      // Tổng cộng = TIỀN THU − |TIỀN CHI| (cùng cách tính tiền ròng từng dòng giao dịch bên dưới).
      const v = parseNumberVN(cols[col.thu]);
      const vChi = col.chi >= 0 ? parseNumberVN(cols[col.chi]) : NaN;
      if (!isNaN(v) || !isNaN(vChi)) fileTotal = clampMoneyInt((isNaN(v) ? 0 : v) - (isNaN(vChi) ? 0 : Math.abs(vChi)));
      continue;
    }
    const dt = parseBankTxDateTime(cols[col.ngay]);
    if (!dt) continue;
    const thu = parseNumberVN(cols[col.thu]);
    const chi = col.chi >= 0 ? parseNumberVN(cols[col.chi]) : NaN;
    const amt = Math.round((isNaN(thu) ? 0 : thu) - (isNaN(chi) ? 0 : Math.abs(chi)));
    if (!amt) continue;
    const typeLabel = String(cols[col.loai] || "").trim().replace(/\s+/g, " ");
    const cashier = col.thuNgan >= 0 ? String(cols[col.thuNgan] || "").trim().replace(/\s+/g, " ") : "";
    const cm = cashier.match(/^(\d{3,10})\s*-\s*(.+)$/);
    rows.push({
      y: dt.y, mo: dt.mo, d: dt.d,
      maPhieu: col.maPhieu >= 0 ? String(cols[col.maPhieu] || "").trim() : "",
      hd: col.hd >= 0 ? String(cols[col.hd] || "").trim() : "",
      cust: col.khach >= 0 ? String(cols[col.khach] || "").trim().slice(0, 60) : "",
      cashier, cashierCode: cm ? cm[1] : "", cashierName: cm ? cm[2].trim() : cashier,
      typeLabel, key: cardRecRuleKeyOf(typeLabel), amt
    });
  }
  if (!rows.length) return { ok: false, error: "File không có giao dịch thẻ nào." };
  return { ok: true, fileName: String(fileName || ""), rows, fileTotal };
}

// Gộp các file đã đọc (bỏ dòng trùng khi nạp lại cùng file / 2 file chồng ngày) và giữ dòng của tháng year/month.
export function buildCardRecData(parsedFiles, year, month) {
  const seen = new Set();
  const rows = [];
  let otherMonth = 0;
  const files = [];
  const validFiles = (parsedFiles || []).filter(pf => pf && pf.ok);
  const hasAnyFileTotal = validFiles.some(pf => Number.isFinite(pf.fileTotal));
  let fileTotal = hasAnyFileTotal ? 0 : null;
  validFiles.forEach(pf => {
    files.push(pf.fileName);
    const dupInFile = {};
    let pfRetainedCount = 0;
    let pfRetainedAmt = 0;
    let pfDupAmt = 0;
    let pfOtherMonthAmt = 0;
    pf.rows.forEach(r => {
      if (r.y !== year || r.mo !== month) {
        otherMonth++;
        pfOtherMonthAmt += r.amt;
        return;
      }
      const cashierKey = cardRecNormRef(r.cashierCode || r.cashier || r.cashierName);
      const custKey = cardRecNormRef(r.cust);
      const base = [r.d, cardRecNormRef(r.maPhieu), cardRecNormRef(r.hd), cashierKey, custKey, r.typeLabel, r.amt].join("|");
      const n = (dupInFile[base] = (dupInFile[base] || 0) + 1);
      const k = `${base}#${n}`;
      if (seen.has(k)) {
        pfDupAmt += r.amt;
        return;
      }
      seen.add(k);
      rows.push(r);
      pfRetainedCount++;
      pfRetainedAmt += r.amt;
    });
    if (pfRetainedCount > 0 && fileTotal !== null) {
      if (Number.isFinite(pf.fileTotal)) {
        fileTotal += pf.fileTotal - pfDupAmt - pfOtherMonthAmt;
      } else if (hasAnyFileTotal) {
        fileTotal += pfRetainedAmt;
      }
    }
  });
  if (fileTotal !== null) fileTotal = clampMoneyInt(fileTotal);
  const unknownTypes = {};
  rows.forEach(r => { if (!r.key) unknownTypes[r.typeLabel || "(trống)"] = (unknownTypes[r.typeLabel || "(trống)"] || 0) + r.amt; });
  return { files, y: year, mo: month, rows, otherMonth, unknownTypes, fileTotal };
}

// So báo cáo với dữ liệu tháng m. Trả về từng ngày (trong khoảng ngày của báo cáo) + tổng.
export function reconcileCardReport(data, m, opts) {
  const o = opts || {};
  const out = { rows: [], totals: { rep: 0, app: 0 }, counts: { ok: 0, staff: 0, diff: 0, missing: 0, extra: 0 }, cases: [], txCases: [], minD: 0, maxD: 0 };
  if (!data || !data.rows || !data.rows.length) return out;
  const keys = CARD_RULES.map(r => r.key);
  const byDay = {};
  data.rows.forEach(r => { (byDay[r.d] = byDay[r.d] || []).push(r); });
  const days = Object.keys(byDay).map(Number);
  const minD = Math.min(...days);
  const maxD = Math.min(o.daysInMonth || 31, Math.max(...days));
  out.minD = minD; out.maxD = maxD;
  const staffNameOf = (day, s) => {
    try { return getDayStaffName(m, day, s) || `NV ${s + 1}`; } catch { return `NV ${s + 1}`; }
  };
  for (let day = minD; day <= maxD; day++) {
    const rep = byDay[day] || [];
    const repSupported = rep.filter(r => !!r.key);
    const dRec = m && m.days ? m.days[day] : null;
    const d = (dRec && typeof dRec === "object") ? dRec : null;
    // Số trong app theo loại thẻ và theo nhân viên (có tính tạm khoản thẻ NV khác lên hộ đang chờ duyệt)
    let adj = {};
    try { adj = d ? (getPendingCardClaimState(d).adjVals || {}) : {}; } catch { adj = {}; }
    const appByKey = {}, appBySlot = Array(9).fill(0);
    keys.forEach(k => {
      appByKey[k] = 0;
      for (let s = 0; s < 9; s++) {
        const v = clampMoneyInt(d?.vals?.[k]?.[s]) + (adj[k] ? clampMoneyInt(adj[k][s]) : 0);
        appByKey[k] += v;
        appBySlot[s] += v;
      }
    });
    const repByKey = {};
    keys.forEach(k => { repByKey[k] = 0; });
    const repStaff = {}; // slot hoặc "?tên" -> { name, amt, s }
    const repCell = {}; // "slot|key" -> { s, name, key, amt }
    repSupported.forEach(r => {
      repByKey[r.key] += r.amt;
      let s = -1;
      if (r.cashier && d) { try { s = matchStaffIndex(r.cashier, m, day); } catch { s = -1; } }
      const sk = s >= 0 ? String(s) : `?${r.cashierCode || r.cashierName}`;
      const nm = s >= 0 ? staffNameOf(day, s) : (r.cashierName || r.cashier || "Không rõ");
      if (!repStaff[sk]) repStaff[sk] = { s, name: nm, amt: 0 };
      repStaff[sk].amt += r.amt;
      r._slot = s;
      r._staffName = nm;
      const ck = `${sk}|${r.key}`;
      if (!repCell[ck]) repCell[ck] = { s, name: nm, key: r.key, amt: 0 };
      repCell[ck].amt += r.amt;
    });
    // Lệch chi tiết từng ô (nhân viên × loại thẻ)
    const cellDiffs = [];
    const cellSeen = new Set();
    Object.entries(repCell).forEach(([ck, x]) => {
      cellSeen.add(ck);
      let app = 0;
      if (x.s >= 0) app = clampMoneyInt(d?.vals?.[x.key]?.[x.s]) + (adj[x.key] ? clampMoneyInt(adj[x.key][x.s]) : 0);
      if (app !== x.amt) cellDiffs.push({ s: x.s, name: x.name, key: x.key, rep: x.amt, app, diff: app - x.amt });
    });
    keys.forEach(k => {
      for (let s = 0; s < 9; s++) {
        if (cellSeen.has(`${s}|${k}`)) continue;
        const app = clampMoneyInt(d?.vals?.[k]?.[s]) + (adj[k] ? clampMoneyInt(adj[k][s]) : 0);
        if (app) cellDiffs.push({ s, name: staffNameOf(day, s), key: k, rep: 0, app, diff: app });
      }
    });
    const repTotal = repSupported.reduce((a, r) => a + r.amt, 0);
    const appTotal = keys.reduce((a, k) => a + appByKey[k], 0);
    if (!repSupported.length && !appTotal) continue;
    const keyDiffs = keys.filter(k => repByKey[k] !== appByKey[k]).map(k => ({ key: k, label: cardRecLabel(k), rep: repByKey[k], app: appByKey[k], diff: appByKey[k] - repByKey[k] }));
    const staffDiffs = [];
    const slotsSeen = new Set();
    Object.values(repStaff).forEach(x => {
      if (x.s >= 0) slotsSeen.add(x.s);
      const app = x.s >= 0 ? appBySlot[x.s] : 0;
      if (app !== x.amt) staffDiffs.push({ s: x.s, name: x.name, rep: x.amt, app, diff: app - x.amt });
    });
    for (let s = 0; s < 9; s++) {
      if (!slotsSeen.has(s) && appBySlot[s]) staffDiffs.push({ s, name: staffNameOf(day, s), rep: 0, app: appBySlot[s], diff: appBySlot[s] });
    }
    // Từng giao dịch: chỉ khi ngày đã nạp chi tiết khoản thẻ
    let repOnly = null, appOnly = null;
    const items = d && Array.isArray(d.cardItems) ? d.cardItems.filter(it => it && it.key && clampMoneyInt(it.amount)) : [];
    if (items.length && (keyDiffs.length || staffDiffs.length)) {
      const used = new Set();
      const repLeft = [];
      const pass = (list, strict) => {
        const left = [];
        list.forEach(r => {
          const mp = cardRecNormRef(r.maPhieu);
          const idx = items.findIndex((it, i) => !used.has(i) && it.key === r.key && clampMoneyInt(it.amount) === r.amt
            && (!strict || (mp && cardRecNormRef(it.detail).includes(mp))));
          if (idx >= 0) used.add(idx); else left.push(r);
        });
        return left;
      };
      repLeft.push(...pass(pass(repSupported, true), false));
      repOnly = repLeft;
      appOnly = items.filter((_, i) => !used.has(i)).map(it => ({ key: it.key, amt: clampMoneyInt(it.amount), detail: String(it.detail || ""), s: Number(it.staffIdx) }));
    }
    let st;
    if (!keyDiffs.length) st = staffDiffs.length ? "staff" : "ok";
    else if (!appTotal && repTotal) st = "missing";
    else if (appTotal && !repSupported.length) st = "extra";
    else st = "diff";
    out.counts[st]++;
    out.totals.rep += repTotal;
    out.totals.app += appTotal;
    const dayRow = { day, st, rep: repTotal, app: appTotal, diff: appTotal - repTotal, count: repSupported.length, keyDiffs, staffDiffs, cellDiffs, repOnly, appOnly, hasItems: items.length > 0 };
    out.rows.push(dayRow);
    // Chia từng chỗ lệch vào trường hợp kiểm tra: lệch ở khoản nào, ngày nào, của ai
    const keyDiffSet = new Set(keyDiffs.map(x => x.key));
    cellDiffs.forEach(c => {
      let kind;
      if (c.s < 0) kind = "unknownStaff";
      else if (!appTotal && repTotal) kind = "notEntered";
      else if (!keyDiffSet.has(c.key)) kind = "wrongStaff";
      else if (!c.rep) kind = "appOnly";
      else if (!c.app) kind = "staffMissing";
      else kind = "amount";
      out.cases.push({ kind, day, s: c.s, name: c.name, key: c.key, label: cardRecLabel(c.key), rep: c.rep, app: c.app, diff: c.diff });
    });
    (repOnly || []).forEach(x => out.txCases.push({ kind: "txMissing", day, name: x._staffName || x.cashierName, label: x.typeLabel, amt: x.amt, ref: [x.maPhieu, x.hd].filter(Boolean).join(" • "), cust: x.cust }));
    (appOnly || []).forEach(x => {
      let nm = "";
      if (Number.isInteger(x.s) && x.s >= 0) nm = staffNameOf(day, x.s);
      out.txCases.push({ kind: "txExtra", day, name: nm, label: cardRecLabel(x.key), amt: x.amt, ref: x.detail.split("|").slice(1, 2).join("").trim(), cust: "" });
    });
  }
  return out;
}

// Trường hợp kiểm tra (thứ tự hiển thị)
export const CARD_REC_CASES = [
  { kind: "notEntered", ico: "🚨", title: "Ngày chưa nhập số thẻ", hint: "Báo cáo có thẻ nhưng ngày đó trong app chưa nhập khoản thẻ nào." },
  { kind: "staffMissing", ico: "🚨", title: "Nhân viên có thẻ trong báo cáo nhưng app chưa nhập", hint: "Thu ngân có giao dịch loại thẻ này, app của người đó đang để 0." },
  { kind: "amount", ico: "⚠️", title: "Nhập sai số tiền", hint: "Cùng nhân viên, cùng loại thẻ nhưng số app khác báo cáo." },
  { kind: "appOnly", ico: "❓", title: "App có nhưng báo cáo không có", hint: "App nhập thẻ cho nhân viên / loại thẻ mà báo cáo không có giao dịch nào (nhập nhầm loại thẻ, nhập thừa hoặc nhập trùng)." },
  { kind: "wrongStaff", ico: "🔀", title: "Tổng loại thẻ khớp nhưng ghi nhầm người", hint: "Tổng của loại thẻ trong ngày đúng, nhưng chia cho nhân viên khác với cột THU NGÂN." },
  { kind: "unknownStaff", ico: "👤", title: "Thu ngân không có trong danh sách nhân viên của ngày", hint: "Kiểm tra mã ERP trong Nhân sự hoặc ca làm của ngày đó." }
];

export function computeCardReconcileForCurrentMonth() {
  if (!cardRecData || cardRecData.y !== currentYear || cardRecData.mo !== currentMonth) return reconcileCardReport(null);
  const dim = new Date(currentYear, currentMonth, 0).getDate();
  return reconcileCardReport(cardRecData, ensureMonth(), { daysInMonth: dim });
}

// ---------- Giao diện ----------
export function ensureCardReconcileModalEl() {
  let el = document.getElementById("cardReconcileModal");
  if (el) return el;
  el = document.createElement("div");
  el.className = "modal-backdrop no-print";
  el.id = "cardReconcileModal";
  el.addEventListener("click", e => { if (e.target === el) closeCardReconcileModal(); });
  setHtml(el, `
    <div class="modal" style="max-width:1000px; max-height:92vh; overflow-y:auto;">
      <div style="display:flex; justify-content:space-between; align-items:center; gap:8px; margin-bottom:8px; padding-bottom:8px; border-bottom:1px solid var(--border);">
        <h3 id="cardReconcileTitle" style="margin:0; color:#1d4ed8;">💳 Đối chiếu báo cáo thanh toán thẻ</h3>
        <button type="button" class="btn-white btn-sm" style="border:1px solid var(--border);" data-act-click="closeCardReconcileModal()">✕ Đóng</button>
      </div>
      <div id="cardReconcileBody"></div>
    </div>`);
  document.body.appendChild(el);
  return el;
}

export function openCardReconcileModal() {
  if (blockIfStaffCloudAccount("Đối chiếu báo cáo thanh toán thẻ")) return;
  flushActiveInputBeforeAction();
  const el = ensureCardReconcileModalEl();
  el.dataset.targetMk = getMonthKey();
  el.dataset.openSeq = String((parseInt(el.dataset.openSeq || "0", 10) || 0) + 1);
  const dim = new Date(currentYear, currentMonth, 0).getDate();
  cardRecFilter.from = 1; cardRecFilter.to = dim;
  renderCardReconcileBody();
  el.classList.add("open");
}
export function closeCardReconcileModal() {
  const el = document.getElementById("cardReconcileModal");
  if (el) {
    el.classList.remove("open");
    el.dataset.openSeq = String((parseInt(el.dataset.openSeq || "0", 10) || 0) + 1);
    el.dataset.targetMk = "";
  }
}

export function setCardRecFilter(field, val) {
  if (field === "status" && ["all", "issue", "ok"].includes(val)) cardRecFilter.status = val;
  else if (field === "view" && ["case", "day"].includes(val)) cardRecFilter.view = val;
  else if (field === "from" || field === "to") {
    const dim = new Date(currentYear, currentMonth, 0).getDate();
    cardRecFilter[field] = Math.max(1, Math.min(dim, parseInt(val, 10) || (field === "from" ? 1 : dim)));
  } else return;
  renderCardReconcileBody();
}

export function cardRecDetailHtml(r) {
  if (r.st === "ok") return "";
  const parts = [];
  if (r.keyDiffs.length) {
    parts.push(`<div><strong>Theo loại thẻ:</strong><ul style="margin:2px 0 4px 18px;">${r.keyDiffs.map(x =>
      `<li>${escXml(x.label)}: báo cáo <strong>${fmt(x.rep)}</strong> • app <strong>${fmt(x.app)}</strong> • <span style="color:#b45309;">chênh ${fmtSigned(x.diff)}</span></li>`).join("")}</ul></div>`);
  }
  if (r.cellDiffs && r.cellDiffs.length) {
    parts.push(`<div><strong>Theo nhân viên × loại thẻ:</strong><ul style="margin:2px 0 4px 18px;">${r.cellDiffs.map(x =>
      `<li>${escXml(x.name)}${x.s < 0 ? " <small>(không có trong danh sách NV của ngày)</small>" : ""} • ${escXml(cardRecLabel(x.key))}: báo cáo <strong>${fmt(x.rep)}</strong> • app <strong>${fmt(x.app)}</strong> • <span style="color:#b45309;">chênh ${fmtSigned(x.diff)}</span></li>`).join("")}</ul></div>`);
  }
  if (r.repOnly && r.repOnly.length) {
    parts.push(`<div><strong style="color:#b91c1c;">Có trong báo cáo, app chưa có (${r.repOnly.length}):</strong><ul style="margin:2px 0 4px 18px;">${r.repOnly.slice(0, 40).map(x =>
      `<li>${escXml(x.typeLabel)} • <strong>${fmt(x.amt)}</strong> • ${escXml(x.maPhieu)}${x.hd ? ` • ${escXml(x.hd)}` : ""} • ${escXml(x._staffName || x.cashierName)}${x.cust ? ` • ${escXml(x.cust)}` : ""}</li>`).join("")}</ul></div>`);
  }
  if (r.appOnly && r.appOnly.length) {
    parts.push(`<div><strong style="color:#b91c1c;">App có, báo cáo không có (${r.appOnly.length}):</strong><ul style="margin:2px 0 4px 18px;">${r.appOnly.slice(0, 40).map(x =>
      `<li>${escXml(cardRecLabel(x.key))} • <strong>${fmt(x.amt)}</strong> • <small>${escXml(x.detail.slice(0, 120))}</small></li>`).join("")}</ul></div>`);
  }
  if (!r.hasItems && r.app && r.st !== "staff") parts.push(`<div style="color:#64748b;">Ngày này nhập tay (chưa nạp chi tiết khoản thẻ) nên chỉ so được tổng.</div>`);
  return parts.length ? `<tr data-card-rec-detail="${r.day}"><td colspan="7" class="left" style="font-size:12.5px; background:#fff;">${parts.join("")}</td></tr>` : "";
}

export function cardRecCasesHtml(rec, lo, hi) {
  const inRange = x => x.day >= lo && x.day <= hi;
  const cases = rec.cases.filter(inRange);
  const tx = rec.txCases.filter(inRange);
  if (!cases.length && !tx.length) return `<div id="cardRecCases" style="margin-top:10px; padding:10px; border:1px solid #86efac; background:#f0fdf4; border-radius:8px; color:#15803d; font-weight:600;">✅ Không có chỗ lệch nào trong ngày ${lo} → ${hi}.</div>`;
  const openBtn = (day) => `<button type="button" class="btn-white btn-sm" style="border:1px solid var(--border);" data-act-click="closeCardReconcileModal(); switchTab('day-${day}')" title="Mở ngày ${day}">Mở</button>`;
  const blocks = CARD_REC_CASES.map(cd => {
    const list = cases.filter(x => x.kind === cd.kind).sort((a, b) => a.day - b.day || String(a.name).localeCompare(String(b.name)));
    if (!list.length) return "";
    const sum = list.reduce((a, x) => a + x.diff, 0);
    return `<div data-card-case="${cd.kind}" style="margin-top:10px;">
      <div style="font-weight:700;">${cd.ico} ${cd.title} (${list.length}) <small style="font-weight:400; color:#64748b;">— ${cd.hint}</small></div>
      <div style="overflow-x:auto;"><table style="margin-top:4px;">
        <thead><tr><th style="width:50px;">Ngày</th><th class="left">Nhân viên</th><th class="left">Loại thẻ</th><th style="width:120px;">Báo cáo</th><th style="width:120px;">App đã nhập</th><th style="width:110px;">Chênh (app − BC)</th><th style="width:56px;"></th></tr></thead>
        <tbody>${list.map(x => `<tr><td><strong>${x.day}</strong></td><td class="left">${escXml(x.name)}</td><td class="left">${escXml(x.label)}</td><td>${fmt(x.rep)}</td><td>${fmt(x.app)}</td><td style="color:#b45309; font-weight:700;">${fmtSigned(x.diff)}</td><td>${openBtn(x.day)}</td></tr>`).join("")}
        ${cd.kind !== "wrongStaff" ? `<tr><td colspan="5" class="left"><strong>Cộng</strong></td><td style="font-weight:700;">${fmtSigned(sum)}</td><td></td></tr>` : ""}</tbody>
      </table></div></div>`;
  }).join("");
  const txBlock = (kind, title, hint) => {
    const list = tx.filter(x => x.kind === kind);
    if (!list.length) return "";
    return `<div data-card-case="${kind}" style="margin-top:10px;">
      <div style="font-weight:700;">🧾 ${title} (${list.length}) <small style="font-weight:400; color:#64748b;">— ${hint}</small></div>
      <div style="overflow-x:auto;"><table style="margin-top:4px;">
        <thead><tr><th style="width:50px;">Ngày</th><th class="left">Nhân viên</th><th class="left">Loại thẻ</th><th style="width:120px;">Số tiền</th><th class="left">Mã phiếu / HĐ cà thẻ</th><th class="left">Khách</th><th style="width:56px;"></th></tr></thead>
        <tbody>${list.map(x => `<tr><td><strong>${x.day}</strong></td><td class="left">${escXml(x.name || "—")}</td><td class="left">${escXml(x.label)}</td><td>${fmt(x.amt)}</td><td class="left"><small>${escXml(x.ref)}</small></td><td class="left"><small>${escXml(x.cust || "")}</small></td><td>${openBtn(x.day)}</td></tr>`).join("")}</tbody>
      </table></div></div>`;
  };
  return `<div id="cardRecCases">${blocks}
    ${txBlock("txMissing", "Giao dịch có trong báo cáo, app chưa có", "chỉ với ngày đã nạp chi tiết khoản thẻ")}
    ${txBlock("txExtra", "Giao dịch app có, báo cáo không có", "chỉ với ngày đã nạp chi tiết khoản thẻ")}</div>`;
}

export function renderCardReconcileBody() {
  const box = document.getElementById("cardReconcileBody");
  if (!box) return;
  const ttl = document.getElementById("cardReconcileTitle");
  if (ttl) ttl.textContent = `💳 Đối chiếu báo cáo thanh toán thẻ — Tháng ${String(currentMonth).padStart(2, "0")}/${currentYear}`;
  const data = cardRecData;
  const sameMonth = !!(data && data.y === currentYear && data.mo === currentMonth);
  const rec = computeCardReconcileForCurrentMonth();
  const f = cardRecFilter;
  const lo = Math.min(f.from, f.to), hi = Math.max(f.from, f.to);
  const rows = rec.rows.filter(r => r.day >= lo && r.day <= hi && (f.status === "all" || (f.status === "ok" ? r.st === "ok" : r.st !== "ok")));

  let infoHtml;
  if (!data) {
    infoHtml = `<div style="margin:8px 0; padding:10px; background:#f8fafc; border:1px dashed #94a3b8; border-radius:8px; font-size:13px;">
      Tải file <strong>Báo cáo thanh toán thẻ</strong> của siêu thị (chọn nhiều ngày hoặc cả tháng) rồi chọn ở nút bên dưới.
      App so từng ngày với số thẻ đã nhập: tổng 12 loại thẻ, từng nhân viên, và từng giao dịch nếu ngày đó đã nạp chi tiết. App chỉ đọc để so, không sửa số đã nhập.</div>`;
  } else if (!sameMonth) {
    infoHtml = `<div style="margin:8px 0; padding:10px; background:#fffbeb; border:1px solid #fcd34d; border-radius:8px; font-size:13px;">
      File đã nạp là của tháng <strong>${String(data.mo).padStart(2, "0")}/${data.y}</strong>. Hãy chuyển sang tháng đó để xem đối chiếu, hoặc nạp file của tháng ${currentMonth}/${currentYear}.</div>`;
  } else {
    const t = rec.totals, c = rec.counts;
    const unk = Object.entries(data.unknownTypes || {});
    infoHtml = `
    <div class="summary-kpi-grid" style="margin-top:6px;">
      <div class="summary-kpi-item"><div class="sk-lbl">Ngày ${rec.minD} → ${rec.maxD}</div>
        <div style="font-size:12.5px; line-height:1.6;">Báo cáo: <strong>${fmt(t.rep)}</strong> đ (${data.rows.length} GD)<br>App đã nhập: <strong>${fmt(t.app)}</strong> đ<br>
        <span style="color:${t.app - t.rep === 0 ? "#15803d" : "#b45309"};">Chênh (app − báo cáo): <strong>${fmtSigned(t.app - t.rep)}</strong> đ</span></div></div>
      <div class="summary-kpi-item"><div class="sk-lbl">Trạng thái ngày</div>
        <div style="font-size:12.5px; line-height:1.6;">✅ Khớp: <strong>${c.ok}</strong><br>🔀 Lệch người nhập: <strong>${c.staff}</strong><br>⚠️ Lệch số tiền: <strong>${c.diff}</strong><br>🚨 Chưa nhập / không có: <strong>${c.missing + c.extra}</strong></div></div>
    </div>
    <div style="font-size:11.5px; color:#64748b; margin-top:4px;">File: ${escXml(data.files.join(", "))}${Number.isFinite(data.fileTotal) ? ` • Dòng Tổng cộng trong file: ${fmt(data.fileTotal)} đ` : ""}${data.otherMonth ? ` • bỏ qua ${data.otherMonth} GD khác tháng` : ""}</div>
    ${unk.length ? `<div style="margin-top:6px; padding:6px 8px; border:1px solid #fcd34d; background:#fffbeb; border-radius:6px; font-size:12.5px;">Loại thẻ không thuộc 12 nhóm của app (không tính vào so sánh): ${unk.map(([k, v]) => `${escXml(k)} ${fmt(v)} đ`).join(" • ")}</div>` : ""}`;
  }

  const tableHtml = sameMonth ? `
    <div class="msearch-toolbar" style="margin-top:10px; flex-wrap:wrap; gap:8px;">
      <label>Xem: <select style="width:auto;" data-act-change="setCardRecFilter('view', this.value)">
        <option value="case" ${f.view !== "day" ? "selected" : ""}>Theo trường hợp lệch</option>
        <option value="day" ${f.view === "day" ? "selected" : ""}>Theo từng ngày</option></select></label>
      ${f.view === "day" ? `<label>Trạng thái: <select style="width:auto;" data-act-change="setCardRecFilter('status', this.value)">
        <option value="all" ${f.status === "all" ? "selected" : ""}>Tất cả</option>
        <option value="issue" ${f.status === "issue" ? "selected" : ""}>Chỉ ngày lệch</option>
        <option value="ok" ${f.status === "ok" ? "selected" : ""}>Đã khớp</option></select></label>` : ""}
      <span>Ngày: <input type="number" aria-label="Từ ngày" min="1" max="31" value="${lo}" data-no-smart-zero="1" style="width:52px; min-width:52px; text-align:center;" data-act-change="setCardRecFilter('from', this.value)">
        – <input type="number" aria-label="Đến ngày" min="1" max="31" value="${hi}" data-no-smart-zero="1" style="width:52px; min-width:52px; text-align:center;" data-act-change="setCardRecFilter('to', this.value)"></span>
    </div>
    ${f.view !== "day" ? cardRecCasesHtml(rec, lo, hi) : `<div style="overflow-x:auto;">
    <table id="cardReconcileTable" style="margin-top:6px;">
      <thead><tr>
        <th style="width:60px;">Ngày</th><th style="width:70px;">Số GD</th><th style="width:130px;">Báo cáo thẻ</th><th style="width:130px;">App đã nhập</th>
        <th style="width:110px;">Chênh lệch</th><th class="left">Trạng thái</th><th style="width:60px;"></th>
      </tr></thead>
      <tbody>
        ${rows.length ? rows.map(r => {
          const s = CARD_REC_STATUS[r.st] || CARD_REC_STATUS.diff;
          return `<tr data-card-rec-st="${r.st}" style="background:${s.bg};">
            <td><strong>${r.day}</strong></td><td>${r.count}</td><td>${fmt(r.rep)}</td><td>${fmt(r.app)}</td>
            <td style="color:${r.diff ? "#b45309" : "inherit"}; font-weight:${r.diff ? 700 : 400};">${r.diff ? fmtSigned(r.diff) : "0"}</td>
            <td class="left" style="color:${s.cls}; font-weight:600;">${s.ico} ${s.txt}</td>
            <td><button type="button" class="btn-white btn-sm" style="border:1px solid var(--border);" data-act-click="closeCardReconcileModal(); switchTab('day-${r.day}')" title="Mở ngày ${r.day}">Mở</button></td>
          </tr>${cardRecDetailHtml(r)}`;
        }).join("") : `<tr><td colspan="7" style="color:#64748b;">Không có ngày nào khớp bộ lọc.</td></tr>`}
      </tbody>
    </table></div>`}` : "";

  setHtml(box, `
    <div style="display:flex; flex-wrap:wrap; gap:8px; align-items:center;">
      <label class="btn-blue btn-sm" style="cursor:pointer; display:inline-flex; align-items:center; gap:4px;">📂 Chọn file báo cáo thẻ (.xlsx)
        <input type="file" id="cardReconcileFileInput" multiple accept=".xlsx,.xls,.csv,.tsv,.txt,.html,.htm" style="display:none;" data-act-change="@reset handleCardReconcileFiles(this.files)"></label>
      ${data ? `<button type="button" class="btn-white btn-sm" style="border:1px solid var(--border);" data-act-click="clearCardRecData()">✕ Bỏ file đã nạp</button>` : ""}
      <small style="color:#64748b;">Chọn nhiều file cùng lúc được; giao dịch trùng giữa các file chỉ tính 1 lần.</small>
    </div>
    ${infoHtml}${tableHtml}`);
}

export async function handleCardReconcileFiles(fileList) {
  if (blockIfStaffCloudAccount("Nạp báo cáo thẻ để đối chiếu")) return;
  const files = Array.from(fileList || []).filter(Boolean);
  if (!files.length) return;
  const modalEl = document.getElementById("cardReconcileModal");
  const wasOpen = !!(modalEl && modalEl.classList.contains("open"));
  const targetMk = (modalEl && modalEl.dataset.targetMk) || getMonthKey();
  const openSeq = (modalEl && modalEl.dataset.openSeq) || "";
  if (getMonthKey() !== targetMk) { closeCardReconcileModal(); return; }
  const isStale = () => getMonthKey() !== targetMk || (wasOpen && (!modalEl || !modalEl.classList.contains("open") || modalEl.dataset.openSeq !== openSeq));
  const errs = [], parsed = [];
  for (const file of files) {
    if (isStale()) { if (getMonthKey() !== targetMk) closeCardReconcileModal(); return; }
    try {
      const text = await readReportFileToText(file);
      if (isStale()) { if (getMonthKey() !== targetMk) closeCardReconcileModal(); return; }
      const res = parseCardPaymentReportMulti(text.split(/\r\n?|\n/).filter(l => l.trim()), file.name || "file");
      if (!res.ok) { errs.push(`${file.name}: ${res.error}`); continue; }
      parsed.push(res);
    } catch (e) {
      if (isStale()) { if (getMonthKey() !== targetMk) closeCardReconcileModal(); return; }
      errs.push(`${file.name}: ${e && e.message ? e.message : e}`);
    }
  }
  if (isStale()) { if (getMonthKey() !== targetMk) closeCardReconcileModal(); return; }
  if (parsed.length) applyCardRecParsedFiles(parsed);
  renderCardReconcileBody();
  if (errs.length) uiAlert("Một số file không đọc được:\n\n" + errs.join("\n"));
}

// Chọn tháng theo file (tháng có nhiều giao dịch nhất), gộp với file đã nạp trước của cùng tháng.
export function applyCardRecParsedFiles(parsed) {
  const cnt = {};
  parsed.forEach(pf => pf.rows.forEach(r => { const k = `${r.y}-${r.mo}`; cnt[k] = (cnt[k] || 0) + 1; }));
  const best = Object.entries(cnt).sort((a, b) => b[1] - a[1])[0];
  if (!best) return;
  const [y, mo] = best[0].split("-").map(Number);
  const prev = (cardRecData && cardRecData.y === y && cardRecData.mo === mo && cardRecData._parsed) ? cardRecData._parsed : [];
  const all = [...prev, ...parsed];
  setCardRecData(buildCardRecData(all, y, mo));
  cardRecData._parsed = all;
  try { showQuickToast(`💳 Đã đọc ${cardRecData.rows.length} giao dịch thẻ tháng ${mo}/${y}`); } catch (e) { swallow(e, "14-card-report-reconcile:535"); }
}

// nút bỏ báo cáo Thẻ vừa đọc.
export function clearCardRecData() {
  setCardRecData(null);
  renderCardReconcileBody();
}
