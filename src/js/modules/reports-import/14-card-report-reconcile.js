// @chunk reports
import { ensureMonth } from "../core/02-month-day-calc.js";
import { CARD_RULES } from "../pure/app-constants.js";
import { escXml } from "../core/ui-toast.js";
import { cardRecData } from "../state/reports-import.js";
import { clampMoneyInt } from "../pure/data-sanitize.js";
import { currentMonth, currentYear } from "../state/core.js";
import { fmt, fmtSigned } from "../pure/format-vn.js";
import { getDayStaffName } from "../pure/day-staff.js";
import { getPendingCardClaimState } from "./00-reports-core-helpers.js";
import { matchStaffIndex } from "./05-staff-matching-p2.js";
import { normalizeStr, parseNumberVN, splitReportLine, stripAccentsVN } from "../pure/report-text.js";
import { parseBankTxDateTime } from "./13-bank-deposit-reconcile.js";
import { setHtml } from "../core/safe-html.js";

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
export function closeCardReconcileModal() {
  const el = document.getElementById("cardReconcileModal");
  if (el) {
    el.classList.remove("open");
    el.dataset.openSeq = String((parseInt(el.dataset.openSeq || "0", 10) || 0) + 1);
    el.dataset.targetMk = "";
  }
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
