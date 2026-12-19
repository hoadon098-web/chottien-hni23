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

test("7. matchStaffIndex & suggestShortStaffName: erpCode boundaries, erpHashes fallback, BCCS2, and given-name disambiguation", () => {
  const m = resetSandboxDayEnv(sb);
  // Clear plaintext erpCode on Trang (slot 2) to verify erpHashes-only matching
  m.staff[2].erpCode = "";
  vm.runInContext("matchStaffPrepCache.clear()", sb);

  assert.equal(sb.matchStaffIndex("700102 - Lê Ngọc Toán", m, 1), 1);
  assert.equal(sb.matchStaffIndex("700101 - Nguyễn Thu Trang", m, 1), 2, "erpHashes must match when erpCode is empty");
  assert.notEqual(sb.matchStaffIndex("Khách SDT 0970010299", m, 1), 1, "6-digit code must not match inside phone number");
  assert.equal(sb.matchStaffIndex("2200240005 | DUNGCV6_HNI_NVBH_DLXNK - Chu Viet Dung", m, 1), 3);

  // Duplicate given name disambiguation ("Đinh Thanh Phương" exists -> "Nguyễn Minh Phương" expands to "Minh Phương")
  assert.equal(sb.suggestShortStaffName("Nguyễn Minh Phương", "PHUONGNM", m, 1), "Minh Phương");
  assert.equal(sb.suggestShortStaffName("Trần Minh Khôi", "991234", m, 1), "Khôi");
});

test("8. Per-staff ERP import & openExtraStaffModal: day override vs month config, negative returns, and duplicate-slot guard", async () => {
  const m = resetSandboxDayEnv(sb, { day: 1, month: 12, year: 2026 });
  m.staff[2].erpCode = ""; // force erpHashes match for Trang
  const erpText = await sb.parseXlsxToTSV(buildSyntheticErpPerStaffXlsx());

  vm.runInContext(`uploadContext = { day: 1, type: "erp", fileName: "erp_nv.xlsx", fromFile: true };`, sb);
  sb.document.getElementById("reportPasteArea").value = erpText;
  await sb.processUploadedReport();

  // Unknown staff "991234 - Trần Minh Khôi" opens extraStaffModal
  assert.ok(vm.runInContext("pendingImportState !== null", sb));
  assert.equal(sb.document.getElementById("extraStaffModal").classList.contains("open"), true);

  // 8a. Save as day-only override (chkSaveExtraToConfig = false, chkReplaceNameDayOnly = true)
  sb.document.getElementById("chkSaveExtraToConfig").checked = false;
  sb.document.getElementById("chkReplaceNameDayOnly").checked = true;
  sb.confirmExtraStaffImport(true);

  assert.equal(m.days[1].vals.erp[1], 12000000);
  assert.equal(m.days[1].vals.erp[2], 7500000, "8,000,000 + (-500,000) return via erpHashes");
  assert.equal(m.days[1].vals.erp[6], 2500000, "Unknown assigned to slot 6");
  assert.equal(m.days[1].dayStaffOverrides["6"].name, "Khôi");
  assert.equal(m.staff[6].erpCode, "", "Month staff config must stay unchanged on day-only override");

  // 8b. Duplicate-slot guard when chkSaveExtraToConfig is checked with 2 extras targeting same slot
  resetSandboxDayEnv(sb, { day: 2, month: 12, year: 2026 });
  const m2 = sb.ensureMonth();
  const erpDupText = [
    "STT\tMÃ NHÂN VIÊN\tHỌ TÊN NHÂN VIÊN\tDOANH SỐ BÁN",
    "1\t991234\tTrần Minh Khôi\t1000000",
    "2\t991235\tPhạm Minh Khang\t2000000"
  ].join("\n");
  vm.runInContext(`uploadContext = { day: 2, type: "erp", fileName: "erp2.tsv", fromFile: true };`, sb);
  sb.document.getElementById("reportPasteArea").value = erpDupText;
  await sb.processUploadedReport();

  const slotSels = sb.document.querySelectorAll(".extra-staff-slot");
  assert.equal(slotSels.length, 2);
  slotSels[0].value = "6";
  slotSels[1].value = "6";
  sb.document.getElementById("chkSaveExtraToConfig").checked = true;
  sb.__alertHistory.length = 0;
  sb.confirmExtraStaffImport(true);
  assert.ok(sb.__alertHistory.some(a => /cùng cột STT 7/.test(a)), "Duplicate slot alert must fire when saving to config");
  assert.ok(vm.runInContext("pendingImportState !== null", sb), "Modal remains open after duplicate slot rejection");

  // Assign distinct slots and save to month config
  slotSels[1].value = "7";
  sb.confirmExtraStaffImport(true);
  assert.equal(m2.staff[6].erpCode, "991234");
  assert.equal(m2.staff[7].erpCode, "991235");
  assert.equal(m2.days[2].vals.erp[6], 1000000);
  assert.equal(m2.days[2].vals.erp[7], 2000000);
});

test("9. handleErpProductSummaryReport role privacy guard: staff, managerPreviewStaffMode, actAsStaff, and Manager", async () => {
  const sumLines = (await sb.parseXlsxToTSV(buildSyntheticErpProductSummaryXlsx())).split("\n");
  const parsed = sb.parseErpProductSummary(sumLines);
  assert.equal(parsed.totalRev, 247195000);
  assert.equal(parsed.itemCount, 4);

  // (a) Real Staff, (b) Manager preview staff mode, (c) Manager act-as-staff
  const modes = [
    `cloudUser = { uid: "s1", email: "nv@hni23.vn" }; cloudServerRole = "staff"; cloudStaffPinnedSlot = 0; managerPreviewStaffMode = false; managerActAsStaffSlot = -1;`,
    `cloudUser = { uid: "m1", email: "ql@hni23.vn" }; cloudServerRole = "manager"; cloudStaffPinnedSlot = null; managerPreviewStaffMode = true; managerActAsStaffSlot = -1;`,
    `cloudUser = { uid: "m1", email: "ql@hni23.vn" }; cloudServerRole = "manager"; cloudStaffPinnedSlot = null; managerPreviewStaffMode = false; managerActAsStaffSlot = 0;`
  ];

  for (const modeSetup of modes) {
    const m = resetSandboxDayEnv(sb, { day: 1, month: 12, year: 2026 });
    m.days[1].vals.erp[0] = 50000000;
    vm.runInContext(modeSetup, sb);
    const handled = await sb.handleErpProductSummaryReport(1, sumLines, "Tong_hop_ban_hang.xlsx");
    assert.equal(handled, true);
    assert.equal(m.days[1].dayLog.length, 0, "Staff/preview/act-as modes must NOT mutate dayLog");
    assert.equal(sb.__saveDBCalls.length, 0, "Staff/preview/act-as modes must NOT call saveDB");
    assert.ok(sb.__alertHistory.some(a => a.includes("không chia theo từng Nhân viên")));
    assert.ok(!sb.__alertHistory.some(a => a.includes("Tiền mặt BM ước tính")));
  }

  // (d) Manager mode logs reconciliation & saves DB without overwriting d.vals.erp
  const mMgr = resetSandboxDayEnv(sb, { day: 1, month: 12, year: 2026 });
  mMgr.days[1].vals.erp[0] = 100000000;
  mMgr.days[1].vals.mb_qr_code[0] = 40000000;
  const handledMgr = await sb.handleErpProductSummaryReport(1, sumLines, "Tong_hop_ban_hang.xlsx");
  assert.equal(handledMgr, true);
  assert.equal(mMgr.days[1].vals.erp[0], 100000000);
  assert.equal(mMgr.days[1].dayLog.length, 1);
  assert.equal(sb.__saveDBCalls.length, 1);
  assert.equal(vm.runInContext("lastUploadCommitOutcome", sb), "reconciled_only");
  assert.ok(sb.__alertHistory.some(a => a.includes("Tiền mặt BM ước tính") && a.includes("207.195.000")));
});

test("12. BCCS2 parser: hasBankInFile=false preserves bank, userHeaders=0 summary rejection, and null - null isolation", async () => {
  // 12a. Summary-only BCCS2 (userHeaders === 0)
  const m = resetSandboxDayEnv(sb, { day: 1, month: 12, year: 2026 });
  m.days[1].vals.dv098[0] = 100000;
  const sumText = await sb.parseXlsxToTSV(buildSyntheticBccs2Xlsx({ summaryOnly: true }));
  vm.runInContext(`uploadContext = { day: 1, type: "bccs", fileName: "bccs_sum.xlsx", fromFile: true };`, sb);
  sb.document.getElementById("reportPasteArea").value = sumText;
  await sb.processUploadedReport();
  assert.equal(vm.runInContext("lastUploadCommitOutcome", sb), "reconciled_only");
  assert.equal(m.days[1].vals.dv098[0], 100000);

  // 12b. Helper checks & non-zero rows under null - null (10-digit AND 6-digit prefixes)
  assert.equal(sb.extractBccsUserInfo("2200240005 | null - null"), null);
  assert.equal(sb.extractBccsUserInfo("220024 | null - null"), null);
  assert.equal(sb.extractUnknownStaffInfo("220024 | null - null", ["220024 | null - null"], -1, m, 1), null);
  assert.equal(sb.matchStaffIndex("2200240005 | null - null", m, 1), -1);

  const m2 = resetSandboxDayEnv(sb, { day: 1, month: 12, year: 2026 });
  m2.days[1].vals.bank[3] = 777000; // Existing BankPlus for Dũng (slot 3)
  const bccsNoBankNullLeak = await sb.parseXlsxToTSV(buildSyntheticBccs2Xlsx({
    omitBank: true,
    nullSectionAmt: 50000,
    sixDigitNullHeader: true,
    ccqAmt: 0
  }));
  vm.runInContext(`uploadContext = { day: 1, type: "bccs", fileName: "bccs_20261201.xlsx", fromFile: true };`, sb);
  sb.document.getElementById("reportPasteArea").value = bccsNoBankNullLeak;
  await sb.processUploadedReport();

  assert.equal(vm.runInContext("pendingImportState", sb), null, "null - null must NEVER create unknown staff modal");
  assert.equal(m2.days[1].vals.dv098[2], 50000, "Trang slot 2 must stay 50,000 and NEVER absorb 50,000 from null - null!");
  assert.equal(m2.days[1].vals.dv098[3], 200000);
  assert.equal(m2.days[1].vals.dv098[4], 165000);
  assert.equal(m2.days[1].vals.bank[3], 777000, "hasBankInFile=false must preserve existing bank column");
});

test("13. BCCS2 CCQ modal & partial Manager Reconcile preserves existing applied CCQ and merges new CCQ", async () => {
  const m = resetSandboxDayEnv(sb, { day: 1, month: 12, year: 2026 });
  const d = m.days[1];
  const origConfirm = sb.uiConfirm;
  sb.uiConfirm = async () => true;
  try {
    // 13a. Initial BCCS2 import with ccq_1 (55,000) -> apply ccq_1 to Phương (slot 0)
    const bccs1 = await sb.parseXlsxToTSV(buildSyntheticBccs2Xlsx({ ccqAmt: 55000 }));
    vm.runInContext(`uploadContext = { day: 1, type: "bccs", fileName: "bccs1.xlsx", fromFile: true };`, sb);
    sb.document.getElementById("reportPasteArea").value = bccs1;
    await sb.processUploadedReport();

    assert.equal(vm.runInContext("activeBccsCcqDay", sb), 1);
    const sel0 = sb.document.querySelector('.bccs-ccq-staff[data-idx="0"]');
    sel0.value = "0";
    sb.applyBccsCcqSelection();
    assert.equal(d.vals.dv098[0], 55000);
    assert.equal(d.bccsCcqItems[0].status, "applied");
    assert.equal(d.bccsCcqItems[0].assignedStaffIdx, 0);

    // 13b. Re-importing exact same BCCS2 file -> openManagerReconcileModal must report slot 0 as "ok" (NOT "diff"!)
    await sb.processUploadedReport();
    assert.ok(vm.runInContext("pendingManagerReconcileState !== null", sb));
    const chkSlot0 = sb.document.querySelector('.mgr-reconcile-chk[data-sidx="0"]');
    assert.equal(chkSlot0.dataset.status, "ok", "Slot 0 with applied CCQ must reconcile as ok, not diff");
    sb.closeManagerReconcileModal(true);

    // 13c. Modify Dũng (slot 3) to simulate discrepancy, then re-import BCCS2 with ccq_1 + NEW ccq_2 (75,000)
    d.vals.dv098[3] = 100000;
    const bccs2 = await sb.parseXlsxToTSV(buildSyntheticBccs2Xlsx({ ccqAmt: 55000, extraCcqAmt: 75000 }));
    sb.document.getElementById("reportPasteArea").value = bccs2;
    await sb.processUploadedReport();

    // Select ONLY slot 3 (partial reconcile)
    const chkSlot3 = sb.document.querySelector('.mgr-reconcile-chk[data-sidx="3"]');
    assert.equal(chkSlot3.dataset.status, "diff");
    chkSlot3.checked = true;
    sb.applyManagerReconcileSelection();

    assert.equal(d.vals.dv098[0], 55000, "Slot 0 must NOT double-count ccq_1");
    assert.equal(d.vals.dv098[3], 200000, "Slot 3 updated");
    assert.equal(d.bccsCcqItems.length, 2, "Partial reconcile must preserve ccq_1 AND merge new ccq_2");
    assert.equal(d.bccsCcqItems[0].status, "applied");
    assert.equal(d.bccsCcqItems[1].status, "pending");
    assert.equal(vm.runInContext("activeBccsCcqDay", sb), 1, "openBccsCcqModal opens for new pending ccq_2");

    // Assign ccq_2 to slot 3
    const sel1 = sb.document.querySelector('.bccs-ccq-staff[data-idx="1"]');
    sel1.value = "3";
    sb.applyBccsCcqSelection();
    assert.equal(d.vals.dv098[3], 275000);
  } finally {
    sb.uiConfirm = origConfirm;
  }
});

test("19. Month-wide Search (buildMonthSearchCorpus, parseSearchAmountToken, doesItemMatchMonthSearch, staff isolation, jump)", async () => {
  const m = resetSandboxDayEnv(sb, { day: 3, month: 12, year: 2026 });
  const d = m.days[3];
  d.vals.erp[1] = 12500000;
  d.calcLog["erp-1"] = [{ time: "10:00", expr: "10tr+2,5tr", result: 12500000 }];
  d.cardItems = [{ id: "c_ms_1", key: "vnpay", staffIdx: 2, amount: 1500000, detail: "03/12/2026 | MP99 | HNI23 | Trang | Nguyễn Thị Lan | FT26999 | VNPay" }];
  d.ckDvReport = {
    total: 500000, count: 1, fileName: "ck.xlsx", uploadedAt: sb.Date.now(),
    items: [{ date: "03/12/2026", counterAcc: "123", ref: "FT26335001", desc: "CK Khách Lan", amount: 500000 }],
    excludedItems: [{ date: "03/12/2026", counterAcc: "", ref: "TT260001", desc: "Quầy", amount: 2500000, reason: "TT" }],
    excludedTotal: 2500000
  };
  d.bccsCcqItems = [{ id: "ccq_ms", label: "CCQ không cấp SIM", amount: 55000, hintStaffIdx: 1, assignedStaffIdx: 1, status: "applied", applied: true }];
  d.nopDay_ERP = 9000000;
  d.note = "Ghi chú mật quản lý";
  d.staffNotes[0] = "Ghi chú riêng Phương";
  d.staffNotes[2] = "Ghi chú riêng Trang";
  d.dayLog = [{ ts: 1000, time: "10:05", who: "QL", msg: "Đã đối soát" }];

  assert.equal(sb.parseSearchAmountToken("500k"), 500000);
  assert.equal(sb.parseSearchAmountToken("1.5tr"), 1500000);
  assert.equal(sb.parseSearchAmountToken("2tr5"), 2500000);

  const mgrCorpus = sb.buildMonthSearchCorpus();
  assert.ok(mgrCorpus.some(it => it.subType === "nop_day"));
  assert.ok(mgrCorpus.some(it => it.subType === "note"));
  assert.ok(mgrCorpus.some(it => it.subType === "staff_note" && it.staffIdx === 2));

  // Accent-insensitive & token search
  sb.openMonthSearchModal("1.5tr nguyen thi lan");
  const res1 = vm.runInContext("monthSearchLastResults", sb);
  assert.equal(res1.length, 1);
  assert.equal(res1[0].subType, "card");

  // Jump switches tab and opens cardDetailModal
  sb.jumpToMonthSearchResult(0);
  await new Promise(r => setTimeout(r, 90));
  assert.equal(vm.runInContext("currentTab", sb), "day-3");
  assert.equal(sb.document.getElementById("cardDetailModal").classList.contains("open"), true);
  sb.closeCardDetailModal();

  // High >=10M preset
  sb.openMonthSearchModal("");
  sb.applyMonthSearchQuickPreset("high10m");
  const highRes = vm.runInContext("monthSearchLastResults", sb);
  assert.equal(highRes.length, 1);
  assert.equal(highRes[0].amount, 12500000);

  // Staff isolation in buildMonthSearchCorpus
  vm.runInContext(`cloudUser = { uid: "u0", email: "phuong@hni23.vn" }; cloudServerRole = "staff"; cloudStaffPinnedSlot = 0; monthSearchCorpusCache = null;`, sb);
  const staffCorpus = sb.buildMonthSearchCorpus();
  assert.equal(staffCorpus.some(it => it.subType === "nop_day"), false);
  assert.equal(staffCorpus.some(it => it.subType === "note"), false);
  assert.equal(staffCorpus.some(it => it.subType === "staff_note" && it.staffIdx === 2), false);
  assert.equal(staffCorpus.some(it => it.subType === "staff_note" && it.staffIdx === 0), true);
});

test("27. BCCS2 edge placeholder pipe headers do not create fake unknown staff or leak to preceding staff", async () => {
  const m = resetSandboxDayEnv(sb, { day: 1, month: 12, year: 2026 });
  const edges = [
    "2200240005 | - - null",
    "2200240005 | - - -",
    "2200240005 | null_HNI_NVBH - null",
    "2200240005 | null",
    "2200240005 |  -  ",
    "2200240005 | (null) - N/A"
  ];
  for (const h of edges) {
    assert.equal(sb.isBccsPipeHeaderStr(h), true, `Expected pipe header: ${h}`);
    assert.equal(sb.extractBccsUserInfo(h), null, `Expected null user info: ${h}`);
    assert.equal(sb.matchStaffIndex(h, m, 1), -1, `Expected -1 staff match: ${h}`);
    assert.equal(sb.extractUnknownStaffInfo(h, [h], -1, m, 1), null, `Expected null unknown info: ${h}`);
  }
  assert.ok(sb.extractBccsUserInfo("2200240005 | ANHNV901_HNI_NVBH_DLXNK - null"), "Valid user with null fullName must still match");

  const lines = [
    "TT\tMã hàng\tMặt hàng\tTiền có VAT",
    "2200240005 | TRANGNV903_HNI_NVBH_DLXNK - Nguyễn Thu Trang\t\t\t50000",
    "CTV/ĐL làm dịch vụ\t\t\t50000",
    ...edges.flatMap((h, i) => [
      `${h}\t\t\t99000`,
      "CTV/ĐL làm dịch vụ\t\t\t99000",
      `1\tDS_DD\tĐổi sim ${i}\t99000`
    ]),
    "TỔNG CỘNG\t\t\t50000"
  ];
  vm.runInContext(`uploadContext = { day: 1, type: "bccs", fileName: "bccs_edge.tsv", fromFile: true };`, sb);
  sb.document.getElementById("reportPasteArea").value = lines.join("\n");
  await sb.processUploadedReport();

  assert.equal(vm.runInContext("pendingImportState", sb), null, "Placeholder headers must not open extraStaffModal");
  assert.equal(m.days[1].vals.dv098[2], 50000, "Trang must remain 50,000 without any leak");
});

test("30. buildMonthSearchCorpus cacheKey isolates Manager vs Staff/Preview/ActAsStaff without cache clear or saveDB", () => {
  const m = resetSandboxDayEnv(sb, { day: 3, month: 12, year: 2026 });
  const d = m.days[3];
  d.vals.erp[0] = 5000000;
  d.vals.erp[1] = 12000000;
  d.cardItems = [
    { id: "c0", key: "vnpay", staffIdx: 0, amount: 1000000, detail: "Own card" },
    { id: "c2", key: "vnpay", staffIdx: 2, amount: 2000000, detail: "Colleague card" }
  ];
  d.ckDvReport = {
    total: 500000, count: 1, fileName: "ck.xlsx", uploadedAt: sb.Date.now(),
    items: [{ date: "03/12/2026", counterAcc: "1", ref: "FT1", desc: "CK secret", amount: 500000 }],
    excludedItems: [], excludedTotal: 0
  };
  d.bccsCcqItems = [
    { id: "ccq0", label: "CCQ Phuong", amount: 50000, hintStaffIdx: 0, assignedStaffIdx: 0, status: "applied", applied: true },
    { id: "ccq1", label: "CCQ Toan", amount: 60000, hintStaffIdx: 1, assignedStaffIdx: 1, status: "applied", applied: true }
  ];
  d.nopDay_ERP = 900000;
  d.note = "Mật khẩu quản lý nội bộ";
  d.staffNotes[0] = "Note của Phương";
  d.staffNotes[1] = "Note bí mật của Toán";
  d.dayLog = [{ ts: 1000, time: "10:00", who: "QL", msg: "Log quản lý" }];

  // Warm cache in Manager mode
  const mgrCorpus = sb.buildMonthSearchCorpus();
  assert.ok(mgrCorpus.some(it => it.subType === "note"));
  assert.ok(mgrCorpus.some(it => it.subType === "ck_dv"));

  // Switch directly to Staff slot 0 WITHOUT clearing cache or calling saveDB
  vm.runInContext(`cloudUser = { uid: "u0", email: "phuong@hni23.vn" }; cloudServerRole = "staff"; cloudStaffPinnedSlot = 0;`, sb);
  const staffCorpus = sb.buildMonthSearchCorpus();
  assert.equal(staffCorpus.some(it => it.subType === "note" || it.subType === "nop_day" || it.subType === "ck_dv" || it.subType === "day_log"), false);
  assert.equal(staffCorpus.some(it => it.staffIdx === 1 || it.staffIdx === 2), false, "Colleague items must be excluded");
  assert.ok(staffCorpus.some(it => it.subType === "val" && it.staffIdx === 0));
  assert.ok(staffCorpus.some(it => it.subType === "card" && it.staffIdx === 0));
  assert.ok(staffCorpus.some(it => it.subType === "staff_note" && it.staffIdx === 0));
  assert.ok(staffCorpus.some(it => it.subType === "bccs_ccq" && it.staffIdx === 0));

  // Verify managerPreviewStaffMode & managerActAsStaffSlot isolation
  vm.runInContext(`cloudUser = { uid: "m1", email: "ql@hni23.vn" }; cloudServerRole = "manager"; cloudStaffPinnedSlot = null; managerPreviewStaffMode = true; staffSelfEditCtx.erpCode = "842100";`, sb);
  const previewCorpus = sb.buildMonthSearchCorpus();
  assert.equal(previewCorpus.some(it => it.staffIdx === 1 || it.staffIdx === 2 || it.subType === "note" || it.subType === "ck_dv" || it.subType === "day_log"), false);

  vm.runInContext(`managerPreviewStaffMode = false; staffSelfEditCtx.erpCode = ""; managerActAsStaffSlot = 0;`, sb);
  const actAsCorpus = sb.buildMonthSearchCorpus();
  assert.equal(actAsCorpus.some(it => it.staffIdx === 1 || it.staffIdx === 2 || it.subType === "note" || it.subType === "ck_dv" || it.subType === "day_log"), false);
});

test("32. CCQ 1-to-1 matching: duplicate-sig legacy items reconcile cleanly AND partial/0-row uploads append 2nd identical CCQ row", async () => {
  const m = resetSandboxDayEnv(sb, { day: 1, month: 12, year: 2026 });
  const d = m.days[1];
  // 32a. Two identical-sig legacy CCQ items applied to slot 0 and slot 4
  d.vals.dv098[0] = 55000;
  d.vals.dv098[4] = 220000; // 165,000 + 55,000
  d.bccsCcqItems = [
    { id: "leg_ccq_1", label: "Chuyển chủ quyền không cấp SIM", amount: 55000, hintStaffIdx: 3, assignedStaffIdx: 0, status: "applied", applied: true },
    { id: "leg_ccq_2", label: "Chuyển chủ quyền không cấp SIM", amount: 55000, hintStaffIdx: 3, assignedStaffIdx: 4, status: "applied", applied: true }
  ];

  const bccsTwoIdentical = [
    "TT\tMã hàng\tMặt hàng\tTiền có VAT",
    "2200240005 | ANHNV901_HNI_NVBH_DLXNK - Nguyễn Đức Anh\t\t\t165000",
    "CTV/ĐL làm dịch vụ\t\t\t165000",
    "2200240005 | DUNGCV6_HNI_NVBH_DLXNK - Chu Việt Dũng\t\t\t200000",
    "CTV/ĐL làm dịch vụ\t\t\t200000",
    "Chuyển chủ quyền không cấp SIM\t\t\t55000",
    "Chuyển chủ quyền không cấp SIM\t\t\t55000",
    "TỔNG CỘNG\t\t\t475000"
  ].join("\n");

  vm.runInContext(`uploadContext = { day: 1, type: "bccs", fileName: "bccs_ccq_dup.tsv", fromFile: true };`, sb);
  sb.document.getElementById("reportPasteArea").value = bccsTwoIdentical;
  await sb.processUploadedReport();

  assert.ok(vm.runInContext("pendingManagerReconcileState !== null", sb));
  assert.equal(sb.document.querySelector('.mgr-reconcile-chk[data-sidx="0"]').dataset.status, "ok");
  assert.equal(sb.document.querySelector('.mgr-reconcile-chk[data-sidx="4"]').dataset.status, "ok");

  // Apply only slot 3 (partial reconcile) -> must preserve both applied items
  const chk3 = sb.document.querySelector('.mgr-reconcile-chk[data-sidx="3"]');
  chk3.checked = true;
  sb.applyManagerReconcileSelection();
  assert.equal(d.bccsCcqItems.length, 2);
  assert.equal(d.bccsCcqItems[0].assignedStaffIdx, 0);
  assert.equal(d.bccsCcqItems[1].assignedStaffIdx, 4);

  // 32b. Partial <9-slot reconcile when d.bccsCcqItems has 1 row and incoming file adds a 2nd identical-sig row
  const m2 = resetSandboxDayEnv(sb, { day: 2, month: 12, year: 2026 });
  const d2 = m2.days[2];
  d2.vals.dv098[3] = 100000;
  d2.vals.dv098[4] = 165000;
  const ccq1Id = "ccq_" + sb.sha256Hex(`55000|3|chuyen chu quyen khong cap sim`).slice(0, 14);
  d2.bccsCcqItems = [
    { id: ccq1Id, label: "Chuyển chủ quyền không cấp SIM", amount: 55000, hintStaffIdx: 3, assignedStaffIdx: -1, status: "pending", applied: false }
  ];
  vm.runInContext(`uploadContext = { day: 2, type: "bccs", fileName: "bccs_ccq_add2.tsv", fromFile: true };`, sb);
  sb.document.getElementById("reportPasteArea").value = bccsTwoIdentical;
  await sb.processUploadedReport();
  const chk3b = sb.document.querySelector('.mgr-reconcile-chk[data-sidx="3"]');
  chk3b.checked = true;
  sb.applyManagerReconcileSelection();
  assert.equal(d2.bccsCcqItems.length, 2, "2nd identical-sig CCQ row must be appended during partial reconcile");
  assert.notEqual(d2.bccsCcqItems[0].id, d2.bccsCcqItems[1].id);
  sb.closeBccsCcqModal();

  // 32c. Staff 0-row BCCS2 upload appends 2nd identical-sig CCQ row
  const { td, tm, ty } = getVnToday(sb);
  const m3 = resetSandboxDayEnv(sb, { day: td, month: tm, year: ty });
  m3.days[td].bccsCcqItems = [
    { id: ccq1Id, label: "Chuyển chủ quyền không cấp SIM", amount: 55000, hintStaffIdx: 3, assignedStaffIdx: -1, status: "pending", applied: false }
  ];
  vm.runInContext(`cloudUser = { uid: "u0", email: "phuong@hni23.vn" }; cloudServerRole = "staff"; cloudStaffPinnedSlot = 0;`, sb);
  vm.runInContext(`uploadContext = { day: ${td}, type: "bccs", fileName: "bccs_ccq_staff0.tsv", fromFile: true };`, sb);
  sb.document.getElementById("reportPasteArea").value = bccsTwoIdentical;
  await sb.processUploadedReport();
  assert.equal(m3.days[td].bccsCcqItems.length, 2, "2nd identical-sig CCQ row must be appended in Staff 0-row upload");
});

test("33. matchStaffIndex: exact BCCS2 account/full-name isolation prevents substring misattribution", async () => {
  const m = resetSandboxDayEnv(sb, { day: 1, month: 12, year: 2026 });

  // All 5 adversarial substring pipe headers must return -1 (must NOT false-match slot 0 Phương or others)
  const shouldNotMatch = [
    "2200240005 | X_HNI_NVBH - null",
    "2200240005 | HNI_NVBH - null",
    "2200240005 | DLXNK_TEMP - Trần Văn Mới",
    "2200240005 | AN_HNI_NVBH - Nguyễn Văn An",
    "2200240005 | null - Anh"
  ];
  for (const hdr of shouldNotMatch) {
    assert.equal(sb.matchStaffIndex(hdr, m, 1), -1, `Expected -1 for adversarial BCCS header: ${hdr}`);
  }

  // Exact BCCS username & >=2-word exact fullName still match accurately
  assert.equal(sb.matchStaffIndex("2200240005 | ANHNV901 - null", m, 1), 4, "Exact uShort ANHNV901 must match Đức Anh");
  assert.equal(sb.matchStaffIndex("2200240005 | PHUONGNV02 - null", m, 1), 0, "Exact uShort PHUONGNV02 must match Phương");
  assert.equal(sb.matchStaffIndex("2200240005 | PHUONG_NEW - Đinh Thanh Phương", m, 1), 0, "Exact >=2-word fullName must match Phương");

  // Plain BCCS token in staff.bccs matches incoming pipe header uShort
  m.staff[1].bccs = "TOANLN4";
  vm.runInContext("matchStaffPrepCache.clear()", sb);
  assert.equal(sb.matchStaffIndex("2200240005 | TOANLN4_HNI - null", m, 1), 1);

  // Unique single-word "null - Anh" matches ONLY when uniquely matching e.nameNoAcc and !bShort && !bFull
  m.staff[5].name = "Anh";
  vm.runInContext("matchStaffPrepCache.clear()", sb);
  assert.equal(sb.matchStaffIndex("2200240005 | null - Anh", m, 1), 5);
  m.staff[6].name = "Anh"; // duplicate -> ambiguous -> -1
  vm.runInContext("matchStaffPrepCache.clear()", sb);
  assert.equal(sb.matchStaffIndex("2200240005 | null - Anh", m, 1), -1);

  // End-to-end BCCS2 import: Phương (100k) + DLXNK_TEMP (500k) + null - Anh (300k) must prompt 2 unknowns and NOT set Phương to 900k
  const m2 = resetSandboxDayEnv(sb, { day: 1, month: 12, year: 2026 });
  const bccsLines = [
    "TT\tMã hàng\tMặt hàng\tTiền có VAT",
    "2200240005 | PHUONGNV02_HNI_NVBH_DLXNK - Đinh Thanh Phương\t\t\t100000",
    "CTV/ĐL làm dịch vụ\t\t\t100000",
    "2200240005 | DLXNK_TEMP - Trần Văn Mới\t\t\t500000",
    "CTV/ĐL làm dịch vụ\t\t\t500000",
    "2200240005 | null - Anh\t\t\t300000",
    "CTV/ĐL làm dịch vụ\t\t\t300000",
    "TỔNG CỘNG\t\t\t900000"
  ].join("\n");
  vm.runInContext(`uploadContext = { day: 1, type: "bccs", fileName: "bccs_iso.tsv", fromFile: true };`, sb);
  sb.document.getElementById("reportPasteArea").value = bccsLines;
  await sb.processUploadedReport();
  const pend = vm.runInContext("pendingImportState", sb);
  assert.ok(pend && pend.unknownList.length === 2, "Unknown BCCS headers must be routed to extraStaffModal");
  assert.equal(pend.knownSums.dv098[0], 100000, "Phương must stay 100,000 without absorbing unknown staff revenue");
  assert.equal(m2.days[1].vals.dv098[0], 0);
  sb.cancelExtraStaffModal && sb.cancelExtraStaffModal();
});

test("39. matchStaffIndex & extractBccsUserInfo: ERP/Card Vòng 3 anti-theft, Vòng 2 priority split, accented/longest ranking, dayNum>=1 fullName, erpHashes underscore, A_ user", async () => {
  // 39a. End-to-end ERP Vòng 3 anti-theft (headered AND headerless)
  const m = resetSandboxDayEnv(sb, { day: 1, month: 12, year: 2026 });
  m.staff[5] = { name: "An", fullName: "Nguyễn Văn An", erpCode: "841001", erpHashes: sb.buildStaffErpHashes("841001"), bccs: "" };
  vm.runInContext("matchStaffPrepCache.clear()", sb);

  const erpHeadered = [
    "STT\tMÃ NHÂN VIÊN\tHỌ TÊN NHÂN VIÊN\tDOANH SỐ BÁN",
    "1\t842100\tĐinh Thanh Phương\t1000000",
    "2\t999999\tNguyễn Văn Phương\t7000000",
    "3\t848888\tHoàng Văn An\t500000",
    "4\t849999\tPhạm Thị Trang\t300000",
    "TỔNG CỘNG\t\t\t8800000"
  ].join("\n");
  vm.runInContext(`uploadContext = { day: 1, type: "erp", fileName: "erp_antitheft.tsv", fromFile: true };`, sb);
  sb.document.getElementById("reportPasteArea").value = erpHeadered;
  await sb.processUploadedReport();
  const erpPend = vm.runInContext("pendingImportState", sb);
  assert.ok(erpPend && erpPend.unknownList.length === 3, "Colleagues sharing given names with unknown ERP codes must NOT be stolen");
  assert.equal(erpPend.knownSums.erp[0], 1000000);
  assert.equal(erpPend.knownSums.erp[2], 0);
  assert.equal(erpPend.knownSums.erp[5], 0);
  sb.cancelExtraStaffModal && sb.cancelExtraStaffModal();

  // Headerless ERP fallback (.join("\t") preserves column separation)
  const erpHeaderless = [
    "1\t842100\tĐinh Thanh Phương\t1000000",
    "2\t999999\tNguyễn Văn Phương\t7000000"
  ].join("\n");
  vm.runInContext(`uploadContext = { day: 1, type: "erp", fileName: "erp_nohdr.tsv", fromFile: true };`, sb);
  sb.document.getElementById("reportPasteArea").value = erpHeaderless;
  await sb.processUploadedReport();
  const erpPend2 = vm.runInContext("pendingImportState", sb);
  assert.ok(erpPend2 && erpPend2.unknownList.length === 1 && erpPend2.unknownList[0].erpCode === "999999");
  assert.equal(erpPend2.knownSums.erp[0], 1000000);
  sb.cancelExtraStaffModal && sb.cancelExtraStaffModal();

  // 39b. End-to-end Card Vòng 3 anti-theft + generic Card layout without THU NGÂN
  const cardTsv = [
    "NGÀY\tMÃ PHIẾU\tSIÊU THỊ\tTHU NGÂN\tKHÁCH HÀNG\tHĐ CÀ THẺ\tLOẠI THẺ\tTIỀN THU\tTIỀN CHI",
    "01/12/2026\tMP1\t330135\t842100-Đinh Thanh Phương\tKH1\tFT1\tVNPay\t200000\t0",
    "01/12/2026\tMP2\t330135\t999999 - Nguyễn Văn Phương\tKH2\tFT2\tPayoo\t500000\t0",
    "01/12/2026\tMP3\t330135\tTrần Quốc Dũng\tKH3\tFT3\tPayoo\t400000\t0",
    "01/12/2026\tMP4\t330135\t849999-Trần Quốc An\tKH4\tFT4\tPayoo\t300000\t0",
    "01/12/2026\tMP5\t330135\tTrần Quốc An\tKH5\tFT5\tPayoo\t150000\t0"
  ].join("\n");
  vm.runInContext(`uploadContext = { day: 1, type: "card", fileName: "card_antitheft.tsv", fromFile: true };`, sb);
  sb.document.getElementById("reportPasteArea").value = cardTsv;
  await sb.processUploadedReport();
  const cardPend = vm.runInContext("pendingImportState", sb);
  assert.ok(cardPend && cardPend.unknownList.length === 4, "All 4 unknown Card cashiers must go to extraStaffModal");
  assert.equal(cardPend.knownSums.vnpay[0], 200000);
  assert.equal(cardPend.knownSums.payoo[3], 0);
  assert.equal(cardPend.knownSums.payoo[5], 0);
  sb.cancelExtraStaffModal && sb.cancelExtraStaffModal();

  const mGen = resetSandboxDayEnv(sb, { day: 2, month: 12, year: 2026 });
  const genericCard = [
    "NGÀY\tMÃ PHIẾU\tSIÊU THỊ\tNV\tKHÁCH HÀNG\tHĐ CÀ THẺ\tLOẠI THẺ\tTIỀN THU",
    "02/12/2026\tMP1\t330135-HNI23\tToán\tChị Lan\tFT1\tPayoo\t500000"
  ].join("\n");
  vm.runInContext(`uploadContext = { day: 2, type: "card", fileName: "card_gen2.tsv", fromFile: true };`, sb);
  sb.document.getElementById("reportPasteArea").value = genericCard;
  await sb.processUploadedReport();
  assert.equal(mGen.days[2].vals.payoo[1], 500000, "500000/330135/Chị Lan must NOT trigger false contradiction in generic Card");

  // 39c. Explicit ERP code vs unconfigured ERP slot + 5-digit / NV_ unknown extractor
  assert.equal(sb.matchStaffIndex("849999 - An", m, 1), -1, "Configured ERP code slot rejects conflicting 849999");
  m.staff[5] = { name: "An", fullName: "", erpCode: "", erpHashes: [], bccs: "" };
  vm.runInContext("matchStaffPrepCache.clear()", sb);
  assert.equal(sb.matchStaffIndex("849999 - An", m, 1), 5, "Unconfigured ERP slot still matches name-only input");

  const unk5 = sb.extractUnknownStaffInfo("12345 - Nguyễn Văn Mới", ["12345 - Nguyễn Văn Mới"], -1, m, 1, { codeColIdx: 0, nameColIdx: 0 });
  assert.equal(unk5.erpCode, "12345");
  assert.equal(unk5.fullName, "Nguyễn Văn Mới");
  const unkNv = sb.extractUnknownStaffInfo("NV849999 - Trần Văn Mới", ["NV849999 - Trần Văn Mới", "100000"], 1, m, 1);
  assert.equal(unkNv.erpCode, "849999");
  assert.equal(unkNv.fullName, "Trần Văn Mới");

  // 39d. Vòng 2 priority split & middle-name anti-hijack
  const mV2 = resetSandboxDayEnv(sb, { day: 1, month: 12, year: 2026 });
  mV2.staff[0] = { name: "Anh", fullName: "Lê Thị Ánh", erpCode: "", erpHashes: [], bccs: "2200240005 | ANH_HNI_NVBH - Lê Thị Ánh" };
  mV2.staff[4] = { name: "Đức Anh", fullName: "Nguyễn Đức Anh", erpCode: "", erpHashes: [], bccs: "2200240005 | ANHND2_HNI_NVBH - Nguyễn Đức Anh" };
  mV2.staff[6] = { name: "Vân", fullName: "Phạm Thị Vân", erpCode: "841001", erpHashes: sb.buildStaffErpHashes("841001"), bccs: "2200240005 | VAN_HNI_NVBH - Phạm Thị Vân" };
  vm.runInContext("matchStaffPrepCache.clear()", sb);
  assert.equal(sb.matchStaffIndex("Nguyễn Đức Anh", mV2, 1), 4);
  assert.equal(sb.matchStaffIndex("Đức Anh", mV2, 1), 4);
  assert.equal(sb.matchStaffIndex("Anh", mV2, 1), 0);
  assert.equal(sb.matchStaffIndex("ANH_HNI_NVBH", mV2, 1), 0);
  assert.equal(sb.matchStaffIndex("849999 - Nguyễn Văn An", mV2, 1), -1);
  assert.equal(sb.matchStaffIndex("Nguyễn Văn Bình", mV2, 1), -1);
  assert.equal(sb.matchStaffIndex("Nguyen Van Binh", mV2, 1), -1);
  assert.equal(sb.matchStaffIndex("Văn", mV2, 1), -1);
  assert.equal(sb.matchStaffIndex("VAN", mV2, 1), 6);

  mV2.staff[0] = { name: "Ánh", fullName: "Lê Thị Ánh", erpCode: "", erpHashes: [], bccs: "2200240005 | ANH_HNI_NVBH - Lê Thị Ánh" };
  mV2.staff[1] = { name: "Anh", fullName: "", erpCode: "", erpHashes: [], bccs: "" };
  vm.runInContext("matchStaffPrepCache.clear()", sb);
  assert.equal(sb.matchStaffIndex("Anh", mV2, 1), 1, "Pure-letter uShort 'anh' must NOT hijack Slot 1 exact display name 'Anh'");

  // 39e. Accented, longest-name, role-prefix accent isolation, and tie ambiguity
  const mRank = resetSandboxDayEnv(sb, { day: 1, month: 12, year: 2026, useRealStaff: false });
  for (let i = 0; i < 9; i++) mRank.staff[i] = { name: `NV ${i + 1}`, fullName: "", erpCode: "", erpHashes: [], bccs: "" };
  mRank.staff[0] = { name: "An", fullName: "", erpCode: "", erpHashes: [], bccs: "" };
  mRank.staff[1] = { name: "Đức An", fullName: "", erpCode: "", erpHashes: [], bccs: "" };
  mRank.staff[2] = { name: "Ánh", fullName: "", erpCode: "", erpHashes: [], bccs: "" };
  mRank.staff[3] = { name: "Anh", fullName: "", erpCode: "", erpHashes: [], bccs: "" };
  mRank.staff[4] = { name: "Dũng", fullName: "Chu Việt Dũng", erpCode: "", erpHashes: [], bccs: "" };
  vm.runInContext("matchStaffPrepCache.clear()", sb);
  assert.equal(sb.matchStaffIndex("Nguyễn Đức An", mRank, 1), 1);
  assert.equal(sb.matchStaffIndex("Nguyen Duc An", mRank, 1), 1);
  assert.equal(sb.matchStaffIndex("2200240005 | TEMP - Nguyễn Đức An", mRank, 1), 1);
  assert.equal(sb.matchStaffIndex("2200240005 | TEMP - Nguyen Duc An", mRank, 1), 1);
  assert.equal(sb.matchStaffIndex("Nguyễn Văn Anh", mRank, 1), 3);
  assert.equal(sb.matchStaffIndex("2200240005 | TEMP - Nguyễn Văn Anh", mRank, 1), 3);
  assert.equal(sb.matchStaffIndex("Anh", mRank, 1), 3);
  assert.equal(sb.matchStaffIndex("Nguyễn Văn Ánh", mRank, 1), 2);
  assert.equal(sb.matchStaffIndex("Ánh", mRank, 1), 2);
  assert.equal(sb.matchStaffIndex("Thu ngân: Chu Viet Dung", mRank, 1), 4, "Role prefix accents must not block unaccented full name");

  // Tie ambiguity -> -1
  mRank.staff[5] = { name: "Nguyễn Thị Ánh", fullName: "Nguyễn Thị Ánh", erpCode: "", erpHashes: [], bccs: "" };
  mRank.staff[6] = { name: "Nguyễn Thị Anh", fullName: "Nguyễn Thị Anh", erpCode: "", erpHashes: [], bccs: "" };
  mRank.staff[7] = { name: "Anh", fullName: "", erpCode: "", erpHashes: [], bccs: "" };
  vm.runInContext("matchStaffPrepCache.clear()", sb);
  assert.equal(sb.matchStaffIndex("Nguyen Thi Anh", mRank, 1), -1);
  assert.equal(sb.matchStaffIndex("Anh", mRank, 1), -1);

  // 39f. dayNum=1 fullName preservation (real + mocked blank getEffectiveStaffForDay), dayStaffOverrides isolation, NV_842100, A_HNI_NVBH, N/A
  const mDay = resetSandboxDayEnv(sb, { day: 1, month: 12, year: 2026 });
  mDay.staff[5] = { name: "An", fullName: "Nguyễn Văn An", erpCode: "841001", erpHashes: sb.buildStaffErpHashes("841001"), bccs: "" };
  vm.runInContext("matchStaffPrepCache.clear()", sb);
  assert.equal(sb.matchStaffIndex("2200240005 | TEMP - Trần Văn An", mDay, 1), -1);

  const origGetEff = sb.getEffectiveStaffForDay;
  try {
    vm.runInContext(`getEffectiveStaffForDay = (mObj, dNum, idx) => { const b = mObj.staff[idx] || {}; return { name: b.name || "", fullName: "", erpCode: b.erpCode || "", erpHashes: b.erpHashes || [], bccs: b.bccs || "", isDayTemp: false }; }; matchStaffPrepCache.clear();`, sb);
    assert.equal(sb.matchStaffIndex("2200240005 | TEMP - Trần Văn An", mDay, 1), -1, "Defensive fallback must preserve base.fullName when !isDayTemp");
  } finally {
    sb.getEffectiveStaffForDay = origGetEff;
    vm.runInContext("matchStaffPrepCache.clear()", sb);
  }
  mDay.days[1].dayStaffOverrides["5"] = { name: "Bình", fullName: "", erpCode: "998866" };
  vm.runInContext("matchStaffPrepCache.clear()", sb);
  assert.equal(sb.matchStaffIndex("Trần Văn Bình", mDay, 1), 5, "Explicit dayStaffOverrides must NOT inherit base.fullName");

  mDay.staff[0].erpCode = "";
  vm.runInContext("matchStaffPrepCache.clear()", sb);
  assert.equal(sb.matchStaffIndex("NV_842100", mDay, 1), 0);
  assert.equal(sb.matchStaffIndex("NV842100", mDay, 1), 0);

  const aInfo = sb.extractBccsUserInfo("2200240005 | A_HNI_NVBH - Nguyễn Văn A");
  assert.deepEqual({ userFull: aInfo.userFull, userShort: aInfo.userShort, fullName: aInfo.fullName }, { userFull: "A_HNI_NVBH", userShort: "A", fullName: "Nguyễn Văn A" });
  mDay.staff[7] = { name: "A", fullName: "Nguyễn Văn A", erpCode: "", erpHashes: [], bccs: "2200240005 | A_HNI_NVBH - Nguyễn Văn A" };
  vm.runInContext("matchStaffPrepCache.clear()", sb);
  assert.equal(sb.matchStaffIndex("2200240005 | A_HNI_NVBH - null", mDay, 1), 7);
  assert.equal(sb.matchStaffIndex("2200240005 | A_OTHER - Trần Văn A", mDay, 1), -1);
  ["N/A", "na", "n-a", "n.a", "null", "undefined", "none"].forEach(tok => assert.equal(sb.isPlaceholderBccsToken(tok), true));
  ["a", "n"].forEach(tok => assert.equal(sb.isPlaceholderBccsToken(tok), false));
});

test("44. Staff matching & call-site isolation: Pass 2a guard/suffix, headerless Card/ERP, NV/TÊN KH, BCCS2 fnHits/uShort, hyphen/6-word/role/1-letter", async () => {
  // 44a. Pass 2a contradiction guard, 2-word fullName suffix shadow, and 1-word fullName tie deferral
  const m = resetSandboxDayEnv(sb, { day: 1, month: 12, year: 2026 });
  m.staff[5] = { name: "An", fullName: "Nguyễn Văn An", erpCode: "841001", erpHashes: sb.buildStaffErpHashes("841001"), bccs: "" };
  vm.runInContext("matchStaffPrepCache.clear()", sb);
  assert.equal(sb.matchStaffIndex("999999 - Nguyễn Văn An", m, 1), -1);

  const erpTsv = [
    "STT\tMÃ NHÂN VIÊN\tHỌ TÊN NHÂN VIÊN\tDOANH SỐ BÁN",
    "1\t842100\tĐinh Thanh Phương\t1000000",
    "2\t999999\tĐinh Thanh Phương\t7000000"
  ].join("\n");
  vm.runInContext(`uploadContext = { day: 1, type: "erp", fileName: "erp_pass2a.tsv", fromFile: true };`, sb);
  sb.document.getElementById("reportPasteArea").value = erpTsv;
  await sb.processUploadedReport();
  const pendErp = vm.runInContext("pendingImportState", sb);
  assert.ok(pendErp && pendErp.unknownList.length === 1 && pendErp.unknownList[0].erpCode === "999999");
  assert.equal(pendErp.knownSums.erp[0], 1000000);
  sb.cancelExtraStaffModal && sb.cancelExtraStaffModal();

  const cardTsv = [
    "NGÀY\tMÃ PHIẾU\tSIÊU THỊ\tTHU NGÂN\tKHÁCH HÀNG\tHĐ CÀ THẺ\tLOẠI THẺ\tTIỀN THU\tTIỀN CHI",
    "01/12/2026\tMP1\t330135\t842100-Đinh Thanh Phương\tKH1\tFT1\tVNPay\t100000\t0",
    "01/12/2026\tMP2\t330135\t999999-Đinh Thanh Phương\tKH2\tFT2\tVNPay\t500000\t0"
  ].join("\n");
  vm.runInContext(`uploadContext = { day: 1, type: "card", fileName: "card_pass2a.tsv", fromFile: true };`, sb);
  sb.document.getElementById("reportPasteArea").value = cardTsv;
  await sb.processUploadedReport();
  const pendCard = vm.runInContext("pendingImportState", sb);
  assert.ok(pendCard && pendCard.unknownList.length === 1 && pendCard.unknownList[0].erpCode === "999999");
  assert.equal(pendCard.knownSums.vnpay[0], 100000);
  sb.cancelExtraStaffModal && sb.cancelExtraStaffModal();

  const mSuf = resetSandboxDayEnv(sb, { day: 1, month: 12, year: 2026, useRealStaff: false });
  mSuf.staff[0] = { name: "Văn An", fullName: "Văn An", erpCode: "841001", erpHashes: sb.buildStaffErpHashes("841001"), bccs: "" };
  mSuf.staff[1] = { name: "Trần Văn An", fullName: "", erpCode: "841002", erpHashes: sb.buildStaffErpHashes("841002"), bccs: "" };
  vm.runInContext("matchStaffPrepCache.clear()", sb);
  assert.equal(sb.matchStaffIndex("Trần Văn An", mSuf, 1), 1);
  assert.equal(sb.matchStaffIndex("Phòng 1 Trần Văn An", mSuf, 1), 1);
  assert.equal(sb.matchStaffIndex("999999 - Trần Văn An", mSuf, 1), -1);
  assert.equal(sb.matchStaffIndex("Văn An", mSuf, 1), 0);

  mSuf.staff[1] = { name: "NV 2", fullName: "", erpCode: "", erpHashes: [], bccs: "" };
  vm.runInContext("matchStaffPrepCache.clear()", sb);
  assert.equal(sb.matchStaffIndex("Trần Văn An", mSuf, 1), -1, "2-word fullName 'Văn An' must not match contradicting 'Trần Văn An'");

  mSuf.staff[2] = { name: "Văn An", fullName: "Văn An", erpCode: "841003", erpHashes: sb.buildStaffErpHashes("841003"), bccs: "" };
  vm.runInContext("matchStaffPrepCache.clear()", sb);
  assert.equal(sb.matchStaffIndex("Văn An", mSuf, 1), -1, "Duplicate 2-word fullName tie returns -1");

  const m1w = resetSandboxDayEnv(sb, { day: 1, month: 12, year: 2026, useRealStaff: false });
  m1w.staff[0] = { name: "An", fullName: "An", erpCode: "", erpHashes: [], bccs: "" };
  m1w.staff[1] = { name: "An", fullName: "", erpCode: "", erpHashes: [], bccs: "" };
  vm.runInContext("matchStaffPrepCache.clear()", sb);
  assert.equal(sb.matchStaffIndex("An", m1w, 1), -1, "1-word fullName tie defers cleanly to Vòng 3");

  // 44b. Headerless Card (9-col, 7-col w/ store, 8-col w/o store), headered Card NV/MÃ NV/TÊN KH, and headerless ERP
  const mHL = resetSandboxDayEnv(sb, { day: 1, month: 12, year: 2026 });
  const cardHL9 = "01/12/2026\tMP1\t330135\tPhương\tKhách lẻ\tFT263355\tVNPay\t500000\t0";
  vm.runInContext(`uploadContext = { day: 1, type: "card", fileName: "card_hl9.tsv", fromFile: true };`, sb);
  sb.document.getElementById("reportPasteArea").value = cardHL9;
  await sb.processUploadedReport();
  assert.equal(vm.runInContext("pendingImportState", sb), null);
  assert.equal(mHL.days[1].vals.vnpay[0], 500000);

  const mHLUnk = resetSandboxDayEnv(sb, { day: 2, month: 12, year: 2026 });
  const cardHLUnk = "02/12/2026\tMP2\t330135\tTrần Mới\tLê Ngọc Toán\tFT263356\tVNPay\t600000\t0";
  vm.runInContext(`uploadContext = { day: 2, type: "card", fileName: "card_hl_unk.tsv", fromFile: true };`, sb);
  sb.document.getElementById("reportPasteArea").value = cardHLUnk;
  await sb.processUploadedReport();
  const pendHL = vm.runInContext("pendingImportState", sb);
  assert.ok(pendHL && pendHL.unknownList.length === 1 && pendHL.unknownList[0].key === "name:tran moi");
  assert.equal(pendHL.knownSums.vnpay[1], 0, "Customer Lê Ngọc Toán must NOT absorb unknown cashier Trần Mới");
  sb.cancelExtraStaffModal && sb.cancelExtraStaffModal();

  const mHL7 = resetSandboxDayEnv(sb, { day: 3, month: 12, year: 2026 });
  vm.runInContext(`uploadContext = { day: 3, type: "card", fileName: "card_hl7.tsv", fromFile: true };`, sb);
  sb.document.getElementById("reportPasteArea").value = "03/12/2026\tMP3\t330135\tPhương\tFT263357\tVNPay\t400000";
  await sb.processUploadedReport();
  assert.equal(mHL7.days[3].vals.vnpay[0], 400000);

  const mHL8 = resetSandboxDayEnv(sb, { day: 4, month: 12, year: 2026 });
  vm.runInContext(`uploadContext = { day: 4, type: "card", fileName: "card_hl8.tsv", fromFile: true };`, sb);
  sb.document.getElementById("reportPasteArea").value = "04/12/2026\tMP4\tPhương\tLê Ngọc Toán\tFT263358\tVNPay\t300000\t0";
  await sb.processUploadedReport();
  assert.equal(mHL8.days[4].vals.vnpay[0], 300000);
  assert.equal(mHL8.days[4].vals.vnpay[1], 0);

  const mHdrAlias = resetSandboxDayEnv(sb, { day: 5, month: 12, year: 2026 });
  const cardHdrAlias = [
    "NGÀY\tMÃ PHIẾU\tSIÊU THỊ\tNV\tTÊN KH\tHĐ CÀ THẺ\tLOẠI THẺ\tTIỀN THU",
    "05/12/2026\tMP5\t330135\tToán\tAnh Tuấn\tFT5\tPayoo\t500000"
  ].join("\n");
  vm.runInContext(`uploadContext = { day: 5, type: "card", fileName: "card_alias.tsv", fromFile: true };`, sb);
  sb.document.getElementById("reportPasteArea").value = cardHdrAlias;
  await sb.processUploadedReport();
  assert.equal(mHdrAlias.days[5].vals.payoo[1], 500000);

  const cardMaNv = [
    "NGÀY\tMÃ PHIẾU\tSIÊU THỊ\tMÃ NV\tNV\tTÊN KH\tHĐ CÀ THẺ\tLOẠI THẺ\tTIỀN THU",
    "05/12/2026\tMP6\t330135\t999999\tĐinh Thanh Phương\tAnh Tuấn\tFT6\tPayoo\t500000"
  ].join("\n");
  vm.runInContext(`uploadContext = { day: 5, type: "card", fileName: "card_manv.tsv", fromFile: true };`, sb);
  sb.document.getElementById("reportPasteArea").value = cardMaNv;
  await sb.processUploadedReport();
  const pendMaNv = vm.runInContext("pendingImportState", sb);
  assert.ok(pendMaNv && pendMaNv.unknownList.length === 1 && pendMaNv.unknownList[0].erpCode === "999999");
  assert.equal(pendMaNv.knownSums.payoo[0], 0);
  sb.cancelExtraStaffModal && sb.cancelExtraStaffModal();

  const mErpHL = resetSandboxDayEnv(sb, { day: 6, month: 12, year: 2026 });
  vm.runInContext(`uploadContext = { day: 6, type: "erp", fileName: "erp_hl1.tsv", fromFile: true };`, sb);
  sb.document.getElementById("reportPasteArea").value = "1\tPhương\t250000\t1000000";
  await sb.processUploadedReport();
  assert.equal(mErpHL.days[6].vals.erp[0], 1000000);

  vm.runInContext(`uploadContext = { day: 6, type: "erp", fileName: "erp_hl2.tsv", fromFile: true };`, sb);
  sb.document.getElementById("reportPasteArea").value = "1\t999999\tĐinh Thanh Phương\t250000\t1000000";
  await sb.processUploadedReport();
  const pendErpHL = vm.runInContext("pendingImportState", sb);
  assert.ok(pendErpHL && pendErpHL.unknownList.length === 1 && pendErpHL.unknownList[0].erpCode === "999999");
  assert.equal(pendErpHL.knownSums.erp[0], 0);
  sb.cancelExtraStaffModal && sb.cancelExtraStaffModal();

  // 44c. BCCS2 pipe-header fnHits erpCode guard, uShort === bFull 1-word/multi-word contradiction, and ANH_OTHER
  const mBccs = resetSandboxDayEnv(sb, { day: 1, month: 12, year: 2026 });
  assert.equal(sb.matchStaffIndex("2200240005 | 999999_HNI - Đinh Thanh Phương", mBccs, 1), -1);
  mBccs.staff[0] = { name: "An", fullName: "Nguyễn Văn An", erpCode: "841001", erpHashes: sb.buildStaffErpHashes("841001"), bccs: "2200240005 | AN_HNI_NVBH - Nguyễn Văn An" };
  vm.runInContext("matchStaffPrepCache.clear()", sb);
  assert.equal(sb.matchStaffIndex("2200240005 | AN - Trần Văn An", mBccs, 1), -1);
  assert.equal(sb.matchStaffIndex("2200240005 | AN - Bình", mBccs, 1), -1);
  assert.equal(sb.matchStaffIndex("2200240005 | AN - null", mBccs, 1), 0);

  mBccs.staff[0] = { name: "Ánh", fullName: "Lê Thị Ánh", erpCode: "", erpHashes: [], bccs: "2200240005 | ANH_HNI_NVBH - Lê Thị Ánh" };
  mBccs.staff[4] = { name: "Đức Anh", fullName: "Nguyễn Đức Anh", erpCode: "", erpHashes: [], bccs: "2200240005 | ANHND2_HNI_NVBH - Nguyễn Đức Anh" };
  vm.runInContext("matchStaffPrepCache.clear()", sb);
  assert.equal(sb.matchStaffIndex("2200240005 | ANH_OTHER - Nguyễn Đức Anh", mBccs, 1), 4);

  // 44d. Hyphenated segments, 6-word personal names, role prefixes, and 1-letter unknown extraction
  const mEdge = resetSandboxDayEnv(sb, { day: 1, month: 12, year: 2026, useRealStaff: false });
  mEdge.staff[0] = { name: "An", fullName: "Lê Thị An", erpCode: "", erpHashes: [], bccs: "" };
  mEdge.staff[1] = { name: "Ngọc", fullName: "Phạm Thị Ngọc", erpCode: "", erpHashes: [], bccs: "" };
  mEdge.staff[2] = { name: "Anh", fullName: "Lê Thị Anh", erpCode: "", erpHashes: [], bccs: "" };
  vm.runInContext("matchStaffPrepCache.clear()", sb);
  assert.equal(sb.matchStaffIndex("NVBH-Nguyễn Văn An", mEdge, 1), -1);
  assert.equal(sb.matchStaffIndex("Trần Thị Bích-Ngọc", mEdge, 1), -1);
  assert.equal(sb.matchStaffIndex("Nguyễn Hoàng Bảo Minh Tuấn Anh", mEdge, 1), -1);
  assert.equal(sb.matchStaffIndex("Nhân viên bán hàng Nguyễn Văn An", mEdge, 1), -1);

  mEdge.staff[3] = { name: "Bích Ngọc", fullName: "Trần Thị Bích Ngọc", erpCode: "", erpHashes: [], bccs: "" };
  mEdge.staff[4] = { name: "Tuấn Anh", fullName: "Nguyễn Hoàng Bảo Minh Tuấn Anh", erpCode: "", erpHashes: [], bccs: "" };
  vm.runInContext("matchStaffPrepCache.clear()", sb);
  assert.equal(sb.matchStaffIndex("Trần Thị Bích-Ngọc", mEdge, 1), 3);
  assert.equal(sb.matchStaffIndex("Nguyễn Hoàng Bảo Minh Tuấn Anh", mEdge, 1), 4);

  mEdge.staff[0] = { name: "An", fullName: "Nguyễn Văn An", erpCode: "841001", erpHashes: sb.buildStaffErpHashes("841001"), bccs: "" };
  vm.runInContext("matchStaffPrepCache.clear()", sb);
  assert.equal(sb.matchStaffIndex("Nhân viên bán hàng An", mEdge, 1), 0);
  assert.equal(sb.matchStaffIndex("NV bán hàng An", mEdge, 1), 0);
  assert.equal(sb.matchStaffIndex("NVBH-An", mEdge, 1), 0);

  const u1Letter = sb.extractUnknownStaffInfo("999999 - A", ["999999 - A"], -1, mEdge, 1, { codeColIdx: 0, nameColIdx: 0 });
  assert.deepEqual({ erpCode: u1Letter.erpCode, fullName: u1Letter.fullName, displayLabel: u1Letter.displayLabel }, { erpCode: "999999", fullName: "A", displayLabel: "999999 - A" });
  const u1Fallback = sb.extractUnknownStaffInfo("999999 - A", ["999999 - A", "100000"], 1, mEdge, 1);
  assert.deepEqual({ erpCode: u1Fallback.erpCode, fullName: u1Fallback.fullName, displayLabel: u1Fallback.displayLabel }, { erpCode: "999999", fullName: "A", displayLabel: "999999 - A" });
  const uBareCode = sb.extractUnknownStaffInfo("999999", ["999999"], -1, mEdge, 1, { codeColIdx: 0, nameColIdx: 0 });
  assert.deepEqual({ erpCode: uBareCode.erpCode, fullName: uBareCode.fullName, displayLabel: uBareCode.displayLabel }, { erpCode: "999999", fullName: "", displayLabel: "Mã NV 999999" });
});

test("47. BCCS2 partial <9-slot Manager Reconcile CCQ preview-vs-commit consistency & Staff isolation", async () => {
  // 47a. Exact iter4_chal2 #1 repro + undoDayImport
  const m = resetSandboxDayEnv(sb, { day: 1, month: 12, year: 2026 });
  const d = m.days[1];
  d.vals.dv098[0] = 400000;
  d.vals.dv098[1] = 200000;
  d.bccsCcqItems = [
    { id: "ccq_old_1", label: "Chuyển chủ quyền không cấp SIM", amount: 100000, hintStaffIdx: 0, assignedStaffIdx: 0, status: "applied", applied: true }
  ];
  const bccsCorrected = [
    "TT\tMã hàng\tMặt hàng\tTiền có VAT",
    "2200240005 | PHUONGNV02_HNI_NVBH_DLXNK - Đinh Thanh Phương\t\t\t300000",
    "CTV/ĐL làm dịch vụ\t\t\t300000",
    "2200240005 | TOANLN4_HNI_PTST_DLXNK - Lê Ngọc Toán\t\t\t200000",
    "CTV/ĐL làm dịch vụ\t\t\t200000",
    "TỔNG CỘNG\t\t\t500000"
  ].join("\n");
  vm.runInContext(`uploadContext = { day: 1, type: "bccs", fileName: "bccs_fix1.tsv", fromFile: true };`, sb);
  sb.document.getElementById("reportPasteArea").value = bccsCorrected;
  await sb.processUploadedReport();

  const recSt = vm.runInContext("pendingManagerReconcileState", sb);
  assert.ok(recSt && recSt.rows);
  const r0 = recSt.rows.find(r => r.sIdx === 0);
  const r1 = recSt.rows.find(r => r.sIdx === 1);
  assert.ok(r0 && r0.incTotal === 300000 && r0.status === "diff");
  assert.ok(r1 && r1.status === "ok");
  assert.equal(sb.document.querySelector('.mgr-reconcile-chk[data-sidx="1"]').disabled, true);

  sb.document.querySelector('.mgr-reconcile-chk[data-sidx="0"]').checked = true;
  sb.applyManagerReconcileSelection();
  assert.equal(d.vals.dv098[0], 300000);
  assert.equal(d.bccsCcqItems.length, 0);
  assert.equal(vm.runInContext("activeBccsCcqDay", sb), null);

  await sb.undoDayImport(1);
  assert.equal(d.vals.dv098[0], 400000);
  assert.equal(d.bccsCcqItems.length, 1);
  assert.equal(d.bccsCcqItems[0].id, "ccq_old_1");

  // 47b. Cross-hinted removed applied CCQ + newly added 55k CCQ
  const m2 = resetSandboxDayEnv(sb, { day: 2, month: 12, year: 2026 });
  const d2 = m2.days[2];
  d2.vals.dv098[0] = 400000;
  d2.vals.dv098[1] = 200000;
  d2.bccsCcqItems = [
    { id: "ccq_old_cross", label: "Chuyển chủ quyền không cấp SIM", amount: 100000, hintStaffIdx: 3, assignedStaffIdx: 0, status: "applied", applied: true }
  ];
  const bccsWithNewCcq = [
    "TT\tMã hàng\tMặt hàng\tTiền có VAT",
    "2200240005 | PHUONGNV02_HNI_NVBH_DLXNK - Đinh Thanh Phương\t\t\t300000",
    "CTV/ĐL làm dịch vụ\t\t\t300000",
    "2200240005 | TOANLN4_HNI_PTST_DLXNK - Lê Ngọc Toán\t\t\t200000",
    "CTV/ĐL làm dịch vụ\t\t\t200000",
    "Chuyển chủ quyền không cấp SIM\t\t\t55000",
    "TỔNG CỘNG\t\t\t555000"
  ].join("\n");
  vm.runInContext(`uploadContext = { day: 2, type: "bccs", fileName: "bccs_fix2.tsv", fromFile: true };`, sb);
  sb.document.getElementById("reportPasteArea").value = bccsWithNewCcq;
  await sb.processUploadedReport();
  sb.document.querySelector('.mgr-reconcile-chk[data-sidx="0"]').checked = true;
  sb.applyManagerReconcileSelection();
  assert.equal(d2.vals.dv098[0], 300000);
  assert.equal(d2.bccsCcqItems.length, 1);
  assert.equal(d2.bccsCcqItems[0].amount, 55000);
  assert.equal(d2.bccsCcqItems[0].status, "pending");
  assert.equal(vm.runInContext("activeBccsCcqDay", sb), 2);
  sb.closeBccsCcqModal();

  // 47c. Partial file leaving slot 2 as unchecked "diff" preserves applied ccq_keep_2 on slot 2
  const m3 = resetSandboxDayEnv(sb, { day: 3, month: 12, year: 2026 });
  const d3 = m3.days[3];
  d3.vals.dv098[0] = 300000;
  d3.vals.dv098[2] = 75000;
  d3.bccsCcqItems = [
    { id: "ccq_keep_2", label: "Chuyển chủ quyền không cấp SIM", amount: 75000, hintStaffIdx: 0, assignedStaffIdx: 2, status: "applied", applied: true }
  ];
  const bccsPartial0 = [
    "TT\tMã hàng\tMặt hàng\tTiền có VAT",
    "2200240005 | PHUONGNV02_HNI_NVBH_DLXNK - Đinh Thanh Phương\t\t\t350000",
    "CTV/ĐL làm dịch vụ\t\t\t350000",
    "TỔNG CỘNG\t\t\t350000"
  ].join("\n");
  vm.runInContext(`uploadContext = { day: 3, type: "bccs", fileName: "bccs_part3.tsv", fromFile: true };`, sb);
  sb.document.getElementById("reportPasteArea").value = bccsPartial0;
  await sb.processUploadedReport();
  sb.document.querySelector('.mgr-reconcile-chk[data-sidx="0"]').checked = true;
  // Leave slot 2 unchecked
  sb.applyManagerReconcileSelection();
  assert.equal(d3.vals.dv098[0], 350000);
  assert.equal(d3.vals.dv098[2], 75000);
  assert.equal(d3.bccsCcqItems.length, 1);
  assert.equal(d3.bccsCcqItems[0].id, "ccq_keep_2");
  assert.equal(d3.bccsCcqItems[0].status, "applied");
  assert.equal(d3.bccsCcqItems[0].assignedStaffIdx, 2);

  // 47d. Coincidental "ok" slot & unhinted pending cleanup vs partial unchecked-diff retention
  const m4 = resetSandboxDayEnv(sb, { day: 4, month: 12, year: 2026 });
  const d4 = m4.days[4];
  d4.vals.dv098[0] = 400000; // 300k + 100k ccq
  d4.vals.dv098[1] = 100000;
  d4.bccsCcqItems = [
    { id: "ccq_coinc_0", label: "CCQ cũ", amount: 100000, hintStaffIdx: 0, assignedStaffIdx: 0, status: "applied", applied: true },
    { id: "ccq_unhint_pend", label: "CCQ pending cũ", amount: 45000, hintStaffIdx: -1, assignedStaffIdx: -1, status: "pending", applied: false }
  ];
  const bccsCoinc = [
    "TT\tMã hàng\tMặt hàng\tTiền có VAT",
    "2200240005 | PHUONGNV02_HNI_NVBH_DLXNK - Đinh Thanh Phương\t\t\t400000",
    "CTV/ĐL làm dịch vụ\t\t\t400000",
    "2200240005 | TOANLN4_HNI_PTST_DLXNK - Lê Ngọc Toán\t\t\t200000",
    "CTV/ĐL làm dịch vụ\t\t\t200000",
    "TỔNG CỘNG\t\t\t600000"
  ].join("\n");
  vm.runInContext(`uploadContext = { day: 4, type: "bccs", fileName: "bccs_coinc.tsv", fromFile: true };`, sb);
  sb.document.getElementById("reportPasteArea").value = bccsCoinc;
  await sb.processUploadedReport();
  assert.equal(sb.document.querySelector('.mgr-reconcile-chk[data-sidx="0"]').dataset.status, "ok");
  sb.document.querySelector('.mgr-reconcile-chk[data-sidx="1"]').checked = true;
  sb.applyManagerReconcileSelection();
  assert.equal(d4.bccsCcqItems.length, 0);
  assert.equal(vm.runInContext("activeBccsCcqDay", sb), null);

  const m4b = resetSandboxDayEnv(sb, { day: 5, month: 12, year: 2026 });
  const d4b = m4b.days[5];
  d4b.vals.dv098[0] = 300000;
  d4b.vals.dv098[2] = 90000; // unchecked diff
  d4b.bccsCcqItems = [
    { id: "ccq_unhint_keep", label: "CCQ pending giữ", amount: 45000, hintStaffIdx: -1, assignedStaffIdx: -1, status: "pending", applied: false }
  ];
  vm.runInContext(`uploadContext = { day: 5, type: "bccs", fileName: "bccs_part_pend.tsv", fromFile: true };`, sb);
  sb.document.getElementById("reportPasteArea").value = bccsPartial0;
  await sb.processUploadedReport();
  sb.document.querySelector('.mgr-reconcile-chk[data-sidx="0"]').checked = true;
  sb.applyManagerReconcileSelection();
  assert.equal(d4b.bccsCcqItems.length, 1);
  assert.equal(d4b.bccsCcqItems[0].id, "ccq_unhint_keep");
  sb.closeBccsCcqModal();

  // 47e. Staff 1-slot BCCS2 upload preserves Manager-assigned & colleague CCQ items
  const { td, tm, ty } = getVnToday(sb);
  const m5 = resetSandboxDayEnv(sb, { day: td, month: tm, year: ty });
  const d5 = m5.days[td];
  d5.vals.dv098[1] = 200000;
  d5.bccsCcqItems = [
    { id: "ccq_mgr_assigned_0", label: "CCQ slot 0", amount: 100000, hintStaffIdx: 3, assignedStaffIdx: 0, status: "applied", applied: true },
    { id: "ccq_colleague_1", label: "CCQ slot 1", amount: 80000, hintStaffIdx: 1, assignedStaffIdx: 1, status: "applied", applied: true }
  ];
  vm.runInContext(`cloudUser = { uid: "u0", email: "phuong@hni23.vn" }; cloudServerRole = "staff"; cloudStaffPinnedSlot = 0;`, sb);
  vm.runInContext(`uploadContext = { day: ${td}, type: "bccs", fileName: "bccs_staff0.tsv", fromFile: true };`, sb);
  sb.document.getElementById("reportPasteArea").value = bccsPartial0;
  await sb.processUploadedReport();
  assert.equal(d5.vals.dv098[0], 450000, "350,000 + 100,000 Manager-assigned CCQ");
  assert.equal(d5.vals.dv098[1], 200000, "Colleague column untouched");
  assert.equal(d5.bccsCcqItems.length, 2, "Staff upload must preserve both Manager-assigned and colleague CCQ items");
});

test("49. Staff matcher & ERP/Card call sites: #1a middle-name accent, #1b ERP code-after-name & trailing note, #1c unaccented tie, #1d shift/role/punct/phrase, #2a-#2c Card", async () => {
  // 49a (#1a). Middle-name accent collision in Vòng 3 & BCCS2 fbHits
  const mAcc = resetSandboxDayEnv(sb, { day: 1, month: 12, year: 2026, useRealStaff: false });
  mAcc.staff[0] = { name: "Ánh", fullName: "", erpCode: "", erpHashes: [], bccs: "" };
  vm.runInContext("matchStaffPrepCache.clear()", sb);
  assert.equal(sb.matchStaffIndex("Nguyễn Ánh Anh", mAcc, 1), -1);
  assert.equal(sb.matchStaffIndex("2200240005 | TEMP - Nguyễn Ánh Anh", mAcc, 1), -1);

  mAcc.staff[1] = { name: "Anh", fullName: "", erpCode: "", erpHashes: [], bccs: "" };
  vm.runInContext("matchStaffPrepCache.clear()", sb);
  assert.equal(sb.matchStaffIndex("Nguyễn Ánh Anh", mAcc, 1), 1);
  assert.equal(sb.matchStaffIndex("2200240005 | TEMP - Nguyễn Ánh Anh", mAcc, 1), 1);

  const mThu = resetSandboxDayEnv(sb, { day: 1, month: 12, year: 2026, useRealStaff: false });
  mThu.staff[0] = { name: "Thu", fullName: "", erpCode: "", erpHashes: [], bccs: "" };
  vm.runInContext("matchStaffPrepCache.clear()", sb);
  assert.equal(sb.matchStaffIndex("Nguyễn Thu Thư", mThu, 1), -1);
  assert.equal(sb.matchStaffIndex("2200240005 | TEMP - Nguyễn Thu Thư", mThu, 1), -1);

  const mDung = resetSandboxDayEnv(sb, { day: 1, month: 12, year: 2026, useRealStaff: false });
  mDung.staff[4] = { name: "Dũng", fullName: "Chu Việt Dũng", erpCode: "", erpHashes: [], bccs: "" };
  vm.runInContext("matchStaffPrepCache.clear()", sb);
  assert.equal(sb.matchStaffIndex("Thu ngân: Chu Viet Dung", mDung, 1), 4);
  mDung.staff[4] = { name: "Dũng", fullName: "", erpCode: "", erpHashes: [], bccs: "" };
  vm.runInContext("matchStaffPrepCache.clear()", sb);
  assert.equal(sb.matchStaffIndex("Thu ngân: Chu Viet Dung", mDung, 1), 4);

  // 49b (#1b). Headerless ERP trailing note column & code-after-name (known erpCode/erpHashes, metric amount, unknown code)
  const mErp1 = resetSandboxDayEnv(sb, { day: 1, month: 12, year: 2026 });
  vm.runInContext(`uploadContext = { day: 1, type: "erp", fileName: "erp_note.tsv", fromFile: true };`, sb);
  sb.document.getElementById("reportPasteArea").value = "1\tPhương\t1000000\tCa sáng";
  await sb.processUploadedReport();
  assert.equal(vm.runInContext("pendingImportState", sb), null);
  assert.equal(mErp1.days[1].vals.erp[0], 1000000);

  const mErp2 = resetSandboxDayEnv(sb, { day: 2, month: 12, year: 2026 });
  vm.runInContext(`uploadContext = { day: 2, type: "erp", fileName: "erp_metric.tsv", fromFile: true };`, sb);
  sb.document.getElementById("reportPasteArea").value = "1\tPhương\t250000\t1000000";
  await sb.processUploadedReport();
  assert.equal(vm.runInContext("pendingImportState", sb), null);
  assert.equal(mErp2.days[2].vals.erp[0], 1000000);

  const mErp3 = resetSandboxDayEnv(sb, { day: 3, month: 12, year: 2026 });
  mErp3.staff[1].erpCode = ""; // verify erpHashes-only matching for code-after-name too
  vm.runInContext("matchStaffPrepCache.clear()", sb);
  vm.runInContext(`uploadContext = { day: 3, type: "erp", fileName: "erp_colleague_after.tsv", fromFile: true };`, sb);
  sb.document.getElementById("reportPasteArea").value = "1\tĐinh Thanh Phương\t700102\t1000000";
  await sb.processUploadedReport();
  assert.equal(vm.runInContext("pendingImportState", sb), null);
  assert.equal(mErp3.days[3].vals.erp[1], 1000000);
  assert.equal(mErp3.days[3].vals.erp[0], 0);

  const mErp4 = resetSandboxDayEnv(sb, { day: 4, month: 12, year: 2026 });
  vm.runInContext(`uploadContext = { day: 4, type: "erp", fileName: "erp_unk_after.tsv", fromFile: true };`, sb);
  sb.document.getElementById("reportPasteArea").value = "1\tĐinh Thanh Phương\t999999\t1000000";
  await sb.processUploadedReport();
  const pendErp4 = vm.runInContext("pendingImportState", sb);
  assert.ok(pendErp4 && pendErp4.unknownList.length === 1 && pendErp4.unknownList[0].erpCode === "999999");
  assert.equal(pendErp4.unknownList[0].fullName, "Đinh Thanh Phương");
  assert.equal(pendErp4.knownSums.erp[0], 0);
  sb.cancelExtraStaffModal && sb.cancelExtraStaffModal();

  // 49c (#1c). Unaccented accHit tie neutrality at rank[4]
  const mTie = resetSandboxDayEnv(sb, { day: 1, month: 12, year: 2026, useRealStaff: false });
  mTie.staff[0] = { name: "Anh", fullName: "Nguyễn Thị Anh", erpCode: "", erpHashes: [], bccs: "" };
  mTie.staff[1] = { name: "Ánh", fullName: "Nguyễn Thị Ánh", erpCode: "", erpHashes: [], bccs: "" };
  vm.runInContext("matchStaffPrepCache.clear()", sb);
  assert.equal(sb.matchStaffIndex("Thi Anh", mTie, 1), -1);
  assert.equal(sb.matchStaffIndex("Nguyen Thi Anh", mTie, 1), -1);
  assert.equal(sb.matchStaffIndex("2200240005 | TEMP - Nguyen Thi Anh", mTie, 1), -1);
  assert.equal(sb.matchStaffIndex("Nguyễn Thị Anh", mTie, 1), 0);
  assert.equal(sb.matchStaffIndex("Nguyễn Thị Ánh", mTie, 1), 1);

  // 49d (#1d). Punctuation, shift/work-mode annotations, trailing role phrases, and task/note phrases
  const mAn = resetSandboxDayEnv(sb, { day: 1, month: 12, year: 2026, useRealStaff: false });
  mAn.staff[0] = { name: "An", fullName: "Lê Văn An", erpCode: "", erpHashes: [], bccs: "" };
  vm.runInContext("matchStaffPrepCache.clear()", sb);
  assert.equal(sb.matchStaffIndex("Nguyễn Văn An.", mAn, 1), -1);
  assert.equal(sb.matchStaffIndex("Nguyễn Văn An (Ca sáng)", mAn, 1), -1);
  assert.equal(sb.matchStaffIndex("Lê Văn An.", mAn, 1), 0);

  mAn.staff[0] = { name: "An", fullName: "Nguyễn Văn An", erpCode: "", erpHashes: [], bccs: "" };
  vm.runInContext("matchStaffPrepCache.clear()", sb);
  assert.equal(sb.matchStaffIndex("Nguyễn Văn An trưởng ca", mAn, 1), 0);
  assert.equal(sb.matchStaffIndex("Nguyễn Văn An kỹ thuật", mAn, 1), 0);
  assert.equal(sb.matchStaffIndex("Nguyễn Văn An quản lý", mAn, 1), 0);
  assert.equal(sb.matchStaffIndex("Nguyễn Văn An tư vấn viên", mAn, 1), 0);
  assert.equal(sb.matchStaffIndex("Nguyễn Văn An cửa hàng trưởng", mAn, 1), 0);

  const mReal = resetSandboxDayEnv(sb, { day: 1, month: 12, year: 2026 });
  assert.equal(sb.matchStaffIndex("2200240005 | PHUONGNV02_HNI_NVBH_DLXNK - Đinh Thanh Phương (Ca sáng)", mReal, 1), 0);
  assert.equal(sb.matchStaffIndex("2200240005 | TEMP - Đinh Thanh Phương (Ca sáng)", mReal, 1), 0);
  assert.equal(sb.matchStaffIndex("Đinh Thanh Phương (Ca sáng)", mReal, 1), 0);
  assert.equal(sb.matchStaffIndex("Đinh Thanh Phương - Ca sáng", mReal, 1), 0);
  assert.equal(sb.matchStaffIndex("Đinh Thanh Phương (Full-time)", mReal, 1), 0);
  assert.equal(sb.matchStaffIndex("Đinh Thanh Phương - Hành chính", mReal, 1), 0);
  assert.equal(sb.matchStaffIndex("Phương\tHỗ trợ kiểm tra thông tin đơn", mReal, 1), 0);
  assert.equal(sb.matchStaffIndex("Phương\tXử lý hoàn tiền đơn hàng", mReal, 1), 0);

  // 49e (#2a-#2c). Card call sites: spaced store tag, 7-col without HĐ CÀ THẺ (ruleColIdx === 4), HỌ TÊN header
  const mC1 = resetSandboxDayEnv(sb, { day: 1, month: 12, year: 2026 });
  vm.runInContext(`uploadContext = { day: 1, type: "card", fileName: "card_sp_store.tsv", fromFile: true };`, sb);
  sb.document.getElementById("reportPasteArea").value = [
    "01/12/2026\tMP1\t330135 - Siêu thị HNI23\tPhương\tFT263355\tVNPay\t500000",
    "01/12/2026\tMP2\t330135 - HNI23 TT\tToán\tFT263356\tVNPay\t200000"
  ].join("\n");
  await sb.processUploadedReport();
  assert.equal(vm.runInContext("pendingImportState", sb), null);
  assert.equal(mC1.days[1].vals.vnpay[0], 500000);
  assert.equal(mC1.days[1].vals.vnpay[1], 200000);

  const mC2 = resetSandboxDayEnv(sb, { day: 2, month: 12, year: 2026 });
  vm.runInContext(`uploadContext = { day: 2, type: "card", fileName: "card_nohd7.tsv", fromFile: true };`, sb);
  sb.document.getElementById("reportPasteArea").value = "02/12/2026\tMP1\t330135\tPhương\tVNPay\t500000\t0";
  await sb.processUploadedReport();
  assert.equal(vm.runInContext("pendingImportState", sb), null);
  assert.equal(mC2.days[2].vals.vnpay[0], 500000);

  const mC3 = resetSandboxDayEnv(sb, { day: 3, month: 12, year: 2026 });
  vm.runInContext(`uploadContext = { day: 3, type: "card", fileName: "card_hoten.tsv", fromFile: true };`, sb);
  sb.document.getElementById("reportPasteArea").value = [
    "NGÀY\tMÃ PHIẾU\tSIÊU THỊ\tMÃ NV\tHỌ TÊN\tTÊN KH\tHĐ CÀ THẺ\tLOẠI THẺ\tTIỀN THU",
    "03/12/2026\tMP1\t330135\t999999\tTrần Văn Mới\tLê Ngọc Toán\tFT1\tPayoo\t500000",
    "03/12/2026\tMP2\t330135\t842100\tĐinh Thanh Phương\tKhách lẻ\tFT2\tVNPay\t250000"
  ].join("\n");
  await sb.processUploadedReport();
  const pendC3 = vm.runInContext("pendingImportState", sb);
  assert.ok(pendC3 && pendC3.unknownList.length === 1);
  assert.deepEqual(
    { erpCode: pendC3.unknownList[0].erpCode, fullName: pendC3.unknownList[0].fullName, displayLabel: pendC3.unknownList[0].displayLabel },
    { erpCode: "999999", fullName: "Trần Văn Mới", displayLabel: "999999 - Trần Văn Mới" }
  );
  assert.equal(pendC3.knownSums.payoo[1], 0);
  assert.equal(pendC3.knownSums.vnpay[0], 250000);
  sb.cancelExtraStaffModal && sb.cancelExtraStaffModal();
});

test("52. matchStaffIndex non-personal/customer-tainted/parenthetical guards, headerless ERP 000 codes vs unit prices, & Card isHeaderlessStoreTag", async () => {
  // 52a (#2a). Non-personal phrases blocked from Vòng 3 & BCCS2 fbHits while keeping real names
  const mReal = resetSandboxDayEnv(sb, { day: 1, month: 12, year: 2026 });
  for (const np of ["Thanh toán", "Phiếu thanh toán", "Bán sim trang", "Siêu thị HNI23", "Cửa hàng Toán", "2200240005 | TEMP - Thanh toán"]) {
    assert.equal(sb.matchStaffIndex(np, mReal, 1), -1, `Must reject non-personal phrase: ${np}`);
  }
  assert.equal(sb.matchStaffIndex("Thu ngân: Chu Viet Dung", mReal, 1), 3);
  assert.equal(sb.matchStaffIndex("Phương\tHỗ trợ kiểm tra thông tin đơn", mReal, 1), 0);
  assert.equal(sb.matchStaffIndex("Toán - Thanh toán", mReal, 1), 1);

  vm.runInContext(`uploadContext = { day: 1, type: "erp", fileName: "erp_nonpersonal.tsv", fromFile: true };`, sb);
  sb.document.getElementById("reportPasteArea").value = "1\tKhách hàng\tThanh toán\t1000000";
  await sb.processUploadedReport();
  assert.equal(vm.runInContext("pendingImportState", sb), null);
  assert.equal(mReal.days[1].vals.erp[1], 0);

  const mCustom = resetSandboxDayEnv(sb, { day: 1, month: 12, year: 2026, useRealStaff: false });
  mCustom.staff[0] = { name: "Thanh", fullName: "Nguyễn Thị Thanh", erpCode: "", erpHashes: [], bccs: "" };
  mCustom.staff[1] = { name: "Toán", fullName: "Nguyễn Thanh Toán", erpCode: "", erpHashes: [], bccs: "" };
  vm.runInContext("matchStaffPrepCache.clear()", sb);
  assert.equal(sb.matchStaffIndex("Nguyễn Thị Thanh", mCustom, 1), 0);
  assert.equal(sb.matchStaffIndex("Nguyễn Thanh Toán", mCustom, 1), 1);
  assert.equal(sb.matchStaffIndex("2200240005 | TEMP - Nguyễn Thanh Toán", mCustom, 1), 1);
  assert.equal(sb.matchStaffIndex("Thanh toán", mCustom, 1), -1);
  assert.equal(sb.matchStaffIndex("2200240005 | TEMP - Thanh toán", mCustom, 1), -1);

  // 52b (#2b). Pass 2a & customer-tainted field isolation
  const mAnh = resetSandboxDayEnv(sb, { day: 1, month: 12, year: 2026, useRealStaff: false });
  mAnh.staff[0] = { name: "Ánh", fullName: "Nguyễn Ánh", erpCode: "", erpHashes: [], bccs: "" };
  vm.runInContext("matchStaffPrepCache.clear()", sb);
  for (const custStr of [
    "Khách hàng Nguyễn Ánh Anh",
    "Khách hàng Nguyễn Ánh",
    "Khách hàng: Nguyễn Ánh",
    "2200240005 | TEMP - Khách hàng Nguyễn Ánh",
    "2200240005 | TEMP - Khách hàng - Nguyễn Ánh"
  ]) {
    assert.equal(sb.matchStaffIndex(custStr, mAnh, 1), -1, `Customer-tainted must not match: ${custStr}`);
  }
  for (const validStr of [
    "Thu ngân: Nguyễn Ánh",
    "Thu ngân Nguyễn Ánh",
    "NV: Nguyễn Ánh",
    "NV Nguyễn Ánh",
    "Nguyễn Ánh - Hỗ trợ đơn hàng"
  ]) {
    assert.equal(sb.matchStaffIndex(validStr, mAnh, 1), 0, `Role/task prefix must match: ${validStr}`);
  }
  assert.equal(sb.matchStaffIndex("Khách hàng: Lê Ngọc Toán\tThu ngân: Đinh Thanh Phương", mReal, 1), 0);

  // 52c (#2c). BCCS2 & non-BCCS2 employment/branch parenthetical tags + getStaffSlipBccsLines
  for (const tagOk of [
    "2200240005 | PHUONGNV02_HNI_NVBH_DLXNK - Đinh Thanh Phương (Thử việc)",
    "Đinh Thanh Phương (Thử việc)",
    "Đinh Thanh Phương [Thử việc]",
    "Đinh Thanh Phương (NV thử việc)",
    "2200240005 | TEMP - Đinh Thanh Phương (HNI23)",
    "2200240005 | TEMP - Đinh Thanh Phương-HNI23",
    "Đinh Thanh Phương (Chính thức)",
    "Đinh Thanh Phương (Thực tập)",
    "Đinh Thanh Phương (Thực tập sinh)",
    "Đinh Thanh Phương (CN Hà Nội)",
    "Đinh Thanh Phương (Siêu thị HNI23)",
    "Đinh Thanh Phương (HNI23 - Ca 1)"
  ]) {
    assert.equal(sb.matchStaffIndex(tagOk, mReal, 1), 0, `Parenthetical tag must match slot 0: ${tagOk}`);
  }
  for (const tagReject of [
    "2200240005 | TEMP - Đinh Thanh Phương (Lê Ngọc Toán)",
    "2200240005 | TEMP - Đinh Thanh Phương (Bình)",
    "2200240005 | PHUONGNV02_HNI_NVBH_DLXNK - Đinh Thanh Phương (999999_HNI)"
  ]) {
    assert.equal(sb.matchStaffIndex(tagReject, mReal, 1), -1, `Contradicting tag must return -1: ${tagReject}`);
  }

  mReal.days[1].sharedReports = {
    bccs: {
      text: [
        "TT\tMã hàng\tMặt hàng\tSố lượng\tĐơn giá\tTiền có VAT",
        "2200240005 | PHUONGNV02_HNI_NVBH_DLXNK - Đinh Thanh Phương (Thử việc)\t\t\t1\t\t50000",
        "1\tDS_01\tĐổi sim\t1\t50000\t50000",
        "2200240005 | TEMP - Lê Ngọc Toán (HNI23)\t\t\t1\t\t80000",
        "1\tHM_01\tHòa mạng\t1\t80000\t80000"
      ].join("\n")
    }
  };
  const slip0 = sb.getStaffSlipBccsLines(mReal, mReal.days[1], 1, 0);
  const slip1 = sb.getStaffSlipBccsLines(mReal, mReal.days[1], 1, 1);
  assert.equal(slip0.length, 1);
  assert.equal(slip0[0].amount, 50000);
  assert.equal(slip1.length, 1);
  assert.equal(slip1[0].amount, 80000);

  // 52d (#3). Headerless ERP unknown 000 codes vs unit prices (single-row & multi-row)
  for (const [fn, row, expCode, expName] of [
    ["erp_unk990_knownname.tsv", "1\tĐinh Thanh Phương\t990000\t1000000", "990000", "Đinh Thanh Phương"],
    ["erp_unk990_newname.tsv", "1\tTrần Mới\t990000\t1000000", "990000", "Trần Mới"],
    ["erp_unk842.tsv", "1\tĐinh Thanh Phương\t842000\t1684000", "842000", "Đinh Thanh Phương"],
    ["erp_unk_qty_gap.tsv", "1\tĐinh Thanh Phương\t1\t990000\t1000000", "990000", "Đinh Thanh Phương"]
  ]) {
    const mE = resetSandboxDayEnv(sb, { day: 2, month: 12, year: 2026 });
    vm.runInContext(`uploadContext = { day: 2, type: "erp", fileName: "${fn}", fromFile: true };`, sb);
    sb.document.getElementById("reportPasteArea").value = row;
    await sb.processUploadedReport();
    const pend = vm.runInContext("pendingImportState", sb);
    assert.ok(pend && pend.unknownList.length === 1, fn);
    assert.equal(pend.unknownList[0].erpCode, expCode, fn);
    assert.equal(pend.unknownList[0].fullName, expName, fn);
    assert.equal(pend.knownSums.erp[0], 0, fn);
    assert.equal(mE.days[2].vals.erp[0], 0, fn);
    sb.cancelExtraStaffModal && sb.cancelExtraStaffModal();
  }

  for (const unitPrice of [250000, 500000, 100000]) {
    const mP = resetSandboxDayEnv(sb, { day: 3, month: 12, year: 2026 });
    vm.runInContext(`uploadContext = { day: 3, type: "erp", fileName: "erp_price_${unitPrice}.tsv", fromFile: true };`, sb);
    sb.document.getElementById("reportPasteArea").value = `1\tPhương\t${unitPrice}\t1000000`;
    await sb.processUploadedReport();
    assert.equal(vm.runInContext("pendingImportState", sb), null, `Price ${unitPrice} must be excluded`);
    assert.equal(mP.days[3].vals.erp[0], 1000000);
  }

  const mMultiCode = resetSandboxDayEnv(sb, { day: 4, month: 12, year: 2026 });
  vm.runInContext(`uploadContext = { day: 4, type: "erp", fileName: "erp_multi_code.tsv", fromFile: true };`, sb);
  sb.document.getElementById("reportPasteArea").value = [
    "1\tĐinh Thanh Phương\t100000\t1000000",
    "2\tLê Ngọc Toán\t700102\t2000000"
  ].join("\n");
  await sb.processUploadedReport();
  const pendMc = vm.runInContext("pendingImportState", sb);
  assert.ok(pendMc && pendMc.unknownList.length === 1);
  assert.equal(pendMc.unknownList[0].erpCode, "100000");
  assert.equal(pendMc.unknownList[0].fullName, "Đinh Thanh Phương");
  assert.equal(pendMc.knownSums.erp[1], 2000000);
  assert.equal(pendMc.knownSums.erp[0], 0);
  assert.equal(mMultiCode.days[4].vals.erp[0], 0);
  sb.cancelExtraStaffModal && sb.cancelExtraStaffModal();

  const mMultiMetric = resetSandboxDayEnv(sb, { day: 5, month: 12, year: 2026 });
  vm.runInContext(`uploadContext = { day: 5, type: "erp", fileName: "erp_multi_metric.tsv", fromFile: true };`, sb);
  sb.document.getElementById("reportPasteArea").value = [
    "1\tĐinh Thanh Phương\t250000\t1000000",
    "2\tLê Ngọc Toán\t250000\t500000"
  ].join("\n");
  await sb.processUploadedReport();
  assert.equal(vm.runInContext("pendingImportState", sb), null);
  assert.equal(mMultiMetric.days[5].vals.erp[0], 1000000);
  assert.equal(mMultiMetric.days[5].vals.erp[1], 500000);

  // 52e (#4). Card isHeaderlessStoreTag with hyphenated names, parenthetical branch tags, & store tags
  const mCardCfg = resetSandboxDayEnv(sb, { day: 5, month: 12, year: 2026 });
  mCardCfg.staff[5] = { name: "Bích-Ngọc", fullName: "Bích-Ngọc", erpCode: "849999", erpHashes: sb.buildStaffErpHashes("849999"), bccs: "" };
  vm.runInContext("matchStaffPrepCache.clear()", sb);
  vm.runInContext(`uploadContext = { day: 5, type: "card", fileName: "card_hyphen_cfg.tsv", fromFile: true };`, sb);
  sb.document.getElementById("reportPasteArea").value = [
    "05/12/2026\tMP1\t849999 - Bích-Ngọc\tFT1\tVNPay\t500000",
    "05/12/2026\tMP2\t849999 - Bích-Ngọc (HNI23)\tKhách lẻ\tFT2\tVNPay\t200000\t0",
    "05/12/2026\tMP3\t849999 - Cửa hàng trưởng Bích-Ngọc\tKhách lẻ\tFT3\tPayoo\t300000\t0",
    "05/12/2026\tMP4\t330135 - Siêu thị HNI23\tPhương\tFT4\tVNPay\t100000",
    "05/12/2026\tMP5\t330135 - HNI-TT\tToán\tFT5\tPayoo\t150000",
    "05/12/2026\tMP6\t330135 - CH1\tPhương\tFT6\tVNPay\t50000"
  ].join("\n");
  await sb.processUploadedReport();
  assert.equal(vm.runInContext("pendingImportState", sb), null);
  assert.equal(mCardCfg.days[5].vals.vnpay[5], 700000);
  assert.equal(mCardCfg.days[5].vals.payoo[5], 300000);
  assert.equal(mCardCfg.days[5].vals.vnpay[0], 150000);
  assert.equal(mCardCfg.days[5].vals.payoo[1], 150000);

  const mCardUnk = resetSandboxDayEnv(sb, { day: 5, month: 12, year: 2026 });
  vm.runInContext(`uploadContext = { day: 5, type: "card", fileName: "card_hyphen_unk.tsv", fromFile: true };`, sb);
  sb.document.getElementById("reportPasteArea").value = [
    "05/12/2026\tMP1\t849999 - Bích-Ngọc\tKhách lẻ\tFT1\tVNPay\t500000\t0",
    "05/12/2026\tMP2\t330135 - Cửa hàng trưởng Bích-Ngọc\tKhách lẻ\tFT2\tVNPay\t50000\t0",
    "05/12/2026\tMP3\t330135 - HNI23 TT\tPhương\tFT3\tVNPay\t100000"
  ].join("\n");
  await sb.processUploadedReport();
  const pendCardUnk = vm.runInContext("pendingImportState", sb);
  assert.ok(pendCardUnk && pendCardUnk.unknownList.length === 2);
  assert.equal(pendCardUnk.unknownList[0].fullName, "Bích-Ngọc");
  assert.equal(pendCardUnk.unknownList[1].fullName, "Cửa hàng trưởng Bích-Ngọc");
  assert.equal(pendCardUnk.knownSums.vnpay[0], 100000);
  sb.cancelExtraStaffModal && sb.cancelExtraStaffModal();
});
