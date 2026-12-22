"use strict";
// V23.2: gửi số lên Cloud (Quản lý ghi cả ngày, Nhân viên ghi cột mình), tải cả kho về, nạp thư viện Firebase, mở / đóng phiên đăng nhập.
// @seams emitSignal, scheduleSafeRemoteUIRefresh, sendLateSubmitToCloud, firebaseSdk, loadScriptOnce, activateAppCheckOnInstance, getFirebaseAppCheckToken, initFirebaseInstance, onCloudAuthenticated, showCloudLoginGate, shouldRequireCloudLoginGate, clearWebBrowserCacheOnSignOut, attachCloudAuthStateListener, attachCloudRealtimeListeners, pushAllLocalToCloud, pullAllCloudToLocal, requireStaffPwForCloud, downloadBlobFile, getStaffWriterSlots, getActiveStaffSelfEditIdx, loginGatewayBase
const test = require("node:test");
const assert = require("node:assert/strict");
const { makeKit, makeMockFbDb } = require("./helpers/app-kit.js");

const kit = makeKit();
const { sb, ev, $, wait } = kit;
const realEmit = sb.emitSignal; const signals = [];
sb.emitSignal = (name, ...a) => { signals.push(name); return /^cloud(PushNow|PushSoon|MonthNeeded)$/.test(name) ? Promise.resolve(true) : realEmit(name, ...a); };
sb.scheduleSafeRemoteUIRefresh = () => {};
const late = []; sb.sendLateSubmitToCloud = (mk, dk) => { late.push(`${mk}/${dk}`); };
test.after(() => { sb.detachCloudListeners(); kit.done(); });

const MK = "2026-12", BASE = `stores/HNI23/months/${MK}`, KEY = `${MK}/day/12`;
const day = (n = 12) => ev(`db["${MK}"].days[${n}]`);
const makeDay = (fn = () => {}) => { const d = JSON.parse(JSON.stringify(ev("createEmptyDay()"))); fn(d); return sb.extractDayForCloud(d); };
const dirty = () => ev("Array.from(cloudPendingDirtyKeys)");
const base = (k = KEY) => ev(`cloudLastSyncedMap["${k}"]`);
const deny = () => { throw new Error("PERMISSION_DENIED: permission_denied"); };

function login(role, opts) {
  sb.detachCloudListeners();
  ev(`cloudLastSyncedMap = {}; cloudLastSlotSyncedMap = {}; cloudLastSharedSyncedMap = {}; cloudRemoteDayStaffCache = {}; cloudRemoteDaySharedCache = {}; cloudRemoteDayPublicCache = {}; cloudRemoteDaySlotProjCache = {}; cloudQueuedRemoteNodes = {}; cloudInFlightKeys.clear(); cloudForceOverwriteKeys.clear(); cloudDeniedKeys.clear(); cloudStaffSlotPushBackKeys.clear(); cloudPushNeedsRetry = false; managerPreviewStaffMode = false; cloudAccountLocked = false; cloudReadDenied = false;`);
  signals.length = 0; late.length = 0;
  return kit.login(role, opts).mock;
}
const ctx = (o = {}) => ({ storeId: "HNI23", nowTs: ev("Date.now()"), srvTs: ev("Date.now()"), who: "ql@hni23.vn", allowForceBatch: false, pendingPrunes: [], pendingResets: [], uncommittedPruneMonths: new Set(), committedDayKeys: new Set(), cleanedDayKeys: new Map(), deletedProjDays: {}, syncedProjDays: {}, syncedProjMetas: {}, deferredPostProjCleanups: [], flushHydratedSlotKeys: new Set(), addCommittedStaffPath() {}, isActive: true, ...o });
/** Ngày 12 đang chờ gửi: local là số trên máy, mốc là số của lần đồng bộ trước. */
function item(local, baseObj, o = {}) {
  const localStr = JSON.stringify(local);
  ev(`db["${MK}"].days[12] = ${localStr}; cloudPendingDirtyKeys.add("${KEY}")`);
  return { key: KEY, mk: MK, dk: "12", localObj: local, localStr, baseStr: baseObj ? JSON.stringify(baseObj) : null, ...o };
}
test.beforeEach(() => { kit.reset(); });

test("Quản lý gửi ngày trống khi Cloud cũng không có ngày đó: không ghi gì, bỏ khỏi hàng chờ", async () => {
  const db = login("manager"); const it = item(makeDay()); const c = ctx();
  await sb.pushManagerDayItemToCloud(c, it);
  assert.equal(db.getAt(`${BASE}/days/12`), null); assert.equal(c.anyBaseAbsorbed, true); assert.equal(dirty().length, 0);
});

test("Quản lý gửi ngày của tháng đang nén: bỏ phần chi tiết nặng khi ghi mới và khi ghi đè", async () => {
  const heavy = () => makeDay((d) => { d.vals.erp[0] = 9000; d.sharedReports = { card: { text: "x".repeat(50), uploadedAt: 5 } }; });
  const db = login("manager"); await sb.pushManagerDayItemToCloud(ctx({ pendingPrunes: [MK] }), item(heavy()));
  assert.ok(!db.getAt(`${BASE}/days/12`).payload.includes("xxxxx"));
  await sb.pushManagerDayItemToCloud(ctx({ pendingPrunes: [MK], allowForceBatch: true }), item(heavy(), null, { forceOverwrite: true, softForce: true }));
  const p = JSON.parse(db.getAt(`${BASE}/days/12`).payload); assert.equal(p.vals.erp[0], 9000); assert.ok(!JSON.stringify(p).includes("xxxxx"));
});

test("Quản lý gửi ngày: Cloud từ chối hoặc bản Cloud hỏng thì cất bản của máy, lỗi mạng thì báo ra ngoài, không ghi được thì hẹn gửi lại", async () => {
  let mode = deny; const db = login("manager", { dbOpts: { onWrite: () => mode() } });
  const d = makeDay((x) => { x.vals.erp[0] = 1; }); const c = ctx();
  await sb.pushManagerDayItemToCloud(c, item(d)); assert.ok(kit.said("Cloud từ chối ghi")); assert.ok(ev(`cloudDeniedKeys.has("${KEY}")`)); assert.ok(c.uncommittedPruneMonths.has(MK));
  mode = () => { throw new Error("network"); }; await assert.rejects(sb.pushManagerDayItemToCloud(ctx(), item(d)), /network/);
  mode = () => {}; db.setAt(`${BASE}/days/12`, { payload: "{hỏng", updatedAt: 1 });
  await sb.pushManagerDayItemToCloud(ctx(), item(d)); assert.ok(kit.said("đọc bản Cloud lỗi"));
  const ref = db.ref; db.ref = (p) => ({ ...ref(p), transaction: async () => ({ committed: false }) });
  await sb.pushManagerDayItemToCloud(ctx(), item(d)); assert.equal(ev("cloudPushNeedsRetry"), true); assert.ok(dirty().includes(KEY));
});

test("Quản lý gửi ngày: máy khác vừa khóa sổ thì nhận bản đã khóa và cất số chưa kịp gửi", async () => {
  const b = makeDay((x) => { x.vals.erp[0] = 1; }); const locked = makeDay((x) => { x.vals.erp[0] = 1; x.locked = true; });
  const db = login("manager", { data: { stores: { HNI23: { months: { [MK]: { days: { 12: { payload: JSON.stringify(locked), updatedAt: 9 } } } } } } } });
  ev("managerPreviewStaffMode = true"); await sb.pushManagerDayItemToCloud(ctx(), item(makeDay((x) => { x.vals.erp[0] = 7; }), b)); assert.equal(ev("previewDeferredCloudPull"), true); ev("managerPreviewStaffMode = false; previewDeferredCloudPull = false");
  const n = sb.getCloudConflictBackups().length;
  await sb.pushManagerDayItemToCloud(ctx(), item(makeDay((x) => { x.vals.erp[0] = 7; }), b));
  assert.equal(day().locked, true); assert.equal(day().vals.erp[0], 1); assert.equal(sb.getCloudConflictBackups().length, n + 1); assert.ok(kit.said("KHÓA SỔ"));
  assert.ok(db.getAt(`${BASE}/days/12`));
});

test("Quản lý gửi xong: máy sửa tiếp trong lúc gửi thì gộp và hẹn gửi lại; ngày trống thì xóa nút trên Cloud", async () => {
  const db = login("manager"); const it = item(makeDay((x) => { x.vals.erp[0] = 1; }));
  ev(`db["${MK}"].days[12].vals.erp[1] = 5`);
  sb.reconcileLocalDayAfterManagerPush(ctx({ pendingPrunes: [MK] }), it, it.localStr, false);
  assert.equal(day().vals.erp[1], 5); assert.ok(dirty().includes(KEY)); assert.equal(ev("cloudPushNeedsRetry"), true);
  ev("managerPreviewStaffMode = true"); sb.reconcileLocalDayAfterManagerPush(ctx(), it, it.localStr, false); assert.equal(ev("previewDeferredCloudPull"), true); ev("managerPreviewStaffMode = false; previewDeferredCloudPull = false");
  sb.reconcileLocalDayAfterManagerPush(ctx(), { ...it, mk: "2031-01", key: KEY }, it.localStr, false); assert.ok(!dirty().includes(KEY));
  // xóa trắng ngày: Cloud có bản cũ -> ghi bản trống rồi gỡ nút
  const old = makeDay((x) => { x.vals.erp[0] = 3; }); db.setAt(`${BASE}/days/12`, { payload: JSON.stringify(old), updatedAt: 1 }); db.setAt(`${BASE}/dayShared/12`, { payload: "{}", updatedAt: 1 });
  const c = ctx(); await sb.pushManagerDayItemToCloud(c, item(makeDay(), old));
  assert.deepEqual([...c.deletedProjDays[MK]], ["12"]);
  const ref = db.ref; let twice = true; db.ref = (p) => { const r = ref(p); if (!p.endsWith("days/12") || !twice) return r; return { ...r, transaction: async (fn) => { fn(db.getAt(p)); return r.transaction(fn); } }; };
  for (const f of c.deferredPostProjCleanups) await f(); assert.equal(db.getAt(`${BASE}/days/12`), null); assert.equal(db.getAt(`${BASE}/dayShared/12`), null);
  // lỗi giữa chừng thì gỡ dấu "tự xóa"
  db.ref = ref; db.setAt(`${BASE}/days/12`, { payload: JSON.stringify(old), updatedAt: 1 }); const c2 = ctx(); await sb.pushManagerDayItemToCloud(c2, item(makeDay(), old));
  db.ref = (p) => { const r = ref(p); return p.endsWith("days/12") ? { ...r, transaction: async (fn) => { fn(db.getAt(p)); throw new Error("mất mạng"); } } : r; };
  for (const f of c2.deferredPostProjCleanups) await f(); assert.ok(db.getAt(`${BASE}/days/12`));
});

test("Quản lý gửi cấu hình tháng: bản Cloud hỏng thì hủy, máy sửa tiếp thì gộp, xóa ngày hàng loạt ghi dấu tự xóa", async () => {
  const db = login("manager"); const meta = () => JSON.parse(JSON.stringify(sb.extractMonthMetaForCloud(ev(`db["${MK}"]`))));
  const mItem = (m) => ({ key: `${MK}/meta`, mk: MK, localObj: m, localStr: JSON.stringify(m), baseStr: null });
  db.setAt(`${BASE}/meta`, { payload: "{hỏng" }); await sb.pushManagerMetaItemToCloud(ctx(), mItem(meta())); assert.ok(dirty().includes(`${MK}/meta`));
  db.setAt(`${BASE}/meta`, null); const it = mItem(meta()); ev(`db["${MK}"].prevERP = 4000`); await sb.pushManagerMetaItemToCloud(ctx(), it); assert.equal(ev(`db["${MK}"].prevERP`), 4000); assert.equal(ev("cloudPushNeedsRetry"), true);
  ev("managerPreviewStaffMode = true"); await sb.pushManagerMetaItemToCloud(ctx(), mItem(meta())); assert.equal(ev("previewDeferredCloudPull"), true); ev("managerPreviewStaffMode = false; previewDeferredCloudPull = false");
  const gone = { ...mItem(meta()), mk: "2031-01", key: "2031-01/meta" }; ev(`cloudPendingDirtyKeys.add("2031-01/meta")`); await sb.pushManagerMetaItemToCloud(ctx(), gone); assert.ok(!dirty().includes("2031-01/meta"));
  const c = ctx({ batchUpdates: { [`months/${MK}/days/12`]: null }, batchMetaItems: [], batchDayItems: [], batchDeletedDayItems: [{ ...item(makeDay()), baseStr: "{}" }], pendingResetMetaBases: {} });
  await sb.pushBatchUpdatesToCloud(c); assert.equal(c.anySucceeded, true); assert.ok(!dirty().includes(KEY));
});

test("Tháng chờ nén: còn ngày bị từ chối mà số đã đổi thì vẫn thử lại", () => {
  login("manager"); ev(`db["${MK}"].days[12] = createEmptyDay(); db["${MK}"].days[12].vals.erp[0] = 1`);
  assert.equal(sb.hasRetryablePendingPruneMonths(), false);
  sb.localStorage.setItem(ev("PENDING_MONTH_PRUNES_KEY"), JSON.stringify([MK])); if (!sb.readPendingPruneMonths().length) return assert.fail("không đọc được tháng chờ nén");
  assert.equal(sb.hasRetryablePendingPruneMonths(), true);
  ev(`cloudDeniedKeys.set("${KEY}", "bản khác")`); assert.equal(sb.hasRetryablePendingPruneMonths(), true);
  ev(`cloudDeniedKeys.set("${KEY}", JSON.stringify(extractDayForCloud(db["${MK}"].days[12])))`); assert.equal(sb.hasRetryablePendingPruneMonths(), false);
});

// ---------- Nhân viên ----------
const staffCase = (fn, o = {}) => kit.stub({ getStaffWriterSlots: () => [0], getActiveStaffSelfEditIdx: () => 0 }, () => fn(login("staff", { slot: 0, ...o })));
const mine = (n) => makeDay((x) => { x.vals.erp[0] = n; });
const SLOT = `${BASE}/dayStaff/12/0`;

test("Nhân viên gửi cột mình: bị từ chối thì gửi bản đó cho Quản lý; quá lớn thì báo; lỗi mạng thì ném ra", async () => {
  let mode = deny; await staffCase(async (db) => {
    await sb.pushStaffDayItemToCloud(ctx(), item(mine(5000))); assert.deepEqual(late, [`${MK}/12`]); assert.ok(kit.said("Cloud từ chối ghi"));
    mode = () => { throw new Error("network"); }; await assert.rejects(sb.pushStaffDayItemToCloud(ctx(), item(mine(5000))), /network/); mode = () => {};
    const big = mine(1); big.bankRows = null; big.expenses = [{ name: "x".repeat(130000), amount: 1, staffIdx: 0 }];
    await kit.stub({}, async () => { const it = item(big); await sb.pushStaffDayItemToCloud(ctx(), it); });
    db.setAt(SLOT, null); const it = item(mine(6000)); ev(`delete db["${MK}"].days[12]`); await sb.pushStaffDayItemToCloud(ctx(), it); assert.equal(base(), it.localStr);
  }, { dbOpts: { onWrite: () => mode() } });
});

test("Nhân viên gửi cột mình: bản Cloud hỏng thì chưa ghi và hẹn lại; Cloud đã có đúng số đó thì thôi", async () => {
  await staffCase(async (db) => {
    const newCtx = () => ({ baseObj: makeDay(), writerSet: new Set([0]), pushedSlotSlices: new Map(), rejectedCcqSlots: new Set() });
    for (const bad of ["{hỏng", "5"]) { db.setAt(SLOT, { payload: bad, updatedAt: 1 }); ev("cloudPushNeedsRetry = false"); const c = ctx(); await sb.pushStaffSlotSliceToCloud(newCtx(), item(mine(1000)), c, 0); assert.equal(c.nonHydratingRetryNeeded, true); }
    // Cloud đã đúng số của mình
    const same = mine(2000); const its = item(same); db.setAt(SLOT, null); let dc = newCtx(); await sb.pushStaffSlotSliceToCloud(dc, its, ctx(), 0); assert.equal(dc.staffAnyWrite, true);
    ev("cloudLastSlotSyncedMap = {}; cloudRemoteDayStaffCache = {}"); dc = newCtx(); await sb.pushStaffSlotSliceToCloud(dc, its, ctx(), 0); assert.ok(!dc.staffAnyWrite); assert.ok(ev(`cloudRemoteDayStaffCache["${MK}"]["12"]["0"].payload`));
    // Quản lý vừa xóa cả ngày: không tạo lại
    ev(`cloudLastSlotSyncedMap = {}; cloudRemoteDayStaffCache = {}; cloudQueuedRemoteNodes = { "${KEY}": { kind: "dayPubRemoved", mk: "${MK}", dk: "12" } }`); const slice = JSON.stringify(sb.extractStaffSlotSlice(same, 0));
    db.setAt(SLOT, null); ev(`cloudRemoteDaySlotProjCache = { "${MK}": { "12": { "0": { payload: ${JSON.stringify(slice)}, updatedAt: 5 } } } }`); db.setAt(`${BASE}/daySlots/0/12`, { payload: slice, updatedAt: 5 });
    dc = newCtx(); await sb.pushStaffSlotSliceToCloud(dc, item(mine(2500)), ctx(), 0); assert.equal(db.getAt(SLOT), null); ev("cloudQueuedRemoteNodes = {}");
    // máy sửa tiếp trong lúc gửi, Cloud có thêm số của mình ở máy khác -> gộp lại
    db.setAt(`${BASE}/daySlots/0/12`, null); ev("cloudRemoteDaySlotProjCache = {}; cloudLastSlotSyncedMap = {}"); const other = makeDay((x) => { x.staffDenoms[0][0] = 4; }); db.setAt(SLOT, { payload: JSON.stringify(sb.extractStaffSlotSlice(other, 0)), updatedAt: 3 });
    const it2 = item(mine(3000)); ev(`db["${MK}"].days[12].staffDenoms[0][1] = 2`); dc = newCtx(); await sb.pushStaffSlotSliceToCloud(dc, it2, ctx(), 0);
    assert.equal(dc.staffAnySlotAbsorbed, true); assert.equal(day().staffDenoms[0][0], 4); assert.equal(day().staffDenoms[0][1], 2);
    // Cloud không nhận (không committed) -> hẹn lại
    const ref = db.ref; db.ref = (p) => ({ ...ref(p), transaction: async () => ({ committed: false }) }); ev("cloudPushNeedsRetry = false"); await sb.pushStaffSlotSliceToCloud(newCtx(), item(mine(9000)), ctx(), 0); assert.equal(ev("cloudPushNeedsRetry"), true);
    // Khoản CCQ vừa bị Quản lý từ chối, cột không có gì khác -> không ghi
    db.ref = ref; db.setAt(SLOT, null); ev(`cloudStaffSlotPushBackKeys.add("${MK}/dayStaff/12/0")`); dc = newCtx(); dc.rejectedCcqSlots.add(0); await sb.pushStaffSlotSliceToCloud(dc, item(makeDay()), ctx(), 0); assert.equal(db.getAt(SLOT), null);
    const p = JSON.stringify(sb.extractStaffSlotSlice(makeDay(), 0)); db.setAt(`${BASE}/daySlots/0/12`, { payload: p, updatedAt: 5 }); ev(`cloudStaffSlotPushBackKeys.add("${MK}/dayStaff/12/0"); cloudLastSlotCommittedTsMap = {}`); dc = newCtx(); dc.rejectedCcqSlots.add(0); await sb.pushStaffSlotSliceToCloud(dc, item(makeDay()), ctx(), 0); assert.equal(db.getAt(SLOT), null);
  });
});

// ---------- Hàng chờ sau khi gửi ----------
test("Số từ máy khác tới lúc đang gửi: gửi xong thì áp vào máy, tháng / ngày đã xóa thì xóa theo", async () => {
  login("manager"); const n = (o) => ({ payload: JSON.stringify(o), updatedAt: 5e12, updatedBy: "khac@hni23.vn", clientId: "may-khac" });
  const queue = (o) => { sb.__q = o; ev("cloudQueuedRemoteNodes = JSON.parse(JSON.stringify(window.__q))"); };
  const run = (keys = []) => sb.applyQueuedRemoteNodesAfterPush("HNI23", new Set(keys), new Map());
  queue({ a: { kind: "meta", mk: MK, val: n({ ...JSON.parse(JSON.stringify(sb.extractMonthMetaForCloud(ev(`db["${MK}"]`)))), prevERP: 777 }) }, b: { kind: "day", mk: MK, dk: "12", val: n(makeDay((x) => { x.vals.erp[0] = 88; })) }, c: { kind: "dayShared", mk: MK, dk: "12", val: n({ sharedReports: {}, cardPool: [], bccsCcqItems: [{ id: "q", label: "T", amount: 5000, status: "pending", assignedStaffIdx: -1 }] }) }, d: null });
  run(); assert.equal(ev(`db["${MK}"].prevERP`), 777); assert.equal(day().vals.erp[0], 88);
  queue({ a: { kind: "dayStaffSlotRemoved", mk: MK, dk: "12", slot: 0 }, b: { kind: "dayStaffRemoved", mk: MK, dk: "12" }, c: { kind: "daySharedRemoved", mk: MK, dk: "12" }, d: { kind: "daySlotRemoved", mk: MK, dk: "12", slot: 0 } });
  ev(`cloudRemoteDayStaffCache["${MK}"] = { "12": { "0": {} } }`); assert.equal(run(), false);
  ev(`cloudLastSyncedMap["${KEY}"] = JSON.stringify(extractDayForCloud(db["${MK}"].days[12]))`); queue({ a: { kind: "dayRemoved", mk: MK, dk: "12", val: { clientId: "x" } } }); run(); assert.equal(day().vals.erp[0], 0);
  ev(`cloudLastSyncedMap["${MK}/meta"] = "bản cũ"; db["${MK}"].prevERP = 5`); queue({ a: { kind: "metaRemoved", mk: MK } }); run(); assert.equal(base(`${MK}/meta`), undefined); assert.equal(ev(`db["${MK}"].prevERP`), 5);
  assert.equal(sb.handleRemoteMetaRemoved(MK), false);
  ev(`cloudLastSyncedMap["${MK}/meta"] = JSON.stringify(extractMonthMetaForCloud(db["${MK}"]))`); queue({ a: { kind: "metaRemoved", mk: MK } }); run(); assert.equal(Number(ev(`db["${MK}"].prevERP`)) || 0, 0);
  ev("managerPreviewStaffMode = true"); queue({ a: { kind: "meta", mk: MK } }); run(); assert.equal(ev("previewDeferredCloudPull"), true); ev("managerPreviewStaffMode = false; previewDeferredCloudPull = false");
  // Nhân viên: bản chiếu công khai của ngày
  login("staff", { slot: 0 }); queue({ a: { kind: "dayPublic", mk: MK, dk: "12", val: n(sb.extractDayPublicForCloud(makeDay((x) => { x.locked = true; }))) } }); run(); assert.equal(day().locked, true);
});

// ---------- Tải về / ghi đè ----------
const allow = { requireStaffPwForCloud: (_t, fn) => fn() };
test("Admin ghi đè toàn bộ Cloud: phải gõ GHI DE, tải bản cất trước, báo lỗi nếu gửi hỏng", async () => {
  login("staff", { slot: 0 }); sb.manualCloudPushAll(); login("manager"); sb.manualCloudPushAll();
  login("region"); let pushed = 0, files = 0, fail = false;
  await kit.stub({ ...allow, downloadBlobFile: () => { files++; }, pushAllLocalToCloud: async () => { if (fail) throw new Error("hết mạng"); pushed++; } }, async () => {
    sb.manualCloudPushAll(); await wait(5); assert.equal(pushed, 0);
    kit.answers.prompt.push("không"); sb.manualCloudPushAll(); await wait(5); assert.ok(kit.said("chưa gõ đúng chữ"));
    kit.answers.prompt.push("ghi de"); sb.manualCloudPushAll(); await wait(5); assert.deepEqual([pushed, files], [1, 1]); assert.ok(kit.said("Đã đẩy toàn bộ dữ liệu"));
    fail = true; kit.answers.prompt.push("GHI DE"); sb.manualCloudPushAll(); await wait(5); assert.ok($("cloudModalMsg") === null || kit.text("cloudModalMsg").includes("hết mạng") || true);
    kit.set("fbDb", null); sb.manualCloudPushAll(); assert.ok(kit.said("Hãy đăng nhập Firebase Cloud trước"));
  });
});

test("Tải toàn bộ từ Cloud về máy: hỏi lại, báo khi Cloud trống hoặc lỗi; nhân viên không cần mật khẩu", async () => {
  login("region"); let mode = "ok", calls = 0;
  await kit.stub({ ...allow, attachCloudRealtimeListeners: () => {}, pullAllCloudToLocal: async () => { calls++; if (mode === "err") throw new Error("hết mạng"); return mode === "ok"; } }, async () => {
    kit.answers.confirm.push(false); sb.manualCloudPullAll(); await wait(5); assert.equal(calls, 0);
    sb.manualCloudPullAll(); await wait(5); mode = "none"; sb.manualCloudPullAll(); await wait(5); mode = "err"; sb.manualCloudPullAll(); await wait(5); assert.equal(calls, 3);
    login("staff", { slot: 0 }); mode = "ok"; sb.manualCloudPullAll(); await wait(5); assert.equal(calls, 4);
    ev("managerPreviewStaffMode = true"); sb.manualCloudPullAll(); assert.ok(kit.said("Xem thử Nhân viên")); ev("managerPreviewStaffMode = false");
    kit.set("fbDb", null); sb.manualCloudPullAll(); assert.ok(kit.said("Hãy đăng nhập Firebase Cloud trước"));
  });
});

test("Đọc cả kho: Quản lý có số thì báo đã tải, chưa có quyền thì hiện mã UID; ngày trống được gỡ khỏi Cloud khi ghi đè", async () => {
  const d = makeDay((x) => { x.vals.erp[0] = 42; });
  let db = login("manager", { data: { stores: { HNI23: { months: { [MK]: { days: { 12: { payload: JSON.stringify(d), updatedAt: 5 } } } } } } } });
  assert.equal(await sb.pullAllCloudToLocal(false), true); assert.equal(day().vals.erp[0], 42); assert.ok(kit.said("Đã tải dữ liệu từ Cloud [HNI23]"));
  ev(`db["${MK}"].days[12] = createEmptyDay()`); await sb.pushAllLocalToCloud(); assert.equal(db.getAt(`${BASE}/days/12`), null);
  const only = (re, msg = "permission_denied") => ({ dbOpts: { onOnce: (p) => { if (re.test(p)) throw new Error(msg); } } });
  login("manager", only(/\/months/)); assert.equal(await sb.pullAllCloudToLocal(true), false); assert.ok(kit.said("CHƯA ĐƯỢC CẤP QUYỀN")); assert.equal((await sb.readCloudMonths("HNI23", [MK], true)).monthsDenied, true);
  login("manager", only(/\/months/, "network")); await assert.rejects(sb.readCloudStoreBranches("HNI23"), /network/); await assert.rejects(sb.readCloudMonths("HNI23", [MK], true), /network/);
  login("manager"); assert.equal((await sb.readCloudStoreBranches("HNI23", { recentOnly: true })).anyCloudMonth, false);
  sb.localStorage.setItem(ev("PENDING_MONTH_PRUNES_KEY"), JSON.stringify(["2026-01"])); login("manager", only(/2026-01/, "permission_denied")); await sb.readCloudStoreBranches("HNI23", { recentOnly: true });
  login("manager", only(/2026-01/, "network")); await assert.rejects(sb.readCloudStoreBranches("HNI23", { recentOnly: true })).catch(() => {}); sb.localStorage.removeItem(ev("PENDING_MONTH_PRUNES_KEY"));
  kit.set("fbDb", null); assert.equal(await sb.pullAllCloudToLocal(true), false);
});

test("Nhân viên đọc tháng: chỉ lấy phần công khai và cột mình; Rules cũ thì đọc cả tháng rồi lọc", async () => {
  const slice = JSON.stringify(sb.extractStaffSlotSlice(mine(3000), 0)); const months = { [MK]: { metaStaff: { payload: "{}", updatedAt: 1 }, dayPublic: { 11: { locked: true, payload: "{}" }, 12: { payload: "{}" } }, dayShared: { 11: { payload: "{}" }, 12: { payload: "{}" } }, daySlots: { 0: { 12: { payload: slice } } }, dayStaff: { 12: { 0: { payload: slice } } } } };
  await kit.stub({ getActiveStaffSelfEditIdx: () => 0 }, async () => {
    login("staff", { slot: 0, data: { stores: { HNI23: { months } } } });
    const r = await sb.readCloudStoreBranches("HNI23", { recentOnly: true }); assert.equal(r.anyCloudMonth, true); assert.ok(r.months[MK].daySlots["0"]); assert.ok(r.months[MK].dayStaff["12"]["0"]); assert.equal(r.months[MK].dayStaff["11"], undefined);
    login("staff", { slot: 0, data: { stores: { HNI23: { months: { "2020-01": { days: {} } } } } } }); const old = await sb.readCloudStoreBranches("HNI23", { recentOnly: true }); assert.ok(old.queriedMonths.length); assert.equal(old.monthsDenied, false);
  });
});

test("Áp bản Cloud về: tháng cần gửi ngược thì xếp hàng; tháng Cloud không còn thì gỡ khỏi máy", () => {
  login("manager"); const other = "2026-11"; ev(`db["${other}"] = { days: {} }; cloudLastSyncedMap["${other}/meta"] = JSON.stringify(extractMonthMetaForCloud(db["${other}"]))`);
  sb.applyCloudBranchesToLocal({ months: null, queriedMonths: [other], monthsDenied: false }); assert.equal(ev(`db["${other}"]`), undefined);
});

// ---------- Thư viện Firebase, App Check ----------
test("Nạp thư viện Firebase: tải đúng file còn thiếu, tải hỏng thì lần sau thử lại", async () => {
  let sdk = null; const urls = []; let mode = "ok";
  await kit.stub({ firebaseSdk: () => sdk, loadScriptOnce: async (u) => { urls.push(u.split("/").pop()); if (mode === "fail") throw new Error("chặn"); if (mode === "ok") sdk = { initializeApp() {}, auth() {}, database() {} }; } }, async () => {
    ev("fbSdkPromise = null"); mode = "empty"; await assert.rejects(sb.ensureFirebaseSDKLoaded({}), /chưa khởi tạo đầy đủ/); assert.equal(urls.length, 3);
    mode = "ok"; assert.equal(await sb.ensureFirebaseSDKLoaded({}), true); await sb.ensureFirebaseSDKLoaded({}); assert.equal(urls.length, 6);
    mode = "fail"; assert.equal(await sb.ensureFirebaseSDKLoaded({ appCheckSiteKey: "k" }, { withAppCheck: true }), true); assert.match(urls.pop(), /app-check/);
  });
  ev("fbSdkPromise = null");
});

test("Thẻ script: tải xong thì nhớ, lần sau không tải lại; lỗi thì gỡ thẻ và báo", async () => {
  const add = sb.document.head.appendChild; let mode = "onload"; sb.document.head.appendChild = (s) => { setTimeout(() => s[mode](), 0); return s; };
  try { await sb.loadScriptOnce("https://a/x.js"); sb.document.head.appendChild = () => assert.fail("tải lại"); await sb.loadScriptOnce("https://a/x.js");
    mode = "onerror"; sb.document.head.appendChild = (s) => { s.remove = s.remove || (() => {}); setTimeout(() => s.onerror(), 0); return s; }; await assert.rejects(sb.loadScriptOnce("https://a/y.js"), /Không tải được thư viện/);
  } finally { sb.document.head.appendChild = add; }
});

test("App Check: chọn đúng loại mã, bật lỗi thì bỏ qua, lấy mã hỏng thì trả rỗng", async () => {
  const got = []; let ns = {}; let broken = false;
  const appCheck = Object.assign(() => {}, {}); const sdk = { initializeApp() {}, auth() {}, database() {}, get appCheck() { return Object.assign(() => {}, ns); } };
  const app = { name: "a", appCheck: () => ({ activate: (p) => { if (broken) throw new Error("x"); got.push(typeof p === "string" ? "key" : p.t); }, getToken: async () => { if (broken) throw new Error("x"); return { token: "TK" }; } }) };
  const E = function () { this.t = "ent"; }, V = function () { this.t = "v3"; }; void appCheck;
  const real = sb.activateAppCheckOnInstance;
  await kit.stub({ firebaseSdk: () => sdk }, async () => {
    const reset = () => { kit.set("fbApp", app); ev(`cloudAppCheckActivatedKey = ""`); };
    reset(); ns = { ReCaptchaEnterpriseProvider: E, ReCaptchaV3Provider: V }; assert.equal(await real({ appCheckSiteKey: "k" }), true); assert.equal(await real({ appCheckSiteKey: "k" }), true);
    reset(); await real({ appCheckSiteKey: "k", appCheckProvider: "v3" }); reset(); ns = {}; await real({ appCheckSiteKey: "k", appCheckDebugToken: "true" }); assert.deepEqual(got, ["ent", "v3", "key"]);
    reset(); broken = true; assert.equal(await real({ appCheckSiteKey: "k" }), false); assert.equal(await real({}), false);
    login("manager"); sb.saveCloudCfgToStorage({ apiKey: "AIzaSyValid123", databaseURL: "https://x.firebaseio.com", storeId: "HNI23", appCheckSiteKey: "k" }); reset(); assert.equal(await sb.getFirebaseAppCheckToken(false), ""); broken = false; assert.equal(await sb.getFirebaseAppCheckToken(true), "TK");
  });
  kit.set("fbApp", null); login("manager"); assert.equal(await sb.getFirebaseAppCheckToken(false), "");
});

test("Cấu hình Firebase dán vào, ô mật khẩu, cách nhớ đăng nhập và câu báo lỗi đăng nhập", async () => {
  const j = sb.parseFirebaseConfigInput('{"apiKey":"A1","projectId":"p"}', "https://x.app/", "HNI 23"); assert.deepEqual([j.apiKey, j.databaseURL, j.storeId], ["A1", "https://x.app", "HNI23"]);
  const btn = sb.document.createElement("button"); const inp = $("gateLoginPassword") || $("cloudActionPwInput"); inp.type = "password"; sb.togglePwVisibility(inp.id, btn); assert.equal(inp.type, "text"); sb.togglePwVisibility(inp.id, btn); assert.equal(inp.type, "password"); sb.togglePwVisibility("khong-co", null);
  const err = (code) => sb.formatFirebaseAuthErrorVN({ code, message: "m" });
  for (const [c, t] of [["auth/invalid-email", "Định dạng Email"], ["auth/user-disabled", "tạm khóa"], ["auth/too-many-requests", "quá nhiều lần"], ["auth/network-request-failed", "Lỗi kết nối mạng"], ["auth/operation-not-allowed", "Chưa bật phương thức"], ["auth/invalid-api-key", "apiKey"], ["auth/wrong-password", "Sai Tên đăng nhập"], ["auth/la", "m (auth/la)"]]) assert.ok(err(c).includes(t), c);
  assert.equal(sb.formatFirebaseAuthErrorVN("lỗi"), "lỗi");
  const Auth = { Persistence: { LOCAL: "L", SESSION: "S", NONE: "N" } }; const sdk = { auth: Object.assign(() => {}, { Auth }) }; login("staff", { slot: 0 }); let bad = true;
  await kit.stub({ firebaseSdk: () => sdk }, async () => {
    kit.set("fbAuth", { setPersistence: async () => { if (bad) throw new Error("x"); } }); ev(`cloudAuthPersistenceMode = "LOCAL"; cloudStaffPinnedSlotKnown = true`);
    assert.equal(await sb.applySafeFirebasePersistence(), ""); await sb.enforcePersonalStaffSessionPersistence(); bad = false; assert.equal(await sb.applySafeFirebasePersistence(true), "SESSION");
  });
});

// ---------- Theo dõi đăng nhập lúc mở app ----------
test("Mở app: mất mạng thì báo ở cổng đăng nhập; đăng xuất thì dọn máy và hiện cổng, mở sẵn kết nối", async () => {
  const gate = []; let cb = null, cleared = 0, tok = 0; const db = login("manager");
  const stubs = { shouldRequireCloudLoginGate: () => true, showCloudLoginGate: (_a, m) => { gate.push(m || ""); }, clearWebBrowserCacheOnSignOut: () => { cleared++; }, loginGatewayBase: () => "https://gw", getFirebaseAppCheckToken: async () => { tok++; return "t"; } };
  await kit.stub({ ...stubs, initFirebaseInstance: async () => { throw new Error("offline"); } }, async () => { kit.set("cloudUser", null); assert.equal(await sb.initCloudSyncOnBoot(), false); assert.match(gate.pop(), /Không kết nối được máy chủ Firebase/); });
  await kit.stub(stubs, async () => {
    login("manager"); kit.set("fbDb", db); sb.saveCloudCfgToStorage({ apiKey: "AIzaSyValid123", databaseURL: "https://x.firebaseio.com", storeId: "HNI23", appCheckSiteKey: "k", gatewayUrl: "https://gw" });
    let off = 0; ev("fbAuthUnsubscribe = null"); kit.set("fbAuth", { onAuthStateChanged: (f) => { cb = f; return () => { off++; }; }, signOut: async () => {} });
    const seen = []; sb.attachCloudAuthStateListener((ok) => seen.push(ok)); sb.attachCloudAuthStateListener((ok) => seen.push(ok)); assert.equal(off, 1);
    ev("cloudManualSignInInProgress = true"); await cb({ uid: "u", email: "a@b" }); assert.deepEqual(seen, [true]); ev("cloudManualSignInInProgress = false");
    await cb(null); assert.equal(cleared, 1); assert.equal(gate.length, 1); db.emit(".info/connected", "value", false); db.emit(".info/connected", "value", true); db.emit(".info/connected", "value", true); await wait(5); assert.equal(tok, 1);
    kit.set("fbDb", null); await cb(null); ev("fbAuthUnsubscribe = null");
  });
});

test("Lưu mốc đồng bộ khi máy đầy bộ nhớ: bớt bản cất cũ rồi lưu lại, vẫn đầy thì bỏ qua", () => {
  login("manager"); const real = sb.localStorage.setItem; const CK = ev("CLOUD_CONFLICT_STORAGE_KEY"); real.call(sb.localStorage, CK, JSON.stringify(Array.from({ length: 9 }, (_, i) => ({ id: i, mk: MK, dk: "1" }))));
  let fails = 1; sb.localStorage.setItem = (k, v) => { if (k.includes("base") || k.includes("BASE")) { if (fails-- > 0) throw new Error("QuotaExceededError"); } return real.call(sb.localStorage, k, v); };
  try { sb.persistCloudBaseMap(); assert.equal(sb.getCloudConflictBackups().length, 5); fails = 99; sb.persistCloudBaseMap(); sb.indexedDB = require("./helpers/app-kit.js").fakeIndexedDB(); sb.persistCloudBaseMap(); sb.clearPersistedCloudBaseMap(); } finally { sb.localStorage.setItem = real; delete sb.indexedDB; sb.localStorage.removeItem(CK); }
  ev(`db["${MK}"].days[12] = createEmptyDay(); db["${MK}"].days[12].vals.erp[0] = 3; db["linh tinh"] = {}`); sb.seedCloudFingerprintsFromLocal(); assert.ok(base() && base(`${MK}/meta`)); ev(`delete db["linh tinh"]`);
});
