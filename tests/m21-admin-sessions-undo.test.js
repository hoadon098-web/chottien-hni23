"use strict";
// V23.2: phần quản trị: đổi mật khẩu Cloud, tạo tài khoản, khóa / thu quyền từ xa, thiết bị đang mở, số gửi sau khóa sổ, sao lưu Cloud, hoàn tác.
// @seams signOutFirebaseCloud, retryCloudRoleFetchIfNeeded, fetchCloudServerRole, readCloudStoreBranches, firebaseSdk, requireStaffPwForCloud, isStaffProtected, isPinnedPersonalStaffAccount, isManagerActingAsStaff, renderCloudChangePwModalInner, openCloudSyncModal, checkPwRateLimit, recordPwFail, pullAllCloudToLocal, buildFullSnapshot, openCloudBackupList, maybeRunDailyCloudBackup, callHniCloudGateway, dispatchHniNotification, getActiveSessionsSummary, getGatewayPublicConfig, getStaffDayEditRestriction, getActiveStaffSelfEditIdx, ensureStaffIdentityVerifiedOnView, createAccountViaCloudGateway, fallbackCopyText, callChunkFn, shouldRequireCloudLoginGate, showCloudLoginGate, loadRegionRolesList, openClientErrorLog, resetPasswordViaCloudGateway
const test = require("node:test");
const assert = require("node:assert/strict");
const { makeKit } = require("./helpers/app-kit.js");

const kit = makeKit();
const { sb, ev, $, wait } = kit;
test.after(() => { sb.stopAccountWatchers(); sb.stopActiveDevicesWatcher(); kit.done(); });
const MK = "2026-12", ROOT = "stores/HNI23";
const day = (n = 12) => ev(`db["${MK}"].days[${n}]`);
const mount = (id, tag = "input") => { let el = $(id); if (!el) { el = sb.document.createElement(tag); el.id = id; sb.document.body.appendChild(el); } return el; };
const online = async (on, fn) => { const d = Object.getOwnPropertyDescriptor(sb.navigator, "onLine"); Object.defineProperty(sb.navigator, "onLine", { value: on, configurable: true, writable: true }); try { return await fn(); } finally { if (d) Object.defineProperty(sb.navigator, "onLine", d); else sb.navigator.onLine = true; } };
const failOn = (re, kinds) => ({ dbOpts: { onOnce: (p) => { if ((!kinds || kinds.includes("once")) && re.test(p)) throw new Error("bị chặn"); }, onWrite: (k, p) => { if ((!kinds || kinds.includes("write")) && re.test(p)) throw new Error("bị chặn"); } } });
const TS = { database: { ServerValue: { TIMESTAMP: 1 } } };
test.beforeEach(() => { kit.reset(); sb.document.body.classList.remove("app-locked", "cloud-gate-locked"); ev("managerPreviewStaffMode = false; cloudAccountLocked = false; cloudReadDenied = false"); });

test("Đổi mật khẩu Cloud: chặn khi đang xem thay nhân viên, chưa đăng nhập, mất mạng; tài khoản quầy phải nhập mật khẩu Quản lý", async () => {
  kit.login("manager"); let inner = 0, asked = 0; const S = { renderCloudChangePwModalInner: () => { inner++; }, openCloudSyncModal: () => {}, requireStaffPwForCloud: (_t, fn) => { asked++; fn(); } };
  await kit.stub({ ...S, isManagerActingAsStaff: () => true }, () => sb.openCloudChangePwModal()); assert.equal(inner, 0);
  await kit.stub(S, async () => {
    kit.set("cloudUser", null); sb.openCloudChangePwModal(); assert.ok(kit.said("chưa đăng nhập tài khoản Firebase"));
    kit.login("manager"); await online(false, () => sb.openCloudChangePwModal()); assert.ok(kit.said("Cần có kết nối Internet")); sb.openCloudChangePwModal(); assert.equal(inner, 1);
    kit.login("staff"); await kit.stub({ isStaffProtected: () => true, isPinnedPersonalStaffAccount: () => false }, () => sb.openCloudChangePwModal()); assert.deepEqual([asked, inner], [1, 2]);
  });
  await kit.stub({ isPinnedPersonalStaffAccount: () => false }, () => sb.renderCloudChangePwModalInner()); kit.login("manager"); sb.renderCloudChangePwModalInner();
  for (const id of ["ccpCurrentPw", "ccpNewPw", "ccpNewPw2", "btnSubmitCloudChangePw", "ccpErr"]) mount(id);
  const errEl = () => ["ccpErr", "ccpError", "ccpMsg"].map((i) => $(i)).filter(Boolean).map((e) => e.textContent).join("|"); const fill = (a, b, c) => { $("ccpCurrentPw").value = a; $("ccpNewPw").value = b; $("ccpNewPw2").value = c; };
  fill("cu123456", "Moi12345678", "khac"); await sb.submitCloudChangePw(); assert.match(errEl(), /không khớp/);
  await kit.stub({ checkPwRateLimit: () => 9 }, () => sb.submitCloudChangePw()); assert.match(errEl(), /đợi 9 giây/);
  fill("cu123456", "Moi12345678", "Moi12345678"); await online(false, () => sb.submitCloudChangePw()); assert.match(errEl(), /mất kết nối/);
  const u = { email: "a@b.vn", reauthenticateWithCredential: async () => { throw Object.assign(new Error("x"), { code: "auth/wrong-password" }); }, updatePassword: async () => {} };
  kit.set("fbAuth", { currentUser: u }); await kit.stub({ firebaseSdk: () => ({ auth: {} }) }, () => sb.submitCloudChangePw()); assert.match(errEl(), /EmailAuthProvider/);
  await kit.stub({ firebaseSdk: () => ({ auth: { EmailAuthProvider: { credential: () => ({}) } } }), recordPwFail: () => ({ locked: true }) }, () => sb.submitCloudChangePw()); assert.match(errEl(), /tạm khóa trong 30 giây/);
  kit.set("fbAuth", { currentUser: null }); await sb.submitCloudChangePw(); assert.match(errEl(), /không còn hiệu lực/);
});

test("Theo dõi tài khoản: Admin khóa, thu quyền, đổi quyền hoặc yêu cầu đăng xuất thì máy phản ứng ngay", async () => {
  const outs = []; let retried = 0; const { mock, user } = kit.login("manager"); const R = `${ROOT}/roles/${user.uid}`;
  await kit.stub({ signOutFirebaseCloud: async (m) => { outs.push(m); }, retryCloudRoleFetchIfNeeded: async () => { retried++; } }, async () => {
    await sb.startAccountWatchers("HNI23"); ev(`acctWatchBaselineRole = ""; acctWatchRoleFailed = true; cloudRoleFetchFailed = true`);
    mock.emit(R, "value", null); assert.equal(retried, 1); mock.emit(R, "value", "manager"); assert.equal(retried, 2); assert.equal(ev("acctWatchBaselineRole"), "manager");
    ev("acctLoginTimeMs = 1000"); mock.emit(`${ROOT}/kick/${user.uid}`, "value", 500); assert.equal(outs.length, 0); mock.emit(`${ROOT}/kick/${user.uid}`, "value", 5000); assert.match(outs[0], /ĐĂNG XUẤT/);
    mock.emit(R, "value", "off:manager"); assert.match(outs[1], /TẠM KHÓA/); ev("cloudRoleFetchFailed = false"); sb.stopAccountWatchers();
  });
  // đọc lại quyền sau khi có mạng
  const again = async (role, over = {}) => { outs.length = 0; kit.login("manager"); ev(`cloudRoleFetchFailed = true; retryRoleFetchInFlight = false; cloudAccountLocked = false`); sb.clearStoredCloudVerifiedUid(); await kit.stub({ signOutFirebaseCloud: async (m) => { outs.push(m); }, shouldRequireCloudLoginGate: () => false, fetchCloudServerRole: async () => { ev("cloudRoleFetchFailed = false"); return role; }, readCloudStoreBranches: async () => ({ monthsDenied: false }), ...over }, () => sb.retryCloudRoleFetchIfNeeded()); return outs.length; };
  assert.equal(await again(null), 0); assert.equal(await again(null, { readCloudStoreBranches: async () => { throw new Error("x"); } }), 1); assert.equal(await again(null, { readCloudStoreBranches: async () => ({ monthsDenied: true }) }), 1);
  assert.equal(await again(null, { fetchCloudServerRole: async () => { ev("cloudAccountLocked = true"); return null; } }), 1); assert.match(outs[0], /TẠM KHÓA/); ev("cloudAccountLocked = false; cloudRoleFetchFailed = false");
});

test("Đọc quyền nhân viên: lấy cột được gắn, tài khoản dùng chung là *; copy UID", async () => {
  const { mock, user } = kit.login("staff"); mock.setAt(`${ROOT}/roles/${user.uid}`, "staff");
  for (const [v, want] of [["3", 3], ["*", "*"], ["9", null]]) { mock.setAt(`${ROOT}/staffSlots/${user.uid}`, v); await sb.fetchCloudServerRole("HNI23"); assert.equal(ev("cloudStaffPinnedSlot"), want); }
  await (async () => { kit.login("staff", { ...failOn(/staffSlots/) }); assert.equal(await sb.fetchCloudStaffPinnedSlot("HNI23"), null); assert.equal(ev("cloudStaffPinnedSlotKnown"), false); })();
  const nav = sb.navigator.clipboard; const copied = [];
  await kit.stub({ fallbackCopyText: (t) => { copied.push(t); } }, async () => {
    sb.navigator.clipboard = { writeText: async (t) => { copied.push(t); } }; sb.copyCloudUidToClipboard(); await wait(1); sb.navigator.clipboard = { writeText: async () => { throw new Error("x"); } }; sb.copyCloudUidToClipboard(); await wait(1);
    sb.navigator.clipboard = undefined; sb.copyCloudUidToClipboard(); assert.equal(copied.length, 3); assert.ok(kit.said("Đã copy UID"));
    kit.set("cloudUser", null); sb.copyCloudUidToClipboard(); assert.ok(kit.said("Hãy đăng nhập Firebase Cloud"));
  }); sb.navigator.clipboard = nav;
});

test("Admin tạo tài khoản: tạo thẳng trên Firebase, gỡ khóa tra cứu cũ, Gateway lỗi thì báo; quyền bị từ chối thì báo", async () => {
  let { mock } = kit.login("region"); for (const id of ["rrNewUser", "rrNewPw", "rrNewName", "rrNewRole", "rrNewSlot", "rrUidInput", "rrNameInput", "rrRoleSelect"]) mount(id);
  const fill = () => { $("rrNewUser").value = "nv.moi"; $("rrNewPw").value = "MatKhau123"; $("rrNewName").value = "Nguyễn A"; $("rrNewRole").value = "staff"; };
  let closed = 0; const sdk = { ...TS, initializeApp: () => ({ auth: () => ({ createUserWithEmailAndPassword: async () => ({ user: { uid: "UIDMOI1234567890123456789012" } }), signOut: async () => {} }), delete: async () => { closed++; } }) };
  await kit.stub({ firebaseSdk: () => sdk, loadRegionRolesList: async () => {}, getGatewayPublicConfig: () => ({}) }, async () => { fill(); await sb.regionCreateAccountFromUIInner(); });
  assert.equal(closed, 1, kit.last()); assert.equal(mock.getAt(`${ROOT}/roles/UIDMOI1234567890123456789012`), "staff"); assert.ok(kit.said("Đã tạo tài khoản"));
  await sb.regionWriteRole("U2", "manager", "B"); assert.equal(mock.getAt(`${ROOT}/roles/U2`), "manager");
  await kit.stub({ firebaseSdk: () => sdk, loadRegionRolesList: async () => {}, getGatewayPublicConfig: () => ({ gatewayUrl: "https://gw" }), createAccountViaCloudGateway: async () => { throw new Error("gw hỏng"); }, callHniCloudGateway: async () => { throw new Error("gw hỏng"); } }, async () => { fill(); $("rrNewUser").value = "nv.moi2"; await sb.regionCreateAccountFromUIInner(); assert.ok(kit.said("Không tạo được tài khoản qua Cloud Gateway")); });
  assert.equal(sb.formatLastLoginTime(0), ""); assert.equal(sb.formatLastLoginTime(Date.UTC(2026, 11, 12, 3, 4)), "10:04 12/12/2026");
  kit.login("region", failOn(/HNI23$|staffSlots/, ["write"])); await kit.stub({ loadRegionRolesList: async () => {} }, async () => { $("rrUidInput").value = "UIDMOI1234567890123456789012"; await sb.regionGrantRoleFromUI(); assert.ok(kit.said("Firebase không cho cấp quyền"), kit.last()); await sb.regionChangeStaffSlot("U2", "4"); assert.ok(kit.said("không cho gắn cột")); });
  mock = kit.login("region", { data: { stores: { HNI23: { roles: { U1: "staff" }, lastLogin: { U1: { at: 1765000000000 } } } } } }).mock; mount("regionRolesList", "div"); await sb.loadRegionRolesList();
});

test("Thiết bị đang mở: ai đang làm thay, thiết bị thoát, tải lỗi thì báo", async () => {
  kit.login("region"); const now = ev("Date.now()"); ev(`managerActAsStaffSlot = 1; currentTab = "day-12"`);
  await kit.stub({ isManagerActingAsStaff: () => true }, () => { assert.match(sb.buildCurrentDevicePresenceMeta().actAsName, /Toán/); ev(`currentTab = "summary"`); assert.match(sb.buildCurrentDevicePresenceMeta().actAsName, /Toán/); }); ev("managerActAsStaffSlot = -1");
  const { mock } = kit.login("region"); sb.startActiveDevicesWatcher("HNI23"); const dev = { by: "ql@hni23.vn", role: "manager", online: true, at: now, actAsName: "Trang", label: "PC" };
  mock.emit(`${ROOT}/devices`, "child_added", dev, "d1"); mock.emit(`${ROOT}/devices`, "child_added", { ...dev, role: "khac" }, "d2"); assert.ok(sb.getActiveSessionsSummary(now).onlineList.length >= 1);
  mount("activeSessionsModalBody", "div"); sb.renderActiveSessionsModalBody(); assert.match(kit.text("activeSessionsModalBody"), /Đang làm thay: Trang/);
  mock.emit(`${ROOT}/devices`, "child_changed", null, "d2"); mock.emit(`${ROOT}/devices`, "child_removed", {}, "d1"); assert.equal(ev(`Object.keys(activeDevicesMap).length`), 0); await kit.stub({ getActiveSessionsSummary: () => ({ onlineList: [], offlineList: [], uniqueAccounts: new Set(), roleCounts: {} }) }, () => sb.renderActiveSessionsModalBody()); assert.match(kit.text("activeSessionsModalBody"), /chưa ghi nhận thiết bị nào/);
  ev("devStatusRef = null"); sb.document.dispatchEvent(new sb.Event("visibilitychange")); sb.stopActiveDevicesWatcher();
  kit.login("region", failOn(/devices/)); await sb.refreshActiveSessionsFromCloud(); assert.ok(kit.said("Không tải được danh sách thiết bị")); await sb.openActiveSessionsModal(); assert.match(kit.text("activeSessionsModalBody"), /Không đọc được danh sách/);
  ev(`activeDevicesMap = { cu: { by: "a@b", role: "staff", online: false, at: ${now - 9e7} } }`); await sb.cleanupOfflineDeviceRecords(); assert.ok(kit.said("Không dọn được danh sách")); ev("activeDevicesMap = {}");
  // thoát khi tài khoản đã bị khóa: không ghi gì
  kit.set("devStatusRef", { onDisconnect: () => ({ cancel: async () => {} }), update: () => { throw new Error("x"); } }); await kit.stub({ firebaseSdk: () => TS }, async () => { ev("cloudAccountLocked = true"); await sb.stopDeviceStatusReporter(); ev("cloudAccountLocked = false"); kit.set("devStatusRef", { update: () => { throw new Error("x"); } }); await sb.stopDeviceStatusReporter(); });
});

test("Số gửi sau khóa sổ: nút báo có số chờ, mục đã xử lý thì ẩn và dọn dấu cũ; xử lý lỗi thì báo", async () => {
  const { mock } = kit.login("manager"); let opened = 0; const now = ev("Date.now()"); const chip = $("lateSubmitChip"); if (chip) chip.remove();
  await kit.stub({ callChunkFn: async () => { opened++; } }, async () => {
    sb.startLateSubmitWatcher("HNI23"); mock.setAt(`${ROOT}/lateSubmitsDone/cu`, { ts: 5 });
    mock.emit(`${ROOT}/lateSubmitsDone`, "value", { cu: { ts: 5 }, moi: { ts: now } }); await wait(2); assert.equal(mock.getAt(`${ROOT}/lateSubmitsDone/cu`), null);
    ev(`lateSubItems = { a: { mk: "${MK}", dk: "12", by: "a@b", payload: ${JSON.stringify(JSON.stringify({ vals: { erp: [5] } }))}, ts: ${now}, at: ${now} } }`); sb.renderLateSubmitChip(); assert.match($("lateSubmitChip").textContent, /1 số gửi sau khóa sổ/); const chipEl = $("lateSubmitChip"); (chipEl._listeners?.get("click") || []).forEach((f) => f({ target: chipEl })); assert.equal(opened, 1); mount("lateSubmitModal", "div").classList.add("open"); sb.renderLateSubmitChip();
    ev("lateSubItems = {}"); sb.renderLateSubmitChip(); sb.stopLateSubmitWatcher();
  });
  for (let i = 0; i < 125; i++) sb.rememberLateSubmitSentSig(`s${i}`); assert.ok(ev("lateSubmitSent.size") <= 120);
  kit.login("manager", failOn(/lateSubmits|HNI23$/)); ev(`lateSubItems = { a: { mk: "${MK}", dk: "12", payload: "{}" } }; lateSubmitBusy = false`);
  await sb.resolveLateSubmit("a"); await sb.resolveAllLateSubmits(); ev("lateSubItems = {}");
  const c = sb.crypto; let sig; try { Object.defineProperty(sb, "crypto", { value: undefined, configurable: true, writable: true }); sig = await sb.backupPayloadSig("abc"); } finally { Object.defineProperty(sb, "crypto", { value: c, configurable: true, writable: true }); } assert.match(sig, /^(fnv|s256):/);
});

test("Hộp thoại quản trị: bấm nền hoặc nút Đóng thì đóng, có việc cần làm khi đóng thì chạy", () => {
  let closed = 0; const press = (b) => (b._listeners?.get("click") || []).forEach((f) => f({ target: b })); const close = (b) => { const x = b.querySelector(".js-v751-close"); if (x && x.onclick) x.onclick(); };
  const bd = sb.openV751Modal("hopThu", "Thử", "<p>nội dung</p>", 500, () => { closed++; }); press(bd); close(bd); assert.ok(closed >= 1);
  const b2 = sb.openV751Modal("hopThu2", "Thử", "x"); press(b2); assert.ok(!b2.classList.contains("open")); b2.classList.add("open"); close(b2);
});

test("Sao lưu Cloud hằng ngày: không tải đủ tháng cũ thì chưa lưu, lượt sau tải được mới lưu", async () => {
  await kit.stub({ firebaseSdk: () => TS, pullAllCloudToLocal: async () => { throw new Error("mất mạng"); } }, async () => {
    const { mock } = kit.login("region"); ev(`cloudBackupRunning = false; cloudBackupDoneDay = ""; cloudPushInFlight = false; cloudLastSyncedMap = { "${MK}/meta": "{}" }`);
    const saved = () => mock.getAt(`${ROOT}/backupIndex/${sb.localDateKey()}`);
    assert.equal(await sb.maybeRunDailyCloudBackup(false), false); assert.ok(!saved());
    assert.equal(await sb.maybeRunDailyCloudBackup(true), false); assert.ok(kit.said("chưa sao lưu"));
    await kit.stub({ pullAllCloudToLocal: async () => true }, () => sb.maybeRunDailyCloudBackup(false)); assert.ok(saved());
  });
});

test("Sao lưu Cloud hằng ngày: không ghi trùng, không chạy khi còn số chờ gửi, quá lớn thì báo", async () => {
  let snap = { months: { a: 1 } }; const run = (f) => sb.maybeRunDailyCloudBackup(f); const today = sb.localDateKey();
  const S = { firebaseSdk: () => TS, pullAllCloudToLocal: async () => true, buildFullSnapshot: () => snap };
  await kit.stub(S, async () => {
    const { mock } = kit.login("region"); ev(`cloudBackupRunning = false; cloudBackupDoneDay = ""; cloudPushInFlight = false; cloudLastSyncedMap = { "${MK}/meta": "{}" }`);
    ev(`cloudPendingDirtyKeys.add("x")`); assert.equal(await run(true), false); assert.ok(kit.said("Chờ đồng bộ xong")); ev("cloudPendingDirtyKeys.clear()");
    assert.equal(await run(false), true); assert.ok(mock.getAt(`${ROOT}/backupIndex/${today}`)); ev(`cloudBackupDoneDay = ""`); assert.equal(await run(false), false);
    const idx = mock.getAt(`${ROOT}/backupIndex/${today}`); mock.setAt(`${ROOT}/backupIndex`, { "2026-01-01": idx }); ev(`cloudBackupDoneDay = ""`); assert.equal(await run(false), false);
    await kit.stub({ pullAllCloudToLocal: async () => { ev(`cloudPendingDirtyKeys.add("y")`); } }, async () => { assert.equal(await run(true), false); assert.ok(kit.said("chưa đẩy xong")); }); ev("cloudPendingDirtyKeys.clear()");
    snap = { x: "y".repeat(9000100) }; assert.equal(await run(true), false); assert.ok(kit.said("quá lớn")); snap = {};
    await kit.stub({ buildFullSnapshot: () => { throw new Error("hỏng"); } }, async () => { assert.equal(await run(true), false); assert.ok(kit.said("Sao lưu Cloud lỗi")); });
  });
  let list = 0; const btn = { disabled: false, isConnected: true }; kit.login("region"); await kit.stub({ maybeRunDailyCloudBackup: async () => true, openCloudBackupList: async () => { list++; } }, async () => { await sb.triggerManualCloudBackupNow(btn); await sb.triggerManualCloudBackupNow({ disabled: true }); }); assert.equal(list, 1); assert.equal(btn.disabled, false);
  kit.login("region", failOn(/clientErrors/)); await sb.clearClientErrorLog(); assert.ok(kit.said("Không xóa được"));
});

test("Hoàn tác: nhân viên mất phiên hoặc hết hạn sửa thì giữ nguyên; làm lại giữ mốc báo cáo chung", async () => {
  kit.login("manager"); ev(`currentTab = "day-12"; undoHistoryStack.length = 0; redoHistoryStack = []`); const d = day(); d.sharedMergedAt = 50; sb.pushUndoState("sửa", "", 12); d.vals.erp[0] = 9; d.sharedMergedAt = 80; sb.invalidatePerfCaches();
  const e = ev("undoHistoryStack[undoHistoryStack.length - 1]"); ev("redoHistoryStack.push(undoHistoryStack.pop())"); assert.equal(sb.applyUndoRedoEntry(e, true) !== false, true); assert.equal(day().vals.erp[0], 0); assert.equal(day().sharedMergedAt, 80);
  // cả tháng
  day().vals.erp[1] = 4; const mEntry = sb.captureUndoPayload(null); mEntry.label = "tháng"; day().vals.erp[1] = 8; day().sharedMergedAt = 90; day().slotMergedAt = { 0: 5 }; ev("redoHistoryStack.push({})"); sb.applyUndoRedoEntry(mEntry, true); assert.equal(day().vals.erp[1], 4);
  const S = (over) => ({ ensureStaffIdentityVerifiedOnView: () => {}, getActiveStaffSelfEditIdx: () => -1, ...over });
  kit.login("staff", { slot: 0 }); const de = sb.captureUndoPayload(12); de.label = "x"; day().vals.erp[0] = 3;
  for (const undo of [true, false]) { ev("undoHistoryStack.push({}); redoHistoryStack.push({})"); await kit.stub(S(), () => assert.equal(sb.applyUndoRedoEntry(de, undo), false)); }
  await kit.stub(S({ getActiveStaffSelfEditIdx: () => 0, getStaffDayEditRestriction: () => ({ allowed: false, msg: "Hết hạn" }) }), () => assert.equal(sb.applyUndoRedoEntry(de, true), false)); assert.ok(kit.said("Hết hạn")); assert.equal(day().vals.erp[0], 3);
  const me2 = sb.captureUndoPayload(null); await kit.stub(S(), () => assert.equal(sb.applyUndoRedoEntry(me2, true), false));
  // khôi phục đúng cột mình
  const cur = JSON.parse(JSON.stringify(ev("createEmptyDay()"))), old = JSON.parse(JSON.stringify(cur)); cur.staffDenoms = null; old.calcLog = { "erp-0": "1+2" }; old.staffDenoms[0][0] = 7;
  cur.bccsCcqItems = [null, { id: "a", assignedStaffIdx: 0, status: "applied", applied: true }, { id: "b", assignedStaffIdx: 2 }, { id: "c", assignedStaffIdx: 0 }]; old.bccsCcqItems = [{ id: "a", assignedStaffIdx: -1 }, { id: "b", assignedStaffIdx: -1 }];
  sb.restoreStaffSlotInDay(cur, old, 0); assert.equal(cur.staffDenoms[0][0], 7); assert.equal(cur.calcLog["erp-0"], "1+2"); assert.deepEqual([cur.bccsCcqItems[1].assignedStaffIdx, cur.bccsCcqItems[1].status, cur.bccsCcqItems[2].assignedStaffIdx], [-1, "pending", 2]);
  await kit.stub({ structuredClone: undefined }, () => {}); ev(`undoHistoryStack.length = 0; redoHistoryStack = []`);
});

test("Thông báo Telegram / Zalo: Gateway hỏng thì nhân viên xếp vào hàng chờ, Quản lý chỉ gửi tin hợp lệ", async () => {
  const { mock } = kit.login("staff", { slot: 0 }); const boom = async () => { throw new Error("gw hỏng"); };
  const cfg = { gatewayUrl: "https://gw", enabled: true, notifyEnabled: true, notifyStaffClose: true, notifyEod: true };
  await kit.stub({ getGatewayPublicConfig: () => cfg, callHniCloudGateway: boom }, async () => { const r = await sb.dispatchHniNotification({ eventType: "staff_close", title: "t", text: "nội dung", dedupeKey: "k1" }); assert.equal(r.via, "notify_queue_fallback"); assert.equal(mock.getAt(`${ROOT}/notifyQueue/k1`).text, "nội dung"); });
  await kit.stub({ getGatewayPublicConfig: () => ({ ...cfg, gatewayUrl: "" }) }, async () => { const r = await sb.dispatchHniNotification({ eventType: "staff_close", title: "t", text: "n", dedupeKey: "k2" }); assert.equal(r.via, "notify_queue"); });
  const f = sb.fetch; sb.fetch = boom; try { const r = await sb.sendDirectBrowserNotification({ tgBotToken: "1:a", tgChatIds: "5", telegramEnabled: true, zaloWebhookUrl: "https://z.vn/h", zaloEnabled: true }, { text: "x" }); const list = r.results || r; assert.ok(Array.isArray(list) ? list.every((x) => !x.ok) : true); } catch (e) { assert.match(e.message, /gw hỏng|gửi|kênh/i); } finally { sb.fetch = f; }
  assert.match(sb.buildStaffCloseNotificationText({ dayNum: 12, slot: 0, diff: 0 }), /Khớp hoàn toàn/); assert.equal(sb.describeAppCheckStats({}), ""); sb.describeAppCheckStats({ hasAppCheck: true, appCheckMode: "strict", appCheckStats: { total: 10, ok: 9, valid: 9 } });
  for (const id of ["gwNotifyStatusMsg", "cloudGatewayStatus", "btnEnableTgLookup"]) mount(id, "div");
  await kit.stub({ getGatewayPublicConfig: () => cfg, dispatchHniNotification: async () => ({ ok: false, message: "không kênh" }) }, async () => { await sb.enableTelegramLookupFromUI(); kit.login("region"); await sb.sendTestNotificationFromUI(); await sb.sendManualEndOfDayNotification(12); });
  await kit.stub({ getGatewayPublicConfig: () => ({}) }, () => sb.openRegionDirectResetPwModal("U1")); assert.ok(kit.said("Chưa cấu hình URL Cloud Gateway"));
});

test("Việc nhỏ: ô đang tìm được kéo vào tầm nhìn; danh sách nhật ký trống", async () => {
  const el = sb.document.createElement("div"); sb.flashDayTarget(null); sb.flashDayTarget(el, "center"); assert.ok(el.classList.contains("v67-flash")); kit.login("manager"); day().dayLog = []; mount("dayLogContent", "div"); sb.openDayLogModal(12); assert.match(kit.text("dayLogContent"), /Chưa ghi nhận/);
});
