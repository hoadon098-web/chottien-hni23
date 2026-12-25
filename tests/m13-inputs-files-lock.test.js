"use strict";
// V23.2: gõ số / phép tính trong ô, phím Enter - Tab - Esc, kéo thả file, kiểm tra trước khi khóa sổ, dữ liệu ngày thiếu trường.
// @seams isRegionManager, getSavedCloudConfig, processReportFileObject, processSmartMultiFiles, processJsonFileObject, processCloudProfileFileObject, openUploadModal, getStaffEditBlockReason, ensureStaffIdentityVerifiedOnView, renderPreLockGuardModalBody, mgrTodoApproveAllCards, managerDedupeCkDv, mgrTodoConfirmForStaff, mgrTodoAcceptChanged, mgrTodoApproveDiff, isUserCurrentlyTyping, scheduleSafeRemoteUIRefresh
const test = require("node:test");
const assert = require("node:assert/strict");
const { makeKit, fakeDir } = require("./helpers/app-kit.js");

const kit = makeKit();
const { sb, ev, $, wait } = kit;
const app = $("app");
sb.installSmartZeroInputHandlers(); sb.installNumberKeyHandlers(); sb.installFocusAndEnterKeyHandlers(app); sb.installReportFileDropHandlers(app); sb.installJsonCloudGateDropHandlers();
test.after(() => kit.done());
test.beforeEach(() => { kit.reset(); sb.document.body.classList.remove("cloud-gate-locked", "app-locked"); ev("pendingFocusFid = null; deferRenderForBtn = false;"); sb.renderApp(); });

const fire = (el, type, init = {}) => { const e = new sb.KeyboardEvent(type, { target: el, bubbles: true, ...init }); (init.on || sb.document).dispatchEvent(e); return e; };
/** Ô tiền trong bảng (có dáng ô nhập thật: chọn vùng, đặt con trỏ). */
function cell(attrs, value, parent) {
  const el = sb.document.createElement("input");
  for (const [k, v] of Object.entries(attrs)) {
    if (k.startsWith("data-")) el.dataset[k.slice(5).replace(/-(\w)/g, (_, c) => c.toUpperCase())] = v;
    else el.setAttribute(k, v);
  }
  el.value = value;
  el.select = () => { el.selectionStart = 0; el.selectionEnd = el.value.length; };
  el.setSelectionRange = (a, b) => { el.selectionStart = a; el.selectionEnd = b; };
  (parent || app).appendChild(el);
  return el;
}

test("Ô tiền: vào ô hiện số thô để sửa, rời ô hiện lại dấu chấm; ô 0 thành trống", () => {
  const a = cell({ "data-calc": "1", "data-raw": "75000", "data-fid": "x-1" }, "75.000");
  fire(a, "mousedown"); ev(`pendingFocusFid = "x-1"`); fire(a, "focusin");
  assert.equal(a.value, "75000");
  assert.equal(a.selectionEnd, 5);
  assert.equal(ev("pendingFocusFid"), null);
  assert.equal(fire(a, "mouseup").defaultPrevented, true, "nhả chuột lần đầu không làm mất vùng bôi đen");
  assert.equal(fire(a, "mouseup").defaultPrevented, false);
  // Đang bôi đen cả số mà gõ "+": nối vào cuối thay vì xóa mất số gốc
  const plus = fire(a, "keydown", { key: "+" });
  assert.equal(plus.defaultPrevented, true);
  assert.equal(a.value, "75000+");
  a.value = "75000+25000"; fire(a, "input");
  assert.match($("calcPreviewTip").innerHTML, /100\.000 đ/);
  a.value = "75000/0"; fire(a, "input");
  assert.match($("calcPreviewTip").innerHTML, /Không thể chia cho 0/);
  assert.ok($("calcPreviewTip").classList.contains("is-err"));
  fire(a, "keydown", { key: "Escape" });
  assert.equal(a.value, "75000");
  a.value = ""; fire(a, "focusout");
  assert.equal(a.value, "75.000", "xóa trắng rồi rời ô mà không Enter thì trả lại số cũ");
  a.value = "80000"; fire(a, "focusout");
  assert.equal(a.value, "80.000");
  let changed = 0; a.addEventListener("change", () => changed++);
  a.value = "1000+2000"; fire(a, "focusout");
  assert.equal(changed, 1, "còn phép tính dở thì tính nốt");
  const z = cell({ "data-calc": "1", "data-raw": "0" }, "0");
  fire(z, "focusin"); assert.equal(z.value, ""); assert.equal(z.placeholder, "0");
  const n = cell({ type: "number", min: "0" }, "0");
  fire(n, "focusin"); assert.equal(n.value, ""); fire(n, "focusout"); assert.equal(n.value, "0");
  n.value = "007"; fire(n, "input"); assert.equal(n.value, "7");
  fire(n, "mousedown"); fire(n, "focusin"); assert.equal(n.selectionEnd, 1);
  assert.equal(fire(n, "keydown", { key: "e" }).defaultPrevented, true);
  assert.equal(fire(n, "keydown", { key: "5" }).defaultPrevented, false);
  n.focus(); fire(n, "wheel"); assert.ok(sb.document.activeElement === null, "lăn chuột không làm nhảy số");
  const ta = sb.document.createElement("textarea"); ta.value = "ghi chú"; app.appendChild(ta);
  fire(ta, "focusin"); assert.equal(ta.dataset.prevVal, "ghi chú"); fire(ta, "focusout");
  const year = cell({ type: "number", id: "inpYearX", "data-no-smart-zero": "1" }, "2026"); fire(year, "focusin"); fire(year, "focusout");
  assert.equal(year.value, "2026");
  const off = cell({ "data-calc": "1" }, "1"); off.disabled = true; fire(off, "focusin"); fire(off, "focusout"); fire(off, "keydown", { key: "1" }); fire(off, "input");
  assert.equal(off.value, "1");
});

test("Có số mới từ Cloud trong lúc đang gõ: đợi rời ô rồi mới vẽ lại", async () => {
  let refreshed = 0;
  await kit.stub({ isUserCurrentlyTyping: () => false, scheduleSafeRemoteUIRefresh: () => { refreshed++; } }, async () => {
    ev("cloudPendingRemoteRender = true");
    const n = cell({ type: "number" }, "3"); fire(n, "focusout");
    await wait(150);
    assert.equal(refreshed, 1);
    ev("cloudPendingRemoteRender = false");
  });
});

test("Kéo số từ ô này sang ô khác bị chặn, kéo file thì không", () => {
  const a = cell({ "data-calc": "1" }, "5");
  assert.equal(fire(a, "dragstart").defaultPrevented, true);
  const over = fire(a, "dragover", { dataTransfer: { types: ["text/plain"], dropEffect: "" } });
  assert.equal(over.defaultPrevented, true); assert.equal(over.dataTransfer.dropEffect, "none");
  assert.equal(fire(a, "drop", { dataTransfer: { types: ["text/plain"] } }).defaultPrevented, true);
  assert.equal(fire(a, "drop", { dataTransfer: { types: ["Files"] } }).defaultPrevented, false);
  assert.equal(fire(sb.document.body, "dragstart").defaultPrevented, false);
});

test("Enter / Tab / mũi tên: lưu ô đang gõ và nhảy đúng ô kế tiếp", () => {
  const wrap = sb.document.createElement("div");
  wrap.innerHTML = `<div class="staff-denom-card"><table><tbody>
    <tr><td><input data-qty="1" data-fid="q-1" data-denom="500000" data-prev-val="1" value="1"></td></tr>
    <tr><td><input data-qty="1" data-fid="q-2" data-denom="200000" data-prev-val="2" value="2"></td></tr></tbody></table></div>
    <div class="staff-denom-card"><table><tbody><tr><td><input data-qty="1" data-fid="q-3" data-prev-val="3" value="3"></td></tr></tbody></table></div>
    <table><tbody><tr><td><input data-calc="1" data-raw="5000" data-fid="c-1" value="5.000"></td></tr><tr><td><input data-calc="1" data-raw="0" data-fid="c-2" value="0"></td></tr></tbody></table>`;
  app.innerHTML = ""; app.appendChild(wrap);
  const f = (id) => app.querySelector(`[data-fid="${id}"]`);
  const press = (id, key, init = {}) => fire(f(id), "keydown", { on: app, key, ...init });
  press("q-1", "ArrowDown"); assert.ok(sb.document.activeElement === f("q-2"));
  press("q-2", "Enter"); assert.ok(sb.document.activeElement === f("q-3"), "hết cột thì sang thẻ nhân viên kế tiếp");
  press("q-3", "Enter", { shiftKey: true }); assert.ok(sb.document.activeElement === f("q-2"));
  let changed = 0; f("c-1").addEventListener("change", () => changed++);
  f("c-1").value = "5000+1000"; press("c-1", "Enter");
  assert.equal(changed, 1); assert.equal(ev("pendingFocusFid"), "c-2");
  press("q-1", "Tab"); assert.equal(ev("pendingFocusFid"), "q-2");
  press("q-2", "Tab", { shiftKey: true }); assert.equal(ev("pendingFocusFid"), "q-1");
  // Số tờ: Esc trả số cũ, chữ cái bị chặn
  const q = f("q-1"); q.select = () => {}; q.dataset.prevVal = "1"; q.value = "9";
  fire(q, "keydown", { key: "Escape" }); assert.equal(q.value, "1");
  assert.equal(fire(q, "keydown", { key: "a" }).defaultPrevented, true);
  // Bấm chuột
  fire(f("c-2"), "pointerdown", { on: app }); assert.equal(ev("pendingFocusFid"), "c-2");
  fire(sb.document.body, "pointerdown"); assert.equal(ev("pendingFocusFid"), null);
  const btn = sb.document.createElement("button"); app.appendChild(btn);
  f("c-1").focus(); f("c-1").value = "7000"; fire(btn, "pointerdown", { on: app });
  assert.equal(ev("deferRenderForBtn"), true, "bấm nút khi ô chưa lưu thì hoãn vẽ lại để không mất cú bấm");
  // Ô ngoài bảng
  const free = cell({ "data-calc": "1", "data-raw": "1", "data-fid": "free" }, "2"); let ch = 0; free.addEventListener("change", () => ch++);
  fire(free, "keydown", { key: "Enter" }); assert.equal(ch, 1);
  free.value = "1"; fire(free, "keydown", { key: "Enter" }); assert.equal(ch, 1);
});

test("Gõ số tờ: thành tiền, tổng phiếu và chênh lệch của thẻ NV cập nhật ngay", () => {
  const w = sb.document.createElement("div");
  w.innerHTML = `<div class="staff-denom-card" data-chot="1000000"><span class="staff-total-pill"></span><span class="staff-diff-tag"></span>
    <table><tbody><tr><td><input data-qty="1" data-denom="500000"></td><td class="denom-sub-cell"></td></tr></tbody></table></div>
    <div class="mb-form1111-sheet"><span class="f11-live-sum"></span><span class="f11-live-words"></span><span class="f11-live-qty"></span><span class="f11-live-total"></span>
    <table><tbody><tr><td><input data-qty="1" data-en-fmt="1" data-denom="200000"></td><td class="denom-sub-cell"></td></tr></tbody></table></div>`;
  app.appendChild(w);
  const [a, b] = w.querySelectorAll("input");
  a.value = "03"; sb.previewDenomRow(a);
  assert.equal(a.value, "3");
  assert.equal(w.querySelector(".staff-total-pill").textContent, "1.500.000 đ");
  assert.match(w.querySelector(".staff-diff-tag").textContent, /Thừa: \+500\.000đ/);
  a.value = "1"; sb.previewDenomRow(a); assert.match(w.querySelector(".staff-diff-tag").textContent, /Thiếu/);
  a.value = "2"; sb.previewDenomRow(a); assert.match(w.querySelector(".staff-diff-tag").textContent, /Khớp 0đ/);
  a.value = "0912345678"; sb.previewDenomRow(a);
  assert.equal(a.value, "91234", "gõ nhầm số điện thoại thì cắt còn 5 số");
  assert.ok(kit.said("Số tờ tối đa 99.999"));
  b.value = "5"; sb.previewDenomRow(b);
  assert.equal(w.querySelector(".f11-live-sum").textContent, "1,000,000 VND");
  assert.equal(w.querySelector(".f11-live-qty").textContent, "5");
  assert.match(w.querySelector(".f11-live-words").textContent, /triệu/i);
  sb.previewDenomRow(null);
});

test("Phép tính sai trong ô tiền giữ nguyên số cũ", () => {
  const a = cell({ "data-calc": "1", "data-raw": "5000", "data-prev-val": "5000" }, "");
  const r = sb.resolveCalcInput(a, "abc+", 5000);
  assert.equal(r.changed, false); assert.equal(r.value, 5000);
  assert.ok(kit.said("đã giữ nguyên số cũ (5.000 đ)"));
  assert.equal(sb.resolveCalcInput(a, "2000+3000+1000", 5000).value, 6000);
  assert.ok(kit.said("= 6.000 đ"));
  assert.equal(sb.evalMoneyExpression("", 700).ok, true);
  assert.equal(sb.evalMoneyExpression("700+300", 700).value, 1000);
  assert.equal(sb.evalMoneyExpression("5\t6", 700).value, 700, "dán nhiều ô một lúc thì giữ số cũ");
  assert.ok(Number.isNaN(sb.evalSafeArithmetic("(1+2")));
  assert.equal(sb.evalSafeArithmetic("-(2+3)*4"), -20);
});

const drop = (el, type, files, init = {}) => fire(el, type, { on: init.on || el, dataTransfer: { types: ["Files"], files: files || [], dropEffect: "" }, ...init });

test("Thả file vào hộp nạp báo cáo / sao lưu / cấu hình Cloud / màn hình đăng nhập: đưa đúng file vào đúng chỗ", async () => {
  const got = [];
  const stubs = { processReportFileObject: (f) => got.push(["bc", f.name]), processJsonFileObject: (f) => got.push(["json", f.name]), processCloudProfileFileObject: (f, w) => got.push(["cloud-" + w, f.name]) };
  await kit.stub(stubs, async () => {
    for (const [modal, zone] of [["uploadModal", "reportDropZone"], ["importJsonModal", "jsonDropZone"], ["cloudSyncModal", "cloudProfileDropZone"], ["cloudLoginGate", "cloudGateCard"]]) {
      const m = $(modal), z = $(zone);
      drop(m, "dragenter"); assert.ok(z.classList.contains("is-dragover"), zone);
      assert.equal(drop(m, "dragover").dataTransfer.dropEffect, "copy");
      drop(m, "dragleave"); assert.equal(z.classList.contains("is-dragover"), false, zone);
      drop(m, "dragover"); drop(m, "drop", [{ name: modal + ".x" }]);
      assert.equal(z.classList.contains("is-dragover"), false);
      fire(m, "dragenter", { on: m }); fire(m, "dragover", { on: m }); fire(m, "dragleave", { on: m }); fire(m, "drop", { on: m });
      assert.equal(z.classList.contains("is-dragover"), false, "kéo chữ (không phải file) thì bỏ qua");
    }
    const b = $("btnCloudSync");
    drop(b, "dragover"); assert.ok(b.classList.contains("btn-dragover"));
    drop(b, "dragleave"); assert.equal(b.classList.contains("btn-dragover"), false);
    drop(b, "drop", []); drop(b, "drop", [{ name: "cfg.json" }]);
    assert.ok($("cloudSyncModal").classList.contains("open"));
    await wait(10);
  });
  assert.deepEqual(got.map(x => x.join(":")).sort(), ["bc:uploadModal.x", "cloud-gate:cloudLoginGate.x", "cloud-modal:cfg.json", "cloud-modal:cloudSyncModal.x", "json:importJsonModal.x"]);
  const e = new sb.KeyboardEvent("dragover", { dataTransfer: { types: ["Files"] } }); sb.dispatchEvent(e);
  assert.equal(e.defaultPrevented, true, "thả trượt ra ngoài không làm trình duyệt mở file");
  const e2 = new sb.KeyboardEvent("drop", { dataTransfer: { types: ["Files"] } }); sb.dispatchEvent(e2);
  assert.equal(e2.defaultPrevented, true);
});

test("Thả file báo cáo lên thanh Dữ liệu ngày / nút Upload: ngày khóa hoặc NV chưa xác minh thì chặn", async () => {
  const got = [];
  const w = sb.document.createElement("div");
  w.innerHTML = `<div id="dayUploadBar" data-smart-day="12"><i class="in"></i><button class="upload-drop-btn" data-upload-day="12" data-upload-type="bccs"></button></div>`;
  app.innerHTML = ""; app.appendChild(w);
  const bar = $("dayUploadBar"), inside = bar.querySelector(".in"), btn = bar.querySelector(".upload-drop-btn");
  const on = { on: app };
  let block = null;
  await kit.stub({
    processSmartMultiFiles: (d, fs) => got.push(`multi:${d}:${fs.length}`), openUploadModal: (d, t) => got.push(`open:${d}:${t}`), processReportFileObject: (f) => got.push("one:" + f.name),
    getStaffEditBlockReason: () => block, ensureStaffIdentityVerifiedOnView: () => got.push("verify")
  }, async () => {
    drop(inside, "dragover", [], on); assert.ok(bar.classList.contains("bar-dragover"));
    drop(inside, "dragleave", [], { ...on, relatedTarget: sb.document.body }); assert.equal(bar.classList.contains("bar-dragover"), false);
    drop(inside, "drop", [{ name: "a" }, { name: "b" }], on);
    drop(btn, "dragover", [], on); assert.ok(btn.classList.contains("btn-dragover"));
    drop(btn, "dragleave", [], { ...on, relatedTarget: sb.document.body }); assert.equal(btn.classList.contains("btn-dragover"), false);
    drop(btn, "drop", [], on); drop(btn, "drop", [{ name: "erp.xls" }], on);
    await wait(10);
    assert.deepEqual(got.splice(0), ["multi:12:2", "open:12:bccs", "one:erp.xls"]);
    kit.login("staff");
    block = { code: "unverified", msg: "" };
    drop(inside, "drop", [{ name: "a" }], on); drop(btn, "drop", [{ name: "a" }], on);
    assert.deepEqual(got.splice(0), ["verify", "verify"]);
    block = { code: "x", msg: "Bạn đã chốt, không nạp được" };
    drop(inside, "drop", [{ name: "a" }], on); drop(btn, "drop", [{ name: "a" }], on);
    assert.equal(kit.shown.filter(([, m]) => m.includes("đã chốt")).length, 2);
    assert.equal(drop(inside, "dragover", [], on).dataTransfer.dropEffect, "none");
    ev("ensureMonth().days[12].locked = true");
    drop(inside, "drop", [{ name: "a" }], on); drop(btn, "drop", [{ name: "a" }], on);
    assert.ok(kit.said("không thể thả file nạp báo cáo") && kit.said("đang khóa chỉnh sửa"));
    assert.deepEqual(got, []);
  });
});

test("Kiểm tra trước khi khóa sổ: đủ 8 mục, việc tồn có nút sửa nhanh; khóa rồi thì phải mở khóa mới sửa", () => {
  ev(`{ const d = ensureMonth().days[12];
    d.vals.erp[0] = 1000000; d.staffDenoms[0] = [1,0,0,0,0,0,0,0,0];
    d.cardItems = [{ id: "c1", key: CARD_RULES[0].key, staffIdx: 1, amount: 200000, detail: "MP1" }];
    d.cardClaims[0] = [{ id: "c1", key: CARD_RULES[0].key, amount: 200000, ts: 1, from: 1, status: "pending" }];
    d.ckDvReport = { items: [{ ref: "FT26346123456789", amount: 50000, date: "12/12", content: "a" }, { ref: "FT26346123456789", amount: 50000, date: "12/12", content: "a" }], total: 100000 };
    d.bccsCcqItems = [{ id: "q1", label: "Trang", amount: 25000, status: "pending", assignedStaffIdx: -1 }];
    lateSubItems = { l1: { mk: "2026-12", dk: 12, slot: 0 } }; }`);
  const byId = (r) => Object.fromEntries(r.items.map(i => [i.id, i]));
  const open = byId(sb.buildPreLockChecklist(12));
  assert.equal(Object.keys(open).length, 8);
  assert.match(open.ck_dv.detail, /dòng trùng mã GD/);
  assert.ok(open.ck_dv.actions.some(a => a.fn === "preLockQuickDedupeCkDv(12)"));
  assert.equal(open.bccs_ccq.status, "warn"); assert.match(open.bccs_ccq.detail, /25\.000đ/);
  assert.equal(open.late_submits.status, "err");
  assert.equal(open.staff_confirm.status, "warn");
  ev("ensureMonth().days[12].locked = true");
  const locked = byId(sb.buildPreLockChecklist(12));
  assert.ok(locked.ck_dv.actions[0].fn === "preLockUnlockToEdit(12)");
  assert.ok(locked.staff_confirm.actions[0].fn === "preLockUnlockToEdit(12)");
  sb.openPreLockGuardModal(12);
  assert.match($("preLockGuardModal").innerHTML, /đang KHÓA SỔ/);
  sb.closePreLockGuardModal();
  assert.equal(sb.buildPreLockChecklist("x").items.length, 0);
  ev("lateSubItems = {}");
});

test("Nút sửa nhanh trong bảng kiểm tra: làm đúng việc rồi vẽ lại bảng", async () => {
  const log = [];
  const f = (n) => async (d) => { log.push(`${n}:${d}`); };
  sb.openPreLockGuardModal(12);
  await kit.stub({ mgrTodoApproveAllCards: f("cards"), managerDedupeCkDv: f("dedupe"), mgrTodoConfirmForStaff: f("confirm"), mgrTodoAcceptChanged: f("changed"), mgrTodoApproveDiff: f("diff"), renderPreLockGuardModalBody: () => log.push("draw") }, async () => {
    await sb.preLockQuickApproveCards(12); await sb.preLockQuickDedupeCkDv(12); await sb.preLockQuickConfirmStaff(12); await sb.preLockQuickAcceptChanged(12); await sb.preLockQuickApproveDiffs(12);
  });
  assert.deepEqual(log, ["cards:12", "draw", "dedupe:12", "draw", "confirm:12", "draw", "changed:12", "draw", "diff:12", "draw"]);
  sb.closePreLockGuardModal();
});

test("Sau 23h: app tự khóa sổ các ngày đã qua có số liệu, NV thì không", () => {
  const y = sb.vnDateParts(Date.now() - 24 * 3600000), past = y.day; // hôm qua: lúc nào chạy test cũng đã quá 23h
  kit.reset({ year: y.year, month: y.month, day: past });
  ev(`ensureMonth().days[${past}].vals.erp[0] = 100000; ensureMonth().days[${past}].staffDenoms[0] = [0,0,1,0,0,0,0,0,0];`);
  sb.__hni23NoAutoLock = false; kit.login("region"); ev("cloudBaseMapLoadedOnce = true; cloudLoadedMonths.add(getMonthKey()); cloudPendingDirtyKeys.clear()");
  const due = sb.autoLockDaysAfterCutoff();
  assert.ok([...due].includes(past), `đã khóa ${JSON.stringify(due)}`);
  assert.equal(ev(`ensureMonth().days[${past}].locked`), true);
  assert.ok(kit.said("Đã tự khóa sổ Ngày"));
  ev(`ensureMonth().days[${past}].locked = false`);
  kit.login("staff");
  assert.equal(sb.autoLockDaysAfterCutoff().length, 0);
});

test("Dữ liệu tháng thiếu trường (bản rất cũ / file hỏng): mở lên được bù đủ, số cũ giữ nguyên", () => {
  ev(`{ const m = ensureMonth(); m.staff = [m.staff[0], null, []];
    m.days[5] = { vals: { homecredit: [1000,0,0,0,0,0,0,0,0], samfinance: [500,0,0,0,0,0,0,0,0], erp: [7000,0,0,0,0,0,0,0,0] } };
    m.days[6] = { vals: null, staffDenoms: [[1]], ckClaims: 1, cardClaims: null, calcLog: [], staffNotes: "x" };
    m.days[7] = null; }`);
  sb.invalidatePerfCaches();
  const m = sb.ensureMonth();
  assert.equal(m.staff.length, 9);
  assert.equal(m.staff[0].name, "Phương");
  assert.equal(m.days[5].vals.erp[0], 7000);
  assert.equal(m.days[5].vals.tragop_taichinh[0], 1500, "trả góp HomeCredit + Sam gộp vào Trả góp tài chính");
  assert.equal(m.days[5].vals.homecredit, undefined);
  for (const dn of [5, 6, 7]) {
    const d = m.days[dn];
    assert.equal(d.staffDenoms.length, 9); assert.equal(d.staffConfirms.length, 9); assert.equal(d.ckClaims.length, 9); assert.equal(d.staffShifts.length, 9);
    assert.equal(d.staffNotes.length, 9); assert.ok(d.debtOverride && Array.isArray(d.dayLog) && Array.isArray(d.bccsCcqItems));
    assert.doesNotThrow(() => sb.calcDay(dn));
  }
  assert.equal(m.days[6].staffDenoms[0][0], 1);
  ev(`db["2026-12"].days = null`); sb.invalidatePerfCaches();
  assert.ok(sb.ensureMonth().days[1]);
});

test("Xuất bộ file web: chưa nối Firebase thì chỉ đường; chọn thư mục thì ghi đủ file; hủy thì thôi", async () => {
  await sb.exportWebNetlifyHTML();
  assert.ok(kit.said("Chỉ tài khoản ADMIN mới được"));
  await kit.stub({ isRegionManager: () => true, getSavedCloudConfig: () => null }, () => sb.exportWebNetlifyHTML());
  assert.ok(kit.said("chưa dán cấu hình Firebase"));
  kit.login("region");
  const dir = fakeDir("web");
  const png = new Uint8Array(64);
  const files = async (u) => ({ ok: true, text: async () => "/* " + u + " */", arrayBuffer: async () => png.buffer });
  await kit.stub({ fetch: files, showDirectoryPicker: async () => dir }, async () => {
    kit.clearShown();
    await sb.exportWebNetlifyHTML();
    for (let i = 0; i < 60 && !kit.said("Bộ file web + app"); i++) await wait(50);
    assert.ok(kit.said("vào thư mục [web]"), JSON.stringify(kit.shown).slice(0, 600));
    assert.ok(dir.files.has("index.html") && dir.files.has("sw.js") && dir.files.has("app-core.js"));
  });
  kit.clearShown();
  await kit.stub({ fetch: files, showDirectoryPicker: async () => { throw Object.assign(new Error(""), { name: "AbortError" }); } }, async () => {
    await sb.exportWebNetlifyHTML(); await wait(20);
    assert.ok(kit.said("Đã hủy xuất bộ file web"));
  });
});
