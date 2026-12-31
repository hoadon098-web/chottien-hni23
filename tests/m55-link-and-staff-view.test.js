// V30.1: (1) đường nối Cloud bị treo thì tự nối lại, (2) máy còn giữ bảng của Nhân viên khi Quản lý đăng nhập.
"use strict";
const { test, after } = require("node:test");
const assert = require("node:assert/strict");
const { makeKit, wait } = require("./helpers/app-kit.js");
const { makeMockFbDb } = require("./helpers/m5-sandbox.js");

const kit = makeKit();
const { sb, ev } = kit;
const MK = "2026-12";
const clone = (v) => JSON.parse(JSON.stringify(v));
after(() => { sb.detachCloudListeners(); kit.done(); });

/** Kho Cloud giả có đường nối treo: ghi không bao giờ được trả lời cho tới khi ngắt rồi nối lại. */
function stuckDb() {
  const rejects = [];
  const db = makeMockFbDb({ stores: { HNI23: {} } });
  const calls = [];
  const hang = () => new Promise((_, no) => rejects.push(no));
  const link = { stuck: true };
  const ref0 = db.ref.bind(db);
  db.ref = (p) => {
    const r = ref0(p), tx = r.transaction.bind(r);
    r.transaction = (...a) => (link.stuck ? hang() : tx(...a));
    return r;
  };
  db.goOffline = () => { calls.push("off"); link.stuck = false; rejects.splice(0).forEach(no => no(new Error("disconnect"))); };
  db.goOnline = () => { calls.push("on"); };
  return { db, calls };
}

test("đường nối treo quá 30 giây thì ngắt và nối lại, có giãn cách, không nối lại khi Cloud vẫn trả lời", async () => {
  kit.reset();
  const { db, calls } = stuckDb();
  kit.login("manager", { db });
  sb.resetCloudLinkWatch();
  const t0 = 1_000_000;
  assert.equal(sb.reviveStuckCloudLink(t0), false, "chưa gửi gì thì không đụng tới đường nối");
  await sb.watchCloudReply(Promise.resolve(), t0);
  await sb.watchCloudReply(Promise.reject(new Error("PERMISSION_DENIED")), t0);
  assert.equal(sb.reviveStuckCloudLink(t0 + 99000), false, "bị từ chối cũng là có trả lời");

  let reply;
  const sent = sb.watchCloudReply(new Promise(r => { reply = r; }), t0);
  assert.equal(sb.reviveStuckCloudLink(t0 + 29000), false);
  assert.equal(sb.reviveStuckCloudLink(t0 + 30000), true);
  assert.deepEqual(calls, ["off", "on"]);
  assert.ok(kit.said("bị treo", "toast"));
  assert.equal(sb.reviveStuckCloudLink(t0 + 45000), false, "vừa nối lại thì chờ, không ngắt liên tục");
  assert.equal(sb.reviveStuckCloudLink(t0 + 90000), true);
  assert.equal(sb.reviveStuckCloudLink(t0 + 90000 + 119000), false, "lần sau chờ lâu gấp đôi");
  reply(); await sent;
  assert.equal(sb.reviveStuckCloudLink(t0 + 900000), false);
});

test("mất mạng thật thì không ngắt đường nối, chỉ tính giờ chờ từ lúc có mạng lại", () => {
  kit.reset();
  const { db, calls } = stuckDb();
  kit.login("manager", { db });
  sb.resetCloudLinkWatch();
  sb.watchCloudReply(new Promise(() => {}), 1000);
  ev("cloudConnected = false");
  assert.equal(sb.reviveStuckCloudLink(200000), false);
  ev("cloudConnected = true");
  assert.equal(sb.reviveStuckCloudLink(215000), false);
  assert.deepEqual(calls, []);
  assert.equal(sb.reviveStuckCloudLink(231000), true);
  sb.resetCloudLinkWatch();
});

test("lượt gửi đang treo: nối lại thì thay đổi vào lại hàng chờ và lượt sau lên được Cloud", async () => {
  kit.reset();
  const { db } = stuckDb();
  kit.login("manager", { db });
  sb.resetCloudLinkWatch();
  ev(`cloudLastSyncedMap = {}; db["${MK}"].days[12].vals.dv098[2] = 145000; cloudPendingDirtyKeys.add("${MK}/day/12")`);
  const push = sb.pushDirtyChangesToCloud(true);
  await wait(20);
  assert.equal(ev("cloudPushInFlight"), true, "lượt gửi đang chờ Cloud");
  assert.equal(sb.shouldProbeCloudNow(), true, "đang gửi thì hỏi Cloud ngay, không đợi 45 giây");
  sb.watchCloudReply(new Promise(() => {}), 1000);
  assert.equal(sb.reviveStuckCloudLink(31000), true);
  await push;
  assert.equal(ev("cloudPushInFlight"), false);
  assert.equal(ev(`cloudPendingDirtyKeys.has("${MK}/day/12")`), true);
  await sb.pushDirtyChangesToCloud(true);
  assert.equal(JSON.parse(db.getAt(`stores/HNI23/months/${MK}/days/12`).payload).vals.dv098[2], 145000);
  sb.cancelScheduledCloudPush();
  sb.resetCloudLinkWatch();
});

/** Cloud có đủ 2 nhân viên: ngày 5 đã khóa sổ, ngày 6 chưa. Máy còn bảng của Phương (cột 4). */
function sharedMachine({ marker = true, edited = false, seenRole = "" } = {}) {
  kit.reset();
  const full = sb.extractDayForCloud(ev("createEmptyDay()"));
  full.vals.erp[0] = 1000000; full.vals.erp[4] = 5000000; full.staffDenoms[0][1] = 2; full.staffDenoms[4][0] = 1; full.note = "ghi chú QL";
  const days = { 5: { ...clone(full), locked: true }, 6: clone(full) };
  const { mock } = kit.login("manager", { data: { stores: { HNI23: { roles: { "u-manager": "manager" }, months: { [MK]: {
    meta: { payload: JSON.stringify(sb.extractMonthMetaForCloud(ev(`db["${MK}"]`))), updatedAt: 1 },
    days: Object.fromEntries(Object.entries(days).map(([dk, d]) => [dk, { payload: JSON.stringify(d), updatedAt: 5 }]))
  } } } } } });
  ev("cloudLastSyncedMap = {}; cloudAuthAttemptSeq = 1; localStorage.removeItem('hni23_cloud_conflict_backups_v1'); localStorage.removeItem('hni23_staff_rescue_v1')");
  for (const dk of [5, 6]) {
    sb.__d = JSON.stringify(sb.scrubDayForStaffRole(days[dk], 4)); sb.__b = JSON.stringify(sb.extractDayForCloud(days[dk]));
    ev(`db["${MK}"].days[${dk}] = JSON.parse(window.__d); cloudLastSyncedMap["${MK}/day/${dk}"] = window.__b`);
  }
  if (edited) ev(`db["${MK}"].days[6].vals.erp[4] = 5500000; localStorage.setItem("hni23_staff_pending_slots_v1", '{"${MK}/6":[4]}')`);
  else ev(`localStorage.removeItem("hni23_staff_pending_slots_v1")`);
  if (marker) ev(`localStorage.setItem("hni23_local_staff_view_v1", "869425@hni23.vn")`);
  else ev(`localStorage.removeItem("hni23_local_staff_view_v1")`);
  if (seenRole) sb.setStoredCloudVerifiedUid("u-phuong", "HNI23", seenRole); else sb.clearStoredCloudVerifiedUid();
  return { mock, full };
}
const erp = (dk) => [...ev(`db["${MK}"].days[${dk}].vals.erp`)];

for (const how of ["marker", "seenRole"]) {
  test(`Quản lý đăng nhập trên máy còn bảng của Nhân viên (${how}): không báo xung đột, không ghi 0 đè lên số người khác`, async () => {
    const { mock } = sharedMachine(how === "marker" ? {} : { marker: false, seenRole: "staff" });
    assert.equal((await sb.onCloudAuthenticated(false)).ok, true);
    assert.equal(ev("getCloudConflictBackups().length"), 0);
    for (const dk of [5, 6]) assert.deepEqual([erp(dk)[0], erp(dk)[4]], [1000000, 5000000], `ngày ${dk}`);
    assert.equal(ev(`db["${MK}"].days[6].note`), "ghi chú QL");
    sb.cancelScheduledCloudPush();
    await sb.pushDirtyChangesToCloud(true);
    assert.equal(JSON.parse(mock.getAt(`stores/HNI23/months/${MK}/days/6`).payload).vals.erp[0], 1000000);
    assert.equal(ev(`localStorage.getItem("hni23_local_staff_view_v1")`), null);
    sb.detachCloudListeners();
  });
}

test("số Nhân viên chưa gửi được giữ lại dưới tên người đó và báo cho Quản lý", async () => {
  sharedMachine({ edited: true });
  await sb.onCloudAuthenticated(false);
  const kept = sb.staffRescueItemsFor("869425@hni23.vn");
  assert.equal(kept.length, 1);
  assert.equal(kept[0].dk, "6");
  assert.equal(erp(6)[4], 5000000, "bảng Quản lý theo Cloud");
  assert.ok(kit.said("869425", "toast"));
  sb.cancelScheduledCloudPush(); sb.detachCloudListeners();
});

test("chỉ đánh dấu bảng của Nhân viên khi máy chủ đã xác nhận quyền; máy Quản lý giữ nguyên số chưa gửi", async () => {
  sharedMachine({ marker: false, seenRole: "manager" });
  ev(`cloudServerRole = null`); sb.persistDbToLocalStorage();
  assert.equal(ev(`localStorage.getItem("hni23_local_staff_view_v1")`), null, "Quản lý chưa đọc được quyền không bị coi là nhân viên");
  ev(`cloudServerRole = "manager"`);
  assert.equal(sb.dropStaffViewLeftOnMachine("HNI23"), false);
  ev(`cloudServerRole = "staff"`); sb.persistDbToLocalStorage();
  assert.ok(ev(`localStorage.getItem("hni23_local_staff_view_v1")`));
});

test("cảnh báo cũ chỉ là bảng rút gọn của một nhân viên thì được nhận ra để tự dọn; bản có số khác thật thì giữ", () => {
  const { full } = sharedMachine();
  const live = { ...clone(full), locked: true };
  const view = sb.scrubDayForStaffRole(live, 4);
  assert.equal(sb.isEmptyFalseBackup(view, live), true);
  const changed = clone(view); changed.vals.erp[4] = 5100000;
  assert.equal(sb.isEmptyFalseBackup(changed, live), false, "số của chính nhân viên đó khác");
  const cleared = clone(live); cleared.vals.erp[0] = 0;
  assert.equal(sb.isEmptyFalseBackup(cleared, live), false, "Quản lý xóa một ô thật");
});
