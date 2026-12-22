"use strict";
// V23.2: ô tính tiền, nút bấm khai báo trong HTML, xác nhận chốt tiền của nhân viên và ghép dữ liệu từ máy khác ở các tình huống ít gặp.
// @seams confirmStaffCashClose, unlockMyStaffConfirmToEdit, endStaffSession, getStaffDayEditRestriction, isPinnedPersonalStaffAccount, isManagerActingAsStaff, getActiveStaffSelfEditIdx, autoSignOutPersonalStaffAfterPrint, closeStaffPwModal, closePwModal, lockManagerSessionNow, buildHd098FromLines, renderMonthSettingsView, showCloudNoRoleWarning, readCloudBootBranches, shouldRequireCloudLoginGate, isStaffProtected, fallbackCopyText
const test = require("node:test");
const assert = require("node:assert/strict");
const { makeKit } = require("./helpers/app-kit.js");

const kit = makeKit();
const { sb, ev, $, wait } = kit;
test.after(() => { sb.stopAccountWatchers(); sb.stopActiveDevicesWatcher(); kit.done(); });
const MK = "2026-12";
const day = (n = 12) => ev(`db["${MK}"].days[${n}]`);
const mount = (id, tag = "input") => { let el = $(id); if (!el) { el = sb.document.createElement(tag); el.id = id; sb.document.body.appendChild(el); } return el; };
const plain = (x) => JSON.parse(JSON.stringify(x));
test.beforeEach(() => { kit.reset(); sb.document.body.classList.remove("app-locked", "cloud-gate-locked"); ev("managerPreviewStaffMode = false; cloudAccountLocked = false; cloudReadDenied = false"); });

test("Ô tính tiền: giá trị gốc lấy đúng thứ tự, công thức hỏng báo lý do và giữ số cũ", () => {
  assert.equal(sb.getCalcInputBaseValue({ dataset: { prevVal: "1.500.000" } }), 1500000);
  assert.equal(sb.getCalcInputBaseValue({ dataset: {} }), 0);
  assert.equal(sb.getCalcInputBaseValue(null), 0);
  assert.equal(sb.isCalcInputDirty({ tagName: "TEXTAREA", value: "mới", dataset: { prevVal: "cũ" } }), true);
  assert.equal(sb.isCalcInputDirty({ tagName: "TEXTAREA", value: "cũ", dataset: { prevVal: "cũ" } }), false);
  const bad = sb.evalMoneyExpression("*5", 70000);
  assert.deepEqual([bad.ok, bad.value, bad.invalidReason], [false, 70000, "Thiếu số đứng trước dấu nhân/chia"]);
  const none = sb.evalMoneyExpression("đ", 70000);
  assert.deepEqual([none.ok, none.value, none.invalidReason], [false, 70000, "Chưa có số tiền"]);
  for (const expr of ["2+*3", "()", "(2+3", "/2"]) assert.ok(Number.isNaN(sb.evalSafeArithmetic(expr)), expr);
  const once = { value: "5.000", dataset: { calc: "1", raw: "5000", resolvedOnce: "5.000" } };
  assert.deepEqual(plain(sb.resolveCalcInput(once, "5.000")), { changed: false, value: 5000, isFormula: false, exprLabel: "" });
  assert.equal("resolvedOnce" in once.dataset, false);
});

test("Ô tính tiền: khung xem trước ẩn khi không có phép tính, tự lùi vào khi tràn mép phải màn hình", () => {
  const tip = mount("calcPreviewTip", "div"); const el = mount("calcEl"); el.dataset.calc = "1"; el.dataset.raw = "1000";
  tip.style.display = "block"; el.value = "2000"; sb.updateCalcPreviewTip(el); assert.equal(tip.style.display, "none");
  const old = tip.getBoundingClientRect; const vw = sb.window.innerWidth || 1024;
  tip.getBoundingClientRect = () => ({ width: 300, right: vw + 50, left: vw - 250, top: 0, bottom: 30, height: 30 });
  try { el.value = "2000+500"; sb.updateCalcPreviewTip(el); } finally { tip.getBoundingClientRect = old; }
  assert.equal(tip.style.display, "block"); assert.ok(parseInt(tip.style.left, 10) + 300 <= vw - 8);
});

test("Nút khai báo trong HTML: truyền đúng giá trị ô, trạng thái tích, file và dữ liệu kèm theo", () => {
  const got = []; const file = { name: "a.txt" };
  const fire = (target, type, init = {}) => {
    const path = []; for (let c = target; c; c = c.parentNode) path.push(c); path.push(sb.document, sb.window);
    const e = new sb.KeyboardEvent(type, { target, ...init, composedPath: () => path }); sb.dispatchEvent(e); target.dispatchEvent(e); return e;
  };
  // Bảng hành động đã đóng băng nên thêm hành động thử qua lớp cha, xong thì gỡ.
  const proto = Object.getPrototypeOf(ev("ACTIONS")); Object.defineProperty(proto, "thuNut", { value: (...a) => { got.push(a); }, configurable: true, enumerable: false });
  const inp = mount("actArgs"); inp.value = "xin chào"; inp.checked = true; inp.dataset.k = "khóa"; inp.files = [file];
  try {
    inp.setAttribute("data-act-change", "thuNut(this, this.value, this.checked, this.files, this.files[0], this.dataset.k, event)"); fire(inp, "change");
    inp.setAttribute("data-act-drop", "thuNut(event)"); const dt = { files: [{ name: "b.txt" }], types: ["Files"], dropEffect: "none" }; fire(inp, "drop", { dataTransfer: dt });
    assert.equal(got.length, 2); const [self, val, chk, files, f0, k, e] = got[0];
    assert.ok(self === inp); assert.deepEqual([val, chk, files.length, f0.name, k], ["xin chào", true, 1, "a.txt", "khóa"]);
    assert.equal(e.type, "change"); assert.equal(e.target.files[0].name, "a.txt"); assert.equal(e.target.value, "xin chào"); e.target.value = ""; assert.equal(inp.value, "");
    const d = got[1][0].dataTransfer; assert.deepEqual([d.files[0].name, d.types[0], d.dropEffect], ["b.txt", "Files", "none"]); d.dropEffect = "copy"; assert.equal(dt.dropEffect, "copy");
  } finally { delete proto.thuNut; }
});

test("Nhân viên xác nhận chốt tiền: ngày khóa, quá giờ, sai phiên và số vừa đổi đều không ghi", async () => {
  kit.login("staff", { slot: 1 }); kit.set("currentTab", "day-12");
  const allow = { getActiveStaffSelfEditIdx: () => 1, isPinnedPersonalStaffAccount: () => true, getStaffDayEditRestriction: () => ({ allowed: true }) };
  const deny = { ...allow, getStaffDayEditRestriction: () => ({ allowed: false, code: "after_cutoff", msg: "Đã quá 23h" }) };
  const c = sb.calcDay(12); const info = { mk: MK, dayNum: 12, slot: 1, name: "Toán", chot: c.staffChot[1], nop: c.staffNop[1], diff: c.staffDiff[1] };
  const untouched = () => assert.ok(!(day().staffConfirms && day().staffConfirms[1]));
  await kit.stub(deny, async () => {
    await sb.confirmStaffCashClose(); assert.ok(kit.said("Đã quá 23h")); kit.clearShown();
    sb.finalizeStaffCashClose(info); assert.ok(kit.said("Đã quá 23h")); untouched();
  });
  await kit.stub({ ...allow, confirmStaffCashClose: () => {} }, async () => {
    sb.finalizeStaffCashClose({ ...info, mk: "2026-11" }); assert.ok(kit.said("chưa ghi xác nhận")); kit.clearShown();
    sb.finalizeStaffCashClose({ ...info, slot: 2 }); assert.ok(kit.said("chưa ghi xác nhận")); kit.clearShown();
    sb.finalizeStaffCashClose({ ...info, nop: info.nop + 5 }); assert.ok(kit.said("Số liệu vừa thay đổi")); untouched(); await wait(320);
  });
  await kit.stub(allow, async () => {
    day().staffConfirms = Array(9).fill(null); day().staffConfirms[1] = { ts: 5, time: "20:00", sig: sb.getStaffConfirmSig(sb.calcDay(12), 1) };
    kit.answers.confirm.push(false); await sb.confirmStaffCashClose(); assert.equal(day().staffConfirms[1].ts, 5);
    await sb.unlockMyStaffConfirmToEdit(); assert.ok(!day().staffConfirms[1]);
    day().locked = true; sb.invalidatePerfCaches(); kit.clearShown();
    await sb.confirmStaffCashClose(); assert.ok(kit.said("đã được Quản lý khóa sổ")); kit.clearShown();
    await sb.unlockMyStaffConfirmToEdit(12); assert.ok(kit.said("không thể mở sửa lại")); kit.clearShown();
    sb.finalizeStaffCashClose(info); assert.ok(kit.said("vừa được Quản lý khóa sổ")); assert.ok(!day().staffConfirms[1]);
  });
});

test("Ghép ngày từ máy khác: dữ liệu hỏng bị bỏ, sửa cùng lúc của quản lý và nhân viên đều được giữ", () => {
  kit.login("manager");
  assert.deepEqual(plain(sb.applyRemoteDayStaffGroup("xx", "1", {})), { changed: false, needsPushBack: false });
  assert.deepEqual(plain(sb.applyRemoteDaySharedNode(MK, "12", null)), { changed: false, needsPushBack: false });
  ev(`cloudLastSyncedMap["${MK}/day/12"] = JSON.stringify(extractDayForCloud(db["${MK}"].days[12]))`);
  const base = plain(sb.extractStaffSlotSlice(day(), 1)); const mine = 111000, theirs = 222000;
  const kA = "dv098", kB = ev("BM_ROWS")[0].key;
  day().vals[kA][1] = mine; sb.invalidatePerfCaches(); const remote = plain(base); remote.vals[kB] = theirs;
  const r = sb.applyRemoteDayStaffGroup(MK, "12", { 1: { payload: JSON.stringify(remote), updatedAt: Date.now() + 9e6, clientId: "may-khac" } }, true);
  assert.equal(r.changed, true); assert.deepEqual([day().vals[kA][1], day().vals[kB][1]], [mine, theirs]);
});

test("Xung đột ô: ghi 1 lần, báo quản lý và không ghi trùng trong 10 phút", () => {
  kit.login("manager"); ev("managerPreviewStaffMode = false");
  const cells = [{ path: "vals.dv098.1", mine: 1000, theirs: 2000 }];
  assert.equal(sb.recordDayCellConflicts(MK, 12, []), null);
  const rec = sb.recordDayCellConflicts(MK, 12, cells);
  assert.equal(rec.kind, "conflict"); assert.equal(rec.dk, "12"); assert.ok(kit.said("máy khác cũng vừa sửa"));
  const n = sb.getCloudConflictBackups().length; const again = sb.recordDayCellConflicts(MK, 12, cells);
  assert.ok(!again || again.id === rec.id); assert.equal(sb.getCloudConflictBackups().length, n);
});

test("Cài đặt bảo mật từ Cloud: máy nhân viên đóng hết cửa sổ quản lý; quản lý nhận người nộp tiền", () => {
  kit.login("manager"); sb.saveCustomDepositors([], true);
  sb.applyCloudSecurityPayloadObj({ customDepositors: [{ id: "custom_nn01", fullNameVN: "Người Nộp Mới" }] }, "securityPublic");
  assert.equal(sb.getCustomDepositors().length, 1);
  sb.applyCloudSecurityPayloadObj(null); kit.login("staff"); let closed = 0;
  return kit.stub({ closePwModal: () => { closed++; }, closeStaffPwModal: () => { closed++; }, lockManagerSessionNow: () => { closed++; } }, () => { sb.applyCloudSecurityPayloadObj({ lockReportRows: true }, "securityPublic"); assert.equal(closed, 3); assert.equal(sb.getCustomDepositors().length, 0); });
});

test("Xem thử quyền nhân viên không lưu xuống máy; vẽ lại giữ con trỏ và vị trí cuộn", async () => {
  sb.saveDB("local_only"); const key = ev("STORAGE_KEY"); const before = sb.localStorage.getItem(key);
  ev("managerPreviewStaffMode = true"); day().vals.dv098[1] = 987654; sb.saveDB("local_only"); assert.equal(sb.localStorage.getItem(key), before); ev("managerPreviewStaffMode = false");
  const el = mount("fidEl"); el.dataset.fid = "o-thu"; kit.set("pendingFocusFid", "o-thu"); sb.safeRenderApp(); await wait(20); assert.equal(ev("pendingFocusFid"), null);
  kit.set("deferRenderForBtn", true); sb.safeRenderApp(); assert.equal(ev("deferRenderForBtn"), true); await wait(100); assert.equal(ev("deferRenderForBtn"), false);
});

test("Cài đặt đầu tháng: nhân viên bị chặn, quản lý mở và đóng được", () => {
  mount("monthSettingsModal", "div"); mount("monthSettingsContent", "div"); mount("monthSettingsTitle", "div");
  kit.login("staff"); sb.openMonthSettingsModal(); assert.equal($("monthSettingsModal").classList.contains("open"), false);
  kit.login("manager"); sb.openMonthSettingsModal(); assert.equal($("monthSettingsModal").classList.contains("open"), true); assert.match($("monthSettingsTitle").textContent, /12\/2026/);
  sb.closeMonthSettingsModal(); assert.equal($("monthSettingsModal").classList.contains("open"), false);
});

test("Biểu tượng dự phòng vẽ bằng canvas; tải lẻ từng file web khi không ghi được vào thư mục", async () => {
  const mk = sb.document.createElement; const calls = [];
  const ctx = new Proxy({}, { get: (_t, k) => (...a) => { calls.push([k, ...a]); }, set: () => true });
  sb.document.createElement = (t) => (t === "canvas" ? { width: 0, height: 0, getContext: () => ctx, toDataURL: () => "data:image/png;base64,aGk=" } : mk.call(sb.document, t));
  try { assert.deepEqual([...sb.hniBuildCanvasFallbackIconBytes(192)], [104, 105]); } finally { sb.document.createElement = mk; }
  assert.ok(calls.some((c) => c[0] === "fillText" && c[1] === "H23" && c[2] === 96));
});

test("Tiếng vọng của ngày vừa tự xóa: nhận đúng bản của máy này, bỏ bản quá 30 giây", () => {
  const map = ev("cloudSelfDeletedDayNodes"); const now = ev("Date.now()"); const k = `${MK}/day/12`; const rec = (o) => ({ at: now, clientId: "c1", updatedAt: 5, payload: "p", ...o });
  map.set(k, [rec({ at: now - 40000 })]); assert.equal(sb.isSelfDeletedDayEcho(k, { clientId: "c1" }), false); assert.equal(map.has(k), false);
  map.set(k, [rec({ at: now - 40000 }), rec()]); assert.equal(sb.isSelfDeletedDayEcho(k, null), false); assert.equal(map.get(k).length, 1);
  assert.equal(sb.isSelfDeletedDayEcho(k, { clientId: "c2", updatedAt: 5, payload: "p" }), false);
  assert.equal(sb.isSelfDeletedDayEcho(k, { clientId: "c1", updatedAt: 5, payload: "p" }), true); assert.equal(map.has(k), false);
  map.set(k, [rec({ allowPayloadMatch: true })]); assert.equal(sb.isSelfDeletedDayEcho(k, { clientId: "khac", payload: "p" }), true);
  map.set(k, [rec({ allowPayloadMatch: true })]); sb.clearAllowPayloadMatchSelfDeletes(k); assert.equal(map.has(k), false);
});

test("Hộp cấu hình Cloud: nhân viên không thấy cấu hình; chưa đặt mật khẩu thì phải xác nhận mới tạm hiện; copy Rules", async () => {
  const shield = mount("cloudSetupLockShield", "div"); const wrap = mount("cloudSetupContentWrap", "div"); void shield; void wrap;
  const html = () => ["cloudSetupLockShield", "cloudSetupLockedShield"].map((i) => kit.text(i)).join("");
  kit.login("staff"); kit.set("cloudSetupUnlocked", false); sb.renderCloudSetupLockState(); assert.match(html(), /đã bị khóa với tài khoản Nhân viên quầy/);
  kit.login("region"); sb.localStorage.removeItem(ev("STAFF_AUTH_STORAGE_KEY")); kit.set("cloudSetupManualHide", true); kit.set("cloudSetupUnlocked", false);
  await kit.stub({ isStaffProtected: () => false }, async () => {
    sb.renderCloudSetupLockState(); assert.match(html(), /chưa đặt mật khẩu quản lý/);
    kit.answers.confirm.push(false); await sb.unlockCloudSetupPanel(); assert.equal(ev("cloudSetupUnlocked"), false);
    await sb.unlockCloudSetupPanel(); assert.equal(ev("cloudSetupUnlocked"), true);
  });
  let ran = 0; kit.set("pendingCloudPwCallback", () => { ran++; }); mount("cloudActionPwModal", "div"); await sb.submitCloudActionPw(); assert.equal(ran, 1);
  mount("firebaseRulesPreview", "pre").textContent = "{rules}"; const copied = [];
  const nav = sb.navigator, old = nav.clipboard;
  try {
    nav.clipboard = { writeText: async (t) => { copied.push(t); } }; sb.copyFirebaseRules(); await wait(5); assert.deepEqual(copied, ["{rules}"]); assert.ok(kit.said("Đã copy Rules"));
    await kit.stub({ fallbackCopyText: (t) => { copied.push("tay:" + t); } }, async () => {
      nav.clipboard = { writeText: async () => { throw new Error("chặn"); } }; sb.copyFirebaseRules(); await wait(5);
      nav.clipboard = undefined; sb.copyFirebaseRules();
    });
    assert.deepEqual(copied, ["{rules}", "tay:{rules}", "tay:{rules}"]);
  } finally { nav.clipboard = old; }
});
