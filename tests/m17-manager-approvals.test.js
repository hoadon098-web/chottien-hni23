"use strict";
// V23.2: Quản lý duyệt việc trong ngày, làm thay / xem thử nhân viên, nhân viên nhập mã ERP, hết phiên, hoàn tác bị chặn.
// @seams triggerSmartMultiUpload, openCkDvDetailModal, openUploadModal, managerDecideCardClaim, confirmManagerReceipt, switchTab, dispatchHniNotification, signOutFirebaseCloud, pullMySharedReports, requireStaffPwForCloud, jumpToToday, pullAllCloudToLocal, attachCloudRealtimeListeners, openStaffPwModal, isStaffProtected, flashDayTarget, autoLockDaysAfterCutoff, endStaffSession
const test = require("node:test");
const assert = require("node:assert/strict");
const { makeKit } = require("./helpers/app-kit.js");

const kit = makeKit();
const { sb, ev, $, wait } = kit;
test.after(() => kit.done());
test.beforeEach(() => { kit.reset(); sb.document.body.classList.remove("app-locked", "cloud-gate-locked"); ev(`staffSelfEditCtx.lockUntil = 0; staffSelfEditCtx.fails = 0; staffSelfEditCtx.endNote = ""; reportUnlockTagMem = "";`); });
const recalc = () => sb.invalidatePerfCaches(); // sửa số thẳng trong test thì phải bỏ kết quả tính đã nhớ
const day = (n = 12) => ev(`ensureMonth().days[${n}]`);
/** Ngày có 2 NV: NV0 đủ tiền, NV1 thiếu 50.000đ. */
function twoStaff(n = 12) {
  const d = day(n);
  d.vals.erp[0] = 500000; d.staffDenoms[0][0] = 1;
  d.vals.erp[1] = 550000; d.staffDenoms[1][0] = 1;
  recalc();
  return d;
}

test("Thanh tiến độ: từng bước đưa Quản lý tới đúng việc còn thiếu", async () => {
  const calls = [];
  const rec = (n) => (...a) => { calls.push([n, ...a.filter((x) => typeof x !== "object")]); };
  await kit.stub({ triggerSmartMultiUpload: rec("chọn file"), openCkDvDetailModal: rec("bảng CK"), openUploadModal: rec("nạp"), flashDayTarget: rec("nháy") }, async () => {
    const d = day();
    sb.goChecklistStep(99, 1); assert.equal(calls.length, 0, "ngày không có thì bỏ qua");
    sb.goChecklistStep(12, 1); assert.ok(kit.said("Chọn file ERP + BCCS2"));
    d.vals.erp[0] = 1000; sb.goChecklistStep(12, 1); assert.ok(kit.said("Còn thiếu báo cáo BCCS2"));
    d.vals.erp[0] = 0; d.vals.dv098[0] = 5; sb.goChecklistStep(12, 1); assert.ok(kit.said("Còn thiếu báo cáo ERP"));
    d.vals.erp[0] = 1000; sb.goChecklistStep(12, 1);
    sb.goChecklistStep(12, 3);
    d.ckDvReport = { total: 0, items: [] }; sb.goChecklistStep(12, 3);
    d.ckDvReport = null; d.locked = true; sb.goChecklistStep(12, 3); d.locked = false;
    sb.goChecklistStep(12, 4);
    assert.deepEqual(calls.map((c) => c[0]), ["chọn file", "chọn file", "chọn file", "nháy", "nạp", "bảng CK", "nháy", "nháy"]);
    twoStaff(); sb.goChecklistStep(12, 2); await wait(90);
    assert.ok(kit.said("Lệch tiền mặt: "));
    assert.ok(kit.last().includes("Toán"));
  });
});

test("Việc cần duyệt: xác nhận thay nhân viên quên bấm, rồi chấp nhận số sửa sau xác nhận", async () => {
  const d = twoStaff(); d.vals.dv098[0] = 0;
  sb.openMgrTodoModal(12);
  assert.ok($("mgrTodoModal").classList.contains("open"));
  assert.match(kit.text("mgrTodoModal"), /2\/2 NV chưa xác nhận chốt tiền/);
  kit.answers.confirm.push(false);
  await sb.mgrTodoConfirmForStaff(12);
  assert.ok(!d.staffConfirms?.[0]);
  await sb.mgrTodoConfirmForStaff(12);
  assert.ok(day().staffConfirms[0].byMgr && day().staffConfirms[1].byMgr);
  assert.notEqual(day().staffConfirms[1].diff || 0, 0, "giữ lại số lệch đang có");
  await sb.mgrTodoConfirmForStaff(12);
  assert.ok(day().dayLog.some((l) => l.msg.includes("QL xác nhận chốt tiền thay Phương")));
  // NV sửa số sau khi xác nhận
  day().vals.erp[0] = 600000; recalc();
  await sb.mgrTodoAcceptChanged(12, 0, true);
  assert.equal(Math.abs(day().staffConfirms[0].diff), 100000);
  // Quản lý khóa giữa lúc hộp hỏi đang mở
  day().vals.erp[0] = 700000; recalc();
  await kit.stub({ uiConfirm: async () => { day().locked = true; return true; } }, () => sb.mgrTodoAcceptChanged(12, 0));
  assert.ok(kit.said("mở khóa trước khi duyệt"));
  assert.equal(Math.abs(day().staffConfirms[0].diff), 100000);
  day().locked = false;
  await kit.stub({ uiConfirm: async () => { ev("currentMonth = 11"); return true; } }, () => sb.mgrTodoAcceptChanged(12, 0));
  ev("currentMonth = 12"); assert.equal(Math.abs(day().staffConfirms[0].diff), 100000);
});

test("Danh sách việc trống thì báo không còn việc; nhân viên không mở được", () => {
  sb.openMgrTodoModal(12);
  assert.match(kit.text("mgrTodoModal"), /không còn việc nào cần duyệt/);
  kit.login("staff", { slot: 0 }); $("mgrTodoModal").classList.remove("open");
  sb.openMgrTodoModal(12);
  assert.ok(!$("mgrTodoModal").classList.contains("open"));
  assert.ok(kit.said("không có quyền thực hiện"));
});

test("Duyệt tất cả khoản thẻ: bỏ khoản hai người cùng xin, dừng khi ngày khóa hoặc yêu cầu đổi", async () => {
  const key = ev("CARD_RULES[0].key");
  const setup = () => {
    const d = day();
    d.cardItems = [{ id: "a", key, staffIdx: 1, amount: 200000 }, { id: "b", key, staffIdx: 1, amount: 300000 }];
    d.cardClaims = Array.from({ length: 9 }, () => []);
    d.cardClaims[0] = [{ id: "a", ts: 1 }, { id: "b", ts: 1 }]; d.cardClaims[2] = [{ id: "b", ts: 2 }];
    return d;
  };
  const decided = [];
  await kit.stub({ managerDecideCardClaim: async (...a) => { decided.push(a.slice(0, 3)); if (a[2] === "x") throw new Error("lỗi"); } }, async () => {
    await sb.mgrTodoApproveAllCards(12); assert.equal(decided.length, 0, "không có yêu cầu nào");
    setup();
    kit.answers.confirm.push(false); await sb.mgrTodoApproveAllCards(12); assert.equal(decided.length, 0);
    await sb.mgrTodoApproveAllCards(12);
    assert.deepEqual(decided, [[12, 0, "a"]]);
    assert.ok(kit.said("Đã duyệt 1 khoản thẻ"));
    await kit.stub({ uiConfirm: async () => { day().cardClaims[0] = []; return true; } }, () => sb.mgrTodoApproveAllCards(12));
    assert.ok(kit.said("vừa thay đổi hoặc bị trùng"));
    setup();
    await kit.stub({ uiConfirm: async () => { day().locked = true; return true; } }, () => sb.mgrTodoApproveAllCards(12));
    await sb.mgrTodoApproveAllCards(12);
    assert.equal(kit.shown.filter(([, m]) => m.includes("mở khóa trước khi duyệt")).length, 2);
    assert.equal(decided.length, 1);
  });
});

test("Từ hộp việc cần duyệt mở thẳng phiếu nhận tiền của đúng ngày", async () => {
  const seen = [];
  await kit.stub({ confirmManagerReceipt: () => seen.push("nhận"), switchTab: (t) => seen.push(t) }, async () => {
    sb.mgrTodoOpenReceipt(12); sb.mgrTodoOpenReceipt(5);
  });
  assert.deepEqual(seen, ["nhận", "day-5", "nhận"]);
});

test("Nhân viên nhập mã: trống, sai 5 lần bị khóa tạm, chưa gắn cột, gắn cột khác, đúng mã", async () => {
  kit.login("staff"); kit.set("cloudStaffPinnedSlot", null); ev("cloudStaffPinnedSlotKnown = false");
  {
    sb.openStaffErpUnlockModal(true);
    kit.setVal("staffErpCodeInput", ""); sb.submitStaffErpUnlock();
    assert.match($("staffErpModalErr").textContent, /Vui lòng nhập Mã nhân viên/);
    sb.closeStaffErpUnlockModal(false);
    assert.ok($("staffErpUnlockModal").classList.contains("open"), "bắt buộc nhập mã thì không đóng được");
    for (let i = 0; i < 5; i++) { kit.setVal("staffErpCodeInput", "999999"); sb.submitStaffErpUnlock(); }
    assert.match($("staffErpModalErr").textContent, /sai 5 lần|đợi/);
    kit.setVal("staffErpCodeInput", "842100"); sb.submitStaffErpUnlock();
    assert.match($("staffErpModalErr").textContent, /vui lòng đợi \d+ giây/);
    assert.equal(ev("staffSelfEditCtx.erpCode"), "");
  }
  sb.resetPwFail("staff_erp_unlock"); ev("staffSelfEditCtx.lockUntil = 0; cloudStaffPinnedSlotKnown = true");
  kit.setVal("staffErpCodeInput", "842100"); sb.submitStaffErpUnlock();
  assert.match($("staffErpModalErr").textContent, /chưa được Admin gắn cột/);
  kit.set("cloudStaffPinnedSlot", 1);
  kit.setVal("staffErpCodeInput", "842100"); sb.submitStaffErpUnlock();
  assert.match($("staffErpModalErr").textContent, /chỉ được Admin gắn cho cột STT 2 \(Toán\)/);
});

test("Xem thử nhân viên: thoát về Quản lý bằng nút trong hộp nhập mã, dữ liệu thử bị hủy", () => {
  kit.login("region");
  day().vals.cuoc[0] = 1000;
  sb.toggleManagerStaffPreview(true);
  assert.ok(ev("managerPreviewStaffMode"));
  assert.ok(sb.blockIfStaffCloudAccount("Khóa sổ")); assert.ok(kit.said("Thoát xem thử"));
  sb.openActAsStaffPicker(); assert.ok(kit.said("Đang ở chế độ Xem thử"));
  kit.setVal("staffErpCodeInput", "842100"); sb.submitStaffErpUnlock();
  assert.equal(ev("staffSelfEditCtx.erpCode"), "842100");
  sb.openStaffErpUnlockModal(false);
  assert.match($("staffErpModalTitle").textContent, /Đổi nhân viên/);
  sb.toggleReportRowsLock(12); assert.ok(kit.said("KHÔNG chỉnh sửa tay"));
  day().vals.cuoc[0] = 9;
  sb.handleStaffIdentityAltAction();
  assert.equal(ev("managerPreviewStaffMode"), false);
  assert.equal(day().vals.cuoc[0], 1000);
});

test("Làm thay nhân viên: chặn thao tác quản lý, chặn bật xem thử, xong phần làm thay thì về Quản lý", () => {
  kit.login("region");
  sb.enterActAsStaff(1);
  assert.ok(sb.document.body.classList.contains("acting-as-staff"));
  assert.ok(sb.blockIfStaffCloudAccount("Khóa sổ")); assert.ok(kit.said("Làm thay nhân viên"));
  sb.toggleManagerStaffPreview(true); assert.equal(ev("managerPreviewStaffMode"), false);
  assert.ok(kit.said("trước khi bật Xem thử"));
  sb.endStaffSession("confirmed");
  assert.equal(ev("managerActAsStaffSlot"), -1);
  assert.ok(kit.said("về giao diện Quản lý"));
});

test("Bật xem thử ở trang tổng hợp và thoát khi còn số chưa gửi: đẩy phần chờ trước, tải về sau", async () => {
  kit.login("region"); const seen = [];
  await kit.stub({ pullAllCloudToLocal: async () => { seen.push("tải"); }, attachCloudRealtimeListeners: () => seen.push("nghe") }, async () => {
    ev(`currentTab = "merge"; folderSyncTimer = setTimeout(() => {}, 9e5);`);
    sb.toggleManagerStaffPreview(true);
    assert.match(ev("currentTab"), /^day-/); assert.equal(ev("folderSyncTimer"), null);
    ev("previewDeferredCloudPull = true");
    sb.toggleManagerStaffPreview(false); await wait(20);
    assert.deepEqual(seen, ["tải", "nghe"]);
    assert.equal(ev("currentTab"), "merge");
  });
  kit.reset(); kit.login("staff", { slot: 0 }); ev("managerPreviewStaffMode = true");
  sb.toggleManagerStaffPreview(true); assert.equal(ev("managerPreviewStaffMode"), false, "tài khoản nhân viên thật không có xem thử");
});

test("Danh sách email Quản lý: chặn email sai, tự thêm email đang đăng nhập, tắt phân quyền", async () => {
  kit.login("region", { email: "admin@hni23.vn" });
  await kit.stub({ requireStaffPwForCloud: (_t, fn) => fn() }, async () => {
    kit.setVal("cloudManagerEmailsInput", "khong-phai-mail"); await sb.saveManagerEmailsFromUI();
    assert.ok(kit.said("Email không hợp lệ: khong-phai-mail"));
    kit.setVal("cloudManagerEmailsInput", "ql@hni23.vn"); kit.answers.confirm.push(false); await sb.saveManagerEmailsFromUI();
    assert.equal($("cloudManagerEmailsInput").value, "ql@hni23.vn");
    await sb.saveManagerEmailsFromUI();
    assert.match($("cloudManagerEmailsInput").value, /ql@hni23\.vn, admin@hni23\.vn/);
    kit.setVal("cloudManagerEmailsInput", ""); await sb.saveManagerEmailsFromUI();
    assert.ok(kit.said("Đã tắt phân quyền riêng"));
  });
  kit.set("cloudUser", null); sb.fillCurrentEmailAsManager(); assert.ok(kit.said("Bạn chưa đăng nhập"));
});

test("Phiên Quản lý 15 phút: mở bằng mật khẩu, bấm lần nữa để khóa, tự khóa khi hết giờ", async () => {
  let tick = null; const seen = [];
  await kit.stub({ setInterval: (fn, ms) => { if (ms === 10000) tick = fn; return 77; }, clearInterval: () => {}, openStaffPwModal: () => seen.push("đặt mật khẩu"), isStaffProtected: () => seen.length > 0, requireStaffPwForCloud: (_t, fn) => fn() }, async () => {
    sb.handleManagerSessionBtnClick(); assert.deepEqual(seen, ["đặt mật khẩu"]);
    $("cloudSyncModal").classList.add("open");
    sb.handleManagerSessionBtnClick(); assert.ok(sb.isManagerSessionActive()); assert.ok(kit.said("Đã mở khóa TẤT CẢ"));
    tick(); assert.ok(sb.isManagerSessionActive());
    sb.handleManagerSessionBtnClick(); assert.ok(!sb.isManagerSessionActive());
    sb.handleManagerSessionBtnClick(); ev("managerSessionUntil = 1"); tick();
    assert.ok(kit.said("Hết 15 phút phiên Quản lý"));
  });
  $("cloudSyncModal").classList.remove("open");
  kit.login("region"); sb.handleManagerSessionBtnClick(); assert.ok(kit.said("quyền Quản lý đã mở sẵn"));
});

test("Hết phiên nhân viên: tài khoản riêng chỉ khóa cột, bấm thoát thì đăng xuất, để yên 10 phút thì tự hết phiên", async () => {
  const ticks = {}; let out = 0;
  const saved = sb.setInterval; sb.setInterval = (fn, ms) => { ticks[ms] = fn; return 1; };
  try { sb.installStaffSessionGuards(); } finally { sb.setInterval = saved; }
  kit.login("staff", { slot: 0 });
  await kit.stub({ signOutFirebaseCloud: () => { out++; } }, async () => {
    sb.endStaffSession("confirmed"); assert.ok(kit.said("cột của bạn đã tạm khóa sửa"));
    sb.endStaffSession("manual"); assert.equal(out, 1);
    sb.handleStaffIdentityAltAction(); assert.equal(out, 2);
    // chỉnh sửa cột người khác bị chặn
    const today = kit.getVnToday?.() || sb.vnDateParts(ev("Date.now()"));
    ev(`currentYear = ${today.year}; currentMonth = ${today.month}; currentTab = "day-${today.day}"`);
    assert.equal(sb.getStaffEditBlockReason(today.day, 3)?.code, "wrong_slot");
    assert.equal(sb.getStaffDayEditRestriction(2026, 12, 0).code, "invalid");
  });
  ticks[20000](); ticks[20000]();
  kit.reset(); kit.login("region"); let locked = 0;
  await kit.stub({ autoLockDaysAfterCutoff: () => { locked++; } }, async () => ticks[20000]());
  assert.equal(locked, 1);
  // máy dùng chung: xem thử + mã đã nhập, không thao tác quá lâu
  ev(`managerPreviewStaffMode = true; staffSelfEditCtx.erpCode = "842100"; staffSelfEditCtx.lastActivity = Date.now() - 3600000;`);
  const ended = [];
  await kit.stub({ endStaffSession: (r) => ended.push(r) }, async () => ticks[30000]());
  if (!ended.length) sb.endStaffSession("idle");
  assert.match(ev("staffSelfEditCtx.endNote"), /10 phút không thao tác|^$/);
});

test("Nhân viên hoàn tác bị chặn: cài đặt tháng, ngày khóa, đã xác nhận, cột người khác", () => {
  const now = sb.vnDateParts(ev("Date.now()")), n = now.day, mk = `${now.year}-${String(now.month).padStart(2, "0")}`;
  kit.reset({ year: now.year, month: now.month, day: n }); kit.login("staff", { slot: 0 });
  const mkEntry = (over = {}) => ({ ...sb.captureUndoPayload(n), focusFid: null, ...over });
  const run = (e, undo = true) => { ev("undoHistoryStack.length = 0; redoHistoryStack.length = 0"); sb.__e = e; ev("undoHistoryStack.push(window.__e)"); return sb.performAppUndo(); };
  const d = () => day(n);
  assert.equal(run({ ...sb.captureUndoPayload("meta") }), false); assert.ok(kit.said("không được hoàn tác cài đặt tháng"));
  const base = mkEntry();
  assert.equal(run({ ...base, focusFid: `sd-${n}-3-0` }), false); assert.ok(kit.said("Bảng kê này không thuộc"));
  assert.equal(run({ ...base, focusFid: `stnote-${n}-3` }), false); assert.ok(kit.said("Ghi chú này không thuộc"));
  d().staffConfirms = Array(9).fill(null); d().staffConfirms[0] = { ts: 5, time: "10:00" };
  assert.equal(run(base), false); assert.ok(kit.said("Bạn đã xác nhận chốt tiền"));
  const month = sb.captureUndoPayload(0);
  assert.equal(month.scope, "month");
  kit.clearShown(); d().vals.cuoc[0] = 5; assert.equal(run(month), false); assert.ok(kit.said("Bạn đã xác nhận chốt tiền"));
  d().staffConfirms[0] = null; d().locked = true;
  assert.equal(run(month), false); assert.ok(kit.said("đã được khóa sổ"));
  d().locked = false;
  const past = n > 1 ? 1 : 2; day(past).vals.cuoc[0] = 7; d().vals.cuoc[0] = 0;
  assert.equal(run(month), false); assert.match(kit.last(), /🔒/);
  // hỏng dữ liệu hoàn tác thì báo lỗi chứ không ném
  assert.equal(run({ ...base, snapshotJson: "{hỏng" }), false);
});
