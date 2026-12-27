"use strict";
// V28.4: bấm Hoàn tác khi máy khác đã gửi số mới: phần của máy khác phải còn nguyên, không khoản nào bị tính hai lần.
const test = require("node:test");
const assert = require("node:assert/strict");
const { makeLiveStore, openDevice, settle } = require("./helpers/live-store.js");
const { makeKit, getVnToday } = require("./helpers/app-kit.js");

const probe = makeKit();
const { td: D, tm, ty } = getVnToday(probe.sb);
probe.done();
const TODAY = { year: ty, month: tm, day: D };
const MK = `${ty}-${String(tm).padStart(2, "0")}`;
const NGAY = `${String(D).padStart(2, "0")}/${String(tm).padStart(2, "0")}/${ty}`;
const NV = [["An", "Nguyễn Văn An", "100001"], ["Bình", "Trần Thị Bình", "100002"]];

const file = (name, lines) => { const b = Buffer.from(lines.join("\n"), "utf8"); return { name, arrayBuffer: async () => b.buffer.slice(b.byteOffset, b.byteOffset + b.length) }; };
const THE = file("the.csv", ["BÁO CÁO THANH TOÁN THẺ", "NGÀY\tMÃ PHIẾU\tSIÊU THỊ\tTHU NGÂN\tKHÁCH HÀNG\tHĐ CÀ THẺ\tLOẠI THẺ\tTIỀN THU\tTIỀN CHI",
  `${NGAY}\tPT1\tHNI23\t100001-Nguyễn Văn An\tKhach 1\tHD1\tPayoo\t200000\t0`, `${NGAY}\tPT2\tHNI23\t100001-Nguyễn Văn An\tKhach 2\tHD2\tPayoo\t700000\t0`, "Tổng cộng\t\t\t\t\t\t\t900000\t0"]);
const SAO_KE = file("sao_ke.csv", ["Ngày\tBút toán\tTài khoản đối ứng\tDiễn giải\tGhi nợ\tGhi có", `${NGAY}\tFT1\t190010\tKhach 1 chuyen khoan\t0\t50000`]);
const nap = (dev, f) => dev.sb.handleSmartMultiFileInput({ target: { files: [f], value: "x" } });
const tien = (dev, key) => dev.day().vals[key].slice(0, 2);

async function mo(t, roles) {
  const store = makeLiveStore({ stores: { HNI23: {} } });
  const devs = [];
  t.after(() => devs.forEach(d => d.close()));
  const ql = await openDevice(store, "manager", TODAY); devs.push(ql);
  ql.sb.__nv = NV;
  ql.ev(`{ const m = ensureMonth(); __nv.forEach((n, i) => Object.assign(m.staff[i], { name: n[0], fullName: n[1], erpCode: n[2] })); saveDB("${MK}/meta"); }`);
  await settle(ql);
  for (const [role, slot] of roles) devs.push(await openDevice(store, role, { ...TODAY, slot }));
  await settle(...devs);
  return devs;
}

test("Nhân viên hoàn tác sau khi Quản lý đã chuyển khoản thẻ sang người khác: khoản đó không quay về, không tính hai lần", async (t) => {
  const devs = await mo(t, [["staff", 0], ["staff", 1]]);
  const [ql, an] = devs;
  await nap(an, THE);
  await settle(...devs);
  await nap(an, SAO_KE);
  await settle(...devs);
  const ck = an.ev(`(() => { const r = ensureMonth().days[${D}].ckDvReport; return buildCkItemIdMap(r.items).get(r.items[0]); })()`);
  await an.sb.toggleMyCkClaim(D, ck);
  await settle(...devs);
  await ql.sb.managerAssignCard(D, ql.day().cardItems.find(x => x.amount === 700000).id, { value: "1" });
  ql.ev(`{ ensureMonth().days[${D}].vals.erp[0] = 5000000; saveDB("${MK}/day/${D}"); }`);
  await settle(...devs);
  assert.deepEqual(tien(ql, "payoo"), [200000, 700000]);

  assert.equal(an.sb.performAppUndo(), true);
  await settle(...devs);
  for (const dev of [ql, an]) {
    assert.deepEqual([dev.day().vals.payoo[0], dev.day().vals.ck_dv[0], dev.day().vals.erp[0]], [200000, 0, 5000000]);
    assert.deepEqual(dev.day().cardItems.map(x => [x.amount, x.staffIdx]).sort((a, b) => a[0] - b[0]), [[200000, 0], [700000, 1]]);
  }
  assert.deepEqual(tien(ql, "payoo"), [200000, 700000]);
});

test("Quản lý hoàn tác thao tác cũ: báo cáo CK DV và khoản nhân viên vừa chọn sau đó còn nguyên", async (t) => {
  const devs = await mo(t, [["staff", 0], ["staff", 1]]);
  const [ql, an, binh] = devs;
  ql.ev(`pushUndoState("Gộp công nợ", null, ${D}); { ensureMonth().days[${D}].debtMerge = "off"; saveDB("${MK}/day/${D}"); }`);
  await settle(...devs);
  await nap(an, SAO_KE);
  await settle(...devs);
  const ck = binh.ev(`(() => { const r = ensureMonth().days[${D}].ckDvReport; return buildCkItemIdMap(r.items).get(r.items[0]); })()`);
  await binh.sb.toggleMyCkClaim(D, ck);
  await settle(...devs);
  assert.equal(ql.sb.performAppUndo(), true);
  await settle(...devs);
  for (const dev of devs) assert.equal(dev.day().ckDvReport?.total, 50000);
  assert.deepEqual([ql.day().debtMerge, ql.day().vals.ck_dv[1], ql.day().ckClaims[1]], ["", 50000, [ck]]);
  assert.match(ql.last(), /giữ số NV vừa gửi ở 1 cột/);
});

test("Hai máy Quản lý: máy này hoàn tác không xóa số máy kia vừa sửa, kể cả cài đặt tháng", async (t) => {
  const devs = await mo(t, [["manager", 0]]);
  const [ql1, ql2] = devs;
  ql1.ev(`pushUndoState("Gộp công nợ", null, ${D}); { ensureMonth().days[${D}].debtMerge = "off"; saveDB("${MK}/day/${D}"); }`);
  ql1.ev(`pushUndoState("Cài đặt tháng", null, "meta"); ensureMonth().prevERP = 900000; saveDB("${MK}/meta");`);
  await settle(...devs);
  ql2.sb.updStaffDenom(D, 1, 2, "9");
  ql2.ev(`ensureMonth().prevDV = 300000; saveDB("${MK}/meta");`);
  await settle(...devs);
  assert.equal(ql1.sb.performAppUndo(), true);
  assert.equal(ql1.sb.performAppUndo(), true);
  await settle(...devs);
  for (const dev of devs) {
    assert.deepEqual([dev.day().debtMerge, dev.day().staffDenoms[1][2]], ["", 9]);
    assert.deepEqual([dev.ev("ensureMonth().prevERP"), dev.ev("ensureMonth().prevDV")], [0, 300000]);
  }
});
