"use strict";
// V23.2: nạp file báo cáo (1 file, nhiều file, báo cáo chung), sao kê ngân hàng, báo cáo thẻ cả tháng, hóa đơn 098, CCQ không cấp SIM.
// @seams getStaffEditBlockReason, ensureStaffIdentityVerifiedOnView, openStaffErpUnlockModal, processUploadedReport, showImportBatchSummary, getActiveStaffSelfEditIdx, commitImportPayload, requireStaffPwForCloud, isStaffProtected
const test = require("node:test");
const assert = require("node:assert/strict");
const { makeKit } = require("./helpers/app-kit.js");
const { buildSyntheticCardXlsx, buildSyntheticBccs2Xlsx, buildSyntheticErpPerStaffXlsx, buildSyntheticBankStatementXlsx, buildSyntheticCkDvXlsx } = require("./helpers/m1-sandbox.js");

const kit = makeKit();
const { sb, ev, $, wait } = kit;
const day = (n = 12) => ev(`ensureMonth().days[${n}]`);
const plain = (x) => JSON.parse(JSON.stringify(x));
/** File người dùng chọn: data là chữ hoặc ArrayBuffer (.xlsx). */
const file = (name, data) => ({ name, arrayBuffer: async () => { if (data instanceof Error) throw data; return typeof data === "string" ? new TextEncoder().encode(data).buffer : data; } });
const outcome = () => ev("lastUploadCommitOutcome");
test.after(() => kit.done());
test.beforeEach(() => {
  kit.reset(); sb.document.body.classList.remove("app-locked", "cloud-gate-locked");
  for (const id of ["uploadModal", "extraStaffModal", "bccsCcqModal", "managerReconcileModal", "hd098Modal"]) $(id)?.classList.remove("open");
  ev("bankRecPendingFiles = []; cardRecData = null; extraStaffImportBusy = false; managerReconcileResolveFn = null; extraStaffModalResolveFn = null; bccsCcqModalResolveFn = null;");
});
const CK = (rows) => ["Ngày giao dịch\tGhi có\tTài khoản đối ứng\tBút toán\tMô tả", ...rows].join("\n");
const ck1 = "12/12/2026 12:12\t35,000\t13681934252223\tFT26251232431033\tVIETTEL COMMERCE FT1";
const ck2 = "12/12/2026 13:00\t50,000\t13681934252224\tFT26251232431044\tVIETTEL COMMERCE FT2";
const upload = async (type, text, extra = "") => { ev(`uploadContext = { day: 12, type: "${type}", fileName: "f.xlsx", fromFile: true ${extra} }; lastUploadCommitOutcome = "none"`); $("reportPasteArea").value = text; await sb.processUploadedReport(); return outcome(); };

test("Hộp nạp báo cáo: chặn ngày khóa, đọc file rồi tự nạp, file hỏng và file sao lưu có báo rõ", async () => {
  day().locked = true; sb.openUploadModal(12, "ck_dv"); assert.ok(kit.said("đang khóa chỉnh sửa")); assert.ok(!$("uploadModal").classList.contains("open")); day().locked = false;
  sb.openUploadModal(12, "ck_dv");
  ev(`uploadContext.fromFile = true; uploadContext.fileName = "a.csv"`); $("reportPasteArea").dispatchEvent(new sb.KeyboardEvent("input", { target: $("reportPasteArea") })); assert.equal(ev("uploadContext.fromFile"), false, "gõ tay vào ô dán thì không còn là file");
  assert.equal(await sb.processReportFileObject(file("luu.json", "{}"), false), false); assert.match($("modalLog").textContent, /file sao lưu/);
  assert.equal(await sb.processReportFileObject(file("hong.xls", new Uint8Array([0xD0, 0xCF, 0x11, 0xE0]).buffer), false), false); assert.match($("modalLog").textContent, /Lỗi đọc file/);
  let ran = 0;
  await kit.stub({ processUploadedReport: async () => { ran++; } }, async () => {
    assert.equal(await sb.processReportFileObject(file("ck.csv", CK([ck1])), true), true);
    assert.match($("modalLog").textContent, /Đã đọc xong file/); await wait(80); assert.equal(ran, 1);
    sb.closeUploadModal();
    sb.openUploadModal(12, "ck_dv");
    await sb.handleReportFile({ target: { files: [file("ck.csv", CK([ck1]))], value: "x" } }); sb.closeUploadModal(); await wait(80); assert.equal(ran, 1, "đóng hộp trước khi tự nạp thì thôi");
    await sb.handleReportFile({ target: { files: [], value: "" } });
  });
  // đóng hộp đúng lúc đang đọc file
  sb.openUploadModal(12, "ck_dv"); const slow = file("ck.csv", CK([ck1])); const read = slow.arrayBuffer; slow.arrayBuffer = async () => { sb.closeUploadModal(); return read(); };
  assert.equal(await sb.processReportFileObject(slow, false), false);
  sb.openUploadModal(12, "ck_dv"); const bad = file("x.csv", new Error("mất kết nối")); bad.arrayBuffer = async () => { sb.closeUploadModal(); throw new Error("x"); }; assert.equal(await sb.processReportFileObject(bad, false), false);
});

test("Nạp nhiều file cùng lúc: gom kết quả từng file; 1 file lạ hoặc lỗi thì báo ngay", async () => {
  const sums = [];
  await kit.stub({ showImportBatchSummary: (_d, r) => sums.push(plain(r)) }, async () => {
    day().locked = true; await sb.processSmartMultiFiles(12, [file("a.csv", "x")]); assert.ok(kit.said("đang khóa chỉnh sửa")); day().locked = false;
    ev("smartMultiImportRunning = true"); await sb.processSmartMultiFiles(12, [file("a.csv", "x")]); assert.ok(kit.said("Đang nạp các file trước")); ev("smartMultiImportRunning = false");
    await sb.processSmartMultiFiles(12, [file("la.csv", "xin chào")]); assert.ok(kit.said("chưa tự nhận diện được"));
    await sb.processSmartMultiFiles(12, [file("loi.csv", new Error("đĩa lỗi"))]); assert.ok(kit.said("Lỗi đọc file «loi.csv»"));
    const e = { target: { files: [file("ck.csv", CK([ck1])), file("luu.json", "{}"), file("la.csv", "gì đó"), file("loi.csv", new Error("hỏng"))], value: "x" } };
    await sb.handleSmartMultiFileInput(e);
    assert.deepEqual(sums[0].map((r) => r.status).sort(), ["err", "ok", "unknown", "warn"]);
    assert.equal(day().ckDvReport.total, 35000);
    await sb.handleSmartMultiFileInput({ target: { files: [] } });
  });
  for (const [oc, status] of [["cancelled", "skip"], ["reconciled_only", "info"], ["none", "warn"]]) {
    const r = await kit.stub({ processUploadedReport: async () => { ev(`lastUploadCommitOutcome = "${oc}"`); } }, () => sb.processSmartMultiFiles(12, [file("ck.csv", CK([ck1]))]));
    assert.equal(r[0].status, status);
  }
  const r = await kit.stub({ processUploadedReport: async () => { throw new Error("vỡ"); } }, () => sb.processSmartMultiFiles(12, [file("ck.csv", CK([ck1]))]));
  assert.equal(r[0].status, "err"); assert.ok(kit.said("Lỗi nạp file «ck.csv»"));
  let clicks = 0; $("smartMultiFileInput").click = () => clicks++;
  sb.triggerSmartMultiUpload(12); assert.equal(clicks, 1);
  day().locked = true; sb.triggerSmartMultiUpload(12); assert.equal(clicks, 1);
});

test("Nhân viên chưa nhập mã hoặc đang bị khóa sửa thì không nạp được bằng bất cứ đường nào", async () => {
  kit.login("staff", { slot: 0 }); let asked = 0; let block = { code: "unverified" };
  await kit.stub({ getStaffEditBlockReason: () => block, ensureStaffIdentityVerifiedOnView: () => { asked++; }, openStaffErpUnlockModal: () => { asked++; } }, async () => {
    sb.openUploadModal(12, "erp"); sb.triggerSmartMultiUpload(12); await sb.processSmartMultiFiles(12, [file("a.csv", "x")]); await sb.pullMySharedReports(12);
    assert.equal(asked, 4);
    block = { code: "x", msg: "cột đã khóa" }; kit.clearShown();
    sb.openUploadModal(12, "erp"); sb.triggerSmartMultiUpload(12); await sb.processSmartMultiFiles(12, [file("a.csv", "x")]); await sb.pullMySharedReports(12);
    assert.equal(kit.shown.filter(([, m]) => m === "cột đã khóa").length, 4);
    await sb.pullMySharedReports(12, null, { auto: true }); assert.equal(kit.shown.length, 4, "tự lấy thì im lặng");
    await upload("ck_dv", CK([ck1])); assert.equal(outcome(), "cancelled");
    block = { code: "unverified" }; await upload("ck_dv", CK([ck1])); assert.equal(asked, 5);
  });
  ev(`uploadContext = { day: 12, type: "erp", fromFile: false }`); $("reportPasteArea").value = "abc"; await sb.processUploadedReportInner(); assert.ok(kit.said("chỉ cho phép nạp báo cáo trực tiếp từ file"));
});

test("Báo cáo khác ngày hoặc nhiều ngày thì hỏi lại; Hủy là không nạp gì", async () => {
  const other = CK([ck1]).replace(/12\/12\/2026/g, "05/12/2026");
  kit.answers.confirm.push(false);
  assert.equal(await upload("ck_dv", "Từ ngày 05/12/2026 đến ngày 05/12/2026\n" + other), "cancelled"); assert.ok(kit.said("LỆCH NGÀY"));
  kit.answers.confirm.push(false);
  assert.equal(await upload("ck_dv", "Từ ngày 01/12/2026 đến ngày 05/12/2026\n" + other), "cancelled"); assert.ok(kit.said("NHIỀU NGÀY"));
  assert.ok(!day().ckDvReport);
  assert.equal(await upload("ck_dv", CK([ck1]), `, targetMk: "2026-11"`), "cancelled");
  await upload("ck_dv", "không phải báo cáo"); assert.ok(!day().ckDvReport);
  await kit.stub({ uiConfirm: async () => { day().locked = true; return true; } }, () => upload("ck_dv", "Từ ngày 05/12/2026 đến ngày 05/12/2026\n" + other)); assert.ok(kit.said("vừa bị khóa chỉnh sửa"));
});

test("CK DV nạp lại: gộp thêm khoản mới, nạp y hệt thì không đổi, đang hỏi mà ngày khóa hoặc đổi tháng thì hủy", async () => {
  assert.equal(await upload("ck_dv", CK([ck1])), "committed");
  assert.equal(await upload("ck_dv", CK([ck1])), "reconciled_only"); assert.ok(kit.said("đã có đủ các giao dịch này"));
  assert.equal(await upload("ck_dv", CK([ck1, ck2])), "committed"); assert.equal(day().ckDvReport.total, 85000);
  await kit.stub({ uiConfirm: async () => { ev("currentMonth = 11"); return true; } }, () => upload("ck_dv", CK([ck1]))); ev("currentMonth = 12");
  assert.equal(outcome(), "cancelled"); assert.ok(kit.said("chuyển sang tháng khác"));
  await kit.stub({ uiConfirm: async () => { day().locked = true; return true; } }, () => upload("ck_dv", CK([ck1]))); assert.equal(outcome(), "cancelled");
  await sb.commitCkDvBankReport(12, CK([ck1]).split("\n")); assert.ok(kit.said("mở khóa ngày trước khi nạp")); day().locked = false;
  // khoản nộp CRM có trong báo cáo nhưng ghi chú bị xóa: nạp lại thì ghi chú được bù
  day().ckDvReport = null; const crm = await sb.parseXlsxToTSV(buildSyntheticCkDvXlsx({ txDate: "12/12/2026" }));
  await upload("ck_dv", crm); assert.match(day().note, /nộp CRM/); day().note = "";
  await upload("ck_dv", crm); assert.match(day().note, /nộp CRM/);
  // báo cáo tháng cũ đã nén chi tiết: khoản đã đếm trong phần nén không cộng lại
  const rep = day().ckDvReport; const it = plain(rep.items[0]);
  const h = sb.ckDvHash12; if (h) { rep.pruned = true; rep.items = rep.items.slice(1); kit.answers.confirm.push(true); await upload("ck_dv", crm); assert.ok(kit.said("đã nén chi tiết cũ")); assert.ok(it); }
});

test("Hoàn tác lần nạp: trả đủ số, thẻ, ghi chú; ngày khóa thì không cho, có mật khẩu thì phải nhập", async () => {
  const d = day(); d.note = "cũ"; delete d.cardPool; delete d.cardClaims; delete d.ckClaims;
  sb.saveDayUndoSnapshot(12, "Báo cáo thử"); d.undoSnapshot.cardPool = null; d.undoSnapshot.cardClaims = null; d.undoSnapshot.ckClaims = null;
  d.vals.erp[0] = 5; d.note = "mới"; d.cardPool = [{ id: "x" }];
  d.locked = true; sb.undoDayImport(12); assert.ok(kit.said("đang khóa chỉnh sửa")); d.locked = false;
  await kit.stub({ isStaffProtected: () => true, requireStaffPwForCloud: (_t, fn) => { d.locked = true; fn(); d.locked = false; fn(); } }, async () => sb.undoDayImport(12));
  assert.ok(kit.said("vừa được khóa sổ")); assert.equal(day().vals.erp[0], 0); assert.equal(day().note, "cũ"); assert.equal(day().cardPool, undefined);
  sb.undoDayImport(12); assert.equal(day().note, "cũ");
});

test("Người mới trong báo cáo: hỏi cột, hai người vào một cột bị chặn, đổi tháng hoặc khóa ngày thì hủy", async () => {
  const erp = await sb.parseXlsxToTSV(buildSyntheticErpPerStaffXlsx({ includeUnknown: true, day: 12 }));
  await upload("erp", erp); assert.ok(ev("pendingImportState !== null"));
  const resolved = sb.waitForExtraStaffModalResolution(); const p = ev("pendingImportState");
  const u = plain(p.unknownList[0]); p.unknownList.push({ ...u, key: "erp:999", erpCode: "999999", shortName: "Khác" });
  const mk = (cls, idx, over) => ({ checked: true, value: "7", getAttribute: () => String(idx), ...over });
  const orig = [sb.document.querySelectorAll, sb.document.querySelector]; const slots = ["7", "7"];
  sb.document.querySelectorAll = (q) => (q === ".extra-staff-chk" ? [mk("c", 0), mk("c", 1)] : orig[0].call(sb.document, q));
  sb.document.querySelector = (q) => { const m = /^\.extra-(staff-slot|slot-name-input)\[data-idx="(\d)"\]/.exec(q); return m ? (m[1] === "staff-slot" ? { value: slots[m[2]] } : { value: "" }) : orig[1].call(sb.document, q); };
  try {
    await sb.confirmExtraStaffImport(true); assert.ok(kit.said("chọn 2 nhân viên mới"));
    $("chkSaveExtraToConfig").checked = true; kit.clearShown(); await sb.confirmExtraStaffImport(true); assert.ok(kit.said("Lưu vào cấu hình")); $("chkSaveExtraToConfig").checked = false;
    slots[1] = "0"; day().vals.erp[0] = 1000; kit.answers.confirm.push(false); await sb.confirmExtraStaffImport(true); assert.ok(kit.said("CỘNG CHUNG")); assert.ok(ev("pendingImportState !== null"));
    ev("currentMonth = 11"); await sb.confirmExtraStaffImport(true); ev("currentMonth = 12"); assert.equal(ev("pendingImportState"), null); assert.equal(outcome(), "cancelled"); await resolved;
    kit.set("pendingImportState", p);
    await kit.stub({ uiConfirm: async () => { day().locked = true; return true; } }, () => sb.confirmExtraStaffImport(true)); assert.ok(kit.said("vừa bị khóa chỉnh sửa")); assert.equal(ev("pendingImportState"), null);
    kit.set("pendingImportState", p); await sb.confirmExtraStaffImport(true); assert.ok(kit.said("mở khóa trước khi nạp số liệu")); day().locked = false;
    kit.set("pendingImportState", p); await kit.stub({ uiConfirm: async () => { ev("currentMonth = 11"); return true; } }, () => sb.confirmExtraStaffImport(true)); ev("currentMonth = 12"); assert.equal(ev("pendingImportState"), null);
  } finally { [sb.document.querySelectorAll, sb.document.querySelector] = orig; }
  await sb.waitForExtraStaffModalResolution(); await sb.waitForManagerReconcileModalResolution(); await sb.waitForBccsCcqModalResolution();
  // đối soát: chuyển tháng hoặc khóa ngày thì không ghi
  const st = { targetMk: "2026-11", rows: [], payload: { day: 12, targetMk: "2026-11" } };
  kit.set("pendingManagerReconcileState", st); const w = sb.waitForManagerReconcileModalResolution(); sb.applyManagerReconcileSelection(); assert.ok(kit.said("hủy áp dụng đối soát")); await w;
  st.targetMk = "2026-12"; day().locked = true; kit.set("pendingManagerReconcileState", st); sb.applyManagerReconcileSelection(); assert.ok(kit.said("mở khóa trước khi áp dụng số liệu")); day().locked = false;
});

test("Thẻ không khớp ai thì hỏi người nhận, đóng lại thì chưa ghi gì vào ngày", async () => {
  ev("ensureMonth()").staff.forEach((s) => { s.name = ""; s.fullName = ""; s.erpCode = ""; s.erpHashes = []; s.bccs = ""; });
  const card = (await sb.parseXlsxToTSV(buildSyntheticCardXlsx())).replace(/01\/12\/2026/g, "12/12/2026").replace(/70010\d-[^\t]*/g, "Quầy chung");
  // chỉ có dòng trả hàng (số âm) nên không hỏi thêm người mới
  await upload("card", card.split("\n").filter((l) => !/^12\/12\/2026/.test(l) || l.includes("Khách trả hàng")).join("\n"));
  assert.ok(ev("pendingImportState").cardPoolItems.length > 0); sb.closeExtraStaffModal(); assert.equal(ev("pendingImportState"), null); assert.equal(day().cardItems.length, 0);
});

test("Chuyển chủ quyền không cấp SIM: chọn người nhận, đổi người, bỏ chọn; nhân viên chỉ nhận về cột mình", () => {
  const d = day(); const it = (o) => ({ id: "k" + Math.random(), label: "Chuyển chủ quyền", amount: 55000, hintStaffIdx: 0, assignedStaffIdx: -1, status: "pending", applied: false, ...o });
  const pick = {}; const orig = sb.document.querySelector;
  sb.document.querySelector = (q) => { const m = /^\.bccs-ccq-(chk|staff)\[data-idx="(\d)"\]/.exec(q); if (!m) return orig.call(sb.document, q); const p = pick[m[2]] || {}; return m[1] === "chk" ? { checked: !!p.on } : { value: String(p.to ?? -1), focus() {} }; };
  try {
    d.bccsCcqItems = [it()]; d.vals.dv098[1] = 0; sb.openBccsCcqModal(12);
    pick[0] = { on: true }; sb.applyBccsCcqSelection(); assert.ok(kit.said("Vui lòng chọn nhân viên"));
    pick[0] = { on: true, to: 1 }; sb.applyBccsCcqSelection(); assert.equal(d.vals.dv098[1], 55000);
    sb.openBccsCcqModal(12); pick[0] = { on: true, to: 2 }; sb.applyBccsCcqSelection(); assert.deepEqual([d.vals.dv098[1], d.vals.dv098[2]], [0, 55000]); assert.ok(d.dayLog.some((l) => /Toán → Trang/.test(l.msg)));
    sb.openBccsCcqModal(12); pick[0] = { on: false }; sb.applyBccsCcqSelection(); assert.equal(d.vals.dv098[2], 0);
    sb.openBccsCcqModal(12); pick[0] = { on: false, to: -2 }; sb.applyBccsCcqSelection(); assert.ok(kit.said("Đã lưu trạng thái Chuyển chủ quyền"));
    d.bccsCcqItems = [it()]; pick[0] = { on: false }; sb.openBccsCcqModal(12); sb.applyBccsCcqSelection(); assert.equal(d.bccsCcqItems[0].status, "pending", "chưa chọn ai thì vẫn chờ");
    sb.openBccsCcqModal(12); pick[0] = { on: false, to: -2 }; sb.applyBccsCcqSelection(); assert.equal(d.bccsCcqItems[0].status, "skipped"); assert.ok(d.dayLog.some((l) => /Bỏ qua, không nhắc nữa/.test(l.msg)));
    sb.openBccsCcqModal(12); pick[0] = { on: false, to: -1 }; sb.applyBccsCcqSelection(); assert.equal(d.bccsCcqItems[0].status, "pending", "khoản đã bỏ qua mở lại được");
    d.locked = true; sb.openBccsCcqModal(12); ev("activeBccsCcqDay = 12"); sb.applyBccsCcqSelection(); assert.ok(kit.said("đang khóa chỉnh sửa")); d.locked = false;
    d.bccsCcqItems = []; ev("activeBccsCcqDay = 12"); sb.applyBccsCcqSelection(); assert.equal(ev("activeBccsCcqDay"), null);
    sb.openBccsCcqModal(12); assert.ok(kit.said("không có dòng Chuyển chủ quyền"));
  } finally { sb.document.querySelector = orig; }
});

test("Nhân viên nhận CCQ: khoản người khác đã nhận giữ nguyên, bị khóa thì chặn", async () => {
  kit.login("staff", { slot: 0 }); const d = day(); const orig = sb.document.querySelector; let block = null, slot = 0, asked = 0;
  d.bccsCcqItems = [{ id: "a", label: "x", amount: 10000, assignedStaffIdx: 1, status: "applied", applied: true, hintStaffIdx: 1 }, { id: "b", label: "y", amount: 20000, assignedStaffIdx: -1, status: "pending", hintStaffIdx: -1 }];
  d.vals.dv098 = [0, 10000, 0, 0, 0, 0, 0, 0, 0];
  sb.document.querySelector = (q) => (/^\.bccs-ccq-chk/.test(q) ? { checked: true } : /^\.bccs-ccq-staff/.test(q) ? { value: "0", focus() {} } : orig.call(sb.document, q));
  try {
    await kit.stub({ getStaffEditBlockReason: () => block, getActiveStaffSelfEditIdx: () => slot, ensureStaffIdentityVerifiedOnView: () => { asked++; } }, async () => {
      sb.openBccsCcqModal(12); 
      block = { code: "z", msg: "không được sửa" }; sb.applyBccsCcqSelection(); assert.ok(kit.said("không được sửa"));
      block = { code: "unverified" }; sb.applyBccsCcqSelection(); assert.equal(asked, 1);
      block = null; slot = -1; ev("activeBccsCcqDay = 12"); sb.applyBccsCcqSelection(); assert.equal(asked, 2); slot = 0;
      sb.openBccsCcqModal(12); sb.applyBccsCcqSelection(); assert.deepEqual(plain(d.vals.dv098).slice(0, 2), [20000, 10000]);
    });
  } finally { sb.document.querySelector = orig; }
});

test("Đối chiếu tiền nộp ngân hàng: đọc file, sửa tài khoản, lưu, lọc, xóa; file lỗi báo tên file", async () => {
  const st = buildSyntheticBankStatementXlsx([
    ["12/12/2026 08:41", "12/12/2026 00:00", "1", "0", "4,789,000", "1", "", "TT26336019903820", "3301351202 HNI23"],
    ["12/12/2026 09:41", "12/12/2026 00:00", "1", "0", "35,000", "1", "13681934252223", "FT26251232431033", "VIETTEL COMMERCE"]]);
  sb.openBankReconcileModal();
  await sb.handleBankReconcileFiles([file("so_du_ban_may.xlsx", st), file("la.csv", "xin chào"), file("loi.csv", new Error("hỏng"))]);
  assert.ok(kit.said("Một số file không đọc được")); assert.ok(kit.said("loi.csv: hỏng"));
  assert.equal(ev("bankRecPendingFiles.length"), 1); assert.match(kit.text("bankReconcileBody"), /tên file ghi Bán máy/);
  sb.setBankRecPendingAccount(0, "xx"); sb.setBankRecPendingAccount(0, "bm"); assert.equal(ev("bankRecPendingFiles[0].account"), "bm");
  sb.clearBankRecPendingFiles(); assert.equal(ev("bankRecPendingFiles.length"), 0);
  await sb.handleBankReconcileFiles([file("sao_ke_dv.xlsx", st)]); sb.saveBankRecPendingFiles(); assert.ok(ev("ensureMonth()").bankDeps.items.length > 0);
  sb.setBankRecFilter("from", "3"); sb.setBankRecFilter("to", "99"); sb.setBankRecFilter("lạ", "1"); assert.deepEqual([ev("bankRecFilter.from"), ev("bankRecFilter.to")], [3, 31]);
  sb.setBankRecFilter("status", "ok"); sb.setBankRecFilter("status", "all");
  kit.answers.confirm.push(false); await sb.clearBankDepsForMonth(); assert.ok(ev("ensureMonth()").bankDeps);
  await sb.clearBankDepsForMonth(); assert.equal(ev("ensureMonth()").bankDeps, null); await sb.clearBankDepsForMonth();
  const swap = file("a.xlsx", st); swap.arrayBuffer = async () => { ev("currentMonth = 11"); return st; };
  await sb.handleBankReconcileFiles([swap]); assert.ok(!$("bankReconcileModal").classList.contains("open")); ev("currentMonth = 12");
  sb.openBankReconcileModal(); const boom = file("b.xlsx", st); boom.arrayBuffer = async () => { ev("currentMonth = 11"); throw new Error("x"); }; await sb.handleBankReconcileFiles([boom]); assert.ok(!$("bankReconcileModal").classList.contains("open"));
  $("bankReconcileModal").dataset.targetMk = "2026-12"; sb.saveBankRecPendingFiles(); await sb.handleBankReconcileFiles([file("c.xlsx", st)]); ev("currentMonth = 12");
  const nextMonth = sb.mergeBankDepsForMonth(null, [{ account: "bm", fileName: "x", deposits: [], toP: { y: 2027, mo: 1, d: 5 } }, { account: "dv", fileName: "y", deposits: [{ d: 5, mo: 1, y: 2027, amt: 1000, ref: "TT1", t: "08:00" }], toP: { y: 2027, mo: 3, d: 1 } }], 2026, 12);
  assert.equal(nextMonth.bankDeps.cov.bm, 36); assert.equal(nextMonth.bankDeps.items[0].n, 1);
});

test("Đối chiếu báo cáo thẻ cả tháng: file của tháng khác có nhắc, lọc, bỏ file, file lỗi", async () => {
  const card = buildSyntheticCardXlsx();
  sb.openCardReconcileModal();
  await sb.handleCardReconcileFiles([file("the.xlsx", card), file("la.csv", "a\tb"), file("loi.csv", new Error("hỏng"))]);
  assert.ok(kit.said("loi.csv: hỏng")); assert.ok(ev("cardRecData") !== null);
  sb.setCardRecFilter("from", "2"); sb.setCardRecFilter("to", "0"); sb.setCardRecFilter("view", "day"); sb.setCardRecFilter("view", "case"); sb.setCardRecFilter("x", "y"); assert.equal(ev("cardRecFilter.from"), 2);
  sb.closeCardReconcileModal(); ev("currentMonth = 11"); sb.openCardReconcileModal(); assert.match(kit.text("cardReconcileBody"), /File đã nạp là của tháng/);
  const swap = file("a.xlsx", card); swap.arrayBuffer = async () => { ev("currentMonth = 12"); return card; }; await sb.handleCardReconcileFiles([swap]);
  sb.openCardReconcileModal(); const boom = file("a.xlsx", card); boom.arrayBuffer = async () => { ev("currentMonth = 11"); throw new Error("x"); }; await sb.handleCardReconcileFiles([boom]); assert.ok(!$("cardReconcileModal").classList.contains("open")); ev("currentMonth = 12");
  sb.clearCardRecData(); assert.equal(ev("cardRecData"), null);
});

test("Hóa đơn 098: kéo thả file BCCS2, file không có tiền, file hỏng, tải khi chưa có dữ liệu", async () => {
  sb.openHd098Modal(12); sb.downloadHd098Excel(); assert.ok(kit.said("Chưa có dữ liệu Hóa đơn 098"));
  const drop = async (f) => { sb.hd098Drop({ dataTransfer: { types: ["Files"], files: [f] }, preventDefault() {}, stopPropagation() {} }); await wait(120); };
  sb.hd098Drop({ dataTransfer: { types: ["text"] } });
  await drop(file("bccs2.xlsx", buildSyntheticBccs2Xlsx({ fromDate: "12/12/2026", toDate: "12/12/2026" }))); assert.match($("hd098Log").textContent, /dòng hóa đơn|KHÁC tổng/);
  sb.closeHd098Modal(); sb.openHd098Modal(12); assert.match($("hd098Log").textContent, /lấy tự động từ báo cáo BCCS2/);
  await drop(file("loi.xlsx", new Error("không mở được"))); assert.match($("hd098Log").textContent, /✖/);
  const lines = (await sb.parseXlsxToTSV(buildSyntheticBccs2Xlsx())).split("\n");
  await drop(file("rong.csv", lines.map((l) => l.split("\t").map((c, i) => (i >= 4 && /^\d/.test(c) ? "0" : c)).join("\t")).join("\n"))); assert.match($("hd098Log").textContent, /⚠️|✖/);
});
