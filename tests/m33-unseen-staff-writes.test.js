"use strict";
// V25.5: số của nhân viên tới trong lúc máy khác đang gửi (mất mạng, mạng trễ) không được mất.
// @seams emitSignal, scheduleSafeRemoteUIRefresh, getStaffWriterSlots, getActiveStaffSelfEditIdx
const test = require("node:test");
const assert = require("node:assert/strict");
const { makeKit } = require("./helpers/app-kit.js");

const kit = makeKit();
const { sb, ev } = kit;
const realEmit = sb.emitSignal;
sb.emitSignal = (name, ...a) => (/^cloud(PushNow|PushSoon|MonthNeeded)$/.test(name) ? Promise.resolve(true) : realEmit(name, ...a));
sb.scheduleSafeRemoteUIRefresh = () => {};
test.after(() => { sb.detachCloudListeners(); kit.done(); });
test.beforeEach(() => { kit.reset(); });

const MK = "2026-12", BASE = `stores/HNI23/months/${MK}`, KEY = `${MK}/day/12`;
const makeDay = (fn = () => {}) => { const d = JSON.parse(JSON.stringify(ev("createEmptyDay()"))); fn(d); return sb.extractDayForCloud(d); };
const live = () => ev(`db["${MK}"].days[12]`);
const cloudDay = (db) => JSON.parse(db.getAt(`${BASE}/days/12`).payload);
const pool = (id, amount) => ({ id, key: "payoo", amount, detail: id, owner: -1, ownerName: "" });

/** Ngày 12 trên máy: đã đồng bộ `base`, vừa sửa thành `local`, đang chờ gửi. */
function seed(base, local) {
  ev(`cloudLastSyncedMap = { "${KEY}": ${JSON.stringify(JSON.stringify(base))} }; cloudLastSlotSyncedMap = {}; cloudLastSharedSyncedMap = {}; cloudRemoteDayStaffCache = {}; cloudRemoteDaySharedCache = {}; cloudQueuedRemoteNodes = {}; cloudInFlightKeys.clear(); cloudForceOverwriteKeys.clear(); cloudDeniedKeys.clear(); cloudPendingDirtyKeys.clear(); cloudPushInFlight = false; cloudPushNeedsRetry = false;
    db["${MK}"].days[12] = ${JSON.stringify(local)}; cloudPendingDirtyKeys.add("${KEY}")`);
}
const queue = (kind, val) => { sb.__q = { kind, mk: MK, dk: "12", val }; ev(`cloudQueuedRemoteNodes["${MK}/${kind}/12"] = window.__q`); };

test("Quản lý sửa ERP của NV trong lúc NV gửi Cước: gộp giữ cả hai, không xóa bản NV chưa thấy", async () => {
  const base = makeDay((d) => { d.vals.erp[4] = 1000; d.vals.cuoc[4] = 100; });
  const staff = makeDay((d) => { d.vals.erp[4] = 1000; d.vals.cuoc[4] = 250; d.staffDenoms[4][0] = 3; });
  const node = { payload: JSON.stringify(sb.extractStaffSlotSlice(staff, 4)), updatedAt: ev("Date.now()") - 60000, clientId: "MAY-NV" };
  const db = kit.login("manager", { dbOpts: { onWrite: (_t, p) => { if (p === `${BASE}/days/12`) { db.setAt(`${BASE}/dayStaff/12/4`, node); queue("dayStaff", { 4: node }); } } } }).mock;
  db.setAt(`${BASE}/days/12`, { payload: JSON.stringify(base), updatedAt: 1000, clientId: "MAY-QL" });
  seed(base, { ...base, vals: { ...base.vals, erp: [0, 0, 0, 0, 1500, 0, 0, 0, 0] } });
  await sb.pushDirtyChangesToCloud(true);
  assert.ok(db.getAt(`${BASE}/dayStaff/12/4`), "bản NV chưa gộp phải còn trên Cloud");
  assert.deepEqual([live().vals.erp[4], live().vals.cuoc[4], live().staffDenoms[4][0]], [1500, 250, 3]);
  await sb.pushDirtyChangesToCloud(true);
  assert.deepEqual([cloudDay(db).vals.erp[4], cloudDay(db).vals.cuoc[4]], [1500, 250]);
});

test("Quản lý sửa ô của NV: chỉ xóa bản NV đã thấy, bản NV mới hơn được giữ", async () => {
  const db = kit.login("manager").mock; const base = makeDay((d) => { d.vals.cuoc[4] = 100; }); seed(base, base);
  const node = (ts) => ({ payload: JSON.stringify(sb.extractStaffSlotSlice(base, 4)), updatedAt: ts, clientId: "MAY-NV" });
  sb.__n = { 12: { 4: node(500) } }; ev(`cloudRemoteDayStaffCache["${MK}"] = window.__n`);
  db.setAt(`${BASE}/dayStaff/12/4`, node(900)); sb.clearCloudStaffSlotOverlay(MK, 12, 4); await kit.wait(5);
  assert.ok(db.getAt(`${BASE}/dayStaff/12/4`)); assert.equal(live().slotMergedAt["4"], 501);
  db.setAt(`${BASE}/dayStaff/12/4`, node(500)); sb.clearCloudStaffSlotOverlay(MK, 12, 4); await kit.wait(5);
  assert.equal(db.getAt(`${BASE}/dayStaff/12/4`), null);
});

test("Quản lý nạp báo cáo trong lúc NV nạp báo cáo khác: giữ đủ cả hai", async () => {
  const base = makeDay((d) => { d.vals.erp[4] = 1000; });
  const sh = { ckDvReport: null, sharedReports: { card: { text: "the", fileName: "card.xlsx", uploadedAt: 5000, by: "NV" } }, cardPool: [pool("MP_B", 70000)], bccsCcqItems: [] };
  const node = { payload: JSON.stringify(sh), updatedAt: ev("Date.now()") - 60000, clientId: "MAY-NV" };
  const db = kit.login("manager", { dbOpts: { onWrite: (_t, p) => { if (p === `${BASE}/days/12`) { db.setAt(`${BASE}/dayShared/12`, node); queue("dayShared", node); } } } }).mock;
  db.setAt(`${BASE}/days/12`, { payload: JSON.stringify(base), updatedAt: 1000, clientId: "MAY-QL" });
  seed(base, { ...base, sharedReports: { bccs: { text: "bccs", fileName: "bccs.xlsx", uploadedAt: 6000, by: "QL" } } });
  await sb.pushDirtyChangesToCloud(true);
  assert.equal(db.getAt(`${BASE}/dayShared/12`).clientId, "MAY-NV", "không ghi đè báo cáo NV đang chờ gộp");
  await sb.pushDirtyChangesToCloud(true);
  assert.deepEqual(Object.keys(cloudDay(db).sharedReports).sort(), ["bccs", "card"]); assert.equal(cloudDay(db).cardPool.length, 1);
});

test("NV nạp báo cáo (chỉ có phần dùng chung) trong lúc máy đang gửi: vẫn được gửi ở lượt sau", async () => {
  await kit.stub({ getStaffWriterSlots: () => [0], getActiveStaffSelfEditIdx: () => 0 }, async () => {
    let done = false; const base = makeDay((d) => { d.vals.erp[0] = 1; });
    const db = kit.login("staff", { slot: 0, dbOpts: { onWrite: (_t, p) => {
      if (done || p !== `${BASE}/dayStaff/12/0`) return;
      done = true; live().cardPool = [pool("MP_B", 70000)]; live().sharedReports = { card: { text: "the", fileName: "card.xlsx", uploadedAt: 5000, by: "NV" } };
    } } }).mock;
    seed(base, { ...base, vals: { ...base.vals, erp: [9, 0, 0, 0, 0, 0, 0, 0, 0] } });
    await sb.pushDirtyChangesToCloud(true); assert.equal(done, true);
    assert.ok(ev(`cloudPendingDirtyKeys.has("${KEY}")`), "ngày phải còn trong hàng chờ");
    await sb.pushDirtyChangesToCloud(true);
    assert.equal(JSON.parse(db.getAt(`${BASE}/dayShared/12`).payload).cardPool.length, 1);
  });
});

test("NV sửa 2 lần liền nhau: số lần 1 QL vừa gộp không bị coi là QL tự sửa, số lần 2 phải thắng; ô QL sửa thật vẫn giữ", async () => {
  const base = makeDay();
  const nodeOf = (cuoc, ts, msg) => ({ payload: JSON.stringify(sb.extractStaffSlotSlice(makeDay((d) => { d.vals.cuoc[4] = cuoc; d.dayLog = [{ ts, time: "10:00", who: "NV", msg }]; }), 4)), updatedAt: ts, clientId: "MAY-NV" });
  const t0 = ev("Date.now()") - 60000, v1 = nodeOf(1000000, t0, "lan 1"), v2 = nodeOf(2000000, t0 + 500, "lan 2");
  let done = false;
  const db = kit.login("manager", { dbOpts: { onWrite: (_t, p) => {
    if (done || p !== `${BASE}/days/12`) return;
    done = true; live().vals.erp[4] = 7000; db.setAt(`${BASE}/dayStaff/12/4`, v2); queue("dayStaff", { 4: v2 });
  } } }).mock;
  seed(base, makeDay((d) => { d.dayLog = [{ ts: t0 - 9000, time: "09:59", who: "QL", msg: "mở ngày" }]; }));
  sb.__v = { 4: v1 }; ev(`applyRemoteDayStaffGroup("${MK}", "12", window.__v, true)`);
  assert.equal(live().vals.cuoc[4], 1000000);
  await sb.pushDirtyChangesToCloud(true);
  assert.equal(done, true);
  assert.deepEqual([live().vals.cuoc[4], live().vals.erp[4]], [2000000, 7000]);
  await sb.pushDirtyChangesToCloud(true);
  assert.deepEqual([cloudDay(db).vals.cuoc[4], cloudDay(db).vals.erp[4]], [2000000, 7000]);
});
