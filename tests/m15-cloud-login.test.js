"use strict";
// V23.2: file cấu hình đăng nhập nhanh, đăng nhập ở cửa sổ Cloud và ở màn hình khóa, đăng xuất an toàn.
// @seams initFirebaseInstance, applySafeFirebasePersistence, signInWithLoginId, onCloudAuthenticated, attachCloudAuthStateListener, signInFirebaseCloud, submitCloudGateLogin, initCloudSyncOnBoot, isStaffProtected, isRegionManager, emitSignal, shouldRequireCloudLoginGate, attachCloudRealtimeListeners, unlockCloudLoginGateSmooth, getStaffAuthConfig, hasFullManagerPrivilege, isPinnedPersonalStaffAccount, loadPersistedCloudBaseMap, onReadyNow
const test = require("node:test");
const assert = require("node:assert/strict");
const { makeKit } = require("./helpers/app-kit.js");

const kit = makeKit();
const { sb, ev, $, wait } = kit;
test.after(() => kit.done());
const FB = { apiKey: "AIzaSyValid123", databaseURL: "https://hni23-rtdb.asia-southeast1.firebasedatabase.app", projectId: "hni23" };
const FB2 = { apiKey: "AIzaSyOther999", databaseURL: "https://khac-rtdb.asia-southeast1.firebasedatabase.app", projectId: "khac" };
test.beforeEach(() => {
  kit.reset(); kit.set("cloudUser", null); sb.localStorage.removeItem(ev("CLOUD_CFG_STORAGE_KEY"));
  ev(`cloudServerRole = null; cloudReadDenied = false; cloudAccountLocked = false; cloudManualSignInInProgress = false; isCloudGateUnlocking = false; resetPwFail("cloud_pin");`);
  for (const id of ["cloudLoginEmail", "cloudLoginPassword", "gateCloudEmail", "gateCloudPassword", "cloudConfigInput", "cloudDbUrlOverride", "cloudStoreIdInput"]) $(id).value = "";
  $("gateCloudPassword").select = () => {};
});
const file = (over) => JSON.stringify({ __hni23_cloud_profile: true, storeId: "HNI23", firebaseConfig: FB, login: { email: "nv@hni23.vn", password: "matkhau99" }, ...over });
const gateErr = () => $("gateCloudErr").textContent;
const msg = () => $("cloudModalMsg") ? $("cloudModalMsg").textContent : kit.text("cloudSyncMsg");
const lastDownload = () => sb.document._clickedElements[sb.document._clickedElements.length - 1];

test("File cấu hình: file trống / file mẫu / file sao lưu bị từ chối kèm lý do ở đúng màn hình", async () => {
  assert.equal(await sb.applyCloudProfileFromText("", "a.json", "gate"), false); assert.match(gateErr(), /đang trống/);
  assert.equal(await sb.applyCloudProfileFromText('{"a":1}', "a.json", "modal"), false); assert.ok(kit.said("Không tìm thấy cấu hình Firebase"));
  assert.match(sb.parseCloudProfileText(JSON.stringify({ __hni23_snapshot: true, db: {} })).error, /SAO LƯU DỮ LIỆU/);
  const tplLogin = sb.parseCloudProfileText(file({ login: { email: "a@b.vn", password: "mat_khau_firebase_cua_ban" } }));
  assert.equal(tplLogin.password, "", "mật khẩu mẫu chưa điền thì coi như trống");
  sb.document._clickedElements.length = 0; sb.downloadCloudProfileTemplate(); assert.equal(lastDownload().download, "Mau_Cau_Hinh_Cloud_HNI23.json");
  const txt = sb.parseCloudProfileText(`apiKey: "AIzaSyValid123"\ndatabaseURL: "${FB.databaseURL}"\nemail: a@b.vn\npassword: "x1y2"\nstoreId: "HNI24"`);
  assert.deepEqual([txt.email, txt.password, txt.storeId], ["a@b.vn", "x1y2", "HNI24"]);
});

test("File cấu hình ở màn hình đăng nhập: đủ email + mật khẩu thì tự đăng nhập, thiếu thì chỉ điền sẵn", async () => {
  let logins = 0;
  await kit.stub({ submitCloudGateLogin: async () => { logins++; } }, async () => {
    assert.equal(await sb.applyCloudProfileFromText(file(), "x.json", "gate"), true); assert.equal(logins, 1); assert.equal($("gateCloudPassword").value, "matkhau99");
    await sb.applyCloudProfileFromText(file({ login: { email: "b@hni23.vn" }, managerEmails: ["QL@hni23.vn", "sai"] }), "x.json", "gate"); assert.match(gateErr(), /Nhập mật khẩu rồi bấm/);
    await sb.applyCloudProfileFromText(file({ login: {} }), "x.json", "gate"); assert.match(gateErr(), /Nhập Email & Mật khẩu/);
    // Khác dự án Firebase: chỉ Admin được đổi, và phải hỏi
    await sb.applyCloudProfileFromText(file({ firebaseConfig: FB2 }), "x.json", "gate");
    assert.ok(kit.said("Chỉ Admin được đổi kết nối Firebase")); assert.equal(sb.getSavedCloudConfig().apiKey, FB.apiKey);
    await kit.stub({ isRegionManager: () => true }, async () => {
      kit.answers.confirm.push(false); await sb.applyCloudProfileFromText(file({ firebaseConfig: FB2 }), "x.json", "gate"); assert.equal(sb.getSavedCloudConfig().apiKey, FB.apiKey);
      await sb.applyCloudProfileFromText(file({ firebaseConfig: FB2 }), "x.json", "gate"); assert.equal(sb.getSavedCloudConfig().apiKey, FB2.apiKey);
    });
  });
});

test("File cấu hình trong cửa sổ Cloud: đang đăng nhập tài khoản khác thì đăng xuất trước; NV không được nạp đè", async () => {
  let logins = 0;
  await kit.stub({ signInFirebaseCloud: async () => { logins++; }, emitSignal: async () => true, shouldRequireCloudLoginGate: () => false }, async () => {
    sb.document.body.classList.remove("cloud-gate-locked");
    kit.login("region");
    // V27.3: còn số chưa gửi mà chọn "Ở lại" thì không đổi tài khoản
    ev(`cloudPendingDirtyKeys.add("2026-12/day/12")`); kit.answers.confirm.push(false);
    assert.equal(await sb.applyCloudProfileFromText(file(), "x.json", "modal"), false); assert.ok(ev("cloudUser")); assert.equal(logins, 0);
    ev(`cloudPendingDirtyKeys.clear()`);
    await sb.applyCloudProfileFromText(file(), "x.json", "modal"); assert.equal(logins, 1); assert.equal(ev("cloudUser"), null);
    assert.match($("cloudProfileDzTitle").textContent, /x\.json/);
    await sb.applyCloudProfileFromText(file({ login: { email: "b@hni23.vn" } }), "x.json"); await sb.applyCloudProfileFromText(file({ login: {} }), "x.json"); assert.equal(logins, 1);
    kit.login("staff"); assert.equal(await sb.applyCloudProfileFromText(file(), "x.json", "modal"), false);
    kit.login("manager");
    await kit.stub({ isStaffProtected: () => true }, async () => { ev("cloudSetupUnlocked = false"); assert.equal(await sb.applyCloudProfileFromText(file(), "x.json", "modal"), false); });
    assert.ok(kit.said("Hãy mở khóa tab"));
  });
});

test("File cấu hình có mã PIN: đúng PIN mới giải ra mật khẩu, sai 5 lần thì khóa tạm", async () => {
  const enc = await sb.encryptCloudSecretWithPinV2("matkhau99", "12345678");
  const locked = file({ login: { email: "nv@hni23.vn", pinProtected: true, ...enc } });
  let logins = 0;
  await kit.stub({ submitCloudGateLogin: async () => { logins++; }, signInFirebaseCloud: async () => { logins++; } }, async () => {
    kit.answers.prompt.push(null); assert.equal(await sb.applyCloudProfileFromText(locked, "x.json", "gate"), false);
    kit.answers.prompt.push(" 12345678 "); await sb.applyCloudProfileFromText(locked, "x.json", "gate"); assert.equal($("gateCloudPassword").value, "matkhau99"); assert.equal(logins, 1);
    kit.answers.prompt.push("sai"); await sb.applyCloudProfileFromText(locked, "x.json", "gate"); assert.match(gateErr(), /Không giải mã được/);
    kit.answers.prompt.push("sai"); assert.equal(await sb.applyCloudProfileFromText(locked, "x.json", "modal"), false);
    ev(`resetPwFail("cloud_pin")`);
    // File đời cũ (có mã kiểm tra PIN)
    const salt = "abc", pin = "9999";
    const key = sb.sha256Hex("HNI23_CPIN::" + salt + "::" + pin) + sb.sha256Hex("HNI23_CPIN2::" + pin + "::" + salt);
    const passwordEnc = Buffer.from([...Buffer.from("cũ123")].map((b, i) => b ^ parseInt(key.substr((i * 2) % key.length, 2), 16))).toString("base64");
    const old = file({ login: { email: "nv@hni23.vn", pinProtected: true, passwordEnc, pinSalt: salt, pinCheck: sb.sha256Hex("HNI23_PIN_OK::" + salt + "::" + pin).slice(0, 16) } });
    kit.answers.prompt.push(pin); await sb.applyCloudProfileFromText(old, "x.json", "gate"); assert.equal($("gateCloudPassword").value, "cũ123");
    kit.answers.prompt.push("1"); await sb.applyCloudProfileFromText(old, "x.json", "modal");
    for (let i = 0; i < 4; i++) { kit.answers.prompt.push("1"); await sb.applyCloudProfileFromText(old, "x.json", "gate"); }
    assert.match(gateErr(), /tạm khóa trong 30 giây/);
    kit.answers.prompt.push(pin); await sb.applyCloudProfileFromText(old, "x.json", "gate"); assert.match(gateErr(), /vui lòng đợi/);
    kit.answers.prompt.push(pin); assert.equal(await sb.applyCloudProfileFromText(old, "x.json", "modal"), false);
  });
});

test("Chọn / thả file cấu hình: đọc được thì nạp, đọc lỗi thì báo", async () => {
  await kit.stub({ submitCloudGateLogin: async () => {} }, async () => {
    const target = { files: [{ name: "a.json", text: async () => file({ login: { email: "c@hni23.vn" } }) }], value: "C:/a.json" };
    sb.handleCloudProfileFileInput({ target }, "gate"); await wait(10); assert.equal($("gateCloudEmail").value, "c@hni23.vn"); assert.equal(target.value, "");
    sb.handleCloudProfileFileInput({ target: { files: [], value: "" } }, "gate");
    const bad = { name: "b", text: async () => { throw new Error("hỏng"); } };
    sb.processCloudProfileFileObject(null); sb.processCloudProfileFileObject(bad, "gate"); sb.processCloudProfileFileObject(bad, "modal"); await wait(10);
    assert.match(gateErr(), /Không đọc được file cấu hình/);
  });
});

test("Lưu và xóa cấu hình Firebase: thiếu trường thì chỉ rõ, chỉ Admin được đổi", async () => {
  await kit.stub({ initCloudSyncOnBoot: async () => {} }, async () => {
    sb.saveFirebaseConfigFromUI(); assert.ok(kit.said("Chưa thấy trường [apiKey]"));
    $("cloudConfigInput").value = `{ apiKey: "AIzaSyValid123" }`; sb.saveFirebaseConfigFromUI(); assert.ok(kit.said("Thiếu hoặc sai định dạng [Database URL]"));
    $("cloudConfigInput").value = `const firebaseConfig = { apiKey: "AIzaSyValid123", databaseURL: "${FB.databaseURL}" }`; sb.saveFirebaseConfigFromUI(); await wait(5);
    assert.equal(sb.getSavedCloudConfig().databaseURL, FB.databaseURL);
    sb.saveFirebaseConfigFromUI(); assert.ok(kit.said("Chỉ tài khoản ADMIN mới được"));
    kit.login("region"); kit.answers.confirm.push(false); sb.clearFirebaseConfig(); await wait(5); assert.ok(sb.getSavedCloudConfig());
    sb.clearFirebaseConfig(); await wait(5); assert.equal(sb.getSavedCloudConfig(), null); assert.equal(ev("cloudUser"), null);
  });
});

test("Xuất file cấu hình: không bao giờ ghi mật khẩu trần; PIN ngắn hoặc bỏ trống thì không kèm mật khẩu", async () => {
  kit.login("region");
  const blobs = []; const real = sb.URL.createObjectURL; sb.URL.createObjectURL = (b) => { blobs.push(b); return real.call(sb.URL, b); };
  const run = async (...prompts) => { kit.answers.prompt.push(...prompts); blobs.length = 0; sb.exportCloudProfileFile(); for (let i = 0; i < 100 && kit.answers.prompt.length; i++) await wait(5); for (let i = 0; i < 100 && !blobs.length; i++) await wait(10); return blobs.length ? JSON.parse(await blobs[0].text()) : null; };
  try {
    const a = await run("matkhau99", "87654321");
    assert.equal(JSON.stringify(a).includes("matkhau99"), false); assert.equal(a.login.pinProtected, true); assert.equal(await sb.decryptCloudSecretWithPinV2(a.login, "87654321"), "matkhau99");
    const b = await run("matkhau99", "123"); assert.equal(b.login.passwordEnc, undefined); assert.ok(kit.said("Mã PIN quá ngắn"));
    const c = await run("matkhau99", ""); assert.deepEqual(Object.keys(c.login), ["email"]);
    kit.set("cloudUser", null);
    await sb.exportCloudProfileFileVerified(FB); // không có email: bấm Hủy
    kit.answers.prompt.push("x@hni23.vn", null); await sb.exportCloudProfileFileVerified(FB);
    kit.answers.prompt.push("x@hni23.vn", "pw", null); await sb.exportCloudProfileFileVerified(FB);
    await kit.stub({ isRegionManager: () => true }, async () => {
      sb.localStorage.removeItem(ev("CLOUD_CFG_STORAGE_KEY")); sb.exportCloudProfileFile(); assert.ok(kit.said("Chưa có cấu hình Firebase (apiKey"));
    });
  } finally { sb.URL.createObjectURL = real; }
});

test("Mật khẩu Nhân sự bảo vệ thao tác Cloud: quản lý đã mở khóa thì khỏi hỏi, NV thì bị chặn", async () => {
  let ok = 0;
  kit.login("staff"); sb.requireStaffPwForCloud("Xem", () => ok++); sb.requireStaffPwForCloud("Xem", () => ok++, { managerAccountOnly: true }); assert.equal(ok, 0);
  kit.login("manager");
  await kit.stub({ getStaffAuthConfig: () => ({ hash: "x", hint: "ngày sinh" }), hasFullManagerPrivilege: () => true }, async () => {
    sb.requireStaffPwForCloud("Xem", () => ok++); assert.equal(ok, 1);
    sb.requireStaffPwForCloud("Xem", () => ok++, { alwaysPrompt: true }); assert.equal(ok, 1); assert.ok($("cloudActionPwModal").classList.contains("open")); assert.match($("cloudActionPwHint").textContent, /ngày sinh/); sb.closeCloudActionPwModal();
  });
});

const AUTH = (over = {}) => {
  const user = { uid: "u1", email: "nv@hni23.vn", getIdToken: async () => "t" };
  kit.set("fbAuth", { currentUser: null, signOut: async () => { AUTH.outs++; }, onAuthStateChanged: () => () => {} });
  return { initFirebaseInstance: async () => {}, applySafeFirebasePersistence: async () => {}, attachCloudAuthStateListener: () => {}, signInWithLoginId: async () => ({ user }), unlockCloudLoginGateSmooth: () => { AUTH.unlocked++; }, attachCloudRealtimeListeners: () => { AUTH.attached++; }, onCloudAuthenticated: async () => ({ ok: true }), ...over };
};
Object.assign(AUTH, { outs: 0, unlocked: 0, attached: 0 });

test("Đăng nhập trong cửa sổ Cloud: thiếu cấu hình, thiếu mật khẩu, sai mật khẩu, không xác minh được quyền, thành công", async () => {
  const err = () => kit.text("cloudModalMsg") || kit.text("cloudSyncErr");
  await sb.signInFirebaseCloud();
  sb.saveCloudCfgToStorage(FB); await sb.signInFirebaseCloud();
  const fill = () => { $("cloudLoginEmail").value = "nv@hni23.vn"; $("cloudLoginPassword").value = "matkhau99"; };
  fill(); await kit.stub(AUTH({ signInWithLoginId: async () => { throw Object.assign(new Error("x"), { code: "auth/wrong-password" }); } }), () => sb.signInFirebaseCloud());
  assert.equal(ev("cloudUser"), null); assert.equal($("btnCloudSignIn").disabled, false); void err;
  fill(); await kit.stub(AUTH({ onCloudAuthenticated: async () => ({ ok: false, error: "mạng" }) }), () => sb.signInFirebaseCloud());
  assert.equal(ev("cloudUser"), null, "chưa rõ quyền thì không giữ đăng nhập"); assert.equal(AUTH.outs, 1);
  fill(); await kit.stub(AUTH({ onCloudAuthenticated: async () => { ev(`cloudServerRole = "staff"; cloudServerRoleChecked = true;`); return { ok: true }; } }), () => sb.signInFirebaseCloud());
  assert.equal(ev("cloudUser").uid, "u1"); assert.equal($("cloudLoginPassword").value, "", "xóa mật khẩu khỏi ô sau khi vào");
});

test("Đăng nhập ở màn hình khóa: từng kết quả của máy chủ cho ra đúng thông báo", async () => {
  await sb.submitCloudGateLogin(); assert.match(gateErr(), /Chưa có cấu hình/);
  sb.saveCloudCfgToStorage(FB); await sb.submitCloudGateLogin(); assert.match(gateErr(), /nhập đủ/);
  const go = async (over) => { kit.set("cloudUser", null); ev("cloudReadDenied = false; cloudAccountLocked = false;"); $("gateCloudEmail").value = "nv@hni23.vn"; $("gateCloudPassword").value = "matkhau99"; await kit.stub(AUTH(over), () => sb.submitCloudGateLogin()); return gateErr(); };
  assert.match(await go({ signInWithLoginId: async () => { throw Object.assign(new Error("x"), { code: "auth/wrong-password" }); } }), /✖/);
  assert.match(await go({ onCloudAuthenticated: async () => { throw new Error("TIMEOUT_SYNC"); } }), /phản hồi chậm/);
  assert.match(await go({ onCloudAuthenticated: async () => { throw new Error("PERMISSION_DENIED"); } }), /chưa được Admin cấp quyền.*u1/);
  assert.match(await go({ onCloudAuthenticated: async () => ({ ok: false, locked: true }) }), /TẠM KHÓA/);
  assert.match(await go({ onCloudAuthenticated: async () => ({ ok: false }) }), /Không thể xác minh quyền/);
  assert.equal(AUTH.unlocked, 0, "các trường hợp trên đều không mở màn hình");
  assert.equal(await go({ onCloudAuthenticated: async () => { ev(`cloudServerRole = "manager"; cloudServerRoleChecked = true;`); throw new Error("chậm"); } }), "");
  assert.equal(AUTH.unlocked, 1); assert.equal(AUTH.attached, 1); assert.ok(kit.said("đang tiếp tục đồng bộ nền"));
  assert.equal(await go({ onCloudAuthenticated: (_f, o) => { o.onReady(); return new Promise(() => {}); } }), ""); assert.equal(AUTH.unlocked, 2);
});

test("Đăng xuất: còn số chưa gửi thì hỏi lại; thoát chế độ xem thử / làm thay; dọn sạch dữ liệu máy dùng chung", async () => {
  kit.login("manager");
  await kit.stub({ emitSignal: async () => true }, async () => {
    ev(`cloudPendingDirtyKeys.add("2026-12/day/12")`); kit.answers.confirm.push(false);
    assert.equal(await sb.signOutFirebaseCloud("", { silent: true }), false); assert.ok(ev("cloudUser"));
    assert.equal(await sb.signOutFirebaseCloud("", { silent: true, abortIfUnsynced: true }), false); assert.ok(kit.said("giữ phiên để tự gửi nốt"));
    ev(`cloudPendingDirtyKeys.clear(); managerPreviewStaffMode = true; previewSavedRealDbJson = JSON.stringify({ "2026-12": db["2026-12"] }); previewSavedUndoStack = [1]; previewSavedRedoStack = []; managerActAsStaffSlot = 2;`);
    await kit.stub({ shouldRequireCloudLoginGate: () => false }, async () => assert.equal(await sb.signOutFirebaseCloud("", { silent: true }), true));
    assert.equal(ev("managerPreviewStaffMode"), false); assert.equal(ev("managerActAsStaffSlot"), -1); assert.equal(ev("undoHistoryStack.length"), 1); assert.equal(ev("cloudUser"), null);
    ev("undoHistoryStack = []"); kit.login("staff");
    sb.localStorage.setItem("hni_todo_seen_1", "1");
    await kit.stub({ shouldRequireCloudLoginGate: () => true, isPinnedPersonalStaffAccount: () => true }, async () => { $("gateCloudEmail").value = "nv@hni23.vn"; assert.equal(await sb.autoSignOutPersonalStaffAfterPrint("Phương"), true); });
    assert.equal(sb.localStorage.getItem("hni_todo_seen_1"), null); assert.equal(ev("Object.keys(db).length"), 0); assert.equal($("gateCloudEmail").value, ""); assert.ok(kit.said("Phương đã chốt tiền"));
    assert.equal(await sb.autoSignOutPersonalStaffAfterPrint("x"), false);
  });
});

test("Nhớ tài khoản đã xác minh trên máy: chỉ nhận đúng cửa hàng; mở khóa xong thì hiện bảng", async () => {
  const K = ev("CLOUD_VERIFIED_UID_KEY"), put = (v) => sb.localStorage.setItem(K, v);
  put("u9"); assert.equal(sb.getStoredCloudVerifiedEntry("HNI23").uid, "u9");
  put(JSON.stringify({ uid: "u9", storeId: "HNI24" })); assert.equal(sb.getStoredCloudVerifiedEntry("HNI23"), null);
  put("{hỏng"); assert.equal(sb.getStoredCloudVerifiedEntry("HNI23"), null);
  sb.document.body.classList.remove("cloud-gate-locked"); sb.unlockCloudLoginGateSmooth(true);
  sb.showCloudLoginGate(false, "Hết phiên"); assert.equal(gateErr(), "Hết phiên"); assert.ok(sb.document.body.classList.contains("cloud-gate-locked"));
  sb.unlockCloudLoginGateSmooth(true); await wait(200); assert.equal(sb.document.body.classList.contains("cloud-gate-locked"), false);
  sb.dismissCloudVersionBanner();
});
