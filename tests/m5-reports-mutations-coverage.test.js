"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { createM5Sandbox, resetSandboxDayEnv, getVnToday } = require("./helpers/m5-sandbox.js");

const sb = createM5Sandbox();
test.after(() => sb.__clearTimers());

function withTempUiStubs(stubs, fn) {
  const saved = {};
  for (const k of Object.keys(stubs)) {
    saved[k] = sb[k];
    sb[k] = stubs[k];
    if (sb.window && k in sb.window) sb.window[k] = stubs[k];
  }
  const cleanup = () => {
    for (const k of Object.keys(saved)) {
      sb[k] = saved[k];
      if (sb.window && k in sb.window) sb.window[k] = saved[k];
    }
  };
  try {
    const res = fn();
    if (res && typeof res.then === "function") return res.finally(cleanup);
    cleanup();
    return res;
  } catch (err) {
    cleanup();
    throw err;
  }
}

test("M5-CKDV-1: 12-ckdv-claims.js covers managerDedupeCkDv, managerAssignCk, toggleMyCkClaim, exclude/edit/restore & modal search", async () => {
  const { ty, tm, td } = getVnToday(sb);
  resetSandboxDayEnv(sb, { year: ty, month: tm, day: td });

  const seedCkReport = () => {
    sb.$eval(`{
      const m = ensureMonth();
      const d = m.days[${td}];
      d.vals.ck_dv = Array(9).fill(0);
      d.ckClaims = Array.from({ length: 9 }, () => []);
      d.ckDvReport = {
        total: 400000,
        count: 3,
        fileName: "ck_test.xlsx",
        uploadedAt: Date.now(),
        items: [
          { date: "12/12 09:00", counterAcc: "111", ref: "FT1001", desc: "Khach A nop", amount: 150000 },
          { date: "12/12 09:00", counterAcc: "111", ref: "FT1001", desc: "Khach A nop", amount: 150000 },
          { date: "12/12 10:30", counterAcc: "222", ref: "FT2002", desc: "Khach B mua", amount: 100000 }
        ],
        excludedItems: [
          { date: "12/12 08:00", counterAcc: "333", ref: "CRM01", desc: "NOP TIEN CRM", amount: 500000, crm: true }
        ],
        excludedTotal: 500000
      };
      activeCkDvDetailDay = ${td};
    }`);
  };
  seedCkReport();

  await withTempUiStubs({
    uiAlert: async () => {},
    uiConfirm: async () => true,
    uiPrompt: async () => "Khach chuyen nham"
  }, async () => {
    // 1. Render manager view with tx duplicates + search filter
    sb.renderCkDvDetailModal();
    assert.ok(sb.document.getElementById("ckDvDetailSub").innerHTML.includes("trùng mã giao dịch"));
    sb.document.getElementById("ckDvDetailSearch").value = "FT2002";
    sb.renderCkDvDetailModal();
    assert.ok(sb.document.getElementById("ckDvDetailTbody").innerHTML.includes("FT2002"));
    assert.equal(sb.document.getElementById("ckDvDetailTbody").innerHTML.includes("FT1001"), false);
    sb.document.getElementById("ckDvDetailSearch").value = "";
    sb.renderCkDvDetailModal();

    // 2. Dedupe duplicate FT1001 -> total drops by 150000 -> 250000
    await sb.managerDedupeCkDv(td);
    assert.equal(sb.$eval(`ensureMonth().days[${td}].ckDvReport.items.length`), 2);
    assert.equal(sb.$eval(`ensureMonth().days[${td}].ckDvReport.total`), 250000);

    // 3. Manager assigns FT1001 to slot 0, reassigns to slot 1, then removes from slot 1
    const items = sb.$eval(`ensureMonth().days[${td}].ckDvReport.items`);
    const idMap = sb.buildCkItemIdMap(items);
    const id1 = idMap.get(items[0]);
    const id2 = idMap.get(items[1]);

    await sb.managerAssignCk(td, id1, { value: "0" });
    assert.equal(sb.$eval(`ensureMonth().days[${td}].vals.ck_dv[0]`), 150000);

    await sb.managerAssignCk(td, id1, { value: "1" });
    assert.equal(sb.$eval(`ensureMonth().days[${td}].vals.ck_dv[0]`), 0);
    assert.equal(sb.$eval(`ensureMonth().days[${td}].vals.ck_dv[1]`), 150000);

    await sb.managerRemoveCkClaim(td, 1, id1);
    assert.equal(sb.$eval(`ensureMonth().days[${td}].vals.ck_dv[1]`), 0);

    // 4. Exclude unclaimed item id2, edit note, restore excluded item
    await sb.managerExcludeCkItem(td, id2);
    assert.equal(sb.$eval(`ensureMonth().days[${td}].ckDvReport.items.length`), 1);
    assert.equal(sb.$eval(`ensureMonth().days[${td}].ckDvReport.total`), 150000);
    await withTempUiStubs({ uiPrompt: async () => "Ghi chu da sua" }, async () => {
      await sb.managerEditExcludedCkNote(td, 1);
    });
    assert.equal(sb.$eval(`ensureMonth().days[${td}].ckDvReport.excludedItems[1].reason`), "Ghi chu da sua");
    await sb.managerRestoreExcludedCkItem(td, 1);
    assert.equal(sb.$eval(`ensureMonth().days[${td}].ckDvReport.items.length`), 2);
    assert.equal(sb.$eval(`ensureMonth().days[${td}].ckDvReport.total`), 250000);

    // 5. Staff viewer toggles own claim + duplicate conflict prompt
    sb.$eval(`{
      cloudUser = { uid: "u-st", email: "nv.phuong@hni23.vn" };
      cloudServerRole = "staff";
      cloudServerRoleChecked = true;
      cloudStaffPinnedSlot = 0;
      const d = ensureMonth().days[${td}];
      d.ckClaims[1] = [${JSON.stringify(id1)}];
    }`);
    sb.renderCkDvDetailModal();
    assert.ok(sb.document.getElementById("ckDvDetailFooterInfo").innerHTML.includes("Bạn đã chọn"));
    const chk = { checked: true };
    await sb.toggleMyCkClaim(td, id1, chk);
    assert.equal(sb.$eval(`ensureMonth().days[${td}].vals.ck_dv[0]`), 150000);
    // Untoggle
    chk.checked = false;
    await sb.toggleMyCkClaim(td, id1, chk);
    assert.equal(sb.$eval(`ensureMonth().days[${td}].vals.ck_dv[0]`), 0);

    sb.$eval(`cloudUser = null; cloudServerRole = null; cloudStaffPinnedSlot = null; activeCkDvDetailDay = null;`);
  });
});

test("M5-DEBT-1: 08-debt-split-month-cfg.js covers autoDebt edit, debtOverride, nopDay, autoPullPrevMonth, updDayMeta, splits & merge", async () => {
  resetSandboxDayEnv(sb, { year: 2026, month: 12, day: 10 });
  sb.$eval(`{
    db["2026-11"] = {
      staff: ensureMonth().staff,
      prevERP: 0,
      prevDV: 0,
      days: {
        "30": { ...createEmptyDay(), vals: { ...createEmptyDay().vals, erp: [400000, 0, 0, 0, 0, 0, 0, 0, 0] } }
      }
    };
    const d1 = ensureMonth().days[1];
    d1.vals.erp[0] = 500000;
    d1.vals.dv098[0] = 200000;
    d1.staffDenoms[0] = [1, 0, 0, 0, 0, 0, 0, 0, 0];
    const d2 = ensureMonth().days[2];
    d2.vals.erp[0] = 300000;
    d2.staffDenoms[0] = [0, 1, 1, 0, 0, 0, 0, 0, 0];
  }`);

  await withTempUiStubs({
    uiAlert: async () => {},
    uiConfirm: async () => true,
    uiPrompt: async (_m, def) => def
  }, async () => {
    // fallbackCopyText copy + error fallback
    sb.document.execCommand = () => true;
    await sb.fallbackCopyText("copy me");
    sb.document.execCommand = () => { throw new Error("blocked"); };
    await sb.fallbackCopyText("prompt fallback");

    // requestEditAutoDebt + updDebtOverride + resetDebtOverride
    const fakeInp = sb.document.createElement("input");
    fakeInp.readOnly = true;
    fakeInp.value = "100.000";
    fakeInp.dataset.raw = "100000";
    sb.document.body.appendChild(fakeInp);
    await sb.requestEditAutoDebt(2, "n1_erp", fakeInp);
    assert.equal(fakeInp.readOnly, false);
    sb.updDebtOverride(2, "n1_erp", "250000");
    assert.equal(sb.$eval(`ensureMonth().days[2].debtOverride.n1_erp`), 250000);
    sb.resetDebtOverride(2, "n1_erp");
    assert.equal(sb.$eval(`ensureMonth().days[2].debtOverride.n1_erp`), null);

    // autoPullPrevMonthDebt + V20.1 tiền nộp trong ngày trừ vào tổng công nợ
    sb.autoPullPrevMonthDebt();
    assert.equal(sb.$eval(`ensureMonth().prevERP`), 400000);
    const debtBefore = sb.$eval(`calcDay(2).totalDebtERP`);
    sb.updDayMeta(2, "nopDay_ERP", "150000");
    assert.equal(sb.$eval(`ensureMonth().days[2].nopDay_ERP`), 150000);
    assert.equal(sb.$eval(`calcDay(2).totalDebtERP`), debtBefore - 150000);
    sb.updDayMeta(2, "nopDay_ERP", "0");
    assert.equal(sb.$eval(`ensureMonth().days[2].nopDay_ERP`), undefined);
    // Ngày nghỉ (CN) sau ngày có nộp trong ngày: N-1 chỉ dồn phần chưa nộp
    const offInfo = JSON.parse(sb.$eval(`(() => {
      const m = ensureMonth();
      for (let dd = 2; dd <= 28; dd++) {
        if (getDayMeta(dd).isOff && !getDayMeta(dd - 1).isOff) {
          if (!m.days[dd - 1]) m.days[dd - 1] = createEmptyDay();
          const before = calcDay(dd).n1_erp;
          return JSON.stringify({ dd, before, prevBM: calcDay(dd - 1).tongBM });
        }
      }
      return "null";
    })()`));
    assert.ok(offInfo, "Tháng thử có ngày nghỉ sau ngày làm việc");
    {
      sb.updDayMeta(offInfo.dd - 1, "nopDay_ERP", "70000");
      assert.equal(sb.$eval(`calcDay(${offInfo.dd}).n1_erp`), offInfo.prevBM - 70000);
      sb.updDayMeta(offInfo.dd - 1, "nopDay_ERP", "0");
      assert.equal(sb.$eval(`calcDay(${offInfo.dd}).n1_erp`), offInfo.before);
    }

    // updDayMeta: note, satSubmit, nopN1_ERP
    sb.updDayMeta(2, "note", "Ghi chu QL test");
    sb.updDayMeta(2, "satSubmit", "Có");
    sb.updDayMeta(2, "nopN1_DV", "120000");
    assert.equal(sb.$eval(`ensureMonth().days[2].note`), "Ghi chu QL test");
    assert.equal(sb.$eval(`ensureMonth().days[2].satSubmit`), "Có");
    assert.equal(sb.$eval(`ensureMonth().days[2].nopN1_DV`), 120000);

    // updSplit, autoFillRemainingToDV, setDebtMergeMode, resetSplit, getDebtMergeCarriedMap
    sb.setDebtMergeMode(2, "on");
    assert.equal(sb.$eval(`ensureMonth().days[2].debtMerge`), "on");
    sb.updSplit(2, "bm", 0, 1);
    assert.equal(sb.$eval(`ensureMonth().days[2].splitBM[0]`), 1);
    sb.autoFillRemainingToDV(2);
    assert.ok(Array.isArray(sb.$eval(`ensureMonth().days[2].splitDV`)));
    sb.resetSplit(2);
    assert.equal(sb.$eval(`ensureMonth().days[2].splitBM`), null);
    assert.equal(typeof sb.getDebtMergeCarriedMap(), "object");

    // updMergeRange, updMergeSplit, autoFillMergeRemainingToDV, resetMergeSplit
    sb.updMergeRange("mergeFrom", 1);
    sb.updMergeRange("mergeTo", 2);
    sb.updMergeSplit("bm", 0, 2);
    assert.equal(sb.$eval(`ensureMonth().mergeSplitBM[0]`), 2);
    sb.autoFillMergeRemainingToDV(1, 2);
    assert.ok(Array.isArray(sb.$eval(`ensureMonth().mergeSplitDV`)));
    sb.resetMergeSplit();
    assert.equal(sb.$eval(`ensureMonth().mergeSplitBM`), null);

    // updMonthCfg branches
    sb.updMonthCfg("defaultSatSubmit", "Không");
    sb.updMonthCfg("depositorKey", "toan");
    sb.updMonthCfg("prevERP", 150000);
    sb.updMonthCfg("holidays", [1, 15, 99, 1]);
    assert.deepEqual(Array.from(sb.$eval(`ensureMonth().holidays`)), [1, 15]);
  });
});

test("M5-UNDO-1: 01-undo-redo.js covers Manager/Staff day, field, meta & month undo/redo + native input guard", async () => {
  const { ty, tm, td } = getVnToday(sb);
  resetSandboxDayEnv(sb, { year: ty, month: tm, day: td });

  await withTempUiStubs({ uiAlert: async () => {} }, async () => {
    // 1. Manager single-field val, staffDenoms, split, debtOverride, meta & staffNote undo/redo
    sb.$eval(`{
      const m = ensureMonth();
      m.days[${td}].vals.erp[0] = 100000;
      m.days[${td}].vals.ck_dv[0] = 50000;
      m.days[${td}].ckClaims[0] = ["ck01ab"];
      m.days[${td}].staffDenoms[0][0] = 2;
      m.days[${td}].staffNotes[0] = "Truoc";
    }`);
    sb.pushUndoState("Sua erp", `v-${td}-erp-0`);
    sb.$eval(`ensureMonth().days[${td}].vals.erp[0] = 999000;`);
    assert.equal(sb.performAppUndo(), false, "Blocked while report rows locked");
    sb.toggleReportRowsLock(td);
    assert.equal(sb.performAppUndo(), true);
    assert.equal(sb.$eval(`ensureMonth().days[${td}].vals.erp[0]`), 100000);
    assert.equal(sb.performAppRedo(), true);
    assert.equal(sb.$eval(`ensureMonth().days[${td}].vals.erp[0]`), 999000);
    sb.toggleReportRowsLock(td);

    // staffDenoms field undo
    sb.pushUndoState("Sua menh gia", `sd-${td}-0-0`);
    sb.$eval(`ensureMonth().days[${td}].staffDenoms[0][0] = 8;`);
    assert.equal(sb.performAppUndo(), true);
    assert.equal(sb.$eval(`ensureMonth().days[${td}].staffDenoms[0][0]`), 2);

    // staffNote field undo
    sb.pushUndoState("Sua ghi chu", `stnote-${td}-0`);
    sb.$eval(`ensureMonth().days[${td}].staffNotes[0] = "Sau";`);
    assert.equal(sb.performAppUndo(), true);
    assert.equal(sb.$eval(`ensureMonth().days[${td}].staffNotes[0]`), "Truoc");

    // Full day undo keeping newer remote staff slot arrival
    sb.pushUndoState("Sua ca ngay", null, td);
    await new Promise(r => setTimeout(r, 5));
    sb.$eval(`{
      const d = ensureMonth().days[${td}];
      d.vals.erp[0] = 123000;
      const before = JSON.stringify(extractDayForCloud(d));
      d.vals.cuoc[1] = 88000;
      noteRemoteDelta(getMonthKey(), ${td}, before, JSON.stringify(extractDayForCloud(d)));
    }`);
    assert.equal(sb.performAppUndo(), true);
    assert.equal(sb.$eval(`ensureMonth().days[${td}].vals.cuoc[1]`), 88000, "Newer staff slot arrival preserved");

    // Meta scope undo
    sb.pushUndoState("Sua meta", null, "meta");
    sb.$eval(`ensureMonth().prevERP = 555000;`);
    assert.equal(sb.performAppUndo(), true);
    assert.equal(sb.$eval(`ensureMonth().prevERP`), 0);

    // Month scope undo preserving locked day
    const otherDay = td === 1 ? 2 : 1;
    sb.$eval(`ensureMonth().days[${otherDay}].vals.erp[0] = 222000;`);
    sb.pushUndoState("Sua ca thang", null, null);
    sb.$eval(`{
      ensureMonth().days[${otherDay}].vals.erp[0] = 333000;
      ensureMonth().days[${otherDay}].locked = true;
    }`);
    assert.equal(sb.performAppUndo(), true);
    assert.equal(sb.$eval(`ensureMonth().days[${otherDay}].locked`), true, "Locked day preserved across month undo");
    assert.equal(sb.$eval(`ensureMonth().days[${otherDay}].vals.erp[0]`), 333000);

    // Staff-mode day undo (allowed field vs blocked report field vs meta block)
    sb.$eval(`{
      cloudUser = { uid: "u-st", email: "nv.phuong@hni23.vn" };
      cloudServerRole = "staff";
      cloudServerRoleChecked = true;
      cloudStaffPinnedSlot = 0;
      undoHistoryStack = [];
      redoHistoryStack = [];
      ensureMonth().days[${td}].vals.cuoc[0] = 10000;
    }`);
    sb.pushUndoState("NV sua cuoc", `v-${td}-cuoc-0`);
    sb.$eval(`ensureMonth().days[${td}].vals.cuoc[0] = 50000;`);
    assert.equal(sb.performAppUndo(), true);
    assert.equal(sb.$eval(`ensureMonth().days[${td}].vals.cuoc[0]`), 10000);

    // Blocked report key for staff undo
    sb.pushUndoState("Sua erp", `v-${td}-erp-0`);
    assert.equal(sb.performAppUndo(), false);
    sb.$eval(`cloudUser = null; cloudServerRole = null; cloudStaffPinnedSlot = null;`);

    // isActiveInputDirtyForNativeUndo branches
    const ta = sb.document.createElement("textarea");
    assert.equal(sb.isActiveInputDirtyForNativeUndo(ta), true);
    const inp = sb.document.createElement("input");
    inp.dataset.prevVal = "100";
    inp.value = "200";
    assert.equal(sb.isActiveInputDirtyForNativeUndo(inp), true);
    inp.value = "100";
    assert.equal(sb.isActiveInputDirtyForNativeUndo(inp), false);
  });
});

test("M5-FAB-1: 03-confirm-receipt-fab.js covers staffConfirmFab, diff reason modal, mandatory slip, unlockMyStaffConfirmToEdit & mgrReceiptModal", async () => {
  const { ty, tm, td } = getVnToday(sb);
  resetSandboxDayEnv(sb, { year: ty, month: tm, day: td });

  await withTempUiStubs({
    uiAlert: async () => {},
    uiConfirm: async () => true
  }, async () => {
    // 1. Staff FAB with diff -> opens staffDiffReasonModal -> select 'khac' -> submit -> slip
    sb.$eval(`{
      cloudUser = { uid: "u-st", email: "nv.phuong@hni23.vn" };
      cloudServerRole = "staff";
      cloudServerRoleChecked = true;
      cloudStaffPinnedSlot = 0;
      const d = ensureMonth().days[${td}];
      d.vals.erp[0] = 1000000;
      d.staffDenoms[0] = [1, 0, 0, 0, 0, 0, 0, 0, 0]; // 500k -> diff -500k
    }`);
    sb.renderStaffConfirmFab();
    const stFab = sb.document.getElementById("staffConfirmFab");
    assert.ok(stFab.innerHTML.includes("Giải trình chênh lệch"));

    await sb.confirmStaffCashClose();
    const diffModal = sb.document.getElementById("staffDiffReasonModal");
    assert.equal(diffModal.classList.contains("open"), true);
    const radios = diffModal.querySelectorAll('input[name="staffDiffReasonKind"]');
    assert.equal(radios.length, 2);
    radios[1].checked = true;
    const changeFn = radios[1]._listeners.get("change")?.[0];
    if (changeFn) changeFn();
    const ta = sb.document.getElementById("staffDiffReasonInput");
    ta.value = "Khach no 500k hen mai tra";
    const inpFn = ta._listeners.get("input")?.[0];
    if (inpFn) inpFn();
    assert.equal(sb.document.getElementById("btnStaffDiffReasonOk").disabled, false);

    // Submit diff reason modal -> auto-opens staffSlipModal -> close slip modal
    sb.document.getElementById("btnStaffDiffReasonOk").onclick();
    await new Promise(r => setTimeout(r, 40));
    assert.ok(sb.$eval(`ensureMonth().days[${td}].staffConfirms[0]?.ts > 0`));
    assert.ok(sb.$eval(`ensureMonth().days[${td}].staffNotes[0]`).includes("Khach no 500k"));
    sb.closeStaffSlipModal();

    // Unlock staff confirm to edit
    await sb.unlockMyStaffConfirmToEdit(td);
    assert.equal(sb.$eval(`ensureMonth().days[${td}].staffConfirms[0]`), null);

    // Matched amount confirm without diff modal -> mở thẳng phiếu, bắt buộc chọn ca + quản lý (V26.5)
    sb.updStaffDenom(td, 0, 0, 2);
    await sb.confirmStaffCashClose();
    await new Promise(r => setTimeout(r, 20));
    assert.equal(sb.document.getElementById("staffSlipModal").classList.contains("ss-must-pick"), true);
    assert.equal(sb.document.getElementById("staffSlipModal").classList.contains("open"), true);
    sb.closeStaffSlipModal();
    assert.ok(sb.$eval(`ensureMonth().days[${td}].staffConfirms[0]?.ts > 0`));

    // 2. Manager receipt FAB + modal + 2-click armed commit when 1 staff unconfirmed/diff
    sb.$eval(`{
      cloudUser = { uid: "u-mgr", email: "ql.toan@hni23.vn" };
      cloudServerRole = "manager";
      cloudServerRoleChecked = true;
      cloudStaffPinnedSlot = null;
      ensureMonth().days[${td}].vals.erp[1] = 200000;
      ensureMonth().days[${td}].staffDenoms[1] = [0, 0, 0, 0, 0, 0, 0, 0, 0];
    }`);
    sb.renderMgrReceiptFab();
    const mgrFab = sb.document.getElementById("mgrReceiptFab");
    assert.ok(mgrFab.innerHTML.includes("1/2 NV đã xác nhận"));

    sb.confirmManagerReceipt();
    const rcModal = sb.document.getElementById("mgrReceiptModal");
    assert.equal(rcModal.classList.contains("open"), true);
    assert.ok(rcModal.innerHTML.includes("Phương") && rcModal.innerHTML.includes("Toán"));

    // First click arms button (because Toán is unconfirmed), second click commits & locks day
    await sb.commitMgrReceiptFromModal(td);
    assert.equal(sb.document.getElementById("btnRcCommit").dataset.armed, "1");
    sb.$eval(`cloudConnected = true; cloudPendingDirtyKeys.clear();`); // V27.0: số đã gửi hết thì nhận tiền là khóa ngay
    await sb.commitMgrReceiptFromModal(td);
    assert.equal(sb.$eval(`ensureMonth().days[${td}].locked`), true);
    assert.ok(sb.$eval(`ensureMonth().days[${td}].mgrReceipt?.ts > 0`));

    sb.$eval(`cloudConnected = false; cloudUser = null; cloudServerRole = null;`);
  });
});

test("M5-EDGE-REPORTS-FAB: 12-ckdv-claims error guards, 08-debt/split validation, 01-undo-redo edge & 03-fab all visual states", async () => {
  const { ty, tm, td } = getVnToday(sb);
  resetSandboxDayEnv(sb, { year: ty, month: tm, day: td });

  await withTempUiStubs({ uiAlert: async () => {}, uiConfirm: async () => true, uiPrompt: async () => "" }, async () => {
    // 1. 12-ckdv-claims.js unit & modal error guards
    assert.equal(sb.excludeCkDvItemFromDay(null, "x", "n", "q").error, "no_report");
    const dTest = sb.$eval(`ensureMonth().days[${td}]`);
    dTest.ckDvReport = { items: [{ date: "12/12", ref: "R1", desc: "D", amount: 50000 }], excludedItems: [{ amount: 1000, manualExcluded: false }], total: 50000 };
    const id1 = sb.buildCkItemIdMap(dTest.ckDvReport.items).get(dTest.ckDvReport.items[0]);
    assert.equal(sb.excludeCkDvItemFromDay(dTest, id1, "", "q").error, "empty_note");
    assert.equal(sb.excludeCkDvItemFromDay(dTest, "missing", "note", "q").error, "not_found");
    dTest.ckClaims[0] = [id1];
    assert.equal(sb.excludeCkDvItemFromDay(dTest, id1, "note", "q").error, "claimed");
    assert.equal(sb.restoreExcludedCkDvItemToDay(dTest, 0).error, "not_manual");
    assert.equal(sb.restoreExcludedCkDvItemToDay(dTest, 99).error, "not_found");

    // Empty & locked guards on modal handlers
    dTest.locked = true;
    const lockedAlerts = [];
    await withTempUiStubs({ uiAlert: async (m) => lockedAlerts.push(String(m)) }, async () => {
      await sb.managerDedupeCkDv(td);
      await sb.managerAssignCk(td, id1, { value: "1" });
      await sb.managerRemoveCkClaim(td, 0, id1);
      await sb.managerExcludeCkItem(td, id1);
      assert.equal(lockedAlerts.length, 4);
      assert.equal(dTest.ckDvReport.items.length, 1);
      assert.deepEqual(Array.from(dTest.ckClaims[0]), [id1]);

      dTest.locked = false;
      lockedAlerts.length = 0;
      await sb.managerDedupeCkDv(td); // no duplicates
      assert.ok(sb.document.getElementById("hniToast").textContent.includes("không có khoản trùng"));
      await sb.managerAssignCk(td, id1, { value: "0" }); // already belongs to slot 0
      assert.ok(sb.document.getElementById("hniToast").textContent.includes("đã là của"));
      await sb.managerExcludeCkItem(td, id1); // claimed error
      assert.ok(lockedAlerts.some(a => a.includes("đang có nhân viên nhận")));
    });
    sb.$eval(`activeCkDvDetailDay = ${td}; ensureMonth().days[${td}].ckDvReport = null;`);
    sb.renderCkDvDetailModal();
    assert.ok(sb.document.getElementById("ckDvDetailSub").textContent.includes("Chưa nạp"));
    sb.$eval(`activeCkDvDetailDay = null;`);

    // 2. 08-debt-split-month-cfg.js guards
    dTest.locked = true;
    sb.updDebtOverride(td, "n1_erp", 100);
    sb.resetDebtOverride(td, "n1_erp");
    sb.updDayMeta(td, "note", "blocked");
    sb.updSplit(td, "bm", 0, 1);
    sb.autoFillRemainingToDV(td);
    sb.setDebtMergeMode(td, "on");
    sb.resetSplit(td);
    assert.equal(dTest.debtOverride.n1_erp, null);
    assert.equal(dTest.note, "");
    assert.equal(dTest.splitBM, null);
    assert.equal(dTest.debtMerge, "");
    dTest.locked = false;
    sb.updMonthCfg("defaultSatSubmit", "BAD");
    sb.updMonthCfg("depositorKey", "bad_key");
    sb.updMonthCfg("prevERP", NaN);
    sb.updMonthCfg("holidays", "not-arr");
    sb.updMergeRange("mergeFrom", "abc");
    assert.equal(sb.$eval(`ensureMonth().defaultSatSubmit`), "Có");
    assert.equal(sb.$eval(`ensureMonth().depositorKey`), "toan");
    assert.equal(sb.$eval(`ensureMonth().mergeFrom`), 1);

    // 3. 01-undo-redo.js empty stacks & locked day & app-locked
    sb.$eval(`undoHistoryStack = []; redoHistoryStack = [];`);
    assert.equal(sb.performAppUndo(), false);
    assert.equal(sb.performAppRedo(), false);
    sb.pushUndoState("Day locked", null, td);
    sb.$eval(`ensureMonth().days[${td}].locked = true;`);
    assert.equal(sb.performAppUndo(), false);
    sb.$eval(`ensureMonth().days[${td}].locked = false;`);

    // 4. 03-confirm-receipt-fab.js all visual states + 'le' diff reason + clean manager commit
    sb.$eval(`{
      cloudUser = { uid: "u-st", email: "nv.phuong@hni23.vn" };
      cloudServerRole = "staff";
      cloudServerRoleChecked = true;
      cloudStaffPinnedSlot = null;
      staffSelfEditCtx.erpCode = "";
    }`);
    sb.renderStaffConfirmFab();
    assert.ok(sb.document.getElementById("staffConfirmFab").innerHTML.includes("Nhập Mã NV"));

    // Locked day w/ and w/o mgrReceipt
    sb.$eval(`cloudStaffPinnedSlot = 0; ensureMonth().days[${td}].locked = true;`);
    sb.renderStaffConfirmFab();
    assert.ok(sb.document.getElementById("staffConfirmFab").innerHTML.includes("đã khóa sổ"));
    sb.$eval(`ensureMonth().days[${td}].mgrReceipt = { ts: 1700000000000, time: "21:30", who: "Toán", sig: "x" };`);
    sb.renderStaffConfirmFab();
    assert.ok(sb.document.getElementById("staffConfirmFab").innerHTML.includes("Quản lý đã nhận tiền"));

    // Past day view-only FAB
    const pastDay = td === 1 ? 2 : 1;
    sb.$eval(`ensureMonth().days[${td}].locked = false; currentTab = "day-${pastDay}";`);
    sb.renderStaffConfirmFab();
    assert.ok(sb.document.getElementById("staffConfirmFab").innerHTML.includes("Chỉ xem"));

    // 'le' radio diff reason path on today
    sb.$eval(`{
      currentTab = "day-${td}";
      const d = ensureMonth().days[${td}];
      d.vals.erp[0] = 500000;
      d.staffDenoms[0] = [0, 2, 0, 0, 0, 0, 0, 0, 0]; // 400k -> diff -100k
      d.staffConfirms[0] = null;
      d.mgrReceipt = null;
      invalidatePerfCaches();
    }`);
    await sb.confirmStaffCashClose();
    const diffModal = sb.document.getElementById("staffDiffReasonModal");
    const radios = diffModal.querySelectorAll('input[name="staffDiffReasonKind"]');
    radios[0].checked = true;
    const chFn = radios[0]._listeners.get("change")?.[0];
    if (chFn) chFn();
    sb.document.getElementById("btnStaffDiffReasonOk").onclick();
    await new Promise(r => setTimeout(r, 30));
    assert.equal(sb.$eval(`ensureMonth().days[${td}].staffConfirms[0]?.reason`), "Chênh lệch tiền lẻ");
    sb.closeStaffSlipModal();

    // Manager FAB states: unlocked after receipt, locked after receipt, 2-click arm khi còn việc sót
    sb.$eval(`{
      cloudUser = null; cloudServerRole = null; cloudStaffPinnedSlot = null;
      const d = ensureMonth().days[${td}];
      d.vals.erp[0] = 500000;
      d.staffDenoms[0] = [1, 0, 0, 0, 0, 0, 0, 0, 0];
      d.staffConfirms[0] = { ts: 1700000000000, time: "12:00", who: "P", sig: "500000|500000" };
      d.mgrReceipt = { ts: 1700000001000, time: "22:00", who: "T", sig: "0:500000|500000" };
      d.locked = false;
      invalidatePerfCaches();
    }`);
    sb.renderMgrReceiptFab();
    assert.ok(sb.document.getElementById("mgrReceiptFab").innerHTML.includes("Nhận lại tiền"));
    sb.$eval(`ensureMonth().days[${td}].locked = true;`);
    sb.renderMgrReceiptFab();
    assert.ok(sb.document.getElementById("mgrReceiptFab").innerHTML.includes("Đã nhận tiền lúc"));
    sb.$eval(`ensureMonth().days[${td}].locked = false; ensureMonth().days[${td}].mgrReceipt = null;`);
    sb.openMgrReceiptModal(td);
    // V25.1: còn thiếu báo cáo BCCS2 nên lần bấm đầu chỉ nhắc, lần thứ hai mới khóa
    await sb.commitMgrReceiptFromModal(td);
    assert.equal(sb.$eval(`ensureMonth().days[${td}].locked`), false);
    await sb.commitMgrReceiptFromModal(td);
    assert.equal(sb.$eval(`ensureMonth().days[${td}].locked`), true);
  });
});

test("M5-BRANCH-CKDV-DEBT-FAB: 12-ckdv-claims, 08-debt-split, 09-staff-slots & 03-fab remaining guard/confirm branches", async () => {
  const { ty, tm, td } = getVnToday(sb);
  resetSandboxDayEnv(sb, { year: ty, month: tm, day: td });

  const brAlerts = [];
  await withTempUiStubs({ uiAlert: async (m) => brAlerts.push(String(m)), uiConfirm: async () => false, uiPrompt: async () => null }, async () => {
    // 1. 12-ckdv-claims.js: uiConfirm=false, staff blocks, invalid inputs, duplicate staff render
    sb.$eval(`{
      const d = ensureMonth().days[${td}];
      d.ckDvReport = {
        total: 100000,
        items: [
          { date: "12/12", ref: "FT9", desc: "CK9", amount: 50000 },
          { date: "12/12", ref: "FT9", desc: "CK9", amount: 50000 }
        ],
        excludedItems: [{ date: "12/12", ref: "EX1", desc: "Da loai", amount: 20000, manualExcluded: true, reason: "Ly do cu", excludedBy: "QL", excludedAt: Date.now() }]
      };
      const id0 = buildCkItemIdMap(d.ckDvReport.items).get(d.ckDvReport.items[0]);
      d.ckClaims[1] = [id0];
      d.ckClaims[2] = [id0]; // duplicate across 2 slots
      activeCkDvDetailDay = ${td};
    }`);
    sb.renderCkDvDetailModal(); // renders dup + manualExcluded
    assert.ok(sb.document.getElementById("ckDvDetailTbody").innerHTML.includes("Trùng"));
    const items = sb.$eval(`ensureMonth().days[${td}].ckDvReport.items`);
    const id0 = sb.buildCkItemIdMap(items).get(items[0]);
    await sb.managerDedupeCkDv(td); // uiConfirm=false -> aborts
    await sb.managerAssignCk(td, id0, null);
    await sb.managerAssignCk(td, id0, { value: "abc" });
    await sb.managerAssignCk(td, id0, { value: "99" });
    await sb.managerAssignCk(td, id0, { value: "0" }); // uiConfirm=false -> aborts transfer
    await sb.managerRemoveCkClaim(td, 1, id0); // uiConfirm=false
    await sb.managerExcludeCkItem(td, sb.buildCkItemIdMap(items).get(items[1])); // uiPrompt=null
    await sb.managerEditExcludedCkNote(td, 0); // uiPrompt=null
    await sb.managerRestoreExcludedCkItem(td, 0); // uiConfirm=false
    assert.equal(sb.$eval(`ensureMonth().days[${td}].ckDvReport.items.length`), 2);
    assert.deepEqual(Array.from(sb.$eval(`ensureMonth().days[${td}].ckClaims[1]`)), [id0]);
    assert.equal(sb.$eval(`ensureMonth().days[${td}].ckDvReport.excludedItems.length`), 1);

    // Staff blocked actions on 12-ckdv-claims + toggleMyCkClaim reject/blocked
    brAlerts.length = 0;
    sb.$eval(`cloudUser = { uid: "u-st", email: "nv@hni23.vn" }; cloudServerRole = "staff"; cloudStaffPinnedSlot = null; staffSelfEditCtx.erpCode = "";`);
    sb.renderCkDvDetailModal(); // staff with txDupN > 0 & mySlotCk < 0
    await sb.managerDedupeCkDv(td);
    await sb.managerAssignCk(td, id0, { value: "0" });
    await sb.managerRemoveCkClaim(td, 1, id0);
    await sb.managerExcludeCkItem(td, id0);
    await sb.managerEditExcludedCkNote(td, 0);
    await sb.managerRestoreExcludedCkItem(td, 0);
    assert.equal(brAlerts.length, 6);
    const chk = { checked: true };
    await sb.toggleMyCkClaim(td, id0, chk); // unverified -> reverts
    assert.equal(chk.checked, false);

    sb.$eval(`cloudStaffPinnedSlot = 0;`);
    chk.checked = true;
    await sb.toggleMyCkClaim(td, id0, chk); // uiConfirm=false on dup claim -> reverts
    assert.equal(chk.checked, false);

    // 2. 08-debt-split-month-cfg.js: staff blocks & invalid args & unchanged sync
    sb.updDebtOverride(td, "n1_erp", 500);
    sb.resetDebtOverride(td, "n1_erp");
    sb.autoPullPrevMonthDebt();
    sb.updDayMeta(td, "note", "blocked");
    sb.updSplit(td, "bm", 0, 1);
    sb.autoFillRemainingToDV(td);
    sb.setDebtMergeMode(td, "on");
    sb.resetSplit(td);
    sb.updMergeRange("mergeFrom", 1);
    sb.resetMergeSplit();
    sb.autoFillMergeRemainingToDV(1, 2);
    sb.updMergeSplit("bm", 0, 1);
    sb.updMonthCfg("prevERP", 100);
    sb.openStaffSlotModal(0); // staff non-editable view
    assert.equal(sb.$eval(`ensureMonth().days[${td}].debtOverride.n1_erp`), null);
    assert.equal(sb.$eval(`ensureMonth().prevERP`), 0);

    // Manager unchanged split/mergeSplit + invalid args
    sb.$eval(`cloudUser = null; cloudServerRole = null; cloudStaffPinnedSlot = null;`);
    sb.updSplit(99, "bm", 0, 1);
    sb.updSplit(td, "dv", 0, 0);
    sb.updMergeSplit("dv", 0, 0);
    sb.updMonthCfg("prevDV", 250000);
    assert.equal(sb.$eval(`ensureMonth().prevDV`), 250000);
    sb.updDayMeta(td, "satSubmit", "INVALID");
    sb.updDayMeta(td, "note", { bad: 1 });
    assert.equal(sb.$eval(`ensureMonth().days[${td}].satSubmit`), "");
    assert.equal(sb.$eval(`ensureMonth().days[${td}].note`), "");
    const debtInp = { readOnly: true, blur() {} };
    await sb.requestEditAutoDebt(td, "n1_erp", debtInp); // uiConfirm=false
    assert.equal(debtInp.readOnly, true);

    // 3. 09-staff-slots.js error & validation branches
    brAlerts.length = 0;
    const origName0 = sb.$eval(`ensureMonth().staff[0].name`);
    await sb.submitStaffSlotSwap(99);
    await sb.submitStaffSlotLeave(99);
    await sb.undoLatestStaffSwap(99);
    await sb.undoLatestStaffSwap(0); // no swap history
    sb.openStaffSlotModal(0);
    sb.document.getElementById("ssmName").value = origName0; // same name
    sb.document.getElementById("ssmFrom").value = "5";
    await sb.submitStaffSlotSwap(0);
    sb.document.getElementById("ssmName").value = "Toán"; // duplicate name
    await sb.submitStaffSlotSwap(0); // uiConfirm=false
    await sb.submitStaffSlotLeave(5); // empty slot NV6
    assert.ok(brAlerts.length >= 2);
    assert.equal(sb.$eval(`ensureMonth().staff[0].name`), origName0);
    await sb.updStaffCfg(0, "erpCode", sb.$eval(`ensureMonth().staff[1].erpCode || "700102"`)); // ERP conflict if set

    // 4. 03-confirm-receipt-fab.js: compactFab, mandatory slip, unlock confirm=false, deviceCheck=false
    const fabBtn = sb.document.createElement("button");
    fabBtn.innerHTML = `✅ Nút FAB<small>phụ</small>`;
    sb.compactFab(fabBtn);
    const firstCfHtml = fabBtn.dataset.cfHtml;
    assert.ok(firstCfHtml && fabBtn.getAttribute("aria-label").includes("Nút FAB"));
    sb.compactFab(fabBtn); // idempotent dataset.cfHtml hit
    assert.equal(fabBtn.dataset.cfHtml, firstCfHtml);

    sb.$eval(`cloudUser = { uid: "u-st", email: "nv@hni23.vn" }; cloudServerRole = "staff"; cloudStaffPinnedSlot = 0; currentTab = "day-${td}";`);
    await sb.confirmStaffCashClose(); // uiConfirm=false
    assert.equal(sb.$eval(`ensureMonth().days[${td}].staffConfirms[0]`), null);
    await sb.unlockMyStaffConfirmToEdit(td); // !cf branch

    // V26.5: phiếu sau khi chốt không thoát bằng Esc
    await sb.openHandoverSlipThenEnd(td, 0, "done");
    assert.equal(sb.document.getElementById("staffSlipModal").classList.contains("open"), true);
    sb.document.dispatchEvent(new sb.KeyboardEvent("keydown", { key: "Escape" }));
    assert.equal(sb.document.getElementById("staffSlipModal").classList.contains("open"), true);
    sb.closeStaffSlipModal();

    // Manager commit blocked when finishDayDeviceCheck returns false (1st click arms unconfirmed staff, 2nd click invokes check)
    sb.$eval(`cloudUser = null; cloudServerRole = null; cloudStaffPinnedSlot = null; ensureMonth().days[${td}].vals.erp[0] = 100000;`);
    sb.openMgrReceiptModal(td);
    let devCheckCalls = 0;
    const origFdc = sb.finishDayDeviceCheck;
    sb.finishDayDeviceCheck = async () => { devCheckCalls++; return false; };
    try {
      await sb.commitMgrReceiptFromModal(td);
      await sb.commitMgrReceiptFromModal(td);
    } finally {
      sb.finishDayDeviceCheck = origFdc;
    }
    assert.equal(devCheckCalls, 1);
    assert.equal(sb.$eval(`ensureMonth().days[${td}].locked`), false);
    sb.closeMgrReceiptModal();
    sb.$eval(`activeCkDvDetailDay = null;`);
  });
});

test("M5-CARD-MERGE-AUDIT-UNDO: 10b-card-detail-modal, 06-merge-audit-views & 01-undo-redo staff/field paths", async () => {
  const { ty, tm, td } = getVnToday(sb);
  resetSandboxDayEnv(sb, { year: ty, month: tm, day: td });

  const mutAlerts = [];
  await withTempUiStubs({ uiAlert: async (m) => mutAlerts.push(String(m)), uiConfirm: async () => true }, async () => {
    // 1. 10b-card-detail-modal.js: open, search, reassign, locked/staff guards
    sb.$eval(`{
      const d = ensureMonth().days[${td}];
      d.vals.vnpay = [150000, 0, 0, 0, 0, 0, 0, 0, 0];
      d.cardItems = [
        { id: "cd_1", key: "vnpay", staffIdx: 0, amount: 100000, detail: "12/12 | MP1 | HNI23 | P | KhachVipZ9 | HD1 | VNPay" },
        { id: "cd_2", key: "vnpay", staffIdx: 0, amount: 50000, detail: "12/12 | MP2 | HNI23 | P | KhachThuongY8 | HD2 | VNPay" }
      ];
    }`);
    sb.openCardDetailModal(td, "vnpay", 0, "KhachVipZ9");
    assert.ok(sb.document.getElementById("cardDetailTbody").innerHTML.includes("KhachVipZ9"));
    assert.equal(sb.document.getElementById("cardDetailTbody").innerHTML.includes("KhachThuongY8"), false);
    sb.document.getElementById("cardDetailSearch").value = "";
    sb.renderCardDetailModal();
    const sel = sb.document.getElementById("sel-reassign-cd_1");
    sel.value = "1";
    sb.reassignCardItem("cd_1");
    assert.equal(sb.$eval(`ensureMonth().days[${td}].vals.vnpay[0]`), 50000);
    assert.equal(sb.$eval(`ensureMonth().days[${td}].vals.vnpay[1]`), 100000);
    sb.debouncedRenderCardDetailModal();
    sb.debouncedRenderCkDvDetailModal();
    sb.debouncedRenderCardPickModal();
    await new Promise(r => setTimeout(r, 140));
    sb.closeCardDetailModal();

    // Staff privacy block on openCardDetailModal
    mutAlerts.length = 0;
    sb.$eval(`cloudUser = { uid: "u-st", email: "nv@hni23.vn" }; cloudServerRole = "staff"; cloudStaffPinnedSlot = 0;`);
    sb.openCardDetailModal(td, "vnpay", 1);
    assert.equal(sb.document.getElementById("cardDetailModal").classList.contains("open"), false);
    assert.ok(mutAlerts.some(a => a.includes("của chính mình")));
    sb.openCardDetailModal(td, "vnpay", 0);
    assert.equal(sb.document.getElementById("cardDetailModal").classList.contains("open"), true);
    sb.reassignCardItem("cd_2"); // blocked for staff
    assert.equal(sb.$eval(`ensureMonth().days[${td}].vals.vnpay[0]`), 50000);
    sb.closeCardDetailModal();
    sb.$eval(`cloudUser = null; cloudServerRole = null; cloudStaffPinnedSlot = null;`);

    // 2. 06-merge-audit-views.js: renderMergeView, renderAuditView, debtMergeBar & slipNote
    sb.$eval(`{
      const m = ensureMonth();
      m.days[1] = createEmptyDay(); // hôm nay là ngày 1 thì bỏ số của phần trên
      const d1 = m.days[1];
      d1.vals.erp[0] = 500000;
      d1.staffDenoms[0] = [1, 0, 0, 0, 0, 0, 0, 0, 0];
      d1.satSubmit = "Không";
      d1.note = "N1 note";
      const d2 = m.days[2];
      d2.vals.erp[0] = 200000;
      d2.vals.ck_dv[0] = 30000;
      d2.staffDenoms[0] = [0, 1, 0, 0, 0, 0, 0, 0, 0];
      d2.ckDvReport = { total: 50000, items: [] }; // ckDiff = -20k
      d2.debtMerge = "on";
      m.days[3].debtMerge = "off"; // ngày 3 có thể rơi vào cuối tuần và gộp tiếp cả ngày 1, 2
      m.holidays = [2];
      m.mergeFrom = 1;
      m.mergeTo = 2;
      invalidatePerfCaches();
    }`);
    const mergeHtml = sb.renderMergeView();
    assert.ok(mergeHtml.includes("Nộp gộp nhiều ngày"));
    const auditHtml = sb.renderAuditView();
    assert.ok(auditHtml.includes("Tổng tiền mặt bán máy") && auditHtml.includes("Gộp N2"));
    const c1 = sb.calcDay(1), c2 = sb.calcDay(2);
    assert.ok(sb.getDebtMergeSlipDateStr(c2).includes("/") && sb.renderDebtMergeSlipNote(1, c1).includes("gộp vào"));
    assert.ok(sb.renderDebtMergeBar(2, c2, sb.ensureMonth().days[2], "", false).includes("GỘP công nợ"));
    sb.$eval(`cloudUser = { uid: "u-st", email: "nv@hni23.vn" }; cloudServerRole = "staff";`);
    assert.ok(sb.renderMergeView().includes("chỉ dành cho tài khoản Quản lý"));
    assert.ok(sb.renderAuditView().includes("Chỉ Quản lý"));

    // 3. 01-undo-redo.js remaining single-field & staff month-scope branches
    sb.$eval(`cloudUser = null; cloudServerRole = null; cloudStaffPinnedSlot = null; ensureMonth().days[${td}] = createEmptyDay(); invalidatePerfCaches();`);
    sb.pushUndoState("Split", `sp-${td}-bm-0`);
    sb.$eval(`ensureMonth().days[${td}].splitBM = [9, 0, 0, 0, 0, 0, 0, 0, 0];`);
    assert.equal(sb.performAppUndo(), true);
    assert.equal(sb.$eval(`ensureMonth().days[${td}].splitBM`), null);
    sb.pushUndoState("Debt", `debt-${td}-n1_erp`);
    sb.$eval(`ensureMonth().days[${td}].debtOverride.n1_erp = 77000;`);
    assert.equal(sb.performAppUndo(), true);
    assert.equal(sb.$eval(`ensureMonth().days[${td}].debtOverride.n1_erp`), null);
    sb.pushUndoState("Meta", `meta-${td}-note`);
    sb.$eval(`ensureMonth().days[${td}].note = "Moi";`);
    assert.equal(sb.performAppUndo(), true);
    assert.equal(sb.$eval(`ensureMonth().days[${td}].note`), "");

    // Staff single-field sd & stnote & month-scope undo
    sb.$eval(`{
      cloudUser = { uid: "u-st", email: "nv@hni23.vn" };
      cloudServerRole = "staff";
      cloudStaffPinnedSlot = 0;
      undoHistoryStack = [];
      redoHistoryStack = [];
      ensureMonth().days[${td}].staffDenoms[0][0] = 1;
      ensureMonth().days[${td}].staffNotes[0] = "Truoc";
    }`);
    sb.pushUndoState("NV sd", `sd-${td}-0-0`);
    sb.$eval(`ensureMonth().days[${td}].staffDenoms[0][0] = 4;`);
    assert.equal(sb.performAppUndo(), true);
    assert.equal(sb.$eval(`ensureMonth().days[${td}].staffDenoms[0][0]`), 1);

    sb.pushUndoState("NV note", `stnote-${td}-0`);
    sb.$eval(`ensureMonth().days[${td}].staffNotes[0] = "Sau";`);
    assert.equal(sb.performAppUndo(), true);
    assert.equal(sb.$eval(`ensureMonth().days[${td}].staffNotes[0]`), "Truoc");

    sb.pushUndoState("NV month", null, null);
    sb.$eval(`ensureMonth().days[${td}].vals.cuoc[0] = 44000;`);
    assert.equal(sb.performAppUndo(), true);
    assert.equal(sb.$eval(`ensureMonth().days[${td}].vals.cuoc[0]`), 0);
    sb.$eval(`cloudUser = null; cloudServerRole = null; cloudStaffPinnedSlot = null;`);
  });
});

test("M5-FINAL-BRANCH-MUT: remaining branches in 12-ckdv, 08-debt, 09-staff-slots, 07-clear-data & 03-fab", async () => {
  const { ty, tm, td } = getVnToday(sb);
  resetSandboxDayEnv(sb, { year: ty, month: tm, day: td });

  const finalMutAlerts = [];
  await withTempUiStubs({ uiAlert: async (m) => finalMutAlerts.push(String(m)), uiConfirm: async () => true, uiPrompt: async () => "   " }, async () => {
    // 1. 12-ckdv-claims.js: empty prompt, unchanged note, matched footer, dup staff, locked excluded view
    sb.$eval(`{
      const d = ensureMonth().days[${td}];
      d.ckDvReport = {
        total: 100000,
        items: [{ date: "12/12", ref: "R1", desc: "D1", amount: 100000 }],
        excludedItems: [{ date: "12/12", ref: "E1", desc: "Ex", amount: 20000, manualExcluded: true, reason: "Ly do E1" }]
      };
      const id0 = buildCkItemIdMap(d.ckDvReport.items).get(d.ckDvReport.items[0]);
      d.ckClaims[0] = [id0];
      d.vals.ck_dv[0] = 100000;
      activeCkDvDetailDay = ${td};
    }`);
    sb.renderCkDvDetailModal();
    assert.ok(sb.document.getElementById("ckDvDetailFooterInfo").innerHTML.includes("Khớp 0 đ"));
    const id0 = sb.buildCkItemIdMap(sb.$eval(`ensureMonth().days[${td}].ckDvReport.items`)).get(sb.$eval(`ensureMonth().days[${td}].ckDvReport.items[0]`));
    await sb.managerEditExcludedCkNote(td, 0); // empty trimmed prompt -> alert
    assert.ok(finalMutAlerts.some(a => a.includes("không được để trống")));
    assert.equal(sb.$eval(`ensureMonth().days[${td}].ckDvReport.excludedItems[0].reason`), "Ly do E1");
    await withTempUiStubs({ uiPrompt: async () => "Ly do E1" }, async () => {
      await sb.managerEditExcludedCkNote(td, 0); // unchanged note toast
      assert.ok(sb.document.getElementById("hniToast").textContent.includes("không thay đổi"));
    });
    sb.$eval(`{
      const d = ensureMonth().days[${td}];
      d.ckClaims[0] = [];
      d.vals.ck_dv[0] = 0;
      d.locked = true;
    }`);
    sb.renderCkDvDetailModal(); // locked + manualExcluded without action buttons
    assert.equal(sb.document.getElementById("ckDvExcludedBox").innerHTML.includes("managerEditExcludedCkNote"), false);
    sb.$eval(`ensureMonth().days[${td}].locked = false;`);
    finalMutAlerts.length = 0;
    await sb.managerExcludeCkItem(td, id0); // empty trimmed prompt -> alert
    assert.ok(finalMutAlerts.some(a => a.includes("nhập ghi chú")));
    assert.equal(sb.$eval(`ensureMonth().days[${td}].ckDvReport.items.length`), 1);
    sb.$eval(`activeCkDvDetailDay = null;`);

    // 2. 08-debt-split-month-cfg.js: unchanged meta/split/merge, DOM sync, invalid args
    sb.updDebtOverride(99, "n1_erp", 100);
    sb.updDebtOverride(td, "bad_field", 100);
    sb.updDebtOverride(td, "n1_erp", 100, { readOnly: true });
    assert.equal(sb.$eval(`ensureMonth().days[${td}].debtOverride.n1_erp`), null);
    sb.updDayMeta(td, "note", sb.$eval(`ensureMonth().days[${td}].note`));
    sb.updDayMeta(td, "satSubmit", sb.$eval(`ensureMonth().days[${td}].satSubmit`));
    sb.updDayMeta(td, "nopN1_ERP", 0);
    sb.updSplit(td, "bm", 0, 0);
    sb.updMergeRange("bad", 1);
    sb.updMergeRange("mergeFrom", sb.$eval(`ensureMonth().mergeFrom`));
    sb.autoFillMergeRemainingToDV(99, 100);
    sb.updMergeSplit("bad", 0, 1);
    assert.equal(sb.$eval(`ensureMonth().days[${td}].splitBM`), null);
    assert.equal(sb.$eval(`ensureMonth().mergeSplitBM`), null);

    // 3. 09-staff-slots.js: applyStaffReplacementFromDay w/ existing override, findStaffErpConflict, staffConfig locked, updStaffCfg paths
    sb.$eval(`{
      const m = ensureMonth();
      m.staff[0].fullName = "Nguyen Phuong";
      m.staff[0].erpCode = "700101";
      m.staff[1].erpCode = "700102";
      m.days[1].vals.erp[0] = 100000;
      m.days[1].dayStaffOverrides = { "0": { name: "Tam Ngay 1" } };
      m.days[2].vals.erp[0] = 100000;
    }`);
    const runs = sb.computeStaffSlotHistory(sb.ensureMonth(), 0);
    assert.ok(runs.length >= 1);
    sb.saveStaffAuthConfig({ salt: "s", hash: sb.hashStaffPassword("Mgr123", "s"), hint: "h" });
    sb.$eval(`staffConfigUnlocked = false; managerSessionUntil = 0; cloudUser = null;`);
    await sb.updStaffCfg(0, "name", "Blocked"); // locked by staff pw
    assert.notEqual(sb.$eval(`ensureMonth().staff[0].name`), "Blocked");
    sb.grantManagerSession();
    finalMutAlerts.length = 0;
    await sb.updStaffCfg(0, "erpCode", "700102"); // ERP conflict
    assert.equal(sb.$eval(`ensureMonth().staff[0].erpCode`), "700101");
    assert.ok(finalMutAlerts.some(a => a.includes("700102")));
    await sb.updStaffCfg(0, "bccs", "USER_BCCS");
    assert.equal(sb.$eval(`ensureMonth().staff[0].bccs`), "USER_BCCS");
    await withTempUiStubs({ uiPrompt: async () => String(td) }, async () => {
      await sb.updStaffCfg(0, "name", "Phuong Swap");
    });
    assert.equal(sb.$eval(`ensureMonth().staff[0].name`), "Phuong Swap");
    await sb.undoLatestStaffSwap(0);
    assert.notEqual(sb.$eval(`ensureMonth().staff[0].name`), "Phuong Swap");
    sb.lockManagerSessionNow(true);
    assert.equal(sb.$eval(`staffConfigUnlocked`), false);
    sb.saveStaffAuthConfig(null);

    // 4. 07-clear-data.js: bccsCcqItems/calcLog check, onClearStaffDayChange, switchClearDataTab, locked/empty execute
    sb.$eval(`{
      const d = ensureMonth().days[5];
      d.vals.erp[0] = 0;
      d.calcLog = { "erp-0": ["10+20"] };
    }`);
    assert.equal(sb.doesStaffHaveAnyDayDataFull(5, 0), true);
    sb.openClearDataModal("staff", 5, 0);
    sb.onClearStaffDayChange();
    sb.switchClearDataTab("day");
    sb.closeClearDataModal();

    // Locked day & empty day clear attempts
    sb.$eval(`ensureMonth().days[5].locked = true;`);
    sb.openClearDataModal("day", 5);
    finalMutAlerts.length = 0;
    await sb.executeClearDataAction();
    assert.ok(finalMutAlerts.some(a => a.includes("khóa sổ")));
    assert.equal(sb.$eval(`ensureMonth().days[5].locked`), true);
    sb.$eval(`ensureMonth().days[5].locked = false; ensureMonth().days[5].calcLog = {};`);
    sb.openClearDataModal("day", 5);
    await sb.executeClearDataAction();
    assert.ok(sb.document.getElementById("hniToast").textContent.includes("không có dữ liệu") || finalMutAlerts.length > 0);
    sb.closeClearDataModal();

    // 5. 03-confirm-receipt-fab.js: changed confirm is-warn, diff > 0 thừa, matchMedia 640px, non-day tab, locked shared endSession
    const origMM = sb.matchMedia;
    sb.matchMedia = () => ({ matches: true, addEventListener() {}, removeEventListener() {} });
    try {
      sb.$eval(`{
        cloudUser = { uid: "u-st", email: "nv@hni23.vn" };
        cloudServerRole = "staff";
        cloudStaffPinnedSlot = 0;
        currentTab = "day-${td}";
        const d = ensureMonth().days[${td}];
        d.vals.erp[0] = 200000;
        d.staffDenoms[0] = [1, 0, 0, 0, 0, 0, 0, 0, 0]; // 500k -> thừa 300k
        d.staffConfirms[0] = { ts: 1700000000000, time: "11:00", who: "P", sig: "999|999" };
        d.locked = false;
        invalidatePerfCaches();
      }`);
      sb.renderStaffConfirmFab();
      assert.ok(sb.document.getElementById("staffConfirmFab").innerHTML.includes("Đã sửa số"));
      sb.$eval(`ensureMonth().days[${td}].staffConfirms[0] = null;`);
      sb.renderStaffConfirmFab();
      assert.ok(sb.document.getElementById("staffConfirmFab").innerHTML.includes("Đang thừa"));

      // Shared staff locked day confirm -> ends session
      sb.$eval(`{
        cloudStaffPinnedSlot = null;
        ensureMonth().staff[0].erpCode = "700101";
        staffSelfEditCtx.erpCode = "700101";
        ensureMonth().days[${td}].locked = true;
      }`);
      await sb.confirmStaffCashClose();
      assert.equal(sb.$eval(`staffSelfEditCtx.erpCode`), "");

      // Empty day manager FAB hides
      sb.$eval(`cloudUser = null; cloudServerRole = null; currentTab = "summary";`);
      sb.renderStaffConfirmFab();
      sb.renderMgrReceiptFab();
      assert.equal(sb.document.getElementById("staffConfirmFab").style.display, "none");
      assert.equal(sb.document.getElementById("mgrReceiptFab").style.display, "none");
    } finally {
      sb.matchMedia = origMM;
    }
  });
});

test("M5-NEW-PARSERS-PRELOCK-SUMMARY: 08-report-parsers, 07-bccs-ccq, 04-data-mutations pre-lock/auto-lock & 07-summary-settings-views", async () => {
  const { ty, tm, td } = getVnToday(sb);
  resetSandboxDayEnv(sb, { year: ty, month: tm, day: td });
  const alerts = [];

  await withTempUiStubs({ uiAlert: async (m) => alerts.push(String(m)), uiConfirm: async () => true }, async () => {
    // 1. 08-report-parsers.js: handleErpProductSummaryReport (manager reconcile + staff notice) & processUploadedReport
    const prodLines = [
      "BÁO CÁO TỔNG HỢP BÁN HÀNG",
      "STT\tMã sản phẩm\tTên sản phẩm\tSL xuất\tSL trả\tDoanh thu",
      "1\tSP1\tDien thoai A\t1\t0\t500000",
      "Tổng cộng\t\t\t1\t0\t500000"
    ];
    sb.$eval(`ensureMonth().days[${td}].vals.erp[0] = 500000;`);
    const handledMgr = await sb.handleErpProductSummaryReport(td, prodLines, "tonghop.xlsx");
    assert.equal(handledMgr, true);
    assert.ok(alerts.some(a => a.includes("KHỚP 100%")));
    assert.ok(sb.$eval(`ensureMonth().days[${td}].dayLog`).some(l => l.msg.includes("Tổng hợp bán hàng")));

    sb.$eval(`cloudUser = { uid: "u-st", email: "nv@hni23.vn" }; cloudServerRole = "staff";`);
    alerts.length = 0;
    const handledStaff = await sb.handleErpProductSummaryReport(td, prodLines, "tonghop.xlsx");
    assert.equal(handledStaff, true);
    assert.ok(alerts.some(a => a.includes("Báo cáo doanh số bán theo nhân viên")));
    sb.$eval(`cloudUser = null; cloudServerRole = null;`);

    sb.$eval(`reportUploadRunning = true;`);
    await sb.processUploadedReport();
    assert.ok(sb.document.getElementById("hniToast").textContent.includes("Đang xử lý"));
    sb.$eval(`reportUploadRunning = false;`);

    // 2. 07-bccs-ccq.js: openBccsCcqModal, applyBccsCcqSelection (manager assign + reassign + staff apply)
    sb.$eval(`{
      const d = ensureMonth().days[${td}];
      d.vals.dv098[0] = 0;
      d.vals.dv098[1] = 0;
      d.bccsCcqItems = [
        { id: "ccq1", label: "CCQ Sim 1", amount: 55000, status: "pending", assignedStaffIdx: -1, hintStaffIdx: 0 },
        { id: "ccq2", label: "CCQ Sim 2", amount: 30000, status: "applied", assignedStaffIdx: 1 }
      ];
    }`);
    sb.openBccsCcqModal(td);
    assert.equal(sb.document.getElementById("bccsCcqModal").classList.contains("open"), true);
    const chks = sb.document.querySelectorAll(".bccs-ccq-chk");
    const sels = sb.document.querySelectorAll(".bccs-ccq-staff");
    sels[0].value = "0";
    chks[1].checked = false;
    sb.onBccsCcqChkToggle(1, false);
    assert.equal(sels[1].value, "-2", "bỏ tích khoản đã cộng: ô chọn hiện Bỏ qua");
    sb.applyBccsCcqSelection();
    assert.equal(sb.$eval(`ensureMonth().days[${td}].vals.dv098[0]`), 55000);
    assert.equal(sb.$eval(`ensureMonth().days[${td}].bccsCcqItems[0].status`), "applied");
    assert.equal(sb.$eval(`ensureMonth().days[${td}].bccsCcqItems[1].status`), "skipped");

    // 3. 04-data-mutations.js: buildPreLockChecklist, openPreLockGuardModal, quick fixes, confirmPreLockAndLockDay, lockAllPastDays, autoLockDaysAfterCutoff
    sb.$eval(`{
      const d = ensureMonth().days[${td}];
      d.vals.erp[0] = 500000;
      d.vals.ck_dv[0] = 10000;
      d.ckDvReport = { total: 20000, items: [{ date: "12/12", ref: "R", desc: "D", amount: 20000 }] };
      d.staffDenoms[0] = [1, 0, 0, 0, 0, 0, 0, 0, 0];
      d.staffConfirms[0] = null;
      d.locked = false;
      invalidatePerfCaches();
    }`);
    const pre = sb.buildPreLockChecklist(td);
    assert.equal(pre.allClear, false);
    sb.openPreLockGuardModal(td);
    assert.equal(sb.document.getElementById("preLockGuardModal").classList.contains("open"), true);
    sb.preLockQuickFixMbSplit(td);
    sb.confirmPreLockAndLockDay(td);
    assert.equal(sb.$eval(`ensureMonth().days[${td}].locked`), true);
    sb.$eval(`ensureMonth().days[${td}].locked = false;`);

    // autoLockDaysAfterCutoff (after 23:00 VN on a fresh day)
    const pastD = td > 1 ? td - 1 : 1;
    sb.$eval(`ensureMonth().days[${pastD}].locked = false; ensureMonth().days[${pastD}].autoLocked = 0;`);
    const dueDays = sb.listDaysDueForAutoLock(sb.ensureMonth(), sb.getMonthKey(), Date.UTC(ty, tm - 1, pastD, 16, 5) + 1); // 23:05 VN
    assert.ok(dueDays.includes(pastD));
    if (td > 1) {
      await sb.lockAllPastDays();
      assert.equal(sb.$eval(`ensureMonth().days[1].locked`), true);
    }

    // 4. 07-summary-settings-views.js: renderSummaryView presets, month staff review modal & unlockMonthSettingsEdit
    sb.setSummaryRangePreset("today");
    sb.setSummaryRangePreset("todate");
    sb.setSummaryRangePreset("month");
    const sumHtml = sb.renderSummaryView();
    assert.ok(sumHtml.includes("Tổng doanh thu ERP"));

    let prevY = ty, prevM = tm - 1;
    if (prevM < 1) { prevM = 12; prevY--; }
    const prevMk = `${prevY}-${String(prevM).padStart(2, "0")}`;
    sb.$eval(`{
      const curM = ensureMonth();
      db[${JSON.stringify(prevMk)}] = { staff: JSON.parse(JSON.stringify(curM.staff)), days: {} };
      db[${JSON.stringify(prevMk)}].staff[0].name = "Ten Thang Truoc";
      curM.staffReviewedAt = 0;
      sessionStorage.removeItem("hni23_staff_review_snooze_v1");
    }`);
    assert.equal(sb.needMonthStaffReview(), true);
    sb.openMonthStaffReviewModal();
    assert.equal(sb.document.getElementById("monthStaffReviewModal").classList.contains("open"), true);
    sb.snoozeMonthStaffReview();
    assert.equal(sb.needMonthStaffReview(), false);
    sb.confirmMonthStaffSame();
    assert.equal(sb.$eval(`ensureMonth().staff[0].name`), "Ten Thang Truoc");
    sb.confirmMonthStaffEdit();
    assert.equal(sb.document.getElementById("staffPopupBackdrop").classList.contains("open"), true);
    sb.closeStaffSettingsPopup();
    sb.unlockMonthSettingsEdit();
    assert.equal(sb.$eval(`monthSettingsUnlocked`), true);
    sb.closeMonthSettingsModal();
  });
});

test("Tier-5 Loop-6 (Challenger 14 REPRO-1..REPRO-5): bảo vệ tổng CK DV đã nén khi gộp thêm, chặn phím tắt/đổi tháng khi đang mở modal, kiểm tra khóa nhân sự sau await, xóa split khi dọn trùng & đồng bộ cardPool", async () => {
  // REPRO-1: commitCkDvBankReport mergeMode on pruned ckDvReport (new credit & CRM-only)
  resetSandboxDayEnv(sb, { day: 5, month: 8, year: 2026 });
  await withTempUiStubs({ uiConfirm: async () => true, uiAlert: async () => {} }, async () => {
    sb.$eval(`{
      const d = ensureMonth().days[5];
      d.ckDvReport = { total: 500000, count: 3, fileName: "ck_old.xlsx", uploadedAt: 100, pruned: true, items: [], excludedItems: [], excludedTotal: 0 };
      uploadContext = { day: 5, type: "ck_dv", fileName: "ck_extra.csv" };
    }`);
    await sb.commitCkDvBankReport(5, ["Ngày giao dịch\tGhi có\tTài khoản đối ứng\tBút toán\tMô tả", "05/08/2026\t100000\t123456\tFT900001\tExtra"]);
    const repA = sb.$eval(`ensureMonth().days[5].ckDvReport`);
    assert.equal(repA.total, 600000);
    assert.equal(repA.count, 4);
    assert.equal(repA.pruned, true);

    resetSandboxDayEnv(sb, { day: 6, month: 8, year: 2026 });
    sb.$eval(`{
      const d = ensureMonth().days[6];
      d.ckDvReport = { total: 500000, count: 3, fileName: "ck_old.xlsx", uploadedAt: 100, pruned: true, items: [], excludedItems: [], excludedTotal: 0 };
      uploadContext = { day: 6, type: "ck_dv", fileName: "ck_crm.csv" };
    }`);
    await sb.commitCkDvBankReport(6, ["Ngày giao dịch\tGhi có\tTài khoản đối ứng\tBút toán\tMô tả", "06/08/2026\t200000\t815118000011557\tFT900002\tNop CRM"]);
    const repB = sb.$eval(`ensureMonth().days[6].ckDvReport`);
    assert.equal(repB.total, 500000);
    assert.equal(repB.count, 3);
    assert.equal(repB.pruned, true);
    assert.equal(repB.excludedItems.length, 1);
  });

  // REPRO-2: block Alt+T/Arrow/Ctrl+K while modal open + cross-month targetMk guards
  const { ty, tm } = getVnToday(sb);
  const prevM = tm === 1 ? 12 : tm - 1, prevY = tm === 1 ? ty - 1 : ty;
  const todayMk = `${ty}-${String(tm).padStart(2, "0")}`;
  const prevMk = `${prevY}-${String(prevM).padStart(2, "0")}`;
  resetSandboxDayEnv(sb, { day: 10, month: prevM, year: prevY });
  await withTempUiStubs({ uiAlert: async () => {}, uiConfirm: async () => { sb.jumpToToday(); return true; } }, async () => {
    sb.$eval(`{
      ensureMonth().days[10].vals.erp[0] = 100000;
      openManagerReconcileModal({ day: 10, type: "erp", knownSums: { erp: [777000,0,0,0,0,0,0,0,0] }, knownMatchedRows: 1, unknownList: [], knownCardItems: [], cardPoolItems: [], knownCcqItems: [], fileReportedTotal: 777000, hasBankInFile: false }, [], false, false);
      const c = document.querySelector(".mgr-reconcile-chk"); if (c) c.checked = true;
    }`);
    sb.document.dispatchEvent(new sb.KeyboardEvent("keydown", { key: "t", altKey: true, bubbles: true }));
    sb.document.dispatchEvent(new sb.KeyboardEvent("keydown", { key: "k", ctrlKey: true, bubbles: true }));
    assert.equal(sb.getMonthKey(), prevMk, "Alt+T không được chuyển tháng khi modal đang mở");
    assert.equal(sb.document.getElementById("monthSearchModal").classList.contains("open"), false);
    sb.applyManagerReconcileSelection();
    assert.equal(sb.$eval(`db[${JSON.stringify(todayMk)}]?.days?.[10]?.vals?.erp?.[0] || 0`), 0);

    // Cross-month during confirmExtraStaffImport
    resetSandboxDayEnv(sb, { day: 12, month: prevM, year: prevY });
    sb.$eval(`{
      const m = ensureMonth(); m.staff[0].name = "Nam"; m.days[12].vals.erp[0] = 50000;
      openExtraStaffModal({ day: 12, type: "erp", knownSums: { erp: [0,0,0,0,0,0,0,0,0] }, knownMatchedRows: 0, unknownList: [{ key: "NVX", displayLabel: "NVX", shortName: "NVX", values: { erp: 888000 }, total: 888000, rowCount: 1, items: [] }], knownCardItems: [], cardPoolItems: [], knownCcqItems: [], fileReportedTotal: 888000, hasBankInFile: false });
      const sel = document.querySelector('.extra-staff-slot[data-idx="0"]'); if (sel) sel.value = "0";
    }`);
    await sb.confirmExtraStaffImport(true);
    assert.equal(sb.$eval(`db[${JSON.stringify(todayMk)}]?.days?.[12]?.vals?.erp?.[0] || 0`), 0);
    sb.closeExtraStaffModal();

    // Cross-month during commitCkDvBankReport
    resetSandboxDayEnv(sb, { day: 4, month: prevM, year: prevY });
    sb.$eval(`{ ensureMonth().days[4].ckDvReport = { total: 100000, count: 1, fileName: "old.xlsx", items: [{ date: "04/11", counterAcc: "", ref: "R1", desc: "Old", amount: 100000 }], excludedItems: [], excludedTotal: 0 }; uploadContext = { day: 4, type: "ck_dv", fileName: "new.csv" }; }`);
    await withTempUiStubs({ uiConfirm: async () => { sb.jumpToToday(); return false; } }, async () => {
      await sb.commitCkDvBankReport(4, ["Ngày giao dịch\tGhi có\tTài khoản đối ứng\tBút toán\tMô tả", "04/11/2026\t250000\t123456\tFT800001\tNew"]);
    });
    assert.equal(sb.$eval(`db[${JSON.stringify(todayMk)}]?.days?.[4]?.ckDvReport?.total || 0`), 0);

    // Cross-month during managerDedupeCkDv
    resetSandboxDayEnv(sb, { day: 8, month: prevM, year: prevY });
    sb.$eval(`{
      ensureMonth();
      db[${JSON.stringify(prevMk)}].days[8].ckDvReport = { total: 100000, count: 2, fileName: "p.xlsx", items: [{date:"08/11",counterAcc:"",ref:"FT111111",desc:"PrevDup",amount:50000}, {date:"08/11",counterAcc:"",ref:"FT111111",desc:"PrevDup",amount:50000}], excludedItems: [], excludedTotal: 0 };
      const dEmpty = createEmptyDay();
      dEmpty.ckDvReport = { total: 100000, count: 2, fileName: "t.xlsx", items: [{date:"08/12",counterAcc:"",ref:"FT999999",desc:"TodayDup",amount:50000}, {date:"08/12",counterAcc:"",ref:"FT999999",desc:"TodayDup",amount:50000}], excludedItems: [], excludedTotal: 0 };
      db[${JSON.stringify(todayMk)}] = { staff: JSON.parse(JSON.stringify(DEFAULT_STAFF)), days: { 8: dEmpty }, prevERP: 0, prevDV: 0, holidays: [], defaultSatSubmit: "Có", depositorKey: "toan", mergeFrom: 1, mergeTo: 2 };
    }`);
    await sb.managerDedupeCkDv(8);
    assert.equal(sb.$eval(`db[${JSON.stringify(todayMk)}].days[8].ckDvReport.total`), 100000);

    // Cross-month during openBccsCcqModal -> applyBccsCcqSelection
    resetSandboxDayEnv(sb, { day: 3, month: prevM, year: prevY });
    sb.$eval(`{
      ensureMonth().days[3].bccsCcqItems = [{ id: "ccq_x", label: "CCQ", amount: 55000, status: "pending", assignedStaffIdx: -1, hintStaffIdx: 0 }];
      openBccsCcqModal(3);
      const sel = document.querySelector(".bccs-ccq-staff"); if (sel) sel.value = "0";
      const dToday = createEmptyDay();
      dToday.bccsCcqItems = [{ id: "ccq_x", label: "CCQ", amount: 55000, status: "pending", assignedStaffIdx: -1, hintStaffIdx: 0 }];
      db[${JSON.stringify(todayMk)}] = { staff: JSON.parse(JSON.stringify(DEFAULT_STAFF)), days: { 3: dToday }, prevERP: 0, prevDV: 0, holidays: [], defaultSatSubmit: "Có", depositorKey: "toan", mergeFrom: 1, mergeTo: 2 };
    }`);
    sb.jumpToToday();
    sb.applyBccsCcqSelection();
    assert.equal(sb.$eval(`db[${JSON.stringify(todayMk)}].days[3].vals.dv098[0]`), 0);
    sb.closeBccsCcqModal();
  });

  // REPRO-3: post-await lock enforcement in updStaffCfg, submitStaffSlotSwap, submitStaffSlotLeave, undoLatestStaffSwap
  resetSandboxDayEnv(sb, { day: 5, month: 8, year: 2026 });
  sb.$eval(`{ const m = ensureMonth(); m.staff[0].name = "OldPerson"; m.days[5].vals.erp[0] = 100000; saveStaffAuthConfig({ hash: "v3:test", salt: "s" }); setStaffConfigUnlocked(true); }`);
  try {
    await withTempUiStubs({ uiAlert: async () => {}, uiConfirm: async () => { sb.$eval(`setStaffConfigUnlocked(false);`); return false; } }, async () => {
      await sb.updStaffCfg(0, "name", "NewPerson");
      assert.equal(sb.$eval(`ensureMonth().staff[0].name`), "OldPerson");
    });
    sb.$eval(`setStaffConfigUnlocked(true);`);
    await withTempUiStubs({ uiAlert: async () => {}, uiConfirm: async () => true, uiPrompt: async () => { sb.$eval(`setStaffConfigUnlocked(false);`); return "5"; } }, async () => {
      await sb.updStaffCfg(0, "name", "PromptPerson");
      assert.equal(sb.$eval(`ensureMonth().staff[0].name`), "OldPerson");
    });
    sb.$eval(`setStaffConfigUnlocked(true); openStaffSlotModal(0); document.getElementById("ssmName").value = "SwapPerson"; document.getElementById("ssmFrom").value = "6";`);
    await withTempUiStubs({ uiAlert: async () => {}, uiConfirm: async () => { sb.$eval(`setStaffConfigUnlocked(false);`); return true; } }, async () => {
      await sb.submitStaffSlotSwap(0);
      assert.equal(sb.$eval(`ensureMonth().staff[0].name`), "OldPerson");
      sb.$eval(`setStaffConfigUnlocked(true); openStaffSlotModal(0); document.getElementById("ssmLeaveFrom").value = "10";`);
      await sb.submitStaffSlotLeave(0);
      assert.equal(sb.$eval(`ensureMonth().staff[0].name`), "OldPerson");
      sb.$eval(`{ const m = ensureMonth(); m.staff[0].name = "CurrentGuy"; m.days[4].vals.erp[0] = 50000; m.days[4].dayStaffOverrides = { "0": { name: "PrevGuy", erpCode: "", bccs: "" } }; setStaffConfigUnlocked(true); }`);
      await sb.undoLatestStaffSwap(0);
      assert.equal(sb.$eval(`ensureMonth().staff[0].name`), "CurrentGuy");
    });
    sb.document.getElementById("staffSlotModal")?.classList.remove("open");
  } finally {
    sb.saveStaffAuthConfig(null);
  }

  // REPRO-4: runManualDataDedupeAndCleanup resets splitBM/splitDV, mergeSplitBM/DV & Cloud slot overlays
  resetSandboxDayEnv(sb, { day: 7, month: 8, year: 2026 });
  sb.$eval(`{
    const m = ensureMonth(); const d = m.days[7];
    d.vals.ck_dv[0] = 100000;
    d.ckDvReport = { total: 100000, count: 2, fileName: "d.xlsx", items: [{date:"07/08",counterAcc:"",ref:"FT111111",desc:"Dup",amount:50000}, {date:"07/08",counterAcc:"",ref:"FT111111",desc:"Dup",amount:50000}], excludedItems: [], excludedTotal: 0 };
    const idMap = buildCkItemIdMap(d.ckDvReport.items);
    d.ckClaims = [[idMap.get(d.ckDvReport.items[0]), idMap.get(d.ckDvReport.items[1])],[],[],[],[],[],[],[],[]];
    d.splitDV = [0,0,1,0,0,0,0,0,0]; d.splitBM = [1,0,0,0,0,0,0,0,0];
    m.mergeFrom = 6; m.mergeTo = 8; m.mergeSplitBM = [1,0,0,0,0,0,0,0,0]; m.mergeSplitDV = [0,1,0,0,0,0,0,0,0];
  }`);
  sb.runManualDataDedupeAndCleanup();
  assert.equal(sb.$eval(`ensureMonth().days[7].vals.ck_dv[0]`), 50000);
  assert.equal(sb.$eval(`ensureMonth().days[7].splitDV`), null);
  assert.equal(sb.$eval(`ensureMonth().days[7].splitBM`), null);
  assert.equal(sb.$eval(`ensureMonth().mergeSplitBM`), null);
  assert.equal(sb.$eval(`ensureMonth().mergeSplitDV`), null);

  // REPRO-5: reassignCardItem & managerDecideCardClaim update d.cardPool owner/ownerName
  resetSandboxDayEnv(sb, { day: 9, month: 8, year: 2026 });
  sb.$eval(`{
    const m = ensureMonth(); m.staff[1].name = "Lan"; m.staff[2].name = "Mai";
    const d = m.days[9]; d.vals.onepay[0] = 120000;
    d.cardItems = [{ id: "cid_1", key: "onepay", staffIdx: 0, amount: 120000, detail: "ONEPAY 120k" }];
    d.cardPool = [{ id: "cid_1", key: "onepay", owner: 0, ownerName: "NV1", amount: 120000, detail: "ONEPAY 120k" }];
    openCardDetailModal(9, "onepay", 0);
    const sel = document.getElementById("sel-reassign-cid_1"); if (sel) sel.value = "1";
  }`);
  sb.reassignCardItem("cid_1");
  sb.closeCardDetailModal();
  assert.equal(sb.$eval(`ensureMonth().days[9].cardPool[0].owner`), 1);
  assert.equal(sb.$eval(`ensureMonth().days[9].cardPool[0].ownerName`), "Lan");
  sb.$eval(`clearSingleStaffInDayObj(ensureMonth().days[9], 1);`);
  const afterClearPick = sb.$eval(`getCardPickItems(ensureMonth().days[9])`);
  assert.equal(afterClearPick[0].staffIdx, 1);
  assert.equal(afterClearPick[0].ownerName, "Lan");
});

test("Tier-5 Loop-8 (Challenger 15 REPRO-3..5 & Challenger 16 REPRO-1, REPRO-2, REPRO-4): làm mới oldRep sau confirm, đồng bộ meta khi xóa mergeSplit, gác bối cảnh thẻ, giữ manualExcluded/khóa ngày, gộp công nợ qua ngày nghỉ 0đ & chặn modal đổi tháng", async () => {
  // C15 REPRO-3: commitCkDvBankReport(mergeMode=true) + u1.added > 0 + dedupeCkDvReportItems resets split/mergeSplit/cache & includes meta in saveDB
  resetSandboxDayEnv(sb, { day: 5, month: 8, year: 2026 });
  const savedKeys = [];
  const origSaveDB = sb.saveDB;
  sb.saveDB = (keys) => {
    if (Array.isArray(keys)) savedKeys.push(...keys);
    else if (keys) savedKeys.push(keys);
    return origSaveDB ? origSaveDB(keys) : undefined;
  };
  try {
    await withTempUiStubs({ uiConfirm: async () => true, uiAlert: async () => {} }, async () => {
      sb.$eval(`{
        const m = ensureMonth(); const d = m.days[5]; d.vals.ck_dv[0] = 100000;
        d.ckDvReport = { total: 100000, count: 2, fileName: "old.xlsx", uploadedAt: 100, items: [{ date: "05/08", counterAcc: "", ref: "FT111111", desc: "D1", amount: 50000 }, { date: "05/08", counterAcc: "", ref: "FT111111", desc: "D2", amount: 50000 }], excludedItems: [], excludedTotal: 0 };
        const idMap = buildCkItemIdMap(d.ckDvReport.items);
        d.ckClaims = [[idMap.get(d.ckDvReport.items[0]), idMap.get(d.ckDvReport.items[1])],[],[],[],[],[],[],[],[]];
        d.splitBM = [1,0,0,0,0,0,0,0,0]; d.splitDV = [0,1,0,0,0,0,0,0,0];
        m.mergeFrom = 1; m.mergeTo = 10; m.mergeSplitBM = [2,0,0,0,0,0,0,0,0];
        setCloudRemoteDayStaffCache({ "2026-08": { "5": { "0": { vals: { ck_dv: 100000 } } } } });
        uploadContext = { day: 5, type: "ck_dv", fileName: "extra.csv", targetMk: "2026-08" };
      }`);
      await sb.commitCkDvBankReport(5, ["Ngày giao dịch\tGhi có\tTài khoản đối ứng\tBút toán\tMô tả", "05/08/2026\t80000\t123456\tFT900001\tExtra"]);
      assert.equal(sb.$eval(`ensureMonth().days[5].vals.ck_dv[0]`), 50000);
      assert.equal(sb.$eval(`ensureMonth().days[5].splitDV`), null);
      assert.equal(sb.$eval(`ensureMonth().mergeSplitBM`), null);
      assert.equal(sb.$eval(`!!cloudRemoteDayStaffCache?.["2026-08"]?.["5"]?.["0"]`), false);
      assert.ok(savedKeys.includes("2026-08/meta"), "Phải đánh dấu dirty 2026-08/meta khi xóa mergeSplitBM");
    });

    // Sibling invalidateMergeSplitIfInRange callers include mk/meta in saveDB
    savedKeys.length = 0;
    sb.$eval(`{
      const m = ensureMonth(); const d = m.days[6];
      m.mergeFrom = 1; m.mergeTo = 10; m.mergeSplitBM = [2,0,0,0,0,0,0,0,0];
      d.bccsCcqItems = [{ id: "ccq_m", label: "CCQ", amount: 55000, status: "pending", assignedStaffIdx: -1, hintStaffIdx: 0 }];
      openBccsCcqModal(6);
      const sel = document.querySelector(".bccs-ccq-staff"); if (sel) sel.value = "0";
    }`);
    sb.applyBccsCcqSelection();
    sb.closeBccsCcqModal();
    assert.equal(sb.$eval(`ensureMonth().mergeSplitBM`), null);
    assert.ok(savedKeys.includes("2026-08/meta"), "applyBccsCcqSelection phải lưu 2026-08/meta khi xóa mergeSplitBM");

    savedKeys.length = 0;
    sb.$eval(`{
      const m = ensureMonth(); const d = m.days[6];
      m.mergeFrom = 1; m.mergeTo = 10; m.mergeSplitBM = [2,0,0,0,0,0,0,0,0];
      d.vals.onepay[0] = 120000;
      d.cardItems = [{ id: "cid_m", key: "onepay", staffIdx: 0, amount: 120000, detail: "ONEPAY" }];
      d.cardPool = [{ id: "cid_m", key: "onepay", owner: 0, ownerName: "NV1", amount: 120000, detail: "ONEPAY" }];
      openCardDetailModal(6, "onepay", 0);
      const sel = document.getElementById("sel-reassign-cid_m"); if (sel) sel.value = "1";
    }`);
    sb.reassignCardItem("cid_m");
    sb.closeCardDetailModal();
    assert.equal(sb.$eval(`ensureMonth().mergeSplitBM`), null);
    assert.ok(savedKeys.includes("2026-08/meta"), "reassignCardItem phải lưu 2026-08/meta khi xóa mergeSplitBM");
  } finally {
    sb.saveDB = origSaveDB;
    sb.$eval(`setCloudRemoteDayStaffCache({});`);
  }

  // C15 REPRO-4: reassignCardItem rejects stale context when item moved concurrently
  resetSandboxDayEnv(sb, { day: 9, month: 8, year: 2026 });
  sb.$eval(`{
    const m = ensureMonth(); m.staff[1].name = "Lan"; m.staff[2].name = "Mai";
    const d = m.days[9]; d.vals.onepay[0] = 120000;
    d.cardItems = [{ id: "cid_1", key: "onepay", staffIdx: 0, amount: 120000, detail: "ONEPAY" }];
    d.cardPool = [{ id: "cid_1", key: "onepay", owner: 0, ownerName: "NV1", amount: 120000, detail: "ONEPAY" }];
    openCardDetailModal(9, "onepay", 0);
    d.vals.onepay[0] = 0; d.vals.onepay[2] = 120000; d.cardItems[0].staffIdx = 2;
    const sel = document.getElementById("sel-reassign-cid_1"); if (sel) sel.value = "1";
  }`);
  sb.reassignCardItem("cid_1");
  sb.closeCardDetailModal();
  assert.deepEqual(Array.from(sb.$eval(`ensureMonth().days[9].vals.onepay.slice(0, 3)`)), [0, 0, 120000]);

  // C15 REPRO-5: dedupeCkDvReportItems keeps manualExcluded over CRM twin; commitCkDvBankReport blocks locked day early
  const d5 = sb.createEmptyDay();
  d5.ckDvReport = {
    total: 50000, count: 1, fileName: "f.xlsx", uploadedAt: 100,
    items: [{ date: "05/08", counterAcc: "", ref: "FT111111", desc: "Keep", amount: 50000 }],
    excludedItems: [
      { date: "05/08", counterAcc: "", ref: "FT222222", desc: "CRM Auto", amount: 30000, manualExcluded: false, crm: true },
      { date: "05/08", counterAcc: "", ref: "FT222222", desc: "Mgr Manual", amount: 30000, manualExcluded: true, reason: "nham", excludedBy: "QL" }
    ],
    excludedTotal: 60000
  };
  const ded5 = sb.dedupeCkDvReportItems(d5);
  assert.equal(ded5.removed, 1);
  assert.equal(d5.ckDvReport.excludedItems.length, 1);
  assert.equal(d5.ckDvReport.excludedItems[0].manualExcluded, true);
  assert.equal(d5.ckDvReport.excludedItems[0].desc, "Mgr Manual");

  resetSandboxDayEnv(sb, { day: 5, month: 8, year: 2026 });
  await withTempUiStubs({ uiAlert: async () => {} }, async () => {
    sb.$eval(`{ const d = ensureMonth().days[5]; d.locked = true; d.ckDvReport = null; uploadContext = { day: 5, type: "ck_dv", fileName: "f.csv", targetMk: "2026-08" }; }`);
    await sb.commitCkDvBankReport(5, ["Ngày giao dịch\tGhi có\tTài khoản đối ứng\tBút toán\tMô tả", "05/08/2026\t80000\t123456\tFT900001\tLockedAdd"]);
    assert.equal(sb.$eval(`ensureMonth().days[5].ckDvReport`), null);
  });

  // C16 REPRO-1: getDebtMergeCarriedMap includes 0-sales intermediate off-day (Day 4 -> Day 5 [0đ] -> Day 6)
  const mDebt = resetSandboxDayEnv(sb, { day: 6, month: 12, year: 2026 });
  mDebt.defaultSatSubmit = "Không";
  mDebt.days[4].vals.erp[0] = 100000; mDebt.days[4].staffDenoms[0] = [0,0,1,0,0,0,0,0,0];
  mDebt.days[6].vals.erp[0] = 200000; mDebt.days[6].staffDenoms[0] = [0,1,0,0,0,0,0,0,0];
  sb.$eval(`dbDataRevision++; calcDayRenderCache = null;`);
  const carried = sb.getDebtMergeCarriedMap();
  assert.equal(carried["4"], 6);
  assert.equal(carried["5"], 6);
  const slips = sb.buildBankDepositSlips(sb.calcDay, sb.getDayMeta, 2026, 12);
  assert.equal(slips.filter(s => s.acc === "bm").reduce((a, s) => a + s.amt, 0), 300000);
  const sumHtml = sb.renderSummaryViewCore({ from: 1, to: 31 });
  assert.ok(sumHtml.includes("300.000 đ") && !sumHtml.includes("400.000 đ"));
  const auditHtml = sb.renderAuditView();
  assert.ok(auditHtml.includes("🔗 Gộp N6"));

  // C16 REPRO-2A & 2B: commitCkDvBankReport refreshes oldRep after await uiConfirm
  resetSandboxDayEnv(sb, { day: 15, month: 8, year: 2026 });
  await withTempUiStubs({
    uiAlert: async () => {},
    uiConfirm: async () => {
      sb.$eval(`{ const d = ensureMonth().days[15]; d.ckDvReport = { total: 350000, count: 2, fileName: "f1 + f2.xlsx", uploadedAt: 200, items: [{ date: "15/08/2026", counterAcc: "", ref: "FT100001", desc: "Item1", amount: 100000 }, { date: "15/08/2026", counterAcc: "123456", ref: "FT200002", desc: "Item2Remote", amount: 250000 }], excludedItems: [{ date: "15/08/2026", counterAcc: "", ref: "FT300003", desc: "ExclRemote", amount: 50000, manualExcluded: true, reason: "nham" }], excludedTotal: 50000 }; }`);
      return true;
    }
  }, async () => {
    sb.$eval(`{ const d = ensureMonth().days[15]; d.ckDvReport = { total: 100000, count: 1, fileName: "f1.xlsx", uploadedAt: 100, items: [{ date: "15/08/2026", counterAcc: "", ref: "FT100001", desc: "Item1", amount: 100000 }], excludedItems: [], excludedTotal: 0 }; uploadContext = { day: 15, type: "ck_dv", fileName: "f3.csv" }; }`);
    await sb.commitCkDvBankReport(15, ["Ngày giao dịch\tGhi có\tTài khoản đối ứng\tBút toán\tMô tả", "15/08/2026\t150000\t123456\tFT400004\tItem4New"]);
    assert.equal(sb.$eval(`ensureMonth().days[15].ckDvReport.total`), 500000);
    assert.equal(sb.$eval(`ensureMonth().days[15].ckDvReport.excludedItems.length`), 1);
  });

  resetSandboxDayEnv(sb, { day: 16, month: 8, year: 2026 });
  await withTempUiStubs({
    uiAlert: async () => {},
    uiConfirm: async () => {
      sb.$eval(`{ const d = ensureMonth().days[16]; d.ckDvReport = { total: 250000, count: 1, fileName: "f_remote.xlsx", uploadedAt: 200, items: [{ date: "16/08/2026", counterAcc: "123456", ref: "FT200002", desc: "Item2Remote", amount: 250000 }], excludedItems: [], excludedTotal: 0 }; const idMap = buildCkItemIdMap(d.ckDvReport.items); d.ckClaims = [[idMap.get(d.ckDvReport.items[0])],[],[],[],[],[],[],[],[]]; d.vals.ck_dv[0] = 250000; }`);
      return false;
    }
  }, async () => {
    sb.$eval(`{ const d = ensureMonth().days[16]; d.ckDvReport = { total: 100000, count: 1, fileName: "f1.xlsx", uploadedAt: 100, items: [{ date: "16/08/2026", counterAcc: "", ref: "FT100001", desc: "Item1", amount: 100000 }], excludedItems: [], excludedTotal: 0 }; uploadContext = { day: 16, type: "ck_dv", fileName: "f2.csv" }; }`);
    await sb.commitCkDvBankReport(16, ["Ngày giao dịch\tGhi có\tTài khoản đối ứng\tBút toán\tMô tả", "16/08/2026\t250000\t123456\tFT200002\tItem2Remote"]);
    assert.equal(sb.$eval(`ensureMonth().days[16].vals.ck_dv[0]`), 250000);
    assert.equal(sb.$eval(`ensureMonth().days[16].ckClaims[0].length`), 1);
  });

  // C16 REPRO-4A..4D: sibling cross-month & async-close guards
  const { ty, tm } = getVnToday(sb);
  const prevM = tm === 1 ? 12 : tm - 1, prevY = tm === 1 ? ty - 1 : ty;
  const todayMk = `${ty}-${String(tm).padStart(2, "0")}`;

  resetSandboxDayEnv(sb, { day: 5, month: prevM, year: prevY });
  sb.$eval(`{ ensureMonth().days[5].vals.erp[0] = 100000; openPreLockGuardModal(5); }`);
  sb.jumpToToday();
  sb.confirmPreLockAndLockDay(5);
  assert.equal(sb.$eval(`!!db[${JSON.stringify(todayMk)}]?.days?.[5]?.locked`), false);

  resetSandboxDayEnv(sb, { day: 4, month: prevM, year: prevY });
  sb.$eval(`{ cloudUser = { uid: "mgr" }; cloudUserRole = "manager"; }`);
  sb.openHd098Modal(4);
  const csvHd = "Mã hàng\tMặt hàng\tĐơn vị tính\tSố lượng\tĐơn giá\tTiền có VAT\nMH01\tGói cước test\tGói\t1\t150000\t150000\nTổng cộng\t\t\t1\t\t150000";
  await sb.processHd098File({ name: "bccs_hd098.csv", size: csvHd.length, arrayBuffer: async () => { sb.jumpToToday(); return new TextEncoder().encode(csvHd).buffer; } });
  assert.equal(sb.$eval(`!!db[${JSON.stringify(todayMk)}]?.days?.[4]?.hd098`), false);

  resetSandboxDayEnv(sb, { day: 4, month: prevM, year: prevY });
  sb.openBankReconcileModal();
  const csvBank = "Ngày giao dịch\tGhi có\tTài khoản đối ứng\tBút toán\tMô tả\n04/08/2026\t100000\t123456\tTT26080499\tNOP TIEN MAT TAI QUAY";
  await sb.handleBankReconcileFiles([{ name: "mb_bm.csv", size: csvBank.length, arrayBuffer: async () => { sb.closeBankReconcileModal(); sb.jumpToToday(); return new TextEncoder().encode(csvBank).buffer; } }]);
  assert.equal(sb.$eval(`bankRecPendingFiles.length`), 0);

  resetSandboxDayEnv(sb, { day: 4, month: prevM, year: prevY });
  let readCnt = 0;
  await sb.processSmartMultiFiles(4, [
    { name: "a.csv", size: csvBank.length, arrayBuffer: async () => { if (++readCnt === 1) sb.jumpToToday(); return new TextEncoder().encode(csvBank).buffer; } },
    { name: "b.csv", size: csvBank.length, arrayBuffer: async () => new TextEncoder().encode(csvBank).buffer }
  ]);
  assert.equal(!!sb.document.getElementById("importBatchSummaryModal")?.classList.contains("open"), false);
});

test("Tier-5 Loop-9 (C18 REPRO-1, C17 REPRO-4, C18 REPRO-4B): tổng tháng khoảng con gộp công nợ nhiều ngày không cộng lặp, hủy đọc file uploadModal & cardReconcileModal khi đóng hoặc đổi tháng", async () => {
  // 1. C18 REPRO-1: multi-day carried-debt partial ranges & 5-day holiday chain in renderSummaryViewCore
  const m = resetSandboxDayEnv(sb, { day: 5, month: 12, year: 2026 });
  m.defaultSatSubmit = "Không";
  m.days[4].vals.erp[0] = 100000; m.days[4].staffDenoms[0] = [0,0,1,0,0,0,0,0,0];
  m.days[6].vals.erp[0] = 200000; m.days[6].staffDenoms[0] = [0,1,0,0,0,0,0,0,0];
  sb.$eval(`dbDataRevision++; calcDayRenderCache = null;`);
  const extractBm = (html) => html.match(/Tiền mặt nộp bán máy<\/div>\s*<div class="sk-val[^"]*"[^>]*>([^<]*)/)?.[1] || "";

  const h1a = sb.renderSummaryViewCore({ from: 1, to: 5 });
  assert.equal(extractBm(h1a), "100.000 đ");
  assert.equal(h1a.includes("diff-warn-bar"), false);

  m.days[5].vals.erp[0] = 50000; m.days[5].staffDenoms[0] = [0,0,0,1,0,0,0,0,0];
  sb.$eval(`dbDataRevision++; calcDayRenderCache = null;`);
  const h1b = sb.renderSummaryViewCore({ from: 1, to: 5 });
  assert.equal(extractBm(h1b), "150.000 đ");
  assert.equal(h1b.includes("diff-warn-bar"), false);
  const h1b2 = sb.renderSummaryViewCore({ from: 4, to: 5 });
  assert.equal(extractBm(h1b2), "150.000 đ");
  assert.equal(h1b2.includes("diff-warn-bar"), false);

  m.holidays = [7, 8];
  m.days[6].vals.erp[0] = 0; m.days[6].staffDenoms[0] = [0,0,0,0,0,0,0,0,0];
  m.days[7].vals.erp[0] = 50000; m.days[7].staffDenoms[0] = [0,0,0,1,0,0,0,0,0];
  m.days[8].vals.erp[0] = 200000; m.days[8].staffDenoms[0] = [0,1,0,0,0,0,0,0,0];
  sb.$eval(`dbDataRevision++; calcDayRenderCache = null;`);
  const h1c = sb.renderSummaryViewCore({ from: 1, to: 7 });
  assert.equal(extractBm(h1c), "200.000 đ");
  assert.equal(h1c.includes("diff-warn-bar"), false);
  const hFull = sb.renderSummaryViewCore({ from: 1, to: 31 });
  assert.equal(extractBm(hFull), "400.000 đ");
  assert.equal(hFull.includes("diff-warn-bar"), false);

  // When Day 6 turns debtMerge "off" while Day 5 is merged, Day 4+5 count on Day 5 and Day 6 counts separately
  m.days[6].debtMerge = "off";
  m.days[6].vals.erp[0] = 200000; m.days[6].staffDenoms[0] = [0,1,0,0,0,0,0,0,0];
  sb.$eval(`dbDataRevision++; calcDayRenderCache = null;`);
  const hSplit = sb.renderSummaryViewCore({ from: 1, to: 6 });
  assert.equal(extractBm(hSplit), "350.000 đ");
  assert.equal(hSplit.includes("diff-warn-bar"), false);

  // 2. C17 REPRO-4: closing #uploadModal or switching month during async readReportFileToText cancels auto-import
  const mUp = resetSandboxDayEnv(sb, { day: 5, month: 8, year: 2026 });
  mUp.staff[0].erpCode = "NV001";
  sb.openUploadModal(5, "erp");
  const slowErpFile = {
    name: "erp.tsv",
    size: 20,
    arrayBuffer: () => new Promise(resolve => {
      setTimeout(() => {
        sb.closeUploadModal();
        resolve(new TextEncoder().encode("NV001\tToan\t500000\n").buffer);
      }, 20);
    })
  };
  const okReadClosed = await sb.processReportFileObject(slowErpFile, true);
  await new Promise(r => setTimeout(r, 140));
  assert.equal(okReadClosed, false);
  assert.equal(sb.document.getElementById("uploadModal").classList.contains("open"), false);
  assert.equal(mUp.days[5].vals.erp[0], 0);
  assert.equal(sb.document.getElementById("reportPasteArea").value, "");

  const mUp2 = resetSandboxDayEnv(sb, { day: 5, month: 8, year: 2026 });
  mUp2.staff[0].erpCode = "NV001";
  sb.openUploadModal(5, "erp");
  const slowErpSwitch = {
    name: "erp2.tsv",
    size: 20,
    arrayBuffer: () => new Promise(resolve => {
      setTimeout(() => {
        sb.jumpToToday();
        resolve(new TextEncoder().encode("NV001\tToan\t500000\n").buffer);
      }, 20);
    })
  };
  const okReadSwitched = await sb.processReportFileObject(slowErpSwitch, true);
  await new Promise(r => setTimeout(r, 140));
  assert.equal(okReadSwitched, false);
  assert.equal(mUp2.days[5].vals.erp[0], 0);

  // 3. C18 REPRO-4B: closing/reopening #cardReconcileModal or switching month during async read ignores late parse
  resetSandboxDayEnv(sb, { day: 5, month: 8, year: 2026 });
  sb.setCardRecData(null);
  sb.openCardReconcileModal();
  const slowCardFile = {
    name: "card_rec.tsv",
    size: 100,
    arrayBuffer: () => new Promise(resolve => {
      setTimeout(() => {
        sb.closeCardReconcileModal();
        sb.jumpToToday();
        resolve(new TextEncoder().encode("STT\tNGÀY\tSỐ HÓA ĐƠN\tMÃ PHIẾU\tLOẠI THẺ\tTIỀN THU\tTHU NGÂN\n1\t05/08/2026\tHD1\tPT1\tVNPAY\t100000\tNV001\n").buffer);
      }, 20);
    })
  };
  await sb.handleCardReconcileFiles([slowCardFile]);
  assert.equal(sb.document.getElementById("cardReconcileModal").classList.contains("open"), false);
  assert.equal(sb.$eval(`cardRecData`), null);

  resetSandboxDayEnv(sb, { day: 5, month: 8, year: 2026 });
  sb.setCardRecData(null);
  sb.openCardReconcileModal();
  const slowCardReopen = {
    name: "card_rec2.tsv",
    size: 100,
    arrayBuffer: () => new Promise(resolve => {
      setTimeout(() => {
        sb.closeCardReconcileModal();
        sb.openCardReconcileModal();
        resolve(new TextEncoder().encode("STT\tNGÀY\tSỐ HÓA ĐƠN\tMÃ PHIẾU\tLOẠI THẺ\tTIỀN THU\tTHU NGÂN\n1\t05/08/2026\tHD1\tPT1\tVNPAY\t100000\tNV001\n").buffer);
      }, 20);
    })
  };
  await sb.handleCardReconcileFiles([slowCardReopen]);
  assert.equal(sb.document.getElementById("cardReconcileModal").classList.contains("open"), true);
  assert.equal(sb.$eval(`cardRecData`), null);
});

test("Tier-5 Loop-10 (C20 REPRO-1 & REPRO-3A): tổng tháng khoảng cắt từ giữa/cuối chuỗi gộp N-1 (và Hôm nay cuối tuần) không cộng tiền ngày trước, và hd098Modal openSeq hủy đọc file cũ khi mở lại cùng ngày", async () => {
  const extractBm = (html) => html.match(/Tiền mặt nộp bán máy<\/div>\s*<div class="sk-val[^"]*"[^>]*>([^<]*)/)?.[1] || "";
  const extractDv = (html) => html.match(/Tiền mặt nộp dịch vụ<\/div>\s*<div class="sk-val[^"]*"[^>]*>([^<]*)/)?.[1] || "";

  // 1. C20 REPRO-1: 2-day weekend Hôm nay (06->06) with defaultSatSubmit = "Có"
  const mWk = resetSandboxDayEnv(sb, { day: 6, month: 12, year: 2026 });
  mWk.defaultSatSubmit = "Có";
  mWk.days[5].vals.erp[0] = 2000000; mWk.days[5].staffDenoms[0] = [4, 0, 0, 0, 0, 0, 0, 0, 0];
  mWk.days[6].vals.erp[0] = 1000000; mWk.days[6].staffDenoms[0] = [2, 0, 0, 0, 0, 0, 0, 0, 0];
  sb.$eval(`dbDataRevision++; calcDayRenderCache = null;`);
  const hWkToday = sb.renderSummaryViewCore({ from: 6, to: 6 });
  assert.equal(extractBm(hWkToday), "1.000.000 đ");
  assert.equal(extractDv(hWkToday), "0 đ");
  assert.equal(hWkToday.includes("diff-warn-bar"), false);

  // Weekend with DV sales on Sunday (5 x 200k bills -> exact 600k BM / 400k DV)
  mWk.days[6].vals.erp[0] = 600000;
  mWk.days[6].vals.dv098[0] = 400000;
  mWk.days[6].staffDenoms[0] = [0, 5, 0, 0, 0, 0, 0, 0, 0];
  sb.$eval(`dbDataRevision++; calcDayRenderCache = null;`);
  const hWkDv = sb.renderSummaryViewCore({ from: 6, to: 6 });
  assert.equal(extractBm(hWkDv), "600.000 đ");
  assert.equal(extractDv(hWkDv), "400.000 đ");
  assert.equal(hWkDv.includes("diff-warn-bar"), false);

  // 3-day chain [4, 5, 6] with defaultSatSubmit = "Không": 05->06 and 06->06
  const m3 = resetSandboxDayEnv(sb, { day: 6, month: 12, year: 2026 });
  m3.defaultSatSubmit = "Không";
  m3.days[4].vals.erp[0] = 100000; m3.days[4].staffDenoms[0] = [0, 0, 1, 0, 0, 0, 0, 0, 0];
  m3.days[5].vals.erp[0] = 50000; m3.days[5].staffDenoms[0] = [0, 0, 0, 1, 0, 0, 0, 0, 0];
  m3.days[6].vals.erp[0] = 200000; m3.days[6].staffDenoms[0] = [0, 1, 0, 0, 0, 0, 0, 0, 0];
  sb.$eval(`dbDataRevision++; calcDayRenderCache = null;`);
  const h0506 = sb.renderSummaryViewCore({ from: 5, to: 6 });
  assert.equal(extractBm(h0506), "250.000 đ");
  assert.equal(h0506.includes("diff-warn-bar"), false);
  const h0606 = sb.renderSummaryViewCore({ from: 6, to: 6 });
  assert.equal(extractBm(h0606), "200.000 đ");
  assert.equal(h0606.includes("diff-warn-bar"), false);

  // Manual incomplete split on terminal day still surfaces positive unsplit warning without negative carry-over
  m3.days[6].debtMerge = "on";
  m3.days[6].splitBM = [0, 1, 0, 0, 0, 0, 0, 0, 0];
  m3.days[6].splitDV = [0, 0, 0, 0, 0, 0, 0, 0, 0];
  sb.$eval(`dbDataRevision++; calcDayRenderCache = null;`);
  const hUnassigned = sb.renderSummaryViewCore({ from: 6, to: 6 });
  assert.equal(hUnassigned.includes("Còn -"), false);
  assert.equal(hUnassigned.includes("diff-warn-bar"), true);

  // 2. C20 REPRO-3A: closing & reopening #hd098Modal on the same day aborts stale read
  const mHd = resetSandboxDayEnv(sb, { day: 5, month: 8, year: 2026 });
  sb.$eval(`{ cloudUser = { uid: "mgr" }; cloudUserRole = "manager"; }`);
  sb.openHd098Modal(5);
  const csvHd = "STT\tMã hàng\tMặt hàng\tSố lượng\tTiền có VAT\nCTV/ĐL làm dịch vụ\t\t\t\t70000\n1\tSIM1\tGói cước ST70\t1\t70000\n";
  await sb.processHd098File({
    name: "bccs_slow.tsv",
    size: csvHd.length,
    arrayBuffer: () => new Promise(res => setTimeout(() => {
      sb.closeHd098Modal();
      sb.openHd098Modal(5);
      res(new TextEncoder().encode(csvHd).buffer);
    }, 15))
  });
  assert.equal(sb.$eval(`hd098State.rows.length`), 0);
  assert.equal(!!mHd.days[5].hd098, false);
  sb.closeHd098Modal();
});
