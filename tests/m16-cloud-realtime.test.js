"use strict";
// V23.2: nhận số từ máy khác theo thời gian thực (Quản lý và Nhân viên), gộp với số đang sửa trên máy, hàng chờ khi đang gửi, bản chiếu cho Nhân viên.
// @seams emitSignal, scheduleSafeRemoteUIRefresh, sendLateSubmitToCloud, syncActiveStaffSlotFromCloud, firebaseSdk, ensureFirebaseSDKLoaded, activateAppCheckOnInstance, skipFirebaseAuthPopupFrame
const test = require("node:test");
const assert = require("node:assert/strict");
const { makeKit } = require("./helpers/app-kit.js");

const kit = makeKit();
const { sb, ev, wait } = kit;
const signals = [];
const realEmit = sb.emitSignal;
sb.emitSignal = (name, ...a) => { signals.push(name); return name === "cloudPushNow" || name === "cloudPushSoon" || name === "cloudMonthNeeded" ? Promise.resolve(true) : realEmit(name, ...a); };
const realSync = sb.syncActiveStaffSlotFromCloud;
const late = []; sb.sendLateSubmitToCloud = (mk, dk) => { late.push(`${mk}/${dk}`); };
sb.scheduleSafeRemoteUIRefresh = () => {};
test.after(() => { sb.detachCloudListeners(); kit.done(); });

const MK = "2026-12", BASE = `stores/HNI23/months/${MK}`;
const day = (n) => ev(`db["${MK}"].days[${n}]`);
/** Một ngày sạch với vài ô có số. */
const makeDay = (fn) => { const d = JSON.parse(JSON.stringify(ev("createEmptyDay()"))); fn(d); return sb.extractDayForCloud(d); };
let ts = 1000;
const node = (obj, over) => ({ payload: JSON.stringify(obj), updatedAt: ++ts, updatedBy: "khac@hni23.vn", clientId: "may-khac", ...over });
const slotNode = (d, s, over) => node(sb.extractStaffSlotSlice(d, s), { slotMergedAt: ++ts, ...over });
const pubNode = (d, over) => node(sb.extractDayPublicForCloud(d), over);

function login(role, opts) {
  sb.detachCloudListeners();
  ev(`cloudLastSyncedMap = {}; cloudLastSlotSyncedMap = {}; cloudLastSharedSyncedMap = {}; cloudRemoteDayStaffCache = {}; cloudRemoteDaySharedCache = {}; cloudRemoteDayPublicCache = {}; cloudRemoteDaySlotProjCache = {}; cloudQueuedRemoteNodes = {}; cloudInFlightKeys.clear(); cloudPendingDirtyKeys.clear(); cloudForceOverwriteKeys.clear(); cloudStaffSlotPushBackKeys.clear(); cloudLoadedMonths.clear(); cloudProjWriteCache.clear(); managerPreviewStaffMode = false; previewDeferredCloudPull = false; cloudBootBranchesChecked = true;`);
  signals.length = 0; late.length = 0;
  return kit.login(role, opts).mock;
}
test.beforeEach(() => kit.reset());

test("Quản lý nhận số từ máy khác: ngày, cấu hình tháng, cột NV, báo cáo dùng chung", () => {
  const db = login("manager");
  sb.attachCloudRealtimeListeners();
  db.emit(".info/serverTimeOffset", "value", 1500); assert.equal(ev("cloudServerTimeOffsetMs"), 1500); db.emit(".info/serverTimeOffset", "value", 0);
  db.emit(`${BASE}/days`, "child_added", node(makeDay((d) => { d.vals.erp[0] = 700000; })), 12);
  assert.equal(day(12).vals.erp[0], 700000); assert.ok(kit.said("Cập nhật trực tiếp Ngày 12/12"));
  db.emit(`${BASE}/dayStaff`, "child_added", { 1: slotNode(makeDay((d) => { d.staffDenoms[1][0] = 3; }), 1) }, 12); assert.equal(day(12).staffDenoms[1][0], 3);
  db.emit(`${BASE}/dayShared`, "child_added", node({ sharedReports: {}, cardPool: [], bccsCcqItems: [{ id: "q1", label: "Trang", amount: 25000, status: "pending", assignedStaffIdx: -1 }] }), 12);
  const meta = JSON.parse(JSON.stringify(sb.extractMonthMetaForCloud(ev(`db["${MK}"]`)))); meta.prevERP = 9000;
  db.emit(`${BASE}/meta`, "value", node(meta)); assert.equal(ev(`db["${MK}"].prevERP`), 9000);
  // Của chính máy này gửi thì bỏ qua
  const me = ev("CLOUD_CLIENT_ID");
  db.emit(`${BASE}/days`, "child_changed", node(makeDay((d) => { d.vals.erp[0] = 1; }), { clientId: me }), 12); db.emit(`${BASE}/meta`, "value", node({ prevERP: 1 }, { clientId: me })); assert.equal(day(12).vals.erp[0], 700000);
  db.emit(`${BASE}/dayStaff`, "child_removed", null, 12); db.emit(`${BASE}/dayShared`, "child_removed", null, 12);
  assert.equal(ev(`(cloudRemoteDayStaffCache["${MK}"] || {})["12"]`), undefined);
  db.emit(`${BASE}/days`, "child_removed", { clientId: "x" }, 12); assert.ok(kit.said("Xóa Ngày 12/12"));
});

test("Đang gửi dở một ngày thì số tới sau xếp hàng chờ, không đè số đang gửi", () => {
  const db = login("manager"); sb.attachCloudRealtimeListeners();
  ev(`cloudInFlightKeys.add("${MK}/day/12"); cloudInFlightKeys.add("${MK}/meta");`);
  const d = makeDay((x) => { x.vals.erp[0] = 5; });
  const kinds = () => ev("Object.values(cloudQueuedRemoteNodes).map((x) => x.kind)").slice().sort();
  db.emit(`${BASE}/days`, "child_added", node(d), 12); db.emit(`${BASE}/dayStaff`, "child_added", { 0: slotNode(d, 0) }, 12); db.emit(`${BASE}/dayShared`, "child_added", node({}), 12); db.emit(`${BASE}/meta`, "value", node({}));
  assert.deepEqual([...kinds()], ["day", "dayShared", "dayStaff", "meta"]);
  db.emit(`${BASE}/days`, "child_removed", null, 12); db.emit(`${BASE}/dayStaff`, "child_removed", null, 12); db.emit(`${BASE}/dayShared`, "child_removed", null, 12); db.emit(`${BASE}/meta`, "value", null);
  assert.deepEqual([...kinds()], ["dayRemoved", "daySharedRemoved", "dayStaffRemoved", "metaRemoved"]);
  assert.equal(day(12).vals.erp[0], 0);
  ev(`cloudInFlightKeys.clear(); cloudForceOverwriteKeys.add("${MK}/day/11")`);
  db.emit(`${BASE}/dayStaff`, "child_added", { 0: slotNode(d, 0) }, 11); assert.equal(day(11).vals.erp[0], 0, "ngày vừa xóa trắng không bị cột NV cũ chép ngược lại");
});

test("Đang xem thử chế độ Nhân viên: không nhận số ngay mà hẹn tải lại khi thoát", () => {
  const db = login("manager"); sb.attachCloudRealtimeListeners();
  const d = makeDay((x) => { x.vals.erp[0] = 5; });
  const fire = [["days", "child_added", node(d)], ["days", "child_removed", null], ["dayStaff", "child_added", { 0: slotNode(d, 0) }], ["dayStaff", "child_removed", null], ["dayShared", "child_added", node({})], ["dayShared", "child_removed", null], ["meta", "value", node({})]];
  for (const [b, e, v] of fire) { ev("managerPreviewStaffMode = true; previewDeferredCloudPull = false;"); db.emit(`${BASE}/${b}`, e, v, b === "meta" ? undefined : 12); assert.equal(ev("previewDeferredCloudPull"), true, `${b}/${e}`); }
  ev("cloudConnected = false; previewDeferredCloudPull = false"); db.emit(".info/connected", "value", true); assert.equal(ev("previewDeferredCloudPull"), true);
  db.emit("stores/HNI23/security", "value", node({})); ev("managerPreviewStaffMode = false"); assert.equal(day(12).vals.erp[0], 0);
});

test("Mất mạng rồi có lại: gửi ngay phần còn tồn; đổi tháng thì gửi nốt tháng cũ; có phiên bản mới thì biết", () => {
  const db = login("manager"); sb.attachCloudRealtimeListeners();
  db.emit(".info/connected", "value", false); assert.equal(ev("cloudConnected"), false);
  ev(`cloudPendingDirtyKeys.add("${MK}/day/12")`); signals.length = 0;
  db.emit(".info/connected", "value", true); assert.ok(signals.includes("cloudPushNow") && signals.includes("cloudReconnected"));
  db.emit("stores/HNI23/appVersion", "value", { version: "V99.0" }); assert.equal(ev("cloudRemoteVersionNotice"), "V99.0");
  signals.length = 0; ev("cloudSyncTimer = setTimeout(() => {}, 9999); currentMonth = 11;"); sb.ensureMonth(); sb.attachCloudRealtimeListeners();
  assert.ok(signals.includes("cloudPushNow")); assert.equal(ev("cloudActiveListenMonth"), "2026-11");
  db.emit("stores/HNI23/securityPublic", "value", { payload: "{hỏng", clientId: "x" }); assert.equal(ev("cloudApplyingRemote"), false);
  db.emit("stores/HNI23/securityPublic", "value", node({ managerEmails: ["ql@hni23.vn"] })); assert.ok(ev(`cloudLastSyncedMap["securityPublic"]`));
});

test("Quản lý sửa cùng ngày với máy khác: gộp theo ô, giữ số của cả hai; ngày khóa trên Cloud thì cất bản trên máy", () => {
  login("manager");
  const base = makeDay((d) => { d.vals.erp[0] = 100; });
  assert.equal(sb.applyRemoteDayNode(MK, "12", node(base)).changed, true);
  day(12).vals.erp[1] = 222;
  const r = sb.applyRemoteDayNode(MK, "12", node(makeDay((d) => { d.vals.erp[0] = 333; })));
  assert.deepEqual([day(12).vals.erp[0], day(12).vals.erp[1]], [333, 222]); assert.equal(r.needsPushBack, true);
  const before = sb.getCloudConflictBackups().length;
  day(12).vals.erp[2] = 444; sb.applyRemoteDayNode(MK, "12", node(makeDay((d) => { d.vals.erp[0] = 333; d.locked = true; })));
  assert.equal(day(12).vals.erp[2], 0); assert.equal(day(12).locked, true); assert.equal(sb.getCloudConflictBackups().length, before + 1);
  assert.equal(sb.applyRemoteDayNode(MK, "12", { payload: "{hỏng" }).changed, false); assert.equal(sb.applyRemoteDayNode(MK, "40", node(base)).changed, false);
});

test("Nhân viên nhận bản chiếu công khai: thấy số của mình, số đang nhập dở không mất, ngày khóa thì báo số gửi trễ", () => {
  const db = login("staff"); sb.syncActiveStaffSlotFromCloud = async () => true; sb.attachCloudRealtimeListeners();
  const base = makeDay((d) => { d.vals.bank[0] = 100; d.staffDenoms[0][0] = 1; });
  db.emit(`${BASE}/dayPublic`, "child_added", pubNode(base), 12);
  assert.equal(sb.applyRemoteDaySlotProjectionNode(MK, "12", 0, slotNode(base, 0)).changed, true); assert.equal(day(12).staffDenoms[0][0], 1);
  assert.equal(sb.applyRemoteDaySlotProjectionNode(MK, "12", 3, slotNode(base, 3)).changed, false, "cột của NV khác thì không áp");
  day(12).staffDenoms[0][1] = 5; // đang nhập dở
  db.emit(`${BASE}/dayPublic`, "child_changed", pubNode(makeDay((d) => { d.vals.bank[0] = 100; d.staffDenoms[0][0] = 1; d.note = "x"; })), 12);
  assert.equal(day(12).staffDenoms[0][1], 5);
  db.emit(`${BASE}/dayPublic`, "child_changed", pubNode(makeDay((d) => { d.locked = true; })), 12);
  assert.equal(day(12).locked, true); assert.deepEqual(late, [`${MK}/12`]);
  // cấu hình tháng, mã ERP không lộ cho NV
  const ms = sb.extractMonthMetaStaffForCloud(ev(`db["${MK}"]`)); const m2 = JSON.parse(JSON.stringify(ms)); m2.staff[1].name = "Lan Mới";
  db.emit(`${BASE}/metaStaff`, "value", node(m2)); assert.equal(ev(`db["${MK}"].staff[1].name`), "Lan Mới"); assert.equal(ev(`db["${MK}"].staff[1].erpCode`), "");
  db.emit(`${BASE}/metaStaff`, "value", node(m2, { clientId: ev("CLOUD_CLIENT_ID") })); db.emit(`${BASE}/metaStaff`, "value", null);
  assert.equal(sb.applyRemoteMetaStaffNode(MK, { payload: "{hỏng" }).changed, false); assert.equal(sb.applyRemoteDayPublicNode(MK, "12", { payload: "{hỏng" }).changed, false);
  ev(`cloudInFlightKeys.add("${MK}/day/11")`);
  db.emit(`${BASE}/dayPublic`, "child_added", pubNode(base), 11); db.emit(`${BASE}/dayShared`, "child_added", node({}), 11); assert.equal(ev(`cloudQueuedRemoteNodes["${MK}/day/11"].kind`), "dayPublic"); assert.equal(ev(`cloudQueuedRemoteNodes["${MK}/dayShared/11"].kind`), "dayShared");
  db.emit(`${BASE}/dayPublic`, "child_removed", null, 11); assert.equal(ev(`cloudQueuedRemoteNodes["${MK}/day/11"].kind`), "dayPubRemoved");
  ev("cloudInFlightKeys.clear(); managerPreviewStaffMode = true");
  for (const [b, e] of [["dayPublic", "child_added"], ["dayPublic", "child_removed"], ["dayShared", "child_added"], ["metaStaff", "value"]]) { ev("previewDeferredCloudPull = false"); db.emit(`${BASE}/${b}`, e, node(base), b === "metaStaff" ? undefined : 13); assert.equal(ev("previewDeferredCloudPull"), true); }
  ev("managerPreviewStaffMode = false");
});

test("Nhân viên mở app: tải cột của mình từ Cloud, rồi nghe tiếp; máy khác xóa hoặc sửa cột thì cập nhật", async () => {
  const d12 = makeDay((d) => { d.vals.bank[0] = 100; d.staffDenoms[0][0] = 2; }), d3 = makeDay((d) => { d.vals.bank[0] = 300; });
  const db = login("staff", { data: { stores: { HNI23: { months: { [MK]: { daySlots: { 0: { 12: slotNode(d12, 0), 3: slotNode(d3, 0) } }, dayStaff: { 12: { 0: slotNode(d12, 0) } }, dayPublic: { 12: pubNode(d12) } } } } } } });
  assert.equal(await realSync(MK, 0, { force: true }), true); assert.equal(day(12).staffDenoms[0][0], 2); assert.equal(day(3).vals.bank[0], 300);
  assert.equal(await realSync(MK, -1), false);
  await realSync(MK, 0, { force: true });
  const P = `${BASE}/dayStaff/12/0`, S = `${BASE}/daySlots/0`;
  db.emit(P, "value", slotNode(makeDay((d) => { d.vals.bank[0] = 100; d.staffDenoms[0][0] = 9; }), 0, { updatedAt: Date.now() })); assert.equal(day(12).staffDenoms[0][0], 9);
  db.emit(S, "child_changed", slotNode(makeDay((d) => { d.vals.bank[0] = 301; }), 0, { slotMergedAt: Date.now() }), 3); assert.equal(day(3).vals.bank[0], 301);
  ev(`cloudInFlightKeys.add("${MK}/day/12")`); db.emit(P, "value", null); assert.equal(ev(`cloudQueuedRemoteNodes["${MK}/dayStaff/12/0"].kind`), "dayStaffSlotRemoved"); db.emit(P, "value", slotNode(d12, 0)); assert.equal(ev(`cloudQueuedRemoteNodes["${MK}/dayStaff/12/0"].kind`), "dayStaff");
  db.emit(S, "child_changed", slotNode(d12, 0), 12); db.emit(S, "child_removed", null, 12); assert.equal(ev(`cloudQueuedRemoteNodes["${MK}/daySlots/0/12"].kind`), "daySlotRemoved");
  ev("cloudInFlightKeys.clear()"); db.emit(P, "value", null); db.emit(S, "child_removed", null, 12); assert.equal(ev(`(cloudRemoteDaySlotProjCache["${MK}"]["12"] || {})["0"]`), undefined);
  // Mạng lỗi: đánh dấu để tải lại sau
  const db2 = login("staff"); db2.ref = () => { throw new Error("mạng"); }; assert.equal(await realSync(MK, 0, { force: true }), false); assert.equal(ev("cloudStaffSlotNeedsHydration"), true);
});
test("Tải nguyên tháng: bản chiếu cho NV và bản đầy đủ cho Quản lý đều dựng đúng số", () => {
  login("staff");
  const d = makeDay((x) => { x.vals.bank[0] = 100; x.vals.bank[1] = 900; x.staffDenoms[0][0] = 2; });
  const raw = { meta: node(sb.extractMonthMetaForCloud(ev(`db["${MK}"]`))), days: { 12: node(d), 99: node(d), 13: { payload: "{hỏng" } }, dayStaff: { 12: { 0: slotNode(d, 0), 1: slotNode(d, 1) } } };
  const clean = sb.scrubLegacyMonthsForStaff({ [MK]: raw, sai: raw });
  assert.deepEqual(Object.keys(clean), [MK]); assert.deepEqual(Object.keys(clean[MK].dayStaff[12]), ["0"], "NV chỉ nhận cột của mình"); assert.equal(sb.scrubLegacyMonthsForStaff(null), null);
  const r = sb.applyRemoteMonthObject(MK, clean[MK]); assert.equal(r.changed, true); assert.equal(day(12).staffDenoms[0][0], 2); assert.equal(day(12).vals.bank[1], 0);
  sb.applyRemoteMonthObject(MK, { __v101Projection: true, dayStaff: { 10: { 0: slotNode(d, 0) } }, dayShared: { 10: node({}) } }); assert.equal(day(10).staffDenoms[0][0], 2);
  login("manager");
  const r2 = sb.applyRemoteMonthObject(MK, { ...raw, dayShared: { 14: node({ bccsCcqItems: [{ id: "q9", label: "x", amount: 1000, status: "pending", assignedStaffIdx: -1 }] }) }, dayStaff: { 15: { 1: slotNode(d, 1) } } });
  assert.equal(r2.changed, true); assert.equal(day(12).vals.bank[1], 900); assert.equal(day(15).vals.bank[1], 900); assert.equal(sb.applyRemoteMonthObject("sai", {}).changed, false);
});

test("Quản lý dựng bản chiếu cho Nhân viên khi Cloud chưa có, không ghi lại phần không đổi", async () => {
  const db = login("manager"); day(12).vals.erp[0] = 5000; ev(`cloudLoadedMonths.add("${MK}")`);
  await sb.backfillStaffProjectionsIfNeeded("HNI23");
  assert.ok(db.getAt(`${BASE}/metaStaff/payload`)); assert.ok(db.getAt(`${BASE}/dayPublic/12/payload`)); assert.ok(db.getAt(`${BASE}/daySlots/0/12/payload`));
  const n = db.ops.length; await sb.backfillStaffProjectionsIfNeeded("HNI23"); assert.equal(db.ops.length, n, "đã có thì không ghi lại");
  await db.ref(`${BASE}/dayPublic/12`).remove(); await sb.backfillStaffProjectionsIfNeeded("HNI23"); assert.ok(db.getAt(`${BASE}/dayPublic/12/payload`));
  assert.equal(await sb.syncStaffProjectionsForMonthDays("HNI23", MK, null, null, ["12", "x"]), true); assert.equal(db.getAt(`${BASE}/dayPublic/12`), null);
  assert.equal(await sb.syncStaffProjectionsForMonthDays("HNI23", MK, null, {}), false);
  const db2 = login("manager", { dbOpts: { onWrite: async () => { throw new Error("PERMISSION_DENIED"); }, onOnce: async () => { throw new Error("mạng"); } } }); void db2;
  assert.equal(await sb.syncStaffProjectionsForMonthDays("HNI23", MK, null, { 12: day(12) }), false); await sb.backfillStaffProjectionsIfNeeded("HNI23");
});

test("Bản cất khi xung đột: xuất ra file rồi hỏi xóa; tháng tin cậy lấy làm mốc đồng bộ", async () => {
  login("manager"); sb.localStorage.removeItem(ev("CLOUD_CONFLICT_STORAGE_KEY"));
  await sb.exportCloudConflictBackups(); assert.ok(kit.said("Chưa có bản sao lưu xung đột"));
  sb.saveCloudConflictBackup(MK, "12", makeDay((d) => { d.vals.erp[0] = 1; }), "thử"); kit.answers.confirm.push(false); await sb.exportCloudConflictBackups(); assert.equal(sb.getCloudConflictBackups().length, 1);
  await sb.exportCloudConflictBackups(); assert.equal(sb.getCloudConflictBackups().length, 0);
});

test("Khởi tạo Firebase: đổi dự án thì gỡ bản cũ, không tạo trùng; App Check chỉ bật khi có mã trang", async () => {
  const apps = []; let deleted = 0, ac = 0;
  const sdk = { apps, initializeApp: (cfg, name) => { const a = { name, cfg, auth: () => ({ signOut: async () => {} }), database: () => ({ ref: () => ({ on() {}, off() {} }) }), delete: async () => { deleted++; apps.splice(apps.indexOf(a), 1); } }; apps.push(a); return a; } };
  await kit.stub({ firebaseSdk: () => sdk, ensureFirebaseSDKLoaded: async () => {}, activateAppCheckOnInstance: async () => { ac++; return true; }, skipFirebaseAuthPopupFrame: () => {} }, async () => {
    const cfg = { apiKey: "a", databaseURL: "https://x.firebaseio.com", projectId: "p", storeId: "HNI23" };
    await sb.initFirebaseInstance(cfg); await sb.initFirebaseInstance(cfg); assert.equal(apps.length, 1); assert.equal(ac, 0);
    ev("fbAuthUnsubscribe = () => {}"); await sb.initFirebaseInstance({ ...cfg, apiKey: "b", appCheckSiteKey: "k" }); assert.equal(deleted, 1); assert.equal(ac, 1); assert.equal(ev("fbAuthUnsubscribe"), null);
    await sb.initFirebaseInstance({ ...cfg, apiKey: "b", appCheckSiteKey: "k" }, { skipAppCheck: true }); assert.equal(ac, 1);
  });
});
