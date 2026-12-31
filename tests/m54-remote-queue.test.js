// V30.0: hàng chờ thay đổi Cloud tới trong lúc máy đang gửi (src/js/modules/cloud-sync/09b-remote-queue.js).
const { describe, it, before, beforeEach } = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");
const { pathToFileURL } = require("node:url");

const load = (f) => import(pathToFileURL(path.resolve(__dirname, "../src/js/modules", f)).href);
const mk = "2026-12";
let Q, S;
before(async () => { Q = await load("cloud-sync/09b-remote-queue.js"); S = await load("state/cloud-sync.js"); });
beforeEach(() => { Q.clearQueuedRemote(); S.cloudInFlightKeys.clear(); });

describe("Hàng chờ thay đổi Cloud", () => {
  it("chỉ xếp khi đang gửi đúng ngày hoặc đúng thông tin tháng đó", () => {
    assert.equal(Q.queueIfPushing({ kind: "day", mk, dk: "5", val: {} }), false);
    S.cloudInFlightKeys.add(`${mk}/day/5`);
    assert.equal(Q.queueIfPushing({ kind: "day", mk, dk: "5", val: {} }), true);
    assert.equal(Q.queueIfPushing({ kind: "day", mk, dk: "6", val: {} }), false);
    assert.equal(Q.queueIfPushing({ kind: "meta", mk, val: {} }), false);
    S.cloudInFlightKeys.add(`${mk}/meta`);
    assert.equal(Q.queueIfPushing({ kind: "metaRemoved", mk }), true);
    assert.deepEqual(Q.takeQueuedRemote().map((q) => q.kind), ["day", "metaRemoved"]);
    assert.deepEqual(Q.takeQueuedRemote(), []);
  });

  it("cùng nhánh thì bản sau thay bản trước, khác cột thì giữ cả hai", () => {
    S.cloudInFlightKeys.add(`${mk}/day/5`);
    Q.queueIfPushing({ kind: "dayPublic", mk, dk: "5", val: { payload: "1" } });
    Q.queueIfPushing({ kind: "dayPubRemoved", mk, dk: "5" });
    assert.equal(Q.isDayRemovalQueued(mk, "5"), true);
    for (const slot of [0, 1]) Q.queueIfPushing({ kind: "dayStaff", mk, dk: "5", slot, isPartial: true, val: {} });
    Q.queueIfPushing({ kind: "dayStaffSlotRemoved", mk, dk: "5", slot: 1 });
    Q.queueIfPushing({ kind: "daySlot", mk, dk: "5", slot: 0, val: {} });
    assert.deepEqual(Q.takeQueuedRemote().map((q) => `${q.kind}:${q.slot ?? ""}`), ["dayPubRemoved:", "dayStaff:0", "dayStaffSlotRemoved:1", "daySlot:0"]);
  });

  it("phần chung do Nhân viên ghi đang chờ gộp thì máy Quản lý biết để không ghi đè", () => {
    S.cloudInFlightKeys.add(`${mk}/day/5`);
    Q.queueIfPushing({ kind: "dayShared", mk, dk: "5", val: { payload: "{}", byManager: true } });
    assert.equal(Q.isStaffSharedQueued(mk, "5"), false);
    Q.queueIfPushing({ kind: "dayShared", mk, dk: "5", val: { payload: "{}" } });
    assert.equal(Q.isStaffSharedQueued(mk, "5"), true);
    Q.dropQueuedMonth(mk);
    assert.equal(Q.isStaffSharedQueued(mk, "5"), false);
  });
});
