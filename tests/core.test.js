"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const { loadMainScriptSource } = require("./helpers/main-script.js");
const crypto = require("node:crypto");

const { readModuleDir, readCss, listCssFiles, readAppVersion, readBodyHtml } = require("./helpers/src-files.js");
const ROOT = process.env.HNI23_ROOT || path.resolve(__dirname, "..");
const APP_VER = readAppVersion(ROOT);

function createStorageMock() {
  const m = new Map();
  return {
    getItem(k) { return m.has(String(k)) ? m.get(String(k)) : null; },
    setItem(k, v) { m.set(String(k), String(v)); },
    removeItem(k) { m.delete(String(k)); },
    clear() { m.clear(); },
    key(i) { return Array.from(m.keys())[i] || null; },
    get length() { return m.size; }
  };
}

function createElMock(id) {
  const classes = new Set();
  const attrs = {};
  const style = {};
  return {
    id: id || "",
    tagName: "DIV",
    value: "",
    textContent: "",
    innerHTML: "",
    type: "text",
    checked: false,
    disabled: false,
    dataset: {},
    style,
    classList: {
      add(...cs) { cs.forEach(c => classes.add(c)); },
      remove(...cs) { cs.forEach(c => classes.delete(c)); },
      toggle(c, force) {
        if (force === true) classes.add(c);
        else if (force === false) classes.delete(c);
        else if (classes.has(c)) classes.delete(c);
        else classes.add(c);
      },
      contains(c) { return classes.has(c); }
    },
    setAttribute(k, v) { attrs[k] = String(v); },
    getAttribute(k) { return attrs[k] ?? null; },
    removeAttribute(k) { delete attrs[k]; },
    addEventListener() {},
    removeEventListener() {},
    focus() {},
    blur() {},
    select() {},
    closest() { return null; },
    querySelector() { return null; },
    querySelectorAll() { return []; },
    appendChild(child) { return child; },
    remove() {}
  };
}

function loadAppSandbox() {
  let combined = loadMainScriptSource();

  // Replace trailing async boot IIFE in 08-pwa-boot.js with pure helper exposure for deterministic Node unit testing
  combined = combined.replace(/\(async function (?:init|bootApp)\(\)\s*\{[\s\S]*?\}\)\(\);\s*$/, "");

  const els = new Map();
  const getEl = (id) => {
    if (!els.has(id)) els.set(id, createElMock(id));
    return els.get(id);
  };
  const bodyEl = createElMock("body");
  bodyEl.tagName = "BODY";

  const ls = createStorageMock();
  const ss = createStorageMock();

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
    location: { protocol: "https:", origin: "https://example.test", pathname: "/", href: "https://example.test/" },
    localStorage: ls,
    sessionStorage: ss,
    Blob: class MockBlob { constructor(parts, opts) { this.parts = parts; this.type = opts?.type || ""; } },
    URL: class MockURL extends URL {},
    document: {
      readyState: "complete",
      body: bodyEl,
      head: createElMock("head"),
      activeElement: null,
      getElementById: getEl,
      querySelector: () => null,
      querySelectorAll: () => [],
      createElement: (tag) => { const e = createElMock(""); e.tagName = String(tag || "DIV").toUpperCase(); return e; },
      addEventListener() {},
      dispatchEvent() {}
    },
    addEventListener() {},
    removeEventListener() {}
  };
  sandbox.window = sandbox;
  sandbox.self = sandbox;
  sandbox.globalThis = sandbox;

  vm.createContext(sandbox);
  vm.runInContext(combined, sandbox, { filename: "hni23-bundle.js" });

  // Neutralize DOM side-effects during pure state mutation unit tests
  vm.runInContext(`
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

test("evalSafeArithmetic evaluates valid math safely and rejects code/invalid expressions", () => {
  assert.equal(sb.evalSafeArithmetic("100000 + 25000 * 2"), 150000);
  assert.equal(sb.evalSafeArithmetic("(500000 - 120000) / 2"), 190000);
  assert.equal(sb.evalSafeArithmetic("-50000 + 80000"), 30000);
  assert.equal(sb.evalSafeArithmetic("50.5 + 19.5"), 70);
  assert.ok(Number.isNaN(sb.evalSafeArithmetic("process.exit(1)")));
  assert.ok(Number.isNaN(sb.evalSafeArithmetic("100 / 0")));
  assert.ok(Number.isNaN(sb.evalSafeArithmetic("")));
});

test("optimalSplit finds optimal banknote combinations beyond greedy", () => {
  const denoms = Array.from(vm.runInContext("DENOMS", sb));
  const sumArr = (arr) => arr.reduce((s, c, i) => s + c * denoms[i], 0);

  // Case 1: 1x500k + 3x200k => target 600k (greedy picks 500k -> 500k, branch-and-bound finds 3x200k = 600k)
  const avail = [1, 3, 0, 0, 0, 0, 0, 0, 0];
  const res = Array.from(sb.optimalSplit(avail, 600000));
  assert.equal(sumArr(res), 600000);
  assert.deepEqual(res, [0, 3, 0, 0, 0, 0, 0, 0, 0]);

  // Case 2: exact available denominations
  const avail2 = [2, 1, 2, 1, 0, 1, 0, 0, 0];
  const res2 = Array.from(sb.optimalSplit(avail2, 760000));
  assert.equal(sumArr(res2), 760000);
});

test("calcDay computes BM/DV cash, totals, and denomination balance accurately", () => {
  vm.runInContext(`{
    currentYear = 2026;
    currentMonth = 12;
    db = {};
    const m = ensureMonth("2026-12");
    m.staff[0].name = "Toan";
    m.staff[0].erpCode = "221931";
    const d = m.days[6];
    d.vals.erp[0] = 5000000;
    d.vals.payoo[0] = 1200000;
    d.vals.dv098[0] = 900000;
    d.vals.ck_dv[0] = 300000;
    d.vals.thukhac_dv[0] = 100000;
    d.staffDenoms[0] = [7, 4, 2, 0, 0, 0, 0, 0, 0]; // 3,500,000 + 800,000 + 200,000 = 4,500,000
  }`, sb);
  const denoms = Array.from(vm.runInContext("DENOMS", sb));
  const c = sb.calcDay(6);
  // bmCash = 5,000,000 - 1,200,000 = 3,800,000; dvCash = 900,000 - 300,000 + 100,000 = 700,000; staffNop = 4,500,000
  assert.equal(c.bmCash[0], 3800000);
  assert.equal(c.dvCash[0], 700000);
  assert.equal(c.staffNop[0], 4500000);
  assert.equal(c.totalDenoms.reduce((s, cnt, i) => s + cnt * denoms[i], 0), 4500000);
  assert.equal(c.staffDiff[0], 0);
});

test("mergeDayThreeWay and stampManagerMergedTimestamps prevent skewed staff clocks from resurrecting cleared slots", () => {
  vm.runInContext(`{
    cloudUser = { email: "ql@hni23.vn", uid: "mgr_uid" };
    cloudServerRole = "manager";
    cloudServerTimeOffsetMs = 0;
    cloudRemoteDayStaffCache = {
      "2026-12": {
        "6": {
          "1": { updatedAt: 1700000090000, payload: JSON.stringify({ vals: { erp: 999000 } }) }
        }
      }
    };
  }`, sb);

  const d = sb.createEmptyDay();
  // Simulate Manager clearing slot 1 with local clock slightly behind remote node (1700000010000 < 1700000090000)
  sb.stampManagerMergedTimestamps(d, null, 1700000010000, true, "2026-12", "6");
  assert.ok(d.slotMergedAt["1"] >= 1700000090000);

  const staleNode = {
    updatedAt: 1700000090000,
    payload: JSON.stringify({ vals: { erp: 999000 } })
  };
  const overlayRes = sb.applyStaffSlotOverlayToDay(d, 1, staleNode);
  assert.equal(overlayRes.applied, false);
  assert.equal(overlayRes.day.vals.erp[1], 0);

  // Concurrent 3-way merge preserves slot 0 (Manager) and slot 1 (Staff)
  const base = sb.createEmptyDay();
  const localMgr = sb.createEmptyDay();
  localMgr.vals.erp[0] = 2000000;
  const remoteStaff = sb.createEmptyDay();
  remoteStaff.vals.erp[1] = 3500000;
  const mergedRes = sb.mergeDayThreeWay(base, localMgr, remoteStaff, false, -1);
  assert.equal(mergedRes.merged.vals.erp[0], 2000000);
  assert.equal(mergedRes.merged.vals.erp[1], 3500000);
});

test("applyUndoRedoEntry under staff mode isolates only myIdx in both day and month scope", () => {
  const res = vm.runInContext(`(() => {
    // V19.0: NV chỉ sửa hôm nay trước 23h giờ VN -> cố định đồng hồ app về 12:00 trưa (giờ VN) của hôm nay.
    const vnNow = new Date(Date.now() + 7 * 3600000);
    const tY = vnNow.getUTCFullYear();
    const tM = vnNow.getUTCMonth() + 1;
    const tD = vnNow.getUTCDate();
    cloudServerTimeOffsetMs = (Date.UTC(tY, tM - 1, tD, 12) - 7 * 3600000) - Date.now();
    const prevD = tD > 1 ? tD - 1 : tD;
    const mk = tY + "-" + String(tM).padStart(2, "0");

    cloudUser = { email: "nv@hni23.vn", uid: "staff_uid" };
    cloudServerRole = "staff";
    managerPreviewStaffMode = false;
    managerActAsStaffSlot = -1;
    cloudStaffPinnedSlot = 1;
    currentYear = tY;
    currentMonth = tM;
    db = {};
    const m = ensureMonth(mk);
    m.staff[0].name = "Toan";
    m.staff[1].name = "Duc Anh";

    // Previous month state: slot 0 = 100k/150k, slot 1 = 200k/250k
    m.days[prevD].vals.erp[0] = 100000;
    m.days[prevD].vals.erp[1] = 200000;
    m.days[tD].vals.erp[0] = 150000;
    m.days[tD].vals.erp[1] = 250000;
    m.days[tD].note = "QL note old";
    const oldMonthJson = JSON.stringify(m);
    const oldDayJson = JSON.stringify(m.days[tD]);

    // Current state before undo: colleague (slot 0) -> 900k/950k, mine (slot 1) -> 700k/750k, QL note updated
    m.days[prevD].vals.erp[0] = 900000;
    // V19.0: hôm qua đã tự khóa sửa với NV (từ 23h hôm qua) -> ô của NV hôm qua giữ nguyên, chỉ đồng nghiệp đổi
    m.days[tD].vals.erp[0] = 950000;
    m.days[tD].vals.erp[1] = 750000;
    m.days[tD].note = "QL note new";

    // 1. Test day scope undo on today (tD)
    const okDay = applyUndoRedoEntry({
      scope: "day",
      mk,
      year: tY,
      month: tM,
      dayNum: tD,
      snapshotJson: oldDayJson
    }, true);

    const afterDayMine = m.days[tD].vals.erp[1];
    const afterDayCol = m.days[tD].vals.erp[0];
    const afterDayNote = m.days[tD].note;

    // Re-mutate slot 1 on tD and test month scope undo
    m.days[tD].vals.erp[1] = 888000;
    const okMonth = applyUndoRedoEntry({
      scope: "month",
      mk,
      year: tY,
      month: tM,
      dayNum: 0,
      snapshotJson: oldMonthJson
    }, true);

    return {
      okDay,
      okMonth,
      afterDayMine,
      afterDayCol,
      afterDayNote,
      prevMine: db[mk].days[prevD].vals.erp[1],
      prevCol: db[mk].days[prevD].vals.erp[0],
      todayMine: db[mk].days[tD].vals.erp[1],
      todayCol: db[mk].days[tD].vals.erp[0],
      todayNote: db[mk].days[tD].note,
      samePrev: prevD === tD
    };
  })()`, sb);
  vm.runInContext("cloudServerTimeOffsetMs = 0", sb);

  assert.equal(res.okDay, true);
  assert.equal(res.afterDayMine, 250000);
  assert.equal(res.afterDayCol, 950000);
  assert.equal(res.afterDayNote, "QL note new");

  assert.equal(res.okMonth, true);
  assert.equal(res.prevMine, res.samePrev ? 250000 : 200000);
  assert.equal(res.todayMine, 250000);
  assert.equal(res.prevCol, res.samePrev ? 950000 : 900000); // ngày 1: hôm qua thuộc tháng trước, bài thử dùng chính hôm nay
  assert.equal(res.todayCol, 950000);
  assert.equal(res.todayNote, "QL note new");
});

test("erpHashes and V10.1 staff projections never leak plaintext erpCode or colleague revenue", () => {
  const hashes = Array.from(sb.buildStaffErpHashes("221931, NV008"));
  assert.equal(hashes.length, 2);
  assert.ok(!hashes.some(h => h.includes("221931") || h.includes("nv008")));
  assert.equal(sb.doesStaffMatchErpToken({ erpCode: "", erpHashes: hashes }, "221931"), true);
  assert.equal(sb.doesStaffMatchErpToken({ erpCode: "", erpHashes: hashes }, "999999"), false);

  const sampleMonth = {
    prevERP: 5500000,
    prevDV: 1200000,
    holidays: [1],
    staff: Array.from({ length: 9 }, (_, i) => ({
      name: i === 0 ? "Toan" : (i === 1 ? "Duc Anh" : "NV" + (i + 1)),
      erpCode: i === 0 ? "221931" : (i === 1 ? "258101" : ""),
      bccs: ""
    })),
    days: {}
  };
  const d6 = sb.createEmptyDay();
  d6.vals.erp[0] = 8888000;
  d6.vals.erp[1] = 3333000;
  d6.note = "Private manager note";
  d6.mgrReceipt = { ts: 12345, by: "QL" };
  d6.hd098 = { total: 500000, rows: [] };

  const metaStaff = sb.extractMonthMetaStaffForCloud(sampleMonth);
  const metaStaffStr = JSON.stringify(metaStaff);
  assert.ok(!metaStaffStr.includes("221931"));
  assert.ok(!metaStaffStr.includes("258101"));
  assert.equal(metaStaff.staff[0].erpCode, "");
  assert.equal(sb.doesStaffMatchErpToken(metaStaff.staff[0], "221931"), true);

  const dayPub = sb.extractDayPublicForCloud(d6);
  const dayPubStr = JSON.stringify(dayPub);
  assert.ok(!dayPubStr.includes("8888000"));
  assert.ok(!dayPubStr.includes("3333000"));
  assert.ok(!dayPubStr.includes("Private manager note"));
  assert.equal(dayPub.vals, undefined);
  assert.equal(dayPub.hd098, undefined);
  assert.equal(dayPub.mgrReceipt, undefined);
});

test("parseErpProductSummary parses product summary report without treating items as staff rows", () => {
  const lines = [
    "BÁO CÁO TỔNG HỢP BÁN HÀNG",
    "STT\tMÃ SẢN PHẨM\tTÊN SẢN PHẨM\tSL XUẤT\tSL TRẢ\tDOANH THU",
    "1\tIPHONE15\tiPhone 15 128GB\t2\t0\t40000000",
    "2\tSAM24\tGalaxy S24\t1\t0\t19785000",
    "Tổng cộng\t\t\t3\t0\t59785000"
  ];
  const parsed = sb.parseErpProductSummary(lines);
  assert.ok(parsed && parsed.isProductSummary);
  assert.equal(parsed.totalRev, 59785000);
  assert.equal(parsed.itemCount, 2);
});

test("renderMbSlipPrintPage has corrected Deposit Slip spelling", () => {
  const slipHtml = sb.renderMbSlipPrintPage({
    kind: "bm",
    dateStr: "06/12/2026",
    splitArr: [2, 0, 0, 0, 0, 0, 0, 0, 0],
    sumAmount: 1000000
  });
  assert.ok(slipHtml.includes("(Deposit Slip)"));
  assert.ok(slipHtml.includes("Địa chỉ"));
  assert.ok(slipHtml.includes("(Beneficiary)"));
  assert.ok(slipHtml.includes("(Province)"));
  assert.ok(slipHtml.includes("(Depositor)"));
  assert.ok(!slipHtml.includes("Desposit"));
  assert.ok(!slipHtml.includes("Beneficiaty"));
  assert.ok(!slipHtml.includes("Provice"));
  assert.ok(!slipHtml.includes("Dipositor"));
});

test("built HTML, SW, and Firebase Rules meet security and PWA hygiene requirements", () => {
  const appVer = vm.runInContext("APP_VERSION", sb);
  const builtHtmlPath = process.env.HNI23_BUILD_HTML || path.join(ROOT, `web_${appVer}`, "index.html");
  const builtSwPath = process.env.HNI23_BUILD_SW || path.join(ROOT, `web_${appVer}`, "sw.js");
  const rulesPath = path.join(ROOT, "firebase.rules.json");

  if (fs.existsSync(builtHtmlPath)) {
    const htmlStr = fs.readFileSync(builtHtmlPath, "utf8");
    const htmlBytes = Buffer.byteLength(htmlStr, "utf8");
    const outDir = path.dirname(builtHtmlPath);
    assert.ok(!htmlStr.includes("p8yrtYWieWO5LMHKe0dokrEcvzY2"), "Built index.html must not contain hardcoded Admin UID");
    assert.ok(!htmlStr.includes("admin.cu3@example.com"), "Built index.html must not contain hardcoded Admin email");
    assert.ok(!/<body[^>]*class="[^"]*role-region-account/.test(htmlStr), "Built index.html body must not pre-set role-region-account");
    assert.ok(!htmlStr.includes("const HNI_PWA_ICONS"), "Built index.html must not embed HNI_PWA_ICONS base64 map");
    // V16.4–V17.0: khối module ES gom bằng esbuild (thụt lề, bảng export, cửa gọi code cũ) làm bản CHƯA thu gọn
    // lớn dần khi chuyển code sang module → hạn 2.6 MB. Bản phát hành (build.py --minify) nhỏ hơn nhiều (~2.1 MB).
    assert.ok(htmlBytes < 2600000, `Built index.html should stay within V17.0 bundle budget (< 2.6 MB), got ${htmlBytes}`);

    const zlib = require("node:zlib");
    for (const fn of ["chunk-reports.js", "chunk-export.js", "chunk-admin.js", "chunk-setup.js"]) {
      const cp = path.join(outDir, fn);
      assert.ok(fs.existsSync(cp) && fs.statSync(cp).size > 0, `Built output missing ${fn}`);
      const short = fn.replace(/^chunk-/, "").replace(/\.js$/, "");
      // V22.3: index.html không nhúng lại khối tải lười (bản HTML đơn lẻ do nút xuất bộ file web tự nhúng).
      assert.ok(!htmlStr.includes(`id="hni23-chunk-${short}"`), `Built index.html must NOT embed #hni23-chunk-${short}`);
    }
    // V23.2: phần lõi ở file riêng app-core.js, index.html chỉ nạp bằng thẻ defer.
    assert.match(htmlStr, /<script id="hniCoreScript" src="\.\/app-core\.js\?v=V[\d.]+" defer><\/script>/);
    assert.ok(htmlBytes < 700000, `index.html không được nhúng lại mã lõi (${htmlBytes} byte)`);
    const coreScripts = fs.readFileSync(path.join(outDir, "app-core.js"), "utf8");
    assert.match(coreScripts, new RegExp(`const APP_VERSION\\s*=\\s*"${appVer.replace(".", "\\.")}"`));
    assert.equal(coreScripts.includes("Chưa có file báo cáo Thẻ nào được nạp"), false, "reports chunk body leaked into core");
    assert.equal(coreScripts.includes("Chưa có nhân viên nào có số liệu để lập biên bản"), false, "export chunk body leaked into core");
    assert.equal(coreScripts.includes("Chưa có bản sao lưu Cloud nào"), false, "admin chunk body leaked into core");
  }

  if (fs.existsSync(builtSwPath)) {
    const swStr = fs.readFileSync(builtSwPath, "utf8");
    const shellMatch = swStr.match(/const\s+SHELL\s*=\s*\[([^\]]*)\]/);
    assert.ok(shellMatch, "sw.js must define SHELL array");
    assert.ok(!shellMatch[1].includes("toroi.b64") && !shellMatch[1].includes("html2canvas.min.js"), "SHELL must not precache toroi.b64 or html2canvas.min.js");
    for (const fn of ["app-core.js", "chunk-reports.js", "chunk-export.js", "chunk-admin.js", "chunk-setup.js"]) {
      assert.ok(shellMatch[1].includes(`./${fn}`), `SHELL must precache ./${fn}`);
    }
    assert.ok(swStr.includes("hni-extras-") && swStr.includes("./toroi.b64") && swStr.includes("./html2canvas.min.js"), "sw.js must cache extras on-demand in hni-extras-*");
    assert.ok(swStr.includes("ignoreSearch: true"), "sw.js must support offline match ignoring search query");
    assert.equal(sb.buildWebServiceWorkerJs().trim(), swStr.trim());
  }

  const rulesObj = JSON.parse(fs.readFileSync(rulesPath, "utf8"));
  const storeRules = rulesObj.rules.stores.$storeId;
  assert.ok(!storeRules.months[".read"].includes("'staff'"), "months/.read must exclude staff");
  assert.ok(storeRules.months.$mk.metaStaff[".read"].includes("'staff'"));
  assert.ok(storeRules.months.$mk.dayPublic[".read"].includes("'staff'"));
  assert.ok(storeRules.months.$mk.daySlots.$slot[".read"].includes("staffSlots"));
  assert.ok(storeRules.months.$mk.dayStaff.$dk.$slot[".validate"].includes("now + 5000"));
  assert.ok(storeRules.months.$mk.dayShared.$dk[".validate"].includes("now + 5000"));
});

test("extractUnknownStaffInfo extracts 6-digit erpCode without \\x08 regex corruption", () => {
  // V17.0: nhóm nạp báo cáo đã là module ES trong src/js/modules/reports-import/.
  const reportFiles = fs.readdirSync(path.join(ROOT, "src/js/modules/reports-import"))
    .filter((f) => f.endsWith(".js"))
    .map((f) => "modules/reports-import/" + f)
    .concat(["modules/pure/report-text.js", "modules/pure/report-bank-text.js"]);
  assert.ok(reportFiles.length > 10, "src/js/modules/reports-import must hold the report import modules");
  for (const f of reportFiles) {
    const reportsSrc = fs.readFileSync(path.join(ROOT, "src/js", f));
    assert.equal(reportsSrc.includes(0x08), false, `src/js/${f} must contain zero 0x08 bytes`);
  }

  const m = sb.ensureMonth();
  const res1 = sb.extractUnknownStaffInfo(
    "700101-Nguyễn Thu Trang",
    ["700101-Nguyễn Thu Trang"],
    -1,
    m,
    6,
    { codeColIdx: 0, nameColIdx: 0 }
  );
  assert.ok(res1, "Expected extractUnknownStaffInfo with codeColIdx/nameColIdx to match");
  assert.equal(res1.erpCode, "700101");
  assert.equal(res1.fullName, "Nguyễn Thu Trang");

  const res2 = sb.extractUnknownStaffInfo(
    "700101-Nguyễn Thu Trang\t100000",
    ["700101-Nguyễn Thu Trang", "100000"],
    1,
    m,
    6
  );
  assert.ok(res2, "Expected fallback extractUnknownStaffInfo to match");
  assert.equal(res2.erpCode, "700101");
});

test("version numbering enforces V<major>.<0..5> rollover to next major (V10.5 -> V11.0)", () => {
  const appVer = vm.runInContext("APP_VERSION", sb);
  assert.equal(appVer, APP_VER);
  assert.match(appVer, /^V(?:\d+\.[0-5]|25\.6)$/); // V25.6: ngoại lệ duy nhất, chủ cửa hàng chọn số
  assert.equal(sb.nextHniAppVersion("V10.0"), "V10.1");
  assert.equal(sb.nextHniAppVersion("V10.1"), "V10.2");
  assert.equal(sb.nextHniAppVersion("V10.2"), "V10.3");
  assert.equal(sb.nextHniAppVersion("V10.4"), "V10.5");
  assert.equal(sb.nextHniAppVersion("V10.5"), "V11.0");
  assert.equal(sb.nextHniAppVersion("V11.5"), "V12.0");
  assert.equal(sb.nextHniAppVersion("V12.0"), "V12.1");
  assert.equal(sb.nextHniAppVersion("V12.1"), "V12.2");
  assert.equal(sb.nextHniAppVersion("V12.2"), "V12.3");
  assert.equal(sb.nextHniAppVersion("V19.4"), "V19.5");
  assert.equal(sb.nextHniAppVersion("V19.5"), "V20.0");
  assert.equal(sb.nextHniAppVersion("V25.6"), "V26.0");
  assert.equal(sb.compareVersionStrings("V10.2", "V10.1.0"), 1);
  assert.equal(sb.compareVersionStrings("V11.0", "V10.5"), 1);
});

test("Cloud change-password API functions are exposed and export-clean", () => {
  assert.equal(typeof sb.openCloudChangePwModal, "function");
  assert.equal(typeof sb.renderCloudChangePwModalInner, "function");
  assert.equal(typeof sb.closeCloudChangePwModal, "function");
  assert.equal(typeof sb.toggleCloudChangePwVisibility, "function");
  assert.equal(typeof sb.submitCloudChangePw, "function");
});

test("V10.4 SESSION persistence: personal staff & shared-machine logins use tab-only Cloud sessions", async () => {
  const calls = [];
  vm.runInContext(`
    window.firebase = { auth: { Auth: { Persistence: { LOCAL: "local", SESSION: "session", NONE: "none" } } } };
    fbAuth = { setPersistence: (p) => { __persistCalls.push(p); return Promise.resolve(); } };
    cloudUser = { uid: "u_staff_1", email: "nv.a@hni23.vn" };
    cloudServerRole = "staff";
    managerPreviewStaffMode = false;
    managerActAsStaffSlot = -1;
    cloudAuthPersistenceMode = "";
  `, Object.assign(sb, { __persistCalls: calls }));
  // Máy thường, chưa tick "Máy dùng chung" → LOCAL
  sb.localStorage.removeItem("hni23_cloud_shared_machine_v1");
  assert.equal(await sb.applySafeFirebasePersistence(), "LOCAL");
  // Tài khoản RIÊNG (gắn cột 2) → chuyển sang SESSION sau khi biết vai trò
  vm.runInContext(`cloudStaffPinnedSlot = 2;`, sb);
  assert.equal(await sb.enforcePersonalStaffSessionPersistence(), true);
  assert.equal(calls[calls.length - 1], "session");
  // Tài khoản dùng chung nhiều cột ("*") → không ép SESSION
  vm.runInContext(`cloudStaffPinnedSlot = "*"; cloudAuthPersistenceMode = "LOCAL";`, sb);
  assert.equal(await sb.enforcePersonalStaffSessionPersistence(), false);
  // Tick "Máy dùng chung" → SESSION ngay từ lúc đăng nhập (mọi vai trò)
  sb.setCloudSharedMachinePref(true);
  assert.equal(sb.isCloudSharedMachinePref(), true);
  assert.equal(await sb.applySafeFirebasePersistence(), "SESSION");
  sb.setCloudSharedMachinePref(false);
  assert.equal(sb.isCloudSharedMachinePref(), false);
  vm.runInContext(`fbAuth = null; cloudUser = null; cloudServerRole = null; cloudStaffPinnedSlot = null;`, sb);
});

test("V10.4 batch import summary renders one escaped, grouped result list", () => {
  const html = sb.buildImportBatchSummaryHtml(6, [
    { name: "Thẻ.xlsx", type: "Thanh Toán Thẻ", status: "ok", text: "Đã nạp vào bảng", msgs: ["TỔNG: 423.020.000 đ"] },
    { name: "<img src=x onerror=alert(1)>.xlsx", type: "", status: "unknown", text: "Không nhận diện", msgs: [] },
    { name: "BCCS.xlsx", type: "BCCS2 Bank", status: "warn", text: "Không có dòng mới", msgs: ["⚠️ <b>x</b>"] }
  ]);
  assert.match(html, /Thành công: <b>1<\/b>/);
  assert.match(html, /Cần xem: <b>1<\/b>/);
  assert.match(html, /Chưa nhận diện: <b>1<\/b>/);
  assert.equal((html.match(/class="ibs-row /g) || []).length, 3);
  assert.ok(!html.includes("<img src=x"), "file name must be escaped");
  assert.ok(!html.includes("<b>x</b>"), "captured messages must be escaped");
  assert.ok(html.includes("423.020.000"));
  assert.equal(typeof sb.processSmartMultiFiles, "function");
});

test("V10.4 matchStaffIndex matches ERP codes on boundaries (no false hit inside phone/invoice numbers)", () => {
  const m = sb.ensureMonth();
  const saved = JSON.stringify(m.staff);
  try {
    for (let i = 0; i < 9; i++) m.staff[i] = { ...(m.staff[i] || {}), name: `NV ${i + 1}`, erpCode: "", erpHashes: [], bccs: "" };
    m.staff[0] = { ...m.staff[0], name: "Zeta Kiem Thu", erpCode: "700101; 700001" };
    assert.equal(sb.matchStaffIndex("700101-Zeta Kiem Thu\t100000", m, null), 0);
    assert.equal(sb.matchStaffIndex("NV700101 doanh thu\t5000", m, null), 0, "letters prefix still allowed for digit codes");
    assert.equal(sb.matchStaffIndex("700001\t5000", m, null), 0, "codes separated by ';' are honoured");
    assert.notEqual(sb.matchStaffIndex("Khach le SDT 0970010134\t5000", m, null), 0, "6-digit code must not match inside a longer number");
    assert.notEqual(sb.matchStaffIndex("HD 17001015\t5000", m, null), 0);
  } finally {
    const orig = JSON.parse(saved);
    orig.forEach((st, i) => { m.staff[i] = st; });
  }
});

test("V10.4 password rate-limit lockout is persisted (survives reload)", () => {
  const ls = vm.runInContext("localStorage", sb);
  sb.resetPwFail("unit_rl");
  for (let i = 0; i < 4; i++) assert.equal(sb.recordPwFail("unit_rl").locked, false);
  const f = sb.recordPwFail("unit_rl");
  assert.equal(f.locked, true);
  const saved = JSON.parse(ls.getItem("hni23_pw_rate_limit_v1") || "{}");
  assert.ok(saved.unit_rl && saved.unit_rl.lockUntil > Date.now(), "lockUntil must be stored in localStorage");
  assert.ok(sb.checkPwRateLimit("unit_rl") > 0);
  sb.resetPwFail("unit_rl");
  const after = JSON.parse(ls.getItem("hni23_pw_rate_limit_v1") || "{}");
  assert.equal(after.unit_rl, undefined);
});

test("V10.5 GLOBAL_KEYS preserves shared-machine preference & rate-limit state in 00-store-switch-guard.js", () => {
  const guardSrc = fs.readFileSync(path.join(ROOT, "src/js/00-store-switch-guard.js"), "utf8");
  assert.match(guardSrc, /"hni23_cloud_shared_machine_v1"\s*:\s*1/);
  assert.match(guardSrc, /"hni23_pw_rate_limit_v1"\s*:\s*1/);
});

test("V10.5 normalizeAppYear & parseNumberVN handle 2-digit/out-of-range years and accounting parentheses", () => {
  assert.equal(sb.normalizeAppYear("26", 2025), 2026);
  assert.equal(sb.normalizeAppYear("09", 2025), 2009);
  assert.equal(sb.normalizeAppYear("1995", 2026), 2000);
  assert.equal(sb.normalizeAppYear("2150", 2026), 2099);
  assert.equal(sb.normalizeAppYear("abc", 2027), 2027);

  assert.equal(sb.parseNumberVN("(500.000)"), -500000);
  assert.equal(sb.parseNumberVN("(1.250.000)"), -1250000);
  assert.equal(sb.parseNumberVN("500.000"), 500000);
  assert.ok(Number.isNaN(sb.parseNumberVN("(abc)")));
});

test("V10.5 updStaffCfg & mergeMonthMetaThreeWay clear erpHashes when erpCode is cleared, and extractMonthMetaForCloud preserves fullName", () => {
  const m = sb.ensureMonth();
  const savedStaff = JSON.stringify(m.staff);
  try {
    vm.runInContext(`cloudUser = null; cloudServerRole = null; staffConfigUnlocked = true;`, sb);
    sb.updStaffCfg(0, "erpCode", "778899");
    assert.equal(m.staff[0].erpCode, "778899");
    assert.ok(Array.isArray(m.staff[0].erpHashes) && m.staff[0].erpHashes.length > 0);
    const prevHashes = [...m.staff[0].erpHashes];

    sb.updStaffCfg(0, "erpCode", "");
    assert.equal(m.staff[0].erpCode, "");
    assert.equal(m.staff[0].erpHashes, undefined);

    const meta = sb.extractMonthMetaForCloud({
      staff: [{ name: "Bình", fullName: "Nguyễn Văn Bình", erpCode: "112233", bccs: "BINH_U" }]
    });
    assert.equal(meta.staff[0].fullName, "Nguyễn Văn Bình");

    const base = sb.extractMonthMetaForCloud({ staff: [{ name: "An", erpCode: "778899", erpHashes: prevHashes, bccs: "" }] });
    const remote = sb.extractMonthMetaForCloud({ staff: [{ name: "An", erpCode: "778899", erpHashes: prevHashes, bccs: "" }] });
    const local = {
      prevERP: base.prevERP,
      prevDV: base.prevDV,
      holidays: [],
      defaultSatSubmit: "Có",
      depositorKey: "toan",
      staff: base.staff.map((st, idx) => idx === 0 ? { ...st, erpCode: "", erpHashes: prevHashes } : st)
    };
    const merged = sb.mergeMonthMetaThreeWay(base, local, remote);
    assert.equal(merged.staff[0].erpCode, "");
    assert.equal(merged.staff[0].erpHashes, undefined);
  } finally {
    const orig = JSON.parse(savedStaff);
    orig.forEach((st, i) => { m.staff[i] = st; });
    vm.runInContext(`staffConfigUnlocked = false; undoHistoryStack = []; redoHistoryStack = [];`, sb);
  }
});

test("V10.5 isSharedReportFresh uses cloud server clock offset via getCloudNowMs()", () => {
  const prevUser = vm.runInContext("cloudUser", sb);
  const prevOff = vm.runInContext("cloudServerTimeOffsetMs", sb);
  try {
    vm.runInContext(`cloudUser = { uid: "u_clk", email: "nv@hni23.vn" }; cloudServerTimeOffsetMs = 30 * 60 * 1000;`, sb);
    const serverNow = Date.now() + 30 * 60 * 1000;
    assert.equal(sb.isSharedReportFresh({ uploadedAt: serverNow - 60 * 1000 }), true);
    assert.equal(sb.isSharedReportFresh({ uploadedAt: serverNow - 20 * 60 * 1000 }), false);
  } finally {
    sb.__prevUserTmp = prevUser;
    sb.__prevOffTmp = prevOff;
    vm.runInContext(`cloudUser = __prevUserTmp; cloudServerTimeOffsetMs = __prevOffTmp;`, sb);
    delete sb.__prevUserTmp;
    delete sb.__prevOffTmp;
  }
});

test("V10.5 single-field ck_dv undo restores ckClaims and saveDayUndoSnapshot/undoDayImport restores cardPool, cardClaims, ckClaims, hd098, and note", async () => {
  const origConfirm = sb.uiConfirm;
  const origAlert = sb.alert;
  const origUiAlert = sb.uiAlert;
  const curTab = vm.runInContext("currentTab", sb);
  const m = sb.ensureMonth();
  const savedDay = JSON.stringify(m.days[1] || null);
  try {
    vm.runInContext(`cloudUser = null; cloudServerRole = null; currentTab = "day-1"; undoHistoryStack = []; redoHistoryStack = [];`, sb);
    m.days[1] = sb.createEmptyDay();
    m.days[1].vals.ck_dv[0] = 200000;
    m.days[1].ckClaims[0] = ["ck_1"];
    sb.pushUndoState("Sửa CK DV", "v-1-ck_dv-0", 1);

    m.days[1].vals.ck_dv[0] = 500000;
    m.days[1].ckClaims[0] = ["ck_1", "ck_2"];
    m.days[1].vals.ck_dv[1] = 90000; // concurrent edit by slot 1 must be preserved

    assert.equal(sb.performAppUndo(), true);
    assert.equal(m.days[1].vals.ck_dv[0], 200000);
    assert.deepEqual(Array.from(m.days[1].ckClaims[0]), ["ck_1"]);
    assert.equal(m.days[1].vals.ck_dv[1], 90000);

    // undoDayImport snapshot restore
    m.days[1].cardPool = [{ id: "p0", key: "vnpay", owner: 0, amount: 100000, detail: "pool0" }];
    m.days[1].cardClaims[0] = [{ id: "c0", from: 1, ts: 123 }];
    m.days[1].ckClaims[0] = ["k0"];
    m.days[1].hd098 = { rows: [{ name: "DV", amt: 1000 }], period: "01/12/2026", fileName: "bccs.xlsx", total: 1000, uploadedAt: 100 };
    m.days[1].note = "Ghi chú gốc";
    sb.saveDayUndoSnapshot(1, "Test snapshot");

    m.days[1].cardPool = [{ id: "p_new", key: "vnpay", owner: 0, amount: 999999, detail: "new" }];
    m.days[1].cardClaims[0] = [{ id: "c_new", from: 2, ts: 456 }];
    m.days[1].ckClaims[0] = ["k_new"];
    m.days[1].hd098 = null;
    m.days[1].note = "Đã ghi đè";

    const undoCountBefore = vm.runInContext("undoHistoryStack.length", sb);
    sb.alert = () => {};
    sb.uiAlert = async () => {};
    sb.uiConfirm = async () => true;
    await sb.undoDayImport(1);
    const undoCountAfter = vm.runInContext("undoHistoryStack.length", sb);

    assert.ok(undoCountAfter > undoCountBefore, "undoDayImport should push day-scoped undo entry");
    assert.equal(m.days[1].cardPool[0].id, "p0");
    assert.equal(m.days[1].cardClaims[0][0].id, "c0");
    assert.deepEqual(Array.from(m.days[1].ckClaims[0]), ["k0"]);
    assert.equal(m.days[1].hd098.total, 1000);
    assert.equal(m.days[1].note, "Ghi chú gốc");
  } finally {
    sb.uiConfirm = origConfirm;
    sb.alert = origAlert;
    sb.uiAlert = origUiAlert;
    m.days[1] = savedDay !== "null" ? JSON.parse(savedDay) : sb.createEmptyDay();
    vm.runInContext(`currentTab = ${JSON.stringify(curTab)}; undoHistoryStack = []; redoHistoryStack = [];`, sb);
  }
});

test("V10.5 applySharedOverlayToDay auto-populates CRM note for Manager and countUnsyncedDaysThisMonth checks staff caches", () => {
  const m = sb.ensureMonth();
  const savedDay2 = JSON.stringify(m.days[2] || null);
  try {
    vm.runInContext(`cloudUser = { uid: "u_mgr", email: "ql@hni23.vn" }; cloudServerRole = "manager"; managerPreviewStaffMode = false;`, sb);
    const dayObj = sb.createEmptyDay();
    const sharedNode = {
      updatedAt: 5000,
      payload: JSON.stringify({
        ckDvReport: {
          total: 0,
          count: 0,
          items: [],
          excludedItems: [{ date: "06/12/2026", counterAcc: "", ref: "FT1", desc: "NOP TIEN CRM", amount: 5000000, crm: true }],
          uploadedAt: 5000
        }
      })
    };
    const res = sb.applySharedOverlayToDay(dayObj, sharedNode);
    assert.equal(res.applied, true);
    assert.match(res.day.note, /CRM/);

    // Staff unsynced check against cloudLastSyncedMap & caches
    const mk = sb.getMonthKey();
    m.days[2] = sb.createEmptyDay();
    vm.runInContext(`
      cloudUser = { uid: "u_st", email: "nv@hni23.vn" };
      cloudServerRole = "staff";
      cloudStaffPinnedSlot = 0;
      cloudLastSyncedMap = {};
      cloudRemoteDayStaffCache = {};
      cloudRemoteDaySharedCache = {};
      cloudPendingDirtyKeys.clear();
    `, sb);
    assert.equal(sb.countUnsyncedDaysThisMonth().includes(2), false);
    m.days[2].vals.erp[0] = 150000;
    assert.equal(sb.countUnsyncedDaysThisMonth().includes(2), true);
    const slicePayload = JSON.stringify(sb.extractStaffSlotSlice(sb.extractDayForCloud(m.days[2]), 0));
    sb.__tmpSlice = slicePayload;
    vm.runInContext(`
      cloudRemoteDayStaffCache[${JSON.stringify(mk)}] = { "2": { "0": { payload: __tmpSlice } } };
    `, sb);
    delete sb.__tmpSlice;
    assert.equal(sb.countUnsyncedDaysThisMonth().includes(2), false);
  } finally {
    m.days[2] = savedDay2 !== "null" ? JSON.parse(savedDay2) : sb.createEmptyDay();
    vm.runInContext(`cloudUser = null; cloudServerRole = null; cloudStaffPinnedSlot = null; cloudLastSyncedMap = {}; cloudRemoteDayStaffCache = {}; cloudRemoteDaySharedCache = {}; cloudPendingDirtyKeys.clear();`, sb);
  }
});

test("V10.5 buildStaffSlipData appends card_pending_adj with consistent positive/negative sign", () => {
  const m = sb.ensureMonth();
  const savedDay3 = JSON.stringify(m.days[3] || null);
  try {
    m.days[3] = sb.createEmptyDay();
    m.days[3].cardItems = [{ id: "card_1", key: "vnpay", staffIdx: 1, amount: 500000, detail: "POS Test" }];
    m.days[3].cardClaims[0] = [{ id: "card_1", from: 1, ts: 1000 }];
    const slip0 = sb.buildStaffSlipData(3, 0);
    const slip1 = sb.buildStaffSlipData(3, 1);
    const item0 = slip0.bmItems.find(x => x.key === "card_pending_adj");
    const item1 = slip1.bmItems.find(x => x.key === "card_pending_adj");
    assert.ok(item0 && item0.amount === 500000 && item0.sign === -1);
    assert.ok(item1 && item1.amount === -500000 && item1.sign === -1);
  } finally {
    m.days[3] = savedDay3 !== "null" ? JSON.parse(savedDay3) : sb.createEmptyDay();
  }
});

test("V11.0 lateSubmit restricts alerts to verified staff slots and persists signature deduplication", () => {
  const guardSrc = fs.readFileSync(path.join(ROOT, "src/js/00-store-switch-guard.js"), "utf8");
  assert.match(guardSrc, /"hni23_late_submit_sent_v1"\s*:\s*1/);

  const mk = sb.getMonthKey();
  const m = sb.ensureMonth();
  const savedDay4 = JSON.stringify(m.days[4] || null);
  const pushed = [];
  try {
    vm.runInContext(`
      window.firebase = { database: { ServerValue: { TIMESTAMP: 123456 } } };
      fbDb = {
        ref(p) {
          return {
            set(v) {
              __latePushes.push({ path: p, val: v });
              return Promise.resolve();
            },
            push() {
              return {
                set(v) {
                  __latePushes.push({ path: p, val: v });
                  return Promise.resolve();
                }
              };
            }
          };
        }
      };
      cloudServerRole = "manager";
      cloudUser = { uid: "u_mgr_v11", email: "admin.cu3@example.com" };
      cloudStaffPinnedSlot = null;
      managerActAsStaffSlot = -1;
      managerPreviewStaffMode = false;
      cloudLastSyncedMap = {};
    `, Object.assign(sb, { __latePushes: pushed }));

    // Manager/Admin local day differs from locked Cloud day -> must NOT emit lateSubmits
    const localMgrDay = sb.createEmptyDay();
    localMgrDay.vals.erp[0] = 500000;
    m.days[4] = JSON.parse(JSON.stringify(localMgrDay));
    const remoteLockedDay = JSON.parse(JSON.stringify(localMgrDay));
    remoteLockedDay.locked = true;
    const applyRes = sb.applyRemoteDayNode(mk, "4", { payload: JSON.stringify(remoteLockedDay) });
    assert.equal(applyRes.changed, true);
    assert.equal(pushed.length, 0);

    // Direct call under Manager must also be blocked
    sb.sendLateSubmitToCloud(mk, "4", JSON.stringify(localMgrDay), "Manager must not push");
    assert.equal(pushed.length, 0);

    // Real staff with verified slot 0 -> emits once, persists signature, deduplicates same slot data even if unrelated timestamps differ
    vm.runInContext(`
      cloudServerRole = "staff";
      cloudUser = { uid: "u_st_v11", email: "nv1@hni23.vn" };
      cloudStaffPinnedSlot = 0;
    `, sb);
    const staffDayA = sb.createEmptyDay();
    staffDayA.vals.bank[0] = 350000;
    staffDayA.sharedMergedAt = 1000;
    sb.sendLateSubmitToCloud(mk, "4", JSON.stringify(staffDayA), "Staff late submit");
    assert.equal(pushed.length, 1);
    assert.equal(pushed[0].val.by, "nv1@hni23.vn");
    assert.equal(pushed[0].val.slots, "1");
    // V14.1: khóa cố định theo nội dung (mọi máy cùng 1 khóa; QL đã xử lý thì Rules chặn gửi lại)
    assert.match(pushed[0].path, new RegExp(`/lateSubmits/ls_${mk}_4_1_[0-9a-f]{20}$`));
    assert.equal(pushed[0].path.split("/").pop(), sb.lateSubmitContentKey(mk, "4", [0], JSON.stringify(staffDayA)));
    assert.ok(JSON.parse(sb.localStorage.getItem("hni23_late_submit_sent_v1") || "[]").length >= 1);

    const staffDayB = JSON.parse(JSON.stringify(staffDayA));
    staffDayB.sharedMergedAt = 999999; // unrelated field change must not cause duplicate push for slot 0
    sb.sendLateSubmitToCloud(mk, "4", JSON.stringify(staffDayB), "Staff duplicate test");
    assert.equal(pushed.length, 1);

    // Actual slot change emits new alert
    staffDayB.vals.bank[0] = 450000;
    sb.sendLateSubmitToCloud(mk, "4", JSON.stringify(staffDayB), "Staff updated submit");
    assert.equal(pushed.length, 2);
  } finally {
    delete sb.__latePushes;
    m.days[4] = savedDay4 !== "null" ? JSON.parse(savedDay4) : sb.createEmptyDay();
    vm.runInContext(`fbDb = null; cloudUser = null; cloudServerRole = null; cloudStaffPinnedSlot = null; cloudLastSyncedMap = {}; lateSubmitSent.clear(); localStorage.removeItem("hni23_late_submit_sent_v1");`, sb);
  }
});

test("V11.0 persistCloudBaseMap deduplicates identical day/meta entries with __EQ_DB__ and restores verbatim", () => {
  const mk = sb.getMonthKey();
  const m = sb.ensureMonth();
  const savedDay5 = JSON.stringify(m.days[5] || null);
  try {
    m.days[5] = sb.createEmptyDay();
    m.days[5].vals.erp[0] = 880000;
    m.days[5].locked = true;
    const dayStr = JSON.stringify(sb.extractDayForCloud(m.days[5]));
    const metaStr = JSON.stringify(sb.extractMonthMetaForCloud(m));

    vm.runInContext(`
      cloudUser = { uid: "u_mgr_eq", email: "ql@hni23.vn" };
      cloudServerRole = "manager";
      cloudStaffPinnedSlot = null;
      cloudLastSyncedMap = {};
    `, sb);
    sb.__dayStr = dayStr;
    sb.__metaStr = metaStr;
    vm.runInContext(`
      cloudLastSyncedMap[${JSON.stringify(mk + "/day/5")}] = __dayStr;
      cloudLastSyncedMap[${JSON.stringify(mk + "/meta")}] = __metaStr;
    `, sb);
    delete sb.__dayStr;
    delete sb.__metaStr;

    sb.persistCloudBaseMap();
    const rawStored = sb.localStorage.getItem(sb.getCloudBaseStorageKey());
    const storedObj = JSON.parse(rawStored);
    assert.equal(storedObj[`${mk}/day/5`], "__EQ_DB__");
    assert.equal(storedObj[`${mk}/meta`], "__EQ_DB__");
    assert.ok(rawStored.length < dayStr.length);

    vm.runInContext(`cloudLastSyncedMap = {};`, sb);
    assert.equal(sb.loadPersistedCloudBaseMap(), true);
    const restoredDay = vm.runInContext(`cloudLastSyncedMap[${JSON.stringify(mk + "/day/5")}]`, sb);
    const restoredMeta = vm.runInContext(`cloudLastSyncedMap[${JSON.stringify(mk + "/meta")}]`, sb);
    assert.equal(restoredDay, dayStr);
    assert.equal(restoredMeta, metaStr);
  } finally {
    m.days[5] = savedDay5 !== "null" ? JSON.parse(savedDay5) : sb.createEmptyDay();
    vm.runInContext(`cloudUser = null; cloudServerRole = null; cloudStaffPinnedSlot = null; cloudLastSyncedMap = {}; clearPersistedCloudBaseMap();`, sb);
  }
});

test("V11.0 removes autoSuggestStaffDenoms helper, UI button, and CSS class", () => {
  assert.equal(typeof sb.autoSuggestStaffDenoms, "undefined");
  const viewsSrc = readModuleDir(ROOT, "render-views");
  const baseCssSrc = readCss(ROOT, "base");
  assert.equal(viewsSrc.includes("autoSuggestStaffDenoms"), false);
  assert.equal(viewsSrc.includes("btn-magic-denom"), false);
  assert.equal(baseCssSrc.includes("btn-magic-denom"), false);
});

test("V11.0 Manager note deletion persists across 3-way merge, slot overlay clear, and zero-diff confirm", async () => {
  const mk = sb.getMonthKey();
  const m = sb.ensureMonth();
  const savedDay6 = JSON.stringify(m.days[6] || null);
  try {
    // 1. 3-way merge when Manager deletes staffNote[0] -> must stay empty ""
    const baseA = sb.createEmptyDay();
    baseA.staffNotes[0] = "Thiếu 50k";
    const remoteA = JSON.parse(JSON.stringify(baseA));
    const localA = JSON.parse(JSON.stringify(baseA));
    localA.staffNotes[0] = "";
    const mergedA = sb.mergeDayThreeWay(baseA, localA, remoteA, false, -1);
    assert.equal(mergedA.merged.staffNotes[0], "");

    // 2. 3-way merge when Manager received note via dayStaff (base empty) and deleted locally with newer slotMergedAt
    const baseB = sb.createEmptyDay();
    const remoteB = sb.createEmptyDay();
    remoteB.staffNotes[0] = "Ghi chú NV cũ";
    remoteB.slotMergedAt = { "0": 1000 };
    const localB = sb.createEmptyDay();
    localB.staffNotes[0] = "";
    localB.slotMergedAt = { "0": 2000 };
    const mergedB = sb.mergeDayThreeWay(baseB, localB, remoteB, false, -1);
    assert.equal(mergedB.merged.staffNotes[0], "");

    // 3. updStaffNote(day, 0, "") as Manager clears cached dayStaff overlay & stamps slotMergedAt
    m.days[6] = sb.createEmptyDay();
    m.days[6].staffNotes[0] = "Cần xóa";
    m.days[6].vals.bank[0] = 200000;
    m.days[6].staffDenoms[0] = [0, 1, 0, 0, 0, 0, 0, 0, 0]; // 200.000 đ (diff = 0)
    vm.runInContext(`
      cloudUser = { uid: "u_mgr_note", email: "ql@hni23.vn" };
      cloudServerRole = "manager";
      cloudStaffPinnedSlot = null;
      managerActAsStaffSlot = -1;
      managerPreviewStaffMode = false;
      currentTab = "day-6";
      cloudRemoteDayStaffCache = { [${JSON.stringify(mk)}]: { "6": { "0": { payload: "old", updatedAt: 1000 } } } };
    `, sb);
    sb.updStaffNote(6, 0, "");
    assert.equal(m.days[6].staffNotes[0], "");
    const cacheAfter = vm.runInContext(`cloudRemoteDayStaffCache[${JSON.stringify(mk)}]?.["6"]?.["0"] ?? null`, sb);
    assert.equal(cacheAfter, null);

    // 4. finalizeStaffCashClose under Manager act-as-staff with diff===0 strips old auto diff-reason line while keeping manual lines
    const origAskPrint = sb.openHandoverSlipThenEnd;
    sb.openHandoverSlipThenEnd = () => {};
    try {
      m.days[6].staffNotes[0] = "Ghi chú giữ\n📝 Lý do lệch -50.000đ: Thiếu tiền lẻ";
      m.days[6].staffConfirms[0] = { ts: 1000, time: "15:00", who: "nv@hni23.vn", sig: "old", diff: -50000, reason: "Thiếu tiền lẻ" };
      vm.runInContext(`managerActAsStaffSlot = 0;`, sb);
      sb.finalizeStaffCashClose({ dayNum: 6, slot: 0, name: "NV1", chot: 200000, nop: 200000, diff: 0 }, "");
      assert.equal(m.days[6].staffNotes[0], "Ghi chú giữ");
    } finally {
      sb.openHandoverSlipThenEnd = origAskPrint;
    }

    // 5. mgrTodoAcceptChanged when diff becomes 0 strips old reason & auto diff-reason line
    vm.runInContext(`managerActAsStaffSlot = -1;`, sb);
    m.days[6].staffNotes[0] = "📝 Lý do lệch -20.000đ: Khác: abc";
    m.days[6].staffConfirms[0] = { ts: 1000, time: "15:00", who: "nv@hni23.vn", sig: "stale_sig", diff: -20000, reason: "Khác: abc" };
    await sb.mgrTodoAcceptChanged(6, 0, true);
    assert.equal(m.days[6].staffNotes[0], "");
    assert.equal(m.days[6].staffConfirms[0].reason, undefined);
    assert.equal(m.days[6].staffConfirms[0].diff, undefined);
  } finally {
    m.days[6] = savedDay6 !== "null" ? JSON.parse(savedDay6) : sb.createEmptyDay();
    vm.runInContext(`cloudUser = null; cloudServerRole = null; cloudStaffPinnedSlot = null; managerActAsStaffSlot = -1; cloudRemoteDayStaffCache = {};`, sb);
  }
});

test("V11.0 STAFF_ALWAYS_OPEN_KEYS keeps exact 9 staff rows open and blocks direct manual edits on restricted rows", async () => {
  // V19.3: ghim đồng hồ sandbox lúc 12:00 giờ VN của ngày VN hôm nay — trước đây bài này hỏng từ 23h tới 24h giờ VN
  // (V19.0: NV tự khóa sổ ngày hôm nay lúc 23h).
  vm.runInContext(`(() => {
    const RealDate = Date, start = RealDate.now(), n = new RealDate(start + 7 * 3600000);
    const base = RealDate.UTC(n.getUTCFullYear(), n.getUTCMonth(), n.getUTCDate(), 5, 0, 0);
    class PinnedDate extends RealDate {
      constructor(...a) { if (a.length === 0) super(base + (RealDate.now() - start)); else super(...a); }
      static now() { return base + (RealDate.now() - start); }
    }
    globalThis.__RealDateV11 = RealDate;
    globalThis.Date = PinnedDate;
  })()`, sb);
  try {
  const vnD = new Date(Date.now() + 7 * 3600000);
  const y = vnD.getUTCFullYear();
  const mo = vnD.getUTCMonth() + 1;
  const dToday = vnD.getUTCDate();
  vm.runInContext(`currentYear = ${y}; currentMonth = ${mo}; currentTab = "day-${dToday}";`, sb);
  const m = sb.ensureMonth();
  const savedToday = JSON.stringify(m.days[dToday] || null);
  const openKeys = [
    "bank", "cuoc", "cmgs", "sim_online", "thukhac_dv", "cuoc_truoc",
    "giamtru_dv", "tragop_taichinh", "thukhac_erp", "giamtru_erp"
  ];
  const blockedKeys = ["erp", "dv098", "vnpay", "ck_dv"];
  try {
    const keySetSize = vm.runInContext(`STAFF_ALWAYS_OPEN_KEYS.size`, sb);
    assert.equal(keySetSize, 10);
    for (const k of openKeys) {
      assert.equal(vm.runInContext(`STAFF_ALWAYS_OPEN_KEYS.has(${JSON.stringify(k)})`, sb), true);
    }

    // Manager with default report-row lock: Bank must be editable without unlocking Dòng BC, ERP remains locked
    m.days[dToday] = sb.createEmptyDay();
    vm.runInContext(`
      cloudUser = { uid: "u_mgr_r", email: "ql@hni23.vn" };
      cloudServerRole = "manager";
      cloudStaffPinnedSlot = null;
      reportUnlockTagMem = "";
    `, sb);
    await sb.updVal(dToday, "bank", 0, "120000", null);
    await sb.updVal(dToday, "erp", 0, "500000", null);
    assert.equal(m.days[dToday].vals.bank[0], 120000);
    assert.equal(m.days[dToday].vals.erp[0], 0);

    // Verified staff on today: all 9 openKeys are editable; blockedKeys cannot be edited manually; toggleMyCkClaim still works
    m.days[dToday] = sb.createEmptyDay();
    const ckItem = { date: "06/12", counterAcc: "TK1", ref: "FT1", desc: "NV1 nop", amount: 250000 };
    m.days[dToday].ckDvReport = {
      total: 250000, count: 1, fileName: "ck.xlsx", uploadedAt: Date.now(),
      items: [ckItem],
      excludedItems: [], excludedTotal: 0
    };
    const ckId = sb.buildCkItemIdMap(m.days[dToday].ckDvReport.items).get(ckItem);
    assert.ok(ckId);
    vm.runInContext(`
      cloudUser = { uid: "u_st_r", email: "nv1@hni23.vn" };
      cloudServerRole = "staff";
      cloudStaffPinnedSlot = 0;
    `, sb);
    for (let i = 0; i < openKeys.length; i++) {
      await sb.updVal(dToday, openKeys[i], 0, String((i + 1) * 10000), null);
      assert.equal(m.days[dToday].vals[openKeys[i]][0], (i + 1) * 10000, `Expected ${openKeys[i]} to be editable for staff`);
    }
    for (const bk of blockedKeys) {
      await sb.updVal(dToday, bk, 0, "99000", null);
      assert.equal(m.days[dToday].vals[bk][0], 0, `Expected ${bk} to stay blocked for manual staff edit`);
    }
    await sb.toggleMyCkClaim(dToday, ckId);
    assert.equal(m.days[dToday].vals.ck_dv[0], 250000);
    assert.deepEqual(Array.from(m.days[dToday].ckClaims[0]), [ckId]);
  } finally {
    m.days[dToday] = savedToday !== "null" ? JSON.parse(savedToday) : sb.createEmptyDay();
    vm.runInContext(`cloudUser = null; cloudServerRole = null; cloudStaffPinnedSlot = null;`, sb);
  }
  } finally {
    vm.runInContext(`globalThis.Date = globalThis.__RealDateV11; delete globalThis.__RealDateV11;`, sb);
  }
});

test("APP_VERSION khớp src/js/app-version.js và built index.html/sw.js match when provided", () => {
  assert.equal(vm.runInContext("APP_VERSION", sb), APP_VER);
  const swPath = process.env.HNI23_BUILD_SW;
  const htmlPath = process.env.HNI23_BUILD_HTML;
  if (swPath && fs.existsSync(swPath)) {
    const swTxt = fs.readFileSync(swPath, "utf8");
    assert.ok(swTxt.includes(APP_VER), `Built sw.js should include ${APP_VER}`);
  }
  if (htmlPath && fs.existsSync(htmlPath)) {
    const htmlTxt = fs.readFileSync(htmlPath, "utf8");
    assert.ok(htmlTxt.includes(APP_VER), `Built index.html should include ${APP_VER}`);
  }
});

test("V16.5 kho trạng thái: biến đọc/ghi qua cầu nối đi đúng vào module (setX và gán thẳng từ test)", () => {
  vm.runInContext("setCurrentYear(2030); setCurrentMonth(4);", sb);
  assert.equal(vm.runInContext("currentYear", sb), 2030);
  assert.equal(vm.runInContext("getMonthKey()", sb), "2030-04");
  vm.runInContext("currentYear = 2031;", sb);
  assert.equal(vm.runInContext("getMonthKey()", sb), "2031-04");
  const desc = Object.getOwnPropertyDescriptor(sb, "currentYear");
  assert.equal(typeof desc.get, "function", "currentYear trên globalThis là thuộc tính đọc từ kho module");
  vm.runInContext("const __vp = vnDateParts(Date.now()); setCurrentYear(__vp.year); setCurrentMonth(__vp.month);", sb);
});

test("V12.0 normalizeCalcExpr strips currency cleanly before tr/k expansion and supports unicode minus", () => {
  const r1 = sb.normalizeCalcExpr("1,5tr + 35,5k vnđ", 0);
  assert.equal(r1.invalidReason, "");
  assert.equal(r1.isFormula, true);
  assert.equal(sb.evalSafeArithmetic(r1.expr), 1535500);

  const r2 = sb.normalizeCalcExpr("=2tr5 − 20.000 đ", 0);
  assert.equal(r2.invalidReason, "");
  assert.equal(r2.forceAbsolute, true);
  assert.equal(sb.evalSafeArithmetic(r2.expr), 2480000);

  const r3 = sb.normalizeCalcExpr("75.0000", 0);
  assert.notEqual(r3.invalidReason, "");
});

test("V12.0 numberToVietnameseWords handles billions, ngan ty, and negative amounts accurately", () => {
  assert.equal(sb.numberToVietnameseWords(0), "Không đồng");
  assert.equal(sb.numberToVietnameseWords(1000000000), "Một tỷ đồng chẵn./.");
  assert.equal(sb.numberToVietnameseWords(1000000000000), "Một nghìn tỷ đồng chẵn./.");
  assert.equal(sb.numberToVietnameseWords(-50000), "Âm năm mươi nghìn đồng chẵn./.");
  assert.equal(sb.numberToVietnameseWords(250000, true), "Hai trăm năm mươi ngàn đồng chẵn");
});

test("V12.0 parseNumberVN handles unicode minus, currency tags, trailing minus, parentheses, and rejects dates/times", () => {
  assert.equal(sb.parseNumberVN("−125.000 đ"), -125000);
  assert.equal(sb.parseNumberVN("(50.000 vnđ)"), -50000);
  assert.equal(sb.parseNumberVN("45000-"), -45000);
  assert.equal(sb.parseNumberVN("1.234.567"), 1234567);
  assert.ok(Number.isNaN(sb.parseNumberVN("06/12/2026")));
  assert.ok(Number.isNaN(sb.parseNumberVN("14:30")));
});

test("V12.0 materializeCloudBaseForDirty materializes __EQ_DB__ markers before dirty save overwrites base", () => {
  const mk = sb.getMonthKey();
  const m = sb.ensureMonth();
  const savedDay7 = JSON.stringify(m.days[7] || null);
  try {
    vm.runInContext(`cloudUser = { uid: "u_mgr_v12", email: "ql@hni23.vn" }; cloudServerRole = "manager"; cloudStaffPinnedSlot = null;`, sb);
    m.days[7] = sb.createEmptyDay();
    m.days[7].vals.bank[0] = 200000;
    const cleanDay = sb.extractDayForCloud(m.days[7]);
    const dayStr = JSON.stringify(cleanDay);
    sb.__v12DayStr = dayStr;
    vm.runInContext(`cloudLastSyncedMap[${JSON.stringify(mk + "/day/7")}] = __v12DayStr;`, sb);
    delete sb.__v12DayStr;

    sb.persistCloudBaseMap();
    const storedBefore = JSON.parse(sb.localStorage.getItem(sb.getCloudBaseStorageKey()));
    assert.equal(storedBefore[`${mk}/day/7`], "__EQ_DB__");

    assert.equal(sb.loadPersistedCloudBaseMap(), true);
    m.days[7].vals.bank[0] = 777000;
    sb.saveDB(`${mk}/day/7`);

    const storedAfter = JSON.parse(sb.localStorage.getItem(sb.getCloudBaseStorageKey()));
    assert.equal(storedAfter[`${mk}/day/7`], dayStr);

    vm.runInContext(`cloudLastSyncedMap = {};`, sb);
    assert.equal(sb.loadPersistedCloudBaseMap(), true);
    assert.equal(vm.runInContext(`cloudLastSyncedMap[${JSON.stringify(mk + "/day/7")}]`, sb), dayStr);
  } finally {
    m.days[7] = savedDay7 !== "null" ? JSON.parse(savedDay7) : sb.createEmptyDay();
    vm.runInContext(`cloudUser = null; cloudServerRole = null; cloudStaffPinnedSlot = null; cloudLastSyncedMap = {}; clearPersistedCloudBaseMap();`, sb);
  }
});

test("V19.6 materializeCloudBaseForDirty handles array dirtyHint without matching false prefix or leaving __EQ_DB__ stale", () => {
  const mk = sb.getMonthKey();
  const m = sb.ensureMonth();
  const savedDay7 = JSON.stringify(m.days[7] || null);
  const savedNote = m.defaultSatSubmit;
  try {
    vm.runInContext(`cloudUser = { uid: "u_mgr_v196", email: "ql@hni23.vn" }; cloudServerRole = "manager"; cloudStaffPinnedSlot = null;`, sb);
    m.days[7] = sb.createEmptyDay();
    m.days[7].vals.bank[0] = 321000;
    const dayStr = JSON.stringify(sb.extractDayForCloud(m.days[7]));
    const metaStr = JSON.stringify(sb.extractMonthMetaForCloud(m));
    sb.__v196DayStr = dayStr;
    sb.__v196MetaStr = metaStr;
    vm.runInContext(`cloudLastSyncedMap[${JSON.stringify(mk + "/day/7")}] = __v196DayStr; cloudLastSyncedMap[${JSON.stringify(mk + "/meta")}] = __v196MetaStr;`, sb);
    delete sb.__v196DayStr;
    delete sb.__v196MetaStr;

    sb.persistCloudBaseMap();
    const storedBefore = JSON.parse(sb.localStorage.getItem(sb.getCloudBaseStorageKey()));
    assert.equal(storedBefore[`${mk}/day/7`], "__EQ_DB__");
    assert.equal(storedBefore[`${mk}/meta`], "__EQ_DB__");

    assert.equal(sb.loadPersistedCloudBaseMap(), true);
    m.days[7].vals.bank[0] = 654000;
    m.defaultSatSubmit = m.defaultSatSubmit === "Có" ? "Không" : "Có";
    sb.saveDB([`${mk}/day/7`, `${mk}/meta`]);

    const storedAfter = JSON.parse(sb.localStorage.getItem(sb.getCloudBaseStorageKey()));
    assert.equal(storedAfter[`${mk}/day/7`], dayStr);
    assert.equal(storedAfter[`${mk}/meta`], metaStr);
  } finally {
    m.days[7] = savedDay7 !== "null" ? JSON.parse(savedDay7) : sb.createEmptyDay();
    m.defaultSatSubmit = savedNote;
    vm.runInContext(`cloudUser = null; cloudServerRole = null; cloudStaffPinnedSlot = null; cloudLastSyncedMap = {}; clearPersistedCloudBaseMap();`, sb);
  }
});

test("V12.0 BCCS2 re-import with hasBankInFile=false preserves bank column and retains applied CCQ amount", () => {
  const mk = sb.getMonthKey();
  const m = sb.ensureMonth();
  const savedDay8 = JSON.stringify(m.days[8] || null);
  try {
    vm.runInContext(`cloudUser = { uid: "u_mgr_b12", email: "ql@hni23.vn" }; cloudServerRole = "manager"; cloudStaffPinnedSlot = null;`, sb);
    m.days[8] = sb.createEmptyDay();
    m.days[8].vals.bank[0] = 333000;
    m.days[8].bccsCcqItems = [{
      id: "ccq_v12_test",
      label: "Chuyển chủ quyền không cấp SIM",
      amount: 55000,
      hintStaffIdx: 0,
      assignedStaffIdx: 0,
      status: "applied",
      applied: true
    }];
    sb.commitImportPayload({
      day: 8,
      type: "bccs",
      knownSums: { dv098: [200000, 0, 0, 0, 0, 0, 0, 0, 0], bank: Array(9).fill(0) },
      knownMatchedRows: [0],
      unknownList: [],
      knownCardItems: [],
      cardPoolItems: [],
      knownCcqItems: [{ id: "ccq_v12_test", label: "Chuyển chủ quyền không cấp SIM", amount: 55000, hintStaffIdx: 0 }],
      fileReportedTotal: null,
      hasBankInFile: false,
      sharedReportDraft: null,
      hd098Lines: null,
      hd098FileName: ""
    }, [], false, false, [0]);
    assert.equal(m.days[8].vals.bank[0], 333000);
    assert.equal(m.days[8].vals.dv098[0], 255000);
    assert.equal(m.days[8].bccsCcqItems[0].status, "applied");
  } finally {
    m.days[8] = savedDay8 !== "null" ? JSON.parse(savedDay8) : sb.createEmptyDay();
    vm.runInContext(`cloudUser = null; cloudServerRole = null; cloudStaffPinnedSlot = null;`, sb);
  }
});

test("V12.0 scope='meta' undo restores month staff metadata without reverting day edits", () => {
  const m = sb.ensureMonth();
  const savedDay9 = JSON.stringify(m.days[9] || null);
  const origStaff0Name = m.staff[0].name;
  try {
    vm.runInContext(`cloudUser = { uid: "u_mgr_u12", email: "ql@hni23.vn" }; cloudServerRole = "manager"; cloudStaffPinnedSlot = null; undoHistoryStack = []; redoHistoryStack = [];`, sb);
    m.days[9] = sb.createEmptyDay();
    m.days[9].vals.erp[0] = 900000;

    sb.pushUndoState("Đổi tên NV", null, "meta");
    assert.equal(vm.runInContext(`undoHistoryStack[undoHistoryStack.length - 1].scope`, sb), "meta");

    m.staff[0].name = "TEMP_V12_NV";
    m.days[9].vals.erp[0] = 950000;

    assert.equal(sb.performAppUndo(), true);
    assert.equal(m.staff[0].name, origStaff0Name);
    assert.equal(m.days[9].vals.erp[0], 950000);

    assert.equal(sb.performAppRedo(), true);
    assert.equal(m.staff[0].name, "TEMP_V12_NV");
    assert.equal(m.days[9].vals.erp[0], 950000);
  } finally {
    m.staff[0].name = origStaff0Name;
    m.days[9] = savedDay9 !== "null" ? JSON.parse(savedDay9) : sb.createEmptyDay();
    vm.runInContext(`undoHistoryStack = []; redoHistoryStack = []; cloudUser = null; cloudServerRole = null; cloudStaffPinnedSlot = null;`, sb);
  }
});

test("V12.0 dedupeCkDvReportItems deduplicates tx twins cleanly and partial dayStaff cache merge preserves other slots", async () => {
  const mk = sb.getMonthKey();
  const m = sb.ensureMonth();
  const savedDay10 = JSON.stringify(m.days[10] || null);
  try {
    m.days[10] = sb.createEmptyDay();
    const it1 = { date: "10/12", counterAcc: "TK1", ref: "FT999123", desc: "CK 1", amount: 150000 };
    const it2 = { date: "10/12", counterAcc: "TK1", ref: "FT999123", desc: "CK 1", amount: 150000 };
    m.days[10].ckDvReport = { total: 300000, count: 2, fileName: "ck.xlsx", uploadedAt: 1, items: [it1, it2], excludedItems: [], excludedTotal: 0 };
    const idMap = sb.buildCkItemIdMap(m.days[10].ckDvReport.items);
    const id1 = idMap.get(it1);
    const id2 = idMap.get(it2);
    m.days[10].ckClaims[0] = [id1, id2];
    m.days[10].vals.ck_dv[0] = 300000;

    const dedupeRes = sb.dedupeCkDvReportItems(m.days[10]);
    assert.equal(dedupeRes.removed, 1);
    assert.equal(dedupeRes.claimFix, 1);
    assert.deepEqual(Array.from(dedupeRes.changedSlots), [0]);
    assert.equal(m.days[10].vals.ck_dv[0], 150000);
    assert.equal(m.days[10].ckDvReport.total, 150000);

    // Partial dayStaff cache merge preserves slot 1 when slot 0 updates individually
    vm.runInContext(`cloudRemoteDayStaffCache = {};`, sb);
    const slice1 = sb.extractStaffSlotSlice(m.days[10], 1);
    slice1.staffNote = "Ghi chú slot 1";
    sb.applyRemoteDayStaffGroup(mk, "10", { "1": { payload: JSON.stringify(slice1), updatedAt: 1000, clientId: "other_1" } }, false);
    const slice0 = sb.extractStaffSlotSlice(m.days[10], 0);
    slice0.staffNote = "Ghi chú slot 0";
    sb.applyRemoteDayStaffGroup(mk, "10", { "0": { payload: JSON.stringify(slice0), updatedAt: 1001, clientId: "other_0" } }, true);

    assert.ok(vm.runInContext(`!!cloudRemoteDayStaffCache[${JSON.stringify(mk)}]["10"]["1"]`, sb));
    assert.ok(vm.runInContext(`!!cloudRemoteDayStaffCache[${JSON.stringify(mk)}]["10"]["0"]`, sb));
    assert.equal(await sb.syncStaffProjectionsForMonthDays("HNI23", mk, sb.extractMonthMetaForCloud(m), { "10": m.days[10] }, null, "ql@hni23.vn"), false);
  } finally {
    m.days[10] = savedDay10 !== "null" ? JSON.parse(savedDay10) : sb.createEmptyDay();
    vm.runInContext(`cloudRemoteDayStaffCache = {};`, sb);
  }
});

test("V14.2 DV_ROWS theo đúng thứ tự yêu cầu, CMGS đổi tên Chuyển mạng giữ số, SIM TT ONLINE đổi tên Sim đã thanh toán, NV sửa được", () => {
  const keys = vm.runInContext("DV_ROWS.map(r => r.key)", sb);
  assert.deepEqual(Array.from(keys), ["dv098", "bank", "cuoc", "cuoc_truoc", "cmgs", "sim_online", "giamtru_dv", "thukhac_dv", "ck_dv"]);
  assert.equal(vm.runInContext(`DV_ROWS.find(r => r.key === "cmgs").label`, sb), "Chuyển mạng giữ số");
  assert.equal(vm.runInContext(`DV_ROWS.find(r => r.key === "sim_online").label`, sb), "Sim đã thanh toán");
  assert.equal(vm.runInContext(`STAFF_ALWAYS_OPEN_KEYS.has("sim_online")`, sb), true);
});

/** Các ngày trong bài đều phải là ngày đã qua: mở một tháng đã qua. Trả về hàm trả lại tháng đang mở. */
function openPastMonth() {
  const [y, m] = vm.runInContext("[currentYear, currentMonth]", sb);
  vm.runInContext("currentYear = 2026; currentMonth = 11", sb);
  return () => vm.runInContext(`currentYear = ${y}; currentMonth = ${m}`, sb);
}

test("V14.2 đổi người cùng STT giữa tháng: các ngày trước giữ tên + mã người cũ, từ ngày bắt đầu là người mới", () => {
  const reopen = openPastMonth();
  const m = sb.ensureMonth();
  const savedStaff = JSON.stringify(m.staff);
  const savedDays = {};
  [3, 10, 12, 20].forEach(d => { savedDays[d] = m.days[d] ? JSON.stringify(m.days[d]) : null; });
  try {
    for (let i = 0; i < 9; i++) m.staff[i] = { ...(m.staff[i] || {}), name: `NV${i + 1}`, erpCode: "", erpHashes: [], bccs: "" };
    m.staff[2] = { name: "An", fullName: "Nguyễn Văn An", erpCode: "551122", erpHashes: [], bccs: "an_hni23" };
    m.staff[4] = { name: "Chi", erpCode: "553344", erpHashes: [], bccs: "" };
    [3, 10, 12, 20].forEach(d => { m.days[d] = sb.createEmptyDay(); });
    m.days[3].vals.erp[2] = 1000000;
    m.days[10].staffNotes[2] = "ghi chú An";
    m.days[12].vals.erp[4] = 500000; // ngày 12 STT 3 không có số -> không cần giữ
    m.days[20].vals.erp[2] = 2000000;
    m.days[10].vals.erp[4] = 700000; // NV khác cùng ngày không bị ảnh hưởng
    const kept = sb.applyStaffReplacementFromDay(m, 2, 15);
    assert.deepEqual(Array.from(kept), [3, 10]);
    m.staff[2] = { name: "Bình", erpCode: "667788", erpHashes: [], bccs: "binh_hni23" };
    assert.equal(sb.getDayStaffName(m, 3, 2), "An");
    assert.equal(sb.getDayStaffName(m, 10, 2), "An");
    assert.equal(sb.getDayStaffName(m, 20, 2), "Bình");
    assert.equal(sb.getDayStaffName(m, 10, 4), "Chi");
    assert.equal(m.days[12].dayStaffOverrides?.["2"], undefined);
    // Nạp lại báo cáo ngày cũ: mã của An vẫn vào đúng cột STT 3; ngày mới: mã của Bình vào STT 3, mã An không còn khớp.
    assert.equal(sb.matchStaffIndex("551122-Nguyen Van An\t100000", m, 3), 2);
    assert.equal(sb.matchStaffIndex("667788-Binh\t100000", m, 20), 2);
    assert.equal(sb.matchStaffIndex("551122-Nguyen Van An\t100000", m, 20), -1);
    assert.equal(sb.matchStaffIndex("553344-Chi\t100000", m, 3), 4);
    // Dữ liệu ngày cũ khi đẩy Cloud vẫn mang tên người cũ (Worker / máy khác đọc được).
    const cloudDay = sb.extractDayForCloud(m.days[3]);
    assert.equal(cloudDay.dayStaffOverrides["2"].name, "An");
    // Gọi lại (đổi người lần 2) không đè ngày đã giữ tên.
    m.staff[2] = { name: "Bình", erpCode: "667788", erpHashes: [], bccs: "" };
    assert.deepEqual(Array.from(sb.applyStaffReplacementFromDay(m, 2, 25)), [20]);
    assert.equal(sb.getDayStaffName(m, 3, 2), "An");
    assert.equal(sb.getDayStaffName(m, 20, 2), "Bình");
  } finally {
    reopen();
    JSON.parse(savedStaff).forEach((st, i) => { m.staff[i] = st; });
    Object.keys(savedDays).forEach(d => { if (savedDays[d]) m.days[d] = JSON.parse(savedDays[d]); else delete m.days[d]; });
  }
});

test("V14.2 Nhân sự 👥: lịch sử theo STT, tìm lần đổi gần nhất và hoàn tác trả lại người cũ", () => {
  const reopen = openPastMonth();
  const m = sb.ensureMonth();
  const savedStaff = JSON.stringify(m.staff);
  const savedDays = {};
  for (let d = 1; d <= 31; d++) savedDays[d] = m.days[d] ? JSON.stringify(m.days[d]) : null;
  try {
    for (let d = 1; d <= 31; d++) m.days[d] = sb.createEmptyDay();
    m.staff[1] = { name: "Toán", fullName: "Lê Toán", erpCode: "112233", erpHashes: [], bccs: "toan_hni" };
    [2, 5, 16, 18].forEach(d => { m.days[d] = sb.createEmptyDay(); m.days[d].vals.erp[1] = 100000 * d; });
    assert.equal(sb.findLatestStaffSwap(m, 1), null);
    const kept = sb.applyStaffReplacementFromDay(m, 1, 15);
    assert.deepEqual(Array.from(kept), [2, 5]);
    m.staff[1] = { name: "Hải", erpCode: "445566", erpHashes: [], bccs: "hai_hni" };
    const runs = sb.computeStaffSlotHistory(m, 1);
    assert.deepEqual(JSON.parse(JSON.stringify(runs.map(r => [r.name, r.from, r.to, r.days.length, r.kept]))), [["Toán", 2, 5, 2, true], ["Hải", 16, 18, 2, false]]);
    const latest = sb.findLatestStaffSwap(m, 1);
    assert.equal(latest.snap.name, "Toán");
    assert.deepEqual(Array.from(latest.days), [2, 5]);
    sb.undoStaffSwapData(m, 1, latest);
    assert.equal(m.staff[1].name, "Toán");
    assert.equal(m.staff[1].erpCode, "112233");
    assert.equal(m.staff[1].bccs, "toan_hni");
    assert.equal(m.days[2].dayStaffOverrides?.["1"], undefined);
    assert.equal(sb.getDayStaffName(m, 18, 1), "Toán");
    assert.equal(sb.findLatestStaffSwap(m, 1), null);
    assert.equal(sb.computeStaffSlotHistory(m, 1).length, 1);
    // ERP trùng với STT khác bị chặn
    m.staff[3] = { name: "Lan", erpCode: "778899", erpHashes: [], bccs: "" };
    assert.match(sb.findStaffErpConflict(m, 1, "778899"), /STT 4/);
    assert.equal(sb.findStaffErpConflict(m, 1, "112233"), "");
  } finally {
    reopen();
    JSON.parse(savedStaff).forEach((st, i) => { m.staff[i] = st; });
    Object.keys(savedDays).forEach(d => { if (savedDays[d]) m.days[d] = JSON.parse(savedDays[d]); else delete m.days[d]; });
  }
});

test("V14.2 gộp công nợ N-1/N-2 vào chia mệnh giá & giấy nộp: cuối tuần, T7 không nộp, nhiều ngày nợ, không nợ, tắt/bật tay, ngày đã khóa, lễ đầu tháng", () => {
  const J = (x) => JSON.parse(JSON.stringify(x));
  // Ứng dụng thật: mỗi lần lưu (saveDB) tăng dbDataRevision nên cache calcDay tự hết hạn; ở đây xóa cache trước mỗi bước.
  const run = (code) => vm.runInContext(`calcDayRenderCache = null; ${code}`, sb);
  run(`__svDb = db; __svY = currentYear; __svM = currentMonth; currentYear = 2026; currentMonth = 12; db = {};`);
  try {
    // DENOMS: [500k,200k,100k,50k,20k,10k,5k,2k,1k]. 05/12/2026 = Thứ 7, 06/12 = Chủ nhật, 07/12 = Thứ 2.
    run(`{
      const m = ensureMonth("2026-12");
      m.defaultSatSubmit = "Có";
      const d4 = m.days[4], d5 = m.days[5], d6 = m.days[6], d7 = m.days[7];
      d5.vals.erp[0] = 2000000; d5.staffDenoms[0] = [4,0,0,0,0,0,0,0,0];
      d5.vals.dv098[1] = 300000; d5.staffDenoms[1] = [0,1,1,0,0,0,0,0,0];
      d6.vals.erp[0] = 1000000; d6.staffDenoms[0] = [2,0,0,0,0,0,0,0,0];
      d6.vals.dv098[1] = 200000; d6.staffDenoms[1] = [0,1,0,0,0,0,0,0,0];
      d7.vals.erp[0] = 700000; d7.staffDenoms[0] = [1,1,0,0,0,0,0,0,0];
    }`);
    // 1. Không có công nợ (Thứ 2): chia như cũ, chỉ tiền trong ngày.
    let c7 = sb.calcDay(7);
    assert.equal(c7.debtMerged, false);
    assert.equal(c7.hasCarriedDebt, false);
    assert.equal(c7.splitTargetBM, 700000);
    assert.equal(c7.sumSplitBM, 700000);
    assert.deepEqual(J(c7.remDenoms), [0,0,0,0,0,0,0,0,0]);
    // 2. Chủ nhật (T7 có nộp): tự gộp tiền T7 + CN, chia theo tổng công nợ.
    let c6 = sb.calcDay(6);
    assert.equal(c6.n1_erp, 2000000);
    assert.equal(c6.n1_dv, 300000);
    assert.equal(c6.debtMerged, true);
    assert.deepEqual(J(c6.debtChainDays), [5, 6]);
    assert.equal(c6.splitTargetBM, 3000000);
    assert.equal(c6.splitTargetDV, 500000);
    assert.equal(c6.sumSplitBM, 3000000);
    assert.equal(c6.sumSplitDV, 500000);
    assert.deepEqual(J(c6.splitPool), [6,2,1,0,0,0,0,0,0]);
    assert.deepEqual(J(c6.remDenoms), [0,0,0,0,0,0,0,0,0]);
    assert.equal(c6.diffSplitBM, 0);
    assert.equal(c6.diffSplitDV, 0);
    assert.equal(c6.totalDebtERP, c6.splitTargetBM);
    assert.equal(c6.totalDebtDV, c6.splitTargetDV);
    assert.deepEqual(J(sb.getDebtMergeCarriedMap()), { 5: 6 });
    assert.equal(sb.findDebtMergeTargetDay(5), 6);
    assert.equal(sb.findDebtMergeTargetDay(7), 0);
    assert.equal(sb.getDebtMergeSlipDateStr(c6), "05/12-06/12/2026");
    // 3. Tắt tay ("Chỉ nộp tiền trong ngày") -> như cũ; bật lại -> gộp.
    run(`ensureMonth("2026-12").days[6].debtMerge = "off";`);
    c6 = sb.calcDay(6);
    assert.equal(c6.debtMerged, false);
    assert.equal(c6.splitTargetBM, 1000000);
    assert.equal(c6.sumSplitBM, 1000000);
    assert.deepEqual(J(sb.getDebtMergeCarriedMap()), {});
    run(`ensureMonth("2026-12").days[6].debtMerge = "on";`);
    assert.equal(sb.calcDay(6).debtMerged, true);
    // Cloud giữ lựa chọn
    assert.equal(run(`extractDayForCloud(ensureMonth("2026-12").days[6]).debtMerge`), "on");
    assert.equal(run(`extractDayForCloud({ ...ensureMonth("2026-12").days[6], debtMerge: "x" }).debtMerge`), "");
    run(`ensureMonth("2026-12").days[6].debtMerge = "";`);
    // 4. Ngày đã khóa (dữ liệu cũ, chưa chọn): giữ nguyên kiểu cũ, không tự đổi phiếu đã in.
    run(`ensureMonth("2026-12").days[6].locked = true;`);
    assert.equal(sb.calcDay(6).debtMerged, false);
    run(`ensureMonth("2026-12").days[6].debtMerge = "on";`);
    assert.equal(sb.calcDay(6).debtMerged, true);
    run(`{ const d = ensureMonth("2026-12").days[6]; d.locked = false; d.debtMerge = ""; }`);
    // Đã chia tay từ trước (dữ liệu cũ) -> không tự gộp.
    run(`ensureMonth("2026-12").days[6].splitBM = [2,0,0,0,0,0,0,0,0];`);
    assert.equal(sb.calcDay(6).debtMerged, false);
    run(`ensureMonth("2026-12").days[6].splitBM = null;`);
    // 5. T7 KHÔNG nộp + T6 có tiền: chuỗi T6 -> T7 -> CN, N-2 cộng dồn.
    run(`{
      const m = ensureMonth("2026-12");
      m.days[5].satSubmit = "Không";
      m.days[4].vals.erp[0] = 500000; m.days[4].staffDenoms[0] = [1,0,0,0,0,0,0,0,0];
      m.days[4].vals.dv098[1] = 100000; m.days[4].staffDenoms[1] = [0,0,1,0,0,0,0,0,0];
    }`);
    c6 = sb.calcDay(6);
    assert.deepEqual(J(c6.debtChainDays), [4, 5, 6]);
    assert.equal(c6.n1_erp, 2000000);
    assert.equal(c6.n2_erp, 500000);
    assert.equal(c6.n2_dv, 100000);
    assert.equal(c6.splitTargetBM, 3500000);
    assert.equal(c6.splitTargetDV, 600000);
    assert.equal(c6.sumSplitBM, 3500000);
    assert.equal(c6.sumSplitDV, 600000);
    assert.deepEqual(J(c6.remDenoms), [0,0,0,0,0,0,0,0,0]);
    assert.deepEqual(J(sb.getDebtMergeCarriedMap()), { 4: 6, 5: 6 });
    assert.equal(sb.findDebtMergeTargetDay(4), 6);
    assert.equal(sb.findDebtMergeTargetDay(5), 6);
    // Tổng tiền nộp tháng (Tổng hợp) không cộng 2 lần: chỉ phiếu CN (3,5tr + 600k) + T2 (700k).
    const sumNop = run(`(() => { const mp = getDebtMergeCarriedMap(); let s = 0; for (let i = 1; i <= 31; i++) { const c = calcDay(i); if (!c.meta.valid || Object.prototype.hasOwnProperty.call(mp, String(i))) continue; s += c.sumSplitBM + c.sumSplitDV; } return s; })()`);
    assert.equal(sumNop, 3500000 + 600000 + 700000);
    // 6. Sửa tay công nợ N-1 (VD đã nộp bớt): phiếu chia theo số đã sửa, phần tờ thừa báo "còn lại".
    run(`ensureMonth("2026-12").days[6].debtOverride.n1_erp = 1500000;`);
    c6 = sb.calcDay(6);
    assert.equal(c6.splitTargetBM, 1000000 + 1500000 + 500000);
    assert.equal(c6.sumSplitBM, 3000000);
    run(`ensureMonth("2026-12").days[6].debtOverride.n1_erp = null;`);
    // 7. Thứ 2 sau CN: không có N-1 (đã nộp qua phiếu CN) -> không gộp.
    assert.equal(sb.calcDay(7).debtMerged, false);
    // 8. Lễ đầu tháng: chuỗi chạm tồn tháng trước -> không tự gộp (không có tờ tiền tháng trước), bật tay vẫn được.
    run(`{
      const m = ensureMonth("2026-12");
      m.holidays = [1, 2];
      m.days[1].vals.erp[0] = 400000; m.days[1].staffDenoms[0] = [0,2,0,0,0,0,0,0,0];
      m.days[2].vals.erp[0] = 600000; m.days[2].staffDenoms[0] = [1,0,1,0,0,0,0,0,0];
    }`);
    let c2 = sb.calcDay(2);
    assert.equal(c2.debtChainHitsPrevMonth, true);
    assert.equal(c2.debtMerged, false);
    run(`ensureMonth("2026-12").days[2].debtMerge = "on";`);
    c2 = sb.calcDay(2);
    assert.equal(c2.debtMerged, true);
    assert.equal(c2.splitTargetBM, 1000000);
    assert.equal(c2.sumSplitBM, 1000000);
  } finally {
    run(`db = __svDb; currentYear = __svY; currentMonth = __svM;`);
  }
});

test("V14.2 cảnh báo lệch lớn: mặc định 200.000đ, 0 = tắt, báo cả khi tắt 'nhắn mỗi lần NV chốt'; báo cáo tuần mặc định bật", () => {
  const def = sb.sanitizeGatewayPublicConfig({ notifySchedVer: 2 });
  assert.equal(def.diffAlertVnd, 200000);
  assert.equal(def.weeklyReport, true);
  assert.equal(sb.sanitizeGatewayPublicConfig({ notifySchedVer: 2, diffAlertVnd: 0 }).diffAlertVnd, 0);
  assert.equal(sb.sanitizeGatewayPublicConfig({ notifySchedVer: 2, weeklyReport: false }).weeklyReport, false);
  assert.equal(sb.isBigStaffDiff({ diff: -200000 }, def), true);
  assert.equal(sb.isBigStaffDiff({ diff: 199999 }, def), false);
  assert.equal(sb.isBigStaffDiff({ diff: -5000000 }, { diffAlertVnd: 0 }), false);
  const sent = [];
  const saved = vm.runInContext("dispatchHniNotification", sb);
  const savedCfg = vm.runInContext("getGatewayPublicConfig", sb);
  try {
    vm.runInContext("dispatchHniNotification = (o) => { globalThis.__sentNotify.push(o); return Promise.resolve({ ok: true }); }", Object.assign(sb, { __sentNotify: sent }));
    sb.__sentNotify = sent;
    vm.runInContext(`getGatewayPublicConfig = () => sanitizeGatewayPublicConfig({ notifySchedVer: 2, notifyEnabled: true, notifyOnStaffClose: false, diffAlertVnd: 200000 })`, sb);
    sb.maybeTriggerStaffCloseNotification({ dayNum: 7, slot: 1, diff: -50000, staffName: "An", ts: 1 });
    assert.equal(sent.length, 0, "Lệch nhỏ + tắt nhắn mỗi lần chốt -> không gửi");
    sb.maybeTriggerStaffCloseNotification({ dayNum: 7, slot: 1, diff: -250000, staffName: "An", ts: 2 });
    assert.equal(sent.length, 1);
    assert.ok(sent[0].text.startsWith("🚨 LỆCH LỚN"), sent[0].text);
  } finally {
    sb.__savedD = saved; sb.__savedG = savedCfg;
    vm.runInContext("dispatchHniNotification = __savedD; getGatewayPublicConfig = __savedG;", sb);
  }
});

test("V14.2 giờ xác nhận và Ca 1 / Ca 2 theo giờ Việt Nam, không phụ thuộc múi giờ máy", () => {
  const at = (iso) => Date.parse(iso);
  assert.equal(sb.vnClockOf(at("2026-12-10T11:29:00Z")).hhmm, "18:29");
  assert.equal(sb.guessShiftByTime(new Date(at("2026-12-10T11:29:00Z"))), "ca1");
  assert.equal(sb.guessShiftByTime(new Date(at("2026-12-10T11:30:00Z"))), "ca2");
  assert.equal(sb.vnClockOf(at("2026-12-10T17:05:00Z")).hhmm, "00:05");
});

test("V15.0 Tổng tháng theo khoảng ngày: lũy kế, 1 ngày, vài ngày liền nhau, đảo ngược và giới hạn trong tháng", () => {
  const run = (code) => vm.runInContext(`calcDayRenderCache = null; ${code}`, sb);
  run(`__svDb2 = db; __svY2 = currentYear; __svM2 = currentMonth; currentYear = 2026; currentMonth = 11; db = {}; summaryRangeSel = null;`);
  try {
    run(`{
      const m = ensureMonth("2026-11");
      m.days[3].vals.erp[0] = 1110000;
      m.days[4].vals.erp[0] = 2220000;
      m.days[5].vals.erp[0] = 4440000;
    }`);
    const erpOf = (html) => {
      const mt = html.match(/Tổng doanh thu ERP<\/div>\s*<div class="sk-val">([^<]*) đ/);
      return mt ? mt[1] : null;
    };
    // Tháng khác tháng hiện tại → mặc định cả tháng (01 → 30).
    assert.deepEqual(JSON.parse(JSON.stringify(sb.getSummaryRange())), { from: 1, to: 30 });
    assert.equal(erpOf(sb.renderSummaryViewCore(sb.getSummaryRange())), sb.fmt(7770000));
    // 1 ngày
    assert.equal(erpOf(sb.renderSummaryViewCore({ from: 4, to: 4 })), sb.fmt(2220000));
    // 2 ngày liền nhau
    assert.equal(erpOf(sb.renderSummaryViewCore({ from: 4, to: 5 })), sb.fmt(6660000));
    // Lũy kế 01 → 04
    assert.equal(erpOf(sb.renderSummaryViewCore({ from: 1, to: 4 })), sb.fmt(3330000));
    // Chọn ngược (Từ > Đến) tự đảo; vượt số ngày của tháng thì kẹp lại.
    run(`summaryRangeSel = { mk: "2026-11", from: 31, to: 4 };`);
    assert.deepEqual(JSON.parse(JSON.stringify(sb.getSummaryRange())), { from: 4, to: 30 });
    assert.equal(sb.summaryRangeLabel({ from: 4, to: 4 }), "ngày 04/11");
    assert.equal(sb.summaryRangeLabel({ from: 1, to: 30 }), "cả tháng 11/2026");
    assert.equal(sb.summaryRangeLabel({ from: 1, to: 12 }), "lũy kế 01 → 12/11");
    // Lựa chọn của tháng khác không áp sang tháng đang xem.
    run(`summaryRangeSel = { mk: "2026-10", from: 2, to: 3 };`);
    assert.deepEqual(JSON.parse(JSON.stringify(sb.getSummaryRange())), { from: 1, to: 30 });
    // Thanh chọn có ô Từ / Đến ngày đủ 30 ngày.
    const bar = sb.renderSummaryRangeBar({ from: 4, to: 5 });
    assert.ok(bar.includes('id="summaryRangeFrom"') && bar.includes('id="summaryRangeTo"'));
    assert.equal((bar.match(/<option /g) || []).length, 60);
  } finally {
    run(`db = __svDb2; currentYear = __svY2; currentMonth = __svM2; summaryRangeSel = null;`);
  }
});

test("V18.3 findDayCellConflicts: chỉ báo ô cả 2 máy cùng sửa ra số khác; diffDayCells/pack/unpack giữ đúng ô", () => {
  const base = sb.createEmptyDay();
  base.vals.erp[0] = 1000000;
  const local = JSON.parse(JSON.stringify(base));
  const remote = JSON.parse(JSON.stringify(base));
  local.vals.erp[0] = 1200000;      // cùng ô, 2 số khác nhau -> xung đột
  remote.vals.erp[0] = 1300000;
  local.vals.erp[1] = 500000;       // chỉ máy này sửa -> không xung đột
  remote.staffDenoms[2][0] = 3;     // chỉ máy kia sửa -> không xung đột
  local.staffDenoms[3][1] = 4;      // cả 2 sửa cùng ra 4 tờ -> không xung đột
  remote.staffDenoms[3][1] = 4;
  const cf = sb.findDayCellConflicts(base, local, remote);
  assert.equal(cf.length, 1);
  assert.deepEqual({ t: cf[0].t, k: cf[0].k, s: cf[0].s, mine: cf[0].mine, cloud: cf[0].cloud }, { t: "v", k: "erp", s: 0, mine: 1200000, cloud: 1300000 });
  assert.equal(sb.findDayCellConflicts(base, local, remote, [1]).length, 0);

  const diff = sb.diffDayCells(base, local);
  assert.deepEqual([...diff.map(c => `${c.t}:${c.k ?? ""}:${c.s ?? ""}:${c.i ?? ""}:${c.from}>${c.to}`)].sort(),
    ["d::3:1:0>4", "v:erp:0::1000000>1200000", "v:erp:1::0>500000"]);
  assert.equal(sb.diffDayCells(base, local, [3]).length, 1);
  const lockedDay = JSON.parse(JSON.stringify(base)); lockedDay.locked = true;
  assert.deepEqual([...sb.diffDayCells(base, lockedDay).map(c => c.t)], ["lock"]);

  const back = sb.unpackDayCells(sb.packDayCells(diff));
  assert.equal(back.length, 3);
  assert.equal(sb.unpackDayCells('[{"t":"v","k":"khong-co","s":0},{"t":"d","s":9,"i":0},"x"]').length, 0);
  assert.equal(sb.unpackDayCells("not json").length, 0);

  const d = sb.createEmptyDay();
  assert.equal(sb.writeDayCell(d, { t: "v", k: "erp", s: 4 }, 777000), true);
  assert.equal(sb.readDayCell(d, { t: "v", k: "erp", s: 4 }), 777000);
  assert.equal(sb.writeDayCell(d, { t: "v", k: "erp", s: 9 }, 1), false);
  assert.equal(sb.writeDayCell(d, { t: "lock" }, 1), false);
  assert.equal(sb.describeDayCell({ t: "d", s: 1, i: 0 }, ["NV A", "NV B"]), "Tờ 500.000 • NV B");
  assert.equal(sb.formatDayCellValue({ t: "v", k: "erp", s: 0 }, 1200000), "1.200.000đ");
});

test("V18.3 trackPendingAge: còn thay đổi chờ gửi quá 5 phút thì báo đỏ, gửi xong thì về 0", () => {
  vm.runInContext(`cloudPendingDirtyKeys.clear(); cloudPendingDirtyKeys.add("2026-12/day/6");`, sb);
  const t0 = 1800000000000;
  try {
    assert.equal(sb.trackPendingAge(t0), 0);
    assert.equal(sb.trackPendingAge(t0 + 4 * 60000), 0);
    assert.equal(sb.trackPendingAge(t0 + 6 * 60000), 6);
    vm.runInContext(`cloudPendingDirtyKeys.clear();`, sb);
    assert.equal(sb.trackPendingAge(t0 + 7 * 60000), 0);
    assert.equal(sb.trackPendingAge(t0 + 20 * 60000), 0);
  } finally {
    vm.runInContext(`cloudPendingDirtyKeys.clear();`, sb);
  }
});

test("SW simulated lifecycle: install skips extras, on-demand EXTRAS_CACHE strips ?v= and guards 500/redirect, activate preserves extras across APP_VERSION bump", async () => {
  const swCode = sb.buildWebServiceWorkerJs();
  const makeSwSandbox = (code, cacheStore, fetchImpl) => {
    const listeners = {};
    const waitPromises = [];
    const cachesApi = {
      async open(name) {
        if (!cacheStore.has(name)) cacheStore.set(name, new Map());
        const m = cacheStore.get(name);
        return {
          async match(reqOrUrl, opts) {
            const raw = typeof reqOrUrl === "string" ? reqOrUrl : reqOrUrl.url;
            const norm = opts && opts.ignoreSearch ? raw.split("?")[0] : raw;
            for (const [k, v] of m.entries()) {
              const cmp = opts && opts.ignoreSearch ? k.split("?")[0] : k;
              if (cmp === norm) return v;
            }
            return undefined;
          },
          async put(reqOrUrl, res) {
            const k = typeof reqOrUrl === "string" ? reqOrUrl : reqOrUrl.url;
            m.set(k, res);
          }
        };
      },
      async keys() { return Array.from(cacheStore.keys()); },
      async delete(k) { return cacheStore.delete(k); }
    };
    const swCtx = {
      URL,
      Promise,
      setTimeout,
      clearTimeout,
      caches: cachesApi,
      fetch: fetchImpl,
      Request: class MockReq { constructor(u, opts) { this.url = typeof u === "string" ? u : u.url; this.cache = opts?.cache || "default"; } },
      Response: { error: () => ({ ok: false, status: 0, type: "error", clone() { return this; } }) },
      self: null
    };
    swCtx.self = {
      location: { origin: "https://example.test", href: "https://example.test/sw.js" },
      registration: { scope: "https://example.test/" },
      skipWaiting() {},
      clients: { claim() { return Promise.resolve(); } },
      addEventListener(ev, fn) { listeners[ev] = fn; }
    };
    vm.createContext(swCtx);
    vm.runInContext(code, swCtx);
    const fire = async (ev, evtObj) => {
      const pList = [];
      let respP = null;
      const e = Object.assign({
        waitUntil(p) { pList.push(Promise.resolve(p)); },
        respondWith(p) { respP = Promise.resolve(p); }
      }, evtObj || {});
      listeners[ev](e);
      const res = respP ? await respP : undefined;
      await Promise.all(pList);
      return res;
    };
    return { fire };
  };

  const cacheStore = new Map();
  const netCalls = [];
  let force500 = false;
  let forceRedirect = false;
  const mockFetch = async (reqOrUrl) => {
    const url = typeof reqOrUrl === "string" ? reqOrUrl : reqOrUrl.url;
    netCalls.push(url);
    if (force500) return { ok: false, status: 500, redirected: false, clone() { return this; } };
    if (forceRedirect) return { ok: true, status: 200, redirected: true, clone() { return this; } };
    return { ok: true, status: 200, redirected: false, type: "basic", body: url, clone() { return { ...this }; } };
  };

  const sw1 = makeSwSandbox(swCode, cacheStore, mockFetch);
  await sw1.fire("install");
  assert.ok(!netCalls.some(u => u.includes("toroi.b64") || u.includes("html2canvas")), "install must not fetch extras");
  assert.ok(Array.from(cacheStore.keys()).some(k => k.startsWith("hni23-")));
  assert.ok(cacheStore.has("hni-fonts-1"));

  // 500 & redirected responses must not poison EXTRAS_CACHE
  force500 = true;
  const r500 = await sw1.fire("fetch", { request: { method: "GET", url: "https://example.test/html2canvas.min.js", mode: "cors", cache: "default" } });
  assert.equal(r500.status, 500);
  const extrasKey = Array.from(cacheStore.keys()).find(k => k.startsWith("hni-extras-"));
  assert.equal(cacheStore.get(extrasKey)?.size || 0, 0);
  force500 = false;

  forceRedirect = true;
  await sw1.fire("fetch", { request: { method: "GET", url: "https://example.test/toroi.b64?v=1", mode: "cors", cache: "default" } });
  assert.equal(cacheStore.get(extrasKey)?.size || 0, 0);
  forceRedirect = false;

  // On-demand fetch caches ?v=101 under canonical URL; ?v=202 hits cache with 0 network calls
  netCalls.length = 0;
  const r1 = await sw1.fire("fetch", { request: { method: "GET", url: "https://example.test/toroi.b64?v=101", mode: "cors", cache: "default" } });
  assert.equal(r1.status, 200);
  assert.equal(netCalls.length, 1);
  assert.ok(cacheStore.get(extrasKey).has("https://example.test/toroi.b64"));

  const r2 = await sw1.fire("fetch", { request: { method: "GET", url: "https://example.test/toroi.b64?v=202", mode: "cors", cache: "default" } });
  assert.equal(r2.status, 200);
  assert.equal(netCalls.length, 1, "second request with different ?v= must serve from EXTRAS_CACHE without network");

  // SW upgrade (APP_VERSION bump) prunes old hni23-* while preserving EXTRAS_CACHE & FONT_CACHE
  const upgradedCode = swCode.replace(/const CACHE = "hni23-[^"]+"/, 'const CACHE = "hni23-V99.9"');
  const sw2 = makeSwSandbox(upgradedCode, cacheStore, mockFetch);
  await sw2.fire("install");
  await sw2.fire("activate");
  assert.ok(cacheStore.has("hni23-V99.9"));
  assert.equal(Array.from(cacheStore.keys()).filter(k => k.startsWith("hni23-")).length, 1);
  assert.ok(cacheStore.has(extrasKey), "EXTRAS_CACHE must survive APP_VERSION upgrade");
  assert.ok(cacheStore.has("hni-fonts-1"), "FONT_CACHE must survive APP_VERSION upgrade");
  assert.ok(cacheStore.get(extrasKey).has("https://example.test/toroi.b64"));

  // Extras hash bump prunes stale hni-extras-*
  const extrasBumpedCode = upgradedCode.replace(/const EXTRAS_CACHE = EXTRAS_PREFIX \+ "[^"]+"/, 'const EXTRAS_CACHE = EXTRAS_PREFIX + "deadbeef1234"');
  const sw3 = makeSwSandbox(extrasBumpedCode, cacheStore, mockFetch);
  await sw3.fire("activate");
  assert.ok(!cacheStore.has(extrasKey), "old EXTRAS_CACHE must be deleted when EXTRAS_VERSION changes");
});

test("VN UTC+7 modules: jumpToToday, lockAllPastDays, toggleDayLock, and computeBankReconcileForCurrentMonth across UTC date boundary", async () => {
  // 2026-12-31T18:30:00Z == 2027-01-01 01:30 VN (in UTC+7 it is already Jan 1, 2027; in UTC/PST it is still Dec 31, 2026)
  const jan1VnMs = Date.parse("2026-12-31T18:30:00Z");
  const savedDateNow = sb.Date.now;
  const savedState = vm.runInContext(`({ db, currentYear, currentMonth, currentTab, cloudUser, cloudServerRole, cloudServerTimeOffsetMs })`, sb);
  const savedUiAlert = sb.uiAlert;
  const savedAttach = sb.attachCloudRealtimeListeners;
  const alerts = [];
  try {
    sb.Date.now = () => jan1VnMs;
    vm.runInContext(`
      db = {};
      cloudUser = { uid: "u_mgr", email: "ql@hni23.vn" };
      cloudServerRole = "manager";
      cloudServerTimeOffsetMs = 0;
      attachCloudRealtimeListeners = () => {};
      uiAlert = (msg) => { __alerts.push(String(msg)); return Promise.resolve(); };
    `, Object.assign(sb, { __alerts: alerts }));

    // jumpToToday must jump to 2027-01 day-1 (VN), not 2026-12 day-31
    sb.jumpToToday();
    assert.equal(vm.runInContext("currentYear", sb), 2027);
    assert.equal(vm.runInContext("currentMonth", sb), 1);
    assert.equal(vm.runInContext("currentTab", sb), "day-1");

    // In 2027-01 on Jan 1 VN, lockAllPastDays must see 0 past days in Jan (maxDayToLock = 0)
    alerts.length = 0;
    await sb.lockAllPastDays();
    assert.ok(alerts.some(a => a.includes("Chưa có ngày nào trước hôm nay")), alerts.join(" | "));

    // In 2026-12 on Jan 1 VN (1 day into Jan), Dec 28 has ageDays = 4 (>3) -> manager blocked from unlocking!
    vm.runInContext(`currentYear = 2026; currentMonth = 12; ensureMonth().days[28].locked = true;`, sb);
    alerts.length = 0;
    sb.toggleDayLock(28);
    assert.ok(alerts.some(a => a.includes("hơn 3 ngày")), alerts.join(" | "));

    // Bank reconcile on past month (2026-12 while VN date is 2027-01-01): todayAbs = 31 + 31 = 62 (never 0 or current day)
    vm.runInContext(`ensureMonth().days[30].vals.erp[0] = 500000; ensureMonth().bankDeps = { items: [{ a: "bm", d: 31, t: "09:00", ref: "TT1", amt: 500000 }], cov: { bm: 31 }, files: ["a.xlsx"], at: 1 };`, sb);
    const rec = sb.computeBankReconcileForCurrentMonth();
    assert.ok(rec.rows.some(r => r.day === 30 && r.acc === "bm" && r.st === "ok"));
  } finally {
    sb.Date.now = savedDateNow;
    sb.__svAlertsFn = savedUiAlert;
    sb.__svAttachFn = savedAttach;
    sb.__svSt = savedState;
    vm.runInContext(`
      uiAlert = __svAlertsFn; attachCloudRealtimeListeners = __svAttachFn;
      db = __svSt.db; currentYear = __svSt.currentYear; currentMonth = __svSt.currentMonth;
      currentTab = __svSt.currentTab; cloudUser = __svSt.cloudUser; cloudServerRole = __svSt.cloudServerRole;
      cloudServerTimeOffsetMs = __svSt.cloudServerTimeOffsetMs;
    `, sb);
  }
});

test("SW bandwidth optimization: persistent EXTRAS_CACHE, no upfront precache, and identical hash in buildWebServiceWorkerJs", () => {
  const h = crypto.createHash("sha256");
  for (const name of ["toroi.b64", "html2canvas.min.js"]) {
    h.update(name, "utf8");
    h.update("\0", "utf8");
    h.update(fs.readFileSync(path.join(ROOT, "src/assets", name)));
    h.update("\0", "utf8");
  }
  const expectedVer = h.digest("hex").slice(0, 12);
  const swJs = sb.buildWebServiceWorkerJs();
  assert.ok(!swJs.includes("@@APP_VERSION@@") && !swJs.includes("@@EXTRAS_VERSION@@"), "SW placeholders must all be resolved");
  assert.ok(swJs.includes(`const EXTRAS_CACHE = EXTRAS_PREFIX + "${expectedVer}"`), "SW must use deterministic content hash for EXTRAS_CACHE");
  const shellMatch = swJs.match(/const\s+SHELL\s*=\s*\[([^\]]*)\]/);
  assert.ok(shellMatch && !shellMatch[1].includes("toroi.b64") && !shellMatch[1].includes("html2canvas.min.js"));
  assert.match(swJs, /k\.indexOf\(EXTRAS_PREFIX\)\s*===\s*0\s*&&\s*k\s*!==\s*EXTRAS_CACHE/);
  assert.match(swJs, /res\s*&&\s*res\.ok\s*&&\s*!res\.redirected/);
});

test("Defects #1, #2, #4: html2canvas.min.js & split chunks in PWA bundle (with file:// guard & portable strip) and Ca 1 default 16:00", async () => {
  const pwaFiles = Array.from(sb.HNI_PWA_FILES);
  assert.equal(pwaFiles.length, 15);
  assert.ok(pwaFiles.includes("app-core.js"));
  assert.ok(pwaFiles.includes("html2canvas.min.js"));
  assert.deepEqual(Array.from(sb.HNI_CHUNK_FILES), ["chunk-reports.js", "chunk-export.js", "chunk-admin.js", "chunk-setup.js"]);
  for (const cf of sb.HNI_CHUNK_FILES) assert.ok(pwaFiles.includes(cf));

  const fakeCfg = { apiKey: "AIzaKey", databaseURL: "https://p.firebaseio.com", storeId: "HNI23" };
  const baseHtml = "<!doctype html><html><head><meta charset=\"UTF-8\"></head><body><script id=\"hni23-toroi-gz\" type=\"application/octet-stream\">AAAA</script></body></html>";
  const withH2c = sb.buildWebAppBundleFiles(baseHtml, "", null, "body{}", "/*h2c*/");
  assert.ok(withH2c.some(f => f.name === "html2canvas.min.js" && f.data === "/*h2c*/"));
  const withChunks = sb.buildWebAppBundleFiles(baseHtml, "", null, "body{}", "/*h2c*/", [{ name: "chunk-reports.js", data: "/*cr*/" }]);
  assert.ok(withChunks.some(f => f.name === "chunk-reports.js" && f.data === "/*cr*/"));
  const withoutH2c = sb.buildWebAppBundleFiles(baseHtml, "", null, "body{}", "");
  assert.ok(!withoutH2c.some(f => f.name === "html2canvas.min.js"));

  // Check exportWebNetlifyHTML file:// guard vs https://
  const fetchedUrls = [];
  const savedFetch = sb.fetch;
  const savedLoc = sb.location;
  const savedDownloadBundle = sb.downloadWebAppBundleFiles;
  const savedRequire = sb.requireStaffPwForCloud;
  const savedUiAlert = sb.uiAlert;
  const savedBuildCfg = sb.getSavedCloudConfig;
  const savedBuildHtml = sb.buildWebAppHtmlForExport;
  const savedIcons = sb.loadHniPwaIconFiles;
  const savedUser = vm.runInContext("cloudUser", sb);
  const savedRole = vm.runInContext("cloudServerRole", sb);
  const toroiEl = sb.document.getElementById("hni23-toroi-gz");
  const savedToroiText = toroiEl.textContent;
  try {
    toroiEl.textContent = "AAAA";
    vm.runInContext(`
      __savedCalls = [];
      __pendingExportPromises = [];
      cloudUser = { uid: "u_reg", email: "admin@hni23.vn" };
      cloudServerRole = "region";
      getSavedCloudConfig = () => ({ apiKey: "AIzaKey", databaseURL: "https://p.firebaseio.com", storeId: "HNI23" });
      requireStaffPwForCloud = (_m, cb) => { const p = cb(); __pendingExportPromises.push(p); return p; };
      uiAlert = async () => {};
      downloadWebAppBundleFiles = async (fs) => { __savedCalls.push(fs.map(e => e.name)); };
      loadHniPwaIconFiles = async () => [{ name: "icon-192.png", data: new Uint8Array([1]), mime: "image/png" }];
      buildWebAppHtmlForExport = () => "<!doctype html><html><head><meta charset=\\"UTF-8\\"></head><body></body></html>";
      fetch = async (u) => { __fetchedUrls.push(String(u)); return { ok: true, text: async () => "/*fetched*/" }; };
      location = { protocol: "file:", origin: "null", pathname: "/index.html", href: "file:///index.html" };
    `, Object.assign(sb, { __fetchedUrls: fetchedUrls }));
    sb.exportWebNetlifyHTML();
    await Promise.all(vm.runInContext("__pendingExportPromises", sb));
    assert.ok(!fetchedUrls.some(u => u.includes("html2canvas.min.js")), "file:// must NOT fetch ./html2canvas.min.js");
    assert.ok(!fetchedUrls.some(u => u.includes("chunk-")), "file:// must NOT fetch ./chunk-*.js");
    const fileModeBundle = vm.runInContext("__savedCalls[__savedCalls.length - 1]", sb);
    assert.ok(!Array.from(fileModeBundle).includes("html2canvas.min.js"));

    fetchedUrls.length = 0;
    vm.runInContext(`location = { protocol: "https:", origin: "https://example.test", pathname: "/", href: "https://example.test/" };`, sb);
    sb.exportWebNetlifyHTML();
    await Promise.all(vm.runInContext("__pendingExportPromises", sb));
    assert.ok(fetchedUrls.some(u => u.includes("html2canvas.min.js")), "https:// must fetch ./html2canvas.min.js");
    for (const cf of ["chunk-reports.js", "chunk-export.js", "chunk-admin.js", "chunk-setup.js"]) {
      assert.ok(fetchedUrls.some(u => u.includes(cf)), `https:// must fetch ./${cf}`);
    }
    const httpsBundle = vm.runInContext("__savedCalls[__savedCalls.length - 1]", sb);
    assert.ok(Array.from(httpsBundle).includes("html2canvas.min.js"));
    for (const cf of ["chunk-reports.js", "chunk-export.js", "chunk-admin.js", "chunk-setup.js"]) {
      assert.ok(Array.from(httpsBundle).includes(cf), `https bundle must include ${cf}`);
    }
  } finally {
    toroiEl.textContent = savedToroiText;
    sb.__rFetch = savedFetch; sb.__rLoc = savedLoc; sb.__rDlBundle = savedDownloadBundle;
    sb.__rReq = savedRequire; sb.__rAlert = savedUiAlert;
    sb.__rCfg = savedBuildCfg; sb.__rHtml = savedBuildHtml; sb.__rIcons = savedIcons;
    sb.__rUser = savedUser; sb.__rRole = savedRole;
    vm.runInContext(`
      fetch = __rFetch; location = __rLoc; downloadWebAppBundleFiles = __rDlBundle;
      requireStaffPwForCloud = __rReq; uiAlert = __rAlert;
      getSavedCloudConfig = __rCfg; buildWebAppHtmlForExport = __rHtml; loadHniPwaIconFiles = __rIcons;
      cloudUser = __rUser; cloudServerRole = __rRole;
    `, sb);
  }

  // Defect #2: Ca 1 default 16:00 across body.html, 09-gateway-notify.js, 08-auto-update.js
  const bodyHtml = readBodyHtml(ROOT);
  assert.match(bodyHtml, /id="inpRemindHour"[^>]*value="16"/);
  assert.match(bodyHtml, /id="inpRemindMinute"[^>]*value="0"/);
  assert.ok(bodyHtml.includes("15 file"));
  assert.ok(fs.readFileSync(path.join(ROOT, "src/toroi/host.js"), "utf8").includes("15 file"));
  assert.equal(sb.getDefaultGatewayPublicConfig().remindMinuteVN, 0);

  const portableSlipsSrc = fs.readFileSync(path.join(ROOT, "src/js/modules/print-export-storage/08b-portable-export-slips.js"), "utf8");
  assert.ok(portableSlipsSrc.includes('script[src*="html2canvas"]'));
  assert.ok(portableSlipsSrc.includes('i === 0 ? "16" : "0"'));
  const printPdfSrc = fs.readFileSync(path.join(ROOT, "src/js/modules/print-export-storage/10-print-pdf.js"), "utf8");
  assert.ok(printPdfSrc.includes('sc.dataset.dynamicSdk = "1"'));
});

test("Defect #3 & pure fixes: vnDateParts, formatSlipPrintStamp, srcset XSS bypass, and VN UTC+7 timezone independence", () => {
  // 2026-12-31T18:30:00Z == 2027-01-01 01:30 VN (UTC+7)
  const nyeUtcMs = Date.parse("2026-12-31T18:30:00Z");
  const vp = sb.vnDateParts(nyeUtcMs);
  assert.equal(vp.year, 2027);
  assert.equal(vp.month, 1);
  assert.equal(vp.day, 1);
  assert.equal(vp.h, 1);
  assert.equal(vp.m, 30);
  assert.equal(vp.mk, "2027-01");
  assert.equal(vp.isoDate, "2027-01-01");
  assert.equal(vp.hhmm, "01:30");
  assert.equal(sb.vnClockOf(nyeUtcMs).hhmm, "01:30");
  assert.equal(sb.vnClockDay(nyeUtcMs), 1);
  assert.equal(sb.formatSlipPrintStamp(nyeUtcMs), "Jan 1, 2027 1:30 AM");

  // Boundary values for vnDateParts/vnClockOf: 0, negative, numeric string, empty string, NaN, overflow
  assert.equal(sb.vnDateParts(0).isoDate, "1970-01-01");
  assert.equal(sb.vnClockOf(0).hhmm, "07:00");
  assert.equal(sb.vnClockDay(-8 * 3600000), 31);
  assert.equal(sb.vnDateParts(String(nyeUtcMs)).isoDate, "2027-01-01");
  const nowDay = sb.vnDateParts(Date.now()).day;
  assert.equal(sb.vnDateParts("").day, nowDay);
  assert.equal(sb.vnDateParts("   ").day, nowDay);
  assert.equal(sb.vnDateParts(NaN).day, nowDay);
  assert.equal(sb.vnDateParts(8640000000000000).day, nowDay);
  assert.equal(sb.vnDateParts(false).day, nowDay);

  // html-safety srcset hardening (WHATWG HTML5 §4.8.4.2.1 candidate parsing)
  const blockedSrcsets = [
    "img.png 1x, javascript:alert(1) 2x",
    "img.png 1x, java\tscript:alert(1) 2x",
    "img.png 1x, vbscript:msgbox(1) 2x",
    "img.png 1x, data:text/html,<script>alert(1)</script> 2x",
    "data:image/png; 1x, javascript:alert(1) 2x",
    "data:image/png;foo 1x, data:text/html,<script>alert(1)</script> 2x",
    "data:image/png;base64 1x, javascript:alert(1) 2x",
    "data:image/svg+xml;utf8 1x, data:text/html,<script>alert(1)</script> 2x",
    "https://ok.com/a.png 1x, data:image/png; 2x, vbscript:msgbox(1) 3x",
    "data:image/png;foo 1x, java\tscript:alert(1) 2x",
    "data:image/png;, javascript:alert(1) 2x",
    "data:image/png;base64, javascript:alert(1) 2x",
    "data:image/png;, data:text/html,<script>alert(1)</script> 2x",
    "data:image/png;1x, vbscript:msgbox(1) 2x",
    "data:image/png,AAAA, javascript:alert(1) 2x",
    "https://ok.com/a.png 1x (1x,2x), javascript:alert(1) 2x",
    "https://ok.com/a.png (1x), javascript:alert(1) 2x",
    "java\tscript:alert(1) 1x",
    "\u0000javascript:alert(1)",
    "vbscript:msgbox(1)",
    "data:text/html,<script>alert(1)</script> 1x",
    "https://ok.com/a.png 1x, data:text/html;base64,PHNjcmlwdD4= 2x",
    "https://ok.com/a.png 1x, java\nscript:alert(2) 2x",
    "  \u0007JAVASCRIPT:alert(1) 2x",
    "data:image/png; 1x, \u0000javascript:alert(1) 2x",
    "https://a.com/1.png 1x, data:image/png;base64,AAAA, javascript:alert(1) 2x"
  ];
  for (const s of blockedSrcsets) {
    assert.equal(sb.isUnsafeHtmlAttr("srcset", s), true, `must block unsafe srcset: ${JSON.stringify(s)}`);
  }
  const allowedSrcsets = [
    "https://a.com/1.png 1x, https://a.com/2.png 2x",
    "https://example.test/a.png 1x, /b.png 2x",
    "data:image/png;base64,iVBORw0KGgo= 1x",
    "data:image/png,AAAA 1x, https://cdn/x.png 2x",
    "data:image/svg+xml,<svg></svg> 1x",
    "data:image/svg+xml;charset=utf-8,%3Csvg%20viewBox='0,0,10,10'/%3E 1x, https://cdn/x.png 2x",
    "/img/a.webp 480w, /img/b.webp 800w",
    "https://a.com/1.png?v=1,2 1x, https://a.com/2.png 2x",
    "data:image/png;base64,AAAA 1x, data:image/webp;base64,BBBB 2x",
    ""
  ];
  for (const s of allowedSrcsets) {
    assert.equal(sb.isUnsafeHtmlAttr("srcset", s), false, `must allow safe srcset: ${JSON.stringify(s)}`);
  }

  // data-sanitize VN clock & overflow guard
  const tDec10 = Date.parse("2026-12-10T18:05:00Z"); // 01:05 VN Dec 11
  assert.equal(sb.sanitizeStaffConfirm({ ts: tDec10, who: "An", sig: "s1" }).time, "01:05");
  assert.equal(sb.sanitizeMgrReceipt({ ts: tDec10, who: "QL", sig: "s2" }).time, "01:05");
  assert.equal(sb.sanitizeStaffConfirm({ ts: 8640000000000000, who: "An", sig: "s1" }), null);

  // Module UTC+7 helpers across midnight boundary (2026-12-31T18:30:00Z == 2027-01-01 01:30 VN)
  assert.equal(sb.localDateKey(nyeUtcMs), "2027-01-01");
  assert.equal(sb.monthAgeInMonths("2026-12", nyeUtcMs), 1);
  assert.equal(sb.prevMonthKeyOf(nyeUtcMs), "2026-12");
  assert.equal(sb.fmtSharedTime(tDec10), "01:05");

  // Cloud server time offset respected by VN date helpers (no reliance on host OS TZ)
  const savedUser = vm.runInContext("cloudUser", sb);
  const savedOff = vm.runInContext("cloudServerTimeOffsetMs", sb);
  const savedCurY = vm.runInContext("currentYear", sb);
  const savedCurM = vm.runInContext("currentMonth", sb);
  const savedCurT = vm.runInContext("currentTab", sb);
  const savedDateNow = sb.Date.now;
  try {
    sb.Date.now = () => nyeUtcMs;
    vm.runInContext(`cloudUser = null; cloudServerTimeOffsetMs = 0; currentYear = 2027; currentMonth = 1; currentTab = "summary";`, sb);
    assert.equal(sb.normalizeAppYear(""), 2027);
    assert.equal(sb.getDefaultDayNumForClearModal(), 1);
    assert.equal(sb.staffSwapDefaultDay(), 1);
    assert.equal(sb.realNowMonthKey(), "2027-01");
    assert.deepEqual(JSON.parse(JSON.stringify(sb.summaryVnToday())), { year: 2027, month: 1, day: 1 });

    // Explicit null must fall back to getCloudNowMs() (including cloudServerTimeOffsetMs)
    vm.runInContext(`cloudUser = { uid: "u1" }; cloudServerTimeOffsetMs = -3 * 3600000;`, sb);
    assert.equal(sb.localDateKey(null), "2026-12-31");
    assert.equal(sb.monthAgeInMonths("2026-12", null), 0);
    assert.equal(sb.prevMonthKeyOf(null), "2026-11");
  } finally {
    sb.Date.now = savedDateNow;
    sb.__svU = savedUser; sb.__svO = savedOff; sb.__svY = savedCurY; sb.__svM = savedCurM; sb.__svT = savedCurT;
    vm.runInContext(`cloudUser = __svU; cloudServerTimeOffsetMs = __svO; currentYear = __svY; currentMonth = __svM; currentTab = __svT;`, sb);
  }
});

test("M4 Phase 3.2: bundle-modules.mjs --chunks-json splits core + 4 chunks with live state bindings & safety checks", () => {
  const { execFileSync } = require("node:child_process");
  const out = execFileSync(process.execPath, [path.join(ROOT, "tools/minify/bundle-modules.mjs"), "--chunks-json"], {
    cwd: ROOT,
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024
  });
  const parsed = JSON.parse(out);
  assert.ok(typeof parsed.core === "string" && parsed.core.length > 500000);
  assert.deepEqual(Object.keys(parsed.chunks).sort(), ["chunk-admin.js", "chunk-export.js", "chunk-reports.js", "chunk-setup.js"]);
  for (const [fn, code] of Object.entries(parsed.chunks)) {
    assert.ok(typeof code === "string" && code.length > 50000, `${fn} should be non-trivial`);
    new vm.Script(code, { filename: fn });
  }
  assert.equal(parsed.core.includes("Chưa có file báo cáo Thẻ nào được nạp"), false);
  assert.equal(parsed.core.includes("Chưa có nhân viên nào có số liệu để lập biên bản"), false);
  assert.equal(parsed.core.includes("Chưa có bản sao lưu Cloud nào"), false);
  assert.match(parsed.core, /callChunkFn\("export",\s*"renderHandoverPreview"/);

  // Execute core + chunks in a fresh browser-like VM and verify live state bindings + chunk registration
  const verSrc = fs.readFileSync(path.join(ROOT, "src/js/app-version.js"), "utf8");
  const swSrc = fs.readFileSync(path.join(ROOT, "src/sw.template.js"), "utf8");
  const coreExec = parsed.core.replace('"@@SW_TEMPLATE_JSON@@"', () => JSON.stringify(swSrc));
  const ls = createStorageMock();
  const ss = createStorageMock();
  const bodyEl = createElMock("body");
  bodyEl.tagName = "BODY";
  const els = new Map();
  const getEl = (id) => { if (!els.has(id)) els.set(id, createElMock(id)); return els.get(id); };
  const rtSb = {
    console, Math, Date, JSON, Array, Object, String, Number, Boolean, RegExp, Error, Set, Map, Promise,
    Uint8Array, Uint32Array, TextEncoder, TextDecoder, encodeURIComponent, decodeURIComponent, parseInt, parseFloat, isNaN, isFinite,
    atob: (s) => Buffer.from(String(s), "base64").toString("binary"),
    btoa: (s) => Buffer.from(String(s), "binary").toString("base64"),
    crypto: crypto.webcrypto,
    setTimeout: () => 0, clearTimeout: () => {}, setInterval: () => 0, clearInterval: () => {},
    requestAnimationFrame: (fn) => { if (typeof fn === "function") fn(); return 0; },
    navigator: { onLine: true, userAgent: "node-test" },
    location: { protocol: "file:", origin: "null", pathname: "/index.html", href: "file:///index.html" },
    localStorage: ls, sessionStorage: ss, URL, Blob,
    document: {
      readyState: "complete", body: bodyEl, head: createElMock("head"), activeElement: null, fonts: { size: 0 },
      getElementById: getEl, querySelector: () => null, querySelectorAll: () => [],
      createElement: (tag) => { const e = createElMock(""); e.tagName = String(tag || "DIV").toUpperCase(); return e; },
      addEventListener() {}, dispatchEvent() {}
    },
    addEventListener() {}, removeEventListener() {}
  };
  rtSb.window = rtSb;
  rtSb.self = rtSb;
  rtSb.globalThis = rtSb;
  vm.createContext(rtSb);
  vm.runInContext(verSrc + "\n" + coreExec, rtSb, { filename: "core.js" });
  assert.ok(rtSb.__hniChunkRuntime && typeof rtSb.__hniChunkRuntime.resolve === "function");
  // Before loading chunks, chunk-loader has zero chunks loaded
  const clMod = rtSb.__hniChunkRuntime.resolve("./core/chk_loader.js");
  assert.equal(clMod.isChunkLoaded("reports"), false);
  assert.equal(clMod.isChunkLoaded("export"), false);
  assert.equal(clMod.isChunkLoaded("admin"), false);

  // Load all 4 split chunks and verify registration + live core state sharing
  for (const [fn, code] of Object.entries(parsed.chunks)) {
    vm.runInContext(code, rtSb, { filename: fn });
  }
  assert.equal(clMod.isChunkLoaded("reports"), true);
  assert.equal(clMod.isChunkLoaded("export"), true);
  assert.equal(clMod.isChunkLoaded("admin"), true);
  assert.equal(clMod.isChunkLoaded("setup"), true);
  const coreState = rtSb.__hniChunkRuntime.resolve("./state/core.js");
  coreState.setCurrentYear(2028);
  assert.equal(rtSb.HNI.getMonthKey().startsWith("2028-"), true);
});

test("M4 Phase 3.2: chunk-loader.js deduplicates concurrent loads, cleans up & retries after failure, and loads embedded gzip on file://", async () => {
  const { pathToFileURL } = require("node:url");
  const zlib = require("node:zlib");
  const clUrl = pathToFileURL(path.join(ROOT, "src/js/modules/core/chunk-loader.js")).href;
  const loader = await import(clUrl);

  const appended = [];
  const revoked = [];
  const origDoc = globalThis.document;
  const origLoc = globalThis.location;
  const origUrl = globalThis.URL;
  const origDS = globalThis.DecompressionStream;
  const origBlob = globalThis.Blob;
  const origResp = globalThis.Response;
  const origAt = globalThis.atob;
  const embeddedMap = new Map();

  try {
    globalThis.APP_VERSION = APP_VER;
    globalThis.location = { protocol: "https:", href: "https://app.test/" };
    globalThis.document = {
      fonts: { size: 0 },
      head: {
        appendChild(sc) {
          appended.push(sc);
          return sc;
        }
      },
      getElementById(id) {
        return embeddedMap.has(id) ? { textContent: embeddedMap.get(id) } : null;
      },
      createElement(tag) {
        return {
          tagName: tag.toUpperCase(),
          dataset: {},
          removed: false,
          remove() { this.removed = true; }
        };
      }
    };

    // 1. Concurrent deduplication + error cleanup + retry success
    const p1 = loader.ensureChunkLoaded("unit_retry");
    const p2 = loader.ensureChunkLoaded("unit_retry");
    assert.equal(p1, p2, "Concurrent ensureChunkLoaded calls must deduplicate");
    assert.equal(appended.length, 1);
    appended[0].onerror();
    await assert.rejects(p1, /Không nạp được khối tính năng/);
    assert.equal(appended[0].removed, true, "Failed <script> tag must be removed");

    // Retry immediately after failure
    const p3 = loader.ensureChunkLoaded("unit_retry");
    assert.equal(appended.length, 2, "Retry after failure must create a fresh <script>");
    loader.registerChunkExports("unit_retry", { hello: () => 42 });
    appended[1].onload();
    const mod = await p3;
    assert.equal(mod.hello(), 42);
    assert.equal(loader.callChunkFn("unit_retry", "hello"), 42);

    // 2. file:// standalone embedded gzip -> blob: URL + revokeObjectURL (without ./chunk-*.js network fetch)
    const sampleJs = `globalThis.__unitChunkRan = 7;`;
    embeddedMap.set("hni23-chunk-unit_file", zlib.gzipSync(Buffer.from(sampleJs, "utf8")).toString("base64"));
    globalThis.location = { protocol: "file:", href: "file:///solo/portable.html" };
    globalThis.atob = (s) => Buffer.from(s, "base64").toString("binary");
    globalThis.Blob = class MockBlob {
      constructor(parts) { this.parts = parts; }
      stream() { return this.parts; }
    };
    globalThis.DecompressionStream = class MockDS {};
    globalThis.Blob.prototype.stream = function () {
      const buf = Buffer.concat(this.parts.map(p => Buffer.from(p)));
      return { pipeThrough: () => buf };
    };
    globalThis.Response = class MockResp {
      constructor(buf) { this.buf = buf; }
      async text() { return zlib.gunzipSync(this.buf).toString("utf8"); }
    };
    let blobSeq = 0;
    const prevCreate = origUrl.createObjectURL;
    const prevRevoke = origUrl.revokeObjectURL;
    globalThis.URL = Object.assign(function (...a) { return new origUrl(...a); }, origUrl, {
      createObjectURL: () => `blob:unit/${++blobSeq}`,
      revokeObjectURL: (u) => { revoked.push(u); }
    });
    const beforeFileCount = appended.length;
    const pFile = loader.ensureChunkLoaded("unit_file");
    for (let i = 0; i < 10 && appended.length === beforeFileCount; i++) await new Promise(r => setTimeout(r, 5));
    assert.equal(appended.length, beforeFileCount + 1);
    const fileSc = appended[beforeFileCount];
    assert.ok(fileSc.src.startsWith("blob:unit/"), `file:// standalone must use blob: URL, got ${fileSc.src}`);
    assert.equal(fileSc.dataset.dynamicChunk, "1");
    loader.registerChunkExports("unit_file", { ok: () => true });
    fileSc.onload();
    const fileMod = await pFile;
    assert.equal(fileMod.ok(), true);
    assert.deepEqual(revoked, [fileSc.src], "blob: URL must be revoked after script load");
    if (prevCreate) origUrl.createObjectURL = prevCreate;
    if (prevRevoke) origUrl.revokeObjectURL = prevRevoke;
  } finally {
    delete globalThis.APP_VERSION;
    globalThis.document = origDoc;
    globalThis.location = origLoc;
    globalThis.URL = origUrl;
    globalThis.DecompressionStream = origDS;
    globalThis.Blob = origBlob;
    globalThis.Response = origResp;
    globalThis.atob = origAt;
  }
});

test("M4 Phase 3.2: ui-actions.js catches async chunk rejection and surfaces uiAlert without unhandled rejection", async () => {
  const { build } = require(path.join(ROOT, "tools/minify/node_modules/esbuild"));
  const modsDir = path.join(ROOT, "src/js/modules");
  const res = await build({
    stdin: {
      contents: `
        import * as uiActions from "./core/ui-actions.js";
        import * as chunkLoader from "./core/chunk-loader.js";
        import * as uiDialogs from "./core/ui-dialogs.js";
        globalThis.__uiActionsTest = { uiActions, chunkLoader, uiDialogs };
      `,
      resolveDir: modsDir,
      sourcefile: "ui-actions-test.js",
      loader: "js"
    },
    bundle: true, format: "iife", platform: "browser", write: false, logLevel: "silent",
    plugins: [{
      name: "test-reports-shim",
      setup(b) {
        // V22.0: file tách "-p2" cùng khối reports cũng được thay bằng shim như file gốc.
        const fnNamesOf = (base) => {
          const src = fs.readFileSync(path.join(modsDir, "reports-import", base + ".js"), "utf8");
          return [...src.matchAll(/^export\s+(?:async\s+)?function\s+([A-Za-z_$][\w$]*)/gm)].map(m => m[1]);
        };
        b.onResolve({ filter: /13-bank-deposit-reconcile(?:-p2)?\.js$/ }, (args) => ({ path: path.basename(args.path, ".js"), namespace: "test-shim" }));
        b.onLoad({ filter: /.*/, namespace: "test-shim" }, (args) => ({
          contents: [
            `import { callChunkFn } from ${JSON.stringify(path.join(modsDir, "core/chunk-loader.js"))};`,
            ...fnNamesOf(args.path).map(n => `export function ${n}(...a) { return callChunkFn("reports", ${JSON.stringify(n)}, ...a); }`)
          ].join("\n"),
          resolveDir: modsDir,
          loader: "js"
        }));
      }
    }]
  });
  const winListeners = {};
  const bodyChildren = [];
  const docListeners = {};
  const appendedScripts = [];
  const makeNode = (tag) => ({
    tagName: tag.toUpperCase(),
    nodeType: 1,
    value: "",
    textContent: "",
    innerHTML: "",
    dataset: {},
    style: {},
    children: [],
    _attrs: {},
    _ev: {},
    classList: { add() {}, remove() {}, toggle() {}, contains() { return false; } },
    setAttribute(k, v) { this._attrs[k] = String(v); },
    getAttribute(k) { return this._attrs[k] ?? null; },
    hasAttribute(k) { return k in this._attrs; },
    addEventListener(t, fn) { (this._ev[t] ||= []).push(fn); },
    removeEventListener() {},
    appendChild(c) { this.children.push(c); return c; },
    querySelector() { return makeNode("button"); },
    querySelectorAll() { return []; },
    remove() { this.removed = true; },
    focus() {}, select() {}
  });
  const bodyEl = makeNode("body");
  bodyEl.appendChild = (c) => { bodyChildren.push(c); return c; };
  const headEl = makeNode("head");
  headEl.appendChild = (c) => { appendedScripts.push(c); return c; };
  const testSb = {
    console: { log() {}, warn() {}, error() {} },
    Date, Math, JSON, Array, Object, String, Number, Boolean, Set, Map, RegExp, Error, Promise,
    setTimeout: (fn) => { return 0; }, clearTimeout() {},
    location: { protocol: "https:", href: "https://app.test/" },
    document: {
      body: bodyEl,
      head: headEl,
      activeElement: null,
      fonts: { size: 0 },
      createElement: makeNode,
      getElementById() { return null; },
      addEventListener(t, fn) { docListeners[t] = fn; },
      removeEventListener() {},
      contains() { return true; }
    },
    addEventListener(t, fn) { (winListeners[t] ||= []).push(fn); },
    removeEventListener() {}
  };
  testSb.window = testSb;
  testSb.globalThis = testSb;
  vm.createContext(testSb);
  vm.runInContext(res.outputFiles[0].text, testSb);
  const { uiActions } = testSb.__uiActionsTest;
  uiActions.installUiActions();

  const btn = makeNode("button");
  btn.setAttribute("data-act-click", "openBankReconcileModal()");
  const fakeEv = {
    type: "click",
    target: btn,
    composedPath: () => [btn],
    preventDefault() {},
    stopPropagation() {}
  };
  const unhand = [];
  const onUnhand = (r) => unhand.push(r);
  process.on("unhandledRejection", onUnhand);
  try {
    // Capture phase binds handler onto btn; then firing btn's click listener executes runActs -> chunk load
    winListeners.click.forEach(fn => fn(fakeEv));
    assert.ok(btn._ev.click && btn._ev.click.length === 1);
    btn._ev.click[0](fakeEv);
    assert.equal(appendedScripts.length, 1);
    appendedScripts[0].onerror();
    await new Promise(r => setTimeout(r, 25));
    assert.equal(unhand.length, 0, "Failed chunk click must never cause unhandledRejection");
    assert.ok(bodyChildren.some(el => el.className && el.className.includes("hni-dlg-bd")), "uiAlert dialog must be shown to the user");
  } finally {
    process.removeListener("unhandledRejection", onUnhand);
  }
});

test("M4 Defect 1 regression: parseWithEsbuildFallback matches Espree across all modules and succeeds without espree while enforcing safety", async () => {
  const os = require("node:os");
  const { execFileSync, spawnSync } = require("node:child_process");
  const { createRequire } = require("node:module");
  const { pathToFileURL } = require("node:url");

  const bmUrl = pathToFileURL(path.join(ROOT, "tools/minify/bundle-modules.mjs")).href;
  const bm = await import(bmUrl);
  const req = createRequire(path.join(ROOT, "tools/lint/package.json"));
  const espree = req("espree");

  const listJs = (d) => fs.readdirSync(d, { withFileTypes: true }).flatMap((e) =>
    e.isDirectory() ? listJs(path.join(d, e.name)) : (e.name.endsWith(".js") ? [path.join(d, e.name)] : []));
  const modFiles = listJs(path.join(ROOT, "src/js/modules")).sort();
  assert.ok(modFiles.length >= 100);

  for (const abs of modFiles) {
    const a = bm.parseWithEspree(espree, abs);
    const b = bm.parseWithEsbuildFallback(abs);
    assert.deepEqual([...b.exports.entries()], [...a.exports.entries()], `exports mismatch in ${path.relative(ROOT, abs)}`);
    assert.deepEqual(b.imports, a.imports, `imports mismatch in ${path.relative(ROOT, abs)}`);
  }

  // Synthetic edge cases: multi-line export { local as alias }, destructuring, async/generator, class, re-exports, template strings
  const tmpSyn = fs.mkdtempSync(path.join(os.tmpdir(), "hni23-fallback-syn-"));
  try {
    const synFile = path.join(tmpSyn, "syn.js");
    fs.writeFileSync(synFile, `
      import def, { x, y as z } from "./a.js";
      import * as ns from "./b.js";
      const fakeTpl = \`export function fakeFn() {}\nimport fake from "./fake.js";\`;
      function localHelper() {}
      const localVal = 123;
      export async function asyncFn() {}
      export function* genFn() {}
      export class MyCls {}
      export const C1 = 1, { p, q: r, [k]: d } = obj;
      export let L1 = 2;
      export var V1 = 3;
      export {
        localHelper as aliasedHelper,
        localVal as aliasedConst
      };
      export { reFn, RE_CONST as reAlias } from "./other.js";
      export * as starNs from "./star.js";
      export default function defExport() {}
    `);
    const parsedSyn = bm.parseWithEsbuildFallback(synFile);
    assert.equal(parsedSyn.exports.get("asyncFn"), "function");
    assert.equal(parsedSyn.exports.get("genFn"), "function");
    assert.equal(parsedSyn.exports.get("MyCls"), "class");
    assert.equal(parsedSyn.exports.get("C1"), "const");
    assert.equal(parsedSyn.exports.get("p"), "const");
    assert.equal(parsedSyn.exports.get("r"), "const");
    assert.equal(parsedSyn.exports.get("d"), "const");
    assert.equal(parsedSyn.exports.get("L1"), "let");
    assert.equal(parsedSyn.exports.get("V1"), "var");
    assert.equal(parsedSyn.exports.get("aliasedHelper"), "function");
    assert.equal(parsedSyn.exports.get("aliasedConst"), "const");
    assert.equal(parsedSyn.exports.get("reFn"), "reexport");
    assert.equal(parsedSyn.exports.get("reAlias"), "reexport");
    assert.equal(parsedSyn.exports.get("starNs"), "reexport");
    assert.equal(parsedSyn.exports.get("default"), "default");
    assert.equal(parsedSyn.exports.has("fakeFn"), false);
    assert.equal(parsedSyn.imports.length, 2);
  } finally {
    fs.rmSync(tmpSyn, { recursive: true, force: true });
  }

  // Simulate exact CI order: tools/minify/node_modules exists, tools/lint/node_modules does NOT exist
  const copyDir = (srcDir, dstDir) => {
    fs.mkdirSync(dstDir, { recursive: true });
    for (const ent of fs.readdirSync(srcDir, { withFileTypes: true })) {
      const s = path.join(srcDir, ent.name);
      const d = path.join(dstDir, ent.name);
      if (ent.isDirectory()) copyDir(s, d);
      else fs.copyFileSync(s, d);
    }
  };
  const tmpCi = fs.mkdtempSync(path.join(os.tmpdir(), "hni23-ci-no-espree-"));
  try {
    fs.mkdirSync(path.join(tmpCi, "tools/minify"), { recursive: true });
    fs.copyFileSync(path.join(ROOT, "tools/minify/bundle-modules.mjs"), path.join(tmpCi, "tools/minify/bundle-modules.mjs"));
    fs.symlinkSync(path.join(ROOT, "tools/minify/node_modules"), path.join(tmpCi, "tools/minify/node_modules"), "dir");
    copyDir(path.join(ROOT, "src/js/modules"), path.join(tmpCi, "src/js/modules"));

    const noEspreeOut = execFileSync(process.execPath, [path.join(tmpCi, "tools/minify/bundle-modules.mjs"), "--chunks-json"], {
      cwd: tmpCi,
      encoding: "utf8",
      maxBuffer: 64 * 1024 * 1024
    });
    const withEspreeOut = execFileSync(process.execPath, [path.join(ROOT, "tools/minify/bundle-modules.mjs"), "--chunks-json"], {
      cwd: ROOT,
      encoding: "utf8",
      maxBuffer: 64 * 1024 * 1024
    });
    assert.equal(noEspreeOut, withEspreeOut, "no-espree fallback build must match espree build byte-for-byte");

    // Verify safety violations are still rejected without espree
    const tmpSafety = fs.mkdtempSync(path.join(os.tmpdir(), "hni23-ci-safety-"));
    try {
      fs.mkdirSync(path.join(tmpSafety, "tools/minify"), { recursive: true });
      fs.copyFileSync(path.join(ROOT, "tools/minify/bundle-modules.mjs"), path.join(tmpSafety, "tools/minify/bundle-modules.mjs"));
      fs.symlinkSync(path.join(ROOT, "tools/minify/node_modules"), path.join(tmpSafety, "tools/minify/node_modules"), "dir");
      copyDir(path.join(ROOT, "src/js/modules"), path.join(tmpSafety, "src/js/modules"));

      // Tamper 1: Core imports const export from chunk-reports
      const actionRegPath = path.join(tmpSafety, "src/js/modules/action-registry.js");
      const origActionReg = fs.readFileSync(actionRegPath, "utf8");
      fs.writeFileSync(actionRegPath, `import { BANK_REC_STATUS } from "./reports-import/13-bank-deposit-reconcile.js";\nvoid BANK_REC_STATUS;\n` + origActionReg);
      const r1 = spawnSync(process.execPath, [path.join(tmpSafety, "tools/minify/bundle-modules.mjs"), "--chunks-json"], {
        cwd: tmpSafety, encoding: "utf8", maxBuffer: 64 * 1024 * 1024
      });
      assert.notEqual(r1.status, 0);
      assert.match(r1.stderr, /Build safety error:.*non-function export "BANK_REC_STATUS" \(const\)/);

      // Tamper 2: Core uses namespace import from chunk-reports
      fs.writeFileSync(actionRegPath, `import * as recNs from "./reports-import/13-bank-deposit-reconcile.js";\nvoid recNs;\n` + origActionReg);
      const r2 = spawnSync(process.execPath, [path.join(tmpSafety, "tools/minify/bundle-modules.mjs"), "--chunks-json"], {
        cwd: tmpSafety, encoding: "utf8", maxBuffer: 64 * 1024 * 1024
      });
      assert.notEqual(r2.status, 0);
      assert.match(r2.stderr, /Build safety error:.*namespace import/);

      // Tamper 3: Duplicate export within chunk-reports
      fs.writeFileSync(actionRegPath, origActionReg);
      const dupPath = path.join(tmpSafety, "src/js/modules/reports-import/14-card-report-reconcile.js");
      fs.appendFileSync(dupPath, `\nexport function openBankReconcileModal() {}\n`);
      const r3 = spawnSync(process.execPath, [path.join(tmpSafety, "tools/minify/bundle-modules.mjs"), "--chunks-json"], {
        cwd: tmpSafety, encoding: "utf8", maxBuffer: 64 * 1024 * 1024
      });
      assert.notEqual(r3.status, 0);
      assert.match(r3.stderr, /Build safety error: duplicate export "openBankReconcileModal"/);
    } finally {
      fs.rmSync(tmpSafety, { recursive: true, force: true });
    }
  } finally {
    fs.rmSync(tmpCi, { recursive: true, force: true });
  }
});

test("M4 Defect 2 regression: default single-bundle piped bundle-modules.mjs flushes complete >1.5 MB valid JS", () => {
  const { spawnSync } = require("node:child_process");
  const res = spawnSync(process.execPath, [path.join(ROOT, "tools/minify/bundle-modules.mjs")], {
    cwd: ROOT,
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024
  });
  assert.equal(res.status, 0, res.stderr);
  const byteLen = Buffer.byteLength(res.stdout, "utf8");
  assert.ok(byteLen > 1_500_000, `Expected full >1.5 MB single bundle, got ${byteLen} bytes`);
  assert.doesNotThrow(() => new vm.Script(res.stdout, { filename: "single-bundle.js" }));
});

test("M4 Defect 3 regression: buildCleanPortableHTMLString removes dynamic reconcile/conflict/tab modals while keeping embedded chunk gzips", () => {
  const escHtml = (s) => String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
  const matchSel = (node, sel) => {
    if (!node || !node.tagName) return false;
    if (sel.startsWith("#")) return node.id === sel.slice(1);
    if (sel.startsWith(".")) return node.classList.contains(sel.slice(1));
    if (sel === "[data-hni-pwa]") return node.getAttribute("data-hni-pwa") !== null;
    const mAttrSub = sel.match(/^([a-z0-9]+)\[([a-z0-9-]+)\*="([^"]+)"\]$/i);
    if (mAttrSub) {
      if (node.tagName.toLowerCase() !== mAttrSub[1].toLowerCase()) return false;
      const v = node.getAttribute(mAttrSub[2]);
      return typeof v === "string" && v.includes(mAttrSub[3]);
    }
    const mAttrPre = sel.match(/^([a-z0-9]+)\[([a-z0-9-]+)\^="([^"]+)"\]$/i);
    if (mAttrPre) {
      if (node.tagName.toLowerCase() !== mAttrPre[1].toLowerCase()) return false;
      const v = node.getAttribute(mAttrPre[2]);
      return typeof v === "string" && v.startsWith(mAttrPre[3]);
    }
    const mAttrEq = sel.match(/^([a-z0-9]+)\[([a-z0-9-]+)="([^"]+)"\]$/i);
    if (mAttrEq) {
      if (node.tagName.toLowerCase() !== mAttrEq[1].toLowerCase()) return false;
      return node.getAttribute(mAttrEq[2]) === mAttrEq[3];
    }
    const mTag = sel.match(/^([a-z0-9]+)\[type="([^"]+)"\]$/i);
    if (mTag) return node.tagName.toLowerCase() === mTag[1].toLowerCase() && node.getAttribute("type") === mTag[2];
    return node.tagName.toLowerCase() === sel.toLowerCase();
  };
  const makeDomNode = (tag, id = "") => {
    const classes = new Set();
    const attrs = {};
    const style = {};
    const dataset = {};
    const node = {
      tagName: String(tag || "DIV").toUpperCase(),
      id,
      value: "",
      textContent: "",
      _innerHTML: "",
      checked: false,
      disabled: false,
      hidden: false,
      title: "",
      type: "",
      style,
      dataset,
      children: [],
      parentNode: null,
      get className() { return Array.from(classes).join(" "); },
      set className(v) {
        classes.clear();
        String(v || "").split(/\s+/).filter(Boolean).forEach(c => classes.add(c));
      },
      classList: {
        add(...cs) { cs.forEach(c => classes.add(c)); },
        remove(...cs) { cs.forEach(c => classes.delete(c)); },
        toggle(c, force) {
          if (force === true) classes.add(c);
          else if (force === false) classes.delete(c);
          else if (classes.has(c)) classes.delete(c);
          else classes.add(c);
        },
        contains(c) { return classes.has(c); }
      },
      get innerHTML() {
        return node.children.length ? node.children.map(c => c.outerHTML).join("") : (node._innerHTML || escHtml(node.textContent));
      },
      set innerHTML(v) {
        node.children = [];
        node._innerHTML = String(v || "");
        if (!v) node.textContent = "";
      },
      replaceChildren(...kids) {
        node.children = [];
        node._innerHTML = "";
        node.textContent = "";
        kids.forEach(k => node.appendChild(k));
      },
      setAttribute(k, v) {
        attrs[k] = String(v);
        if (k === "id") node.id = String(v);
        if (k === "class") node.className = String(v);
        if (k === "hidden") node.hidden = true;
        if (k.startsWith("data-")) {
          const camel = k.slice(5).replace(/-([a-z])/g, (_, ch) => ch.toUpperCase());
          dataset[camel] = String(v);
        }
      },
      getAttribute(k) {
        if (k === "id" && node.id) return node.id;
        if (k === "type" && node.type) return node.type;
        if (k.startsWith("data-")) {
          const camel = k.slice(5).replace(/-([a-z])/g, (_, ch) => ch.toUpperCase());
          if (camel in dataset) return dataset[camel];
        }
        return Object.prototype.hasOwnProperty.call(attrs, k) ? attrs[k] : null;
      },
      removeAttribute(k) {
        delete attrs[k];
        if (k === "hidden") node.hidden = false;
      },
      appendChild(child) {
        child.parentNode = node;
        node.children.push(child);
        return child;
      },
      remove() {
        if (node.parentNode) {
          const idx = node.parentNode.children.indexOf(node);
          if (idx >= 0) node.parentNode.children.splice(idx, 1);
          node.parentNode = null;
        }
      },
      querySelectorAll(sel) {
        const out = [];
        const walk = (cur) => {
          for (const ch of cur.children) {
            if (matchSel(ch, sel)) out.push(ch);
            walk(ch);
          }
        };
        walk(node);
        return out;
      },
      querySelector(sel) {
        return node.querySelectorAll(sel)[0] || null;
      },
      cloneNode(deep) {
        const copy = makeDomNode(node.tagName, node.id);
        copy.value = node.value;
        copy.textContent = node.textContent;
        copy._innerHTML = node._innerHTML;
        copy.checked = node.checked;
        copy.disabled = node.disabled;
        copy.hidden = node.hidden;
        copy.title = node.title;
        copy.type = node.type;
        copy.className = node.className;
        Object.assign(copy.style, node.style);
        Object.assign(copy.dataset, node.dataset);
        for (const [k, v] of Object.entries(attrs)) copy.setAttribute(k, v);
        if (deep) node.children.forEach(ch => copy.appendChild(ch.cloneNode(true)));
        return copy;
      },
      get outerHTML() {
        const t = node.tagName.toLowerCase();
        const attrPairs = [];
        if (node.id) attrPairs.push(`id="${escHtml(node.id)}"`);
        if (node.className) attrPairs.push(`class="${escHtml(node.className)}"`);
        if (node.hidden) attrPairs.push("hidden");
        for (const [k, v] of Object.entries(attrs)) {
          if (k === "id" || k === "class" || k === "hidden") continue;
          attrPairs.push(`${k}="${escHtml(v)}"`);
        }
        const aStr = attrPairs.length ? " " + attrPairs.join(" ") : "";
        return `<${t}${aStr}>${node.innerHTML}</${t}>`;
      }
    };
    return node;
  };

  const htmlEl = makeDomNode("html");
  const headEl = makeDomNode("head");
  const bodyEl = makeDomNode("body");
  htmlEl.appendChild(headEl);
  htmlEl.appendChild(bodyEl);

  const dynChunkScript = makeDomNode("script");
  dynChunkScript.setAttribute("src", "./chunk-reports.js");
  dynChunkScript.dataset.dynamicChunk = "1";
  dynChunkScript.setAttribute("data-dynamic-chunk", "1");
  headEl.appendChild(dynChunkScript);

  const dynSdkScript = makeDomNode("script");
  dynSdkScript.setAttribute("src", "https://www.gstatic.com/firebasejs/10.0.0/firebase-app-compat.js");
  dynSdkScript.dataset.dynamicSdk = "1";
  dynSdkScript.setAttribute("data-dynamic-sdk", "1");
  headEl.appendChild(dynSdkScript);

  const cfBtn = makeDomNode("button", "btnConflictCenter");
  cfBtn.hidden = false;
  cfBtn.classList.add("nav-tool-btn", "has-unseen");
  const cfCnt = makeDomNode("span");
  cfCnt.classList.add("conflict-badge-count");
  cfCnt.textContent = "4";
  cfBtn.appendChild(cfCnt);
  bodyEl.appendChild(cfBtn);

  const dynSpecs = [
    ["bankReconcileModal", "bankReconcileBody", "SECRET_MB_BANK_TX_999 • 88.776.655"],
    ["cardReconcileModal", "cardReconcileBody", "SECRET_CARD_PAN_4321 • SECRET_CASHIER_AN"],
    ["conflictCenterModal", "conflictCenterBody", "SECRET_CONFLICT_DIFF_555"],
    ["otherTabOverlay", "", "SECRET_OTHER_TAB_LOCK"]
  ];
  for (const [mid, bid, secret] of dynSpecs) {
    const m = makeDomNode("div", mid);
    m.className = "modal-backdrop no-print open";
    if (bid) {
      const b = makeDomNode("div", bid);
      b.innerHTML = `<p>${secret}</p>`;
      m.appendChild(b);
    } else {
      m.innerHTML = `<p>${secret}</p>`;
    }
    bodyEl.appendChild(m);
  }

  for (const [cid, payload] of [
    ["hni23-chunk-reports", "GZ_REPORTS_KEEP"],
    ["hni23-chunk-export", "GZ_EXPORT_KEEP"],
    ["hni23-chunk-admin", "GZ_ADMIN_KEEP"],
    ["hni23-chunk-setup", "GZ_SETUP_KEEP"]
  ]) {
    const sc = makeDomNode("script", cid);
    sc.setAttribute("type", "application/octet-stream");
    sc.textContent = payload;
    bodyEl.appendChild(sc);
  }
  const cfgSc = makeDomNode("script", "hni23-cloud-config");
  const embSc = makeDomNode("script", "hni23-embedded-data");
  bodyEl.appendChild(cfgSc);
  bodyEl.appendChild(embSc);

  const savedDocEl = sb.document.documentElement;
  try {
    sb.document.documentElement = htmlEl;
    const outHtml = sb.buildCleanPortableHTMLString(
      { __hni23_snapshot: true, db: {}, auth: null },
      { requireCloudLogin: true, storeId: "HNI23" }
    );
    for (const leaked of [
      "bankReconcileModal", "cardReconcileModal", "conflictCenterModal", "otherTabOverlay",
      "SECRET_MB_BANK_TX_999", "88.776.655", "SECRET_CARD_PAN_4321", "SECRET_CASHIER_AN",
      "SECRET_CONFLICT_DIFF_555", "SECRET_OTHER_TAB_LOCK",
      "data-dynamic-chunk", "data-dynamic-sdk", "firebasejs"
    ]) {
      assert.equal(outHtml.includes(leaked), false, `Exported HTML must NOT contain ${leaked}`);
    }
    for (const kept of ["hni23-chunk-reports", "GZ_REPORTS_KEEP", "hni23-chunk-export", "GZ_EXPORT_KEEP", "hni23-chunk-admin", "GZ_ADMIN_KEEP", "hni23-chunk-setup", "GZ_SETUP_KEEP"]) {
      assert.equal(outHtml.includes(kept), true, `Exported HTML must preserve ${kept}`);
    }
    assert.match(outHtml, /<button id="btnConflictCenter"[^>]*\bhidden\b/);
    assert.match(outHtml, /<span class="conflict-badge-count">0<\/span>/);
  } finally {
    sb.document.documentElement = savedDocEl;
  }
});
