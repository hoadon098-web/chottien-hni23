"use strict";
// V20.3: 2 máy Quản lý mở cùng lúc — bản dayShared (byManager) máy QL kia ghi KHÔNG được làm máy này
// đẩy lại (trước đây sharedMergedAt đổi -> đẩy -> ghi dayShared mới -> máy kia lại đẩy... vòng vô tận).
const test = require("node:test");
const assert = require("node:assert/strict");
const { createSandbox } = require("./helpers/m2-sandbox.js");

function setupManagerWithReportDay(sb) {
  sb.saveCloudCfgToStorage({ apiKey: "AIzaSyTest", databaseURL: "https://test-default-rtdb.asia-southeast1.firebasedatabase.app", storeId: "HNI23" });
  sb.$eval(`
    cloudUser = { uid: "u-mgr-phone", email: "mgr@hni23.vn" };
    cloudServerRole = "manager";
    cloudServerRoleChecked = true;
    const m = ensureRemoteMonthContainer("2026-12");
    const d = createEmptyDay();
    d.vals.erp[0] = 500000;
    d.sharedReports = { erp: { text: "BC ERP", fileName: "erp.xlsx", uploadedAt: 100 } };
    d.sharedMergedAt = 100;
    m.days[19] = d;
    cloudLastSyncedMap["2026-12/day/19"] = JSON.stringify(extractDayForCloud(d));
  `);
}

test("V20.3 QL: dayShared byManager từ máy QL khác không đổi ngày, không đẩy lại (hết vòng đồng bộ liên tục)", (t) => {
  const sb = createSandbox();
  t.after(() => sb.__clearTimers());
  setupManagerWithReportDay(sb);
  const payload = sb.$eval(`JSON.stringify(extractSharedDaySlice(db["2026-12"].days[19]))`);
  sb.__shNode = { payload, updatedAt: 5000, updatedBy: "mgr@hni23.vn", clientId: "OTHER_MGR_PC", byManager: true };
  const before = sb.$eval(`JSON.stringify(extractDayForCloud(db["2026-12"].days[19]))`);
  const res = sb.$eval(`applyRemoteDaySharedNode("2026-12", "19", __shNode)`);
  assert.equal(res.changed, false);
  assert.equal(res.needsPushBack, false);
  assert.equal(sb.$eval(`JSON.stringify(extractDayForCloud(db["2026-12"].days[19]))`), before);
  // Lặp lại nhiều lần với mốc mới (máy kia ghi lại) vẫn không đổi
  for (let i = 1; i <= 5; i++) {
    sb.__shNode = { ...sb.__shNode, updatedAt: 5000 + i * 2000 };
    const r = sb.$eval(`applyRemoteDaySharedNode("2026-12", "19", __shNode)`);
    assert.equal(r.changed || r.needsPushBack, false);
  }
});

test("V20.3 QL: dayShared do NV ghi (không byManager) vẫn được gộp như cũ", (t) => {
  const sb = createSandbox();
  t.after(() => sb.__clearTimers());
  setupManagerWithReportDay(sb);
  const payload = JSON.stringify({ sharedReports: { bccs: { text: "BC BCCS2", fileName: "bccs.xlsx", uploadedAt: 300 } } });
  sb.__shNode = { payload, updatedAt: 6000, updatedBy: "counter@hni23.vn", clientId: "STAFF_DEVICE" };
  const res = sb.$eval(`applyRemoteDaySharedNode("2026-12", "19", __shNode)`);
  assert.equal(res.changed, true);
  assert.equal(sb.$eval(`db["2026-12"].days[19].sharedReports.bccs.text`), "BC BCCS2");
  assert.equal(sb.$eval(`db["2026-12"].days[19].sharedMergedAt`), 6000);
});

test("V20.3 NV: dayShared byManager vẫn được áp trên máy nhân viên", (t) => {
  const sb = createSandbox();
  t.after(() => sb.__clearTimers());
  sb.$eval(`
    cloudUser = { uid: "u-staff", email: "counter@hni23.vn" };
    cloudServerRole = "staff";
    cloudServerRoleChecked = true;
  `);
  const day = sb.$eval(`createEmptyDay()`);
  const payload = JSON.stringify({ sharedReports: { erp: { text: "BC ERP QL", fileName: "erp.xlsx", uploadedAt: 400 } } });
  const ov = sb.$eval(`(d, n) => applySharedOverlayToDay(d, n, "2026-12", "19")`)(day, { payload, updatedAt: 7000, clientId: "MGR", byManager: true });
  assert.equal(ov.applied, true);
  assert.equal(ov.day.sharedReports.erp.text, "BC ERP QL");
});
