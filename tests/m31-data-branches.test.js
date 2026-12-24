"use strict";
// V25.3: bảng nhánh dữ liệu khớp Rules và mã nguồn; Gateway dọn nhật ký, dấu cũ; thu quyền xóa hết thông tin còn sót.
// @seams regionRevokeRole
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { generateKeyPairSync } = require("node:crypto");
const { pathToFileURL } = require("node:url");
const { makeKit } = require("./helpers/app-kit.js");

const ROOT = path.resolve(__dirname, "..");
const read = (f) => fs.readFileSync(path.join(ROOT, f), "utf8");
const worker = (f) => import(pathToFileURL(path.join(ROOT, "worker/src", f)).href);
const kit = makeKit();
const { sb } = kit;
test.after(() => { sb.stopAccountWatchers(); sb.stopActiveDevicesWatcher(); kit.done(); });

test("Bảng nhánh dữ liệu trong README đủ và đúng với Rules, app và Gateway", () => {
  const documented = new Set([...read("src/js/modules/cloud-sync/README.md").matchAll(/^\| `([A-Za-z/]+)` \|.*\|.*\|.*\|.*\|$/gm)].map(m => m[1]));
  const store = JSON.parse(read("src/firebase.rules.json")).rules.stores.$storeId;
  const names = (o) => Object.keys(o).filter(k => !k.startsWith(".") && !k.startsWith("$"));
  const inRules = [...names(store).filter(k => k !== "months"), ...names(store.months.$mk).map(k => `months/${k}`)];
  const inCode = new Set();
  const walk = (dir) => fs.readdirSync(path.join(ROOT, dir), { withFileTypes: true }).forEach(e => {
    if (e.isDirectory()) return walk(`${dir}/${e.name}`);
    if (!e.name.endsWith(".js")) return;
    for (const m of read(`${dir}/${e.name}`).matchAll(/stores\/\$\{[^`]*?\}\/(?:(months)\/\$\{[^`]*?\}\/)?([A-Za-z]+)/g)) if (m[2] !== "months") inCode.add(m[1] ? `months/${m[2]}` : m[2]);
  });
  walk("src/js"); walk("worker/src");
  assert.ok(inCode.size > 20, `chỉ thấy ${inCode.size} nhánh trong mã`);
  assert.deepEqual([...inRules, ...inCode].filter(k => !documented.has(k)), [], "nhánh chưa có trong bảng");
  assert.deepEqual([...documented].filter(k => !inRules.includes(k) && !inCode.has(k)), [], "nhánh trong bảng nhưng không còn dùng");
});

const NOW = Date.parse("2026-12-23T21:05:00Z"); // 04:05 ngày 24/12 giờ VN
const DAY = 86400000;
async function runCleanup(storeData, { now = NOW, bucket, fail } = {}) {
  const C = await worker("16-cron-cleanup.js"); const db = await worker("02-google-auth-rtdb.js"); db.clearTokenCacheForTest?.();
  const { privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048, privateKeyEncoding: { type: "pkcs8", format: "pem" }, publicKeyEncoding: { type: "spki", format: "pem" } });
  const J = (v, status = 200) => new Response(JSON.stringify(v), { status });
  const fetch = async (url, o = {}) => {
    const u = new URL(String(url));
    if (u.hostname === "oauth2.googleapis.com") return J({ access_token: "tok", expires_in: 3600 });
    const branch = u.pathname.replace(/^\/stores\/hni23\/|\.json$/g, "");
    if (fail === branch) return J({ error: "hỏng" }, 500);
    if (o.method === "PATCH") { for (const [k, v] of Object.entries(JSON.parse(o.body))) { assert.equal(v, null); delete storeData[branch][k]; } return J({}); }
    assert.equal(o.method || "GET", "GET");
    return J(storeData[branch] ?? null);
  };
  const env = { FIREBASE_PROJECT_ID: "t", FIREBASE_DB_URL: "https://db.test", FIREBASE_CLIENT_EMAIL: "a@t.iam", FIREBASE_PRIVATE_KEY: privateKey, CRON_EOD_STORE_IDS: "hni23", BACKUP_BUCKET: bucket };
  return C.runScheduledCleanup(null, env, { fetch, now: () => now });
}
const okBucket = { head: async (k) => (/2026-12-24/.test(k) ? {} : null) };
const makeStore = async () => {
  const { auditPushKey } = await worker("05-admin-users.js");
  const push = (ms) => auditPushKey(ms);
  const at = { cu: push(Date.parse("2025-12-20T00:00:00Z")), moi: push(Date.parse("2025-12-28T00:00:00Z")) };
  return { at, data: {
    audit: { [at.cu]: 1, [at.moi]: 1, "1700000000000_abcd1234": 1, [`${NOW - DAY}_abcd1234`]: 1, "khoa-la": 1 },
    notifySent: { cu: { ok: true, sentAt: new Date(NOW - 121 * DAY).toISOString() }, moi: { ok: true, sentAt: new Date(NOW - 119 * DAY).toISOString() }, khongGio: { ok: true } },
    notifyFailed: { cu: { lastAt: NOW - 200 * DAY } },
    aliasRate: { ip_cu: { windowStart: NOW - 2 * DAY, count: 5 }, ip_moi: { windowStart: NOW - 1000, count: 1 } }
  } };
};

test("Dọn đêm: xóa nhật ký quá 12 tháng và dấu cũ, giữ phần còn hạn và dòng không rõ thời gian", async () => {
  const { at, data } = await makeStore();
  const r = await runCleanup(data, { bucket: okBucket });
  assert.deepEqual(Object.keys(data.audit).sort(), [at.moi, `${NOW - DAY}_abcd1234`, "khoa-la"].sort());
  assert.deepEqual(Object.keys(data.notifySent), ["moi", "khongGio"]);
  assert.deepEqual(data.notifyFailed, {}); assert.deepEqual(Object.keys(data.aliasRate), ["ip_moi"]);
  assert.deepEqual(r.processed, [{ storeId: "hni23", ok: true, removed: { notifySent: 1, notifyFailed: 1, aliasRate: 1, notifyRate: 0, audit: 2 } }]);
});

test("Dọn đêm: chưa có bản sao lưu đêm nay thì không đụng nhật ký; ngoài giờ thì không làm gì; Firebase lỗi thì báo", async () => {
  for (const bucket of [undefined, { head: async () => null }]) {
    const { data } = await makeStore(); await runCleanup(data, { bucket });
    assert.equal(Object.keys(data.audit).length, 5); assert.equal(data.notifySent.cu, undefined);
  }
  const { data } = await makeStore();
  for (const now of [NOW - 3600000, NOW + 15 * 60000]) assert.equal((await runCleanup(data, { now, bucket: okBucket })).skipped, "OUTSIDE_WINDOW");
  assert.equal(Object.keys(data.audit).length, 5);
  const bad = await runCleanup(data, { bucket: okBucket, fail: "audit" }); assert.equal(bad.ok, false); assert.equal(bad.processed[0].ok, false);
});

test("Thu quyền: xóa hết thông tin của tài khoản đó, giữ dấu đăng xuất, không đụng tài khoản cùng tên khác", async () => {
  kit.reset();
  const of = (v) => ({ U1: v, U2: v });
  const { mock } = kit.login("region", { data: { stores: { HNI23: {
    roles: of("staff"), roleNames: of("845010 — Toán"), staffSlots: of("2"), mustChangePw: of(true), kick: of(5),
    lastLogin: { U1: { at: 1, by: "845010.tcu@hni23.local" }, U2: { at: 2, by: "845010.tmoi@hni23.local" } },
    loginAlias: { p_cu: { email: "845010.tcu@hni23.local", at: 1 }, p_moi: { email: "845010.tmoi@hni23.local", at: 2 } }
  } } } });
  kit.answers.confirm.push(true);
  await sb.regionRevokeRole("U1");
  const s = (p) => mock.getAt(`stores/HNI23/${p}`);
  for (const b of ["roles", "roleNames", "staffSlots", "lastLogin", "mustChangePw"]) { assert.ok(!s(`${b}/U1`), b); assert.ok(s(`${b}/U2`), b); }
  assert.equal(s("kick/U1"), 5); assert.ok(!s("loginAlias/p_cu")); assert.ok(s("loginAlias/p_moi"));
});
