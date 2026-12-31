"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const {
  ROOT,
  getVnNoonMs,
  getVnToday,
  createSandbox,
  makeMockFbDb
} = require("./helpers/m2-sandbox.js");

function v153MgrSandbox(t, tree) {
  const sbMgr = createSandbox();
  t.after(() => sbMgr.__clearTimers());
  sbMgr.saveCloudCfgToStorage({ apiKey: "AIzaSyTest", databaseURL: "https://test-default-rtdb.asia-southeast1.firebasedatabase.app", storeId: "HNI23" });
  const mgrDb = makeMockFbDb(tree(sbMgr));
  sbMgr.__mgrDb = mgrDb;
  sbMgr.$eval(`
    firebase = { database: { ServerValue: { TIMESTAMP: ${sbMgr.Date.now()} } } };
    fbDb = window.__mgrDb;
    cloudUser = { uid: "u-mgr", email: "ql.toan@hni23.local" };
    cloudServerRole = "manager"; cloudServerRoleChecked = true;
    currentYear = 2026; currentMonth = 12; currentTab = "day-6";
    renderTabs = () => {}; renderApp = () => {}; updateAuthButtons = () => {}; updateCloudStatusUI = () => {};
  `);
  return { sbMgr, mgrDb };
}

function v153LocalSandbox(t) {
  const s = createSandbox();
  t.after(() => s.__clearTimers());
  s.$eval(`
    cloudUser = null; cloudServerRole = null; undoHistoryStack = []; redoHistoryStack = [];
    db = {}; currentYear = 2024; currentMonth = 3; currentTab = "day-1"; ensureMonth();
    renderTabs = () => {}; renderApp = () => {};
  `);
  return s;
}

function extractRulesStaffDateWindow() {
  const rules = JSON.parse(fs.readFileSync(path.join(__dirname, "..", "src", "firebase.rules.json"), "utf8"));
  const months = rules.rules.stores.$storeId.months.$mk;
  const pick = (w) => {
    const start = w.indexOf("((((((now + 25200000)");
    assert.ok(start >= 0, "Rules phải có điều kiện ngày theo giờ VN cho NV");
    let depth = 0;
    for (let i = start; i < w.length; i++) {
      if (w[i] === "(") depth++;
      else if (w[i] === ")") { depth--; if (depth === 0) return w.slice(start, i + 1); }
    }
    throw new Error("Không tách được điều kiện ngày");
  };
  const a = pick(months.dayStaff.$dk.$slot[".write"]);
  const b = pick(months.dayShared.$dk[".write"]);
  assert.equal(a, b, "dayStaff và dayShared dùng cùng 1 điều kiện ngày");
  const js = a.replace(/\$mk\.beginsWith\(/g, "mk.startsWith(").replace(/\$mk\.endsWith\(/g, "mk.endsWith(").replace(/\$dk/g, "dk");
  return { expr: a, fn: new Function("now", "mk", "dk", "return " + js) };
}

function v185StaffLateSandbox(t) {
  const sb = createSandbox();
  t.after(() => sb.__clearTimers());
  sb.saveCloudCfgToStorage({ apiKey: "AIzaSyTest", databaseURL: "https://test-default-rtdb.asia-southeast1.firebasedatabase.app", storeId: "HNI23" });
  sb.$eval(`
    window.__latePushes = [];
    window.firebase = { database: { ServerValue: { TIMESTAMP: 1 } } };
    fbDb = { ref(p) { return { set() { if (String(p).includes("/lateSubmits")) window.__latePushes.push(p); return Promise.resolve(); },
      push() { return { set() { window.__latePushes.push(p); return Promise.resolve(); } }; } }; } };
    cloudUser = { uid: "u-st", email: "700103@hni23.vn" };
    cloudServerRole = "staff"; cloudServerRoleChecked = true;
    cloudStaffPinnedSlot = 5;
    currentYear = 2026; currentMonth = 12; currentTab = "day-13";
    const m = ensureMonth();
    m.staff[5] = { name: "NV6", fullName: "NV6", erpCode: "", erpHashes: [computeErpTokenHash("700103")], bccs: "" };
    staffSelfEditCtx.erpCode = "700103";
  `);
  const day = () => sb.$eval(`(() => { const d = createEmptyDay(); d.vals.erp[5] = 3000000; d.staffDenoms[5][3] = 3; d.staffDenoms[5][4] = 0; d.staffDenoms[5][5] = 1; return d; })()`);
  return { sb, day, pushes: () => sb.$eval(`window.__latePushes.length`) };
}

test("V12.6 Khóa sổ: chỉ xóa ô dayStaff đã gộp; ô NV gửi đúng lúc khóa được chuyển vào lateSubmits thay vì mất", async (t) => {
  const sbMgr = createSandbox();
  t.after(() => sbMgr.__clearTimers());
  sbMgr.saveCloudCfgToStorage({ apiKey: "AIzaSyTest", databaseURL: "https://test-default-rtdb.asia-southeast1.firebasedatabase.app", storeId: "HNI23" });

  const baseDay = sbMgr.createEmptyDay();
  baseDay.vals.cuoc[0] = 10000;
  baseDay.staffDenoms[0] = [1, 0, 0, 0, 0, 0, 0, 0, 0];

  // NV ô 2 (slot 1) gửi tiền mặt đúng lúc QL bấm khóa: máy QL chưa nhận được.
  const lateStaffDay = sbMgr.createEmptyDay();
  lateStaffDay.staffDenoms[1] = [2, 0, 0, 0, 0, 0, 0, 0, 0];
  const lateTs = sbMgr.Date.now() + 60000;

  const mgrDb = makeMockFbDb({
    stores: {
      HNI23: {
        months: {
          "2026-12": {
            days: { "6": { payload: JSON.stringify(sbMgr.extractDayForCloud(baseDay)), updatedAt: 100, clientId: "MGR0", locked: false } },
            dayStaff: {
              "6": {
                "0": { payload: JSON.stringify(sbMgr.extractStaffSlotSlice(baseDay, 0)), updatedAt: 100, updatedBy: "nv.an@hni23.local", clientId: "ST0", slot: 0 },
                "1": { payload: JSON.stringify(sbMgr.extractStaffSlotSlice(lateStaffDay, 1)), updatedAt: lateTs, updatedBy: "nv.binh@hni23.local", clientId: "ST1", slot: 1 }
              }
            }
          }
        }
      }
    }
  }, {
    onWrite: async (type, pathStr) => {
      assert.notEqual(`${type} ${pathStr}`, "remove stores/HNI23/months/2026-12/dayStaff/6", "Không được xóa thẳng cả nhánh dayStaff/6 khi khóa sổ");
    }
  });
  sbMgr.__mgrDb = mgrDb;
  sbMgr.$eval(`
    firebase = { database: { ServerValue: { TIMESTAMP: ${sbMgr.Date.now()} } } };
    fbDb = window.__mgrDb;
    cloudUser = { uid: "u-mgr", email: "ql.toan@hni23.local" };
    cloudServerRole = "manager";
    cloudServerRoleChecked = true;
    currentYear = 2026; currentMonth = 12; currentTab = "day-6";
    renderTabs = () => {}; renderApp = () => {}; updateAuthButtons = () => {}; updateCloudStatusUI = () => {};
    const m = ensureMonth();
    m.days[6] = JSON.parse(${JSON.stringify(JSON.stringify(sbMgr.extractDayForCloud(baseDay)))});
    cloudLastSyncedMap["2026-12/day/6"] = JSON.stringify(extractDayForCloud(m.days[6]));
    m.days[6].locked = true;
    cloudPendingDirtyKeys.add("2026-12/day/6");
  `);
  await sbMgr.pushDirtyChangesToCloud(true);
  for (let i = 0; i < 20; i++) await new Promise(r => setImmediate(r));

  const dayNode = mgrDb.getAt("stores/HNI23/months/2026-12/days/6");
  assert.equal(dayNode.locked, true, "Ngày đã khóa sổ trên Cloud");
  assert.equal(mgrDb.getAt("stores/HNI23/months/2026-12/dayStaff/6/0"), null, "Ô đã gộp (slot 0) được xóa");
  assert.equal(mgrDb.getAt("stores/HNI23/months/2026-12/dayStaff/6/1"), null, "Ô gửi trễ (slot 1) được gỡ sau khi đã chép sang lateSubmits");

  const late = mgrDb.getAt("stores/HNI23/lateSubmits") || {};
  const keys = Object.keys(late);
  assert.deepEqual(keys, [`lock_2026-12_6_1_${lateTs}`], "Chỉ ô gửi trễ được chuyển vào Số gửi sau khóa sổ");
  const it = late[keys[0]];
  assert.equal(it.by, "ql.toan@hni23.local", "by = email người ghi (đúng Firebase Rules)");
  assert.equal(it.slots, "2");
  assert.equal(it.mk, "2026-12");
  assert.equal(it.dk, "6");
  assert.ok(it.reason.includes("binh"), "Lý do ghi rõ tên NV gửi");
  const savedDay = JSON.parse(it.payload);
  assert.equal(savedDay.staffDenoms[1][0], 2, "Số tiền NV kê được giữ nguyên trong mục gửi sau khóa sổ");
  sbMgr.__clearTimers();
});

test("V12.6 Khóa sổ: không chép được sang lateSubmits thì GIỮ NGUYÊN ô dayStaff (không xóa)", async (t) => {
  const sbMgr = createSandbox();
  t.after(() => sbMgr.__clearTimers());
  sbMgr.saveCloudCfgToStorage({ apiKey: "AIzaSyTest", databaseURL: "https://test-default-rtdb.asia-southeast1.firebasedatabase.app", storeId: "HNI23" });
  const lateStaffDay = sbMgr.createEmptyDay();
  lateStaffDay.vals.bank[3] = 700000;
  const lateTs = sbMgr.Date.now() + 60000;
  const mgrDb = makeMockFbDb({
    stores: { HNI23: { months: { "2026-12": {
      dayStaff: { "9": { "3": { payload: JSON.stringify(sbMgr.extractStaffSlotSlice(lateStaffDay, 3)), updatedAt: lateTs, updatedBy: "nv.cuong@hni23.local", clientId: "ST3", slot: 3 } } }
    } } } }
  }, {
    onWrite: async (type, pathStr) => {
      if (pathStr.startsWith("stores/HNI23/lateSubmits/")) throw new Error("PERMISSION_DENIED");
    }
  });
  sbMgr.__mgrDb = mgrDb;
  sbMgr.$eval(`
    firebase = { database: { ServerValue: { TIMESTAMP: ${sbMgr.Date.now()} } } };
    fbDb = window.__mgrDb;
    cloudUser = { uid: "u-mgr", email: "ql.toan@hni23.local" };
    cloudServerRole = "manager"; cloudServerRoleChecked = true;
  `);
  const lockedDay = sbMgr.createEmptyDay();
  lockedDay.locked = true;
  const res = await sbMgr.cleanupStaffSlotsAfterLock("HNI23", "2026-12", "9", lockedDay, {});
  assert.equal(res.rescued, 0);
  assert.ok(mgrDb.ops.some(o => o.type === "tx" && o.path === "stores/HNI23/months/2026-12/dayStaff/9/3"), "Đã kiểm tra ô bằng transaction");
  assert.ok(mgrDb.ops.some(o => o.type === "set" && o.path.startsWith("stores/HNI23/lateSubmits/")), "Đã thử chép sang lateSubmits");
  const kept = mgrDb.getAt("stores/HNI23/months/2026-12/dayStaff/9/3");
  assert.ok(kept, "Ô NV vẫn còn trên Cloud khi chưa chép được");
  assert.equal(JSON.parse(kept.payload).vals.bank, 700000);
  sbMgr.__clearTimers();
});

test("V14.1 Gộp 3 chiều máy QL: dấu duyệt / quyết định của máy QL khác (slotMergedAt mới hơn) không bị bản cũ chép từ nhánh NV đè", () => {
  const sb = createSandbox();
  const base = sb.createEmptyDay();
  // Máy B: đã chép nhánh NV ô 5 (xác nhận gốc + yêu cầu thẻ + ghi chú lý do) nhưng chưa kịp đẩy lên Cloud.
  const local = JSON.parse(JSON.stringify(base));
  const cf = { ts: 1000, time: "10:00", who: "nv@x", sig: "100|90", reason: "Khác: lẻ", diff: -10 };
  local.staffConfirms[4] = { ...cf };
  local.cardClaims[4] = [{ id: "c1", from: 0, ts: 900 }];
  local.staffNotes[4] = "📝 Lý do lệch: lẻ";
  local.slotMergedAt = { "4": 1000 };
  // Máy A: đã duyệt lệch, từ chối yêu cầu thẻ, bỏ dòng lý do (slotMergedAt mới hơn).
  const remote = JSON.parse(JSON.stringify(base));
  remote.staffConfirms[4] = { ...cf, apTs: 2000, apBy: "ql@x", apSig: "100|90" };
  remote.cardClaims[4] = [];
  remote.staffNotes[4] = "";
  remote.slotMergedAt = { "4": 2000 };
  const out = sb.mergeDayThreeWay(base, local, remote, false, -1).merged;
  assert.equal(out.staffConfirms[4].apTs, 2000, "Giữ dấu Duyệt lệch của máy A");
  assert.deepEqual(out.cardClaims[4], [], "Yêu cầu thẻ đã từ chối không sống lại");
  assert.equal(out.staffNotes[4], "", "Ghi chú theo quyết định mới hơn");

  // V29.1: Quản lý vừa duyệt trên máy này, bản cột NV gửi lại (cùng lần xác nhận, chưa có dấu duyệt) tới sau -> dấu duyệt còn nguyên.
  const baseDuyet = JSON.parse(JSON.stringify(local)), localDuyet = JSON.parse(JSON.stringify(remote)), remoteDuyet = JSON.parse(JSON.stringify(local));
  localDuyet.slotMergedAt = { "4": 1001 }; remoteDuyet.slotMergedAt = { "4": 1300 };
  assert.equal(sb.mergeDayThreeWay(baseDuyet, localDuyet, remoteDuyet, false, -1).merged.staffConfirms[4].apTs, 2000, "Bản NV gửi lại không xóa dấu duyệt");
  // NV xác nhận lại với số khác thì phải duyệt lại.
  remoteDuyet.staffConfirms[4] = { ...cf, ts: 1200, sig: "100|80", diff: -20 };
  assert.equal(sb.mergeDayThreeWay(baseDuyet, localDuyet, remoteDuyet, false, -1).merged.staffConfirms[4].apTs, undefined, "Lần xác nhận mới cần duyệt lại");

  // Không có slotMergedAt mới hơn: cả 2 bên đổi xác nhận -> bản có mốc mới hơn thắng (NV xác nhận lại sau khi QL duyệt).
  const remote2 = JSON.parse(JSON.stringify(base));
  remote2.staffConfirms[4] = { ...cf, apTs: 1500, apBy: "ql@x", apSig: "100|90" };
  const local2 = JSON.parse(JSON.stringify(base));
  local2.staffConfirms[4] = { ...cf, ts: 3000, sig: "100|100" };
  delete local2.staffConfirms[4].reason; delete local2.staffConfirms[4].diff;
  const out2 = sb.mergeDayThreeWay(base, local2, remote2, false, -1).merged;
  assert.equal(out2.staffConfirms[4].ts, 3000, "Xác nhận mới hơn của NV được giữ");

  // Máy này tự sửa (QL xác nhận thay, chưa ai khác đụng) -> vẫn ghi như cũ.
  const local3 = JSON.parse(JSON.stringify(base));
  local3.staffConfirms[2] = { ts: 5000, time: "11:00", who: "ql@x", sig: "0|0", byMgr: true };
  const out3 = sb.mergeDayThreeWay(base, local3, JSON.parse(JSON.stringify(base)), false, -1).merged;
  assert.equal(out3.staffConfirms[2].byMgr, true);
  sb.__clearTimers();
});

test("V14.1 Số gửi sau khóa sổ: không báo nhầm khi chỉ khác nhật ký ngày; chữ ký nội dung giống nhau trên mọi máy", () => {
  const sb = createSandbox();
  const remote = sb.createEmptyDay();
  remote.vals.cuoc[5] = 120000;
  remote.locked = true;
  remote.dayLog = [{ ts: 2, txt: "🔒 Khóa sổ" }];
  const local = JSON.parse(JSON.stringify(remote));
  local.locked = false;
  local.dayLog = [{ ts: 1, txt: "NV nhập" }];
  assert.equal(sb.hasStaffSlotMeaningfulDiff(local, remote, [5]), false, "Chỉ khác nhật ký ngày -> không báo");
  local.vals.cuoc[5] = 150000;
  assert.equal(sb.hasStaffSlotMeaningfulDiff(local, remote, [5]), true, "Khác số thật -> báo");
  const k1 = sb.lateSubmitContentKey("2026-12", "6", [5], JSON.stringify(local));
  const other = JSON.parse(JSON.stringify(local));
  other.dayLog = [{ ts: 9, txt: "khác" }];
  other.vals.cuoc[1] = 999000; // ô NV khác không ảnh hưởng chữ ký ô 6
  assert.equal(sb.lateSubmitContentKey("2026-12", "6", [5], JSON.stringify(other)), k1);
  assert.match(k1, /^ls_2026-12_6_6_[0-9a-f]{20}$/);
  assert.equal(sb.lateSubmitItemContentKey({ mk: "2026-12", dk: "6", slots: "6", payload: JSON.stringify(local) }), k1);
  sb.__clearTimers();
});

test("V15.3: xóa số làm ngày trống KHÔNG xóa ngày máy khác vừa khóa sổ", async (t) => {
  let baseStr = "";
  const { sbMgr, mgrDb } = v153MgrSandbox(t, sb => {
    const base = sb.createEmptyDay();
    base.vals.erp[0] = 200000;
    baseStr = JSON.stringify(sb.extractDayForCloud(base));
    const lockedRemote = JSON.parse(baseStr);
    lockedRemote.locked = true;
    return { stores: { HNI23: { months: { "2026-12": {
      days: { "6": { payload: JSON.stringify(lockedRemote), updatedAt: 200, clientId: "MGR2", locked: true } }
    } } } } };
  });
  sbMgr.$eval(`
    const m = ensureMonth();
    cloudLastSyncedMap["2026-12/day/6"] = ${JSON.stringify(baseStr)};
    m.days[6] = createEmptyDay();
    cloudPendingDirtyKeys.add("2026-12/day/6");
  `);
  await sbMgr.pushDirtyChangesToCloud(true);
  for (let i = 0; i < 20; i++) await new Promise(r => setImmediate(r));
  const node = mgrDb.getAt("stores/HNI23/months/2026-12/days/6");
  assert.ok(node, "Ngày đã khóa trên Cloud vẫn còn");
  assert.equal(node.locked, true);
  assert.equal(JSON.parse(node.payload).vals.erp[0], 200000);
  assert.equal(sbMgr.$eval(`db["2026-12"].days[6].locked`), true, "Máy này nhận lại trạng thái khóa");
});

test("V15.3: xóa số làm ngày trống không xóa ô NV khác vừa gửi (chuyển sang Số gửi sau khóa sổ)", async (t) => {
  let baseStr = "";
  const { sbMgr, mgrDb } = v153MgrSandbox(t, sb => {
    const lateTs = sb.Date.now() + 60000;
    const base = sb.createEmptyDay();
    base.vals.erp[0] = 200000;
    baseStr = JSON.stringify(sb.extractDayForCloud(base));
    const late = sb.createEmptyDay();
    late.staffDenoms[2] = [3, 0, 0, 0, 0, 0, 0, 0, 0];
    return { stores: { HNI23: { months: { "2026-12": {
      days: { "6": { payload: baseStr, updatedAt: 100, clientId: "MGR0", locked: false } },
      dayStaff: { "6": { "2": { payload: JSON.stringify(sb.extractStaffSlotSlice(late, 2)), updatedAt: lateTs, updatedBy: "nv.chi@hni23.local", clientId: "ST2", slot: 2 } } }
    } } } } };
  });
  sbMgr.$eval(`
    const m = ensureMonth();
    cloudLastSyncedMap["2026-12/day/6"] = ${JSON.stringify(baseStr)};
    m.days[6] = createEmptyDay();
    cloudPendingDirtyKeys.add("2026-12/day/6");
  `);
  await sbMgr.pushDirtyChangesToCloud(true);
  for (let i = 0; i < 30; i++) await new Promise(r => setImmediate(r));
  const late = mgrDb.getAt("stores/HNI23/lateSubmits") || {};
  const keys = Object.keys(late);
  assert.equal(keys.length, 1, "Ô NV gửi sau được chép sang lateSubmits");
  assert.equal(JSON.parse(late[keys[0]].payload).staffDenoms[2][0], 3);
});

test("V15.3: Xóa trắng ngày (ghi đè mềm) không mở khóa ngày máy khác đã khóa", async (t) => {
  let baseStr = "";
  const { sbMgr, mgrDb } = v153MgrSandbox(t, sb => {
    const base = sb.createEmptyDay();
    base.vals.erp[0] = 300000;
    baseStr = JSON.stringify(sb.extractDayForCloud(base));
    const lockedRemote = JSON.parse(baseStr);
    lockedRemote.locked = true;
    return { stores: { HNI23: { months: { "2026-12": {
      days: { "6": { payload: JSON.stringify(lockedRemote), updatedAt: 200, clientId: "MGR2", locked: true } }
    } } } } };
  });
  sbMgr.$eval(`
    const m = ensureMonth();
    cloudLastSyncedMap["2026-12/day/6"] = ${JSON.stringify(baseStr)};
    m.days[6] = createEmptyDay();
    m.days[6].note = "sửa tay";
    markDayForceOverwriteForCloud("2026-12", 6);
    cloudPendingDirtyKeys.add("2026-12/day/6");
  `);
  await sbMgr.pushDirtyChangesToCloud(true);
  for (let i = 0; i < 20; i++) await new Promise(r => setImmediate(r));
  const node = mgrDb.getAt("stores/HNI23/months/2026-12/days/6");
  assert.equal(node.locked, true, "Không bị mở khóa");
  assert.equal(JSON.parse(node.payload).vals.erp[0], 300000, "Số trên Cloud giữ nguyên");
  assert.equal(sbMgr.$eval(`cloudSoftForceKeys.has("2026-12/day/6")`), false);
});

test("V15.3: Khôi phục từ file (ghi đè cứng) vẫn đè được ngày đã khóa", async (t) => {
  const { sbMgr } = v153MgrSandbox(t, () => ({ stores: { HNI23: { months: { "2026-12": {} } } } }));
  sbMgr.$eval(`markDayForceOverwriteForCloud("2026-12", 7); markMonthForceOverwriteForCloud("2026-12");`);
  assert.equal(sbMgr.$eval(`cloudSoftForceKeys.has("2026-12/day/7")`), false, "Lệnh cứng thay lệnh mềm");
  assert.equal(sbMgr.$eval(`cloudForceOverwriteKeys.has("2026-12/day/7")`), true);
  sbMgr.$eval(`markDayForceOverwriteForCloud("2026-12", 7);`);
  assert.equal(sbMgr.$eval(`cloudSoftForceKeys.has("2026-12/day/7")`), false, "Đã có lệnh cứng thì giữ lệnh cứng");
});

test("V15.3: khôi phục file khi bật Cloud chỉ Admin; hàng chờ thông báo giới hạn theo người gửi", async (t) => {
  const sb = createSandbox();
  t.after(() => sb.__clearTimers());
  const alerts = [];
  sb.$eval(`alert = (m) => { window.__lastAlert = String(m); };`);
  sb.$eval(`cloudUser = null; cloudServerRole = null;`);
  assert.equal(sb.blockCloudRestoreIfNotAdmin(), false, "Không dùng Cloud -> được khôi phục trên máy");
  sb.$eval(`cloudUser = { uid: "u-mgr", email: "ql@hni23.vn" }; cloudServerRole = "manager"; cloudServerRoleChecked = true;`);
  assert.equal(sb.blockCloudRestoreIfNotAdmin(), true, "Quản lý bị chặn khi đang bật Cloud");
  sb.$eval(`cloudServerRole = "region";`);
  assert.equal(sb.blockCloudRestoreIfNotAdmin(), false, "Admin được khôi phục");

  const now = 1700000000000;
  for (let i = 0; i < 30; i++) assert.equal(sb.notifyQueueSenderAllowed("u-nv1", now + i), true);
  assert.equal(sb.notifyQueueSenderAllowed("u-nv1", now + 31), false, "Quá 30 tin/giờ của 1 NV bị bỏ");
  assert.equal(sb.notifyQueueSenderAllowed("u-nv2", now + 32), true, "NV khác không bị ảnh hưởng");
  assert.equal(sb.notifyQueueSenderAllowed("u-nv1", now + 3600000 + 10), true, "Sau 1 giờ gửi lại được");
  assert.equal(sb.notifyQueueSenderAllowed("", now), false, "Không rõ người gửi -> bỏ");
  void alerts;
});

test("V15.3: khóa hàng loạt / QL nhận tiền giữ nguyên chế độ gộp công nợ đang tự động", async (t) => {
  const s = v153LocalSandbox(t);
  s.$eval(`const __realCalc = calcDay; calcDay = (d, ...a) => Object.assign({}, __realCalc(d, ...a), { debtMerged: d === 2 || d === 5 }); uiConfirm = async () => true;`);
  await s.$eval(`lockAllPastDays()`);
  const r = s.$eval(`(() => { const m = ensureMonth(); return { d2: m.days[2].debtMerge, d3: m.days[3].debtMerge, l2: !!m.days[2].locked }; })()`);
  assert.equal(r.l2, true);
  assert.equal(r.d2, "on", "ngày đang gộp công nợ được chốt 'on' trước khi khóa");
  assert.equal(r.d3, "");
  s.$eval(`(() => { const m = ensureMonth(); m.days[5].locked = false; m.days[5].debtMerge = ""; commitManagerReceiptSilent(5, "manual"); })()`);
  const r5 = s.$eval(`(() => { const d = ensureMonth().days[5]; return { locked: !!d.locked, mode: d.debtMerge }; })()`);
  assert.equal(r5.locked, true);
  assert.equal(r5.mode, "on");
});

test("V15.3: Ctrl+Z cả tháng của QL không mở khóa ngày đang khóa sổ", (t) => {
  const s = v153LocalSandbox(t);
  const res = s.$eval(`(() => {
    const mk = getMonthKey(); const m = ensureMonth();
    m.days[1].vals.erp[0] = 100000; m.days[2].vals.erp[0] = 200000;
    pushUndoState("Khóa hàng loạt 2 ngày cũ");
    m.days[1].locked = true; m.days[2].locked = true;
    pushUndoState("Đổi người STT 1");
    m.staff[0].name = "Tên mới";
    const okUndo = performAppUndo();
    const okUndo2 = performAppUndo();
    return { okUndo, okUndo2, l1: !!db[mk].days[1].locked, l2: !!db[mk].days[2].locked, v1: db[mk].days[1].vals.erp[0] };
  })()`);
  assert.equal(res.okUndo, true);
  assert.equal(res.okUndo2, true);
  assert.equal(res.l1, true);
  assert.equal(res.l2, true);
  assert.equal(res.v1, 100000);
});

test("V15.3: Ctrl+Z cả ngày của QL giữ số NV gửi lên sau thao tác", (t) => {
  const s = v153LocalSandbox(t);
  const res = s.$eval(`(() => {
    const mk = getMonthKey(); const m = ensureMonth();
    m.days[4].vals.erp[0] = 100000; m.days[4].vals.erp[1] = 50000;
    pushUndoState("Gộp công nợ (Ngày 4)", null, 4);
    undoHistoryStack[undoHistoryStack.length - 1].at = Date.now() - 5000;
    m.days[4].debtMerge = "on";
    const before = JSON.stringify(extractDayForCloud(m.days[4]));
    m.days[4].vals.erp[1] = 77000;
    noteRemoteDelta(mk, 4, before, JSON.stringify(extractDayForCloud(m.days[4])));
    const ok = performAppUndo();
    const d = db[mk].days[4];
    return { ok, mode: d.debtMerge, s0: d.vals.erp[0], s1: d.vals.erp[1] };
  })()`);
  assert.equal(res.ok, true);
  assert.equal(res.mode, "");
  assert.equal(res.s0, 100000);
  assert.equal(res.s1, 77000);
});

test("V15.5: hàng chờ NV chỉ dùng khóa chống trùng staff_close_…; NV sửa ngày theo giờ Việt Nam", async (t) => {
  const sb = createSandbox();
  t.after(() => sb.__clearTimers());
  assert.equal(sb.staffQueueDedupeKey("staff_close_2026-12_d7_s0_1", "q_1"), "staff_close_2026-12_d7_s0_1");
  assert.equal(sb.staffQueueDedupeKey("cron_eod_2026_12_d7", "q_1"), "staffq_q_1", "Không mượn khóa Cron");
  assert.equal(sb.staffQueueDedupeKey("", "cron_eod_2026_12_d7"), "staffq_cron_eod_2026_12_d7");
  assert.equal(sb.staffQueueDedupeKey("eod_lock_2026-12_d7", "staff_close_2026-12_d7_s1_9"), "staff_close_2026-12_d7_s1_9");

  // 06/12/2026 01:30 giờ VN = 05/12/2026 18:30 UTC: hôm nay theo VN là ngày 6, hôm qua là ngày 5.
  const ref = Date.UTC(2026, 11, 5, 18, 30);
  assert.equal(sb.getStaffDayEditRestriction(2026, 12, 6, ref).allowed, true, "Hôm nay (giờ VN) được sửa");
  assert.equal(sb.getStaffDayEditRestriction(2026, 12, 5, ref).code, "past_too_old", "V19.0: hôm qua đã tự khóa từ 23h hôm qua");
  assert.equal(sb.getStaffDayEditRestriction(2026, 12, 4, ref).code, "past_too_old");
  // V19.0: 22:59:59 giờ VN còn sửa được, từ 23:00 giờ VN tự khóa sửa ngày hôm nay
  assert.equal(sb.getStaffDayEditRestriction(2026, 12, 6, Date.UTC(2026, 11, 6, 15, 59, 59)).allowed, true, "22:59:59 VN còn sửa");
  assert.equal(sb.getStaffDayEditRestriction(2026, 12, 6, Date.UTC(2026, 11, 6, 16, 0, 0)).code, "after_cutoff", "23:00 VN tự khóa");
  assert.equal(sb.getStaffDayEditRestriction(2026, 12, 6, Date.UTC(2026, 11, 6, 16, 59, 59)).code, "after_cutoff", "23:59:59 VN vẫn khóa");
  assert.equal(sb.getStaffDayEditRestriction(2026, 12, 7, Date.UTC(2026, 11, 6, 17, 0, 0)).allowed, true, "0h VN ngày mới mở sửa");
  assert.equal(sb.getStaffDayEditRestriction(2026, 12, 7, ref).code, "future");
  assert.equal(sb.getStaffDayEditRestriction(2026, 2, 30, ref).code, "invalid");
});

test("V19.0: chọn đúng ngày tự khóa sổ sau 23h giờ VN; ngày QL đã mở lại sau tự khóa không bị khóa lại", async (t) => {
  const sb = createSandbox();
  t.after(() => sb.__clearTimers());
  const mk = "2026-12";
  const mkMonth = (over) => {
    const days = {};
    for (let i = 1; i <= 31; i++) days[i] = { locked: false, autoLocked: 0, ...(over[i] || {}) };
    return { days };
  };
  const vn = (d, h, mi) => Date.UTC(2026, 11, d, h, mi || 0) - 7 * 3600000;
  const list = (m, now, k) => Array.from(sb.listDaysDueForAutoLock(m, k || mk, now));
  // 14/12 22:59 VN: hôm nay chưa tới 23h -> chỉ các ngày 10..13 (13 và 3 ngày trước)
  assert.deepEqual(list(mkMonth({}), vn(14, 22, 59)), [10, 11, 12, 13]);
  // 14/12 23:00 VN: hôm nay bị khóa luôn
  assert.deepEqual(list(mkMonth({}), vn(14, 23, 0)), [11, 12, 13, 14]);
  // Đã khóa tay / đã tự khóa rồi mở lại -> bỏ qua
  assert.deepEqual(list(mkMonth({ 12: { locked: true }, 13: { autoLocked: 123 } }), vn(14, 23, 30)), [11, 14]);
  // 00:30 VN sáng 15/12: hôm qua (14) đã qua 23h; ngày 15 chưa
  assert.deepEqual(list(mkMonth({}), vn(15, 0, 30)), [11, 12, 13, 14]);
  // Qua tháng: 1/1/2027 10:00 VN -> trong tháng 12 còn 28..31
  assert.deepEqual(list(mkMonth({}), Date.UTC(2027, 0, 1, 3)), [28, 29, 30, 31]);
  // Tháng tương lai / tháng cũ quá xa: không ngày nào
  assert.deepEqual(list(mkMonth({}), vn(14, 23, 30), "2027-01"), []);
  assert.deepEqual(list(mkMonth({}), vn(14, 23, 30), "2026-10"), []);
  // Tháng 11 có 30 ngày: không đụng ngày 31
  assert.deepEqual(list(mkMonth({}), Date.UTC(2026, 11, 1, 3), "2026-11"), [27, 28, 29, 30]);
  assert.equal(sb.AUTO_LOCK_HOUR_VN, sb.STAFF_DAY_CUTOFF_HOUR_VN, "QL tự khóa cùng mốc với Rules chặn NV");
});

test("V19.0: cờ autoLocked đi qua Cloud và được gộp như trường Quản trị", async (t) => {
  const sb = createSandbox();
  t.after(() => sb.__clearTimers());
  const r = sb.$eval(`(() => {
    const d = createEmptyDay();
    const empty = d.autoLocked;
    d.locked = true; d.autoLocked = 1765731600000;
    const c = extractDayForCloud(d);
    const bad = extractDayForCloud({ ...createEmptyDay(), autoLocked: "x" }).autoLocked;
    return { empty, cl: c.autoLocked, bad, biz: hasManagerBusinessDayDiff(d, { ...d, locked: false, autoLocked: 0 }) };
  })()`);
  assert.equal(r.empty, 0);
  assert.equal(r.cl, 1765731600000);
  assert.equal(r.bad, 0);
  assert.equal(r.biz, false, "Khóa / tự khóa không tính là sửa số");
});

test("V19.0: điều kiện ngày trong Rules khớp đúng hạn sửa 'hôm nay, trước 23h (giờ VN)' của app, kể cả qua tháng/năm/năm nhuận", async (t) => {
  const sb = createSandbox();
  t.after(() => sb.__clearTimers());
  const { fn } = extractRulesStaffDateWindow();
  const fmt = (ms) => { const d = new Date(ms); return [d.getUTCFullYear(), d.getUTCMonth() + 1, d.getUTCDate()]; };
  const key = ([y, m, d]) => [`${y}-${String(m).padStart(2, "0")}`, String(d)];
  let checked = 0;
  const starts = [Date.UTC(2026, 0, 1), Date.UTC(2028, 1, 27), Date.UTC(2031, 11, 30), Date.UTC(2044, 11, 29)];
  for (const s of starts) {
    for (let day = 0; day < 70; day++) {
      const vnMidnight = s + day * 86400000;
      for (const off of [0, 5 * 3600000, 82799000, 82800000, 86399000]) {
        const now = vnMidnight + off - 7 * 3600000;
        for (const delta of [-3, -2, -1, 0, 1]) {
          const target = fmt(vnMidnight + delta * 86400000);
          const app = sb.getStaffDayEditRestriction(target[0], target[1], target[2], now).allowed;
          const rules = fn(now, ...key(target));
          assert.equal(rules, app, `Lệch tại now=${new Date(now).toISOString()} ngày ${target.join("-")}`);
          checked++;
        }
      }
    }
  }
  assert.ok(checked >= 7000);
  // Dạng ngày lạ không lọt: "07" thay cho "7", tháng không tồn tại
  const now = Date.UTC(2026, 11, 7, 3);
  assert.equal(fn(now, "2026-12", "7"), true);
  assert.equal(fn(Date.UTC(2026, 11, 7, 15, 59, 59), "2026-12", "7"), true, "22:59:59 VN");
  assert.equal(fn(Date.UTC(2026, 11, 7, 16), "2026-12", "7"), false, "23:00 VN Rules tự khóa");
  assert.equal(fn(Date.UTC(2026, 11, 7, 16), "2026-12", "8"), false, "23h không mở trước ngày mai");
  assert.equal(fn(now, "2026-12", "07"), false);
  assert.equal(fn(now, "2026-13", "7"), false);
});

test("V16.0: bảng năm trong Rules còn dùng được ít nhất 5 năm nữa (hết bảng thì NV bị chặn ghi)", () => {
  const { expr } = extractRulesStaffDateWindow();
  const years = Array.from(expr.matchAll(/beginsWith\('(\d{4})-'\) \? \d+/g), m => Number(m[1]));
  const maxYear = Math.max(...years);
  assert.ok(maxYear >= new Date().getUTCFullYear() + 5, `Rules chỉ có tới năm ${maxYear} — chạy lại bảng năm trong Rules`);
});

test("V18.5 Số gửi sau khóa sổ: máy NV mất mốc đồng bộ, số giống hệt Cloud -> KHÔNG báo nhầm", (t) => {
  const { sb, day, pushes } = v185StaffLateSandbox(t);
  sb.__d = day();
  sb.$eval(`db["2026-12"].days[13] = JSON.parse(JSON.stringify(window.__d)); delete cloudLastSyncedMap["2026-12/day/13"];`);
  const remote = day(); remote.locked = true;
  // dayPublic tới trước daySlots: ô NV chưa biết số thật -> không được coi là "trống" rồi báo nhầm
  sb.applyRemoteDayPublicNode("2026-12", "13", { payload: JSON.stringify(sb.extractDayPublicForCloud(remote)), updatedAt: 5000 });
  sb.applyRemoteDaySlotProjectionNode("2026-12", "13", 5, { payload: JSON.stringify(sb.extractStaffSlotSlice(remote, 5)), updatedAt: 5001, slotMergedAt: 5001 });
  assert.equal(pushes(), 0);
});

test("V18.5 Số gửi sau khóa sổ: NV không sửa, chỉ QL sửa ô NV rồi khóa -> KHÔNG báo; NV sửa thật -> vẫn báo", (t) => {
  const { sb, day, pushes } = v185StaffLateSandbox(t);
  sb.__d = day();
  sb.$eval(`
    cloudLastSyncedMap["2026-12/day/13"] = JSON.stringify(extractDayForCloud(scrubDayForStaffRole(window.__d, 5)));
    db["2026-12"].days[13] = JSON.parse(JSON.stringify(window.__d));
    db["2026-12"].days[13].dayLog = [{ ts: 1, txt: "khác nhật ký" }];
  `);
  const remote = day(); remote.vals.erp[5] = 3200000; remote.locked = true;
  sb.applyRemoteDayNode("2026-12", "13", { payload: JSON.stringify(remote) });
  assert.equal(pushes(), 0, "QL sửa ô NV + khóa, máy NV không đổi gì -> không báo");

  const sb2 = v185StaffLateSandbox(t);
  sb2.sb.__d = sb2.day();
  sb2.sb.$eval(`
    cloudLastSyncedMap["2026-12/day/13"] = JSON.stringify(extractDayForCloud(scrubDayForStaffRole(window.__d, 5)));
    db["2026-12"].days[13] = JSON.parse(JSON.stringify(window.__d));
    db["2026-12"].days[13].staffDenoms[5][3] = 5; // NV kê thêm, chưa kịp gửi
  `);
  const remote2 = sb2.day(); remote2.locked = true;
  sb2.sb.applyRemoteDayNode("2026-12", "13", { payload: JSON.stringify(remote2) });
  assert.equal(sb2.pushes(), 1, "NV sửa thật mà ngày đã khóa -> vẫn báo QL");
});

test("V18.5 Máy QL: mục gửi sau khóa sổ có số giống hệt ngày đã khóa -> ẩn", () => {
  const sb = createSandbox();
  const d = sb.createEmptyDay();
  d.staffDenoms[5][3] = 3; d.staffDenoms[5][5] = 1; d.locked = true;
  sb.__d = d;
  sb.$eval(`currentYear = 2026; currentMonth = 12; ensureMonth(); db["2026-12"].days[13] = JSON.parse(JSON.stringify(window.__d));`);
  const it = { mk: "2026-12", dk: "13", slots: "6", payload: JSON.stringify(d) };
  assert.equal(sb.isLateSubmitSameAsLockedDay(it), true);
  const other = JSON.parse(JSON.stringify(d)); other.staffDenoms[5][3] = 4;
  assert.equal(sb.isLateSubmitSameAsLockedDay({ ...it, payload: JSON.stringify(other) }), false);
  sb.$eval(`db["2026-12"].days[13].locked = false;`);
  assert.equal(sb.isLateSubmitSameAsLockedDay(it), false, "Ngày chưa khóa -> giữ nguyên để QL xem");
  sb.__clearTimers();
});
