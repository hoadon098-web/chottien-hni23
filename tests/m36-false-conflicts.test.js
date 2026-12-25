"use strict";
// V26.4: báo nhầm "xung đột" sau mỗi lần mở lại app / lên bản mới.
const test = require("node:test");
const assert = require("node:assert/strict");
const { makeKit } = require("./helpers/app-kit.js");

const kit = makeKit();
const { sb, ev } = kit;
const MK = "2026-12";
const DAY12 = Date.UTC(2026, 11, 12, 1, 0, 0); // 08:00 ngày 12/12 giờ VN
test.after(() => { sb.detachCloudListeners(); kit.done(); });
test.beforeEach(() => {
  kit.reset();
  ev(`cloudLastSyncedMap = {}; cloudRemoteDayStaffCache = {}; cloudRemoteDaySharedCache = {}; cloudMergeHolds.clear(); cloudLoadedMonths.clear(); cloudBaseMapLoadedOnce = true; localStorage.removeItem(CLOUD_CONFLICT_STORAGE_KEY);`);
});

const day = (fn = () => {}) => { const d = sb.extractDayForCloud(ev("createEmptyDay()")); fn(d); return sb.extractDayForCloud(d); };
const node = (d) => ({ payload: JSON.stringify(d), updatedAt: Date.now(), clientId: "MAY-KHAC" });
const backups = () => ev("getCloudConflictBackups().length");
const setLocal = (dk, d) => ev(`db["${MK}"].days[${dk}] = ${JSON.stringify(d)}`);
const real = () => day((d) => { d.vals.erp[0] = 42980000; d.locked = true; });

test("Ngày trống trên máy bị tự khóa trước khi tải Cloud: không cất bản toàn 0đ", () => {
  kit.login("manager");
  setLocal(5, day((d) => { d.locked = true; d.autoLocked = DAY12; d.dayLog = [{ ts: DAY12, time: "07:50", who: "x", msg: "🔒 Tự khóa sổ" }]; }));
  sb.applyRemoteDayNode(MK, "5", node(real()));
  assert.equal(ev(`db["${MK}"].days[5].vals.erp[0]`), 42980000);
  assert.equal(backups(), 0);
});

test("Máy có số thật chưa gửi (chưa có mốc / có mốc / sửa về 0): vẫn cất lại", () => {
  kit.login("manager");
  setLocal(5, day((d) => { d.vals.erp[1] = 500000; }));
  sb.applyRemoteDayNode(MK, "5", node(real()));
  assert.equal(backups(), 1);
  ev(`cloudLastSyncedMap["${MK}/day/6"] = ${JSON.stringify(JSON.stringify(day((d) => { d.vals.erp[0] = 100000; d.note = "x"; })))}`);
  setLocal(6, day((d) => { d.note = "x"; }));
  sb.applyRemoteDayNode(MK, "6", node(day((d) => { d.vals.erp[0] = 200000; d.note = "x"; d.locked = true; })));
  assert.equal(backups(), 2);
  setLocal(7, day((d) => { d.note = "Thiếu 1 phiếu"; }));
  sb.applyRemoteDayNode(MK, "7", node(real()));
  assert.equal(backups(), 3);
});

test("Tự khóa sau 23h: chờ tải & gộp xong số Cloud và gửi hết số của ngày đó", async () => {
  const y = sb.vnDateParts(ev("Date.now()") - 86400000), mk = `${y.year}-${String(y.month).padStart(2, "0")}`; // hôm qua: lúc nào chạy test cũng đã quá 23h
  kit.reset({ year: y.year, month: y.month, day: y.day });
  kit.login("manager");
  sb.__hni23NoAutoLock = false;
  const run = async () => sb.autoLockDaysAfterCutoff();

  ev("cloudPendingDirtyKeys.clear(); cloudMergeHolds.add('boot')");
  assert.equal((await run()).length, 0, "đang tải Cloud");
  ev("cloudMergeHolds.clear()");
  assert.equal((await run()).length, 0, "chưa đọc tháng này từ Cloud");
  ev(`cloudLoadedMonths.add("${mk}"); cloudPendingDirtyKeys.add("${mk}/day/${y.day}")`);
  assert.ok(!(await run()).includes(y.day), "ngày còn số chưa gửi");
  ev("cloudPendingDirtyKeys.clear(); cloudMergeHolds.clear()"); // lần gọi trên đã tự xin tải tháng
  assert.ok((await run()).includes(y.day));
});

test("Mốc đồng bộ do bản app cũ lưu được đổi về đúng dạng của bản mới khi mở app", () => {
  const d = day((x) => { x.vals.erp[0] = 7000; });
  const old = { ...d }; delete old.autoLocked; delete old.debtMerge;
  sb.applyParsedCloudBaseMap({ [`${MK}/day/3`]: JSON.stringify(old) });
  assert.equal(ev(`cloudLastSyncedMap["${MK}/day/3"]`), JSON.stringify(d));
});

const REC = (over) => ({ id: "abc123_xyz", ts: 1000, time: "", mk: MK, dk: "5", reason: "KHÓA SỔ", who: "", kind: "backup", day: day((d) => { d.locked = true; }), ...over });
const putLocal = (...recs) => ev(`localStorage.setItem(CLOUD_CONFLICT_STORAGE_KEY, ${JSON.stringify(JSON.stringify(recs))}); localStorage.removeItem(CLOUD_CONFLICT_DISMISSED_KEY); cloudConflictRemoteList = []; cloudLoadedMonths.add("${MK}");`);
const PATH = `stores/HNI23/conflicts/${MK}`;

test("Bản cất cũ toàn 0đ tự dọn trên máy và Cloud; bản có số khác thật thì giữ", async () => {
  const { mock } = kit.login("manager");
  setLocal(5, real());
  const zero = REC(), money = REC({ id: "abc123_tien", day: day((d) => { d.vals.erp[0] = 999; }) }), note = REC({ id: "abc123_note", day: day((d) => { d.note = "Ghi chú riêng"; }) });
  putLocal(zero, money, note);
  mock.setAt(`${PATH}/${zero.id}`, { at: 1000, by: "x", dk: "5", reason: "r", kind: "backup", day: JSON.stringify(zero.day) });
  await sb.loadCloudConflictRecords();
  assert.deepEqual([...sb.getAllConflictRecords()].map((r) => r.id).sort(), ["abc123_note", "abc123_tien"]);
  assert.ok(!mock.getAt(`${PATH}/${zero.id}`));
});

test("Bấm Xong, ẩn khi chưa tải danh sách Cloud: mở lại app không hiện lại; máy khác ẩn thì máy này cũng thôi báo", async () => {
  const { mock } = kit.login("manager");
  setLocal(5, real());
  const r = REC({ day: day((d) => { d.vals.erp[0] = 999; }) });
  const cloudNode = { at: 1000, by: "x", dk: "5", reason: "r", kind: "backup", day: JSON.stringify(r.day) };
  putLocal(r);
  mock.setAt(`${PATH}/${r.id}`, cloudNode);
  await sb.dismissConflictRecord(0);
  assert.ok(!mock.getAt(`${PATH}/${r.id}`));
  mock.setAt(`${PATH}/${r.id}`, cloudNode); // như lần xóa trước bị rớt mạng
  await sb.loadCloudConflictRecords();
  assert.equal(sb.getAllConflictRecords().length, 0);
  putLocal(REC({ id: "maykhac_an1", up: true, day: r.day }), REC({ id: "chuagui_01", day: r.day }));
  await sb.loadCloudConflictRecords();
  assert.deepEqual([...sb.getAllConflictRecords()].map((x) => x.id), ["chuagui_01"], "bản chưa từng gửi lên Cloud phải giữ");
});

test("Bấm khóa khi còn số chưa gửi: chờ Cloud nhận đủ rồi mới khóa; bấm lần nữa thì bỏ chờ", () => {
  kit.login("manager");
  setLocal(12, day((d) => { d.vals.erp[0] = 1000; }));
  const locked = () => ev(`db["${MK}"].days[12].locked`);
  const lock = () => sb.toggleDayLock(12, { skipPreLockGuard: true });
  ev(`cloudLoadedMonths.add("${MK}"); cloudPendingDirtyKeys.clear(); cloudPendingDirtyKeys.add("${MK}/day/12")`);
  lock();
  assert.equal(locked(), false);
  assert.ok(kit.said("đang gửi hết số lên Cloud"));
  sb.runPendingDayLocks();
  assert.equal(locked(), false, "Cloud chưa nhận");
  ev("cloudPendingDirtyKeys.clear(); cloudConnected = false");
  sb.runPendingDayLocks();
  assert.equal(locked(), false, "mất mạng");
  ev("cloudConnected = true");
  sb.runPendingDayLocks();
  assert.equal(locked(), true);
  setLocal(12, day((d) => { d.vals.erp[0] = 1000; }));
  ev("cloudConnected = false; cloudPendingDirtyKeys.clear()");
  lock();
  assert.ok(sb.isDayLockPending(MK, 12));
  sb.toggleDayLock(12);
  assert.ok(!sb.isDayLockPending(MK, 12));
  assert.equal(locked(), false);
});

test("Nhận tiền khi còn số chưa gửi: ghi nhận tiền ngay, khóa sổ sau khi gửi xong", () => {
  kit.login("manager");
  setLocal(12, day((d) => { d.vals.erp[0] = 1000; }));
  ev(`cloudLoadedMonths.add("${MK}"); cloudPendingDirtyKeys.add("${MK}/day/12"); invalidatePerfCaches();`);
  assert.ok(sb.commitManagerReceiptSilent(12, "manual"));
  assert.ok(ev(`db["${MK}"].days[12].mgrReceipt.ts`));
  assert.equal(ev(`db["${MK}"].days[12].locked`), false);
  ev("cloudPendingDirtyKeys.clear()");
  sb.runPendingDayLocks();
  assert.equal(ev(`db["${MK}"].days[12].locked`), true);
  assert.ok(ev(`db["${MK}"].days[12].mgrReceipt.ts`), "mốc nhận tiền còn nguyên");
});
