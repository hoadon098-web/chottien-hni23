"use strict";

const { describe, it, before, beforeEach } = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");
const { pathToFileURL } = require("node:url");
const crypto = require("node:crypto");

const workerUrl = pathToFileURL(path.resolve(__dirname, "../worker/hni23-gateway.js")).href;

let gw = null;
let testPrivatePem = "";

before(async () => {
  gw = await import(workerUrl);
  const { privateKey } = crypto.generateKeyPairSync("rsa", {
    modulusLength: 2048,
    privateKeyEncoding: { type: "pkcs8", format: "pem" },
    publicKeyEncoding: { type: "spki", format: "pem" }
  });
  testPrivatePem = privateKey;
});

beforeEach(() => {
  if (gw) gw.clearTokenCacheForTest();
  if (gw && gw.setNotifySleepForTest) gw.setNotifySleepForTest(async () => {});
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

function createMockBackend(initialDb) {
  const db = JSON.parse(JSON.stringify(initialDb || {}));
  const users = new Map([
    ["uid_region", { localId: "uid_region", email: "admin@hni23.vn", disabled: false }],
    ["uid_mgr", { localId: "uid_mgr", email: "ql@hni23.vn", disabled: false }],
    ["uid_staff", { localId: "uid_staff", email: "nv@hni23.vn", disabled: false }],
    ["uid_orphan", { localId: "uid_orphan", email: "orphan@hni23.local", disabled: false }]
  ]);
  const tokens = {
    tok_region: "uid_region",
    tok_mgr: "uid_mgr",
    tok_staff: "uid_staff"
  };
  const tgCalls = [];
  const zaloCalls = [];
  let seq = 1;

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
        if (u.searchParams.get("shallow") === "true" && v && typeof v === "object") {
          const sh = {};
          Object.keys(v).forEach(k => { sh[k] = true; });
          return new Response(JSON.stringify(sh), { status: 200 });
        }
        return new Response(JSON.stringify(v), { status: 200 });
      }
      if (method === "PUT") {
        setPath(p, jsonBody);
        return new Response(JSON.stringify(jsonBody), { status: 200 });
      }
      if (method === "DELETE") {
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
    const res = await gw.handleGatewayRequest(new Request("https://gw.example/api/health"), env, null, {});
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
      headers: { "Content-Type": "application/json", Authorization: "Bearer tok_staff" },
      body: JSON.stringify({ storeId: "hni23", email: "a1@hni23.local", password: "Password1" })
    }), env, null, deps);
    assert.equal(rStaff.status, 403);

    // 2. Manager bị chặn 403
    const rMgr = await gw.handleGatewayRequest(new Request("https://gw.example/api/admin/create-user", {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: "Bearer tok_mgr" },
      body: JSON.stringify({ storeId: "hni23", email: "a1@hni23.local", password: "Password1" })
    }), env, null, deps);
    assert.equal(rMgr.status, 403);

    // 3. Admin (region) tạo tài khoản mới thành công & bật mustChangePw = true (boolean hợp Firebase Rules)
    const rCreate = await gw.handleGatewayRequest(new Request("https://gw.example/api/admin/create-user", {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: "Bearer tok_region" },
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
      headers: { "Content-Type": "application/json", Authorization: "Bearer tok_region" },
      body: JSON.stringify({ storeId: "hni23", email: "orphan@hni23.local", password: "NewPass99", mustChangePw: false })
    }), env, null, deps);
    assert.equal(rReclaim.status, 200);
    const dReclaim = await rReclaim.json();
    assert.equal(dReclaim.reclaimed, true);
    assert.equal(dReclaim.uid, "uid_orphan");

    // 5. Từ chối chiếm quyền TK đã có trong cửa hàng này hoặc cửa hàng khác
    const rConflictInStore = await gw.handleGatewayRequest(new Request("https://gw.example/api/admin/create-user", {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: "Bearer tok_region" },
      body: JSON.stringify({ storeId: "hni23", email: "nv@hni23.vn", password: "Password1" })
    }), env, null, deps);
    assert.equal(rConflictInStore.status, 409);

    const rConflictOther = await gw.handleGatewayRequest(new Request("https://gw.example/api/admin/create-user", {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: "Bearer tok_region" },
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
      headers: { "Content-Type": "application/json", Authorization: "Bearer tok_mgr" },
      body: JSON.stringify({ storeId: "hni23", uid: "uid_staff", newPassword: "Reset123" })
    }), env, null, deps);
    assert.equal(rMgr.status, 403);

    // Không cho reset user cửa hàng khác
    const rOut = await gw.handleGatewayRequest(new Request("https://gw.example/api/admin/reset-password", {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: "Bearer tok_region" },
      body: JSON.stringify({ storeId: "hni23", uid: "uid_outsider", newPassword: "Reset123" })
    }), env, null, deps);
    assert.equal(rOut.status, 404);

    // Admin reset thành công
    const rOk = await gw.handleGatewayRequest(new Request("https://gw.example/api/admin/reset-password", {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: "Bearer tok_region" },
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
      headers: { "Content-Type": "application/json", Authorization: "Bearer tok_staff" },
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

    // Gửi lặp cùng dedupeKey -> trả deduped: true và KHÔNG spam lại Telegram/Zalo
    const req2 = new Request("https://gw.example/api/notify", {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: "Bearer tok_staff" },
      body: JSON.stringify({ storeId: "hni23", eventType: "staff_close", text: "NV chốt lúc 21:30 lệch -50.000đ", dedupeKey: "close_d7_s0_1" })
    });
    const res2 = await gw.handleGatewayRequest(req2, env, null, deps);
    const j2 = await res2.json();
    assert.equal(j2.deduped, true);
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
    }), env, null, {});
    assert.equal(pre.status, 204);
    assert.equal(pre.headers.get("Access-Control-Allow-Origin"), "https://b.hni23.vn");
    assert.match(pre.headers.get("Access-Control-Allow-Headers"), /Authorization/);

    const evil = await gw.handleGatewayRequest(new Request("https://gw.example/api/health", {
      headers: { Origin: "https://evil.example" }
    }), env, null, {});
    assert.equal(evil.headers.get("Access-Control-Allow-Origin"), "https://a.hni23.vn");
    assert.equal(evil.headers.get("Cache-Control"), "no-store");
  });

  it("Đường dẫn / phương thức không tồn tại trả 404 NOT_FOUND", async () => {
    const env = makeEnv();
    const r1 = await gw.handleGatewayRequest(new Request("https://gw.example/api/admin/create-user"), env, null, {});
    assert.equal(r1.status, 404);
    assert.equal((await r1.json()).error, "NOT_FOUND");
    const r2 = await gw.handleGatewayRequest(postJson("/api/unknown", {}, "tok_region"), env, null, {});
    assert.equal(r2.status, 404);
  });

  it("Health báo thiếu Service Account; endpoint cần SA trả 500 WORKER_MISCONFIGURED", async () => {
    const env = { FIREBASE_DB_URL: "https://test-hni23-default-rtdb.firebaseio.com" };
    const h = await gw.handleGatewayRequest(new Request("https://gw.example/health/"), env, null, {});
    const hj = await h.json();
    assert.equal(hj.hasServiceAccount, false);
    assert.equal(hj.hasTelegram, false);

    const r = await gw.handleGatewayRequest(postJson("/api/notify", { storeId: "hni23", text: "x" }, "tok_staff"), env, null, {});
    assert.equal(r.status, 500);
    assert.equal((await r.json()).error, "WORKER_MISCONFIGURED");
  });

  it("Google OAuth lỗi trả 502 GOOGLE_OAUTH_FAILED; access token được cache giữa các request", async () => {
    const mock = createMockBackend(baseStore());
    const env = makeEnv({ TELEGRAM_BOT_TOKEN: "t", TELEGRAM_CHAT_ID: "-1" });

    const failing = wrapFetch(mock.mockFetch, [["oauth2.googleapis.com", async () =>
      new Response(JSON.stringify({ error: "invalid_grant", error_description: "Invalid JWT Signature." }), { status: 400 })]]);
    const rFail = await gw.handleGatewayRequest(postJson("/api/notify", { storeId: "hni23", text: "a" }, "tok_staff"), env, null, { fetch: failing, now: () => 1700000000000 });
    assert.equal(rFail.status, 502);
    const jf = await rFail.json();
    assert.equal(jf.error, "GOOGLE_OAUTH_FAILED");
    assert.match(jf.message, /Invalid JWT Signature/);

    const counting = wrapFetch(mock.mockFetch, []);
    const deps = { fetch: counting, now: () => 1700000000000 };
    await gw.handleGatewayRequest(postJson("/api/notify", { storeId: "hni23", text: "a" }, "tok_staff"), env, null, deps);
    await gw.handleGatewayRequest(postJson("/api/notify", { storeId: "hni23", text: "b" }, "tok_staff"), env, null, deps);
    const oauthCalls = counting.calls.filter(c => c.href.includes("oauth2.googleapis.com")).length;
    assert.equal(oauthCalls, 1, "access token phải được tái sử dụng từ cache");
  });

  for (const ep of ["/api/admin/create-user", "/api/admin/reset-password", "/api/notify"]) {
    it(`${ep}: chặn body hỏng, storeId sai, thiếu/sai token, TK bị khóa, chưa có quyền`, async () => {
      const mock = createMockBackend(baseStore());
      mock.users.set("uid_locked", { localId: "uid_locked", email: "locked@hni23.vn", disabled: true });
      mock.users.set("uid_norole", { localId: "uid_norole", email: "norole@hni23.vn", disabled: false });
      const extraTokens = { tok_locked: "uid_locked", tok_norole: "uid_norole" };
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

      const rJson = await gw.handleGatewayRequest(postJson(ep, "{not json", "tok_region"), env, null, deps);
      assert.equal(rJson.status, 400);
      assert.equal((await rJson.json()).error, "INVALID_JSON");

      const rStore = await gw.handleGatewayRequest(postJson(ep, { ...body, storeId: "../hni23" }, "tok_region"), env, null, deps);
      assert.equal(rStore.status, 400);
      assert.equal((await rStore.json()).error, "INVALID_STORE_ID");

      const rNoTok = await gw.handleGatewayRequest(postJson(ep, body, ""), env, null, deps);
      assert.equal(rNoTok.status, 401);
      assert.equal((await rNoTok.json()).error, "MISSING_AUTH_TOKEN");

      const rBadTok = await gw.handleGatewayRequest(postJson(ep, body, "tok_forged"), env, null, deps);
      assert.equal(rBadTok.status, 401);
      assert.equal((await rBadTok.json()).error, "INVALID_ID_TOKEN");

      const rLocked = await gw.handleGatewayRequest(postJson(ep, body, "tok_locked"), env, null, deps);
      assert.equal(rLocked.status, 401);
      assert.equal((await rLocked.json()).error, "USER_DISABLED_OR_MISSING");

      const rNoRole = await gw.handleGatewayRequest(postJson(ep, body, "tok_norole"), env, null, deps);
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
  it("Từ chối email sai định dạng và mật khẩu < 6 ký tự, không gọi Identity Toolkit tạo TK", async () => {
    const mock = createMockBackend(baseStore());
    const f = wrapFetch(mock.mockFetch, []);
    const env = makeEnv();
    const deps = { fetch: f, now: () => 1700000000000 };

    const rEmail = await gw.handleGatewayRequest(postJson("/api/admin/create-user", { storeId: "hni23", email: "khong-hop-le", password: "Password1" }, "tok_region"), env, null, deps);
    assert.equal(rEmail.status, 400);
    assert.equal((await rEmail.json()).error, "INVALID_EMAIL");

    const rPw = await gw.handleGatewayRequest(postJson("/api/admin/create-user", { storeId: "hni23", email: "ok@hni23.local", password: "12345" }, "tok_region"), env, null, deps);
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
    }, "tok_region"), env, null, deps);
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
    }, "tok_region"), env, null, deps);
    assert.equal(r.status, 200);
    assert.equal((await r.json()).reclaimed, true);
    assert.equal(mock.users.get("uid_orphan").password, "NewPass99");
    assert.equal(mock.db.stores.hni23.mustChangePw.uid_orphan, undefined);
    assert.match(Object.values(mock.db.stores.hni23.audit)[0].action, /mồ côi/);

    const f = wrapFetch(mock.mockFetch, [[/identitytoolkit.*\/accounts$/, async () =>
      new Response(JSON.stringify({ error: { message: "TOO_MANY_ATTEMPTS_TRY_LATER" } }), { status: 400 })]]);
    const rFail = await gw.handleGatewayRequest(postJson("/api/admin/create-user", {
      storeId: "hni23", email: "x2@hni23.local", password: "Password1"
    }, "tok_region"), env, null, { fetch: f, now: () => 1700000000000 });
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
    }, "tok_region"), makeEnv(), null, { fetch: f, now: () => 1700000000000 });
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
    }, "tok_region"), env, null, deps);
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

    const rWeak = await gw.handleGatewayRequest(postJson("/api/admin/reset-password", { storeId: "hni23", uid: "uid_staff", newPassword: "123" }, "tok_region"), env, null, deps);
    assert.equal(rWeak.status, 400);
    assert.equal((await rWeak.json()).error, "WEAK_PASSWORD");

    const rMissing = await gw.handleGatewayRequest(postJson("/api/admin/reset-password", { storeId: "hni23", newPassword: "Reset123" }, "tok_region"), env, null, deps);
    assert.equal(rMissing.status, 400);
    assert.equal((await rMissing.json()).error, "MISSING_TARGET_UID");

    const rUnknown = await gw.handleGatewayRequest(postJson("/api/admin/reset-password", { storeId: "hni23", email: "khongco@hni23.vn", newPassword: "Reset123" }, "tok_region"), env, null, deps);
    assert.equal(rUnknown.status, 400);
    assert.equal((await rUnknown.json()).error, "MISSING_TARGET_UID");

    assert.equal(mock.users.get("uid_staff").password, undefined);
    assert.equal(mock.db.stores.hni23.kick, undefined);
  });

  it("Staff gọi bị 403; Admin tự đặt lại MK của chính mình không bị kick khỏi phiên", async () => {
    const mock = createMockBackend(resetStore());
    const env = makeEnv();
    const deps = { fetch: mock.mockFetch, now: () => 1700000030000 };

    const rStaff = await gw.handleGatewayRequest(postJson("/api/admin/reset-password", { storeId: "hni23", uid: "uid_mgr", newPassword: "Reset123" }, "tok_staff"), env, null, deps);
    assert.equal(rStaff.status, 403);
    assert.equal(mock.users.get("uid_mgr").password, undefined);

    const rSelf = await gw.handleGatewayRequest(postJson("/api/admin/reset-password", { storeId: "hni23", uid: "uid_region", newPassword: "MyNewPw1" }, "tok_region"), env, null, deps);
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
    const r1 = await gw.handleGatewayRequest(postJson("/api/notify", { storeId: "hni23", text: "   " }, "tok_staff"), makeEnv(), null, deps);
    assert.equal(r1.status, 400);
    assert.equal((await r1.json()).error, "INVALID_TEXT");
    const r2 = await gw.handleGatewayRequest(postJson("/api/notify", { storeId: "hni23", text: "x".repeat(4097) }, "tok_staff"), makeEnv(), null, deps);
    assert.equal(r2.status, 400);
    assert.equal(mock.tgCalls.length, 0);
  });

  it("NV đã bị tắt quyền (off:staff) không được gửi thông báo", async () => {
    const mock = createMockBackend(notifyStore({ tgBotToken: "b", tgChatId: "-1" }));
    mock.users.set("uid_off", { localId: "uid_off", email: "off@hni23.vn", disabled: false });
    const f = wrapFetch(mock.mockFetch, [["accounts:lookup", async (href, opts) => {
      const b = JSON.parse(opts.body);
      return b.idToken === "tok_off" ? new Response(JSON.stringify({ users: [mock.users.get("uid_off")] }), { status: 200 }) : null;
    }]]);
    const r = await gw.handleGatewayRequest(postJson("/api/notify", { storeId: "hni23", text: "hi" }, "tok_off"), makeEnv(), null, { fetch: f, now: () => 1 });
    assert.equal(r.status, 403);
    assert.equal(mock.tgCalls.length, 0);
  });

  it("Chưa cấu hình kênh nào trả 400 NO_NOTIFY_CHANNELS", async () => {
    const mock = createMockBackend(notifyStore(null));
    const r = await gw.handleGatewayRequest(postJson("/api/notify", { storeId: "hni23", text: "hi" }, "tok_mgr"), makeEnv(), null, { fetch: mock.mockFetch, now: () => 1 });
    assert.equal(r.status, 400);
    assert.equal((await r.json()).error, "NO_NOTIFY_CHANNELS");
  });

  it("Mọi kênh lỗi trả 502 và KHÔNG ghi notifySent (lần sau vẫn gửi lại được)", async () => {
    const mock = createMockBackend(notifyStore({ tgBotToken: "b", tgChatId: "-1" }));
    const f = wrapFetch(mock.mockFetch, [["api.telegram.org", async () =>
      new Response(JSON.stringify({ ok: false, description: "Bad Request: chat not found" }), { status: 400 })]]);
    const r = await gw.handleGatewayRequest(postJson("/api/notify", { storeId: "hni23", text: "hi", dedupeKey: "k_fail_1" }, "tok_staff"), makeEnv(), null, { fetch: f, now: () => 1 });
    assert.equal(r.status, 502);
    const j = await r.json();
    assert.equal(j.ok, false);
    assert.equal(j.channels[0].error, "Bad Request: chat not found");
    assert.equal(mock.db.stores.hni23.notifySent, undefined);
  });

  it("Lỗi mạng ở Telegram nhưng Zalo webhook thành công vẫn trả 200 và ghi chống trùng", async () => {
    const mock = createMockBackend(notifyStore({ tgBotToken: "b", tgChatId: "-1", zaloWebhookUrl: "https://zalo.mock.local/h" }));
    const f = wrapFetch(mock.mockFetch, [["api.telegram.org", async () => { throw new Error("ECONNRESET"); }]]);
    const r = await gw.handleGatewayRequest(postJson("/api/notify", { storeId: "hni23", text: "hi", dedupeKey: "k_partial" }, "tok_staff"), makeEnv(), null, { fetch: f, now: () => 1700000000000 });
    assert.equal(r.status, 200);
    const j = await r.json();
    const tg = j.channels.find(c => c.channel === "telegram");
    assert.equal(tg.ok, false);
    assert.equal(tg.error, "ECONNRESET");
    assert.equal(mock.db.stores.hni23.notifySent.k_partial.ok, true);
    assert.equal(mock.db.stores.hni23.notifySent.k_partial.by, "nv@hni23.vn");
  });

  it("V15.5 NV / QL không được dùng khóa chống trùng của Cron (cron_…, r2_…); NV không dùng eod_lock_…", async () => {
    const mock = createMockBackend(notifyStore({ tgBotToken: "b", tgChatId: "-1" }));
    const deps = { fetch: mock.mockFetch, now: () => 1700000000000 };
    for (const [key, tok] of [["cron_eod_2026_12_d7", "tok_staff"], ["cron_midday_2026_12_d7", "tok_staff"], ["CRON_week_2026_12_d7", "tok_staff"],
      ["r2_quota_2026_12_p80", "tok_staff"], ["eod_lock_2026-12_d7", "tok_staff"], ["cron_eod_2026_12_d7", "tok_mgr"]]) {
      const r = await gw.handleGatewayRequest(postJson("/api/notify", { storeId: "hni23", text: "tin giả", dedupeKey: key }, tok), makeEnv(), null, deps);
      assert.equal(r.status, 400, key);
      assert.equal((await r.json()).error, "RESERVED_DEDUPE_KEY", key);
    }
    assert.equal(mock.tgCalls.length, 0);
    assert.equal(mock.db.stores.hni23.notifySent, undefined);
    assert.equal(gw.isReservedNotifyDedupeKey("eod_lock_2026-12_d7", false), false, "QL vẫn dùng được khóa khóa sổ");
    assert.equal(gw.isReservedNotifyDedupeKey("staff_close_2026-12_d7_s0_1", true), false);
    const ok = await gw.handleGatewayRequest(postJson("/api/notify", { storeId: "hni23", text: "NV chốt", dedupeKey: "staff_close_2026-12_d7_s0_1" }, "tok_staff"), makeEnv(), null, deps);
    assert.equal(ok.status, 200);
  });

  it("force:true bỏ qua chống trùng; dedupeKey được làm sạch ký tự lạ", async () => {
    const mock = createMockBackend(notifyStore({ tgBotToken: "b", tgChatId: "-1" }));
    const deps = { fetch: mock.mockFetch, now: () => 1700000000000 };
    const body = { storeId: "hni23", text: "hi", dedupeKey: "eod lock/2026-12#d7" };
    await gw.handleGatewayRequest(postJson("/api/notify", body, "tok_mgr"), makeEnv(), null, deps);
    assert.ok(mock.db.stores.hni23.notifySent["eod_lock_2026-12_d7"]);
    const r2 = await gw.handleGatewayRequest(postJson("/api/notify", body, "tok_mgr"), makeEnv(), null, deps);
    assert.equal((await r2.json()).deduped, true);
    assert.equal(mock.tgCalls.length, 1);
    const r3 = await gw.handleGatewayRequest(postJson("/api/notify", { ...body, force: true }, "tok_mgr"), makeEnv(), null, deps);
    assert.equal((await r3.json()).deduped, false);
    assert.equal(mock.tgCalls.length, 2);
  });

  it("Lọc channels:['telegram'], gửi nhiều chat ID; Bot Token trên Worker ghi đè, Chat ID trên Worker chỉ dự phòng (V13.3)", async () => {
    const mock = createMockBackend(notifyStore({ tgBotToken: "store_bot", tgChatId: "", zaloWebhookUrl: "https://zalo.mock.local/h" }));
    const env = makeEnv({ TELEGRAM_BOT_TOKEN: "env_bot", TELEGRAM_CHAT_ID: "-100a, -100b" });
    const r = await gw.handleGatewayRequest(postJson("/api/notify", { storeId: "hni23", text: "hi", channels: ["Telegram"] }, "tok_mgr"), env, null, { fetch: mock.mockFetch, now: () => 1 });
    assert.equal(r.status, 200);
    assert.equal(mock.tgCalls.length, 2);
    assert.deepEqual(mock.tgCalls.map(c => c.body.chat_id), ["-100a", "-100b"]);
    assert.ok(mock.tgCalls.every(c => c.url.includes("botenv_bot")));
    assert.equal(mock.zaloCalls.length, 0, "Zalo bị lọc bỏ");
  });

  it("V13.3 Chat ID cài trong app (VD ID riêng) được ưu tiên hơn TELEGRAM_CHAT_ID trên Worker", async () => {
    const mock = createMockBackend(notifyStore({ tgBotToken: "store_bot", tgChatId: "5815210999" }));
    const env = makeEnv({ TELEGRAM_BOT_TOKEN: "env_bot", TELEGRAM_CHAT_ID: "-100group" });
    const r = await gw.handleGatewayRequest(postJson("/api/notify", { storeId: "hni23", text: "hi", channels: ["telegram"] }, "tok_mgr"), env, null, { fetch: mock.mockFetch, now: () => 1 });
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
    const r = await gw.handleGatewayRequest(postJson("/api/notify", { storeId: "hni23", text: "hi" }, "tok_mgr"), makeEnv(), null, { fetch: f, now: () => 1 });
    assert.equal(r.status, 200);
    const j = await r.json();
    assert.deepEqual(j.channels.map(c => [c.channel, c.target, c.ok]), [["zalo_oa", "u1", true], ["zalo_oa", "u2", false]]);
    assert.equal(j.channels[1].error, "Access token is invalid");
    const zCall = f.calls.find(c => c.href.includes("openapi.zalo.me"));
    assert.equal(zCall.opts.headers.access_token, "oa_tok");
  });

  it("buildZaloPayloads chế độ bot dùng bot-api.zapps.me; text Telegram cắt 4096, Zalo cắt 2000 ký tự", () => {
    const reqs = gw.buildZaloPayloads({ zaloBotToken: "zb", zaloChatId: "c1", zaloMode: "bot", zaloWebhookUrl: "" }, { text: "y".repeat(3000) });
    assert.equal(reqs.length, 1);
    assert.equal(reqs[0].channel, "zalo_bot");
    assert.ok(reqs[0].url.startsWith("https://bot-api.zapps.me/botzb/"));
    assert.equal(reqs[0].body.text.length, 2000);
    assert.equal(gw.buildTelegramPayload(" -1 ", "z".repeat(5000)).text.length, 4096);
    assert.equal(gw.buildTelegramPayload(" -1 ", "").chat_id, "-1");
    const wh = gw.buildZaloPayloads({ zaloWebhookUrl: "https://zalo.mock.local/h" }, { text: "abc", eventType: "eod_lock" });
    assert.equal(wh[0].headers["X-Webhook-Secret"], undefined, "không gửi header secret khi chưa cấu hình");
    assert.equal(wh[0].body.eventType, "eod_lock");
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

  it("Qua nửa đêm UTC (00:10 VN ngày 08) dùng đúng tháng/ngày theo giờ Việt Nam", async () => {
    const ms = Date.parse("2026-12-31T17:10:00Z"); // 00:10 VN 01/01/2027
    const mock = createMockBackend({ stores: { hni23: { securityPublic: { payload: JSON.stringify({ gatewayCfg: { notifyEnabled: true, autoCronEod: true, eodHourVN: 0, eodMinuteVN: 0 } }) }, notifySecrets: { tgBotToken: "b", tgChatId: "-1" } } } });
    const r = await gw.runScheduledEod({}, makeEnv({ CRON_EOD_STORE_IDS: "hni23" }), { fetch: mock.mockFetch, now: () => ms });
    assert.equal(r.mk, "2027-01");
    assert.equal(r.day, 1);
    assert.equal(r.processed[0].dedupeKey, "cron_eod_2027_1_d1");
    assert.ok(mock.tgCalls[0].body.text.includes("01/01/2027"));
  });

  it("default.scheduled() đăng ký promise với ctx.waitUntil", async () => {
    const waited = [];
    const p = gw.default.scheduled({}, { FIREBASE_DB_URL: "https://x" }, { waitUntil: pr => waited.push(pr) });
    assert.equal(waited.length, 1);
    assert.deepEqual(await p, [{ ok: false, skipped: "NO_SERVICE_ACCOUNT" }, { ok: false, skipped: "NO_BUCKET" }]);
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
    const r = await gw.handleGatewayRequest(postJson("/api/admin/reset-password", { storeId: "hni23", uid: "uid_region2", newPassword: "Hack1234" }, "tok_region"), makeEnv(), null, deps);
    assert.equal(r.status, 403);
    assert.equal((await r.json()).error, "TARGET_IS_ADMIN");
    assert.equal(mock.users.get("uid_region2").password, "old");
    const rSelf = await gw.handleGatewayRequest(postJson("/api/admin/reset-password", { storeId: "hni23", uid: "uid_region", newPassword: "MyNewPw1" }, "tok_region"), makeEnv(), null, deps);
    assert.equal(rSelf.status, 200);
  });

  it("Secret webhook của Worker không bị gửi tới URL webhook do cửa hàng tự điền", async () => {
    const mock = createMockBackend(store({ pub: { zaloWebhookUrl: "https://zalo.mock.local/attacker" }, sec: {} }));
    const env = makeEnv({ ZALO_WEBHOOK_SECRET: "worker_secret" });
    const r = await gw.handleGatewayRequest(postJson("/api/notify", { storeId: "hni23", text: "hi" }, "tok_mgr"), env, null, { fetch: mock.mockFetch, now: () => 1 });
    assert.equal(r.status, 200);
    assert.equal(mock.zaloCalls.length, 1);
    assert.equal(mock.zaloCalls[0].headers["X-Webhook-Secret"], undefined);
  });

  it("Secret webhook của Worker vẫn gửi kèm URL webhook cấu hình trên Worker", async () => {
    const mock = createMockBackend(store({ sec: {} }));
    const env = makeEnv({ ZALO_WEBHOOK_URL: "https://zalo.mock.local/env", ZALO_WEBHOOK_SECRET: "worker_secret" });
    await gw.handleGatewayRequest(postJson("/api/notify", { storeId: "hni23", text: "hi" }, "tok_mgr"), env, null, { fetch: mock.mockFetch, now: () => 1 });
    assert.equal(mock.zaloCalls.length, 1);
    assert.equal(mock.zaloCalls[0].headers["X-Webhook-Secret"], "worker_secret");
  });

  it("URL webhook không phải HTTPS do cửa hàng điền bị bỏ qua", async () => {
    const mock = createMockBackend(store({ pub: { zaloWebhookUrl: "http://zalo.mock.local/plain" }, sec: {} }));
    const r = await gw.handleGatewayRequest(postJson("/api/notify", { storeId: "hni23", text: "hi" }, "tok_mgr"), makeEnv(), null, { fetch: mock.mockFetch, now: () => 1 });
    assert.equal(r.status, 400);
    assert.equal((await r.json()).error, "NO_NOTIFY_CHANNELS");
    assert.equal(mock.zaloCalls.length, 0);
  });

  it("Nhân viên không dùng được force:true để bỏ chống trùng", async () => {
    const mock = createMockBackend(store());
    const deps = { fetch: mock.mockFetch, now: () => 1700000000000 };
    const body = { storeId: "hni23", text: "hi", dedupeKey: "staff_cf_1" };
    await gw.handleGatewayRequest(postJson("/api/notify", body, "tok_staff"), makeEnv(), null, deps);
    const r2 = await gw.handleGatewayRequest(postJson("/api/notify", { ...body, force: true }, "tok_staff"), makeEnv(), null, deps);
    assert.equal((await r2.json()).deduped, true);
    assert.equal(mock.tgCalls.length, 1);
  });

  it("Nhân viên bị giới hạn 30 thông báo / giờ (429), Quản lý không bị giới hạn, sang giờ mới gửi lại được", async () => {
    const mock = createMockBackend(store());
    let now = 1700000000000;
    const deps = { fetch: mock.mockFetch, now: () => now };
    for (let i = 0; i < 30; i++) {
      const r = await gw.handleGatewayRequest(postJson("/api/notify", { storeId: "hni23", text: "m" + i }, "tok_staff"), makeEnv(), null, deps);
      assert.equal(r.status, 200);
    }
    const rLimited = await gw.handleGatewayRequest(postJson("/api/notify", { storeId: "hni23", text: "spam" }, "tok_staff"), makeEnv(), null, deps);
    assert.equal(rLimited.status, 429);
    assert.equal((await rLimited.json()).error, "RATE_LIMITED");
    assert.equal(mock.tgCalls.length, 30);
    const rMgr = await gw.handleGatewayRequest(postJson("/api/notify", { storeId: "hni23", text: "ql" }, "tok_mgr"), makeEnv(), null, deps);
    assert.equal(rMgr.status, 200);
    now += 3600001;
    const rNext = await gw.handleGatewayRequest(postJson("/api/notify", { storeId: "hni23", text: "gio moi" }, "tok_staff"), makeEnv(), null, deps);
    assert.equal(rNext.status, 200);
  });
});

describe("Worker Gateway — mật khẩu tối thiểu 6 ký tự", () => {
  it("create-user và reset-password từ chối mật khẩu 5 ký tự, nhận 6 ký tự", async () => {
    const mock = createMockBackend({ stores: { hni23: { roles: { uid_region: "region", uid_staff: "staff" } } } });
    const deps = { fetch: mock.mockFetch, now: () => 1700000000000 };
    const r1 = await gw.handleGatewayRequest(postJson("/api/admin/create-user", { storeId: "hni23", email: "moi@hni23.local", password: "Abc12" }, "tok_region"), makeEnv(), null, deps);
    assert.equal(r1.status, 400);
    assert.equal((await r1.json()).error, "WEAK_PASSWORD");
    const r2 = await gw.handleGatewayRequest(postJson("/api/admin/reset-password", { storeId: "hni23", uid: "uid_staff", newPassword: "Abc12" }, "tok_region"), makeEnv(), null, deps);
    assert.equal(r2.status, 400);
    const r3 = await gw.handleGatewayRequest(postJson("/api/admin/reset-password", { storeId: "hni23", uid: "uid_staff", newPassword: "Abc123" }, "tok_region"), makeEnv(), null, deps);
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

  it("Sao lưu R2: chỉ chạy giờ 03 VN, 1 bản/ngày, nén gzip đủ dữ liệu, xóa bản quá 30 ngày", async () => {
    const mock = createMockBackend(remindStore());
    const bucket = makeBucket(["hni23-backup/hni23/2026-11-01.json.gz", "hni23-backup/hni23/2026-12-01.json.gz"]);
    const e = { ...env(), BACKUP_BUCKET: bucket };

    assert.deepEqual(await gw.runScheduledBackup({}, makeEnv(), { fetch: mock.mockFetch, now: () => vnMs("03:05", "2026-12-08") }), { ok: false, skipped: "NO_BUCKET" });
    assert.equal((await gw.runScheduledBackup({}, e, { fetch: mock.mockFetch, now: () => vnMs("02:55", "2026-12-08") })).skipped, "NOT_BACKUP_HOUR");

    const r = await gw.runScheduledBackup({}, e, { fetch: mock.mockFetch, now: () => vnMs("03:05", "2026-12-08") });
    assert.equal(r.ok, true);
    const key = "hni23-backup/hni23/2026-12-08.json.gz";
    assert.equal(r.processed[0].key, key);
    assert.equal(r.processed[0].pruned, 1);
    assert.ok(!bucket.objs.has("hni23-backup/hni23/2026-11-01.json.gz"));
    assert.ok(bucket.objs.has("hni23-backup/hni23/2026-12-01.json.gz"));
    const saved = bucket.objs.get(key);
    assert.equal(saved.opts.httpMetadata.contentEncoding, "gzip");
    const json = JSON.parse(require("node:zlib").gunzipSync(Buffer.from(saved.v)).toString("utf8"));
    assert.equal(json.__hni23_backup, true);
    assert.equal(json.path, "stores/hni23");
    assert.deepEqual(json.data, mock.db.stores.hni23);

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
    const denied = await gw.handleGatewayRequest(postJson("/api/admin/telegram-webhook", { storeId: "hni23" }, "tok_staff"), makeEnv(), null, deps);
    assert.equal(denied.status, 403);
    const r = await gw.handleGatewayRequest(postJson("/api/admin/telegram-webhook", { storeId: "hni23" }, "tok_mgr"), makeEnv(), null, deps);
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
    const r = await gw.handleGatewayRequest(postJson("/api/telegram/webhook/hni23", { message: { text: "/ngay", chat: { id: -100555 } } }, null, { "X-Telegram-Bot-Api-Secret-Token": "x" }), makeEnv(), null, { fetch: noHook.mockFetch });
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
    const r = await gw.handleGatewayRequest(postJson("/api/admin/telegram-webhook", { storeId: "hni23" }, "tok_mgr"), makeEnv(), null, { fetch: mock.mockFetch });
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
    const j2 = await (await gw.handleGatewayRequest(postJson("/api/admin/telegram-webhook", { storeId: "hni23" }, "tok_mgr"), makeEnv(), null, { fetch: mock2.mockFetch })).json();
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
    const r = await gw.handleGatewayRequest(postJson("/api/admin/telegram-webhook", { storeId: "hni23" }, "tok_mgr"), makeEnv(), null, { fetch: mock.mockFetch });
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
    const r = await gw.handleGatewayRequest(postJson("/api/admin/telegram-webhook", { storeId: "hni23" }, "tok_mgr"), makeEnv(), null, { fetch: mock.mockFetch });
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
    const r = await gw.handleGatewayRequest(postJson("/api/admin/telegram-webhook", { storeId: "hni23" }, "tok_mgr"), makeEnv(), null, { fetch: mock.mockFetch });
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
    const j = await (await gw.handleGatewayRequest(postJson("/api/admin/telegram-webhook", { storeId: "hni23" }, "tok_mgr"), makeEnv(), null, { fetch: mock2.mockFetch })).json();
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
    mock2.db.stores.hni23.notifyFailed = { cron_eod_2026_12_d7: { failedAt: "x", attempts: 8 } };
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

describe("V14.0 app và Worker dùng cùng bảng dấu +/− của dòng BM/DV", () => {
  it("BM_ROWS / DV_ROWS (app) khớp CRON_BM_ROW_SIGNS / CRON_DV_ROW_SIGNS (Worker)", async () => {
    const fs = require("node:fs");
    const { pathToFileURL } = require("node:url");
    const root = path.join(__dirname, "..");
    // V16.4: hằng số app là module ES thật — import trực tiếp thay vì dò chữ trong file.
    const appConsts = await import(pathToFileURL(path.join(root, "src/js/modules/pure/app-constants.js")).href);
    // V18.3: Worker chia theo chức năng trong worker/src/ — bảng dấu nằm ở phần báo cáo Cron.
    const wk = fs.readFileSync(path.join(root, "worker/src/07-cron-eod.js"), "utf8");
    const appRows = (name) => {
      assert.ok(Array.isArray(appConsts[name]), `Không thấy ${name} trong app`);
      return Object.fromEntries(appConsts[name].map(r => [r.key, r.sign]));
    };
    const wkSigns = (name) => {
      const m = wk.match(new RegExp(`const ${name} = \\{([\\s\\S]*?)\\};`));
      assert.ok(m, `Không thấy ${name} trong Worker`);
      return Object.fromEntries([...m[1].matchAll(/(\w+):\s*(-?1)/g)].map(x => [x[1], Number(x[2])]));
    };
    const bm = appRows("BM_ROWS"), dv = appRows("DV_ROWS");
    assert.ok(Object.keys(bm).length >= 10 && Object.keys(dv).length >= 5);
    assert.deepEqual(wkSigns("CRON_BM_ROW_SIGNS"), bm, "Sửa dòng BM trong app thì phải sửa CRON_BM_ROW_SIGNS trong Worker");
    assert.deepEqual(wkSigns("CRON_DV_ROW_SIGNS"), dv, "Sửa dòng DV trong app thì phải sửa CRON_DV_ROW_SIGNS trong Worker");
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
