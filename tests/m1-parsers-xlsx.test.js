"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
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

test("1. parseXlsxToTSV: deflate-raw, rPh, inlineStr, scientific floats, and workbook.xml/numeric sheet ordering", async () => {
  // 1a. workbook.xml orders custom sheet & sheet10.xml before sheet2.xml (skipping hidden sheet)
  const ab1 = buildTestXlsxBuffer({
    compress: true,
    sharedStrings: [{ t: "Tiêu đề", rPh: "TieuDeRuby" }, "4.2302E8"],
    sheets: [
      {
        name: "HiddenSheet",
        sheetId: 1,
        rId: "rId10",
        path: "worksheets/sheet1.xml",
        state: "hidden",
        rows: matrixToRows([["SHOULD_SKIP_HIDDEN"]])
      },
      {
        name: "CustomMain",
        sheetId: 2,
        rId: "rId11",
        path: "custom/report_main.xml",
        useNsPrefix: true,
        rows: [
          {
            r: 1,
            cells: [
              { ref: "A1", t: "s", v: 0 },
              { ref: "B1", t: "inlineStr", inlineStr: "Inline Giá trị", rPh: "PhoneticSkip" },
              { ref: "K4", v: "4.2302E8" }
            ]
          }
        ]
      },
      {
        name: "SecondSheet",
        sheetId: 3,
        rId: "rId12",
        path: "worksheets/sheet2.xml",
        rows: matrixToRows([["SECOND_SHEET_DATA"]])
      }
    ]
  });
  const tsv1 = await sb.parseXlsxToTSV(ab1);
  assert.ok(tsv1.includes("Tiêu đề\tInline Giá trị"), `Expected rPh stripped in sharedStrings & inlineStr: ${tsv1}`);
  assert.ok(!tsv1.includes("TieuDeRuby") && !tsv1.includes("PhoneticSkip"));
  assert.ok(!tsv1.includes("SHOULD_SKIP_HIDDEN") && !tsv1.includes("SECOND_SHEET_DATA"));
  assert.ok(tsv1.includes("423020000"), `Expected scientific float decoded: ${tsv1}`);
  assert.equal(tsv1.split("\t").length, 11, "Sparse cell K4 should pad intermediate columns");

  // 1b. Without workbook.xml, fallback sorts sheet2.xml before sheet10.xml (numeric, not lexical)
  const ab2 = buildTestXlsxBuffer({
    includeWorkbook: false,
    sheets: [
      { name: "S10", path: "worksheets/sheet10.xml", rows: matrixToRows([["FROM_SHEET_10"]]) },
      { name: "S2", path: "worksheets/sheet2.xml", rows: matrixToRows([["FROM_SHEET_2"]]) }
    ]
  });
  const tsv2 = await sb.parseXlsxToTSV(ab2);
  assert.equal(tsv2.trim(), "FROM_SHEET_2");
});

test("2. parseXlsxToTSV: excludes time-only built-ins (18..21, 45..47) and custom hh:mm:ss while formatting true dates", async () => {
  const ab = buildTestXlsxBuffer({
    numFmts: [
      { id: 165, code: "[$-1010409]dd/MM/yyyy" },
      { id: 166, code: '"Ngày "dd/mm/yyyy' },
      { id: 167, code: "hh:mm:ss" },
      { id: 168, code: "[h]:mm:ss" },
      { id: 169, code: "h:mm AM/PM" },
      { id: 170, code: "mm:ss" }
    ],
    // xf indices: 0=14(date), 1=22(datetime), 2=165(date), 3=166(date), 4=18(time), 5=20(time), 6=45(time), 7=46(time), 8=47(time), 9=167(hh:mm:ss), 10=168([h]:mm:ss), 11=169(h:mm AM/PM), 12=170(mm:ss)
    cellXfs: [14, 22, 165, 166, 18, 20, 45, 46, 47, 167, 168, 169, 170],
    sheets: [{
      name: "DatesVsTimes",
      rows: [
        {
          r: 1,
          cells: [
            { ref: "A1", s: 0, v: 46357 },
            { ref: "B1", s: 1, v: 46357.5 },
            { ref: "C1", s: 2, v: 46357 },
            { ref: "D1", s: 3, v: 46357 },
            { ref: "E1", s: 4, v: 0.5 },
            { ref: "F1", s: 5, v: 0.5 },
            { ref: "G1", s: 6, v: 0.5 },
            { ref: "H1", s: 7, v: 25000 },
            { ref: "I1", s: 8, v: 46357.5 },
            { ref: "J1", s: 9, v: 0.5 },
            { ref: "K1", s: 10, v: 25000 },
            { ref: "L1", s: 11, v: 0.5 },
            { ref: "M1", s: 12, v: 0.5 },
            { ref: "N1", t: "str", s: 0, v: "25000" }
          ]
        }
      ]
    }]
  });
  const tsv = await sb.parseXlsxToTSV(ab);
  const cols = tsv.split("\t");
  assert.equal(cols[0], "01/12/2026");
  assert.equal(cols[1], "01/12/2026 12:00");
  assert.equal(cols[2], "01/12/2026");
  assert.equal(cols[3], "01/12/2026");
  assert.equal(cols[4], "0.5");
  assert.equal(cols[5], "0.5");
  assert.equal(cols[6], "0.5");
  assert.equal(cols[7], "25000");
  assert.equal(cols[8], "46357.5");
  assert.equal(cols[9], "0.5");
  assert.equal(cols[10], "25000");
  assert.equal(cols[11], "0.5");
  assert.equal(cols[12], "0.5");
  assert.equal(cols[13], "25000", "t='str' cell with date style must not convert serial");
  assert.ok(!tsv.includes("1899-12-30") && !tsv.includes("30/12/1899"));
});

test("3. readReportFileToText: UTF-16LE/BE, quoted multiline CSV, SpreadsheetML (ss:Index/MergeAcross), HTML table, and OLE2/ZIP errors", async () => {
  // UTF-16LE with BOM
  const utf16LeStr = "MÃ NV\tTÊN\n700102\tToán";
  const leBuf = Buffer.concat([Buffer.from([0xFF, 0xFE]), Buffer.from(utf16LeStr, "utf16le")]);
  assert.equal(await sb.readReportFileToText(new File([leBuf], "le.tsv")), utf16LeStr);

  // UTF-16BE with BOM
  const beBody = Buffer.from(utf16LeStr, "utf16le");
  for (let i = 0; i < beBody.length; i += 2) { const tmp = beBody[i]; beBody[i] = beBody[i + 1]; beBody[i + 1] = tmp; }
  const beBuf = Buffer.concat([Buffer.from([0xFE, 0xFF]), beBody]);
  assert.equal(await sb.readReportFileToText(new File([beBuf], "be.tsv")), utf16LeStr);

  // Quoted multiline CSV
  const mlCsv = `"STT","MÔ TẢ","SỐ TIỀN"\n1,"Khách hàng\nNộp tiền","1,250,000"`;
  const csvOut = await sb.readReportFileToText(new File([mlCsv], "ml.csv"));
  assert.equal(csvOut.split("\n").length, 2);
  assert.ok(csvOut.includes("Khách hàng Nộp tiền"));

  // SpreadsheetML with ss: namespace & ss:Index & ss:MergeAcross
  const ssXml = `<?xml version="1.0"?>
    <ss:Workbook xmlns:ss="urn:schemas-microsoft-com:office:spreadsheet">
      <ss:Worksheet ss:Name="S1"><ss:Table>
        <ss:Row>
          <ss:Cell ss:MergeAcross="1"><ss:Data ss:Type="String">Gộp 2 cột</ss:Data></ss:Cell>
          <ss:Cell><ss:Data ss:Type="Number">50000</ss:Data></ss:Cell>
        </ss:Row>
        <ss:Row>
          <ss:Cell ss:Index="3"><ss:Data ss:Type="Number">75000</ss:Data></ss:Cell>
        </ss:Row>
      </ss:Table></ss:Worksheet>
    </ss:Workbook>`;
  const ssOut = await sb.readReportFileToText(new File([ssXml], "legacy.xml"));
  assert.equal(ssOut, "Gộp 2 cột\t\t50000\n\t\t75000");

  // HTML table
  const htmlTbl = `<html><body><table><tr><th>Mã</th><th>Số tiền</th></tr><tr><td>700102</td><td>100000</td></tr></table></body></html>`;
  const htmlOut = await sb.readReportFileToText(new File([htmlTbl], "rep.html"));
  assert.equal(htmlOut, "Mã\tSố tiền\n700102\t100000");

  // OLE2 .xls rejection (even if renamed .xlsx)
  const ole2 = new Uint8Array([0xD0, 0xCF, 0x11, 0xE0, 0xA1, 0xB1, 0x1A, 0xE1]);
  await assert.rejects(() => sb.readReportFileToText(new File([ole2], "old.xls")), /Định dạng \.xls nhị phân cũ/);
  await assert.rejects(() => sb.readReportFileToText(new File([ole2], "fake.xlsx")), /Định dạng \.xls nhị phân cũ/);

  // Corrupt .xlsx missing EOCD
  await assert.rejects(() => sb.readReportFileToText(new File([new Uint8Array([0x50, 0x4B, 0x03, 0x04, 0, 0])], "bad.xlsx")), /không tìm thấy cấu trúc ZIP/);
});

test("4. splitReportLine & parseNumberVN edge cases", () => {
  assert.deepEqual(Array.from(sb.splitReportLine("A\tB\tC")), ["A", "B", "C"]);
  assert.deepEqual(Array.from(sb.splitReportLine('"1";"2;3";"4"')), ["1", "2;3", "4"]);
  assert.deepEqual(Array.from(sb.splitReportLine('1,"1,234,567","hello, world"')), ["1", "1,234,567", "hello, world"]);

  assert.equal(sb.parseNumberVN("(500.000)"), -500000);
  assert.equal(sb.parseNumberVN("45000-"), -45000);
  assert.equal(sb.parseNumberVN("−125.000 vnđ"), -125000);
  assert.equal(sb.parseNumberVN("8.098E7"), 80980000);
  assert.ok(Number.isNaN(sb.parseNumberVN("06/12/2026")));
  assert.ok(Number.isNaN(sb.parseNumberVN("14:30")));
  assert.ok(Number.isNaN(sb.parseNumberVN("N/A")));
});

test("5. autoDetectReportType: content detection (no filename), doanh so + staff col, and filename fallback", async () => {
  const ckLines = (await sb.parseXlsxToTSV(buildSyntheticCkDvXlsx())).split("\n");
  const cardLines = (await sb.parseXlsxToTSV(buildSyntheticCardXlsx())).split("\n");
  const bccsLines = (await sb.parseXlsxToTSV(buildSyntheticBccs2Xlsx())).split("\n");
  const erpSumLines = (await sb.parseXlsxToTSV(buildSyntheticErpProductSummaryXlsx())).split("\n");
  const erpStaffLines = (await sb.parseXlsxToTSV(buildSyntheticErpPerStaffXlsx({ colHeader: "DOANH SỐ" }))).split("\n");

  assert.equal(sb.autoDetectReportType(ckLines, ""), "ck_dv");
  assert.equal(sb.autoDetectReportType(cardLines, ""), "card");
  assert.equal(sb.autoDetectReportType(bccsLines, ""), "bccs");
  assert.equal(sb.autoDetectReportType(erpSumLines, ""), "erp");
  assert.equal(sb.autoDetectReportType(erpStaffLines, ""), "erp");

  assert.equal(sb.autoDetectReportType(["random"], "bccs_x.xlsx"), "bccs");
  assert.equal(sb.autoDetectReportType(["random"], "thanh_toan_the.xlsx"), "card");
  assert.equal(sb.autoDetectReportType(["random"], "sao_ke_mb.xlsx"), "ck_dv");
  assert.equal(sb.autoDetectReportType(["random"], "doanh_so_ban_hang.xlsx"), "erp");
  assert.equal(sb.autoDetectReportType(["không liên quan", "abc\t123"], "unknown.xlsx"), null);
});

test("6. detectReportDateFromText & processUploadedReportInner: compact YYYYMMDD, >=60-line scan, and multi-day isRange uiConfirm", async () => {
  // Compact YYYYMMDD vs DDMMYYYY vs store/time digits
  assert.deepEqual(
    { ...sb.detectReportDateFromText([], "BCCS2_REPORT_SALE_DOANHTHU_XNK_20261206_(1).xlsx") },
    { day: 6, month: 12, year: 2026, source: "tên file", isRange: false }
  );
  assert.deepEqual(
    { ...sb.detectReportDateFromText([], "Bao_cao_chi_tiet_so_du_06122026_095841.xlsx") },
    { day: 6, month: 12, year: 2026, source: "tên file", isRange: false }
  );
  assert.deepEqual(
    { ...sb.detectReportDateFromText([], "Report_20062026.xlsx") },
    { day: 20, month: 6, year: 2026, source: "tên file", isRange: false }
  );
  assert.deepEqual(
    { ...sb.detectReportDateFromText([], "Store330135_20260620_095841.xlsx") },
    { day: 20, month: 6, year: 2026, source: "tên file", isRange: false }
  );

  // Header >= 60 line scan (line 45) & shared Ngày in + Từ ngày line
  const paddedLines = Array.from({ length: 44 }, (_, i) => `Dòng tiêu đề ${i + 1}`);
  paddedLines.push("Từ ngày: 01/12/2026\tNgày in: 06/12/2026\tĐến ngày: 01/12/2026");
  const dt45 = sb.detectReportDateFromText(paddedLines, "");
  assert.equal(dt45.day, 1);
  assert.equal(dt45.month, 12);
  assert.equal(dt45.year, 2026);
  assert.equal(dt45.isRange, false);

  // Multi-day Từ ngày != Đến ngày (even when fromDay === openDay === 1!)
  const rangeDt = sb.detectReportDateFromText(["Từ ngày: 01/12/2026    Đến ngày: 05/12/2026"], "");
  assert.equal(rangeDt.isRange, true);
  assert.deepEqual({ ...rangeDt.fromDate }, { day: 1, month: 12, year: 2026 });
  assert.deepEqual({ ...rangeDt.toDate }, { day: 5, month: 12, year: 2026 });

  // Multi-day transaction rows without Từ ngày / Đến ngày
  const txRange = sb.detectReportDateFromText(["01/12/2026\tA\t1000", "03/12/2026\tB\t2000"], "");
  assert.equal(txRange.isRange, true);
  assert.equal(txRange.fromDate.day, 1);
  assert.equal(txRange.toDate.day, 3);

  // Caller processUploadedReportInner: uiConfirm triggered when isRange === true even if day === 1
  const m = resetSandboxDayEnv(sb, { day: 1, month: 12, year: 2026 });
  const rangeBccsText = await sb.parseXlsxToTSV(buildSyntheticBccs2Xlsx({ fromDate: "01/12/2026", toDate: "05/12/2026" }));
  const origConfirm = sb.uiConfirm;
  const confirmPrompts = [];
  try {
    sb.uiConfirm = async (msg) => { confirmPrompts.push(msg); return false; };
    vm.runInContext(`uploadContext = { day: 1, type: "bccs", fileName: "range.xlsx", fromFile: true }; lastUploadCommitOutcome = "none";`, sb);
    sb.document.getElementById("reportPasteArea").value = rangeBccsText;
    await sb.processUploadedReport();
    assert.equal(confirmPrompts.length, 1);
    assert.match(confirmPrompts[0], /NHIỀU NGÀY/);
    assert.equal(vm.runInContext("lastUploadCommitOutcome", sb), "cancelled");
    assert.equal(m.days[1].vals.dv098[4], 0);

    // Accepting uiConfirm proceeds to import
    sb.uiConfirm = async (msg) => { confirmPrompts.push(msg); return true; };
    await sb.processUploadedReport();
    assert.equal(confirmPrompts.length, 2);
    assert.equal(vm.runInContext("lastUploadCommitOutcome", sb), "committed");
    assert.equal(m.days[1].vals.dv098[4], 165000);
  } finally {
    sb.uiConfirm = origConfirm;
  }
});

test("14. buildHd098FromLines & buildHd098XlsxBlob: NaN guards, XML 1.0 control chars, sibling parent reset, qty=1, and roundtrip", async () => {
  resetSandboxDayEnv(sb, { day: 1, month: 12, year: 2026 });
  const bccsText = await sb.parseXlsxToTSV(buildSyntheticBccs2Xlsx({
    smeAmt: 200000,
    ccqAmt: 0
  }));
  const lines = bccsText.split("\n");
  // Inject TSV lines with XML 1.0 illegal control chars, blank/dash qty, and non-numeric amt inside Dũng's CTV/ĐL block (before BankPlus)
  const bpIdx = lines.findIndex(l => l.includes("BankPlus"));
  assert.ok(bpIdx > 0);
  const mkTsvRow = (tt, code, name, qty, price, amt) => {
    const r = Array(20).fill("");
    r[0] = tt; r[1] = code; r[2] = name; r[4] = qty; r[5] = price; r[6] = qty; r[7] = price; r[8] = amt; r[9] = 0; r[10] = amt; r[19] = "BCCS2";
    return r.join("\t");
  };
  lines.splice(
    bpIdx,
    0,
    mkTsvRow("8", "CTRL_ITEM", "Dịch vụ\x07 đặc biệt\x00", "", "-", "25000"),
    mkTsvRow("9", "BAD_AMT", "Mục lỗi tiền", "2", "10000", "N/A")
  );
  const res = sb.buildHd098FromLines(lines);

  // Dịch vụ SME (200,000) excluded by tightened parent state; BAD_AMT (N/A) skipped; CTRL_ITEM blank qty coerced to 0; Phí phục vụ qty=1 (qtyGoc=50000)
  assert.equal(res.totalReport, 415000, "dvTotal = 165,000 + 200,000 + 50,000 = 415,000 (excludes SME 200,000)");
  assert.equal(res.rows.some(r => /MS_CN_APP|BAD_AMT/i.test(r.name) || /MS_CN_APP/i.test(r.code)), false);
  const sum = res.rows.reduce((s, g) => s + g.amt, 0);
  assert.equal(sum, 440000, "415,000 + 25,000 CTRL_ITEM inside CTV/ĐL = 440,000");

  const phiPv = res.rows.find(r => r.name === "Phí phục vụ");
  assert.ok(phiPv && phiPv.qty === 1 && phiPv.qtyGoc === 50000);
  const ctrlRow = res.rows.find(r => r.code === "CTRL_ITEM");
  assert.ok(ctrlRow && ctrlRow.qty === 0 && Number.isFinite(ctrlRow.qty) && ctrlRow.amt === 25000);

  // Also check downloadHd098ForDay -> buildHd098XlsxBlob -> strict XML DOMParser -> parseXlsxToTSV roundtrip
  sb.saveHd098ForDayFromLines(1, lines, "bccs_ctrl.xlsx");
  sb.downloadHd098ForDay(1);
  assert.equal(sb.__objectUrls.size, 1);
  const blob = Array.from(sb.__objectUrls.values())[0];
  const ab = await blob.arrayBuffer();
  const unzipped = await sb.unzipXlsxEntries(ab);
  assert.equal(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\uFFFE\uFFFF]/.test(unzipped["xl/sharedstrings.xml"]), false);
  assert.equal(unzipped["xl/worksheets/sheet1.xml"].includes("NaN"), false);

  const rtTsv = await sb.parseXlsxToTSV(ab);
  const rtLines = rtTsv.split("\n");
  assert.equal(rtLines.length, res.rows.length + 1);
  const rtSum = rtLines.slice(1).reduce((s, l) => s + sb.parseNumberVN(l.split("\t")[7]), 0);
  assert.equal(Math.round(rtSum), 440000);
});

test("24. buildHd098FromLines: negative subcat offsets, offsetting pairs, Phí phục vụ qty mismatch, Level-4 blank subtotals, and control char fallback", async () => {
  const hdr = [
    "BÁO CÁO DOANH THU THEO LOẠI HÀNG",
    "TT\tMã hàng\tMặt hàng\tSố lượng\tĐơn giá\tTiền có VAT"
  ];
  const mk = (tt, code, name, qty, price, amt) => `${tt}\t${code}\t${name}\t${qty}\t${price}\t${amt}`;

  // 24a. Negative return subcat inside CTV/ĐL (100,000 + -50,000 = 50,000) must NOT abort on exceedsAmt
  const r1 = sb.buildHd098FromLines([
    ...hdr,
    mk("2200240005 | ANHNV901 - Nguyễn Đức Anh", "", "", 1, "", 250000),
    mk("CTV/ĐL làm dịch vụ", "", "", 1, "", 50000),
    mk("Làm dịch vụ tại CHTT", "", "", 3, "", 100000),
    mk("1", "DS_DD", "Đổi sim", 3, 33333, 100000),
    mk("Hủy/Trả sim trắng", "", "", -2, "", -50000),
    mk("2", "SIMT", "Sim trắng", -2, 25000, -50000),
    mk("Dịch vụ SME", "", "", 1, "", 200000),
    mk("3", "SME_01", "SME 1", 1, 200000, 200000)
  ]);
  assert.equal(r1.rows.reduce((s, g) => s + g.amt, 0), 50000);
  assert.equal(r1.rows.some(g => g.code === "SME_01"), false);

  // 24b. Offsetting +50k / -50k pair in subsequent subcat after dvTargetAmt already reached
  const r2 = sb.buildHd098FromLines([
    ...hdr,
    mk("CTV/ĐL làm dịch vụ", "", "", 1, "", 50000),
    mk("Subcat 1", "", "", 1, "", 50000),
    mk("1", "DS_DD", "Đổi sim", 1, 50000, 50000),
    mk("Subcat 2", "", "", 0, "", 0),
    mk("2", "SIM_A", "Sim A", 2, 25000, 50000),
    mk("3", "SIM_B", "Sim B", -2, 25000, -50000),
    mk("Dịch vụ SME", "", "", 1, "", 200000),
    mk("4", "SME_01", "SME 1", 1, 200000, 200000)
  ]);
  assert.ok(r2.rows.some(g => g.code === "SIM_A") && r2.rows.some(g => g.code === "SIM_B"));
  assert.equal(r2.rows.reduce((s, g) => s + g.amt, 0), 50000);
  assert.equal(r2.rows.some(g => g.code === "SME_01"), false);

  // 24c. Phí phục vụ qty mismatch (qty=50000 vs header qty=1) + unknown sibling L2 with blank subtotal & direct item
  const r3 = sb.buildHd098FromLines([
    ...hdr,
    mk("CTV/ĐL làm dịch vụ", "", "", 1, "", 50000),
    mk("Làm dịch vụ tại CHTT", "", "", 1, "", 50000),
    mk("1", "PHI_PV", "Phí phục vụ", 50000, 1, 50000),
    mk("Nhóm ngoài 098", "", "", "", "", ""),
    mk("2", "SME_01", "Dịch vụ ngoài trực tiếp", 1, 200000, 200000)
  ]);
  assert.deepEqual(r3.rows.map(g => [g.code, g.qty, g.qtyGoc, g.amt]), [["PHI_PV", 1, 50000, 50000]]);

  // 24d. Blank-subtotal CTV/ĐL with Level-4 nested subcat AND sibling Dịch vụ SME direct item
  const r4a = sb.buildHd098FromLines([
    ...hdr,
    mk("CTV/ĐL làm dịch vụ", "", "", "", "", ""),
    mk("Làm dịch vụ tại CHTT", "", "", "", "", ""),
    mk("Nhóm con cấp 4", "", "", "", "", ""),
    mk("1", "DS_DD", "Đổi sim", 1, 40000, 40000)
  ]);
  assert.deepEqual(r4a.rows.map(g => [g.code, g.amt]), [["DS_DD", 40000]]);

  const r4b = sb.buildHd098FromLines([
    ...hdr,
    mk("CTV/ĐL làm dịch vụ", "", "", "", "", ""),
    mk("Làm dịch vụ tại CHTT", "", "", "", "", ""),
    mk("1", "DS_DD", "Đổi sim", 1, 40000, 40000),
    mk("Dịch vụ SME", "", "", "", "", ""),
    mk("2", "SME_DIRECT", "SME trực tiếp", 1, 200000, 200000)
  ]);
  assert.deepEqual(r4b.rows.map(g => [g.code, g.amt]), [["DS_DD", 40000]]);

  // 24e. Control chars stripped BEFORE grouping & name fallback to cleanCode
  const r5 = sb.buildHd098FromLines([
    ...hdr,
    mk("CTV/ĐL làm dịch vụ", "", "", 2, "", 35000),
    mk("1", "CLEAN1", "Tên sạch", 1, 10000, 10000),
    mk("2", "CLEAN2", "Tên sạch\x00", 1, 10000, 10000),
    mk("3", "ONLY_CTRL_CODE", "\x01\x08\x1F\uD800", 1, 15000, 15000)
  ]);
  assert.equal(r5.rows.length, 2);
  const mergedClean = r5.rows.find(g => g.name === "Tên sạch");
  assert.ok(mergedClean && mergedClean.amt === 20000 && mergedClean.qty === 2);
  const fallbackRow = r5.rows.find(g => g.code === "ONLY_CTRL_CODE");
  assert.ok(fallbackRow && fallbackRow.name === "ONLY_CTRL_CODE" && fallbackRow.amt === 15000);
});

test("25. parseXlsxToTSV & parseSpreadsheetMLToTSV: fractional seconds, Standard/General exclusion, date1904, and non-ss namespace attributes", async () => {
  const ab = buildTestXlsxBuffer({
    date1904: true,
    numFmts: [
      { id: 165, code: "yyyy-mm-dd hh:mm:ss.000" },
      { id: 166, code: "dd/mm/yyyy hh:mm:ss.0" },
      { id: 167, code: "Standard" },
      { id: 168, code: "General" },
      { id: 169, code: "ddmmyyyy" },
      { id: 170, code: "hh:mm:ss.000" }
    ],
    cellXfs: [165, 166, 167, 168, 169, 170],
    sheets: [{
      name: "EdgeFormats",
      rows: [{
        r: 1,
        cells: [
          { ref: "A1", s: 0, v: 44895.5 },
          { ref: "B1", s: 1, v: 44895.5 },
          { ref: "C1", s: 2, v: 44895.5 },
          { ref: "D1", s: 3, v: 44895.5 },
          { ref: "E1", s: 4, v: 44895 },
          { ref: "F1", s: 5, v: 0.5 }
        ]
      }]
    }]
  });
  const cols = (await sb.parseXlsxToTSV(ab)).split("\t");
  assert.equal(cols[0], "01/12/2026 12:00");
  assert.equal(cols[1], "01/12/2026 12:00");
  assert.equal(cols[2], "44895.5", "Standard formatCode must NOT format numbers as dates");
  assert.equal(cols[3], "44895.5", "General formatCode must NOT format numbers as dates");
  assert.equal(cols[4], "01/12/2026", "date1904 serial 44895 must resolve to 01/12/2026");
  assert.equal(cols[5], "0.5", "Time-only fractional-second format must stay raw");

  const xXml = `<?xml version="1.0"?>
    <x:Workbook xmlns:x="urn:schemas-microsoft-com:office:spreadsheet">
      <x:Worksheet x:Name="S1"><x:Table>
        <x:Row>
          <x:Cell x:MergeAcross="2"><x:Data x:Type="String">XM3</x:Data></x:Cell>
          <x:Cell><x:Data x:Type="Number">888</x:Data></x:Cell>
        </x:Row>
        <x:Row>
          <x:Cell x:Index="4"><x:Data x:Type="Number">999</x:Data></x:Cell>
        </x:Row>
      </x:Table></x:Worksheet>
    </x:Workbook>`;
  const xOut = await sb.readReportFileToText(new File([xXml], "xns.xml"));
  assert.equal(xOut, "XM3\t\t\t888\n\t\t\t999");
});

test("26. detectReportDateFromText: 'In ngày', single-line range, col-A range past line 80, and 14-digit YYYYMMDDHHMMSS", () => {
  // 26a. "In ngày: 06/12/2026" and "Thời gian in:" must be stripped so col-A tx date wins
  const dInNgay = sb.detectReportDateFromText(["In ngày: 06/12/2026", "Thời gian in: 07/12/2026 09:00", "01/12/2026\tA\t1000"], "");
  assert.deepEqual({ day: dInNgay.day, month: dInNgay.month, year: dInNgay.year, source: dInNgay.source }, { day: 1, month: 12, year: 2026, source: "dòng giao dịch" });

  // 26b. Single-line range without "Đến ngày"
  const dSingleRange = sb.detectReportDateFromText(["Từ ngày: 01/12/2026 - 03/12/2026"], "");
  assert.equal(dSingleRange.isRange, true);
  assert.deepEqual({ ...dSingleRange.fromDate }, { day: 1, month: 12, year: 2026 });
  assert.deepEqual({ ...dSingleRange.toDate }, { day: 3, month: 12, year: 2026 });

  // 26c. Col-A multi-day transition after line 80
  const longLines = ["Ngày\tSố tiền", ...Array(82).fill("01/12/2026\t1000"), "02/12/2026\t2000"];
  const dLong = sb.detectReportDateFromText(longLines, "");
  assert.equal(dLong.isRange, true);
  assert.equal(dLong.fromDate.day, 1);
  assert.equal(dLong.toDate.day, 2);

  // 26d. Unseparated 14-digit timestamp YYYYMMDDHHMMSS vs invalid time
  const dTs = sb.detectReportDateFromText([], "data_20261206095841.xlsx");
  assert.deepEqual({ day: dTs.day, month: dTs.month, year: dTs.year, source: dTs.source }, { day: 6, month: 12, year: 2026, source: "tên file" });
  assert.equal(sb.detectReportDateFromText([], "data_20261206999999.xlsx"), null);
});

test("34. readReportFileToText & flattenQuotedCsvNewlines: TSV/UTF-16LE inch marks (15\", 24\") do not collapse lines while multiline CSV works", async () => {
  const tsvProd = [
    "BÁO CÁO TỔNG HỢP BÁN HÀNG",
    "STT\tMÃ SẢN PHẨM\tTÊN SẢN PHẨM\tSL XUẤT\tSL TRẢ\tDOANH THU",
    '1\tLAP15\tLaptop Dell 15"\t1\t0\t15000000',
    '2\tMON24\tMonitor 24"\t2\t0\t30000000',
    "Tổng cộng\t\t\t3\t0\t45000000"
  ].join("\n");
  const outTsv = await sb.readReportFileToText(new File([tsvProd], "tong_hop.tsv"));
  const prodLines = outTsv.split(/\r?\n/).filter(l => l.trim());
  assert.equal(prodLines.length, 5);
  const parsedProd = sb.parseErpProductSummary(prodLines);
  assert.equal(parsedProd.itemCount, 2);
  assert.equal(parsedProd.itemsSum, 45000000);

  // UTF-16LE .txt TSV export with CRLF & inch mark in staff row
  const txtStaff = [
    "STT\tMÃ NHÂN VIÊN\tHỌ TÊN NHÂN VIÊN\tDOANH SỐ BÁN",
    '1\t842100\tPhương 15"\t5000000',
    "2\t700102\tToán\t3000000"
  ].join("\r\n");
  const leBuf = Buffer.concat([Buffer.from([0xFF, 0xFE]), Buffer.from(txtStaff, "utf16le")]);
  const outTxt = await sb.readReportFileToText(new File([leBuf], "erp_unicode.txt"));
  assert.equal(outTxt.split("\n").length, 3);
  assert.ok(outTxt.includes("2\t700102\tToán\t3000000"));

  // Unquoted inch mark in CSV must not flip inQ, while quoted multiline CSV still flattens
  const mixedCsv = '1,Laptop Dell 15",15000000\n2,"Khách hàng\nNộp tiền",30000000';
  const flatCsv = await sb.readReportFileToText(new File([mixedCsv], "mixed.csv"));
  assert.deepEqual(flatCsv.split("\n"), [
    '1,Laptop Dell 15",15000000',
    '2,"Khách hàng Nộp tiền",30000000'
  ]);
});

test("35. buildHd098FromLines: blank L4 2nd subcats, unknown/Bán thiết bị siblings, L4 offsetting subcats, and trailing colon headers", () => {
  const hdr = [
    "BÁO CÁO DOANH THU THEO LOẠI HÀNG",
    "TT\tMã hàng\tMặt hàng\tSố lượng\tĐơn giá\tTiền có VAT"
  ];
  const mk = (tt, code, name, qty, price, amt) => `${tt}\t${code}\t${name}\t${qty}\t${price}\t${amt}`;

  // 35a. Blank-subtotal CTV/ĐL with 2nd Level-3 subcat containing Level-4 nesting (Sim trắng -> Sim trắng 4G & Mặt hàng no-serial -> Sim trắng)
  const rA1 = sb.buildHd098FromLines([
    ...hdr,
    mk("CTV/ĐL làm dịch vụ", "", "", "", "", ""),
    mk("Làm dịch vụ tại CHTT", "", "", "", "", ""),
    mk("1", "DS_DD", "Đổi sim", 1, 40000, 40000),
    mk("Sim trắng", "", "", "", "", ""),
    mk("Sim trắng 4G", "", "", "", "", ""),
    mk("2", "SIM4G", "Phôi sim 4G", 1, 15000, 15000)
  ]);
  assert.deepEqual(rA1.rows.map(g => [g.code, g.amt]), [["DS_DD", 40000], ["SIM4G", 15000]]);

  const rA2 = sb.buildHd098FromLines([
    ...hdr,
    mk("CTV/ĐL làm dịch vụ", "", "", "", "", ""),
    mk("Làm dịch vụ tại CHTT", "", "", "", "", ""),
    mk("1", "DS_1", "Dịch vụ 1", 1, 40000, 40000),
    mk("Mặt hàng no-serial", "", "", "", "", ""),
    mk("Sim trắng", "", "", "", "", ""),
    mk("2", "SIMT", "Sim trắng", 1, 25000, 25000)
  ]);
  assert.deepEqual(rA2.rows.map(g => [g.code, g.amt]), [["DS_1", 40000], ["SIMT", 25000]]);

  // 35b. Blank-subtotal CTV/ĐL followed by "Bán thiết bị viễn thông" OR arbitrary unknown sibling with non-zero own subtotal + direct item
  const rB1 = sb.buildHd098FromLines([
    ...hdr,
    mk("CTV/ĐL làm dịch vụ", "", "", "", "", ""),
    mk("Làm dịch vụ tại CHTT", "", "", "", "", ""),
    mk("1", "DS_DD", "Đổi sim", 1, 40000, 40000),
    mk("Bán thiết bị viễn thông", "", "", 1, "", 200000),
    mk("2", "TB_01", "Router Wifi", 1, 200000, 200000),
    mk("Xyz lạ ngoài 098", "", "", 1, "", 300000),
    mk("3", "XYZ_01", "Hàng lạ", 1, 300000, 300000)
  ]);
  assert.deepEqual(rB1.rows.map(g => [g.code, g.amt]), [["DS_DD", 40000]]);

  // 35c. Non-blank CTV/ĐL: Level-4 nested offsetting +50k/-50k stays AND Bán thiết bị / unknown sibling +100k/-100k is excluded
  const rC = sb.buildHd098FromLines([
    ...hdr,
    mk("CTV/ĐL làm dịch vụ", "", "", 1, "", 50000),
    mk("Subcat 1", "", "", 1, "", 50000),
    mk("1", "DS_DD", "Đổi sim", 1, 50000, 50000),
    mk("Subcat 2", "", "", 0, "", 0),
    mk("Subcat 2 - Nhóm con L4", "", "", 0, "", 0),
    mk("2", "SIM_A", "Sim A", 2, 25000, 50000),
    mk("3", "SIM_B", "Sim B", -2, 25000, -50000),
    mk("Bán thiết bị viễn thông", "", "", 0, "", 0),
    mk("4", "TB_SALE", "Thiết bị bán", 1, 100000, 100000),
    mk("5", "TB_RET", "Thiết bị trả", -1, 100000, -100000),
    mk("Nhóm ngoài lạ hoàn toàn", "", "", 0, "", 0),
    mk("6", "EXT_A", "Ngoài A", 1, 100000, 100000),
    mk("7", "EXT_B", "Ngoài B", -1, 100000, -100000)
  ]);
  assert.deepEqual(rC.rows.map(g => [g.code, g.amt]), [["DS_DD", 50000], ["SIM_A", 50000], ["SIM_B", -50000]]);
  assert.equal(rC.totalReport, 50000);

  // 35d. Trailing colon on "CTV/ĐL làm dịch vụ:" and "Dịch vụ SME:" (both orders)
  const rD1 = sb.buildHd098FromLines([
    ...hdr,
    mk("CTV/ĐL làm dịch vụ:", "", "", 1, "", 50000),
    mk("Làm dịch vụ tại CHTT:", "", "", 1, "", 50000),
    mk("1", "DS_DD", "Đổi sim", 1, 50000, 50000),
    mk("Dịch vụ SME:", "", "", 1, "", 200000),
    mk("2", "SME_1", "SME 1", 1, 200000, 200000)
  ]);
  assert.deepEqual(rD1.rows.map(g => [g.code, g.amt]), [["DS_DD", 50000]]);
  assert.equal(rD1.totalReport, 50000);

  const rD2 = sb.buildHd098FromLines([
    ...hdr,
    mk("Dịch vụ SME:", "", "", 1, "", 200000),
    mk("1", "SME_1", "SME 1", 1, 200000, 200000),
    mk("CTV/ĐL làm dịch vụ:", "", "", 1, "", 50000),
    mk("Làm dịch vụ tại CHTT:", "", "", 1, "", 50000),
    mk("2", "DS_DD", "Đổi sim", 1, 50000, 50000)
  ]);
  assert.deepEqual(rD2.rows.map(g => [g.code, g.amt]), [["DS_DD", 50000]]);
  assert.equal(rD2.totalReport, 50000);
});

test("36. detectReportDateFromText: time-before-ngày print headers, 'Từ ngày... Đến:' range, >10000 col-A scan, and 12-digit YYYYMMDDHHMM", () => {
  // 36a. Time before "ngày" in Lúc in / Thời gian in must be stripped
  const dLucIn = sb.detectReportDateFromText(["Lúc in: 09:58:41 ngày 06/12/2026", "01/12/2026\tA\t1000"], "");
  const dTgIn = sb.detectReportDateFromText(["Thời gian in: 09:58 ngày 06/12/2026", "01/12/2026\tA\t1000"], "");
  assert.deepEqual({ day: dLucIn.day, month: dLucIn.month, year: dLucIn.year, source: dLucIn.source, isRange: dLucIn.isRange }, { day: 1, month: 12, year: 2026, source: "dòng giao dịch", isRange: false });
  assert.deepEqual({ day: dTgIn.day, month: dTgIn.month, year: dTgIn.year, source: dTgIn.source, isRange: dTgIn.isRange }, { day: 1, month: 12, year: 2026, source: "dòng giao dịch", isRange: false });

  // 36b. Single-line range without repeated "ngày" on Đến:
  const dTabRange = sb.detectReportDateFromText(["Từ ngày:\t01/12/2026\tĐến:\t03/12/2026"], "");
  assert.equal(dTabRange.isRange, true);
  assert.deepEqual({ ...dTabRange.fromDate }, { day: 1, month: 12, year: 2026 });
  assert.deepEqual({ ...dTabRange.toDate }, { day: 3, month: 12, year: 2026 });

  const dDashDen = sb.detectReportDateFromText(["Từ ngày: 01/12/2026 - Đến: 03/12/2026"], "");
  assert.equal(dDashDen.isRange, true);
  assert.equal(dDashDen.toDate.day, 3);

  // 36c. Col-A multi-day transition past row 10,000
  const bigLines = ["Ngày\tSố tiền", ...Array(10005).fill("01/12/2026\t1000"), "02/12/2026\t2000"];
  const dBig = sb.detectReportDateFromText(bigLines, "");
  assert.equal(dBig.isRange, true);
  assert.equal(dBig.fromDate.day, 1);
  assert.equal(dBig.toDate.day, 2);

  // 36d. 12-digit YYYYMMDDHHMM timestamp
  const d12 = sb.detectReportDateFromText([], "data_202612060958.xlsx");
  assert.deepEqual({ day: d12.day, month: d12.month, year: d12.year, source: d12.source, isRange: d12.isRange }, { day: 6, month: 12, year: 2026, source: "tên file", isRange: false });
  assert.equal(sb.detectReportDateFromText([], "data_202612062599.xlsx"), null);
});

test("37. parseSpreadsheetMLToTSV ignores <Comment><Data> in empty and populated <Cell> elements", async () => {
  const xmlWithComments = `<?xml version="1.0"?>
    <ns0:Workbook xmlns:ns0="urn:schemas-microsoft-com:office:spreadsheet">
      <ns0:Worksheet ns0:Name="S1"><ns0:Table>
        <ns0:Row>
          <ns0:Cell><ns0:Data ns0:Type="String">A</ns0:Data></ns0:Cell>
          <ns0:Cell><ns0:Comment><ns0:Data>SecretComment</ns0:Data></ns0:Comment></ns0:Cell>
          <ns0:Cell><ns0:Data ns0:Type="Number">100</ns0:Data></ns0:Cell>
        </ns0:Row>
        <ns0:Row>
          <ns0:Cell><ns0:Comment><ns0:Data>NoteOnly</ns0:Data></ns0:Comment><ns0:Data ns0:Type="String">RealValue</ns0:Data></ns0:Cell>
          <ns0:Cell><ns0:Data ns0:Type="Number">200</ns0:Data></ns0:Cell>
        </ns0:Row>
      </ns0:Table></ns0:Worksheet>
    </ns0:Workbook>`;
  const out = await sb.readReportFileToText(new File([xmlWithComments], "comments.xml"));
  assert.equal(out, "A\t\t100\nRealValue\t200");
});

test("40. splitReportLine atFieldStart & readReportFileToText structural TSV vs CSV with inch marks and quoted tabs", async () => {
  // 40a. Direct splitReportLine tests
  assert.deepEqual([...sb.splitReportLine('1,LAP15,Laptop Dell 15",1,0,15000000')], ["1", "LAP15", 'Laptop Dell 15"', "1", "0", "15000000"]);
  assert.deepEqual([...sb.splitReportLine('1;842100;Phương 15";5000000')], ["1", "842100", 'Phương 15"', "5000000"]);
  assert.deepEqual([...sb.splitReportLine('1,"Laptop 15"" Pro",5000000')], ["1", 'Laptop 15" Pro', "5000000"]);
  assert.deepEqual([...sb.splitReportLine('1,"Laptop 15\\" Pro",5000000')], ["1", 'Laptop 15" Pro', "5000000"]);
  assert.deepEqual([...sb.splitReportLine('1,"Laptop 15\\"",5000000')], ["1", 'Laptop 15"', "5000000"]);
  assert.deepEqual([...sb.splitReportLine('1,"C:\\dir\\",5000000')], ["1", "C:\\dir\\", "5000000"]);
  assert.deepEqual([...sb.splitReportLine('1,A,"mô tả\t1",1000')], ["1", "A", "mô tả\t1", "1000"]);
  assert.deepEqual([...sb.splitReportLine('1;A;"mô tả\t1";1000')], ["1", "A", "mô tả\t1", "1000"]);
  assert.deepEqual([...sb.splitReportLine('1\tSP1\t"55 inch TV\t1000')], ["1", "SP1", '"55 inch TV', "1000"]);
  assert.deepEqual([...sb.splitReportLine('"55 inch TV\tSP1\t1000')], ['"55 inch TV', "SP1", "1000"]);
  assert.deepEqual([...sb.splitReportLine('1\t"55 inch\t"65 inch\t1000')], ["1", '"55 inch', '"65 inch', "1000"]);

  // 40b. End-to-end CSV with 15" + multiline quoted fields
  const prodCsv = [
    "BÁO CÁO TỔNG HỢP BÁN HÀNG",
    "STT,MÃ SẢN PHẨM,TÊN SẢN PHẨM,SL XUẤT,SL TRẢ,DOANH THU",
    '1,LAP15,Laptop Dell 15",1,0,15000000',
    '2,MON24,"Khách hàng\nNộp tiền",2,0,30000000',
    "Tổng cộng,,,3,0,45000000"
  ].join("\n");
  const prodOut = await sb.readReportFileToText(new File([prodCsv], "prod_inch.csv"));
  const prodParsed = sb.parseErpProductSummary(prodOut.split("\n").filter(Boolean));
  assert.equal(prodParsed.itemCount, 2);
  assert.equal(prodParsed.itemsSum, 45000000);

  const mCard = resetSandboxDayEnv(sb, { day: 1, month: 12, year: 2026 });
  const cardCsv = [
    "NGÀY,MÃ PHIẾU,SIÊU THỊ,THU NGÂN,KHÁCH HÀNG,HĐ CÀ THẺ,LOẠI THẺ,TIỀN THU,TIỀN CHI",
    '01/12/2026,MP1,HNI23,700101-Nguyễn Thu Trang,Mua Laptop 15",FT1,VNPay,5000000,0',
    '01/12/2026,MP2,HNI23,700102-Lê Ngọc Toán,"Khách\nVIP",FT2,Payoo,3000000,0'
  ].join("\n");
  const cardOut = await sb.readReportFileToText(new File([cardCsv], "card_inch.csv"));
  vm.runInContext(`uploadContext = { day: 1, type: "card", fileName: "card_inch.csv", fromFile: true };`, sb);
  sb.document.getElementById("reportPasteArea").value = cardOut;
  await sb.processUploadedReport();
  assert.equal(mCard.days[1].vals.vnpay[2], 5000000);
  assert.equal(mCard.days[1].vals.payoo[1], 3000000);
  assert.equal(mCard.days[1].cardItems.length, 2);

  const mErp = resetSandboxDayEnv(sb, { day: 2, month: 12, year: 2026 });
  const erpCsv = [
    "STT,MÃ NHÂN VIÊN,HỌ TÊN NHÂN VIÊN,DOANH SỐ BÁN",
    '1,842100,Phương 15",5000000'
  ].join("\n");
  const erpOut = await sb.readReportFileToText(new File([erpCsv], "erp_inch.csv"));
  vm.runInContext(`uploadContext = { day: 2, type: "erp", fileName: "erp_inch.csv", fromFile: true };`, sb);
  sb.document.getElementById("reportPasteArea").value = erpOut;
  await sb.processUploadedReport();
  assert.equal(mErp.days[2].vals.erp[0], 5000000);

  // 40c. Structural TSV vs CSV detection
  const tsvQuotePrefixed = [
    "STT\tMÃ\tTÊN\tTIỀN",
    '1\tSP1\t"55 inch TV\t10000000',
    "2\tSP2\tChuột\t20000000",
    "Tổng cộng\t\t\t30000000"
  ].join("\n");
  assert.equal((await sb.readReportFileToText(new File([tsvQuotePrefixed], "excel_unicode.txt"))).split("\n").length, 4);

  const tsvTwoQuotesCommas = [
    "STT\tMÃ\tTÊN\tTIỀN",
    '1\tSP1\t"55 inch TV\t10000000',
    '2\tSP2\t"65 inch TV\t20000000',
    "3\tSP3, A\tPhụ kiện\t1000000"
  ].join("\n");
  assert.equal((await sb.readReportFileToText(new File([tsvTwoQuotesCommas], "excel_two_quotes.txt"))).split("\n").length, 4);

  const csvQuotedTabs = [
    "STT,MÃ,MÔ TẢ,TIỀN",
    '1,A,"mô tả\t1",1000',
    '2,B,"mô tả\t2",2000',
    '3,C,"dòng 1\ndòng 2",3000'
  ].join("\n");
  const csvOut = await sb.readReportFileToText(new File([csvQuotedTabs], "tabs_in_csv.csv"));
  assert.equal(csvOut.split("\n").length, 4);
  assert.deepEqual([...sb.splitReportLine(csvOut.split("\n")[1])], ["1", "A", "mô tả\t1", "1000"]);

  const csvMultilineContTabs = [
    "STT,MÃ,MÔ TẢ,TIỀN",
    '1,A,"dòng 1\ndòng 2\t1",1000',
    '2,B,"dòng 3\ndòng 4\t2",2000'
  ].join("\n");
  assert.equal((await sb.readReportFileToText(new File([csvMultilineContTabs], "cont_tabs.csv"))).split("\n").length, 3);
});

test("42. buildHd098FromLines: structural separation keeps unlisted CTV/ĐL subcats and excludes CNTT/vas/Cloud/non-098 siblings", () => {
  const hdr = [
    "BÁO CÁO DOANH THU THEO LOẠI HÀNG",
    "TT\tMã hàng\tMặt hàng\tSố lượng\tĐơn giá\tTiền có VAT"
  ];
  const mk = (tt, code, name, qty, price, amt) => `${tt}\t${code}\t${name}\t${qty}\t${price}\t${amt}`;

  // 42a. Blank-subtotal CTV/ĐL with blank L3/L4 subcats keeps unlisted L3/L4 and excludes CNTT, vas, Cloud, Thiết bị
  const rBlank = sb.buildHd098FromLines([
    ...hdr,
    mk("CTV/ĐL làm dịch vụ", "", "", "", "", ""),
    mk("Làm dịch vụ tại CHTT", "", "", "", "", ""),
    mk("1", "DS_1", "Dịch vụ 1", 1, 40000, 40000),
    mk("Mặt hàng có serial", "", "", "", "", ""),
    mk("Sim đa năng", "", "", "", "", ""),
    mk("2", "SIMDN", "Sim đa năng", 1, 25000, 25000),
    mk("Gói cước trả trước", "", "", "", "", ""),
    mk("3", "GOI_1", "Gói cước 1", 1, 50000, 50000),
    mk("Sản phẩm dịch vụ CNTT", "", "", "", "", ""),
    mk("4", "MS_CN_APP", "App CNTT", 1, 200000, 200000),
    mk("Sản phẩm dịch vụ vas", "", "", "", "", ""),
    mk("5", "CN_VAS_HCC_12M", "VAS 12M", 1, 150000, 150000),
    mk("Dịch vụ Cloud", "", "", "", "", ""),
    mk("6", "CLD_01", "Cloud 1", 1, 200000, 200000),
    mk("Bán thiết bị viễn thông", "", "", "", "", ""),
    mk("7", "TB_1", "Router", 1, 100000, 100000)
  ]);
  assert.deepEqual(rBlank.rows.map(g => [g.code, g.amt]), [["DS_1", 40000], ["SIMDN", 25000], ["GOI_1", 50000]]);
  assert.equal(rBlank.totalReport, null, "Blank CTV/ĐL subtotals must return totalReport = null");

  // 42b. Blank-subtotal CTV/ĐL with numeric-subtotal L3 subcats keeps numeric L3 subcats while excluding CNTT/vas/Cloud
  const rNumSub = sb.buildHd098FromLines([
    ...hdr,
    mk("CTV/ĐL làm dịch vụ", "", "", "", "", ""),
    mk("Làm dịch vụ tại CHTT", "", "", 1, "", 40000),
    mk("1", "DS_1", "Dịch vụ 1", 1, 40000, 40000),
    mk("Gói cước trả trước", "", "", 1, "", 50000),
    mk("2", "GOI_1", "Gói cước 1", 1, 50000, 50000),
    mk("Sản phẩm dịch vụ CNTT", "", "", 1, "", 200000),
    mk("3", "MS_CN_APP", "App CNTT", 1, 200000, 200000)
  ]);
  assert.deepEqual(rNumSub.rows.map(g => [g.code, g.amt]), [["DS_1", 40000], ["GOI_1", 50000]]);

  // 42c. Blank-subtotal CTV/ĐL under staff target resets on unlisted non-zero sibling
  const rStaffTarget = sb.buildHd098FromLines([
    ...hdr,
    mk("2200240005 | USER - Test", "", "", 1, "", 40000),
    mk("CTV/ĐL làm dịch vụ", "", "", "", "", ""),
    mk("Làm dịch vụ tại CHTT", "", "", "", "", ""),
    mk("1", "DS_1", "Dịch vụ 1", 1, 40000, 40000),
    mk("Nhóm bất kỳ ngoài 098", "", "", 1, "", 200000),
    mk("2", "UNL_1", "Ngoài", 1, 200000, 200000)
  ]);
  assert.deepEqual(rStaffTarget.rows.map(g => [g.code, g.amt]), [["DS_1", 40000]]);

  // 42d. Non-blank CTV/ĐL keeps unlisted offsetting pairs while excluding "Dịch vụ khác ngoài 098"
  const rOffset = sb.buildHd098FromLines([
    ...hdr,
    mk("CTV/ĐL làm dịch vụ", "", "", 1, "", 50000),
    mk("Làm dịch vụ tại CHTT", "", "", 1, "", 50000),
    mk("1", "DS_DD", "Đổi sim", 1, 50000, 50000),
    mk("Phôi sim", "", "", 0, "", 0),
    mk("2", "SIM_A", "Sim A", 1, 50000, 50000),
    mk("3", "SIM_B", "Sim B", -1, 50000, -50000),
    mk("Mặt hàng có serial", "", "", 0, "", 0),
    mk("4", "SER_A", "Serial A", 1, 30000, 30000),
    mk("5", "SER_B", "Serial B", -1, 30000, -30000),
    mk("Dịch vụ khác ngoài 098", "", "", 0, "", 0),
    mk("6", "EXT_A", "Ngoài A", 1, 100000, 100000),
    mk("7", "EXT_B", "Ngoài B", -1, 100000, -100000)
  ]);
  assert.deepEqual(rOffset.rows.map(g => [g.code, g.amt]), [["DS_DD", 50000], ["SIM_A", 50000], ["SIM_B", -50000], ["SER_A", 30000], ["SER_B", -30000]]);
  assert.equal(rOffset.totalReport, 50000);
});

test("43. detectReportDateFromText edge patterns & parseXlsxToTSV relocated sharedStrings/styles via workbook.xml.rels", async () => {
  // 43a. Print headers stripped without consuming sibling date columns
  for (const hdr of [
    "In lúc: 09:58 ngày 06/12/2026",
    "Xuất ngày: 06/12/2026",
    "Ngày xuất: 06/12/2026",
    "Giờ in: 09:58 ngày 06/12/2026"
  ]) {
    const dt = sb.detectReportDateFromText([hdr, "01/12/2026\tA\t1000"], "");
    assert.deepEqual({ day: dt.day, month: dt.month, year: dt.year, source: dt.source }, { day: 1, month: 12, year: 2026, source: "dòng giao dịch" }, hdr);
  }
  const dtSib1 = sb.detectReportDateFromText(["In lúc: 09:58\tNgày báo cáo: 01/12/2026"], "");
  assert.deepEqual({ day: dtSib1.day, month: dtSib1.month, year: dtSib1.year, source: dtSib1.source }, { day: 1, month: 12, year: 2026, source: "nội dung báo cáo" });
  const dtSib2 = sb.detectReportDateFromText(["In lúc: 09:58\tNgày: 01/12/2026"], "");
  assert.deepEqual({ day: dtSib2.day, month: dtSib2.month, year: dtSib2.year, source: dtSib2.source }, { day: 1, month: 12, year: 2026, source: "nội dung báo cáo" });

  // 43b. "Chứng từ" masking prevents false Từ match
  for (const ct of [
    "Chứng từ: 06/12/2026",
    "Số chứng từ: 06/12/2026",
    "Mã chứng từ: 06/12/2026",
    "Chứng từ ngày: 04/12/2026"
  ]) {
    const dt = sb.detectReportDateFromText([ct, "Ngày báo cáo: 01/12/2026"], "");
    assert.deepEqual({ day: dt.day, month: dt.month, year: dt.year }, { day: 1, month: 12, year: 2026 }, ct);
  }

  // 43c. CSV/TSV Từ/Đến/Tới ranges & quoted/dash Col-A dates
  const rCsvQ = sb.detectReportDateFromText(['"Từ ngày:","01/12/2026","Đến:","03/12/2026"'], "");
  assert.equal(rCsvQ.isRange, true);
  assert.equal(rCsvQ.fromDate.day, 1);
  assert.equal(rCsvQ.toDate.day, 3);

  const rCsvPlain = sb.detectReportDateFromText(["Từ ngày,01/12/2026,Đến ngày,03/12/2026"], "");
  assert.equal(rCsvPlain.isRange, true);
  assert.equal(rCsvPlain.fromDate.day, 1);
  assert.equal(rCsvPlain.toDate.day, 3);

  const rTabSep = sb.detectReportDateFromText(["Từ\t01/12/2026", "Đến\t03/12/2026"], "");
  assert.equal(rTabSep.isRange, true);
  assert.equal(rTabSep.fromDate.day, 1);
  assert.equal(rTabSep.toDate.day, 3);

  const rToi = sb.detectReportDateFromText(["Từ ngày: 01/12/2026", "Tới ngày: 03/12/2026"], "");
  assert.equal(rToi.isRange, true);
  assert.equal(rToi.fromDate.day, 1);
  assert.equal(rToi.toDate.day, 3);

  const rQuotedColA = sb.detectReportDateFromText(['"01/12/2026",A,1000'], "");
  assert.deepEqual({ day: rQuotedColA.day, month: rQuotedColA.month, year: rQuotedColA.year, source: rQuotedColA.source }, { day: 1, month: 12, year: 2026, source: "dòng giao dịch" });

  const rDashColA = sb.detectReportDateFromText(["01-12-2026\tA\t1000", "01-12-2026-001\tIgnore"], "");
  assert.deepEqual({ day: rDashColA.day, month: rDashColA.month, year: rDashColA.year, source: rDashColA.source, isRange: rDashColA.isRange }, { day: 1, month: 12, year: 2026, source: "dòng giao dịch", isRange: false });

  // 43d. Relocated sharedStrings & styles via workbook.xml.rels (absent default xl/sharedStrings.xml & xl/styles.xml)
  const abReloc = buildTestXlsxBuffer({
    sharedStringsPath: "customStrings.xml",
    stylesPath: "/xl/alt/customStyles.xml",
    cellXfs: [14],
    sheets: [{
      name: "Relocated",
      rows: [{
        r: 1,
        cells: [
          { ref: "A1", t: "s", v: "Relocated Text" },
          { ref: "B1", s: 0, v: 46357 }
        ]
      }]
    }]
  });
  const unzippedReloc = await sb.unzipXlsxEntries(abReloc);
  assert.equal(unzippedReloc["xl/sharedstrings.xml"], undefined);
  assert.equal(unzippedReloc["xl/styles.xml"], undefined);
  assert.ok(unzippedReloc["xl/customstrings.xml"]);
  assert.ok(unzippedReloc["xl/alt/customstyles.xml"]);
  assert.equal(await sb.parseXlsxToTSV(abReloc), "Relocated Text\t01/12/2026");
});

test("45. splitReportLine, readReportFileToText & unzipXlsxEntries: TSV quoted-tab, bare-CR, backslash-space, leading-space quotes, and TargetMode External", async () => {
  // 45a. TSV with embedded tab inside quotes vs legitimate quoted TSV
  assert.deepEqual([...sb.splitReportLine('1\t"55 inch\t15"\t1000')], ["1", '"55 inch', '15"', "1000"]);
  assert.deepEqual([...sb.splitReportLine('1\t"1,000,000"\t"Hello ""World"""')], ["1", "1,000,000", 'Hello "World"']);

  // 45b. Bare-CR TSV (UTF-8 and UTF-16LE BOM)
  const bareCrTsv = 'STT\tMÃ\tTÊN\r1\tSP1\t"55 inch TV\r2\tSP2\tChuột\rTổng cộng\t\t3000';
  const outBareCr = await sb.readReportFileToText(new File([bareCrTsv], "mac_cr.txt"));
  assert.equal(outBareCr.split("\n").length, 4);
  const leCrBuf = Buffer.concat([Buffer.from([0xFF, 0xFE]), Buffer.from(bareCrTsv, "utf16le")]);
  const outLeCr = await sb.readReportFileToText(new File([leCrBuf], "mac_cr_u16.txt"));
  assert.equal(outLeCr.split("\n").length, 4);

  // 45c. Trailing backslash + space before delimiter, leading space before quotes, and unclosed safety
  assert.deepEqual([...sb.splitReportLine('1,"C:\\dir\\" ,5000')], ["1", "C:\\dir\\", "5000"]);
  const winCsv = 'STT,MÔ TẢ,TIỀN\n1,"C:\\dir\\" ,5000\n2,B,1000';
  assert.equal((await sb.readReportFileToText(new File([winCsv], "winpath.csv"))).split("\n").length, 3);
  assert.deepEqual([...sb.splitReportLine('1, "15,000", 5000')], ["1", "15,000", "5000"]);
  assert.deepEqual([...sb.splitReportLine('1, "mô tả\t1", 5000')], ["1", "mô tả\t1", "5000"]);

  assert.deepEqual([...sb.splitReportLine('1, "55 inch, 5000')], ["1", '"55 inch', "5000"]);
  assert.deepEqual([...sb.splitReportLine('1, "55 inch, "65 inch, 5000')], ["1", '"55 inch', '"65 inch', "5000"]);
  const unclosedMlCsv = '1, "55 inch TV\n2, Chuột, 2000';
  assert.equal((await sb.readReportFileToText(new File([unclosedMlCsv], "unclosed.csv"))).split("\n").length, 2);

  const spaceTabMlCsv = 'STT,MÃ,MÔ TẢ,TIỀN\n1, A, "dòng 1\ndòng 2\t1", 1000\n2, B, "dòng 3\ndòng 4\t2", 2000';
  assert.equal((await sb.readReportFileToText(new File([spaceTabMlCsv], "sp_ml.csv"))).split("\n").length, 3);

  // 45d. TargetMode=" External " with whitespace inside quotes skipped cleanly
  const abExt = buildZipBuffer([
    ["[Content_Types].xml", '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-relationships+xml"/><Default Extension="xml" ContentType="application/xml"/></Types>'],
    ["_rels/.rels", '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>'],
    ["xl/workbook.xml", '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="S1" sheetId="1" r:id="rId1"/></sheets></workbook>'],
    ["xl/_rels/workbook.xml.rels", '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/><Relationship Id="rIdExt" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/sharedStrings" Target="evil.xml" TargetMode=" External "/></Relationships>'],
    ["xl/evil.xml", '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><sst xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><si><t>EVIL</t></si></sst>'],
    ["xl/worksheets/sheet1.xml", '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData><row r="1"><c r="A1" t="inlineStr"><is><t>Safe</t></is></c></row></sheetData></worksheet>']
  ]);
  const uzExt = await sb.unzipXlsxEntries(abExt);
  assert.equal(uzExt["xl/evil.xml"], undefined);
  assert.equal(await sb.parseXlsxToTSV(abExt), "Safe");
});

test("46. buildHd098FromLines & detectReportDateFromText: blank/numeric sibling isolation, mixed totalReport, quoted/gap date ranges, and ReDoS bound", () => {
  const hdr = [
    "BÁO CÁO DOANH THU THEO LOẠI HÀNG",
    "TT\tMã hàng\tMặt hàng\tSố lượng\tĐơn giá\tTiền có VAT"
  ];
  const mk = (tt, code, name, qty, price, amt) => `${tt}\t${code}\t${name}\t${qty}\t${price}\t${amt}`;

  // 46a (#3a): Blank-subtotal CTV/ĐL + numeric sibling with L3 subheader + 0đ CTV/ĐL + direct-item CTV/ĐL
  // (Note: Test 35b enforces that an unlisted numeric-subtotal L3 after a blank L3 is treated as an excluded L2 sibling.)
  const r3a1 = sb.buildHd098FromLines([
    ...hdr,
    mk("CTV/ĐL làm dịch vụ", "", "", "", "", ""),
    mk("Làm dịch vụ tại CHTT", "", "", "", "", ""),
    mk("1", "DS_1", "Dịch vụ 1", 1, 40000, 40000),
    mk("Dịch vụ giải pháp số", "", "", 1, "", 200000),
    mk("Chi tiết giải pháp", "", "", "", "", ""),
    mk("2", "GPS_1", "Giải pháp 1", 1, 200000, 200000)
  ]);
  assert.deepEqual(r3a1.rows.map(g => [g.code, g.amt]), [["DS_1", 40000]]);

  const r3aUnl = sb.buildHd098FromLines([
    ...hdr,
    mk("CTV/ĐL làm dịch vụ", "", "", "", "", ""),
    mk("Làm dịch vụ tại CHTT", "", "", "", "", ""),
    mk("1", "DS_1", "Dịch vụ 1", 1, 40000, 40000),
    mk("Nhóm bất kỳ mới ABC", "", "", 1, "", 200000),
    mk("Chi tiết mới ABC", "", "", "", "", ""),
    mk("2", "ABC_1", "ABC 1", 1, 200000, 200000)
  ]);
  assert.deepEqual(r3aUnl.rows.map(g => [g.code, g.amt]), [["DS_1", 40000]]);

  const r3aDirect = sb.buildHd098FromLines([
    ...hdr,
    mk("CTV/ĐL làm dịch vụ", "", "", "", "", ""),
    mk("1", "DS_1", "Dịch vụ 1", 1, 40000, 40000),
    mk("Nhóm bất kỳ mới ABC", "", "", 1, "", 200000),
    mk("2", "ABC_1", "ABC 1", 1, 200000, 200000)
  ]);
  assert.deepEqual(r3aDirect.rows.map(g => [g.code, g.amt]), [["DS_1", 40000]]);

  const r3aZero = sb.buildHd098FromLines([
    ...hdr,
    mk("CTV/ĐL làm dịch vụ", "", "", 0, "", 0),
    mk("Nhóm bất kỳ mới ABC", "", "", 1, "", 200000),
    mk("Chi tiết mới ABC", "", "", "", "", ""),
    mk("1", "ABC_1", "ABC 1", 1, 200000, 200000)
  ]);
  assert.deepEqual(r3aZero.rows, []);

  // 46b (#3b): Blank CTV/ĐL + numeric L3 + Dịch vụ giải pháp số (without and with staff header)
  const r3bNoStaff = sb.buildHd098FromLines([
    ...hdr,
    mk("CTV/ĐL làm dịch vụ", "", "", "", "", ""),
    mk("Làm dịch vụ tại CHTT", "", "", 1, "", 40000),
    mk("1", "DS_1", "Dịch vụ 1", 1, 40000, 40000),
    mk("Dịch vụ giải pháp số", "", "", 1, "", 200000),
    mk("2", "GPS_1", "Giải pháp 1", 1, 200000, 200000)
  ]);
  assert.deepEqual(r3bNoStaff.rows.map(g => [g.code, g.amt]), [["DS_1", 40000]]);

  const r3bWithStaff = sb.buildHd098FromLines([
    ...hdr,
    mk("2200240005 | NV1 - Nhân viên 1", "", "", 1, "", 240000),
    mk("CTV/ĐL làm dịch vụ", "", "", "", "", ""),
    mk("Làm dịch vụ tại CHTT", "", "", 1, "", 40000),
    mk("1", "DS_1", "Dịch vụ 1", 1, 40000, 40000),
    mk("Dịch vụ giải pháp số", "", "", 1, "", 200000),
    mk("2", "GPS_1", "Giải pháp 1", 1, 200000, 200000)
  ]);
  assert.deepEqual(r3bWithStaff.rows.map(g => [g.code, g.amt]), [["DS_1", 40000]]);

  // 46c (#3c): Mixed blank + numeric CTV/ĐL staff blocks yield totalReport = null
  const r3cMixed = sb.buildHd098FromLines([
    ...hdr,
    mk("2200240005 | NV1 - Nhân viên 1", "", "", 1, "", 40000),
    mk("CTV/ĐL làm dịch vụ", "", "", "", "", ""),
    mk("1", "DS_1", "Dịch vụ 1", 1, 40000, 40000),
    mk("2200240005 | NV2 - Nhân viên 2", "", "", 1, "", 50000),
    mk("CTV/ĐL làm dịch vụ", "", "", 1, "", 50000),
    mk("2", "DS_2", "Dịch vụ 2", 1, 50000, 50000)
  ]);
  assert.deepEqual(r3cMixed.rows.map(g => [g.code, g.amt]), [["DS_1", 40000], ["DS_2", 50000]]);
  assert.equal(r3cMixed.totalReport, null);

  // 46d (#4a, #4b): Quoted Từ/Tới/Đến, multi-empty-cell CSV gaps, Từ thiện exclusion, ReDoS guard
  for (const lines of [
    ['"Từ"\t"01/12/2026"', '"Tới"\t"03/12/2026"'],
    ['"Từ","01/12/2026","Đến","03/12/2026"'],
    ['"Từ": "01/12/2026"', '"Tới": "03/12/2026"'],
    ['"Từ ngày:","","01/12/2026","Đến:","","03/12/2026"'],
    ['"Từ ngày:","","01/12/2026","","Đến:","","03/12/2026"']
  ]) {
    const dt = sb.detectReportDateFromText(lines, "");
    assert.equal(dt.isRange, true, JSON.stringify(lines));
    assert.deepEqual({ ...dt.fromDate }, { day: 1, month: 12, year: 2026 }, JSON.stringify(lines));
    assert.deepEqual({ ...dt.toDate }, { day: 3, month: 12, year: 2026 }, JSON.stringify(lines));
  }
  const dtTuThien = sb.detectReportDateFromText(["Từ thiện: 06/12/2026", "01/12/2026\tA\t1000"], "");
  assert.deepEqual({ day: dtTuThien.day, month: dtTuThien.month, year: dtTuThien.year, isRange: dtTuThien.isRange, source: dtTuThien.source }, { day: 1, month: 12, year: 2026, isRange: false, source: "dòng giao dịch" });

  const t0 = Date.now();
  const dtStress = sb.detectReportDateFromText(["Từ ngày" + " ".repeat(500) + "x"], "");
  assert.equal(dtStress, null);
  assert.ok(Date.now() - t0 < 200, "detectReportDateFromText must remain immune to ReDoS");
});

test("50. detectReportDateFromText ReDoS (<50ms) & 'Xuất báo cáo ngày:', readReportFileToText tabs_many.csv, buildHd098FromLines #5a/#5b, unzipXlsxEntries <rel:Relationship>", async () => {
  // 50a (#3a & #3b). ReDoS immunity across space/tab/comma/quote (8000 & 32000) + midGap + "Xuất báo cáo ngày:" print header
  sb.detectReportDateFromText(["Từ ngày: 01/12/2026 - Đến ngày: 01/12/2026", "Ngày in: 06/12/2026", "01/12/2026\tA\t1000"], "");
  const sp8k = " ".repeat(8000), tab8k = "\t".repeat(8000), comma8k = ",".repeat(8000), quote8k = '"'.repeat(8000);
  const stressInputs = [
    ...["Từ ngày", "Ngày", "Đến ngày", "Từ", "Ngày in"].flatMap(p => [p + sp8k + "x", p + tab8k + "x", p + comma8k + "x", p + quote8k + "x"]),
    "Từ ngày: 01/12/2026" + sp8k + "x",
    "Từ ngày: 01/12/2026" + tab8k + "x",
    "Từ ngày: 01/12/2026" + comma8k + "x",
    "Từ ngày: 01/12/2026" + quote8k + "x",
    "In lúc: 09:58" + tab8k + "x",
    "Từ ngày" + " ".repeat(32000) + "x",
    "Từ ngày" + "\t".repeat(32000) + "x",
    "Từ ngày" + ",".repeat(32000) + "x",
    "Từ ngày" + '"'.repeat(32000) + "x"
  ];
  for (const stressLine of stressInputs) {
    const samples = [];
    for (let i = 0; i < 3; i++) {
      const t0 = performance.now();
      const res = sb.detectReportDateFromText([stressLine], "");
      const dt = performance.now() - t0;
      if (stressLine.startsWith("Từ ngày: 01/12/2026")) assert.equal(res && res.day, 1);
      else assert.equal(res, null);
      samples.push(dt);
    }
    samples.sort((a, b) => a - b);
    const med = samples[1], max = samples[2];
    const limit = stressLine.length > 20000 ? 100 : 50;
    assert.ok(med < limit && max < 250, `ReDoS check exceeded limit (med=${med.toFixed(2)}ms, max=${max.toFixed(2)}ms) on prefix: ${stressLine.slice(0, 22)}`);
  }
  const dtWideTab = sb.detectReportDateFromText(["Từ ngày" + "\t".repeat(30) + "01/12/2026"], "");
  assert.deepEqual({ day: dtWideTab.day, month: dtWideTab.month, year: dtWideTab.year, isRange: dtWideTab.isRange }, { day: 1, month: 12, year: 2026, isRange: false });

  const dtXuatBc = sb.detectReportDateFromText(["Xuất báo cáo ngày: 06/12/2026", "01/12/2026\tA\t1000"], "");
  assert.deepEqual(
    { day: dtXuatBc.day, month: dtXuatBc.month, year: dtXuatBc.year, source: dtXuatBc.source, isRange: dtXuatBc.isRange },
    { day: 1, month: 12, year: 2026, source: "dòng giao dịch", isRange: false }
  );

  // 50b (#4). Multiline CSV with >=3 tab-containing continuation lines and 0 unquoted tabs
  const tabsManyCsv = 'TÊN,MÔ TẢ\nSP1,"dòng 1\na\tb\nc\td\ne\tf"';
  const outCsv = await sb.readReportFileToText(new File([tabsManyCsv], "tabs_many.csv"));
  assert.deepEqual(outCsv.split("\n"), ["TÊN,MÔ TẢ", 'SP1,"dòng 1 a\tb c\td e\tf"']);

  const semiManyCsv = 'TÊN;MÔ TẢ\nSP1;"dòng 1\na\tb\nc\td\ne\tf"';
  const outSemi = await sb.readReportFileToText(new File([semiManyCsv], "tabs_many_semi.csv"));
  assert.deepEqual(outSemi.split("\n"), ["TÊN;MÔ TẢ", 'SP1;"dòng 1 a\tb c\td e\tf"']);

  // 50c (#5a & #5b). buildHd098FromLines blank CTV/ĐL + Truyền hình / non-098 service Level-2 categories
  const hdr = [
    "BÁO CÁO DOANH THU THEO LOẠI HÀNG",
    "TT\tMã hàng\tMặt hàng\tSố lượng\tĐơn giá\tTiền có VAT"
  ];
  const mk = (tt, code, name, qty, price, amt) => `${tt}\t${code}\t${name}\t${qty}\t${price}\t${amt}`;

  const r5a = sb.buildHd098FromLines([
    ...hdr,
    mk("2200240005 | NV1 - Nhân viên 1", "", "", 2, "", 240000),
    mk("CTV/ĐL làm dịch vụ", "", "", "", "", ""),
    mk("Làm dịch vụ tại CHTT", "", "", 1, "", 40000),
    mk("1", "DS_1", "Đổi sim", 1, 40000, 40000),
    mk("Dịch vụ truyền hình số", "", "", 1, "", 200000),
    mk("2", "TV_1", "Gói truyền hình", 1, 200000, 200000)
  ]);
  assert.deepEqual(r5a.rows.map(g => [g.code, g.amt]), [["DS_1", 40000]]);

  const r5b = sb.buildHd098FromLines([
    ...hdr,
    mk("2200240005 | NV1 - Nhân viên 1", "", "", 1, "", 200000),
    mk("CTV/ĐL làm dịch vụ", "", "", "", "", ""),
    mk("Dịch vụ truyền hình", "", "", 1, "", 200000),
    mk("1", "TV_1", "Gói truyền hình", 1, 200000, 200000)
  ]);
  assert.deepEqual(r5b.rows, []);

  const r5c = sb.buildHd098FromLines([
    ...hdr,
    mk("CTV/ĐL làm dịch vụ", "", "", "", "", ""),
    mk("Dịch vụ 098 mở rộng", "", "", 1, "", 30000),
    mk("1", "DV098_1", "Đổi sim 098", 1, 30000, 30000),
    mk("Dịch vụ Internet", "", "", 1, "", 200000),
    mk("2", "NET_1", "FTTH 200", 1, 200000, 200000),
    mk("Dịch vụ Camera", "", "", 1, "", 150000),
    mk("3", "CAM_1", "Camera Viettel", 1, 150000, 150000),
    mk("Dịch vụ bảo hiểm", "", "", 1, "", 100000),
    mk("4", "BH_1", "Bảo hiểm", 1, 100000, 100000)
  ]);
  assert.deepEqual(r5c.rows.map(g => [g.code, g.amt]), [["DV098_1", 30000]]);

  // 50d (#6). Namespace-prefixed <rel:Relationship> in xl/_rels/workbook.xml.rels
  const abRelNs = buildZipBuffer([
    ["[Content_Types].xml", '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-relationships+xml"/><Default Extension="xml" ContentType="application/xml"/></Types>'],
    ["_rels/.rels", '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>'],
    ["xl/workbook.xml", '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="S1" sheetId="1" r:id="rId1"/></sheets></workbook>'],
    ["xl/_rels/workbook.xml.rels", '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><rel:Relationships xmlns:rel="http://schemas.openxmlformats.org/package/2006/relationships"><rel:Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="alt/sh1.xml"/><rel:Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/sharedStrings" Target="alt/ss.xml"/></rel:Relationships>'],
    ["xl/alt/ss.xml", '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><sst xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" count="1" uniqueCount="1"><si><t>PrefixedRelOK</t></si></sst>'],
    ["xl/alt/sh1.xml", '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData><row r="1"><c r="A1" t="s"><v>0</v></c></row></sheetData></worksheet>']
  ]);
  const uzRelNs = await sb.unzipXlsxEntries(abRelNs);
  assert.ok(uzRelNs["xl/alt/sh1.xml"] && uzRelNs["xl/alt/ss.xml"]);
  assert.equal(await sb.parseXlsxToTSV(abRelNs), "PrefixedRelOK");
});

test("53. buildHd098FromLines #6a/#6b (Dịch vụ hòa mạng/di động vs Sản phẩm dịch vụ truyền hình), readReportFileToText inch_ml3.csv, and wide-tab date range", async () => {
  const hdr = [
    "BÁO CÁO DOANH THU THEO LOẠI HÀNG",
    "TT\tMã hàng\tMặt hàng\tSố lượng\tĐơn giá\tTiền có VAT"
  ];
  const mk = (tt, code, name, qty, price, amt) => `${tt}\t${code}\t${name}\t${qty}\t${price}\t${amt}`;

  // #6a: Valid CTV/ĐL L3 subcategories starting with "Dịch vụ ..."
  for (const subCat of ["Dịch vụ hòa mạng", "Dịch vụ di động"]) {
    const rNum = sb.buildHd098FromLines([
      ...hdr,
      mk("CTV/ĐL làm dịch vụ", "", "", 1, "", 50000),
      mk(subCat, "", "", 1, "", 50000),
      mk("1", "HM1", "Hòa mạng", 1, 50000, 50000)
    ]);
    assert.deepEqual(rNum.rows.map(g => [g.code, g.amt]), [["HM1", 50000]], subCat);
    assert.equal(rNum.totalReport, 50000, subCat);

    const rBlank = sb.buildHd098FromLines([
      ...hdr,
      mk("CTV/ĐL làm dịch vụ", "", "", "", "", ""),
      mk(subCat, "", "", "", "", ""),
      mk("1", "HM1", "Hòa mạng", 1, 50000, 50000)
    ]);
    assert.deepEqual(rBlank.rows.map(g => [g.code, g.amt]), [["HM1", 50000]], `${subCat} blank`);
  }

  // #6b: "Sản phẩm dịch vụ truyền hình" & sibling "Sản phẩm dịch vụ ..." L2 categories excluded
  for (const sib of ["Sản phẩm dịch vụ truyền hình", "Sản phẩm dịch vụ Internet", "Sản phẩm dịch vụ Camera", "Sản phẩm dịch vụ bảo hiểm"]) {
    const rSib1 = sb.buildHd098FromLines([
      ...hdr,
      mk("CTV/ĐL làm dịch vụ", "", "", "", "", ""),
      mk("Làm dịch vụ tại CHTT", "", "", 1, "", 40000),
      mk("1", "DS_1", "Đổi sim", 1, 40000, 40000),
      mk(sib, "", "", 1, "", 200000),
      mk("2", "TV_1", "Gói ngoài", 1, 200000, 200000)
    ]);
    assert.deepEqual(rSib1.rows.map(g => [g.code, g.amt]), [["DS_1", 40000]], sib);

    const rSib0 = sb.buildHd098FromLines([
      ...hdr,
      mk("CTV/ĐL làm dịch vụ", "", "", "", "", ""),
      mk(sib, "", "", 1, "", 200000),
      mk("1", "TV_1", "Gói ngoài", 1, 200000, 200000)
    ]);
    assert.deepEqual(rSib0.rows, [], `${sib} 0-item`);
  }

  // #7: CSV combining badClose ("15" LED"), 1 unquoted tab, and multiline quoted tabs
  const inchMl3 = 'TEN,MOTA,GIA\n"Man hinh 15" LED",A\tB,1000\nMouse,"dong 1\na\tb\nc\td",200';
  const outInch = await sb.readReportFileToText(new File([inchMl3], "inch_ml3.csv"));
  assert.deepEqual(outInch.split("\n"), [
    "TEN,MOTA,GIA",
    '"Man hinh 15" LED",A\tB,1000',
    'Mouse,"dong 1 a\tb c\td",200'
  ]);

  const inchMl3Semi = 'TEN;MOTA;GIA\n"Man hinh 15" LED";A\tB;1000\nMouse;"dong 1\na\tb\nc\td";200';
  assert.equal((await sb.readReportFileToText(new File([inchMl3Semi], "inch_ml3_semi.csv"))).split("\n").length, 3);

  // Cross-line badClose TSV with commas + clean multiline cell must stay TSV
  const advTsv = "STT\tMÃ\tTÊN\tGHI CHÚ\tTIỀN\n1\tSP1\t\"55 inch TV\tA, B, C\t1000\n2\tSP2\t\"65 inch TV\tD, E, F\t2000\n3\tSP3\t\"Chuột\ndòng 2\"\tG, H, I, J, K, L, M, N, O, P\t3000";
  assert.equal((await sb.readReportFileToText(new File([advTsv], "adv.txt"))).split("\n").length, 5);

  // Wide >24-tab date range
  const dWideRange = sb.detectReportDateFromText(["Từ ngày" + "\t".repeat(30) + "01/12/2026" + "\t".repeat(30) + "Đến ngày" + "\t".repeat(30) + "03/12/2026"], "");
  assert.equal(dWideRange.isRange, true);
  assert.deepEqual({ ...dWideRange.fromDate }, { day: 1, month: 12, year: 2026 });
  assert.deepEqual({ ...dWideRange.toDate }, { day: 3, month: 12, year: 2026 });
});

test("55. T2-F3-04 money clamping (MAX_MONEY_ABS) & non-finite rejection across ERP, Card, BCCS2, and CK DV imports", async () => {
  const cap = 1000000000000;

  // 55a. Exact T2-F3-04 ERP scenario: 9.999.999.999.999.999 clamped to 1,000,000,000,000 & Infinity -> 0
  const m1 = resetSandboxDayEnv(sb, { day: 5, month: 12, year: 2026 });
  vm.runInContext(`uploadContext = { day: 5, type: "erp", fileName: "", fromFile: false };`, sb);
  sb.document.getElementById("reportPasteArea").value = [
    "Từ ngày: 05/12/2026",
    "STT\tMÃ NHÂN VIÊN\tHỌ TÊN NHÂN VIÊN\tDOANH SỐ BÁN",
    "1\t700102\tLê Ngọc Toán\t9.999.999.999.999.999",
    "2\t700104\tChu Việt Dũng\tInfinity"
  ].join("\n");
  await sb.processUploadedReport();
  assert.equal(m1.days[5].vals.erp[1], cap);
  assert.equal(m1.days[5].vals.erp[3], 0);
  assert.ok(Number.isNaN(sb.parseNumberVN("1e999")));
  assert.ok(Number.isNaN(sb.parseNumberVN("9".repeat(400))));

  // 55b. Negative overflow, scientific Infinity, multi-row sum overflow, & normal negative refund preserved
  const m2 = resetSandboxDayEnv(sb, { day: 5, month: 12, year: 2026 });
  vm.runInContext(`uploadContext = { day: 5, type: "erp", fileName: "erp_clamp.tsv", fromFile: true };`, sb);
  sb.document.getElementById("reportPasteArea").value = [
    "Từ ngày: 05/12/2026",
    "STT\tMÃ NHÂN VIÊN\tHỌ TÊN NHÂN VIÊN\tDOANH SỐ BÁN",
    "1\t842100\tĐinh Thanh Phương\t600000000000",
    "2\t842100\tĐinh Thanh Phương\t600000000000",
    "3\t700102\tLê Ngọc Toán\t-9.999.999.999.999.999",
    "4\t700101\tNguyễn Thu Trang\t-1200000",
    "5\t700104\tChu Việt Dũng\t1e999"
  ].join("\n");
  await sb.processUploadedReport();
  assert.equal(m2.days[5].vals.erp[0], cap);
  assert.equal(m2.days[5].vals.erp[1], -cap);
  assert.equal(m2.days[5].vals.erp[2], -1200000);
  assert.equal(m2.days[5].vals.erp[3], 0);

  // 55c. Card, BCCS2, and CK DV oversized amounts also clamped safely
  const m3 = resetSandboxDayEnv(sb, { day: 5, month: 12, year: 2026 });
  vm.runInContext(`uploadContext = { day: 5, type: "card", fileName: "card_clamp.tsv", fromFile: true };`, sb);
  sb.document.getElementById("reportPasteArea").value = [
    "NGÀY\tMÃ PHIẾU\tSIÊU THỊ\tTHU NGÂN\tKHÁCH HÀNG\tHĐ CÀ THẺ\tLOẠI THẺ\tTIỀN THU\tTIỀN CHI",
    "05/12/2026\tMP1\tHNI23\t700102-Lê Ngọc Toán\tKH1\tHD1\tPayoo\t9999999999999\t0",
    "05/12/2026\tMP2\tHNI23\t842100-Đinh Thanh Phương\tKH2\tHD2\tVNPay\t0\t9999999999999"
  ].join("\n");
  await sb.processUploadedReport();
  assert.equal(m3.days[5].vals.payoo[1], cap);
  assert.equal(m3.days[5].vals.vnpay[0], -cap);

  const m4 = resetSandboxDayEnv(sb, { day: 5, month: 12, year: 2026 });
  vm.runInContext(`uploadContext = { day: 5, type: "bccs", fileName: "bccs_clamp.tsv", fromFile: true };`, sb);
  sb.document.getElementById("reportPasteArea").value = [
    "TT\tMã hàng\tMặt hàng\tSố lượng\tĐơn giá\tTiền có VAT",
    "2200240005 | PHUONGNV02_HNI_NVBH_DLXNK - Đinh Thanh Phương\t\t\t1\t\t9999999999999",
    "CTV/ĐL làm dịch vụ\t\t\t1\t\t9999999999999"
  ].join("\n");
  await sb.processUploadedReport();
  assert.equal(m4.days[5].vals.dv098[0], cap);

  const ckRes = sb.parseCkDvBankReport([
    "Ngày giao dịch\tGhi có\tTài khoản đối ứng\tBút toán\tMô tả",
    "05/12/2026\t9999999999999\t0123456789\tFT123\tCK oversized",
    "05/12/2026\t500000\t0123456789\tFT124\tCK normal"
  ]);
  assert.equal(ckRes.ok, true);
  assert.equal(ckRes.items[0].amount, cap);
  assert.equal(ckRes.items[1].amount, 500000);
  assert.equal(ckRes.total, cap);
});
