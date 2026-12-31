// V29.4: mọi cộng trừ khoản CCQ đi qua pure/ccq-items.js. Ô DV 098 luôn = số gốc + tiền khoản đang nhận.
const { describe, it, before } = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");
const { pathToFileURL } = require("node:url");

let C;
before(async () => { C = await import(pathToFileURL(path.resolve(__dirname, "../src/js/modules/pure/ccq-items.js")).href); });

const item = (id, amount, slot = -1, status = slot >= 0 ? "applied" : "pending") => ({ id, label: "", amount, hintStaffIdx: -1, assignedStaffIdx: slot, status, applied: slot >= 0 });
const day = (dv, items) => ({ vals: { dv098: [...dv, ...Array(9 - dv.length).fill(0)] }, bccsCcqItems: items, splitBM: [1], splitDV: [1] });

describe("Khoản CCQ và ô DV 098", () => {
  it("nhận, chuyển người, bỏ nhận: tổng số gốc không đổi", () => {
    const it1 = item("a", 50000), d = day([100000, 20000], [it1]);
    assert.deepEqual(C.moveCcqItem(d, it1, 0), [0]);
    assert.equal(d.vals.dv098[0], 150000);
    assert.deepEqual(C.moveCcqItem(d, it1, 1), [0, 1]);
    assert.deepEqual(d.vals.dv098.slice(0, 2), [100000, 70000]);
    assert.deepEqual(C.moveCcqItem(d, it1, 1), []);
    assert.equal(d.vals.dv098[1], 70000);
    assert.deepEqual(C.moveCcqItem(d, it1, -1, "skipped"), [1]);
    assert.equal(d.vals.dv098[1], 20000);
    assert.deepEqual([it1.status, it1.applied, it1.assignedStaffIdx], ["skipped", false, -1]);
  });

  it("khoản đánh dấu đã cộng nhưng không có người nhận thì không trừ tiền của cột 1", () => {
    const bad = { ...item("a", 50000), status: "applied", assignedStaffIdx: null }, d = day([100000], [bad]);
    assert.equal(C.ccqSumOfSlot(d, 0), 0);
    C.moveCcqItem(d, bad, 2);
    assert.deepEqual(d.vals.dv098.slice(0, 3), [100000, 0, 50000]);
  });

  it("thay danh sách khoản: số gốc giữ nguyên, bản chia tờ cũ bị bỏ khi tiền đổi", () => {
    const d = day([150000, 0], [item("a", 50000, 0)]);
    assert.deepEqual(C.setCcqItemsKeepRaw(d, [item("a", 50000, 1)], C.ALL_STAFF_SLOTS), [0, 1]);
    assert.deepEqual(d.vals.dv098.slice(0, 2), [100000, 50000]);
    assert.equal(d.splitBM, null);
  });

  it("hoàn tác khi khoản đã sang người khác: chỉ trả số gốc, không lấy lại tiền khoản", () => {
    const restored = day([150000], [item("a", 50000, 0)]), cur = day([70000, 50000], [item("a", 50000, 1)]);
    C.restoreCcqOfSlot(cur, restored, 0);
    assert.deepEqual(cur.vals.dv098.slice(0, 2), [100000, 50000]);
    assert.equal(cur.bccsCcqItems[0].assignedStaffIdx, 1);
  });

  it("xóa số một nhân viên: khoản người đó nhận quay về chờ, khoản người khác giữ nguyên", () => {
    const d = day([0, 50000], [item("a", 30000, 0), item("b", 50000, 1)]);
    C.unassignCcqOfClearedSlot(d, 0);
    assert.deepEqual(d.bccsCcqItems.map((x) => x.status), ["pending", "applied"]);
  });
});
