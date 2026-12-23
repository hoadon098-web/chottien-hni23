"use strict";
// V23.2: sửa số trong bảng và những lúc phải chặn, xóa dữ liệu, khóa hàng loạt, nộp gộp, bộ nhớ máy đầy, hộp thoại dùng bằng bàn phím.
// @seams getStaffEditBlockReason, isEffectiveReportRowsLocked, isRealStaffAccount, isStaffProtected, hasFullManagerPrivilege, runActs, isUserCurrentlyTyping
const test = require("node:test");
const assert = require("node:assert/strict");
const { makeKit, fakeIndexedDB } = require("./helpers/app-kit.js");

const kit = makeKit();
const { sb, ev, $, wait } = kit;
sb.Element = sb.HTMLElement;
let rowsLocked = () => false; // công tắc [Dòng BC]
sb.isEffectiveReportRowsLocked = () => rowsLocked();
test.after(() => kit.done());
test.beforeEach(() => { kit.reset(); sb.document.body.classList.remove("cloud-gate-locked", "app-locked"); ev("pendingFocusFid = null; deferRenderForBtn = false;"); });
const day = (n) => ev(`ensureMonth().days[${n}]`);
const inp = (raw) => { const el = sb.document.createElement("input"); el.dataset.calc = "1"; el.dataset.raw = String(raw); el.dataset.prevVal = String(raw); el.value = String(raw); el.select = () => {}; return el; };

test("Sửa ô tiền: phép tính được ghi lại, tối đa 8 dòng gần nhất; giá trị không đổi thì không lưu", async () => {
  for (let i = 1; i <= 10; i++) { const el = inp(day(12).vals.erp[0]); await sb.updVal(12, "erp", 0, `${i}000+500`, el); }
  const d = day(12);
  assert.equal(d.vals.erp[0], 10500);
  assert.equal(d.calcLog["erp-0"].length, 8);
  assert.equal(d.calcLog["erp-0"][7].result, 10500);
  const rev = ev("dbDataRevision");
  await sb.updVal(12, "erp", 0, "10500", inp(10500));
  assert.equal(ev("dbDataRevision"), rev);
  await sb.updVal(12, "erp", 0, "sai+", inp(10500));
  assert.equal(day(12).vals.erp[0], 10500);
  for (const bad of [[0, "erp", 0], [12, "khong_co", 0], [12, "erp", 9]]) await sb.updVal(...bad, 5);
  assert.equal(ev("dbDataRevision"), rev, "ngày / dòng / nhân viên sai thì bỏ qua");
});

test("Sửa ô tiền khi bị chặn: ngày của người khác, dòng báo cáo đang khóa", async () => {
  rowsLocked = () => true; await sb.updVal(12, "erp", 0, 5000); rowsLocked = () => false;
  assert.ok(kit.said("Dòng số liệu Báo cáo đang khóa")); assert.equal(day(12).vals.erp[0], 0);
  kit.login("staff");
  await kit.stub({ getStaffEditBlockReason: () => ({ msg: "Không phải cột của bạn" }) }, async () => {
    await sb.updVal(12, "erp", 1, 5000); sb.updStaffDenom(12, 1, 0, 3); sb.updStaffNote(12, 1, "x"); await sb.clearStaffDenoms(12, 1);
  });
  assert.equal(kit.shown.filter(([, m]) => m.includes("Không phải cột")).length, 4);
  assert.equal(day(12).staffDenoms[1][0], 0);
  await kit.stub({ getStaffEditBlockReason: () => null }, async () => {
    await sb.updVal(12, "ck_dv", 0, 5000); assert.ok(kit.said("Dòng CK DV: Hãy nạp file sao kê"));
    await sb.updVal(12, "erp", 0, 5000); assert.ok(kit.said("đang khóa trên giao diện Nhân viên"));
    // Vừa hỏi xong thì bị khóa cột: không xóa nữa
  });
  let n = 0;
  day(12).staffDenoms[0][0] = 4;
  await kit.stub({ getStaffEditBlockReason: () => (n++ ? { msg: "Vừa bị khóa" } : null) }, () => sb.clearStaffDenoms(12, 0));
  assert.ok(kit.said("Vừa bị khóa")); assert.equal(day(12).staffDenoms[0][0], 4);
});

test("Ô CK DV nhỏ hơn tổng khoản đã nhận: hỏi trước, đồng ý mới bỏ chọn; ngày bị khóa trong lúc hỏi thì giữ nguyên", async () => {
  ev(`{ const d = ensureMonth().days[12]; d.ckDvReport = { items: [{ ref: "FT26346000001", amount: 90000, date: "12/12", content: "a" }], total: 90000 }; d.vals.ck_dv[0] = 90000; d.ckClaims[0] = [buildCkItemIdMap(d.ckDvReport.items).get(d.ckDvReport.items[0])]; }`);
  kit.answers.confirm.push(false);
  const el = inp(90000);
  await sb.updVal(12, "ck_dv", 0, "0", el);
  assert.equal(el.value, "90.000"); assert.equal(day(12).ckClaims[0].length, 1);
  sb.uiConfirm = async () => { day(12).locked = true; return true; };
  await sb.updVal(12, "ck_dv", 0, "0", inp(90000));
  assert.ok(kit.said("vừa được khóa sổ")); assert.equal(day(12).vals.ck_dv[0], 90000);
  day(12).locked = false;
  sb.uiConfirm = async (m) => { kit.shown.push(["confirm", String(m)]); return kit.answers.confirm.length ? kit.answers.confirm.shift() : true; };
  await sb.updVal(12, "ck_dv", 0, "0", inp(90000));
  assert.equal(day(12).vals.ck_dv[0], 0); assert.equal(day(12).ckClaims[0].length, 0);
  assert.ok(kit.said("Đã bỏ chọn 1 khoản CK DV"));
});

test("Số tờ mệnh giá: chặn số âm, số quá lớn, dạng lạ", () => {
  const q = (v) => sb.parseDenomQtyInput(v).qty;
  assert.deepEqual([q(NaN), q(-3), q(2.9), q(1e6), q("-5"), q("2e3"), q("9e9"), q("1.234"), q("12,5"), q("3 tờ"), q("9999999"), q(""), q("5e-1")], [0, 0, 2, 99999, 0, 2000, 99999, 1234, 12, 3, 99999, 0, 0]);
  sb.updStaffDenom(12, 0, 0, "7"); assert.equal(day(12).staffDenoms[0][0], 7);
  const f = sb.document.createElement("input"); f.setAttribute("data-fid", "sd-12-0-0"); f.value = "007"; $("app").innerHTML = ""; $("app").appendChild(f);
  ev(`pendingFocusFid = "sd-12-0-0"`);
  sb.updStaffDenom(12, 0, 0, "7"); assert.equal(f.value, "7"); assert.equal(ev("pendingFocusFid"), null);
  sb.updStaffDenom(12, 0, 0, "-1"); assert.equal(day(12).staffDenoms[0][0], 0);
});

test("Ghi chú nhân viên gộp vào ghi chú quản lý một lần, không chép trùng", () => {
  sb.updStaffNote(12, 0, "Khách nợ 50k"); sb.updStaffNote(12, 0, "Khách nợ 50k"); sb.updStaffNote(12, 1, { a: 1 });
  sb.appendStaffNotesToManagerNote(12);
  assert.match(day(12).note, /Phương: Khách nợ 50k/);
  sb.appendStaffNotesToManagerNote(12);
  assert.ok(kit.said("đã có sẵn trong Ghi chú cuối ca"));
  assert.equal(day(12).note.match(/Khách nợ/g).length, 1);
});

test("Xóa dữ liệu: khung xem trước nói rõ trống / khóa / sẽ xóa gì; xóa theo ngày, theo tháng, cả ngày", async () => {
  ev(`{ const m = ensureMonth(); for (const n of [12, 13]) { m.days[n].vals.erp[0] = 100000; m.days[n].staffDenoms[0][0] = 1; m.days[n].staffNotes[0] = "gc"; } m.days[13].locked = true; m.days[12].bccsCcqItems = [{ id: "q", status: "applied", assignedStaffIdx: 0, amount: 1 }]; m.days[12].calcLog = { "erp-2": [{ expr: "1+1", result: 2 }] }; }`);
  sb.openClearDataModal("staff");
  const pick = (d, s, scope) => { $("clearStaffScopeSel").value = scope || "day"; $("clearStaffDaySel").value = String(d); $("clearStaffSel").value = String(s); sb.renderClearDataPreview(); return [$("clearDataPreviewBox").innerHTML, $("btnConfirmClearData")]; };
  assert.match(pick(13, 0)[0], /đang khóa sổ/); sb.executeClearDataAction(); assert.ok(kit.said("Ngày 13 đang khóa sổ"));
  const [empty, btn] = pick(5, 3); assert.match(empty, /không có dữ liệu/); assert.equal(btn.disabled, true); sb.executeClearDataAction();
  assert.equal(sb.doesStaffHaveAnyDayDataFull(12, 2), true, "chỉ còn lịch sử phép tính vẫn tính là có dữ liệu");
  assert.match(pick(12, 0)[0], /khoản CCQ/);
  assert.match(pick(1, 0, "month")[0], /1 ngày đã khóa sổ/);
  assert.match(pick(1, 5, "month")[0], /không có dữ liệu/); sb.executeClearDataAction();
  day(12).locked = true; assert.match(pick(1, 0, "month")[0], /chỉ có dữ liệu ở/); day(12).locked = false;
  pick(12, 0); kit.answers.confirm.push(false); sb.executeClearDataAction(); await wait(5); assert.equal(day(12).vals.erp[0], 100000);
  sb.executeClearDataAction(); await wait(10); assert.equal(day(12).vals.erp[0], 0);
  ev("ensureMonth().days[12].vals.erp[0] = 5000; invalidatePerfCaches();");
  sb.openClearDataModal("staff"); pick(12, 0, "month"); kit.answers.confirm.push(false); sb.executeClearDataAction(); await wait(5); assert.equal(day(12).vals.erp[0], 5000);
  sb.executeClearDataAction(); await wait(10); assert.equal(day(12).vals.erp[0], 0); assert.equal(day(13).vals.erp[0], 100000, "ngày khóa giữ nguyên");
  ev("ensureMonth().days[12].vals.erp[0] = 5000; invalidatePerfCaches();");
  sb.openClearDataModal("day"); $("clearWholeDaySel").value = "12"; sb.renderClearDataPreview();
  kit.answers.confirm.push(false); sb.executeClearDataAction(); await wait(5); assert.equal(day(12).vals.erp[0], 5000);
  sb.executeClearDataAction(); await wait(10); assert.equal(day(12).vals.erp[0], 0);
  sb.openClearDataModal("day"); $("clearWholeDaySel").value = "13"; sb.renderClearDataPreview(); sb.executeClearDataAction();
  assert.ok(kit.said("hãy mở khóa ngày này trước khi xóa"));
});

test("Khóa sổ hàng loạt: tháng tương lai, đã khóa hết, tháng cũ", async () => {
  const now = sb.vnDateParts(Date.now());
  kit.reset({ year: now.year + 1, month: 1, day: 1 }); await sb.lockAllPastDays(); assert.ok(kit.said("tháng tương lai"));
  kit.reset({ year: now.year - 1, month: 3, day: 1 });
  sb.uiConfirm = async () => { ev("Object.values(ensureMonth().days).forEach(d => { d.locked = true; })"); return true; };
  await sb.lockAllPastDays(); assert.ok(kit.said("Các ngày này đều đã được khóa sổ"));
  await sb.lockAllPastDays(); assert.ok(kit.said("Tất cả các ngày trước hôm nay đều đã được khóa sổ"));
  sb.uiConfirm = async (m) => { kit.shown.push(["confirm", String(m)]); return kit.answers.confirm.length ? kit.answers.confirm.shift() : true; };
  ev("Object.values(ensureMonth().days).forEach(d => { d.locked = false; })");
  await sb.lockAllPastDays(); assert.ok(kit.said("Đã khóa sổ 31 ngày"));
});

test("Tồn đầu tháng và nộp gộp: thiếu tháng trước thì báo; đổi khoảng ngày xóa số chia cũ", async () => {
  await sb.autoPullPrevMonthDebt(); assert.ok(kit.said("Không tìm thấy dữ liệu Tháng 11/2026"));
  ev(`ensureMonth().days[10].vals.erp[0] = 1000000; ensureMonth().days[10].staffDenoms[0] = [2,0,0,0,0,0,0,0,0]; invalidatePerfCaches();`);
  sb.updMergeRange("mergeFrom", "10"); sb.updMergeRange("mergeTo", "12"); sb.updMergeRange("mergeTo", "12"); sb.updMergeRange("mergeTo", "x");
  const m = () => ev("ensureMonth()");
  assert.deepEqual([m().mergeFrom, m().mergeTo], [10, 12]);
  sb.updMergeSplit("bm", 0, "1"); assert.equal(m().mergeSplitBM[0], 1);
  sb.updMergeSplit("dv", 0, "1"); sb.updMergeSplit("dv", 0, "2"); assert.equal(m().mergeSplitDV[0], 2);
  sb.autoFillMergeRemainingToDV(10, 12); assert.equal(m().mergeSplitDV[0], 1);
  sb.updMergeRange("mergeTo", "11"); assert.equal(m().mergeSplitBM, null);
  const el = inp(0);
  await kit.stub({ isStaffProtected: () => true, hasFullManagerPrivilege: () => false }, async () => { sb.updMonthCfgMoney("prevERP", "5000", el); sb.updMonthCfg("prevERP", 5000); await sb.autoPullPrevMonthDebt(); });
  assert.equal(kit.shown.filter(([, t]) => t.includes("Cài đặt đầu tháng đang khóa")).length, 3); assert.equal(m().prevERP, 0);
});

test("Sửa công nợ tự động: hỏi trước, đồng ý mới mở ô", async () => {
  const el = inp(""); el.dataset.raw = ""; el.value = "12.000"; el.readOnly = true; el.blur = () => { el.blurred = 1; }; $("app").appendChild(el);
  kit.answers.confirm.push(false); await sb.requestEditAutoDebt(12, "n1_erp", el); assert.equal(el.readOnly, true); assert.equal(el.blurred, 1);
  await sb.requestEditAutoDebt(12, "n1_erp", el); assert.equal(el.readOnly, false); assert.equal(el.value, "12000");
});

test("Kiểm tra trước khi khóa: chia mệnh giá MB khớp thì xanh, chia thiếu thì có nút tự chia", () => {
  const mb = () => sb.buildPreLockChecklist(12).items.find((i) => i.id === "mb_split");
  ev(`{ const d = ensureMonth().days[12]; d.vals.erp[0] = 1000000; d.staffDenoms[0] = [2,0,0,0,0,0,0,0,0]; invalidatePerfCaches(); }`);
  assert.equal(mb().status, "ok");
  ev(`ensureMonth().days[12].splitBM = [0,0,0,0,0,0,0,0,0]; ensureMonth().days[12].splitDV = [0,0,0,0,0,0,0,0,0]; invalidatePerfCaches();`);
  assert.equal(mb().status, "err"); assert.ok(mb().actions.some((a) => a.fn === "preLockQuickFixMbSplit(12)"));
  day(12).splitBM = [3, 0, 0, 0, 0, 0, 0, 0, 0]; sb.invalidatePerfCaches(); assert.match(mb().detail, /âm/);
  day(12).locked = true; assert.ok(mb().actions[0].fn.startsWith("preLockUnlockToEdit")); day(12).locked = false;
  sb.preLockQuickFixMbSplit(12); assert.equal(mb().status, "ok");
});

test("Kiểm tra trước khi khóa: mục 8 báo màu theo số tiền chênh (tới 10k xanh, trên 10k vàng, từ 100k đỏ)", () => {
  const mb = () => sb.buildPreLockChecklist(12).items.find((i) => i.id === "mb_split");
  const withErp = (v) => { ev(`{ const d = ensureMonth().days[12]; d.vals.erp[0] = ${v}; d.staffDenoms[0] = [2,0,0,0,0,0,0,0,0]; d.splitBM = null; d.splitDV = null; invalidatePerfCaches(); }`); return mb(); };
  [[1000000, "ok"], [1009000, "ok"], [1010000, "ok"], [1011000, "warn"], [1099000, "warn"], [1100000, "err"], [1200000, "err"]].forEach(([v, want]) => assert.equal(withErp(v).status, want, String(v)));
  const small = withErp(1009000); assert.match(small.detail, /9\.000đ/); assert.equal(small.actions.length, 0);
  assert.ok(withErp(1050000).actions.some((a) => a.fn === "preLockQuickFixMbSplit(12)"));
  const lv = (...a) => ({ ...sb.getSplitDiffLevel(...a) });
  assert.deepEqual(lv(60000, 60000, []), { amount: 120000, level: "err" });
  assert.deepEqual(lv(0, 0, [-1, 5, 0, 0, 0, 0, 0, 0, 0]).level, "err");
  assert.deepEqual(lv(0, 0, [0, 0, 0, 0, 0, 0, 0, 0, 1]), { amount: 1000, level: "ok" });
});

test("Bộ nhớ trình duyệt đầy: bỏ báo cáo dùng chung đã cũ, dọn bản phụ, cuối cùng mới báo người dùng", () => {
  const orig = sb.localStorage.setItem;
  const over = (max) => { sb.localStorage.setItem = function (k, v) { if (max(k, String(v))) throw new Error("QuotaExceededError"); return orig.call(this, k, v); }; };
  try {
    ev(`{ const d = ensureMonth().days[12]; d.locked = true; d.sharedReports = { erp: { ts: 1, rows: ["${"x".repeat(200)}"] } }; ensureMonth().days[11].sharedReports = { pay: { ts: 1 } }; }`);
    sb.localStorage.setItem("hni23_cloud_conflict_backups_v1", JSON.stringify([1, 2, 3, 4, 5]));
    let n = 0;
    over((k) => k === ev("STORAGE_KEY") && n++ < 2);
    assert.equal(sb.safeStorageSet(ev("STORAGE_KEY"), "{}"), true);
    assert.deepEqual({ ...day(12).sharedReports }, {});
    assert.equal(JSON.parse(sb.localStorage.getItem("hni23_cloud_conflict_backups_v1")).length, 3);
    n = 0; over((k) => k === "khac" && n++ < 2);
    assert.equal(typeof sb.safeStorageSet("khac", "1"), "boolean");
    over(() => true);
    assert.equal(sb.safeStorageSet(ev("STORAGE_KEY"), "{}"), false);
    assert.ok(kit.said("Bộ nhớ trình duyệt sắp đầy"));
  } finally { sb.localStorage.setItem = orig; }
});

test("IndexedDB: xóa bản ghi, mở lỗi thì app vẫn chạy bằng bộ nhớ thường", async () => {
  const useIdb = async (idb, fn) => { ev("setHniIdbConnPromise(null); setHniIdbAvailable(true);"); await kit.stub({ indexedDB: idb }, fn); ev("setHniIdbConnPromise(null); setHniIdbAvailable(true);"); };
  await useIdb(fakeIndexedDB(), async () => {
    assert.equal(await sb.idbSetRecord("a", { x: 1 }), true);
    assert.equal((await sb.idbGetRecord("a")).x, 1);
    assert.equal(await sb.idbDeleteRecord("a"), true);
    assert.equal(await sb.idbGetRecord("a"), undefined);
  });
  const boom = (over) => ({ open() { const r = {}; setTimeout(() => { r.result = { onclose: null, transaction: over }; r.onsuccess(); }, 0); return r; } });
  await useIdb(boom(() => { throw new Error("đóng"); }), async () => {
    assert.equal(await sb.idbDeleteRecord("a"), false); assert.equal(await sb.idbClearAllRecords(), false); assert.equal(await sb.idbSetRecord("a", 1), false); assert.equal(await sb.idbGetRecord("a"), undefined);
  });
  const tx = () => { const t = { objectStore: () => ({ clear() { setTimeout(() => t.oncomplete(), 0); } }) }; return t; };
  await useIdb(boom(tx), async () => assert.equal(await sb.idbClearAllRecords(), true));
  await useIdb({ open() { const r = {}; setTimeout(() => r.onerror(), 0); return r; } }, async () => {
    assert.equal(await sb.idbDeleteRecord("a"), false); assert.equal((await sb.hydrateDbFromIndexedDB()).engine, "localStorage");
  });
  await useIdb({ open() { throw new Error("bị chặn"); } }, async () => assert.equal(await sb.idbClearAllRecords(), false));
  await useIdb(undefined, async () => assert.equal(await sb.openHniIndexedDB(), null));
});

test("Hành động khai trong HTML: đọc đúng đối số, sai cú pháp thì báo rõ", () => {
  assert.deepEqual([...sb.parseActs("mo(1, 'a', true, null, [2,3]); @stop dong()").calls].map((c) => c.name), ["mo", "dong"]);
  for (const bad of ["mo(1", "mo(1 2)", "mo([1 2])", "@1", "1mo()", "mo(la)"]) assert.throws(() => sb.parseActs(bad), /sai|thiếu|không hợp lệ/, bad);
});

test("Hộp thoại: có vai trò và tên, nhận con trỏ khi mở, Tab chạy vòng bên trong, đóng thì trả con trỏ", async () => {
  const seen = [];
  await kit.stub({ MutationObserver: class { constructor(cb) { this.cb = cb; seen.push(this); } observe() {} } }, async () => { sb.installDialogA11y(); });
  assert.equal(seen.length, 2);
  const btn = sb.document.createElement("button"); sb.document.body.appendChild(btn);
  const bd = sb.document.createElement("div"); bd.className = "modal-backdrop"; bd.innerHTML = `<div class="modal"><h3>Chọn ngày</h3><button id="aa1">1</button><input id="aa2"><button id="aa3" disabled>3</button></div>`; sb.document.body.appendChild(bd);
  const [a, b] = [bd.querySelector("#aa1"), bd.querySelector("#aa2")];
  for (const x of [btn, a, b, bd]) { x.getClientRects = () => [1]; }
  seen[1].cb([{ addedNodes: [bd] }]);
  btn.focus(); bd.classList.add("open"); seen[0].cb([{ type: "childList", target: bd }]);
  assert.equal(bd.getAttribute("role"), "dialog"); assert.equal(sb.document.getElementById(bd.getAttribute("aria-labelledby")).textContent, "Chọn ngày");
  await wait(140);
  const box = bd.querySelector(".modal"); assert.ok(sb.document.activeElement === box, "con trỏ vào khung hộp");
  const tab = (shiftKey) => kit.key("keydown", { key: "Tab", shiftKey, target: sb.document.activeElement });
  tab(true); assert.ok(sb.document.activeElement === b); tab(false); assert.ok(sb.document.activeElement === a); tab(true); assert.ok(sb.document.activeElement === b);
  btn.focus(); tab(false); assert.ok(sb.document.activeElement === a, "con trỏ lạc ra ngoài thì kéo về hộp");
  bd.classList.remove("open"); sb.syncOpenDialogs(); assert.ok(sb.document.activeElement === btn);
  const zone = sb.document.createElement("div"); zone.setAttribute("role", "button"); let clicks = 0; zone.click = () => clicks++;
  kit.key("keydown", { key: "x", target: zone }); assert.equal(clicks, 0);
  kit.key("keydown", { key: "Enter", target: zone }); assert.ok(clicks > 0); clicks = 0; kit.key("keydown", { key: " ", target: zone }); assert.ok(clicks > 0);
});
