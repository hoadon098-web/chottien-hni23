// V23.2: tải trang nhanh — app-core.js tách khỏi index.html, mạng yếu mở bản đã lưu, bản mới tải chưa đủ thì giữ bản cũ.
"use strict";
const { test } = require("node:test");
const assert = require("node:assert/strict");
const vm = require("node:vm");
const crypto = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");
const { createSandbox } = require("./helpers/m2-sandbox.js");

const ROOT = path.resolve(__dirname, "..");
const ORIGIN = "https://example.test";

/** Service Worker chạy trong vm với kho cache giả; `net(url)` trả về phản hồi hoặc ném lỗi. */
function makeSw(code, store, net) {
  const on = {};
  const toKey = (r) => { const raw = typeof r === "string" ? r : r.url; return raw.startsWith("http") ? raw : new URL(raw, ORIGIN + "/").href; };
  const cacheOf = (name) => {
    if (!store.has(name)) store.set(name, new Map());
    const m = store.get(name);
    return {
      async match(r, o) {
        const k = toKey(r);
        if (!o || !o.ignoreSearch) return m.get(k);
        for (const [kk, v] of m) if (kk.split("?")[0] === k.split("?")[0]) return v;
        return undefined;
      },
      async put(r, res) { m.set(toKey(r), res); }
    };
  };
  const ctx = {
    URL, Promise, clearTimeout,
    setTimeout: (fn) => setTimeout(fn, 20), // hạn 3 giây rút còn 20 ms
    caches: { open: async (n) => cacheOf(n), keys: async () => [...store.keys()], delete: async (n) => store.delete(n) },
    fetch: async (r) => net(toKey(r)),
    Request: class { constructor(u) { this.url = toKey(u); } },
    Response: { error: () => ({ ok: false, status: 0, type: "error" }) },
    self: {
      location: { origin: ORIGIN }, registration: { scope: ORIGIN + "/" },
      skipWaiting() {}, clients: { claim: async () => {} }, addEventListener: (ev, fn) => { on[ev] = fn; }
    }
  };
  vm.createContext(ctx);
  vm.runInContext(code, ctx);
  return async (ev, request) => {
    const waits = []; let resp;
    on[ev]({ request, waitUntil: (p) => waits.push(p), respondWith: (p) => { resp = p; } });
    const res = resp ? await resp : undefined;
    return { res, done: Promise.all(waits) };
  };
}
const page = (body) => ({ ok: true, status: 200, type: "basic", redirected: false, body, clone() { return this; } });
const nav = { method: "GET", mode: "navigate", url: ORIGIN + "/" };
const get = (p) => ({ method: "GET", mode: "no-cors", url: ORIGIN + p });

function swCode(t) {
  const sb = createSandbox();
  t.after(() => sb.__clearTimers());
  const code = sb.buildWebServiceWorkerJs();
  return { code, cache: /const CACHE = "([^"]+)"/.exec(code)[1] };
}

test("V23.2 SW: máy chủ trả lời chậm thì mở bản đã lưu, bản mới vẫn được lưu ở nền", async (t) => {
  const { code, cache } = swCode(t);
  const store = new Map([[cache, new Map([[ORIGIN + "/", page("đã lưu")]])]]);
  let release;
  const fire = makeSw(code, store, () => new Promise((r) => { release = () => r(page("mới")); }));
  const { res, done } = await fire("fetch", nav);
  assert.equal(res.body, "đã lưu");
  release();
  await done;
  assert.equal(store.get(cache).get(ORIGIN + "/").body, "mới");
});

test("V23.2 SW: mạng nhanh thì dùng bản mạng; chậm mà chưa có bản lưu thì vẫn chờ mạng", async (t) => {
  const { code, cache } = swCode(t);
  const store = new Map([[cache, new Map([[ORIGIN + "/", page("đã lưu")]])]]);
  assert.equal((await makeSw(code, store, async () => page("mới"))("fetch", nav)).res.body, "mới");
  const slow = makeSw(code, new Map(), () => new Promise((r) => setTimeout(() => r(page("mới")), 60)));
  assert.equal((await slow("fetch", nav)).res.body, "mới");
});

test("V23.2 SW: bản mới tải chưa đủ thì giữ bản cũ và mở được khi mất mạng; tải đủ mới dọn", async (t) => {
  const { code, cache } = swCode(t);
  const store = new Map([["hni23-V1.0", new Map([[ORIGIN + "/", page("bản cũ")]])]]);
  let online = (u) => { if (/app-core/.test(u) || u === ORIGIN + "/") throw new Error("rớt mạng"); return page(u); };
  const fire = makeSw(code, store, (u) => online(u));
  await (await fire("install")).done;
  await (await fire("activate")).done;
  assert.ok(store.has("hni23-V1.0"), "thiếu app-core.js / trang chính thì chưa được xóa bản cũ");
  assert.equal((await fire("fetch", nav)).res.body, "bản cũ");
  online = (u) => page(u);
  await (await fire("install")).done;
  await (await fire("activate")).done;
  assert.deepEqual([...store.keys()].filter((k) => k.startsWith("hni23-")), [cache]);
});

test("V23.2 SW: mã app kèm ?v= lấy đúng kho của bản đó, không tải lại mạng", async (t) => {
  const { code, cache } = swCode(t);
  const ver = cache.replace("hni23-", "");
  const store = new Map([
    ["hni23-V1.0", new Map([[ORIGIN + "/app-core.js", page("lõi cũ")]])],
    [cache, new Map([[ORIGIN + "/app-core.js", page("lõi mới")]])]
  ]);
  let calls = 0;
  const fire = makeSw(code, store, async (u) => { calls++; return page("mạng " + u); });
  assert.equal((await fire("fetch", get("/app-core.js?v=V1.0"))).res.body, "lõi cũ");
  assert.equal((await fire("fetch", get("/app-core.js?v=" + ver))).res.body, "lõi mới");
  assert.equal(calls, 0);
  const miss = await fire("fetch", get("/chunk-admin.js?v=" + ver));
  await miss.done;
  assert.equal(calls, 1);
  assert.ok(store.get(cache).has(ORIGIN + "/chunk-admin.js"), "tải rồi thì lưu lại");
  await fire("fetch", get("/chunk-admin.js?v=" + ver));
  assert.equal(calls, 1);
});

test("V23.2: trang và app-core.js lệch bản thì tải lại đúng 1 lần", (t) => {
  const sb = createSandbox();
  t.after(() => sb.__clearTimers());
  const ver = sb.$eval("APP_VERSION");
  let src = "./app-core.js?v=V1.0", reloads = 0;
  const saved = new Map();
  Object.assign(sb, {
    __el: { getAttribute: () => src },
    __reload: () => { reloads++; },
    sessionStorage: { getItem: (k) => (saved.has(k) ? saved.get(k) : null), setItem: (k, v) => saved.set(k, v) }
  });
  sb.$eval(`document.getElementById = (id) => id === "hniCoreScript" ? __el : null; location.reload = __reload;`);
  assert.equal(sb.reloadIfPageAndCoreMismatch(), true);
  assert.equal(sb.reloadIfPageAndCoreMismatch(), false, "không tải lại mãi");
  assert.equal(reloads, 1);
  src = "./app-core.js?v=" + ver; saved.clear();
  assert.equal(sb.reloadIfPageAndCoreMismatch(), false);
  src = null;
  assert.equal(sb.reloadIfPageAndCoreMismatch(), false, "file HTML đơn lẻ không có src");
  assert.equal(reloads, 1);
});

test("V23.2: file HTML đơn lẻ được nhúng mã lõi kèm đúng mã băm CSP", async (t) => {
  const sb = createSandbox();
  t.after(() => sb.__clearTimers());
  Object.assign(sb, { crypto: crypto.webcrypto, TextEncoder });
  const html = `<meta http-equiv="Content-Security-Policy" content="default-src 'self'; script-src 'self' 'sha256-x'"><script id="hni23-cloud-config" type="application/json">{}</script><script id="hniCoreScript" src="./app-core.js?v=V1.0" defer></script>`;
  const code = "const a='$&$1';";
  const out = await sb.embedChunksForStandalone(html, [{ name: "app-core.js", data: code + "\n" }]);
  assert.ok(out.includes(`<script id="hniCoreScript">${code}</script>`));
  assert.ok(out.includes("'sha256-" + crypto.createHash("sha256").update(code).digest("base64") + "'"));
  assert.ok(!out.includes('src="./app-core.js'));
  assert.equal(await sb.embedChunksForStandalone("<html></html>", [{ name: "app-core.js", data: code }]), "<html></html>");
});

test("V23.2: app-core.js tải lỗi thì tự thử lại 3 lần, rồi chờ có mạng", () => {
  const code = fs.readFileSync(path.join(ROOT, "src/js/00-store-switch-guard.js"), "utf8");
  const listeners = {}, timers = [], added = [];
  const box = { textContent: "" };
  const el0 = { id: "hniCoreScript", getAttribute: () => "./app-core.js?v=V9.0", parentNode: { replaceChild: (n) => { n.parentNode = el0.parentNode; n.getAttribute = () => n.src; added.push(n); } } };
  const ctx = {
    window: { addEventListener: (ev, fn) => { (listeners[ev] = listeners[ev] || []).push(fn); } },
    document: { getElementById: () => box, createElement: () => ({}) },
    localStorage: { getItem: () => null, removeItem() {}, length: 0, key: () => null },
    setTimeout: (fn, ms) => timers.push([fn, ms]), Object, JSON, Date
  };
  vm.runInContext(code, vm.createContext(ctx));
  const fail = (el) => listeners.error.forEach((fn) => fn({ target: el }));
  fail({ id: "khac" });
  assert.equal(timers.length, 0);
  let el = el0;
  for (const ms of [1500, 4000, 10000]) {
    fail(el);
    const [fn, w] = timers.pop();
    assert.equal(w, ms);
    fn();
    el = added[added.length - 1];
  }
  assert.equal(el.src, "./app-core.js?v=V9.0&retry=3");
  fail(el);
  assert.equal(timers.length, 0);
  assert.match(box.textContent, /tự thử lại khi có mạng/);
  listeners.online[0]();
  assert.equal(added.length, 4);
});
