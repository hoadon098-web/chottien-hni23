"use strict";
// V28.3: lỗi tìm thấy khi rà lại các bản từ V27.0: khoản thẻ của thu ngân chưa có trong Nhân sự đã duyệt cho NV khác, và ngày chờ khóa thuộc tháng không mở.
// @seams uiConfirm
const test = require("node:test");
const assert = require("node:assert/strict");
const { makeKit } = require("./helpers/app-kit.js");

const kit = makeKit();
const { sb, ev } = kit;
test.after(() => kit.done());

const HEAD = "NGÀY\tMÃ PHIẾU\tSIÊU THỊ\tTHU NGÂN\tKHÁCH HÀNG\tHĐ CÀ THẺ\tLOẠI THẺ\tTIỀN THU\tTIỀN CHI";
const AN = "100001-Nguyễn Văn An", BINH = "100002-Trần Thị Bình", LA = "100099-Phạm Văn Lạ";
/** @param {[string, string, string, number][]} rows */
const card = (rows) => {
  const text = ["BÁO CÁO THANH TOÁN THẺ", HEAD, ...rows.map(([mp, nv, loai, amt]) => `12/12/2026\t${mp}\tHNI23\t${nv}\tKhach ${mp}\tHD${mp}\t${loai}\t${amt}\t0`),
    `Tổng cộng\t\t\t\t\t\t\t${rows.reduce((a, r) => a + r[3], 0)}\t0`].join("\n");
  const b = Buffer.from(text, "utf8");
  return { name: "the.csv", text, arrayBuffer: async () => b.buffer.slice(b.byteOffset, b.byteOffset + b.length) };
};
const ROWS = [["PT1", AN, "Payoo", 2300000], ["PT2", BINH, "Payoo", 1449000], ["PT3", LA, "Payoo", 5000000]];
const day = () => ev("ensureMonth().days[12]");
const modal = () => ev("pendingManagerReconcileState");
async function until(fn) { for (let i = 0; i < 100 && !fn(); i++) await kit.wait(10); assert.ok(fn(), "chờ quá lâu"); }
const pick = (f) => sb.handleSmartMultiFileInput({ target: { files: [f], value: "x" } });
const total = (s) => ev(`CARD_RULES.reduce((a, r) => a + (Number(ensureMonth().days[12].vals[r.key][${s}]) || 0), 0)`);

/** Bảng đang có: An 2.300.000, Bình 1.449.000 và khoản 5.000.000 của người lạ đã duyệt cho Bình. */
async function setup() {
  kit.reset({ year: 2026, month: 12, day: 12 });
  ev(`{ localStorage.removeItem("hni23_pending_day_locks_v1");
    const m = ensureMonth(); Object.assign(m.staff[0], { name: "An", fullName: "Nguyễn Văn An", erpCode: "100001" }); Object.assign(m.staff[1], { name: "Bình", fullName: "Trần Thị Bình", erpCode: "100002" });
    const d = m.days[12]; CARD_RULES.forEach(r => { d.vals[r.key] = Array(9).fill(0); }); d.cardItems = []; d.cardPool = []; d.cardClaims = Array.from({ length: 9 }, () => []); d.sharedReports = {}; d.dayLog = []; d.locked = false; currentTab = "day-12"; }`);
  kit.login("region");
  await pick(card(ROWS.slice(0, 2)));
  // khoản của người lạ nằm trong danh sách chung (như lúc nhân viên tự nạp file), Bình xin nhận, Quản lý duyệt
  const run = pick(card(ROWS));
  await until(() => ev("pendingImportState"));
  const pid = ev("pendingImportState.cardPoolItems.find(x => x.amount === 5000000).id");
  ev(`mergeCardPoolInto(ensureMonth().days[12], pendingImportState.cardPoolItems)`);
  sb.closeExtraStaffModal(); await run;
  ev(`ensureMonth().days[12].cardClaims[1].push({ id: ${JSON.stringify(pid)}, from: -1, ts: 1 })`);
  await sb.managerDecideCardClaim(12, 1, pid, true, true);
  assert.deepEqual([total(0), total(1)], [2300000, 6449000]);
}

test("Thu ngân chưa có trong Nhân sự, khoản đã duyệt cho NV khác: nạp lại không hỏi gán người mới, không báo lệch", async () => {
  await setup();
  const run = pick(card(ROWS));
  await until(() => modal() || ev("pendingImportState"));
  assert.equal(ev("pendingImportState"), null, "không hỏi lại người lạ");
  assert.deepEqual(Array.from(modal().rows, r => [r.dispName, r.status]), [["An", "ok"], ["Bình", "ok"]]);
  assert.match(kit.text("managerReconcileDesc"), /1 khoản lên hộ Quản lý đã duyệt[\s\S]*5\.000\.000đ: Phạm Văn Lạ lên, Bình nhận/);
  await sb.closeManagerReconcileModal(true); await run;
  assert.deepEqual([total(0), total(1)], [2300000, 6449000]);
});

test("Người lạ còn khoản chưa duyệt: chỉ hỏi phần còn lại", async () => {
  await setup();
  const run = pick(card([...ROWS, ["PT4", LA, "Payoo", 700000]]));
  await until(() => ev("pendingImportState"));
  assert.deepEqual(Array.from(ev("pendingImportState.unknownList"), u => [u.total, u.rowCount, u.items.length]), [[700000, 1, 1]]);
  sb.closeExtraStaffModal(); await run;
});

test("Nhân viên tự nạp lại báo cáo thẻ: khoản đã duyệt từ người lạ không bị trừ khỏi cột của mình", async () => {
  await setup();
  kit.login("staff", { slot: 1 });
  ev(`staffSelfEditCtx.erpCode = "100002"`);
  ev(`lastUploadCommitOutcome = ""`);
  await kit.stub({ getStaffEditBlockReason: () => null }, async () => { await pick(card(ROWS)); });
  assert.equal(ev("lastUploadCommitOutcome"), "committed");
  assert.deepEqual([total(0), total(1)], [2300000, 6449000]);
  assert.equal(day().cardItems.filter(it => it.amount === 5000000 && it.staffIdx === 1).length, 1);
});

test("Đối chiếu thẻ cả tháng: khoản của người lạ đã duyệt cũng tính cho người nhận", async () => {
  await setup();
  const rec = sb.reconcileCardReport(sb.buildCardRecData([sb.parseCardPaymentReportMulti(card(ROWS).text.split("\n"), "the.csv")], 2026, 12), ev("ensureMonth()"), { daysInMonth: 31 });
  assert.equal(rec.rows.find(r => r.day === 12).st, "ok");
  assert.deepEqual(Array.from(rec.approved, x => [x.from, x.to, x.amt]), [["Phạm Văn Lạ", "Bình", 5000000]]);
});

test("Ngày chờ khóa thuộc tháng trước vẫn được khóa khi app đang mở tháng này", () => {
  kit.reset({ year: 2026, month: 12, day: 31 });
  ev(`{ const d = ensureMonth().days[31]; d.vals.erp = [1000,0,0,0,0,0,0,0,0]; d.locked = false; d.autoLocked = 1; setPendingDayLock("2026-12", 31, { sendEodOverride: false }); }`);
  kit.login("region");
  ev(`currentYear = 2027; currentMonth = 1; ensureMonth(); cloudMergeHolds.clear(); cloudInFlightKeys.clear(); cloudForceOverwriteKeys.clear(); cloudPendingDirtyKeys.clear(); cloudPendingDirtyKeys.add("2026-12/day/31"); cloudLoadedMonths.clear(); cloudLoadedMonths.add("2027-01"); cloudLoadedMonths.add("2026-12");`);
  const locked = () => ev(`db["2026-12"].days[31].locked`);
  sb.runPendingDayLocks();
  assert.equal(locked(), false, "Cloud chưa nhận số thì chưa khóa");
  ev("cloudPendingDirtyKeys.clear()");
  sb.runPendingDayLocks();
  assert.equal(locked(), true);
  assert.equal(ev(`isDayLockPending("2026-12", 31)`), false);
  assert.equal(!!ev(`db["2027-01"].days[31].locked`), false, "không khóa nhầm ngày cùng số của tháng đang mở");
  assert.ok(ev(`cloudPendingDirtyKeys.has("2026-12/day/31")`), "cờ khóa được gửi lên Cloud");
  assert.ok(kit.said("31/12"));
});
