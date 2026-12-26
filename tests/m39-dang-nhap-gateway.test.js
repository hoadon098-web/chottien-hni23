"use strict";
// V27.3: rà toàn bộ phần đăng nhập, tin tự động, Google Drive và sao lưu. Mỗi bài dựng lại lỗi đã tìm thấy.
// @seams emitSignal, uiConfirm, shouldRequireCloudLoginGate, firebaseSdk, getSavedCloudConfig
const test = require("node:test");
const assert = require("node:assert/strict");
const { makeKit, makeMockFbDb } = require("./helpers/app-kit.js");
const { day, jwt, loadGateway, makeWorld, vnMs } = require("./helpers/drive-world.js");

const kit = makeKit();
const { sb, ev, $ } = kit;
test.after(() => { sb.detachCloudListeners(); kit.done(); });
let gw;
test.before(async () => { gw = await loadGateway(); });
test.beforeEach(() => { gw.clearTokenCacheForTest(); gw.clearAliasRateCacheForTest(); });

/** Cửa hàng giả bật tin tự động. */
function notifying(over, store) {
  const w = makeWorld(store);
  w.db.stores.HNI23.securityPublic = { payload: JSON.stringify({ gatewayCfg: { notifySchedVer: 2, notifyEnabled: true, autoCronEod: true, storeName: "HNI23", ...over } }) };
  return w;
}
const post = (w, path, body, uid = "ad", ip = "1.1.1.1") => gw.handleGatewayRequest(new Request(`https://gw.example${path}`, {
  method: "POST", headers: { Authorization: `Bearer ${jwt(uid)}`, "CF-Connecting-IP": ip }, body: JSON.stringify({ storeId: "HNI23", ...body })
}), w.env, null, { fetch: w.fetch, now: () => w.now }).then(async (r) => ({ status: r.status, body: await r.json() }));

// ---------------- Đăng nhập, phiên làm việc ----------------
test("Đăng xuất khi còn số chưa gửi: nói rõ máy sẽ bị xóa số, tải file sao lưu trước; tải lỗi mà chọn ở lại thì chưa đăng xuất", async () => {
  kit.reset(); const { user } = kit.login("region", { db: makeMockFbDb({}) }); assert.ok(user);
  const asked = [], saved = [];
  const stubs = (saveOk, answers) => ({
    shouldRequireCloudLoginGate: () => true,
    uiConfirm: async (m) => { asked.push(m); return answers.shift(); },
    emitSignal: (n, f) => { if (n === "saveLocalCopy") { saved.push(f); return saveOk; } return undefined; }
  });
  const dirty = () => ev(`cloudPendingDirtyKeys.add("2026-12/day/12"); cloudPushNeedsRetry = true; 0`);
  dirty(); await kit.stub(stubs(false, [true, true, false]), async () => { assert.equal(await sb.signOutFirebaseCloud("", {}), false); });
  assert.ok(ev("cloudUser"), "chưa có file thì chưa được xóa máy");
  assert.match(asked[1], /XÓA dữ liệu trên máy này/); assert.match(asked[2], /MẤT các số này/);
  assert.match(saved[0], /^So_Chua_Gui_Cloud_.*\.json$/);
  ev("cloudPendingDirtyKeys.clear(); cloudPushNeedsRetry = false; 0");
});

test("Địa chỉ Gateway do Quản lý ghi trên Cloud không thay được địa chỉ có sẵn trong bản Web", async () => {
  kit.reset();
  ev(`localStorage.setItem("hni23_gateway_public_cfg_v1", JSON.stringify({ gatewayUrl: "https://may-la.example" })); 0`);
  const url = (cfg) => kit.stub({ getSavedCloudConfig: () => cfg }, () => sb.getGatewayPublicConfig().gatewayUrl);
  assert.match(await url({ gatewayUrl: "https://gw.hni23.example", requireCloudLogin: true }), /^https:\/\/gw\.hni23\.example/);
});

test("Đổi mật khẩu sau mã tạm khi đăng nhập đã lâu: hỏi mật khẩu tạm rồi đổi tiếp; chưa lưu được tên đăng nhập thì chưa đổi mật khẩu", async () => {
  kit.reset();
  const { user } = kit.login("staff", { db: makeMockFbDb({ stores: { HNI23: { mustChangePw: { "u-staff": true } } } }) });
  let fresh = false; const saved = [];
  user.updatePassword = async (p) => { if (!fresh) throw Object.assign(new Error("cũ"), { code: "auth/requires-recent-login" }); saved.push(p); };
  user.reauthenticateWithCredential = async (c) => { if (c.pw !== "tam12345") throw Object.assign(new Error("sai"), { code: "auth/wrong-password" }); fresh = true; };
  const sdk = { auth: { EmailAuthProvider: { credential: (e, pw) => ({ e, pw }) } }, database: { ServerValue: { TIMESTAMP: 5 } } };
  await kit.stub({ firebaseSdk: () => sdk }, async () => {
    kit.set("sessionLoginPwForAlias", "");
    await sb.checkMustChangePassword("HNI23");
    kit.setVal("fcpNew", "mat-khau-moi-1"); kit.setVal("fcpNew2", "mat-khau-moi-1");
    await sb.submitForceChangePw();
    assert.match($("fcpErr").textContent, /nhập mật khẩu tạm/); assert.ok($("fcpOld")); assert.deepEqual(saved, []);
  });
});

// ---------------- Gateway: tài khoản ----------------
test("Người lạ dò tên đăng nhập từ máy khác không khóa được chủ tài khoản", async () => {
  const w = makeWorld({ loginAlias: { "nv,an": { email: "nv.an.t1@hni23.local", at: 1 } } });
  w.env.ALIAS_KEY_RATE_LIMIT_MAX = "2"; w.env.ALIAS_RATE_LIMIT_MAX = "50";
  const go = (ip) => post(w, "/api/auth/resolve-alias", { aliasKey: "p_" + "a".repeat(40), loginKey: "nv,an" }, "ad", ip).then(r => r.status);
  assert.deepEqual([await go("9.9.9.9"), await go("9.9.9.9"), await go("9.9.9.9")], [200, 200, 429]);
  gw.clearAliasRateCacheForTest();
  assert.equal(await go("5.5.5.5"), 200);
});

test("Không đặt lại được mật khẩu của người đang là Admin cửa hàng khác", async () => {
  const w = makeWorld();
  w.db.stores.HNI23.roles.nv = "staff"; w.db.stores.HNI99 = { roles: { nv: "region" } };
  const r = await post(w, "/api/admin/reset-password", { uid: "nv", newPassword: "MatKhau12" });
  assert.equal(r.status, 403); assert.equal(r.body.error, "TARGET_IS_ADMIN_OTHER_STORE");
  assert.equal(w.db.stores.HNI23.mustChangePw, undefined);
});

// ---------------- Gateway: tin tự động ----------------
test("Hai nơi nhận mà một nơi lỗi: báo cáo tuần và ca 1 giữ lại phần thiếu, lượt sau chỉ gửi nơi còn thiếu", async () => {
  for (const [hm, date, over] of [["08:00", "2026-12-28", { weeklyReport: true }], ["16:00", "2026-12-25", { remindPending: true, remindHourVN: 16 }]]) {
    const w = notifying(over, { notifySecrets: { tgBotToken: "BOT", tgChatId: "-1,-2" } });
    if (over.remindPending) w.db.stores.HNI23.months["2026-12"].days[25] = day({ staffConfirms: [] });
    w.tgDown = ["-2"];
    const run = (at) => { w.now = vnMs(at, date); return gw.runScheduledEod(null, w.env, { fetch: w.fetch, now: () => w.now }); };
    await run(hm);
    assert.deepEqual([...new Set(w.tgTo)], ["-1"], hm);
    w.tgDown = null; w.tgTo.length = 0;
    await run(`${hm.slice(0, 2)}:15`);
    assert.deepEqual([...new Set(w.tgTo)], ["-2"], `${hm}: chỉ gửi tiếp nơi còn thiếu`);
    w.tgTo.length = 0; await run(`${hm.slice(0, 2)}:30`); assert.deepEqual(w.tgTo, []);
  }
});

test("Báo cáo tuần vẫn gửi khi tắt tổng kết cuối ngày", async () => {
  const w = notifying({ autoCronEod: false, weeklyReport: true, remindPending: false });
  await w.eod("08:00", "2026-12-28");
  assert.equal(w.tg.length, 1);
});

test("Hẹn tổng kết 23:59 thì lượt 23:45 gửi; hẹn 00:30 thì gửi tổng kết của ngày vừa hết", async () => {
  let w = notifying({ eodHourVN: 23, eodMinuteVN: 59, remindPending: false });
  await w.eod("23:30"); assert.equal(w.tg.length, 0);
  await w.eod("23:45"); assert.equal(w.tg.length, 1);
  w = notifying({ eodHourVN: 0, eodMinuteVN: 30, remindPending: false });
  await w.eod("00:15", "2026-12-26"); assert.equal(w.tg.length, 0);
  await w.eod("00:30", "2026-12-26"); assert.equal(w.tg.length, 1); assert.match(w.tg[0], /25\/12\/2026/);
});

test("Số liệu đổi sau khi chốt ca: tin tự động và lệnh tra cứu ghi số lệch hiện tại", async () => {
  const { currentDiff } = await import(require("node:url").pathToFileURL(require("node:path").resolve(__dirname, "../worker/src/07-cron-eod.js")).href);
  const cf = { ts: 1, time: "21:00", nop: 5000000, diff: 0, sig: "5000000|5000000" };
  assert.equal(currentDiff(cf, 5000000, 5000000), 0);
  assert.equal(currentDiff(cf, 5500000, 5000000), -500000);
  assert.equal(currentDiff({ ts: 1, diff: -7 }, 5500000, 5000000), -7, "bản cũ không có dấu số thì giữ số đã ghi");
});

test("Máy trong cửa hàng không dùng được khóa chống trùng của tin báo lỗi Drive", () => {
  assert.equal(gw.isReservedNotifyDedupeKey("drive_fail_2026_12_d25", false), true);
});

// ---------------- Google Drive, sao lưu ----------------
test("Drive mất kết nối 2 ngày rồi kết nối lại: báo cáo và bản sao lưu của các ngày lỡ được lưu bù", async () => {
  const w = makeWorld();
  Object.assign(w.db.stores.HNI23.months["2026-12"].days, { 24: day({ vals: { erp: [1000] } }) });
  w.fail = "authError";
  await w.backup("2026-12-25"); await w.cron("05:00", "2026-12-25"); await w.cron("23:15", "2026-12-25");
  await w.backup("2026-12-26"); await w.cron("05:00", "2026-12-26"); await w.cron("23:15", "2026-12-26");
  assert.equal(w.paths().length, 0);
  assert.ok(Object.keys(w.db.gatewayDrive.HNI23.missed).length >= 3, JSON.stringify(w.db.gatewayDrive.HNI23.missed));
  w.fail = null;
  await w.backup("2026-12-27");
  for (const hm of ["05:00", "05:15", "05:30", "05:45", "06:00", "06:15"]) await w.cron(hm, "2026-12-27");
  const names = w.paths().join("\n");
  for (const d of ["2026-12-24", "2026-12-25"]) assert.match(names, new RegExp(`BaoCao_${d}`));
  // Bản lưu lúc 02:00 sáng mang tên ngày số liệu, tức ngày hôm trước.
  for (const d of ["2026-12-24", "2026-12-25", "2026-12-26"]) assert.match(names, new RegExp(`SaoLuu_${d}`));
  assert.deepEqual(Object.keys(w.db.gatewayDrive.HNI23.missed || {}), []);
});

test("Cửa hàng 60 tháng số liệu: bản sao lưu đêm chia ra nhiều lượt, không lượt nào vượt 50 lần gọi mạng, bản cuối đủ tháng", async () => {
  const w = makeWorld();
  for (let i = 0; i < 60; i++) w.db.stores.HNI23.months[`${2021 + Math.floor(i / 12)}-${String(i % 12 + 1).padStart(2, "0")}`] = { days: { 5: day() } };
  const manifest = () => [...w.bucket.objs.keys()].find(k => /manifest/.test(k));
  let runs = 0;
  for (const hm of ["02:00", "02:15", "02:30", "02:45", "03:00", "03:15"]) {
    if (manifest()) break;
    runs++; assert.ok(await w.tick(hm, "2026-12-26") <= 50, `lượt ${hm}`);
  }
  assert.ok(runs > 1 && manifest(), "phải xong sau vài lượt");
  const months = Object.keys(w.db.stores.HNI23.months).length;
  assert.equal([...w.bucket.objs.keys()].filter(k => /\d{4}-\d{2}\.json/.test(k) || /months?\//.test(k)).length >= months, true);
});
