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

test("10. Card import: detailText slot ordering, stableCardId split-row uniqueness, fileReportedTotal, and _legacyId migration", async () => {
  const m = resetSandboxDayEnv(sb, { day: 1, month: 12, year: 2026 });
  const cardText = await sb.parseXlsxToTSV(buildSyntheticCardXlsx());

  // First compute expected _legacyId for row 1 (R5 in synthetic: Trang, 40490000) to simulate pre-upgrade reassigned item & claim
  const longSt = "HNI23 - HNI , P, 282 Minh khai, Tổ dân phố 20, Phường Tương Mai, Thành phố Hà Nội";
  const legacyStr = ["01/12/2026", "330135CM2612093959", longSt, "700101-Nguyễn Thu Trang", "Khách hàng không cung cấp thông tin", "2612011244HNI23MB006397", "MB QR Code", "0", "0", "0"].join(" | ").slice(0, 180);
  const legacyId = "c_" + sb.sha256Hex(`mb_qr_code|40490000|${sb.stripAccentsVN(legacyStr).replace(/\s+/g, " ").trim()}`).slice(0, 16);
  m.days[1].cardItems = [{ id: legacyId, key: "mb_qr_code", staffIdx: 0, amount: 40490000, detail: legacyStr }];
  m.days[1].cardPool = [{ id: legacyId, key: "mb_qr_code", owner: 2, ownerName: "Trang", amount: 40490000, detail: legacyStr }];
  m.days[1].cardClaims[4] = [{ id: legacyId, from: 0, ts: 1000 }];

  const origConfirm = sb.uiConfirm;
  sb.uiConfirm = async () => true;
  try {
    vm.runInContext(`uploadContext = { day: 1, type: "card", fileName: "the.xlsx", fromFile: true };`, sb);
    sb.document.getElementById("reportPasteArea").value = cardText;
    await sb.processUploadedReport();
  } finally {
    sb.uiConfirm = origConfirm;
  }

  // In test setup day 1 already had cardItems so openManagerReconcileModal wasn't triggered? Wait: vals were 0 -> committed directly!
  const d = m.days[1];
  assert.equal(d.cardItems.length, 6);
  assert.equal(d.cardPool.length, 6);
  assert.equal(new Set(d.cardItems.map(x => x.id)).size, 6, "All 6 card items including split rows must have unique IDs");

  // Verify split rows (both 390,000 MB QR Code for Toán differing only by MÃ PHIẾU) have distinct IDs
  const splitRows = d.cardItems.filter(it => it.amount === 390000);
  assert.equal(splitRows.length, 2);
  assert.notEqual(splitRows[0].id, splitRows[1].id);

  // Verify detailText preserves exact pipe slots [NGÀY, MÃ PHIẾU, compact SIÊU THỊ, THU NGÂN, KHÁCH HÀNG, HĐ CÀ THẺ, LOẠI THẺ]
  // and getStaffSlipCardLines([p[1], p[4], p[5]]) reads MÃ PHIẾU, KHÁCH HÀNG, HĐ CÀ THẺ accurately
  const longCustItem = d.cardItems.find(it => it.amount === 40490000);
  assert.ok(longCustItem);
  assert.ok(longCustItem.detail.includes("2612011244HNI23MB006397") && longCustItem.detail.includes("MB QR Code"));
  assert.ok(longCustItem.detail.length <= 220);
  const parts = longCustItem.detail.split("|").map(s => s.trim());
  assert.equal(parts[1], "330135CM2612093959");
  assert.equal(parts[4], "Khách hàng không cung cấp thông tin");
  assert.equal(parts[5], "2612011244HNI23MB006397");
  assert.equal(parts[6], "MB QR Code");
  const slipLines0 = sb.getStaffSlipCardLines(d, "mb_qr_code", 0);
  assert.equal(slipLines0.length, 1);
  assert.equal(slipLines0[0].text, "330135CM2612093959 • Khách hàng không cung cấp thông tin • 2612011244HNI23MB006397");

  // Verify pre-upgrade _legacyId reassignment & claim preserved & upgraded, and _legacyId deleted from persisted objects
  assert.equal(longCustItem.staffIdx, 0, "Pre-upgrade Manager reassignment to slot 0 must be preserved via _legacyId");
  assert.notEqual(longCustItem.id, legacyId, "ID upgraded cleanly");
  assert.equal(d.cardClaims[4][0].id, longCustItem.id, "Claim ID migrated cleanly");
  assert.equal(d.cardItems.some(it => "_legacyId" in it), false, "_legacyId must be stripped before saving cardItems");
  assert.equal(d.cardPool.some(it => "_legacyId" in it), false, "_legacyId must be stripped before saving cardPool");

  // Verify sums including refund (-200,000 for Đức Anh) & Tồn tiền cuối kỳ ignored (fileReportedTotal = 52,460,000)
  assert.equal(d.vals.mb_qr_code[0], 40490000);
  assert.equal(d.vals.mb_qr_code[2], 0);
  assert.equal(d.vals.mb_qr_code[1], 780000);
  assert.equal(d.vals.mb_qr_code[4], -200000);
  assert.equal(d.vals.vnpay[2], 10000000);
  assert.equal(d.vals.payoo[3], 1390000);
  assert.ok(sb.__alertHistory.some(a => a.includes("Khớp 100% dòng Tổng cộng của file (52.460.000 đ)")));
});

test("11. Card Detail reassignment & 'Lên hộ' claims: toggleMyCardClaim, conflict, and managerDecideCardClaim", async () => {
  const { td, tm, ty } = getVnToday(sb);
  const m = resetSandboxDayEnv(sb, { day: td, month: tm, year: ty });
  const d = m.days[td];
  d.vals.vnpay[2] = 1000000;
  d.cardItems = [{ id: "card_col", key: "vnpay", staffIdx: 2, amount: 1000000, detail: `${td}/${tm}/${ty} | MP1 | HNI23 | Trang | KH A | HD1 | VNPay` }];
  d.cardPool = [
    { id: "card_col", key: "vnpay", owner: 2, ownerName: "Trang", amount: 1000000, detail: `${td}/${tm}/${ty} | MP1 | HNI23 | Trang | KH A | HD1 | VNPay` },
    { id: "card_pool_only", key: "payoo", owner: 3, ownerName: "Dũng", amount: 500000, detail: `${td}/${tm}/${ty} | MP2 | HNI23 | Dũng | KH B | PAYOO2 | Payoo` }
  ];

  // Manager opens openCardDetailModal and reassigns card_col from Trang (2) -> Toán (1)
  sb.openCardDetailModal(td, "vnpay", 2);
  const sel = sb.document.getElementById("sel-reassign-card_col");
  assert.ok(sel);
  sel.value = "1";
  sb.reassignCardItem("card_col");
  assert.equal(d.vals.vnpay[2], 0);
  assert.equal(d.vals.vnpay[1], 1000000);
  assert.equal(d.cardItems[0].staffIdx, 1);

  // Staff 0 (Phương) claims both card_col (owned by 1) and card_pool_only (poolOnly)
  vm.runInContext(`cloudUser = { uid: "u0", email: "phuong@hni23.vn" }; cloudServerRole = "staff"; cloudStaffPinnedSlot = 0;`, sb);
  sb.openCardPickModal(td);
  await sb.toggleMyCardClaim(td, "card_col");
  await sb.toggleMyCardClaim(td, "card_pool_only");
  const c0 = sb.calcDay(td);
  // Phuong gets provisional adj (-1,000,000 - 500,000 on bmCash because vnpay/payoo sign = -1)
  assert.equal(c0.bmCash[0], -1500000);
  assert.equal(c0.bmCash[1], 0, "Toán provisional adj offsets 1,000,000");

  // Staff 4 (Đức Anh) creates duplicate claim conflict on card_col
  vm.runInContext(`cloudUser = { uid: "u4", email: "ducanh@hni23.vn" }; cloudStaffPinnedSlot = 4;`, sb);
  const origConfirm = sb.uiConfirm;
  sb.uiConfirm = async () => true;
  try {
    await sb.toggleMyCardClaim(td, "card_col");
    const st = sb.getPendingCardClaimState(d);
    assert.equal(st.byId["card_col"].length, 2);
    assert.equal(st.byId["card_col"][0].counted, true);
    assert.equal(st.byId["card_col"][1].counted, false);
    assert.equal(st.byId["card_col"][1].dup, true);

    // Manager views openCardPickModal and approves slot 4 for card_col, approves slot 0 for card_pool_only
    vm.runInContext(`cloudUser = { uid: "mgr", email: "ql@hni23.vn" }; cloudServerRole = "manager"; cloudStaffPinnedSlot = null;`, sb);
    sb.openCardPickModal(td, true);
    const tbodyHtml = sb.document.getElementById("cardPickTbody").innerHTML;
    assert.ok(tbodyHtml.includes("(trùng)"));

    await sb.managerDecideCardClaim(td, 4, "card_col", true, true);
    assert.equal(d.vals.vnpay[1], 0);
    assert.equal(d.vals.vnpay[4], 1000000);
    assert.equal(d.cardItems[0].staffIdx, 4);
    assert.equal(d.cardClaims[0].some(c => c.id === "card_col"), false, "Duplicate claims cleared after approval");

    await sb.managerDecideCardClaim(td, 0, "card_pool_only", true, true);
    assert.equal(d.vals.payoo[0], 500000);
    assert.ok(d.cardItems.some(it => it.id === "card_pool_only" && it.staffIdx === 0));
  } finally {
    sb.uiConfirm = origConfirm;
  }
});

test("15. CK DV parser, CRM note, exclude/restore/dedupe, and duplicate re-import undo + reconciled_only", async () => {
  const { td, tm, ty, ddmmyyyy } = getVnToday(sb);
  const m = resetSandboxDayEnv(sb, { day: td, month: tm, year: ty });
  const ck1Text = await sb.parseXlsxToTSV(buildSyntheticCkDvXlsx({ txDate: ddmmyyyy }));

  // 15a. Initial CK DV import
  vm.runInContext(`uploadContext = { day: ${td}, type: "ck_dv", fileName: "ck1.xlsx", fromFile: true };`, sb);
  sb.document.getElementById("reportPasteArea").value = ck1Text;
  await sb.processUploadedReport();

  const d = m.days[td];
  assert.ok(d.ckDvReport);
  assert.equal(d.ckDvReport.count, 3);
  assert.equal(d.ckDvReport.total, 849000, "35,000 + 264,000 + 550,000");
  assert.equal(d.ckDvReport.excludedItems.length, 3, "TT..., CRM, and teller cash keyword excluded");
  assert.equal(d.ckDvReport.excludedTotal, 8489000);
  assert.match(d.note, /^Hôm nay nộp CRM 2\.500K/m);

  // 15b. Staff claim & Manager assign/remove/exclude/edit note/restore
  const idMap = sb.buildCkItemIdMap(d.ckDvReport.items);
  const id0 = idMap.get(d.ckDvReport.items[0]);
  const id1 = idMap.get(d.ckDvReport.items[1]);
  const id2 = idMap.get(d.ckDvReport.items[2]);

  vm.runInContext(`cloudUser = { uid: "s0", email: "phuong@hni23.vn" }; cloudServerRole = "staff"; cloudStaffPinnedSlot = 0;`, sb);
  await sb.toggleMyCkClaim(td, id0);
  assert.equal(d.vals.ck_dv[0], 35000);

  vm.runInContext(`cloudUser = null; cloudServerRole = null; cloudStaffPinnedSlot = null;`, sb);
  await sb.managerAssignCk(td, id1, { value: "1" });
  assert.equal(d.vals.ck_dv[1], 264000);

  const origConfirm = sb.uiConfirm;
  const origPrompt = sb.uiPrompt;
  try {
    // Cannot exclude claimed item
    sb.__alertHistory.length = 0;
    await sb.managerExcludeCkItem(td, id1);
    assert.ok(sb.__alertHistory.some(a => a.includes("đang có nhân viên nhận")));

    // Exclude unclaimed id2, edit note, then restore
    sb.uiPrompt = async () => "Khách chuyển nhầm TK";
    await sb.managerExcludeCkItem(td, id2);
    assert.equal(d.ckDvReport.total, 299000);
    assert.equal(d.ckDvReport.count, 2);

    const manualExIdx = d.ckDvReport.excludedItems.findIndex(x => x.manualExcluded);
    assert.ok(manualExIdx >= 0);
    sb.uiPrompt = async () => "Lý do đã cập nhật";
    await sb.managerEditExcludedCkNote(td, manualExIdx);
    assert.equal(d.ckDvReport.excludedItems[manualExIdx].reason, "Lý do đã cập nhật");

    sb.uiConfirm = async () => true;
    await sb.managerRestoreExcludedCkItem(td, manualExIdx);
    assert.equal(d.ckDvReport.total, 849000);
    assert.equal(d.ckDvReport.count, 3);

    // Remove claim from slot 1
    await sb.managerRemoveCkClaim(td, 1, id1);
    assert.equal(d.vals.ck_dv[1], 0);

    // 15c. Inject duplicate tx twin into saved report, then re-import identical file (Merge, added === 0)
    const twin = { ...d.ckDvReport.items[0] };
    d.ckDvReport.items.push(twin);
    d.ckDvReport.count = d.ckDvReport.items.length;
    d.ckDvReport.total += twin.amount;
    const twinId = sb.buildCkItemIdMap(d.ckDvReport.items).get(twin);
    d.ckClaims[0].push(twinId);
    d.vals.ck_dv[0] = 70000;

    const saveCallsBefore = sb.__saveDBCalls.length;
    const undoBefore = vm.runInContext("undoHistoryStack.length", sb);
    sb.uiConfirm = async () => true; // Merge mode
    vm.runInContext(`uploadContext = { day: ${td}, type: "ck_dv", fileName: "ck1_again.xlsx", fromFile: true }; lastUploadCommitOutcome = "none";`, sb);
    sb.document.getElementById("reportPasteArea").value = ck1Text;
    await sb.processUploadedReport();

    assert.equal(vm.runInContext("lastUploadCommitOutcome", sb), "reconciled_only");
    assert.equal(d.ckDvReport.items.length, 3, "Duplicate twin removed");
    assert.equal(d.vals.ck_dv[0], 35000, "Duplicate claim deducted from ck_dv[0]");
    assert.ok(sb.__saveDBCalls.length > saveCallsBefore, "saveDB must be called when dedupeCkDvReportItems mutated");
    assert.ok(vm.runInContext("undoHistoryStack.length", sb) > undoBefore, "Pre-dedupe undo entry pushed");

    // 15d. Replace mode drops claims for transactions missing from replacement file
    const ckReplaceText = [
      "Ngày giao dịch\tGhi có\tTài khoản đối ứng\tBút toán\tMô tả",
      `${ddmmyyyy} 12:12\t35,000\t13681934252223\tFT26251232431033\tVIETTEL COMMERCE FT1`
    ].join("\n");
    sb.uiConfirm = async () => false; // Replace mode
    await sb.managerAssignCk(td, id1, { value: "2" }); // claim id1 on slot 2 before replace
    assert.equal(d.vals.ck_dv[2], 264000);
    sb.document.getElementById("reportPasteArea").value = ckReplaceText;
    await sb.processUploadedReport();
    assert.equal(d.ckDvReport.total, 35000);
    assert.equal(d.vals.ck_dv[2], 0, "Replace mode clears claim/value for removed tx");
    assert.equal(d.vals.ck_dv[0], 35000, "Replace mode preserves claim for retained tx");
  } finally {
    sb.uiConfirm = origConfirm;
    sb.uiPrompt = origPrompt;
  }
});

test("16. openManagerReconcileModal (new/diff/ok/missingCardDetail) & undoDayImport full snapshot restore", async () => {
  const m = resetSandboxDayEnv(sb, { day: 1, month: 12, year: 2026 });
  const d = m.days[1];
  // Slot 1 (Toán) = ok (12,000,000), Slot 2 (Trang) = diff (5,000,000 vs 7,500,000), Slot 3 (Dũng) = manual only (300,000 vs 0)
  d.vals.erp[1] = 12000000;
  d.vals.erp[2] = 5000000;
  d.vals.erp[3] = 300000;
  d.note = "Ghi chú gốc trước nạp";

  const erpText = await sb.parseXlsxToTSV(buildSyntheticErpPerStaffXlsx({ includeUnknown: false }));
  vm.runInContext(`uploadContext = { day: 1, type: "erp", fileName: "erp.xlsx", fromFile: true };`, sb);
  sb.document.getElementById("reportPasteArea").value = erpText;
  await sb.processUploadedReport();

  assert.ok(vm.runInContext("pendingManagerReconcileState !== null", sb));
  assert.equal(sb.document.querySelector('.mgr-reconcile-chk[data-sidx="1"]').dataset.status, "ok");
  assert.equal(sb.document.querySelector('.mgr-reconcile-chk[data-sidx="2"]').dataset.status, "diff");
  assert.equal(sb.document.querySelector('.mgr-reconcile-chk[data-sidx="2"]').checked, false);

  // Select all diffs -> updates slot 2 and slot 3
  sb.toggleAllManagerReconcileDiffs(true);
  assert.equal(sb.document.querySelector('.mgr-reconcile-chk[data-sidx="2"]').checked, true);
  // Keep slot 3 unchecked to verify selective apply
  sb.document.querySelector('.mgr-reconcile-chk[data-sidx="3"]').checked = false;
  sb.applyManagerReconcileSelection();

  assert.equal(d.vals.erp[2], 7500000);
  assert.equal(d.vals.erp[3], 300000, "Unchecked diff slot preserved");

  // missingCardDetail check on Card import when d.vals has total without d.cardItems
  d.vals.mb_qr_code[2] = 40490000;
  d.vals.vnpay[2] = 10000000;
  d.cardItems = [];
  const cardText = await sb.parseXlsxToTSV(buildSyntheticCardXlsx());
  sb.document.getElementById("reportPasteArea").value = cardText;
  vm.runInContext(`uploadContext = { day: 1, type: "card", fileName: "card.xlsx", fromFile: true };`, sb);
  await sb.processUploadedReport();
  const vnpRows = vm.runInContext("pendingManagerReconcileState.rows", sb);
  const trangRec = vnpRows.find(r => r.sIdx === 2);
  assert.ok(trangRec && trangRec.status === "ok" && trangRec.missingCardDetail && trangRec.defaultChecked);
  sb.closeManagerReconcileModal(true);

  // undoDayImport restores full pre-import state
  await sb.undoDayImport(1);
  assert.equal(d.vals.erp[2], 5000000);
  assert.equal(d.note, "Ghi chú gốc trước nạp");
});

test("17. processSmartMultiFiles: dependency order, duplicate ck_dv status=info (no modal), JSON warn, unknown, and escaped summary", async () => {
  const m = resetSandboxDayEnv(sb, { day: 1, month: 12, year: 2026 });
  // Pre-load CK DV so the dropped CK DV file is a duplicate
  const ckBuf = buildSyntheticCkDvXlsx();
  const ckText = await sb.parseXlsxToTSV(ckBuf);
  vm.runInContext(`uploadContext = { day: 1, type: "ck_dv", fileName: "ck.xlsx", fromFile: true };`, sb);
  sb.document.getElementById("reportPasteArea").value = ckText;
  await sb.processUploadedReport();

  const files = [
    new File([buildSyntheticErpProductSummaryXlsx()], "Tong_hop_ban_hang.xlsx"),
    new File([buildSyntheticCardXlsx()], "Bao_cao_thanh_toan_the.xlsx"),
    new File([ckBuf], "Bao_cao_so_du_01122026.xlsx"),
    new File([buildSyntheticBccs2Xlsx({ ccqAmt: 0 })], "BCCS2_REPORT_SALE_DOANHTHU_XNK_20261201_(1).xlsx"),
    new File(['{"backup":true}'], "Sao_Luu.json"),
    new File(["random\tunknown\tdata"], "<img src=x onerror=alert(1)>.txt")
  ];

  const origConfirm = sb.uiConfirm;
  sb.uiConfirm = async () => true;
  let results;
  try {
    results = await sb.processSmartMultiFiles(1, files);
  } finally {
    sb.uiConfirm = origConfirm;
  }

  assert.equal(sb.document.getElementById("ckDvDetailModal").classList.contains("open"), false, "Duplicate ck_dv must NOT open modal during batch");
  const ckRes = results.find(r => r.name === "Bao_cao_so_du_01122026.xlsx");
  assert.equal(ckRes.status, "info", "Duplicate ck_dv reports status='info' (reconciled_only), not warn");
  assert.equal(results.find(r => r.name === "Sao_Luu.json").status, "warn");
  assert.equal(results.find(r => r.name.includes("<img")).status, "unknown");
  assert.equal(results.find(r => r.name === "Tong_hop_ban_hang.xlsx").status, "info");
  assert.equal(results.find(r => r.name === "Bao_cao_thanh_toan_the.xlsx").status, "ok");

  // Batch summary modal rendered & escaped XSS filename
  const batchModal = sb.document.getElementById("importBatchSummaryModal");
  assert.ok(batchModal && batchModal.classList.contains("open"));
  assert.equal(batchModal.querySelectorAll("img").length, 0, "Escaped filename must not render an <img> element");
  assert.ok(!batchModal.innerHTML.includes("<img src=x"));
  // Product summary ran LAST (after Card), so estBmCash = 247,195,000 - 52,460,000 = 194,735,000
  const erpSumLog = m.days[1].dayLog.find(l => l.msg.includes("Tổng hợp bán hàng"));
  assert.ok(erpSumLog);
});

test("18. Staff 0-row erp/bccs upload saves sharedReportDraft + bccsCcqItems, and pullMySharedReports respects 15m TTL", async () => {
  const { td, tm, ty, ddmmyyyy } = getVnToday(sb);
  const m = resetSandboxDayEnv(sb, { day: td, month: tm, year: ty });
  // Staff A = Phương (slot 0) uploads ERP (only Trang) and BCCS2 (only Dũng + CCQ) -> !hasMyData for slot 0!
  vm.runInContext(`cloudUser = { uid: "u0", email: "phuong@hni23.vn" }; cloudServerRole = "staff"; cloudStaffPinnedSlot = 0;`, sb);

  const erpOnlyTrang = await sb.parseXlsxToTSV(buildSyntheticErpPerStaffXlsx({ onlyTrang: true, fromDate: ddmmyyyy, toDate: ddmmyyyy }));
  vm.runInContext(`uploadContext = { day: ${td}, type: "erp", fileName: "erp_trang.xlsx", fromFile: true };`, sb);
  sb.document.getElementById("reportPasteArea").value = erpOnlyTrang;
  await sb.processUploadedReport();

  const bccsOnlyDung = await sb.parseXlsxToTSV(buildSyntheticBccs2Xlsx({ onlySlot: "dung", ccqAmt: 55000, includeNullSection: false, fromDate: ddmmyyyy, toDate: ddmmyyyy }));
  vm.runInContext(`uploadContext = { day: ${td}, type: "bccs", fileName: "bccs_dung.xlsx", fromFile: true };`, sb);
  sb.document.getElementById("reportPasteArea").value = bccsOnlyDung;
  await sb.processUploadedReport();

  const d = m.days[td];
  assert.ok(d.sharedReports.erp && d.sharedReports.erp.text.includes("700101"), "0-row ERP upload must save sharedReports.erp");
  assert.ok(d.sharedReports.bccs && d.sharedReports.bccs.text.includes("DUNGCV6"), "0-row BCCS2 upload must save sharedReports.bccs");
  assert.equal(d.sharedReports.erp.by, "Phương");
  assert.equal(d.bccsCcqItems.length, 1, "0-row BCCS2 upload must merge unseen CCQ items");
  assert.equal(d.vals.erp[0], 0);
  assert.equal(d.vals.dv098[3], 0, "Staff A must NOT write colleague slots directly");

  // Staff B = Dũng (slot 3) pulls BCCS2 shared report within 15 min (resolves CCQ modal)
  vm.runInContext(`cloudUser = { uid: "u3", email: "dung@hni23.vn" }; cloudStaffPinnedSlot = 3;`, sb);
  const pullPromise = sb.pullMySharedReports(td, ["bccs"]);
  await new Promise(r => setTimeout(r, 25));
  assert.equal(vm.runInContext("activeBccsCcqDay", sb), td, "CCQ modal opens during Staff B pull");
  sb.document.querySelector('.bccs-ccq-chk[data-idx="0"]').checked = true;
  sb.applyBccsCcqSelection();
  await pullPromise;
  assert.equal(d.vals.dv098[3], 255000, "200,000 CTV/ĐL + 55,000 applied CCQ");
  assert.equal(d.vals.bank[3], 1000000);

  // Staff C = Trang (slot 2) tries pulling after +16 min server clock shift -> blocked as stale
  vm.runInContext(`cloudUser = { uid: "u2", email: "trang@hni23.vn" }; cloudStaffPinnedSlot = 2; cloudServerTimeOffsetMs = 16 * 60 * 1000;`, sb);
  sb.__alertHistory.length = 0;
  await sb.pullMySharedReports(td, ["erp"]);
  assert.equal(d.vals.erp[2], 0);
  assert.ok(sb.__alertHistory.some(a => a.includes("quá 15 phút")));
});

test("28. Staff 0-row upload via processSmartMultiFiles reports status='info' (reconciled_only), not 'warn'", async () => {
  const { td, tm, ty, ddmmyyyy } = getVnToday(sb);
  const m = resetSandboxDayEnv(sb, { day: td, month: tm, year: ty });
  vm.runInContext(`cloudUser = { uid: "u0", email: "phuong@hni23.vn" }; cloudServerRole = "staff"; cloudStaffPinnedSlot = 0;`, sb);

  const erpBuf = buildSyntheticErpPerStaffXlsx({ onlyTrang: true, fromDate: ddmmyyyy, toDate: ddmmyyyy });
  const ckBuf = buildSyntheticCkDvXlsx({ txDate: ddmmyyyy });
  const results = await sb.processSmartMultiFiles(td, [
    new File([erpBuf], "erp_trang.xlsx"),
    new File([ckBuf], "ck_dv.xlsx")
  ]);
  const erpRes = results.find(r => r.name === "erp_trang.xlsx");
  assert.ok(erpRes && erpRes.status === "info", `Expected status='info', got ${JSON.stringify(erpRes)}`);
  assert.ok(m.days[td].sharedReports.erp && m.days[td].sharedReports.erp.text.includes("700101"));
});

test("29. Card detailText dynamic budget preserves HĐ CÀ THẺ & LOẠI THẺ inside 220 chars and sanitizes literal '|'", async () => {
  const m = resetSandboxDayEnv(sb, { day: 1, month: 12, year: 2026 });
  const longSt = "SIÊU THỊ VIETTEL HNI23 ".repeat(5).trim();
  const longCust = "NGUYỄN THỊ KHÁCH HÀNG TÊN RẤT DÀI ĐỦ TÁM MƯƠI KÝ TỰ ĐỂ THỬ CẮT NGẮN ĐỘNG CHO ĐÚNG";
  const hdRef = "HNI23W84191201132134HFS_SPLIT_REF_20261201_99";
  const mp1 = "330135CM2612093959_EXTREME_LONG_MP_01";
  const cardTsv = [
    "NGÀY\tMÃ PHIẾU\tSIÊU THỊ\tTHU NGÂN\tKHÁCH HÀNG\tHĐ CÀ THẺ\tLOẠI THẺ\tTIỀN THU\tTIỀN CHI",
    `01/12/2026 14:30:05\t${mp1}\t${longSt}\t700101-Nguyễn Thu Trang Siêu Thị HNI23\t${longCust}\t${hdRef}\tTrả góp Payoo Online\t500000\t0`,
    `01/12/2026\tMP_PIPE_1\tHNI23 | 01\t700102-Lê Ngọc Toán\tCông ty ABC | CN Hà Nội\tHD_PIPE_1\tVNPay\t300000\t0`,
    "Tổng cộng\t\t\t\t\t\t\t800000\t0"
  ].join("\n");

  vm.runInContext(`uploadContext = { day: 1, type: "card", fileName: "card_extreme.tsv", fromFile: true };`, sb);
  sb.document.getElementById("reportPasteArea").value = cardTsv;
  await sb.processUploadedReport();

  const d = m.days[1];
  const extItem = d.cardItems.find(it => it.amount === 500000);
  assert.ok(extItem);
  assert.ok(extItem.detail.length <= 220);
  const ep = extItem.detail.split("|").map(s => s.trim());
  assert.equal(ep.length, 7);
  assert.equal(ep[1], mp1);
  assert.equal(ep[5], hdRef, "HĐ CÀ THẺ must stay unclipped including _99");
  assert.equal(ep[6], "Trả góp Payoo Online", "LOẠI THẺ must not be dropped");

  const pipeItem = d.cardItems.find(it => it.amount === 300000);
  assert.ok(pipeItem);
  assert.equal(pipeItem.detail.split("|").length, 7, "Literal '|' inside cells must be sanitized");
  const slip = sb.getStaffSlipCardLines(d, "vnpay", 1);
  assert.equal(slip[0].text, "MP_PIPE_1 • Công ty ABC / CN Hà Nội • HD_PIPE_1");

  // Generic layout (no THU NGÂN column) must prioritize MÃ PHIẾU, HĐ CÀ THẺ, LOẠI THẺ before long KHÁCH HÀNG
  const m2 = resetSandboxDayEnv(sb, { day: 2, month: 12, year: 2026 });
  const genericTsv = [
    "NGÀY\tMÃ PHIẾU\tSIÊU THỊ\tKHÁCH HÀNG\tHĐ CÀ THẺ\tLOẠI THẺ\tTIỀN THU",
    `02/12/2026\tMP_GEN_1\t${longSt}\t${longCust} 700102\t${hdRef}\tPayoo\t400000`
  ].join("\n");
  vm.runInContext(`uploadContext = { day: 2, type: "card", fileName: "card_gen.tsv", fromFile: true };`, sb);
  sb.document.getElementById("reportPasteArea").value = genericTsv;
  await sb.processUploadedReport();
  const genPool = m2.days[2].cardPool[0];
  assert.ok(genPool && genPool.detail.length <= 220);
  assert.ok(genPool.detail.includes("MP_GEN_1") && genPool.detail.includes(hdRef) && genPool.detail.includes("Payoo"));
});

test("31. mergeCardPoolInto deduplicates post-remap legacyId + newId collisions", () => {
  const m = resetSandboxDayEnv(sb, { day: 1, month: 12, year: 2026 });
  const d = m.days[1];
  d.cardPool = [
    { id: "c_legacy_1", key: "vnpay", owner: 1, ownerName: "Toán", amount: 500000, detail: "Old detail" },
    { id: "c_new_1", key: "vnpay", owner: 1, ownerName: "", amount: 500000, detail: "New detail" }
  ];
  const added = sb.mergeCardPoolInto(d, [
    { id: "c_new_1", _legacyId: "c_legacy_1", key: "vnpay", owner: 1, ownerName: "Toán", amount: 500000, detail: "New detail" }
  ]);
  assert.equal(added, 1);
  assert.equal(d.cardPool.length, 1);
  assert.equal(d.cardPool[0].id, "c_new_1");
  assert.equal(d.cardPool[0].ownerName, "Toán");
});

test("38. mergeCardPoolInto keeps owner/ownerName coherent and deduplicates d.cardItems after legacy ID remap", async () => {
  // 38a. Coherent owner/ownerName when merging legacy + new entries
  const m = resetSandboxDayEnv(sb, { day: 1, month: 12, year: 2026 });
  const d = m.days[1];
  d.cardPool = [
    { id: "c_legacy_2", key: "payoo", owner: -1, ownerName: "Tạm", amount: 300000, detail: "Old" },
    { id: "c_new_2", key: "payoo", owner: 1, ownerName: "Toán", amount: 300000, detail: "New" }
  ];
  sb.mergeCardPoolInto(d, [
    { id: "c_new_2", _legacyId: "c_legacy_2", key: "payoo", owner: 1, ownerName: "Toán", amount: 300000, detail: "New" }
  ]);
  assert.equal(d.cardPool.length, 1);
  assert.equal(d.cardPool[0].owner, 1);
  assert.equal(d.cardPool[0].ownerName, "Toán", "Unassigned legacy ownerName must NOT bleed onto matched owner");

  // Two distinct owners: non-legacy entry wins coherently for BOTH owner and ownerName regardless of order
  const m2 = resetSandboxDayEnv(sb, { day: 2, month: 12, year: 2026 });
  const d2 = m2.days[2];
  d2.cardPool = [
    { id: "c_legacy_3", key: "payoo", owner: 1, ownerName: "Toán", amount: 300000, detail: "Old" },
    { id: "c_new_3", key: "payoo", owner: 4, ownerName: "Đức Anh", amount: 300000, detail: "New" }
  ];
  sb.mergeCardPoolInto(d2, [
    { id: "c_new_3", _legacyId: "c_legacy_3", key: "payoo", owner: 4, ownerName: "Đức Anh", amount: 300000, detail: "New" }
  ]);
  assert.equal(d2.cardPool.length, 1);
  assert.equal(d2.cardPool[0].owner, 4);
  assert.equal(d2.cardPool[0].ownerName, "Đức Anh");

  // 38b. d.cardItems deduplicated after legacyId -> newId remap (keeps entry that originally had newId)
  d2.cardItems = [
    { id: "c_legacy_3", key: "payoo", staffIdx: 4, amount: 300000, detail: "Old" },
    { id: "c_new_3", key: "payoo", staffIdx: 1, amount: 300000, detail: "New" }
  ];
  sb.mergeCardPoolInto(d2, [
    { id: "c_new_3", _legacyId: "c_legacy_3", key: "payoo", owner: 1, ownerName: "Toán", amount: 300000, detail: "New" }
  ]);
  assert.equal(d2.cardItems.length, 1, "d.cardItems must collapse duplicate remapped IDs");
  assert.equal(d2.cardItems[0].id, "c_new_3");
  assert.equal(d2.cardItems[0].staffIdx, 1);
});

test("41. Card legacy ID remap: earliest cardClaims ts, single-entry owner=-1 cardPool update without overwriting owner>=0, and partial <9-slot reconcile consistency", async () => {
  // Compute real newId & legacyId using a long SIÊU THỊ Payoo 300k row
  const mId = resetSandboxDayEnv(sb, { day: 1, month: 12, year: 2026 });
  const longSt = "HNI23 - SIÊU THỊ VIETTEL HÀ NỘI ĐỊA CHỈ DÀI ĐỂ TẠO CHÊNH LỆCH LEGACY ID 2026";
  const singleCardRow = `01/12/2026\tMP_REMAP_1\t${longSt}\t700102-Lê Ngọc Toán\tKhách hàng Test\tHD_REMAP_1\tPayoo\t300000\t0`;
  const singleCardTsv = [
    "NGÀY\tMÃ PHIẾU\tSIÊU THỊ\tTHU NGÂN\tKHÁCH HÀNG\tHĐ CÀ THẺ\tLOẠI THẺ\tTIỀN THU\tTIỀN CHI",
    singleCardRow
  ].join("\n");
  vm.runInContext(`uploadContext = { day: 1, type: "card", fileName: "card_id.tsv", fromFile: true };`, sb);
  sb.document.getElementById("reportPasteArea").value = singleCardTsv;
  await sb.processUploadedReport();
  const realNewId = mId.days[1].cardItems[0].id;
  const colsTmp = sb.splitReportLine(singleCardRow);
  const legDetail = colsTmp.filter((_, ci) => ci !== 7 && String(colsTmp[ci] || "").trim()).join(" | ").slice(0, 180);
  const realLegacyId = "c_" + sb.sha256Hex(`payoo|300000|${sb.stripAccentsVN(legDetail).replace(/\s+/g, " ").trim()}`).slice(0, 16);
  assert.notEqual(realLegacyId, realNewId);

  // 41a. d.cardClaims earliest ts retained in commitImportPayload (including ts: 0)
  const mA = resetSandboxDayEnv(sb, { day: 1, month: 12, year: 2026 });
  const dA = mA.days[1];
  dA.cardClaims[0] = [
    { id: realNewId, from: 1, ts: 2000 },
    { id: realLegacyId, from: 1, ts: 1000 }
  ];
  dA.cardClaims[2] = [{ id: realNewId, from: 1, ts: 1500 }];
  vm.runInContext(`uploadContext = { day: 1, type: "card", fileName: "card_claims.tsv", fromFile: true };`, sb);
  sb.document.getElementById("reportPasteArea").value = singleCardTsv;
  await sb.processUploadedReport();
  assert.equal(dA.cardClaims[0].length, 1);
  assert.equal(dA.cardClaims[0][0].id, realNewId);
  assert.equal(dA.cardClaims[0][0].ts, 1000);
  assert.deepEqual(sb.getPendingCardAdjByStaff(dA), [300000, -300000, 0, 0, 0, 0, 0, 0, 0]);

  const mZero = resetSandboxDayEnv(sb, { day: 2, month: 12, year: 2026 });
  const dZero = mZero.days[2];
  dZero.cardClaims[0] = [
    { id: realNewId, from: 1, ts: 2000 },
    { id: realLegacyId, from: 1, ts: 0 }
  ];
  sb.mergeCardPoolInto(dZero, [{ id: realNewId, _legacyId: realLegacyId, key: "payoo", owner: 1, ownerName: "Toán", amount: 300000, detail: "New" }]);
  assert.equal(dZero.cardClaims[0].length, 1);
  assert.equal(dZero.cardClaims[0][0].ts, 0, "ts: 0 must beat ts: 2000");

  // 41b. Single-entry d.cardPool owner: -1 update & owner >= 0 protection
  const mB = resetSandboxDayEnv(sb, { day: 1, month: 12, year: 2026 });
  const dB = mB.days[1];
  dB.cardPool = [
    { id: "c_legacy_only", key: "payoo", owner: -1, ownerName: "Tạm", amount: 300000, detail: "Old" },
    { id: "c_same_1", key: "payoo", owner: -1, ownerName: "Tạm", amount: 300000, detail: "Old Same" },
    { id: "c_owned_0", key: "payoo", owner: 0, ownerName: "Phương", amount: 300000, detail: "Keep Owner" }
  ];
  const addedB = sb.mergeCardPoolInto(dB, [
    { id: "c_new_only", _legacyId: "c_legacy_only", key: "payoo", owner: 1, ownerName: "Toán", amount: 300000, detail: "New" },
    { id: "c_same_1", key: "payoo", owner: 1, ownerName: "Toán", amount: 300000, detail: "New Same" },
    { id: "c_owned_0", key: "payoo", owner: 1, ownerName: "Toán", amount: 300000, detail: "Keep Owner" }
  ]);
  assert.equal(addedB, 2, "1 migrated legacy + 1 updated same-ID owner=-1 entry");
  assert.deepEqual({ ...dB.cardPool.find(x => x.id === "c_new_only") }, { id: "c_new_only", key: "payoo", owner: 1, ownerName: "Toán", amount: 300000, detail: "New" });
  assert.deepEqual({ ...dB.cardPool.find(x => x.id === "c_same_1") }, { id: "c_same_1", key: "payoo", owner: 1, ownerName: "Toán", amount: 300000, detail: "New Same" });
  assert.equal(dB.cardPool.find(x => x.id === "c_owned_0").owner, 0);
  assert.equal(dB.cardPool.find(x => x.id === "c_owned_0").ownerName, "Phương");

  // 41c. Partial <9-slot reconcile with pre-existing [legacy(4), new(1)] duplicates
  const mC = resetSandboxDayEnv(sb, { day: 1, month: 12, year: 2026 });
  const dC = mC.days[1];
  dC.vals.payoo[4] = 300000;
  dC.vals.payoo[1] = 0;
  dC.cardItems = [
    { id: realLegacyId, key: "payoo", staffIdx: 4, amount: 300000, detail: "Old" },
    { id: realNewId, key: "payoo", staffIdx: 1, amount: 300000, detail: "New" }
  ];
  vm.runInContext(`uploadContext = { day: 1, type: "card", fileName: "card_partial.tsv", fromFile: true };`, sb);
  sb.document.getElementById("reportPasteArea").value = singleCardTsv;
  await sb.processUploadedReport();
  assert.ok(vm.runInContext("pendingManagerReconcileState !== null", sb));
  sb.applyManagerReconcileSelection(); // slot 1 checked ("new"), slot 4 unchecked ("diff")
  assert.equal(dC.vals.payoo[1], 300000);
  assert.equal(dC.vals.payoo[4], 0);
  assert.equal(dC.cardItems.length, 1);
  assert.equal(dC.cardItems[0].id, realNewId);
  assert.equal(dC.cardItems[0].staffIdx, 1);

  // Variant with additional item on unselected slot 4 + undoDayImport verification
  const mC2 = resetSandboxDayEnv(sb, { day: 1, month: 12, year: 2026 });
  const dC2 = mC2.days[1];
  dC2.vals.payoo[4] = 500000;
  dC2.vals.payoo[1] = 0;
  dC2.cardItems = [
    { id: realLegacyId, key: "payoo", staffIdx: 4, amount: 300000, detail: "Old" },
    { id: "c_other_4", key: "payoo", staffIdx: 4, amount: 200000, detail: "Other 4" },
    { id: realNewId, key: "payoo", staffIdx: 1, amount: 300000, detail: "New" }
  ];
  sb.document.getElementById("reportPasteArea").value = singleCardTsv;
  await sb.processUploadedReport();
  sb.applyManagerReconcileSelection();
  assert.equal(dC2.vals.payoo[4], 200000);
  assert.equal(dC2.vals.payoo[1], 300000);
  assert.equal(dC2.cardItems.length, 2);
  await sb.undoDayImport(1);
  assert.equal(dC2.vals.payoo[4], 500000);
  assert.equal(dC2.cardItems.length, 3);

  // Approved claim + re-import cycle preserves reassigned owner without double count
  const mC3 = resetSandboxDayEnv(sb, { day: 1, month: 12, year: 2026 });
  const dC3 = mC3.days[1];
  dC3.vals.payoo[0] = 300000;
  dC3.cardItems = [{ id: realLegacyId, key: "payoo", staffIdx: 0, amount: 300000, detail: "Approved to slot 0" }];
  vm.runInContext(`uploadContext = { day: 1, type: "card", fileName: "card_reimp.tsv", fromFile: true };`, sb);
  sb.document.getElementById("reportPasteArea").value = singleCardTsv;
  await sb.processUploadedReport();
  const chk0 = sb.document.querySelector('.mgr-reconcile-chk[data-sidx="0"]');
  const chk1 = sb.document.querySelector('.mgr-reconcile-chk[data-sidx="1"]');
  if (chk0) chk0.checked = true;
  if (chk1) chk1.checked = true;
  sb.applyManagerReconcileSelection();
  assert.equal(dC3.vals.payoo[0], 300000);
  assert.equal(dC3.vals.payoo[1], 0);
  assert.equal(dC3.cardItems.length, 1);
  assert.equal(dC3.cardItems[0].staffIdx, 0);
});

test("48. mergeCardPoolInto & Staff 0-row Card upload persistence: saveDB, pullMySharedReports outcome, and >120KB batch status", async () => {
  // Compute real newId & legacyId for Toán 300k Payoo row
  const { td, tm, ty, ddmmyyyy } = getVnToday(sb);
  const longSt = "HNI23 - SIÊU THỊ VIETTEL HÀ NỘI ĐỊA CHỈ DÀI ĐỂ TẠO CHÊNH LỆCH LEGACY ID 2026";
  const singleCardRow = `${ddmmyyyy}\tMP_S0_1\t${longSt}\t700102-Lê Ngọc Toán\tKhách hàng Test\tHD_S0_1\tPayoo\t300000\t0`;
  const singleCardTsv = [
    "NGÀY\tMÃ PHIẾU\tSIÊU THỊ\tTHU NGÂN\tKHÁCH HÀNG\tHĐ CÀ THẺ\tLOẠI THẺ\tTIỀN THU\tTIỀN CHI",
    singleCardRow
  ].join("\n");

  const mId = resetSandboxDayEnv(sb, { day: td, month: tm, year: ty });
  vm.runInContext(`uploadContext = { day: ${td}, type: "card", fileName: "card_id.tsv", fromFile: true };`, sb);
  sb.document.getElementById("reportPasteArea").value = singleCardTsv;
  await sb.processUploadedReport();
  const newId = mId.days[td].cardItems[0].id;
  const newDetail = mId.days[td].cardItems[0].detail;
  const colsTmp = sb.splitReportLine(singleCardRow);
  const legDetail = colsTmp.filter((_, ci) => ci !== 7 && String(colsTmp[ci] || "").trim()).join(" | ").slice(0, 180);
  const legacyId = "c_" + sb.sha256Hex(`payoo|300000|${sb.stripAccentsVN(legDetail).replace(/\s+/g, " ").trim()}`).slice(0, 16);
  assert.notEqual(legacyId, newId);

  // 48a. Direct mergeCardPoolInto returns 1 when only cardItems/cardClaims mutate, then 0 on clean call
  const mA = resetSandboxDayEnv(sb, { day: td, month: tm, year: ty });
  const dA = mA.days[td];
  dA.cardPool = [{ id: newId, key: "payoo", owner: 1, ownerName: "Toán", amount: 300000, detail: newDetail }];
  dA.cardItems = [{ id: legacyId, key: "payoo", staffIdx: 1, amount: 300000, detail: "Old" }];
  dA.cardClaims[0] = [{ id: legacyId, from: 1, ts: 1000 }];
  const incomingArr = [{ id: newId, _legacyId: legacyId, key: "payoo", owner: 1, ownerName: "Toán", amount: 300000, detail: newDetail }];
  assert.equal(sb.mergeCardPoolInto(dA, incomingArr), 1);
  assert.equal(dA.cardItems[0].id, newId);
  assert.equal(dA.cardClaims[0][0].id, newId);
  assert.equal(sb.mergeCardPoolInto(dA, incomingArr), 0);

  // 48b. pullMySharedReports (fromShared: true) remaps cardItems/cardClaims, saves DB, sets reconciled_only & info alert
  const mB = resetSandboxDayEnv(sb, { day: td, month: tm, year: ty });
  const dB = mB.days[td];
  dB.cardPool = [{ id: newId, key: "payoo", owner: 1, ownerName: "Toán", amount: 300000, detail: newDetail }];
  dB.cardItems = [{ id: legacyId, key: "payoo", staffIdx: 1, amount: 300000, detail: "Old" }];
  dB.cardClaims[0] = [{ id: legacyId, from: 1, ts: 1000 }];
  dB.sharedReports.card = { text: singleCardTsv, fileName: "card_shared.tsv", uploadedAt: sb.Date.now(), by: "Toán" };
  vm.runInContext(`cloudUser = { uid: "u0", email: "phuong@hni23.vn" }; cloudServerRole = "staff"; cloudStaffPinnedSlot = 0;`, sb);

  await sb.pullMySharedReports(td, ["card"]);
  assert.equal(dB.cardItems[0].id, newId);
  assert.equal(dB.cardClaims[0][0].id, newId);
  assert.ok(sb.__saveDBCalls.length >= 1, "saveDB must be called after cardItems/cardClaims remap");
  assert.equal(vm.runInContext("lastUploadCommitOutcome", sb), "reconciled_only");
  assert.ok(sb.__alertHistory.some(a => a.includes("đã cập nhật danh sách chung (không có số riêng của bạn)")));
  assert.equal(sb.__alertHistory.some(a => a.includes("đã điền số vào cột của bạn")), false);

  // Second pull on clean state is a true no-op
  sb.__saveDBCalls.length = 0;
  sb.__alertHistory.length = 0;
  await sb.pullMySharedReports(td, ["card"]);
  assert.equal(sb.__saveDBCalls.length, 0);
  assert.equal(vm.runInContext("lastUploadCommitOutcome", sb), "none");

  // 48c. processSmartMultiFiles with >120KB 0-row Card file (sharedReportDraft === null)
  const mC = resetSandboxDayEnv(sb, { day: td, month: tm, year: ty });
  const dC = mC.days[td];
  dC.cardPool = [{ id: newId, key: "payoo", owner: 1, ownerName: "Toán", amount: 300000, detail: newDetail }];
  dC.cardItems = [{ id: legacyId, key: "payoo", staffIdx: 1, amount: 300000, detail: "Old" }];
  dC.cardClaims[0] = [{ id: legacyId, from: 1, ts: 1000 }];
  vm.runInContext(`cloudUser = { uid: "u0", email: "phuong@hni23.vn" }; cloudServerRole = "staff"; cloudStaffPinnedSlot = 0;`, sb);

  const padRow = `${ddmmyyyy}\tMP_PAD\t330135\tToán\tKH\tHD_PAD\tNoCard\t0\t0`;
  const bigCardTsv = [singleCardTsv, ...Array(2600).fill(padRow)].join("\n");
  assert.ok(bigCardTsv.length > 120000, "Payload must exceed SHARED_REPORT_TEXT_CAP (120KB)");

  const batchRes = await sb.processSmartMultiFiles(td, [
    new File([bigCardTsv], "card_big.tsv"),
    new File(["random\tcol\n1\t2"], "other.txt")
  ]);
  const cardBatchRes = batchRes.find(r => r.name === "card_big.tsv");
  assert.ok(cardBatchRes && cardBatchRes.status === "info", `Expected status='info', got ${JSON.stringify(cardBatchRes)}`);
  assert.equal(dC.cardItems[0].id, newId);
  assert.equal(dC.cardClaims[0][0].id, newId);
  assert.ok(sb.__saveDBCalls.length >= 1, "saveDB must be called on >120KB Staff 0-row Card remap");
});

test("51. Partial <9-slot Card Reconcile preserves unchecked ok owner slot on cross-slot [legacy(1), new(4)] & [new(4), legacy(1)] duplicates", async () => {
  const longSt = "HNI23 - SIÊU THỊ VIETTEL HÀ NỘI ĐỊA CHỈ DÀI ĐỂ TẠO CHÊNH LỆCH LEGACY ID 2026";
  const row = `01/12/2026\tMP_BUG_1\t${longSt}\t700102-Lê Ngọc Toán\tKhách hàng Test\tHD_BUG_1\tPayoo\t300000\t0`;
  const tsv = [
    "NGÀY\tMÃ PHIẾU\tSIÊU THỊ\tTHU NGÂN\tKHÁCH HÀNG\tHĐ CÀ THẺ\tLOẠI THẺ\tTIỀN THU\tTIỀN CHI",
    row
  ].join("\n");

  const mId = resetSandboxDayEnv(sb, { day: 1, month: 12, year: 2026 });
  vm.runInContext(`uploadContext = { day: 1, type: "card", fileName: "card_id_51.tsv", fromFile: true };`, sb);
  sb.document.getElementById("reportPasteArea").value = tsv;
  await sb.processUploadedReport();
  const realNewId = mId.days[1].cardItems[0].id;
  const colsTmp = sb.splitReportLine(row);
  const legDetail = colsTmp.filter((_, ci) => ci !== 7 && String(colsTmp[ci] || "").trim()).join(" | ").slice(0, 180);
  const realLegacyId = "c_" + sb.sha256Hex(`payoo|300000|${sb.stripAccentsVN(legDetail).replace(/\s+/g, " ").trim()}`).slice(0, 16);
  assert.notEqual(realLegacyId, realNewId);

  for (const order of ["legacy_first", "new_first"]) {
    const dayNum = 1;
    const m = resetSandboxDayEnv(sb, { day: dayNum, month: 12, year: 2026 });
    const d = m.days[dayNum];
    d.vals.payoo[1] = 300000;
    d.vals.payoo[4] = 300000;
    const legEntry = { id: realLegacyId, key: "payoo", staffIdx: 1, amount: 300000, detail: "Old on 1" };
    const newEntry = { id: realNewId, key: "payoo", staffIdx: 4, amount: 300000, detail: "New on 4" };
    d.cardItems = order === "legacy_first" ? [legEntry, newEntry] : [newEntry, legEntry];

    vm.runInContext(`uploadContext = { day: ${dayNum}, type: "card", fileName: "card_51_${order}.tsv", fromFile: true };`, sb);
    sb.document.getElementById("reportPasteArea").value = tsv;
    await sb.processUploadedReport();

    assert.ok(vm.runInContext("pendingManagerReconcileState !== null", sb), order);
    const chk1 = sb.document.querySelector('.mgr-reconcile-chk[data-sidx="1"]');
    const chk4 = sb.document.querySelector('.mgr-reconcile-chk[data-sidx="4"]');
    assert.equal(chk1.dataset.status, "ok", order);
    assert.equal(chk1.disabled, true, order);
    assert.equal(chk4.dataset.status, "diff", order);

    chk4.checked = true;
    sb.applyManagerReconcileSelection();

    assert.equal(d.vals.payoo[1], 300000, `${order}: unchecked ok slot 1 must remain 300,000`);
    assert.equal(d.vals.payoo[4], 0, `${order}: checked diff slot 4 must become 0`);
    assert.equal(d.cardItems.length, 1, order);
    assert.equal(d.cardItems[0].id, realNewId, order);
    assert.equal(d.cardItems[0].staffIdx, 1, order);
    assert.equal(d.cardItems[0].amount, 300000, order);

    await sb.undoDayImport(dayNum);
    assert.equal(d.vals.payoo[1], 300000, `${order}: undoDayImport slot 1`);
    assert.equal(d.vals.payoo[4], 300000, `${order}: undoDayImport slot 4`);
    assert.equal(d.cardItems.length, 2, `${order}: undoDayImport restores both items`);
  }
});

test("54. Card Reconcile + Duplicate Collapse + Reassignment Matrix (iter6_chal2 #1/#2 & iter6_chal1 #5)", async () => {
  const longSt = "HNI23 - SIÊU THỊ VIETTEL HÀ NỘI ĐỊA CHỈ DÀI ĐỂ TẠO CHÊNH LỆCH LEGACY ID 2026";
  const hdr = "NGÀY\tMÃ PHIẾU\tSIÊU THỊ\tTHU NGÂN\tKHÁCH HÀNG\tHĐ CÀ THẺ\tLOẠI THẺ\tTIỀN THU\tTIỀN CHI";
  const mkRow = (mp, staffCol, hd, cardType, thu, chi = 0) =>
    `01/12/2026\t${mp}\t${longSt}\t${staffCol}\tKhách hàng Test\t${hd}\t${cardType}\t${thu}\t${chi}`;
  const computeIds = async (rowStr, key, amt) => {
    const mTmp = resetSandboxDayEnv(sb, { day: 1, month: 12, year: 2026 });
    vm.runInContext(`uploadContext = { day: 1, type: "card", fileName: "card_id_tmp.tsv", fromFile: true };`, sb);
    sb.document.getElementById("reportPasteArea").value = `${hdr}\n${rowStr}`;
    await sb.processUploadedReport();
    const newId = mTmp.days[1].cardItems[0].id;
    const detail = mTmp.days[1].cardItems[0].detail;
    const colsTmp = sb.splitReportLine(rowStr);
    const thuTmp = Math.round(sb.parseNumberVN(colsTmp[7]) || 0);
    const skipCol = thuTmp !== 0 ? 7 : 8;
    const legDetail = colsTmp.filter((_, ci) => ci !== skipCol && String(colsTmp[ci] || "").trim()).join(" | ").slice(0, 180);
    const legacyId = "c_" + sb.sha256Hex(`${key}|${amt}|${sb.stripAccentsVN(legDetail).replace(/\s+/g, " ").trim()}`).slice(0, 16);
    assert.notEqual(legacyId, newId);
    return { newId, legacyId, detail };
  };

  const rowToan = mkRow("MP_54_1", "700102-Lê Ngọc Toán", "HD_54_1", "Payoo", 300000);
  const tsvToan = `${hdr}\n${rowToan}`;
  const { newId, legacyId, detail: detailToan } = await computeIds(rowToan, "payoo", 300000);

  // 54a (#1). Natural managerDecideCardClaim Repro A, C3c, C4c, & C7b (Staff 0)
  {
    const m = resetSandboxDayEnv(sb, { day: 1, month: 12, year: 2026 });
    const d = m.days[1];
    d.cardItems = [{ id: legacyId, key: "payoo", staffIdx: 1, amount: 300000, detail: "Old on 1" }];
    d.cardPool = [{ id: newId, key: "payoo", owner: 1, ownerName: "Toán", amount: 300000, detail: detailToan }];
    d.cardClaims = Array.from({ length: 9 }, () => []);
    d.cardClaims[0] = [{ id: newId, from: 1, ts: 1000 }];
    await sb.managerDecideCardClaim(1, 0, newId, true, true);
    assert.equal(d.vals.payoo[0], 300000);
    assert.equal(d.vals.payoo[1], 0);
    assert.equal(d.cardItems.length, 2);

    vm.runInContext(`uploadContext = { day: 1, type: "card", fileName: "card_54a_repro.tsv", fromFile: true };`, sb);
    sb.document.getElementById("reportPasteArea").value = tsvToan;
    await sb.processUploadedReport();
    sb.applyManagerReconcileSelection();
    assert.equal(d.vals.payoo[0], 300000);
    assert.equal(d.vals.payoo[1], 0);
    assert.deepEqual(Array.from(d.cardItems, it => [it.id, it.staffIdx]), [[newId, 0]]);
    await sb.undoDayImport(1);
    assert.equal(d.cardItems.length, 2);
  }

  {
    // C3c: [new(4), legacy(1)], incoming slot 1, checked [1]
    const m = resetSandboxDayEnv(sb, { day: 1, month: 12, year: 2026 });
    const d = m.days[1];
    d.vals.payoo[4] = 300000;
    d.cardItems = [
      { id: newId, key: "payoo", staffIdx: 4, amount: 300000, detail: "New on 4" },
      { id: legacyId, key: "payoo", staffIdx: 1, amount: 300000, detail: "Old on 1" }
    ];
    vm.runInContext(`uploadContext = { day: 1, type: "card", fileName: "card_54a_c3c.tsv", fromFile: true };`, sb);
    sb.document.getElementById("reportPasteArea").value = tsvToan;
    await sb.processUploadedReport();
    sb.applyManagerReconcileSelection();
    assert.equal(d.vals.payoo[4], 300000);
    assert.equal(d.vals.payoo[1], 0);
    assert.deepEqual(Array.from(d.cardItems, it => [it.id, it.staffIdx]), [[newId, 4]]);
  }

  {
    // C4c: VNPay 500,000 [legacy(1), new(3)], incoming slot 1, checked [1]
    const rowVn = mkRow("MP_54_VN", "700102-Lê Ngọc Toán", "HD_54_VN", "VNPay", 500000);
    const { newId: vnNew, legacyId: vnLeg } = await computeIds(rowVn, "vnpay", 500000);
    const m = resetSandboxDayEnv(sb, { day: 1, month: 12, year: 2026 });
    const d = m.days[1];
    d.vals.vnpay[3] = 500000;
    d.cardItems = [
      { id: vnLeg, key: "vnpay", staffIdx: 1, amount: 500000, detail: "Old VN 1" },
      { id: vnNew, key: "vnpay", staffIdx: 3, amount: 500000, detail: "New VN 3" }
    ];
    vm.runInContext(`uploadContext = { day: 1, type: "card", fileName: "card_54a_c4c.tsv", fromFile: true };`, sb);
    sb.document.getElementById("reportPasteArea").value = `${hdr}\n${rowVn}`;
    await sb.processUploadedReport();
    sb.applyManagerReconcileSelection();
    assert.equal(d.vals.vnpay[3], 500000);
    assert.equal(d.vals.vnpay[1], 0);
    assert.deepEqual(Array.from(d.cardItems, it => [it.id, it.staffIdx]), [[vnNew, 3]]);
  }

  {
    // C7b: Staff 0 mode ([legacy(0), new(4)] w/ inc 0; [legacy(4), new(0)] w/ inc 4 + extra 0)
    const { td, tm, ty, ddmmyyyy } = getVnToday(sb);
    const mkTodayRow = (mp, staffCol, hd, cardType, thu, chi = 0) =>
      `${ddmmyyyy}\t${mp}\t${longSt}\t${staffCol}\tKhách hàng Test\t${hd}\t${cardType}\t${thu}\t${chi}`;
    const computeTodayIds = async (rowStr, key, amt) => {
      const mTmp = resetSandboxDayEnv(sb, { day: td, month: tm, year: ty });
      vm.runInContext(`uploadContext = { day: ${td}, type: "card", fileName: "card_id_td.tsv", fromFile: true };`, sb);
      sb.document.getElementById("reportPasteArea").value = `${hdr}\n${rowStr}`;
      await sb.processUploadedReport();
      const newIdT = mTmp.days[td].cardItems[0].id;
      const colsTmp = sb.splitReportLine(rowStr);
      const legDetail = colsTmp.filter((_, ci) => ci !== 7 && String(colsTmp[ci] || "").trim()).join(" | ").slice(0, 180);
      const legacyIdT = "c_" + sb.sha256Hex(`${key}|${amt}|${sb.stripAccentsVN(legDetail).replace(/\s+/g, " ").trim()}`).slice(0, 16);
      assert.notEqual(legacyIdT, newIdT);
      return { newId: newIdT, legacyId: legacyIdT };
    };

    const rowPhuong = mkTodayRow("MP_54_1", "842100-Đinh Thanh Phương", "HD_54_1", "Payoo", 300000);
    const { newId: pNew, legacyId: pLeg } = await computeTodayIds(rowPhuong, "payoo", 300000);
    const m1 = resetSandboxDayEnv(sb, { day: td, month: tm, year: ty });
    const d1 = m1.days[td];
    d1.vals.payoo[4] = 300000;
    d1.cardItems = [
      { id: pLeg, key: "payoo", staffIdx: 0, amount: 300000, detail: "Old on 0" },
      { id: pNew, key: "payoo", staffIdx: 4, amount: 300000, detail: "New on 4" }
    ];
    vm.runInContext(`cloudUser = { uid: "u0", email: "phuong@hni23.vn" }; cloudServerRole = "staff"; cloudStaffPinnedSlot = 0;`, sb);
    vm.runInContext(`uploadContext = { day: ${td}, type: "card", fileName: "card_54a_c7b_1.tsv", fromFile: true };`, sb);
    sb.document.getElementById("reportPasteArea").value = `${hdr}\n${rowPhuong}`;
    await sb.processUploadedReport();
    assert.equal(vm.runInContext("lastUploadCommitOutcome", sb), "committed");
    assert.equal(d1.vals.payoo[0], 0);
    assert.equal(d1.vals.payoo[4], 300000);
    assert.deepEqual(Array.from(d1.cardItems, it => [it.id, it.staffIdx]), [[pNew, 4]]);

    const rowAnh = mkTodayRow("MP_54_1", "700103-Nguyễn Đức Anh", "HD_54_1", "Payoo", 300000);
    const { newId: aNew, legacyId: aLeg } = await computeTodayIds(rowAnh, "payoo", 300000);
    const rowPhuongVn = mkTodayRow("MP_54_PVN", "842100-Đinh Thanh Phương", "HD_54_PVN", "VNPay", 100000);
    const { newId: pVnNew } = await computeTodayIds(rowPhuongVn, "vnpay", 100000);
    const m2 = resetSandboxDayEnv(sb, { day: td, month: tm, year: ty });
    const d2 = m2.days[td];
    d2.vals.payoo[0] = 300000;
    d2.cardItems = [
      { id: aLeg, key: "payoo", staffIdx: 4, amount: 300000, detail: "Old on 4" },
      { id: aNew, key: "payoo", staffIdx: 0, amount: 300000, detail: "New on 0" }
    ];
    vm.runInContext(`cloudUser = { uid: "u0", email: "phuong@hni23.vn" }; cloudServerRole = "staff"; cloudStaffPinnedSlot = 0;`, sb);
    vm.runInContext(`uploadContext = { day: ${td}, type: "card", fileName: "card_54a_c7b_2.tsv", fromFile: true };`, sb);
    sb.document.getElementById("reportPasteArea").value = `${hdr}\n${rowAnh}\n${rowPhuongVn}`;
    await sb.processUploadedReport();
    assert.equal(vm.runInContext("lastUploadCommitOutcome", sb), "committed");
    assert.equal(d2.vals.payoo[0], 300000);
    assert.equal(d2.vals.payoo[4], 0);
    assert.equal(d2.vals.vnpay[0], 100000);
    assert.deepEqual(Array.from(d2.cardItems, it => [it.id, it.staffIdx]), [[pVnNew, 0], [aNew, 0]]);

    const m3 = resetSandboxDayEnv(sb, { day: td, month: tm, year: ty });
    const d3 = m3.days[td];
    d3.vals.payoo[0] = 300000;
    d3.cardItems = [
      { id: aLeg, key: "payoo", staffIdx: 4, amount: 300000, detail: "Old on 4" },
      { id: aNew, key: "payoo", staffIdx: 0, amount: 300000, detail: "New on 0" }
    ];
    vm.runInContext(`cloudUser = { uid: "u0", email: "phuong@hni23.vn" }; cloudServerRole = "staff"; cloudStaffPinnedSlot = 0;`, sb);
    vm.runInContext(`uploadContext = { day: ${td}, type: "card", fileName: "card_54a_c7b_3.tsv", fromFile: true };`, sb);
    sb.document.getElementById("reportPasteArea").value = `${hdr}\n${rowAnh}`;
    await sb.processUploadedReport();
    assert.equal(vm.runInContext("lastUploadCommitOutcome", sb), "reconciled_only");
    assert.equal(d3.vals.payoo[0], 300000);
    assert.equal(d3.vals.payoo[4], 0);
    assert.deepEqual(Array.from(d3.cardItems, it => [it.id, it.staffIdx]), [[aNew, 0]]);
  }

  // 54b (iter6_chal1 #5 + Corner Case D)
  {
    const rowDucAnh = mkRow("MP_54_DA", "700103-Nguyễn Đức Anh", "HD_54_DA", "Payoo", 300000);
    const { newId: daNew, legacyId: daLeg } = await computeIds(rowDucAnh, "payoo", 300000);
    for (const order of ["legacy_first", "new_first"]) {
      const m = resetSandboxDayEnv(sb, { day: 1, month: 12, year: 2026 });
      const d = m.days[1];
      d.vals.payoo[1] = 300000;
      d.vals.payoo[4] = 600000;
      const legE = { id: daLeg, key: "payoo", staffIdx: 1, amount: 300000, detail: "Old on 1" };
      const newE = { id: daNew, key: "payoo", staffIdx: 4, amount: 300000, detail: "New on 4" };
      d.cardItems = order === "legacy_first" ? [legE, newE] : [newE, legE];

      vm.runInContext(`uploadContext = { day: 1, type: "card", fileName: "card_54b_${order}.tsv", fromFile: true };`, sb);
      sb.document.getElementById("reportPasteArea").value = `${hdr}\n${rowDucAnh}`;
      await sb.processUploadedReport();
      const chk1 = sb.document.querySelector('.mgr-reconcile-chk[data-sidx="1"]');
      const chk4 = sb.document.querySelector('.mgr-reconcile-chk[data-sidx="4"]');
      assert.equal(chk1.checked, false, order);
      chk4.checked = true;
      sb.applyManagerReconcileSelection();
      assert.equal(d.vals.payoo[1], 300000, `${order}: unchecked diff slot 1 must remain 300,000`);
      assert.equal(d.vals.payoo[4], 300000, `${order}: checked slot 4 becomes 300,000`);
      assert.deepEqual(Array.from(d.cardItems, it => [it.id, it.staffIdx]), [[daNew, 4]], order);
      await sb.undoDayImport(1);
      assert.equal(d.vals.payoo[1], 300000, order);
      assert.equal(d.vals.payoo[4], 600000, order);
      assert.equal(d.cardItems.length, 2, order);
    }

    // Corner Case D: extra item raises finalW > preW while preW === keptW
    const rowOther4 = mkRow("MP_54_O4", "700103-Nguyễn Đức Anh", "HD_54_O4", "Payoo", 200000);
    const { newId: o4New } = await computeIds(rowOther4, "payoo", 200000);
    const rowExtra4 = mkRow("MP_54_E4", "700103-Nguyễn Đức Anh", "HD_54_E4", "Payoo", 100000);
    const mD = resetSandboxDayEnv(sb, { day: 1, month: 12, year: 2026 });
    const dD = mD.days[1];
    dD.vals.payoo[1] = 300000;
    dD.vals.payoo[4] = 500000;
    dD.cardItems = [
      { id: daLeg, key: "payoo", staffIdx: 1, amount: 300000, detail: "Old on 1" },
      { id: daNew, key: "payoo", staffIdx: 4, amount: 300000, detail: "New on 4" },
      { id: o4New, key: "payoo", staffIdx: 4, amount: 200000, detail: "Other on 4" }
    ];
    vm.runInContext(`uploadContext = { day: 1, type: "card", fileName: "card_54b_cornerD.tsv", fromFile: true };`, sb);
    sb.document.getElementById("reportPasteArea").value = `${hdr}\n${rowDucAnh}\n${rowOther4}\n${rowExtra4}`;
    await sb.processUploadedReport();
    sb.document.querySelector('.mgr-reconcile-chk[data-sidx="4"]').checked = true;
    sb.applyManagerReconcileSelection();
    assert.equal(dD.vals.payoo[1], 300000, "Corner Case D must not deduct unchecked slot 1");
    assert.equal(dD.vals.payoo[4], 600000);
  }

  // 54c (#2). Manager clear in Reconcile Modal: C3b, Check 1, & [legacy(1), new(0)] C3b variant
  {
    const rowVn0 = mkRow("MP_54_VN0", "842100-Đinh Thanh Phương", "HD_54_VN0", "VNPay", 150000);
    const { newId: vn0New } = await computeIds(rowVn0, "vnpay", 150000);
    // C3b: slot 1 "ok" disabled (300k), slot 0 checked (payoo 300k -> vnpay 150k)
    const m = resetSandboxDayEnv(sb, { day: 1, month: 12, year: 2026 });
    const d = m.days[1];
    d.vals.payoo[0] = 300000;
    d.vals.payoo[1] = 300000;
    d.cardItems = [
      { id: newId, key: "payoo", staffIdx: 0, amount: 300000, detail: "New on 0" },
      { id: "c_other_1", key: "payoo", staffIdx: 1, amount: 300000, detail: "Other 1" }
    ];
    vm.runInContext(`uploadContext = { day: 1, type: "card", fileName: "card_54c_c3b.tsv", fromFile: true };`, sb);
    sb.document.getElementById("reportPasteArea").value = `${hdr}\n${rowToan}\n${rowVn0}`;
    await sb.processUploadedReport();
    const chk1 = sb.document.querySelector('.mgr-reconcile-chk[data-sidx="1"]');
    const chk0 = sb.document.querySelector('.mgr-reconcile-chk[data-sidx="0"]');
    // V28.3: khoản newId đang ở cột 0 (Quản lý đã duyệt / gán) nên tính cho cột 0, cột 1 còn khoản không có trong file -> lệch thật.
    assert.notEqual(chk1.dataset.status, "ok");
    chk1.checked = false;
    chk0.checked = true;
    sb.applyManagerReconcileSelection();
    assert.equal(d.vals.payoo[0], 300000, "không trừ mất khoản lên hộ của người nhận");
    assert.equal(d.vals.vnpay[0], 150000);
    assert.equal(d.vals.payoo[1], 300000);
    assert.deepEqual(Array.from(d.cardItems, it => [it.id, it.staffIdx]), [["c_other_1", 1], [newId, 0], [vn0New, 0]]);
    await sb.undoDayImport(1);
    assert.equal(d.vals.payoo[0], 300000);
    assert.equal(d.vals.vnpay[0], 0);
    assert.equal(d.cardItems.length, 2);

    // Check 1: khoản đang ở cột 0, file ghi tên cột 1. V28.3: khớp, không còn cách nào làm 300k biến khỏi cả hai cột
    const mChk1 = resetSandboxDayEnv(sb, { day: 1, month: 12, year: 2026 });
    const dChk1 = mChk1.days[1];
    dChk1.vals.payoo[0] = 300000;
    dChk1.cardItems = [{ id: newId, key: "payoo", staffIdx: 0, amount: 300000, detail: "New on 0" }];
    vm.runInContext(`uploadContext = { day: 1, type: "card", fileName: "card_54c_chk1.tsv", fromFile: true };`, sb);
    sb.document.getElementById("reportPasteArea").value = tsvToan;
    await sb.processUploadedReport();
    assert.equal(vm.runInContext("pendingManagerReconcileState.rows.map(x => x.status)", sb).filter(x => x !== "ok").length, 0);
    await sb.closeManagerReconcileModal(true);
    assert.equal(dChk1.vals.payoo[0], 300000);
    assert.equal(dChk1.vals.payoo[1], 0);
    assert.deepEqual(Array.from(dChk1.cardItems, it => [it.id, it.staffIdx]), [[newId, 0]]);

    // [legacy(1), new(0)] C3b variant: slot 1 "ok" disabled (300k), slot 0 checked (payoo 300k -> vnpay 150k)
    const mVar = resetSandboxDayEnv(sb, { day: 1, month: 12, year: 2026 });
    const dVar = mVar.days[1];
    dVar.vals.payoo[0] = 300000;
    dVar.vals.payoo[1] = 300000;
    dVar.cardItems = [
      { id: legacyId, key: "payoo", staffIdx: 1, amount: 300000, detail: "Old on 1" },
      { id: newId, key: "payoo", staffIdx: 0, amount: 300000, detail: "New on 0" }
    ];
    vm.runInContext(`uploadContext = { day: 1, type: "card", fileName: "card_54c_var.tsv", fromFile: true };`, sb);
    sb.document.getElementById("reportPasteArea").value = `${hdr}\n${rowToan}\n${rowVn0}`;
    await sb.processUploadedReport();
    const chk1v = sb.document.querySelector('.mgr-reconcile-chk[data-sidx="1"]');
    assert.equal(chk1v.dataset.status, "ok");
    assert.equal(chk1v.disabled, true);
    sb.document.querySelector('.mgr-reconcile-chk[data-sidx="0"]').checked = true;
    sb.applyManagerReconcileSelection();
    assert.equal(dVar.vals.payoo[0], 0);
    assert.equal(dVar.vals.vnpay[0], 150000);
    assert.equal(dVar.vals.payoo[1], 300000);
    assert.deepEqual(Array.from(dVar.cardItems, it => [it.id, it.staffIdx]), [[newId, 1], [vn0New, 0]]);
  }

  // 54d (Edge parity). selectedExtras [legacy(6), new(4)], negative/mixed refunds, 3-entry & C1/C2 subsets
  {
    const rowEx = mkRow("MP_54_EX", "999888-Trần Mới", "HD_54_EX", "Payoo", 300000);
    const colsEx = sb.splitReportLine(rowEx);
    const legExDetail = colsEx.filter((_, ci) => ci !== 7 && String(colsEx[ci] || "").trim()).join(" | ").slice(0, 180);
    const exLeg = "c_" + sb.sha256Hex(`payoo|300000|${sb.stripAccentsVN(legExDetail).replace(/\s+/g, " ").trim()}`).slice(0, 16);

    const mEx = resetSandboxDayEnv(sb, { day: 1, month: 12, year: 2026 });
    const dEx = mEx.days[1];
    dEx.vals.payoo[6] = 300000;
    dEx.vals.payoo[4] = 300000;
    vm.runInContext(`uploadContext = { day: 1, type: "card", fileName: "card_54d_ex_id.tsv", fromFile: true };`, sb);
    sb.document.getElementById("reportPasteArea").value = `${hdr}\n${rowEx}`;
    await sb.processUploadedReport();
    const pendExId = vm.runInContext("pendingImportState", sb);
    const exNew = pendExId.unknownList[0].items[0].id;
    sb.cancelExtraStaffModal && sb.cancelExtraStaffModal();

    const mEx2 = resetSandboxDayEnv(sb, { day: 1, month: 12, year: 2026 });
    const dEx2 = mEx2.days[1];
    dEx2.vals.payoo[6] = 300000;
    dEx2.vals.payoo[4] = 300000;
    dEx2.cardItems = [
      { id: exLeg, key: "payoo", staffIdx: 6, amount: 300000, detail: "Old on 6" },
      { id: exNew, key: "payoo", staffIdx: 4, amount: 300000, detail: "New on 4" }
    ];
    vm.runInContext(`uploadContext = { day: 1, type: "card", fileName: "card_54d_ex.tsv", fromFile: true };`, sb);
    sb.document.getElementById("reportPasteArea").value = `${hdr}\n${rowEx}`;
    await sb.processUploadedReport();
    sb.document.querySelector('.extra-staff-slot[data-idx="0"]').value = "6";
    sb.confirmExtraStaffImport(true);
    const chk6 = sb.document.querySelector('.mgr-reconcile-chk[data-sidx="6"]');
    const chk4 = sb.document.querySelector('.mgr-reconcile-chk[data-sidx="4"]');
    assert.equal(chk6.dataset.status, "ok");
    assert.equal(chk6.disabled, true);
    chk4.checked = true;
    sb.applyManagerReconcileSelection();
    assert.equal(dEx2.vals.payoo[6], 300000);
    assert.equal(dEx2.vals.payoo[4], 0);
    assert.deepEqual(Array.from(dEx2.cardItems, it => [it.id, it.staffIdx]), [[exNew, 6]]);

    // Negative refund -200,000 + mixed +300k / -200k
    const rowNeg = mkRow("MP_54_NEG", "700102-Lê Ngọc Toán", "HD_54_NEG", "Payoo", 0, 200000);
    const { newId: negNew, legacyId: negLeg } = await computeIds(rowNeg, "payoo", -200000);
    const mNeg = resetSandboxDayEnv(sb, { day: 1, month: 12, year: 2026 });
    const dNeg = mNeg.days[1];
    dNeg.vals.payoo[4] = -200000;
    dNeg.vals.payoo[1] = 0;
    dNeg.cardItems = [
      { id: negLeg, key: "payoo", staffIdx: 4, amount: -200000, detail: "Old neg 4" },
      { id: negNew, key: "payoo", staffIdx: 1, amount: -200000, detail: "New neg 1" }
    ];
    vm.runInContext(`uploadContext = { day: 1, type: "card", fileName: "card_54d_neg.tsv", fromFile: true };`, sb);
    sb.document.getElementById("reportPasteArea").value = `${hdr}\n${rowNeg}`;
    await sb.processUploadedReport();
    sb.applyManagerReconcileSelection();
    assert.equal(dNeg.vals.payoo[1], -200000);
    assert.equal(dNeg.vals.payoo[4], 0);
    assert.deepEqual(Array.from(dNeg.cardItems, it => [it.id, it.staffIdx]), [[negNew, 1]]);

    const mMix = resetSandboxDayEnv(sb, { day: 1, month: 12, year: 2026 });
    const dMix = mMix.days[1];
    dMix.vals.payoo[1] = 100000;
    dMix.vals.payoo[4] = -200000;
    dMix.cardItems = [
      { id: newId, key: "payoo", staffIdx: 1, amount: 300000, detail: "Pos 1" },
      { id: negLeg, key: "payoo", staffIdx: 4, amount: -200000, detail: "Old neg 4" },
      { id: negNew, key: "payoo", staffIdx: 1, amount: -200000, detail: "New neg 1" }
    ];
    vm.runInContext(`uploadContext = { day: 1, type: "card", fileName: "card_54d_mix.tsv", fromFile: true };`, sb);
    sb.document.getElementById("reportPasteArea").value = `${hdr}\n${rowToan}\n${rowNeg}`;
    await sb.processUploadedReport();
    assert.equal(sb.document.querySelector('.mgr-reconcile-chk[data-sidx="1"]').dataset.status, "ok");
    sb.document.querySelector('.mgr-reconcile-chk[data-sidx="4"]').checked = true;
    sb.applyManagerReconcileSelection();
    assert.equal(dMix.vals.payoo[1], 100000);
    assert.equal(dMix.vals.payoo[4], 0);
    assert.deepEqual(Array.from(dMix.cardItems, it => [it.id, it.staffIdx]), [[newId, 1], [negNew, 1]]);

    const mMix2 = resetSandboxDayEnv(sb, { day: 1, month: 12, year: 2026 });
    const dMix2 = mMix2.days[1];
    dMix2.vals.payoo[1] = 300000;
    dMix2.vals.payoo[4] = -200000;
    dMix2.cardItems = [
      { id: newId, key: "payoo", staffIdx: 1, amount: 300000, detail: "Pos 1" },
      { id: negLeg, key: "payoo", staffIdx: 4, amount: -200000, detail: "Old neg 4" },
      { id: negNew, key: "payoo", staffIdx: 1, amount: -200000, detail: "New neg 1" }
    ];
    vm.runInContext(`uploadContext = { day: 1, type: "card", fileName: "card_54d_mix2.tsv", fromFile: true };`, sb);
    sb.document.getElementById("reportPasteArea").value = `${hdr}\n${rowToan}\n${rowNeg}`;
    await sb.processUploadedReport();
    sb.document.querySelector('.mgr-reconcile-chk[data-sidx="1"]').checked = true;
    sb.document.querySelector('.mgr-reconcile-chk[data-sidx="4"]').checked = false;
    sb.applyManagerReconcileSelection();
    assert.equal(dMix2.vals.payoo[1], 100000);
    assert.equal(dMix2.vals.payoo[4], 0);
    assert.deepEqual(Array.from(dMix2.cardItems, it => [it.id, it.staffIdx]), [[newId, 1], [negNew, 1]]);

    // 3-entry [legacy(4), legacy(3), new(1)]: no double-deduction across unchecked slots 4 & 3
    const mTri = resetSandboxDayEnv(sb, { day: 1, month: 12, year: 2026 });
    const dTri = mTri.days[1];
    dTri.vals.payoo[4] = 300000;
    dTri.vals.payoo[3] = 300000;
    dTri.cardItems = [
      { id: legacyId, key: "payoo", staffIdx: 4, amount: 300000, detail: "Old 4" },
      { id: legacyId, key: "payoo", staffIdx: 3, amount: 300000, detail: "Old 3" },
      { id: newId, key: "payoo", staffIdx: 1, amount: 300000, detail: "New 1" }
    ];
    vm.runInContext(`uploadContext = { day: 1, type: "card", fileName: "card_54d_tri.tsv", fromFile: true };`, sb);
    sb.document.getElementById("reportPasteArea").value = tsvToan;
    await sb.processUploadedReport();
    sb.applyManagerReconcileSelection();
    assert.equal(dTri.vals.payoo[1], 300000);
    assert.equal(dTri.vals.payoo[4] + dTri.vals.payoo[3], 300000, "Must deduct only once across 3-entry collapse");
    assert.deepEqual(Array.from(dTri.cardItems, it => [it.id, it.staffIdx]), [[newId, 1]]);

    // 3-entry [new(4), legacy(1), new(1)] & same-slot [legacy(1), new(1)]
    const mTri2 = resetSandboxDayEnv(sb, { day: 1, month: 12, year: 2026 });
    const dTri2 = mTri2.days[1];
    dTri2.vals.payoo[4] = 300000;
    dTri2.vals.payoo[1] = 300000;
    dTri2.cardItems = [
      { id: newId, key: "payoo", staffIdx: 4, amount: 300000, detail: "New 4" },
      { id: legacyId, key: "payoo", staffIdx: 1, amount: 300000, detail: "Old 1" },
      { id: newId, key: "payoo", staffIdx: 1, amount: 300000, detail: "New 1" }
    ];
    vm.runInContext(`uploadContext = { day: 1, type: "card", fileName: "card_54d_tri2.tsv", fromFile: true };`, sb);
    sb.document.getElementById("reportPasteArea").value = tsvToan;
    await sb.processUploadedReport();
    assert.equal(sb.document.querySelector('.mgr-reconcile-chk[data-sidx="1"]').dataset.status, "ok");
    sb.document.querySelector('.mgr-reconcile-chk[data-sidx="4"]').checked = true;
    sb.applyManagerReconcileSelection();
    assert.equal(dTri2.vals.payoo[1], 300000);
    assert.equal(dTri2.vals.payoo[4], 0);
    assert.deepEqual(Array.from(dTri2.cardItems, it => [it.id, it.staffIdx]), [[newId, 1]]);

    const mTri2b = resetSandboxDayEnv(sb, { day: 1, month: 12, year: 2026 });
    const dTri2b = mTri2b.days[1];
    dTri2b.vals.payoo[4] = 300000;
    dTri2b.vals.payoo[1] = 600000;
    dTri2b.cardItems = [
      { id: newId, key: "payoo", staffIdx: 4, amount: 300000, detail: "New 4" },
      { id: legacyId, key: "payoo", staffIdx: 1, amount: 300000, detail: "Old 1" },
      { id: newId, key: "payoo", staffIdx: 1, amount: 300000, detail: "New 1" }
    ];
    vm.runInContext(`uploadContext = { day: 1, type: "card", fileName: "card_54d_tri2b.tsv", fromFile: true };`, sb);
    sb.document.getElementById("reportPasteArea").value = tsvToan;
    await sb.processUploadedReport();
    sb.document.querySelector('.mgr-reconcile-chk[data-sidx="1"]').checked = true;
    sb.applyManagerReconcileSelection();
    assert.equal(dTri2b.vals.payoo[4], 300000);
    assert.equal(dTri2b.vals.payoo[1], 0);
    assert.deepEqual(Array.from(dTri2b.cardItems, it => [it.id, it.staffIdx]), [[newId, 4]]);

    const mSame = resetSandboxDayEnv(sb, { day: 1, month: 12, year: 2026 });
    const dSame = mSame.days[1];
    dSame.vals.payoo[1] = 300000;
    dSame.cardItems = [
      { id: legacyId, key: "payoo", staffIdx: 1, amount: 300000, detail: "Old 1" },
      { id: newId, key: "payoo", staffIdx: 1, amount: 300000, detail: "New 1" }
    ];
    vm.runInContext(`uploadContext = { day: 1, type: "card", fileName: "card_54d_same.tsv", fromFile: true };`, sb);
    sb.document.getElementById("reportPasteArea").value = tsvToan;
    await sb.processUploadedReport();
    const chk1s = sb.document.querySelector('.mgr-reconcile-chk[data-sidx="1"]');
    assert.equal(chk1s.dataset.status, "ok");
    sb.applyManagerReconcileSelection();
    assert.equal(dSame.vals.payoo[1], 300000);

    // C1/C2 subsets [1], [1,4], [0], [0,1,4] across both orders of [legacy(4), new(0)]
    const expectedSubsetState = {
      "[1]": { v0: 300000, v1: 0, v4: 300000, items: [[newId, 0]] },
      "[1,4]": { v0: 300000, v1: 0, v4: 0, items: [[newId, 0]] },
      "[0]": { v0: 0, v1: 0, v4: 300000, items: [] },
      "[0,1,4]": { v0: 300000, v1: 0, v4: 0, items: [[newId, 0]] }
    };
    for (const order of ["legacy_first", "new_first"]) {
      for (const subset of [[1], [1, 4], [0], [0, 1, 4]]) {
        const mSub = resetSandboxDayEnv(sb, { day: 1, month: 12, year: 2026 });
        const dSub = mSub.days[1];
        dSub.vals.payoo[0] = 300000;
        dSub.vals.payoo[4] = 300000;
        const l4 = { id: legacyId, key: "payoo", staffIdx: 4, amount: 300000, detail: "Old 4" };
        const n0 = { id: newId, key: "payoo", staffIdx: 0, amount: 300000, detail: "New 0" };
        dSub.cardItems = order === "legacy_first" ? [l4, n0] : [n0, l4];
        vm.runInContext(`uploadContext = { day: 1, type: "card", fileName: "card_54d_sub.tsv", fromFile: true };`, sb);
        sb.document.getElementById("reportPasteArea").value = tsvToan;
        await sb.processUploadedReport();
        for (const s of [0, 1, 4]) {
          const chk = sb.document.querySelector(`.mgr-reconcile-chk[data-sidx="${s}"]`);
          if (chk && !chk.disabled) chk.checked = subset.includes(s);
        }
        sb.applyManagerReconcileSelection();
        const key = JSON.stringify(subset);
        const exp = expectedSubsetState[key];
        assert.equal(dSub.vals.payoo[0], exp.v0, `${order} ${key} slot 0`);
        assert.equal(dSub.vals.payoo[1], exp.v1, `${order} ${key} slot 1`);
        assert.equal(dSub.vals.payoo[4], exp.v4, `${order} ${key} slot 4`);
        assert.deepEqual(Array.from(dSub.cardItems, it => [it.id, it.staffIdx]), exp.items, `${order} ${key} items`);
      }
    }
  }
});

test("V20.0 Manager direct Card pool & CK DV assignment, unmatched pool save, latest shared reports & cloud dayShared sync", async () => {
  const m = resetSandboxDayEnv(sb, { day: 1, month: 12, year: 2026 });
  const d = m.days[1];
  const origConfirm = sb.uiConfirm;
  sb.uiConfirm = async () => true;
  try {
    // 1. Upload Card file with 0 matched known staff and skipped unknown staff -> preserves cardPool & sharedReports.card + todo item
    const unmatchedCardTsv = [
      "BÁO CÁO THANH TOÁN THẺ",
      "NGÀY\tMÃ PHIẾU\tSIÊU THỊ\tTHU NGÂN\tKHÁCH HÀNG\tHĐ CÀ THẺ\tLOẠI THẺ\tTIỀN THU\tTIỀN CHI",
      "01/12/2026\tCM_U1\tHNI23\t999001-Thu ngân ngoài DS 1\tKhách 1\tFT_U1\tMB QR Code\t450000\t0",
      "01/12/2026\tCM_U2\tHNI23\t999002-Thu ngân ngoài DS 2\tKhách 2\tFT_U2\tVNPay\t550000\t0",
      "Tổng cộng\t\t\t\t\t\t\t1000000\t0"
    ].join("\n");
    vm.runInContext(`uploadContext = { day: 1, type: "card", fileName: "card_unmatched.tsv", fromFile: true };`, sb);
    sb.document.getElementById("reportPasteArea").value = unmatchedCardTsv;
    await sb.processUploadedReport();
    const pendUnm = vm.runInContext("pendingImportState", sb);
    assert.ok(pendUnm && pendUnm.knownMatchedRows === 0 && pendUnm.cardPoolItems.length === 2);
    sb.commitImportPayload(pendUnm, [], false, false);
    if (sb.closeExtraStaffModal) sb.closeExtraStaffModal();

    assert.equal(d.cardPool.length, 2, "Unmatched 0-row card upload still populates d.cardPool");
    assert.ok(d.sharedReports && d.sharedReports.card && d.sharedReports.card.text.includes("CM_U1"), "Unmatched upload saves sharedReports.card");
    const todoItems = sb.getMgrTodoItems(1);
    assert.ok(todoItems.some(t => t.id === "cardpool"), "Manager todo surfaces unassigned cardpool item");

    // 2. Card modal quick-assign, batch-assign, filter, direct assign/transfer, and unassign
    sb.mergeCardPoolInto(d, [
      { id: "cp_sug_trang", key: "mb_qr_code", amount: 300000, owner: -1, ownerName: "Nguyễn Thu Trang", detail: "261201|CM_SUG1|Trang hint|MB QR Code|300.000đ" },
      { id: "cp_sug_toan", key: "payoo", amount: 250000, owner: -1, ownerName: "Lê Ngọc Toán", detail: "261201|CM_SUG2|Toan hint|Payoo|250.000đ" }
    ]);
    const poolAll = sb.getCardPickItems(d).filter(it => it.poolOnly);
    assert.equal(poolAll.length, 4);
    const sugTrang = poolAll.find(it => it.ownerName === "Nguyễn Thu Trang");
    const sugToan = poolAll.find(it => it.ownerName === "Lê Ngọc Toán");
    const unm1 = poolAll.find(it => it.detail.includes("CM_U1"));
    assert.ok(sugTrang && sugToan && unm1);

    sb.openCardPickModal(1, false, false);
    const modalHtml0 = sb.document.getElementById("cardPickTbody").innerHTML;
    assert.ok(modalHtml0.includes("＋ Nạp cho Trang"), "Renders quick-assign button for suggested staff");
    assert.ok(sb.document.getElementById("cardPickBatchBar").innerHTML.includes("Nạp nhanh 2 khoản theo tên thu ngân"), "Renders batch quick-assign CTA");

    // Quick assign Trang item
    await sb.managerQuickAssignPoolCard(1, sugTrang.id, 2);
    assert.equal(d.vals.mb_qr_code[2], 300000);
    assert.equal(d.cardItems.find(it => it.id === sugTrang.id)?.staffIdx, 2);

    // Filter only unassigned excludes assigned item
    sb.setCardPickOnlyUnassigned(true);
    const filtHtml = sb.document.getElementById("cardPickTbody").innerHTML;
    assert.ok(!filtHtml.includes("CM_SUG1"), "Only-unassigned filter hides newly assigned item");
    assert.ok(filtHtml.includes("CM_U1"), "Only-unassigned filter keeps unassigned pool items");
    sb.setCardPickOnlyUnassigned(false);

    // Batch assign remaining matched pool item (Toán -> slot 1)
    await sb.managerAssignAllMatchedPoolCards(1);
    assert.equal(d.vals.payoo[1], 250000);
    assert.equal(d.cardItems.find(it => it.id === sugToan.id)?.staffIdx, 1);

    // Direct assign unmatched pool item to Phương (slot 0)
    await sb.managerAssignCard(1, unm1.id, { value: "0" });
    assert.equal(d.vals.mb_qr_code[0], 450000);
    assert.equal(d.cardItems.find(it => it.id === unm1.id)?.staffIdx, 0);

    // Direct transfer assigned item from Trang (slot 2) to Dũng (slot 3)
    await sb.managerAssignCard(1, sugTrang.id, { value: "3" });
    assert.equal(d.vals.mb_qr_code[2], 0);
    assert.equal(d.vals.mb_qr_code[3], 300000);
    assert.equal(d.cardItems.find(it => it.id === sugTrang.id)?.staffIdx, 3);

    // Unassign back to cardPool (owner -1)
    await sb.managerUnassignCardItem(1, sugTrang.id);
    assert.equal(d.vals.mb_qr_code[3], 0);
    assert.ok(!d.cardItems.some(it => it.id === sugTrang.id));
    const returnedPool = d.cardPool.find(p => p.id === sugTrang.id);
    assert.equal(returnedPool?.owner, -1);

    // 3. Manager latest shared reports bar & apply beyond 15-min cutoff
    const erpTsv = await sb.parseXlsxToTSV(buildSyntheticErpPerStaffXlsx({ includeUnknown: false }));
    d.sharedReports.erp = {
      text: erpTsv,
      fileName: "erp_old.xlsx",
      uploadedAt: sb.Date.now() - 3 * 3600000,
      by: "trang@hni23.vn"
    };
    const barHtml = sb.renderManagerLatestReportsBar(1, "");
    assert.ok(barHtml.includes("📄 BC mới nhất:") && barHtml.includes("📱 BC ERP"), "Manager latest reports bar renders pills");
    await sb.managerApplyLatestSharedReport(1, "erp");
    assert.equal(d.vals.erp[1], 12000000, "Manager applies stale (>15m) shared ERP report directly");

    // 4. CK DV fallback slots + unclaimed/dup filter preserving #2 IDs + staff-name search
    const mBlank = resetSandboxDayEnv(sb, { day: 2, month: 12, year: 2026, useRealStaff: false });
    assert.deepEqual(Array.from(sb.getCkAssignableSlots(mBlank, 2)), [0, 1, 2, 3, 4, 5, 6, 7, 8], "Fallback to all 9 slots when unconfigured");

    const mCk = resetSandboxDayEnv(sb, { day: 1, month: 12, year: 2026 });
    const dCk = mCk.days[1];
    dCk.ckDvReport = {
      fileName: "ck_v20.xlsx",
      uploadedAt: sb.Date.now() - 1000,
      count: 3,
      total: 334000,
      items: [
        { date: "01/12/2026 10:00", amount: 35000, counterAcc: "111", ref: "FT_DUP", desc: "TX A1" },
        { date: "01/12/2026 10:00", amount: 35000, counterAcc: "111", ref: "FT_DUP", desc: "TX A1" },
        { date: "01/12/2026 11:00", amount: 264000, counterAcc: "222", ref: "FT_UNIQ", desc: "TX UNIQ" }
      ]
    };
    const ckIdMap = sb.buildCkItemIdMap(dCk.ckDvReport.items);
    const idDup1 = ckIdMap.get(dCk.ckDvReport.items[0]);
    const idDup2 = ckIdMap.get(dCk.ckDvReport.items[1]);
    const idUniq = ckIdMap.get(dCk.ckDvReport.items[2]);
    assert.ok(idDup2.endsWith("#2"));
    await sb.managerAssignCk(1, idUniq, { value: "1" }); // Toán owns uniq item (single claim -> filtered out)
    dCk.ckClaims[0].push(idDup2); // Phương & Trang both claim dup2 -> duplicate conflict (2 claims -> kept!)
    dCk.ckClaims[2].push(idDup2);

    sb.openCkDvDetailModal(1, "", true);
    assert.equal(sb.document.getElementById("ckDvOnlyUnclaimed").checked, true);
    const ckUnclHtml = sb.document.getElementById("ckDvDetailTbody").innerHTML;
    assert.ok(!ckUnclHtml.includes("FT_UNIQ"), "Single-claimed unique tx hidden when filter enabled");
    assert.ok(ckUnclHtml.includes(idDup1) && ckUnclHtml.includes(idDup2), "Unclaimed & duplicate items remain with preserved #2 ID");
    assert.ok(!/\bBỏ\b/.test(sb.document.getElementById("ckDvDetailTbody").textContent || ""), "No 'Bỏ' button label inside #ckDvDetailTbody");

    sb.setCkDvOnlyUnclaimed(false);
    sb.document.getElementById("ckDvDetailSearch").value = "Toán";
    sb.renderCkDvDetailModal();
    const searchHtml = sb.document.getElementById("ckDvDetailTbody").innerHTML;
    assert.ok(searchHtml.includes("FT_UNIQ") && !searchHtml.includes("FT_DUP"), "CK DV search matches assigned staff name");

    // 5. Cloud dayShared projection sync on cardPool & sharedReports without bccsCcqItems
    const cloudWrites = [], sharedTx = [];
    sb.__mockProjDb = {
      ref(p) {
        return {
          update: async (u) => { cloudWrites.push({ path: p, up: JSON.parse(JSON.stringify(u)) }); },
          // V28.1: dayShared ghi bằng giao dịch riêng để không đè file Nhân viên vừa nạp
          transaction: async (fn) => { const node = JSON.parse(JSON.stringify(fn(null))); sharedTx.push({ path: p, node }); return { committed: true }; }
        };
      }
    };
    vm.runInContext(`
      fbDb = __mockProjDb;
      cloudUser = { uid: "u-mgr", email: "mgr@hni23.vn" };
      cloudServerRole = "manager";
      cloudServerRoleChecked = true;
      cloudStaffPinnedSlot = null;
    `, sb);
    sb.clearCloudProjWriteCache();
    dCk.bccsCcqItems = [];
    dCk.cardPool = [{ id: "cp_sync_1", key: "vnpay", owner: -1, ownerName: "", amount: 123000, detail: "Sync Pool" }];
    dCk.sharedReports = { card: { text: "mock card", fileName: "card.xlsx", uploadedAt: 1700000000000, by: "mgr" } };
    const syncOk1 = await sb.syncStaffProjectionsForMonthDays("HNI23", "2026-12", null, { "1": dCk }, null, "mgr@hni23.vn");
    assert.equal(syncOk1, true);
    assert.equal(cloudWrites[0]?.up?.["months/2026-12/dayShared/1"], undefined, "dayShared không ghi đè mù trong gói update");
    assert.equal(sharedTx[0]?.path, "stores/HNI23/months/2026-12/dayShared/1");
    const shEntry = sharedTx[0]?.node;
    assert.ok(shEntry && shEntry.byManager === true, "dayShared synced with byManager: true");
    const shParsed = JSON.parse(shEntry.payload);
    assert.equal(shParsed.cardPool.length, 1);
    assert.equal(shParsed.sharedReports.card.fileName, "card.xlsx");
    // Immediate repeat without change is deduplicated by write cache
    sharedTx.length = 0;
    await sb.syncStaffProjectionsForMonthDays("HNI23", "2026-12", null, { "1": dCk }, null, "mgr@hni23.vn");
    assert.equal(sharedTx.length, 0, "Unchanged dayShared skipped by write cache");
  } finally {
    sb.uiConfirm = origConfirm;
    sb.clearCloudProjWriteCache();
    vm.runInContext(`fbDb = null; cloudUser = null; cloudServerRole = null;`, sb);
  }
});
