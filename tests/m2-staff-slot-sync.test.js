"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const {
  ROOT,
  getVnNoonMs,
  getVnToday,
  createSandbox,
  makeMockFbDb
} = require("./helpers/m2-sandbox.js");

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
  sb.$eval(`
    cloudServerRole = "manager";
    cloudRemoteDayStaffCache["2026-12"] = {
      "7": { "1": { payload: ${JSON.stringify(JSON.stringify({ slot: 1, vals: { dv098: 40000 }, ccqApplied: [{ id: "ccq_x", amount: 40000 }] }))}, updatedAt: 150 } }
    };
  `);
  const dClaimed = sb.applyStaffSlotOverlayToDay(dOv, 1, sb.$eval(`cloudRemoteDayStaffCache["2026-12"]["7"]["1"]`)).day;
  assert.equal(dClaimed.vals.dv098[1], 40000);
  const ovRes = sb.applySharedOverlayToDay(dClaimed, { payload: JSON.stringify({ bccsCcqItems: [{ id: "ccq_x", label: "X", amount: 40000, status: "applied", assignedStaffIdx: 0, applied: true }] }), updatedAt: 200 }, "2026-12", "7");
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
  sb.$eval(`
    cloudServerRole = "manager";
    cloudRemoteDayStaffCache["2026-12"] = {
      "6": { "1": { payload: ${JSON.stringify(JSON.stringify({ slot: 1, vals: { dv098: 55000 }, ccqApplied: [{ id: "ccq_1", amount: 55000 }] }))}, updatedAt: 150 } }
    };
  `);
  const mgrMerged = sb.applyStaffSlotOverlayToDay(mgrDay, 1, sb.$eval(`cloudRemoteDayStaffCache["2026-12"]["6"]["1"]`)).day;
  const ovRes = sb.applySharedOverlayToDay(mgrMerged, {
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

test("Iter3 C2: real submitStaffErpUnlock() 320ms latency race (Variant A & B) and offline pre-hydration tx merge", async (t) => {
  const baseNowMs = getVnNoonMs();
  // Variant A: zero user typing after submitStaffErpUnlock() under 320ms RTDB .once() latency
  const sbA = createSandbox({ baseNowMs });
  const { ty: _yr, tm: _mo, td: _dk, mk: _mk } = getVnToday(sbA);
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
  const sbB1 = createSandbox({ baseNowMs });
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
  const sbB2 = createSandbox({ baseNowMs });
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
  const baseNowMs19 = getVnNoonMs();
  const sbSlotFallback = createSandbox({ baseNowMs: baseNowMs19 });
  const { ty: _yr19, tm: _mo19, td: _dk19, mk: _mk19 } = getVnToday(sbSlotFallback);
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
  const sbPullBarrier = createSandbox({ baseNowMs: baseNowMs19 });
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
  const sb = createSandbox();
  const { ty: _yrB3, tm: _moB3, td: _dkB3, mk: _mkB3 } = getVnToday(sb);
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
    // V25.5: máy QL đã nghe thấy bản NV cũ (chỉ bản đã thấy mới được dọn; bản chưa thấy phải giữ lại để gộp)
    cloudRemoteDayStaffCache["2026-12"] = { "6": window.__mgrDb.getAt("stores/HNI23/months/2026-12/dayStaff/6") };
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
    updatedAt: sb.Date.now() + 1000,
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
  const mgrUpdTs = sb.Date.now() + 5000;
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
            updatedAt: sbMgr.Date.now() + 60000,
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
    // V25.5: máy QL đã nghe thấy bản NV cũ (chỉ bản đã thấy mới được dọn; bản chưa thấy phải giữ lại để gộp)
    cloudRemoteDayStaffCache["2026-12"] = { "6": window.__mgrDb.getAt("stores/HNI23/months/2026-12/dayStaff/6") };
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

test("Iter5 extraTimedOut persist & .info/connected cloudNextRetryAt=0 reset", async (t) => {
  // Part A: extraTimedOut persists slotMap changes to localStorage & cloudBaseMap before returning false
  const sb = createSandbox();
  t.after(() => sb.__clearTimers());
  sb.saveCloudCfgToStorage({ apiKey: "AIzaSyTest", databaseURL: "https://test-default-rtdb.asia-southeast1.firebasedatabase.app", storeId: "HNI23" });
  const _todayD6 = sb.vnDateParts(sb.Date.now()).day;
  const _yestD6 = sb.vnDateParts(sb.Date.now() - 86400000).day;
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
