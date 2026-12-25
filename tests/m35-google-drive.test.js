"use strict";
// V26.0: tự lưu báo cáo cuối ngày (Excel) và bản sao lưu đêm (.zip) lên Google Drive.
const test = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");
const { pathToFileURL } = require("node:url");
const { makeKit } = require("./helpers/app-kit.js");
const { SCOPE, CB, FOLDER, vnMs, day, loadGateway, unzip, makeWorld } = require("./helpers/drive-world.js");

const kit = makeKit();
test.after(() => { kit.sb.detachCloudListeners(); kit.done(); });
test.beforeEach(() => kit.reset());

let gw;
test.before(async () => { gw = await loadGateway(); });
test.beforeEach(() => gw.clearTokenCacheForTest());

test("23:15 lưu báo cáo Excel vào thư mục Tháng/Ngày; số không đổi thì không ghi lại; sáng sau số đổi thì thay đúng file cũ", async () => {
  const w = makeWorld();
  assert.equal((await w.cron("23:00")).skipped, "OUTSIDE_WINDOW");
  const r = await w.cron("23:15");
  assert.equal(r.ok, true);
  assert.deepEqual(w.paths(), ["Chot tien HNI23/2026-12/2026-12-25/HNI23_BaoCao_2026-12-25.xlsx"]);
  const x = unzip(w.file(/xlsx$/));
  assert.match(x["xl/workbook.xml"], /Tổng kết.*Chi tiết.*Doanh thu &amp; thẻ.*Tiền mặt/);
  const s1 = x["xl/worksheets/sheet1.xml"];
  assert.match(s1, /BÁO CÁO CUỐI NGÀY 25\/12\/2026/);
  assert.match(s1, /Khách &lt;A&gt; &amp; B/);
  // An: 5.000.000 − 1.000.000 + 300.000 = 4.300.000 phải nộp, đếm 8×500k + 200k + 100k = 4.300.000 -> khớp.
  const row = /<row r="4"[^>]*>(.*?)<\/row>/.exec(s1)[1];
  assert.deepEqual([...row.matchAll(/<v>(-?\d+)<\/v>/g)].map(m => Number(m[1])), [1, 4000000, 300000, 4300000, 4300000, 0]);
  assert.match(s1, /TỔNG CỘNG.*<v>6300000<\/v>.*<v>6300000<\/v>.*<v>0<\/v>/);
  assert.equal((await w.cron("23:30")).processed[0].jobs[0].skipped, "UNCHANGED");
  await w.backup("2026-12-26");
  w.db.stores.HNI23.months["2026-12"].days[25] = day({ vals: { erp: [7000000] } });
  assert.equal((await w.cron("05:00", "2026-12-26")).ok, true);
  assert.equal(w.paths().filter(p => /xlsx$/.test(p)).length, 1);
  assert.match(unzip(w.file(/xlsx$/))["xl/worksheets/sheet1.xml"], /<v>7000000<\/v>/);
});

test("Ngày trống không tạo file; đọc Firebase lỗi thì không ghi báo cáo sai; có Hóa đơn 098 thì thêm 1 trang", async () => {
  const w = makeWorld({ months: {} });
  assert.equal((await w.cron("23:15")).processed[0].jobs[0].skipped, "EMPTY_DAY");
  const bad = makeWorld();
  bad.dbDown = /days\/25$/;
  assert.equal((await bad.cron("23:15")).ok, false);
  assert.equal(bad.paths().length, 0);
  assert.match(bad.db.gatewayDrive.HNI23.lastError, /Chưa đọc được số liệu/);
  const sheets = gw.buildDayReportSheets({ storeName: "HNI23", dateStr: "", stamp: "", monthStaff: [], dayObj: { note: "Ghi chú", hd098: { rows: [{ code: "A", name: "Phí", qty: 1, amt: 1000 }] } } });
  assert.deepEqual(sheets.map(s => s.name), ["Tổng kết", "Hóa đơn 098"]);
  // Số lấy từ ảnh màn hình thật của app: 16 lượt, 160.000 đ có VAT -> đơn giá 9.091, chưa VAT 145.455, thuế 14.545.
  const hd = gw.buildDayReportSheets({ dateStr: "24/12/2026", dayObj: { hd098: { rows: [{ name: "Khách hàng yêu cầu do mất, hỏng sim", qty: 16, amt: 160000 }] } } }).find(s => s.name === "Hóa đơn 098").rows.map(r => r.map(c => c.v));
  assert.deepEqual(hd[3], [1, "Khách hàng yêu cầu do mất, hỏng sim", "Cái", 16, 9091, 145455, 10, 14545, 160000]);
  assert.deepEqual(hd[4], ["TỔNG CỘNG", 145455, "", 14545, 160000]);
});

test("Trang CK dịch vụ và Doanh thu & thẻ: ghi rõ khoản nào của ai, khoản chưa nhận, phần nhập tay không có chi tiết", async () => {
  const pure = await import(pathToFileURL(path.resolve(__dirname, "../src/js/modules/pure/ckdv-merge.js")).href);
  const items = [{ date: "25/12/2026 10:00", counterAcc: "111", ref: "FT001", desc: "KH A tra cuoc", amount: 300000 }, { date: "25/12/2026 11:00", counterAcc: "222", ref: "FT002", desc: "KH B", amount: 200000 }, { date: "25/12/2026 12:00", counterAcc: "333", ref: "FT003", desc: "KH C", amount: 90000 }];
  const id = (i) => pure.ckItemBaseId(items[i]);
  const dayObj = {
    vals: { erp: [5000000, 2000000], payoo: [700000, 0], onepay: [0, 150000], ck_dv: [300000, 250000] },
    ckDvReport: { items, excludedItems: [{ ref: "FT009", amount: 5000, reason: "Nộp CRM" }] }, ckClaims: [[id(0)], [id(1)]],
    cardItems: [{ id: "c1", key: "payoo", staffIdx: 0, amount: 700000, detail: "Phiếu 01" }], sharedReports: { card: { fileName: "the.xlsx", uploadedAt: Date.UTC(2026, 11, 25, 14, 51), by: "Quản lý" } }, cardPool: [{ id: "c2", key: "vnpay", owner: 1, ownerName: "Bình", amount: 40000, detail: "Phiếu 02" }]
  };
  const sheets = gw.buildDayReportSheets({ storeName: "HNI23", dateStr: "", stamp: "", monthStaff: [{ name: "An" }, { name: "Bình" }], dayObj });
  assert.deepEqual(sheets.map(s => s.name), ["Tổng kết", "Chi tiết", "CK dịch vụ", "Thanh toán thẻ", "Doanh thu & thẻ", "Tiền mặt"]);
  const grid = (n) => sheets.find(s => s.name === n).rows.map(r => r.map(c => c && c.v));
  const ck = grid("CK dịch vụ");
  const has = (g, ...cells) => assert.ok(g.some(r => cells.every(c => r.includes(c))), cells.join(" | "));
  // Bảng trên cùng giống cửa sổ của app, giữ thứ tự của file ngân hàng; tổng theo NV nằm bên dưới.
  assert.deepEqual(ck[2], ["STT", "Ngày GD", "TK đối ứng", "Bút toán", "Mô tả giao dịch", "Ghi có (VNĐ)", "NV nhận"]);
  assert.deepEqual(ck[3], [1, "25/12/2026 10:00", "111", "FT001", "KH A tra cuoc", 300000, "An"]);
  has(ck, 2, "FT002", "Bình");
  has(ck, 3, "FT003", "Chưa có người nhận");
  has(ck, "Tổng Ghi có (3 GD)", 590000);
  has(ck, "Tổng NV nhập trong bảng chốt", 550000, "Lệch -40.000 đ");
  has(ck, "Nộp CRM", "FT009", 5000);
  has(ck, "An", 1, 300000, "Khớp");
  has(ck, "Bình", 1, 200000, "Bảng chốt ghi 250.000 đ, lệch +50.000 đ");
  has(ck, "Chưa có người nhận", 1, 90000);
  const card = grid("Doanh thu & thẻ");
  assert.deepEqual(card.find(r => r[0] === "Doanh thu bán máy (ERP)"), ["Doanh thu bán máy (ERP)", 5000000, 2000000, 7000000]);
  assert.deepEqual(card.find(r => r[0] === "Tổng thanh toán thẻ"), ["Tổng thanh toán thẻ", 700000, 150000, 850000]);
  assert.deepEqual(card.find(r => r[0] === "Thẻ không có khoản chi tiết"), ["Thẻ không có khoản chi tiết", 0, 150000, 150000]);
  // Trang Thanh toán thẻ trình bày như cửa sổ của app: khoản chưa vào bảng lên trước, có dòng tổng.
  const cards = grid("Thanh toán thẻ");
  assert.equal(cards[1][0], "Ngày . File Thẻ mới nhất: the.xlsx, nạp lúc 21:51 bởi Quản lý");
  assert.deepEqual(cards.slice(2, 6), [
    ["STT", "Hình thức", "Nội dung / chi tiết giao dịch", "Số tiền", "NV đang giữ", "Ghi chú"],
    [1, "VNPay", "Phiếu 02", 40000, "Chưa có người nhận (báo cáo ghi: Bình)", "Chưa vào bảng"],
    [2, "Payoo", "Phiếu 01", 700000, "An", ""],
    ["Tổng 2 khoản thẻ trong ngày", 740000, "", ""]
  ]);
  // NV xin nhận khoản thẻ còn chờ duyệt: tính cho người xin nhận, có ghi chú.
  dayObj.cardPool[0].owner = -1;
  dayObj.cardClaims = [[], [{ id: "c2", ts: 1 }]];
  const again = gw.buildDayReportSheets({ monthStaff: [{ name: "An" }, { name: "Bình" }], dayObj }).find(s => s.name === "Thanh toán thẻ").rows.map(r => r.map(c => c && c.v));
  has(again, "Bình", "VNPay", 40000, "Chờ duyệt");
});

test("Báo cáo CK DV do NV nạp mà máy Quản lý chưa gộp thì vẫn có trong báo cáo", () => {
  const shared = { payload: JSON.stringify({ ckDvReport: { uploadedAt: 5, items: [{ ref: "FT1", amount: 1000 }] } }), updatedAt: 9 };
  assert.equal(gw.mergeCronDay({ payload: "{}" }, null, shared).ckDvReport.items.length, 1);
  const own = { payload: JSON.stringify({ ckDvReport: { uploadedAt: 8, items: [] } }) };
  assert.equal(gw.mergeCronDay(own, null, shared).ckDvReport.uploadedAt, 8);
});

test("05:00 chép bản sao lưu đêm thành .zip: đủ số từng tháng, bỏ token Telegram, mỗi ngày 1 bản", async () => {
  const w = makeWorld();
  await w.backup("2026-12-26");
  const r = await w.cron("05:00", "2026-12-26");
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.ok(w.paths().includes("Chot tien HNI23/2026-12/2026-12-25/HNI23_SaoLuu_2026-12-25.zip"));
  const z = unzip(w.file(/zip$/));
  assert.deepEqual(JSON.parse(z["months/2026-12.json"]).data, w.db.stores.HNI23.months["2026-12"]);
  assert.equal(JSON.parse(z["manifest.json"]).data.roles.ad, "region");
  assert.ok(!JSON.stringify(z).includes("BOT-BI-MAT"));
  assert.ok(!JSON.stringify(z).includes("refreshToken"));
  assert.ok(w.paths().includes("Chot tien HNI23/2026-12/2026-12-25/HNI23_DuLieuChotTien_2026-12-25.json"));
  assert.equal(w.paths().filter(p => p.startsWith("Chot tien HNI23/2026-12/2026-12-25/")).length, 3);
  assert.equal((await w.cron("06:00", "2026-12-26")).processed[0].jobs[1].skipped, "ALREADY_SAVED");
  assert.equal((await w.cron("06:15", "2026-12-26")).skipped, "OUTSIDE_WINDOW");
});

test("Sao lưu sáng mùng 1 nằm trong thư mục ngày cuối của tháng trước, năm trước", async () => {
  const w = makeWorld();
  await w.backup("2027-01-01");
  assert.equal((await w.cron("05:00", "2027-01-01")).ok, true);
  assert.ok(w.paths().includes("Chot tien HNI23/2026-12/2026-12-31/HNI23_SaoLuu_2026-12-31.zip"), w.paths().join());
  assert.ok(w.paths().every(p => /\/2026-12\/(2026-12-31|Sao luu thang)\//.test(p)));
});

const JSON_NOV = "Chot tien HNI23/2026-11/Sao luu thang/HNI23_DuLieuChotTien_2026-11.json", JSON_DEC = JSON_NOV.replaceAll("2026-11", "2026-12");
const monthFiles = (w) => w.paths().filter(p => p.includes("Sao luu thang")).sort();
const readMonth = (w, mk) => JSON.parse(w.file(new RegExp(`^HNI23_DuLieuChotTien_${mk}\\.json$`)).toString());

test("23:00 ngày cuối tháng lưu file sao lưu JSON của cả tháng; số gửi sau 23:00 vẫn được cập nhật vào file", async () => {
  const w = makeWorld();
  const days = w.db.stores.HNI23.months["2026-12"].days;
  assert.equal((await w.cron("23:00", "2026-12-30")).skipped, "OUTSIDE_WINDOW");
  assert.equal((await w.cron("22:45", "2026-12-31")).skipped, "OUTSIDE_WINDOW");
  assert.equal((await w.cron("23:00", "2026-12-31")).ok, true);
  assert.deepEqual(w.paths(), [JSON_DEC]);
  assert.equal(readMonth(w, "2026-12").__hni23_month_backup, "2026-12");
  const last = async (hm, date) => (await w.cron(hm, date)).processed[0].jobs.find(j => /^month/.test(j.job));
  assert.equal((await last("23:15", "2026-12-31")).skipped, "UNCHANGED");
  days[31] = day({ note: "gửi 23:20" });
  assert.equal((await last("23:30", "2026-12-31")).ok, true);
  assert.equal(readMonth(w, "2026-12").db["2026-12"].days[31].note, "gửi 23:20");
  // Không đổi gì qua đêm: 05:00 không ghi lại. Có đổi thì ghi lại.
  await w.backup("2027-01-01");
  assert.equal((await last("05:00", "2027-01-01")).skipped, "UNCHANGED");
  days[31] = day({ note: "sửa sáng mùng 1" });
  await w.backup("2027-01-02");
  assert.equal((await last("05:00", "2027-01-02")).ok, true);
  assert.equal(readMonth(w, "2026-12").db["2026-12"].days[31].note, "sửa sáng mùng 1");
  assert.deepEqual(monthFiles(w), [JSON_DEC]);
});

test("23:00 ngày cuối tháng Drive lỗi: báo lỗi và lượt sau thử lại", async () => {
  const w = makeWorld();
  w.fail = "storageQuotaExceeded";
  assert.equal((await w.cron("23:00", "2026-12-31")).ok, false);
  assert.match(w.db.gatewayDrive.HNI23.lastError, /hết dung lượng/);
  w.fail = null;
  await w.backup("2026-12-31");
  await w.cron("23:15", "2026-12-31");
  assert.deepEqual(monthFiles(w), [JSON_DEC]);
  assert.equal(w.db.gatewayDrive.HNI23.lastError, undefined);
});

test("Tháng cũ còn trên Cloud: có 1 file JSON trong thư mục riêng; tháng trống và tháng đang chạy thì chưa lưu; không đè bản đầy đủ bằng bản đã dọn", async () => {
  const w = makeWorld();
  const months = w.db.stores.HNI23.months, meta = months["2026-12"].meta;
  months["2026-11"] = { meta, days: { 27: day({ note: "tháng 11" }) } };
  months["2026-02"] = { meta, days: { 1: { payload: JSON.stringify({ vals: { erp: [0, 0] }, staffDenoms: [[0]], staffNotes: [""] }) } } };
  await w.backup("2026-12-26");
  assert.equal((await w.cron("05:00", "2026-12-26")).ok, true);
  assert.deepEqual(monthFiles(w), [JSON_NOV]);
  assert.equal(readMonth(w, "2026-11").db["2026-11"].days[27].note, "tháng 11");
  assert.equal(w.paths().some(p => /2026-11-\d\d/.test(p)), false, "không tạo báo cáo từng ngày cho ngày cũ");
  assert.equal((await w.cron("06:00", "2026-12-26")).processed[0].jobs[2].skipped, "UNCHANGED");
  months["2026-11"].meta = { payload: JSON.stringify({ staff: [], prunedAt: 5 }) };
  await w.backup("2026-12-27");
  await w.cron("05:00", "2026-12-27");
  assert.deepEqual(monthFiles(w), [JSON_NOV, JSON_NOV.replace(".json", "_SauKhiDon.json")]);
  delete months["2026-11"];
  await w.backup("2026-12-28");
  await w.cron("05:00", "2026-12-28");
  assert.equal(monthFiles(w).length, 2, "xóa tháng khỏi Cloud thì file trên Drive còn nguyên");
});

test("Nhiều tháng cũ: lượt đầu ghi một phần (giới hạn số lần gọi mạng), các lượt sau ghi tiếp; bấm Lưu ngay hoặc xóa thư mục gốc thì ghi lại đủ", async () => {
  const w = makeWorld();
  for (const m of ["07", "08", "09", "10", "11"]) w.db.stores.HNI23.months[`2026-${m}`] = { days: { 1: day() } };
  await w.backup("2026-12-26");
  await w.cron("05:00", "2026-12-26");
  const first = monthFiles(w).length;
  assert.ok(first >= 1 && first < 5, String(first));
  await w.cron("06:00", "2026-12-26");
  await w.cron("07:00", "2026-12-26");
  assert.equal(monthFiles(w).length, 5);
  await w.callback({ code: "c", state: new URL((await w.api("connect")).body.authUrl).searchParams.get("state") });
  assert.equal(Object.keys(w.db.gatewayDrive.HNI23.monthFile).length, 5, "kết nối lại cùng thư mục thì vẫn nhớ");
  w.files.get("root0").trashed = true;
  w.now = vnMs("10:30", "2026-12-26");
  await w.api("run");
  await w.cron("11:00", "2026-12-26");
  await w.backup("2026-12-27");
  await w.cron("05:00", "2026-12-27");
  assert.equal(monthFiles(w).length, 10);
});

test("File dữ liệu chốt tiền: nạp lại bằng nút Khôi phục của app ra đúng số, khoản thẻ chờ duyệt không bị cộng 2 lần", async () => {
  const { sb, ev } = kit;
  const pay = (d) => ({ payload: JSON.stringify(d), updatedAt: 1 });
  const month = {
    meta: pay({ staff: [{ name: "An" }, { name: "Bình" }], prevERP: 123000, holidays: [1] }),
    days: { 24: day({ note: "đã khóa" }), 25: pay({ vals: { erp: [100000, 0], payoo: [50000, 0] }, cardItems: [{ id: "c1", key: "payoo", staffIdx: 0, amount: 50000 }], cardClaims: [[], [{ id: "c1", from: 0, ts: 1 }]] }) },
    dayStaff: { 25: { 1: { payload: JSON.stringify({ vals: { erp: 700000 }, denoms: [1], cardClaims: [{ id: "c1", from: 0, ts: 1 }] }), updatedAt: 9 } } }
  };
  const json = gw.buildMonthRestoreJson("2026-12", month, vnMs("03:00"));
  assert.equal(gw.buildMonthRestoreJson("2026-12", { meta: month.meta }, 1), null);
  kit.set("cloudUser", null);
  kit.answers.confirm.push(true);
  await kit.stub({ downloadBlobFile: () => {} }, async () => {
    sb.processJsonFileObject(new sb.File([json], "HNI23_DuLieuChotTien_2026-12-26.json"));
    for (let i = 0; i < 40 && !ev('db["2026-12"]?.days?.[25]?.vals?.erp?.[1]'); i++) await new Promise(r => setTimeout(r, 25));
  });
  const m = JSON.parse(ev('JSON.stringify(db["2026-12"])'));
  assert.equal(m.staff[1].name, "Bình");
  assert.equal(m.prevERP, 123000);
  assert.equal(m.days[24].note, "đã khóa");
  assert.equal(m.days[24].locked, true);
  assert.deepEqual(m.days[25].vals.erp.slice(0, 2), [100000, 700000]);
  assert.deepEqual(m.days[25].vals.payoo.slice(0, 2), [50000, 0]);
  assert.equal(m.days[25].cardClaims[1][0].id, "c1");
});

test("Drive lỗi: thử lại mỗi giờ, từ 08:00 nhắn Telegram 1 lần; sửa xong thì tự lưu và xóa lỗi", async () => {
  const w = makeWorld();
  await w.backup("2026-12-26");
  w.fail = "storageQuotaExceeded";
  await w.cron("07:00", "2026-12-26");
  assert.equal(w.tg.length, 0);
  await w.cron("08:00", "2026-12-26");
  await w.cron("09:00", "2026-12-26");
  assert.equal(w.tg.length, 1);
  assert.match(w.tg[0], /hết dung lượng/);
  w.fail = null;
  await w.cron("10:00", "2026-12-26");
  assert.equal(w.db.gatewayDrive.HNI23.lastError, undefined);
  assert.equal(w.paths().length, 3);
  w.tokenErr = "invalid_grant";
  w.db.gatewayDrive.HNI23.lastBackup = "";
  assert.match((await w.cron("05:00", "2026-12-27")).processed[0].error, /Kết nối Google Drive lại|Chưa có bản sao lưu/);
});

test("Thư mục gốc bị xóa trên Drive thì tạo lại; đổi tên thì vẫn dùng tiếp", async () => {
  const w = makeWorld();
  w.files.get("root0").name = "Tên mới";
  await w.cron("23:15");
  assert.match(w.paths()[0], /^Tên mới\/2026-12\//);
  w.files.get("root0").trashed = true;
  w.db.stores.HNI23.months["2026-12"].days[25] = day({ note: "x" });
  await w.cron("23:30");
  assert.notEqual(w.db.gatewayDrive.HNI23.folderId, "root0");
  assert.match(w.paths()[1], /^Chot tien HNI23\//);
});

test("Drive tìm chậm, chưa thấy thư mục vừa tạo: vẫn chỉ có 1 thư mục tháng và 1 thư mục ngày", async () => {
  const w = makeWorld();
  w.lag = true;
  await w.backup("2026-12-26");
  assert.equal((await w.cron("05:00", "2026-12-26")).ok, true);
  const names = [...w.files.values()].filter(f => f.mimeType === FOLDER).map(f => f.name);
  assert.deepEqual(names, ["Chot tien HNI23", "2026-12", "2026-12-25"]);
  assert.equal(w.paths().length, 3);
});

test("Bấm Lưu ngay lúc nửa đêm khi chưa có bản sao lưu của đêm nay: lấy bản đêm trước, không báo lỗi oan; 05:00 vẫn chép bản mới", async () => {
  const w = makeWorld();
  await w.backup("2026-12-25");
  w.now = vnMs("00:30", "2026-12-26");
  const r = await w.api("run");
  assert.equal(r.body.lastError, "");
  assert.ok(w.paths().includes("Chot tien HNI23/2026-12/2026-12-24/HNI23_SaoLuu_2026-12-24.zip"), w.paths().join());
  await w.backup("2026-12-26");
  await w.cron("05:00", "2026-12-26");
  assert.ok(w.paths().includes("Chot tien HNI23/2026-12/2026-12-25/HNI23_SaoLuu_2026-12-25.zip"));
});

test("Cả sáng không chép được bản sao lưu: tối thử lại, chưa được thì lỗi vẫn hiện trong app", async () => {
  const w = makeWorld();
  await w.backup("2026-12-25");
  w.fail = "storageQuotaExceeded";
  await w.cron("11:00", "2026-12-25");
  await w.cron("23:15", "2026-12-25");
  assert.match(w.db.gatewayDrive.HNI23.lastError, /hết dung lượng/);
  w.fail = null;
  assert.equal((await w.cron("23:30", "2026-12-25")).ok, true);
  assert.equal(w.db.gatewayDrive.HNI23.lastBackup, "2026-12-25");
  assert.equal(w.db.gatewayDrive.HNI23.lastError, undefined);
});

test("Ngắt kết nối rồi kết nối lại: dùng tiếp thư mục cũ, không tạo thư mục gốc thứ hai", async () => {
  const w = makeWorld();
  await w.api("disconnect");
  const state = new URL((await w.api("connect")).body.authUrl).searchParams.get("state");
  assert.equal((await w.callback({ code: "c", state })).status, 200);
  assert.equal(w.db.gatewayDrive.HNI23.folderId, "root0");
});

test("Kết nối: chỉ Admin, link dùng 1 lần, không lộ mã quyền cho app", async () => {
  const w = makeWorld({}, null);
  assert.equal((await w.api("connect", "ql")).status, 403);
  assert.equal((await w.api("status")).body.connected, false);
  assert.equal((await w.api("run")).status, 409);
  assert.equal((await w.api("xyz")).status, 400);
  const auth = new URL((await w.api("connect")).body.authUrl);
  assert.equal(auth.searchParams.get("scope"), SCOPE);
  assert.equal(auth.searchParams.get("access_type"), "offline");
  assert.equal(auth.searchParams.get("redirect_uri"), CB);
  const state = auth.searchParams.get("state");
  assert.equal((await w.callback({ code: "c", state: `HNI23.${"0".repeat(48)}` })).status, 400);
  const ok = await w.callback({ code: "c", state });
  assert.equal(ok.status, 200, ok.text);
  assert.equal(w.db.gatewayDrive.HNI23.refreshToken, "RT-MOI");
  assert.equal((await w.callback({ code: "c", state })).status, 400, "link cũ không dùng lại được");
  const st = await w.api("status");
  assert.equal(st.body.connected, true);
  assert.ok(!JSON.stringify(st.body).includes("RT-MOI"));
  const run = await w.api("run");
  assert.equal(run.body.lastReport, "2026-12-25");
  assert.match(run.body.lastError, /Chưa có bản sao lưu đêm/);
  assert.equal((await w.api("disconnect")).body.connected, false);
  assert.deepEqual(w.revoked, ["RT-MOI"]);
  assert.equal(w.db.gatewayDrive.HNI23, undefined);
});

test("Kết nối: link quá 15 phút, bấm Hủy hoặc bỏ đánh dấu quyền thì không ghi đè kết nối cũ", async () => {
  const w = makeWorld();
  const link = async () => new URL((await w.api("connect")).body.authUrl).searchParams.get("state");
  let state = await link();
  w.now += 16 * 60000;
  assert.equal((await w.callback({ code: "c", state })).status, 400);
  assert.match((await w.callback({ error: "access_denied", state: await link() })).text, /Hủy/);
  w.scope = "openid";
  assert.match((await w.callback({ code: "c", state: await link() })).text, /đánh dấu/);
  w.tokenErr = "invalid_client";
  assert.match((await w.callback({ code: "c", state: await link() })).text, /không đúng/);
  assert.equal((await w.callback({ state: "../x.1" })).status, 400);
  assert.equal(w.db.gatewayDrive.HNI23.refreshToken, "RT");
});

test("Chưa cài mã ứng dụng Google hoặc chưa kết nối thì Cron bỏ qua, không báo lỗi", async () => {
  const w = makeWorld({}, null);
  assert.equal((await w.cron("23:15")).processed[0].skipped, "NOT_CONNECTED");
  delete w.env.GOOGLE_DRIVE_CLIENT_ID;
  assert.equal((await w.cron("23:15")).skipped, "DRIVE_NOT_CONFIGURED");
  assert.equal((await w.api("connect")).body.error, "DRIVE_NOT_CONFIGURED");
});

test("Sửa ngày cũ: Gateway báo đúng ngày nào khác file trên Drive và ghi lại đúng file đó", async () => {
  const w = makeWorld();
  await w.cron("23:15");
  w.db.stores.HNI23.months["2026-12"].days[26] = day({ note: "26" });
  await w.cron("23:15", "2026-12-26");
  w.now = vnMs("14:00", "2026-12-28");
  const ask = async (dateKey, action = "checkDay", uid = "ql") => (await w.api(action, uid, { dateKey })).body;
  assert.equal((await ask("2026-12-25")).stale, false, "chưa sửa thì không hỏi");
  w.db.stores.HNI23.months["2026-12"].days[25] = day({ vals: { erp: [7000000] } });
  assert.equal((await ask("2026-12-25")).stale, true);
  assert.equal((await ask("2026-12-26")).stale, false);
  assert.equal((await ask("2026-12-20")).stale, false, "ngày chưa từng lưu lên Drive");
  assert.equal((await ask("2026-12-25", "saveDay")).ok, true);
  assert.equal((await ask("2026-12-25")).stale, false);
  assert.deepEqual(w.paths(), ["Chot tien HNI23/2026-12/2026-12-25/HNI23_BaoCao_2026-12-25.xlsx", "Chot tien HNI23/2026-12/2026-12-26/HNI23_BaoCao_2026-12-26.xlsx"]);
  assert.match(unzip(w.file(/25\.xlsx$/))["xl/worksheets/sheet1.xml"], /<v>7000000<\/v>/);
  assert.equal(w.db.gatewayDrive.HNI23.lastReport, "2026-12-26", "ngày mới nhất không bị lùi lại");
  for (const bad of ["2026-02-30", "2026-12-29", "../x", ""]) assert.equal((await ask(bad)).error, "BAD_DATE");
  w.fail = "storageQuotaExceeded";
  w.db.stores.HNI23.months["2026-12"].days[25] = day({ note: "lại sửa" });
  assert.match((await ask("2026-12-25", "saveDay")).message, /hết dung lượng/);
  assert.equal((await ask("2026-12-25")).stale, true, "ghi lỗi thì vẫn còn báo khác");
  w.fail = null;
  // Kết nối lại cùng tài khoản: vẫn nhớ các báo cáo đã lưu. Quản lý không dùng được các lệnh khác; nhân viên không dùng được lệnh nào.
  await w.callback({ code: "c", state: new URL((await w.api("connect")).body.authUrl).searchParams.get("state") });
  assert.equal((await ask("2026-12-25")).stale, true);
  assert.equal((await w.api("run", "ql")).status, 403);
  w.db.stores.HNI23.roles.nv = "staff";
  assert.equal((await w.api("saveDay", "nv", { dateKey: "2026-12-25" })).status, 403);
});

test("Dải nhắc cập nhật Drive: sửa xong ngày cũ mới hỏi 1 lần, chỉ khi số khác file; Để sau thì ẩn", async () => {
  const { sb, ev, set, wait } = kit;
  kit.login("manager");
  ev('saveGatewayPublicConfigLocal({ gatewayUrl: "https://gw.example" })');
  const at = (hm, date) => ev(`oldDaysFromHint(["2026-12/day/9", "2026-12/day/11", "2026-12/day/12", "2026-12/meta", "all"], ${vnMs(hm, date)}).join()`);
  assert.equal(at("14:00", "2026-12-12"), "2026-12-09,2026-12-11");
  assert.equal(at("08:00", "2026-12-12"), "2026-12-09", "hôm qua còn được tự cập nhật buổi sáng");
  const bar = kit.$("driveDayBanner"), pending = () => JSON.parse(sb.localStorage.getItem("hni23_drive_day_pending_v1") || "[]");
  let stale = true, calls = [], fail = null;
  const gw2 = async (p, m, b) => { calls.push(`${b.action} ${b.dateKey}`); if (fail) throw fail; return b.action === "checkDay" ? { ok: true, stale } : { ok: true }; };
  const edit = async (d) => { sb.saveDB(d); await wait(5); ev("cloudPendingDirtyKeys.clear(); clearTimeout(driveDayTimer); setDriveDayTimer(null)"); };
  await kit.stub({ callHniCloudGateway: gw2 }, async () => {
    const td = ev("vnDateParts(Date.now())");
    await edit(`${td.mk}/day/${td.day}`);
    assert.deepEqual(pending(), [], "sửa hôm nay thì không hỏi");
    await edit("2026-11/day/5");
    await edit("2026-11/day/5");
    assert.deepEqual(pending(), ["2026-11-05"]);
    assert.equal(calls.length, 0, "chưa sửa xong thì chưa hỏi");
    await sb.checkDriveDays();
    assert.equal(bar.style.display, "flex");
    assert.match(kit.text("driveDayBannerText"), /05\/11\/2026.*đã đổi/);
    sb.snoozeDriveDayBanner();
    assert.equal(bar.style.display, "none");
    assert.deepEqual(pending(), ["2026-11-05"], "Để sau: lần mở app sau hỏi lại");
    await sb.checkDriveDays();
    fail = new Error("mạng lỗi");
    await sb.updateDriveDaysFromBanner();
    assert.ok(kit.said("mạng lỗi", "toast"));
    assert.equal(bar.style.display, "flex", "lỗi thì vẫn còn nút để bấm lại");
    fail = null;
    await sb.updateDriveDaysFromBanner();
    assert.ok(kit.said("Đã cập nhật báo cáo ngày 05/11/2026", "toast"));
    assert.equal(bar.style.display, "none");
    assert.deepEqual(pending(), []);
    stale = false;
    await edit("2026-11/day/6");
    await sb.checkDriveDays();
    assert.equal(bar.style.display, "none", "số vẫn khớp file thì không hỏi");
    assert.deepEqual(pending(), []);
    // Số chưa lên Cloud thì chưa kiểm vội.
    calls = [];
    await edit("2026-11/day/7");
    ev('cloudPendingDirtyKeys.add("2026-11/day/7")');
    await sb.checkDriveDays();
    assert.equal(calls.length, 0);
    ev("cloudPendingDirtyKeys.clear(); clearTimeout(driveDayTimer); setDriveDayTimer(null)");
    kit.login("staff");
    await edit("2026-11/day/8");
    assert.deepEqual(pending(), ["2026-11-07"], "máy nhân viên không hỏi");
  });
  set("cloudUser", null);
});

test("Thẻ Google Drive trong app: mỗi nút hiện đúng trạng thái, Quản lý không dùng được", async () => {
  const { sb, ev } = kit;
  kit.login("region");
  const el = ev('document.getElementById("gwDriveStatus")');
  assert.ok(el);
  let reply = {}, calls = [];
  ev('saveGatewayPublicConfigLocal({ gatewayUrl: "https://gw.example" })');
  const stub = (fn) => kit.stub({ callHniCloudGateway: async (p, m, b) => { calls.push(b.action); if (reply instanceof Error) throw reply; return reply; } }, fn);
  await stub(async () => {
    reply = { configured: false, redirectUri: CB };
    await sb.checkGoogleDriveFromUI();
    assert.match(el.textContent, /chưa có mã ứng dụng/);
    reply = { configured: true, connected: false };
    await sb.checkGoogleDriveFromUI();
    assert.match(el.textContent, /Chưa kết nối/);
    reply = { authUrl: "https://accounts.google.com/o/oauth2/v2/auth?x=1" };
    await sb.connectGoogleDriveFromUI();
    assert.match(el.textContent, /chọn tài khoản Google/);
    reply = { configured: true, connected: true, email: "chu@gmail.com", folderUrl: "https://drive.google.com/drive/folders/a", lastReport: "2026-12-25", jobs: [{ skipped: "EMPTY_DAY" }] };
    await sb.saveToGoogleDriveNowFromUI();
    assert.match(el.textContent, /25\/12\/2026.*chưa có số liệu/);
    reply = { ...reply, more: true };
    await sb.saveToGoogleDriveNowFromUI();
    assert.match(el.textContent, /app tự lưu tiếp từ 05:00/);
    reply = { ...reply, lastError: "Google Drive đã hết dung lượng." };
    await sb.checkGoogleDriveFromUI();
    assert.match(el.textContent, /hết dung lượng/);
    reply = new Error("mạng lỗi");
    await sb.checkGoogleDriveFromUI();
    assert.match(el.textContent, /mạng lỗi/);
    kit.answers.confirm.push(true);
    reply = { configured: true, connected: false };
    await sb.disconnectGoogleDriveFromUI();
    assert.deepEqual(calls, ["status", "status", "connect", "run", "run", "status", "status", "disconnect"]);
    kit.login("manager");
    await sb.checkGoogleDriveFromUI();
    assert.equal(calls.length, 8);
  });
});
