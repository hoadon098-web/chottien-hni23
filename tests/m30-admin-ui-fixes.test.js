"use strict";
// V25.2: lỗi giao diện Admin — giữ khóa khi đổi quyền, giữ số chưa gửi khi bị đăng xuất từ xa, tên thay cho UID, trùng tên đăng nhập, cài đặt thông báo, khôi phục bản sao lưu.
// @seams regionWriteRole, regionToggleLock, regionKickSessions, regionChangeRole, regionCreateAccountFromUIInner, loadRegionRolesList, restoreCloudBackup, openCloudAuditLog, stashUnsentStaffWork, readStaffRescueItems, writeStaffRescueItems, offerStaffRescue, renderGatewayAndNotifyConfigUI, renderGatewayForm, discardGatewayFormEdits, loadGatewaySecretsIntoForm, saveGatewayAndNotifyConfigFromUI, clearGatewayFormEdits, processJsonFileObject, auditLog, addStaffPendingSlot, displayLoginName
const test = require("node:test");
const assert = require("node:assert/strict");
const { makeKit } = require("./helpers/app-kit.js");

const kit = makeKit();
const { sb, ev, $ } = kit;
const ROOT = "stores/HNI23";
const UID = "UIDNV1234567890123456789012";
test.after(() => { sb.stopAccountWatchers(); sb.stopActiveDevicesWatcher(); kit.done(); });
test.beforeEach(() => { kit.reset(); });
const mount = (id, tag = "input") => { if (!$(id)) { const e = sb.document.createElement(tag); e.id = id; sb.document.body.appendChild(e); } return $(id); };
const useSdk = () => ev(`window.firebase = { database: { ServerValue: { TIMESTAMP: 1765000000000 } } }`);
const store = (o) => ({ data: { stores: { HNI23: o } } });

test("Đổi quyền tài khoản đang tạm khóa: vẫn khóa; tài khoản thường thì ghi quyền như cũ", async () => {
  const { mock } = kit.login("region", store({ roles: { [UID]: "off:staff", U2: "staff" }, roleNames: { [UID]: "845010 — Toán" } }));
  assert.equal(await sb.regionWriteRole(UID, "manager", null), true);
  assert.equal(mock.getAt(`${ROOT}/roles/${UID}`), "off:manager");
  assert.equal(await sb.regionWriteRole("U2", "manager", null), false);
  assert.equal(mock.getAt(`${ROOT}/roles/U2`), "manager");
});

test("Hộp hỏi khóa / đăng xuất hiện tên thay cho UID và báo máy còn số chưa gửi", async () => {
  kit.login("region", store({ roles: { [UID]: "staff" }, roleNames: { [UID]: "845010 — Toán" }, devices: { c1: { uid: UID, by: "845010@hni23.local", label: "Chrome quầy 1", pending: 1, pendingDays: "12", month: "2026-12" } } }));
  mount("regionRolesList", "div");
  kit.answers.confirm.push(false, false);
  await sb.regionToggleLock(UID, true); await sb.regionKickSessions(UID);
  const asked = kit.shown.filter(x => x[0] === "confirm").map(x => x[1]);
  assert.equal(asked.length, 2);
  asked.forEach(t => { assert.match(t, /845010 — Toán/); assert.ok(!t.includes(UID)); assert.match(t, /CHƯA gửi[\s\S]*Chrome quầy 1: ngày 12 tháng 12\/2026/); });
});

test("Tài khoản chưa ghi tên: bảng hiện tên đăng nhập; tài khoản mã tạm hiện tên gốc", async () => {
  kit.login("region", store({ roles: { [UID]: "manager" }, lastLogin: { [UID]: { at: 1765000000000, by: "ql.ha@hni23.local" } } }));
  mount("regionRolesList", "div"); await sb.loadRegionRolesList();
  assert.match(kit.text("regionRolesList"), /ql\.ha <span class="cfg-muted">\(chưa ghi tên\)/);
  assert.equal(sb.displayLoginName("845010.tmxbv3vqs@hni23.local"), "845010");
});

test("Tạo tài khoản trùng tên đăng nhập đang dùng: dừng lại, không gọi máy chủ", async () => {
  kit.login("region", store({ roles: { [UID]: "staff" }, roleNames: { [UID]: "845010 — Toán" } }));
  for (const id of ["rrNewUser", "rrNewPw", "rrNewName", "rrNewRole", "rrNewSlot"]) mount(id);
  $("rrNewUser").value = "845010"; $("rrNewPw").value = "MatKhau123"; $("rrNewName").value = "Khác"; $("rrNewRole").value = "staff";
  await sb.regionCreateAccountFromUIInner();
  assert.ok(kit.said("đang được dùng (845010 — Toán)", "alert"), kit.last());
  assert.equal(kit.shown.some(x => x[0] === "confirm"), false);
});

test("Bị đăng xuất từ xa: số chưa gửi được cất theo tên đăng nhập, đăng nhập lại thì đưa về bảng", async () => {
  // Dựng lại máy sạch (như app sau khi đăng xuất), chỉ còn phần số đã cất.
  const wiped = () => { const keep = sb.readStaffRescueItems(); kit.reset(); sb.writeStaffRescueItems(keep); };
  const typed = () => { ev(`db["2026-12"].days[12]`).vals.erp[2] = 1230000; sb.addStaffPendingSlot("2026-12", "12", 2); };
  kit.login("staff", { slot: 2, email: "845010@hni23.local" }); typed();
  assert.equal(sb.stashUnsentStaffWork(), 1);
  // người khác đăng nhập cùng máy: không thấy
  wiped(); kit.login("staff", { slot: 2, uid: "u-khac", email: "nguoi.khac@hni23.local" });
  assert.equal(await sb.offerStaffRescue(), 0); assert.equal(sb.readStaffRescueItems().length, 1);
  // đúng người (kể cả qua mã tạm, UID khác): đưa về bảng
  wiped(); kit.login("staff", { slot: 2, uid: "u-moi", email: "845010.tmxbv3vqs@hni23.local" });
  kit.answers.confirm.push(true); await sb.offerStaffRescue();
  assert.ok(kit.said("1.230.000", "confirm"), kit.last());
  assert.equal(ev(`db["2026-12"].days[12]`).vals.erp[2], 1230000);
  assert.equal(sb.readStaffRescueItems().length, 0);
  // đổi cột rồi mới đăng nhập lại: gửi Quản lý, không ghi vào cột của người khác
  wiped(); kit.login("staff", { slot: 2, email: "845010@hni23.local" }); typed(); sb.stashUnsentStaffWork();
  wiped(); const late = kit.login("staff", { slot: 4, email: "845010@hni23.local" }).mock; useSdk(); await sb.offerStaffRescue();
  assert.equal(Object.keys(late.getAt(`${ROOT}/lateSubmits`) || {}).length, 1, "Quản lý phải nhận được số");
  assert.ok(kit.said("đã gửi cho Quản lý xem", "alert"), kit.last());
  assert.equal(Number(ev(`db["2026-12"].days[12]`).vals.erp[2]) || 0, 0);
});

test("Cài đặt thông báo: vẽ lại không đè ô đang sửa, không đọc được token thì không lưu, bỏ email tự điền", async () => {
  const secrets = { tgBotToken: "111:CU", zaloBotToken: "Z" };
  const { mock } = kit.login("region", store({ notifySecrets: secrets }));
  sb.saveGatewayPublicConfigLocal({ gatewayUrl: "https://gw.test", diffAlertVnd: 200000 }); sb.clearGatewayFormEdits();
  sb.renderGatewayAndNotifyConfigUI(); await sb.loadGatewaySecretsIntoForm({ retryNow: true });
  assert.equal($("inpTgBotToken").value, "111:CU");
  $("inpDiffAlertVnd").value = "50000"; ev(`gwDirtyFields.add("inpDiffAlertVnd")`);
  sb.renderGatewayAndNotifyConfigUI(); assert.equal($("inpDiffAlertVnd").value, "50000");
  // mất kết nối lúc đọc token: từ chối lưu, token trên Cloud còn nguyên
  sb.clearGatewayFormEdits();
  const good = ev("fbDb");
  kit.set("fbDb", { ref: () => ({ once: async () => { throw new Error("mất mạng"); }, set: async () => { throw new Error("không được ghi"); } }) });
  assert.equal(await sb.saveGatewayAndNotifyConfigFromUI(), false); assert.ok(kit.said("CHƯA lưu cài đặt", "alert"));
  kit.set("fbDb", good);
  $("inpZaloChatId").value = "ai.do@hni23.local"; $("inpNotifyEodHour").value = "";
  assert.equal(await sb.saveGatewayAndNotifyConfigFromUI(), true, kit.last());
  assert.equal(mock.getAt(`${ROOT}/notifySecrets/tgBotToken`), "111:CU");
  assert.equal(mock.getAt(`${ROOT}/notifySecrets/zaloChatId`) || "", "");
  assert.equal(sb.getGatewayPublicConfig().eodHourVN, 22);
});

test("Khôi phục bản sao lưu Cloud: chỉ lấy số liệu, không kèm mật khẩu cũ", async () => {
  kit.login("region", store({ backups: { "20261212": { payload: JSON.stringify({ months: {}, auth: { hash: "cu" }, staffAuth: { hash: "cu" } }) } } }));
  let file = null;
  await kit.stub({ processJsonFileObject: async (f) => { file = f; } }, () => sb.restoreCloudBackup("20261212"));
  const got = JSON.parse(await file.text());
  assert.deepEqual(Object.keys(got), ["months"]);
});

test("Nhật ký: xếp mới nhất lên đầu dù khóa dòng khác kiểu, đổi mã kỹ thuật sang tiếng Việt", async () => {
  kit.login("region", store({ audit: { "-Oabc": { ts: 3000, action: "Khóa sổ", detail: "moi", by: "a" }, "1000_ab": { ts: 1000, action: "telegram_webhook_set", detail: "https://x/hook", by: "a" } } }));
  await sb.openCloudAuditLog(); await kit.wait(5);
  const html = sb.document.body.innerHTML + kit.text("cloudAuditModal");
  assert.match(html, /Bật lệnh tra cứu Telegram/); assert.doesNotMatch(html, /telegram_webhook_set|x\/hook/);
  assert.ok(html.indexOf("Khóa sổ") < html.indexOf("Bật lệnh tra cứu Telegram"));
});

test("Số cất gửi Quản lý mà mạng lỗi: vẫn giữ trên máy, không báo đã gửi; lần sau gửi được mới xóa", async () => {
  const wiped = () => { const keep = sb.readStaffRescueItems(); kit.reset(); sb.writeStaffRescueItems(keep); };
  sb.writeStaffRescueItems([]); kit.login("staff", { slot: 2, email: "845010@hni23.local" });
  ev(`db["2026-12"].days[12]`).vals.erp[2] = 7650000; sb.addStaffPendingSlot("2026-12", "12", 2); sb.stashUnsentStaffWork();
  wiped(); kit.login("staff", { slot: 4, email: "845010@hni23.local" }); useSdk();
  const good = ev("fbDb"); let fail = null;
  kit.set("fbDb", { ref: () => ({ set: () => new Promise((_ok, no) => { fail = no; }), push() { return this; } }) });
  const run = sb.offerStaffRescue(); await kit.wait(5);
  assert.equal(sb.readStaffRescueItems().length, 1, "chưa gửi xong thì phải còn trên máy");
  fail(new Error("mất mạng")); await run;
  assert.equal(sb.readStaffRescueItems().length, 1); assert.equal(kit.said("đã gửi cho Quản lý xem", "alert"), false);
  // gửi dở rồi tải lại trang: chữ ký "đã gửi" còn đó nhưng vẫn phải gửi lại
  kit.set("fbDb", { ref: () => ({ set: () => new Promise(() => {}) }) }); sb.offerStaffRescue(); await kit.wait(5);
  kit.set("fbDb", good); await sb.offerStaffRescue();
  assert.equal(sb.readStaffRescueItems().length, 0); assert.ok(kit.said("đã gửi cho Quản lý xem", "alert"), kit.last());
});
