"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const { loadMainScriptSource } = require("./helpers/main-script.js");
const crypto = require("node:crypto");
const zlib = require("node:zlib");

const { readModuleDir, readCss, listCssFiles, listBodyHtmlFiles, readBodyHtml } = require("./helpers/src-files.js");
const ROOT = process.env.HNI23_ROOT || path.resolve(__dirname, "..");

function createStorageMock() {
  const m = new Map();
  return {
    getItem(k) { return m.has(String(k)) ? m.get(String(k)) : null; },
    setItem(k, v) { m.set(String(k), String(v)); },
    removeItem(k) { m.delete(String(k)); },
    clear() { m.clear(); },
    key(i) { return Array.from(m.keys())[i] ?? null; },
    get length() { return m.size; },
    _rawMap: m
  };
}

function createRichElMock(id, tagName) {
  const classes = new Set();
  const attrs = {};
  const style = {
    removeProperty(prop) { delete style[prop]; }
  };
  const listeners = new Map();
  let _innerHTML = "";
  let _textContent = null;
  const el = {
    id: id || "",
    tagName: String(tagName || "DIV").toUpperCase(),
    nodeType: 1,
    value: "",
    get textContent() { return _textContent !== null ? _textContent : _innerHTML.replace(/<[^>]*>/g, ""); },
    set textContent(v) { _textContent = String(v ?? ""); _innerHTML = _textContent; },
    get innerHTML() { return _innerHTML; },
    set innerHTML(v) { _innerHTML = String(v ?? ""); _textContent = null; },
    type: "text",
    checked: false,
    disabled: false,
    readOnly: false,
    title: "",
    isConnected: true,
    dataset: {},
    style,
    attributes: attrs,
    childNodes: [],
    children: [],
    parentNode: null,
    parentElement: null,
    classList: {
      add(...cs) { cs.forEach(c => { if (c) classes.add(c); }); },
      remove(...cs) { cs.forEach(c => classes.delete(c)); },
      toggle(c, force) {
        if (force === true) { classes.add(c); return true; }
        if (force === false) { classes.delete(c); return false; }
        if (classes.has(c)) { classes.delete(c); return false; }
        classes.add(c);
        return true;
      },
      contains(c) { return classes.has(c); }
    },
    setAttribute(k, v) {
      attrs[k] = String(v);
      if (k === "class") {
        classes.clear();
        String(v).split(/\s+/).filter(Boolean).forEach(c => classes.add(c));
      }
      if (k.startsWith("data-")) {
        const dk = k.slice(5).replace(/-([a-z])/g, (_, c) => c.toUpperCase());
        el.dataset[dk] = String(v);
      }
    },
    getAttribute(k) { return Object.prototype.hasOwnProperty.call(attrs, k) ? attrs[k] : null; },
    removeAttribute(k) { delete attrs[k]; },
    addEventListener(ev, fn) {
      if (!listeners.has(ev)) listeners.set(ev, []);
      listeners.get(ev).push(fn);
    },
    removeEventListener(ev, fn) {
      if (!listeners.has(ev)) return;
      listeners.set(ev, listeners.get(ev).filter(x => x !== fn));
    },
    dispatchEvent(evObj) {
      const list = listeners.get(evObj?.type) || [];
      list.forEach(fn => fn(evObj));
    },
    focus() {},
    blur() {},
    select() {},
    scrollIntoView() {},
    closest() { return null; },
    matches() { return false; },
    querySelector(sel) {
      if (sel === "small") {
        const m = _innerHTML.match(/<small>([\s\S]*?)<\/small>/i);
        if (m) return { textContent: m[1], remove() { _innerHTML = _innerHTML.replace(/<small>[\s\S]*?<\/small>/i, ""); } };
      }
      return null;
    },
    querySelectorAll() { return []; },
    appendChild(child) {
      if (child) {
        child.parentNode = el;
        child.parentElement = el;
        el.childNodes.push(child);
        if (child.nodeType === 1) el.children.push(child);
      }
      return child;
    },
    replaceChild(newChild, oldChild) {
      const idx = el.childNodes.indexOf(oldChild);
      if (idx >= 0) {
        el.childNodes[idx] = newChild;
        if (newChild) {
          newChild.parentNode = el;
          newChild.parentElement = el;
        }
      }
      return oldChild;
    },
    remove() {}
  };
  return el;
}

function loadAppSandbox() {
  const swTpl = fs.readFileSync(path.join(ROOT, "src/sw.template.js"), "utf8");
  let combined = loadMainScriptSource()
    .replace("@@SW_TEMPLATE_JSON@@", JSON.stringify(swTpl));

  combined = combined.replace(/\(async function (?:init|bootApp)\(\)\s*\{[\s\S]*?\}\)\(\);\s*$/, "");

  const els = new Map();
  const getEl = (id) => {
    if (!els.has(id)) els.set(id, createRichElMock(id));
    return els.get(id);
  };
  const bodyEl = createRichElMock("body", "BODY");
  const headEl = createRichElMock("head", "HEAD");
  const ls = createStorageMock();
  const ss = createStorageMock();
  const queryMap = new Map();

  const sandbox = {
    console,
    Math,
    Date,
    JSON,
    Array,
    Object,
    String,
    Number,
    Boolean,
    RegExp,
    Error,
    RangeError,
    TypeError,
    Set,
    Map,
    Promise,
    Uint8Array,
    Uint32Array,
    TextEncoder,
    TextDecoder,
    encodeURIComponent,
    decodeURIComponent,
    escape,
    unescape,
    parseInt,
    parseFloat,
    isNaN,
    isFinite,
    atob: (s) => Buffer.from(String(s), "base64").toString("binary"),
    btoa: (s) => Buffer.from(String(s), "binary").toString("base64"),
    crypto: crypto.webcrypto,
    setTimeout: () => 0,
    clearTimeout: () => {},
    setInterval: () => 0,
    clearInterval: () => {},
    requestAnimationFrame: (fn) => { if (typeof fn === "function") fn(); return 0; },
    alert: () => {},
    confirm: () => true,
    prompt: () => null,
    navigator: { onLine: true, userAgent: "node-test" },
    location: { protocol: "https:", origin: "https://example.test", pathname: "/", href: "https://example.test/", reload() {} },
    localStorage: ls,
    sessionStorage: ss,
    scrollX: 0,
    scrollY: 0,
    scrollTo() {},
    Blob: class MockBlob { constructor(parts, opts) { this.parts = parts; this.type = opts?.type || ""; } },
    URL: class MockURL extends URL {},
    document: {
      readyState: "complete",
      body: bodyEl,
      head: headEl,
      activeElement: null,
      getElementById: getEl,
      querySelector: (sel) => queryMap.get(sel) || null,
      querySelectorAll: () => [],
      createElement: (tag) => createRichElMock("", tag),
      addEventListener() {},
      dispatchEvent() {}
    },
    _queryMap: queryMap,
    _els: els,
    addEventListener() {},
    removeEventListener() {}
  };
  sandbox.window = sandbox;
  sandbox.self = sandbox;
  sandbox.globalThis = sandbox;

  vm.createContext(sandbox);
  vm.runInContext(combined, sandbox, { filename: "hni23-m3-bundle.js" });

  vm.runInContext(`
    var __realRenderTabs = renderTabs;
    var renderApp = function() {};
    var renderTabs = function() {};
    var updateAuthButtons = function() {};
    var updateCloudStatusUI = function() {};
    var showQuickToast = function() {};
    var alert = function() {};
    var uiAlert = function() { return Promise.resolve(); };
    window.alert = alert;
    window.uiAlert = uiAlert;
  `, sandbox);

  return sandbox;
}

const sb = loadAppSandbox();

// ==================== C5: Depositor XSS & Prototype Safety ====================

test("M3-C5-1: customDepositors sanitization blocks XSS payloads, prototype keys, and preset spoofing", () => {
  const ls = vm.runInContext("localStorage", sb);
  ls.removeItem("hni23_custom_depositors_v1");

  const tampered = [
    { id: "');alert(1);//", fullNameVN: "ATTACKER ONE", idNo: "001099000111" },
    { id: "\" onclick=\"alert(2)", fullNameVN: "ATTACKER TWO", idNo: "001099000222" },
    { id: "toan'", fullNameVN: "SPOOFED PRESET", idNo: "001099000333" },
    { id: "__proto__", fullNameVN: "PROTO POLLUTE", idNo: "001099000444" },
    { id: "constructor", fullNameVN: "CTOR POLLUTE", idNo: "001099000555" },
    { id: "toString", fullNameVN: "TOSTRING POLLUTE", idNo: "001099000666" },
    { id: "toan", fullNameVN: "LÊ NGỌC TOÁN", idNo: "001090000111", issuedDate: "01/01/2023" },
    { id: "toan", fullNameVN: "LÊ NGỌC TOÁN", idNo: "001090000222", issuedDate: "02/02/2024" }
  ];

  sb.saveCustomDepositors(tampered, true);
  const loaded = Array.from(sb.getCustomDepositors());
  assert.equal(loaded.length, 7, "Duplicate preset override 'toan' should collapse cleanly (last wins)");

  for (const item of loaded) {
    assert.match(item.id, /^[A-Za-z0-9_\-.:#]{1,64}$/);
    assert.ok(!["__proto__", "constructor", "prototype", "toString"].includes(item.id));
  }

  const spoofed = loaded.find(x => x.fullNameVN === "SPOOFED PRESET");
  assert.ok(spoofed && spoofed.id.startsWith("dep_") && spoofed.id !== "toan", "Tampered 'toan\\'' must never overwrite preset 'toan'");

  const map = sb.getAllDepositorsMap();
  assert.equal(map.toan.idNo, "001090000222");
  assert.equal(map.toan.isCustom, false);
  assert.equal(map.toan.hasSavedInfo, true);
  assert.equal(Object.prototype.hasOwnProperty.call(map, "constructor"), false);

  // Direct localStorage tampering must also be sanitized by getCustomDepositors()
  ls.setItem("hni23_custom_depositors_v1", JSON.stringify([{ id: "x');eval(1)//", fullNameVN: "RAW LS" }]));
  const loadedDirect = Array.from(sb.getCustomDepositors());
  assert.equal(loadedDirect.length, 1);
  assert.ok(loadedDirect[0].id.startsWith("dep_"));
  assert.ok(!loadedDirect[0].id.includes("'"));

  ls.removeItem("hni23_custom_depositors_v1");
});

test("M3-C5-2: renderDepositorManagerList uses data-dep-id (zero single-quoted onclick JS interpolation) and blocks prototype lookup", async () => {
  const ls = vm.runInContext("localStorage", sb);
  const m = sb.ensureMonth();
  const origKey = m.depositorKey;
  try {
    sb.saveCustomDepositors([
      { id: "dep_safe_1", fullNameVN: "NGUYỄN THU TRANG", idNo: "001195000888", issuedDate: "10/10/2024", phone: "0981112222" },
      { id: "bad');alert(9)//", fullNameVN: "BAD PAYLOAD", idNo: "001195000999" }
    ], true);

    // Prototype lookup defense on m.depositorKey
    m.depositorKey = "constructor";
    assert.equal(sb.getSelectedDepositor().id, "toan");
    m.depositorKey = "toString";
    assert.equal(sb.getSelectedDepositor().id, "toan");

    // updDepositor rejects prototype keys
    sb.updDepositor("constructor");
    assert.equal(m.depositorKey, "toan");
    sb.updDepositor("dep_safe_1");
    assert.equal(m.depositorKey, "dep_safe_1");

    // sanitizeAndValidateDb resets tampered depositorKey
    const cleanedDb = sb.sanitizeAndValidateDb({
      "2026-12": { depositorKey: "x');alert(1)//", staff: m.staff, days: {} },
      "2026-11": { depositorKey: "constructor", staff: m.staff, days: {} },
      "2026-10": { depositorKey: "dep_safe_1", staff: m.staff, days: {} }
    });
    assert.equal(cleanedDb["2026-12"].depositorKey, "toan");
    assert.equal(cleanedDb["2026-11"].depositorKey, "toan");
    assert.equal(cleanedDb["2026-10"].depositorKey, "dep_safe_1");

    // Render HTML check
    sb.renderDepositorManagerList();
    const boxHtml = sb.document.getElementById("depositorListBox").innerHTML;
    assert.ok(boxHtml.includes('data-dep-id="dep_safe_1"'));
    assert.ok(boxHtml.includes("editCustomDepositor(this.dataset.depId)"));
    assert.ok(boxHtml.includes("deleteCustomDepositor(this.dataset.depId)"));
    assert.ok(boxHtml.includes("updDepositor(this.dataset.depId)"));
    assert.equal(/data-act-click="[^"]*(?:editCustomDepositor|deleteCustomDepositor|updDepositor)\s*\(\s*'/.test(boxHtml), false);
    assert.equal(boxHtml.includes("alert("), false);

    // editCustomDepositor rejects prototype key cleanly without throwing
    sb.editCustomDepositor("constructor");
    sb.editCustomDepositor("dep_safe_1");
    assert.equal(sb.document.getElementById("depEditId").value, "dep_safe_1");
  } finally {
    m.depositorKey = origKey;
    ls.removeItem("hni23_custom_depositors_v1");
  }
});

// ==================== S2-#6: Password Modal Labels ====================

test("M3-PW-1: #pwModal and #staffPwModal labels match PW_MIN_LEN = 6 in source and built HTML", () => {
  const pwMinLen = vm.runInContext("PW_MIN_LEN", sb);
  assert.equal(pwMinLen, 6);

  const bodyHtml = readBodyHtml(ROOT);
  assert.equal(bodyHtml.includes("tối thiểu 4 ký tự"), false, "body.html must not contain stale 'tối thiểu 4 ký tự'");
  assert.match(bodyHtml, /<label [^>]*id="pwNewLabel">Mật khẩu mới \(tối thiểu 6 ký tự\):<\/label>/);
  const staffModalChunk = bodyHtml.slice(bodyHtml.indexOf('id="staffPwModal"'), bodyHtml.indexOf('id="resetMonthPwModal"'));
  assert.match(staffModalChunk, /Mật khẩu mới \(tối thiểu 6 ký tự\):/);

  const builtHtmlPath = process.env.HNI23_BUILD_HTML;
  if (builtHtmlPath && fs.existsSync(builtHtmlPath)) {
    const builtHtml = fs.readFileSync(builtHtmlPath, "utf8");
    assert.equal(builtHtml.includes("tối thiểu 4 ký tự"), false, "Built index.html must not contain stale 'tối thiểu 4 ký tự'");
    assert.match(builtHtml, /<label [^>]*id="pwNewLabel">Mật khẩu mới \(tối thiểu 6 ký tự\):<\/label>/);
  }
});

// ==================== S2-#7: Clamping, Bounds & Math Hardening ====================

test("M3-CLAMP-1: parseDenomQtyInput and updStaffDenom clamp floats, scientific notation, negatives, overflow, and out-of-range indices", () => {
  const cases = [
    [100000, 99999, true],
    [1e6, 99999, true],
    [1e21, 99999, true],
    ["1e+21", 99999, true],
    ["1e7", 99999, true],
    [1e-7, 0, false],
    ["1e-7", 0, false],
    [-5, 0, true],
    ["-12", 0, true],
    ["−3", 0, true],
    ["10.5", 10, false],
    ["10,5", 10, false],
    [10.1234, 10, false],
    ["10.1234", 10, false],
    ["12.345", 12345, false],
    ["1.000", 1000, false],
    [NaN, 0, true],
    [Infinity, 0, true],
    [-Infinity, 0, true],
    ["abc", 0, false],
    ["", 0, false]
  ];
  for (const [input, expQty, expWarn] of cases) {
    const res = sb.parseDenomQtyInput(input);
    assert.equal(res.qty, expQty, `parseDenomQtyInput(${JSON.stringify(input)}) qty`);
    assert.equal(res.warned, expWarn, `parseDenomQtyInput(${JSON.stringify(input)}) warned`);
  }

  const m = sb.ensureMonth();
  const savedDay = JSON.stringify(m.days[1] || null);
  try {
    vm.runInContext(`cloudUser = null; cloudServerRole = null;`, sb);
    m.days[1] = sb.createEmptyDay();

    const inpEl = createRichElMock("", "INPUT");
    inpEl.value = "abc";
    sb._queryMap.set('[data-fid="sd-1-0-0"]', inpEl);

    // Invalid paste resolving to 0 when stored is 0 resets DOM element value back to "0"
    sb.updStaffDenom(1, 0, 0, "abc");
    assert.equal(m.days[1].staffDenoms[0][0], 0);
    assert.equal(inpEl.value, "0");

    sb.updStaffDenom(1, 0, 0, 1e21);
    assert.equal(m.days[1].staffDenoms[0][0], 99999);
    sb.updStaffDenom(1, 0, 1, 10.1234);
    assert.equal(m.days[1].staffDenoms[0][1], 10);
    sb.updStaffDenom(1, 0, 2, -9);
    assert.equal(m.days[1].staffDenoms[0][2], 0);

    // Out-of-bounds indices safely no-op without throwing
    sb.updStaffDenom(0, 0, 0, 5);
    sb.updStaffDenom(32, 0, 0, 5);
    sb.updStaffDenom(1, -1, 0, 5);
    sb.updStaffDenom(1, 9, 0, 5);
    sb.updStaffDenom(1, 0, 9, 5);
  } finally {
    sb._queryMap.delete('[data-fid="sd-1-0-0"]');
    m.days[1] = savedDay !== "null" ? JSON.parse(savedDay) : sb.createEmptyDay();
  }
});

test("M3-CLAMP-2: updSplit, updMergeSplit, updVal, updDebtOverride, updDayMeta, updMonthCfgMoney, and parseCalcDisplayToRaw enforce safe bounds", async () => {
  const m = sb.ensureMonth();
  const savedDay = JSON.stringify(m.days[2] || null);
  const origPrevErp = m.prevERP;
  try {
    vm.runInContext(`cloudUser = null; cloudServerRole = null; monthSettingsUnlocked = true;`, sb);
    m.days[2] = sb.createEmptyDay();
    m.days[2].staffDenoms[0] = [10, 5, 0, 0, 0, 0, 0, 0, 0];

    sb.updSplit(2, "bm", 0, 1e21);
    assert.equal(m.days[2].splitBM[0], 99999);
    sb.updSplit(2, "dv", 1, -50);
    assert.equal(m.days[2].splitDV[1], 0);
    sb.updSplit(2, "bad", 0, 10); // ignored cleanly

    sb.updMergeSplit("bm", 0, 100000);
    assert.equal(m.mergeSplitBM[0], 99999);
    sb.updMergeSplit("dv", 0, 10.9);
    assert.equal(m.mergeSplitDV[0], 10);
    sb.updMergeSplit("bm", 99, 5); // ignored cleanly

    // Direct el === null mutations clamp Infinity / 1e15 / NaN via clampMoneyInt
    await sb.updVal(2, "bank", 0, Infinity, null);
    assert.equal(m.days[2].vals.bank[0], 0);
    await sb.updVal(2, "bank", 0, 1e15, null);
    assert.equal(m.days[2].vals.bank[0], 1000000000000);
    await sb.updVal(2, "bank", 0, -1e15, null);
    assert.equal(m.days[2].vals.bank[0], -1000000000000);

    sb.updDebtOverride(2, "n1_erp", Infinity, null);
    assert.equal(m.days[2].debtOverride.n1_erp, 0);
    sb.updDebtOverride(2, "n1_erp", 1e15, null);
    assert.equal(m.days[2].debtOverride.n1_erp, 1000000000000);

    sb.updDayMeta(2, "nopN1_ERP", 1e15, null);
    assert.equal(m.days[2].nopN1_ERP, 1000000000000);

    sb.updMonthCfgMoney("prevERP", Infinity, null);
    assert.equal(m.prevERP, 0);
    sb.updMonthCfgMoney("prevERP", 1e15, null);
    assert.equal(m.prevERP, 1000000000000);

    // parseCalcDisplayToRaw Unicode currency & clamp
    assert.equal(sb.parseCalcDisplayToRaw("50.000đ"), 50000);
    assert.equal(sb.parseCalcDisplayToRaw("50.000 vnđ"), 50000);
    assert.equal(sb.parseCalcDisplayToRaw("50.000 đ"), 50000);
    assert.equal(sb.parseCalcDisplayToRaw("1e20"), 1000000000000);

    // evalMoneyExpression edge cases
    const fw = sb.evalMoneyExpression("１２３k", 0);
    assert.equal(fw.ok, true);
    assert.equal(fw.value, 123000);

    const bankFmt = sb.evalMoneyExpression("5.000.000,00", 0);
    assert.equal(bankFmt.ok, true);
    assert.equal(bankFmt.value, 5000000);

    const tabPaste = sb.evalMoneyExpression("1000\t2000", 500);
    assert.equal(tabPaste.ok, false);
    assert.equal(tabPaste.value, 500);

    const over99b = sb.evalMoneyExpression("100000000000", 500);
    assert.equal(over99b.ok, false);
    assert.equal(over99b.value, 500);
  } finally {
    m.days[2] = savedDay !== "null" ? JSON.parse(savedDay) : sb.createEmptyDay();
    m.prevERP = origPrevErp;
    m.mergeSplitBM = null;
    m.mergeSplitDV = null;
    vm.runInContext(`monthSettingsUnlocked = false;`, sb);
  }
});

test("M3-MATH-1: evalSafeArithmetic handles precedence, rejects malformed/overflow/deeply-nested inputs without RangeError", () => {
  assert.equal(sb.evalSafeArithmetic("((10 + 20) * 3 - 15) / 3"), 25);
  assert.equal(sb.evalSafeArithmetic("--500"), 500);
  assert.equal(sb.evalSafeArithmetic("100/3"), 33);
  assert.ok(Number.isNaN(sb.evalSafeArithmetic("1..2")));
  assert.ok(Number.isNaN(sb.evalSafeArithmetic("(1+2")));
  assert.ok(Number.isNaN(sb.evalSafeArithmetic("1/(2-2)")));
  assert.ok(Number.isNaN(sb.evalSafeArithmetic("Math.max(1,2)")));
  assert.ok(Number.isNaN(sb.evalSafeArithmetic("9".repeat(400))));
  assert.ok(Number.isNaN(sb.evalSafeArithmetic("(".repeat(5000) + "1" + ")".repeat(5000))));
  assert.ok(Number.isNaN(sb.evalSafeArithmetic("-".repeat(5000) + "1")));
  assert.ok(Number.isNaN(sb.evalSafeArithmetic("(".repeat(80) + "1" + ")".repeat(80))));

  const r1 = sb.normalizeCalcExpr("2tr5 + 35,5k", 0);
  assert.equal(r1.invalidReason, "");
  assert.equal(sb.evalSafeArithmetic(r1.expr), 2535500);

  const r2 = sb.normalizeCalcExpr("100+", 0);
  assert.notEqual(r2.invalidReason, "");
});

test("M3-MATH-2: optimalSplit, autoSplit immutability, and calcDay calendar/debt-chain/malformed split edge cases", () => {
  const denoms = Array.from(vm.runInContext("DENOMS", sb));
  const sum = (arr) => Array.from(arr).reduce((s, c, i) => s + c * denoms[i], 0);

  assert.deepEqual(Array.from(sb.optimalSplit([1, 1, 1, 1, 1, 1, 1, 1, 1], -5000)), Array(9).fill(0));
  assert.deepEqual(Array.from(sb.optimalSplit([Infinity, 0, 0, 0, 0, 0, 0, 0, 0], Infinity)), Array(9).fill(0));
  assert.deepEqual(Array.from(sb.optimalSplit([2, 1], 999999999)), [2, 1, 0, 0, 0, 0, 0, 0, 0]);
  assert.equal(sum(sb.optimalSplit([0, 1, 0, 1, 4, 0, 0, 0, 0], 80000)), 80000);

  // autoSplit cache must return fresh clones
  const a1 = sb.autoSplit([1, 3, 0, 0, 0, 0, 0, 0, 0], 600000);
  a1[1] = 99;
  const a2 = sb.autoSplit([1, 3, 0, 0, 0, 0, 0, 0, 0], 600000);
  assert.equal(a2[1], 3);

  // Leap-year and month-day validation
  const feb29_2024 = sb.getDayMeta(29, { m: sb.ensureMonth(), year: 2024, month: 2 });
  const feb29_2026 = sb.getDayMeta(29, { m: sb.ensureMonth(), year: 2026, month: 2 });
  const apr31_2026 = sb.getDayMeta(31, { m: sb.ensureMonth(), year: 2026, month: 4 });
  assert.equal(feb29_2024.valid, true);
  assert.equal(feb29_2026.valid, false);
  assert.equal(apr31_2026.valid, false);

  // Off-day rolling N-1 / N-2 chain & malformed splitBM length 10
  const ctxM = {
    defaultSatSubmit: "Không",
    prevERP: 100000,
    prevDV: 50000,
    holidays: [9], // 2026-08-08 is Saturday, 2026-08-09 is Sunday/Holiday, 2026-08-10 is Monday
    staff: Array.from({ length: 9 }, (_, i) => ({ name: "NV" + (i + 1) })),
    days: {}
  };
  for (let i = 1; i <= 31; i++) ctxM.days[i] = sb.createEmptyDay();
  ctxM.days[7].vals.erp[0] = 400000; // Friday
  ctxM.days[7].vals.dv098[0] = 200000;
  ctxM.days[8].vals.erp[0] = 300000; // Saturday (satSubmit = Không -> isOff = true)
  ctxM.days[8].vals.dv098[0] = 100000;
  ctxM.days[8].splitBM = [1, 0, 0, 0, 0, 0, 0, 0, 0, 99]; // malformed len 10

  const cSat = sb.calcDay(8, { m: ctxM, year: 2026, month: 8 });
  assert.equal(Number.isNaN(cSat.sumSplitBM), false, "Malformed splitBM len 10 must not yield NaN");
  assert.equal(cSat.meta.isOff, true);
  assert.equal(cSat.n1_erp, 400000);
  assert.equal(cSat.n2_erp, 0);

  const cSun = sb.calcDay(9, { m: ctxM, year: 2026, month: 8 });
  assert.equal(cSun.meta.isOff, true);
  assert.equal(cSun.n1_erp, 300000);
  assert.equal(cSun.n2_erp, 400000);

  // Explicit debtOverride = 0 overrides auto debt
  ctxM.days[9].debtOverride.n2_erp = 0;
  const cSunOv = sb.calcDay(9, { m: ctxM, year: 2026, month: 8 });
  assert.equal(cSunOv.n2_erp, 0);

  // Working day resets auto N-1 / N-2
  const cMon = sb.calcDay(10, { m: ctxM, year: 2026, month: 8 });
  assert.equal(cMon.meta.isOff, false);
  assert.equal(cMon.n1_erp, 0);
  assert.equal(cMon.n2_erp, 0);
});

// ==================== U1-U4 CSS & DOM Rendering Contracts ====================

test("V13.5: mọi emoji mở đầu nhãn nút FAB nhân viên đều có biểu tượng SVG (ui-ico)", () => {
  const polish = fs.readFileSync(path.join(__dirname, "..", "src", "js", "09-ui-polish.js"), "utf8");
  const views = readModuleDir(ROOT, "render-views");
  const reSrc = polish.match(/var RE = \/\(([^)]*)\)/);
  assert.ok(reSrc, "icon RE not found");
  const mapped = new Set(reSrc[1].split("|"));
  const body = views.slice(views.indexOf("function renderStaffConfirmFabInner"), views.indexOf("function guessShiftByTime"));
  const leads = [...body.matchAll(/setHtml\(fab, [^;]*?`(\p{Extended_Pictographic})/gu)].map(m => m[1]);
  assert.ok(leads.includes("🚨"), "expected 🚨 label in staff FAB");
  for (const e of leads) assert.ok(mapped.has(e), "FAB emoji without SVG icon: " + e);
});

test("M3-UI-CSS-1 (U1): CSS resets .ui-ico color to inherit on FABs, buttons, active tabs/modes, and banners", () => {
  const baseCss = readCss(ROOT, "base");
  const viewsJs = readModuleDir(ROOT, "render-views");

  for (const sel of [
    ".staff-confirm-fab .ui-ico",
    ".mgr-receipt-fab .ui-ico",
    ".btn-dark .ui-ico",
    ".btn-green .ui-ico",
    ".btn-blue .ui-ico",
    ".btn-red .ui-ico",
    ".btn-amber .ui-ico",
    ".btn-purple .ui-ico",
    ".ho-mode-btn.active-ca1 .ui-ico",
    ".clear-tab-btn.active .ui-ico",
    ".cloud-tab-btn.active .ui-ico",
    ".ms-cat-btn.active .ui-ico",
    ".shared-pull-btn.has-new .ui-ico",
    ".hd098-blink .ui-ico",
    "#btnLockNow .ui-ico",
    ".act-as-banner .ui-ico",
    ".preview-staff-banner .ui-ico",
    ".day-pill.active .ui-ico",
    ".cal-cell.active .ui-ico"
  ]) {
    assert.ok(baseCss.includes(sel), `Expected ${sel} in base/ color: inherit rule`);
  }
  assert.match(baseCss, /\.staff-confirm-fab\s*\{[^}]*background:\s*#15803d/);
  assert.equal(viewsJs.includes('"#d97706"'), false, "Armed manager receipt button must use high-contrast #b45309");
  assert.ok(viewsJs.includes('"#b45309"'));
});

test("M3-UI-CSS-2 (U2/U3): #lateSubmitChip stacking, bottom padding, dropdown hiding, desktop header wrap, and mobile chip stacking rules", () => {
  const baseCss = readCss(ROOT, "base");
  const v751Css = fs.readFileSync(path.join(ROOT, "src/css/features.css"), "utf8");

  assert.match(v751Css, /body\.has-fab #lateSubmitChip\{[^}]*bottom:calc\(86px/);
  assert.match(v751Css, /@media \(max-width: 640px\)[\s\S]*body\.has-fab #lateSubmitChip\{[^}]*bottom:calc\(80px/);
  assert.match(v751Css, /body\.has-back-btn #mgrSessionChip\{[^}]*bottom:calc\(64px/);
  assert.match(v751Css, /body\.has-back-btn:has\(#lateSubmitChip\) #mgrSessionChip\{[^}]*bottom:calc\(126px/);
  assert.match(v751Css, /body\.has-fab:has\(\.fab-compact:is\(:hover,\s*:focus-visible,\s*\.is-open(?:,\s*\.is-expanded)?\)\)\s*#lateSubmitChip\s*\{[^}]*bottom:calc\(84px/);

  assert.ok(baseCss.includes("body:has(#lateSubmitChip) main#app { padding-bottom: 84px; }"));
  assert.ok(baseCss.includes("body.has-fab:has(#lateSubmitChip) main#app { padding-bottom: 148px; }"));
  assert.ok(baseCss.includes("body:has(.nav-dropdown-menu.open) #lateSubmitChip"));
  assert.ok(baseCss.includes("body:has(.day-action-menu.open) #mgrSessionChip"));
  assert.match(baseCss, /\.nav-right-cluster\s*\{[^}]*flex-wrap:\s*wrap(?:(?:\s*!important)?)?/);
  assert.ok(baseCss.includes("@media (min-width: 641px) and (max-width: 1280px)"));
  assert.ok(baseCss.includes("@media (min-width: 641px) and (max-width: 1400px)"));
  assert.ok(baseCss.includes("body.has-back-btn header.nav-header"));
});

test("M3-UI-CSS-3 (U4): <=860px horizontal .tabs-bar, .day-inline-dropzone nowrap, scrollable login gate, and .dep-form-grid", () => {
  const baseCss = readCss(ROOT, "base");
  const v64Css = fs.readFileSync(path.join(ROOT, "src/css/theme.css"), "utf8");
  const v751Css = fs.readFileSync(path.join(ROOT, "src/css/features.css"), "utf8");
  const bodyHtml = readBodyHtml(ROOT);

  assert.equal(baseCss.includes("repeat(16, minmax(0, 1fr))"), false);
  assert.match(baseCss, /@media \(max-width: 860px\)\s*\{\s*\.tabs-bar\s*\{[^}]*display:\s*flex(?:(?:\s*!important)?)?[^}]*overflow-x:\s*auto(?:(?:\s*!important)?)?/);
  assert.ok(v64Css.includes("@media screen and (min-width: 861px)"));
  assert.match(baseCss, /\.upload-bar \.day-inline-dropzone > span\s*\{\s*white-space:\s*nowrap;\s*\}/);
  assert.match(baseCss, /#cloudLoginGate\s*\{[^}]*overflow-y:\s*auto/);
  assert.match(baseCss, /#lockScreen\s*\{[^}]*overflow-y:\s*auto/);
  assert.ok(bodyHtml.includes('class="dep-form-grid"'));
  assert.match(v751Css, /\.dep-form-grid\s*\{[^}]*grid-template-columns:\s*1fr 1fr/);
});

test("M3-UI-CSS-4: <=640px .nav-right-cluster uses minmax(0,1fr), .nav-tool-btn wraps, #btnCloudSync truncates, and <=374px 3-row stack beats has-back-btn", () => {
  const baseCss = readCss(ROOT, "base");
  const v64Css = fs.readFileSync(path.join(ROOT, "src/css/theme.css"), "utf8");

  // 1. Mobile <=640px .nav-right-cluster MUST use minmax(0, 1fr) and constrain children
  const idx640Hdr = baseCss.indexOf("/* Điện thoại: xếp dọc gọn, nút chia lưới 2 cột đều nhau */");
  assert.ok(idx640Hdr >= 0);
  const block640Hdr = baseCss.slice(idx640Hdr, idx640Hdr + 1600);
  assert.equal(/grid-template-columns:\s*1fr\s+1fr\s*;/.test(block640Hdr), false, "<=640px .nav-right-cluster must not use bare '1fr 1fr'");
  assert.match(
    block640Hdr,
    /header\.nav-header\s+\.nav-right-cluster\s*\{[^}]*grid-template-columns:\s*minmax\(0,\s*1fr\)\s+minmax\(0,\s*1fr\)/
  );
  assert.match(block640Hdr, /header\.nav-header\s+\.nav-right-cluster\s*>\s*\*\s*\{[^}]*min-width:\s*0/);
  assert.match(block640Hdr, /header\.nav-header\s+\.nav-right-cluster\s+\.nav-tool-btn\s*\{[^}]*height:\s*auto(?:(?:\s*!important)?)?[^}]*min-height:\s*42px(?:(?:\s*!important)?)?[^}]*white-space:\s*normal/);
  assert.match(block640Hdr, /header\.nav-header\s+#btnCloudSync\s*\{[^}]*padding:\s*4px\s+8px(?:(?:\s*!important)?)?/);
  assert.match(block640Hdr, /header\.nav-header\s+#btnCloudSync\s+\.cloud-chip-txt\s*\{[^}]*min-width:\s*0[^}]*overflow:\s*hidden/);

  // theme.css <=640px overrides must stay synchronized (no fixed height: 42px !important clobbering wrapped buttons)
  const v64_640Start = v64Css.indexOf("@media (max-width: 640px)");
  const v64_374Start = v64Css.indexOf("@media (max-width: 374px)");
  assert.ok(v64_640Start >= 0 && v64_374Start > v64_640Start, "theme.css must declare @media (max-width: 374px)");
  const v64_640 = v64Css.slice(v64_640Start, v64_374Start);
  assert.match(v64_640, /html body header\.nav-header \.nav-right-cluster\s*\{[^}]*grid-template-columns:\s*minmax\(0,\s*1fr\)\s+minmax\(0,\s*1fr\)/);
  assert.match(v64_640, /html body header\.nav-header \.nav-right-cluster \.nav-tool-btn\s*\{[^}]*height:\s*auto(?:(?:\s*!important)?)?[^}]*min-height:\s*42px(?:(?:\s*!important)?)?[^}]*white-space:\s*normal/);

  // 2. Desktop/tablet 1280px & 1400px header rules scoped to min-width: 641px so they do not bleed into <=640px
  const backHdrRuleRe = /@media\s*([^{]+)\{\s*body\.has-back-btn\s+header\.nav-header\s*\{/;
  const mBackRule = baseCss.match(backHdrRuleRe);
  assert.ok(mBackRule, "Expected body.has-back-btn header.nav-header media rule in base/");
  assert.match(mBackRule[1], /\(\s*min-width:\s*641px\s*\)/);

  // 3. <=374px vertical 3-row stack exists in both base/ and theme.css
  const base374 = baseCss.slice(baseCss.indexOf("@media (max-width: 374px)"));
  assert.match(base374, /header\.nav-header\s*\{[^}]*grid-template-areas:\s*"logo"\s+"date"\s+"actions"/s);
  const v64_374 = v64Css.slice(v64_374Start, v64_374Start + 700);
  assert.match(v64_374, /grid-template-areas:\s*"logo"\s+"date"\s+"actions"/s);
  assert.match(v64_374, /justify-self:\s*center(?:(?:\s*!important)?)?/);
});

test("M3-UI-CSS-5: FAB hover/focus/open chip lifting, non-FAB bottom padding, contrast >=4.5:1, and screen >=12px font floor", () => {
  const baseCss = readCss(ROOT, "base");
  const v64Css = fs.readFileSync(path.join(ROOT, "src/css/theme.css"), "utf8");
  const v751Css = fs.readFileSync(path.join(ROOT, "src/css/features.css"), "utf8");
  const viewsJs = readModuleDir(ROOT, "render-views");

  // 1. .fab-compact:hover / :focus-visible / .is-open lifting in features.css guarded by body.has-fab and no :where()
  const tabletBlock = v751Css.slice(
    v751Css.indexOf("@media (min-width: 641px) and (max-width: 860px)"),
    v751Css.indexOf("@media (max-width: 640px)")
  );
  const mobileBlock = v751Css.slice(
    v751Css.indexOf("@media (max-width: 640px)"),
    v751Css.indexOf("@media print { #mgrSessionChip")
  );
  assert.equal(mobileBlock.includes(":where("), false, "Do not use :where() in FAB lifting rules");
  assert.equal(tabletBlock.includes(":where("), false, "Do not use :where() in tablet FAB lifting rule");

  assert.match(tabletBlock, /body\.has-fab:has\(\.fab-compact:is\(:hover,\s*:focus-visible,\s*\.is-open(?:,\s*\.is-expanded)?\)\)\s*#mgrSessionChip/);
  for (const targetSel of ["#btnHdrBack", "#lateSubmitChip", "#mgrSessionChip"]) {
    assert.equal(
      new RegExp(`body\\.has-fab(?:\\.has-back-btn)?(?::has\\(#lateSubmitChip\\))?:has\\(\\.fab-compact:is\\([^)]*:hover[^)]*:focus-visible[^)]*\\.is-open[^)]*\\)\\)[^{]*${targetSel}`).test(mobileBlock),
      true,
      `Mobile <=640px must guard and lift ${targetSel} across :hover, :focus-visible, and .is-open`
    );
  }
  assert.match(mobileBlock, /body\.has-fab\.has-back-btn:has\(\.fab-compact:is\([^)]+\)\)\s*#lateSubmitChip\s*\{[^}]*max-width:\s*calc\(100vw - 128px\)/);

  // 2. Non-FAB main#app bottom padding on desktop (>640px) & mobile (<=640px)
  assert.ok(baseCss.includes("body:has(#mgrSessionChip) main#app { padding-bottom: 84px; }"));
  assert.ok(baseCss.includes("body.has-fab:has(#mgrSessionChip) main#app { padding-bottom: 168px; }"));
  const baseMobileStart = baseCss.indexOf(".fab-compact { right: 12px; bottom: 12px; }");
  const baseMobileBlock = baseCss.slice(baseMobileStart, baseMobileStart + 650);
  assert.match(baseMobileBlock, /body\.has-back-btn:has\(#mgrSessionChip\)\s+main#app/);
  assert.match(baseMobileBlock, /body\.has-back-btn:has\(#mgrSessionChip\):has\(#lateSubmitChip\)\s+main#app[\s\S]*padding-bottom:\s*184px/);

  // 3. Contrast fixes (>=4.5:1) & screen interactive >=12px font floor
  const hoToggleChunk = baseCss.slice(baseCss.indexOf(".ho-chip-toggle button {"), baseCss.indexOf(".ho-empty-warn"));
  assert.equal(hoToggleChunk.includes("#d97706"), false);
  assert.match(hoToggleChunk, /\.ho-chip-toggle button\.sel-ca1\s*\{[^}]*background:\s*#b45309/s);
  assert.match(hoToggleChunk, /font-size:\s*12px/);

  const sharedPullChunk = baseCss.slice(baseCss.indexOf(".shared-pull-btn {"), baseCss.indexOf(".shared-pull-stale"));
  assert.equal(/\.shared-pull-btn\.has-new\s*\{[^}]*#059669/.test(sharedPullChunk), false);
  assert.match(sharedPullChunk, /\.shared-pull-btn\.has-new\s*\{[^}]*background:\s*#047857/);

  assert.match(v64Css, /\.chk-todo-btn\.has-todo b\s*\{[^}]*background:\s*#c2410c;[^}]*font-size:\s*12px/);
  assert.match(baseCss, /\.ck-txdup-box button\s*\{[^}]*background:\s*#c2410c/);
  assert.match(baseCss, /\.act-as-banner\s*\{[^}]*linear-gradient\(90deg,\s*#9a3412,\s*#c2410c\)/);
  assert.match(baseCss, /\.ccq-dv-badge\.is-applied \.ccq-chk-box\s*\{[^}]*background:\s*#15803d/);
  // V22.4: kiểu nội tuyến chuyển sang lớp tiện ích src/css/utilities.css
  const utilCss = fs.readFileSync(path.join(ROOT, "src/css/utilities.css"), "utf8");
  assert.equal((viewsJs + utilCss).includes("background:#f1f5f9; color:#64748b"), false);
  assert.ok((viewsJs + utilCss).includes("background:#f1f5f9; color:#475569"));
  assert.match(v751Css, /\.ck-excl-btn\s*\{[^}]*font-size:\s*12px(?:(?:\s*!important)?)?/);
  assert.match(v751Css, /\.ck-excl-act-btn\s*\{[^}]*font-size:\s*12px/);
  assert.match(v751Css, /\.staff-acct-badge\s*\{[^}]*font-size:\s*12px/);
});

test("M3-RENDER-1 & M3-RENDER-2: FAB states, has-back-btn toggle, renderDay DOM IDs, staff isolation, and layoutSec2Grid", () => {
  vm.runInContext("currentYear = 2026; currentMonth = 12", sb); // mở đúng tháng của bài trước khi lấy dữ liệu tháng
  const m = sb.ensureMonth();
  const savedDay = JSON.stringify(m.days[6] || null);
  try {
    vm.runInContext(`
      currentYear = 2026; currentMonth = 12; currentTab = "day-6";
      cloudUser = { uid: "u_mgr", email: "ql@hni23.vn" };
      cloudServerRole = "manager";
      cloudStaffPinnedSlot = null;
      managerPreviewStaffMode = false;
      managerActAsStaffSlot = -1;
      tabHistory = ["audit"];
    `, sb);

    sb.__realRenderTabs();
    assert.equal(sb.document.body.classList.contains("has-back-btn"), true);
    vm.runInContext(`tabHistory = [];`, sb);
    sb.__realRenderTabs();
    assert.equal(sb.document.body.classList.contains("has-back-btn"), false);

    m.days[6] = sb.createEmptyDay();
    m.staff[0].name = "Phương";
    m.days[6].vals.erp[0] = 4500000;
    m.days[6].staffDenoms[0] = [9, 0, 0, 0, 0, 0, 0, 0, 0];

    // Manager FAB + compactFab
    sb.renderMgrReceiptFab();
    sb.updateFabBodyPadding();
    const mgrFab = sb.document.getElementById("mgrReceiptFab");
    assert.ok(mgrFab.innerHTML.includes("fab-ico"));
    assert.ok(mgrFab.innerHTML.includes("fab-body"));
    assert.ok(mgrFab.getAttribute("aria-label"));
    assert.equal(sb.document.body.classList.contains("has-fab"), true);

    // Day HTML preserves required IDs and clamps corrupted denom input / escapes satSubmit
    m.defaultSatSubmit = 'Có<script>';
    m.days[6].staffDenoms[0][1] = '12" onclick="alert(1)';
    const dayHtml = sb.renderDay(6);
    for (const id of ["dayUploadBar", "sec1-card", "sec1-table", "sec2-card", "sec3-card", "sec4-card", "print-zone", "selDepositor"]) {
      assert.ok(dayHtml.includes(`id="${id}"`), `renderDay must render #${id}`);
    }
    assert.equal(dayHtml.includes('value="12" onclick="alert(1)"'), false);
    const satHtml = sb.renderDay(5); // 2026-12-05 is Saturday
    assert.equal(satHtml.includes("(Có<script>)"), false);
    assert.ok(satHtml.includes("Có&lt;script&gt;"));

    // buildStaffPrivateDayView strips colleague secrets while preserving claimed card pool adjustment
    const rawDay = sb.createEmptyDay();
    rawDay.vals.erp[0] = 1000000;
    rawDay.vals.erp[1] = 2000000;
    rawDay.staffNotes[1] = "Secret colleague note";
    rawDay.note = "Manager private note";
    rawDay.hd098 = { total: 500000, rows: [] };
    rawDay.cardItems = [{ id: "c1", key: "vnpay", staffIdx: 1, amount: 300000, detail: "T" }];
    rawDay.cardClaims[0] = [{ id: "c1", from: 1, ts: 100 }];
    const priv = sb.buildStaffPrivateDayView(rawDay, 0);
    assert.equal(priv.vals.erp[0], 1000000);
    assert.equal(priv.vals.erp[1], 0);
    assert.equal(priv.staffNotes[1], "");
    assert.equal(priv.note, "");
    assert.equal(priv.hd098, null);
    assert.equal(priv.cardPool.length, 1);

    // Staff role isolation on audit/merge/summary & FAB states (and .is-open cleared when FAB hidden)
    mgrFab.classList.add("is-open");
    vm.runInContext(`cloudServerRole = "staff"; cloudStaffPinnedSlot = 0;`, sb);
    sb.renderMgrReceiptFab();
    assert.equal(mgrFab.style.display, "none");
    assert.equal(mgrFab.classList.contains("is-open"), false, "Hiding mgrReceiptFab must clear .is-open");
    sb.renderStaffConfirmFab();
    const stFab = sb.document.getElementById("staffConfirmFab");
    assert.ok(stFab.innerHTML.includes("fab-ico"));
    stFab.classList.add("is-open");
    vm.runInContext(`currentTab = "audit";`, sb);
    sb.renderStaffConfirmFab();
    assert.equal(stFab.style.display, "none");
    assert.equal(stFab.classList.contains("is-open"), false, "Hiding staffConfirmFab must clear .is-open");
    vm.runInContext(`currentTab = "day-6";`, sb);
    assert.match(sb.renderAuditView(), /chỉ dành cho Quản lý/i);
    assert.match(sb.renderMergeView(), /chỉ dành cho tài khoản Quản lý/i);

    // layoutSec2Grid balanced column calculations
    const mkGrid = (parentW, count) => {
      const parent = createRichElMock("", "DIV");
      parent.clientWidth = parentW;
      const grid = createRichElMock("", "DIV");
      grid.parentElement = parent;
      const cards = Array.from({ length: count }, () => createRichElMock("", "DIV"));
      grid.querySelectorAll = (sel) => (sel === ":scope > .staff-denom-card" ? cards : []);
      sb._queryMap.set("#sec2-card .staff-grid", grid);
      sb._queryMap.set("#sec2-card.is-collapsed", null);
      sb.layoutSec2Grid();
      return grid;
    };
    assert.equal(mkGrid(340, 5).dataset.cols, "1");
    assert.equal(mkGrid(740, 4).dataset.cols, "2");
    assert.equal(mkGrid(1200, 5).dataset.cols, "5");
    const hiddenGrid = mkGrid(0, 5);
    assert.equal(hiddenGrid.dataset.cols, undefined);
  } finally {
    sb._queryMap.delete("#sec2-card .staff-grid");
    sb._queryMap.delete("#sec2-card.is-collapsed");
    m.defaultSatSubmit = "Có";
    m.days[6] = savedDay !== "null" ? JSON.parse(savedDay) : sb.createEmptyDay();
    vm.runInContext(`cloudUser = null; cloudServerRole = null; cloudStaffPinnedSlot = null; tabHistory = [];`, sb);
  }
});

test("M3-EDGE-1: parseCalcDisplayToRaw(₫), -0 normalization, updVal('05') & strict index guards, getDayMeta('constructor'), malformed mergeSplitBM, and depositor cap/unique IDs", async () => {
  const ls = vm.runInContext("localStorage", sb);
  const m = sb.ensureMonth();
  const savedDay5 = JSON.stringify(m.days[5] || null);
  const origMergeBM = m.mergeSplitBM;
  const origMergeDV = m.mergeSplitDV;
  const origMergeFrom = m.mergeFrom;
  const origMergeTo = m.mergeTo;
  const origDepKey = m.depositorKey;
  const origPrevErp = m.prevERP;
  const origPrevDv = m.prevDV;
  const origConfirm = sb.uiConfirm;
  const origDateNow = sb.Date.now;

  try {
    // 1. parseCalcDisplayToRaw & normalizeCalcExpr handle U+20AB (₫) & đồng
    assert.equal(sb.parseCalcDisplayToRaw("50.000₫"), 50000);
    assert.equal(sb.parseCalcDisplayToRaw("-120.000 ₫"), -120000);
    assert.equal(sb.parseCalcDisplayToRaw("₫50.000"), 50000);
    assert.equal(sb.parseCalcDisplayToRaw("50.000 đồng"), 50000);
    assert.equal(sb.evalMoneyExpression("₫50.000 + 20k", 0).value, 70000);

    // 1b. -0 normalization across math & formatting helpers
    assert.equal(Object.is(sb.clampMoneyInt(-0.1), 0), true);
    assert.equal(Object.is(sb.clampMoneyInt("-0"), 0), true);
    assert.equal(Object.is(sb.parseDenomQtyInput(-0).qty, 0), true);
    assert.equal(Object.is(sb.evalSafeArithmetic("-0"), 0), true);
    assert.equal(sb.fmt(-0.1), "0");
    assert.equal(sb.fmtSigned(-0.1), "0");

    // 2. getDayMeta & calcDay reject prototype property names, booleans, floats, and out-of-range inputs
    for (const bad of ["constructor", "__proto__", "toString", NaN, Infinity, -Infinity, 1.5, 0, 32, null, undefined, "", false, true, [5], {}]) {
      assert.equal(sb.getDayMeta(bad).valid, false, `getDayMeta(${String(bad)}) must be invalid`);
      assert.equal(sb.calcDay(bad).meta.valid, false, `calcDay(${String(bad)}) must be invalid`);
    }
    assert.equal(sb.getDayMeta("05", { m, year: 2026, month: 12 }).valid, true);
    assert.equal(sb.getDayMeta("05", { m, year: 2026, month: 12 }).dateStr, "05/12/2026");
    // calcDay(1) on off-day clamps Infinity prevERP/prevDV to 0
    const sunNov = { ...m, prevERP: Infinity, prevDV: -Infinity, days: { 1: sb.createEmptyDay() } };
    const cNov1 = sb.calcDay(1, { m: sunNov, year: 2026, month: 11 }); // 2026-11-01 is Sunday
    assert.equal(cNov1.n1_erp, 0);
    assert.equal(cNov1.n1_dv, 0);

    // 3. updVal("05", ...) honors day lock, normalizes dirty key to day/5, appends dayLog, and handles ck_dv claim reset
    vm.runInContext(`cloudUser = null; cloudServerRole = null; cloudPendingDirtyKeys.clear();`, sb);
    m.days[5] = sb.createEmptyDay();
    m.days[5].locked = true;
    await sb.updVal("05", "bank", "0", 500000, null);
    assert.equal(m.days[5].vals.bank[0], 0, "Locked day 5 must reject updVal('05', ...)");

    m.days[5].locked = false;
    vm.runInContext(`cloudPendingDirtyKeys.clear();`, sb);
    await sb.updVal("05", "bank", "0", 500000, null);
    assert.equal(m.days[5].vals.bank[0], 500000);
    const dirtyKeys = vm.runInContext(`Array.from(cloudPendingDirtyKeys)`, sb);
    assert.equal(dirtyKeys.some(k => /\/day\/05$/.test(k)), false, "Dirty key must not keep leading zero 'day/05'");
    assert.equal(dirtyKeys.some(k => /\/day\/5$/.test(k)), true, "Dirty key must normalize to 'day/5'");

    // Strict index rejection for null/""/boolean/array/object across mutators
    for (const badIdx of [null, "", false, true, [], {}]) {
      await sb.updVal(5, "bank", badIdx, 999000, null);
      sb.updStaffDenom(5, badIdx, 0, 7);
      sb.updStaffNote(5, badIdx, "hack");
    }
    assert.equal(m.days[5].vals.bank[0], 500000);
    assert.equal(m.days[5].vals.bank[1], 0);
    assert.equal(m.days[5].staffDenoms[0][0], 0);
    assert.equal(m.days[5].staffNotes[0], "");

    // ck_dv reset path after await uiConfirm must also look up days[5] and log to days[5].dayLog
    sb.uiConfirm = async () => true;
    const ckItem = { date: "05/12/2026", counterAcc: "001", ref: "FT1", amount: 200000, desc: "Test CK" };
    const ckId = sb.ckItemBaseId(ckItem);
    m.days[5].vals.ck_dv[0] = 200000;
    m.days[5].ckDvReport = { items: [ckItem], total: 200000 };
    m.days[5].ckClaims[0] = [ckId];
    m.days[5].dayLog = [];
    await sb.updVal("05", "ck_dv", "0", 0, null);
    assert.equal(m.days[5].vals.ck_dv[0], 0);
    assert.deepEqual(Array.from(m.days[5].ckClaims[0]), []);
    assert.ok(m.days[5].dayLog.length >= 1, "ck_dv reset via updVal('05', ...) must log to days[5].dayLog");

    // 4. Malformed m.mergeSplitBM / m.mergeSplitDV & d.splitBM must not throw or emit NaN
    m.days[5].staffDenoms[0] = [2, 0, 0, 0, 0, 0, 0, 0, 0];
    m.mergeFrom = 5;
    m.mergeTo = 5;
    for (const badSplit of [{}, 123, "bad", [1, 2], [Infinity, NaN, -5, "bad", 1e9, 1.9, null, undefined, {}]]) {
      m.mergeSplitBM = badSplit;
      m.mergeSplitDV = badSplit;
      const html = sb.renderMergeView();
      assert.ok(html.includes('id="print-zone"'));
      assert.equal(html.includes("NaN"), false, "renderMergeView must not render NaN on malformed mergeSplitBM");

      m.mergeSplitBM = badSplit;
      m.mergeSplitDV = badSplit;
      sb.autoFillMergeRemainingToDV(5, 5);
      assert.equal(Array.isArray(m.mergeSplitBM) && m.mergeSplitBM.length === 9, true);
      assert.equal(Array.isArray(m.mergeSplitDV) && m.mergeSplitDV.length === 9, true);
      assert.equal(m.mergeSplitBM.every(n => Number.isInteger(n) && n >= 0 && n <= 99999), true);
      assert.equal(m.mergeSplitDV.every(n => Number.isInteger(n) && n >= 0 && n <= 99999), true);

      m.days[5].splitBM = badSplit;
      m.days[5].splitDV = badSplit;
      sb.autoFillRemainingToDV(5);
      assert.equal(Array.isArray(m.days[5].splitBM) && m.days[5].splitBM.length === 9, true);
      assert.equal(Array.isArray(m.days[5].splitDV) && m.days[5].splitDV.length === 9, true);
    }

    // 5. Same-millisecond saveCustomDepositorFromForm produces unique safe IDs & MAX_CUSTOM_DEPOSITORS=50 cap
    ls.removeItem("hni23_custom_depositors_v1");
    const fixedNow = 1765000000000;
    sb.Date.now = () => fixedNow;
    const setDepForm = (name, idNo) => {
      sb.document.getElementById("depEditId").value = "";
      sb.document.getElementById("depInpName").value = name;
      sb.document.getElementById("depInpIdNo").value = idNo;
      sb.document.getElementById("depInpDate").value = "15/08/2024";
      sb.document.getElementById("depInpPlace").value = "Cục CSQLHC";
      sb.document.getElementById("depInpPhone").value = "0988000111";
      sb.document.getElementById("depInpIssuedBy").value = "Bộ Công An";
      sb.document.getElementById("depInpAddr").value = "282 Minh Khai";
    };
    setDepForm("NGUYỄN VĂN A", "001099000111");
    await sb.saveCustomDepositorFromForm();
    setDepForm("TRẦN THỊ B", "001099000222");
    await sb.saveCustomDepositorFromForm();

    const savedDeps = Array.from(sb.getCustomDepositors());
    assert.equal(savedDeps.length, 2, "Two same-millisecond saves must create 2 distinct depositors");
    assert.notEqual(savedDeps[0].id, savedDeps[1].id);
    for (const dep of savedDeps) {
      assert.match(dep.id, /^[A-Za-z0-9_\-.:#]{1,40}$/);
    }

    // Cap at 50 custom depositors while preserving last-wins duplicate-ID updates
    const many = Array.from({ length: 60 }, (_, i) => ({
      id: `dep_cap_${i}`,
      fullNameVN: `DEP ${i}`,
      idNo: "001099000111",
      issuedDate: "15/08/2024"
    }));
    many.push({ id: "dep_cap_0", fullNameVN: "DEP 0 UPDATED", idNo: "001099000999", issuedDate: "15/08/2024" });
    sb.saveCustomDepositors(many, true);
    const capped = Array.from(sb.getCustomDepositors());
    assert.equal(capped.length, 50);
    assert.equal(capped.find(x => x.id === "dep_cap_0").fullNameVN, "DEP 0 UPDATED");

    setDepForm("FIFTY FIRST", "001099000555");
    await sb.saveCustomDepositorFromForm();
    assert.equal(sb.getCustomDepositors().length, 50, "51st new custom depositor must be blocked");

    // 6. getEffectiveStaffForDay preserves base.fullName when no dayStaffOverrides entry exists
    const testMonth = {
      ...m,
      staff: m.staff.map((st, idx) => (idx === 0 ? { name: "Bình", fullName: "Nguyễn Văn Bình", erpCode: "112233", bccs: "BINH_U" } : { ...st })),
      days: { ...m.days, 5: sb.createEmptyDay() }
    };
    const effBase = sb.getEffectiveStaffForDay(testMonth, 5, 0);
    assert.equal(effBase.fullName, "Nguyễn Văn Bình");
    assert.equal(effBase.isDayTemp, false);
    assert.equal(sb.getStaffFullDisplayName(effBase, 0), "Nguyễn Văn Bình");
    assert.equal(sb.matchStaffIndex("Nguyễn Văn Bình", testMonth, 5), 0);
    testMonth.days[5].dayStaffOverrides["0"] = { name: "Lan", fullName: "Trần Thị Lan", erpCode: "998877", bccs: "" };
    const effOv = sb.getEffectiveStaffForDay(testMonth, 5, 0);
    assert.equal(effOv.fullName, "Trần Thị Lan");
    assert.equal(effOv.isDayTemp, true);
  } finally {
    sb.Date.now = origDateNow;
    sb.uiConfirm = origConfirm;
    m.days[5] = savedDay5 !== "null" ? JSON.parse(savedDay5) : sb.createEmptyDay();
    m.mergeSplitBM = origMergeBM;
    m.mergeSplitDV = origMergeDV;
    m.mergeFrom = origMergeFrom;
    m.mergeTo = origMergeTo;
    m.depositorKey = origDepKey;
    m.prevERP = origPrevErp;
    m.prevDV = origPrevDv;
    ls.removeItem("hni23_custom_depositors_v1");
    vm.runInContext(`cloudUser = null; cloudServerRole = null; cloudPendingDirtyKeys.clear();`, sb);
  }
});

// ==================== 00-store-switch-guard.js ====================

test("M3-GUARD-1: 00-store-switch-guard stashes/restores safely, skips null entries, handles QuotaExceededError, and locks cross-tab Storage", () => {
  const guardCode = fs.readFileSync(path.join(ROOT, "src/js/00-store-switch-guard.js"), "utf8");

  function runGuard(initLs, failSetKey, dispatchCrossTab) {
    const ls = createStorageMock();
    Object.entries(initLs).forEach(([k, v]) => ls.setItem(k, v));
    const origSet = ls.setItem.bind(ls);
    ls.setItem = (k, v) => {
      if (failSetKey && k === failSetKey) {
        const e = new Error("QuotaExceededError");
        e.name = "QuotaExceededError";
        throw e;
      }
      return origSet(k, v);
    };
    function Storage() {}
    Storage.prototype.setItem = function (k, v) { return ls.setItem(k, v); };
    Storage.prototype.removeItem = function (k) { return ls.removeItem(k); };
    const winListeners = {};
    const ctx = {
      Date, JSON, Object, String, Error,
      Storage,
      localStorage: ls,
      location: { reload() {} },
      document: { createElement: () => createRichElMock("", "DIV"), body: createRichElMock("body", "BODY") },
      setTimeout: () => 0,
      addEventListener(ev, fn) { winListeners[ev] = fn; }
    };
    ctx.window = ctx;
    vm.createContext(ctx);
    vm.runInContext(guardCode, ctx);
    if (dispatchCrossTab && winListeners.storage) {
      winListeners.storage({ key: "hni23_store_switch_pending_v1", newValue: '{"from":"A","to":"B"}' });
    }
    return { ctx, ls, Storage };
  }

  // 1. Normal switch + null skip in incoming data + GLOBAL_KEYS retention
  const r1 = runGuard({
    hni23_store_switch_pending_v1: JSON.stringify({ from: "HNI23", to: "HNI24" }),
    hni23_firebase_cloud_cfg_v1: '{"store":"HNI24"}',
    hni23_v29_offline_full_v1: '{"ok":1}',
    "hni23_store_stash_v1::HNI24": JSON.stringify({
      savedAt: 1,
      data: { hni23_v29_offline_full_v1: '{"ok":24}', hni23_null_val: null, __proto__: "bad" }
    })
  });
  assert.equal(r1.ls.getItem("hni23_v29_offline_full_v1"), '{"ok":24}');
  assert.equal(r1.ls.getItem("hni23_null_val"), null, "null entries in stash must not write 'null' string");
  assert.equal(r1.ls.getItem("hni23_firebase_cloud_cfg_v1"), '{"store":"HNI24"}');
  assert.equal(r1.ctx.__hni23StoreSwitched.restored, true);

  // 2. Malformed pending object types ignored
  const r2 = runGuard({
    hni23_store_switch_pending_v1: JSON.stringify({ from: 123, to: "HNI24" }),
    hni23_v29_offline_full_v1: '{"stay":1}'
  });
  assert.equal(r2.ls.getItem("hni23_v29_offline_full_v1"), '{"stay":1}');
  assert.equal(r2.ls.getItem("hni23_store_switch_pending_v1"), null);

  // 3. QuotaExceededError rollback
  const r3 = runGuard({
    hni23_store_switch_pending_v1: JSON.stringify({ from: "HNI23", to: "HNI24", prevCfgRaw: '{"store":"HNI23"}' }),
    hni23_firebase_cloud_cfg_v1: '{"store":"HNI24"}',
    hni23_v29_offline_full_v1: '{"keep":1}'
  }, "hni23_store_stash_v1::HNI23");
  assert.equal(r3.ls.getItem("hni23_firebase_cloud_cfg_v1"), '{"store":"HNI23"}');
  assert.ok(r3.ctx.__hni23StoreSwitchError);

  // 4. Cross-tab lock freezes setItem & removeItem
  const r4 = runGuard({}, null, true);
  assert.equal(r4.ctx.__hni23StoreSwitching, true);
  r4.Storage.prototype.setItem.call(r4.ls, "hni23_x", "1");
  assert.equal(r4.ls.getItem("hni23_x"), null);
  r4.ls._rawMap.set("hni23_keep", "stay");
  r4.Storage.prototype.removeItem.call(r4.ls, "hni23_keep");
  assert.equal(r4.ls.getItem("hni23_keep"), "stay");
});

// ==================== 09-ui-polish.js ====================

test("M3-POLISH-1: 09-ui-polish M->P map integrity, SVG skip, .staff-main-name priority, and centerDay hidden-bar guard", () => {
  const polishCode = fs.readFileSync(path.join(ROOT, "src/js/09-ui-polish.js"), "utf8");
  new vm.Script(polishCode, { filename: "09-ui-polish.js" });

  assert.ok(polishCode.includes(".mb-form1111-sheet, .mbx-page, .print-only, [contenteditable], .no-ui-ico"));
  assert.ok(polishCode.includes(".staff-id-left .staff-main-name"));
  assert.ok(polishCode.includes('el.closest("svg")'));
  assert.ok(polishCode.includes("bar.clientWidth <= 0"));

  // Extract M, P, RE and validate every emoji maps to a real path in P and matches RE
  const stripped = polishCode.replace(/^[\s\S]*?\(function \(\) \{\s*"use strict";/, "").replace(/\}\)\(\);\s*$/, "");
  const mapCtx = { document: { readyState: "loading", addEventListener() {} } };
  vm.createContext(mapCtx);
  vm.runInContext(stripped + "\nthis.__M = M; this.__P = P; this.__RE = RE;", mapCtx);
  for (const [emo, spec] of Object.entries(mapCtx.__M)) {
    assert.ok(Object.prototype.hasOwnProperty.call(mapCtx.__P, spec[0]), `Emoji ${emo} references missing SVG path ${spec[0]}`);
    assert.equal(mapCtx.__RE.test(emo), true, `RE must match emoji ${emo}`);
  }

  // Test labelInputs prefers .staff-main-name over .staff-due b and centerDay respects hidden bar
  const td = createRichElMock("", "TD");
  td.cellIndex = 1;
  const th0 = createRichElMock("", "TH");
  th0.textContent = "Mệnh giá";
  const th1 = createRichElMock("", "TH");
  th1.textContent = "Số tờ";
  const headRow = createRichElMock("", "TR");
  headRow.cells = [th0, th1];
  const tr = createRichElMock("", "TR");
  const td0 = createRichElMock("", "TD");
  td0.textContent = "500.000";
  tr.cells = [td0, td];
  const tb = createRichElMock("", "TABLE");
  tb.tHead = { rows: [headRow] };
  const card = createRichElMock("", "DIV");
  const nameSpan = createRichElMock("", "SPAN");
  nameSpan.textContent = "Phương";
  const dueB = createRichElMock("", "B");
  dueB.textContent = "4.500.000 đ";
  card.querySelector = (sel) => sel.includes(".staff-main-name") ? nameSpan : dueB;
  const inp = createRichElMock("", "INPUT");
  inp.closest = (sel) => {
    if (sel === "td") return td;
    if (sel === "table") return tb;
    if (sel === ".staff-denom-card") return card;
    return null;
  };
  td.parentElement = tr;
  tr.closest = (sel) => (sel === "table" ? tb : null);

  const rafQueue = [];
  const timerQueue = [];
  const winListeners = {};
  const obsCallbacks = [];
  const tabsBar = createRichElMock("tabsBar", "DIV");
  const pillActive = createRichElMock("", "BUTTON");
  pillActive.textContent = "15";
  pillActive.offsetLeft = 650;
  pillActive.offsetWidth = 46;
  tabsBar.clientWidth = 0; // initially hidden (app-locked)
  tabsBar.scrollWidth = 1500;
  tabsBar.scrollLeft = 0;
  tabsBar.querySelector = (sel) => (sel === ".day-pill.active" ? pillActive : null);

  const rootDoc = {
    readyState: "complete",
    body: createRichElMock("body", "BODY"),
    createTreeWalker: () => ({ nextNode: () => null }),
    createElementNS: (_ns, tag) => createRichElMock("", tag),
    querySelector: (sel) => {
      if (sel === ".tabs-bar") return tabsBar;
      if (sel === ".tabs-bar .day-pill.active") return pillActive;
      return null;
    },
    querySelectorAll: (sel) => (sel.includes("td input") ? [inp] : []),
    addEventListener() {}
  };
  rootDoc.body.querySelectorAll = rootDoc.querySelectorAll;
  rootDoc.body.firstElementChild = rootDoc.body;

  const domCtx = {
    document: rootDoc,
    Set, Array, Math, String, RegExp, parseFloat,
    NodeFilter: { SHOW_TEXT: 4 },
    MutationObserver: class {
      constructor(cb) { this.cb = cb; }
      observe(_el, opts) { obsCallbacks.push({ cb: this.cb, opts }); }
    },
    getComputedStyle: () => ({ fontSize: "14px" }),
    requestAnimationFrame: (fn) => { rafQueue.push(fn); return rafQueue.length; },
    setTimeout: (fn) => { timerQueue.push(fn); return timerQueue.length; },
    clearTimeout: () => {},
    addEventListener(ev, fn) { winListeners[ev] = fn; }
  };
  domCtx.window = domCtx;
  vm.createContext(domCtx);
  vm.runInContext(polishCode, domCtx);
  assert.ok(rafQueue.length >= 1);
  while (rafQueue.length) rafQueue.shift()();
  assert.equal(inp.getAttribute("aria-label"), "Phương – 500.000 – Số tờ");
  assert.equal(tabsBar.scrollLeft, 0);

  // Unlock -> body class observer triggers syncCenterDay -> active pill centered once tabsBar is visible
  tabsBar.clientWidth = 375;
  const classObs = obsCallbacks.find(o => o.opts && o.opts.attributes);
  assert.ok(classObs);
  classObs.cb([]);
  while (rafQueue.length) rafQueue.shift()();
  assert.ok(tabsBar.scrollLeft > 400, "centerDay must center active pill once tabsBar is visible");

  // Resize across 860px breakpoint (grid -> flex): scrollWidth switches after initial rAF
  tabsBar.clientWidth = 641;
  tabsBar.scrollWidth = 641; // still grid on sync/first rAF
  tabsBar.scrollLeft = 0;
  assert.ok(typeof winListeners.resize === "function");
  winListeners.resize();
  if (rafQueue.length) rafQueue.shift()(); // initial rAF sees scrollWidth === 641
  assert.equal(tabsBar.scrollLeft, 0);
  tabsBar.scrollWidth = 1305; // layout settles to flex
  while (rafQueue.length) rafQueue.shift()();
  while (timerQueue.length) { timerQueue.shift()(); while (rafQueue.length) rafQueue.shift()(); }
  assert.ok(tabsBar.scrollLeft > 250, "resize follow-up rAF/timer must center active pill after layout settles");
});

// ==================== src/toroi/* & Assets ====================

test("M3-TOROI-1: toroi/host.js enforces iframe sandbox, escapes line terminators, caps state JSON, and toroi.b64 gunzips cleanly", async () => {
  const hostCode = fs.readFileSync(path.join(ROOT, "src/toroi/host.js"), "utf8");
  const overlayHtml = fs.readFileSync(path.join(ROOT, "src/toroi/overlay.html"), "utf8");
  const overlayCss = fs.readFileSync(path.join(ROOT, "src/toroi/overlay.css"), "utf8");
  const b64Raw = fs.readFileSync(path.join(ROOT, "src/assets/toroi.b64"), "utf8");

  new vm.Script(hostCode, { filename: "src/toroi/host.js" });
  for (const id of ["toRoiOverlay", "toRoiFrameHost", "toRoiLoading", "hni23-toroi-gz"]) {
    assert.ok(overlayHtml.includes(`id="${id}"`), `overlay.html must contain #${id}`);
  }
  assert.ok(overlayCss.includes("body.app-locked #toRoiOverlay"));
  assert.ok(overlayCss.includes("body.role-staff-account #toRoiOverlay"));
  assert.ok(overlayCss.includes("@media (max-width: 640px)"));

  const mB64 = b64Raw.match(/__HNI_TOROI_B64\s*=\s*["']([A-Za-z0-9+/=\s]+)["']/);
  assert.ok(mB64);
  const gunzipped = zlib.gunzipSync(Buffer.from(mB64[1].replace(/\s+/g, ""), "base64")).toString("utf8");
  assert.ok(gunzipped.includes("/*@@HNI_INIT@@*/"));

  const ovEl = createRichElMock("toRoiOverlay", "DIV");
  const hostEl = createRichElMock("toRoiFrameHost", "DIV");
  const gzEl = createRichElMock("hni23-toroi-gz", "SCRIPT");
  gzEl.textContent = mB64[1];
  const ls = createStorageMock();
  const winListeners = {};
  let staffFlag = false;
  let blockCalls = 0;

  const ctx = {
    console, JSON, Math, Object, Array, String, Number, Promise, Uint8Array, Error,
    APP_VERSION: "V12.0",
    fbDb: null,
    cloudUser: null,
    localStorage: ls,
    location: { protocol: "https:" },
    atob: (s) => Buffer.from(String(s), "base64").toString("binary"),
    escXml: (s) => String(s),
    setHtml: (el, html) => { el.innerHTML = String(html); }, // V18.4: host.js chèn HTML qua HNI.setHtml
    isStaffCloudAccount: () => staffFlag,
    isRealStaffAccount: () => staffFlag,
    blockIfStaffCloudAccount: () => { if (staffFlag) { blockCalls++; return true; } return false; },
    safeStorageSet: (k, v) => ls.setItem(k, v),
    markLocalUpdatedAndSync: () => {},
    resetIdleTimer: () => {},
    Blob: class { constructor(parts) { this.buf = Buffer.concat(parts.map(p => Buffer.from(p))); } stream() { return this.buf; } },
    DecompressionStream: class { constructor() {} },
    Response: class { constructor(buf) { this.buf = buf; } async text() { return zlib.gunzipSync(this.buf).toString("utf8"); } },
    document: {
      body: createRichElMock("body", "BODY"),
      head: createRichElMock("head", "HEAD"),
      getElementById: (id) => (id === "toRoiOverlay" ? ovEl : (id === "toRoiFrameHost" ? hostEl : (id === "hni23-toroi-gz" ? gzEl : null))),
      createElement: (tag) => {
        const el = createRichElMock("", tag);
        el.contentWindow = { postMessage() {} };
        return el;
      }
    },
    addEventListener(ev, fn) { winListeners[ev] = fn; }
  };
  ctx.Blob.prototype.stream = function () { return { pipeThrough: () => this.buf }; };
  ctx.window = ctx;
  ctx.HNI = ctx; // V18.0: host.js gọi app qua window.HNI
  vm.createContext(ctx);
  vm.runInContext(hostCode, ctx);

  // Staff blocked
  staffFlag = true;
  await ctx.openToRoiTool();
  assert.equal(blockCalls, 1);

  // Manager opens -> sandboxed iframe without allow-same-origin & escaped U+2028
  staffFlag = false;
  ls.setItem("hni23_toroi_state_v1", JSON.stringify({ title: "A\u2028B" }));
  await ctx.openToRoiTool();
  const fr = hostEl.children.find(c => c.getAttribute("data-toroi") === "1");
  assert.ok(fr, "iframe should be mounted");
  assert.equal(fr.getAttribute("sandbox"), "allow-scripts allow-modals allow-downloads");
  assert.equal(fr.getAttribute("sandbox").includes("allow-same-origin"), false);
  assert.equal(fr.srcdoc.includes("\\u2028"), true);

  // postMessage origin/source validation & size cap
  winListeners.message({ source: {}, data: { hni23ToRoi: "state", data: { hijacked: true } } });
  assert.equal(JSON.parse(ls.getItem("hni23_toroi_state_v1")).hijacked, undefined);

  const bigStr = "x".repeat(600 * 1024);
  winListeners.message({ source: fr.contentWindow, data: { hni23ToRoi: "state", data: { bigStr } } });
  assert.equal(JSON.parse(ls.getItem("hni23_toroi_state_v1")).bigStr, undefined);

  winListeners.message({ source: fr.contentWindow, data: { hni23ToRoi: "state", data: { savedOk: true } } });
  assert.equal(JSON.parse(ls.getItem("hni23_toroi_state_v1")).savedOk, true);

  // Circular state & undefined-toJSON payloads must not throw or corrupt saved state
  const circularState = { ok: true };
  circularState.self = circularState;
  assert.doesNotThrow(() => {
    winListeners.message({ source: fr.contentWindow, data: { hni23ToRoi: "state", data: circularState } });
    winListeners.message({ source: fr.contentWindow, data: { hni23ToRoi: "state", data: { toJSON() { return undefined; } } } });
  });
  assert.equal(JSON.parse(ls.getItem("hni23_toroi_state_v1")).savedOk, true);

  // Staff cannot overwrite presets
  staffFlag = true;
  winListeners.message({ source: fr.contentWindow, data: { hni23ToRoi: "presets", data: { header: [{ id: "1", text: "hack" }] } } });
  assert.equal(ls.getItem("hni23_toroi_presets_v1"), null);

  // Detached/null contentWindow forged e.source === null defense (Defect 3)
  staffFlag = false;
  const savedContentWin = fr.contentWindow;
  fr.contentWindow = null;
  winListeners.message({ source: null, data: { hni23ToRoi: "state", data: { forged: true } } });
  winListeners.message({ source: null, data: { hni23ToRoi: "presets", data: { header: [{ id: "1", text: "forged_preset" }] } } });
  assert.equal(JSON.parse(ls.getItem("hni23_toroi_state_v1")).forged, undefined);
  assert.equal(JSON.parse(ls.getItem("hni23_toroi_state_v1")).savedOk, true);
  assert.equal(ls.getItem("hni23_toroi_presets_v1"), null);
  fr.contentWindow = savedContentWin;

  ctx.closeToRoiTool();
  assert.equal(ovEl.classList.contains("open"), false);

  // After closeToRoiTool (toRoiFrame === null), e.source === null is ignored
  winListeners.message({ source: null, data: { hni23ToRoi: "state", data: { forgedAfterClose: true } } });
  assert.equal(JSON.parse(ls.getItem("hni23_toroi_state_v1")).forgedAfterClose, undefined);
});

test("M3-TOROI-2: toroi/host.js blocks cross-origin, disconnected iframe, array state, UTF-8 >512KB payloads, and recovers stale frame", async () => {
  const hostCode = fs.readFileSync(path.join(ROOT, "src/toroi/host.js"), "utf8");
  const b64Raw = fs.readFileSync(path.join(ROOT, "src/assets/toroi.b64"), "utf8");
  const mB64 = b64Raw.match(/__HNI_TOROI_B64\s*=\s*["']([A-Za-z0-9+/=\s]+)["']/);

  const ovEl = createRichElMock("toRoiOverlay", "DIV");
  const hostEl = createRichElMock("toRoiFrameHost", "DIV");
  const gzEl = createRichElMock("hni23-toroi-gz", "SCRIPT");
  gzEl.textContent = mB64[1];
  const ls = createStorageMock();
  const winListeners = {};
  let staffFlag = false;
  let blockCalls = 0;

  const ctx = {
    console, JSON, Math, Object, Array, String, Number, Promise, Uint8Array, Error, TextEncoder,
    APP_VERSION: "V12.0",
    fbDb: null,
    cloudUser: null,
    localStorage: ls,
    location: { protocol: "https:" },
    atob: (s) => Buffer.from(String(s), "base64").toString("binary"),
    escXml: (s) => String(s),
    setHtml: (el, html) => { el.innerHTML = String(html); }, // V18.4: host.js chèn HTML qua HNI.setHtml
    isStaffCloudAccount: () => staffFlag,
    isRealStaffAccount: () => staffFlag,
    blockIfStaffCloudAccount: () => { if (staffFlag) { blockCalls++; return true; } return false; },
    safeStorageSet: (k, v) => ls.setItem(k, v),
    markLocalUpdatedAndSync: () => {},
    resetIdleTimer: () => {},
    Blob: class { constructor(parts) { this.buf = Buffer.concat(parts.map(p => Buffer.from(p))); } stream() { return this.buf; } },
    DecompressionStream: class { constructor() {} },
    Response: class { constructor(buf) { this.buf = buf; } async text() { return zlib.gunzipSync(this.buf).toString("utf8"); } },
    document: {
      body: createRichElMock("body", "BODY"),
      head: createRichElMock("head", "HEAD"),
      getElementById: (id) => (id === "toRoiOverlay" ? ovEl : (id === "toRoiFrameHost" ? hostEl : (id === "hni23-toroi-gz" ? gzEl : null))),
      createElement: (tag) => {
        const el = createRichElMock("", tag);
        el.contentWindow = { postMessage() {} };
        return el;
      }
    },
    addEventListener(ev, fn) { winListeners[ev] = fn; }
  };
  ctx.Blob.prototype.stream = function () { return { pipeThrough: () => this.buf }; };
  ctx.window = ctx;
  ctx.HNI = ctx; // V18.0: host.js gọi app qua window.HNI
  vm.createContext(ctx);
  vm.runInContext(hostCode, ctx);

  await ctx.openToRoiTool();
  const fr1 = hostEl.children.find(c => c.getAttribute("data-toroi") === "1");
  assert.ok(fr1);

  // Baseline valid message from opaque origin "null"
  winListeners.message({ origin: "null", source: fr1.contentWindow, data: { hni23ToRoi: "state", data: { ok: 1 } } });
  assert.equal(JSON.parse(ls.getItem("hni23_toroi_state_v1")).ok, 1);

  // Reject non-"null" real origin
  winListeners.message({ origin: "https://evil.example", source: fr1.contentWindow, data: { hni23ToRoi: "state", data: { evilOrigin: true } } });
  assert.equal(JSON.parse(ls.getItem("hni23_toroi_state_v1")).evilOrigin, undefined);

  // Reject Array as state
  winListeners.message({ origin: "null", source: fr1.contentWindow, data: { hni23ToRoi: "state", data: [1, 2, 3] } });
  assert.equal(Array.isArray(JSON.parse(ls.getItem("hni23_toroi_state_v1"))), false);

  // Reject multi-byte UTF-8 payload exceeding 512KB bytes even when UTF-16 .length <= 512KB
  const multiByte = "á".repeat(350 * 1024); // ~350K chars <= 512K, ~700KB UTF-8 > 512KB
  winListeners.message({ origin: "null", source: fr1.contentWindow, data: { hni23ToRoi: "state", data: { multiByte } } });
  assert.equal(JSON.parse(ls.getItem("hni23_toroi_state_v1")).multiByte, undefined);

  // Reject disconnected frame even if contentWindow cached, and allow openToRoiTool() to recover stale frame
  fr1.isConnected = false;
  winListeners.message({ origin: "null", source: fr1.contentWindow, data: { hni23ToRoi: "state", data: { afterDisconnect: true } } });
  assert.equal(JSON.parse(ls.getItem("hni23_toroi_state_v1")).afterDisconnect, undefined);

  // cleanToRoiPresets rejects array and non-string/number id
  assert.equal(ctx.cleanToRoiPresets([]), null);
  const cp = ctx.cleanToRoiPresets({ header: [{ id: { bad: 1 }, text: "Hi" }] });
  assert.equal(cp.header[0].id, "");

  hostEl.children = [];
  await ctx.openToRoiTool();
  const fr2 = hostEl.children.find(c => c.getAttribute("data-toroi") === "1");
  assert.ok(fr2 && fr2 !== fr1, "Stale disconnected frame must be replaced on reopen");
  ctx.closeToRoiTool();
});

// ==================== Iteration 3 Regression Tests (Defects 1–6) ====================

test("M3-CUR-1: prefix currency parsing, NFKC, -0 normalization, dirty detection, and word-boundary rejection", () => {
  for (const [inp, exp] of [
    ["đ50.000", 50000],
    ["VNĐ50.000", 50000],
    ["vnd50.000", 50000],
    ["đồng50.000", 50000],
    ["dong50.000", 50000],
    ["50.000đ", 50000],
    ["50.000 VNĐ", 50000],
    ["₫50.000", 50000],
    ["-đ50.000", -50000],
    ["đ-50.000", -50000],
    ["đ５０.０００", 50000]
  ]) {
    assert.equal(sb.parseCalcDisplayToRaw(inp), exp, `parseCalcDisplayToRaw(${inp})`);
    const norm = sb.normalizeCalcExpr(inp, 0);
    assert.equal(norm.invalidReason, "", `normalizeCalcExpr(${inp}) invalidReason`);
    assert.equal(sb.evalSafeArithmetic(norm.expr), exp, `evalSafeArithmetic(normalizeCalcExpr(${inp}))`);
    const ev = sb.evalMoneyExpression(inp, 0);
    assert.equal(ev.ok, true, `evalMoneyExpression(${inp}) ok`);
    assert.equal(ev.value, exp, `evalMoneyExpression(${inp}) value`);
  }

  // Dirty check for prefix currency inputs
  for (const val of ["đ50.000", "VNĐ50.000", "đồng50.000", "dong50.000", "-đ50.000", "đ-50.000", "₫50.000"]) {
    assert.equal(sb.isCalcInputDirty({ dataset: { calc: "1", raw: "0", prevVal: "0" }, value: val }), true, `isCalcInputDirty(${val}) from 0`);
  }
  assert.equal(sb.isCalcInputDirty({ dataset: { calc: "1", raw: "50000", prevVal: "50000" }, value: "đ50.000" }), false);

  // Formula mixing prefix currencies
  const mix = sb.normalizeCalcExpr("đ50.000 + VNĐ20.000", 0);
  assert.equal(mix.invalidReason, "");
  assert.equal(sb.evalSafeArithmetic(mix.expr), 70000);
  assert.deepEqual({ ok: sb.evalMoneyExpression("đ50.000 + đồng25k", 0).ok, value: sb.evalMoneyExpression("đ50.000 + đồng25k", 0).value }, { ok: true, value: 75000 });

  // -0 -> +0 normalization
  for (const zeroStr of ["-đ0", "đ-0", "-0", "-(0)"]) {
    const p = sb.parseCalcDisplayToRaw(zeroStr);
    assert.equal(Object.is(p, 0), true, `parseCalcDisplayToRaw(${zeroStr}) must yield +0`);
    const ev = sb.evalMoneyExpression(zeroStr, 0);
    assert.equal(Object.is(ev.value, 0), true, `evalMoneyExpression(${zeroStr}) must yield +0`);
  }

  // Word-boundary safety: must NOT strip currency words inside identifiers/words
  for (const badWord of ["địa50", "dongle50", "vnd_50", "abcđ50", "đình50", "abvnd50"]) {
    assert.equal(sb.parseCalcDisplayToRaw(badWord), 0, `parseCalcDisplayToRaw(${badWord}) must be 0`);
    const norm = sb.normalizeCalcExpr(badWord, 0);
    assert.ok(Number.isNaN(sb.evalSafeArithmetic(norm.expr)), `normalizeCalcExpr(${badWord}) must not evaluate to a number`);
  }
});

test("M3-META-1: updDayMeta & updStaffNote reject non-null objects, validate satSubmit enum, cap lengths, and guard consumers", () => {
  const m = sb.ensureMonth();
  const savedDay5 = JSON.stringify(m.days[5] || null);
  try {
    vm.runInContext(`cloudUser = null; cloudServerRole = null; currentTab = "day-5";`, sb);
    m.days[5] = sb.createEmptyDay();

    sb.updDayMeta(5, "note", "Ghi chú ban đầu", null);
    assert.equal(m.days[5].note, "Ghi chú ban đầu");

    // Non-null objects (including Object.create(null) & throwing toString) rejected without crash or corrupting note
    const badThrower = { toString() { throw new Error("boom"); } };
    const nullProto = Object.assign(Object.create(null), { bad: 1 });
    sb.updDayMeta(5, "note", { bad: 1 }, null);
    sb.updDayMeta(5, "note", nullProto, null);
    sb.updDayMeta(5, "note", badThrower, null);
    sb.updDayMeta(5, "note", ["arr"], null);
    assert.equal(m.days[5].note, "Ghi chú ban đầu");

    // Same object protection on updStaffNote
    sb.updStaffNote(5, 0, "Ghi chú NV");
    sb.updStaffNote(5, 0, { bad: 1 });
    sb.updStaffNote(5, 0, nullProto);
    sb.updStaffNote(5, 0, badThrower);
    assert.equal(m.days[5].staffNotes[0], "Ghi chú NV");
    sb.updStaffNote(5, 0, "y".repeat(2000));
    assert.equal(m.days[5].staffNotes[0].length, 1500);

    // Primitives coerced cleanly & trailing whitespace/newlines preserved & capped at 4000
    sb.updDayMeta(5, "note", 12345, null);
    assert.equal(m.days[5].note, "12345");
    sb.updDayMeta(5, "note", null, null);
    assert.equal(m.days[5].note, "");
    sb.updDayMeta(5, "note", "line 1\nline 2 ", null);
    assert.equal(m.days[5].note, "line 1\nline 2 ");
    sb.updDayMeta(5, "note", "x".repeat(5000), null);
    assert.equal(m.days[5].note.length, 4000);

    // satSubmit strict allowlist ("", "Có", "Không")
    sb.updDayMeta(5, "satSubmit", "Có", null);
    assert.equal(m.days[5].satSubmit, "Có");
    for (const badSat of [{ bad: 1 }, "invalid", 123, null, undefined, "có"]) {
      sb.updDayMeta(5, "satSubmit", badSat, null);
      assert.equal(m.days[5].satSubmit, "Có", `Invalid satSubmit ${String(badSat)} must be ignored`);
    }
    sb.updDayMeta(5, "satSubmit", "Không", null);
    assert.equal(m.days[5].satSubmit, "Không");
    sb.updDayMeta(5, "satSubmit", "", null);
    assert.equal(m.days[5].satSubmit, "");

    // Defense-in-depth if d.note in memory was somehow polluted to an object
    m.days[5].note = { bad: 1 };
    assert.doesNotThrow(() => {
      sb.renderAuditView();
      sb.switchClearDataTab("day");
      sb.document.getElementById("clearWholeDaySel").value = "5";
      sb.renderClearDataPreview();
      sb.renderDay(5);
    });
    m.days[5].note = "Ghi chú hợp lệ";
    assert.equal(sb.hasSingleDayMeaningfulData(m.days[5]), true);
    assert.ok(Array.isArray(sb.buildMonthSearchCorpus()));
  } finally {
    m.days[5] = savedDay5 !== "null" ? JSON.parse(savedDay5) : sb.createEmptyDay();
  }
});

test("M3-PROTO-1: mutators reject prototype keys & invalid indices, normalize '05', restore el.dataset on cancel, and guard post-await races", async () => {
  const SbObjProto = vm.runInContext("Object.prototype", sb);
  const SbArrProto = vm.runInContext("Array.prototype", sb);
  const origProtoKeys = Object.getOwnPropertyNames(SbObjProto);
  const origArrKeys = Object.getOwnPropertyNames(SbArrProto);

  const m = sb.ensureMonth();
  const savedDay4 = JSON.stringify(m.days[4] || null);
  const savedDay5 = JSON.stringify(m.days[5] || null);
  const savedStaff = JSON.stringify(m.staff);
  const savedHols = JSON.stringify(m.holidays);
  const origSat = m.defaultSatSubmit;
  const origPrevErp = m.prevERP;
  const origMergeFrom = m.mergeFrom;
  const origMergeTo = m.mergeTo;
  const origConfirm = sb.uiConfirm;
  const origFinishDev = sb.finishDayDeviceCheck;

  try {
    vm.runInContext(`cloudUser = null; cloudServerRole = null; cloudStaffPinnedSlot = null; monthSettingsUnlocked = true; staffConfigUnlocked = true; managerActAsStaffSlot = -1; managerPreviewStaffMode = false;`, sb);
    m.days[4] = sb.createEmptyDay();
    m.days[5] = sb.createEmptyDay();
    m.days[4].vals.erp[0] = 500000;
    sb.uiConfirm = async () => true;

    // 1. Prototype-key & invalid-day fuzzing across all mutators
    const mockInp = createRichElMock("", "INPUT");
    mockInp.readOnly = true;
    for (const badDay of ["__proto__", "constructor", "prototype", "toString", 0, 32, 1.5, null, false]) {
      assert.equal(sb.isDayLocked(badDay), false);
      sb.toggleDayLock(badDay);
      sb.appendStaffNotesToManagerNote(badDay);
      await sb.clearStaffDenoms(badDay, 0);
      await sb.requestEditAutoDebt(badDay, "n1_erp", mockInp);
      sb.resetDebtOverride(badDay, "n1_erp");
      sb.resetSplit(badDay);
    }
    await sb.clearStaffDenoms(5, "__proto__");
    sb.resetDebtOverride(5, "__proto__");
    sb.resetDebtOverride(5, "constructor");
    await sb.requestEditAutoDebt(5, "__proto__", mockInp);
    assert.equal(sb.clearSingleStaffInDayObj(m.days[5], "1.5"), false);
    assert.equal(sb.clearSingleStaffInDayObj(m.days[5], false), false);
    assert.equal(sb.doesStaffHaveAnyDayDataFull("__proto__", 0), false);
    assert.equal(sb.doesStaffHaveAnyDayDataFull(5, "constructor"), false);

    assert.deepEqual(Object.getOwnPropertyNames(SbObjProto), origProtoKeys, "Object.prototype must have zero new properties");
    assert.deepEqual(Object.getOwnPropertyNames(SbArrProto), origArrKeys, "Array.prototype must have zero new properties");

    // 2. Field allowlists & month/staff wipe protection
    m.mergeFrom = 2; m.mergeTo = 5;
    sb.updMergeRange("days", 5);
    sb.updMergeRange("__proto__", 5);
    sb.updMergeRange("mergeFrom", "5abc");
    assert.equal(typeof m.days, "object");
    assert.equal(m.mergeFrom, 2);
    assert.equal(m.mergeTo, 5);

    m.holidays = [1, 30];
    m.prevERP = 100000;
    m.defaultSatSubmit = "Có";
    sb.updMonthCfg("days", null);
    sb.updMonthCfg("staff", null);
    sb.updMonthCfg("defaultSatSubmit", "invalid");
    sb.updMonthCfg("prevERP", null);
    sb.updMonthCfg("prevERP", { bad: 1 });
    sb.updMonthCfg("holidays", "not-array");
    sb.updMonthCfg("__proto__", 1);
    assert.ok(m.days && m.days[5]);
    assert.equal(m.staff.length, 9);
    assert.equal(m.defaultSatSubmit, "Có");
    assert.equal(m.prevERP, 100000);
    assert.deepEqual(Array.from(m.holidays), [1, 30]);

    sb.updHolidays({ bad: 1 });
    sb.updHolidays(null);
    assert.deepEqual(Array.from(m.holidays), [1, 30], "updHolidays(null/object) must not wipe holidays");
    sb.updHolidays("1, 31, 99, -2, abc");
    assert.deepEqual(Array.from(m.holidays), [1, 31]);

    const origName0 = m.staff[0].name;
    sb.updStaffCfg(99, "name", "X");
    sb.updStaffCfg("__proto__", "name", "X");
    sb.updStaffCfg(0, "__proto__", "X");
    sb.updStaffCfg(0, "erpHashes", ["hack"]);
    sb.updStaffCfg(0, "name", { bad: 1 });
    assert.equal(m.staff[0].name, origName0);
    assert.equal(m.staff[0].erpHashes, undefined);

    // 3. Leading-zero "05" normalization across mutators
    m.days[5].locked = false;
    sb.toggleDayLock("05");
    assert.equal(m.days[5].locked, true);
    assert.equal(sb.isDayLocked("05"), true);
    sb.toggleDayLock("05");
    assert.equal(m.days[5].locked, false);

    sb.updDayMeta("05", "nopDay_ERP", 500000);
    assert.equal(m.days[5].nopDay_ERP, 500000);

    m.days[5].splitBM = [1, 0, 0, 0, 0, 0, 0, 0, 0];
    sb.resetSplit("05");
    assert.equal(m.days[5].splitBM, null);

    m.days[5].debtOverride.n1_erp = 123000;
    sb.resetDebtOverride("05", "n1_erp");
    assert.equal(m.days[5].debtOverride.n1_erp, null);

    m.days[5].staffDenoms[0][0] = 3;
    await sb.clearStaffDenoms("05", "0");
    assert.equal(m.days[5].staffDenoms[0][0], 0);

    m.days[5].staffNotes[0] = "Ghi chú 05";
    sb.appendStaffNotesToManagerNote("05");
    assert.ok(m.days[5].note.includes("Ghi chú 05"));

    // 4. updVal ck_dv cancel restores el.dataset.raw, el.dataset.prevVal, deletes resolvedOnce
    const ckItem = { date: "05/12/2026", counterAcc: "001", ref: "FT_C1", amount: 200000, desc: "Test" };
    const ckId = sb.ckItemBaseId(ckItem);
    m.days[5].vals.ck_dv[0] = 200000;
    m.days[5].ckDvReport = { items: [ckItem], total: 200000 };
    m.days[5].ckClaims[0] = [ckId];
    const ckEl = createRichElMock("", "INPUT");
    ckEl.dataset = { calc: "1", raw: "200000", prevVal: "200000" };
    sb.uiConfirm = async () => false;
    await sb.updVal(5, "ck_dv", 0, "0", ckEl);
    assert.equal(m.days[5].vals.ck_dv[0], 200000);
    assert.equal(ckEl.dataset.raw, "200000");
    assert.equal(ckEl.dataset.prevVal, "200000");
    assert.equal(ckEl.dataset.resolvedOnce, undefined);

    // 5. Post-await month-change / lock races bail cleanly
    const prevY = vm.runInContext("currentYear", sb);
    const prevMo = vm.runInContext("currentMonth", sb);
    const sbDb = vm.runInContext("db", sb);
    try {
      const otherMk = `${prevY}-${String(prevMo === 12 ? 11 : prevMo + 1).padStart(2, "0")}`;
      sbDb[otherMk] = {
        defaultSatSubmit: "Có", depositorKey: "toan", prevERP: 0, prevDV: 0, holidays: [],
        staff: JSON.parse(savedStaff), mergeFrom: 1, mergeTo: 2, mergeSplitBM: null, mergeSplitDV: null,
        days: { 5: sb.createEmptyDay() }
      };
      // clearStaffDenoms month-change during uiConfirm
      m.days[5].staffDenoms[0][0] = 7;
      sb.uiConfirm = async () => {
        vm.runInContext(`currentMonth = ${prevMo === 12 ? 11 : prevMo + 1};`, sb);
        return true;
      };
      await sb.clearStaffDenoms(5, 0);
      assert.equal(m.days[5].staffDenoms[0][0], 7);
      assert.equal(sbDb[otherMk].days[5].staffDenoms[0][0], 0);

      // commitMgrReceiptFromModal month-change during finishDayDeviceCheck
      vm.runInContext(`currentYear = ${prevY}; currentMonth = ${prevMo};`, sb);
      m.days[5].vals.erp[0] = 100000;
      sb.finishDayDeviceCheck = async () => {
        vm.runInContext(`currentMonth = ${prevMo === 12 ? 11 : prevMo + 1};`, sb);
        return true;
      };
      await sb.commitMgrReceiptFromModal(5);
      assert.equal(m.days[5].locked, false);
      assert.equal(sbDb[otherMk].days[5].locked, false);

      // unlockMyStaffConfirmToEdit rejects invalid dayNum & month-change race
      vm.runInContext(`currentYear = ${prevY}; currentMonth = ${prevMo}; currentTab = "day-5"; cloudUser = { uid: "u", email: "ql@hni23.vn" }; cloudServerRole = "manager"; managerActAsStaffSlot = 0;`, sb);
      m.days[5].staffConfirms[0] = { ts: 1000, time: "10:00", who: "ql", sig: "0|0" };
      await sb.unlockMyStaffConfirmToEdit("__proto__");
      assert.ok(m.days[5].staffConfirms[0], "Invalid dayNum '__proto__' must not fall back to currentTab");
      sb.uiConfirm = async () => {
        vm.runInContext(`currentMonth = ${prevMo === 12 ? 11 : prevMo + 1};`, sb);
        return true;
      };
      await sb.unlockMyStaffConfirmToEdit(5);
      assert.ok(m.days[5].staffConfirms[0], "Month change during confirm must bail unlockMyStaffConfirmToEdit");
      delete sbDb[otherMk];
    } finally {
      vm.runInContext(`currentYear = ${prevY}; currentMonth = ${prevMo}; managerActAsStaffSlot = -1;`, sb);
    }
  } finally {
    sb.uiConfirm = origConfirm;
    sb.finishDayDeviceCheck = origFinishDev;
    for (const k of Object.getOwnPropertyNames(SbObjProto)) {
      if (!origProtoKeys.includes(k)) { try { delete SbObjProto[k]; } catch {} }
    }
    for (const k of Object.getOwnPropertyNames(SbArrProto)) {
      if (!origArrKeys.includes(k)) { try { delete SbArrProto[k]; } catch {} }
    }
    m.days[4] = savedDay4 !== "null" ? JSON.parse(savedDay4) : sb.createEmptyDay();
    m.days[5] = savedDay5 !== "null" ? JSON.parse(savedDay5) : sb.createEmptyDay();
    m.staff = JSON.parse(savedStaff);
    m.holidays = JSON.parse(savedHols);
    m.defaultSatSubmit = origSat;
    m.prevERP = origPrevErp;
    m.mergeFrom = origMergeFrom;
    m.mergeTo = origMergeTo;
    vm.runInContext(`cloudUser = null; cloudServerRole = null; cloudStaffPinnedSlot = null; monthSettingsUnlocked = false; staffConfigUnlocked = false; managerActAsStaffSlot = -1;`, sb);
  }
});

test("M3-C5-3: preset depositor edits ('toan', 'thang') succeed even with 50 custom depositors while keeping 50-custom cap", async () => {
  const ls = vm.runInContext("localStorage", sb);
  const m = sb.ensureMonth();
  const origDepKey = m.depositorKey;
  try {
    vm.runInContext(`cloudUser = null; cloudServerRole = null; managerPreviewStaffMode = false; managerActAsStaffSlot = -1;`, sb);
    ls.removeItem("hni23_custom_depositors_v1");

    const setDepForm = (editId, name, idNo) => {
      sb.document.getElementById("depEditId").value = editId;
      sb.document.getElementById("depInpName").value = name;
      sb.document.getElementById("depInpIdNo").value = idNo;
      sb.document.getElementById("depInpDate").value = "15/08/2024";
      sb.document.getElementById("depInpPlace").value = "Cục CSQLHC";
      sb.document.getElementById("depInpPhone").value = "0988000111";
      sb.document.getElementById("depInpIssuedBy").value = "Bộ Công An";
      sb.document.getElementById("depInpAddr").value = "282 Minh Khai";
    };

    const custom50 = Array.from({ length: 50 }, (_, i) => ({
      id: `dep_cap_${i}`,
      fullNameVN: `CUSTOM ${i}`,
      idNo: "001099000111",
      issuedDate: "15/08/2024"
    }));
    sb.saveCustomDepositors(custom50, true);

    // Preset 'toan' edit succeeds at 50 custom depositors without dropping any custom depositors
    setDepForm("toan", "LÊ NGỌC TOÁN", "001090000123");
    await sb.saveCustomDepositorFromForm();
    assert.equal(sb.getAllDepositorsMap().toan.idNo, "001090000123");
    assert.equal(sb.getAllDepositorsMap().toan.hasSavedInfo, true);
    assert.equal(Array.from(sb.getCustomDepositors()).filter(x => x.id !== "toan" && x.id !== "thang").length, 50);

    // Preset 'thang' edit also succeeds -> 52 entries total (2 presets + 50 custom)
    setDepForm("thang", "PHẠM VĂN THẮNG", "001090000456");
    await sb.saveCustomDepositorFromForm();
    assert.equal(sb.getAllDepositorsMap().thang.idNo, "001090000456");
    assert.equal(sb.getCustomDepositors().length, 52);

    // deleteCustomDepositor cannot delete built-in preset override
    await sb.deleteCustomDepositor("toan");
    assert.equal(sb.getAllDepositorsMap().toan.idNo, "001090000123");

    // normalizeCustomDepositorsList retains both presets + 50 custom out of 55
    const mixed = [
      ...Array.from({ length: 55 }, (_, i) => ({ id: `dep_x_${i}`, fullNameVN: `X ${i}`, idNo: "001099000111", issuedDate: "15/08/2024" })),
      { id: "toan", fullNameVN: "LÊ NGỌC TOÁN", idNo: "001090000777", issuedDate: "15/08/2024" },
      { id: "thang", fullNameVN: "PHẠM VĂN THẮNG", idNo: "001090000888", issuedDate: "15/08/2024" }
    ];
    const norm = Array.from(sb.normalizeCustomDepositorsList(mixed));
    assert.equal(norm.length, 52);
    assert.ok(norm.some(x => x.id === "toan") && norm.some(x => x.id === "thang"));

    // 51st non-preset custom depositor is blocked
    setDepForm("", "BLOCKED FIFTY FIRST", "001099000999");
    await sb.saveCustomDepositorFromForm();
    assert.equal(Array.from(sb.getCustomDepositors()).filter(x => x.id !== "toan" && x.id !== "thang").length, 50);

    // Remove 1 custom depositor -> 49 custom + 2 presets = 51 -> adding 1 new custom depositor succeeds
    sb.uiConfirm = async () => true;
    await sb.deleteCustomDepositor("dep_cap_0");
    assert.equal(Array.from(sb.getCustomDepositors()).filter(x => x.id !== "toan" && x.id !== "thang").length, 49);
    setDepForm("", "ALLOWED FIFTIETH", "001099000500");
    await sb.saveCustomDepositorFromForm();
    assert.equal(Array.from(sb.getCustomDepositors()).filter(x => x.id !== "toan" && x.id !== "thang").length, 50);
  } finally {
    m.depositorKey = origDepKey;
    ls.removeItem("hni23_custom_depositors_v1");
  }
});

test("M3-STATE-HARDEN-1: sparse Array(9), optimalSplit string probe, prototype staff/day guards, renderDay XSS, and switchTab guards", () => {
  const m = sb.ensureMonth();
  const savedDay5 = JSON.stringify(m.days[5] || null);
  const origMergeBM = m.mergeSplitBM;
  const origMergeDV = m.mergeSplitDV;
  const origTab = vm.runInContext("currentTab", sb);
  try {
    vm.runInContext(`cloudUser = null; cloudServerRole = null;`, sb);
    m.days[5] = sb.createEmptyDay();
    m.days[5].staffDenoms[0] = [2, 0, 0, 0, 0, 0, 0, 0, 0];
    m.days[5].splitBM = new Array(9);
    m.days[5].splitDV = new Array(9);

    const c5 = sb.calcDay(5);
    assert.equal(Number.isNaN(c5.remDenoms[0]), false, "calcDay must not leak NaN from sparse splitBM");
    assert.equal(Number.isNaN(c5.diffSplitDV), false);

    m.mergeFrom = 5;
    m.mergeTo = 5;
    m.mergeSplitBM = new Array(9);
    m.mergeSplitDV = new Array(9);
    const mergeHtml = sb.renderMergeView();
    assert.equal(mergeHtml.includes("NaN"), false, "renderMergeView must not emit NaN from sparse mergeSplitBM");

    const slipHtml = sb.renderMBDepositSlip({
      kind: "bm",
      dateStr: "05/12/2026",
      splitArr: new Array(9),
      sumAmount: 0,
      targetAmount: 0,
      diffAmount: 0,
      remDenoms: Array(9).fill(0),
      isMerge: false,
      dayNum: 5,
      disAttr: ""
    });
    assert.equal(slipHtml.includes("NaN"), false);

    // optimalSplit & autoSplit ignore string indexing ("123") and small fractional targets
    assert.deepEqual(Array.from(sb.optimalSplit("123", 100000)), Array(9).fill(0));
    assert.deepEqual(Array.from(sb.autoSplit("123", 100000)), Array(9).fill(0));
    assert.deepEqual(Array.from(sb.optimalSplit([1, 0, 0, 0, 0, 0, 0, 0, 0], 0.4)), Array(9).fill(0));

    // getEffectiveStaffForDay & hasStaffDayData & getMgrReceiptStatus reject prototype keys
    const badEff = sb.getEffectiveStaffForDay(m, 5, "constructor");
    assert.notEqual(badEff.name, "Array");
    assert.equal(badEff.name, "NV");
    assert.equal(sb.hasStaffDayData("__proto__", 0), false);
    assert.equal(sb.hasStaffDayData(5, "constructor"), false);
    assert.equal(sb.getMgrReceiptSig("__proto__"), "");
    assert.equal(sb.getMgrReceiptStatus("__proto__").d, null);

    // renderDay normalizes "05" and escapes XSS in invalid dayNum
    m.days[5].vals.erp[0] = 123000;
    const html05 = sb.renderDay("05");
    assert.ok(html05.includes('data-smart-day="5"'));
    const xssDayHtml = sb.renderDay("<img src=x onerror=alert(1)>");
    assert.equal(xssDayHtml.includes("<img"), false);
    assert.ok(xssDayHtml.includes("&lt;img"));

    // switchTab rejects null/arbitrary strings and normalizes "day-05"
    sb.switchTab("day-05");
    assert.equal(vm.runInContext("currentTab", sb), "day-5");
    sb.switchTab(null);
    sb.switchTab("bad-tab");
    sb.switchTab("day-99");
    assert.equal(vm.runInContext("currentTab", sb), "day-5");

    // isValidDayKey rejects non-string/non-number
    assert.equal(sb.isValidDayKey(["5"]), false);
    assert.equal(sb.isValidDayKey({}), false);
    assert.equal(sb.isValidDayKey("5"), true);

    // dedupeDayDataSilent strips empty key "" in dayStaffOverrides & __proto__ in calcLog
    const dirtyD = sb.createEmptyDay();
    dirtyD.dayStaffOverrides[""] = { name: "Ghost" };
    dirtyD.dayStaffOverrides["0"] = { name: "Valid" };
    dirtyD.calcLog["erp-0"] = [{ time: "10:00", expr: "1+1", result: 2 }];
    Object.defineProperty(dirtyD.calcLog, "__proto__", { value: ["bad"], enumerable: true, configurable: true });
    sb.dedupeDayDataSilent(dirtyD);
    assert.equal(Object.prototype.hasOwnProperty.call(dirtyD.dayStaffOverrides, ""), false);
    assert.ok(dirtyD.dayStaffOverrides["0"]);

    // isSecCollapsed / toggleSecCollapse reject unknown keys
    assert.equal(sb.isSecCollapsed("__proto__"), false);
    sb.toggleSecCollapse("toString");
  } finally {
    m.days[5] = savedDay5 !== "null" ? JSON.parse(savedDay5) : sb.createEmptyDay();
    m.mergeSplitBM = origMergeBM;
    m.mergeSplitDV = origMergeDV;
    vm.runInContext(`currentTab = ${JSON.stringify(origTab)};`, sb);
  }
});

test("M3-UI-CSS-6: mobile <=640px day-action-menu, acting-as-staff #featureDropdownMenu, toast/tip guards, and 12px modal table floor", () => {
  const baseCss = readCss(ROOT, "base");
  const v64Css = fs.readFileSync(path.join(ROOT, "src/css/theme.css"), "utf8");

  // Desktop rules remain intact
  assert.match(baseCss, /\.day-action-dd-wrap\s*\{\s*position:\s*relative;/);
  assert.match(baseCss, /\.day-action-menu\.align-right\s*\{\s*left:\s*auto;\s*right:\s*0;/);

  // Modal tables >= 12px floor (no 11.5px)
  assert.equal(/#cardDetailModal[^}]*11\.5px/.test(baseCss), false);
  assert.equal(/#cardPickModal\s+td,\s*#cardPickModal\s+th\s*\{[^}]*11\.5px/.test(baseCss), false);
  assert.ok(baseCss.includes("font-size: clamp(12px, 0.92vw, 14px);"));

  // Base CSS <=640px fixes
  // Menu mặc định bám mép phải; khi đóng vai NV thì bám mép trái (luật ở theme.css, kiểm bên dưới).
  assert.match(baseCss, /#featureDropdownMenu\s*\{\s*left:\s*auto;\s*right:\s*0;[^}]*\}/);
  const mobDdStart = baseCss.indexOf(".day-action-menu {\n        left: 8px;");
  const mobMediaStart = baseCss.lastIndexOf("@media (max-width: 640px) {", mobDdStart);
  assert.ok(mobMediaStart >= 0 && mobDdStart > mobMediaStart);
  const baseMobDdBlock = baseCss.slice(mobMediaStart, mobMediaStart + 900);
  assert.match(baseMobDdBlock, /\.upload-bar\s*\{\s*position:\s*relative;\s*\}/);
  assert.match(baseMobDdBlock, /\.day-action-dd-wrap\s*\{\s*position:\s*static;\s*\}/);
  assert.match(baseMobDdBlock, /\.day-action-menu\s*\{[^}]*left:\s*8px(?:(?:\s*!important)?)?;[^}]*right:\s*auto(?:(?:\s*!important)?)?;[^}]*min-width:\s*0(?:(?:\s*!important)?)?;[^}]*width:\s*min\(360px,\s*calc\(100%\s*-\s*16px\)\)(?:(?:\s*!important)?)?;[^}]*max-width:\s*calc\(100vw\s*-\s*24px\)(?:(?:\s*!important)?)?;/s);
  assert.match(baseMobDdBlock, /\.day-action-menu\.align-right\s*\{\s*left:\s*auto(?:(?:\s*!important)?)?;\s*right:\s*8px(?:(?:\s*!important)?)?;\s*\}/);
  assert.match(baseMobDdBlock, /\.day-dd-btn\s*>\s*div\s*\{\s*min-width:\s*0;\s*\}/);
  assert.match(baseMobDdBlock, /\.calc-preview-tip\s*\{[^}]*max-width:\s*calc\(100vw\s*-\s*16px\)/);
  assert.match(baseMobDdBlock, /\.hni-toast\s*\{[^}]*max-width:\s*calc\(100vw\s*-\s*24px\);\s*right:\s*12px;/);

  // V6.4 theme @media screen and (max-width: 640px) parity
  const v64Screen640 = v64Css.slice(v64Css.indexOf("@media screen and (max-width: 640px)"));
  assert.match(v64Screen640, /html body main#app \.upload-bar\s*\{[^}]*position:\s*relative;/);
  assert.match(v64Screen640, /html body main#app \.upload-bar \.day-action-dd-wrap\s*\{\s*position:\s*static;\s*\}/);
  assert.match(v64Screen640, /html body main#app \.upload-bar \.day-action-menu\s*\{[^}]*left:\s*8px(?:(?:\s*!important)?)?;[^}]*right:\s*auto(?:(?:\s*!important)?)?;[^}]*min-width:\s*0(?:(?:\s*!important)?)?;[^}]*width:\s*min\(360px,\s*calc\(100%\s*-\s*16px\)\)(?:(?:\s*!important)?)?;/);
  assert.match(v64Screen640, /html body main#app \.upload-bar \.day-action-menu\.align-right\s*\{\s*left:\s*auto(?:(?:\s*!important)?)?;\s*right:\s*8px(?:(?:\s*!important)?)?;\s*\}/);
  assert.match(v64Screen640, /html body\.acting-as-staff #featureDropdownMenu\s*\{\s*left:\s*0(?:(?:\s*!important)?)?;\s*right:\s*auto(?:(?:\s*!important)?)?;\s*\}/);
});

// ==================== Iteration 4 Regression Tests ====================

test("M3-CUR-2: fullwidth hasCalcOperator/isCalcInputDirty, unit-suffixed 50kđ/1tr5đ, and strict rejection of 1đ50 and vnd + 50000", () => {
  for (const fwExpr of ["５０ｋ", "５０＋２０", "đ５０ｋ", "５０.０００＋２０.０００", "５０．０００＋２０．０００", "50kđ", "1tr5đ"]) {
    assert.equal(sb.hasCalcOperator(fwExpr), true, `hasCalcOperator(${fwExpr}) must be true`);
    assert.equal(sb.isCalcInputDirty({ dataset: { calc: "1", raw: "0", prevVal: "0" }, value: fwExpr }), true, `isCalcInputDirty(${fwExpr}) must be true`);
  }
  assert.equal(sb.hasCalcOperator("−５０．０００"), false);
  assert.equal(sb.isCalcInputDirty({ dataset: { calc: "1", raw: "0", prevVal: "0" }, value: "−５０．０００" }), true);
  assert.equal(sb.isCalcInputDirty({ dataset: { calc: "1", raw: "50000", prevVal: "50000" }, value: "đ５０．０００" }), false);

  for (const [okExpr, exp] of [
    ["５０ｋ", 50000],
    ["５０＋２０", 70],
    ["đ５０ｋ", 50000],
    ["５０.０００＋２０.０００", 70000],
    ["50kđ", 50000],
    ["1tr5đ", 1500000],
    ["50kđ + 20kđ", 70000],
    ["(50k + 20k) đ", 70000],
    ["đo\u0302\u0300ng50.000", 50000]
  ]) {
    const ev = sb.evalMoneyExpression(okExpr, 0);
    assert.equal(ev.ok, true, `evalMoneyExpression(${okExpr}) ok`);
    assert.equal(ev.value, exp, `evalMoneyExpression(${okExpr}) value`);
  }

  for (const badExpr of ["1đ50", "50đ50", "50vnd50", "50dong50", "50đồng50", "vnd + 50000", "đ + 50000", "vnd - 50000", "vnd(50000)", "địa50", "abvnd50"]) {
    assert.equal(sb.parseCalcDisplayToRaw(badExpr), 0, `parseCalcDisplayToRaw(${badExpr}) must be 0`);
    const ev = sb.evalMoneyExpression(badExpr, 0);
    assert.equal(ev.ok, false, `evalMoneyExpression(${badExpr}) must fail`);
    const norm = sb.normalizeCalcExpr(badExpr, 0);
    assert.ok(Number.isNaN(sb.evalSafeArithmetic(norm.expr)), `normalizeCalcExpr(${badExpr}) must not evaluate`);
  }
});

test("M3-RACE-1: post-await manager-to-staff role-flip races abort cleanly in updVal, depositor forms, and staff confirms", async () => {
  const ls = vm.runInContext("localStorage", sb);
  const m = sb.ensureMonth();
  const savedDay5 = JSON.stringify(m.days[5] || null);
  const origDepKey = m.depositorKey;
  const origConfirm = sb.uiConfirm;
  try {
    // 1. updVal('ck_dv') role flip manager -> staff mid-await uiConfirm
    vm.runInContext(`cloudUser = { uid: "u_r", email: "ql@hni23.vn" }; cloudServerRole = "manager"; cloudStaffPinnedSlot = null; managerActAsStaffSlot = -1; managerPreviewStaffMode = false;`, sb);
    m.days[5] = sb.createEmptyDay();
    const ckItem = { date: "05/12/2026", counterAcc: "001", ref: "FT_R1", amount: 200000, desc: "Race" };
    const ckId = sb.ckItemBaseId(ckItem);
    m.days[5].vals.ck_dv[0] = 200000;
    m.days[5].ckDvReport = { items: [ckItem], total: 200000 };
    m.days[5].ckClaims[0] = [ckId];
    const ckEl = createRichElMock("", "INPUT");
    ckEl.dataset = { calc: "1", raw: "200000", prevVal: "200000" };
    ckEl.value = "200.000";
    sb.uiConfirm = async () => {
      vm.runInContext(`cloudServerRole = "staff"; cloudStaffPinnedSlot = 0;`, sb);
      return true;
    };
    await sb.updVal(5, "ck_dv", 0, "0", ckEl);
    assert.equal(m.days[5].vals.ck_dv[0], 200000, "ck_dv must not mutate if role flipped to staff during await");
    assert.deepEqual(Array.from(m.days[5].ckClaims[0]), [ckId]);
    assert.equal(ckEl.dataset.raw, "200000");
    assert.equal(ckEl.dataset.prevVal, "200000");
    assert.equal(ckEl.value, "200.000");
    assert.equal(ckEl.dataset.resolvedOnce, undefined);

    // 2. saveCustomDepositorFromForm role flip manager -> staff mid-await short-CCCD uiConfirm
    ls.removeItem("hni23_custom_depositors_v1");
    vm.runInContext(`cloudServerRole = "manager"; cloudStaffPinnedSlot = null;`, sb);
    m.depositorKey = "toan";
    sb.document.getElementById("depEditId").value = "";
    sb.document.getElementById("depInpName").value = "RACE DEP";
    sb.document.getElementById("depInpIdNo").value = "12345"; // triggers uiConfirm
    sb.document.getElementById("depInpDate").value = "15/08/2024";
    sb.uiConfirm = async () => {
      vm.runInContext(`cloudServerRole = "staff"; cloudStaffPinnedSlot = 0;`, sb);
      return true;
    };
    await sb.saveCustomDepositorFromForm();
    assert.equal(sb.getCustomDepositors().length, 0, "Depositor must not be saved if role flipped to staff during await");
    assert.equal(m.depositorKey, "toan");

    // 3. deleteCustomDepositor role flip manager -> staff mid-await uiConfirm
    vm.runInContext(`cloudServerRole = "manager"; cloudStaffPinnedSlot = null;`, sb);
    sb.saveCustomDepositors([{ id: "dep_race_1", fullNameVN: "STAY DEP", idNo: "001099000111", issuedDate: "15/08/2024" }], true);
    sb.uiConfirm = async () => {
      vm.runInContext(`cloudServerRole = "staff";`, sb);
      return true;
    };
    await sb.deleteCustomDepositor("dep_race_1");
    assert.equal(sb.getCustomDepositors().length, 1, "Depositor must not be deleted if role flipped to staff during await");

    // 4. unlockMyStaffConfirmToEdit role flip staff -> manager mid-await uiConfirm
    vm.runInContext(`cloudServerRole = "staff"; cloudStaffPinnedSlot = 0; currentTab = "day-5";`, sb);
    m.days[5].staffConfirms[0] = { ts: 1000, time: "10:00", who: "nv@hni23.vn", sig: "0|0" };
    sb.uiConfirm = async () => {
      vm.runInContext(`cloudServerRole = "manager"; cloudStaffPinnedSlot = null;`, sb);
      return true;
    };
    await sb.unlockMyStaffConfirmToEdit(5);
    assert.ok(m.days[5].staffConfirms[0], "Role flip to manager during await must not clear staffConfirms");
  } finally {
    sb.uiConfirm = origConfirm;
    m.days[5] = savedDay5 !== "null" ? JSON.parse(savedDay5) : sb.createEmptyDay();
    m.depositorKey = origDepKey;
    ls.removeItem("hni23_custom_depositors_v1");
    vm.runInContext(`cloudUser = null; cloudServerRole = null; cloudStaffPinnedSlot = null; managerActAsStaffSlot = -1; managerPreviewStaffMode = false;`, sb);
  }
});

test("M3-META-2: populateClearDataDropdowns & executeClearDataAction survive non-string d.note, ensureMonth repairs d.note/satSubmit, and updateCalcPreviewTip clamps sequentially", () => {
  const m = sb.ensureMonth();
  const savedDay5 = JSON.stringify(m.days[5] || null);
  const origEnsureMonth = sb.ensureMonth;
  try {
    vm.runInContext(`cloudUser = null; cloudServerRole = null;`, sb);
    m.days[5] = sb.createEmptyDay();

    // 1. ensureMonth coerces polluted non-string d.note & d.satSubmit cleanly
    m.days[5].note = { bad: 1 };
    m.days[5].satSubmit = { bad: 1 };
    sb.ensureMonth();
    assert.equal(m.days[5].note, "");
    assert.equal(m.days[5].satSubmit, "");

    // 2. Even if d.note in memory is polluted to an object bypassing ensureMonth, populateClearDataDropdowns & executeClearDataAction do not throw
    const pollutedDay5 = { ...sb.createEmptyDay(), note: { bad: 1 } };
    const pollutedMonth = { ...m, days: { ...m.days, 5: pollutedDay5 } };
    sb.ensureMonth = () => pollutedMonth;
    assert.doesNotThrow(() => {
      sb.populateClearDataDropdowns(5, 0);
      sb.switchClearDataTab("day");
      sb.document.getElementById("clearWholeDaySel").value = "5";
      sb.executeClearDataAction();
    });
    sb.ensureMonth = origEnsureMonth;

    // 3. updateCalcPreviewTip resets left & maxWidth before measuring sequential short -> long inputs
    const tip = sb.document.getElementById("calcPreviewTip");
    sb.innerWidth = 320;
    sb.innerHeight = 568;
    tip.getBoundingClientRect = () => {
      const leftPx = parseFloat(tip.style.left) || 0;
      const maxW = parseFloat(tip.style.maxWidth) || (320 - leftPx);
      const naturalW = tip.innerHTML.length > 80 ? 280 : 140;
      const w = Math.min(naturalW, maxW);
      return { left: leftPx, top: parseFloat(tip.style.top) || 0, width: w, height: naturalW > 200 ? 50 : 28, right: leftPx + w };
    };
    const fakeInp = createRichElMock("", "INPUT");
    fakeInp.dataset = { calc: "1", raw: "0", prevVal: "0" };
    fakeInp.getBoundingClientRect = () => ({ left: 121.5, top: 200, bottom: 230, right: 240, width: 118.5, height: 30 });

    fakeInp.value = "+50k";
    sb.updateCalcPreviewTip(fakeInp);
    const r1 = tip.getBoundingClientRect();
    assert.ok(r1.left >= 8 && r1.right <= 312);

    fakeInp.value = "+123.456.789 + 987.654.321 - 111.222";
    sb.updateCalcPreviewTip(fakeInp);
    const r2 = tip.getBoundingClientRect();
    assert.ok(r2.left >= 8 && r2.right <= 312, `Expected sequential long tip right <= 312, got ${r2.right}`);
    assert.equal(tip.style.right, "auto");
  } finally {
    sb.ensureMonth = origEnsureMonth;
    m.days[5] = savedDay5 !== "null" ? JSON.parse(savedDay5) : sb.createEmptyDay();
  }
});

test("M3-UI-CSS-7: global .calc-preview-tip & .hni-toast wrapping/max-width and legacy .day-pill.active .dp-dow #ffffff contrast", () => {
  const baseCss = readCss(ROOT, "base");

  const toastBlock = baseCss.slice(baseCss.indexOf(".hni-toast {"), baseCss.indexOf(".hni-toast.show {"));
  assert.match(toastBlock, /max-width:\s*calc\(100vw\s*-\s*36px\)/);
  assert.match(toastBlock, /overflow-wrap:\s*anywhere/);
  assert.match(toastBlock, /word-break:\s*break-word/);
  assert.match(toastBlock, /box-sizing:\s*border-box/);

  const tipBlock = baseCss.slice(baseCss.indexOf(".calc-preview-tip {"), baseCss.indexOf(".calc-preview-tip.is-err {"));
  assert.match(tipBlock, /max-width:\s*calc\(100vw\s*-\s*16px\)/);
  assert.match(tipBlock, /white-space:\s*normal/);
  assert.match(tipBlock, /overflow-wrap:\s*anywhere/);
  assert.match(tipBlock, /word-break:\s*break-word/);
  assert.match(tipBlock, /box-sizing:\s*border-box/);
  assert.equal(/white-space:\s*nowrap/.test(tipBlock), false);

  const activePillStart = baseCss.indexOf(".tabs-bar .day-pill.active .dp-dow");
  const activePillChunk = baseCss.slice(activePillStart, activePillStart + 100);
  assert.match(activePillChunk, /color:\s*#ffffff(?:\s*!important)?/);
  assert.equal(activePillChunk.includes("#fde047"), false);
});

test("M3-ADDENDUM-1: T2-F22-02/05 flushActiveInputBeforeAction no recursion, T2-F19-04 updMergeRange DOM reset, and Perm 9 buildCompactDbForStorage", () => {
  const ls = vm.runInContext("localStorage", sb);
  const origDocActive = sb.document.activeElement;
  const origRenderApp = sb.renderApp;
  const origDb = vm.runInContext("db", sb);
  const origY = vm.runInContext("currentYear", sb);
  const origM = vm.runInContext("currentMonth", sb);
  const origTab = vm.runInContext("currentTab", sb);
  try {
    // 1. T2-F22-02 / T2-F22-05: isCalcInputDirty & onCalMonthYearChange do not recurse when year/month controls are activeElement
    for (const [id, tag] of [["inpYear", "INPUT"], ["calInpYear", "INPUT"], ["selMonth", "SELECT"], ["calSelMonth", "SELECT"]]) {
      const el = sb.document.getElementById(id);
      el.tagName = tag;
      el.type = tag === "INPUT" ? "number" : "select-one";
      el.value = "25";
      el.dataset = {};
      assert.equal(sb.isCalcInputDirty(el), false, `isCalcInputDirty(#${id}) must be false`);
    }
    const calInp = sb.document.getElementById("calInpYear");
    calInp.tagName = "INPUT";
    calInp.type = "number";
    calInp.value = "25";
    sb.document.getElementById("calSelMonth").value = "3";
    let changeRuns = 0;
    calInp.addEventListener("change", () => {
      changeRuns++;
      if (changeRuns > 5) throw new Error("Infinite recursion in calInpYear change");
      sb.onCalMonthYearChange();
    });
    sb.document.activeElement = calInp;
    calInp.dispatchEvent({ type: "change" });
    assert.equal(changeRuns, 1);
    assert.equal(vm.runInContext("currentYear", sb), 2025);
    assert.equal(String(calInp.value), "2025");
    assert.equal(String(sb.document.getElementById("inpYear").value), "2025");

    // 2. T2-F19-04: updMergeRange resets stale '31' in Feb 2026 DOM input when clamped result matches stored 28
    vm.runInContext(`currentYear = 2026; currentMonth = 2; cloudUser = null; cloudServerRole = null;`, sb);
    const mFeb = sb.ensureMonth();
    mFeb.mergeFrom = 28;
    mFeb.mergeTo = 28;
    const fEl = createRichElMock("", "INPUT");
    const tEl = createRichElMock("", "INPUT");
    fEl.value = "28";
    tEl.value = "31";
    sb._queryMap.set('[data-fid="merge-from"]', fEl);
    sb._queryMap.set('[data-fid="merge-to"]', tEl);
    let renderCount = 0;
    sb.renderApp = () => { renderCount++; };
    sb.updMergeRange("mergeTo", "31");
    assert.equal(tEl.value, "28");
    assert.equal(renderCount, 1);

    tEl.value = "abc";
    sb.updMergeRange("mergeTo", "abc");
    assert.equal(tEl.value, "28");
    assert.equal(renderCount, 2);

    // 3. Perm 9: buildCompactDbForStorage preserves inactive month explicitly reverted to DEFAULT_STAFF when prior month has custom staff
    const defStaff = JSON.parse(JSON.stringify(vm.runInContext("DEFAULT_STAFF", sb)));
    const customStaff = JSON.parse(JSON.stringify(defStaff));
    customStaff[0].name = "TenMoi10";
    vm.runInContext(`
      currentYear = 2026; currentMonth = 12;
      db = {
        "2026-10": { defaultSatSubmit: "Có", depositorKey: "toan", prevERP: 0, prevDV: 0, holidays: [], staff: ${JSON.stringify(customStaff)}, mergeFrom: 1, mergeTo: 1, days: {} },
        "2026-11": { defaultSatSubmit: "Có", depositorKey: "toan", prevERP: 0, prevDV: 0, holidays: [], staff: ${JSON.stringify(defStaff)}, mergeFrom: 1, mergeTo: 1, days: {} },
        "2026-12": { defaultSatSubmit: "Có", depositorKey: "toan", prevERP: 0, prevDV: 0, holidays: [], staff: ${JSON.stringify(defStaff)}, mergeFrom: 1, mergeTo: 1, days: {} }
      };
    `, sb);
    ls.setItem("hni23_pending_dirty_meta_v1", JSON.stringify(["2026-11"]));
    ls.setItem("hni23_pending_reset_months_v1", JSON.stringify(["2026-11"]));
    const compactPending = sb.buildCompactDbForStorage(vm.runInContext("db", sb));
    assert.ok(compactPending["2026-11"], "Perm 9: inactive 2026-11 with pending dirty meta must survive buildCompactDbForStorage");

    // Even after pending dirty/reset tracking clears, 2026-11 differing from 2026-10's custom staff survives
    ls.removeItem("hni23_pending_dirty_meta_v1");
    ls.removeItem("hni23_pending_reset_months_v1");
    const compactPostSync = sb.buildCompactDbForStorage(vm.runInContext("db", sb));
    assert.ok(compactPostSync["2026-11"], "2026-11 reverted to DEFAULT_STAFF must not be dropped when 2026-10 has TenMoi10");
  } finally {
    sb._queryMap.delete('[data-fid="merge-from"]');
    sb._queryMap.delete('[data-fid="merge-to"]');
    sb.document.activeElement = origDocActive;
    sb.renderApp = origRenderApp;
    ls.removeItem("hni23_pending_dirty_meta_v1");
    ls.removeItem("hni23_pending_reset_months_v1");
    sb.__origDb = origDb;
    vm.runInContext(`db = __origDb; currentYear = ${origY}; currentMonth = ${origM}; currentTab = ${JSON.stringify(origTab)};`, sb);
    delete sb.__origDb;
  }
});

// ==================== Built Output Parity ====================

test("M3-BUILD-1: built output embeds M3 fixes and preserves bundle artifacts when HNI23_BUILD_HTML is provided", () => {
  const builtHtmlPath = process.env.HNI23_BUILD_HTML;
  if (!builtHtmlPath || !fs.existsSync(builtHtmlPath)) return;

  const outDir = path.dirname(builtHtmlPath);
  // V23.2: mã app nằm ở app-core.js; V25.4: phần ít dùng (bảng người nộp tiền, đặt mật khẩu...) nằm ở các khối tải lười
  const html = ["index.html", "app-core.js", "chunk-reports.js", "chunk-export.js", "chunk-admin.js", "chunk-setup.js"]
    .map((fn) => fs.readFileSync(fn === "index.html" ? builtHtmlPath : path.join(outDir, fn), "utf8")).join("\n");

  const curVer = vm.runInContext("APP_VERSION", sb);
  const escVer = curVer.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  assert.match(html, new RegExp(`const APP_VERSION\\s*=\\s*"${escVer}";`));
  assert.ok(html.includes("data-dep-id="));
  assert.ok(html.includes("Mật khẩu mới (tối thiểu 6 ký tự):"));
  assert.equal(html.includes("tối thiểu 4 ký tự"), false);
  assert.match(html, /fr\.setAttribute\("sandbox",\s*"allow-scripts allow-modals allow-downloads"\)/);
  assert.ok(html.includes(".staff-confirm-fab .ui-ico"));
  assert.ok(html.includes("body.has-fab #lateSubmitChip"));
  assert.ok(html.includes("body.has-back-btn #mgrSessionChip"));
  assert.ok(html.includes(".day-action-dd-wrap"));
  assert.ok(html.includes("body.acting-as-staff #featureDropdownMenu"));
  assert.ok(html.includes("clamp(12px,0.92vw,14px)") || html.includes("clamp(12px, 0.92vw, 14px)"));
  assert.ok(html.includes("!toRoiFrame.contentWindow"));
  assert.ok(html.includes("isPresetEdit"));
  assert.ok(html.includes("(?<![a-zA-ZÀ-ỹ_])"));
  assert.ok(html.includes("stripCurrencyTokens"));
  assert.ok(html.includes("safeDayForMeaningfulCheck"));
  assert.ok(html.includes("overflow-wrap:anywhere") || html.includes("overflow-wrap: anywhere"));

  for (const f of ["index.html", "sw.js", "manifest.webmanifest", "toroi.b64", "apple-touch-icon.png", "icon-192.png", "icon-512.png", "icon-maskable-512.png"]) {
    assert.ok(fs.existsSync(path.join(outDir, f)), `Expected built asset ${f}`);
  }
});

test("M3-UI-CSS-8: .day-pill and .cal-cell scope :hover behind pointer:fine and preserve .active color contrast", () => {
  const baseCss = readCss(ROOT, "base");
  const v64Css = fs.readFileSync(path.join(ROOT, "src/css/theme.css"), "utf8");

  assert.match(v64Css, /@media\s*\(hover:\s*hover\)\s*and\s*\(pointer:\s*fine\)\s*\{\s*html body \.tabs-bar \.day-pill:not\(\.active\):not\(:disabled\):hover\b/);
  assert.match(v64Css, /html body \.tabs-bar \.day-pill\.active:hover[\s\S]*?background-color:\s*#1d4ed8(?:\s*!important)?/);
  assert.match(v64Css, /html body \.tabs-bar \.day-pill\.active:hover\s+\.dp-dow\s*\{\s*color:\s*#ffffff(?:\s*!important)?;\s*\}/);
  assert.match(baseCss, /@media\s*\(hover:\s*hover\)\s*and\s*\(pointer:\s*fine\)\s*\{\s*\.tabs-bar \.day-pill:not\(\.active\):not\(:disabled\):hover\b/);
  assert.match(baseCss, /@media\s*\(hover:\s*hover\)\s*and\s*\(pointer:\s*fine\)\s*\{\s*\.cal-cell:not\(\.active\):not\(\.empty\):hover\b/);
});

test("M3-V12.3-IDB-1: IndexedDB primary storage migrates V12.2 localStorage and survives QuotaExceededError", async () => {
  const idbData = new Map();
  const mockIdbFactory = {
    open(name, ver) {
      const req = { result: null, error: null, onupgradeneeded: null, onsuccess: null, onerror: null };
      const storeNames = { contains: (n) => n === "kv" };
      const dbObj = {
        objectStoreNames: storeNames,
        createObjectStore() {},
        transaction() {
          const tx = {
            oncomplete: null,
            onerror: null,
            objectStore() {
              return {
                get(k) {
                  const gReq = { result: idbData.has(k) ? idbData.get(k) : undefined, onsuccess: null, onerror: null };
                  Promise.resolve().then(() => { if (gReq.onsuccess) gReq.onsuccess(); });
                  return gReq;
                },
                put(v, k) {
                  const pReq = { result: k, onsuccess: null, onerror: null };
                  idbData.set(k, v);
                  Promise.resolve().then(() => {
                    if (pReq.onsuccess) pReq.onsuccess();
                    if (tx.oncomplete) tx.oncomplete();
                  });
                  return pReq;
                },
                delete(k) {
                  idbData.delete(k);
                  const dReq = { onsuccess: null, onerror: null };
                  Promise.resolve().then(() => {
                    if (dReq.onsuccess) dReq.onsuccess();
                    if (tx.oncomplete) tx.oncomplete();
                  });
                  return dReq;
                },
                clear() {
                  idbData.clear();
                  const cReq = { onsuccess: null, onerror: null };
                  Promise.resolve().then(() => {
                    if (cReq.onsuccess) cReq.onsuccess();
                    if (tx.oncomplete) tx.oncomplete();
                  });
                  return cReq;
                }
              };
            }
          };
          return tx;
        }
      };
      Promise.resolve().then(() => {
        req.result = dbObj;
        if (req.onupgradeneeded) req.onupgradeneeded({ target: req });
        if (req.onsuccess) req.onsuccess({ target: req });
      });
      return req;
    }
  };

  const ls = vm.runInContext("localStorage", sb);
  const origSetItem = ls.setItem.bind(ls);
  const origIdb = vm.runInContext("typeof indexedDB !== 'undefined' ? indexedDB : undefined", sb);
  const origAvail = vm.runInContext("_hniIdbAvailable", sb);
  const origDb = vm.runInContext("db", sb);
  try {
    sb.__mockIdb = mockIdbFactory;
    vm.runInContext("indexedDB = __mockIdb; _hniIdbPromise = null; _hniIdbAvailable = true;", sb);
    delete sb.__mockIdb;
    ls.removeItem(vm.runInContext("LOCAL_STORAGE_META_KEY", sb));

    const legacyPayload = {
      "2026-12": {
        defaultSatSubmit: "Có",
        depositorKey: "toan",
        prevERP: 0,
        prevDV: 0,
        holidays: [],
        staff: JSON.parse(JSON.stringify(vm.runInContext("DEFAULT_STAFF", sb))),
        days: { 7: { ...sb.createEmptyDay(), note: "Migrated from V12.2 localStorage" } }
      }
    };
    ls.setItem(vm.runInContext("STORAGE_KEY", sb), JSON.stringify(legacyPayload));
    vm.runInContext("db = {};", sb);

    await sb.hydrateDbFromIndexedDB();
    const migratedDb = vm.runInContext("db", sb);
    assert.equal(migratedDb["2026-12"].days[7].note, "Migrated from V12.2 localStorage");
    const dbKey = "db::" + sb.getActiveLocalStoreScopeId();
    const persistedRaw = idbData.get(dbKey);
    assert.ok(persistedRaw && persistedRaw.db && persistedRaw.db["2026-12"].days[7].note === "Migrated from V12.2 localStorage");

    // Simulate QuotaExceededError on localStorage -> falls back to compact __idbPrimary stub while full data stays in IndexedDB
    ls.setItem = (k, v) => {
      if (k === vm.runInContext("STORAGE_KEY", sb) && String(v).length > 400) {
        const err = new Error("QuotaExceededError");
        err.name = "QuotaExceededError";
        throw err;
      }
      return origSetItem(k, v);
    };
    vm.runInContext(`db["2026-12"].days[7].vals.erp[0] = 950000; db["2026-12"].days[7].note = "Big IDB only note"; saveDB("2026-12/day/7");`, sb);
    await sb.flushPendingIdbWrites();

    const stub = JSON.parse(ls.getItem(vm.runInContext("STORAGE_KEY", sb)));
    assert.equal(stub.__idbPrimary, true, "Quota fallback writes compact __idbPrimary stub to localStorage");
    const afterQuotaIdb = idbData.get(dbKey);
    assert.equal(afterQuotaIdb.db["2026-12"].days[7].vals.erp[0], 950000);
    const eng = sb.getStorageEngineStatus();
    assert.equal(eng.engine, "IndexedDB");
    assert.equal(eng.idbReady, true);
  } finally {
    ls.setItem = origSetItem;
    sb.__origDb = origDb;
    sb.__origIdb = origIdb;
    sb.__origAvail = origAvail;
    vm.runInContext("db = __origDb; if (__origIdb === undefined) { delete globalThis.indexedDB; } else { indexedDB = __origIdb; } _hniIdbPromise = null; _hniIdbAvailable = __origAvail;", sb);
    delete sb.__origDb;
    delete sb.__origIdb;
    delete sb.__origAvail;
  }
});

test("M3-V12.3-PLG-1: Pre-Lock Guard allows blank days 1-click lock, blocks unresolved diffs/MB split, and clears after quick-fixes", async () => {
  const origDb = vm.runInContext("db", sb);
  const origY = vm.runInContext("currentYear", sb);
  const origM = vm.runInContext("currentMonth", sb);
  const origTab = vm.runInContext("currentTab", sb);
  try {
    vm.runInContext(`
      cloudUser = null; cloudServerRole = null;
      currentYear = 2026; currentMonth = 12; currentTab = "day-10";
      db = {
        "2026-12": {
          defaultSatSubmit: "Có",
          depositorKey: "toan",
          prevERP: 0,
          prevDV: 0,
          holidays: [],
          staff: JSON.parse(JSON.stringify(DEFAULT_STAFF)),
          mergeFrom: 1,
          mergeTo: 1,
          days: {}
        }
      };
      for (let i = 1; i <= 31; i++) db["2026-12"].days[i] = createEmptyDay();
    `, sb);

    // 1. Blank day 10 -> allClear === true & locks immediately in 1 click
    const chkBlank = sb.buildPreLockChecklist(10);
    assert.equal(chkBlank.allClear, true);
    sb.toggleDayLock(10);
    assert.equal(vm.runInContext("db['2026-12'].days[10].locked", sb), true);

    // 2. Populated day 11 with unapproved cash diff & unsplit MB -> Pre-Lock Guard blocks direct lock
    vm.runInContext(`
      currentTab = "day-11";
      const d11 = db["2026-12"].days[11];
      d11.vals.erp[0] = 500000;
      d11.vals.dv098[0] = 200000;
      d11.staffDenoms[0] = [1, 0, 0, 0, 0, 0, 0, 0, 0]; // 500k (thieu 200k => diff = -200k)
      d11.staffConfirms[0] = { ts: 1700000000000, time: "21:30", chot: 700000, nop: 500000, diff: -200000, reason: "Khách CK nhầm ví", approved: false };
    `, sb);
    const chkBad = sb.buildPreLockChecklist(11);
    assert.equal(chkBad.allClear, false);
    assert.ok(chkBad.errCount >= 1);
    const diffActsUnlocked = chkBad.items.find(x => x.id === "staff_diff")?.actions || [];
    assert.equal(chkBad.items.find(x => x.id === "staff_diff")?.status, "err");
    assert.ok(diffActsUnlocked.some(a => a.fn.includes("preLockQuickApproveSingleDiff(11, 0)")), "Per-staff approval button shown when unlocked");
    assert.ok(diffActsUnlocked.some(a => a.fn.includes("preLockQuickApproveDiffs(11)")), "Bulk approval button shown when unlocked");

    sb.toggleDayLock(11);
    assert.equal(vm.runInContext("db['2026-12'].days[11].locked", sb), false, "Pre-Lock Guard blocks lock when issues exist");

    // 2b. If locked via force lock while unapproved diff exists, Pre-Lock Guard offers unlock-to-approve action
    sb.toggleDayLock(11, { skipPreLockGuard: true });
    assert.equal(vm.runInContext("db['2026-12'].days[11].locked", sb), true);
    const chkLocked = sb.buildPreLockChecklist(11);
    assert.ok(chkLocked.items.find(x => x.id === "staff_diff")?.actions.some(a => a.fn.includes("preLockUnlockToEdit(11)")), "Locked day exposes preLockUnlockToEdit button");
    sb.preLockUnlockToEdit(11);
    assert.equal(vm.runInContext("db['2026-12'].days[11].locked", sb), false, "preLockUnlockToEdit unlocks day for inline approval");

    // 3. Quick-fix diff approval & MB split -> force or allClear lock succeeds
    await sb.preLockQuickApproveSingleDiff(11, 0);
    sb.preLockQuickFixMbSplit(11);
    const chkFixed = sb.buildPreLockChecklist(11);
    // V23.3: thiếu 200k tiền mặt nên mục 8 (chia mệnh giá MB) vẫn đỏ sau khi đã duyệt lệch; các mục khác hết lỗi
    assert.deepEqual(Array.from(chkFixed.items.filter(x => x.status === "err"), x => x.id), ["mb_split"], "Quick-fixes clear the other err items");
    sb.toggleDayLock(11, { skipPreLockGuard: true });
    assert.equal(vm.runInContext("db['2026-12'].days[11].locked", sb), true);
  } finally {
    sb.__origDb = origDb;
    vm.runInContext(`db = __origDb; currentYear = ${origY}; currentMonth = ${origM}; currentTab = ${JSON.stringify(origTab)};`, sb);
    delete sb.__origDb;
  }
});


test("V13.2 lịch thông báo: cấu hình cũ chuyển sang chỉ 16:00 + 22:30 (tắt tin theo từng lần chốt / khóa sổ)", () => {
  const old = vm.runInContext(`sanitizeGatewayPublicConfig({ notifyEnabled: true, autoCronEod: true, notifyOnStaffClose: true, notifyOnDayLock: true, remindPending: false, remindHourVN: 21, remindMinuteVN: 30, eodHourVN: 22, eodMinuteVN: 30, tgChatId: "-1" })`, sb);
  assert.equal(old.notifySchedVer, 2);
  assert.equal(old.notifyOnStaffClose, false);
  assert.equal(old.notifyOnDayLock, false);
  assert.equal(old.remindPending, true);
  assert.equal(old.remindHourVN, 16);
  assert.equal(old.remindMinuteVN, 0);
  assert.equal(old.eodHourVN, 22);
  assert.equal(old.eodMinuteVN, 30);
  assert.equal(old.tgChatId, "-1");
  const kept = vm.runInContext(`sanitizeGatewayPublicConfig({ notifySchedVer: 2, notifyOnStaffClose: true, remindHourVN: 17, remindMinuteVN: 15 })`, sb);
  assert.equal(kept.notifyOnStaffClose, true, "Quản lý bật lại sau khi đã ở lịch mới thì giữ nguyên");
  assert.equal(kept.remindHourVN, 17);
  const def = vm.runInContext(`getDefaultGatewayPublicConfig()`, sb);
  assert.equal(def.notifyOnStaffClose, false);
  assert.equal(def.remindHourVN, 16);
});

test("V13.2 ghi chú trong ngày: gộp 1 chỗ, lý do lệch không lặp, bỏ dòng QL chép trùng; NV không còn ô ghi chú tự do", () => {
  const r = JSON.parse(vm.runInContext(`(() => {
    const m = ensureMonth();
    const saved = JSON.stringify(m.days[9] || null);
    const savedStaff = JSON.stringify(m.staff);
    m.staff[0] = { name: "Toán" }; m.staff[1] = { name: "Dũng" };
    const d = createEmptyDay();
    d.staffConfirms[0] = { ts: 1, time: "22:03", diff: -4852, reason: "Thiếu tiền lẻ" };
    d.staffNotes[0] = "📝 Lý do lệch -4.852đ: Thiếu tiền lẻ";
    d.staffConfirms[1] = { ts: 2, time: "21:50", diff: 5977, reason: "Chênh lệch tiền lẻ" };
    d.staffNotes[1] = "Ghi chú cũ của Dũng\\n📝 Lý do lệch +5.977đ: Chênh lệch tiền lẻ";
    d.note = "Máy POS lỗi buổi sáng\\n• Toán: Thiếu tiền lẻ\\n• Dũng: Ghi chú cũ của Dũng\\n📝 Lý do lệch +5.977đ: Chênh lệch tiền lẻ";
    m.days[9] = d;
    const sum = buildDayNoteSummary(m, 9, d, -1);
    const audit = renderAuditView();
    m.days[9] = JSON.parse(saved) || createEmptyDay();
    m.staff = JSON.parse(savedStaff);
    return JSON.stringify({ mgr: sum.mgrLines, staff: sum.staff.map(formatStaffNoteLine), audit });
  })()`, sb));
  assert.deepEqual(r.mgr, ["Máy POS lỗi buổi sáng"]);
  assert.deepEqual(r.staff, ["- Toán (-4.852đ): Thiếu tiền lẻ", "- Dũng (+5.977đ): Ghi chú cũ của Dũng; Chênh lệch tiền lẻ"]);
  // V20.1: Kiểm tra nhanh 31 ngày của Quản lý chỉ hiện ghi chú Quản lý, không hiện ghi chú NV.
  assert.ok(r.audit.includes("Máy POS lỗi buổi sáng"));
  assert.ok(!r.audit.includes("- Dũng (+5.977đ)"), "Không hiện ghi chú NV trong Kiểm tra 31 ngày");
  assert.equal(r.audit.split("Chênh lệch tiền lẻ").length - 1, 0, "Lý do lệch của NV không hiện trong Kiểm tra 31 ngày");
  const renderSrc = readModuleDir(ROOT, "render-views");
  assert.ok(!renderSrc.includes("data-act-change=\"updStaffNote("), "Ô ghi chú tự do của NV đã bỏ");
});

test("V13.2 bấm nút không co/dịch nút (tránh mất cú bấm & ô bị nảy khi chọn NV)", () => {
  for (const { name: f, css } of listCssFiles(ROOT)) {
    const re = /([^{}]*:active[^{}]*)\{([^}]*)\}/g;
    let mm;
    while ((mm = re.exec(css))) {
      if (!/button|btn|fab|act-as-item/.test(mm[1])) continue;
      assert.ok(!/transform\s*:\s*(?!none)[a-z]/i.test(mm[2]), `${f}: ${mm[1].trim()} không được co/dịch khi bấm`);
    }
  }
});

test("V18.1 nút bấm data-act-*: đọc đúng cờ, tên hàm và đối số", () => {
  const p = JSON.parse(JSON.stringify({ x: sb.parseActs("@self @stop closeX(); openY(12, 'erp', -3, true, null, [1, 'a'], this.value, this.dataset.rrUid, event)") })).x;
  const mods = [...sb.parseActs("@self @stop closeX(); openY(12, 'erp', -3, true, null, [1, 'a'], this.value, this.dataset.rrUid, event)").mods];
  assert.deepEqual(mods, ["self", "stop"]);
  assert.deepEqual(p.calls.map(c => c.name), ["closeX", "openY"]);
  assert.equal(p.calls[0].args.length, 0);
  const a = p.calls[1].args;
  assert.deepEqual(a.slice(0, 5).map(x => x.v), [12, "erp", -3, true, null]);
  assert.deepEqual(a[5].arr.map(x => x.v), [1, "a"]);
  assert.deepEqual(a.slice(6).map(x => x.ref), ["this.value", "this.dataset.rrUid", "event"]);
  assert.throws(() => sb.parseActs("bad(alert(1))"));
  assert.throws(() => sb.parseActs("x(window.location)"));
});

test("V18.1 mọi thuộc tính data-act-* trong HTML và module đều đọc được, mọi tên hàm có trong danh sách nút bấm", () => {
  const files = [...listBodyHtmlFiles(ROOT), path.join(ROOT, "src/html/head.html")];
  const walk = (d) => { for (const e of fs.readdirSync(d, { withFileTypes: true })) { const p = path.join(d, e.name); if (e.isDirectory()) walk(p); else if (e.name.endsWith(".js")) files.push(p); } };
  walk(path.join(ROOT, "src/js/modules"));
  let n = 0;
  for (const f of files) {
    const t = fs.readFileSync(f, "utf8");
    const vals = [...t.matchAll(/\bdata-act-[a-z]+=(\\?["'])([\s\S]*?)\1/g)].map(m => m[2]).concat([...t.matchAll(/\bfn: `([^`]*)`/g)].map(m => m[1]));
    for (const v of vals) {
      if (/^\$\{[^}]*\}$/.test(v.trim())) continue;
      const s = v.replace(/\$\{(?:[^{}]|\{[^{}]*\})*\}/g, "0");
      const p = sb.parseActs(s);
      for (const c of p.calls) assert.equal(typeof sb.lookupAction(c.name), "function", `${path.basename(f)}: ${c.name}`);
      n++;
    }
  }
  assert.ok(n > 400, "số nút đếm được: " + n);
});
