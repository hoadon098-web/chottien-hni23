"use strict";
// V23.5: việc dừng đúng lúc khi số liệu đổi trong lúc hộp hỏi đang mở (máy khác khóa ngày, gỡ khoản, sang tháng khác),
// khoản chưa gán không bị tính cho STT 1, đổi người giữa tháng và dò tên đăng nhập khi Gateway bản cũ / lỗi.
// @seams openCardPickModal, processUploadedReport, fetch, getFirebaseAppCheckToken, openStaffSlotModal, pushUndoState, saveDB
const test = require("node:test");
const assert = require("node:assert/strict");
const { makeKit } = require("./helpers/app-kit.js");
const { makeMockFbDb } = require("./helpers/m5-sandbox.js");

const kit = makeKit();
const { sb, ev, $, wait } = kit;
const KEY = ev("CARD_RULES[0].key");
const month = () => ev("ensureMonth()");
const day = (n = 12) => month().days[n];
const plain = (x) => JSON.parse(JSON.stringify(x));
test.after(() => kit.done());
test.beforeEach(() => { kit.reset(); sb.document.body.classList.remove("app-locked", "cloud-gate-locked"); });

/** Chạy một việc của Quản lý, trong lúc hộp hỏi đang mở thì có thay đổi từ nơi khác. */
const during = (answer, change, run) => kit.stub({
  uiConfirm: async () => { change(); return answer; },
  uiPrompt: async () => { change(); return answer; }
}, run);
const otherMonth = () => ev("currentMonth = 11");
const back = () => ev("currentMonth = 12");

// ---- Khoản chưa gán (null) ----
test("slotOf: khoản chưa gán không bao giờ thành STT 1", () => {
  for (const v of [null, undefined, "", false, true, -1, 9, 1.5, "abc", NaN]) assert.equal(sb.slotOf(v), -1, String(v));
  assert.equal(sb.slotOf(0), 0); assert.equal(sb.slotOf("3"), 3); assert.equal(sb.slotOf(8), 8);
});

test("Gửi lên Cloud: khoản CCQ ghi đã áp nhưng thiếu người nhận phải về chờ gán, không cộng cho STT 1", () => {
  const send = (slot) => sb.extractDayForCloud({ bccsCcqItems: [{ id: "c1", label: "Bán hàng", amount: 10, status: "applied", assignedStaffIdx: slot, hintStaffIdx: null }] }).bccsCcqItems[0];
  const none = send(null); assert.equal(none.status, "pending"); assert.equal(none.applied, false); assert.equal(none.assignedStaffIdx, -1); assert.equal(none.hintStaffIdx, -1);
  const first = send(0); assert.equal(first.status, "applied"); assert.equal(first.assignedStaffIdx, 0);
});

test("mustEl báo rõ mã phần tử bị thiếu; evEl nhận cả đích không phải thẻ", () => {
  assert.throws(() => sb.mustEl("khong-co-that"), /#khong-co-that/);
  const el = $("reportPasteArea"); assert.equal(sb.mustEl("reportPasteArea"), el);
  assert.equal(sb.evEl({ target: null }), sb.document.documentElement);
  assert.equal(sb.evEl({ target: el }), el);
  assert.throws(() => sb.dropData({ dataTransfer: null }), /không kèm dữ liệu/);
  assert.equal(sb.dropData({ dataTransfer: el }), el);
});

test("Chọn file: ô chọn file được xóa ngay để nạp lại đúng file đó vẫn chạy (sự kiện từ data-act là bản chụp, không có closest)", async () => {
  day().locked = true; // ngày khóa: chỉ kiểm việc xóa ô, không nạp gì
  for (const fn of ["handleSmartMultiFileInput", "handleReportFile", "importJSON"]) {
    const target = { files: [{ name: "a.txt", size: 1, text: async () => "" }], value: "C:/fakepath/a.txt", checked: false, dataset: {} };
    await sb[fn]({ type: "change", target }); assert.equal(target.value, "", fn);
  }
  day().locked = false;
});

test("Chưa kết nối Cloud thì các hàm lấy kết nối ném lỗi nói rõ thiếu gì", () => {
  kit.set("fbApp", null); kit.set("cloudUser", null);
  for (const [fn, part] of [["needApp", "fbApp"], ["needAuth", "fbAuth"], ["needDb", "fbDb"], ["needUser", "cloudUser"]]) assert.throws(() => sb[fn](), new RegExp(part), fn);
  kit.set("fbAuth", { currentUser: null }); assert.throws(() => sb.needAuthUser(), /currentUser/);
});

// ---- Báo cáo CK DV ----
const CK = [
  { date: "12/12/2026", counterAcc: "111", ref: "FT1", desc: "Khach A", amount: 100000 },
  { date: "12/12/2026", counterAcc: "222", ref: "FT2", desc: "Khach B", amount: 50000 }
];
function ck(claims = {}, extra = {}) {
  const d = day();
  d.locked = false;
  d.vals.ck_dv = Array(9).fill(0);
  d.ckDvReport = { total: 150000, count: 2, items: plain(CK), uploadedAt: 1, ...extra };
  d.ckClaims = Array.from({ length: 9 }, () => []);
  const ids = Array.from(sb.buildCkItemIdMap(d.ckDvReport.items).values());
  for (const [s, i] of Object.entries(claims)) { d.ckClaims[s] = [ids[i]]; d.vals.ck_dv[s] = CK[i].amount; }
  sb.openCkDvDetailModal(12);
  kit.clearShown();
  return ids;
}
const rep = () => day().ckDvReport;

test("Bỏ khoản CK DV khỏi danh sách: dừng nếu ngày vừa khóa, khoản vừa mất, vừa có người nhận hoặc đã sang tháng", async () => {
  const tryIt = async (change, note = "chuyển nhầm") => {
    const ids = ck();
    await during(note, () => change(ids), () => sb.managerExcludeCkItem(12, ids[0]));
    back(); day().locked = false;
  };
  await tryIt(() => { day().locked = true; }); assert.ok(kit.said("mở khóa trước khi loại trừ")); assert.equal(rep().items.length, 2);
  await tryIt((ids) => { day().ckClaims[3] = [ids[0]]; }); assert.ok(kit.said("vừa có nhân viên nhận")); assert.equal(rep().total, 150000);
  await tryIt(() => { rep().items = rep().items.slice(1); }); assert.equal(rep().excludedItems, undefined);
  await tryIt(() => { day().ckDvReport = null; }); assert.equal(rep(), null);
  await tryIt(otherMonth); assert.equal(rep().items.length, 2);
  await tryIt(() => {}, null); assert.equal(rep().items.length, 2, "bấm Hủy thì giữ nguyên");
  await tryIt(() => {}, "   "); assert.ok(kit.said("Vui lòng nhập ghi chú"));
  await tryIt(() => {}); assert.equal(rep().total, 50000); assert.equal(rep().count, 1); assert.equal(rep().excludedTotal, 100000);
  assert.equal(rep().excludedItems[0].reason, "chuyển nhầm");
});

test("Bỏ khoản CK DV khi ngày đã khóa, khoản đang có người nhận hoặc bảng thuộc tháng khác: không hỏi gì", async () => {
  let ids = ck({ 1: 0 });
  await sb.managerExcludeCkItem(12, ids[0]); assert.ok(kit.said("đang có nhân viên nhận"));
  await sb.managerExcludeCkItem(12, "khong-co");
  otherMonth(); await sb.managerExcludeCkItem(12, ids[1]); await sb.managerRemoveCkClaim(12, 1, ids[0]); await sb.managerRestoreExcludedCkItem(12, 0); await sb.managerEditExcludedCkNote(12, 0); back();
  day().locked = true; await sb.managerExcludeCkItem(12, ids[1]); assert.ok(kit.said("mở khóa trước khi loại trừ"));
  assert.ok(!kit.shown.some(([k]) => k === "prompt" || k === "confirm")); assert.equal(rep().items.length, 2);
  day().ckDvReport = null; day().locked = false; await sb.managerExcludeCkItem(12, ids[1]); assert.equal(rep(), null);
});

test("Gỡ khoản CK DV khỏi nhân viên: trừ đúng tiền; dừng nếu khóa, sang tháng hoặc máy khác đã gỡ", async () => {
  let ids = ck({ 1: 0 });
  await during(false, () => {}, () => sb.managerRemoveCkClaim(12, 1, ids[0])); assert.equal(day().vals.ck_dv[1], 100000);
  await during(true, () => { day().locked = true; }, () => sb.managerRemoveCkClaim(12, 1, ids[0])); assert.equal(day().vals.ck_dv[1], 100000);
  await sb.managerRemoveCkClaim(12, 1, ids[0]); assert.ok(kit.said("mở khóa trước khi sửa")); day().locked = false;
  await during(true, otherMonth, () => sb.managerRemoveCkClaim(12, 1, ids[0])); back(); assert.equal(day().vals.ck_dv[1], 100000);
  await during(true, () => { day().ckClaims[1] = []; }, () => sb.managerRemoveCkClaim(12, 1, ids[0])); assert.equal(day().vals.ck_dv[1], 100000, "máy khác đã gỡ thì không trừ lần hai");
  ids = ck({ 1: 0 }); await sb.managerRemoveCkClaim(12, 1, ids[0]);
  assert.equal(day().vals.ck_dv[1], 0); assert.equal(day().ckClaims[1].length, 0);
});

/** Có sẵn 1 khoản đã bỏ (FT1). */
async function excluded() { const ids = ck(); await during("lý do cũ", () => {}, () => sb.managerExcludeCkItem(12, ids[0])); kit.clearShown(); }

test("Đưa khoản đã bỏ quay lại: cộng lại đúng tổng, tìm đúng khoản khi danh sách bị xê dịch, dừng khi đã đổi", async () => {
  await excluded();
  await during(false, () => {}, () => sb.managerRestoreExcludedCkItem(12, 0)); assert.equal(rep().total, 50000);
  await during(true, () => { day().locked = true; }, () => sb.managerRestoreExcludedCkItem(12, 0)); assert.equal(rep().total, 50000);
  await sb.managerRestoreExcludedCkItem(12, 0); day().locked = false; assert.ok(kit.said("mở khóa trước khi khôi phục"));
  await during(true, otherMonth, () => sb.managerRestoreExcludedCkItem(12, 0)); back(); assert.equal(rep().total, 50000);
  await sb.managerRestoreExcludedCkItem(12, 5); assert.equal(rep().total, 50000);
  // máy khác chèn thêm một khoản khác lên đầu danh sách đã bỏ: vẫn phải khôi phục đúng FT1
  await during(true, () => { rep().excludedItems.unshift({ ref: "FT9", date: "", desc: "", amount: 7, manualExcluded: true }); }, () => sb.managerRestoreExcludedCkItem(12, 0));
  assert.equal(rep().total, 150000); assert.equal(rep().excludedItems.length, 1); assert.equal(rep().excludedItems[0].ref, "FT9");
  await excluded();
  await during(true, () => { rep().excludedItems = []; }, () => sb.managerRestoreExcludedCkItem(12, 0)); assert.equal(rep().total, 50000, "máy khác đã đưa lại rồi thì không cộng lần hai");
  await excluded();
  await during(true, () => { rep().excludedItems = null; }, () => sb.managerRestoreExcludedCkItem(12, 0)); assert.equal(rep().total, 50000);
  await sb.managerRestoreExcludedCkItem(12, 0); await sb.managerEditExcludedCkNote(12, 0); assert.equal(rep().total, 50000);
});

test("Sửa ghi chú khoản đã bỏ: không để trống, không ghi nhầm khoản, dừng khi khóa hoặc sang tháng", async () => {
  await excluded();
  const reason = () => rep().excludedItems.find((x) => x.ref === "FT1")?.reason;
  await during("  ", () => {}, () => sb.managerEditExcludedCkNote(12, 0)); assert.ok(kit.said("không được để trống"));
  await during("lý do cũ", () => {}, () => sb.managerEditExcludedCkNote(12, 0)); assert.ok(kit.said("không thay đổi"));
  await during(null, () => {}, () => sb.managerEditExcludedCkNote(12, 0));
  await during("mới", () => { day().locked = true; }, () => sb.managerEditExcludedCkNote(12, 0));
  await sb.managerEditExcludedCkNote(12, 0); day().locked = false; assert.ok(kit.said("mở khóa trước khi sửa ghi chú"));
  await during("mới", otherMonth, () => sb.managerEditExcludedCkNote(12, 0)); back();
  await sb.managerEditExcludedCkNote(12, 7); assert.equal(reason(), "lý do cũ");
  await during("mới", () => { rep().excludedItems.unshift({ ref: "FT9", amount: 7, reason: "khác", manualExcluded: true }); }, () => sb.managerEditExcludedCkNote(12, 0));
  assert.equal(reason(), "mới"); assert.equal(rep().excludedItems[0].reason, "khác");
  await during("x", () => { rep().excludedItems = [rep().excludedItems[0]]; }, () => sb.managerEditExcludedCkNote(12, 1)); assert.equal(rep().excludedItems[0].reason, "khác");
  await during("x", () => { rep().excludedItems = null; }, () => sb.managerEditExcludedCkNote(12, 0)); assert.equal(rep().excludedItems, null);
});

test("Bỏ / đưa lại khoản khi báo cáo đã rút gọn: cộng trừ trên tổng đã lưu, mã khoản của nhân viên khác được đổi theo", () => {
  // 2 dòng giống hệt nhau -> mã khoản có số thứ tự; bỏ dòng đầu thì mã dòng sau đổi, yêu cầu của STT 5 phải đi theo
  const d = { ckDvReport: { pruned: true, count: 40, total: 900000, items: [plain(CK[0]), plain(CK[0])] }, ckClaims: Array.from({ length: 9 }, () => []) };
  const [id0, id1] = Array.from(sb.buildCkItemIdMap(d.ckDvReport.items).values());
  assert.notEqual(id0, id1); d.ckClaims[4] = [id1];
  const r = sb.excludeCkDvItemFromDay(d, id0, "trùng", "");
  assert.ok(r.ok); assert.equal(r.total, 800000); assert.equal(r.count, 39); assert.deepEqual(plain(r.remappedSlots), [4]);
  assert.equal(r.item.excludedBy, "Quản lý");
  assert.equal(d.ckClaims[4][0], sb.buildCkItemIdMap(d.ckDvReport.items).get(d.ckDvReport.items[0]));
  const b = sb.restoreExcludedCkDvItemToDay(d, 0);
  assert.equal(b.total, 900000); assert.equal(b.count, 40);
  for (const [x, i, e] of [[{}, 0, "no_report"], [d, 3, "not_found"], [{ ckDvReport: { excludedItems: [{ amount: 1 }] } }, 0, "not_manual"]]) assert.equal(sb.restoreExcludedCkDvItemToDay(x, i).error, e);
  for (const [x, i, n, e] of [[{}, "a", "n", "no_report"], [d, "a", " ", "empty_note"], [d, "a", "n", "not_found"]]) assert.equal(sb.excludeCkDvItemFromDay(x, i, n, "").error, e);
});

test("Quản lý chuyển khoản CK DV giữa hai nhân viên: tổng không đổi; dừng nếu khóa, sang tháng, khoản mất hoặc máy khác vừa chuyển", async () => {
  const sum = () => day().vals.ck_dv.reduce((a, b) => a + b, 0); let ids;
  const to0 = (answer, change) => during(answer, change, () => sb.managerAssignCk(12, ids[0], { value: "0" }));
  for (const [answer, change] of [[false, () => {}], [true, () => { day().locked = true; }], [true, otherMonth], [true, () => { rep().items = [rep().items[1]]; }]]) {
    ids = ck({ 1: 0 }); await to0(answer, change); back(); day().locked = false;
    assert.equal(day().vals.ck_dv[1], 100000); assert.equal(day().vals.ck_dv[0], 0);
  }
  ids = ck({ 1: 0 }); await to0(true, () => { day().ckClaims[0] = [ids[0]]; day().ckClaims[1] = []; day().vals.ck_dv = [100000, 0, 0, 0, 0, 0, 0, 0, 0]; });
  assert.equal(sum(), 100000, "máy khác đã chuyển rồi thì không cộng lần hai"); assert.ok(kit.said("đã là của"));
  ids = ck({ 1: 0 }); await to0(true, () => {}); assert.equal(day().vals.ck_dv[0], 100000); assert.equal(day().vals.ck_dv[1], 0); assert.equal(sum(), 100000);
  for (const v of ["", "x", "9", "-1"]) await sb.managerAssignCk(12, ids[1], { value: v });
  await sb.managerAssignCk(12, "khong-co", { value: "0" }); day().locked = true; await sb.managerAssignCk(12, ids[1], { value: "0" }); assert.equal(sum(), 100000);
});

test("Nhân viên nhận khoản CK DV: ô tích quay lại khi không ghi được, nhận trùng thì để Quản lý quyết", async () => {
  const el = { checked: true }; let slot = 0, block = null, unlock = 0, ids;
  await kit.stub({ openStaffErpUnlockModal: () => { unlock++; }, getActiveStaffSelfEditIdx: () => slot, getStaffEditBlockReason: () => block }, async () => {
    kit.login("staff", { slot: 0 }); ids = ck({ 1: 0 });
    const tick = async (answer = true, change = () => {}, id = ids[0]) => { el.checked = true; await during(answer, change, () => sb.toggleMyCkClaim(12, id, el)); back(); return el.checked; };
    block = { code: "unverified" }; assert.equal(await tick(), false); assert.equal(unlock, 1);
    block = { code: "x", msg: "đã khóa sổ" }; assert.equal(await tick(), false); assert.ok(kit.said("đã khóa sổ")); block = null;
    slot = -1; assert.equal(await tick(), false); assert.equal(unlock, 2); slot = 0;
    assert.equal(await tick(true, () => {}, "khong-co"), false); assert.equal(await tick(false), false); assert.equal(await tick(true, otherMonth), false);
    assert.equal(await tick(true, () => { block = { code: "unverified" }; }), false); assert.equal(unlock, 3); block = null;
    assert.equal(await tick(true, () => { block = { code: "y", msg: "vừa khóa sổ" }; }), false); assert.ok(kit.said("vừa khóa sổ")); block = null;
    assert.equal(await tick(true, () => { slot = 4; }), false); slot = 0;
    assert.equal(day().vals.ck_dv[0], 0); assert.equal(day().ckClaims[0].length, 0);
    assert.equal(await tick(true, () => { day().ckClaims[0] = [ids[0]]; }), false); assert.equal(day().vals.ck_dv[0], 0); day().ckClaims[0] = [];
    assert.equal(await tick(), true); assert.equal(day().vals.ck_dv[0], 100000); assert.equal(day().ckClaims[1].length, 1, "người nhận trước vẫn giữ yêu cầu, chờ Quản lý");
    await tick(); assert.equal(day().vals.ck_dv[0], 0);
  });
});

test("Nhân viên mở sửa lại sau khi chốt: dừng nếu ngày vừa khóa, sang tháng, hết giờ sửa hoặc phiên đã đổi", async () => {
  let slot = 0, allowed = true;
  const confirmed = () => { const d = day(); d.locked = false; d.staffConfirms = Array(9).fill(null); d.staffConfirms[0] = { ts: 1, time: "18:00", sig: "x" }; };
  const has = () => !!day().staffConfirms[0];
  await kit.stub({ getActiveStaffSelfEditIdx: () => slot, ensureStaffIdentityVerifiedOnView: () => {}, getStaffDayEditRestriction: () => ({ allowed, msg: "hết giờ sửa", code: "after_cutoff" }) }, async () => {
    confirmed(); await sb.unlockMyStaffConfirmToEdit(12); assert.ok(has(), "Quản lý không dùng nút này");
    kit.login("staff", { slot: 0 });
    for (const bad of [0, 32, "x"]) await sb.unlockMyStaffConfirmToEdit(bad);
    for (const [answer, change] of [[false, () => {}], [true, otherMonth], [true, () => { day().locked = true; }], [true, () => { allowed = false; }], [true, () => { slot = 3; }]]) {
      confirmed(); await during(answer, change, () => sb.unlockMyStaffConfirmToEdit(12)); back(); allowed = true; slot = 0; assert.ok(has());
    }
    assert.ok(kit.said("vừa được Quản lý khóa sổ")); assert.ok(kit.said("hết giờ sửa"));
    day().locked = true; await sb.unlockMyStaffConfirmToEdit(12); day().locked = false; allowed = false; await sb.unlockMyStaffConfirmToEdit(12); allowed = true; assert.ok(has());
    await sb.unlockMyStaffConfirmToEdit(12); assert.ok(!has()); assert.ok(day().dayLog.some((l) => l.msg.includes("mở sửa lại")));
  });
});

// ---- Gán khoản thẻ ----
function cards(claims = {}) {
  const d = day(); d.locked = false;
  d.vals[KEY] = Array(9).fill(0); d.vals[KEY][1] = 200000;
  d.cardItems = [{ id: "a", key: KEY, staffIdx: 1, amount: 200000, detail: "Khách A" }];
  d.cardPool = [{ id: "p", key: KEY, owner: 2, ownerName: "Trang", amount: 70000, detail: "Khách P" }];
  d.cardClaims = Array.from({ length: 9 }, () => []);
  for (const [s, ids] of Object.entries(claims)) d.cardClaims[s] = ids.map((id) => ({ id, ts: 1, from: 1 }));
  sb.openCardPickModal(12);
}
const vals = () => plain(day().vals[KEY]).slice(0, 3);
const START = [0, 200000, 0];

test("Gán / gỡ khoản thẻ: mọi trường hợp số liệu đổi lúc đang hỏi đều không làm lệch tiền", async () => {
  const runs = {
    assign: () => sb.managerAssignCard(12, "a", { value: "0" }),
    quick: () => sb.managerQuickAssignPoolCard(12, "p", 1),
    all: () => sb.managerAssignAllMatchedPoolCards(12),
    unassign: () => sb.managerUnassignCardItem(12, "a")
  };
  const gone = { assign: () => { day().cardItems = []; }, quick: () => { day().cardPool = []; }, all: () => { day().cardPool = []; }, unassign: () => { day().cardItems = []; } };
  for (const [name, run] of Object.entries(runs)) {
    const claims = name === "quick" ? { 0: ["p"] } : {};
    for (const [what, answer, change] of [["hủy", false, () => {}], ["khóa ngày", true, () => { day().locked = true; }], ["sang tháng", true, otherMonth], ["khoản đã mất", true, gone[name]]]) {
      cards(claims); await during(answer, change, run); back(); day().locked = false;
      assert.deepEqual(vals(), START, `${name} / ${what}`);
    }
    cards(claims); day().locked = true; await run(); day().locked = false; assert.deepEqual(vals(), START, `${name} / ngày đã khóa từ trước`);
    cards(claims); otherMonth(); await run(); back(); assert.deepEqual(vals(), START, `${name} / bảng của tháng khác`);
    assert.ok(!$("cardPickModal").classList.contains("open"), `${name}: bảng tháng cũ phải tự đóng`);
  }
  cards(); await runs.assign(); assert.deepEqual(vals(), [200000, 0, 0]);
  cards(); await runs.all(); assert.deepEqual(vals(), [0, 200000, 70000]);
  cards(); await runs.unassign(); assert.deepEqual(vals(), [0, 0, 0]);
});

test("Gán khoản thẻ: bỏ qua ô trống, STT sai, khoản không có", async () => {
  cards();
  for (const v of ["", "9", "-1", "1.5", "x"]) await sb.managerAssignCard(12, "a", { value: v });
  await sb.managerAssignCard(12, "a", null); await sb.managerAssignCard(12, "khong-co", { value: "0" });
  for (const s of [-1, 9, 1.5]) await sb.managerQuickAssignPoolCard(12, "p", s);
  await sb.managerQuickAssignPoolCard(12, "a", 0); await sb.managerUnassignCardItem(12, "khong-co");
  assert.deepEqual(vals(), START); assert.ok(!kit.shown.some(([k]) => k === "confirm"));
  kit.login("staff", { slot: 0 });
  await sb.managerAssignCard(12, "a", { value: "0" }); await sb.managerQuickAssignPoolCard(12, "p", 1); await sb.managerAssignAllMatchedPoolCards(12); await sb.managerUnassignCardItem(12, "a");
  assert.deepEqual(vals(), START, "tài khoản nhân viên không gán được");
});

test("Gỡ khoản thẻ đã có sẵn trong danh sách chung: bỏ tên người giữ, không nhân đôi khoản", async () => {
  cards({ 1: ["a"], 3: ["a"] });
  day().cardPool.push({ id: "a", key: KEY, owner: 1, ownerName: "Toán", amount: 200000, detail: "Khách A" });
  await sb.managerUnassignCardItem(12, "a");
  const hit = day().cardPool.filter((p) => p.id === "a");
  assert.equal(hit.length, 1); assert.equal(hit[0].owner, -1); assert.equal(hit[0].ownerName, "");
  assert.equal(day().cardClaims.flat().length, 0);
});

test("Áp dụng báo cáo chung mới nhất: đưa nguyên văn vào ô xử lý và dọn sạch kể cả khi xử lý lỗi", async () => {
  day().locked = false; day().sharedReports = { erp: { text: "DÒNG 1", fileName: "erp.txt" } };
  let seen = "";
  await assert.rejects(kit.stub({ processUploadedReport: async () => { seen = $("reportPasteArea").value; throw new Error("hỏng file"); } }, () => sb.managerApplyLatestSharedReport(12, "erp")), /hỏng file/);
  assert.equal(seen, "DÒNG 1"); assert.equal($("reportPasteArea").value, "");
});

// ---- Đổi người giữa tháng ----
function staffDays() {
  const m = month();
  for (const n of [3, 5, 12]) { sb.ensureMonth(); const d = m.days[n]; d.vals.dt_tien = Array(9).fill(0); d.vals.ck_dv = Array(9).fill(0); d.vals.ck_dv[0] = 1000 * n; }
  return m;
}
const nameOn = (n) => sb.getEffectiveStaffForDay(month(), n, 0).name;

test("Đổi người từ ngày 5: ngày 3 giữ tên cũ, từ ngày 5 là người mới, không mang mã ERP của người cũ; hoàn tác về như cũ", async () => {
  const m = staffDays(); const old = plain(m.staff[0]);
  sb.openStaffSlotModal(0);
  kit.setVal("ssmName", "Hạnh Mới"); kit.setVal("ssmErp", ""); kit.setVal("ssmFrom", "5");
  await sb.submitStaffSlotSwap(0);
  assert.equal(nameOn(3), old.name); assert.equal(nameOn(5), "Hạnh Mới"); assert.equal(nameOn(12), "Hạnh Mới");
  assert.equal(month().staff[0].erpCode, ""); assert.equal(month().staff[0].erpHashes, undefined);
  const hist = plain(sb.computeStaffSlotHistory(month(), 0));
  assert.deepEqual(hist.map((r) => [r.name, r.from, r.to]), [[old.name, 3, 3], ["Hạnh Mới", 5, 12]]);
  await during(false, () => {}, () => sb.undoLatestStaffSwap(0)); assert.equal(nameOn(5), "Hạnh Mới");
  await during(true, otherMonth, () => sb.undoLatestStaffSwap(0)); back(); assert.equal(nameOn(5), "Hạnh Mới");
  await sb.undoLatestStaffSwap(0);
  assert.equal(nameOn(3), old.name); assert.equal(nameOn(12), old.name); assert.equal(month().staff[0].erpCode, old.erpCode || "");
  assert.equal(day(3).dayStaffOverrides["0"], undefined);
  await sb.undoLatestStaffSwap(0); assert.ok(kit.said("không có lần đổi người nào"));
});

test("Đổi người: chặn thiếu tên, ngày sai, trùng người, trùng mã ERP kể cả khi mã vừa bị người khác lấy lúc đang hỏi", async () => {
  staffDays(); const old = month().staff[0].name; const other = month().staff[1].name;
  const put = (name, from = "5", erp = "") => { sb.openStaffSlotModal(0); kit.setVal("ssmName", name); kit.setVal("ssmErp", erp); kit.setVal("ssmFrom", from); };
  put(""); await sb.submitStaffSlotSwap(0); assert.ok(kit.said("Nhập tên người mới"));
  for (const bad of ["0", "32", "abc"]) { kit.clearShown(); put("Mới", bad); await sb.submitStaffSlotSwap(0); assert.ok(kit.said("Ngày bắt đầu không hợp lệ"), bad); }
  put(old); await sb.submitStaffSlotSwap(0); assert.ok(kit.said("rồi. Nếu chỉ sửa mã ERP"));
  put(other); await during(false, () => {}, () => sb.submitStaffSlotSwap(0));
  put(other); await during(true, otherMonth, () => sb.submitStaffSlotSwap(0)); back();
  month().staff[1].erpCode = "990011";
  kit.clearShown(); put("Mới", "5", "990011"); await sb.submitStaffSlotSwap(0); assert.ok(kit.said("đã được gán cho"));
  kit.clearShown(); put("Mới", "5", "990022"); await during(true, () => { month().staff[1].erpCode = "990022"; }, () => sb.submitStaffSlotSwap(0)); assert.ok(kit.said("đã được gán cho"));
  put("Mới"); await during(true, otherMonth, () => sb.submitStaffSlotSwap(0)); back();
  assert.equal(month().staff[0].name, old);
});

test("Cho nghỉ từ ngày: STT để trống, ngày trước giữ tên; STT trống thì báo, đang hỏi mà đổi thì dừng", async () => {
  staffDays(); const old = month().staff[0].name;
  const put = (v) => { sb.openStaffSlotModal(0); kit.setVal("ssmLeaveFrom", v); };
  put("40"); await sb.submitStaffSlotLeave(0); assert.ok(kit.said("Ngày không hợp lệ"));
  put("5"); await during(false, () => {}, () => sb.submitStaffSlotLeave(0));
  put("5"); await during(true, otherMonth, () => sb.submitStaffSlotLeave(0)); back(); assert.equal(month().staff[0].name, old);
  put("5"); await sb.submitStaffSlotLeave(0);
  assert.equal(nameOn(3), old); assert.equal(nameOn(12), month().staff[0].name); assert.notEqual(nameOn(12), old);
  month().staff[0].name = "NV1"; put("5"); await sb.submitStaffSlotLeave(0); assert.ok(kit.said("đang để trống rồi"));
});

test("Sửa tên ở bảng Nhân sự khi đã có số liệu: hỏi là người mới hay chỉ sửa chính tả", async () => {
  staffDays(); const old = month().staff[0].name;
  kit.answers.confirm.push(true); kit.answers.prompt.push(null); await sb.updStaffCfg(0, "name", "Người Khác"); assert.equal(month().staff[0].name, old);
  kit.answers.confirm.push(true); kit.answers.prompt.push("99"); await sb.updStaffCfg(0, "name", "Người Khác"); assert.ok(kit.said("Chưa đổi gì")); assert.equal(month().staff[0].name, old);
  await during("5", otherMonth, () => sb.updStaffCfg(0, "name", "Người Khác")); back(); assert.equal(month().staff[0].name, old);
  kit.answers.confirm.push(true); kit.answers.prompt.push("5"); await sb.updStaffCfg(0, "name", "Người Khác");
  assert.equal(nameOn(3), old); assert.equal(nameOn(12), "Người Khác");
  kit.answers.confirm.push(false); await sb.updStaffCfg(0, "name", "Viết Lại"); assert.equal(nameOn(12), "Viết Lại"); assert.equal(nameOn(3), old);
  kit.login("staff", { slot: 0 }); await sb.updStaffCfg(0, "name", "Nhân viên tự đổi"); assert.equal(month().staff[0].name, "Viết Lại");
});

test("Hàm đổi người bỏ qua đầu vào sai và giữ nguyên người tạm đã đặt riêng cho ngày", () => {
  const m = staffDays();
  for (const [mm, i, f] of [[null, 0, 5], [{}, 0, 5], [m, 9, 5], [m, -1, 5], [m, 0, 0], [m, 0, 33], [m, "x", 5]]) assert.equal(sb.applyStaffReplacementFromDay(mm, i, f).length, 0);
  m.days[3].dayStaffOverrides = { 0: { name: "Người Tạm" } };
  assert.deepEqual(plain(sb.applyStaffReplacementFromDay(m, 0, 12)), [5]); assert.equal(m.days[3].dayStaffOverrides["0"].name, "Người Tạm");
  m.staff[2].name = ""; assert.equal(sb.applyStaffReplacementFromDay(m, 2, 12).length, 0);
  assert.equal(sb.findLatestStaffSwap(null, 0), null); assert.equal(sb.computeStaffSlotHistory(m, 12).length, 0);
  assert.equal(sb.findStaffErpConflict(m, 0, " , ; "), "");
});

// ---- Dò tên đăng nhập ----
const reply = (status, body) => ({ status, ok: status >= 200 && status < 300, json: async () => body });
const LOCAL = "phuong-abc123@hni23.local";
const useGw = () => sb.saveCloudCfgToStorage({ apiKey: "AIzaSyValid123", databaseURL: "https://hni23-rtdb.asia-southeast1.firebasedatabase.app", storeId: "HNI23", gatewayUrl: "https://gw.example.workers.dev" });

test("Dò tên đăng nhập: Gateway mới trả trong 1 lượt; bản cũ thì hỏi tiếp các khóa còn lại và nhận ra khóa kiểu cũ", async () => {
  useGw(); let calls = [];
  const gw = (fn) => ({ fetch: async (_u, o) => { const b = JSON.parse(o.body); calls.push(b); return fn(b, calls.length); }, getFirebaseAppCheckToken: async () => "" });
  const go = (fn) => { calls = []; return kit.stub(gw(fn), () => sb.resolveLoginEmail("phuong", "mk-thu-nghiem")); };
  let r = await go((b) => reply(200, { ok: true, aliasKey: b.aliasKey, email: LOCAL }));
  assert.equal(r.email, LOCAL); assert.equal(r.legacyKeys.length, 0); assert.equal(calls.length, 1);
  r = await go(() => reply(200, { ok: false, all: true })); assert.equal(calls.length, 1); assert.match(r.email, /@hni23\.vn$/); assert.ok(!r.aliasUnchecked);
  r = await go((b) => reply(200, b.aliasKey.startsWith("h_") ? { ok: true, email: LOCAL } : { ok: false }));
  assert.equal(calls.length, 3); assert.equal(r.email, LOCAL); assert.match(r.legacyKeys[0], /^h_/); assert.equal(r.username, "phuong");
  r = await go(() => reply(200, { ok: true, email: "ke-xau@example.com" })); assert.match(r.email, /@hni23\.vn$/, "email lạ từ máy chủ không được dùng");
});

test("Dò tên đăng nhập: Gateway lỗi thì vẫn cho vào bằng email mặc định và báo rõ, bị chặn thì dừng hẳn", async () => {
  useGw();
  const go = (fetch, more = {}) => kit.stub({ fetch, getFirebaseAppCheckToken: async () => "", ...more }, () => sb.resolveLoginEmail("phuong", "mk-thu-nghiem"));
  let r = await go(async () => reply(500, {})); assert.ok(r.aliasUnchecked);
  r = await go(async () => { throw new Error("mất mạng"); }); assert.ok(r.aliasUnchecked);
  r = await go(async () => reply(429, { error: "RATE_LIMITED", message: "Thử quá nhiều" })); assert.ok(r.aliasUnchecked, "V27.3: người lạ dò tên không khóa được chủ tài khoản");
  await assert.rejects(go(async () => reply(403, { error: "STORE_NOT_ALLOWED", message: "Không được phép" })), (e) => e.status === 403 && e.code === "STORE_NOT_ALLOWED" && /Không được phép/.test(e.message));
  await assert.rejects(go(async () => reply(403, {})), /HTTP 403/);
  // mã App Check hết hạn: xin mã mới rồi thử lại đúng 1 lần
  sb.saveCloudCfgToStorage({ ...plain(sb.getSavedCloudConfig()), appCheckSiteKey: "khoa-cong-khai" });
  const forced = []; let n = 0;
  r = await go(async () => (++n === 1 ? reply(401, { error: "INVALID_APP_CHECK" }) : reply(200, { ok: true, email: LOCAL })),
    { getFirebaseAppCheckToken: async (f) => { forced.push(f); return "tok"; } });
  assert.equal(r.email, LOCAL); assert.deepEqual(forced, [false, true]);
  assert.deepEqual(plain(await sb.resolveLoginEmail("a@b.vn", "x")), { email: "a@b.vn", legacyKeys: [] });
});

test("Khóa tra cứu tên đăng nhập: chỉ ghi cho tài khoản mã tạm của chính mình, xóa khóa cũ", async () => {
  kit.set("cloudUser", null); assert.equal(await sb.writeOwnLoginAlias("phuong", "mk", []), false);
  kit.login("staff"); assert.equal(await sb.writeOwnLoginAlias("phuong", "mk", []), false, "tài khoản thường không cần khóa");
  const mock = makeMockFbDb({ stores: { HNI23: { loginAlias: { h_cu: { email: LOCAL, at: 1 } } } } });
  kit.login("staff", { email: LOCAL, db: mock });
  await kit.stub({ firebase: { database: { ServerValue: { TIMESTAMP: 5 } } } }, async () => {
    assert.equal(await sb.writeOwnLoginAlias("phuong", "mk", ["h_cu", "", null]), true);
  });
  const all = (await mock.ref("stores/HNI23/loginAlias").once("value")).val();
  const key = sb.loginAliasPwKey("phuong", "mk", "HNI23");
  assert.deepEqual(Object.keys(all).filter((k) => all[k]), [key]); assert.equal(all[key].email, LOCAL);
  assert.equal(sb.loginAliasPwKey("", "mk"), ""); assert.equal(sb.loginAliasPwKey("phuong", ""), ""); assert.equal(sb.loginAliasHashKey(""), "");
});

test("Đặt mật khẩu mới sau mã tạm: kiểm độ dài, nhập lại; lưu lỗi thì giữ hộp và báo lý do", async () => {
  const mock = makeMockFbDb({ stores: { HNI23: { mustChangePw: { "u-staff": true } } } });
  const { user } = kit.login("staff", { db: mock }); const saved = [];
  user.updatePassword = async (p) => { if (p.includes("loi")) throw new Error("cần đăng nhập lại"); saved.push(p); };
  await sb.checkMustChangePassword("HNI23");
  const err = () => $("fcpErr").textContent;
  kit.setVal("fcpNew", "ab"); await sb.submitForceChangePw(); assert.match(err(), /tối thiểu/);
  kit.setVal("fcpNew", "mat-khau-moi-1"); kit.setVal("fcpNew2", "khac"); await sb.submitForceChangePw(); assert.match(err(), /không khớp/);
  kit.setVal("fcpNew", "mat-khau-loi-1"); kit.setVal("fcpNew2", "mat-khau-loi-1"); await sb.submitForceChangePw(); assert.match(err(), /cần đăng nhập lại/);
  assert.ok((await mock.ref("stores/HNI23/mustChangePw/u-staff").once("value")).val());
  kit.setVal("fcpNew", "mat-khau-moi-1"); kit.setVal("fcpNew2", "mat-khau-moi-1"); await sb.submitForceChangePw();
  assert.deepEqual(saved, ["mat-khau-moi-1"]); assert.ok(!(await mock.ref("stores/HNI23/mustChangePw/u-staff").once("value")).val());
  await wait(0);
});
