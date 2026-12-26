"use strict";
// @seams requireStaffPwForCloud
// V28.1: các cảnh nhập liệu trên nhiều máy từng làm mất hoặc sai số: sửa lúc đang gửi, Quản lý và Nhân viên sửa cùng cột cùng lúc,
// mất mạng rồi có lại, mở lại app, nhận và bỏ nhận khoản CCQ. Mỗi cảnh phải ra cùng một số trên mọi máy.
const test = require("node:test");
const assert = require("node:assert/strict");
const { makeLiveStore, openDevice, settle, wait } = require("./helpers/live-store.js");
const { makeKit, getVnToday } = require("./helpers/app-kit.js");

const kit = makeKit();
const { td: D, tm, ty } = getVnToday(kit.sb);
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
const toggleCk = (dev, i) => dev.sb.toggleMyCkClaim(D, ckId(dev, i));

/** NV mở bảng CCQ, tích đúng các khoản trong picks rồi bấm Cập nhật. */
function applyCcq(dev, picks) {
  dev.sb.__picks = picks;
  dev.ev(`(() => {
    const orig = document.querySelector;
    document.querySelector = (q) => {
      const m = String(q).match(/ccq-(chk|staff)\\[data-idx="(\\d+)"/);
      return m ? (m[1] === "chk" ? { checked: __picks.includes(Number(m[2])) } : { value: "-1", focus() {} }) : orig.call(document, q);
    };
    try { setActiveBccsCcqDay(${D}); applyBccsCcqSelection(); } finally { document.querySelector = orig; }
  })()`);
}

/** Cửa hàng có sẵn 1 máy Quản lý, danh sách thẻ và 3 khoản CCQ (100, 200, 300). */
async function shop(t, slots) {
  const store = makeLiveStore({ stores: { HNI23: {} } });
  const devs = [];
  t.after(() => devs.forEach((d) => d.close()));
  const open = async (role, slot) => { const d = await openDevice(store, role, { ...TODAY, slot }); devs.push(d); return d; };
  const ql = await open("manager");
  ql.ev(`{ ensureMonth(); saveDB("${MK}/meta"); const d = ensureMonth().days[${D}];
    d.cardPool = [{ id: "cd0", key: "mb_qr_code", amount: 1000, detail: "GD", owner: -1, ownerName: "" }];
    d.bccsCcqItems = [1, 2, 3].map(i => ({ id: "q" + i, label: "CCQ " + i, amount: i * 100, status: "pending", assignedStaffIdx: -1, applied: false }));
    saveDB("${MK}/day/${D}"); }`);
  await settle(ql);
  const nv = [];
  for (const s of slots) nv.push(await open("staff", s));
  await settle(ql, ...nv);
  return { store, open, ql, nv };
}
/** Mọi máy đều ra cùng giá trị want. */
const same = (devs, pick, want, msg) => devs.forEach((d, i) => assert.deepEqual(pick(d.day()), want, `${msg} (máy ${i})`));

test("Nhân viên sửa tiếp khi lượt trước đang gửi: ghi chú không bị ghép đôi, thẻ đã bỏ không quay lại", async (t) => {
  const { ql, nv: [a] } = await shop(t, [1]);
  a.sb.updStaffNote(D, 1, "ghi chú 1");
  let p = a.sb.pushDirtyChangesToCloud(true);
  a.sb.updStaffNote(D, 1, "ghi chú 2");
  await p;
  await settle(a, ql);
  same([a, ql], (d) => d.staffNotes[1], "ghi chú 2", "ghi chú");
  await a.sb.toggleMyCardClaim(D, "cd0");
  p = a.sb.pushDirtyChangesToCloud(true);
  await a.sb.toggleMyCardClaim(D, "cd0");
  await p;
  await settle(a, ql);
  same([a, ql], (d) => d.cardClaims[1].length, 0, "thẻ");
});

test("Quản lý và Nhân viên sửa hai ô khác nhau của cùng một cột cùng lúc: giữ cả hai số", async (t) => {
  const { ql, nv: [a] } = await shop(t, [3]);
  await a.sb.updVal(D, "cuoc", 3, 9000);
  const p = a.sb.pushDirtyChangesToCloud(true);
  await ql.sb.updVal(D, "thukhac_dv", 3, 15000);
  await ql.sb.pushDirtyChangesToCloud(true);
  await p;
  await settle(a, ql);
  await settle(a, ql);
  same([a, ql], (d) => [d.vals.cuoc[3], d.vals.thukhac_dv[3]], [9000, 15000], "hai số");
});

test("Nhân viên vừa gửi file mà máy Quản lý chưa kịp nhận, Quản lý gửi số của ngày: file không bị ghi đè mất", async (t) => {
  const { store, ql, nv: [a] } = await shop(t, [3]);
  const path = `stores/HNI23/months/${MK}/dayShared/${D}`;
  a.cloud.setOnline(false);
  await upload(a, 2);
  const payload = JSON.stringify(a.sb.extractSharedDaySlice(a.day()));
  ql.sb.clearCloudProjWriteCache();
  store.write({ [path]: { payload, updatedAt: { ".sv": "timestamp" }, updatedBy: "nv", clientId: "may-nv" } });
  // tin chưa tới máy Quản lý (mỗi máy nhận ở nhịp sau) thì Quản lý đã ghi bản chiếu của ngày
  await ql.sb.syncStaffProjectionsForMonthDays("HNI23", MK, null, { [D]: ql.day() }, null, "ql");
  assert.equal(store.get(path).clientId, "may-nv", "bản Nhân viên vừa ghi còn nguyên");
  await settle(ql);
  assert.equal(ql.day().ckDvReport?.items.length, 2);
});

test("Hai nhân viên nhận hai khoản CCQ cùng lúc: mỗi người giữ khoản của mình", async (t) => {
  const { ql, nv: [a, b] } = await shop(t, [0, 3]);
  applyCcq(a, [0]);
  applyCcq(b, [1]);
  await settle(a, b, ql);
  await settle(a, b, ql);
  assert.deepEqual([ql.day().vals.dv098[0], ql.day().vals.dv098[3]], [100, 200]);
  assert.equal(a.day().vals.dv098[0], 100);
  assert.equal(b.day().vals.dv098[3], 200);
});

test("Nhân viên nhận khoản CCQ lúc mất mạng: có mạng lại vẫn còn khoản và tiền", async (t) => {
  const { ql, nv: [a] } = await shop(t, [0]);
  a.cloud.setOnline(false);
  applyCcq(a, [2]);
  a.cloud.setOnline(true);
  await settle(a, ql);
  await settle(a, ql);
  same([a, ql], (d) => [d.vals.dv098[0], d.bccsCcqItems[2].status, d.bccsCcqItems[2].assignedStaffIdx], [300, "applied", 0], "CCQ");
});

test("Không có máy Quản lý: NV này bỏ nhận, NV kia nhận khoản CCQ đó; Quản lý mở app ra đúng tiền, không số âm", async (t) => {
  const { open, ql, nv: [a, b] } = await shop(t, [0, 3]);
  applyCcq(b, [1]);
  await settle(a, b, ql);
  ql.close();
  applyCcq(b, []);
  await settle(a, b);
  applyCcq(a, [1]);
  await settle(a, b);
  b.close();
  const b2 = await open("staff", 3), ql2 = await open("manager");
  await settle(a, b2, ql2);
  await settle(a, b2, ql2);
  assert.deepEqual([ql2.day().vals.dv098[0], ql2.day().vals.dv098[3]], [200, 0]);
  assert.equal(a.day().vals.dv098[0], 200);
  assert.equal(b2.day().vals.dv098[3], 0);
});

test("Mất mạng, máy khác nạp file CK DV mới hơn rồi có mạng lại: khoản vừa chọn trong file mới không bị bỏ", async (t) => {
  const { ql, nv: [a, b, c] } = await shop(t, [0, 1, 3]);
  await upload(a, 1);
  await settle(a, ql, b, c);
  await upload(b, 3);
  await b.sb.pushDirtyChangesToCloud(true);
  // c nhận được file mới từ máy b, nhưng mất mạng trước khi Quản lý chép file đó vào bản của ngày
  for (let i = 0; i < 100 && c.day().ckDvReport.items.length < 3; i++) await wait(1);
  c.cloud.setOnline(false);
  assert.equal(c.day().ckDvReport.items.length, 3);
  await toggleCk(a, 0);
  await settle(a, b, ql);
  await toggleCk(c, 2);
  c.cloud.setOnline(true);
  await settle(a, b, c, ql);
  await settle(a, b, c, ql);
  same([c, ql], (d) => [d.ckDvReport.items.length, d.ckClaims[3].length, d.vals.ck_dv[3]], [3, 1, 30000], "CK DV");
});

test("Nhân viên mất mạng nạp file CK DV có thêm khoản, trong lúc đó Quản lý loại một khoản: khoản đã loại không quay lại, khoản mới vẫn có", async (t) => {
  const { ql, nv: [a, b] } = await shop(t, [0, 3]);
  await upload(b, 2);
  await settle(a, b, ql);
  const excluded = async (nv, first) => {
    nv.cloud.setOnline(false);
    if (first === "nv") await upload(nv, 3);
    ql.answers.prompt.push("chuyển nhầm");
    await ql.sb.managerExcludeCkItem(D, ckId(ql, 0));
    if (first === "ql") await upload(nv, 4);
    await settle(ql, b);
    nv.cloud.setOnline(true);
    await settle(a, b, ql);
    await settle(a, b, ql);
  };
  const amounts = (d) => [d.ckDvReport.items.map((x) => x.amount).sort(), d.ckDvReport.excludedItems.map((x) => x.amount).sort()];
  await excluded(a, "nv"); // file nạp trước lúc Quản lý loại khoản
  same([a, b, ql], amounts, [[20000, 30000], [10000]], "nạp trước");
  await excluded(a, "ql"); // file nạp sau lúc Quản lý loại khoản
  same([a, b, ql], amounts, [[30000, 40000], [10000, 20000]], "nạp sau");
});

test("Quản lý mất mạng đang sửa cột, Nhân viên nạp file mới và chọn khoản trong file đó: còn cả tiền lẫn dấu đã nhận", async (t) => {
  const { ql, nv: [a] } = await shop(t, [3]);
  await upload(a, 2);
  await settle(a, ql);
  ql.cloud.setOnline(false);
  await ql.sb.updVal(D, "thukhac_dv", 3, 5000);
  await upload(a, 3);
  await toggleCk(a, 2);
  await settle(a);
  ql.cloud.setOnline(true);
  await settle(a, ql);
  await settle(a, ql);
  same([a, ql], (d) => [d.ckClaims[3].length, d.vals.ck_dv[3], d.vals.thukhac_dv[3]], [1, 30000, 5000], "CK DV");
});

test("Quản lý vừa mở app, chưa gửi gì: Nhân viên sửa lại số thì máy Quản lý lấy số mới, không giữ số cũ", async (t) => {
  const { open, ql, nv: [a, b] } = await shop(t, [1, 3]);
  ql.close();
  a.sb.updStaffNote(D, 1, "ghi chú của người khác");
  await settle(a, b);
  await b.sb.updVal(D, "cuoc", 3, 98000);
  await settle(b);
  const ql2 = await open("manager");
  for (let i = 0; i < 200 && ql2.day().vals.cuoc[3] !== 98000; i++) await wait(1);
  ql2.cloud.setOnline(false);
  await b.sb.updVal(D, "cuoc", 3, 99000);
  await settle(b);
  ql2.cloud.setOnline(true);
  await settle(a, b, ql2);
  await settle(a, b, ql2);
  same([b, ql2], (d) => d.vals.cuoc[3], 99000, "Cước");
});

test("Nhân viên nhận khoản CCQ lúc mất mạng rồi có mạng lại: khoản người khác đã nhận trong lúc đó không bị bỏ và không mất tiền", async (t) => {
  const { store, ql, nv: [a, b] } = await shop(t, [0, 1]);
  b.cloud.setOnline(false);
  applyCcq(b, [2]);
  await upload(a, 1);
  await settle(a, ql);
  applyCcq(a, [1]);
  await settle(a, ql);
  await toggleCk(a, 0);
  await settle(a, ql);
  assert.equal(store.get(`stores/HNI23/months/${MK}/dayShared/${D}`), null, "Quản lý đã gộp xong và dọn phần chung");
  b.cloud.setOnline(true);
  await settle(a, b, ql);
  await settle(a, b, ql);
  assert.deepEqual([a.day().vals.dv098[0], b.day().vals.dv098[1], ql.day().vals.dv098[0], ql.day().vals.dv098[1]], [200, 300, 200, 300]);
  same([a, b, ql], (d) => d.bccsCcqItems.map((x) => x.assignedStaffIdx), [-1, 0, 1], "người nhận");
});

test("Không có máy Quản lý: người này chọn khoản CK, hai người khác nhận CCQ: ai cũng thấy khoản nào đã có người nhận", async (t) => {
  const { open, ql, nv: [a, b, c] } = await shop(t, [0, 1, 3]);
  await upload(a, 2);
  await settle(a, b, c, ql);
  ql.close();
  await toggleCk(a, 0);
  await settle(a, b, c);
  applyCcq(b, [1]);
  await settle(a, b, c);
  applyCcq(c, [2]);
  await settle(a, b, c);
  same([a, b, c], (d) => d.bccsCcqItems.map((x) => x.assignedStaffIdx), [-1, 1, 3], "người nhận");
  const ql2 = await open("manager");
  await settle(a, b, c, ql2);
  await settle(a, b, c, ql2);
  assert.deepEqual([ql2.day().vals.ck_dv[0], ql2.day().vals.dv098[1], ql2.day().vals.dv098[3]], [10000, 200, 300]);
  same([a, b, c, ql2], (d) => d.bccsCcqItems.map((x) => x.assignedStaffIdx), [-1, 1, 3], "người nhận khi Quản lý mở app");
});
