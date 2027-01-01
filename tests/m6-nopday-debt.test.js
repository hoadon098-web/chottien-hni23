"use strict";
// V20.1: Tiền nộp trong ngày (nopDay_ERP / nopDay_DV) trừ vào công nợ — rà mọi tình huống công nợ T7 / CN / lễ / đầu-cuối tháng.
const test = require("node:test");
const assert = require("node:assert/strict");
const { createM5Sandbox } = require("./helpers/m5-sandbox.js");

const sb = createM5Sandbox();
const Y = 2026, M = 12; // 01/12/2026 là Thứ Ba; T7: 5,12,19,26; CN: 6,13,20,27

function newMonth(opts = {}) {
  const m = JSON.parse(sb.$eval(`JSON.stringify(ensureMonth())`));
  m.days = {};
  m.holidays = opts.holidays || [];
  m.defaultSatSubmit = opts.defaultSat || "Có";
  m.prevERP = opts.prevERP || 0;
  m.prevDV = opts.prevDV || 0;
  return m;
}
function setDay(m, n, { erp = 0, dv = 0, nopE = 0, nopD = 0, sat = "", ov = null } = {}) {
  const d = JSON.parse(sb.$eval(`JSON.stringify(createEmptyDay())`));
  d.vals.erp[0] = erp;
  d.vals.dv098[0] = dv;
  if (nopE) d.nopDay_ERP = nopE;
  if (nopD) d.nopDay_DV = nopD;
  if (sat) d.satSubmit = sat;
  if (ov) d.debtOverride = { n1_erp: null, n1_dv: null, n2_erp: null, n2_dv: null, ...ov };
  m.days[n] = d;
}
function calc(m, n) {
  sb.__m6Month = m;
  return JSON.parse(sb.$eval(`(() => { const c = calcDay(${n}, { m: __m6Month, year: ${Y}, month: ${M} }); return JSON.stringify({ tongBM: c.tongBM, tongDV: c.tongDV, n1_erp: c.n1_erp, n1_dv: c.n1_dv, n2_erp: c.n2_erp, n2_dv: c.n2_dv, totalDebtERP: c.totalDebtERP, totalDebtDV: c.totalDebtDV, isOff: c.meta.isOff }); })()`));
}

test("V20.1 nopDay: ngày thường — trừ vào tổng công nợ chính ngày đó, ngày sau không đổi", () => {
  const m = newMonth();
  setDay(m, 9, { erp: 10_000_000, dv: 3_000_000, nopE: 4_000_000, nopD: 1_000_000 });
  setDay(m, 10, { erp: 2_000_000, dv: 500_000 });
  const c9 = calc(m, 9), c10 = calc(m, 10);
  assert.equal(c9.totalDebtERP, 6_000_000);
  assert.equal(c9.totalDebtDV, 2_000_000);
  assert.equal(c10.n1_erp, 0);
  assert.equal(c10.totalDebtERP, 2_000_000);
  assert.equal(c10.totalDebtDV, 500_000);
});

test("V20.1 nopDay: không nhập thì kết quả y như công thức cũ (tổng = trong ngày + N-1 + N-2)", () => {
  const m = newMonth({ defaultSat: "Không" });
  for (let n = 1; n <= 31; n++) setDay(m, n, { erp: 1_000_000 * n, dv: 100_000 * n });
  for (let n = 1; n <= 31; n++) {
    const c = calc(m, n);
    assert.equal(c.totalDebtERP, c.tongBM + c.n1_erp + c.n2_erp, `ngày ${n}`);
    assert.equal(c.totalDebtDV, c.tongDV + c.n1_dv + c.n2_dv, `ngày ${n}`);
  }
});

test("V20.1 nopDay: T6 nộp 2 lần -> T7 không nộp & CN chỉ dồn phần chưa nộp", () => {
  const m = newMonth();
  setDay(m, 11, { erp: 8_000_000, dv: 2_000_000, nopE: 5_000_000, nopD: 500_000 });
  setDay(m, 12, { erp: 3_000_000, dv: 1_000_000, sat: "Không" });
  setDay(m, 13, { erp: 1_000_000, dv: 200_000 });
  const c11 = calc(m, 11), c12 = calc(m, 12), c13 = calc(m, 13);
  assert.equal(c11.totalDebtERP, 3_000_000);
  assert.equal(c12.isOff, true);
  assert.equal(c12.n1_erp, 3_000_000, "T7 N-1 = tiền T6 còn lại sau khi nộp");
  assert.equal(c12.n1_dv, 1_500_000);
  assert.equal(c12.totalDebtERP, 6_000_000);
  assert.equal(c13.n1_erp, 3_000_000, "CN N-1 = tiền T7");
  assert.equal(c13.n2_erp, 3_000_000, "CN N-2 = phần T6 còn lại");
  assert.equal(c13.totalDebtERP, 7_000_000);
  assert.equal(c13.totalDebtERP, c12.totalDebtERP + c13.tongBM, "CN = tổng T7 + tiền CN");
  assert.equal(c13.totalDebtDV, c12.totalDebtDV + c13.tongDV);
});

test("V20.1 nopDay: T7 có nộp (nộp 2 lần) -> CN chỉ dồn phần chưa nộp", () => {
  const m = newMonth();
  setDay(m, 19, { erp: 6_000_000, dv: 1_000_000, nopE: 2_000_000 });
  setDay(m, 20, { erp: 500_000 });
  const c19 = calc(m, 19), c20 = calc(m, 20);
  assert.equal(c19.isOff, false);
  assert.equal(c19.totalDebtERP, 4_000_000);
  assert.equal(c20.n1_erp, 4_000_000);
  assert.equal(c20.n1_dv, 1_000_000);
  assert.equal(c20.n2_erp, 0);
  assert.equal(c20.totalDebtERP, 4_500_000);
});

test("V20.1 nopDay: nhập trên ngày nghỉ (CN) rồi ngày lễ kế tiếp -> tổng luôn cộng dồn đúng", () => {
  const m = newMonth({ holidays: [21] });
  setDay(m, 19, { erp: 6_000_000 });
  setDay(m, 20, { erp: 1_000_000, nopE: 4_000_000 }); // CN đi nộp bớt
  setDay(m, 21, { erp: 2_000_000 }); // Thứ Hai nghỉ lễ
  setDay(m, 22, { erp: 500_000 });
  const c20 = calc(m, 20), c21 = calc(m, 21), c22 = calc(m, 22);
  assert.equal(c20.totalDebtERP, 6_000_000 + 1_000_000 - 4_000_000);
  assert.equal(c21.isOff, true);
  assert.equal(c21.totalDebtERP, c20.totalDebtERP + 2_000_000, "Lễ = tổng CN (đã trừ) + tiền lễ");
  assert.equal(c22.isOff, false);
  assert.equal(c22.totalDebtERP, 500_000);
});

test("V20.1 nopDay: ô N-1 / N-2 chỉnh tay vẫn giữ đúng số nhập tay", () => {
  const m = newMonth();
  setDay(m, 11, { erp: 8_000_000, nopE: 5_000_000 });
  setDay(m, 12, { erp: 3_000_000, sat: "Không", ov: { n1_erp: 7_777_000 } });
  const c12 = calc(m, 12);
  assert.equal(c12.n1_erp, 7_777_000);
  assert.equal(c12.totalDebtERP, 3_000_000 + 7_777_000);
});

test("V20.1 nopDay: đầu tháng (ngày 1 nghỉ) lấy tồn tháng trước; cuối tháng tổng đã trừ để chuyển sang tháng sau", () => {
  const m = newMonth({ holidays: [1], prevERP: 9_000_000, prevDV: 1_000_000 });
  setDay(m, 1, { erp: 1_000_000, nopE: 2_000_000 });
  const c1 = calc(m, 1);
  assert.equal(c1.n1_erp, 9_000_000);
  assert.equal(c1.totalDebtERP, 9_000_000 + 1_000_000 - 2_000_000);
  setDay(m, 31, { erp: 5_000_000, dv: 700_000, nopE: 1_500_000, nopD: 700_000 });
  const c31 = calc(m, 31);
  assert.equal(c31.totalDebtERP, 3_500_000);
  assert.equal(c31.totalDebtDV, 0);
});

test("V20.1 nopDay: số 0 không ghi vào dữ liệu đồng bộ, số khác 0 được giữ qua đồng bộ & gộp 3 chiều", () => {
  const r = JSON.parse(sb.$eval(`(() => {
    const d0 = createEmptyDay();
    const c0 = extractDayForCloud(d0);
    const d1 = createEmptyDay(); d1.nopDay_ERP = 1200000; d1.nopDay_DV = 300000;
    const c1 = extractDayForCloud(d1);
    // QL nhập trên máy (base chưa có, Cloud chưa có) -> bản gộp giữ số mới
    const merged = mergeDayThreeWay(c0, c1, c0, false, -1).merged;
    // QL xóa về 0 trên máy trong khi Cloud vẫn còn số cũ -> bản gộp xóa theo máy
    const cleared = extractDayForCloud(mergeDayThreeWay(c1, c0, c1, false, -1).merged);
    // NV quầy (chỉ ghi ô của mình) không được sửa ô này
    const staffTry = mergeDayThreeWay(c0, c1, c0, true, 0).merged;
    return JSON.stringify({ has0: Object.prototype.hasOwnProperty.call(c0, "nopDay_ERP"), e: c1.nopDay_ERP, d: c1.nopDay_DV, me: merged.nopDay_ERP, md: merged.nopDay_DV, cl: cleared.nopDay_ERP ?? 0, st: staffTry.nopDay_ERP ?? 0 });
  })()`));
  assert.equal(r.has0, false);
  assert.equal(r.e, 1_200_000);
  assert.equal(r.d, 300_000);
  assert.equal(r.me, 1_200_000);
  assert.equal(r.md, 300_000);
  assert.equal(r.cl, 0);
  assert.equal(r.st, 0);
});

// ---------- Giấy nộp MB chỉ in phần còn lại (V20.1) ----------
const DEN = [500000, 200000, 100000, 50000, 20000, 10000, 5000, 2000, 1000];
function denomsFor(amount) {
  const out = Array(9).fill(0); let r = amount;
  DEN.forEach((v, k) => { out[k] = Math.floor(r / v); r -= out[k] * v; });
  return out;
}
function setCashDay(m, n, opts) {
  setDay(m, n, opts);
  m.days[n].staffDenoms[0] = denomsFor((opts.erp || 0) + (opts.dv || 0));
}
function calcSlip(m, n) {
  sb.__m6Month = m;
  return JSON.parse(sb.$eval(`(() => { const c = calcDay(${n}, { m: __m6Month, year: ${Y}, month: ${M} }); return JSON.stringify({ t: c.totalDebtERP, tdv: c.totalDebtDV, tBM: c.splitTargetBM, tDV: c.splitTargetDV, sBM: c.sumSplitBM, sDV: c.sumSplitDV, dBM: c.diffSplitBM, dDV: c.diffSplitDV, rem: c.remDenoms, dep: c.depositedBeforeAmt, merged: c.debtMerged, ok: getSplitStatusBanner(c.diffSplitBM, c.diffSplitDV, c.remDenoms).cls }); })()`));
}

test("V20.1 giấy nộp: ngày thường nộp 2 lần -> giấy nộp = phần còn lại, chia tờ khớp, không báo lệch", () => {
  const m = newMonth();
  setCashDay(m, 9, { erp: 12_000_000, dv: 3_000_000, nopE: 5_000_000, nopD: 1_000_000 });
  const c = calcSlip(m, 9);
  assert.equal(c.tBM, 7_000_000);
  assert.equal(c.tDV, 2_000_000);
  assert.equal(c.tBM, c.t, "Giấy nộp BM = Tổng công nợ ERP");
  assert.equal(c.tDV, c.tdv, "Giấy nộp DV = Tổng công nợ 098");
  assert.equal(c.sBM, 7_000_000);
  assert.equal(c.sDV, 2_000_000);
  assert.deepEqual(c.rem, Array(9).fill(0));
  assert.equal(c.dep, 6_000_000);
  assert.equal(c.ok, "ok");
});

test("V20.1 giấy nộp: không nhập thì chia tờ như cũ", () => {
  const m = newMonth();
  setCashDay(m, 9, { erp: 12_000_000, dv: 3_000_000 });
  const c = calcSlip(m, 9);
  assert.equal(c.tBM, 12_000_000);
  assert.equal(c.sBM + c.sDV, 15_000_000);
  assert.equal(c.dep, 0);
  assert.equal(c.ok, "ok");
});

test("V20.1 giấy nộp: chuỗi gộp T6 (nộp 2 lần) -> T7 không nộp -> CN: phiếu CN = tổng công nợ CN, khớp tờ", () => {
  const m = newMonth();
  setCashDay(m, 11, { erp: 8_000_000, dv: 2_000_000, nopE: 5_000_000, nopD: 500_000 });
  setCashDay(m, 12, { erp: 3_000_000, dv: 1_000_000, sat: "Không" });
  setCashDay(m, 13, { erp: 1_000_000, dv: 200_000 });
  const c13 = calcSlip(m, 13);
  assert.equal(c13.merged, true);
  assert.equal(c13.tBM, c13.t);
  assert.equal(c13.tDV, c13.tdv);
  assert.equal(c13.sBM, c13.t);
  assert.equal(c13.sDV, c13.tdv);
  assert.equal(c13.dep, 5_500_000, "Tách đúng số T6 đã nộp trước khỏi tổng tờ của chuỗi");
  assert.deepEqual(c13.rem, Array(9).fill(0));
  assert.equal(c13.ok, "ok");
});

test("V20.1 đối chiếu sao kê: lần nộp trước trong ngày là 1 khoản riêng, khớp với tiền vào cùng ngày", () => {
  const m = newMonth();
  setCashDay(m, 9, { erp: 12_000_000, dv: 3_000_000, nopE: 5_000_000 });
  sb.__m6Month = m;
  const r = JSON.parse(sb.$eval(`(() => {
    const ctx = { m: __m6Month, year: ${Y}, month: ${M} };
    const slips = buildBankDepositSlips(x => calcDay(x, ctx), x => getDayMeta(x, ctx), ${Y}, ${M});
    const s9 = slips.filter(s => s.day === 9);
    const rec = reconcileBankDeposits(s9, { items: [ { a: "bm", d: 9, t: "14:00", ref: "FT1", amt: 5000000 }, { a: "bm", d: 10, t: "08:00", ref: "FT2", amt: 7000000 }, { a: "dv", d: 10, t: "08:05", ref: "FT3", amt: 3000000 } ], cov: {} }, { daysInMonth: 31, todayAbs: 31 });
    return JSON.stringify({ s9: s9.map(s => [s.acc, s.amt, !!s.inDay]), st: rec.rows.map(x => [x.acc, x.amt, x.st]) });
  })()`));
  assert.deepEqual(r.s9.sort(), [["bm", 5_000_000, true], ["bm", 7_000_000, false], ["dv", 3_000_000, false]].sort());
  r.st.forEach(([acc, amt, st]) => assert.ok(String(st).startsWith("ok"), `${acc} ${amt} -> ${st}`));
});

// ---------- V30.4: tờ đã nộp trước lấy theo tiền ca 1 (lỗi ngày 31/12/2026) ----------
function shiftDay(m, n, { erp, dv, nopE, nopD, den, ca1 }) {
  setDay(m, n, { erp, dv, nopE, nopD });
  den.forEach((row, s) => { m.days[n].staffDenoms[s] = row; });
  ca1.forEach(s => { m.days[n].staffShifts[s] = "ca1"; });
}
function calcNotes(m, n, y = Y, mo = M) {
  sb.__m6Month = m;
  return JSON.parse(sb.$eval(`(() => { const c = calcDay(${n}, { m: __m6Month, year: ${y}, month: ${mo} }); return JSON.stringify({ dep: c.depositedDenoms, pool: c.splitPool, bm: c.splitBM, dv: c.splitDV, guess: c.depositedGuessed, ok: getSplitStatusBanner(c.diffSplitBM, c.diffSplitDV, c.remDenoms).cls }); })()`));
}
const CA1_A = [6, 8, 0, 0, 0, 0, 0, 0, 0], CA1_B = [3, 1, 1, 0, 0, 0, 0, 0, 0], CA2 = [102, 0, 4, 1, 0, 2, 0, 0, 0];
const DAY31 = { erp: 53_810_000, dv: 4_060_000, nopE: 4_600_000, nopD: 1_800_000, den: [CA1_A, CA2, CA1_B], ca1: [0, 2] };

test("V30.4: nộp hết tiền ca 1 giữa ngày -> giấy nộp cuối ngày chỉ còn đúng các tờ của ca 2", () => {
  const m = newMonth();
  shiftDay(m, 31, DAY31);
  const c = calcNotes(m, 31);
  assert.deepEqual(c.dep, [9, 9, 1, 0, 0, 0, 0, 0, 0]);
  assert.deepEqual(c.pool, CA2);
  assert.deepEqual(c.bm, [98, 0, 2, 0, 0, 1, 0, 0, 0]);
  assert.deepEqual(c.dv, [4, 0, 2, 1, 0, 1, 0, 0, 0]);
  assert.equal(c.guess, false);
  assert.equal(c.ok, "ok");
});

test("V30.4: tờ ca 1 không ghép được số đã nộp -> vẫn chia như cũ và báo là ước tính", () => {
  const m = newMonth();
  shiftDay(m, 30, { ...DAY31, ca1: [] });
  const c = calcNotes(m, 30);
  assert.deepEqual(c.dep, [12, 2, 0, 0, 0, 0, 0, 0, 0]);
  assert.equal(c.guess, true);
  shiftDay(m, 29, { ...DAY31, nopE: 9_000_000 }); // nộp nhiều hơn tiền ca 1
  assert.equal(calcNotes(m, 29).guess, true);
});

test("V30.4: ngày nghỉ gộp tiền hôm trước, nộp gộp nhiều ngày cũng trừ đúng tờ ca 1", () => {
  const m = newMonth();
  shiftDay(m, 19, DAY31); // Thứ Bảy
  shiftDay(m, 20, { erp: 500_000, dv: 0, den: [[1, 0, 0, 0, 0, 0, 0, 0, 0]], ca1: [] }); // Chủ nhật
  const conLai = CA2.map((x, k) => x + (k === 0 ? 1 : 0));
  assert.deepEqual(calcNotes(m, 20).pool, conLai);
  sb.__m6Month = m;
  assert.deepEqual(JSON.parse(sb.$eval(`JSON.stringify(sumMergeRange(x => calcDay(x, { m: __m6Month, year: ${Y}, month: ${M} }), 19, 20).avail)`)), conLai);
});

test("V30.4: 01/01 nghỉ lễ gộp tiền 31/12 -> trừ đúng tờ đã nộp của tháng trước", () => {
  const dec = newMonth();
  shiftDay(dec, 31, DAY31);
  const jan = newMonth({ holidays: [1], prevERP: 53_810_000 - 4_600_000, prevDV: 4_060_000 - 1_800_000 });
  sb.__m6Dec = dec;
  sb.$eval(`db["2026-12"] = __m6Dec`);
  const c = calcNotes(jan, 1, 2027, 1);
  assert.deepEqual(c.dep, [9, 9, 1, 0, 0, 0, 0, 0, 0]);
  assert.deepEqual(c.pool, CA2);
});

test("V30.4: số tờ Quản lý nhập thắng tờ Ca 1, nhập trống hoặc bỏ tiền nộp thì về tự động", () => {
  const m = newMonth();
  shiftDay(m, 31, DAY31);
  m.days[31].nopDay_Den = [11, 4, 1, 0, 0, 0, 0, 0, 0]; // 6.400.000đ
  let c = calcNotes(m, 31);
  assert.deepEqual(c.dep, [11, 4, 1, 0, 0, 0, 0, 0, 0]);
  assert.deepEqual(c.pool, [100, 5, 4, 1, 0, 2, 0, 0, 0]);
  assert.equal(c.ok, "ok");
  m.days[30] = { ...m.days[31], nopDay_Den: Array(9).fill(0) };
  assert.deepEqual(calcNotes(m, 30).dep, [9, 9, 1, 0, 0, 0, 0, 0, 0]);
  m.days[29] = { ...m.days[31], nopDay_ERP: 0, nopDay_DV: 0 };
  assert.deepEqual(calcNotes(m, 29).dep, Array(9).fill(0));
  m.days[28] = { ...m.days[31], nopDay_Den: [0, 0, 0, 0, 0, 0, 0, 0, 99] }; // nhiều hơn số tờ đang có: không ra số âm
  c = calcNotes(m, 28);
  assert.ok(c.pool.every(x => x >= 0));
});

test("V30.4: số tờ đã nộp đồng bộ giữa các máy, nhân viên không sửa được, ngày cũ không đổi dữ liệu", () => {
  const r = JSON.parse(sb.$eval(`(() => {
    const c0 = extractDayForCloud(createEmptyDay());
    const d1 = createEmptyDay(); d1.nopDay_ERP = 500000; d1.nopDay_Den = [1,0,0,0,0,0,0,0,0];
    const c1 = extractDayForCloud(d1);
    return JSON.stringify({ has0: "nopDay_Den" in c0, c1: c1.nopDay_Den,
      them: mergeDayThreeWay(c0, c1, c0, false, -1).merged.nopDay_Den,
      xoa: extractDayForCloud(mergeDayThreeWay(c1, c0, c1, false, -1).merged).nopDay_Den ?? null,
      mayKhac: mergeDayThreeWay(c0, c0, c1, false, -1).merged.nopDay_Den,
      nv: mergeDayThreeWay(c0, c1, c0, true, 0).merged.nopDay_Den ?? null });
  })()`));
  const mot = [1, 0, 0, 0, 0, 0, 0, 0, 0];
  assert.deepEqual(r, { has0: false, c1: mot, them: mot, xoa: null, mayKhac: mot, nv: null });
});
