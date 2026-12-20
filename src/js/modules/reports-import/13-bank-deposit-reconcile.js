import { BANK_DEP_MAX_ITEMS } from "../pure/app-constants.js";
import { bankRecPendingFiles, setBankRecPendingFiles } from "../state/reports-import.js";
import { getInheritedTemplateForNewMonth, getMonthKey, saveDB } from "../core/01-core-dialogs-state.js";
import { calcDay, ensureMonth, getDayMeta } from "../core/02-month-day-calc.js";
import { blockIfStaffCloudAccount } from "../undo-auth-admin/07-act-as-staff.js";
import { isStaffCloudAccount } from "../undo-auth-admin/06-staff-code-unlock.js";
import { pushUndoState } from "../undo-auth-admin/01-undo-redo.js";
import { escXml, showQuickToast } from "../core/ui-toast.js";
import { flushActiveInputBeforeAction } from "../print-export-storage/07-folder-sync-portable.js";
import { safeRenderApp } from "../data-mutations/04-data-mutations.js";
import { getDebtMergeCarriedMap } from "../data-mutations/08-debt-split-month-cfg.js";
import { getCloudNowMs } from "../cloud-sync/01-cloud-config-core.js";
import { currentMonth, currentYear, db } from "../state/core.js";
import { fmt, fmtSigned, vnDateParts } from "../pure/format-vn.js";
import { hasOwn, sanitizeBankDeps } from "../pure/data-sanitize.js";
import { isCrmDepositAcc, parseCkDvBankReport, stripAccentsVN } from "../pure/report-text.js";
import { readReportFileToText } from "./03-smart-import.js";
import { setHtml } from "../core/safe-html.js";
import { uiAlert, uiConfirm } from "../core/ui-dialogs.js";
import { swallow } from "../core/diag.js";

// ===== ĐỐI CHIẾU TIỀN NỘP NGÂN HÀNG (giấy nộp MB ↔ sao kê "Báo cáo chi tiết số dư tài khoản ngân hàng") =====
// • Quản lý nạp 1 hoặc nhiều file sao kê (nhiều ngày) của TK Bán máy và/hoặc TK Dịch vụ.
// • Chỉ lấy tiền NỘP TIỀN MẶT: bút toán nộp tại quầy (TT...) và nộp qua máy CRM. Tiền khách chuyển khoản
//   vào TK Dịch vụ (FT..., QR VIETTEL COMMERCE) và các dòng Ghi nợ đều bỏ qua.
// • Lưu gọn trong meta tháng (bankDeps) -> đồng bộ Cloud cho mọi máy Quản lý, không đụng dữ liệu các ngày đã khóa sổ.
// • Đối chiếu từng giấy nộp (Mục V) với khoản tiền vào tài khoản ở ngày nộp kế tiếp.

export const BANK_DEP_WINDOW_DAYS = 7; // tìm tiền vào trong tối đa 7 ngày sau ngày giấy nộp
export const bankRecFilter = { acc: "all", status: "all", from: 1, to: 31 };

export function bankDepItemKey(it) {
  return [it.a, it.n ? 1 : 0, it.d, it.t || "", String(it.ref || "").toUpperCase(), it.amt].join("|");
}

// "01/12/2026 08:24" -> { d, mo, y, t }
export function parseBankTxDateTime(s) {
  const mt = String(s || "").match(/(\d{1,2})[/\-.](\d{1,2})[/\-.](\d{4})(?:\D+(\d{1,2}):(\d{2}))?/);
  if (!mt) return null;
  const d = Number(mt[1]), mo = Number(mt[2]), y = Number(mt[3]);
  if (!(d >= 1 && d <= 31 && mo >= 1 && mo <= 12 && y >= 2000 && y <= 2100)) return null;
  const t = mt[4] !== undefined ? `${String(Number(mt[4])).padStart(2, "0")}:${mt[5]}` : "";
  return { d, mo, y, t };
}

// Đọc 1 file sao kê -> các khoản nộp tiền mặt (TT tại quầy, CRM) + đoán file là TK Bán máy hay TK Dịch vụ.
export function parseBankDepositStatement(lines, fileName) {
  const src = Array.isArray(lines) ? lines : [];
  const parsed = parseCkDvBankReport(src);
  if (!parsed || !parsed.ok) return { ok: false, error: (parsed && parsed.error) || "Không đọc được file sao kê ngân hàng." };
  let fromP = null, toP = null;
  for (const l of src.slice(0, 15)) {
    const t = stripAccentsVN(l);
    const mf = t.match(/tu ngay\s*:?\s*(\d{1,2}\/\d{1,2}\/\d{4})/);
    const mt = t.match(/den ngay\s*:?\s*(\d{1,2}\/\d{1,2}\/\d{4})/);
    if (mf && !fromP) fromP = parseBankTxDateTime(mf[1]);
    if (mt && !toP) toP = parseBankTxDateTime(mt[1]);
  }
  const deposits = [];
  (parsed.excludedItems || []).forEach(it => {
    const dt = parseBankTxDateTime(it.date);
    if (!dt) return;
    const crm = !!(it.crm || isCrmDepositAcc(it.counterAcc));
    deposits.push({ ...dt, ref: String(it.ref || "").trim(), amt: Math.round(Number(it.amount) || 0), crm, desc: String(it.desc || "").trim() });
  });
  // TK Dịch vụ: có tiền khách chuyển khoản (VIETTEL COMMERCE / VTCOM / QR), nộp CRM, hoặc dòng duyệt công nợ.
  const allText = stripAccentsVN(src.join(" "));
  const dvSignals = [];
  if (deposits.some(x => x.crm)) dvSignals.push("có nộp CRM");
  if ((parsed.items || []).some(it => /VIETTEL COMMERCE|VTCOM|VQRQ/i.test(String(it.desc || "")))) dvSignals.push("có tiền khách chuyển khoản");
  if (allText.includes("vcmduyetcongno")) dvSignals.push("có dòng duyệt công nợ");
  // tên file có "dich vu" / "ban may" (kể cả viết liền bằng _ - .) được dùng khi sao kê không đủ dấu hiệu.
  const fn = stripAccentsVN(fileName || "").toLowerCase().replace(/[_\-.]+/g, " ");
  const nameHint = /dich ?vu|\bdv\b/.test(fn) ? "dv" : (/ban ?may|\bbm\b/.test(fn) ? "bm" : "");
  let account = dvSignals.length ? "dv" : "bm";
  let guessReason = dvSignals.length ? dvSignals.join(", ") : "chỉ có tiền nộp tại quầy";
  let uncertain = false;
  if (!dvSignals.length) {
    if (nameHint === "dv") { account = "dv"; guessReason = "theo tên file (sao kê không có CRM / khách chuyển khoản)"; }
    else if (!nameHint) { uncertain = true; guessReason = "chỉ có tiền nộp tại quầy — CHƯA CHẮC, hãy kiểm tra lại tài khoản"; }
  } else if (nameHint === "bm") {
    uncertain = true;
    guessReason += " — nhưng tên file ghi Bán máy, hãy kiểm tra lại";
  }
  return {
    ok: true,
    fileName: String(fileName || ""),
    account,
    uncertain,
    guessReason,
    fromP, toP,
    deposits,
    otherCredits: (parsed.items || []).length,
    otherCreditTotal: Math.round(Number(parsed.total) || 0),
    nameHint
  };
}

// Gộp các khoản của file vào dữ liệu tháng (year/month đang mở). Trả về bankDeps mới + số khoản thêm / bỏ qua.
export function mergeBankDepsForMonth(existing, files, year, month) {
  const base = sanitizeBankDeps(existing) || { items: [], cov: {}, files: [], at: 0 };
  const items = base.items.slice();
  const keys = new Set(items.map(bankDepItemKey));
  const cov = { ...base.cov };
  const nextM = month === 12 ? 1 : month + 1, nextY = month === 12 ? year + 1 : year;
  let added = 0, skipped = 0;
  (files || []).forEach(f => {
    const a = f.account === "bm" ? "bm" : "dv";
    (f.deposits || []).forEach(x => {
      let it = null;
      if (x.y === year && x.mo === month) it = { a, d: x.d, t: x.t, ref: x.ref, amt: x.amt };
      else if (x.y === nextY && x.mo === nextM && x.d <= 10) it = { a, d: x.d, t: x.t, ref: x.ref, amt: x.amt, n: 1 };
      if (!it) { skipped++; return; }
      if (x.crm) it.crm = 1;
      if (x.desc) it.desc = x.desc;
      const clean = sanitizeBankDeps({ items: [it] });
      if (!clean) { skipped++; return; }
      const k = bankDepItemKey(clean.items[0]);
      if (keys.has(k)) return;
      keys.add(k); items.push(clean.items[0]); added++;
    });
    // Sao kê phủ tới ngày nào (để biết giấy nộp nào đã quá hạn mà chưa thấy tiền vào)
    if (f.toP) {
      let c = 0;
      if (f.toP.y === year && f.toP.mo === month) c = f.toP.d;
      else if ((f.toP.y > year) || (f.toP.y === year && f.toP.mo > month)) {
        const dim = new Date(year, month, 0).getDate();
        c = (f.toP.y === nextY && f.toP.mo === nextM) ? dim + f.toP.d : dim + 31;
      }
      if (c > 0) cov[a] = Math.min(62, Math.max(cov[a] || 0, c));
    }
  });
  const fileNames = base.files.concat((files || []).map(f => f.fileName).filter(Boolean));
  const out = sanitizeBankDeps({ items, cov, files: Array.from(new Set(fileNames)), at: Date.now() });
  const truncated = Math.max(0, items.length - ((out && out.items) ? out.items.length : 0));
  return { bankDeps: out, added, skipped, truncated };
}

// Ngày nộp tiền kế tiếp sau ngày X (ngày không nghỉ: không phải CN / lễ / T7 không nộp). Trả số ngày tuyệt đối (> số ngày tháng = tháng sau).
// ngày lễ cố định (dương lịch) dùng khi tháng sau chưa có cấu hình ngày lễ trên máy.
export const BANK_FIXED_HOLIDAYS = { 1: [1], 4: [30], 5: [1], 9: [2] };
export function getNextMonthHolidaySet(year, month) {
  const nY = month === 12 ? year + 1 : year, nM = month === 12 ? 1 : month + 1;
  const set = new Set(BANK_FIXED_HOLIDAYS[nM] || []);
  try {
    const nm = (typeof db === "object" && db) ? db[`${nY}-${String(nM).padStart(2, "0")}`] : null;
    if (nm && Array.isArray(nm.holidays)) nm.holidays.forEach(h => { const n = Number(h); if (Number.isInteger(n)) set.add(n); });
  } catch (e) { swallow(e, "13-bank-deposit-reconcile:147"); }
  return set;
}
export function getNextBankDepositDay(dayNum, metaFn, year, month, nextHolidaysOpt) {
  const dim = new Date(year, month, 0).getDate();
  const nY = month === 12 ? year + 1 : year;
  const nM = month === 12 ? 1 : month + 1;
  const nextMk = `${nY}-${String(nM).padStart(2, "0")}`;
  const nm = (typeof db === "object" && db && hasOwn(db, nextMk)) ? db[nextMk] : null;
  let nextHol = nextHolidaysOpt || null;
  /** @type {string | null} */
  let inheritedSat = null;
  for (let k = dayNum + 1; k <= dayNum + 10; k++) {
    if (k <= dim) {
      const mt = metaFn(k);
      if (mt && mt.valid && !mt.isOff) return k;
    } else {
      const nd = k - dim;
      const dow = new Date(year, month - 1, k).getDay();
      if (!nextHol) nextHol = getNextMonthHolidaySet(year, month);
      let isSatOff = false;
      if (dow === 6) {
        let satChoice;
        if (nm && typeof nm === "object") {
          const dayRec = (nm.days && hasOwn(nm.days, String(nd))) ? nm.days[nd] : null;
          satChoice = (dayRec && dayRec.satSubmit) ? dayRec.satSubmit : (nm.defaultSatSubmit || "Có");
        } else {
          // Tháng sau chưa tạo: dùng đúng cấu hình thứ 7 mà tháng mới sẽ kế thừa (như getDayMeta khi tháng được mở).
          if (inheritedSat === null) {
            try { inheritedSat = getInheritedTemplateForNewMonth(nextMk).defaultSatSubmit || "Có"; } catch { inheritedSat = "Có"; }
          }
          satChoice = inheritedSat;
        }
        isSatOff = satChoice !== "Có";
      }
      if (dow !== 0 && !isSatOff && !nextHol.has(nd)) return k;
    }
  }
  return dayNum + 1;
}

// Danh sách giấy nộp của tháng (mỗi ngày 1 phiếu BM + 1 phiếu DV; ngày đã gộp vào giấy nộp ngày sau thì bỏ qua).
export function buildBankDepositSlips(calcFn, metaFn, year, month) {
  const dim = new Date(year, month, 0).getDate();
  const carried = (typeof getDebtMergeCarriedMap === "function") ? getDebtMergeCarriedMap(calcFn) : {};
  const slips = [];
  for (let x = 1; x <= dim; x++) {
    if (hasOwn(carried, String(x))) continue;
    const c = calcFn(x);
    if (!c || !c.meta || !c.meta.valid) continue;
    const exp = getNextBankDepositDay(x, metaFn, year, month);
    [["bm", c.sumSplitBM, c.splitTargetBM], ["dv", c.sumSplitDV, c.splitTargetDV]].forEach(([acc, slipAmt, target]) => {
      const split = Math.round(Number(slipAmt) || 0);
      const tgt = Math.round(Number(target) || 0);
      const amt = split > 0 ? split : (tgt > 0 ? tgt : 0);
      if (amt <= 0) return;
      slips.push({ day: x, acc, amt, fromTarget: !(split > 0), chain: Array.isArray(c.debtChainDays) && c.debtMerged ? c.debtChainDays.slice() : [x], exp });
    });
    // V20.1: hôm nộp 2 lần — lần nộp trước (ô Tiền nộp trong ngày) là 1 khoản nộp riêng, nộp ngay trong ngày đó.
    [["bm", c.nopDayERP], ["dv", c.nopDayDV]].forEach(([acc, v]) => {
      const amt = Math.round(Number(v) || 0);
      if (amt > 0) slips.push({ day: x, acc, amt, fromTarget: false, chain: [x], exp: x, inDay: true });
    });
  }
  return slips;
}

// Đối chiếu thuần (không đụng DOM) -> rows theo từng giấy nộp, khoản tiền vào chưa khớp, CRM theo ngày.
export function reconcileBankDeposits(slips, bankDeps, opts) {
  const o = opts || {};
  const dim = Number(o.daysInMonth) || 31;
  const todayAbs = Number(o.todayAbs) || 0;
  const bd = sanitizeBankDeps(bankDeps) || { items: [], cov: {} };
  const deps = bd.items.map((it, i) => ({ ...it, idx: i, abs: it.n ? dim + it.d : it.d, used: false }));
  const tt = deps.filter(x => !x.crm);
  const crm = deps.filter(x => x.crm);
  const rows = [];
  ["bm", "dv"].forEach(acc => {
    const ss = slips.filter(s => s.acc === acc).sort((a, b) => (a.day - b.day) || ((b.inDay ? 1 : 0) - (a.inDay ? 1 : 0))).map(s => ({ ...s, st: "", deps: [], groupDays: null, crmAmt: 0 }));
    const pool = tt.filter(x => x.a === acc).sort((a, b) => (a.abs - b.abs) || String(a.t).localeCompare(String(b.t)));
    const inWin = (s, x) => (x.abs > s.day || (s.inDay && x.abs === s.day)) && x.abs <= Math.max(s.exp, s.day + 1) + BANK_DEP_WINDOW_DAYS - 1;
    // CRM nộp trong khoảng (giấy nộp trước, ngày nộp của phiếu này]; giấy nộp CUỐI tháng còn được tính CRM đầu tháng sau
    // (n: true) tới ngày nộp dự kiến của nó (vì không còn giấy nộp nào khác trong tháng nhận các khoản này).
    const crmFor = (s, prevDay, isLast) => crm.filter(x => x.a === acc && !x.used && x.abs > prevDay
      && (x.abs <= s.day || (isLast && x.n && x.abs <= s.exp)));
    // B1: khớp đúng số tiền, ưu tiên đúng ngày nộp dự kiến
    ss.forEach(s => {
      const cands = pool.filter(x => !x.used && inWin(s, x) && x.amt === s.amt);
      if (!cands.length) return;
      const pick = cands.find(x => x.abs === s.exp) || cands[0];
      pick.used = true; s.deps = [pick]; s.st = "ok";
    });
    // B2: 1 lần nộp cho 2–4 giấy nộp liên tiếp chưa khớp (VD in phiếu riêng từng ngày nhưng nộp chung)
    for (let i = 0; i < ss.length; i++) {
      if (ss[i].st) continue;
      let sum = 0; const grp = [];
      for (let j = i; j < ss.length && grp.length < 4; j++) {
        if (ss[j].st) break;
        grp.push(ss[j]); sum += ss[j].amt;
        if (grp.length < 2) continue;
        const last = grp[grp.length - 1];
        const cand = pool.find(x => !x.used && inWin(last, x) && x.abs <= grp[0].exp + BANK_DEP_WINDOW_DAYS && x.amt === sum);
        if (cand) {
          cand.used = true;
          const days = grp.map(g => g.day);
          grp.forEach(g => { g.st = "ok_group"; g.deps = [cand]; g.groupDays = days; });
          break;
        }
      }
    }
    // B3: tiền nộp quầy + CRM trong ngày = giấy nộp (cả TK Dịch vụ lẫn TK Bán máy đều có thể nộp qua máy CRM)
    ss.forEach((s, i) => {
      if (s.st) return;
      const prevDay = i > 0 ? ss[i - 1].day : 0;
      const cr = crmFor(s, prevDay, i === ss.length - 1);
      const crSum = cr.reduce((a, x) => a + x.amt, 0);
      if (!crSum) return;
      if (crSum === s.amt) { cr.forEach(x => { x.used = true; }); s.st = "ok_crm"; s.deps = cr.slice(); s.crmAmt = crSum; return; }
      const cand = pool.find(x => !x.used && inWin(s, x) && x.amt + crSum === s.amt);
      if (cand) { cand.used = true; cr.forEach(x => { x.used = true; }); s.st = "ok_crm"; s.deps = [cand, ...cr]; s.crmAmt = crSum; }
    });
    // B4: còn lệch — lấy khoản nộp đúng ngày nộp dự kiến (trước ngày của giấy nộp kế tiếp) để báo chênh lệch
    ss.forEach((s, i) => {
      if (s.st) return;
      const nextDay = i + 1 < ss.length ? ss[i + 1].day : Infinity;
      const cands = pool.filter(x => !x.used && x.abs > s.day && x.abs <= Math.min(nextDay, s.exp + 2));
      if (cands.length) {
        const pick = cands.slice().sort((a, b) => (Math.abs(a.amt - s.amt) - Math.abs(b.amt - s.amt)) || (a.abs - b.abs))[0];
        pick.used = true; s.deps = [pick]; s.st = "diff";
        return;
      }
      const covTo = Number(bd.cov && bd.cov[acc]) || 0;
      const hasAcc = covTo > 0 || pool.length > 0;
      if (!hasAcc) s.st = "nodata";
      else if (covTo >= s.exp || (todayAbs && todayAbs > s.exp + 1 && covTo >= todayAbs - 1)) s.st = "missing";
      else s.st = "pending";
    });
    ss.forEach(s => {
      const got = s.st === "ok_group" ? null : s.deps.reduce((a, x) => a + x.amt, 0);
      rows.push({ ...s, got, diff: (s.st === "diff") ? (got - s.amt) : 0, deps: s.deps.map(x => ({ d: x.d, n: !!x.n, t: x.t, ref: x.ref, amt: x.amt, crm: !!x.crm })) });
    });
  });
  // CRM chưa gắn vào giấy nộp nào -> liệt kê riêng theo tài khoản & ngày (không tính là lỗi)
  const crmByDay = {};
  crm.forEach(x => {
    const k = `${x.a}|${x.n ? `n${x.d}` : String(x.d)}`;
    if (!crmByDay[k]) crmByDay[k] = { d: x.d, n: !!x.n, acc: x.a, total: 0, items: [], used: true };
    crmByDay[k].total += x.amt; crmByDay[k].items.push({ t: x.t, ref: x.ref, amt: x.amt, used: x.used });
    if (!x.used) crmByDay[k].used = false;
  });
  const unmatched = tt.filter(x => !x.used).map(x => ({ a: x.a, d: x.d, n: !!x.n, t: x.t, ref: x.ref, amt: x.amt, prevMonthHint: !x.n && x.d <= 3 }));
  const totals = {};
  ["bm", "dv"].forEach(acc => {
    totals[acc] = {
      slip: slips.filter(s => s.acc === acc).reduce((a, s) => a + s.amt, 0),
      tt: tt.filter(x => x.a === acc && !x.n).reduce((a, x) => a + x.amt, 0),
      crm: crm.filter(x => x.a === acc && !x.n).reduce((a, x) => a + x.amt, 0)
    };
  });
  rows.sort((a, b) => (a.day - b.day) || a.acc.localeCompare(b.acc));
  const counts = { ok: 0, diff: 0, missing: 0, pending: 0, nodata: 0 };
  rows.forEach(r => {
    if (r.st.startsWith("ok")) counts.ok++;
    else if (hasOwn(counts, r.st)) counts[r.st]++;
  });
  return { rows, unmatched, crmByDay, totals, counts };
}

export function computeBankReconcileForCurrentMonth() {
  const m = ensureMonth();
  const dim = new Date(Date.UTC(currentYear, currentMonth, 0)).getUTCDate();
  const slips = buildBankDepositSlips(calcDay, getDayMeta, currentYear, currentMonth);
  const vn = vnDateParts(getCloudNowMs());
  let todayAbs = 0;
  if (vn.year === currentYear && vn.month === currentMonth) todayAbs = vn.day;
  else if (currentYear < vn.year || (currentYear === vn.year && currentMonth < vn.month)) todayAbs = dim + 31;
  return reconcileBankDeposits(slips, m.bankDeps, { daysInMonth: dim, todayAbs });
}

// ---------- Giao diện ----------
export function bankAccLabel(a) { return a === "bm" ? "Bán máy" : "Dịch vụ"; }
export function bankDepDateLabel(x) {
  const mo = x.n ? (currentMonth === 12 ? 1 : currentMonth + 1) : currentMonth;
  return `${String(x.d).padStart(2, "0")}/${String(mo).padStart(2, "0")}${x.t ? " " + x.t : ""}`;
}
export const BANK_REC_STATUS = {
  ok: { ico: "✅", txt: "Khớp", cls: "#15803d", bg: "#f0fdf4" },
  ok_group: { ico: "✅", txt: "Khớp (nộp chung)", cls: "#15803d", bg: "#f0fdf4" },
  ok_crm: { ico: "✅", txt: "Khớp (có CRM)", cls: "#15803d", bg: "#f0fdf4" },
  diff: { ico: "⚠️", txt: "Lệch số tiền", cls: "#b45309", bg: "#fffbeb" },
  missing: { ico: "🚨", txt: "Chưa thấy tiền vào", cls: "#b91c1c", bg: "#fef2f2" },
  pending: { ico: "⏳", txt: "Chờ sao kê", cls: "#475569", bg: "#f8fafc" },
  nodata: { ico: "—", txt: "Chưa nạp sao kê", cls: "#64748b", bg: "#f8fafc" }
};

export function ensureBankReconcileModalEl() {
  let el = document.getElementById("bankReconcileModal");
  if (el) return el;
  el = document.createElement("div");
  el.className = "modal-backdrop no-print";
  el.id = "bankReconcileModal";
  el.addEventListener("click", e => { if (e.target === el) closeBankReconcileModal(); });
  setHtml(el, `
    <div class="modal" style="max-width:1000px; max-height:92vh; overflow-y:auto;">
      <div style="display:flex; justify-content:space-between; align-items:center; gap:8px; margin-bottom:8px; padding-bottom:8px; border-bottom:1px solid var(--border);">
        <h3 id="bankReconcileTitle" style="margin:0; color:#1d4ed8;">🏦 Đối chiếu tiền nộp ngân hàng</h3>
        <button type="button" class="btn-white btn-sm" style="border:1px solid var(--border);" data-act-click="closeBankReconcileModal()">✕ Đóng</button>
      </div>
      <div id="bankReconcileBody"></div>
    </div>`);
  document.body.appendChild(el);
  return el;
}

export function openBankReconcileModal() {
  if (blockIfStaffCloudAccount("Đối chiếu tiền nộp ngân hàng")) return;
  flushActiveInputBeforeAction();
  const el = ensureBankReconcileModalEl();
  el.dataset.targetMk = getMonthKey();
  el.dataset.openSeq = String((parseInt(el.dataset.openSeq || "0", 10) || 0) + 1);
  const dim = new Date(currentYear, currentMonth, 0).getDate();
  bankRecFilter.from = 1; bankRecFilter.to = dim;
  renderBankReconcileBody();
  el.classList.add("open");
}
export function closeBankReconcileModal() {
  const el = document.getElementById("bankReconcileModal");
  if (el) { el.classList.remove("open"); el.dataset.targetMk = ""; }
  setBankRecPendingFiles([]);
}

export function setBankRecFilter(field, val) {
  if (field === "acc" && ["all", "bm", "dv"].includes(val)) bankRecFilter.acc = val;
  else if (field === "status" && ["all", "issue", "ok"].includes(val)) bankRecFilter.status = val;
  else if (field === "from" || field === "to") {
    const dim = new Date(currentYear, currentMonth, 0).getDate();
    const n = Math.max(1, Math.min(dim, parseInt(val, 10) || (field === "from" ? 1 : dim)));
    bankRecFilter[field] = n;
  } else return;
  renderBankReconcileBody();
}

export function renderBankReconcileBody() {
  const box = document.getElementById("bankReconcileBody");
  if (!box) return;
  const ttl = document.getElementById("bankReconcileTitle");
  if (ttl) ttl.textContent = `🏦 Đối chiếu tiền nộp ngân hàng — Tháng ${String(currentMonth).padStart(2, "0")}/${currentYear}`;
  const m = ensureMonth();
  const bd = sanitizeBankDeps(m.bankDeps);
  const rec = computeBankReconcileForCurrentMonth();
  const f = bankRecFilter;
  const lo = Math.min(f.from, f.to), hi = Math.max(f.from, f.to);
  const rows = rec.rows.filter(r => (f.acc === "all" || r.acc === f.acc) && r.day >= lo && r.day <= hi
    && (f.status === "all" || (f.status === "ok" ? r.st.startsWith("ok") : !r.st.startsWith("ok"))));

  const pendingHtml = bankRecPendingFiles.length ? `
    <div style="margin:8px 0; padding:10px; border:1px solid #93c5fd; background:#eff6ff; border-radius:8px;">
      <div style="font-weight:700; margin-bottom:6px;">Đã đọc ${bankRecPendingFiles.length} file — kiểm tra tài khoản rồi bấm Lưu:</div>
      ${bankRecPendingFiles.map((pf, i) => {
        const tt = pf.deposits.filter(x => !x.crm), cr = pf.deposits.filter(x => x.crm);
        const range = pf.fromP && pf.toP ? `${String(pf.fromP.d).padStart(2, "0")}/${String(pf.fromP.mo).padStart(2, "0")} → ${String(pf.toP.d).padStart(2, "0")}/${String(pf.toP.mo).padStart(2, "0")}/${pf.toP.y}` : "";
        return `<div style="display:flex; flex-wrap:wrap; gap:8px; align-items:center; padding:4px 0; border-top:${i ? "1px dashed #bfdbfe" : "0"};">
          <span style="flex:1; min-width:220px;">📄 <strong>${escXml(pf.fileName)}</strong>${range ? ` • ${range}` : ""}<br>
            <small>${tt.length} lần nộp tại quầy (${fmt(tt.reduce((a, x) => a + x.amt, 0))} đ)${cr.length ? ` • ${cr.length} lần nộp CRM (${fmt(cr.reduce((a, x) => a + x.amt, 0))} đ)` : ""}${pf.otherCredits ? ` • bỏ qua ${pf.otherCredits} khoản khách chuyển khoản` : ""}</small></span>
          <label style="display:inline-flex; align-items:center; gap:4px;">Tài khoản:
            <select style="width:auto;" data-act-change="setBankRecPendingAccount(${i}, this.value)">
              <option value="bm" ${pf.account === "bm" ? "selected" : ""}>Bán máy (ERP)</option>
              <option value="dv" ${pf.account === "dv" ? "selected" : ""}>Dịch vụ (DV 098)</option>
            </select></label>
          <small style="color:${pf.uncertain ? "#b45309; font-weight:700" : "#64748b"};">${pf.uncertain ? "⚠️ " : ""}Tự nhận: ${escXml(pf.guessReason)}</small>
        </div>`;
      }).join("")}
      <div style="display:flex; gap:6px; justify-content:flex-end; margin-top:6px;">
        <button type="button" class="btn-white btn-sm" style="border:1px solid var(--border);" data-act-click="clearBankRecPendingFiles()">Hủy</button>
        <button type="button" class="btn-blue btn-sm" data-act-click="saveBankRecPendingFiles()">💾 Lưu &amp; đối chiếu</button>
      </div>
    </div>` : "";

  const t = rec.totals;
  const totCard = (acc) => {
    const x = t[acc];
    const d = x.tt + x.crm - x.slip;
    const showCrm = acc === "dv" || x.crm !== 0;
    return `<div class="summary-kpi-item"><div class="sk-lbl">TK ${bankAccLabel(acc)}</div>
      <div style="font-size:12.5px; line-height:1.6;">Giấy nộp: <strong>${fmt(x.slip)}</strong> đ<br>Nộp tại quầy: <strong>${fmt(x.tt)}</strong> đ${showCrm ? `<br>Nộp CRM: <strong>${fmt(x.crm)}</strong> đ` : ""}<br>
      <span style="color:${d === 0 ? "#15803d" : "#b45309"};">Chênh (tiền vào − giấy nộp): <strong>${fmtSigned(d)}</strong> đ</span></div></div>`;
  };
  const c = rec.counts;
  const summaryHtml = bd ? `
    <div class="summary-kpi-grid" style="margin-top:6px;">
      ${totCard("bm")}${totCard("dv")}
      <div class="summary-kpi-item"><div class="sk-lbl">Trạng thái giấy nộp</div>
        <div style="font-size:12.5px; line-height:1.6;">✅ Khớp: <strong>${c.ok}</strong><br>⚠️ Lệch: <strong>${c.diff}</strong><br>🚨 Chưa thấy tiền vào: <strong>${c.missing}</strong><br>⏳ Chờ sao kê: <strong>${c.pending + c.nodata}</strong></div></div>
    </div>
    <div style="font-size:11.5px; color:#64748b; margin-top:4px;">Tổng chỉ tính tiền vào trong tháng này. Sao kê đã nạp: ${escXml(bd.files.join(", ") || "—")}${bd.cov.bm ? ` • TK Bán máy tới ngày ${Math.min(bd.cov.bm, 31)}` : ""}${bd.cov.dv ? ` • TK Dịch vụ tới ngày ${Math.min(bd.cov.dv, 31)}` : ""}</div>` : `
    <div style="margin:8px 0; padding:10px; background:#f8fafc; border:1px dashed #94a3b8; border-radius:8px; font-size:13px;">
      Chưa nạp sao kê cho tháng này. Tải <strong>Báo cáo chi tiết số dư tài khoản ngân hàng của siêu thị</strong> (chọn nhiều ngày cũng được) của <strong>TK Bán máy</strong> và <strong>TK Dịch vụ</strong>, rồi chọn cả 2 file ở nút bên dưới.
      App chỉ lấy tiền <strong>nộp tại quầy (mã TT…)</strong> và <strong>nộp CRM</strong>; tiền khách chuyển khoản vào TK Dịch vụ được bỏ qua.</div>`;

  const depCell = (r) => {
    if (!r.deps.length) return `<span style="color:#94a3b8;">—</span>`;
    return r.deps.map(x => `${x.crm ? "🏧 CRM " : ""}<strong>${fmt(x.amt)}</strong> <small>${bankDepDateLabel(x)}${x.ref ? ` • ${escXml(x.ref)}` : ""}</small>`).join("<br>")
      + (r.st === "ok_group" ? `<br><small>(nộp chung cho ngày ${r.groupDays.join(", ")})</small>` : "");
  };
  const tableHtml = bd || rec.rows.length ? `
    <div class="msearch-toolbar" style="margin-top:10px; flex-wrap:wrap; gap:8px;">
      <label>Tài khoản: <select style="width:auto;" data-act-change="setBankRecFilter('acc', this.value)">
        <option value="all" ${f.acc === "all" ? "selected" : ""}>Cả 2</option>
        <option value="bm" ${f.acc === "bm" ? "selected" : ""}>Bán máy</option>
        <option value="dv" ${f.acc === "dv" ? "selected" : ""}>Dịch vụ</option></select></label>
      <label>Trạng thái: <select style="width:auto;" data-act-change="setBankRecFilter('status', this.value)">
        <option value="all" ${f.status === "all" ? "selected" : ""}>Tất cả</option>
        <option value="issue" ${f.status === "issue" ? "selected" : ""}>Cần xem (lệch / chưa thấy / chờ)</option>
        <option value="ok" ${f.status === "ok" ? "selected" : ""}>Đã khớp</option></select></label>
      <span>Ngày: <input type="number" aria-label="Từ ngày" min="1" max="31" value="${lo}" data-no-smart-zero="1" style="width:52px; min-width:52px; text-align:center;" data-act-change="setBankRecFilter('from', this.value)">
        – <input type="number" aria-label="Đến ngày" min="1" max="31" value="${hi}" data-no-smart-zero="1" style="width:52px; min-width:52px; text-align:center;" data-act-change="setBankRecFilter('to', this.value)"></span>
    </div>
    <div style="overflow-x:auto;">
    <table id="bankReconcileTable" style="margin-top:6px;">
      <thead><tr>
        <th style="width:70px;">Giấy nộp ngày</th><th style="width:80px;">TK</th><th style="width:120px;">Số giấy nộp</th>
        <th class="left">Tiền vào ngân hàng</th><th style="width:110px;">Chênh lệch</th><th style="width:150px;">Trạng thái</th><th style="width:60px;"></th>
      </tr></thead>
      <tbody>
        ${rows.length ? rows.map(r => {
          const s = BANK_REC_STATUS[r.st] || BANK_REC_STATUS.pending;
          const chainTxt = r.chain && r.chain.length > 1 ? `<br><small>(gộp ngày ${r.chain.join(", ")})</small>` : "";
          const expTxt = (r.st === "missing" || r.st === "pending") ? `<br><small>dự kiến nộp ${bankDepDateLabel({ d: r.exp > new Date(currentYear, currentMonth, 0).getDate() ? r.exp - new Date(currentYear, currentMonth, 0).getDate() : r.exp, n: r.exp > new Date(currentYear, currentMonth, 0).getDate() })}</small>` : "";
          return `<tr data-bank-rec-st="${r.st}" style="background:${s.bg};">
            <td><strong>${r.day}</strong>${chainTxt}</td>
            <td>${bankAccLabel(r.acc)}</td>
            <td>${fmt(r.amt)}${r.fromTarget ? `<br><small title="Ngày này chưa chia mệnh giá, tạm lấy số công nợ phải nộp">(theo công nợ)</small>` : ""}${r.inDay ? `<br><small title="Số ở ô Tiền nộp trong ngày (Mục IV)">(nộp trước trong ngày)</small>` : ""}</td>
            <td class="left">${depCell(r)}</td>
            <td style="color:${r.diff ? "#b45309" : "inherit"}; font-weight:${r.diff ? 700 : 400};">${r.st === "diff" ? fmtSigned(r.diff) : (r.st.startsWith("ok") ? "0" : "")}</td>
            <td style="color:${s.cls}; font-weight:600;">${s.ico} ${s.txt}${expTxt}</td>
            <td><button type="button" class="btn-white btn-sm" style="border:1px solid var(--border);" data-act-click="closeBankReconcileModal(); switchTab('day-${r.day}')" title="Mở ngày ${r.day}">Mở</button></td>
          </tr>`;
        }).join("") : `<tr><td colspan="7" style="color:#64748b;">Không có giấy nộp nào khớp bộ lọc.</td></tr>`}
      </tbody>
    </table></div>` : "";

  const dimRec = new Date(currentYear, currentMonth, 0).getDate();
  const crmList = Object.values(rec.crmByDay)
    .filter(x => (f.acc === "all" || x.acc === f.acc) && (x.n ? hi >= dimRec : (x.d >= lo && x.d <= hi)))
    .sort((a, b) => ((a.n ? dimRec + a.d : a.d) - (b.n ? dimRec + b.d : b.d)) || a.acc.localeCompare(b.acc));
  const crmAccs = ["dv", "bm"].filter(acc => crmList.some(x => x.acc === acc));
  const crmHtml = crmAccs.map(acc => {
    const items = crmList.filter(x => x.acc === acc);
    return `<div style="margin-top:12px;"><div style="font-weight:700; color:#0f766e;">🏧 Nộp tiền qua máy CRM (TK ${bankAccLabel(acc)})</div>
      <ul style="margin:4px 0 0 18px; font-size:13px;">${items.map(x => `<li>Ngày <strong>${x.n ? bankDepDateLabel({ d: x.d, n: true }) : x.d}</strong>: ${fmt(x.total)} đ${x.items.length > 1 ? ` (${x.items.map(i => fmt(i.amt)).join(" + ")})` : ""}${x.used ? " — đã tính vào giấy nộp" : ""}</li>`).join("")}</ul></div>`;
  }).join("");
  const um = rec.unmatched.filter(x => (f.acc === "all" || x.a === f.acc));
  const umHtml = um.length ? `
    <div style="margin-top:12px; padding:8px; border:1px solid #fcd34d; background:#fffbeb; border-radius:8px;">
      <div style="font-weight:700; color:#92400e;">Tiền nộp vào ngân hàng chưa khớp giấy nộp nào (${um.length})</div>
      <ul style="margin:4px 0 0 18px; font-size:13px;">${um.map(x => `<li>TK ${bankAccLabel(x.a)} • ${bankDepDateLabel(x)} • <strong>${fmt(x.amt)}</strong> đ${x.ref ? ` • ${escXml(x.ref)}` : ""}${x.prevMonthHint ? " <small>(có thể là tiền của cuối tháng trước)</small>" : ""}</li>`).join("")}</ul></div>` : "";

  setHtml(box, `
    <div style="display:flex; flex-wrap:wrap; gap:8px; align-items:center;">
      <label class="btn-blue btn-sm" style="cursor:pointer; display:inline-flex; align-items:center; gap:4px;">📂 Chọn file sao kê (.xlsx)
        <input type="file" id="bankReconcileFileInput" multiple accept=".xlsx,.xls,.csv,.tsv,.txt,.html,.htm" style="display:none;" data-act-change="@reset handleBankReconcileFiles(this.files)"></label>
      ${bd ? `<button type="button" class="btn-white btn-sm" style="border:1px solid #fecaca; color:#b91c1c;" data-act-click="clearBankDepsForMonth()">🗑 Xóa sao kê đã nạp của tháng</button>` : ""}
      <small style="color:#64748b;">Có thể chọn cùng lúc file TK Bán máy và TK Dịch vụ. Nạp lại file trùng không bị cộng 2 lần.</small>
    </div>
    ${pendingHtml}${summaryHtml}${tableHtml}${crmHtml}${umHtml}`);
}

export function setBankRecPendingAccount(i, val) {
  const pf = bankRecPendingFiles[i];
  if (!pf || (val !== "bm" && val !== "dv")) return;
  pf.account = val;
}

export async function handleBankReconcileFiles(fileList) {
  if (blockIfStaffCloudAccount("Nạp sao kê đối chiếu tiền nộp ngân hàng")) return;
  const files = Array.from(fileList || []).filter(Boolean);
  if (!files.length) return;
  const modalEl = document.getElementById("bankReconcileModal");
  const wasOpen = !!(modalEl && modalEl.classList.contains("open"));
  const targetMk = (modalEl && modalEl.dataset.targetMk) || getMonthKey();
  const openSeq = (modalEl && modalEl.dataset.openSeq) || "";
  if (getMonthKey() !== targetMk) { closeBankReconcileModal(); return; }
  const isStale = () => getMonthKey() !== targetMk || (wasOpen && (!modalEl || !modalEl.classList.contains("open") || modalEl.dataset.openSeq !== openSeq));
  const errs = [];
  for (const file of files) {
    if (isStale()) { if (getMonthKey() !== targetMk) closeBankReconcileModal(); return; }
    try {
      const text = await readReportFileToText(file);
      if (isStale()) { if (getMonthKey() !== targetMk) closeBankReconcileModal(); return; }
      const lines = text.split(/\r\n?|\n/).filter(l => l.trim());
      const res = parseBankDepositStatement(lines, file.name || "file");
      if (!res.ok) { errs.push(`${file.name}: ${res.error}`); continue; }
      if (!res.deposits.length) { errs.push(`${file.name}: không có khoản nộp tiền tại quầy / CRM nào.`); continue; }
      bankRecPendingFiles.push(res);
    } catch (e) {
      if (isStale()) { if (getMonthKey() !== targetMk) closeBankReconcileModal(); return; }
      errs.push(`${file.name}: ${e && e.message ? e.message : e}`);
    }
  }
  if (isStale()) { if (getMonthKey() !== targetMk) closeBankReconcileModal(); return; }
  renderBankReconcileBody();
  if (errs.length) uiAlert("Một số file không đọc được:\n\n" + errs.join("\n"));
}

export function saveBankRecPendingFiles() {
  if (blockIfStaffCloudAccount("Lưu sao kê đối chiếu tiền nộp ngân hàng")) return;
  const modalEl = document.getElementById("bankReconcileModal");
  if (modalEl && modalEl.dataset.targetMk && getMonthKey() !== modalEl.dataset.targetMk) {
    closeBankReconcileModal();
    return;
  }
  if (!bankRecPendingFiles.length) return;
  const m = ensureMonth();
  const res = mergeBankDepsForMonth(m.bankDeps, bankRecPendingFiles, currentYear, currentMonth);
  pushUndoState("Nạp sao kê đối chiếu nộp ngân hàng", null, "meta");
  m.bankDeps = res.bankDeps;
  setBankRecPendingFiles([]);
  saveDB(`${getMonthKey()}/meta`);
  renderBankReconcileBody();
  try { safeRenderApp(); } catch (e) { swallow(e, "13-bank-deposit-reconcile:566"); }
  showQuickToast(`🏦 Đã lưu ${res.added} khoản nộp mới${res.skipped ? ` • bỏ qua ${res.skipped} khoản ngoài tháng ${currentMonth}` : ""}`);
  if (res.truncated) uiAlert(`⚠️ Tháng này vượt quá ${BANK_DEP_MAX_ITEMS} khoản nộp — ${res.truncated} khoản cuối KHÔNG được lưu, kết quả đối chiếu các ngày cuối có thể thiếu.\nHãy xóa sao kê đã nạp của tháng rồi chỉ nạp các file cần đối chiếu.`);
}

export async function clearBankDepsForMonth() {
  if (blockIfStaffCloudAccount("Xóa sao kê đối chiếu tiền nộp ngân hàng")) return;
  if (!ensureMonth().bankDeps) return;
  const mk = getMonthKey();
  if (!(await uiConfirm(`Xóa toàn bộ sao kê đã nạp để đối chiếu tháng ${currentMonth}/${currentYear}? (Có thể Ctrl + Z để hoàn tác)`))) return;
  if (getMonthKey() !== mk) return; // đã đổi tháng trong lúc hỏi
  const m = ensureMonth();
  if (!m.bankDeps) return;
  pushUndoState("Xóa sao kê đối chiếu nộp ngân hàng", null, "meta");
  m.bankDeps = null;
  saveDB(`${getMonthKey()}/meta`);
  renderBankReconcileBody();
  try { safeRenderApp(); } catch (e) { swallow(e, "13-bank-deposit-reconcile:583"); }
}

// Dòng trạng thái ngắn ngay trên Mục V của từng ngày (chỉ Quản lý, chỉ khi tháng đã nạp sao kê)
export function renderBankDepositDayBadge(dayNum) {
  try {
    if (isStaffCloudAccount()) return "";
    const m = ensureMonth();
    if (!sanitizeBankDeps(m.bankDeps)) return "";
    const rec = computeBankReconcileForCurrentMonth();
    const rows = rec.rows.filter(r => r.day === dayNum);
    if (!rows.length) return "";
    const parts = rows.map(r => {
      const s = BANK_REC_STATUS[r.st] || BANK_REC_STATUS.pending;
      const extra = r.st === "diff" ? ` ${fmtSigned(r.diff)} đ` : (r.st.startsWith("ok") && r.deps[0] ? ` (${bankDepDateLabel(r.deps[0])})` : "");
      return `<span style="color:${s.cls}; font-weight:600;">${s.ico} ${bankAccLabel(r.acc)}: ${s.txt}${extra}</span>`;
    });
    return `<div class="no-print" data-bank-day-badge="${dayNum}" style="margin:6px 0; padding:6px 10px; border:1px solid #bfdbfe; background:#f8fbff; border-radius:6px; font-size:12.5px; display:flex; flex-wrap:wrap; gap:10px; align-items:center;">
      <span>🏦 Ngân hàng:</span>${parts.join("<span style='color:#cbd5e1;'>•</span>")}
      <button type="button" class="btn-white btn-sm" style="border:1px solid var(--border); margin-left:auto;" data-act-click="openBankReconcileModal()">Xem đối chiếu</button></div>`;
  } catch {
    return "";
  }
}

// nút bỏ các file sao kê vừa đọc (chưa lưu).
export function clearBankRecPendingFiles() {
  setBankRecPendingFiles([]);
  renderBankReconcileBody();
}
