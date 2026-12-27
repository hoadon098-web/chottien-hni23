"use strict";
// V29.0: lỗi tìm được khi rà soát toàn dự án (đối chiếu ngân hàng, chia tờ sau khi sửa công nợ, phiếu in, sao lưu).
const { test, beforeEach, after } = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");
const { makeKit } = require("./helpers/app-kit.js");

const kit = makeKit();
const { sb } = kit;
/** @type {any} */ let m;
beforeEach(() => { m = kit.reset({ year: 2026, month: 12, day: 13 }); });
after(() => kit.done());

const plain = (x) => JSON.parse(JSON.stringify(x));
const phieu = (day, amt, exp = day + 1, acc = "bm") => ({ day, acc, amt, exp, chain: [day], fromTarget: false });
const vao = (d, amt, ref, a = "bm") => ({ a, d, t: "09:00", ref, amt });
const trangThai = (slips, bankDeps) => sb.reconcileBankDeposits(slips, bankDeps, { daysInMonth: 31 }).rows.map(r => `${r.day}:${r.st}`);
const ngay = (d, mo = 12, y = 2026) => ({ d, mo, y, t: "" });
const saoKe = (from, to, deposits, account = "bm") => ({ account, fileName: `${account}-${from.d}-${to.d}.xlsx`, fromP: from, toP: to, deposits });
const nop = (d, amt, ref, mo = 12) => ({ d, mo, y: 2026, t: "09:00", ref, amt, crm: false, desc: "" });

test("Đối chiếu ngân hàng: hai giấy nộp cùng số tiền, thiếu lần nộp trước thì báo đúng ngày bị thiếu", () => {
  const bd = { items: [vao(4, 5000000, "TT2")], cov: { bm: 10 } };
  assert.deepEqual(plain(trangThai([phieu(1, 5000000), phieu(3, 5000000)], bd)), ["1:missing", "3:ok"]);
  // nộp trễ vẫn khớp như cũ
  assert.deepEqual(plain(trangThai([phieu(1, 5000000)], bd)), ["1:ok"]);
});

test("Đối chiếu ngân hàng: chỉ nạp sao kê vài ngày thì ngày chưa nạp là Chờ sao kê, không báo thiếu tiền", () => {
  const nap = (cu, ...files) => sb.mergeBankDepsForMonth(cu, files, 2026, 12).bankDeps;
  const slips = [phieu(1, 1000000), phieu(8, 2000000), phieu(9, 3000000)];
  let bd = nap(null, saoKe(ngay(8), ngay(10), [nop(9, 2000000, "A")]));
  assert.deepEqual(plain(trangThai(slips, bd)), ["1:pending", "8:ok", "9:missing"]);
  // nạp thêm đoạn đầu tháng thì mới kết luận được
  bd = nap(bd, saoKe(ngay(28, 11), ngay(5), [nop(3, 7000000, "B")]));
  assert.deepEqual(plain(trangThai([slips[0], phieu(6, 1500000), slips[1], slips[2]], bd)), ["1:diff", "6:pending", "8:ok", "9:missing"]);
  // dữ liệu lưu từ bản trước (chỉ có ngày cuối) vẫn hiểu như cũ, kể cả sau khi nạp thêm
  const cu = { items: [vao(9, 9, "C", "dv")], cov: { bm: 10 } };
  assert.deepEqual(plain(trangThai([slips[0], slips[2]], cu)), ["1:missing", "9:missing"]);
  assert.deepEqual(plain(trangThai([phieu(6, 5)], nap(cu, saoKe(ngay(20), ngay(22), [nop(21, 8, "D")])))), ["6:missing"]);
  assert.deepEqual(plain(trangThai([phieu(14, 5)], nap(cu, saoKe(ngay(20), ngay(22), [nop(21, 8, "D")])))), ["14:pending"]);
});

test("Đối chiếu ngân hàng: hai máy nạp hai đoạn sao kê khác nhau thì gộp đủ các đoạn", () => {
  const nap = (f) => sb.mergeBankDepsForMonth(null, [f], 2026, 12).bankDeps;
  const a = { ...plain(m), bankDeps: plain(nap(saoKe(ngay(1), ngay(3), [nop(2, 1000000, "A")]))) };
  const b = { ...plain(m), bankDeps: plain(nap(saoKe(ngay(20), ngay(22), [nop(21, 2000000, "B")]))) };
  const bd = sb.mergeMonthMetaThreeWay({ ...plain(m), bankDeps: null }, a, b).bankDeps;
  assert.equal(bd.items.length, 2);
  assert.deepEqual(plain(trangThai([phieu(2, 5), phieu(9, 5), phieu(21, 6)], bd)), ["2:missing", "9:pending", "21:missing"]);
});

test("Đối chiếu ngân hàng: sao kê không có lần nộp nào vẫn được lưu để báo giấy nộp chưa thấy tiền vào", () => {
  const { bankDeps } = sb.mergeBankDepsForMonth(null, [saoKe(ngay(1), ngay(5), [])], 2026, 12);
  assert.deepEqual(plain(trangThai([phieu(2, 5)], bankDeps)), ["2:missing"]);
});

test("Sửa tay công nợ của ngày nộp gộp thì bỏ bản chia tờ cũ, giấy nộp in theo số mới", () => {
  // 12/12/2026 là T7, 13/12 là Chủ nhật
  m.days[12].vals.erp[0] = 10000000; m.days[12].staffDenoms[0][0] = 20;
  m.days[13].vals.erp[0] = 5000000; m.days[13].staffDenoms[0][0] = 10;
  m.days[13].debtMerge = "on";
  sb.invalidatePerfCaches();
  const c0 = sb.calcDay(13);
  assert.equal(c0.splitTargetBM, 15000000);
  m.days[13].splitBM = plain(c0.splitBM); m.days[13].splitDV = plain(c0.splitDV);
  sb.updDebtOverride(13, "n1_erp", "8000000");
  const c1 = sb.calcDay(13);
  assert.equal(c1.splitTargetBM, 13000000);
  assert.equal(c1.sumSplitBM, 13000000);
  m.days[13].splitBM = plain(c1.splitBM); m.days[13].splitDV = plain(c1.splitDV);
  sb.requireStaffPwForCloud = (_t, fn) => fn();
  sb.resetDebtOverride(13, "n1_erp");
  assert.equal(sb.calcDay(13).sumSplitBM, 15000000);
});

test("Sửa công nợ của ngày không nộp gộp thì giữ bản chia tờ Quản lý đã sửa", () => {
  m.days[13].vals.erp[0] = 5000000; m.days[13].staffDenoms[0][0] = 10; m.days[13].debtMerge = "off";
  m.days[13].splitBM = [9, 0, 0, 0, 0, 0, 0, 0, 0]; m.days[13].splitDV = [1, 0, 0, 0, 0, 0, 0, 0, 0];
  sb.updDebtOverride(13, "n1_erp", "8000000");
  assert.deepEqual(plain(m.days[13].splitBM), [9, 0, 0, 0, 0, 0, 0, 0, 0]);
});

test("Phiếu của người làm thay không in mã ERP của người cũ", () => {
  Object.assign(m.staff[2], { name: "An", fullName: "Nguyễn An", erpCode: "11111" });
  m.days[13].dayStaffOverrides = { 2: { name: "Bình", fullName: "Trần Bình", erpCode: "", bccs: "" } };
  assert.equal(sb.buildStaffSlipData(13, 2).erpCode, "");
  m.days[13].dayStaffOverrides[2].erpCode = "22222";
  assert.equal(sb.buildStaffSlipData(13, 2).erpCode, "22222");
  delete m.days[13].dayStaffOverrides[2];
  assert.equal(sb.buildStaffSlipData(13, 2).erpCode, "11111");
});

test("Sao lưu toàn bộ: tháng cũ chưa tải bản mới từ Cloud thì chưa tính là đã sao lưu", async () => {
  kit.set("currentMonth", 10); sb.ensureMonth().days[1].vals.erp[0] = 1000000;
  kit.set("currentMonth", 11); sb.ensureMonth().days[1].vals.erp[0] = 1000000;
  kit.set("currentMonth", 12);
  kit.login("manager");
  sb.requireStaffPwForCloud = (_t, fn) => fn();
  sb.downloadBlobFile = () => {};
  kit.ev("cloudLoadedMonths").add("2026-11");
  sb.exportJSON(false);
  assert.equal(sb.isMonthBackedUp("2026-11"), true);
  assert.equal(sb.isMonthBackedUp("2026-10"), false);
  kit.ev("cloudLoadedMonths").clear();
});

test("Tìm kiếm tháng: khoản chuyển chủ quyền đã nằm trong ô DV 098 không bị cộng hai lần", async () => {
  m.days[5].vals.dv098[1] = 1200000; // 1.000.000 trong báo cáo + 200.000 khoản đã nhận
  m.days[5].bccsCcqItems = [
    { id: "q1", label: "Chuyển chủ quyền", amount: 200000, status: "applied", applied: true, assignedStaffIdx: 1, hintStaffIdx: 1 },
    { id: "q2", label: "Chuyển chủ quyền", amount: 50000, status: "pending", applied: false, assignedStaffIdx: -1, hintStaffIdx: -1 }
  ];
  kit.set("currentMonth", 12); kit.set("monthSearchCorpusCache", null);
  sb.openMonthSearchModal(); sb.setMonthSearchCategory("val"); sb.renderMonthSearchResults();
  const rows = kit.ev("monthSearchLastResults").filter(x => x.day === 5);
  assert.equal(rows.length, 3);
  assert.match(kit.text("monthSearchSummaryBar"), /1\.250\.000 đ/);
});

test("Tin Telegram: nhân viên có BM và DV bù trừ nhau vẫn được tính vào từng bên", async () => {
  const T = await import(path.join(__dirname, "../worker/src/09-telegram-texts.js"));
  const vals = { erp: [0, 0, 0, 0, 0, 0, 0, 0, 0], bank: [0, 0, 0, 0, 0, 0, 0, 0, 0], dv098: [0, 0, 0, 0, 0, 0, 0, 0, 0], cmgs: [0, 0, 0, 0, 0, 0, 0, 0, 0], thukhac_dv: [0, 0, 0, 0, 0, 0, 0, 0, 0] };
  vals.erp[0] = 500000; vals.thukhac_dv[0] = -500000; vals.erp[1] = 2000000;
  const due = T.slotDueAmount(vals, 0);
  assert.equal(due.total, 0); assert.equal(due.bm, 500000);
  const txt = T.buildMonthTotalText({ storeName: "X", year: 2026, month: 12, days: { 1: { vals } }, monthStaff: [], uptoDay: 0 });
  assert.match(txt, /BM 2\.500\.000đ • DV -500\.000đ/);
  assert.match(T.buildStaffDayText({ storeName: "X", dateStr: "01/12", dayObj: { vals }, slot: 0, name: "An" }), /BM 500\.000đ • DV -500\.000đ/);
});

test("Hoàn tác một ô vừa sửa trả lại cả bản chia tờ mà lần sửa đó đã bỏ", () => {
  m.days[12].vals.erp[0] = 10000000; m.days[12].staffDenoms[0][0] = 20;
  m.days[13].vals.erp[0] = 5000000; m.days[13].staffDenoms[0][0] = 10;
  m.days[13].splitBM = [9, 0, 0, 0, 0, 0, 0, 0, 0]; m.days[13].splitDV = [1, 0, 0, 0, 0, 0, 0, 0, 0];
  sb.invalidatePerfCaches();
  assert.equal(sb.calcDay(13).splitTargetBM, 5000000);
  sb.updStaffDenom(13, 0, 0, "11");
  assert.equal(m.days[13].splitBM, null);
  sb.performAppUndo();
  assert.deepEqual(plain(m.days[13].splitBM), [9, 0, 0, 0, 0, 0, 0, 0, 0]);
  assert.equal(sb.calcDay(13).splitTargetBM, 5000000);
  // sau đó tiền trong ngày đã đổi ở chỗ khác thì không trả bản chia cũ
  sb.updStaffDenom(13, 0, 0, "11");
  m.days[13].staffDenoms[1][0] = 4;
  sb.performAppUndo();
  assert.equal(m.days[13].splitBM, null);
});

test("Xóa dữ liệu một nhân viên: báo trước khoản lên hộ đang chờ sẽ mất và số của người kia đổi", () => {
  Object.assign(m.staff[0], { name: "An" }); Object.assign(m.staff[1], { name: "Bình" });
  const d = m.days[13], key = kit.ev("CARD_RULES")[0].key;
  d.vals.erp[0] = 5000000; d.vals.erp[1] = 9000000; d.vals[key][0] = 4000000;
  d.cardItems = [{ id: "c1", key, staffIdx: 0, amount: 4000000, detail: "x" }];
  d.cardClaims[1] = [{ id: "c1", from: 0, ts: 1 }];
  const xem = (scope) => {
    kit.$("clearStaffScopeSel").value = scope; kit.$("clearStaffDaySel").value = "13"; kit.$("clearStaffSel").value = "0";
    sb.renderClearDataPreview();
    return kit.$("clearDataPreviewBox").innerHTML;
  };
  assert.match(xem("day"), /<strong>1<\/strong> khoản thẻ lên hộ.*số phải nộp của <strong>Bình<\/strong> sẽ đổi/);
  assert.match(xem("month"), /<strong>1<\/strong> khoản thẻ lên hộ/);
  d.cardClaims[1] = [];
  assert.doesNotMatch(xem("day"), /lên hộ/);
});
