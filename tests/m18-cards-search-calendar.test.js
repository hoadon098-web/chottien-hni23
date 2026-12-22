"use strict";
// V23.2: duyệt / gán khoản thẻ lên hộ, gộp danh sách thẻ, tìm giao dịch cả tháng, lịch chọn ngày và chuyển trang.
// @seams openStaffErpUnlockModal, openUploadModal, getStaffEditBlockReason, getActiveStaffSelfEditIdx, openCkDvDetailModal, openBccsCcqModal, openDayLogModal, openCardDetailModal, attachCloudRealtimeListeners, layoutSec2Grid, flushActiveInputBeforeAction
const test = require("node:test");
const assert = require("node:assert/strict");
const { makeKit } = require("./helpers/app-kit.js");

const kit = makeKit();
const { sb, ev, $, wait } = kit;
const KEY = ev("CARD_RULES[0].key");
const day = (n = 12) => ev(`ensureMonth().days[${n}]`);
const plain = (x) => JSON.parse(JSON.stringify(x));
test.after(() => kit.done());
test.beforeEach(() => { kit.reset(); sb.document.body.classList.remove("app-locked", "cloud-gate-locked"); });

/** Khoản "a" đang ở cột Toán (1); khoản "p" mới có trong báo cáo chung, đứng tên Trang (2). */
function cards(claims = {}) {
  const d = day();
  d.vals[KEY] = Array(9).fill(0); d.vals[KEY][1] = 200000;
  d.cardItems = [{ id: "a", key: KEY, staffIdx: 1, amount: 200000, detail: "Khách A" }];
  d.cardPool = [{ id: "p", key: KEY, owner: 2, ownerName: "Trang", amount: 70000, detail: "Khách P" }];
  d.cardClaims = Array.from({ length: 9 }, () => []);
  for (const [s, ids] of Object.entries(claims)) d.cardClaims[s] = ids.map((id) => ({ id, ts: 1, from: 1 }));
  return d;
}
const vals = () => plain(day().vals[KEY]).slice(0, 3);

test("Duyệt / từ chối khoản thẻ đã vào bảng: tiền chuyển đúng cột, từ chối thì giữ nguyên", async () => {
  cards({ 0: ["a"] }); sb.openCardPickModal(12);
  kit.answers.confirm.push(false); await sb.managerDecideCardClaim(12, 0, "a", true, false); assert.deepEqual(vals(), [0, 200000, 0]);
  kit.answers.confirm.push(false); await sb.managerDecideCardClaim(12, 0, "a", false, false); assert.equal(day().cardClaims[0].length, 1);
  await sb.managerDecideCardClaim(12, 0, "a", false, false);
  assert.equal(day().cardClaims[0].length, 0); assert.deepEqual(vals(), [0, 200000, 0]);
  assert.ok(day().dayLog.some((l) => l.msg.includes("QL từ chối Phương")));
  cards({ 0: ["a"] }); await sb.managerDecideCardClaim(12, 0, "a", true, false);
  assert.deepEqual(vals(), [200000, 0, 0]);
  // khoản đã nằm sẵn ở cột người xin (máy khác vừa duyệt) thì chỉ gỡ yêu cầu
  cards({ 1: ["a"] }); await sb.managerDecideCardClaim(12, 1, "a", true, false); assert.equal(day().cardClaims[1].length, 0); assert.deepEqual(vals(), [0, 200000, 0]);
  cards({ 0: ["a"] });
  await kit.stub({ uiConfirm: async () => { day().cardItems[0].staffIdx = 0; return true; } }, () => sb.managerDecideCardClaim(12, 0, "a", true, false));
  assert.equal(day().cardClaims[0].length, 0);
});

test("Duyệt / từ chối khoản mới có trong báo cáo chung; dừng nếu ngày khóa, đổi tháng hoặc yêu cầu đã rút", async () => {
  cards({ 0: ["p"] }); sb.openCardPickModal(12);
  kit.answers.confirm.push(false); await sb.managerDecideCardClaim(12, 0, "p", true, false); assert.equal(vals()[0], 0);
  await sb.managerDecideCardClaim(12, 0, "p", true, false);
  assert.equal(vals()[0], 70000); assert.equal(day().cardPool[0].owner, 0); assert.equal(day().cardClaims[0].length, 0);
  cards({ 0: ["p"] }); kit.answers.confirm.push(false); await sb.managerDecideCardClaim(12, 0, "p", false, false); assert.equal(day().cardClaims[0].length, 1);
  await sb.managerDecideCardClaim(12, 0, "p", false, false); assert.equal(day().cardClaims[0].length, 0); assert.equal(vals()[0], 0);
  const during = async (change) => { cards({ 0: ["p"] }); await kit.stub({ uiConfirm: async () => { change(day()); return true; } }, () => sb.managerDecideCardClaim(12, 0, "p", true, false)); assert.equal(Number(day()?.vals[KEY][0]) || 0, 0); };
  await during((d) => { d.locked = true; }); day().locked = false; assert.ok(kit.said("mở khóa trước khi duyệt"));
  await during((d) => { d.cardClaims[0] = []; });
  await during((d) => { d.cardPool = []; });
  cards({ 0: ["p"] }); sb.openCardPickModal(12);
  await kit.stub({ uiConfirm: async () => { ev("currentMonth = 11"); return true; } }, () => sb.managerDecideCardClaim(12, 0, "p", true, false));
  ev("currentMonth = 12"); assert.equal(vals()[0], 0); assert.ok(!$("cardPickModal").classList.contains("open"));
});

test("Quản lý gán khoản thẻ trong bảng chọn, gán nhanh, gán hết theo tên thu ngân, gỡ về danh sách chung", async () => {
  cards({ 0: ["p"], 2: ["a"] }); sb.openCardPickModal(12);
  await sb.managerAssignCard(12, "a", { value: "1" }); assert.ok(kit.said("đang thuộc Toán"));
  await sb.managerAssignCard(12, "p", { value: "1" }); assert.ok(kit.said("Phương đang xin nhận khoản thẻ")); assert.deepEqual(vals(), [0, 270000, 0]);
  cards({ 0: ["p"] }); kit.answers.confirm.push(false); await sb.managerQuickAssignPoolCard(12, "p", 2); assert.equal(vals()[2], 0);
  await kit.stub({ uiConfirm: async () => { day().locked = true; return true; } }, () => sb.managerQuickAssignPoolCard(12, "p", 2));
  day().locked = false; assert.equal(vals()[2], 0);
  await kit.stub({ uiConfirm: async () => { day().cardPool = []; return true; } }, () => sb.managerQuickAssignPoolCard(12, "p", 2)); assert.equal(vals()[2], 0);
  cards({ 0: ["p"] }); await sb.managerQuickAssignPoolCard(12, "p", 2); assert.deepEqual(vals(), [0, 200000, 70000]);
  cards({ 0: ["p"] }); await sb.managerAssignAllMatchedPoolCards(12); assert.ok(kit.said("Hãy gán thủ công từng dòng"));
  cards(); day().cardPool.push({ id: "q", key: KEY, owner: -1, ownerName: "Phương", amount: 5000 });
  await sb.managerAssignAllMatchedPoolCards(12); assert.deepEqual(vals(), [5000, 200000, 70000]);
  cards({ 0: ["a"] }); day().cardPool = null; await sb.managerUnassignCardItem(12, "a");
  assert.deepEqual(vals(), [0, 0, 0]); assert.equal(day().cardPool[0].id, "a"); assert.equal(day().cardClaims[0].length, 0);
  assert.equal(sb.applyCardAssignmentToDay(ev("ensureMonth()"), day(), 12, "khong-co", 0).ok, false);
  assert.equal(sb.resolvePoolCardSuggestedSlot(ev("ensureMonth()"), 12, null), -1);
});

test("Bảng chọn khoản thẻ: lọc chữ, lọc chờ duyệt; nạp lại file bị chặn khi ngày khóa hoặc đã sang tháng khác", async () => {
  const opened = [];
  await kit.stub({ openUploadModal: (n, t) => opened.push([n, t]) }, async () => {
    cards({ 0: ["a"] }); sb.openCardPickModal(12); sb.setCardPickOnlyPending(true); assert.ok(ev("cardPickCtx.onlyPending"));
    sb.setCardPickOnlyPending(false);
    const s = $("cardPickSearch") || sb.document.querySelector("#cardPickModal input"); if (s) { s.value = "khach 200.000"; sb.renderCardPickModal(); }
    day().locked = true; sb.reuploadCardFromModal(); assert.ok(kit.said("đang khóa chỉnh sửa")); day().locked = false;
    sb.reuploadCardFromModal(); sb.openCardPickModal(12); ev("currentMonth = 11"); sb.reuploadCardFromModal(); ev("currentMonth = 12");
    sb.reuploadCardFromModal();
    day().ckDvReport = { total: 0, items: [] };
    sb.openCkDvDetailModal(12); day().locked = true; sb.reuploadCkDvFromModal(); day().locked = false;
    sb.reuploadCkDvFromModal(); sb.openCkDvDetailModal(12); ev("currentMonth = 11"); sb.reuploadCkDvFromModal(); ev("currentMonth = 12");
    ev("activeCkDvDetailDay = null"); sb.reuploadCkDvFromModal();
    assert.deepEqual(opened, [[12, "card"], [12, "ck_dv"]]);
    day().locked = true; await sb.managerApplyLatestSharedReport(12, "card"); assert.ok(kit.said("mở khóa trước khi áp dụng"));
    day().locked = false; await sb.managerApplyLatestSharedReport(12, "erp"); assert.ok(kit.said("Chưa có báo cáo chung"));
    kit.clearShown(); await sb.managerApplyLatestSharedReport(12, "card"); assert.equal(kit.shown.length, 0, "đã có khoản thẻ thì mở bảng gán");
  });
});

test("Nhân viên xin nhận khoản thẻ: chưa nhập mã, bị khóa sửa, tranh khoản với người khác", async () => {
  const el = { checked: true }; let unlock = 0;
  let slot = 0, block = null;
  await kit.stub({ openStaffErpUnlockModal: () => { unlock++; }, getActiveStaffSelfEditIdx: () => slot, getStaffEditBlockReason: () => block }, async () => {
    kit.login("staff", { slot: 0 });
    cards({ 2: ["a"] });
    block = { code: "unverified" }; await sb.toggleMyCardClaim(12, "a", el); assert.equal(unlock, 1); assert.equal(el.checked, false);
    block = { code: "x", msg: "đã khóa" }; await sb.toggleMyCardClaim(12, "a", el); assert.ok(kit.said("đã khóa"));
    block = null; slot = -1; await sb.toggleMyCardClaim(12, "a", el); assert.equal(unlock, 2); slot = 0;
    kit.answers.confirm.push(false); await sb.toggleMyCardClaim(12, "a", el); assert.equal(day().cardClaims[0].length, 0);
    const during = (fn) => kit.stub({ uiConfirm: async () => { fn(); return true; } }, () => sb.toggleMyCardClaim(12, "a", el));
    await during(() => { block = { code: "y", msg: "vừa bị khóa" }; }); assert.ok(kit.said("vừa bị khóa"));
    block = null; await during(() => { block = { code: "unverified" }; }); assert.equal(unlock, 3);
    block = null; await during(() => { slot = 5; }); slot = 0;
    await during(() => { day().cardItems = []; }); assert.equal(day().cardClaims[0].length, 0);
    cards({ 2: ["a"] }); await sb.toggleMyCardClaim(12, "a", el); assert.equal(day().cardClaims[0][0].id, "a");
    await sb.toggleMyCardClaim(12, "a", el); assert.equal(day().cardClaims[0].length, 0);
  });
});

test("Gộp danh sách thẻ khi đổi cách đánh mã: mã cũ nhập vào mã mới, không nhân đôi khoản hay yêu cầu", () => {
  const d = day();
  d.cardPool = [
    { id: "cu1", key: KEY, owner: -1, ownerName: "", amount: 100, detail: "x" }, { id: "moi1", key: KEY, owner: -1, ownerName: "", amount: 100, detail: "xx" },
    { id: "cu2", key: KEY, owner: 1, ownerName: "", amount: 200 }, { id: "moi2", key: KEY, owner: -1, ownerName: "", amount: 200 },
    { id: "moi3", key: KEY, owner: 3, ownerName: "", amount: 300, detail: "c" }
  ];
  d.cardItems = [null, { key: KEY, staffIdx: 0, amount: 1 }, { id: "cu1", key: KEY, staffIdx: 0, amount: 100 }, { id: "moi1", key: KEY, staffIdx: 1, amount: 100 }];
  d.cardClaims = [[null, { id: "cu2", ts: 5 }, { id: "moi2", ts: 3 }], [], null];
  const n = sb.mergeCardPoolInto(d, [
    { id: "moi1", _legacyId: "cu1", key: KEY, owner: 0, ownerName: "Phương", amount: 100, detail: "Khách 1" },
    { id: "moi2", _legacyId: "cu2", key: KEY, owner: 1, ownerName: "Toán", amount: 200 },
    { id: "moi3", key: KEY, owner: 3, ownerName: "Dũng", amount: 300, detail: "c" },
    { id: "moi4", key: KEY, owner: -1, ownerName: "", amount: 400 }, null
  ]);
  assert.ok(n > 0);
  const pool = plain(d.cardPool);
  assert.deepEqual(pool.map((x) => x.id).sort(), ["moi1", "moi2", "moi3", "moi4"]);
  assert.equal(pool.find((x) => x.id === "moi2").ownerName, "Toán");
  assert.equal(pool.find((x) => x.id === "moi3").ownerName, "Dũng");
  assert.deepEqual(plain(d.cardItems).map((x) => [x.id, x.staffIdx]), [[undefined, 0], ["moi1", 1]].map(([i, s]) => [i, s]));
  assert.deepEqual(plain(d.cardClaims[0]).map((c) => [c.id, c.ts]), [["moi2", 3]]);
  assert.equal(sb.mergeCardPoolInto(null, []), 0);
});

test("Tìm giao dịch cả tháng: gõ có chờ, xóa ô tìm, lọc nguồn, không thấy, xem thêm", async () => {
  const d = day(); d.vals.erp[0] = 12000000; d.nopDay_DV = 3000000; d.note = "ghi chú khách Lan"; d.staffNotes = Array(9).fill(""); d.staffNotes[1] = "thiếu 5k";
  for (let i = 1; i <= 25; i++) for (let s = 0; s < 9; s++) day(i).vals.cuoc[s] = 1000 + i;
  sb.invalidatePerfCaches();
  sb.openMonthSearchModal("");
  assert.match(kit.text("monthSearchSummaryBar"), /Dữ liệu sẵn sàng/);
  kit.setVal("monthSearchInput", "12tr"); sb.onMonthSearchInput(); sb.onMonthSearchInput(); await wait(170);
  assert.match(kit.text("monthSearchResultsBox"), /12\.000\.000/);
  kit.setVal("monthSearchInput", "khongcogi"); sb.renderMonthSearchResults(); assert.match(kit.text("monthSearchResultsBox"), /Không tìm thấy giao dịch/);
  kit.setVal("monthSearchInput", "lan"); sb.setMonthSearchCategory("note"); assert.match(kit.text("monthSearchResultsBox"), /ghi chú khách/);
  sb.clearMonthSearchInput(); assert.equal($("monthSearchInput").value, "");
  sb.setMonthSearchCategory("val"); const more = kit.text("monthSearchResultsBox"); assert.match(more, /Xem thêm/);
  sb.loadMoreMonthSearchResults(); assert.ok(kit.text("monthSearchResultsBox").length > more.length);
  sb.applyMonthSearchQuickPreset("high10m"); assert.match(kit.text("monthSearchSummaryBar"), /≥ 10 triệu/);
  sb.onMonthSearchInput(); sb.closeMonthSearchModal(); assert.equal(ev("monthSearchDebounceTimer"), null);
  assert.equal(sb.parseSearchAmountToken("15.490.000"), 15490000);
  assert.equal(sb.parseSearchAmountToken("đ"), null);
  const tk = sb.compileSearchTokens(["1234", "lan"]);
  assert.equal(sb.doesItemMatchMonthSearch({ _hay: "ft1234 lan", _amtNum: null, _amtStr: "" }, tk), true, "số nằm trong mã bút toán cũng tính");
  assert.equal(sb.doesItemMatchMonthSearch({ _hay: "ft1234 mai", _amtNum: null, _amtStr: "" }, tk), false);
  assert.match(sb.highlightSearchText("Khách Lan mua Lan", "lan an"), /<mark/);
});

test("Mở kết quả tìm: sang đúng ngày và mở đúng ô, bảng thẻ, bảng CK, ghi chú, nhật ký", async () => {
  const opened = []; const rec = (n) => (d) => opened.push([n, d]);
  const cell = sb.document.createElement("input"); cell.dataset.fid = "v-9-cuoc-0"; cell.setAttribute("data-fid", "v-9-cuoc-0"); let seen = 0; cell.scrollIntoView = () => { seen++; };
  await kit.stub({ openCardDetailModal: rec("thẻ"), openCkDvDetailModal: rec("ck"), openBccsCcqModal: rec("ccq"), openDayLogModal: rec("nhật ký") }, async () => {
    const orig = sb.document.querySelector;
    sb.document.querySelector = (q) => (q.includes("data-fid=") ? cell : orig.call(sb.document, q));
    try {
      const rows = [["val", "bm_card"], ["val", "dv"], ["card"], ["ck_dv"], ["nop_day"], ["note"], ["staff_note"], ["bccs_ccq"], ["day_log"]].map(([subType, groupKind]) => ({ day: 9, dateShort: "09/12", subType, groupKind, key: "cuoc", staffIdx: 0, metaField: "nopDay_DV" }));
      kit.set("monthSearchLastResults", rows);
      sb.jumpToMonthSearchResult(99);
      rows.forEach((_, i) => sb.jumpToMonthSearchResult(i));
      await wait(90);
    } finally { sb.document.querySelector = orig; }
  });
  assert.equal(ev("currentTab"), "day-9");
  assert.deepEqual(opened, [["thẻ", 9], ["ck", 9], ["ccq", 9], ["nhật ký", 9]]);
  assert.equal(seen, 5); assert.ok(cell.classList.contains("search-flash-hit"));
});

test("Lịch chọn ngày: mở, lùi tháng 1 sang tháng 12 năm trước, quay lại trang trước bỏ ngày không có", async () => {
  kit.login("region"); let attached = 0;
  await kit.stub({ attachCloudRealtimeListeners: () => { attached++; } }, async () => {
    ev(`currentTab = "day-31"; tabHistory = ["day-31", "summary", ""];`);
    sb.openCalendarNavModal(); assert.ok($("calendarNavModal").classList.contains("open")); assert.equal(String($("calSelMonth").value), "12");
    sb.shiftCalMonth(-1); assert.equal(ev("currentMonth"), 11); assert.equal(ev("currentTab"), "day-30");
    assert.deepEqual(plain(ev("tabHistory")), ["summary", ""]);
    ev("currentMonth = 1"); sb.shiftCalMonth(-1); assert.deepEqual([ev("currentMonth"), ev("currentYear")], [12, 2025]);
    sb.shiftCalMonth(1); assert.deepEqual([ev("currentMonth"), ev("currentYear")], [1, 2026]);
    assert.equal(attached, 3);
    ev(`currentMonth = 2; currentTab = "day-3"; tabHistory = ["summary", "day-30", "day-3", ""]`);
    sb.goBackTab(); assert.equal(ev("currentTab"), "summary"); ev("tabHistory = []"); sb.goBackTab(); assert.equal(ev("currentTab"), "summary");
    sb.switchTab("staff"); sb.switchTab("lạ"); sb.switchTab(5); assert.equal(ev("currentTab"), "staff");
    sb.switchTab("day-99"); assert.equal(ev("currentTab"), "staff");
  });
});

test("Ẩn hiện dòng, nhóm thanh toán, nút nổi trên điện thoại và bảng mục II co giãn theo bề rộng", async () => {
  const z = ev("showZeroPaymentRows"); sb.toggleZeroPaymentRows(); assert.equal(ev("showZeroPaymentRows"), !z); sb.toggleZeroPaymentRows();
  ev("expandPaymentGroups.bm = false; expandPaymentGroups.dv = false"); sb.togglePaymentGroup("bm"); assert.ok(ev("expandPaymentGroups.bm"));
  sb.toggleAllPaymentGroups(); assert.ok(!ev("expandPaymentGroups.bm") && !ev("expandPaymentGroups.dv")); sb.toggleAllPaymentGroups(); assert.ok(ev("expandPaymentGroups.dv"));
  sb.toggleAllPaymentGroups();
  day().dayStaffOverrides = { 7: { name: "Thay ca" } }; assert.equal(sb.hasStaffDayData(12, 7), true); assert.equal(sb.hasStaffDayData(12, 6), false);
  let layouts = 0; const obs = [];
  class RO { constructor(cb) { this.cb = cb; obs.push(this); this.log = []; } observe(e) { this.log.push(e); } unobserve() { this.log.push("bỏ"); } }
  await kit.stub({ ResizeObserver: RO, layoutSec2Grid: () => { layouts++; }, requestAnimationFrame: (f) => f() }, async () => {
    ev("sec2ResizeObs = null; sec2ObservedEl = null");
    sb.watchSec2GridWidth($("app")); sb.watchSec2GridWidth($("app")); sb.watchSec2GridWidth(sb.document.body);
    assert.equal(obs.length, 1); assert.equal(obs[0].log.length, 3);
    obs[0].cb([{ contentRect: { width: 500 } }]); obs[0].cb([{ contentRect: { width: 500 } }]); assert.equal(layouts, 1);
    ev("sec2ResizeObs = null; sec2ObservedEl = null");
  });
  const fab = sb.document.createElement("button"); fab.className = "fab-compact"; fab.classList.add("fab-compact"); fab.closest = () => fab;
  await kit.stub({ matchMedia: () => ({ matches: true }) }, async () => {
    sb.installRenderViewListeners();
    const e = new sb.KeyboardEvent("click", { target: fab }); e.stopImmediatePropagation = () => {}; sb.document.dispatchEvent(e);
  });
  assert.ok(fab.classList.contains("is-open"), "chạm lần đầu chỉ mở nhãn nút, chưa bấm");
});
