"use strict";
// Firebase, Google Drive, Telegram và R2 giả cho các bài thử lưu lên Drive (m35, m37).
const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const path = require("node:path");
const zlib = require("node:zlib");
const { pathToFileURL } = require("node:url");

const SCOPE = "https://www.googleapis.com/auth/drive.file";
const CB = "https://gw.example/api/drive/callback";
const FOLDER = "application/vnd.google-apps.folder";
const vnMs = (hm, date = "2026-12-25") => Date.parse(`${date}T${hm}:00+07:00`);
const jwt = (uid) => `${Buffer.from("{}").toString("base64url")}.${Buffer.from(JSON.stringify({ auth_time: 1700000000, sub: uid })).toString("base64url")}.sig`;
const day = (over) => ({ payload: JSON.stringify({ vals: { erp: [5000000, 2000000], onepay: [1000000, 0], dv098: [300000, 0] }, staffDenoms: [[8, 1, 1], [4]], staffConfirms: [{ ts: 1, time: "21:05", diff: 0 }], staffNotes: ["Khách <A> & B"], locked: true, ...over }), updatedAt: 1 });

let gw, pem;
/** Nạp Gateway và tạo khóa giả, gọi 1 lần trong test.before. */
async function loadGateway() {
  gw = await import(pathToFileURL(path.resolve(__dirname, "../../worker/src/index.js")).href);
  gw.setNotifySleepForTest(async () => {});
  pem = crypto.generateKeyPairSync("rsa", { modulusLength: 2048, privateKeyEncoding: { type: "pkcs8", format: "pem" }, publicKeyEncoding: { type: "spki", format: "pem" } }).privateKey;
  return gw;
}

/** Đọc .zip theo mục lục cuối file, kiểm CRC từng file như phần mềm giải nén. */
function unzip(buf) {
  const b = Buffer.from(buf), end = b.length - 22, out = {};
  assert.equal(b.readUInt32LE(end), 0x06054b50);
  let p = b.readUInt32LE(end + 16);
  for (let i = 0; i < b.readUInt16LE(end + 10); i++) {
    const size = b.readUInt32LE(p + 20), nl = b.readUInt16LE(p + 28), at = b.readUInt32LE(p + 42);
    const name = b.toString("utf8", p + 46, p + 46 + nl), from = at + 30 + b.readUInt16LE(at + 26);
    const raw = zlib.inflateRawSync(b.subarray(from, from + size));
    assert.equal(zlib.crc32(raw), b.readUInt32LE(p + 16), `CRC ${name}`);
    assert.equal(raw.length, b.readUInt32LE(p + 24));
    out[name] = raw.toString("utf8");
    p += 46 + nl;
  }
  return out;
}

function makeWorld(store = {}, drive = {}) {
  const db = { stores: { HNI23: { roles: { ad: "region", ql: "manager" }, notifySecrets: { tgBotToken: "BOT-BI-MAT", tgChatId: "-1" }, securityPublic: { payload: JSON.stringify({ gatewayCfg: { notifyEnabled: true, storeName: "HNI23" } }) }, months: { "2026-12": { meta: { payload: JSON.stringify({ staff: [{ name: "An" }, { name: "Bình" }] }) }, days: { 25: day() } } }, ...store } } };
  if (drive) db.gatewayDrive = { HNI23: { refreshToken: "RT", email: "chu@gmail.com", folderId: "root0", ...drive } };
  const w = { db, files: new Map([["root0", { name: "Chot tien HNI23", mimeType: FOLDER, parents: [] }]]), tg: [], tgTo: [], tgDown: null, revoked: [], fail: null, scope: SCOPE, tokenErr: "", now: vnMs("23:15"), sessions: new Map(), n: 1, calls: 0 };
  const J = (o, status = 200, headers) => new Response(JSON.stringify(o), { status, headers });
  const at = (p, set) => {
    const ks = p.split("/"); let c = db;
    for (const k of ks.slice(0, -1)) { if (c[k] === undefined) { if (set === undefined) return null; c[k] = {}; } c = c[k]; }
    const k = ks[ks.length - 1];
    if (set !== undefined) { if (set === null) delete c[k]; else c[k] = set; }
    return c[k] ?? null;
  };
  w.fetch = async (raw, o = {}) => {
    const u = new URL(raw), m = o.method || "GET", body = typeof o.body === "string" ? o.body : "";
    w.calls++;
    if (u.host === "oauth2.googleapis.com" && u.pathname === "/revoke") { w.revoked.push(new URLSearchParams(body).get("token")); return J({}); }
    if (u.host === "oauth2.googleapis.com") {
      const p = new URLSearchParams(body);
      if (p.get("assertion")) return J({ access_token: "sa", expires_in: 3600 });
      if (w.tokenErr) return J({ error: w.tokenErr }, 400);
      assert.equal(p.get("client_secret"), "CSEC");
      if (p.get("grant_type") === "authorization_code") { assert.equal(p.get("redirect_uri"), CB); return J({ access_token: "dt", refresh_token: "RT-MOI", scope: w.scope }); }
      return J({ access_token: "dt" });
    }
    if (u.host === "identitytoolkit.googleapis.com") { const uid = JSON.parse(Buffer.from(JSON.parse(body).idToken.split(".")[1], "base64url")).sub; return J({ users: [{ localId: uid, email: `${uid}@x.vn` }] }); }
    if (u.host.endsWith("firebaseio.com")) {
      const p = decodeURIComponent(u.pathname.slice(1).replace(/\.json$/, ""));
      if (w.dbDown && w.dbDown.test(p)) return J({ error: "down" }, 503);
      if (w.putDown && m === "PUT" && w.putDown.test(p)) return J({ error: "down" }, 503);
      // Đường truyền đứt giữa chừng: Firebase đã trả 200 nhưng nội dung chỉ tới một nửa.
      if (w.cut && m === "GET" && w.cut.test(p)) return new Response('{"payload":"{', { status: 200 });
      if (m === "PUT") at(p, JSON.parse(body));
      else if (m === "DELETE") at(p, null);
      else if (m === "PATCH") for (const [k, v] of Object.entries(JSON.parse(body))) at(`${p}/${k}`, v);
      const v = at(p);
      return J(u.searchParams.get("shallow") && v ? Object.fromEntries(Object.keys(v).map(k => [k, true])) : v, 200, { ETag: "e" });
    }
    if (u.host === "api.telegram.org") { const b = JSON.parse(body); if (w.tgDown && w.tgDown.includes(String(b.chat_id))) return J({ ok: false, description: "chat not found" }, 400); w.tg.push(b.text); w.tgTo.push(String(b.chat_id)); return J({ ok: true, result: { message_id: 1 } }); }
    assert.equal(u.host, "www.googleapis.com");
    assert.equal(o.headers.Authorization, "Bearer dt");
    if (w.fail) return J({ error: { errors: [{ reason: w.fail }] } }, 403);
    if (u.pathname.endsWith("/about")) return J({ user: { emailAddress: w.email || "chu@gmail.com" } });
    if (u.pathname === "/session") { const s = w.sessions.get(u.search); w.files.set(s.id, { ...w.files.get(s.id), ...s.meta, data: Buffer.from(o.body) }); return J({ id: s.id }); }
    const id = u.pathname.split("/files/")[1];
    if (u.pathname.startsWith("/upload/")) { const key = `?s=${w.n}`; w.sessions.set(key, { id: id || `f${w.n}`, meta: JSON.parse(body) }); w.n++; return J({}, 200, { Location: `https://www.googleapis.com/session${key}` }); }
    if (id) return w.files.has(id) ? J({ id, trashed: !!w.files.get(id).trashed }) : J({}, 404);
    if (m === "POST") { const f = `d${w.n++}`; w.files.set(f, { parents: [], ...JSON.parse(body) }); return J({ id: f }); }
    const [, name, parent] = /^name = '(.*)' and (?:'(.*)' in parents|mimeType = '.*folder') and trashed = false$/.exec(u.searchParams.get("q"));
    // w.lag: Drive thật có lúc chưa tìm thấy ngay file / thư mục vừa tạo trong cùng lượt chạy.
    const hidden = (k) => w.lag && Number(k.replace(/\D/g, "")) >= w.seen;
    return J({ files: [...w.files].filter(([k, f]) => f.name === name && (parent ? f.parents.includes(parent) : f.mimeType === FOLDER) && !f.trashed && !hidden(k)).map(([k]) => ({ id: k })) });
  };
  w.bucket = { objs: new Map(), meta: new Map(), async head(k) { return this.objs.has(k) ? { key: k, customMetadata: this.meta.get(k) || {} } : null; }, async get(k) { const v = this.objs.get(k); return v ? { arrayBuffer: async () => v.slice().buffer } : null; }, async put(k, v, o) { this.objs.set(k, v); this.meta.set(k, o && o.customMetadata); }, async list() { return { objects: [...this.objs.keys()].map(key => ({ key, size: 1 })) }; }, async delete() {} };
  w.env = { FIREBASE_PROJECT_ID: "t", FIREBASE_DB_URL: "https://t.firebaseio.com", FIREBASE_CLIENT_EMAIL: "a@b.c", FIREBASE_PRIVATE_KEY: pem, CRON_EOD_STORE_IDS: "HNI23", GOOGLE_DRIVE_CLIENT_ID: "CID", GOOGLE_DRIVE_CLIENT_SECRET: "CSEC", BACKUP_BUCKET: w.bucket };
  const deps = { fetch: w.fetch, now: () => w.now };
  w.cron = (hm, date) => { w.now = vnMs(hm, date); w.seen = w.n; return gw.runScheduledDrive(null, w.env, deps); };
  w.backup = (date) => { w.now = vnMs("03:00", date); return gw.runScheduledBackup(null, w.env, deps); };
  // Chạy đúng như Cloudflare gọi mỗi 15 phút: mọi việc trong cùng 1 lượt. Trả về số lần gọi mạng của lượt đó.
  w.tick = async (hm, date) => {
    w.now = vnMs(hm, date); w.seen = w.n; w.calls = 0;
    const old = { fetch: globalThis.fetch, now: Date.now };
    globalThis.fetch = w.fetch; Date.now = () => w.now;
    try { await gw.default.scheduled({ cron: "*/15 * * * *" }, w.env, { waitUntil() {} }); } finally { globalThis.fetch = old.fetch; Date.now = old.now; }
    return w.calls;
  };
  w.eod = (hm, date) => { w.now = vnMs(hm, date); return gw.runScheduledEod(null, w.env, deps); };
  w.api = async (action, uid = "ad", extra = {}) => { w.seen = w.n; const r = await gw.handleGatewayRequest(new Request("https://gw.example/api/admin/drive", { method: "POST", headers: { Authorization: `Bearer ${jwt(uid)}` }, body: JSON.stringify({ storeId: "HNI23", action, ...extra }) }), w.env, null, deps); return { status: r.status, body: await r.json() }; };
  w.callback = async (q) => { const r = await gw.handleGatewayRequest(new Request(`${CB}?${new URLSearchParams(q)}`), w.env, null, deps); return { status: r.status, text: await r.text() }; };
  w.paths = () => [...w.files.values()].filter(f => f.data).map(f => { let s = f.name, p = f.parents[0]; while (p) { s = `${w.files.get(p).name}/${s}`; p = w.files.get(p).parents[0]; } return s; });
  w.file = (re) => [...w.files.values()].find(f => f.data && re.test(f.name)).data;
  return w;
}
module.exports = { SCOPE, CB, FOLDER, vnMs, jwt, day, loadGateway, unzip, makeWorld };
