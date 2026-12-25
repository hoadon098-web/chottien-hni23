"use strict";
// V23.2: mật khẩu mở app / mật khẩu nhân sự, phím tắt, menu, in ra máy in / PDF và sao lưu tháng cũ.
// @seams exportJSON, openMonthSearchModal, performAppUndo, performAppRedo, jumpToToday, isPinnedPersonalStaffAccount, isStaffSlotSoftLocked, autoSignOutPersonalStaffAfterPrint, blockStaffSlipIfMissing
const test = require("node:test");
const assert = require("node:assert/strict");
const { makeKit, fakeDir } = require("./helpers/app-kit.js");

const kit = makeKit();
const { sb, ev, $, wait, setVal } = kit;
test.after(() => kit.done());
test.beforeEach(() => {
  kit.reset();
  sb.saveAuthConfig(null); sb.saveStaffAuthConfig(null);
  for (const k of ["app_pw", "app_unlock", "staff_pw"]) sb.resetPwFail(k);
  sb.document.body.classList.remove("app-locked", "printing-handover", "printing-staff-slip");
  ev("syncedDirHandle = null; isUnlockingAnim = false;");
});
const isOpen = (id) => $(id).classList.contains("open");
const setAppPw = (pw, extra = {}) => sb.saveAuthConfig({ salt: "s", hash: sb.hashAppPassword ? sb.hashAppPassword(pw, "s") : sb.hashPassword(pw, "s"), hint: "mèo", idleMinutes: 0, dailyMode: false, ...extra });
const setStaffPw = (pw) => sb.saveStaffAuthConfig({ salt: "s", hash: sb.hashStaffPassword(pw, "s"), hint: "chó" });

test("Khóa app: bấm nút có hiệu ứng rồi khóa; sai 5 lần bị chặn 30 giây; đúng thì mở", async () => {
  setAppPw("Bimat123");
  await kit.stub({ matchMedia: () => ({ matches: true, addEventListener() {}, removeEventListener() {} }) }, () => sb.lockAppNowAnimated());
  assert.ok(sb.document.body.classList.contains("app-locked"), "máy tắt hiệu ứng thì khóa ngay");
  assert.equal($("unlockHint").textContent, "Gợi ý: mèo");
  for (let i = 0; i < 5; i++) { setVal("unlockPwInput", "sai"); sb.submitUnlock(); }
  assert.match($("unlockErr").textContent, /tạm khóa/);
  setVal("unlockPwInput", "Bimat123"); sb.submitUnlock();
  assert.match($("unlockErr").textContent, /vui lòng đợi \d+ giây/, "đang bị chặn thì đúng mật khẩu cũng phải đợi");
  sb.resetPwFail("app_unlock");
  setVal("unlockPwInput", "Bimat123"); sb.submitUnlock();
  await wait(480);
  assert.equal(sb.document.body.classList.contains("app-locked"), false);
  sb.lockAppNowAnimated();
  assert.ok($("btnLockNow").classList.contains("lk-closing"));
  await wait(400);
  assert.ok(sb.document.body.classList.contains("app-locked"));
  // Mật khẩu bị gỡ ở máy khác khi đang khóa: bấm mở là vào được luôn
  sb.saveAuthConfig(null); sb.submitUnlock();
  assert.equal(sb.document.body.classList.contains("app-locked"), false);
});

test("Để yên quá số phút đã đặt thì app tự khóa", async () => {
  setAppPw("Bimat123", { idleMinutes: 0.0005 });
  sb.resetIdleTimer();
  await wait(60);
  assert.ok(sb.document.body.classList.contains("app-locked"));
});

test("Đổi mật khẩu mở app: sai mật khẩu cũ, bị chặn, đổi mỗi gợi ý, tắt theo ngày phải có mật khẩu mới", async () => {
  setAppPw("Bimat123");
  sb.openPwModal();
  assert.ok(isOpen("pwModal"));
  setVal("pwOldInput", "sai"); sb.savePasswordSettings();
  assert.match($("pwModalMsg").textContent, /Mật khẩu hiện tại không đúng! \(còn 4 lần thử\)/);
  for (let i = 0; i < 4; i++) sb.savePasswordSettings();
  assert.match($("pwModalMsg").textContent, /tạm khóa trong 30 giây/);
  sb.savePasswordSettings();
  assert.match($("pwModalMsg").textContent, /vui lòng đợi/);
  sb.resetPwFail("app_pw");
  setVal("pwOldInput", "Bimat123"); setVal("pwNewInput", ""); setVal("pwConfirmInput", ""); setVal("pwHintInput", "gợi ý mới");
  sb.savePasswordSettings();
  assert.equal(sb.getAuthConfig().hint, "gợi ý mới");
  assert.ok(kit.said("giữ nguyên mật khẩu hiện tại"));
  await sb.removePassword(); // ô mật khẩu cũ đã xóa sau khi lưu
  assert.ok(sb.getAuthConfig(), "sai mật khẩu thì không tắt được khóa");
  for (let i = 0; i < 6; i++) { setVal("pwOldInput", "sai"); await sb.removePassword(); }
  assert.match($("pwModalMsg").textContent, /vui lòng đợi/);
  sb.resetPwFail("app_pw");
  setVal("pwOldInput", "Bimat123"); await sb.removePassword();
  assert.equal(sb.getAuthConfig(), null);
});

test("Mật khẩu nhân sự: đặt mới, đổi, sai nhiều lần bị chặn, tắt", async () => {
  sb.openStaffPwModal();
  setVal("staffPwNewInput", "123"); setVal("staffPwConfirmInput", "123"); sb.saveStaffPassword();
  assert.match($("staffPwModalMsg").textContent, /ít nhất 6 ký tự/);
  setVal("staffPwNewInput", "NhanSu99"); sb.saveStaffPassword();
  assert.match($("staffPwModalMsg").textContent, /không khớp/);
  sb.openCloudSyncModal();
  setVal("staffPwConfirmInput", "NhanSu99"); sb.saveStaffPassword();
  sb.closeCloudSyncModal();
  const cfg = sb.getStaffAuthConfig();
  assert.ok(sb.verifyStaffPasswordHash("NhanSu99", cfg.salt, cfg.hash));

  sb.openStaffPwModal();
  setVal("staffPwOldInput", "sai"); sb.saveStaffPassword();
  assert.match($("staffPwModalMsg").textContent, /còn 4 lần thử/);
  for (let i = 0; i < 5; i++) sb.saveStaffPassword();
  assert.match($("staffPwModalMsg").textContent, /vui lòng đợi/);
  await sb.removeStaffPassword();
  assert.match($("staffPwModalMsg").textContent, /vui lòng đợi/);
  sb.resetPwFail("staff_pw");
  await sb.removeStaffPassword();
  assert.match($("staffPwModalMsg").textContent, /mới tắt được khóa/);
  setVal("staffPwOldInput", "NhanSu99"); setVal("staffPwNewInput", ""); setVal("staffPwHintInput", "tên con"); sb.saveStaffPassword();
  assert.equal(sb.getStaffAuthConfig().hint, "tên con");

  // Mở khóa phần nhân sự
  sb.openStaffUnlockModal();
  assert.equal($("staffUnlockHint").textContent, "Gợi ý: tên con");
  for (let i = 0; i < 5; i++) { setVal("staffUnlockInput", "sai"); sb.submitStaffUnlock(); }
  sb.submitStaffUnlock();
  assert.match($("staffUnlockErr").textContent, /vui lòng đợi/);
  sb.resetPwFail("staff_pw");
  setVal("staffUnlockInput", "NhanSu99"); sb.submitStaffUnlock();
  assert.ok(kit.said("Đã mở khóa tất cả các phần Quản lý"));
  sb.lockStaffConfig();
  assert.equal(ev("staffConfigUnlocked"), false);

  setVal("staffPwOldInput", "NhanSu99"); await sb.removeStaffPassword();
  assert.equal(sb.getStaffAuthConfig(), null);
  sb.openStaffUnlockModal();
  assert.equal(ev("staffConfigUnlocked"), true, "chưa đặt mật khẩu thì mở luôn");
  ev("staffConfigUnlocked = false"); sb.submitStaffUnlock();
  assert.equal(ev("staffConfigUnlocked"), true);
});

test("Mật khẩu nhân sự lưu kiểu cũ (v1, v2) vẫn mở được", () => {
  const v1 = sb.sha256Hex("HNI23_STAFF_SALT::s::Cu123456");
  assert.equal(sb.verifyStaffPasswordHash("Cu123456", "s", v1), true);
  assert.equal(sb.verifyStaffPasswordHash("khac", "s", v1), false);
  const v2 = sb.deriveStretchedHashV2("HNI23_STAFF_SALT", "Cu123456", "s");
  assert.equal(sb.verifyStaffPasswordHash("Cu123456", "s", v2), true);
  assert.equal(sb.verifyStaffPasswordHash("Cu123456", "s", ""), false);
});

test("Phím tắt: Ctrl+S lưu, Ctrl+K tìm, Ctrl+Z / Ctrl+Y hoàn tác, Alt+T về hôm nay", async () => {
  const called = [];
  await kit.stub({ exportJSON: () => called.push("json"), openMonthSearchModal: () => called.push("search"), performAppUndo: () => called.push("undo"), performAppRedo: () => called.push("redo"), jumpToToday: () => called.push("today") }, async () => {
    const press = (key, init = {}) => kit.key("keydown", { key, ctrlKey: true, ...init });
    assert.equal(press("s").defaultPrevented, true);
    press("k"); press("z"); press("y"); press("Z", { shiftKey: true });
    kit.key("keydown", { key: "t", altKey: true });
    await wait(20);
    assert.deepEqual(called.filter(x => x !== "json" && x !== "search").sort(), ["redo", "redo", "today", "undo"]);
    ev("managerPreviewStaffMode = true"); press("s");
    assert.ok(kit.said("chế độ Xem thử (Sandbox)"));
    ev("managerPreviewStaffMode = false");
    kit.login("staff");
    press("s");
    assert.ok(kit.said("Đã lưu & đồng bộ dữ liệu lên Cloud (Ctrl + S)"));
  });
  assert.ok(ev("__saveDBCalls").includes("2026-12/day/12"), "NV bấm Ctrl+S chỉ ghi ngày đang mở");
});

test("Menu thao tác trong ngày: bấm mở, bấm lại đóng", () => {
  const id = sb.document.querySelector(".day-action-menu")?.id;
  if (!id) sb.renderApp();
  const menu = sb.document.querySelector(".day-action-menu");
  const e = new sb.KeyboardEvent("click");
  sb.toggleDayActionMenu(menu.id, e);
  assert.ok(menu.classList.contains("open"));
  assert.ok(e.propagationStopped);
  sb.toggleDayActionMenu(menu.id, e);
  assert.equal(menu.classList.contains("open"), false);
});

test("In 2 giấy nộp tiền MB: đóng các hộp đang mở, đặt khổ giấy 210×148 rồi in", () => {
  let printed = 0;
  sb.print = () => { printed++; };
  for (const id of ["staffPopupBackdrop", "summaryPopupBackdrop", "monthSettingsModal", "handoverModal", "staffSlipModal"]) $(id).classList.add("open");
  sb.printSlips();
  assert.equal(printed, 1);
  for (const id of ["staffPopupBackdrop", "summaryPopupBackdrop", "monthSettingsModal", "handoverModal", "staffSlipModal"]) assert.equal(isOpen(id), false, id);
  assert.match($("dynamic-print-page-style").textContent, /210mm 148mm/);
  kit.login("staff");
  sb.printSlips();
  assert.equal(printed, 1, "tài khoản NV không in được giấy nộp ngân hàng");
  sb.dispatchEvent({ type: "afterprint" });
  assert.equal($("dynamic-print-page-style").textContent, "", "in xong trả khổ giấy về mặc định");
});

test("Điện thoại không mở được hộp thoại in: hướng dẫn mở bằng Chrome / Safari", async () => {
  const env = (o) => ({ isIOS: false, isAndroid: false, isMobile: true, inAppName: "", iosStandalone: false, ...o });
  sb.location.href = "https://chottien.example/app#x";
  assert.match(sb.hniOpenInSystemBrowserUrl(env({ isAndroid: true })), /^intent:\/\/chottien\.example\/app#Intent;scheme=https;package=com\.android\.chrome/);
  assert.equal(sb.hniOpenInSystemBrowserUrl(env({ isIOS: true })), "x-safari-https://chottien.example/app");
  assert.equal(sb.hniOpenInSystemBrowserUrl(env({})), "");
  sb.hniShowMobilePrintHelp(env({ isIOS: true, inAppName: "Zalo" }));
  await wait(5);
  assert.ok(kit.said("bên trong Zalo"));
  assert.equal(sb.location.href, "x-safari-https://chottien.example/app");
  sb.location.href = "file:///app.html";
  assert.equal(sb.hniOpenInSystemBrowserUrl(env({ isIOS: true })), "");
  sb.hniShowMobilePrintHelp(env({ isIOS: true, iosStandalone: true }));
  assert.ok(kit.said("đã thêm vào Màn hình chính", "alert"));
  sb.location.href = "https://example.test/";
});

test("In qua PDF: gom CSS bản in, cắt trang không ngang dòng, chia sẻ hoặc tải về; lỗi thì báo", async () => {
  class CSSMediaRule { constructor(m, rules) { this.media = { mediaText: m }; this.cssRules = rules; this.cssText = `@media ${m}{}`; } }
  class CSSPageRule { constructor() { this.cssText = "@page{}"; } }
  const rule = (t) => ({ cssText: t });
  const sheets = [
    { media: { mediaText: "" }, cssRules: [rule(".a{}"), new CSSMediaRule("print", [rule(".in-print{}")]), new CSSMediaRule("screen", [rule(".x{}")]), new CSSMediaRule("(min-width:1px)", []), new CSSPageRule()] },
    { media: { mediaText: "screen" }, cssRules: [rule(".only-screen{}")] },
    { get cssRules() { throw new Error("CSS từ web khác"); } }
  ];
  const shots = [], shared = [];
  const html2canvas = async (_b, o) => { shots.push(o); return { width: 10, height: 10, toDataURL: () => "data:image/jpeg;base64,AAEC" }; };
  sb.document.styleSheets = sheets;
  await kit.stub({ CSSMediaRule, CSSPageRule, html2canvas, print: () => {} }, async () => {
    sb.navigator.canShare = () => true;
    sb.navigator.share = async (o) => { shared.push(o.files[0].name); };
    const snap = sb.snapshotPrintPage();
    assert.ok(snap.css.includes(".in-print{}") && snap.css.includes(".a{}") && snap.css.includes("min-width"));
    assert.ok(!snap.css.includes(".x{}") && !snap.css.includes(".only-screen{}") && !snap.css.includes("@page"));
    sb.hniPrintViaPdf();
    await wait(150);
    assert.ok(shots.length >= 1);
    assert.match(shared[0], /^HNI23-in-\d{4}-\d{4}\.pdf$/);
    sb.navigator.canShare = undefined;
    sb.document._clickedElements.length = 0;
    sb.hniShowMobilePrintHelp({ isIOS: true, isAndroid: false, isMobile: true, inAppName: "", iosStandalone: false }, snap);
    await wait(150);
    assert.match(sb.document._clickedElements[0].download, /\.pdf$/, "máy không chia sẻ được file thì tải PDF về");
  });
  // Chưa có html2canvas: tự nạp file; nạp lỗi thì báo cách khác
  const p = sb.hniPrintViaPdf();
  assert.equal(p, undefined);
  await wait(10);
  const sc = sb.document.head.childNodes.filter(n => n.localName === "script").at(-1);
  assert.match(String(sc.src), /html2canvas/);
  sc.onerror();
  await wait(10);
  assert.ok(kit.said("Không tạo được bản in PDF trên máy này"));
  sb.hniPrintViaPdf(); await wait(10);
  const sc2 = sb.document.head.childNodes.filter(n => n.localName === "script").at(-1);
  sc2.onload(); await wait(10);
  delete sb.navigator.canShare; delete sb.navigator.share;
  sb.document.styleSheets = [];
});

test("Xuất phiếu / biên bản bàn giao khi đang gắn thư mục: ghi vào thư mục, ghi lỗi thì tải về máy", async () => {
  ev(`{ const d = ensureMonth().days[12]; d.vals.erp[0] = 500000; d.staffDenoms[0] = [1,0,0,0,0,0,0,0,0]; }`);
  const dir = fakeDir("Kho"); kit.set("syncedDirHandle", dir);
  sb.openHandoverModal ? await sb.openHandoverModal(12) : null;
  const realBlock = sb.blockStaffSlipIfMissing;
  sb.blockStaffSlipIfMissing = () => false; // phiếu đủ điều kiện in
  sb.exportHandoverExcel(); await wait(10);
  sb.openStaffSlipModal(12, 0); sb.exportStaffSlipExcel(); await wait(10);
  const names = [...dir.files.keys()];
  assert.ok(names.some(n => n.startsWith("So_Ban_Giao_")), names.join());
  assert.ok(names.length === 2, names.join());
  assert.ok(kit.said("vào thư mục [Kho]"));
  kit.set("syncedDirHandle", fakeDir("Hong", {}, { failWrite: true }));
  sb.document._clickedElements.length = 0;
  sb.exportHandoverExcel(); sb.exportStaffSlipExcel(); await wait(10);
  assert.equal(sb.document._clickedElements.filter(x => /\.xls$/.test(x.download)).length, 2);
  sb.closeStaffSlipModal(); sb.closeHandoverModal();
  sb.blockStaffSlipIfMissing = realBlock;
});

test("NV đã chốt in phiếu xong: tự đăng xuất tài khoản cá nhân; trình duyệt không báo in xong vẫn chạy", async () => {
  kit.login("staff", { slot: 0 });
  ev(`{ const d = ensureMonth().days[12]; d.vals.erp[0] = 500000; d.staffDenoms[0] = [1,0,0,0,0,0,0,0,0]; d.staffConfirms[0] = { ts: 5, time: "20:00" }; }`);
  const out = [];
  let media = true;
  await kit.stub({ print: () => {}, isPinnedPersonalStaffAccount: () => true, isStaffSlotSoftLocked: () => true, blockStaffSlipIfMissing: () => false, autoSignOutPersonalStaffAfterPrint: (n) => out.push(n),
    matchMedia: (q) => ({ matches: q === "print" && media, addEventListener() {}, removeEventListener() {} }) }, async () => {
    sb.openStaffSlipModal(12, 0);
    sb.printStaffSlipSheet();
    sb.dispatchEvent({ type: "afterprint" });
    await wait(180);
    assert.equal(out.length, 1);
    assert.match(out[0], /Phương/);
    // Máy không bắn sự kiện in xong: chờ hết chế độ in rồi vẫn đăng xuất
    sb.openStaffSlipModal(12, 0);
    sb.printStaffSlipSheet();
    setTimeout(() => { media = false; }, 100);
    await wait(2600);
    assert.equal(out.length, 2);
  });
});

function oldMonth(mk) {
  const [y, m] = mk.split("-").map(Number);
  ev(`{ const keep = [currentYear, currentMonth]; currentYear = ${y}; currentMonth = ${m}; const mm = ensureMonth(); mm.days[3].vals.erp[0] = 1000000; mm.days[3].cardItems = Array.from({length: 40}, (_, i) => ({ id: "c" + i, key: "vnpay", staffIdx: 0, amount: 1000, detail: "x".repeat(80) })); [currentYear, currentMonth] = keep; }`);
}

test("Dọn tháng cũ: tự tải bản sao lưu trước khi nén, số chốt tiền giữ nguyên", async () => {
  oldMonth("2026-05"); oldMonth("2026-06");
  assert.equal(sb.monthHasLocalData("2026-05"), true);
  sb.pruneAllOldMonthsUI();
  await wait(60);
  assert.ok(kit.said("Đã nén 2 tháng cũ"), JSON.stringify(kit.shown));
  assert.equal(sb.document._clickedElements.filter(x => /Sao_Luu_Thang_HNI23_2026-0[56]/.test(x.download)).length, 2);
  assert.equal(ev(`db["2026-05"].days[3].vals.erp[0]`), 1000000);
  kit.clearShown();
  sb.pruneAllOldMonthsUI(); await wait(20);
  assert.ok(kit.said("đã được nén gọn"));
});

test("Mở app: tháng cũ đã sao lưu thì tự nén; Cloud gần đầy thì hiện cảnh báo", async () => {
  oldMonth("2026-05");
  const day = JSON.parse(JSON.stringify(ev(`db["2026-05"]`)));
  kit.login("region", { data: { stores: { HNI23: { months: { "2026-05": day } } } } });
  const fetchKeys = async () => ({ ok: true, json: async () => ({ "2026-05": true, "2026-12": true, "rác": true }) });
  sb.markMonthBackedUp("2026-05");
  ev("autoPruneBootDone = false");
  await kit.stub({ fetch: fetchKeys }, async () => {
    assert.deepEqual([...(await sb.refreshCloudMonthKeys())], ["2026-05", "2026-12"]);
    await sb.maybeAutoPruneOldMonthsOnBoot();
  });
  assert.ok(Number(ev(`db["2026-05"].prunedAt`)) > 0);
  await kit.stub({ fetch: async () => ({ ok: false }) }, async () => assert.equal(await sb.refreshCloudMonthKeys(), null));
  sb.recordCloudMonthSize("2026-12", { x: 1 });
  ev(`{ const u = getCloudUsageInfo(); u.monthKeys = ["2026-05","2026-12"]; u.months = { "2026-05": 500*1024*1024, "2026-12": 450*1024*1024 }; saveCloudUsageInfo(u); }`);
  sb.localStorage.removeItem(ev("MONTH_BACKUP_SNOOZE_KEY"));
  sb.renderMonthBackupBanner();
  assert.match(kit.text("monthBackupBannerText"), /Firebase Cloud sắp đầy/);
  sb.openMonthBackupModal(); await wait(20);
  assert.match($("monthBackupModal").innerHTML, /gói miễn phí 1 GB/);
  await sb.downloadBannerMonthBackup(); await wait(30);
  assert.ok(kit.said("Tháng 12/2026 chưa có dữ liệu để sao lưu"), "tháng đang trống thì báo, không tải file rỗng");
});
