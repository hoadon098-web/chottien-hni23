// V23.1: ngày 1 rơi vào ngày nghỉ mà tồn tháng trước trống / lệch thì phải báo; ngày lễ cố định chưa đánh dấu nghỉ thì gợi ý.
"use strict";
const { test } = require("node:test");
const assert = require("node:assert/strict");
const { createSandbox, makeMockFbDb } = require("./helpers/m2-sandbox.js");

/** Tháng 11/2026 (ngày 1 là Chủ nhật), tiền cuối tháng 10 chưa nộp: ERP 5.000.000, DV 098 700.000. */
function setup(t, { year = 2026, month = 11, prev = true } = {}) {
  const sb = createSandbox();
  t.after(() => sb.__clearTimers());
  sb.$eval(`
    currentYear = ${year}; currentMonth = ${month}; currentTab = "day-1"; db = {}; cloudUser = null;
    ensureMonth();
    if (${prev}) {
      const d = createEmptyDay(); d.vals.erp[0] = 5000000; d.vals.dv098[0] = 700000;
      db["2026-10"] = JSON.parse(JSON.stringify(db["2026-11"] || ensureMonth())); db["2026-10"].days = { 31: d };
    }
    setDbDataRevision(dbDataRevision + 1);
  `);
  sb.bar = (day = 1, staff = false) => sb.$eval(`renderOpeningDebtBar(${day}, calcDay(${day}), ensureMonth().days[${day}] || createEmptyDay(), "", ${staff})`);
  sb.setOpening = (erp, dv) => sb.$eval(`ensureMonth().prevERP = ${erp}; ensureMonth().prevDV = ${dv}; setDbDataRevision(dbDataRevision + 1);`);
  return sb;
}

test("Ngày 1 là ngày nghỉ, tồn tháng trước còn trống -> báo thiếu kèm số cuối tháng trước và nút lấy lại", (t) => {
  const html = setup(t).bar();
  assert.match(html, /5\.000\.000/);
  assert.match(html, /700\.000/);
  assert.match(html, /autoPullPrevMonthDebt\(\)/);
});

test("Tồn đã nhập nhưng khác số cuối tháng trước -> báo lệch; khớp thì không báo", (t) => {
  const sb = setup(t);
  sb.setOpening(4000000, 700000);
  assert.match(sb.bar(), /4\.000\.000/);
  sb.setOpening(5000000, 700000);
  assert.equal(sb.bar(), "");
});

test("Bấm nút lấy tồn xong thì hết báo", async (t) => {
  const sb = setup(t);
  sb.$eval("monthSettingsUnlocked = true;");
  await sb.autoPullPrevMonthDebt();
  assert.equal(sb.bar(), "");
});

test("Không báo cho Nhân viên, khi đã sửa tay công nợ N-1, khi không có tháng trước, hoặc khi ngày 1 là ngày làm việc", (t) => {
  assert.equal(setup(t).bar(1, true), "");
  const manual = setup(t);
  manual.$eval(`ensureMonth().days[1] = Object.assign(createEmptyDay(), { debtOverride: { n1_erp: 4900000, n1_dv: 700000 } }); setDbDataRevision(dbDataRevision + 1);`);
  assert.equal(manual.bar(), "");
  assert.equal(setup(t, { prev: false }).bar(), "");
  assert.equal(setup(t, { month: 12, prev: false }).bar(), ""); // 01/12/2026 là Thứ 3
});

test("Ngày 1 đã khóa sổ: vẫn báo lệch nhưng không có nút", (t) => {
  const sb = setup(t);
  sb.$eval(`ensureMonth().days[1] = Object.assign(createEmptyDay(), { locked: true }); setDbDataRevision(dbDataRevision + 1);`);
  const html = sb.bar();
  assert.match(html, /5\.000\.000/);
  assert.doesNotMatch(html, /data-act-click/);
});

test("Có Cloud mà tháng trước chưa tải trong phiên -> tự tải 1 lần rồi mới so; tồn khác 0 thì chưa báo khi chưa tải", async (t) => {
  const sb = setup(t);
  sb.setOpening(4000000, 700000);
  sb.__fb = makeMockFbDb({ stores: { HNI23: {} } });
  sb.$eval(`fbDb = window.__fb; cloudUser = { uid: "u", email: "ql@hni23.vn" }; cloudLoadedMonths = new Set();
    window.__need = []; onSignal("cloudMonthNeeded", (mk) => { window.__need.push(mk); return Promise.resolve(false); });`);
  assert.equal(sb.bar(), "");
  sb.bar();
  await new Promise(r => setTimeout(r, 5));
  assert.deepEqual([...sb.__need], ["2026-10"]);
  sb.$eval(`cloudLoadedMonths = new Set(["2026-10"]);`);
  assert.match(sb.bar(), /4\.000\.000/);
});

test("Ngày lễ cố định rơi vào ngày làm việc mà chưa đánh dấu nghỉ -> gợi ý; bấm thì thêm vào ngày nghỉ, giữ ngày nghỉ cũ", (t) => {
  const sb = setup(t, { year: 2027, month: 1, prev: false }); // 01/01/2027 là Thứ 6
  sb.$eval(`ensureMonth().holidays = [5]; monthSettingsUnlocked = true; setDbDataRevision(dbDataRevision + 1);`);
  assert.match(sb.bar(), /markDayHoliday\(1\)/);
  assert.equal(sb.bar(4), "");
  sb.markDayHoliday(1);
  assert.deepEqual([...sb.$eval("ensureMonth().holidays")], [1, 5]);
  assert.doesNotMatch(sb.bar(), /markDayHoliday/);
});

test("Nút trên các cảnh báo đều có trong danh sách nút bấm của app", (t) => {
  const actions = [setup(t).bar(), setup(t, { year: 2027, month: 1, prev: false }).bar()]
    .map((html) => /data-act-click="(\w+)\(/.exec(html)[1]);
  assert.deepEqual(actions, ["autoPullPrevMonthDebt", "markDayHoliday"]);
  const sb = setup(t);
  for (const a of actions) assert.equal(typeof sb.$eval("ACTIONS")[a], "function", a);
});
