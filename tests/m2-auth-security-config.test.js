"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const {
  ROOT,
  getVnNoonMs,
  getVnToday,
  makeMockEl,
  createSandbox,
  makeMockFbDb
} = require("./helpers/m2-sandbox.js");

test("Cross-milestone #2 & #3: getStaffSlipBccsLines resets cur=-1 on null-null pipe headers & getStaffSlipCardLines matches 7-part format", (t) => {
  const sb = createSandbox();
  t.after(() => sb.__clearTimers());
  const m = sb.ensureMonth();
  m.staff[2] = { name: "Trang", fullName: "Nguyễn Thu Trang", erpCode: "700101", erpHashes: [], bccs: "NVTRANG" };
  const d = sb.createEmptyDay();
  const bccsText = [
    "STT\tMã hàng\tMặt hàng\tSố lượng\tTiền có VAT\tTổng tiền\tVụ việc tài chính",
    "2200240005 | NVTRANG_HNI - Nguyễn Thu Trang",
    "1\tSIM4G\tSIM 4G\t1\t50000\t50000\t",
    "2200240005 | null - null",
    "2\tDS_DD\tĐổi sim của null\t1\t80000\t80000\t",
    "2200240005 | - - -",
    "3\tSIM_X\tSIM rỗng\t1\t90000\t90000\t",
    "Tổng cộng\t\t\t\t220000",
    "4\tTRAIL\tDòng sau tổng\t1\t10000\t10000\t"
  ].join("\n");
  d.sharedReports = { bccs: { text: bccsText, fileName: "bccs.xlsx", uploadedAt: sb.Date.now(), by: "mgr" } };

  const lines = sb.getStaffSlipBccsLines(m, d, 1, 2);
  assert.equal(lines.length, 1, "Only Trang's own item appears; null-null and - - - do not bleed");
  assert.equal(lines[0].amount, 50000);
  assert.ok(lines[0].text.includes("SIM4G"));

  // Card 7-part pipe-delimited compatibility
  d.cardItems = [{
    id: "card_1", key: "vnpay", staffIdx: 2, amount: 500000,
    detail: "01/12/2026 | MP_01 | HNI23 | 700101-Trang | Nguyễn Văn Khách | HD_CA_THE_01 | Payoo"
  }];
  const cardLines = sb.getStaffSlipCardLines(d, "vnpay", 2);
  assert.equal(cardLines.length, 1);
  assert.equal(cardLines[0].text, "MP_01 • Nguyễn Văn Khách • HD_CA_THE_01");
  assert.equal(cardLines[0].amount, 500000);
  sb.__clearTimers();
});

test("C6 + C7 + C9 + Export fixes: fail-closed gate, portable HTML scrub, config whitelist, Rules/SW, XML control chars", async (t) => {
  const sb = createSandbox();
  t.after(() => sb.__clearTimers());
  sb.saveCloudCfgToStorage({ apiKey: "AIzaSyTest", databaseURL: "https://test-default-rtdb.asia-southeast1.firebasedatabase.app", storeId: "HNI23", requireCloudLogin: true });
  sb.$eval(`
    initLocalServerMode = async () => {};
    restoreRememberedHandles = async () => {};
    initCloudSyncOnBoot = async () => false;
    startAutoUpdateWatcher = () => {};
    cloudUser = { uid: "u1", email: "m@hni23.vn" };
    cloudServerRole = null;
    cloudServerRoleChecked = false;
    cloudRoleFetchFailed = false;
    cloudBootBranchesChecked = false;
    document.getElementById("app").innerHTML = "SECRET";
    document.getElementById("tabsBar").innerHTML = "TABS";
  `);
  await sb.__testableInit();
  assert.equal(sb.__els.get("app").innerHTML, "");
  assert.equal(sb.__els.get("tabsBar").innerHTML, "");
  assert.equal(sb.document.body.classList.contains("cloud-gate-locked"), true);

  // C7 + C9
  const idMap = new Map();
  const reg = (id, tag = "DIV") => { const el = makeMockEl(id, tag); idMap.set("#" + id, el); return el; };
  ["#clearStaffSel", "#extraStaffDesc", "#ssNoteInp", "#hoManagerSelect", "#chkRememberManagerSession", "#btnHd098Download", "#hd098Preview", "#toRoiFrameHost", "#lblConflictCount", "#hni23-cloud-config", "#hni23-embedded-data"].forEach(s => reg(s.slice(1)));
  idMap.get("#clearStaffSel").innerHTML = "<option>Secret</option>";
  idMap.get("#extraStaffDesc").innerHTML = "PII";
  idMap.get("#ssNoteInp").value = "Secret note";
  idMap.get("#hoManagerSelect").value = "__CUSTOM__";
  idMap.get("#chkRememberManagerSession").checked = true;
  idMap.get("#btnHd098Download").disabled = false;
  idMap.get("#hd098Preview").style.display = "block";
  idMap.get("#toRoiFrameHost").innerHTML = "<iframe></iframe>";
  idMap.get("#lblConflictCount").textContent = "7";
  const docRoot = { cloneNode: () => docRoot, querySelector: (s) => idMap.get(s) || null, querySelectorAll: () => [], get outerHTML() { return "<html><body></body></html>"; } };
  const sbDom = createSandbox({ documentElement: docRoot });
  t.after(() => sbDom.__clearTimers());
  sbDom.buildCleanPortableHTMLString({ __hni23_snapshot: true, db: {} }, { requireCloudLogin: true });
  assert.equal(idMap.get("#clearStaffSel").innerHTML, "");
  assert.equal(idMap.get("#extraStaffDesc").innerHTML, "");
  assert.equal(idMap.get("#ssNoteInp").value, "");
  assert.equal(idMap.get("#hoManagerSelect").value, "Lê Ngọc Toán");
  assert.equal(idMap.get("#chkRememberManagerSession").checked, false);
  assert.equal(idMap.get("#btnHd098Download").disabled, true);
  assert.equal(idMap.get("#hd098Preview").style.display, "none");
  assert.equal(idMap.get("#toRoiFrameHost").innerHTML, "");
  assert.equal(idMap.get("#lblConflictCount").textContent, "0");

  sbDom.buildWebAppHtmlForExport({ apiKey: "AIzaKey", databaseURL: "https://p.firebaseio.com", storeId: "HNI23", email: "leak@a.com", password: "pw" });
  const embCfg = JSON.parse(idMap.get("#hni23-cloud-config").textContent);
  assert.equal(embCfg.email, undefined);
  assert.equal(embCfg.password, undefined);
  assert.equal(embCfg.requireCloudLogin, true);
  assert.equal(embCfg.apiKey, "AIzaKey");

  assert.equal(sbDom.escXml("A\x00B\x07C\tD\nE<F>"), "ABC\tD\nE&lt;F&gt;");
  const rules = JSON.parse(fs.readFileSync(path.join(ROOT, "src/firebase.rules.json"), "utf8"));
  assert.ok(rules.rules.stores.$storeId.backups.$day[".validate"].includes("createdAt').val() <= now + 5000"));
  assert.ok(rules.rules.stores.$storeId.backupIndex.$day[".validate"].includes("createdAt').val() <= now + 5000"));
  const sw = fs.readFileSync(path.join(ROOT, "src/sw.template.js"), "utf8");
  assert.equal((sw.match(/e\.waitUntil\(caches\.open\(CACHE\)/g) || []).length, 3);
  sb.__clearTimers();
  sbDom.__clearTimers();
});

test("Iter2 C6: timeout sequence aborts stale auth, ungranted fail-closed, denied error priority, and online recovery", async (t) => {
  // 1. Boot timeout cancels late-resolving roles/$uid without attaching stealth listeners or mutating db
  const sbTimeout = createSandbox();
  t.after(() => sbTimeout.__clearTimers());
  sbTimeout.saveCloudCfgToStorage({ apiKey: "AIzaSyTest", databaseURL: "https://test-default-rtdb.asia-southeast1.firebasedatabase.app", storeId: "HNI23", requireCloudLogin: true });
  const slowDb = makeMockFbDb({
    stores: { HNI23: { roles: { u_slow: "manager" }, months: { "2026-12": { meta: { payload: "{}", updatedAt: 1 } } } } }
  }, {
    onOnce: async (p) => {
      if (p.includes("/roles/")) await new Promise(r => setTimeout(r, 90));
    }
  });
  sbTimeout.__slowDb = slowDb;
  sbTimeout.$eval(`
    fbDb = window.__slowDb;
    cloudUser = { uid: "u_slow", email: "m@hni23.vn" };
    fbAuth = { currentUser: cloudUser, signOut: async () => {}, onAuthStateChanged: () => () => {} };
    cloudAuthAttemptSeq = 1;
    showCloudLoginGate(true, "");
  `);
  const authPromise = sbTimeout.onCloudAuthenticated(false);
  sbTimeout.$eval(`cloudAuthAttemptSeq++; detachCloudListeners(); cloudUser = null;`);
  const abortedRes = await authPromise;
  assert.equal(abortedRes.aborted, true);
  assert.equal(slowDb.listeners.length, 0);
  assert.equal(sbTimeout.document.body.classList.contains("cloud-gate-locked"), true);
  sbTimeout.__clearTimers();

  // 2. Ungranted user with transient network_timeout on readCloudStoreBranches fails closed
  const sbErr = createSandbox();
  t.after(() => sbErr.__clearTimers());
  sbErr.saveCloudCfgToStorage({ apiKey: "AIzaSyTest", databaseURL: "https://test-default-rtdb.asia-southeast1.firebasedatabase.app", storeId: "HNI23", requireCloudLogin: true });
  const errDb = makeMockFbDb({}, {
    onOnce: async (p) => {
      if (p.includes("/months")) throw new Error("network_timeout");
    }
  });
  sbErr.__errDb = errDb;
  sbErr.$eval(`
    fbDb = window.__errDb;
    cloudUser = { uid: "u_ungranted", email: "x@hni23.vn" };
    fbAuth = { currentUser: cloudUser, signOut: async () => {}, onAuthStateChanged: () => () => {} };
    showCloudLoginGate(true, "");
  `);
  const errAuthRes = await sbErr.onCloudAuthenticated(false);
  assert.equal(errAuthRes.ok, false);
  assert.ok(errAuthRes.error);
  assert.equal(errDb.listeners.length, 0);

  // 3. Ungranted boot with cloudRoleFetchFailed=true and !cloudBootBranchesChecked stays locked without verified UID,
  //    while previously verified UID unlocks offline boot
  const sbBoot = createSandbox();
  t.after(() => sbBoot.__clearTimers());
  sbBoot.saveCloudCfgToStorage({ apiKey: "AIzaSyTest", databaseURL: "https://test-default-rtdb.asia-southeast1.firebasedatabase.app", storeId: "HNI23", requireCloudLogin: true });
  sbBoot.$eval(`
    initLocalServerMode = async () => {};
    restoreRememberedHandles = async () => {};
    initCloudSyncOnBoot = async () => false;
    startAutoUpdateWatcher = () => {};
    cloudUser = { uid: "u_fresh_fail", email: "f@hni23.vn" };
    cloudServerRole = null;
    cloudServerRoleChecked = true;
    cloudRoleFetchFailed = true;
    cloudBootBranchesChecked = false;
  `);
  await sbBoot.__testableInit();
  assert.equal(sbBoot.document.body.classList.contains("cloud-gate-locked"), true);

  sbBoot.setStoredCloudVerifiedUid("u_cached_mgr", "HNI23", "manager");
  sbBoot.$eval(`cloudUser = { uid: "u_cached_mgr", email: "mgr@hni23.vn" };`);
  await sbBoot.__testableInit();
  assert.equal(sbBoot.document.body.classList.contains("cloud-gate-locked"), false);

  // 4. Online recovery closes #staffErpUnlockModal for recovered manager and signs out revoked user
  const recDb = makeMockFbDb({ stores: { HNI23: { roles: { u_cached_mgr: "manager" } } } });
  sbBoot.__recDb = recDb;
  sbBoot.$eval(`
    fbDb = window.__recDb;
    fbAuth = { currentUser: cloudUser, signOut: async () => { cloudUser = null; } };
    cloudServerRole = null;
    cloudRoleFetchFailed = true;
    document.getElementById("staffErpUnlockModal").classList.add("open");
    attachCloudRealtimeListeners = () => {};
    renderTabs = () => {}; renderApp = () => {}; updateAuthButtons = () => {}; updateCloudStatusUI = () => {};
  `);
  await sbBoot.retryCloudRoleFetchIfNeeded();
  assert.equal(sbBoot.$eval(`cloudServerRole`), "manager");
  assert.equal(sbBoot.__els.get("staffErpUnlockModal").classList.contains("open"), false);

  const revDb = makeMockFbDb({ stores: { HNI23: { roles: {} } } });
  sbBoot.__revDb = revDb;
  sbBoot.setStoredCloudVerifiedUid("u_cached_mgr", "HNI23", "manager");
  sbBoot.$eval(`
    fbDb = window.__revDb;
    cloudRoleFetchFailed = true;
    cloudServerRole = null;
  `);
  await sbBoot.retryCloudRoleFetchIfNeeded();
  assert.equal(sbBoot.$eval(`cloudUser`), null);
  assert.equal(sbBoot.document.body.classList.contains("cloud-gate-locked"), true);

  // 5. submitCloudGateLogin error priority: denied beats !cloudUser locked message and preserves UID
  const sbGate = createSandbox();
  t.after(() => sbGate.__clearTimers());
  sbGate.saveCloudCfgToStorage({ apiKey: "AIzaSyTest", databaseURL: "https://test-default-rtdb.asia-southeast1.firebasedatabase.app", storeId: "HNI23", requireCloudLogin: true });
  const deniedDb = makeMockFbDb({}, {
    onOnce: async (p) => {
      if (p.includes("/months") || p.includes("/metaStaff") || p.includes("/dayPublic")) throw new Error("permission_denied");
    }
  });
  sbGate.__deniedDb = deniedDb;
  sbGate.$eval(`
    initFirebaseInstance = async () => {};
    attachCloudAuthStateListener = () => {};
    applySafeFirebasePersistence = async () => {};
    signInWithLoginId = async () => ({ user: { uid: "UID_XYZ_999", email: "new@hni23.vn" } });
    fbDb = window.__deniedDb;
    fbAuth = { signOut: async () => {}, currentUser: { uid: "UID_XYZ_999", email: "new@hni23.vn" } };
    document.getElementById("gateCloudEmail").value = "new@hni23.vn";
    document.getElementById("gateCloudPassword").value = "123456";
  `);
  await sbGate.submitCloudGateLogin();
  const gateErr = sbGate.__els.get("gateCloudErr").textContent;
  assert.ok(gateErr.includes("UID_XYZ_999") && gateErr.includes("chưa được Quản lý cấp quyền"), gateErr);
  sbErr.__clearTimers();
  sbBoot.__clearTimers();
  sbGate.__clearTimers();
});

test("Iter2 C7: buildCleanPortableHTMLString scrubs dropdowns, rrNewStaffSlot, staffPw types, handover labels, monthBackupBannerBtn, and body classes", (t) => {
  const idMap = new Map();
  const reg = (id, tag = "DIV") => { const el = makeMockEl(id, tag); idMap.set("#" + id, el); return el; };
  [
    "#body", "#ddGroup-cfg", "#ddItemAudit", "#rrNewStaffSlot", "#rrNewStaffSlotWrap", "#folderStatusText",
    "#calcPreviewTip", "#reportDropIcon", "#reportDropTitle", "#reportDropSub", "#btnApplyManagerReconcile",
    "#btnCloudSignIn", "#btnMonthSearchClear", "#btnHoModeCa1", "#lblHoTimeInput", "#btnPrintHandoverSheet",
    "#btnExportHandoverExcel", "#lblPwManageTitle", "#pwDailyNote", "#pwNewLabel", "#monthBackupPruneBtn",
    "#lblDdInstallSub", "#staffPwOldInput", "#staffPwNewInput", "#staffPwConfirmInput", "#monthBackupBannerBtn",
    "#cloudSetupEditBox", "#cloudLegacyEmailBox", "#hni23-cloud-config", "#hni23-embedded-data"
  ].forEach(s => reg(s.slice(1)));
  idMap.get("#monthBackupBannerBtn").textContent = "⬇ Tải sao lưu tháng 11/2026";
  idMap.get("#cloudSetupEditBox").setAttribute("open", "");
  idMap.get("#cloudLegacyEmailBox").setAttribute("open", "");

  const bodyEl = idMap.get("#body");
  bodyEl.classList.add("has-back-btn");
  idMap.get("#ddGroup-cfg").classList.add("open");
  idMap.get("#ddItemAudit").classList.add("dd-active-item");
  idMap.get("#rrNewStaffSlot").innerHTML = '<option value="0">📌 Cá nhân — STT 1: PhươngSECRET</option>';
  idMap.get("#rrNewStaffSlotWrap").style.display = "block";
  idMap.get("#folderStatusText").textContent = "C:\\SecretPath";
  idMap.get("#calcPreviewTip").innerHTML = "999.000 đ";
  idMap.get("#reportDropTitle").textContent = "Đã nhận file: secret.xlsx";
  idMap.get("#btnApplyManagerReconcile").disabled = true;
  idMap.get("#btnCloudSignIn").disabled = true;
  idMap.get("#btnMonthSearchClear").style.display = "inline-flex";
  idMap.get("#btnHoModeCa1").className = "ho-mode-btn active-ca1";
  idMap.get("#lblHoTimeInput").textContent = "Giờ bàn giao Ca 1:";
  idMap.get("#btnPrintHandoverSheet").textContent = "In Biên Bản Ca 1 (15:00)";
  idMap.get("#lblPwManageTitle").textContent = "Đặt mật khẩu mở file";
  idMap.get("#monthBackupPruneBtn").style.display = "inline-block";
  ["#staffPwOldInput", "#staffPwNewInput", "#staffPwConfirmInput"].forEach(s => {
    idMap.get(s).type = "text";
    idMap.get(s).setAttribute("type", "text");
    idMap.get(s).value = "LeakedPw";
  });

  const docRoot = {
    cloneNode: () => docRoot,
    querySelector: (s) => (s === "body" ? bodyEl : (idMap.get(s) || null)),
    querySelectorAll: () => [],
    get outerHTML() { return "<html><body></body></html>"; }
  };
  const sbDom = createSandbox({ documentElement: docRoot });
  t.after(() => sbDom.__clearTimers());
  sbDom.buildCleanPortableHTMLString({ __hni23_snapshot: true, db: {} }, { requireCloudLogin: true });

  assert.equal(bodyEl.classList.contains("has-back-btn"), false);
  assert.equal(idMap.get("#ddGroup-cfg").classList.contains("open"), false);
  assert.equal(idMap.get("#ddItemAudit").classList.contains("dd-active-item"), false);
  assert.equal(idMap.get("#rrNewStaffSlot").innerHTML.includes("PhươngSECRET"), false);
  assert.equal(idMap.get("#rrNewStaffSlotWrap").style.display, "none");
  assert.equal(idMap.get("#folderStatusText").textContent, "");
  assert.equal(idMap.get("#calcPreviewTip").innerHTML, "");
  assert.equal(idMap.get("#reportDropTitle").textContent, "Kéo thả file Excel (.xlsx, .xls, .csv) vào đây");
  assert.equal(idMap.get("#btnApplyManagerReconcile").disabled, false);
  assert.equal(idMap.get("#btnCloudSignIn").disabled, false);
  assert.equal(idMap.get("#btnMonthSearchClear").style.display, "none");
  assert.equal(idMap.get("#btnHoModeCa1").className, "ho-mode-btn");
  assert.equal(idMap.get("#lblHoTimeInput").textContent, "Giờ bàn giao:");
  assert.equal(idMap.get("#monthBackupPruneBtn").style.display, "none");
  assert.equal(idMap.get("#monthBackupBannerBtn").textContent, "⬇ Tải sao lưu");
  assert.equal(idMap.get("#cloudSetupEditBox").getAttribute("open"), null);
  assert.equal(idMap.get("#cloudLegacyEmailBox").getAttribute("open"), null);
  ["#staffPwOldInput", "#staffPwNewInput", "#staffPwConfirmInput"].forEach(s => {
    assert.equal(idMap.get(s).getAttribute("type"), "password");
  });
  sbDom.__clearTimers();
});

test("Iter3 C6: 4.5s bootWaitTimer, 6s auth timeout + late abort, off:manager locked sign-out, and verified offline boot no false alert", async (t) => {
  // 1. 4.5s bootWaitTimer in initCloudSyncOnBoot (including when cloudUser is set while !cloudServerRoleChecked)
  const sbBoot45 = createSandbox();
  t.after(() => sbBoot45.__clearTimers());
  sbBoot45.saveCloudCfgToStorage({ apiKey: "AIzaSyTest", databaseURL: "https://test-default-rtdb.asia-southeast1.firebasedatabase.app", storeId: "HNI23", requireCloudLogin: true });
  sbBoot45.$eval(`
    initFirebaseInstance = async () => {};
    attachCloudAuthStateListener = () => {};
    cloudUser = { uid: "u-wait", email: "w@hni23.vn" };
    cloudServerRoleChecked = false;
    showCloudLoginGate(true, "");
  `);
  const pBoot45 = sbBoot45.initCloudSyncOnBoot();
  await new Promise(r => setTimeout(r, 10));
  const bootWaitRec = sbBoot45.__scheduledTimers.find(tm => tm.ms === 4500 && !tm.cleared && !tm.fired);
  assert.ok(bootWaitRec, "4.5s bootWaitTimer registered");
  bootWaitRec.fn();
  const r45 = await pBoot45;
  assert.equal(r45, false);
  assert.equal(sbBoot45.document.body.classList.contains("cloud-gate-locked"), true);
  assert.ok(sbBoot45.__els.get("gateCloudErr").textContent.includes("Phản hồi chậm"));
  sbBoot45.__clearTimers();

  // 2. 6s timeout in attachCloudAuthStateListener + real slow onCloudAuthenticated resolves aborted with 0 listeners
  const sbAuth6 = createSandbox();
  t.after(() => sbAuth6.__clearTimers());
  sbAuth6.saveCloudCfgToStorage({ apiKey: "AIzaSyTest", databaseURL: "https://test-default-rtdb.asia-southeast1.firebasedatabase.app", storeId: "HNI23", requireCloudLogin: true });
  let authStateCb = null;
  let bootCallbackVal = "UNSET";
  let resolveSlowRole = null;
  const slowRoleDb = makeMockFbDb({ stores: { HNI23: { roles: { "u-slow": "manager" } } } }, {
    onOnce: async (p) => {
      if (p.includes("/roles/")) await new Promise(res => { resolveSlowRole = res; });
    }
  });
  sbAuth6.__slowRoleDb = slowRoleDb;
  sbAuth6.__captureAuthCb = (cb) => { authStateCb = cb; };
  sbAuth6.$eval(`
    fbDb = window.__slowRoleDb;
    fbAuth = { onAuthStateChanged: (cb) => { window.__captureAuthCb(cb); return () => {}; } };
    cloudAuthAttemptSeq = 1;
    showCloudLoginGate(true, "");
  `);
  sbAuth6.attachCloudAuthStateListener((v) => { bootCallbackVal = v; });
  const authRunP = authStateCb({ uid: "u-slow", email: "s@hni23.vn" });
  await new Promise(r => setTimeout(r, 20));
  const auth6Rec = sbAuth6.__scheduledTimers.find(tm => tm.ms === 6000 && !tm.cleared && !tm.fired);
  assert.ok(auth6Rec, "6s auth timeout registered");
  auth6Rec.fn();
  await authRunP;
  assert.equal(bootCallbackVal, false);
  assert.equal(sbAuth6.$eval(`cloudAuthAttemptSeq > 2`), true, "6s timeout advances cloudAuthAttemptSeq");
  assert.equal(sbAuth6.document.body.classList.contains("cloud-gate-locked"), true);
  assert.ok(sbAuth6.__els.get("gateCloudErr").textContent.includes("Phản hồi chậm"));
  if (resolveSlowRole) resolveSlowRole();
  await new Promise(r => setTimeout(r, 20));
  assert.equal(slowRoleDb.listeners.length, 0, "Late onCloudAuthenticated aborts without attaching listeners");
  sbAuth6.__clearTimers();

  // 3. cloudAccountLocked (off:manager) sign-out in onCloudAuthenticated and submitCloudGateLogin
  const sbLock = createSandbox();
  t.after(() => sbLock.__clearTimers());
  sbLock.saveCloudCfgToStorage({ apiKey: "AIzaSyTest", databaseURL: "https://test-default-rtdb.asia-southeast1.firebasedatabase.app", storeId: "HNI23", requireCloudLogin: true });
  const lockDb = makeMockFbDb({
    stores: { HNI23: { roles: { u_locked: "off:manager" } } }
  });
  let signOuts = 0;
  sbLock.__lockDb = lockDb;
  sbLock.__incSignOut = () => { signOuts++; };
  sbLock.setStoredCloudVerifiedUid("u_locked", "HNI23", "manager");
  sbLock.$eval(`
    fbDb = window.__lockDb;
    cloudUser = { uid: "u_locked", email: "locked@hni23.vn" };
    fbAuth = { currentUser: cloudUser, signOut: async () => { window.__incSignOut(); cloudUser = null; } };
    cloudAuthAttemptSeq = 1;
  `);
  const lockRes = await sbLock.onCloudAuthenticated(false);
  assert.equal(lockRes.locked, true);
  assert.equal(signOuts, 1);
  assert.equal(sbLock.$eval(`getStoredCloudVerifiedEntry()`), null);

  sbLock.$eval(`
    initFirebaseInstance = async () => {};
    attachCloudAuthStateListener = () => {};
    applySafeFirebasePersistence = async () => {};
    signInWithLoginId = async () => ({ user: { uid: "u_locked", email: "locked@hni23.vn" } });
    document.getElementById("gateCloudEmail").value = "locked@hni23.vn";
    document.getElementById("gateCloudPassword").value = "123456";
  `);
  await sbLock.submitCloudGateLogin();
  assert.ok(sbLock.__els.get("gateCloudErr").textContent.includes("ADMIN TẠM KHÓA"));
  assert.equal(signOuts, 2);
  sbLock.__clearTimers();

  // 4. Verified offline boot (cloudRoleFetchFailed = true + __testableInit()): unlocks gate cleanly with 0 false alerts
  const sbOff = createSandbox();
  t.after(() => sbOff.__clearTimers());
  sbOff.saveCloudCfgToStorage({ apiKey: "AIzaSyTest", databaseURL: "https://test-default-rtdb.asia-southeast1.firebasedatabase.app", storeId: "HNI23", requireCloudLogin: true });
  sbOff.setStoredCloudVerifiedUid("UID_VERIFIED_MGR", "HNI23", "manager");
  const offErrDb = makeMockFbDb({}, {
    onOnce: async () => { throw new Error("Network offline"); }
  });
  const capturedAlerts = [];
  sbOff.__offErrDb = offErrDb;
  sbOff.__capAlert = (m) => capturedAlerts.push(String(m || ""));
  sbOff.$eval(`
    window.alert = window.__capAlert;
    alert = window.__capAlert;
    fbDb = window.__offErrDb;
    cloudUser = { uid: "UID_VERIFIED_MGR", email: "mgr@hni23.vn" };
    fbAuth = { currentUser: cloudUser, signOut: async () => {}, onAuthStateChanged: (cb) => { setTimeout(() => cb(cloudUser), 5); return () => {}; } };
    initFirebaseInstance = async () => {};
    initLocalServerMode = async () => {};
    restoreRememberedHandles = async () => {};
    startAutoUpdateWatcher = () => {};
    cloudAuthAttemptSeq = 1;
    renderTabs = () => {}; renderApp = () => {}; updateAuthButtons = () => {}; updateCloudStatusUI = () => {};
  `);
  await sbOff.__testableInit();
  await new Promise(r => setTimeout(r, 360));
  assert.equal(sbOff.$eval(`cloudRoleFetchFailed`), true);
  assert.equal(sbOff.document.body.classList.contains("cloud-gate-locked"), false, "Verified offline __testableInit unlocks gate cleanly");
  assert.equal(sbOff.$eval(`getStoredCloudVerifiedEntry()?.uid`), "UID_VERIFIED_MGR");
  assert.equal(
    capturedAlerts.some(a => a.includes("CHƯA ĐƯỢC CẤP QUYỀN")),
    false,
    `Verified offline boot must NOT fire false permission alert, got: ${JSON.stringify(capturedAlerts)}`
  );
  sbOff.__clearTimers();
});

test("Iter3 Exports + Manifest Parity: exportExcelOfflineVerified, exportHandoverExcel, exportStaffSlipExcel XML, null-null BCCS, Blob capture & slot 6..8 claims", async (t) => {
  function assertStrictXmlValid(xmlText, label) {
    assert.ok(xmlText.startsWith("\uFEFF<?xml version=\"1.0\" encoding=\"UTF-8\"?>"), `${label}: BOM + XML decl`);
    const xml = xmlText.slice(1);
    assert.equal(/[\x00-\x08\x0B\x0C\x0E-\x1F]/.test(xml), false, `${label}: zero illegal XML 1.0 control chars`);
    const stack = [];
    const tagRe = /<\?[\s\S]*?\?>|<!--[\s\S]*?-->|<\/([A-Za-z_:][\w:.-]*)\s*>|<([A-Za-z_:][\w:.-]*)((?:\s+[A-Za-z_:][\w:.-]*\s*=\s*(?:"[^"]*"|'[^']*'))*)\s*(\/?)>/g;
    let lastIdx = 0;
    let m;
    while ((m = tagRe.exec(xml)) !== null) {
      const between = xml.slice(lastIdx, m.index);
      assert.equal(between.includes("<"), false, `${label}: raw < in text node`);
      assert.equal(/&(?!(?:amp|lt|gt|quot|apos|#\d+|#x[0-9a-fA-F]+);)/.test(between), false, `${label}: unescaped & in text node`);
      lastIdx = tagRe.lastIndex;
      if (m[1]) {
        const popped = stack.pop();
        assert.equal(popped, m[1], `${label}: closing tag </${m[1]}> matches <${popped}>`);
      } else if (m[2] && !m[4]) {
        stack.push(m[2]);
      }
    }
    assert.equal(stack.length, 0, `${label}: all tags closed (${stack.join(",")})`);
  }

  const sb = createSandbox();
  t.after(() => sb.__clearTimers());
  const blobDownloads = [];
  const origCreateEl = sb.document.createElement;
  sb.URL.createObjectURL = (blob) => {
    const url = "blob:test_" + blobDownloads.length;
    blobDownloads.push({ url, blob });
    return url;
  };
  sb.URL.revokeObjectURL = () => {};
  const anchorClicks = [];
  sb.document.createElement = (tag) => {
    const el = origCreateEl(tag);
    if (String(tag).toLowerCase() === "a") {
      el.click = () => anchorClicks.push({ href: el.href, download: el.download });
    }
    return el;
  };
  sb.$eval(`
    currentYear = 2026; currentMonth = 12; currentTab = "day-1";
    const m = ensureMonth();
    m.staff[0] = { name: "Phương", fullName: "Đinh Thanh Phương", erpCode: "840001", bccs: "PHUONG" };
    m.staff[1] = { name: "Toán", fullName: "Lê Ngọc Toán", erpCode: "840002", bccs: "TOAN" };
    // Leave m.staff[6..8] unconfigured at DEFAULT_STAFF ("NV7", "NV8", "NV9")

    const d = m.days[1];
    d.vals.erp[0] = 1000000;
    d.vals.dv098[0] = 200000;
    d.staffDenoms[0] = [2, 1, 0, 0, 0, 0, 0, 0, 0]; // 2*500k + 1*200k = 1,200,000 (3 bills)
    d.staffShifts[0] = "ca1";
    d.note = "QL note \\x00\\x07 <tag> & \\"quote\\"";
    d.staffNotes[0] = "NV note \\x0B 'single'";
    d.sharedReports = {
      bccs: {
        text: [
          "STT\\tMã hàng\\tMặt hàng\\tSố lượng\\tTiền có VAT\\tTổng tiền\\tVụ việc tài chính",
          "2200240005 | PHUONG - Đinh Thanh Phương",
          "1\\tSIM_P\\tSIM Phương\\t1\\t200000\\t200000\\t",
          "2200240005 | null - null",
          "2\\tDS_NULL\\tĐổi sim null\\t1\\t80000\\t80000\\t"
        ].join("\\n"),
        fileName: "bccs.xlsx",
        uploadedAt: Date.now(),
        by: "mgr"
      }
    };

    // Place unconfigured slots 6..8 pending cardClaims on Day 2 (keeping Day 1 handover clean)
    const d2 = m.days[2];
    d2.cardPool = [
      { id: "card_p6", key: "vnpay", staffIdx: -1, amount: 250000, detail: "02/12/2026 | MP6 | HNI23 | Phuong | Khach6 | HD6 | VNPay" },
      { id: "card_p7", key: "payoo", staffIdx: -1, amount: 150000, detail: "02/12/2026 | MP7 | HNI23 | Phuong | Khach7 | HD7 | Payoo" },
      { id: "card_p8", key: "onepay", staffIdx: -1, amount: 100000, detail: "02/12/2026 | MP8 | HNI23 | Phuong | Khach8 | HD8 | ONEPAY" }
    ];
    d2.cardClaims[6] = [{ id: "card_p6", from: -1, ts: 1700000000000 }];
    d2.cardClaims[7] = [{ id: "card_p7", from: -1, ts: 1700000000001 }];
    d2.cardClaims[8] = [{ id: "card_p8", from: -1, ts: 1700000000002 }];

    document.getElementById("ssShiftSel").value = "ca1";
    document.getElementById("ssManagerSel").value = "Lê Ngọc Toán";
    document.getElementById("ssNoteInp").value = "Slip\\x01 <n>&'\\"note";
    document.getElementById("hoManagerSelect").value = "Lê Ngọc Toán";
    document.getElementById("hoNoteInput").value = "Ho\\x02 <n>&'\\"note";
    document.getElementById("chkAutoFillManager").checked = true;
    document.getElementById("chkIncludeEndShift").checked = true;
    activeHandoverDay = 1;
    activeHandoverShiftMode = "all";
    activeStaffSlipCtx = { dayNum: 1, staffIdx: 0 };
  `);

  // Verify null - null isolation on Day 1 BCCS slip lines
  const bccsLinesDay1 = sb.$eval(`getStaffSlipBccsLines(db["2026-12"], db["2026-12"].days[1], 1, 0)`);
  assert.equal(bccsLinesDay1.length, 1);
  assert.equal(bccsLinesDay1[0].amount, 200000);

  const readBlobUtf8 = async (blob) => Buffer.from(await blob.arrayBuffer()).toString("utf8");

  // 1. exportExcelOfflineVerified (real downloadBlobFile -> Blob capture)
  sb.exportExcelOfflineVerified();
  assert.equal(anchorClicks.length, 1);
  assert.equal(anchorClicks[0].download, "Chot_Tien_HNI23_2026-12.xls");
  assert.ok(blobDownloads[0].blob instanceof Blob);
  assert.equal(blobDownloads[0].blob.type, "application/vnd.ms-excel;charset=utf-8");
  const monthXml = await readBlobUtf8(blobDownloads[0].blob);
  assertStrictXmlValid(monthXml, "exportExcelOfflineVerified");
  assert.ok(monthXml.includes("&lt;tag&gt; &amp; &quot;quote&quot;"));
  const ngay2Section = monthXml.slice(monthXml.indexOf('<Worksheet ss:Name="Ngay_2">'));
  assert.ok(ngay2Section.includes("Thẻ lên hộ (tính tạm)"));
  assert.ok(ngay2Section.includes("NV7") && ngay2Section.includes("NV8") && ngay2Section.includes("NV9"), "Day 2 includes unconfigured NV7..NV9");
  assert.ok(ngay2Section.includes(">250000<") && ngay2Section.includes(">150000<") && ngay2Section.includes(">100000<"), "Day 2 includes slot 6..8 pending card claim amounts");

  // 2. exportHandoverExcel
  sb.exportHandoverExcel();
  assert.equal(anchorClicks[1].download, "So_Ban_Giao_CuoiNgay_HNI23_2026-12-01.xls");
  const hoXml = await readBlobUtf8(blobDownloads[1].blob);
  assertStrictXmlValid(hoXml, "exportHandoverExcel");
  assert.ok(hoXml.includes("Ho &lt;n&gt;&amp;&#39;&quot;note"), "Handover note XML escaped with C0 stripped");
  const hoTotMatches = [...hoXml.matchAll(/<Cell ss:StyleID="TotN"><Data ss:Type="Number">(-?\d+)<\/Data><\/Cell>/g)].map(m => Number(m[1]));
  assert.deepEqual(hoTotMatches, [1000000, 200000, 1000000, 200000], "Handover TotN numeric cells match end-shift + total [1000000, 200000, 1000000, 200000]");

  // 3. exportStaffSlipExcel
  sb.exportStaffSlipExcel();
  assert.equal(anchorClicks[2].download, "Phieu_Chot_Tien_PHUONG_2026-12-01.xls");
  const slipXml = await readBlobUtf8(blobDownloads[2].blob);
  assertStrictXmlValid(slipXml, "exportStaffSlipExcel");
  assert.ok(slipXml.includes("Slip &lt;n&gt;&amp;&#39;&quot;note"), "Staff slip note XML escaped with C0 stripped");
  assert.equal(slipXml.includes("DS_NULL") || slipXml.includes("Đổi sim null"), false, "null - null BCCS row excluded from slip");
  const slipTotMatches = [...slipXml.matchAll(/<Cell ss:StyleID="TotN"><Data ss:Type="Number">(-?\d+)<\/Data><\/Cell>/g)].map(m => Number(m[1]));
  const slipSubMatches = [...slipXml.matchAll(/<Cell ss:StyleID="SubN"><Data ss:Type="Number">(-?\d+)<\/Data><\/Cell>/g)].map(m => Number(m[1]));
  const slipTotCMatches = [...slipXml.matchAll(/<Cell ss:StyleID="TotC"><Data ss:Type="Number">(-?\d+)<\/Data><\/Cell>/g)].map(m => Number(m[1]));
  const slipOkNMatches = [...slipXml.matchAll(/<Cell ss:StyleID="OkN"><Data ss:Type="Number">(-?\d+)<\/Data><\/Cell>/g)].map(m => Number(m[1]));
  assert.deepEqual(slipTotMatches, [1200000, 1200000], "Staff slip TotN matches [1200000, 1200000]");
  assert.deepEqual(slipSubMatches, [1000000, 200000], "Staff slip SubN matches [1000000, 200000]");
  assert.deepEqual(slipTotCMatches, [3], "Staff slip TotC matches totalBills=3");
  assert.deepEqual(slipOkNMatches, [0], "Staff slip OkN matches staffDiff=0");

  // 4. Manifest parity between src/assets/manifest.webmanifest and buildWebManifestJson()
  const srcManifest = JSON.parse(fs.readFileSync(path.join(ROOT, "src/assets/manifest.webmanifest"), "utf8"));
  const runtimeManifest = JSON.parse(sb.buildWebManifestJson());
  assert.deepEqual(runtimeManifest, srcManifest, "src/assets/manifest.webmanifest matches buildWebManifestJson()");
  sb.__clearTimers();
});

test("V12.2 Active Logged-In Accounts: presence enrichment, live watcher for Manager/Admin, sign-out offline await, and offline cleanup", async (t) => {
  const bodyHtml = fs.readFileSync(path.join(ROOT, "src/html/body.html"), "utf8");
  for (const idAttr of ['id="btnOpenActiveSessions"', 'id="lblCloudBtnOnlineCnt"', 'id="lblDdOnlineCnt"', 'id="ddItemActiveSessions"', 'id="cloudLiveSessionsInline"']) {
    assert.ok(bodyHtml.includes(idAttr), `body.html must include ${idAttr}`);
  }
  const baseNowMs = getVnNoonMs();
  const now = baseNowMs;
  const liveDb = makeMockFbDb({
    stores: {
      HNI23: {
        roleNames: { "u-reg": "admin — Quản trị", "u-s1": "nv.phuong — Đinh Thanh Phương" },
        devices: {
          "dev-staff-live": {
            by: "nv.phuong@hni23.vn", uid: "u-s1", role: "staff", staffSlot: 4, staffName: "Phương",
            pinnedSlot: -1, tab: "day-7", month: "2026-12", pending: 0, pendingDays: "",
            online: true, at: now - 15000, loginAt: now - 600000, label: "iPhone", app: "V12.2"
          },
          "dev-stale": {
            by: "nv.lan@hni23.vn", uid: "u-s2", role: "staff", staffSlot: 1, staffName: "Lan",
            online: true, at: now - 300000, label: "Android", app: "V12.2"
          },
          "dev-signed-out": {
            by: "nv.trang@hni23.vn", uid: "u-s3", role: "staff", staffSlot: -1, staffName: "",
            online: false, at: now - 10000, label: "Máy tính Windows", app: "V12.2"
          }
        }
      }
    }
  });

  // 1. Staff account cannot attach activeDevicesWatcher
  {
    const sbStaff = createSandbox({ baseNowMs });
    t.after(() => sbStaff.__clearTimers());
    sbStaff.saveCloudCfgToStorage({ apiKey: "AIzaSyTest", databaseURL: "https://test-default-rtdb.asia-southeast1.firebasedatabase.app", storeId: "HNI23" });
    sbStaff.__liveDb = liveDb;
    sbStaff.$eval(`(() => {
      firebase = { database: { ServerValue: { TIMESTAMP: ${baseNowMs} } } };
      fbDb = window.__liveDb;
      cloudUser = { uid: "u-s1", email: "nv.phuong@hni23.vn" };
      fbAuth = { currentUser: cloudUser, signOut: async () => { cloudUser = null; fbAuth.currentUser = null; } };
      cloudServerRole = "staff"; cloudServerRoleChecked = true; cloudStaffPinnedSlot = -1; cloudConnected = true;
      currentYear = 2026; currentMonth = 12; currentTab = "day-7";
      const m = ensureMonth();
      m.staff[4] = { name: "Phương", fullName: "Đinh Thanh Phương", erpCode: "849901", bccs: "PHUONG" };
      staffSelfEditCtx.erpCode = "849901";
      startDeviceStatusReporter("HNI23");
      startActiveDevicesWatcher("HNI23");
    })()`);
    const devListeners = liveDb.listeners.filter(l => l.path === "stores/HNI23/devices");
    assert.equal(devListeners.length, 0, "Staff account must NOT watch store-wide devices");
    const myDevId = sbStaff.$eval("HNI_DEVICE_ID");
    const myRec = liveDb.getAt(`stores/HNI23/devices/${myDevId}`);
    assert.ok(myRec && myRec.online === true && myRec.uid === "u-s1" && myRec.role === "staff", "Reporter writes uid and role");
    assert.equal(myRec.staffSlot, 4, "Reporter captures unlocked staffSlot for Đinh Thanh Phương (849901)");
    assert.ok(String(myRec.staffName).includes("Phương"), "Reporter captures unlocked staffName");
    assert.equal(myRec.tab, "day-7");
    assert.equal(sbStaff.$eval(`document.getElementById("cloudLiveSessionsInline").style.display`), "none");

    await sbStaff.signOutFirebaseCloud("", { silent: true, skipFlush: true });
    const afterSignOut = liveDb.getAt(`stores/HNI23/devices/${myDevId}`);
    assert.equal(afterSignOut.online, false, "signOutFirebaseCloud must await marking device online=false before clearing auth");
    assert.equal(afterSignOut.staffSlot, -1);
    sbStaff.__clearTimers();
  }

  // 2. Admin / Manager receives live updates, sees online staff + stale offline classification, and cleans offline records
  {
    const sbAdm = createSandbox({ baseNowMs });
    t.after(() => sbAdm.__clearTimers());
    sbAdm.saveCloudCfgToStorage({ apiKey: "AIzaSyTest", databaseURL: "https://test-default-rtdb.asia-southeast1.firebasedatabase.app", storeId: "HNI23" });
    sbAdm.__liveDb = liveDb;
    sbAdm.$eval(`(() => {
      firebase = { database: { ServerValue: { TIMESTAMP: ${baseNowMs} } } };
      fbDb = window.__liveDb;
      cloudUser = { uid: "u-reg", email: "admin@hni23.vn" };
      fbAuth = { currentUser: Object.assign({ getIdTokenResult: async () => ({ authTime: new Date().toUTCString() }) }, cloudUser), signOut: async () => {} };
      cloudServerRole = "region"; cloudServerRoleChecked = true; cloudConnected = true;
      currentYear = 2026; currentMonth = 12; currentTab = "day-7";
      ensureMonth();
      startDeviceStatusReporter("HNI23");
      startActiveDevicesWatcher("HNI23");
      startAccountWatchers("HNI23");
    })()`);
    assert.equal(liveDb.listeners.filter(l => l.path === "stores/HNI23/devices").length, 3, "startAccountWatchers must NOT detach activeDevicesRef");
    // Feed initial devices into child_added listener as Firebase SDK does
    const snapAll = liveDb.getAt("stores/HNI23/devices");
    Object.keys(snapAll).forEach(k => liveDb.emit("stores/HNI23/devices", "child_added", snapAll[k], k));

    const summary = sbAdm.$eval(`getActiveSessionsSummary(${now})`);
    assert.equal(summary.onlineDeviceCount, 2, "Only Admin self + fresh dev-staff-live are online (stale >120s and signed-out/kiosk off are offline)");
    assert.equal(summary.uniqueAccountCount, 2);
    assert.equal(summary.roleCounts.region, 1);
    assert.equal(summary.roleCounts.staff, 1);
    assert.equal(sbAdm.$eval(`document.getElementById("lblDdOnlineCnt").textContent`), "2");
    assert.equal(sbAdm.$eval(`document.getElementById("lblCloudBtnOnlineCnt").textContent`), "2");
    assert.ok(sbAdm.$eval(`document.getElementById("cloudLiveSessionsInline").innerHTML`).includes("nv.phuong"));

    // Simulate child_changed when another manager signs in live
    const mgrRec = {
      by: "ql.toan@hni23.vn", uid: "u-mgr", role: "manager", tab: "audit", month: "2026-12",
      pending: 0, pendingDays: "", online: true, at: now - 5000, label: "Máy Mac", app: "V12.2"
    };
    liveDb.setAt("stores/HNI23/devices/dev-mgr-live", mgrRec);
    liveDb.emit("stores/HNI23/devices", "child_added", mgrRec, "dev-mgr-live");
    assert.equal(sbAdm.$eval(`document.getElementById("lblCloudBtnOnlineCnt").textContent`), "3");

    await sbAdm.openActiveSessionsModal();
    const modalHtml = sbAdm.$eval(`document.getElementById("activeSessionsModalBody").innerHTML`);
    assert.ok(modalHtml.includes("nv.phuong") && modalHtml.includes("ql.toan") && modalHtml.includes("admin"), "Modal shows all 3 online accounts");
    assert.ok(modalHtml.includes("Phương") && modalHtml.includes("Kiểm tra 31 ngày"), "Modal renders active counter staff and tab label");
    assert.ok(modalHtml.includes("regionKickFromSessionsModal"), "Admin sees remote logout button for other online accounts");

    await sbAdm.cleanupOfflineDeviceRecords();
    assert.equal(liveDb.getAt("stores/HNI23/devices/dev-stale"), null, "cleanupOfflineDeviceRecords removes stale device");
    assert.equal(liveDb.getAt("stores/HNI23/devices/dev-signed-out"), null, "cleanupOfflineDeviceRecords removes signed-out device");
    assert.ok(liveDb.getAt("stores/HNI23/devices/dev-staff-live"), "cleanupOfflineDeviceRecords keeps online staff device");
    sbAdm.__clearTimers();
  }
});

test("M2-V12.3-RULES-1: firebase.rules.json isolates notifySecrets, notifyQueue, and notifySent by role", () => {
  const rulesObj = JSON.parse(fs.readFileSync(path.join(ROOT, "src/firebase.rules.json"), "utf8"));
  const sr = rulesObj.rules.stores.$storeId;

  assert.ok(sr.notifySecrets, "notifySecrets rule exists");
  assert.ok(!sr.notifySecrets[".read"].includes("'staff'"), "staff must not read notifySecrets");
  assert.ok(!sr.notifySecrets[".write"].includes("'staff'"), "staff must not write notifySecrets");
  assert.ok(sr.notifySecrets[".read"].includes("'manager'") && sr.notifySecrets[".read"].includes("'region'"));

  assert.ok(sr.notifyQueue, "notifyQueue rule exists");
  assert.ok(!sr.notifyQueue[".read"].includes("'staff'"), "staff must not read notifyQueue");
  const nqWrite = sr.notifyQueue.$k[".write"];
  assert.ok(nqWrite.includes("'staff'") && nqWrite.includes("!data.exists()") && nqWrite.includes("newData.child('byUid').val() === auth.uid"));

  assert.ok(sr.notifySent, "notifySent rule exists");
  assert.ok(!sr.notifySent[".read"].includes("'staff'") && !sr.notifySent.$k[".write"].includes("'staff'"));
});

test("M2-V12.3-NOTIFY-1 & M2-V12.3-CLEAN-1: Gateway URL validation, Telegram/Zalo formatters, and portable HTML scrub", (t) => {
  const sb = createSandbox();
  t.after(() => sb.__clearTimers());
  sb.$eval(`
    currentYear = 2026; currentMonth = 12; currentTab = "day-7";
    const m = ensureMonth();
    m.staff[0] = { name: "Toán", fullName: "Lê Ngọc Toán", erpCode: "700102", bccs: "TOAN" };
    m.days[7].note = "Đóng ca sớm 15 phút";
    m.days[7].staffNotes[0] = "Khách hẹn mai bù 50k";
    m.days[7].vals.erp[0] = 1500000;
    m.days[7].staffDenoms[0] = [2, 2, 0, 1, 0, 0, 0, 0, 0]; // 1,450,000
    m.days[7].staffConfirms[0] = { ts: 1700000000000, time: "21:45", chot: 1500000, nop: 1450000, diff: -50000, reason: "Thiếu 50k tiền lẻ" };
  `);

  assert.equal(sb.normalizeGatewayUrl("javascript:alert(1)"), "");
  assert.equal(sb.normalizeGatewayUrl("http://evil.example.com"), "");
  assert.equal(sb.normalizeGatewayUrl("https://hni23-gw.workers.dev/"), "https://hni23-gw.workers.dev");
  assert.equal(sb.normalizeGatewayUrl("http://127.0.0.1:8787/"), "http://127.0.0.1:8787");
  assert.equal(sb.normalizeGatewayUrl("/__mock_gateway__/ns1/"), "/__mock_gateway__/ns1");

  const closeMsg = sb.buildStaffCloseNotificationText({
    dayNum: 7,
    slot: 0,
    staffName: "Toán",
    time: "21:45",
    chot: 1500000,
    nop: 1450000,
    diff: -50000,
    reason: "Thiếu 50k tiền lẻ",
    note: "Khách hẹn mai bù 50k"
  });
  assert.ok(closeMsg.includes("Toán") && closeMsg.includes("21:45"));
  assert.ok(closeMsg.includes("-50.000") && closeMsg.includes("Thiếu 50k tiền lẻ"));
  assert.ok(closeMsg.includes("Khách hẹn mai bù 50k"));

  const eodMsg = sb.buildEndOfDayReportNotificationText(7);
  assert.ok(eodMsg.includes("07/12/2026") && eodMsg.includes("Toán"));
  assert.ok(eodMsg.includes("Đóng ca sớm 15 phút") && eodMsg.includes("Khách hẹn mai bù 50k"));
  assert.ok(eodMsg.includes("Thiếu 50k tiền lẻ"));

  // Xác minh buildCleanPortableHTMLString xóa sạch input/secret V12.3
  // V17.3: nhóm in/xuất/lưu trữ là module trong src/js/modules/print-export-storage/
  const cleanDir = path.join(ROOT, "src/js/modules/print-export-storage");
  const cleanSrc = fs.readdirSync(cleanDir).filter((f) => f.endsWith(".js")).sort()
    .map((f) => fs.readFileSync(path.join(cleanDir, f), "utf8"))
    .join("\n");
  for (const id of ["inpGatewayUrl", "inpTgBotToken", "inpZaloBotToken", "inpZaloWebhookSecret", "rrResetNewPw", "idbStorageBadge"]) {
    assert.ok(cleanSrc.includes(`#${id}`), `buildCleanPortableHTMLString must scrub/reset #${id}`);
  }
});

test("M2-V12.4-PIN-1: file cấu hình Cloud mã hóa & giải mã mật khẩu bằng mã PIN (CLOUD_PIN_ITER đã khai báo)", async () => {
  const sb = createSandbox();
  assert.equal(sb.$eval("typeof CLOUD_PIN_ITER"), "number");
  assert.ok(sb.$eval("CLOUD_PIN_ITER") >= 100000);
  const enc = await sb.$eval(`encryptCloudSecretWithPinV2("MatKhau#123", "pin-12345678")`);
  assert.equal(enc.pinAlgo, "pbkdf2-aesgcm-v1");
  assert.equal(enc.pinIter, sb.$eval("CLOUD_PIN_ITER"));
  sb.__encObj = enc;
  const plain = await sb.$eval(`decryptCloudSecretWithPinV2(window.__encObj, "pin-12345678")`);
  assert.equal(plain, "MatKhau#123");
  // File không ghi pinIter vẫn giải mã được bằng số vòng mặc định.
  const noIter = { ...enc };
  delete noIter.pinIter;
  sb.__encObjNoIter = noIter;
  assert.equal(await sb.$eval(`decryptCloudSecretWithPinV2(window.__encObjNoIter, "pin-12345678")`), "MatKhau#123");
  await assert.rejects(sb.$eval(`decryptCloudSecretWithPinV2(window.__encObj, "sai-ma-pin")`));
  sb.__clearTimers();
});

test("V16.0 (L1): khóa tra cứu tên đăng nhập gắn với mật khẩu; tách đúng tên gốc của TK mã tạm; TK NV chưa gắn cột bị chặn nhập", async (t) => {
  const sb = createSandbox();
  t.after(() => sb.__clearTimers());
  const k1 = sb.loginAliasPwKey("nv.linh", "Ma9xK2", "HNI23");
  assert.match(k1, /^p_[0-9a-f]{40}$/);
  assert.equal(sb.loginAliasPwKey("NV.Linh ", "Ma9xK2", "hni23"), k1, "Không phân biệt hoa/thường tên & mã kho");
  assert.notEqual(sb.loginAliasPwKey("nv.linh", "Ma9xK3", "HNI23"), k1, "Sai mật khẩu -> khóa khác");
  assert.notEqual(sb.loginAliasPwKey("nv.linh", "Ma9xK2", "HNI24"), k1, "Kho khác -> khóa khác");
  assert.notEqual(sb.loginAliasPwKey("nv.lin", "Ma9xK2", "HNI23"), k1);
  assert.equal(sb.loginAliasPwKey("nv.linh", "", "HNI23"), "");
  assert.notEqual(k1.slice(2, 34), sb.loginAliasHashKey("nv.linh", "HNI23").slice(2), "Khóa mới không suy ra được từ khóa cũ");
  assert.equal(sb.aliasLoginBaseName("nv.linh.tmj3k2a@hni23.local"), "nv.linh");
  assert.equal(sb.aliasLoginBaseName("nv.linh@hni23.local"), "");
  assert.equal(sb.aliasLoginBaseName("nv.linh.t1@hni23.vn"), "");

  const r = sb.$eval(`(() => {
    const out = {};
    cloudUser = { uid: "u1", email: "nv@hni23.vn" };
    cloudServerRole = "staff";
    cloudServerRoleChecked = true;
    cloudStaffPinnedSlot = null; cloudStaffPinnedSlotKnown = true;
    out.unassigned = isStaffAccountWithoutSlot();
    cloudStaffPinnedSlotKnown = false;
    out.readFailed = isStaffAccountWithoutSlot();
    cloudStaffPinnedSlotKnown = true; cloudStaffPinnedSlot = "*";
    out.shared = isStaffAccountWithoutSlot();
    cloudStaffPinnedSlot = 3;
    out.pinned = isStaffAccountWithoutSlot();
    return out;
  })()`);
  assert.equal(r.unassigned, true, "Đã đọc được staffSlots mà chưa gắn cột -> chặn");
  assert.equal(r.readFailed, false, "Đọc lỗi mạng -> không chặn nhầm");
  assert.equal(r.shared, false);
  assert.equal(r.pinned, false);
});

test("V18.4 html-safety: bộ lọc HTML gỡ thẻ chạy code, on...=, javascript:/data: nguy hiểm, giữ data-act-* và ảnh data:image", async () => {
  const { pathToFileURL } = require("node:url");
  const m = await import(pathToFileURL(path.join(ROOT, "src/js/modules/pure/html-safety.js")).href);
  for (const t of ["script", "SCRIPT", "iframe", "object", "embed", "base", "meta", "link", "frame"]) assert.equal(m.isUnsafeHtmlTag(t), true, t);
  for (const t of ["div", "svg", "table", "style", "button", "img", "a", "template"]) assert.equal(m.isUnsafeHtmlTag(t), false, t);
  assert.equal(m.isUnsafeHtmlAttr("onclick", "x()"), true);
  assert.equal(m.isUnsafeHtmlAttr("OnError", "x()"), true);
  assert.equal(m.isUnsafeHtmlAttr("srcdoc", "<b>"), true);
  assert.equal(m.isUnsafeHtmlAttr("href", "javascript:alert(1)"), true);
  assert.equal(m.isUnsafeHtmlAttr("href", " java\tscript:alert(1)"), true);
  assert.equal(m.isUnsafeHtmlAttr("src", "JAVASCRIPT:alert(1)"), true);
  assert.equal(m.isUnsafeHtmlAttr("href", "data:text/html,<script>alert(1)</script>"), true);
  assert.equal(m.isUnsafeHtmlAttr("src", "data:image/png;base64,AAAA"), false);
  assert.equal(m.isUnsafeHtmlAttr("href", "https://example.com/a"), false);
  assert.equal(m.isUnsafeHtmlAttr("href", "#x"), false);
  assert.equal(m.isUnsafeHtmlAttr("data-act-click", "openUploadModal(12, 'erp')"), false);
  assert.equal(m.isUnsafeHtmlAttr("style", "color:red"), false);
  assert.equal(m.isUnsafeHtmlAttr("class", "on-top"), false);
});

test("V18.4 CSP: build.py tạo thẻ CSP không có unsafe-inline cho script, có mã băm cho script của trang và tờ rơi", () => {
  const head = fs.readFileSync(path.join(ROOT, "src/html/head.html"), "utf8");
  assert.equal(head.split("<!-- @@CSP@@ -->").length, 2, "head.html phải có đúng 1 chỗ <!-- @@CSP@@ -->");
  assert.ok(head.indexOf("<!-- @@CSP@@ -->") < head.indexOf("<script"), "CSP phải đứng trước script đầu tiên");
  const build = fs.readFileSync(path.join(ROOT, "build.py"), "utf8");
  const scriptLine = build.split("\n").find(l => l.includes(`"script-src 'self' "`));
  assert.ok(scriptLine, "build_csp phải có dòng script-src");
  assert.ok(!/unsafe-(inline|eval)/.test(scriptLine));
  const host = fs.readFileSync(path.join(ROOT, "src/toroi/host.js"), "utf8");
  assert.ok(/^const TOROI_INIT_LOADER = '[^'\n]*';$/m.test(host), "host.js phải giữ hằng TOROI_INIT_LOADER cho build.py tính mã băm");
  assert.ok(!/<\/script>/i.test(host.replace(/<\\\/script>/g, "")), "host.js là script nội tuyến: không được viết </script> trần");
});

test("M4-1: App Check conditional loading + Gateway X-Firebase-AppCheck retry + resolve-alias fail-closed & file:// fallback", async (t) => {
  const sb = createSandbox();
  sb.self = sb;
  t.after(() => sb.__clearTimers());

  // 1. Without appCheckSiteKey -> never loads firebase-app-check-compat.js and returns empty token
  sb.saveCloudCfgToStorage({ apiKey: "AIzaSyTest", databaseURL: "https://test-default-rtdb.asia-southeast1.firebasedatabase.app", storeId: "HNI23" });
  const loadedScripts = [];
  sb.__loadedScripts = loadedScripts;
  sb.$eval(`
    window.firebase = {
      initializeApp: () => ({ name: "hniApp" }),
      auth: () => ({}),
      database: () => ({})
    };
    window.firebase.auth.Auth = { Persistence: { LOCAL: "LOCAL", SESSION: "SESSION", NONE: "NONE" } };
    document.head.appendChild = (sc) => {
      window.__loadedScripts.push(sc.src);
      if (sc.onload) sc.onload();
      return sc;
    };
  `);
  await sb.ensureFirebaseSDKLoaded(sb.getSavedCloudConfig(), { withAppCheck: true });
  assert.equal(loadedScripts.some(u => u.includes("firebase-app-check-compat.js")), false);
  assert.equal(await sb.getFirebaseAppCheckToken(), "");

  // 2. With appCheckSiteKey -> loads App Check SDK, sets debug token ONLY on localhost, attaches X-Firebase-AppCheck and retries once on 401 INVALID_APP_CHECK
  loadedScripts.length = 0;
  const acCalls = [];
  const tokenCalls = [];
  sb.__acCalls = acCalls;
  sb.__tokenCalls = tokenCalls;
  sb.$eval(`
    saveCloudCfgToStorage({
      apiKey: "AIzaSyTest",
      databaseURL: "https://test-default-rtdb.asia-southeast1.firebasedatabase.app",
      storeId: "HNI23",
      appCheckSiteKey: "6LeSiteKeyTest",
      appCheckDebugToken: "DBG_LOCAL_ONLY",
      gatewayUrl: "https://gw.example.test"
    });
    fbApp = {
      name: "app1",
      appCheck() {
        return {
          activate(prov, auto) { window.__acCalls.push({ prov, auto }); },
          getToken(force) { window.__tokenCalls.push(!!force); return Promise.resolve({ token: force ? "tok_fresh" : "tok_stale" }); }
        };
      }
    };
    document.head.appendChild = (sc) => {
      window.__loadedScripts.push(sc.src);
      if (String(sc.src).includes("firebase-app-check-compat.js")) {
        window.firebase.appCheck = Object.assign(() => fbApp.appCheck(), {
          ReCaptchaV3Provider: function(k) { this.siteKey = k; this.kind = "v3"; },
          ReCaptchaEnterpriseProvider: function(k) { this.siteKey = k; this.kind = "enterprise"; }
        });
      }
      if (sc.onload) sc.onload();
      return sc;
    };
    cloudUser = { uid: "u-reg", email: "admin@hni23.vn", getIdToken: async () => "id_tok_1" };
  `);
  await sb.activateAppCheckOnInstance(sb.getSavedCloudConfig());
  assert.equal(loadedScripts.some(u => u.includes("firebase-app-check-compat.js")), true);
  assert.equal(acCalls.length, 1);
  assert.equal(acCalls[0].prov.siteKey, "6LeSiteKeyTest");
  assert.equal(acCalls[0].prov.kind, "enterprise", "V21.0: mặc định Fraud Defense (reCAPTCHA Enterprise)");
  assert.equal(sb.$eval(`typeof self.FIREBASE_APPCHECK_DEBUG_TOKEN`), "undefined", "Debug token must NOT be set on public hostname");

  sb.$eval(`location = { protocol: "http:", hostname: "localhost", href: "http://localhost/" }; cloudAppCheckActivatedKey = "";`);
  await sb.activateAppCheckOnInstance(sb.getSavedCloudConfig());
  assert.equal(sb.$eval(`self.FIREBASE_APPCHECK_DEBUG_TOKEN`), "DBG_LOCAL_ONLY");
  sb.$eval(`location = { protocol: "https:", hostname: "hni23.netlify.app", href: "https://hni23.netlify.app/" }; delete self.FIREBASE_APPCHECK_DEBUG_TOKEN;`);

  const fetchReqs = [];
  sb.__fetchReqs = fetchReqs;
  sb.$eval(`
    let attempt = 0;
    fetch = async (url, opts) => {
      window.__fetchReqs.push({ url: String(url), headers: Object.assign({}, opts?.headers), body: opts?.body });
      attempt++;
      if (attempt === 1) {
        return { ok: false, status: 401, json: async () => ({ ok: false, error: "INVALID_APP_CHECK" }) };
      }
      return { ok: true, status: 200, json: async () => ({ ok: true, done: true }) };
    };
  `);
  const gwRes = await sb.callHniCloudGateway("/api/admin/reset-password", "POST", { uid: "u1" });
  assert.equal(gwRes.done, true);
  assert.equal(fetchReqs.length, 2);
  assert.equal(fetchReqs[0].headers["X-Firebase-AppCheck"], "tok_stale");
  assert.equal(fetchReqs[1].headers["X-Firebase-AppCheck"], "tok_fresh");

  // 3. resolveLoginEmail via POST /api/auth/resolve-alias (no Authorization, includes X-Firebase-AppCheck, retries p_ -> h_)
  fetchReqs.length = 0;
  sb.$eval(`
    fetch = async (url, opts) => {
      window.__fetchReqs.push({ url: String(url), headers: Object.assign({}, opts?.headers), body: JSON.parse(opts?.body || "{}") });
      const b = JSON.parse(opts?.body || "{}");
      if (b.aliasKey && b.aliasKey.startsWith("h_")) {
        return { ok: true, status: 200, json: async () => ({ ok: true, email: "phuong.t12@hni23.local" }) };
      }
      return { ok: true, status: 200, json: async () => ({ ok: false, error: "ALIAS_NOT_FOUND" }) };
    };
  `);
  const resolved = await sb.resolveLoginEmail("phuong", "Temp123");
  assert.equal(resolved.email, "phuong.t12@hni23.local");
  // V23.0: Gateway bản cũ (không trả all: true) -> hỏi khóa đầu, rồi hỏi các khóa còn lại cùng lúc
  assert.equal(fetchReqs.length, 3);
  assert.equal(fetchReqs[0].headers["Authorization"], undefined);
  assert.ok(fetchReqs[0].headers["X-Firebase-AppCheck"]);

  // 4. 429 RATE_LIMITED / 401 INVALID_APP_CHECK must throw and NEVER fall back to RTDB loginAlias
  const rtdbReads = [];
  sb.__rtdbReads = rtdbReads;
  sb.$eval(`
    fbDb = { ref: (p) => ({ once: async () => { window.__rtdbReads.push(p); return { val: () => ({ email: "leak@hni23.local" }) }; } }) };
    fetch = async () => ({ ok: false, status: 429, json: async () => ({ ok: false, error: "RATE_LIMITED", message: "Too many requests" }) });
  `);
  await assert.rejects(() => sb.resolveLoginEmail("phuong", "Temp123"), /Too many requests/);
  assert.equal(rtdbReads.length, 0, "429 from Gateway must fail closed without RTDB fallback");

  sb.$eval(`fetch = async () => ({ ok: false, status: 401, json: async () => ({ ok: false, error: "INVALID_APP_CHECK", message: "Bad App Check" }) });`);
  await assert.rejects(() => sb.resolveLoginEmail("phuong", "Temp123"), /Bad App Check/);
  assert.equal(rtdbReads.length, 0, "401 from Gateway must fail closed without RTDB fallback");

  // 5. file:// + relative /__mock_gateway__/... falls back cleanly to RTDB without calling fetch("file:///...")
  fetchReqs.length = 0;
  sb.$eval(`
    location = { protocol: "file:", hostname: "", origin: "null", href: "file:///index.html" };
    saveCloudCfgToStorage({
      apiKey: "AIzaSyTest",
      databaseURL: "https://test-default-rtdb.asia-southeast1.firebasedatabase.app",
      storeId: "HNI23",
      gatewayUrl: "/__mock_gateway__/hni23"
    });
    fbDb = {
      ref: (p) => ({
        once: async () => {
          window.__rtdbReads.push(p);
          return { val: () => (String(p).includes("/p_") ? { email: "nv.t99@hni23.local" } : null) };
        }
      })
    };
  `);
  const fileRes = await sb.resolveLoginEmail("nv", "Secret99");
  assert.equal(fileRes.email, "nv.t99@hni23.local");
  assert.equal(fetchReqs.length, 0);
  assert.ok(rtdbReads.some(p => p.includes("stores/HNI23/loginAlias/p_")));
});

test("M4-2: buildWebAppHtmlForExport, parseCloudProfileText, exportCloudProfileFileVerified, and getSavedCloudConfig preserve appCheckSiteKey/gatewayUrl & strip debug token", async (t) => {
  const idMap = new Map();
  const makeStub = (sel) => {
    if (!idMap.has(sel)) {
      idMap.set(sel, {
        value: "", textContent: "", innerHTML: "", checked: false, disabled: false, style: { display: "" },
        className: "", classList: { add() {}, remove() {}, toggle() {}, contains() { return false; } },
        setAttribute() {}, removeAttribute() {}, querySelectorAll: () => [], remove() {}
      });
    }
    return idMap.get(sel);
  };
  const docRoot = {
    cloneNode() { return docRoot; },
    querySelector(sel) { return makeStub(sel); },
    querySelectorAll() { return []; },
    outerHTML: "<html></html>"
  };
  const sb = createSandbox({ documentElement: docRoot });
  t.after(() => sb.__clearTimers());

  sb.buildWebAppHtmlForExport({
    apiKey: "AIzaExport",
    databaseURL: "https://p.firebaseio.com",
    storeId: "HNI23",
    appCheckSiteKey: "6LeExportSiteKey",
    gatewayUrl: "https://gw.hni23.workers.dev",
    appCheckDebugToken: "SECRET_DEBUG_SHOULD_STRIP",
    email: "admin@hni23.vn",
    password: "pw"
  });
  const embRaw = idMap.get("#hni23-cloud-config").textContent;
  const embCfg = JSON.parse(embRaw);
  assert.equal(embCfg.appCheckSiteKey, "6LeExportSiteKey");
  assert.equal(embCfg.gatewayUrl, "https://gw.hni23.workers.dev");
  assert.equal(embCfg.requireCloudLogin, true);
  assert.equal(embCfg.appCheckDebugToken, undefined);
  assert.equal(embCfg.email, undefined);
  assert.equal(embCfg.password, undefined);

  // parseCloudProfileText (JSON + JS snippet) extracts appCheckSiteKey & gatewayUrl
  const pJson = sb.parseCloudProfileText(JSON.stringify({
    storeId: "HNI23",
    firebaseConfig: { apiKey: "AIza1", databaseURL: "https://p.firebaseio.com", appCheckSiteKey: "6LeJsonKey", gatewayUrl: "https://gw1.workers.dev" }
  }));
  assert.equal(pJson.ok, true);
  assert.equal(pJson.firebaseConfig.appCheckSiteKey, "6LeJsonKey");
  assert.equal(pJson.firebaseConfig.gatewayUrl, "https://gw1.workers.dev");

  const pSnippet = sb.parseCloudProfileText(`
    const firebaseConfig = {
      apiKey: "AIzaSnip",
      databaseURL: "https://p.firebaseio.com",
      appCheckSiteKey: "6LeSnipKey",
      gatewayUrl: "https://gw2.workers.dev"
    };
  `);
  assert.equal(pSnippet.ok, true);
  assert.equal(pSnippet.firebaseConfig.appCheckSiteKey, "6LeSnipKey");
  assert.equal(pSnippet.firebaseConfig.gatewayUrl, "https://gw2.workers.dev");

  // exportCloudProfileFileVerified strips appCheckDebugToken while keeping appCheckSiteKey & gatewayUrl
  const downloads = [];
  sb.__downloads = downloads;
  sb.$eval(`
    downloadBlobFile = (content, name) => { window.__downloads.push({ content, name }); };
    uiPrompt = async () => "";
    cloudUser = { uid: "u-reg", email: "admin@hni23.vn" };
  `);
  await sb.exportCloudProfileFileVerified({
    apiKey: "AIzaExp",
    databaseURL: "https://p.firebaseio.com",
    storeId: "HNI23",
    appCheckSiteKey: "6LeProfKey",
    gatewayUrl: "https://gw3.workers.dev",
    appCheckDebugToken: "NEVER_EXPORT"
  });
  assert.equal(downloads.length, 1);
  const exportedProfile = JSON.parse(downloads[0].content);
  assert.equal(exportedProfile.firebaseConfig.appCheckSiteKey, "6LeProfKey");
  assert.equal(exportedProfile.firebaseConfig.gatewayUrl, "https://gw3.workers.dev");
  assert.equal(exportedProfile.firebaseConfig.appCheckDebugToken, undefined);

  // getSavedCloudConfig overlays embedded appCheckSiteKey / gatewayUrl onto saved localStorage config
  sb.saveCloudCfgToStorage({ apiKey: "AIzaLocal", databaseURL: "https://p.firebaseio.com", projectId: "p1", storeId: "HNI23" });
  sb.document.getElementById("hni23-cloud-config").textContent = JSON.stringify({
    apiKey: "AIzaLocal",
    databaseURL: "https://p.firebaseio.com",
    projectId: "p1",
    storeId: "HNI23",
    requireCloudLogin: true,
    appCheckSiteKey: "6LeMergedKey",
    gatewayUrl: "https://gw-merged.workers.dev"
  });
  const mergedCfg = sb.getSavedCloudConfig();
  assert.equal(mergedCfg.appCheckSiteKey, "6LeMergedKey");
  assert.equal(mergedCfg.gatewayUrl, "https://gw-merged.workers.dev");
});

test("M4-6: clampCloudPinIter enforces [10000, 2000000] bounds and parseCloudProfileText clamps untrusted pinIter", () => {
  const sb = createSandbox();
  assert.equal(sb.clampCloudPinIter(1), 10000);
  assert.equal(sb.clampCloudPinIter(9999), 10000);
  assert.equal(sb.clampCloudPinIter(10000), 10000);
  assert.equal(sb.clampCloudPinIter(500000.4), 500000);
  assert.equal(sb.clampCloudPinIter(2000000), 2000000);
  assert.equal(sb.clampCloudPinIter(999999999), 2000000);
  assert.equal(sb.clampCloudPinIter(0), sb.CLOUD_PIN_ITER);
  assert.equal(sb.clampCloudPinIter(-100), sb.CLOUD_PIN_ITER);
  assert.equal(sb.clampCloudPinIter(NaN), sb.CLOUD_PIN_ITER);
  assert.equal(sb.clampCloudPinIter(undefined), sb.CLOUD_PIN_ITER);
  assert.equal(sb.clampCloudPinIter(Infinity), sb.CLOUD_PIN_ITER);

  const makeProf = (iterVal) => JSON.stringify({
    storeId: "HNI23",
    firebaseConfig: { apiKey: "AIzaK", databaseURL: "https://p.firebaseio.com" },
    login: { email: "a@hni23.vn", pinProtected: true, passwordEnc: "AAAA", pinSalt: "BBBB", ...(iterVal !== undefined ? { pinIter: iterVal } : {}) }
  });
  assert.equal(sb.parseCloudProfileText(makeProf(50)).pinIter, 10000);
  assert.equal(sb.parseCloudProfileText(makeProf(99999999)).pinIter, 2000000);
  assert.equal(sb.parseCloudProfileText(makeProf(150000)).pinIter, 150000);
  assert.equal(sb.parseCloudProfileText(makeProf(undefined)).pinIter, 0);
  sb.__clearTimers();
});
