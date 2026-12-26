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

test("Iter6 P5C-CCQ-Reassign-When-Staff-Added-Manual-Dv098: Staff/Manager mergeDayThreeWay and E2E dayPublic->daySlots->dayShared prevent 55,000 double-count", async (t) => {
  const sbU = createSandbox();
  t.after(() => sbU.__clearTimers());

  const mkCcq = (status, slot) => ([{ id: "ccq_1", label: "CCQ A", amount: 55000, status, assignedStaffIdx: slot, applied: status === "applied" }]);
  const baseDay = sbU.createEmptyDay();
  baseDay.bccsCcqItems = mkCcq("applied", 1);
  baseDay.vals.dv098[1] = 55000;

  const localManualDay = sbU.createEmptyDay();
  localManualDay.bccsCcqItems = mkCcq("applied", 1);
  localManualDay.vals.dv098[1] = 75000; // +20,000 manual on top of 55,000 CCQ without touching bccsCcqItems

  // 1. Staff mode unit: remote reassigned to slot 0, skipped, or removed -> 75,000 - 55,000 = 20,000
  const remoteReassign = sbU.createEmptyDay();
  remoteReassign.bccsCcqItems = mkCcq("applied", 0);
  remoteReassign.vals.dv098[0] = 55000;
  const resStaffReassign = sbU.mergeDayThreeWay(baseDay, localManualDay, remoteReassign, true, [1]);
  assert.equal(resStaffReassign.merged.bccsCcqItems[0].assignedStaffIdx, 0);
  assert.equal(resStaffReassign.merged.vals.dv098[1], 20000, "Staff reassign: 75000 -> 20000");

  const remoteSkipped = sbU.createEmptyDay();
  remoteSkipped.bccsCcqItems = mkCcq("skipped", -1);
  const resStaffSkip = sbU.mergeDayThreeWay(baseDay, localManualDay, remoteSkipped, true, [1]);
  assert.equal(resStaffSkip.merged.bccsCcqItems[0].status, "skipped");
  assert.equal(resStaffSkip.merged.vals.dv098[1], 20000, "Staff skipped: 75000 -> 20000");

  const remoteRemoved = sbU.createEmptyDay();
  remoteRemoved.bccsCcqItems = [];
  const resStaffRemove = sbU.mergeDayThreeWay(baseDay, localManualDay, remoteRemoved, true, [1]);
  assert.equal(resStaffRemove.merged.bccsCcqItems.length, 0);
  assert.equal(resStaffRemove.merged.vals.dv098[1], 20000, "Staff removed: 75000 -> 20000");

  // 1b. Staff mode: local ALREADY unapplied ccq_1 and added +20000 (dv098[1] = 20000) -> must NOT double-subtract
  const localUnappliedWithManual = sbU.createEmptyDay();
  localUnappliedWithManual.bccsCcqItems = mkCcq("pending", -1);
  localUnappliedWithManual.vals.dv098[1] = 20000;
  const resStaffNoDouble = sbU.mergeDayThreeWay(baseDay, localUnappliedWithManual, remoteReassign, true, [1]);
  assert.equal(resStaffNoDouble.merged.vals.dv098[1], 20000, "Staff self-unapply + remote reassign must NOT double-subtract");

  // 1c. Staff mode: unchanged dv098[1]=55000 cleanly yields 0
  const resStaffUnchanged = sbU.mergeDayThreeWay(baseDay, baseDay, remoteReassign, true, [1]);
  assert.equal(resStaffUnchanged.merged.vals.dv098[1], 0, "Staff unchanged dv098 yields 0");

  // 2. Manager mode unit:
  // 2a. local.bccsCcqItems === base.bccsCcqItems ([]) while remote adds ccq_1 -> must preserve remote.bccsCcqItems & anyLocalDiffApplied=false
  const mgrEmpty = sbU.createEmptyDay();
  const resMgrPreserveRemote = sbU.mergeDayThreeWay(mgrEmpty, mgrEmpty, remoteReassign, false, -1);
  assert.equal(resMgrPreserveRemote.merged.bccsCcqItems.length, 1, "Manager preserves remote newly-added CCQ item");
  assert.equal(resMgrPreserveRemote.merged.bccsCcqItems[0].assignedStaffIdx, 0);
  assert.equal(resMgrPreserveRemote.anyLocalDiffApplied, false, "Manager no-op local does not set anyLocalDiffApplied");

  // 2b. Manager mode: base had ccq_1->slot 1, local added +20000 manual (75000) without touching bccsCcqItems, remote reassigned/skipped/removed
  const resMgrReassign = sbU.mergeDayThreeWay(baseDay, localManualDay, remoteReassign, false, -1);
  assert.equal(resMgrReassign.merged.bccsCcqItems[0].assignedStaffIdx, 0);
  assert.equal(resMgrReassign.merged.vals.dv098[1], 20000, "Manager reassign: 75000 -> 20000");
  assert.equal(resMgrReassign.merged.vals.dv098[0], 55000);
  const resMgrSkip = sbU.mergeDayThreeWay(baseDay, localManualDay, remoteSkipped, false, -1);
  assert.equal(resMgrSkip.merged.vals.dv098[1], 20000, "Manager skipped: 75000 -> 20000");
  const resMgrRemove = sbU.mergeDayThreeWay(baseDay, localManualDay, remoteRemoved, false, -1);
  assert.equal(resMgrRemove.merged.vals.dv098[1], 20000, "Manager removed: 75000 -> 20000");
  sbU.__clearTimers();

  // 3. End-to-end: dayPublic -> daySlots/1 -> dayShared -> pushDirtyChangesToCloud across reassign, skipped, removed, and unchanged
  const runE2eScenario = async (remoteDayObj, localDvBefore, expectedDvAfter) => {
    const sb = createSandbox();
    t.after(() => sb.__clearTimers());
    sb.saveCloudCfgToStorage({ apiKey: "AIzaSyTest", databaseURL: "https://test-default-rtdb.asia-southeast1.firebasedatabase.app", storeId: "HNI23" });
    const pubPayload = JSON.stringify(sb.extractDayPublicForCloud(remoteDayObj));
    const slot1Payload = JSON.stringify(sb.extractStaffSlotSlice(remoteDayObj, 1));
    const shPayload = JSON.stringify(sb.extractSharedDaySlice(remoteDayObj));

    const cloudDb = makeMockFbDb({
      stores: {
        HNI23: {
          months: {
            "2026-12": {
              days: { "6": { payload: JSON.stringify(sb.extractDayForCloud(remoteDayObj)), updatedAt: 300, clientId: "MGR" } },
              dayPublic: { "6": { payload: pubPayload, updatedAt: 300, clientId: "MGR" } },
              daySlots: { "1": { "6": { payload: slot1Payload, updatedAt: 300, clientId: "MGR" } } },
              dayShared: { "6": { payload: shPayload, updatedAt: 300, clientId: "MGR", byManager: true } }
            }
          }
        }
      }
    });
    sb.__cloudDb = cloudDb;
    sb.$eval(`
      fbDb = window.__cloudDb;
      cloudUser = { uid: "u-st1", email: "s1@hni23.vn" };
      cloudServerRole = "staff";
      cloudServerRoleChecked = true;
      cloudStaffPinnedSlot = 1;
      cloudConnected = true;
      currentYear = 2026; currentMonth = 12; currentTab = "day-6";
      renderTabs = () => {}; renderApp = () => {}; updateAuthButtons = () => {}; updateCloudStatusUI = () => {};
      const m = ensureMonth();
      m.staff[0] = { name: "An", fullName: "An", erpCode: "", erpHashes: [computeErpTokenHash("111111")], bccs: "" };
      m.staff[1] = { name: "Binh", fullName: "Binh", erpCode: "", erpHashes: [computeErpTokenHash("222222")], bccs: "" };
      staffSelfEditCtx.erpCode = "222222";
      m.days[6].bccsCcqItems = [{ id: "ccq_1", label: "CCQ A", amount: 55000, status: "applied", assignedStaffIdx: 1, applied: true }];
      m.days[6].vals.dv098[1] = 55000;
      cloudLastSyncedMap["2026-12/day/6"] = JSON.stringify(extractDayForCloud(m.days[6]));
      if (${localDvBefore} !== 55000) {
        m.days[6].vals.dv098[1] = ${localDvBefore};
        addStaffPendingSlot("2026-12", 6, 1);
      }
      attachCloudRealtimeListeners();
    `);
    await sb.syncActiveStaffSlotFromCloud("2026-12", 1, { attachOnly: true, force: true });
    cloudDb.emit("stores/HNI23/months/2026-12/dayPublic", "child_added", cloudDb.getAt("stores/HNI23/months/2026-12/dayPublic/6"), "6");
    cloudDb.emit("stores/HNI23/months/2026-12/daySlots/1", "child_added", cloudDb.getAt("stores/HNI23/months/2026-12/daySlots/1/6"), "6");
    cloudDb.emit("stores/HNI23/months/2026-12/dayShared", "child_added", cloudDb.getAt("stores/HNI23/months/2026-12/dayShared/6"), "6");
    if (localDvBefore !== 55000) {
      sb.$eval(`cloudPendingDirtyKeys.add("2026-12/day/6"); if (cloudSyncTimer) { clearTimeout(cloudSyncTimer); cloudSyncTimer = null; }`);
      await sb.pushDirtyChangesToCloud(true);
    }
    assert.equal(sb.$eval(`db["2026-12"].days[6].vals.dv098[1]`), expectedDvAfter);
    if (expectedDvAfter > 0) {
      const pushedNode = cloudDb.getAt("stores/HNI23/months/2026-12/dayStaff/6/1");
      assert.ok(pushedNode, "dayStaff/6/1 pushed with net manual dv098");
      assert.equal(JSON.parse(pushedNode.payload).vals.dv098, expectedDvAfter);
    }
    sb.__clearTimers();
  };

  await runE2eScenario(remoteReassign, 75000, 20000);
  await runE2eScenario(remoteSkipped, 75000, 20000);
  await runE2eScenario(remoteRemoved, 75000, 20000);
  await runE2eScenario(remoteReassign, 55000, 0);
});

test("Iter6 P5C-EmptyDayStaff-With-EmptyDaySlotsProjection: skips redundant dayStaff/6/1 when daySlots/1/6 matches, absorbs bank=500000, and still writes when local cuoc=10000", async (t) => {
  // Case 1: Empty daySlots/1/6 projection + dayStaff/6/1 === null + rejected CCQ -> dayStaff/6/1 stays null & cache not fabricated
  {
    const sb = createSandbox();
    t.after(() => sb.__clearTimers());
    sb.saveCloudCfgToStorage({ apiKey: "AIzaSyTest", databaseURL: "https://test-default-rtdb.asia-southeast1.firebasedatabase.app", storeId: "HNI23" });
    const winDay = sb.createEmptyDay();
    winDay.bccsCcqItems = [{ id: "ccq_1", label: "CCQ A", amount: 55000, status: "applied", assignedStaffIdx: 0, applied: true }];
    winDay.vals.dv098[0] = 55000;
    const cloudDb = makeMockFbDb({
      stores: {
        HNI23: {
          months: {
            "2026-12": {
              days: { "6": { payload: JSON.stringify(sb.extractDayForCloud(winDay)), updatedAt: 200, clientId: "MGR" } },
              dayPublic: { "6": { payload: JSON.stringify(sb.extractDayPublicForCloud(winDay)), updatedAt: 200, clientId: "MGR" } },
              daySlots: { "1": { "6": { payload: JSON.stringify(sb.extractStaffSlotSlice(winDay, 1)), updatedAt: 200, clientId: "MGR" } } },
              dayShared: { "6": { payload: JSON.stringify(sb.extractSharedDaySlice(winDay)), updatedAt: 200, clientId: "MGR", byManager: true } }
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
    assert.equal(cloudDb.getAt("stores/HNI23/months/2026-12/dayStaff/6/1"), null, "Empty daySlots/1/6 must NOT cause creation of empty dayStaff/6/1");
    assert.equal(sb.$eval(`cloudRemoteDayStaffCache?.["2026-12"]?.["6"]?.["1"]`), undefined, "Must NOT fabricate cloudRemoteDayStaffCache entry when dayStaff/6/1 is null");
    assert.equal(sb.$eval(`db["2026-12"].days[6].vals.dv098[1]`), 0);
    assert.equal(JSON.parse(cloudDb.getAt("stores/HNI23/months/2026-12/dayStaff/6/0").payload).vals.bank, 10000);
    sb.__clearTimers();
  }

  // Case 2: daySlots/1/6 has bank=500000 (Manager pushed) + dayStaff/6/1 === null + Staff 1 had ONLY rejected CCQ -> dayStaff/6/1 stays null AND local db absorbs bank=500000
  {
    const sb = createSandbox();
    t.after(() => sb.__clearTimers());
    sb.saveCloudCfgToStorage({ apiKey: "AIzaSyTest", databaseURL: "https://test-default-rtdb.asia-southeast1.firebasedatabase.app", storeId: "HNI23" });
    const mgrDay = sb.createEmptyDay();
    mgrDay.bccsCcqItems = [{ id: "ccq_1", label: "CCQ A", amount: 55000, status: "applied", assignedStaffIdx: 0, applied: true }];
    mgrDay.vals.dv098[0] = 55000;
    mgrDay.vals.bank[1] = 500000;
    const cloudDb = makeMockFbDb({
      stores: {
        HNI23: {
          months: {
            "2026-12": {
              days: { "6": { payload: JSON.stringify(sb.extractDayForCloud(mgrDay)), updatedAt: 300, clientId: "MGR" } },
              dayPublic: { "6": { payload: JSON.stringify(sb.extractDayPublicForCloud(mgrDay)), updatedAt: 300, clientId: "MGR" } },
              daySlots: { "1": { "6": { payload: JSON.stringify(sb.extractStaffSlotSlice(mgrDay, 1)), updatedAt: 300, clientId: "MGR" } } },
              dayShared: { "6": { payload: JSON.stringify(sb.extractSharedDaySlice(mgrDay)), updatedAt: 300, clientId: "MGR", byManager: true } }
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
      staffSelfEditCtx.erpCode = "222222";
      m.days[6].bccsCcqItems = [{ id: "ccq_1", label: "CCQ A", amount: 55000, status: "applied", assignedStaffIdx: 1, applied: true }];
      m.days[6].vals.dv098[1] = 55000;
      addStaffPendingSlot("2026-12", 6, 1);
      cloudPendingDirtyKeys.add("2026-12/day/6");
    `);
    await sb.pushDirtyChangesToCloud(true);
    assert.equal(cloudDb.getAt("stores/HNI23/months/2026-12/dayStaff/6/1"), null, "dayStaff/6/1 stays null when matching Manager daySlots/1/6 bank=500000");
    assert.equal(sb.$eval(`cloudRemoteDayStaffCache?.["2026-12"]?.["6"]?.["1"]`), undefined);
    assert.equal(sb.$eval(`db["2026-12"].days[6].vals.bank[1]`), 500000, "Local db absorbs Manager bank=500000 from daySlots/1/6");
    assert.equal(sb.$eval(`db["2026-12"].days[6].vals.dv098[1]`), 0);
    sb.__clearTimers();
  }

  // Case 3: daySlots/1/6 has bank=500000 + Staff 1 has local cuoc=10000 + rejected CCQ -> dayStaff/6/1 IS created with bank=500000, cuoc=10000, dv098=0
  {
    const sb = createSandbox();
    t.after(() => sb.__clearTimers());
    sb.saveCloudCfgToStorage({ apiKey: "AIzaSyTest", databaseURL: "https://test-default-rtdb.asia-southeast1.firebasedatabase.app", storeId: "HNI23" });
    const mgrDay = sb.createEmptyDay();
    mgrDay.bccsCcqItems = [{ id: "ccq_1", label: "CCQ A", amount: 55000, status: "applied", assignedStaffIdx: 0, applied: true }];
    mgrDay.vals.dv098[0] = 55000;
    mgrDay.vals.bank[1] = 500000;
    const cloudDb = makeMockFbDb({
      stores: {
        HNI23: {
          months: {
            "2026-12": {
              days: { "6": { payload: JSON.stringify(sb.extractDayForCloud(mgrDay)), updatedAt: 300, clientId: "MGR" } },
              dayPublic: { "6": { payload: JSON.stringify(sb.extractDayPublicForCloud(mgrDay)), updatedAt: 300, clientId: "MGR" } },
              daySlots: { "1": { "6": { payload: JSON.stringify(sb.extractStaffSlotSlice(mgrDay, 1)), updatedAt: 300, clientId: "MGR" } } },
              dayShared: { "6": { payload: JSON.stringify(sb.extractSharedDaySlice(mgrDay)), updatedAt: 300, clientId: "MGR", byManager: true } }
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
      staffSelfEditCtx.erpCode = "222222";
      m.days[6].bccsCcqItems = [{ id: "ccq_1", label: "CCQ A", amount: 55000, status: "applied", assignedStaffIdx: 1, applied: true }];
      m.days[6].vals.dv098[1] = 55000;
      m.days[6].vals.cuoc[1] = 10000;
      addStaffPendingSlot("2026-12", 6, 1);
      cloudPendingDirtyKeys.add("2026-12/day/6");
    `);
    await sb.pushDirtyChangesToCloud(true);
    const createdNode = cloudDb.getAt("stores/HNI23/months/2026-12/dayStaff/6/1");
    assert.ok(createdNode, "dayStaff/6/1 IS created when Staff 1 has local cuoc=10000");
    const vals = JSON.parse(createdNode.payload).vals;
    assert.equal(vals.bank, 500000);
    assert.equal(vals.cuoc, 10000);
    assert.equal(vals.dv098 || 0, 0);
    sb.__clearTimers();
  }
});

test("V12.1 M2-Open-1..3: dayLog CCQ rejection without zombie node, post-absorb base sync, and reload-safe online active reset", async (t) => {
  // 1. M2-Open-1: real UI dayLog + rejected CCQ does NOT create zombie dayStaff/6/1 (with or without daySlots/1/6)
  for (const withDaySlots of [true, false]) {
    const sb = createSandbox();
    t.after(() => sb.__clearTimers());
    sb.saveCloudCfgToStorage({ apiKey: "AIzaSyTest", databaseURL: "https://test-default-rtdb.asia-southeast1.firebasedatabase.app", storeId: "HNI23" });
    const seedMonths = {
      "2026-12": {
        metaStaff: { payload: JSON.stringify({ staff: sb.$eval(`DEFAULT_STAFF`) }), updatedAt: 100, updatedBy: "ql@hni23.vn", clientId: "mgr" },
        dayPublic: { "6": { payload: JSON.stringify({ vals: {}, locked: false }), updatedAt: 100, updatedBy: "ql@hni23.vn", clientId: "mgr", locked: false } },
        dayShared: {
          "6": {
            payload: JSON.stringify({
              ckDvReport: null, sharedReports: {}, cardPool: [],
              bccsCcqItems: [{ id: "ccq_1", name: "Binh", amount: 55000, assignedStaffIdx: 0, status: "applied", decidedBy: "ql@hni23.vn", decidedAt: 200, byManager: true }]
            }),
            updatedAt: 200, updatedBy: "ql@hni23.vn", clientId: "mgr", byManager: true
          }
        },
        ...(withDaySlots ? { daySlots: { "1": { "6": { payload: JSON.stringify(sb.$eval(`extractStaffSlotSlice(createEmptyDay(), 1)`)), updatedAt: 200, slotMergedAt: 0, updatedBy: "ql@hni23.vn", clientId: "mgr" } } } } : {})
      }
    };
    const liveDb = makeMockFbDb({
      stores: { HNI23: { roles: { "u-s1": "staff" }, staffSlots: { "u-s1": "1" }, months: seedMonths } }
    });
    sb.__liveDb = liveDb;
    sb.$eval(`
      fbDb = window.__liveDb;
      cloudUser = { uid: "u-s1", email: "s1@hni23.vn" };
      cloudServerRole = "staff"; cloudServerRoleChecked = true; cloudStaffPinnedSlot = 1; cloudConnected = true;
      renderTabs = () => {}; renderApp = () => {}; updateAuthButtons = () => {}; updateCloudStatusUI = () => {};
      showQuickToast = () => {}; alert = () => {};
      currentYear = 2026; currentMonth = 12; currentTab = "day-6";
      const d = ensureMonth().days[6];
      d.bccsCcqItems = [{ id: "ccq_1", name: "Binh", amount: 55000, assignedStaffIdx: -1, status: "pending" }];
      cloudLastSyncedMap["2026-12/day/6"] = JSON.stringify(extractDayForCloud(d));
      d.bccsCcqItems[0].assignedStaffIdx = 1;
      d.bccsCcqItems[0].status = "applied";
      d.vals.dv098[1] = 55000;
      addDayActivityLog(6, "📡 [NV chọn CCQ] +55.000đ → DV 098 (Binh)");
      addStaffPendingSlot("2026-12", 6, 1);
      saveDB("2026-12/day/6");
      if (cloudSyncTimer) { clearTimeout(cloudSyncTimer); cloudSyncTimer = null; }
    `);
    await sb.pushDirtyChangesToCloud(true);
    assert.equal(liveDb.getAt("stores/HNI23/months/2026-12/dayStaff/6/1"), null, `withDaySlots=${withDaySlots}: rejected CCQ + dayLog must NOT create zombie dayStaff/6/1`);
    assert.equal(sb.$eval(`ensureMonth().days[6].vals.dv098[1]`), 0);
    sb.__clearTimers();
  }

  // 2. M2-Open-2: absorbed daySlots (bank=500000) during rejected CCQ push updates cloudLastSyncedMap so Manager's 900000 wins cleanly
  {
    const sb = createSandbox();
    t.after(() => sb.__clearTimers());
    sb.saveCloudCfgToStorage({ apiKey: "AIzaSyTest", databaseURL: "https://test-default-rtdb.asia-southeast1.firebasedatabase.app", storeId: "HNI23" });
    const d500 = sb.$eval(`(() => { const d=createEmptyDay(); d.vals.bank[1]=500000; return extractStaffSlotSlice(d, 1); })()`);
    const liveDb = makeMockFbDb({
      stores: {
        HNI23: {
          roles: { "u-s1": "staff" },
          staffSlots: { "u-s1": "1" },
          months: {
            "2026-12": {
              metaStaff: { payload: JSON.stringify({ staff: sb.$eval(`DEFAULT_STAFF`) }), updatedAt: 100, updatedBy: "ql@hni23.vn", clientId: "mgr" },
              dayPublic: { "6": { payload: JSON.stringify({ vals: {}, locked: false }), updatedAt: 200, updatedBy: "ql@hni23.vn", clientId: "mgr", locked: false } },
              daySlots: { "1": { "6": { payload: JSON.stringify(d500), updatedAt: 200, slotMergedAt: 200, updatedBy: "ql@hni23.vn", clientId: "mgr" } } },
              dayShared: {
                "6": {
                  payload: JSON.stringify({
                    ckDvReport: null, sharedReports: {}, cardPool: [],
                    bccsCcqItems: [{ id: "ccq_1", name: "Binh", amount: 55000, assignedStaffIdx: 0, status: "applied", decidedBy: "ql@hni23.vn", decidedAt: 200, byManager: true }]
                  }),
                  updatedAt: 200, updatedBy: "ql@hni23.vn", clientId: "mgr", byManager: true
                }
              }
            }
          }
        }
      }
    });
    sb.__liveDb = liveDb;
    sb.$eval(`(() => {
      fbDb = window.__liveDb;
      cloudUser = { uid: "u-s1", email: "s1@hni23.vn" };
      cloudServerRole = "staff"; cloudServerRoleChecked = true; cloudStaffPinnedSlot = 1; cloudConnected = true;
      renderTabs = () => {}; renderApp = () => {}; updateAuthButtons = () => {}; updateCloudStatusUI = () => {};
      showQuickToast = () => {}; alert = () => {};
      currentYear = 2026; currentMonth = 12; currentTab = "day-6";
      const d = ensureMonth().days[6];
      d.bccsCcqItems = [{ id: "ccq_1", name: "Binh", amount: 55000, assignedStaffIdx: -1, status: "pending" }];
      cloudLastSyncedMap["2026-12/day/6"] = JSON.stringify(extractDayForCloud(d));
      d.bccsCcqItems[0].assignedStaffIdx = 1;
      d.bccsCcqItems[0].status = "applied";
      d.vals.dv098[1] = 55000;
      addStaffPendingSlot("2026-12", 6, 1);
      saveDB("2026-12/day/6");
      if (cloudSyncTimer) { clearTimeout(cloudSyncTimer); cloudSyncTimer = null; }
    })()`);
    await sb.pushDirtyChangesToCloud(true);
    assert.equal(sb.$eval(`ensureMonth().days[6].vals.bank[1]`), 500000);
    assert.equal(sb.$eval(`JSON.parse(cloudLastSyncedMap["2026-12/day/6"]).vals.bank[1]`), 500000);

    const d900 = sb.$eval(`(() => { const d=createEmptyDay(); d.vals.bank[1]=900000; return extractStaffSlotSlice(d, 1); })()`);
    sb.applyRemoteDaySlotProjectionNode("2026-12", "6", 1, {
      payload: JSON.stringify(d900), updatedAt: 400, slotMergedAt: 400, updatedBy: "ql@hni23.vn", clientId: "mgr"
    });
    assert.equal(sb.$eval(`ensureMonth().days[6].vals.bank[1]`), 900000, "Manager update 900000 must apply cleanly without reverting to absorbed 500000");
    sb.__clearTimers();
  }

  // 3. M2-Open-3: online active-month reset survives page reload when prior month changes (Scenarios A & B) and still pushes explicit revert
  {
    const sb1 = createSandbox();
    t.after(() => sb1.__clearTimers());
    sb1.saveCloudCfgToStorage({ apiKey: "AIzaSyTest", databaseURL: "https://test-default-rtdb.asia-southeast1.firebasedatabase.app", storeId: "HNI23" });
    const liveDb = makeMockFbDb({
      stores: {
        HNI23: {
          roles: { "u-reg": "region" },
          months: {
            "2026-10": { meta: { payload: JSON.stringify(sb1.$eval(`extractMonthMetaForCloud({ staff: [{ name: "TenCu10" }, ...DEFAULT_STAFF.slice(1)] })`)) } },
            "2026-11": { meta: { payload: "{}" }, days: { "3": { payload: "{}" } } }
          }
        }
      }
    });
    sb1.__liveDb = liveDb;
    sb1.$eval(`
      fbDb = window.__liveDb;
      cloudUser = { uid: "u-reg", email: "admin@hni23.vn" };
      cloudServerRole = "region"; cloudServerRoleChecked = true; cloudConnected = true;
      uiPrompt = async () => "XOA"; downloadBlobFile = () => {};
      renderTabs = () => {}; renderApp = () => {}; updateAuthButtons = () => {}; updateCloudStatusUI = () => {};
      currentYear = 2026; currentMonth = 10;
      ensureMonth().staff[0].name = "TenCu10";
      currentMonth = 11;
      ensureMonth().days[3].vals.erp[0] = 300000;
      persistDbToLocalStorage();
    `);
    await sb1.finishResetMonth("2026-11");
    assert.equal(liveDb.getAt("stores/HNI23/months/2026-11"), null);
    sb1.$eval(`
      currentMonth = 10;
      ensureMonth().staff[0].name = "TenMoi10";
      saveDB();
      if (cloudSyncTimer) { clearTimeout(cloudSyncTimer); cloudSyncTimer = null; }
    `);
    await sb1.pushDirtyChangesToCloud(true);
    assert.equal(liveDb.getAt("stores/HNI23/months/2026-11"), null);
    const lsSnap = Array.from(sb1.__ls.entries());
    sb1.__clearTimers();

    const sb2 = createSandbox();
    t.after(() => sb2.__clearTimers());
    for (const [k, v] of lsSnap) sb2.__ls.set(k, v);
    sb2.__liveDb = liveDb;
    sb2.$eval(`
      renderTabs = () => {}; renderApp = () => {}; updateAuthButtons = () => {}; updateCloudStatusUI = () => {};
      db = loadDB();
      fbDb = window.__liveDb;
      cloudUser = { uid: "u-reg", email: "admin@hni23.vn" };
      fbAuth = { currentUser: cloudUser, signOut: async () => {} };
      cloudAuthAttemptSeq = 1; cloudConnected = true;
    `);
    await sb2.onCloudAuthenticated(false);
    await new Promise(r => setTimeout(r, 380));
    assert.equal(liveDb.getAt("stores/HNI23/months/2026-11"), null, "Reload after online active reset + prior month edit must NOT resurrect 2026-11");

    sb2.$eval(`
      currentYear = 2026; currentMonth = 10;
      ensureMonth().staff[0].name = "TenMoi2_10";
      saveDB();
      if (cloudSyncTimer) { clearTimeout(cloudSyncTimer); cloudSyncTimer = null; }
    `);
    await sb2.pushDirtyChangesToCloud(true);
    assert.equal(liveDb.getAt("stores/HNI23/months/2026-11"), null, "Subsequent 2026-10 edit post-reload must still keep unedited 2026-11 null");

    sb2.$eval(`
      currentMonth = 11;
      ensureMonth().staff[0].name = "TenMoi11";
      saveDB();
      ensureMonth().staff[0].name = "TenCu10";
      saveDB();
      if (cloudSyncTimer) { clearTimeout(cloudSyncTimer); cloudSyncTimer = null; }
    `);
    await sb2.pushDirtyChangesToCloud(true);
    assert.equal(JSON.parse(liveDb.getAt("stores/HNI23/months/2026-11/meta").payload).staff[0].name, "TenCu10", "Explicit edit + revert on 2026-11 still pushes TenCu10");
    sb2.__clearTimers();
  }
});

test("M2-V12.3-KIOSK-MERGE-1: finalizeStaffDayMerge preserves pending denoms & staffConfirms after lockStaffSelfEditNow on shared kiosk", (t) => {
  const sb = createSandbox();
  t.after(() => sb.__clearTimers());
  sb.saveCloudCfgToStorage({ apiKey: "AIzaSyTest", databaseURL: "https://test-default-rtdb.asia-southeast1.firebasedatabase.app", storeId: "HNI23" });
  sb.$eval(`
    cloudUser = { uid: "u-kiosk", email: "nv.phuong@hni23.vn" };
    cloudServerRole = "staff";
    cloudServerRoleChecked = true;
    cloudStaffPinnedSlot = "*";
    currentYear = 2026; currentMonth = 12; currentTab = "day-6";
    const m = ensureMonth();
    m.staff[2] = { name: "Trang", fullName: "Nguyễn Thu Trang", erpCode: "", erpHashes: [computeErpTokenHash("700101")], bccs: "" };
    const baseDay = createEmptyDay();
    baseDay.vals.erp[2] = 3000000;
    baseDay.staffDenoms[2][0] = 6;
    cloudLastSyncedMap["2026-12/day/6"] = JSON.stringify(extractDayForCloud(baseDay));

    m.days[6].vals.erp[2] = 3000000;
    m.days[6].staffDenoms[2][0] = 6;
    m.days[6].staffConfirms[2] = { ts: 1000, time: "21:30", who: "nv@hni23.vn", sig: "3000000|3000000" };
    staffSelfEditCtx.erpCode = "700101";
    recordStaffPendingFromDirty("2026-12/day/6");
    lockStaffSelfEditNow(true);
  `);

  sb.applyRemoteDayPublicNode("2026-12", "6", {
    payload: JSON.stringify(sb.extractDayPublicForCloud(sb.createEmptyDay())),
    updatedAt: 2000
  });
  assert.equal(sb.$eval(`db["2026-12"].days[6].staffDenoms[2][0]`), 6, "pending denoms must survive dayPublic echo after lockStaffSelfEditNow");
  assert.equal(sb.$eval(`db["2026-12"].days[6].staffConfirms[2]?.sig`), "3000000|3000000", "pending staffConfirm must survive dayPublic echo after lockStaffSelfEditNow");
});

test("M2-V12.3-STALE-PROJ-RACE-1: Staff ignores stale daySlots when Manager deletes dayStaff before projection & Manager updates daySlots before deleting dayStaff", async (t) => {
  // Part (a): Staff commits denoms -> Manager deletes dayStaff while daySlots still holds pre-merge updatedAt/slotMergedAt=0 -> Staff confirms -> denoms MUST NOT revert to 0
  const sbSt = createSandbox();
  t.after(() => sbSt.__clearTimers());
  sbSt.saveCloudCfgToStorage({ apiKey: "AIzaSyTest", databaseURL: "https://test-default-rtdb.asia-southeast1.firebasedatabase.app", storeId: "HNI23" });

  const staleDay = sbSt.createEmptyDay();
  staleDay.vals.erp[4] = 2000000;
  const staleSliceStr = JSON.stringify(sbSt.extractStaffSlotSlice(staleDay, 4));
  const stDb = makeMockFbDb({
    stores: {
      HNI23: {
        months: {
          "2026-12": {
            daySlots: {
              "4": {
                "6": { payload: staleSliceStr, updatedAt: 1000, slotMergedAt: 0, clientId: "MGR0" }
              }
            }
          }
        }
      }
    }
  });
  sbSt.__stDb = stDb;
  sbSt.$eval(`
    fbDb = window.__stDb;
    cloudUser = { uid: "u-kiosk", email: "nv.phuong@hni23.vn" };
    cloudServerRole = "staff";
    cloudServerRoleChecked = true;
    cloudStaffPinnedSlot = "*";
    currentYear = 2026; currentMonth = 12; currentTab = "day-6";
    renderTabs = () => {}; renderApp = () => {}; updateAuthButtons = () => {}; updateCloudStatusUI = () => {};
    const m = ensureMonth();
    m.staff[4] = { name: "Phương", fullName: "Đinh Thanh Phương", erpCode: "", erpHashes: [computeErpTokenHash("849901")], bccs: "" };
    m.days[6].vals.erp[4] = 2000000;
    cloudLastSyncedMap["2026-12/day/6"] = JSON.stringify(extractDayForCloud(m.days[6]));
    staffSelfEditCtx.erpCode = "849901";
    m.days[6].staffDenoms[4][0] = 4;
    recordStaffPendingFromDirty("2026-12/day/6");
    cloudPendingDirtyKeys.add("2026-12/day/6");
  `);
  await sbSt.pushDirtyChangesToCloud(true);
  assert.equal(JSON.parse(stDb.getAt("stores/HNI23/months/2026-12/dayStaff/6/4").payload).staffDenoms[0], 4);

  // Simulate Manager absorbing & deleting dayStaff/6/4 BEFORE Manager updates daySlots/4/6 (daySlots/4/6 still has updatedAt: 1000, slotMergedAt: 0)
  stDb.setAt("stores/HNI23/months/2026-12/dayStaff/6/4", null);
  sbSt.$eval(`
    db["2026-12"].days[6].staffConfirms[4] = { ts: 9000, time: "22:30", who: "nv.phuong@hni23.vn", sig: "2000000|2000000" };
    recordStaffPendingFromDirty("2026-12/day/6");
    cloudPendingDirtyKeys.add("2026-12/day/6");
  `);
  await sbSt.pushDirtyChangesToCloud(true);
  const pushedAfterConfirm = JSON.parse(stDb.getAt("stores/HNI23/months/2026-12/dayStaff/6/4").payload);
  assert.equal(pushedAfterConfirm.staffDenoms[0], 4, "RTDB dayStaff/6/4 must preserve staffDenoms=4 against stale daySlots fallback");
  assert.equal(pushedAfterConfirm.staffConfirm?.sig, "2000000|2000000", "RTDB dayStaff/6/4 must carry confirm sig");
  assert.equal(sbSt.$eval(`db["2026-12"].days[6].staffDenoms[4][0]`), 4, "Local db must preserve staffDenoms=4");
  assert.equal(sbSt.$eval(`db["2026-12"].days[6].staffConfirms[4]?.sig`), "2000000|2000000", "Local db must preserve staffConfirm");

  // Part (b): Manager writes updated daySlots projection BEFORE deleting absorbed dayStaff slots
  const sbMgr = createSandbox();
  t.after(() => sbMgr.__clearTimers());
  sbMgr.saveCloudCfgToStorage({ apiKey: "AIzaSyTest", databaseURL: "https://test-default-rtdb.asia-southeast1.firebasedatabase.app", storeId: "HNI23" });
  const baseDay = sbMgr.createEmptyDay();
  baseDay.vals.erp[4] = 2000000;
  const stDay = sbMgr.createEmptyDay();
  stDay.vals.erp[4] = 2000000;
  stDay.staffDenoms[4][0] = 4;
  const mgrDb = makeMockFbDb({
    stores: {
      HNI23: {
        months: {
          "2026-12": {
            days: { "6": { payload: JSON.stringify(sbMgr.extractDayForCloud(baseDay)), updatedAt: 100, clientId: "MGR0" } },
            dayStaff: {
              "6": { "4": { payload: JSON.stringify(sbMgr.extractStaffSlotSlice(stDay, 4)), updatedAt: 500, clientId: "ST4", slot: 4 } }
            }
          }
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
    m.days[6].vals.erp[4] = 2000000;
    cloudLastSyncedMap["2026-12/day/6"] = JSON.stringify(extractDayForCloud(m.days[6]));
    m.days[6].staffDenoms[4][0] = 4;
    m.days[6].slotMergedAt = { "4": 600 };
    cloudPendingDirtyKeys.add("2026-12/day/6");
  `);
  await sbMgr.pushDirtyChangesToCloud(true);
  const projUpdateIdx = mgrDb.ops.findIndex(o => o.type === "update" && o.path === "stores/HNI23" && o.keys.some(k => k.includes("daySlots/4/6")));
  const dayStaffCleanupIdx = mgrDb.ops.findIndex(o => o.type === "tx" && o.path === "stores/HNI23/months/2026-12/dayStaff/6/4");
  assert.ok(projUpdateIdx >= 0, "Manager must update daySlots/4/6 projection");
  assert.ok(dayStaffCleanupIdx >= 0, "Manager must run CAS cleanup tx on dayStaff/6/4");
  assert.ok(projUpdateIdx < dayStaffCleanupIdx, "Manager must commit updated daySlots projection BEFORE deleting dayStaff/6/4");
});

test("M2-V12.4-PROJ-1: syncStaffProjectionsForMonthDays chỉ ghi daySlots / dayPublic thay đổi, tự ghi đủ khi cần", async () => {
  const sb = createSandbox();
  const mockDb = makeMockFbDb({});
  sb.__mockDb = mockDb;
  sb.$eval(`
    fbDb = window.__mockDb;
    cloudUser = { uid: "u-mgr", email: "mgr@hni23.vn" };
    cloudServerRole = "manager";
    cloudStaffPinnedSlot = null;
    window.__day = extractDayForCloud(createEmptyDay());
    window.__day.vals.cuoc = [100000, 200000, 0, 0, 0, 0, 0, 0, 0];
    window.__day.sharedReports = { erp: { text: "bao cao dung chung", at: 1 } };
  `);
  const writes = () => {
    const last = mockDb.ops.filter(o => o.type === "update").pop(); // V28.1: dayShared ghi bằng giao dịch riêng sau gói update
    return last ? last.keys.slice().sort() : [];
  };
  const run = (code) => sb.$eval(`(async () => { ${code}; return await syncStaffProjectionsForMonthDays("HNI23", "2026-12", null, { "6": window.__day }, null, "mgr@hni23.vn"); })()`);

  // Lần đầu: ghi đủ dayPublic + 9 daySlots
  await run("");
  let w = writes();
  assert.ok(w.includes("months/2026-12/dayPublic/6"));
  assert.equal(w.filter(k => k.includes("/daySlots/")).length, 9);

  // Không đổi gì: không ghi lại
  const opsBefore = mockDb.ops.length;
  assert.equal(await run(""), false);
  assert.equal(mockDb.ops.length, opsBefore, "không có lệnh ghi khi không đổi");

  // Sửa 1 ô của NV #1 + Quản lý gộp NV #1 (slotMergedAt tăng): chỉ ghi daySlots/1, bỏ qua dayPublic
  await run(`window.__day.vals.cuoc[1] = 250000; window.__day.slotMergedAt = { "1": 1800000000000 };`);
  w = writes();
  assert.deepEqual(w, ["months/2026-12/daySlots/1/6"]);
  assert.equal(mockDb.getAt("stores/HNI23/months/2026-12/daySlots/1/6").slotMergedAt, 1800000000000);

  // slotMergedAt GIẢM (hoàn tác gộp) -> bắt buộc ghi lại dayPublic
  await run(`window.__day.slotMergedAt = {}; window.__day.vals.cuoc[1] = 260000;`);
  w = writes();
  assert.ok(w.includes("months/2026-12/dayPublic/6"), "giá trị giảm phải ghi dayPublic");

  // Phần dùng chung đổi -> ghi dayPublic
  await run(`window.__day.sharedReports = { erp: { text: "bao cao moi", at: 2 } };`);
  assert.ok(writes().includes("months/2026-12/dayPublic/6"));

  // Máy khác sửa ngày -> xóa bộ nhớ -> lần sau ghi đủ
  sb.$eval(`clearCloudProjWriteCache("2026-12", "6")`);
  await run("");
  w = writes();
  assert.ok(w.includes("months/2026-12/dayPublic/6"));
  assert.equal(w.filter(k => k.includes("/daySlots/")).length, 9);

  // Ghi lỗi -> không ghi nhớ, lần sau ghi lại
  sb.$eval(`window.__day.vals.cuoc[0] = 111000;`);
  const goodDb = mockDb;
  sb.__failDb = makeMockFbDb(goodDb.tree, { onWrite: async () => { throw new Error("network_offline"); } });
  sb.$eval(`fbDb = window.__failDb;`);
  assert.equal(await run(""), false);
  sb.$eval(`fbDb = window.__mockDb;`);
  await run("");
  assert.deepEqual(writes(), ["months/2026-12/daySlots/0/6"]);
  sb.__clearTimers();
});

test("M4-3: cleanupStaffSlotsAfterLock runs concurrently across all 9 slots and applyQueuedRemoteNodesAfterPush avoids resurrection", async (t) => {
  const sb = createSandbox();
  t.after(() => sb.__clearTimers());
  sb.saveCloudCfgToStorage({ apiKey: "AIzaSyTest", databaseURL: "https://test-default-rtdb.asia-southeast1.firebasedatabase.app", storeId: "HNI23" });

  // Concurrent fan-out check: capture all 9 transaction starts before resolving any of them
  const pendingTx = [];
  const initData = {
    stores: {
      HNI23: {
        months: {
          "2026-12": {
            dayStaff: {
              "9": {
                "0": { payload: JSON.stringify({ vals: { erp: 100000 } }), updatedAt: 500, updatedBy: "nv1@hni23.vn" },
                "1": { payload: JSON.stringify({ vals: { erp: 250000 } }), updatedAt: 1500, updatedBy: "nv2@hni23.vn" }
              }
            }
          }
        }
      }
    }
  };
  const mockDb = makeMockFbDb(initData);
  const origRef = mockDb.ref.bind(mockDb);
  const seenTxPaths = [];
  mockDb.ref = (p) => {
    const r = origRef(p);
    if (/\/dayStaff\/9\/[0-8]$/.test(p) && !seenTxPaths.includes(p)) {
      const origTx = r.transaction;
      r.transaction = (updater) => new Promise((resolve) => {
        seenTxPaths.push(p);
        pendingTx.push(() => origTx(updater).then(resolve));
      });
    }
    return r;
  };
  sb.__mockDb = mockDb;
  sb.$eval(`
    window.firebase = { database: { ServerValue: { TIMESTAMP: 1 } } };
    fbDb = window.__mockDb;
    cloudUser = { uid: "u-mgr", email: "ql@hni23.vn" };
    cloudServerRole = "manager"; cloudServerRoleChecked = true;
  `);

  const lockedDay = sb.createEmptyDay();
  lockedDay.locked = true;
  lockedDay.vals.erp[0] = 100000;
  lockedDay.vals.erp[1] = 0; // slot 1 unmerged -> must rescue to lateSubmits
  const pClean = sb.cleanupStaffSlotsAfterLock("HNI23", "2026-12", "9", lockedDay, { "0": 1000, "1": 1000 });
  await new Promise(r => setTimeout(r, 15));
  assert.equal(seenTxPaths.length, 9, "All 9 slot transactions must start concurrently before first resolves");
  // Resolve slot transactions in two waves (slot 1 second transaction resolves immediately because seenTxPaths already recorded)
  while (pendingTx.length) {
    const batch = pendingTx.splice(0, pendingTx.length);
    await Promise.all(batch.map(fn => fn()));
  }
  const cleanRes = await pClean;
  assert.ok(cleanRes.removed >= 1);
  assert.equal(cleanRes.rescued, 1);
  assert.equal(mockDb.getAt("stores/HNI23/months/2026-12/dayStaff/9/0"), null, "Merged slot 0 removed");
  assert.ok(mockDb.getAt("stores/HNI23/lateSubmits/lock_2026-12_9_1_1500"), "Unmerged slot 1 rescued to lateSubmits");

  // applyQueuedRemoteNodesAfterPush: discard queued dayShared & stale dayStaff on cleaned days without resurrection
  sb.$eval(`
    currentYear = 2026; currentMonth = 12;
    const m = ensureMonth();
    m.days[9] = createEmptyDay();
    cloudPendingDirtyKeys.clear();
  `);
  const cleanedMap = new Map([
    ["2026-12/day/9", { hardWipe: false, locked: true, seenSlotMergedAt: { "0": 1000 } }]
  ]);
  sb.$eval(`
    cloudQueuedRemoteNodes = {
      "2026-12/dayShared/9": { kind: "dayShared", mk: "2026-12", dk: "9", val: { payload: JSON.stringify({ bccsCcqItems: [{ id: "c1", amount: 50000 }] }), updatedAt: 9999 } },
      "2026-12/dayStaff/9": { kind: "dayStaff", mk: "2026-12", dk: "9", val: { "0": { payload: JSON.stringify({ vals: { erp: 777000 } }), updatedAt: 900 } } }
    };
  `);
  const pushBackLocked = sb.applyQueuedRemoteNodesAfterPush("HNI23", new Set(["2026-12/day/9"]), new Map(), cleanedMap);
  assert.equal(pushBackLocked, false);
  assert.equal(sb.$eval(`db["2026-12"].days[9].vals.erp[0]`), 0, "Queued stale dayStaff must not resurrect locked/cleaned day");
  assert.equal(sb.$eval(`cloudPendingDirtyKeys.has("2026-12/day/9")`), false);

  // Soft-cleaned unlocked day with newer dayStaff (updatedAt > seenTs) checks live fbDb and only applies if live node still exists
  const cleanedSoft = new Map([
    ["2026-12/day/10", { hardWipe: false, locked: false, seenSlotMergedAt: { "0": 1000 } }]
  ]);
  mockDb.setAt("stores/HNI23/months/2026-12/dayStaff/10/0", {
    payload: JSON.stringify({ vals: { erp: 450000 } }),
    updatedAt: 2000,
    updatedBy: "nv1@hni23.vn"
  });
  sb.$eval(`
    db["2026-12"].days[10] = createEmptyDay();
    cloudQueuedRemoteNodes = {
      "2026-12/dayStaff/10": { kind: "dayStaff", mk: "2026-12", dk: "10", val: {
        "0": { payload: JSON.stringify({ vals: { erp: 450000 } }), updatedAt: 2000 },
        "1": { payload: JSON.stringify({ vals: { erp: 999000 } }), updatedAt: 500 }
      } }
    };
  `);
  sb.applyQueuedRemoteNodesAfterPush("HNI23", new Set(["2026-12/day/10"]), new Map(), cleanedSoft);
  await new Promise(r => setTimeout(r, 25));
  assert.equal(sb.$eval(`db["2026-12"].days[10].vals.erp[0]`), 450000, "Newer live dayStaff slot must apply");
  assert.equal(sb.$eval(`db["2026-12"].days[10].vals.erp[1]`), 0, "Stale dayStaff slot (<= seenTs) must stay ignored");
});

test("M4-4: cloudPendingDirtyKeys stays pending while push in-flight, updateCloudStatusUI stays cloud-st-wait, and aborted meta tx schedules retry", async (t) => {
  const sb = createSandbox();
  t.after(() => sb.__clearTimers());
  sb.saveCloudCfgToStorage({ apiKey: "AIzaSyTest", databaseURL: "https://test-default-rtdb.asia-southeast1.firebasedatabase.app", storeId: "HNI23" });

  let releaseTx = null;
  const mockDb = makeMockFbDb({});
  const origRef = mockDb.ref.bind(mockDb);
  mockDb.ref = (p) => {
    const r = origRef(p);
    if (String(p).endsWith("/days/4")) {
      const origTx = r.transaction;
      r.transaction = (updater) => new Promise((resolve) => {
        releaseTx = () => origTx(updater).then(resolve);
      });
    }
    return r;
  };
  sb.__mockDb = mockDb;
  sb.$eval(`
    window.firebase = { database: { ServerValue: { TIMESTAMP: 1 } } };
    fbDb = window.__mockDb;
    cloudUser = { uid: "u-mgr", email: "ql@hni23.vn" };
    cloudServerRole = "manager"; cloudServerRoleChecked = true;
    cloudConnected = true;
    currentYear = 2026; currentMonth = 12; currentTab = "day-4";
    const m = ensureMonth();
    m.days[4].vals.erp[0] = 650000;
    cloudLastSyncedMap["security"] = JSON.stringify(buildCloudSecurityPayloadObj());
    cloudLastSyncedMap["securityPublic"] = JSON.stringify(buildCloudSecurityPublicPayloadObj());
    cloudPendingDirtyKeys.add("2026-12/day/4");
  `);

  const pushP = sb.pushDirtyChangesToCloud(true);
  await new Promise(r => setTimeout(r, 15));
  assert.ok(releaseTx, "Day 4 transaction must be in-flight");
  assert.ok(sb.$eval(`cloudInFlightKeys.has("2026-12/day/4")`), "cloudInFlightKeys tracks key while in-flight");
  assert.ok(sb.pendingCloudCount() > 0, "pendingCloudCount must be > 0 while tx in-flight");
  sb.updateCloudStatusUI();
  assert.equal(sb.document.getElementById("btnCloudSync").classList.contains("cloud-st-wait"), true, "Status chip must remain cloud-st-wait during in-flight push");
  assert.equal(sb.document.getElementById("btnCloudSync").classList.contains("cloud-st-ok"), false);

  await releaseTx();
  await pushP;
  assert.equal(sb.pendingCloudCount(), 0);
  assert.equal(sb.document.getElementById("btnCloudSync").classList.contains("cloud-st-ok"), true);

  // Aborted pushManagerMetaItemToCloud (committed: false) re-adds key to cloudPendingDirtyKeys & sets cloudPushNeedsRetry
  sb.$eval(`
    cloudPendingDirtyKeys.clear();
    cloudPushNeedsRetry = false;
    fbDb = { ref: () => ({ transaction: async () => ({ committed: false, snapshot: { val: () => null } }) }) };
  `);
  await sb.pushManagerMetaItemToCloud({
    storeId: "HNI23", who: "ql@hni23.vn", srvTs: 1, nowTs: 1,
    allowForceBatch: true, syncedProjMetas: {}
  }, {
    mk: "2026-12", key: "2026-12/meta", localObj: { prevERP: 100 }, localStr: JSON.stringify({ prevERP: 100 }),
    baseStr: null, forceOverwrite: false
  });
  assert.equal(sb.$eval(`cloudPendingDirtyKeys.has("2026-12/meta")`), true);
  assert.equal(sb.$eval(`cloudPushNeedsRetry`), true);
});

test("M4-5: pruneAgedCloudHistoryAndConflicts deletes at leaf paths, preserves recent & mixed leaves, and resets on signout", async (t) => {
  const sb = createSandbox();
  t.after(() => sb.__clearTimers());
  sb.saveCloudCfgToStorage({ apiKey: "AIzaSyTest", databaseURL: "https://test-default-rtdb.asia-southeast1.firebasedatabase.app", storeId: "HNI23" });

  const nowMs = Date.parse("2026-12-15T10:00:00Z");
  const oldAt = nowMs - 220 * 86400 * 1000;
  const recentAt = nowMs - 10 * 86400 * 1000;
  const baseTree = {
    stores: {
      HNI23: {
        conflicts: {
          "2025-01": { c_old1: { at: oldAt, dk: "1" }, c_recent: { at: recentAt, dk: "2" } },
          "2026-11": { c_keep: { at: oldAt, dk: "3" } }
        },
        history: {
          "2025-05": { "4": { h_old: { at: oldAt, by: "a" } }, "5": { h_new: { at: recentAt, by: "b" } } },
          "2026-12": { "1": { h_cur: { at: oldAt, by: "c" } } }
        }
      }
    }
  };
  const mockDb = makeMockFbDb(baseTree);
  const origRef = mockDb.ref.bind(mockDb);
  const wrapChild = (r, p) => Object.assign(r, { child: (sub) => wrapChild(origRef(p ? `${p}/${sub}` : sub), p ? `${p}/${sub}` : sub) });
  mockDb.ref = (p) => wrapChild(origRef(p), p);

  const shallowUrls = [];
  sb.__mockDb = mockDb;
  sb.__shallowUrls = shallowUrls;
  sb.$eval(`
    fbDb = window.__mockDb;
    cloudUser = { uid: "u-mgr", email: "ql@hni23.vn", getIdToken: async () => "tok_mgr" };
    cloudServerRole = "manager"; cloudServerRoleChecked = true;
    fetch = async (url) => {
      const u = String(url);
      window.__shallowUrls.push(u);
      if (u.includes("/conflicts.json?shallow=true")) return { ok: true, json: async () => ({ "2025-01": true, "2026-11": true }) };
      if (u.includes("/history.json?shallow=true")) return { ok: true, json: async () => ({ "2025-05": true, "2026-12": true }) };
      return { ok: false, status: 404, json: async () => null };
    };
  `);

  const res = await sb.pruneAgedCloudHistoryAndConflicts("HNI23", { nowMs, keepMonths: 6 });
  assert.equal(res.conflictsRemoved, 1);
  assert.equal(res.historyRemoved, 1);
  assert.equal(shallowUrls.length, 2);
  // Never called .remove() on month nodes; used leaf null updates
  assert.equal(mockDb.ops.some(o => o.type === "remove"), false);
  const updateKeys = mockDb.ops.filter(o => o.type === "update").flatMap(o => o.keys);
  assert.ok(updateKeys.includes("2025-01/c_old1"));
  assert.ok(!updateKeys.includes("2025-01/c_recent"), "Recent record in aged month must survive");
  assert.ok(updateKeys.includes("2025-05/4/h_old"));
  assert.ok(!updateKeys.includes("2025-05/5/h_new"), "Recent history leaf in aged month must survive");
  assert.ok(mockDb.getAt("stores/HNI23/conflicts/2026-11/c_keep"), "Recent month conflicts preserved");
  assert.ok(mockDb.getAt("stores/HNI23/history/2026-12/1/h_cur"), "Current month history preserved");

  // ensureConflictRecordsLoaded schedules once per uid; resetConflictLoaderState clears it on sign-out
  sb.resetConflictLoaderState();
  const scheduledMs = [];
  const savedSt = sb.setTimeout;
  const savedCt = sb.clearTimeout;
  try {
    let tid = 100;
    sb.setTimeout = (fn, ms) => { scheduledMs.push(ms); return ++tid; };
    sb.clearTimeout = () => {};
    sb.ensureConflictRecordsLoaded();
    sb.ensureConflictRecordsLoaded();
    assert.equal(scheduledMs.length, 1, "ensureConflictRecordsLoaded deduplicates per uid");
    sb.resetConflictLoaderState();
    sb.ensureConflictRecordsLoaded();
    assert.equal(scheduledMs.length, 2, "resetConflictLoaderState allows re-scheduling on next sign-in");
  } finally {
    sb.setTimeout = savedSt;
    sb.clearTimeout = savedCt;
  }
});
