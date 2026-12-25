"use strict";
// V27.2: rà lỗi đồng bộ, lưu và gửi số liệu giữa Cloud, Google Drive và Telegram. Mỗi bài dựng lại 1 lỗi đã tìm thấy.
// @seams callHniCloudGateway
const test = require("node:test");
const assert = require("node:assert/strict");
const { makeKit } = require("./helpers/app-kit.js");
const { day, loadGateway, unzip, makeWorld, vnMs } = require("./helpers/drive-world.js");

const kit = makeKit();
test.after(() => { kit.sb.detachCloudListeners(); kit.done(); });
const DEC = "2026-12";
let gw;
test.before(async () => { gw = await loadGateway(); });
test.beforeEach(() => gw.clearTokenCacheForTest());

/** Bật các tin tự động của cửa hàng giả. */
function withNotify(w, over) {
  w.db.stores.HNI23.securityPublic = { payload: JSON.stringify({ gatewayCfg: { notifySchedVer: 2, notifyEnabled: true, autoCronEod: true, storeName: "HNI23", ...over } }) };
  return w;
}
const jobs = (r) => r.processed[0].jobs;
const reports = (w) => w.paths().filter(p => /BaoCao/.test(p)).map(p => p.slice(-15, -5));

test("Cloud trả về nội dung bị đứt giữa chừng: không gửi báo cáo 0 đ, không lưu Drive thiếu, bản sao lưu đêm báo lỗi", async () => {
  const w = withNotify(makeWorld());
  w.cut = /days\/25$/;
  await w.eod("22:30");
  assert.equal(w.tg.length, 0);
  assert.equal((await w.cron("23:15")).ok, false);
  assert.equal(w.paths().length, 0);
  w.cut = /months\/2026-12$/;
  assert.equal((await w.backup("2026-12-26")).ok, false);
  assert.equal([...w.bucket.objs.keys()].some(k => /manifest/.test(k)), false, "chưa đủ tháng thì chưa được coi là xong");
  w.cut = null;
  await w.eod("22:45");
  assert.equal(w.tg.length, 1);
  assert.equal((await w.backup("2026-12-26")).ok, true);
});

test("Drive lỗi cả sáng, tối cuối tháng: lượt 23:00 lưu được tháng thì vẫn phải lưu tiếp bản sao lưu đêm còn thiếu", async () => {
  const w = makeWorld();
  await w.backup("2026-12-31");
  w.fail = "storageQuotaExceeded";
  await w.cron("11:00", "2026-12-31");
  w.fail = null;
  await w.cron("23:00", "2026-12-31");
  await w.cron("23:15", "2026-12-31");
  assert.equal(w.db.gatewayDrive.HNI23.lastBackup, "2026-12-31");
  assert.equal(w.db.gatewayDrive.HNI23.lastError, undefined);
});

test("Drive lỗi từ tối tới hết sáng hôm sau: tối hôm sau vẫn lưu bù báo cáo của ngày bị lỡ", async () => {
  const w = makeWorld();
  w.db.stores.HNI23.months[DEC].days[26] = day({ note: "26" });
  await w.backup("2026-12-26");
  w.fail = "storageQuotaExceeded";
  await w.cron("23:15", "2026-12-25");
  await w.cron("11:00", "2026-12-26");
  w.fail = null;
  await w.cron("23:15", "2026-12-26");
  assert.deepEqual(reports(w).sort(), ["2026-12-25", "2026-12-26"]);
});

test("Một lượt chạy không vượt 50 lần gọi mạng của Cloudflare; phần còn lại lượt sau làm tiếp tới khi đủ", async () => {
  const fill = () => {
    const w = withNotify(makeWorld(), { weeklyReport: true, errorDigest: true });
    for (const m of ["07", "08", "09", "10", "11"]) w.db.stores.HNI23.months[`2026-${m}`] = { days: { 1: day() } };
    return w;
  };
  const w = fill();
  await w.backup("2026-12-28");
  for (const hm of ["05:00", "06:00", "07:00", "08:00", "09:00", "10:00", "11:00"]) {
    gw.clearTokenCacheForTest();
    const n = await w.tick(hm, "2026-12-28");
    assert.ok(n <= 50, `${hm}: ${n} lần gọi`);
  }
  assert.equal(w.paths().filter(p => /Sao luu thang/.test(p)).length, 5);
  assert.equal(w.db.gatewayDrive.HNI23.lastBackup, "2026-12-28");

  // Tối cuối tháng sau 1 ngày Drive lỗi: nhiều việc dồn lại nhất.
  const e = fill();
  await e.backup("2026-12-31");
  e.fail = "storageQuotaExceeded";
  await e.tick("11:00", "2026-12-31");
  e.fail = null;
  for (const hm of ["23:00", "23:15", "23:30", "23:45"]) {
    gw.clearTokenCacheForTest();
    const n = await e.tick(hm, "2026-12-31");
    assert.ok(n <= 50, `${hm}: ${n} lần gọi`);
  }
  assert.equal(e.db.gatewayDrive.HNI23.lastBackup, "2026-12-31");
  assert.ok(e.paths().includes("Chot tien HNI23/2026-12/Sao luu thang/HNI23_DuLieuChotTien_2026-12.json"));

  // Bấm Lưu ngay.
  const r = fill();
  await r.backup("2026-12-28");
  r.now = vnMs("10:30", "2026-12-28");
  r.calls = 0;
  const res = await r.api("run");
  assert.ok(r.calls <= 47, `Lưu ngay: ${r.calls} lần gọi`);
  assert.equal(res.body.more, true, "báo cho app biết còn file sẽ lưu tiếp");
});

test("Sửa phần không có trong báo cáo Excel thì không báo file Drive đã cũ; ngày bị xóa hết số thì file được ghi lại", async () => {
  const w = makeWorld();
  await w.cron("23:15");
  const ask = async (action = "checkDay") => (await w.api(action, "ql", { dateKey: "2026-12-25" })).body;
  const days = w.db.stores.HNI23.months[DEC].days;
  days[25] = day({ dayLog: [{ t: 1, a: "in phiếu" }], calcLog: [1], slotMergedAt: { 0: 99 }, sharedMergedAt: 5 });
  w.now = vnMs("14:00", "2026-12-28");
  assert.equal((await ask()).stale, false);
  days[25] = day({ staffNotes: ["đổi ghi chú"] });
  assert.equal((await ask()).stale, true);
  // Dấu của bản trước V27.2 vẫn dùng được: chưa sửa gì thì không báo oan sau khi nâng cấp.
  delete days[25];
  assert.equal((await ask()).stale, true);
  assert.equal((await ask("saveDay")).ok, true);
  const s1 = unzip(w.file(/xlsx$/))["xl/worksheets/sheet1.xml"];
  assert.match(s1, /không còn số liệu/);
  assert.equal((await ask()).stale, false);
});

test("Dấu báo cáo do bản cũ ghi: ngày chưa sửa không bị báo cũ sau khi nâng cấp", async () => {
  const w = makeWorld();
  const { dayObj, monthStaff } = await gw.loadCronDayData(w.env, "sa", "HNI23", DEC, 25, { fetch: w.fetch });
  w.db.gatewayDrive.HNI23.reportSig = { "2026-12-25": gw.textFingerprint(JSON.stringify(["thang/ngay", dayObj, monthStaff])) };
  w.now = vnMs("14:00", "2026-12-28");
  assert.equal((await w.api("checkDay", "ql", { dateKey: "2026-12-25" })).body.stale, false);
});

test("Thư mục gốc trên Drive bị xóa: báo cáo và bản sao lưu của hôm nay được đưa lại vào thư mục mới", async () => {
  const w = makeWorld();
  await w.backup("2026-12-26");
  await w.cron("05:00", "2026-12-26");
  w.files.get("root0").trashed = true;
  w.db.stores.HNI23.months[DEC].days[25] = day({ note: "sửa" });
  await w.cron("06:00", "2026-12-26");
  await w.cron("07:00", "2026-12-26");
  assert.equal(w.paths().filter(p => /SaoLuu/.test(p)).length, 2);
});

test("Lệnh cả tháng và báo cáo tuần trên Telegram cộng cả khoản thẻ NV vừa nạp, bằng đúng số của lệnh xem ngày", async () => {
  const w = makeWorld();
  const mon = w.db.stores.HNI23.months[DEC];
  mon.days[25] = { payload: JSON.stringify({ vals: { erp: [1000000] }, cardClaims: [[{ id: "c1", ts: 1 }]] }), updatedAt: 1 };
  mon.dayShared = { 25: { payload: JSON.stringify({ cardPool: [{ id: "c1", key: "payoo", amount: 400000, owner: -1 }] }), updatedAt: 9 } };
  const deps = { fetch: w.fetch, now: () => w.now };
  const { dayObj } = await gw.loadCronDayData(w.env, "sa", "HNI23", DEC, 25, deps);
  const { days } = await gw.loadMonthData(w.env, "sa", "HNI23", DEC, deps);
  assert.equal(dayObj.vals.payoo[0], 400000);
  assert.deepEqual(days[25].vals, dayObj.vals);
});

test("Telegram chọn nhân viên: ngày 1 có người làm thay thì tên vẫn đúng người hôm nay", async () => {
  const w = makeWorld();
  w.db.stores.HNI23.months[DEC].days[1] = day({ dayStaffOverrides: { 0: { name: "Người thay" } } });
  const ask = (data) => gw.answerTelegramCallback({ env: w.env, accessToken: "sa", storeId: "HNI23", storeName: "HNI23", data, nowMs: w.now, deps: { fetch: w.fetch } });
  assert.match((await ask("n:202612:0")).edit.text, /👤 An —/);
  w.db.stores.HNI23.months["2026-11"] = { ...w.db.stores.HNI23.months[DEC], days: { 1: day({ dayStaffOverrides: { 0: { name: "Người thay" } } }) } };
  assert.match((await ask("n:202611:0")).edit.text, /👤 An —/);
});

test("Tổng kết cuối ngày không gửi 2 lần khi đọc hoặc ghi dấu đã gửi bị lỗi", async () => {
  const w = withNotify(makeWorld());
  await w.eod("22:30");
  assert.equal(w.tg.length, 1);
  w.dbDown = /notifySent\/cron_eod/;
  await w.eod("22:45");
  assert.equal(w.tg.length, 1, "không đọc được dấu thì chờ lượt sau, không gửi lại");
  w.dbDown = null;

  const p = withNotify(makeWorld());
  let left = 2;
  p.putDown = { test: (s) => /notifySent\/cron_eod/.test(s) && left-- > 0 };
  await p.eod("22:30");
  await p.eod("22:45");
  assert.equal(p.tg.length, 1, "ghi dấu lỗi thoáng qua thì ghi lại ngay");
});

test("Tin 16:00 và báo cáo tuần cũng không gửi 2 lần khi không đọc được dấu", async () => {
  const w = withNotify(makeWorld(), { weeklyReport: true, remindPending: true, remindHourVN: 16, remindMinuteVN: 0 });
  await w.eod("16:00", "2026-12-28");
  const n = w.tg.length;
  assert.equal(n, 2);
  w.dbDown = /notifySent\//;
  await w.eod("16:15", "2026-12-28");
  assert.equal(w.tg.length, n);
});

test("Tổng kết cuối ngày hỏng thì lượt chạy phải báo hỏng để có trong nhật ký lỗi Cloudflare", async () => {
  const w = withNotify(makeWorld());
  w.dbDown = /days\/25$/;
  assert.equal((await w.eod("22:30")).ok, false);
  w.dbDown = null;
  assert.equal((await w.eod("22:45")).ok, true);
});

/** Quản lý khóa ngày 11 trên máy rồi đẩy lên Cloud, trong lúc dayShared trên Cloud đang có sẵn node. */
async function lockWithShared(node) {
  const { sb, ev } = kit;
  kit.reset();
  const { mock } = kit.login("manager");
  mock.setAt(`stores/HNI23/months/${DEC}/dayShared/11`, node);
  ev(`cloudLastSyncedMap = {}; cloudRemoteDaySharedCache = {}; cloudLoadedMonths.add("${DEC}"); cloudMergeHolds.clear(); cloudPendingDirtyKeys.clear();
    db["${DEC}"].days[11] = { ...createEmptyDay(), locked: true, note: "x", ckDvReport: { uploadedAt: 100, items: [{ ref: "A", amount: 1 }] } }; cloudPendingDirtyKeys.add("${DEC}/day/11")`);
  await sb.pushDirtyChangesToCloud(true);
  assert.equal(mock.getAt(`stores/HNI23/months/${DEC}/days/11`).locked, true);
  return mock.getAt(`stores/HNI23/months/${DEC}/dayShared/11`);
}
const report = (uploadedAt) => JSON.stringify({ ckDvReport: { uploadedAt, items: [{ ref: "A", amount: 1 }] } });
const MISSED = "nạp báo cáo đúng lúc khóa sổ";

test("Nhân viên nạp báo cáo đúng lúc khóa sổ: Quản lý được báo, không mất trong im lặng", async () => {
  assert.ok(!(await lockWithShared({ payload: report(200), updatedAt: 5, clientId: "NV" })));
  assert.ok(kit.said(MISSED, "toast"));
  assert.ok(!(await lockWithShared({ payload: report(100), updatedAt: 5, clientId: "NV" })));
  assert.ok(!kit.said(MISSED, "toast"), "báo cáo đã có trong ngày thì không báo");
  assert.ok(!(await lockWithShared({ payload: report(200), updatedAt: 5, clientId: "QL2", byManager: true })));
  assert.ok(!kit.said(MISSED, "toast"), "bản chiếu của máy Quản lý khác thì không báo");
});

test("Khóa sổ mà báo cáo không gửi được qua Telegram: hiện cảnh báo cho Quản lý", async () => {
  const { sb, ev, wait } = kit;
  kit.reset();
  kit.login("manager");
  ev('saveGatewayPublicConfigLocal({ gatewayUrl: "https://gw.example", notifySchedVer: 2, notifyEnabled: true, notifyOnDayLock: true })');
  await kit.stub({ callHniCloudGateway: async () => { throw new Error("Telegram từ chối"); } }, async () => {
    sb.maybeTriggerAutoEodOnLock(12, {});
    await wait(10);
  });
  assert.ok(kit.said("CHƯA gửi được", "toast"));
  assert.ok(kit.said("Telegram từ chối", "toast"));
});
