"use strict";
// V28.2: đối soát ngày đã khóa sổ (chỉ Quản lý) và thay báo cáo cũ khi file mới đã khớp bảng.
// @seams uiConfirm, requireStaffPwForCloud
const test = require("node:test");
const assert = require("node:assert/strict");
const { makeKit } = require("./helpers/app-kit.js");

const kit = makeKit();
const { sb, ev } = kit;
test.after(() => kit.done());

const file = (name, text) => ({ name, arrayBuffer: async () => { const b = Buffer.from(text, "utf8"); return b.buffer.slice(b.byteOffset, b.byteOffset + b.length); } });
/** Báo cáo BCCS2 giả: An (cột 0) DV 100.000, Bình (cột 1) DV 460.000 và Bank tùy chọn. */
const bccs = (bank, printed = "13/12/2026 07:43") => file(`BCCS2_${bank}.csv`, [
  "BÁO CÁO DOANH THU THEO LOẠI HÀNG", "Từ ngày:\t12/12/2026", "Đến ngày:\t12/12/2026", `in: ${printed}`,
  "TT\tMã hàng\tMặt hàng\tTổng tiền\tTiền có VAT",
  "2200240005 | ANNV1_HNI_NVBH_DLXNK - Nguyễn Văn An\t\t\t100000\t100000", "CTV/ĐL làm dịch vụ\t\t\t100000\t100000",
  `2200240005 | BINHTT2_HNI_NVBH_DLXNK - Trần Thị Bình\t\t\t${460000 + bank}\t${460000 + bank}`, "CTV/ĐL làm dịch vụ\t\t\t460000\t460000",
  `Giao dịch Đại lý làm dịch vụ BankPlus thu tiền KH tại quầy\t\t\t${bank}\t${bank}`,
  `TỔNG CỘNG\t\t\t${560000 + bank}\t${560000 + bank}`].join("\n"));
const ckdv = (n) => file("sao_ke.csv", ["Ngày\tBút toán\tTài khoản đối ứng\tDiễn giải\tGhi nợ\tGhi có",
  ...Array.from({ length: n }, (_, i) => `12/12/2026\tFT2612${i + 1}\t19001${i}\tKhach ${i + 1} chuyen khoan\t0\t${(i + 1) * 100000}`)].join("\n"));

function open({ role = "region", locked = true, bank = 4550000 } = {}) {
  kit.reset({ year: 2026, month: 12, day: 12 });
  ev(`{ localStorage.removeItem("hni23_pending_day_locks_v1"); setPendingDayLock("2026-12", 12, null);
    const m = ensureMonth(); Object.assign(m.staff[0], { name: "An", fullName: "Nguyễn Văn An", bccs: "ANNV1" }); Object.assign(m.staff[1], { name: "Bình", fullName: "Trần Thị Bình", bccs: "BINHTT2" });
    const d = m.days[12]; d.vals.dv098 = [100000,460000,0,0,0,0,0,0,0]; d.vals.bank = [0,${bank},0,0,0,0,0,0,0]; d.vals.ck_dv = Array(9).fill(0); d.ckDvReport = null; d.sharedReports = {}; d.dayLog = []; d.locked = ${locked}; currentTab = "day-12"; }`);
  kit.login(role);
}
const day = () => ev("ensureMonth().days[12]");
const pend = () => ev(`isDayLockPending("2026-12", 12)`);
const modal = () => ev("pendingManagerReconcileState");
async function until(fn) { for (let i = 0; i < 100 && !fn(); i++) await kit.wait(10); assert.ok(fn(), "chờ quá lâu"); }
/** Chọn file trong ô chọn file như người dùng. */
const pick = (...files) => sb.handleSmartMultiFileInput({ target: { files, value: "x" } });
const tick = (slot) => { sb.document.querySelectorAll = ((orig) => function (sel) {
  return sel === ".mgr-reconcile-chk" ? modal().rows.map(r => ({ checked: r.sIdx === slot, disabled: r.status === "ok", dataset: { sidx: String(r.sIdx), status: r.status } })) : orig.call(sb.document, sel);
})(sb.document.querySelectorAll); };

test("Nút trên thanh ngày: ngày khóa hiện Đối soát thay chỗ Gửi báo cáo, việc gửi lại nằm trong In & Báo cáo", () => {
  open();
  const on = sb.renderDay(12);
  assert.match(on, /id="btnLockedReconcile"/);
  assert.match(on, /id="btnSendEodNotifyMenu"/);
  assert.doesNotMatch(on, /id="btnSendEodNotify"/);
  ev("ensureMonth().days[12].locked = false");
  const off = sb.renderDay(12);
  assert.doesNotMatch(off, /btnLockedReconcile|btnSendEodNotifyMenu/);
  assert.match(off, /id="btnSendEodNotify"/);
});

test("Có lệch: ngày vẫn khóa lúc so; duyệt thì lấy số mới, ghi nhật ký và đặt lệnh khóa lại", async () => {
  open();
  const run = pick(bccs(2550000));
  await until(modal);
  assert.equal(day().locked, true);
  assert.deepEqual(Array.from(modal().rows, r => [r.dispName, r.status, r.diff]), [["An", "ok", 0], ["Bình", "diff", -2000000]]);
  assert.match(kit.text("managerReconcileDesc"), /BCCS2_2550000\.csv[\s\S]*13\/12\/2026 07:43/);
  const orig = sb.document.querySelectorAll;
  tick(1);
  sb.applyManagerReconcileSelection();
  sb.document.querySelectorAll = orig;
  await run;
  assert.equal(day().vals.bank[1], 2550000);
  assert.ok(day().dayLog.some(x => /Đối soát sau khóa sổ[\s\S]*4\.550\.000 → 2\.550\.000/.test(JSON.stringify(x))));
  assert.ok(pend() || day().locked);
  assert.equal(ev("lockedReconcile"), null);
  ev(`cloudPendingDirtyKeys.clear(); cloudForceOverwriteKeys.clear(); cloudInFlightKeys.clear(); cloudLoadedMonths.add("2026-12"); cloudMergeHolds.clear();`);
  sb.runPendingDayLocks();
  assert.equal(day().locked, true);
  assert.equal(pend(), false);
  assert.equal(day().vals.bank[1], 2550000);
});

test("Bỏ qua: số đã chốt giữ nguyên, ngày không bị mở khóa", async () => {
  open();
  const run = pick(bccs(2550000));
  await until(modal);
  await sb.closeManagerReconcileModal(true);
  await run;
  assert.deepEqual([day().vals.bank[1], day().locked, pend()], [4550000, true, false]);
  assert.equal(Object.keys(day().sharedReports).length, 0);
});

test("Khớp hết: không hỏi gì, không động vào ngày đã khóa", async () => {
  open();
  await pick(bccs(4550000));
  assert.equal(modal(), null);
  assert.deepEqual([day().locked, pend(), day().dayLog.length], [true, false, 0]);
});

test("Khớp hết nhưng báo cáo đã lưu là bản cũ lệch số: thay bằng bản mới rồi khóa lại", async () => {
  open({ locked: false, bank: 2550000 });
  let run = pick(bccs(2550000, "12/12/2026 21:00"));
  await until(modal);
  await sb.closeManagerReconcileModal(true);
  await run;
  assert.equal(day().sharedReports.bccs.sums.bank[1], 2550000);
  ev("ensureMonth().days[12].vals.bank[1] = 4550000; ensureMonth().days[12].locked = true;");
  await pick(bccs(4550000));
  assert.equal(day().sharedReports.bccs.sums.bank[1], 4550000);
  assert.ok(pend() || day().locked);
});

test("Ngày còn mở: file mới khớp bảng thì thay báo cáo cũ, nút BC mới nhất không còn báo lệch", async () => {
  open({ locked: false, bank: 2550000 });
  let run = pick(bccs(2550000, "12/12/2026 21:00"));
  await until(modal); await sb.closeManagerReconcileModal(true); await run;
  ev("ensureMonth().days[12].vals.bank[1] = 4550000");
  run = pick(bccs(4550000));
  await until(modal); await sb.closeManagerReconcileModal(false); await run;
  await sb.managerApplyLatestSharedReport(12, "bccs");
  assert.ok(modal().rows.every(r => r.status === "ok"));
  assert.match(kit.text("managerReconcileDesc"), /đã lưu trước đó/);
  await sb.closeManagerReconcileModal(true);
});

test("CK DV: giao dịch mới thì hỏi; Bỏ qua giữ nguyên, Lấy số mới thì thêm đúng giao dịch thiếu", async () => {
  open({ locked: false });
  await pick(ckdv(2));
  assert.equal(day().ckDvReport.items.length, 2);
  ev("ensureMonth().days[12].locked = true");
  kit.answers.confirm.push(false);
  await pick(ckdv(3));
  assert.ok(kit.said("1 giao dịch mới", "confirm"));
  assert.deepEqual([day().ckDvReport.items.length, day().locked], [2, true]);
  kit.answers.confirm.push(true);
  await pick(ckdv(3));
  assert.deepEqual([day().ckDvReport.items.length, day().ckDvReport.total], [3, 600000]);
  assert.ok(pend() || day().locked);
  ev("ensureMonth().days[12].locked = true");
  kit.clearShown();
  await pick(ckdv(3));
  assert.equal(kit.shown.filter(([k]) => k === "confirm").length, 0);
});

test("Nhân viên không đối soát được; Quản lý không đụng ngày khóa quá 3 ngày, Admin thì được", async () => {
  open({ role: "staff" });
  sb.startLockedReconcile(12);
  assert.ok(kit.said("không có quyền", "alert"));
  assert.equal(sb.beginLockedReconcile(12), false);
  open({ role: "manager" });
  await kit.stub({ getCloudNowMs: () => Date.UTC(2026, 11, 20) }, async () => {
    assert.equal(sb.beginLockedReconcile(12), false);
    assert.ok(kit.said("hơn 3 ngày", "alert"));
  });
  await kit.stub({ getCloudNowMs: () => Date.UTC(2026, 11, 13, 1) }, async () => { assert.equal(sb.beginLockedReconcile(12), true); });
  sb.finishLockedReconcile();
});
