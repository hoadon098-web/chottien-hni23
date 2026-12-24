"use strict";
// V25.1: lỗi giao diện Quản lý — việc còn sót khi nhận tiền, hoàn tác lần nạp, nhắc việc sau khóa sổ, lý do lệch cũ, mốc nhận tiền cũ, lời nhắn khi chuyển thẻ, giữ báo cáo sau đối soát.
// @seams getReceiptOpenIssues, getMgrTodoItems, buildPreLockChecklist, commitMgrReceiptFromModal, confirmManagerReceipt, commitImportPayload, undoDayImport, mgrTodoAcceptChanged, dropStaleMgrReceipt, managerAssignCard, managerUnassignCardItem, openManagerReconcileModal, closeManagerReconcileModal, planDayImportUndo, getDayUndoSigs, lockAllPastDays
const test = require("node:test");
const assert = require("node:assert/strict");
const { makeKit } = require("./helpers/app-kit.js");

const kit = makeKit();
const { sb, ev } = kit;
test.after(() => { sb.stopAccountWatchers(); sb.stopActiveDevicesWatcher(); kit.done(); });
test.beforeEach(() => { kit.reset(); });
const day = () => ev(`db["2026-12"].days[12]`);
const nine = (o) => Array.from({ length: 9 }, (_, s) => o[s] || 0);
const ids = () => sb.getMgrTodoItems(12).map(x => x.id);

/** Hai NV đã chốt khớp tiền: 0 = 2.500.000đ, 1 = 3.000.000đ. */
function closedDay() {
  const d = day();
  d.vals.erp = nine({ 0: 2000000, 1: 3000000 }); d.vals.dv098 = nine({ 0: 500000 });
  d.staffDenoms[0] = nine({ 0: 5 }); d.staffDenoms[1] = nine({ 0: 6 });
  d.staffConfirms = Array(9).fill(null);
  d.staffConfirms[0] = { ts: 1000, time: "20:00", who: "a", sig: "2500000|2500000" };
  d.staffConfirms[1] = { ts: 1000, time: "20:01", who: "b", sig: "3000000|3000000" };
  sb.invalidatePerfCaches();
  return d;
}
const lateErp = (v) => ({ erp: { text: "x", fileName: "e.xlsx", uploadedAt: 9000, by: "z", sums: { erp: nine(v) } } });
const erpPayload = (v, extra) => ({
  day: 12, type: "erp", targetMk: "2026-12", knownSums: { erp: nine(v) }, knownMatchedRows: 2, unknownList: [], knownCardItems: [], cardPoolItems: [], knownCcqItems: [],
  sharedReportDraft: { text: "bao cao moi", fileName: "moi.xlsx", by: "ql", bySlot: -1, sums: { erp: nine(v) } }, ...extra
});

test("Nhận tiền: không còn việc sót thì khóa ngay; còn đơn mới, CK DV trùng, thẻ, CCQ thì phải bấm hai lần", async () => {
  const d = closedDay();
  assert.deepEqual(sb.getReceiptOpenIssues(12).length, 0);
  d.sharedReports = lateErp({ 0: 2700000, 1: 3000000 });
  d.ckDvReport = { total: 300000, items: [{ id: "k1", amount: 300000, ref: "FT1", date: "12/12/2026" }], excludedItems: [] };
  d.bccsCcqItems = [{ id: "q1", label: "x", amount: 150000, hintStaffIdx: 0, status: "pending", assignedStaffIdx: -1 }];
  d.cardPool = [{ id: "c9", key: "mb_qr_code", owner: -1, ownerName: "", amount: 700000, detail: "" }];
  assert.deepEqual(Array.from(sb.getReceiptOpenIssues(12), x => x.id), ["late_sale", "ck_dv", "card_claims", "bccs_ccq"]);
  sb.switchTab("day-12"); sb.confirmManagerReceipt();
  const html = sb.document.getElementById("mgrReceiptModal").innerHTML;
  assert.match(html, /có số mới sau khi đã chốt/); assert.match(html, /Vẫn nhận tiền/); assert.doesNotMatch(html, /Có thể nhận tiền/);
  await sb.commitMgrReceiptFromModal(12); assert.equal(!!day().locked, false);
  assert.match(sb.document.getElementById("btnRcCommit").textContent, /4 việc còn sót/);
  await sb.commitMgrReceiptFromModal(12); assert.equal(day().locked, true);
  assert.ok(day().dayLog.some(x => /bỏ qua 4 việc còn sót/.test(x.msg)));
  // khóa rồi vẫn nhắc, nút đổi thành mở khóa
  assert.deepEqual(["cardpool", "ccq", "ckdiff", "latesale"].filter(x => !ids().includes(x)), []);
  assert.match(sb.getMgrTodoItems(12).find(x => x.id === "latesale").acts[0].fn, /toggleDayLock\(12\)/);
});

test("Ngày tự khóa lúc 23h vẫn nhắc nhân viên chưa xác nhận; ngày Quản lý tự khóa thì không", () => {
  const d = closedDay(); d.staffConfirms[1] = null; d.locked = true;
  assert.equal(ids().includes("nocf"), false);
  d.autoLocked = 5000; assert.equal(ids().includes("nocf"), true);
  d.mgrReceipt = { ts: 1, time: "22:00", who: "", sig: "x" }; assert.equal(ids().includes("nocf"), false);
});

test("Kiểm tra sổ: thẻ chưa gán không còn báo xanh", () => {
  const d = closedDay(); const item = () => sb.buildPreLockChecklist(12).items.find(x => x.id === "card_claims");
  assert.equal(item().status, "ok");
  d.cardPool = [{ id: "c9", key: "mb_qr_code", owner: -1, ownerName: "", amount: 700000, detail: "" }];
  assert.equal(item().status, "warn"); assert.match(item().detail, /1 khoản thẻ chưa gán.*700\.000/);
});

test("Hoàn tác lần nạp: giữ số nhập sau ở phần khác, sửa đúng phần đã nạp thì hỏi", async () => {
  const d0 = closedDay(); d0.vals.ck_dv = nine({ 0: 10000 }); d0.vals.erp = nine({ 0: 1000000 });
  sb.commitImportPayload(erpPayload({ 0: 2000000, 1: 3000000 }), [], false, true, null);
  day().vals.ck_dv = nine({ 0: 111000, 1: 222000 }); day().note = "ghi sau"; day().vals.dv098[1] = 40000;
  await sb.undoDayImport(12);
  assert.deepEqual(Array.from(day().vals.erp), nine({ 0: 1000000 }));
  assert.deepEqual(Array.from(day().vals.ck_dv), nine({ 0: 111000, 1: 222000 }));
  assert.deepEqual([day().note, day().vals.dv098[1]], ["ghi sau", 40000]);

  sb.commitImportPayload(erpPayload({ 0: 2000000 }), [], false, true, null);
  day().vals.erp[0] = 2500000;
  let asked = "";
  await kit.stub({ uiConfirm: async (t) => { asked = t; return false; } }, async () => sb.undoDayImport(12));
  assert.match(asked, /Phần ERP đã được sửa sau lần nạp/); assert.equal(day().vals.erp[0], 2500000);
  await kit.stub({ uiConfirm: async () => true }, async () => sb.undoDayImport(12));
  assert.equal(day().vals.erp[0], 1000000); assert.equal(day().undoSnapshot, null);
});

test("Chấp nhận số mới: số lệch đổi thì bỏ lý do cũ, không đổi thì giữ", async () => {
  const d = closedDay();
  d.vals.erp[0] = 3000000; d.staffConfirms[0] = { ts: 1000, time: "20:00", who: "a", sig: "2600000|2500000", diff: -100000, reason: "Khách nợ 100k", apTs: 5, apSig: "x" };
  sb.invalidatePerfCaches();
  assert.match(sb.getMgrTodoItems(12).find(x => x.id === "cash").sub, /Lý do cũ \(lúc lệch -100\.000đ\)/);
  await sb.mgrTodoAcceptChanged(12, 0, true);
  assert.deepEqual([day().staffConfirms[0].diff, day().staffConfirms[0].reason, day().staffConfirms[0].apTs], [-1000000, undefined, undefined]);
  assert.ok(day().dayLog.some(x => /Bỏ lý do cũ: Khách nợ 100k/.test(x.msg)));
  day().staffConfirms[0] = { ...day().staffConfirms[0], sig: "1|1", reason: "Khách nợ 1tr" };
  await sb.mgrTodoAcceptChanged(12, 0, true); assert.equal(day().staffConfirms[0].reason, "Khách nợ 1tr");
});

test("Khóa lại sau khi đổi số thì bỏ mốc nhận tiền cũ; số không đổi thì giữ", () => {
  const d = closedDay(); const sig = sb.getMgrReceiptSig(12);
  d.mgrReceipt = { ts: 1, time: "21:00", who: "", sig };
  assert.equal(sb.dropStaleMgrReceipt(d, 12), ""); assert.ok(d.mgrReceipt);
  d.vals.erp[0] = 2500000; sb.invalidatePerfCaches();
  sb.toggleDayLock(12, { skipPreLockGuard: true });
  assert.equal(day().locked, true); assert.equal(day().mgrReceipt, null);
  assert.ok(day().dayLog.some(x => /Bỏ mốc nhận tiền lúc 21:00/.test(x.msg)));
});

test("Quản lý chuyển, gỡ khoản thẻ sau khi nhân viên chốt thì cả hai người thấy lời nhắn", async () => {
  const d = closedDay();
  d.vals.mb_qr_code = nine({ 0: 300000 });
  d.cardItems = [{ id: "c1", key: "mb_qr_code", staffIdx: 0, amount: 300000, detail: "" }];
  await kit.stub({ uiConfirm: async () => true }, async () => {
    await sb.managerAssignCard(12, "c1", { value: "1" });
    assert.match(day().staffConfirms[0].mgrNote, /chuyển khoản thẻ 300\.000đ của bạn sang/);
    assert.match(day().staffConfirms[1].mgrNote, /gán cho bạn khoản thẻ 300\.000đ/);
    await sb.managerUnassignCardItem(12, "c1");
  });
  assert.match(day().staffConfirms[1].mgrNote, /gỡ khoản thẻ 300\.000đ khỏi bạn/);
});

test("Đối soát rồi giữ nguyên: lưu báo cáo thì còn được nhắc, bỏ báo cáo thì không", async () => {
  closedDay();
  const close = async (ans) => {
    sb.openManagerReconcileModal(erpPayload({ 0: 2700000, 1: 3000000 }), [], false, true);
    let n = 0;
    await kit.stub({ uiConfirm: async () => { n++; return ans; } }, async () => sb.closeManagerReconcileModal());
    return n;
  };
  assert.equal(await close(false), 1); assert.equal(ids().includes("latesale"), false);
  assert.equal(await close(true), 1);
  assert.equal(day().vals.erp[0], 2000000, "số trên bảng giữ nguyên");
  assert.match(sb.getMgrTodoItems(12).find(x => x.id === "latesale").sub, /ERP \+700\.000đ/);
  sb.openManagerReconcileModal(erpPayload({ 0: 2000000, 1: 3000000 }), [], false, true);
  await kit.stub({ uiConfirm: async () => { throw new Error("khớp hết thì không hỏi"); } }, async () => sb.closeManagerReconcileModal());
});
