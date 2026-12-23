"use strict";

const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const crypto = require("node:crypto");
const { loadMainScriptSource } = require("./main-script.js");

const ROOT = process.env.HNI23_ROOT || path.resolve(__dirname, "../..");

function getVnNoonMs() {
  const start = Date.now();
  const n = new Date(start + 7 * 3600000);
  return Date.UTC(n.getUTCFullYear(), n.getUTCMonth(), n.getUTCDate(), 5, 0, 0);
}

function getVnToday(sb) {
  const vp = sb.vnDateParts(sb.Date.now());
  const td = vp.day, tm = vp.month, ty = vp.year;
  return {
    td,
    tm,
    ty,
    mk: vp.mk,
    ddmmyyyy: `${String(td).padStart(2, "0")}/${String(tm).padStart(2, "0")}/${ty}`
  };
}

function loadCombinedBundle() {
  const swTpl = fs.readFileSync(path.join(ROOT, "src/sw.template.js"), "utf8");
  const verSrc = fs.readFileSync(path.join(ROOT, "src/js/app-version.js"), "utf8");
  const verMatch = verSrc.match(/const APP_VERSION\s*=\s*"([^"]+)"/);
  const appVersion = verMatch ? verMatch[1] : "V12.0";
  const swOut = swTpl.replace(/@@APP_VERSION@@/g, appVersion);
  return loadMainScriptSource({ swTemplate: swOut });
}

const MAIN_SCRIPT = loadCombinedBundle();

function makeMockEl(id, tag = "DIV") {
  const cls = new Set();
  const attrs = new Map();
  const children = [];
  const el = {
    id, tagName: tag, style: { display: "" }, dataset: {}, children,
    classList: {
      add: (...xs) => xs.forEach(x => cls.add(x)),
      remove: (...xs) => xs.forEach(x => cls.delete(x)),
      toggle: (x, f) => (f === undefined ? (cls.has(x) ? (cls.delete(x), false) : (cls.add(x), true)) : (f ? (cls.add(x), true) : (cls.delete(x), false))),
      contains: (x) => cls.has(x)
    },
    get className() { return Array.from(cls).join(" "); },
    set className(v) { cls.clear(); String(v || "").split(/\s+/).filter(Boolean).forEach(x => cls.add(x)); },
    value: "", checked: false, disabled: false, textContent: "", innerHTML: "", title: "",
    setAttribute(k, v) {
      attrs.set(k, String(v));
      if (k === "value") this.value = String(v);
      if (k === "checked") this.checked = true;
      if (k === "disabled") this.disabled = true;
      if (k === "class") this.className = v;
      if (k === "type") this.type = String(v);
    },
    getAttribute(k) { return k === "value" ? this.value : (attrs.get(k) ?? null); },
    removeAttribute(k) {
      attrs.delete(k);
      if (k === "checked") this.checked = false;
      if (k === "disabled") this.disabled = false;
    },
    appendChild(c) { children.push(c); return c; },
    addEventListener() {},
    removeEventListener() {},
    closest() { return null; },
    querySelector() { return null; },
    querySelectorAll() { return []; },
    remove() { this.__removed = true; },
    focus() {}, select() {}, scrollIntoView() {}
  };
  return el;
}

function createSandbox(opts = {}) {
  const ls = new Map();
  const ss = new Map();
  const bodyClasses = new Set();
  const els = new Map();
  const ensureEl = (id, tag = "DIV") => {
    if (!els.has(id)) els.set(id, makeMockEl(id, tag));
    return els.get(id);
  };
  const activeTimers = new Set();
  const scheduledTimers = [];
  const baseSetTimeout = opts.setTimeout || setTimeout;
  const trackedSetTimeout = (fn, ms, ...args) => {
    let rec = null;
    const id = baseSetTimeout((...a) => {
      activeTimers.delete(id);
      if (rec) rec.fired = true;
      fn(...a);
    }, ms, ...args);
    rec = { id, fn, ms: Number(ms) || 0, args, fired: false };
    scheduledTimers.push(rec);
    activeTimers.add(id);
    return id;
  };
  const trackedClearTimeout = (id) => {
    activeTimers.delete(id);
    const rec = scheduledTimers.find(r => r.id === id);
    if (rec) rec.cleared = true;
    clearTimeout(id);
  };

  const document = {
    head: { appendChild: () => {} },
    body: {
      appendChild: () => {},
      removeChild: () => {},
      classList: {
        add: (...xs) => xs.forEach(x => bodyClasses.add(x)),
        remove: (...xs) => xs.forEach(x => bodyClasses.delete(x)),
        toggle: (x, f) => (f ? bodyClasses.add(x) : bodyClasses.delete(x)),
        contains: (x) => bodyClasses.has(x)
      }
    },
    documentElement: opts.documentElement || { cloneNode: () => document.documentElement, outerHTML: "<html></html>", querySelector: () => null, querySelectorAll: () => [] },
    activeElement: null,
    getElementById: (id) => ensureEl(id),
    querySelector: (s) => (s.startsWith("#") ? ensureEl(s.slice(1)) : null),
    querySelectorAll: () => [],
    addEventListener: () => {},
    createElement: (tag) => makeMockEl("", tag.toUpperCase())
  };

  class SandboxURL extends URL {}
  SandboxURL.createObjectURL = URL.createObjectURL ? URL.createObjectURL.bind(URL) : (() => "blob:mock");
  SandboxURL.revokeObjectURL = URL.revokeObjectURL ? URL.revokeObjectURL.bind(URL) : (() => {});

  const sandbox = {
    console, setTimeout: trackedSetTimeout, clearTimeout: trackedClearTimeout, setInterval: () => 0, clearInterval: () => {},
    Date, Math, JSON, Array, Object, String, Number, Boolean, Set, Map, RegExp, Error, Promise, URL: SandboxURL, encodeURIComponent, decodeURIComponent,
    document,
    HTMLElement: class { static [Symbol.hasInstance](/** @type {any} */ o) { return !!o && o.nodeType === 1; } },
    addEventListener: () => {},
    removeEventListener: () => {},
    navigator: { onLine: true, serviceWorker: null },
    location: { protocol: "https:", hostname: "hni23.netlify.app", href: "https://hni23.netlify.app/" },
    localStorage: {
      getItem: (k) => (ls.has(k) ? ls.get(k) : null),
      setItem: (k, v) => ls.set(k, String(v)),
      removeItem: (k) => ls.delete(k),
      clear: () => ls.clear(),
      get length() { return ls.size; },
      key: (i) => Array.from(ls.keys())[i] ?? null
    },
    sessionStorage: {
      getItem: (k) => (ss.has(k) ? ss.get(k) : null),
      setItem: (k, v) => ss.set(k, String(v)),
      removeItem: (k) => ss.delete(k),
      clear: () => ss.clear()
    },
    alert: () => {},
    confirm: () => true,
    prompt: () => "",
    matchMedia: () => ({ matches: false }),
    crypto: globalThis.crypto || crypto.webcrypto,
    TextEncoder, TextDecoder, Blob,
    btoa: (s) => Buffer.from(s, "binary").toString("base64"),
    atob: (s) => Buffer.from(s, "base64").toString("binary")
  };
  sandbox.window = sandbox;
  sandbox.globalThis = sandbox;
  const ctx = vm.createContext(sandbox);
  const pinnedBase = typeof opts.baseNowMs === "number" ? opts.baseNowMs : getVnNoonMs();
  // V19.5: ghim đồng hồ sandbox lúc 12:00 giờ VN (05:00 UTC) để tránh lệch ngày giữa host TZ và cutoff 23:00 giờ VN.
  vm.runInContext(`(() => {
    const RealDate = Date, start = RealDate.now(), base = ${pinnedBase};
    class PinnedDate extends RealDate {
      constructor(...a) { if (a.length === 0) super(base + (RealDate.now() - start)); else super(...a); }
      static now() { return base + (RealDate.now() - start); }
    }
    globalThis.Date = PinnedDate;
  })()`, ctx);
  vm.runInContext(MAIN_SCRIPT, ctx);
  vm.runInContext(`
    var alert = function() {};
    var uiAlert = function() { return Promise.resolve(); };
    var showQuickToast = function() {};
    window.alert = alert;
    window.uiAlert = uiAlert;
    window.showQuickToast = showQuickToast;
  `, ctx);
  sandbox.$eval = (code) => vm.runInContext(code, ctx);
  sandbox.__clearTimers = () => { activeTimers.forEach(id => clearTimeout(id)); activeTimers.clear(); };
  sandbox.__scheduledTimers = scheduledTimers;
  sandbox.__els = els;
  sandbox.__ensureEl = ensureEl;
  sandbox.__ls = ls;
  sandbox.__bodyClasses = bodyClasses;
  return sandbox;
}

function makeMockFbDb(initialData = {}, opts = {}) {
  const tree = JSON.parse(JSON.stringify(initialData));
  const listeners = [];
  const ops = [];
  const getAt = (pathStr) => {
    const parts = pathStr.split("/").filter(Boolean);
    let cur = tree;
    for (const p of parts) {
      if (!cur || typeof cur !== "object" || !(p in cur)) return null;
      cur = cur[p];
    }
    return cur === undefined ? null : JSON.parse(JSON.stringify(cur));
  };
  const setAt = (pathStr, val) => {
    const parts = pathStr.split("/").filter(Boolean);
    if (!parts.length) return;
    let cur = tree;
    for (let i = 0; i < parts.length - 1; i++) {
      if (!cur[parts[i]] || typeof cur[parts[i]] !== "object") {
        if (val === null) return;
        cur[parts[i]] = {};
      }
      cur = cur[parts[i]];
    }
    const last = parts[parts.length - 1];
    if (val === null || val === undefined) {
      delete cur[last];
      for (let depth = parts.length - 1; depth >= 1; depth--) {
        let pObj = tree;
        for (let j = 0; j < depth - 1; j++) pObj = pObj[parts[j]];
        const key = parts[depth - 1];
        if (pObj[key] && typeof pObj[key] === "object" && Object.keys(pObj[key]).length === 0) delete pObj[key];
        else break;
      }
    } else cur[last] = JSON.parse(JSON.stringify(val));
  };
  const makeRef = (pathStr) => {
    const refObj = {
      path: pathStr,
      orderByKey: () => refObj,
      startAt: () => refObj,
      limitToLast: () => refObj,
      once: async () => {
        if (opts.onOnce) await opts.onOnce(pathStr);
        const v = getAt(pathStr);
        // forEach duyệt con theo thứ tự khóa như Firebase; trả true thì dừng
        const forEach = (cb) => Object.keys(v && typeof v === "object" ? v : {}).sort().some(k => cb({ key: k, val: () => v[k] }) === true);
        return { key: pathStr.split("/").pop(), val: () => v, forEach };
      },
      child: (p) => makeRef(`${pathStr}/${p}`),
      on: (event, cb) => { listeners.push({ path: pathStr, event, cb }); },
      off: () => {
        for (let i = listeners.length - 1; i >= 0; i--) {
          if (listeners[i].path === pathStr) listeners.splice(i, 1);
        }
      },
      set: async (val) => {
        ops.push({ type: "set", path: pathStr, val });
        if (opts.onWrite) await opts.onWrite("set", pathStr, val);
        setAt(pathStr, val);
      },
      update: async (map) => {
        ops.push({ type: "update", path: pathStr, keys: Object.keys(map), map: JSON.parse(JSON.stringify(map)) });
        if (opts.onWrite) await opts.onWrite("update", pathStr, map);
        Object.keys(map).forEach(k => setAt(pathStr ? `${pathStr}/${k}` : k, map[k]));
      },
      remove: async () => {
        ops.push({ type: "remove", path: pathStr });
        if (opts.onWrite) await opts.onWrite("remove", pathStr, null);
        setAt(pathStr, null);
      },
      transaction: async (updater) => {
        ops.push({ type: "tx", path: pathStr });
        if (opts.onWrite) await opts.onWrite("tx", pathStr, null);
        const cur = getAt(pathStr);
        const next = updater(cur);
        if (next === undefined) return { committed: false, snapshot: { val: () => cur } };
        setAt(pathStr, next);
        return { committed: true, snapshot: { val: () => getAt(pathStr) } };
      }
    };
    return refObj;
  };
  const emit = (pathStr, event, val, keyOpt) => {
    const key = keyOpt !== undefined ? String(keyOpt) : pathStr.split("/").pop();
    const snap = { key, val: () => (val === undefined ? null : JSON.parse(JSON.stringify(val))) };
    listeners.slice().forEach(l => {
      if (l.path === pathStr && l.event === event) l.cb(snap);
    });
  };
  return { tree, ops, listeners, ref: (p) => makeRef(p), getAt, setAt, emit };
}

module.exports = {
  ROOT,
  getVnNoonMs,
  getVnToday,
  makeMockEl,
  createSandbox,
  makeMockFbDb
};
