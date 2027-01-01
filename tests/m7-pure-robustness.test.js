"use strict";
// V21.2: ĐỘ BỀN CỦA LÕI THUẦN trước dữ liệu hỏng.
// Dữ liệu vào module thuần (src/js/modules/pure/) đến từ Cloud (máy khác ghi, bản app cũ, sửa tay trên Firebase Console),
// từ file báo cáo Excel / sao kê và từ localStorage. Mọi hàm "cửa vào" phải chịu được dữ liệu sai kiểu mà không làm vỡ app.
// Bài test gọi MỌI hàm export của module thuần với một bảng giá trị hỏng (undefined, null, số âm, NaN, chuỗi lạ, mảng chứa null,
// object sai cấu trúc, ngày có trường sai kiểu...). Hàm mới thêm vào module thuần tự được kiểm tra.
// Hàm trong INTERNAL_HELPERS là hàm phụ nội bộ: chỉ được gọi sau khi dữ liệu đã qua bước làm sạch, nên được phép ném lỗi.
const { describe, it, before } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { pathToFileURL } = require("node:url");

const PURE_DIR = path.resolve(__dirname, "../src/js/modules/pure");

// Hàm phụ nội bộ (nhận ngữ cảnh / dữ liệu đã làm sạch từ hàm gọi nó). Thêm vào đây = cố ý cho phép ném lỗi với dữ liệu hỏng.
const INTERNAL_HELPERS = new Set([
  "ckdv-merge-tokens.js#countTokensBy", "ckdv-merge-tokens.js#mergeCkDvActiveFullTokens", "ckdv-merge-tokens.js#mergeCkDvActiveLegacy",
  "ckdv-merge-tokens.js#sigKey", "ckdv-merge.js#alignCkDvManualExcl", "ckdv-merge.js#mergeCkDvManualThreeWay",
  "ckdv-sanitize.js#countCkDvByKey", "ckdv-sanitize.js#detectWipedCkDvPrePruneDedupe", "ckdv-sanitize.js#serializeCkDvPTx",
  "deposit-split.js#greedySplit", "deposit-split.js#removeDepositedFromPool", "deposit-split.js#addDeposited", "deposit-split.js#depositedNotesForEdit", "format-vn.js#formatStaffNoteLine",
  "report-staff-names.js#compareRankTuples", "report-staff-names.js#doesSlotContradictInput", "report-staff-names.js#pickBestRankedIndex",
  // Cố ý ném lời báo tiếng Việt khi file không phải báo cáo doanh thu (nơi nạp báo cáo bắt và hiện cho người dùng).
  "hd098-lines.js#buildHd098FromLines", "hd098-lines.js#scanHd098ItemRows",
  "report-bank-text.js#isCkDvTotalOrSummaryRow", "report-bank-text.js#parseCkDvBankReport",
  "sync-merge-claims.js#mergeClaimSetThreeWay", "sync-merge-claims.js#mergeDayCardItemsAndValsThreeWay", "sync-conflicts.js#packDayCells",
  "sync-merge-claims.js#reconcileCkClaimsAndValsThreeWay",
  "sync-merge.js#mergeCardPoolThreeWay", "sync-merge.js#mergeDayAdminAndSplit", "sync-merge-ccq.js#mergeDayBccsCcqItems",
  "sync-merge.js#mergeDayCardsAndReports", "sync-merge.js#mergeDayDebtShiftCkConfirm", "sync-merge.js#mergeDayMoneyDenomsNotes",
  "sync-merge.js#mergeDayOverridesCalcLogDayLog",
  // V29.2: nhận ngày / ngữ cảnh gộp đã làm sạch từ hàm gọi, giống lệnh gán thẳng day.splitBM = null trước đây.
  "day-split.js#dropDaySplit", "day-split.js#setDaySplit", "day-split.js#restoreDaySplit", "day-split.js#mergeDaySplit",
  // V29.4: nhận ngày và khoản CCQ đã làm sạch từ hàm gọi, trước đây là lệnh gán thẳng trong từng hàm đó.
  "ccq-items.js#setCcqOwner", "ccq-items.js#copyCcqChoice", "ccq-items.js#setCcqItems", "ccq-items.js#writeDv098FromRaw", "ccq-items.js#addCcqListToSlot",
  "ccq-items.js#moveCcqItem", "ccq-items.js#unassignCcqOfClearedSlot", "ccq-items.js#restoreCcqOfSlot", "sync-merge-ccq.js#mergeSharedCcqItems"
]);

// Hàm băm mật khẩu kéo giãn (2.000 / 30.000 vòng) chạy chậm cố ý: đã có bài riêng trong core.test.js, bỏ khỏi bảng gọi hàng loạt.
const SLOW = new Set(["password-hash.js#deriveStretchedHashV2", "password-hash.js#deriveStretchedHashV3", "password-hash.js#hashPassword"]);

// Ngày có đủ tên trường thật nhưng sai kiểu / sai cấu trúc ở từng chỗ (giống bản ghi hỏng trên Cloud).
function corruptDay() {
  return {
    vals: { erp: "x", bank: [null, -5, "12a", 1e20], ck: { 0: NaN }, card: null },
    staffDenoms: [null, "abc", [1, -2, "3", null, 1e12], {}, 5],
    staffNotes: [null, 42, { t: 1 }, "ghi chú"],
    staffConfirms: [null, { ts: "x", nop: "abc", diff: null }, 7, { ts: 1, time: 5, reason: [] }],
    staffSlots: "0,1",
    cardItems: [null, { id: null, amount: "100k" }, { id: "c1", amount: -1, staff: 99 }, "rác"],
    cardClaims: { 0: "x", 1: [null, 3], 99: ["c1"] },
    ckClaims: [null, ["a", null, 5]],
    ckDvReport: { items: [null, { amount: "x", desc: 5 }], excludedItems: "x", pTx: 12, fileName: [] },
    cardPool: [null, { id: 3 }, { id: "p1", amount: "1" }],
    bccsCcqItems: [null, { id: "b", amount: NaN }],
    sharedReports: { erp: { text: 5 }, card: null, junk: { text: "x" } },
    dayLog: [null, { at: "x", msg: 5 }],
    calcLog: "x",
    overrides: [1, 2],
    debtSplit: { erp: "x" },
    mgrReceipt: { 0: { at: "x", by: 5 } },
    hd098: { items: "x" },
    bankDeps: [null, { amount: "12" }],
    locked: "yes",
    autoLocked: 5,
    note: { x: 1 },
    nopDay_ERP: "abc",
    nopDay_DV: -100,
    updatedAt: "x",
    sharedMergedAt: null,
    slotMergedAt: [null, "x", -1]
  };
}

const GARBAGE = [
  undefined, null, 0, -1, NaN, Infinity, "", "abc", "2026-13-45", "<script>x</script>", true,
  [], [null, {}, "x", 1], {}, { a: null, b: [1], items: "x", vals: {}, staff: {} },
  corruptDay(), { days: { 1: corruptDay(), x: null }, meta: "x", staff: [null, { name: 5 }] }
];

describe("V21.2 Độ bền lõi thuần trước dữ liệu hỏng (Cloud / file / localStorage)", () => {
  /** @type {{ key: string, fn: Function }[]} */
  const fns = [];
  before(async () => {
    // Thêm ngày "gần đúng": khung ngày chuẩn của app nhưng số / tên ở dạng chuỗi, mảng thiếu phần tử (bản app cũ ghi).
    const ds = await import(pathToFileURL(path.join(PURE_DIR, "data-sanitize.js")).href);
    const near = ds.createEmptyDay();
    for (const k of Object.keys(near.vals || {})) near.vals[k] = Array.isArray(near.vals[k]) ? near.vals[k].map((_, i) => (i % 2 ? "1.000" : -5)) : "x";
    near.staffDenoms = [[1, 2], "x"];
    near.staffConfirms = [{ ts: 5, nop: "100000", diff: "-5", reason: 1, time: "25:99" }];
    near.cardItems = [{ id: "c1", amount: "500000", staff: "1", src: 5 }, { id: "c1", amount: 1 }];
    near.locked = true;
    GARBAGE.push(near, [near, corruptDay(), null], { 1: near, 2: corruptDay() });
    for (const f of fs.readdirSync(PURE_DIR).filter((x) => x.endsWith(".js")).sort()) {
      const mod = await import(pathToFileURL(path.join(PURE_DIR, f)).href);
      for (const [name, fn] of Object.entries(mod)) {
        if (typeof fn === "function") fns.push({ key: `${f}#${name}`, fn });
      }
    }
  });

  it("danh sách hàm phụ nội bộ chỉ chứa tên còn tồn tại (xóa tên cũ khi đổi tên / xóa hàm)", () => {
    const keys = new Set(fns.map((x) => x.key));
    assert.ok(fns.length > 150, `chỉ tìm thấy ${fns.length} hàm`);
    for (const k of INTERNAL_HELPERS) assert.ok(keys.has(k), `INTERNAL_HELPERS có ${k} nhưng module không còn export hàm này`);
  });

  it("mọi hàm cửa vào không ném lỗi với dữ liệu hỏng (từng tham số và cả bộ tham số)", () => {
    const failures = [];
    let calls = 0;
    for (const { key, fn } of fns) {
      if (INTERNAL_HELPERS.has(key) || SLOW.has(key)) continue;
      const arity = Math.max(1, Math.min(fn.length, 7));
      for (const g of GARBAGE) {
        // -1: mọi tham số cùng là giá trị hỏng; i: chỉ tham số i hỏng, còn lại là {}.
        for (let pos = -1; pos < arity; pos++) {
          const args = Array.from({ length: arity }, (_, i) => (pos === -1 || i === pos ? g : {}));
          calls++;
          try {
            const r = fn(...args);
            if (r && typeof r.then === "function") r.catch(() => {});
          } catch (e) {
            failures.push(`${key}(${pos === -1 ? "tất cả" : `tham số ${pos}`} = ${String(Array.isArray(g) ? "[...]" : (g && typeof g === "object") ? "{...}" : g)}): ${e && e.message}`);
          }
        }
      }
    }
    assert.ok(calls > 3000, `chỉ gọi ${calls} lần`);
    assert.deepEqual(failures.slice(0, 20), [], `${failures.length} lần ném lỗi`);
  });

  it("hàm làm sạch / tách dữ liệu Cloud trả về đúng kiểu với ngày hỏng", async () => {
    const core = await import(pathToFileURL(path.join(PURE_DIR, "sync-core.js")).href);
    const proj = await import(pathToFileURL(path.join(PURE_DIR, "sync-slot-projection.js")).href);
    const merge = await import(pathToFileURL(path.join(PURE_DIR, "sync-merge.js")).href);
    const slices = await import(pathToFileURL(path.join(PURE_DIR, "sync-merge-slices.js")).href);
    const bad = corruptDay();
    const cloudDay = core.extractDayForCloud(bad);
    assert.equal(typeof cloudDay, "object");
    assert.doesNotThrow(() => JSON.stringify(cloudDay));
    const pub = core.extractDayPublicForCloud(bad);
    assert.equal(typeof pub, "object");
    for (let s = 0; s < 9; s++) {
      const slice = proj.extractStaffSlotSlice(bad, s);
      assert.ok(slice === null || typeof slice === "object");
      const scrubbed = proj.scrubDayForStaffRole(bad, s);
      assert.ok(scrubbed && typeof scrubbed === "object");
    }
    const m = merge.mergeDayThreeWay(bad, corruptDay(), { vals: { erp: [1] } }, false, null);
    assert.ok(m && typeof m.merged === "object");
    const ms = merge.mergeDayThreeWay(null, bad, corruptDay(), true, 2);
    assert.ok(ms && typeof ms.merged === "object");
    const sh = slices.mergeSharedDaySliceThreeWay(bad, corruptDay(), null, true, [0, 1]);
    assert.ok(sh === null || typeof sh === "object");
    const st = slices.mergeStaffSlotSliceThreeWay(bad, null, corruptDay(), 3, [null], { items: "x" });
    assert.ok(st === null || typeof st === "object");
    const mm = slices.mergeMonthMetaThreeWay({ staff: "x" }, { staff: [null] }, { staff: [{ name: 5 }], cfg: null });
    assert.ok(mm && typeof mm === "object");
    // Gộp 3 chiều mọi tổ hợp bản gốc / máy này / Cloud giữa ngày trống, ngày chuẩn, ngày gần đúng và ngày hỏng.
    const ds = await import(pathToFileURL(path.join(PURE_DIR, "data-sanitize.js")).href);
    const empty = ds.createEmptyDay();
    const filled = ds.createEmptyDay();
    for (const k of Object.keys(filled.vals || {})) if (Array.isArray(filled.vals[k])) filled.vals[k] = filled.vals[k].map((_, i) => (i + 1) * 1000);
    filled.staffNotes = ["a", "b"];
    filled.note = "ghi chú QL";
    const near = GARBAGE[GARBAGE.length - 3];
    const variants = [null, empty, filled, near, corruptDay()];
    let combos = 0;
    for (const b0 of variants) for (const l0 of variants) for (const r0 of variants) {
      for (const [staffOnly, slot] of [[false, null], [true, 0], [true, 1]]) {
        const clone = (x) => (x ? JSON.parse(JSON.stringify(x)) : x);
        const out = merge.mergeDayThreeWay(clone(b0), clone(l0), clone(r0), staffOnly, slot);
        assert.ok(out && out.merged && typeof out.merged === "object");
        const sl = slices.mergeStaffSlotSliceThreeWay(proj.extractStaffSlotSlice(clone(b0), slot || 0), proj.extractStaffSlotSlice(clone(l0), slot || 0), proj.extractStaffSlotSlice(clone(r0), slot || 0), slot || 0, null, null);
        assert.ok(sl === null || typeof sl === "object");
        const shd = slices.mergeSharedDaySliceThreeWay(proj.extractSharedDaySlice(clone(b0)), proj.extractSharedDaySlice(clone(l0)), proj.extractSharedDaySlice(clone(r0)), staffOnly, slot === null ? null : [slot]);
        assert.ok(shd === null || typeof shd === "object");
        combos++;
      }
    }
    assert.equal(combos, 375);
  });
});

// Cloudflare Worker: hàm đồng bộ (không gọi mạng) dựng tin nhắn / khóa sao lưu / đọc lệnh Telegram từ dữ liệu RTDB.
// REQUIRED_OBJ: luôn được gọi với 1 object (VD giờ VN, cấu hình kênh) — chỉ kiểm dữ liệu hỏng BÊN TRONG object đó.
// WORKER_INTERNAL: nhận dữ liệu Worker đã tự dựng (loadMonthData, groupClientErrorsForDigest...), được phép ném lỗi.
const WORKER_REQUIRED_OBJ = new Set([
  "backupDateKeyFor", "backupKeyFor", "backupKeysToPrune", "backupManifestKeyFor", "backupMonthKeyFor", "backupPrefixFor",
  "buildBackupDrillText", "buildCronShift1Text", "buildHd098Text", "buildQuotaWarnText", "buildStaffDayText", "buildZaloPayloads",
  "parseDayArg", "parseMonthArg"
]);
const WORKER_INTERNAL = new Set([
  "buildClientErrorDigestText", "buildMonthDiffText", "buildMonthTotalText", "buildTgDayPicker", "buildTgHd098DayPicker", "buildWeeklyReportText"
]);

describe("V21.2 Độ bền Cloudflare Worker trước dữ liệu RTDB hỏng", () => {
  it("hàm dựng tin nhắn / khóa / đọc lệnh không ném lỗi với dữ liệu hỏng", async () => {
    const gw = await import(pathToFileURL(path.resolve(__dirname, "../worker/src/index.js")).href);
    const origFetch = globalThis.fetch;
    globalThis.fetch = async () => { throw new Error("không được gọi mạng trong bài này"); };
    try {
      const VN_BAD = { year: "x", month: null, day: -1, hour: NaN, minute: "a", weekday: 9 };
      const G = [undefined, null, 0, -1, NaN, "", "abc", [], {}, [null, {}, "x", 1], { a: null, b: [1], items: "x" }, true, VN_BAD, corruptDay()];
      const KEYS = ["storeName", "storeId", "dateStr", "timeStr", "dayObj", "monthStaff", "entries", "fromStr", "toStr", "vn", "eodTimeStr",
        "months", "days", "staff", "text", "items", "mk", "day", "month", "year", "slot", "slots", "name", "r", "results", "quota", "level",
        "list", "cfg", "pubCfg", "secCfg"];
      const failures = [];
      let tested = 0;
      for (const [name, fn] of Object.entries(gw)) {
        if (typeof fn !== "function" || fn.constructor.name === "AsyncFunction" || WORKER_INTERNAL.has(name)) continue;
        tested++;
        const arity = Math.max(1, Math.min(fn.length, 7));
        for (const g of G) {
          const calls = [];
          const topOk = !(WORKER_REQUIRED_OBJ.has(name) && (g === undefined || g === null || typeof g !== "object"));
          for (let pos = -1; pos < arity; pos++) {
            if (!topOk) continue;
            calls.push(Array.from({ length: arity }, (_, i) => (pos === -1 || i === pos ? g : VN_BAD)));
          }
          const opts = Object.fromEntries(KEYS.map((k) => [k, g]));
          calls.push(Array.from({ length: arity }, () => opts));
          for (const args of calls) {
            try {
              const r = fn(...args);
              if (r && typeof r.then === "function") r.catch(() => {});
            } catch (e) {
              failures.push(`${name}: ${e && e.message}`);
            }
          }
        }
      }
      assert.ok(tested >= 35, `chỉ kiểm ${tested} hàm`);
      assert.deepEqual(Array.from(new Set(failures)).slice(0, 15), []);
    } finally {
      globalThis.fetch = origFetch;
    }
  });
});

// Ngày đầy đủ như thật: 3 NV (1 người thay ca bằng dayStaffOverrides), ca 1 / ca 2, đã chốt có lệch, chưa chốt, ghi chú.
function richDay(ds) {
  const d = ds.createEmptyDay();
  d.vals.erp[0] = 1500000; d.vals.erp[1] = 800000; d.vals.dv098[2] = 300000; d.vals.dv098[0] = 200000;
  d.staffShifts = ["ca1", "ca1", "ca2", "ca1"];
  d.staffDenoms[0] = [3, 1, 0, 0, 0, 0, 0, 0, 0];
  d.staffDenoms[3] = [0, 0, 1, 0, 0, 0, 0, 0, 0];
  d.staffNotes = ["Khách trả thiếu 10k", "", "Ca tối ổn", ""];
  d.staffConfirms = [{ ts: 1700000000000, time: "15:55", nop: 1700000, diff: -10000, reason: "Khách nợ lẻ" }, null, { ts: 1700000500000, time: "22:05", nop: 300000, diff: 0 }, null];
  d.dayStaffOverrides = { 1: { name: "Hà (thay ca)" } };
  d.calcLog = { "erp-0": [{ time: "10:00", expr: "1000000+500000", result: 1500000 }], "erp-1": [{ time: "11:00", expr: "800000", result: 800000 }], "junk": 5 };
  d.bccsCcqItems = [{ id: "q1", status: "applied", assignedStaffIdx: 0, amount: 50000 }, { id: "q2", status: "skipped", amount: 20000 }];
  d.cardItems = [{ id: "c1", key: "vnpay", staffIdx: 0, amount: 500000 }, { id: "c2", key: "payoo", staffIdx: 1, amount: 100000 }];
  d.cardClaims = [["c1"], ["c2"]];
  d.dayLog = Array.from({ length: 14 }, (_, i) => ({ at: i, msg: `log ${i}` }));
  return d;
}

describe("V21.2 Tin Cron và lát NV với ngày đầy đủ", () => {
  it("tổng kết ca 1, báo cáo tuần và danh sách NV chưa chốt đọc đúng ngày đầy đủ", async () => {
    const ds = await import(pathToFileURL(path.join(PURE_DIR, "data-sanitize.js")).href);
    const gw = await import(pathToFileURL(path.resolve(__dirname, "../worker/src/index.js")).href);
    const staff = [{ name: "Trang" }, { name: "Lan" }, "Minh", { name: "" }];
    const d = richDay(ds);
    const shift1 = gw.buildCronShift1Text({ storeId: "hni23", storeName: "HNI23", dateStr: "08/12/2026", timeStr: "16:00", dayObj: d, monthStaff: staff, eodTimeStr: "22:30" });
    assert.ok(shift1.includes("TỔNG KẾT CA 1 (16:00) — HNI23"));
    assert.ok(shift1.includes("Trang 15:55"));
    assert.ok(shift1.includes("Hà (thay ca) ⏳ chưa chốt"));
    assert.ok(shift1.includes("NV 4 ⏳ chưa chốt"), "NV không tên nhưng có tiền đã đếm vẫn được liệt kê");
    assert.ok(shift1.includes("Khách trả thiếu 10k"));
    assert.ok(shift1.includes("Tổng kết cuối ngày lúc 22:30."));
    assert.ok(!shift1.includes("Minh"), "NV ca 2 không vào tổng kết ca 1");
    const locked = gw.buildCronShift1Text({ storeId: "hni23", dateStr: "08/12/2026", dayObj: { ...d, locked: true, staffShifts: [] }, monthStaff: staff });
    assert.ok(locked.includes("Đã khóa sổ") && locked.includes("chưa có nhân viên nào chọn Ca 1"));
    assert.ok(locked.includes("TỔNG KẾT CA 1 (16:00) — hni23"));

    const week = gw.buildWeeklyReportText({ storeName: "HNI23", fromStr: "01/12", toStr: "07/12/2026", entries: [
      { dateStr: "01/12", dayObj: d, monthStaff: staff },
      { dateStr: "02/12", dayObj: { ...d, staffConfirms: [{ ts: 1, diff: 5000 }] }, monthStaff: staff },
      { dateStr: "03/12", dayObj: null, monthStaff: null }
    ] });
    assert.ok(week.includes("BÁO CÁO TUẦN 01/12 – 07/12/2026 — HNI23"));
    assert.ok(week.includes("Tổng lệch"));
    assert.ok(week.includes("chưa xác nhận chốt tiền"));
    assert.ok(week.includes("Trang"));
    const emptyWeek = gw.buildWeeklyReportText({ storeName: "HNI23", fromStr: "01/12", toStr: "07/12", entries: [] });
    assert.ok(emptyWeek.includes("Không có số liệu chốt tiền trong tuần."));

    const pending = gw.listPendingStaff(d, staff);
    assert.ok(Array.isArray(pending) && pending.some((p) => /Hà/.test(p.name)));
  });

  it("tách lát NV giữ calcLog / CCQ / thẻ đúng ô và ghép lại đúng, bỏ qua lát cũ / ngày khóa / payload hỏng", async () => {
    const ds = await import(pathToFileURL(path.join(PURE_DIR, "data-sanitize.js")).href);
    const proj = await import(pathToFileURL(path.join(PURE_DIR, "sync-slot-projection.js")).href);
    const d = richDay(ds);
    const s0 = proj.extractStaffSlotSlice(d, 0);
    assert.equal(s0.slot, 0);
    assert.equal(s0.vals.erp, 1500000);
    assert.deepEqual(Object.keys(s0.calcLog), ["erp-0"]);
    assert.deepEqual(s0.ccqApplied, [{ id: "q1", amount: 50000 }]);
    assert.equal(s0.staffShift, "ca1");
    assert.deepEqual(s0.cardItems.map((x) => x.id), ["c1"]);
    assert.equal(s0.dayLog.length, 10);
    assert.equal(proj.extractStaffSlotSlice(d, 9), null);
    assert.equal(proj.extractStaffSlotSlice(null, 0) === null || typeof proj.extractStaffSlotSlice(null, 0) === "object", true);

    const base = JSON.parse(JSON.stringify(d));
    const slice = { ...s0, vals: { erp: 1600000, dv098: 200000 }, staffDenoms: [4, 0, 0, 0, 0, 0, 0, 0, 0], staffNote: "Sửa lại", staffShift: "ca2",
      calcLog: { "erp-0": [{ time: "12:00", expr: "1600000", result: 1600000 }], "erp-3": [{ expr: "x" }], "bad": [] },
      ccqApplied: [{ id: "q2", amount: 20000 }, { id: "q1", amount: 50000 }] };
    const ov = proj.applyStaffSlotOverlayToDay(base, 0, { payload: JSON.stringify(slice), updatedAt: 5000 });
    assert.equal(ov.applied, true);
    assert.equal(ov.day.vals.erp[0], 1600000);
    assert.equal(ov.day.staffNotes[0], "Sửa lại");
    assert.equal(ov.day.staffShifts[0], "ca2");
    assert.equal(ov.ccqAdjusted, true, "khoản CCQ đã bỏ qua mà NV vẫn cộng thì trừ lại");
    assert.equal(ov.day.calcLog["erp-0"][0].result, 1600000);
    assert.equal(ov.day.calcLog["erp-3"], undefined);
    assert.equal(ov.day.splitBM, null);

    const stale = proj.applyStaffSlotOverlayToDay({ ...base, slotMergedAt: { 0: 9000 } }, 0, { payload: JSON.stringify(slice), updatedAt: 5000 });
    assert.equal(stale.applied, false);
    assert.equal(proj.applyStaffSlotOverlayToDay({ ...base, locked: true }, 0, { payload: JSON.stringify(slice), updatedAt: 5000 }).applied, false);
    assert.equal(proj.applyStaffSlotOverlayToDay(base, 0, { payload: "{hỏng", updatedAt: 5000 }).applied, false);
    assert.equal(proj.applyStaffSlotOverlayToDay(base, 0, { payload: "5", updatedAt: 5000 }).applied, false);
    assert.equal(proj.applyStaffSlotOverlayToDay(base, 12, { payload: "{}", updatedAt: 5000 }).applied, false);
    const single = proj.buildDayWithSingleSlotSlice(0, slice);
    assert.equal(single.vals.erp[0], 1600000);
    assert.equal(proj.buildDayWithSingleSlotSlice("x", slice).vals.erp[0], 0);

    const scrub = proj.scrubDayForStaffRole(d, 1);
    assert.equal(scrub.vals.erp[0], 0, "NV ô 2 không thấy số của ô 1");
    assert.equal(scrub.vals.erp[1], 800000);
    assert.equal(proj.hasStaffSlotContent(d, 0), true);
    assert.equal(proj.hasStaffSlotContent(ds.createEmptyDay(), 0), false);
    const norm = proj.normalizeStaffSlotOwnedFields(s0, 0);
    assert.equal(proj.isSameStaffSlotOwnedFields(norm, proj.normalizeStaffSlotOwnedFields(JSON.parse(JSON.stringify(s0)), 0), 0), true);
    assert.equal(proj.isSameStaffSlotOwnedFields(norm, proj.normalizeStaffSlotOwnedFields({ ...s0, staffNote: "khác" }, 0), 0), false);
  });
});

describe("V21.2 Gộp 3 chiều lát dùng chung: báo cáo đẩy lên và khoản CCQ", () => {
  const SR = (t, at) => ({ text: `BC ${t} ${at}`, fileName: `${t}.xlsx`, uploadedAt: at });
  it("báo cáo mới hơn thắng, QL xóa báo cáo thì xóa trên Cloud, NV không xóa được", async () => {
    const slices = await import(pathToFileURL(path.join(PURE_DIR, "sync-merge-slices.js")).href);
    const base = { sharedReports: { erp: SR("erp", 100), card: SR("card", 100) } };
    const local = { sharedReports: { erp: SR("erp", 300) } }; // máy này nạp ERP mới, xóa báo cáo thẻ
    const remote = { sharedReports: { erp: SR("erp", 200), card: SR("card", 100) } };
    const mgr = slices.mergeSharedDaySliceThreeWay(base, local, remote, false, null);
    assert.equal(mgr.anyChanged, true);
    assert.equal(mgr.merged.sharedReports.erp.uploadedAt, 300);
    assert.equal(mgr.merged.sharedReports.card, undefined, "QL xóa báo cáo thẻ");
    const staff = slices.mergeSharedDaySliceThreeWay(base, local, remote, true, [0]);
    assert.equal(staff.merged.sharedReports.erp.uploadedAt, 300);
    assert.equal(staff.merged.sharedReports.card.uploadedAt, 100, "NV không xóa được báo cáo của người khác");
    const older = slices.mergeSharedDaySliceThreeWay(base, { sharedReports: { erp: SR("erp", 150), card: SR("card", 100) } }, remote, false, null);
    assert.equal(older.merged.sharedReports.erp.uploadedAt, 200, "bản Cloud mới hơn giữ nguyên");
  });

  it("khoản CCQ: NV không giành khoản người khác đã nhận, QL gán lại được, khoản mới được thêm", async () => {
    const slices = await import(pathToFileURL(path.join(PURE_DIR, "sync-merge-slices.js")).href);
    const it0 = (id, status, idx, amount = 50000) => ({ id, status, assignedStaffIdx: idx, amount });
    const base = { bccsCcqItems: [it0("q1", "pending", -1), it0("q2", "applied", 1), it0("q3", "pending", -1)] };
    const remote = { bccsCcqItems: [it0("q1", "applied", 2), it0("q2", "applied", 1), it0("q3", "skipped", -1)] };
    const local = { bccsCcqItems: [it0("q1", "applied", 0), it0("q2", "pending", -1), it0("q3", "applied", 0), it0("q9", "applied", 0), it0("q8", "applied", 4)] };
    const st = slices.mergeSharedDaySliceThreeWay(base, local, remote, true, [0, 1]);
    const byId = Object.fromEntries(st.merged.bccsCcqItems.map((x) => [x.id, x]));
    assert.equal(byId.q1.assignedStaffIdx, 2, "khoản NV khác đã nhận giữ nguyên");
    assert.equal(byId.q2.status, "pending", "NV tự bỏ khoản của chính mình");
    assert.equal(byId.q3.status, "skipped", "QL đã bỏ qua thì giữ");
    assert.ok(byId.q9, "khoản mới của ô được phép thì thêm");
    assert.equal(byId.q8, undefined, "khoản mới gán ô không được phép thì bỏ");
    assert.deepEqual(st.rejectedCcqClaims.map((x) => x.id).sort(), ["q1", "q3"]);
    const mg = slices.mergeSharedDaySliceThreeWay(base, local, remote, false, null);
    const mById = Object.fromEntries(mg.merged.bccsCcqItems.map((x) => [x.id, x]));
    assert.equal(mById.q1.assignedStaffIdx, 0, "QL gán lại được");
    assert.ok(mById.q8);
    const same = slices.mergeSharedDaySliceThreeWay(base, { bccsCcqItems: [it0("q1", "applied", 2), it0("q2", "applied", 1), it0("q3", "pending", -1)] }, remote, true, [2]);
    assert.equal(same.merged.bccsCcqItems.find((x) => x.id === "q1").assignedStaffIdx, 2);
  });

  it("thông tin tháng: gộp từng ô nhân sự, xóa mã ERP thì bỏ mã băm", async () => {
    const slices = await import(pathToFileURL(path.join(PURE_DIR, "sync-merge-slices.js")).href);
    const base = { staff: [{ name: "Trang", erpCode: "123456", fullName: "Nguyễn Trang" }, { name: "Lan", erpCode: "" }], prevERP: 0, holidays: [] };
    const local = { staff: [{ name: "Trang", erpCode: "", fullName: "" }, { name: "Lan", erpCode: "654321" }], prevERP: 500000, holidays: [3] };
    const remote = { staff: [{ name: "Trang B", erpCode: "123456", fullName: "Nguyễn Trang" }], prevERP: 0, holidays: [], backedUpAt: 9 };
    const m = slices.mergeMonthMetaThreeWay(base, local, remote);
    assert.equal(m.prevERP, 500000);
    assert.deepEqual(m.holidays, [3]);
    assert.equal(m.backedUpAt, 9);
    assert.equal(m.staff[0].name, "Trang B", "máy này không sửa tên thì giữ bản Cloud");
    assert.equal(m.staff[0].erpCode, "");
    assert.equal(m.staff[0].fullName, undefined);
    assert.equal(m.staff[0].erpHashes, undefined, "xóa mã ERP thì bỏ mã băm cũ");
    assert.equal(m.staff[1].erpCode, "654321");
    assert.ok(Array.isArray(m.staff[1].erpHashes) && m.staff[1].erpHashes.length > 0);
  });
});

describe("V21.3 Thống kê App Check của Gateway (để biết khi nào bật bắt buộc)", () => {
  const crypto = require("node:crypto");
  const { privateKey } = crypto.generateKeyPairSync("rsa", { modulusLength: 2048, privateKeyEncoding: { type: "pkcs8", format: "pem" }, publicKeyEncoding: { type: "spki", format: "pem" } });
  const env = { FIREBASE_PROJECT_ID: "p", FIREBASE_DB_URL: "https://p-default-rtdb.firebaseio.com", FIREBASE_CLIENT_EMAIL: "sa@p.iam.gserviceaccount.com", FIREBASE_PRIVATE_KEY: privateKey };
  // RTDB giả tối giản: GET (kèm shallow, ETag), PUT có If-Match, DELETE.
  function rtdbMock(db) {
    let n = 0;
    const get = (parts) => parts.reduce((c, p) => (c && typeof c === "object" ? c[p] : undefined), db);
    const fetch = async (urlRaw, opts = {}) => {
      const u = new URL(String(urlRaw));
      if (u.origin === "https://oauth2.googleapis.com") return new Response(JSON.stringify({ access_token: "t", expires_in: 3600 }), { status: 200 });
      const parts = u.pathname.replace(/\.json$/, "").split("/").filter(Boolean);
      const method = (opts.method || "GET").toUpperCase();
      const cur = get(parts);
      const etag = `e${JSON.stringify(cur === undefined ? null : cur).length}_${n}`;
      if (method === "GET") {
        const val = u.searchParams.get("shallow") && cur && typeof cur === "object" ? Object.fromEntries(Object.keys(cur).map((k) => [k, true])) : (cur === undefined ? null : cur);
        return new Response(JSON.stringify(val), { status: 200, headers: { ETag: etag } });
      }
      const parent = parts.slice(0, -1).reduce((c, p) => (c[p] = c[p] && typeof c[p] === "object" ? c[p] : {}), db);
      if (method === "PUT") {
        if (opts.headers && opts.headers["If-Match"] && opts.headers["If-Match"] !== etag) return new Response(JSON.stringify({ error: "etag" }), { status: 412 });
        parent[parts[parts.length - 1]] = JSON.parse(opts.body); n++;
        return new Response(opts.body, { status: 200, headers: { ETag: `new${n}` } });
      }
      if (method === "DELETE") { delete parent[parts[parts.length - 1]]; n++; return new Response("null", { status: 200 }); }
      return new Response("{}", { status: 400 });
    };
    return { fetch, db };
  }

  it("phân loại kết quả, cộng dồn theo ngày giờ VN, giữ 14 ngày và đánh giá sẵn sàng", async () => {
    const st = await import(pathToFileURL(path.resolve(__dirname, "../worker/src/14-appcheck-stats.js")).href);
    assert.equal(st.classifyAppCheckResult({ ok: true }), "valid");
    assert.equal(st.classifyAppCheckResult({ ok: true, skipped: true }), "missing");
    assert.equal(st.classifyAppCheckResult({ ok: false }), "invalid");
    assert.equal(st.classifyAppCheckResult(null), "invalid");
    const now = Date.parse("2026-12-20T23:30:00+07:00");
    assert.equal(st.vnDateKey(now), "2026-12-20");
    assert.equal(st.vnDateKey(Date.parse("2026-12-20T17:30:00Z")), "2026-12-21", "00:30 giờ VN đã sang ngày mới");

    const old = {};
    for (let k = 1; k <= 15; k++) old[st.vnDateKey(now - k * 86400000)] = { valid: 1, missing: 0, invalid: 0 };
    const mock = rtdbMock({ gatewayStats: { appCheck: old } });
    const deps = { fetch: mock.fetch, now: () => now };
    assert.equal(await st.recordAppCheckOutcome(env, "valid", deps), true);
    assert.equal(await st.recordAppCheckOutcome(env, "valid", deps), true);
    assert.equal(await st.recordAppCheckOutcome(env, "missing", deps), true);
    assert.equal(await st.recordAppCheckOutcome(env, "invalid", deps), true);
    const days = mock.db.gatewayStats.appCheck;
    assert.deepEqual(days["2026-12-20"], { valid: 2, missing: 1, invalid: 1 });
    assert.equal(Object.keys(days).length, 14, "chỉ giữ 14 ngày gần nhất");
    let reads = 0;
    const counting = { now: deps.now, fetch: (u, o) => { if (String(u).includes("shallow=true")) reads++; return mock.fetch(u, o); } };
    await st.recordAppCheckOutcome(env, "valid", counting);
    assert.equal(reads, 0, "V28.1: đã dọn hôm nay thì không đọc lại danh sách ngày");
    await st.recordAppCheckOutcome(env, "valid", { ...counting, now: () => now + 86400000 });
    assert.equal(reads, 1, "sang ngày mới dọn 1 lần");
    delete days["2026-12-21"];
    days["2026-12-20"].valid = 2;
    assert.equal(await st.recordAppCheckOutcome({}, "valid", deps), false, "thiếu Service Account thì bỏ qua");
    assert.equal(await st.recordAppCheckOutcome(env, "valid", { fetch: async () => { throw new Error("mạng"); }, now: () => now }), false);

    const sum = st.summarizeAppCheckStats(days, now);
    assert.equal(sum.total, 4 + 6);
    assert.equal(sum.valid, 2 + 6);
    assert.equal(sum.readyForStrict, false, "chưa đủ 20 yêu cầu");
    const many = { [st.vnDateKey(now)]: { valid: 200, missing: 1, invalid: 0 }, x: null };
    assert.equal(st.summarizeAppCheckStats(many, now).readyForStrict, true);
    assert.equal(st.summarizeAppCheckStats({ [st.vnDateKey(now)]: { valid: 90, missing: 10 } }, now).readyForStrict, false);
    assert.equal(st.summarizeAppCheckStats(null, now).total, 0);
    assert.equal(st.summarizeAppCheckStats(null, now).validPct, 0);

    const summary = await st.loadAppCheckSummary(env, deps);
    assert.equal(summary.total, 10);
    assert.equal(await st.loadAppCheckSummary({}, deps), null);
    assert.equal(await st.loadAppCheckSummary(env, { fetch: async () => { throw new Error("x"); }, now: () => now }), null);
  });

  it("/api/health?appcheck=1 trả thống kê và chế độ; yêu cầu được bảo vệ được đếm", async () => {
    const gw = await import(pathToFileURL(path.resolve(__dirname, "../worker/src/index.js")).href);
    const now = Date.parse("2026-12-20T10:00:00+07:00");
    const mock = rtdbMock({ gatewayStats: { appCheck: { "2026-12-20": { valid: 30, missing: 0, invalid: 0 } } } });
    const deps = { fetch: mock.fetch, now: () => now };
    const softEnv = { ...env, FIREBASE_PROJECT_NUMBER: "123456", APP_CHECK_ENFORCE: "soft" };
    const r = await gw.handleGatewayRequest(new Request("https://gw.example/api/health?appcheck=1"), softEnv, null, deps);
    const j = await r.json();
    assert.equal(j.appCheckMode, "soft");
    assert.equal(j.appCheckStats.readyForStrict, true);
    const plain = await (await gw.handleGatewayRequest(new Request("https://gw.example/api/health"), softEnv, null, deps)).json();
    assert.equal(plain.appCheckStats, undefined);
    const off = await (await gw.handleGatewayRequest(new Request("https://gw.example/api/health?appcheck=1"), env, null, deps)).json();
    assert.equal(off.appCheckMode, "off");
    // Yêu cầu không kèm mã App Check ở chế độ mềm: vẫn phục vụ, được đếm là "missing".
    const waited = [];
    await gw.handleGatewayRequest(new Request("https://gw.example/api/notify", { method: "POST", body: "{}" }), softEnv, { waitUntil: (p) => waited.push(p) }, deps);
    await Promise.all(waited);
    assert.equal(mock.db.gatewayStats.appCheck["2026-12-20"].missing, 1);
  });
});
