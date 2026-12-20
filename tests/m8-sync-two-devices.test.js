// V21.4: Mô phỏng 2 máy cùng sửa một ngày rồi đồng bộ qua Cloud (gộp 3 chiều mergeDayThreeWay).
// Kiểm tra bằng dữ liệu NGẪU NHIÊN có hạt giống cố định (chạy lại cho cùng kết quả), mỗi tính chất 300 lượt:
//   1. Hai máy sửa các ô KHÁC nhau → sau đồng bộ, Cloud giữ đủ thay đổi của cả hai, bất kể máy nào đẩy trước.
//   2. Máy không sửa gì → gộp không làm đổi dữ liệu trên Cloud.
//   3. Gộp lại lần nữa với chính kết quả (đẩy trùng) → không đổi (lũy đẳng).
//   4. Tài khoản Nhân viên chỉ ghi được ô của mình: sửa ô NV khác trên máy NV không lọt lên Cloud.
//   5. Ghi chú NV: máy sửa ghi chú ô khác nhau → giữ cả hai.
"use strict";
const { describe, it, before } = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");
const { pathToFileURL } = require("node:url");

const PURE_DIR = path.resolve(__dirname, "../src/js/modules/pure");
const RUNS = 300;

/** Bộ sinh số giả ngẫu nhiên có hạt giống (mulberry32) — chạy lại ra đúng chuỗi số cũ. */
function rng(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6D2B79F5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const pick = (r, n) => Math.floor(r() * n);
const clone = (o) => JSON.parse(JSON.stringify(o));

let ds, merge;
let ROW_KEYS = [];
before(async () => {
  ds = await import(pathToFileURL(path.join(PURE_DIR, "data-sanitize.js")).href);
  merge = await import(pathToFileURL(path.join(PURE_DIR, "sync-merge.js")).href);
  ROW_KEYS = Object.keys(ds.createEmptyDay().vals);
  assert.ok(ROW_KEYS.length >= 2, "ngày trống phải có các hạng mục tiền");
});

/** Ngày gốc ngẫu nhiên: vài ô tiền đã có số. */
function randomBase(r) {
  const d = ds.createEmptyDay();
  for (let i = 0; i < 6; i++) d.vals[ROW_KEYS[pick(r, ROW_KEYS.length)]][pick(r, 9)] = (1 + pick(r, 50)) * 10000;
  return d;
}

/** Chọn k ô (hạng mục, NV) khác nhau; chia cho 2 máy không trùng ô. */
function disjointCells(r, k) {
  const all = [];
  for (const key of ROW_KEYS) for (let s = 0; s < 9; s++) all.push([key, s]);
  for (let i = all.length - 1; i > 0; i--) { const j = pick(r, i + 1); [all[i], all[j]] = [all[j], all[i]]; }
  return [all.slice(0, k), all.slice(k, 2 * k)];
}

function edit(day, cells, r) {
  const out = clone(day);
  /** @type {Record<string, number>} */
  const want = {};
  for (const [key, s] of cells) {
    let v = (1 + pick(r, 900)) * 1000;
    if (v === out.vals[key][s]) v += 1000;
    out.vals[key][s] = v;
    want[`${key}#${s}`] = v;
  }
  return { day: out, want };
}

const valOf = (day, k) => { const [key, s] = k.split("#"); return Number(day.vals[key][Number(s)]) || 0; };

/** Máy đẩy thay đổi: gộp (gốc, máy, Cloud) → Cloud mới. */
const push = (base, local, cloud, staff = false, slot = -1) => merge.mergeDayThreeWay(base, local, cloud, staff, slot).merged;

describe("V21.4 Đồng bộ 2 máy — dữ liệu ngẫu nhiên", () => {
  it("1. hai máy sửa ô khác nhau: Cloud giữ đủ cả hai, thứ tự đẩy không quan trọng", () => {
    const r = rng(20261220);
    for (let run = 0; run < RUNS; run++) {
      const base = randomBase(r);
      const [cellsA, cellsB] = disjointCells(r, 1 + pick(r, 4));
      const A = edit(base, cellsA, r), B = edit(base, cellsB, r);
      const cloudAB = push(base, B.day, push(base, A.day, clone(base)));
      const cloudBA = push(base, A.day, push(base, B.day, clone(base)));
      for (const [k, v] of Object.entries({ ...A.want, ...B.want })) {
        assert.equal(valOf(cloudAB, k), v, `lượt ${run}: A→B mất ô ${k}`);
        assert.equal(valOf(cloudBA, k), v, `lượt ${run}: B→A mất ô ${k}`);
      }
      assert.deepEqual(cloudAB.vals, cloudBA.vals, `lượt ${run}: kết quả phụ thuộc thứ tự đẩy`);
    }
  });

  it("2. máy không sửa gì: gộp không làm đổi ô tiền trên Cloud", () => {
    const r = rng(7);
    for (let run = 0; run < RUNS; run++) {
      const base = randomBase(r);
      const [cells] = disjointCells(r, 1 + pick(r, 5));
      const cloud = edit(base, cells, r).day; // máy khác đã sửa trên Cloud
      const res = merge.mergeDayThreeWay(base, clone(base), cloud, false, -1);
      for (const key of ROW_KEYS) for (let s = 0; s < 9; s++) {
        assert.equal(Number(res.merged.vals[key][s]) || 0, Number(cloud.vals[key][s]) || 0, `lượt ${run}: ô ${key}#${s} bị đổi`);
      }
      assert.equal(res.anyLocalDiffApplied, false, `lượt ${run}: báo có thay đổi dù máy không sửa`);
    }
  });

  it("3. đẩy trùng lần hai không đổi kết quả (lũy đẳng)", () => {
    const r = rng(99);
    for (let run = 0; run < RUNS; run++) {
      const base = randomBase(r);
      const [cellsA, cellsB] = disjointCells(r, 1 + pick(r, 3));
      const A = edit(base, cellsA, r);
      const cloud = edit(base, cellsB, r).day;
      const once = push(base, A.day, cloud);
      const twice = push(base, A.day, once);
      assert.deepEqual(twice.vals, once.vals, `lượt ${run}: đẩy lần hai làm đổi dữ liệu`);
    }
  });

  it("4. máy Nhân viên chỉ ghi được ô của mình", () => {
    const r = rng(4242);
    for (let run = 0; run < RUNS; run++) {
      const base = randomBase(r);
      const mySlot = pick(r, 9);
      const other = (mySlot + 1 + pick(r, 8)) % 9;
      const key = ROW_KEYS[pick(r, ROW_KEYS.length)];
      const local = clone(base);
      local.vals[key][mySlot] = (Number(base.vals[key][mySlot]) || 0) + 1000;
      local.vals[key][other] = (Number(base.vals[key][other]) || 0) + 7000;
      const out = push(base, local, clone(base), true, mySlot);
      assert.equal(valOf(out, `${key}#${mySlot}`), local.vals[key][mySlot], `lượt ${run}: ô của mình không được ghi`);
      assert.equal(valOf(out, `${key}#${other}`), Number(base.vals[key][other]) || 0, `lượt ${run}: ô NV khác bị ghi đè`);
    }
  });

  it("5. ghi chú NV ở ô khác nhau từ 2 máy: giữ cả hai", () => {
    const r = rng(555);
    for (let run = 0; run < RUNS; run++) {
      const base = ds.createEmptyDay();
      const a = pick(r, 9), b = (a + 1 + pick(r, 8)) % 9;
      const A = clone(base); A.staffNotes[a] = `ghi chú A ${run}`;
      const B = clone(base); B.staffNotes[b] = `ghi chú B ${run}`;
      const cloud = push(base, B, push(base, A, clone(base)));
      assert.equal(cloud.staffNotes[a], `ghi chú A ${run}`);
      assert.equal(cloud.staffNotes[b], `ghi chú B ${run}`);
    }
  });
});

describe("V21.4 core/diag.js — lỗi bỏ qua và localStorage an toàn", () => {
  const DIAG = path.resolve(__dirname, "../src/js/modules/core/diag.js");
  it("swallow gộp lỗi trùng, giới hạn số mục, không ném lỗi", async () => {
    const d = await import(pathToFileURL(DIAG).href);
    d.clearSwallowedErrors();
    d.swallow(new Error("hỏng"), "a:1");
    d.swallow(new Error("hỏng"), "a:1");
    d.swallow("chuỗi lỗi", "b:2");
    d.swallow(null, "");
    const list = d.getSwallowedErrors();
    assert.equal(list.length, 3);
    assert.equal(list[0].count, 2);
    assert.equal(list[1].msg, "chuỗi lỗi");
    assert.equal(list[2].where, "?");
    list[0].count = 99; // bản sao: sửa không ảnh hưởng bộ đệm
    assert.equal(d.getSwallowedErrors()[0].count, 2);
    for (let i = 0; i < d.SWALLOW_MAX + 10; i++) d.swallow(new Error("e" + i), "loop:" + i);
    assert.equal(d.getSwallowedErrors().length, d.SWALLOW_MAX);
    assert.doesNotThrow(() => d.swallow({ get message() { throw new Error("x"); } }, "bad"));
    d.clearSwallowedErrors();
  });

  it("lsGet/lsSet/lsRemove/lsKeys/lsSetStrict: chạy đúng, bộ nhớ hỏng thì không ném lỗi (trừ lsSetStrict)", async () => {
    const d = await import(pathToFileURL(DIAG).href);
    const saved = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
    try {
      const mem = new Map();
      const ok = { getItem: (k) => (mem.has(k) ? mem.get(k) : null), setItem: (k, v) => mem.set(k, String(v)), removeItem: (k) => mem.delete(k),
        get length() { return mem.size; }, key: (i) => [...mem.keys()][i] ?? null };
      Object.defineProperty(globalThis, "localStorage", { value: ok, configurable: true, writable: true });
      assert.equal(d.lsSet("a", "1"), true);
      d.lsSetStrict("b", "2");
      assert.equal(d.lsGet("a"), "1");
      assert.deepEqual(d.lsKeys().sort(), ["a", "b"]);
      assert.equal(d.lsRemove("a"), true);
      assert.equal(d.lsGet("a"), null);

      const boom = () => { throw new Error("QuotaExceededError"); };
      const bad = { getItem: boom, setItem: boom, removeItem: boom, get length() { return boom(); }, key: boom };
      Object.defineProperty(globalThis, "localStorage", { value: bad, configurable: true, writable: true });
      d.clearSwallowedErrors();
      assert.equal(d.lsGet("x"), null);
      assert.equal(d.lsSet("x", "1"), false);
      assert.equal(d.lsRemove("x"), false);
      assert.deepEqual(d.lsKeys(), []);
      assert.throws(() => d.lsSetStrict("x", "1"), /Quota/);
      assert.ok(d.getSwallowedErrors().some((e) => e.where === "lsSet:x"));

      Object.defineProperty(globalThis, "localStorage", { get() { throw new Error("SecurityError"); }, configurable: true });
      assert.equal(d.lsGet("x"), null);
      assert.equal(d.lsSet("x", "1"), false);
      assert.equal(d.lsRemove("x"), false);
      assert.deepEqual(d.lsKeys(), []);
      assert.throws(() => d.lsSetStrict("x", "1"), /localStorage/);
      d.clearSwallowedErrors();
    } finally {
      if (saved) Object.defineProperty(globalThis, "localStorage", saved); else delete globalThis.localStorage;
    }
  });
});
