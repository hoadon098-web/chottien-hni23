"use strict";
// V27.3: rà toàn bộ phần tiền, khóa sổ và đồng bộ Cloud. Mỗi bài dựng lại lỗi đã tìm thấy.
// @seams getCloudNowMs, pullAllCloudToLocal, requireStaffPwForCloud, attachCloudRealtimeListeners
const test = require("node:test");
const assert = require("node:assert/strict");
const { makeKit } = require("./helpers/app-kit.js");

const kit = makeKit();
const { sb, ev } = kit;
test.after(() => { sb.detachCloudListeners(); kit.done(); });
const J = (s) => JSON.parse(ev(`JSON.stringify(${s})`));
// Tháng 12/2026: ngày 12 là Thứ bảy, 13 là Chủ nhật. Tờ 500k là mệnh giá đầu tiên.
const notes = (q) => JSON.stringify([q, 0, 0, 0, 0, 0, 0, 0, 0]);

function openMonth(role = "region") {
  kit.reset({ year: 2026, month: 12, day: 12 });
  kit.login(role);
  ev(`{ const m = ensureMonth(); m.days = {}; m.holidays = []; m.conflicts = []; m.defaultSatSubmit = "Có"; m.mergeFrom = null; m.mergeTo = null; m.mergeSplitBM = null; m.mergeSplitDV = null; m.prevERP = 0; m.prevDV = 0; ensureMonth();
    cloudLastSyncedMap = {}; cloudRemoteDayStaffCache = {}; cloudRemoteDaySharedCache = {}; cloudPendingDirtyKeys.clear(); cloudForceOverwriteKeys.clear(); cloudMergeHolds.clear(); }`);
}
let r0; // lượt tải đang chạy
/** Chạy trong app: D(f) = 1 ngày dạng Cloud, N(o, ts) = 1 nút Cloud do máy khác ghi. */
const app = (body) => JSON.parse(ev(`(() => {
  const D = (f) => { const d = extractDayForCloud(createEmptyDay()); if (f) f(d); return extractDayForCloud(d); };
  const N = (o, ts) => ({ payload: JSON.stringify(o), updatedAt: ts || Date.now(), updatedBy: "x@hni23.vn", clientId: "may-khac" });
  const days = () => db["2026-12"].days;
  return JSON.stringify((() => { ${body} })());
})()`));

test("Khóa tay rồi mở khóa thì nhịp tự khóa không khóa lại; ngày trống vẫn tự khóa", () => {
  const y = sb.vnDateParts(Date.now() - 864e5);
  kit.reset({ year: y.year, month: y.month, day: y.day });
  ev(`{ const d = ensureMonth().days[${y.day}]; d.vals.erp[0] = 100000; d.staffDenoms[0] = [0,0,1,0,0,0,0,0,0]; }`);
  kit.login("region");
  const old = sb.__hni23NoAutoLock;
  const online = () => ev("cloudBaseMapLoadedOnce = true; cloudLoadedMonths.add(getMonthKey()); cloudPendingDirtyKeys.clear(); 0");
  const locked = () => ev(`!!ensureMonth().days[${y.day}].locked`);
  try {
    sb.__hni23NoAutoLock = false;
    online(); sb.toggleDayLock(y.day, { skipPreLockGuard: true }); assert.equal(locked(), true);
    online(); sb.toggleDayLock(y.day); assert.equal(locked(), false);
    online(); assert.equal([...sb.autoLockDaysAfterCutoff()].includes(y.day), false);
    assert.equal(locked(), false);
  } finally { sb.__hni23NoAutoLock = old; }
});

test("Sáng ngày 1 đang mở tháng mới: ngày cuối tháng trước có số mà chưa khóa vẫn tự khóa", async () => {
  openMonth();
  ev(`{ const d = ensureMonth().days[31]; d.vals.erp[0] = 100000; d.staffDenoms[0] = [0,0,1,0,0,0,0,0,0]; }`);
  sb.setCurrentYear(2027); sb.setCurrentMonth(1); sb.ensureMonth();
  ev(`cloudBaseMapLoadedOnce = true; cloudLoadedMonths.add("2026-12"); cloudLoadedMonths.add("2027-01"); cloudPendingDirtyKeys.clear(); 0`);
  const old = sb.__hni23NoAutoLock;
  try {
    sb.__hni23NoAutoLock = false;
    await kit.stub({ getCloudNowMs: () => Date.UTC(2027, 0, 1, 1) }, () => sb.autoLockDaysAfterCutoff());
  } finally { sb.__hni23NoAutoLock = old; }
  assert.equal(ev(`!!db["2026-12"].days[31].locked`), true);
  assert.equal(ev(`!!ensureMonth().days[1].locked`), false);
});

test("Đã chia tờ, rồi đổi số thực nộp hoặc sửa số ngày trước: phiếu nộp chia lại cho khớp số phải nộp", () => {
  openMonth();
  ev(`{ const d = ensureMonth().days[9]; d.vals.erp[0] = 10000000; d.staffDenoms[0] = ${notes(20)}; updSplit(9, "bm", 0, 19); updSplit(9, "bm", 0, 20); }`);
  sb.updDayMeta(9, "nopDay_ERP", 4000000);
  let c = J("calcDay(9)");
  assert.equal(c.splitTargetBM, 6000000); assert.equal(c.sumSplitBM, 6000000);

  openMonth();
  ev(`{ const m = ensureMonth(); m.days[12].satSubmit = "Không"; m.days[12].vals.erp[0] = 5000000; m.days[12].staffDenoms[0] = ${notes(10)}; m.days[13].vals.erp[0] = 1000000; m.days[13].staffDenoms[0] = ${notes(2)}; }`);
  sb.updSplit(13, "bm", 0, 11); sb.updSplit(13, "bm", 0, 12);
  assert.equal(J("calcDay(13)").sumSplitBM, 6000000);
  ev("reportRowsUnlocked = true; 0");
  sb.updStaffDenom(12, 0, 0, 16);
  ev(`ensureMonth().days[12].vals.erp[0] = 8000000; saveDB("2026-12/day/12")`);
  c = J("calcDay(13)");
  assert.equal(c.splitTargetBM, 9000000); assert.equal(c.sumSplitBM, 9000000);
});

test("Đổi mặc định Thứ bảy nộp tiền: ngày Thứ bảy đã khóa giữ nguyên công nợ", () => {
  openMonth();
  ev(`{ const m = ensureMonth(); m.defaultSatSubmit = "Không"; m.days[11].vals.erp[0] = 7000000; m.days[12].vals.erp[0] = 5000000; m.days[12].locked = true; saveDB("x"); }`);
  const before = ev("calcDay(12).totalDebtERP");
  sb.updMonthCfg("defaultSatSubmit", "Có");
  assert.equal(ev("calcDay(12).totalDebtERP"), before);
});

test("Hẹn đổi người từ ngày 20: các ngày từ hôm nay tới 19 vẫn là người cũ dù chưa có số", async () => {
  openMonth();
  ev(`{ const m = ensureMonth(); m.staff[2] = { name: "An", fullName: "An", erpCode: "700999", bccs: "an1" }; m.days[10].vals.erp[2] = 1000; saveDB("x"); }`);
  const res = await kit.stub({ getCloudNowMs: () => Date.UTC(2026, 11, 12, 3) }, () => sb.performStaffSwap(sb.ensureMonth(), 2, 20, { name: "NV3" }));
  assert.deepEqual([...res.kept], [10], "chỉ báo số ngày người cũ đã có số");
  const name = (d) => ev(`getEffectiveStaffForDay(ensureMonth(), ${d}, 2).name`);
  assert.equal(name(10), "An"); assert.equal(name(12), "An"); assert.equal(name(19), "An"); assert.equal(name(20), "NV3");
  assert.equal(ev("ensureMonth().staff[2].erpCode"), "", "mã của người cũ không dính sang người mới");
});

test("Nợ BM và nợ DV bù nhau vừa hết: phiếu ngày sau vẫn tính là có nợ cộng dồn", () => {
  openMonth();
  ev(`{ const m = ensureMonth(); m.days[12].satSubmit = "Không"; m.days[12].vals.erp[0] = 5000000; m.days[12].vals.ck_dv[0] = 5000000; m.days[13].vals.erp[0] = 1000000; saveDB("x"); }`);
  const c = J("calcDay(13)");
  assert.equal(c.n1_erp + c.n1_dv, 0);
  assert.equal(c.hasCarriedDebt, true); assert.equal(c.debtMerged, true); assert.equal(c.totalDebtERP, 6000000);
  // V27.4: DV âm 5 triệu trừ vào phiếu ERP nên tiền mặt phải nộp còn 1 triệu; công nợ ERP vẫn 6 triệu
  assert.equal(c.splitTargetBM, 1000000); assert.equal(c.splitTargetDV, 0);
});

test("Đặt Không nộp cho Thứ bảy chưa có số: vẫn được lưu trên máy và gửi lên Cloud", () => {
  openMonth();
  sb.updDayMeta(12, "satSubmit", "Không");
  assert.equal(J("buildCompactDbForStorage(db)")["2026-12"].days[12].satSubmit, "Không");
  assert.equal(ev("hasSingleDayMeaningfulData(ensureMonth().days[12])"), true);
});

test("Dọn chi tiết thẻ của ngày cũ: số tiền phải nộp không đổi khi còn khoản nhân viên nhận chờ xác nhận", () => {
  openMonth();
  ev(`{ const d = ensureMonth().days[5]; d.vals.erp[0] = 10000000; d.locked = true; d.cardPool = [{ id: "c1", key: "payoo", owner: -1, amount: 3000000, detail: "x" }]; d.cardClaims[0] = [{ id: "c1", ts: 1 }]; saveDB("x"); }`);
  const before = ev("calcDay(5).totalDebtERP");
  ev(`ensureMonth().days[5] = stripDayHeavyDetails(ensureMonth().days[5]).day; saveDB("x")`);
  assert.equal(ev("calcDay(5).totalDebtERP"), before);
});

test("Máy khác xóa số của một nhân viên: bản sửa ở máy này nhận theo, không đẩy số cũ lên lại", () => {
  openMonth();
  assert.deepEqual(app(`const old = D(d => { d.vals.erp[0] = 100; d.vals.erp[3] = 70; });
    days()[5] = old; cloudLastSyncedMap["2026-12/day/5"] = JSON.stringify(old);
    applyRemoteDayNode("2026-12", "5", N(D(d => { d.vals.erp[0] = 300; })));
    return [days()[5].vals.erp[0], days()[5].vals.erp[3]];`), [300, 0]);
});

test("Bấm Tải toàn bộ từ Cloud: số cũ trên máy không đè lên số mới của Cloud", async () => {
  openMonth();
  const r = await kit.stub({
    requireStaffPwForCloud: (_t, go) => { r0 = go(); }, attachCloudRealtimeListeners: () => {},
    pullAllCloudToLocal: async () => app(`applyRemoteDayNode("2026-12", "5", N(D(d => { d.vals.erp[0] = 300; }))); return true;`)
  }, async () => {
    app(`const old = D(d => { d.vals.erp[0] = 100; d.vals.erp[3] = 70; }); days()[5] = old; cloudLastSyncedMap["2026-12/day/5"] = JSON.stringify(old); return 1;`);
    sb.manualCloudPullAll(); await r0;
    return J(`[db["2026-12"].days[5].vals.erp[0], db["2026-12"].days[5].vals.erp[3]]`);
  });
  assert.deepEqual(r, [300, 0]);
});

test("Quản lý sửa hộ cột nhân viên chưa kịp gửi, nhân viên gửi bản mới: giữ cả hai số", () => {
  openMonth();
  assert.deepEqual(app(`const base = D(d => { d.vals.erp[0] = 1; });
    days()[5] = D(d => { d.vals.erp[0] = 1; d.vals.erp[2] = 777; }); cloudLastSyncedMap["2026-12/day/5"] = JSON.stringify(base);
    const slot = extractStaffSlotSlice(D(d => { d.vals.dv098[2] = 55; }), 2);
    applyRemoteMonthObject("2026-12", { days: { 5: N(base, 1000) }, dayStaff: { 5: { 2: N(slot) } } });
    return [days()[5].vals.erp[2], days()[5].vals.dv098[2]];`), [777, 55]);
});

test("Hóa đơn 098: hai máy cùng thêm và nhận khoản khác nhau thì không khoản nào mất", () => {
  openMonth();
  assert.deepEqual(app(`const it = (id, st, a, am) => ({ id, amount: am, status: st, assignedStaffIdx: a });
    const base = D(d => { d.bccsCcqItems = [it("a", "pending", -1, 50000)]; });
    const mine = D(d => { d.bccsCcqItems = [it("a", "applied", 1, 50000)]; d.vals.dv098[1] = 50000; });
    const cloud = D(d => { d.bccsCcqItems = [it("a", "pending", -1, 50000), it("b", "applied", 4, 100000)]; d.vals.dv098[4] = 100000; });
    const m = mergeDayThreeWay(base, mine, cloud).merged;
    return [m.bccsCcqItems.map(x => x.id).sort(), m.vals.dv098[1], m.vals.dv098[4]];`), [["a", "b"], 50000, 100000]);
});

test("Nhân viên bỏ nhận khoản Hóa đơn 098: máy Quản lý trả khoản về chờ và trừ đúng số tiền", () => {
  openMonth();
  assert.deepEqual(app(`const it = (st, a) => [{ id: "a", amount: 100000, status: st, assignedStaffIdx: a }];
    const cur = D(d => { d.vals.dv098[1] = 300000; d.bccsCcqItems = it("applied", 1); });
    const nv = D(d => { d.vals.dv098[1] = 200000; d.bccsCcqItems = it("pending", -1); });
    days()[5] = cur; cloudLastSyncedMap["2026-12/day/5"] = JSON.stringify(cur);
    cloudRemoteDayStaffCache["2026-12"] = { 5: { 1: N(extractStaffSlotSlice(nv, 1)) } };
    cloudRemoteDaySharedCache["2026-12"] = { 5: N(extractSharedDaySlice(nv)) };
    const o = overlayCachedStaffAndSharedOnDay("2026-12", "5", cur).day;
    return [o.vals.dv098[1], o.bccsCcqItems[0].status, o.bccsCcqItems[0].assignedStaffIdx];`), [200000, "pending", -1]);
  assert.deepEqual(app(`const mk = (v, c) => extractStaffSlotSlice(D(d => { d.vals.dv098[1] = v; d.bccsCcqItems = c; }), 1);
    const a = [{ id: "a", amount: 100000, status: "applied", assignedStaffIdx: 1 }];
    const m = mergeStaffSlotSliceThreeWay(mk(300000, a), mk(200000, []), mk(300000, a), 1, []);
    const o = m.merged || m; return [o.vals.dv098, (o.ccqApplied || []).length];`), [200000, 0]);
});

test("Hai máy cùng sửa số nộp hôm trước: ghi vào Lịch sử số bị lệch; hai máy cùng thêm ngày nghỉ thì giữ cả hai", () => {
  openMonth();
  assert.deepEqual(app(`return findDayCellConflicts(D(), D(d => { d.nopN1_ERP = 1000000; }), D(d => { d.nopN1_ERP = 9000000; }));`),
    [{ t: "m", k: "nopN1_ERP", mine: 1000000, cloud: 9000000 }]);
  assert.deepEqual(app(`const m = (h) => ({ ...ensureMonth(), holidays: h }); const r = mergeMonthMetaThreeWay(m([1]), m([1, 5]), m([1, 9])); return r.holidays || r;`), [1, 5, 9]);
});

test("Ngày bị xóa trên Cloud trong lúc máy này sửa dở: không đẩy cả ngày lên lại, bản máy này được cất vào lịch sử", () => {
  openMonth();
  const r = app(`const base = D(d => { d.vals.erp[0] = 1000; d.vals.erp[1] = 2000; });
    days()[5] = D(d => { d.vals.erp[0] = 1000; d.vals.erp[1] = 2000; d.vals.erp[2] = 5; }); cloudLastSyncedMap["2026-12/day/5"] = JSON.stringify(base);
    applyCloudBranchesToLocal({ months: {}, queriedMonths: ["2026-12"] });
    return { erp: days()[5].vals.erp.slice(0, 3), saved: (localStorage.getItem("hni23_cloud_conflict_backups_v1") || "").includes("2000") };`);
  assert.deepEqual(r.erp, [0, 0, 0]);
  assert.equal(r.saved, true, "số cũ phải còn chỗ để Quản lý xem lại");
});
