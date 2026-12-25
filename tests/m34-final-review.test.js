"use strict";
// V25.6: các lỗi tìm thấy ở lượt rà soát toàn dự án (nén tháng cũ, sao lưu tháng, tin NV chốt, báo cáo Telegram).
const test = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");
const { pathToFileURL } = require("node:url");
const { makeKit } = require("./helpers/app-kit.js");

const kit = makeKit();
const { sb, ev } = kit;
test.after(() => { sb.detachCloudListeners(); kit.done(); });
test.beforeEach(() => { kit.reset(); ev("gwProcessedQueueKeys.clear()"); });

const OLD = "2026-05", ROOT = "stores/HNI23";
const makeDay = (fn = () => {}) => { const d = JSON.parse(JSON.stringify(ev("createEmptyDay()"))); fn(d); return sb.extractDayForCloud(d); };

/** Tháng cũ: máy còn số cũ (100.000), Cloud đã có số mới (900.000) và phần NV. Đọc tháng từ Cloud bị lỗi mạng. */
function seedOldMonth() {
  const { mock } = kit.login("region");
  const node = (d) => ({ payload: JSON.stringify(d), updatedAt: 1000, clientId: "MAY-KHAC" });
  mock.setAt(`${ROOT}/months/${OLD}/days/3`, node(makeDay((d) => { d.vals.erp[0] = 900000; })));
  mock.setAt(`${ROOT}/months/${OLD}/dayStaff/3/0`, node({ vals: { erp: 900000 } }));
  const local = makeDay((d) => { d.vals.erp[0] = 100000; d.calcLog = { a: "1+1" }; });
  ev(`db["${OLD}"] = { ...JSON.parse(JSON.stringify(ensureMonth())), prunedAt: 0, backedUpAt: 0, days: { 3: ${JSON.stringify(local)} } }`);
  const real = mock.ref.bind(mock);
  let reads = 0;
  kit.set("fbDb", { ...mock, ref: (p) => {
    const r = real(p);
    if (p === `${ROOT}/months/${OLD}` && reads++ === 0) r.once = async () => { throw new Error("network_down"); };
    return r;
  } });
  return mock;
}

test("Nén tháng cũ khi không đọc được Cloud: dừng lại, không ghi đè số mới trên Cloud", async () => {
  const mock = seedOldMonth();
  sb.markMonthBackedUp(OLD);
  const r = await sb.pruneOldMonthData(OLD, { silent: true });
  assert.equal(r.ok, false);
  assert.equal(r.skipped, "pull_failed");
  assert.equal(JSON.parse(mock.getAt(`${ROOT}/months/${OLD}/days/3`).payload).vals.erp[0], 900000);
  assert.ok(mock.getAt(`${ROOT}/months/${OLD}/dayStaff/3/0`), "phần NV gửi phải còn");
  assert.equal(ev(`Number(db["${OLD}"].prunedAt) || 0`), 0);
});

test("Sao lưu tháng khi không đọc được Cloud: vẫn tải file nhưng không ghi là đã sao lưu", async () => {
  seedOldMonth();
  let files = 0;
  const r = await kit.stub({ downloadBlobFile: () => { files++; } }, () => sb.downloadMonthBackupDirect(OLD));
  assert.equal(files, 1);
  assert.equal(r.ok, true);
  assert.equal(r.cloudFailed, true);
  assert.equal(sb.isMonthBackedUp(OLD), false);
});

test("Tin NV chốt trong hàng chờ: gửi lỗi thì giữ lại, gửi được mới xóa, tin quá 3 ngày mà vẫn lỗi thì bỏ", async () => {
  const { mock } = kit.login("manager");
  const item = (at) => ({ eventType: "staff_close", title: "t", text: "NV chốt", byUid: "u-nv", createdAt: at });
  const now = ev("Date.now()");
  mock.setAt(`${ROOT}/notifyQueue/staff_close_a`, item(now));
  mock.setAt(`${ROOT}/notifyQueue/staff_close_cu`, item(now - 4 * 86400000));
  let sent = 0;
  const real = mock.ref.bind(mock);
  kit.set("fbDb", { ...mock, ref: (p) => { const r = real(p); r.on = (_e, cb) => { if (mock.getAt(p)) cb({ val: () => mock.getAt(p) }); }; return r; } });
  await kit.stub({ dispatchHniNotification: async () => { sent++; throw new Error("gateway lỗi"); } }, async () => { sb.startNotifyQueueWatcher("HNI23"); await kit.wait(30); });
  assert.equal(sent, 2);
  assert.ok(mock.getAt(`${ROOT}/notifyQueue/staff_close_a`), "gửi lỗi phải giữ lại");
  assert.equal(mock.getAt(`${ROOT}/notifyQueue/staff_close_cu`), null);
  sb.stopNotifyQueueWatcher(); ev("gwProcessedQueueKeys.clear()"); // như máy khác / mở lại app
  await kit.stub({ dispatchHniNotification: async () => { sent++; return { ok: true }; } }, async () => { sb.startNotifyQueueWatcher("HNI23"); await kit.wait(30); });
  assert.equal(sent, 3);
  assert.equal(mock.getAt(`${ROOT}/notifyQueue/staff_close_a`), null);
  sb.stopNotifyQueueWatcher();
});

test("Telegram: tổng tiền tính cả khoản thẻ NV xin nhận còn chờ duyệt, bằng đúng số trong app", async () => {
  const gw = await import(pathToFileURL(path.resolve(__dirname, "../worker/src/index.js")).href);
  const day = makeDay((d) => {
    d.vals.erp[0] = 1000000; d.vals.erp[1] = 500000; d.vals.payoo[1] = 200000;
    d.cardItems = [{ id: "MP_1", key: "payoo", staffIdx: 1, amount: 200000, detail: "x" }];
    d.cardClaims[0] = [{ id: "MP_1", from: 1, ts: 5 }];
    d.cardPool = [{ id: "MP_2", key: "payoo", amount: 70000, detail: "y", owner: -1, ownerName: "" }];
    d.cardClaims[1] = [{ id: "MP_2", from: -1, ts: 6 }];
  });
  ev(`ensureMonth().days[12] = ${JSON.stringify(day)}; invalidatePerfCaches();`);
  const c = sb.calcDay(12);
  const merged = gw.mergeCronDay({ payload: JSON.stringify(day), updatedAt: 1000 }, null);
  assert.equal(c.tongChot, 1230000);
  const txt = gw.buildCronEodReportText({ storeName: "HNI23", dateStr: "12/12/2026", dayObj: merged, monthStaff: ["An", "Bình"] });
  assert.ok(txt.includes(`💰 Tổng nộp: ${c.tongChot.toLocaleString("vi-VN")}đ`), txt);
});

test("Telegram: số đổi sau khi NV chốt thì báo số lệch hiện tại, không ghi khớp", async () => {
  const gw = await import(pathToFileURL(path.resolve(__dirname, "../worker/src/index.js")).href);
  const dayObj = { vals: { erp: [600000, 0, 0, 0, 0, 0, 0, 0, 0] }, staffDenoms: [[1]], staffConfirms: [{ ts: 1, time: "21:00", diff: 0, sig: "500000|500000" }] };
  const txt = gw.buildCronEodReportText({ storeName: "HNI23", dateStr: "12/12/2026", dayObj, monthStaff: ["An"] });
  assert.ok(/An 21:00 .*số đã đổi sau khi chốt, nay lệch -100\.000đ/.test(txt), txt);
  const same = gw.buildCronEodReportText({ storeName: "HNI23", dateStr: "12/12/2026", dayObj: { ...dayObj, vals: { erp: [500000] } }, monthStaff: ["An"] });
  assert.ok(/An 21:00 .*khớp/.test(same), same);
});

test("Máy lâu không mở: ngày trên máy giống mốc đồng bộ của bản app cũ thì không báo nhầm xung đột; có sửa thật thì vẫn cất lại", () => {
  const mk = "2026-12", key = `${mk}/day/5`;
  const local = sb.extractDayForCloud(ev("createEmptyDay()")); local.vals.erp[2] = 66480000; local.locked = true;
  const oldBase = { ...local }; delete oldBase.autoLocked; delete oldBase.debtMerge; // mốc do bản app cũ lưu, chưa có trường mới
  const remote = JSON.parse(JSON.stringify(local)); remote.vals.erp[2] = 108250000;
  const run = (erp) => {
    kit.login("manager");
    ev(`cloudLastSyncedMap = { "${key}": ${JSON.stringify(JSON.stringify(oldBase))} }; cloudRemoteDayStaffCache = {}; cloudRemoteDaySharedCache = {}; localStorage.removeItem(CLOUD_CONFLICT_STORAGE_KEY); db["${mk}"].days[5] = ${JSON.stringify(local)}; db["${mk}"].days[5].vals.erp[2] = ${erp}`);
    sb.applyRemoteDayNode(mk, "5", { payload: JSON.stringify(remote), updatedAt: Date.now(), clientId: "MAY-KHAC" });
    assert.equal(ev(`db["${mk}"].days[5].vals.erp[2]`), 108250000);
    return ev("getCloudConflictBackups().length");
  };
  assert.equal(run(66480000), 0);
  assert.equal(run(70000000), 1);
});
