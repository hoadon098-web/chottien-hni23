"use strict";
// V23.2: bộ dựng cảnh dùng chung cho các bài test phủ nghiệp vụ (m11, m12...): khung app đầy đủ của m5-sandbox
// + hộp hỏi/báo trả lời theo kịch bản, đăng nhập Cloud giả, IndexedDB giả, thư mục / file giả trên máy.
const { createM5Sandbox, resetSandboxDayEnv, getVnToday, makeMockFbDb } = require("./m5-sandbox.js");

const wait = (ms = 0) => new Promise((r) => setTimeout(r, ms));

function makeKit() {
  const sb = createM5Sandbox();
  /** Mọi thông báo đã hiện, theo thứ tự: ["alert" | "toast" | "confirm" | "prompt", nội dung]. */
  const shown = [];
  const answers = { confirm: [], prompt: [] };
  sb.uiAlert = async (msg) => { shown.push(["alert", String(msg)]); };
  sb.uiConfirm = async (msg) => { shown.push(["confirm", String(msg)]); return answers.confirm.length ? answers.confirm.shift() : true; };
  sb.uiPrompt = async (msg) => { shown.push(["prompt", String(msg)]); return answers.prompt.length ? answers.prompt.shift() : null; };
  sb.showQuickToast = (msg) => { shown.push(["toast", String(msg)]); };

  const $ = (id) => sb.document.getElementById(id);
  const kit = {
    sb, shown, answers, wait, $,
    ev: (code) => sb.$eval(code),
    /** Nội dung đã hiện có chứa chuỗi này không. */
    said: (part, kind) => shown.some(([k, m]) => (!kind || k === kind) && m.includes(part)),
    last: () => (shown.length ? shown[shown.length - 1][1] : ""),
    clearShown: () => { shown.length = 0; answers.confirm.length = 0; answers.prompt.length = 0; },
    text: (id) => { const el = $(id); return el ? String(el.innerHTML || el.textContent || "") : ""; },
    setVal: (id, v) => { const el = $(id); if (!el) throw new Error("Không có ô #" + id); el.value = String(v); return el; },
    /** Đặt biến trạng thái trong app. */
    set: (name, value) => { sb.__v = value; sb.$eval(`${name} = window.__v`); delete sb.__v; },
    reset(opts = {}) {
      kit.clearShown();
      for (const k of ["fbDb", "fbAuth"]) kit.set(k, null);
      sb.$eval(`cloudServerRoleChecked = false; cloudConnected = false; cloudPendingDirtyKeys.clear();`);
      const m = resetSandboxDayEnv(sb, { year: 2026, month: 12, day: 12, ...opts });
      sb.document.activeElement = null;
      return m;
    },
    /** Đăng nhập Cloud giả. role: region | manager | staff (kèm slot). */
    login(role, opts = {}) {
      const mock = opts.db || makeMockFbDb(opts.data || { stores: { HNI23: {} } }, opts.dbOpts || {});
      const user = { uid: opts.uid || `u-${role}`, email: opts.email || (role === "staff" ? "nv.phuong@hni23.vn" : "ql.toan@hni23.vn"), getIdToken: async () => "tok" };
      sb.saveCloudCfgToStorage({ apiKey: "AIzaSyValid123", databaseURL: "https://hni23-rtdb.asia-southeast1.firebasedatabase.app", storeId: "HNI23" });
      kit.set("fbDb", mock);
      kit.set("cloudUser", user);
      kit.set("fbAuth", { currentUser: user, signOut: async () => { kit.set("cloudUser", null); }, onAuthStateChanged: () => () => {} });
      sb.$eval(`cloudServerRole = ${JSON.stringify(role)}; cloudServerRoleChecked = true; cloudConnected = true;`);
      if (role === "staff") sb.$eval(`cloudStaffPinnedSlot = ${Number(opts.slot || 0)};`);
      return { mock, user };
    },
    /** Thay tạm các hàm / biến toàn cục rồi trả lại như cũ. */
    async stub(map, fn) {
      const saved = {};
      for (const k of Object.keys(map)) { saved[k] = [k in sb, sb[k]]; sb[k] = map[k]; }
      try { return await fn(); }
      finally { for (const k of Object.keys(saved)) { if (saved[k][0]) sb[k] = saved[k][1]; else delete sb[k]; } }
    },
    key: (type, init) => { const e = new sb.KeyboardEvent(type, init); sb.document.dispatchEvent(e); return e; },
    done: () => sb.__clearTimers()
  };
  kit.reset();
  return kit;
}

/** File trên máy (File System Access API) giả: giữ nội dung trong bộ nhớ. */
function fakeFile(name, text = "", opts = {}) {
  const h = {
    kind: "file", name, text, writes: 0,
    async getFile() { return { name, text: async () => h.text }; },
    async createWritable() {
      if (opts.failWrite) throw new Error("ổ đĩa chỉ đọc");
      return { write: async (s) => { h.text = String(s); h.writes++; }, close: async () => {} };
    },
    async queryPermission() { return opts.permission || "granted"; },
    async requestPermission() { return opts.requested || "granted"; }
  };
  return h;
}

/** Thư mục giả: files là { tên: nội dung }. */
function fakeDir(name, files = {}, opts = {}) {
  const map = new Map(Object.entries(files).map(([n, t]) => [n, fakeFile(n, t, opts)]));
  return {
    kind: "directory", name, files: map,
    async getFileHandle(n, o) {
      if (!map.has(n)) {
        if (!o || !o.create) throw Object.assign(new Error("không có file"), { name: "NotFoundError" });
        map.set(n, fakeFile(n, "", opts));
      }
      return map.get(n);
    },
    async queryPermission() { return opts.permission || "granted"; },
    async requestPermission() { return opts.requested || "granted"; }
  };
}

/** IndexedDB giả đủ dùng cho app: open / objectStoreNames / transaction / get / put / delete. */
function fakeIndexedDB() {
  const dbs = new Map();
  const later = (fn) => setTimeout(fn, 0);
  return {
    _dbs: dbs,
    open(name) {
      const req = {};
      later(() => {
        const fresh = !dbs.has(name);
        if (fresh) dbs.set(name, new Map());
        const stores = dbs.get(name);
        req.result = {
          objectStoreNames: { contains: (n) => stores.has(n) },
          createObjectStore: (n) => { stores.set(n, new Map()); return {}; },
          close() {},
          transaction(n) {
            const tx = {};
            const run = (fn) => { const r = {}; later(() => { r.result = fn(stores.get(n)); if (r.onsuccess) r.onsuccess(); later(() => { if (tx.oncomplete) tx.oncomplete(); }); }); return r; };
            tx.objectStore = () => ({
              get: (k) => run((s) => s.get(k)),
              put: (v, k) => run((s) => { s.set(k, v); }),
              delete: (k) => run((s) => { s.delete(k); }),
              getAllKeys: () => run((s) => Array.from(s.keys()))
            });
            return tx;
          }
        };
        if (fresh && req.onupgradeneeded) req.onupgradeneeded();
        if (req.onsuccess) req.onsuccess();
      });
      return req;
    }
  };
}

module.exports = { makeKit, fakeFile, fakeDir, fakeIndexedDB, getVnToday, makeMockFbDb, wait };
