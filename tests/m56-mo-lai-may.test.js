"use strict";
// V30.2: đi qua mọi cách đóng / mở lại app của Quản lý và Nhân viên. Sau mỗi lần mở: không báo xung đột nhầm, không mất gì trên Cloud,
// số trên máy Quản lý giống Cloud; có sửa trùng thật thì báo đúng một lần.
const { test } = require("node:test");
const assert = require("node:assert/strict");
const S = require("./helpers/reopen-machine.js");
const { settle, wait } = require("./helpers/live-store.js");
const { MK, T } = S;
const DAYS = [1, 2, 3], ROOT = `stores/HNI23/months/${MK}/days`; // ngày 2 đã khóa sổ sẵn

const strip = (d) => { const o = JSON.parse(JSON.stringify(d)); delete o.slotMergedAt; delete o.sharedMergedAt; delete o.dayLog; return o; };
const cloudDay = (store, dk) => JSON.parse(store.get(`${ROOT}/${dk}`).payload);
const snapshot = (store) => Object.fromEntries(DAYS.map(d => [d, strip(cloudDay(store, d))]));
/** Máy khác sửa một ngày trên Cloud. */
const other = (store, dk, fn) => {
  const n = store.get(`${ROOT}/${dk}`), d = JSON.parse(n.payload);
  fn(d);
  store.write({ [`${ROOT}/${dk}`]: { ...n, payload: JSON.stringify(d), clientId: "KHAC", updatedAt: n.updatedAt + 1000 } });
};
const lock = (dk) => (st) => other(st, dk, x => { x.locked = true; x.note += "!"; x.vals.erp[5] += 1; });
const save = (k) => { k.sb.persistDbToLocalStorage(); k.sb.persistCloudBaseMap(); };
const warnings = (k) => k.ev("getCloudConflictBackups().length");
const edit = (k, dk, js) => k.ev(`(d => { ${js} })(db["${MK}"].days[${dk}]); cloudPendingDirtyKeys.add("${MK}/day/${dk}")`);
const offline = (k) => { k.cloud.setOnline(false); k.ev("cloudConnected=false"); };
/** Đọc quyền bị lỗi mạng n lần đầu. */
const failRole = (kit, n) => {
  const ref = kit.cloud.ref;
  kit.cloud.ref = (p) => {
    const r = ref(p);
    if (/\/roles\//.test(p)) { const once = r.once; r.once = async (...a) => { if (n-- > 0) throw new Error("network"); return once(...a); }; }
    return r;
  };
};
/** App lưu xuống máy đúng lúc chưa đọc được quyền rồi đóng. */
const closeBeforeRole = (k) => { k.ev("cloudServerRole=null"); save(k); };
/** Như trên nhưng của bản app cũ: phần Quản lý bị bỏ khỏi số trên máy, mốc thì còn đủ. */
const closeOldApp = (k) => { const seen = k.ev("localStorage.getItem('hni23_cloud_verified_uid_v1')"); k.sb.clearStoredCloudVerifiedUid(); closeBeforeRole(k); if (seen) k.sb.localStorage.setItem("hni23_cloud_verified_uid_v1", seen); };
const forgetLogin = (ls) => { for (const k of Object.keys(ls)) if (/verified/.test(k)) delete ls[k]; };

/**
 * steps: các lần mở app trên cùng máy. remote(store): máy khác làm gì trước khi mở; during(kit, store): làm gì trong lúc mở;
 * change(want): Cloud phải đổi thế nào sau bước này; warn: số cảnh báo phải có thêm; blind: phiên không có mạng/quyền nên không so số máy.
 */
async function run(steps) {
  const store = S.makeLiveStore({ stores: { HNI23: {} } });
  const a = await S.openDevice(store, "manager", { ...T });
  for (const dk of DAYS) {
    a.sb.__d = JSON.stringify(S.richDay(a.sb, a.ev, dk, dk === 2));
    a.ev(`db["${MK}"].days[${dk}]=JSON.parse(window.__d);cloudPendingDirtyKeys.add("${MK}/day/${dk}")`);
  }
  await settle(a); a.close();
  let ls = {}, want = snapshot(store);
  for (const [i, s] of steps.entries()) {
    if (s.remote) { s.remote(store); want = snapshot(store); }
    const k = S.login(S.boot(ls), store, s.role, s), before = warnings(k);
    if (s.failRole) failRole(k, s.failRole);
    await k.sb.onCloudAuthenticated(false); await wait(20);
    if (s.retry) { await k.sb.retryCloudRoleFetchIfNeeded(); await wait(20); }
    await settle(k);
    if (s.during) { await s.during(k, store); await settle(k); }
    if (s.change) s.change(want);
    const added = k.ev(`JSON.stringify(getCloudConflictBackups().slice(${before}).map(r=>[r.dk,r.kind,r.reason]))`);
    assert.equal(warnings(k) - before, s.warn || 0, `lần mở ${i + 1}: số cảnh báo, ${added}`);
    assert.deepEqual(snapshot(store), want, `lần mở ${i + 1}: Cloud`);
    if (s.role === "manager" && !s.blind) for (const d of DAYS) {
      assert.deepEqual(strip(JSON.parse(k.ev(`JSON.stringify(extractDayForCloud(db["${MK}"].days[${d}]))`))), want[d], `lần mở ${i + 1}: máy khác Cloud, ngày ${d}`);
    }
    (s.close || save)(k);
    ls = S.machineMemory(k);
    if (s.memory) s.memory(ls);
    k.sb.detachCloudListeners(); k.sb.cancelScheduledCloudPush(); k.done();
  }
}

const QL = { role: "manager" }, NV4 = { role: "staff", slot: 4 }, NV2 = { role: "staff", slot: 2 };
const CASES = {
  "Quản lý: đóng app lúc chưa đọc được quyền": [{ ...QL, close: closeBeforeRole }, QL],
  "Quản lý: đóng app lúc chưa đọc được quyền, máy khác khóa sổ": [{ ...QL, close: closeBeforeRole }, { ...QL, remote: lock(3) }],
  "Máy bị bản app cũ lưu thiếu phần Quản lý": [{ ...QL, close: closeOldApp }, QL, QL],
  "Máy bị bản app cũ lưu thiếu phần Quản lý, máy khác khóa sổ": [{ ...QL, close: closeOldApp }, { ...QL, remote: lock(3) }],
  "Quản lý: đọc quyền lỗi lúc mở rồi có lại": [QL, { ...QL, failRole: 1, retry: true }, QL],
  "Quản lý: đọc quyền lỗi suốt phiên": [QL, { ...QL, failRole: 9, blind: true }, QL],
  "Quản lý: đọc quyền lỗi ngay lần đầu dùng máy": [{ ...QL, failRole: 9, blind: true }, QL],
  "Quản lý: đọc quyền lỗi, máy khác khóa sổ": [QL, { ...QL, failRole: 9, blind: true }, { ...QL, remote: lock(3) }],
  "Nhân viên không đăng xuất rồi tới Quản lý": [{ ...NV4, memory: forgetLogin }, QL],
  "Nhân viên rồi tới Quản lý, máy khác khóa sổ": [{ ...NV4, memory: forgetLogin }, { ...QL, remote: lock(3) }],
  "Như trên, máy dùng bản cũ chưa có dấu nhận biết": [{ ...NV4, memory: (l) => { delete l.hni23_local_staff_view_v1; } }, { ...QL, remote: lock(3) }],
  "Hai nhân viên rồi tới Quản lý": [NV4, { ...NV2, remote: lock(1) }, { ...QL, remote: lock(3) }],
  "Quản lý, Nhân viên, Quản lý": [QL, NV4, { ...QL, remote: lock(3) }],
  "Lưu số mà chưa kịp lưu mốc": [{ ...QL,
    during: async (k, st) => { save(k); other(st, 3, x => { x.vals.erp[1] = 77; }); }, change: (w) => { w[3].vals.erp[1] = 77; },
    close: (k) => k.sb.persistDbToLocalStorage() }, { ...QL, remote: lock(3) }],
  "Mở lại nhiều lần, mỗi lần máy khác đã sửa": [QL, { ...QL, remote: (st) => other(st, 3, x => { x.vals.erp[1] = 5; }) }, { ...QL, remote: lock(3) }, { ...QL, remote: (st) => other(st, 2, x => { x.note = "q"; }) }],
  "Quản lý xóa ghi chú thật: Cloud cũng xóa": [QL, { ...QL, during: (k) => edit(k, 3, `d.note = ""`), change: (w) => { w[3].note = ""; } }, QL],
  "Sửa lúc mất mạng, mở lại, máy khác sửa ô khác: giữ cả hai": [
    { ...QL, blind: true, during: async (k) => { offline(k); edit(k, 3, "d.vals.erp[0] = 555"); } },
    { ...QL, remote: (st) => other(st, 3, x => { x.vals.erp[1] = 66; }), change: (w) => { w[3].vals.erp[0] = 555; } }, QL],
  "Xóa ghi chú lúc mất mạng, mở lại: vẫn xóa": [
    { ...QL, blind: true, during: async (k) => { offline(k); edit(k, 3, `d.note = ""`); } },
    { ...QL, change: (w) => { w[3].note = ""; } }],
  "Sửa lúc mất mạng, ngày đã bị khóa sổ: báo đúng một lần": [
    { ...QL, blind: true, during: async (k) => { offline(k); edit(k, 3, "d.vals.erp[0] = 555"); } },
    { ...QL, remote: lock(3), warn: 1 }, QL, QL],
  "Hai máy cùng sửa một ô: báo đúng một lần": [
    { ...QL, blind: true, during: async (k) => { offline(k); edit(k, 3, "d.vals.erp[0] = 555"); } },
    { ...QL, remote: (st) => other(st, 3, x => { x.vals.erp[0] = 66; }), warn: 1, change: (w) => { w[3].vals.erp[0] = 555; } }, QL],
};
for (const [name, steps] of Object.entries(CASES)) test(name, () => run(steps));

test("Lưu xuống máy lúc chưa đọc được quyền: tài khoản đã biết là Quản lý thì lưu đủ, tài khoản lạ thì lưu bản rút gọn", async () => {
  const k = await S.openDevice(S.makeLiveStore({ stores: { HNI23: {} } }), "manager", { ...T });
  edit(k, 3, `d.note = "ghi chú QL"`);
  const savedNote = () => { k.sb.persistDbToLocalStorage(); return JSON.stringify(S.machineMemory(k)).includes("ghi chú QL"); };
  k.sb.setStoredCloudVerifiedUid(k.ev("cloudUser.uid"), "HNI23", "manager");
  k.ev("cloudServerRole = null");
  assert.equal(savedNote(), true);
  k.sb.setStoredCloudVerifiedUid("nguoi-khac", "HNI23", "manager");
  assert.equal(savedNote(), false);
  k.ev('cloudServerRole = "manager"');
  k.close();
});

// ---------- Dọn cảnh báo cũ: đi đúng đường của app (tạo bản cất rồi tải lại danh sách), không gọi tắt hàm nhận biết ----------
async function cleanUp(savedOf, { openMonth = true } = {}) {
  const store = S.makeLiveStore({ stores: { HNI23: {} } });
  const k = await S.openDevice(store, "manager", { ...T });
  const live = S.richDay(k.sb, k.ev, 1, true);
  k.sb.__d = JSON.stringify(live);
  k.ev(`db["${MK}"].days[1]=JSON.parse(window.__d);cloudPendingDirtyKeys.add("${MK}/day/1")`);
  await settle(k);
  k.sb.saveCloudConflictBackup(MK, "1", savedOf(JSON.parse(JSON.stringify(live)), k.sb), "KHÓA SỔ");
  await wait(30);
  assert.equal(warnings(k), 1, "đã có cảnh báo");
  assert.equal(Object.keys(store.get(`stores/HNI23/conflicts/${MK}`)).length, 1);
  if (!openMonth) k.ev(`cloudLoadedMonths.delete("${MK}"); db["${MK}"].days[1] = createEmptyDay()`);
  await k.sb.loadCloudConflictRecords(); await wait(30);
  const left = [warnings(k), Object.keys(store.get(`stores/HNI23/conflicts/${MK}`) || {}).length];
  k.close();
  return left;
}
const managerPartsLost = (d) => { d.note = ""; d.hd098 = null; d.mgrReceipt = null; d.dayStaffOverrides[3].erpCode = ""; return d; };
const CLEAN = {
  "bảng rút gọn của một nhân viên": (d, sb) => sb.scrubDayForStaffRole(d, 4),
  "bảng rút gọn của nhân viên thay ca": (d, sb) => sb.scrubDayForStaffRole(d, 3),
  "bản thiếu phần Quản lý": managerPartsLost,
  "bản đã giống số đang dùng": (d) => d,
};
for (const [name, fn] of Object.entries(CLEAN)) for (const openMonth of [true, false]) {
  test(`Tự dọn ${name} (${openMonth ? "tháng đang mở" : "tháng chưa mở trên máy"})`, async () => assert.deepEqual(await cleanUp(fn, { openMonth }), [0, 0]));
}
const KEEP = {
  "một ô tiền khác": (d) => { d.vals.erp[0] = 5; return d; },
  "một ô tiền bị xóa về 0": (d) => { d.vals.erp[0] = 0; return d; },
  "ghi chú khác": (d) => { d.note = "Thiếu 1 phiếu"; return d; },
  "số của chính nhân viên trong bảng rút gọn khác": (d, sb) => { const v = sb.scrubDayForStaffRole(d, 4); v.vals.erp[4] += 1000; return v; },
  "tờ tiền trong bảng rút gọn khác": (d, sb) => { const v = sb.scrubDayForStaffRole(d, 4); v.staffDenoms[4][1] = 3; return v; },
};
for (const [name, fn] of Object.entries(KEEP)) test(`Giữ lại cảnh báo thật: ${name}`, async () => assert.deepEqual(await cleanUp(fn), [1, 1]));
