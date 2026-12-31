"use strict";
// V30.2: đóng rồi mở lại app trên cùng một máy (giữ nguyên bộ nhớ máy), nhiều máy chung một kho Cloud giả.
const { openDevice, makeLiveStore } = require("./live-store.js");
const { makeKit, getVnToday } = require("./app-kit.js");
const probe = makeKit();
const { td, tm, ty } = getVnToday(probe.sb);
probe.done();
const T = { year: ty, month: tm, day: td }, MK = `${ty}-${String(tm).padStart(2, "0")}`;

/** Ngày có đủ mọi loại dữ liệu, để phần nào bị mất cũng lộ ra. */
function richDay(sb, ev, dk, locked) {
  const d = sb.extractDayForCloud(ev("createEmptyDay()"));
  for (let s = 0; s < 6; s++) {
    d.vals.erp[s] = 1000000 * (s + 1); d.vals.dv098[s] = 10000 * (s + 1); d.staffDenoms[s][0] = s + 1;
    d.staffNotes[s] = "gc" + s; d.staffShifts[s] = s % 2 ? "ca1" : "ca2";
    d.staffConfirms[s] = { ts: 1700000000000 + s, time: "21:00", who: "x@x", sig: `${s}|1`, reason: "", diff: 0 };
    d.cardItems.push({ id: `c_${dk}_${s}`, key: "mb_qr_code", staffIdx: s, amount: 3000 + s, detail: "01/12/2026 | X | A" });
    d.vals.mb_qr_code[s] = 3000 + s;
    d.calcLog["bank-" + s] = [{ ts: 1, expr: "1+1", val: 2, v: 2 }];
  }
  d.note = "ghi chu QL"; d.nopN1_ERP = 500000; d.nopDay_DV = 7000; d.debtOverride.n1_erp = 1234; d.satSubmit = "Có";
  d.mgrReceipt = { ts: 1700000000000, time: "22:00", who: "ql", mode: "manual" };
  d.dayStaffOverrides = { 3: { name: "Tạm", fullName: "NV Tạm", erpCode: "123456" } };
  d.hd098 = { rows: [{ code: "A", name: "a", price: 1, qty: 1, amt: 1, cat: "c" }], fileName: "f", uploadedAt: 5 };
  d.ckDvReport = { total: 5000, count: 1, fileName: "ck.xlsx", uploadedAt: 5, items: [{ date: "01/12/2026 10:00", ref: "FT1", amount: 5000, desc: "a" }], excludedItems: [], excludedTotal: 0 };
  d.bccsCcqItems = [{ id: "q1", label: "CCQ", amount: 25000, hintStaffIdx: 1, assignedStaffIdx: 1, status: "applied", applied: true }];
  d.dayLog = [{ ts: 1700000000000, time: "10:00:00", who: "a", msg: "b" }];
  d.locked = !!locked;
  return sb.extractDayForCloud(d);
}

/** Mở lại app: nạp bộ nhớ máy của lần trước vào khung mới. */
function boot(ls) {
  const kit = makeKit();
  kit.reset(T);
  kit.sb.localStorage.clear();
  for (const k in ls) kit.sb.localStorage.setItem(k, ls[k]);
  kit.sb.firebase = { apps: [], database: { ServerValue: { TIMESTAMP: { ".sv": "timestamp" } } } };
  kit.ev("db=loadDB(); if(Object.keys(db).length) db=sanitizeAndValidateDb(db); cloudLastSyncedMap={}; cloudBaseMapLoadedOnce=false; cloudLoadedMonths.clear(); ensureMonth()");
  return kit;
}

/** Đăng nhập, quyền chưa đọc (như lúc app vừa mở). */
function login(kit, store, role, { slot = 0 } = {}) {
  const own = new RegExp(`/dayStaff/\\d+/${slot}(/|$)`), open = /\/(dayShared|devices|lastLogin|lateSubmits|audit|clientErrors|notifyQueue|conflicts|history)(\/|$)/;
  const cloud = store.client(role === "staff" ? (p) => !(own.test(p) || open.test(p)) : () => false, role === "staff");
  const uid = `${role}-${slot}`;
  store.write({ [`stores/HNI23/roles/${uid}`]: role, ...(role === "staff" ? { [`stores/HNI23/staffSlots/${uid}`]: slot } : {}) });
  kit.login(role, { db: cloud, slot, uid });
  kit.ev("cloudServerRole=null;cloudServerRoleChecked=false;cloudAuthAttemptSeq=1;");
  kit.cloud = cloud;
  return kit;
}

/** Bộ nhớ máy lúc đóng app. */
function machineMemory(kit) {
  const ls = kit.sb.localStorage, o = {};
  for (let i = 0; i < ls.length; i++) o[ls.key(i)] = ls.getItem(ls.key(i));
  return o;
}

module.exports = { T, MK, richDay, boot, login, machineMemory, makeLiveStore, openDevice };
