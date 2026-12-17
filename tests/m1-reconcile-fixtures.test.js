"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const {
  ROOT,
  loadM1Sandbox,
  resetSandboxDayEnv,
  getVnToday,
  buildZipBuffer,
  buildTestXlsxBuffer,
  matrixToRows,
  buildSyntheticCkDvXlsx,
  buildSyntheticCardXlsx,
  buildSyntheticBccs2Xlsx,
  buildSyntheticErpProductSummaryXlsx,
  buildSyntheticErpPerStaffXlsx,
  buildSyntheticBankStatementXlsx
} = require("./helpers/m1-sandbox.js");

const sb = loadM1Sandbox();

const UPLOAD_DIR = "/home/antigravity/upload";
const REAL_CKDV_PATH = path.join(UPLOAD_DIR, "Bao_cao_chi_tiet_so_du_tai_khoan_ngan_hang_cua_sieu_thi_06122026_095841.xlsx");
const REAL_CARD_PATH = path.join(UPLOAD_DIR, "Báo_cáo_thanh_toán_thẻ.xlsx");
const REAL_BCCS_PATH = path.join(UPLOAD_DIR, "BCCS2_REPORT_SALE_DOANHTHU_XNK_20261206_(1).xlsx");
const REAL_ERPSUM_PATH = path.join(UPLOAD_DIR, "Tổng_hợp_bán_hàng.xlsx");

const REAL_ANON_DIR = path.join(ROOT, "tests", "fixtures", "real_anon");
const REAL_ANON_BANK_NAME = "Bao_cao_chi_tiet_so_du_tai_khoan_ngan_hang_cua_sieu_thi_12122026.xlsx";
const REAL_ANON_CARD_NAME = "Báo_cáo_thanh_toán_thẻ_01-12122026.xlsx";
const plainJs = (x) => JSON.parse(JSON.stringify(x));
async function readRealAnonLines(rel, fileName) {
  const buf = fs.readFileSync(path.join(REAL_ANON_DIR, rel));
  const text = await sb.readReportFileToText(new File([buf], fileName || path.basename(rel)));
  return text.split(/\r?\n/).filter(l => l.trim());
}

const REAL_ANON_BCCS_NAME = "BCCS2_REPORT_SALE_DOANHTHU_XNK_20261213.xlsx";
const REAL_ANON_ERP_NAME = "Tổng_hợp_-_Doanh_số_theo_nhân_viên_bán_12122026.xlsx";
// Cột NV trong app: Phương(0) Toán(1) Trang(2) Dũng(3) Đức Anh(4) + 1 NV ngoài danh sách gắn vào cột 5
function addRealAnonExtraStaff(m) {
  m.staff[0].erpCode = "700105";
  m.staff[5] = { name: "Thắng", fullName: "Thu ngân 529", erpCode: "700106", bccs: "2200240005 | NVTEST529_HNI_TST_DLXNK - Thu ngân 529", erpHashes: [] };
  vm.runInContext("matchStaffPrepCache.clear(); dbDataRevision++; calcDayRenderCache = null;", sb);
}

test("20. Real .xlsx (read-only): CK DV bank statement exact reconciliation", { skip: !fs.existsSync(REAL_CKDV_PATH) }, async () => {
  resetSandboxDayEnv(sb, { day: 1, month: 12, year: 2026 });
  const buf = fs.readFileSync(REAL_CKDV_PATH);
  const text = await sb.readReportFileToText(new File([buf], path.basename(REAL_CKDV_PATH)));
  const lines = text.split(/\r?\n/).filter(l => l.trim());
  assert.equal(sb.autoDetectReportType(lines, path.basename(REAL_CKDV_PATH)), "ck_dv");
  const dt = sb.detectReportDateFromText(lines, path.basename(REAL_CKDV_PATH));
  assert.deepEqual({ day: dt.day, month: dt.month, year: dt.year, isRange: dt.isRange }, { day: 1, month: 12, year: 2026, isRange: false });

  const parsed = sb.parseCkDvBankReport(lines);
  assert.equal(parsed.ok, true);
  assert.equal(parsed.count, 14);
  assert.equal(parsed.total, 3764000);
  assert.equal(parsed.excludedItems.length, 1);
  assert.equal(parsed.excludedItems[0].ref, "TT26553551237204");
  assert.equal(parsed.excludedTotal, 4789000);
  assert.equal(parsed.total + parsed.excludedTotal, 8553000);
});

test("21. Real .xlsx (read-only): Card payment report 27 tx, 423,020,000 đ, and detail retention", { skip: !fs.existsSync(REAL_CARD_PATH) }, async () => {
  const m = resetSandboxDayEnv(sb, { day: 1, month: 12, year: 2026 });
  const buf = fs.readFileSync(REAL_CARD_PATH);
  const text = await sb.readReportFileToText(new File([buf], path.basename(REAL_CARD_PATH)));
  const lines = text.split(/\r?\n/).filter(l => l.trim());
  assert.equal(sb.autoDetectReportType(lines, path.basename(REAL_CARD_PATH)), "card");
  const dt = sb.detectReportDateFromText(lines, path.basename(REAL_CARD_PATH));
  assert.deepEqual({ day: dt.day, month: dt.month, year: dt.year, isRange: dt.isRange }, { day: 1, month: 12, year: 2026, isRange: false });

  vm.runInContext(`uploadContext = { day: 1, type: "card", fileName: "Báo_cáo_thanh_toán_thẻ.xlsx", fromFile: true };`, sb);
  sb.document.getElementById("reportPasteArea").value = text;
  await sb.processUploadedReport();

  const d = m.days[1];
  assert.equal(d.cardItems.length, 27);
  assert.equal(d.cardPool.length, 27);
  assert.equal(new Set(d.cardItems.map(x => x.id)).size, 27);

  const sumArr = arr => arr.reduce((a, b) => a + b, 0);
  assert.equal(sumArr(d.vals.mb_qr_code), 410020000);
  assert.equal(sumArr(d.vals.payoo), 3000000);
  assert.equal(sumArr(d.vals.vnpay), 10000000);
  const grandTotal = sumArr(d.vals.mb_qr_code) + sumArr(d.vals.payoo) + sumArr(d.vals.vnpay);
  assert.equal(grandTotal, 423020000);

  const cardRules = vm.runInContext("CARD_RULES", sb);
  const staffTotal = (s) => cardRules.reduce((a, r) => a + (d.vals[r.key][s] || 0), 0);
  assert.equal(staffTotal(1), 3430000, "Toán");
  assert.equal(staffTotal(2), 246970000, "Trang");
  assert.equal(staffTotal(3), 170650000, "Dũng");
  assert.equal(staffTotal(4), 1970000, "Đức Anh");

  for (const it of d.cardItems) {
    assert.ok(/(MB QR Code|Payoo|VNPay)/i.test(it.detail), `Missing card type in detail: ${it.detail}`);
    assert.ok(/(FT|PAYOO|HNI23)/i.test(it.detail), `Missing HĐ CÀ THẺ ref in detail: ${it.detail}`);
  }
});

test("22. Real .xlsx (read-only): BCCS2 DV 098, BankPlus, null - null isolation, and HĐ 098 7 rows = 1,675,000 đ", { skip: !fs.existsSync(REAL_BCCS_PATH) }, async () => {
  const m = resetSandboxDayEnv(sb, { day: 1, month: 12, year: 2026 });
  const buf = fs.readFileSync(REAL_BCCS_PATH);
  const fname = path.basename(REAL_BCCS_PATH);
  const text = await sb.readReportFileToText(new File([buf], fname));
  const lines = text.split(/\r?\n/).filter(l => l.trim());
  assert.equal(sb.autoDetectReportType(lines, fname), "bccs");
  const dt = sb.detectReportDateFromText(lines, fname);
  assert.deepEqual({ day: dt.day, month: dt.month, year: dt.year, isRange: dt.isRange }, { day: 1, month: 12, year: 2026, isRange: false });

  // Filename fallback check with YYYYMMDD
  const fnDt = sb.detectReportDateFromText([], fname);
  assert.deepEqual({ day: fnDt.day, month: fnDt.month, year: fnDt.year, source: fnDt.source }, { day: 6, month: 12, year: 2026, source: "tên file" });

  vm.runInContext(`uploadContext = { day: 1, type: "bccs", fileName: ${JSON.stringify(fname)}, fromFile: true };`, sb);
  sb.document.getElementById("reportPasteArea").value = text;
  await sb.processUploadedReport();

  assert.equal(vm.runInContext("pendingImportState", sb), null, "null - null must produce zero unknown staff");
  const d = m.days[1];
  assert.equal(d.vals.dv098[0], 320000, "Phương DV 098");
  assert.equal(d.vals.dv098[1], 285000, "Toán DV 098");
  assert.equal(d.vals.dv098[2], 265000, "Trang DV 098");
  assert.equal(d.vals.dv098[3], 250000, "Dũng DV 098");
  assert.equal(d.vals.dv098[4], 555000, "Đức Anh DV 098");
  assert.equal(d.vals.dv098.reduce((a, b) => a + b, 0), 1675000);

  assert.equal(d.vals.bank[0], 4110000, "Phương BankPlus");
  assert.equal(d.vals.bank[3], 10000000, "Dũng BankPlus");
  assert.equal(d.vals.bank.reduce((a, b) => a + b, 0), 14110000);

  assert.ok(d.hd098 && d.hd098.rows.length === 7);
  assert.equal(d.hd098.rows.reduce((s, r) => s + r.amt, 0), 1675000);
  assert.equal(d.hd098.total, 1675000);

  const blob = sb.buildHd098XlsxBlob(d.hd098.rows);
  const rtText = await sb.parseXlsxToTSV(await blob.arrayBuffer());
  const rtRows = rtText.split("\n").slice(1);
  assert.equal(rtRows.length, 7);
  assert.equal(Math.round(rtRows.reduce((s, l) => s + sb.parseNumberVN(l.split("\t")[7]), 0)), 1675000);
});

test("23. Real .xlsx (read-only): Tổng hợp bán hàng 21 items = 459,785,000 đ & estimated BM cash reconciliation", { skip: !fs.existsSync(REAL_ERPSUM_PATH) }, async () => {
  const m = resetSandboxDayEnv(sb, { day: 1, month: 12, year: 2026 });
  const buf = fs.readFileSync(REAL_ERPSUM_PATH);
  const fname = path.basename(REAL_ERPSUM_PATH);
  const text = await sb.readReportFileToText(new File([buf], fname));
  const lines = text.split(/\r?\n/).filter(l => l.trim());
  assert.equal(sb.autoDetectReportType(lines, fname), "erp");
  const dt = sb.detectReportDateFromText(lines, fname);
  assert.deepEqual({ day: dt.day, month: dt.month, year: dt.year, isRange: dt.isRange }, { day: 1, month: 12, year: 2026, isRange: false });

  const parsed = sb.parseErpProductSummary(lines);
  assert.ok(parsed && parsed.isProductSummary);
  assert.equal(parsed.itemCount, 21);
  assert.equal(parsed.totalRev, 459785000);
  assert.equal(parsed.itemsSum, 459785000);
  assert.equal(parsed.summaryRev, 459785000);
  assert.equal(parsed.qtyOut, 4255051);
  assert.equal(parsed.qtyRet, 3);

  // Import real Card report first if available, then run handleErpProductSummaryReport
  if (fs.existsSync(REAL_CARD_PATH)) {
    const cardText = await sb.readReportFileToText(new File([fs.readFileSync(REAL_CARD_PATH)], "card.xlsx"));
    vm.runInContext(`uploadContext = { day: 1, type: "card", fileName: "card.xlsx", fromFile: true };`, sb);
    sb.document.getElementById("reportPasteArea").value = cardText;
    await sb.processUploadedReport();
  } else {
    m.days[1].vals.mb_qr_code[0] = 423020000;
  }

  sb.__alertHistory.length = 0;
  await sb.handleErpProductSummaryReport(1, lines, fname);
  assert.equal(m.days[1].vals.erp.reduce((a, b) => a + b, 0), 0, "handleErpProductSummaryReport must not alter d.vals.erp");
  assert.ok(sb.__alertHistory.some(a => a.includes("36.765.000")), "Expected estBmCash = 459,785,000 - 423,020,000 = 36,765,000");
});

test("56. V15.1 Đối chiếu tiền nộp ngân hàng: nhận TK, chỉ lấy TT/CRM, khớp / lệch / nộp chung / CRM / chưa thấy / chờ, đồng bộ meta", async () => {
  const m = resetSandboxDayEnv(sb, { day: 12, month: 12, year: 2026 });
  m.defaultSatSubmit = "Có";
  const toSplit = (amt) => [Math.floor(amt / 500000), 0, 0, 0, 0, 0, 0, 0, (amt % 500000) / 1000];
  const setSlip = (day, bm, dv) => {
    const d = m.days[day];
    d.splitBM = toSplit(bm);
    d.splitDV = toSplit(dv);
  };
  setSlip(1, 25990000, 4789000);
  setSlip(2, 5775000, 12548000);
  setSlip(3, 2215000, 0);
  setSlip(4, 4270000, 0);
  setSlip(5, 1000000, 0);   // Thứ 7 (có nộp sáng T7)
  setSlip(6, 2000000, 0);   // Chủ nhật -> nộp chung với ngày 5 vào Thứ 2 (07/12)
  setSlip(11, 5470000, 0);
  setSlip(12, 18140000, 0); // nộp dự kiến 14/12 (13 là CN) -> chờ sao kê
  vm.runInContext("dbDataRevision++; calcDayRenderCache = null;", sb);

  const bmBuf = buildSyntheticBankStatementXlsx([
    ["01/12/2026 08:24", "01/12/2026 00:00", "1", "0", "1,000,000", "1", "", "TT2633500000051H", "3301120131 HNI23"],
    ["02/12/2026 08:24", "02/12/2026 00:00", "1", "0", "25,990,000", "1", "", "TT26336277193933", "3301120233 HNI23"],
    ["03/12/2026 08:35", "03/12/2026 00:00", "1", "0", "5,770,000", "1", "VND1000109130062", "TT2633700000051H", "HNI23 NOP TIEN"],
    ["05/12/2026 08:28", "05/12/2026 00:00", "1", "0", "4,270,000", "1", "", "TT26339860247046", "3301120530 HNI23"],
    ["07/12/2026 08:50", "07/12/2026 00:00", "1", "0", "3,000,000", "1", "", "TT2634100000051h", "3301120723 HNI23"],
    ["12/12/2026 08:35", "12/12/2026 00:00", "1", "0", "5,470,000", "1", "", "TT26346390290127", "3301121227 HNI23"]
  ]);
  const dvBuf = buildSyntheticBankStatementXlsx([
    ["01/12/2026 12:12", "01/12/2026 00:00", "1", "0", "35,000", "1", "13681934252223", "FT26251232431033", "Q0001pmqee  VTCOM185 1  VIETTEL COMMERCE"],
    ["01/12/2026 17:30", "01/12/2026 00:00", "1", "4,110,000", "0", "1", "8888789688", "FT26336173681319", "VCMDUYETCONGNO 261202561339165"],
    ["02/12/2026 08:41", "02/12/2026 00:00", "1", "0", "4,789,000", "1", "", "TT26336019903820", "3301351202 HNI23"],
    ["02/12/2026 15:07", "02/12/2026 00:00", "1", "0", "300,000", "1", "815118XXX1557", "FT26336002881809", "HNI23 NT-633601145909"],
    ["03/12/2026 08:32", "03/12/2026 00:00", "1", "0", "12,248,000", "1", "VND1000109130062", "TT26337303585910", "HNI23 NOP TIEN"]
  ]);
  const bmText = await sb.parseXlsxToTSV(bmBuf);
  const dvText = await sb.parseXlsxToTSV(dvBuf);
  const bmP = sb.parseBankDepositStatement(bmText.split(/\n/).filter(l => l.trim()), "so_du_ban_may.xlsx");
  const dvP = sb.parseBankDepositStatement(dvText.split(/\n/).filter(l => l.trim()), "so_du_dich_vu.xlsx");
  assert.equal(bmP.ok, true);
  assert.equal(bmP.account, "bm", "TK chỉ có tiền nộp quầy -> Bán máy");
  assert.equal(bmP.deposits.length, 6);
  assert.deepEqual([bmP.toP.d, bmP.toP.mo, bmP.toP.y], [12, 12, 2026]);
  assert.equal(dvP.account, "dv", "TK có tiền khách chuyển khoản / CRM -> Dịch vụ");
  assert.equal(dvP.deposits.length, 3, "chỉ lấy 2 lần nộp quầy + 1 lần CRM, bỏ khoản khách chuyển khoản và Ghi nợ");
  assert.equal(dvP.deposits.filter(x => x.crm).length, 1);
  assert.equal(dvP.otherCredits, 1);

  sb.__bankPf = [bmP, dvP];
  vm.runInContext("bankRecPendingFiles = __bankPf.slice();", sb);
  sb.saveBankRecPendingFiles();
  assert.ok(m.bankDeps && m.bankDeps.items.length === 9);
  assert.equal(m.bankDeps.cov.bm, 12);
  assert.ok(sb.__saveDBCalls.includes("2026-12/meta"));
  // Nạp lại cùng file -> không cộng trùng
  vm.runInContext("bankRecPendingFiles = [__bankPf[0]];", sb);
  sb.saveBankRecPendingFiles();
  assert.equal(m.bankDeps.items.length, 9);

  vm.runInContext("dbDataRevision++; calcDayRenderCache = null;", sb);
  const rec = sb.computeBankReconcileForCurrentMonth();
  const row = (day, acc) => rec.rows.find(r => r.day === day && r.acc === acc);
  assert.equal(row(1, "bm").st, "ok");
  assert.equal(row(1, "bm").deps[0].d, 2);
  assert.equal(row(2, "bm").st, "diff");
  assert.equal(row(2, "bm").diff, -5000);
  assert.equal(row(3, "bm").st, "missing", "sao kê đã tới ngày 12 mà chưa thấy tiền ngày 3");
  assert.equal(row(4, "bm").st, "ok");
  assert.equal(row(4, "bm").deps[0].d, 5, "Thứ 7 có nộp sáng");
  assert.equal(row(5, "bm").st, "ok_group");
  assert.equal(row(6, "bm").st, "ok_group");
  assert.deepEqual(Array.from(row(6, "bm").groupDays), [5, 6]);
  assert.equal(row(11, "bm").st, "ok");
  assert.equal(row(12, "bm").st, "pending");
  assert.equal(row(12, "bm").exp, 14);
  assert.equal(row(1, "dv").st, "ok");
  assert.equal(row(2, "dv").st, "ok_crm", "12.248.000 nộp quầy + 300.000 CRM = giấy nộp 12.548.000");
  assert.equal(row(2, "dv").crmAmt, 300000);
  assert.equal(rec.unmatched.length, 1);
  assert.equal(rec.unmatched[0].amt, 1000000);
  assert.equal(rec.unmatched[0].prevMonthHint, true);
  assert.equal(rec.totals.dv.crm, 300000);
  assert.equal(rec.counts.missing, 1);

  // Giao diện: bảng đối chiếu + lọc + dòng trạng thái trên Mục V
  sb.openBankReconcileModal();
  const tbl = sb.document.getElementById("bankReconcileTable");
  assert.ok(tbl);
  assert.match(tbl.innerHTML, /Chưa thấy tiền vào/);
  assert.match(tbl.innerHTML, /Khớp \(có CRM\)/);
  sb.setBankRecFilter("status", "issue");
  const tbl2 = sb.document.getElementById("bankReconcileTable");
  assert.doesNotMatch(tbl2.innerHTML, /data-bank-rec-st="ok"/);
  assert.match(tbl2.innerHTML, /data-bank-rec-st="diff"/);
  sb.setBankRecFilter("status", "all");
  sb.closeBankReconcileModal();
  const badge = sb.renderBankDepositDayBadge(2);
  assert.match(badge, /Lệch số tiền -5\.000/);

  // Meta Cloud: có bankDeps, 3 chiều giữ bản sửa của máy này, hoàn tác xóa bankDeps
  const metaOut = sb.extractMonthMetaForCloud(m);
  assert.equal(metaOut.bankDeps.items.length, 9);
  assert.ok(JSON.stringify(metaOut).length < 100000);
  const base = sb.extractMonthMetaForCloud({ ...m, bankDeps: null });
  const remote = JSON.parse(JSON.stringify(base)); remote.prevERP = 123;
  const merged = sb.mergeMonthMetaThreeWay(base, metaOut, remote);
  assert.equal(merged.prevERP, 123);
  assert.equal(merged.bankDeps.items.length, 9);
  assert.equal(sb.extractMonthMetaForCloud({}).bankDeps, null);

  // Khoản của tháng sau (đầu tháng 01) được giữ để đối chiếu giấy nộp cuối tháng
  const nx = sb.mergeBankDepsForMonth(null, [{ account: "bm", fileName: "x", deposits: [{ d: 2, mo: 1, y: 2027, t: "08:30", ref: "TT1", amt: 5000, crm: false }, { d: 20, mo: 11, y: 2026, t: "", ref: "TT2", amt: 1, crm: false }] }], 2026, 12);
  assert.equal(nx.added, 1);
  assert.equal(nx.skipped, 1);
  assert.equal(nx.bankDeps.items[0].n, 1);
});

test("57. V15.2 Đối chiếu báo cáo thanh toán thẻ: đọc file nhiều ngày, so theo loại thẻ / nhân viên / từng giao dịch, menu Đối chiếu số liệu", async () => {
  const m = resetSandboxDayEnv(sb, { day: 12, month: 12, year: 2026 });
  const longSt = "HNI23 - HNI , P, 282 Minh khai";
  const D1 = { v: 46357, s: 1 }, D2 = { v: 46358, s: 1 }, D3 = { v: 46359, s: 1 };
  const all = [
    ["BÁO CÁO THANH TOÁN THẺ"],
    ["NGÀY", "MÃ PHIẾU", "SIÊU THỊ", "THU NGÂN", "KHÁCH HÀNG", "HĐ CÀ THẺ", "LOẠI THẺ", "TIỀN THU", "", "TIỀN CHI", ""],
    ["", "", "", "", "", "", "", "SỐ TIỀN", "PHÍ THẺ", "SỐ TIỀN", "PHÍ THẺ"],
    [D1, "330135CM01", longSt, "700101-Nguyễn Thu Trang", "A", "FT1", "MB QR Code", 1000000, 0, 0, 0],
    [D1, "330135CM02", longSt, "700102-Lê Ngọc Toán", "B", "PAYOO1", "Payoo", 500000, 0, 0, 0],
    [D2, "330135CM03", longSt, "700101-Nguyễn Thu Trang", "C", "FT3", "MB QR Code", 300000, 0, 0, 0],
    [D2, "330135CM04", longSt, "700101-Nguyễn Thu Trang", "D", "VNP4", "VNPay", 2000000, 0, 0, 0],
    [D3, "330135CM05", longSt, "700104-Chu Việt Dũng", "E", "FT5", "MB QR Code", 700000, 0, 0, 0],
    [D3, "330135CM06", longSt, "700104-Chu Việt Dũng", "F", "X6", "Thẻ lạ XYZ", 50000, 0, 0, 0],
    ["Tổng cộng", "", "", "", "", "", "", 4550000, 0, 0, 0]
  ];
  const buf = buildTestXlsxBuffer({
    numFmts: [{ id: 165, code: "[$-1010409]dd/MM/yyyy" }],
    cellXfs: [0, 165],
    sheets: [{ name: "Sheet0", rows: matrixToRows(all) }]
  });
  const text = await sb.parseXlsxToTSV(buf);
  const p = sb.parseCardPaymentReportMulti(text.split(/\n/).filter(l => l.trim()), "bao_cao_the.xlsx");
  assert.equal(p.ok, true);
  assert.equal(p.rows.length, 6);
  assert.equal(p.fileTotal, 4550000);
  assert.equal(p.rows[0].key, "mb_qr_code");
  assert.equal(p.rows[0].cashierCode, "700101");
  assert.equal(p.rows[5].key, "", "loại thẻ ngoài 12 nhóm");
  assert.equal(sb.parseCardPaymentReportMulti(["a\tb", "c\td"], "x").ok, false);

  // Ngày 1: khớp đủ. Ngày 2: nhập sai VNPay + có chi tiết khoản thẻ thiếu 1 giao dịch. Ngày 3: chưa nhập.
  const setV = (day, key, slot, v) => { const d = m.days[day]; d.vals[key][slot] = v; };
  setV(1, "mb_qr_code", 2, 1000000);
  setV(1, "payoo", 1, 500000);
  setV(2, "mb_qr_code", 2, 300000);
  setV(2, "vnpay", 3, 1500000);
  m.days[2].cardItems = [
    { id: "c1", key: "mb_qr_code", staffIdx: 2, amount: 300000, detail: "02/12/2026 | 330135CM03 | HNI23 | Trang | C | FT3 | MB QR Code" },
    { id: "c2", key: "vnpay", staffIdx: 3, amount: 1500000, detail: "02/12/2026 | 330135CM99 | HNI23 | Dũng | Z | VNP9 | VNPay" }
  ];
  vm.runInContext("dbDataRevision++; calcDayRenderCache = null;", sb);

  sb.__cardPf = [p, p];
  vm.runInContext("cardRecData = null; applyCardRecParsedFiles(__cardPf);", sb);
  const data = vm.runInContext("cardRecData", sb);
  assert.equal(data.rows.length, 6, "nạp trùng cùng file không cộng 2 lần");
  const rec = sb.computeCardReconcileForCurrentMonth();
  const row = (day) => rec.rows.find(r => r.day === day);
  assert.equal(row(1).st, "ok");
  assert.equal(row(2).st, "diff");
  assert.equal(row(2).diff, -500000);
  assert.equal(row(2).keyDiffs[0].key, "vnpay");
  assert.ok(row(2).staffDiffs.some(x => x.s === 2 && x.diff === -2000000), "Trang có 2tr VNPay trong báo cáo nhưng app ghi cho người khác");
  assert.equal(row(2).repOnly.length, 1);
  assert.equal(row(2).repOnly[0].maPhieu, "330135CM04");
  assert.equal(row(2).appOnly.length, 1);
  assert.equal(row(2).appOnly[0].amt, 1500000);
  assert.equal(row(3).st, "missing");
  assert.equal(rec.totals.rep, 4500000);
  assert.equal(rec.counts.ok, 1);
  // Chia theo trường hợp: lệch ở khoản nào, ngày nào, của ai
  const cs = (kind) => JSON.parse(JSON.stringify(rec.cases.filter(c => c.kind === kind)));
  assert.deepEqual(cs("staffMissing").map(c => [c.day, c.s, c.key, c.diff]), [[2, 2, "vnpay", -2000000]]);
  assert.deepEqual(cs("appOnly").map(c => [c.day, c.s, c.key, c.diff]), [[2, 3, "vnpay", 1500000]]);
  assert.deepEqual(cs("notEntered").map(c => [c.day, c.s, c.key, c.rep]), [[3, 3, "mb_qr_code", 700000]]);
  assert.equal(rec.txCases.filter(x => x.kind === "txMissing")[0].ref, "330135CM04 • VNP4");
  assert.equal(rec.txCases.filter(x => x.kind === "txExtra")[0].ref, "330135CM99");
  // Ghi nhầm người: tổng MB QR ngày 1 đúng nhưng chuyển sang NV khác
  setV(1, "mb_qr_code", 2, 0); setV(1, "mb_qr_code", 1, 1000000);
  vm.runInContext("dbDataRevision++; calcDayRenderCache = null;", sb);
  const rec2 = sb.computeCardReconcileForCurrentMonth();
  assert.equal(rec2.rows.find(r => r.day === 1).st, "staff");
  assert.deepEqual(JSON.parse(JSON.stringify(rec2.cases.filter(c => c.kind === "wrongStaff").map(c => [c.s, c.diff]).sort((a, b) => a[0] - b[0]))), [[1, 1000000], [2, -1000000]]);
  setV(1, "mb_qr_code", 2, 1000000); setV(1, "mb_qr_code", 1, 0);
  vm.runInContext("dbDataRevision++; calcDayRenderCache = null;", sb);

  // Menu: nhóm Đối chiếu số liệu chứa 2 mục con
  const grp = sb.document.getElementById("ddGroup-rec");
  assert.ok(grp);
  assert.ok(grp.querySelector("#ddItemBankReconcile"));
  assert.ok(grp.querySelector("#ddItemCardReconcile"));

  sb.openCardReconcileModal();
  const casesEl = sb.document.getElementById("cardRecCases");
  assert.ok(casesEl, "mặc định xem theo trường hợp");
  assert.match(casesEl.innerHTML, /Nhân viên có thẻ trong báo cáo nhưng app chưa nhập/);
  assert.match(casesEl.innerHTML, /data-card-case="notEntered"/);
  sb.setCardRecFilter("view", "day");
  const tbl = sb.document.getElementById("cardReconcileTable");
  assert.ok(tbl);
  assert.match(tbl.innerHTML, /App chưa nhập thẻ/);
  assert.match(tbl.innerHTML, /330135CM04/);
  sb.setCardRecFilter("status", "issue");
  assert.doesNotMatch(sb.document.getElementById("cardReconcileTable").innerHTML, /data-card-rec-st="ok"/);
  assert.match(sb.document.getElementById("cardReconcileBody").innerHTML, /Thẻ lạ XYZ/);
  sb.closeCardReconcileModal();
  assert.equal(sb.__saveDBCalls.length, 0, "chỉ đọc, không ghi dữ liệu");
});

test("V15.3 Đối chiếu ngân hàng: nhận TK theo tên file, báo chưa chắc, ngày lễ tháng sau, báo vượt 400 khoản", async () => {
  resetSandboxDayEnv(sb, { day: 12, month: 12, year: 2026 });
  const buf = buildSyntheticBankStatementXlsx([
    ["02/12/2026 08:41", "02/12/2026 00:00", "1", "0", "4,789,000", "1", "", "TT26336019903820", "3301351202 HNI23"]
  ]);
  const lines = (await sb.parseXlsxToTSV(buf)).split(/\n/).filter(l => l.trim());
  const byName = sb.parseBankDepositStatement(lines, "so_du_dich_vu_T12.xlsx");
  assert.equal(byName.account, "dv", "Tên file có dich_vu -> TK Dịch vụ dù sao kê chỉ có nộp quầy");
  assert.equal(byName.uncertain, false);
  const unknown = sb.parseBankDepositStatement(lines, "sao_ke.xlsx");
  assert.equal(unknown.account, "bm");
  assert.equal(unknown.uncertain, true, "Không đủ dấu hiệu -> báo chưa chắc");

  // 31/12/2026 (thứ Năm) -> 1/1/2027 là lễ -> ngày nộp kế tiếp là 2/1 (thứ Bảy) = 33
  const meta = () => ({ valid: true, isOff: true });
  assert.equal(sb.getNextBankDepositDay(31, meta, 2026, 12), 33);

  const items = [];
  for (let d = 1; d <= 31; d++) for (let k = 0; k < 14; k++) items.push({ d, mo: 12, y: 2026, t: `08:${String(k).padStart(2, "0")}`, ref: `TT${d}_${k}`, amt: 1000 + k, crm: false });
  const res = sb.mergeBankDepsForMonth(null, [{ account: "bm", fileName: "x", deposits: items }], 2026, 12);
  assert.equal(res.bankDeps.items.length, 400);
  assert.equal(res.truncated, items.length - 400, "Báo rõ số khoản không lưu");
});

test("58. Sao kê MB thật (ẩn danh) 01–12/12: TK dịch vụ, TK bán máy, nhận dạng, CK DV và tiền nộp", async () => {
  resetSandboxDayEnv(sb, { day: 12, month: 12, year: 2026 });
  const dv = await readRealAnonLines(`tk_dich_vu/${REAL_ANON_BANK_NAME}`);
  const bm = await readRealAnonLines(`tk_ban_may/${REAL_ANON_BANK_NAME}`);

  for (const lines of [dv, bm]) {
    assert.equal(sb.autoDetectReportType(lines, REAL_ANON_BANK_NAME), "ck_dv");
    const dt = sb.detectReportDateFromText(lines, REAL_ANON_BANK_NAME);
    assert.deepEqual(plainJs([dt.isRange, dt.fromDate.day, dt.toDate.day, dt.toDate.month, dt.toDate.year]), [true, 1, 12, 12, 2026]);
  }

  // CK DV (Nạp báo cáo): chỉ tính tiền khách chuyển khoản, bỏ nộp quầy / CRM / Ghi nợ / dòng TỔNG CỘNG
  const ckDv = sb.parseCkDvBankReport(dv);
  assert.equal(ckDv.ok, true);
  assert.equal(ckDv.count, 165);
  assert.equal(ckDv.total, 36392279);
  assert.equal(ckDv.excludedItems.length, 14);
  assert.equal(ckDv.excludedTotal, 421680000);
  // Mục 4: nạp nhầm sao kê TK bán máy vào "Nạp báo cáo" -> không cộng khoản nộp quầy nào vào CK DV
  const ckBm = sb.parseCkDvBankReport(bm);
  assert.equal(ckBm.ok, true);
  assert.equal(ckBm.count, 0);
  assert.equal(ckBm.total, 0);
  assert.equal(ckBm.excludedItems.length, 11);
  assert.equal(ckBm.excludedTotal, 216307200);

  // Đối chiếu tiền nộp ngân hàng
  const pDv = sb.parseBankDepositStatement(dv, REAL_ANON_BANK_NAME);
  assert.equal(pDv.ok, true);
  assert.equal(pDv.account, "dv");
  assert.equal(pDv.uncertain, false);
  assert.equal(pDv.otherCredits, 165);
  assert.equal(pDv.deposits.length, 14);
  assert.equal(pDv.deposits.reduce((a, x) => a + x.amt, 0), 421680000);
  assert.deepEqual(plainJs(pDv.deposits.filter(x => x.crm).map(x => [x.d, x.amt])), [[2, 300000], [8, 200000], [11, 300000]],
    "CRM gồm cả mẫu 'HNI23 NT-…' và 'HNI23NOPTIEN-…' (viết liền)");
  const byDesc = (re) => pDv.deposits.filter(x => re.test(x.desc)).map(x => [x.d, x.amt]);
  assert.deepEqual(plainJs(byDesc(/^Nop tien$/i)), [[8, 29421000]], "mẫu 'Nop tien' vẫn là nộp quầy");
  assert.deepEqual(plainJs(byDesc(/^HNI23 NOP TIEN$/)), [[3, 17312000], [9, 45870000]]);
  assert.equal(pDv.deposits.some(x => /649001|VCMDUYETCONGNO/.test(x.desc)), false, "khoản Ghi nợ không tính là tiền nộp");
  assert.deepEqual(plainJs([pDv.toP.d, pDv.toP.mo, pDv.toP.y]), [12, 12, 2026]);

  const pBm = sb.parseBankDepositStatement(bm, REAL_ANON_BANK_NAME);
  assert.equal(pBm.ok, true);
  assert.equal(pBm.account, "bm");
  assert.equal(pBm.uncertain, true, "2 TK cùng kiểu tên file -> TK chỉ có nộp quầy báo chưa chắc");
  assert.deepEqual(plainJs(pBm.deposits.map(x => [x.d, x.amt])), [
    [1, 25990000], [2, 5775000], [3, 2215000], [4, 6324200], [5, 4270000], [7, 73940000],
    [8, 12389000], [9, 9996000], [10, 51798000], [11, 5470000], [12, 18140000]
  ]);
  assert.equal(pBm.deposits.some(x => x.crm), false);

  // Lưu cả 2 TK vào tháng: đủ 25 khoản, nạp lại không cộng trùng
  sb.__bankPfReal = [pBm, pDv];
  vm.runInContext("bankRecPendingFiles = __bankPfReal.slice(); saveBankRecPendingFiles(); bankRecPendingFiles = __bankPfReal.slice(); saveBankRecPendingFiles();", sb);
  const md = vm.runInContext("ensureMonth()", sb);
  assert.equal(md.bankDeps.items.length, 25);
  assert.deepEqual(plainJs([md.bankDeps.cov.bm, md.bankDeps.cov.dv]), [12, 12]);
});

test("59. Sao kê: các mẫu nội dung thật 'Nop tien', CRM viết liền, Ghi nợ 649001, dòng TỔNG CỘNG (không cần file thật)", async () => {
  resetSandboxDayEnv(sb, { day: 12, month: 12, year: 2026 });
  const buf = buildSyntheticBankStatementXlsx([
    ["01/12/2026 10:10", "01/12/2026 00:00", "1", "1,000,000", "0", "1", "0051561382365", "FT26335000000001", "649001 HNI 261201000000001 2200240005 2612016"],
    ["03/12/2026 08:30", "03/12/2026 00:00", "1", "0", "17,312,000", "1", "VND1000109130062", "TT26337000000001", "HNI23 NOP TIEN"],
    ["08/12/2026 08:31", "08/12/2026 00:00", "1", "0", "29,421,000", "1", "", "TT26342000000001", "Nop tien"],
    ["08/12/2026 15:00", "08/12/2026 00:00", "1", "0", "200,000", "1", "815118XXX1557", "FT26342000000002", "HNI23NOPTIEN-634201593765"],
    ["11/12/2026 15:00", "11/12/2026 00:00", "1", "0", "300,000", "1", "815118XXX1557", "FT26345000000003", "HNI23 NT-634501922713"],
    ["11/12/2026 16:00", "11/12/2026 00:00", "1", "0", "35,000", "1", "13681934252223", "FT26345000000004", "Q0001pmqee  VTCOM185 1  VIETTEL COMMERCE"]
  ]);
  const lines = (await sb.parseXlsxToTSV(buf)).split(/\n/).filter(l => l.trim());
  const p = sb.parseBankDepositStatement(lines, REAL_ANON_BANK_NAME);
  assert.equal(p.ok, true);
  assert.equal(p.account, "dv");
  assert.deepEqual(plainJs(p.deposits.map(x => [x.d, x.amt, !!x.crm])), [[3, 17312000, false], [8, 29421000, false], [8, 200000, true], [11, 300000, true]]);
  assert.equal(p.otherCredits, 1);
  const ck = sb.parseCkDvBankReport(lines);
  assert.equal(ck.count, 1, "CK DV chỉ còn khoản khách chuyển khoản");
  assert.equal(ck.total, 35000);
});

test("60. Báo cáo thanh toán thẻ thật (ẩn danh) 01–12/12: 7 loại thẻ, tổng file, app nhập đủ thì cả tháng khớp", async () => {
  const m = resetSandboxDayEnv(sb, { day: 12, month: 12, year: 2026 });
  const lines = await readRealAnonLines(REAL_ANON_CARD_NAME);
  assert.equal(sb.autoDetectReportType(lines, REAL_ANON_CARD_NAME), "card");
  const dt = sb.detectReportDateFromText(lines, REAL_ANON_CARD_NAME);
  assert.deepEqual(plainJs([dt.isRange, dt.fromDate.day, dt.toDate.day]), [true, 1, 12], "không lấy nhầm 'Ngày in báo cáo'");

  const p = sb.parseCardPaymentReportMulti(lines, REAL_ANON_CARD_NAME);
  assert.equal(p.ok, true);
  assert.equal(p.rows.length, 172, "bỏ 5 dòng đầu công ty, Tồn tiền đầu/cuối kỳ, Tổng cộng");
  assert.equal(p.fileTotal, 1717216120);
  const sum = (arr, f) => arr.reduce((acc, r) => { acc[f(r)] = (acc[f(r)] || 0) + r.amt; return acc; }, {});
  assert.deepEqual(plainJs(sum(p.rows, r => r.key)), {
    mb_qr_code: 1054631900, vnpay: 22258000, payoo: 468050220, onepay: 167688000,
    momo_online: 499000, vnp_online: 3590000, kredivo_online: 499000
  });
  assert.equal(p.rows.filter(r => !r.key).length, 0, "ONEPAY, MoMo Online, VNP-ONLINE, Kredivo Online đều nhận đúng loại");
  const byDay = sum(p.rows, r => r.d);
  assert.equal(byDay[1], 423020000);
  assert.equal(byDay[12], 14269000);
  assert.equal(Object.keys(byDay).length, 12);

  // Thu ngân ngoài danh sách -> thêm vào 2 ô trống để nhận đủ người
  const extra = [["700105", "Thu ngân 425"], ["700106", "Thu ngân 529"]];
  extra.forEach(([code, full], i) => { m.staff[7 + i] = { name: full, fullName: full, erpCode: code, bccs: "", erpHashes: [] }; });
  vm.runInContext("dbDataRevision++; calcDayRenderCache = null;", sb);
  // App nhập đúng theo báo cáo (người × loại thẻ × ngày)
  p.rows.forEach(r => {
    const s = sb.matchStaffIndex(r.cashier, m, r.d);
    assert.ok(s >= 0, `nhận được thu ngân ${r.cashierCode}`);
    const d = m.days[r.d];
    d.vals[r.key][s] = (d.vals[r.key][s] || 0) + r.amt;
  });
  vm.runInContext("dbDataRevision++; calcDayRenderCache = null;", sb);
  sb.__cardPfReal = [p];
  vm.runInContext("cardRecData = null; applyCardRecParsedFiles(__cardPfReal);", sb);
  const rec = sb.computeCardReconcileForCurrentMonth();
  assert.equal(rec.rows.length, 12);
  assert.deepEqual(plainJs(rec.rows.filter(r => r.st !== "ok").map(r => [r.day, r.st])), []);
  assert.equal(rec.counts.ok, 12);
  assert.equal(rec.totals.rep, 1717216120);
  assert.equal(rec.totals.app, 1717216120);

  // Ghi nhầm 1 giao dịch ONEPAY sang người khác -> ngày đó báo "staff", tổng vẫn khớp
  const tx = p.rows.find(r => r.key === "onepay");
  const s0 = sb.matchStaffIndex(tx.cashier, m, tx.d);
  const sOther = s0 === 1 ? 2 : 1;
  m.days[tx.d].vals.onepay[s0] -= tx.amt;
  m.days[tx.d].vals.onepay[sOther] = (m.days[tx.d].vals.onepay[sOther] || 0) + tx.amt;
  vm.runInContext("dbDataRevision++; calcDayRenderCache = null;", sb);
  const rec2 = sb.computeCardReconcileForCurrentMonth();
  assert.equal(rec2.rows.find(r => r.day === tx.d).st, "staff");
  assert.equal(rec2.totals.app, 1717216120);
  assert.equal(sb.__saveDBCalls.length, 0, "đối chiếu thẻ chỉ đọc");
});

test("61. BCCS2 (DV 098) + Doanh số theo NV (ERP) thật ẩn danh ngày 12/12: nhận loại, ngày, chia đúng 6 NV, HĐ 098 khớp", async () => {
  const m = resetSandboxDayEnv(sb, { day: 12, month: 12, year: 2026 });
  addRealAnonExtraStaff(m);
  const bccs = await readRealAnonLines(REAL_ANON_BCCS_NAME);
  const erp = await readRealAnonLines(REAL_ANON_ERP_NAME);
  assert.equal(sb.autoDetectReportType(bccs, REAL_ANON_BCCS_NAME), "bccs");
  assert.equal(sb.autoDetectReportType(erp, REAL_ANON_ERP_NAME), "erp");
  for (const [lines, nm] of [[bccs, REAL_ANON_BCCS_NAME], [erp, REAL_ANON_ERP_NAME]]) {
    const dt = sb.detectReportDateFromText(lines, nm);
    assert.deepEqual(plainJs([dt.day, dt.month, dt.year, dt.isRange]), [12, 12, 2026, false],
      `${nm}: lấy ngày báo cáo 12/12, không lấy ngày in 13/12 hay ngày trong tên file`);
  }

  const upload = async (lines, nm, type) => {
    vm.runInContext(`uploadContext = { day: 12, type: ${JSON.stringify(type)}, fileName: ${JSON.stringify(nm)}, fromFile: true };`, sb);
    sb.document.getElementById("reportPasteArea").value = lines.join("\n");
    await sb.processUploadedReport();
    assert.equal(vm.runInContext("pendingImportState", sb), null, `${type}: đủ NV, không hỏi NV lạ (kể cả dòng 'null - null')`);
  };
  await upload(bccs, REAL_ANON_BCCS_NAME, "bccs");
  await upload(erp, REAL_ANON_ERP_NAME, "erp");

  const d = m.days[12];
  // Phương(0) Toán(1) Trang(2) Dũng(3) Đức Anh(4) Thắng(5)
  assert.deepEqual(plainJs(d.vals.dv098.slice(0, 6)), [275000, 85000, 0, 425000, 195000, 120000]);
  assert.deepEqual(plainJs(d.vals.bank.slice(0, 6)), [24476802, 944564, 0, 8063452, 25691673, 0],
    "BankPlus gồm Thu hộ tại quầy + Nạp tiền (BP_A_400000)");
  assert.deepEqual(plainJs(d.vals.erp.slice(0, 6)), [36830000, 350000, 0, 30729000, 42679000, 360000]);
  assert.equal(d.vals.erp.reduce((a, b) => a + b, 0), 110948000, "= dòng Tổng cộng của file ERP");
  assert.equal(d.vals.dv098.reduce((a, b) => a + b, 0) + d.vals.bank.reduce((a, b) => a + b, 0), 60276491, "= Tiền có VAT dòng TỔNG CỘNG BCCS2");

  assert.ok(d.hd098 && d.hd098.rows.length === 5);
  assert.equal(d.hd098.total, 1100000);
  assert.equal(d.hd098.rows.reduce((a, r) => a + r.amt, 0), 1100000);
  const rt = (await sb.parseXlsxToTSV(await sb.buildHd098XlsxBlob(d.hd098.rows).arrayBuffer())).split("\n").slice(1).filter(l => l.trim());
  assert.equal(rt.length, 5);
  assert.equal(Math.round(rt.reduce((a, l) => a + sb.parseNumberVN(l.split("\t")[7]), 0)), 1100000);
});

test("62. Đối chiếu thẻ (blank ref khác thu ngân & file chồng lấn fileTotal) + Đối chiếu NH (T7 tháng sau & crmByDay theo TK)", () => {
  const m = resetSandboxDayEnv(sb, { day: 12, month: 12, year: 2026 });

  // 1. Hai file từ 2 thu ngân khác nhau cùng ngày, mã phiếu/HĐ trống, cùng loại & số tiền -> KHÔNG được khử trùng nhầm
  const fCashier1 = sb.parseCardPaymentReportMulti([
    "NGÀY\tMÃ PHIẾU\tTHU NGÂN\tKHÁCH HÀNG\tHĐ CÀ THẺ\tLOẠI THẺ\tTIỀN THU",
    "05/12/2026\t\t700101 - Nguyễn Thu Trang\tKhách A\t\tMB QR Code\t500,000",
    "Tổng cộng\t\t\t\t\t\t500,000"
  ], "trang.xlsx");
  const fCashier2 = sb.parseCardPaymentReportMulti([
    "NGÀY\tMÃ PHIẾU\tTHU NGÂN\tKHÁCH HÀNG\tHĐ CÀ THẺ\tLOẠI THẺ\tTIỀN THU",
    "05/12/2026\t\t700102 - Lê Ngọc Toán\tKhách B\t\tMB QR Code\t500,000",
    "Tổng cộng\t\t\t\t\t\t500,000"
  ], "toan.xlsx");
  const mergedCashiers = sb.buildCardRecData([fCashier1, fCashier2], 2026, 12);
  assert.equal(mergedCashiers.rows.length, 2, "2 thu ngân khác nhau cùng blank ref phải giữ đủ cả 2 dòng");
  assert.equal(mergedCashiers.fileTotal, 1000000);
  const dupCashier = sb.buildCardRecData([fCashier1, fCashier1], 2026, 12);
  assert.equal(dupCashier.rows.length, 1);
  assert.equal(dupCashier.fileTotal, 500000, "Nạp trùng cùng file không được nhân đôi fileTotal");

  // 2. Hai file chồng ngày (1–15 và 1–31): fileTotal phải trừ phần giao dịch trùng đã bỏ qua
  const f1 = sb.parseCardPaymentReportMulti([
    "NGÀY\tMÃ PHIẾU\tTHU NGÂN\tLOẠI THẺ\tTIỀN THU",
    "01/12/2026\tMP01\t700101 - Trang\tMB QR Code\t500,000",
    "Tổng cộng\t\t\t\t500,000"
  ], "d1_15.xlsx");
  const f2 = sb.parseCardPaymentReportMulti([
    "NGÀY\tMÃ PHIẾU\tTHU NGÂN\tLOẠI THẺ\tTIỀN THU",
    "01/12/2026\tMP01\t700101 - Trang\tMB QR Code\t500,000",
    "20/12/2026\tMP02\t700101 - Trang\tPayoo\t700,000",
    "Tổng cộng\t\t\t\t1,200,000"
  ], "d1_31.xlsx");
  const mergedOverlap = sb.buildCardRecData([f1, f2], 2026, 12);
  assert.equal(mergedOverlap.rows.length, 2);
  assert.equal(mergedOverlap.fileTotal, 1200000, "fileTotal không được cộng trùng 500k của giao dịch MP01 đã khử");

  // 3. getNextBankDepositDay: tháng 01/2027 cài defaultSatSubmit = 'Không' -> qua 1/1 (lễ), 2/1 (T7 không nộp), 3/1 (CN) sang 4/1 (= 35)
  const metaOff = () => ({ valid: true, isOff: true });
  vm.runInContext(`db["2027-01"] = { defaultSatSubmit: "Không", holidays: [1], days: {} };`, sb);
  assert.equal(sb.getNextBankDepositDay(31, metaOff, 2026, 12), 35);
  vm.runInContext(`db["2027-01"].days[2] = { satSubmit: "Có" };`, sb);
  assert.equal(sb.getNextBankDepositDay(31, metaOff, 2026, 12), 33);
  vm.runInContext(`delete db["2027-01"];`, sb);

  // 4. crmByDay tách theo tài khoản (bm & dv cùng ngày không bị gộp đè) và render tôn trọng bộ lọc tài khoản
  const recBoth = sb.reconcileBankDeposits([], {
    items: [
      { a: "bm", d: 5, t: "10:00", ref: "CRM_BM", amt: 200000, crm: 1 },
      { a: "dv", d: 5, t: "11:00", ref: "CRM_DV", amt: 300000, crm: 1 }
    ],
    cov: { bm: 10, dv: 10 }
  }, { daysInMonth: 31, todayAbs: 12 });
  assert.equal(Object.keys(recBoth.crmByDay).length, 2);
  assert.ok(Object.values(recBoth.crmByDay).some(x => x.acc === "bm" && x.total === 200000));
  assert.ok(Object.values(recBoth.crmByDay).some(x => x.acc === "dv" && x.total === 300000));

  m.bankDeps = {
    items: [
      { a: "bm", d: 5, t: "10:00", ref: "CRM_BM", amt: 200000, crm: 1 },
      { a: "dv", d: 5, t: "11:00", ref: "CRM_DV", amt: 300000, crm: 1 }
    ],
    cov: { bm: 10, dv: 10 },
    files: ["bm.xlsx", "dv.xlsx"],
    at: 1000
  };
  sb.openBankReconcileModal();
  const bodyAll = sb.document.getElementById("bankReconcileBody").innerHTML;
  assert.ok(bodyAll.includes("TK Bán máy") && bodyAll.includes("200.000"));
  assert.ok(bodyAll.includes("TK Dịch vụ") && bodyAll.includes("300.000"));
  sb.setBankRecFilter("acc", "bm");
  const bodyBm = sb.document.getElementById("bankReconcileBody").innerHTML;
  assert.ok(bodyBm.includes("Nộp tiền qua máy CRM (TK Bán máy)"));
  assert.equal(bodyBm.includes("Nộp tiền qua máy CRM (TK Dịch vụ)"), false);
  sb.setBankRecFilter("acc", "all");
  sb.closeBankReconcileModal();
  m.bankDeps = null;
});

test("63. Tier-5 Loop-2: Đối chiếu thẻ (TIỀN CHI Tổng cộng & fileTotal âm/0 khi khử trùng) + Đối chiếu NH (kế thừa T7 tháng sau, CRM Bán máy & CRM đầu tháng sau)", () => {
  // Case 2a: parseCardPaymentReportMulti trừ TIỀN CHI trên dòng Tổng cộng + buildCardRecData đồng nhất với rowsSum
  const cardWithChi = sb.parseCardPaymentReportMulti([
    "NGÀY\tMÃ PHIẾU\tTHU NGÂN\tLOẠI THẺ\tTIỀN THU\tTIỀN CHI",
    "05/12/2026\tMP10\t700101 - Trang\tMB QR Code\t1,000,000\t0",
    "05/12/2026\tMP11\t700101 - Trang\tMB QR Code\t0\t400,000",
    "Tổng cộng\t\t\t\t1,000,000\t400,000"
  ], "chi_single.xlsx");
  assert.equal(cardWithChi.ok, true);
  assert.equal(cardWithChi.fileTotal, 600000);
  const builtSingle = sb.buildCardRecData([cardWithChi], 2026, 12);
  assert.equal(builtSingle.fileTotal, 600000);
  assert.equal(builtSingle.rows.reduce((a, r) => a + r.amt, 0), 600000);

  // Case 2b: file B có GD tháng trước (+500k), GD trùng với file A (+500k) và hoàn tiền (-500k) -> fileTotal phải bằng rowsSum (0)
  const fA = sb.parseCardPaymentReportMulti([
    "NGÀY\tMÃ PHIẾU\tTHU NGÂN\tLOẠI THẺ\tTIỀN THU\tTIỀN CHI",
    "05/12/2026\tMP01\t700101 - Trang\tMB QR Code\t500,000\t0",
    "Tổng cộng\t\t\t\t500,000\t0"
  ], "fA.xlsx");
  const fB = sb.parseCardPaymentReportMulti([
    "NGÀY\tMÃ PHIẾU\tTHU NGÂN\tLOẠI THẺ\tTIỀN THU\tTIỀN CHI",
    "30/11/2026\tMP00\t700101 - Trang\tMB QR Code\t500,000\t0",
    "05/12/2026\tMP01\t700101 - Trang\tMB QR Code\t500,000\t0",
    "05/12/2026\tMP02\t700101 - Trang\tMB QR Code\t0\t500,000",
    "Tổng cộng\t\t\t\t1,000,000\t500,000"
  ], "fB.xlsx");
  assert.equal(fB.fileTotal, 500000);
  const mergedNet = sb.buildCardRecData([fA, fB], 2026, 12);
  assert.equal(mergedNet.rows.reduce((a, r) => a + r.amt, 0), 0);
  assert.equal(mergedNet.fileTotal, 0, "Không được kẹp Math.max(0,...) trên từng file khi trừ dup + otherMonth ra âm");

  // File chỉ có tổng ròng 0 (thu 500k - chi 500k) vẫn giữ ngữ nghĩa có Tổng cộng khi ghép cùng file thiếu Tổng cộng
  const fNoTot = sb.parseCardPaymentReportMulti([
    "NGÀY\tMÃ PHIẾU\tTHU NGÂN\tLOẠI THẺ\tTIỀN THU\tTIỀN CHI",
    "05/12/2026\tMP03\t700101 - Trang\tMB QR Code\t1,000,000\t0"
  ], "no_tot.xlsx");
  const fZeroTot = sb.parseCardPaymentReportMulti([
    "NGÀY\tMÃ PHIẾU\tTHU NGÂN\tLOẠI THẺ\tTIỀN THU\tTIỀN CHI",
    "30/11/2026\tMP04\t700101 - Trang\tMB QR Code\t500,000\t0",
    "05/12/2026\tMP05\t700101 - Trang\tMB QR Code\t0\t500,000",
    "Tổng cộng\t\t\t\t500,000\t500,000"
  ], "zero_tot.xlsx");
  assert.equal(fZeroTot.fileTotal, 0);
  const mergedZero = sb.buildCardRecData([fNoTot, fZeroTot], 2026, 12);
  assert.equal(mergedZero.fileTotal, 500000);

  // Case 3a: getNextBankDepositDay kế thừa defaultSatSubmit từ tháng trước khi db[nextMk] chưa tồn tại
  const m = resetSandboxDayEnv(sb, { day: 31, month: 12, year: 2026 });
  const metaOff = () => ({ valid: true, isOff: true });
  vm.runInContext(`delete db["2027-01"]; db["2026-12"].defaultSatSubmit = "Không";`, sb);
  assert.equal(sb.getNextBankDepositDay(31, metaOff, 2026, 12), 35, "db['2027-01'] chưa mở -> kế thừa defaultSatSubmit='Không' -> 04/01 (35)");
  vm.runInContext(`db["2026-12"].defaultSatSubmit = "Có";`, sb);
  assert.equal(sb.getNextBankDepositDay(31, metaOff, 2026, 12), 33, "Kế thừa defaultSatSubmit='Có' -> 02/01 (33)");

  // Case 3b: totCard('bm') cộng và hiển thị Nộp CRM TK Bán máy; CRM đầu tháng sau (n:1) khớp giấy nộp cuối tháng và hiển thị ở crmHtml
  m.days[2].vals.erp[0] = 500000;
  m.days[2].staffDenoms[0] = [1, 0, 0, 0, 0, 0, 0, 0, 0]; // 500k BM (ngày 2 T4, không gộp cuối tuần)
  m.days[31].vals.bank[0] = 300000;
  m.days[31].staffDenoms[0] = [0, 1, 1, 0, 0, 0, 0, 0, 0]; // 300k DV
  m.bankDeps = {
    items: [
      { a: "bm", d: 2, t: "18:00", ref: "CRM_BM2", amt: 500000, crm: 1 },
      { a: "dv", d: 1, n: 1, t: "09:00", ref: "CRM_DV_JAN1", amt: 300000, crm: 1 }
    ],
    cov: { bm: 35, dv: 35 },
    files: ["bm.xlsx", "dv.xlsx"],
    at: 1000
  };
  vm.runInContext("dbDataRevision++; calcDayRenderCache = null;", sb);
  const rec = sb.computeBankReconcileForCurrentMonth();
  const row2Bm = rec.rows.find(r => r.day === 2 && r.acc === "bm");
  const row31Dv = rec.rows.find(r => r.day === 31 && r.acc === "dv");
  assert.equal(row2Bm.st, "ok_crm");
  assert.equal(row31Dv.st, "ok_crm", "CRM đầu tháng sau (01/01) phải khớp giấy nộp ngày cuối tháng 31/12");
  assert.equal(rec.crmByDay["dv|n1"].used, true);

  sb.openBankReconcileModal();
  const html = sb.document.getElementById("bankReconcileBody").innerHTML;
  assert.match(html, /TK Bán máy[\s\S]*?Nộp CRM:\s*<strong>500\.000<\/strong>\s*đ[\s\S]*?Chênh \(tiền vào − giấy nộp\):\s*<strong>0<\/strong>\s*đ/);
  assert.match(html, /Nộp tiền qua máy CRM \(TK Dịch vụ\)[\s\S]*?Ngày <strong>01\/01<\/strong>/);
  sb.closeBankReconcileModal();
  m.bankDeps = null;

  // Case 2c (Loop-3): renderCardReconcileBody hiển thị "Dòng Tổng cộng trong file: 0 đ" khi tổng ròng = 0, và ẩn khi file không có dòng Tổng cộng
  sb.setCardRecData(mergedNet);
  sb.renderCardReconcileBody();
  const cardZeroHtml = sb.document.getElementById("cardReconcileBody").innerHTML;
  assert.ok(cardZeroHtml.includes("Dòng Tổng cộng trong file: 0 đ"), cardZeroHtml);
  const builtNoTot = sb.buildCardRecData([fNoTot], 2026, 12);
  assert.equal(builtNoTot.fileTotal, null);
  sb.setCardRecData(builtNoTot);
  sb.renderCardReconcileBody();
  const cardNoTotHtml = sb.document.getElementById("cardReconcileBody").innerHTML;
  assert.equal(cardNoTotHtml.includes("Dòng Tổng cộng trong file:"), false, cardNoTotHtml);
  sb.setCardRecData(null);
});

test("64. Tier-5 Loop-5 (Finding 5): reconcileCardReport bỏ qua loại thẻ ngoài 12 nhóm (!r.key) khi cộng repStaff và dùng repSupported.length", () => {
  const m = resetSandboxDayEnv(sb, { day: 12, month: 12, year: 2026 });
  m.staff[1] = { name: "Toán", fullName: "Lê Ngọc Toán", erpCode: "100001", bccs: "", erpHashes: [] };
  m.days[5].vals.vnpay[1] = 400000;
  vm.runInContext("matchStaffPrepCache.clear(); dbDataRevision++; calcDayRenderCache = null;", sb);

  const parsed = sb.parseCardPaymentReportMulti([
    "NGÀY\tMÃ PHIẾU\tSIÊU THỊ\tTHU NGÂN\tKHÁCH HÀNG\tHĐ CÀ THẺ\tLOẠI THẺ\tTIỀN THU\tPHÍ THẺ",
    "05/12/2026\tMP001\tHNI23\t100001 - Toan\tKhach A\tHD1\tVNPAY\t400,000\t0",
    "05/12/2026\tMP002\tHNI23\t100001 - Toan\tKhach B\tHD2\tZALOPAY\t250,000\t0",
    "07/12/2026\tMP003\tHNI23\t100001 - Toan\tKhach C\tHD3\tZALOPAY\t250,000\t0",
    "08/12/2026\tMP004\tHNI23\t100001 - Toan\tKhach D\tHD4\tZALOPAY\t250,000\t0"
  ], "card_unknown_types.xlsx");
  assert.equal(parsed.ok, true);
  m.days[8].vals.vnpay[1] = 100000;
  vm.runInContext("dbDataRevision++; calcDayRenderCache = null;", sb);

  const data = sb.buildCardRecData([parsed], 2026, 12);
  assert.equal(data.unknownTypes["ZALOPAY"], 750000);
  const rec = sb.reconcileCardReport(data, m, { daysInMonth: 31 });

  const row5 = rec.rows.find(r => r.day === 5);
  assert.ok(row5);
  assert.equal(row5.st, "ok", "Loại thẻ lạ ZALOPAY không được làm lệch người nhập ở ngày 5");
  assert.equal(row5.rep, 400000);
  assert.equal(row5.app, 400000);
  assert.equal(row5.count, 1, "row5.count chỉ đếm giao dịch thuộc 12 nhóm thẻ hỗ trợ");
  assert.equal(row5.staffDiffs.length, 0);

  assert.equal(rec.rows.find(r => r.day === 7), undefined, "Ngày chỉ có loại thẻ lạ và app=0 không được tạo dòng lệch rỗng");

  const row8 = rec.rows.find(r => r.day === 8);
  assert.ok(row8);
  assert.equal(row8.st, "extra", "Ngày chỉ có loại thẻ lạ nhưng app có số thẻ phải xếp loại extra");
  assert.equal(row8.count, 0);
  assert.equal(rec.counts.staff, 0);
});

test("65. Tier-5 Loop-6 (Bug 4): applyManagerReconcileSelection & confirmExtraStaffImport chặn ghi đè khi ngày bị khóa trước hoặc trong lúc chờ uiConfirm", async () => {
  const startAlerts = sb.__alertHistory.length;
  const recentAlerts = () => sb.__alertHistory.slice(startAlerts);
  try {
    // A. applyManagerReconcileSelection khi ngày vừa bị khóa lúc modal đang mở
    const m1 = resetSandboxDayEnv(sb, { day: 10, month: 12, year: 2026 });
    m1.days[10].vals.erp[0] = 100000;
    sb.openManagerReconcileModal({
      day: 10, type: "erp", knownSums: { erp: [500000, 0, 0, 0, 0, 0, 0, 0, 0] },
      knownMatchedRows: 1, unknownList: [], knownCardItems: [], cardPoolItems: [], knownCcqItems: [],
      fileReportedTotal: 500000, hasBankInFile: false
    }, [], false, false);
    m1.days[10].locked = true;
    const chk = sb.document.querySelector(".mgr-reconcile-chk");
    if (chk) chk.checked = true;
    sb.applyManagerReconcileSelection();
    assert.equal(m1.days[10].vals.erp[0], 100000, "applyManagerReconcileSelection không được sửa ngày đã khóa");
    assert.equal(sb.document.getElementById("managerReconcileModal").classList.contains("open"), false);
    assert.ok(recentAlerts().some(a => /khóa chỉnh sửa/.test(a)));

    // B. confirmExtraStaffImport khi ngày bị khóa trước khi bấm Xác nhận
    const m2 = resetSandboxDayEnv(sb, { day: 11, month: 12, year: 2026 });
    const markB = sb.__alertHistory.length;
    sb.openExtraStaffModal({
      day: 11, type: "erp", knownSums: { erp: Array(9).fill(0) }, knownMatchedRows: 0,
      unknownList: [{ key: "erp:888888", displayLabel: "888888 - New", fullName: "New", shortName: "New", erpCode: "888888", bccs: "", values: { erp: 750000 }, total: 750000, rowCount: 1, items: [] }],
      knownCardItems: [], cardPoolItems: [], knownCcqItems: [], fileReportedTotal: 750000, hasBankInFile: false
    });
    m2.days[11].locked = true;
    await sb.confirmExtraStaffImport(true);
    assert.equal(m2.days[11].vals.erp[6], 0, "confirmExtraStaffImport phải chặn ghi ngày đã khóa");
    assert.equal(sb.document.getElementById("extraStaffModal").classList.contains("open"), false);
    assert.ok(sb.__alertHistory.slice(markB).some(a => /khóa chỉnh sửa/.test(a)));

    // C. confirmExtraStaffImport khi ngày bị khóa TRONG LÚC đang mở uiConfirm trùng cột NV
    const m3 = resetSandboxDayEnv(sb, { day: 12, month: 12, year: 2026 });
    const markC = sb.__alertHistory.length;
    m3.days[12].vals.erp[0] = 200000;
    sb.openExtraStaffModal({
      day: 12, type: "erp", knownSums: { erp: Array(9).fill(0) }, knownMatchedRows: 0,
      unknownList: [{ key: "erp:999999", displayLabel: "999999 - Clash", fullName: "Clash", shortName: "Clash", erpCode: "999999", bccs: "", values: { erp: 300000 }, total: 300000, rowCount: 1, items: [] }],
      knownCardItems: [], cardPoolItems: [], knownCcqItems: [], fileReportedTotal: 300000, hasBankInFile: false
    });
    const selSlot = sb.document.querySelector('.extra-staff-slot[data-idx="0"]');
    if (selSlot) selSlot.value = "0";
    const origConfirm = sb.uiConfirm;
    let resolveConfirm = null;
    let confirmShown = false;
    sb.uiConfirm = () => new Promise(res => { confirmShown = true; resolveConfirm = res; });
    try {
      const pConfirm = sb.confirmExtraStaffImport(true);
      await new Promise(r => setTimeout(r, 15));
      assert.equal(confirmShown, true, "Phải mở hộp thoại xác nhận cộng chung cột 0");
      m3.days[12].locked = true;
      resolveConfirm(true);
      await pConfirm;
    } finally {
      sb.uiConfirm = origConfirm;
    }
    assert.equal(m3.days[12].vals.erp[0], 200000, "Không được cộng đè lên cột đã khóa sau khi await uiConfirm");
    assert.equal(sb.document.getElementById("extraStaffModal").classList.contains("open"), false);
    assert.ok(sb.__alertHistory.slice(markC).some(a => /khóa chỉnh sửa/.test(a)));

    // D. Ngày chưa khóa vẫn nạp bình thường
    const m4 = resetSandboxDayEnv(sb, { day: 14, month: 12, year: 2026 });
    sb.openExtraStaffModal({
      day: 14, type: "erp", knownSums: { erp: Array(9).fill(0) }, knownMatchedRows: 0,
      unknownList: [{ key: "erp:777777", displayLabel: "777777 - OK", fullName: "OK", shortName: "OK", erpCode: "777777", bccs: "", values: { erp: 450000 }, total: 450000, rowCount: 1, items: [] }],
      knownCardItems: [], cardPoolItems: [], knownCcqItems: [], fileReportedTotal: 450000, hasBankInFile: false
    });
    await sb.confirmExtraStaffImport(true);
    assert.equal(m4.days[14].vals.erp[6], 450000, "Ngày mở khóa vẫn nạp bình thường");
  } finally {
    sb.closeManagerReconcileModal(false);
    sb.closeExtraStaffModal();
    Array.from(sb.document.querySelectorAll(".hni-dlg-bd")).forEach(el => {
      const cancel = el.querySelector(".hni-dlg-cancel") || el.querySelector(".hni-dlg-okbtn");
      if (cancel && typeof cancel.onclick === "function") cancel.onclick();
      el.remove();
    });
  }
});




