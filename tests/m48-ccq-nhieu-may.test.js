"use strict";
// V28.4: chia khoản "Chuyển chủ quyền không cấp SIM" trong lúc máy khác nạp file BCCS2.
// Ô DV 098 của mỗi người luôn phải = số trong file + các khoản người đó đang nhận, không thiếu và không trừ thừa.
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
const NV = [["An", "Nguyễn Văn An", "100001", "ANNV1"], ["Bình", "Trần Thị Bình", "100002", "BINHTT2"], ["Chi", "Lê Thị Chi", "100003", "CHILT3"]];

/** @param {number[]} so tiền từng NV @param {[number, number][]} ccq [NV, tiền khoản CCQ] */
const bccs = (so, ccq) => {
  const text = ["BÁO CÁO BÁN HÀNG CHI TIẾT BCCS", `Từ ngày ${NGAY} đến ngày ${NGAY}`, "TT\tMã hàng\tMặt hàng\tTiền có VAT",
    ...so.flatMap((v, i) => [`2200240005 | ${NV[i][3]}_HNI_NVBH - ${NV[i][1]}\t\t\t${v}`, ...(v ? [`CTV/ĐL làm dịch vụ\t\t\t${v}`] : []), ...ccq.filter(c => c[0] === i).map(c => `Chuyển chủ quyền không cấp SIM\t\t\t${c[1]}`)]),
    `TỔNG CỘNG\t\t\t${so.reduce((a, x) => a + x, 0) + ccq.reduce((a, c) => a + c[1], 0)}`].join("\n");
  const b = Buffer.from(text, "utf8");
  return { name: "bccs.csv", arrayBuffer: async () => b.buffer.slice(b.byteOffset, b.byteOffset + b.length) };
};

/** Nạp file, tự bấm hộp đối soát (nếu có) và đóng hộp chia CCQ để chia sau. */
async function nap(dev, f) {
  let xong = false;
  const run = dev.sb.handleSmartMultiFileInput({ target: { files: [f], value: "x" } }).then(() => { xong = true; });
  for (let i = 0; i < 400 && !xong; i++) {
    await new Promise(r => setTimeout(r, 5));
    if (dev.ev("activeBccsCcqDay") !== null) dev.sb.closeBccsCcqModal();
    const st = dev.ev("pendingManagerReconcileState");
    if (!st) continue;
    const doc = dev.sb.document, goc = doc.querySelectorAll;
    doc.querySelectorAll = (sel) => sel === ".mgr-reconcile-chk" ? st.rows.map(r => ({ checked: r.status !== "ok", disabled: r.status === "ok", dataset: { sidx: String(r.sIdx), status: r.status } })) : goc.call(doc, sel);
    dev.sb.applyManagerReconcileSelection();
    doc.querySelectorAll = goc;
  }
  assert.ok(xong, "file nạp xong");
  await run;
}

/** Bấm hộp chia CCQ. chon: { số tiền khoản: NV nhận, -1 = không ai (để sau), -2 = bỏ qua, "tích" = tích mà chưa chọn người } */
function chia(dev, chon) {
  const doc = dev.sb.document, goc = doc.querySelector, ds = dev.day().bccsCcqItems;
  doc.querySelector = (q) => {
    const m = /^\.bccs-ccq-(chk|staff)\[data-idx="(\d+)"\]/.exec(q);
    if (!m) return goc.call(doc, q);
    const to = chon[ds[m[2]].amount] ?? -1;
    return m[1] === "chk" ? { checked: to >= 0 || to === "tích" } : { value: String(to), focus() {} };
  };
  dev.sb.openBccsCcqModal(D);
  dev.sb.applyBccsCcqSelection();
  doc.querySelector = goc;
}
const mang = (dev, on) => { dev.cloud.setOnline(on); dev.ev(`cloudConnected=${on}`); };

async function mo(t) {
  const store = makeLiveStore({ stores: { HNI23: {} } });
  const devs = [];
  t.after(() => devs.forEach(d => d.close()));
  const ql = await openDevice(store, "manager", TODAY); devs.push(ql);
  ql.ev(`setMetaPseudoBase("${MK}", JSON.stringify(extractMonthMetaForCloud(ensureMonth())))`);
  ql.sb.__nv = NV;
  ql.ev(`{ const m = ensureMonth(); __nv.forEach((n, i) => Object.assign(m.staff[i], { name: n[0], fullName: n[1], erpCode: n[2], bccs: n[3] })); saveDB("${MK}/meta"); }`);
  await settle(ql);
  for (let slot = 0; slot < 3; slot++) devs.push(await openDevice(store, "staff", { ...TODAY, slot }));
  await settle(...devs);
  return devs;
}

/** goc: số DV 098 trong file của từng NV. */
function kiem(devs, goc) {
  const [ql, ...nv] = devs, d = ql.day();
  goc.forEach((g, s) => {
    const nhan = d.bccsCcqItems.filter(x => x.status === "applied" && x.assignedStaffIdx === s).reduce((a, x) => a + x.amount, 0);
    assert.equal(d.vals.dv098[s], g + nhan, `${NV[s][0]}: DV 098 = số trong file + khoản đang nhận`);
    assert.equal(nv[s].day().vals.dv098[s], d.vals.dv098[s], `máy ${NV[s][0]} thấy đúng số Quản lý thấy`);
  });
}

test("Quản lý chia khoản CCQ cho An đúng lúc An vừa nạp file: tiền đi cùng khoản, không mất 165.000", async (t) => {
  const devs = await mo(t), [ql, an] = devs;
  await nap(ql, bccs([200000, 200000, 0], [[1, 165000]]));
  await nap(an, bccs([200000, 300000, 200000], [[1, 165000]]));
  chia(ql, { 165000: 0 });
  await settle(...devs); await settle(...devs);
  kiem(devs, [200000, 200000, 0]);
});

test("Quản lý vừa nạp file vừa chia cho Chi khi máy nhân viên còn danh sách cũ: Chi không bị trừ oan", async (t) => {
  const devs = await mo(t), [ql, an] = devs;
  await nap(an, bccs([0, 200000, 100000], [[1, 165000]]));
  await nap(ql, bccs([0, 200000, 300000], [[1, 165000], [1, 110000]]));
  chia(ql, { 165000: 2, 110000: 0 });
  await settle(...devs); await settle(...devs);
  kiem(devs, [0, 200000, 300000]);
});

test("Quản lý chia lúc mất mạng, An nạp lại file trong lúc đó: có mạng lại thì lựa chọn của Quản lý còn nguyên", async (t) => {
  const devs = await mo(t), [ql, an] = devs;
  await nap(ql, bccs([200000, 200000, 0], [[1, 165000]]));
  await settle(...devs);
  mang(ql, false);
  chia(ql, { 165000: 0 });
  await nap(an, bccs([500000, 200000, 0], [[1, 165000]]));
  await settle(...devs);
  mang(ql, true);
  await settle(...devs); await settle(...devs);
  assert.deepEqual(ql.day().bccsCcqItems.map(x => [x.status, x.assignedStaffIdx]), [["applied", 0]]);
  kiem(devs, [500000, 200000, 0]);
});

test("Chi nhận khoản rồi bỏ khi Quản lý mất mạng và nạp lại file: DV 098 không thành số âm", async (t) => {
  const devs = await mo(t), [ql, , , chi] = devs;
  await nap(ql, bccs([100000, 100000, 0], [[0, 110000]]));
  await settle(...devs);
  chia(ql, { 110000: 2 });
  await settle(...devs);
  mang(ql, false);
  chia(chi, { 110000: -1 });
  await settle(...devs);
  await nap(ql, bccs([300000, 200000, 0], [[0, 110000]]));
  mang(ql, true);
  await settle(...devs); await settle(...devs);
  kiem(devs, [300000, 200000, 0]);
});

const trangThai = (dev) => Object.fromEntries(dev.day().bccsCcqItems.map(x => [x.amount, x.status]));
const nhac = (dev) => ({
  viec: dev.ev(`getMgrTodoItems(${D}).filter(x => x.id === "ccq").map(x => x.title).join()`),
  khoa: dev.ev(`buildPreLockChecklist(${D}).items.find(x => x.id === "bccs_ccq").status`)
});

for (const [ten, chua] of [["vẫn để tích", "tích"], ["bỏ tích", -1]]) {
  test(`V29.1: mới biết người nhận 1 trong 2 khoản, khoản kia ${ten}: khoản kia vẫn chờ và app nhắc tiếp`, async (t) => {
    const devs = await mo(t), [ql] = devs;
    await nap(ql, bccs([200000, 200000, 0], [[1, 165000], [1, 110000]]));
    chia(ql, { 165000: 0, 110000: chua });
    await settle(...devs); await settle(...devs);
    assert.deepEqual(trangThai(ql), { 165000: "applied", 110000: "pending" });
    assert.match(nhac(ql).viec, /^1 dòng/);
    assert.equal(nhac(ql).khoa, "warn");
    kiem(devs, [200000, 200000, 0]);
    // Nạp lại file: khoản vẫn chờ. Biết người rồi thì chia nốt.
    await nap(ql, bccs([200000, 200000, 0], [[1, 165000], [1, 110000]]));
    assert.equal(trangThai(ql)[110000], "pending");
    chia(ql, { 165000: 0, 110000: 2 });
    await settle(...devs); await settle(...devs);
    assert.equal(nhac(ql).khoa, "ok");
    kiem(devs, [200000, 200000, 0]);
  });
}

test("V29.1: Quản lý chọn bỏ qua thì thôi nhắc; mở lại chọn nhắc sau thì nhắc tiếp, máy khác nhận đúng", async (t) => {
  const devs = await mo(t), [ql, an] = devs;
  await nap(ql, bccs([200000, 200000, 0], [[1, 165000]]));
  chia(ql, { 165000: -2 });
  await settle(...devs);
  assert.equal(trangThai(ql)[165000], "skipped");
  assert.equal(nhac(ql).khoa, "ok");
  chia(ql, { 165000: -1 });
  await settle(...devs); await settle(...devs);
  assert.equal(trangThai(ql)[165000], "pending");
  assert.equal(trangThai(an)[165000], "pending");
  assert.equal(nhac(ql).khoa, "warn");
  kiem(devs, [200000, 200000, 0]);
});

for (const napLai of [false, true]) {
  test(`V29.1: khoản chờ đã đồng bộ, ${napLai ? "nạp lại file rồi " : ""}Quản lý mới chia: lựa chọn không bị máy nhân viên trả về chờ`, async (t) => {
    const devs = await mo(t), [ql] = devs, file = () => bccs([200000, 200000, 0], [[1, 165000], [1, 110000]]);
    await nap(ql, file());
    await settle(...devs); await settle(...devs);
    if (napLai) { await nap(ql, file()); await settle(...devs); }
    chia(ql, { 165000: 0, 110000: 2 });
    await settle(...devs); await settle(...devs);
    devs.forEach(d => assert.deepEqual(d.day().bccsCcqItems.map(x => [x.status, x.assignedStaffIdx]), [["applied", 0], ["applied", 2]]));
    kiem(devs, [200000, 200000, 0]);
  });
}
