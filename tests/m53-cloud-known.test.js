// V29.5: bảng "máy này biết gì về Cloud" chỉ có một cửa ghi (src/js/modules/state/cloud-known.js).
const { describe, it, before } = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");
const { pathToFileURL } = require("node:url");

const load = (f) => import(pathToFileURL(path.resolve(__dirname, "../src/js/modules/state", f)).href);
let K, S;
before(async () => { K = await load("cloud-known.js"); S = await load("cloud-sync.js"); });

describe("Sổ nhớ bản Cloud", () => {
  it("ghi thì tự tạo tháng và ngày, không đụng cột khác", () => {
    K.rememberCloud("dayStaff", ["2026-12", "5", 0], { payload: "a" });
    K.rememberCloud("dayStaff", ["2026-12", 5, 1], { payload: "b" });
    assert.deepEqual(S.cloudRemoteDayStaffCache["2026-12"], { 5: { 0: { payload: "a" }, 1: { payload: "b" } } });
  });

  it("quên một cột, một ngày, cả tháng; chưa có thì không lỗi và không tạo rác", () => {
    K.forgetCloud("dayStaff", ["2026-12", "5", 1]);
    assert.deepEqual(Object.keys(S.cloudRemoteDayStaffCache["2026-12"]["5"]), ["0"]);
    K.forgetCloud("dayStaff", ["2026-12"]);
    K.forgetCloud("dayStaff", ["2026-11", "9", 3]);
    assert.deepEqual(S.cloudRemoteDayStaffCache, {});
  });

  it("đăng xuất thay cả bảng thì lần ghi sau vào bảng mới", () => {
    K.rememberCloud("base", ["2026-12/day/5"], "cũ");
    const old = S.cloudLastSyncedMap;
    S.setCloudLastSyncedMap({});
    K.rememberCloud("base", ["2026-12/day/6"], "mới");
    assert.deepEqual(S.cloudLastSyncedMap, { "2026-12/day/6": "mới" });
    assert.deepEqual(Object.keys(old), ["2026-12/day/5"]);
  });
});
