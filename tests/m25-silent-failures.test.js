"use strict";
// V23.4: lỗi trước đây im lặng — bản chiếu cho Nhân viên ghi hỏng thì tự gửi lại; lưu vào máy hỏng thì tự cứu hoặc báo đỏ.
const test = require("node:test");
const assert = require("node:assert/strict");
const { makeKit, fakeIndexedDB } = require("./helpers/app-kit.js");

const kit = makeKit();
const { sb, ev, wait } = kit;
test.after(() => kit.done());
test.beforeEach(() => { kit.reset(); sb.localStorage.removeItem(ev("PROJ_RETRY_KEY")); });

const MK = "2026-12", BASE = `stores/HNI23/months/${MK}`;
const cloudDay = (erp) => { const d = ev("createEmptyDay()"); d.vals.erp[0] = erp; return { payload: JSON.stringify(sb.extractDayForCloud(d)), updatedAt: 1 }; };
const pubErp = (db) => JSON.parse(db.getAt(`${BASE}/daySlots/0/12/payload`)).vals;
const queue = () => JSON.parse(sb.localStorage.getItem(ev("PROJ_RETRY_KEY")) || "{}");
/** Quản lý đăng nhập; `gate.fail` = true thì mọi lượt ghi bản chiếu bị lỗi. */
function manager(cloudErp = 5000) {
  const gate = { fail: false };
  const db = kit.login("manager", {
    data: { stores: { HNI23: { months: { [MK]: { days: { 12: cloudDay(cloudErp) } } } } } },
    dbOpts: { onWrite: async (t, p) => { if (gate.fail && t === "update" && p === "stores/HNI23") throw new Error("mạng lỗi"); } }
  }).mock;
  ev("cloudProjWriteCache.clear();");
  return { db, gate };
}
const localDay = (erp) => { const d = ev("createEmptyDay()"); d.vals.erp[0] = erp; return d; };

test("Ghi bản cho Nhân viên hỏng thì ngày đó nằm trong hàng chờ; gửi lại lấy số mới nhất trên Cloud rồi xóa khỏi hàng chờ", async () => {
  const { db, gate } = manager(9000);
  gate.fail = true;
  assert.equal(await sb.syncStaffProjectionsForMonthDays("HNI23", MK, null, { 12: localDay(5000) }), false);
  assert.deepEqual(Object.keys(queue().HNI23), [`${MK}/12`]);
  gate.fail = false;
  assert.equal(await sb.flushProjectionRetries("HNI23"), true);
  assert.equal(pubErp(db).erp, 9000, "lấy bản chính đang có trên Cloud, không lấy số cũ lúc lỗi");
  assert.deepEqual(queue(), {});
});

test("Đóng app giữa chừng (chưa có trả lời) vẫn còn trong hàng chờ để lần mở sau gửi lại", async () => {
  const { gate } = manager();
  gate.fail = false;
  let release;
  kit.login("manager", { dbOpts: { onWrite: () => new Promise((r) => { release = r; }) } });
  const run = sb.syncStaffProjectionsForMonthDays("HNI23", MK, null, { 12: localDay(1) });
  assert.deepEqual(Object.keys(queue().HNI23), [`${MK}/12`]);
  release(); await run;
  assert.deepEqual(queue(), {});
});

test("Ngày đã xóa trên Cloud: gửi lại sẽ xóa bản cho Nhân viên; cấu hình tháng cũng được gửi lại", async () => {
  const { db, gate } = manager();
  await sb.syncStaffProjectionsForMonthDays("HNI23", MK, null, { 12: localDay(5000) });
  assert.ok(db.getAt(`${BASE}/dayPublic/12`));
  gate.fail = true;
  await sb.syncStaffProjectionsForMonthDays("HNI23", MK, sb.extractMonthMetaForCloud(ev("ensureMonth()")), null, ["12"]);
  await db.ref(`${BASE}/days/12`).remove();
  await db.ref(`${BASE}/meta`).set({ payload: JSON.stringify(sb.extractMonthMetaForCloud(ev("ensureMonth()"))) });
  gate.fail = false;
  assert.equal(await sb.flushProjectionRetries("HNI23"), true);
  assert.equal(db.getAt(`${BASE}/dayPublic/12`), null);
  assert.ok(db.getAt(`${BASE}/metaStaff/payload`));
  assert.deepEqual(queue(), {});
});

test("Gửi lại không đè phần dùng chung mà Nhân viên vừa ghi trong lúc chờ", async () => {
  const { db, gate } = manager();
  const d = localDay(5000);
  d.sharedReports = { erp: { type: "erp", ts: 5, text: "báo cáo" } };
  await db.ref(`${BASE}/days/12`).set({ payload: JSON.stringify(sb.extractDayForCloud(d)) });
  await sb.syncStaffProjectionsForMonthDays("HNI23", MK, null, { 12: d });
  assert.equal(db.getAt(`${BASE}/dayShared/12/byManager`), true, "ngày này có phần dùng chung");
  sb.clearCloudProjWriteCache();
  gate.fail = true;
  await sb.syncStaffProjectionsForMonthDays("HNI23", MK, null, { 12: d });
  await db.ref(`${BASE}/dayShared/12`).set({ payload: "của nhân viên", updatedAt: 9 });
  gate.fail = false;
  assert.equal(await sb.flushProjectionRetries("HNI23"), true);
  assert.equal(db.getAt(`${BASE}/dayShared/12/payload`), "của nhân viên");
  assert.equal(pubErp(db).erp, 5000);
});

test("Gửi lại vẫn hỏng thì giữ hàng chờ và báo Quản lý 1 lần; gửi được thì báo đã xong. Nhân viên không gửi", async () => {
  const { gate } = manager();
  gate.fail = true;
  await sb.syncStaffProjectionsForMonthDays("HNI23", MK, null, { 12: localDay(1) });
  assert.equal(await sb.flushProjectionRetries("HNI23"), false);
  await sb.flushProjectionRetries("HNI23");
  assert.ok(kit.said("chưa nhận được số mới"));
  assert.equal(Object.keys(queue().HNI23).length, 1);
  gate.fail = false;
  await sb.flushProjectionRetries("HNI23");
  assert.ok(kit.said("đã nhận được số mới"));
  kit.login("staff");
  sb.localStorage.setItem(ev("PROJ_RETRY_KEY"), JSON.stringify({ HNI23: { [`${MK}/12`]: "x" } }));
  assert.equal(await sb.flushProjectionRetries("HNI23"), false);
});

const warnShown = () => sb.document.getElementById("localSaveWarnBar").classList.contains("is-on");
const brokenIdb = (state) => { // trình duyệt đóng kết nối ngầm: kết nối cũ ném lỗi, mở lại thì dùng được
  const good = fakeIndexedDB();
  return { open(name, v) {
    state.opens++;
    if (state.dead) { const r = {}; setTimeout(() => { r.result = { onclose: null, transaction() { throw new Error("InvalidStateError"); } }; r.onsuccess(); }, 0); return r; }
    return good.open(name, v);
  } };
};
const withIdb = async (idb, fn) => {
  ev("setHniIdbConnPromise(null); setHniIdbAvailable(true);");
  try { await kit.stub({ indexedDB: idb }, fn); } finally { ev("setHniIdbConnPromise(null); setHniIdbAvailable(true);"); }
};

test("Kết nối bộ nhớ máy bị trình duyệt đóng ngầm: app tự mở lại và lưu tiếp", async () => {
  const st = { opens: 0, dead: true };
  await withIdb(brokenIdb(st), async () => {
    await sb.openHniIndexedDB();
    st.dead = false;
    assert.equal(await sb.idbSetRecord("a", 1), true);
    assert.equal(st.opens, 2);
  });
});

test("Lưu vào máy hỏng cả hai chỗ thì hiện cảnh báo đỏ; lưu lại được thì tự tắt", async () => {
  const st = { opens: 0, dead: true };
  const orig = sb.localStorage.setItem;
  await withIdb(brokenIdb(st), async () => {
    sb.localStorage.setItem = () => { throw new Error("QuotaExceededError"); };
    try { sb.persistDbToLocalStorage(); await ev("_hniIdbLastWritePromise"); } finally { sb.localStorage.setItem = orig; }
    assert.equal(warnShown(), true);
    st.dead = false;
    ev("setHniIdbConnPromise(null)");
    sb.persistDbToLocalStorage(); await ev("_hniIdbLastWritePromise");
    assert.equal(warnShown(), false);
  });
});

test("Dữ liệu lớn hơn mức bản soi mà IndexedDB hỏng: ghi đủ vào bộ nhớ thường, mở lại vẫn còn số", async () => {
  await withIdb(brokenIdb({ opens: 0, dead: true }), async () => {
    ev(`ensureMonth().days[5] = createEmptyDay(); ensureMonth().days[5].vals.erp[0] = 123000;
      ensureMonth().days[5].sharedReports = { erp: { type: "erp", ts: Date.now(), text: "x".repeat(LOCAL_MIRROR_MAX_BYTES) } };`);
    ev(`LOCAL_MIRROR_MAX_BYTES`);
    sb.persistDbToLocalStorage(); await ev("_hniIdbLastWritePromise");
    const raw = JSON.parse(sb.localStorage.getItem(ev("STORAGE_KEY")));
    assert.equal(raw.__idbPrimary, undefined);
    assert.equal(warnShown(), false);
  });
  await wait(1);
});

// ==================== Giao diện (kiểm trên máy thật 23/12/2026) ====================
const fs = require("node:fs");
const path = require("node:path");
const read = (...p) => fs.readFileSync(path.join(__dirname, "..", ...p), "utf8");

test("Hộp thoại giữ bề rộng riêng: không luật !important chung nào ép mọi hộp giãn hết màn hình", () => {
  const rules = read("src", "css", "theme.css").match(/\.modal-backdrop\.open > \.modal \{[^}]*\}/g) || [];
  assert.ok(rules.length > 0);
  for (const r of rules) assert.doesNotMatch(r, /max-width:[^;]*!important/);
});

test("Biểu tượng emoji dùng trong menu và bảng đều có bản SVG (Windows cũ không có font sẽ hiện ô trống)", () => {
  const icons = new Set([...read("src", "js", "09-ui-polish.js").matchAll(/"([^"]+)": \["[a-z]+", "[^"]*", "[^"]*"\]/g)].map((m) => m[1]));
  const html = require("./helpers/src-files.js").readBodyHtml(path.join(__dirname, ".."));
  const menu = [...html.matchAll(/<span class="dd-ico">([^<]+)<\/span>/g)].map((m) => m[1].replace(/\uFE0F/g, "").trim());
  assert.ok(menu.length > 0);
  for (const e of [...menu, "🔗", "🤖", "🗂", "📌", "🌐", "🚫", "⏱", "🏧", "📨", "📈", "◀", "☐"]) assert.ok(icons.has(e), "chưa có SVG: " + e);
});

test("Sao lưu đêm lên R2 bật sẵn khi deploy; gắn R2 lỗi thì vẫn deploy Gateway được và có cảnh báo", () => {
  const yml = read(".github", "workflows", "ci-deploy.yml");
  assert.match(yml, /vars\.R2_BACKUP \}\}" != "false"/);
  assert.match(yml, /::warning::[^\n]*[Ss]ao lưu/);
});
