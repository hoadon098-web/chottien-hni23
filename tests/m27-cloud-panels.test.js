"use strict";
// V23.5: các bảng quản trị trên Cloud (nhật ký, số gửi sau khóa sổ, lỗi trên các máy, bản sao lưu) và lịch sử / xung đột đồng bộ.
// @seams openV751Modal, callChunkFn, maybeRunDailyCloudBackup, downloadBlobFile, fetch
const test = require("node:test");
const assert = require("node:assert/strict");
const { makeKit } = require("./helpers/app-kit.js");
const { makeMockFbDb } = require("./helpers/m5-sandbox.js");

const kit = makeKit();
const { sb, ev, $ } = kit;
const plain = (x) => JSON.parse(JSON.stringify(x));
const at = (mock, p) => mock.ref(`stores/HNI23/${p}`).once("value").then((s) => s.val());
const cloud = (role, node = {}) => { const mock = makeMockFbDb({ stores: { HNI23: node } }); return kit.login(role, { db: mock }).mock; };
test.after(() => kit.done());
test.beforeEach(() => { kit.reset(); sb.resetConflictLoaderState(); ev("lateSubmitBusy = false"); });

const DAY = 86400000;
const now = () => sb.getCloudNowMs();
const auditRows = () => [
  { ts: now(), by: "ql.toan@hni23.vn", role: "manager", action: "Khóa sổ", detail: "Ngày 12" },
  { ts: now() - 3 * DAY, by: "nv.phuong@hni23.vn", role: "staff", action: "⚠ Sai mật khẩu", detail: "Đăng nhập" },
  { ts: now() - 20 * DAY, by: "admin@hni23.vn", role: "region", action: "Xóa tài khoản", detail: "nv.cu" },
  { ts: now() - 90 * DAY, by: "ql.toan@hni23.vn", role: "", action: "Sửa số", detail: "" },
  { action: "Không có giờ" }
];

test("Nhật ký thao tác: lọc theo chữ không dấu, tài khoản, khoảng ngày, cảnh báo; xóa lọc trả đủ dòng", async () => {
  cloud("manager", { audit: Object.fromEntries(auditRows().map((r, i) => [`k${i}`, r])) });
  await sb.openCloudAuditLog();
  const n = () => sb.getFilteredAuditLogRows().length;
  assert.equal(n(), 5); assert.match($("auditFilterCount").textContent, /5 \/ 5/);
  const only = (id, v) => { sb.resetAuditLogFilters(); if (id === "auditWarnOnly") $(id).checked = v; else kit.setVal(id, v); sb.renderAuditLogTable(); return n(); };
  assert.equal(only("auditSearchInput", "KHOA SO"), 1); assert.equal(only("auditUserSelect", sb.displayLoginName("ql.toan@hni23.vn")), 2);
  assert.equal(only("auditTimeSelect", "today"), 1); assert.equal(only("auditTimeSelect", "7d"), 2); assert.equal(only("auditTimeSelect", "30d"), 3);
  assert.equal(only("auditDateInput", sb.localDateKey(now() - 20 * DAY)), 1); assert.equal(only("auditWarnOnly", true), 2);
  assert.equal(only("auditSearchInput", "không có gì khớp"), 0); assert.match(kit.text("auditLogTableWrap"), /Không có dòng nhật ký nào khớp/);
  kit.clearShown(); sb.exportFilteredAuditLogCsv(); assert.ok(kit.said("Không có dòng nào"));
  sb.resetAuditLogFilters(); assert.equal(n(), 5); assert.match(kit.text("auditLogTableWrap"), /Admin/);
});

test("Xuất CSV nhật ký: chữ do nhân viên gõ không thể thành công thức khi mở bằng Excel", async () => {
  cloud("manager", { audit: { a: { ts: now(), by: "nv@hni23.vn", role: "staff", action: "=HYPERLINK(\"http://x\")", detail: "+84 \"gọi\"" }, b: { by: "x@hni23.vn", action: "@SUM(1)", detail: "-5" } } });
  await sb.openCloudAuditLog();
  let csv = "";
  await kit.stub({ Blob: function (parts) { csv = parts.join(""); }, URL: Object.assign(function () {}, { createObjectURL: () => "blob:x", revokeObjectURL() {} }) }, () => sb.exportFilteredAuditLogCsv());
  assert.ok(csv.includes('"Thao tac"')); assert.ok(csv.includes('""gọi""'), "dấu nháy phải nhân đôi");
  const cells = csv.split("\r\n").slice(1).flatMap((l) => l.match(/"(?:[^"]|"")*"/g));
  assert.equal(cells.length, 10);
  for (const c of cells) assert.doesNotMatch(c, /^"[=+@\t\r-]/, c);
});

test("Nhật ký, lỗi trên máy, bản sao lưu: chưa đăng nhập thì nhắc, nhân viên bị chặn, đọc lỗi thì báo lý do", async () => {
  for (const fn of ["openCloudAuditLog", "openClientErrorLog", "openCloudBackupList"]) { kit.clearShown(); await sb[fn](); assert.ok(kit.said("đăng nhập Cloud"), fn); }
  cloud("staff", { audit: { a: auditRows()[0] } });
  for (const fn of ["openCloudAuditLog", "openClientErrorLog", "openCloudBackupList", "openLateSubmitModal"]) { kit.clearShown(); await sb[fn](); assert.ok(kit.shown.length > 0, `${fn} phải báo bị chặn`); }
  cloud("region"); kit.set("fbDb", { ref: () => { throw new Error("permission_denied"); } });
  for (const [fn, id] of [["openCloudAuditLog", "auditLogModal"], ["openClientErrorLog", "clientErrorModal"], ["openCloudBackupList", "cloudBackupModal"]]) { await sb[fn](); assert.match(String($(id).querySelector(".v751-body").innerHTML), /Không đọc được.*permission_denied/s, fn); }
});

const late = (over = {}) => ({ ts: now(), by: "nv.phuong@hni23.vn", mk: "2026-12", dk: "10", slots: "1", reason: "Đã khóa sổ", payload: JSON.stringify({ staffDenoms: [[2]] }), ...over });
test("Số gửi sau khóa sổ: hiện số kê, tải về, xử lý một mục và tất cả; lỗi thì giữ mục lại", async () => {
  const mock = cloud("manager", { lateSubmits: { a: late(), b: late({ dk: "11", slots: "", payload: "hỏng{" }), c: late({ dk: "9", slots: "" }) } });
  kit.set("lateSubItems", { a: late(), b: late({ dk: "11", slots: "", payload: "hỏng{" }), c: late({ dk: "9", slots: "" }) });
  sb.openLateSubmitModal(); const html = String($("lateSubmitModal").querySelector(".v751-body")?.innerHTML || $("lateSubmitModal").innerHTML);
  assert.match(html, /STT 1: kê nộp/); assert.match(html, /không đọc được nội dung/); assert.match(html, /Đã xử lý tất cả \(3\)/);
  const files = [];
  await kit.stub({ downloadBlobFile: (t, n) => files.push([t, n]) }, () => { sb.downloadLateSubmit("a"); sb.downloadLateSubmit("b"); sb.downloadLateSubmit("khong-co"); });
  assert.equal(files.length, 2); assert.equal(JSON.parse(files[0][0]).ngay, "10"); assert.equal(files[1][0], "hỏng{"); assert.match(files[0][1], /ngay10/);
  kit.answers.confirm.push(false); await sb.resolveLateSubmit("a"); assert.ok(await at(mock, "lateSubmits/a"));
  await sb.resolveLateSubmit("a"); assert.ok(!(await at(mock, "lateSubmits/a"))); assert.ok(await at(mock, "lateSubmitsDone/a")); assert.ok(!ev("lateSubItems").a);
  kit.answers.confirm.push(false); await sb.resolveAllLateSubmits(); assert.ok(await at(mock, "lateSubmits/b"));
  const good = ev("fbDb"); kit.set("fbDb", { ref: () => ({ update: async () => { throw new Error("mất mạng"); } }) });
  kit.clearShown(); await sb.resolveAllLateSubmits(); assert.ok(kit.said("Không xóa được: mất mạng")); assert.ok(ev("lateSubItems").b, "lỗi thì không được mất mục"); assert.equal(ev("lateSubmitBusy"), false);
  await sb.resolveLateSubmit("b"); assert.ok(ev("lateSubItems").b); kit.set("fbDb", good);
  await sb.resolveAllLateSubmits(); assert.ok(!(await at(mock, "lateSubmits/b"))); assert.ok(kit.said("Đã xử lý 2 mục"));
  kit.clearShown(); await sb.resolveAllLateSubmits(); assert.equal(kit.shown.length, 0, "hết mục thì không hỏi");
  kit.set("fbDb", null); await sb.resolveLateSubmit("a"); await sb.resolveAllLateSubmits(); assert.ok(kit.said("đăng nhập Cloud"));
});

test("Lỗi trên các máy: gộp lỗi giống nhau, mới nhất lên đầu, xóa hết khi đã xử lý", async () => {
  const mock = cloud("manager", { clientErrors: { a: { msg: "Hỏng X", where: "f:1", ts: 10, by: "a@hni23.vn", ver: "V1" }, b: { msg: "Hỏng X", where: "f:1", at: 20, by: "b@hni23.vn", stack: "tại f", ver: "V2" }, c: { msg: "Hỏng Y", ts: 5 }, d: { where: "không có msg" } } });
  const g = sb.groupClientErrors([null, { msg: "Hỏng X", where: "f:1", ts: 10 }, { msg: "Hỏng Y", ts: 50 }, { msg: "Hỏng X", where: "f:1", at: 20, stack: "s" }]);
  assert.deepEqual(plain(g.map((x) => [x.msg, x.count, x.last, x.stack])), [["Hỏng Y", 1, 50, ""], ["Hỏng X", 2, 20, "s"]]);
  await sb.openClientErrorLog(); const body = () => String($("clientErrorModal").querySelector(".v751-body").innerHTML);
  assert.match(body(), /Hỏng X/); assert.match(body(), /V1, V2/); assert.match(body(), /tại f/);
  kit.answers.confirm.push(false); await sb.clearClientErrorLog(); assert.ok(await at(mock, "clientErrors/a"));
  await sb.clearClientErrorLog(); assert.ok(!(await at(mock, "clientErrors/a")));
  await sb.openClientErrorLog(); assert.match(body(), /Chưa có lỗi nào được ghi nhận/);
  kit.set("fbDb", { ref: () => { throw new Error("mất mạng"); } }); await sb.clearClientErrorLog(); assert.ok(kit.said("Không xóa được: mất mạng"));
});

test("Bản sao lưu Cloud: liệt kê mới trước, khôi phục đúng bản, bản hỏng thì báo và không đụng số liệu", async () => {
  cloud("region", { backupIndex: { "2026-12-10": { createdAt: 1, by: "a@hni23.vn", months: "2026-11,2026-12", size: 2048 }, "2026-12-11": {} }, backups: { "2026-12-10": { payload: "{\"x\":1}" }, "2026-12-11": { payload: 5 } } });
  await sb.openCloudBackupList(); const html = String($("cloudBackupModal").querySelector(".v751-body").innerHTML);
  assert.ok(html.indexOf("11/12/2026") < html.indexOf("10/12/2026")); assert.match(html, /11\/2026, 12\/2026/);
  const got = []; const btn = { disabled: false, isConnected: true };
  const run = (k, b = btn, f = async (...a) => { got.push(a); }) => kit.stub({ callChunkFn: f, File: function (p, n) { this.text = p[0]; this.name = n; } }, () => sb.restoreCloudBackup(k, b));
  await run("2026-12-11"); assert.ok(kit.said("Không tìm thấy bản sao lưu")); await run(""); await run("2026-12-10", { disabled: true }); assert.equal(got.length, 0);
  await run("2026-12-10"); assert.equal(got[0][1], "processJsonFileObject"); assert.equal(got[0][2].text, "{\"x\":1}"); assert.equal(btn.disabled, false);
  await run("2026-12-10", btn, async () => { throw new Error("hỏng"); }); assert.ok(kit.said("Không tải được bản sao lưu: hỏng")); assert.equal(btn.disabled, false);
  let made = 0; const mk = (ok) => ({ maybeRunDailyCloudBackup: async () => { made++; return ok; } });
  await kit.stub(mk(true), () => sb.triggerManualCloudBackupNow(btn)); assert.ok(kit.said("Đã tạo bản sao lưu"));
  await kit.stub(mk(true), () => sb.triggerManualCloudBackupNow({ disabled: true })); assert.equal(made, 1);
  cloud("manager"); await sb.restoreCloudBackup("2026-12-10", btn); await kit.stub(mk(true), () => sb.triggerManualCloudBackupNow(btn)); assert.equal(made, 1, "chỉ Admin được sao lưu tay và khôi phục");
});

// ---- Xung đột & lịch sử ----
test("Xung đột: lưu 1 lần trong 10 phút, gửi lên Cloud, gộp với bản từ máy khác và đếm bản chưa xem", async () => {
  const mock = cloud("manager"); ev("safeStorageSet(CLOUD_CONFLICT_STORAGE_KEY, '[]')"); kit.set("cloudConflictRemoteList", []);
  const cells = [{ k: "vals", key: "ck_dv", s: 0, from: 1, to: 2 }];
  assert.equal(sb.recordDayCellConflicts("2026-12", "12", [], "x"), null);
  const r = sb.recordDayCellConflicts("2026-12", "12", cells, ""); assert.ok(r.id); assert.match(r.reason, /Máy khác/);
  assert.equal(sb.recordDayCellConflicts("2026-12", "12", cells, ""), null);
  await kit.wait(0); assert.equal((await at(mock, `conflicts/2026-12/${r.id}`)).kind, "conflict");
  kit.set("cloudConflictRemoteList", [{ id: r.id }, { id: "may_khac_1", mk: "2026-12", dk: "3", ts: 5 }, null, {}]);
  const all = sb.getAllConflictRecords(); assert.equal(all.length, 2); assert.equal(all[0].onCloud, true); assert.equal(all[1].src, "cloud");
  assert.equal(sb.uploadConflictRecordToCloud({ ...r, id: "SAI ID" }), null); assert.equal(sb.uploadConflictRecordToCloud({ ...r, mk: "2026-99" }), null);
});

test("Tải bản xung đột: lấy tháng này và tháng trước (tháng 1 lùi về tháng 12 năm trước), bản hỏng không làm mất các bản khác", async () => {
  cloud("manager", { conflicts: { "2026-12": { a: { at: 9, dk: 3, by: "x", kind: "conflict", day: "{hỏng" }, b: "rác" }, "2027-01": { c: { at: 10, day: "{\"v\":1}" } } } });
  ev("currentYear = 2027; currentMonth = 1");
  const out = plain(await sb.loadCloudConflictRecords()); ev("currentYear = 2026; currentMonth = 12");
  assert.deepEqual(out.map((x) => [x.id, x.mk, x.kind]), [["c", "2027-01", "backup"], ["a", "2026-12", "conflict"]]); assert.equal(out[1].day, null); assert.deepEqual(out[0].day, { v: 1 });
  kit.set("fbDb", { ref: () => { throw new Error("mất mạng"); } }); assert.equal((await sb.loadCloudConflictRecords()).length, 0);
  cloud("staff"); assert.equal((await sb.loadCloudConflictRecords()).length, 0);
});

test("Dọn lịch sử quá 6 tháng: chỉ xóa bản cũ, không đụng bản mới nằm trong tháng cũ và tháng còn hạn", async () => {
  const t = Date.UTC(2026, 11, 15); const old = t - 300 * DAY;
  const mock = cloud("manager", {
    conflicts: { "2026-01": { a: { at: old }, b: { at: t } }, "2026-12": { c: { at: t } }, rac: { z: 1 } },
    history: { "2026-02": { 5: { h1: { at: old }, h2: { at: t } }, 6: "rác" }, "2026-11": { 1: { h3: { at: t } } } }
  });
  assert.equal(sb.computeRetentionCutoffMonthKey(t, 6), "2026-07"); assert.equal(sb.computeRetentionCutoffMonthKey(Date.UTC(2026, 1, 15), 6), "2025-09");
  const r = await sb.pruneAgedCloudHistoryAndConflicts("HNI23", { nowMs: t });
  assert.deepEqual(plain(r), { conflictsRemoved: 1, historyRemoved: 1 });
  assert.ok(!(await at(mock, "conflicts/2026-01/a"))); assert.ok(await at(mock, "conflicts/2026-01/b")); assert.ok(await at(mock, "history/2026-02/5/h2")); assert.ok(await at(mock, "history/2026-11/1/h3"));
  cloud("staff"); assert.deepEqual(plain(await sb.pruneAgedCloudHistoryAndConflicts("HNI23")), { conflictsRemoved: 0, historyRemoved: 0 });
});

test("Lịch sử một ngày: quá 50 bản thì giữ 40 bản mới nhất; không có thay đổi thì không ghi", async () => {
  const many = Object.fromEntries(Array.from({ length: 51 }, (_, i) => [`k${String(i).padStart(3, "0")}`, { at: i }]));
  const mock = cloud("manager", { history: { "2026-12": { 12: many } } });
  assert.equal(await sb.pruneDayHistory(mock.ref("stores/HNI23/history/2026-12/12")), 11);
  const left = Object.entries(await at(mock, "history/2026-12/12")).filter(([, v]) => v).map(([k]) => k).sort(); assert.equal(left.length, 40); assert.equal(left[0], "k011");
  assert.equal(await sb.pruneDayHistory(mock.ref("stores/HNI23/history/2026-12/12")), 0);
  assert.equal(sb.appendDayHistoryEntry("2026-12", "12", [], "ql"), null); assert.equal(sb.appendDayHistoryEntry("2026-99", "12", [{}], "ql"), null);
});

test("Số chờ gửi quá 5 phút: báo đúng số thay đổi, 15 phút mới nhắc lại, gửi xong thì xóa mốc", () => {
  cloud("manager"); const t = 1e12;
  ev("cloudPendingDirtyKeys.clear(); cloudPendingDirtyKeys.add('2026-12/day/1'); cloudPendingDirtyKeys.add('2026-12/meta'); cloudPendingDirtyKeys.add('__ALL__'); cloudPendingSinceTs = 0; cloudStaleWarnedTs = 0");
  assert.equal(sb.pendingCloudCount(), 2);
  assert.equal(sb.trackPendingAge(t), 0); assert.equal(sb.trackPendingAge(t + 60000), 0); assert.equal(sb.trackPendingAge(t + 6 * 60000), 6);
  assert.ok(kit.said("Còn 2 thay đổi chưa gửi")); kit.clearShown(); sb.trackPendingAge(t + 7 * 60000); assert.equal(kit.shown.length, 0); sb.trackPendingAge(t + 30 * 60000); assert.equal(kit.shown.length, 1);
  ev("cloudPendingDirtyKeys.clear(); cloudInFlightKeys.clear(); cloudForceOverwriteKeys.clear(); cloudPushInFlight = false; cloudPushNeedsRetry = false"); assert.equal(sb.trackPendingAge(t), 0); assert.equal(ev("cloudPendingSinceTs"), 0);
});
