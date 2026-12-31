"use strict";
// V30.3: làm lại (Ctrl+Y) sau khi hoàn tác từ tháng khác; hoàn tác đổi người không nhầm người tạm; sửa tên khi Cloud vừa về.
// @seams openStaffSlotModal, pushUndoState, saveDB
const test = require("node:test");
const assert = require("node:assert/strict");
const { makeKit } = require("./helpers/app-kit.js");

const kit = makeKit();
const { sb, ev } = kit;
const month = () => ev("ensureMonth()");
test.after(() => kit.done());
test.beforeEach(() => { kit.reset(); sb.document.body.classList.remove("app-locked", "cloud-gate-locked"); });

const withData = (days) => { const m = month(); for (const n of days) { m.days[n] = sb.createEmptyDay(); m.days[n].vals.erp[0] = 1000 * n; } sb.invalidatePerfCaches(); return m; };

test("Hoàn tác rồi làm lại khi đang xem tháng khác: số của đúng tháng quay lại, tháng đang xem không đổi", () => {
  for (const scope of [5, "meta", null]) {
    kit.reset(); ev("undoHistoryStack.length = 0; setRedoHistoryStack([])");
    const dec = withData([5]); dec.prevERP = 100;
    ev(`currentTab = "day-5"`);
    sb.pushUndoState("sửa", "", scope);
    dec.days[5].vals.erp[0] = 7777; dec.prevERP = 200;
    ev(`currentMonth = 11; currentTab = "day-9"`);
    const nov = month(); nov.prevERP = 33; nov.days[5] = sb.createEmptyDay(); nov.days[5].vals.erp[0] = 11;
    const get = () => { const m = ev(`db["2026-12"]`); return scope === "meta" ? m.prevERP : m.days[5].vals.erp[0]; };
    const [before, after] = scope === "meta" ? [100, 200] : [5000, 7777];
    sb.performAppUndo();
    assert.equal(get(), before, `hoàn tác ${scope}`); assert.equal(ev("currentMonth"), 12);
    sb.performAppRedo();
    assert.equal(get(), after, `làm lại ${scope}`); assert.equal(ev("currentMonth"), 12); assert.equal(ev("currentTab"), "day-5");
    const n = ev(`db["2026-11"]`); assert.equal(n.days[5].vals.erp[0], 11); assert.equal(n.prevERP, 33);
  }
});

test("Hoàn tác đổi người: người tạm một ngày sau khi người mới đã làm không bị coi là lần đổi", () => {
  const m = withData([3, 5, 12, 20]); const old = m.staff[0].name;
  const temp = () => { m.days[20].dayStaffOverrides = { 0: { name: "Người Tạm" } }; };
  temp(); assert.equal(sb.findLatestStaffSwap(m, 0), null, "chưa đổi người lần nào");
  m.days[20].dayStaffOverrides = {};
  sb.applyStaffReplacementFromDay(m, 0, 10); m.staff[0].name = "Người Mới"; temp();
  const latest = sb.findLatestStaffSwap(m, 0);
  assert.equal(latest.snap.name, old); assert.deepEqual(Array.from(latest.days), [3, 5]);
  sb.undoStaffSwapData(m, 0, latest);
  assert.equal(m.staff[0].name, old); assert.equal(m.days[20].dayStaffOverrides["0"].name, "Người Tạm");
});

test("Hoàn tác đổi người: người mới chưa có ngày nào có số vẫn hoàn tác được", () => {
  const m = withData([3, 5]); const old = m.staff[0].name;
  sb.applyStaffReplacementFromDay(m, 0, 10); m.staff[0].name = "Người Mới";
  assert.equal(sb.findLatestStaffSwap(m, 0).snap.name, old);
});

test("Chỉ sửa tên: dữ liệu Cloud về lúc hộp hỏi đang mở thì tên mới vẫn được lưu", async () => {
  const m = withData([3]);
  await kit.stub({ uiConfirm: async () => {
    const meta = sb.extractMonthMetaForCloud(m); meta.prevERP = 555;
    sb.applyRemoteMetaNode("2026-12", { payload: JSON.stringify(meta), updatedAt: 1 });
    return false;
  } }, () => sb.updStaffCfg(0, "name", "Tên Viết Lại"));
  assert.equal(month().prevERP, 555); assert.equal(month().staff[0].name, "Tên Viết Lại");
});
