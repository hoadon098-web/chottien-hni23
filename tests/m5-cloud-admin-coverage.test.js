"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const vm = require("node:vm");
const { createM5Sandbox, resetSandboxDayEnv, getVnToday, makeMockFbDb } = require("./helpers/m5-sandbox.js");

const sb = createM5Sandbox();
test.after(() => sb.__clearTimers());

function makeRichMockFbDb(initialData = {}, opts = {}) {
  const base = makeMockFbDb(initialData, opts);
  let pushSeq = 0;
  const wrapRef = (pathStr) => {
    const r = base.ref(pathStr);
    const origOnce = r.once.bind(r);
    r.once = async () => {
      const snap = await origOnce();
      snap.forEach = (cb) => {
        const val = snap.val();
        if (val && typeof val === "object") {
          for (const k of Object.keys(val)) {
            cb({ key: k, val: () => val[k] });
          }
        }
      };
      return snap;
    };
    r.child = (sub) => wrapRef(pathStr ? `${pathStr}/${String(sub).replace(/^\/+/, "")}` : String(sub));
    r.push = (val) => {
      const id = `push_${++pushSeq}`;
      const childRef = wrapRef(pathStr ? `${pathStr}/${id}` : id);
      const p = val !== undefined ? childRef.set(val) : Promise.resolve();
      return {
        key: id,
        set: (v) => childRef.set(v),
        then: p.then.bind(p),
        catch: p.catch.bind(p)
      };
    };
    return r;
  };
  return {
    ...base,
    ref: (p) => wrapRef(p || "")
  };
}

function withTempUiStubs(stubs, fn) {
  const saved = {};
  for (const k of Object.keys(stubs)) {
    saved[k] = sb[k];
    sb[k] = stubs[k];
    if (sb.window && k in sb.window) sb.window[k] = stubs[k];
  }
  const cleanup = () => {
    for (const k of Object.keys(saved)) {
      sb[k] = saved[k];
      if (sb.window && k in sb.window) sb.window[k] = saved[k];
    }
  };
  try {
    const res = fn();
    if (res && typeof res.then === "function") return res.finally(cleanup);
    cleanup();
    return res;
  } catch (err) {
    cleanup();
    throw err;
  }
}

test("M5-CLOUD-1: 04-cloud-profile-file.js & 15-cloud-modal-ui.js cover PIN AES-GCM/XOR, profile apply, setup lock shield & action pw", async () => {
  resetSandboxDayEnv(sb, { year: 2026, month: 12, day: 12 });
  sb.saveStaffAuthConfig(null);
  sb.resetPwFail("cloud_pin");
  sb.resetPwFail("staff_pw");

  // AES-GCM PIN v2 roundtrip & legacy unxorCloudSecretWithPin
  const encObj = await sb.encryptCloudSecretWithPinV2("SecretFirebasePw!", "Pin123456");
  assert.equal(encObj.pinAlgo, "pbkdf2-aesgcm-v1");
  assert.equal(await sb.decryptCloudSecretWithPinV2(encObj, "Pin123456"), "SecretFirebasePw!");
  await assert.rejects(() => sb.decryptCloudSecretWithPinV2(encObj, "WrongPin!"));

  // Legacy XOR helper
  const pinSalt = "s99";
  const pin = "88776655";
  const keyHex = sb.sha256Hex("HNI23_CPIN::" + pinSalt + "::" + pin) + sb.sha256Hex("HNI23_CPIN2::" + pin + "::" + pinSalt);
  const plainUtf8 = unescape(encodeURIComponent("LegacyPass123"));
  let xorBin = "";
  for (let i = 0; i < plainUtf8.length; i++) {
    xorBin += String.fromCharCode(plainUtf8.charCodeAt(i) ^ (parseInt(keyHex.substr((i * 2) % keyHex.length, 2), 16) || 0));
  }
  assert.equal(sb.unxorCloudSecretWithPin(sb.btoa(xorBin), pin, pinSalt), "LegacyPass123");

  // parseCloudProfileText edge cases (.txt JS config + placeholder rejection + backup rejection)
  const badBackup = sb.parseCloudProfileText(JSON.stringify({ __hni23_snapshot: true, db: {} }));
  assert.equal(badBackup.ok, false);
  assert.equal(badBackup.isDataBackup, true);

  const badPlaceholder = sb.parseCloudProfileText(JSON.stringify({
    apiKey: "DÁN_API_KEY_FIREBASE_VÀO_ĐÂY",
    databaseURL: "https://ten-du-an.firebaseio.com"
  }));
  assert.equal(badPlaceholder.ok, false);

  const txtParsed = sb.parseCloudProfileText(`
    const firebaseConfig = { apiKey: "AIzaSyValid123", databaseURL: "https://hni23-rtdb.asia-southeast1.firebasedatabase.app/" };
    storeId = "HNI23";
    email = "ql.toan@hni23.vn";
    password = "pw999";
  `);
  assert.equal(txtParsed.ok, true);
  assert.equal(txtParsed.firebaseConfig.apiKey, "AIzaSyValid123");
  assert.equal(txtParsed.email, "ql.toan@hni23.vn");

  // Setup lock shield states & action pw modal
  sb.saveCloudCfgToStorage({
    apiKey: "AIzaSyValid123",
    databaseURL: "https://hni23-rtdb.asia-southeast1.firebasedatabase.app",
    projectId: "hni23-proj",
    storeId: "HNI23"
  });
  sb.saveStaffAuthConfig({ salt: "st_s", hash: sb.hashStaffPassword("MgrSecret1", "st_s"), hint: "Goi y QL" });
  sb.$eval(`{
    cloudUser = { uid: "u-mgr", email: "ql.toan@hni23.vn" };
    cloudServerRole = "manager";
    cloudServerRoleChecked = true;
    cloudConnected = true;
    cloudSetupUnlocked = false;
  }`);

  sb.openCloudSyncModal();
  sb.switchCloudModalTab("setup");
  sb.renderCloudSetupLockState();
  assert.ok(sb.document.getElementById("cloudSetupLockShield").innerHTML.includes("khóa bảo mật"));

  // Wrong staff pw x5 -> rate limit -> reset -> valid unlock via requireStaffPwForCloud & submitCloudActionPw
  await withTempUiStubs({ uiAlert: async () => {}, uiConfirm: async () => true }, async () => {
    let pwVerified = false;
    sb.requireStaffPwForCloud("Mở khóa Cloud", () => { pwVerified = true; }, { alwaysPrompt: true });
    assert.ok(sb.document.getElementById("cloudActionPwModal").classList.contains("open"));
    for (let i = 0; i < 5; i++) {
      sb.document.getElementById("cloudActionPwInput").value = "bad";
      sb.submitCloudActionPw();
    }
    assert.ok(sb.checkPwRateLimit("staff_pw") > 0);
    sb.resetPwFail("staff_pw");
    sb.document.getElementById("cloudActionPwInput").value = "MgrSecret1";
    sb.submitCloudActionPw();
    assert.equal(pwVerified, true);

    // Non-region manager blocked from unlockCloudSetupPanel; region admin unlocks directly
    sb.unlockCloudSetupPanel();
    assert.equal(sb.$eval(`cloudSetupUnlocked`), false);
    sb.$eval(`cloudUser = { uid: "u-reg", email: "admin@hni23.vn" }; cloudServerRole = "region"; cloudServerRoleChecked = true;`);
    sb.unlockCloudSetupPanel();
    assert.equal(sb.$eval(`cloudSetupUnlocked`), true);
    assert.equal(sb.document.getElementById("cloudConfigInput").value.includes("AIzaSyValid123"), true);
    sb.lockCloudSetupPanelNow();
    assert.equal(sb.$eval(`cloudSetupUnlocked`), false);
    assert.equal(sb.document.getElementById("cloudConfigInput").value, "");
    sb.$eval(`cloudUser = { uid: "u-mgr", email: "ql.toan@hni23.vn" }; cloudServerRole = "manager";`);

    // Apply PIN-protected profile in gate mode with wrong PIN then right PIN
    const pinJson = JSON.stringify({
      __hni23_cloud_profile: true,
      storeId: "HNI23",
      firebaseConfig: { apiKey: "AIzaSyValid123", databaseURL: "https://hni23-rtdb.asia-southeast1.firebasedatabase.app" },
      login: { email: "ql.toan@hni23.vn", pinProtected: true, ...encObj },
      managerEmails: ["ql.toan@hni23.vn"]
    });
    await withTempUiStubs({ uiPrompt: async () => "WrongPin" }, async () => {
      const okWrong = await sb.applyCloudProfileFromText(pinJson, "cfg.json", "gate");
      assert.equal(okWrong, false);
      assert.ok(sb.document.getElementById("gateCloudErr").textContent.includes("Không giải mã"));
    });
    sb.resetPwFail("cloud_pin");
    await withTempUiStubs({
      uiPrompt: async () => "Pin123456",
      initFirebaseInstance: async () => { throw new Error("mock_offline_gate"); }
    }, async () => {
      const okRight = await sb.applyCloudProfileFromText(pinJson, "cfg.json", "gate");
      assert.equal(okRight, true);
      assert.equal(sb.document.getElementById("gateCloudEmail").value, "ql.toan@hni23.vn");
      assert.equal(sb.document.getElementById("gateCloudPassword").value, "SecretFirebasePw!");
    });
    sb.closeCloudSyncModal();
  });
  sb.saveStaffAuthConfig(null);
});

test("M5-CLOUD-2: 12b-conflict-history-ui.js covers conflict center, apply cell, dismiss & history undo", async () => {
  resetSandboxDayEnv(sb, { year: 2026, month: 12, day: 12 });
  sb.saveCloudCfgToStorage({ apiKey: "AIzaSyValid123", databaseURL: "https://hni23-rtdb.asia-southeast1.firebasedatabase.app", storeId: "HNI23" });

  const dbMock = makeRichMockFbDb({
    stores: {
      HNI23: {
        conflicts: {
          "2026-12": {
            "cf_1": {
              at: 1700000000000,
              by: "ql.toan@hni23.vn",
              dk: "12",
              reason: "Trung sua o cuoc",
              kind: "conflict",
              cells: sb.packDayCells([{ t: "v", k: "cuoc", s: 0, mine: 45000, cloud: 75000 }])
            }
          }
        },
        history: {
          "2026-12": {
            "12": {
              "h_1": {
                at: 1700000050000,
                by: "nv.phuong@hni23.vn",
                kind: "nv0",
                changes: sb.packDayCells([{ t: "v", k: "cuoc", s: 0, from: 25000, to: 75000 }])
              }
            }
          }
        }
      }
    }
  });
  sb.__cfDb = dbMock;
  sb.$eval(`{
    fbDb = window.__cfDb;
    cloudUser = { uid: "u-mgr", email: "ql.toan@hni23.vn" };
    cloudServerRole = "manager";
    cloudServerRoleChecked = true;
    const d = ensureMonth().days[12];
    d.vals.cuoc[0] = 45000;
  }`);

  await sb.openConflictCenter("conflicts");
  const cfBody = sb.document.getElementById("conflictCenterBody").innerHTML;
  assert.ok(cfBody.includes("Trung sua o cuoc") && cfBody.includes("45.000") && cfBody.includes("75.000"));

  sb.applyConflictCell(0, 0, "b");
  assert.equal(sb.$eval(`db["2026-12"].days[12].vals.cuoc[0]`), 75000);

  await sb.switchConflictCenterTab("history");
  const histHtml = sb.document.getElementById("conflictCenterBody").innerHTML;
  assert.ok(histHtml.includes("25.000") && histHtml.includes("75.000"));

  sb.undoHistoryEntry(0);
  assert.equal(sb.$eval(`db["2026-12"].days[12].vals.cuoc[0]`), 25000, "Undo restores previous cell value");

  await sb.switchConflictCenterTab("conflicts");
  await sb.dismissConflictRecord(0);
  assert.equal(dbMock.getAt("stores/HNI23/conflicts/2026-12/cf_1"), null);
  sb.closeConflictCenter();
});

test("M5-ADMIN-1: 09-gateway-notify.js & 09b-gateway-notify-ui.js cover health, save config, TG webhook, reset pw & notify queue", async () => {
  resetSandboxDayEnv(sb, { year: 2026, month: 12, day: 12 });
  sb.saveCloudCfgToStorage({ apiKey: "AIzaSyValid123", databaseURL: "https://hni23-rtdb.asia-southeast1.firebasedatabase.app", storeId: "HNI23" });
  const gwDb = makeRichMockFbDb({});
  sb.__gwDb = gwDb;
  sb.$eval(`{
    fbDb = window.__gwDb;
    cloudUser = { uid: "u-reg", email: "admin@hni23.vn", getIdToken: async () => "tok_reg" };
    fbAuth = { currentUser: cloudUser };
    cloudServerRole = "region";
    cloudServerRoleChecked = true;
    const d = ensureMonth().days[12];
    d.vals.erp[0] = 1500000;
    d.staffDenoms[0] = [3, 0, 0, 0, 0, 0, 0, 0, 0];
    d.staffConfirms[0] = { ts: 1700000000000, time: "15:10", who: "Phương", sig: "s1" };
  }`);

  const fetchCalls = [];
  const origFetch = sb.fetch;
  sb.fetch = async (url, init) => {
    fetchCalls.push({ url: String(url), method: init?.method || "GET", body: init?.body ? JSON.parse(init.body) : null });
    if (String(url).endsWith("/api/health")) {
      return { ok: true, status: 200, async json() { return { ok: true, version: "V19.5", hasServiceAccount: true, hasFirebaseDb: true, hasTelegram: true }; } };
    }
    if (String(url).endsWith("/api/admin/telegram-webhook")) {
      return { ok: true, status: 200, async json() { return { ok: true, keyboard: [{ chatId: "-1001", sent: true }], commands: ["/menu", "/nv"] }; } };
    }
    if (String(url).endsWith("/api/admin/reset-password")) {
      return { ok: true, status: 200, async json() { return { ok: true }; } };
    }
    if (String(url).endsWith("/api/notify")) {
      return { ok: true, status: 200, async json() { return { ok: true, delivered: true }; } };
    }
    return { ok: true, status: 200, async json() { return { ok: true }; } };
  };

  try {
    await withTempUiStubs({ uiAlert: async () => {} }, async () => {
      sb.document.getElementById("inpGatewayUrl").value = "https://gw.hni23.workers.dev";
      sb.document.getElementById("chkNotifyEnabled").checked = true;
      sb.document.getElementById("chkNotifyOnStaffClose").checked = true;
      sb.document.getElementById("chkNotifyOnDayLock").checked = true;
      sb.document.getElementById("inpDiffAlertVnd").value = "100000";
      sb.document.getElementById("inpTgBotToken").value = "12345:TG_SECRET";
      sb.document.getElementById("inpTgChatId").value = "-1001";
      sb.document.getElementById("inpZaloWebhookUrl").value = "https://zalo.example/hook";

      await sb.testCloudGatewayFromUI();
      assert.ok(sb.document.getElementById("gwHealthStatus").textContent.includes("Gateway hoạt động"));

      await sb.saveGatewayAndNotifyConfigFromUI();
      assert.equal(gwDb.getAt("stores/HNI23/notifySecrets/tgBotToken"), "12345:TG_SECRET");

      await sb.enableTelegramLookupFromUI();
      assert.ok(sb.document.getElementById("gwNotifyStatusMsg").textContent.includes("Đã bật tra cứu"));

      await sb.sendTestNotificationFromUI();
      await sb.sendManualEndOfDayNotification(12);
      assert.ok(fetchCalls.some(c => c.url.endsWith("/api/notify") && c.body.eventType === "eod_report"));

      // Direct manager browser fallback
      const directRes = await sb.dispatchHniNotification({
        eventType: "custom",
        title: "Direct test",
        text: "Noi dung thu",
        dedupeKey: "k_direct_1",
        forceDirectOnly: true
      });
      assert.equal(directRes.ok, true);
      assert.equal(directRes.via, "direct-manager");
      assert.ok(fetchCalls.some(c => c.url.includes("api.telegram.org")));
      assert.ok(fetchCalls.some(c => c.url === "https://zalo.example/hook"));

      // Region direct reset password modal
      sb.$eval(`rrAccountMetaCache["uid_nv1"] = { uid: "uid_nv1", role: "staff", displayName: "nv.an — An", uname: "nv.an" };`);
      sb.openRegionDirectResetPwModal("uid_nv1");
      assert.ok(sb.document.getElementById("regionResetPwModal").classList.contains("open"));
      sb.fillRandomResetPw();
      assert.ok(sb.document.getElementById("rrResetNewPw").value.length === 8);
      sb.document.getElementById("rrResetNewPw").value = "NewPass123";
      await sb.submitRegionDirectResetPw();
      assert.ok(fetchCalls.some(c => c.url.endsWith("/api/admin/reset-password") && c.body.uid === "uid_nv1"));

      // notifyQueueWatcher + rate limit + staffQueueDedupeKey
      sb.startNotifyQueueWatcher("HNI23");
      gwDb.emit("stores/HNI23/notifyQueue", "value", {
        q1: { eventType: "staff_close", text: "NV An chot ca", byUid: "uid_nv1", dedupeKey: "cron_eod_2026_12_d12" }
      });
      await new Promise(r => setTimeout(r, 30));
      assert.ok(fetchCalls.some(c => c.url.endsWith("/api/notify") && c.body.dedupeKey === "staffq_q1"), "Never borrows Cron dedupe key");
      sb.stopNotifyQueueWatcher();
    });
  } finally {
    sb.fetch = origFetch;
  }
});

test("M5-ADMIN-2: 04-late-submits-audit-backup.js & 04b-audit-backup-modals.js cover audit filters/CSV, cloud backup, late submits & clientErrors", async () => {
  resetSandboxDayEnv(sb, { year: 2026, month: 12, day: 12 });
  sb.saveCloudCfgToStorage({ apiKey: "AIzaSyValid123", databaseURL: "https://hni23-rtdb.asia-southeast1.firebasedatabase.app", storeId: "HNI23" });
  const admDb = makeRichMockFbDb({
    stores: {
      HNI23: {
        audit: {
          "a1": { ts: sb.Date.now() - 1000, by: "ql.toan@hni23.local", role: "manager", action: "Khóa sổ", detail: "Ngày 12" },
          "a2": { ts: sb.Date.now() - 500, by: "admin@hni23.local", role: "region", action: "⚠️ Cảnh báo lệch", detail: "Lệch 200k" }
        },
        clientErrors: {
          "e1": { ts: sb.Date.now() - 200, by: "nv.an@hni23.local", ver: "V19.5", msg: "TypeError: x", where: "main.js:10", stack: "s1" },
          "e2": { ts: sb.Date.now() - 100, by: "nv.binh@hni23.local", ver: "V19.5", msg: "TypeError: x", where: "main.js:10", stack: "s1" }
        },
        backupIndex: {
          "2026-12-01": { createdAt: 1, by: "a@x", size: 10 },
          "2026-12-02": { createdAt: 2, by: "a@x", size: 10 },
          "2026-12-03": { createdAt: 3, by: "a@x", size: 10 },
          "2026-12-04": { createdAt: 4, by: "a@x", size: 10 },
          "2026-12-05": { createdAt: 5, by: "a@x", size: 10 },
          "2026-12-06": { createdAt: 6, by: "a@x", size: 10 },
          "2026-12-07": { createdAt: 7, by: "a@x", size: 10 }
        }
      }
    }
  });
  sb.__admDb = admDb;
  const lateDay = sb.createEmptyDay();
  lateDay.staffDenoms[0] = [2, 0, 0, 0, 0, 0, 0, 0, 0];
  sb.$eval(`{
    firebase = { database: { ServerValue: { TIMESTAMP: ${sb.Date.now()} } } };
    fbDb = window.__admDb;
    cloudUser = { uid: "u-reg", email: "admin@hni23.local" };
    cloudServerRole = "region";
    cloudServerRoleChecked = true;
    cloudConnected = true;
    cloudPendingDirtyKeys.clear();
    cloudPushInFlight = false;
    cloudBackupDoneDay = "";
    const d = ensureMonth().days[12];
    d.vals.erp[0] = 500000;
    cloudLastSyncedMap["2026-12/day/12"] = JSON.stringify(extractDayForCloud(d));
    lateSubItems = {
      "ls_1": { mk: "2026-12", dk: "12", slots: "1", by: "nv.an@hni23.local", ts: ${sb.Date.now()}, reason: "gui tre 1", payload: ${JSON.stringify(JSON.stringify(lateDay))} },
      "ls_2": { mk: "2026-12", dk: "12", slots: "1", by: "nv.binh@hni23.local", ts: ${sb.Date.now()}, reason: "gui tre 2", payload: ${JSON.stringify(JSON.stringify(lateDay))} }
    };
  }`);

  await withTempUiStubs({ uiAlert: async () => {}, uiConfirm: async () => true }, async () => {
    // Late submits modal + download + resolve all
    sb.openLateSubmitModal();
    assert.ok(sb.document.getElementById("lateSubmitModal").innerHTML.includes("gui tre 1"));
    sb.downloadLateSubmit("ls_1");
    await sb.resolveAllLateSubmits();
    assert.equal(Object.keys(sb.$eval(`lateSubItems`)).length, 0);

    // Audit log modal + search + warnOnly + CSV export + reset (2 seeded + 1 from resolveAllLateSubmits)
    await sb.openCloudAuditLog();
    assert.equal(sb.getFilteredAuditLogRows().length, 3);
    sb.document.getElementById("auditWarnOnly").checked = true;
    sb.renderAuditLogTable();
    assert.equal(sb.getFilteredAuditLogRows().length, 1);
    sb.exportFilteredAuditLogCsv();
    sb.resetAuditLogFilters();
    assert.equal(sb.getFilteredAuditLogRows().length, 3);

    // Daily cloud backup + prune > 7 + backup list modal
    sb.$eval(`cloudPendingDirtyKeys.clear();`);
    const okBk = await sb.maybeRunDailyCloudBackup(true);
    assert.equal(okBk, true);
    const idxAfter = admDb.getAt("stores/HNI23/backupIndex");
    assert.equal(Object.keys(idxAfter).length, 7, "Pruned oldest backup keeping 7");
    await sb.openCloudBackupList();
    const todayDisp = sb.localDateKey().split("-").reverse().join("/");
    assert.ok(sb.document.getElementById("cloudBackupModal").innerHTML.includes(todayDisp));

    // Client error log grouping + clear
    await sb.openClientErrorLog();
    assert.ok(sb.document.getElementById("clientErrorModal").innerHTML.includes("TypeError: x"));
    await sb.clearClientErrorLog();
    assert.equal(admDb.getAt("stores/HNI23/clientErrors"), null);

    // flushClientErrors queue
    sb.$eval(`clientErrQueue.push({ at: Date.now(), msg: "Flush err", where: "test", stack: "", ua: "node" });`);
    sb.flushClientErrors();
    assert.ok(admDb.getAt("stores/HNI23/clientErrors"));
  });
});

test("M5-ADMIN-3: 02-roles-login-session.js, 02b-admin-temp-code.js & 05b-admin-roles-ui.js cover account roles, lock, kick, temp code & change pw", async () => {
  resetSandboxDayEnv(sb, { year: 2026, month: 12, day: 12 });
  sb.saveCloudCfgToStorage({ apiKey: "AIzaSyValid123", databaseURL: "https://hni23-rtdb.asia-southeast1.firebasedatabase.app", storeId: "HNI23" });
  const roleDb = makeRichMockFbDb({
    stores: {
      HNI23: {
        roles: { "u-reg": "region", "u-st1": "staff", "u-mgr1": "manager" },
        roleNames: { "u-reg": "admin — Quan Tri", "u-st1": "nv.an — Nguyen An", "u-mgr1": "ql.binh — Tran Binh" },
        staffSlots: { "u-st1": "0" },
        loginAlias: { "legacy_key": { email: "nv.an.t1@hni23.local", at: 100 } },
        mustChangePw: { "u-reg": true }
      }
    }
  });
  sb.__roleDb = roleDb;
  let updatedPw = "";
  let createdTmpEmail = "";
  const origFetch = sb.fetch;
  sb.fetch = async (url, init) => {
    if (String(url).endsWith("/api/admin/create-user")) {
      const b = JSON.parse(init.body);
      return { ok: true, status: 200, async json() { return { ok: true, uid: "uid_gw_new", reclaimed: false, email: b.email }; } };
    }
    return { ok: true, status: 200, async json() { return { ok: true }; } };
  };

  try {
    await withTempUiStubs({ uiAlert: async () => {}, uiConfirm: async () => true }, async () => {
      sb.$eval(`
        firebase = {
          auth: { EmailAuthProvider: { credential: (em, pw) => ({ em, pw }) } },
          database: { ServerValue: { TIMESTAMP: ${sb.Date.now()} } },
          initializeApp: (cfg, name) => ({
            auth: () => ({
              createUserWithEmailAndPassword: async (em, pw) => { window.__createdTmpEmail = em; return { user: { uid: "uid_tmp_new", delete: async () => {} } }; },
              signOut: async () => {}
            }),
            delete: async () => {}
          })
        };
        fbDb = window.__roleDb;
        cloudUser = { uid: "u-reg", email: "admin@hni23.local", getIdToken: async () => "tok" };
        fbAuth = {
          currentUser: Object.assign({
            reauthenticateWithCredential: async () => {},
            updatePassword: async (p) => { window.__updatedPw = p; },
            getIdTokenResult: async () => ({ authTime: new Date().toUTCString() })
          }, cloudUser),
          signOut: async () => {}
        };
        cloudServerRole = "region";
        cloudServerRoleChecked = true;
        cloudConnected = true;
      `);

      // loadRegionRolesList + toggleLock + kick + changeStaffSlot + changeRole + issueTempCode
      await sb.loadRegionRolesList();
      assert.ok(sb.document.getElementById("regionRolesList").innerHTML.includes("nv.an"));

      await sb.regionToggleLock("u-st1", true);
      assert.equal(roleDb.getAt("stores/HNI23/roles/u-st1"), "off:staff");
      await sb.regionToggleLock("u-st1", false);
      assert.equal(roleDb.getAt("stores/HNI23/roles/u-st1"), "staff");

      await sb.regionKickSessions("u-mgr1");
      assert.ok(roleDb.getAt("stores/HNI23/kick/u-mgr1") > 0);

      await sb.regionChangeStaffSlot("u-st1", "2");
      assert.equal(roleDb.getAt("stores/HNI23/staffSlots/u-st1"), "2");

      await sb.regionChangeRole("u-mgr1", "staff");
      assert.equal(roleDb.getAt("stores/HNI23/roles/u-mgr1"), "staff");

      assert.match(sb.makeTempCode(), /^[A-Z2-9]{8}$/);
      await sb.regionIssueTempCode("u-st1");
      createdTmpEmail = sb.$eval(`window.__createdTmpEmail`);
      assert.ok(createdTmpEmail.startsWith("nv.an.t"));
      assert.equal(roleDb.getAt("stores/HNI23/roles/u-st1"), null, "Old UID replaced by temp-code UID");
      assert.equal(roleDb.getAt("stores/HNI23/roles/uid_tmp_new"), "staff");

      // Create account via Gateway
      sb.saveGatewayPublicConfigLocal({ gatewayUrl: "https://gw.hni23.workers.dev" });
      sb.document.getElementById("rrNewUser").value = "nv.moi";
      sb.document.getElementById("rrNewPw").value = "Pass1234";
      sb.document.getElementById("rrNewName").value = "Nguyen Moi";
      sb.document.getElementById("rrNewRole").value = "staff";
      sb.toggleRrNewStaffSlotUI();
      sb.document.getElementById("rrNewStaffSlot").value = "3";
      await sb.regionCreateAccountFromUI();
      assert.equal(roleDb.getAt("stores/HNI23/roles/uid_gw_new"), "staff");
      assert.equal(roleDb.getAt("stores/HNI23/staffSlots/uid_gw_new"), "3");

      // Force change pw modal & cloudChangePw modal
      await sb.checkMustChangePassword("HNI23");
      assert.ok(sb.document.getElementById("forceChangePwModal").classList.contains("open"));
      // V25.2: gõ lại đúng mật khẩu tạm thì không cho (máy chủ nhận reauth = trùng mật khẩu đang dùng)
      sb.document.getElementById("fcpNew").value = "MatKhauTam1"; sb.document.getElementById("fcpNew2").value = "MatKhauTam1";
      await sb.submitForceChangePw();
      assert.match(sb.document.getElementById("fcpErr").textContent, /KHÁC mật khẩu tạm/);
      sb.$eval(`fbAuth.currentUser.reauthenticateWithCredential = async () => { throw new Error("auth/wrong-password"); };`);
      sb.document.getElementById("fcpNew").value = "ForcePw99";
      sb.document.getElementById("fcpNew2").value = "ForcePw99";
      await sb.submitForceChangePw();
      updatedPw = sb.$eval(`window.__updatedPw`);
      assert.equal(updatedPw, "ForcePw99");
      assert.equal(roleDb.getAt("stores/HNI23/mustChangePw/u-reg"), null);

      sb.$eval(`fbAuth.currentUser.reauthenticateWithCredential = async () => {};`);
      sb.openCloudChangePwModal();
      sb.toggleCloudChangePwVisibility(true);
      assert.equal(sb.document.getElementById("ccpNewPw").type, "text");
      sb.document.getElementById("ccpCurrentPw").value = "ForcePw99";
      sb.document.getElementById("ccpNewPw").value = "CloudNew88";
      sb.document.getElementById("ccpNewPw2").value = "CloudNew88";
      await sb.submitCloudChangePw();
      assert.equal(sb.$eval(`window.__updatedPw`), "CloudNew88");

      // Manager session chip + account watchers
      sb.showMgrSessionChip(14);
      assert.ok(sb.document.getElementById("mgrSessionChip").textContent.includes("14 phút"));
      sb.lockManagerSessionFromChip();
      assert.equal(sb.document.getElementById("mgrSessionChip"), null);
    });
  } finally {
    sb.fetch = origFetch;
  }
});

test("M5-DATA-1: 07-clear-data.js & 09-staff-slots.js cover clear staff day/month/whole-day & staff swap/leave/undo", async () => {
  resetSandboxDayEnv(sb, { year: 2026, month: 12, day: 12 });
  sb.$eval(`
    const m = ensureMonth();
    m.days[5].vals.erp[0] = 250000;
    m.days[5].vals.cuoc[1] = 80000;
    m.days[5].staffNotes[0] = "Ghi chu ngay 5";
    m.days[5].bccsCcqItems = [{ id: "ccq_d5", label: "CCQ", amount: 55000, status: "applied", assignedStaffIdx: 0 }];
    m.days[6].vals.erp[0] = 150000;
    m.days[6].locked = true;
  `);

  await withTempUiStubs({ uiAlert: async () => {}, uiConfirm: async () => true, uiPrompt: async (_m, def) => def }, async () => {
    // Clear single staff day 5
    sb.openClearDataModal("staff", 5, 0);
    assert.ok(sb.document.getElementById("clearDataPreviewBox").innerHTML.includes("250.000"));
    sb.executeClearDataAction();
    await new Promise(r => setTimeout(r, 20));
    assert.equal(sb.$eval(`db["2026-12"].days[5].vals.erp[0]`), 0);
    assert.equal(sb.$eval(`db["2026-12"].days[5].vals.cuoc[1]`), 80000, "Other staff untouched");
    assert.equal(sb.$eval(`db["2026-12"].days[5].bccsCcqItems[0].status`), "pending", "Applied CCQ returns to pending");

    // Scope = month preserves locked day 6 while clearing unlocked days
    sb.$eval(`db["2026-12"].days[5].vals.erp[0] = 300000;`);
    sb.openClearDataModal("staff", 5, 0);
    sb.document.getElementById("clearStaffScopeSel").value = "month";
    sb.onClearStaffScopeChange();
    assert.ok(sb.document.getElementById("clearDataPreviewBox").innerHTML.includes("Ngày 6"));
    sb.executeClearDataAction();
    await new Promise(r => setTimeout(r, 20));
    assert.equal(sb.$eval(`db["2026-12"].days[5].vals.erp[0]`), 0);
    assert.equal(sb.$eval(`db["2026-12"].days[6].vals.erp[0]`), 150000, "Locked day 6 preserved");

    // Clear whole day 5 (which still has cuoc[1] = 80000)
    sb.openClearDataModal("day", 5);
    sb.executeClearDataAction();
    await new Promise(r => setTimeout(r, 20));
    assert.equal(sb.$eval(`db["2026-12"].days[5].vals.cuoc[1]`), 0);

    // 09-staff-slots: swap + leave + undo swap + updStaffCfg swap path
    sb.$eval(`db["2026-12"].days[3].vals.erp[0] = 500000;`);
    sb.openStaffSlotModal(0);
    sb.document.getElementById("ssmName").value = "Nhan Vien Moi";
    sb.document.getElementById("ssmErp").value = "888999";
    sb.document.getElementById("ssmFrom").value = "10";
    await sb.submitStaffSlotSwap(0);
    assert.equal(sb.$eval(`db["2026-12"].staff[0].name`), "Nhan Vien Moi");
    assert.equal(sb.$eval(`getDayStaffName(db["2026-12"], 3, 0)`), "Phương", "Prior day 3 keeps Phương");

    await sb.undoLatestStaffSwap(0);
    assert.equal(sb.$eval(`db["2026-12"].staff[0].name`), "Phương");

    sb.openStaffSlotModal(0);
    sb.document.getElementById("ssmLeaveFrom").value = "11";
    await sb.submitStaffSlotLeave(0);
    assert.equal(sb.$eval(`db["2026-12"].staff[0].name`), "NV1");

    await sb.undoLatestStaffSwap(0);
    await sb.updStaffCfg(0, "name", "Phương Mới");
    assert.equal(sb.$eval(`db["2026-12"].staff[0].name`), "Phương Mới");
  });
});

test("M5-EDGE-CLOUD-ADMIN: login gate, signOut, gateway errors, audit filters, role/pw validation & staff swap edge guards", async () => {
  const { ty, tm, td } = getVnToday(sb);
  resetSandboxDayEnv(sb, { year: ty, month: tm, day: td });

  await withTempUiStubs({ uiAlert: async () => {}, uiConfirm: async () => true }, async () => {
    // 1. 05-login-gate-signout.js: showCloudLoginGate, submitCloudGateLogin validation/errors, version compare, signOut
    sb.saveCloudCfgToStorage({ apiKey: "AIzaSyValid123", databaseURL: "https://hni23-rtdb.asia-southeast1.firebasedatabase.app", storeId: "HNI23" });
    sb.showCloudLoginGate(false, "Vui long dang nhap");
    assert.equal(sb.document.body.classList.contains("cloud-gate-locked"), true);

    sb.document.getElementById("gateCloudEmail").value = "";
    sb.document.getElementById("gateCloudPassword").value = "";
    await sb.submitCloudGateLogin();
    assert.ok(sb.document.getElementById("gateCloudErr").textContent.includes("nhập đủ"));

    sb.document.getElementById("gateCloudEmail").value = "mgr@hni23.vn";
    sb.document.getElementById("gateCloudPassword").value = "wrongpw";
    await withTempUiStubs({
      initFirebaseInstance: async () => true,
      applySafeFirebasePersistence: async () => {},
      signInWithLoginId: async () => { const e = new Error("bad"); e.code = "auth/wrong-password"; throw e; }
    }, async () => {
      await sb.submitCloudGateLogin();
      assert.ok(sb.document.getElementById("gateCloudErr").textContent.length > 0);
    });

    // Successful gate login unlock smooth (with real fbDb role & auth/wrong-password)
    const dbGate = makeRichMockFbDb({
      stores: { HNI23: { roles: { "u-gate": "manager" }, roleNames: { "u-gate": "mgr" } } }
    });
    sb.__gateDb = dbGate;
    sb.$eval(`fbDb = window.__gateDb;`);
    await withTempUiStubs({
      initFirebaseInstance: async () => true,
      applySafeFirebasePersistence: async () => {},
      signInWithLoginId: async () => ({ user: { uid: "u-gate", email: "mgr@hni23.vn", getIdToken: async () => "t" } })
    }, async () => {
      await sb.submitCloudGateLogin();
    });
    sb.unlockCloudLoginGateSmooth(false);
    await new Promise(r => setTimeout(r, 550));
    assert.equal(sb.document.body.classList.contains("cloud-gate-locked"), false);

    // compareVersionStrings + noteRemoteAppVersion + signOut unsynced abort (network failure prevents flush)
    assert.equal(sb.compareVersionStrings("V19.6", "V19.5"), 1);
    assert.equal(sb.compareVersionStrings("V19.5", "V19.5"), 0);
    sb.noteRemoteAppVersion("V99.1");
    sb.__failGateDb = {
      ref: () => ({
        once: async () => { throw new Error("offline"); },
        update: async () => { throw new Error("offline"); },
        set: async () => { throw new Error("offline"); }
      })
    };
    sb.$eval(`{
      fbDb = window.__failGateDb;
      cloudUser = { uid: "u-gate", email: "mgr@hni23.vn" };
      ensureMonth().days[1].vals.erp[0] = 50000;
      cloudPendingDirtyKeys.add(getMonthKey() + "/day/1");
    }`);
    const aborted = await sb.signOutFirebaseCloud("", { abortIfUnsynced: true, skipFlush: false });
    assert.equal(aborted, false);
    sb.$eval(`fbDb = window.__gateDb; cloudPendingDirtyKeys.clear(); ensureMonth().days[1].vals.erp[0] = 0;`);
    await sb.signOutFirebaseCloud("", { silent: true, skipFlush: true });

    // 2. 09-gateway-notify.js & 09b-gateway-notify-ui.js error & validation branches
    sb.document.getElementById("inpGatewayUrl").value = "ftp://bad";
    await sb.testCloudGatewayFromUI();
    assert.ok(sb.document.getElementById("gwHealthStatus").textContent.includes("https://"));
    await sb.saveGatewayAndNotifyConfigFromUI();

    sb.document.getElementById("inpGatewayUrl").value = "";
    sb.saveGatewayPublicConfigLocal({ gatewayUrl: "" });
    await sb.enableTelegramLookupFromUI();
    assert.ok(sb.document.getElementById("gwNotifyStatusMsg").textContent.includes("Chưa cài URL"));

    // Staff RATE_LIMITED does NOT bypass into notifyQueue
    sb.$eval(`fbDb = window.__gateDb; cloudUser = { uid: "u-st", email: "nv@hni23.vn" }; cloudServerRole = "staff";`);
    sb.saveGatewayPublicConfigLocal({ gatewayUrl: "https://gw.hni23.workers.dev" });
    const origFetch = sb.fetch;
    sb.fetch = async () => ({ ok: false, status: 429, async json() { return { ok: false, error: "RATE_LIMITED", message: "Too many" }; } });
    try {
      await assert.rejects(() => sb.dispatchHniNotification({ text: "spam", dedupeKey: "s1" }));
      assert.equal(dbGate.getAt("stores/HNI23/notifyQueue"), null);
    } finally {
      sb.fetch = origFetch;
    }
    assert.equal((await sb.dispatchHniNotification({ text: "" })).error, "EMPTY_TEXT");

    // 3. 02b-admin-temp-code.js + 05b-admin-roles-ui.js validation/error branches
    sb.$eval(`{
      cloudUser = { uid: "u-reg", email: "admin@hni23.local", getIdToken: async () => "t" };
      cloudServerRole = "region";
      cloudServerRoleChecked = true;
    }`);
    sb.document.getElementById("ccpCurrentPw").value = "";
    await sb.submitCloudChangePw();
    assert.ok(sb.document.getElementById("ccpErr").textContent.includes("hiện tại"));
    sb.document.getElementById("ccpCurrentPw").value = "OldPass12";
    sb.document.getElementById("ccpNewPw").value = "Abc1234";
    sb.document.getElementById("ccpNewPw2").value = "Abc1234";
    await sb.submitCloudChangePw();
    assert.ok(sb.document.getElementById("ccpErr").textContent.includes("8 ký tự"));
    sb.document.getElementById("ccpNewPw").value = "OldPass12";
    sb.document.getElementById("ccpNewPw2").value = "OldPass12";
    await sb.submitCloudChangePw();
    assert.ok(sb.document.getElementById("ccpErr").textContent.includes("khác"));

    const edgeAlerts = [];
    await withTempUiStubs({ uiAlert: async (m) => edgeAlerts.push(String(m)) }, async () => {
      sb.document.getElementById("rrNewUser").value = "x";
      await sb.regionCreateAccountFromUI();
      assert.ok(edgeAlerts.some(a => a.includes("Tên đăng nhập 3–30")));
      sb.document.getElementById("rrNewUser").value = "nv.valid";
      sb.document.getElementById("rrNewPw").value = "Abc1234";
      await sb.regionCreateAccountFromUI();
      assert.ok(edgeAlerts.some(a => a.includes("tối thiểu 8 ký tự")));

      sb.document.getElementById("rrUidInput").value = "bad";
      await sb.regionGrantRoleFromUI();
      assert.ok(edgeAlerts.some(a => a.includes("UID không hợp lệ")));
      sb.$eval(`cloudUser.uid = "u_region_1";`);
      sb.document.getElementById("rrUidInput").value = "u_region_1";
      await sb.regionGrantRoleFromUI();
      assert.ok(edgeAlerts.some(a => a.includes("chính mình")));
      await sb.regionChangeRole("u_region_1", "staff");
      assert.equal(sb.$eval(`cloudServerRole`), "region");
      sb.$eval(`cloudUser.uid = "u-reg";`);

      // 4. 04b-audit-backup-modals.js filter combinations & 07-clear-data / 09-staff-slots edge guards
      sb.$eval(`auditLogCachedRows = [
        { ts: Date.now(), by: "ql.toan@hni23.local", role: "manager", action: "Khóa sổ", detail: "Ngay 12" },
        { ts: Date.now() - 40 * 86400000, by: "admin@hni23.local", role: "region", action: "⚠️ Cảnh báo", detail: "Cu" }
      ];`);
      sb.document.getElementById("auditTimeSelect").value = "today";
      assert.equal(sb.getFilteredAuditLogRows().length, 1);
      sb.document.getElementById("auditTimeSelect").value = "7d";
      assert.equal(sb.getFilteredAuditLogRows().length, 1);
      sb.document.getElementById("auditTimeSelect").value = "30d";
      assert.equal(sb.getFilteredAuditLogRows().length, 1);
      sb.document.getElementById("auditSearchInput").value = "khoa so";
      assert.equal(sb.getFilteredAuditLogRows().length, 1);
      sb.resetAuditLogFilters();
      assert.equal(sb.getFilteredAuditLogRows().length, 2);

      assert.equal(sb.clearSingleStaffInDayObj(null, 0), false);
      assert.equal(sb.doesStaffHaveAnyDayDataFull(99, 0), false);
      const beforeSlot0Name = sb.$eval(`ensureMonth().staff[0].name`);
      sb.document.getElementById("ssmName").value = "";
      await sb.submitStaffSlotSwap(0);
      assert.ok(edgeAlerts.some(a => a.includes("tên") || a.includes("hợp lệ") || a.includes("nhập")));
      sb.document.getElementById("ssmName").value = "Phương Mới";
      sb.document.getElementById("ssmFrom").value = "99";
      await sb.submitStaffSlotSwap(0);
      await sb.updStaffCfg(0, "invalidField", "x");
      assert.equal(sb.$eval(`ensureMonth().staff[0].name`), beforeSlot0Name);
    });
    sb.$eval(`cloudUser = null; cloudServerRole = null;`);
  });
});

test("M5-BRANCH-ADMIN-CLOUD: 09b-gateway-ui, 04b-audit-modals, 05b-roles-ui & 02b-temp-code error/empty/UI branches", async () => {
  const { ty, tm, td } = getVnToday(sb);
  resetSandboxDayEnv(sb, { year: ty, month: tm, day: td });
  sb.saveCloudCfgToStorage({ apiKey: "AIzaSyValid123", databaseURL: "https://hni23-rtdb.asia-southeast1.firebasedatabase.app", storeId: "HNI23" });

  const alerts = [];
  await withTempUiStubs({ uiAlert: async (m) => alerts.push(String(m)), uiConfirm: async () => false }, async () => {
    // 1. 09b-gateway-notify-ui.js: HTTP errors, missing fields, Zalo bot mode, offline saves
    sb.$eval(`{
      fbDb = null; cloudUser = null; cloudServerRole = null;
    }`);
    sb.document.getElementById("inpGatewayUrl").value = "https://gw.test";
    sb.document.getElementById("selZaloMode").value = "bot";
    sb.document.getElementById("inpZaloWebhookUrl").value = "ftp://invalid";
    await sb.saveGatewayAndNotifyConfigFromUI(); // invalid Zalo webhook url alert
    assert.ok(alerts.some(a => a.includes("URL Webhook Zalo không hợp lệ")));
    sb.document.getElementById("inpZaloWebhookUrl").value = "https://zalo.hook/ok";
    await sb.saveGatewayAndNotifyConfigFromUI(); // offline local save
    assert.ok(sb.document.getElementById("gwNotifyStatusMsg").textContent.includes("trên máy này"));

    const origFetch = sb.fetch;
    sb.fetch = async () => ({ ok: false, status: 500, async json() { return { ok: false, error: "GW_DOWN", message: "Worker down" }; } });
    try {
      await sb.testCloudGatewayFromUI();
      assert.ok(sb.document.getElementById("gwHealthStatus").textContent.includes("Không kết nối được"));
    } finally {
      sb.fetch = origFetch;
    }

    alerts.length = 0;
    await sb.sendTestNotificationFromUI(); // no cloudUser
    assert.ok(alerts.some(a => a.includes("đăng nhập Cloud")));
    await sb.sendManualEndOfDayNotification(td); // no cloudUser
    assert.ok(alerts.some(a => a.includes("đăng nhập Cloud trước khi gửi")));
    sb.openRegionDirectResetPwModal("u1"); // non-region block
    assert.equal(sb.document.getElementById("regionResetPwModal").classList.contains("open"), false);

    sb.$eval(`{
      fbDb = { ref: () => ({ once: async () => { throw new Error("db_err"); }, set: async () => { throw new Error("db_err"); }, update: async () => { throw new Error("db_err"); } }) };
      cloudUser = { uid: "u-reg", email: "admin@hni23.local", getIdToken: async () => "t" };
      fbAuth = { currentUser: cloudUser };
      cloudServerRole = "region";
      cloudServerRoleChecked = true;
    }`);
    sb.saveGatewayPublicConfigLocal({ gatewayUrl: "https://gw.test" });
    await sb.saveGatewayAndNotifyConfigFromUI(); // DB write error catch
    assert.ok(sb.document.getElementById("gwNotifyStatusMsg").textContent.includes("lỗi đồng bộ Cloud"));
    sb.openRegionDirectResetPwModal("u1");
    assert.equal(sb.document.getElementById("regionResetPwModal").classList.contains("open"), true);
    sb.document.getElementById("rrResetTargetUid").value = "";
    await sb.submitRegionDirectResetPw();
    assert.ok(sb.document.getElementById("rrResetPwErr").textContent.includes("Thiếu UID"));
    sb.document.getElementById("rrResetTargetUid").value = "u1";
    sb.document.getElementById("rrResetNewPw").value = "Abc1234";
    await sb.submitRegionDirectResetPw();
    assert.ok(sb.document.getElementById("rrResetPwErr").textContent.includes("8 ký tự"));
    sb.document.getElementById("rrResetNewPw").value = "ValidPw99";
    sb.fetch = async () => ({ ok: false, status: 500, async json() { return { ok: false, message: "reset err" }; } });
    try {
      await sb.submitRegionDirectResetPw();
      assert.ok(sb.document.getElementById("rrResetPwErr").textContent.includes("Không đặt lại"));
      await sb.enableTelegramLookupFromUI();
      assert.ok(sb.document.getElementById("gwNotifyStatusMsg").textContent.includes("Chưa bật được"));
      await sb.sendTestNotificationFromUI();
      assert.ok(sb.document.getElementById("gwNotifyStatusMsg").textContent.includes("lỗi đồng bộ Cloud")); // V25.2: chưa lưu được thì không gửi thử
      alerts.length = 0;
      await sb.sendManualEndOfDayNotification(td);
      assert.ok(sb.document.getElementById("gwNotifyStatusMsg").textContent.includes("Gửi báo cáo lỗi"));
      assert.ok(alerts.some(a => a.includes("Không gửi được báo cáo")));
    } finally {
      sb.fetch = origFetch;
    }
    sb.closeRegionDirectResetPwModal();

    // 2. 04b-audit-backup-modals.js: empty, error catches, single resolveLateSubmit, restoreCloudBackup missing
    sb.$eval(`lateSubItems = {};`);
    assert.equal(sb.lateSubmitSummary({ payload: "bad-json" }), "(không đọc được nội dung)");
    sb.openLateSubmitModal();
    assert.ok(sb.document.getElementById("lateSubmitModal").innerHTML.includes("Không còn mục nào"));
    await sb.resolveLateSubmit("missing");
    await sb.resolveAllLateSubmits();
    await sb.openCloudAuditLog();
    assert.ok(sb.document.getElementById("auditLogModal").innerHTML.includes("Không đọc được"));
    await sb.openCloudBackupList();
    assert.ok(sb.document.getElementById("cloudBackupModal").innerHTML.includes("Không đọc được"));
    await sb.openClientErrorLog();
    assert.ok(sb.document.getElementById("clientErrorModal").innerHTML.includes("Không đọc được"));
    alerts.length = 0;
    await sb.restoreCloudBackup("2026-12-01");
    assert.ok(alerts.some(a => a.includes("Không tải được bản sao lưu")));
    sb.$eval(`auditLogCachedRows = [];`);
    sb.openV751Modal("auditLogModal", "Audit", `<div id="auditLogTableWrap"></div>`, 860);
    sb.renderAuditLogTable();
    assert.ok(sb.document.getElementById("auditLogTableWrap").innerHTML.includes("Chưa có thao tác"));
    sb.exportFilteredAuditLogCsv();
    assert.ok(sb.document.getElementById("hniToast").textContent.includes("Không có dòng nào"));

    // 3. 05b-admin-roles-ui.js & 02b-admin-temp-code.js: error codes + non-confirm + Firebase auth errors
    sb.document.getElementById("rrNewRole").value = "manager";
    sb.toggleRrNewStaffSlotUI();
    assert.equal(sb.document.getElementById("rrNewStaffSlotWrap").style.display, "none");
    await sb.loadRegionRolesList(); // DB error catch
    assert.ok(sb.document.getElementById("regionRolesList").innerHTML.includes("Không đọc được"));

    sb.$eval(`fbDb = { ref: () => ({ once: async () => ({ val: () => null }), set: async () => { window.__bDbOps++; }, update: async () => { window.__bDbOps++; }, remove: async () => { window.__bDbOps++; } }) }; window.__bDbOps = 0;`);
    await sb.regionToggleLock("u-x", true);
    await sb.regionKickSessions("u-x");
    await sb.regionRevokeRole("u-x");
    await sb.regionIssueTempCode("u-x");
    assert.equal(sb.$eval(`window.__bDbOps`), 0);
    sb.$eval(`fbDb = { ref: () => ({ once: async () => { throw new Error("db_err"); }, set: async () => { throw new Error("db_err"); }, update: async () => { throw new Error("db_err"); } }) };`);

    // submitCloudChangePw Firebase auth error code branches
    const errCodes = ["auth/wrong-password", "auth/weak-password", "auth/too-many-requests", "auth/network-request-failed", "auth/other"];
    for (const code of errCodes) {
      sb.$eval(`fbAuth.currentUser.reauthenticateWithCredential = async () => { const e = new Error("fail"); e.code = ${JSON.stringify(code)}; throw e; };`);
      sb.resetPwFail("cloud_change_pw");
      sb.document.getElementById("ccpCurrentPw").value = "CurPw1";
      sb.document.getElementById("ccpNewPw").value = "NewPw123";
      sb.document.getElementById("ccpNewPw2").value = "NewPw123";
      await sb.submitCloudChangePw();
      assert.ok(sb.document.getElementById("ccpErr").textContent.length > 0);
    }

    // regionCreateAccountFromUI Firebase tmpApp error codes
    sb.saveGatewayPublicConfigLocal({ gatewayUrl: "" });
    const createErrCodes = [
      ["auth/email-already-in-use", "đã có"],
      ["auth/operation-not-allowed", "chưa bật đăng nhập"],
      ["auth/admin-restricted-operation", "TẮT tự tạo tài khoản"],
      ["auth/weak-password", "quá yếu"],
      ["auth/unknown", "Không tạo được tài khoản"]
    ];
    await withTempUiStubs({ uiConfirm: async () => true }, async () => {
      for (const [code, expectedTxt] of createErrCodes) {
        alerts.length = 0;
        sb.$eval(`firebase.initializeApp = () => ({ auth: () => ({ createUserWithEmailAndPassword: async () => { const e = new Error("f"); e.code = ${JSON.stringify(code)}; throw e; }, signOut: async () => {} }), delete: async () => {} });`);
        sb.document.getElementById("rrNewUser").value = "nv.err";
        sb.document.getElementById("rrNewPw").value = "Pass1234";
        await sb.regionCreateAccountFromUI();
        assert.ok(alerts.some(a => a.includes(expectedTxt)), `Expected alert for ${code}`);
      }
    });

    sb.$eval(`fbDb = null; cloudUser = null; cloudServerRole = null;`);
  });
});

test("M5-PRESENCE-CONFLICT-LATE: 03-device-presence, 03b-active-sessions-modal, 04-late-submits rescue/sweep & 12b-conflict-history-ui", async () => {
  const { ty, tm, td } = getVnToday(sb);
  resetSandboxDayEnv(sb, { year: ty, month: tm, day: td });
  sb.saveCloudCfgToStorage({ apiKey: "AIzaSyValid123", databaseURL: "https://hni23-rtdb.asia-southeast1.firebasedatabase.app", storeId: "HNI23" });

  // 1. 03-device-presence.js + 03b-active-sessions-modal.js
  assert.equal(sb.formatDeviceTabLabel("day-5", "2026-12"), "Ngày 5 (2026-12)");
  assert.equal(sb.formatDeviceTabLabel("audit"), "Kiểm tra 31 ngày");
  assert.equal(sb.formatDeviceTabLabel("merge"), "Nộp gộp nhiều ngày");
  assert.equal(sb.formatDeviceTabLabel("summary"), "Tổng tháng");
  assert.equal(sb.formatDeviceTabLabel("", "2026-12"), "Tháng 2026-12");

  const now = sb.Date.now();
  assert.equal(sb.formatRelativeSessionTime(0), "không rõ");
  assert.equal(sb.formatRelativeSessionTime(now - 5000, now), "vừa xong");
  assert.ok(sb.formatRelativeSessionTime(now - 45000, now).includes("giây"));
  assert.ok(sb.formatRelativeSessionTime(now - 10 * 60000, now).includes("phút"));
  assert.ok(sb.formatRelativeSessionTime(now - 3 * 3600000, now).includes("giờ"));
  assert.ok(sb.formatRelativeSessionTime(now - 48 * 3600000, now).includes("/"));

  const origUa = sb.navigator.userAgent;
  for (const ua of ["iPad OS", "iPhone OS", "Android 14", "Windows NT", "Mac OS X", "Linux"]) {
    sb.navigator.userAgent = ua;
    assert.ok(sb.hniDeviceLabel().length > 0);
  }
  sb.navigator.userAgent = origUa;

  const devDb = makeRichMockFbDb({
    stores: {
      HNI23: {
        roleNames: { "u-reg": "Admin", "u-st": "NV An", "u-mgr": "QL Binh" },
        devices: {
          "dev_mgr": { by: "ql.binh@hni23.local", uid: "u-mgr", role: "manager", online: true, at: now, loginAt: now - 60000, tab: "day-" + td, month: sb.getMonthKey(), pending: 1, pendingDays: String(td), label: "Windows" },
          "dev_st1": { by: "nv.an@hni23.local", uid: "u-st", role: "staff", online: true, at: now, staffSlot: 0, staffName: "An", pinnedSlot: 0, sharedMachine: true, label: "iPhone", app: "V19.5" },
          "dev_st2": { by: "nv.chi@hni23.local", uid: "u-st2", role: "staff", online: true, at: now, staffSlot: -1, pinnedSlot: -1, label: "Android" },
          "dev_off": { by: "nv.old@hni23.local", uid: "u-old", role: "staff", online: false, at: now - 10 * 86400000, label: "Old PC" }
        },
        months: {
          [sb.getMonthKey()]: {
            dayStaff: {
              [String(td)]: {
                "0": {
                  updatedAt: now + 500,
                  updatedBy: "nv.an@hni23.local",
                  payload: JSON.stringify({ ...sb.extractStaffSlotSlice(sb.createEmptyDay(), 0), vals: { erp: 50000 } })
                },
                "1": {
                  updatedAt: now + 500,
                  updatedBy: "nv.binh@hni23.local",
                  payload: JSON.stringify({ ...sb.extractStaffSlotSlice(sb.createEmptyDay(), 1), vals: { cuoc: 99000 } })
                }
              }
            }
          }
        }
      }
    }
  });
  sb.__devDb = devDb;

  await withTempUiStubs({ uiAlert: async () => {}, uiConfirm: async () => true }, async () => {
    sb.$eval(`{
      firebase = { database: { ServerValue: { TIMESTAMP: ${now} } } };
      fbDb = window.__devDb;
      cloudUser = { uid: "u-reg", email: "admin@hni23.local" };
      fbAuth = { currentUser: cloudUser };
      cloudServerRole = "region";
      cloudServerRoleChecked = true;
      cloudConnected = true;
      deviceCleanupDone = false;
      ensureMonth().days[${td}].vals.erp[0] = 50000;
    }`);

    sb.startDeviceStatusReporter("HNI23");
    sb.pingDeviceStatusNow();
    await new Promise(r => setTimeout(r, 140));
    assert.equal(devDb.getAt("stores/HNI23/devices/dev_off"), null, "Cleanup removed >7d old device");

    sb.startActiveDevicesWatcher("HNI23");
    await sb.openActiveSessionsModal();
    const asBody = sb.document.getElementById("activeSessionsModalBody").innerHTML;
    assert.ok(asBody.includes("ql.binh") && asBody.includes("nv.an") && asBody.includes("Cố định STT 1"));
    await sb.refreshActiveSessionsFromCloud();
    await sb.regionKickFromSessionsModal("u-mgr");
    await sb.cleanupOfflineDeviceRecords();

    const devOk = await sb.finishDayDeviceCheck(td);
    assert.equal(devOk, true);

    await sb.stopDeviceStatusReporter();
    sb.stopActiveDevicesWatcher();

    // 2. 04-late-submits-audit-backup.js: sendLateSubmitToCloud, isStaffSlotNodeMergedIntoDay, cleanupStaffSlotsAfterLock, sweepDoneLateSubmits
    const dLock = sb.ensureMonth().days[td];
    assert.equal(sb.isStaffSlotNodeMergedIntoDay(null, dLock, 0, 0), true);
    assert.equal(sb.isStaffSlotNodeMergedIntoDay({ payload: "{bad", updatedAt: now }, dLock, 0, 0), true);
    assert.equal(sb.isStaffSlotNodeMergedIntoDay({ payload: JSON.stringify(sb.extractStaffSlotSlice(dLock, 0)), updatedAt: now - 10 }, dLock, 0, now), true);

    const rescueRes = await sb.cleanupStaffSlotsAfterLock("HNI23", sb.getMonthKey(), td, dLock, { "0": now - 1000, "1": now - 1000 }, "QL khóa sổ");
    assert.equal(rescueRes.removed, 8, "8 empty/merged slots committed clean");
    assert.equal(rescueRes.rescued, 1, "Unmerged slot 1 rescued to lateSubmits");
    assert.ok(devDb.getAt("stores/HNI23/lateSubmits"));

    // Staff sendLateSubmitToCloud (>480KB toast & normal set)
    sb.$eval(`cloudServerRole = "staff"; cloudStaffPinnedSlot = 0;`);
    sb.sendLateSubmitToCloud(sb.getMonthKey(), td, "X".repeat(485000), "qua lon");
    sb.sendLateSubmitToCloud(sb.getMonthKey(), td, JSON.stringify(dLock), "gui muon hop le");
    sb.$eval(`{
      lateSubDoneLoaded = true;
      lateSubItems = { "ls_done_1": { mk: getMonthKey(), dk: String(${td}), slots: "1", payload: ${JSON.stringify(JSON.stringify(dLock))} } };
      lateSubDoneKeys.add("ls_done_1");
    }`);
    sb.sweepDoneLateSubmits();
    assert.equal(sb.$eval(`Object.keys(lateSubItems).length`), 0);
    sb.stopLateSubmitWatcher();

    // 3. 12b-conflict-history-ui.js: cell diffs (notes/denoms/override/confirm/calc), applyConflictCell('a'/'cur'), locked day undo
    sb.$eval(`{
      cloudServerRole = "region";
      cloudStaffPinnedSlot = null;
      const d = ensureMonth().days[${td}];
      d.vals.cuoc[0] = 30000;
      d.staffNotes[0] = "Note cur";
      d.staffDenoms[0][0] = 1;
      d.debtOverride.n1_erp = 1000;
      const rec = {
        id: "cf_rich",
        mk: getMonthKey(),
        dk: String(${td}),
        ts: Date.now(),
        kind: "conflict",
        reason: "Trung o nhap lieu",
        who: "nv@hni23.local",
        cells: [
          { t: "v", k: "cuoc", s: 0, mine: 50000, cloud: 30000 },
          { t: "d", s: 0, i: 0, mine: 3, cloud: 1 }
        ]
      };
      const bkDay = extractDayForCloud(d);
      bkDay.vals.cuoc[0] = 66000;
      const rec2 = { id: "cf_bk", mk: getMonthKey(), dk: String(${td}), ts: Date.now() - 1000, kind: "backup", reason: "Bi tu choi do khoa so", who: "nv@hni23.local", day: bkDay };
      localStorage.setItem("hni23_cloud_conflict_backups_v1", JSON.stringify([rec, rec2]));
      cloudConflictRemoteList = [];
    }`);
    await sb.openConflictCenter("conflicts");
    const cfRichHtml = sb.document.getElementById("conflictCenterBody").innerHTML;
    assert.ok(cfRichHtml.includes("50.000") && cfRichHtml.includes("3 tờ") && cfRichHtml.includes("66.000"));
    sb.applyConflictCell(0, 0, "a");
    assert.equal(sb.$eval(`ensureMonth().days[${td}].vals.cuoc[0]`), 50000);
    sb.applyConflictCell(0, 0, "b");
    assert.equal(sb.$eval(`ensureMonth().days[${td}].vals.cuoc[0]`), 30000);
    await sb.dismissConflictRecord(0);
    await sb.dismissConflictRecord(0);
    assert.equal(JSON.parse(sb.localStorage.getItem("hni23_cloud_conflict_backups_v1") || "[]").length, 0);
    sb.closeConflictCenter();

    // Locked day blocks undoHistoryEntry
    sb.$eval(`ensureMonth().days[${td}].locked = true;`);
    const preUndoCuoc = sb.$eval(`ensureMonth().days[${td}].vals.cuoc[0]`);
    sb.undoHistoryEntry(0);
    assert.equal(sb.$eval(`ensureMonth().days[${td}].vals.cuoc[0]`), preUndoCuoc);
    sb.$eval(`fbDb = null; cloudUser = null; cloudServerRole = null;`);
  });
});

test("M5-FINAL-BRANCH-ADMIN: 04b-modals, 05b-roles-ui, 09/09b-gateway, 03-presence & 02-watchers branches", async () => {
  const { ty, tm, td } = getVnToday(sb);
  resetSandboxDayEnv(sb, { year: ty, month: tm, day: td });
  sb.saveCloudCfgToStorage({ apiKey: "AIzaSyValid123", databaseURL: "https://hni23-rtdb.asia-southeast1.firebasedatabase.app", storeId: "HNI23" });

  // 1. 04b-audit-backup-modals.js branches
  const emptyDay = sb.createEmptyDay();
  assert.equal(sb.lateSubmitSummary({ payload: JSON.stringify(emptyDay), slots: "" }), "(không có số kê tiền)");
  const oneDay = sb.createEmptyDay();
  oneDay.staffDenoms[2] = [1, 0, 0, 0, 0, 0, 0, 0, 0];
  oneDay.staffConfirms[2] = { ts: 1700000000000, time: "12:00", who: "A", sig: "x" };
  assert.ok(sb.lateSubmitSummary({ payload: JSON.stringify(oneDay), slots: "" }).includes("STT 3"));

  const modDb = makeRichMockFbDb({
    stores: {
      HNI23: {
        roles: { "u-reg": "region", "u-off": "off:staff", "u-mgr": "manager", "u-st-noslot": "staff" },
        roleNames: { "u-off": "nv.off" },
        staffSlots: { "u-off": "*" },
        notifySecrets: {
          tgBotToken: "111:SECRET",
          tgChatId: "-999",
          tgLookupIds: "123",
          tgLookupPrivateOnly: true,
          zaloBotToken: "zb",
          zaloChatId: "zc",
          zaloWebhookUrl: "https://zalo.hook/sec",
          zaloWebhookSecret: "zsec",
          zaloMode: "bot"
        },
        devices: Object.fromEntries(Array.from({ length: 10 }, (_, i) => [`dev_${i}`, { by: `u${i}@hni23.local`, uid: `u${i}`, role: "staff", online: true, at: sb.Date.now(), label: "PC" }])),
        audit: {},
        backupIndex: { "2026-12-01": { createdAt: 1, by: "a@x", size: 50 } },
        backups: { "2026-12-01": { payload: JSON.stringify({ __hni23_snapshot: true, savedAt: 1, db: sb.$eval("db") }) } },
        clientErrors: {}
      }
    }
  });
  sb.__modDb = modDb;

  const finalAlerts = [];
  await withTempUiStubs({ uiAlert: async (m) => finalAlerts.push(String(m)), uiConfirm: async () => true }, async () => {
    sb.$eval(`{
      firebase = { database: { ServerValue: { TIMESTAMP: ${sb.Date.now()} } } };
      fbDb = window.__modDb;
      cloudUser = { uid: "u-reg", email: "admin@hni23.local", getIdToken: async () => "t" };
      fbAuth = { currentUser: cloudUser, signOut: async () => {} };
      cloudServerRole = "region";
      cloudServerRoleChecked = true;
      cloudConnected = true;
      gwSecretsLoadedKey = "";
      lateSubItems = { "ls_single": { mk: getMonthKey(), dk: String(${td}), slots: "3", by: "nv@hni23.local", payload: ${JSON.stringify(JSON.stringify(oneDay))} } };
    }`);

    // Empty audit & clientErrors before resolveLateSubmit writes an audit log entry
    await sb.openCloudAuditLog();
    assert.ok(sb.document.getElementById("auditLogModal").innerHTML.includes("Chưa có thao tác"));
    await sb.openClientErrorLog();
    assert.ok(sb.document.getElementById("clientErrorModal").innerHTML.includes("Chưa có lỗi nào"));

    // Single late submit modal + resolve single
    sb.openLateSubmitModal();
    assert.equal(sb.document.getElementById("lateSubmitModal").innerHTML.includes("tất cả"), false);
    await sb.resolveLateSubmit("ls_single");
    assert.equal(sb.$eval(`Object.keys(lateSubItems).length`), 0);

    sb.$eval(`auditLogCachedRows = [
      null,
      { ts: 0, by: "ql.a@hni23.local", role: "manager", action: "Sua", detail: "D1" },
      { ts: ${sb.Date.now()}, by: "ql.b@hni23.local", role: "manager", action: "Luu", detail: "D2" }
    ];`);
    sb.document.getElementById("auditUserSelect").value = "ql.b";
    sb.document.getElementById("auditDateInput").value = sb.localDateKey();
    assert.equal(sb.getFilteredAuditLogRows().length, 1);
    sb.document.getElementById("auditSearchInput").value = "khong_khop_nao";
    sb.renderAuditLogTable();
    assert.ok(sb.document.getElementById("auditLogTableWrap").innerHTML.includes("Không có dòng"));
    sb.resetAuditLogFilters();

    await sb.openCloudBackupList();
    await sb.restoreCloudBackup("2026-12-01");
    await new Promise(r => setTimeout(r, 30));
    assert.ok(finalAlerts.some(a => a.includes("Khôi phục thành công")));
    sb.cancelScheduledCloudPush();
    sb.detachCloudListeners();

    // 2. 05b-admin-roles-ui.js: loadRegionRolesList w/ off:/slotMissing/online, Gateway create w/ email & reclaimed
    await sb.loadRegionRolesList();
    const rrHtml = sb.document.getElementById("regionRolesList").innerHTML;
    assert.ok(rrHtml.includes("Đang tạm khóa") && rrHtml.includes("Chưa gắn cột"));

    const origFetch = sb.fetch;
    const fetchLog = [];
    sb.saveGatewayPublicConfigLocal({ gatewayUrl: "https://gw.test" });
    sb.fetch = async (url, opts) => {
      fetchLog.push({ url: String(url), body: opts && opts.body ? JSON.parse(opts.body) : null });
      if (String(url).endsWith("/api/health")) {
        return { ok: true, status: 200, async json() { return { ok: true, hasServiceAccount: false, hasFirebaseDb: false, hasTelegram: true, hasZaloBot: true }; } };
      }
      if (String(url).endsWith("/api/admin/telegram-webhook")) {
        return { ok: true, status: 200, async json() { return { ok: true, keyboard: [{ chatId: "-100", sent: true, removed: true }], privateChats: [{ chatId: "999", sent: true }], warning: "Warn TG" }; } };
      }
      if (String(url).endsWith("/api/admin/create-user")) {
        return { ok: true, status: 200, async json() { return { ok: true, uid: "uid_reclaimed", reclaimed: true }; } };
      }
      if (String(url).endsWith("/api/notify")) {
        return { ok: true, status: 200, async json() { return { ok: true, via: "telegram" }; } };
      }
      return { ok: false, status: 500, async json() { return { ok: false, message: "err" }; } };
    };
    try {
      sb.document.getElementById("rrNewUser").value = "mail.user@example.com";
      sb.document.getElementById("rrNewPw").value = "Pass1234";
      sb.document.getElementById("rrNewRole").value = "staff";
      sb.document.getElementById("rrNewStaffSlot").value = "*";
      sb.document.getElementById("rrNewMustChangePw").checked = false;
      await sb.regionCreateAccountFromUI();
      assert.equal(modDb.getAt("stores/HNI23/roles/uid_reclaimed"), "staff");

      // regionGrantRoleFromUI success & regionRevokeRole success & regionWriteRole empty slotOpt
      sb.document.getElementById("rrUidInput").value = "uid_grant_123456";
      sb.document.getElementById("rrNameInput").value = "Ten Cap";
      sb.document.getElementById("rrRoleSelect").value = "staff";
      await sb.regionGrantRoleFromUI();
      assert.equal(modDb.getAt("stores/HNI23/staffSlots/uid_grant_123456"), "*");
      await sb.regionRevokeRole("uid_grant_123456");
      assert.equal(modDb.getAt("stores/HNI23/roles/uid_grant_123456"), null);

      // 3. 09-gateway-notify.js + 09b-gateway-notify-ui.js
      sb.renderGatewayAndNotifyConfigUI();
      await new Promise(r => setTimeout(r, 20));
      sb.document.getElementById("inpTgBotToken").value = "";
      sb.document.getElementById("inpGatewayUrl").value = "https://gw.test";
      await sb.testCloudGatewayFromUI();
      assert.ok(sb.document.getElementById("gwHealthStatus").textContent.includes("Thiếu Service Account"));
      await sb.enableTelegramLookupFromUI();
      assert.ok(sb.document.getElementById("gwNotifyStatusMsg").textContent.includes("Warn TG"));

      fetchLog.length = 0;
      await sb.sendTestNotificationFromUI();
      assert.ok(sb.document.getElementById("gwNotifyStatusMsg").textContent.includes("thành công"));
      await sb.sendManualEndOfDayNotification(); // reads currentTab
      sb.$eval(`currentTab = "summary";`);
      await sb.sendManualEndOfDayNotification(); // falls back to vnClockDay
      const notifyCalls = fetchLog.filter(c => c.url.endsWith("/api/notify"));
      assert.equal(notifyCalls.length, 3);
      assert.equal(notifyCalls[0].body.eventType, "test");
      assert.equal(notifyCalls[1].body.eventType, "eod_report");
      assert.equal(notifyCalls[2].body.eventType, "eod_report");

      fetchLog.length = 0;
      sb.saveGatewayPublicConfigLocal({ gatewayUrl: "https://gw.test", notifySchedVer: 2, notifyEnabled: true, notifyOnStaffClose: false, notifyOnDayLock: true, diffAlertVnd: 100000 });
      sb.maybeTriggerStaffCloseNotification({ dayNum: td, slot: 0, staffName: "An", time: "12:00", chot: 500000, nop: 500000, diff: 0, reason: "", note: "" });
      sb.maybeTriggerStaffCloseNotification({ dayNum: td, slot: 0, staffName: "An", time: "12:00", chot: 500000, nop: 300000, diff: -200000, reason: "thieu", note: "ghi chu" });
      sb.maybeTriggerAutoEodOnLock(td, { sendEodOverride: false });
      sb.maybeTriggerAutoEodOnLock(td, { sendEodOverride: true });
      await new Promise(r => setTimeout(r, 30));
      const autoCalls = fetchLog.filter(c => c.url.endsWith("/api/notify"));
      assert.equal(autoCalls.filter(c => c.body.eventType === "staff_close").length, 1);
      assert.ok(autoCalls.some(c => c.body.eventType === "staff_close" && c.body.text.includes("LỆCH LỚN")));
      assert.equal(autoCalls.filter(c => c.body.eventType === "eod_report").length, 1);

      // sendDirectBrowserNotification error responses (Telegram !ok + Zalo !ok)
      const dirRes = await sb.sendDirectBrowserNotification(
        { tgBotToken: "tok", tgChatId: "-1", zaloWebhookUrl: "https://z.hook" },
        { text: "hello" }
      );
      assert.equal(dirRes.every(r => r.ok === false), true);
    } finally {
      sb.fetch = origFetch;
    }

    // 4. 03-device-presence.js: staff countUnsyncedDaysThisMonth + 10 devices >8 slice + startAccountWatchers events
    sb.$eval(`{
      cloudServerRole = "staff";
      cloudStaffPinnedSlot = 0;
      const d = ensureMonth().days[${td}];
      d.vals.cuoc[0] = 77000;
    }`);
    assert.ok(sb.countUnsyncedDaysThisMonth().includes(td));
    sb.$eval(`cloudServerRole = "region"; cloudStaffPinnedSlot = null;`);
    sb.startActiveDevicesWatcher("HNI23");
    sb.$eval(`{
      for (let i = 0; i < 10; i++) {
        activeDevicesMap["dev_" + i] = { by: "u" + i + "@hni23.local", uid: "u" + i, role: "staff", online: true, at: Date.now() };
      }
      refreshActiveSessionsUI();
    }`);
    assert.ok(sb.document.getElementById("cloudLiveSessionsInline").innerHTML.includes("thiết bị khác"));
    sb.stopActiveDevicesWatcher();

    const origAlert = sb.uiAlert;
    const waitWatchAlert = async (emitFn) => {
      let resFn;
      const p = new Promise(r => { resFn = r; });
      sb.uiAlert = async (m) => { finalAlerts.push(String(m)); resFn(); };
      try {
        emitFn();
        await Promise.race([p, new Promise(r => setTimeout(r, 200))]);
      } finally {
        sb.uiAlert = origAlert;
      }
    };
    await sb.startAccountWatchers("HNI23");
    finalAlerts.length = 0;
    await waitWatchAlert(() => modDb.emit("stores/HNI23/roles/u-reg", "value", "off:region"));
    assert.ok(finalAlerts.some(a => a.includes("TẠM KHÓA")));
    assert.equal(sb.$eval(`cloudUser`), null);

    // Re-attach watcher for revoke branch
    sb.$eval(`cloudUser = { uid: "u-reg", email: "admin@hni23.local", getIdToken: async () => "t" }; cloudServerRole = "region";`);
    sb.document.body.classList.remove("cloud-gate-locked");
    await sb.startAccountWatchers("HNI23");
    finalAlerts.length = 0;
    await waitWatchAlert(() => modDb.emit("stores/HNI23/roles/u-reg", "value", ""));
    assert.ok(finalAlerts.some(a => a.includes("THU QUYỀN")));
    assert.equal(sb.$eval(`cloudUser`), null);

    // Role change toast + stopAccountWatchers cleanup
    sb.$eval(`cloudUser = { uid: "u-reg", email: "admin@hni23.local", getIdToken: async () => "t" }; cloudServerRole = "region";`);
    sb.document.body.classList.remove("cloud-gate-locked");
    await sb.startAccountWatchers("HNI23");
    modDb.emit("stores/HNI23/roles/u-reg", "value", "manager");
    assert.ok(sb.document.getElementById("hniToast").textContent.includes("Quyền tài khoản"));
    sb.stopAccountWatchers(false);
    sb.cancelScheduledCloudPush();
    sb.__clearTimers();

    sb.$eval(`fbDb = null; fbAuth = null; cloudUser = null; cloudServerRole = null;`);
  });
});

test("Tier-5 Loop-2: submitRegionDirectResetPw sửa loginAlias theo res.email & submitForceChangePw xóa khóa p_ cũ", async () => {
  resetSandboxDayEnv(sb, { year: 2026, month: 12, day: 12 });
  sb.saveCloudCfgToStorage({ apiKey: "AIzaSyValid123", databaseURL: "https://hni23-rtdb.asia-southeast1.firebasedatabase.app", storeId: "HNI23" });
  sb.saveGatewayPublicConfigLocal({ gatewayUrl: "https://gw.hni23.workers.dev" });
  const aliasDb = makeRichMockFbDb({
    stores: {
      HNI23: {
        roles: { "u_reg": "region", "u_st": "staff" },
        roleNames: { "u_st": "Nguyễn Thị Lan" },
        loginAlias: {},
        mustChangePw: { "u_st": true }
      }
    }
  });
  sb.__aliasLoop2Db = aliasDb;
  const origFetch = sb.fetch;
  try {
    await withTempUiStubs({ uiAlert: async () => {}, uiConfirm: async () => true }, async () => {
      sb.$eval(`
        firebase = { database: { ServerValue: { TIMESTAMP: 1700000000000 } } };
        fbDb = window.__aliasLoop2Db;
        cloudUser = { uid: "u_reg", email: "admin@hni23.vn", getIdToken: async () => "tok_reg" };
        fbAuth = { currentUser: cloudUser };
        cloudServerRole = "region";
        cloudServerRoleChecked = true;
      `);

      // Case 4a: roleNames chứa tên hiển thị ("Nguyễn Thị Lan") hoặc email đầy đủ -> vẫn tìm & đổi alias theo res.email
      const oldResetKey = sb.loginAliasPwKey("nv.lan", "OldPass1", "HNI23");
      await aliasDb.ref(`stores/HNI23/loginAlias/${oldResetKey}`).set({ email: "nv.lan.t1ab@hni23.local", at: 100 });
      sb.fetch = async (url) => {
        if (String(url).endsWith("/api/admin/reset-password")) {
          return { ok: true, status: 200, async json() { return { ok: true, uid: "u_st", email: "nv.lan.t1ab@hni23.local" }; } };
        }
        return { ok: true, status: 200, async json() { return { ok: true }; } };
      };
      sb.$eval(`rrAccountMetaCache["u_st"] = { uid: "u_st", role: "staff", displayName: "Nguyễn Thị Lan", uname: "Nguyễn Thị Lan" };`);
      sb.openRegionDirectResetPwModal("u_st");
      sb.document.getElementById("rrResetNewPw").value = "ResetPw2";
      await sb.submitRegionDirectResetPw();
      const expectedNewResetKey = sb.loginAliasPwKey("nv.lan", "ResetPw2", "HNI23");
      assert.deepEqual(Object.keys(aliasDb.getAt("stores/HNI23/loginAlias") || {}), [expectedNewResetKey], "Chỉ giữ đúng khóa p_ mới sau reset-password");

      // Cũng hoạt động nếu roleNames là email alias đầy đủ ("nv.lan.t1ab@hni23.local — Lan") và Gateway không trả email
      sb.$eval(`rrAccountMetaCache["u_st"] = { uid: "u_st", role: "staff", displayName: "nv.lan.t1ab@hni23.local — Lan", uname: "nv.lan.t1ab@hni23.local" };`);
      sb.fetch = async (url) => {
        if (String(url).endsWith("/api/admin/reset-password")) {
          return { ok: true, status: 200, async json() { return { ok: true }; } };
        }
        return { ok: true, status: 200, async json() { return { ok: true }; } };
      };
      sb.openRegionDirectResetPwModal("u_st");
      sb.document.getElementById("rrResetNewPw").value = "ResetPw3";
      await sb.submitRegionDirectResetPw();
      const expectedThirdKey = sb.loginAliasPwKey("nv.lan", "ResetPw3", "HNI23");
      assert.deepEqual(Object.keys(aliasDb.getAt("stores/HNI23/loginAlias") || {}), [expectedThirdKey]);

      // Case 4b: Người dùng đăng nhập bằng mật khẩu tạm rồi bắt buộc đổi mật khẩu (submitForceChangePw) -> phải xóa khóa p_ cũ
      sb.$eval(`
        cloudUser = { uid: "u_st", email: "nv.lan.t1ab@hni23.local" };
        fbAuth = {
          currentUser: { uid: "u_st", email: "nv.lan.t1ab@hni23.local", updatePassword: async () => {} },
          signInWithEmailAndPassword: async (em) => ({ user: { uid: "u_st", email: em } })
        };
      `);
      sb.fetch = async (url, init) => {
        if (String(url).endsWith("/api/auth/resolve-alias")) {
          const b = JSON.parse(init.body);
          if (b.aliasKey === expectedThirdKey) {
            return { ok: true, status: 200, async json() { return { ok: true, email: "nv.lan.t1ab@hni23.local" }; } };
          }
          return { ok: true, status: 200, async json() { return { ok: false, error: "ALIAS_NOT_FOUND" }; } };
        }
        return { ok: true, status: 200, async json() { return { ok: true }; } };
      };
      await sb.signInWithLoginId("nv.lan", "ResetPw3");
      sb.showForceChangePwModal();
      sb.document.getElementById("fcpNew").value = "UserFinal9";
      sb.document.getElementById("fcpNew2").value = "UserFinal9";
      await sb.submitForceChangePw();
      const expectedUserFinalKey = sb.loginAliasPwKey("nv.lan", "UserFinal9", "HNI23");
      assert.deepEqual(Object.keys(aliasDb.getAt("stores/HNI23/loginAlias") || {}), [expectedUserFinalKey], "submitForceChangePw phải xóa khóa p_ tạm cũ");
      assert.equal(aliasDb.getAt("stores/HNI23/mustChangePw/u_st"), null);
    });
  } finally {
    sb.fetch = origFetch;
    sb.$eval(`fbDb = null; fbAuth = null; cloudUser = null; cloudServerRole = null; clearSessionLoginPwForAlias();`);
    sb.__clearTimers();
  }
});

test("Tier-5 Loop-2: child_removed trễ sau khi tự xóa nút ngày trống không xóa nhầm thao tác khóa/sửa mới trên máy", async () => {
  resetSandboxDayEnv(sb, { year: 2026, month: 12, day: 12 });
  sb.saveCloudCfgToStorage({ apiKey: "AIzaSyValid123", databaseURL: "https://hni23-rtdb.asia-southeast1.firebasedatabase.app", storeId: "HNI23" });
  let capturedDeletedNode = null;
  const syncDb = makeRichMockFbDb({
    stores: {
      HNI23: {
        roles: { "u_reg": "region" }
      }
    }
  }, {
    onWrite(kind, pathStr) {
      if (kind === "tx" && pathStr === "stores/HNI23/months/2026-12/days/5") {
        const cur = syncDb.getAt(pathStr);
        if (cur && cur.payload && !cur.locked) capturedDeletedNode = cur;
      }
    }
  });
  sb.__selfDelDb = syncDb;
  try {
    await withTempUiStubs({ uiAlert: async () => {}, uiConfirm: async () => true }, async () => {
      sb.$eval(`
        firebase = { database: { ServerValue: { TIMESTAMP: 1700000000000 } } };
        fbDb = window.__selfDelDb;
        cloudUser = { uid: "u_reg", email: "admin@hni23.vn", getIdToken: async () => "tok_reg" };
        fbAuth = { currentUser: cloudUser };
        cloudServerRole = "region";
        cloudServerRoleChecked = true;
        cloudConnected = true;
        attachCloudRealtimeListeners();
      `);

      // 1. Khóa ngày 5 trống -> đẩy lên Cloud
      sb.toggleDayLock(5);
      assert.equal(sb.$eval(`db["2026-12"].days[5].locked`), true);
      sb.cancelScheduledCloudPush();
      await sb.pushDirtyChangesToCloud(true);
      assert.ok(syncDb.getAt("stores/HNI23/months/2026-12/days/5"), "days/5 phải tồn tại trên Cloud khi đang khóa");

      // 2. Mở khóa ngày 5 (trở thành ngày trống) -> đẩy lên Cloud -> nút days/5 tự xóa trên Cloud
      sb.toggleDayLock(5);
      assert.equal(sb.$eval(`db["2026-12"].days[5].locked`), false);
      sb.cancelScheduledCloudPush();
      await sb.pushDirtyChangesToCloud(true);
      assert.equal(syncDb.getAt("stores/HNI23/months/2026-12/days/5"), null, "days/5 trống phải bị dọn khỏi Cloud");
      assert.ok(capturedDeletedNode && capturedDeletedNode.clientId === sb.CLOUD_CLIENT_ID);

      // 3. Người dùng khóa lại ngày 5 ngay trên máy (chưa kịp đẩy), rồi mới nhận child_removed trễ của chính lượt tự xóa trước
      sb.toggleDayLock(5);
      assert.equal(sb.$eval(`db["2026-12"].days[5].locked`), true);
      syncDb.emit("stores/HNI23/months/2026-12/days", "child_removed", capturedDeletedNode, "5");
      assert.equal(sb.$eval(`db["2026-12"].days[5].locked`), true, "child_removed trễ của chính máy này không được xóa khóa ngày mới");
      assert.equal(sb.$eval(`(db["2026-12"].conflicts || []).length`), 0, "Không được tạo xung đột giả");

      // 4. Ngược lại, nếu một máy khác xóa ngày 6 mà máy này đã đồng bộ (không có dấu tự xóa) -> vẫn xóa trên máy bình thường
      sb.$eval(`
        db["2026-12"].days[6].vals.cuoc[0] = 500000;
        cloudPendingDirtyKeys.add("2026-12/day/6");
      `);
      await sb.pushDirtyChangesToCloud(true);
      const remoteD6 = syncDb.getAt("stores/HNI23/months/2026-12/days/6");
      assert.ok(remoteD6);
      syncDb.setAt("stores/HNI23/months/2026-12/days/6", null);
      syncDb.emit("stores/HNI23/months/2026-12/days", "child_removed", remoteD6, "6");
      assert.equal(sb.$eval(`db["2026-12"].days[6].vals.cuoc[0]`), 0, "Xóa thật từ máy khác vẫn phải xóa trên máy này");
    });
  } finally {
    sb.$eval(`detachCloudListeners(); cancelScheduledCloudPush(); fbDb = null; fbAuth = null; cloudUser = null; cloudServerRole = null;`);
    sb.__clearTimers();
  }
});

test("Tier-5 Loop-3: T5-07 child_removed trễ sau Push #3 / transaction chậm (3A & 3B) + submitForceChangePw sau F5 xóa khóa p_ cũ", async () => {
  // 1. Path 3A & 3B: self-delete echo protection across Push #3 re-lock and synchronous/slow commit
  resetSandboxDayEnv(sb, { year: 2026, month: 12, day: 12 });
  sb.saveCloudCfgToStorage({ apiKey: "AIzaSyValid123", databaseURL: "https://hni23-rtdb.asia-southeast1.firebasedatabase.app", storeId: "HNI23" });
  let capturedPush2Node = null;
  let emitSyncInTx = false;
  let delayTxMs = 0;
  let forceAbortTx = false;
  const raceDb = makeRichMockFbDb({
    stores: { HNI23: { roles: { "u_reg": "region" } } }
  });
  const origRefFn = raceDb.ref.bind(raceDb);
  raceDb.ref = (pathStr) => {
    const r = origRefFn(pathStr);
    if (pathStr === "stores/HNI23/months/2026-12/days/5") {
      const origTx = r.transaction.bind(r);
      r.transaction = async (updater) => {
        const cur = raceDb.getAt(pathStr);
        const next = updater(cur);
        if (next === null && cur) {
          capturedPush2Node = cur;
          if (forceAbortTx) {
            return { committed: false, snapshot: { val: () => cur } };
          }
          if (delayTxMs > 0) await new Promise(res => setTimeout(res, delayTxMs));
          raceDb.setAt(pathStr, null);
          if (emitSyncInTx) {
            // Mô phỏng Firebase RTDB phát child_removed đồng bộ ngay khi commit trước microtask .then()
            raceDb.emit("stores/HNI23/months/2026-12/days", "child_removed", cur, "5");
          }
          return { committed: true, snapshot: { val: () => null } };
        }
        return origTx(updater);
      };
    }
    return r;
  };
  sb.__raceDb = raceDb;
  try {
    await withTempUiStubs({ uiAlert: async () => {}, uiConfirm: async () => true }, async () => {
      sb.$eval(`
        firebase = { database: { ServerValue: { TIMESTAMP: 1700000000000 } } };
        fbDb = window.__raceDb;
        cloudUser = { uid: "u_reg", email: "admin@hni23.vn", getIdToken: async () => "tok_reg" };
        fbAuth = { currentUser: cloudUser };
        cloudServerRole = "region";
        cloudServerRoleChecked = true;
        cloudConnected = true;
        attachCloudRealtimeListeners();
      `);

      // Path 3A: Khóa ngày 5 (Push #1) -> Mở khóa ngày 5 (Push #2 tự xóa node P2) -> Khóa lại ngay (Push #3) -> child_removed trễ của P2 đến sau Push #3
      sb.toggleDayLock(5);
      sb.cancelScheduledCloudPush();
      await sb.pushDirtyChangesToCloud(true);
      sb.toggleDayLock(5);
      sb.cancelScheduledCloudPush();
      await sb.pushDirtyChangesToCloud(true);
      assert.ok(capturedPush2Node && capturedPush2Node.clientId === sb.CLOUD_CLIENT_ID);
      assert.equal(raceDb.getAt("stores/HNI23/months/2026-12/days/5"), null);

      sb.toggleDayLock(5);
      sb.cancelScheduledCloudPush();
      await sb.pushDirtyChangesToCloud(true);
      const push3Node = raceDb.getAt("stores/HNI23/months/2026-12/days/5");
      assert.ok(push3Node && JSON.parse(push3Node.payload).locked === true);

      // child_removed trễ của Push #2 đến SAU khi Push #3 đã commit -> KHÔNG được xóa khóa mới
      raceDb.emit("stores/HNI23/months/2026-12/days", "child_removed", capturedPush2Node, "5");
      assert.equal(sb.$eval(`db["2026-12"].days[5].locked`), true, "Path 3A: echo trễ của Push #2 không được xóa khóa Push #3");

      // Ngược lại, nếu nút của Push #3 bị xóa thật trên Cloud (dù cùng updatedAt=1700000000000) -> vẫn phải xóa trên máy!
      raceDb.setAt("stores/HNI23/months/2026-12/days/5", null);
      raceDb.emit("stores/HNI23/months/2026-12/days", "child_removed", push3Node, "5");
      assert.equal(sb.$eval(`db["2026-12"].days[5].locked`), false, "Xóa thật nút Push #3 phải xóa được trên máy");

      // Path 3B: Transaction tự xóa phát child_removed đồng bộ trước .then() VÀ vượt quá cleanupTimeoutMs (1500ms khi !cloudConnected)
      emitSyncInTx = true;
      delayTxMs = 20;
      sb.toggleDayLock(5);
      sb.cancelScheduledCloudPush();
      await sb.pushDirtyChangesToCloud(true);
      sb.toggleDayLock(5);
      sb.cancelScheduledCloudPush();
      await sb.pushDirtyChangesToCloud(true);
      assert.equal(sb.$eval(`db["2026-12"].days[5].locked`), false);

      // Vượt quá cleanupTimeoutMs (1500ms): pushDirtyChangesToCloud thoát sớm, người dùng khóa lại ngay, rồi transaction mới commit ở 1650ms
      sb.toggleDayLock(5);
      sb.cancelScheduledCloudPush();
      await sb.pushDirtyChangesToCloud(true);
      sb.$eval(`cloudConnected = false;`);
      delayTxMs = 1650;
      sb.toggleDayLock(5);
      sb.cancelScheduledCloudPush();
      await sb.pushDirtyChangesToCloud(true);
      // Lúc này cleanupTimeoutMs (1500ms) đã hết hạn; người dùng khóa lại ngay trước khi tx kết thúc
      sb.$eval(`cloudConnected = true; cloudPendingDirtyKeys.clear();`); // V26.4: mất mạng / còn số chờ gửi thì chưa khóa (xem m36)
      sb.toggleDayLock(5);
      assert.equal(sb.$eval(`db["2026-12"].days[5].locked`), true);
      await new Promise(res => setTimeout(res, 250));
      assert.equal(sb.$eval(`db["2026-12"].days[5].locked`), true, "Path 3B: child_removed sau khi cleanupTimeoutMs hết hạn không được xóa khóa mới");
      sb.$eval(`cloudConnected = true;`);
      delayTxMs = 0;

      // Hủy transaction tự xóa (aborted) -> không được giữ bản ghi tự xóa giả
      forceAbortTx = true;
      emitSyncInTx = false;
      sb.toggleDayLock(5);
      sb.cancelScheduledCloudPush();
      await sb.pushDirtyChangesToCloud(true);
      const lockedNodeBeforeAbort = raceDb.getAt("stores/HNI23/months/2026-12/days/5");
      sb.toggleDayLock(5);
      sb.cancelScheduledCloudPush();
      await sb.pushDirtyChangesToCloud(true);
      // Khóa lại rồi giả lập xóa thật node trước đó
      sb.toggleDayLock(5);
      raceDb.setAt("stores/HNI23/months/2026-12/days/5", null);
      raceDb.emit("stores/HNI23/months/2026-12/days", "child_removed", lockedNodeBeforeAbort, "5");
      assert.equal(sb.$eval(`db["2026-12"].days[5].locked`), false);
    });
  } finally {
    sb.$eval(`detachCloudListeners(); cancelScheduledCloudPush(); fbDb = null; fbAuth = null; cloudUser = null; cloudServerRole = null;`);
    sb.__clearTimers();
  }

  // 2. Bug 5: Đăng nhập bằng mã tạm -> F5 (mất RAM sessionLoginPwForAlias) -> checkMustChangePassword + submitForceChangePw phải xóa khóa p_ cũ
  const sb1 = createM5Sandbox();
  const sb2 = createM5Sandbox();
  try {
    resetSandboxDayEnv(sb1, { year: 2026, month: 12, day: 12 });
    sb1.saveCloudCfgToStorage({ apiKey: "AIzaSyValid123", databaseURL: "https://hni23-rtdb.asia-southeast1.firebasedatabase.app", storeId: "HNI23" });
    sb1.saveGatewayPublicConfigLocal({ gatewayUrl: "https://gw.hni23.workers.dev" });
    const oldPKey = sb1.loginAliasPwKey("nv.lan", "ResetPw3", "HNI23");
    const aliasReloadDb = makeRichMockFbDb({
      stores: {
        HNI23: {
          roles: { u_st: "staff" },
          loginAlias: { [oldPKey]: { email: "nv.lan.t1ab@hni23.local", at: 100 } },
          mustChangePw: { u_st: true }
        }
      }
    });
    sb1.__aliasReloadDb = aliasReloadDb;
    sb1.$eval(`
      firebase = { database: { ServerValue: { TIMESTAMP: 1700000000000 } } };
      fbDb = window.__aliasReloadDb;
      fbAuth = {
        currentUser: null,
        signInWithEmailAndPassword: async (em) => {
          const u = { uid: "u_st", email: em, updatePassword: async () => {} };
          fbAuth.currentUser = u;
          return { user: u };
        }
      };
    `);
    sb1.fetch = async (_url, init) => {
      const b = JSON.parse(init.body);
      return { ok: true, status: 200, async json() { return b.aliasKey === oldPKey ? { ok: true, email: "nv.lan.t1ab@hni23.local" } : { ok: false }; } };
    };
    await sb1.signInWithLoginId("nv.lan", "ResetPw3");

    // Kiểm tra tuyệt đối không lưu mật khẩu thô trong localStorage / sessionStorage
    for (const st of [sb1.localStorage, sb1.sessionStorage]) {
      for (let i = 0; i < st.length; i++) {
        const k = st.key(i);
        assert.equal(String(st.getItem(k)).includes("ResetPw3"), false, `Không được lưu mật khẩu thô ở ${k}`);
      }
    }

    // Mô phỏng F5: chép storage sang sandbox mới sb2 (RAM sessionLoginPwForAlias rỗng)
    for (let i = 0; i < sb1.localStorage.length; i++) {
      const k = sb1.localStorage.key(i);
      if (k) sb2.localStorage.setItem(k, sb1.localStorage.getItem(k));
    }
    for (let i = 0; i < sb1.sessionStorage.length; i++) {
      const k = sb1.sessionStorage.key(i);
      if (k) sb2.sessionStorage.setItem(k, sb1.sessionStorage.getItem(k));
    }
    assert.equal(sb2.$eval(`sessionLoginPwForAlias`), "");
    sb2.__aliasReloadDb = aliasReloadDb;
    sb2.$eval(`
      firebase = { database: { ServerValue: { TIMESTAMP: 1700000000000 } } };
      fbDb = window.__aliasReloadDb;
      cloudUser = { uid: "u_st", email: "nv.lan.t1ab@hni23.local" };
      fbAuth = { currentUser: { uid: "u_st", email: "nv.lan.t1ab@hni23.local", updatePassword: async () => {} } };
      cloudServerRole = "staff";
      cloudServerRoleChecked = true;
    `);
    await sb2.checkMustChangePassword("HNI23");
    assert.ok(sb2.document.getElementById("forceChangePwModal").classList.contains("open"));
    sb2.document.getElementById("fcpNew").value = "UserFinal9";
    sb2.document.getElementById("fcpNew2").value = "UserFinal9";
    await sb2.submitForceChangePw();

    const newPKey = sb2.loginAliasPwKey("nv.lan", "UserFinal9", "HNI23");
    assert.deepEqual(Object.keys(aliasReloadDb.getAt("stores/HNI23/loginAlias") || {}), [newPKey], "Sau F5, submitForceChangePw vẫn phải xóa khóa p_ cũ và chỉ giữ khóa mới");
    assert.equal(aliasReloadDb.getAt("stores/HNI23/mustChangePw/u_st"), null);
    assert.equal(sb2.readPendingAliasKeyForForceChange("HNI23", "u_st"), "", "Sau khi đổi xong phải xóa pending alias key khỏi sessionStorage");
  } finally {
    sb1.$eval(`clearSessionLoginPwForAlias(); fbDb = null; fbAuth = null; cloudUser = null;`);
    sb2.$eval(`clearSessionLoginPwForAlias(); fbDb = null; fbAuth = null; cloudUser = null;`);
    sb1.__clearTimers();
    sb2.__clearTimers();
  }
});

test("Tier-5 Loop-4: REPRO-2 transaction tự xóa hết hạn cleanupTimeoutMs rồi mới resolve sau Push #3 (lock=true & lock=false) không được xóa cloudLastSyncedMap[fKey]", async (t) => {
  const runRepro2 = async (lockOnPush3) => {
    resetSandboxDayEnv(sb, { year: 2026, month: 12, day: 12 });
    sb.saveCloudCfgToStorage({ apiKey: "AIzaSyValid123", databaseURL: "https://hni23-rtdb.asia-southeast1.firebasedatabase.app", storeId: "HNI23" });
    const dk = 5;
    const dKey = `2026-12/day/${dk}`;
    const dPath = `stores/HNI23/months/2026-12/days/${dk}`;
    let holdNextSelfDelete = false;
    let releaseSelfDelete = null;
    const txDb = makeRichMockFbDb({
      stores: { HNI23: { roles: { u_reg: "region" } } }
    });
    const origRefFn = txDb.ref.bind(txDb);
    txDb.ref = (pathStr) => {
      const r = origRefFn(pathStr);
      if (pathStr === dPath) {
        const origTx = r.transaction.bind(r);
        r.transaction = async (updater) => {
          const cur = txDb.getAt(pathStr);
          const next = updater(cur);
          if (next === null && cur && holdNextSelfDelete) {
            holdNextSelfDelete = false;
            txDb.setAt(pathStr, null);
            await new Promise(resolve => { releaseSelfDelete = resolve; });
            return { committed: true, snapshot: { val: () => null } };
          }
          return origTx(updater);
        };
      }
      return r;
    };
    sb.__repro2Db = txDb;
    try {
      await withTempUiStubs({ uiAlert: async () => {}, uiConfirm: async () => true }, async () => {
        sb.$eval(`
          firebase = { database: { ServerValue: { TIMESTAMP: 1700000000000 } } };
          fbDb = window.__repro2Db;
          cloudUser = { uid: "u_reg", email: "admin@hni23.vn", getIdToken: async () => "tok_reg" };
          fbAuth = { currentUser: cloudUser };
          cloudServerRole = "region";
          cloudServerRoleChecked = true;
          cloudConnected = true;
          cloudPendingDirtyKeys.clear(); cloudInFlightKeys.clear(); cloudForceOverwriteKeys.clear();
          localStorage.removeItem("hni23_cloud_conflict_backups_v1");
          attachCloudRealtimeListeners();
        `);

        // Push #1: Khóa ngày
        sb.toggleDayLock(dk);
        sb.cancelScheduledCloudPush();
        await sb.pushDirtyChangesToCloud(true);
        assert.ok(txDb.getAt(dPath));

        // Push #2: Mở khóa (ngày trống) khi !cloudConnected với self-delete tx bị trễ vượt cleanupTimeoutMs (1500ms)
        sb.$eval(`cloudConnected = false;`);
        holdNextSelfDelete = true;
        sb.toggleDayLock(dk);
        sb.cancelScheduledCloudPush();
        await sb.pushDirtyChangesToCloud(true);
        assert.ok(releaseSelfDelete, "Self-delete tx của Push #2 phải đang chờ quá giờ cleanupTimeoutMs");

        if (lockOnPush3 === null) {
          // Trường hợp không có Push #3: khi tx tự xóa resolve muộn vẫn phải dọn cloudLastSyncedMap[dKey]
          releaseSelfDelete();
          await new Promise(resolve => setTimeout(resolve, 20));
          assert.equal(sb.$eval(`cloudLastSyncedMap[${JSON.stringify(dKey)}]`), undefined, "Không có Push #3 -> tự xóa resolve muộn vẫn phải xóa baseline");
          return;
        }

        // Push #3: Sửa vals.cuoc[0] = 200000 (và khóa lại nếu lockOnPush3=true) rồi đẩy thành công
        sb.$eval(`
          cloudConnected = true;
          db["2026-12"].days[${dk}].vals.cuoc[0] = 200000;
          ${lockOnPush3 ? `db["2026-12"].days[${dk}].locked = true;` : ""}
          cloudPendingDirtyKeys.add(${JSON.stringify(dKey)});
        `);
        sb.cancelScheduledCloudPush();
        await sb.pushDirtyChangesToCloud(true);
        const baseRightAfterPush3 = sb.$eval(`cloudLastSyncedMap[${JSON.stringify(dKey)}]`);
        assert.ok(baseRightAfterPush3 && JSON.parse(baseRightAfterPush3).vals.cuoc[0] === 200000);
        assert.equal(JSON.parse(baseRightAfterPush3).locked, lockOnPush3);

        // Nay Push #2's self-delete .then() mới resolve -> KHÔNG được xóa cloudLastSyncedMap[dKey] của Push #3!
        releaseSelfDelete();
        await new Promise(resolve => setTimeout(resolve, 20));
        assert.equal(sb.$eval(`cloudLastSyncedMap[${JSON.stringify(dKey)}]`), baseRightAfterPush3, `lock=${lockOnPush3}: Push #2 .then() trễ không được xóa baseline của Push #3`);
        assert.equal(sb.$eval(`collectCloudDirtyWork().dirtyDays.filter(it => it.key === ${JSON.stringify(dKey)}).length`), 0, `lock=${lockOnPush3}: Không được đánh dấu bẩn oan`);

        // Client B sửa vals.cuoc[0] = 250000 trên Cloud và phát child_changed -> không tạo xung đột giả hay ghi đè số B
        const remoteB = JSON.parse(baseRightAfterPush3);
        remoteB.vals.cuoc[0] = 250000;
        const remoteNodeB = { payload: JSON.stringify(remoteB), updatedAt: 1700000001000, updatedBy: "other@hni23.vn", clientId: "cli_other", locked: lockOnPush3 };
        txDb.setAt(dPath, remoteNodeB);
        txDb.emit("stores/HNI23/months/2026-12/days", "child_changed", remoteNodeB, String(dk));
        assert.equal(sb.$eval(`db["2026-12"].days[${dk}].vals.cuoc[0]`), 250000, `lock=${lockOnPush3}: Số mới của Client B phải được cập nhật`);
        assert.equal(sb.getCloudConflictBackups().length, 0, `lock=${lockOnPush3}: Không được ghi xung đột/bản cất giả`);
      });
    } finally {
      if (releaseSelfDelete) releaseSelfDelete();
      sb.$eval(`detachCloudListeners(); cancelScheduledCloudPush(); fbDb = null; fbAuth = null; cloudUser = null; cloudServerRole = null; localStorage.removeItem("hni23_cloud_conflict_backups_v1");`);
      sb.__clearTimers();
    }
  };
  await t.test("lock=true", () => runRepro2(true));
  await t.test("lock=false", () => runRepro2(false));
  await t.test("no Push #3 still cleans up", () => runRepro2(null));
});

test("Tier-5 Loop-5 (Finding 3): finalizePendingPrunedMonths chặn xóa dayStaff/dayShared khi cloudDeniedKeys còn khóa và cloudRetryInterval không quay vòng vô ích", async () => {
  const sb3 = createM5Sandbox();
  try {
    const { ty, tm, td } = getVnToday(sb3);
    resetSandboxDayEnv(sb3, { year: ty, month: tm, day: td });
    sb3.saveCloudCfgToStorage({ apiKey: "AIzaSyValid123", databaseURL: "https://hni23-rtdb.asia-southeast1.firebasedatabase.app", storeId: "HNI23" });
    let oldY = ty, oldM = tm - 4;
    if (oldM <= 0) { oldM += 12; oldY -= 1; }
    const oldMk = `${oldY}-${String(oldM).padStart(2, "0")}`;
    const capturedIntervals = [];
    sb3.setInterval = (fn, ms) => {
      capturedIntervals.push({ fn, ms });
      return capturedIntervals.length;
    };
    const countOps = (dbObj) => {
      let ops = 0;
      const origRef = dbObj.ref.bind(dbObj);
      const wrapRef = (p) => {
        const r = origRef(p);
        const oOnce = r.once.bind(r); r.once = async (...a) => { ops++; return oOnce(...a); };
        const oTx = r.transaction.bind(r); r.transaction = async (...a) => { ops++; return oTx(...a); };
        const oUp = r.update.bind(r); r.update = async (...a) => { ops++; return oUp(...a); };
        const oChild = r.child ? r.child.bind(r) : null;
        if (oChild) r.child = (sub) => wrapRef(p ? `${p}/${sub}` : sub);
        return r;
      };
      return { db: { ...dbObj, ref: wrapRef }, getOps: () => ops, resetOps: () => { ops = 0; } };
    };

    const seedPrune = () => {
      sb3.$eval(`(() => {
        const mk = ${JSON.stringify(oldMk)};
        const d1 = createEmptyDay();
        d1.vals.erp[0] = 500000;
        d1.hd098 = { rows: [{ name: "Sim", amt: 100000 }], period: "1/8", fileName: "b.xlsx", total: 100000, uploadedAt: 10 };
        db[mk] = { staff: ensureMonth().staff, days: { "1": d1 } };
        Object.keys(cloudLastSyncedMap).forEach(k => { delete cloudLastSyncedMap[k]; });
        cloudPendingDirtyKeys.clear();
        cloudDeniedKeys.clear();
        cloudForceOverwriteKeys.clear();
        localStorage.removeItem("hni23_pending_month_prunes_v1");
        localStorage.removeItem("hni23_cloud_conflict_backups_v1");
        cloudLastSyncedMap[mk + "/day/1"] = JSON.stringify(extractDayForCloud(d1));
        cloudLastSyncedMap[mk + "/meta"] = JSON.stringify(extractMonthMetaForCloud(db[mk]));
        cloudUser = { uid: "u_mgr", email: "ql@hni23.vn" };
        cloudServerRole = "manager";
        cloudConnected = true;
      })()`);
    };

    // Case A: readFailedDay ("{CORRUPT_JSON") trong 2 lượt đẩy + cloudRetryInterval
    seedPrune();
    sb3.__failDb = { ref: () => ({ once: async () => ({ val: () => null }), update: async () => { throw new Error("network_down"); } }) };
    sb3.$eval(`fbDb = window.__failDb;`);
    sb3.markMonthBackedUp(oldMk);
    await sb3.pruneOldMonthData(oldMk, { silent: true });

    const corruptDb = makeMockFbDb({
      stores: {
        HNI23: {
          months: {
            [oldMk]: {
              meta: { payload: sb3.$eval(`cloudLastSyncedMap[${JSON.stringify(oldMk + "/meta")}]`), updatedAt: 100 },
              days: { "1": { payload: "{CORRUPT_JSON", updatedAt: 200 } },
              dayStaff: { "1": { "0": { payload: JSON.stringify({ slot: 0, vals: { cuoc: 888000 } }), updatedAt: 150 } } },
              dayShared: { "1": { payload: JSON.stringify({ sharedReports: { erp: { text: "SH", uploadedAt: 150 } } }), updatedAt: 150 } }
            }
          }
        }
      }
    });
    const meteredA = countOps(corruptDb);
    sb3.__corruptDb = meteredA.db;
    sb3.$eval(`detachCloudListeners(); fbDb = window.__corruptDb;`);
    capturedIntervals.length = 0;
    sb3.attachCloudSessionWatchers("HNI23");
    const retryEntryA = capturedIntervals.find(x => x.ms === 6000);
    assert.ok(retryEntryA);

    await sb3.pushDirtyChangesToCloud(true);
    sb3.cancelScheduledCloudPush();
    assert.deepEqual(sb3.readPendingPruneMonths(), [oldMk]);
    assert.equal(sb3.$eval(`Number(db[${JSON.stringify(oldMk)}].prunedAt) || 0`), 0);
    assert.ok(corruptDb.getAt(`stores/HNI23/months/${oldMk}/dayStaff/1/0`));

    await sb3.pushDirtyChangesToCloud(true);
    sb3.cancelScheduledCloudPush();
    assert.deepEqual(sb3.readPendingPruneMonths(), [oldMk], "readFailedDay: không được xóa PENDING_MONTH_PRUNES_KEY ở lượt #2");
    assert.equal(sb3.$eval(`Number(db[${JSON.stringify(oldMk)}].prunedAt) || 0`), 0, "readFailedDay: không được đóng dấu prunedAt");
    assert.ok(corruptDb.getAt(`stores/HNI23/months/${oldMk}/dayStaff/1/0`), "readFailedDay: không được xóa dayStaff chưa gộp");
    assert.ok(corruptDb.getAt(`stores/HNI23/months/${oldMk}/dayShared/1`), "readFailedDay: không được xóa dayShared");

    meteredA.resetOps();
    for (let i = 0; i < 4; i++) {
      const res = retryEntryA.fn();
      if (res && typeof res.then === "function") await res;
    }
    assert.equal(meteredA.getOps(), 0, "cloudRetryInterval không được quay vòng đẩy khi ngày duy nhất còn lại bị từ chối trong cloudDeniedKeys");

    // Case B: permission_denied trên days/1, rồi sửa ngày 1 cục bộ + Cloud cho phép -> hoàn tất nén sạch
    seedPrune();
    sb3.$eval(`fbDb = window.__failDb;`);
    sb3.markMonthBackedUp(oldMk);
    await sb3.pruneOldMonthData(oldMk, { silent: true });
    let denyDay1 = true;
    const permBaseDb = makeMockFbDb({
      stores: {
        HNI23: {
          months: {
            [oldMk]: {
              meta: { payload: sb3.$eval(`cloudLastSyncedMap[${JSON.stringify(oldMk + "/meta")}]`), updatedAt: 100 },
              days: { "1": { payload: sb3.$eval(`cloudLastSyncedMap[${JSON.stringify(oldMk + "/day/1")}]`), updatedAt: 200 } },
              dayStaff: { "1": { "0": { payload: JSON.stringify({ slot: 0, vals: { cuoc: 777000 } }), updatedAt: 150 } } }
            }
          }
        }
      }
    });
    const origRefB = permBaseDb.ref.bind(permBaseDb);
    const wrapPerm = (p) => {
      const r = origRefB(p);
      const oTx = r.transaction.bind(r);
      r.transaction = async (upd) => {
        if (denyDay1 && String(p).endsWith(`/months/${oldMk}/days/1`)) throw new Error("permission_denied");
        return oTx(upd);
      };
      const oChild = r.child ? r.child.bind(r) : null;
      if (oChild) r.child = (sub) => wrapPerm(p ? `${p}/${sub}` : sub);
      return r;
    };
    const meteredB = countOps({ ...permBaseDb, ref: wrapPerm });
    sb3.__permDb = meteredB.db;
    sb3.$eval(`detachCloudListeners(); fbDb = window.__permDb;`);
    capturedIntervals.length = 0;
    sb3.attachCloudSessionWatchers("HNI23");
    const retryEntryB = capturedIntervals.find(x => x.ms === 6000);

    await sb3.pushDirtyChangesToCloud(true);
    await sb3.pushDirtyChangesToCloud(true);
    sb3.cancelScheduledCloudPush();
    assert.deepEqual(sb3.readPendingPruneMonths(), [oldMk], "permission_denied: vẫn giữ pending prune");
    assert.equal(sb3.$eval(`Number(db[${JSON.stringify(oldMk)}].prunedAt) || 0`), 0);
    assert.ok(permBaseDb.getAt(`stores/HNI23/months/${oldMk}/dayStaff/1/0`));

    meteredB.resetOps();
    const tickB = retryEntryB.fn();
    if (tickB && typeof tickB.then === "function") await tickB;
    assert.equal(meteredB.getOps(), 0, "permission_denied: cloudRetryInterval không quay vòng");

    // Nếu ${oldMk}/meta bị chặn trong cloudDeniedKeys, cũng không được hoàn tất
    sb3.$eval(`cloudDeniedKeys.delete(${JSON.stringify(oldMk + "/day/1")}); cloudDeniedKeys.set(${JSON.stringify(oldMk + "/meta")}, "denied");`);
    await sb3.pushDirtyChangesToCloud(true);
    assert.deepEqual(sb3.readPendingPruneMonths(), [oldMk]);
    assert.ok(permBaseDb.getAt(`stores/HNI23/months/${oldMk}/dayStaff/1/0`));

    // Khi sửa lại và mở quyền -> hoàn tất nén bình thường
    denyDay1 = false;
    sb3.$eval(`cloudDeniedKeys.delete(${JSON.stringify(oldMk + "/meta")}); db[${JSON.stringify(oldMk)}].days[1].vals.erp[0] = 505000; cloudPendingDirtyKeys.add(${JSON.stringify(oldMk + "/day/1")});`);
    await sb3.pushDirtyChangesToCloud(true);
    assert.deepEqual(sb3.readPendingPruneMonths(), []);
    assert.ok(sb3.$eval(`Number(db[${JSON.stringify(oldMk)}].prunedAt) > 0`));
    assert.equal(permBaseDb.getAt(`stores/HNI23/months/${oldMk}/dayStaff`), null);
  } finally {
    sb3.$eval(`detachCloudListeners(); cancelScheduledCloudPush(); fbDb = null; cloudUser = null; cloudServerRole = null; cloudPendingDirtyKeys.clear(); cloudDeniedKeys.clear(); localStorage.removeItem("hni23_pending_month_prunes_v1"); localStorage.removeItem("hni23_cloud_conflict_backups_v1");`);
    sb3.__clearTimers();
  }
});

test("Tier-5 Loop-5 (Finding 4): nén tháng lúc chưa đăng nhập rồi đăng nhập kéo Cloud (locked chưa nén) không tạo xung đột giả hay hồi sinh hd098", async () => {
  const sb4 = createM5Sandbox();
  try {
    const { ty, tm, td } = getVnToday(sb4);
    resetSandboxDayEnv(sb4, { year: ty, month: tm, day: td });
    sb4.saveCloudCfgToStorage({ apiKey: "AIzaSyValid123", databaseURL: "https://hni23-rtdb.asia-southeast1.firebasedatabase.app", storeId: "HNI23" });
    let oldY = ty, oldM = tm - 4;
    if (oldM <= 0) { oldM += 12; oldY -= 1; }
    const oldMk = `${oldY}-${String(oldM).padStart(2, "0")}`;
    const curMk = `${ty}-${String(tm).padStart(2, "0")}`;

    // 1. Khi chưa đăng nhập (cloudUser = null): nén tháng cũ đã khóa sổ có hd098
    sb4.$eval(`(() => {
      const d1 = createEmptyDay();
      d1.locked = true;
      d1.vals.erp[0] = 500000;
      d1.hd098 = { rows: [{ name: "Sim", amt: 100000 }], period: "1/8", fileName: "a.xlsx", total: 100000, uploadedAt: 10 };
      db[${JSON.stringify(oldMk)}] = { staff: ensureMonth().staff, days: { "1": d1 } };
      Object.keys(cloudLastSyncedMap).forEach(k => { delete cloudLastSyncedMap[k]; });
      localStorage.removeItem("hni23_cloud_conflict_backups_v1");
      localStorage.removeItem("hni23_pending_month_prunes_v1");
      cloudUser = null;
      fbDb = null;
    })()`);
    sb4.markMonthBackedUp(oldMk);
    const pr = await sb4.pruneOldMonthData(oldMk, { silent: true });
    assert.equal(pr.ok, true);
    const prunedAtLocal = sb4.$eval(`Number(db[${JSON.stringify(oldMk)}].prunedAt) || 0`);
    assert.ok(prunedAtLocal > 0);
    assert.equal(sb4.$eval(`db[${JSON.stringify(oldMk)}].days[1].hd098`), null);

    // 2. Đăng nhập và kéo từ Cloud nơi days/1 chưa nén + locked: true (không có baseline cục bộ)
    const remoteDayUnpruned = sb4.$eval(`(() => {
      const d = createEmptyDay();
      d.locked = true;
      d.vals.erp[0] = 500000;
      d.hd098 = { rows: [{ name: "Sim", amt: 100000 }], period: "1/8", fileName: "a.xlsx", total: 100000, uploadedAt: 10 };
      return extractDayForCloud(d);
    })()`);
    const remoteActiveLocked = sb4.$eval(`(() => {
      const d = createEmptyDay();
      d.locked = true;
      d.vals.erp[0] = 900000;
      return extractDayForCloud(d);
    })()`);
    const pullDb = makeMockFbDb({
      stores: {
        HNI23: {
          months: {
            [oldMk]: {
              meta: { payload: JSON.stringify(sb4.extractMonthMetaForCloud({ staff: sb4.ensureMonth().staff })), updatedAt: 100 },
              days: { "1": { payload: JSON.stringify(remoteDayUnpruned), updatedAt: 200, locked: true } }
            },
            [curMk]: {
              meta: { payload: JSON.stringify(sb4.extractMonthMetaForCloud(sb4.ensureMonth())), updatedAt: 100 },
              days: { "2": { payload: JSON.stringify(remoteActiveLocked), updatedAt: 200, locked: true } }
            }
          }
        }
      }
    });
    sb4.__pullDb4 = pullDb;
    sb4.$eval(`
      ensureMonth().days[2].vals.erp[0] = 123000; // tháng hiện tại (prunedAt=0) khác số Cloud -> vẫn phải lưu xung đột
      fbDb = window.__pullDb4;
      cloudUser = { uid: "u_mgr", email: "ql@hni23.vn" };
      cloudServerRole = "manager";
      cloudConnected = true;
    `);
    await sb4.pullAllCloudToLocal(true);
    sb4.cancelScheduledCloudPush();

    assert.equal(sb4.$eval(`db[${JSON.stringify(oldMk)}].days[1].hd098`), null, "Không được hồi sinh hd098 khi tháng đã nén cục bộ");
    assert.ok(sb4.$eval(`Number(db[${JSON.stringify(oldMk)}].prunedAt) > 0`));
    const conflicts = sb4.getCloudConflictBackups();
    assert.equal(conflicts.filter(c => c.mk === oldMk).length, 0, "Tháng đã nén cục bộ không được tạo xung đột giả khi chỉ khác hd098");
    assert.equal(conflicts.filter(c => c.mk === curMk && c.dk === "2").length, 1, "Tháng đang hoạt động (prunedAt=0) vẫn phải lưu xung đột bình thường");
  } finally {
    sb4.$eval(`detachCloudListeners(); cancelScheduledCloudPush(); fbDb = null; cloudUser = null; cloudServerRole = null; localStorage.removeItem("hni23_cloud_conflict_backups_v1");`);
    sb4.__clearTimers();
  }
});

test("Tier-5 Loop-5 (Finding 7): pullMySharedReports chuyển uiAlert ra ngoài khi hộp chọn CCQ BCCS đang mở (không nuốt lỗi khóa sổ)", async () => {
  const sb7 = createM5Sandbox();
  try {
    const { ty, tm, td, ddmmyyyy } = getVnToday(sb7);
    const m = resetSandboxDayEnv(sb7, { year: ty, month: tm, day: td });
    const { buildSyntheticBccs2Xlsx } = require("./helpers/m1-sandbox.js");
    const bccsTsv = await sb7.parseXlsxToTSV(buildSyntheticBccs2Xlsx({ onlySlot: "dung", ccqAmt: 55000, includeNullSection: false, fromDate: ddmmyyyy, toDate: ddmmyyyy }));

    sb7.__bccsTsv = bccsTsv;
    sb7.$eval(`
      cloudUser = { uid: "u_dung", email: "dung@hni23.vn" };
      cloudServerRole = "staff";
      cloudStaffPinnedSlot = 3;
      const d = ensureMonth().days[${td}];
      d.sharedReports = {
        bccs: { text: window.__bccsTsv, fileName: "bccs_shared.xlsx", uploadedAt: Date.now(), by: "Phương" }
      };
    `);

    const pullPromise = sb7.pullMySharedReports(td, ["bccs"]);
    await new Promise(r => setTimeout(r, 30));
    assert.equal(sb7.$eval(`activeBccsCcqDay`), td, "bccsCcqModal phải đang mở");

    // Ngày bị khóa trong lúc NV đang xem hộp chọn CCQ -> bấm Áp dụng phải hiện hộp thoại cảnh báo khóa sổ
    m.days[td].locked = true;
    sb7.applyBccsCcqSelection();
    await new Promise(r => setTimeout(r, 20));
    const dlgBd = sb7.document.querySelector(".hni-dlg-bd");
    assert.ok(dlgBd, "Lỗi khóa sổ khi đang mở bccsCcqModal phải hiện uiAlert chứ không bị nuốt vào msgs");
    assert.match(dlgBd.textContent, /khóa chỉnh sửa/);

    const okBtn = dlgBd.querySelector(".hni-dlg-okbtn");
    if (okBtn) okBtn.onclick();
    await new Promise(r => setTimeout(r, 15));
    sb7.closeBccsCcqModal();
    await pullPromise;
    await new Promise(r => setTimeout(r, 15));
    const finalDlg = sb7.document.querySelector(".hni-dlg-bd");
    if (finalDlg) {
      const fOk = finalDlg.querySelector(".hni-dlg-okbtn");
      if (fOk) fOk.onclick();
    }
  } finally {
    sb7.$eval(`if (activeBccsCcqDay !== null) closeBccsCcqModal(); setAlertSink(null); cloudUser = null; cloudServerRole = null; cloudStaffPinnedSlot = null;`);
    sb7.__clearTimers();
  }
});

test("Tier-5 Loop-6 (REPRO-2): applyCloudBranchesToLocal nạp đủ khóa needsPushBack vào cloudPendingDirtyKeys ngay cả khi đã có khóa bẩn khác", async () => {
  const sb2 = createM5Sandbox();
  try {
    const { ty, tm, td } = getVnToday(sb2);
    resetSandboxDayEnv(sb2, { year: ty, month: tm, day: td });
    sb2.saveCloudCfgToStorage({ apiKey: "AIzaSyValid123", databaseURL: "https://hni23-rtdb.asia-southeast1.firebasedatabase.app", storeId: "HNI23" });
    let oldY = ty, oldM = tm - 4;
    if (oldM <= 0) { oldM += 12; oldY -= 1; }
    const oldMk = `${oldY}-${String(oldM).padStart(2, "0")}`;
    const curMk = `${ty}-${String(tm).padStart(2, "0")}`;

    sb2.$eval(`(() => {
      const d1 = createEmptyDay(); d1.vals.erp[0] = 500000;
      d1.hd098 = { rows: [{ name: "Sim", amt: 100000 }], period: "1/8", fileName: "a.xlsx", total: 100000, uploadedAt: 10 };
      db[${JSON.stringify(oldMk)}] = { staff: ensureMonth().staff, days: { "1": d1 } };
      Object.keys(cloudLastSyncedMap).forEach(k => delete cloudLastSyncedMap[k]);
      cloudPendingDirtyKeys.clear();
      cloudUser = { uid: "u_mgr", email: "ql@hni23.vn" };
      cloudServerRole = "manager";
      cloudConnected = true;
    })()`);
    // Giả lập nén ngoại tuyến (markMonthBackedUp thêm oldMk/meta vào cloudPendingDirtyKeys)
    sb2.markMonthBackedUp(oldMk);
    await sb2.pruneOldMonthData(oldMk, { silent: true });

    const remoteOldDay = sb2.$eval(`(() => {
      const d = createEmptyDay(); d.vals.erp[0] = 500000;
      d.hd098 = { rows: [{ name: "Sim", amt: 100000 }], period: "1/8", fileName: "a.xlsx", total: 100000, uploadedAt: 10 };
      return extractDayForCloud(d);
    })()`);
    const pullDb = makeMockFbDb({
      stores: {
        HNI23: {
          months: {
            [oldMk]: {
              meta: { payload: JSON.stringify(sb2.extractMonthMetaForCloud({ staff: sb2.ensureMonth().staff })), updatedAt: 100 },
              days: { "1": { payload: JSON.stringify(remoteOldDay), updatedAt: 200 } }
            },
            [curMk]: {
              meta: { payload: JSON.stringify(sb2.extractMonthMetaForCloud(sb2.ensureMonth())), updatedAt: 100 },
              dayStaff: { "2": { "0": { payload: JSON.stringify({ slot: 0, vals: { cuoc: 250000 } }), updatedAt: 300 } } }
            }
          }
        }
      }
    });
    sb2.__r2Db = pullDb;
    sb2.$eval(`fbDb = window.__r2Db; cloudPendingDirtyKeys.add(${JSON.stringify(curMk + "/day/5")});`);
    await sb2.pullAllCloudToLocal(true);
    sb2.cancelScheduledCloudPush();

    const dirtySet = new Set(sb2.$eval(`Array.from(cloudPendingDirtyKeys)`));
    assert.ok(dirtySet.has(`${oldMk}/day/1`), "Phải xếp oldMk/day/1 vào cloudPendingDirtyKeys khi needsPushBack");
    assert.ok(dirtySet.has(`${oldMk}/meta`), "Phải xếp oldMk/meta vào cloudPendingDirtyKeys");
    assert.ok(dirtySet.has(`${curMk}/day/2`), "Phải xếp curMk/day/2 (dayStaff overlay) vào cloudPendingDirtyKeys");

    await sb2.pushDirtyChangesToCloud(true);
    const cloudOldDay = JSON.parse(pullDb.getAt(`stores/HNI23/months/${oldMk}/days/1`).payload);
    const cloudCurDay2 = JSON.parse(pullDb.getAt(`stores/HNI23/months/${curMk}/days/2`).payload);
    assert.equal(cloudOldDay.hd098, null, "oldMk/day/1 phải được đẩy bản đã nén lên Cloud");
    assert.equal(cloudCurDay2.vals.cuoc[0], 250000, "curMk/day/2 phải gộp và đẩy dayStaff lên Cloud");
  } finally {
    sb2.$eval(`detachCloudListeners(); cancelScheduledCloudPush(); fbDb = null; cloudUser = null; cloudServerRole = null; cloudPendingDirtyKeys.clear();`);
    sb2.__clearTimers();
  }
});

test("Tier-5 Loop-6 (REPRO-3): pruneOldMonthData khi đã đăng xuất phải bung __EQ_DB__ để không hồi sinh hd098 sau F5 rồi đăng nhập lại", async () => {
  const sbA = createM5Sandbox();
  const sbB = createM5Sandbox();
  try {
    const { ty, tm, td } = getVnToday(sbA);
    resetSandboxDayEnv(sbA, { year: ty, month: tm, day: td });
    sbA.saveCloudCfgToStorage({ apiKey: "AIzaSyValid123", databaseURL: "https://hni23-rtdb.asia-southeast1.firebasedatabase.app", storeId: "HNI23" });
    let oldY = ty, oldM = tm - 4;
    if (oldM <= 0) { oldM += 12; oldY -= 1; }
    const oldMk = `${oldY}-${String(oldM).padStart(2, "0")}`;

    sbA.$eval(`(() => {
      const d1 = createEmptyDay(); d1.locked = true; d1.vals.erp[0] = 500000;
      d1.hd098 = { rows: [{ name: "Sim", amt: 100000 }], period: "1/8", fileName: "a.xlsx", total: 100000, uploadedAt: 10 };
      db[${JSON.stringify(oldMk)}] = { staff: ensureMonth().staff, days: { "1": d1 } };
      Object.keys(cloudLastSyncedMap).forEach(k => delete cloudLastSyncedMap[k]);
      cloudLastSyncedMap[${JSON.stringify(oldMk + "/day/1")}] = JSON.stringify(extractDayForCloud(d1));
      cloudLastSyncedMap[${JSON.stringify(oldMk + "/meta")}] = JSON.stringify(extractMonthMetaForCloud(db[${JSON.stringify(oldMk)}]));
      cloudUser = { uid: "u_mgr", email: "ql@hni23.vn" };
      cloudServerRole = "manager";
      persistDbToLocalStorage();
      persistCloudBaseMap();
      cloudUser = null; fbDb = null; cloudServerRole = null;
    })()`);

    const prePruneDayStr = sbA.$eval(`cloudLastSyncedMap[${JSON.stringify(oldMk + "/day/1")}]`);
    const prePruneMetaStr = sbA.$eval(`cloudLastSyncedMap[${JSON.stringify(oldMk + "/meta")}]`);

    sbA.markMonthBackedUp(oldMk);
    await sbA.pruneOldMonthData(oldMk, { silent: true });

    // Kiểm tra F5 reload trên trình duyệt mới sbB trước khi đăng nhập lại
    resetSandboxDayEnv(sbB, { year: ty, month: tm, day: td });
    for (let i = 0; i < sbA.localStorage.length; i++) {
      const k = sbA.localStorage.key(i);
      if (k) sbB.localStorage.setItem(k, sbA.localStorage.getItem(k));
    }
    const cloudDb = makeMockFbDb({
      stores: {
        HNI23: {
          roles: { u_mgr: "manager" },
          months: {
            [oldMk]: {
              meta: { payload: prePruneMetaStr, updatedAt: 100 },
              days: { "1": { payload: prePruneDayStr, updatedAt: 200, locked: true } }
            }
          }
        }
      }
    });
    sbB.__r3Db = cloudDb;
    sbB.$eval(`db = loadDB(); loadPersistedCloudBaseMap(); fbDb = window.__r3Db; cloudUser = { uid: "u_mgr", email: "ql@hni23.vn" }; cloudConnected = true;`);
    await sbB.onCloudAuthenticated(false);
    sbB.cancelScheduledCloudPush();
    await sbB.pushDirtyChangesToCloud(true);

    const cloudDay = JSON.parse(cloudDb.getAt(`stores/HNI23/months/${oldMk}/days/1`).payload);
    assert.equal(cloudDay.hd098, null, "REPRO-3: Cloud hd098 phải bị nén sau F5 + đăng nhập lại");
    assert.equal(sbB.$eval(`db[${JSON.stringify(oldMk)}].days[1].hd098`), null);
    assert.ok(sbB.$eval(`Number(db[${JSON.stringify(oldMk)}].prunedAt) > 0`));
  } finally {
    sbA.$eval(`fbDb = null; cloudUser = null; cloudServerRole = null;`);
    sbB.$eval(`detachCloudListeners(); cancelScheduledCloudPush(); fbDb = null; cloudUser = null; cloudServerRole = null;`);
    sbA.__clearTimers();
    sbB.__clearTimers();
  }
});

test("Tier-5 Loop-6 (REPRO-4): applyRemoteDayNode xóa cloudDeniedKeys và xếp lại hàng đợi đẩy khi nút hỏng trên Cloud được sửa lại", async () => {
  const sb4 = createM5Sandbox();
  try {
    const { ty, tm, td } = getVnToday(sb4);
    resetSandboxDayEnv(sb4, { year: ty, month: tm, day: td });
    sb4.saveCloudCfgToStorage({ apiKey: "AIzaSyValid123", databaseURL: "https://hni23-rtdb.asia-southeast1.firebasedatabase.app", storeId: "HNI23" });
    let oldY = ty, oldM = tm - 4;
    if (oldM <= 0) { oldM += 12; oldY -= 1; }
    const oldMk = `${oldY}-${String(oldM).padStart(2, "0")}`;

    sb4.$eval(`(() => {
      const d1 = createEmptyDay(); d1.vals.erp[0] = 500000;
      d1.hd098 = { rows: [{ name: "Sim", amt: 100000 }], period: "1/8", fileName: "b.xlsx", total: 100000, uploadedAt: 10 };
      db[${JSON.stringify(oldMk)}] = { staff: ensureMonth().staff, days: { "1": d1 } };
      Object.keys(cloudLastSyncedMap).forEach(k => delete cloudLastSyncedMap[k]);
      cloudPendingDirtyKeys.clear(); cloudDeniedKeys.clear(); cloudForceOverwriteKeys.clear();
      localStorage.removeItem("hni23_pending_month_prunes_v1");
      cloudLastSyncedMap[${JSON.stringify(oldMk + "/day/1")}] = JSON.stringify(extractDayForCloud(d1));
      cloudLastSyncedMap[${JSON.stringify(oldMk + "/meta")}] = JSON.stringify(extractMonthMetaForCloud(db[${JSON.stringify(oldMk)}]));
      cloudUser = { uid: "u_mgr", email: "ql@hni23.vn" };
      cloudServerRole = "manager"; cloudConnected = true;
    })()`);
    sb4.__failDb = { ref: () => ({ once: async () => ({ val: () => null }), update: async () => { throw new Error("network_down"); } }) };
    sb4.$eval(`fbDb = window.__failDb;`);
    sb4.markMonthBackedUp(oldMk);
    await sb4.pruneOldMonthData(oldMk, { silent: true });

    const r4Db = makeMockFbDb({
      stores: {
        HNI23: {
          months: {
            [oldMk]: {
              meta: { payload: sb4.$eval(`cloudLastSyncedMap[${JSON.stringify(oldMk + "/meta")}]`), updatedAt: 100 },
              days: { "1": { payload: "{CORRUPT_JSON", updatedAt: 200 } },
              dayStaff: { "1": { "0": { payload: JSON.stringify({ slot: 0, vals: { cuoc: 300000 } }), updatedAt: 150 } } }
            }
          }
        }
      }
    });
    sb4.__r4Db = r4Db;
    sb4.$eval(`detachCloudListeners(); fbDb = window.__r4Db;`);
    await sb4.pushDirtyChangesToCloud(true);
    sb4.cancelScheduledCloudPush();
    assert.equal(sb4.$eval(`cloudDeniedKeys.has(${JSON.stringify(oldMk + "/day/1")})`), true);

    // Máy khác sửa lại JSON hợp lệ (vẫn còn hd098) -> applyRemoteDayNode mở khóa & xếp đẩy nén lại
    const repairedDay = sb4.$eval(`(() => {
      const d = createEmptyDay(); d.vals.erp[0] = 500000;
      d.hd098 = { rows: [{ name: "Sim", amt: 100000 }], period: "1/8", fileName: "b.xlsx", total: 100000, uploadedAt: 10 };
      return JSON.stringify(extractDayForCloud(d));
    })()`);
    r4Db.setAt(`stores/HNI23/months/${oldMk}/days/1`, { payload: repairedDay, updatedAt: 300, clientId: "other" });
    const appRes = sb4.applyRemoteDayNode(oldMk, "1", { payload: repairedDay, updatedAt: 300, clientId: "other" });
    assert.equal(appRes.needsPushBack, true);
    assert.equal(sb4.$eval(`cloudDeniedKeys.size`), 0, "Phải xóa khỏi cloudDeniedKeys khi nhận được nút hợp lệ");
    assert.equal(sb4.$eval(`cloudPendingDirtyKeys.has(${JSON.stringify(oldMk + "/day/1")})`), true);

    await sb4.pushDirtyChangesToCloud(true);
    assert.deepEqual(sb4.readPendingPruneMonths(), [], "Phải hoàn tất pending prune sau khi nút Cloud được sửa");
    assert.equal(JSON.parse(r4Db.getAt(`stores/HNI23/months/${oldMk}/days/1`).payload).hd098, null);
  } finally {
    sb4.$eval(`detachCloudListeners(); cancelScheduledCloudPush(); fbDb = null; cloudUser = null; cloudServerRole = null; cloudPendingDirtyKeys.clear(); cloudDeniedKeys.clear(); localStorage.removeItem("hni23_pending_month_prunes_v1"); localStorage.removeItem("hni23_cloud_conflict_backups_v1");`);
    sb4.__clearTimers();
  }
});

test("Tier-5 Loop-6 (REPRO-5): applyRemoteDayStaffGroup nén calcLog/dayLog trên tháng đã nén ngoại tuyến nhưng vẫn giữ nguyên ở tháng đang hoạt động", () => {
  const sb5 = createM5Sandbox();
  try {
    const { ty, tm, td } = getVnToday(sb5);
    resetSandboxDayEnv(sb5, { year: ty, month: tm, day: td });
    let oldY = ty, oldM = tm - 4;
    if (oldM <= 0) { oldM += 12; oldY -= 1; }
    const oldMk = `${oldY}-${String(oldM).padStart(2, "0")}`;
    const curMk = `${ty}-${String(tm).padStart(2, "0")}`;

    sb5.$eval(`(() => {
      const dOld = createEmptyDay(); dOld.vals.erp[0] = 100000;
      db[${JSON.stringify(oldMk)}] = { staff: ensureMonth().staff, prunedAt: Date.now(), days: { "2": dOld } };
      cloudUser = { uid: "u_mgr", email: "ql@hni23.vn" };
      cloudServerRole = "manager";
      localStorage.removeItem("hni23_pending_month_prunes_v1");
    })()`);

    const staffPayload = JSON.stringify({
      slot: 0,
      vals: { cuoc: 250000 },
      calcLog: { "cuoc-0": [{ time: "10:00", expr: "250000", result: 250000 }] },
      dayLog: [{ ts: 500, time: "10:00", who: "NV", msg: "StaffLog" }]
    });
    sb5.applyRemoteDayStaffGroup(oldMk, "2", { "0": { payload: staffPayload, updatedAt: 300 } });
    assert.equal(sb5.$eval(`db[${JSON.stringify(oldMk)}].days[2].vals.cuoc[0]`), 250000, "Phải giữ số tiền của NV");
    assert.deepEqual(JSON.parse(sb5.$eval(`JSON.stringify(db[${JSON.stringify(oldMk)}].days[2].calcLog)`)), {}, "Tháng đã nén ngoại tuyến không được dính calcLog");
    assert.deepEqual(Array.from(sb5.$eval(`db[${JSON.stringify(oldMk)}].days[2].dayLog`)), [], "Tháng đã nén ngoại tuyến không được dính dayLog");

    // Tháng đang hoạt động (prunedAt = 0) vẫn nhận calcLog & dayLog bình thường
    sb5.applyRemoteDayStaffGroup(curMk, "2", { "0": { payload: staffPayload, updatedAt: 300 } });
    assert.equal(sb5.$eval(`db[${JSON.stringify(curMk)}].days[2].vals.cuoc[0]`), 250000);
    assert.equal(sb5.$eval(`Object.keys(db[${JSON.stringify(curMk)}].days[2].calcLog || {}).length`), 1);
    assert.equal(sb5.$eval(`(db[${JSON.stringify(curMk)}].days[2].dayLog || []).length`), 1);
  } finally {
    sb5.$eval(`cloudUser = null; cloudServerRole = null;`);
    sb5.__clearTimers();
  }
});

test("Tier-5 Loop-10 (C19 REPRO-1 RTDB end-to-end): Staff tải thẻ offline & sửa ghi chú NV không làm trùng/phồng tiền thẻ khi Quản lý đã gán sang NV khác", async () => {
  const sbMgr = createM5Sandbox();
  const sbStf = createM5Sandbox();
  try {
    const { ty, tm } = getVnToday(sbMgr);
    const mk = `${ty}-${String(tm).padStart(2, "0")}`;
    resetSandboxDayEnv(sbMgr, { year: ty, month: tm, day: 6 });
    resetSandboxDayEnv(sbStf, { year: ty, month: tm, day: 6 });
    sbMgr.saveCloudCfgToStorage({ apiKey: "AIzaSyValid123", databaseURL: "https://hni23-rtdb.asia-southeast1.firebasedatabase.app", storeId: "HNI23" });
    sbStf.saveCloudCfgToStorage({ apiKey: "AIzaSyValid123", databaseURL: "https://hni23-rtdb.asia-southeast1.firebasedatabase.app", storeId: "HNI23" });

    const baseDay = sbMgr.createEmptyDay();
    baseDay.vals.onepay = [120000, 0, 0, 0, 0, 0, 0, 0, 0];
    baseDay.cardItems = [{ id: "cid_1", key: "onepay", staffIdx: 0, amount: 120000, detail: "MP001" }];
    baseDay.cardPool = [{ id: "cid_1", key: "onepay", owner: 0, ownerName: "An", amount: 120000, detail: "MP001" }];
    const baseClean = sbMgr.extractDayForCloud(baseDay);

    const sharedDb = makeMockFbDb({
      stores: {
        HNI23: {
          roles: { u_mgr: "manager", u_stf: "staff" },
          staffSlots: { u_stf: "0" },
          months: {
            [mk]: {
              days: { "6": { payload: JSON.stringify(baseClean), updatedAt: 1000, updatedBy: "ql@hni23.vn", clientId: "MGR" } },
              dayPublic: { "6": { payload: JSON.stringify(sbMgr.extractDayPublicForCloud(baseClean)), updatedAt: 1000 } },
              daySlots: { "0": { "6": { payload: JSON.stringify(sbMgr.extractStaffSlotSlice(baseClean, 0)), updatedAt: 1000, slotMergedAt: 1000 } } }
            }
          }
        }
      }
    });
    sbMgr.__rtdb = sharedDb;
    sbStf.__rtdb = sharedDb;

    // 1. Manager reassigns cid_1 from slot 0 -> slot 1 and pushes
    sbMgr.$eval(`(() => {
      fbDb = window.__rtdb;
      cloudUser = { uid: "u_mgr", email: "ql@hni23.vn" };
      cloudServerRole = "manager"; cloudServerRoleChecked = true; cloudConnected = true;
      const d = ensureMonth().days[6];
      d.vals.onepay = [0, 120000, 0, 0, 0, 0, 0, 0, 0];
      d.cardItems = [{ id: "cid_1", key: "onepay", staffIdx: 1, amount: 120000, detail: "MP001" }];
      d.cardPool = [{ id: "cid_1", key: "onepay", owner: 1, ownerName: "Binh", amount: 120000, detail: "MP001" }];
      cloudLastSyncedMap[${JSON.stringify(mk + "/day/6")}] = ${JSON.stringify(JSON.stringify(baseClean))};
      cloudPendingDirtyKeys.add(${JSON.stringify(mk + "/day/6")});
    })()`);
    await sbMgr.pushDirtyChangesToCloud(true);

    // 2. Staff offline (stale base with cid_1 on slot 0) uploads card2.xlsx (cid_1 + cid_2) -> comes online and pushes
    sbStf.$eval(`(() => {
      fbDb = window.__rtdb;
      cloudUser = { uid: "u_stf", email: "nv@hni23.vn" };
      cloudServerRole = "staff"; cloudServerRoleChecked = true; cloudStaffPinnedSlot = 0; cloudConnected = true;
      const baseD = ${JSON.stringify(baseClean)};
      cloudLastSyncedMap[${JSON.stringify(mk + "/day/6")}] = JSON.stringify(scrubDayForStaffRole(baseD, 0));
      cloudLastSlotSyncedMap[${JSON.stringify(mk + "/dayStaff/6/0")}] = JSON.stringify(extractStaffSlotSlice(baseD, 0));
      const d = ensureMonth().days[6];
      d.vals.onepay = [200000, 0, 0, 0, 0, 0, 0, 0, 0];
      d.cardItems = [
        { id: "cid_1", key: "onepay", staffIdx: 0, amount: 120000, detail: "MP001" },
        { id: "cid_2", key: "onepay", staffIdx: 0, amount: 80000, detail: "MP002" }
      ];
      addStaffPendingSlot(${JSON.stringify(mk)}, 6, 0);
      cloudPendingDirtyKeys.add(${JSON.stringify(mk + "/day/6")});
    })()`);
    await sbStf.pushDirtyChangesToCloud(true);

    const staffNodeAfterCard = JSON.parse(sharedDb.getAt(`stores/HNI23/months/${mk}/dayStaff/6/0`).payload);
    assert.equal(staffNodeAfterCard.vals.onepay, 80000);
    assert.deepEqual(staffNodeAfterCard.cardItems.map(x => x.id), ["cid_2"]);

    sbMgr.applyRemoteDayStaffGroup(mk, "6", { "0": sharedDb.getAt(`stores/HNI23/months/${mk}/dayStaff/6/0`) }, true);
    const mgrDayAfterCard = sbMgr.$eval(`ensureMonth().days[6]`);
    assert.deepEqual(Array.from(mgrDayAfterCard.vals.onepay.slice(0, 2)), [80000, 120000]);
    assert.deepEqual(Array.from(mgrDayAfterCard.cardItems.map(x => [x.id, x.staffIdx, x.amount])).sort(), [["cid_1", 1, 120000], ["cid_2", 0, 80000]]);

    // 3. Staff note-only edit against Manager reassigned cid_1 must push vals={} and cardItems=[]
    const sbNote = createM5Sandbox();
    try {
      resetSandboxDayEnv(sbNote, { year: ty, month: tm, day: 6 });
      sbNote.saveCloudCfgToStorage({ apiKey: "AIzaSyValid123", databaseURL: "https://hni23-rtdb.asia-southeast1.firebasedatabase.app", storeId: "HNI23" });
      // Reset slot projection to clean Manager state (0, [])
      sharedDb.setAt(`stores/HNI23/months/${mk}/dayStaff/6/0`, null);
      sbNote.__rtdb = sharedDb;
      sbNote.$eval(`(() => {
        fbDb = window.__rtdb;
        cloudUser = { uid: "u_stf", email: "nv@hni23.vn" };
        cloudServerRole = "staff"; cloudServerRoleChecked = true; cloudStaffPinnedSlot = 0; cloudConnected = true;
        const baseD = ${JSON.stringify(baseClean)};
        cloudLastSyncedMap[${JSON.stringify(mk + "/day/6")}] = JSON.stringify(scrubDayForStaffRole(baseD, 0));
        cloudLastSlotSyncedMap[${JSON.stringify(mk + "/dayStaff/6/0")}] = JSON.stringify(extractStaffSlotSlice(baseD, 0));
        const d = ensureMonth().days[6];
        d.vals.onepay = [120000, 0, 0, 0, 0, 0, 0, 0, 0];
        d.cardItems = [{ id: "cid_1", key: "onepay", staffIdx: 0, amount: 120000, detail: "MP001" }];
        d.staffNotes[0] = "hello note";
        addStaffPendingSlot(${JSON.stringify(mk)}, 6, 0);
        cloudPendingDirtyKeys.add(${JSON.stringify(mk + "/day/6")});
      })()`);
      await sbNote.pushDirtyChangesToCloud(true);
      const staffNodeNote = JSON.parse(sharedDb.getAt(`stores/HNI23/months/${mk}/dayStaff/6/0`).payload);
      assert.deepEqual(staffNodeNote.vals, {});
      assert.deepEqual(staffNodeNote.cardItems, []);
      assert.equal(staffNodeNote.staffNote, "hello note");
    } finally {
      sbNote.$eval(`detachCloudListeners(); cancelScheduledCloudPush(); fbDb = null; cloudUser = null; cloudServerRole = null;`);
      sbNote.__clearTimers();
    }
  } finally {
    sbMgr.$eval(`detachCloudListeners(); cancelScheduledCloudPush(); fbDb = null; cloudUser = null; cloudServerRole = null;`);
    sbStf.$eval(`detachCloudListeners(); cancelScheduledCloudPush(); fbDb = null; cloudUser = null; cloudServerRole = null;`);
    sbMgr.__clearTimers();
    sbStf.__clearTimers();
  }
});

test("Tier-5 Loop-11 (CHROME_REPRO_A, CHROME_REPRO_B RTDB end-to-end & C21 REPRO-4): claim rejection/reassign survival, equal-amount swap vs add & conflict/history split invalidation", async () => {
  const sbMgr = createM5Sandbox();
  const sbStf = createM5Sandbox();
  try {
    const { ty, tm } = getVnToday(sbMgr);
    const mk = `${ty}-${String(tm).padStart(2, "0")}`;

    // 1. CHROME_REPRO_A RTDB end-to-end: Staff offline cuoc-only edit never resurrects Manager-rejected cardClaim or Manager-reassigned ckClaim
    resetSandboxDayEnv(sbMgr, { year: ty, month: tm, day: 6 });
    resetSandboxDayEnv(sbStf, { year: ty, month: tm, day: 6 });
    sbMgr.saveCloudCfgToStorage({ apiKey: "AIzaSyValid123", databaseURL: "https://hni23-rtdb.asia-southeast1.firebasedatabase.app", storeId: "HNI23" });
    sbStf.saveCloudCfgToStorage({ apiKey: "AIzaSyValid123", databaseURL: "https://hni23-rtdb.asia-southeast1.firebasedatabase.app", storeId: "HNI23" });

    const baseA = sbMgr.createEmptyDay();
    baseA.vals.payoo = [1390000, 0, 0, 0, 0, 0, 0, 0, 0];
    baseA.cardItems = [{ id: "cid_p", key: "payoo", staffIdx: 0, amount: 1390000, detail: "PayooP" }];
    baseA.cardPool = [{ id: "cid_p", key: "payoo", owner: 0, ownerName: "Phuong", amount: 1390000, detail: "PayooP" }];
    baseA.ckDvReport = {
      total: 450000, count: 1, fileName: "ck.xlsx", uploadedAt: 100,
      items: [{ date: "06/12", counterAcc: "111", ref: "FT_CLAIM_1", desc: "CK", amount: 450000 }],
      excludedItems: [], excludedTotal: 0
    };
    const ckIdA = sbMgr.buildCkItemIdMap(baseA.ckDvReport.items).get(baseA.ckDvReport.items[0]);
    baseA.cardClaims[4] = [{ id: "cid_p", from: 0, ts: 100 }];
    baseA.ckClaims[4] = [ckIdA];
    baseA.vals.ck_dv[4] = 450000;
    const baseAClean = sbMgr.extractDayForCloud(baseA);

    const dbA = makeMockFbDb({
      stores: {
        HNI23: {
          roles: { u_mgr: "manager", u_stf: "staff" },
          staffSlots: { u_stf: "4" },
          months: {
            [mk]: {
              days: { "6": { payload: JSON.stringify(baseAClean), updatedAt: 1000, clientId: "MGR" } },
              dayPublic: { "6": { payload: JSON.stringify(sbMgr.extractDayPublicForCloud(baseAClean)), updatedAt: 1000 } },
              daySlots: { "4": { "6": { payload: JSON.stringify(sbMgr.extractStaffSlotSlice(baseAClean, 4)), updatedAt: 1000, slotMergedAt: 1000 } } }
            }
          }
        }
      }
    });
    sbMgr.__dbA = dbA; sbStf.__dbA = dbA;

    // Online Manager rejects cardClaims[4] and reassigns ckClaim to slot 0, then pushes (clearing dayStaff/6/4 and updating daySlots/4/6)
    sbMgr.$eval(`(() => {
      fbDb = window.__dbA;
      cloudUser = { uid: "u_mgr", email: "ql@hni23.vn" };
      cloudServerRole = "manager"; cloudServerRoleChecked = true; cloudConnected = true;
      const d = ensureMonth().days[6];
      Object.assign(d, ${JSON.stringify(baseAClean)});
      cloudLastSyncedMap[${JSON.stringify(mk + "/day/6")}] = ${JSON.stringify(JSON.stringify(baseAClean))};
      d.cardClaims[4] = [];
      d.ckClaims[4] = [];
      d.ckClaims[0] = [${JSON.stringify(ckIdA)}];
      d.vals.ck_dv[4] = 0; d.vals.ck_dv[0] = 450000;
      cloudPendingDirtyKeys.add(${JSON.stringify(mk + "/day/6")});
    })()`);
    await sbMgr.pushDirtyChangesToCloud(true);
    await new Promise(r => setTimeout(r, 5));

    // Offline Staff (stale baseAClean) edits cuoc = 200000 without touching claims, comes online and pushes
    sbStf.$eval(`(() => {
      fbDb = window.__dbA;
      cloudUser = { uid: "u_stf", email: "nv@hni23.vn" };
      cloudServerRole = "staff"; cloudServerRoleChecked = true; cloudStaffPinnedSlot = 4; cloudConnected = true;
      const bD = ${JSON.stringify(baseAClean)};
      cloudLastSyncedMap[${JSON.stringify(mk + "/day/6")}] = JSON.stringify(scrubDayForStaffRole(bD, 4));
      cloudLastSlotSyncedMap[${JSON.stringify(mk + "/dayStaff/6/4")}] = JSON.stringify(extractStaffSlotSlice(bD, 4));
      const d = ensureMonth().days[6];
      Object.assign(d, JSON.parse(JSON.stringify(scrubDayForStaffRole(bD, 4))));
      d.vals.cuoc[4] = 200000;
      addStaffPendingSlot(${JSON.stringify(mk)}, 6, 4);
      cloudPendingDirtyKeys.add(${JSON.stringify(mk + "/day/6")});
    })()`);
    await sbStf.pushDirtyChangesToCloud(true);

    const stfNodeA = JSON.parse(dbA.getAt(`stores/HNI23/months/${mk}/dayStaff/6/4`).payload);
    assert.deepEqual(stfNodeA.cardClaims, []);
    assert.deepEqual(stfNodeA.ckClaims, []);
    assert.equal(stfNodeA.vals.cuoc, 200000);
    assert.equal(stfNodeA.vals.ck_dv || 0, 0);

    sbMgr.applyRemoteDayStaffGroup(mk, "6", { "4": dbA.getAt(`stores/HNI23/months/${mk}/dayStaff/6/4`) }, true);
    const mgrDayA = sbMgr.$eval(`ensureMonth().days[6]`);
    assert.deepEqual(Array.from(mgrDayA.cardClaims[4]), []);
    assert.deepEqual(Array.from(mgrDayA.ckClaims[4]), []);
    assert.deepEqual(Array.from(mgrDayA.ckClaims[0]), [ckIdA]);
    assert.equal(mgrDayA.vals.cuoc[4], 200000);

    // 2. CHROME_REPRO_B RTDB end-to-end: Manager swaps equal-amount MP_A(4->0) & MP_B(0->4) while offline Staff adds MP_C(50k)
    const sbMgrB = createM5Sandbox();
    const sbStfB = createM5Sandbox();
    try {
      resetSandboxDayEnv(sbMgrB, { year: ty, month: tm, day: 6 });
      resetSandboxDayEnv(sbStfB, { year: ty, month: tm, day: 6 });
      sbMgrB.saveCloudCfgToStorage({ apiKey: "AIzaSyValid123", databaseURL: "https://hni23-rtdb.asia-southeast1.firebasedatabase.app", storeId: "HNI23" });
      sbStfB.saveCloudCfgToStorage({ apiKey: "AIzaSyValid123", databaseURL: "https://hni23-rtdb.asia-southeast1.firebasedatabase.app", storeId: "HNI23" });

      const baseB = sbMgrB.createEmptyDay();
      baseB.vals.payoo = [100000, 0, 0, 0, 100000, 0, 0, 0, 0];
      baseB.cardItems = [
        { id: "MP_B", key: "payoo", staffIdx: 0, amount: 100000, detail: "B" },
        { id: "MP_A", key: "payoo", staffIdx: 4, amount: 100000, detail: "A" }
      ];
      baseB.cardPool = [
        { id: "MP_B", key: "payoo", owner: 0, ownerName: "Toan", amount: 100000, detail: "B" },
        { id: "MP_A", key: "payoo", owner: 4, ownerName: "Phuong", amount: 100000, detail: "A" }
      ];
      const baseBClean = sbMgrB.extractDayForCloud(baseB);

      const dbB = makeMockFbDb({
        stores: {
          HNI23: {
            roles: { u_mgr: "manager", u_stf: "staff" },
            staffSlots: { u_stf: "4" },
            months: {
              [mk]: {
                days: { "6": { payload: JSON.stringify(baseBClean), updatedAt: 1000, clientId: "MGR" } },
                dayPublic: { "6": { payload: JSON.stringify(sbMgrB.extractDayPublicForCloud(baseBClean)), updatedAt: 1000 } },
                daySlots: { "4": { "6": { payload: JSON.stringify(sbMgrB.extractStaffSlotSlice(baseBClean, 4)), updatedAt: 1000, slotMergedAt: 1000 } } }
              }
            }
          }
        }
      });
      sbMgrB.__dbB = dbB; sbStfB.__dbB = dbB;

      sbMgrB.$eval(`(() => {
        fbDb = window.__dbB;
        cloudUser = { uid: "u_mgr", email: "ql@hni23.vn" };
        cloudServerRole = "manager"; cloudServerRoleChecked = true; cloudConnected = true;
        const d = ensureMonth().days[6];
        Object.assign(d, ${JSON.stringify(baseBClean)});
        cloudLastSyncedMap[${JSON.stringify(mk + "/day/6")}] = ${JSON.stringify(JSON.stringify(baseBClean))};
        d.cardItems = [
          { id: "MP_A", key: "payoo", staffIdx: 0, amount: 100000, detail: "A" },
          { id: "MP_B", key: "payoo", staffIdx: 4, amount: 100000, detail: "B" }
        ];
        d.cardPool[0].owner = 4; d.cardPool[1].owner = 0;
        cloudPendingDirtyKeys.add(${JSON.stringify(mk + "/day/6")});
      })()`);
      await sbMgrB.pushDirtyChangesToCloud(true);
      await new Promise(r => setTimeout(r, 5));

      sbStfB.$eval(`(() => {
        fbDb = window.__dbB;
        cloudUser = { uid: "u_stf", email: "nv@hni23.vn" };
        cloudServerRole = "staff"; cloudServerRoleChecked = true; cloudStaffPinnedSlot = 4; cloudConnected = true;
        const bD = ${JSON.stringify(baseBClean)};
        cloudLastSyncedMap[${JSON.stringify(mk + "/day/6")}] = JSON.stringify(scrubDayForStaffRole(bD, 4));
        cloudLastSlotSyncedMap[${JSON.stringify(mk + "/dayStaff/6/4")}] = JSON.stringify(extractStaffSlotSlice(bD, 4));
        const d = ensureMonth().days[6];
        Object.assign(d, JSON.parse(JSON.stringify(scrubDayForStaffRole(bD, 4))));
        d.vals.payoo[4] = 150000;
        d.cardItems.push({ id: "MP_C", key: "payoo", staffIdx: 4, amount: 50000, detail: "C" });
        addStaffPendingSlot(${JSON.stringify(mk)}, 6, 4);
        cloudPendingDirtyKeys.add(${JSON.stringify(mk + "/day/6")});
      })()`);
      await sbStfB.pushDirtyChangesToCloud(true);

      const stfNodeB = JSON.parse(dbB.getAt(`stores/HNI23/months/${mk}/dayStaff/6/4`).payload);
      assert.equal(stfNodeB.vals.payoo, 150000);
      assert.deepEqual(stfNodeB.cardItems.map(x => x.id).sort(), ["MP_B", "MP_C"]);

      sbMgrB.applyRemoteDayStaffGroup(mk, "6", { "4": dbB.getAt(`stores/HNI23/months/${mk}/dayStaff/6/4`) }, true);
      const mgrDayB = sbMgrB.$eval(`ensureMonth().days[6]`);
      assert.equal(mgrDayB.vals.payoo[4], 150000);
      assert.equal(mgrDayB.vals.payoo[0], 100000);
      assert.deepEqual(Array.from(mgrDayB.cardItems, x => [x.id, x.staffIdx]).sort(), [["MP_A", 0], ["MP_B", 4], ["MP_C", 4]]);
    } finally {
      sbMgrB.$eval(`detachCloudListeners(); cancelScheduledCloudPush(); fbDb = null; cloudUser = null; cloudServerRole = null;`);
      sbStfB.$eval(`detachCloudListeners(); cancelScheduledCloudPush(); fbDb = null; cloudUser = null; cloudServerRole = null;`);
      sbMgrB.__clearTimers();
      sbStfB.__clearTimers();
    }

    // 3. C21 REPRO-4: applyConflictCell & undoHistoryEntry clear splitBM/splitDV & invalidate mergeSplit* (including cross-month!)
    const prevY = tm === 1 ? ty - 1 : ty;
    const prevM = tm === 1 ? 12 : tm - 1;
    const prevMk = `${prevY}-${String(prevM).padStart(2, "0")}`;
    sbMgr.$eval(`(() => {
      const y0 = currentYear, m0 = currentMonth;
      currentYear = ${prevY}; currentMonth = ${prevM};
      const mPrev = ensureMonth();
      currentYear = y0; currentMonth = m0;
      mPrev.mergeFrom = 5; mPrev.mergeTo = 7;
      mPrev.mergeSplitBM = [1, 0, 0, 0, 0, 0, 0, 0, 0];
      mPrev.mergeSplitDV = [1, 0, 0, 0, 0, 0, 0, 0, 0];
      const d6 = mPrev.days[6];
      d6.vals.cuoc[0] = 1200000;
      d6.staffDenoms[0] = [2, 1, 0, 0, 0, 0, 0, 0, 0];
      d6.splitBM = [0, 0, 0, 0, 0, 0, 0, 0, 0];
      d6.splitDV = [2, 1, 0, 0, 0, 0, 0, 0, 0];
      cloudPendingDirtyKeys.clear();
      cloudConflictRemoteList = [];
      localStorage.setItem("hni23_cloud_conflict_backups_v1", JSON.stringify([{
        id: "cf_repro4", mk: ${JSON.stringify(prevMk)}, dk: "6", ts: Date.now(), kind: "conflict",
        cells: [{ t: "v", k: "cuoc", s: 0, mine: 1200000, cloud: 1300000 }]
      }]));
    })()`);
    await sbMgr.openConflictCenter("conflicts");
    sbMgr.applyConflictCell(0, 0, "b");
    sbMgr.closeConflictCenter();
    assert.equal(sbMgr.$eval(`db[${JSON.stringify(prevMk)}].days[6].vals.cuoc[0]`), 1300000);
    assert.equal(sbMgr.$eval(`db[${JSON.stringify(prevMk)}].days[6].splitBM`), null);
    assert.equal(sbMgr.$eval(`db[${JSON.stringify(prevMk)}].days[6].splitDV`), null);
    assert.equal(sbMgr.$eval(`db[${JSON.stringify(prevMk)}].mergeSplitBM`), null);
    assert.equal(sbMgr.$eval(`db[${JSON.stringify(prevMk)}].mergeSplitDV`), null);
    assert.equal(sbMgr.$eval(`cloudPendingDirtyKeys.has(${JSON.stringify(prevMk + "/meta")})`), true);

    const histDb = makeMockFbDb({
      stores: {
        HNI23: {
          history: {
            [prevMk]: {
              "6": {
                h1: { at: sbMgr.Date.now(), by: "ql@hni23.vn", kind: "ql", changes: JSON.stringify([{ t: "v", k: "cuoc", s: 0, from: 1200000, to: 1300000 }]) }
              }
            }
          }
        }
      }
    });
    sbMgr.__histDb = histDb;
    sbMgr.$eval(`(() => {
      fbDb = window.__histDb;
      cloudUser = { uid: "u_mgr", email: "ql@hni23.vn" };
      cloudServerRole = "manager";
      const mPrev = db[${JSON.stringify(prevMk)}];
      mPrev.mergeSplitBM = [1, 0, 0, 0, 0, 0, 0, 0, 0];
      mPrev.mergeSplitDV = [1, 0, 0, 0, 0, 0, 0, 0, 0];
      mPrev.days[6].splitBM = [0, 0, 0, 0, 0, 0, 0, 0, 0];
      mPrev.days[6].splitDV = [2, 1, 0, 0, 0, 0, 0, 0, 0];
      cloudPendingDirtyKeys.clear();
    })()`);
    await sbMgr.loadDayHistory(prevMk, "6");
    sbMgr.undoHistoryEntry(0);
    assert.equal(sbMgr.$eval(`db[${JSON.stringify(prevMk)}].days[6].vals.cuoc[0]`), 1200000);
    assert.equal(sbMgr.$eval(`db[${JSON.stringify(prevMk)}].days[6].splitBM`), null);
    assert.equal(sbMgr.$eval(`db[${JSON.stringify(prevMk)}].days[6].splitDV`), null);
    assert.equal(sbMgr.$eval(`db[${JSON.stringify(prevMk)}].mergeSplitBM`), null);
    assert.equal(sbMgr.$eval(`db[${JSON.stringify(prevMk)}].mergeSplitDV`), null);
    assert.equal(sbMgr.$eval(`cloudPendingDirtyKeys.has(${JSON.stringify(prevMk + "/meta")})`), true);
  } finally {
    sbMgr.$eval(`detachCloudListeners(); cancelScheduledCloudPush(); fbDb = null; cloudUser = null; cloudServerRole = null;`);
    sbStf.$eval(`detachCloudListeners(); cancelScheduledCloudPush(); fbDb = null; cloudUser = null; cloudServerRole = null;`);
    sbMgr.__clearTimers();
    sbStf.__clearTimers();
  }
});

test("Tier-5 Loop-12 (CHROME_ATK_1_REAL_ORDER, CHROME_ATK_2, REPRO_E2E_CKORPHAN): RTDB end-to-end offline Manager/Staff convergence & positional #k remap", async () => {
  const { ty, tm } = getVnToday(createM5Sandbox());
  const mk = `${ty}-${String(tm).padStart(2, "0")}`;

  // 1. CHROME_ATK_1_REAL_ORDER (3 sandboxes: mgrA offline reject/reassign -> staff cuoc 200k -> mgrB pull+push -> mgrA reconnects)
  const sbMgrA = createM5Sandbox(), sbMgrB = createM5Sandbox(), sbStf = createM5Sandbox();
  try {
    [sbMgrA, sbMgrB, sbStf].forEach(s => {
      resetSandboxDayEnv(s, { year: ty, month: tm, day: 6 });
      s.saveCloudCfgToStorage({ apiKey: "AIzaSyValid123", databaseURL: "https://hni23-rtdb.asia-southeast1.firebasedatabase.app", storeId: "HNI23" });
    });
    const base1 = sbMgrA.createEmptyDay();
    base1.ckDvReport = { total: 450000, count: 1, fileName: "ck.xlsx", uploadedAt: 100, items: [{ date: "06/12", counterAcc: "", ref: "FT_A1", desc: "CK1", amount: 450000 }], excludedItems: [], excludedTotal: 0 };
    const ckId1 = sbMgrA.buildCkItemIdMap(base1.ckDvReport.items).get(base1.ckDvReport.items[0]);
    base1.ckClaims[4] = [ckId1]; base1.vals.ck_dv[4] = 450000;
    base1.cardClaims[4] = [{ id: "cid_p", from: 0, ts: 100 }];
    base1.slotMergedAt = { "4": 1000 };
    const base1Clean = sbMgrA.extractDayForCloud(base1);

    const db1 = makeMockFbDb({
      stores: {
        HNI23: {
          roles: { u_ma: "manager", u_mb: "manager", u_st: "staff" },
          staffSlots: { u_st: "4" },
          months: {
            [mk]: {
              days: { "6": { payload: JSON.stringify(base1Clean), updatedAt: 1000, clientId: "MGR_INIT" } },
              dayPublic: { "6": { payload: JSON.stringify(sbMgrA.extractDayPublicForCloud(base1Clean)), updatedAt: 1000 } },
              daySlots: { "4": { "6": { payload: JSON.stringify(sbMgrA.extractStaffSlotSlice(base1Clean, 4)), updatedAt: 1000, slotMergedAt: 1000 } } }
            }
          }
        }
      }
    });
    sbMgrA.__db1 = db1; sbMgrB.__db1 = db1; sbStf.__db1 = db1;

    // mgrA goes offline at T0 and rejects cardClaims[4] + reassigns ckClaims 4->0 (setting slotMergedAt[4] = T1)
    sbMgrA.$eval(`(() => {
      cloudUser = { uid: "u_ma", email: "ql1@hni23.vn" };
      cloudServerRole = "manager"; cloudServerRoleChecked = true; cloudConnected = true;
      const d = ensureMonth().days[6];
      Object.assign(d, ${JSON.stringify(base1Clean)});
      cloudLastSyncedMap[${JSON.stringify(mk + "/day/6")}] = ${JSON.stringify(JSON.stringify(base1Clean))};
      d.cardClaims[4] = []; d.ckClaims[4] = []; d.ckClaims[0] = [${JSON.stringify(ckId1)}];
      d.vals.ck_dv[4] = 0; d.vals.ck_dv[0] = 450000;
      clearCloudStaffSlotOverlay(${JSON.stringify(mk)}, 6, 4);
      cloudPendingDirtyKeys.add(${JSON.stringify(mk + "/day/6")});
    })()`);

    // Staff edits cuoc=200k and pushes to dayStaff/6/4 (at T2 > T1)
    sbStf.$eval(`(() => {
      fbDb = window.__db1;
      cloudUser = { uid: "u_st", email: "nv@hni23.vn" };
      cloudServerRole = "staff"; cloudServerRoleChecked = true; cloudStaffPinnedSlot = 4; cloudConnected = true;
      const bD = ${JSON.stringify(base1Clean)};
      cloudLastSyncedMap[${JSON.stringify(mk + "/day/6")}] = JSON.stringify(scrubDayForStaffRole(bD, 4));
      cloudLastSlotSyncedMap[${JSON.stringify(mk + "/dayStaff/6/4")}] = JSON.stringify(extractStaffSlotSlice(bD, 4));
      const d = ensureMonth().days[6];
      Object.assign(d, JSON.parse(JSON.stringify(scrubDayForStaffRole(bD, 4))));
      d.vals.cuoc[4] = 200000;
      addStaffPendingSlot(${JSON.stringify(mk)}, 6, 4);
      cloudPendingDirtyKeys.add(${JSON.stringify(mk + "/day/6")});
    })()`);
    await sbStf.pushDirtyChangesToCloud(true);

    // mgrB absorbs dayStaff/6/4 (slotMergedAt[4] = T2) & pushes days/6
    sbMgrB.$eval(`(() => {
      fbDb = window.__db1;
      cloudUser = { uid: "u_mb", email: "ql2@hni23.vn" };
      cloudServerRole = "manager"; cloudServerRoleChecked = true; cloudConnected = true;
      const d = ensureMonth().days[6];
      Object.assign(d, ${JSON.stringify(base1Clean)});
      cloudLastSyncedMap[${JSON.stringify(mk + "/day/6")}] = ${JSON.stringify(JSON.stringify(base1Clean))};
    })()`);
    const stNode1 = db1.getAt(`stores/HNI23/months/${mk}/dayStaff/6/4`);
    stNode1.updatedAt = Math.max(Number(stNode1.updatedAt) || 0, sbMgrA.Date.now() + 5000);
    db1.setAt(`stores/HNI23/months/${mk}/dayStaff/6/4`, stNode1);
    sbMgrB.applyRemoteDayStaffGroup(mk, "6", { "4": stNode1 }, true);
    sbMgrB.$eval(`cloudPendingDirtyKeys.add(${JSON.stringify(mk + "/day/6")})`);
    await sbMgrB.pushDirtyChangesToCloud(true);

    // mgrA reconnects: first receives stale dayStaff/6/4 (mgrSlotLocallyTouched!), then pushes days/6
    sbMgrA.$eval(`fbDb = window.__db1;`);
    sbMgrA.applyRemoteDayStaffGroup(mk, "6", { "4": db1.getAt(`stores/HNI23/months/${mk}/dayStaff/6/4`) }, true);
    await sbMgrA.pushDirtyChangesToCloud(true);
    const srvDay1 = JSON.parse(db1.getAt(`stores/HNI23/months/${mk}/days/6`).payload);
    assert.equal(srvDay1.vals.cuoc[4], 200000);
    assert.deepEqual(srvDay1.cardClaims[4], []);
    assert.deepEqual(srvDay1.ckClaims[4], []);
    assert.deepEqual(srvDay1.ckClaims[0], [ckId1]);
    assert.equal(srvDay1.vals.ck_dv[0], 450000);
    assert.equal(srvDay1.vals.ck_dv[4], 0);
  } finally {
    [sbMgrA, sbMgrB, sbStf].forEach(s => {
      s.$eval(`detachCloudListeners(); cancelScheduledCloudPush(); fbDb = null; cloudUser = null; cloudServerRole = null;`);
      s.__clearTimers();
    });
  }

  // 2. CHROME_ATK_2: Staff offline adds ck2(300k) while Manager reassigns ck1(450k) 4->0 -> pushStaffSlotSliceToCloud uses slotCkDvOpt
  const sbMgr2 = createM5Sandbox(), sbStf2 = createM5Sandbox();
  try {
    [sbMgr2, sbStf2].forEach(s => {
      resetSandboxDayEnv(s, { year: ty, month: tm, day: 6 });
      s.saveCloudCfgToStorage({ apiKey: "AIzaSyValid123", databaseURL: "https://hni23-rtdb.asia-southeast1.firebasedatabase.app", storeId: "HNI23" });
    });
    const base2 = sbMgr2.createEmptyDay();
    const it1 = { date: "06/12", counterAcc: "", ref: "FT_A2_1", desc: "CK1", amount: 450000 };
    const it2 = { date: "06/12", counterAcc: "", ref: "FT_A2_2", desc: "CK2", amount: 300000 };
    base2.ckDvReport = { total: 750000, count: 2, fileName: "ck.xlsx", uploadedAt: 100, items: [it1, it2], excludedItems: [], excludedTotal: 0 };
    const idMap2 = sbMgr2.buildCkItemIdMap(base2.ckDvReport.items);
    const id1 = idMap2.get(it1), id2 = idMap2.get(it2);
    base2.ckClaims[4] = [id1]; base2.vals.ck_dv[4] = 450000;
    const base2Clean = sbMgr2.extractDayForCloud(base2);

    const db2 = makeMockFbDb({
      stores: {
        HNI23: {
          roles: { u_m2: "manager", u_s2: "staff" },
          staffSlots: { u_s2: "4" },
          months: {
            [mk]: {
              days: { "6": { payload: JSON.stringify(base2Clean), updatedAt: 1000, clientId: "M2" } },
              dayPublic: { "6": { payload: JSON.stringify(sbMgr2.extractDayPublicForCloud(base2Clean)), updatedAt: 1000 } },
              daySlots: { "4": { "6": { payload: JSON.stringify(sbMgr2.extractStaffSlotSlice(base2Clean, 4)), updatedAt: 1000, slotMergedAt: 1000 } } }
            }
          }
        }
      }
    });
    sbMgr2.__db2 = db2; sbStf2.__db2 = db2;
    sbMgr2.$eval(`(() => {
      fbDb = window.__db2;
      cloudUser = { uid: "u_m2", email: "ql@hni23.vn" };
      cloudServerRole = "manager"; cloudServerRoleChecked = true; cloudConnected = true;
      const d = ensureMonth().days[6];
      Object.assign(d, ${JSON.stringify(base2Clean)});
      cloudLastSyncedMap[${JSON.stringify(mk + "/day/6")}] = ${JSON.stringify(JSON.stringify(base2Clean))};
      d.ckClaims[4] = []; d.ckClaims[0] = [${JSON.stringify(id1)}];
      d.vals.ck_dv[4] = 0; d.vals.ck_dv[0] = 450000;
      cloudPendingDirtyKeys.add(${JSON.stringify(mk + "/day/6")});
    })()`);
    await sbMgr2.pushDirtyChangesToCloud(true);

    sbStf2.$eval(`(() => {
      fbDb = window.__db2;
      cloudUser = { uid: "u_s2", email: "nv@hni23.vn" };
      cloudServerRole = "staff"; cloudServerRoleChecked = true; cloudStaffPinnedSlot = 4; cloudConnected = true;
      const bD = ${JSON.stringify(base2Clean)};
      cloudLastSyncedMap[${JSON.stringify(mk + "/day/6")}] = JSON.stringify(scrubDayForStaffRole(bD, 4));
      cloudLastSlotSyncedMap[${JSON.stringify(mk + "/dayStaff/6/4")}] = JSON.stringify(extractStaffSlotSlice(bD, 4));
      cloudRemoteDayPublicCache[${JSON.stringify(mk)}] = { "6": window.__db2.getAt(${JSON.stringify(`stores/HNI23/months/${mk}/dayPublic/6`)}) };
      cloudRemoteDaySlotProjCache[${JSON.stringify(mk)}] = { "6": { "4": window.__db2.getAt(${JSON.stringify(`stores/HNI23/months/${mk}/daySlots/4/6`)}) } };
      const d = ensureMonth().days[6];
      Object.assign(d, JSON.parse(JSON.stringify(scrubDayForStaffRole(bD, 4))));
      d.ckClaims[4] = [${JSON.stringify(id1)}, ${JSON.stringify(id2)}];
      d.vals.ck_dv[4] = 750000;
      addStaffPendingSlot(${JSON.stringify(mk)}, 6, 4);
      cloudPendingDirtyKeys.add(${JSON.stringify(mk + "/day/6")});
    })()`);
    await sbStf2.pushDirtyChangesToCloud(true);
    const slNode2 = JSON.parse(db2.getAt(`stores/HNI23/months/${mk}/dayStaff/6/4`).payload);
    assert.deepEqual(slNode2.ckClaims, [id2]);
    assert.equal(slNode2.vals.ck_dv, 300000);
    sbMgr2.applyRemoteDayStaffGroup(mk, "6", { "4": db2.getAt(`stores/HNI23/months/${mk}/dayStaff/6/4`) }, true);
    const mDay2 = sbMgr2.$eval(`ensureMonth().days[6]`);
    assert.equal(mDay2.vals.ck_dv[0], 450000);
    assert.equal(mDay2.vals.ck_dv[4], 300000);
  } finally {
    [sbMgr2, sbStf2].forEach(s => {
      s.$eval(`detachCloudListeners(); cancelScheduledCloudPush(); fbDb = null; cloudUser = null; cloudServerRole = null;`);
      s.__clearTimers();
    });
  }

  // 3. REPRO_E2E_CKORPHAN (push-first AND pull-first): 2 identical rows [X, X#2], Manager excludes row 1 while Staff offline claims row 2 (#2)
  for (const order of ["push_first", "pull_first"]) {
    const sbMgr3 = createM5Sandbox(), sbStf3 = createM5Sandbox();
    try {
      [sbMgr3, sbStf3].forEach(s => {
        resetSandboxDayEnv(s, { year: ty, month: tm, day: 6 });
        s.saveCloudCfgToStorage({ apiKey: "AIzaSyValid123", databaseURL: "https://hni23-rtdb.asia-southeast1.firebasedatabase.app", storeId: "HNI23" });
      });
      const base3 = sbMgr3.createEmptyDay();
      const sIt1 = { date: "06/12", counterAcc: "TK1", ref: "123", desc: "Same", amount: 100000 };
      const sIt2 = { date: "06/12", counterAcc: "TK1", ref: "123", desc: "Same", amount: 100000 };
      base3.ckDvReport = { total: 200000, count: 2, fileName: "ck.xlsx", uploadedAt: 100, items: [sIt1, sIt2], excludedItems: [], excludedTotal: 0 };
      const idMap3 = sbMgr3.buildCkItemIdMap(base3.ckDvReport.items);
      const id3_1 = idMap3.get(sIt1), id3_2 = idMap3.get(sIt2);
      const base3Clean = sbMgr3.extractDayForCloud(base3);

      const db3 = makeMockFbDb({
        stores: {
          HNI23: {
            roles: { u_m3: "manager", u_s3: "staff" },
            staffSlots: { u_s3: "4" },
            months: {
              [mk]: {
                days: { "6": { payload: JSON.stringify(base3Clean), updatedAt: 1000, clientId: "M3" } },
                dayPublic: { "6": { payload: JSON.stringify(sbMgr3.extractDayPublicForCloud(base3Clean)), updatedAt: 1000 } },
                daySlots: { "4": { "6": { payload: JSON.stringify(sbMgr3.extractStaffSlotSlice(base3Clean, 4)), updatedAt: 1000, slotMergedAt: 1000 } } }
              }
            }
          }
        }
      });
      sbMgr3.__db3 = db3; sbStf3.__db3 = db3;

      sbMgr3.$eval(`(() => {
        fbDb = window.__db3;
        cloudUser = { uid: "u_m3", email: "ql@hni23.vn" };
        cloudServerRole = "manager"; cloudServerRoleChecked = true; cloudConnected = true;
        const d = ensureMonth().days[6];
        Object.assign(d, ${JSON.stringify(base3Clean)});
        cloudLastSyncedMap[${JSON.stringify(mk + "/day/6")}] = ${JSON.stringify(JSON.stringify(base3Clean))};
        excludeCkDvItemFromDay(d, ${JSON.stringify(id3_1)}, "bo1", "QL");
        cloudPendingDirtyKeys.add(${JSON.stringify(mk + "/day/6")});
      })()`);
      await sbMgr3.pushDirtyChangesToCloud(true);

      sbStf3.$eval(`(() => {
        fbDb = window.__db3;
        cloudUser = { uid: "u_s3", email: "nv@hni23.vn" };
        cloudServerRole = "staff"; cloudServerRoleChecked = true; cloudStaffPinnedSlot = 4; cloudConnected = true;
        const bD = ${JSON.stringify(base3Clean)};
        cloudLastSyncedMap[${JSON.stringify(mk + "/day/6")}] = JSON.stringify(scrubDayForStaffRole(bD, 4));
        cloudLastSlotSyncedMap[${JSON.stringify(mk + "/dayStaff/6/4")}] = JSON.stringify(extractStaffSlotSlice(bD, 4));
        const d = ensureMonth().days[6];
        Object.assign(d, JSON.parse(JSON.stringify(scrubDayForStaffRole(bD, 4))));
        d.ckClaims[4] = [${JSON.stringify(id3_2)}];
        d.vals.ck_dv[4] = 100000;
        addStaffPendingSlot(${JSON.stringify(mk)}, 6, 4);
        cloudPendingDirtyKeys.add(${JSON.stringify(mk + "/day/6")});
      })()`);

      if (order === "push_first") {
        await sbStf3.pushDirtyChangesToCloud(true);
        sbMgr3.applyRemoteDayStaffGroup(mk, "6", { "4": db3.getAt(`stores/HNI23/months/${mk}/dayStaff/6/4`) }, true);
        sbMgr3.$eval(`cloudPendingDirtyKeys.add(${JSON.stringify(mk + "/day/6")})`);
        await sbMgr3.pushDirtyChangesToCloud(true);
      } else {
        sbStf3.applyRemoteDayPublicNode(mk, "6", db3.getAt(`stores/HNI23/months/${mk}/dayPublic/6`), db3.getAt(`stores/HNI23/months/${mk}/daySlots/4/6`));
        await sbStf3.pushDirtyChangesToCloud(true);
        sbMgr3.applyRemoteDayStaffGroup(mk, "6", { "4": db3.getAt(`stores/HNI23/months/${mk}/dayStaff/6/4`) }, true);
        sbMgr3.$eval(`cloudPendingDirtyKeys.add(${JSON.stringify(mk + "/day/6")})`);
        await sbMgr3.pushDirtyChangesToCloud(true);
      }
      const srvDay3 = JSON.parse(db3.getAt(`stores/HNI23/months/${mk}/days/6`).payload);
      assert.deepEqual(srvDay3.ckClaims[4], [id3_1], `order=${order}`);
      assert.equal(srvDay3.vals.ck_dv[4], 100000, `order=${order}`);
    } finally {
      [sbMgr3, sbStf3].forEach(s => {
        s.$eval(`detachCloudListeners(); cancelScheduledCloudPush(); fbDb = null; cloudUser = null; cloudServerRole = null;`);
        s.__clearTimers();
      });
    }
  }

  // 4. T6-08 post-prune replacement fix: remote unpruned ckDvReport uploaded AFTER m.prunedAt must NOT be stripped by peer manager
  const sbPost = createM5Sandbox();
  try {
    resetSandboxDayEnv(sbPost, { year: ty, month: tm, day: 6 });
    const oldMk = "2026-08";
    const pruneTs = 1796526000000;
    sbPost.$eval(`(() => {
      cloudUser = { uid: "u_m_p", email: "ql2@hni23.vn" };
      cloudServerRole = "manager";
      const d6 = createEmptyDay();
      d6.ckDvReport = { total: 450000, count: 3, fileName: "old.xlsx", uploadedAt: ${pruneTs - 5000}, items: [], excludedItems: [], excludedTotal: 0, pruned: true, repId: "r_old", pTx: "abc:450000" };
      db[${JSON.stringify(oldMk)}] = { staff: ensureMonth().staff, prunedAt: ${pruneTs}, days: { "6": d6 } };
      cloudLastSyncedMap[${JSON.stringify(oldMk + "/day/6")}] = JSON.stringify(extractDayForCloud(d6));
    })()`);
    const postRepDay = sbPost.createEmptyDay();
    postRepDay.ckDvReport = {
      total: 250000, count: 1, fileName: "new.xlsx", uploadedAt: pruneTs + 5000,
      items: [{ date: "06/08", counterAcc: "111", ref: "FT999999", desc: "Replace", amount: 250000 }],
      excludedItems: [], excludedTotal: 0, pruned: false, repId: "r_new"
    };
    const resPost = sbPost.applyRemoteDayNode(oldMk, "6", { payload: JSON.stringify(sbPost.extractDayForCloud(postRepDay)), updatedAt: pruneTs + 5001, clientId: "MGR_A" });
    assert.equal(resPost.changed, true);
    assert.equal(resPost.needsPushBack, false);
    const gotRep = sbPost.$eval(`db[${JSON.stringify(oldMk)}].days["6"].ckDvReport`);
    assert.equal(gotRep.total, 250000);
    assert.equal(gotRep.count, 1);
    assert.equal(gotRep.pruned, false);
    assert.equal(gotRep.items.length, 1);
  } finally {
    sbPost.$eval(`cloudUser = null; cloudServerRole = null;`);
    sbPost.__clearTimers();
  }
});

test("Tier-5 Loop-13 (ADV_4D): applyRemoteDayNode giữ nguyên ckDvReport [Gộp thêm] sau nén tháng (pruned: true, items.length > 0, uploadedAt > prunedAt)", async () => {
  const sbMgrA = createM5Sandbox();
  const sbMgrB = createM5Sandbox();
  try {
    resetSandboxDayEnv(sbMgrA, { year: 2026, month: 8, day: 6 });
    resetSandboxDayEnv(sbMgrB, { year: 2026, month: 8, day: 6 });
    const oldMk = "2026-08";
    const pruneTs = 1796526000000;
    const baseDay = sbMgrA.createEmptyDay();
    baseDay.ckDvReport = {
      total: 450000, count: 3, fileName: "old.xlsx", uploadedAt: pruneTs - 5000,
      items: [], excludedItems: [], excludedTotal: 0, pruned: true, repId: "r_old", pTx: "abc:450000"
    };
    const fb = makeMockFbDb({
      stores: {
        HNI23: {
          roles: { u_mgr_a: "manager", u_mgr_b: "manager" },
          months: {
            [oldMk]: {
              meta: { payload: JSON.stringify(sbMgrA.extractMonthMetaForCloud({ staff: sbMgrA.ensureMonth().staff, prunedAt: pruneTs })), updatedAt: pruneTs },
              days: { "6": { payload: JSON.stringify(sbMgrA.extractDayForCloud(baseDay)), updatedAt: pruneTs, clientId: "INIT" } }
            }
          }
        }
      }
    });
    for (const [sbx, uid] of [[sbMgrA, "u_mgr_a"], [sbMgrB, "u_mgr_b"]]) {
      sbx.saveCloudCfgToStorage({ apiKey: "AIzaSyValid123", databaseURL: "https://hni23-rtdb.asia-southeast1.firebasedatabase.app", storeId: "HNI23" });
      sbx.__adv4dFb = fb;
      sbx.$eval(`(() => {
        fbDb = window.__adv4dFb;
        cloudUser = { uid: ${JSON.stringify(uid)}, email: ${JSON.stringify(uid + "@hni23.vn")} };
        cloudServerRole = "manager";
        cloudConnected = true;
        db[${JSON.stringify(oldMk)}] = { staff: ensureMonth().staff, prunedAt: ${pruneTs}, days: { "6": ${JSON.stringify(baseDay)} } };
        cloudLastSyncedMap[${JSON.stringify(oldMk + "/day/6")}] = JSON.stringify(extractDayForCloud(db[${JSON.stringify(oldMk)}].days["6"]));
      })()`);
    }

    sbMgrA.$eval(`(() => {
      const d = db[${JSON.stringify(oldMk)}].days["6"];
      d.ckDvReport = {
        total: 650000, count: 4, fileName: "old.xlsx + add.xlsx", uploadedAt: ${pruneTs + 5000},
        items: [{ date: "06/08", counterAcc: "111", ref: "FT_NEWADD", desc: "Append after prune", amount: 200000 }],
        excludedItems: [], excludedTotal: 0, pruned: true, repId: "r_old", pTx: "abc:450000"
      };
      cloudPendingDirtyKeys.add(${JSON.stringify(oldMk + "/day/6")});
    })()`);
    await sbMgrA.pushDirtyChangesToCloud(true);

    const resB = sbMgrB.applyRemoteDayNode(oldMk, "6", fb.getAt(`stores/HNI23/months/${oldMk}/days/6`));
    assert.equal(resB.changed, true);
    assert.equal(resB.needsPushBack, false);
    const gotB = sbMgrB.$eval(`db[${JSON.stringify(oldMk)}].days["6"].ckDvReport`);
    assert.equal(gotB.items.length, 1);
    assert.equal(gotB.total, 650000);
    assert.equal(gotB.count, 4);
    assert.equal(gotB.pruned, true);

    // Pre-prune ckDvReport (uploadedAt <= prunedAt) must still be stripped when remote peer sends stale heavy items
    const staleDay = sbMgrB.createEmptyDay();
    staleDay.ckDvReport = {
      total: 450000, count: 1, fileName: "old.xlsx", uploadedAt: pruneTs - 1000,
      items: [{ date: "06/08", counterAcc: "111", ref: "FT_STALE", desc: "Stale", amount: 450000 }],
      excludedItems: [], excludedTotal: 0, pruned: false, repId: "r_old"
    };
    const resStale = sbMgrA.applyRemoteDayNode(oldMk, "7", { payload: JSON.stringify(sbMgrB.extractDayForCloud(staleDay)), updatedAt: pruneTs + 6000, clientId: "STALE" });
    assert.equal(resStale.needsPushBack, true);
    const gotStale = sbMgrA.$eval(`db[${JSON.stringify(oldMk)}].days["7"].ckDvReport`);
    assert.equal(gotStale.pruned, true);
    assert.deepEqual(Array.from(gotStale.items), []);
  } finally {
    [sbMgrA, sbMgrB].forEach(s => {
      s.$eval(`detachCloudListeners(); cancelScheduledCloudPush(); fbDb = null; cloudUser = null; cloudServerRole = null; cloudPendingDirtyKeys.clear();`);
      s.__clearTimers();
    });
  }
});

test("Tier-5 Loop-14 (C27 Bug 1 & Bug 2 RTDB E2E): offline Manager push-before-pull giữ nguyên post-prune report (Gộp thêm/Thay hẳn/hd098/sharedReports/locked) & Staff/Manager post-prune CK claims", async () => {
  const { ty, tm } = getVnToday(createM5Sandbox());
  const oldMk = "2026-08";
  const pruneTs = 1796526000000;
  const mk = (ref, desc, amount, counterAcc = "TK1") => ({ date: "06/08", counterAcc, ref, desc, amount });

  // 1. C27 Bug 1: offline MgrB edits cuoc[1] and pushes BEFORE pulling MgrA's post-prune reports
  for (const kind of ["append", "replace", "hd098", "shared", "locked_append"]) {
    const sbMgrA = createM5Sandbox(), sbMgrB = createM5Sandbox();
    try {
      [sbMgrA, sbMgrB].forEach(s => {
        resetSandboxDayEnv(s, { year: ty, month: tm, day: 6 });
        s.saveCloudCfgToStorage({ apiKey: "AIzaSyValid123", databaseURL: "https://hni23-rtdb.asia-southeast1.firebasedatabase.app", storeId: "HNI23" });
      });
      const baseDay = sbMgrA.createEmptyDay();
      baseDay.ckDvReport = {
        total: 450000, count: 3, fileName: "old.xlsx", uploadedAt: pruneTs - 5000,
        items: [], excludedItems: [], excludedTotal: 0, pruned: true, repId: "r_old",
        pTx: sbMgrA.serializeCkDvPTx([mk("FT_OLD1", "Old1", 200000), mk("FT_OLD2", "Old2", 250000)].map(sbMgrA.ckDvItemToken))
      };
      const fb = makeMockFbDb({
        stores: {
          HNI23: {
            roles: { u_a: "manager", u_b: "manager" },
            months: {
              [oldMk]: {
                meta: { payload: JSON.stringify(sbMgrA.extractMonthMetaForCloud({ staff: sbMgrA.ensureMonth().staff, prunedAt: pruneTs })), updatedAt: pruneTs },
                days: { "6": { payload: JSON.stringify(sbMgrA.extractDayForCloud(baseDay)), updatedAt: pruneTs, clientId: "INIT" } }
              }
            }
          }
        }
      });
      for (const [sx, uid] of [[sbMgrA, "u_a"], [sbMgrB, "u_b"]]) {
        sx.__c27Fb = fb;
        sx.$eval(`(() => {
          fbDb = window.__c27Fb;
          cloudUser = { uid: ${JSON.stringify(uid)}, email: ${JSON.stringify(uid + "@hni23.vn")} };
          cloudServerRole = "manager"; cloudConnected = true;
          db[${JSON.stringify(oldMk)}] = { staff: ensureMonth().staff, prunedAt: ${pruneTs}, days: { "6": ${JSON.stringify(baseDay)} } };
          cloudLastSyncedMap[${JSON.stringify(oldMk + "/day/6")}] = JSON.stringify(extractDayForCloud(db[${JSON.stringify(oldMk)}].days["6"]));
        })()`);
      }

      sbMgrA.$eval(`(() => {
        const d = db[${JSON.stringify(oldMk)}].days["6"];
        if (${JSON.stringify(kind)} === "append" || ${JSON.stringify(kind)} === "locked_append") {
          d.ckDvReport = {
            total: 650000, count: 4, fileName: "old.xlsx + add.xlsx", uploadedAt: ${pruneTs + 5000},
            items: [{ date: "06/08", counterAcc: "111", ref: "FT_REAL_ADD", desc: "AddAfterPrune", amount: 200000 }],
            excludedItems: [], excludedTotal: 0, pruned: true, repId: "r_old", pTx: d.ckDvReport.pTx
          };
          if (${JSON.stringify(kind)} === "locked_append") d.locked = true;
        } else if (${JSON.stringify(kind)} === "replace") {
          d.ckDvReport = {
            total: 250000, count: 1, fileName: "new.xlsx", uploadedAt: ${pruneTs + 5000},
            items: [{ date: "06/08", counterAcc: "111", ref: "FT_NEWREP", desc: "RepAfterPrune", amount: 250000 }],
            excludedItems: [], excludedTotal: 0, pruned: false, repId: "r_new"
          };
        } else if (${JSON.stringify(kind)} === "hd098") {
          d.hd098 = { rows: [{ code: "C1", name: "DV1", price: 100000, qty: 1, amt: 100000, cat: "DV" }], period: "06.08.2026", fileName: "bccs.xlsx", total: 100000, uploadedAt: ${pruneTs + 5000} };
        } else if (${JSON.stringify(kind)} === "shared") {
          d.sharedReports = { erp: { text: "erp line", fileName: "erp.xlsx", uploadedAt: ${pruneTs + 5000}, by: "QL" } };
        }
        cloudPendingDirtyKeys.add(${JSON.stringify(oldMk + "/day/6")});
      })()`);
      await sbMgrA.pushDirtyChangesToCloud(true);

      sbMgrB.$eval(`(() => {
        db[${JSON.stringify(oldMk)}].days["6"].vals.cuoc[1] = 100000;
        cloudPendingDirtyKeys.add(${JSON.stringify(oldMk + "/day/6")});
      })()`);
      await sbMgrB.pushDirtyChangesToCloud(true);

      const srv = JSON.parse(fb.getAt(`stores/HNI23/months/${oldMk}/days/6`).payload);
      const bLocal = sbMgrB.$eval(`db[${JSON.stringify(oldMk)}].days["6"]`);
      if (kind === "append" || kind === "locked_append") {
        assert.equal(srv.ckDvReport.items.length, 1, kind);
        assert.equal(srv.ckDvReport.total, 650000, kind);
        assert.equal(bLocal.ckDvReport.items.length, 1, kind);
        if (kind === "append") assert.equal(srv.vals.cuoc[1], 100000);
        else assert.equal(srv.locked, true);
      } else if (kind === "replace") {
        assert.equal(srv.ckDvReport.pruned, false);
        assert.equal(srv.ckDvReport.items.length, 1);
        assert.equal(srv.vals.cuoc[1], 100000);
      } else if (kind === "hd098") {
        assert.equal(srv.hd098.rows.length, 1);
        assert.equal(srv.vals.cuoc[1], 100000);
      } else if (kind === "shared") {
        assert.ok(srv.sharedReports && srv.sharedReports.erp);
        assert.equal(srv.vals.cuoc[1], 100000);
      }
    } finally {
      [sbMgrA, sbMgrB].forEach(s => {
        s.$eval(`detachCloudListeners(); cancelScheduledCloudPush(); fbDb = null; cloudUser = null; cloudServerRole = null; cloudPendingDirtyKeys.clear();`);
        s.__clearTimers();
      });
    }
  }

  // 2. C27 Bug 2 RTDB E2E: Staff/Manager post-prune [Gộp thêm] CK claim & twin #2->#1 + pre-prune claim preservation
  const mkNow = `${ty}-${String(tm).padStart(2, "0")}`;
  const sbMgr = createM5Sandbox(), sbStf = createM5Sandbox();
  try {
    [sbMgr, sbStf].forEach(s => {
      resetSandboxDayEnv(s, { year: ty, month: tm, day: 6 });
      s.saveCloudCfgToStorage({ apiKey: "AIzaSyValid123", databaseURL: "https://hni23-rtdb.asia-southeast1.firebasedatabase.app", storeId: "HNI23" });
    });
    const itA = mk("FT_PP1", "PP1", 200000), itB = mk("FT_PP2", "PP2", 300000);
    const t1 = mk("FT_TW", "SameTw", 100000), t2 = mk("FT_TW", "SameTw", 100000);
    const x1 = mk("FT_CV3", "TwinX", 150000), x2 = mk("FT_CV3", "TwinX", 150000);
    const xId = sbMgr.ckItemBaseId(x2);
    const baseD = sbMgr.createEmptyDay();
    baseD.ckDvReport = {
      total: 850000, count: 5, fileName: "old.xlsx + add.xlsx", uploadedAt: pruneTs + 2000,
      items: [itA, itB, t1, t2],
      pTx: sbMgr.serializeCkDvPTx([sbMgr.ckDvItemToken(x2)]),
      excludedItems: [{ ...x1, manualExcluded: true, reason: "pre", excludedAt: pruneTs - 2000 }],
      excludedTotal: 150000, pruned: true, repId: "r_pp"
    };
    const idMap = sbMgr.buildCkItemIdMap(baseD.ckDvReport.items);
    const idA = idMap.get(itA), idB = idMap.get(itB), tw1 = idMap.get(t1), tw2 = idMap.get(t2);
    baseD.ckClaims[4] = [xId, idA]; baseD.vals.ck_dv[4] = 350000;
    const baseClean = sbMgr.extractDayForCloud(baseD);

    const fb2 = makeMockFbDb({
      stores: {
        HNI23: {
          roles: { u_m: "manager", u_s: "staff" },
          staffSlots: { u_s: "4" },
          months: {
            [mkNow]: {
              days: { "6": { payload: JSON.stringify(baseClean), updatedAt: 1000, clientId: "INIT" } },
              dayPublic: { "6": { payload: JSON.stringify(sbMgr.extractDayPublicForCloud(baseClean)), updatedAt: 1000 } },
              daySlots: { "4": { "6": { payload: JSON.stringify(sbMgr.extractStaffSlotSlice(baseClean, 4)), updatedAt: 1000, slotMergedAt: 1000 } } }
            }
          }
        }
      }
    });
    sbMgr.__fb2 = fb2; sbStf.__fb2 = fb2;

    sbMgr.$eval(`(() => {
      fbDb = window.__fb2;
      cloudUser = { uid: "u_m", email: "ql@hni23.vn" };
      cloudServerRole = "manager"; cloudServerRoleChecked = true; cloudConnected = true;
      const d = ensureMonth().days[6];
      Object.assign(d, ${JSON.stringify(baseClean)});
      cloudLastSyncedMap[${JSON.stringify(mkNow + "/day/6")}] = ${JSON.stringify(JSON.stringify(baseClean))};
      d.ckClaims[4] = [${JSON.stringify(xId)}]; d.ckClaims[0] = [${JSON.stringify(idA)}];
      d.vals.ck_dv[4] = 150000; d.vals.ck_dv[0] = 200000;
      excludeCkDvItemFromDay(d, ${JSON.stringify(tw1)}, "bo_tw", "QL");
      cloudPendingDirtyKeys.add(${JSON.stringify(mkNow + "/day/6")});
    })()`);
    await sbMgr.pushDirtyChangesToCloud(true);

    sbStf.$eval(`(() => {
      fbDb = window.__fb2;
      cloudUser = { uid: "u_s", email: "nv@hni23.vn" };
      cloudServerRole = "staff"; cloudServerRoleChecked = true; cloudStaffPinnedSlot = 4; cloudConnected = true;
      const bD = ${JSON.stringify(baseClean)};
      cloudLastSyncedMap[${JSON.stringify(mkNow + "/day/6")}] = JSON.stringify(scrubDayForStaffRole(bD, 4));
      cloudLastSlotSyncedMap[${JSON.stringify(mkNow + "/dayStaff/6/4")}] = JSON.stringify(extractStaffSlotSlice(bD, 4));
      cloudRemoteDayPublicCache[${JSON.stringify(mkNow)}] = { "6": window.__fb2.getAt(${JSON.stringify(`stores/HNI23/months/${mkNow}/dayPublic/6`)}) };
      cloudRemoteDaySlotProjCache[${JSON.stringify(mkNow)}] = { "6": { "4": window.__fb2.getAt(${JSON.stringify(`stores/HNI23/months/${mkNow}/daySlots/4/6`)}) } };
      const d = ensureMonth().days[6];
      Object.assign(d, JSON.parse(JSON.stringify(scrubDayForStaffRole(bD, 4))));
      d.ckClaims[4] = [${JSON.stringify(xId)}, ${JSON.stringify(idA)}, ${JSON.stringify(idB)}, ${JSON.stringify(tw2)}];
      d.vals.ck_dv[4] = 750000;
      addStaffPendingSlot(${JSON.stringify(mkNow)}, 6, 4);
      cloudPendingDirtyKeys.add(${JSON.stringify(mkNow + "/day/6")});
    })()`);
    await sbStf.pushDirtyChangesToCloud(true);

    const stNode = JSON.parse(fb2.getAt(`stores/HNI23/months/${mkNow}/dayStaff/6/4`).payload);
    assert.deepEqual(stNode.ckClaims.sort(), [xId, idB, tw1].sort());
    assert.equal(stNode.vals.ck_dv, 550000);
    sbMgr.applyRemoteDayStaffGroup(mkNow, "6", { "4": fb2.getAt(`stores/HNI23/months/${mkNow}/dayStaff/6/4`) }, true);
    const mDay = sbMgr.$eval(`ensureMonth().days[6]`);
    assert.deepEqual(Array.from(mDay.ckClaims[4]).sort(), [xId, idB, tw1].sort());
    assert.equal(mDay.vals.ck_dv[4], 550000);
    assert.equal(mDay.vals.ck_dv[0], 200000);
  } finally {
    [sbMgr, sbStf].forEach(s => {
      s.$eval(`detachCloudListeners(); cancelScheduledCloudPush(); fbDb = null; cloudUser = null; cloudServerRole = null; cloudPendingDirtyKeys.clear();`);
      s.__clearTimers();
    });
  }
});

