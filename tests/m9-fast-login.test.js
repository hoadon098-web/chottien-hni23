// V22.5: mở app nhanh — mở ngay bằng số trên máy khi máy chủ xác nhận quyền, chỉ tải tháng hiện tại, tháng khác tải khi mở xem,
// chưa gộp xong số Cloud thì chưa đẩy, mạng chậm thì tự kết nối lại.
"use strict";
const { test } = require("node:test");
const assert = require("node:assert/strict");
const { createSandbox, makeMockFbDb, getVnToday } = require("./helpers/m2-sandbox.js");

const CFG = { apiKey: "AIzaSyTest", databaseURL: "https://test-default-rtdb.asia-southeast1.firebasedatabase.app", storeId: "HNI23", requireCloudLogin: true };
const UID = "u_mgr";
const wait = (ms) => new Promise(r => setTimeout(r, ms));
const mkOf = (y, m) => `${y}-${String(m).padStart(2, "0")}`;

/** Máy Quản lý có sẵn số tháng này; Cloud có tháng này + tháng trước. `gate.block` giữ lại các lượt đọc months/. */
function setup(t, { seen = true, extraCfg = {} } = {}) {
  const sb = createSandbox();
  t.after(() => sb.__clearTimers());
  const { ty, tm, td } = getVnToday(sb);
  const mk = mkOf(ty, tm), prevMk = tm === 1 ? mkOf(ty - 1, 12) : mkOf(ty, tm - 1);
  sb.saveCloudCfgToStorage({ ...CFG, ...extraCfg });
  if (seen) sb.setStoredCloudVerifiedUid(UID, "HNI23", "manager");
  sb.$eval(`
    currentYear = ${ty}; currentMonth = ${tm}; currentTab = "day-${td}";
    db = {}; ensureMonth();
    db["${mk}"].days["1"] = createEmptyDay(); db["${mk}"].days["1"].vals.erp[0] = 100000;
    window.__days = (n, v) => { const d = createEmptyDay(); d.vals.erp[n] = v; return JSON.stringify(extractDayForCloud(d)); };
    window.__meta = JSON.stringify(extractMonthMetaForCloud(db["${mk}"]));
  `);
  const base = JSON.parse(sb.$eval(`JSON.stringify(extractDayForCloud(db["${mk}"].days["1"]))`));
  const cloudDay = JSON.parse(JSON.stringify(base)); cloudDay.vals.erp[1] = 700000; // máy khác đã sửa NV 2
  const prevLast = new Date(ty, tm - 1, 0).getDate();
  const gate = { block: null };
  const reads = [];
  const fb = makeMockFbDb({ stores: { HNI23: { roles: { [UID]: "manager" }, months: {
    [mk]: { meta: { payload: sb.__meta, updatedAt: 1 }, days: { 1: { payload: JSON.stringify(cloudDay), updatedAt: 5 } } },
    [prevMk]: { meta: { payload: sb.__meta, updatedAt: 1 }, days: { 2: { payload: sb.__days(0, 222000), updatedAt: 5 }, [prevLast]: { payload: sb.__days(0, 333000), updatedAt: 5 } } }
  } } } }, { onOnce: async (p) => { reads.push(p); if (gate.block && p.includes("/months")) await gate.block; } });
  sb.__fb = fb;
  sb.__base = JSON.stringify(base);
  sb.$eval(`
    cloudLastSyncedMap["${mk}/day/1"] = window.__base; cloudLastSyncedMap["${mk}/meta"] = window.__meta;
    fbDb = window.__fb; cloudUser = { uid: "${UID}", email: "ql@hni23.vn" }; cloudConnected = true; cloudAuthAttemptSeq = 1;
  `);
  return { sb, fb, gate, reads, mk, prevMk };
}

test("V22.5: mở app trước khi tải xong; sửa lúc đang tải không bị đẩy sớm và không mất số của máy khác", async (t) => {
  const { sb, fb, gate, mk } = setup(t);
  let release;
  gate.block = new Promise(r => { release = r; });
  let ready = false;
  const run = sb.onCloudAuthenticated(false, { onReady: () => { ready = true; } });
  await wait(20);
  assert.equal(ready, true, "mở app khi máy chủ mới xác nhận quyền, số tháng còn đang tải");
  assert.equal(sb.$eval("cloudMergeHolds.size"), 1);

  sb.$eval(`db["${mk}"].days["1"].vals.erp[2] = 900000; cloudPendingDirtyKeys.add("${mk}/day/1");`);
  await sb.pushDirtyChangesToCloud(true);
  assert.equal(fb.ops.filter(o => /\/months/.test(o.path) || (o.keys || []).some(k => /months/.test(k))).length, 0, "chưa gộp xong thì chưa ghi gì vào months/");
  assert.equal(sb.$eval(`cloudPendingDirtyKeys.has("${mk}/day/1")`), true, "thay đổi vẫn nằm trong hàng chờ");

  release();
  assert.equal((await run).ok, true);
  assert.equal(sb.$eval("cloudMergeHolds.size"), 0);
  assert.deepEqual([...sb.$eval(`db["${mk}"].days["1"].vals.erp`)].slice(0, 3), [100000, 700000, 900000]);
  sb.cancelScheduledCloudPush();
  await sb.pushDirtyChangesToCloud(true);
  const cloud = JSON.parse(fb.getAt(`stores/HNI23/months/${mk}/days/1`).payload);
  assert.deepEqual(cloud.vals.erp.slice(0, 3), [100000, 700000, 900000], "Cloud có đủ số của cả hai máy");
});

test("V22.5: chưa từng xác nhận tài khoản này trên máy, hoặc vai trò đã đổi -> không mở sớm", async (t) => {
  for (const role of [null, "staff"]) {
    const { sb, gate } = setup(t, { seen: false });
    if (role) sb.setStoredCloudVerifiedUid(UID, "HNI23", role);
    let release;
    gate.block = new Promise(r => { release = r; });
    let ready = false;
    const run = sb.onCloudAuthenticated(false, { onReady: () => { ready = true; } });
    await wait(20);
    assert.equal(ready, false);
    release();
    assert.equal((await run).ok, true);
  }
});

test("V22.5: mở app chỉ đọc tháng hiện tại, tháng khác đọc khi mở xem (gỡ cả ngày đã xóa trên Cloud)", async (t) => {
  const { sb, reads, mk, prevMk } = setup(t);
  // máy còn ngày 9 của tháng trước, đã đồng bộ, nhưng máy khác đã xóa trên Cloud
  sb.$eval(`
    db["${prevMk}"] = { staff: db["${mk}"].staff, days: { "9": createEmptyDay() } };
    db["${prevMk}"].days["9"].vals.erp[0] = 99000;
    cloudLastSyncedMap["${prevMk}/day/9"] = JSON.stringify(extractDayForCloud(db["${prevMk}"].days["9"]));
  `);
  await sb.onCloudAuthenticated(false);
  const monthReads = reads.filter(p => p.includes("/months/"));
  assert.ok(monthReads.length > 0 && monthReads.every(p => p.includes(`/months/${mk}/`)), monthReads.join(", "));
  assert.equal(reads.some(p => p.endsWith("/months") || /dayPublic|daySlots/.test(p)), false);

  const [y, m] = prevMk.split("-").map(Number);
  sb.$eval(`currentYear = ${y}; currentMonth = ${m};`);
  sb.attachCloudRealtimeListeners();
  assert.equal(await sb.ensureCloudMonthLoaded(prevMk), true);
  assert.equal(sb.$eval(`db["${prevMk}"].days["2"].vals.erp[0]`), 222000);
  assert.equal(sb.$eval(`hasSingleDayMeaningfulData(db["${prevMk}"].days["9"] || createEmptyDay())`), false, "ngày đã xóa trên Cloud không còn trên máy");
  assert.equal(sb.$eval("cloudMergeHolds.size"), 0);

  const before = reads.length;
  assert.equal(await sb.ensureCloudMonthLoaded(prevMk), true);
  assert.equal(reads.length, before, "đã tải trong phiên thì không đọc lại");
});

test("V22.5: 'Tự lấy tồn cuối tháng trước' lấy số mới nhất trên Cloud; không tải được thì hỏi trước", async (t) => {
  const { sb, fb, mk, prevMk } = setup(t);
  await sb.onCloudAuthenticated(false);
  sb.$eval(`monthSettingsUnlocked = true; window.__asked = 0; uiConfirm = async () => { window.__asked++; return false; };`);
  await sb.autoPullPrevMonthDebt();
  assert.equal(sb.$eval(`!!(db["${prevMk}"] && db["${prevMk}"].days["2"])`), true, "tháng trước được tải về trước khi tính");
  assert.equal(sb.__asked, 0);
  const prevERP = sb.$eval(`db["${mk}"].prevERP`);
  assert.equal(prevERP, 333000, "tồn = công nợ ngày cuối tháng trước theo số trên Cloud");

  const realRef = fb.ref;
  fb.ref = (p) => { const r = realRef(p); if (p.includes(prevMk)) r.once = async () => { throw new Error("network"); }; return r; };
  sb.$eval(`db["${mk}"].prevERP = 1;`);
  await sb.autoPullPrevMonthDebt();
  assert.equal(sb.__asked, 1);
  assert.equal(sb.$eval(`db["${mk}"].prevERP`), 1, "người dùng không đồng ý thì giữ nguyên tồn");
});

test("V22.5: quá 6 giây chưa hỏi được quyền -> báo chậm rồi tự kết nối lại và mở app, không cần đăng nhập lại", async (t) => {
  const { sb, fb, gate } = setup(t);
  let hang = true;
  const realRef = fb.ref;
  fb.ref = (p) => { const r = realRef(p); if (hang && p.includes("/roles/")) r.once = () => new Promise(() => {}); return r; };
  let authCb;
  sb.__cap = (cb) => { authCb = cb; };
  sb.$eval(`fbAuth = { onAuthStateChanged: (cb) => { window.__cap(cb); return () => {}; }, currentUser: cloudUser }; showCloudLoginGate(true, "");`);
  sb.attachCloudAuthStateListener(() => {});
  const run = authCb({ uid: UID, email: "ql@hni23.vn" });
  await wait(10);
  sb.__scheduledTimers.find(x => x.ms === 6000 && !x.cleared && !x.fired).fn();
  await run;
  assert.ok(sb.__els.get("gateCloudErr").textContent.includes("tự kết nối lại"));
  assert.equal(sb.document.body.classList.contains("cloud-gate-locked"), true);

  hang = false;
  gate.block = null;
  const retry = sb.__scheduledTimers.find(x => x.ms === 1500 && !x.cleared && !x.fired);
  assert.ok(retry, "đã hẹn tự thử lại sau 1,5 giây");
  retry.fn();
  await wait(60);
  assert.equal(sb.$eval(`isCloudGateUnlocking || !document.body.classList.contains("cloud-gate-locked")`), true, "tự mở app khi kết nối được");
  assert.equal(sb.$eval("cloudServerRole"), "manager");
});

test("V22.5: App Check chậm không chặn mở app, trừ khi cấu hình appCheckEnforced", async (t) => {
  for (const enforced of [false, true]) {
    const { sb } = setup(t, { extraCfg: { appCheckSiteKey: "site-key", ...(enforced ? { appCheckEnforced: true } : {}) } });
    sb.$eval(`activateAppCheckOnInstance = () => new Promise(() => {});`);
    let ready = false;
    sb.onCloudAuthenticated(false, { onReady: () => { ready = true; } });
    await wait(30);
    assert.equal(ready, !enforced, `appCheckEnforced=${enforced}`);
  }
});

test("V22.5: khung đăng nhập popup của Google được báo 'không có' ngay để Firebase khỏi chờ", (t) => {
  const sb = createSandbox();
  t.after(() => sb.__clearTimers());
  sb.$eval("skipFirebaseAuthPopupFrame()");
  let timedOut = false;
  sb.__opts = { ontimeout: () => { timedOut = true; } };
  sb.$eval(`window.gapi.load("gapi.iframes", window.__opts)`);
  assert.equal(timedOut, true);
});

test("V23.0: dò tên đăng nhập chỉ 1 yêu cầu Gateway", async (t) => {
  const { sb, fb } = setup(t, { extraCfg: { gatewayUrl: "https://gw.example.workers.dev" } });
  sb.$eval(`location = { protocol: "https:", hostname: "x.vn", origin: "https://x.vn", href: "https://x.vn/" };`);
  const sent = [];
  sb.__reply = {};
  sb.fetch = async (url, o) => { sent.push(JSON.parse(o.body)); return { ok: true, status: 200, json: async () => sb.__reply }; };
  sb.__reply = { ok: false, error: "ALIAS_NOT_FOUND", all: true };
  assert.equal((await sb.resolveLoginEmail("nv.an", "Pw12345")).email, sb.normalizeLoginId("nv.an"));
  assert.equal(sent.length, 1);
  assert.equal(sent[0].loginKey, "nv,an");
  assert.match(sent[0].aliasKey, /^p_/);

  // khóa kiểu cũ -> báo lại để chuyển sang khóa gắn mật khẩu
  const hKey = sb.loginAliasHashKey("nv.an", "HNI23");
  sb.__reply = { ok: true, email: "nv.an.t1@hni23.local", aliasKey: hKey, all: true };
  assert.deepEqual([...(await sb.resolveLoginEmail("nv.an", "Pw12345")).legacyKeys], [hKey]);
});

test("V23.1: Gateway lỗi thì không đọc khóa tra cứu trên Firebase; tài khoản thường vẫn vào, tài khoản mã tạm được báo đúng lý do", async (t) => {
  const { sb, fb } = setup(t, { extraCfg: { gatewayUrl: "https://gw.example.workers.dev" } });
  sb.$eval(`location = { protocol: "https:", hostname: "x.vn", origin: "https://x.vn", href: "https://x.vn/" };`);
  sb.fetch = async () => ({ ok: false, status: 502, json: async () => ({}) });
  const aliasReads = [];
  const realRef = fb.ref;
  fb.ref = (p) => { if (p.includes("loginAlias")) aliasReads.push(p); return realRef(p); };
  sb.__try = (em, pw) => {
    if (em === sb.normalizeLoginId("nv.thuong") && pw === "Dung12345") return { user: { uid: "u1", email: em } };
    throw Object.assign(new Error("x"), { code: "auth/invalid-credential" });
  };
  sb.$eval(`fbAuth = { signInWithEmailAndPassword: async (em, pw) => window.__try(em, pw) };`);

  assert.equal((await sb.signInWithLoginId("nv.thuong", "Dung12345")).user.uid, "u1");
  await assert.rejects(() => sb.signInWithLoginId("nv.matam", "Dung12345"), /Chưa kiểm tra được mã tạm/);
  assert.deepEqual(aliasReads, []);

  // Gateway chạy tốt mà vẫn sai -> giữ thông báo sai mật khẩu như cũ
  sb.fetch = async () => ({ ok: true, status: 200, json: async () => ({ ok: false, error: "ALIAS_NOT_FOUND", all: true }) });
  await assert.rejects(() => sb.signInWithLoginId("nv.matam", "Dung12345"), { code: "auth/invalid-credential" });
});

test("V23.0: máy đã từng vào bằng tên này thì đăng nhập thẳng; mật khẩu sai hoặc bị từ chối quyền thì dò lại", async (t) => {
  const { sb } = setup(t);
  const looked = [], tried = [];
  sb.__look = (u) => looked.push(u);
  sb.__try = (em, pw) => { tried.push(em); if (pw !== "Dung123") throw Object.assign(new Error("x"), { code: "auth/invalid-credential" }); return { user: { uid: "u1", email: em } }; };
  sb.$eval(`
    resolveLoginEmail = async (u) => { window.__look(u); return { email: normalizeLoginId(u), legacyKeys: [] }; };
    fbAuth = { signInWithEmailAndPassword: async (em, pw) => window.__try(em, pw) };
  `);
  await sb.signInWithLoginId("nv.an", "Dung123");
  assert.equal(looked.length, 1);
  await sb.signInWithLoginId("nv.an", "Dung123");
  assert.equal(looked.length, 1, "lần sau không dò nữa");
  await assert.rejects(() => sb.signInWithLoginId("nv.an", "Sai999"));
  assert.equal(looked.length, 2, "sai mật khẩu -> dò mã tạm như thường");
  assert.equal(String(sb.localStorage.getItem("hni23_direct_login_ids_v1")).includes("nv.an"), false, "không lưu tên đăng nhập dạng chữ");
  sb.forgetDirectLoginIds();
  await sb.signInWithLoginId("nv.an", "Dung123");
  assert.equal(looked.length, 3);
});
