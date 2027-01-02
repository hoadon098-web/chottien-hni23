"use strict";
// V30.5: rà toàn bộ tính năng. Sang ngày/tháng mới, đổi ca hôm nộp 2 lần, hai máy cùng sửa giấy nộp, ngày quá lớn, lịch sử sửa khi mạng chậm.
// @seams jumpStaffToNewDay, scheduleMonthStaffReview, openMonthStaffReviewModal, needMonthStaffReview, getCloudNowMs, isUserCurrentlyTyping, mergeDayThreeWay, applyStaffSlotOverlayToDay, extractStaffSlotSlice, setHandoverStaffShift, setAllHandoverStaffShift, onStaffSlipShiftChange, collectCloudDirtyWork, pendingCloudCount, openConflictCenter, performAppUndo, pushUndoState
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const { makeKit } = require("./helpers/app-kit.js");

const kit = makeKit();
const { sb, ev } = kit;
const plain = (x) => JSON.parse(JSON.stringify(x));
const vn = (s) => Date.parse(s + "+07:00");
const BM = [1, 0, 0, 0, 0, 0, 0, 0, 0], DV = [0, 2, 1, 0, 0, 0, 0, 0, 0];
test.after(() => { sb.stopAccountWatchers(); sb.stopActiveDevicesWatcher(); kit.done(); });
test.beforeEach(() => { kit.reset(); sb.document.body.classList.remove("app-locked", "cloud-gate-locked"); });

// ---------- Sang ngày / tháng mới ----------
/** Mở trang lúc `from`, để tab `tab`, rồi kiểm tra lại lúc `to`; idleMin: số phút không chạm màn hình. */
async function overnight(role, { from, to, tab = "day-31", idleMin = 60, typing = false }) {
  kit.reset({ year: 2026, month: 12, day: 31 });
  if (role) kit.login(role, { slot: 0 });
  ev(`currentTab = ${JSON.stringify(tab)}`);
  let now = vn(from);
  return kit.stub({ getCloudNowMs: () => now, isUserCurrentlyTyping: () => typing }, async () => {
    sb.jumpStaffToNewDay(); sb.jumpStaffToNewDay();
    ev(`staffSelfEditCtx.lastTouch = Date.now() - ${idleMin * 60000}`);
    now = vn(to);
    const jumped = sb.jumpStaffToNewDay();
    return { jumped, at: `${ev("currentYear")}-${ev("currentMonth")} ${ev("currentTab")}` };
  });
}
const NIGHT = { from: "2026-12-31T22:00:00", to: "2027-01-01T08:00:00" };

test("Máy Quản lý / Admin để mở qua đêm: sang tháng mới tự về hôm nay", async () => {
  for (const role of ["manager", "region", null]) {
    assert.deepEqual(await overnight(role, NIGHT), { jumped: true, at: "2027-1 day-1" }, String(role));
  }
});

test("Quản lý để mở màn hình Tổng hợp tháng qua đêm: sang tháng mới cũng về hôm nay", async () => {
  assert.equal((await overnight("manager", { ...NIGHT, tab: "summary" })).at, "2027-1 day-1");
  assert.equal((await overnight("manager", { from: "2026-12-30T22:00:00", to: "2026-12-31T08:00:00", tab: "summary" })).jumped, false, "cùng tháng thì để yên");
});

test("Quản lý còn đang làm sổ ngày cũ sau 0 giờ thì không bị kéo đi; nghỉ tay mới chuyển", async () => {
  const late = { from: "2026-12-31T23:50:00", to: "2027-01-01T00:10:00" };
  assert.equal((await overnight("manager", { ...late, idleMin: 1 })).jumped, false);
  assert.equal((await overnight("manager", { ...late, typing: true })).jumped, false);
  assert.equal((await overnight("manager", { ...late, tab: "day-20" })).jumped, false, "đang tự mở ngày khác để xem");
  assert.equal((await overnight("manager", { ...late, idleMin: 5 })).jumped, true);
  assert.equal((await overnight("staff", { ...late, idleMin: 0 })).jumped, true, "Nhân viên vẫn chuyển ngay như trước");
});

test("Để quên hộp thoại qua đêm: sáng đóng lại là chuyển ngay, không phải chờ thêm 3 phút", async () => {
  kit.reset({ year: 2026, month: 12, day: 31 }); kit.login("manager"); ev(`currentTab = "day-31"`);
  let now = vn(NIGHT.from), typing = true;
  await kit.stub({ getCloudNowMs: () => now, isUserCurrentlyTyping: () => typing }, async () => {
    sb.jumpStaffToNewDay(); sb.jumpStaffToNewDay();
    now = vn(NIGHT.to); ev("staffSelfEditCtx.lastTouch = Date.now() - 3600000");
    assert.equal(sb.jumpStaffToNewDay(), false);
    typing = false; ev("staffSelfEditCtx.lastTouch = Date.now()");
    assert.equal(sb.jumpStaffToNewDay(), true);
  });
});

test("Sau 0 giờ Quản lý dừng tay 4 phút đếm tiền (hộp thoại đang mở) rồi làm tiếp: không bị kéo đi", async () => {
  kit.reset({ year: 2026, month: 12, day: 31 }); kit.login("manager"); ev(`currentTab = "day-31"`);
  let now = vn("2026-12-31T23:50:00"), typing = true;
  await kit.stub({ getCloudNowMs: () => now, isUserCurrentlyTyping: () => typing }, async () => {
    sb.jumpStaffToNewDay(); sb.jumpStaffToNewDay();
    now = vn("2027-01-01T00:09:00"); ev("staffSelfEditCtx.lastTouch = Date.now() - 240000"); sb.jumpStaffToNewDay();
    typing = false; ev("staffSelfEditCtx.lastTouch = Date.now()");
    assert.equal(sb.jumpStaffToNewDay(), false); assert.equal(ev("currentTab"), "day-31");
  });
});

test("Hỏi nhân sự đầu tháng: màn hình vẽ lại liên tục vẫn hiện đúng hạn", async () => {
  let opened = 0;
  await kit.stub({ needMonthStaffReview: () => true, openMonthStaffReviewModal: () => { opened++; } }, async () => {
    for (let i = 0; i < 10 && !opened; i++) { sb.scheduleMonthStaffReview(); await kit.wait(120); } // chưa đăng nhập Cloud: hẹn 600 ms
    assert.equal(opened, 1);
  });
});

// ---------- Đổi ca hôm nộp 2 lần ----------
function splitDay(extra = {}) {
  const m = sb.ensureMonth(), d = (m.days[12] = sb.createEmptyDay());
  d.vals.erp[0] = 500000; d.vals.erp[1] = 500000; d.vals.dv098[0] = 500000;
  d.staffDenoms[0] = [1, 2, 1, 0, 0, 0, 0, 0, 0]; d.staffDenoms[1] = [1, 0, 0, 0, 0, 0, 0, 0, 0];
  Object.assign(d, { nopDay_ERP: 500000, splitBM: [...BM], splitDV: [...DV] }, extra);
  sb.invalidatePerfCaches();
  return d;
}
const CHANGERS = {
  "ô ca trên phiếu nhân viên": () => { ev("activeStaffSlipCtx = { dayNum: 12, staffIdx: 0 }"); kit.setVal("ssShiftSel", "ca1"); sb.onStaffSlipShiftChange(); ev("activeStaffSlipCtx = null"); },
  "biên bản bàn giao, một người": () => { ev("activeHandoverDay = 12"); sb.setHandoverStaffShift(0, "ca1"); },
  "biên bản bàn giao, tất cả": () => { ev("activeHandoverDay = 12"); sb.setAllHandoverStaffShift("ca1"); }
};
for (const [name, change] of Object.entries(CHANGERS)) {
  test(`Đổi ca (${name}) hôm đã nộp trước một phần: bỏ bản chia giấy nộp cũ`, () => {
    kit.login("manager");
    const d = splitDay();
    change();
    assert.equal(d.staffShifts[0], "ca1");
    assert.equal(d.splitBM, null); assert.equal(d.splitDV, null);
  });
  test(`Đổi ca (${name}): không nộp trước, hoặc đã nhập tay số tờ đã nộp, thì giữ bản Quản lý đã chia`, () => {
    kit.login("manager");
    for (const extra of [{ nopDay_ERP: 0 }, { nopDay_Den: [1, 0, 0, 0, 0, 0, 0, 0, 0] }]) {
      const d = splitDay(extra);
      change();
      assert.deepEqual(plain(d.splitBM), BM); assert.deepEqual(plain(d.splitDV), DV);
    }
  });
}

test("Bấm lại đúng ca đang chọn ở biên bản bàn giao: không mất bản chia Quản lý đã làm", () => {
  kit.login("manager");
  const d = splitDay(); ev("activeHandoverDay = 12");
  sb.setHandoverStaffShift(0, "ca2"); sb.setAllHandoverStaffShift("ca2");
  assert.deepEqual(plain(d.splitBM), BM);
});

test("Hoàn tác lần chia tờ sau khi đã đổi ca: không trả lại bản chia cũ", () => {
  const d = splitDay(); ev(`currentTab = "day-12"; undoHistoryStack.length = 0`);
  const undoSplit = (between) => {
    sb.pushUndoState("Chia mệnh giá", "sp-12-bm-0", 12); d.splitBM = [0, 2, 0, 0, 0, 0, 0, 0, 0]; between();
    sb.performAppUndo();
    return plain(sb.ensureMonth().days[12].splitBM);
  };
  assert.deepEqual(undoSplit(() => {}), BM, "không đổi gì thì hoàn tác như cũ");
  assert.equal(undoSplit(CHANGERS["biên bản bàn giao, một người"]), null);
});

test("Đổi ca hôm nộp 2 lần: bản chia của ngày nghỉ liền sau đang gộp tiền cũng bỏ", () => {
  kit.login("manager");
  splitDay(); // 12/12/2026 là Thứ 7, 13/12 là Chủ nhật
  const sun = (sb.ensureMonth().days[13] = sb.createEmptyDay());
  Object.assign(sun, { debtMerge: "on", splitBM: [...BM], splitDV: [...DV] });
  CHANGERS["biên bản bàn giao, một người"]();
  assert.equal(sun.splitBM, null);
});

/** 31/12/2026 (T5) chưa nộp, 01/01/2027 là lễ: giấy nộp mùng 1 gộp cả tiền ngày 31/12, Quản lý đã tự chia tờ. */
function newYear() {
  const dec = kit.reset({ year: 2026, month: 12, day: 31 }); dec.holidays = [31];
  const d31 = (dec.days[31] = sb.createEmptyDay()); d31.vals.erp[0] = 500000; d31.staffDenoms[0] = [1, 0, 0, 0, 0, 0, 0, 0, 0];
  ev(`currentYear = 2027; currentMonth = 1; currentTab = "day-1"`);
  const jan = sb.ensureMonth(); Object.assign(jan, { holidays: [1], prevERP: 500000, prevDV: 0 });
  for (const n of [1, 2]) jan.days[n] = sb.createEmptyDay();
  Object.assign(jan.days[1], { debtMerge: "on", splitBM: [1, 0, 0, 0, 0, 0, 0, 0, 0], splitDV: Array(9).fill(0) });
  sb.invalidatePerfCaches();
  return { dec, jan };
}
test("Sửa số tờ ngày 31/12 sau khi đã chia giấy nộp gộp của mùng 1: bản chia của tháng sau cũng bỏ", () => {
  const { jan } = newYear();
  assert.deepEqual(plain(sb.calcDay(1).splitPool), [1, 0, 0, 0, 0, 0, 0, 0, 0], "giấy nộp mùng 1 đang gộp tiền 31/12");
  ev(`currentYear = 2026; currentMonth = 12; currentTab = "day-31"`);
  sb.updStaffDenom(31, 0, 0, "0");
  assert.equal(jan.days[1].splitBM, null);
  assert.equal(ev(`cloudPendingDirtyKeys.has("2027-01/day/1")`), true);
});
test("Đổi ngày lễ làm đổi số tờ của giấy nộp gộp (số tiền không đổi vì công nợ nhập tay): bản chia cũ cũng bỏ", () => {
  const { jan } = newYear();
  jan.days[1].staffDenoms[0] = [0, 1, 0, 0, 0, 0, 0, 0, 0];
  Object.assign(jan.days[1], { debtMerge: "", splitBM: null, splitDV: null, debtOverride: { n1_erp: 0, n1_dv: 0, n2_erp: 0, n2_dv: 0 } });
  Object.assign(jan.days[2], { satSubmit: "Không", debtMerge: "on", debtOverride: { n1_erp: 500000, n1_dv: 0, n2_erp: 0, n2_dv: 0 }, splitBM: [1, 1, 0, 0, 0, 0, 0, 0, 0], splitDV: Array(9).fill(0) });
  sb.invalidatePerfCaches();
  sb.updHolidays("");
  assert.equal(jan.days[2].splitBM, null);
});

test("Nhân viên đổi ca ở máy khác hôm nộp 2 lần: máy Quản lý bỏ bản chia cũ", () => {
  const d = splitDay();
  const slice = sb.extractStaffSlotSlice(sb.extractDayForCloud(d), 0);
  const ov = (shift) => sb.applyStaffSlotOverlayToDay(sb.extractDayForCloud(d), 0, { payload: JSON.stringify({ ...slice, staffShift: shift }), updatedAt: 5 }).day;
  assert.equal(ov("ca1").staffShifts[0], "ca1"); assert.equal(ov("ca1").splitBM, null);
  assert.deepEqual(plain(ov("ca2").splitBM), BM, "ca không đổi thì giữ");
});

test("Hoàn tác: ca đã đổi sau lần sửa thì không trả lại bản chia cũ", () => {
  kit.login("manager");
  const d = splitDay(); ev(`currentTab = "day-12"; undoHistoryStack.length = 0`);
  sb.pushUndoState("Nhập tờ", "sd-12-1-0", 12); d.staffDenoms[1][0] = 2; d.splitBM = d.splitDV = null;
  d.staffShifts[0] = "ca1";
  sb.performAppUndo();
  const now = sb.ensureMonth().days[12];
  assert.equal(now.staffDenoms[1][0], 1); assert.equal(now.splitBM, null);
});

// ---------- Hai máy cùng sửa ----------
const merge = (lf, rf, bf) => {
  const b = splitDay({ nopDay_ERP: 0, splitBM: null, splitDV: null }); if (bf) bf(b);
  const l = plain(b), r = plain(b); lf(l); rf(r);
  return sb.mergeDayThreeWay(plain(b), l, r, false, -1).merged;
};
const split = (d) => { d.splitBM = [...BM]; d.splitDV = [...DV]; };
const MONEY = {
  "số tờ": (d) => { d.staffDenoms[0][0] = 3; }, "tiền bán máy": (d) => { d.vals.erp[0] = 900000; },
  "tiền nộp trong ngày": (d) => { d.nopDay_ERP = 500000; }, "nộp Thứ 7": (d) => { d.satSubmit = "Có"; },
};
for (const [name, change] of Object.entries(MONEY)) {
  test(`Hai máy Quản lý: máy này chia tờ, máy kia sửa ${name} -> bản chia cũ bị bỏ, dù máy nào gửi trước`, () => {
    for (const m of [merge(split, change), merge(change, split)]) { assert.equal(m.splitBM, null); assert.equal(m.splitDV, null); }
  });
}
test("Hai máy Quản lý: đổi ca hôm nộp 2 lần khi máy kia chia tờ -> bỏ bản chia; sửa ghi chú thì giữ", () => {
  const ca = (d) => { d.staffShifts[0] = "ca1"; }, dep = (d) => { d.nopDay_ERP = 500000; }, note = (d) => { d.note = "x"; };
  assert.equal(merge(split, ca, dep).splitBM, null); assert.equal(merge(ca, split, dep).splitBM, null);
  for (const other of [ca, note]) for (const m of [merge(split, other), merge(other, split)]) { assert.deepEqual(plain(m.splitBM), BM); assert.deepEqual(plain(m.splitDV), DV); }
});
test("Quản lý bấm chia lại tự động: Cloud không trả lại bản chia cũ", () => {
  const m = merge((d) => { d.splitBM = d.splitDV = null; }, () => {}, split);
  assert.equal(m.splitBM, null); assert.equal(m.splitDV, null);
});
test("Hai máy Quản lý cùng chia tờ: hai phiếu luôn lấy từ cùng một máy", () => {
  const m = merge((d) => { d.splitBM = [0, 2, 0, 0, 0, 0, 0, 0, 0]; }, (d) => { d.splitDV = [2, 0, 1, 0, 0, 0, 0, 0, 0]; }, split);
  assert.deepEqual([plain(m.splitBM), plain(m.splitDV)], [[0, 2, 0, 0, 0, 0, 0, 0, 0], DV]);
});

// ---------- Ba lỗi nhẹ còn lại của lần rà trước ----------
test("Ngày quá lớn chưa gửi được: vẫn nằm trong hàng chờ, không báo Đã đồng bộ; chỉ nhắc một lần", () => {
  kit.login("manager");
  const d = splitDay(); d.note = "";
  d.cardItems = Array.from({ length: 2600 }, (_, i) => ({ id: "c" + i, key: "mb_qr_code", staffIdx: 0, amount: 1000, detail: "x".repeat(190) }));
  ev(`cloudPendingDirtyKeys.add("2026-12/day/12")`);
  for (let i = 0; i < 2; i++) assert.ok(!sb.collectCloudDirtyWork().dirtyDays.some((x) => x.dk === "12"));
  assert.equal(sb.pendingCloudCount(), 1, "ô Cloud vẫn báo còn 1 ngày chưa gửi");
  assert.equal(ev("cloudPendingDirtyKeys.size"), 0, "không nằm trong hàng chờ, để sao lưu hằng ngày và lưu Drive vẫn chạy");
  assert.equal(kit.shown.filter(([, t]) => t.includes("quá lớn")).length, 1);
  d.cardItems = [];
  assert.ok(sb.collectCloudDirtyWork().dirtyDays.some((x) => x.dk === "12"), "giảm bớt thì gửi được");
  assert.equal(sb.pendingCloudCount(), 0);
});

test("Ngày quá lớn rồi bị xóa trắng: hết nhắc còn số chưa gửi", () => {
  kit.login("manager");
  const d = splitDay();
  d.cardItems = Array.from({ length: 2600 }, (_, i) => ({ id: "c" + i, key: "mb_qr_code", staffIdx: 0, amount: 1000, detail: "x".repeat(190) }));
  ev(`cloudPendingDirtyKeys.add("2026-12/day/12")`); sb.collectCloudDirtyWork();
  assert.equal(sb.pendingCloudCount(), 1);
  sb.ensureMonth().days[12] = sb.createEmptyDay(); ev("cloudPendingDirtyKeys.clear()");
  sb.collectCloudDirtyWork(); ev("cloudPendingDirtyKeys.clear()");
  assert.equal(sb.pendingCloudCount(), 0);
});

test("Lịch sử sửa: mở ngày 12 rồi ngày 11, mạng trả ngày 12 về sau -> vẫn hiện đúng ngày 11", async () => {
  const waiters = {};
  kit.login("manager");
  kit.set("fbDb", { ref: (p) => ({ limitToLast: () => ({ once: () => new Promise((r) => { waiters[p.split("/").pop()] = (who) => r({ val: () => ({ a: { at: 1, by: who, kind: "edit", changes: [] } }) }); }) }) }) });
  const open = (d) => { ev(`currentTab = "day-${d}"`); return sb.openConflictCenter("history"); };
  const a = open(12); await kit.wait(); const b = open(11); await kit.wait();
  waiters["11"]("nguoi-ngay-11"); await b;
  waiters["12"]("nguoi-ngay-12"); await a;
  const shown = kit.text("conflictCenterBody");
  assert.match(shown, /Ngày 11\/12/); assert.match(shown, /nguoi-ngay-11/); assert.doesNotMatch(shown, /nguoi-ngay-12/);
});

test("Trả số liệu cửa hàng về khi bộ nhớ đầy: không xóa bản cất nếu chép lại chưa xong", () => {
  const src = fs.readFileSync(path.join(__dirname, "../src/js/00-store-switch-guard.js"), "utf8");
  const run = (cap, more = []) => {
    const st = new Map([["hni23_store_stash_v1::HNI23", JSON.stringify({ data: { hni23_a: "A".repeat(300), hni23_b: "B".repeat(300) } })], ...more]);
    const size = () => [...st].reduce((t, [k, v]) => t + k.length + v.length, 0);
    const win = { addEventListener() {} };
    const localStorage = { get length() { return st.size; }, key: (i) => [...st.keys()][i], getItem: (k) => (st.has(k) ? st.get(k) : null), removeItem: (k) => st.delete(k),
      setItem: (k, v) => { const old = st.get(k); st.set(k, String(v)); if (size() > cap) { if (old === undefined) st.delete(k); else st.set(k, old); throw new Error("QuotaExceededError"); } } };
    vm.runInNewContext(src, { window: win, localStorage, document: {}, Storage: function () {}, JSON, Date, Object, Array, setTimeout() {}, location: {} });
    const all = () => [...st.values()].join("");
    return { a: all().includes("A".repeat(300)), b: all().includes("B".repeat(300)), win, st };
  };
  const roomy = run(1e6); assert.equal(roomy.st.get("hni23_b"), "B".repeat(300)); assert.equal(roomy.st.has("hni23_store_stash_v1::HNI23"), false);
  const tight = run(1000); assert.deepEqual([tight.a, tight.b], [true, true], "đủ chỗ nếu dọn bản cất trước");
  const full = run(760); assert.deepEqual([full.a, full.b], [true, true]);
  // không chuyển được thì máy phải y như trước, không mở ra app trống rồi cất thêm mỗi lần tải lại
  const cur = [["hni_c", "C".repeat(200)]], back = run(980, cur);
  assert.deepEqual([back.a, back.b, back.st.get("hni_c")], [true, true, cur[0][1]]);
  assert.deepEqual([...back.st.keys()].filter((k) => k.includes("KHAC_")), []); assert.ok(back.win.__hni23StoreSwitchError);
});
