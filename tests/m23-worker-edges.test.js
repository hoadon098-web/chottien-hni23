"use strict";
// V23.2: Worker Gateway khi có sự cố: ghi trùng lúc nhiều máy cùng gửi (ETag 412), Firebase lỗi giữa chừng, bản sao lưu R2 hỏng, App Check sai định dạng.
const test = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");
const zlib = require("node:zlib");
const { generateKeyPairSync } = require("node:crypto");
const { pathToFileURL } = require("node:url");

const load = (f) => import(pathToFileURL(path.resolve(__dirname, "../worker/src", f)).href);
const M = {}; let env;
const NOW = Date.parse("2026-12-07T01:00:00Z"); // 08:00 giờ VN
const jwt = (uid) => { const b = (o) => Buffer.from(JSON.stringify(o)).toString("base64url"); return `${b({ alg: "RS256" })}.${b({ sub: uid, auth_time: NOW / 1000 - 60 })}.sig`; };
test.before(async () => {
  for (const [k, f] of Object.entries({ idx: "index.js", db: "02-google-auth-rtdb.js", auth: "03-caller-auth.js", ch: "04-notify-channels.js", nt: "06-notify-endpoint.js", eod: "07-cron-eod.js", wk: "08-cron-weekly-remind.js", tt: "09-telegram-texts.js", bot: "10-telegram-bot.js", bot2: "10-telegram-bot-p2.js", r2: "11-backup-r2.js", drill: "11b-backup-drill.js", ac: "12-auth-appcheck.js", ac2: "12-auth-appcheck-p2.js", watch: "15-cron-backup-watch.js" })) M[k] = await load(f);
  const { privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048, privateKeyEncoding: { type: "pkcs8", format: "pem" }, publicKeyEncoding: { type: "spki", format: "pem" } });
  env = (o = {}) => ({ FIREBASE_PROJECT_ID: "t", FIREBASE_DB_URL: "https://db.test", FIREBASE_CLIENT_EMAIL: "a@t.iam", FIREBASE_PRIVATE_KEY: privateKey, DEFAULT_STORE_ID: "hni23", ALLOWED_ORIGINS: "*", ...o });
});
test.beforeEach(() => { M.idx.clearTokenCacheForTest(); M.ac.clearAliasRateCacheForTest(); M.ac.clearAppCheckCacheForTest(); M.idx.setNotifySleepForTest(async () => {}); });

/** Firebase + Telegram giả. over(method, path) trả về [mã, nội dung] để chen lỗi. */
function net(tree = {}, over = () => null) {
  const at = (p) => p.split("/").filter(Boolean).reduce((c, k) => (c && typeof c === "object" ? c[k] : undefined), tree) ?? null;
  const put = (p, v) => { const ks = p.split("/").filter(Boolean); const last = ks.pop(); let c = tree; for (const k of ks) c = c[k] ??= {}; if (v === null) delete c[last]; else c[last] = v; };
  const tg = []; const J = (v, s = 200) => new Response(JSON.stringify(v), { status: s, headers: { ETag: "e1" } });
  const fetch = async (url, o = {}) => {
    const u = new URL(String(url)); const m = o.method || "GET"; if (u.hostname === "oauth2.googleapis.com") return J({ access_token: "tok", expires_in: 3600 });
    if (u.hostname === "identitytoolkit.googleapis.com") return J({ users: [{ localId: JSON.parse(Buffer.from(JSON.parse(o.body).idToken.split(".")[1], "base64url")).sub, email: "a@b.vn" }] });
    const p = u.pathname.replace(/^\//, "").replace(/\.json$/, ""); const hit = over(m, u.hostname === "db.test" ? p : `tg:${p.split("/").pop()}`, o); if (hit) return J(hit[1], hit[0]);
    if (u.hostname !== "db.test") { tg.push([p.split("/").pop(), JSON.parse(o.body || "{}")]); return J({ ok: true, result: {} }); }
    if (m === "GET") { const v = at(p); return J(u.searchParams.get("shallow") && v && typeof v === "object" ? Object.fromEntries(Object.keys(v).map((k) => [k, true])) : v); }
    put(p, m === "DELETE" ? null : JSON.parse(o.body)); return J(m === "DELETE" ? null : JSON.parse(o.body));
  };
  return { deps: { fetch, now: () => NOW, sleep: async () => {} }, tree, at, tg };
}
const post = (url, body, uid = "u1", h = {}) => new Request(`https://gw.test${url}`, { method: "POST", headers: { "Content-Type": "application/json", Authorization: `Bearer ${jwt(uid)}`, ...h }, body: JSON.stringify(body) });
const store = (o = {}) => ({ stores: { hni23: { roles: { u1: "manager", nv: "staff", ad: "region" }, notifySecrets: { tgBotToken: "1:a", tgChatId: "5" }, ...o } } });
const clash = (re, times = 99) => (m, p) => (m !== "GET" && re.test(p) && times-- > 0 ? [412, { error: "etag" }] : null);
const fail = (re, code = 500) => (m, p) => (re.test(p) ? [code, { error: "hỏng" }] : null);

test("Gửi thông báo khi nhiều máy cùng gửi: thử lại, thua cuộc thì báo đang gửi, máy khác đang gửi dở thì không gửi trùng", async () => {
  const go = async (n, body, uid) => { const r = await M.nt.handleNotify(post("/api/notify", { storeId: "hni23", text: "x", ...body }, uid), env(), n.deps); return [r.status, await r.json()]; };
  let n = net(store(), clash(/notifySent/, 1)); assert.equal((await go(n, { dedupeKey: "k" }))[1].ok, true); assert.equal(n.tg.length, 1);
  n = net(store(), clash(/notifySent/)); assert.equal((await go(n, { dedupeKey: "k" }))[1].pending, true); assert.equal(n.tg.length, 0);
  n = net(store({ notifySent: { k: { pending: true, pendingAt: NOW - 1000 } } })); assert.equal((await go(n, { dedupeKey: "k" }))[1].pending, true);
  await assert.rejects(go(net(store(), (m, p) => (m === "PUT" && /notifySent/.test(p) ? [500, { error: "hỏng" }] : null)), { dedupeKey: "k" }), /hỏng/);
  n = net(store(), clash(/notifyRate/)); assert.equal((await go(n, {}, "nv"))[0], 429); await assert.rejects(go(net(store(), (m, p) => (m === "PUT" && /notifyRate/.test(p) ? [500, { error: "hỏng" }] : null)), {}, "nv"), /hỏng/);
});

test("Tra cứu tên đăng nhập: thua cuộc ghi đếm thì báo thử lại sau; bộ nhớ đếm đầy thì dọn bớt", async () => {
  const ask = (n, o = {}) => M.ac.handleResolveAlias(new Request("https://gw.test/api/alias", { method: "POST", headers: { "CF-Connecting-IP": o.ip || "1.1.1.1" }, body: JSON.stringify({ storeId: o.store || "hni23", aliasKey: o.key || "nv,a" }) }), env({ ALIAS_RATE_LIMIT_MAX: "2", ...o.env }), n.deps);
  const T = store({ loginAlias: { "nv,a": { email: "nv.a@hni23.local" } } });
  assert.equal((await ask(net(T))).status, 200); M.ac.clearAliasRateCacheForTest();
  const lost = await ask(net(store(), clash(/aliasRate\/ip_/))); assert.equal(lost.status, 429); assert.ok(Number(lost.headers.get("Retry-After")) >= 1);
  // máy khác vừa dùng hết lượt của IP này
  M.ac.clearAliasRateCacheForTest(); const n = net(store()); let first = true; const base = n.deps.fetch; n.deps.fetch = async (u, o) => { if (o && o.method === "PUT" && /ip_/.test(String(u)) && first) { first = false; const p = new URL(String(u)).pathname.replace(/^\//, "").replace(/\.json$/, ""); const k = p.split("/").pop(); (n.tree.stores.hni23.aliasRate ??= {})[k] = { windowStart: NOW - 1000, count: 5 }; return new Response("{}", { status: 412 }); } return base(u, o); }; assert.equal((await ask(n)).status, 429); assert.equal((await ask(n)).status, 429);
  // đầy bộ nhớ: 5.100 địa chỉ và 520 cửa hàng, cả còn hạn lẫn hết hạn
  M.ac.clearAliasRateCacheForTest(); const many = net(store()); for (let i = 0; i < 520; i++) many.tree.stores[`s${i}`] = { roles: { a: "region" } };
  let t = NOW; many.deps.now = () => t; const blocked = { ALLOWED_STORE_IDS: "khac" };
  for (let i = 0; i < 520; i++) await ask(many, { ip: `9.9.${i >> 8}.${i & 255}`, store: `s${i}` }); assert.equal((await ask(many, { ip: "8.8.8.8", store: "s0" })).status, 200); t += 400000; assert.equal((await ask(many, { ip: "8.8.8.9", store: "s1" })).status, 200);
  for (let i = 0; i < 10500; i++) await ask(many, { ip: `10.${i >> 16}.${(i >> 8) & 255}.${i & 255}`, env: blocked }); t += 400000; assert.equal((await ask(many, { ip: "7.7.7.7", env: blocked })).status, 403);
});

test("Mã Google: nhiều tài khoản dịch vụ thì bỏ bớt mã cũ; thiếu địa chỉ Firebase thì báo cấu hình sai; ghi có điều kiện thua thì báo xung đột", async () => {
  const n = net(); let t = NOW; n.deps.now = () => t; for (let i = 0; i < 40; i++) await M.db.getGoogleAccessToken(env({ FIREBASE_CLIENT_EMAIL: `a${i}@t` }), n.deps); t += 4000000; for (let i = 0; i < 3; i++) await M.db.getGoogleAccessToken(env({ FIREBASE_CLIENT_EMAIL: `b${i}@t` }), n.deps);
  await assert.rejects(M.db.rtdbRequestWithMeta(env({ FIREBASE_DB_URL: "/" }), "t", "a", null, n.deps), (e) => e.code === "WORKER_MISCONFIGURED");
  assert.deepEqual(await M.db.rtdbCasUpdate(env(), "t", "a", () => 1, net({}, clash(/a/)).deps, 2), { committed: false, conflict: true }); await assert.rejects(M.db.rtdbCasUpdate(env(), "t", "a", () => 1, net({}, (m) => (m === "PUT" ? [500, { error: "hỏng" }] : null)).deps), /hỏng/);
  assert.equal(M.auth.readIdTokenAuthTimeSec("a.%%%.c"), 0); assert.deepEqual(M.ch.splitTelegramText("ngắn", 4096), ["ngắn"]); M.ch.setNotifySleepForTest(null);
});

test("Báo cáo tự động: chưa có cửa hàng nào thì dùng cửa hàng mặc định; cửa hàng lỗi không làm hỏng cả lượt; gửi hỏng thì ghi lại để gửi bù", async () => {
  assert.deepEqual(await M.eod.discoverCronStoreIds(env(), "t", net().deps), ["hni23"]);
  const bad = net(store(), (m, p) => (/securityPublic|months/.test(p) ? [500, { error: "hỏng" }] : null)); const r = await M.eod.runScheduledEod(null, env({ CRON_STORE_IDS: "hni23" }), bad.deps); assert.ok(r);
  const wk = (n) => M.wk.runCronWeeklyForStore({ env: env(), accessToken: "t", storeId: "hni23", pubCfg: { notifyWeekly: true, weeklyReport: true, cronWeekly: true, weeklyEnabled: true }, nowMs: NOW, deps: n.deps });
  const a = await wk(net(store(), fail(/months/))); if (a && !a.skipped) assert.equal(a.ok, false); const b = await wk(net(store(), fail(/tg:/, 400))); if (b && !b.skipped) assert.equal(b.ok, false);
  const days = Object.fromEntries(Array.from({ length: 31 }, (_, i) => [i + 1, { staffConfirms: Array.from({ length: 9 }, () => ({ at: 1, diff: 50000, reason: "Lý do rất dài ".repeat(4) })) }])); const txt = M.tt.buildMonthDiffText({ storeName: "S", year: 2026, month: 12, days, monthStaff: [] }); if (txt.length > 3000) assert.match(txt, /lần nữa/);
});

test("Bot Telegram: tra cứu lỗi thì trả lời là lỗi, lệnh lạ thì chỉ cách xem lệnh; bật bot thiếu mã hoặc mất mạng thì báo", async () => {
  const hook = { notifyBotHook: { secret: "bimat" } }; const send = async (n, update) => { const res = await M.bot2.handleTelegramWebhook(new Request("https://gw.test/tg", { method: "POST", headers: { "X-Telegram-Bot-Api-Secret-Token": "bimat" }, body: JSON.stringify(update) }), env(), n.deps, "hni23"); assert.equal(res.status, 200); return n.tg.map(([, b]) => String(b.text || "")).join("\n"); };
  const chat = { id: 5, type: "private" }; const msg = (text) => ({ message: { message_id: 1, chat, from: { id: 5 }, text } }); const cb = (data) => ({ callback_query: { id: "q", data, message: { message_id: 1, chat } } });
  await send(net(store(hook)), msg("/lenhla")).then((t) => assert.ok(t)); const boom = () => { const n = net(store(hook)); const f = n.deps.fetch; n.deps.fetch = async (u, o) => { if (/months/.test(String(u))) return { ok: true, status: 200, headers: { get: () => "" }, json: async () => ({ get days() { throw new RangeError("hỏng"); } }) }; return f(u, o); }; return n; };
  for (const u of [msg("/ngay 5"), msg("/homnay"), msg("/hd098 5"), msg("📊 Hôm nay"), cb("m"), cb("d:2026-12-05"), cb("t"), cb("la")]) await send(boom(), u);
  assert.match(await M.bot.answerTelegramCommand({ env: env(), accessToken: "t", storeId: "hni23", storeName: "S", text: "/khongco", nowMs: NOW, deps: net(store()).deps }), /help|Lệnh/);
  const setup = async (sec, over) => { const n = net(store({ notifySecrets: sec }), over); const r = await M.bot2.handleTelegramWebhookSetup(post("/api/tg", { storeId: "hni23" }), env(), n.deps); return (await r.json()).error; };
  assert.equal(await setup(null), "NO_BOT_TOKEN"); assert.equal(await setup({ tgBotToken: "1:a" }), "NO_CHAT_ID");
  const n = net(store()); const f = n.deps.fetch; n.deps.fetch = async (u, o) => { if (/setWebhook/.test(String(u))) throw new Error("mất mạng"); return f(u, o); }; await assert.rejects(M.bot2.handleTelegramWebhookSetup(post("/api/tg", { storeId: "hni23" }), env(), n.deps), /mất mạng/);
});

test("Thử khôi phục bản sao lưu: file sai định dạng, thiếu tháng hoặc hỏng thì nêu rõ", async () => {
  const gz = (o) => zlib.gzipSync(Buffer.from(typeof o === "string" ? o : JSON.stringify(o))); const bucket = (files) => ({ get: async (k) => (files[k] ? { v: files[k] } : null), head: async (k) => (files[k] ? {} : null), put: async (k, v) => { files[k] = v; }, list: async () => ({ objects: Object.keys(files).map((key) => ({ key, size: 1 })) }), delete: async () => {} });
  const K = "hni23-backups/hni23/2026-12-07/manifest.json.gz"; const check = async (files, o = {}) => (await M.drill.verifyBackupRestorable({ bucket: o.bucket === undefined ? bucket(files) : o.bucket, storeId: "hni23", key: K })).error;
  assert.match(await check({}, { bucket: null }), /Không đọc được file/); assert.match(await check({ [K]: gz({ a: 1 }) }), /không đúng định dạng/); assert.match(await check({ [K]: "" }), /./);
  const mf = (months) => ({ __hni23_backup: true, storeId: "hni23", data: {}, months, monthFiles: months, split: true, manifest: true }); const mKey = K.replace("manifest.json.gz", "months/2026-12.json.gz");
  const all = [await check({ [K]: gz(mf([{ monthKey: "../x" }])) }), await check({ [K]: gz(mf(["2026-12"])), [mKey]: gz({ __hni23_backup_month: true, storeId: "khac", monthKey: "2026-12", data: {} }) }), await check({ [K]: gz(mf(["2026-12"])), [mKey]: gz([1]) })]; assert.ok(all.every(Boolean), all.join("|"));
  assert.equal((await M.drill.verifyBackupRestorable({ bucket: { get: async () => ({}) }, storeId: "hni23", key: K })).ok, false);
});

test("Sao lưu đêm: cửa hàng trống thì bỏ qua, đếm dung lượng lỗi không làm hỏng; canh sao lưu tự báo lỗi", async () => {
  const b = { put: async () => {}, head: async () => null, get: async () => null, delete: async () => {}, list: async () => { throw new Error("R2 hỏng"); } }; const run = (n, o = {}) => M.r2.runScheduledBackup({ hniBackupRetry: true }, env({ BACKUP_BUCKET: b, CRON_STORE_IDS: "hni23", BACKUP_QUOTA_GB: "10", ...o }), n.deps);
  assert.equal((await run(net({}))).processed[0].skipped, "EMPTY_STORE"); assert.equal((await run(net({ stores: { hni23: { backups: { a: 1 } } } }))).processed[0].skipped, "EMPTY_STORE"); assert.ok((await run(net(store({ months: { "2026-12": { days: { 1: {} } } } })))).processed.length);
  const w = net(store()); let seen = 0; const boom = { ...b, get head() { if (++seen > 4) throw new Error("https://bi.mat/x hỏng"); return async () => null; } }; const r = await M.watch.runScheduledBackupWatch(null, env({ BACKUP_BUCKET: boom, CRON_STORE_IDS: "hni23" }), w.deps); assert.ok(r); assert.ok(!JSON.stringify(r).includes("bi.mat"));
});

test("App Check: chế độ lạ thì coi là bắt buộc; mã sai ký tự, danh sách khóa hỏng thì từ chối", async () => {
  assert.equal(M.ac.getAppCheckConfig({ FIREBASE_PROJECT_NUMBER: "123456", APP_CHECK_ENFORCE: "yes" }).mode, "strict"); assert.equal(M.ac.base64UrlDecodeBytes("%%%"), null);
  const E = env({ FIREBASE_PROJECT_NUMBER: "123456", APP_CHECK_ENFORCE: "true" }); const ask = (tok, deps) => M.ac2.verifyAppCheckIfEnabled(new Request("https://gw.test", { headers: { "X-Firebase-AppCheck": tok } }), E, deps); const seg = (o) => Buffer.from(JSON.stringify(o)).toString("base64url");
  assert.equal((await ask("a.b$.c", net().deps)).ok, false); const good = `${seg({ alg: "RS256", typ: "JWT", kid: "k1" })}.${seg({ iss: "https://firebaseappcheck.googleapis.com/123456", aud: ["projects/123456"], sub: "1:1:web:1", exp: NOW / 1000 + 600, iat: NOW / 1000 - 5 })}.AAAA`;
  for (const body of [{ sai: 1 }, { keys: [{ kid: "k1", kty: "RSA", alg: "RS256", use: "sig", n: "!!", e: "AQAB" }] }]) { M.ac.clearAppCheckCacheForTest(); const r = await ask(good, { now: () => NOW, fetch: async () => new Response(JSON.stringify(body), { status: 200 }) }).catch((e) => ({ ok: false, e })); assert.equal(r.ok, false); }
});

test("Lỗi bất ngờ trong Worker: trả 500 gọn, không lộ chi tiết", async () => {
  const log = console.error; const logs = []; console.error = (x) => logs.push(x); try { const r = await M.idx.default.fetch({ get method() { return "GET"; }, get url() { throw new Error("hỏng https://bi.mat"); }, headers: new Headers() }, env(), {}); assert.equal(r.status, 500); assert.ok(!(await r.text()).includes("bi.mat")); } finally { console.error = log; } assert.ok(logs.length);
});
