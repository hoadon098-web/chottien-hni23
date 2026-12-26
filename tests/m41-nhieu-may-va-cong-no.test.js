"use strict";
// @seams requireStaffPwForCloud
// V27.5: đi hết ca chốt tiền với nhiều máy cùng nối một kho Cloud; giấy nộp đầu tháng; mở khóa ngày có công nợ dồn sang ngày đã khóa.
const test = require("node:test");
const assert = require("node:assert/strict");
const { makeLiveStore, openDevice, settle, wait } = require("./helpers/live-store.js");
const { makeKit, getVnToday } = require("./helpers/app-kit.js");

const kit = makeKit();
const { sb, ev } = kit;
const { td: D, tm, ty } = getVnToday(sb);
const TODAY = { year: ty, month: tm, day: D };
const MK = `${ty}-${String(tm).padStart(2, "0")}`;
test.after(() => kit.done());

const ddmm = `${String(D).padStart(2, "0")}/${String(tm).padStart(2, "0")}/${ty}`;
const ckFile = (n) => ["Ngày giao dịch\tGhi có\tTài khoản đối ứng\tBút toán\tMô tả",
  ...Array.from({ length: n }, (_, i) => `${ddmm} 1${i}:12\t${(i + 1) * 10},000\t1368193425222${i}\tFT2625123243103${i}\tVIETTEL COMMERCE FT${i}`)].join("\n");
async function upload(dev, n) {
  dev.ev(`uploadContext = { day: ${D}, type: "ck_dv", fileName: "ck.xlsx", fromFile: true }`);
  dev.$("reportPasteArea").value = ckFile(n);
  await dev.sb.processUploadedReport();
}
const ckId = (dev, i) => dev.ev(`(() => { const r = ensureMonth().days[${D}].ckDvReport; return buildCkItemIdMap(r.items).get(r.items[${i}]); })()`);

test("Ca chốt nhiều máy: Quản lý tắt máy, nhân viên nạp thêm file, mở lại app rồi chọn khoản: mọi máy ra cùng số", async (t) => {
  const store = makeLiveStore({ stores: { HNI23: {} } });
  const devs = [];
  t.after(() => devs.forEach(d => d.close()));
  const open = async (role, slot) => { const d = await openDevice(store, role, { ...TODAY, slot }); devs.push(d); return d; };
  const ql = await open("manager");
  ql.ev(`ensureMonth(); saveDB("${MK}/meta")`);
  await settle(ql);
  const a = await open("staff", 0), b = await open("staff", 3);
  await upload(b, 2);
  await settle(a, b, ql);
  await a.sb.toggleMyCkClaim(D, ckId(a, 0));
  await settle(a, b, ql);
  ql.close();

  // Không còn máy Quản lý: danh sách cũ vẫn nằm ở phần chung, danh sách mới chỉ có ở phần nhân viên gửi
  b.sb.updStaffDenom(D, 3, 1, "3");
  await settle(a, b);
  await upload(b, 4);
  await settle(a, b);
  b.close();
  const b2 = await open("staff", 3);
  await settle(b2);
  await b2.sb.toggleMyCkClaim(D, ckId(b2, 3));
  a.cloud.setOnline(false);
  await wait(5);
  await a.sb.toggleMyCkClaim(D, ckId(a, 1));
  await settle(b2);
  a.cloud.setOnline(true);
  await settle(a, b2);

  const ql2 = await open("manager");
  await settle(a, b2, ql2);
  for (const dev of [a, b2, ql2]) {
    const d = dev.day();
    assert.equal(d.ckDvReport.items.length, 4);
    if (dev !== b2) assert.equal(d.vals.ck_dv[0], 30000);
    if (dev !== a) { assert.equal(d.vals.ck_dv[3], 40000); assert.equal(d.staffDenoms[3][1], 3); }
  }
  assert.equal(ql2.day().ckClaims[3].length, 1);
});

const calc = (n, over = "") => JSON.parse(ev(`JSON.stringify(calcDay(${n}${over}))`));
const put = (mk, n, erp, dv, t500) => ev(`{ const d = db["${mk}"].days[${n}]; d.vals.erp[0] = ${erp}; d.vals.dv098[0] = ${dv}; d.staffDenoms[0][0] = ${t500}; saveDB("${mk}/day/${n}"); }`);

test("Tết Dương lịch 01/01: giấy nộp gộp cả tiền ngày 31/12, không thiếu tờ; tháng 12 biết tiền đã gộp sang tháng 1", async () => {
  kit.reset({ year: 2026, month: 12, day: 31 });
  put("2026-12", 31, 4000000, 1000000, 10);
  ev(`currentYear = 2027; currentMonth = 1; currentTab = "day-1"; ensureMonth();`);
  for (const n of [1, 2, 3]) put("2027-01", n, 1000000 * n, 500000, 2 * n + 1);
  sb.markDayHoliday(1);
  assert.equal(calc(1).debtMerged, false, "chưa lấy tồn đầu tháng thì chưa tự gộp");
  await sb.autoPullPrevMonthDebt();
  let c = calc(1);
  assert.equal(c.debtMerged, true);
  assert.deepEqual([c.splitTargetBM, c.splitTargetDV, c.diffSplitBM, c.diffSplitDV, c.splitPool[0]], [5000000, 1500000, 0, 0, 13]);
  assert.match(sb.getDebtMergeSlipDateStr(ev("calcDay(1)")), /^31\/12-01\/01\/2027$/);
  // Thứ bảy 02/01 cũng không nộp: Chủ nhật 03/01 gộp cả 4 ngày
  ev(`ensureMonth().defaultSatSubmit = "Không"; saveDB("2027-01/meta");`);
  c = calc(3);
  assert.deepEqual([c.debtMerged, c.splitTargetBM, c.splitTargetDV, c.diffSplitBM, c.diffSplitDV], [true, 10000000, 2500000, 0, 0]);
  // Tồn sửa tay khác đi thì không tự gộp
  ev(`ensureMonth().prevERP = 1; saveDB("2027-01/meta");`);
  assert.equal(calc(3).debtMerged, false);
  ev(`ensureMonth().prevERP = 4000000; saveDB("2027-01/meta");`);
  ev(`currentYear = 2026; currentMonth = 12; currentTab = "day-31";`);
  assert.match(sb.renderDebtMergeSlipNote(31, ev("calcDay(31)")), /Ngày 3\/1/);
});

test("Mở khóa Thứ bảy khi Chủ nhật đã khóa: hỏi trước, mở cả hai ngày, giấy nộp Chủ nhật chia lại theo số mới", async () => {
  kit.reset({ year: 2026, month: 12, day: 19 });
  ev(`ensureMonth().defaultSatSubmit = "Không"`);
  put("2026-12", 19, 4000000, 1000000, 10);
  put("2026-12", 20, 1000000, 0, 2);
  sb.preLockQuickFixMbSplit(20);
  ev(`ensureMonth().days[19].locked = true; ensureMonth().days[20].locked = true; saveDB("2026-12/day/19");`);
  const locks = () => JSON.parse(ev(`JSON.stringify([19, 20].map(n => ensureMonth().days[n].locked))`));

  kit.answers.confirm.push(false);
  sb.toggleDayLock(19);
  await wait(5);
  assert.ok(kit.said("Ngày 20/12 đã khóa sổ và đang cộng công nợ của Ngày 19", "confirm"));
  assert.deepEqual(locks(), [true, true], "không đồng ý thì giữ nguyên");

  await kit.stub({ requireStaffPwForCloud: (_t, fn) => fn() }, async () => { sb.toggleDayLock(19); await wait(5); });
  assert.deepEqual(locks(), [false, false]);
  sb.updStaffDenom(19, 0, 0, "8");
  ev(`{ const d = ensureMonth().days[19]; d.vals.erp[0] = 3000000; saveDB("2026-12/day/19"); }`);
  const c = calc(20);
  assert.deepEqual([c.splitTargetBM, c.diffSplitBM, c.diffSplitDV], [4000000, 0, 0]);
  assert.ok(sb.buildPreLockChecklist(20).items.some(x => x.id === "open_before"));
  kit.clearShown();
  sb.toggleDayLock(19, { skipPreLockGuard: true });
  assert.deepEqual(locks(), [true, false]);
  assert.ok(!sb.buildPreLockChecklist(20).items.some(x => x.id === "open_before"));
});

test("Quản lý khóa ngày còn trống khi nhân viên đang nhập hoặc mất mạng: số không mất, gửi riêng cho Quản lý và báo nhân viên", async (t) => {
  for (const offline of [false, true]) {
    const store = makeLiveStore({ stores: { HNI23: {} } });
    const ql = await openDevice(store, "manager", TODAY);
    const nv = await openDevice(store, "staff", { ...TODAY, slot: 1 });
    t.after(() => { ql.close(); nv.close(); });
    ql.ev(`ensureMonth(); saveDB("${MK}/meta")`);
    await settle(ql, nv);
    if (offline) nv.cloud.setOnline(false);
    nv.sb.updStaffDenom(D, 1, 1, "7");
    ql.sb.toggleDayLock(D, { skipPreLockGuard: true });
    await settle(ql);
    if (offline) nv.cloud.setOnline(true);
    await settle(nv, ql);
    await wait(20);
    const late = Object.values(store.get("stores/HNI23/lateSubmits") || {});
    assert.equal(late.length, 1, offline ? "mất mạng" : "đang nhập");
    assert.equal(JSON.parse(late[0].payload).staffDenoms[1][1], 7);
    assert.ok(nv.shown.some(x => /đã gửi riêng cho Quản lý/.test(x.join(" "))));
    assert.equal(ql.day().locked, true);
  }
});
