"use strict";
// V27.4: khoản CK DV nhân viên vừa chọn không bị tự bỏ; phiếu nộp tự chia khi một bên công nợ bị âm.
const test = require("node:test");
const assert = require("node:assert/strict");
const { createSandbox, makeMockFbDb } = require("./helpers/m2-sandbox.js");
const { createM5Sandbox } = require("./helpers/m5-sandbox.js");

const DAY_REF = "stores/HNI23/months/2026-12";
const ckItem = (n, amount) => ({ date: `07/12/2026 1${n}:00`, counterAcc: `123456789${n}`, ref: `FT2634100000000${n}`, desc: `khach ${n}`, amount });
const report = (items, uploadedAt) => ({ items, excludedItems: [], total: items.reduce((s, x) => s + x.amount, 0), count: items.length, uploadedAt, fileName: "a.xlsx" });

test("V27.4: NV nạp thêm file CK DV khi chưa có máy Quản lý mở app — khoản mới chọn vẫn giữ sau khi lên Cloud", async (t) => {
  const sb = createSandbox();
  t.after(() => sb.__clearTimers());
  sb.saveCloudCfgToStorage({ apiKey: "AIzaSyTest", databaseURL: "https://test-default-rtdb.asia-southeast1.firebasedatabase.app", storeId: "HNI23" });
  const all = [ckItem(1, 100000), ckItem(2, 200000), ckItem(3, 300000)];
  const oldRep = report(all.slice(0, 2), 1000), newRep = report(all, 2000);
  sb.__rep = { oldRep, newRep };
  sb.$eval(`
    cloudUser = { uid: "u0", email: "nv@hni23.vn" };
    cloudServerRole = "staff"; cloudServerRoleChecked = true; cloudStaffPinnedSlot = 0;
    currentYear = 2026; currentMonth = 12; currentTab = "day-7";
    ensureMonth().days[7].ckDvReport = JSON.parse(JSON.stringify(window.__rep.newRep));
  `);
  const pubDay = sb.createEmptyDay();
  pubDay.ckDvReport = oldRep;
  const pubNode = { payload: JSON.stringify(sb.extractDayPublicForCloud(pubDay)), updatedAt: 100 };
  const shNode = { payload: JSON.stringify({ ckDvReport: newRep }), updatedAt: 200 };
  // Cột của NV đã từng lên Cloud (chưa chọn khoản nào) nên lần gửi sau phải gộp 3 chiều với bản trên Cloud
  const slotNode = { payload: JSON.stringify(sb.extractStaffSlotSlice(sb.createEmptyDay(), 0)), updatedAt: 150, slot: 0 };
  sb.__db = makeMockFbDb({ stores: { HNI23: { months: { "2026-12": { dayPublic: { 7: pubNode }, dayShared: { 7: shNode }, dayStaff: { 7: { 0: slotNode } } } } } } });
  sb.__nodes = { pubNode, shNode };
  sb.$eval(`
    fbDb = window.__db;
    cloudRemoteDayPublicCache["2026-12"] = { "7": window.__nodes.pubNode };
    cloudRemoteDaySharedCache["2026-12"] = { "7": window.__nodes.shNode };
    cloudLastSyncedMap["2026-12/day/7"] = JSON.stringify(extractDayForCloud(ensureMonth().days[7]));
  `);
  const id = sb.$eval(`(() => {
    const d = ensureMonth().days[7];
    const id = buildCkItemIdMap(d.ckDvReport.items).get(d.ckDvReport.items[2]);
    d.ckClaims[0] = [id]; d.vals.ck_dv[0] = 300000;
    recordStaffPendingFromDirty("2026-12/day/7");
    cloudPendingDirtyKeys.add("2026-12/day/7");
    return id;
  })()`);
  await sb.pushDirtyChangesToCloud(true);

  const pushed = sb.__db.getAt(`${DAY_REF}/dayStaff/7/0`);
  assert.ok(pushed, "cột của NV đã lên Cloud");
  const slice = JSON.parse(pushed.payload);
  assert.deepEqual(slice.ckClaims, [id]);
  assert.equal(slice.vals.ck_dv, 300000);

  // Bản dayPublic cũ về lại máy NV cũng không được xóa khoản vừa chọn
  sb.applyRemoteDayPublicNode("2026-12", "7", { ...pubNode, updatedAt: 101 });
  assert.deepEqual(JSON.parse(sb.$eval(`JSON.stringify(ensureMonth().days[7].ckClaims[0])`)), [id]);
  assert.equal(sb.$eval(`ensureMonth().days[7].vals.ck_dv[0]`), 300000);
});

const m5 = createM5Sandbox();
function calc(day, dayN, prev) {
  m5.__days = { [dayN]: day, ...(prev || {}) };
  return JSON.parse(m5.$eval(`(() => {
    const m = JSON.parse(JSON.stringify(ensureMonth()));
    m.days = {}; m.holidays = []; m.defaultSatSubmit = "Không"; m.prevERP = 0; m.prevDV = 0;
    for (const [n, v] of Object.entries(window.__days)) {
      const d = createEmptyDay();
      d.vals.erp[0] = v.erp; d.vals.dv098[0] = v.dv;
      v.denoms.forEach((q, k) => { d.staffDenoms[0][k] = q; });
      m.days[n] = d;
    }
    return JSON.stringify(calcDay(${dayN}, { m, year: 2026, month: 12 }));
  })()`));
}
// Tờ tiền: 500k, 200k, 100k, 50k, 20k, 10k, 5k, 2k, 1k
const notes = (...q) => [...q, ...Array(9 - q.length).fill(0)];

test("V27.4: dịch vụ âm -> trừ vào phiếu ERP, mọi tờ tiền vào phiếu ERP, không báo lệch, công nợ giữ nguyên", () => {
  const c = calc({ erp: 5_000_000, dv: -1_500_000, denoms: notes(7) }, 9);
  assert.equal(c.splitTargetBM, 3_500_000);
  assert.equal(c.splitTargetDV, 0);
  assert.equal(c.splitOffset, 1_500_000);
  assert.deepEqual(c.splitBM, notes(7));
  assert.equal(c.sumSplitDV, 0);
  assert.equal(c.diffSplitBM, 0);
  assert.equal(c.diffSplitDV, 0);
  assert.equal(c.totalDebtERP, 5_000_000);
  assert.equal(c.totalDebtDV, -1_500_000);
});

test("V27.4: ERP âm -> trừ vào phiếu dịch vụ", () => {
  const c = calc({ erp: -400_000, dv: 1_000_000, denoms: notes(1, 0, 1) }, 9);
  assert.equal(c.splitTargetBM, 0);
  assert.equal(c.splitTargetDV, 600_000);
  assert.equal(c.sumSplitBM, 0);
  assert.equal(c.sumSplitDV, 600_000);
  assert.equal(c.diffSplitDV, 0);
});

test("V27.4: Chủ nhật gộp công nợ Thứ bảy đang âm dịch vụ -> bù trừ trên tổng công nợ", () => {
  const c = calc({ erp: 1_000_000, dv: 500_000, denoms: notes(3) }, 13, { 12: { erp: 4_000_000, dv: -1_500_000, denoms: notes(5) } });
  assert.equal(c.debtMerged, true);
  assert.equal(c.splitTargetBM, 4_000_000);
  assert.equal(c.splitTargetDV, 0);
  assert.equal(c.diffSplitBM, 0);
  assert.deepEqual(c.remDenoms, notes());
});

test("V27.4: hai bên đều dương hoặc đều âm thì số phải nộp như cũ", () => {
  const c = calc({ erp: 1_000_000, dv: 500_000, denoms: notes(3) }, 9);
  assert.deepEqual([c.splitTargetBM, c.splitTargetDV, c.splitOffset], [1_000_000, 500_000, 0]);
  assert.deepEqual([c.sumSplitBM, c.sumSplitDV], [1_000_000, 500_000]);
  const n = calc({ erp: -100_000, dv: -50_000, denoms: notes() }, 9);
  assert.deepEqual([n.splitTargetBM, n.splitTargetDV, n.splitOffset], [-100_000, -50_000, 0]);
});

test("V27.4: Nộp gộp nhiều ngày — một ngày âm dịch vụ thì bù trừ trên tổng các ngày", async () => {
  const { sumMergeRange } = await import("../src/js/modules/pure/deposit-split.js");
  const day = (tongBM, tongDV, q, nopDayERP = 0) => ({ meta: { valid: true }, tongBM, tongDV, nopDayERP, nopDayDV: 0, totalDenoms: notes(q) });
  const days = { 1: day(2_000_000, 500_000, 5), 2: day(3_000_000, -1_500_000, 3), 3: { meta: { valid: false } } };
  const r = sumMergeRange((d) => days[d], 1, 3);
  assert.deepEqual([r.bm, r.dv], [4_000_000, 0]);
  assert.deepEqual(r.avail, notes(8));
  assert.deepEqual(r.autoBM, notes(8));
  // Đã nộp trước 1 triệu trong ngày: bớt khỏi tờ tiền và số phải nộp
  const p = sumMergeRange(() => day(2_000_000, 500_000, 5, 1_000_000), 1, 1);
  assert.deepEqual([p.bm, p.dv, p.avail, p.autoBM], [1_000_000, 500_000, notes(3), notes(2)]);
});
