"use strict";
// V28.3: khoản thẻ NV A lên hộ, NV B nhận và Quản lý đã duyệt: nạp lại báo cáo không báo lệch, không trả khoản về A.
// @seams uiConfirm
const test = require("node:test");
const assert = require("node:assert/strict");
const { makeKit } = require("./helpers/app-kit.js");

const kit = makeKit();
const { sb, ev } = kit;
test.after(() => kit.done());

const HEAD = "NGÀY\tMÃ PHIẾU\tSIÊU THỊ\tTHU NGÂN\tKHÁCH HÀNG\tHĐ CÀ THẺ\tLOẠI THẺ\tTIỀN THU\tTIỀN CHI";
const AN = "100001-Nguyễn Văn An", BINH = "100002-Trần Thị Bình";
/** @param {[string, string, string, number][]} rows */
const card = (rows) => {
  const text = ["BÁO CÁO THANH TOÁN THẺ", HEAD, ...rows.map(([mp, nv, loai, amt]) => `12/12/2026\t${mp}\tHNI23\t${nv}\tKhach ${mp}\tHD${mp}\t${loai}\t${amt}\t0`),
    `Tổng cộng\t\t\t\t\t\t\t${rows.reduce((a, r) => a + r[3], 0)}\t0`].join("\n");
  const b = Buffer.from(text, "utf8");
  return { name: "the.csv", text, arrayBuffer: async () => b.buffer.slice(b.byteOffset, b.byteOffset + b.length) };
};
const ROWS = [["PT1", AN, "Payoo", 2300000], ["PT2", BINH, "Payoo", 1449000], ["PT3", BINH, "Payoo", 13747000], ["PT4", BINH, "ONEPAY", 33243000]];
const day = () => ev("ensureMonth().days[12]");
const modal = () => ev("pendingManagerReconcileState");
async function until(fn) { for (let i = 0; i < 100 && !fn(); i++) await kit.wait(10); assert.ok(fn(), "chờ quá lâu"); }
const pick = (f) => sb.handleSmartMultiFileInput({ target: { files: [f], value: "x" } });
const total = (s) => ev(`CARD_RULES.reduce((a, r) => a + (Number(ensureMonth().days[12].vals[r.key][${s}]) || 0), 0)`);
const statuses = () => Array.from(modal().rows, r => [r.dispName, r.status]);

/** Nạp báo cáo lần đầu, An xin nhận 2 khoản Bình quẹt hộ, Quản lý duyệt. */
async function setup() {
  kit.reset({ year: 2026, month: 12, day: 12 });
  ev(`{ localStorage.removeItem("hni23_pending_day_locks_v1"); setPendingDayLock("2026-12", 12, null);
    const m = ensureMonth(); Object.assign(m.staff[0], { name: "An", fullName: "Nguyễn Văn An", erpCode: "100001" }); Object.assign(m.staff[1], { name: "Bình", fullName: "Trần Thị Bình", erpCode: "100002" });
    const d = m.days[12]; CARD_RULES.forEach(r => { d.vals[r.key] = Array(9).fill(0); }); d.cardItems = []; d.cardPool = []; d.cardClaims = Array.from({ length: 9 }, () => []); d.sharedReports = {}; d.dayLog = []; d.locked = false; currentTab = "day-12"; }`);
  kit.login("region");
  await pick(card(ROWS));
  assert.deepEqual([total(0), total(1)], [2300000, 48439000]);
  for (const amt of [13747000, 33243000]) {
    const id = day().cardItems.find(it => it.amount === amt).id;
    ev(`ensureMonth().days[12].cardClaims[0].push({ id: ${JSON.stringify(id)}, from: 1, ts: 1 })`);
    await sb.managerDecideCardClaim(12, 0, id, true, true);
  }
  assert.deepEqual([total(0), total(1)], [49290000, 1449000]);
}

test("Nạp lại báo cáo thẻ khi ngày còn mở: khớp hết, chỉ ghi chú khoản đã duyệt", async () => {
  await setup();
  const run = pick(card(ROWS));
  await until(modal);
  assert.deepEqual(statuses(), [["An", "ok"], ["Bình", "ok"]]);
  assert.match(kit.text("managerReconcileDesc"), /2 khoản lên hộ Quản lý đã duyệt[\s\S]*13\.747\.000đ: Bình lên, An nhận/);
  await sb.closeManagerReconcileModal(true); await run;
  assert.deepEqual([total(0), total(1)], [49290000, 1449000]);
});

test("Đối soát ngày đã khóa: không hỏi gì, bảng tổng kết ghi khoản đã duyệt", async () => {
  await setup();
  ev("ensureMonth().days[12].locked = true");
  await pick(card(ROWS));
  assert.equal(modal(), null);
  assert.equal(day().locked, true);
  assert.match(String(sb.document.getElementById("importBatchSummaryModal").innerHTML), /2 khoản lên hộ Quản lý đã duyệt/);
});

test("Có lệch thật ở người nhận: chỉ báo phần lệch thật, lấy số mới không làm mất khoản lên hộ", async () => {
  await setup();
  ev("ensureMonth().days[12].locked = true");
  const run = pick(card([...ROWS, ["PT5", AN, "Payoo", 500000]]));
  await until(modal);
  assert.deepEqual(Array.from(modal().rows, r => [r.dispName, r.diff]), [["An", 500000], ["Bình", 0]]);
  const orig = sb.document.querySelectorAll;
  sb.document.querySelectorAll = function (sel) {
    return sel === ".mgr-reconcile-chk" ? modal().rows.map(r => ({ checked: r.sIdx === 0, disabled: r.status === "ok", dataset: { sidx: String(r.sIdx), status: r.status } })) : orig.call(sb.document, sel);
  };
  sb.applyManagerReconcileSelection();
  sb.document.querySelectorAll = orig;
  await run;
  assert.deepEqual([total(0), total(1)], [49790000, 1449000]);
  assert.deepEqual(Array.from(day().cardItems, it => [it.amount, it.staffIdx]).sort((a, b) => a[0] - b[0]),
    [[500000, 0], [1449000, 1], [2300000, 0], [13747000, 0], [33243000, 0]]);
});

test("Khoản chưa duyệt vẫn tính cho người quẹt", async () => {
  await setup();
  const id = day().cardItems.find(it => it.amount === 1449000).id;
  ev(`ensureMonth().days[12].cardClaims[0].push({ id: ${JSON.stringify(id)}, from: 1, ts: 1 })`);
  const run = pick(card(ROWS));
  await until(modal);
  assert.equal(modal().payload.approvedCards.length, 2);
  assert.equal(modal().payload.knownCardItems.find(it => it.id === id).staffIdx, 1);
  await sb.closeManagerReconcileModal(true); await run;
});

test("Đối chiếu thẻ cả tháng: ngày có khoản lên hộ đã duyệt là khớp, có bảng ghi chú riêng", async () => {
  await setup();
  const lines = card(ROWS).text.split("\n");
  const rec = sb.reconcileCardReport(sb.buildCardRecData([sb.parseCardPaymentReportMulti(lines, "the.csv")], 2026, 12), ev("ensureMonth()"), { daysInMonth: 31 });
  assert.equal(rec.rows.find(r => r.day === 12).st, "ok");
  assert.equal(rec.cases.length, 0);
  assert.deepEqual(Array.from(rec.approved, x => [x.from, x.to, x.amt]), [["Bình", "An", 13747000], ["Bình", "An", 33243000]]);
  assert.match(sb.cardRecCasesHtml(rec, 1, 31), /Khoản lên hộ Quản lý đã duyệt \(2\)/);
});
