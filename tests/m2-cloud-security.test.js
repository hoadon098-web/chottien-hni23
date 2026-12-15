"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const { loadMainScriptSource } = require("./helpers/main-script.js");
const crypto = require("node:crypto");

const ROOT = process.env.HNI23_ROOT || path.resolve(__dirname, "..");

// Luôn dựng từ mã nguồn (bản build thật không còn gắn hàm lên globalThis); init() có sẵn ở __testableInit.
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
        return { key: pathStr.split("/").pop(), val: () => v };
      },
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

test("Cross-milestone #1: hasSingleDayMeaningfulData includes d.sharedReports, survives reload, and pushes dayShared", async (t) => {
  const sb = createSandbox();
  t.after(() => sb.__clearTimers());
  sb.saveCloudCfgToStorage({ apiKey: "AIzaSyTest", databaseURL: "https://test-default-rtdb.asia-southeast1.firebasedatabase.app", storeId: "HNI23" });
  sb.$eval(`
    cloudUser = { uid: "u0", email: "phuong@hni23.vn" };
    cloudServerRole = "staff";
    cloudServerRoleChecked = true;
    cloudStaffPinnedSlot = 0;
    currentYear = 2026; currentMonth = 12; currentTab = "day-7";
  `);

  const emptyDay = sb.createEmptyDay();
  assert.equal(sb.hasSingleDayMeaningfulData(emptyDay), false, "Blank day is not meaningful");

  emptyDay.sharedReports = {
    erp: { text: "700102 | Le Ngoc Toan | 12000000", fileName: "erp.xlsx", uploadedAt: 1700000000000, by: "phuong" }
  };
  assert.equal(sb.hasSingleDayMeaningfulData(emptyDay), true, "Day with only sharedReports.erp is meaningful");

  const emptyWithBccs = sb.createEmptyDay();
  emptyWithBccs.sharedReports = {
    bccs: { text: "Mã hàng\tMặt hàng\n2200240005 | NV - A\n", fileName: "bccs.xlsx", uploadedAt: 1700000000000, by: "phuong" }
  };
  assert.equal(sb.hasSingleDayMeaningfulData(emptyWithBccs), true, "Day with only sharedReports.bccs is meaningful");

  const emptyWithDataProp = sb.createEmptyDay();
  emptyWithDataProp.sharedReports = {
    erp: { data: "700102 | Phuong | 5000000", fileName: "erp.xlsx", uploadedAt: 1700000000000, by: "phuong" }
  };
  assert.equal(sb.hasSingleDayMeaningfulData(emptyWithDataProp), true, "Day with sharedReports.erp.data is meaningful");
  const blankSharedOnly = sb.createEmptyDay();
  blankSharedOnly.sharedReports = { erp: { text: "   ", data: "   " } };
  assert.equal(sb.hasSingleDayMeaningfulData(blankSharedOnly), false, "Blank sharedReports text/data is not meaningful");

  // Survives buildCompactDbForStorage() + persistDbToLocalStorage() + loadDB() reload
  sb.$eval(`
    const m = ensureMonth();
    m.days[7] = ${JSON.stringify(emptyDay)};
    persistDbToLocalStorage();
    db = {};
    db = loadDB();
  `);
  assert.ok(sb.$eval(`db["2026-12"].days[7].sharedReports.erp.text`).includes("Le Ngoc Toan"), "sharedReports survives compact storage reload");

  // Staff pushDirtyChangesToCloud pushes dayShared/7 even when day has ONLY sharedReports
  const mockDb = makeMockFbDb({});
  sb.__mockDb = mockDb;
  sb.$eval(`
    fbDb = window.__mockDb;
    cloudPendingDirtyKeys.add("2026-12/day/7");
  `);
  await sb.pushDirtyChangesToCloud(true);
  const pushedSh = mockDb.getAt("stores/HNI23/months/2026-12/dayShared/7");
  assert.ok(pushedSh && typeof pushedSh.payload === "string", "dayShared/7 pushed to Cloud");
  assert.ok(JSON.parse(pushedSh.payload).sharedReports.erp.text.includes("Le Ngoc Toan"));

  // Manager C1 pruning must NOT delete a day that holds sharedReports
  sb.$eval(`
    cloudUser = { uid: "u-mgr", email: "mgr@hni23.vn" };
    cloudServerRole = "manager";
    cloudStaffPinnedSlot = null;
    cloudLastSyncedMap["2026-12/day/7"] = JSON.stringify(extractDayForCloud(createEmptyDay()));
    cloudPendingDirtyKeys.add("2026-12/day/7");
  `);
  await sb.pushDirtyChangesToCloud(true);
  assert.ok(mockDb.getAt("stores/HNI23/months/2026-12/days/7"), "Manager keeps day 7 when sharedReports present");
  sb.__clearTimers();
});

test("Cross-milestone #2 & #3: getStaffSlipBccsLines resets cur=-1 on null-null pipe headers & getStaffSlipCardLines matches 7-part format", (t) => {
  const sb = createSandbox();
  t.after(() => sb.__clearTimers());
  const m = sb.ensureMonth();
  m.staff[2] = { name: "Trang", fullName: "Nguyễn Thu Trang", erpCode: "700101", erpHashes: [], bccs: "NVTRANG" };
  const d = sb.createEmptyDay();
  const bccsText = [
    "STT\tMã hàng\tMặt hàng\tSố lượng\tTiền có VAT\tTổng tiền\tVụ việc tài chính",
    "2200240005 | NVTRANG_HNI - Nguyễn Thu Trang",
    "1\tSIM4G\tSIM 4G\t1\t50000\t50000\t",
    "2200240005 | null - null",
    "2\tDS_DD\tĐổi sim của null\t1\t80000\t80000\t",
    "2200240005 | - - -",
    "3\tSIM_X\tSIM rỗng\t1\t90000\t90000\t",
    "Tổng cộng\t\t\t\t220000",
    "4\tTRAIL\tDòng sau tổng\t1\t10000\t10000\t"
  ].join("\n");
  d.sharedReports = { bccs: { text: bccsText, fileName: "bccs.xlsx", uploadedAt: Date.now(), by: "mgr" } };

  const lines = sb.getStaffSlipBccsLines(m, d, 1, 2);
  assert.equal(lines.length, 1, "Only Trang's own item appears; null-null and - - - do not bleed");
  assert.equal(lines[0].amount, 50000);
  assert.ok(lines[0].text.includes("SIM4G"));

  // Card 7-part pipe-delimited compatibility
  d.cardItems = [{
    id: "card_1", key: "vnpay", staffIdx: 2, amount: 500000,
    detail: "01/12/2026 | MP_01 | HNI23 | 700101-Trang | Nguyễn Văn Khách | HD_CA_THE_01 | Payoo"
  }];
  const cardLines = sb.getStaffSlipCardLines(d, "vnpay", 2);
  assert.equal(cardLines.length, 1);
  assert.equal(cardLines[0].text, "MP_01 • Nguyễn Văn Khách • HD_CA_THE_01");
  assert.equal(cardLines[0].amount, 500000);
  sb.__clearTimers();
});

test("C1: finishResetMonth deletes multi-path cloud nodes cleanly, preserves offline reset, and avoids empty meta resurrection", async (t) => {
  const sb = createSandbox();
  t.after(() => sb.__clearTimers());
  sb.saveCloudCfgToStorage({ apiKey: "AIzaSyTest", databaseURL: "https://test-default-rtdb.asia-southeast1.firebasedatabase.app", storeId: "HNI23" });
  sb.$eval(`
    cloudUser = { uid: "u-region", email: "admin@hni23.vn" };
    cloudServerRole = "region";
    cloudServerRoleChecked = true;
    cloudConnected = true;
    currentYear = 2026; currentMonth = 12; currentTab = "day-6";
  `);
  const m = sb.ensureMonth();
  m.days[6].vals.erp[0] = 500000;
  m.staff[0].name = "Custom Name";
  const mockDb = makeMockFbDb({
    stores: {
      HNI23: {
        months: {
          "2026-12": {
            meta: { payload: JSON.stringify(sb.extractMonthMetaForCloud(m)), updatedAt: 100 },
            metaStaff: { payload: "{}", updatedAt: 100 },
            days: { "6": { payload: JSON.stringify(sb.extractDayForCloud(m.days[6])), updatedAt: 100 } },
            dayPublic: { "6": { payload: "{}", updatedAt: 100 } },
            daySlots: { "0": { "6": { payload: "{}", updatedAt: 100 } } }
          }
        }
      }
    }
  });
  sb.__mockDb = mockDb;
  sb.$eval(`
    fbDb = window.__mockDb;
    uiPrompt = async () => "XOA";
    downloadBlobFile = () => {};
    renderTabs = () => {};
    renderApp = () => {};
    cloudLastSyncedMap["2026-12/meta"] = "old";
    cloudLastSyncedMap["2026-12/day/6"] = "old";
    cloudLastSlotSyncedMap["2026-12/dayStaff/6/0"] = '{"slot":0}';
    cloudLastSharedSyncedMap["2026-12/dayShared/6"] = '{"cardPool":[]}';
  `);

  await sb.finishResetMonth("2026-12");

  assert.equal(mockDb.ops.some(o => o.type === "remove"), false);
  const up = mockDb.ops.find(o => o.type === "update" && o.path === "stores/HNI23");
  assert.ok(up);
  assert.equal(up.map["months/2026-12/meta"], null);
  assert.equal(up.map["months/2026-12/metaStaff"], null);
  assert.equal(up.map["months/2026-12/dayPublic"], null);
  assert.equal(up.map["months/2026-12/daySlots"], null);
  assert.equal(up.map["months/2026-12/days/6"], null);
  assert.equal(mockDb.getAt("stores/HNI23/months/2026-12"), null);
  assert.equal(sb.$eval(`cloudLastSyncedMap["2026-12/meta"]`), undefined);
  assert.equal(sb.$eval(`cloudLastSlotSyncedMap["2026-12/dayStaff/6/0"]`), undefined);
  assert.equal(sb.$eval(`cloudLastSharedSyncedMap["2026-12/dayShared/6"]`), undefined);
  assert.equal(sb.$eval(`cloudForceOverwriteKeys.has("2026-12/meta")`), false);

  mockDb.ops.length = 0;
  await sb.pushDirtyChangesToCloud(true);
  assert.equal(mockDb.getAt("stores/HNI23/months/2026-12/meta"), null);
  assert.equal(mockDb.getAt("stores/HNI23/months/2026-12/metaStaff"), null);

  sb.$eval(`
    db["2026-11"] = ensureRemoteMonthContainer("2026-11");
    db["2026-11"].days[3].vals.erp[0] = 100000;
  `);
  mockDb.setAt("stores/HNI23/months/2026-11/meta", { payload: "{}" });
  mockDb.setAt("stores/HNI23/months/2026-11/days/3", { payload: "{}" });
  sb.__failDb = makeMockFbDb(mockDb.tree, { onWrite: async () => { throw new Error("network_offline"); } });
  sb.$eval(`fbDb = window.__failDb;`);
  await sb.finishResetMonth("2026-11");
  assert.ok(sb.readPendingResetMonths().includes("2026-11"));
  sb.applyCloudBranchesToLocal({ months: { "2026-11": { meta: { payload: JSON.stringify(sb.extractMonthMetaForCloud({ prevERP: 999 })) } } }, minQueriedMk: "2026-01" });
  assert.equal(sb.$eval(`db["2026-11"]`), undefined);
  sb.$eval(`if (cloudSyncTimer) { clearTimeout(cloudSyncTimer); cloudSyncTimer = null; } fbDb = window.__mockDb;`);
  await sb.pushDirtyChangesToCloud(true);
  assert.equal(sb.readPendingResetMonths().includes("2026-11"), false);
  assert.equal(mockDb.getAt("stores/HNI23/months/2026-11"), null);
  sb.$eval(`if (cloudSyncTimer) { clearTimeout(cloudSyncTimer); cloudSyncTimer = null; }`);
  sb.__clearTimers();
});

test("C1 + C4: empty day pruning, applyRemoteDayRemoval, live meta removal, reconciliation, and signOut cache clear", async (t) => {
  const sb = createSandbox();
  t.after(() => sb.__clearTimers());
  sb.saveCloudCfgToStorage({ apiKey: "AIzaSyTest", databaseURL: "https://test-default-rtdb.asia-southeast1.firebasedatabase.app", storeId: "HNI23" });
  sb.$eval(`
    cloudUser = { uid: "u-mgr", email: "mgr@hni23.vn" };
    cloudServerRole = "manager";
    cloudServerRoleChecked = true;
    currentYear = 2026; currentMonth = 12; currentTab = "day-5";
  `);
  const m = sb.ensureMonth();
  m.days[5].vals.erp[0] = 200000;
  const d5Str = JSON.stringify(sb.extractDayForCloud(m.days[5]));
  const mockDb = makeMockFbDb({
    stores: {
      HNI23: {
        months: {
          "2026-12": {
            days: { "5": { payload: d5Str, updatedAt: 100 } },
            dayPublic: { "5": { payload: "{}", updatedAt: 100 } },
            daySlots: { "0": { "5": { payload: "{}", updatedAt: 100 } } },
            dayStaff: { "5": { "0": { payload: "{}", updatedAt: 100 } } },
            dayShared: { "5": { payload: "{}", updatedAt: 100 } }
          }
        }
      }
    }
  });
  sb.__mockDb = mockDb;
  sb.$eval(`
    fbDb = window.__mockDb;
    cloudLastSyncedMap["2026-12/day/5"] = ${JSON.stringify(d5Str)};
    db["2026-12"].days[5] = createEmptyDay();
    cloudPendingDirtyKeys.add("2026-12/day/5");
  `);
  await sb.pushDirtyChangesToCloud(true);
  assert.equal(mockDb.getAt("stores/HNI23/months/2026-12/days/5"), null);
  assert.equal(mockDb.getAt("stores/HNI23/months/2026-12/dayPublic/5"), null);
  assert.equal(mockDb.getAt("stores/HNI23/months/2026-12/daySlots/0/5"), null);
  assert.equal(mockDb.getAt("stores/HNI23/months/2026-12/dayStaff/5"), null);
  assert.equal(mockDb.getAt("stores/HNI23/months/2026-12/dayShared/5"), null);

  sb.$eval(`
    db["2026-12"].days[8].vals.erp[0] = 777000;
    cloudLastSyncedMap["2026-12/day/8"] = JSON.stringify(extractDayForCloud(createEmptyDay()));
    cloudRemoteDayPublicCache["2026-12"] = { "8": { payload: "{}" } };
    cloudRemoteDaySlotProjCache["2026-12"] = { "8": { "0": { payload: "{}" } } };
    cloudRemoteDayStaffCache["2026-12"] = { "8": { "0": { payload: "{}" } } };
    cloudRemoteDaySharedCache["2026-12"] = { "8": { payload: "{}" } };
    cloudLastSlotSyncedMap["2026-12/dayStaff/8/0"] = "{}";
    cloudLastSharedSyncedMap["2026-12/dayShared/8"] = "{}";
    addStaffPendingSlot("2026-12", 8, 0);
  `);
  assert.equal(sb.applyRemoteDayRemoval("2026-12", "8"), true);
  assert.equal(sb.$eval(`db["2026-12"].days[8].vals.erp[0]`), 0);
  assert.equal(sb.$eval(`cloudRemoteDayPublicCache["2026-12"]["8"]`), undefined);
  assert.equal(sb.$eval(`cloudRemoteDaySlotProjCache["2026-12"]["8"]`), undefined);
  assert.equal(sb.$eval(`cloudRemoteDayStaffCache["2026-12"]["8"]`), undefined);
  assert.equal(sb.$eval(`cloudRemoteDaySharedCache["2026-12"]["8"]`), undefined);
  assert.ok(sb.getCloudConflictBackups().length >= 1);

  sb.$eval(`
    const m11 = ensureRemoteMonthContainer("2026-11");
    m11.days[2].vals.erp[0] = 111000;
    m11.days[4].vals.erp[0] = 444000;
    cloudLastSyncedMap["2026-11/meta"] = JSON.stringify(extractMonthMetaForCloud(m11));
    cloudLastSyncedMap["2026-11/day/2"] = JSON.stringify(extractDayForCloud(m11.days[2]));
    cloudLastSyncedMap["2026-11/day/4"] = JSON.stringify(extractDayForCloud(createEmptyDay()));
    renderTabs = () => {}; renderApp = () => {}; updateAuthButtons = () => {}; updateCloudStatusUI = () => {};
  `);
  sb.applyCloudBranchesToLocal({ months: {}, minQueriedMk: "2026-10" });
  assert.equal(sb.$eval(`db["2026-11"].days[2].vals.erp[0]`), 0);
  assert.equal(sb.$eval(`db["2026-11"].days[4].vals.erp[0]`), 444000);

  await sb.signOutFirebaseCloud("", { silent: true, skipFlush: true });
  assert.deepEqual(sb.$eval(`Object.keys(cloudRemoteDayStaffCache)`), []);
  assert.deepEqual(sb.$eval(`Object.keys(cloudRemoteDaySharedCache)`), []);
  assert.deepEqual(sb.$eval(`Object.keys(cloudRemoteDayPublicCache)`), []);
  assert.deepEqual(sb.$eval(`Object.keys(cloudRemoteDaySlotProjCache)`), []);
  assert.deepEqual(sb.$eval(`Object.keys(cloudLastSlotSyncedMap)`), []);
  assert.deepEqual(sb.$eval(`Object.keys(cloudLastSharedSyncedMap)`), []);
  sb.__clearTimers();
});

test("C2 + C3 + S2-#8: staff switch slot preservation, queued Manager dayRemoved server verification, and preview exit flush", async (t) => {
  const sb = createSandbox();
  t.after(() => sb.__clearTimers());
  sb.saveCloudCfgToStorage({ apiKey: "AIzaSyTest", databaseURL: "https://test-default-rtdb.asia-southeast1.firebasedatabase.app", storeId: "HNI23" });
  sb.$eval(`
    cloudUser = { uid: "u-staff", email: "counter@hni23.vn" };
    cloudServerRole = "staff";
    cloudServerRoleChecked = true;
    cloudStaffPinnedSlot = "*";
    currentYear = 2026; currentMonth = 12; currentTab = "day-6";
    const m = ensureMonth();
    m.staff[0] = { name: "An", fullName: "An", erpCode: "", erpHashes: [computeErpTokenHash("111111")], bccs: "" };
    m.staff[1] = { name: "Binh", fullName: "Binh", erpCode: "", erpHashes: [computeErpTokenHash("222222")], bccs: "" };
    staffSelfEditCtx.erpCode = "111111";
    m.days[6].vals.erp[0] = 500000;
    recordStaffPendingFromDirty("2026-12/day/6");
    lockStaffSelfEditNow(true);
    staffSelfEditCtx.erpCode = "222222";
  `);
  assert.deepEqual(Array.from(sb.getStaffWriterSlots("2026-12", 6)).sort(), [0, 1]);

  sb.applyRemoteDayPublicNode("2026-12", "6", { payload: JSON.stringify(sb.extractDayPublicForCloud(sb.createEmptyDay())), updatedAt: 100 });
  assert.equal(sb.$eval(`db["2026-12"].days[6].vals.erp[0]`), 500000);
  assert.equal(sb.$eval(`JSON.parse(cloudLastSyncedMap["2026-12/day/6"]).vals.erp[0]`), 0);

  const dTmp = sb.createEmptyDay();
  dTmp.vals.erp[1] = 300000;
  sb.applyRemoteDaySlotProjectionNode("2026-12", "6", 1, { payload: JSON.stringify(sb.extractStaffSlotSlice(dTmp, 1)), updatedAt: 101 });
  assert.equal(sb.$eval(`db["2026-12"].days[6].vals.erp[0]`), 500000);
  assert.equal(sb.$eval(`db["2026-12"].days[6].vals.erp[1]`), 300000);

  const mockDb = makeMockFbDb({}, {
    onWrite: async (type, pathStr) => {
      if ((type === "set" || type === "tx") && pathStr.endsWith("/dayStaff/6/0")) {
        sb.$eval(`db["2026-12"].days[6].vals.erp[1] = 400000; addStaffPendingSlot("2026-12", 6, 1);`);
      }
    }
  });
  sb.__mockDb = mockDb;
  sb.$eval(`fbDb = window.__mockDb; cloudPendingDirtyKeys.add("2026-12/day/6");`);
  await sb.pushDirtyChangesToCloud(true);
  assert.equal(JSON.parse(mockDb.getAt("stores/HNI23/months/2026-12/dayStaff/6/0").payload).vals.erp, 500000);
  assert.deepEqual(Array.from(sb.readStaffPendingSlots()["2026-12/6"]), [1]);
  assert.equal(sb.$eval(`cloudPushNeedsRetry || cloudSyncTimer !== null`), true);
  sb.$eval(`if (cloudSyncTimer) { clearTimeout(cloudSyncTimer); cloudSyncTimer = null; }`);

  await sb.pushDirtyChangesToCloud(true);
  assert.equal(sb.readStaffPendingSlots()["2026-12/6"], undefined);
  assert.equal(JSON.parse(mockDb.getAt("stores/HNI23/months/2026-12/dayStaff/6/1").payload).vals.erp, 400000);
  assert.equal(sb.$eval(`db["2026-12"].days[6].vals.erp[0]`), 0);
  assert.equal(sb.$eval(`db["2026-12"].days[6].vals.erp[1]`), 400000);

  // Queued Manager dayRemoved verification in finally: present on server -> preserved; deleted on server -> wiped
  sb.$eval(`
    cloudServerRole = "manager";
    renderTabs = () => {}; renderApp = () => {}; updateAuthButtons = () => {}; updateCloudStatusUI = () => {};
    db["2026-12"].days[6].vals.erp[0] = 600000;
    db["2026-12"].days[7].vals.erp[0] = 700000;
    cloudLastSyncedMap["2026-12/day/6"] = JSON.stringify(extractDayForCloud(createEmptyDay()));
    cloudLastSyncedMap["2026-12/day/7"] = JSON.stringify(extractDayForCloud(createEmptyDay()));
    cloudPendingDirtyKeys.add("2026-12/day/6");
    cloudPendingDirtyKeys.add("2026-12/day/7");
  `);
  const mgrQueuedDb = makeMockFbDb(mockDb.tree, {
    onWrite: async (type, pathStr) => {
      if (type === "tx" && pathStr.endsWith("/days/6")) {
        sb.$eval(`cloudQueuedRemoteNodes["2026-12/day/6"] = { kind: "dayRemoved", mk: "2026-12", dk: "6" };`);
      } else if (type === "tx" && pathStr.endsWith("/days/7")) {
        sb.$eval(`cloudQueuedRemoteNodes["2026-12/day/7"] = { kind: "dayRemoved", mk: "2026-12", dk: "7" };`);
      }
    },
    onOnce: async (pathStr) => {
      if (pathStr.endsWith("/days/7")) mgrQueuedDb.setAt(pathStr, null);
    }
  });
  sb.__mgrQueuedDb = mgrQueuedDb;
  sb.$eval(`fbDb = window.__mgrQueuedDb;`);
  await sb.pushDirtyChangesToCloud(true);
  await new Promise(r => setTimeout(r, 30));
  assert.equal(sb.$eval(`db["2026-12"].days[6].vals.erp[0]`), 600000, "Day 6 committed on server -> queued dayRemoved preserves");
  assert.equal(sb.$eval(`db["2026-12"].days[7].vals.erp[0]`), 0, "Day 7 deleted on server -> queued dayRemoved wipes");

  // S2-#8: preview exit flushes cloudForceOverwriteKeys
  sb.$eval(`
    cloudServerRole = "manager";
    managerPreviewStaffMode = true;
    previewDeferredCloudPull = false;
    previewSavedRealDbJson = JSON.stringify(db);
    cloudForceOverwriteKeys.add("2026-12/day/6");
    renderTabs = () => {}; renderApp = () => {}; updateAuthButtons = () => {}; updateCloudStatusUI = () => {};
    attachCloudRealtimeListeners = () => {};
    if (cloudSyncTimer) { clearTimeout(cloudSyncTimer); cloudSyncTimer = null; }
  `);
  sb.toggleManagerStaffPreview(false);
  assert.equal(sb.$eval(`cloudSyncTimer !== null`), true);
  sb.$eval(`if (cloudSyncTimer) { clearTimeout(cloudSyncTimer); cloudSyncTimer = null; }`);
  sb.__clearTimers();
});

test("S3-C8: concurrent CCQ claims prevent double-counting in dayShared tx, mergeDayThreeWay, and overlays", async (t) => {
  const sb = createSandbox();
  t.after(() => sb.__clearTimers());
  sb.saveCloudCfgToStorage({ apiKey: "AIzaSyTest", databaseURL: "https://test-default-rtdb.asia-southeast1.firebasedatabase.app", storeId: "HNI23" });
  sb.$eval(`
    cloudUser = { uid: "u-staff2", email: "b@hni23.vn" };
    cloudServerRole = "staff";
    cloudServerRoleChecked = true;
    currentYear = 2026; currentMonth = 12; currentTab = "day-6";
    const m = ensureMonth();
    m.staff[0] = { name: "An", fullName: "An", erpCode: "", erpHashes: [computeErpTokenHash("111111")], bccs: "" };
    m.staff[1] = { name: "Binh", fullName: "Binh", erpCode: "", erpHashes: [computeErpTokenHash("222222")], bccs: "" };
    staffSelfEditCtx.erpCode = "222222";
    const baseDay = createEmptyDay();
    baseDay.bccsCcqItems = [{ id: "ccq_1", label: "CCQ A", amount: 55000, status: "pending", assignedStaffIdx: -1, applied: false }];
    cloudLastSyncedMap["2026-12/day/6"] = JSON.stringify(extractDayForCloud(baseDay));
    m.days[6] = JSON.parse(JSON.stringify(baseDay));
    m.days[6].vals.dv098[1] = 55000;
    m.days[6].bccsCcqItems[0] = { id: "ccq_1", label: "CCQ A", amount: 55000, status: "applied", assignedStaffIdx: 1, applied: true };
    addStaffPendingSlot("2026-12", 6, 1);
  `);

  const baseDay = sb.createEmptyDay();
  baseDay.bccsCcqItems = [{ id: "ccq_1", label: "CCQ A", amount: 55000, status: "pending", assignedStaffIdx: -1, applied: false }];
  const remoteSh = sb.extractSharedDaySlice(baseDay);
  remoteSh.bccsCcqItems[0] = { id: "ccq_1", label: "CCQ A", amount: 55000, status: "applied", assignedStaffIdx: 0, applied: true };
  const mockDb = makeMockFbDb({
    stores: { HNI23: { months: { "2026-12": { dayShared: { "6": { payload: JSON.stringify(remoteSh), updatedAt: 200, updatedBy: "a@hni23.vn", clientId: "OTHER" } } } } } }
  });
  sb.__mockDb = mockDb;
  sb.$eval(`fbDb = window.__mockDb; cloudPendingDirtyKeys.add("2026-12/day/6");`);
  await sb.pushDirtyChangesToCloud(true);

  assert.equal(sb.$eval(`db["2026-12"].days[6].vals.dv098[1]`), 0);
  assert.equal(sb.$eval(`db["2026-12"].days[6].bccsCcqItems[0].assignedStaffIdx`), 0);
  const pushedSlot1 = mockDb.getAt("stores/HNI23/months/2026-12/dayStaff/6/1");
  if (pushedSlot1) assert.equal(JSON.parse(pushedSlot1.payload).vals.dv098, 0);

  const dOv = sb.createEmptyDay();
  dOv.bccsCcqItems = [{ id: "ccq_x", label: "X", amount: 40000, status: "pending", assignedStaffIdx: -1, applied: false }];
  dOv.slotMergedAt = { "1": 150 };
  dOv.vals.dv098[1] = 40000;
  sb.$eval(`
    cloudServerRole = "manager";
    cloudRemoteDayStaffCache["2026-12"] = {
      "7": { "1": { payload: ${JSON.stringify(JSON.stringify({ slot: 1, vals: { dv098: 40000 }, ccqApplied: [{ id: "ccq_x", amount: 40000 }] }))}, updatedAt: 150 } }
    };
  `);
  const ovRes = sb.applySharedOverlayToDay(dOv, { payload: JSON.stringify({ bccsCcqItems: [{ id: "ccq_x", label: "X", amount: 40000, status: "applied", assignedStaffIdx: 0, applied: true }] }), updatedAt: 200 }, "2026-12", "7");
  assert.equal(ovRes.day.vals.dv098[1], 0);
  assert.equal(ovRes.ccqAdjusted, true);

  const dStCheck = sb.createEmptyDay();
  dStCheck.bccsCcqItems = [{ id: "ccq_y", label: "Y", amount: 25000, status: "skipped", assignedStaffIdx: -1, applied: false }];
  const stRes = sb.applyStaffSlotOverlayToDay(dStCheck, 2, {
    payload: JSON.stringify({ slot: 2, vals: { dv098: 25000 }, ccqApplied: [{ id: "ccq_y", amount: 25000 }] }),
    updatedAt: 300
  });
  assert.equal(stRes.day.vals.dv098[2], 0);
  sb.__clearTimers();
});

test("C6 + C7 + C9 + Export fixes: fail-closed gate, portable HTML scrub, config whitelist, Rules/SW, XML control chars", async (t) => {
  const sb = createSandbox();
  t.after(() => sb.__clearTimers());
  sb.saveCloudCfgToStorage({ apiKey: "AIzaSyTest", databaseURL: "https://test-default-rtdb.asia-southeast1.firebasedatabase.app", storeId: "HNI23", requireCloudLogin: true });
  sb.$eval(`
    initLocalServerMode = async () => {};
    restoreRememberedHandles = async () => {};
    initCloudSyncOnBoot = async () => false;
    startAutoUpdateWatcher = () => {};
    cloudUser = { uid: "u1", email: "m@hni23.vn" };
    cloudServerRole = null;
    cloudServerRoleChecked = false;
    cloudRoleFetchFailed = false;
    cloudBootBranchesChecked = false;
    document.getElementById("app").innerHTML = "SECRET";
    document.getElementById("tabsBar").innerHTML = "TABS";
  `);
  await sb.__testableInit();
  assert.equal(sb.__els.get("app").innerHTML, "");
  assert.equal(sb.__els.get("tabsBar").innerHTML, "");
  assert.equal(sb.document.body.classList.contains("cloud-gate-locked"), true);

  // C7 + C9
  const idMap = new Map();
  const reg = (id, tag = "DIV") => { const el = makeMockEl(id, tag); idMap.set("#" + id, el); return el; };
  ["#clearStaffSel", "#extraStaffDesc", "#ssNoteInp", "#hoManagerSelect", "#chkRememberManagerSession", "#btnHd098Download", "#hd098Preview", "#toRoiFrameHost", "#lblConflictCount", "#hni23-cloud-config", "#hni23-embedded-data"].forEach(s => reg(s.slice(1)));
  idMap.get("#clearStaffSel").innerHTML = "<option>Secret</option>";
  idMap.get("#extraStaffDesc").innerHTML = "PII";
  idMap.get("#ssNoteInp").value = "Secret note";
  idMap.get("#hoManagerSelect").value = "__CUSTOM__";
  idMap.get("#chkRememberManagerSession").checked = true;
  idMap.get("#btnHd098Download").disabled = false;
  idMap.get("#hd098Preview").style.display = "block";
  idMap.get("#toRoiFrameHost").innerHTML = "<iframe></iframe>";
  idMap.get("#lblConflictCount").textContent = "7";
  const docRoot = { cloneNode: () => docRoot, querySelector: (s) => idMap.get(s) || null, querySelectorAll: () => [], get outerHTML() { return "<html><body></body></html>"; } };
  const sbDom = createSandbox({ documentElement: docRoot });
  t.after(() => sbDom.__clearTimers());
  sbDom.buildCleanPortableHTMLString({ __hni23_snapshot: true, db: {} }, { requireCloudLogin: true });
  assert.equal(idMap.get("#clearStaffSel").innerHTML, "");
  assert.equal(idMap.get("#extraStaffDesc").innerHTML, "");
  assert.equal(idMap.get("#ssNoteInp").value, "");
  assert.equal(idMap.get("#hoManagerSelect").value, "Lê Ngọc Toán");
  assert.equal(idMap.get("#chkRememberManagerSession").checked, false);
  assert.equal(idMap.get("#btnHd098Download").disabled, true);
  assert.equal(idMap.get("#hd098Preview").style.display, "none");
  assert.equal(idMap.get("#toRoiFrameHost").innerHTML, "");
  assert.equal(idMap.get("#lblConflictCount").textContent, "0");

  sbDom.buildWebAppHtmlForExport({ apiKey: "AIzaKey", databaseURL: "https://p.firebaseio.com", storeId: "HNI23", email: "leak@a.com", password: "pw" });
  const embCfg = JSON.parse(idMap.get("#hni23-cloud-config").textContent);
  assert.equal(embCfg.email, undefined);
  assert.equal(embCfg.password, undefined);
  assert.equal(embCfg.requireCloudLogin, true);
  assert.equal(embCfg.apiKey, "AIzaKey");

  assert.equal(sbDom.escXml("A\x00B\x07C\tD\nE<F>"), "ABC\tD\nE&lt;F&gt;");
  const rules = JSON.parse(fs.readFileSync(path.join(ROOT, "src/firebase.rules.json"), "utf8"));
  assert.ok(rules.rules.stores.$storeId.backups.$day[".validate"].includes("createdAt').val() <= now + 5000"));
  assert.ok(rules.rules.stores.$storeId.backupIndex.$day[".validate"].includes("createdAt').val() <= now + 5000"));
  const sw = fs.readFileSync(path.join(ROOT, "src/sw.template.js"), "utf8");
  assert.equal((sw.match(/e\.waitUntil\(caches\.open\(CACHE\)/g) || []).length, 3);
  sb.__clearTimers();
  sbDom.__clearTimers();
});

test("Iter2 C1: offline month reset + post-reset edit + pre-reset locked Cloud node + timeout + staff[] meta survival", async (t) => {
  const sb = createSandbox();
  t.after(() => sb.__clearTimers());
  sb.saveCloudCfgToStorage({ apiKey: "AIzaSyTest", databaseURL: "https://test-default-rtdb.asia-southeast1.firebasedatabase.app", storeId: "HNI23" });
  sb.$eval(`
    cloudUser = { uid: "u-region", email: "admin@hni23.vn" };
    cloudServerRole = "region";
    cloudServerRoleChecked = true;
    cloudConnected = false;
    currentYear = 2026; currentMonth = 12; currentTab = "day-5";
    uiPrompt = async () => "XOA";
    downloadBlobFile = () => {};
    renderTabs = () => {}; renderApp = () => {}; updateAuthButtons = () => {}; updateCloudStatusUI = () => {};
  `);
  const m = sb.ensureMonth();
  m.days[5].vals.erp[0] = 999000;
  m.days[5].vals.erp[1] = 888000;
  m.days[5].locked = true;
  m.days[3].vals.erp[0] = 333000;
  const mockDb = makeMockFbDb({
    stores: {
      HNI23: {
        months: {
          "2026-12": {
            meta: { payload: JSON.stringify(sb.extractMonthMetaForCloud(m)), updatedAt: 100 },
            metaStaff: { payload: "{}", updatedAt: 100 },
            days: {
              "3": { payload: JSON.stringify(sb.extractDayForCloud(m.days[3])), updatedAt: 100 },
              "5": { payload: JSON.stringify(sb.extractDayForCloud(m.days[5])), updatedAt: 100 }
            },
            dayPublic: { "5": { payload: "{}", updatedAt: 100 } },
            daySlots: { "0": { "5": { payload: "{}", updatedAt: 100 } } },
            dayStaff: { "5": { "0": { payload: "{}", updatedAt: 100 } } },
            dayShared: { "5": { payload: "{}", updatedAt: 100 } }
          }
        }
      }
    }
  });
  // Offline reset with hanging write while cloudConnected = false (even with navigator.onLine = true) hits 1500ms timeout cleanly
  sb.__hangDb = makeMockFbDb(mockDb.tree, { onWrite: () => new Promise(() => {}) });
  sb.$eval(`fbDb = window.__hangDb;`);
  const t0 = Date.now();
  await sb.finishResetMonth("2026-12");
  assert.ok(Date.now() - t0 < 2500, "finishResetMonth resolves quickly via OFFLINE_RESET_TIMEOUT when disconnected");
  assert.ok(sb.readPendingResetMonths().includes("2026-12"));

  // Post-reset offline edit on Day 5 only (candidateKeys only has 2026-12/day/5, scanAll=false)
  sb.$eval(`
    db["2026-12"].days[5].vals.erp[0] = 500000;
    saveDB("2026-12/day/5");
    if (cloudSyncTimer) { clearTimeout(cloudSyncTimer); cloudSyncTimer = null; }
    fbDb = window.__realDb;
    cloudConnected = true;
  `);
  sb.__realDb = mockDb;
  sb.$eval(`fbDb = window.__realDb;`);
  await sb.pushDirtyChangesToCloud(true);

  assert.equal(sb.readPendingResetMonths().length, 0);
  assert.equal(mockDb.getAt("stores/HNI23/months/2026-12/days/3"), null);
  assert.equal(mockDb.getAt("stores/HNI23/months/2026-12/dayStaff"), null);
  assert.equal(mockDb.getAt("stores/HNI23/months/2026-12/dayShared"), null);
  const d5Cloud = JSON.parse(mockDb.getAt("stores/HNI23/months/2026-12/days/5").payload);
  assert.equal(d5Cloud.locked, false);
  assert.equal(d5Cloud.vals.erp[0], 500000);
  assert.equal(d5Cloud.vals.erp[1], 0);
  assert.ok(mockDb.getAt("stores/HNI23/months/2026-12/meta"), "meta must exist alongside post-reset days");
  assert.ok(mockDb.getAt("stores/HNI23/months/2026-12/metaStaff"), "metaStaff must exist alongside post-reset days");
  assert.ok(mockDb.getAt("stores/HNI23/months/2026-12/dayPublic/5"), "dayPublic/5 projected");
  assert.ok(mockDb.getAt("stores/HNI23/months/2026-12/daySlots/0/5"), "daySlots/0/5 projected");

  // applyCloudBranchesToLocal must NOT delete month with offline staff[]-only edit when meta disappeared on Cloud
  sb.$eval(`
    const m11 = ensureRemoteMonthContainer("2026-11");
    cloudLastSyncedMap["2026-11/meta"] = JSON.stringify(extractMonthMetaForCloud(m11));
    m11.staff[0].name = "Ten_Offline_Moi";
  `);
  sb.applyCloudBranchesToLocal({ months: {}, minQueriedMk: "2026-10" });
  assert.equal(sb.$eval(`db["2026-11"]?.staff?.[0]?.name`), "Ten_Offline_Moi");
  sb.__clearTimers();
});

test("Iter2 C2 + C3 + C4: same-browser staff re-unlock, no-arg saveDB, cardItems:[] projection, and dayPubRemoved staff race", async (t) => {
  const sb = createSandbox();
  t.after(() => sb.__clearTimers());
  sb.saveCloudCfgToStorage({ apiKey: "AIzaSyTest", databaseURL: "https://test-default-rtdb.asia-southeast1.firebasedatabase.app", storeId: "HNI23" });
  sb.$eval(`
    cloudUser = { uid: "u-st", email: "counter@hni23.vn" };
    cloudServerRole = "staff";
    cloudServerRoleChecked = true;
    cloudStaffPinnedSlot = "*";
    currentYear = 2026; currentMonth = 12; currentTab = "day-6";
    renderTabs = () => {}; renderApp = () => {}; updateAuthButtons = () => {}; updateCloudStatusUI = () => {};
    const m = ensureMonth();
    m.staff[0] = { name: "An", fullName: "An", erpCode: "", erpHashes: [computeErpTokenHash("111111")], bccs: "" };
    staffSelfEditCtx.erpCode = "111111";
    m.days[6].vals.bank[0] = 500000;
    saveDB(); // no-arg saveDB must record staff pending slots!
    if (cloudSyncTimer) { clearTimeout(cloudSyncTimer); cloudSyncTimer = null; }
  `);
  assert.deepEqual(Array.from(sb.readStaffPendingSlots()["2026-12/6"]), [0]);

  const mockDb = makeMockFbDb({});
  sb.__mockDb = mockDb;
  sb.$eval(`fbDb = window.__mockDb;`);
  sb.endStaffSession("manual");
  if (sb.$eval(`cloudSyncTimer !== null`)) sb.$eval(`clearTimeout(cloudSyncTimer); cloudSyncTimer = null;`);
  await sb.pushDirtyChangesToCloud(true);
  assert.equal(sb.$eval(`db["2026-12"].days[6].vals.bank[0]`), 0);
  assert.equal(JSON.parse(mockDb.getAt("stores/HNI23/months/2026-12/dayStaff/6/0").payload).vals.bank, 500000);

  // Same-browser re-unlock without reload (even with daySlots/0/6 absent and dayStaff/6/0 having CLOUD_CLIENT_ID!)
  sb.$eval(`
    staffSelfEditCtx.erpCode = "111111";
    addDayActivityLog(6, "NV unlock");
    saveDB("2026-12/day/6");
    if (cloudSyncTimer) { clearTimeout(cloudSyncTimer); cloudSyncTimer = null; }
  `);
  await sb.syncActiveStaffSlotFromCloud("2026-12", 0, { force: true });
  assert.equal(sb.$eval(`db["2026-12"].days[6].vals.bank[0]`), 500000);

  // C3: buildDayFromPublicAndSlotProjection clears slot's cardItems when slotRaw.cardItems === []
  const pubDay = sb.createEmptyDay();
  pubDay.cardItems = [
    { id: "c0", key: "vnpay", staffIdx: 0, amount: 100000, detail: "old0" },
    { id: "c1", key: "vnpay", staffIdx: 1, amount: 200000, detail: "keep1" }
  ];
  const rebuilt = sb.buildDayFromPublicAndSlotProjection(
    sb.extractDayPublicForCloud(pubDay),
    { slot: 0, vals: {}, staffDenoms: Array(9).fill(0), cardItems: [] },
    0
  );
  assert.equal(rebuilt.cardItems.length, 1);
  assert.equal(rebuilt.cardItems[0].id, "c1");

  // C4: queued dayPubRemoved mid-push while dayStaff/6/0 exists on Cloud preserves staff slot data
  const raceDb = makeMockFbDb({}, {
    onWrite: async (type, pathStr) => {
      if ((type === "set" || type === "tx") && pathStr.endsWith("/dayStaff/6/0")) {
        sb.$eval(`cloudQueuedRemoteNodes["2026-12/day/6"] = { kind: "dayPubRemoved", mk: "2026-12", dk: "6" };`);
      }
    }
  });
  sb.__raceDb = raceDb;
  sb.$eval(`
    fbDb = window.__raceDb;
    db["2026-12"].days[6].vals.bank[0] = 750000;
    saveDB("2026-12/day/6");
    if (cloudSyncTimer) { clearTimeout(cloudSyncTimer); cloudSyncTimer = null; }
  `);
  await sb.pushDirtyChangesToCloud(true);
  await new Promise(r => setTimeout(r, 30));
  assert.equal(sb.$eval(`db["2026-12"].days[6].vals.bank[0]`), 750000);
  sb.__clearTimers();
});

test("Iter2 S2-#8 + S3-C8: preview exit flushes force-clear before deferred pull, and Manager CCQ decisions survive Staff hijack/skipped", async (t) => {
  const sb = createSandbox();
  t.after(() => sb.__clearTimers());
  sb.saveCloudCfgToStorage({ apiKey: "AIzaSyTest", databaseURL: "https://test-default-rtdb.asia-southeast1.firebasedatabase.app", storeId: "HNI23" });
  const staleCloudDay = sb.createEmptyDay();
  staleCloudDay.vals.erp[0] = 999000;
  const mockDb = makeMockFbDb({
    stores: { HNI23: { months: { "2026-12": { days: { "6": { payload: JSON.stringify(sb.extractDayForCloud(staleCloudDay)), updatedAt: 100 } } } } } }
  });
  sb.__mockDb = mockDb;
  sb.$eval(`
    fbDb = window.__mockDb;
    cloudUser = { uid: "u-mgr", email: "ql@hni23.vn" };
    cloudServerRole = "manager";
    cloudServerRoleChecked = true;
    currentYear = 2026; currentMonth = 12; currentTab = "day-6";
    renderTabs = () => {}; renderApp = () => {}; updateAuthButtons = () => {}; updateCloudStatusUI = () => {};
    attachCloudRealtimeListeners = () => {};
    const m = ensureMonth();
    cloudLastSyncedMap["2026-12/day/6"] = JSON.stringify(extractDayForCloud(createEmptyDay()));
    m.days[6] = createEmptyDay();
    markDayForceOverwriteForCloud("2026-12", 6);
    cloudPendingDirtyKeys.add("2026-12/day/6");
  `);
  sb.toggleManagerStaffPreview(true);
  sb.$eval(`previewDeferredCloudPull = true;`);
  sb.toggleManagerStaffPreview(false);
  await new Promise(r => setTimeout(r, 40));
  assert.equal(mockDb.getAt("stores/HNI23/months/2026-12/days/6"), null);
  assert.equal(sb.$eval(`db["2026-12"].days[6].vals.erp[0]`), 0);

  // S3-C8: staff cannot override Manager-decided "skipped" even when base was already "skipped"
  const shBase = { bccsCcqItems: [{ id: "ccq_s", label: "S", amount: 50000, status: "skipped", assignedStaffIdx: -1, applied: false }] };
  const shRemote = { bccsCcqItems: [{ id: "ccq_s", label: "S", amount: 50000, status: "skipped", assignedStaffIdx: -1, applied: false }] };
  const shLocal = { bccsCcqItems: [{ id: "ccq_s", label: "S", amount: 50000, status: "applied", assignedStaffIdx: 1, applied: true }] };
  const shRes = sb.mergeSharedDaySliceThreeWay(shBase, shLocal, shRemote, true, 1);
  assert.equal(shRes.merged.bccsCcqItems[0].status, "skipped");
  assert.equal(shRes.rejectedCcqClaims.length, 1);

  // S3-C8: Manager day already assigned ccq_1 to slot 0 -> Staff B dayShared hijack + dayStaff must NOT overwrite slot 0 or keep dv098[1]
  const mgrDay = sb.createEmptyDay();
  mgrDay.bccsCcqItems = [{ id: "ccq_1", label: "CCQ", amount: 55000, hintStaffIdx: 0, assignedStaffIdx: 0, status: "applied", applied: true }];
  mgrDay.vals.dv098[0] = 55000;
  mgrDay.vals.dv098[1] = 55000;
  mgrDay.slotMergedAt = { "1": 150 };
  sb.$eval(`
    cloudServerRole = "manager";
    cloudRemoteDayStaffCache["2026-12"] = {
      "6": { "1": { payload: ${JSON.stringify(JSON.stringify({ slot: 1, vals: { dv098: 55000 }, ccqApplied: [{ id: "ccq_1", amount: 55000 }] }))}, updatedAt: 150 } }
    };
  `);
  const ovRes = sb.applySharedOverlayToDay(mgrDay, {
    payload: JSON.stringify({ bccsCcqItems: [{ id: "ccq_1", label: "CCQ", amount: 55000, assignedStaffIdx: 1, status: "applied", applied: true }] }),
    updatedAt: 200
  }, "2026-12", "6");
  assert.equal(ovRes.day.bccsCcqItems[0].assignedStaffIdx, 0);
  assert.equal(ovRes.day.vals.dv098[0], 55000);
  assert.equal(ovRes.day.vals.dv098[1], 0);
  assert.equal(ovRes.needsPushBack, true);

  // syncStaffProjectionsForMonthDays writes byManager dayShared when bccsCcqItems exist
  await sb.syncStaffProjectionsForMonthDays("HNI23", "2026-12", null, { "6": ovRes.day }, null, "ql@hni23.vn");
  assert.equal(mockDb.getAt("stores/HNI23/months/2026-12/dayShared/6").byManager, true);
  sb.__clearTimers();
});

test("Iter2 C6: timeout sequence aborts stale auth, ungranted fail-closed, denied error priority, and online recovery", async (t) => {
  // 1. Boot timeout cancels late-resolving roles/$uid without attaching stealth listeners or mutating db
  const sbTimeout = createSandbox();
  t.after(() => sbTimeout.__clearTimers());
  sbTimeout.saveCloudCfgToStorage({ apiKey: "AIzaSyTest", databaseURL: "https://test-default-rtdb.asia-southeast1.firebasedatabase.app", storeId: "HNI23", requireCloudLogin: true });
  const slowDb = makeMockFbDb({
    stores: { HNI23: { roles: { u_slow: "manager" }, months: { "2026-12": { meta: { payload: "{}", updatedAt: 1 } } } } }
  }, {
    onOnce: async (p) => {
      if (p.includes("/roles/")) await new Promise(r => setTimeout(r, 90));
    }
  });
  sbTimeout.__slowDb = slowDb;
  sbTimeout.$eval(`
    fbDb = window.__slowDb;
    cloudUser = { uid: "u_slow", email: "m@hni23.vn" };
    fbAuth = { currentUser: cloudUser, signOut: async () => {}, onAuthStateChanged: () => () => {} };
    cloudAuthAttemptSeq = 1;
    showCloudLoginGate(true, "");
  `);
  const authPromise = sbTimeout.onCloudAuthenticated(false);
  sbTimeout.$eval(`cloudAuthAttemptSeq++; detachCloudListeners(); cloudUser = null;`);
  const abortedRes = await authPromise;
  assert.equal(abortedRes.aborted, true);
  assert.equal(slowDb.listeners.length, 0);
  assert.equal(sbTimeout.document.body.classList.contains("cloud-gate-locked"), true);
  sbTimeout.__clearTimers();

  // 2. Ungranted user with transient network_timeout on readCloudStoreBranches fails closed
  const sbErr = createSandbox();
  t.after(() => sbErr.__clearTimers());
  sbErr.saveCloudCfgToStorage({ apiKey: "AIzaSyTest", databaseURL: "https://test-default-rtdb.asia-southeast1.firebasedatabase.app", storeId: "HNI23", requireCloudLogin: true });
  const errDb = makeMockFbDb({}, {
    onOnce: async (p) => {
      if (p.includes("/months")) throw new Error("network_timeout");
    }
  });
  sbErr.__errDb = errDb;
  sbErr.$eval(`
    fbDb = window.__errDb;
    cloudUser = { uid: "u_ungranted", email: "x@hni23.vn" };
    fbAuth = { currentUser: cloudUser, signOut: async () => {}, onAuthStateChanged: () => () => {} };
    showCloudLoginGate(true, "");
  `);
  const errAuthRes = await sbErr.onCloudAuthenticated(false);
  assert.equal(errAuthRes.ok, false);
  assert.ok(errAuthRes.error);
  assert.equal(errDb.listeners.length, 0);

  // 3. Ungranted boot with cloudRoleFetchFailed=true and !cloudBootBranchesChecked stays locked without verified UID,
  //    while previously verified UID unlocks offline boot
  const sbBoot = createSandbox();
  t.after(() => sbBoot.__clearTimers());
  sbBoot.saveCloudCfgToStorage({ apiKey: "AIzaSyTest", databaseURL: "https://test-default-rtdb.asia-southeast1.firebasedatabase.app", storeId: "HNI23", requireCloudLogin: true });
  sbBoot.$eval(`
    initLocalServerMode = async () => {};
    restoreRememberedHandles = async () => {};
    initCloudSyncOnBoot = async () => false;
    startAutoUpdateWatcher = () => {};
    cloudUser = { uid: "u_fresh_fail", email: "f@hni23.vn" };
    cloudServerRole = null;
    cloudServerRoleChecked = true;
    cloudRoleFetchFailed = true;
    cloudBootBranchesChecked = false;
  `);
  await sbBoot.__testableInit();
  assert.equal(sbBoot.document.body.classList.contains("cloud-gate-locked"), true);

  sbBoot.setStoredCloudVerifiedUid("u_cached_mgr", "HNI23", "manager");
  sbBoot.$eval(`cloudUser = { uid: "u_cached_mgr", email: "mgr@hni23.vn" };`);
  await sbBoot.__testableInit();
  assert.equal(sbBoot.document.body.classList.contains("cloud-gate-locked"), false);

  // 4. Online recovery closes #staffErpUnlockModal for recovered manager and signs out revoked user
  const recDb = makeMockFbDb({ stores: { HNI23: { roles: { u_cached_mgr: "manager" } } } });
  sbBoot.__recDb = recDb;
  sbBoot.$eval(`
    fbDb = window.__recDb;
    fbAuth = { currentUser: cloudUser, signOut: async () => { cloudUser = null; } };
    cloudServerRole = null;
    cloudRoleFetchFailed = true;
    document.getElementById("staffErpUnlockModal").classList.add("open");
    attachCloudRealtimeListeners = () => {};
    renderTabs = () => {}; renderApp = () => {}; updateAuthButtons = () => {}; updateCloudStatusUI = () => {};
  `);
  await sbBoot.retryCloudRoleFetchIfNeeded();
  assert.equal(sbBoot.$eval(`cloudServerRole`), "manager");
  assert.equal(sbBoot.__els.get("staffErpUnlockModal").classList.contains("open"), false);

  const revDb = makeMockFbDb({ stores: { HNI23: { roles: {} } } });
  sbBoot.__revDb = revDb;
  sbBoot.setStoredCloudVerifiedUid("u_cached_mgr", "HNI23", "manager");
  sbBoot.$eval(`
    fbDb = window.__revDb;
    cloudRoleFetchFailed = true;
    cloudServerRole = null;
  `);
  await sbBoot.retryCloudRoleFetchIfNeeded();
  assert.equal(sbBoot.$eval(`cloudUser`), null);
  assert.equal(sbBoot.document.body.classList.contains("cloud-gate-locked"), true);

  // 5. submitCloudGateLogin error priority: denied beats !cloudUser locked message and preserves UID
  const sbGate = createSandbox();
  t.after(() => sbGate.__clearTimers());
  sbGate.saveCloudCfgToStorage({ apiKey: "AIzaSyTest", databaseURL: "https://test-default-rtdb.asia-southeast1.firebasedatabase.app", storeId: "HNI23", requireCloudLogin: true });
  const deniedDb = makeMockFbDb({}, {
    onOnce: async (p) => {
      if (p.includes("/months") || p.includes("/metaStaff") || p.includes("/dayPublic")) throw new Error("permission_denied");
    }
  });
  sbGate.__deniedDb = deniedDb;
  sbGate.$eval(`
    initFirebaseInstance = async () => {};
    attachCloudAuthStateListener = () => {};
    applySafeFirebasePersistence = async () => {};
    signInWithLoginId = async () => ({ user: { uid: "UID_XYZ_999", email: "new@hni23.vn" } });
    fbDb = window.__deniedDb;
    fbAuth = { signOut: async () => {}, currentUser: { uid: "UID_XYZ_999", email: "new@hni23.vn" } };
    document.getElementById("gateCloudEmail").value = "new@hni23.vn";
    document.getElementById("gateCloudPassword").value = "123456";
  `);
  await sbGate.submitCloudGateLogin();
  const gateErr = sbGate.__els.get("gateCloudErr").textContent;
  assert.ok(gateErr.includes("UID_XYZ_999") && gateErr.includes("chưa được Quản lý cấp quyền"), gateErr);
  sbErr.__clearTimers();
  sbBoot.__clearTimers();
  sbGate.__clearTimers();
});

test("Iter2 C7: buildCleanPortableHTMLString scrubs dropdowns, rrNewStaffSlot, staffPw types, handover labels, monthBackupBannerBtn, and body classes", (t) => {
  const idMap = new Map();
  const reg = (id, tag = "DIV") => { const el = makeMockEl(id, tag); idMap.set("#" + id, el); return el; };
  [
    "#body", "#ddGroup-cfg", "#ddItemAudit", "#rrNewStaffSlot", "#rrNewStaffSlotWrap", "#folderStatusText",
    "#calcPreviewTip", "#reportDropIcon", "#reportDropTitle", "#reportDropSub", "#btnApplyManagerReconcile",
    "#btnCloudSignIn", "#btnMonthSearchClear", "#btnHoModeCa1", "#lblHoTimeInput", "#btnPrintHandoverSheet",
    "#btnExportHandoverExcel", "#lblPwManageTitle", "#pwDailyNote", "#pwNewLabel", "#monthBackupPruneBtn",
    "#lblDdInstallSub", "#staffPwOldInput", "#staffPwNewInput", "#staffPwConfirmInput", "#monthBackupBannerBtn",
    "#cloudSetupEditBox", "#cloudLegacyEmailBox", "#hni23-cloud-config", "#hni23-embedded-data"
  ].forEach(s => reg(s.slice(1)));
  idMap.get("#monthBackupBannerBtn").textContent = "⬇ Tải sao lưu tháng 11/2026";
  idMap.get("#cloudSetupEditBox").setAttribute("open", "");
  idMap.get("#cloudLegacyEmailBox").setAttribute("open", "");

  const bodyEl = idMap.get("#body");
  bodyEl.classList.add("has-back-btn");
  idMap.get("#ddGroup-cfg").classList.add("open");
  idMap.get("#ddItemAudit").classList.add("dd-active-item");
  idMap.get("#rrNewStaffSlot").innerHTML = '<option value="0">📌 Cá nhân — STT 1: PhươngSECRET</option>';
  idMap.get("#rrNewStaffSlotWrap").style.display = "block";
  idMap.get("#folderStatusText").textContent = "C:\\SecretPath";
  idMap.get("#calcPreviewTip").innerHTML = "999.000 đ";
  idMap.get("#reportDropTitle").textContent = "Đã nhận file: secret.xlsx";
  idMap.get("#btnApplyManagerReconcile").disabled = true;
  idMap.get("#btnCloudSignIn").disabled = true;
  idMap.get("#btnMonthSearchClear").style.display = "inline-flex";
  idMap.get("#btnHoModeCa1").className = "ho-mode-btn active-ca1";
  idMap.get("#lblHoTimeInput").textContent = "Giờ bàn giao Ca 1:";
  idMap.get("#btnPrintHandoverSheet").textContent = "In Biên Bản Ca 1 (15:00)";
  idMap.get("#lblPwManageTitle").textContent = "Đặt mật khẩu mở file";
  idMap.get("#monthBackupPruneBtn").style.display = "inline-block";
  ["#staffPwOldInput", "#staffPwNewInput", "#staffPwConfirmInput"].forEach(s => {
    idMap.get(s).type = "text";
    idMap.get(s).setAttribute("type", "text");
    idMap.get(s).value = "LeakedPw";
  });

  const docRoot = {
    cloneNode: () => docRoot,
    querySelector: (s) => (s === "body" ? bodyEl : (idMap.get(s) || null)),
    querySelectorAll: () => [],
    get outerHTML() { return "<html><body></body></html>"; }
  };
  const sbDom = createSandbox({ documentElement: docRoot });
  t.after(() => sbDom.__clearTimers());
  sbDom.buildCleanPortableHTMLString({ __hni23_snapshot: true, db: {} }, { requireCloudLogin: true });

  assert.equal(bodyEl.classList.contains("has-back-btn"), false);
  assert.equal(idMap.get("#ddGroup-cfg").classList.contains("open"), false);
  assert.equal(idMap.get("#ddItemAudit").classList.contains("dd-active-item"), false);
  assert.equal(idMap.get("#rrNewStaffSlot").innerHTML.includes("PhươngSECRET"), false);
  assert.equal(idMap.get("#rrNewStaffSlotWrap").style.display, "none");
  assert.equal(idMap.get("#folderStatusText").textContent, "");
  assert.equal(idMap.get("#calcPreviewTip").innerHTML, "");
  assert.equal(idMap.get("#reportDropTitle").textContent, "Kéo thả file Excel (.xlsx, .xls, .csv) vào đây");
  assert.equal(idMap.get("#btnApplyManagerReconcile").disabled, false);
  assert.equal(idMap.get("#btnCloudSignIn").disabled, false);
  assert.equal(idMap.get("#btnMonthSearchClear").style.display, "none");
  assert.equal(idMap.get("#btnHoModeCa1").className, "ho-mode-btn");
  assert.equal(idMap.get("#lblHoTimeInput").textContent, "Giờ bàn giao:");
  assert.equal(idMap.get("#monthBackupPruneBtn").style.display, "none");
  assert.equal(idMap.get("#monthBackupBannerBtn").textContent, "⬇ Tải sao lưu");
  assert.equal(idMap.get("#cloudSetupEditBox").getAttribute("open"), null);
  assert.equal(idMap.get("#cloudLegacyEmailBox").getAttribute("open"), null);
  ["#staffPwOldInput", "#staffPwNewInput", "#staffPwConfirmInput"].forEach(s => {
    assert.equal(idMap.get(s).getAttribute("type"), "password");
  });
  sbDom.__clearTimers();
});

test("Iter3 C2: real submitStaffErpUnlock() 320ms latency race (Variant A & B) and offline pre-hydration tx merge", async (t) => {
  const _now = new Date();
  const _yr = _now.getFullYear();
  const _mo = _now.getMonth() + 1;
  const _dk = _now.getDate();
  const _mk = `${_yr}-${String(_mo).padStart(2, "0")}`;

  // Variant A: zero user typing after submitStaffErpUnlock() under 320ms RTDB .once() latency
  const sbA = createSandbox();
  t.after(() => sbA.__clearTimers());
  sbA.saveCloudCfgToStorage({ apiKey: "AIzaSyTest", databaseURL: "https://test-default-rtdb.asia-southeast1.firebasedatabase.app", storeId: "HNI23" });
  const slowDbA = makeMockFbDb({}, {
    onOnce: async (p) => {
      if (p.includes("/daySlots/") || p.includes("/dayStaff/")) {
        await new Promise(r => setTimeout(r, 320));
      }
    }
  });
  sbA.__slowDb = slowDbA;
  sbA.$eval(`
    fbDb = window.__slowDb;
    cloudUser = { uid: "u-st", email: "counter@hni23.vn" };
    cloudServerRole = "staff";
    cloudServerRoleChecked = true;
    cloudStaffPinnedSlot = "*";
    currentYear = ${_yr}; currentMonth = ${_mo}; currentTab = "day-${_dk}";
    renderTabs = () => {}; renderApp = () => {}; updateAuthButtons = () => {}; updateCloudStatusUI = () => {};
    const m = ensureMonth();
    m.staff[0] = { name: "An", fullName: "An", erpCode: "", erpHashes: [computeErpTokenHash("111111")], bccs: "" };
    m.days[${_dk}].satSubmit = "Có";
    staffSelfEditCtx.erpCode = "111111";
    m.days[${_dk}].vals.bank[0] = 500000;
    saveDB("${_mk}/day/${_dk}");
    if (cloudSyncTimer) { clearTimeout(cloudSyncTimer); cloudSyncTimer = null; }
  `);
  sbA.endStaffSession("manual");
  if (sbA.$eval(`cloudSyncTimer !== null`)) sbA.$eval(`clearTimeout(cloudSyncTimer); cloudSyncTimer = null;`);
  await sbA.pushDirtyChangesToCloud(true);
  assert.equal(sbA.$eval(`db[${JSON.stringify(_mk)}].days[${_dk}].vals.bank[0]`), 0);
  assert.equal(JSON.parse(slowDbA.getAt(`stores/HNI23/months/${_mk}/dayStaff/${_dk}/0`).payload).vals.bank, 500000);

  // Re-unlock via REAL submitStaffErpUnlock() (no manual cloudSyncTimer clear, no manual await on syncActiveStaffSlotFromCloud)
  sbA.$eval(`document.getElementById("staffErpCodeInput").value = "111111";`);
  sbA.submitStaffErpUnlock();
  assert.equal(sbA.$eval(`cloudHydratingStaffSlots.has(${JSON.stringify(`${_mk}/0`)})`), true, "Hydration guard active synchronously before saveDB");
  await new Promise(r => setTimeout(r, 750));
  assert.equal(sbA.$eval(`db[${JSON.stringify(_mk)}].days[${_dk}].vals.bank[0]`), 500000, "Variant A preserves local bank[0]=500000");
  const cloudVarA = JSON.parse(slowDbA.getAt(`stores/HNI23/months/${_mk}/dayStaff/${_dk}/0`).payload);
  assert.equal(cloudVarA.vals.bank, 500000, "Variant A preserves Cloud bank=500000");
  assert.ok(Array.isArray(cloudVarA.dayLog) && cloudVarA.dayLog.some(l => l.msg.includes("NV xác nhận ca")));
  sbA.__clearTimers();

  // Variant B1: user enters cuoc[0]=75000 within 320ms latency window
  const sbB1 = createSandbox();
  t.after(() => sbB1.__clearTimers());
  sbB1.saveCloudCfgToStorage({ apiKey: "AIzaSyTest", databaseURL: "https://test-default-rtdb.asia-southeast1.firebasedatabase.app", storeId: "HNI23" });
  const slowDbB1 = makeMockFbDb(slowDbA.tree, {
    onOnce: async (p) => {
      if (p.includes("/daySlots/") || p.includes("/dayStaff/")) {
        await new Promise(r => setTimeout(r, 320));
      }
    }
  });
  sbB1.__slowDb = slowDbB1;
  sbB1.$eval(`
    fbDb = window.__slowDb;
    cloudUser = { uid: "u-st", email: "counter@hni23.vn" };
    cloudServerRole = "staff";
    cloudServerRoleChecked = true;
    cloudStaffPinnedSlot = "*";
    currentYear = ${_yr}; currentMonth = ${_mo}; currentTab = "day-${_dk}";
    renderTabs = () => {}; renderApp = () => {}; updateAuthButtons = () => {}; updateCloudStatusUI = () => {};
    const m = ensureMonth();
    m.staff[0] = { name: "An", fullName: "An", erpCode: "", erpHashes: [computeErpTokenHash("111111")], bccs: "" };
    m.days[${_dk}].satSubmit = "Có";
    document.getElementById("staffErpCodeInput").value = "111111";
  `);
  sbB1.submitStaffErpUnlock();
  sbB1.$eval(`
    db[${JSON.stringify(_mk)}].days[${_dk}].vals.cuoc[0] = 75000;
    saveDB("${_mk}/day/${_dk}");
  `);
  await new Promise(r => setTimeout(r, 750));
  assert.equal(sbB1.$eval(`db[${JSON.stringify(_mk)}].days[${_dk}].vals.bank[0]`), 500000);
  assert.equal(sbB1.$eval(`db[${JSON.stringify(_mk)}].days[${_dk}].vals.cuoc[0]`), 75000);
  const cloudVarB1 = JSON.parse(slowDbB1.getAt(`stores/HNI23/months/${_mk}/dayStaff/${_dk}/0`).payload);
  assert.equal(cloudVarB1.vals.bank, 500000);
  assert.equal(cloudVarB1.vals.cuoc, 75000);
  sbB1.__clearTimers();

  // Variant B2: offline unlock / fresh session where cloudLastSlotSyncedMap is absent -> edit cuoc[0]=75000 -> reconnect push uses .transaction()
  const sbB2 = createSandbox();
  t.after(() => sbB2.__clearTimers());
  sbB2.saveCloudCfgToStorage({ apiKey: "AIzaSyTest", databaseURL: "https://test-default-rtdb.asia-southeast1.firebasedatabase.app", storeId: "HNI23" });
  const preCloudDay = sbB2.createEmptyDay();
  preCloudDay.vals.bank[0] = 500000;
  const offlineMockDb = makeMockFbDb({
    stores: {
      HNI23: {
        months: {
          [_mk]: {
            dayStaff: {
              [String(_dk)]: { "0": { payload: JSON.stringify(sbB2.extractStaffSlotSlice(preCloudDay, 0)), updatedAt: 100, updatedBy: "counter@hni23.vn", clientId: "OLD_TAB", slot: 0 } }
            }
          }
        }
      }
    }
  });
  sbB2.__offlineMockDb = offlineMockDb;
  sbB2.$eval(`
    cloudUser = { uid: "u-st", email: "counter@hni23.vn" };
    cloudServerRole = "staff";
    cloudServerRoleChecked = true;
    cloudStaffPinnedSlot = "*";
    currentYear = ${_yr}; currentMonth = ${_mo}; currentTab = "day-${_dk}";
    renderTabs = () => {}; renderApp = () => {}; updateAuthButtons = () => {}; updateCloudStatusUI = () => {};
    const m = ensureMonth();
    m.staff[0] = { name: "An", fullName: "An", erpCode: "", erpHashes: [computeErpTokenHash("111111")], bccs: "" };
    // Offline unlock (fbDb = null)
    fbDb = null;
    document.getElementById("staffErpCodeInput").value = "111111";
    submitStaffErpUnlock();
    db[${JSON.stringify(_mk)}].days[${_dk}].vals.cuoc[0] = 75000;
    saveDB("${_mk}/day/${_dk}");
    if (cloudSyncTimer) { clearTimeout(cloudSyncTimer); cloudSyncTimer = null; }
    // Reconnect and push before hydration
    fbDb = window.__offlineMockDb;
  `);
  assert.equal(sbB2.$eval(`cloudLastSlotSyncedMap[${JSON.stringify(`${_mk}/dayStaff/${_dk}/0`)}]`), undefined);
  await sbB2.pushDirtyChangesToCloud(true);
  assert.ok(offlineMockDb.ops.some(o => o.type === "tx" && o.path.endsWith(`/dayStaff/${_dk}/0`)), "Unhydrated slot write must use .transaction()");
  const cloudVarB2 = JSON.parse(offlineMockDb.getAt(`stores/HNI23/months/${_mk}/dayStaff/${_dk}/0`).payload);
  assert.equal(cloudVarB2.vals.bank, 500000, "Offline pre-hydration tx preserves Cloud bank=500000");
  assert.equal(cloudVarB2.vals.cuoc, 75000, "Offline pre-hydration tx merges local cuoc=75000");
  assert.equal(sbB2.$eval(`db[${JSON.stringify(_mk)}].days[${_dk}].vals.bank[0]`), 500000);
  assert.equal(sbB2.$eval(`db[${JSON.stringify(_mk)}].days[${_dk}].vals.cuoc[0]`), 75000);
  assert.equal(JSON.parse(sbB2.$eval(`cloudLastSlotSyncedMap[${JSON.stringify(`${_mk}/dayStaff/${_dk}/0`)}]`)).vals.bank, 500000);
  sbB2.__clearTimers();
});

test("Iter3 S3-C8: handleStaffSharedSnap live pushback clears Staff B dv098 on local and Cloud dayStaff/6/1", async (t) => {
  const sb = createSandbox();
  t.after(() => sb.__clearTimers());
  sb.saveCloudCfgToStorage({ apiKey: "AIzaSyTest", databaseURL: "https://test-default-rtdb.asia-southeast1.firebasedatabase.app", storeId: "HNI23" });
  sb.$eval(`
    cloudUser = { uid: "u-staff2", email: "b@hni23.vn" };
    cloudServerRole = "staff";
    cloudServerRoleChecked = true;
    cloudStaffPinnedSlot = "*";
    currentYear = 2026; currentMonth = 12; currentTab = "day-6";
    renderTabs = () => {}; renderApp = () => {}; updateAuthButtons = () => {}; updateCloudStatusUI = () => {};
    const m = ensureMonth();
    m.staff[0] = { name: "An", fullName: "An", erpCode: "", erpHashes: [computeErpTokenHash("111111")], bccs: "" };
    m.staff[1] = { name: "Binh", fullName: "Binh", erpCode: "", erpHashes: [computeErpTokenHash("222222")], bccs: "" };
    staffSelfEditCtx.erpCode = "222222";
    m.days[6].bccsCcqItems = [{ id: "ccq_1", label: "CCQ A", amount: 55000, status: "applied", assignedStaffIdx: 1, applied: true }];
    m.days[6].vals.dv098[1] = 55000;
    const syncedStr = JSON.stringify(extractDayForCloud(m.days[6]));
    cloudLastSyncedMap["2026-12/day/6"] = syncedStr;
  `);
  const dSynced = sb.extractDayForCloud(sb.$eval(`db["2026-12"].days[6]`));
  const slot1Payload = JSON.stringify(sb.extractStaffSlotSlice(dSynced, 1));
  const mockDb = makeMockFbDb({
    stores: {
      HNI23: {
        months: {
          "2026-12": {
            dayStaff: { "6": { "1": { payload: slot1Payload, updatedAt: 150, updatedBy: "b@hni23.vn", clientId: "OLD", slot: 1 } } },
            dayShared: { "6": { payload: JSON.stringify(sb.extractSharedDaySlice(dSynced)), updatedAt: 150, updatedBy: "b@hni23.vn", clientId: "OLD" } }
          }
        }
      }
    }
  });
  sb.__mockDb = mockDb;
  sb.$eval(`
    fbDb = window.__mockDb;
    cloudLastSlotSyncedMap["2026-12/dayStaff/6/1"] = ${JSON.stringify(slot1Payload)};
    cloudRemoteDayStaffCache["2026-12"] = { "6": { "1": { payload: ${JSON.stringify(slot1Payload)}, updatedAt: 150 } } };
    attachCloudRealtimeListeners();
  `);

  const winnerDay = sb.createEmptyDay();
  winnerDay.bccsCcqItems = [{ id: "ccq_1", label: "CCQ A", amount: 55000, status: "applied", assignedStaffIdx: 0, applied: true }];
  const remoteSharedNode = {
    payload: JSON.stringify(sb.extractSharedDaySlice(winnerDay)),
    updatedAt: 300,
    updatedBy: "mgr@hni23.vn",
    clientId: "MGR_CLIENT",
    byManager: true
  };
  mockDb.emit("stores/HNI23/months/2026-12/dayShared", "child_changed", remoteSharedNode, "6");

  // Wait for commitRemotePatch -> scheduleCloudDirtySync() 250ms debounce
  await new Promise(r => setTimeout(r, 340));
  assert.equal(sb.$eval(`db["2026-12"].days[6].vals.dv098[1]`), 0, "Local dv098[1] cleared to 0");
  const cloudSlot1 = JSON.parse(mockDb.getAt("stores/HNI23/months/2026-12/dayStaff/6/1").payload);
  assert.equal(cloudSlot1.vals.dv098 || 0, 0, "Cloud dayStaff/6/1 dv098 cleared on live pushback");
  sb.__clearTimers();
});

test("Iter3 C1: non-current month offline reset + staff[] edit + no-arg saveDB(), online reset + same-session staff[] edit, online P1A, and P7C boot push", async (t) => {
  // 1. P1A: online reset of 2026-12 when 2026-11 has custom staff[] must NOT resurrect months/2026-12/meta (even after no-arg saveDB)
  const sbP1A = createSandbox();
  t.after(() => sbP1A.__clearTimers());
  sbP1A.saveCloudCfgToStorage({ apiKey: "AIzaSyTest", databaseURL: "https://test-default-rtdb.asia-southeast1.firebasedatabase.app", storeId: "HNI23" });
  sbP1A.$eval(`
    cloudUser = { uid: "u-reg", email: "admin@hni23.vn" };
    cloudServerRole = "region";
    cloudServerRoleChecked = true;
    cloudConnected = true;
    uiPrompt = async () => "XOA";
    downloadBlobFile = () => {};
    renderTabs = () => {}; renderApp = () => {}; updateAuthButtons = () => {}; updateCloudStatusUI = () => {};
    currentYear = 2026; currentMonth = 11;
    const m11 = ensureMonth();
    m11.staff[0].name = "Phuong_Custom_Nov";
    cloudLastSyncedMap["2026-11/meta"] = JSON.stringify(extractMonthMetaForCloud(m11));
    currentMonth = 12;
    const m12 = ensureMonth();
    m12.days[5].vals.erp[0] = 100000;
  `);
  const dbP1A = makeMockFbDb({
    stores: { HNI23: { months: { "2026-11": { meta: { payload: sbP1A.$eval(`cloudLastSyncedMap["2026-11/meta"]`) } }, "2026-12": { meta: { payload: "{}" } } } } }
  });
  sbP1A.__db = dbP1A;
  sbP1A.$eval(`fbDb = window.__db;`);
  await sbP1A.finishResetMonth("2026-12");
  sbP1A.$eval(`saveDB(); if (cloudSyncTimer) { clearTimeout(cloudSyncTimer); cloudSyncTimer = null; }`);
  await sbP1A.pushDirtyChangesToCloud(true);
  assert.equal(dbP1A.getAt("stores/HNI23/months/2026-12"), null, "P1A: reset 2026-12 stays null despite custom 2026-11 staff[] + no-arg saveDB");

  // Online reset + same-session staff[] edit + no-arg saveDB() MUST push edited meta + metaStaff
  sbP1A.$eval(`
    db["2026-12"].staff[0].name = "NewDecAfterOnlineReset";
    saveDB();
    if (cloudSyncTimer) { clearTimeout(cloudSyncTimer); cloudSyncTimer = null; }
  `);
  await sbP1A.pushDirtyChangesToCloud(true);
  const decMetaAfterEdit = dbP1A.getAt("stores/HNI23/months/2026-12/meta");
  assert.ok(decMetaAfterEdit && JSON.parse(decMetaAfterEdit.payload).staff[0].name === "NewDecAfterOnlineReset", "Online reset + same-session staff[] edit + no-arg saveDB() pushes meta");
  assert.ok(dbP1A.getAt("stores/HNI23/months/2026-12/metaStaff"), "Online reset + same-session staff[] edit pushes metaStaff");
  sbP1A.__clearTimers();

  // 2. P1E: offline reset of non-current 2026-11 while active selMonth=12 + switch to 2026-11 + staff[0].name edit + no-arg saveDB()
  const sbP1E = createSandbox();
  t.after(() => sbP1E.__clearTimers());
  sbP1E.saveCloudCfgToStorage({ apiKey: "AIzaSyTest", databaseURL: "https://test-default-rtdb.asia-southeast1.firebasedatabase.app", storeId: "HNI23" });
  sbP1E.$eval(`
    cloudUser = { uid: "u-reg", email: "admin@hni23.vn" };
    cloudServerRole = "region";
    cloudServerRoleChecked = true;
    cloudConnected = false;
    uiPrompt = async () => "XOA";
    downloadBlobFile = () => {};
    renderTabs = () => {}; renderApp = () => {}; updateAuthButtons = () => {}; updateCloudStatusUI = () => {};
    currentYear = 2026; currentMonth = 11;
    const m11 = ensureMonth();
    m11.days[3].vals.erp[0] = 300000;
    currentMonth = 12;
    ensureMonth();
  `);
  const realDbP1E = makeMockFbDb({
    stores: { HNI23: { months: { "2026-11": { meta: { payload: "{}" }, days: { "3": { payload: "{}" } } } } } }
  });
  sbP1E.__failDb = makeMockFbDb(realDbP1E.tree, { onWrite: async () => { throw new Error("offline"); } });
  sbP1E.__realDb = realDbP1E;
  sbP1E.$eval(`fbDb = window.__failDb;`);
  await sbP1E.finishResetMonth("2026-11");
  assert.ok(sbP1E.readPendingResetMonths().includes("2026-11"));
  assert.ok("2026-11" in sbP1E.readPendingResetMetaBaselines(), "Non-current reset records baseline skeleton");

  sbP1E.$eval(`
    currentMonth = 11;
    const m11After = ensureMonth();
    m11After.staff[0].name = "NovStaffAfterReset";
    saveDB();
    if (cloudSyncTimer) { clearTimeout(cloudSyncTimer); cloudSyncTimer = null; }
  `);
  // applyCloudBranchesToLocal before reconnect must NOT delete 2026-11 or overwrite NovStaffAfterReset
  sbP1E.applyCloudBranchesToLocal({ months: { "2026-11": { meta: { payload: JSON.stringify(sbP1E.extractMonthMetaForCloud({ prevERP: 555 })) } } }, minQueriedMk: "2026-01" });
  assert.equal(sbP1E.$eval(`db["2026-11"]?.staff?.[0]?.name`), "NovStaffAfterReset", "Pending reset month survives applyCloudBranchesToLocal with local staff[] edit");
  sbP1E.$eval(`fbDb = window.__realDb; cloudConnected = true;`);
  await sbP1E.pushDirtyChangesToCloud(true);
  assert.equal(realDbP1E.getAt("stores/HNI23/months/2026-11/days/3"), null);
  const novMeta = realDbP1E.getAt("stores/HNI23/months/2026-11/meta");
  assert.ok(novMeta && JSON.parse(novMeta.payload).staff[0].name === "NovStaffAfterReset", "P1E pushes NovStaffAfterReset meta");
  assert.ok(realDbP1E.getAt("stores/HNI23/months/2026-11/metaStaff"));
  sbP1E.__clearTimers();

  // 3. P7C: offline staff[]-only edit on 2026-11 + reload + onCloudAuthenticated(false) boot pushes 2026-11/meta
  const sbP7C = createSandbox();
  t.after(() => sbP7C.__clearTimers());
  sbP7C.saveCloudCfgToStorage({ apiKey: "AIzaSyTest", databaseURL: "https://test-default-rtdb.asia-southeast1.firebasedatabase.app", storeId: "HNI23" });
  sbP7C.$eval(`
    renderTabs = () => {}; renderApp = () => {}; updateAuthButtons = () => {}; updateCloudStatusUI = () => {};
    currentYear = 2026; currentMonth = 12;
    const m11 = ensureRemoteMonthContainer("2026-11");
    m11.staff[0].name = "Ten_Offline_Moi";
    persistDbToLocalStorage();
    db = loadDB();
    cloudLastSyncedMap = {};
  `);
  const dbP7C = makeMockFbDb({
    stores: {
      HNI23: {
        roles: { "u-mgr": "manager" },
        months: { "2026-12": { meta: { payload: JSON.stringify(sbP7C.extractMonthMetaForCloud({})) } } }
      }
    }
  });
  sbP7C.__db = dbP7C;
  sbP7C.$eval(`
    fbDb = window.__db;
    cloudUser = { uid: "u-mgr", email: "mgr@hni23.vn" };
    fbAuth = { currentUser: cloudUser, signOut: async () => {} };
    cloudAuthAttemptSeq = 1;
  `);
  const authRes = await sbP7C.onCloudAuthenticated(false);
  assert.equal(authRes.ok, true);
  await new Promise(r => setTimeout(r, 340));
  const pushedNov = dbP7C.getAt("stores/HNI23/months/2026-11/meta");
  assert.ok(pushedNov && JSON.parse(pushedNov.payload).staff[0].name === "Ten_Offline_Moi", "P7C boot pushes offline staff[]-only month");
  assert.ok(dbP7C.getAt("stores/HNI23/months/2026-11/metaStaff"));
  sbP7C.__clearTimers();
});

test("Iter3 C3 + C4: live attachCloudRealtimeListeners child_removed across all 5 paths, cloudInFlightKeys drain, and dayPubRemoved 3-way server checks", async (t) => {
  // 1. Manager attachCloudRealtimeListeners child_removed (days, dayStaff, dayShared) + in-flight queueing + live mgrRaceDb server check
  const sbMgr = createSandbox();
  t.after(() => sbMgr.__clearTimers());
  sbMgr.saveCloudCfgToStorage({ apiKey: "AIzaSyTest", databaseURL: "https://test-default-rtdb.asia-southeast1.firebasedatabase.app", storeId: "HNI23" });
  const mgrDb = makeMockFbDb({});
  sbMgr.__mgrDb = mgrDb;
  sbMgr.$eval(`
    fbDb = window.__mgrDb;
    cloudUser = { uid: "u-mgr", email: "mgr@hni23.vn" };
    cloudServerRole = "manager";
    cloudServerRoleChecked = true;
    currentYear = 2026; currentMonth = 12; currentTab = "day-8";
    renderTabs = () => {}; renderApp = () => {}; updateAuthButtons = () => {}; updateCloudStatusUI = () => {};
    const m = ensureMonth();
    m.days[8].vals.erp[0] = 300000;
    cloudRemoteDayStaffCache["2026-12"] = { "8": { "0": { payload: "{}" } } };
    cloudRemoteDaySharedCache["2026-12"] = { "8": { payload: "{}" } };
    cloudLastSlotSyncedMap["2026-12/dayStaff/8/0"] = "{}";
    cloudLastSharedSyncedMap["2026-12/dayShared/8"] = "{}";
    attachCloudRealtimeListeners();
  `);
  mgrDb.emit("stores/HNI23/months/2026-12/dayStaff", "child_removed", null, "8");
  assert.equal(sbMgr.$eval(`cloudRemoteDayStaffCache["2026-12"]["8"]`), undefined);
  assert.equal(sbMgr.$eval(`cloudLastSlotSyncedMap["2026-12/dayStaff/8/0"]`), undefined);
  assert.equal(sbMgr.$eval(`db["2026-12"].days[8].vals.erp[0]`), 300000, "dayStaff child_removed preserves day data");

  mgrDb.emit("stores/HNI23/months/2026-12/dayShared", "child_removed", null, "8");
  assert.equal(sbMgr.$eval(`cloudRemoteDaySharedCache["2026-12"]["8"]`), undefined);
  assert.equal(sbMgr.$eval(`cloudLastSharedSyncedMap["2026-12/dayShared/8"]`), undefined);
  assert.equal(sbMgr.$eval(`db["2026-12"].days[8].vals.erp[0]`), 300000, "dayShared child_removed preserves day data");

  // In-flight dayStaffRemoved & daySharedRemoved queueing + drain in finally
  sbMgr.$eval(`
    cloudRemoteDayStaffCache["2026-12"] = { "8": { "0": { payload: "{}" } } };
    cloudRemoteDaySharedCache["2026-12"] = { "8": { payload: "{}" } };
    cloudLastSlotSyncedMap["2026-12/dayStaff/8/0"] = "{}";
    cloudLastSharedSyncedMap["2026-12/dayShared/8"] = "{}";
    cloudInFlightKeys.add("2026-12/day/8");
  `);
  mgrDb.emit("stores/HNI23/months/2026-12/dayStaff", "child_removed", null, "8");
  mgrDb.emit("stores/HNI23/months/2026-12/dayShared", "child_removed", null, "8");
  assert.equal(sbMgr.$eval(`cloudQueuedRemoteNodes["2026-12/dayStaff/8"]?.kind`), "dayStaffRemoved");
  assert.equal(sbMgr.$eval(`cloudQueuedRemoteNodes["2026-12/dayShared/8"]?.kind`), "daySharedRemoved");
  assert.ok(sbMgr.$eval(`cloudRemoteDayStaffCache["2026-12"]["8"]`), "In-flight guard keeps dayStaff cache until push finishes");
  sbMgr.$eval(`
    cloudInFlightKeys.clear();
    db["2026-12"].days[8].vals.erp[0] = 350000;
    cloudPendingDirtyKeys.add("2026-12/day/8");
  `);
  await sbMgr.pushDirtyChangesToCloud(true);
  assert.equal(sbMgr.$eval(`cloudRemoteDayStaffCache["2026-12"]?.["8"]`), undefined, "finally drains queued dayStaffRemoved");
  assert.equal(sbMgr.$eval(`cloudRemoteDaySharedCache["2026-12"]?.["8"]`), undefined, "finally drains queued daySharedRemoved");

  mgrDb.emit("stores/HNI23/months/2026-12/days", "child_removed", null, "8");
  assert.equal(sbMgr.$eval(`db["2026-12"].days[8].vals.erp[0]`), 0, "days child_removed wipes day when not in-flight");

  // Manager mid-push queued dayRemoved via real child_removed on live mgrRaceDb: Day 6 (present on server -> preserved), Day 7 (deleted -> wiped)
  sbMgr.$eval(`
    detachCloudListeners();
    db["2026-12"].days[6].vals.erp[0] = 610000;
    db["2026-12"].days[7].vals.erp[0] = 710000;
    cloudLastSyncedMap["2026-12/day/6"] = JSON.stringify(extractDayForCloud(createEmptyDay()));
    cloudLastSyncedMap["2026-12/day/7"] = JSON.stringify(extractDayForCloud(createEmptyDay()));
    cloudPendingDirtyKeys.add("2026-12/day/6");
    cloudPendingDirtyKeys.add("2026-12/day/7");
  `);
  const onceCheckedPaths = [];
  const mgrRaceDb = makeMockFbDb({}, {
    onWrite: async (type, pathStr) => {
      if (type === "tx" && pathStr.endsWith("/days/6")) {
        mgrRaceDb.emit("stores/HNI23/months/2026-12/days", "child_removed", null, "6");
      } else if (type === "tx" && pathStr.endsWith("/days/7")) {
        mgrRaceDb.emit("stores/HNI23/months/2026-12/days", "child_removed", null, "7");
      }
    },
    onOnce: async (pathStr) => {
      onceCheckedPaths.push(pathStr);
      if (pathStr.endsWith("/days/7")) mgrRaceDb.setAt(pathStr, null);
    }
  });
  sbMgr.__mgrRaceDb = mgrRaceDb;
  sbMgr.$eval(`fbDb = window.__mgrRaceDb; attachCloudRealtimeListeners();`);
  await sbMgr.pushDirtyChangesToCloud(true);
  await new Promise(r => setTimeout(r, 30));
  assert.ok(onceCheckedPaths.some(p => p.endsWith("/days/6")) && onceCheckedPaths.some(p => p.endsWith("/days/7")), "Server .once() check ran on queued dayRemoved");
  assert.equal(sbMgr.$eval(`db["2026-12"].days[6].vals.erp[0]`), 610000, "Live mgrRaceDb queued dayRemoved preserves Day 6 when on server");
  assert.equal(sbMgr.$eval(`db["2026-12"].days[7].vals.erp[0]`), 0, "Live mgrRaceDb queued dayRemoved wipes Day 7 when deleted on server");
  sbMgr.__clearTimers();

  // 2. Staff attachCloudRealtimeListeners: non-in-flight dayPublic child_removed, daySlots/dayShared child_removed, handleSlotProjSnap/dayStaff drain, & dayPubRemoved 3 branches
  const sbSt = createSandbox();
  t.after(() => sbSt.__clearTimers());
  sbSt.saveCloudCfgToStorage({ apiKey: "AIzaSyTest", databaseURL: "https://test-default-rtdb.asia-southeast1.firebasedatabase.app", storeId: "HNI23" });
  const stDb = makeMockFbDb({});
  sbSt.__stDb = stDb;
  sbSt.$eval(`
    fbDb = window.__stDb;
    cloudUser = { uid: "u-st", email: "counter@hni23.vn" };
    cloudServerRole = "staff";
    cloudServerRoleChecked = true;
    cloudStaffPinnedSlot = "*";
    currentYear = 2026; currentMonth = 12; currentTab = "day-6";
    renderTabs = () => {}; renderApp = () => {}; updateAuthButtons = () => {}; updateCloudStatusUI = () => {};
    const m = ensureMonth();
    m.staff[0] = { name: "An", fullName: "An", erpCode: "", erpHashes: [computeErpTokenHash("111111")], bccs: "" };
    staffSelfEditCtx.erpCode = "111111";
    m.days[6].vals.bank[0] = 650000;
    m.days[7].vals.bank[0] = 510000;
    cloudRemoteDaySlotProjCache["2026-12"] = { "6": { "0": { payload: "{}" } }, "8": { "0": { payload: "{}" } } };
    cloudRemoteDaySharedCache["2026-12"] = { "6": { payload: "{}" } };
    cloudLastSharedSyncedMap["2026-12/dayShared/6"] = "{}";
    attachCloudRealtimeListeners();
  `);
  await sbSt.syncActiveStaffSlotFromCloud("2026-12", 0, { attachOnly: true, force: true });

  // Non-in-flight Staff dayPublic child_removed wipes Day 7
  stDb.emit("stores/HNI23/months/2026-12/dayPublic", "child_removed", null, "7");
  assert.equal(sbSt.$eval(`db["2026-12"].days[7].vals.bank[0]`), 0, "Non-in-flight Staff dayPublic child_removed wipes days[7]");

  stDb.emit("stores/HNI23/months/2026-12/daySlots/0", "child_removed", null, "6");
  assert.equal(sbSt.$eval(`cloudRemoteDaySlotProjCache["2026-12"]["6"]["0"]`), undefined);
  assert.equal(sbSt.$eval(`db["2026-12"].days[6].vals.bank[0]`), 650000, "daySlots child_removed preserves day data");

  stDb.emit("stores/HNI23/months/2026-12/dayShared", "child_removed", null, "6");
  assert.equal(sbSt.$eval(`cloudRemoteDaySharedCache["2026-12"]["6"]`), undefined);
  assert.equal(sbSt.$eval(`db["2026-12"].days[6].vals.bank[0]`), 650000, "Staff dayShared child_removed preserves day data");

  // In-flight daySlotRemoved + automatic drain
  sbSt.$eval(`cloudInFlightKeys.add("2026-12/day/8");`);
  stDb.emit("stores/HNI23/months/2026-12/daySlots/0", "child_removed", null, "8");
  assert.equal(sbSt.$eval(`cloudQueuedRemoteNodes["2026-12/daySlots/0/8"]?.kind`), "daySlotRemoved");
  assert.ok(sbSt.$eval(`cloudRemoteDaySlotProjCache["2026-12"]["8"]["0"]`));
  sbSt.$eval(`cloudInFlightKeys.clear();`);

  // Mid-push handleSlotProjSnap & dayStaff/6/0 queueing + automatic drain in finally updating db["2026-12"].days[6]
  const otherDay = sbSt.createEmptyDay();
  otherDay.vals.bank[0] = 650000;
  otherDay.vals.cuoc[0] = 99000;
  const futureDrainTs = Date.now() + 5000;
  const drainDb = makeMockFbDb({}, {
    onWrite: async (type, pathStr) => {
      if ((type === "set" || type === "tx") && pathStr.endsWith("/dayStaff/6/0")) {
        stDb.emit("stores/HNI23/months/2026-12/daySlots/0", "child_changed", {
          payload: JSON.stringify(sbSt.extractStaffSlotSlice(otherDay, 0)),
          updatedAt: futureDrainTs,
          clientId: "OTHER"
        }, "6");
        stDb.emit("stores/HNI23/months/2026-12/dayStaff/6/0", "value", {
          payload: JSON.stringify(sbSt.extractStaffSlotSlice(otherDay, 0)),
          updatedAt: futureDrainTs + 1,
          clientId: "OTHER"
        }, "0");
        assert.equal(sbSt.$eval(`cloudQueuedRemoteNodes["2026-12/daySlots/0/6"]?.kind`), "daySlot");
        assert.equal(sbSt.$eval(`cloudQueuedRemoteNodes["2026-12/dayStaff/6/0"]?.kind`), "dayStaff");
        assert.equal(sbSt.$eval(`db["2026-12"].days[6].vals.cuoc[0]`), 0, "Mid-push queued slot update does not mutate db prematurely");
      }
    }
  });
  sbSt.__drainDb = drainDb;
  sbSt.$eval(`
    fbDb = window.__drainDb;
    addStaffPendingSlot("2026-12", 6, 0);
    cloudPendingDirtyKeys.add("2026-12/day/6");
  `);
  await sbSt.pushDirtyChangesToCloud(true);
  assert.equal(sbSt.$eval(`db["2026-12"].days[6].vals.cuoc[0]`), 99000, "finally drains queued daySlots/dayStaff updates into days[6]");
  assert.equal(sbSt.$eval(`db["2026-12"].days[6].vals.bank[0]`), 650000);

  // dayPubRemoved outcome 1: transient read error -> abort without wiping local data
  let verifyReads = 0;
  const errVerifyDb = makeMockFbDb(drainDb.tree, {
    onWrite: async (type, pathStr) => {
      if ((type === "set" || type === "tx") && pathStr.endsWith("/dayStaff/6/0")) {
        stDb.emit("stores/HNI23/months/2026-12/dayPublic", "child_removed", null, "6");
      }
    },
    onOnce: async () => { verifyReads++; throw new Error("network_transient_error"); }
  });
  sbSt.__errVerifyDb = errVerifyDb;
  sbSt.$eval(`
    fbDb = window.__errVerifyDb;
    db["2026-12"].days[6].vals.bank[0] = 660000;
    addStaffPendingSlot("2026-12", 6, 0);
    cloudPendingDirtyKeys.add("2026-12/day/6");
    if (cloudSyncTimer) { clearTimeout(cloudSyncTimer); cloudSyncTimer = null; }
  `);
  await sbSt.pushDirtyChangesToCloud(true);
  await new Promise(r => setTimeout(r, 30));
  assert.ok(verifyReads >= 1, "dayPubRemoved drain attempts server verification");
  assert.equal(sbSt.$eval(`db["2026-12"].days[6].vals.bank[0]`), 660000, "Transient read error on dayPubRemoved aborts without wiping local data");

  // dayPubRemoved outcome 2: dayPublic absent + dayStaff exists -> preserve local & clear cloudRemoteDayPublicCache
  const keepPubDb = makeMockFbDb(drainDb.tree, {
    onWrite: async (type, pathStr) => {
      if ((type === "set" || type === "tx") && pathStr.endsWith("/dayStaff/6/0")) {
        stDb.emit("stores/HNI23/months/2026-12/dayPublic", "child_removed", null, "6");
      }
    }
  });
  sbSt.__keepPubDb = keepPubDb;
  sbSt.$eval(`
    fbDb = window.__keepPubDb;
    cloudRemoteDayPublicCache["2026-12"] = { "6": { payload: "{}" } };
    db["2026-12"].days[6].vals.bank[0] = 670000;
    addStaffPendingSlot("2026-12", 6, 0);
    cloudPendingDirtyKeys.add("2026-12/day/6");
    if (cloudSyncTimer) { clearTimeout(cloudSyncTimer); cloudSyncTimer = null; }
  `);
  await sbSt.pushDirtyChangesToCloud(true);
  await new Promise(r => setTimeout(r, 30));
  assert.equal(sbSt.$eval(`db["2026-12"].days[6].vals.bank[0]`), 670000, "dayPubRemoved with dayStaff present preserves local data");
  assert.equal(sbSt.$eval(`cloudRemoteDayPublicCache["2026-12"]["6"]`), undefined, "dayPubRemoved with dayStaff present clears dayPublic cache");

  // dayPubRemoved outcome 3: dayPublic absent + dayStaff absent -> wipe local data
  const wipePubDb = makeMockFbDb(drainDb.tree, {
    onWrite: async (type, pathStr) => {
      if ((type === "set" || type === "tx") && pathStr.endsWith("/dayStaff/6/0")) {
        stDb.emit("stores/HNI23/months/2026-12/dayPublic", "child_removed", null, "6");
      }
    },
    onOnce: async (pathStr) => {
      if (pathStr.includes("/dayPublic/") || pathStr.includes("/dayStaff/")) wipePubDb.setAt(pathStr, null);
    }
  });
  sbSt.__wipePubDb = wipePubDb;
  sbSt.$eval(`
    fbDb = window.__wipePubDb;
    db["2026-12"].days[6].vals.bank[0] = 680000;
    addStaffPendingSlot("2026-12", 6, 0);
    cloudPendingDirtyKeys.add("2026-12/day/6");
    if (cloudSyncTimer) { clearTimeout(cloudSyncTimer); cloudSyncTimer = null; }
  `);
  await sbSt.pushDirtyChangesToCloud(true);
  await new Promise(r => setTimeout(r, 30));
  assert.equal(sbSt.$eval(`db["2026-12"].days[6].vals.bank[0]`), 0, "dayPubRemoved with both absent wipes local data");
  sbSt.__clearTimers();
});

test("Iter3 C6: 4.5s bootWaitTimer, 6s auth timeout + late abort, off:manager locked sign-out, and verified offline boot no false alert", async (t) => {
  // 1. 4.5s bootWaitTimer in initCloudSyncOnBoot (including when cloudUser is set while !cloudServerRoleChecked)
  const sbBoot45 = createSandbox();
  t.after(() => sbBoot45.__clearTimers());
  sbBoot45.saveCloudCfgToStorage({ apiKey: "AIzaSyTest", databaseURL: "https://test-default-rtdb.asia-southeast1.firebasedatabase.app", storeId: "HNI23", requireCloudLogin: true });
  sbBoot45.$eval(`
    initFirebaseInstance = async () => {};
    attachCloudAuthStateListener = () => {};
    cloudUser = { uid: "u-wait", email: "w@hni23.vn" };
    cloudServerRoleChecked = false;
    showCloudLoginGate(true, "");
  `);
  const pBoot45 = sbBoot45.initCloudSyncOnBoot();
  await new Promise(r => setTimeout(r, 10));
  const bootWaitRec = sbBoot45.__scheduledTimers.find(tm => tm.ms === 4500 && !tm.cleared && !tm.fired);
  assert.ok(bootWaitRec, "4.5s bootWaitTimer registered");
  bootWaitRec.fn();
  const r45 = await pBoot45;
  assert.equal(r45, false);
  assert.equal(sbBoot45.document.body.classList.contains("cloud-gate-locked"), true);
  assert.ok(sbBoot45.__els.get("gateCloudErr").textContent.includes("Phản hồi chậm"));
  sbBoot45.__clearTimers();

  // 2. 6s timeout in attachCloudAuthStateListener + real slow onCloudAuthenticated resolves aborted with 0 listeners
  const sbAuth6 = createSandbox();
  t.after(() => sbAuth6.__clearTimers());
  sbAuth6.saveCloudCfgToStorage({ apiKey: "AIzaSyTest", databaseURL: "https://test-default-rtdb.asia-southeast1.firebasedatabase.app", storeId: "HNI23", requireCloudLogin: true });
  let authStateCb = null;
  let bootCallbackVal = "UNSET";
  let resolveSlowRole = null;
  const slowRoleDb = makeMockFbDb({ stores: { HNI23: { roles: { "u-slow": "manager" } } } }, {
    onOnce: async (p) => {
      if (p.includes("/roles/")) await new Promise(res => { resolveSlowRole = res; });
    }
  });
  sbAuth6.__slowRoleDb = slowRoleDb;
  sbAuth6.__captureAuthCb = (cb) => { authStateCb = cb; };
  sbAuth6.$eval(`
    fbDb = window.__slowRoleDb;
    fbAuth = { onAuthStateChanged: (cb) => { window.__captureAuthCb(cb); return () => {}; } };
    cloudAuthAttemptSeq = 1;
    showCloudLoginGate(true, "");
  `);
  sbAuth6.attachCloudAuthStateListener((v) => { bootCallbackVal = v; });
  const authRunP = authStateCb({ uid: "u-slow", email: "s@hni23.vn" });
  await new Promise(r => setTimeout(r, 20));
  const auth6Rec = sbAuth6.__scheduledTimers.find(tm => tm.ms === 6000 && !tm.cleared && !tm.fired);
  assert.ok(auth6Rec, "6s auth timeout registered");
  auth6Rec.fn();
  await authRunP;
  assert.equal(bootCallbackVal, false);
  assert.equal(sbAuth6.$eval(`cloudAuthAttemptSeq > 2`), true, "6s timeout advances cloudAuthAttemptSeq");
  assert.equal(sbAuth6.document.body.classList.contains("cloud-gate-locked"), true);
  assert.ok(sbAuth6.__els.get("gateCloudErr").textContent.includes("Phản hồi chậm"));
  if (resolveSlowRole) resolveSlowRole();
  await new Promise(r => setTimeout(r, 20));
  assert.equal(slowRoleDb.listeners.length, 0, "Late onCloudAuthenticated aborts without attaching listeners");
  sbAuth6.__clearTimers();

  // 3. cloudAccountLocked (off:manager) sign-out in onCloudAuthenticated and submitCloudGateLogin
  const sbLock = createSandbox();
  t.after(() => sbLock.__clearTimers());
  sbLock.saveCloudCfgToStorage({ apiKey: "AIzaSyTest", databaseURL: "https://test-default-rtdb.asia-southeast1.firebasedatabase.app", storeId: "HNI23", requireCloudLogin: true });
  const lockDb = makeMockFbDb({
    stores: { HNI23: { roles: { u_locked: "off:manager" } } }
  });
  let signOuts = 0;
  sbLock.__lockDb = lockDb;
  sbLock.__incSignOut = () => { signOuts++; };
  sbLock.setStoredCloudVerifiedUid("u_locked", "HNI23", "manager");
  sbLock.$eval(`
    fbDb = window.__lockDb;
    cloudUser = { uid: "u_locked", email: "locked@hni23.vn" };
    fbAuth = { currentUser: cloudUser, signOut: async () => { window.__incSignOut(); cloudUser = null; } };
    cloudAuthAttemptSeq = 1;
  `);
  const lockRes = await sbLock.onCloudAuthenticated(false);
  assert.equal(lockRes.locked, true);
  assert.equal(signOuts, 1);
  assert.equal(sbLock.$eval(`getStoredCloudVerifiedEntry()`), null);

  sbLock.$eval(`
    initFirebaseInstance = async () => {};
    attachCloudAuthStateListener = () => {};
    applySafeFirebasePersistence = async () => {};
    signInWithLoginId = async () => ({ user: { uid: "u_locked", email: "locked@hni23.vn" } });
    document.getElementById("gateCloudEmail").value = "locked@hni23.vn";
    document.getElementById("gateCloudPassword").value = "123456";
  `);
  await sbLock.submitCloudGateLogin();
  assert.ok(sbLock.__els.get("gateCloudErr").textContent.includes("ADMIN TẠM KHÓA"));
  assert.equal(signOuts, 2);
  sbLock.__clearTimers();

  // 4. Verified offline boot (cloudRoleFetchFailed = true + __testableInit()): unlocks gate cleanly with 0 false alerts
  const sbOff = createSandbox();
  t.after(() => sbOff.__clearTimers());
  sbOff.saveCloudCfgToStorage({ apiKey: "AIzaSyTest", databaseURL: "https://test-default-rtdb.asia-southeast1.firebasedatabase.app", storeId: "HNI23", requireCloudLogin: true });
  sbOff.setStoredCloudVerifiedUid("UID_VERIFIED_MGR", "HNI23", "manager");
  const offErrDb = makeMockFbDb({}, {
    onOnce: async () => { throw new Error("Network offline"); }
  });
  const capturedAlerts = [];
  sbOff.__offErrDb = offErrDb;
  sbOff.__capAlert = (m) => capturedAlerts.push(String(m || ""));
  sbOff.$eval(`
    window.alert = window.__capAlert;
    alert = window.__capAlert;
    fbDb = window.__offErrDb;
    cloudUser = { uid: "UID_VERIFIED_MGR", email: "mgr@hni23.vn" };
    fbAuth = { currentUser: cloudUser, signOut: async () => {}, onAuthStateChanged: (cb) => { setTimeout(() => cb(cloudUser), 5); return () => {}; } };
    initFirebaseInstance = async () => {};
    initLocalServerMode = async () => {};
    restoreRememberedHandles = async () => {};
    startAutoUpdateWatcher = () => {};
    cloudAuthAttemptSeq = 1;
    renderTabs = () => {}; renderApp = () => {}; updateAuthButtons = () => {}; updateCloudStatusUI = () => {};
  `);
  await sbOff.__testableInit();
  await new Promise(r => setTimeout(r, 360));
  assert.equal(sbOff.$eval(`cloudRoleFetchFailed`), true);
  assert.equal(sbOff.document.body.classList.contains("cloud-gate-locked"), false, "Verified offline __testableInit unlocks gate cleanly");
  assert.equal(sbOff.$eval(`getStoredCloudVerifiedEntry()?.uid`), "UID_VERIFIED_MGR");
  assert.equal(
    capturedAlerts.some(a => a.includes("CHƯA ĐƯỢC CẤP QUYỀN")),
    false,
    `Verified offline boot must NOT fire false permission alert, got: ${JSON.stringify(capturedAlerts)}`
  );
  sbOff.__clearTimers();
});

test("Iter3 Exports + Manifest Parity: exportExcelOfflineVerified, exportHandoverExcel, exportStaffSlipExcel XML, null-null BCCS, Blob capture & slot 6..8 claims", async (t) => {
  function assertStrictXmlValid(xmlText, label) {
    assert.ok(xmlText.startsWith("\uFEFF<?xml version=\"1.0\" encoding=\"UTF-8\"?>"), `${label}: BOM + XML decl`);
    const xml = xmlText.slice(1);
    assert.equal(/[\x00-\x08\x0B\x0C\x0E-\x1F]/.test(xml), false, `${label}: zero illegal XML 1.0 control chars`);
    const stack = [];
    const tagRe = /<\?[\s\S]*?\?>|<!--[\s\S]*?-->|<\/([A-Za-z_:][\w:.-]*)\s*>|<([A-Za-z_:][\w:.-]*)((?:\s+[A-Za-z_:][\w:.-]*\s*=\s*(?:"[^"]*"|'[^']*'))*)\s*(\/?)>/g;
    let lastIdx = 0;
    let m;
    while ((m = tagRe.exec(xml)) !== null) {
      const between = xml.slice(lastIdx, m.index);
      assert.equal(between.includes("<"), false, `${label}: raw < in text node`);
      assert.equal(/&(?!(?:amp|lt|gt|quot|apos|#\d+|#x[0-9a-fA-F]+);)/.test(between), false, `${label}: unescaped & in text node`);
      lastIdx = tagRe.lastIndex;
      if (m[1]) {
        const popped = stack.pop();
        assert.equal(popped, m[1], `${label}: closing tag </${m[1]}> matches <${popped}>`);
      } else if (m[2] && !m[4]) {
        stack.push(m[2]);
      }
    }
    assert.equal(stack.length, 0, `${label}: all tags closed (${stack.join(",")})`);
  }

  const sb = createSandbox();
  t.after(() => sb.__clearTimers());
  const blobDownloads = [];
  const origCreateEl = sb.document.createElement;
  sb.URL.createObjectURL = (blob) => {
    const url = "blob:test_" + blobDownloads.length;
    blobDownloads.push({ url, blob });
    return url;
  };
  sb.URL.revokeObjectURL = () => {};
  const anchorClicks = [];
  sb.document.createElement = (tag) => {
    const el = origCreateEl(tag);
    if (String(tag).toLowerCase() === "a") {
      el.click = () => anchorClicks.push({ href: el.href, download: el.download });
    }
    return el;
  };
  sb.$eval(`
    currentYear = 2026; currentMonth = 12; currentTab = "day-1";
    const m = ensureMonth();
    m.staff[0] = { name: "Phương", fullName: "Đinh Thanh Phương", erpCode: "840001", bccs: "PHUONG" };
    m.staff[1] = { name: "Toán", fullName: "Lê Ngọc Toán", erpCode: "840002", bccs: "TOAN" };
    // Leave m.staff[6..8] unconfigured at DEFAULT_STAFF ("NV7", "NV8", "NV9")

    const d = m.days[1];
    d.vals.erp[0] = 1000000;
    d.vals.dv098[0] = 200000;
    d.staffDenoms[0] = [2, 1, 0, 0, 0, 0, 0, 0, 0]; // 2*500k + 1*200k = 1,200,000 (3 bills)
    d.staffShifts[0] = "ca1";
    d.note = "QL note \\x00\\x07 <tag> & \\"quote\\"";
    d.staffNotes[0] = "NV note \\x0B 'single'";
    d.sharedReports = {
      bccs: {
        text: [
          "STT\\tMã hàng\\tMặt hàng\\tSố lượng\\tTiền có VAT\\tTổng tiền\\tVụ việc tài chính",
          "2200240005 | PHUONG - Đinh Thanh Phương",
          "1\\tSIM_P\\tSIM Phương\\t1\\t200000\\t200000\\t",
          "2200240005 | null - null",
          "2\\tDS_NULL\\tĐổi sim null\\t1\\t80000\\t80000\\t"
        ].join("\\n"),
        fileName: "bccs.xlsx",
        uploadedAt: Date.now(),
        by: "mgr"
      }
    };

    // Place unconfigured slots 6..8 pending cardClaims on Day 2 (keeping Day 1 handover clean)
    const d2 = m.days[2];
    d2.cardPool = [
      { id: "card_p6", key: "vnpay", staffIdx: -1, amount: 250000, detail: "02/12/2026 | MP6 | HNI23 | Phuong | Khach6 | HD6 | VNPay" },
      { id: "card_p7", key: "payoo", staffIdx: -1, amount: 150000, detail: "02/12/2026 | MP7 | HNI23 | Phuong | Khach7 | HD7 | Payoo" },
      { id: "card_p8", key: "onepay", staffIdx: -1, amount: 100000, detail: "02/12/2026 | MP8 | HNI23 | Phuong | Khach8 | HD8 | ONEPAY" }
    ];
    d2.cardClaims[6] = [{ id: "card_p6", from: -1, ts: 1700000000000 }];
    d2.cardClaims[7] = [{ id: "card_p7", from: -1, ts: 1700000000001 }];
    d2.cardClaims[8] = [{ id: "card_p8", from: -1, ts: 1700000000002 }];

    document.getElementById("ssShiftSel").value = "ca1";
    document.getElementById("ssManagerSel").value = "Lê Ngọc Toán";
    document.getElementById("ssNoteInp").value = "Slip\\x01 <n>&'\\"note";
    document.getElementById("hoManagerSelect").value = "Lê Ngọc Toán";
    document.getElementById("hoNoteInput").value = "Ho\\x02 <n>&'\\"note";
    document.getElementById("chkAutoFillManager").checked = true;
    document.getElementById("chkIncludeEndShift").checked = true;
    activeHandoverDay = 1;
    activeHandoverShiftMode = "all";
    activeStaffSlipCtx = { dayNum: 1, staffIdx: 0 };
  `);

  // Verify null - null isolation on Day 1 BCCS slip lines
  const bccsLinesDay1 = sb.$eval(`getStaffSlipBccsLines(db["2026-12"], db["2026-12"].days[1], 1, 0)`);
  assert.equal(bccsLinesDay1.length, 1);
  assert.equal(bccsLinesDay1[0].amount, 200000);

  const readBlobUtf8 = async (blob) => Buffer.from(await blob.arrayBuffer()).toString("utf8");

  // 1. exportExcelOfflineVerified (real downloadBlobFile -> Blob capture)
  sb.exportExcelOfflineVerified();
  assert.equal(anchorClicks.length, 1);
  assert.equal(anchorClicks[0].download, "Chot_Tien_HNI23_2026-12.xls");
  assert.ok(blobDownloads[0].blob instanceof Blob);
  assert.equal(blobDownloads[0].blob.type, "application/vnd.ms-excel;charset=utf-8");
  const monthXml = await readBlobUtf8(blobDownloads[0].blob);
  assertStrictXmlValid(monthXml, "exportExcelOfflineVerified");
  assert.ok(monthXml.includes("&lt;tag&gt; &amp; &quot;quote&quot;"));
  const ngay2Section = monthXml.slice(monthXml.indexOf('<Worksheet ss:Name="Ngay_2">'));
  assert.ok(ngay2Section.includes("Thẻ lên hộ (tính tạm)"));
  assert.ok(ngay2Section.includes("NV7") && ngay2Section.includes("NV8") && ngay2Section.includes("NV9"), "Day 2 includes unconfigured NV7..NV9");
  assert.ok(ngay2Section.includes(">250000<") && ngay2Section.includes(">150000<") && ngay2Section.includes(">100000<"), "Day 2 includes slot 6..8 pending card claim amounts");

  // 2. exportHandoverExcel
  sb.exportHandoverExcel();
  assert.equal(anchorClicks[1].download, "So_Ban_Giao_CuoiNgay_HNI23_2026-12-01.xls");
  const hoXml = await readBlobUtf8(blobDownloads[1].blob);
  assertStrictXmlValid(hoXml, "exportHandoverExcel");
  assert.ok(hoXml.includes("Ho &lt;n&gt;&amp;&#39;&quot;note"), "Handover note XML escaped with C0 stripped");
  const hoTotMatches = [...hoXml.matchAll(/<Cell ss:StyleID="TotN"><Data ss:Type="Number">(-?\d+)<\/Data><\/Cell>/g)].map(m => Number(m[1]));
  assert.deepEqual(hoTotMatches, [1000000, 200000, 1000000, 200000], "Handover TotN numeric cells match end-shift + total [1000000, 200000, 1000000, 200000]");

  // 3. exportStaffSlipExcel
  sb.exportStaffSlipExcel();
  assert.equal(anchorClicks[2].download, "Phieu_Chot_Tien_PHUONG_2026-12-01.xls");
  const slipXml = await readBlobUtf8(blobDownloads[2].blob);
  assertStrictXmlValid(slipXml, "exportStaffSlipExcel");
  assert.ok(slipXml.includes("Slip &lt;n&gt;&amp;&#39;&quot;note"), "Staff slip note XML escaped with C0 stripped");
  assert.equal(slipXml.includes("DS_NULL") || slipXml.includes("Đổi sim null"), false, "null - null BCCS row excluded from slip");
  const slipTotMatches = [...slipXml.matchAll(/<Cell ss:StyleID="TotN"><Data ss:Type="Number">(-?\d+)<\/Data><\/Cell>/g)].map(m => Number(m[1]));
  const slipSubMatches = [...slipXml.matchAll(/<Cell ss:StyleID="SubN"><Data ss:Type="Number">(-?\d+)<\/Data><\/Cell>/g)].map(m => Number(m[1]));
  const slipTotCMatches = [...slipXml.matchAll(/<Cell ss:StyleID="TotC"><Data ss:Type="Number">(-?\d+)<\/Data><\/Cell>/g)].map(m => Number(m[1]));
  const slipOkNMatches = [...slipXml.matchAll(/<Cell ss:StyleID="OkN"><Data ss:Type="Number">(-?\d+)<\/Data><\/Cell>/g)].map(m => Number(m[1]));
  assert.deepEqual(slipTotMatches, [1200000, 1200000], "Staff slip TotN matches [1200000, 1200000]");
  assert.deepEqual(slipSubMatches, [1000000, 200000], "Staff slip SubN matches [1000000, 200000]");
  assert.deepEqual(slipTotCMatches, [3], "Staff slip TotC matches totalBills=3");
  assert.deepEqual(slipOkNMatches, [0], "Staff slip OkN matches staffDiff=0");

  // 4. Manifest parity between src/assets/manifest.webmanifest and buildWebManifestJson()
  const srcManifest = JSON.parse(fs.readFileSync(path.join(ROOT, "src/assets/manifest.webmanifest"), "utf8"));
  const runtimeManifest = JSON.parse(sb.buildWebManifestJson());
  assert.deepEqual(runtimeManifest, srcManifest, "src/assets/manifest.webmanifest matches buildWebManifestJson()");
  sb.__clearTimers();
});

test("Iter3 Hardening Regressions: offline backoff loop prevention, slot hyd timeout + daySlots fallback + submitStaffErpUnlock barrier, and P5C edge cases", async (t) => {
  // 1. Offline network error backoff (no 250ms tight loop)
  const sbBackoff = createSandbox();
  t.after(() => sbBackoff.__clearTimers());
  sbBackoff.saveCloudCfgToStorage({ apiKey: "AIzaSyTest", databaseURL: "https://test-default-rtdb.asia-southeast1.firebasedatabase.app", storeId: "HNI23" });
  let writeAttempts = 0;
  const failDb = makeMockFbDb({}, {
    onWrite: async () => { writeAttempts++; throw new Error("network_offline"); }
  });
  sbBackoff.__failDb = failDb;
  sbBackoff.$eval(`
    fbDb = window.__failDb;
    cloudUser = { uid: "u-mgr", email: "mgr@hni23.vn" };
    cloudServerRole = "manager";
    cloudServerRoleChecked = true;
    currentYear = 2026; currentMonth = 12; currentTab = "day-4";
    const m = ensureMonth();
    m.days[4].vals.erp[0] = 250000;
    cloudPendingDirtyKeys.add("2026-12/day/4");
  `);
  await sbBackoff.pushDirtyChangesToCloud(true);
  assert.equal(writeAttempts, 1);
  assert.equal(sbBackoff.$eval(`cloudNextRetryAt > Date.now()`), true, "Network error sets future cloudNextRetryAt backoff");
  assert.equal(sbBackoff.$eval(`cloudPushNeedsRetry`), true, "Network error preserves cloudPushNeedsRetry for backoff/reconnect");
  assert.equal(sbBackoff.$eval(`cloudSyncTimer === null`), true, "Network error does NOT reschedule 250ms timer");
  await new Promise(r => setTimeout(r, 320));
  assert.equal(writeAttempts, 1, "No 250ms retry storm after offline push error");
  sbBackoff.__clearTimers();

  // 2a. syncActiveStaffSlotFromCloud offline .once() timeout releases hydKey cleanly
  const sbHydTimeout = createSandbox();
  t.after(() => sbHydTimeout.__clearTimers());
  sbHydTimeout.saveCloudCfgToStorage({ apiKey: "AIzaSyTest", databaseURL: "https://test-default-rtdb.asia-southeast1.firebasedatabase.app", storeId: "HNI23" });
  const hangDb = makeMockFbDb({}, { onOnce: () => new Promise(() => {}) });
  sbHydTimeout.__hangDb = hangDb;
  sbHydTimeout.$eval(`
    fbDb = window.__hangDb;
    cloudUser = { uid: "u-st", email: "counter@hni23.vn" };
    cloudServerRole = "staff";
    cloudServerRoleChecked = true;
    cloudConnected = false;
    currentYear = 2026; currentMonth = 12; currentTab = "day-6";
    const m = ensureMonth();
    m.staff[0] = { name: "An", fullName: "An", erpCode: "", erpHashes: [computeErpTokenHash("111111")], bccs: "" };
    staffSelfEditCtx.erpCode = "111111";
  `);
  const tStart = Date.now();
  const hydOk = await sbHydTimeout.syncActiveStaffSlotFromCloud("2026-12", 0, { force: true });
  assert.equal(hydOk, false, "Offline hanging .once() times out and returns false");
  assert.ok(Date.now() - tStart < 2500, "Disconnected hydration timeout settles around 1500ms");
  assert.equal(sbHydTimeout.$eval(`cloudHydratingStaffSlots.has("2026-12/0")`), false, "hydKey released in finally after timeout");
  sbHydTimeout.__clearTimers();

  // 2b. Pre-hydration .transaction() consults daySlots/$s/$dk when dayStaff/$dk/$s is null
  const _now19 = new Date();
  const _yr19 = _now19.getFullYear();
  const _mo19 = _now19.getMonth() + 1;
  const _dk19 = _now19.getDate();
  const _mk19 = `${_yr19}-${String(_mo19).padStart(2, "0")}`;
  const sbSlotFallback = createSandbox();
  t.after(() => sbSlotFallback.__clearTimers());
  sbSlotFallback.saveCloudCfgToStorage({ apiKey: "AIzaSyTest", databaseURL: "https://test-default-rtdb.asia-southeast1.firebasedatabase.app", storeId: "HNI23" });
  const mgrPreDay = sbSlotFallback.createEmptyDay();
  mgrPreDay.vals.bank[0] = 500000;
  const fallbackDb = makeMockFbDb({
    stores: {
      HNI23: {
        months: {
          [_mk19]: {
            daySlots: {
              "0": { [String(_dk19)]: { payload: JSON.stringify(sbSlotFallback.extractStaffSlotSlice(mgrPreDay, 0)), updatedAt: 100, clientId: "MGR" } }
            }
          }
        }
      }
    }
  });
  sbSlotFallback.__fallbackDb = fallbackDb;
  sbSlotFallback.$eval(`
    cloudUser = { uid: "u-st", email: "counter@hni23.vn" };
    cloudServerRole = "staff";
    cloudServerRoleChecked = true;
    cloudStaffPinnedSlot = "*";
    currentYear = ${_yr19}; currentMonth = ${_mo19}; currentTab = "day-${_dk19}";
    renderTabs = () => {}; renderApp = () => {}; updateAuthButtons = () => {}; updateCloudStatusUI = () => {};
    const m = ensureMonth();
    m.staff[0] = { name: "An", fullName: "An", erpCode: "", erpHashes: [computeErpTokenHash("111111")], bccs: "" };
    fbDb = null;
    document.getElementById("staffErpCodeInput").value = "111111";
    submitStaffErpUnlock();
    db[${JSON.stringify(_mk19)}].days[${_dk19}].vals.cuoc[0] = 75000;
    saveDB("${_mk19}/day/${_dk19}");
    if (cloudSyncTimer) { clearTimeout(cloudSyncTimer); cloudSyncTimer = null; }
    fbDb = window.__fallbackDb;
  `);
  await sbSlotFallback.pushDirtyChangesToCloud(true);
  const pushedFallback = JSON.parse(fallbackDb.getAt(`stores/HNI23/months/${_mk19}/dayStaff/${_dk19}/0`).payload);
  assert.equal(pushedFallback.vals.bank, 500000, "daySlots/0 fallback preserves Manager bank=500000 when dayStaff was null");
  assert.equal(pushedFallback.vals.cuoc, 75000, "daySlots/0 fallback merges local cuoc=75000");
  assert.equal(sbSlotFallback.$eval(`db[${JSON.stringify(_mk19)}].days[${_dk19}].vals.bank[0]`), 500000, "Live db updated with Manager bank=500000");
  sbSlotFallback.__clearTimers();

  // 2c. submitStaffErpUnlock auto-pull waits for slotHydPromise when hydration takes >350ms & delivers soft-lock
  const sbPullBarrier = createSandbox();
  t.after(() => sbPullBarrier.__clearTimers());
  sbPullBarrier.saveCloudCfgToStorage({ apiKey: "AIzaSyTest", databaseURL: "https://test-default-rtdb.asia-southeast1.firebasedatabase.app", storeId: "HNI23" });
  const lockedRemoteDay = sbPullBarrier.createEmptyDay();
  lockedRemoteDay.staffConfirms[0] = { ts: 1700000000000, time: "15:05", who: "An", sig: "An" };
  let autoPullCount = 0;
  sbPullBarrier.__incAutoPull = () => { autoPullCount++; };
  const slowLockDb = makeMockFbDb({
    stores: {
      HNI23: {
        months: {
          [_mk19]: {
            dayStaff: {
              [String(_dk19)]: { "0": { payload: JSON.stringify(sbPullBarrier.extractStaffSlotSlice(lockedRemoteDay, 0)), updatedAt: 200, clientId: "OTHER", slot: 0 } }
            }
          }
        }
      }
    }
  }, {
    onOnce: async (p) => {
      if (p.includes("/daySlots/") || p.includes("/dayStaff/")) await new Promise(r => setTimeout(r, 450));
    }
  });
  sbPullBarrier.__slowLockDb = slowLockDb;
  sbPullBarrier.$eval(`
    fbDb = window.__slowLockDb;
    cloudUser = { uid: "u-st", email: "counter@hni23.vn" };
    cloudServerRole = "staff";
    cloudServerRoleChecked = true;
    cloudStaffPinnedSlot = "*";
    currentYear = ${_yr19}; currentMonth = ${_mo19}; currentTab = "day-${_dk19}";
    renderTabs = () => {}; renderApp = () => {}; updateAuthButtons = () => {}; updateCloudStatusUI = () => {};
    pullMySharedReports = () => { window.__incAutoPull(); };
    const m = ensureMonth();
    m.staff[0] = { name: "An", fullName: "An", erpCode: "", erpHashes: [computeErpTokenHash("111111")], bccs: "" };
    m.days[${_dk19}].sharedReports = { erp: { text: "840001 | An | 100000", fileName: "e.xlsx", uploadedAt: Date.now(), by: "mgr" } };
    document.getElementById("staffErpCodeInput").value = "111111";
  `);
  sbPullBarrier.submitStaffErpUnlock();
  await new Promise(r => setTimeout(r, 600));
  assert.equal(autoPullCount, 0, "submitStaffErpUnlock waits for >350ms slot hydration and aborts auto-pull when soft-locked");
  sbPullBarrier.__clearTimers();

  // 3a. P5C edge case: !cloudLastSyncedMap[syncKey] + local bank[1]=100000 + hijacked ccq_1 when dayShared arrives before first push
  const sbCcqUnsynced = createSandbox();
  t.after(() => sbCcqUnsynced.__clearTimers());
  sbCcqUnsynced.saveCloudCfgToStorage({ apiKey: "AIzaSyTest", databaseURL: "https://test-default-rtdb.asia-southeast1.firebasedatabase.app", storeId: "HNI23" });
  sbCcqUnsynced.$eval(`
    cloudUser = { uid: "u-st2", email: "b@hni23.vn" };
    cloudServerRole = "staff";
    cloudServerRoleChecked = true;
    cloudStaffPinnedSlot = "*";
    currentYear = 2026; currentMonth = 12; currentTab = "day-6";
    renderTabs = () => {}; renderApp = () => {}; updateAuthButtons = () => {}; updateCloudStatusUI = () => {};
    const m = ensureMonth();
    m.staff[0] = { name: "An", fullName: "An", erpCode: "", erpHashes: [computeErpTokenHash("111111")], bccs: "" };
    m.staff[1] = { name: "Binh", fullName: "Binh", erpCode: "", erpHashes: [computeErpTokenHash("222222")], bccs: "" };
    staffSelfEditCtx.erpCode = "222222";
    m.days[6].bccsCcqItems = [{ id: "ccq_1", label: "CCQ A", amount: 55000, status: "applied", assignedStaffIdx: 1, applied: true }];
    m.days[6].vals.dv098[1] = 55000;
    m.days[6].vals.bank[1] = 100000;
    addStaffPendingSlot("2026-12", 6, 1);
  `);
  const oldRemoteSlot1 = {
    slot: 1,
    vals: { dv098: 55000 },
    ccqApplied: [{ id: "ccq_1", amount: 55000 }],
    staffDenoms: Array(9).fill(0)
  };
  const winnerShDay = sbCcqUnsynced.createEmptyDay();
  winnerShDay.bccsCcqItems = [{ id: "ccq_1", label: "CCQ A", amount: 55000, status: "applied", assignedStaffIdx: 0, applied: true }];
  const ccqDb = makeMockFbDb({
    stores: {
      HNI23: {
        months: {
          "2026-12": {
            dayStaff: { "6": { "1": { payload: JSON.stringify(oldRemoteSlot1), updatedAt: 100, clientId: "OLD", slot: 1 } } },
            dayShared: { "6": { payload: JSON.stringify(sbCcqUnsynced.extractSharedDaySlice(winnerShDay)), updatedAt: 200, clientId: "MGR", byManager: true } }
          }
        }
      }
    }
  });
  sbCcqUnsynced.__ccqDb = ccqDb;
  sbCcqUnsynced.$eval(`fbDb = window.__ccqDb; attachCloudRealtimeListeners();`);
  ccqDb.emit("stores/HNI23/months/2026-12/dayShared", "child_changed", ccqDb.getAt("stores/HNI23/months/2026-12/dayShared/6"), "6");
  await new Promise(r => setTimeout(r, 340));
  assert.equal(sbCcqUnsynced.$eval(`db["2026-12"].days[6].vals.bank[1]`), 100000, "Local bank[1]=100000 preserved when !cloudLastSyncedMap[syncKey]");
  assert.equal(sbCcqUnsynced.$eval(`db["2026-12"].days[6].vals.dv098[1]`), 0, "Local dv098[1] cleared to 0");
  const pushedCcqSlot1 = JSON.parse(ccqDb.getAt("stores/HNI23/months/2026-12/dayStaff/6/1").payload);
  assert.equal(pushedCcqSlot1.vals.bank, 100000, "Cloud dayStaff/6/1 preserves bank=100000");
  assert.equal(pushedCcqSlot1.vals.dv098 || 0, 0, "Cloud dayStaff/6/1 clears hijacked dv098 to 0");
  sbCcqUnsynced.__clearTimers();

  // 3b. P5C edge case: dayShared cached BEFORE dayPublic/daySlots arrives via handleDayPubSnap -> finalizeStaffDayMerge pushes back & clears stale Cloud dayStaff
  const sbPreShared = createSandbox();
  t.after(() => sbPreShared.__clearTimers());
  sbPreShared.saveCloudCfgToStorage({ apiKey: "AIzaSyTest", databaseURL: "https://test-default-rtdb.asia-southeast1.firebasedatabase.app", storeId: "HNI23" });
  const preShBase = sbPreShared.createEmptyDay();
  preShBase.bccsCcqItems = [{ id: "ccq_1", label: "CCQ A", amount: 55000, status: "applied", assignedStaffIdx: 1, applied: true }];
  preShBase.vals.dv098[1] = 55000;
  preShBase.slotMergedAt = { "1": 150 };
  const preShWinner = sbPreShared.createEmptyDay();
  preShWinner.bccsCcqItems = [{ id: "ccq_1", label: "CCQ A", amount: 55000, status: "applied", assignedStaffIdx: 0, applied: true }];
  const staleSlot1Payload = JSON.stringify(sbPreShared.extractStaffSlotSlice(preShBase, 1));
  const preShDb = makeMockFbDb({
    stores: {
      HNI23: {
        months: {
          "2026-12": {
            dayStaff: { "6": { "1": { payload: staleSlot1Payload, updatedAt: 150, clientId: "OLD", slot: 1 } } },
            dayShared: { "6": { payload: JSON.stringify(sbPreShared.extractSharedDaySlice(preShWinner)), updatedAt: 300, clientId: "MGR", byManager: true } }
          }
        }
      }
    }
  });
  sbPreShared.__preShDb = preShDb;
  sbPreShared.$eval(`
    fbDb = window.__preShDb;
    cloudUser = { uid: "u-st2", email: "b@hni23.vn" };
    cloudServerRole = "staff";
    cloudServerRoleChecked = true;
    cloudStaffPinnedSlot = "*";
    currentYear = 2026; currentMonth = 12; currentTab = "day-6";
    renderTabs = () => {}; renderApp = () => {}; updateAuthButtons = () => {}; updateCloudStatusUI = () => {};
    const m = ensureMonth();
    m.staff[0] = { name: "An", fullName: "An", erpCode: "", erpHashes: [computeErpTokenHash("111111")], bccs: "" };
    m.staff[1] = { name: "Binh", fullName: "Binh", erpCode: "", erpHashes: [computeErpTokenHash("222222")], bccs: "" };
    staffSelfEditCtx.erpCode = "222222";
    cloudRemoteDaySharedCache["2026-12"] = { "6": window.__preShDb.getAt("stores/HNI23/months/2026-12/dayShared/6") };
    cloudRemoteDaySlotProjCache["2026-12"] = { "6": { "1": { payload: ${JSON.stringify(staleSlot1Payload)}, updatedAt: 150 } } };
    cloudLastSlotSyncedMap["2026-12/dayStaff/6/1"] = ${JSON.stringify(staleSlot1Payload)};
    attachCloudRealtimeListeners();
  `);
  preShDb.emit("stores/HNI23/months/2026-12/dayPublic", "child_added", {
    payload: JSON.stringify(sbPreShared.extractDayPublicForCloud(preShBase)),
    updatedAt: 180,
    clientId: "MGR"
  }, "6");
  await new Promise(r => setTimeout(r, 340));
  assert.equal(sbPreShared.$eval(`db["2026-12"].days[6].vals.dv098[1]`), 0, "finalizeStaffDayMerge + overlayCachedStaffAndSharedOnDay clears dv098[1]");
  const afterPreShSlot1 = JSON.parse(preShDb.getAt("stores/HNI23/months/2026-12/dayStaff/6/1").payload);
  assert.equal(afterPreShSlot1.vals.dv098 || 0, 0, "handleDayPubSnap pushback clears stale Cloud dayStaff/6/1 dv098 to 0");
  sbPreShared.__clearTimers();
});

test("Iter4 P2B-Variant-B3: stale dayStaff/6/0 alongside newer daySlots/0/6 preserves Manager bank=500000+cuoc=10000, and Manager txDays removes stale dayStaff/6/0", async (t) => {
  // Part 1: Staff offline edit dv098[0]=20000 -> reconnect .transaction() prefers newer daySlots/0 (updatedAt: 500) over stale dayStaff (updatedAt: 100)
  const _nowB3 = new Date();
  const _yrB3 = _nowB3.getFullYear();
  const _moB3 = _nowB3.getMonth() + 1;
  const _dkB3 = _nowB3.getDate();
  const _mkB3 = `${_yrB3}-${String(_moB3).padStart(2, "0")}`;
  const sb = createSandbox();
  t.after(() => sb.__clearTimers());
  sb.saveCloudCfgToStorage({ apiKey: "AIzaSyTest", databaseURL: "https://test-default-rtdb.asia-southeast1.firebasedatabase.app", storeId: "HNI23" });

  const staleDay = sb.createEmptyDay();
  staleDay.vals.cuoc[0] = 10000;
  const staleSliceStr = JSON.stringify(sb.extractStaffSlotSlice(staleDay, 0));

  const mgrDay = sb.createEmptyDay();
  mgrDay.vals.bank[0] = 500000;
  mgrDay.vals.cuoc[0] = 10000;
  const mgrSliceStr = JSON.stringify(sb.extractStaffSlotSlice(mgrDay, 0));

  const cloudDb = makeMockFbDb({
    stores: {
      HNI23: {
        months: {
          [_mkB3]: {
            days: { [String(_dkB3)]: { payload: JSON.stringify(sb.extractDayForCloud(mgrDay)), updatedAt: 500, clientId: "MGR" } },
            dayPublic: { [String(_dkB3)]: { payload: JSON.stringify(sb.extractDayPublicForCloud(mgrDay)), updatedAt: 500, clientId: "MGR" } },
            daySlots: { "0": { [String(_dkB3)]: { payload: mgrSliceStr, updatedAt: 500, clientId: "MGR" } } },
            dayStaff: { [String(_dkB3)]: { "0": { payload: staleSliceStr, updatedAt: 100, clientId: "OLD_ST", slot: 0 } } }
          }
        }
      }
    }
  });
  sb.__cloudDb = cloudDb;
  sb.$eval(`
    cloudUser = { uid: "u-st", email: "counter@hni23.vn" };
    cloudServerRole = "staff";
    cloudServerRoleChecked = true;
    cloudStaffPinnedSlot = "*";
    currentYear = ${_yrB3}; currentMonth = ${_moB3}; currentTab = "day-${_dkB3}";
    renderTabs = () => {}; renderApp = () => {}; updateAuthButtons = () => {}; updateCloudStatusUI = () => {};
    const m = ensureMonth();
    m.staff[0] = { name: "An", fullName: "An", erpCode: "", erpHashes: [computeErpTokenHash("111111")], bccs: "" };
    // Simulate cached stale dayStaff + pre-existing cloudLastSlotSyncedMap while daySlots/0 was updated newer by Manager
    cloudLastSlotSyncedMap[${JSON.stringify(`${_mkB3}/dayStaff/${_dkB3}/0`)}] = ${JSON.stringify(staleSliceStr)};
    cloudRemoteDayStaffCache[${JSON.stringify(_mkB3)}] = { [String(${_dkB3})]: { "0": { payload: ${JSON.stringify(staleSliceStr)}, updatedAt: 100 } } };
    fbDb = null;
    document.getElementById("staffErpCodeInput").value = "111111";
    submitStaffErpUnlock();
    db[${JSON.stringify(_mkB3)}].days[${_dkB3}].vals.dv098[0] = 20000;
    saveDB("${_mkB3}/day/${_dkB3}");
    if (cloudSyncTimer) { clearTimeout(cloudSyncTimer); cloudSyncTimer = null; }
    fbDb = window.__cloudDb;
  `);
  await sb.pushDirtyChangesToCloud(true);
  const pushed0 = JSON.parse(cloudDb.getAt(`stores/HNI23/months/${_mkB3}/dayStaff/${_dkB3}/0`).payload);
  assert.equal(pushed0.vals.bank, 500000, "P2B-Variant-B3: Manager bank=500000 preserved over stale dayStaff");
  assert.equal(pushed0.vals.cuoc, 10000, "P2B-Variant-B3: cuoc=10000 preserved");
  assert.equal(pushed0.vals.dv098, 20000, "P2B-Variant-B3: Staff dv098=20000 merged");
  assert.equal(sb.$eval(`db[${JSON.stringify(_mkB3)}].days[${_dkB3}].vals.bank[0]`), 500000, "Local db synced with bank=500000");
  sb.__clearTimers();

  // Part 2: Manager offline txDays push removes stale dayStaff/6/0 while keeping untouched dayStaff/6/1
  const sbMgr = createSandbox();
  t.after(() => sbMgr.__clearTimers());
  sbMgr.saveCloudCfgToStorage({ apiKey: "AIzaSyTest", databaseURL: "https://test-default-rtdb.asia-southeast1.firebasedatabase.app", storeId: "HNI23" });
  const baseMgrDay = sbMgr.createEmptyDay();
  baseMgrDay.vals.cuoc[0] = 10000;
  const untouchedSlot1 = sbMgr.createEmptyDay();
  untouchedSlot1.vals.bank[1] = 333000;
  const mgrDb = makeMockFbDb({
    stores: {
      HNI23: {
        months: {
          "2026-12": {
            days: { "6": { payload: JSON.stringify(sbMgr.extractDayForCloud(baseMgrDay)), updatedAt: 100, clientId: "MGR0" } },
            dayStaff: {
              "6": {
                "0": { payload: JSON.stringify(sbMgr.extractStaffSlotSlice(baseMgrDay, 0)), updatedAt: 100, clientId: "ST0", slot: 0 },
                "1": { payload: JSON.stringify(sbMgr.extractStaffSlotSlice(untouchedSlot1, 1)), updatedAt: 200, clientId: "ST1", slot: 1 }
              }
            }
          }
        }
      }
    }
  });
  sbMgr.__mgrDb = mgrDb;
  sbMgr.$eval(`
    cloudUser = { uid: "u-mgr", email: "mgr@hni23.vn" };
    cloudServerRole = "manager";
    cloudServerRoleChecked = true;
    currentYear = 2026; currentMonth = 12; currentTab = "day-6";
    renderTabs = () => {}; renderApp = () => {}; updateAuthButtons = () => {}; updateCloudStatusUI = () => {};
    const m = ensureMonth();
    m.days[6].vals.cuoc[0] = 10000;
    cloudLastSyncedMap["2026-12/day/6"] = JSON.stringify(extractDayForCloud(m.days[6]));
    m.days[6].vals.bank[0] = 500000;
    fbDb = window.__mgrDb;
    cloudPendingDirtyKeys.add("2026-12/day/6");
  `);
  await sbMgr.pushDirtyChangesToCloud(true);
  assert.equal(mgrDb.getAt("stores/HNI23/months/2026-12/dayStaff/6/0"), null, "Manager txDays removes stale dayStaff/6/0 for modified slot 0");
  assert.ok(mgrDb.getAt("stores/HNI23/months/2026-12/dayStaff/6/1"), "Manager txDays preserves untouched slot 1 dayStaff/6/1");
  sbMgr.__clearTimers();
});

test("Iter4 P2B-Variant-C2: offline syncActiveStaffSlotFromCloud timeout re-attaches daySlots & watchDays on reconnect", async (t) => {
  const sb = createSandbox();
  t.after(() => sb.__clearTimers());
  sb.saveCloudCfgToStorage({ apiKey: "AIzaSyTest", databaseURL: "https://test-default-rtdb.asia-southeast1.firebasedatabase.app", storeId: "HNI23" });
  let blockReads = true;
  const mockDb = makeMockFbDb({}, {
    onOnce: async () => {
      if (blockReads) await new Promise(() => {});
    }
  });
  sb.__mockDb = mockDb;
  sb.$eval(`
    fbDb = window.__mockDb;
    cloudUser = { uid: "u-st", email: "counter@hni23.vn" };
    cloudServerRole = "staff";
    cloudServerRoleChecked = true;
    cloudStaffPinnedSlot = 0;
    cloudConnected = false;
    currentYear = 2026; currentMonth = 12; currentTab = "day-6";
    renderTabs = () => {}; renderApp = () => {}; updateAuthButtons = () => {}; updateCloudStatusUI = () => {};
    const m = ensureMonth();
    m.staff[0] = { name: "An", fullName: "An", erpCode: "", erpHashes: [computeErpTokenHash("111111")], bccs: "" };
    attachCloudRealtimeListeners();
  `);

  const hydOk = await sb.syncActiveStaffSlotFromCloud("2026-12", 0, { force: true });
  assert.equal(hydOk, false, "Timed out offline hydration returns false");
  assert.equal(sb.$eval(`cloudMonthDaySlotRef === null`), true, "daySlots ref not attached on timeout");
  assert.equal(sb.$eval(`cloudActiveSlotHydratedOk`), false);

  // Network recovers -> .info/connected emits true & attachCloudRealtimeListeners runs
  blockReads = false;
  mockDb.emit(".info/connected", "value", true);
  sb.attachCloudRealtimeListeners();
  await new Promise(r => setTimeout(r, 40));

  assert.equal(sb.$eval(`cloudMonthDaySlotRef !== null`), true, "daySlots listener re-attached after reconnect");
  assert.equal(sb.$eval(`cloudStaffExtraRefs.length > 0`), true, "watchDays dayStaff listeners re-attached");
  assert.equal(sb.$eval(`cloudActiveSlotHydratedOk`), true);

  const liveDay = sb.createEmptyDay();
  liveDay.vals.bank[0] = 900000;
  mockDb.emit("stores/HNI23/months/2026-12/daySlots/0", "child_added", {
    payload: JSON.stringify(sb.extractStaffSlotSlice(liveDay, 0)),
    updatedAt: Date.now() + 1000,
    clientId: "MGR"
  }, "6");
  assert.equal(sb.$eval(`db["2026-12"].days[6].vals.bank[0]`), 900000, "Staff receives live daySlots/0/6 bank=900000 after reconnect");
  sb.__clearTimers();
});

test("Iter4 P5C-b2: dayPublic -> dayShared -> daySlots/1 with unpopulated cloudLastSlotSyncedMap (and dayShared -> daySlots/1 -> dayPublic) clears local & Cloud dayStaff/6/1", async (t) => {
  // Order 1 (P5C-b2 exact): dayPublic -> dayShared -> daySlots/1
  const sb = createSandbox();
  t.after(() => sb.__clearTimers());
  sb.saveCloudCfgToStorage({ apiKey: "AIzaSyTest", databaseURL: "https://test-default-rtdb.asia-southeast1.firebasedatabase.app", storeId: "HNI23" });

  const pubDay = sb.createEmptyDay();
  pubDay.bccsCcqItems = [{ id: "ccq_1", label: "CCQ A", amount: 55000, status: "pending", assignedStaffIdx: -1, applied: false }];
  const winnerDay = sb.createEmptyDay();
  winnerDay.bccsCcqItems = [{ id: "ccq_1", label: "CCQ A", amount: 55000, status: "applied", assignedStaffIdx: 0, applied: true }];
  const staleSlot1Day = sb.createEmptyDay();
  staleSlot1Day.bccsCcqItems = [{ id: "ccq_1", label: "CCQ A", amount: 55000, status: "applied", assignedStaffIdx: 1, applied: true }];
  staleSlot1Day.vals.dv098[1] = 55000;
  const staleSlot1SliceStr = JSON.stringify(sb.extractStaffSlotSlice(staleSlot1Day, 1));

  const mockDb = makeMockFbDb({
    stores: {
      HNI23: {
        months: {
          "2026-12": {
            dayPublic: { "6": { payload: JSON.stringify(sb.extractDayPublicForCloud(pubDay)), updatedAt: 100, clientId: "MGR" } },
            dayShared: { "6": { payload: JSON.stringify(sb.extractSharedDaySlice(winnerDay)), updatedAt: 200, clientId: "MGR", byManager: true } },
            daySlots: { "1": { "6": { payload: staleSlot1SliceStr, updatedAt: 150, clientId: "MGR" } } },
            dayStaff: { "6": { "1": { payload: staleSlot1SliceStr, updatedAt: 150, clientId: "OLD", slot: 1 } } }
          }
        }
      }
    }
  });
  sb.__mockDb = mockDb;
  sb.$eval(`
    fbDb = window.__mockDb;
    cloudUser = { uid: "u-st2", email: "b@hni23.vn" };
    cloudServerRole = "staff";
    cloudServerRoleChecked = true;
    cloudStaffPinnedSlot = "*";
    currentYear = 2026; currentMonth = 12; currentTab = "day-6";
    renderTabs = () => {}; renderApp = () => {}; updateAuthButtons = () => {}; updateCloudStatusUI = () => {};
    const m = ensureMonth();
    m.staff[0] = { name: "An", fullName: "An", erpCode: "", erpHashes: [computeErpTokenHash("111111")], bccs: "" };
    m.staff[1] = { name: "Binh", fullName: "Binh", erpCode: "", erpHashes: [computeErpTokenHash("222222")], bccs: "" };
    staffSelfEditCtx.erpCode = "222222";
    attachCloudRealtimeListeners();
  `);
  await sb.syncActiveStaffSlotFromCloud("2026-12", 1, { attachOnly: true, force: true });
  assert.equal(sb.$eval(`Object.keys(cloudLastSlotSyncedMap).length`), 0, "cloudLastSlotSyncedMap starts unpopulated");

  mockDb.emit("stores/HNI23/months/2026-12/dayPublic", "child_added", mockDb.getAt("stores/HNI23/months/2026-12/dayPublic/6"), "6");
  mockDb.emit("stores/HNI23/months/2026-12/dayShared", "child_added", mockDb.getAt("stores/HNI23/months/2026-12/dayShared/6"), "6");
  mockDb.emit("stores/HNI23/months/2026-12/daySlots/1", "child_added", mockDb.getAt("stores/HNI23/months/2026-12/daySlots/1/6"), "6");

  await new Promise(r => setTimeout(r, 360));
  assert.equal(sb.$eval(`db["2026-12"].days[6].vals.dv098[1]`), 0, "P5C-b2: local dv098[1] cleared to 0");
  const cloudSlot1 = JSON.parse(mockDb.getAt("stores/HNI23/months/2026-12/dayStaff/6/1").payload);
  assert.equal(cloudSlot1.vals.dv098 || 0, 0, "P5C-b2: Cloud dayStaff/6/1 dv098 cleared to 0");
  sb.__clearTimers();

  // Order 4: dayShared -> daySlots/1 -> dayPublic
  const sbOrd4 = createSandbox();
  t.after(() => sbOrd4.__clearTimers());
  sbOrd4.saveCloudCfgToStorage({ apiKey: "AIzaSyTest", databaseURL: "https://test-default-rtdb.asia-southeast1.firebasedatabase.app", storeId: "HNI23" });
  const ord4Db = makeMockFbDb(mockDb.tree);
  ord4Db.setAt("stores/HNI23/months/2026-12/dayStaff/6/1", { payload: staleSlot1SliceStr, updatedAt: 150, clientId: "OLD", slot: 1 });
  sbOrd4.__ord4Db = ord4Db;
  sbOrd4.$eval(`
    fbDb = window.__ord4Db;
    cloudUser = { uid: "u-st2", email: "b@hni23.vn" };
    cloudServerRole = "staff";
    cloudServerRoleChecked = true;
    cloudStaffPinnedSlot = "*";
    currentYear = 2026; currentMonth = 12; currentTab = "day-6";
    renderTabs = () => {}; renderApp = () => {}; updateAuthButtons = () => {}; updateCloudStatusUI = () => {};
    const m = ensureMonth();
    m.staff[0] = { name: "An", fullName: "An", erpCode: "", erpHashes: [computeErpTokenHash("111111")], bccs: "" };
    m.staff[1] = { name: "Binh", fullName: "Binh", erpCode: "", erpHashes: [computeErpTokenHash("222222")], bccs: "" };
    staffSelfEditCtx.erpCode = "222222";
    attachCloudRealtimeListeners();
  `);
  await sbOrd4.syncActiveStaffSlotFromCloud("2026-12", 1, { attachOnly: true, force: true });
  ord4Db.emit("stores/HNI23/months/2026-12/dayShared", "child_added", ord4Db.getAt("stores/HNI23/months/2026-12/dayShared/6"), "6");
  ord4Db.emit("stores/HNI23/months/2026-12/daySlots/1", "child_added", ord4Db.getAt("stores/HNI23/months/2026-12/daySlots/1/6"), "6");
  ord4Db.emit("stores/HNI23/months/2026-12/dayPublic", "child_added", ord4Db.getAt("stores/HNI23/months/2026-12/dayPublic/6"), "6");
  await new Promise(r => setTimeout(r, 360));
  assert.equal(sbOrd4.$eval(`db["2026-12"].days[6].vals.dv098[1]`), 0, "Order 4: local dv098[1] cleared to 0");
  assert.equal(JSON.parse(ord4Db.getAt("stores/HNI23/months/2026-12/dayStaff/6/1").payload).vals.dv098 || 0, 0, "Order 4: Cloud dayStaff/6/1 dv098 cleared to 0");
  sbOrd4.__clearTimers();
});

test("Iter4 P7C-d2: mergeMonthMetaThreeWay and txMetas preserve staff[i].fullName edits alongside concurrent remote staff edits", async (t) => {
  const sb = createSandbox();
  t.after(() => sb.__clearTimers());
  sb.saveCloudCfgToStorage({ apiKey: "AIzaSyTest", databaseURL: "https://test-default-rtdb.asia-southeast1.firebasedatabase.app", storeId: "HNI23" });

  const baseMeta = sb.extractMonthMetaForCloud({});
  const remoteMeta = JSON.parse(JSON.stringify(baseMeta));
  remoteMeta.staff[1].name = "BinhCloud";
  const localMeta = JSON.parse(JSON.stringify(baseMeta));
  localMeta.staff[0].fullName = "Nguyen Van An";

  const mergedUnit = sb.mergeMonthMetaThreeWay(baseMeta, localMeta, remoteMeta);
  assert.equal(mergedUnit.staff[0].fullName, "Nguyen Van An", "mergeMonthMetaThreeWay preserves local staff[0].fullName");
  assert.equal(mergedUnit.staff[1].name, "BinhCloud", "mergeMonthMetaThreeWay preserves remote staff[1].name");

  // Also verify pushDirtyChangesToCloud txMetas end-to-end
  const mockDb = makeMockFbDb({
    stores: {
      HNI23: {
        months: {
          "2026-11": {
            meta: { payload: JSON.stringify(remoteMeta), updatedAt: 200, clientId: "OTHER_MGR" }
          }
        }
      }
    }
  });
  sb.__mockDb = mockDb;
  sb.$eval(`
    fbDb = window.__mockDb;
    cloudUser = { uid: "u-mgr", email: "mgr@hni23.vn" };
    cloudServerRole = "manager";
    cloudServerRoleChecked = true;
    renderTabs = () => {}; renderApp = () => {}; updateAuthButtons = () => {}; updateCloudStatusUI = () => {};
    const m11 = ensureRemoteMonthContainer("2026-11");
    cloudLastSyncedMap["2026-11/meta"] = JSON.stringify(extractMonthMetaForCloud(m11));
    m11.staff[0].fullName = "Nguyen Van An";
    cloudPendingDirtyKeys.add("2026-11/meta");
  `);
  await sb.pushDirtyChangesToCloud(true);
  const pushedMeta = JSON.parse(mockDb.getAt("stores/HNI23/months/2026-11/meta").payload);
  assert.equal(pushedMeta.staff[0].fullName, "Nguyen Van An", "txMetas preserves local fullName on Cloud");
  assert.equal(pushedMeta.staff[1].name, "BinhCloud", "txMetas preserves remote staff[1].name on Cloud");
  sb.__clearTimers();
});

test("Iter4 P1E-c2: offline reset of non-current month + reload + prior month edit + viewing reset month does NOT resurrect meta", async (t) => {
  const sb1 = createSandbox();
  t.after(() => sb1.__clearTimers());
  sb1.saveCloudCfgToStorage({ apiKey: "AIzaSyTest", databaseURL: "https://test-default-rtdb.asia-southeast1.firebasedatabase.app", storeId: "HNI23" });
  sb1.$eval(`
    cloudUser = { uid: "u-reg", email: "admin@hni23.vn" };
    cloudServerRole = "region";
    cloudServerRoleChecked = true;
    cloudConnected = false;
    uiPrompt = async () => "XOA";
    downloadBlobFile = () => {};
    renderTabs = () => {}; renderApp = () => {}; updateAuthButtons = () => {}; updateCloudStatusUI = () => {};
    currentYear = 2026; currentMonth = 10;
    const m10 = ensureMonth();
    m10.staff[0].name = "TenCu10";
    currentMonth = 11;
    const m11 = ensureMonth();
    m11.days[3].vals.erp[0] = 300000;
    currentMonth = 12;
    ensureMonth();
    persistDbToLocalStorage();
  `);
  const failDb = makeMockFbDb({}, { onWrite: async () => { throw new Error("offline"); } });
  sb1.__failDb = failDb;
  sb1.$eval(`fbDb = window.__failDb;`);
  await sb1.finishResetMonth("2026-11");
  assert.ok(sb1.readPendingResetMonths().includes("2026-11"));

  // Simulate offline reload preserving localStorage
  const sb2 = createSandbox();
  t.after(() => sb2.__clearTimers());
  for (const [k, v] of sb1.__ls.entries()) sb2.__ls.set(k, v);
  sb1.__clearTimers();

  const cloudTree = {
    stores: {
      HNI23: {
        roles: { "u-reg": "region" },
        months: {
          "2026-10": { meta: { payload: JSON.stringify(sb2.$eval(`extractMonthMetaForCloud({ staff: [{ name: "TenCu10" }, ...DEFAULT_STAFF.slice(1)] })`)) } },
          "2026-11": { meta: { payload: "{}" }, days: { "3": { payload: "{}" } } }
        }
      }
    }
  };
  const liveDb = makeMockFbDb(cloudTree);
  sb2.__liveDb = liveDb;
  sb2.$eval(`
    renderTabs = () => {}; renderApp = () => {}; updateAuthButtons = () => {}; updateCloudStatusUI = () => {};
    db = loadDB();
    currentYear = 2026; currentMonth = 10;
    const m10 = ensureMonth();
    m10.staff[0].name = "TenMoi10";
    saveDB();
    // Switch to view 2026-11 without editing 2026-11
    currentMonth = 11;
    ensureMonth();
    if (cloudSyncTimer) { clearTimeout(cloudSyncTimer); cloudSyncTimer = null; }
    fbDb = window.__liveDb;
    cloudUser = { uid: "u-reg", email: "admin@hni23.vn" };
    fbAuth = { currentUser: cloudUser, signOut: async () => {} };
    cloudAuthAttemptSeq = 1;
    cloudConnected = true;
  `);
  await sb2.onCloudAuthenticated(false);
  await new Promise(r => setTimeout(r, 380));
  assert.equal(liveDb.getAt("stores/HNI23/months/2026-11"), null, "P1E-c2: viewing empty reset month after prior-month edit must NOT resurrect 2026-11/meta or metaStaff");
  const m10Cloud = JSON.parse(liveDb.getAt("stores/HNI23/months/2026-10/meta").payload);
  assert.equal(m10Cloud.staff[0].name, "TenMoi10", "P1E-c2: 2026-10/meta still pushes TenMoi10");
  sb2.__clearTimers();
});

test("Iter4 Offline-Backoff-vs-HydTimeout: syncActiveStaffSlotFromCloud 1500ms timeout preserves cloudNextRetryAt backoff", async (t) => {
  const sb = createSandbox();
  t.after(() => sb.__clearTimers());
  sb.saveCloudCfgToStorage({ apiKey: "AIzaSyTest", databaseURL: "https://test-default-rtdb.asia-southeast1.firebasedatabase.app", storeId: "HNI23" });
  let writeAttempts = 0;
  const offDb = makeMockFbDb({}, {
    onWrite: async () => { writeAttempts++; throw new Error("network_offline"); },
    onOnce: () => new Promise(() => {})
  });
  sb.__offDb = offDb;
  sb.$eval(`
    fbDb = window.__offDb;
    cloudUser = { uid: "u-st", email: "counter@hni23.vn" };
    cloudServerRole = "staff";
    cloudServerRoleChecked = true;
    cloudStaffPinnedSlot = "*";
    cloudConnected = false;
    currentYear = 2026; currentMonth = 12; currentTab = "day-6";
    const m = ensureMonth();
    m.staff[0] = { name: "An", fullName: "An", erpCode: "", erpHashes: [computeErpTokenHash("111111")], bccs: "" };
    staffSelfEditCtx.erpCode = "111111";
    m.days[6].vals.bank[0] = 123000;
    addStaffPendingSlot("2026-12", 6, 0);
    cloudPendingDirtyKeys.add("2026-12/day/6");
  `);
  await sb.pushDirtyChangesToCloud(true);
  assert.equal(writeAttempts, 1);
  assert.equal(sb.$eval(`cloudNextRetryAt > Date.now()`), true, "Initial failed offline push sets backoff");

  const hydOk = await sb.syncActiveStaffSlotFromCloud("2026-12", 0, { force: true });
  assert.equal(hydOk, false);
  assert.equal(sb.$eval(`cloudNextRetryAt > Date.now()`), true, "Hydration timeout preserves cloudNextRetryAt backoff");
  assert.equal(sb.$eval(`cloudSyncTimer === null`), true, "Hydration timeout does NOT arm 250ms debounce timer during backoff");
  await new Promise(r => setTimeout(r, 400));
  assert.equal(writeAttempts, 1, "No extra push within 400ms after hydration timeout during backoff");
  sb.__clearTimers();
});

test("Iter5 P5C-S3-C8-SharedCounter-Hijack: shared-counter writerSet=[0,1] blocks CCQ slot hijack, cleans stale dayStaff, and prevents mergeDayThreeWay hijack", async (t) => {
  // Part A: Unit checks on mergeSharedDaySliceThreeWay with writerSet=[0, 1]
  const sbU = createSandbox();
  t.after(() => sbU.__clearTimers());
  const baseSh = { bccsCcqItems: [{ id: "ccq_1", label: "CCQ A", amount: 55000, status: "pending", assignedStaffIdx: -1, applied: false }] };
  const localSh = { bccsCcqItems: [{ id: "ccq_1", label: "CCQ A", amount: 55000, status: "applied", assignedStaffIdx: 1, applied: true }] };
  const remoteSh = { bccsCcqItems: [{ id: "ccq_1", label: "CCQ A", amount: 55000, status: "applied", assignedStaffIdx: 0, applied: true }] };

  const unitRes = sbU.mergeSharedDaySliceThreeWay(baseSh, localSh, remoteSh, true, [0, 1]);
  assert.equal(unitRes.merged.bccsCcqItems[0].assignedStaffIdx, 0, "writerSet=[0,1] does NOT hijack slot 0 claim to slot 1");
  assert.equal(unitRes.rejectedCcqClaims.length, 1);
  assert.deepEqual(JSON.parse(JSON.stringify(unitRes.rejectedCcqClaims[0])), { id: "ccq_1", amount: 55000, slot: 1, winnerSlot: 0 });

  // Idempotency when local already equals remote winner
  const idemRes = sbU.mergeSharedDaySliceThreeWay(baseSh, remoteSh, remoteSh, true, [0, 1]);
  assert.equal(idemRes.merged.bccsCcqItems[0].assignedStaffIdx, 0);
  assert.equal(idemRes.rejectedCcqClaims.length, 0);

  // Self-unapply still allowed when slot 0 itself claimed & unchecked
  const selfUnapplyRes = sbU.mergeSharedDaySliceThreeWay(remoteSh, baseSh, remoteSh, true, [0, 1]);
  assert.equal(selfUnapplyRes.merged.bccsCcqItems[0].status, "pending");
  assert.equal(selfUnapplyRes.rejectedCcqClaims.length, 0);
  assert.equal(selfUnapplyRes.anyChanged, true);

  // Unauthorized new claim (slot 2 not in writerSet=[0,1]) ignored without inverted rejectedCcqClaims
  const unauthNew = { bccsCcqItems: [{ id: "ccq_new", label: "New", amount: 40000, status: "applied", assignedStaffIdx: 2, applied: true }] };
  const unauthRes = sbU.mergeSharedDaySliceThreeWay({}, unauthNew, {}, true, [0, 1]);
  assert.equal(unauthRes.merged.bccsCcqItems.length, 0);
  assert.equal(unauthRes.rejectedCcqClaims.length, 0);
  sbU.__clearTimers();

  // Part B: E2E shared-counter pushDirtyChangesToCloud(true) with pending slot 0 + ccq_1->slot 1 + stale dayStaff/6/1
  const sb = createSandbox();
  t.after(() => sb.__clearTimers());
  sb.saveCloudCfgToStorage({ apiKey: "AIzaSyTest", databaseURL: "https://test-default-rtdb.asia-southeast1.firebasedatabase.app", storeId: "HNI23" });
  const winDay = sb.createEmptyDay();
  winDay.bccsCcqItems = [{ id: "ccq_1", label: "CCQ A", amount: 55000, status: "applied", assignedStaffIdx: 0, applied: true }];
  winDay.vals.dv098[0] = 55000;
  const staleS1Day = sb.createEmptyDay();
  staleS1Day.bccsCcqItems = [{ id: "ccq_1", label: "CCQ A", amount: 55000, status: "applied", assignedStaffIdx: 1, applied: true }];
  staleS1Day.vals.dv098[1] = 55000;
  const staleS1Slice = sb.extractStaffSlotSlice(staleS1Day, 1);

  const cloudDb = makeMockFbDb({
    stores: {
      HNI23: {
        months: {
          "2026-12": {
            days: { "6": { payload: JSON.stringify(sb.extractDayForCloud(winDay)), updatedAt: 200, clientId: "MGR" } },
            dayPublic: { "6": { payload: JSON.stringify(sb.extractDayPublicForCloud(winDay)), updatedAt: 200, clientId: "MGR" } },
            dayShared: { "6": { payload: JSON.stringify(sb.extractSharedDaySlice(winDay)), updatedAt: 200, clientId: "MGR", byManager: true } },
            dayStaff: { "6": { "1": { payload: JSON.stringify(staleS1Slice), updatedAt: 150, clientId: "OLD_ST", slot: 1 } } }
          }
        }
      }
    }
  });
  sb.__cloudDb = cloudDb;
  sb.$eval(`
    fbDb = window.__cloudDb;
    cloudUser = { uid: "u-st2", email: "shared@hni23.vn" };
    cloudServerRole = "staff";
    cloudServerRoleChecked = true;
    cloudStaffPinnedSlot = "*";
    currentYear = 2026; currentMonth = 12; currentTab = "day-6";
    renderTabs = () => {}; renderApp = () => {}; updateAuthButtons = () => {}; updateCloudStatusUI = () => {};
    const m = ensureMonth();
    m.staff[0] = { name: "An", fullName: "An", erpCode: "", erpHashes: [computeErpTokenHash("111111")], bccs: "" };
    m.staff[1] = { name: "Binh", fullName: "Binh", erpCode: "", erpHashes: [computeErpTokenHash("222222")], bccs: "" };
    m.days[6].bccsCcqItems = [{ id: "ccq_1", label: "CCQ A", amount: 55000, status: "pending", assignedStaffIdx: -1, applied: false }];
    cloudLastSyncedMap["2026-12/day/6"] = JSON.stringify(extractDayForCloud(m.days[6]));
    m.days[6].vals.bank[0] = 10000;
    addStaffPendingSlot("2026-12", 6, 0);
    staffSelfEditCtx.erpCode = "222222";
    m.days[6].bccsCcqItems = [{ id: "ccq_1", label: "CCQ A", amount: 55000, status: "applied", assignedStaffIdx: 1, applied: true }];
    m.days[6].vals.dv098[1] = 55000;
    addStaffPendingSlot("2026-12", 6, 1);
    cloudPendingDirtyKeys.add("2026-12/day/6");
  `);
  await sb.pushDirtyChangesToCloud(true);
  assert.equal(JSON.parse(cloudDb.getAt("stores/HNI23/months/2026-12/dayShared/6").payload).bccsCcqItems[0].assignedStaffIdx, 0, "Cloud dayShared/6 keeps slot 0");
  assert.equal(sb.$eval(`db["2026-12"].days[6].bccsCcqItems[0].assignedStaffIdx`), 0, "Local db keeps slot 0");
  assert.equal(sb.$eval(`db["2026-12"].days[6].vals.dv098[1]`), 0, "Local dv098[1] subtracted to 0");
  assert.equal(JSON.parse(cloudDb.getAt("stores/HNI23/months/2026-12/dayStaff/6/1").payload).vals.dv098 || 0, 0, "Stale Cloud dayStaff/6/1 cleared to 0");
  assert.equal(JSON.parse(cloudDb.getAt("stores/HNI23/months/2026-12/dayStaff/6/0").payload).vals.bank, 10000, "Pending slot 0 bank=10000 synced cleanly");
  sb.__clearTimers();

  // Part B2: When Cloud dayStaff/6/1 did NOT exist and slot 1 has no other edits, rejected CCQ does NOT create an empty dayStaff/6/1 node
  const sbNoEmpty = createSandbox();
  t.after(() => sbNoEmpty.__clearTimers());
  sbNoEmpty.saveCloudCfgToStorage({ apiKey: "AIzaSyTest", databaseURL: "https://test-default-rtdb.asia-southeast1.firebasedatabase.app", storeId: "HNI23" });
  const cleanCloudDb = makeMockFbDb({
    stores: {
      HNI23: {
        months: {
          "2026-12": {
            days: { "6": { payload: JSON.stringify(sbNoEmpty.extractDayForCloud(winDay)), updatedAt: 200, clientId: "MGR" } },
            dayPublic: { "6": { payload: JSON.stringify(sbNoEmpty.extractDayPublicForCloud(winDay)), updatedAt: 200, clientId: "MGR" } },
            dayShared: { "6": { payload: JSON.stringify(sbNoEmpty.extractSharedDaySlice(winDay)), updatedAt: 200, clientId: "MGR", byManager: true } }
          }
        }
      }
    }
  });
  sbNoEmpty.__cleanCloudDb = cleanCloudDb;
  sbNoEmpty.$eval(`
    fbDb = window.__cleanCloudDb;
    cloudUser = { uid: "u-st2", email: "shared@hni23.vn" };
    cloudServerRole = "staff";
    cloudServerRoleChecked = true;
    cloudStaffPinnedSlot = "*";
    currentYear = 2026; currentMonth = 12; currentTab = "day-6";
    renderTabs = () => {}; renderApp = () => {}; updateAuthButtons = () => {}; updateCloudStatusUI = () => {};
    const m = ensureMonth();
    m.staff[0] = { name: "An", fullName: "An", erpCode: "", erpHashes: [computeErpTokenHash("111111")], bccs: "" };
    m.staff[1] = { name: "Binh", fullName: "Binh", erpCode: "", erpHashes: [computeErpTokenHash("222222")], bccs: "" };
    m.days[6].bccsCcqItems = [{ id: "ccq_1", label: "CCQ A", amount: 55000, status: "pending", assignedStaffIdx: -1, applied: false }];
    cloudLastSyncedMap["2026-12/day/6"] = JSON.stringify(extractDayForCloud(m.days[6]));
    m.days[6].vals.bank[0] = 10000;
    addStaffPendingSlot("2026-12", 6, 0);
    staffSelfEditCtx.erpCode = "222222";
    m.days[6].bccsCcqItems = [{ id: "ccq_1", label: "CCQ A", amount: 55000, status: "applied", assignedStaffIdx: 1, applied: true }];
    m.days[6].vals.dv098[1] = 55000;
    addStaffPendingSlot("2026-12", 6, 1);
    cloudPendingDirtyKeys.add("2026-12/day/6");
  `);
  await sbNoEmpty.pushDirtyChangesToCloud(true);
  assert.equal(cleanCloudDb.getAt("stores/HNI23/months/2026-12/dayStaff/6/1"), null, "Does NOT create empty dayStaff/6/1 when absent on Cloud");
  assert.equal(sbNoEmpty.$eval(`db["2026-12"].days[6].vals.dv098[1]`), 0);
  sbNoEmpty.__clearTimers();

  // Part C: dayPublic arrival via mergeDayThreeWay with writerSlots=[0, 1] blocks hijack & preserves bank[0]=10000
  const sbPub = createSandbox();
  t.after(() => sbPub.__clearTimers());
  sbPub.saveCloudCfgToStorage({ apiKey: "AIzaSyTest", databaseURL: "https://test-default-rtdb.asia-southeast1.firebasedatabase.app", storeId: "HNI23" });
  const pubDb = makeMockFbDb({});
  sbPub.__pubDb = pubDb;
  sbPub.$eval(`
    fbDb = window.__pubDb;
    cloudUser = { uid: "u-st2", email: "shared@hni23.vn" };
    cloudServerRole = "staff";
    cloudServerRoleChecked = true;
    cloudStaffPinnedSlot = "*";
    currentYear = 2026; currentMonth = 12; currentTab = "day-6";
    renderTabs = () => {}; renderApp = () => {}; updateAuthButtons = () => {}; updateCloudStatusUI = () => {};
    const m = ensureMonth();
    m.staff[0] = { name: "An", fullName: "An", erpCode: "", erpHashes: [computeErpTokenHash("111111")], bccs: "" };
    m.staff[1] = { name: "Binh", fullName: "Binh", erpCode: "", erpHashes: [computeErpTokenHash("222222")], bccs: "" };
    m.days[6].bccsCcqItems = [{ id: "ccq_1", label: "CCQ A", amount: 55000, status: "pending", assignedStaffIdx: -1, applied: false }];
    cloudLastSyncedMap["2026-12/day/6"] = JSON.stringify(extractDayForCloud(m.days[6]));
    m.days[6].vals.bank[0] = 10000;
    addStaffPendingSlot("2026-12", 6, 0);
    staffSelfEditCtx.erpCode = "222222";
    m.days[6].bccsCcqItems = [{ id: "ccq_1", label: "CCQ A", amount: 55000, status: "applied", assignedStaffIdx: 1, applied: true }];
    m.days[6].vals.dv098[1] = 55000;
    addStaffPendingSlot("2026-12", 6, 1);
    attachCloudRealtimeListeners();
  `);
  pubDb.emit("stores/HNI23/months/2026-12/dayPublic", "child_added", {
    payload: JSON.stringify(sbPub.extractDayPublicForCloud(winDay)),
    updatedAt: 300,
    clientId: "MGR"
  }, "6");
  assert.equal(sbPub.$eval(`db["2026-12"].days[6].bccsCcqItems[0].assignedStaffIdx`), 0, "mergeDayThreeWay keeps slot 0");
  assert.equal(sbPub.$eval(`db["2026-12"].days[6].vals.dv098[1]`), 0, "mergeDayThreeWay subtracts dv098[1] to 0");
  assert.equal(sbPub.$eval(`db["2026-12"].days[6].vals.bank[0]`), 10000, "mergeDayThreeWay keeps pending slot 0 bank=10000");
  sbPub.__clearTimers();
});

test("Iter5 P2B-Variant-B3-b: pre-hydrated same-session disconnect + Manager daySlots update + .info/connected reconnect uses .transaction() & preserves bank=500000", async (t) => {
  const sb = createSandbox();
  t.after(() => sb.__clearTimers());
  sb.saveCloudCfgToStorage({ apiKey: "AIzaSyTest", databaseURL: "https://test-default-rtdb.asia-southeast1.firebasedatabase.app", storeId: "HNI23" });

  const initDay = sb.createEmptyDay();
  initDay.vals.cuoc[0] = 10000;
  const initSliceStr = JSON.stringify(sb.extractStaffSlotSlice(initDay, 0));

  let failWrites = false;
  const cloudDb = makeMockFbDb({
    stores: {
      HNI23: {
        months: {
          "2026-12": {
            days: { "6": { payload: JSON.stringify(sb.extractDayForCloud(sb.createEmptyDay())), updatedAt: 100, clientId: "MGR" } },
            dayPublic: { "6": { payload: JSON.stringify(sb.extractDayPublicForCloud(sb.createEmptyDay())), updatedAt: 100, clientId: "MGR" } }
          }
        }
      }
    }
  }, {
    onWrite: async () => {
      if (failWrites) throw new Error("network_offline");
    }
  });
  sb.__cloudDb = cloudDb;
  sb.$eval(`
    fbDb = window.__cloudDb;
    cloudUser = { uid: "u-st", email: "counter@hni23.vn" };
    cloudServerRole = "staff";
    cloudServerRoleChecked = true;
    cloudStaffPinnedSlot = 0;
    cloudConnected = true;
    currentYear = 2026; currentMonth = 12; currentTab = "day-6";
    renderTabs = () => {}; renderApp = () => {}; updateAuthButtons = () => {}; updateCloudStatusUI = () => {};
    const m = ensureMonth();
    m.staff[0] = { name: "An", fullName: "An", erpCode: "", erpHashes: [computeErpTokenHash("111111")], bccs: "" };
    staffSelfEditCtx.erpCode = "111111";
    attachCloudRealtimeListeners();
  `);
  await sb.syncActiveStaffSlotFromCloud("2026-12", 0, { force: true });
  sb.$eval(`
    db["2026-12"].days[6].vals.cuoc[0] = 10000;
    saveDB("2026-12/day/6");
    if (cloudSyncTimer) { clearTimeout(cloudSyncTimer); cloudSyncTimer = null; }
  `);
  await sb.pushDirtyChangesToCloud(true);
  assert.equal(sb.$eval(`cloudActiveSlotHydratedOk`), true);
  assert.equal(sb.$eval(`cloudLastSlotSyncedMap["2026-12/dayStaff/6/0"]`), initSliceStr);

  // Disconnect and edit dv098[0]=20000 offline
  failWrites = true;
  cloudDb.emit(".info/connected", "value", false);
  assert.equal(sb.$eval(`cloudActiveSlotHydratedOk`), false, "Disconnect invalidates cloudActiveSlotHydratedOk");
  assert.equal(sb.$eval(`cloudStaffSlotNeedsHydration`), true, "Disconnect flags cloudStaffSlotNeedsHydration");
  sb.$eval(`
    db["2026-12"].days[6].vals.dv098[0] = 20000;
    saveDB("2026-12/day/6");
    if (cloudSyncTimer) { clearTimeout(cloudSyncTimer); cloudSyncTimer = null; }
  `);
  await sb.pushDirtyChangesToCloud(true);
  assert.equal(sb.$eval(`cloudNextRetryAt > Date.now()`), true);
  assert.equal(sb.$eval(`cloudPushNeedsRetry`), true);

  // While offline, Manager updates bank=500000 + cuoc=10000 in days/6, dayPublic/6, daySlots/0/6 and clears dayStaff/6/0
  const mgrUpdDay = sb.createEmptyDay();
  mgrUpdDay.vals.bank[0] = 500000;
  mgrUpdDay.vals.cuoc[0] = 10000;
  const mgrUpdSliceStr = JSON.stringify(sb.extractStaffSlotSlice(mgrUpdDay, 0));
  const mgrUpdTs = Date.now() + 5000;
  cloudDb.setAt("stores/HNI23/months/2026-12/days/6", { payload: JSON.stringify(sb.extractDayForCloud(mgrUpdDay)), updatedAt: mgrUpdTs, clientId: "MGR" });
  cloudDb.setAt("stores/HNI23/months/2026-12/dayPublic/6", { payload: JSON.stringify(sb.extractDayPublicForCloud(mgrUpdDay)), updatedAt: mgrUpdTs, clientId: "MGR" });
  cloudDb.setAt("stores/HNI23/months/2026-12/daySlots/0/6", { payload: mgrUpdSliceStr, updatedAt: mgrUpdTs, clientId: "MGR" });
  cloudDb.setAt("stores/HNI23/months/2026-12/dayStaff/6/0", null);

  const opsBeforeReconnect = cloudDb.ops.length;
  failWrites = false;
  cloudDb.emit(".info/connected", "value", true);
  assert.equal(sb.$eval(`cloudNextRetryAt`), 0, ".info/connected reconnect clears cloudNextRetryAt=0");
  const tReconnStart = Date.now();
  while (Date.now() - tReconnStart < 1500) {
    if (cloudDb.getAt("stores/HNI23/months/2026-12/dayStaff/6/0") && !sb.$eval(`cloudPushInFlight`)) break;
    await new Promise(r => setTimeout(r, 25));
  }

  const postOps = cloudDb.ops.slice(opsBeforeReconnect).filter(o => o.path.endsWith("/dayStaff/6/0"));
  assert.ok(postOps.some(o => o.type === "tx"), "Reconnect slot write must use .transaction()");
  assert.equal(postOps.some(o => o.type === "set"), false, "Blind .set() must never be used on Staff slot writes");
  const pushedVals = JSON.parse(cloudDb.getAt("stores/HNI23/months/2026-12/dayStaff/6/0").payload).vals;
  assert.equal(pushedVals.dv098, 20000);
  assert.equal(pushedVals.cuoc, 10000);
  assert.equal(pushedVals.bank, 500000);
  assert.equal(sb.$eval(`db["2026-12"].days[6].vals.bank[0]`), 500000);
  sb.__clearTimers();
});

test("Iter5 P2B-Variant-B3-c: fresh daySlots read overwrites stale projection cache, timeout retains cache with 0 unhandled rejections, and explicit null evicts stale cache", async (t) => {
  // 1. Fresh daySlots/0/6 (updatedAt: 500) overwrites stale cache (updatedAt: 100)
  const sb = createSandbox();
  t.after(() => sb.__clearTimers());
  sb.saveCloudCfgToStorage({ apiKey: "AIzaSyTest", databaseURL: "https://test-default-rtdb.asia-southeast1.firebasedatabase.app", storeId: "HNI23" });

  const staleDay = sb.createEmptyDay();
  staleDay.vals.cuoc[0] = 10000;
  const staleSliceStr = JSON.stringify(sb.extractStaffSlotSlice(staleDay, 0));

  const freshDay = sb.createEmptyDay();
  freshDay.vals.bank[0] = 500000;
  freshDay.vals.cuoc[0] = 10000;
  const freshSliceStr = JSON.stringify(sb.extractStaffSlotSlice(freshDay, 0));

  const cloudDb = makeMockFbDb({
    stores: {
      HNI23: {
        months: {
          "2026-12": {
            daySlots: { "0": { "6": { payload: freshSliceStr, updatedAt: 500, clientId: "MGR" } } },
            dayStaff: { "6": { "0": { payload: staleSliceStr, updatedAt: 100, clientId: "OLD_ST", slot: 0 } } }
          }
        }
      }
    }
  });
  sb.__cloudDb = cloudDb;
  sb.$eval(`
    fbDb = window.__cloudDb;
    cloudUser = { uid: "u-st", email: "counter@hni23.vn" };
    cloudServerRole = "staff";
    cloudServerRoleChecked = true;
    cloudStaffPinnedSlot = 0;
    currentYear = 2026; currentMonth = 12; currentTab = "day-6";
    renderTabs = () => {}; renderApp = () => {}; updateAuthButtons = () => {}; updateCloudStatusUI = () => {};
    const m = ensureMonth();
    m.staff[0] = { name: "An", fullName: "An", erpCode: "", erpHashes: [computeErpTokenHash("111111")], bccs: "" };
    m.days[6].vals.cuoc[0] = 10000;
    cloudLastSyncedMap["2026-12/day/6"] = JSON.stringify(extractDayForCloud(m.days[6]));
    cloudLastSlotSyncedMap["2026-12/dayStaff/6/0"] = ${JSON.stringify(staleSliceStr)};
    cloudRemoteDaySlotProjCache["2026-12"] = { "6": { "0": { payload: ${JSON.stringify(staleSliceStr)}, updatedAt: 100 } } };
    staffSelfEditCtx.erpCode = "111111";
    m.days[6].vals.dv098[0] = 20000;
    addStaffPendingSlot("2026-12", 6, 0);
    cloudPendingDirtyKeys.add("2026-12/day/6");
  `);
  await sb.pushDirtyChangesToCloud(true);
  assert.equal(sb.$eval(`cloudRemoteDaySlotProjCache["2026-12"]["6"]["0"].updatedAt`), 500, "Fresh daySlots/0/6 updates stale cache");
  const pushed1 = JSON.parse(cloudDb.getAt("stores/HNI23/months/2026-12/dayStaff/6/0").payload).vals;
  assert.equal(pushed1.bank, 500000);
  assert.equal(pushed1.cuoc, 10000);
  assert.equal(pushed1.dv098, 20000);
  assert.equal(sb.$eval(`db["2026-12"].days[6].vals.bank[0]`), 500000);
  sb.__clearTimers();

  // 2. Timeout + post-timeout rejection on daySlots once("value") retains cache & causes 0 unhandled rejections
  const unhandled = [];
  const onUnhandled = (err) => { unhandled.push(err); };
  process.on("unhandledRejection", onUnhandled);
  try {
    const sbTo = createSandbox();
    t.after(() => sbTo.__clearTimers());
    sbTo.saveCloudCfgToStorage({ apiKey: "AIzaSyTest", databaseURL: "https://test-default-rtdb.asia-southeast1.firebasedatabase.app", storeId: "HNI23" });
    const hangDb = makeMockFbDb({}, {
      onOnce: (p) => {
        if (p.includes("/daySlots/0/6")) {
          return new Promise((_, rej) => {
            setTimeout(() => rej(new Error("late_proj_err")), 1560);
          });
        }
      }
    });
    sbTo.__hangDb = hangDb;
    sbTo.$eval(`
      fbDb = window.__hangDb;
      cloudUser = { uid: "u-st", email: "counter@hni23.vn" };
      cloudServerRole = "staff";
      cloudServerRoleChecked = true;
      cloudStaffPinnedSlot = 0;
      cloudConnected = false;
      currentYear = 2026; currentMonth = 12; currentTab = "day-6";
      renderTabs = () => {}; renderApp = () => {}; updateAuthButtons = () => {}; updateCloudStatusUI = () => {};
      const m = ensureMonth();
      m.staff[0] = { name: "An", fullName: "An", erpCode: "", erpHashes: [computeErpTokenHash("111111")], bccs: "" };
      m.days[6].vals.cuoc[0] = 10000;
      cloudLastSyncedMap["2026-12/day/6"] = JSON.stringify(extractDayForCloud(m.days[6]));
      cloudLastSlotSyncedMap["2026-12/dayStaff/6/0"] = ${JSON.stringify(staleSliceStr)};
      cloudRemoteDaySlotProjCache["2026-12"] = { "6": { "0": { payload: ${JSON.stringify(freshSliceStr)}, updatedAt: 100 } } };
      staffSelfEditCtx.erpCode = "111111";
      m.days[6].vals.dv098[0] = 20000;
      addStaffPendingSlot("2026-12", 6, 0);
      cloudPendingDirtyKeys.add("2026-12/day/6");
    `);
    await sbTo.pushDirtyChangesToCloud(true);
    await new Promise(r => setTimeout(r, 120));
    assert.equal(unhandled.length, 0, "Post-timeout .once() rejection must NOT emit unhandledRejection");
    assert.equal(sbTo.$eval(`cloudRemoteDaySlotProjCache["2026-12"]["6"]["0"].updatedAt`), 100, "Timeout retains cached daySlots fallback");
    assert.equal(JSON.parse(hangDb.getAt("stores/HNI23/months/2026-12/dayStaff/6/0").payload).vals.bank, 500000);
    sbTo.__clearTimers();
  } finally {
    process.off("unhandledRejection", onUnhandled);
  }

  // 3. Explicit null from server evicts stale cache so deleted daySlots is not resurrected
  const sbNull = createSandbox();
  t.after(() => sbNull.__clearTimers());
  sbNull.saveCloudCfgToStorage({ apiKey: "AIzaSyTest", databaseURL: "https://test-default-rtdb.asia-southeast1.firebasedatabase.app", storeId: "HNI23" });
  const nullDb = makeMockFbDb({});
  sbNull.__nullDb = nullDb;
  sbNull.$eval(`
    fbDb = window.__nullDb;
    cloudUser = { uid: "u-st", email: "counter@hni23.vn" };
    cloudServerRole = "staff";
    cloudServerRoleChecked = true;
    cloudStaffPinnedSlot = 0;
    currentYear = 2026; currentMonth = 12; currentTab = "day-6";
    renderTabs = () => {}; renderApp = () => {}; updateAuthButtons = () => {}; updateCloudStatusUI = () => {};
    const m = ensureMonth();
    m.staff[0] = { name: "An", fullName: "An", erpCode: "", erpHashes: [computeErpTokenHash("111111")], bccs: "" };
    m.days[6].vals.cuoc[0] = 10000;
    cloudLastSyncedMap["2026-12/day/6"] = JSON.stringify(extractDayForCloud(m.days[6]));
    cloudRemoteDaySlotProjCache["2026-12"] = { "6": { "0": { payload: ${JSON.stringify(freshSliceStr)}, updatedAt: 100 } } };
    staffSelfEditCtx.erpCode = "111111";
    m.days[6].vals.dv098[0] = 20000;
    addStaffPendingSlot("2026-12", 6, 0);
    cloudPendingDirtyKeys.add("2026-12/day/6");
  `);
  await sbNull.pushDirtyChangesToCloud(true);
  assert.equal(sbNull.$eval(`cloudRemoteDaySlotProjCache["2026-12"]["6"]["0"]`), undefined, "Explicit null evicts stale daySlots cache");
  assert.equal(JSON.parse(nullDb.getAt("stores/HNI23/months/2026-12/dayStaff/6/0").payload).vals.bank || 0, 0, "Deleted Manager bank is not resurrected from stale cache");
  sbNull.__clearTimers();
});

test("Iter5 P2B-Variant-B3-d2: Manager txDays atomic .transaction() cleanup preserves concurrent newer Staff write and deletes stale slot", async (t) => {
  const sbMgr = createSandbox();
  t.after(() => sbMgr.__clearTimers());
  sbMgr.saveCloudCfgToStorage({ apiKey: "AIzaSyTest", databaseURL: "https://test-default-rtdb.asia-southeast1.firebasedatabase.app", storeId: "HNI23" });

  const baseDay = sbMgr.createEmptyDay();
  baseDay.vals.cuoc[0] = 10000;
  baseDay.vals.cuoc[1] = 20000;

  const concurrentStaffDay = sbMgr.createEmptyDay();
  concurrentStaffDay.vals.dv098[0] = 99000;
  let injectedNewerWrite = false;

  const mgrDb = makeMockFbDb({
    stores: {
      HNI23: {
        months: {
          "2026-12": {
            days: { "6": { payload: JSON.stringify(sbMgr.extractDayForCloud(baseDay)), updatedAt: 100, clientId: "MGR0" } },
            dayStaff: {
              "6": {
                "0": { payload: JSON.stringify(sbMgr.extractStaffSlotSlice(baseDay, 0)), updatedAt: 100, clientId: "ST0", slot: 0 },
                "1": { payload: JSON.stringify(sbMgr.extractStaffSlotSlice(baseDay, 1)), updatedAt: 100, clientId: "ST1", slot: 1 }
              }
            }
          }
        }
      }
    }
  }, {
    onWrite: async (type, pathStr) => {
      if (pathStr === "stores/HNI23/months/2026-12/dayStaff/6/0") {
        assert.notEqual(type, "remove", "Non-atomic .remove() must NOT be called on dayStaff/6/0");
        if (type === "tx" && !injectedNewerWrite) {
          injectedNewerWrite = true;
          mgrDb.setAt(pathStr, {
            payload: JSON.stringify(sbMgr.extractStaffSlotSlice(concurrentStaffDay, 0)),
            updatedAt: Date.now() + 60000,
            clientId: "ST0_NEW",
            slot: 0
          });
        }
      }
    }
  });
  sbMgr.__mgrDb = mgrDb;
  sbMgr.$eval(`
    fbDb = window.__mgrDb;
    cloudUser = { uid: "u-mgr", email: "mgr@hni23.vn" };
    cloudServerRole = "manager";
    cloudServerRoleChecked = true;
    currentYear = 2026; currentMonth = 12; currentTab = "day-6";
    renderTabs = () => {}; renderApp = () => {}; updateAuthButtons = () => {}; updateCloudStatusUI = () => {};
    const m = ensureMonth();
    m.days[6].vals.cuoc[0] = 10000;
    m.days[6].vals.cuoc[1] = 20000;
    cloudLastSyncedMap["2026-12/day/6"] = JSON.stringify(extractDayForCloud(m.days[6]));
    m.days[6].vals.bank[0] = 500000;
    m.days[6].vals.bank[1] = 600000;
    cloudPendingDirtyKeys.add("2026-12/day/6");
  `);
  await sbMgr.pushDirtyChangesToCloud(true);
  assert.equal(mgrDb.ops.some(o => o.type === "tx" && o.path === "stores/HNI23/months/2026-12/dayStaff/6/0"), true);
  assert.equal(mgrDb.ops.some(o => o.type === "remove" && o.path === "stores/HNI23/months/2026-12/dayStaff/6/0"), false);
  const kept0 = mgrDb.getAt("stores/HNI23/months/2026-12/dayStaff/6/0");
  assert.ok(kept0, "Atomic CAS cleanup preserves concurrent newer Staff write on dayStaff/6/0");
  assert.equal(JSON.parse(kept0.payload).vals.dv098, 99000);
  assert.equal(mgrDb.getAt("stores/HNI23/months/2026-12/dayStaff/6/1"), null, "Stale dayStaff/6/1 deleted atomically via transaction");
  sbMgr.__clearTimers();
});

test("Iter5 P1E-c2-RevertToOldBase: explicit revert, no-arg revert, same-session online view/revert, and Permutation F", async (t) => {
  const setupOfflineResetAndReload = async () => {
    const sb1 = createSandbox();
    t.after(() => sb1.__clearTimers());
    sb1.saveCloudCfgToStorage({ apiKey: "AIzaSyTest", databaseURL: "https://test-default-rtdb.asia-southeast1.firebasedatabase.app", storeId: "HNI23" });
    sb1.$eval(`
      cloudUser = { uid: "u-reg", email: "admin@hni23.vn" };
      cloudServerRole = "region";
      cloudServerRoleChecked = true;
      cloudConnected = false;
      uiPrompt = async () => "XOA";
      downloadBlobFile = () => {};
      renderTabs = () => {}; renderApp = () => {}; updateAuthButtons = () => {}; updateCloudStatusUI = () => {};
      currentYear = 2026; currentMonth = 10;
      const m10 = ensureMonth();
      m10.staff[0].name = "TenCu10";
      currentMonth = 11;
      const m11 = ensureMonth();
      m11.days[3].vals.erp[0] = 300000;
      currentMonth = 12;
      ensureMonth();
      persistDbToLocalStorage();
    `);
    sb1.__failDb = makeMockFbDb({}, { onWrite: async () => { throw new Error("offline"); } });
    sb1.$eval(`fbDb = window.__failDb;`);
    await sb1.finishResetMonth("2026-11");
    const lsEntries = Array.from(sb1.__ls.entries());
    sb1.__clearTimers();
    return lsEntries;
  };

  const makeLiveCloud = (sb) => makeMockFbDb({
    stores: {
      HNI23: {
        roles: { "u-reg": "region" },
        months: {
          "2026-10": { meta: { payload: JSON.stringify(sb.$eval(`extractMonthMetaForCloud({ staff: [{ name: "TenCu10" }, ...DEFAULT_STAFF.slice(1)] })`)) } },
          "2026-11": { meta: { payload: "{}" }, days: { "3": { payload: "{}" } } }
        }
      }
    }
  });

  // Subtest A: Explicit saveDB("2026-11/meta") after revert to TenCu10
  {
    const lsEntries = await setupOfflineResetAndReload();
    const sb2 = createSandbox();
    t.after(() => sb2.__clearTimers());
    for (const [k, v] of lsEntries) sb2.__ls.set(k, v);
    const liveDb = makeLiveCloud(sb2);
    sb2.__liveDb = liveDb;
    sb2.$eval(`
      renderTabs = () => {}; renderApp = () => {}; updateAuthButtons = () => {}; updateCloudStatusUI = () => {};
      db = loadDB();
      currentYear = 2026; currentMonth = 10;
      const m10 = ensureMonth();
      m10.staff[0].name = "TenMoi10";
      saveDB("2026-10/meta");
      currentMonth = 11;
      const m11 = ensureMonth();
      m11.staff[0].name = "TenCu10";
      saveDB("2026-11/meta");
      if (cloudSyncTimer) { clearTimeout(cloudSyncTimer); cloudSyncTimer = null; }
      fbDb = window.__liveDb;
      cloudUser = { uid: "u-reg", email: "admin@hni23.vn" };
      fbAuth = { currentUser: cloudUser, signOut: async () => {} };
      cloudAuthAttemptSeq = 1;
      cloudConnected = true;
    `);
    await sb2.onCloudAuthenticated(false);
    await new Promise(r => setTimeout(r, 380));
    assert.equal(JSON.parse(liveDb.getAt("stores/HNI23/months/2026-10/meta").payload).staff[0].name, "TenMoi10");
    assert.equal(liveDb.getAt("stores/HNI23/months/2026-11/days/3"), null);
    assert.equal(JSON.parse(liveDb.getAt("stores/HNI23/months/2026-11/meta").payload).staff[0].name, "TenCu10");
    assert.equal(JSON.parse(liveDb.getAt("stores/HNI23/months/2026-11/metaStaff").payload).staff[0].name, "TenCu10");
    sb2.__clearTimers();
  }

  // Subtest B: No-arg saveDB() after revert to TenCu10
  {
    const lsEntries = await setupOfflineResetAndReload();
    const sb2 = createSandbox();
    t.after(() => sb2.__clearTimers());
    for (const [k, v] of lsEntries) sb2.__ls.set(k, v);
    const liveDb = makeLiveCloud(sb2);
    sb2.__liveDb = liveDb;
    sb2.$eval(`
      renderTabs = () => {}; renderApp = () => {}; updateAuthButtons = () => {}; updateCloudStatusUI = () => {};
      db = loadDB();
      currentYear = 2026; currentMonth = 10;
      ensureMonth().staff[0].name = "TenMoi10";
      saveDB();
      currentMonth = 11;
      ensureMonth().staff[0].name = "TenCu10";
      saveDB();
      if (cloudSyncTimer) { clearTimeout(cloudSyncTimer); cloudSyncTimer = null; }
      fbDb = window.__liveDb;
      cloudUser = { uid: "u-reg", email: "admin@hni23.vn" };
      fbAuth = { currentUser: cloudUser, signOut: async () => {} };
      cloudAuthAttemptSeq = 1;
      cloudConnected = true;
    `);
    await sb2.onCloudAuthenticated(false);
    await new Promise(r => setTimeout(r, 380));
    assert.equal(liveDb.getAt("stores/HNI23/months/2026-11/days/3"), null);
    assert.equal(JSON.parse(liveDb.getAt("stores/HNI23/months/2026-11/meta").payload).staff[0].name, "TenCu10");
    assert.equal(JSON.parse(liveDb.getAt("stores/HNI23/months/2026-11/metaStaff").payload).staff[0].name, "TenCu10");
    sb2.__clearTimers();
  }

  // Subtest C: Unedited ensureMonth() view + incidental saveDB() stays null (offline reload + same-session online + Permutation F)
  {
    // C1: Offline reload -> edit 2026-10 -> view 2026-11 + incidental saveDB()
    const lsEntries = await setupOfflineResetAndReload();
    const sb2 = createSandbox();
    t.after(() => sb2.__clearTimers());
    for (const [k, v] of lsEntries) sb2.__ls.set(k, v);
    const liveDb = makeLiveCloud(sb2);
    sb2.__liveDb = liveDb;
    sb2.$eval(`
      renderTabs = () => {}; renderApp = () => {}; updateAuthButtons = () => {}; updateCloudStatusUI = () => {};
      db = loadDB();
      currentYear = 2026; currentMonth = 10;
      ensureMonth().staff[0].name = "TenMoi10";
      saveDB();
      currentMonth = 11;
      ensureMonth();
      saveDB();
      if (cloudSyncTimer) { clearTimeout(cloudSyncTimer); cloudSyncTimer = null; }
      fbDb = window.__liveDb;
      cloudUser = { uid: "u-reg", email: "admin@hni23.vn" };
      fbAuth = { currentUser: cloudUser, signOut: async () => {} };
      cloudAuthAttemptSeq = 1;
      cloudConnected = true;
    `);
    await sb2.onCloudAuthenticated(false);
    await new Promise(r => setTimeout(r, 380));
    assert.equal(liveDb.getAt("stores/HNI23/months/2026-11"), null, "Unedited view + incidental saveDB() stays null");
    sb2.__clearTimers();

    // C2: Same-session online reset -> edit 2026-10 -> view 2026-11 + incidental saveDB() stays null -> explicit revert pushes TenCu10
    const sbOnl = createSandbox();
    t.after(() => sbOnl.__clearTimers());
    sbOnl.saveCloudCfgToStorage({ apiKey: "AIzaSyTest", databaseURL: "https://test-default-rtdb.asia-southeast1.firebasedatabase.app", storeId: "HNI23" });
    const onlDb = makeLiveCloud(sbOnl);
    sbOnl.__onlDb = onlDb;
    sbOnl.$eval(`
      fbDb = window.__onlDb;
      cloudUser = { uid: "u-reg", email: "admin@hni23.vn" };
      cloudServerRole = "region";
      cloudServerRoleChecked = true;
      cloudConnected = true;
      uiPrompt = async () => "XOA";
      downloadBlobFile = () => {};
      renderTabs = () => {}; renderApp = () => {}; updateAuthButtons = () => {}; updateCloudStatusUI = () => {};
      currentYear = 2026; currentMonth = 10;
      ensureMonth().staff[0].name = "TenCu10";
      currentMonth = 11;
      ensureMonth().days[3].vals.erp[0] = 300000;
      currentMonth = 12;
      ensureMonth();
      persistDbToLocalStorage();
    `);
    await sbOnl.finishResetMonth("2026-11");
    assert.equal(onlDb.getAt("stores/HNI23/months/2026-11"), null);
    sbOnl.$eval(`
      currentMonth = 10;
      ensureMonth().staff[0].name = "TenMoi10";
      saveDB("2026-10/meta");
      currentMonth = 11;
      ensureMonth();
      saveDB();
      if (cloudSyncTimer) { clearTimeout(cloudSyncTimer); cloudSyncTimer = null; }
    `);
    await sbOnl.pushDirtyChangesToCloud(true);
    assert.equal(onlDb.getAt("stores/HNI23/months/2026-11"), null, "Same-session online view-only 2026-11 stays null");
    sbOnl.$eval(`
      db["2026-11"].staff[0].name = "TenCu10";
      saveDB("2026-11/meta");
      if (cloudSyncTimer) { clearTimeout(cloudSyncTimer); cloudSyncTimer = null; }
    `);
    await sbOnl.pushDirtyChangesToCloud(true);
    assert.equal(JSON.parse(onlDb.getAt("stores/HNI23/months/2026-11/meta").payload).staff[0].name, "TenCu10");
    sbOnl.__clearTimers();

    // C3: Permutation F (view 2026-11 BEFORE editing 2026-10 -> edit 2026-10 + incidental saveDB())
    const lsF = await setupOfflineResetAndReload();
    const sbF = createSandbox();
    t.after(() => sbF.__clearTimers());
    for (const [k, v] of lsF) sbF.__ls.set(k, v);
    const fDb = makeLiveCloud(sbF);
    sbF.__fDb = fDb;
    sbF.$eval(`
      renderTabs = () => {}; renderApp = () => {}; updateAuthButtons = () => {}; updateCloudStatusUI = () => {};
      db = loadDB();
      currentYear = 2026; currentMonth = 11;
      ensureMonth();
      currentMonth = 10;
      ensureMonth().staff[0].name = "TenMoi10";
      saveDB();
      if (cloudSyncTimer) { clearTimeout(cloudSyncTimer); cloudSyncTimer = null; }
      fbDb = window.__fDb;
      cloudUser = { uid: "u-reg", email: "admin@hni23.vn" };
      fbAuth = { currentUser: cloudUser, signOut: async () => {} };
      cloudAuthAttemptSeq = 1;
      cloudConnected = true;
    `);
    await sbF.onCloudAuthenticated(false);
    await new Promise(r => setTimeout(r, 380));
    assert.equal(fDb.getAt("stores/HNI23/months/2026-11"), null, "Permutation F: view-before-edit stays null");
    sbF.__clearTimers();
  }
});

test("Iter5 extraTimedOut persist & .info/connected cloudNextRetryAt=0 reset", async (t) => {
  // Part A: extraTimedOut persists slotMap changes to localStorage & cloudBaseMap before returning false
  const sb = createSandbox();
  t.after(() => sb.__clearTimers());
  sb.saveCloudCfgToStorage({ apiKey: "AIzaSyTest", databaseURL: "https://test-default-rtdb.asia-southeast1.firebasedatabase.app", storeId: "HNI23" });
  const _nowT6 = new Date();
  const _todayD6 = _nowT6.getDate();
  const _yestD6 = new Date(_nowT6.getTime() - 86400000).getDate();
  const _curDk6 = (_todayD6 === 6 || _yestD6 === 6) ? 10 : 6;
  const _extraDk6 = [15, 20, 25, 28].find(d => d !== _todayD6 && d !== _yestD6 && d !== _curDk6);
  const extraDay = sb.createEmptyDay();
  extraDay.vals.bank[0] = 440000;
  const hangExtraDb = makeMockFbDb({
    stores: {
      HNI23: {
        months: {
          "2026-12": {
            daySlots: { "0": { [String(_extraDk6)]: { payload: JSON.stringify(sb.extractStaffSlotSlice(extraDay, 0)), updatedAt: 200, clientId: "MGR" } } }
          }
        }
      }
    }
  }, {
    onOnce: async (p) => {
      if (p.includes(`/dayStaff/${_extraDk6}/`)) await new Promise(() => {});
    }
  });
  sb.__hangExtraDb = hangExtraDb;
  sb.$eval(`
    fbDb = window.__hangExtraDb;
    cloudUser = { uid: "u-st", email: "counter@hni23.vn" };
    cloudServerRole = "staff";
    cloudServerRoleChecked = true;
    cloudStaffPinnedSlot = 0;
    cloudConnected = false;
    currentYear = 2026; currentMonth = 12; currentTab = "day-${_curDk6}";
    renderTabs = () => {}; renderApp = () => {}; updateAuthButtons = () => {}; updateCloudStatusUI = () => {};
    const m = ensureMonth();
    m.staff[0] = { name: "An", fullName: "An", erpCode: "", erpHashes: [computeErpTokenHash("111111")], bccs: "" };
    staffSelfEditCtx.erpCode = "111111";
  `);
  const ok = await sb.syncActiveStaffSlotFromCloud("2026-12", 0, { force: true });
  assert.equal(ok, false);
  assert.equal(sb.$eval(`cloudStaffSlotNeedsHydration`), true);
  assert.equal(sb.$eval(`db["2026-12"].days[${_extraDk6}].vals.bank[0]`), 440000);
  assert.equal(sb.$eval(`loadDB()["2026-12"].days[${_extraDk6}].vals.bank[0]`), 440000, "extraTimedOut persists slotMap changes to localStorage");
  const baseMapPersisted = JSON.parse(sb.__ls.get(sb.getCloudBaseStorageKey()) || "{}");
  assert.ok(baseMapPersisted[`2026-12/day/${_extraDk6}`], "extraTimedOut persists cloudLastSyncedMap entry");
  sb.__clearTimers();

  // Part B: .info/connected true resets cloudNextRetryAt = 0 so post-hydration flush runs immediately (<350ms << 60000ms)
  const sbConn = createSandbox();
  t.after(() => sbConn.__clearTimers());
  sbConn.saveCloudCfgToStorage({ apiKey: "AIzaSyTest", databaseURL: "https://test-default-rtdb.asia-southeast1.firebasedatabase.app", storeId: "HNI23" });
  const connDb = makeMockFbDb({}, {
    onOnce: async (p) => {
      if (p.includes("/daySlots/") || p.includes("/dayStaff/")) await new Promise(r => setTimeout(r, 30));
    }
  });
  sbConn.__connDb = connDb;
  sbConn.$eval(`
    fbDb = window.__connDb;
    cloudUser = { uid: "u-st", email: "counter@hni23.vn" };
    cloudServerRole = "staff";
    cloudServerRoleChecked = true;
    cloudStaffPinnedSlot = 0;
    cloudConnected = false;
    cloudActiveSlotHydratedOk = false;
    currentYear = 2026; currentMonth = 12; currentTab = "day-6";
    renderTabs = () => {}; renderApp = () => {}; updateAuthButtons = () => {}; updateCloudStatusUI = () => {};
    const m = ensureMonth();
    m.staff[0] = { name: "An", fullName: "An", erpCode: "", erpHashes: [computeErpTokenHash("111111")], bccs: "" };
    staffSelfEditCtx.erpCode = "111111";
    m.days[6].vals.dv098[0] = 33000;
    addStaffPendingSlot("2026-12", 6, 0);
    cloudPendingDirtyKeys.add("2026-12/day/6");
    cloudPushNeedsRetry = true;
    cloudNextRetryAt = Date.now() + 60000;
    attachCloudRealtimeListeners();
  `);
  connDb.emit(".info/connected", "value", true);
  assert.equal(sbConn.$eval(`cloudNextRetryAt`), 0, ".info/connected resets cloudNextRetryAt=0");
  const tConnStart = Date.now();
  while (Date.now() - tConnStart < 1500) {
    if (connDb.getAt("stores/HNI23/months/2026-12/dayStaff/6/0") && !sbConn.$eval(`cloudPushInFlight`)) break;
    await new Promise(r => setTimeout(r, 25));
  }
  const pushedConn = connDb.getAt("stores/HNI23/months/2026-12/dayStaff/6/0");
  assert.ok(pushedConn, "Post-hydration flush executes promptly without waiting 60s backoff");
  assert.equal(JSON.parse(pushedConn.payload).vals.dv098, 33000);
  sbConn.__clearTimers();
});

test("Iter6 P5C-CCQ-Reassign-When-Staff-Added-Manual-Dv098: Staff/Manager mergeDayThreeWay and E2E dayPublic->daySlots->dayShared prevent 55,000 double-count", async (t) => {
  const sbU = createSandbox();
  t.after(() => sbU.__clearTimers());

  const mkCcq = (status, slot) => ([{ id: "ccq_1", label: "CCQ A", amount: 55000, status, assignedStaffIdx: slot, applied: status === "applied" }]);
  const baseDay = sbU.createEmptyDay();
  baseDay.bccsCcqItems = mkCcq("applied", 1);
  baseDay.vals.dv098[1] = 55000;

  const localManualDay = sbU.createEmptyDay();
  localManualDay.bccsCcqItems = mkCcq("applied", 1);
  localManualDay.vals.dv098[1] = 75000; // +20,000 manual on top of 55,000 CCQ without touching bccsCcqItems

  // 1. Staff mode unit: remote reassigned to slot 0, skipped, or removed -> 75,000 - 55,000 = 20,000
  const remoteReassign = sbU.createEmptyDay();
  remoteReassign.bccsCcqItems = mkCcq("applied", 0);
  remoteReassign.vals.dv098[0] = 55000;
  const resStaffReassign = sbU.mergeDayThreeWay(baseDay, localManualDay, remoteReassign, true, [1]);
  assert.equal(resStaffReassign.merged.bccsCcqItems[0].assignedStaffIdx, 0);
  assert.equal(resStaffReassign.merged.vals.dv098[1], 20000, "Staff reassign: 75000 -> 20000");

  const remoteSkipped = sbU.createEmptyDay();
  remoteSkipped.bccsCcqItems = mkCcq("skipped", -1);
  const resStaffSkip = sbU.mergeDayThreeWay(baseDay, localManualDay, remoteSkipped, true, [1]);
  assert.equal(resStaffSkip.merged.bccsCcqItems[0].status, "skipped");
  assert.equal(resStaffSkip.merged.vals.dv098[1], 20000, "Staff skipped: 75000 -> 20000");

  const remoteRemoved = sbU.createEmptyDay();
  remoteRemoved.bccsCcqItems = [];
  const resStaffRemove = sbU.mergeDayThreeWay(baseDay, localManualDay, remoteRemoved, true, [1]);
  assert.equal(resStaffRemove.merged.bccsCcqItems.length, 0);
  assert.equal(resStaffRemove.merged.vals.dv098[1], 20000, "Staff removed: 75000 -> 20000");

  // 1b. Staff mode: local ALREADY unapplied ccq_1 and added +20000 (dv098[1] = 20000) -> must NOT double-subtract
  const localUnappliedWithManual = sbU.createEmptyDay();
  localUnappliedWithManual.bccsCcqItems = mkCcq("pending", -1);
  localUnappliedWithManual.vals.dv098[1] = 20000;
  const resStaffNoDouble = sbU.mergeDayThreeWay(baseDay, localUnappliedWithManual, remoteReassign, true, [1]);
  assert.equal(resStaffNoDouble.merged.vals.dv098[1], 20000, "Staff self-unapply + remote reassign must NOT double-subtract");

  // 1c. Staff mode: unchanged dv098[1]=55000 cleanly yields 0
  const resStaffUnchanged = sbU.mergeDayThreeWay(baseDay, baseDay, remoteReassign, true, [1]);
  assert.equal(resStaffUnchanged.merged.vals.dv098[1], 0, "Staff unchanged dv098 yields 0");

  // 2. Manager mode unit:
  // 2a. local.bccsCcqItems === base.bccsCcqItems ([]) while remote adds ccq_1 -> must preserve remote.bccsCcqItems & anyLocalDiffApplied=false
  const mgrEmpty = sbU.createEmptyDay();
  const resMgrPreserveRemote = sbU.mergeDayThreeWay(mgrEmpty, mgrEmpty, remoteReassign, false, -1);
  assert.equal(resMgrPreserveRemote.merged.bccsCcqItems.length, 1, "Manager preserves remote newly-added CCQ item");
  assert.equal(resMgrPreserveRemote.merged.bccsCcqItems[0].assignedStaffIdx, 0);
  assert.equal(resMgrPreserveRemote.anyLocalDiffApplied, false, "Manager no-op local does not set anyLocalDiffApplied");

  // 2b. Manager mode: base had ccq_1->slot 1, local added +20000 manual (75000) without touching bccsCcqItems, remote reassigned/skipped/removed
  const resMgrReassign = sbU.mergeDayThreeWay(baseDay, localManualDay, remoteReassign, false, -1);
  assert.equal(resMgrReassign.merged.bccsCcqItems[0].assignedStaffIdx, 0);
  assert.equal(resMgrReassign.merged.vals.dv098[1], 20000, "Manager reassign: 75000 -> 20000");
  assert.equal(resMgrReassign.merged.vals.dv098[0], 55000);
  const resMgrSkip = sbU.mergeDayThreeWay(baseDay, localManualDay, remoteSkipped, false, -1);
  assert.equal(resMgrSkip.merged.vals.dv098[1], 20000, "Manager skipped: 75000 -> 20000");
  const resMgrRemove = sbU.mergeDayThreeWay(baseDay, localManualDay, remoteRemoved, false, -1);
  assert.equal(resMgrRemove.merged.vals.dv098[1], 20000, "Manager removed: 75000 -> 20000");
  sbU.__clearTimers();

  // 3. End-to-end: dayPublic -> daySlots/1 -> dayShared -> pushDirtyChangesToCloud across reassign, skipped, removed, and unchanged
  const runE2eScenario = async (remoteDayObj, localDvBefore, expectedDvAfter) => {
    const sb = createSandbox();
    t.after(() => sb.__clearTimers());
    sb.saveCloudCfgToStorage({ apiKey: "AIzaSyTest", databaseURL: "https://test-default-rtdb.asia-southeast1.firebasedatabase.app", storeId: "HNI23" });
    const pubPayload = JSON.stringify(sb.extractDayPublicForCloud(remoteDayObj));
    const slot1Payload = JSON.stringify(sb.extractStaffSlotSlice(remoteDayObj, 1));
    const shPayload = JSON.stringify(sb.extractSharedDaySlice(remoteDayObj));

    const cloudDb = makeMockFbDb({
      stores: {
        HNI23: {
          months: {
            "2026-12": {
              days: { "6": { payload: JSON.stringify(sb.extractDayForCloud(remoteDayObj)), updatedAt: 300, clientId: "MGR" } },
              dayPublic: { "6": { payload: pubPayload, updatedAt: 300, clientId: "MGR" } },
              daySlots: { "1": { "6": { payload: slot1Payload, updatedAt: 300, clientId: "MGR" } } },
              dayShared: { "6": { payload: shPayload, updatedAt: 300, clientId: "MGR", byManager: true } }
            }
          }
        }
      }
    });
    sb.__cloudDb = cloudDb;
    sb.$eval(`
      fbDb = window.__cloudDb;
      cloudUser = { uid: "u-st1", email: "s1@hni23.vn" };
      cloudServerRole = "staff";
      cloudServerRoleChecked = true;
      cloudStaffPinnedSlot = 1;
      cloudConnected = true;
      currentYear = 2026; currentMonth = 12; currentTab = "day-6";
      renderTabs = () => {}; renderApp = () => {}; updateAuthButtons = () => {}; updateCloudStatusUI = () => {};
      const m = ensureMonth();
      m.staff[0] = { name: "An", fullName: "An", erpCode: "", erpHashes: [computeErpTokenHash("111111")], bccs: "" };
      m.staff[1] = { name: "Binh", fullName: "Binh", erpCode: "", erpHashes: [computeErpTokenHash("222222")], bccs: "" };
      staffSelfEditCtx.erpCode = "222222";
      m.days[6].bccsCcqItems = [{ id: "ccq_1", label: "CCQ A", amount: 55000, status: "applied", assignedStaffIdx: 1, applied: true }];
      m.days[6].vals.dv098[1] = 55000;
      cloudLastSyncedMap["2026-12/day/6"] = JSON.stringify(extractDayForCloud(m.days[6]));
      if (${localDvBefore} !== 55000) {
        m.days[6].vals.dv098[1] = ${localDvBefore};
        addStaffPendingSlot("2026-12", 6, 1);
      }
      attachCloudRealtimeListeners();
    `);
    await sb.syncActiveStaffSlotFromCloud("2026-12", 1, { attachOnly: true, force: true });
    cloudDb.emit("stores/HNI23/months/2026-12/dayPublic", "child_added", cloudDb.getAt("stores/HNI23/months/2026-12/dayPublic/6"), "6");
    cloudDb.emit("stores/HNI23/months/2026-12/daySlots/1", "child_added", cloudDb.getAt("stores/HNI23/months/2026-12/daySlots/1/6"), "6");
    cloudDb.emit("stores/HNI23/months/2026-12/dayShared", "child_added", cloudDb.getAt("stores/HNI23/months/2026-12/dayShared/6"), "6");
    if (localDvBefore !== 55000) {
      sb.$eval(`cloudPendingDirtyKeys.add("2026-12/day/6"); if (cloudSyncTimer) { clearTimeout(cloudSyncTimer); cloudSyncTimer = null; }`);
      await sb.pushDirtyChangesToCloud(true);
    }
    assert.equal(sb.$eval(`db["2026-12"].days[6].vals.dv098[1]`), expectedDvAfter);
    if (expectedDvAfter > 0) {
      const pushedNode = cloudDb.getAt("stores/HNI23/months/2026-12/dayStaff/6/1");
      assert.ok(pushedNode, "dayStaff/6/1 pushed with net manual dv098");
      assert.equal(JSON.parse(pushedNode.payload).vals.dv098, expectedDvAfter);
    }
    sb.__clearTimers();
  };

  await runE2eScenario(remoteReassign, 75000, 20000);
  await runE2eScenario(remoteSkipped, 75000, 20000);
  await runE2eScenario(remoteRemoved, 75000, 20000);
  await runE2eScenario(remoteReassign, 55000, 0);
});

test("Iter6 P5C-EmptyDayStaff-With-EmptyDaySlotsProjection: skips redundant dayStaff/6/1 when daySlots/1/6 matches, absorbs bank=500000, and still writes when local cuoc=10000", async (t) => {
  // Case 1: Empty daySlots/1/6 projection + dayStaff/6/1 === null + rejected CCQ -> dayStaff/6/1 stays null & cache not fabricated
  {
    const sb = createSandbox();
    t.after(() => sb.__clearTimers());
    sb.saveCloudCfgToStorage({ apiKey: "AIzaSyTest", databaseURL: "https://test-default-rtdb.asia-southeast1.firebasedatabase.app", storeId: "HNI23" });
    const winDay = sb.createEmptyDay();
    winDay.bccsCcqItems = [{ id: "ccq_1", label: "CCQ A", amount: 55000, status: "applied", assignedStaffIdx: 0, applied: true }];
    winDay.vals.dv098[0] = 55000;
    const cloudDb = makeMockFbDb({
      stores: {
        HNI23: {
          months: {
            "2026-12": {
              days: { "6": { payload: JSON.stringify(sb.extractDayForCloud(winDay)), updatedAt: 200, clientId: "MGR" } },
              dayPublic: { "6": { payload: JSON.stringify(sb.extractDayPublicForCloud(winDay)), updatedAt: 200, clientId: "MGR" } },
              daySlots: { "1": { "6": { payload: JSON.stringify(sb.extractStaffSlotSlice(winDay, 1)), updatedAt: 200, clientId: "MGR" } } },
              dayShared: { "6": { payload: JSON.stringify(sb.extractSharedDaySlice(winDay)), updatedAt: 200, clientId: "MGR", byManager: true } }
            }
          }
        }
      }
    });
    sb.__cloudDb = cloudDb;
    sb.$eval(`
      fbDb = window.__cloudDb;
      cloudUser = { uid: "u-st2", email: "shared@hni23.vn" };
      cloudServerRole = "staff";
      cloudServerRoleChecked = true;
      cloudStaffPinnedSlot = "*";
      currentYear = 2026; currentMonth = 12; currentTab = "day-6";
      renderTabs = () => {}; renderApp = () => {}; updateAuthButtons = () => {}; updateCloudStatusUI = () => {};
      const m = ensureMonth();
      m.staff[0] = { name: "An", fullName: "An", erpCode: "", erpHashes: [computeErpTokenHash("111111")], bccs: "" };
      m.staff[1] = { name: "Binh", fullName: "Binh", erpCode: "", erpHashes: [computeErpTokenHash("222222")], bccs: "" };
      m.days[6].bccsCcqItems = [{ id: "ccq_1", label: "CCQ A", amount: 55000, status: "pending", assignedStaffIdx: -1, applied: false }];
      cloudLastSyncedMap["2026-12/day/6"] = JSON.stringify(extractDayForCloud(m.days[6]));
      m.days[6].vals.bank[0] = 10000;
      addStaffPendingSlot("2026-12", 6, 0);
      staffSelfEditCtx.erpCode = "222222";
      m.days[6].bccsCcqItems = [{ id: "ccq_1", label: "CCQ A", amount: 55000, status: "applied", assignedStaffIdx: 1, applied: true }];
      m.days[6].vals.dv098[1] = 55000;
      addStaffPendingSlot("2026-12", 6, 1);
      cloudPendingDirtyKeys.add("2026-12/day/6");
    `);
    await sb.pushDirtyChangesToCloud(true);
    assert.equal(cloudDb.getAt("stores/HNI23/months/2026-12/dayStaff/6/1"), null, "Empty daySlots/1/6 must NOT cause creation of empty dayStaff/6/1");
    assert.equal(sb.$eval(`cloudRemoteDayStaffCache?.["2026-12"]?.["6"]?.["1"]`), undefined, "Must NOT fabricate cloudRemoteDayStaffCache entry when dayStaff/6/1 is null");
    assert.equal(sb.$eval(`db["2026-12"].days[6].vals.dv098[1]`), 0);
    assert.equal(JSON.parse(cloudDb.getAt("stores/HNI23/months/2026-12/dayStaff/6/0").payload).vals.bank, 10000);
    sb.__clearTimers();
  }

  // Case 2: daySlots/1/6 has bank=500000 (Manager pushed) + dayStaff/6/1 === null + Staff 1 had ONLY rejected CCQ -> dayStaff/6/1 stays null AND local db absorbs bank=500000
  {
    const sb = createSandbox();
    t.after(() => sb.__clearTimers());
    sb.saveCloudCfgToStorage({ apiKey: "AIzaSyTest", databaseURL: "https://test-default-rtdb.asia-southeast1.firebasedatabase.app", storeId: "HNI23" });
    const mgrDay = sb.createEmptyDay();
    mgrDay.bccsCcqItems = [{ id: "ccq_1", label: "CCQ A", amount: 55000, status: "applied", assignedStaffIdx: 0, applied: true }];
    mgrDay.vals.dv098[0] = 55000;
    mgrDay.vals.bank[1] = 500000;
    const cloudDb = makeMockFbDb({
      stores: {
        HNI23: {
          months: {
            "2026-12": {
              days: { "6": { payload: JSON.stringify(sb.extractDayForCloud(mgrDay)), updatedAt: 300, clientId: "MGR" } },
              dayPublic: { "6": { payload: JSON.stringify(sb.extractDayPublicForCloud(mgrDay)), updatedAt: 300, clientId: "MGR" } },
              daySlots: { "1": { "6": { payload: JSON.stringify(sb.extractStaffSlotSlice(mgrDay, 1)), updatedAt: 300, clientId: "MGR" } } },
              dayShared: { "6": { payload: JSON.stringify(sb.extractSharedDaySlice(mgrDay)), updatedAt: 300, clientId: "MGR", byManager: true } }
            }
          }
        }
      }
    });
    sb.__cloudDb = cloudDb;
    sb.$eval(`
      fbDb = window.__cloudDb;
      cloudUser = { uid: "u-st2", email: "shared@hni23.vn" };
      cloudServerRole = "staff";
      cloudServerRoleChecked = true;
      cloudStaffPinnedSlot = "*";
      currentYear = 2026; currentMonth = 12; currentTab = "day-6";
      renderTabs = () => {}; renderApp = () => {}; updateAuthButtons = () => {}; updateCloudStatusUI = () => {};
      const m = ensureMonth();
      m.staff[0] = { name: "An", fullName: "An", erpCode: "", erpHashes: [computeErpTokenHash("111111")], bccs: "" };
      m.staff[1] = { name: "Binh", fullName: "Binh", erpCode: "", erpHashes: [computeErpTokenHash("222222")], bccs: "" };
      m.days[6].bccsCcqItems = [{ id: "ccq_1", label: "CCQ A", amount: 55000, status: "pending", assignedStaffIdx: -1, applied: false }];
      cloudLastSyncedMap["2026-12/day/6"] = JSON.stringify(extractDayForCloud(m.days[6]));
      staffSelfEditCtx.erpCode = "222222";
      m.days[6].bccsCcqItems = [{ id: "ccq_1", label: "CCQ A", amount: 55000, status: "applied", assignedStaffIdx: 1, applied: true }];
      m.days[6].vals.dv098[1] = 55000;
      addStaffPendingSlot("2026-12", 6, 1);
      cloudPendingDirtyKeys.add("2026-12/day/6");
    `);
    await sb.pushDirtyChangesToCloud(true);
    assert.equal(cloudDb.getAt("stores/HNI23/months/2026-12/dayStaff/6/1"), null, "dayStaff/6/1 stays null when matching Manager daySlots/1/6 bank=500000");
    assert.equal(sb.$eval(`cloudRemoteDayStaffCache?.["2026-12"]?.["6"]?.["1"]`), undefined);
    assert.equal(sb.$eval(`db["2026-12"].days[6].vals.bank[1]`), 500000, "Local db absorbs Manager bank=500000 from daySlots/1/6");
    assert.equal(sb.$eval(`db["2026-12"].days[6].vals.dv098[1]`), 0);
    sb.__clearTimers();
  }

  // Case 3: daySlots/1/6 has bank=500000 + Staff 1 has local cuoc=10000 + rejected CCQ -> dayStaff/6/1 IS created with bank=500000, cuoc=10000, dv098=0
  {
    const sb = createSandbox();
    t.after(() => sb.__clearTimers());
    sb.saveCloudCfgToStorage({ apiKey: "AIzaSyTest", databaseURL: "https://test-default-rtdb.asia-southeast1.firebasedatabase.app", storeId: "HNI23" });
    const mgrDay = sb.createEmptyDay();
    mgrDay.bccsCcqItems = [{ id: "ccq_1", label: "CCQ A", amount: 55000, status: "applied", assignedStaffIdx: 0, applied: true }];
    mgrDay.vals.dv098[0] = 55000;
    mgrDay.vals.bank[1] = 500000;
    const cloudDb = makeMockFbDb({
      stores: {
        HNI23: {
          months: {
            "2026-12": {
              days: { "6": { payload: JSON.stringify(sb.extractDayForCloud(mgrDay)), updatedAt: 300, clientId: "MGR" } },
              dayPublic: { "6": { payload: JSON.stringify(sb.extractDayPublicForCloud(mgrDay)), updatedAt: 300, clientId: "MGR" } },
              daySlots: { "1": { "6": { payload: JSON.stringify(sb.extractStaffSlotSlice(mgrDay, 1)), updatedAt: 300, clientId: "MGR" } } },
              dayShared: { "6": { payload: JSON.stringify(sb.extractSharedDaySlice(mgrDay)), updatedAt: 300, clientId: "MGR", byManager: true } }
            }
          }
        }
      }
    });
    sb.__cloudDb = cloudDb;
    sb.$eval(`
      fbDb = window.__cloudDb;
      cloudUser = { uid: "u-st2", email: "shared@hni23.vn" };
      cloudServerRole = "staff";
      cloudServerRoleChecked = true;
      cloudStaffPinnedSlot = "*";
      currentYear = 2026; currentMonth = 12; currentTab = "day-6";
      renderTabs = () => {}; renderApp = () => {}; updateAuthButtons = () => {}; updateCloudStatusUI = () => {};
      const m = ensureMonth();
      m.staff[0] = { name: "An", fullName: "An", erpCode: "", erpHashes: [computeErpTokenHash("111111")], bccs: "" };
      m.staff[1] = { name: "Binh", fullName: "Binh", erpCode: "", erpHashes: [computeErpTokenHash("222222")], bccs: "" };
      m.days[6].bccsCcqItems = [{ id: "ccq_1", label: "CCQ A", amount: 55000, status: "pending", assignedStaffIdx: -1, applied: false }];
      cloudLastSyncedMap["2026-12/day/6"] = JSON.stringify(extractDayForCloud(m.days[6]));
      staffSelfEditCtx.erpCode = "222222";
      m.days[6].bccsCcqItems = [{ id: "ccq_1", label: "CCQ A", amount: 55000, status: "applied", assignedStaffIdx: 1, applied: true }];
      m.days[6].vals.dv098[1] = 55000;
      m.days[6].vals.cuoc[1] = 10000;
      addStaffPendingSlot("2026-12", 6, 1);
      cloudPendingDirtyKeys.add("2026-12/day/6");
    `);
    await sb.pushDirtyChangesToCloud(true);
    const createdNode = cloudDb.getAt("stores/HNI23/months/2026-12/dayStaff/6/1");
    assert.ok(createdNode, "dayStaff/6/1 IS created when Staff 1 has local cuoc=10000");
    const vals = JSON.parse(createdNode.payload).vals;
    assert.equal(vals.bank, 500000);
    assert.equal(vals.cuoc, 10000);
    assert.equal(vals.dv098 || 0, 0);
    sb.__clearTimers();
  }
});

test("Iter6 P1E-c2-RevertToOldBase-ActiveMonthReset: Perm 8 (online & offline-reload), Perm F no-arg saveDB, and unedited active-month reset", async (t) => {
  const makeLiveCloud = (sb) => makeMockFbDb({
    stores: {
      HNI23: {
        roles: { "u-reg": "region" },
        months: {
          "2026-10": { meta: { payload: JSON.stringify(sb.$eval(`extractMonthMetaForCloud({ staff: [{ name: "TenCu10" }, ...DEFAULT_STAFF.slice(1)] })`)) } },
          "2026-11": { meta: { payload: "{}" }, days: { "3": { payload: "{}" } } }
        }
      }
    }
  });

  // 1. Perm 8 (Online active-month reset while currentMonth === 11) + edit 2026-10 -> edit 2026-11 -> no-arg revert -> TenCu10 preserved
  {
    const sb = createSandbox();
    t.after(() => sb.__clearTimers());
    sb.saveCloudCfgToStorage({ apiKey: "AIzaSyTest", databaseURL: "https://test-default-rtdb.asia-southeast1.firebasedatabase.app", storeId: "HNI23" });
    const liveDb = makeLiveCloud(sb);
    sb.__liveDb = liveDb;
    sb.$eval(`
      fbDb = window.__liveDb;
      cloudUser = { uid: "u-reg", email: "admin@hni23.vn" };
      cloudServerRole = "region";
      cloudServerRoleChecked = true;
      cloudConnected = true;
      uiPrompt = async () => "XOA";
      downloadBlobFile = () => {};
      renderTabs = () => {}; renderApp = () => {}; updateAuthButtons = () => {}; updateCloudStatusUI = () => {};
      currentYear = 2026; currentMonth = 10;
      ensureMonth().staff[0].name = "TenCu10";
      currentMonth = 11;
      ensureMonth().days[3].vals.erp[0] = 300000;
      persistDbToLocalStorage();
    `);
    await sb.finishResetMonth("2026-11"); // active month 11
    assert.equal(liveDb.getAt("stores/HNI23/months/2026-11"), null);

    // Edit 2026-10 -> TenMoi10 (no-arg saveDB); active 2026-11 stays unedited -> stays null
    sb.$eval(`
      currentMonth = 10;
      ensureMonth().staff[0].name = "TenMoi10";
      saveDB();
      currentMonth = 11;
      ensureMonth();
      saveDB();
      if (cloudSyncTimer) { clearTimeout(cloudSyncTimer); cloudSyncTimer = null; }
    `);
    await sb.pushDirtyChangesToCloud(true);
    assert.equal(liveDb.getAt("stores/HNI23/months/2026-11"), null, "Perm 8 unedited active-month reset + incidental saveDB() stays null");

    // Edit 2026-11 -> TenMoi10 (no-arg saveDB), then revert -> TenCu10 (no-arg saveDB) -> pushes TenCu10
    sb.$eval(`
      ensureMonth().staff[0].name = "TenMoi10";
      saveDB();
      ensureMonth().staff[0].name = "TenCu10";
      saveDB();
      if (cloudSyncTimer) { clearTimeout(cloudSyncTimer); cloudSyncTimer = null; }
    `);
    await sb.pushDirtyChangesToCloud(true);
    assert.equal(JSON.parse(liveDb.getAt("stores/HNI23/months/2026-11/meta").payload).staff[0].name, "TenCu10", "Perm 8 online: reverted TenCu10 meta preserved on Cloud");
    assert.equal(JSON.parse(liveDb.getAt("stores/HNI23/months/2026-11/metaStaff").payload).staff[0].name, "TenCu10", "Perm 8 online: reverted TenCu10 metaStaff preserved on Cloud");
    sb.__clearTimers();
  }

  // 2. Perm 8 (Offline active-month reset while currentMonth === 11 + reload) + unedited view check + edit->revert check
  {
    const sb1 = createSandbox();
    t.after(() => sb1.__clearTimers());
    sb1.saveCloudCfgToStorage({ apiKey: "AIzaSyTest", databaseURL: "https://test-default-rtdb.asia-southeast1.firebasedatabase.app", storeId: "HNI23" });
    sb1.$eval(`
      cloudUser = { uid: "u-reg", email: "admin@hni23.vn" };
      cloudServerRole = "region";
      cloudServerRoleChecked = true;
      cloudConnected = false;
      uiPrompt = async () => "XOA";
      downloadBlobFile = () => {};
      renderTabs = () => {}; renderApp = () => {}; updateAuthButtons = () => {}; updateCloudStatusUI = () => {};
      currentYear = 2026; currentMonth = 10;
      ensureMonth().staff[0].name = "TenCu10";
      currentMonth = 11;
      ensureMonth().days[3].vals.erp[0] = 300000;
      persistDbToLocalStorage();
    `);
    sb1.__failDb = makeMockFbDb({}, { onWrite: async () => { throw new Error("offline"); } });
    sb1.$eval(`fbDb = window.__failDb;`);
    await sb1.finishResetMonth("2026-11"); // active month 11 offline
    const lsEntries = Array.from(sb1.__ls.entries());
    sb1.__clearTimers();

    // 2a. Offline reload without editing 2026-11 + incidental saveDB() keeps Cloud 2026-11 null
    const sbUnedited = createSandbox();
    t.after(() => sbUnedited.__clearTimers());
    for (const [k, v] of lsEntries) sbUnedited.__ls.set(k, v);
    const liveUneditedDb = makeLiveCloud(sbUnedited);
    sbUnedited.__liveDb = liveUneditedDb;
    sbUnedited.$eval(`
      renderTabs = () => {}; renderApp = () => {}; updateAuthButtons = () => {}; updateCloudStatusUI = () => {};
      db = loadDB();
      currentYear = 2026; currentMonth = 10;
      ensureMonth().staff[0].name = "TenMoi10";
      saveDB();
      currentMonth = 11;
      ensureMonth();
      saveDB();
      if (cloudSyncTimer) { clearTimeout(cloudSyncTimer); cloudSyncTimer = null; }
      fbDb = window.__liveDb;
      cloudUser = { uid: "u-reg", email: "admin@hni23.vn" };
      fbAuth = { currentUser: cloudUser, signOut: async () => {} };
      cloudAuthAttemptSeq = 1;
      cloudConnected = true;
    `);
    await sbUnedited.onCloudAuthenticated(false);
    await new Promise(r => setTimeout(r, 380));
    assert.equal(liveUneditedDb.getAt("stores/HNI23/months/2026-11"), null, "Perm 8 offline-reload unedited active reset stays null");
    // Incidental saveDB() AFTER initial cloud reset commit must STILL stay null
    sbUnedited.$eval(`saveDB(); if (cloudSyncTimer) { clearTimeout(cloudSyncTimer); cloudSyncTimer = null; }`);
    await sbUnedited.pushDirtyChangesToCloud(true);
    assert.equal(liveUneditedDb.getAt("stores/HNI23/months/2026-11"), null, "Post-commit incidental saveDB() keeps 2026-11 null");
    sbUnedited.__clearTimers();

    // 2b. Offline reload + edit 2026-10 -> TenMoi10 + edit 2026-11 -> TenMoi10 (no-arg saveDB) + revert 2026-11 -> TenCu10 (no-arg saveDB)
    const sbReverted = createSandbox();
    t.after(() => sbReverted.__clearTimers());
    for (const [k, v] of lsEntries) sbReverted.__ls.set(k, v);
    const liveRevDb = makeLiveCloud(sbReverted);
    sbReverted.__liveDb = liveRevDb;
    sbReverted.$eval(`
      renderTabs = () => {}; renderApp = () => {}; updateAuthButtons = () => {}; updateCloudStatusUI = () => {};
      db = loadDB();
      currentYear = 2026; currentMonth = 10;
      ensureMonth().staff[0].name = "TenMoi10";
      saveDB();
      currentMonth = 11;
      ensureMonth().staff[0].name = "TenMoi10";
      saveDB();
      ensureMonth().staff[0].name = "TenCu10";
      saveDB();
      if (cloudSyncTimer) { clearTimeout(cloudSyncTimer); cloudSyncTimer = null; }
      fbDb = window.__liveDb;
      cloudUser = { uid: "u-reg", email: "admin@hni23.vn" };
      fbAuth = { currentUser: cloudUser, signOut: async () => {} };
      cloudAuthAttemptSeq = 1;
      cloudConnected = true;
    `);
    await sbReverted.onCloudAuthenticated(false);
    await new Promise(r => setTimeout(r, 380));
    assert.equal(liveRevDb.getAt("stores/HNI23/months/2026-11/days/3"), null);
    assert.equal(JSON.parse(liveRevDb.getAt("stores/HNI23/months/2026-11/meta").payload).staff[0].name, "TenCu10", "Perm 8 offline-reload: reverted TenCu10 preserved on Cloud");
    assert.equal(JSON.parse(liveRevDb.getAt("stores/HNI23/months/2026-11/metaStaff").payload).staff[0].name, "TenCu10");
    sbReverted.__clearTimers();
  }

  // 3. Perm F with no-arg saveDB(): view 2026-11 before editing 2026-10 -> edit 2026-10 -> edit 2026-11 -> TenMoi10 (no-arg) -> revert TenCu10 (no-arg)
  {
    const sb1 = createSandbox();
    t.after(() => sb1.__clearTimers());
    sb1.saveCloudCfgToStorage({ apiKey: "AIzaSyTest", databaseURL: "https://test-default-rtdb.asia-southeast1.firebasedatabase.app", storeId: "HNI23" });
    sb1.$eval(`
      cloudUser = { uid: "u-reg", email: "admin@hni23.vn" };
      cloudServerRole = "region";
      cloudServerRoleChecked = true;
      cloudConnected = false;
      uiPrompt = async () => "XOA";
      downloadBlobFile = () => {};
      renderTabs = () => {}; renderApp = () => {}; updateAuthButtons = () => {}; updateCloudStatusUI = () => {};
      currentYear = 2026; currentMonth = 10;
      ensureMonth().staff[0].name = "TenCu10";
      currentMonth = 11;
      ensureMonth().days[3].vals.erp[0] = 300000;
      currentMonth = 12;
      ensureMonth();
      persistDbToLocalStorage();
    `);
    sb1.__failDb = makeMockFbDb({}, { onWrite: async () => { throw new Error("offline"); } });
    sb1.$eval(`fbDb = window.__failDb;`);
    await sb1.finishResetMonth("2026-11"); // inactive reset while on month 12
    const lsEntries = Array.from(sb1.__ls.entries());
    sb1.__clearTimers();

    const sbF = createSandbox();
    t.after(() => sbF.__clearTimers());
    for (const [k, v] of lsEntries) sbF.__ls.set(k, v);
    const fDb = makeLiveCloud(sbF);
    sbF.__fDb = fDb;
    sbF.$eval(`
      renderTabs = () => {}; renderApp = () => {}; updateAuthButtons = () => {}; updateCloudStatusUI = () => {};
      db = loadDB();
      currentYear = 2026; currentMonth = 11;
      ensureMonth(); // view 2026-11 BEFORE editing 2026-10 (TenCu10)
      currentMonth = 10;
      ensureMonth().staff[0].name = "TenMoi10";
      saveDB(); // incidental no-arg saveDB must keep 2026-11 unedited
      if (cloudSyncTimer) { clearTimeout(cloudSyncTimer); cloudSyncTimer = null; }
      fbDb = window.__fDb;
      cloudUser = { uid: "u-reg", email: "admin@hni23.vn" };
      fbAuth = { currentUser: cloudUser, signOut: async () => {} };
      cloudAuthAttemptSeq = 1;
      cloudConnected = true;
    `);
    await sbF.onCloudAuthenticated(false);
    await new Promise(r => setTimeout(r, 380));
    assert.equal(fDb.getAt("stores/HNI23/months/2026-11"), null, "Perm F: unedited 2026-11 remains null after viewing before 2026-10 edit");

    sbF.$eval(`
      currentMonth = 11;
      ensureMonth().staff[0].name = "TenMoi10";
      saveDB();
      ensureMonth().staff[0].name = "TenCu10";
      saveDB();
      if (cloudSyncTimer) { clearTimeout(cloudSyncTimer); cloudSyncTimer = null; }
    `);
    await sbF.pushDirtyChangesToCloud(true);
    assert.equal(JSON.parse(fDb.getAt("stores/HNI23/months/2026-11/meta").payload).staff[0].name, "TenCu10", "Perm F no-arg saveDB: reverted TenCu10 preserved on Cloud");
    assert.equal(JSON.parse(fDb.getAt("stores/HNI23/months/2026-11/metaStaff").payload).staff[0].name, "TenCu10");
    sbF.__clearTimers();
  }
});

test("V12.1 M2-Open-1..3: dayLog CCQ rejection without zombie node, post-absorb base sync, and reload-safe online active reset", async (t) => {
  // 1. M2-Open-1: real UI dayLog + rejected CCQ does NOT create zombie dayStaff/6/1 (with or without daySlots/1/6)
  for (const withDaySlots of [true, false]) {
    const sb = createSandbox();
    t.after(() => sb.__clearTimers());
    sb.saveCloudCfgToStorage({ apiKey: "AIzaSyTest", databaseURL: "https://test-default-rtdb.asia-southeast1.firebasedatabase.app", storeId: "HNI23" });
    const seedMonths = {
      "2026-12": {
        metaStaff: { payload: JSON.stringify({ staff: sb.$eval(`DEFAULT_STAFF`) }), updatedAt: 100, updatedBy: "ql@hni23.vn", clientId: "mgr" },
        dayPublic: { "6": { payload: JSON.stringify({ vals: {}, locked: false }), updatedAt: 100, updatedBy: "ql@hni23.vn", clientId: "mgr", locked: false } },
        dayShared: {
          "6": {
            payload: JSON.stringify({
              ckDvReport: null, sharedReports: {}, cardPool: [],
              bccsCcqItems: [{ id: "ccq_1", name: "Binh", amount: 55000, assignedStaffIdx: 0, status: "applied", decidedBy: "ql@hni23.vn", decidedAt: 200, byManager: true }]
            }),
            updatedAt: 200, updatedBy: "ql@hni23.vn", clientId: "mgr", byManager: true
          }
        },
        ...(withDaySlots ? { daySlots: { "1": { "6": { payload: JSON.stringify(sb.$eval(`extractStaffSlotSlice(createEmptyDay(), 1)`)), updatedAt: 200, slotMergedAt: 0, updatedBy: "ql@hni23.vn", clientId: "mgr" } } } } : {})
      }
    };
    const liveDb = makeMockFbDb({
      stores: { HNI23: { roles: { "u-s1": "staff" }, staffSlots: { "u-s1": "1" }, months: seedMonths } }
    });
    sb.__liveDb = liveDb;
    sb.$eval(`
      fbDb = window.__liveDb;
      cloudUser = { uid: "u-s1", email: "s1@hni23.vn" };
      cloudServerRole = "staff"; cloudServerRoleChecked = true; cloudStaffPinnedSlot = 1; cloudConnected = true;
      renderTabs = () => {}; renderApp = () => {}; updateAuthButtons = () => {}; updateCloudStatusUI = () => {};
      showQuickToast = () => {}; alert = () => {};
      currentYear = 2026; currentMonth = 12; currentTab = "day-6";
      const d = ensureMonth().days[6];
      d.bccsCcqItems = [{ id: "ccq_1", name: "Binh", amount: 55000, assignedStaffIdx: -1, status: "pending" }];
      cloudLastSyncedMap["2026-12/day/6"] = JSON.stringify(extractDayForCloud(d));
      d.bccsCcqItems[0].assignedStaffIdx = 1;
      d.bccsCcqItems[0].status = "applied";
      d.vals.dv098[1] = 55000;
      addDayActivityLog(6, "📡 [NV chọn CCQ] +55.000đ → DV 098 (Binh)");
      addStaffPendingSlot("2026-12", 6, 1);
      saveDB("2026-12/day/6");
      if (cloudSyncTimer) { clearTimeout(cloudSyncTimer); cloudSyncTimer = null; }
    `);
    await sb.pushDirtyChangesToCloud(true);
    assert.equal(liveDb.getAt("stores/HNI23/months/2026-12/dayStaff/6/1"), null, `withDaySlots=${withDaySlots}: rejected CCQ + dayLog must NOT create zombie dayStaff/6/1`);
    assert.equal(sb.$eval(`ensureMonth().days[6].vals.dv098[1]`), 0);
    sb.__clearTimers();
  }

  // 2. M2-Open-2: absorbed daySlots (bank=500000) during rejected CCQ push updates cloudLastSyncedMap so Manager's 900000 wins cleanly
  {
    const sb = createSandbox();
    t.after(() => sb.__clearTimers());
    sb.saveCloudCfgToStorage({ apiKey: "AIzaSyTest", databaseURL: "https://test-default-rtdb.asia-southeast1.firebasedatabase.app", storeId: "HNI23" });
    const d500 = sb.$eval(`(() => { const d=createEmptyDay(); d.vals.bank[1]=500000; return extractStaffSlotSlice(d, 1); })()`);
    const liveDb = makeMockFbDb({
      stores: {
        HNI23: {
          roles: { "u-s1": "staff" },
          staffSlots: { "u-s1": "1" },
          months: {
            "2026-12": {
              metaStaff: { payload: JSON.stringify({ staff: sb.$eval(`DEFAULT_STAFF`) }), updatedAt: 100, updatedBy: "ql@hni23.vn", clientId: "mgr" },
              dayPublic: { "6": { payload: JSON.stringify({ vals: {}, locked: false }), updatedAt: 200, updatedBy: "ql@hni23.vn", clientId: "mgr", locked: false } },
              daySlots: { "1": { "6": { payload: JSON.stringify(d500), updatedAt: 200, slotMergedAt: 200, updatedBy: "ql@hni23.vn", clientId: "mgr" } } },
              dayShared: {
                "6": {
                  payload: JSON.stringify({
                    ckDvReport: null, sharedReports: {}, cardPool: [],
                    bccsCcqItems: [{ id: "ccq_1", name: "Binh", amount: 55000, assignedStaffIdx: 0, status: "applied", decidedBy: "ql@hni23.vn", decidedAt: 200, byManager: true }]
                  }),
                  updatedAt: 200, updatedBy: "ql@hni23.vn", clientId: "mgr", byManager: true
                }
              }
            }
          }
        }
      }
    });
    sb.__liveDb = liveDb;
    sb.$eval(`(() => {
      fbDb = window.__liveDb;
      cloudUser = { uid: "u-s1", email: "s1@hni23.vn" };
      cloudServerRole = "staff"; cloudServerRoleChecked = true; cloudStaffPinnedSlot = 1; cloudConnected = true;
      renderTabs = () => {}; renderApp = () => {}; updateAuthButtons = () => {}; updateCloudStatusUI = () => {};
      showQuickToast = () => {}; alert = () => {};
      currentYear = 2026; currentMonth = 12; currentTab = "day-6";
      const d = ensureMonth().days[6];
      d.bccsCcqItems = [{ id: "ccq_1", name: "Binh", amount: 55000, assignedStaffIdx: -1, status: "pending" }];
      cloudLastSyncedMap["2026-12/day/6"] = JSON.stringify(extractDayForCloud(d));
      d.bccsCcqItems[0].assignedStaffIdx = 1;
      d.bccsCcqItems[0].status = "applied";
      d.vals.dv098[1] = 55000;
      addStaffPendingSlot("2026-12", 6, 1);
      saveDB("2026-12/day/6");
      if (cloudSyncTimer) { clearTimeout(cloudSyncTimer); cloudSyncTimer = null; }
    })()`);
    await sb.pushDirtyChangesToCloud(true);
    assert.equal(sb.$eval(`ensureMonth().days[6].vals.bank[1]`), 500000);
    assert.equal(sb.$eval(`JSON.parse(cloudLastSyncedMap["2026-12/day/6"]).vals.bank[1]`), 500000);

    const d900 = sb.$eval(`(() => { const d=createEmptyDay(); d.vals.bank[1]=900000; return extractStaffSlotSlice(d, 1); })()`);
    sb.applyRemoteDaySlotProjectionNode("2026-12", "6", 1, {
      payload: JSON.stringify(d900), updatedAt: 400, slotMergedAt: 400, updatedBy: "ql@hni23.vn", clientId: "mgr"
    });
    assert.equal(sb.$eval(`ensureMonth().days[6].vals.bank[1]`), 900000, "Manager update 900000 must apply cleanly without reverting to absorbed 500000");
    sb.__clearTimers();
  }

  // 3. M2-Open-3: online active-month reset survives page reload when prior month changes (Scenarios A & B) and still pushes explicit revert
  {
    const sb1 = createSandbox();
    t.after(() => sb1.__clearTimers());
    sb1.saveCloudCfgToStorage({ apiKey: "AIzaSyTest", databaseURL: "https://test-default-rtdb.asia-southeast1.firebasedatabase.app", storeId: "HNI23" });
    const liveDb = makeMockFbDb({
      stores: {
        HNI23: {
          roles: { "u-reg": "region" },
          months: {
            "2026-10": { meta: { payload: JSON.stringify(sb1.$eval(`extractMonthMetaForCloud({ staff: [{ name: "TenCu10" }, ...DEFAULT_STAFF.slice(1)] })`)) } },
            "2026-11": { meta: { payload: "{}" }, days: { "3": { payload: "{}" } } }
          }
        }
      }
    });
    sb1.__liveDb = liveDb;
    sb1.$eval(`
      fbDb = window.__liveDb;
      cloudUser = { uid: "u-reg", email: "admin@hni23.vn" };
      cloudServerRole = "region"; cloudServerRoleChecked = true; cloudConnected = true;
      uiPrompt = async () => "XOA"; downloadBlobFile = () => {};
      renderTabs = () => {}; renderApp = () => {}; updateAuthButtons = () => {}; updateCloudStatusUI = () => {};
      currentYear = 2026; currentMonth = 10;
      ensureMonth().staff[0].name = "TenCu10";
      currentMonth = 11;
      ensureMonth().days[3].vals.erp[0] = 300000;
      persistDbToLocalStorage();
    `);
    await sb1.finishResetMonth("2026-11");
    assert.equal(liveDb.getAt("stores/HNI23/months/2026-11"), null);
    sb1.$eval(`
      currentMonth = 10;
      ensureMonth().staff[0].name = "TenMoi10";
      saveDB();
      if (cloudSyncTimer) { clearTimeout(cloudSyncTimer); cloudSyncTimer = null; }
    `);
    await sb1.pushDirtyChangesToCloud(true);
    assert.equal(liveDb.getAt("stores/HNI23/months/2026-11"), null);
    const lsSnap = Array.from(sb1.__ls.entries());
    sb1.__clearTimers();

    const sb2 = createSandbox();
    t.after(() => sb2.__clearTimers());
    for (const [k, v] of lsSnap) sb2.__ls.set(k, v);
    sb2.__liveDb = liveDb;
    sb2.$eval(`
      renderTabs = () => {}; renderApp = () => {}; updateAuthButtons = () => {}; updateCloudStatusUI = () => {};
      db = loadDB();
      fbDb = window.__liveDb;
      cloudUser = { uid: "u-reg", email: "admin@hni23.vn" };
      fbAuth = { currentUser: cloudUser, signOut: async () => {} };
      cloudAuthAttemptSeq = 1; cloudConnected = true;
    `);
    await sb2.onCloudAuthenticated(false);
    await new Promise(r => setTimeout(r, 380));
    assert.equal(liveDb.getAt("stores/HNI23/months/2026-11"), null, "Reload after online active reset + prior month edit must NOT resurrect 2026-11");

    sb2.$eval(`
      currentYear = 2026; currentMonth = 10;
      ensureMonth().staff[0].name = "TenMoi2_10";
      saveDB();
      if (cloudSyncTimer) { clearTimeout(cloudSyncTimer); cloudSyncTimer = null; }
    `);
    await sb2.pushDirtyChangesToCloud(true);
    assert.equal(liveDb.getAt("stores/HNI23/months/2026-11"), null, "Subsequent 2026-10 edit post-reload must still keep unedited 2026-11 null");

    sb2.$eval(`
      currentMonth = 11;
      ensureMonth().staff[0].name = "TenMoi11";
      saveDB();
      ensureMonth().staff[0].name = "TenCu10";
      saveDB();
      if (cloudSyncTimer) { clearTimeout(cloudSyncTimer); cloudSyncTimer = null; }
    `);
    await sb2.pushDirtyChangesToCloud(true);
    assert.equal(JSON.parse(liveDb.getAt("stores/HNI23/months/2026-11/meta").payload).staff[0].name, "TenCu10", "Explicit edit + revert on 2026-11 still pushes TenCu10");
    sb2.__clearTimers();
  }
});

test("V12.2 Active Logged-In Accounts: presence enrichment, live watcher for Manager/Admin, sign-out offline await, and offline cleanup", async (t) => {
  const bodyHtml = fs.readFileSync(path.join(ROOT, "src/html/body.html"), "utf8");
  for (const idAttr of ['id="btnOpenActiveSessions"', 'id="lblCloudBtnOnlineCnt"', 'id="lblDdOnlineCnt"', 'id="ddItemActiveSessions"', 'id="cloudLiveSessionsInline"']) {
    assert.ok(bodyHtml.includes(idAttr), `body.html must include ${idAttr}`);
  }
  const now = Date.now();
  const liveDb = makeMockFbDb({
    stores: {
      HNI23: {
        roleNames: { "u-reg": "admin — Quản trị", "u-s1": "nv.phuong — Đinh Thanh Phương" },
        devices: {
          "dev-staff-live": {
            by: "nv.phuong@hni23.vn", uid: "u-s1", role: "staff", staffSlot: 4, staffName: "Phương",
            pinnedSlot: -1, tab: "day-7", month: "2026-12", pending: 0, pendingDays: "",
            online: true, at: now - 15000, loginAt: now - 600000, label: "iPhone", app: "V12.2"
          },
          "dev-stale": {
            by: "nv.lan@hni23.vn", uid: "u-s2", role: "staff", staffSlot: 1, staffName: "Lan",
            online: true, at: now - 300000, label: "Android", app: "V12.2"
          },
          "dev-signed-out": {
            by: "nv.trang@hni23.vn", uid: "u-s3", role: "staff", staffSlot: -1, staffName: "",
            online: false, at: now - 10000, label: "Máy tính Windows", app: "V12.2"
          }
        }
      }
    }
  });

  // 1. Staff account cannot attach activeDevicesWatcher
  {
    const sbStaff = createSandbox();
    t.after(() => sbStaff.__clearTimers());
    sbStaff.saveCloudCfgToStorage({ apiKey: "AIzaSyTest", databaseURL: "https://test-default-rtdb.asia-southeast1.firebasedatabase.app", storeId: "HNI23" });
    sbStaff.__liveDb = liveDb;
    sbStaff.$eval(`(() => {
      firebase = { database: { ServerValue: { TIMESTAMP: ${now} } } };
      fbDb = window.__liveDb;
      cloudUser = { uid: "u-s1", email: "nv.phuong@hni23.vn" };
      fbAuth = { currentUser: cloudUser, signOut: async () => { cloudUser = null; fbAuth.currentUser = null; } };
      cloudServerRole = "staff"; cloudServerRoleChecked = true; cloudStaffPinnedSlot = -1; cloudConnected = true;
      currentYear = 2026; currentMonth = 12; currentTab = "day-7";
      const m = ensureMonth();
      m.staff[4] = { name: "Phương", fullName: "Đinh Thanh Phương", erpCode: "849901", bccs: "PHUONG" };
      staffSelfEditCtx.erpCode = "849901";
      startDeviceStatusReporter("HNI23");
      startActiveDevicesWatcher("HNI23");
    })()`);
    const devListeners = liveDb.listeners.filter(l => l.path === "stores/HNI23/devices");
    assert.equal(devListeners.length, 0, "Staff account must NOT watch store-wide devices");
    const myDevId = sbStaff.$eval("HNI_DEVICE_ID");
    const myRec = liveDb.getAt(`stores/HNI23/devices/${myDevId}`);
    assert.ok(myRec && myRec.online === true && myRec.uid === "u-s1" && myRec.role === "staff", "Reporter writes uid and role");
    assert.equal(myRec.staffSlot, 4, "Reporter captures unlocked staffSlot for Đinh Thanh Phương (849901)");
    assert.ok(String(myRec.staffName).includes("Phương"), "Reporter captures unlocked staffName");
    assert.equal(myRec.tab, "day-7");
    assert.equal(sbStaff.$eval(`document.getElementById("cloudLiveSessionsInline").style.display`), "none");

    await sbStaff.signOutFirebaseCloud("", { silent: true, skipFlush: true });
    const afterSignOut = liveDb.getAt(`stores/HNI23/devices/${myDevId}`);
    assert.equal(afterSignOut.online, false, "signOutFirebaseCloud must await marking device online=false before clearing auth");
    assert.equal(afterSignOut.staffSlot, -1);
    sbStaff.__clearTimers();
  }

  // 2. Admin / Manager receives live updates, sees online staff + stale offline classification, and cleans offline records
  {
    const sbAdm = createSandbox();
    t.after(() => sbAdm.__clearTimers());
    sbAdm.saveCloudCfgToStorage({ apiKey: "AIzaSyTest", databaseURL: "https://test-default-rtdb.asia-southeast1.firebasedatabase.app", storeId: "HNI23" });
    sbAdm.__liveDb = liveDb;
    sbAdm.$eval(`(() => {
      firebase = { database: { ServerValue: { TIMESTAMP: ${now} } } };
      fbDb = window.__liveDb;
      cloudUser = { uid: "u-reg", email: "admin@hni23.vn" };
      fbAuth = { currentUser: Object.assign({ getIdTokenResult: async () => ({ authTime: new Date().toUTCString() }) }, cloudUser), signOut: async () => {} };
      cloudServerRole = "region"; cloudServerRoleChecked = true; cloudConnected = true;
      currentYear = 2026; currentMonth = 12; currentTab = "day-7";
      ensureMonth();
      startDeviceStatusReporter("HNI23");
      startActiveDevicesWatcher("HNI23");
      startAccountWatchers("HNI23");
    })()`);
    assert.equal(liveDb.listeners.filter(l => l.path === "stores/HNI23/devices").length, 3, "startAccountWatchers must NOT detach activeDevicesRef");
    // Feed initial devices into child_added listener as Firebase SDK does
    const snapAll = liveDb.getAt("stores/HNI23/devices");
    Object.keys(snapAll).forEach(k => liveDb.emit("stores/HNI23/devices", "child_added", snapAll[k], k));

    const summary = sbAdm.$eval(`getActiveSessionsSummary(${now})`);
    assert.equal(summary.onlineDeviceCount, 2, "Only Admin self + fresh dev-staff-live are online (stale >120s and signed-out/kiosk off are offline)");
    assert.equal(summary.uniqueAccountCount, 2);
    assert.equal(summary.roleCounts.region, 1);
    assert.equal(summary.roleCounts.staff, 1);
    assert.equal(sbAdm.$eval(`document.getElementById("lblDdOnlineCnt").textContent`), "2");
    assert.equal(sbAdm.$eval(`document.getElementById("lblCloudBtnOnlineCnt").textContent`), "2");
    assert.ok(sbAdm.$eval(`document.getElementById("cloudLiveSessionsInline").innerHTML`).includes("nv.phuong"));

    // Simulate child_changed when another manager signs in live
    const mgrRec = {
      by: "ql.toan@hni23.vn", uid: "u-mgr", role: "manager", tab: "audit", month: "2026-12",
      pending: 0, pendingDays: "", online: true, at: now - 5000, label: "Máy Mac", app: "V12.2"
    };
    liveDb.setAt("stores/HNI23/devices/dev-mgr-live", mgrRec);
    liveDb.emit("stores/HNI23/devices", "child_added", mgrRec, "dev-mgr-live");
    assert.equal(sbAdm.$eval(`document.getElementById("lblCloudBtnOnlineCnt").textContent`), "3");

    await sbAdm.openActiveSessionsModal();
    const modalHtml = sbAdm.$eval(`document.getElementById("activeSessionsModalBody").innerHTML`);
    assert.ok(modalHtml.includes("nv.phuong") && modalHtml.includes("ql.toan") && modalHtml.includes("admin"), "Modal shows all 3 online accounts");
    assert.ok(modalHtml.includes("Phương") && modalHtml.includes("Kiểm tra 31 ngày"), "Modal renders active counter staff and tab label");
    assert.ok(modalHtml.includes("regionKickFromSessionsModal"), "Admin sees remote logout button for other online accounts");

    await sbAdm.cleanupOfflineDeviceRecords();
    assert.equal(liveDb.getAt("stores/HNI23/devices/dev-stale"), null, "cleanupOfflineDeviceRecords removes stale device");
    assert.equal(liveDb.getAt("stores/HNI23/devices/dev-signed-out"), null, "cleanupOfflineDeviceRecords removes signed-out device");
    assert.ok(liveDb.getAt("stores/HNI23/devices/dev-staff-live"), "cleanupOfflineDeviceRecords keeps online staff device");
    sbAdm.__clearTimers();
  }
});

test("M2-V12.3-RULES-1: firebase.rules.json isolates notifySecrets, notifyQueue, and notifySent by role", () => {
  const rulesObj = JSON.parse(fs.readFileSync(path.join(ROOT, "src/firebase.rules.json"), "utf8"));
  const sr = rulesObj.rules.stores.$storeId;

  assert.ok(sr.notifySecrets, "notifySecrets rule exists");
  assert.ok(!sr.notifySecrets[".read"].includes("'staff'"), "staff must not read notifySecrets");
  assert.ok(!sr.notifySecrets[".write"].includes("'staff'"), "staff must not write notifySecrets");
  assert.ok(sr.notifySecrets[".read"].includes("'manager'") && sr.notifySecrets[".read"].includes("'region'"));

  assert.ok(sr.notifyQueue, "notifyQueue rule exists");
  assert.ok(!sr.notifyQueue[".read"].includes("'staff'"), "staff must not read notifyQueue");
  const nqWrite = sr.notifyQueue.$k[".write"];
  assert.ok(nqWrite.includes("'staff'") && nqWrite.includes("!data.exists()") && nqWrite.includes("newData.child('byUid').val() === auth.uid"));

  assert.ok(sr.notifySent, "notifySent rule exists");
  assert.ok(!sr.notifySent[".read"].includes("'staff'") && !sr.notifySent.$k[".write"].includes("'staff'"));
});

test("M2-V12.3-NOTIFY-1 & M2-V12.3-CLEAN-1: Gateway URL validation, Telegram/Zalo formatters, and portable HTML scrub", (t) => {
  const sb = createSandbox();
  t.after(() => sb.__clearTimers());
  sb.$eval(`
    currentYear = 2026; currentMonth = 12; currentTab = "day-7";
    const m = ensureMonth();
    m.staff[0] = { name: "Toán", fullName: "Lê Ngọc Toán", erpCode: "700102", bccs: "TOAN" };
    m.days[7].note = "Đóng ca sớm 15 phút";
    m.days[7].staffNotes[0] = "Khách hẹn mai bù 50k";
    m.days[7].vals.erp[0] = 1500000;
    m.days[7].staffDenoms[0] = [2, 2, 0, 1, 0, 0, 0, 0, 0]; // 1,450,000
    m.days[7].staffConfirms[0] = { ts: 1700000000000, time: "21:45", chot: 1500000, nop: 1450000, diff: -50000, reason: "Thiếu 50k tiền lẻ" };
  `);

  assert.equal(sb.normalizeGatewayUrl("javascript:alert(1)"), "");
  assert.equal(sb.normalizeGatewayUrl("http://evil.example.com"), "");
  assert.equal(sb.normalizeGatewayUrl("https://hni23-gw.workers.dev/"), "https://hni23-gw.workers.dev");
  assert.equal(sb.normalizeGatewayUrl("http://127.0.0.1:8787/"), "http://127.0.0.1:8787");
  assert.equal(sb.normalizeGatewayUrl("/__mock_gateway__/ns1/"), "/__mock_gateway__/ns1");

  const closeMsg = sb.buildStaffCloseNotificationText({
    dayNum: 7,
    slot: 0,
    staffName: "Toán",
    time: "21:45",
    chot: 1500000,
    nop: 1450000,
    diff: -50000,
    reason: "Thiếu 50k tiền lẻ",
    note: "Khách hẹn mai bù 50k"
  });
  assert.ok(closeMsg.includes("Toán") && closeMsg.includes("21:45"));
  assert.ok(closeMsg.includes("-50.000") && closeMsg.includes("Thiếu 50k tiền lẻ"));
  assert.ok(closeMsg.includes("Khách hẹn mai bù 50k"));

  const eodMsg = sb.buildEndOfDayReportNotificationText(7);
  assert.ok(eodMsg.includes("07/12/2026") && eodMsg.includes("Toán"));
  assert.ok(eodMsg.includes("Đóng ca sớm 15 phút") && eodMsg.includes("Khách hẹn mai bù 50k"));
  assert.ok(eodMsg.includes("Thiếu 50k tiền lẻ"));

  // Xác minh buildCleanPortableHTMLString xóa sạch input/secret V12.3
  // V17.3: nhóm in/xuất/lưu trữ là module trong src/js/modules/print-export-storage/
  const cleanDir = path.join(ROOT, "src/js/modules/print-export-storage");
  const cleanSrc = fs.readdirSync(cleanDir).filter((f) => f.endsWith(".js")).sort()
    .map((f) => fs.readFileSync(path.join(cleanDir, f), "utf8"))
    .join("\n");
  for (const id of ["inpGatewayUrl", "inpTgBotToken", "inpZaloBotToken", "inpZaloWebhookSecret", "rrResetNewPw", "idbStorageBadge"]) {
    assert.ok(cleanSrc.includes(`#${id}`), `buildCleanPortableHTMLString must scrub/reset #${id}`);
  }
});

test("M2-V12.3-KIOSK-MERGE-1: finalizeStaffDayMerge preserves pending denoms & staffConfirms after lockStaffSelfEditNow on shared kiosk", (t) => {
  const sb = createSandbox();
  t.after(() => sb.__clearTimers());
  sb.saveCloudCfgToStorage({ apiKey: "AIzaSyTest", databaseURL: "https://test-default-rtdb.asia-southeast1.firebasedatabase.app", storeId: "HNI23" });
  sb.$eval(`
    cloudUser = { uid: "u-kiosk", email: "nv.phuong@hni23.vn" };
    cloudServerRole = "staff";
    cloudServerRoleChecked = true;
    cloudStaffPinnedSlot = "*";
    currentYear = 2026; currentMonth = 12; currentTab = "day-6";
    const m = ensureMonth();
    m.staff[2] = { name: "Trang", fullName: "Nguyễn Thu Trang", erpCode: "", erpHashes: [computeErpTokenHash("700101")], bccs: "" };
    const baseDay = createEmptyDay();
    baseDay.vals.erp[2] = 3000000;
    baseDay.staffDenoms[2][0] = 6;
    cloudLastSyncedMap["2026-12/day/6"] = JSON.stringify(extractDayForCloud(baseDay));

    m.days[6].vals.erp[2] = 3000000;
    m.days[6].staffDenoms[2][0] = 6;
    m.days[6].staffConfirms[2] = { ts: 1000, time: "21:30", who: "nv@hni23.vn", sig: "3000000|3000000" };
    staffSelfEditCtx.erpCode = "700101";
    recordStaffPendingFromDirty("2026-12/day/6");
    lockStaffSelfEditNow(true);
  `);

  sb.applyRemoteDayPublicNode("2026-12", "6", {
    payload: JSON.stringify(sb.extractDayPublicForCloud(sb.createEmptyDay())),
    updatedAt: 2000
  });
  assert.equal(sb.$eval(`db["2026-12"].days[6].staffDenoms[2][0]`), 6, "pending denoms must survive dayPublic echo after lockStaffSelfEditNow");
  assert.equal(sb.$eval(`db["2026-12"].days[6].staffConfirms[2]?.sig`), "3000000|3000000", "pending staffConfirm must survive dayPublic echo after lockStaffSelfEditNow");
});

test("M2-V12.3-STALE-PROJ-RACE-1: Staff ignores stale daySlots when Manager deletes dayStaff before projection & Manager updates daySlots before deleting dayStaff", async (t) => {
  // Part (a): Staff commits denoms -> Manager deletes dayStaff while daySlots still holds pre-merge updatedAt/slotMergedAt=0 -> Staff confirms -> denoms MUST NOT revert to 0
  const sbSt = createSandbox();
  t.after(() => sbSt.__clearTimers());
  sbSt.saveCloudCfgToStorage({ apiKey: "AIzaSyTest", databaseURL: "https://test-default-rtdb.asia-southeast1.firebasedatabase.app", storeId: "HNI23" });

  const staleDay = sbSt.createEmptyDay();
  staleDay.vals.erp[4] = 2000000;
  const staleSliceStr = JSON.stringify(sbSt.extractStaffSlotSlice(staleDay, 4));
  const stDb = makeMockFbDb({
    stores: {
      HNI23: {
        months: {
          "2026-12": {
            daySlots: {
              "4": {
                "6": { payload: staleSliceStr, updatedAt: 1000, slotMergedAt: 0, clientId: "MGR0" }
              }
            }
          }
        }
      }
    }
  });
  sbSt.__stDb = stDb;
  sbSt.$eval(`
    fbDb = window.__stDb;
    cloudUser = { uid: "u-kiosk", email: "nv.phuong@hni23.vn" };
    cloudServerRole = "staff";
    cloudServerRoleChecked = true;
    cloudStaffPinnedSlot = "*";
    currentYear = 2026; currentMonth = 12; currentTab = "day-6";
    renderTabs = () => {}; renderApp = () => {}; updateAuthButtons = () => {}; updateCloudStatusUI = () => {};
    const m = ensureMonth();
    m.staff[4] = { name: "Phương", fullName: "Đinh Thanh Phương", erpCode: "", erpHashes: [computeErpTokenHash("849901")], bccs: "" };
    m.days[6].vals.erp[4] = 2000000;
    cloudLastSyncedMap["2026-12/day/6"] = JSON.stringify(extractDayForCloud(m.days[6]));
    staffSelfEditCtx.erpCode = "849901";
    m.days[6].staffDenoms[4][0] = 4;
    recordStaffPendingFromDirty("2026-12/day/6");
    cloudPendingDirtyKeys.add("2026-12/day/6");
  `);
  await sbSt.pushDirtyChangesToCloud(true);
  assert.equal(JSON.parse(stDb.getAt("stores/HNI23/months/2026-12/dayStaff/6/4").payload).staffDenoms[0], 4);

  // Simulate Manager absorbing & deleting dayStaff/6/4 BEFORE Manager updates daySlots/4/6 (daySlots/4/6 still has updatedAt: 1000, slotMergedAt: 0)
  stDb.setAt("stores/HNI23/months/2026-12/dayStaff/6/4", null);
  sbSt.$eval(`
    db["2026-12"].days[6].staffConfirms[4] = { ts: 9000, time: "22:30", who: "nv.phuong@hni23.vn", sig: "2000000|2000000" };
    recordStaffPendingFromDirty("2026-12/day/6");
    cloudPendingDirtyKeys.add("2026-12/day/6");
  `);
  await sbSt.pushDirtyChangesToCloud(true);
  const pushedAfterConfirm = JSON.parse(stDb.getAt("stores/HNI23/months/2026-12/dayStaff/6/4").payload);
  assert.equal(pushedAfterConfirm.staffDenoms[0], 4, "RTDB dayStaff/6/4 must preserve staffDenoms=4 against stale daySlots fallback");
  assert.equal(pushedAfterConfirm.staffConfirm?.sig, "2000000|2000000", "RTDB dayStaff/6/4 must carry confirm sig");
  assert.equal(sbSt.$eval(`db["2026-12"].days[6].staffDenoms[4][0]`), 4, "Local db must preserve staffDenoms=4");
  assert.equal(sbSt.$eval(`db["2026-12"].days[6].staffConfirms[4]?.sig`), "2000000|2000000", "Local db must preserve staffConfirm");

  // Part (b): Manager writes updated daySlots projection BEFORE deleting absorbed dayStaff slots
  const sbMgr = createSandbox();
  t.after(() => sbMgr.__clearTimers());
  sbMgr.saveCloudCfgToStorage({ apiKey: "AIzaSyTest", databaseURL: "https://test-default-rtdb.asia-southeast1.firebasedatabase.app", storeId: "HNI23" });
  const baseDay = sbMgr.createEmptyDay();
  baseDay.vals.erp[4] = 2000000;
  const stDay = sbMgr.createEmptyDay();
  stDay.vals.erp[4] = 2000000;
  stDay.staffDenoms[4][0] = 4;
  const mgrDb = makeMockFbDb({
    stores: {
      HNI23: {
        months: {
          "2026-12": {
            days: { "6": { payload: JSON.stringify(sbMgr.extractDayForCloud(baseDay)), updatedAt: 100, clientId: "MGR0" } },
            dayStaff: {
              "6": { "4": { payload: JSON.stringify(sbMgr.extractStaffSlotSlice(stDay, 4)), updatedAt: 500, clientId: "ST4", slot: 4 } }
            }
          }
        }
      }
    }
  });
  sbMgr.__mgrDb = mgrDb;
  sbMgr.$eval(`
    fbDb = window.__mgrDb;
    cloudUser = { uid: "u-mgr", email: "mgr@hni23.vn" };
    cloudServerRole = "manager";
    cloudServerRoleChecked = true;
    currentYear = 2026; currentMonth = 12; currentTab = "day-6";
    renderTabs = () => {}; renderApp = () => {}; updateAuthButtons = () => {}; updateCloudStatusUI = () => {};
    const m = ensureMonth();
    m.days[6].vals.erp[4] = 2000000;
    cloudLastSyncedMap["2026-12/day/6"] = JSON.stringify(extractDayForCloud(m.days[6]));
    m.days[6].staffDenoms[4][0] = 4;
    m.days[6].slotMergedAt = { "4": 600 };
    cloudPendingDirtyKeys.add("2026-12/day/6");
  `);
  await sbMgr.pushDirtyChangesToCloud(true);
  const projUpdateIdx = mgrDb.ops.findIndex(o => o.type === "update" && o.path === "stores/HNI23" && o.keys.some(k => k.includes("daySlots/4/6")));
  const dayStaffCleanupIdx = mgrDb.ops.findIndex(o => o.type === "tx" && o.path === "stores/HNI23/months/2026-12/dayStaff/6/4");
  assert.ok(projUpdateIdx >= 0, "Manager must update daySlots/4/6 projection");
  assert.ok(dayStaffCleanupIdx >= 0, "Manager must run CAS cleanup tx on dayStaff/6/4");
  assert.ok(projUpdateIdx < dayStaffCleanupIdx, "Manager must commit updated daySlots projection BEFORE deleting dayStaff/6/4");
});






test("M2-V12.4-PIN-1: file cấu hình Cloud mã hóa & giải mã mật khẩu bằng mã PIN (CLOUD_PIN_ITER đã khai báo)", async () => {
  const sb = createSandbox();
  assert.equal(sb.$eval("typeof CLOUD_PIN_ITER"), "number");
  assert.ok(sb.$eval("CLOUD_PIN_ITER") >= 100000);
  const enc = await sb.$eval(`encryptCloudSecretWithPinV2("MatKhau#123", "pin-12345678")`);
  assert.equal(enc.pinAlgo, "pbkdf2-aesgcm-v1");
  assert.equal(enc.pinIter, sb.$eval("CLOUD_PIN_ITER"));
  sb.__encObj = enc;
  const plain = await sb.$eval(`decryptCloudSecretWithPinV2(window.__encObj, "pin-12345678")`);
  assert.equal(plain, "MatKhau#123");
  // File không ghi pinIter vẫn giải mã được bằng số vòng mặc định.
  const noIter = { ...enc };
  delete noIter.pinIter;
  sb.__encObjNoIter = noIter;
  assert.equal(await sb.$eval(`decryptCloudSecretWithPinV2(window.__encObjNoIter, "pin-12345678")`), "MatKhau#123");
  await assert.rejects(sb.$eval(`decryptCloudSecretWithPinV2(window.__encObj, "sai-ma-pin")`));
  sb.__clearTimers();
});

test("M2-V12.4-PROJ-1: syncStaffProjectionsForMonthDays chỉ ghi daySlots / dayPublic thay đổi, tự ghi đủ khi cần", async () => {
  const sb = createSandbox();
  const mockDb = makeMockFbDb({});
  sb.__mockDb = mockDb;
  sb.$eval(`
    fbDb = window.__mockDb;
    cloudUser = { uid: "u-mgr", email: "mgr@hni23.vn" };
    cloudServerRole = "manager";
    cloudStaffPinnedSlot = null;
    window.__day = extractDayForCloud(createEmptyDay());
    window.__day.vals.cuoc = [100000, 200000, 0, 0, 0, 0, 0, 0, 0];
    window.__day.sharedReports = { erp: { text: "bao cao dung chung", at: 1 } };
  `);
  const writes = () => {
    const last = mockDb.ops[mockDb.ops.length - 1];
    return last && last.type === "update" ? last.keys.slice().sort() : [];
  };
  const run = (code) => sb.$eval(`(async () => { ${code}; return await syncStaffProjectionsForMonthDays("HNI23", "2026-12", null, { "6": window.__day }, null, "mgr@hni23.vn"); })()`);

  // Lần đầu: ghi đủ dayPublic + 9 daySlots
  await run("");
  let w = writes();
  assert.ok(w.includes("months/2026-12/dayPublic/6"));
  assert.equal(w.filter(k => k.includes("/daySlots/")).length, 9);

  // Không đổi gì: không ghi lại
  const opsBefore = mockDb.ops.length;
  assert.equal(await run(""), false);
  assert.equal(mockDb.ops.length, opsBefore, "không có lệnh ghi khi không đổi");

  // Sửa 1 ô của NV #1 + Quản lý gộp NV #1 (slotMergedAt tăng): chỉ ghi daySlots/1, bỏ qua dayPublic
  await run(`window.__day.vals.cuoc[1] = 250000; window.__day.slotMergedAt = { "1": 1800000000000 };`);
  w = writes();
  assert.deepEqual(w, ["months/2026-12/daySlots/1/6"]);
  assert.equal(mockDb.getAt("stores/HNI23/months/2026-12/daySlots/1/6").slotMergedAt, 1800000000000);

  // slotMergedAt GIẢM (hoàn tác gộp) -> bắt buộc ghi lại dayPublic
  await run(`window.__day.slotMergedAt = {}; window.__day.vals.cuoc[1] = 260000;`);
  w = writes();
  assert.ok(w.includes("months/2026-12/dayPublic/6"), "giá trị giảm phải ghi dayPublic");

  // Phần dùng chung đổi -> ghi dayPublic
  await run(`window.__day.sharedReports = { erp: { text: "bao cao moi", at: 2 } };`);
  assert.ok(writes().includes("months/2026-12/dayPublic/6"));

  // Máy khác sửa ngày -> xóa bộ nhớ -> lần sau ghi đủ
  sb.$eval(`clearCloudProjWriteCache("2026-12", "6")`);
  await run("");
  w = writes();
  assert.ok(w.includes("months/2026-12/dayPublic/6"));
  assert.equal(w.filter(k => k.includes("/daySlots/")).length, 9);

  // Ghi lỗi -> không ghi nhớ, lần sau ghi lại
  sb.$eval(`window.__day.vals.cuoc[0] = 111000;`);
  const goodDb = mockDb;
  sb.__failDb = makeMockFbDb(goodDb.tree, { onWrite: async () => { throw new Error("network_offline"); } });
  sb.$eval(`fbDb = window.__failDb;`);
  assert.equal(await run(""), false);
  sb.$eval(`fbDb = window.__mockDb;`);
  await run("");
  assert.deepEqual(writes(), ["months/2026-12/daySlots/0/6"]);
  sb.__clearTimers();
});

test("V12.6 Khóa sổ: chỉ xóa ô dayStaff đã gộp; ô NV gửi đúng lúc khóa được chuyển vào lateSubmits thay vì mất", async (t) => {
  const sbMgr = createSandbox();
  t.after(() => sbMgr.__clearTimers());
  sbMgr.saveCloudCfgToStorage({ apiKey: "AIzaSyTest", databaseURL: "https://test-default-rtdb.asia-southeast1.firebasedatabase.app", storeId: "HNI23" });

  const baseDay = sbMgr.createEmptyDay();
  baseDay.vals.cuoc[0] = 10000;
  baseDay.staffDenoms[0] = [1, 0, 0, 0, 0, 0, 0, 0, 0];

  // NV ô 2 (slot 1) gửi tiền mặt đúng lúc QL bấm khóa: máy QL chưa nhận được.
  const lateStaffDay = sbMgr.createEmptyDay();
  lateStaffDay.staffDenoms[1] = [2, 0, 0, 0, 0, 0, 0, 0, 0];
  const lateTs = Date.now() + 60000;

  const mgrDb = makeMockFbDb({
    stores: {
      HNI23: {
        months: {
          "2026-12": {
            days: { "6": { payload: JSON.stringify(sbMgr.extractDayForCloud(baseDay)), updatedAt: 100, clientId: "MGR0", locked: false } },
            dayStaff: {
              "6": {
                "0": { payload: JSON.stringify(sbMgr.extractStaffSlotSlice(baseDay, 0)), updatedAt: 100, updatedBy: "nv.an@hni23.local", clientId: "ST0", slot: 0 },
                "1": { payload: JSON.stringify(sbMgr.extractStaffSlotSlice(lateStaffDay, 1)), updatedAt: lateTs, updatedBy: "nv.binh@hni23.local", clientId: "ST1", slot: 1 }
              }
            }
          }
        }
      }
    }
  }, {
    onWrite: async (type, pathStr) => {
      assert.notEqual(`${type} ${pathStr}`, "remove stores/HNI23/months/2026-12/dayStaff/6", "Không được xóa thẳng cả nhánh dayStaff/6 khi khóa sổ");
    }
  });
  sbMgr.__mgrDb = mgrDb;
  sbMgr.$eval(`
    firebase = { database: { ServerValue: { TIMESTAMP: ${Date.now()} } } };
    fbDb = window.__mgrDb;
    cloudUser = { uid: "u-mgr", email: "ql.toan@hni23.local" };
    cloudServerRole = "manager";
    cloudServerRoleChecked = true;
    currentYear = 2026; currentMonth = 12; currentTab = "day-6";
    renderTabs = () => {}; renderApp = () => {}; updateAuthButtons = () => {}; updateCloudStatusUI = () => {};
    const m = ensureMonth();
    m.days[6] = JSON.parse(${JSON.stringify(JSON.stringify(sbMgr.extractDayForCloud(baseDay)))});
    cloudLastSyncedMap["2026-12/day/6"] = JSON.stringify(extractDayForCloud(m.days[6]));
    m.days[6].locked = true;
    cloudPendingDirtyKeys.add("2026-12/day/6");
  `);
  await sbMgr.pushDirtyChangesToCloud(true);
  for (let i = 0; i < 20; i++) await new Promise(r => setImmediate(r));

  const dayNode = mgrDb.getAt("stores/HNI23/months/2026-12/days/6");
  assert.equal(dayNode.locked, true, "Ngày đã khóa sổ trên Cloud");
  assert.equal(mgrDb.getAt("stores/HNI23/months/2026-12/dayStaff/6/0"), null, "Ô đã gộp (slot 0) được xóa");
  assert.equal(mgrDb.getAt("stores/HNI23/months/2026-12/dayStaff/6/1"), null, "Ô gửi trễ (slot 1) được gỡ sau khi đã chép sang lateSubmits");

  const late = mgrDb.getAt("stores/HNI23/lateSubmits") || {};
  const keys = Object.keys(late);
  assert.deepEqual(keys, [`lock_2026-12_6_1_${lateTs}`], "Chỉ ô gửi trễ được chuyển vào Số gửi sau khóa sổ");
  const it = late[keys[0]];
  assert.equal(it.by, "ql.toan@hni23.local", "by = email người ghi (đúng Firebase Rules)");
  assert.equal(it.slots, "2");
  assert.equal(it.mk, "2026-12");
  assert.equal(it.dk, "6");
  assert.ok(it.reason.includes("binh"), "Lý do ghi rõ tên NV gửi");
  const savedDay = JSON.parse(it.payload);
  assert.equal(savedDay.staffDenoms[1][0], 2, "Số tiền NV kê được giữ nguyên trong mục gửi sau khóa sổ");
  sbMgr.__clearTimers();
});

test("V12.6 Khóa sổ: không chép được sang lateSubmits thì GIỮ NGUYÊN ô dayStaff (không xóa)", async (t) => {
  const sbMgr = createSandbox();
  t.after(() => sbMgr.__clearTimers());
  sbMgr.saveCloudCfgToStorage({ apiKey: "AIzaSyTest", databaseURL: "https://test-default-rtdb.asia-southeast1.firebasedatabase.app", storeId: "HNI23" });
  const lateStaffDay = sbMgr.createEmptyDay();
  lateStaffDay.vals.bank[3] = 700000;
  const lateTs = Date.now() + 60000;
  const mgrDb = makeMockFbDb({
    stores: { HNI23: { months: { "2026-12": {
      dayStaff: { "9": { "3": { payload: JSON.stringify(sbMgr.extractStaffSlotSlice(lateStaffDay, 3)), updatedAt: lateTs, updatedBy: "nv.cuong@hni23.local", clientId: "ST3", slot: 3 } } }
    } } } }
  }, {
    onWrite: async (type, pathStr) => {
      if (pathStr.startsWith("stores/HNI23/lateSubmits/")) throw new Error("PERMISSION_DENIED");
    }
  });
  sbMgr.__mgrDb = mgrDb;
  sbMgr.$eval(`
    firebase = { database: { ServerValue: { TIMESTAMP: ${Date.now()} } } };
    fbDb = window.__mgrDb;
    cloudUser = { uid: "u-mgr", email: "ql.toan@hni23.local" };
    cloudServerRole = "manager"; cloudServerRoleChecked = true;
  `);
  const lockedDay = sbMgr.createEmptyDay();
  lockedDay.locked = true;
  const res = await sbMgr.cleanupStaffSlotsAfterLock("HNI23", "2026-12", "9", lockedDay, {});
  assert.equal(res.rescued, 0);
  assert.ok(mgrDb.ops.some(o => o.type === "tx" && o.path === "stores/HNI23/months/2026-12/dayStaff/9/3"), "Đã kiểm tra ô bằng transaction");
  assert.ok(mgrDb.ops.some(o => o.type === "set" && o.path.startsWith("stores/HNI23/lateSubmits/")), "Đã thử chép sang lateSubmits");
  const kept = mgrDb.getAt("stores/HNI23/months/2026-12/dayStaff/9/3");
  assert.ok(kept, "Ô NV vẫn còn trên Cloud khi chưa chép được");
  assert.equal(JSON.parse(kept.payload).vals.bank, 700000);
  sbMgr.__clearTimers();
});

test("V14.1 Gộp 3 chiều máy QL: dấu duyệt / quyết định của máy QL khác (slotMergedAt mới hơn) không bị bản cũ chép từ nhánh NV đè", () => {
  const sb = createSandbox();
  const base = sb.createEmptyDay();
  // Máy B: đã chép nhánh NV ô 5 (xác nhận gốc + yêu cầu thẻ + ghi chú lý do) nhưng chưa kịp đẩy lên Cloud.
  const local = JSON.parse(JSON.stringify(base));
  const cf = { ts: 1000, time: "10:00", who: "nv@x", sig: "100|90", reason: "Khác: lẻ", diff: -10 };
  local.staffConfirms[4] = { ...cf };
  local.cardClaims[4] = [{ id: "c1", from: 0, ts: 900 }];
  local.staffNotes[4] = "📝 Lý do lệch: lẻ";
  local.slotMergedAt = { "4": 1000 };
  // Máy A: đã duyệt lệch, từ chối yêu cầu thẻ, bỏ dòng lý do (slotMergedAt mới hơn).
  const remote = JSON.parse(JSON.stringify(base));
  remote.staffConfirms[4] = { ...cf, apTs: 2000, apBy: "ql@x", apSig: "100|90" };
  remote.cardClaims[4] = [];
  remote.staffNotes[4] = "";
  remote.slotMergedAt = { "4": 2000 };
  const out = sb.mergeDayThreeWay(base, local, remote, false, -1).merged;
  assert.equal(out.staffConfirms[4].apTs, 2000, "Giữ dấu Duyệt lệch của máy A");
  assert.deepEqual(out.cardClaims[4], [], "Yêu cầu thẻ đã từ chối không sống lại");
  assert.equal(out.staffNotes[4], "", "Ghi chú theo quyết định mới hơn");

  // Không có slotMergedAt mới hơn: cả 2 bên đổi xác nhận -> bản có mốc mới hơn thắng (NV xác nhận lại sau khi QL duyệt).
  const remote2 = JSON.parse(JSON.stringify(base));
  remote2.staffConfirms[4] = { ...cf, apTs: 1500, apBy: "ql@x", apSig: "100|90" };
  const local2 = JSON.parse(JSON.stringify(base));
  local2.staffConfirms[4] = { ...cf, ts: 3000, sig: "100|100" };
  delete local2.staffConfirms[4].reason; delete local2.staffConfirms[4].diff;
  const out2 = sb.mergeDayThreeWay(base, local2, remote2, false, -1).merged;
  assert.equal(out2.staffConfirms[4].ts, 3000, "Xác nhận mới hơn của NV được giữ");

  // Máy này tự sửa (QL xác nhận thay, chưa ai khác đụng) -> vẫn ghi như cũ.
  const local3 = JSON.parse(JSON.stringify(base));
  local3.staffConfirms[2] = { ts: 5000, time: "11:00", who: "ql@x", sig: "0|0", byMgr: true };
  const out3 = sb.mergeDayThreeWay(base, local3, JSON.parse(JSON.stringify(base)), false, -1).merged;
  assert.equal(out3.staffConfirms[2].byMgr, true);
  sb.__clearTimers();
});

test("V14.1 Số gửi sau khóa sổ: không báo nhầm khi chỉ khác nhật ký ngày; chữ ký nội dung giống nhau trên mọi máy", () => {
  const sb = createSandbox();
  const remote = sb.createEmptyDay();
  remote.vals.cuoc[5] = 120000;
  remote.locked = true;
  remote.dayLog = [{ ts: 2, txt: "🔒 Khóa sổ" }];
  const local = JSON.parse(JSON.stringify(remote));
  local.locked = false;
  local.dayLog = [{ ts: 1, txt: "NV nhập" }];
  assert.equal(sb.hasStaffSlotMeaningfulDiff(local, remote, [5]), false, "Chỉ khác nhật ký ngày -> không báo");
  local.vals.cuoc[5] = 150000;
  assert.equal(sb.hasStaffSlotMeaningfulDiff(local, remote, [5]), true, "Khác số thật -> báo");
  const k1 = sb.lateSubmitContentKey("2026-12", "6", [5], JSON.stringify(local));
  const other = JSON.parse(JSON.stringify(local));
  other.dayLog = [{ ts: 9, txt: "khác" }];
  other.vals.cuoc[1] = 999000; // ô NV khác không ảnh hưởng chữ ký ô 6
  assert.equal(sb.lateSubmitContentKey("2026-12", "6", [5], JSON.stringify(other)), k1);
  assert.match(k1, /^ls_2026-12_6_6_[0-9a-f]{20}$/);
  assert.equal(sb.lateSubmitItemContentKey({ mk: "2026-12", dk: "6", slots: "6", payload: JSON.stringify(local) }), k1);
  sb.__clearTimers();
});

function v153MgrSandbox(t, tree) {
  const sbMgr = createSandbox();
  t.after(() => sbMgr.__clearTimers());
  sbMgr.saveCloudCfgToStorage({ apiKey: "AIzaSyTest", databaseURL: "https://test-default-rtdb.asia-southeast1.firebasedatabase.app", storeId: "HNI23" });
  const mgrDb = makeMockFbDb(tree(sbMgr));
  sbMgr.__mgrDb = mgrDb;
  sbMgr.$eval(`
    firebase = { database: { ServerValue: { TIMESTAMP: ${Date.now()} } } };
    fbDb = window.__mgrDb;
    cloudUser = { uid: "u-mgr", email: "ql.toan@hni23.local" };
    cloudServerRole = "manager"; cloudServerRoleChecked = true;
    currentYear = 2026; currentMonth = 12; currentTab = "day-6";
    renderTabs = () => {}; renderApp = () => {}; updateAuthButtons = () => {}; updateCloudStatusUI = () => {};
  `);
  return { sbMgr, mgrDb };
}

test("V15.3: xóa số làm ngày trống KHÔNG xóa ngày máy khác vừa khóa sổ", async (t) => {
  let baseStr = "";
  const { sbMgr, mgrDb } = v153MgrSandbox(t, sb => {
    const base = sb.createEmptyDay();
    base.vals.erp[0] = 200000;
    baseStr = JSON.stringify(sb.extractDayForCloud(base));
    const lockedRemote = JSON.parse(baseStr);
    lockedRemote.locked = true;
    return { stores: { HNI23: { months: { "2026-12": {
      days: { "6": { payload: JSON.stringify(lockedRemote), updatedAt: 200, clientId: "MGR2", locked: true } }
    } } } } };
  });
  sbMgr.$eval(`
    const m = ensureMonth();
    cloudLastSyncedMap["2026-12/day/6"] = ${JSON.stringify(baseStr)};
    m.days[6] = createEmptyDay();
    cloudPendingDirtyKeys.add("2026-12/day/6");
  `);
  await sbMgr.pushDirtyChangesToCloud(true);
  for (let i = 0; i < 20; i++) await new Promise(r => setImmediate(r));
  const node = mgrDb.getAt("stores/HNI23/months/2026-12/days/6");
  assert.ok(node, "Ngày đã khóa trên Cloud vẫn còn");
  assert.equal(node.locked, true);
  assert.equal(JSON.parse(node.payload).vals.erp[0], 200000);
  assert.equal(sbMgr.$eval(`db["2026-12"].days[6].locked`), true, "Máy này nhận lại trạng thái khóa");
});

test("V15.3: xóa số làm ngày trống không xóa ô NV khác vừa gửi (chuyển sang Số gửi sau khóa sổ)", async (t) => {
  let baseStr = "";
  const lateTs = Date.now() + 60000;
  const { sbMgr, mgrDb } = v153MgrSandbox(t, sb => {
    const base = sb.createEmptyDay();
    base.vals.erp[0] = 200000;
    baseStr = JSON.stringify(sb.extractDayForCloud(base));
    const late = sb.createEmptyDay();
    late.staffDenoms[2] = [3, 0, 0, 0, 0, 0, 0, 0, 0];
    return { stores: { HNI23: { months: { "2026-12": {
      days: { "6": { payload: baseStr, updatedAt: 100, clientId: "MGR0", locked: false } },
      dayStaff: { "6": { "2": { payload: JSON.stringify(sb.extractStaffSlotSlice(late, 2)), updatedAt: lateTs, updatedBy: "nv.chi@hni23.local", clientId: "ST2", slot: 2 } } }
    } } } } };
  });
  sbMgr.$eval(`
    const m = ensureMonth();
    cloudLastSyncedMap["2026-12/day/6"] = ${JSON.stringify(baseStr)};
    m.days[6] = createEmptyDay();
    cloudPendingDirtyKeys.add("2026-12/day/6");
  `);
  await sbMgr.pushDirtyChangesToCloud(true);
  for (let i = 0; i < 30; i++) await new Promise(r => setImmediate(r));
  const late = mgrDb.getAt("stores/HNI23/lateSubmits") || {};
  const keys = Object.keys(late);
  assert.equal(keys.length, 1, "Ô NV gửi sau được chép sang lateSubmits");
  assert.equal(JSON.parse(late[keys[0]].payload).staffDenoms[2][0], 3);
});

test("V15.3: Xóa trắng ngày (ghi đè mềm) không mở khóa ngày máy khác đã khóa", async (t) => {
  let baseStr = "";
  const { sbMgr, mgrDb } = v153MgrSandbox(t, sb => {
    const base = sb.createEmptyDay();
    base.vals.erp[0] = 300000;
    baseStr = JSON.stringify(sb.extractDayForCloud(base));
    const lockedRemote = JSON.parse(baseStr);
    lockedRemote.locked = true;
    return { stores: { HNI23: { months: { "2026-12": {
      days: { "6": { payload: JSON.stringify(lockedRemote), updatedAt: 200, clientId: "MGR2", locked: true } }
    } } } } };
  });
  sbMgr.$eval(`
    const m = ensureMonth();
    cloudLastSyncedMap["2026-12/day/6"] = ${JSON.stringify(baseStr)};
    m.days[6] = createEmptyDay();
    m.days[6].note = "sửa tay";
    markDayForceOverwriteForCloud("2026-12", 6);
    cloudPendingDirtyKeys.add("2026-12/day/6");
  `);
  await sbMgr.pushDirtyChangesToCloud(true);
  for (let i = 0; i < 20; i++) await new Promise(r => setImmediate(r));
  const node = mgrDb.getAt("stores/HNI23/months/2026-12/days/6");
  assert.equal(node.locked, true, "Không bị mở khóa");
  assert.equal(JSON.parse(node.payload).vals.erp[0], 300000, "Số trên Cloud giữ nguyên");
  assert.equal(sbMgr.$eval(`cloudSoftForceKeys.has("2026-12/day/6")`), false);
});

test("V15.3: Khôi phục từ file (ghi đè cứng) vẫn đè được ngày đã khóa", async (t) => {
  const { sbMgr } = v153MgrSandbox(t, () => ({ stores: { HNI23: { months: { "2026-12": {} } } } }));
  sbMgr.$eval(`markDayForceOverwriteForCloud("2026-12", 7); markMonthForceOverwriteForCloud("2026-12");`);
  assert.equal(sbMgr.$eval(`cloudSoftForceKeys.has("2026-12/day/7")`), false, "Lệnh cứng thay lệnh mềm");
  assert.equal(sbMgr.$eval(`cloudForceOverwriteKeys.has("2026-12/day/7")`), true);
  sbMgr.$eval(`markDayForceOverwriteForCloud("2026-12", 7);`);
  assert.equal(sbMgr.$eval(`cloudSoftForceKeys.has("2026-12/day/7")`), false, "Đã có lệnh cứng thì giữ lệnh cứng");
});

test("V15.3: khôi phục file khi bật Cloud chỉ Admin; hàng chờ thông báo giới hạn theo người gửi", async (t) => {
  const sb = createSandbox();
  t.after(() => sb.__clearTimers());
  const alerts = [];
  sb.$eval(`alert = (m) => { window.__lastAlert = String(m); };`);
  sb.$eval(`cloudUser = null; cloudServerRole = null;`);
  assert.equal(sb.blockCloudRestoreIfNotAdmin(), false, "Không dùng Cloud -> được khôi phục trên máy");
  sb.$eval(`cloudUser = { uid: "u-mgr", email: "ql@hni23.vn" }; cloudServerRole = "manager"; cloudServerRoleChecked = true;`);
  assert.equal(sb.blockCloudRestoreIfNotAdmin(), true, "Quản lý bị chặn khi đang bật Cloud");
  sb.$eval(`cloudServerRole = "region";`);
  assert.equal(sb.blockCloudRestoreIfNotAdmin(), false, "Admin được khôi phục");

  const now = 1700000000000;
  for (let i = 0; i < 30; i++) assert.equal(sb.notifyQueueSenderAllowed("u-nv1", now + i), true);
  assert.equal(sb.notifyQueueSenderAllowed("u-nv1", now + 31), false, "Quá 30 tin/giờ của 1 NV bị bỏ");
  assert.equal(sb.notifyQueueSenderAllowed("u-nv2", now + 32), true, "NV khác không bị ảnh hưởng");
  assert.equal(sb.notifyQueueSenderAllowed("u-nv1", now + 3600000 + 10), true, "Sau 1 giờ gửi lại được");
  assert.equal(sb.notifyQueueSenderAllowed("", now), false, "Không rõ người gửi -> bỏ");
  void alerts;
});

// ==================== V15.3 (đợt 3): khóa sổ & Ctrl+Z ====================
function v153LocalSandbox(t) {
  const s = createSandbox();
  t.after(() => s.__clearTimers());
  s.$eval(`
    cloudUser = null; cloudServerRole = null; undoHistoryStack = []; redoHistoryStack = [];
    db = {}; currentYear = 2024; currentMonth = 3; currentTab = "day-1"; ensureMonth();
    renderTabs = () => {}; renderApp = () => {};
  `);
  return s;
}

test("V15.3: khóa hàng loạt / QL nhận tiền giữ nguyên chế độ gộp công nợ đang tự động", async (t) => {
  const s = v153LocalSandbox(t);
  s.$eval(`const __realCalc = calcDay; calcDay = (d, ...a) => Object.assign({}, __realCalc(d, ...a), { debtMerged: d === 2 || d === 5 }); uiConfirm = async () => true;`);
  await s.$eval(`lockAllPastDays()`);
  const r = s.$eval(`(() => { const m = ensureMonth(); return { d2: m.days[2].debtMerge, d3: m.days[3].debtMerge, l2: !!m.days[2].locked }; })()`);
  assert.equal(r.l2, true);
  assert.equal(r.d2, "on", "ngày đang gộp công nợ được chốt 'on' trước khi khóa");
  assert.equal(r.d3, "");
  s.$eval(`(() => { const m = ensureMonth(); m.days[5].locked = false; m.days[5].debtMerge = ""; commitManagerReceiptSilent(5, "manual"); })()`);
  const r5 = s.$eval(`(() => { const d = ensureMonth().days[5]; return { locked: !!d.locked, mode: d.debtMerge }; })()`);
  assert.equal(r5.locked, true);
  assert.equal(r5.mode, "on");
});

test("V15.3: Ctrl+Z cả tháng của QL không mở khóa ngày đang khóa sổ", (t) => {
  const s = v153LocalSandbox(t);
  const res = s.$eval(`(() => {
    const mk = getMonthKey(); const m = ensureMonth();
    m.days[1].vals.erp[0] = 100000; m.days[2].vals.erp[0] = 200000;
    pushUndoState("Khóa hàng loạt 2 ngày cũ");
    m.days[1].locked = true; m.days[2].locked = true;
    pushUndoState("Đổi người STT 1");
    m.staff[0].name = "Tên mới";
    const okUndo = performAppUndo();
    const okUndo2 = performAppUndo();
    return { okUndo, okUndo2, l1: !!db[mk].days[1].locked, l2: !!db[mk].days[2].locked, v1: db[mk].days[1].vals.erp[0] };
  })()`);
  assert.equal(res.okUndo, true);
  assert.equal(res.okUndo2, true);
  assert.equal(res.l1, true);
  assert.equal(res.l2, true);
  assert.equal(res.v1, 100000);
});

test("V15.3: Ctrl+Z cả ngày của QL giữ số NV gửi lên sau thao tác", (t) => {
  const s = v153LocalSandbox(t);
  const res = s.$eval(`(() => {
    const mk = getMonthKey(); const m = ensureMonth();
    m.days[4].vals.erp[0] = 100000; m.days[4].vals.erp[1] = 50000;
    pushUndoState("Gộp công nợ (Ngày 4)", null, 4);
    undoHistoryStack[undoHistoryStack.length - 1].at = Date.now() - 5000;
    m.days[4].debtMerge = "on";
    m.days[4].vals.erp[1] = 77000;
    noteRemoteStaffSlotArrival(mk, 4, 1);
    const ok = performAppUndo();
    const d = db[mk].days[4];
    return { ok, mode: d.debtMerge, s0: d.vals.erp[0], s1: d.vals.erp[1] };
  })()`);
  assert.equal(res.ok, true);
  assert.equal(res.mode, "");
  assert.equal(res.s0, 100000);
  assert.equal(res.s1, 77000);
});

// ==================== V15.5: rà soát toàn bộ code ====================
test("V15.5: hàng chờ NV chỉ dùng khóa chống trùng staff_close_…; NV sửa ngày theo giờ Việt Nam", async (t) => {
  const sb = createSandbox();
  t.after(() => sb.__clearTimers());
  assert.equal(sb.staffQueueDedupeKey("staff_close_2026-12_d7_s0_1", "q_1"), "staff_close_2026-12_d7_s0_1");
  assert.equal(sb.staffQueueDedupeKey("cron_eod_2026_12_d7", "q_1"), "staffq_q_1", "Không mượn khóa Cron");
  assert.equal(sb.staffQueueDedupeKey("", "cron_eod_2026_12_d7"), "staffq_cron_eod_2026_12_d7");
  assert.equal(sb.staffQueueDedupeKey("eod_lock_2026-12_d7", "staff_close_2026-12_d7_s1_9"), "staff_close_2026-12_d7_s1_9");

  // 06/12/2026 01:30 giờ VN = 05/12/2026 18:30 UTC: hôm nay theo VN là ngày 6, hôm qua là ngày 5.
  const ref = Date.UTC(2026, 11, 5, 18, 30);
  assert.equal(sb.getStaffDayEditRestriction(2026, 12, 6, ref).allowed, true, "Hôm nay (giờ VN) được sửa");
  assert.equal(sb.getStaffDayEditRestriction(2026, 12, 5, ref).code, "past_too_old", "V19.0: hôm qua đã tự khóa từ 23h hôm qua");
  assert.equal(sb.getStaffDayEditRestriction(2026, 12, 4, ref).code, "past_too_old");
  // V19.0: 22:59:59 giờ VN còn sửa được, từ 23:00 giờ VN tự khóa sửa ngày hôm nay
  assert.equal(sb.getStaffDayEditRestriction(2026, 12, 6, Date.UTC(2026, 11, 6, 15, 59, 59)).allowed, true, "22:59:59 VN còn sửa");
  assert.equal(sb.getStaffDayEditRestriction(2026, 12, 6, Date.UTC(2026, 11, 6, 16, 0, 0)).code, "after_cutoff", "23:00 VN tự khóa");
  assert.equal(sb.getStaffDayEditRestriction(2026, 12, 6, Date.UTC(2026, 11, 6, 16, 59, 59)).code, "after_cutoff", "23:59:59 VN vẫn khóa");
  assert.equal(sb.getStaffDayEditRestriction(2026, 12, 7, Date.UTC(2026, 11, 6, 17, 0, 0)).allowed, true, "0h VN ngày mới mở sửa");
  assert.equal(sb.getStaffDayEditRestriction(2026, 12, 7, ref).code, "future");
  assert.equal(sb.getStaffDayEditRestriction(2026, 2, 30, ref).code, "invalid");
});

// ==================== V19.0: tự khóa sổ lúc 23h (giờ VN) ====================
test("V19.0: chọn đúng ngày tự khóa sổ sau 23h giờ VN; ngày QL đã mở lại sau tự khóa không bị khóa lại", async (t) => {
  const sb = createSandbox();
  t.after(() => sb.__clearTimers());
  const mk = "2026-12";
  const mkMonth = (over) => {
    const days = {};
    for (let i = 1; i <= 31; i++) days[i] = { locked: false, autoLocked: 0, ...(over[i] || {}) };
    return { days };
  };
  const vn = (d, h, mi) => Date.UTC(2026, 11, d, h, mi || 0) - 7 * 3600000;
  const list = (m, now, k) => Array.from(sb.listDaysDueForAutoLock(m, k || mk, now));
  // 14/12 22:59 VN: hôm nay chưa tới 23h -> chỉ các ngày 10..13 (13 và 3 ngày trước)
  assert.deepEqual(list(mkMonth({}), vn(14, 22, 59)), [10, 11, 12, 13]);
  // 14/12 23:00 VN: hôm nay bị khóa luôn
  assert.deepEqual(list(mkMonth({}), vn(14, 23, 0)), [11, 12, 13, 14]);
  // Đã khóa tay / đã tự khóa rồi mở lại -> bỏ qua
  assert.deepEqual(list(mkMonth({ 12: { locked: true }, 13: { autoLocked: 123 } }), vn(14, 23, 30)), [11, 14]);
  // 00:30 VN sáng 15/12: hôm qua (14) đã qua 23h; ngày 15 chưa
  assert.deepEqual(list(mkMonth({}), vn(15, 0, 30)), [11, 12, 13, 14]);
  // Qua tháng: 1/1/2027 10:00 VN -> trong tháng 12 còn 28..31
  assert.deepEqual(list(mkMonth({}), Date.UTC(2027, 0, 1, 3)), [28, 29, 30, 31]);
  // Tháng tương lai / tháng cũ quá xa: không ngày nào
  assert.deepEqual(list(mkMonth({}), vn(14, 23, 30), "2027-01"), []);
  assert.deepEqual(list(mkMonth({}), vn(14, 23, 30), "2026-10"), []);
  // Tháng 11 có 30 ngày: không đụng ngày 31
  assert.deepEqual(list(mkMonth({}), Date.UTC(2026, 11, 1, 3), "2026-11"), [27, 28, 29, 30]);
  assert.equal(sb.AUTO_LOCK_HOUR_VN, sb.STAFF_DAY_CUTOFF_HOUR_VN, "QL tự khóa cùng mốc với Rules chặn NV");
});

test("V19.0: cờ autoLocked đi qua Cloud và được gộp như trường Quản trị", async (t) => {
  const sb = createSandbox();
  t.after(() => sb.__clearTimers());
  const r = sb.$eval(`(() => {
    const d = createEmptyDay();
    const empty = d.autoLocked;
    d.locked = true; d.autoLocked = 1765731600000;
    const c = extractDayForCloud(d);
    const bad = extractDayForCloud({ ...createEmptyDay(), autoLocked: "x" }).autoLocked;
    return { empty, cl: c.autoLocked, bad, biz: hasManagerBusinessDayDiff(d, { ...d, locked: false, autoLocked: 0 }) };
  })()`);
  assert.equal(r.empty, 0);
  assert.equal(r.cl, 1765731600000);
  assert.equal(r.bad, 0);
  assert.equal(r.biz, false, "Khóa / tự khóa không tính là sửa số");
});

// ==================== V16.0: siết bảo mật Rules + khóa tra cứu tên đăng nhập ====================
function extractRulesStaffDateWindow() {
  const rules = JSON.parse(fs.readFileSync(path.join(__dirname, "..", "src", "firebase.rules.json"), "utf8"));
  const months = rules.rules.stores.$storeId.months.$mk;
  const pick = (w) => {
    const start = w.indexOf("((((((now + 25200000)");
    assert.ok(start >= 0, "Rules phải có điều kiện ngày theo giờ VN cho NV");
    let depth = 0;
    for (let i = start; i < w.length; i++) {
      if (w[i] === "(") depth++;
      else if (w[i] === ")") { depth--; if (depth === 0) return w.slice(start, i + 1); }
    }
    throw new Error("Không tách được điều kiện ngày");
  };
  const a = pick(months.dayStaff.$dk.$slot[".write"]);
  const b = pick(months.dayShared.$dk[".write"]);
  assert.equal(a, b, "dayStaff và dayShared dùng cùng 1 điều kiện ngày");
  const js = a.replace(/\$mk\.beginsWith\(/g, "mk.startsWith(").replace(/\$mk\.endsWith\(/g, "mk.endsWith(").replace(/\$dk/g, "dk");
  return { expr: a, fn: new Function("now", "mk", "dk", "return " + js) };
}

test("V19.0: điều kiện ngày trong Rules khớp đúng hạn sửa 'hôm nay, trước 23h (giờ VN)' của app, kể cả qua tháng/năm/năm nhuận", async (t) => {
  const sb = createSandbox();
  t.after(() => sb.__clearTimers());
  const { fn } = extractRulesStaffDateWindow();
  const fmt = (ms) => { const d = new Date(ms); return [d.getUTCFullYear(), d.getUTCMonth() + 1, d.getUTCDate()]; };
  const key = ([y, m, d]) => [`${y}-${String(m).padStart(2, "0")}`, String(d)];
  let checked = 0;
  const starts = [Date.UTC(2026, 0, 1), Date.UTC(2028, 1, 27), Date.UTC(2031, 11, 30), Date.UTC(2044, 11, 29)];
  for (const s of starts) {
    for (let day = 0; day < 70; day++) {
      const vnMidnight = s + day * 86400000;
      for (const off of [0, 5 * 3600000, 82799000, 82800000, 86399000]) {
        const now = vnMidnight + off - 7 * 3600000;
        for (const delta of [-3, -2, -1, 0, 1]) {
          const target = fmt(vnMidnight + delta * 86400000);
          const app = sb.getStaffDayEditRestriction(target[0], target[1], target[2], now).allowed;
          const rules = fn(now, ...key(target));
          assert.equal(rules, app, `Lệch tại now=${new Date(now).toISOString()} ngày ${target.join("-")}`);
          checked++;
        }
      }
    }
  }
  assert.ok(checked >= 7000);
  // Dạng ngày lạ không lọt: "07" thay cho "7", tháng không tồn tại
  const now = Date.UTC(2026, 11, 7, 3);
  assert.equal(fn(now, "2026-12", "7"), true);
  assert.equal(fn(Date.UTC(2026, 11, 7, 15, 59, 59), "2026-12", "7"), true, "22:59:59 VN");
  assert.equal(fn(Date.UTC(2026, 11, 7, 16), "2026-12", "7"), false, "23:00 VN Rules tự khóa");
  assert.equal(fn(Date.UTC(2026, 11, 7, 16), "2026-12", "8"), false, "23h không mở trước ngày mai");
  assert.equal(fn(now, "2026-12", "07"), false);
  assert.equal(fn(now, "2026-13", "7"), false);
});

test("V16.0: bảng năm trong Rules còn dùng được ít nhất 5 năm nữa (hết bảng thì NV bị chặn ghi)", () => {
  const { expr } = extractRulesStaffDateWindow();
  const years = Array.from(expr.matchAll(/beginsWith\('(\d{4})-'\) \? \d+/g), m => Number(m[1]));
  const maxYear = Math.max(...years);
  assert.ok(maxYear >= new Date().getUTCFullYear() + 5, `Rules chỉ có tới năm ${maxYear} — chạy lại bảng năm trong Rules`);
});

test("V16.0 (L1): khóa tra cứu tên đăng nhập gắn với mật khẩu; tách đúng tên gốc của TK mã tạm; TK NV chưa gắn cột bị chặn nhập", async (t) => {
  const sb = createSandbox();
  t.after(() => sb.__clearTimers());
  const k1 = sb.loginAliasPwKey("nv.linh", "Ma9xK2", "HNI23");
  assert.match(k1, /^p_[0-9a-f]{40}$/);
  assert.equal(sb.loginAliasPwKey("NV.Linh ", "Ma9xK2", "hni23"), k1, "Không phân biệt hoa/thường tên & mã kho");
  assert.notEqual(sb.loginAliasPwKey("nv.linh", "Ma9xK3", "HNI23"), k1, "Sai mật khẩu -> khóa khác");
  assert.notEqual(sb.loginAliasPwKey("nv.linh", "Ma9xK2", "HNI24"), k1, "Kho khác -> khóa khác");
  assert.notEqual(sb.loginAliasPwKey("nv.lin", "Ma9xK2", "HNI23"), k1);
  assert.equal(sb.loginAliasPwKey("nv.linh", "", "HNI23"), "");
  assert.notEqual(k1.slice(2, 34), sb.loginAliasHashKey("nv.linh", "HNI23").slice(2), "Khóa mới không suy ra được từ khóa cũ");
  assert.equal(sb.aliasLoginBaseName("nv.linh.tmj3k2a@hni23.local"), "nv.linh");
  assert.equal(sb.aliasLoginBaseName("nv.linh@hni23.local"), "");
  assert.equal(sb.aliasLoginBaseName("nv.linh.t1@hni23.vn"), "");

  const r = sb.$eval(`(() => {
    const out = {};
    cloudUser = { uid: "u1", email: "nv@hni23.vn" };
    cloudServerRole = "staff";
    cloudServerRoleChecked = true;
    cloudStaffPinnedSlot = null; cloudStaffPinnedSlotKnown = true;
    out.unassigned = isStaffAccountWithoutSlot();
    cloudStaffPinnedSlotKnown = false;
    out.readFailed = isStaffAccountWithoutSlot();
    cloudStaffPinnedSlotKnown = true; cloudStaffPinnedSlot = "*";
    out.shared = isStaffAccountWithoutSlot();
    cloudStaffPinnedSlot = 3;
    out.pinned = isStaffAccountWithoutSlot();
    return out;
  })()`);
  assert.equal(r.unassigned, true, "Đã đọc được staffSlots mà chưa gắn cột -> chặn");
  assert.equal(r.readFailed, false, "Đọc lỗi mạng -> không chặn nhầm");
  assert.equal(r.shared, false);
  assert.equal(r.pinned, false);
});

test("V18.4 html-safety: bộ lọc HTML gỡ thẻ chạy code, on...=, javascript:/data: nguy hiểm, giữ data-act-* và ảnh data:image", async () => {
  const { pathToFileURL } = require("node:url");
  const m = await import(pathToFileURL(path.join(ROOT, "src/js/modules/pure/html-safety.js")).href);
  for (const t of ["script", "SCRIPT", "iframe", "object", "embed", "base", "meta", "link", "frame"]) assert.equal(m.isUnsafeHtmlTag(t), true, t);
  for (const t of ["div", "svg", "table", "style", "button", "img", "a", "template"]) assert.equal(m.isUnsafeHtmlTag(t), false, t);
  assert.equal(m.isUnsafeHtmlAttr("onclick", "x()"), true);
  assert.equal(m.isUnsafeHtmlAttr("OnError", "x()"), true);
  assert.equal(m.isUnsafeHtmlAttr("srcdoc", "<b>"), true);
  assert.equal(m.isUnsafeHtmlAttr("href", "javascript:alert(1)"), true);
  assert.equal(m.isUnsafeHtmlAttr("href", " java\tscript:alert(1)"), true);
  assert.equal(m.isUnsafeHtmlAttr("src", "JAVASCRIPT:alert(1)"), true);
  assert.equal(m.isUnsafeHtmlAttr("href", "data:text/html,<script>alert(1)</script>"), true);
  assert.equal(m.isUnsafeHtmlAttr("src", "data:image/png;base64,AAAA"), false);
  assert.equal(m.isUnsafeHtmlAttr("href", "https://example.com/a"), false);
  assert.equal(m.isUnsafeHtmlAttr("href", "#x"), false);
  assert.equal(m.isUnsafeHtmlAttr("data-act-click", "openUploadModal(12, 'erp')"), false);
  assert.equal(m.isUnsafeHtmlAttr("style", "color:red"), false);
  assert.equal(m.isUnsafeHtmlAttr("class", "on-top"), false);
});

test("V18.4 CSP: build.py tạo thẻ CSP không có unsafe-inline cho script, có mã băm cho script của trang và tờ rơi", () => {
  const head = fs.readFileSync(path.join(ROOT, "src/html/head.html"), "utf8");
  assert.equal(head.split("<!-- @@CSP@@ -->").length, 2, "head.html phải có đúng 1 chỗ <!-- @@CSP@@ -->");
  assert.ok(head.indexOf("<!-- @@CSP@@ -->") < head.indexOf("<script"), "CSP phải đứng trước script đầu tiên");
  const build = fs.readFileSync(path.join(ROOT, "build.py"), "utf8");
  const scriptLine = build.split("\n").find(l => l.includes(`"script-src 'self' "`));
  assert.ok(scriptLine, "build_csp phải có dòng script-src");
  assert.ok(!/unsafe-(inline|eval)/.test(scriptLine));
  const host = fs.readFileSync(path.join(ROOT, "src/toroi/host.js"), "utf8");
  assert.ok(/^const TOROI_INIT_LOADER = '[^'\n]*';$/m.test(host), "host.js phải giữ hằng TOROI_INIT_LOADER cho build.py tính mã băm");
  assert.ok(!/<\/script>/i.test(host.replace(/<\\\/script>/g, "")), "host.js là script nội tuyến: không được viết </script> trần");
});

function v185StaffLateSandbox(t) {
  const sb = createSandbox();
  t.after(() => sb.__clearTimers());
  sb.saveCloudCfgToStorage({ apiKey: "AIzaSyTest", databaseURL: "https://test-default-rtdb.asia-southeast1.firebasedatabase.app", storeId: "HNI23" });
  sb.$eval(`
    window.__latePushes = [];
    window.firebase = { database: { ServerValue: { TIMESTAMP: 1 } } };
    fbDb = { ref(p) { return { set() { if (String(p).includes("/lateSubmits")) window.__latePushes.push(p); return Promise.resolve(); },
      push() { return { set() { window.__latePushes.push(p); return Promise.resolve(); } }; } }; } };
    cloudUser = { uid: "u-st", email: "700103@hni23.vn" };
    cloudServerRole = "staff"; cloudServerRoleChecked = true;
    cloudStaffPinnedSlot = 5;
    currentYear = 2026; currentMonth = 12; currentTab = "day-13";
    const m = ensureMonth();
    m.staff[5] = { name: "NV6", fullName: "NV6", erpCode: "", erpHashes: [computeErpTokenHash("700103")], bccs: "" };
    staffSelfEditCtx.erpCode = "700103";
  `);
  const day = () => sb.$eval(`(() => { const d = createEmptyDay(); d.vals.erp[5] = 3000000; d.staffDenoms[5][3] = 3; d.staffDenoms[5][4] = 0; d.staffDenoms[5][5] = 1; return d; })()`);
  return { sb, day, pushes: () => sb.$eval(`window.__latePushes.length`) };
}

test("V18.5 Số gửi sau khóa sổ: máy NV mất mốc đồng bộ, số giống hệt Cloud -> KHÔNG báo nhầm", (t) => {
  const { sb, day, pushes } = v185StaffLateSandbox(t);
  sb.__d = day();
  sb.$eval(`db["2026-12"].days[13] = JSON.parse(JSON.stringify(window.__d)); delete cloudLastSyncedMap["2026-12/day/13"];`);
  const remote = day(); remote.locked = true;
  // dayPublic tới trước daySlots: ô NV chưa biết số thật -> không được coi là "trống" rồi báo nhầm
  sb.applyRemoteDayPublicNode("2026-12", "13", { payload: JSON.stringify(sb.extractDayPublicForCloud(remote)), updatedAt: 5000 });
  sb.applyRemoteDaySlotProjectionNode("2026-12", "13", 5, { payload: JSON.stringify(sb.extractStaffSlotSlice(remote, 5)), updatedAt: 5001, slotMergedAt: 5001 });
  assert.equal(pushes(), 0);
});

test("V18.5 Số gửi sau khóa sổ: NV không sửa, chỉ QL sửa ô NV rồi khóa -> KHÔNG báo; NV sửa thật -> vẫn báo", (t) => {
  const { sb, day, pushes } = v185StaffLateSandbox(t);
  sb.__d = day();
  sb.$eval(`
    cloudLastSyncedMap["2026-12/day/13"] = JSON.stringify(extractDayForCloud(scrubDayForStaffRole(window.__d, 5)));
    db["2026-12"].days[13] = JSON.parse(JSON.stringify(window.__d));
    db["2026-12"].days[13].dayLog = [{ ts: 1, txt: "khác nhật ký" }];
  `);
  const remote = day(); remote.vals.erp[5] = 3200000; remote.locked = true;
  sb.applyRemoteDayNode("2026-12", "13", { payload: JSON.stringify(remote) });
  assert.equal(pushes(), 0, "QL sửa ô NV + khóa, máy NV không đổi gì -> không báo");

  const sb2 = v185StaffLateSandbox(t);
  sb2.sb.__d = sb2.day();
  sb2.sb.$eval(`
    cloudLastSyncedMap["2026-12/day/13"] = JSON.stringify(extractDayForCloud(scrubDayForStaffRole(window.__d, 5)));
    db["2026-12"].days[13] = JSON.parse(JSON.stringify(window.__d));
    db["2026-12"].days[13].staffDenoms[5][3] = 5; // NV kê thêm, chưa kịp gửi
  `);
  const remote2 = sb2.day(); remote2.locked = true;
  sb2.sb.applyRemoteDayNode("2026-12", "13", { payload: JSON.stringify(remote2) });
  assert.equal(sb2.pushes(), 1, "NV sửa thật mà ngày đã khóa -> vẫn báo QL");
});

test("V18.5 Máy QL: mục gửi sau khóa sổ có số giống hệt ngày đã khóa -> ẩn", () => {
  const sb = createSandbox();
  const d = sb.createEmptyDay();
  d.staffDenoms[5][3] = 3; d.staffDenoms[5][5] = 1; d.locked = true;
  sb.__d = d;
  sb.$eval(`currentYear = 2026; currentMonth = 12; ensureMonth(); db["2026-12"].days[13] = JSON.parse(JSON.stringify(window.__d));`);
  const it = { mk: "2026-12", dk: "13", slots: "6", payload: JSON.stringify(d) };
  assert.equal(sb.isLateSubmitSameAsLockedDay(it), true);
  const other = JSON.parse(JSON.stringify(d)); other.staffDenoms[5][3] = 4;
  assert.equal(sb.isLateSubmitSameAsLockedDay({ ...it, payload: JSON.stringify(other) }), false);
  sb.$eval(`db["2026-12"].days[13].locked = false;`);
  assert.equal(sb.isLateSubmitSameAsLockedDay(it), false, "Ngày chưa khóa -> giữ nguyên để QL xem");
  sb.__clearTimers();
});
