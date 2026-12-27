// @chunk reports
import { getInheritedTemplateForNewMonth } from "../core/01-core-dialogs-state-p2.js";
import { calcDay, ensureMonth, getDayMeta } from "../core/02-month-day-calc.js";
import { swallow } from "../core/diag.js";
import { setHtml } from "../core/safe-html.js";
import { getDebtMergeCarriedMap } from "../core/merge-split.js";
import { findNextMonthMerge } from "../core/prev-month-cash.js";
import { BANK_FIXED_HOLIDAYS } from "../pure/app-constants.js";
import { hasOwn, sanitizeBankDeps } from "../pure/data-sanitize.js";
import { stripAccentsVN } from "../pure/report-text.js";
import { isCrmDepositAcc, parseCkDvBankReport } from "../pure/report-bank-text.js";
import { currentMonth, currentYear, db } from "../state/core.js";
import { setBankRecPendingFiles } from "../state/reports-import.js";

// ===== ĐỐI CHIẾU TIỀN NỘP NGÂN HÀNG (giấy nộp MB ↔ sao kê "Báo cáo chi tiết số dư tài khoản ngân hàng") =====
// • Quản lý nạp 1 hoặc nhiều file sao kê (nhiều ngày) của TK Bán máy và/hoặc TK Dịch vụ.
// • Chỉ lấy tiền NỘP TIỀN MẶT: bút toán nộp tại quầy (TT...) và nộp qua máy CRM. Tiền khách chuyển khoản
//   vào TK Dịch vụ (FT..., QR VIETTEL COMMERCE) và các dòng Ghi nợ đều bỏ qua.
// • Lưu gọn trong meta tháng (bankDeps) -> đồng bộ Cloud cho mọi máy Quản lý, không đụng dữ liệu các ngày đã khóa sổ.
// • Đối chiếu từng giấy nộp (Mục V) với khoản tiền vào tài khoản ở ngày nộp kế tiếp.

export const BANK_DEP_WINDOW_DAYS = 7; // tìm tiền vào trong tối đa 7 ngày sau ngày giấy nộp
export const bankRecFilter = { acc: "all", status: "all", from: 1, to: 31 };

/** @param {HniBankDep} it */
export function bankDepItemKey(it) {
  return [it.a, it.n ? 1 : 0, it.d, it.t || "", String(it.ref || "").toUpperCase(), it.amt].join("|");
}

// "01/12/2026 08:24" -> { d, mo, y, t }
/** @param {string} s */
export function parseBankTxDateTime(s) {
  const mt = String(s || "").match(/(\d{1,2})[/\-.](\d{1,2})[/\-.](\d{4})(?:\D+(\d{1,2}):(\d{2}))?/);
  if (!mt) return null;
  const d = Number(mt[1]), mo = Number(mt[2]), y = Number(mt[3]);
  if (!(d >= 1 && d <= 31 && mo >= 1 && mo <= 12 && y >= 2000 && y <= 2100)) return null;
  const t = mt[4] !== undefined ? `${String(Number(mt[4])).padStart(2, "0")}:${mt[5]}` : "";
  return { d, mo, y, t };
}

// Đọc 1 file sao kê -> các khoản nộp tiền mặt (TT tại quầy, CRM) + đoán file là TK Bán máy hay TK Dịch vụ.
/** @param {string[]} lines @param {string} fileName */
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
  /** @type {{ ref: string; amt: number; crm: boolean; desc: string; d: number; mo: number; y: number; t: string }[]} */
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
/** @param {HniBankDeps | null} existing @param {HniBankFile[]} files @param {number} year @param {number} month */
export function mergeBankDepsForMonth(existing, files, year, month) {
  /** @type {HniBankDeps} */
  const base = sanitizeBankDeps(existing) || { items: [], cov: {}, files: [], at: 0 };
  const items = base.items.slice();
  const keys = new Set(items.map(bankDepItemKey));
  const cov = { ...base.cov };
  /** @type {Record<string, Array<[number, number]>>} */
  const rng = { bm: [...(base.rng?.bm || [])], dv: [...(base.rng?.dv || [])] };
  const nextM = month === 12 ? 1 : month + 1, nextY = month === 12 ? year + 1 : year;
  const dim = new Date(year, month, 0).getDate();
  /** Số ngày tính từ đầu tháng đang đối chiếu (0 = trước tháng, > số ngày tháng = tháng sau). @param {{ d: number; mo: number; y: number }} p */
  const absDay = p => {
    if (p.y === year && p.mo === month) return p.d;
    if (p.y < year || (p.y === year && p.mo < month)) return 0;
    return Math.min(62, p.y === nextY && p.mo === nextM ? dim + p.d : dim + 31);
  };
  let added = 0, skipped = 0;
  (files || []).forEach(f => {
    const a = f.account === "bm" ? "bm" : "dv";
    (f.deposits || []).forEach((x) => {
      /** @type {HniBankDep | null} */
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
    // Sao kê phủ từ ngày nào tới ngày nào (để biết giấy nộp nào đã quá hạn mà chưa thấy tiền vào)
    if (f.toP) {
      const to = absDay(f.toP), from = f.fromP ? Math.max(1, absDay(f.fromP)) : 1;
      if (to >= from) { rng[a].push([from, to]); cov[a] = Math.max(cov[a] || 0, to); }
    }
  });
  const fileNames = (base.files || []).concat((files || []).map(f => f.fileName || "").filter(Boolean));
  const out = sanitizeBankDeps({ items, cov, rng, files: Array.from(new Set(fileNames)), at: Date.now() });
  const truncated = Math.max(0, items.length - ((out && out.items) ? out.items.length : 0));
  return { bankDeps: out, added, skipped, truncated };
}

// Ngày nộp tiền kế tiếp sau ngày X (ngày không nghỉ: không phải CN / lễ / T7 không nộp). Trả số ngày tuyệt đối (> số ngày tháng = tháng sau).
/** @param {number} year @param {number} month */
export function getNextMonthHolidaySet(year, month) {
  const nY = month === 12 ? year + 1 : year, nM = month === 12 ? 1 : month + 1;
  const set = new Set(BANK_FIXED_HOLIDAYS[nM] || []);
  try {
    const nm = (typeof db === "object" && db) ? db[`${nY}-${String(nM).padStart(2, "0")}`] : null;
    if (nm && Array.isArray(nm.holidays)) nm.holidays.forEach(h => { const n = Number(h); if (Number.isInteger(n)) set.add(n); });
  } catch (e) { swallow(e, "13-bank-deposit-reconcile:147"); }
  return set;
}
/**
 * @param {number} dayNum
 * @param {(dayNum: number) => HniDayMeta} metaFn
 * @param {number} year
 * @param {number} month
 * @param {Set<number>} [nextHolidaysOpt]
 */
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
/**
 * @param {(dayNum?: number, optCtx?: HniMonthCtx) => HniDayCalc} calcFn
 * @param {(dayNum?: number, optCtx?: HniMonthCtx) => HniDayMeta} metaFn
 * @param {number} year
 * @param {number} month
 */
export function buildBankDepositSlips(calcFn, metaFn, year, month) {
  const dim = new Date(year, month, 0).getDate();
  const carried = getDebtMergeCarriedMap(calcFn);
  const nextMerge = findNextMonthMerge(calcFn, year, month); // V27.5: tiền cuối tháng nằm trong giấy nộp đầu tháng sau
  if (nextMerge) nextMerge.days.forEach(d => { carried[d] = nextMerge.day; });
  /** @type {HniBankSlip[]} */
  const slips = [];
  for (let x = 1; x <= dim; x++) {
    if (hasOwn(carried, String(x))) continue;
    const c = calcFn(x);
    if (!c || !c.meta || !c.meta.valid) continue;
    const exp = getNextBankDepositDay(x, metaFn, year, month);
    /** @type {[string, number, number][]} */ ([["bm", c.sumSplitBM, c.splitTargetBM], ["dv", c.sumSplitDV, c.splitTargetDV]]).forEach(([acc, slipAmt, target]) => {
      const split = Math.round(Number(slipAmt) || 0);
      const tgt = Math.round(Number(target) || 0);
      const amt = split > 0 ? split : (tgt > 0 ? tgt : 0);
      if (amt <= 0) return;
      slips.push({ day: x, acc, amt, fromTarget: !(split > 0), chain: Array.isArray(c.debtChainDays) && c.debtMerged ? c.debtChainDays.slice() : [x], exp });
    });
    // V20.1: hôm nộp 2 lần — lần nộp trước (ô Tiền nộp trong ngày) là 1 khoản nộp riêng, nộp ngay trong ngày đó.
    /** @type {[string, number][]} */ ([["bm", c.nopDayERP], ["dv", c.nopDayDV]]).forEach(([acc, v]) => {
      const amt = Math.round(Number(v) || 0);
      if (amt > 0) slips.push({ day: x, acc, amt, fromTarget: false, chain: [x], exp: x, inDay: true });
    });
  }
  return slips;
}

// Đối chiếu thuần (không đụng DOM) -> rows theo từng giấy nộp, khoản tiền vào chưa khớp, CRM theo ngày.
/** @param {HniBankSlip[]} slips @param {HniBankDeps | null} bankDeps @param {{ daysInMonth?: number }} opts */
export function reconcileBankDeposits(slips, bankDeps, opts) {
  const o = opts || {};
  const dim = Number(o.daysInMonth) || 31;
  /** @type {HniBankDeps} */
  const bd = sanitizeBankDeps(bankDeps) || { items: [], cov: {} };
  const deps = bd.items.map((it, i) => ({ ...it, idx: i, abs: it.n ? dim + it.d : it.d, used: false }));
  const tt = deps.filter(x => !x.crm);
  const crm = deps.filter(x => x.crm);
  /** @type {HniBankSlipRow[]} */
  const rows = [];
  ["bm", "dv"].forEach(acc => {
    const ss = slips.filter(s => s.acc === acc).sort((a, b) => (a.day - b.day) || ((b.inDay ? 1 : 0) - (a.inDay ? 1 : 0))).map(s => /** @type {HniBankSlipRow} */ ({ ...s, st: "", deps: [], groupDays: null, crmAmt: 0 }));
    const pool = tt.filter(x => x.a === acc).sort((a, b) => (a.abs - b.abs) || String(a.t).localeCompare(String(b.t)));
    /** @param {HniBankSlip} s @param {HniReconDep} x */
    const inWin = (s, x) => (x.abs > s.day || (s.inDay && x.abs === s.day)) && x.abs <= Math.max(s.exp, s.day + 1) + BANK_DEP_WINDOW_DAYS - 1;
    // CRM nộp trong khoảng (giấy nộp trước, ngày nộp của phiếu này]; giấy nộp CUỐI tháng còn được tính CRM đầu tháng sau
    // (n: true) tới ngày nộp dự kiến của nó (vì không còn giấy nộp nào khác trong tháng nhận các khoản này).
    /** @param {HniBankSlip} s @param {number} prevDay @param {boolean} isLast */
    const crmFor = (s, prevDay, isLast) => crm.filter(x => x.a === acc && !x.used && x.abs > prevDay
      && (x.abs <= s.day || (isLast && x.n && x.abs <= s.exp)));
    // B1: khớp đúng số tiền. V29.0: xét hết các giấy nộp có tiền vào ĐÚNG ngày dự kiến trước, rồi mới tới giấy nộp trễ;
    // nếu không, giấy nộp bị thiếu tiền sẽ lấy mất khoản cùng số tiền của ngày sau và app báo thiếu nhầm ngày.
    [true, false].forEach(onTime => ss.forEach(s => {
      if (s.st) return;
      const pick = pool.find(x => !x.used && inWin(s, x) && x.amt === s.amt && (!onTime || x.abs === s.exp));
      if (!pick) return;
      pick.used = true; s.deps = [pick]; s.st = "ok";
    }));
    // B2: 1 lần nộp cho 2–4 giấy nộp liên tiếp chưa khớp (VD in phiếu riêng từng ngày nhưng nộp chung)
    for (let i = 0; i < ss.length; i++) {
      if (ss[i].st) continue;
      let sum = 0;
      /** @type {HniBankSlipRow[]} */
      const grp = [];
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
      const seen = bd.rng?.[acc] || [];
      if (!seen.length && !pool.length) s.st = "nodata";
      else if (seen.some(([f, t]) => s.exp >= f && s.exp <= t)) s.st = "missing";
      else s.st = "pending";
    });
    ss.forEach(s => {
      const got = s.st === "ok_group" ? null : s.deps.reduce((a, x) => a + x.amt, 0);
      rows.push({ ...s, got, diff: (s.st === "diff") ? ((got || 0) - s.amt) : 0, deps: s.deps.map((x) => ({ d: x.d, n: !!x.n, t: x.t, ref: x.ref, amt: x.amt, crm: !!x.crm })) });
    });
  });
  // CRM chưa gắn vào giấy nộp nào -> liệt kê riêng theo tài khoản & ngày (không tính là lỗi)
  /** @type {Record<string, { d: number, n: boolean, acc: string, total: number, items: Partial<HniReconDep>[], used: boolean }>} */
  const crmByDay = {};
  crm.forEach(x => {
    const k = `${x.a}|${x.n ? `n${x.d}` : String(x.d)}`;
    if (!crmByDay[k]) crmByDay[k] = { d: x.d, n: !!x.n, acc: x.a, total: 0, items: [], used: true };
    crmByDay[k].total += x.amt; crmByDay[k].items.push({ t: x.t, ref: x.ref, amt: x.amt, used: x.used });
    if (!x.used) crmByDay[k].used = false;
  });
  const unmatched = tt.filter(x => !x.used).map(x => ({ a: x.a, d: x.d, n: !!x.n, t: x.t, ref: x.ref, amt: x.amt, prevMonthHint: !x.n && x.d <= 3 }));
  /** @type {Record<string, { slip: number, tt: number, crm: number }>} */
  const totals = {};
  ["bm", "dv"].forEach(acc => {
    totals[acc] = {
      slip: slips.filter(s => s.acc === acc).reduce((a, s) => a + s.amt, 0),
      tt: tt.filter(x => x.a === acc && !x.n).reduce((a, x) => a + x.amt, 0),
      crm: crm.filter(x => x.a === acc && !x.n).reduce((a, x) => a + x.amt, 0)
    };
  });
  rows.sort((a, b) => (a.day - b.day) || a.acc.localeCompare(b.acc));
  /** @type {Record<string, number>} */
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
  return reconcileBankDeposits(slips, m.bankDeps, { daysInMonth: dim });
}

// ---------- Giao diện ----------
/** @param {string} a */
export function bankAccLabel(a) { return a === "bm" ? "Bán máy" : "Dịch vụ"; }
/** @param {{ d: number; n?: number | boolean; t?: string }} x */
export function bankDepDateLabel(x) {
  const mo = x.n ? (currentMonth === 12 ? 1 : currentMonth + 1) : currentMonth;
  return `${String(x.d).padStart(2, "0")}/${String(mo).padStart(2, "0")}${x.t ? " " + x.t : ""}`;
}
/** @type {Record<string, { ico: string; txt: string; cls: string; bg: string }>} */
export const BANK_REC_STATUS = {
  ok: { ico: "✅", txt: "Khớp", cls: "u-c-15803d", bg: "u-b-f0fdf4" },
  ok_group: { ico: "✅", txt: "Khớp (nộp chung)", cls: "u-c-15803d", bg: "u-b-f0fdf4" },
  ok_crm: { ico: "✅", txt: "Khớp (có CRM)", cls: "u-c-15803d", bg: "u-b-f0fdf4" },
  diff: { ico: "⚠️", txt: "Lệch số tiền", cls: "u-c-b45309", bg: "u-b-fffbeb" },
  missing: { ico: "🚨", txt: "Chưa thấy tiền vào", cls: "u-c-b91c1c", bg: "u-b-fef2f2" },
  pending: { ico: "⏳", txt: "Chờ sao kê", cls: "u-c-475569", bg: "u-b-f8fafc" },
  nodata: { ico: "—", txt: "Chưa nạp sao kê", cls: "u-c-64748b", bg: "u-b-f8fafc" }
};

export function ensureBankReconcileModalEl() {
  let el = document.getElementById("bankReconcileModal");
  if (el) return el;
  el = document.createElement("div");
  el.className = "modal-backdrop no-print";
  el.id = "bankReconcileModal";
  el.addEventListener("click", e => { if (e.target === el) closeBankReconcileModal(); });
  setHtml(el, `
    <div class="modal u-mw-1000px_mh-92vh_oy-auto">
      <div class="u-d-flex_jc-space-between-0122">
        <h3 id="bankReconcileTitle" class="u-m-0_c-1d4ed8">🏦 Đối chiếu tiền nộp ngân hàng</h3>
        <button type="button" class="btn-white btn-sm u-b-1px-solid-border" data-act-click="closeBankReconcileModal()">✕ Đóng</button>
      </div>
      <div id="bankReconcileBody"></div>
    </div>`);
  document.body.appendChild(el);
  return el;
}
export function closeBankReconcileModal() {
  const el = document.getElementById("bankReconcileModal");
  if (el) { el.classList.remove("open"); el.dataset.targetMk = ""; }
  setBankRecPendingFiles([]);
}
