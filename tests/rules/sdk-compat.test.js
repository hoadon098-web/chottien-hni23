"use strict";

// Kiểm tra Firebase JS SDK (bản compat, đúng số phiên bản app nạp từ gstatic: FIREBASE_SDK_VER trong
// src/js/modules/pure/app-keys.js) vẫn chạy được mọi API mà app dùng, trên Auth + Database Emulator THẬT với Rules thật.
// Bộ E2E dùng Firebase giả nên không phát hiện được thay đổi hành vi khi nâng phiên bản SDK.

const { describe, it, before, after } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const ROOT = path.resolve(__dirname, "../..");
const RULES = fs.readFileSync(path.join(ROOT, "src/firebase.rules.json"), "utf8");
const appSrc = fs.readFileSync(path.join(ROOT, "src/js/modules/pure/app-keys.js"), "utf8");
const APP_SDK_VER = (appSrc.match(/const FIREBASE_SDK_VER\s*=\s*"([^"]+)"/) || [])[1];

const firebase = require("firebase-web-sdk/compat/app").default || require("firebase-web-sdk/compat/app");
require("firebase-web-sdk/compat/auth");
require("firebase-web-sdk/compat/database");

const DB_HOST = process.env.FIREBASE_DATABASE_EMULATOR_HOST || "127.0.0.1:9000";
const AUTH_HOST = process.env.FIREBASE_AUTH_EMULATOR_HOST || "127.0.0.1:9099";
const PROJECT = "demo-hni23";
const NS = "demo-hni23-sdk";
const S = "stores/hni23";
const MK = "2026-12";
// V19.0: NV chỉ ghi được ngày HÔM NAY trước 23h giờ Việt Nam -> nhánh dayStaff lấy ngày thật.
const VN_NOW = new Date(Date.now() + 7 * 3600000);
// Chạy lúc 23h–24h VN thì Rules chặn NV -> bài transaction dùng TK Quản lý (vẫn thử đúng SDK).
const STAFF_CAN_WRITE_TODAY = VN_NOW.getUTCHours() < 23;
const TMK = `${VN_NOW.getUTCFullYear()}-${String(VN_NOW.getUTCMonth() + 1).padStart(2, "0")}`;
const TDK = String(VN_NOW.getUTCDate());

let app;
let auth;
let db;
const users = {};

async function rest(method, url, body) {
  const res = await fetch(url, {
    method,
    headers: { "Content-Type": "application/json", Authorization: "Bearer owner" },
    body: body === undefined ? undefined : (typeof body === "string" ? body : JSON.stringify(body))
  });
  const txt = await res.text();
  if (!res.ok) throw new Error(`${method} ${url} -> ${res.status} ${txt}`);
  return txt ? JSON.parse(txt) : null;
}

async function signIn(email, pw) {
  await auth.signOut();
  const cred = await auth.signInWithEmailAndPassword(email, pw);
  return cred.user;
}

before(async () => {
  // Rules thật cho namespace riêng của bộ test này + xóa dữ liệu cũ.
  await rest("PUT", `http://${DB_HOST}/.settings/rules.json?ns=${NS}`, RULES);
  await rest("DELETE", `http://${DB_HOST}/.json?ns=${NS}`);
  await fetch(`http://${AUTH_HOST}/emulator/v1/projects/${PROJECT}/accounts`, { method: "DELETE" });

  app = firebase.initializeApp({
    apiKey: "demo-key",
    projectId: PROJECT,
    databaseURL: `http://${DB_HOST}?ns=${NS}`
  }, "sdk-compat-test");
  auth = app.auth();
  auth.useEmulator(`http://${AUTH_HOST}`, { disableWarnings: true });
  db = app.database();

  for (const [k, email] of [["mgr", "ql@hni23.local"], ["staff", "nv@hni23.local"]]) {
    const cred = await auth.createUserWithEmailAndPassword(email, "MatKhau123");
    users[k] = { uid: cred.user.uid, email };
  }
  await auth.signOut();
  await rest("PUT", `http://${DB_HOST}/${S}/roles.json?ns=${NS}`, { [users.mgr.uid]: "manager", [users.staff.uid]: "staff" });
  // V16.0: Rules chỉ cho TK Nhân viên ĐÃ gắn cột ghi nhánh dayStaff
  await rest("PUT", `http://${DB_HOST}/${S}/staffSlots.json?ns=${NS}`, { [users.staff.uid]: "0" });
});

after(async () => {
  try { db.goOffline(); } catch {}
  try { await auth.signOut(); } catch {}
  try { await app.delete(); } catch {}
});

describe(`Firebase JS SDK compat ${APP_SDK_VER} trên Emulator`, () => {
  it("bộ test dùng đúng phiên bản SDK mà app nạp (FIREBASE_SDK_VER)", () => {
    assert.ok(APP_SDK_VER, "không đọc được FIREBASE_SDK_VER");
    // V21.0: so số phiên bản của gói npm (firebase@13.5.1 vẫn báo SDK_VERSION "13.5.0" do @firebase/app không đổi trong bản vá),
    // còn SDK_VERSION chỉ cần cùng số lớn.số phụ.
    const pkgVer = JSON.parse(fs.readFileSync(path.join(__dirname, "node_modules", "firebase-web-sdk", "package.json"), "utf8")).version;
    assert.equal(pkgVer, APP_SDK_VER, "Hãy cập nhật alias firebase-web-sdk trong tests/rules/package.json cho khớp FIREBASE_SDK_VER");
    assert.equal(String(firebase.SDK_VERSION).split(".").slice(0, 2).join("."), APP_SDK_VER.split(".").slice(0, 2).join("."));
  });

  it("Auth: setPersistence, signIn, getIdToken/getIdTokenResult, reauthenticate + updatePassword, onAuthStateChanged", async () => {
    await auth.setPersistence(firebase.auth.Auth.Persistence.NONE);
    assert.equal(typeof firebase.auth.Auth.Persistence.SESSION, "string");
    const seen = [];
    const unsub = auth.onAuthStateChanged(u => seen.push(u ? u.email : null));
    const u = await signIn(users.staff.email, "MatKhau123");
    assert.equal(u.uid, users.staff.uid);
    const tok = await u.getIdToken(true);
    assert.ok(tok && tok.split(".").length === 3);
    const res = await u.getIdTokenResult();
    assert.ok(Date.parse(res.authTime) > 0);
    const cred = firebase.auth.EmailAuthProvider.credential(users.staff.email, "MatKhau123");
    await u.reauthenticateWithCredential(cred);
    await u.updatePassword("MatKhauMoi456");
    await signIn(users.staff.email, "MatKhauMoi456");
    await auth.currentUser.updatePassword("MatKhau123"); // trả lại mật khẩu cho các test sau
    unsub();
    assert.ok(seen.includes(users.staff.email));
  });

  it("Database: set với ServerValue.TIMESTAMP, update nhiều nhánh, once, orderByKey/startAt/limitToLast", async () => {
    await signIn(users.mgr.email, "MatKhau123");
    const TS = firebase.database.ServerValue.TIMESTAMP;
    await db.ref(`${S}/months/${MK}/days/6`).set({
      payload: JSON.stringify({ vals: {} }), updatedAt: TS, updatedBy: users.mgr.email, clientId: "c1", locked: false
    });
    const snap = await db.ref(`${S}/months/${MK}/days/6`).once("value");
    assert.ok(Number(snap.val().updatedAt) > 1600000000000, "ServerValue.TIMESTAMP đã được máy chủ thay bằng số");

    const up = {};
    for (const d of ["1", "2", "3"]) {
      up[`months/${MK}/days/${d}`] = { payload: "{}", updatedAt: TS, updatedBy: users.mgr.email, clientId: "c1", locked: false };
    }
    await db.ref(S).update(up);
    const q = await db.ref(`${S}/months/${MK}/days`).orderByKey().startAt("2").limitToLast(2).once("value");
    assert.deepEqual(Object.keys(q.val() || {}).sort(), ["3", "6"]);
  });

  it("Database: transaction() và on/off child_added", async () => {
    const writer = STAFF_CAN_WRITE_TODAY ? users.staff : users.mgr;
    await signIn(writer.email, "MatKhau123");
    const p = `${S}/months/${TMK}/dayStaff/${TDK}/0`;
    const node = { payload: JSON.stringify({ slot: 0 }), updatedAt: Date.now(), updatedBy: writer.email, clientId: "c2" };
    const tx = await db.ref(p).transaction(cur => (cur ? undefined : node));
    assert.equal(tx.committed, true);
    const tx2 = await db.ref(p).transaction(cur => {
      if (!cur) return node; // lượt đầu SDK có thể gọi với null trước khi có dữ liệu cục bộ
      return undefined; // đã có -> hủy
    });
    assert.equal(tx2.committed, false);

    await signIn(users.mgr.email, "MatKhau123");
    const added = [];
    const ref = db.ref(`${S}/months/${TMK}/dayStaff/${TDK}`);
    await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error("không nhận được child_added")), 5000);
      ref.on("child_added", sn => {
        added.push(sn.key);
        clearTimeout(timer);
        resolve();
      }, reject);
    });
    ref.off();
    assert.deepEqual(added, ["0"]);
  });

  it("Database: Rules thật vẫn chặn Nhân viên ghi nhánh của Quản lý (lỗi PERMISSION_DENIED)", async () => {
    await signIn(users.staff.email, "MatKhau123");
    await assert.rejects(
      db.ref(`${S}/months/${MK}/days/7`).set({ payload: "{}", updatedAt: Date.now(), updatedBy: users.staff.email, clientId: "x", locked: false }),
      err => /permission_denied/i.test(String(err && (err.code || err.message)))
    );
  });

  it("Database: onDisconnect().update/cancel, .info/connected và .info/serverTimeOffset", async () => {
    await signIn(users.staff.email, "MatKhau123");
    const devRef = db.ref(`${S}/devices/dev_sdk_test`);
    await devRef.set({ by: users.staff.email, at: firebase.database.ServerValue.TIMESTAMP });
    await devRef.onDisconnect().update({ by: users.staff.email, at: firebase.database.ServerValue.TIMESTAMP });
    await devRef.onDisconnect().cancel();
    const conn = await db.ref(".info/connected").once("value");
    assert.equal(typeof conn.val(), "boolean");
    const off = await db.ref(".info/serverTimeOffset").once("value");
    assert.equal(typeof off.val(), "number");
  });
});
