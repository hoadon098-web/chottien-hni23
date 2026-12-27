"use strict";
// V28.5: đọc báo cáo BCCS2 (DV 098, Bank, chuyển chủ quyền, hóa đơn 098). Mọi số trong file là số bịa, cộng tay sẵn để so.
const test = require("node:test");
const assert = require("node:assert/strict");
const { makeKit } = require("./helpers/app-kit.js");

const kit = makeKit();
const { sb, ev, $, wait } = kit;
const day = () => ev("ensureMonth().days[12]");
const CCQ = "Chuyển chủ quyền không cấp SIM";
const DV = "CTV/ĐL làm dịch vụ";
test.after(() => kit.done());
test.beforeEach(() => {
  kit.reset();
  const m = ev("ensureMonth()");
  ["An", "Bình"].forEach((n, i) => { m.staff[i] = { ...m.staff[i], name: n, erpCode: "", erpHashes: [], bccs: `2200240005 | NVTEST${i + 11}_HNI - Nguyễn ${n}` }; });
  $("uploadModal")?.classList.remove("open");
  ev("bccsCcqModalResolveFn = null; lockedReconcile = null");
});

/** Dòng nhóm (không có mã) hoặc dòng hàng [mã, tên, số lượng, đơn giá]. */
const g = (name, amt) => `${name}\t\t\t\t\t${amt}`;
const it = (code, name, qty, price) => `1\t${code}\t${name}\t${qty}\t${price}\t${qty * price}`;
const nv = (i, amt) => g(`2200240005 | NVTEST${i + 11}_HNI - Nguyễn ${["An", "Bình"][i]}`, amt);
const bao = (rows, total, ngay = "12/12/2026") => ["BÁO CÁO DOANH THU THEO LOẠI HÀNG", `Từ ngày:\t${ngay}`, `Đến ngày:\t${ngay}`,
  "TT\tMã hàng\tMặt hàng\tSố lượng\tĐơn giá\tTiền có VAT", ...rows, ...(total === undefined ? [] : [g("TỔNG CỘNG", total)])].join("\n");
const xoa = () => { const d = day(); d.vals.dv098.fill(0); d.vals.bank.fill(0); d.bccsCcqItems = []; };
const nap = async (text) => {
  kit.clearShown();
  ev(`uploadContext = { day: 12, type: "bccs", fileName: "bc.xlsx", fromFile: true }`);
  $("reportPasteArea").value = text;
  await sb.processUploadedReport();
  return kit.shown.map(([, m]) => m).join("\n");
};
const ccq = () => (day().bccsCcqItems || []).map((c) => c.amount);
const dv40 = [g(DV, 40000), g("Làm dịch vụ tại CHTT", 40000), it("DS_DD", "Đổi sim", 4, 10000)];

test("Chuyển chủ quyền có cả dòng nhóm lẫn dòng chi tiết chỉ tính một lần", async () => {
  await nap(bao([nv(0, 95000), ...dv40, g(CCQ, 55000), g("Mặt hàng no-serial", 55000), it("CCQ", CCQ, 1, 55000)], 95000));
  assert.deepEqual(ccq(), [55000]);
  xoa();
  // hai hồ sơ trong một nhóm: chia được cho hai người
  await nap(bao([nv(1, 100000), g(CCQ, 100000), it("CCQ", CCQ, 1, 55000), it("CCQ", CCQ, 1, 45000)], 100000));
  assert.deepEqual(ccq(), [55000, 45000]);
  xoa();
  // chi tiết mang tên khác thì giữ dòng nhóm; hai dòng nhóm riêng vẫn là hai khoản
  await nap(bao([nv(0, 110000), g(CCQ, 55000), it("X", "Phí hồ sơ", 1, 55000), g(CCQ, 55000)], 110000));
  assert.deepEqual(ccq(), [55000, 55000]);
});

test("Chuyển chủ quyền nằm trong nhóm DV 098 thì đã có trong số DV 098, không hỏi cộng thêm", async () => {
  const msg = await nap(bao([nv(0, 95000), g(DV, 95000), g("Làm dịch vụ tại CHTT", 95000), it("CCQ", CCQ, 1, 55000), it("DS_DD", "Đổi sim", 4, 10000)], 95000));
  assert.equal(day().vals.dv098[0], 95000);
  assert.deepEqual(ccq(), []);
  assert.match(msg, /Khớp dòng Tổng cộng/);
  xoa();
  // cùng dòng đó nhưng đứng sau khi nhóm DV 098 đã đủ tiền: là khoản riêng
  await nap(bao([nv(0, 95000), ...dv40, it("CCQ", CCQ, 1, 55000)], 95000));
  assert.equal(day().vals.dv098[0], 40000);
  assert.deepEqual(ccq(), [55000]);
});

test("Tiền ngoài DV 098, Bank, chuyển chủ quyền được báo rõ của ai, nhóm nào; không tự cộng cho ai", async () => {
  const sme = [g("Dịch vụ SME", 500000), g("Sản phẩm dịch vụ CNTT", 500000), it("MS", "Chữ ký số", 1, 500000)];
  const msg = await nap(bao([nv(0, 540000), ...dv40, ...sme, g("2200240005 | null - null", 25000), g(DV, 25000), it("DS_DD", "Đổi sim", 1, 25000)], 565000));
  assert.equal(day().vals.dv098[0], 40000);
  assert.match(msg, /Tổng cộng của file 565\.000 đ, app đọc được 40\.000 đ/);
  assert.match(msg, /Nguyễn An: 500\.000 đ \(Dịch vụ SME\)/);
  assert.match(msg, /không ghi tên nhân viên: 25\.000 đ/);
  xoa();
  // file đủ: báo khớp
  assert.match(await nap(bao([nv(1, 40000), ...dv40], 40000)), /Khớp dòng Tổng cộng của file \(40\.000 đ\)/);
});

test("Bảng đối soát BCCS2 cũng ghi tổng file có khớp không", async () => {
  day().vals.dv098[0] = 30000;
  await nap(bao([nv(0, 540000), ...dv40, g("Dịch vụ SME", 500000), it("MS", "Chữ ký số", 1, 500000)], 540000));
  assert.match($("managerReconcileFileCheck").textContent, /Nguyễn An: 500\.000 đ/);
  assert.equal($("managerReconcileFileCheck").className, "rec-file-check is-warn");
  assert.equal(day().vals.dv098[0], 30000, "chưa tích thì giữ số trên bảng");
});

test("Tên nhóm gõ dấu tách rời (Unicode tổ hợp) vẫn đọc đủ tiền", async () => {
  await nap(bao([nv(0, 1040000), ...dv40, g("Giao dịch Đại lý làm dịch vụ BankPlus thu tiền KH tại quầy", 1000000), it("BP", "Nạp tiền", 1000000, 1)], 1040000).normalize("NFD"));
  assert.equal(day().vals.dv098[0], 40000);
  assert.equal(day().vals.bank[0], 1000000);
  assert.equal(day().hd098.total, 40000);
});

test("Báo cáo mới không còn dòng DV 098 nào thì bỏ hóa đơn 098 của báo cáo cũ", async () => {
  await nap(bao([nv(0, 40000), ...dv40], 40000));
  assert.equal(day().hd098.rows.length, 1);
  day().vals.dv098[0] = 0;
  await nap(bao([nv(0, 1000000), g("Giao dịch Đại lý làm dịch vụ BankPlus thu tiền KH tại quầy", 1000000), it("BP", "Nạp tiền", 1000000, 1)], 1000000));
  assert.equal(day().vals.bank[0], 1000000);
  assert.equal(day().hd098, null);
});

test("Hộp Hóa đơn 098: file của ngày khác chỉ cho xem, không lưu vào ngày đang mở", async () => {
  const file = (text) => ({ name: "bc.csv", arrayBuffer: async () => new TextEncoder().encode(text).buffer });
  sb.openHd098Modal(12);
  await sb.processHd098File(file(bao([nv(0, 40000), ...dv40], 40000, "11/12/2026"))); await wait(20);
  assert.ok(!day().hd098);
  assert.match($("hd098Log").textContent, /11\/12\/2026.*chưa lưu/);
  await sb.processHd098File(file(bao([nv(0, 40000), ...dv40], 40000))); await wait(20);
  assert.equal(day().hd098.total, 40000);
});

test("Hóa đơn 098 lệch tổng DV 098 của báo cáo thì báo ngay lúc tải", () => {
  day().hd098 = { rows: [{ code: "A", name: "Đổi sim", price: 10000, qty: 4, amt: 40000, cat: "" }], period: "", fileName: "bc.xlsx", total: 65000, uploadedAt: 1 };
  sb.openHd098Modal(12);
  assert.match($("hd098Log").textContent, /40\.000 đ.*65\.000 đ/);
  kit.clearShown();
  sb.downloadHd098ForDay(12);
  assert.ok(kit.said("KHÁC tổng DV 098"));
});
