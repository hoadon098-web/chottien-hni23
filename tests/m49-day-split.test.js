"use strict";
// V29.2: bản chia tờ của giấy nộp MB chỉ có một cửa ghi (src/js/modules/pure/day-split.js).
const test = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");
const { pathToFileURL } = require("node:url");

const load = () => import(pathToFileURL(path.join(__dirname, "../src/js/modules/pure/day-split.js")).href);
const BM = [1, 0, 0, 0, 0, 0, 0, 0, 0], DV = [0, 2, 0, 0, 0, 0, 0, 0, 0];

test("bỏ bản chia cũ thì bỏ cả hai phiếu", async () => {
  const { dropDaySplit } = await load();
  const d = { splitBM: [...BM], splitDV: [...DV] };
  dropDaySplit(d);
  assert.deepEqual(d, { splitBM: null, splitDV: null });
});

test("hoàn tác chép bản chia ra mảng mới, sửa sau đó không đổi bản lưu", async () => {
  const { restoreDaySplit } = await load();
  const luu = { splitBM: [...BM], splitDV: null }, d = { splitBM: null, splitDV: [...DV] };
  restoreDaySplit(d, luu);
  assert.deepEqual(d, { splitBM: BM, splitDV: null });
  d.splitBM[0] = 9;
  assert.deepEqual(luu.splitBM, BM);
});

test("gộp nhiều máy: số đổi thì bỏ bản chia, số không đổi thì giữ bản của máy kia", async () => {
  const { mergeDaySplit } = await load();
  const chay = (o) => {
    const m = { hasStrictStaffSlot: false, valsOrDenomsTouched: false, anyLocalDiffApplied: false, base: { splitBM: null, splitDV: null },
      local: { splitBM: null, splitDV: null }, remote: { splitBM: [...BM], splitDV: [...DV] }, merged: { splitBM: [...BM], splitDV: [...DV] }, ...o };
    mergeDaySplit(m);
    return m;
  };
  assert.deepEqual(chay({}).merged, { splitBM: BM, splitDV: DV });
  assert.deepEqual(chay({ valsOrDenomsTouched: true }).merged, { splitBM: null, splitDV: null });
  assert.deepEqual(chay({ hasStrictStaffSlot: true, valsOrDenomsTouched: true }).merged, { splitBM: null, splitDV: null });
  const moi = chay({ local: { splitBM: [...DV], splitDV: [...BM] } });
  assert.deepEqual(moi.merged, { splitBM: DV, splitDV: BM });
  assert.equal(moi.anyLocalDiffApplied, true);
});
