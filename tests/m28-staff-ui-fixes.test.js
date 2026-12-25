"use strict";
// V25.0: 14 lỗi giao diện Nhân viên — số tờ, ô tiền, đơn bán sau khi chốt, khoản CK DV hai người cùng nhận, lời nhắn của Quản lý, sang ngày mới.
// @seams getLateReportDiffs, lateReportText, blockStaffSlipIfNotConfirmed, requestCloseStaffSlipModal, finishStaffSlipWithoutPrint, endStaffSession, getStaffDayEditRestriction, confirmStaffCashClose, getLateSaleStaff, addMgrNoteToConfirm, getMyDupCkClaims, sanitizeCkTaken, pickCkTaken, sharedPayloadBody, sanitizeReportSums, evalDenomQtyFormula, hasSplitNumbers, isOddStaffMoney, getStaffCloseWarnings, renderStaffNoticesHtml, jumpStaffToNewDay
const test = require("node:test");
const assert = require("node:assert/strict");
const { makeKit } = require("./helpers/app-kit.js");

const kit = makeKit();
const { sb, ev } = kit;
test.after(() => { sb.stopAccountWatchers(); sb.stopActiveDevicesWatcher(); kit.done(); });
test.beforeEach(() => { kit.reset(); });
const plain = (x) => JSON.parse(JSON.stringify(x));
const nine = (o) => Array.from({ length: 9 }, (_, s) => o[s] || 0);

test("Ô số tờ: nhận phép tính, sai dạng thì giữ số cũ", () => {
  const f = sb.evalDenomQtyFormula;
  assert.deepEqual(["12+5", "20-3", "2x10", "1.000", "5-3", "+5"].map(f), [17, 17, 20, 1000, 2, 5]);
  assert.deepEqual(["3-5", "1.5", "12+", "12 5", "abc", ""].map(f), [null, null, null, null, null, null]);
  assert.deepEqual(plain(sb.parseDenomQtyInput("12+5")), { qty: 17, warned: false });
  for (const bad of ["1.5", "3-5", "12+", "12 5"]) assert.equal(sb.parseDenomQtyInput(bad).invalid, true, bad);
  const d = () => ev(`db["2026-12"].days[12]`);
  sb.updStaffDenom(12, 0, 0, "7"); sb.updStaffDenom(12, 0, 0, "1.5");
  assert.equal(d().staffDenoms[0][0], 7);
  sb.updStaffDenom(12, 0, 0, "12+5");
  assert.equal(d().staffDenoms[0][0], 17);
});

test("Ô tiền: chặn số lẻ và hai số cách nhau, vẫn nhận cách gõ cũ", () => {
  const e = (t) => sb.evalMoneyExpression(t, 70000);
  for (const bad of ["1.5", "1,5", "12.34", "50000 50000", "500 000 50"]) assert.deepEqual([e(bad).ok, e(bad).value], [false, 70000], bad);
  for (const [t, v] of [["2 000 000", 2000000], ["1.5tr", 1500000], ["1tr5", 1500000], ["1.5k", 1500], ["1.500", 1500], ["500k + 1.5tr - 250.000", 1750000]]) assert.equal(e(t).value, v, t);
  assert.deepEqual([[-1, 0], [-1, -5], [1e9, 0], [999999999, 0]].map(([a, b]) => sb.isOddStaffMoney(a, b)), [true, false, true, false]);
});

const lateDay = () => {
  const d = sb.createEmptyDay();
  d.vals.erp[4] = 5000000; d.vals.dv098[4] = 300000;
  d.bccsCcqItems = [{ id: "c1", amount: 100000, status: "applied", assignedStaffIdx: 4 }];
  d.staffConfirms[4] = { ts: 1000, time: "10:00", who: "", sig: "" };
  d.sharedReports = {
    erp: { text: "x", uploadedAt: 2000, sums: { erp: nine({ 4: 5500000 }) } },
    bccs: { text: "x", uploadedAt: 2000, sums: { dv098: nine({ 4: 200000 }) } }
  };
  return d;
};
test("Đơn bán sau khi chốt: chỉ báo khi báo cáo mới hơn và số khác", () => {
  const d = lateDay();
  assert.deepEqual(plain(sb.getLateReportDiffs(d, 4, 1000)).map(x => [x.type, x.diff]), [["erp", 500000]], "DV 098 đã trừ khoản chuyển chủ quyền; file không có Bank thì không so");
  assert.deepEqual(plain(sb.getLateReportDiffs(d, 4, 3000)), []);
  assert.deepEqual(plain(sb.getLateReportDiffs(null, 4, 0)), []);
  delete d.sharedReports.erp.sums;
  assert.deepEqual(plain(sb.getLateReportDiffs(d, 4, 1000)), [], "báo cáo nạp từ bản cũ thì bỏ qua");
  d.sharedReports.card = { text: "x", uploadedAt: 2000 };
  d.cardPool = [{ id: "p1", key: "mb_qr", owner: 4, ownerName: "", amount: 90000, detail: "" }];
  const late = plain(sb.getLateSaleStaff(d, (s) => `NV${s}`));
  assert.equal(late.length, 1);
  assert.deepEqual([late[0].name, late[0].types], ["NV4", ["card"]]);
  assert.match(late[0].text, /Thẻ \(1 khoản\) \+90\.000đ/);
});
test("Tổng theo NV đi kèm báo cáo chung được làm sạch, còn nguyên sau khi đồng bộ", () => {
  const out = plain(sb.sanitizeSharedReports({ erp: { text: "x", uploadedAt: 5, sums: { erp: [1.4, "7"], la: [1] } }, bccs: { text: "y", uploadedAt: 5, sums: [1] } }));
  assert.deepEqual(out.erp.sums, { erp: nine({ 0: 1, 1: 7 }) });
  assert.equal("sums" in out.bccs, false);
});

test("Khoản CK DV đã nhận đi kèm dayShared: chỉ ghi cột của mình, giữ cột của người khác", () => {
  const merge = (b, l, r) => plain(sb.mergeSharedDaySliceThreeWay(b, l, r, true, [4]));
  const r = merge({ ckTaken: { 4: [] } }, { ckTaken: { 4: ["aaaa"], 5: ["zzzz"] } }, { ckTaken: { 0: ["bbbb"] } });
  assert.equal(r.anyChanged, true);
  assert.deepEqual(r.merged.ckTaken, { 0: ["bbbb"], 4: ["aaaa"] });
  assert.equal(merge({ ckTaken: { 4: ["aaaa"] } }, { ckTaken: { 4: ["aaaa"] } }, {}).anyChanged, false);
  assert.equal("ckTaken" in merge({}, {}, {}).merged, false);
  const mgr = plain(sb.mergeSharedDaySliceThreeWay({}, { ckTaken: { 4: ["aaaa"] } }, {}, false, null));
  assert.equal(mgr.anyChanged, false, "máy Quản lý không ghi trường này");
  assert.equal(sb.sanitizeCkTaken([]), null);
  const d = sb.createEmptyDay(); d.ckClaims[4] = ["aaaa"];
  assert.deepEqual(plain(sb.pickCkTaken(d, new Set([4]))), { 4: ["aaaa"] });
  const body = JSON.stringify(sb.extractSharedDaySlice(d));
  assert.equal(sb.sharedPayloadBody(JSON.stringify({ ...JSON.parse(body), ckTaken: { 4: ["aaaa"] } })), body);
  assert.equal(sb.sharedPayloadBody('{"ckTaken"'), '{"ckTaken"');
  assert.equal(sb.sharedPayloadBody(undefined), undefined);
});

test("Lời nhắn của Quản lý và khoản nhận trùng hiện cho nhân viên", () => {
  const m = ev(`db["2026-12"]`); const d = lateDay(); m.days[12] = d;
  sb.addMgrNoteToConfirm(d, 4, "Quản lý từ chối bạn nhận khoản thẻ 700.000đ");
  sb.addMgrNoteToConfirm(d, 3, "bỏ qua vì chưa chốt");
  assert.equal(d.staffConfirms[3], null);
  assert.match(sb.sanitizeStaffConfirm({ ...d.staffConfirms[4], ts: 1765000000000 }).mgrNote, /từ chối bạn nhận/);
  d.ckDvReport = { items: [{ date: "1", ref: "R1", desc: "x", amount: 35000 }], total: 35000 };
  const id = Array.from(sb.buildCkItemIdMap(d.ckDvReport.items).values())[0];
  d.ckClaims[4] = [id]; d.ckClaims[0] = [id];
  assert.deepEqual(plain(sb.getMyDupCkClaims(d, 4)), { count: 1, amount: 35000, others: [0] });
  const html = sb.renderStaffNoticesHtml(m, 12, 4);
  assert.match(html, /Có số mới sau khi bạn chốt: ERP \+500\.000đ/);
  assert.match(html, /từ chối bạn nhận khoản thẻ/);
  assert.match(html, /1 khoản CK DV bạn chọn \(35\.000đ\)/);
  assert.equal(sb.getStaffCloseWarnings(m, 12, 4).length, 2);
});

const slipOpen = () => kit.$("staffSlipModal").classList.contains("open");
const slipDay = () => { ev(`{ const d = ensureMonth().days[12]; d.vals.erp[0] = 500000; d.staffDenoms[0] = [1,0,0,0,0,0,0,0,0]; }`); return ev(`db["2026-12"].days[12]`); };
test("V26.5: nhân viên chưa chốt hoặc số đổi sau khi chốt thì chưa in được phiếu", async () => {
  let d = slipDay();
  sb.openStaffSlipModal(12, 0);
  assert.equal(sb.blockStaffSlipIfNotConfirmed(), false, "Quản lý in như cũ");
  sb.closeStaffSlipModal();
  assert.equal(sb.blockStaffSlipIfNotConfirmed(), false, "không mở phiếu nào");
  kit.login("staff", { slot: 0 }); d = slipDay();
  let asked = 0, allowed = true;
  await kit.stub({ getStaffDayEditRestriction: () => ({ allowed, msg: "" }), confirmStaffCashClose: () => { asked++; } }, async () => {
    sb.openStaffSlipModal(12, 0);
    kit.answers.confirm.push(false);
    assert.equal(sb.printStaffSlipSheet(), false); await kit.wait(5);
    assert.ok(kit.said("CHƯA XÁC NHẬN CHỐT", "confirm")); assert.equal(asked, 0); assert.ok(slipOpen());
    kit.answers.confirm.push(true);
    sb.exportStaffSlipExcel(); await kit.wait(5);
    assert.equal(asked, 1); assert.equal(slipOpen(), false);
    sb.openStaffSlipModal(12, 0);
    d.staffConfirms[0] = { ts: 5, time: "20:00", sig: "1|1" };
    kit.answers.confirm.push(false);
    assert.equal(sb.blockStaffSlipIfNotConfirmed(), true); await kit.wait(5);
    assert.ok(kit.said("đã thay đổi sau khi", "confirm"));
    d.staffConfirms[0].sig = sb.getStaffConfirmSig(sb.calcDay(12), 0);
    assert.equal(sb.blockStaffSlipIfNotConfirmed(), false);
    d.staffConfirms[0] = null; d.locked = true;
    assert.equal(sb.blockStaffSlipIfNotConfirmed(), false, "ngày đã khóa vẫn in lại được");
    d.locked = false; allowed = false;
    assert.equal(sb.blockStaffSlipIfNotConfirmed(), false, "hết hạn sửa vẫn in lại được");
    sb.closeStaffSlipModal();
  });
});

test("V26.5: phiếu mở sau khi chốt không đóng được, chọn đủ ca + quản lý nhận mới hoàn tất", async () => {
  slipDay(); let left = 0;
  const log = () => plain(ev(`db["2026-12"].days[12].dayLog || []`)).map(x => x.msg).join("\n");
  const must = () => kit.$("staffSlipModal").classList.contains("ss-must-pick");
  await kit.stub({ getStaffDayEditRestriction: () => ({ allowed: true, msg: "" }) }, async () => {
  sb.openStaffSlipModal(12, 0);
  assert.equal(must(), false); sb.finishStaffSlipWithoutPrint(); assert.ok(slipOpen(), "xem phiếu bình thường không có bước hoàn tất");
  sb.requestCloseStaffSlipModal(); assert.equal(slipOpen(), false);
  sb.openStaffSlipModal(12, 0, true); sb.setStaffSlipOnClose(() => { left++; });
  assert.equal(must(), true);
  sb.requestCloseStaffSlipModal(); assert.ok(slipOpen()); assert.ok(kit.said("Chọn Ca làm việc và Quản lý", "toast"));
  sb.finishStaffSlipWithoutPrint(); assert.ok(slipOpen()); assert.ok(kit.said("chưa chọn Ca làm việc và Quản lý", "alert"));
  kit.setVal("ssShiftSel", "ca1"); sb.finishStaffSlipWithoutPrint(); assert.ok(slipOpen(), "thiếu quản lý vẫn chưa xong");
  kit.setVal("ssManagerSel", "Lê Ngọc Toán"); sb.finishStaffSlipWithoutPrint();
  assert.equal(slipOpen(), false); assert.equal(left, 1); assert.match(log(), /không in phiếu • Ca 1 • Quản lý nhận: Lê Ngọc Toán/);
  const n = log(); ev(`db["2026-12"].days[12].locked = true`);
  sb.openStaffSlipModal(12, 0, true); kit.setVal("ssShiftSel", "ca2"); kit.setVal("ssManagerSel", "Lê Ngọc Toán"); sb.finishStaffSlipWithoutPrint();
  assert.equal(slipOpen(), false, "Quản lý khóa ngày giữa chừng thì vẫn thoát được"); assert.equal(log(), n);
  });
});

test("V26.5: hết phiên máy chung thì phiếu bắt buộc tự đóng, không kẹt cho người sau", () => {
  kit.login("staff", { slot: 0 }); ev("cloudStaffPinnedSlot = -1"); slipDay(); let left = 0;
  ev("setActiveStaffSlipCtx({ dayNum: 12, staffIdx: 0, mustPick: true })"); kit.$("staffSlipModal").classList.add("open"); sb.setStaffSlipOnClose(() => { left++; });
  sb.endStaffSession("idle");
  assert.equal(slipOpen(), false); assert.equal(left, 0);
});
