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

test("C1: finishResetMonth deletes multi-path cloud nodes cleanly, preserves offline reset, and avoids empty meta resurrection", async (t) => {
  const sb = createSandbox();
  t.after(() => sb.__clearTimers());
  sb.saveCloudCfgToStorage({ apiKey: "AIzaSyTest", databaseURL: "https://test-default-rtdb.asia-southeast1.firebasedatabase.app", storeId: "HNI23" });
  sb.$eval(`
    cloudUser = { uid: "u-region", email: "admin@hni23.vn" };
    cloudServerRole = "region";
    cloudServerRoleChecked = true;
    cloudConnected = true;
    currentYear = 2026; currentMonth = 12; currentTab = "day-6";
  `);
  const m = sb.ensureMonth();
  m.days[6].vals.erp[0] = 500000;
  m.staff[0].name = "Custom Name";
  const mockDb = makeMockFbDb({
    stores: {
      HNI23: {
        months: {
          "2026-12": {
            meta: { payload: JSON.stringify(sb.extractMonthMetaForCloud(m)), updatedAt: 100 },
            metaStaff: { payload: "{}", updatedAt: 100 },
            days: { "6": { payload: JSON.stringify(sb.extractDayForCloud(m.days[6])), updatedAt: 100 } },
            dayPublic: { "6": { payload: "{}", updatedAt: 100 } },
            daySlots: { "0": { "6": { payload: "{}", updatedAt: 100 } } }
          }
        }
      }
    }
  });
  sb.__mockDb = mockDb;
  sb.$eval(`
    fbDb = window.__mockDb;
    uiPrompt = async () => "XOA";
    downloadBlobFile = () => {};
    renderTabs = () => {};
    renderApp = () => {};
    cloudLastSyncedMap["2026-12/meta"] = "old";
    cloudLastSyncedMap["2026-12/day/6"] = "old";
    cloudLastSlotSyncedMap["2026-12/dayStaff/6/0"] = '{"slot":0}';
    cloudLastSharedSyncedMap["2026-12/dayShared/6"] = '{"cardPool":[]}';
  `);

  await sb.finishResetMonth("2026-12");

  assert.equal(mockDb.ops.some(o => o.type === "remove"), false);
  const up = mockDb.ops.find(o => o.type === "update" && o.path === "stores/HNI23");
  assert.ok(up);
  assert.equal(up.map["months/2026-12/meta"], null);
  assert.equal(up.map["months/2026-12/metaStaff"], null);
  assert.equal(up.map["months/2026-12/dayPublic"], null);
  assert.equal(up.map["months/2026-12/daySlots"], null);
  assert.equal(up.map["months/2026-12/days/6"], null);
  assert.equal(mockDb.getAt("stores/HNI23/months/2026-12"), null);
  assert.equal(sb.$eval(`cloudLastSyncedMap["2026-12/meta"]`), undefined);
  assert.equal(sb.$eval(`cloudLastSlotSyncedMap["2026-12/dayStaff/6/0"]`), undefined);
  assert.equal(sb.$eval(`cloudLastSharedSyncedMap["2026-12/dayShared/6"]`), undefined);
  assert.equal(sb.$eval(`cloudForceOverwriteKeys.has("2026-12/meta")`), false);

  mockDb.ops.length = 0;
  await sb.pushDirtyChangesToCloud(true);
  assert.equal(mockDb.getAt("stores/HNI23/months/2026-12/meta"), null);
  assert.equal(mockDb.getAt("stores/HNI23/months/2026-12/metaStaff"), null);

  sb.$eval(`
    db["2026-11"] = ensureRemoteMonthContainer("2026-11");
    db["2026-11"].days[3].vals.erp[0] = 100000;
  `);
  mockDb.setAt("stores/HNI23/months/2026-11/meta", { payload: "{}" });
  mockDb.setAt("stores/HNI23/months/2026-11/days/3", { payload: "{}" });
  sb.__failDb = makeMockFbDb(mockDb.tree, { onWrite: async () => { throw new Error("network_offline"); } });
  sb.$eval(`fbDb = window.__failDb;`);
  await sb.finishResetMonth("2026-11");
  assert.ok(sb.readPendingResetMonths().includes("2026-11"));
  sb.applyCloudBranchesToLocal({ months: { "2026-11": { meta: { payload: JSON.stringify(sb.extractMonthMetaForCloud({ prevERP: 999 })) } } }, minQueriedMk: "2026-01" });
  assert.equal(sb.$eval(`db["2026-11"]`), undefined);
  sb.$eval(`if (cloudSyncTimer) { clearTimeout(cloudSyncTimer); cloudSyncTimer = null; } fbDb = window.__mockDb;`);
  await sb.pushDirtyChangesToCloud(true);
  assert.equal(sb.readPendingResetMonths().includes("2026-11"), false);
  assert.equal(mockDb.getAt("stores/HNI23/months/2026-11"), null);
  sb.$eval(`if (cloudSyncTimer) { clearTimeout(cloudSyncTimer); cloudSyncTimer = null; }`);
  sb.__clearTimers();
});

test("C1 + C4: empty day pruning, applyRemoteDayRemoval, live meta removal, reconciliation, and signOut cache clear", async (t) => {
  const sb = createSandbox();
  t.after(() => sb.__clearTimers());
  sb.saveCloudCfgToStorage({ apiKey: "AIzaSyTest", databaseURL: "https://test-default-rtdb.asia-southeast1.firebasedatabase.app", storeId: "HNI23" });
  sb.$eval(`
    cloudUser = { uid: "u-mgr", email: "mgr@hni23.vn" };
    cloudServerRole = "manager";
    cloudServerRoleChecked = true;
    currentYear = 2026; currentMonth = 12; currentTab = "day-5";
  `);
  const m = sb.ensureMonth();
  m.days[5].vals.erp[0] = 200000;
  const d5Str = JSON.stringify(sb.extractDayForCloud(m.days[5]));
  const mockDb = makeMockFbDb({
    stores: {
      HNI23: {
        months: {
          "2026-12": {
            days: { "5": { payload: d5Str, updatedAt: 100 } },
            dayPublic: { "5": { payload: "{}", updatedAt: 100 } },
            daySlots: { "0": { "5": { payload: "{}", updatedAt: 100 } } },
            dayStaff: { "5": { "0": { payload: "{}", updatedAt: 100 } } },
            dayShared: { "5": { payload: "{}", updatedAt: 100 } }
          }
        }
      }
    }
  });
  sb.__mockDb = mockDb;
  sb.$eval(`
    fbDb = window.__mockDb;
    cloudLastSyncedMap["2026-12/day/5"] = ${JSON.stringify(d5Str)};
    db["2026-12"].days[5] = createEmptyDay();
    cloudPendingDirtyKeys.add("2026-12/day/5");
  `);
  await sb.pushDirtyChangesToCloud(true);
  assert.equal(mockDb.getAt("stores/HNI23/months/2026-12/days/5"), null);
  assert.equal(mockDb.getAt("stores/HNI23/months/2026-12/dayPublic/5"), null);
  assert.equal(mockDb.getAt("stores/HNI23/months/2026-12/daySlots/0/5"), null);
  assert.equal(mockDb.getAt("stores/HNI23/months/2026-12/dayStaff/5"), null);
  assert.equal(mockDb.getAt("stores/HNI23/months/2026-12/dayShared/5"), null);

  sb.$eval(`
    db["2026-12"].days[8].vals.erp[0] = 777000;
    cloudLastSyncedMap["2026-12/day/8"] = JSON.stringify(extractDayForCloud(createEmptyDay()));
    cloudRemoteDayPublicCache["2026-12"] = { "8": { payload: "{}" } };
    cloudRemoteDaySlotProjCache["2026-12"] = { "8": { "0": { payload: "{}" } } };
    cloudRemoteDayStaffCache["2026-12"] = { "8": { "0": { payload: "{}" } } };
    cloudRemoteDaySharedCache["2026-12"] = { "8": { payload: "{}" } };
    cloudLastSlotSyncedMap["2026-12/dayStaff/8/0"] = "{}";
    cloudLastSharedSyncedMap["2026-12/dayShared/8"] = "{}";
    addStaffPendingSlot("2026-12", 8, 0);
  `);
  assert.equal(sb.applyRemoteDayRemoval("2026-12", "8"), true);
  assert.equal(sb.$eval(`db["2026-12"].days[8].vals.erp[0]`), 0);
  assert.equal(sb.$eval(`cloudRemoteDayPublicCache["2026-12"]["8"]`), undefined);
  assert.equal(sb.$eval(`cloudRemoteDaySlotProjCache["2026-12"]["8"]`), undefined);
  assert.equal(sb.$eval(`cloudRemoteDayStaffCache["2026-12"]["8"]`), undefined);
  assert.equal(sb.$eval(`cloudRemoteDaySharedCache["2026-12"]["8"]`), undefined);
  assert.ok(sb.getCloudConflictBackups().length >= 1);

  sb.$eval(`
    const m11 = ensureRemoteMonthContainer("2026-11");
    m11.days[2].vals.erp[0] = 111000;
    m11.days[4].vals.erp[0] = 444000;
    cloudLastSyncedMap["2026-11/meta"] = JSON.stringify(extractMonthMetaForCloud(m11));
    cloudLastSyncedMap["2026-11/day/2"] = JSON.stringify(extractDayForCloud(m11.days[2]));
    cloudLastSyncedMap["2026-11/day/4"] = JSON.stringify(extractDayForCloud(createEmptyDay()));
    renderTabs = () => {}; renderApp = () => {}; updateAuthButtons = () => {}; updateCloudStatusUI = () => {};
  `);
  sb.applyCloudBranchesToLocal({ months: {}, minQueriedMk: "2026-10" });
  assert.equal(sb.$eval(`db["2026-11"].days[2].vals.erp[0]`), 0);
  assert.equal(sb.$eval(`db["2026-11"].days[4].vals.erp[0]`), 444000);

  await sb.signOutFirebaseCloud("", { silent: true, skipFlush: true });
  assert.deepEqual(sb.$eval(`Object.keys(cloudRemoteDayStaffCache)`), []);
  assert.deepEqual(sb.$eval(`Object.keys(cloudRemoteDaySharedCache)`), []);
  assert.deepEqual(sb.$eval(`Object.keys(cloudRemoteDayPublicCache)`), []);
  assert.deepEqual(sb.$eval(`Object.keys(cloudRemoteDaySlotProjCache)`), []);
  assert.deepEqual(sb.$eval(`Object.keys(cloudLastSlotSyncedMap)`), []);
  assert.deepEqual(sb.$eval(`Object.keys(cloudLastSharedSyncedMap)`), []);
  sb.__clearTimers();
});

test("Iter2 C1: offline month reset + post-reset edit + pre-reset locked Cloud node + timeout + staff[] meta survival", async (t) => {
  const sb = createSandbox();
  t.after(() => sb.__clearTimers());
  sb.saveCloudCfgToStorage({ apiKey: "AIzaSyTest", databaseURL: "https://test-default-rtdb.asia-southeast1.firebasedatabase.app", storeId: "HNI23" });
  sb.$eval(`
    cloudUser = { uid: "u-region", email: "admin@hni23.vn" };
    cloudServerRole = "region";
    cloudServerRoleChecked = true;
    cloudConnected = false;
    currentYear = 2026; currentMonth = 12; currentTab = "day-5";
    uiPrompt = async () => "XOA";
    downloadBlobFile = () => {};
    renderTabs = () => {}; renderApp = () => {}; updateAuthButtons = () => {}; updateCloudStatusUI = () => {};
  `);
  const m = sb.ensureMonth();
  m.days[5].vals.erp[0] = 999000;
  m.days[5].vals.erp[1] = 888000;
  m.days[5].locked = true;
  m.days[3].vals.erp[0] = 333000;
  const mockDb = makeMockFbDb({
    stores: {
      HNI23: {
        months: {
          "2026-12": {
            meta: { payload: JSON.stringify(sb.extractMonthMetaForCloud(m)), updatedAt: 100 },
            metaStaff: { payload: "{}", updatedAt: 100 },
            days: {
              "3": { payload: JSON.stringify(sb.extractDayForCloud(m.days[3])), updatedAt: 100 },
              "5": { payload: JSON.stringify(sb.extractDayForCloud(m.days[5])), updatedAt: 100 }
            },
            dayPublic: { "5": { payload: "{}", updatedAt: 100 } },
            daySlots: { "0": { "5": { payload: "{}", updatedAt: 100 } } },
            dayStaff: { "5": { "0": { payload: "{}", updatedAt: 100 } } },
            dayShared: { "5": { payload: "{}", updatedAt: 100 } }
          }
        }
      }
    }
  });
  // Offline reset with hanging write while cloudConnected = false (even with navigator.onLine = true) hits 1500ms timeout cleanly
  sb.__hangDb = makeMockFbDb(mockDb.tree, { onWrite: () => new Promise(() => {}) });
  sb.$eval(`fbDb = window.__hangDb;`);
  const t0 = Date.now();
  await sb.finishResetMonth("2026-12");
  assert.ok(Date.now() - t0 < 2500, "finishResetMonth resolves quickly via OFFLINE_RESET_TIMEOUT when disconnected");
  assert.ok(sb.readPendingResetMonths().includes("2026-12"));

  // Post-reset offline edit on Day 5 only (candidateKeys only has 2026-12/day/5, scanAll=false)
  sb.$eval(`
    db["2026-12"].days[5].vals.erp[0] = 500000;
    saveDB("2026-12/day/5");
    if (cloudSyncTimer) { clearTimeout(cloudSyncTimer); cloudSyncTimer = null; }
    fbDb = window.__realDb;
    cloudConnected = true;
  `);
  sb.__realDb = mockDb;
  sb.$eval(`fbDb = window.__realDb;`);
  await sb.pushDirtyChangesToCloud(true);

  assert.equal(sb.readPendingResetMonths().length, 0);
  assert.equal(mockDb.getAt("stores/HNI23/months/2026-12/days/3"), null);
  assert.equal(mockDb.getAt("stores/HNI23/months/2026-12/dayStaff"), null);
  assert.equal(mockDb.getAt("stores/HNI23/months/2026-12/dayShared"), null);
  const d5Cloud = JSON.parse(mockDb.getAt("stores/HNI23/months/2026-12/days/5").payload);
  assert.equal(d5Cloud.locked, false);
  assert.equal(d5Cloud.vals.erp[0], 500000);
  assert.equal(d5Cloud.vals.erp[1], 0);
  assert.ok(mockDb.getAt("stores/HNI23/months/2026-12/meta"), "meta must exist alongside post-reset days");
  assert.ok(mockDb.getAt("stores/HNI23/months/2026-12/metaStaff"), "metaStaff must exist alongside post-reset days");
  assert.ok(mockDb.getAt("stores/HNI23/months/2026-12/dayPublic/5"), "dayPublic/5 projected");
  assert.ok(mockDb.getAt("stores/HNI23/months/2026-12/daySlots/0/5"), "daySlots/0/5 projected");

  // applyCloudBranchesToLocal must NOT delete month with offline staff[]-only edit when meta disappeared on Cloud
  sb.$eval(`
    const m11 = ensureRemoteMonthContainer("2026-11");
    cloudLastSyncedMap["2026-11/meta"] = JSON.stringify(extractMonthMetaForCloud(m11));
    m11.staff[0].name = "Ten_Offline_Moi";
  `);
  sb.applyCloudBranchesToLocal({ months: {}, minQueriedMk: "2026-10" });
  assert.equal(sb.$eval(`db["2026-11"]?.staff?.[0]?.name`), "Ten_Offline_Moi");
  sb.__clearTimers();
});

test("Iter3 C1: non-current month offline reset + staff[] edit + no-arg saveDB(), online reset + same-session staff[] edit, online P1A, and P7C boot push", async (t) => {
  // 1. P1A: online reset of 2026-12 when 2026-11 has custom staff[] must NOT resurrect months/2026-12/meta (even after no-arg saveDB)
  const sbP1A = createSandbox();
  t.after(() => sbP1A.__clearTimers());
  sbP1A.saveCloudCfgToStorage({ apiKey: "AIzaSyTest", databaseURL: "https://test-default-rtdb.asia-southeast1.firebasedatabase.app", storeId: "HNI23" });
  sbP1A.$eval(`
    cloudUser = { uid: "u-reg", email: "admin@hni23.vn" };
    cloudServerRole = "region";
    cloudServerRoleChecked = true;
    cloudConnected = true;
    uiPrompt = async () => "XOA";
    downloadBlobFile = () => {};
    renderTabs = () => {}; renderApp = () => {}; updateAuthButtons = () => {}; updateCloudStatusUI = () => {};
    currentYear = 2026; currentMonth = 11;
    const m11 = ensureMonth();
    m11.staff[0].name = "Phuong_Custom_Nov";
    cloudLastSyncedMap["2026-11/meta"] = JSON.stringify(extractMonthMetaForCloud(m11));
    currentMonth = 12;
    const m12 = ensureMonth();
    m12.days[5].vals.erp[0] = 100000;
  `);
  const dbP1A = makeMockFbDb({
    stores: { HNI23: { months: { "2026-11": { meta: { payload: sbP1A.$eval(`cloudLastSyncedMap["2026-11/meta"]`) } }, "2026-12": { meta: { payload: "{}" } } } } }
  });
  sbP1A.__db = dbP1A;
  sbP1A.$eval(`fbDb = window.__db;`);
  await sbP1A.finishResetMonth("2026-12");
  sbP1A.$eval(`saveDB(); if (cloudSyncTimer) { clearTimeout(cloudSyncTimer); cloudSyncTimer = null; }`);
  await sbP1A.pushDirtyChangesToCloud(true);
  assert.equal(dbP1A.getAt("stores/HNI23/months/2026-12"), null, "P1A: reset 2026-12 stays null despite custom 2026-11 staff[] + no-arg saveDB");

  // Online reset + same-session staff[] edit + no-arg saveDB() MUST push edited meta + metaStaff
  sbP1A.$eval(`
    db["2026-12"].staff[0].name = "NewDecAfterOnlineReset";
    saveDB();
    if (cloudSyncTimer) { clearTimeout(cloudSyncTimer); cloudSyncTimer = null; }
  `);
  await sbP1A.pushDirtyChangesToCloud(true);
  const decMetaAfterEdit = dbP1A.getAt("stores/HNI23/months/2026-12/meta");
  assert.ok(decMetaAfterEdit && JSON.parse(decMetaAfterEdit.payload).staff[0].name === "NewDecAfterOnlineReset", "Online reset + same-session staff[] edit + no-arg saveDB() pushes meta");
  assert.ok(dbP1A.getAt("stores/HNI23/months/2026-12/metaStaff"), "Online reset + same-session staff[] edit pushes metaStaff");
  sbP1A.__clearTimers();

  // 2. P1E: offline reset of non-current 2026-11 while active selMonth=12 + switch to 2026-11 + staff[0].name edit + no-arg saveDB()
  const sbP1E = createSandbox();
  t.after(() => sbP1E.__clearTimers());
  sbP1E.saveCloudCfgToStorage({ apiKey: "AIzaSyTest", databaseURL: "https://test-default-rtdb.asia-southeast1.firebasedatabase.app", storeId: "HNI23" });
  sbP1E.$eval(`
    cloudUser = { uid: "u-reg", email: "admin@hni23.vn" };
    cloudServerRole = "region";
    cloudServerRoleChecked = true;
    cloudConnected = false;
    uiPrompt = async () => "XOA";
    downloadBlobFile = () => {};
    renderTabs = () => {}; renderApp = () => {}; updateAuthButtons = () => {}; updateCloudStatusUI = () => {};
    currentYear = 2026; currentMonth = 11;
    const m11 = ensureMonth();
    m11.days[3].vals.erp[0] = 300000;
    currentMonth = 12;
    ensureMonth();
  `);
  const realDbP1E = makeMockFbDb({
    stores: { HNI23: { months: { "2026-11": { meta: { payload: "{}" }, days: { "3": { payload: "{}" } } } } } }
  });
  sbP1E.__failDb = makeMockFbDb(realDbP1E.tree, { onWrite: async () => { throw new Error("offline"); } });
  sbP1E.__realDb = realDbP1E;
  sbP1E.$eval(`fbDb = window.__failDb;`);
  await sbP1E.finishResetMonth("2026-11");
  assert.ok(sbP1E.readPendingResetMonths().includes("2026-11"));
  assert.ok("2026-11" in sbP1E.readPendingResetMetaBaselines(), "Non-current reset records baseline skeleton");

  sbP1E.$eval(`
    currentMonth = 11;
    const m11After = ensureMonth();
    m11After.staff[0].name = "NovStaffAfterReset";
    saveDB();
    if (cloudSyncTimer) { clearTimeout(cloudSyncTimer); cloudSyncTimer = null; }
  `);
  // applyCloudBranchesToLocal before reconnect must NOT delete 2026-11 or overwrite NovStaffAfterReset
  sbP1E.applyCloudBranchesToLocal({ months: { "2026-11": { meta: { payload: JSON.stringify(sbP1E.extractMonthMetaForCloud({ prevERP: 555 })) } } }, minQueriedMk: "2026-01" });
  assert.equal(sbP1E.$eval(`db["2026-11"]?.staff?.[0]?.name`), "NovStaffAfterReset", "Pending reset month survives applyCloudBranchesToLocal with local staff[] edit");
  sbP1E.$eval(`fbDb = window.__realDb; cloudConnected = true;`);
  await sbP1E.pushDirtyChangesToCloud(true);
  assert.equal(realDbP1E.getAt("stores/HNI23/months/2026-11/days/3"), null);
  const novMeta = realDbP1E.getAt("stores/HNI23/months/2026-11/meta");
  assert.ok(novMeta && JSON.parse(novMeta.payload).staff[0].name === "NovStaffAfterReset", "P1E pushes NovStaffAfterReset meta");
  assert.ok(realDbP1E.getAt("stores/HNI23/months/2026-11/metaStaff"));
  sbP1E.__clearTimers();

  // 3. P7C: offline staff[]-only edit on 2026-11 + reload + onCloudAuthenticated(false) boot pushes 2026-11/meta
  const sbP7C = createSandbox();
  t.after(() => sbP7C.__clearTimers());
  sbP7C.saveCloudCfgToStorage({ apiKey: "AIzaSyTest", databaseURL: "https://test-default-rtdb.asia-southeast1.firebasedatabase.app", storeId: "HNI23" });
  sbP7C.$eval(`
    renderTabs = () => {}; renderApp = () => {}; updateAuthButtons = () => {}; updateCloudStatusUI = () => {};
    currentYear = 2026; currentMonth = 12;
    const m11 = ensureRemoteMonthContainer("2026-11");
    m11.staff[0].name = "Ten_Offline_Moi";
    persistDbToLocalStorage();
    db = loadDB();
    cloudLastSyncedMap = {};
  `);
  const dbP7C = makeMockFbDb({
    stores: {
      HNI23: {
        roles: { "u-mgr": "manager" },
        months: { "2026-12": { meta: { payload: JSON.stringify(sbP7C.extractMonthMetaForCloud({})) } } }
      }
    }
  });
  sbP7C.__db = dbP7C;
  sbP7C.$eval(`
    fbDb = window.__db;
    cloudUser = { uid: "u-mgr", email: "mgr@hni23.vn" };
    fbAuth = { currentUser: cloudUser, signOut: async () => {} };
    cloudAuthAttemptSeq = 1;
  `);
  const authRes = await sbP7C.onCloudAuthenticated(false);
  assert.equal(authRes.ok, true);
  await new Promise(r => setTimeout(r, 340));
  const pushedNov = dbP7C.getAt("stores/HNI23/months/2026-11/meta");
  assert.ok(pushedNov && JSON.parse(pushedNov.payload).staff[0].name === "Ten_Offline_Moi", "P7C boot pushes offline staff[]-only month");
  assert.ok(dbP7C.getAt("stores/HNI23/months/2026-11/metaStaff"));
  sbP7C.__clearTimers();
});

test("Iter3 C3 + C4: live attachCloudRealtimeListeners child_removed across all 5 paths, cloudInFlightKeys drain, and dayPubRemoved 3-way server checks", async (t) => {
  // 1. Manager attachCloudRealtimeListeners child_removed (days, dayStaff, dayShared) + in-flight queueing + live mgrRaceDb server check
  const sbMgr = createSandbox();
  t.after(() => sbMgr.__clearTimers());
  sbMgr.saveCloudCfgToStorage({ apiKey: "AIzaSyTest", databaseURL: "https://test-default-rtdb.asia-southeast1.firebasedatabase.app", storeId: "HNI23" });
  const mgrDb = makeMockFbDb({});
  sbMgr.__mgrDb = mgrDb;
  sbMgr.$eval(`
    fbDb = window.__mgrDb;
    cloudUser = { uid: "u-mgr", email: "mgr@hni23.vn" };
    cloudServerRole = "manager";
    cloudServerRoleChecked = true;
    currentYear = 2026; currentMonth = 12; currentTab = "day-8";
    renderTabs = () => {}; renderApp = () => {}; updateAuthButtons = () => {}; updateCloudStatusUI = () => {};
    const m = ensureMonth();
    m.days[8].vals.erp[0] = 300000;
    cloudRemoteDayStaffCache["2026-12"] = { "8": { "0": { payload: "{}" } } };
    cloudRemoteDaySharedCache["2026-12"] = { "8": { payload: "{}" } };
    cloudLastSlotSyncedMap["2026-12/dayStaff/8/0"] = "{}";
    cloudLastSharedSyncedMap["2026-12/dayShared/8"] = "{}";
    attachCloudRealtimeListeners();
  `);
  mgrDb.emit("stores/HNI23/months/2026-12/dayStaff", "child_removed", null, "8");
  assert.equal(sbMgr.$eval(`cloudRemoteDayStaffCache["2026-12"]["8"]`), undefined);
  assert.equal(sbMgr.$eval(`cloudLastSlotSyncedMap["2026-12/dayStaff/8/0"]`), undefined);
  assert.equal(sbMgr.$eval(`db["2026-12"].days[8].vals.erp[0]`), 300000, "dayStaff child_removed preserves day data");

  mgrDb.emit("stores/HNI23/months/2026-12/dayShared", "child_removed", null, "8");
  assert.equal(sbMgr.$eval(`cloudRemoteDaySharedCache["2026-12"]["8"]`), undefined);
  assert.equal(sbMgr.$eval(`cloudLastSharedSyncedMap["2026-12/dayShared/8"]`), undefined);
  assert.equal(sbMgr.$eval(`db["2026-12"].days[8].vals.erp[0]`), 300000, "dayShared child_removed preserves day data");

  // In-flight dayStaffRemoved & daySharedRemoved queueing + drain in finally
  sbMgr.$eval(`
    cloudRemoteDayStaffCache["2026-12"] = { "8": { "0": { payload: "{}" } } };
    cloudRemoteDaySharedCache["2026-12"] = { "8": { payload: "{}" } };
    cloudLastSlotSyncedMap["2026-12/dayStaff/8/0"] = "{}";
    cloudLastSharedSyncedMap["2026-12/dayShared/8"] = "{}";
    cloudInFlightKeys.add("2026-12/day/8");
  `);
  mgrDb.emit("stores/HNI23/months/2026-12/dayStaff", "child_removed", null, "8");
  mgrDb.emit("stores/HNI23/months/2026-12/dayShared", "child_removed", null, "8");
  assert.equal(sbMgr.$eval(`cloudQueuedRemoteNodes["2026-12/dayStaff/8"]?.kind`), "dayStaffRemoved");
  assert.equal(sbMgr.$eval(`cloudQueuedRemoteNodes["2026-12/dayShared/8"]?.kind`), "daySharedRemoved");
  assert.ok(sbMgr.$eval(`cloudRemoteDayStaffCache["2026-12"]["8"]`), "In-flight guard keeps dayStaff cache until push finishes");
  sbMgr.$eval(`
    cloudInFlightKeys.clear();
    db["2026-12"].days[8].vals.erp[0] = 350000;
    cloudPendingDirtyKeys.add("2026-12/day/8");
  `);
  await sbMgr.pushDirtyChangesToCloud(true);
  assert.equal(sbMgr.$eval(`cloudRemoteDayStaffCache["2026-12"]?.["8"]`), undefined, "finally drains queued dayStaffRemoved");
  assert.equal(sbMgr.$eval(`cloudRemoteDaySharedCache["2026-12"]?.["8"]`), undefined, "finally drains queued daySharedRemoved");

  mgrDb.emit("stores/HNI23/months/2026-12/days", "child_removed", null, "8");
  assert.equal(sbMgr.$eval(`db["2026-12"].days[8].vals.erp[0]`), 0, "days child_removed wipes day when not in-flight");

  // Manager mid-push queued dayRemoved via real child_removed on live mgrRaceDb: Day 6 (present on server -> preserved), Day 7 (deleted -> wiped)
  sbMgr.$eval(`
    detachCloudListeners();
    db["2026-12"].days[6].vals.erp[0] = 610000;
    db["2026-12"].days[7].vals.erp[0] = 710000;
    cloudLastSyncedMap["2026-12/day/6"] = JSON.stringify(extractDayForCloud(createEmptyDay()));
    cloudLastSyncedMap["2026-12/day/7"] = JSON.stringify(extractDayForCloud(createEmptyDay()));
    cloudPendingDirtyKeys.add("2026-12/day/6");
    cloudPendingDirtyKeys.add("2026-12/day/7");
  `);
  const onceCheckedPaths = [];
  const mgrRaceDb = makeMockFbDb({}, {
    onWrite: async (type, pathStr) => {
      if (type === "tx" && pathStr.endsWith("/days/6")) {
        mgrRaceDb.emit("stores/HNI23/months/2026-12/days", "child_removed", null, "6");
      } else if (type === "tx" && pathStr.endsWith("/days/7")) {
        mgrRaceDb.emit("stores/HNI23/months/2026-12/days", "child_removed", null, "7");
      }
    },
    onOnce: async (pathStr) => {
      onceCheckedPaths.push(pathStr);
      if (pathStr.endsWith("/days/7")) mgrRaceDb.setAt(pathStr, null);
    }
  });
  sbMgr.__mgrRaceDb = mgrRaceDb;
  sbMgr.$eval(`fbDb = window.__mgrRaceDb; attachCloudRealtimeListeners();`);
  await sbMgr.pushDirtyChangesToCloud(true);
  await new Promise(r => setTimeout(r, 30));
  assert.ok(onceCheckedPaths.some(p => p.endsWith("/days/6")) && onceCheckedPaths.some(p => p.endsWith("/days/7")), "Server .once() check ran on queued dayRemoved");
  assert.equal(sbMgr.$eval(`db["2026-12"].days[6].vals.erp[0]`), 610000, "Live mgrRaceDb queued dayRemoved preserves Day 6 when on server");
  assert.equal(sbMgr.$eval(`db["2026-12"].days[7].vals.erp[0]`), 0, "Live mgrRaceDb queued dayRemoved wipes Day 7 when deleted on server");
  sbMgr.__clearTimers();

  // 2. Staff attachCloudRealtimeListeners: non-in-flight dayPublic child_removed, daySlots/dayShared child_removed, handleSlotProjSnap/dayStaff drain, & dayPubRemoved 3 branches
  const sbSt = createSandbox();
  t.after(() => sbSt.__clearTimers());
  sbSt.saveCloudCfgToStorage({ apiKey: "AIzaSyTest", databaseURL: "https://test-default-rtdb.asia-southeast1.firebasedatabase.app", storeId: "HNI23" });
  const stDb = makeMockFbDb({});
  sbSt.__stDb = stDb;
  sbSt.$eval(`
    fbDb = window.__stDb;
    cloudUser = { uid: "u-st", email: "counter@hni23.vn" };
    cloudServerRole = "staff";
    cloudServerRoleChecked = true;
    cloudStaffPinnedSlot = "*";
    currentYear = 2026; currentMonth = 12; currentTab = "day-6";
    renderTabs = () => {}; renderApp = () => {}; updateAuthButtons = () => {}; updateCloudStatusUI = () => {};
    const m = ensureMonth();
    m.staff[0] = { name: "An", fullName: "An", erpCode: "", erpHashes: [computeErpTokenHash("111111")], bccs: "" };
    staffSelfEditCtx.erpCode = "111111";
    m.days[6].vals.bank[0] = 650000;
    m.days[7].vals.bank[0] = 510000;
    cloudRemoteDaySlotProjCache["2026-12"] = { "6": { "0": { payload: "{}" } }, "8": { "0": { payload: "{}" } } };
    cloudRemoteDaySharedCache["2026-12"] = { "6": { payload: "{}" } };
    cloudLastSharedSyncedMap["2026-12/dayShared/6"] = "{}";
    attachCloudRealtimeListeners();
  `);
  await sbSt.syncActiveStaffSlotFromCloud("2026-12", 0, { attachOnly: true, force: true });

  // Non-in-flight Staff dayPublic child_removed wipes Day 7
  stDb.emit("stores/HNI23/months/2026-12/dayPublic", "child_removed", null, "7");
  assert.equal(sbSt.$eval(`db["2026-12"].days[7].vals.bank[0]`), 0, "Non-in-flight Staff dayPublic child_removed wipes days[7]");

  stDb.emit("stores/HNI23/months/2026-12/daySlots/0", "child_removed", null, "6");
  assert.equal(sbSt.$eval(`cloudRemoteDaySlotProjCache["2026-12"]["6"]["0"]`), undefined);
  assert.equal(sbSt.$eval(`db["2026-12"].days[6].vals.bank[0]`), 650000, "daySlots child_removed preserves day data");

  stDb.emit("stores/HNI23/months/2026-12/dayShared", "child_removed", null, "6");
  assert.equal(sbSt.$eval(`cloudRemoteDaySharedCache["2026-12"]["6"]`), undefined);
  assert.equal(sbSt.$eval(`db["2026-12"].days[6].vals.bank[0]`), 650000, "Staff dayShared child_removed preserves day data");

  // In-flight daySlotRemoved + automatic drain
  sbSt.$eval(`cloudInFlightKeys.add("2026-12/day/8");`);
  stDb.emit("stores/HNI23/months/2026-12/daySlots/0", "child_removed", null, "8");
  assert.equal(sbSt.$eval(`cloudQueuedRemoteNodes["2026-12/daySlots/0/8"]?.kind`), "daySlotRemoved");
  assert.ok(sbSt.$eval(`cloudRemoteDaySlotProjCache["2026-12"]["8"]["0"]`));
  sbSt.$eval(`cloudInFlightKeys.clear();`);

  // Mid-push handleSlotProjSnap & dayStaff/6/0 queueing + automatic drain in finally updating db["2026-12"].days[6]
  const otherDay = sbSt.createEmptyDay();
  otherDay.vals.bank[0] = 650000;
  otherDay.vals.cuoc[0] = 99000;
  const futureDrainTs = sbSt.Date.now() + 5000;
  const drainDb = makeMockFbDb({}, {
    onWrite: async (type, pathStr) => {
      if ((type === "set" || type === "tx") && pathStr.endsWith("/dayStaff/6/0")) {
        stDb.emit("stores/HNI23/months/2026-12/daySlots/0", "child_changed", {
          payload: JSON.stringify(sbSt.extractStaffSlotSlice(otherDay, 0)),
          updatedAt: futureDrainTs,
          clientId: "OTHER"
        }, "6");
        stDb.emit("stores/HNI23/months/2026-12/dayStaff/6/0", "value", {
          payload: JSON.stringify(sbSt.extractStaffSlotSlice(otherDay, 0)),
          updatedAt: futureDrainTs + 1,
          clientId: "OTHER"
        }, "0");
        assert.equal(sbSt.$eval(`cloudQueuedRemoteNodes["2026-12/daySlots/0/6"]?.kind`), "daySlot");
        assert.equal(sbSt.$eval(`cloudQueuedRemoteNodes["2026-12/dayStaff/6/0"]?.kind`), "dayStaff");
        assert.equal(sbSt.$eval(`db["2026-12"].days[6].vals.cuoc[0]`), 0, "Mid-push queued slot update does not mutate db prematurely");
      }
    }
  });
  sbSt.__drainDb = drainDb;
  sbSt.$eval(`
    fbDb = window.__drainDb;
    addStaffPendingSlot("2026-12", 6, 0);
    cloudPendingDirtyKeys.add("2026-12/day/6");
  `);
  await sbSt.pushDirtyChangesToCloud(true);
  assert.equal(sbSt.$eval(`db["2026-12"].days[6].vals.cuoc[0]`), 99000, "finally drains queued daySlots/dayStaff updates into days[6]");
  assert.equal(sbSt.$eval(`db["2026-12"].days[6].vals.bank[0]`), 650000);

  // dayPubRemoved outcome 1: transient read error -> abort without wiping local data
  let verifyReads = 0;
  const errVerifyDb = makeMockFbDb(drainDb.tree, {
    onWrite: async (type, pathStr) => {
      if ((type === "set" || type === "tx") && pathStr.endsWith("/dayStaff/6/0")) {
        stDb.emit("stores/HNI23/months/2026-12/dayPublic", "child_removed", null, "6");
      }
    },
    onOnce: async () => { verifyReads++; throw new Error("network_transient_error"); }
  });
  sbSt.__errVerifyDb = errVerifyDb;
  sbSt.$eval(`
    fbDb = window.__errVerifyDb;
    db["2026-12"].days[6].vals.bank[0] = 660000;
    addStaffPendingSlot("2026-12", 6, 0);
    cloudPendingDirtyKeys.add("2026-12/day/6");
    if (cloudSyncTimer) { clearTimeout(cloudSyncTimer); cloudSyncTimer = null; }
  `);
  await sbSt.pushDirtyChangesToCloud(true);
  await new Promise(r => setTimeout(r, 30));
  assert.ok(verifyReads >= 1, "dayPubRemoved drain attempts server verification");
  assert.equal(sbSt.$eval(`db["2026-12"].days[6].vals.bank[0]`), 660000, "Transient read error on dayPubRemoved aborts without wiping local data");

  // dayPubRemoved outcome 2: dayPublic absent + dayStaff exists -> preserve local & clear cloudRemoteDayPublicCache
  const keepPubDb = makeMockFbDb(drainDb.tree, {
    onWrite: async (type, pathStr) => {
      if ((type === "set" || type === "tx") && pathStr.endsWith("/dayStaff/6/0")) {
        stDb.emit("stores/HNI23/months/2026-12/dayPublic", "child_removed", null, "6");
      }
    }
  });
  sbSt.__keepPubDb = keepPubDb;
  sbSt.$eval(`
    fbDb = window.__keepPubDb;
    cloudRemoteDayPublicCache["2026-12"] = { "6": { payload: "{}" } };
    db["2026-12"].days[6].vals.bank[0] = 670000;
    addStaffPendingSlot("2026-12", 6, 0);
    cloudPendingDirtyKeys.add("2026-12/day/6");
    if (cloudSyncTimer) { clearTimeout(cloudSyncTimer); cloudSyncTimer = null; }
  `);
  await sbSt.pushDirtyChangesToCloud(true);
  await new Promise(r => setTimeout(r, 30));
  assert.equal(sbSt.$eval(`db["2026-12"].days[6].vals.bank[0]`), 670000, "dayPubRemoved with dayStaff present preserves local data");
  assert.equal(sbSt.$eval(`cloudRemoteDayPublicCache["2026-12"]["6"]`), undefined, "dayPubRemoved with dayStaff present clears dayPublic cache");

  // dayPubRemoved outcome 3: dayPublic absent + dayStaff absent -> wipe local data
  const wipePubDb = makeMockFbDb(drainDb.tree, {
    onWrite: async (type, pathStr) => {
      if ((type === "set" || type === "tx") && pathStr.endsWith("/dayStaff/6/0")) {
        stDb.emit("stores/HNI23/months/2026-12/dayPublic", "child_removed", null, "6");
      }
    },
    onOnce: async (pathStr) => {
      if (pathStr.includes("/dayPublic/") || pathStr.includes("/dayStaff/")) wipePubDb.setAt(pathStr, null);
    }
  });
  sbSt.__wipePubDb = wipePubDb;
  sbSt.$eval(`
    fbDb = window.__wipePubDb;
    db["2026-12"].days[6].vals.bank[0] = 680000;
    addStaffPendingSlot("2026-12", 6, 0);
    cloudPendingDirtyKeys.add("2026-12/day/6");
    if (cloudSyncTimer) { clearTimeout(cloudSyncTimer); cloudSyncTimer = null; }
  `);
  await sbSt.pushDirtyChangesToCloud(true);
  await new Promise(r => setTimeout(r, 30));
  assert.equal(sbSt.$eval(`db["2026-12"].days[6].vals.bank[0]`), 0, "dayPubRemoved with both absent wipes local data");
  sbSt.__clearTimers();
});

test("Iter4 P7C-d2: mergeMonthMetaThreeWay and txMetas preserve staff[i].fullName edits alongside concurrent remote staff edits", async (t) => {
  const sb = createSandbox();
  t.after(() => sb.__clearTimers());
  sb.saveCloudCfgToStorage({ apiKey: "AIzaSyTest", databaseURL: "https://test-default-rtdb.asia-southeast1.firebasedatabase.app", storeId: "HNI23" });

  const baseMeta = sb.extractMonthMetaForCloud({});
  const remoteMeta = JSON.parse(JSON.stringify(baseMeta));
  remoteMeta.staff[1].name = "BinhCloud";
  const localMeta = JSON.parse(JSON.stringify(baseMeta));
  localMeta.staff[0].fullName = "Nguyen Van An";

  const mergedUnit = sb.mergeMonthMetaThreeWay(baseMeta, localMeta, remoteMeta);
  assert.equal(mergedUnit.staff[0].fullName, "Nguyen Van An", "mergeMonthMetaThreeWay preserves local staff[0].fullName");
  assert.equal(mergedUnit.staff[1].name, "BinhCloud", "mergeMonthMetaThreeWay preserves remote staff[1].name");

  // Also verify pushDirtyChangesToCloud txMetas end-to-end
  const mockDb = makeMockFbDb({
    stores: {
      HNI23: {
        months: {
          "2026-11": {
            meta: { payload: JSON.stringify(remoteMeta), updatedAt: 200, clientId: "OTHER_MGR" }
          }
        }
      }
    }
  });
  sb.__mockDb = mockDb;
  sb.$eval(`
    fbDb = window.__mockDb;
    cloudUser = { uid: "u-mgr", email: "mgr@hni23.vn" };
    cloudServerRole = "manager";
    cloudServerRoleChecked = true;
    renderTabs = () => {}; renderApp = () => {}; updateAuthButtons = () => {}; updateCloudStatusUI = () => {};
    const m11 = ensureRemoteMonthContainer("2026-11");
    cloudLastSyncedMap["2026-11/meta"] = JSON.stringify(extractMonthMetaForCloud(m11));
    m11.staff[0].fullName = "Nguyen Van An";
    cloudPendingDirtyKeys.add("2026-11/meta");
  `);
  await sb.pushDirtyChangesToCloud(true);
  const pushedMeta = JSON.parse(mockDb.getAt("stores/HNI23/months/2026-11/meta").payload);
  assert.equal(pushedMeta.staff[0].fullName, "Nguyen Van An", "txMetas preserves local fullName on Cloud");
  assert.equal(pushedMeta.staff[1].name, "BinhCloud", "txMetas preserves remote staff[1].name on Cloud");
  sb.__clearTimers();
});

test("Iter4 P1E-c2: offline reset of non-current month + reload + prior month edit + viewing reset month does NOT resurrect meta", async (t) => {
  const sb1 = createSandbox();
  t.after(() => sb1.__clearTimers());
  sb1.saveCloudCfgToStorage({ apiKey: "AIzaSyTest", databaseURL: "https://test-default-rtdb.asia-southeast1.firebasedatabase.app", storeId: "HNI23" });
  sb1.$eval(`
    cloudUser = { uid: "u-reg", email: "admin@hni23.vn" };
    cloudServerRole = "region";
    cloudServerRoleChecked = true;
    cloudConnected = false;
    uiPrompt = async () => "XOA";
    downloadBlobFile = () => {};
    renderTabs = () => {}; renderApp = () => {}; updateAuthButtons = () => {}; updateCloudStatusUI = () => {};
    currentYear = 2026; currentMonth = 10;
    const m10 = ensureMonth();
    m10.staff[0].name = "TenCu10";
    currentMonth = 11;
    const m11 = ensureMonth();
    m11.days[3].vals.erp[0] = 300000;
    currentMonth = 12;
    ensureMonth();
    persistDbToLocalStorage();
  `);
  const failDb = makeMockFbDb({}, { onWrite: async () => { throw new Error("offline"); } });
  sb1.__failDb = failDb;
  sb1.$eval(`fbDb = window.__failDb;`);
  await sb1.finishResetMonth("2026-11");
  assert.ok(sb1.readPendingResetMonths().includes("2026-11"));

  // Simulate offline reload preserving localStorage
  const sb2 = createSandbox();
  t.after(() => sb2.__clearTimers());
  for (const [k, v] of sb1.__ls.entries()) sb2.__ls.set(k, v);
  sb1.__clearTimers();

  const cloudTree = {
    stores: {
      HNI23: {
        roles: { "u-reg": "region" },
        months: {
          "2026-10": { meta: { payload: JSON.stringify(sb2.$eval(`extractMonthMetaForCloud({ staff: [{ name: "TenCu10" }, ...DEFAULT_STAFF.slice(1)] })`)) } },
          "2026-11": { meta: { payload: "{}" }, days: { "3": { payload: "{}" } } }
        }
      }
    }
  };
  const liveDb = makeMockFbDb(cloudTree);
  sb2.__liveDb = liveDb;
  sb2.$eval(`
    renderTabs = () => {}; renderApp = () => {}; updateAuthButtons = () => {}; updateCloudStatusUI = () => {};
    db = loadDB();
    currentYear = 2026; currentMonth = 10;
    const m10 = ensureMonth();
    m10.staff[0].name = "TenMoi10";
    saveDB();
    // Switch to view 2026-11 without editing 2026-11
    currentMonth = 11;
    ensureMonth();
    if (cloudSyncTimer) { clearTimeout(cloudSyncTimer); cloudSyncTimer = null; }
    fbDb = window.__liveDb;
    cloudUser = { uid: "u-reg", email: "admin@hni23.vn" };
    fbAuth = { currentUser: cloudUser, signOut: async () => {} };
    cloudAuthAttemptSeq = 1;
    cloudConnected = true;
  `);
  await sb2.onCloudAuthenticated(false);
  await new Promise(r => setTimeout(r, 380));
  assert.equal(liveDb.getAt("stores/HNI23/months/2026-11"), null, "P1E-c2: viewing empty reset month after prior-month edit must NOT resurrect 2026-11/meta or metaStaff");
  const m10Cloud = JSON.parse(liveDb.getAt("stores/HNI23/months/2026-10/meta").payload);
  assert.equal(m10Cloud.staff[0].name, "TenMoi10", "P1E-c2: 2026-10/meta still pushes TenMoi10");
  sb2.__clearTimers();
});

test("Iter5 P1E-c2-RevertToOldBase: explicit revert, no-arg revert, same-session online view/revert, and Permutation F", async (t) => {
  const setupOfflineResetAndReload = async () => {
    const sb1 = createSandbox();
    t.after(() => sb1.__clearTimers());
    sb1.saveCloudCfgToStorage({ apiKey: "AIzaSyTest", databaseURL: "https://test-default-rtdb.asia-southeast1.firebasedatabase.app", storeId: "HNI23" });
    sb1.$eval(`
      cloudUser = { uid: "u-reg", email: "admin@hni23.vn" };
      cloudServerRole = "region";
      cloudServerRoleChecked = true;
      cloudConnected = false;
      uiPrompt = async () => "XOA";
      downloadBlobFile = () => {};
      renderTabs = () => {}; renderApp = () => {}; updateAuthButtons = () => {}; updateCloudStatusUI = () => {};
      currentYear = 2026; currentMonth = 10;
      const m10 = ensureMonth();
      m10.staff[0].name = "TenCu10";
      currentMonth = 11;
      const m11 = ensureMonth();
      m11.days[3].vals.erp[0] = 300000;
      currentMonth = 12;
      ensureMonth();
      persistDbToLocalStorage();
    `);
    sb1.__failDb = makeMockFbDb({}, { onWrite: async () => { throw new Error("offline"); } });
    sb1.$eval(`fbDb = window.__failDb;`);
    await sb1.finishResetMonth("2026-11");
    const lsEntries = Array.from(sb1.__ls.entries());
    sb1.__clearTimers();
    return lsEntries;
  };

  const makeLiveCloud = (sb) => makeMockFbDb({
    stores: {
      HNI23: {
        roles: { "u-reg": "region" },
        months: {
          "2026-10": { meta: { payload: JSON.stringify(sb.$eval(`extractMonthMetaForCloud({ staff: [{ name: "TenCu10" }, ...DEFAULT_STAFF.slice(1)] })`)) } },
          "2026-11": { meta: { payload: "{}" }, days: { "3": { payload: "{}" } } }
        }
      }
    }
  });

  // Subtest A: Explicit saveDB("2026-11/meta") after revert to TenCu10
  {
    const lsEntries = await setupOfflineResetAndReload();
    const sb2 = createSandbox();
    t.after(() => sb2.__clearTimers());
    for (const [k, v] of lsEntries) sb2.__ls.set(k, v);
    const liveDb = makeLiveCloud(sb2);
    sb2.__liveDb = liveDb;
    sb2.$eval(`
      renderTabs = () => {}; renderApp = () => {}; updateAuthButtons = () => {}; updateCloudStatusUI = () => {};
      db = loadDB();
      currentYear = 2026; currentMonth = 10;
      const m10 = ensureMonth();
      m10.staff[0].name = "TenMoi10";
      saveDB("2026-10/meta");
      currentMonth = 11;
      const m11 = ensureMonth();
      m11.staff[0].name = "TenCu10";
      saveDB("2026-11/meta");
      if (cloudSyncTimer) { clearTimeout(cloudSyncTimer); cloudSyncTimer = null; }
      fbDb = window.__liveDb;
      cloudUser = { uid: "u-reg", email: "admin@hni23.vn" };
      fbAuth = { currentUser: cloudUser, signOut: async () => {} };
      cloudAuthAttemptSeq = 1;
      cloudConnected = true;
    `);
    await sb2.onCloudAuthenticated(false);
    await new Promise(r => setTimeout(r, 380));
    assert.equal(JSON.parse(liveDb.getAt("stores/HNI23/months/2026-10/meta").payload).staff[0].name, "TenMoi10");
    assert.equal(liveDb.getAt("stores/HNI23/months/2026-11/days/3"), null);
    assert.equal(JSON.parse(liveDb.getAt("stores/HNI23/months/2026-11/meta").payload).staff[0].name, "TenCu10");
    assert.equal(JSON.parse(liveDb.getAt("stores/HNI23/months/2026-11/metaStaff").payload).staff[0].name, "TenCu10");
    sb2.__clearTimers();
  }

  // Subtest B: No-arg saveDB() after revert to TenCu10
  {
    const lsEntries = await setupOfflineResetAndReload();
    const sb2 = createSandbox();
    t.after(() => sb2.__clearTimers());
    for (const [k, v] of lsEntries) sb2.__ls.set(k, v);
    const liveDb = makeLiveCloud(sb2);
    sb2.__liveDb = liveDb;
    sb2.$eval(`
      renderTabs = () => {}; renderApp = () => {}; updateAuthButtons = () => {}; updateCloudStatusUI = () => {};
      db = loadDB();
      currentYear = 2026; currentMonth = 10;
      ensureMonth().staff[0].name = "TenMoi10";
      saveDB();
      currentMonth = 11;
      ensureMonth().staff[0].name = "TenCu10";
      saveDB();
      if (cloudSyncTimer) { clearTimeout(cloudSyncTimer); cloudSyncTimer = null; }
      fbDb = window.__liveDb;
      cloudUser = { uid: "u-reg", email: "admin@hni23.vn" };
      fbAuth = { currentUser: cloudUser, signOut: async () => {} };
      cloudAuthAttemptSeq = 1;
      cloudConnected = true;
    `);
    await sb2.onCloudAuthenticated(false);
    await new Promise(r => setTimeout(r, 380));
    assert.equal(liveDb.getAt("stores/HNI23/months/2026-11/days/3"), null);
    assert.equal(JSON.parse(liveDb.getAt("stores/HNI23/months/2026-11/meta").payload).staff[0].name, "TenCu10");
    assert.equal(JSON.parse(liveDb.getAt("stores/HNI23/months/2026-11/metaStaff").payload).staff[0].name, "TenCu10");
    sb2.__clearTimers();
  }

  // Subtest C: Unedited ensureMonth() view + incidental saveDB() stays null (offline reload + same-session online + Permutation F)
  {
    // C1: Offline reload -> edit 2026-10 -> view 2026-11 + incidental saveDB()
    const lsEntries = await setupOfflineResetAndReload();
    const sb2 = createSandbox();
    t.after(() => sb2.__clearTimers());
    for (const [k, v] of lsEntries) sb2.__ls.set(k, v);
    const liveDb = makeLiveCloud(sb2);
    sb2.__liveDb = liveDb;
    sb2.$eval(`
      renderTabs = () => {}; renderApp = () => {}; updateAuthButtons = () => {}; updateCloudStatusUI = () => {};
      db = loadDB();
      currentYear = 2026; currentMonth = 10;
      ensureMonth().staff[0].name = "TenMoi10";
      saveDB();
      currentMonth = 11;
      ensureMonth();
      saveDB();
      if (cloudSyncTimer) { clearTimeout(cloudSyncTimer); cloudSyncTimer = null; }
      fbDb = window.__liveDb;
      cloudUser = { uid: "u-reg", email: "admin@hni23.vn" };
      fbAuth = { currentUser: cloudUser, signOut: async () => {} };
      cloudAuthAttemptSeq = 1;
      cloudConnected = true;
    `);
    await sb2.onCloudAuthenticated(false);
    await new Promise(r => setTimeout(r, 380));
    assert.equal(liveDb.getAt("stores/HNI23/months/2026-11"), null, "Unedited view + incidental saveDB() stays null");
    sb2.__clearTimers();

    // C2: Same-session online reset -> edit 2026-10 -> view 2026-11 + incidental saveDB() stays null -> explicit revert pushes TenCu10
    const sbOnl = createSandbox();
    t.after(() => sbOnl.__clearTimers());
    sbOnl.saveCloudCfgToStorage({ apiKey: "AIzaSyTest", databaseURL: "https://test-default-rtdb.asia-southeast1.firebasedatabase.app", storeId: "HNI23" });
    const onlDb = makeLiveCloud(sbOnl);
    sbOnl.__onlDb = onlDb;
    sbOnl.$eval(`
      fbDb = window.__onlDb;
      cloudUser = { uid: "u-reg", email: "admin@hni23.vn" };
      cloudServerRole = "region";
      cloudServerRoleChecked = true;
      cloudConnected = true;
      uiPrompt = async () => "XOA";
      downloadBlobFile = () => {};
      renderTabs = () => {}; renderApp = () => {}; updateAuthButtons = () => {}; updateCloudStatusUI = () => {};
      currentYear = 2026; currentMonth = 10;
      ensureMonth().staff[0].name = "TenCu10";
      currentMonth = 11;
      ensureMonth().days[3].vals.erp[0] = 300000;
      currentMonth = 12;
      ensureMonth();
      persistDbToLocalStorage();
    `);
    await sbOnl.finishResetMonth("2026-11");
    assert.equal(onlDb.getAt("stores/HNI23/months/2026-11"), null);
    sbOnl.$eval(`
      currentMonth = 10;
      ensureMonth().staff[0].name = "TenMoi10";
      saveDB("2026-10/meta");
      currentMonth = 11;
      ensureMonth();
      saveDB();
      if (cloudSyncTimer) { clearTimeout(cloudSyncTimer); cloudSyncTimer = null; }
    `);
    await sbOnl.pushDirtyChangesToCloud(true);
    assert.equal(onlDb.getAt("stores/HNI23/months/2026-11"), null, "Same-session online view-only 2026-11 stays null");
    sbOnl.$eval(`
      db["2026-11"].staff[0].name = "TenCu10";
      saveDB("2026-11/meta");
      if (cloudSyncTimer) { clearTimeout(cloudSyncTimer); cloudSyncTimer = null; }
    `);
    await sbOnl.pushDirtyChangesToCloud(true);
    assert.equal(JSON.parse(onlDb.getAt("stores/HNI23/months/2026-11/meta").payload).staff[0].name, "TenCu10");
    sbOnl.__clearTimers();

    // C3: Permutation F (view 2026-11 BEFORE editing 2026-10 -> edit 2026-10 + incidental saveDB())
    const lsF = await setupOfflineResetAndReload();
    const sbF = createSandbox();
    t.after(() => sbF.__clearTimers());
    for (const [k, v] of lsF) sbF.__ls.set(k, v);
    const fDb = makeLiveCloud(sbF);
    sbF.__fDb = fDb;
    sbF.$eval(`
      renderTabs = () => {}; renderApp = () => {}; updateAuthButtons = () => {}; updateCloudStatusUI = () => {};
      db = loadDB();
      currentYear = 2026; currentMonth = 11;
      ensureMonth();
      currentMonth = 10;
      ensureMonth().staff[0].name = "TenMoi10";
      saveDB();
      if (cloudSyncTimer) { clearTimeout(cloudSyncTimer); cloudSyncTimer = null; }
      fbDb = window.__fDb;
      cloudUser = { uid: "u-reg", email: "admin@hni23.vn" };
      fbAuth = { currentUser: cloudUser, signOut: async () => {} };
      cloudAuthAttemptSeq = 1;
      cloudConnected = true;
    `);
    await sbF.onCloudAuthenticated(false);
    await new Promise(r => setTimeout(r, 380));
    assert.equal(fDb.getAt("stores/HNI23/months/2026-11"), null, "Permutation F: view-before-edit stays null");
    sbF.__clearTimers();
  }
});

test("Iter6 P1E-c2-RevertToOldBase-ActiveMonthReset: Perm 8 (online & offline-reload), Perm F no-arg saveDB, and unedited active-month reset", async (t) => {
  const makeLiveCloud = (sb) => makeMockFbDb({
    stores: {
      HNI23: {
        roles: { "u-reg": "region" },
        months: {
          "2026-10": { meta: { payload: JSON.stringify(sb.$eval(`extractMonthMetaForCloud({ staff: [{ name: "TenCu10" }, ...DEFAULT_STAFF.slice(1)] })`)) } },
          "2026-11": { meta: { payload: "{}" }, days: { "3": { payload: "{}" } } }
        }
      }
    }
  });

  // 1. Perm 8 (Online active-month reset while currentMonth === 11) + edit 2026-10 -> edit 2026-11 -> no-arg revert -> TenCu10 preserved
  {
    const sb = createSandbox();
    t.after(() => sb.__clearTimers());
    sb.saveCloudCfgToStorage({ apiKey: "AIzaSyTest", databaseURL: "https://test-default-rtdb.asia-southeast1.firebasedatabase.app", storeId: "HNI23" });
    const liveDb = makeLiveCloud(sb);
    sb.__liveDb = liveDb;
    sb.$eval(`
      fbDb = window.__liveDb;
      cloudUser = { uid: "u-reg", email: "admin@hni23.vn" };
      cloudServerRole = "region";
      cloudServerRoleChecked = true;
      cloudConnected = true;
      uiPrompt = async () => "XOA";
      downloadBlobFile = () => {};
      renderTabs = () => {}; renderApp = () => {}; updateAuthButtons = () => {}; updateCloudStatusUI = () => {};
      currentYear = 2026; currentMonth = 10;
      ensureMonth().staff[0].name = "TenCu10";
      currentMonth = 11;
      ensureMonth().days[3].vals.erp[0] = 300000;
      persistDbToLocalStorage();
    `);
    await sb.finishResetMonth("2026-11"); // active month 11
    assert.equal(liveDb.getAt("stores/HNI23/months/2026-11"), null);

    // Edit 2026-10 -> TenMoi10 (no-arg saveDB); active 2026-11 stays unedited -> stays null
    sb.$eval(`
      currentMonth = 10;
      ensureMonth().staff[0].name = "TenMoi10";
      saveDB();
      currentMonth = 11;
      ensureMonth();
      saveDB();
      if (cloudSyncTimer) { clearTimeout(cloudSyncTimer); cloudSyncTimer = null; }
    `);
    await sb.pushDirtyChangesToCloud(true);
    assert.equal(liveDb.getAt("stores/HNI23/months/2026-11"), null, "Perm 8 unedited active-month reset + incidental saveDB() stays null");

    // Edit 2026-11 -> TenMoi10 (no-arg saveDB), then revert -> TenCu10 (no-arg saveDB) -> pushes TenCu10
    sb.$eval(`
      ensureMonth().staff[0].name = "TenMoi10";
      saveDB();
      ensureMonth().staff[0].name = "TenCu10";
      saveDB();
      if (cloudSyncTimer) { clearTimeout(cloudSyncTimer); cloudSyncTimer = null; }
    `);
    await sb.pushDirtyChangesToCloud(true);
    assert.equal(JSON.parse(liveDb.getAt("stores/HNI23/months/2026-11/meta").payload).staff[0].name, "TenCu10", "Perm 8 online: reverted TenCu10 meta preserved on Cloud");
    assert.equal(JSON.parse(liveDb.getAt("stores/HNI23/months/2026-11/metaStaff").payload).staff[0].name, "TenCu10", "Perm 8 online: reverted TenCu10 metaStaff preserved on Cloud");
    sb.__clearTimers();
  }

  // 2. Perm 8 (Offline active-month reset while currentMonth === 11 + reload) + unedited view check + edit->revert check
  {
    const sb1 = createSandbox();
    t.after(() => sb1.__clearTimers());
    sb1.saveCloudCfgToStorage({ apiKey: "AIzaSyTest", databaseURL: "https://test-default-rtdb.asia-southeast1.firebasedatabase.app", storeId: "HNI23" });
    sb1.$eval(`
      cloudUser = { uid: "u-reg", email: "admin@hni23.vn" };
      cloudServerRole = "region";
      cloudServerRoleChecked = true;
      cloudConnected = false;
      uiPrompt = async () => "XOA";
      downloadBlobFile = () => {};
      renderTabs = () => {}; renderApp = () => {}; updateAuthButtons = () => {}; updateCloudStatusUI = () => {};
      currentYear = 2026; currentMonth = 10;
      ensureMonth().staff[0].name = "TenCu10";
      currentMonth = 11;
      ensureMonth().days[3].vals.erp[0] = 300000;
      persistDbToLocalStorage();
    `);
    sb1.__failDb = makeMockFbDb({}, { onWrite: async () => { throw new Error("offline"); } });
    sb1.$eval(`fbDb = window.__failDb;`);
    await sb1.finishResetMonth("2026-11"); // active month 11 offline
    const lsEntries = Array.from(sb1.__ls.entries());
    sb1.__clearTimers();

    // 2a. Offline reload without editing 2026-11 + incidental saveDB() keeps Cloud 2026-11 null
    const sbUnedited = createSandbox();
    t.after(() => sbUnedited.__clearTimers());
    for (const [k, v] of lsEntries) sbUnedited.__ls.set(k, v);
    const liveUneditedDb = makeLiveCloud(sbUnedited);
    sbUnedited.__liveDb = liveUneditedDb;
    sbUnedited.$eval(`
      renderTabs = () => {}; renderApp = () => {}; updateAuthButtons = () => {}; updateCloudStatusUI = () => {};
      db = loadDB();
      currentYear = 2026; currentMonth = 10;
      ensureMonth().staff[0].name = "TenMoi10";
      saveDB();
      currentMonth = 11;
      ensureMonth();
      saveDB();
      if (cloudSyncTimer) { clearTimeout(cloudSyncTimer); cloudSyncTimer = null; }
      fbDb = window.__liveDb;
      cloudUser = { uid: "u-reg", email: "admin@hni23.vn" };
      fbAuth = { currentUser: cloudUser, signOut: async () => {} };
      cloudAuthAttemptSeq = 1;
      cloudConnected = true;
    `);
    await sbUnedited.onCloudAuthenticated(false);
    await new Promise(r => setTimeout(r, 380));
    assert.equal(liveUneditedDb.getAt("stores/HNI23/months/2026-11"), null, "Perm 8 offline-reload unedited active reset stays null");
    // Incidental saveDB() AFTER initial cloud reset commit must STILL stay null
    sbUnedited.$eval(`saveDB(); if (cloudSyncTimer) { clearTimeout(cloudSyncTimer); cloudSyncTimer = null; }`);
    await sbUnedited.pushDirtyChangesToCloud(true);
    assert.equal(liveUneditedDb.getAt("stores/HNI23/months/2026-11"), null, "Post-commit incidental saveDB() keeps 2026-11 null");
    sbUnedited.__clearTimers();

    // 2b. Offline reload + edit 2026-10 -> TenMoi10 + edit 2026-11 -> TenMoi10 (no-arg saveDB) + revert 2026-11 -> TenCu10 (no-arg saveDB)
    const sbReverted = createSandbox();
    t.after(() => sbReverted.__clearTimers());
    for (const [k, v] of lsEntries) sbReverted.__ls.set(k, v);
    const liveRevDb = makeLiveCloud(sbReverted);
    sbReverted.__liveDb = liveRevDb;
    sbReverted.$eval(`
      renderTabs = () => {}; renderApp = () => {}; updateAuthButtons = () => {}; updateCloudStatusUI = () => {};
      db = loadDB();
      currentYear = 2026; currentMonth = 10;
      ensureMonth().staff[0].name = "TenMoi10";
      saveDB();
      currentMonth = 11;
      ensureMonth().staff[0].name = "TenMoi10";
      saveDB();
      ensureMonth().staff[0].name = "TenCu10";
      saveDB();
      if (cloudSyncTimer) { clearTimeout(cloudSyncTimer); cloudSyncTimer = null; }
      fbDb = window.__liveDb;
      cloudUser = { uid: "u-reg", email: "admin@hni23.vn" };
      fbAuth = { currentUser: cloudUser, signOut: async () => {} };
      cloudAuthAttemptSeq = 1;
      cloudConnected = true;
    `);
    await sbReverted.onCloudAuthenticated(false);
    await new Promise(r => setTimeout(r, 380));
    assert.equal(liveRevDb.getAt("stores/HNI23/months/2026-11/days/3"), null);
    assert.equal(JSON.parse(liveRevDb.getAt("stores/HNI23/months/2026-11/meta").payload).staff[0].name, "TenCu10", "Perm 8 offline-reload: reverted TenCu10 preserved on Cloud");
    assert.equal(JSON.parse(liveRevDb.getAt("stores/HNI23/months/2026-11/metaStaff").payload).staff[0].name, "TenCu10");
    sbReverted.__clearTimers();
  }

  // 3. Perm F with no-arg saveDB(): view 2026-11 before editing 2026-10 -> edit 2026-10 -> edit 2026-11 -> TenMoi10 (no-arg) -> revert TenCu10 (no-arg)
  {
    const sb1 = createSandbox();
    t.after(() => sb1.__clearTimers());
    sb1.saveCloudCfgToStorage({ apiKey: "AIzaSyTest", databaseURL: "https://test-default-rtdb.asia-southeast1.firebasedatabase.app", storeId: "HNI23" });
    sb1.$eval(`
      cloudUser = { uid: "u-reg", email: "admin@hni23.vn" };
      cloudServerRole = "region";
      cloudServerRoleChecked = true;
      cloudConnected = false;
      uiPrompt = async () => "XOA";
      downloadBlobFile = () => {};
      renderTabs = () => {}; renderApp = () => {}; updateAuthButtons = () => {}; updateCloudStatusUI = () => {};
      currentYear = 2026; currentMonth = 10;
      ensureMonth().staff[0].name = "TenCu10";
      currentMonth = 11;
      ensureMonth().days[3].vals.erp[0] = 300000;
      currentMonth = 12;
      ensureMonth();
      persistDbToLocalStorage();
    `);
    sb1.__failDb = makeMockFbDb({}, { onWrite: async () => { throw new Error("offline"); } });
    sb1.$eval(`fbDb = window.__failDb;`);
    await sb1.finishResetMonth("2026-11"); // inactive reset while on month 12
    const lsEntries = Array.from(sb1.__ls.entries());
    sb1.__clearTimers();

    const sbF = createSandbox();
    t.after(() => sbF.__clearTimers());
    for (const [k, v] of lsEntries) sbF.__ls.set(k, v);
    const fDb = makeLiveCloud(sbF);
    sbF.__fDb = fDb;
    sbF.$eval(`
      renderTabs = () => {}; renderApp = () => {}; updateAuthButtons = () => {}; updateCloudStatusUI = () => {};
      db = loadDB();
      currentYear = 2026; currentMonth = 11;
      ensureMonth(); // view 2026-11 BEFORE editing 2026-10 (TenCu10)
      currentMonth = 10;
      ensureMonth().staff[0].name = "TenMoi10";
      saveDB(); // incidental no-arg saveDB must keep 2026-11 unedited
      if (cloudSyncTimer) { clearTimeout(cloudSyncTimer); cloudSyncTimer = null; }
      fbDb = window.__fDb;
      cloudUser = { uid: "u-reg", email: "admin@hni23.vn" };
      fbAuth = { currentUser: cloudUser, signOut: async () => {} };
      cloudAuthAttemptSeq = 1;
      cloudConnected = true;
    `);
    await sbF.onCloudAuthenticated(false);
    await new Promise(r => setTimeout(r, 380));
    assert.equal(fDb.getAt("stores/HNI23/months/2026-11"), null, "Perm F: unedited 2026-11 remains null after viewing before 2026-10 edit");

    sbF.$eval(`
      currentMonth = 11;
      ensureMonth().staff[0].name = "TenMoi10";
      saveDB();
      ensureMonth().staff[0].name = "TenCu10";
      saveDB();
      if (cloudSyncTimer) { clearTimeout(cloudSyncTimer); cloudSyncTimer = null; }
    `);
    await sbF.pushDirtyChangesToCloud(true);
    assert.equal(JSON.parse(fDb.getAt("stores/HNI23/months/2026-11/meta").payload).staff[0].name, "TenCu10", "Perm F no-arg saveDB: reverted TenCu10 preserved on Cloud");
    assert.equal(JSON.parse(fDb.getAt("stores/HNI23/months/2026-11/metaStaff").payload).staff[0].name, "TenCu10");
    sbF.__clearTimers();
  }
});
