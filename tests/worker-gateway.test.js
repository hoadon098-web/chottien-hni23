"use strict";

const { describe, it, before, beforeEach } = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");
const { pathToFileURL } = require("node:url");
const crypto = require("node:crypto");

const fs = require("node:fs");
const zlib = require("node:zlib");
const { execFileSync } = require("node:child_process");

const workerUrl = pathToFileURL(path.resolve(__dirname, "../worker/src/index.js")).href;
const bundleWorkerUrl = pathToFileURL(path.resolve(__dirname, "../worker/hni23-gateway.js")).href;

let gw = null;
let bundleGw = null;
let testPrivatePem = "";

function makeTestJwt(uid, authTimeSec = 1700000000, extra = {}) {
  const b64u = (o) => Buffer.from(JSON.stringify(o)).toString("base64url");
  return `${b64u({ alg: "RS256", typ: "JWT" })}.${b64u({ sub: uid, user_id: uid, auth_time: authTimeSec, ...(extra || {}) })}.sig`;
}

const TOK_REGION = makeTestJwt("uid_region");
const TOK_MGR = makeTestJwt("uid_mgr");
const TOK_STAFF = makeTestJwt("uid_staff");
const TOK_OFF = makeTestJwt("uid_off");
const TOK_LOCKED = makeTestJwt("uid_locked");
const TOK_NOROLE = makeTestJwt("uid_norole");

before(async () => {
  gw = await import(workerUrl);
  bundleGw = await import(bundleWorkerUrl);
  const { privateKey } = crypto.generateKeyPairSync("rsa", {
    modulusLength: 2048,
    privateKeyEncoding: { type: "pkcs8", format: "pem" },
    publicKeyEncoding: { type: "spki", format: "pem" }
  });
  testPrivatePem = privateKey;
});

beforeEach(() => {
  if (gw) gw.clearTokenCacheForTest();
  if (bundleGw && bundleGw.clearTokenCacheForTest) bundleGw.clearTokenCacheForTest();
  if (gw && gw.setNotifySleepForTest) gw.setNotifySleepForTest(async () => {});
  if (bundleGw && bundleGw.setNotifySleepForTest) bundleGw.setNotifySleepForTest(async () => {});
});

function makeEnv(extra) {
  return {
    FIREBASE_PROJECT_ID: "test-hni23",
    FIREBASE_DB_URL: "https://test-hni23-default-rtdb.firebaseio.com",
    FIREBASE_CLIENT_EMAIL: "gw@test-hni23.iam.gserviceaccount.com",
    FIREBASE_PRIVATE_KEY: testPrivatePem,
    DEFAULT_STORE_ID: "hni23",
    ALLOWED_ORIGINS: "*",
    ...(extra || {})
  };
}

const FIXED_NOW_MS = Date.parse("2026-12-07T10:00:00+07:00");

async function withMockedNow(nowMs, fn) {
  const OrigDate = globalThis.Date;
  class MockDate extends OrigDate {
    constructor(...args) {
      if (args.length === 0) super(nowMs);
      else super(...args);
    }
    static now() { return nowMs; }
  }
  globalThis.Date = new Proxy(MockDate, {
    apply() { return new OrigDate(nowMs).toString(); }
  });
  try {
    return await fn();
  } finally {
    globalThis.Date = OrigDate;
  }
}

function createMockBackend(initialDb) {
  const db = JSON.parse(JSON.stringify(initialDb || {}));
  const users = new Map([
    ["uid_region", { localId: "uid_region", email: "admin@hni23.vn", disabled: false }],
    ["uid_mgr", { localId: "uid_mgr", email: "ql@hni23.vn", disabled: false }],
    ["uid_staff", { localId: "uid_staff", email: "nv@hni23.vn", disabled: false }],
    ["uid_orphan", { localId: "uid_orphan", email: "orphan@hni23.local", disabled: false }]
  ]);
  const tokens = {
    [TOK_REGION]: "uid_region",
    [TOK_MGR]: "uid_mgr",
    [TOK_STAFF]: "uid_staff"
  };
  const tgCalls = [];
  const zaloCalls = [];
  let seq = 1;

  function computeEtag(v) {
    if (v === null || v === undefined) return "null_etag";
    return crypto.createHash("sha1").update(JSON.stringify(v)).digest("hex");
  }

  function getPath(pathStr) {
    const parts = pathStr.split("/").filter(Boolean);
    let cur = db;
    for (const p of parts) {
      if (!cur || typeof cur !== "object" || !(p in cur)) return null;
      cur = cur[p];
    }
    return cur;
  }

  function setPath(pathStr, val) {
    const parts = pathStr.split("/").filter(Boolean);
    if (!parts.length) return;
    let cur = db;
    for (let i = 0; i < parts.length - 1; i++) {
      const p = parts[i];
      if (!cur[p] || typeof cur[p] !== "object") cur[p] = {};
      cur = cur[p];
    }
    const last = parts[parts.length - 1];
    if (val === undefined) return;
    if (val === null) delete cur[last];
    else cur[last] = JSON.parse(JSON.stringify(val));
  }

  const mockFetch = async (urlRaw, opts) => {
    const u = new URL(String(urlRaw));
    const method = ((opts && opts.method) || "GET").toUpperCase();
    const hdrs = (opts && opts.headers) || {};
    const rawBody = opts && opts.body ? String(opts.body) : "";
    let jsonBody = null;
    if (rawBody && !rawBody.startsWith("grant_type=")) {
      try { jsonBody = JSON.parse(rawBody); } catch {}
    }

    if (u.origin === "https://oauth2.googleapis.com" && u.pathname === "/token") {
      return new Response(JSON.stringify({ access_token: "sa_tok_123", expires_in: 3600 }), { status: 200 });
    }

    if (u.origin === "https://identitytoolkit.googleapis.com") {
      if (u.pathname.endsWith("/accounts:lookup")) {
        if (jsonBody && jsonBody.idToken) {
          const uid = tokens[jsonBody.idToken];
          if (!uid || !users.has(uid)) {
            return new Response(JSON.stringify({ error: { message: "INVALID_ID_TOKEN" } }), { status: 400 });
          }
          return new Response(JSON.stringify({ users: [users.get(uid)] }), { status: 200 });
        }
        if (jsonBody && Array.isArray(jsonBody.email)) {
          const found = [];
          for (const em of jsonBody.email) {
            for (const usr of users.values()) {
              if (usr.email === String(em).toLowerCase()) found.push(usr);
            }
          }
          return new Response(JSON.stringify({ users: found }), { status: 200 });
        }
      }
      if (u.pathname.endsWith("/accounts")) {
        const em = String(jsonBody.email || "").toLowerCase();
        for (const usr of users.values()) {
          if (usr.email === em) {
            return new Response(JSON.stringify({ error: { message: "EMAIL_EXISTS" } }), { status: 400 });
          }
        }
        const uid = "uid_new_" + (seq++);
        const rec = { localId: uid, email: em, password: jsonBody.password, displayName: jsonBody.displayName || "", disabled: false };
        users.set(uid, rec);
        return new Response(JSON.stringify(rec), { status: 200 });
      }
      if (u.pathname.endsWith("/accounts:update")) {
        const uid = String(jsonBody.localId || "");
        const rec = users.get(uid);
        if (!rec) return new Response(JSON.stringify({ error: { message: "USER_NOT_FOUND" } }), { status: 400 });
        if (jsonBody.password) rec.password = jsonBody.password;
        if (jsonBody.displayName) rec.displayName = jsonBody.displayName;
        rec.disabled = !!jsonBody.disabled;
        return new Response(JSON.stringify(rec), { status: 200 });
      }
    }

    if (u.origin === "https://test-hni23-default-rtdb.firebaseio.com") {
      const p = u.pathname.replace(/^\//, "").replace(/\.json$/, "");
      if (method === "GET") {
        const v = getPath(p);
        const wantEtag = hdrs["X-Firebase-ETag"] === "true" || hdrs["x-firebase-etag"] === "true";
        const resHdrs = wantEtag ? { ETag: computeEtag(v) } : {};
        if (u.searchParams.get("shallow") === "true" && v && typeof v === "object") {
          const sh = {};
          Object.keys(v).forEach(k => { sh[k] = true; });
          return new Response(JSON.stringify(sh), { status: 200, headers: resHdrs });
        }
        return new Response(JSON.stringify(v), { status: 200, headers: resHdrs });
      }
      if (method === "PUT") {
        const ifMatch = hdrs["If-Match"] || hdrs["if-match"];
        const curEtag = computeEtag(getPath(p));
        if (ifMatch !== undefined && ifMatch !== "" && ifMatch !== curEtag) {
          return new Response(JSON.stringify({ error: "Precondition Failed" }), { status: 412, headers: { ETag: curEtag } });
        }
        setPath(p, jsonBody);
        const wantEtag = hdrs["X-Firebase-ETag"] === "true" || hdrs["x-firebase-etag"] === "true" || ifMatch !== undefined;
        return new Response(JSON.stringify(jsonBody), { status: 200, headers: wantEtag ? { ETag: computeEtag(getPath(p)) } : {} });
      }
      if (method === "DELETE") {
        const ifMatch = hdrs["If-Match"] || hdrs["if-match"];
        const curEtag = computeEtag(getPath(p));
        if (ifMatch !== undefined && ifMatch !== "" && ifMatch !== curEtag) {
          return new Response(JSON.stringify({ error: "Precondition Failed" }), { status: 412, headers: { ETag: curEtag } });
        }
        setPath(p, null);
        return new Response(JSON.stringify(null), { status: 200 });
      }
    }

    if (u.origin === "https://api.telegram.org") {
      tgCalls.push({ url: u.pathname, body: jsonBody });
      const tgMethod = u.pathname.split("/").pop();
      const custom = api.tgResponder ? api.tgResponder(tgMethod, jsonBody) : null;
      if (custom) return new Response(JSON.stringify(custom), { status: 200 });
      return new Response(JSON.stringify({ ok: true, result: { message_id: tgCalls.length } }), { status: 200 });
    }

    if (u.hostname === "zalo.mock.local") {
      zaloCalls.push({ url: u.href, headers: opts.headers, body: jsonBody });
      return new Response(JSON.stringify({ ok: true }), { status: 200 });
    }

    return new Response(JSON.stringify({ error: "UNHANDLED_MOCK_URL", url: u.href }), { status: 500 });
  };

  const api = { db, users, tgCalls, zaloCalls, mockFetch, getPath, tgResponder: null };
  return api;
}

describe("Cloudflare Worker Gateway (V12.5)", () => {
  it("GET /api/health trả trạng thái kết nối & channels", async () => {
    const env = makeEnv({ TELEGRAM_BOT_TOKEN: "tg_t", TELEGRAM_CHAT_ID: "-1001" });
    const res = await gw.handleGatewayRequest(new Request("https://gw.example/api/health"), env, null, { now: () => FIXED_NOW_MS });
    assert.equal(res.status, 200);
    const data = await res.json();
    assert.equal(data.ok, true);
    assert.equal(data.service, "hni23-gateway");
    assert.equal(data.hasServiceAccount, true);
    assert.equal(data.hasTelegram, true);
  });

  it("POST /api/admin/create-user phân quyền chặt (403 non-region, 200 region, safe orphan reclaim, 409 existing)", async () => {
    const mock = createMockBackend({
      stores: {
        hni23: {
          roles: { uid_region: "region", uid_mgr: "manager", uid_staff: "staff" }
        },
        otherstore: {
          roles: { uid_other: "manager" }
        }
      }
    });
    mock.users.set("uid_other", { localId: "uid_other", email: "other@hni23.local", disabled: false });
    const env = makeEnv();
    const deps = { fetch: mock.mockFetch, now: () => 1700000000000 };

    // 1. Staff bị chặn 403
    const rStaff = await gw.handleGatewayRequest(new Request("https://gw.example/api/admin/create-user", {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${TOK_STAFF}` },
      body: JSON.stringify({ storeId: "hni23", email: "a1@hni23.local", password: "Password1" })
    }), env, null, deps);
    assert.equal(rStaff.status, 403);

    // 2. Manager bị chặn 403
    const rMgr = await gw.handleGatewayRequest(new Request("https://gw.example/api/admin/create-user", {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${TOK_MGR}` },
      body: JSON.stringify({ storeId: "hni23", email: "a1@hni23.local", password: "Password1" })
    }), env, null, deps);
    assert.equal(rMgr.status, 403);

    // 3. Admin (region) tạo tài khoản mới thành công & bật mustChangePw = true (boolean hợp Firebase Rules)
    const rCreate = await gw.handleGatewayRequest(new Request("https://gw.example/api/admin/create-user", {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${TOK_REGION}` },
      body: JSON.stringify({ storeId: "hni23", email: "nv.hoa@hni23.local", password: "Password1", displayName: "Hoa", mustChangePw: true })
    }), env, null, deps);
    assert.equal(rCreate.status, 200);
    const dCreate = await rCreate.json();
    assert.equal(dCreate.ok, true);
    assert.equal(dCreate.reclaimed, false);
    assert.equal(mock.db.stores.hni23.mustChangePw[dCreate.uid], true);
    assert.ok(Object.keys(mock.db.stores.hni23.audit).length >= 1);

    // 4. Safe reclaim TK orphan không thuộc cửa hàng nào
    const rReclaim = await gw.handleGatewayRequest(new Request("https://gw.example/api/admin/create-user", {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${TOK_REGION}` },
      body: JSON.stringify({ storeId: "hni23", email: "orphan@hni23.local", password: "NewPass99", mustChangePw: false })
    }), env, null, deps);
    assert.equal(rReclaim.status, 200);
    const dReclaim = await rReclaim.json();
    assert.equal(dReclaim.reclaimed, true);
    assert.equal(dReclaim.uid, "uid_orphan");

    // 5. Từ chối chiếm quyền TK đã có trong cửa hàng này hoặc cửa hàng khác
    const rConflictInStore = await gw.handleGatewayRequest(new Request("https://gw.example/api/admin/create-user", {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${TOK_REGION}` },
      body: JSON.stringify({ storeId: "hni23", email: "nv@hni23.vn", password: "Password1" })
    }), env, null, deps);
    assert.equal(rConflictInStore.status, 409);

    const rConflictOther = await gw.handleGatewayRequest(new Request("https://gw.example/api/admin/create-user", {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${TOK_REGION}` },
      body: JSON.stringify({ storeId: "hni23", email: "other@hni23.local", password: "Password1" })
    }), env, null, deps);
    assert.equal(rConflictOther.status, 409);
  });

  it("POST /api/admin/reset-password đổi mật khẩu trực tiếp & kiểm soát phạm vi cửa hàng", async () => {
    const mock = createMockBackend({
      stores: {
        hni23: {
          roles: { uid_region: "region", uid_mgr: "manager", uid_staff: "staff" },
          roleNames: { uid_staff: "nv.linh — Linh" }
        },
        other: { roles: { uid_outsider: "staff" } }
      }
    });
    mock.users.set("uid_outsider", { localId: "uid_outsider", email: "out@other.vn", disabled: false });
    const env = makeEnv();
    const deps = { fetch: mock.mockFetch, now: () => 1700000010000 };

    // Không cho Manager đặt lại MK user (chỉ region/admin)
    const rMgr = await gw.handleGatewayRequest(new Request("https://gw.example/api/admin/reset-password", {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${TOK_MGR}` },
      body: JSON.stringify({ storeId: "hni23", uid: "uid_staff", newPassword: "Reset123" })
    }), env, null, deps);
    assert.equal(rMgr.status, 403);

    // Không cho reset user cửa hàng khác
    const rOut = await gw.handleGatewayRequest(new Request("https://gw.example/api/admin/reset-password", {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${TOK_REGION}` },
      body: JSON.stringify({ storeId: "hni23", uid: "uid_outsider", newPassword: "Reset123" })
    }), env, null, deps);
    assert.equal(rOut.status, 404);

    // Admin reset thành công
    const rOk = await gw.handleGatewayRequest(new Request("https://gw.example/api/admin/reset-password", {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${TOK_REGION}` },
      body: JSON.stringify({ storeId: "hni23", uid: "uid_staff", newPassword: "Reset123", mustChangePw: true })
    }), env, null, deps);
    assert.equal(rOk.status, 200);
    assert.equal(mock.users.get("uid_staff").password, "Reset123");
    assert.equal(mock.db.stores.hni23.mustChangePw.uid_staff, true);
    assert.equal(mock.db.stores.hni23.kick.uid_staff, 1700000010000);
  });

  it("POST /api/notify gửi đồng thời Telegram + Zalo và chống gửi trùng bằng dedupeKey", async () => {
    const secPayload = JSON.stringify({
      lockReportRows: false,
      gatewayCfg: { notifyEnabled: true, tgChatId: "-100999", zaloWebhookUrl: "https://zalo.mock.local/hook" }
    });
    const mock = createMockBackend({
      stores: {
        hni23: {
          roles: { uid_region: "region", uid_staff: "staff" },
          securityPublic: { payload: secPayload, updatedAt: 1000, updatedBy: "admin@hni23.vn", clientId: "c1" },
          notifySecrets: { tgBotToken: "111:AAA", tgChatId: "-100999", zaloWebhookUrl: "https://zalo.mock.local/hook", zaloWebhookSecret: "sec_z" }
        }
      }
    });
    const env = makeEnv();
    const deps = { fetch: mock.mockFetch, now: () => 1700000020000 };

    const req1 = new Request("https://gw.example/api/notify", {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${TOK_STAFF}` },
      body: JSON.stringify({ storeId: "hni23", eventType: "staff_close", text: "NV chốt lúc 21:30 lệch -50.000đ", dedupeKey: "close_d7_s0_1" })
    });
    const res1 = await gw.handleGatewayRequest(req1, env, null, deps);
    assert.equal(res1.status, 200);
    const j1 = await res1.json();
    assert.equal(j1.ok, true);
    assert.equal(j1.deduped, false);
    assert.equal(mock.tgCalls.length, 1);
    assert.equal(mock.zaloCalls.length, 1);
    assert.equal(mock.zaloCalls[0].headers["X-Webhook-Secret"], "sec_z");
    // V28.1: Nhân viên không được thấy mã nhóm Telegram và địa chỉ Webhook Zalo
    assert.deepEqual(j1.channels.map((c) => [c.channel, c.ok]), [["telegram", true], ["zalo_webhook", true]]);
    assert.doesNotMatch(JSON.stringify(j1), /-100999|zalo\.mock\.local/);

    // Gửi lặp cùng dedupeKey -> trả deduped: true và KHÔNG spam lại Telegram/Zalo
    const req2 = new Request("https://gw.example/api/notify", {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${TOK_STAFF}` },
      body: JSON.stringify({ storeId: "hni23", eventType: "staff_close", text: "NV chốt lúc 21:30 lệch -50.000đ", dedupeKey: "close_d7_s0_1" })
    });
    const res2 = await gw.handleGatewayRequest(req2, env, null, deps);
    const j2 = await res2.json();
    assert.equal(j2.deduped, true);
    assert.equal(j2.channels.length, 2);
    assert.doesNotMatch(JSON.stringify(j2), /-100999|zalo\.mock\.local/);
    assert.equal(mock.tgCalls.length, 1);
    assert.equal(mock.zaloCalls.length, 1);
  });

  it("runScheduledEod kiểm tra giờ VN UTC+7, giải nén .payload, gộp dayStaff kèm ghi chú NV và chống gửi trùng", async () => {
    // 2026-12-07 22:15 UTC+7 = 2026-12-07T15:15:00Z
    const nowLateMs = Date.parse("2026-12-07T15:15:00Z");
    const nowEarlyMs = Date.parse("2026-12-07T07:00:00Z"); // 14:00 UTC+7 (chưa tới giờ chốt)

    const metaPayload = JSON.stringify({
      staff: [{ name: "Trang" }, { name: "Lan" }]
    });
    const dayPayload = JSON.stringify({
      locked: false,
      note: "Cửa hàng đóng cửa đúng giờ",
      staffDenoms: [[1, 0, 0, 0, 0, 0, 0, 0, 0], Array(9).fill(0)],
      staffNotes: ["Quên thu 10k túi", ""],
      staffConfirms: [{ ts: 1700000, time: "21:55", nop: 500000, diff: -10000, reason: "Khách nợ lẻ" }, null]
    });
    const slot1Payload = JSON.stringify({
      staffDenoms: [0, 2, 0, 0, 0, 0, 0, 0, 0],
      staffNote: "Đã kiểm kỹ quỹ ca tối",
      staffConfirm: { ts: 1700050, time: "22:05", nop: 400000, diff: 0, reason: "" }
    });
    const secPayload = JSON.stringify({
      gatewayCfg: { notifyEnabled: true, autoCronEod: true, eodHourVN: 22, eodMinuteVN: 0, tgChatId: "-100888", storeName: "HNI23" }
    });

    const mock = createMockBackend({
      stores: {
        hni23: {
          securityPublic: { payload: secPayload },
          notifySecrets: { tgBotToken: "bot_cron", tgChatId: "-100888" },
          months: {
            "2026-12": {
              meta: { payload: metaPayload },
              days: { "7": { payload: dayPayload, updatedAt: 1000 } },
              dayStaff: { "7": { "1": { payload: slot1Payload, updatedAt: 2000 } } }
            }
          }
        }
      }
    });
    const env = makeEnv();

    // Trước giờ cutoff -> bỏ qua
    const rEarly = await gw.runScheduledEod({}, env, { fetch: mock.mockFetch, now: () => nowEarlyMs });
    assert.equal(rEarly.processed[0].skipped, "BEFORE_CUTOFF");
    assert.equal(mock.tgCalls.length, 0);

    // Tới giờ cutoff -> gửi kèm cả slot 0 & overlay slot 1 + đầy đủ ghi chú & lý do lệch
    const rLate = await gw.runScheduledEod({}, env, { fetch: mock.mockFetch, now: () => nowLateMs });
    assert.equal(rLate.processed[0].ok, true);
    assert.equal(mock.tgCalls.length, 1);
    const sentText = mock.tgCalls[0].body.text;
    assert.ok(sentText.includes("Trang"));
    assert.ok(sentText.includes("Khách nợ lẻ"));
    assert.ok(sentText.includes("Quên thu 10k túi"));
    assert.ok(sentText.includes("Lan"));
    assert.ok(sentText.includes("Đã kiểm kỹ quỹ ca tối"));
    assert.ok(sentText.includes("Cửa hàng đóng cửa đúng giờ"));

    // Gọi cron lần 2 cùng ngày -> ALREADY_SENT
    const rDup = await gw.runScheduledEod({}, env, { fetch: mock.mockFetch, now: () => nowLateMs });
    assert.equal(rDup.processed[0].skipped, "ALREADY_SENT");
    assert.equal(mock.tgCalls.length, 1);
  });

  it("runScheduledEod tự nhận diện store HNI23 viết hoa, mặc định 22:30 VN và tính tổng BM/DV từ vals", async () => {
    const ms2215 = Date.parse("2026-12-07T15:15:00Z"); // 22:15 UTC+7
    const ms2235 = Date.parse("2026-12-07T15:35:00Z"); // 22:35 UTC+7

    const mock = createMockBackend({
      stores: {
        HNI23: {
          securityPublic: {
            payload: JSON.stringify({
              gatewayCfg: { notifySchedVer: 2, remindPending: false, notifyEnabled: true, autoCronEod: true, tgChatId: "-100777", storeName: "HNI23" }
            })
          },
          notifySecrets: { tgBotToken: "bot_2230", tgChatId: "-100777" },
          months: {
            "2026-12": {
              meta: { payload: JSON.stringify({ staff: [{ name: "Minh" }] }) },
              days: {
                "7": {
                  payload: JSON.stringify({
                    vals: { erp: [1000000], cuoc: [200000], vnpay: [100000] },
                    staffDenoms: [[2, 0, 0, 0, 0, 0, 0, 0, 0]],
                    staffNotes: ["Còn chờ giao dịch VNPAY"],
                    staffConfirms: [{ ts: 1700000, time: "22:20", nop: 1000000, diff: -100000, reason: "Lẻ quỹ" }]
                  })
                }
              }
            }
          }
        }
      }
    });
    // Không truyền FIREBASE_PROJECT_ID / FIREBASE_DB_URL / DEFAULT_STORE_ID vẫn chạy theo default HNI23
    const minimalEnv = {
      FIREBASE_DB_URL: "https://test-hni23-default-rtdb.firebaseio.com",
      FIREBASE_CLIENT_EMAIL: "gw@test-hni23.iam.gserviceaccount.com",
      FIREBASE_PRIVATE_KEY: testPrivatePem
    };

    const rEarly = await gw.runScheduledEod({}, minimalEnv, { fetch: mock.mockFetch, now: () => ms2215 });
    assert.equal(rEarly.processed[0].storeId, "HNI23");
    // 22:15: tắt báo cáo giữa ngày -> chưa tới giờ tổng kết 22:30.
    assert.equal(rEarly.processed[0].skipped, "BEFORE_CUTOFF");
    assert.equal(mock.tgCalls.length, 0);

    const rOk = await gw.runScheduledEod({}, minimalEnv, { fetch: mock.mockFetch, now: () => ms2235 });
    assert.equal(rOk.processed[0].ok, true);
    assert.equal(mock.tgCalls.length, 1);
    const txt = mock.tgCalls[0].body.text;
    assert.ok(txt.includes("HNI23"));
    assert.ok(txt.includes("1.100.000"));
    assert.ok(txt.includes("900.000"));
    assert.ok(txt.includes("200.000"));
    assert.ok(txt.includes("Còn chờ giao dịch VNPAY"));
  });
});

// ============================================================================
// Bổ sung: các nhánh lỗi / biên của Worker Gateway (xác thực, CORS, tạo TK,
// đặt lại MK, thông báo Telegram/Zalo, Cron cuối ngày).
// ============================================================================

function postJson(pathname, body, token, extraHeaders) {
  const headers = { "Content-Type": "application/json", ...(extraHeaders || {}) };
  if (token) headers.Authorization = `Bearer ${token}`;
  return new Request(`https://gw.example${pathname}`, {
    method: "POST",
    headers,
    body: typeof body === "string" ? body : JSON.stringify(body)
  });
}

// Bọc mockFetch để ghi lại / thay thế phản hồi cho từng URL cụ thể.
function wrapFetch(baseFetch, overrides) {
  const calls = [];
  const fn = async (urlRaw, opts) => {
    const href = String(urlRaw);
    calls.push({ href, opts });
    for (const [match, handler] of overrides || []) {
      if (typeof match === "string" ? href.includes(match) : match.test(href)) {
        const out = await handler(href, opts);
        if (out) return out;
      }
    }
    return baseFetch(urlRaw, opts);
  };
  fn.calls = calls;
  return fn;
}

const baseStore = () => ({
  stores: {
    hni23: {
      roles: { uid_region: "region", uid_mgr: "manager", uid_staff: "staff" }
    }
  }
});

describe("Worker Gateway — xác thực, CORS & định tuyến", () => {
  it("OPTIONS trả 204 kèm CORS; ALLOWED_ORIGINS chỉ phản hồi origin nằm trong danh sách", async () => {
    const env = makeEnv({ ALLOWED_ORIGINS: "https://a.hni23.vn, https://b.hni23.vn" });
    const pre = await gw.handleGatewayRequest(new Request("https://gw.example/api/notify", {
      method: "OPTIONS",
      headers: { Origin: "https://b.hni23.vn" }
    }), env, null, { now: () => FIXED_NOW_MS });
    assert.equal(pre.status, 204);
    assert.equal(pre.headers.get("Access-Control-Allow-Origin"), "https://b.hni23.vn");
    assert.match(pre.headers.get("Access-Control-Allow-Headers"), /Authorization/);

    const evil = await gw.handleGatewayRequest(new Request("https://gw.example/api/health", {
      headers: { Origin: "https://evil.example" }
    }), env, null, { now: () => FIXED_NOW_MS });
    assert.equal(evil.headers.get("Access-Control-Allow-Origin"), "https://a.hni23.vn");
    assert.equal(evil.headers.get("Cache-Control"), "no-store");
  });

  it("Đường dẫn / phương thức không tồn tại trả 404 NOT_FOUND", async () => {
    const env = makeEnv();
    const r1 = await gw.handleGatewayRequest(new Request("https://gw.example/api/admin/create-user"), env, null, { now: () => FIXED_NOW_MS });
    assert.equal(r1.status, 404);
    assert.equal((await r1.json()).error, "NOT_FOUND");
    const r2 = await gw.handleGatewayRequest(postJson("/api/unknown", {}, TOK_REGION), env, null, { now: () => FIXED_NOW_MS });
    assert.equal(r2.status, 404);
  });

  it("Health báo thiếu Service Account; endpoint cần SA trả 500 WORKER_MISCONFIGURED", async () => {
    const env = { FIREBASE_DB_URL: "https://test-hni23-default-rtdb.firebaseio.com" };
    const h = await gw.handleGatewayRequest(new Request("https://gw.example/health/"), env, null, { now: () => FIXED_NOW_MS });
    const hj = await h.json();
    assert.equal(hj.hasServiceAccount, false);
    assert.equal(hj.hasTelegram, false);

    const r = await gw.handleGatewayRequest(postJson("/api/notify", { storeId: "hni23", text: "x" }, TOK_STAFF), env, null, { now: () => FIXED_NOW_MS });
    assert.equal(r.status, 500);
    assert.equal((await r.json()).error, "WORKER_MISCONFIGURED");
  });

  it("Google OAuth lỗi trả 502 GOOGLE_OAUTH_FAILED; access token được cache giữa các request", async () => {
    const mock = createMockBackend(baseStore());
    const env = makeEnv({ TELEGRAM_BOT_TOKEN: "t", TELEGRAM_CHAT_ID: "-1" });

    const failing = wrapFetch(mock.mockFetch, [["oauth2.googleapis.com", async () =>
      new Response(JSON.stringify({ error: "invalid_grant", error_description: "Invalid JWT Signature." }), { status: 400 })]]);
    const rFail = await gw.handleGatewayRequest(postJson("/api/notify", { storeId: "hni23", text: "a" }, TOK_STAFF), env, null, { fetch: failing, now: () => 1700000000000 });
    assert.equal(rFail.status, 502);
    const jf = await rFail.json();
    assert.equal(jf.error, "GOOGLE_OAUTH_FAILED");
    assert.match(jf.message, /Invalid JWT Signature/);

    const counting = wrapFetch(mock.mockFetch, []);
    const deps = { fetch: counting, now: () => 1700000000000 };
    await gw.handleGatewayRequest(postJson("/api/notify", { storeId: "hni23", text: "a" }, TOK_STAFF), env, null, deps);
    await gw.handleGatewayRequest(postJson("/api/notify", { storeId: "hni23", text: "b" }, TOK_STAFF), env, null, deps);
    const oauthCalls = counting.calls.filter(c => c.href.includes("oauth2.googleapis.com")).length;
    assert.equal(oauthCalls, 1, "access token phải được tái sử dụng từ cache");
  });

  for (const ep of ["/api/admin/create-user", "/api/admin/reset-password", "/api/notify"]) {
    it(`${ep}: chặn body hỏng, storeId sai, thiếu/sai token, TK bị khóa, chưa có quyền`, async () => {
      const mock = createMockBackend(baseStore());
      mock.users.set("uid_locked", { localId: "uid_locked", email: "locked@hni23.vn", disabled: true });
      mock.users.set("uid_norole", { localId: "uid_norole", email: "norole@hni23.vn", disabled: false });
      const extraTokens = { [TOK_LOCKED]: "uid_locked", [TOK_NOROLE]: "uid_norole" };
      const f = wrapFetch(mock.mockFetch, [["accounts:lookup", async (href, opts) => {
        const b = JSON.parse(opts.body);
        if (b.idToken && extraTokens[b.idToken]) {
          return new Response(JSON.stringify({ users: [mock.users.get(extraTokens[b.idToken])] }), { status: 200 });
        }
        return null;
      }]]);
      const env = makeEnv();
      const deps = { fetch: f, now: () => 1700000000000 };
      const body = { storeId: "hni23", email: "x1@hni23.local", password: "Password1", uid: "uid_staff", newPassword: "Reset123", text: "hello" };

      const rJson = await gw.handleGatewayRequest(postJson(ep, "{not json", TOK_REGION), env, null, deps);
      assert.equal(rJson.status, 400);
      assert.equal((await rJson.json()).error, "INVALID_JSON");

      const rStore = await gw.handleGatewayRequest(postJson(ep, { ...body, storeId: "../hni23" }, TOK_REGION), env, null, deps);
      assert.equal(rStore.status, 400);
      assert.equal((await rStore.json()).error, "INVALID_STORE_ID");

      const rNoTok = await gw.handleGatewayRequest(postJson(ep, body, ""), env, null, deps);
      assert.equal(rNoTok.status, 401);
      assert.equal((await rNoTok.json()).error, "MISSING_AUTH_TOKEN");

      const rBadTok = await gw.handleGatewayRequest(postJson(ep, body, "tok_forged"), env, null, deps);
      assert.equal(rBadTok.status, 401);
      assert.equal((await rBadTok.json()).error, "INVALID_ID_TOKEN");

      const rLocked = await gw.handleGatewayRequest(postJson(ep, body, TOK_LOCKED), env, null, deps);
      assert.equal(rLocked.status, 401);
      assert.equal((await rLocked.json()).error, "USER_DISABLED_OR_MISSING");

      const rNoRole = await gw.handleGatewayRequest(postJson(ep, body, TOK_NOROLE), env, null, deps);
      assert.equal(rNoRole.status, 403);
      assert.equal((await rNoRole.json()).error, "FORBIDDEN_ROLE");

      // Không có thao tác ghi nào được thực hiện khi bị chặn
      assert.equal(mock.tgCalls.length, 0);
      assert.equal(mock.db.stores.hni23.audit, undefined);
      assert.equal(mock.db.stores.hni23.mustChangePw, undefined);
    });
  }
});

describe("Worker Gateway — tạo tài khoản (nhánh lỗi)", () => {
  it("Từ chối email sai định dạng và mật khẩu < 8 ký tự, không gọi Identity Toolkit tạo TK", async () => {
    const mock = createMockBackend(baseStore());
    const f = wrapFetch(mock.mockFetch, []);
    const env = makeEnv();
    const deps = { fetch: f, now: () => 1700000000000 };

    const rEmail = await gw.handleGatewayRequest(postJson("/api/admin/create-user", { storeId: "hni23", email: "khong-hop-le", password: "Password1" }, TOK_REGION), env, null, deps);
    assert.equal(rEmail.status, 400);
    assert.equal((await rEmail.json()).error, "INVALID_EMAIL");

    const rPw = await gw.handleGatewayRequest(postJson("/api/admin/create-user", { storeId: "hni23", email: "ok@hni23.local", password: "12345" }, TOK_REGION), env, null, deps);
    assert.equal(rPw.status, 400);
    assert.equal((await rPw.json()).error, "WEAK_PASSWORD");

    assert.equal(f.calls.filter(c => /\/accounts$/.test(new URL(c.href).pathname)).length, 0);
  });

  it("role 'admin' dạng object được phép tạo TK; mustChangePw:false không bật cờ và ghi audit đúng người tạo", async () => {
    const mock = createMockBackend({
      stores: { hni23: { roles: { uid_region: { role: "Admin", name: "Sếp vùng" } } } }
    });
    const env = makeEnv();
    const deps = { fetch: mock.mockFetch, now: () => 1700000000000 };
    const r = await gw.handleGatewayRequest(postJson("/api/admin/create-user", {
      storeId: "hni23", email: "  NV.Moi@HNI23.local ", password: "Password1", displayName: "Mới", mustChangePw: false
    }, TOK_REGION), env, null, deps);
    assert.equal(r.status, 200);
    const j = await r.json();
    assert.equal(j.email, "nv.moi@hni23.local", "email phải được chuẩn hóa chữ thường & trim");
    assert.equal(j.mustChangePw, false);
    assert.equal(mock.users.get(j.uid).displayName, "Mới");
    assert.equal((mock.db.stores.hni23.mustChangePw || {})[j.uid], undefined);
    const audits = Object.values(mock.db.stores.hni23.audit);
    assert.equal(audits.length, 1);
    assert.equal(audits[0].by, "admin@hni23.vn");
    assert.equal(audits[0].via, "cloudflare-worker");
    assert.match(audits[0].detail, /Bắt buộc đổi MK: Không/);
  });

  it("Thu hồi TK mồ côi với mustChangePw:false xóa cờ cũ; lỗi Identity Toolkit khác trả CREATE_USER_FAILED", async () => {
    const mock = createMockBackend(baseStore());
    mock.db.stores.hni23.mustChangePw = { uid_orphan: true };
    const env = makeEnv();
    const deps = { fetch: mock.mockFetch, now: () => 1700000000000 };
    const r = await gw.handleGatewayRequest(postJson("/api/admin/create-user", {
      storeId: "hni23", email: "orphan@hni23.local", password: "NewPass99", mustChangePw: false
    }, TOK_REGION), env, null, deps);
    assert.equal(r.status, 200);
    assert.equal((await r.json()).reclaimed, true);
    assert.equal(mock.users.get("uid_orphan").password, "NewPass99");
    assert.equal(mock.db.stores.hni23.mustChangePw.uid_orphan, undefined);
    assert.match(Object.values(mock.db.stores.hni23.audit)[0].action, /mồ côi/);

    const f = wrapFetch(mock.mockFetch, [[/identitytoolkit.*\/accounts$/, async () =>
      new Response(JSON.stringify({ error: { message: "TOO_MANY_ATTEMPTS_TRY_LATER" } }), { status: 400 })]]);
    const rFail = await gw.handleGatewayRequest(postJson("/api/admin/create-user", {
      storeId: "hni23", email: "x2@hni23.local", password: "Password1"
    }, TOK_REGION), env, null, { fetch: f, now: () => 1700000000000 });
    assert.equal(rFail.status, 400);
    const jf = await rFail.json();
    assert.equal(jf.error, "CREATE_USER_FAILED");
    assert.match(jf.message, /TOO_MANY_ATTEMPTS/);
  });

  it("EMAIL_EXISTS nhưng tra cứu không ra UID trả 409 EMAIL_EXISTS_LOOKUP_FAILED", async () => {
    const mock = createMockBackend(baseStore());
    const f = wrapFetch(mock.mockFetch, [
      [/identitytoolkit.*\/accounts$/, async () => new Response(JSON.stringify({ error: { message: "EMAIL_EXISTS" } }), { status: 400 })],
      ["accounts:lookup", async (href, opts) => {
        const b = JSON.parse(opts.body);
        return Array.isArray(b.email) ? new Response(JSON.stringify({}), { status: 200 }) : null;
      }]
    ]);
    const r = await gw.handleGatewayRequest(postJson("/api/admin/create-user", {
      storeId: "hni23", email: "ghost@hni23.local", password: "Password1"
    }, TOK_REGION), makeEnv(), null, { fetch: f, now: () => 1700000000000 });
    assert.equal(r.status, 409);
    assert.equal((await r.json()).error, "EMAIL_EXISTS_LOOKUP_FAILED");
  });
});

describe("Worker Gateway — đặt lại mật khẩu (nhánh lỗi & biên)", () => {
  function resetStore() {
    return {
      stores: {
        hni23: {
          roles: { uid_region: "region", uid_mgr: "manager", uid_staff: "staff" },
          roleNames: { uid_staff: "nv.linh — Linh" },
          mustChangePw: { uid_staff: true }
        }
      }
    };
  }

  it("Tìm TK đích theo email, mở khóa TK bị vô hiệu, mustChangePw:false xóa cờ & audit hiển thị tên NV", async () => {
    const mock = createMockBackend(resetStore());
    mock.users.get("uid_staff").disabled = true;
    const env = makeEnv();
    const deps = { fetch: mock.mockFetch, now: () => 1700000030000 };
    const r = await gw.handleGatewayRequest(postJson("/api/admin/reset-password", {
      storeId: "hni23", email: "NV@hni23.vn", newPassword: "Reset456", mustChangePw: false
    }, TOK_REGION), env, null, deps);
    assert.equal(r.status, 200);
    const j = await r.json();
    assert.equal(j.uid, "uid_staff");
    assert.equal(j.role, "staff");
    assert.equal(j.mustChangePw, false);
    assert.equal(mock.users.get("uid_staff").password, "Reset456");
    assert.equal(mock.users.get("uid_staff").disabled, false);
    assert.equal(mock.db.stores.hni23.mustChangePw.uid_staff, undefined);
    assert.equal(mock.db.stores.hni23.kick.uid_staff, 1700000030000);
    const audit = Object.values(mock.db.stores.hni23.audit)[0];
    assert.match(audit.detail, /nv\.linh — Linh \(staff\)/);
  });

  it("Mật khẩu yếu, thiếu uid/email, email không tồn tại đều bị từ chối và không đổi MK", async () => {
    const mock = createMockBackend(resetStore());
    const env = makeEnv();
    const deps = { fetch: mock.mockFetch, now: () => 1700000030000 };

    const rWeak = await gw.handleGatewayRequest(postJson("/api/admin/reset-password", { storeId: "hni23", uid: "uid_staff", newPassword: "123" }, TOK_REGION), env, null, deps);
    assert.equal(rWeak.status, 400);
    assert.equal((await rWeak.json()).error, "WEAK_PASSWORD");

    const rMissing = await gw.handleGatewayRequest(postJson("/api/admin/reset-password", { storeId: "hni23", newPassword: "Reset123" }, TOK_REGION), env, null, deps);
    assert.equal(rMissing.status, 400);
    assert.equal((await rMissing.json()).error, "MISSING_TARGET_UID");

    // V28.1: uid có "/" hoặc "?" sẽ trỏ sang nhánh RTDB khác
    for (const uid of ["../roles/uid_staff", "uid_staff/x", "uid_staff.json?x=", "a#b"]) {
      const rBad = await gw.handleGatewayRequest(postJson("/api/admin/reset-password", { storeId: "hni23", uid, newPassword: "Reset123" }, TOK_REGION), env, null, deps);
      assert.equal(rBad.status, 400, uid);
      assert.equal((await rBad.json()).error, "INVALID_TARGET_UID");
    }

    const rUnknown = await gw.handleGatewayRequest(postJson("/api/admin/reset-password", { storeId: "hni23", email: "khongco@hni23.vn", newPassword: "Reset123" }, TOK_REGION), env, null, deps);
    assert.equal(rUnknown.status, 400);
    assert.equal((await rUnknown.json()).error, "MISSING_TARGET_UID");

    assert.equal(mock.users.get("uid_staff").password, undefined);
    assert.equal(mock.db.stores.hni23.kick, undefined);
  });

  it("Staff gọi bị 403; Admin tự đặt lại MK của chính mình không bị kick khỏi phiên", async () => {
    const mock = createMockBackend(resetStore());
    const env = makeEnv();
    const deps = { fetch: mock.mockFetch, now: () => 1700000030000 };

    const rStaff = await gw.handleGatewayRequest(postJson("/api/admin/reset-password", { storeId: "hni23", uid: "uid_mgr", newPassword: "Reset123" }, TOK_STAFF), env, null, deps);
    assert.equal(rStaff.status, 403);
    assert.equal(mock.users.get("uid_mgr").password, undefined);

    const rSelf = await gw.handleGatewayRequest(postJson("/api/admin/reset-password", { storeId: "hni23", uid: "uid_region", newPassword: "MyNewPw1" }, TOK_REGION), env, null, deps);
    assert.equal(rSelf.status, 200);
    assert.equal(mock.users.get("uid_region").password, "MyNewPw1");
    assert.equal((mock.db.stores.hni23.kick || {}).uid_region, undefined, "không tự kick chính mình");
    assert.equal(mock.db.stores.hni23.mustChangePw.uid_region, true, "mặc định bật bắt buộc đổi MK");
  });
});

describe("Worker Gateway — /api/notify (nhánh lỗi & kênh)", () => {
  function notifyStore(secrets, gatewayCfg) {
    return {
      stores: {
        hni23: {
          roles: { uid_region: "region", uid_mgr: "manager", uid_staff: "staff", uid_off: "off:staff" },
          securityPublic: { payload: JSON.stringify({ gatewayCfg: { notifyEnabled: true, ...(gatewayCfg || {}) } }) },
          ...(secrets ? { notifySecrets: secrets } : {})
        }
      }
    };
  }

  it("Nội dung rỗng hoặc > 4096 ký tự bị từ chối 400 INVALID_TEXT", async () => {
    const mock = createMockBackend(notifyStore({ tgBotToken: "b", tgChatId: "-1" }));
    const deps = { fetch: mock.mockFetch, now: () => 1700000000000 };
    const r1 = await gw.handleGatewayRequest(postJson("/api/notify", { storeId: "hni23", text: "   " }, TOK_STAFF), makeEnv(), null, deps);
    assert.equal(r1.status, 400);
    assert.equal((await r1.json()).error, "INVALID_TEXT");
    const r2 = await gw.handleGatewayRequest(postJson("/api/notify", { storeId: "hni23", text: "x".repeat(4097) }, TOK_STAFF), makeEnv(), null, deps);
    assert.equal(r2.status, 400);
    assert.equal(mock.tgCalls.length, 0);
  });

  it("NV đã bị tắt quyền (off:staff) không được gửi thông báo", async () => {
    const mock = createMockBackend(notifyStore({ tgBotToken: "b", tgChatId: "-1" }));
    mock.users.set("uid_off", { localId: "uid_off", email: "off@hni23.vn", disabled: false });
    const f = wrapFetch(mock.mockFetch, [["accounts:lookup", async (href, opts) => {
      const b = JSON.parse(opts.body);
      return b.idToken === TOK_OFF ? new Response(JSON.stringify({ users: [mock.users.get("uid_off")] }), { status: 200 }) : null;
    }]]);
    const r = await gw.handleGatewayRequest(postJson("/api/notify", { storeId: "hni23", text: "hi" }, TOK_OFF), makeEnv(), null, { fetch: f, now: () => 1 });
    assert.equal(r.status, 403);
    assert.equal(mock.tgCalls.length, 0);
  });

  it("Chưa cấu hình kênh nào trả 400 NO_NOTIFY_CHANNELS", async () => {
    const mock = createMockBackend(notifyStore(null));
    const r = await gw.handleGatewayRequest(postJson("/api/notify", { storeId: "hni23", text: "hi" }, TOK_MGR), makeEnv(), null, { fetch: mock.mockFetch, now: () => 1 });
    assert.equal(r.status, 400);
    assert.equal((await r.json()).error, "NO_NOTIFY_CHANNELS");
  });

  it("Mọi kênh lỗi trả 502 và KHÔNG ghi notifySent (lần sau vẫn gửi lại được)", async () => {
    const mock = createMockBackend(notifyStore({ tgBotToken: "b", tgChatId: "-1" }));
    const f = wrapFetch(mock.mockFetch, [["api.telegram.org", async () =>
      new Response(JSON.stringify({ ok: false, description: "Bad Request: chat not found" }), { status: 400 })]]);
    const r = await gw.handleGatewayRequest(postJson("/api/notify", { storeId: "hni23", text: "hi", dedupeKey: "k_fail_1" }, TOK_STAFF), makeEnv(), null, { fetch: f, now: () => 1 });
    assert.equal(r.status, 502);
    const j = await r.json();
    assert.equal(j.ok, false);
    assert.equal(j.channels[0].error, "Bad Request: chat not found");
    assert.equal((mock.db.stores.hni23.notifySent || {}).k_fail_1, undefined);
    const retry = await gw.handleGatewayRequest(postJson("/api/notify", { storeId: "hni23", text: "hi", dedupeKey: "k_fail_1" }, TOK_STAFF), makeEnv(), null, { fetch: mock.mockFetch, now: () => 2 });
    assert.equal(retry.status, 200);
    assert.equal((await retry.json()).deduped, false);
  });

  it("Lỗi mạng ở Telegram nhưng Zalo webhook thành công: trả 200 kèm partial, gửi lại thì chỉ gửi nơi còn thiếu (V27.3)", async () => {
    const mock = createMockBackend(notifyStore({ tgBotToken: "b", tgChatId: "-1", zaloWebhookUrl: "https://zalo.mock.local/h" }));
    const f = wrapFetch(mock.mockFetch, [["api.telegram.org", async () => { throw new Error("ECONNRESET"); }]]);
    const r = await gw.handleGatewayRequest(postJson("/api/notify", { storeId: "hni23", text: "hi", dedupeKey: "k_partial" }, TOK_STAFF), makeEnv(), null, { fetch: f, now: () => 1700000000000 });
    assert.equal(r.status, 200);
    const j = await r.json();
    const tg = j.channels.find(c => c.channel === "telegram");
    assert.equal(tg.ok, false);
    assert.equal(tg.error, "ECONNRESET");
    assert.equal(j.partial, true);
    assert.equal(mock.db.stores.hni23.notifySent.k_partial.ok, false);
    let zalo2 = 0;
    const f2 = wrapFetch(mock.mockFetch, [["zalo.mock.local", async () => { zalo2++; return new Response("{}", { status: 200 }); }]]);
    const r2 = await gw.handleGatewayRequest(postJson("/api/notify", { storeId: "hni23", text: "hi", dedupeKey: "k_partial" }, TOK_STAFF), makeEnv(), null, { fetch: f2, now: () => 1700000060000 });
    const j2 = await r2.json();
    assert.equal(j2.partial, undefined); assert.equal(j2.deduped, false); assert.equal(zalo2, 0, "Zalo đã nhận rồi thì không gửi lại");
    assert.equal(mock.db.stores.hni23.notifySent.k_partial.ok, true);
    assert.equal(mock.db.stores.hni23.notifySent.k_partial.by, "nv@hni23.vn");
  });

  it("V15.5 NV / QL không được dùng khóa chống trùng của Cron (cron_…, r2_…); NV không dùng eod_lock_…", async () => {
    const mock = createMockBackend(notifyStore({ tgBotToken: "b", tgChatId: "-1" }));
    const deps = { fetch: mock.mockFetch, now: () => 1700000000000 };
    for (const [key, tok] of [["cron_eod_2026_12_d7", TOK_STAFF], ["cron_midday_2026_12_d7", TOK_STAFF], ["CRON_week_2026_12_d7", TOK_STAFF],
      ["r2_quota_2026_12_p80", TOK_STAFF], ["eod_lock_2026-12_d7", TOK_STAFF], ["cron_eod_2026_12_d7", TOK_MGR]]) {
      const r = await gw.handleGatewayRequest(postJson("/api/notify", { storeId: "hni23", text: "tin giả", dedupeKey: key }, tok), makeEnv(), null, deps);
      assert.equal(r.status, 400, key);
      assert.equal((await r.json()).error, "RESERVED_DEDUPE_KEY", key);
    }
    assert.equal(mock.tgCalls.length, 0);
    assert.equal(mock.db.stores.hni23.notifySent, undefined);
    assert.equal(gw.isReservedNotifyDedupeKey("eod_lock_2026-12_d7", false), false, "QL vẫn dùng được khóa khóa sổ");
    assert.equal(gw.isReservedNotifyDedupeKey("staff_close_2026-12_d7_s0_1", true), false);
    const ok = await gw.handleGatewayRequest(postJson("/api/notify", { storeId: "hni23", text: "NV chốt", dedupeKey: "staff_close_2026-12_d7_s0_1" }, TOK_STAFF), makeEnv(), null, deps);
    assert.equal(ok.status, 200);
  });

  it("force:true bỏ qua chống trùng; dedupeKey được làm sạch ký tự lạ", async () => {
    const mock = createMockBackend(notifyStore({ tgBotToken: "b", tgChatId: "-1" }));
    const deps = { fetch: mock.mockFetch, now: () => 1700000000000 };
    const body = { storeId: "hni23", text: "hi", dedupeKey: "eod lock/2026-12#d7" };
    await gw.handleGatewayRequest(postJson("/api/notify", body, TOK_MGR), makeEnv(), null, deps);
    assert.ok(mock.db.stores.hni23.notifySent["eod_lock_2026-12_d7"]);
    const r2 = await gw.handleGatewayRequest(postJson("/api/notify", body, TOK_MGR), makeEnv(), null, deps);
    assert.equal((await r2.json()).deduped, true);
    assert.equal(mock.tgCalls.length, 1);
    const r3 = await gw.handleGatewayRequest(postJson("/api/notify", { ...body, force: true }, TOK_MGR), makeEnv(), null, deps);
    assert.equal((await r3.json()).deduped, false);
    assert.equal(mock.tgCalls.length, 2);
  });

  it("Lọc channels:['telegram'], gửi nhiều chat ID; Bot Token trên Worker ghi đè, Chat ID trên Worker chỉ dự phòng (V13.3)", async () => {
    const mock = createMockBackend(notifyStore({ tgBotToken: "store_bot", tgChatId: "", zaloWebhookUrl: "https://zalo.mock.local/h" }));
    const env = makeEnv({ TELEGRAM_BOT_TOKEN: "env_bot", TELEGRAM_CHAT_ID: "-100a, -100b" });
    const r = await gw.handleGatewayRequest(postJson("/api/notify", { storeId: "hni23", text: "hi", channels: ["Telegram"] }, TOK_MGR), env, null, { fetch: mock.mockFetch, now: () => 1 });
    assert.equal(r.status, 200);
    assert.equal(mock.tgCalls.length, 2);
    assert.deepEqual(mock.tgCalls.map(c => c.body.chat_id), ["-100a", "-100b"]);
    assert.ok(mock.tgCalls.every(c => c.url.includes("botenv_bot")));
    assert.equal(mock.zaloCalls.length, 0, "Zalo bị lọc bỏ");
  });

  it("V13.3 Chat ID cài trong app (VD ID riêng) được ưu tiên hơn TELEGRAM_CHAT_ID trên Worker", async () => {
    const mock = createMockBackend(notifyStore({ tgBotToken: "store_bot", tgChatId: "5815210999" }));
    const env = makeEnv({ TELEGRAM_BOT_TOKEN: "env_bot", TELEGRAM_CHAT_ID: "-100group" });
    const r = await gw.handleGatewayRequest(postJson("/api/notify", { storeId: "hni23", text: "hi", channels: ["telegram"] }, TOK_MGR), env, null, { fetch: mock.mockFetch, now: () => 1 });
    assert.equal(r.status, 200);
    assert.deepEqual(mock.tgCalls.map(c => c.body.chat_id), ["5815210999"]);
  });

  it("Zalo OA gửi từng người nhận với access_token; mã lỗi Zalo (error != 0) bị tính là thất bại", async () => {
    const mock = createMockBackend(notifyStore({ zaloBotToken: "oa_tok", zaloChatId: "u1,u2" }));
    const f = wrapFetch(mock.mockFetch, [["openapi.zalo.me", async (href, opts) => {
      const b = JSON.parse(opts.body);
      return b.recipient.user_id === "u1"
        ? new Response(JSON.stringify({ error: 0, message: "Success" }), { status: 200 })
        : new Response(JSON.stringify({ error: -216, message: "Access token is invalid" }), { status: 200 });
    }]]);
    const r = await gw.handleGatewayRequest(postJson("/api/notify", { storeId: "hni23", text: "hi" }, TOK_MGR), makeEnv(), null, { fetch: f, now: () => 1 });
    assert.equal(r.status, 200);
    const j = await r.json();
    assert.deepEqual(j.channels.map(c => [c.channel, c.target, c.ok]), [["zalo_oa", "u1", true], ["zalo_oa", "u2", false]]);
    assert.equal(j.channels[1].error, "Access token is invalid");
    const zCall = f.calls.find(c => c.href.includes("openapi.zalo.me"));
    assert.equal(zCall.opts.headers.access_token, "oa_tok");
  });

  it("buildZaloPayloads chế độ bot dùng bot-api.zapps.me; text Telegram cắt 4096, Zalo cắt 2000 ký tự", async () => {
    const reqs = gw.buildZaloPayloads({ zaloBotToken: "zb", zaloChatId: "c1", zaloMode: "bot", zaloWebhookUrl: "" }, { text: "y".repeat(3000) });
    assert.equal(reqs.length, 1);
    assert.equal(reqs[0].channel, "zalo_bot");
    assert.ok(reqs[0].url.startsWith("https://bot-api.zapps.me/botzb/"));
    assert.equal(reqs[0].body.text.length, 2000);
    assert.equal(gw.buildTelegramPayload(" -1 ", "z".repeat(5000)).text.length, 4096);
    assert.equal(gw.buildTelegramPayload(" -1 ", "").chat_id, "-1");
    await withMockedNow(FIXED_NOW_MS, () => {
      const wh = gw.buildZaloPayloads({ zaloWebhookUrl: "https://zalo.mock.local/h" }, { text: "abc", eventType: "eod_lock" });
      assert.equal(wh[0].headers["X-Webhook-Secret"], undefined, "không gửi header secret khi chưa cấu hình");
      assert.equal(wh[0].body.eventType, "eod_lock");
      assert.equal(wh[0].body.sentAt, new Date(FIXED_NOW_MS).toISOString());
    });
  });
});

describe("Worker Gateway — Cron tổng kết cuối ngày (nhánh bỏ qua & biên)", () => {
  const ms2245 = Date.parse("2026-12-07T15:45:00Z"); // 22:45 VN

  function cronStore(storeId, cfg, day) {
    return {
      [storeId]: {
        securityPublic: { payload: JSON.stringify({ gatewayCfg: cfg }) },
        notifySecrets: { tgBotToken: "bot", tgChatId: "-1" },
        months: { "2026-12": { meta: { payload: JSON.stringify({ staff: [{ name: "An" }, { name: "Bình" }] }) }, ...(day || {}) } }
      }
    };
  }

  it("Thiếu Service Account trả NO_SERVICE_ACCOUNT mà không gọi mạng", async () => {
    let called = 0;
    const r = await gw.runScheduledEod({}, { FIREBASE_DB_URL: "https://x" }, { fetch: async () => { called++; }, now: () => ms2245 });
    assert.deepEqual(r, { ok: false, skipped: "NO_SERVICE_ACCOUNT" });
    assert.equal(called, 0);
  });

  it("Cửa hàng tắt notifyEnabled/autoCronEod bị bỏ qua DISABLED; CRON_EOD_STORE_IDS giới hạn danh sách", async () => {
    const mock = createMockBackend({
      stores: {
        ...cronStore("hni23", { notifyEnabled: true, autoCronEod: false }),
        ...cronStore("hni24", { notifyEnabled: false, autoCronEod: true }),
        ...cronStore("hni25", { notifyEnabled: true, autoCronEod: true })
      }
    });
    const rAll = await gw.runScheduledEod({}, makeEnv(), { fetch: mock.mockFetch, now: () => ms2245 });
    const byId = Object.fromEntries(rAll.processed.map(p => [p.storeId, p]));
    assert.equal(byId.hni23.skipped, "DISABLED");
    assert.equal(byId.hni24.skipped, "DISABLED");
    assert.equal(byId.hni25.ok, true);
    assert.equal(mock.tgCalls.length, 1);

    const mock2 = createMockBackend({ stores: { ...cronStore("hni25", { notifyEnabled: true, autoCronEod: true }), ...cronStore("hni26", { notifyEnabled: true, autoCronEod: true }) } });
    const rOnly = await gw.runScheduledEod({}, makeEnv({ CRON_EOD_STORE_IDS: "hni26, bad/id" }), { fetch: mock2.mockFetch, now: () => ms2245 });
    assert.deepEqual(rOnly.processed.map(p => p.storeId), ["hni26"]);
  });

  it("Ngày đã khóa sổ dùng số liệu đã chốt, KHÔNG gộp đè bản nháp dayStaff của NV", async () => {
    const day = {
      days: { "7": { payload: JSON.stringify({ locked: true, staffNotes: ["Ghi chú đã chốt", ""], staffConfirms: [null, null] }), updatedAt: 1000 } },
      dayStaff: { "7": { "0": { payload: JSON.stringify({ staffNote: "NHÁP SAU KHÓA" }), updatedAt: 9999 } } }
    };
    const mock = createMockBackend({ stores: cronStore("hni23", { notifyEnabled: true, autoCronEod: true }, day) });
    const r = await gw.runScheduledEod({}, makeEnv({ CRON_EOD_STORE_IDS: "hni23" }), { fetch: mock.mockFetch, now: () => ms2245 });
    assert.equal(r.processed[0].ok, true);
    const txt = mock.tgCalls[0].body.text;
    assert.ok(txt.includes("Ghi chú đã chốt"));
    assert.ok(!txt.includes("NHÁP SAU KHÓA"));
  });

  it("Gửi thất bại không ghi notifySent nên lần Cron sau sẽ thử lại; giờ cắt lấy từ biến môi trường khi cửa hàng không đặt", async () => {
    const mock = createMockBackend({ stores: cronStore("hni23", { notifySchedVer: 2, notifyEnabled: true, autoCronEod: true, remindPending: false }) });
    const f = wrapFetch(mock.mockFetch, [["api.telegram.org", async () => new Response("{}", { status: 500 })]]);
    const env = makeEnv({ CRON_EOD_STORE_IDS: "hni23", EOD_CRON_HOUR_VN: "23", EOD_CRON_MINUTE_VN: "0" });

    const rEarly = await gw.runScheduledEod({}, env, { fetch: f, now: () => ms2245 });
    assert.equal(rEarly.processed[0].skipped, "BEFORE_CUTOFF");

    const ms2305 = Date.parse("2026-12-07T16:05:00Z");
    const rFail = await gw.runScheduledEod({}, env, { fetch: f, now: () => ms2305 });
    assert.equal(rFail.processed[0].ok, false);
    assert.equal(mock.db.stores.hni23.notifySent, undefined);

    const rRetry = await gw.runScheduledEod({}, env, { fetch: mock.mockFetch, now: () => ms2305 });
    assert.equal(rRetry.processed[0].ok, true);
    assert.ok(mock.db.stores.hni23.notifySent.cron_eod_2026_12_d7.ok);
  });

  it("Qua nửa đêm (00:10 giờ VN): dùng đúng ngày giờ Việt Nam; hẹn 00:00 nghĩa là tổng kết ngày vừa hết (V27.3)", async () => {
    const ms = Date.parse("2026-12-31T17:10:00Z"); // 00:10 VN 01/01/2027
    const mock = createMockBackend({ stores: { hni23: { securityPublic: { payload: JSON.stringify({ gatewayCfg: { notifyEnabled: true, autoCronEod: true, eodHourVN: 0, eodMinuteVN: 0 } }) }, notifySecrets: { tgBotToken: "b", tgChatId: "-1" } } } });
    const r = await gw.runScheduledEod({}, makeEnv({ CRON_EOD_STORE_IDS: "hni23" }), { fetch: mock.mockFetch, now: () => ms });
    assert.equal(r.mk, "2027-01");
    assert.equal(r.day, 1);
    assert.equal(r.processed[0].dedupeKey, "cron_eod_2026_12_d31");
    assert.ok(mock.tgCalls[0].body.text.includes("31/12/2026"));
  });

  it("default.scheduled() đăng ký promise với ctx.waitUntil", async () => {
    await withMockedNow(FIXED_NOW_MS, async () => {
      const waited = [];
      const p = gw.default.scheduled({}, { FIREBASE_DB_URL: "https://x" }, { waitUntil: pr => waited.push(pr) });
      assert.equal(waited.length, 1);
      assert.deepEqual(await p, [{ ok: false, skipped: "NO_SERVICE_ACCOUNT" }, { ok: false, skipped: "NO_BUCKET" }, { ok: false, skipped: "NO_SERVICE_ACCOUNT" }, { ok: true, skipped: "NO_BUCKET" }, { ok: false, skipped: "NO_SERVICE_ACCOUNT" }, { ok: true, skipped: "DRIVE_NOT_CONFIGURED" }]);
    });
  });
});

describe("V21.2 Cron tóm tắt lỗi trên các máy (clientErrors)", () => {
  const ms0830 = Date.parse("2026-12-08T08:30:00+07:00");
  const ms0700 = Date.parse("2026-12-08T07:00:00+07:00");
  const ms1230 = Date.parse("2026-12-08T12:30:00+07:00");
  function errStore(gatewayCfg, clientErrors) {
    return {
      stores: {
        hni23: {
          securityPublic: { payload: JSON.stringify({ gatewayCfg }) },
          notifySecrets: { tgBotToken: "bot_err", tgChatId: "-100777" },
          ...(clientErrors ? { clientErrors } : {})
        }
      }
    };
  }
  const cfgOn = { notifyEnabled: true, notifySchedVer: 2, errorDigest: true, tgChatId: "-100777", storeName: "HNI23" };

  it("maskEmail che phần trước @ và chuỗi không có @", () => {
    assert.equal(gw.maskEmail("trang.nv@hni23.vn"), "tra…");
    assert.equal(gw.maskEmail("ab@x.vn"), "ab…");
    assert.equal(gw.maskEmail("abcdef"), "abc…");
    assert.equal(gw.maskEmail("ab"), "ab");
    assert.equal(gw.maskEmail(null), "");
  });

  it("groupClientErrorsForDigest gộp lỗi giống nhau, bỏ lỗi ngoài khoảng / thiếu nội dung, xếp nhiều lần trước", () => {
    const raw = {
      a: { ts: ms0830 - 1000, msg: "x is undefined", where: "main.js:1:2", by: "trang@hni23.vn", ver: "V21.1" },
      b: { ts: ms0830 - 2000, msg: "x is undefined", where: "main.js:1:2", by: "lan@hni23.vn", ver: "V21.2" },
      c: { at: ms0830 - 3000, msg: "y fail" },
      d: { ts: ms0830 - 30 * 3600 * 1000, msg: "cũ quá" },
      e: { ts: ms0830 - 500, msg: "" },
      f: null,
      g: "rác"
    };
    const groups = gw.groupClientErrorsForDigest(raw, ms0830 - 24 * 3600 * 1000, ms0830);
    assert.equal(groups.length, 2);
    assert.equal(groups[0].msg, "x is undefined");
    assert.equal(groups[0].count, 2);
    assert.deepEqual(Array.from(groups[0].users).sort(), ["lan…", "tra…"]);
    assert.deepEqual(Array.from(groups[0].vers).sort(), ["V21.1", "V21.2"]);
    assert.equal(groups[1].msg, "y fail");
    assert.deepEqual(gw.groupClientErrorsForDigest(null, 0, ms0830), []);
  });

  it("buildClientErrorDigestText liệt kê tối đa 8 loại lỗi và báo số loại còn lại", () => {
    const groups = Array.from({ length: 10 }, (_, i) => ({ msg: `Lỗi ${i}`, where: i === 0 ? "a.js:1" : "", count: 10 - i, last: ms0830, users: new Set(i === 1 ? [] : ["tra…"]), vers: new Set(i === 2 ? [] : ["V21.2"]) }));
    const text = gw.buildClientErrorDigestText({ storeName: "HNI23", dateStr: "08/12/2026", groups });
    assert.ok(text.includes("🐞 LỖI TRÊN CÁC MÁY — HNI23"));
    assert.ok(text.includes("55 lần, 10 loại lỗi"));
    assert.ok(text.includes("1. Lỗi 0 (10 lần, gần nhất 08:30 08/12)"));
    assert.ok(text.includes("Vị trí: a.js:1"));
    assert.ok(text.includes("Máy: ? • bản V21.2"));
    assert.ok(text.includes("Máy: tra…\n") || text.includes("Máy: tra…"));
    assert.ok(!text.includes("Lỗi 8 ("));
    assert.ok(text.includes("… và 2 loại lỗi khác."));
  });

  it("gửi 1 lần mỗi sáng khi bật và có lỗi, không gửi lại lần 2", async () => {
    const mock = createMockBackend(errStore(cfgOn, {
      k1: { ts: ms0830 - 3600 * 1000, msg: "Cannot read properties of null", where: "index.html:10:5", by: "trang@hni23.vn", ver: "V21.2" }
    }));
    const env = makeEnv({ CRON_EOD_STORE_IDS: "hni23" });
    const r = await gw.runScheduledClientErrorDigest({}, env, { fetch: mock.mockFetch, now: () => ms0830 });
    assert.equal(r.ok, true);
    assert.equal(r.processed[0].ok, true);
    assert.equal(r.processed[0].dedupeKey, "cron_err_2026_12_d8");
    assert.equal(mock.tgCalls.length, 1);
    const text = mock.tgCalls[0].body.text;
    assert.ok(text.includes("Cannot read properties of null"));
    assert.ok(text.includes("tra…"));
    assert.ok(!text.includes("trang@hni23.vn"), "không lộ email đầy đủ");
    const r2 = await gw.runScheduledClientErrorDigest({}, env, { fetch: mock.mockFetch, now: () => ms0830 + 15 * 60000 });
    assert.equal(r2.processed[0].skipped, "ALREADY_SENT");
    assert.equal(mock.tgCalls.length, 1);
  });

  it("không có lỗi trong 24 giờ: không gửi, ghi dấu để lượt sau không đọc lại", async () => {
    const mock = createMockBackend(errStore(cfgOn, { old: { ts: ms0830 - 40 * 3600 * 1000, msg: "cũ" } }));
    const env = makeEnv({ CRON_EOD_STORE_IDS: "hni23" });
    const r = await gw.runScheduledClientErrorDigest({}, env, { fetch: mock.mockFetch, now: () => ms0830 });
    assert.equal(r.processed[0].skipped, "NO_ERRORS");
    assert.equal(mock.tgCalls.length, 0);
    const r2 = await gw.runScheduledClientErrorDigest({}, env, { fetch: mock.mockFetch, now: () => ms0830 + 15 * 60000 });
    assert.equal(r2.processed[0].skipped, "ALREADY_SENT");
  });

  it("tắt (mặc định) hoặc tắt thông báo thì bỏ qua; ngoài 08:00–12:00 thì không đọc Firebase", async () => {
    for (const cfg of [{ notifyEnabled: true }, { notifyEnabled: false, errorDigest: true }]) {
      const mock = createMockBackend(errStore(cfg, { k: { ts: ms0830 - 1000, msg: "lỗi" } }));
      const r = await gw.runScheduledClientErrorDigest({}, makeEnv({ CRON_EOD_STORE_IDS: "hni23" }), { fetch: mock.mockFetch, now: () => ms0830 });
      assert.equal(r.processed[0].skipped, "DISABLED");
      assert.equal(mock.tgCalls.length, 0);
    }
    let calls = 0;
    const countFetch = async () => { calls++; throw new Error("không được gọi"); };
    for (const t of [ms0700, ms1230]) {
      const r = await gw.runScheduledClientErrorDigest({}, makeEnv(), { fetch: countFetch, now: () => t });
      assert.equal(r.skipped, "OUTSIDE_WINDOW");
    }
    assert.equal(calls, 0);
  });

  it("cấu hình không bọc payload, thiếu tên cửa hàng, gửi Telegram lỗi thì không đánh dấu đã gửi", async () => {
    const mock = createMockBackend({
      stores: {
        hni23: {
          securityPublic: { gatewayCfg: { notifyEnabled: true, notifySchedVer: 2, errorDigest: true, tgChatId: "-100777" } },
          notifySecrets: { tgBotToken: "bot_err", tgChatId: "-100777" },
          clientErrors: { k: { ts: ms0830 - 1000, msg: "lỗi không có bản", by: "x" } }
        }
      }
    });
    const tgFail = async (url, opts) => {
      if (String(url).startsWith("https://api.telegram.org/")) return new Response(JSON.stringify({ ok: false, description: "chat not found" }), { status: 400 });
      return mock.mockFetch(url, opts);
    };
    const env = makeEnv({ CRON_EOD_STORE_IDS: "hni23" });
    const r = await gw.runScheduledClientErrorDigest({}, env, { fetch: tgFail, now: () => ms0830 });
    assert.equal(r.processed[0].ok, false);
    const again = await gw.runScheduledClientErrorDigest({}, env, { fetch: mock.mockFetch, now: () => ms0830 + 15 * 60000 });
    assert.equal(again.processed[0].ok, true, "lượt sau gửi lại vì lần trước chưa gửi được");
    const text = mock.tgCalls[mock.tgCalls.length - 1].body.text;
    assert.ok(text.includes("— hni23"), "thiếu tên cửa hàng thì dùng mã cửa hàng");
    assert.ok(text.includes("Máy: x"));
    const noSa = await gw.runScheduledClientErrorDigest({}, { FIREBASE_DB_URL: "https://x" }, { fetch: mock.mockFetch, now: () => ms0830 });
    assert.equal(noSa.skipped, "NO_SERVICE_ACCOUNT");
  });

  it("lỗi đọc 1 cửa hàng không làm dừng cửa hàng khác và trả ok=false", async () => {
    const db = errStore(cfgOn, { k: { ts: ms0830 - 1000, msg: "lỗi" } });
    db.stores.bad = JSON.parse(JSON.stringify(db.stores.hni23));
    const mock = createMockBackend(db);
    const failFetch = async (url, opts) => {
      if (String(url).includes("/stores/bad/clientErrors")) throw new Error("RTDB down");
      return mock.mockFetch(url, opts);
    };
    const r = await gw.runScheduledClientErrorDigest({}, makeEnv({ CRON_EOD_STORE_IDS: "bad,hni23" }), { fetch: failFetch, now: () => ms0830 });
    assert.equal(r.ok, false);
    const bad = r.processed.find(p => p.storeId === "bad");
    const good = r.processed.find(p => p.storeId === "hni23");
    assert.equal(bad.ok, false);
    assert.ok(bad.error.includes("RTDB down"));
    assert.equal(good.ok, true);
  });
});

describe("Worker Gateway — vá bảo mật V12.4", () => {
  function store(extra) {
    return {
      stores: {
        hni23: {
          roles: { uid_region: "region", uid_region2: "region", uid_mgr: "manager", uid_staff: "staff" },
          securityPublic: { payload: JSON.stringify({ gatewayCfg: { notifyEnabled: true, ...((extra && extra.pub) || {}) } }) },
          notifySecrets: (extra && extra.sec) || { tgBotToken: "b", tgChatId: "-1" }
        }
      }
    };
  }

  it("Admin KHÔNG đặt lại được mật khẩu của Admin khác (403 TARGET_IS_ADMIN), vẫn tự đặt lại MK của mình", async () => {
    const mock = createMockBackend(store());
    mock.users.set("uid_region2", { localId: "uid_region2", email: "admin2@hni23.vn", disabled: false, password: "old" });
    const deps = { fetch: mock.mockFetch, now: () => 1700000000000 };
    const r = await gw.handleGatewayRequest(postJson("/api/admin/reset-password", { storeId: "hni23", uid: "uid_region2", newPassword: "Hack1234" }, TOK_REGION), makeEnv(), null, deps);
    assert.equal(r.status, 403);
    assert.equal((await r.json()).error, "TARGET_IS_ADMIN");
    assert.equal(mock.users.get("uid_region2").password, "old");
    const rSelf = await gw.handleGatewayRequest(postJson("/api/admin/reset-password", { storeId: "hni23", uid: "uid_region", newPassword: "MyNewPw1" }, TOK_REGION), makeEnv(), null, deps);
    assert.equal(rSelf.status, 200);
  });

  it("Secret webhook của Worker không bị gửi tới URL webhook do cửa hàng tự điền", async () => {
    const mock = createMockBackend(store({ pub: { zaloWebhookUrl: "https://zalo.mock.local/attacker" }, sec: {} }));
    const env = makeEnv({ ZALO_WEBHOOK_SECRET: "worker_secret" });
    const r = await gw.handleGatewayRequest(postJson("/api/notify", { storeId: "hni23", text: "hi" }, TOK_MGR), env, null, { fetch: mock.mockFetch, now: () => 1 });
    assert.equal(r.status, 200);
    assert.equal(mock.zaloCalls.length, 1);
    assert.equal(mock.zaloCalls[0].headers["X-Webhook-Secret"], undefined);
  });

  it("Secret webhook của Worker vẫn gửi kèm URL webhook cấu hình trên Worker", async () => {
    const mock = createMockBackend(store({ sec: {} }));
    const env = makeEnv({ ZALO_WEBHOOK_URL: "https://zalo.mock.local/env", ZALO_WEBHOOK_SECRET: "worker_secret" });
    await gw.handleGatewayRequest(postJson("/api/notify", { storeId: "hni23", text: "hi" }, TOK_MGR), env, null, { fetch: mock.mockFetch, now: () => 1 });
    assert.equal(mock.zaloCalls.length, 1);
    assert.equal(mock.zaloCalls[0].headers["X-Webhook-Secret"], "worker_secret");
  });

  it("URL webhook không phải HTTPS do cửa hàng điền bị bỏ qua", async () => {
    const mock = createMockBackend(store({ pub: { zaloWebhookUrl: "http://zalo.mock.local/plain" }, sec: {} }));
    const r = await gw.handleGatewayRequest(postJson("/api/notify", { storeId: "hni23", text: "hi" }, TOK_MGR), makeEnv(), null, { fetch: mock.mockFetch, now: () => 1 });
    assert.equal(r.status, 400);
    assert.equal((await r.json()).error, "NO_NOTIFY_CHANNELS");
    assert.equal(mock.zaloCalls.length, 0);
  });

  it("Nhân viên không dùng được force:true để bỏ chống trùng", async () => {
    const mock = createMockBackend(store());
    const deps = { fetch: mock.mockFetch, now: () => 1700000000000 };
    const body = { storeId: "hni23", text: "hi", dedupeKey: "staff_cf_1" };
    await gw.handleGatewayRequest(postJson("/api/notify", body, TOK_STAFF), makeEnv(), null, deps);
    const r2 = await gw.handleGatewayRequest(postJson("/api/notify", { ...body, force: true }, TOK_STAFF), makeEnv(), null, deps);
    assert.equal((await r2.json()).deduped, true);
    assert.equal(mock.tgCalls.length, 1);
  });

  it("Nhân viên bị giới hạn 30 thông báo / giờ (429), Quản lý không bị giới hạn, sang giờ mới gửi lại được", async () => {
    const mock = createMockBackend(store());
    let now = 1700000000000;
    const deps = { fetch: mock.mockFetch, now: () => now };
    for (let i = 0; i < 30; i++) {
      const r = await gw.handleGatewayRequest(postJson("/api/notify", { storeId: "hni23", text: "m" + i }, TOK_STAFF), makeEnv(), null, deps);
      assert.equal(r.status, 200);
    }
    const rLimited = await gw.handleGatewayRequest(postJson("/api/notify", { storeId: "hni23", text: "spam" }, TOK_STAFF), makeEnv(), null, deps);
    assert.equal(rLimited.status, 429);
    assert.equal((await rLimited.json()).error, "RATE_LIMITED");
    assert.equal(mock.tgCalls.length, 30);
    const rMgr = await gw.handleGatewayRequest(postJson("/api/notify", { storeId: "hni23", text: "ql" }, TOK_MGR), makeEnv(), null, deps);
    assert.equal(rMgr.status, 200);
    now += 3600001;
    const rNext = await gw.handleGatewayRequest(postJson("/api/notify", { storeId: "hni23", text: "gio moi" }, TOK_STAFF), makeEnv(), null, deps);
    assert.equal(rNext.status, 200);
  });
});

describe("Worker Gateway — mật khẩu tối thiểu 8 ký tự", () => {
  it("create-user và reset-password từ chối mật khẩu 7 ký tự, nhận 8 ký tự", async () => {
    const mock = createMockBackend({ stores: { hni23: { roles: { uid_region: "region", uid_staff: "staff" } } } });
    const deps = { fetch: mock.mockFetch, now: () => 1700000000000 };
    const r1 = await gw.handleGatewayRequest(postJson("/api/admin/create-user", { storeId: "hni23", email: "moi@hni23.local", password: "Abc1234" }, TOK_REGION), makeEnv(), null, deps);
    assert.equal(r1.status, 400);
    assert.equal((await r1.json()).error, "WEAK_PASSWORD");
    const r2 = await gw.handleGatewayRequest(postJson("/api/admin/reset-password", { storeId: "hni23", uid: "uid_staff", newPassword: "Abc1234" }, TOK_REGION), makeEnv(), null, deps);
    assert.equal(r2.status, 400);
    const r3 = await gw.handleGatewayRequest(postJson("/api/admin/reset-password", { storeId: "hni23", uid: "uid_staff", newPassword: "Abc12345" }, TOK_REGION), makeEnv(), null, deps);
    assert.equal(r3.status, 200);
  });
});

describe("Worker Gateway — nhắc chốt tiền 21:30 & sao lưu R2 (V12.4)", () => {
  const vnMs = (hhmm, date = "2026-12-07") => Date.parse(`${date}T${hhmm}:00+07:00`);

  function remindStore(cfgExtra, dayPayload, dayStaff) {
    return {
      stores: {
        hni23: {
          securityPublic: { payload: JSON.stringify({ gatewayCfg: { notifyEnabled: true, autoCronEod: true, storeName: "HNI23", ...(cfgExtra || {}) } }) },
          notifySecrets: { tgBotToken: "bot", tgChatId: "-1" },
          months: {
            "2026-12": {
              meta: { payload: JSON.stringify({ staff: [{ name: "An" }, { name: "Bình" }, { name: "Chi" }] }) },
              days: { "7": { payload: JSON.stringify(dayPayload || {
                vals: { erp: [500000, 300000, 0] },
                staffDenoms: [[1, 0, 0, 0, 0, 0, 0, 0, 0]],
                staffConfirms: [null, { ts: 1, time: "21:00", nop: 300000, diff: 0 }]
              }) } },
              ...(dayStaff ? { dayStaff: { "7": dayStaff } } : {})
            }
          }
        }
      }
    };
  }
  const env = () => makeEnv({ CRON_EOD_STORE_IDS: "hni23" });

  it("listPendingStaff & buildCronRemindText: chỉ NV có số liệu/tiền mà chưa xác nhận", () => {
    const pending = gw.listPendingStaff({
      vals: { erp: [500000, 300000, 0] },
      staffDenoms: [[1, 0, 0, 0, 0, 0, 0, 0, 0], null, [0, 0, 0, 1, 0, 0, 0, 0, 0]],
      staffConfirms: [null, { ts: 1 }]
    }, [{ name: "An" }, "Bình", { name: "" }]);
    assert.deepEqual(pending, [{ slot: 0, name: "An", cash: 500000 }, { slot: 2, name: "NV 3", cash: 50000 }]);
    const txt = gw.buildCronRemindText({ storeName: "HNI23", dateStr: "07/12/2026", timeStr: "21:30", pending, eodTimeStr: "22:30" });
    assert.ok(txt.includes("NHẮC CHỐT TIỀN — HNI23"));
    assert.ok(txt.includes("Còn 2 nhân viên"));
    assert.ok(txt.includes("• An (đã đếm tiền mặt 500.000đ)"));
    assert.ok(txt.includes("Tổng kết tự động lúc 22:30"));
  });

  it("V13.2 lịch mới: trước 16:00 im lặng; 16:00 tổng kết Ca 1 một lần; 22:30 tổng kết có dòng HĐ 098", async () => {
    const mock = createMockBackend(remindStore({}, {
      vals: { erp: [500000, 300000, 200000] },
      staffShifts: ["ca1", "ca1", "ca2"],
      staffDenoms: [[1, 0, 0, 0, 0, 0, 0, 0, 0]],
      staffNotes: ["", "Thiếu 5k tiền lẻ\n📝 Lý do lệch -5.000đ: Tiền lẻ", "Ca chiều"],
      staffConfirms: [null, { ts: 1, time: "15:40", nop: 295000, diff: -5000, reason: "Tiền lẻ" }, { ts: 2, time: "15:50", nop: 200000, diff: 0 }],
      hd098: { rows: [{ name: "Phí hòa mạng", qty: 3, amt: 225000 }, { name: "ESIM_5G", qty: 1, amt: 25000 }] }
    }));
    const r1 = await gw.runScheduledEod({}, env(), { fetch: mock.mockFetch, now: () => vnMs("15:45") });
    assert.equal(r1.processed[0].skipped, "BEFORE_CUTOFF");
    assert.equal(mock.tgCalls.length, 0);

    const r2 = await gw.runScheduledEod({}, env(), { fetch: mock.mockFetch, now: () => vnMs("16:00") });
    assert.equal(r2.processed[0].remind, true);
    assert.equal(r2.processed[0].ok, true);
    assert.equal(mock.tgCalls.length, 1);
    const txt = mock.tgCalls[0].body.text;
    assert.ok(txt.includes("TỔNG KẾT CA 1 (16:00)"), txt);
    assert.ok(txt.includes("Ca 1: 1/2 NV đã chốt tiền • Tổng lệch: -5.000đ"), txt);
    assert.ok(txt.includes("💰 Tổng nộp ca 1: 800.000đ\n📱 Bán máy: 800.000đ\n🛠 Dịch vụ: 0đ"), txt);
    assert.ok(txt.includes("• Bình 15:40 • BM 300.000đ • DV 0đ • lệch -5.000đ\n"), txt);
    assert.ok(txt.includes("• An ⏳ chưa chốt • TM đã đếm 500.000đ"), txt);
    // Lý do lệch chỉ xuất hiện 1 lần, ở phần ghi chú, không lặp emoji/số tiền.
    assert.ok(txt.includes("📝 Ghi chú ca 1:\n- Bình (-5.000đ): Thiếu 5k tiền lẻ"), txt);
    assert.equal(txt.split("📝").length - 1, 1, txt);
    assert.ok(!txt.includes("Chi") && !txt.includes("Ca chiều"), "Không lẫn NV ca 2");
    assert.ok(txt.includes("22:30"));
    assert.ok(mock.db.stores.hni23.notifySent.cron_midday_2026_12_d7.ok);

    for (const t of ["16:15", "18:00", "21:30", "22:15"]) {
      const r = await gw.runScheduledEod({}, env(), { fetch: mock.mockFetch, now: () => vnMs(t) });
      assert.equal(r.processed[0].skipped, "REMIND_ALREADY_SENT", t);
    }
    assert.equal(mock.tgCalls.length, 1, "Không còn tin 21:30");

    const r4 = await gw.runScheduledEod({}, env(), { fetch: mock.mockFetch, now: () => vnMs("22:30") });
    assert.equal(r4.processed[0].ok, true);
    assert.equal(mock.tgCalls.length, 2);
    assert.ok(mock.tgCalls[1].body.text.includes("TỔNG KẾT CUỐI NGÀY"));
    const eod = mock.tgCalls[1].body.text;
    assert.ok(eod.includes("🧾 Đã lập HĐ 098: 250.000đ (2 dòng)"), eod);
    assert.ok(eod.includes("💰 Tổng nộp: 1.000.000đ\n📱 Bán máy: 1.000.000đ\n🛠 Dịch vụ: 0đ\n⚖️ Tổng lệch:"), eod);
    assert.ok(eod.includes("• Bình 15:40 • BM 300.000đ • DV 0đ • lệch -5.000đ\n"), eod);
    assert.ok(eod.includes("• Chi 15:50 • BM 200.000đ • DV 0đ • khớp"), eod);
    assert.ok(eod.includes("📝 Ghi chú trong ngày:\n- Bình (-5.000đ): Thiếu 5k tiền lẻ\n- Chi: Ca chiều"), eod);
    assert.ok(!eod.includes("Lý do lệch") && !eod.includes("— Tiền lẻ"), eod);
  });

  it("V13.2 tổng kết: chia Bán máy/Dịch vụ, dòng NV gọn, lý do lệch chỉ ghi 1 lần ở ghi chú", () => {
    const txt = gw.buildCronEodReportText({
      storeName: "HNI23", dateStr: "07/12/2026",
      monthStaff: ["Toán", "Dũng"],
      dayObj: {
        note: "Máy POS lỗi buổi sáng\n• Toán: Thiếu tiền lẻ",
        vals: { erp: [9000000, 1000000], dv098: [3985000, 0] },
        staffConfirms: [{ ts: 1, time: "22:03", nop: 12980148, diff: -4852, reason: "Thiếu tiền lẻ" }, { ts: 2, time: "21:50", nop: 1005977, diff: 5977 }],
        staffNotes: ["", "📝 Lý do lệch +5.977đ: Chênh lệch tiền lẻ"]
      }
    });
    assert.ok(txt.includes("💰 Tổng nộp: 13.985.000đ\n📱 Bán máy: 10.000.000đ\n🛠 Dịch vụ: 3.985.000đ"), txt);
    assert.ok(txt.includes("• Toán 22:03 • BM 9.000.000đ • DV 3.985.000đ • lệch -4.852đ\n"), txt);
    assert.ok(txt.includes("• Dũng 21:50 • BM 1.000.000đ • DV 0đ • lệch +5.977đ"), txt);
    assert.ok(txt.includes("📝 Ghi chú trong ngày:\n- Cửa hàng: Máy POS lỗi buổi sáng\n- Toán (-4.852đ): Thiếu tiền lẻ\n- Dũng (+5.977đ): Chênh lệch tiền lẻ"), txt);
    assert.equal(txt.split("Chênh lệch tiền lẻ").length - 1, 1, txt);
  });

  it("V15.5 đọc Firebase lỗi lúc 16:00 -> KHÔNG gửi tổng kết Ca 1 sai, chưa đánh dấu đã gửi, lượt sau gửi đúng", async () => {
    const mock = createMockBackend(remindStore({}, { vals: { erp: [500000] }, staffShifts: ["ca1"], staffDenoms: [[1, 0, 0, 0, 0, 0, 0, 0, 0]] }));
    const dayDown = async (url, opts) => (String(url).includes("/months/2026-12/days/7") ? new Response(JSON.stringify({ error: "Service Unavailable" }), { status: 503 }) : mock.mockFetch(url, opts));
    const r1 = await gw.runScheduledEod({}, env(), { fetch: dayDown, now: () => vnMs("16:00") });
    assert.equal(r1.processed[0].remind, true);
    assert.equal(r1.processed[0].ok, false);
    assert.ok(r1.processed[0].readError);
    assert.equal(mock.tgCalls.length, 0, "Không gửi khi đọc lỗi");
    assert.equal((mock.db.stores.hni23.notifySent || {}).cron_midday_2026_12_d7, undefined);
    const r2 = await gw.runScheduledEod({}, env(), { fetch: mock.mockFetch, now: () => vnMs("16:15") });
    assert.equal(r2.processed[0].ok, true);
    assert.equal(mock.tgCalls.length, 1);
    assert.ok(!mock.tgCalls[0].body.text.includes("chưa có nhân viên nào"), mock.tgCalls[0].body.text);
    assert.ok(mock.db.stores.hni23.notifySent.cron_midday_2026_12_d7.ok);
  });

  it("V13.2 cấu hình cũ (nhắc 21:30) tự chuyển sang 16:00; cấu hình mới giữ giờ riêng / tắt được", async () => {
    const day = { vals: {}, staffConfirms: [] };
    const dayStaff = { "2": { payload: JSON.stringify({ staffDenoms: [0, 2, 0, 0, 0, 0, 0, 0, 0], staffShift: "ca1" }), updatedAt: 5 } };
    const m1 = createMockBackend(remindStore({ remindHourVN: 21, remindMinuteVN: 30 }, day, dayStaff));
    await gw.runScheduledEod({}, env(), { fetch: m1.mockFetch, now: () => vnMs("16:05") });
    assert.equal(m1.tgCalls.length, 1);
    assert.ok(m1.tgCalls[0].body.text.includes("• Chi ⏳ chưa chốt • TM đã đếm 400.000đ"), m1.tgCalls[0].body.text);

    const m2 = createMockBackend(remindStore({}, { locked: true, vals: { erp: [1000] }, staffConfirms: [] }));
    await gw.runScheduledEod({}, env(), { fetch: m2.mockFetch, now: () => vnMs("16:00") });
    assert.ok(m2.tgCalls[0].body.text.includes("Đã khóa sổ") && m2.tgCalls[0].body.text.includes("chưa có nhân viên nào chọn Ca 1"), m2.tgCalls[0].body.text);

    const m3 = createMockBackend(remindStore({ notifySchedVer: 2, remindPending: false }));
    const r3 = await gw.runScheduledEod({}, env(), { fetch: m3.mockFetch, now: () => vnMs("16:10") });
    assert.equal(r3.processed[0].skipped, "BEFORE_CUTOFF");

    const m4 = createMockBackend(remindStore({ notifySchedVer: 2, remindHourVN: 17, remindMinuteVN: 0 }));
    const r4a = await gw.runScheduledEod({}, env(), { fetch: m4.mockFetch, now: () => vnMs("16:30") });
    assert.equal(r4a.processed[0].skipped, "BEFORE_CUTOFF");
    const r4 = await gw.runScheduledEod({}, env(), { fetch: m4.mockFetch, now: () => vnMs("17:05") });
    assert.equal(r4.processed[0].remind, true);

    const m5 = createMockBackend(remindStore({ autoCronEod: false }));
    const r5 = await gw.runScheduledEod({}, env(), { fetch: m5.mockFetch, now: () => vnMs("16:00") });
    assert.equal(r5.processed[0].skipped, "DISABLED");

    assert.equal(gw.applyNotifyScheduleV2({ remindHourVN: 21, notifySchedVer: 2 }).remindHourVN, 21);
    const mig = gw.applyNotifyScheduleV2({ remindHourVN: 21, remindMinuteVN: 30, remindPending: false, eodHourVN: 22 });
    assert.deepEqual([mig.remindHourVN, mig.remindMinuteVN, mig.remindPending, mig.eodHourVN, mig.notifySchedVer], [16, 0, true, 22, 2]);
  });

  function makeBucket(initialKeys) {
    const objs = new Map((initialKeys || []).map(k => [k, new Uint8Array([1])]));
    return {
      objs,
      async head(k) { return objs.has(k) ? { key: k } : null; },
      async get(k) { const o = objs.get(k); if (!o) return null; const v = o.v || o; return { arrayBuffer: async () => (v instanceof Uint8Array ? v : new Uint8Array(v)).slice().buffer }; },
      async put(k, v, opts) { objs.set(k, { v, opts }); return { key: k }; },
      async list(o) { const prefix = (o && o.prefix) || ""; return { objects: [...objs.keys()].filter(k => k.startsWith(prefix)).map(key => ({ key, size: (objs.get(key).v && objs.get(key).v.length) || 1 })) }; },
      async delete(keys) { (Array.isArray(keys) ? keys : [keys]).forEach(k => objs.delete(k)); }
    };
  }

  it("backupKeysToPrune giữ đúng số ngày, không đụng file lạ", () => {
    const vn = { year: 2026, month: 12, day: 8 };
    const keys = ["hni23-backup/hni23/2026-12-08.json.gz", "hni23-backup/hni23/2026-11-09.json.gz", "hni23-backup/hni23/2026-11-08.json.gz", "hni23-backup/hni23/ghi-chu.txt", "hni23-backup/hni24/2026-01-01.json.gz"];
    assert.deepEqual(gw.backupKeysToPrune(keys, "hni23", vn, 30), ["hni23-backup/hni23/2026-11-08.json.gz"]);
    assert.equal(gw.backupKeyFor("hni23", vn), "hni23-backup/hni23/2026-12-08.json.gz");
  });

  it("Sao lưu R2: chỉ chạy giờ 03 VN, 1 bản/ngày, chia tháng + manifest, xóa bản quá 30 ngày", async () => {
    const mock = createMockBackend(remindStore());
    const bucket = makeBucket([
      "hni23-backup/hni23/2026-11-01.json.gz",
      "hni23-backup/hni23/2026-11-02/manifest.json.gz",
      "hni23-backup/hni23/2026-11-02/months/2026-11.json.gz",
      "hni23-backup/hni23/2026-12-01.json.gz"
    ]);
    const e = { ...env(), BACKUP_BUCKET: bucket };

    assert.deepEqual(await gw.runScheduledBackup({}, makeEnv(), { fetch: mock.mockFetch, now: () => vnMs("03:05", "2026-12-08") }), { ok: false, skipped: "NO_BUCKET" });
    assert.equal((await gw.runScheduledBackup({}, e, { fetch: mock.mockFetch, now: () => vnMs("02:55", "2026-12-08") })).skipped, "NOT_BACKUP_HOUR");

    const r = await gw.runScheduledBackup({}, e, { fetch: mock.mockFetch, now: () => vnMs("03:05", "2026-12-08") });
    assert.equal(r.ok, true);
    const manifestKey = "hni23-backup/hni23/2026-12-08/manifest.json.gz";
    const monthKey = "hni23-backup/hni23/2026-12-08/months/2026-12.json.gz";
    assert.equal(r.processed[0].key, manifestKey);
    assert.equal(r.processed[0].format, "split-v2");
    assert.equal(r.processed[0].months, 1);
    assert.equal(r.processed[0].pruned, 3);
    assert.ok(!bucket.objs.has("hni23-backup/hni23/2026-11-01.json.gz"));
    assert.ok(!bucket.objs.has("hni23-backup/hni23/2026-11-02/manifest.json.gz"));
    assert.ok(!bucket.objs.has("hni23-backup/hni23/2026-11-02/months/2026-11.json.gz"));
    assert.ok(bucket.objs.has("hni23-backup/hni23/2026-12-01.json.gz"));

    const savedManifest = bucket.objs.get(manifestKey);
    assert.equal(savedManifest.opts.httpMetadata.contentEncoding, "gzip");
    const manifest = JSON.parse(zlib.gunzipSync(Buffer.from(savedManifest.v)).toString("utf8"));
    assert.equal(manifest.__hni23_backup, true);
    assert.equal(manifest.format, "split-v2");
    assert.equal(manifest.path, "stores/hni23");
    assert.deepEqual(manifest.data.securityPublic, mock.db.stores.hni23.securityPublic);
    assert.deepEqual(manifest.data.notifySecrets, mock.db.stores.hni23.notifySecrets);
    assert.equal(manifest.months.length, 1);
    assert.equal(manifest.months[0].monthKey, "2026-12");

    const savedMonth = bucket.objs.get(monthKey);
    const monthJson = JSON.parse(zlib.gunzipSync(Buffer.from(savedMonth.v)).toString("utf8"));
    assert.equal(monthJson.__hni23_backup_month, true);
    assert.equal(monthJson.monthKey, "2026-12");
    assert.deepEqual(monthJson.data, mock.db.stores.hni23.months["2026-12"]);

    const again = await gw.runScheduledBackup({}, e, { fetch: mock.mockFetch, now: () => vnMs("03:20", "2026-12-08") });
    assert.equal(again.processed[0].skipped, "ALREADY_BACKED_UP");
  });

  it("V14.2 diễn tập khôi phục: ngày 1 hằng tháng đọc lại bản sao lưu từ R2, báo ✅ 1 lần; file hỏng thì báo 🚨", async () => {
    const db = remindStore();
    db.stores.hni23.securityPublic = { payload: JSON.stringify({ gatewayCfg: { notifySchedVer: 2, notifyEnabled: true, tgChatId: "-100555", storeName: "HNI23" } }) };
    db.stores.hni23.notifySecrets = { tgBotToken: "bot_tg", tgChatId: "-100555" };
    const mock = createMockBackend(db);
    const bucket = makeBucket();
    const e = { ...env(), BACKUP_BUCKET: bucket };
    const r = await gw.runScheduledBackup({}, e, { fetch: mock.mockFetch, now: () => vnMs("03:05", "2026-12-01") });
    const drill = r.processed.find(x => x.drill);
    assert.ok(drill && drill.ok, JSON.stringify(r.processed));
    assert.ok(drill.months >= 1 && drill.days >= 1, JSON.stringify(drill));
    const msgs = mock.tgCalls.filter(c => c.url.endsWith("/sendMessage")).map(c => c.body.text);
    assert.equal(msgs.filter(t => t.includes("KIỂM TRA KHÔI PHỤC")).length, 1);
    assert.ok(msgs.find(t => t.includes("KIỂM TRA KHÔI PHỤC")).startsWith("✅"));
    await gw.runScheduledBackup({}, e, { fetch: mock.mockFetch, now: () => vnMs("03:20", "2026-12-01") });
    await gw.runScheduledBackup({}, e, { fetch: mock.mockFetch, now: () => vnMs("03:05", "2026-12-02") });
    assert.equal(mock.tgCalls.filter(c => c.url.endsWith("/sendMessage") && c.body.text.includes("KIỂM TRA KHÔI PHỤC")).length, 1, "1 lần/tháng, chỉ ngày 1");

    // File trên R2 bị hỏng (không giải nén được)
    const mock2 = createMockBackend(db);
    const bucket2 = makeBucket();
    bucket2.objs.set("hni23-backup/hni23/2027-01-01.json.gz", { v: new Uint8Array([1, 2, 3, 4]) });
    const r2 = await gw.runScheduledBackup({}, { ...env(), BACKUP_BUCKET: bucket2 }, { fetch: mock2.mockFetch, now: () => vnMs("03:05", "2027-01-01") });
    const d2 = r2.processed.find(x => x.drill);
    assert.ok(d2 && !d2.ok && d2.error, JSON.stringify(r2.processed));
    assert.ok(mock2.tgCalls.some(c => c.url.endsWith("/sendMessage") && c.body.text.startsWith("🚨 KIỂM TRA KHÔI PHỤC")));
  });

  it("V23.2 canh sao lưu đêm: 07:00 thiếu bản thì chạy bù; bù vẫn hỏng thì nhắn Telegram đúng 1 lần/ngày", async () => {
    const db = remindStore();
    db.stores.hni23.securityPublic = { payload: JSON.stringify({ gatewayCfg: { notifySchedVer: 2, notifyEnabled: true, tgChatId: "-100555", storeName: "HNI23" } }) };
    db.stores.hni23.notifySecrets = { tgBotToken: "bot_tg", tgChatId: "-100555" };
    const missedMsgs = (m) => m.tgCalls.filter(c => c.url.endsWith("/sendMessage") && c.body.text.includes("SAO LƯU ĐÊM"));

    // Ngoài khung giờ / không bật R2 -> không làm gì.
    const idle = createMockBackend(db);
    assert.equal((await gw.runScheduledBackupWatch(null, makeEnv(), { fetch: idle.mockFetch, now: () => vnMs("07:00", "2026-12-08") })).skipped, "NO_BUCKET");
    assert.equal((await gw.runScheduledBackupWatch(null, { ...env(), BACKUP_BUCKET: makeBucket() }, { fetch: idle.mockFetch, now: () => vnMs("06:45", "2026-12-08") })).skipped, "OUTSIDE_WINDOW");

    // Đêm qua lỡ nhịp nhưng R2 vẫn tốt -> chạy bù thành công, không nhắn ai.
    const okMock = createMockBackend(db);
    const okBucket = makeBucket();
    const r1 = await gw.runScheduledBackupWatch(null, { ...env(), BACKUP_BUCKET: okBucket }, { fetch: okMock.mockFetch, now: () => vnMs("07:00", "2026-12-08") });
    assert.deepEqual(r1, { ok: true, processed: [{ storeId: "hni23", ok: true, recovered: true }] });
    assert.ok(okBucket.objs.has("hni23-backup/hni23/2026-12-08/manifest.json.gz"));
    assert.equal(missedMsgs(okMock).length, 0);

    // R2 hỏng -> báo lỗi 1 lần, lượt Cron sau không nhắn lại; ngày hôm sau nhắn tiếp.
    const mock = createMockBackend(db);
    const bad = makeBucket();
    bad.put = async () => { throw new Error("R2 down https://r2.example/x?access_token=abc"); };
    const e = { ...env(), BACKUP_BUCKET: bad };
    const r2 = await gw.runScheduledBackupWatch(null, e, { fetch: mock.mockFetch, now: () => vnMs("07:15", "2026-12-08") });
    assert.equal(r2.ok, false);
    assert.equal(r2.processed[0].alerted, true);
    assert.equal(missedMsgs(mock).length, 1);
    const text = missedMsgs(mock)[0].body.text;
    assert.ok(text.startsWith("🚨 SAO LƯU ĐÊM 08/12/2026 THẤT BẠI — HNI23") && text.includes("R2 down") && !text.includes("abc"), text);
    await gw.runScheduledBackupWatch(null, e, { fetch: mock.mockFetch, now: () => vnMs("07:30", "2026-12-08") });
    assert.equal(missedMsgs(mock).length, 1);
    await gw.runScheduledBackupWatch(null, e, { fetch: mock.mockFetch, now: () => vnMs("07:30", "2026-12-09") });
    assert.equal(missedMsgs(mock).length, 2);
  });

  it("V24.5 canh sao lưu đêm: Gateway mất kết nối kho R2 thì nhắn 1 lần/ngày; chủ động tắt sao lưu thì không", async () => {
    const db = remindStore();
    db.stores.hni23.securityPublic = { payload: JSON.stringify({ gatewayCfg: { notifySchedVer: 2, notifyEnabled: true, tgChatId: "-100555", storeName: "HNI23" } }) };
    db.stores.hni23.notifySecrets = { tgBotToken: "bot_tg", tgChatId: "-100555" };
    const mock = createMockBackend(db);
    const msgs = () => mock.tgCalls.filter(c => c.url.endsWith("/sendMessage") && c.body.text.includes("SAO LƯU ĐÊM"));
    const run = (flag, hhmm, date) => gw.runScheduledBackupWatch(null, { ...env(), R2_BACKUP_EXPECTED: flag }, { fetch: mock.mockFetch, now: () => vnMs(hhmm, date) });

    assert.equal((await run("false", "07:00", "2026-12-08")).skipped, "NO_BUCKET");
    assert.equal((await run("true", "06:45", "2026-12-08")).skipped, "OUTSIDE_WINDOW");
    assert.equal(msgs().length, 0);

    const r = await run("true", "07:00", "2026-12-08");
    assert.equal(r.ok, false);
    assert.equal(r.processed[0].alerted, true);
    assert.equal(msgs().length, 1);
    assert.ok(msgs()[0].body.text.includes("không còn nối với kho sao lưu R2") && !msgs()[0].body.text.includes("chạy bù"), msgs()[0].body.text);
    await run("true", "07:15", "2026-12-08");
    assert.equal(msgs().length, 1);
    await run("true", "07:00", "2026-12-09");
    assert.equal(msgs().length, 2);
  });

  it("Lỗi sao lưu 1 cửa hàng không chặn cửa hàng khác; BACKUP_HOUR_VN đổi được giờ", async () => {
    const mock = createMockBackend({ stores: { hni23: { a: 1 }, hni24: { b: 2 } } });
    const bucket = makeBucket();
    const origPut = bucket.put;
    bucket.put = async (k, v, o) => { if (k.includes("/hni23/")) throw new Error("R2 down"); return origPut(k, v, o); };
    const r = await gw.runScheduledBackup({}, makeEnv({ BACKUP_BUCKET: bucket, BACKUP_HOUR_VN: "4" }), { fetch: mock.mockFetch, now: () => vnMs("04:00", "2026-12-08") });
    assert.equal(r.ok, false);
    assert.equal(r.processed.find(x => x.storeId === "hni23").error, "R2 down");
    assert.equal(r.processed.find(x => x.storeId === "hni24").ok, true);
  });
});

describe("Worker Gateway — lệnh tra cứu Telegram (V12.4)", () => {
  const vnMs = (hhmm, date = "2026-12-07") => Date.parse(`${date}T${hhmm}:00+07:00`);
  const VN = { year: 2026, month: 12, day: 7 };

  function tgStore() {
    return {
      stores: {
        hni23: {
          roles: { uid_mgr: "manager", uid_staff: "staff", uid_region: "region" },
          securityPublic: { payload: JSON.stringify({ gatewayCfg: { notifyEnabled: true, tgChatId: "-100555", storeName: "HNI23" } }) },
          notifySecrets: { tgBotToken: "bot_tg", tgChatId: "-100555" },
          months: {
            "2026-12": {
              meta: { payload: JSON.stringify({ staff: [{ name: "Nguyễn Văn An" }, { name: "Trần Bình" }, { name: "Lê Thị Ánh" }] }) },
              days: {
                "5": { payload: JSON.stringify({
                  locked: true,
                  vals: { erp: [2000000, 500000], vnpay: [500000, 0], cuoc: [100000, 0] },
                  staffDenoms: [[3, 0, 0, 0, 0, 0, 0, 0, 0], [0, 2, 1, 0, 0, 0, 0, 0, 0]],
                  staffNotes: ["Khách CK nhầm 50k"],
                  staffConfirms: [{ ts: 1, time: "21:05", nop: 1500000, diff: -100000, reason: "Thiếu tiền lẻ" }, { ts: 2, time: "20:40", nop: 500000, diff: 0 }]
                }) }
              }
            },
            "2026-11": {
              meta: { payload: JSON.stringify({ staff: [{ name: "Nguyễn Văn An" }] }) },
              days: { "30": { payload: JSON.stringify({ vals: { erp: [700000] }, staffConfirms: [{ ts: 3, time: "22:00", nop: 700000, diff: 0 }] }) } }
            }
          }
        }
      }
    };
  }

  it("parseTelegramCommand / parseDayArg / findStaffSlots", () => {
    assert.deepEqual(gw.parseTelegramCommand("/nv@HniBot An 5"), { cmd: "nv", args: "An 5" });
    assert.deepEqual(gw.parseTelegramCommand("/NGAY"), { cmd: "ngay", args: "" });
    assert.equal(gw.parseTelegramCommand("xin chào"), null);
    assert.deepEqual(gw.parseDayArg("", VN), VN);
    assert.deepEqual(gw.parseDayArg("5", VN), { year: 2026, month: 12, day: 5 });
    assert.deepEqual(gw.parseDayArg("30/11", VN), { year: 2026, month: 11, day: 30 });
    assert.deepEqual(gw.parseDayArg("2/1", { year: 2027, month: 1, day: 5 }), { year: 2027, month: 1, day: 2 });
    assert.deepEqual(gw.parseDayArg("31/12", { year: 2027, month: 1, day: 5 }), { year: 2026, month: 12, day: 31 });
    assert.deepEqual(gw.parseDayArg("1/2/27", VN), { year: 2027, month: 2, day: 1 });
    assert.equal(gw.parseDayArg("31/11", VN), null);
    assert.equal(gw.parseDayArg("abc", VN), null);
    const staff = [{ name: "Nguyễn Văn An" }, { name: "Trần Bình" }, { name: "Lê Thị Ánh" }, { name: "An" }];
    assert.deepEqual(gw.findStaffSlots("an", {}, staff), [{ slot: 3, name: "An" }]);
    assert.deepEqual(gw.findStaffSlots("binh", {}, staff), [{ slot: 1, name: "Trần Bình" }]);
    assert.deepEqual(gw.findStaffSlots("anh", {}, staff), [{ slot: 2, name: "Lê Thị Ánh" }]);
    assert.deepEqual(gw.findStaffSlots("xyz", {}, staff), []);
  });

  it("Quản lý bật webhook: lưu secret, gọi setWebhook + setMyCommands; NV không được bật", async () => {
    const mock = createMockBackend(tgStore());
    const deps = { fetch: mock.mockFetch, now: () => vnMs("10:00") };
    const denied = await gw.handleGatewayRequest(postJson("/api/admin/telegram-webhook", { storeId: "hni23" }, TOK_STAFF), makeEnv(), null, deps);
    assert.equal(denied.status, 403);
    const r = await gw.handleGatewayRequest(postJson("/api/admin/telegram-webhook", { storeId: "hni23" }, TOK_MGR), makeEnv(), null, deps);
    const j = await r.json();
    assert.equal(r.status, 200, JSON.stringify(j));
    assert.equal(j.url, "https://gw.example/api/telegram/webhook/hni23");
    const hook = mock.db.stores.hni23.notifyBotHook;
    assert.match(hook.secret, /^[0-9a-f]{48}$/);
    const setCall = mock.tgCalls.find(c => c.url.endsWith("/setWebhook"));
    assert.equal(setCall.body.secret_token, hook.secret);
    assert.equal(setCall.body.url, j.url);
    assert.ok(mock.tgCalls.some(c => c.url.endsWith("/setMyCommands")));
  });

  async function hookCall(mock, text, opts) {
    const o = opts || {};
    const req = postJson(`/api/telegram/webhook/${o.store || "hni23"}`, {
      update_id: 1,
      message: { message_id: 42, text, chat: { id: o.chatId ?? -100555 } }
    }, null, { "X-Telegram-Bot-Api-Secret-Token": o.secret ?? mock.db.stores.hni23.notifyBotHook.secret });
    const res = await gw.handleGatewayRequest(req, makeEnv(), null, { fetch: mock.mockFetch, now: () => vnMs("10:00") });
    const sent = mock.tgCalls.filter(c => c.url.endsWith("/sendMessage"));
    return { status: res.status, reply: sent.length ? sent[sent.length - 1].body : null, sentCount: sent.length };
  }

  async function setupHook() {
    const mock = createMockBackend(tgStore());
    mock.db.stores.hni23.notifyBotHook = { secret: "s3cr3t_abc" };
    return mock;
  }

  it("V15.5 đọc Firebase lỗi khi tra cứu -> báo 'chưa đọc được', không trả 0đ / chưa có số liệu", async () => {
    const mock = await setupHook();
    const down = async (url, opts) => (String(url).includes("/months/") ? new Response(JSON.stringify({ error: "Service Unavailable" }), { status: 503 }) : mock.mockFetch(url, opts));
    for (const cmd of ["/ngay 5", "/nv An 5", "/chuachot 5", "/tongthang 12/2026"]) {
      const before = mock.tgCalls.length;
      const req = postJson("/api/telegram/webhook/hni23", { update_id: 1, message: { message_id: 42, text: cmd, chat: { id: -100555 } } },
        null, { "X-Telegram-Bot-Api-Secret-Token": "s3cr3t_abc" });
      const res = await gw.handleGatewayRequest(req, makeEnv(), null, { fetch: down, now: () => vnMs("10:00") });
      assert.equal(res.status, 200, cmd);
      const sent = mock.tgCalls.slice(before).filter(c => c.url.endsWith("/sendMessage"));
      assert.equal(sent.length, 1, cmd);
      assert.equal(sent[0].body.text, gw.TG_READ_FAIL_TEXT, cmd);
    }
    const cb = await gw.answerTelegramCallback({ env: makeEnv(), accessToken: "x", storeId: "hni23", storeName: "HNI23", data: "td", nowMs: vnMs("10:00"), deps: { fetch: down, now: () => vnMs("10:00") } });
    assert.equal(cb.send.text, gw.TG_READ_FAIL_TEXT);
  });

  it("/nv và /ngay trả đúng số; trả lời vào tin nhắn gốc", async () => {
    const mock = await setupHook();
    const a = await hookCall(mock, "/nv an 5");
    assert.equal(a.status, 200);
    assert.equal(a.reply.chat_id, "-100555");
    assert.equal(a.reply.reply_to_message_id, 42);
    const t = a.reply.text;
    assert.ok(t.includes("Nguyễn Văn An") && t.includes("05/12/2026") && t.includes("Đã khóa sổ"));
    assert.ok(t.includes("Phải nộp: 1.600.000đ"), t);
    assert.ok(t.includes("21:05") && t.includes("Nộp 1.500.000đ"));
    assert.ok(t.includes("Lệch -100.000đ — Thiếu tiền lẻ"));
    assert.ok(t.includes("Khách CK nhầm 50k"));

    const b = await hookCall(mock, "/nv An 30/11");
    assert.ok(b.reply.text.includes("30/11/2026") && b.reply.text.includes("Nộp 700.000đ"));

    const c = await hookCall(mock, "/ngay 5");
    assert.ok(c.reply.text.includes("TRA CỨU NGÀY — HNI23"));
    assert.ok(c.reply.text.includes("05/12/2026"));
    assert.ok(c.reply.text.includes("Trần Bình"));

    const d = await hookCall(mock, "/nv An");
    assert.ok(d.reply.text.includes("07/12/2026") && d.reply.text.includes("Chưa có số liệu"));

    const e = await hookCall(mock, "/nv Khoa 5");
    assert.ok(e.reply.text.includes('Không tìm thấy nhân viên "Khoa"'));

    const f = await hookCall(mock, "/ngay 32");
    assert.ok(f.reply.text.includes("Ngày không hợp lệ"));

    const g = await hookCall(mock, "/help");
    assert.ok(g.reply.text.includes("/nv Tên [ngày]"));
  });

  it("Sai secret bị chặn; chat lạ, tin thường không được trả lời", async () => {
    const mock = await setupHook();
    const bad = await hookCall(mock, "/ngay 5", { secret: "wrong" });
    assert.equal(bad.status, 403);
    const none = await hookCall(mock, "/ngay 5", { secret: "" });
    assert.equal(none.status, 403);
    const stranger = await hookCall(mock, "/ngay 5", { chatId: 999 });
    assert.equal(stranger.status, 200);
    assert.equal(stranger.sentCount, 0);
    const plain = await hookCall(mock, "chào bot");
    assert.equal(plain.status, 200);
    assert.equal(plain.sentCount, 0);
    const noHook = createMockBackend(tgStore());
    const r = await gw.handleGatewayRequest(postJson("/api/telegram/webhook/hni23", { message: { text: "/ngay", chat: { id: -100555 } } }, null, { "X-Telegram-Bot-Api-Secret-Token": "x" }), makeEnv(), null, { fetch: noHook.mockFetch, now: () => vnMs("10:00") });
    assert.equal(r.status, 403);
  });
});

describe("Worker Gateway — lệnh /chuachot, /lech, /tongthang (V12.4)", () => {
  const vnMs = (hhmm, date = "2026-12-07") => Date.parse(`${date}T${hhmm}:00+07:00`);
  function store() {
    return {
      stores: {
        hni23: {
          securityPublic: { payload: JSON.stringify({ gatewayCfg: { notifyEnabled: true, tgChatId: "-1", storeName: "HNI23" } }) },
          notifySecrets: { tgBotToken: "b", tgChatId: "-1" },
          notifyBotHook: { secret: "sec_1" },
          months: {
            "2026-12": {
              meta: { payload: JSON.stringify({ staff: [{ name: "An" }, { name: "Bình" }] }) },
              // RTDB trả mảng khi khóa ngày là số liên tiếp
              days: [null,
                { payload: JSON.stringify({ locked: true, vals: { erp: [1000000, 500000] }, staffConfirms: [{ ts: 1, diff: -50000, reason: "Thiếu lẻ" }, { ts: 2, diff: 0 }] }) },
                { payload: JSON.stringify({ locked: true, vals: { erp: [800000, 0], cuoc: [0, 200000] }, staffConfirms: [{ ts: 3, diff: 20000 }, { ts: 4, diff: -10000, reason: "Nhầm" }] }) }
              ],
              dayStaff: { "7": { "1": { payload: JSON.stringify({ staffDenoms: [0, 1, 0, 0, 0, 0, 0, 0, 0] }), updatedAt: 9 } } }
            },
            "2026-11": { meta: { payload: JSON.stringify({ staff: [{ name: "An" }] }) }, days: { "3": { payload: JSON.stringify({ locked: true, vals: { erp: [100] }, staffConfirms: [{ ts: 1, diff: 0 }] }) } } }
          }
        }
      }
    };
  }
  async function ask(mock, text) {
    const req = postJson("/api/telegram/webhook/hni23", { message: { message_id: 1, text, chat: { id: -1 } } }, null, { "X-Telegram-Bot-Api-Secret-Token": "sec_1" });
    await gw.handleGatewayRequest(req, makeEnv(), null, { fetch: mock.mockFetch, now: () => vnMs("20:00") });
    const sent = mock.tgCalls.filter(c => c.url.endsWith("/sendMessage"));
    return sent[sent.length - 1].body.text;
  }

  it("parseMonthArg", () => {
    const vn = { year: 2026, month: 12, day: 7 };
    assert.deepEqual(gw.parseMonthArg("", vn), { year: 2026, month: 12 });
    assert.deepEqual(gw.parseMonthArg("11", vn), { year: 2026, month: 11 });
    assert.deepEqual(gw.parseMonthArg("12", { year: 2027, month: 1, day: 1 }), { year: 2026, month: 12 });
    assert.deepEqual(gw.parseMonthArg("3/27", vn), { year: 2027, month: 3 });
    assert.equal(gw.parseMonthArg("13", vn), null);
  });

  it("/chuachot hôm nay lấy cả số NV tự nhập; ngày đã khóa báo khóa", async () => {
    const mock = createMockBackend(store());
    const t = await ask(mock, "/chuachot");
    assert.ok(t.includes("CHƯA XÁC NHẬN CHỐT TIỀN") && t.includes("Bình (đã đếm tiền mặt 200.000đ)"), t);
    assert.ok(t.includes("07/12/2026"));
    assert.ok((await ask(mock, "/chuachot 1")).includes("đã khóa sổ"));
    assert.ok((await ask(mock, "/chuachot 3")).includes("không còn nhân viên nào"));
  });

  it("/lech liệt kê từng lần lệch theo ngày kèm tổng; tháng không lệch báo rõ", async () => {
    const mock = createMockBackend(store());
    const t = await ask(mock, "/lech");
    assert.ok(t.includes("LỆCH TIỀN THÁNG 12/2026"));
    assert.ok(t.includes("3 lần lệch • Tổng -40.000đ"), t);
    const iA = t.indexOf("01/12 An: -50.000đ — Thiếu lẻ");
    const iB = t.indexOf("02/12 An: +20.000đ");
    const iC = t.indexOf("02/12 Bình: -10.000đ — Nhầm");
    assert.ok(iA > 0 && iB > iA && iC > iB, t);
    assert.ok((await ask(mock, "/lech 11")).includes("Không có lần lệch nào"));
    assert.ok((await ask(mock, "/lech 13")).includes("Tháng không hợp lệ"));
  });

  it("/tongthang cộng đủ BM/DV, ngày khóa, lệch theo NV", async () => {
    const mock = createMockBackend(store());
    const t = await ask(mock, "/tongthang");
    assert.ok(t.includes("TỔNG THÁNG 12/2026 — HNI23 (tới ngày 7)"), t);
    assert.ok(t.includes("3 ngày có số liệu • 🔒 2 ngày đã khóa sổ"), t);
    assert.ok(t.includes("Phải nộp: 2.500.000đ (BM 2.300.000đ • DV 200.000đ)"), t);
    assert.ok(t.includes("Tiền mặt NV đếm: 200.000đ"));
    assert.ok(t.includes("Tổng lệch đã xác nhận: -40.000đ • ⏳ 1 ca chưa xác nhận"), t);
    assert.ok(t.includes("• An: 2 ca • -30.000đ") && t.includes("• Bình: 3 ca • -10.000đ"), t);
    const nov = await ask(mock, "/tongthang 11");
    assert.ok(nov.includes("TỔNG THÁNG 11/2026 — HNI23\n"), nov);
  });
});

describe("Worker Gateway — cảnh báo dung lượng R2 qua Telegram (V12.4)", () => {
  const vnMs = (hhmm, date = "2026-12-08") => Date.parse(`${date}T${hhmm}:00+07:00`);
  const GB = 1024 ** 3;

  it("quotaLevelReached: 80% và 100% của 10 GB", () => {
    assert.equal(gw.quotaLevelReached(7.9 * GB, 10).level, 0);
    assert.equal(gw.quotaLevelReached(8 * GB, 10).level, 80);
    assert.equal(gw.quotaLevelReached(10 * GB, 10).level, 100);
    assert.equal(gw.quotaLevelReached(1 * GB, 1).level, 100);
  });

  it("sumBucketBytes cộng qua nhiều trang (cursor)", async () => {
    const pages = [{ objects: [{ size: 5 }, { size: 7 }], truncated: true, cursor: "c1" }, { objects: [{ size: 3 }], truncated: false }];
    const seen = [];
    const r = await gw.sumBucketBytes({ async list(o) { seen.push(o.cursor || ""); return pages[seen.length - 1]; } });
    assert.deepEqual(r, { bytes: 15, count: 3 });
    assert.deepEqual(seen, ["", "c1"]);
  });

  function bigBucket(sizeBytes) {
    const objs = new Map([["hni23-backup/hni23/2026-12-01.json.gz", sizeBytes]]);
    return {
      objs,
      async head(k) { return objs.has(k) ? {} : null; },
      async put(k, v) { objs.set(k, v.length); },
      async list(o) { const p = (o && o.prefix) || ""; return { objects: [...objs].filter(([k]) => k.startsWith(p)).map(([key, size]) => ({ key, size })), truncated: false }; },
      async delete() {}
    };
  }
  function store(notifyEnabled) {
    return { stores: { hni23: {
      securityPublic: { payload: JSON.stringify({ gatewayCfg: { notifyEnabled, storeName: "HNI23" } }) },
      notifySecrets: { tgBotToken: "b", tgChatId: "-1" },
      months: {}
    } } };
  }

  it("Đạt 80% gửi cảnh báo 1 lần/tháng; đạt 100% gửi tiếp mức đầy; dưới ngưỡng không gửi", async () => {
    const mock = createMockBackend(store(true));
    const bucket = bigBucket(8.2 * GB);
    const env = makeEnv({ CRON_EOD_STORE_IDS: "hni23", BACKUP_BUCKET: bucket });
    const r1 = await gw.runScheduledBackup({}, env, { fetch: mock.mockFetch, now: () => vnMs("03:00") });
    assert.equal(r1.quota.level, 80);
    assert.deepEqual(r1.quota.sent, ["hni23"]);
    assert.equal(mock.tgCalls.length, 1);
    const t = mock.tgCalls[0].body.text;
    assert.ok(t.includes("SẮP ĐẦY") && t.includes("/ 10 GB (82%)") && t.includes("BACKUP_KEEP_DAYS"), t);
    assert.ok(mock.db.stores.hni23.notifySent.r2_quota_2026_12_p80.ok);

    const r2 = await gw.runScheduledBackup({}, env, { fetch: mock.mockFetch, now: () => vnMs("03:15", "2026-12-09") });
    assert.deepEqual(r2.quota.sent, []);
    assert.equal(mock.tgCalls.length, 1);

    bucket.objs.set("x", 2 * GB);
    const r3 = await gw.runScheduledBackup({}, env, { fetch: mock.mockFetch, now: () => vnMs("03:15", "2026-12-10") });
    assert.equal(r3.quota.level, 100);
    assert.equal(mock.tgCalls.length, 2);
    assert.ok(mock.tgCalls[1].body.text.includes("ĐÃ ĐẦY"));

    const small = createMockBackend(store(true));
    const rs = await gw.runScheduledBackup({}, makeEnv({ CRON_EOD_STORE_IDS: "hni23", BACKUP_BUCKET: bigBucket(1000) }), { fetch: small.mockFetch, now: () => vnMs("03:00") });
    assert.equal(rs.quota.level, 0);
    assert.equal(small.tgCalls.length, 0);
  });

  it("Cửa hàng tắt thông báo thì không gửi; BACKUP_QUOTA_GB đổi được ngưỡng", async () => {
    const off = createMockBackend(store(false));
    const r = await gw.runScheduledBackup({}, makeEnv({ CRON_EOD_STORE_IDS: "hni23", BACKUP_BUCKET: bigBucket(9 * GB) }), { fetch: off.mockFetch, now: () => vnMs("03:00") });
    assert.equal(r.quota.level, 80);
    assert.equal(off.tgCalls.length, 0);
    const on = createMockBackend(store(true));
    const r2 = await gw.runScheduledBackup({}, makeEnv({ CRON_EOD_STORE_IDS: "hni23", BACKUP_BUCKET: bigBucket(9 * GB), BACKUP_QUOTA_GB: "20" }), { fetch: on.mockFetch, now: () => vnMs("03:00") });
    assert.equal(r2.quota.level, 0);
  });
});

describe("Worker Gateway — bảng nút tra cứu Telegram (V12.5)", () => {
  const vnMs = (hhmm, date = "2026-12-07") => Date.parse(`${date}T${hhmm}:00+07:00`);
  function store() {
    return {
      stores: {
        hni23: {
          securityPublic: { payload: JSON.stringify({ gatewayCfg: { notifyEnabled: true, tgChatId: "-100555", storeName: "HNI23" } }) },
          notifySecrets: { tgBotToken: "bot_tg", tgChatId: "-100555" },
          notifyBotHook: { secret: "sec_m" },
          months: {
            "2026-12": {
              meta: { payload: JSON.stringify({ staff: [{ name: "An" }, { name: "Bình" }, { name: "Chi" }] }) },
              days: {
                "5": { payload: JSON.stringify({ vals: { erp: [1000000, 0] }, staffConfirms: [{ ts: 1, time: "21:00", nop: 1000000, diff: 0 }] }) },
                "7": { payload: JSON.stringify({ vals: { erp: [300000, 200000] }, staffDenoms: [null, [0, 1, 0, 0, 0, 0, 0, 0, 0]], staffConfirms: [{ ts: 1, diff: 0 }] }) }
              }
            },
            "2026-11": { meta: { payload: JSON.stringify({ staff: [{ name: "An" }] }) }, days: { "30": { payload: JSON.stringify({ vals: { erp: [700000] } }) } } }
          }
        }
      }
    };
  }
  async function send(mock, update, nowMs) {
    const req = postJson("/api/telegram/webhook/hni23", update, null, { "X-Telegram-Bot-Api-Secret-Token": "sec_m" });
    const res = await gw.handleGatewayRequest(req, makeEnv(), null, { fetch: mock.mockFetch, now: () => nowMs || vnMs("20:00") });
    assert.equal(res.status, 200);
  }
  const press = (data, chatId = -100555) => ({ callback_query: { id: "cb1", data, message: { message_id: 77, chat: { id: chatId } } } });
  const last = (mock, method) => mock.tgCalls.filter(c => c.url.endsWith("/" + method)).pop();
  const allData = markup => markup.inline_keyboard.flat().map(b => b.callback_data);

  it("/menu và /start gửi bảng nút; callback_data ≤ 64 byte", async () => {
    const mock = createMockBackend(store());
    await send(mock, { message: { message_id: 1, text: "/menu@HniBot", chat: { id: -100555 } } });
    const sends = mock.tgCalls.filter(c => c.url.endsWith("/sendMessage"));
    const m = sends[sends.length - 2].body;
    const kb = sends[sends.length - 1].body;
    assert.equal(kb.reply_markup.is_persistent, true);
    assert.deepEqual(kb.reply_markup.keyboard.map(r => r.length), [2, 2, 2, 2]);
    assert.ok(m.text.includes("TRA CỨU NHANH"));
    assert.deepEqual(allData(m.reply_markup), ["td", "pd", "pn", "cc", "lt", "tt", "ph", "h"]);
    await send(mock, { message: { message_id: 2, text: "/start", chat: { id: -100555 } } });
    assert.equal(mock.tgCalls.filter(c => c.url.endsWith("/sendMessage")).length, 4);
    const picker = gw.buildTgDayPicker("nd:8", "202612", { year: 2026, month: 12, day: 31 });
    for (const d of allData(picker)) assert.ok(Buffer.byteLength(d) <= 64, d);
    assert.equal(picker.inline_keyboard[0][0].text, "31");
    assert.equal(picker.inline_keyboard.flat().length, 32);
  });

  it("📊 Hôm nay & 📅 Chọn ngày → ngày 5: gửi báo cáo kèm nút Menu, luôn answerCallbackQuery", async () => {
    const mock = createMockBackend(store());
    await send(mock, press("td"));
    assert.ok(last(mock, "answerCallbackQuery"));
    const t = last(mock, "sendMessage").body;
    assert.ok(t.text.includes("TRA CỨU NGÀY") && t.text.includes("07/12/2026"));
    assert.deepEqual(allData(t.reply_markup), ["m"]);

    await send(mock, press("pd"));
    const e = last(mock, "editMessageText").body;
    assert.equal(e.message_id, 77);
    assert.deepEqual(allData(e.reply_markup).slice(0, 3), ["d:202612:7", "d:202612:6", "d:202612:5"]);

    await send(mock, press("d:202612:5"));
    assert.ok(last(mock, "sendMessage").body.text.includes("05/12/2026"));
  });

  it("👤 Tiền nộp NV → chọn Bình → chọn ngày 7 ra đúng số; nút 'Ngày khác' quay lại lịch", async () => {
    const mock = createMockBackend(store());
    await send(mock, press("pn"));
    const e1 = last(mock, "editMessageText").body;
    assert.deepEqual(e1.reply_markup.inline_keyboard[0].map(b => b.text), ["👤 An", "👤 Bình"]);
    assert.deepEqual(allData(e1.reply_markup), ["n:202612:0", "n:202612:1", "n:202612:2", "m"]);

    await send(mock, press("n:202612:1"));
    const e2 = last(mock, "editMessageText").body;
    assert.ok(e2.text.includes("Bình"));
    assert.equal(e2.reply_markup.inline_keyboard[0][0].callback_data, "nd:1:202612:7");

    await send(mock, press("nd:1:202612:7"));
    const r = last(mock, "sendMessage").body;
    assert.ok(r.text.includes("👤 Bình") && r.text.includes("Phải nộp: 200.000đ") && r.text.includes("Chưa xác nhận"), r.text);
    assert.deepEqual(allData(r.reply_markup), ["n:202612:1", "m"]);

    await send(mock, press("nd:0:202611:30"));
    assert.ok(last(mock, "sendMessage").body.text.includes("30/11/2026"));
  });

  it("⏳ Chưa chốt, ⚖️ Lệch, 📈 Tổng, ❓, 🏠 Menu; nút hỏng chỉ báo toast", async () => {
    const mock = createMockBackend(store());
    await send(mock, press("cc"));
    assert.ok(last(mock, "sendMessage").body.text.includes("Bình"));
    await send(mock, press("lt"));
    assert.ok(last(mock, "sendMessage").body.text.includes("LỆCH TIỀN THÁNG 12/2026"));
    await send(mock, press("tt"));
    assert.ok(last(mock, "sendMessage").body.text.includes("TỔNG THÁNG 12/2026"));
    await send(mock, press("h"));
    assert.ok(last(mock, "sendMessage").body.text.includes("/menu"));
    await send(mock, press("m"));
    assert.ok(last(mock, "editMessageText").body.text.includes("TRA CỨU NHANH"));
    const before = mock.tgCalls.filter(c => c.url.endsWith("/sendMessage")).length;
    await send(mock, press("nd:9:202612:40"));
    assert.equal(last(mock, "answerCallbackQuery").body.text, "Nút không hợp lệ");
    await send(mock, press("zz"));
    assert.ok(last(mock, "answerCallbackQuery").body.text.includes("/menu"));
    assert.equal(mock.tgCalls.filter(c => c.url.endsWith("/sendMessage")).length, before);
  });

  it("Bấm nút từ chat lạ: chỉ tắt vòng quay, không lộ số liệu", async () => {
    const mock = createMockBackend(store());
    await send(mock, press("td", 999));
    assert.ok(last(mock, "answerCallbackQuery"));
    assert.equal(last(mock, "sendMessage"), undefined);
    assert.equal(last(mock, "editMessageText"), undefined);
  });

  it("V13.0 📄 HĐ 098: chọn tháng → chỉ hiện ngày đã lập → xem từng dòng; tháng trước; /hd098 gõ lệnh", async () => {
    const db = store();
    const m12 = db.stores.hni23.months["2026-12"].days;
    const hd = {
      rows: [
        { code: "DV01", name: "Phí phục vụ", qty: 1, amt: 55000 },
        { code: "NT01", name: "Nạp tiền", qty: 1, amt: 1100000 },
        { code: "SIM01", name: "Sim trắng 4G", qty: 3, amt: 150000 }
      ],
      period: "05/12/2026", fileName: "bccs2_05.xlsx", total: 1305000, uploadedAt: vnMs("21:15", "2026-12-05")
    };
    m12["5"] = { payload: JSON.stringify({ ...JSON.parse(m12["5"].payload), hd098: hd }) };
    m12["6"] = { payload: JSON.stringify({ vals: {}, hd098: { ...hd, rows: [{ name: "Phí phục vụ", qty: 1, amt: 22000 }], total: 30000 } }) };
    const mock = createMockBackend(db);

    await send(mock, press("ph"));
    const e = last(mock, "editMessageText").body;
    assert.ok(e.text.includes("Hóa đơn 098 tháng 12/2026"), e.text);
    assert.deepEqual(allData(e.reply_markup), ["hd:202612:6", "hd:202612:5", "ph:202611", "m"]);
    for (const d of allData(e.reply_markup)) assert.ok(Buffer.byteLength(d) <= 64, d);

    await send(mock, press("hd:202612:5"));
    const r = last(mock, "sendMessage").body;
    assert.ok(r.text.includes("HÓA ĐƠN 098") && r.text.includes("05/12/2026"), r.text);
    assert.ok(r.text.includes("3 dòng") && r.text.includes("1.305.000đ"), r.text);
    assert.ok(r.text.includes("3. Sim trắng 4G — SL 3 — 150.000đ"), r.text);
    assert.ok(r.text.includes("21:15 05/12/2026"), r.text);
    assert.ok(!r.text.includes("⚠️"), "Tổng khớp báo cáo thì không cảnh báo");
    assert.deepEqual(allData(r.reply_markup), ["ph:202612", "m"]);

    await send(mock, press("hd:202612:6"));
    assert.ok(last(mock, "sendMessage").body.text.includes("lệch -8.000đ"), "Tổng lệch báo cáo BCCS2 thì cảnh báo");

    await send(mock, press("hd:202612:7"));
    assert.ok(last(mock, "sendMessage").body.text.includes("chưa lập Hóa đơn 098"));

    await send(mock, press("ph:202611"));
    const e2 = last(mock, "editMessageText").body;
    assert.ok(e2.text.includes("chưa có ngày nào"), e2.text);
    assert.deepEqual(allData(e2.reply_markup), ["ph:202610", "m"]);

    await send(mock, press("ph:202701"));
    assert.equal(last(mock, "answerCallbackQuery").body.text, "Tháng không hợp lệ");
    await send(mock, press("hd:202612:32"));
    assert.equal(last(mock, "answerCallbackQuery").body.text, "Nút không hợp lệ");

    await send(mock, { message: { message_id: 3, text: "/hd098 5", chat: { id: -100555 } } });
    assert.ok(last(mock, "sendMessage").body.text.includes("Sim trắng 4G"));
    await send(mock, { message: { message_id: 4, text: "/hd098@HniBot 6/12", chat: { id: -100555 } } });
    assert.ok(last(mock, "sendMessage").body.text.includes("22.000đ"));
  });

  it("V13.0 HĐ 098 dài vẫn ≤ 4096 ký tự và báo số dòng còn lại; chat lạ không xem được", async () => {
    const rows = Array.from({ length: 300 }, (_, i) => ({ name: `Mặt hàng dịch vụ số ${i + 1} có tên khá dài để thử giới hạn`, qty: i + 1, amt: 10000 * (i + 1) }));
    const text = gw.buildHd098Text({ storeName: "HNI23", dateStr: "05/12/2026", dayObj: { hd098: { rows, total: null } } });
    assert.ok(text.length <= 4096, String(text.length));
    assert.match(text, /… còn \d+ dòng nữa\./);
    assert.ok(text.includes("300 dòng"));

    const db = store();
    db.stores.hni23.months["2026-12"].days["5"] = { payload: JSON.stringify({ hd098: { rows: [{ name: "Phí phục vụ", qty: 1, amt: 55000 }] } }) };
    const mock = createMockBackend(db);
    await send(mock, press("hd:202612:5", 999));
    assert.equal(last(mock, "sendMessage"), undefined);
    await send(mock, { message: { message_id: 5, text: "/hd098 5", chat: { id: 999 } } });
    assert.equal(last(mock, "sendMessage"), undefined);
  });

  it("V13.1 bảng nút dưới khung chat: bấm nút ra đúng tra cứu, chỉ ở nhóm đã cài, chữ khác bị bỏ qua", async () => {
    const mock = createMockBackend(store());
    const sendCount = () => mock.tgCalls.filter(c => c.url.endsWith("/sendMessage")).length;
    const say = (text, chatId = -100555, extra) => ({ message: { message_id: 50, text, chat: { id: chatId }, ...(extra || {}) } });

    await send(mock, say("📊 Hôm nay"));
    let r = last(mock, "sendMessage").body;
    assert.ok(r.text.includes("TRA CỨU NGÀY") && r.text.includes("07/12/2026"), r.text);
    assert.equal(r.reply_to_message_id, 50);

    await send(mock, say("📅 Chọn ngày"));
    r = last(mock, "sendMessage").body;
    assert.deepEqual(r.reply_markup.inline_keyboard[0].slice(0, 2).map(b => b.callback_data), ["d:202612:7", "d:202612:6"]);

    await send(mock, say("👤 Tiền nộp NV"));
    assert.ok(last(mock, "sendMessage").body.text.includes("Chọn nhân viên"));
    await send(mock, say("⚖️ Lệch tháng"));
    assert.ok(last(mock, "sendMessage").body.text.includes("LỆCH TIỀN THÁNG 12/2026"));
    await send(mock, say("⚖ Lệch tháng"));
    assert.ok(last(mock, "sendMessage").body.text.includes("LỆCH TIỀN THÁNG 12/2026"), "Không có ký tự biến thể emoji vẫn nhận");
    await send(mock, say("📄 HĐ 098"));
    assert.ok(last(mock, "sendMessage").body.text.includes("Hóa đơn 098"));
    await send(mock, say("❓ Hướng dẫn"));
    assert.ok(last(mock, "sendMessage").body.text.includes("/menu"));

    const before = sendCount();
    await send(mock, say("📊 Hôm nay", 999));
    await send(mock, say("chào cả nhà"));
    await send(mock, { edited_message: { message_id: 51, text: "📊 Hôm nay", chat: { id: -100555 } } });
    assert.equal(sendCount(), before, "Chat lạ, chữ thường và tin sửa không gửi gì");
  });

  it("V13.1 Bật webhook gửi bảng nút vào nhóm và cảnh báo khi bot chưa là Quản trị viên", async () => {
    const base = { stores: { hni23: { ...store().stores.hni23, roles: { uid_mgr: "manager" } } } };
    const mock = createMockBackend(base);
    mock.tgResponder = (method) => {
      if (method === "getMe") return { ok: true, result: { id: 4242, can_read_all_group_messages: false } };
      if (method === "getChatMember") return { ok: true, result: { status: "member" } };
      return null;
    };
    const r = await gw.handleGatewayRequest(postJson("/api/admin/telegram-webhook", { storeId: "hni23" }, TOK_MGR), makeEnv(), null, { fetch: mock.mockFetch, now: () => vnMs("10:00") });
    const j = await r.json();
    assert.equal(r.status, 200);
    const kb = last(mock, "sendMessage").body;
    assert.equal(kb.chat_id, "-100555");
    assert.equal(kb.reply_markup.is_persistent, true);
    assert.equal(last(mock, "getChatMember").body.user_id, 4242);
    assert.ok(j.warning.includes("Quản trị viên"), j.warning);
    assert.deepEqual(j.keyboard, [{ chatId: "-100555", sent: true, canReadButtons: false }]);

    const mock2 = createMockBackend(base);
    mock2.tgResponder = (method) => {
      if (method === "getMe") return { ok: true, result: { id: 4242, can_read_all_group_messages: false } };
      if (method === "getChatMember") return { ok: true, result: { status: "administrator" } };
      return null;
    };
    const j2 = await (await gw.handleGatewayRequest(postJson("/api/admin/telegram-webhook", { storeId: "hni23" }, TOK_MGR), makeEnv(), null, { fetch: mock2.mockFetch, now: () => vnMs("10:00") })).json();
    assert.equal(j2.warning, "");
    assert.equal(j2.keyboard[0].canReadButtons, true);
  });

  it("V13.2 chat riêng với bot: chỉ Telegram ID đã cài được tra cứu; /id trả ID của chính mình", async () => {
    const db = store();
    db.stores.hni23.notifySecrets.tgLookupIds = "111222333, abc, -5";
    const mock = createMockBackend(db);
    const dm = (text, id) => ({ message: { message_id: 9, text, chat: { id, type: "private" }, from: { id } } });

    await send(mock, dm("/ngay 5", 111222333));
    assert.ok(last(mock, "sendMessage").body.text.includes("05/12/2026"));
    await send(mock, dm("📊 Hôm nay", 111222333));
    assert.ok(last(mock, "sendMessage").body.text.includes("TRA CỨU NGÀY"));
    await send(mock, press("td", 111222333));
    assert.equal(last(mock, "sendMessage").body.chat_id, "111222333");

    const before = mock.tgCalls.filter(c => c.url.endsWith("/sendMessage")).length;
    await send(mock, dm("/ngay 5", 999888777));
    await send(mock, dm("📊 Hôm nay", 999888777));
    await send(mock, { message: { message_id: 9, text: "/ngay 5", chat: { id: 111222333, type: "group" } } });
    // V13.3: người lạ nhắn riêng nhận lời nhắc "chưa được cài" (không có số liệu); nhóm lạ vẫn im lặng.
    const strangerMsgs = mock.tgCalls.filter(c => c.url.endsWith("/sendMessage")).slice(before);
    assert.equal(strangerMsgs.length, 2, "Người lạ / nhóm lạ trùng số không xem được");
    assert.ok(strangerMsgs.every(c => c.body.chat_id === "999888777" && c.body.text.includes("chưa được cài") && !/\d{1,3}(\.\d{3})+đ/.test(c.body.text)), JSON.stringify(strangerMsgs.map(c => c.body.text)));

    await send(mock, dm("/id", 999888777));
    const idMsg = last(mock, "sendMessage").body.text;
    assert.ok(idMsg.includes("999888777") && idMsg.includes("Quản lý"), idMsg);
    assert.ok(!/\d{1,3}(\.\d{3})+đ/.test(idMsg), "Không lộ số tiền");
    await send(mock, dm("/id", 111222333));
    assert.ok(last(mock, "sendMessage").body.text.includes("Đã được phép"));

    assert.deepEqual(gw.parseTgLookupIds("111222333, abc,-5 0123 4445556667"), ["111222333", "4445556667"]);
  });

  it("V13.2 Bật webhook đặt nút ☰ Menu và gửi bảng nút cho chat riêng của Quản lý", async () => {
    const base = { stores: { hni23: { ...store().stores.hni23, roles: { uid_mgr: "manager" } } } };
    base.stores.hni23.notifySecrets = { ...base.stores.hni23.notifySecrets, tgLookupIds: "111222333" };
    const mock = createMockBackend(base);
    const r = await gw.handleGatewayRequest(postJson("/api/admin/telegram-webhook", { storeId: "hni23" }, TOK_MGR), makeEnv(), null, { fetch: mock.mockFetch, now: () => vnMs("10:00") });
    const j = await r.json();
    assert.equal(r.status, 200);
    const mb = last(mock, "setChatMenuButton").body;
    assert.equal(mb.chat_id, "111222333");
    assert.deepEqual(mb.menu_button, { type: "commands" });
    assert.deepEqual(j.privateChats, [{ chatId: "111222333", sent: true }]);
    assert.equal(last(mock, "sendMessage").body.chat_id, "111222333");
  });

  it("V13.2 không dùng nhóm: Chat ID là ID riêng thì nhận tin Cron, tra cứu được và có nút ☰ Menu", async () => {
    const db = store();
    db.stores.hni23.notifySecrets = { tgBotToken: "bot_tg", tgChatId: "555666777" };
    db.stores.hni23.securityPublic = { payload: JSON.stringify({ gatewayCfg: { notifyEnabled: true, autoCronEod: true, tgChatId: "555666777", storeName: "HNI23" } }) };
    db.stores.hni23.roles = { uid_mgr: "manager" };
    const mock = createMockBackend(db);
    const r = await gw.handleGatewayRequest(postJson("/api/admin/telegram-webhook", { storeId: "hni23" }, TOK_MGR), makeEnv(), null, { fetch: mock.mockFetch, now: () => vnMs("10:00") });
    const j = await r.json();
    assert.equal(j.warning, "", "Chat riêng không cần quyền Quản trị viên");
    assert.equal(last(mock, "setChatMenuButton").body.chat_id, "555666777");
    assert.equal(mock.tgCalls.filter(c => c.url.endsWith("/sendMessage")).length, 1, "Bảng nút chỉ gửi 1 lần");
    mock.db.stores.hni23.notifyBotHook = { secret: "sec_m" };

    await send(mock, { message: { message_id: 3, text: "📊 Hôm nay", chat: { id: 555666777, type: "private" }, from: { id: 555666777 } } });
    assert.ok(last(mock, "sendMessage").body.text.includes("TRA CỨU NGÀY"));

    const cron = await gw.runScheduledEod({}, makeEnv({ CRON_EOD_STORE_IDS: "hni23" }), { fetch: mock.mockFetch, now: () => vnMs("22:30") });
    assert.equal(cron.processed[0].ok, true);
    assert.equal(last(mock, "sendMessage").body.chat_id, "555666777");
  });

  it("Bật webhook đăng ký thêm callback_query và lệnh /menu", async () => {
    const mock = createMockBackend({ stores: { hni23: { ...store().stores.hni23, roles: { uid_mgr: "manager" } } } });
    const r = await gw.handleGatewayRequest(postJson("/api/admin/telegram-webhook", { storeId: "hni23" }, TOK_MGR), makeEnv(), null, { fetch: mock.mockFetch, now: () => vnMs("10:00") });
    assert.equal(r.status, 200);
    assert.ok(last(mock, "setWebhook").body.allowed_updates.includes("callback_query"));
    const cmds = last(mock, "setMyCommands").body.commands;
    assert.equal(cmds[0].command, "start");
    // V13.4: ☰ Menu ngắn gọn có biểu tượng, giống bảng nút.
    assert.deepEqual(cmds.map(c => c.description), ["🏠 Menu chính", "📊 Hôm nay", "📅 Chọn ngày", "👤 Tiền nộp NV", "⏳ Chưa chốt", "⚖️ Lệch tháng", "📈 Tổng tháng", "📄 HĐ 098", "❓ Hướng dẫn"]);
    assert.ok(cmds.every(c => /^[a-z0-9_]{1,32}$/.test(c.command) && c.description.length <= 256));
  });

  it("V13.4 bấm lệnh trong ☰ Menu (không kèm tham số) chạy như nút: /homnay, /chonngay, /nv, /hd098", async () => {
    const msg = t => ({ message: { message_id: 1, text: t, chat: { id: -100555 } } });
    const mock = createMockBackend(store());
    await send(mock, msg("/homnay"));
    assert.ok(last(mock, "sendMessage").body.text.includes("TRA CỨU NGÀY"), last(mock, "sendMessage").body.text);
    await send(mock, msg("/chonngay"));
    assert.ok(last(mock, "sendMessage").body.reply_markup.inline_keyboard.length > 0);
    await send(mock, msg("/nv"));
    assert.ok(JSON.stringify(last(mock, "sendMessage").body.reply_markup).includes("An"));
    await send(mock, msg("/hd098@hni23_bot"));
    assert.ok(last(mock, "sendMessage").body.reply_markup, "HĐ 098 hiện nút chọn ngày");
    await send(mock, msg("/nv An 5"));
    assert.ok(last(mock, "sendMessage").body.text.includes("An"), "Lệnh kèm tham số vẫn như cũ");
  });
  it("V14.0 'Chỉ tra cứu trong chat riêng': nhóm không trả số liệu (gỡ bảng nút), chat riêng đã cài vẫn tra được", async () => {
    const db = store();
    db.stores.hni23.notifySecrets.tgLookupIds = "111222333";
    db.stores.hni23.notifySecrets.tgLookupPrivateOnly = true;
    const mock = createMockBackend(db);
    await send(mock, { message: { message_id: 5, text: "/ngay 5", chat: { id: -100555, type: "group" } } });
    let m = last(mock, "sendMessage").body;
    assert.equal(m.chat_id, "-100555");
    assert.ok(m.text.includes("chat riêng") && !/\d{1,3}(\.\d{3})+đ/.test(m.text), m.text);
    assert.deepEqual(m.reply_markup, { remove_keyboard: true });
    const before = mock.tgCalls.length;
    await send(mock, press("td"));
    assert.ok(!mock.tgCalls.slice(before).some(c => c.url.endsWith("/sendMessage") || c.url.endsWith("/editMessageText")), "Bấm nút cũ trong nhóm không ra số liệu");
    await send(mock, { message: { message_id: 6, text: "/ngay 5", chat: { id: 111222333, type: "private" }, from: { id: 111222333 } } });
    assert.ok(last(mock, "sendMessage").body.text.includes("TRA CỨU NGÀY"));

    // Bật webhook: nhóm bị gỡ bảng nút thay vì gửi; chat riêng vẫn nhận bảng nút
    db.stores.hni23.roles = { uid_mgr: "manager" };
    const mock2 = createMockBackend(db);
    const j = await (await gw.handleGatewayRequest(postJson("/api/admin/telegram-webhook", { storeId: "hni23" }, TOK_MGR), makeEnv(), null, { fetch: mock2.mockFetch, now: () => vnMs("10:00") })).json();
    assert.deepEqual(j.keyboard, [{ chatId: "-100555", sent: false, removed: true, canReadButtons: true }]);
    const grp = mock2.tgCalls.filter(c => c.url.endsWith("/sendMessage") && c.body.chat_id === "-100555");
    assert.equal(grp.length, 1);
    assert.deepEqual(grp[0].body.reply_markup, { remove_keyboard: true });
  });

  it("V14.0 tin dài hơn 4096 ký tự được chia thành nhiều tin, không mất phần cuối", async () => {
    const long = Array.from({ length: 300 }, (_, i) => `Dòng ${i + 1}: ` + "x".repeat(30)).join("\n");
    const parts = gw.splitTelegramText(long);
    assert.ok(parts.length >= 3, String(parts.length));
    assert.ok(parts.every(p => p.length <= 4096));
    assert.ok(parts[0].startsWith(`(1/${parts.length}) `));
    assert.ok(parts[parts.length - 1].includes("Dòng 300:"), "Giữ được dòng cuối");
    assert.deepEqual(gw.splitTelegramText("ngắn"), ["ngắn"]);
    const one = gw.splitTelegramText("y".repeat(9000));
    assert.ok(one.length === 3 && one.every(p => p.length <= 4096));

  });

  it("V14.0 tối qua gửi 22:30 lỗi tới nửa đêm -> 07:00 sáng gửi bù 1 lần; ngày không lỗi thì không gửi bù", async () => {
    const db = store();
    db.stores.hni23.securityPublic = { payload: JSON.stringify({ gatewayCfg: { notifySchedVer: 2, notifyEnabled: true, autoCronEod: true, remindPending: false, tgChatId: "-100555", storeName: "HNI23" } }) };
    const mock = createMockBackend(db);
    const env = makeEnv({ CRON_EOD_STORE_IDS: "hni23" });
    const tgDown = async (url, opts) => (String(url).includes("api.telegram.org") ? new Response("{}", { status: 500 }) : mock.mockFetch(url, opts));

    const rFail = await gw.runScheduledEod({}, env, { fetch: tgDown, now: () => vnMs("23:45") });
    assert.equal(rFail.processed[0].ok, false);
    assert.ok(mock.db.stores.hni23.notifyFailed.cron_eod_2026_12_d7.failedAt);

    const r0630 = await gw.runScheduledEod({}, env, { fetch: mock.mockFetch, now: () => vnMs("06:30", "2026-12-08") });
    assert.equal(r0630.processed[0].skipped, "BEFORE_CUTOFF", "Chưa tới 07:00 thì chưa gửi bù");
    const sentBefore = mock.tgCalls.filter(c => c.url.endsWith("/sendMessage")).length;

    const r0700 = await gw.runScheduledEod({}, env, { fetch: mock.mockFetch, now: () => vnMs("07:00", "2026-12-08") });
    assert.equal(r0700.processed[0].catchUp, true);
    assert.equal(r0700.processed[0].ok, true);
    const msg = last(mock, "sendMessage").body.text;
    assert.ok(msg.includes("GỬI BÙ") && msg.includes("07/12/2026"), msg);
    assert.ok(mock.db.stores.hni23.notifySent.cron_eod_2026_12_d7.catchUp);
    assert.equal((mock.db.stores.hni23.notifyFailed || {}).cron_eod_2026_12_d7, undefined, "Gửi bù xong thì xóa dấu lỗi");

    await gw.runScheduledEod({}, env, { fetch: mock.mockFetch, now: () => vnMs("07:15", "2026-12-08") });
    // V14.2: ngày 08 có dấu "chờ gửi" từ sáng; 22:30 gửi được thì xóa dấu -> sáng 09 không gửi bù.
    assert.ok(mock.db.stores.hni23.notifyFailed.cron_eod_2026_12_d8.pending);
    const r2230 = await gw.runScheduledEod({}, env, { fetch: mock.mockFetch, now: () => vnMs("22:30", "2026-12-08") });
    assert.equal(r2230.processed[0].ok, true);
    assert.equal((mock.db.stores.hni23.notifyFailed || {}).cron_eod_2026_12_d8, undefined);
    await gw.runScheduledEod({}, env, { fetch: mock.mockFetch, now: () => vnMs("08:00", "2026-12-09") });
    assert.equal(mock.tgCalls.filter(c => c.url.endsWith("/sendMessage")).length, sentBefore + 2, "Chỉ gửi bù 1 lần, ngày 08 gửi được thì không gửi bù");
  });

  // ===== V14.2: báo cáo cuối ngày chắc chắn hơn =====
  const eodDb = (chatIds) => {
    const db = store();
    db.stores.hni23.securityPublic = { payload: JSON.stringify({ gatewayCfg: { notifySchedVer: 2, notifyEnabled: true, autoCronEod: true, remindPending: false, tgChatId: chatIds, storeName: "HNI23" } }) };
    db.stores.hni23.notifySecrets.tgChatId = chatIds;
    return db;
  };
  const tgSends = (mock) => mock.tgCalls.filter(c => c.url.endsWith("/sendMessage"));

  it("V14.2 đọc Firebase lỗi lúc 22:30 -> KHÔNG gửi báo cáo rỗng, ghi dấu và lần sau gửi đúng số", async () => {
    const mock = createMockBackend(eodDb("-100555"));
    const env = makeEnv({ CRON_EOD_STORE_IDS: "hni23" });
    const dayDown = async (url, opts) => (String(url).includes("/months/2026-12/days/7") ? new Response(JSON.stringify({ error: "Service Unavailable" }), { status: 503 }) : mock.mockFetch(url, opts));
    const r1 = await gw.runScheduledEod({}, env, { fetch: dayDown, now: () => vnMs("22:30") });
    assert.equal(r1.processed[0].ok, false);
    assert.ok(r1.processed[0].readError);
    assert.equal(tgSends(mock).length, 0, "Không gửi báo cáo khi đọc dữ liệu lỗi");
    assert.ok(String(mock.db.stores.hni23.notifyFailed.cron_eod_2026_12_d7.error).startsWith("READ_FAILED"));
    assert.equal((mock.db.stores.hni23.notifySent || {}).cron_eod_2026_12_d7, undefined);
    const r2 = await gw.runScheduledEod({}, env, { fetch: mock.mockFetch, now: () => vnMs("22:45") });
    assert.equal(r2.processed[0].ok, true);
    assert.equal(tgSends(mock).length, 1);
    assert.ok(mock.db.stores.hni23.notifySent.cron_eod_2026_12_d7.ok);
  });

  it("V14.2 2 nhóm nhận: nhóm A nhận được, nhóm B lỗi -> lần sau chỉ gửi lại cho B, không gửi trùng A", async () => {
    const mock = createMockBackend(eodDb("-100555,-100777"));
    const env = makeEnv({ CRON_EOD_STORE_IDS: "hni23" });
    const bDown = async (url, opts) => {
      if (String(url).includes("api.telegram.org") && JSON.parse(opts.body).chat_id === "-100777") return new Response(JSON.stringify({ ok: false, description: "Forbidden" }), { status: 403 });
      return mock.mockFetch(url, opts);
    };
    const r1 = await gw.runScheduledEod({}, env, { fetch: bDown, now: () => vnMs("22:30") });
    assert.equal(r1.processed[0].ok, true);
    assert.equal(r1.processed[0].allOk, false);
    assert.equal((mock.db.stores.hni23.notifySent || {}).cron_eod_2026_12_d7, undefined, "Chưa coi là gửi xong khi còn nhóm lỗi");
    assert.deepEqual(tgSends(mock).map(c => c.body.chat_id), ["-100555"]);
    await gw.runScheduledEod({}, env, { fetch: mock.mockFetch, now: () => vnMs("22:45") });
    assert.deepEqual(tgSends(mock).map(c => c.body.chat_id), ["-100555", "-100777"], "Lần sau chỉ gửi cho nhóm B");
    assert.ok(mock.db.stores.hni23.notifySent.cron_eod_2026_12_d7.ok);
    await gw.runScheduledEod({}, env, { fetch: mock.mockFetch, now: () => vnMs("23:00") });
    assert.equal(tgSends(mock).length, 2);
  });

  it("V14.2 tin dài: phần 2 lỗi -> lần sau gửi tiếp từ phần 2, không gửi lại phần 1", async () => {
    const db = eodDb("-100555");
    const meta = JSON.parse(db.stores.hni23.months["2026-12"].meta.payload);
    meta.staff = Array.from({ length: 9 }, (_, i) => ({ name: `Nhân viên ${i + 1} ` + "tên rất dài ".repeat(20) }));
    db.stores.hni23.months["2026-12"].meta.payload = JSON.stringify(meta);
    const dayRaw = JSON.parse(db.stores.hni23.months["2026-12"].days["7"].payload);
    dayRaw.staffNotes = Array.from({ length: 9 }, (_, i) => `Ghi chú dài của NV ${i + 1}: ` + "nội dung ".repeat(70));
    dayRaw.staffConfirms = Array.from({ length: 9 }, (_, i) => ({ ts: 10 + i, diff: -1000 * (i + 1), reason: "Lý do " + "x".repeat(150) }));
    db.stores.hni23.months["2026-12"].days["7"].payload = JSON.stringify(dayRaw);
    const mock = createMockBackend(db);
    const env = makeEnv({ CRON_EOD_STORE_IDS: "hni23" });
    let n = 0;
    const part2Down = async (url, opts) => {
      if (String(url).includes("api.telegram.org")) { n++; if (n === 2) return new Response(JSON.stringify({ ok: false, description: "Bad Gateway" }), { status: 400 }); }
      return mock.mockFetch(url, opts);
    };
    await gw.runScheduledEod({}, env, { fetch: part2Down, now: () => vnMs("22:30") });
    const first = tgSends(mock).map(c => c.body.text);
    assert.equal(first.length, 1);
    assert.ok(/^\(1\/\d\) /.test(first[0]), first[0].slice(0, 20));
    const total = Number(first[0].match(/^\(1\/(\d)\)/)[1]);
    assert.ok(total >= 2);
    await gw.runScheduledEod({}, env, { fetch: mock.mockFetch, now: () => vnMs("22:45") });
    const all = tgSends(mock).map(c => c.body.text.slice(0, 5));
    assert.deepEqual(all, Array.from({ length: total }, (_, i) => `(${i + 1}/${total})`), "Phần 1 không bị gửi lại");
  });

  it("V14.2 Telegram báo 429 (gửi quá nhanh) -> chờ retry_after rồi gửi lại, không coi là lỗi", async () => {
    const mock = createMockBackend(eodDb("-100555"));
    const env = makeEnv({ CRON_EOD_STORE_IDS: "hni23" });
    const waits = [];
    let first = true;
    const f = async (url, opts) => {
      if (String(url).includes("api.telegram.org") && first) { first = false; return new Response(JSON.stringify({ ok: false, error_code: 429, parameters: { retry_after: 3 } }), { status: 429 }); }
      return mock.mockFetch(url, opts);
    };
    const r = await gw.runScheduledEod({}, env, { fetch: f, now: () => vnMs("22:30"), sleep: async (ms) => { waits.push(ms); } });
    assert.equal(r.processed[0].allOk, true);
    assert.deepEqual(waits, [3000]);
    assert.equal(tgSends(mock).length, 1);
  });

  it("V14.2 cả tối Worker không chạy được -> sáng hôm sau vẫn gửi bù nhờ dấu đặt sẵn; gửi bù lỗi mãi thì dừng sau 8 lần", async () => {
    const mock = createMockBackend(eodDb("-100555"));
    const env = makeEnv({ CRON_EOD_STORE_IDS: "hni23" });
    await gw.runScheduledEod({}, env, { fetch: mock.mockFetch, now: () => vnMs("08:00") });
    assert.ok(mock.db.stores.hni23.notifyFailed.cron_eod_2026_12_d7.pending);
    // Không có lần chạy nào từ 22:30 tới nửa đêm.
    const r = await gw.runScheduledEod({}, env, { fetch: mock.mockFetch, now: () => vnMs("07:00", "2026-12-08") });
    assert.equal(r.processed[0].catchUp, true);
    assert.ok(tgSends(mock)[0].body.text.includes("GỬI BÙ"));

    const mock2 = createMockBackend(eodDb("-100555"));
    mock2.db.stores.hni23.notifyFailed = { cron_eod_2026_12_d7: { failedAt: "x", attempts: 12, catchUpAttempts: 8 } };
    const r2 = await gw.runScheduledEod({}, env, { fetch: mock2.mockFetch, now: () => vnMs("09:00", "2026-12-08") });
    assert.ok(!r2.processed.some(p => p.catchUp), "Đã thử 8 lần thì không thử nữa");
    assert.equal(tgSends(mock2).length, 0);
  });

  it("V14.2 báo cáo tuần: sáng thứ Hai 08:00 gửi 1 lần, gộp theo tên NV từng ngày (đổi người cùng STT tách đúng người)", async () => {
    const db = eodDb("-100555");
    const cfg = JSON.parse(db.stores.hni23.securityPublic.payload);
    cfg.gatewayCfg.weeklyReport = true;
    db.stores.hni23.securityPublic.payload = JSON.stringify(cfg);
    const m = db.stores.hni23.months["2026-12"];
    m.meta.payload = JSON.stringify({ staff: [{ name: "An" }, { name: "Bình" }] });
    m.days = {
      "1": { payload: JSON.stringify({ vals: { erp: [1000000, 500000] }, staffConfirms: [{ ts: 1, diff: -20000, reason: "thiếu" }, { ts: 2, diff: 0 }], dayStaffOverrides: { "1": { name: "Cường" } } }) },
      "3": { payload: JSON.stringify({ vals: { erp: [2000000, 700000] }, staffConfirms: [{ ts: 3, diff: 10000 }, null] }) },
      "6": { payload: JSON.stringify({ vals: { erp: [300000, 0] }, staffConfirms: [{ ts: 4, diff: 0 }] }) }
    };
    db.stores.hni23.months["2026-11"] = { meta: { payload: JSON.stringify({ staff: [{ name: "An" }] }) }, days: { "30": { payload: JSON.stringify({ vals: { erp: [400000] }, staffConfirms: [{ ts: 5, diff: -5000 }] }) } } };
    const mock = createMockBackend(db);
    const env = makeEnv({ CRON_EOD_STORE_IDS: "hni23" });
    // Thứ Hai 07/12/2026: tuần trước = 30/11 – 06/12
    await gw.runScheduledEod({}, env, { fetch: mock.mockFetch, now: () => vnMs("07:45") });
    assert.equal(tgSends(mock).filter(c => c.body.text.includes("BÁO CÁO TUẦN")).length, 0, "Chưa tới 08:00");
    const r = await gw.runScheduledEod({}, env, { fetch: mock.mockFetch, now: () => vnMs("08:00") });
    assert.ok(r.processed.some(p => p.weekly && p.ok));
    const txt = tgSends(mock).find(c => c.body.text.includes("BÁO CÁO TUẦN")).body.text;
    assert.ok(txt.includes("30/11 – 06/12/2026"), txt);
    assert.ok(/• An: 4 ca • nộp 3\.700\.000đ • lệch -15\.000đ \(3 lần\)/.test(txt), txt);
    assert.ok(/• Cường: 1 ca • nộp 500\.000đ • khớp/.test(txt), txt);
    assert.ok(/• Bình: 0 ca • nộp 0đ • khớp • 1 ca chưa chốt/.test(txt), txt);
    await gw.runScheduledEod({}, env, { fetch: mock.mockFetch, now: () => vnMs("09:00") });
    await gw.runScheduledEod({}, env, { fetch: mock.mockFetch, now: () => vnMs("09:00", "2026-12-08") });
    assert.equal(tgSends(mock).filter(c => c.body.text.includes("BÁO CÁO TUẦN")).length, 1, "Chỉ gửi 1 lần/tuần, chỉ thứ Hai");
  });

  it("V14.2 Zalo: tin dài chia nhiều tin ≤ 2.000 ký tự; quá dài thì ghi rõ còn nữa", () => {
    const long = Array.from({ length: 120 }, (_, i) => `Dòng ${i + 1}: ` + "y".repeat(40)).join("\n");
    const parts = gw.splitTelegramText(long, 2000);
    assert.ok(parts.length >= 3 && parts.every(p => p.length <= 2000));
    assert.ok(parts[parts.length - 1].includes("Dòng 120:"));
    const huge = "z".repeat(40000);
    const capped = gw.capNotifyText(huge);
    assert.ok(capped.length <= 4096 * 4 && capped.endsWith(gw.TG_TRUNCATED_NOTE));
    const tgParts = gw.splitTelegramText(huge);
    assert.ok(tgParts[tgParts.length - 1].includes("còn nữa"));
  });
});

describe("V24.1 app và Worker gộp số nhân viên bằng cùng một hàm", () => {
  const { pathToFileURL } = require("node:url");
  const pure = (f) => import(pathToFileURL(path.join(__dirname, "..", "src/js/modules/pure", f)).href);
  const node = (o, updatedAt) => ({ payload: JSON.stringify(o), updatedAt });

  it("mergeCronDay cho đúng số như app Quản lý, kể cả khoản chuyển chủ quyền đã đổi người nhận", async () => {
    const { extractDayForCloud } = await pure("sync-core.js");
    const { applyStaffSlotOverlayToDay } = await pure("sync-slot-projection.js");
    const day = extractDayForCloud({
      vals: { erp: [100000, 200000], dv098: [0, 90000] },
      bccsCcqItems: [{ id: "c1", label: "CCQ", amount: 25000, hintStaffIdx: 0, assignedStaffIdx: 1, status: "applied" }],
      slotMergedAt: { 0: 1000, 1: 5000 }
    });
    const slots = {
      0: node({ vals: { erp: 700000, dv098: 325000 }, staffDenoms: [2], staffNote: "ghi chú", ccqApplied: [{ id: "c1", amount: 25000 }] }, 2000),
      1: node({ vals: { erp: 1 } }, 4000)
    };
    const merged = gw.mergeCronDay(node(day, 3000), slots);
    assert.deepEqual(merged, applyStaffSlotOverlayToDay(day, 0, slots[0]).day);
    assert.equal(merged.vals.dv098[0], 300000, "khoản đã chuyển cho người khác phải được trừ ra");
    assert.equal(merged.vals.erp[1], 200000, "bản nhân viên cũ hơn mốc Quản lý đã gộp thì bỏ qua");
    assert.deepEqual(gw.mergeCronDay(node({ ...day, locked: true }, 3000), slots).vals, day.vals, "ngày đã khóa giữ nguyên");
  });

  it("chưa có mốc gộp: ô Quản lý đã nhập muộn hơn thì giữ, ô còn trống thì lấy số nhân viên", () => {
    const day = node({ vals: { erp: [500000, 0] } }, 3000);
    const r = gw.mergeCronDay(day, { 0: node({ vals: { erp: 1000 } }, 2000), 1: node({ vals: { erp: 2000 } }, 2000) });
    assert.equal(r.vals.erp[0], 500000);
    assert.equal(r.vals.erp[1], 2000);
  });
});

describe("V15.3 Gateway: phiên đã bị Đăng xuất mọi máy", () => {
  it("readIdTokenAuthTimeSec đọc auth_time; phiên trước mốc kick bị 401 SESSION_KICKED", async () => {
    const b64u = (o) => Buffer.from(JSON.stringify(o)).toString("base64").replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
    const jwt = (authTime) => `${b64u({ alg: "RS256" })}.${b64u({ auth_time: authTime, sub: "uid_mgr" })}.sig`;
    assert.equal(gw.readIdTokenAuthTimeSec(jwt(1700000000)), 1700000000);
    assert.equal(gw.readIdTokenAuthTimeSec("tok_mgr"), 0);

    const oldTok = jwt(1699990000), newTok = jwt(1700000500);
    const mock = createMockBackend({ stores: { hni23: { roles: { uid_mgr: "manager" }, kick: { uid_mgr: 1700000000000 } } } });
    const f = wrapFetch(mock.mockFetch, [["accounts:lookup", async (href, opts) => {
      const b = JSON.parse(opts.body);
      if (b.idToken === oldTok || b.idToken === newTok) return new Response(JSON.stringify({ users: [mock.users.get("uid_mgr")] }), { status: 200 });
      return null;
    }]]);
    const env = makeEnv();
    const deps = { fetch: f, now: () => 1700001000000 };
    const rOld = await gw.verifyGatewayCaller(new Request("https://gw.example/api/notify", { method: "POST", headers: { Authorization: `Bearer ${oldTok}` } }), env, "hni23", ["manager"], deps);
    assert.equal(rOld.ok, false);
    assert.equal(rOld.error, "SESSION_KICKED");
    const rNew = await gw.verifyGatewayCaller(new Request("https://gw.example/api/notify", { method: "POST", headers: { Authorization: `Bearer ${newTok}` } }), env, "hni23", ["manager"], deps);
    assert.equal(rNew.ok, true, "Đăng nhập lại sau mốc kick thì dùng bình thường");
  });
});

// ============================================================================
// M2 Tests: Wrangler/HTTP/CORS/Observability, Caller Auth, Notify CAS,
// mergeCronDay, timingSafeEqualStr, Scalable Split R2 Backup, resolve-alias,
// Optional App Check & Source-to-Bundle Parity.
// ============================================================================

describe("M2 Feature #6: Wrangler config, CORS, Health & Structured Error Logging", () => {
  it("worker/wrangler.toml bật observability/traces, smart placement, compatibility_date >= 2026-12-07 và không xung đột CI R2", () => {
    const toml = fs.readFileSync(path.resolve(__dirname, "../worker/wrangler.toml"), "utf8");
    const mCompat = toml.match(/^\s*compatibility_date\s*=\s*"(\d{4}-\d{2}-\d{2})"/m);
    assert.ok(mCompat && mCompat[1] >= "2026-12-07", toml);
    assert.match(toml, /\[observability\]\s*\nenabled\s*=\s*true/);
    assert.match(toml, /\[observability\.traces\]\s*\nenabled\s*=\s*true/);
    assert.match(toml, /\[placement\]\s*\nmode\s*=\s*"smart"/);
    assert.ok(!/\[\[r2_buckets\]\]/.test(toml), "Không khai báo tĩnh [[r2_buckets]] để tránh trùng với CI");
    assert.ok(toml.endsWith("\n"));
  });

  it("CORS: Vary: Origin chỉ bật khi ALLOWED_ORIGINS != '*', cho phép header X-Firebase-AppCheck; /api/health có hasAppCheck", async () => {
    const resWild = await gw.handleGatewayRequest(
      new Request("https://gw.example/api/health", { headers: { Origin: "https://a.hni23.vn" } }),
      makeEnv({ ALLOWED_ORIGINS: "*" }),
      null,
      { now: () => FIXED_NOW_MS }
    );
    assert.equal(resWild.headers.get("Vary"), null);
    assert.match(resWild.headers.get("Access-Control-Allow-Headers"), /X-Firebase-AppCheck/);
    assert.equal((await resWild.json()).hasAppCheck, false);

    const resList = await gw.handleGatewayRequest(
      new Request("https://gw.example/api/health", { headers: { Origin: "https://b.hni23.vn" } }),
      makeEnv({ ALLOWED_ORIGINS: "https://a.hni23.vn, https://b.hni23.vn", FIREBASE_PROJECT_NUMBER: "243356878311" }),
      null,
      { now: () => FIXED_NOW_MS }
    );
    assert.equal(resList.headers.get("Vary"), "Origin");
    assert.equal(resList.headers.get("Access-Control-Allow-Origin"), "https://b.hni23.vn");
    assert.equal((await resList.json()).hasAppCheck, true);

    const resEvil = await gw.handleGatewayRequest(
      new Request("https://gw.example/api/notify", { method: "OPTIONS", headers: { Origin: "https://evil.example" } }),
      makeEnv({ ALLOWED_ORIGINS: "https://a.hni23.vn" }),
      null,
      { now: () => FIXED_NOW_MS }
    );
    assert.equal(resEvil.status, 204);
    assert.equal(resEvil.headers.get("Vary"), "Origin");
    assert.match(resEvil.headers.get("Access-Control-Allow-Headers"), /X-Firebase-AppCheck/);
  });

  it("Lỗi không xử lý ở fetch và scheduled ghi log JSON có cấu trúc và che access_token/secret", async () => {
    const logs = [];
    const origErr = console.error;
    console.error = (...args) => logs.push(args.map(String).join(" "));
    try {
      const badReq = { method: "GET", url: "not-a-valid-url", headers: new Headers() };
      const rBad = await gw.handleGatewayRequest(badReq, makeEnv(), null, { now: () => FIXED_NOW_MS });
      assert.equal(rBad.status, 500);
      assert.ok(logs.length >= 1);
      const parsed = JSON.parse(logs[logs.length - 1]);
      assert.equal(parsed.event, "gateway_fetch_error");
      assert.equal(parsed.status, 500);

      const errRes = await gw.handleGatewayRequest(
        postJson("/api/auth/resolve-alias", { storeId: "hni23", aliasKey: "nv_an" }, null, { Authorization: "Bearer secret_hdr" }),
        makeEnv(),
        null,
        {
          fetch: async () => {
            throw new Error("RTDB down https://x.firebaseio.com/a.json?access_token=SUPER_SECRET_TOKEN");
          },
          now: () => 1700000000000
        }
      );
      assert.equal(errRes.status, 500);
      const lastLog = logs[logs.length - 1];
      assert.ok(!lastLog.includes("SUPER_SECRET_TOKEN"), "Không lộ access_token vào log");
      assert.ok(!lastLog.includes("secret_hdr"), "Không lộ Authorization header vào log");
      assert.ok(lastLog.includes("access_token=[REDACTED]"));

      const waited = [];
      const origFetch = globalThis.fetch;
      globalThis.fetch = async () => { throw new Error("cron network fail access_token=CRON_SECRET"); };
      try {
        await withMockedNow(Date.parse("2026-12-07T03:30:00+07:00"), async () => {
          const sp = gw.default.scheduled({ cron: "*/15 * * * *" }, makeEnv({ BACKUP_BUCKET: { put() {} } }), { waitUntil: p => waited.push(p) });
          assert.equal(waited.length, 1);
          const sRes = await sp;
          assert.equal(sRes.length, 6);
          assert.equal(sRes[5].skipped, "DRIVE_NOT_CONFIGURED"); // V26.0: chưa cài mã ứng dụng Google thì bỏ qua
          assert.equal(sRes[4].skipped, "OUTSIDE_WINDOW"); // V25.3: dọn dữ liệu cũ chỉ chạy 04:00
          assert.equal(sRes[0].ok, false);
          assert.equal(sRes[1].ok, false);
          assert.equal(sRes[2].skipped, "OUTSIDE_WINDOW"); // V21.2: tóm tắt lỗi chỉ chạy 08:00–12:00 giờ VN
          const cronLogs = logs.slice(-2).map(l => JSON.parse(l));
          assert.ok(cronLogs.some(x => x.event === "gateway_cron_error" && !String(x.error).includes("CRON_SECRET")));
          assert.deepEqual(
            cronLogs.filter(x => x.event === "gateway_cron_error" && !String(x.error).includes("CRON_SECRET")).map(x => x.task).sort(),
            ["backup", "eod"]
          );
        });
      } finally {
        globalThis.fetch = origFetch;
      }
    } finally {
      console.error = origErr;
    }
  });

  it("Không rò rỉ ?access_token=, /bot..., bot<id>:..., Bearer hoặc PRIVATE KEY trong HTTP body hay log (src & bundle)", async () => {
    const secrets = [
      "RTDB_SECRET_123",
      "TG_SLASH_SECRET",
      "TG_NOSLASH_SECRET",
      "TG_ENC_SECRET",
      "TG_NOSLASH_ENC",
      "AUTH_BEARER_SECRET",
      "HDR_JWT_SECRET",
      "MIIEvAIBADANBgkqhkiG9w0FAKEKEY",
      "CRON_RTDB_SEC",
      "CRON_SLASH_SEC",
      "CRON_NOSLASH_SEC",
      "CRON_BEARER_SEC",
      "PARTIAL_SA_SEC",
      "PARTIAL_SLASH_SEC",
      "PARTIAL_NOSLASH_SEC",
      "PARTIAL_BEARER_SEC",
      "ERR400_SA_SEC",
      "ERR400_BOT_SEC",
      "ERR400_BEARER_SEC"
    ];
    const assertNoSecrets = (text, label) => {
      for (const s of secrets) {
        assert.ok(!text.includes(s), `${label} không được làm lộ bí mật ${s}: ${text}`);
      }
    };

    for (const [label, targetGw] of [["src", gw], ["bundle", bundleGw]]) {
      targetGw.clearTokenCacheForTest();
      const logs = [];
      const origErr = console.error;
      const origFetch = globalThis.fetch;
      console.error = (...args) => logs.push(args.map(String).join(" "));
      try {
        // 1. handleGatewayRequest: unhandled 500 error containing all token patterns
        const throwMsg = [
          "RTDB fail https://x.firebaseio.com/a.json?access_token=RTDB_SECRET_123",
          "https://api.telegram.org/bot123456:TG_SLASH_SECRET/sendMessage",
          "https://api.telegram.org/bot123456%3ATG_ENC_SECRET/sendMessage",
          "raw bot123456:TG_NOSLASH_SECRET",
          "enc bot123456%3ATG_NOSLASH_ENC",
          "Bearer AUTH_BEARER_SECRET",
          "-----BEGIN PRIVATE KEY-----\nMIIEvAIBADANBgkqhkiG9w0FAKEKEY\n-----END PRIVATE KEY-----"
        ].join(" ");
        const r500 = await targetGw.handleGatewayRequest(
          postJson("/api/auth/resolve-alias", { storeId: "hni23", aliasKey: "nv_an" }, null, { Authorization: "Bearer HDR_JWT_SECRET" }),
          makeEnv(),
          null,
          { fetch: async () => { throw new Error(throwMsg); }, now: () => 1700000000000 }
        );
        assert.equal(r500.status, 500, label);
        const body500Txt = await r500.text();
        assertNoSecrets(body500Txt, `${label} handleGatewayRequest 500 body`);
        assert.deepEqual(JSON.parse(body500Txt), {
          ok: false,
          error: "GATEWAY_ERROR",
          message: "Lỗi nội bộ Worker Gateway."
        });
        const log500Txt = logs[logs.length - 1];
        assertNoSecrets(log500Txt, `${label} gateway_fetch_error log`);
        const log500 = JSON.parse(log500Txt);
        assert.equal(log500.event, "gateway_fetch_error");
        assert.ok(log500.message.includes("access_token=[REDACTED]"));
        assert.ok(log500.message.includes("/bot[REDACTED]/sendMessage"));
        assert.ok(log500.message.includes("raw bot[REDACTED]"));
        assert.ok(log500.message.includes("enc bot[REDACTED]"));
        assert.ok(log500.message.includes("Bearer [REDACTED]"));

        // 2. handleGatewayRequest: < 500 thrown error with e.status=400 must still sanitize HTTP body
        const r400 = await targetGw.handleGatewayRequest(
          postJson("/api/auth/resolve-alias", { storeId: "hni23", aliasKey: "nv_an" }),
          makeEnv(),
          null,
          {
            fetch: async () => {
              const err = new Error("Bad ?access_token=ERR400_SA_SEC bot777:ERR400_BOT_SEC Bearer ERR400_BEARER_SEC");
              err.status = 400;
              throw err;
            },
            now: () => 1700000000000
          }
        );
        assert.equal(r400.status, 400, label);
        const body400Txt = await r400.text();
        assertNoSecrets(body400Txt, `${label} handleGatewayRequest 400 body`);
        const body400 = JSON.parse(body400Txt);
        assert.ok(body400.message.includes("access_token=[REDACTED]"));
        assert.ok(body400.message.includes("bot[REDACTED]"));
        assert.ok(body400.message.includes("Bearer [REDACTED]"));

        // 3. default.fetch wrapper: must also redact logs and return safe 500 body
        globalThis.fetch = async () => { throw new Error(throwMsg); };
        await withMockedNow(1700000000000, async () => {
          const rDef = await targetGw.default.fetch(
            postJson("/api/auth/resolve-alias", { storeId: "hni23", aliasKey: "nv_an" }, null, { Authorization: "Bearer HDR_JWT_SECRET" }),
            makeEnv(),
            {}
          );
          assert.equal(rDef.status, 500, label);
          const defBodyTxt = await rDef.text();
          assertNoSecrets(defBodyTxt, `${label} default.fetch 500 body`);
          assertNoSecrets(logs[logs.length - 1], `${label} default.fetch log`);
        });

        // 4. default.scheduled: gateway_cron_error
        globalThis.fetch = async () => {
          throw new Error("Cron fail ?access_token=CRON_RTDB_SEC https://api.telegram.org/bot123456:CRON_SLASH_SEC/sendMessage bot123456:CRON_NOSLASH_SEC Bearer CRON_BEARER_SEC");
        };
        await withMockedNow(Date.parse("2026-12-07T03:30:00+07:00"), async () => {
          const sErrRes = await targetGw.default.scheduled(
            { cron: "*/15 * * * *" },
            makeEnv({ BACKUP_BUCKET: { put() {} } }),
            { waitUntil() {} }
          );
          assert.equal(sErrRes.length, 6, label);
          assert.equal(sErrRes[0].ok, false, label);
          assert.equal(sErrRes[1].ok, false, label);
          assert.equal(sErrRes[2].skipped, "OUTSIDE_WINDOW", label);
          for (const item of sErrRes) {
            assertNoSecrets(JSON.stringify(item), `${label} scheduled error return`);
          }
          const cronErrLogs = logs.filter(l => l.includes("gateway_cron_error"));
          assert.ok(cronErrLogs.length >= 2, label);
          assert.deepEqual(
            cronErrLogs.map(l => JSON.parse(l).task).sort(),
            ["backup", "eod"],
            label
          );
          for (const l of cronErrLogs) {
            assertNoSecrets(l, `${label} gateway_cron_error log`);
          }
        });

        // 5. default.scheduled: gateway_cron_partial_error in backup task
        globalThis.fetch = async (urlRaw) => {
          const u = new URL(String(urlRaw));
          if (u.origin === "https://oauth2.googleapis.com") {
            return new Response(JSON.stringify({ access_token: "sa_tok_partial", expires_in: 3600 }), { status: 200 });
          }
          if (u.origin === "https://test-hni23-default-rtdb.firebaseio.com" && u.pathname.endsWith("/stores/hni23.json")) {
            throw new Error("Read fail ?access_token=PARTIAL_SA_SEC /bot123456:PARTIAL_SLASH_SEC bot123456:PARTIAL_NOSLASH_SEC Bearer PARTIAL_BEARER_SEC");
          }
          return new Response(JSON.stringify(null), { status: 200 });
        };
        await withMockedNow(Date.parse("2026-12-07T04:05:00+07:00"), async () => {
          const logsBeforePartial = logs.length;
          await targetGw.default.scheduled(
            { cron: "*/15 * * * *" },
            makeEnv({
              CRON_EOD_STORE_IDS: "hni23",
              BACKUP_HOUR_VN: "4",
              BACKUP_BUCKET: {
                async head() { return null; },
                async put() { return {}; },
                async list() { return { objects: [], truncated: false }; },
                async delete() {}
              }
            }),
            { waitUntil() {} }
          );
          const partialLogs = logs.slice(logsBeforePartial).filter(l => l.includes("gateway_cron_partial_error"));
          assert.equal(partialLogs.length, 1, label);
          assertNoSecrets(partialLogs[0], `${label} gateway_cron_partial_error log`);
          const partialObj = JSON.parse(partialLogs[0]);
          assert.ok(partialObj.failedStores[0].error.includes("access_token=[REDACTED]"));
          assert.ok(partialObj.failedStores[0].error.includes("bot[REDACTED]"));
        });
      } finally {
        globalThis.fetch = origFetch;
        console.error = origErr;
      }
    }
  });
});

describe("M2 Feature #7: verifyGatewayCaller song song, fail-closed kick, validSince & auth_time", () => {
  it("Đọc kick và roles song song bằng Promise.all (không tuần tự)", async () => {
    const mock = createMockBackend(baseStore());
    const started = [];
    let releaseKick;
    const kickGate = new Promise(r => { releaseKick = r; });
    let markBoth;
    const bothStarted = new Promise(r => { markBoth = r; });
    const f = wrapFetch(mock.mockFetch, [
      ["/kick/", async (href, opts) => {
        started.push("kick");
        if (started.length === 2) markBoth();
        await kickGate;
        return mock.mockFetch(href, opts);
      }],
      ["/roles/", async (href, opts) => {
        started.push("roles");
        if (started.length === 2) markBoth();
        return mock.mockFetch(href, opts);
      }]
    ]);
    const p = gw.verifyGatewayCaller(
      postJson("/api/notify", {}, TOK_MGR),
      makeEnv(),
      "hni23",
      ["manager"],
      { fetch: f, now: () => 1700000000000 }
    );
    try {
      await Promise.race([
        bothStarted,
        new Promise((_, rej) => setTimeout(() => rej(new Error(`Timeout waiting for parallel kick+roles: ${JSON.stringify(started)}`)), 2000))
      ]);
      assert.deepEqual(started.slice().sort(), ["kick", "roles"], "roles phải được gọi song song trước khi kick trả về");
    } finally {
      releaseKick();
    }
    const res = await p;
    assert.equal(res.ok, true);
  });

  it("Lỗi đọc kick từ RTDB phải đóng chặt (fail-closed 503), không cho đi qua", async () => {
    const mock = createMockBackend(baseStore());
    const f = wrapFetch(mock.mockFetch, [
      ["/kick/", async () => new Response(JSON.stringify({ error: "Service Unavailable" }), { status: 503 })]
    ]);
    const res = await gw.verifyGatewayCaller(
      postJson("/api/notify", {}, TOK_MGR),
      makeEnv(),
      "hni23",
      ["manager"],
      { fetch: f, now: () => 1700000000000 }
    );
    assert.equal(res.ok, false);
    assert.equal(res.status, 503);
    assert.equal(res.error, "RTDB_ERROR");
  });

  it("Kiểm tra user.validSince (chuỗi giây) cùng với kick và từ chối token thiếu auth_time", async () => {
    const mock = createMockBackend({
      stores: { hni23: { roles: { uid_mgr: "manager" }, kick: {} } }
    });
    mock.users.get("uid_mgr").validSince = "1700000100";
    const tokBefore = makeTestJwt("uid_mgr", 1700000050);
    const tokAt = makeTestJwt("uid_mgr", 1700000100);
    const tokNoAuthTime = `${Buffer.from('{"alg":"RS256"}').toString("base64url")}.${Buffer.from('{"sub":"uid_mgr"}').toString("base64url")}.sig`;
    const tokOpaque = "opaque_legacy_token";

    const f = wrapFetch(mock.mockFetch, [["accounts:lookup", async (href, opts) => {
      const b = JSON.parse(opts.body);
      if ([tokBefore, tokAt, tokNoAuthTime, tokOpaque].includes(b.idToken)) {
        return new Response(JSON.stringify({ users: [mock.users.get("uid_mgr")] }), { status: 200 });
      }
      return null;
    }]]);
    const deps = { fetch: f, now: () => 1700000500000 };

    const rBefore = await gw.verifyGatewayCaller(postJson("/api/notify", {}, tokBefore), makeEnv(), "hni23", ["manager"], deps);
    assert.equal(rBefore.ok, false);
    assert.equal(rBefore.status, 401);
    assert.equal(rBefore.error, "SESSION_KICKED");

    const rAt = await gw.verifyGatewayCaller(postJson("/api/notify", {}, tokAt), makeEnv(), "hni23", ["manager"], deps);
    assert.equal(rAt.ok, true);

    const rNoAtWithRevoke = await gw.verifyGatewayCaller(postJson("/api/notify", {}, tokNoAuthTime), makeEnv(), "hni23", ["manager"], deps);
    assert.equal(rNoAtWithRevoke.ok, false);
    assert.equal(rNoAtWithRevoke.status, 401);
    assert.equal(rNoAtWithRevoke.error, "SESSION_KICKED");

    // Khi không có kick và không có validSince -> thiếu auth_time bị từ chối 401 INVALID_ID_TOKEN
    delete mock.users.get("uid_mgr").validSince;
    const rNoAtNoRevoke = await gw.verifyGatewayCaller(postJson("/api/notify", {}, tokNoAuthTime), makeEnv(), "hni23", ["manager"], deps);
    assert.equal(rNoAtNoRevoke.ok, false);
    assert.equal(rNoAtNoRevoke.status, 401);
    assert.equal(rNoAtNoRevoke.error, "INVALID_ID_TOKEN");

    const rOpaqueNoRevoke = await gw.verifyGatewayCaller(postJson("/api/notify", {}, tokOpaque), makeEnv(), "hni23", ["manager"], deps);
    assert.equal(rOpaqueNoRevoke.ok, false);
    assert.equal(rOpaqueNoRevoke.status, 401);
    assert.equal(rOpaqueNoRevoke.error, "INVALID_ID_TOKEN");

    // Nếu kick > validSince (0) và token không có auth_time -> SESSION_KICKED
    mock.db.stores.hni23.kick.uid_mgr = 1700000000000;
    const rOpaqueKicked = await gw.verifyGatewayCaller(postJson("/api/notify", {}, tokOpaque), makeEnv(), "hni23", ["manager"], deps);
    assert.equal(rOpaqueKicked.ok, false);
    assert.equal(rOpaqueKicked.error, "SESSION_KICKED");
  });

  it("readIdTokenAuthTimeSec trả 0 cho auth_time dạng boolean/object và verifyGatewayCaller từ chối 401", async () => {
    const b64u = (o) => Buffer.from(JSON.stringify(o)).toString("base64url");
    const makeRaw = (authTimeVal) => `${b64u({ alg: "RS256" })}.${b64u({ sub: "uid_mgr", auth_time: authTimeVal })}.sig`;
    const tokTrue = makeRaw(true);
    const tokFalse = makeRaw(false);
    const tokArr = makeRaw([1700000000]);
    const tokNull = makeRaw(null);

    for (const targetGw of [gw, bundleGw]) {
      assert.equal(targetGw.readIdTokenAuthTimeSec(tokTrue), 0);
      assert.equal(targetGw.readIdTokenAuthTimeSec(tokFalse), 0);
      assert.equal(targetGw.readIdTokenAuthTimeSec(tokArr), 0);
      assert.equal(targetGw.readIdTokenAuthTimeSec(tokNull), 0);
    }

    const mock = createMockBackend({ stores: { hni23: { roles: { uid_mgr: "manager" }, kick: {} } } });
    const f = wrapFetch(mock.mockFetch, [["accounts:lookup", async (href, opts) => {
      const b = JSON.parse(opts.body);
      if (b.idToken === tokTrue) return new Response(JSON.stringify({ users: [mock.users.get("uid_mgr")] }), { status: 200 });
      return null;
    }]]);
    const deps = { fetch: f, now: () => 1700000000000 };

    const rNoKick = await gw.verifyGatewayCaller(postJson("/api/notify", {}, tokTrue), makeEnv(), "hni23", ["manager"], deps);
    assert.equal(rNoKick.ok, false);
    assert.equal(rNoKick.status, 401);
    assert.equal(rNoKick.error, "INVALID_ID_TOKEN");

    mock.db.stores.hni23.kick.uid_mgr = 10000;
    const rWithKick = await gw.verifyGatewayCaller(postJson("/api/notify", {}, tokTrue), makeEnv(), "hni23", ["manager"], deps);
    assert.equal(rWithKick.ok, false);
    assert.equal(rWithKick.status, 401);
    assert.equal(rWithKick.error, "SESSION_KICKED");
  });
});

describe("M2 Feature #8: Audit crypto ID, Notify CAS concurrency, mergeCronDay & timingSafeEqualStr", () => {
  it("05-admin-users: khóa nhật ký audit cùng kiểu push() của Firebase, tăng theo thời gian", async () => {
    const mock = createMockBackend(baseStore());
    const r = await gw.handleGatewayRequest(
      postJson("/api/admin/create-user", { storeId: "hni23", email: "audit.test@hni23.local", password: "Password1" }, TOK_REGION),
      makeEnv(),
      null,
      { fetch: mock.mockFetch, now: () => 1700000000000 }
    );
    assert.equal(r.status, 200);
    const keys = Object.keys(mock.db.stores.hni23.audit);
    assert.equal(keys.length, 1);
    assert.match(keys[0], /^-[-0-9A-Z_a-z]{19}$/);
    // Cùng 8 ký tự đầu với khóa push() của Firebase ở cùng mili giây, nên xếp chung đúng thứ tự.
    const chars = "-0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ_abcdefghijklmnopqrstuvwxyz";
    const ms = keys[0].slice(0, 8).split("").reduce((n, c) => n * 64 + chars.indexOf(c), 0);
    assert.equal(ms, 1700000000000);
  });

  it("06-notify-endpoint: ETag CAS ngăn vượt ngưỡng 30/giờ khi nhiều request đồng thời và chống gửi trùng dedupeKey song song", async () => {
    const db = {
      stores: {
        hni23: {
          roles: { uid_staff: "staff" },
          securityPublic: { payload: JSON.stringify({ gatewayCfg: { notifyEnabled: true, tgChatId: "-1" } }) },
          notifySecrets: { tgBotToken: "b", tgChatId: "-1" },
          notifyRate: { uid_staff: { windowStart: 1700000000000, count: 27 } }
        }
      }
    };
    const mock = createMockBackend(db);
    const deps = { fetch: mock.mockFetch, now: () => 1700000005000 };

    // 6 request đồng thời khi đang ở 27/30 -> đúng 3 thành công (tổng 30), 3 bị 429 RATE_LIMITED
    const burst = await Promise.all(
      Array.from({ length: 6 }, (_, i) =>
        gw.handleGatewayRequest(postJson("/api/notify", { storeId: "hni23", text: "msg_" + i }, TOK_STAFF), makeEnv(), null, deps)
      )
    );
    const statuses = burst.map(r => r.status).sort();
    assert.deepEqual(statuses, [200, 200, 200, 429, 429, 429]);
    assert.equal(mock.db.stores.hni23.notifyRate.uid_staff.count, 30);
    assert.equal(mock.tgCalls.length, 3);

    // Chống gửi trùng song song với cùng dedupeKey -> chỉ gửi Telegram đúng 1 lần
    const mock2 = createMockBackend({
      stores: {
        hni23: {
          roles: { uid_staff: "staff" },
          securityPublic: { payload: JSON.stringify({ gatewayCfg: { notifyEnabled: true, tgChatId: "-1" } }) },
          notifySecrets: { tgBotToken: "b", tgChatId: "-1" }
        }
      }
    });
    const rSame = await Promise.all(
      Array.from({ length: 5 }, () =>
        gw.handleGatewayRequest(
          postJson("/api/notify", { storeId: "hni23", text: "chot ca", dedupeKey: "race_k1" }, TOK_STAFF),
          makeEnv(),
          null,
          { fetch: mock2.mockFetch, now: () => 1700000010000 }
        )
      )
    );
    assert.ok(rSame.every(r => r.status === 200));
    assert.equal(mock2.tgCalls.length, 1, "Chỉ đúng 1 request được phép gửi tới Telegram");
    assert.equal(mock2.db.stores.hni23.notifySent.race_k1.ok, true);
    assert.equal(mock2.db.stores.hni23.notifyRate.uid_staff.count, 1);

    // Pending cũ >= 60s được phép tiếp quản và gửi lại
    mock2.db.stores.hni23.notifySent.stale_k = { ok: false, pending: true, pendingAt: 1700000000000, claimToken: "old" };
    const rStale = await gw.handleGatewayRequest(
      postJson("/api/notify", { storeId: "hni23", text: "stale retry", dedupeKey: "stale_k" }, TOK_STAFF),
      makeEnv(),
      null,
      { fetch: mock2.mockFetch, now: () => 1700000060000 }
    );
    assert.equal(rStale.status, 200);
    const jStale = await rStale.json();
    assert.equal(jStale.deduped, false);
    assert.equal(mock2.tgCalls.length, 2);

    // Lỗi RTDB (non-412) ở notifyRate phải đóng chặt 503, không gửi thông báo
    const fDown = wrapFetch(mock2.mockFetch, [
      ["/notifyRate/", async () => new Response(JSON.stringify({ error: "RTDB down" }), { status: 503 })]
    ]);
    const origErr = console.error;
    const rateLogs = [];
    console.error = (...args) => rateLogs.push(args.join(" "));
    let rFailRate;
    try {
      rFailRate = await gw.handleGatewayRequest(
        postJson("/api/notify", { storeId: "hni23", text: "should block" }, TOK_STAFF),
        makeEnv(),
        null,
        { fetch: fDown, now: () => 1700000070000 }
      );
    } finally {
      console.error = origErr;
    }
    assert.equal(rFailRate.status, 503);
    assert.equal(rateLogs.length, 1);
    assert.equal(mock2.tgCalls.length, 2);

    // Tương thích mock fetch không trả header ETag
    const noEtagFetch = async (urlRaw, opts) => {
      const r = await mock2.mockFetch(urlRaw, opts);
      const bodyTxt = await r.text();
      return new Response(bodyTxt, { status: r.status });
    };
    const rLegacyMock = await gw.handleGatewayRequest(
      postJson("/api/notify", { storeId: "hni23", text: "no etag mock", dedupeKey: "k_legacy" }, TOK_STAFF),
      makeEnv(),
      null,
      { fetch: noEtagFetch, now: () => 1700000080000 }
    );
    assert.equal(rLegacyMock.status, 200);
    assert.equal(mock2.tgCalls.length, 3);
  });

  it("07-cron-eod: mergeCronDay xóa 0 các ô bị bỏ trống, chặn dayStaff cũ đè slot chưa chốt sau slotMergedAt, và !confirms.some", async () => {
    // 1. slotObj.vals = {} (NV xóa trắng số) -> erp & dv098 ở slot 0 phải về 0
    const cleared = gw.mergeCronDay(
      {
        payload: JSON.stringify({
          vals: { erp: [500000, 100000], vnpay: [50000, 0], dv098: [200000, 0] },
          staffConfirms: [{ ts: 100, diff: 0 }, null],
          slotMergedAt: { "0": 1000 }
        }),
        updatedAt: 1000
      },
      {
        "0": {
          payload: JSON.stringify({ vals: {}, staffConfirm: null }),
          updatedAt: 2000
        }
      }
    );
    assert.equal(cleared.vals.erp[0], 0);
    assert.equal(cleared.vals.vnpay[0], 0);
    assert.equal(cleared.vals.dv098[0], 0);
    assert.equal(cleared.vals.erp[1], 100000, "Không ảnh hưởng slot khác");
    assert.equal(cleared.staffConfirms[0], null, "staffConfirm: null phải xóa xác nhận cũ");

    // 2. Quản lý đã xóa slot 0 và ghi slotMergedAt["0"] = 2000, staffConfirms[0] = null; dayStaff cũ (<= 2000) KHÔNG được đè lại
    const noStaleOverwrite = gw.mergeCronDay(
      {
        payload: JSON.stringify({
          vals: { erp: [0, 0] },
          staffConfirms: [null, null],
          slotMergedAt: { "0": 2000 }
        }),
        updatedAt: 2000
      },
      {
        "0": {
          payload: JSON.stringify({ vals: { erp: 999000 }, staffConfirm: { ts: 500, nop: 999000, diff: 0 } }),
          updatedAt: 2000
        }
      }
    );
    assert.equal(noStaleOverwrite.vals.erp[0], 0, "updatedAt === slotMergedAt phải bị bỏ qua");
    assert.equal(noStaleOverwrite.staffConfirms[0], null);

    // 3. buildCronEodReportText: staffConfirms toàn null không còn chặn dòng 'Chưa có dữ liệu'
    const emptyTxt = gw.buildCronEodReportText({
      storeName: "HNI23",
      dateStr: "08/12/2026",
      dayObj: { vals: { erp: Array(9).fill(0) }, staffConfirms: Array(9).fill(null) },
      monthStaff: ["An"]
    });
    assert.ok(emptyTxt.includes("Chưa có dữ liệu chốt tiền của nhân viên trong ngày."), emptyTxt);
  });

  it("10-telegram-bot: timingSafeEqualStr dùng SHA-256 (không rò độ dài), hỗ trợ SubtleCrypto.timingSafeEqual & webhook", async () => {
    assert.equal(await gw.timingSafeEqualStr("abc", "abc"), true);
    assert.equal(await gw.timingSafeEqualStr("mật_khẩu_utf8_🔐", "mật_khẩu_utf8_🔐"), true);
    assert.equal(await gw.timingSafeEqualStr("abc", "abcd"), false);
    assert.equal(await gw.timingSafeEqualStr("abc", "abd"), false);
    assert.equal(await gw.timingSafeEqualStr("", ""), false);
    assert.equal(await gw.timingSafeEqualStr(null, undefined), false);

    // Kiểm tra nhánh crypto.subtle.timingSafeEqual giống runtime Cloudflare Workers
    const proto = Object.getPrototypeOf(crypto.subtle);
    const hadNative = Object.prototype.hasOwnProperty.call(proto, "timingSafeEqual");
    const origFn = proto.timingSafeEqual;
    let called = 0;
    proto.timingSafeEqual = (a, b) => {
      called++;
      return Buffer.from(a).equals(Buffer.from(b));
    };
    try {
      assert.equal(await gw.timingSafeEqualStr("worker_sec", "worker_sec"), true);
      assert.equal(await gw.timingSafeEqualStr("worker_sec", "other"), false);
      assert.equal(called, 2);
    } finally {
      if (hadNative) proto.timingSafeEqual = origFn;
      else delete proto.timingSafeEqual;
    }
  });
});

describe("M2 Feature #9: Phase 3.1 Sao lưu R2 theo tháng, loại backups/, diễn tập tương thích ngược & phân trang cursor", () => {
  const vnMs = (hhmm, date = "2026-12-08") => Date.parse(`${date}T${hhmm}:00+07:00`);

  function makePaginatedBucket(initialKeys) {
    const objs = new Map((initialKeys || []).map(k => [k, { v: new Uint8Array([1]) }]));
    const putOrder = [];
    const deleteBatches = [];
    const listCursors = [];
    return {
      objs,
      putOrder,
      deleteBatches,
      listCursors,
      async head(k) { return objs.has(k) ? { key: k } : null; },
      async get(k) {
        const o = objs.get(k);
        if (!o) return null;
        const v = o.v || o;
        return { arrayBuffer: async () => Uint8Array.from(v instanceof Uint8Array ? v : new Uint8Array(v)).buffer };
      },
      async put(k, v, opts) {
        putOrder.push(k);
        objs.set(k, { v, opts });
        return { key: k };
      },
      async list(o) {
        const prefix = (o && o.prefix) || "";
        const limit = (o && o.limit) || 1000;
        const offset = o && o.cursor ? Number(o.cursor) : 0;
        listCursors.push(o && o.cursor ? String(o.cursor) : "");
        const matched = [...objs.keys()].filter(k => k.startsWith(prefix)).sort();
        const slice = matched.slice(offset, offset + limit);
        const nextOffset = offset + slice.length;
        const truncated = nextOffset < matched.length;
        return {
          objects: slice.map(key => ({ key, size: (objs.get(key).v && objs.get(key).v.length) || 1 })),
          truncated,
          ...(truncated ? { cursor: String(nextOffset) } : {})
        };
      },
      async delete(keys) {
        const arr = Array.isArray(keys) ? keys : [keys];
        deleteBatches.push(arr.length);
        arr.forEach(k => objs.delete(k));
      }
    };
  }

  it("Không tải cả cây stores/$id, bỏ qua backups/ & backupIndex/, ghi months/* trước manifest.json.gz sau cùng", async () => {
    const mock = createMockBackend({
      stores: {
        hni23: {
          roles: { uid_region: "region" },
          backups: { "2026-12-01": { payload: "x".repeat(50000) } },
          backupIndex: { "2026-12-01": { ts: 1 } },
          months: {
            "2026-11": { days: { "30": { payload: JSON.stringify({ vals: { erp: [100000] } }) } } },
            "2026-12": { days: { "1": { payload: JSON.stringify({ vals: { erp: [200000] } }) } } }
          }
        }
      }
    });
    const rtdbGets = [];
    const spyFetch = async (urlRaw, opts) => {
      const u = new URL(String(urlRaw));
      if (u.origin === "https://test-hni23-default-rtdb.firebaseio.com") {
        rtdbGets.push(`${u.pathname}${u.searchParams.get("shallow") ? "?shallow=true" : ""}`);
      }
      return mock.mockFetch(urlRaw, opts);
    };
    const bucket = makePaginatedBucket();
    const r = await gw.runScheduledBackup({}, makeEnv({ BACKUP_BUCKET: bucket, CRON_EOD_STORE_IDS: "hni23" }), { fetch: spyFetch, now: () => vnMs("03:05", "2026-12-01") });
    assert.equal(r.ok, true);
    assert.ok(!rtdbGets.includes("/stores/hni23.json"), "Cấm tải toàn bộ stores/hni23 không shallow");
    assert.ok(!rtdbGets.some(p => p.includes("/backups")), "Phải loại trừ nhánh backups/");
    assert.ok(!rtdbGets.some(p => p.includes("/backupIndex")), "Phải loại trừ nhánh backupIndex/");
    assert.ok(rtdbGets.includes("/stores/hni23.json?shallow=true"));
    assert.ok(rtdbGets.includes("/stores/hni23/months.json?shallow=true"));

    // Ghi months trước, manifest sau cùng
    assert.deepEqual(bucket.putOrder, [
      "hni23-backup/hni23/2026-12-01/months/2026-11.json.gz",
      "hni23-backup/hni23/2026-12-01/months/2026-12.json.gz",
      "hni23-backup/hni23/2026-12-01/manifest.json.gz"
    ]);
    const drill = r.processed.find(x => x.drill);
    assert.ok(drill && drill.ok && drill.months === 2 && drill.days === 2, JSON.stringify(drill));
  });

  it("Lỗi giữa chừng trước khi ghi manifest cho phép lượt Cron sau chạy lại hoàn tất", async () => {
    const mock = createMockBackend({
      stores: { hni23: { roles: { uid_region: "region" }, months: { "2026-12": { days: { "1": { payload: "{}" } } } } } }
    });
    const bucket = makePaginatedBucket();
    const origPut = bucket.put.bind(bucket);
    let failManifest = true;
    bucket.put = async (k, v, o) => {
      if (failManifest && k.endsWith("/manifest.json.gz")) throw new Error("R2 transient");
      return origPut(k, v, o);
    };
    const r1 = await gw.runScheduledBackup({}, makeEnv({ BACKUP_BUCKET: bucket, CRON_EOD_STORE_IDS: "hni23" }), { fetch: mock.mockFetch, now: () => vnMs("03:05") });
    assert.equal(r1.ok, false);
    assert.equal(await bucket.head("hni23-backup/hni23/2026-12-08/manifest.json.gz"), null);

    failManifest = false;
    const r2 = await gw.runScheduledBackup({}, makeEnv({ BACKUP_BUCKET: bucket, CRON_EOD_STORE_IDS: "hni23" }), { fetch: mock.mockFetch, now: () => vnMs("03:20") });
    assert.equal(r2.ok, true);
    assert.equal(r2.processed[0].ok, true);
  });

  it("verifyBackupRestorable tương thích cả chữ ký vị trí (bucket, prefix, dateKey) & object, cả legacy lẫn split", async () => {
    const bucket = makePaginatedBucket();
    const mData = { days: { "5": { payload: JSON.stringify({ vals: {} }) } } };
    await bucket.put("hni23-backup/hni23/2026-12-01/months/2026-12.json.gz", zlib.gzipSync(JSON.stringify({
      __hni23_backup_month: true, storeId: "hni23", monthKey: "2026-12", data: mData
    })));
    await bucket.put("hni23-backup/hni23/2026-12-01/manifest.json.gz", zlib.gzipSync(JSON.stringify({
      __hni23_backup: true, format: "split-v2", storeId: "hni23", months: [{ monthKey: "2026-12", key: "hni23-backup/hni23/2026-12-01/months/2026-12.json.gz" }], data: { roles: {} }
    })));

    // Legacy archive
    await bucket.put("hni23-backup/hni23/2026-11-01.json.gz", zlib.gzipSync(JSON.stringify({
      __hni23_backup: true, storeId: "hni23", data: { months: { "2026-11": mData } }
    })));

    const rSplitPos = await gw.verifyBackupRestorable(bucket, "hni23-backup/hni23", "2026-12-01");
    assert.equal(rSplitPos.ok, true, JSON.stringify(rSplitPos));
    assert.equal(rSplitPos.months, 1);
    assert.equal(rSplitPos.days, 1);

    const rLegacyPos = await gw.verifyBackupRestorable(bucket, "hni23-backup/hni23", "2026-11-01");
    assert.equal(rLegacyPos.ok, true, JSON.stringify(rLegacyPos));
    assert.equal(rLegacyPos.months, 1);

    const rLegacyObj = await gw.verifyBackupRestorable({ bucket, key: "hni23-backup/hni23/2026-11-01.json.gz", storeId: "hni23" });
    assert.equal(rLegacyObj.ok, true);

    // Thiếu tháng so với live -> báo lỗi
    const rMissingLive = await gw.verifyBackupRestorable(bucket, "hni23-backup/hni23", "2026-12-01", { live: { months: { "2026-12": true, "2026-11": true } } });
    assert.equal(rMissingLive.ok, false);
    assert.deepEqual(rMissingLive.missingMonths, ["2026-11"]);

    // Thiếu file tháng -> báo lỗi rõ
    bucket.objs.delete("hni23-backup/hni23/2026-12-01/months/2026-12.json.gz");
    const rMissingChunk = await gw.verifyBackupRestorable(bucket, "hni23-backup/hni23", "2026-12-01");
    assert.equal(rMissingChunk.ok, false);
    assert.match(rMissingChunk.error, /2026-12/);

    // File tháng thiếu cờ __hni23_backup_month: true nhưng sai storeId hoặc sai monthKey -> phải từ chối
    for (const targetGw of [gw, bundleGw]) {
      const b2 = makePaginatedBucket();
      await b2.put("hni23-backup/hni23/2026-12-01/manifest.json.gz", zlib.gzipSync(JSON.stringify({
        __hni23_backup: true,
        format: "split-v2",
        storeId: "hni23",
        months: [{ monthKey: "2026-12", key: "hni23-backup/hni23/2026-12-01/months/2026-12.json.gz" }],
        data: { roles: {} }
      })));
      await b2.put("hni23-backup/hni23/2026-12-01/months/2026-12.json.gz", zlib.gzipSync(JSON.stringify({
        storeId: "other_store",
        monthKey: "2026-12",
        data: mData
      })));
      const rWrongStoreUnflagged = await targetGw.verifyBackupRestorable(b2, "hni23-backup/hni23", "2026-12-01");
      assert.equal(rWrongStoreUnflagged.ok, false);
      assert.match(rWrongStoreUnflagged.error, /2026-12/);

      await b2.put("hni23-backup/hni23/2026-12-01/months/2026-12.json.gz", zlib.gzipSync(JSON.stringify({
        storeId: "other_store",
        days: mData.days
      })));
      const rWrongStoreObjCall = await targetGw.verifyBackupRestorable({
        bucket: b2,
        key: "hni23-backup/hni23/2026-12-01/manifest.json.gz",
        storeId: "hni23"
      });
      assert.equal(rWrongStoreObjCall.ok, false);
      assert.match(rWrongStoreObjCall.error, /2026-12/);

      // Payload tháng thô hợp lệ (không có storeId/monthKey/cờ) vẫn đọc được bình thường
      await b2.put("hni23-backup/hni23/2026-12-01/months/2026-12.json.gz", zlib.gzipSync(JSON.stringify(mData)));
      const rRawMonthOk = await targetGw.verifyBackupRestorable(b2, "hni23-backup/hni23", "2026-12-01");
      assert.equal(rRawMonthOk.ok, true, JSON.stringify(rRawMonthOk));
      assert.equal(rRawMonthOk.days, 1);
    }
  });

  it("Phân trang cursor khi xóa (>1000 object) và chia batch bucket.delete <= 1000", async () => {
    const oldKeys = [];
    for (let i = 0; i < 1050; i++) {
      oldKeys.push(`hni23-backup/hni23/2026-10-01/months/m_${String(i).padStart(4, "0")}.json.gz`);
    }
    oldKeys.push("hni23-backup/hni23/2026-10-01/manifest.json.gz");
    oldKeys.push("hni23-backup/hni23/2026-12-07/manifest.json.gz");
    const bucket = makePaginatedBucket(oldKeys);
    const mock = createMockBackend({ stores: { hni23: { roles: { a: 1 } } } });
    const r = await gw.runScheduledBackup({}, makeEnv({ BACKUP_BUCKET: bucket, CRON_EOD_STORE_IDS: "hni23" }), { fetch: mock.mockFetch, now: () => vnMs("03:05", "2026-12-08") });
    assert.equal(r.ok, true);
    assert.equal(r.processed[0].pruned, 1051);
    assert.ok(bucket.listCursors.length >= 2 && bucket.listCursors[0] === "" && bucket.listCursors[1] === "1000");
    assert.ok(bucket.deleteBatches.every(n => n <= 1000), JSON.stringify(bucket.deleteBatches));
    assert.deepEqual(bucket.deleteBatches, [1000, 51]);
    assert.ok(bucket.objs.has("hni23-backup/hni23/2026-12-07/manifest.json.gz"));
    assert.ok(bucket.objs.has("hni23-backup/hni23/2026-12-08/manifest.json.gz"));
  });
});

describe("M2 Feature #10: Phase 3.3 POST /api/auth/resolve-alias & Optional App Check", () => {
  it("resolve-alias: tra cứu p_/h_/plain, từ chối đầu vào xấu, cấm liệt kê root và giới hạn tần suất (isolate + RTDB CAS)", async () => {
    const pKey = "p_" + "a".repeat(40);
    const hKey = "h_" + "b".repeat(32);
    const mock = createMockBackend({
      stores: {
        hni23: {
          loginAlias: {
            [pKey]: { email: "NV.Hoa@hni23.local", at: 1 },
            [hKey]: { email: "nv.binh@hni23.local", at: 1 },
            "nv,linh": { email: "nv.linh@hni23.local", at: 1 },
            "bad_dom": { email: "attacker@gmail.com", at: 1 }
          }
        }
      }
    });
    const rtdbPaths = [];
    const f = async (urlRaw, opts) => {
      const u = new URL(String(urlRaw));
      if (u.origin === "https://test-hni23-default-rtdb.firebaseio.com") rtdbPaths.push(u.pathname);
      return mock.mockFetch(urlRaw, opts);
    };
    const deps = { fetch: f, now: () => 1700000000000 };
    const env = makeEnv({ ALIAS_RATE_LIMIT_MAX: "20", ALIAS_KEY_RATE_LIMIT_MAX: "10" });

    // Thành công cho p_*, h_*, plain (dấu ,)
    const rP = await gw.handleGatewayRequest(postJson("/api/auth/resolve-alias", { storeId: "hni23", aliasKey: pKey }), env, null, deps);
    assert.equal(rP.status, 200);
    assert.deepEqual(await rP.json(), { ok: true, email: "nv.hoa@hni23.local" });

    const rH = await gw.handleGatewayRequest(postJson("/api/auth/resolve-alias", { aliasKey: hKey }), env, null, deps);
    assert.deepEqual(await rH.json(), { ok: true, email: "nv.binh@hni23.local" });

    const rPlain = await gw.handleGatewayRequest(postJson("/api/auth/resolve-alias", { storeId: "hni23", aliasKey: "nv,linh" }), env, null, deps);
    assert.deepEqual(await rPlain.json(), { ok: true, email: "nv.linh@hni23.local" });

    // Không tồn tại hoặc sai domain -> ALIAS_NOT_FOUND
    const rMiss = await gw.handleGatewayRequest(postJson("/api/auth/resolve-alias", { storeId: "hni23", aliasKey: "khongco" }), env, null, deps);
    assert.equal(rMiss.status, 200);
    assert.deepEqual(await rMiss.json(), { ok: false, error: "ALIAS_NOT_FOUND" });

    const rBadDom = await gw.handleGatewayRequest(postJson("/api/auth/resolve-alias", { storeId: "hni23", aliasKey: "bad_dom" }), env, null, deps);
    assert.deepEqual(await rBadDom.json(), { ok: false, error: "ALIAS_NOT_FOUND" });

    // Đầu vào không hợp lệ -> 400
    assert.equal((await (await gw.handleGatewayRequest(postJson("/api/auth/resolve-alias", "{bad"), env, null, deps)).json()).error, "INVALID_JSON");
    assert.equal((await (await gw.handleGatewayRequest(postJson("/api/auth/resolve-alias", "[]"), env, null, deps)).json()).error, "INVALID_JSON");
    assert.equal((await (await gw.handleGatewayRequest(postJson("/api/auth/resolve-alias", { storeId: "   ", aliasKey: "nv_a" }), env, null, deps)).json()).error, "INVALID_STORE_ID");
    for (const bad of ["", "*", "../bad", "nv.linh", "ab", "p_" + "a".repeat(39), "h_" + "b".repeat(31), "p_!", "UPPER"]) {
      const rBad = await gw.handleGatewayRequest(postJson("/api/auth/resolve-alias", { storeId: "hni23", aliasKey: bad }), env, null, deps);
      assert.equal(rBad.status, 400, bad);
      assert.equal((await rBad.json()).error, "INVALID_ALIAS_KEY", bad);
    }
    assert.ok(!rtdbPaths.includes("/stores/hni23/loginAlias.json"), "Cấm đọc danh sách loginAlias");

    // Rate limit theo CF-Connecting-IP (flood shield trong isolate: không gọi RTDB khi vượt ngưỡng)
    const ipHdr = { "CF-Connecting-IP": "1.2.3.4" };
    const envTight = makeEnv({ ALIAS_RATE_LIMIT_MAX: "2", ALIAS_KEY_RATE_LIMIT_MAX: "10" });
    await gw.handleGatewayRequest(postJson("/api/auth/resolve-alias", { storeId: "hni23", aliasKey: "k_one" }, null, ipHdr), envTight, null, deps);
    await gw.handleGatewayRequest(postJson("/api/auth/resolve-alias", { storeId: "hni23", aliasKey: "k_two" }, null, ipHdr), envTight, null, deps);
    const rtdbBefore = rtdbPaths.length;
    const r429Iso = await gw.handleGatewayRequest(postJson("/api/auth/resolve-alias", { storeId: "hni23", aliasKey: "k_three" }, null, ipHdr), envTight, null, deps);
    assert.equal(r429Iso.status, 429);
    assert.equal((await r429Iso.json()).error, "RATE_LIMITED");
    assert.ok(Number(r429Iso.headers.get("Retry-After")) >= 1);
    assert.equal(rtdbPaths.length, rtdbBefore, "Isolate shield phải chặn ngay trước khi gọi RTDB");

    // Reset isolate cache -> Layer 2 RTDB CAS vẫn chặn IP đó qua shared DB
    gw.clearAliasRateCacheForTest();
    const r429Rtdb = await gw.handleGatewayRequest(postJson("/api/auth/resolve-alias", { storeId: "hni23", aliasKey: "k_four" }, null, ipHdr), envTight, null, deps);
    assert.equal(r429Rtdb.status, 429);

    // X-Forwarded-For fallback + concurrent RTDB CAS
    gw.clearAliasRateCacheForTest();
    const xffEnv = makeEnv({ ALIAS_RATE_LIMIT_MAX: "3", ALIAS_KEY_RATE_LIMIT_MAX: "10" });
    const xffBurst = await Promise.all(
      Array.from({ length: 5 }, (_, i) =>
        gw.handleGatewayRequest(postJson("/api/auth/resolve-alias", { storeId: "hni23", aliasKey: `ak_${i}` }, null, { "X-Forwarded-For": "9.8.7.6, 10.0.0.1" }), xffEnv, null, deps)
      )
    );
    assert.deepEqual(xffBurst.map(r => r.status).sort(), [200, 200, 200, 429, 429]);
  });

  it("Optional App Check: RSA-2048 JWKS verify, strict/soft/off/misconfigured, claims, cache rotation & exemptions", async () => {
    const kp1 = await crypto.subtle.generateKey(
      { name: "RSASSA-PKCS1-v1_5", modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: "SHA-256" },
      true,
      ["sign", "verify"]
    );
    const kp2 = await crypto.subtle.generateKey(
      { name: "RSASSA-PKCS1-v1_5", modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: "SHA-256" },
      true,
      ["sign", "verify"]
    );
    const jwk1 = { ...(await crypto.subtle.exportKey("jwk", kp1.publicKey)), kid: "key-1", use: "sig", alg: "RS256" };
    const jwk2 = { ...(await crypto.subtle.exportKey("jwk", kp2.publicKey)), kid: "key-2", use: "sig", alg: "RS256" };

    async function signAppCheck(kp, header, payload) {
      const enc = (o) => Buffer.from(JSON.stringify(o)).toString("base64url");
      const inp = `${enc(header)}.${enc(payload)}`;
      const sig = await crypto.subtle.sign({ name: "RSASSA-PKCS1-v1_5" }, kp.privateKey, new TextEncoder().encode(inp));
      return `${inp}.${Buffer.from(sig).toString("base64url")}`;
    }

    const projNum = "243356878311";
    const appId = "1:243356878311:web:34abcca20ac83879a96942";
    const nowSec = 1700000000;
    const basePayload = {
      iss: `https://firebaseappcheck.googleapis.com/${projNum}`,
      aud: [`projects/${projNum}`],
      sub: appId,
      iat: nowSec - 10,
      nbf: nowSec - 10,
      exp: nowSec + 300
    };

    const mock = createMockBackend({
      stores: {
        hni23: {
          roles: { uid_region: "region", uid_mgr: "manager", uid_staff: "staff" },
          loginAlias: { "nv,an": { email: "nv.an@hni23.local", at: 1 } },
          notifyBotHook: { secret: "hook_sec" },
          securityPublic: { payload: JSON.stringify({ gatewayCfg: { notifyEnabled: true, tgChatId: "-1" } }) },
          notifySecrets: { tgBotToken: "b", tgChatId: "-1" }
        }
      }
    });

    let activeJwks = [jwk1];
    let jwksFetchCount = 0;
    let jwksFail = false;
    const f = wrapFetch(mock.mockFetch, [
      ["https://firebaseappcheck.googleapis.com/v1/jwks", async () => {
        jwksFetchCount++;
        if (jwksFail) return new Response("err", { status: 503 });
        return new Response(JSON.stringify({ keys: activeJwks }), {
          status: 200,
          headers: { "Cache-Control": "public, max-age=3600" }
        });
      }]
    ]);
    let curNowMs = nowSec * 1000;
    const deps = { fetch: f, now: () => curNowMs };

    // 1. Khi chưa cấu hình hoặc APP_CHECK_ENFORCE="false" -> no-op
    const rNoop = await gw.handleGatewayRequest(postJson("/api/auth/resolve-alias", { storeId: "hni23", aliasKey: "nv,an" }), makeEnv(), null, deps);
    assert.equal(rNoop.status, 200);
    const rOff = await gw.handleGatewayRequest(
      postJson("/api/auth/resolve-alias", { storeId: "hni23", aliasKey: "nv,an" }),
      makeEnv({ FIREBASE_PROJECT_NUMBER: projNum, APP_CHECK_ENFORCE: "false" }),
      null,
      deps
    );
    assert.equal(rOff.status, 200);
    assert.equal(jwksFetchCount, 0);

    // 2. APP_CHECK_ENFORCE="true" nhưng thiếu FIREBASE_PROJECT_NUMBER -> 500 WORKER_MISCONFIGURED
    const rMisc = await gw.handleGatewayRequest(
      postJson("/api/auth/resolve-alias", { storeId: "hni23", aliasKey: "nv,an" }),
      makeEnv({ APP_CHECK_ENFORCE: "true" }),
      null,
      deps
    );
    assert.equal(rMisc.status, 500);
    assert.equal((await rMisc.json()).error, "WORKER_MISCONFIGURED");

    // 3. Strict mode + valid token trên tất cả 5 protected routes
    const envStrict = makeEnv({ FIREBASE_PROJECT_NUMBER: projNum, FIREBASE_APP_ID: appId });
    const goodTok = await signAppCheck(kp1, { alg: "RS256", typ: "JWT", kid: "key-1" }, basePayload);
    const rAlias = await gw.handleGatewayRequest(
      postJson("/api/auth/resolve-alias", { storeId: "hni23", aliasKey: "nv,an" }, null, { "X-Firebase-AppCheck": goodTok }),
      envStrict, null, deps
    );
    assert.equal(rAlias.status, 200);
    assert.equal(jwksFetchCount, 1);

    // Lần gọi tiếp dùng cache (jwksFetchCount vẫn là 1)
    const rNotify = await gw.handleGatewayRequest(
      postJson("/api/notify", { storeId: "hni23", text: "ok" }, TOK_MGR, { "X-Firebase-AppCheck": goodTok }),
      envStrict, null, deps
    );
    assert.equal(rNotify.status, 200);
    const rCreate = await gw.handleGatewayRequest(
      postJson("/api/admin/create-user", { storeId: "hni23", email: "ac@hni23.local", password: "Password1" }, TOK_REGION, { "X-Firebase-AppCheck": goodTok }),
      envStrict, null, deps
    );
    assert.equal(rCreate.status, 200);
    const rReset = await gw.handleGatewayRequest(
      postJson("/api/admin/reset-password", { storeId: "hni23", uid: "uid_staff", newPassword: "Password2" }, TOK_REGION, { "X-Firebase-AppCheck": goodTok }),
      envStrict, null, deps
    );
    assert.equal(rReset.status, 200);
    const rTgSetup = await gw.handleGatewayRequest(
      postJson("/api/admin/telegram-webhook", { storeId: "hni23" }, TOK_MGR, { "X-Firebase-AppCheck": goodTok }),
      envStrict, null, deps
    );
    assert.equal(rTgSetup.status, 200);
    assert.equal(jwksFetchCount, 1, "JWKS phải được cache giữa các request");

    // 4. Miễn trừ /api/health, OPTIONS, và Telegram webhook
    assert.equal((await gw.handleGatewayRequest(new Request("https://gw.example/api/health"), envStrict, null, deps)).status, 200);
    assert.equal((await gw.handleGatewayRequest(new Request("https://gw.example/api/notify", { method: "OPTIONS" }), envStrict, null, deps)).status, 204);
    assert.equal((await gw.handleGatewayRequest(
      postJson("/api/telegram/webhook/hni23", { message: { text: "hi", chat: { id: -1 } } }, null, { "X-Telegram-Bot-Api-Secret-Token": mock.db.stores.hni23.notifyBotHook.secret }),
      envStrict, null, deps
    )).status, 200);

    // 5. Các token sai đều trả 401 INVALID_APP_CHECK
    const badTokens = [
      "",
      "not-a-jwt",
      "a.b",
      await signAppCheck(kp1, { alg: "HS256", typ: "JWT", kid: "key-1" }, basePayload),
      await signAppCheck(kp1, { alg: "RS256", typ: "JWT", kid: "key-1" }, { ...basePayload, iss: "https://evil.example" }),
      await signAppCheck(kp1, { alg: "RS256", typ: "JWT", kid: "key-1" }, { ...basePayload, aud: "projects/999" }),
      await signAppCheck(kp1, { alg: "RS256", typ: "JWT", kid: "key-1" }, { ...basePayload, sub: "" }),
      await signAppCheck(kp1, { alg: "RS256", typ: "JWT", kid: "key-1" }, { ...basePayload, sub: "wrong-app-id" }),
      await signAppCheck(kp1, { alg: "RS256", typ: "JWT", kid: "key-1" }, { ...basePayload, exp: nowSec - 1 }),
      await signAppCheck(kp1, { alg: "RS256", typ: "JWT", kid: "key-1" }, { ...basePayload, nbf: nowSec + 10 }),
      await signAppCheck(kp2, { alg: "RS256", typ: "JWT", kid: "key-1" }, basePayload) // sai chữ ký
    ];
    for (const bt of badTokens) {
      const hdrs = bt ? { "X-Firebase-AppCheck": bt } : {};
      const rBad = await gw.handleGatewayRequest(postJson("/api/auth/resolve-alias", { storeId: "hni23", aliasKey: "nv,an" }, null, hdrs), envStrict, null, deps);
      assert.equal(rBad.status, 401);
      assert.equal((await rBad.json()).error, "INVALID_APP_CHECK");
    }

    // 6. Soft mode: không có header -> qua; header sai -> 401
    const envSoft = makeEnv({ FIREBASE_PROJECT_NUMBER: projNum, APP_CHECK_ENFORCE: "soft" });
    assert.equal((await gw.handleGatewayRequest(postJson("/api/auth/resolve-alias", { storeId: "hni23", aliasKey: "nv,an" }), envSoft, null, deps)).status, 200);
    assert.equal((await gw.handleGatewayRequest(postJson("/api/auth/resolve-alias", { storeId: "hni23", aliasKey: "nv,an" }, null, { "X-Firebase-AppCheck": "bad.jwt.tok" }), envSoft, null, deps)).status, 401);

    // 7. Key rotation & cooldown chống DoS kid lạ
    const unknownTok = await signAppCheck(kp2, { alg: "RS256", typ: "JWT", kid: "key-2" }, basePayload);
    // Chưa hết cooldown 60s -> KHÔNG fetch lại JWKS
    const rEarlyRot = await gw.handleGatewayRequest(postJson("/api/auth/resolve-alias", { storeId: "hni23", aliasKey: "nv,an" }, null, { "X-Firebase-AppCheck": unknownTok }), envStrict, null, deps);
    assert.equal(rEarlyRot.status, 401);
    assert.equal(jwksFetchCount, 1);

    // Sau 61s + key-2 xuất hiện trên JWKS -> tự refresh & hợp lệ
    curNowMs += 61000;
    activeJwks = [jwk1, jwk2];
    const rRot = await gw.handleGatewayRequest(postJson("/api/auth/resolve-alias", { storeId: "hni23", aliasKey: "nv,an" }, null, { "X-Firebase-AppCheck": unknownTok }), envStrict, null, deps);
    assert.equal(rRot.status, 200);
    assert.equal(jwksFetchCount, 2);

    // 8. JWKS endpoint lỗi khi chưa có cache -> 503 APP_CHECK_UNAVAILABLE
    gw.clearAppCheckCacheForTest();
    jwksFail = true;
    const rDown = await gw.handleGatewayRequest(postJson("/api/auth/resolve-alias", { storeId: "hni23", aliasKey: "nv,an" }, null, { "X-Firebase-AppCheck": goodTok }), envStrict, null, deps);
    assert.equal(rDown.status, 503);
    assert.equal((await rDown.json()).error, "APP_CHECK_UNAVAILABLE");
  });
});

describe("M2 Parity: worker/src/index.js khớp worker/hni23-gateway.js", () => {
  it("worker/hni23-gateway.js khớp bundle-worker.mjs và có cùng exports + hành vi sống", async () => {
    const root = path.resolve(__dirname, "..");
    const bundledActual = fs.readFileSync(path.join(root, "worker/hni23-gateway.js"), "utf8");
    const bundledExpected = execFileSync(process.execPath, [path.join(root, "tools/minify/bundle-worker.mjs")], { cwd: root, encoding: "utf8" });
    assert.equal(bundledActual, bundledExpected, "worker/hni23-gateway.js phải khớp hoàn toàn kết quả node tools/minify/bundle-worker.mjs");
    const checkOut = execFileSync(process.execPath, [path.join(root, "tools/minify/bundle-worker.mjs"), "--check"], { cwd: root, encoding: "utf8" });
    assert.equal(checkOut.trim(), "worker/hni23-gateway.js khớp với worker/src/");
    assert.deepEqual(Object.keys(bundleGw).sort(), Object.keys(gw).sort(), "Exports giữa src và bundle phải giống hệt nhau");

    const rHealth = await bundleGw.handleGatewayRequest(new Request("https://gw.example/api/health"), makeEnv({ FIREBASE_PROJECT_NUMBER: "243356878311" }), null, { now: () => FIXED_NOW_MS });
    assert.equal(rHealth.status, 200);
    const hj = await rHealth.json();
    assert.equal(hj.version, require("./helpers/src-files.js").readAppVersion(root));
    assert.equal(hj.hasAppCheck, true);

    const mock = createMockBackend({ stores: { hni23: { loginAlias: { "nv,test": { email: "nv.test@hni23.local", at: 1 } } } } });
    const rAlias = await bundleGw.handleGatewayRequest(
      postJson("/api/auth/resolve-alias", { storeId: "hni23", aliasKey: "nv,test" }),
      makeEnv(),
      null,
      { fetch: mock.mockFetch, now: () => 1700000000000 }
    );
    assert.equal(rAlias.status, 200);
    assert.deepEqual(await rAlias.json(), { ok: true, email: "nv.test@hni23.local" });
  });
});

describe("Audit Remediation: Worker security, backup, mergeCronDay, token cache & webhook rollback", () => {
  it("resolve-alias V23.0: loginKey dò cả 3 kiểu khóa trong 1 yêu cầu, h_ do Gateway tự băm, giới hạn tần suất theo tên đăng nhập", async () => {
    const { createHash } = require("node:crypto");
    const hOf = (u) => "h_" + createHash("sha256").update(`hni23_alias_v1|HNI23|${u}`).digest("hex").slice(0, 32);
    const p = (c) => "p_" + c.repeat(40);
    const mock = createMockBackend({ stores: { hni23: { loginAlias: {
      [p("a")]: { email: "nv.an.t1@hni23.local", at: 1 },
      [hOf("nv,an")]: { email: "an.cu@hni23.local", at: 1 },
      [hOf("nv,hoa")]: { email: "hoa.t1@hni23.local", at: 1 },
      "nv,linh": { email: "linh.t1@hni23.local", at: 1 }
    } } } });
    const deps = { fetch: mock.mockFetch, now: () => 1700000000000 };
    const env = makeEnv({ ALIAS_RATE_LIMIT_MAX: "50", ALIAS_KEY_RATE_LIMIT_MAX: "3" });
    const call = async (aliasKey, loginKey) => {
      const r = await gw.handleGatewayRequest(postJson("/api/auth/resolve-alias", { storeId: "hni23", aliasKey, loginKey }), env, null, deps);
      return { status: r.status, body: await r.json() };
    };
    assert.deepEqual((await call(p("a"), "nv,an")).body, { ok: true, email: "nv.an.t1@hni23.local", aliasKey: p("a"), all: true }, "khóa p_ được ưu tiên");
    assert.deepEqual((await call(p("b"), "nv,hoa")).body, { ok: true, email: "hoa.t1@hni23.local", aliasKey: hOf("nv,hoa"), all: true });
    assert.deepEqual((await call(p("b"), "nv,linh")).body, { ok: true, email: "linh.t1@hni23.local", aliasKey: "nv,linh", all: true });
    assert.deepEqual((await call(p("b"), "khong,co")).body, { ok: false, error: "ALIAS_NOT_FOUND", all: true });
    for (const bad of ["../roles", "a", ["nv,an"], 5]) assert.equal((await call(p("b"), bad)).status, 400, String(bad));
    // đổi khóa p_ liên tục vẫn bị chặn theo tên đăng nhập
    await call(p("c"), "nv,linh"); await call(p("d"), "nv,linh");
    assert.equal((await call(p("e"), "nv,linh")).status, 429);
  });

  it("resolve-alias V23.1: khóa p_ của tên khác với loginKey coi như không có", async () => {
    const pk = "p_" + "a".repeat(40);
    const mock = createMockBackend({ stores: { hni23: { loginAlias: { [pk]: { email: "nv.an.t1@hni23.local", at: 1 } } } } });
    const deps = { fetch: mock.mockFetch, now: () => 1700000000000 };
    const r = await gw.handleGatewayRequest(postJson("/api/auth/resolve-alias", { storeId: "hni23", aliasKey: pk, loginKey: "nv,khac" }), makeEnv(), null, deps);
    assert.deepEqual(await r.json(), { ok: false, error: "ALIAS_NOT_FOUND", all: true });
  });

  it("resolve-alias V23.1: khóa p_ gửi không kèm tên đăng nhập dùng chung 1 giới hạn, đổi khóa hay đổi IP không né được", async () => {
    const mock = createMockBackend({ stores: { hni23: { loginAlias: { "nv,an": { email: "nv.an.t1@hni23.local", at: 1 } } } } });
    const deps = { fetch: mock.mockFetch, now: () => 1700000000000 };
    const env = makeEnv({ ALIAS_RATE_LIMIT_MAX: "50", ALIAS_KEY_RATE_LIMIT_MAX: "3" });
    const statuses = [];
    for (const c of ["1", "2", "3", "4"]) {
      const r = await gw.handleGatewayRequest(postJson("/api/auth/resolve-alias", { storeId: "hni23", aliasKey: "p_" + c.repeat(40) }, null, { "CF-Connecting-IP": `20.0.0.${c}` }), env, null, deps);
      statuses.push(r.status);
    }
    assert.deepEqual(statuses, [200, 200, 200, 429]);
  });

  it("resolve-alias: chặn bypass rate-limit theo storeId giả, kiểm tra ALLOWED_STORE_IDS & không tạo aliasRate rác trên RTDB", async () => {
    const mock = createMockBackend({
      stores: {
        hni23: { loginAlias: { "nv,an": { email: "nv.an@hni23.local", at: 1 } } },
        hni24: { roles: { u1: "region" }, loginAlias: { "nv,binh": { email: "nv.binh@hni23.local", at: 1 } } }
      }
    });
    const deps = { fetch: mock.mockFetch, now: () => 1700000000000 };
    const envTight = makeEnv({ ALIAS_RATE_LIMIT_MAX: "2", ALIAS_KEY_RATE_LIMIT_MAX: "10" });
    const hdrs = { "CF-Connecting-IP": "11.22.33.44" };

    // 1. storeId chưa khởi tạo trên RTDB trả 404 và KHÔNG ghi aliasRate
    const rFake1 = await gw.handleGatewayRequest(postJson("/api/auth/resolve-alias", { storeId: "fake_store_1", aliasKey: "nv,an" }, null, hdrs), envTight, null, deps);
    assert.equal(rFake1.status, 404);
    assert.equal((await rFake1.json()).error, "STORE_NOT_FOUND");
    assert.equal(mock.db.stores.fake_store_1, undefined, "Không được tạo nhánh aliasRate dưới store giả");

    const rFake2 = await gw.handleGatewayRequest(postJson("/api/auth/resolve-alias", { storeId: "fake_store_2", aliasKey: "nv,an" }, null, hdrs), envTight, null, deps);
    assert.equal(rFake2.status, 404);
    assert.equal(mock.db.stores.fake_store_2, undefined);

    // 2. IP đã hết hạn mức toàn cục qua các storeId giả -> request kế tiếp vào store thật bị chặn 429 ngay trong isolate
    const rBlocked = await gw.handleGatewayRequest(postJson("/api/auth/resolve-alias", { storeId: "hni23", aliasKey: "nv,an" }, null, hdrs), envTight, null, deps);
    assert.equal(rBlocked.status, 429);
    assert.equal((await rBlocked.json()).error, "RATE_LIMITED");

    // 3. ALLOWED_STORE_IDS: cho phép store hợp lệ và từ chối store ngoài danh sách bằng 403 không ghi RTDB
    const envAllow = makeEnv({ ALLOWED_STORE_IDS: "hni23,hni24", ALIAS_RATE_LIMIT_MAX: "10" });
    const rAllowOk = await gw.handleGatewayRequest(postJson("/api/auth/resolve-alias", { storeId: "hni24", aliasKey: "nv,binh" }, null, { "CF-Connecting-IP": "55.66.77.88" }), envAllow, null, deps);
    assert.equal(rAllowOk.status, 200);
    assert.deepEqual(await rAllowOk.json(), { ok: true, email: "nv.binh@hni23.local" });

    const rAllowDeny = await gw.handleGatewayRequest(postJson("/api/auth/resolve-alias", { storeId: "other_store", aliasKey: "nv,an" }, null, { "CF-Connecting-IP": "55.66.77.88" }), envAllow, null, deps);
    assert.equal(rAllowDeny.status, 403);
    assert.equal((await rAllowDeny.json()).error, "STORE_NOT_ALLOWED");
    assert.equal(mock.db.stores.other_store, undefined);
  });

  it("resolve-alias: chống cháy bộ đếm bất đối xứng (isolate & RTDB) và dùng shard 64-bit", async () => {
    const mock = createMockBackend({
      stores: { hni23: { loginAlias: { "nv,hot": { email: "nv.hot@hni23.local", at: 1 } } } }
    });
    const deps = { fetch: mock.mockFetch, now: () => 1700000000000 };
    const env = makeEnv({ ALIAS_RATE_LIMIT_MAX: "2", ALIAS_KEY_RATE_LIMIT_MAX: "1" });

    // IP A dùng hết hạn mức của aliasKey "nv,hot" (max=1)
    const rFirst = await gw.handleGatewayRequest(postJson("/api/auth/resolve-alias", { storeId: "hni23", aliasKey: "nv,hot" }, null, { "CF-Connecting-IP": "1.1.1.1" }), env, null, deps);
    assert.equal(rFirst.status, 200);

    // Shard RTDB phải dùng 16 ký tự hex (64-bit), không dùng số thập phân 12-bit
    const shardKeys = Object.keys(mock.db.stores.hni23.aliasRate || {});
    assert.ok(shardKeys.some(k => /^ip_[0-9a-f]{16}$/.test(k)), JSON.stringify(shardKeys));
    assert.ok(shardKeys.some(k => /^ak_[0-9a-f]{16}$/.test(k)), JSON.stringify(shardKeys));

    // IP B (mới tinh) gọi đúng "nv,hot" đang cạn trong isolate -> bị 429 nhưng KHÔNG bị đốt quota IP của IP B
    const rHotFromB = await gw.handleGatewayRequest(postJson("/api/auth/resolve-alias", { storeId: "hni23", aliasKey: "nv,hot" }, null, { "CF-Connecting-IP": "2.2.2.2" }), env, null, deps);
    assert.equal(rHotFromB.status, 429);

    // Xóa cache isolate để test lớp RTDB CAS: IP C gọi "nv,hot" (đã cạn trên RTDB) -> bị 429 và KHÔNG tạo shard ip mới cho IP C
    gw.clearAliasRateCacheForTest();
    const shardsBeforeC = Object.keys(mock.db.stores.hni23.aliasRate).length;
    const rHotFromC = await gw.handleGatewayRequest(postJson("/api/auth/resolve-alias", { storeId: "hni23", aliasKey: "nv,hot" }, null, { "CF-Connecting-IP": "9.9.9.9" }), env, null, deps);
    assert.equal(rHotFromC.status, 429);
    assert.equal(Object.keys(mock.db.stores.hni23.aliasRate).length, shardsBeforeC, "Request bị 429 do ak cạn không được ghi shard ip mới");

    // IP B vẫn đủ trọn vẹn 2 lượt hợp lệ cho các alias khác (isolate IP B chưa bị đốt ở bước trên)
    const rB1 = await gw.handleGatewayRequest(postJson("/api/auth/resolve-alias", { storeId: "hni23", aliasKey: "nv,b1" }, null, { "CF-Connecting-IP": "2.2.2.2" }), env, null, deps);
    const rB2 = await gw.handleGatewayRequest(postJson("/api/auth/resolve-alias", { storeId: "hni23", aliasKey: "nv,b2" }, null, { "CF-Connecting-IP": "2.2.2.2" }), env, null, deps);
    assert.equal(rB1.status, 200);
    assert.equal(rB2.status, 200);
  });

  it("APP_CHECK_ENFORCE='off' / 'no' / 'disabled' tắt App Check hoàn toàn dù có FIREBASE_PROJECT_NUMBER", async () => {
    const mock = createMockBackend({ stores: { hni23: { loginAlias: { "nv,an": { email: "nv.an@hni23.local", at: 1 } } } } });
    const deps = { fetch: mock.mockFetch, now: () => 1700000000000 };
    for (const val of ["off", "no", "disabled", "OFF"]) {
      const envOff = makeEnv({ FIREBASE_PROJECT_NUMBER: "243356878311", APP_CHECK_ENFORCE: val });
      assert.equal(gw.isAppCheckEnabled(envOff), false, val);
      const rHealth = await gw.handleGatewayRequest(new Request("https://gw.example/api/health"), envOff, null, deps);
      assert.equal((await rHealth.json()).hasAppCheck, false, val);
      const rAlias = await gw.handleGatewayRequest(postJson("/api/auth/resolve-alias", { storeId: "hni23", aliasKey: "nv,an" }), envOff, null, deps);
      assert.equal(rAlias.status, 200, val);
    }
  });

  it("mergeCronDay không cho dayStaff cũ hơn days/<dk> ghi đè khi slotMergedAt chưa đặt", () => {
    const merged = gw.mergeCronDay(
      {
        payload: JSON.stringify({
          vals: { erp: [1000000], bank: [0] },
          staffConfirms: [null]
        }),
        updatedAt: 5000
      },
      {
        "0": {
          payload: JSON.stringify({ vals: { bank: 500000 }, staffNote: "Nháp cũ", staffConfirm: null }),
          updatedAt: 2000
        }
      }
    );
    assert.equal(merged.vals.erp[0], 1000000);
    assert.equal(merged.vals.bank[0], 0, "dayStaff cũ (2000 < 5000) không được đè ngày mới hơn dù chưa có slotMergedAt");
    assert.equal(merged.staffNotes[0], "");

    // Khi dayStaff mới hơn hoặc bằng dayUpdatedAt (hoặc dayUpdatedAt = 0) thì vẫn gộp bình thường
    const mergedNewer = gw.mergeCronDay(
      { payload: JSON.stringify({ vals: { erp: [1000000] }, staffConfirms: [null] }), updatedAt: 5000 },
      { "0": { payload: JSON.stringify({ vals: { erp: 1000000, cuoc: 250000 }, staffNote: "Mới hơn" }), updatedAt: 6000 } }
    );
    assert.equal(mergedNewer.vals.cuoc[0], 250000);
    assert.equal(mergedNewer.staffNotes[0], "Mới hơn");
  });

  it("getGoogleAccessToken không va chạm cache khi 2 private key có 24 ký tự cuối giống nhau", async () => {
    const kpA = crypto.generateKeyPairSync("rsa", {
      modulusLength: 2048,
      privateKeyEncoding: { type: "pkcs8", format: "pem" },
      publicKeyEncoding: { type: "spki", format: "pem" }
    });
    const kpB = crypto.generateKeyPairSync("rsa", {
      modulusLength: 2048,
      privateKeyEncoding: { type: "pkcs8", format: "pem" },
      publicKeyEncoding: { type: "spki", format: "pem" }
    });
    assert.equal(kpA.privateKey.slice(-24), kpB.privateKey.slice(-24));

    for (const targetGw of [gw, bundleGw]) {
      targetGw.clearTokenCacheForTest();
      let oauthCalls = 0;
      const deps = {
        fetch: async (url) => {
          if (String(url).includes("oauth2.googleapis.com")) {
            oauthCalls++;
            return new Response(JSON.stringify({ access_token: `tok_${oauthCalls}`, expires_in: 3600 }), { status: 200 });
          }
          return new Response("{}", { status: 404 });
        },
        now: () => 1700000000000
      };
      const t1 = await targetGw.getGoogleAccessToken(makeEnv({ FIREBASE_PRIVATE_KEY: kpA.privateKey }), deps);
      const t2 = await targetGw.getGoogleAccessToken(makeEnv({ FIREBASE_PRIVATE_KEY: kpB.privateKey }), deps);
      assert.equal(oauthCalls, 2);
      assert.notEqual(t1, t2);
    }
  });

  it("R2 backup: loại aliasRate, verifyBackupRestorable hỗ trợ manifest string entries, và drill retry khi Telegram lỗi", async () => {
    const vnMs = (hhmm, date = "2026-12-01") => Date.parse(`${date}T${hhmm}:00+07:00`);
    const objs = new Map();
    const bucket = {
      async head(k) { return objs.has(k) ? { key: k } : null; },
      async get(k) {
        const v = objs.get(k);
        return v ? { arrayBuffer: async () => Uint8Array.from(v).buffer } : null;
      },
      async put(k, v) { objs.set(k, v); return { key: k }; },
      async list(o) {
        const prefix = (o && o.prefix) || "";
        return { objects: [...objs.keys()].filter(k => k.startsWith(prefix)).sort().map(key => ({ key, size: objs.get(key).length })), truncated: false };
      },
      async delete(keys) { (Array.isArray(keys) ? keys : [keys]).forEach(k => objs.delete(k)); }
    };

    const mock = createMockBackend({
      stores: {
        hni23: {
          roles: { uid_region: "region" },
          aliasRate: { ip_0000000000000001: { windowStart: 1, count: 99 } },
          securityPublic: { payload: JSON.stringify({ gatewayCfg: { notifyEnabled: true, tgChatId: "-1001", storeName: "HNI23" } }) },
          notifySecrets: { tgBotToken: "bot_drill", tgChatId: "-1001" },
          months: { "2026-12": { days: { "1": { payload: JSON.stringify({ vals: { erp: [100000] } }) } } } }
        }
      }
    });
    let tgFail = true;
    mock.tgResponder = () => (tgFail ? { ok: false, description: "Telegram down" } : null);
    const env = makeEnv({ BACKUP_BUCKET: bucket, CRON_EOD_STORE_IDS: "hni23" });

    // 1. Lần chạy 03:05: Telegram lỗi -> KHÔNG ghi ok:true vào notifySent để lượt sau gửi lại; aliasRate bị loại khỏi manifest
    const r1 = await gw.runScheduledBackup({}, env, { fetch: mock.mockFetch, now: () => vnMs("03:05") });
    assert.equal(r1.ok, true);
    assert.equal((mock.db.stores.hni23.notifySent || {}).r2_drill_2026_12, undefined);
    const man = JSON.parse(zlib.gunzipSync(Buffer.from(objs.get("hni23-backup/hni23/2026-12-01/manifest.json.gz"))).toString("utf8"));
    assert.equal(man.data.aliasRate, undefined);
    assert.ok(man.excludedKeys.includes("aliasRate"));

    // 2. Lần chạy 03:20: Telegram hồi phục -> gửi được thông báo drill và ghi notifySent
    tgFail = false;
    const r2 = await gw.runScheduledBackup({}, env, { fetch: mock.mockFetch, now: () => vnMs("03:20") });
    assert.equal(r2.ok, true);
    assert.equal(mock.db.stores.hni23.notifySent.r2_drill_2026_12.ok, true);
    assert.equal(mock.tgCalls.length, 2);

    // 3. verifyBackupRestorable({ bucket, key }) khi manifest.months là mảng chuỗi ["2026-12"]
    objs.set("custom-prefix/hni23/2026-12-01/months/2026-12.json.gz", objs.get("hni23-backup/hni23/2026-12-01/months/2026-12.json.gz"));
    objs.set("custom-prefix/hni23/2026-12-01/manifest.json.gz", zlib.gzipSync(JSON.stringify({
      __hni23_backup: true,
      format: "split-v2",
      storeId: "hni23",
      months: ["2026-12"],
      data: { roles: {} }
    })));
    const rStr = await gw.verifyBackupRestorable({ bucket, key: "custom-prefix/hni23/2026-12-01/manifest.json.gz" });
    assert.equal(rStr.ok, true, JSON.stringify(rStr));
    assert.equal(rStr.months, 1);
    assert.equal(rStr.days, 1);
  });

  it("handleTelegramWebhookSetup giữ nguyên secret cũ khi Telegram setWebhook thất bại", async () => {
    const mock = createMockBackend({
      stores: {
        hni23: {
          roles: { uid_mgr: "manager" },
          notifySecrets: { tgBotToken: "bot_wh", tgChatId: "-1001" },
          notifyBotHook: { secret: "old_working_secret", url: "https://old.example" }
        }
      }
    });
    mock.tgResponder = (method) => (method === "setWebhook" ? { ok: false, description: "Bad webhook URL" } : null);
    const rFail = await gw.handleGatewayRequest(
      postJson("/api/admin/telegram-webhook", { storeId: "hni23" }, TOK_MGR),
      makeEnv(),
      null,
      { fetch: mock.mockFetch, now: () => 1700000000000 }
    );
    assert.equal(rFail.status, 502);
    assert.equal(mock.db.stores.hni23.notifyBotHook.secret, "old_working_secret");

    // Nếu trước đó chưa có notifyBotHook và setWebhook lỗi -> không để lại secret mồ côi
    delete mock.db.stores.hni23.notifyBotHook;
    const rFailEmpty = await gw.handleGatewayRequest(
      postJson("/api/admin/telegram-webhook", { storeId: "hni23" }, TOK_MGR),
      makeEnv(),
      null,
      { fetch: mock.mockFetch, now: () => 1700000000000 }
    );
    assert.equal(rFailEmpty.status, 502);
    assert.equal(mock.db.stores.hni23.notifyBotHook, undefined);
  });
});

describe("Tier-5 Loop-2: mergeCronDay slot chưa gộp, resolve-alias không đốt quota IP oan, drill không im lặng khi securityPublic lỗi", () => {
  it("mergeCronDay áp ca NV chưa gộp (slotMergedAt=0) vào slot trống dù Quản lý sửa ngày sau đó, vẫn bảo vệ slot đã có số Quản lý", () => {
    for (const [label, targetGw] of [["src", gw], ["bundle", bundleGw]]) {
      // Quản lý nhập ERP cho NV 0 lúc 5000 (slotMergedAt["0"]=5000); slot 1 chưa từng được Quản lý gộp -> trống trên days/<dk>.
      const merged = targetGw.mergeCronDay(
        {
          payload: JSON.stringify({
            vals: { erp: [1500000, 0], bank: [0, 0] },
            staffConfirms: [null, null],
            note: "QL sửa ghi chú",
            slotMergedAt: { "0": 5000 }
          }),
          updatedAt: 5000
        },
        {
          "1": {
            payload: JSON.stringify({ vals: { bank: 200000 }, staffNote: "Ca 1", staffShift: "ca1", staffConfirm: { ts: 2000, nop: 200000, diff: 0 } }),
            updatedAt: 2000
          }
        }
      );
      assert.equal(merged.vals.bank[1], 200000, `${label}: ca NV 1 chưa gộp không được bị bỏ`);
      assert.equal(merged.staffConfirms[1].ts, 2000, label); // V24.1: xác nhận đi qua bộ làm sạch của app (bỏ diff = 0 và các trường app không dùng)
      assert.equal(Number(merged.staffConfirms[1].diff) || 0, 0, label);
      assert.equal(merged.staffNotes[1], "Ca 1", label);
      assert.equal(merged.staffShifts[1], "ca1", label);
      assert.equal(merged.vals.erp[0], 1500000, `${label}: slot 0 của Quản lý giữ nguyên`);

      // Slot đã có số Quản lý (slotMergedAt chưa đặt) + dayStaff cũ hơn ngày -> vẫn KHÔNG đè.
      const guarded = targetGw.mergeCronDay(
        { payload: JSON.stringify({ vals: { erp: [1500000] }, staffConfirms: [null] }), updatedAt: 5000 },
        { "0": { payload: JSON.stringify({ vals: { erp: 100000, bank: 50000 }, staffNote: "Nháp cũ" }), updatedAt: 1000 } }
      );
      assert.equal(guarded.vals.erp[0], 1500000, label);
      assert.equal(guarded.vals.bank ? guarded.vals.bank[0] : 0, 0, label);
      assert.equal(guarded.staffNotes[0], "", label);

      // Chỉ có ghi chú / xác nhận / chi tiết thẻ Quản lý trên slot cũng tính là dữ liệu Quản lý.
      const guardedNote = targetGw.mergeCronDay(
        { payload: JSON.stringify({ vals: {}, staffNotes: ["QL ghi"], staffConfirms: [null] }), updatedAt: 5000 },
        { "0": { payload: JSON.stringify({ vals: { bank: 50000 }, staffNote: "Nháp cũ" }), updatedAt: 1000 } }
      );
      assert.equal(guardedNote.staffNotes[0], "QL ghi", label);
      const guardedCard = targetGw.mergeCronDay(
        { payload: JSON.stringify({ vals: {}, cardItems: [{ id: "c1", staffIdx: 0, amount: 100000 }], staffConfirms: [null] }), updatedAt: 5000 },
        { "0": { payload: JSON.stringify({ vals: { bank: 50000 }, staffNote: "Nháp cũ" }), updatedAt: 1000 } }
      );
      assert.equal(guardedCard.vals.bank ? guardedCard.vals.bank[0] : 0, 0, label);
      assert.equal(guardedCard.staffNotes[0], "", label);

      // cardItems có staffIdx rỗng / null / false không được chặn nhầm slot 0 chưa gộp
      const badCardIdx = targetGw.mergeCronDay(
        {
          payload: JSON.stringify({
            vals: {},
            cardItems: [
              { id: "bad1", staffIdx: null, amount: 100000 },
              { id: "bad2", staffIdx: "", amount: 100000 },
              { id: "bad3", staffIdx: false, amount: 100000 }
            ],
            staffConfirms: [null]
          }),
          updatedAt: 5000
        },
        { "0": { payload: JSON.stringify({ vals: { bank: 220000 }, staffNote: "Ca 0" }), updatedAt: 1000 } }
      );
      assert.equal(badCardIdx.vals.bank[0], 220000, label);
      assert.equal(badCardIdx.staffNotes[0], "Ca 0", label);
    }
  });

  it("resolve-alias: 429 do aliasKey cạn trên RTDB (isolate lạnh) không đốt quota IP của người gọi", async () => {
    for (const [label, targetGw] of [["src", gw], ["bundle", bundleGw]]) {
      targetGw.clearAliasRateCacheForTest();
      const mock = createMockBackend({
        stores: { hni23: { loginAlias: { "nv,hot": { email: "nv.hot@hni23.local", at: 1 }, "nv,c1": { email: "nv.c1@hni23.local", at: 1 } } } }
      });
      let rtdbCalls = 0;
      const deps = {
        fetch: async (u, o) => {
          if (String(u).includes("firebaseio.com")) rtdbCalls++;
          return mock.mockFetch(u, o);
        },
        now: () => 1700000000000
      };
      const env = makeEnv({ ALIAS_RATE_LIMIT_MAX: "2", ALIAS_KEY_RATE_LIMIT_MAX: "1" });
      const call = (ak, ip) => targetGw.handleGatewayRequest(postJson("/api/auth/resolve-alias", { storeId: "hni23", aliasKey: ak }, null, { "CF-Connecting-IP": ip }), env, null, deps);

      assert.equal((await call("nv,hot", "1.1.1.1")).status, 200, label);
      // Isolate/PoP lạnh: không còn cache isolate, chỉ RTDB biết "nv,hot" đã cạn.
      targetGw.clearAliasRateCacheForTest();
      assert.equal((await call("nv,hot", "9.9.9.9")).status, 429, label);
      // IP 9.9.9.9 vẫn được đủ 2 lượt hợp lệ (maxPerIp=2).
      assert.equal((await call("nv,c1", "9.9.9.9")).status, 200, `${label}: lượt 1`);
      assert.equal((await call("nv,c2", "9.9.9.9")).status, 200, `${label}: lượt 2 không được bị 429 oan`);
      // aliasKey cạn được ghi nhớ trong isolate -> IP khác bị chặn ngay mà không đọc RTDB.
      const before = rtdbCalls;
      assert.equal((await call("nv,hot", "8.8.8.8")).status, 429, label);
      assert.equal(rtdbCalls, before, `${label}: aliasKey cạn phải bị chặn ở isolate`);
      targetGw.clearAliasRateCacheForTest();
    }
  });

  it("resolve-alias: 2 request đồng thời tranh 1 aliasKey -> request thua hoàn lại shard ip đã ghi trên RTDB", async () => {
    gw.clearAliasRateCacheForTest();
    const mock = createMockBackend({ stores: { hni23: { loginAlias: { "nv,hot": { email: "nv.hot@hni23.local", at: 1 } } } } });
    const deps = {
      fetch: async (u, o) => {
        if (String(u).includes("firebaseio.com")) await new Promise(r => setTimeout(r, 10));
        return mock.mockFetch(u, o);
      },
      now: () => 1700000000000
    };
    const env = makeEnv({ ALIAS_RATE_LIMIT_MAX: "5", ALIAS_KEY_RATE_LIMIT_MAX: "1" });
    const res = await Promise.all(["10.0.0.1", "10.0.0.2"].map(ip =>
      gw.handleGatewayRequest(postJson("/api/auth/resolve-alias", { storeId: "hni23", aliasKey: "nv,hot" }, null, { "CF-Connecting-IP": ip }), env, null, deps)
    ));
    assert.deepEqual(res.map(r => r.status).sort(), [200, 429]);
    const rate = mock.db.stores.hni23.aliasRate || {};
    const ipKeys = Object.keys(rate).filter(k => k.startsWith("ip_"));
    const akKeys = Object.keys(rate).filter(k => k.startsWith("ak_"));
    assert.equal(akKeys.length, 1, JSON.stringify(rate));
    assert.equal(ipKeys.length, 1, `Chỉ request thắng được giữ shard ip: ${JSON.stringify(rate)}`);
    assert.equal(rate[ipKeys[0]].count, 1);
    gw.clearAliasRateCacheForTest();
  });

  it("runBackupDrillForStore: securityPublic đọc lỗi tạm thời -> không đóng dấu notifySent, lượt sau gửi drill bình thường", async () => {
    for (const [label, targetGw] of [["src", gw], ["bundle", bundleGw]]) {
      const vnMs = (hhmm, date = "2026-12-01") => Date.parse(`${date}T${hhmm}:00+07:00`);
      const objs = new Map();
      const bucket = {
        async head(k) { return objs.has(k) ? { key: k } : null; },
        async get(k) {
          const v = objs.get(k);
          return v ? { arrayBuffer: async () => Uint8Array.from(v).buffer } : null;
        },
        async put(k, v) { objs.set(k, v); return { key: k }; },
        async list(o) {
          const prefix = (o && o.prefix) || "";
          return { objects: [...objs.keys()].filter(k => k.startsWith(prefix)).sort().map(key => ({ key, size: objs.get(key).length })), truncated: false };
        },
        async delete(keys) { (Array.isArray(keys) ? keys : [keys]).forEach(k => objs.delete(k)); }
      };
      const mock = createMockBackend({
        stores: {
          hni23: {
            roles: { uid_region: "region" },
            securityPublic: { payload: JSON.stringify({ gatewayCfg: { notifyEnabled: true, tgChatId: "-1001", storeName: "HNI23" } }) },
            notifySecrets: { tgBotToken: "bot_drill", tgChatId: "-1001" },
            months: { "2026-12": { days: { "1": { payload: JSON.stringify({ vals: { erp: [100000] } }) } } } }
          }
        }
      });
      let secPubDown = false;
      let tgFail = true;
      mock.tgResponder = () => (tgFail ? { ok: false, description: "Telegram down" } : null);
      const fetchImpl = async (u, o) => {
        if (secPubDown && String(u).includes("/stores/hni23/securityPublic.json")) {
          return new Response(JSON.stringify({ error: "Service Unavailable" }), { status: 503 });
        }
        return mock.mockFetch(u, o);
      };
      const env = makeEnv({ BACKUP_BUCKET: bucket, CRON_EOD_STORE_IDS: "hni23" });

      // 03:05: tạo bản sao lưu; Telegram lỗi -> drill chưa đóng dấu.
      const r1 = await targetGw.runScheduledBackup({}, env, { fetch: fetchImpl, now: () => vnMs("03:05") });
      assert.equal(r1.ok, true, label);
      assert.equal((mock.db.stores.hni23.notifySent || {}).r2_drill_2026_12, undefined, label);

      // 03:20: bản sao lưu đã có -> chỉ chạy drill; securityPublic trả 503 -> KHÔNG được đóng dấu ok:true im lặng.
      tgFail = false;
      secPubDown = true;
      const tgBefore = mock.tgCalls.length;
      const r2 = await targetGw.runScheduledBackup({}, env, { fetch: fetchImpl, now: () => vnMs("03:20") });
      assert.equal(r2.ok, true, label);
      assert.equal((mock.db.stores.hni23.notifySent || {}).r2_drill_2026_12, undefined, `${label}: không được đóng dấu drill khi chưa đọc được cấu hình thông báo`);
      assert.equal(mock.tgCalls.length, tgBefore, label);

      // 03:35: securityPublic hồi phục -> gửi drill và đóng dấu.
      secPubDown = false;
      const r3 = await targetGw.runScheduledBackup({}, env, { fetch: fetchImpl, now: () => vnMs("03:35") });
      assert.equal(r3.ok, true, label);
      assert.equal(mock.db.stores.hni23.notifySent.r2_drill_2026_12.ok, true, label);
      assert.equal(mock.tgCalls.length, tgBefore + 1, `${label}: drill được gửi ở lượt Cron kế tiếp`);
    }
  });

  it("resolve-alias: DEFAULT_STORE_ID chưa khởi tạo trên RTDB trả 404 STORE_NOT_FOUND và không tạo aliasRate rác", async () => {
    for (const [label, targetGw] of [["src", gw], ["bundle", bundleGw]]) {
      targetGw.clearAliasRateCacheForTest();
      const mock = createMockBackend({ stores: {} });
      const deps = { fetch: mock.mockFetch, now: () => 1700000000000 };
      const res = await targetGw.handleGatewayRequest(
        postJson("/api/auth/resolve-alias", { aliasKey: "nv,an" }, null, { "CF-Connecting-IP": "4.4.4.4" }),
        makeEnv(),
        null,
        deps
      );
      assert.equal(res.status, 404, label);
      assert.equal((await res.json()).error, "STORE_NOT_FOUND", label);
      assert.equal(mock.db.stores.hni23, undefined, `${label}: không được ghi aliasRate vào store mặc định chưa tồn tại`);
      targetGw.clearAliasRateCacheForTest();
    }
  });
});


