"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const vm = require("node:vm");
const { createM5Sandbox, resetSandboxDayEnv, getVnToday, makeMockFbDb } = require("./helpers/m5-sandbox.js");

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
    if (res && typeof res.then === "function") {
      return res.finally(cleanup);
    }
    cleanup();
    return res;
  } catch (err) {
    cleanup();
    throw err;
  }
}

function makeFakeBlobUrlDownloader() {
  const downloads = [];
  const origClick = sb.document.createElement;
  const origCreateObj = sb.URL.createObjectURL;
  return {
    downloads,
    run(fn) {
      sb.URL.createObjectURL = (blob) => {
        const u = origCreateObj.call(sb.URL, blob);
        downloads.push({ url: u, blob });
        return u;
      };
      sb.document.createElement = (tag) => {
        const el = origClick.call(sb.document, tag);
        if (String(tag).toLowerCase() === "a") {
          const baseClick = el.click.bind(el);
          el.click = () => {
            baseClick();
            const last = downloads[downloads.length - 1];
            if (last) last.download = el.download || "";
          };
        }
        return el;
      };
      const restore = () => {
        sb.URL.createObjectURL = origCreateObj;
        sb.document.createElement = origClick;
      };
      try {
        const out = fn();
        if (out && typeof out.then === "function") return out.finally(restore);
        restore();
        return out;
      } catch (err) {
        restore();
        throw err;
      }
    }
  };
}

test("M5-PURE-1: pure/password-hash.js V3 stretched hash & hashPassword roundtrip", () => {
  const h1 = sb.deriveStretchedHashV3("HNI23_SALT", "MatKhau@2026", "salt_a");
  const h2 = sb.hashPassword("MatKhau@2026", "salt_a");
  const h3 = sb.hashPassword("MatKhau@2026", "salt_b");
  assert.match(h1, /^v3:[0-9a-f]{64}$/);
  assert.equal(sb.timingSafeEqual(h1, h2), true);
  assert.equal(sb.timingSafeEqual(h1, h3), false);
});

test("M5-PURE-2: pure/sync-merge.js covers 3-way notes, splits, cards, shared slice, staff slice & CCQ rollback", () => {
  const base = sb.createEmptyDay();
  base.note = "Goc";
  base.staffNotes[0] = "NV goc";
  base.vals.erp[0] = 100000;
  base.splitBM = [1, 0, 0, 0, 0, 0, 0, 0, 0];
  base.splitDV = [1, 0, 0, 0, 0, 0, 0, 0, 0];
  base.cardPool = [{ id: "c1", key: "vnpay", owner: 0, ownerName: "An", amount: 50000, detail: "01/12/2026 | M1 | HNI23 | An | KH | H1 | VNPay" }];

  // Concurrent manager & staff notes concatenation + inclusion + split reset
  const local = JSON.parse(JSON.stringify(base));
  const remote = JSON.parse(JSON.stringify(base));
  local.note = "Goc\nMay 1";
  remote.note = "May 2";
  local.staffNotes[0] = "Ghi chu A";
  remote.staffNotes[0] = "Ghi chu B";
  local.vals.erp[1] = 200000;
  local.splitBM = null; // Manager cleared manual split after touching vals
  local.cardPool.push({ id: "c2", key: "payoo", owner: 1, ownerName: "Binh", amount: 70000, detail: "01/12/2026 | M2 | HNI23 | Binh | KH | H2 | Payoo" });
  const mgrMerged = sb.mergeDayThreeWay(base, local, remote, false, -1);
  assert.equal(mgrMerged.anyLocalDiffApplied, true);
  assert.ok(mgrMerged.merged.note.includes("May 1") && mgrMerged.merged.note.includes("May 2"));
  assert.ok(mgrMerged.merged.staffNotes[0].includes("Ghi chu A") && mgrMerged.merged.staffNotes[0].includes("Ghi chu B"));
  assert.equal(mgrMerged.merged.splitBM, null);
  assert.equal(mgrMerged.merged.cardPool.length, 2);

  // Staff touching vals automatically resets both splitBM and splitDV to null
  const stTouchLocal = JSON.parse(JSON.stringify(base));
  stTouchLocal.vals.erp[0] = 150000;
  const stTouchRes = sb.mergeDayThreeWay(base, stTouchLocal, JSON.parse(JSON.stringify(base)), true, 0);
  assert.equal(stTouchRes.merged.splitBM, null);
  assert.equal(stTouchRes.merged.splitDV, null);

  // Staff cannot delete cardPool item when isStaffMode=true, while Manager can
  const staffDelLocal = JSON.parse(JSON.stringify(base));
  staffDelLocal.cardPool = [];
  const staffPoolRes = sb.mergeDayThreeWay(base, staffDelLocal, JSON.parse(JSON.stringify(base)), true, 0);
  assert.equal(staffPoolRes.merged.cardPool.length, 1, "Staff cannot delete base cardPool entries");
  const mgrPoolRes = sb.mergeDayThreeWay(base, staffDelLocal, JSON.parse(JSON.stringify(base)), false, -1);
  assert.equal(mgrPoolRes.merged.cardPool.length, 0, "Manager deletes base cardPool entry");

  // mergeSharedDaySliceThreeWay: ckDvReport, sharedReports, cardPool, CCQ conflict & allowedSet
  const sBase = {
    ckDvReport: { total: 100, uploadedAt: 10, items: [{ ref: "R1", amount: 100 }] },
    sharedReports: { erp: { text: "old", uploadedAt: 10 } },
    cardPool: [{ id: "cp1", key: "vnpay", owner: 0, amount: 10000 }],
    bccsCcqItems: [
      { id: "q1", label: "CCQ1", amount: 55000, status: "pending", assignedStaffIdx: -1 },
      { id: "q2", label: "CCQ2", amount: 65000, status: "applied", assignedStaffIdx: 0 }
    ]
  };
  const sLocal = JSON.parse(JSON.stringify(sBase));
  sLocal.ckDvReport = { total: 200, uploadedAt: 30, items: [{ ref: "R2", amount: 200 }] };
  sLocal.sharedReports = { erp: { text: "new-local", uploadedAt: 35 } };
  sLocal.cardPool.push({ id: "cp2", key: "payoo", owner: 1, amount: 20000 });
  sLocal.bccsCcqItems[0] = { id: "q1", label: "CCQ1", amount: 55000, status: "applied", assignedStaffIdx: 0 };
  sLocal.bccsCcqItems[1] = { id: "q2", label: "CCQ2", amount: 65000, status: "pending", assignedStaffIdx: -1 }; // self-unapply
  sLocal.bccsCcqItems.push({ id: "q3", label: "CCQ3", amount: 30000, status: "applied", assignedStaffIdx: 2 }); // blocked by allowedSlots=[0]

  const sRemote = JSON.parse(JSON.stringify(sBase));
  sRemote.ckDvReport = { total: 150, uploadedAt: 20, items: [{ ref: "R3", amount: 150 }] };
  sRemote.sharedReports = { erp: { text: "older-remote", uploadedAt: 25 } };
  sRemote.bccsCcqItems[0] = { id: "q1", label: "CCQ1", amount: 55000, status: "applied", assignedStaffIdx: 1 }; // owned by other

  const shOut = sb.mergeSharedDaySliceThreeWay(sBase, sLocal, sRemote, true, [0]);
  assert.equal(shOut.anyChanged, true);
  assert.equal(shOut.merged.ckDvReport.total, 200);
  assert.equal(shOut.merged.sharedReports.erp.text, "new-local");
  assert.equal(shOut.merged.cardPool.length, 2);
  assert.equal(shOut.rejectedCcqClaims.length, 1);
  assert.equal(shOut.rejectedCcqClaims[0].winnerSlot, 1);
  assert.equal(shOut.merged.bccsCcqItems.find(x => x.id === "q2").status, "pending");
  assert.equal(shOut.merged.bccsCcqItems.find(x => x.id === "q3"), undefined);

  // mergeStaffSlotSliceThreeWay: ckClaims, cardClaims, cardItems + CCQ rollback when skipped/reassigned
  const slBase = {
    vals: { dv098: 55000 },
    ckClaims: ["ck01ab"],
    cardClaims: [{ id: "cd01", from: -1, ts: 10 }],
    cardItems: [{ id: "ci01", key: "vnpay", staffIdx: 0, amount: 10000 }],
    ccqApplied: [{ id: "q1", amount: 55000 }]
  };
  const slLocal = JSON.parse(JSON.stringify(slBase));
  slLocal.ckClaims.push("ck02cd");
  const slRemote = JSON.parse(JSON.stringify(slBase));
  slRemote.cardClaims.push({ id: "cd02", from: 1, ts: 20 });
  slRemote.cardItems.push({ id: "ci02", key: "payoo", staffIdx: 0, amount: 20000 });

  const mergedSlot = sb.mergeStaffSlotSliceThreeWay(slBase, slLocal, slRemote, 0, [
    { id: "q1", status: "skipped", assignedStaffIdx: -1, amount: 55000 }
  ]);
  assert.deepEqual(Array.from(mergedSlot.ckClaims), ["ck01ab", "ck02cd"]);
  assert.equal(mergedSlot.cardClaims.length, 2);
  assert.equal(mergedSlot.cardItems.length, 2);
  assert.equal(mergedSlot.vals.dv098 || 0, 0, "Skipped CCQ rolls back dv098");
  assert.equal(mergedSlot.ccqApplied, undefined);

  // hasStaffSlotMeaningfulDiff branches
  const d1 = sb.createEmptyDay();
  const d2 = sb.createEmptyDay();
  assert.equal(sb.hasStaffSlotMeaningfulDiff(d1, d2, [0]), false);
  d1.staffNotes[0] = "Ghi chu";
  assert.equal(sb.hasStaffSlotMeaningfulDiff(d1, d2, [0]), true);
  d1.staffNotes[0] = "";
  d1.ckClaims[0] = ["ck01ab"];
  assert.equal(sb.hasStaffSlotMeaningfulDiff(d1, d2, [0]), true);
  d1.ckClaims[0] = [];
  d1.cardClaims[0] = [{ id: "cd03", from: 1, ts: 1 }];
  assert.equal(sb.hasStaffSlotMeaningfulDiff(d1, d2, [0]), true);
});

test("M5-CORE-1: core/safe-html.js sanitizes <template>, nested <template>, SVG_NS, blocked counts & fallback", () => {
  const beforeBlocked = sb.getBlockedHtmlCount();
  const warnings = [];
  const origWarn = sb.console.warn;
  sb.console.warn = (...a) => warnings.push(a.join(" "));
  try {
    sb.setHtml(null, "<b>ignored</b>");
    sb.appendHtml(null, "<b>ignored</b>");
    assert.equal(sb.getBlockedHtmlCount(), beforeBlocked);

    const box = sb.document.createElement("div");
    sb.setHtml(box, `<div data-act-click="ok(1)" onclick="evil()"><img src="data:image/png;base64,AAAA" onerror="x()"><a href="javascript:alert(1)">link</a><script>hack()</script><iframe src="x"><img onerror="insideRemoved()"></iframe><template><script>nested()</script><span class="ok">hi</span></template></div>`);
    assert.equal(box.querySelectorAll("script").length, 0);
    assert.equal(box.querySelectorAll("iframe").length, 0);
    assert.equal(box.innerHTML.includes("onclick"), false);
    assert.equal(box.innerHTML.includes("javascript:"), false);
    assert.ok(box.innerHTML.includes("data-act-click"));
    assert.ok(box.innerHTML.includes("data:image/png;base64,AAAA"));
    // Removed: onclick, onerror (img), href (javascript:), <script>, <iframe>, nested <script> = 6 (insideRemoved inside iframe skipped via !root.contains)
    assert.equal(sb.getBlockedHtmlCount() - beforeBlocked, 6);
    assert.ok(warnings.some(w => w.includes("HTML không an toàn")));

    // appendHtml + empty clear
    const snapBefore = box.innerHTML;
    sb.appendHtml(box, "");
    assert.equal(box.innerHTML, snapBefore);
    sb.appendHtml(box, `<p onclick="bad()">extra</p>`);
    assert.ok(box.innerHTML.includes("<p>extra</p>"));
    sb.setHtml(box, "");
    assert.equal(box.innerHTML, "");

    // SVG namespace branch vs foreignObject
    const svg = sb.document.createElementNS("http://www.w3.org/2000/svg", "svg");
    sb.setHtml(svg, `<circle cx="5" cy="5" r="4" onload="bad()"></circle><script>bad()</script>`);
    assert.ok(svg.innerHTML.includes("<circle"));
    assert.equal(svg.innerHTML.includes("onload"), false);
    assert.equal(svg.innerHTML.includes("<script"), false);

    const fo = sb.document.createElementNS("http://www.w3.org/2000/svg", "foreignObject");
    assert.equal(fo.localName, "foreignObject");
    assert.equal(fo.namespaceURI, "http://www.w3.org/2000/svg");
    const foBefore = sb.getBlockedHtmlCount();
    sb.setHtml(fo, `<div>ok</div><script>bad()</script>`);
    assert.equal(fo.innerHTML, "<div>ok</div>");
    assert.equal(fo.querySelectorAll("script").length, 0);
    assert.equal(sb.getBlockedHtmlCount() - foBefore, 1);
    const foClone = fo.cloneNode(true);
    assert.equal(foClone.localName, "foreignObject");
    assert.equal(foClone.namespaceURI, "http://www.w3.org/2000/svg");
    assert.equal(foClone.innerHTML, "<div>ok</div>");

    // Fallback when <template>.content is missing
    const origCreateEl = sb.document.createElement;
    sb.document.createElement = (tag) => {
      const el = origCreateEl(tag);
      if (String(tag).toLowerCase() === "template") delete el.content;
      return el;
    };
    try {
      const fbEl = origCreateEl("div");
      sb.setHtml(fbEl, "<span>fb</span>");
      sb.appendHtml(fbEl, "<b>more</b>");
      assert.equal(fbEl.innerHTML, "<span>fb</span><b>more</b>");
    } finally {
      sb.document.createElement = origCreateEl;
    }
  } finally {
    sb.console.warn = origWarn;
  }
});

test("M5-CORE-2: core/ui-dialogs.js covers alertSink, queue ordering, tones, Enter/Escape/Tab & noEscape", async () => {
  // 1. Alert sink override
  const sinkMsgs = [];
  sb.setAlertSink((m) => sinkMsgs.push(m));
  assert.equal(typeof sb.getAlertSink(), "function");
  await sb.uiAlert("Tin thu qua sink");
  assert.deepEqual(sinkMsgs, ["Tin thu qua sink"]);
  sb.setAlertSink(null);
  assert.equal(sb.getAlertSink(), null);

  // 2. Queue ordering + tones + keyboard interactions
  const p1 = sb.uiAlert("❌ Loi he thong");
  const p2 = sb.uiConfirm("⚠️ XÓA du lieu nay?", { noEscape: true, okLabel: "Xóa ngay", cancelLabel: "Giữ" });
  const p3 = sb.uiPrompt("✅ Nhap ten:", "Mac dinh");

  const getOpenBd = () => sb.document.body.querySelector(".hni-dlg-bd");

  // Dialog 1: err tone -> click OK
  let bd = getOpenBd();
  assert.ok(bd);
  assert.ok(bd.innerHTML.includes("hni-tone-err"));
  bd.querySelector(".hni-dlg-okbtn").onclick();
  await p1;
  await new Promise(r => setTimeout(r, 20));

  // Dialog 2: danger tone + noEscape ignores Escape -> Tab wraps focus -> Enter confirms
  bd = getOpenBd();
  assert.ok(bd);
  assert.ok(bd.innerHTML.includes("hni-tone-danger"));
  const btns2 = bd.querySelectorAll("button, input");
  assert.equal(btns2.length, 2);
  btns2[0].focus();
  sb.document.dispatchEvent(new sb.KeyboardEvent("keydown", { key: "Escape" }));
  assert.ok(getOpenBd(), "noEscape=true prevents Escape from dismissing confirm");
  sb.document.dispatchEvent(new sb.KeyboardEvent("keydown", { key: "Tab", shiftKey: true }));
  assert.equal(sb.document.activeElement, btns2[1], "Shift+Tab wraps from first to last button");
  sb.document.dispatchEvent(new sb.KeyboardEvent("keydown", { key: "Tab", shiftKey: false }));
  assert.equal(sb.document.activeElement, btns2[0], "Tab wraps back to first button");
  sb.document.dispatchEvent(new sb.KeyboardEvent("keydown", { key: "Enter", target: { tagName: "DIV" } }));
  assert.equal(await p2, true);
  await new Promise(r => setTimeout(r, 20));

  // Dialog 3: prompt ok tone -> update input value -> Escape returns null
  bd = getOpenBd();
  assert.ok(bd);
  assert.ok(bd.innerHTML.includes("hni-tone-ok"));
  assert.equal(bd.querySelector(".hni-dlg-inp").value, "Mac dinh");
  sb.document.dispatchEvent(new sb.KeyboardEvent("keydown", { key: "Escape" }));
  assert.equal(await p3, null);

  // Prompt Enter with new value
  const p4 = sb.uiPrompt("ℹ️ Nhap ma:", "");
  await new Promise(r => setTimeout(r, 10));
  bd = getOpenBd();
  assert.ok(bd.innerHTML.includes("hni-tone-info"));
  bd.querySelector(".hni-dlg-inp").value = "ABC123";
  sb.document.dispatchEvent(new sb.KeyboardEvent("keydown", { key: "Enter", target: bd.querySelector(".hni-dlg-inp") }));
  assert.equal(await p4, "ABC123");

  // Warn tone
  const p5 = sb.uiAlert("⚠ Canh bao nhe");
  await new Promise(r => setTimeout(r, 10));
  bd = getOpenBd();
  assert.ok(bd.innerHTML.includes("hni-tone-warn"));
  bd.querySelector(".hni-dlg-okbtn").onclick();
  await p5;
});

test("M5-PRINT-1: 04-month-backup-storage.js & 00-export-core-helpers.js cover estimate, prune, backup, import JSON & reset month", async () => {
  const { ty, tm, td } = getVnToday(sb);
  resetSandboxDayEnv(sb, { year: ty, month: tm, day: td });

  // Heavy day estimate & prune preserving manualExcluded
  const dHeavy = sb.createEmptyDay();
  dHeavy.vals.erp[0] = 500000;
  dHeavy.sharedReports = { erp: { text: "RAW_ERP_DATA_".repeat(50), uploadedAt: 100 } };
  dHeavy.ckDvReport = {
    total: 50000,
    count: 1,
    fileName: "ck.xlsx",
    uploadedAt: 200,
    items: [{ ref: "R1", amount: 50000 }],
    excludedItems: [
      { ref: "AUTO1", amount: 1000, manualExcluded: false },
      { ref: "MAN1", amount: 2000, manualExcluded: true }
    ],
    excludedTotal: 3000
  };
  dHeavy.cardPool = [{ id: "cp1", amount: 10000 }];
  dHeavy.hd098 = { rows: [{ code: "A", amt: 100 }] };
  dHeavy.calcLog = { "erp-0": ["1+2"] };
  dHeavy.dayLog = [{ ts: 1, msg: "log" }];

  assert.ok(sb.estimateDayHeavyBytes(dHeavy) > 500);
  const prunedRes = sb.pruneDayHeavyDetails(dHeavy);
  assert.ok(prunedRes.savedBytes > 400);
  assert.equal(prunedRes.day.ckDvReport.pruned, true);
  assert.equal(prunedRes.day.ckDvReport.excludedItems.length, 1);
  assert.equal(prunedRes.day.ckDvReport.excludedItems[0].ref, "MAN1");
  assert.equal(Array.isArray(prunedRes.day.cardPool) && prunedRes.day.cardPool.length === 0, true);
  assert.equal(prunedRes.day.hd098, null);

  // Old month setup (> 4 months ago)
  let oldY = ty, oldM = tm - 5;
  if (oldM <= 0) { oldM += 12; oldY -= 1; }
  const oldMk = `${oldY}-${String(oldM).padStart(2, "0")}`;
  assert.ok(sb.monthAgeInMonths(oldMk) >= 4);
  sb.$eval(`
    db[${JSON.stringify(oldMk)}] = {
      staff: ensureMonth().staff,
      days: { "1": ${JSON.stringify(dHeavy)} }
    };
  `);
  assert.ok(sb.estimateMonthHeavyBytes(sb.$eval(`db[${JSON.stringify(oldMk)}]`)) > 500);

  // downloadMonthBackupDirect + markMonthBackedUp + modal + banner
  const dl = makeFakeBlobUrlDownloader();
  const bkRes = await dl.run(() => sb.downloadMonthBackupDirect(oldMk));
  assert.equal(bkRes.ok, true);
  assert.ok(bkRes.fileName.includes(oldMk));
  assert.equal(sb.isMonthBackedUp(oldMk), true);

  sb.recordCloudMonthSize(oldMk, { days: { "1": dHeavy } });
  const est = sb.getCloudUsageEstimate();
  assert.ok(est.oldMonths.includes(oldMk));
  assert.ok(sb.fmtBytesVN(2 * 1024 * 1024).includes("MB"));
  assert.ok(sb.fmtBytesVN(2 * 1024 * 1024 * 1024).includes("GB"));

  sb.openMonthBackupModal();
  const modalHtml = sb.document.getElementById("monthBackupModalBody").innerHTML;
  assert.ok(modalHtml.includes(oldMk.split("-")[1] + "/" + oldMk.split("-")[0]));
  sb.setAutoPruneOldMonthsEnabled(false);
  assert.equal(sb.isAutoPruneOldMonthsEnabled(), false);
  sb.setAutoPruneOldMonthsEnabled(true);
  assert.equal(sb.isAutoPruneOldMonthsEnabled(), true);
  sb.closeMonthBackupModal();
  assert.equal(sb.document.getElementById("monthBackupModal").classList.contains("open"), false);

  // Banner: new month & snooze
  const prevMk = sb.prevMonthKeyOf(sb.Date.now());
  sb.$eval(`db[${JSON.stringify(prevMk)}] = { staff: ensureMonth().staff, days: { "2": createEmptyDay() } }; db[${JSON.stringify(prevMk)}].days[2].vals.erp[0] = 10000;`);
  sb.renderMonthBackupBanner();
  assert.equal(sb.document.getElementById("monthBackupBanner").style.display, "flex");
  sb.snoozeMonthBackupBanner();
  assert.equal(sb.document.getElementById("monthBackupBanner").style.display, "none");

  // pruneOldMonthData: recent skipped, old pruned + Cloud failure fallback
  const curMk = sb.getMonthKey();
  const recentRes = await sb.pruneOldMonthData(curMk, { silent: true });
  assert.equal(recentRes.skipped, "too_recent");

  const failDb = {
    ref: () => ({
      once: async () => ({ val: () => null }),
      update: async () => { throw new Error("network_down"); }
    })
  };
  sb.__failDb = failDb;
  sb.$eval(`fbDb = window.__failDb; cloudUser = { uid: "u1", email: "mgr@hni23.vn" }; cloudServerRole = "manager";`);
  const pruneOldRes = await sb.pruneOldMonthData(oldMk, { silent: true });
  assert.equal(pruneOldRes.ok, true);
  assert.equal(pruneOldRes.prunedDays, 1);
  assert.equal(sb.$eval(`cloudPendingDirtyKeys.has(${JSON.stringify(oldMk + "/meta")})`), true);
  sb.$eval(`fbDb = null; cloudUser = null; cloudServerRole = null; cloudPendingDirtyKeys.clear();`);

  // processJsonFileObject: invalid ext, invalid JSON structure, month-only restore
  const alerts = [];
  await withTempUiStubs({
    uiAlert: async (m) => { alerts.push(String(m)); },
    uiConfirm: async () => true
  }, async () => {
    sb.processJsonFileObject(new sb.File(["x"], "bad.txt"));
    assert.ok(sb.document.getElementById("jsonModalLog").textContent.includes(".json"));

    sb.processJsonFileObject(new sb.File([JSON.stringify({ wrong: 1 })], "bad.json"));
    await new Promise(r => setTimeout(r, 20));
    assert.ok(alerts.some(m => m.includes("không đúng định dạng")));

    const monthSnap = {
      __hni23_snapshot: true,
      __hni23_month_backup: "2026-03",
      savedAt: sb.Date.now(),
      db: { "2026-03": { staff: sb.ensureMonth().staff, days: { "5": { ...sb.createEmptyDay(), vals: { ...sb.createEmptyDay().vals, erp: [777000, 0, 0, 0, 0, 0, 0, 0, 0] } } } } }
    };
    await dl.run(async () => {
      sb.processJsonFileObject(new sb.File([JSON.stringify(monthSnap)], "Sao_Luu_Thang_2026-03.json"));
      await new Promise(r => setTimeout(r, 30));
    });
    assert.ok(dl.downloads.some(x => x.download.startsWith("Truoc_Khi_Khoi_Phuc_")));
    assert.equal(sb.$eval(`db["2026-03"].days[5].vals.erp[0]`), 777000);

    // resetCurrentMonth + submitResetMonthPw with staff pw -> finishResetMonth
    sb.saveStaffAuthConfig({ salt: "s1", hash: sb.hashStaffPassword("StaffPass1", "s1"), hint: "Goi y" });
    sb.resetCurrentMonth();
    assert.ok(sb.document.getElementById("resetMonthPwModal").classList.contains("open"));
    sb.document.getElementById("resetMonthPwInput").value = "Wrong";
    await sb.submitResetMonthPw();
    assert.ok(sb.document.getElementById("resetMonthPwErr").textContent.includes("không đúng"));
    sb.document.getElementById("resetMonthPwInput").value = "StaffPass1";
    await withTempUiStubs({ uiPrompt: async () => "XOA" }, async () => {
      await dl.run(async () => {
        await sb.submitResetMonthPw();
        await new Promise(r => setTimeout(r, 20));
      });
    });
    assert.ok(dl.downloads.some(x => x.download.startsWith("Truoc_Khi_Xoa_Thang_")));
    assert.ok(alerts.some(m => m.includes("Đã xóa toàn bộ dữ liệu tháng")));
    sb.saveStaffAuthConfig(null);
  });
});

test("M5-PRINT-2: 05-file-password.js & 06-staff-password.js cover daily/fixed pw, v1/v2/v3, lockout, idle timer & staff unlock", async () => {
  resetSandboxDayEnv(sb, { year: 2026, month: 12, day: 10 });
  sb.saveAuthConfig(null);
  sb.saveStaffAuthConfig(null);
  sb.resetPwFail("app_unlock");
  sb.resetPwFail("app_pw");
  sb.resetPwFail("staff_pw");

  const { td, tm } = getVnToday(sb);
  const expectedDdMm = String(td).padStart(2, "0") + String(tm).padStart(2, "0");
  assert.equal(sb.todayDDMM(new sb.Date()), expectedDdMm);

  const alerts = [];
  await withTempUiStubs({
    uiAlert: async (m) => alerts.push(String(m)),
    uiConfirm: async () => true
  }, async () => {
    // Save fixed password via modal
    sb.openPwModalVerified();
    sb.document.getElementById("pwDailyChk").checked = false;
    sb.syncPwDailyUI();
    sb.document.getElementById("pwNewInput").value = "123";
    sb.document.getElementById("pwConfirmInput").value = "123";
    sb.savePasswordSettings();
    assert.ok(sb.document.getElementById("pwModalMsg").textContent.includes("ít nhất"));

    sb.document.getElementById("pwNewInput").value = "Secret88";
    sb.document.getElementById("pwConfirmInput").value = "Mismatch";
    sb.savePasswordSettings();
    assert.ok(sb.document.getElementById("pwModalMsg").textContent.includes("không khớp"));

    sb.document.getElementById("pwConfirmInput").value = "Secret88";
    sb.document.getElementById("pwHintInput").value = "Test hint";
    sb.document.getElementById("pwIdleSelect").value = "5";
    sb.savePasswordSettings();
    assert.equal(sb.isDailyPwMode(sb.getAuthConfig()), false);
    assert.equal(sb.verifyAppPassword("Secret88", sb.getAuthConfig()), true);

    // Lock + fail 5 times -> lockout + reset + unlock
    sb.lockAppNow();
    assert.equal(sb.document.body.classList.contains("app-locked"), true);
    for (let i = 0; i < 5; i++) {
      sb.document.getElementById("unlockPwInput").value = "bad";
      sb.submitUnlock();
    }
    assert.ok(sb.checkPwRateLimit("app_unlock") > 0);
    assert.ok(sb.document.getElementById("unlockErr").textContent.includes("tạm khóa"));
    sb.resetPwFail("app_unlock");
    sb.document.getElementById("unlockPwInput").value = "Secret88";
    sb.submitUnlock();
    await new Promise(r => setTimeout(r, 500));
    assert.equal(sb.document.body.classList.contains("app-locked"), false);

    // Legacy v1 & v2 hash verification + upgrade
    const saltOld = "oldsalt123";
    const v1 = sb.sha256Hex("HNI23_SALT::" + saltOld + "::LegacyPw");
    const v2 = sb.deriveStretchedHashV2("HNI23_SALT", "LegacyPw2", saltOld);
    assert.equal(sb.verifyPasswordHash("LegacyPw", saltOld, v1), true);
    assert.equal(sb.verifyPasswordHash("LegacyPw2", saltOld, v2), true);

    // Switch to daily mode + remove password
    sb.openPwModalVerified();
    sb.document.getElementById("pwOldInput").value = "Secret88";
    sb.document.getElementById("pwDailyChk").checked = true;
    sb.document.getElementById("pwNewInput").value = "";
    sb.document.getElementById("pwConfirmInput").value = "";
    sb.savePasswordSettings();
    assert.equal(sb.isDailyPwMode(sb.getAuthConfig()), true);
    assert.equal(sb.verifyAppPassword(expectedDdMm, sb.getAuthConfig()), true);

    sb.openPwModalVerified();
    sb.document.getElementById("pwOldInput").value = expectedDdMm;
    await sb.removePassword();
    assert.equal(sb.getAuthConfig(), null);

    // Staff password modal: create, wrong unlock x5, valid unlock, hint update, remove
    sb.openStaffPwModal();
    sb.document.getElementById("staffPwNewInput").value = "StaffKey99";
    sb.document.getElementById("staffPwConfirmInput").value = "StaffKey99";
    sb.document.getElementById("staffPwHintInput").value = "HintNV";
    sb.saveStaffPassword();
    assert.equal(sb.isStaffProtected(), true);

    const stV1 = sb.sha256Hex("HNI23_STAFF_SALT::st1::OldStPw");
    assert.equal(sb.verifyStaffPasswordHash("OldStPw", "st1", stV1), true);

    sb.openStaffUnlockModal();
    for (let i = 0; i < 5; i++) {
      sb.document.getElementById("staffUnlockInput").value = "wrong";
      sb.submitStaffUnlock();
    }
    assert.ok(sb.checkPwRateLimit("staff_pw") > 0);
    sb.resetPwFail("staff_pw");
    sb.document.getElementById("staffUnlockInput").value = "StaffKey99";
    sb.submitStaffUnlock();
    assert.equal(sb.document.getElementById("staffUnlockModal").classList.contains("open"), false);

    sb.openStaffPwModal();
    sb.document.getElementById("staffPwOldInput").value = "StaffKey99";
    await sb.removeStaffPassword();
    assert.equal(sb.isStaffProtected(), false);
  });
});

test("M5-PRINT-3: 09-mobile-print.js & 10-print-pdf.js cover mobile UA detection, PDF binary builder, html2canvas & share", async () => {
  // hniPrintEnv & hniOpenInSystemBrowserUrl
  const origUa = sb.navigator.userAgent;
  const origStandalone = sb.navigator.standalone;
  const origHref = sb.location.href;
  try {
    sb.location.href = "https://hni23.app/#day-5";
    sb.navigator.userAgent = "Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) Zalo";
    sb.navigator.standalone = true;
    const iosZalo = sb.hniPrintEnv();
    assert.equal(iosZalo.isIOS, true);
    assert.equal(iosZalo.inAppName, "Zalo");
    assert.equal(iosZalo.iosStandalone, true);
    assert.equal(sb.hniOpenInSystemBrowserUrl(iosZalo), "x-safari-https://hni23.app/");

    sb.navigator.userAgent = "Mozilla/5.0 (Linux; Android 14; Pixel 8; wv) FBAV/400";
    sb.navigator.standalone = false;
    const andFb = sb.hniPrintEnv();
    assert.equal(andFb.isAndroid, true);
    assert.equal(andFb.inAppName, "Facebook / Messenger");
    assert.ok(sb.hniOpenInSystemBrowserUrl(andFb).startsWith("intent://hni23.app/"));

    // readPrintPageSetup
    assert.deepEqual({ ...sb.readPrintPageSetup("@page { size: A4 landscape; margin: 8mm; }") }, { w: 297, h: 210, margin: 8 });
    assert.deepEqual({ ...sb.readPrintPageSetup("@page { size: A5 portrait; margin: 6mm; }") }, { w: 148, h: 210, margin: 6 });
    assert.deepEqual({ ...sb.readPrintPageSetup("@page { size: 100mm 150mm; margin: 4mm; }") }, { w: 100, h: 150, margin: 4 });

    // buildImagePdf binary PDF structure check
    const fakeJpeg = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0xff, 0xd9]);
    const pdfBlob = sb.buildImagePdf([{ w: 400, h: 600, jpeg: fakeJpeg }, { w: 400, h: 600, jpeg: fakeJpeg }], 148, 210, 6);
    assert.equal(pdfBlob.type, "application/pdf");
    const pdfText = Buffer.from(await pdfBlob.arrayBuffer()).toString("latin1");
    assert.ok(pdfText.startsWith("%PDF-1.4\n"));
    assert.ok(pdfText.includes("/Count 2"));
    assert.ok(pdfText.includes("/Filter /DCTDecode"));
    assert.ok(pdfText.includes("/MediaBox [0 0 419.53 595.28]"));
    assert.ok(pdfText.endsWith("%%EOF"));

    // snapshotPrintPage + renderSnapshotToPdf + hniPrintViaPdf (share + AbortError + download fallback)
    const snap = sb.snapshotPrintPage();
    assert.ok(snap.setup && typeof snap.bodyHtml === "string");

    const tinyB64 = Buffer.from(fakeJpeg).toString("base64");
    sb.html2canvas = async () => ({
      width: 400,
      height: 600,
      toDataURL: () => `data:image/jpeg;base64,${tinyB64}`
    });
    const outPdf = await sb.renderSnapshotToPdf(snap);
    assert.ok(outPdf.size > 100);

    let sharedCount = 0;
    sb.navigator.canShare = () => true;
    sb.navigator.share = async () => { sharedCount++; };
    await withTempUiStubs({ uiConfirm: async () => true, uiAlert: async () => {} }, async () => {
      sb.hniPrintViaPdf(snap);
      await new Promise(r => setTimeout(r, 120));
    });
    assert.equal(sharedCount, 1);

    // Share AbortError -> silent return, non-AbortError -> download fallback
    const dl = makeFakeBlobUrlDownloader();
    sb.navigator.share = async () => { const e = new Error("abort"); e.name = "AbortError"; throw e; };
    await withTempUiStubs({ uiConfirm: async () => true, uiAlert: async () => {} }, async () => {
      await dl.run(async () => {
        sb.hniPrintViaPdf(snap);
        await new Promise(r => setTimeout(r, 120));
      });
    });
    assert.equal(dl.downloads.length, 0);

    sb.navigator.share = async () => { const e = new Error("fail"); e.name = "NotAllowedError"; throw e; };
    await withTempUiStubs({ uiConfirm: async () => true, uiAlert: async () => {} }, async () => {
      await dl.run(async () => {
        sb.hniPrintViaPdf(snap);
        await new Promise(r => setTimeout(r, 120));
      });
    });
    assert.equal(dl.downloads.length, 1);
    assert.ok(dl.downloads[0].download.endsWith(".pdf"));
  } finally {
    sb.navigator.userAgent = origUa;
    sb.navigator.standalone = origStandalone;
    sb.location.href = origHref;
    delete sb.html2canvas;
    delete sb.navigator.canShare;
    delete sb.navigator.share;
  }
});

test("M5-PRINT-4: 01-staff-slip-print.js, 02-handover.js, 03-export-excel-json.js, 07-folder-sync-portable.js & 08-auto-update.js", async () => {
  resetSandboxDayEnv(sb, { year: 2026, month: 12, day: 11 });
  sb.$eval(`
    const d = ensureMonth().days[11];
    d.vals.erp[0] = 3000000;
    d.vals.vnpay[0] = 500000;
    d.vals.dv098[0] = 200000;
    d.vals.ck_dv[0] = 50000;
    d.staffDenoms[0] = [5, 0, 0, 0, 0, 0, 0, 0, 0];
    d.staffConfirms[0] = { ts: 1700000000000, time: "14:55", who: "Phương", sig: "x" };
    d.mgrReceipt = { ts: 1700000100000, time: "22:05", who: "Toán", sig: "y" };
  `);

  // Staff Slip modal + preview + missing fields check + print
  await withTempUiStubs({ uiAlert: async () => {} }, async () => {
    sb.openStaffSlipModal(11, 0);
    assert.equal(sb.staffSlipMissingFields().length, 2);
    assert.equal(sb.blockStaffSlipIfMissing(), true);

    sb.document.getElementById("ssShiftSel").value = "ca1";
    sb.onStaffSlipShiftChange();
    sb.document.getElementById("ssManagerSel").value = "__CUSTOM__";
    sb.document.getElementById("ssManagerCustom").value = "QL Tu Nhap";
    sb.onStaffSlipManagerChange();
    sb.document.getElementById("ssNoteInp").value = "Nop du tien ca 1";
    sb.onStaffSlipNoteChange();
    sb.renderStaffSlipPreview();
    assert.equal(sb.staffSlipMissingFields().length, 0);
    const slipHtml = sb.document.getElementById("staffSlipPrintSheet").innerHTML;
    assert.ok(slipHtml.includes("QL Tu Nhap") && slipHtml.includes("Nop du tien ca 1"));

    sb.print = () => {};
    sb.printStaffSlipSheet();
    assert.equal(sb.document.body.classList.contains("printing-staff-slip"), true);
    sb.closeStaffSlipModal();
    assert.equal(sb.document.getElementById("staffSlipModal").classList.contains("open"), false);
  });

  // Handover modal + modes + shift toggle + compact >=7 rows + print
  sb.openHandoverModal(11);
  assert.equal(sb.document.getElementById("handoverModal").classList.contains("open"), true);
  sb.setHandoverShiftMode("ca1");
  assert.equal(sb.document.getElementById("hoTimeInput").value, "15:00");
  sb.setHandoverStaffShift(0, "ca1");
  assert.equal(sb.$eval(`ensureMonth().days[11].staffShifts[0]`), "ca1");
  sb.setAllHandoverStaffShift("ca2");
  assert.equal(sb.$eval(`ensureMonth().days[11].staffShifts.every(x => x === "ca2")`), true);
  sb.setHandoverShiftMode("all");
  sb.document.getElementById("hoTimeInput").value = "21:45";
  sb.onHandoverTimeInput();
  sb.document.getElementById("hoManagerSelect").value = "__CUSTOM__";
  sb.document.getElementById("hoManagerCustom").value = "Nguyen Quan Ly";
  sb.onHandoverManagerChange();
  assert.ok(sb.document.getElementById("handoverPrintSheet").innerHTML.includes("Nguyen Quan Ly"));
  sb.printHandoverSheet();
  assert.equal(sb.document.body.classList.contains("printing-handover"), true);
  sb.closeHandoverModal();
  assert.equal(sb.document.getElementById("handoverModal").classList.contains("open"), false);

  // Menu toggles + toast + keyboard listener (already installed by __bootSetup)
  sb.toggleFeatureMenu();
  assert.equal(sb.document.getElementById("featureDropdownMenu").classList.contains("open"), true);
  sb.toggleFeatureGroup("bk");
  assert.equal(sb.document.getElementById("ddGroup-bk").classList.contains("open"), true);
  sb.toggleFeatureGroup("bk");
  assert.equal(sb.document.getElementById("ddGroup-bk").classList.contains("open"), false);
  sb.showQuickToast("Thong bao nhanh M5");
  assert.equal(sb.document.getElementById("hniToast").textContent, "Thong bao nhanh M5");
  sb.document.dispatchEvent(new sb.KeyboardEvent("keydown", { key: "Escape" }));
  assert.equal(sb.document.getElementById("featureDropdownMenu").classList.contains("open"), false);

  sb.document.dispatchEvent(new sb.KeyboardEvent("keydown", { key: "ArrowRight", altKey: true }));
  assert.equal(sb.$eval(`currentTab`), "day-12");
  sb.document.dispatchEvent(new sb.KeyboardEvent("keydown", { key: "ArrowLeft", altKey: true }));
  assert.equal(sb.$eval(`currentTab`), "day-11");

  // 07-folder-sync-portable & 08-auto-update: full snapshot + dir/file handle sync + auto-update stream
  const snap = sb.buildFullSnapshot(false);
  assert.equal(snap.__hni23_snapshot, true);
  sb.applyFullSnapshot({ ...snap, savedAt: snap.savedAt + 100 });
  assert.equal(Number(sb.localStorage.getItem("hni23_v29_snapshot_ts")), snap.savedAt + 100);

  const written = new Map();
  const fakeDir = {
    name: "ThuMucDongBo",
    async getFileHandle(name) {
      if (!written.has(name)) {
        return {
          async getFile() { throw new Error("missing"); },
          async createWritable() {
            let buf = "";
            return { async write(t) { buf += t; }, async close() { written.set(name, buf); } };
          }
        };
      }
      return {
        async getFile() { return { async text() { return written.get(name); } }; },
        async createWritable() {
          let buf = "";
          return { async write(t) { buf += t; }, async close() { written.set(name, buf); } };
        }
      };
    }
  };
  await sb.syncWithDirHandle(fakeDir, true);
  assert.ok(written.has("hni23_data_and_auth.json"));
  sb.updateFolderStatusBar("Dong bo thu muc OK");
  assert.equal(sb.document.getElementById("folderStatusBar").style.display, "flex");
  await sb.disconnectSyncFolder();
  assert.equal(sb.document.getElementById("folderStatusBar").style.display, "none");

  // Auto update version stream check + guard
  assert.equal(sb.autoUpdateGuardAllows("V20.0"), true);
  assert.equal(sb.autoUpdateGuardAllows("V20.0"), true);
  assert.equal(sb.autoUpdateGuardAllows("V20.0"), false, "Blocks >2 reloads in 10m");
  const origFetch = sb.fetch;
  sb.fetch = async () => ({
    ok: true,
    body: {
      getReader() {
        let done = false;
        const enc = new TextEncoder().encode('<html><script>const APP_VERSION = "V99.0";</script></html>');
        return {
          async read() { if (done) return { done: true }; done = true; return { done: false, value: enc }; },
          async cancel() {}
        };
      }
    }
  });
  try {
    const latest = await sb.fetchLatestAppVersion();
    assert.equal(latest, "V99.0");
  } finally {
    sb.fetch = origFetch;
  }
});

test("M5-EDGE-CORE-PRINT: sync-merge branches, month backup UI/danger banner, JSON snapshot/profile redirect, handover compact & file-handle sync", async () => {
  const { ty, tm, td } = getVnToday(sb);
  resetSandboxDayEnv(sb, { year: ty, month: tm, day: td });

  // 1. pure/sync-merge.js remaining branches
  const dBase = sb.createEmptyDay();
  dBase.note = "Chung";
  dBase.staffNotes[0] = "Ghi chu dai";
  dBase.slotMergedAt = { "0": 100 };
  // Staff invalid slot (-1) fails closed
  assert.equal(sb.mergeDayThreeWay(dBase, dBase, dBase, true, -1).anyLocalDiffApplied, false);

  const dLoc = JSON.parse(JSON.stringify(dBase));
  const dRem = JSON.parse(JSON.stringify(dBase));
  // rT includes lT & lT includes rT & clear
  dLoc.staffNotes[0] = "Ghi chu";
  dRem.staffNotes[0] = "Ghi chu dai hon";
  assert.equal(sb.mergeDayThreeWay(dBase, dLoc, dRem, false, -1).merged.staffNotes[0], "Ghi chu dai hon");
  dLoc.staffNotes[0] = "Ghi chu dai hon nua";
  dRem.staffNotes[0] = "hon";
  assert.equal(sb.mergeDayThreeWay(dBase, dLoc, dRem, false, -1).merged.staffNotes[0], "Ghi chu dai hon nua");
  dLoc.staffNotes[0] = "";
  assert.equal(sb.mergeDayThreeWay(dBase, dLoc, dRem, false, -1).merged.staffNotes[0], "");

  // remoteSlotDecidedNewer blocks stale local staffNote
  dLoc.staffNotes[0] = "Cu";
  dRem.slotMergedAt = { "0": 500 };
  dRem.staffNotes[0] = "Da duyet";
  assert.equal(sb.mergeDayThreeWay(dBase, dLoc, dRem, false, -1).merged.staffNotes[0], "Da duyet");

  // manager note inclusion + empty clear + satSubmit/locked/autoLocked/mgrReceipt/dayStaffOverrides/calcLog
  dLoc.note = "Chung 1";
  dRem.note = "Chung 123";
  dLoc.satSubmit = "Có";
  dLoc.locked = true;
  dLoc.autoLocked = 123456;
  dLoc.mgrReceipt = { ts: 1700000000000, time: "22:00", who: "Toán", sig: "x" };
  dLoc.dayStaffOverrides = { "0": { name: "Tam" } };
  dLoc.calcLog = { "erp-0": ["1", "2", "3", "4", "5", "6", "7", "8", "9"] };
  const mFull = sb.mergeDayThreeWay(dBase, dLoc, dRem, false, -1).merged;
  assert.equal(mFull.note, "Chung 123");
  assert.equal(mFull.satSubmit, "Có");
  assert.equal(mFull.locked, true);
  assert.equal(mFull.autoLocked, 123456);
  assert.equal(mFull.dayStaffOverrides["0"].name, "Tam");
  assert.equal(mFull.calcLog["erp-0"].length, 8);

  // mergeMonthMetaThreeWay clearing fullName + erpCode
  const mBase = { staff: [{ name: "An", fullName: "Nguyen An", erpCode: "700101", bccs: "AN" }] };
  const mLoc = { staff: [{ name: "An", fullName: "", erpCode: "", bccs: "AN" }] };
  const mMetaOut = sb.mergeMonthMetaThreeWay(mBase, mLoc, mBase);
  assert.equal(mMetaOut.staff[0].fullName, undefined);
  assert.equal(mMetaOut.staff[0].erpCode, "");

  // 2. 04-month-backup-storage.js + 00-export-core-helpers.js UI & danger banner branches
  let oldY = ty, oldM = tm - 4;
  if (oldM <= 0) { oldM += 12; oldY -= 1; }
  const oldMk = `${oldY}-${String(oldM).padStart(2, "0")}`;
  sb.$eval(`{
    db[${JSON.stringify(oldMk)}] = { staff: ensureMonth().staff, days: { "1": { ...createEmptyDay(), sharedReports: { erp: { text: "X".repeat(200) } } } } };
    db[${JSON.stringify(oldMk)}].days[1].vals.erp[0] = 100000;
  }`);
  sb.recordCloudMonthSize(oldMk, { big: "Z".repeat(8500000) }); // triggers backupWarn (>7.5MB)
  sb.renderMonthBackupBanner();
  assert.equal(sb.document.getElementById("monthBackupBanner").classList.contains("is-danger"), true);

  const alerts = [];
  await withTempUiStubs({ uiAlert: async (m) => alerts.push(String(m)), uiConfirm: async () => true }, async () => {
    // Empty month download alert & staff block
    sb.downloadMonthBackup("2019-01");
    await new Promise(r => setTimeout(r, 20));
    assert.ok(alerts.some(a => a.includes("chưa có dữ liệu")));
    sb.pruneSingleOldMonthUI(oldMk);
    await new Promise(r => setTimeout(r, 30));
    assert.ok(sb.$eval(`Number(db[${JSON.stringify(oldMk)}].prunedAt) > 0`));
    assert.equal(sb.$eval(`Object.keys(db[${JSON.stringify(oldMk)}].days[1].sharedReports).length`), 0);
    sb.pruneAllOldMonthsUI();
    await new Promise(r => setTimeout(r, 20));
    assert.ok(sb.document.getElementById("hniToast").textContent.includes("đã được nén gọn"));

    // processJsonFileObject: Cloud profile redirect + full snapshot w/ auth lock + invalid JSON
    sb.processJsonFileObject(new sb.File([JSON.stringify({ __hni23_cloud_profile: true, apiKey: "AIzaSyValid", databaseURL: "https://hni23.firebaseio.com" })], "profile.json"));
    await new Promise(r => setTimeout(r, 30));
    assert.equal(sb.document.getElementById("cloudSyncModal").classList.contains("open"), true);
    assert.equal(sb.getSavedCloudConfig()?.apiKey, "AIzaSyValid");
    sb.closeCloudSyncModal();
    sb.saveCloudCfgToStorage(null);
    sb.processJsonFileObject(new sb.File(["{not-valid-json"], "corrupt.json"));
    await new Promise(r => setTimeout(r, 20));
    assert.ok(alerts.some(a => a.includes("không hợp lệ")));

    const fullSnap = {
      __hni23_snapshot: true,
      savedAt: sb.Date.now() + 50,
      db: sb.$eval("db"),
      auth: { salt: "s1", hash: sb.hashPassword("Pass1234", "s1"), hint: "h", idleMinutes: 5, dailyMode: false }
    };
    sb.saveAuthConfig(null);
    sb.processJsonFileObject(new sb.File([JSON.stringify(fullSnap)], "full_snap.json"));
    await new Promise(r => setTimeout(r, 30));
    assert.equal(sb.document.body.classList.contains("app-locked"), true);
    sb.saveAuthConfig(null);
    sb.document.body.classList.remove("app-locked");
  });

  // 3. 01-staff-slip-print + 02-handover compact >=7 rows & empty day
  sb.$eval(`{
    const d = ensureMonth().days[${td}];
    for (let s = 0; s < 8; s++) {
      d.vals.erp[s] = 100000;
      d.staffDenoms[s] = [0, 1, 0, 0, 0, 0, 0, 0, 0];
      d.staffShifts[s] = (s < 4) ? "ca1" : "ca2";
    }
    d.cardItems = [{ id: "c1", key: "vnpay", staffIdx: 0, amount: 50000, detail: "12/12 | MP1 | HNI23 | P | KH | HD1 | VNPay" }];
    d.vals.vnpay[0] = 50000;
    d.ckDvReport = { items: [{ date: "12/12", ref: "FT1", desc: "CK", amount: 25000 }], total: 25000 };
    const id1 = buildCkItemIdMap(d.ckDvReport.items).get(d.ckDvReport.items[0]);
    d.ckClaims[0] = [id1];
    d.vals.ck_dv[0] = 25000;
  }`);
  sb.openHandoverModal(td);
  sb.setHandoverShiftMode("all");
  assert.ok(sb.document.getElementById("handoverPrintSheet").classList.contains("ho-compact"));
  sb.setHandoverShiftMode("ca2");
  assert.ok(sb.document.getElementById("btnPrintHandoverSheet").textContent.includes("Ca 2"));
  sb.closeHandoverModal();

  // Empty day handover fallback row
  const emptyDay = td === 28 ? 27 : 28;
  sb.openHandoverModal(emptyDay);
  assert.ok(sb.document.getElementById("handoverPrintSheet").innerHTML.includes("SỔ BÀN GIAO TIỀN MẶT"));
  sb.closeHandoverModal();

  // Staff slip card/ck lines & staff privacy block
  sb.openStaffSlipModal(td, 0);
  const slipHtml = sb.document.getElementById("staffSlipPrintSheet").innerHTML;
  assert.ok(slipHtml.includes("VNPay") || slipHtml.includes("Chuyển khoản"));
  sb.closeStaffSlipModal();

  // 4. 07-folder-sync-portable & 08-auto-update: syncWithFileHandle + initLocalServerMode + reloadToUpdateNow
  let fileText = "";
  const fakeFh = {
    name: "hni23_local.json",
    async getFile() { return { async text() { return fileText; } }; },
    async createWritable() { return { async write(t) { fileText = t; }, async close() {} }; }
  };
  await sb.syncWithFileHandle(fakeFh, true);
  assert.ok(fileText.includes("__hni23_snapshot"));
  await sb.disconnectSyncFolder();

  const origFetch = sb.fetch;
  const origHost = sb.location.hostname;
  sb.location.hostname = "localhost";
  sb.fetch = async (url) => {
    if (String(url) === "/api/load") return { ok: true, async json() { return { empty: true }; } };
    return { ok: true, async json() { return { ok: true }; } };
  };
  try {
    const locOk = await sb.initLocalServerMode();
    assert.equal(locOk, true);
    assert.equal(sb.autoUpdateCheckUrl(), "/");
    sb.$eval("localServerActive = false;");
  } finally {
    sb.fetch = origFetch;
    sb.location.hostname = origHost;
  }
});

test("M5-BRANCH-PRINT-STORAGE: 01-staff-slip, 02-handover, 04-month-backup & 09/10-print edge/guard/export branches", async () => {
  const { ty, tm, td } = getVnToday(sb);
  resetSandboxDayEnv(sb, { year: ty, month: tm, day: td });

  const dl = makeFakeBlobUrlDownloader();
  const branchAlerts = [];
  await withTempUiStubs({ uiAlert: async (m) => branchAlerts.push(String(m)), uiConfirm: async () => false, uiPrompt: async () => null }, async () => {
    // 1. 04-month-backup-storage.js edge & error branches
    assert.equal(sb.estimateDayHeavyBytes(null), 0);
    assert.equal(sb.estimateMonthHeavyBytes(null), 0);
    assert.equal(sb.pruneDayHeavyDetails(null).savedBytes, 0);
    assert.equal((await sb.pruneOldMonthData("bad-mk")).skipped, "forbidden");
    assert.equal((await sb.pruneOldMonthData("2019-01", { silent: true })).skipped, "empty");

    // Old month unbacked: silent skips as not_backed_up; non-silent auto-downloads & prunes
    let oldY = ty, oldM = tm - 4;
    if (oldM <= 0) { oldM += 12; oldY -= 1; }
    const oldMk = `${oldY}-${String(oldM).padStart(2, "0")}`;
    sb.$eval(`{
      db[${JSON.stringify(oldMk)}] = { staff: ensureMonth().staff, days: { "1": { ...createEmptyDay(), hd098: { rows: [{ name: "X", amt: 100 }] } } } };
      db[${JSON.stringify(oldMk)}].days[1].vals.erp[0] = 50000;
      localStorage.removeItem("hni23_month_backup_log_v1");
    }`);
    assert.equal((await sb.pruneOldMonthData(oldMk, { silent: true })).skipped, "not_backed_up");
    const autoPrune = await dl.run(() => sb.pruneOldMonthData(oldMk, { silent: false, autoDownloadIfNeeded: true }));
    assert.equal(autoPrune.ok, true);

    // Cloud pull in downloadMonthBackupDirect + checkMonthBackedUpOnCloud + confirmMonthAlreadyBackedUp
    sb.__bkDb = {
      ref: (p) => ({
        once: async () => ({
          val: () => String(p).endsWith("/meta/payload")
            ? JSON.stringify({ backedUpAt: 1700000000000, prunedAt: 1700000001000 })
            : {
                meta: { payload: JSON.stringify({ backedUpAt: 1700000000000, prunedAt: 1700000001000, staff: sb.ensureMonth().staff }) },
                days: { "1": { payload: JSON.stringify(sb.createEmptyDay()), updatedAt: 100 } }
              }
        })
      })
    };
    const oldMkCloud = `${oldY - 1}-${String(oldM).padStart(2, "0")}`;
    sb.$eval(`{
      db[${JSON.stringify(oldMkCloud)}] = { staff: ensureMonth().staff, days: {} };
      fbDb = window.__bkDb; cloudUser = { uid: "u-mgr", email: "mgr@hni23.vn" }; cloudServerRole = "manager";
    }`);
    await sb.checkMonthBackedUpOnCloud(oldMkCloud);
    assert.equal(sb.isMonthBackedUp(oldMkCloud), true);
    assert.equal(sb.$eval(`db[${JSON.stringify(oldMkCloud)}].prunedAt`), 1700000001000);
    const dlDirectRes = await dl.run(() => sb.downloadMonthBackupDirect(oldMk));
    assert.equal(dlDirectRes.ok, true);
    assert.equal(dlDirectRes.fromCloud, true);
    sb.$eval(`monthBackupBannerTarget = ${JSON.stringify(oldMk)};`);
    await withTempUiStubs({ uiConfirm: async () => true }, async () => {
      await sb.confirmMonthAlreadyBackedUp();
    });
    assert.equal(sb.isMonthBackedUp(oldMk), true);

    // Staff blocked branches & resetCurrentMonth variants (none pw vs firebase reauth fail/pass)
    branchAlerts.length = 0;
    sb.$eval(`cloudServerRole = "staff"; cloudStaffPinnedSlot = 0;`);
    sb.downloadMonthBackup(oldMk);
    sb.pruneSingleOldMonthUI(oldMk);
    sb.pruneAllOldMonthsUI();
    sb.openImportJsonModal();
    sb.resetCurrentMonth();
    assert.equal(branchAlerts.length, 5);
    assert.ok(branchAlerts.every(a => a.includes("Nhân viên quầy")));

    // Cloud region resetCurrentMonth + firebase reauth fail x5 lockout -> pass
    sb.saveStaffAuthConfig(null);
    sb.$eval(`{
      cloudServerRole = "region";
      cloudStaffPinnedSlot = null;
      firebase = { auth: { EmailAuthProvider: { credential: (e, p) => ({ e, p }) } } };
      fbAuth = { currentUser: { email: "admin@hni23.vn", reauthenticateWithCredential: async (c) => { if (c.p !== "RightFb") throw new Error("bad"); } } };
    }`);
    sb.resetCurrentMonth();
    assert.ok(sb.document.getElementById("resetMonthPwModal").classList.contains("open"));
    for (let i = 0; i < 5; i++) {
      sb.document.getElementById("resetMonthPwInput").value = "bad";
      await sb.submitResetMonthPw();
    }
    assert.ok(sb.document.getElementById("resetMonthPwErr").textContent.includes("tạm khóa"));
    sb.resetPwFail("reset_month_pw");
    sb.document.getElementById("resetMonthPwInput").value = "RightFb";
    await sb.submitResetMonthPw(); // uiPrompt returns null -> cancelled cleanly
    await new Promise(r => setTimeout(r, 15));
    assert.equal(sb.document.getElementById("resetMonthPwModal").classList.contains("open"), false);
    assert.ok(sb.document.getElementById("hniToast").textContent.includes("Đã hủy"));

    // Non-cloud resetCurrentMonth with no staff pw -> uiAlert
    branchAlerts.length = 0;
    sb.$eval(`fbDb = null; fbAuth = null; cloudUser = null; cloudServerRole = null;`);
    sb.resetCurrentMonth();
    assert.ok(branchAlerts.some(a => a.includes("chưa đặt Mật khẩu Nhân sự")));
  });

  // 2. 01-staff-slip-print.js & 02-handover.js remaining branches
  const slipAlerts = [];
  await withTempUiStubs({ uiAlert: async (m) => slipAlerts.push(String(m)) }, async () => {
    sb.$eval(`{
      const d = ensureMonth().days[${td}];
      d.vals.erp[0] = 300000;
      d.staffDenoms[0] = [0, 1, 1, 0, 0, 0, 0, 0, 0];
      d.staffShifts = Array(9).fill("ca2");
      d.staffNotes[0] = "";
      d.shiftTimes = { ca1: "15:00", ca2: "22:00" };
      d.locked = true;
    }`);
    // Locked handover edits blocked
    sb.openHandoverModal(td);
    sb.setHandoverShiftMode("ca1");
    assert.equal(sb.document.getElementById("hoEmptyShiftWarn").style.display, "block");
    sb.setHandoverStaffShift(0, "ca1");
    sb.setAllHandoverStaffShift("ca1");
    assert.equal(sb.$eval(`ensureMonth().days[${td}].staffShifts[0]`), "ca2");
    sb.document.getElementById("hoTimeInput").value = "16:30";
    sb.onHandoverTimeInput();
    assert.equal(sb.$eval(`ensureMonth().days[${td}].shiftTimes.ca1`), "15:00");
    sb.document.getElementById("chkAutoFillManager").checked = false;
    sb.document.getElementById("chkIncludeEndShift").checked = false;
    sb.renderHandoverPreview();
    assert.equal(sb.buildHandoverRowsData(td).endShiftRow, null);
    const hoBefore = dl.downloads.length;
    await dl.run(() => sb.exportHandoverExcel());
    assert.equal(dl.downloads.length, hoBefore + 1);
    assert.ok(dl.downloads[dl.downloads.length - 1].download.endsWith(".xls"));
    sb.closeHandoverModal();

    // Staff slip privacy block, locked note, missing partial fields, Excel export & afterPrint
    sb.$eval(`cloudUser = { uid: "u-st", email: "nv@hni23.vn" }; cloudServerRole = "staff"; cloudStaffPinnedSlot = 0;`);
    sb.openStaffSlipModal(td, 1); // blocked: slot 0 cannot open slot 1
    assert.ok(slipAlerts.some(a => a.includes("của chính mình")));
    assert.equal(sb.document.getElementById("staffSlipModal").classList.contains("open"), false);
    sb.openStaffSlipModal(td, 0);
    assert.equal(sb.document.getElementById("ssNoteInp").readOnly, true);
    sb.document.getElementById("ssNoteInp").value = "Blocked locked note";
    sb.onStaffSlipNoteChange(); // locked early return
    assert.equal(sb.$eval(`ensureMonth().days[${td}].staffNotes[0]`), "");
    sb.$eval(`ensureMonth().days[${td}].locked = false;`);
    sb.document.getElementById("ssShiftSel").value = "";
    sb.onStaffSlipShiftChange();
    sb.document.getElementById("ssShiftSel").value = "ca2";
    sb.onStaffSlipShiftChange();
    assert.equal(sb.$eval(`ensureMonth().days[${td}].staffShifts[0]`), "ca2");
    assert.equal(sb.staffSlipMissingFields().length, 1); // only manager missing
    sb.document.getElementById("ssManagerSel").value = "Lê Ngọc Toán";
    sb.onStaffSlipManagerChange();
    sb.$eval(`ensureMonth().days[${td}].staffConfirms[0] = { ts: 5, time: "20:00" };`); // V26.5: phải chốt rồi mới xuất / in được phiếu
    const ssBefore = dl.downloads.length;
    await dl.run(() => sb.exportStaffSlipExcel());
    assert.equal(dl.downloads.length, ssBefore + 1);
    assert.ok(dl.downloads[dl.downloads.length - 1].download.startsWith("Phieu_Chot_Tien_"));
    let afterPrintRan = false;
    sb.setStaffSlipAfterPrint(() => { afterPrintRan = true; });
    sb.print = () => {};
    sb.printStaffSlipSheet();
    await new Promise(r => setTimeout(r, 1100));
    assert.equal(afterPrintRan, true);
    sb.closeStaffSlipModal();

    // 3. 09-mobile-print.js: non-http file:// URL fallback + desktop print error fallback
    const origHref = sb.location.href;
    const origUa = sb.navigator.userAgent;
    const origPrint = sb.print;
    const origSetTimeout = sb.setTimeout;
    try {
      sb.location.href = "file:///C:/hni23.html";
      sb.navigator.userAgent = "Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) Mobile";
      sb.navigator.standalone = true;
      assert.equal(sb.hniOpenInSystemBrowserUrl(sb.hniPrintEnv()), "");
      slipAlerts.length = 0;
      sb.hniShowMobilePrintHelp(sb.hniPrintEnv(), null);
      assert.ok(slipAlerts.some(a => a.includes("Hộp thoại in chưa mở được")));
      sb.print = () => { throw new Error("print_blocked"); };
      sb.navigator.standalone = false;
      sb.navigator.userAgent = "Mozilla/5.0 (Windows NT 10.0)";
      sb.document.body.classList.add("printing-handover");
      sb.setTimeout = (fn, ms, ...args) => origSetTimeout(fn, ms === 1800 ? 15 : ms, ...args);
      slipAlerts.length = 0;
      sb.hniRequestPrint();
      await new Promise(r => setTimeout(r, 50));
      assert.equal(sb.document.body.classList.contains("printing-handover"), false);
      assert.ok(slipAlerts.some(a => a.includes("Hộp thoại in chưa mở được")));
    } finally {
      sb.setTimeout = origSetTimeout;
      sb.location.href = origHref;
      sb.navigator.userAgent = origUa;
      sb.navigator.standalone = false;
      sb.print = origPrint;
    }
    sb.$eval(`cloudUser = null; cloudServerRole = null; cloudStaffPinnedSlot = null;`);
  });
});

test("M5-FINAL-BRANCH-PRINT: sync-merge remaining conflict/split/card branches & month-backup/slip/handover edge paths", async () => {
  const { ty, tm, td } = getVnToday(sb);
  resetSandboxDayEnv(sb, { year: ty, month: tm, day: td });

  // 1. pure/sync-merge.js: rSt >= lSt confirm tiebreaker, remoteSlotDecidedNewer on ckClaims/cardClaims/confirms, sharedReports/ckDvReport older remote
  const base = sb.createEmptyDay();
  base.staffConfirms[0] = { ts: 100, time: "10:00", who: "A", sig: "1" };
  base.ckClaims[0] = ["ck01ab"];
  base.cardClaims[0] = [{ id: "cd01", from: 1, ts: 10 }];
  base.splitBM = [1, 0, 0, 0, 0, 0, 0, 0, 0];
  base.splitDV = [0, 1, 0, 0, 0, 0, 0, 0, 0];
  base.slotMergedAt = { "0": 100 };

  const loc = JSON.parse(JSON.stringify(base));
  const rem = JSON.parse(JSON.stringify(base));
  loc.staffConfirms[0] = { ts: 200, time: "11:00", who: "A", sig: "2" };
  rem.staffConfirms[0] = { ts: 300, time: "12:00", who: "A", sig: "3", apTs: 400 };
  const tieRes = sb.mergeDayThreeWay(base, loc, rem, false, -1);
  assert.equal(tieRes.merged.staffConfirms[0].ts, 300);

  rem.slotMergedAt = { "0": 500 };
  loc.ckClaims[0] = ["ck02cd"];
  loc.cardClaims[0] = [{ id: "cd02", from: 1, ts: 20 }];
  const decidedRes = sb.mergeDayThreeWay(base, loc, rem, false, -1);
  assert.deepEqual(Array.from(decidedRes.merged.ckClaims[0]), ["ck02cd"]);

  // mergeSharedDaySliceThreeWay Manager mode preserving sameIdSet
  const shBase = { cardPool: [{ id: "cp1", key: "vnpay", owner: 0, amount: 10000 }], bccsCcqItems: [{ id: "q1", label: "Q1", amount: 55000, status: "pending", assignedStaffIdx: -1 }] };
  const shLoc = { cardPool: [{ id: "cp1", key: "vnpay", owner: 0, amount: 10000 }], bccsCcqItems: [{ id: "q1", label: "Q1", amount: 55000, status: "applied", assignedStaffIdx: 0 }] };
  const shOut = sb.mergeSharedDaySliceThreeWay(shBase, shLoc, shBase, false, null);
  assert.equal(shOut.merged.bccsCcqItems[0].assignedStaffIdx, 0);

  // 2. 04-month-backup-storage.js + 01-staff-slip-print + 02-handover remaining guards
  const finalAlerts = [];
  await withTempUiStubs({ uiAlert: async (m) => finalAlerts.push(String(m)), uiConfirm: async () => true }, async () => {
    sb.pruneSingleOldMonthUI(sb.getMonthKey()); // too_recent
    await new Promise(r => setTimeout(r, 25));
    assert.ok(sb.document.getElementById("hniToast").textContent.includes("chưa đủ 3 tháng"));
  });
  await withTempUiStubs({ uiAlert: async (m) => finalAlerts.push(String(m)), uiConfirm: async () => false }, async () => {
    sb.pruneAllOldMonthsUI();
    await new Promise(r => setTimeout(r, 20));
    sb.setAutoPruneOldMonthsEnabled(false);
    assert.equal(sb.isAutoPruneOldMonthsEnabled(), false);
    await sb.maybeAutoPruneOldMonthsOnBoot();
    sb.setAutoPruneOldMonthsEnabled(true);
    assert.equal(sb.isAutoPruneOldMonthsEnabled(), true);
    sb.openMonthBackupModal();
    assert.equal(sb.document.getElementById("monthBackupModal").classList.contains("open"), true);
    sb.closeMonthBackupModal();
    assert.equal(sb.document.getElementById("monthBackupModal").classList.contains("open"), false);

    sb.$eval(`{
      const d = ensureMonth().days[${td}];
      d.vals.erp[0] = 200000;
      d.staffDenoms[0] = [0, 1, 0, 0, 0, 0, 0, 0, 0];
      d.staffNotes[0] = "Old slip note";
      d.locked = false;
    }`);
    sb.openStaffSlipModal(td, 0);
    assert.equal(sb.printStaffSlipSheet(), false); // missing fields -> blocked
    assert.ok(finalAlerts.some(a => a.includes("chưa chọn")));
    sb.document.getElementById("ssNoteInp").value = "";
    sb.onStaffSlipNoteChange();
    assert.equal(sb.$eval(`ensureMonth().days[${td}].staffNotes[0]`), "");
    sb.closeStaffSlipModal();

    sb.openHandoverModal(td);
    sb.document.getElementById("hoTimeInput").value = "";
    sb.onHandoverTimeInput();
    assert.equal(sb.$eval(`ensureMonth().days[${td}].shiftTimes.ca2`), "22:00");
    sb.document.getElementById("hoManagerSelect").value = "Lê Ngọc Toán";
    sb.onHandoverManagerChange();
    assert.equal(sb.document.getElementById("hoManagerCustom").style.display, "none");
    assert.ok(sb.document.getElementById("handoverPrintSheet").innerHTML.includes("Lê Ngọc Toán"));
    sb.closeHandoverModal();
  });
});

test("M5-NEW-UI-ACTIONS-CHUNKS: ui-actions.js, chunk-loader.js, 03-depositors-mb-slip.js & 01-core-dialogs-state.js", async () => {
  const { ty, tm, td } = getVnToday(sb);
  resetSandboxDayEnv(sb, { year: ty, month: tm, day: td });

  // 1. core/ui-actions.js: parseActs modifiers/args/errors, lookupAction, DOM dispatch + async error alert
  const parsed = sb.parseActs("@self @enter @stop @prevent @reset focusEl('inp'); openModal(12, 'erp', true, false, null, undefined, [1, 'a'])");
  assert.equal(parsed.mods.has("self") && parsed.mods.has("enter") && parsed.mods.has("stop") && parsed.mods.has("prevent") && parsed.mods.has("reset"), true);
  assert.equal(parsed.calls.length, 2);
  assert.equal(parsed.calls[1].args[6].arr.length, 2);
  assert.throws(() => sb.parseActs("fn('unclosed)"), /thiếu dấu đóng chuỗi/);
  assert.throws(() => sb.parseActs("fn([1 2])"), /mảng sai/);
  assert.throws(() => sb.parseActs("fn(@bad)"), /đối số không hợp lệ/);
  assert.throws(() => sb.parseActs("@123 fn()"), /cờ sai/);
  assert.throws(() => sb.parseActs("123bad()"), /hành động sai/);
  assert.equal(typeof sb.lookupAction("clickEl"), "function");
  assert.equal(typeof sb.lookupAction("openToRoiTool"), "function");
  assert.equal(typeof sb.lookupAction("closeToRoiTool"), "function");

  const uiWrap = sb.document.createElement("div");
  uiWrap.id = "uiActBox";
  uiWrap.className = "modal-backdrop open";
  uiWrap.setAttribute("data-act-click", "@self closeEl('uiActBox')");
  const uiChild = sb.document.createElement("span");
  const uiInp = sb.document.createElement("input");
  uiInp.id = "uiActInp";
  uiInp.value = "giu_nguyen";
  uiInp.setAttribute("data-act-keydown", "@enter @prevent @reset closeEl('uiActBox')");
  const uiBtn = sb.document.createElement("button");
  uiBtn.setAttribute("data-act-click", "@stop focusEl('uiActInp')");
  uiWrap.appendChild(uiChild);
  uiWrap.appendChild(uiInp);
  uiWrap.appendChild(uiBtn);
  sb.document.body.appendChild(uiWrap);

  const fireUiAct = (target, type, init = {}) => {
    const path = [];
    let cur = target;
    while (cur) { path.push(cur); cur = cur.parentNode; }
    path.push(sb.document, sb.window);
    const ev = new sb.KeyboardEvent(type, { target, ...init, composedPath: () => path });
    sb.dispatchEvent(ev); // window capture binds data-act-* handlers
    target.dispatchEvent(ev);
    return ev;
  };

  // @self ignores child click, handles self click
  fireUiAct(uiChild, "click");
  assert.equal(uiWrap.classList.contains("open"), true);
  fireUiAct(uiWrap, "click");
  assert.equal(uiWrap.classList.contains("open"), false);

  // @stop + focusEl
  const stopEv = fireUiAct(uiBtn, "click");
  assert.equal(stopEv.propagationStopped, true);
  assert.equal(sb.document.activeElement, uiInp);

  // @enter ignores non-Enter, runs Enter + @prevent + @reset
  uiWrap.classList.add("open");
  fireUiAct(uiInp, "keydown", { key: "a" });
  assert.equal(uiWrap.classList.contains("open"), true);
  const entEv = fireUiAct(uiInp, "keydown", { key: "Enter" });
  assert.equal(entEv.defaultPrevented, true);
  assert.equal(uiWrap.classList.contains("open"), false);
  assert.equal(uiInp.value, "");

  // Unknown action error path -> uiAlert
  const actAlerts = [];
  await withTempUiStubs({ uiAlert: async (m) => actAlerts.push(String(m)) }, async () => {
    const badBtn = sb.document.createElement("button");
    badBtn.setAttribute("data-act-click", "callMissingChunkAction()");
    uiWrap.appendChild(badBtn);
    assert.throws(() => fireUiAct(badBtn, "click"), /không tồn tại/);
    const asyncBadBtn = sb.document.createElement("button");
    asyncBadBtn.setAttribute("data-act-click", "processUploadedReport(); closeEl('uiActBox')");
    uiWrap.appendChild(asyncBadBtn);
    const origGetById = sb.document.getElementById;
    sb.document.getElementById = (id) => (id === "reportPasteArea" ? null : origGetById(id));
    try {
      fireUiAct(asyncBadBtn, "click");
      await new Promise(r => setTimeout(r, 25));
      assert.ok(actAlerts.some(a => a.includes("Không mở được tính năng")));
    } finally {
      sb.document.getElementById = origGetById;
    }
    sb.document.getElementById("reportPasteArea").value = "";
    uiWrap.classList.add("open");
    fireUiAct(asyncBadBtn, "click");
    await new Promise(r => setTimeout(r, 25));
    assert.equal(uiWrap.classList.contains("open"), false);
  });
  uiWrap.remove();

  // 2. core/chunk-loader.js: runtime resolver, state sync, embedded gzip+b64 script load, missing fn/modal fallback
  assert.throws(() => sb.resolveChunkModule("x"), /chưa sẵn sàng/);
  sb.registerChunkRuntime((spec) => ({ spec }));
  assert.equal(sb.resolveChunkModule("modA").spec, "modA");
  let syncCalls = 0;
  sb.onChunkStateSync(() => { syncCalls++; });
  sb.onChunkStateSync(() => { throw new Error("ignore"); });
  sb.notifyChunkStateSync();
  assert.equal(syncCalls, 1);
  await assert.rejects(() => sb.callChunkFn("export", "nonExistentExportFn"), /Không tìm thấy hàm/);
  const lazyRes = sb.lazyAction("export", "getSelectedHandoverManager")();
  assert.ok(typeof lazyRes === "string");
  sb.document.getElementById("pwModal").classList.add("open");
  sb.closeChunkModal("missing_chunk_x", "nope", "pwModal");
  assert.equal(sb.document.getElementById("pwModal").classList.contains("open"), false);

  // file:// embedded gzip+base64 chunk loading
  const zlib = require("node:zlib");
  const fakeScriptSrc = `registerChunkExports("fake_m5_chunk", { ping: (v) => "pong:" + v });`;
  const gzB64 = zlib.gzipSync(Buffer.from(fakeScriptSrc, "utf8")).toString("base64");
  const embTag = sb.document.createElement("script");
  embTag.id = "hni23-chunk-fake_m5_chunk";
  embTag.textContent = gzB64;
  sb.document.body.appendChild(embTag);
  const origProto = sb.location.protocol;
  const origHeadAppend = sb.document.head.appendChild.bind(sb.document.head);
  sb.location.protocol = "file:";
  sb.document.head.appendChild = (node) => {
    const out = origHeadAppend(node);
    if (node && node.tagName === "SCRIPT" && node.dataset && node.dataset.dynamicChunk === "1") {
      Promise.resolve().then(async () => {
        const blob = sb.__objectUrls.get(node.src);
        if (blob) {
          const jsTxt = await blob.text();
          vm.runInContext(jsTxt, sb);
          if (typeof node.onload === "function") node.onload();
        } else if (typeof node.onerror === "function") {
          node.onerror();
        }
      });
    }
    return out;
  };
  try {
    const pong = await sb.callChunkFn("fake_m5_chunk", "ping", "ok");
    assert.equal(pong, "pong:ok");
    assert.equal(sb.isChunkLoaded("fake_m5_chunk"), true);
    await assert.rejects(() => sb.ensureChunkLoaded("missing_embedded_chunk"), /Không nạp được/);
  } finally {
    sb.document.head.appendChild = origHeadAppend;
    sb.location.protocol = origProto;
    embTag.remove();
  }

  // 3. core/03-depositors-mb-slip.js: depositor CRUD + validation + MB slip render + section collapse
  const depAlerts = [];
  await withTempUiStubs({ uiAlert: async (m) => depAlerts.push(String(m)), uiConfirm: async () => true }, async () => {
    sb.openDepositorManagerModal(true);
    assert.equal(sb.document.getElementById("depositorManagerModal").classList.contains("open"), true);
    sb.resetDepositorForm();
    sb.document.getElementById("depInpName").value = "";
    await sb.saveCustomDepositorFromForm();
    assert.ok(depAlerts.some(a => a.includes("Họ và tên")));
    sb.document.getElementById("depInpName").value = "Nguyễn Văn Tùy";
    sb.document.getElementById("depInpIdNo").value = "";
    await sb.saveCustomDepositorFromForm();
    assert.ok(depAlerts.some(a => a.includes("CCCD")));
    sb.document.getElementById("depInpIdNo").value = "001099012345";
    sb.document.getElementById("depInpDate").value = "";
    await sb.saveCustomDepositorFromForm();
    assert.ok(depAlerts.some(a => a.includes("Ngày cấp")));
    sb.document.getElementById("depInpDate").value = "15/08/2024";
    sb.document.getElementById("depInpPhone").value = "0981112223";
    await sb.saveCustomDepositorFromForm();

    const customList = sb.getCustomDepositors();
    assert.equal(customList.length, 1);
    const customId = customList[0].id;
    assert.equal(sb.$eval(`ensureMonth().depositorKey`), customId);

    const bmHtml = sb.renderMbSlipPrintPage({ kind: "bm", dateStr: "15/12/2026", splitArr: [1, 2, 0, 0, 0, 0, 0, 0, 0] });
    const dvHtml = sb.renderMbSlipPrintPage({ kind: "dv", dateStr: "15/12/2026", splitArr: [0, 0, 1, 0, 0, 0, 0, 0, 0] });
    assert.ok(bmHtml.includes("VACXNKVT2HNI23") && bmHtml.includes("NGUYỄN VĂN TÙY"));
    assert.ok(dvHtml.includes("8151185191557") && dvHtml.includes("100,000"));

    await sb.deleteCustomDepositor(customId);
    assert.equal(sb.getCustomDepositors().length, 0);
    assert.equal(sb.$eval(`ensureMonth().depositorKey`), "toan");
    sb.closeDepositorManagerModal();
  });

  // Section collapse toggle + click listener
  const sec2Card = sb.document.createElement("div");
  sec2Card.id = "sec2-card";
  const sec2Title = sb.document.createElement("div");
  sec2Title.className = "card-title";
  sec2Title.innerHTML = `<span>Bảng II</span>${sb.secCollapseBtnHtml("sec2")}`;
  sec2Card.appendChild(sec2Title);
  sb.document.body.appendChild(sec2Card);
  const wasCol = sb.isSecCollapsed("sec2");
  sb.toggleSecCollapse("sec2");
  assert.equal(sb.isSecCollapsed("sec2"), !wasCol);
  assert.equal(sec2Card.classList.contains("is-collapsed"), !wasCol);
  sb.document.dispatchEvent(new sb.Event("click", { target: sec2Title.querySelector("span") }));
  assert.equal(sb.isSecCollapsed("sec2"), wasCol);
  sec2Card.remove();

  // 4. core/01-core-dialogs-state.js: safeStorageSet quota fallback, scrubCompactDbForStaffStorage, clientErrors, IDB hydrate/persist
  sb.localStorage.setItem("hni23_cloud_conflict_backups_v1", JSON.stringify([1, 2, 3, 4, 5, 6]));
  const origSetItem = sb.localStorage.setItem.bind(sb.localStorage);
  let throwOnce = true;
  sb.localStorage.setItem = (k, v) => {
    if (throwOnce && k === "hni23_test_quota") {
      throwOnce = false;
      throw new Error("QuotaExceededError");
    }
    return origSetItem(k, v);
  };
  try {
    assert.equal(sb.safeStorageSet("hni23_test_quota", "val"), true);
    assert.equal(JSON.parse(sb.localStorage.getItem("hni23_cloud_conflict_backups_v1")).length, 3);
  } finally {
    sb.localStorage.setItem = origSetItem;
    sb.localStorage.removeItem("hni23_test_quota");
    sb.localStorage.removeItem("hni23_cloud_conflict_backups_v1");
  }

  const scrubbed = sb.scrubCompactDbForStaffStorage({
    [sb.getMonthKey()]: {
      prevERP: 50000, prevDV: 10000,
      staff: [{ name: "P", erpCode: "700101", erpHashes: [] }],
      days: { "1": { note: "Mat", mgrReceipt: { ts: 1 }, hd098: { rows: [] }, dayStaffOverrides: { "0": { erpCode: "700999", erpHashes: [] } } } }
    }
  });
  const sm = scrubbed[sb.getMonthKey()];
  assert.equal(sm.prevERP, 0);
  assert.equal(sm.staff[0].erpCode, "");
  assert.equal(sm.staff[0].erpHashes.length, 1);
  assert.equal(sm.days["1"].note, "");
  assert.equal(sm.days["1"].mgrReceipt, null);
  assert.equal(sm.days["1"].hd098, null);
  assert.equal(sm.days["1"].dayStaffOverrides["0"].erpCode, "");

  // clientErrorListeners
  sb.installClientErrorListeners();
  assert.equal(sb.recordClientError("ResizeObserver loop limit exceeded", "w"), false);
  sb.dispatchEvent(new sb.Event("error", { target: sb.window, message: "M5_ERR_UNIT", filename: "https://ex/app.js", lineno: 9, colno: 2, error: new Error("M5_ERR_UNIT") }));
  sb.dispatchEvent(new sb.Event("unhandledrejection", { reason: "Failed to fetch" })); // ignored network error
  sb.dispatchEvent(new sb.Event("unhandledrejection", { reason: new Error("M5_PROMISE_BOOM") }));
  const errSaved = JSON.parse(sb.localStorage.getItem("hni23_client_errors_v1") || "[]");
  assert.ok(errSaved.some(e => e.msg === "M5_ERR_UNIT"));
  assert.ok(errSaved.some(e => e.msg === "M5_PROMISE_BOOM"));

  // Mock IndexedDB hydration & large stub persist
  const idbStore = new Map();
  const makeReq = () => ({ onsuccess: null, onerror: null, onupgradeneeded: null, result: null });
  sb.indexedDB = {
    open() {
      const req = makeReq();
      const dbConn = {
        objectStoreNames: { contains: () => true },
        createObjectStore() {},
        transaction() {
          const tx = {
            oncomplete: null, onerror: null, onabort: null,
            objectStore() {
              return {
                get(k) {
                  const r = makeReq();
                  Promise.resolve().then(() => { r.result = idbStore.get(k); if (r.onsuccess) r.onsuccess(); });
                  return r;
                },
                put(v, k) {
                  idbStore.set(k, v);
                  Promise.resolve().then(() => { if (tx.oncomplete) tx.oncomplete(); });
                },
                delete(k) {
                  idbStore.delete(k);
                  Promise.resolve().then(() => { if (tx.oncomplete) tx.oncomplete(); });
                },
                clear() {
                  idbStore.clear();
                  Promise.resolve().then(() => { if (tx.oncomplete) tx.oncomplete(); });
                }
              };
            }
          };
          return tx;
        }
      };
      req.result = dbConn;
      Promise.resolve().then(() => {
        if (req.onupgradeneeded) req.onupgradeneeded();
        if (req.onsuccess) req.onsuccess();
      });
      return req;
    }
  };
  try {
    sb.$eval(`_hniIdbAvailable = true; _hniIdbConnPromise = null; _hniIdbReady = false;`);
    sb.ensureMonth().days[1].vals.erp[0] = 321000;
    sb.persistDbToLocalStorage();
    await sb.flushPendingIdbWrites();
    const idbKey = `db::HNI23`;
    assert.equal(idbStore.get(idbKey)?.db?.[sb.getMonthKey()]?.days?.[1]?.vals?.erp?.[0], 321000);
    // Test hydrate from IDB when LS is stubbed
    sb.localStorage.setItem("hni23_chot_tien_v1", JSON.stringify({ __idbPrimary: true }));
    sb.$eval(`db = {};`);
    const hydRes = await sb.hydrateDbFromIndexedDB();
    assert.equal(hydRes.hydrated, true);
    assert.equal(sb.$eval(`ensureMonth().days[1].vals.erp[0]`), 321000);
  } finally {
    delete sb.indexedDB;
    sb.$eval(`_hniIdbAvailable = false; _hniIdbConnPromise = null; _hniIdbReady = false;`);
  }
});

test("M5-NEW-PWA-INPUT-DROP: 08-pwa-boot, 09-input-key-handlers & 10-file-drop-handlers", async () => {
  const sb2 = createM5Sandbox();
  try {
    const { ty, tm, td } = getVnToday(sb2);
    resetSandboxDayEnv(sb2, { year: ty, month: tm, day: td });
    sb2.installSmartZeroInputHandlers();
    sb2.installNumberKeyHandlers();
    const appEl = sb2.document.getElementById("app");
    sb2.installFocusAndEnterKeyHandlers(appEl);
    sb2.installReportFileDropHandlers(appEl);
    sb2.installJsonCloudGateDropHandlers();

    // 1. 08-pwa-boot.js: bundle build, writeWebAppBundleToFolder partial fail, install prompt, online/offline, BroadcastChannel lock
    const bundleFiles = sb2.buildWebAppBundleFiles(
      "<!doctype html><html><head><title>Test</title></head><body>ok</body></html>",
      "AAAA", null, "body{}", "window.h2c=1;",
      [{ name: "chunk-export.js", data: "export {};" }]
    );
    const names = bundleFiles.map(f => f.name);
    assert.ok(names.includes("index.html") && names.includes("sw.js") && names.includes("manifest.webmanifest") && names.includes("chunk-export.js"));
    assert.ok(bundleFiles.find(f => f.name === "index.html").data.includes('rel="manifest"'));
    assert.ok(bundleFiles.find(f => f.name === "toroi.b64").data.includes("window.__HNI_TOROI_B64"));

    const writtenMap = new Map();
    const fakeBundleDir = {
      async getFileHandle(name) {
        return {
          async createWritable() {
            if (name === "sw.js") throw new Error("write_denied");
            let buf = "";
            return { async write(d) { buf = d; }, async close() { writtenMap.set(name, buf); } };
          }
        };
      }
    };
    const wRes = await sb2.writeWebAppBundleToFolder(fakeBundleDir, bundleFiles);
    assert.deepEqual(Array.from(wRes.map(f => f.name)), ["sw.js"]);
    assert.ok(writtenMap.size >= 7);

    // installHniApp prompt & platform fallback instructions
    const pwaAlerts = [];
    const origUiAlert = sb2.uiAlert;
    const origShowToast = sb2.showQuickToast;
    sb2.uiAlert = async (m) => pwaAlerts.push(String(m));
    try {
      sb2.initHniInstallApp();
      let promptCalled = false;
      const bipEv = new sb2.Event("beforeinstallprompt", {
        prompt: async () => { promptCalled = true; },
        userChoice: Promise.resolve({ outcome: "accepted" })
      });
      sb2.dispatchEvent(bipEv);
      await sb2.installHniApp();
      assert.equal(promptCalled, true);
      sb2.dispatchEvent(new sb2.Event("appinstalled"));
      assert.equal(sb2.$eval(`hniDeferredInstallPrompt`), null);

      const origUa = sb2.navigator.userAgent;
      sb2.navigator.userAgent = "Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X)";
      await sb2.installHniApp();
      assert.ok(pwaAlerts.some(a => a.includes("SAFARI")));
      sb2.navigator.userAgent = "Mozilla/5.0 (Linux; Android 14)";
      await sb2.installHniApp();
      assert.ok(pwaAlerts.some(a => a.includes("CHROME")));
      sb2.navigator.userAgent = "Mozilla/5.0 (Windows NT 10.0)";
      await sb2.installHniApp();
      assert.ok(pwaAlerts.some(a => a.includes("máy tính")));
      sb2.navigator.userAgent = origUa;
    } finally {
      sb2.uiAlert = origUiAlert;
      sb2.showQuickToast = origShowToast;
    }

    // Online/offline listeners + BroadcastChannel single writer tab guard
    sb2.saveCloudCfgToStorage({ apiKey: "AIzaSyValid123", databaseURL: "https://hni23.firebaseio.com", storeId: "HNI23" });
    sb2.$eval(`cloudUser = { uid: "u1", email: "ql@hni23.vn" }; cloudConnected = true;`);
    sb2.installOnlineListener();
    sb2.installOfflineListener();
    sb2.navigator.onLine = false;
    sb2.dispatchEvent(new sb2.Event("offline"));
    assert.ok(sb2.document.getElementById("btnCloudSync").classList.contains("cloud-st-off"));
    sb2.navigator.onLine = true;
    sb2.dispatchEvent(new sb2.Event("online"));
    assert.ok(sb2.document.getElementById("btnCloudSync").classList.contains("cloud-st-ok"));
    sb2.$eval(`cloudUser = null; cloudConnected = false;`);
    sb2.saveCloudCfgToStorage(null);

    let bcInstance = null;
    sb2.BroadcastChannel = class MockBC {
      constructor(ch) { this.ch = ch; this.onmessage = null; bcInstance = this; }
      postMessage() {}
      close() {}
    };
    sb2.installSingleWriterTabGuard();
    assert.ok(bcInstance);
    bcInstance.onmessage({ data: { type: "claim", id: "another-tab-id" } });
    assert.equal(sb2.$eval(`otherTabActive`), true);
    assert.equal(sb2.document.getElementById("otherTabOverlay").style.display, "flex");
    sb2.$eval(`otherTabActive = false;`);
    sb2.document.getElementById("otherTabOverlay").style.display = "none";
    delete sb2.BroadcastChannel;

    // 2. 09-input-key-handlers.js: smart zero, calc formula + Escape, qty filter, ArrowDown/Enter cross-card, wheel, drag protection
    appEl.innerHTML = `
      <div id="sec1-table">
        <input id="calcCell" type="text" data-calc="1" data-fid="v-0" data-raw="0" value="0" />
        <input id="numCell" type="number" min="0" value="0" />
      </div>
      <div class="staff-denom-card">
        <table><tbody>
          <tr><td><input id="q1" type="text" data-qty="1" data-fid="sd-1-0-0" value="0" /></td></tr>
          <tr><td><input id="q2" type="text" data-qty="1" data-fid="sd-1-0-1" value="0" /></td></tr>
        </tbody></table>
      </div>
      <div class="staff-denom-card">
        <table><tbody>
          <tr><td><input id="q3" type="text" data-qty="1" data-fid="sd-1-1-0" value="0" /></td></tr>
        </tbody></table>
      </div>`;
    const calcCell = sb2.document.getElementById("calcCell");
    const numCell = sb2.document.getElementById("numCell");
    const q1 = sb2.document.getElementById("q1");
    const q2 = sb2.document.getElementById("q2");
    const q3 = sb2.document.getElementById("q3");

    // Smart zero focusin clears 0, focusout formats
    calcCell.select = () => {};
    calcCell.setSelectionRange = () => {};
    sb2.document.dispatchEvent(new sb2.Event("mousedown", { target: calcCell }));
    sb2.document.dispatchEvent(new sb2.Event("focusin", { target: calcCell }));
    assert.equal(calcCell.value, "");
    calcCell.value = "75000";
    sb2.document.dispatchEvent(new sb2.Event("focusout", { target: calcCell }));
    assert.equal(calcCell.value, "75.000");

    // Non-zero calc focusin + '+' append + Escape restore
    calcCell.dataset.raw = "75000";
    calcCell.value = "75000";
    calcCell.selectionStart = 0;
    calcCell.selectionEnd = 5;
    sb2.document.dispatchEvent(new sb2.Event("focusin", { target: calcCell }));
    const plusEv = new sb2.KeyboardEvent("keydown", { target: calcCell, key: "+" });
    sb2.document.dispatchEvent(plusEv);
    assert.equal(calcCell.value, "75000+");
    const escEv = new sb2.KeyboardEvent("keydown", { target: calcCell, key: "Escape" });
    sb2.document.dispatchEvent(escEv);
    assert.equal(calcCell.value, "75000");

    // Leading zero cleanup & wheel blur on number input
    numCell.value = "05";
    sb2.document.dispatchEvent(new sb2.Event("input", { target: numCell }));
    assert.equal(numCell.value, "5");
    numCell.focus();
    assert.equal(sb2.document.activeElement, numCell);
    sb2.document.dispatchEvent(new sb2.Event("wheel"));
    assert.equal(sb2.document.activeElement, null);

    // Qty non-digit block + ArrowDown row jump + Enter cross-card jump
    const badQtyEv = new sb2.KeyboardEvent("keydown", { target: q1, key: "a" });
    sb2.document.dispatchEvent(badQtyEv);
    assert.equal(badQtyEv.defaultPrevented, true);

    q1.focus();
    appEl.dispatchEvent(new sb2.KeyboardEvent("keydown", { target: q1, key: "ArrowDown" }));
    assert.equal(sb2.document.activeElement, q2);
    appEl.dispatchEvent(new sb2.KeyboardEvent("keydown", { target: q2, key: "Enter" }));
    assert.equal(sb2.document.activeElement, q3);

    // Drag protection on #sec1-table
    const dragEv = new sb2.Event("dragstart", { target: calcCell });
    sb2.document.dispatchEvent(dragEv);
    assert.equal(dragEv.defaultPrevented, true);
    const dropTxtEv = new sb2.Event("drop", { target: calcCell, dataTransfer: { types: ["text/plain"] } });
    sb2.document.dispatchEvent(dropTxtEv);
    assert.equal(dropTxtEv.defaultPrevented, true);

    // 3. 10-file-drop-handlers.js: hasDraggedFiles guards + dayUploadBar/upload-drop-btn/modals/gate drop flows
    const dtFiles = { types: ["Files"], files: [new sb2.File(["{}"], "rep.txt")], dropEffect: "" };
    assert.equal(sb2.hasDraggedFiles({ dataTransfer: dtFiles }, false), true);
    sb2.document.body.classList.add("app-locked");
    assert.equal(sb2.hasDraggedFiles({ dataTransfer: dtFiles }, true), false);
    sb2.document.body.classList.remove("app-locked");
    sb2.document.body.classList.add("cloud-gate-locked");
    assert.equal(sb2.hasDraggedFiles({ dataTransfer: dtFiles }, false), false);
    assert.equal(sb2.hasDraggedFiles({ dataTransfer: dtFiles }, true), true);
    sb2.document.body.classList.remove("cloud-gate-locked");

    appEl.innerHTML = `<div id="dayUploadBar" data-smart-day="${td}"><button type="button" class="upload-drop-btn" data-upload-day="${td}" data-upload-type="erp">ERP</button></div>`;
    const bar = sb2.document.getElementById("dayUploadBar");
    const upBtn = appEl.querySelector(".upload-drop-btn");
    sb2.$eval(`ensureMonth().days[${td}].locked = true;`);
    const barOver = new sb2.Event("dragover", { target: bar, dataTransfer: { ...dtFiles } });
    appEl.dispatchEvent(barOver);
    assert.equal(barOver.dataTransfer.dropEffect, "none");

    sb2.$eval(`ensureMonth().days[${td}].locked = false;`);
    let multiCalled = 0;
    let repCalled = 0;
    sb2.registerChunkExports("reports", {
      processSmartMultiFiles: async () => { multiCalled++; },
      openUploadModal: async () => { repCalled++; },
      processReportFileObject: async () => { repCalled++; }
    });
    appEl.dispatchEvent(new sb2.Event("dragover", { target: bar, dataTransfer: { ...dtFiles } }));
    assert.equal(bar.classList.contains("bar-dragover"), true);
    appEl.dispatchEvent(new sb2.Event("drop", { target: bar, dataTransfer: dtFiles }));
    await new Promise(r => setTimeout(r, 20));
    assert.equal(multiCalled, 1);

    appEl.dispatchEvent(new sb2.Event("dragover", { target: upBtn, dataTransfer: { ...dtFiles } }));
    assert.equal(upBtn.classList.contains("btn-dragover"), true);
    appEl.dispatchEvent(new sb2.Event("drop", { target: upBtn, dataTransfer: dtFiles }));
    await new Promise(r => setTimeout(r, 20));
    assert.equal(repCalled, 2);
  } finally {
    sb2.__clearTimers();
  }
});

test("M5-NEW-EXCEL-HD098-ACTAS: 03b-export-actions, 02-hd098-invoice, 07-act-as-staff, erp-hash & sync-conflicts", async () => {
  const { ty, tm, td } = getVnToday(sb);
  resetSandboxDayEnv(sb, { year: ty, month: tm, day: td });
  const dl = makeFakeBlobUrlDownloader();
  const alerts = [];

  await withTempUiStubs({ uiAlert: async (m) => alerts.push(String(m)), uiConfirm: async () => true }, async () => {
    // 1. pure/erp-hash.js & pure/sync-conflicts.js
    sb.setErpHashStoreIdProvider(() => "TEST_STORE");
    const hA = sb.computeErpTokenHash("700101");
    assert.match(hA, /^eh1:[0-9a-f]{32}$/);
    const hashes = sb.buildStaffErpHashes("700101, 700102");
    assert.equal(hashes.length, 2);
    assert.equal(sb.doesStaffMatchErpToken({ erpCode: "", erpHashes: hashes }, "700102"), true);
    assert.equal(sb.doesStaffMatchErpToken({ erpCode: "", erpHashes: hashes }, "999999"), false);
    sb.setErpHashStoreIdProvider(null);

    const dBase = sb.createEmptyDay();
    const dLoc = sb.createEmptyDay();
    const dRem = sb.createEmptyDay();
    assert.equal(sb.writeDayCell(dLoc, { t: "v", k: "erp", s: 0 }, 150000), true);
    assert.equal(sb.writeDayCell(dLoc, { t: "d", s: 0, i: 0 }, 2), true);
    assert.equal(sb.writeDayCell(dRem, { t: "v", k: "erp", s: 0 }, 200000), true);
    assert.equal(sb.writeDayCell(dLoc, { t: "lock" }, 1), false);
    const diffs = sb.diffDayCells(dBase, dLoc, [0]);
    assert.equal(diffs.length, 2);
    const confs = sb.findDayCellConflicts(dBase, dLoc, dRem, [0]);
    assert.equal(confs.length, 1);
    assert.ok(sb.describeDayCell(confs[0], ["Phương"]).includes("Phương"));
    assert.equal(sb.formatDayCellValue({ t: "d", s: 0, i: 0 }, 3), "3 tờ");
    assert.equal(sb.formatDayCellValue({ t: "lock" }, 1), "Đã khóa");
    const packed = sb.packDayCells(confs);
    const unpacked = sb.unpackDayCells(packed);
    assert.equal(sb.sameDayCell(unpacked[0], confs[0]), true);

    // 2. 03b-export-excel-json-actions.js: exportExcelOfflineVerified + dir fallback + exportJSON Ctrl+S
    sb.$eval(`{
      const d = ensureMonth().days[1];
      d.vals.erp[0] = 500000;
      d.vals.vnpay[0] = 100000;
      d.vals.ck_dv[0] = 50000;
      d.ckDvReport = { total: 80000, items: [] };
      d.staffDenoms[0] = [1, 0, 0, 0, 0, 0, 0, 0, 0];
      d.staffNotes[0] = "Ghi chu NV";
      d.note = "Ghi chu ngay";
      d.cardItems = [{ id: "cx1", key: "vnpay", staffIdx: 1, amount: 50000, detail: "KH" }];
      d.cardClaims[0] = [{ id: "cx1", from: 1, ts: 1 }];
      syncedDirHandle = {
        async getFileHandle() { throw new Error("dir_fail"); }
      };
    }`);
    await dl.run(async () => {
      sb.exportExcelOfflineVerified();
      await new Promise(r => setTimeout(r, 20));
    });
    const xlsDl = dl.downloads[dl.downloads.length - 1];
    assert.ok(xlsDl && xlsDl.download.endsWith(".xls"));
    const xlsXml = await xlsDl.blob.text();
    assert.ok(xlsXml.includes("KIEM_TRA_NHANH") && xlsXml.includes("ĐỐI SOÁT CK DV") && xlsXml.includes("CHIA MỆNH GIÁ NỘP MB"));
    sb.$eval(`syncedDirHandle = null;`);

    await dl.run(() => sb.exportJSON(true));
    assert.ok(sb.document.getElementById("hniToast").textContent.includes("Ctrl + S"));

    // 3. 02-hd098-invoice.js: ZIP/CRC32/XLSX blob + processHd098File + locked preview + download
    const hdDate = `${String(td).padStart(2, "0")}/${sb.getMonthKey().slice(5)}/${sb.getMonthKey().slice(0, 4)}`;
    const bccsTsv = [
      `Từ ngày\t${hdDate}\tĐến ngày\t${hdDate}`,
      "STT\tMã hàng\tMặt hàng\tSố lượng\tTiền có VAT",
      "CTV/ĐL làm dịch vụ\t\t\t\t220000",
      "Hòa mạng mới\t\t\t\t220000",
      "1\tSIM4G\tGói SIM 4G\t2\t220000"
    ].join("\n");
    sb.openHd098Modal(td);
    await sb.processHd098File(new sb.File(["{}"], "bad.json"));
    assert.ok(sb.document.getElementById("hd098Log").textContent.includes("file sao lưu"));
    await sb.processHd098File(new sb.File([bccsTsv], "bccs.txt"));
    assert.equal(sb.document.getElementById("btnHd098Download").disabled, false);
    assert.ok(sb.document.getElementById("hd098Preview").innerHTML.includes("Gói SIM 4G"));
    assert.equal(sb.$eval(`ensureMonth().days[${td}].hd098.rows.length`) >= 1, true);
    await dl.run(() => sb.downloadHd098Excel());
    const xlsxDl = dl.downloads[dl.downloads.length - 1];
    assert.ok(xlsxDl.download.startsWith("LAP_HD_098_"));
    const zipBytes = new Uint8Array(await xlsxDl.blob.arrayBuffer());
    assert.equal(zipBytes[0], 0x50); // 'P'
    assert.equal(zipBytes[1], 0x4b); // 'K'
    await dl.run(() => sb.downloadHd098ForDay(td));
    sb.hd098DragOver({ dataTransfer: { types: ["Files"], dropEffect: "" }, preventDefault() {}, stopPropagation() {} });
    assert.equal(sb.document.getElementById("hd098DropZone").classList.contains("is-dragover"), true);
    sb.hd098DragLeave({ relatedTarget: null });
    assert.equal(sb.document.getElementById("hd098DropZone").classList.contains("is-dragover"), false);
    sb.closeHd098Modal();

    // 4. 07-act-as-staff.js: Act-as-staff + Manager Staff Preview Sandbox isolation + ReportRowsLock + DayLog
    sb.openActAsStaffPicker();
    assert.equal(sb.document.getElementById("actAsStaffModal").classList.contains("open"), true);
    sb.enterActAsStaff(0);
    assert.equal(sb.isManagerActingAsStaff(), true);
    assert.equal(sb.document.getElementById("actAsStaffBanner").style.display, "flex");
    assert.ok(sb.$eval(`ensureMonth().days[${td}].dayLog`).some(l => l.msg.includes("làm việc thay")));
    sb.exitActAsStaff();
    assert.equal(sb.isManagerActingAsStaff(), false);

    sb.$eval(`ensureMonth().days[${td}].vals.erp[0] = 500000;`);
    sb.toggleManagerStaffPreview(true);
    assert.equal(sb.$eval(`managerPreviewStaffMode`), true);
    sb.$eval(`ensureMonth().days[${td}].vals.erp[0] = 999999;`);
    sb.resetManagerStaffPreviewSandbox();
    assert.equal(sb.$eval(`ensureMonth().days[${td}].vals.erp[0]`), 500000);
    sb.$eval(`ensureMonth().days[${td}].vals.erp[0] = 888888;`);
    sb.toggleManagerStaffPreview(false);
    assert.equal(sb.$eval(`managerPreviewStaffMode`), false);
    assert.equal(sb.$eval(`ensureMonth().days[${td}].vals.erp[0]`), 500000, "Real DB restored on sandbox exit");

    const wasRepLocked = sb.isEffectiveReportRowsLocked();
    sb.toggleReportRowsLock(td);
    assert.equal(sb.isEffectiveReportRowsLocked(), !wasRepLocked);
    sb.toggleReportRowsLock(td);
    assert.equal(sb.isEffectiveReportRowsLocked(), wasRepLocked);

    sb.openDayLogModal(td);
    assert.equal(sb.document.getElementById("dayLogModal").classList.contains("open"), true);
    sb.closeDayLogModal();
    sb.$eval(`cloudUser = { uid: "u_mgr", email: "ql@hni23.vn" };`);
    sb.fillCurrentEmailAsManager();
    assert.ok(sb.document.getElementById("cloudManagerEmailsInput").value.includes("ql@hni23.vn"));
    sb.$eval(`cloudUser = null;`);
  });
});

test("Audit Remediation: pruneOldMonthData xóa days/<dk> rỗng trên RTDB & file:// bundle export giữ toroi/fonts và cảnh báo thiếu file", async () => {
  const sb2 = createM5Sandbox();
  try {
    const { ty, tm, td } = getVnToday(sb2);
    resetSandboxDayEnv(sb2, { year: ty, month: tm, day: td });

    // 1. pruneOldMonthData xóa ngày chỉ có dữ liệu thô (hd098 / sharedReports) khỏi RTDB days/<dk> & cloudLastSyncedMap
    let oldY = ty, oldM = tm - 4;
    if (oldM <= 0) { oldM += 12; oldY -= 1; }
    const oldMk = `${oldY}-${String(oldM).padStart(2, "0")}`;
    const recordedUpdates = [];
    sb2.__pruneDb = {
      ref: () => ({
        once: async () => ({ val: () => null }),
        update: async (u) => { recordedUpdates.push(u); }
      })
    };
    sb2.$eval(`{
      const mk = ${JSON.stringify(oldMk)};
      const d1 = createEmptyDay();
      d1.vals.erp[0] = 500000;
      d1.hd098 = { rows: [{ name: "Sim", amt: 100000 }] };
      const d2 = createEmptyDay();
      d2.hd098 = { rows: [{ name: "OnlyHeavy", amt: 200000 }] };
      db[mk] = { staff: ensureMonth().staff, days: { "1": d1, "2": d2 } };
      cloudLastSyncedMap[mk + "/day/2"] = JSON.stringify(d2);
      fbDb = window.__pruneDb;
      cloudUser = { uid: "u_mgr", email: "ql@hni23.vn" };
      cloudServerRole = "manager";
    }`);
    sb2.markMonthBackedUp(oldMk);
    const pRes = await sb2.pruneOldMonthData(oldMk, { silent: true });
    assert.equal(pRes.ok, true);
    assert.ok(recordedUpdates.length >= 2);
    assert.equal(recordedUpdates[0][`months/${oldMk}/days/2`], null, "Ngày rỗng sau nén phải bị xóa khỏi RTDB days/<dk>");
    assert.ok(typeof recordedUpdates[0][`months/${oldMk}/days/1`]?.payload === "string");
    assert.equal(recordedUpdates[1][`months/${oldMk}/dayPublic/2`], null);
    assert.equal(sb2.$eval(`cloudLastSyncedMap[${JSON.stringify(oldMk + "/day/2")}]`), undefined);
    sb2.$eval(`fbDb = null; cloudUser = null; cloudServerRole = null;`);

    // 2. buildWebAppBundleFiles không xuất toroi.b64 0 byte trừ khi được xác nhận rõ ràng
    const noToroiFiles = sb2.buildWebAppBundleFiles("<!doctype html><html><head><meta charset=\"UTF-8\"></head><body></body></html>", "");
    assert.equal(noToroiFiles.some(f => f.name === "toroi.b64"), false);
    const forcedEmptyToroi = sb2.buildWebAppBundleFiles("<!doctype html><html><head><meta charset=\"UTF-8\"></head><body></body></html>", "", null, "", "", null, { allowEmptyToroi: true });
    assert.equal(forcedEmptyToroi.some(f => f.name === "toroi.b64" && f.data === ""), true);

    // 3. exportWebNetlifyHTML trên file:// khi document.fonts rỗng vẫn tải toroi.b64, lấy CSS font từ styleSheets và cảnh báo file thiếu
    const alerts = [];
    const savedBundle = [];
    const pending = [];
    const savedLoc = sb2.location;
    const savedUiAlert = sb2.uiAlert;
    const savedReq = sb2.requireStaffPwForCloud;
    const savedDl = sb2.downloadWebAppBundleFiles;
    const savedCfg = sb2.getSavedCloudConfig;
    const savedHtml = sb2.buildWebAppHtmlForExport;
    const savedIcons = sb2.loadHniPwaIconFiles;
    const savedFetch = sb2.fetch;
    const savedToroiApi = sb2.toroiApi;
    let toroiLoadCalled = 0;
    try {
      sb2.document.styleSheets = [{
        ownerNode: { id: "hniFontEmbed" },
        href: "hni-fonts.css",
        cssRules: [{ cssText: "@font-face { font-family: 'Be Vietnam Pro'; }" }]
      }];
      sb2.location = { protocol: "file:", origin: "null", pathname: "/index.html", href: "file:///index.html" };
      sb2.uiAlert = async (m) => { alerts.push(String(m)); };
      sb2.requireStaffPwForCloud = (_m, cb) => { const p = cb(); pending.push(p); return p; };
      sb2.downloadWebAppBundleFiles = async (fs) => { savedBundle.push(fs); };
      sb2.getSavedCloudConfig = () => ({ apiKey: "AIzaKey", databaseURL: "https://p.firebaseio.com", storeId: "HNI23" });
      sb2.buildWebAppHtmlForExport = () => "<!doctype html><html><head><meta charset=\"UTF-8\"></head><body></body></html>";
      sb2.loadHniPwaIconFiles = async () => [{ name: "icon-192.png", data: new Uint8Array([1, 2, 3]), mime: "image/png" }];
      sb2.fetch = async () => { throw new Error("CORS blocked on file://"); };
      sb2.toroiApi = () => ({
        unwrapB64: (s) => String(s || "").trim(),
        fetchOrLoadB64: async () => { toroiLoadCalled++; return "Q09ERQ=="; }
      });
      sb2.$eval(`cloudUser = { uid: "u_reg", email: "admin@hni23.vn" }; cloudServerRole = "region"; { const el = document.getElementById("hni23-toroi-gz"); if (el) el.textContent = ""; }`);
      sb2.exportWebNetlifyHTML();
      await Promise.all(pending);
      assert.equal(toroiLoadCalled, 1, "Phải thử fetchOrLoadB64() cả khi document.fonts rỗng trên file://");
      assert.equal(savedBundle.length, 1);
      const outNames = savedBundle[0].map(f => f.name);
      assert.ok(outNames.includes("toroi.b64"));
      assert.ok(outNames.includes("hni-fonts.css"), "Phải lấy được CSS font từ document.styleSheets");
      assert.ok(alerts.some(m => m.includes("html2canvas.min.js") && m.includes("file://")), `Phải cảnh báo thiếu html2canvas.min.js trên file://, nhận: ${alerts.join(" | ")}`);

      // Solo file:// without folder assets must skip fetchOrLoadB64() (avoid net::ERR_FILE_NOT_FOUND)
      const savedUiConfirm = sb2.uiConfirm;
      try {
        sb2.document.styleSheets = [];
        sb2.uiConfirm = async () => true;
        sb2.exportWebNetlifyHTML();
        await Promise.all(pending);
        assert.equal(toroiLoadCalled, 1, "Zero-sibling solo file:// HTML không được chèn script toroi.b64");
        assert.equal(savedBundle.length, 2);
      } finally {
        sb2.uiConfirm = savedUiConfirm;
      }
    } finally {
      sb2.document.styleSheets = [];
      sb2.location = savedLoc;
      sb2.uiAlert = savedUiAlert;
      sb2.requireStaffPwForCloud = savedReq;
      sb2.downloadWebAppBundleFiles = savedDl;
      sb2.getSavedCloudConfig = savedCfg;
      sb2.buildWebAppHtmlForExport = savedHtml;
      sb2.loadHniPwaIconFiles = savedIcons;
      sb2.fetch = savedFetch;
      sb2.toroiApi = savedToroiApi;
      sb2.$eval(`cloudUser = null; cloudServerRole = null;`);
    }
  } finally {
    sb2.__clearTimers();
  }
});


test("Tier-5 Loop-2: pruneOldMonthData lỗi Cloud giữ mốc gộp 3 chiều trước khi nén, retry qua pushDirtyChangesToCloud không hồi sinh sharedReports/dayLog/hd098, xóa dayStaff/dayShared & ngày rỗng", async () => {
  const sb3 = createM5Sandbox();
  try {
    const { ty, tm, td } = getVnToday(sb3);
    resetSandboxDayEnv(sb3, { year: ty, month: tm, day: td });
    sb3.saveCloudCfgToStorage({ apiKey: "AIzaSyValid123", databaseURL: "https://hni23-rtdb.asia-southeast1.firebasedatabase.app", storeId: "HNI23" });
    let oldY = ty, oldM = tm - 4;
    if (oldM <= 0) { oldM += 12; oldY -= 1; }
    const oldMk = `${oldY}-${String(oldM).padStart(2, "0")}`;
    const k1 = `${oldMk}/day/1`, k2 = `${oldMk}/day/2`;
    const seedMonth = `{
      const mk = ${JSON.stringify(oldMk)};
      const d1 = createEmptyDay();
      d1.vals.erp[0] = 500000;
      d1.hd098 = { rows: [{ name: "Sim", amt: 100000 }], period: "1/8", fileName: "b.xlsx", total: 100000, uploadedAt: 10 };
      d1.sharedReports = { erp: { text: "RAW_ERP_DATA", uploadedAt: 100 } };
      d1.cardPool = [{ id: "cp1", key: "payoo", amount: 50000, detail: "A" }];
      d1.ckDvReport = { total: 200000, count: 1, fileName: "ck.xlsx", uploadedAt: 50, items: [{ date: "01/08", amount: 200000, desc: "CK" }], excludedItems: [], excludedTotal: 0 };
      d1.calcLog = { "erp-0": [{ time: "10:00", expr: "500000", result: 500000 }] };
      d1.dayLog = [{ ts: 1000, time: "10:00", who: "QL", msg: "OldLog" }];
      const d2 = createEmptyDay();
      d2.hd098 = { rows: [{ name: "OnlyHeavy", amt: 200000 }], period: "2/8", fileName: "b2.xlsx", total: 200000, uploadedAt: 20 };
      d2.sharedReports = { erp: { text: "ONLY_HEAVY", uploadedAt: 110 } };
      db[mk] = { staff: ensureMonth().staff, days: { "1": d1, "2": d2 } };
      Object.keys(cloudLastSyncedMap).forEach(k => { delete cloudLastSyncedMap[k]; });
      cloudPendingDirtyKeys.clear();
      cloudForceOverwriteKeys.clear();
      localStorage.removeItem("hni23_pending_month_prunes_v1");
      cloudLastSyncedMap[mk + "/day/1"] = JSON.stringify(extractDayForCloud(d1));
      cloudLastSyncedMap[mk + "/meta"] = JSON.stringify(extractMonthMetaForCloud(db[mk]));
      cloudUser = { uid: "u_mgr", email: "ql@hni23.vn" };
      cloudServerRole = "manager";
    }`;

    // 1. Ghi Cloud lỗi mạng
    sb3.__failDb = { ref: () => ({ once: async () => ({ val: () => null }), update: async () => { throw new Error("network_down"); } }) };
    sb3.$eval(seedMonth);
    const base1Before = sb3.$eval(`cloudLastSyncedMap[${JSON.stringify(k1)}]`);
    const d2PrePrune = sb3.$eval(`JSON.stringify(extractDayForCloud(db[${JSON.stringify(oldMk)}].days[2]))`);
    sb3.$eval(`fbDb = window.__failDb;`);
    sb3.markMonthBackedUp(oldMk);
    const failRes = await sb3.pruneOldMonthData(oldMk, { silent: true });
    assert.equal(failRes.ok, true);
    assert.equal(sb3.$eval(`db[${JSON.stringify(oldMk)}].days[1].hd098`), null, "Máy này vẫn giữ bản đã nén");
    assert.equal(sb3.$eval(`Number(db[${JSON.stringify(oldMk)}].prunedAt) || 0`), 0, "Chưa nén xong trên Cloud -> chưa đánh dấu đã nén để lần sau nén lại");
    assert.equal(sb3.$eval(`cloudLastSyncedMap[${JSON.stringify(k1)}]`), base1Before, "Mốc gộp 3 chiều phải là mốc trước khi nén, không bị xóa");
    assert.equal(sb3.$eval(`cloudLastSyncedMap[${JSON.stringify(k2)}]`), d2PrePrune, "Ngày chưa có mốc dùng bản máy trước khi nén làm mốc");
    assert.equal(sb3.$eval(`cloudPendingDirtyKeys.has(${JSON.stringify(oldMk + "/meta")})`), true);

    // Lượt gửi lại thật qua pushDirtyChangesToCloud() khi có mạng:
    // Cloud có bản cũ (đầy đủ 6 trường nặng + máy khác vừa sửa vals.bank[1] = 123000) + dayStaff/1/0 + dayShared/1,2
    const remoteD1 = JSON.parse(base1Before);
    remoteD1.vals.bank[1] = 123000;
    const retryDb = makeMockFbDb({
      stores: {
        HNI23: {
          months: {
            [oldMk]: {
              meta: { payload: sb3.$eval(`cloudLastSyncedMap[${JSON.stringify(oldMk + "/meta")}]`), updatedAt: 100 },
              days: {
                "1": { payload: JSON.stringify(remoteD1), updatedAt: 200, locked: false },
                "2": { payload: d2PrePrune, updatedAt: 100, locked: false }
              },
              dayStaff: {
                "1": { "0": { payload: "{}", updatedAt: 90 } }
              },
              dayShared: {
                "1": { payload: JSON.stringify({ sharedReports: { erp: { text: "RAW_ERP_DATA", uploadedAt: 100 } } }), updatedAt: 90 },
                "2": { payload: JSON.stringify({ sharedReports: { erp: { text: "ONLY_HEAVY", uploadedAt: 110 } } }), updatedAt: 90 }
              }
            }
          }
        }
      }
    });
    sb3.__retryDb = retryDb;
    sb3.$eval(`fbDb = window.__retryDb;`);
    await sb3.pushDirtyChangesToCloud(true);

    const cloudD1Node = retryDb.getAt(`stores/HNI23/months/${oldMk}/days/1`);
    assert.ok(cloudD1Node && cloudD1Node.payload);
    const cloudD1 = JSON.parse(cloudD1Node.payload);
    assert.equal(cloudD1.vals.erp[0], 500000, "Số chốt máy này giữ nguyên");
    assert.equal(cloudD1.vals.bank[1], 123000, "Số máy khác vừa sửa trên Cloud không bị ghi đè");
    assert.equal(cloudD1.hd098, null, "hd098 đã nén không được hồi sinh");
    assert.deepEqual(cloudD1.sharedReports, {}, "sharedReports đã nén không được hồi sinh");
    assert.deepEqual(cloudD1.cardPool, [], "cardPool đã nén không được hồi sinh");
    assert.deepEqual(cloudD1.ckDvReport.items, [], "ckDvReport.items đã nén không được hồi sinh");
    assert.deepEqual(cloudD1.calcLog, {}, "calcLog đã nén không được hồi sinh");
    assert.deepEqual(cloudD1.dayLog, [], "dayLog đã nén không được hồi sinh");
    assert.equal(retryDb.getAt(`stores/HNI23/months/${oldMk}/days/2`), null, "Ngày 2 chỉ có báo cáo thô phải bị xóa trên Cloud");
    assert.equal(retryDb.getAt(`stores/HNI23/months/${oldMk}/dayStaff`), null, "dayStaff cũ phải được dọn sạch trên retry");
    assert.equal(retryDb.getAt(`stores/HNI23/months/${oldMk}/dayShared`), null, "dayShared cũ phải được dọn sạch trên retry");
    assert.ok(sb3.$eval(`Number(db[${JSON.stringify(oldMk)}].prunedAt) > 0`), "Sau retry xong mới đóng dấu prunedAt");
    const cloudMeta = JSON.parse(retryDb.getAt(`stores/HNI23/months/${oldMk}/meta`).payload);
    assert.ok(Number(cloudMeta.prunedAt) > 0, "meta trên Cloud cũng nhận prunedAt");
    const workAfterRetry = sb3.$eval(`collectCloudDirtyWork()`);
    assert.equal(workAfterRetry.dirtyDays.some(it => it.mk === oldMk), false);
    assert.equal(workAfterRetry.dirtyMetas.some(it => it.mk === oldMk), false);

    // 2. Ghi Cloud thành công ngay từ đầu: bản máy mang đúng mốc slotMergedAt đã gửi -> quét đầy đủ không đánh dấu bẩn oan.
    const okUpdates = [];
    sb3.__okDb = { ref: () => ({ once: async () => ({ val: () => null }), update: async (u) => { okUpdates.push(u); } }) };
    sb3.$eval(seedMonth);
    sb3.$eval(`fbDb = window.__okDb;`);
    const okRes = await sb3.pruneOldMonthData(oldMk, { silent: true });
    assert.equal(okRes.ok, true);
    assert.ok(okUpdates.length >= 1);
    assert.ok(sb3.$eval(`Number(db[${JSON.stringify(oldMk)}].prunedAt) > 0`));
    const localStr = sb3.$eval(`JSON.stringify(extractDayForCloud(db[${JSON.stringify(oldMk)}].days[1]))`);
    assert.equal(localStr, sb3.$eval(`cloudLastSyncedMap[${JSON.stringify(k1)}]`), "Bản máy phải khớp mốc đồng bộ vừa ghi (kể cả slotMergedAt)");
    sb3.$eval(`fbDb = null; cloudPendingDirtyKeys.clear();`);
    const workOk = sb3.$eval(`collectCloudDirtyWork()`);
    assert.equal(workOk.dirtyDays.some(it => it.key === k1), false, "Ngày vừa nén thành công không được bị đánh dấu bẩn lại");
  } finally {
    sb3.$eval(`fbDb = null; cloudUser = null; cloudServerRole = null; cloudPendingDirtyKeys.clear(); localStorage.removeItem("hni23_pending_month_prunes_v1");`);
    sb3.__clearTimers();
  }
});

test("Tier-5 Loop-3: pruneOldMonthData retry trên ngày đã khóa (locked: true), xung đột khóa mới, và meta abort", async () => {
  const sb3 = createM5Sandbox();
  try {
    const { ty, tm, td } = getVnToday(sb3);
    resetSandboxDayEnv(sb3, { year: ty, month: tm, day: td });
    sb3.saveCloudCfgToStorage({ apiKey: "AIzaSyValid123", databaseURL: "https://hni23-rtdb.asia-southeast1.firebasedatabase.app", storeId: "HNI23" });
    let oldY = ty, oldM = tm - 4;
    if (oldM <= 0) { oldM += 12; oldY -= 1; }
    const oldMk = `${oldY}-${String(oldM).padStart(2, "0")}`;
    const k1 = `${oldMk}/day/1`;
    const seedLockedMonth = (lockedBool) => `{
      const mk = ${JSON.stringify(oldMk)};
      const d1 = createEmptyDay();
      d1.locked = ${!!lockedBool};
      d1.vals.erp[0] = 500000;
      d1.hd098 = { rows: [{ name: "Sim", amt: 100000 }], period: "1/8", fileName: "b.xlsx", total: 100000, uploadedAt: 10 };
      d1.sharedReports = { erp: { text: "RAW_ERP_DATA", uploadedAt: 100 } };
      d1.cardPool = [{ id: "cp1", key: "payoo", amount: 50000, detail: "A" }];
      d1.ckDvReport = { total: 200000, count: 1, fileName: "ck.xlsx", uploadedAt: 50, items: [{ date: "01/08", amount: 200000, desc: "CK" }], excludedItems: [], excludedTotal: 0 };
      d1.calcLog = { "erp-0": [{ time: "10:00", expr: "500000", result: 500000 }] };
      d1.dayLog = [{ ts: 1000, time: "10:00", who: "QL", msg: "OldLog" }];
      db[mk] = { staff: ensureMonth().staff, days: { "1": d1 } };
      Object.keys(cloudLastSyncedMap).forEach(k => { delete cloudLastSyncedMap[k]; });
      cloudPendingDirtyKeys.clear();
      cloudForceOverwriteKeys.clear();
      localStorage.removeItem("hni23_pending_month_prunes_v1");
      localStorage.removeItem("hni23_cloud_conflict_backups_v1");
      cloudLastSyncedMap[mk + "/day/1"] = JSON.stringify(extractDayForCloud(d1));
      cloudLastSyncedMap[mk + "/meta"] = JSON.stringify(extractMonthMetaForCloud(db[mk]));
      cloudUser = { uid: "u_mgr", email: "ql@hni23.vn" };
      cloudServerRole = "manager";
    }`;

    // Case 1A: Ngày đã locked: true trước khi nén offline -> retry phải nén được cả 6 trường nặng, giữ locked: true và số máy khác sửa
    sb3.__failDb = { ref: () => ({ once: async () => ({ val: () => null }), update: async () => { throw new Error("network_down"); } }) };
    sb3.$eval(seedLockedMonth(true));
    const baseLocked = sb3.$eval(`cloudLastSyncedMap[${JSON.stringify(k1)}]`);
    sb3.$eval(`fbDb = window.__failDb;`);
    sb3.markMonthBackedUp(oldMk);
    const rFail = await sb3.pruneOldMonthData(oldMk, { silent: true });
    assert.equal(rFail.ok, true);
    assert.equal(sb3.$eval(`Number(db[${JSON.stringify(oldMk)}].prunedAt) || 0`), 0);

    const remoteLockedD1 = JSON.parse(baseLocked);
    remoteLockedD1.vals.bank[1] = 240000;
    const retryLockedDb = makeMockFbDb({
      stores: {
        HNI23: {
          months: {
            [oldMk]: {
              meta: { payload: sb3.$eval(`cloudLastSyncedMap[${JSON.stringify(oldMk + "/meta")}]`), updatedAt: 100 },
              days: { "1": { payload: JSON.stringify(remoteLockedD1), updatedAt: 200, locked: true } },
              dayStaff: { "1": { "0": { payload: "{}", updatedAt: 90 } } },
              dayShared: { "1": { payload: JSON.stringify({ sharedReports: { erp: { text: "RAW", uploadedAt: 100 } } }), updatedAt: 90 } }
            }
          }
        }
      }
    });
    sb3.__retryLockedDb = retryLockedDb;
    sb3.$eval(`fbDb = window.__retryLockedDb;`);
    await sb3.pushDirtyChangesToCloud(true);

    const cNode = retryLockedDb.getAt(`stores/HNI23/months/${oldMk}/days/1`);
    assert.ok(cNode && cNode.payload);
    const cDay = JSON.parse(cNode.payload);
    assert.equal(cDay.locked, true, "Trạng thái khóa sổ phải giữ nguyên");
    assert.equal(cDay.vals.erp[0], 500000);
    assert.equal(cDay.vals.bank[1], 240000, "Số máy khác sửa trên ngày khóa vẫn được giữ");
    assert.equal(cDay.hd098, null);
    assert.deepEqual(cDay.sharedReports, {});
    assert.deepEqual(cDay.cardPool, []);
    assert.deepEqual(cDay.ckDvReport.items, []);
    assert.deepEqual(cDay.calcLog, {});
    assert.deepEqual(cDay.dayLog, []);
    assert.equal(retryLockedDb.getAt(`stores/HNI23/months/${oldMk}/dayStaff`), null);
    assert.equal(retryLockedDb.getAt(`stores/HNI23/months/${oldMk}/dayShared`), null);
    assert.ok(sb3.$eval(`Number(db[${JSON.stringify(oldMk)}].prunedAt) > 0`));
    assert.deepEqual(sb3.readPendingPruneMonths(), []);
    assert.equal(sb3.getCloudConflictBackups().length, 0, "Không được tạo bản sao lưu xung đột giả");
    assert.equal(sb3.$eval(`collectCloudDirtyWork().dirtyDays.some(x => x.mk === ${JSON.stringify(oldMk)})`), false);

    // Case 1B: base.locked === false nhưng máy khác vừa khóa trên Cloud (remote.locked === true)
    // -> blockedByRemoteLock phải giữ prunedAt === 0, giữ pendingPrunes và không tạo xung đột giả khi chỉ khác trường nặng đã nén
    sb3.$eval(seedLockedMonth(false));
    const baseUnlocked = sb3.$eval(`cloudLastSyncedMap[${JSON.stringify(k1)}]`);
    sb3.$eval(`fbDb = window.__failDb;`);
    sb3.markMonthBackedUp(oldMk);
    await sb3.pruneOldMonthData(oldMk, { silent: true });
    const remoteNewlyLocked = JSON.parse(baseUnlocked);
    remoteNewlyLocked.locked = true;
    const conflictLockDb = makeMockFbDb({
      stores: {
        HNI23: {
          months: {
            [oldMk]: {
              meta: { payload: sb3.$eval(`cloudLastSyncedMap[${JSON.stringify(oldMk + "/meta")}]`), updatedAt: 100 },
              days: { "1": { payload: JSON.stringify(remoteNewlyLocked), updatedAt: 300, locked: true } },
              dayShared: { "1": { payload: JSON.stringify({ sharedReports: { erp: { text: "RAW", uploadedAt: 100 } } }), updatedAt: 90 } }
            }
          }
        }
      }
    });
    sb3.__conflictLockDb = conflictLockDb;
    sb3.$eval(`fbDb = window.__conflictLockDb;`);
    await sb3.pushDirtyChangesToCloud(true);
    assert.equal(sb3.$eval(`Number(db[${JSON.stringify(oldMk)}].prunedAt) || 0`), 0, "Ngày bị chặn bởi khóa sổ mới -> chưa được đóng dấu prunedAt");
    assert.ok(sb3.readPendingPruneMonths().includes(oldMk), "Chưa nén xong không được xóa PENDING_MONTH_PRUNES_KEY");
    assert.equal(sb3.getCloudConflictBackups().length, 0, "Chỉ khác trường nặng đã nén không được tạo xung đột giả");

    // Case 1C: finalizePendingPrunedMonths khi transaction meta bị hủy (aborted) -> không được xóa PENDING_MONTH_PRUNES_KEY cho tới khi meta commit
    sb3.$eval(seedLockedMonth(true));
    sb3.$eval(`fbDb = window.__failDb;`);
    sb3.markMonthBackedUp(oldMk);
    await sb3.pruneOldMonthData(oldMk, { silent: true });
    const metaAbortDb = makeMockFbDb({
      stores: {
        HNI23: {
          months: {
            [oldMk]: {
              meta: { payload: sb3.$eval(`cloudLastSyncedMap[${JSON.stringify(oldMk + "/meta")}]`), updatedAt: 100 },
              days: { "1": { payload: baseLocked, updatedAt: 100, locked: true } }
            }
          }
        }
      }
    });
    let allowMetaCommit = false;
    const origMetaRef = metaAbortDb.ref.bind(metaAbortDb);
    metaAbortDb.ref = (p) => {
      const r = origMetaRef(p);
      if (p === `stores/HNI23/months/${oldMk}/meta`) {
        const origTx = r.transaction.bind(r);
        r.transaction = async (cb) => {
          if (!allowMetaCommit) return { committed: false, snapshot: { val: () => metaAbortDb.getAt(p) } };
          return origTx(cb);
        };
      }
      return r;
    };
    sb3.__metaAbortDb = metaAbortDb;
    sb3.$eval(`fbDb = window.__metaAbortDb;`);
    await sb3.pushDirtyChangesToCloud(true);
    assert.ok(sb3.readPendingPruneMonths().includes(oldMk), "Meta bị hủy ghi -> phải giữ PENDING_MONTH_PRUNES_KEY để thử lại");
    allowMetaCommit = true;
    await sb3.pushDirtyChangesToCloud(true);
    assert.deepEqual(sb3.readPendingPruneMonths(), [], "Sau khi meta commit mới xóa PENDING_MONTH_PRUNES_KEY");
  } finally {
    sb3.$eval(`fbDb = null; cloudUser = null; cloudServerRole = null; cloudPendingDirtyKeys.clear(); localStorage.removeItem("hni23_pending_month_prunes_v1"); localStorage.removeItem("hni23_cloud_conflict_backups_v1");`);
    sb3.__clearTimers();
  }
});

test("Tier-5 Loop-3: pruneOldMonthData offline retry tháng mặc định chỉ có báo cáo nặng qua F5 (recentOnly), dayShared overlay, và pushAllLocalToCloud", async () => {
  const sbA = createM5Sandbox();
  let sbB = null;
  try {
    const { ty, tm, td } = getVnToday(sbA);
    resetSandboxDayEnv(sbA, { year: ty, month: tm, day: td });
    sbA.saveCloudCfgToStorage({ apiKey: "AIzaSyValid123", databaseURL: "https://hni23-rtdb.asia-southeast1.firebasedatabase.app", storeId: "HNI23" });
    let oldY = ty, oldM = tm - 4;
    if (oldM <= 0) { oldM += 12; oldY -= 1; }
    const oldMk = `${oldY}-${String(oldM).padStart(2, "0")}`;

    // Case 2A: Tháng cũ dùng DEFAULT_STAFF, đã sao lưu sẵn, ngày 2 chỉ có báo cáo nặng -> nén lỗi offline -> F5 tải lại với recentOnly: true
    sbA.$eval(`(() => {
      const mk = ${JSON.stringify(oldMk)};
      const d2 = createEmptyDay();
      d2.hd098 = { rows: [{ name: "Sim", amt: 150000 }], period: "2/8", fileName: "b2.xlsx", total: 150000, uploadedAt: 20 };
      d2.sharedReports = { erp: { text: "ONLY_HEAVY", uploadedAt: 110 } };
      db[mk] = {
        defaultSatSubmit: "Có",
        depositorKey: "toan",
        prevERP: 0,
        prevDV: 0,
        holidays: [],
        staff: JSON.parse(JSON.stringify(DEFAULT_STAFF)),
        mergeFrom: 1,
        mergeTo: 2,
        mergeSplitBM: null,
        mergeSplitDV: null,
        backedUpAt: 50,
        days: { "2": d2 }
      };
      cloudLastSyncedMap[mk + "/day/2"] = JSON.stringify(extractDayForCloud(d2));
      cloudLastSyncedMap[mk + "/meta"] = JSON.stringify(extractMonthMetaForCloud(db[mk]));
      cloudUser = { uid: "u_mgr", email: "ql@hni23.vn" };
      cloudServerRole = "manager";
      localStorage.removeItem("hni23_dirty_meta_months_v1");
    })()`);
    const d2PrePrune = sbA.$eval(`cloudLastSyncedMap[${JSON.stringify(oldMk + "/day/2")}]`);
    const metaPrePrune = sbA.$eval(`cloudLastSyncedMap[${JSON.stringify(oldMk + "/meta")}]`);
    sbA.__failDb = { ref: () => ({ once: async () => ({ val: () => null }), update: async () => { throw new Error("offline"); } }) };
    sbA.$eval(`fbDb = window.__failDb;`);
    sbA.markMonthBackedUp(oldMk);
    await sbA.pruneOldMonthData(oldMk, { silent: true });

    // Mô phỏng F5: tạo sandbox mới tinh, chép localStorage từ máy A
    sbB = createM5Sandbox();
    resetSandboxDayEnv(sbB, { year: ty, month: tm, day: td });
    for (let i = 0; i < sbA.localStorage.length; i++) {
      const k = sbA.localStorage.key(i);
      if (k) sbB.localStorage.setItem(k, sbA.localStorage.getItem(k));
    }
    sbB.$eval(`setDb(sanitizeAndValidateDb(loadDB())); loadPersistedCloudBaseMap();`);
    assert.ok(sbB.$eval(`!!db[${JSON.stringify(oldMk)}]`), "Tháng chờ nén phải còn trong storage sau F5 dù mọi ngày đều trống và dùng DEFAULT_STAFF");

    // Mock RTDB hỗ trợ lọc .orderByKey().startAt(startMk) khi recentOnly: true
    const rawReloadDb = makeMockFbDb({
      stores: {
        HNI23: {
          roles: { u_mgr: "manager" },
          months: {
            [oldMk]: {
              meta: { payload: metaPrePrune, updatedAt: 100 },
              days: { "2": { payload: d2PrePrune, updatedAt: 100, locked: false } },
              dayStaff: { "2": { "0": { payload: "{}", updatedAt: 90 } } },
              dayShared: { "2": { payload: JSON.stringify({ sharedReports: { erp: { text: "ONLY_HEAVY", uploadedAt: 110 } } }), updatedAt: 90 } }
            }
          }
        }
      }
    });
    const wrapMonthsQuery = (baseRefFn) => (pathStr) => {
      const r = baseRefFn(pathStr);
      let startKey = null;
      if (pathStr === "stores/HNI23/months") {
        r.orderByKey = () => r;
        r.startAt = (k) => { startKey = k; return r; };
        const origOnce = r.once.bind(r);
        r.once = async () => {
          const sn = await origOnce();
          const v = sn.val();
          if (startKey !== null && v && typeof v === "object") {
            const out = {};
            Object.keys(v).forEach(k => { if (k >= startKey) out[k] = v[k]; });
            return { key: sn.key, val: () => (Object.keys(out).length ? out : null) };
          }
          return sn;
        };
      }
      return r;
    };
    const reloadDb = { ...rawReloadDb, ref: wrapMonthsQuery(rawReloadDb.ref.bind(rawReloadDb)) };
    sbB.__reloadDb = reloadDb;
    sbB.$eval(`
      fbDb = window.__reloadDb;
      cloudUser = { uid: "u_mgr", email: "ql@hni23.vn" };
      fbAuth = { currentUser: cloudUser };
    `);
    const authRes = await sbB.onCloudAuthenticated(false);
    assert.equal(authRes.ok, true);
    assert.ok(sbB.$eval(`cloudPendingDirtyKeys.has("__ALL__")`), "onCloudAuthenticated phải xếp lịch đẩy lại khi còn pendingPrunes");
    sbB.cancelScheduledCloudPush();
    await sbB.pushDirtyChangesToCloud(true);
    assert.equal(reloadDb.getAt(`stores/HNI23/months/${oldMk}/days/2`), null, "Ngày 2 chỉ có báo cáo nặng phải bị xóa trên Cloud sau F5");
    assert.equal(reloadDb.getAt(`stores/HNI23/months/${oldMk}/dayStaff`), null);
    assert.equal(reloadDb.getAt(`stores/HNI23/months/${oldMk}/dayShared`), null);
    assert.ok(sbB.$eval(`Number(db[${JSON.stringify(oldMk)}].prunedAt) > 0`));
    assert.deepEqual(sbB.readPendingPruneMonths(), []);

    // Case 2B: pullAllCloudToLocal chạy TRƯỚC pushDirtyChangesToCloud khi dayShared vẫn còn trên Cloud -> không được hồi sinh sharedReports
    sbA.$eval(`(() => {
      const mk = ${JSON.stringify(oldMk)};
      const d1 = createEmptyDay();
      d1.vals.erp[0] = 500000;
      d1.sharedReports = { erp: { text: "RAW_1", uploadedAt: 100 } };
      const d2 = createEmptyDay();
      d2.hd098 = { rows: [{ name: "Sim", amt: 150000 }], period: "2/8", fileName: "b2.xlsx", total: 150000, uploadedAt: 20 };
      d2.sharedReports = { erp: { text: "RAW_2", uploadedAt: 110 } };
      db[mk] = { staff: ensureMonth().staff, days: { "1": d1, "2": d2 }, backedUpAt: 50 };
      Object.keys(cloudLastSyncedMap).forEach(k => { delete cloudLastSyncedMap[k]; });
      cloudPendingDirtyKeys.clear();
      localStorage.removeItem("hni23_pending_month_prunes_v1");
      cloudLastSyncedMap[mk + "/day/1"] = JSON.stringify(extractDayForCloud(d1));
      cloudLastSyncedMap[mk + "/day/2"] = JSON.stringify(extractDayForCloud(d2));
      cloudLastSyncedMap[mk + "/meta"] = JSON.stringify(extractMonthMetaForCloud(db[mk]));
    })()`);
    const d1Before = sbA.$eval(`cloudLastSyncedMap[${JSON.stringify(oldMk + "/day/1")}]`);
    const d2Before = sbA.$eval(`cloudLastSyncedMap[${JSON.stringify(oldMk + "/day/2")}]`);
    sbA.$eval(`fbDb = window.__failDb;`);
    sbA.markMonthBackedUp(oldMk);
    await sbA.pruneOldMonthData(oldMk, { silent: true });

    const pullFirstDb = makeMockFbDb({
      stores: {
        HNI23: {
          months: {
            [oldMk]: {
              meta: { payload: sbA.$eval(`cloudLastSyncedMap[${JSON.stringify(oldMk + "/meta")}]`), updatedAt: 100 },
              days: {
                "1": { payload: d1Before, updatedAt: 100, locked: false },
                "2": { payload: d2Before, updatedAt: 100, locked: false }
              },
              dayShared: {
                "1": { payload: JSON.stringify({ sharedReports: { erp: { text: "RAW_1", uploadedAt: 100 } } }), updatedAt: 90 },
                "2": { payload: JSON.stringify({ sharedReports: { erp: { text: "RAW_2", uploadedAt: 110 } } }), updatedAt: 90 }
              }
            }
          }
        }
      }
    });
    sbA.__pullFirstDb = pullFirstDb;
    sbA.$eval(`fbDb = window.__pullFirstDb;`);
    await sbA.pullAllCloudToLocal(true);
    assert.deepEqual(JSON.parse(sbA.$eval(`JSON.stringify(db[${JSON.stringify(oldMk)}].days[1].sharedReports)`)), {}, "dayShared không được hồi sinh sharedReports lên ngày 1");
    assert.deepEqual(JSON.parse(sbA.$eval(`JSON.stringify(db[${JSON.stringify(oldMk)}].days[2].sharedReports)`)), {}, "dayShared không được hồi sinh sharedReports lên ngày 2");
    sbA.cancelScheduledCloudPush();
    await sbA.pushDirtyChangesToCloud(true);
    assert.equal(pullFirstDb.getAt(`stores/HNI23/months/${oldMk}/days/2`), null);
    assert.equal(pullFirstDb.getAt(`stores/HNI23/months/${oldMk}/dayShared`), null);
    assert.ok(sbA.$eval(`Number(db[${JSON.stringify(oldMk)}].prunedAt) > 0`));

    // Case Bug 4: pushAllLocalToCloud() phải chép slotMergedAt & sharedMergedAt về bản máy để không đánh dấu bẩn oan
    const curMk = `${ty}-${String(tm).padStart(2, "0")}`;
    sbA.$eval(`(() => {
      const m = ensureMonth();
      m.days[5].vals.erp[0] = 750000;
      delete m.days[5].slotMergedAt;
      m.days[5].sharedMergedAt = 0;
      cloudPendingDirtyKeys.clear();
    })()`);
    const pushAllDb = makeMockFbDb({ stores: { HNI23: {} } });
    sbA.__pushAllDb = pushAllDb;
    sbA.$eval(`fbDb = window.__pushAllDb;`);
    await sbA.pushAllLocalToCloud();
    const pushedDay5 = JSON.parse(pushAllDb.getAt(`stores/HNI23/months/${curMk}/days/5`).payload);
    assert.ok(Number(pushedDay5.sharedMergedAt) > 0);
    assert.equal(sbA.$eval(`db[${JSON.stringify(curMk)}].days[5].sharedMergedAt`), pushedDay5.sharedMergedAt);
    assert.deepEqual(JSON.parse(sbA.$eval(`JSON.stringify(db[${JSON.stringify(curMk)}].days[5].slotMergedAt)`)), pushedDay5.slotMergedAt);
    assert.equal(sbA.$eval(`collectCloudDirtyWork().dirtyDays.some(it => it.mk === ${JSON.stringify(curMk)} && it.dk === "5")`), false);
  } finally {
    if (sbB) {
      sbB.$eval(`detachCloudListeners(); cancelScheduledCloudPush(); fbDb = null; cloudUser = null;`);
      sbB.__clearTimers();
    }
    sbA.$eval(`fbDb = null; cloudUser = null; cloudServerRole = null; cloudPendingDirtyKeys.clear(); localStorage.removeItem("hni23_pending_month_prunes_v1");`);
    sbA.__clearTimers();
  }
});

function setupLoop4PruneHelpers(sb4) {
  const { ty, tm, td } = getVnToday(sb4);
  resetSandboxDayEnv(sb4, { year: ty, month: tm, day: td });
  sb4.saveCloudCfgToStorage({ apiKey: "AIzaSyValid123", databaseURL: "https://hni23-rtdb.asia-southeast1.firebasedatabase.app", storeId: "HNI23" });
  let oldY = ty, oldM = tm - 4;
  if (oldM <= 0) { oldM += 12; oldY -= 1; }
  const oldMk = `${oldY}-${String(oldM).padStart(2, "0")}`;
  const k1 = `${oldMk}/day/1`;
  const capturedIntervals = [];
  sb4.setInterval = (fn, ms) => {
    capturedIntervals.push({ fn, ms });
    return capturedIntervals.length;
  };
  const resetIntervals = () => {
    capturedIntervals.length = 0;
    sb4.$eval(`detachCloudListeners();`);
  };
  const countReadsWrap = (dbObj) => {
    let reads = 0;
    const origRef = dbObj.ref.bind(dbObj);
    const wrapRef = (p) => {
      const r = origRef(p);
      const origOnce = r.once.bind(r);
      r.once = async (...args) => { reads++; return origOnce(...args); };
      const origTx = r.transaction.bind(r);
      r.transaction = async (...args) => { reads++; return origTx(...args); };
      const origChild = r.child ? r.child.bind(r) : null;
      if (origChild) r.child = (sub) => wrapRef(p ? `${p}/${sub}` : sub);
      return r;
    };
    return { db: { ...dbObj, ref: wrapRef }, getReads: () => reads, resetReads: () => { reads = 0; } };
  };
  const seedMonth = (lockedBool) => `{
    const mk = ${JSON.stringify(oldMk)};
    const d1 = createEmptyDay();
    d1.locked = ${!!lockedBool};
    d1.vals.erp[0] = 500000;
    d1.hd098 = { rows: [{ name: "Sim", amt: 100000 }], period: "1/8", fileName: "b.xlsx", total: 100000, uploadedAt: 10 };
    d1.sharedReports = { erp: { text: "RAW_ERP_DATA", uploadedAt: 100 } };
    d1.cardPool = [{ id: "cp1", key: "payoo", amount: 50000, detail: "A" }];
    d1.ckDvReport = {
      total: 200000, count: 1, fileName: "ck.xlsx", uploadedAt: 50,
      items: [{ date: "01/08", amount: 200000, desc: "CK" }],
      excludedItems: [
        { date: "01/08", amount: 10000, desc: "ManualKeep", manualExcluded: true },
        { date: "01/08", amount: 5000, desc: "AutoDrop", manualExcluded: false }
      ],
      excludedTotal: 15000
    };
    d1.calcLog = { "erp-0": [{ time: "10:00", expr: "500000", result: 500000 }] };
    d1.dayLog = [{ ts: 1000, time: "10:00", who: "QL", msg: "OldLog" }];
    db[mk] = { staff: ensureMonth().staff, days: { "1": d1 } };
    Object.keys(cloudLastSyncedMap).forEach(k => { delete cloudLastSyncedMap[k]; });
    cloudPendingDirtyKeys.clear();
    cloudForceOverwriteKeys.clear();
    localStorage.removeItem("hni23_pending_month_prunes_v1");
    localStorage.removeItem("hni23_cloud_conflict_backups_v1");
    cloudLastSyncedMap[mk + "/day/1"] = JSON.stringify(extractDayForCloud(d1));
    cloudLastSyncedMap[mk + "/meta"] = JSON.stringify(extractMonthMetaForCloud(db[mk]));
    cloudUser = { uid: "u_mgr", email: "ql@hni23.vn" };
    cloudServerRole = "manager";
    cloudConnected = true;
  }`;
  return { oldMk, k1, capturedIntervals, resetIntervals, countReadsWrap, seedMonth };
}

test("Tier-5 Loop-4 (REPRO-1A): blockedByRemoteLock trên tháng chờ nén hoàn tất nén sau retry, không kẹt PENDING_MONTH_PRUNES_KEY hay lặp cloudRetryInterval", async () => {
  const sb4 = createM5Sandbox();
  try {
    const { oldMk, k1, capturedIntervals, resetIntervals, countReadsWrap, seedMonth } = setupLoop4PruneHelpers(sb4);
    sb4.__failDb = { ref: () => ({ once: async () => ({ val: () => null }), update: async () => { throw new Error("network_down"); } }) };

    // 1. Push path: base.locked=false -> Manager B locks on Cloud (locked: true, unpruned, vals.bank[1]=150000)
    sb4.$eval(seedMonth(false));
    const baseUnlocked = sb4.$eval(`cloudLastSyncedMap[${JSON.stringify(k1)}]`);
    sb4.$eval(`fbDb = window.__failDb;`);
    sb4.markMonthBackedUp(oldMk);
    await sb4.pruneOldMonthData(oldMk, { silent: true });

    const remoteLockedA = JSON.parse(baseUnlocked);
    remoteLockedA.locked = true;
    remoteLockedA.vals.bank[1] = 150000;
    const rawDb1A = makeMockFbDb({
      stores: {
        HNI23: {
          months: {
            [oldMk]: {
              meta: { payload: sb4.$eval(`cloudLastSyncedMap[${JSON.stringify(oldMk + "/meta")}]`), updatedAt: 100 },
              days: { "1": { payload: JSON.stringify(remoteLockedA), updatedAt: 300, locked: true } },
              dayStaff: { "1": { "0": { payload: "{}", updatedAt: 90 } } },
              dayShared: { "1": { payload: JSON.stringify({ sharedReports: { erp: { text: "RAW", uploadedAt: 100 } } }), updatedAt: 90 } }
            }
          }
        }
      }
    });
    const metered1A = countReadsWrap(rawDb1A);
    sb4.__db1A = metered1A.db;
    sb4.$eval(`fbDb = window.__db1A;`);
    resetIntervals();
    sb4.attachCloudSessionWatchers("HNI23");
    const retryEntry1A = capturedIntervals.find(x => x.ms === 6000);
    assert.ok(retryEntry1A, "Phải đăng ký cloudRetryInterval");

    await sb4.pushDirtyChangesToCloud(true);
    sb4.cancelScheduledCloudPush();
    assert.equal(sb4.$eval(`Number(db[${JSON.stringify(oldMk)}].prunedAt) || 0`), 0);
    assert.ok(sb4.readPendingPruneMonths().includes(oldMk));
    assert.equal(sb4.getCloudConflictBackups().length, 0, "REPRO-1A: không tạo xung đột giả khi máy này chưa sửa số liệu kinh doanh");
    assert.equal(sb4.$eval(`db[${JSON.stringify(oldMk)}].days[1].locked`), true);
    assert.equal(sb4.$eval(`db[${JSON.stringify(oldMk)}].days[1].vals.bank[1]`), 150000);
    assert.equal(sb4.$eval(`db[${JSON.stringify(oldMk)}].days[1].hd098`), null);

    await retryEntry1A.fn();
    sb4.cancelScheduledCloudPush();
    assert.deepEqual(sb4.readPendingPruneMonths(), [], "REPRO-1A: PENDING_MONTH_PRUNES_KEY phải được xóa sạch sau retry");
    assert.ok(sb4.$eval(`Number(db[${JSON.stringify(oldMk)}].prunedAt) > 0`), "REPRO-1A: phải đóng dấu prunedAt");
    const cloudD1A = JSON.parse(rawDb1A.getAt(`stores/HNI23/months/${oldMk}/days/1`).payload);
    assert.equal(cloudD1A.locked, true);
    assert.equal(cloudD1A.vals.erp[0], 500000);
    assert.equal(cloudD1A.vals.bank[1], 150000);
    assert.equal(cloudD1A.hd098, null);
    assert.deepEqual(cloudD1A.sharedReports, {});
    assert.deepEqual(cloudD1A.cardPool, []);
    assert.deepEqual(cloudD1A.ckDvReport.items, []);
    assert.equal(cloudD1A.ckDvReport.excludedItems.length, 1);
    assert.equal(cloudD1A.ckDvReport.excludedItems[0].manualExcluded, true);
    assert.deepEqual(cloudD1A.calcLog, {});
    assert.deepEqual(cloudD1A.dayLog, []);
    assert.equal(rawDb1A.getAt(`stores/HNI23/months/${oldMk}/dayStaff`), null);
    assert.equal(rawDb1A.getAt(`stores/HNI23/months/${oldMk}/dayShared`), null);
    assert.equal(sb4.getCloudConflictBackups().length, 0);
    assert.equal(sb4.$eval(`collectCloudDirtyWork().dirtyDays.filter(x => x.mk === ${JSON.stringify(oldMk)}).length`), 0);

    metered1A.resetReads();
    for (let t = 0; t < 5; t++) await retryEntry1A.fn();
    assert.equal(metered1A.getReads(), 0, "REPRO-1A: cloudRetryInterval phải dừng hẳn, 0 lượt đọc Cloud sau khi nén xong");

    // 2. Genuine business edit + offline prune + remote lock -> MUST save genuine conflict backup AND still complete prune cleanly
    sb4.$eval(seedMonth(false));
    sb4.$eval(`db[${JSON.stringify(oldMk)}].days[1].vals.erp[0] = 999000;`);
    sb4.$eval(`fbDb = window.__failDb;`);
    sb4.markMonthBackedUp(oldMk);
    await sb4.pruneOldMonthData(oldMk, { silent: true });
    const rawGenBizDb = makeMockFbDb({
      stores: {
        HNI23: {
          months: {
            [oldMk]: {
              meta: { payload: sb4.$eval(`cloudLastSyncedMap[${JSON.stringify(oldMk + "/meta")}]`), updatedAt: 100 },
              days: { "1": { payload: JSON.stringify(remoteLockedA), updatedAt: 300, locked: true } }
            }
          }
        }
      }
    });
    sb4.__genBizDb = rawGenBizDb;
    sb4.$eval(`fbDb = window.__genBizDb;`);
    await sb4.pushDirtyChangesToCloud(true);
    sb4.cancelScheduledCloudPush();
    assert.equal(sb4.getCloudConflictBackups().length, 1, "Khi máy này thực sự sửa số kinh doanh (999000) trước khóa sổ -> vẫn phải lưu bản cất xung đột");
    assert.equal(sb4.getCloudConflictBackups()[0].day.vals.erp[0], 999000);
    await sb4.pushDirtyChangesToCloud(true);
    sb4.cancelScheduledCloudPush();
    assert.deepEqual(sb4.readPendingPruneMonths(), []);
    assert.ok(sb4.$eval(`Number(db[${JSON.stringify(oldMk)}].prunedAt) > 0`));
    assert.equal(JSON.parse(rawGenBizDb.getAt(`stores/HNI23/months/${oldMk}/days/1`).payload).vals.erp[0], 500000);

    // 3. applyRemoteDayNode path: pullAllCloudToLocal kéo ngày locked: true chưa nén TRƯỚC khi push
    sb4.$eval(seedMonth(false));
    sb4.$eval(`fbDb = window.__failDb;`);
    sb4.markMonthBackedUp(oldMk);
    await sb4.pruneOldMonthData(oldMk, { silent: true });
    const rawPullLockDb = makeMockFbDb({
      stores: {
        HNI23: {
          months: {
            [oldMk]: {
              meta: { payload: sb4.$eval(`cloudLastSyncedMap[${JSON.stringify(oldMk + "/meta")}]`), updatedAt: 100 },
              days: { "1": { payload: JSON.stringify(remoteLockedA), updatedAt: 300, locked: true } },
              dayShared: { "1": { payload: JSON.stringify({ sharedReports: { erp: { text: "RAW", uploadedAt: 100 } } }), updatedAt: 90 } }
            }
          }
        }
      }
    });
    sb4.__pullLockDb = rawPullLockDb;
    sb4.$eval(`fbDb = window.__pullLockDb;`);
    await sb4.pullAllCloudToLocal(true);
    sb4.cancelScheduledCloudPush();
    assert.equal(sb4.$eval(`db[${JSON.stringify(oldMk)}].days[1].locked`), true);
    assert.equal(sb4.$eval(`db[${JSON.stringify(oldMk)}].days[1].vals.bank[1]`), 150000);
    assert.equal(sb4.$eval(`db[${JSON.stringify(oldMk)}].days[1].hd098`), null, "REPRO-1A: applyRemoteDayNode trên tháng chờ nén phải giữ trạng thái đã nén");
    assert.equal(sb4.getCloudConflictBackups().length, 0);
    await sb4.pushDirtyChangesToCloud(true);
    sb4.cancelScheduledCloudPush();
    assert.deepEqual(sb4.readPendingPruneMonths(), []);
    assert.ok(sb4.$eval(`Number(db[${JSON.stringify(oldMk)}].prunedAt) > 0`));
    assert.equal(JSON.parse(rawPullLockDb.getAt(`stores/HNI23/months/${oldMk}/days/1`).payload).hd098, null);
  } finally {
    sb4.$eval(`detachCloudListeners(); cancelScheduledCloudPush(); fbDb = null; cloudUser = null; cloudServerRole = null; cloudPendingDirtyKeys.clear(); localStorage.removeItem("hni23_pending_month_prunes_v1"); localStorage.removeItem("hni23_cloud_conflict_backups_v1");`);
    sb4.__clearTimers();
  }
});

test("Tier-5 Loop-4 (REPRO-1B): dayLog/sharedReports/cardPool/hd098/calcLog/ckDvReport mới trên Cloud trong lúc chờ nén không chặn finalizePendingPrunedMonths", async () => {
  const sb4 = createM5Sandbox();
  try {
    const { oldMk, k1, capturedIntervals, resetIntervals, countReadsWrap, seedMonth } = setupLoop4PruneHelpers(sb4);
    sb4.__failDb = { ref: () => ({ once: async () => ({ val: () => null }), update: async () => { throw new Error("network_down"); } }) };

    sb4.$eval(seedMonth(true));
    const baseLocked = sb4.$eval(`cloudLastSyncedMap[${JSON.stringify(k1)}]`);
    sb4.$eval(`fbDb = window.__failDb;`);
    sb4.markMonthBackedUp(oldMk);
    await sb4.pruneOldMonthData(oldMk, { silent: true });

    const remoteConcurrentB = JSON.parse(baseLocked);
    remoteConcurrentB.vals.bank[1] = 100000;
    remoteConcurrentB.dayLog.push({ ts: 2000, time: "10:05", who: "QL2", msg: "Sửa ngân hàng" });
    remoteConcurrentB.sharedReports.erp = { text: "NEWER_ERP_FROM_B", uploadedAt: 999 };
    remoteConcurrentB.cardPool.push({ id: "cp2", key: "vnpay", amount: 80000, detail: "B" });
    remoteConcurrentB.calcLog["bank-1"] = [{ time: "10:05", expr: "100000", result: 100000 }];
    remoteConcurrentB.ckDvReport.items.push({ date: "01/08", amount: 90000, desc: "CK2" });
    remoteConcurrentB.hd098 = { rows: [{ name: "Sim2", amt: 250000 }], period: "1/8", fileName: "b2.xlsx", total: 250000, uploadedAt: 999 };

    const rawDb1B = makeMockFbDb({
      stores: {
        HNI23: {
          months: {
            [oldMk]: {
              meta: { payload: sb4.$eval(`cloudLastSyncedMap[${JSON.stringify(oldMk + "/meta")}]`), updatedAt: 100 },
              days: { "1": { payload: JSON.stringify(remoteConcurrentB), updatedAt: 400, locked: true } },
              dayStaff: { "1": { "0": { payload: "{}", updatedAt: 90 } } },
              dayShared: { "1": { payload: JSON.stringify({ sharedReports: { erp: { text: "NEWER_ERP_FROM_B", uploadedAt: 999 } } }), updatedAt: 90 } }
            }
          }
        }
      }
    });
    const metered1B = countReadsWrap(rawDb1B);
    sb4.__db1B = metered1B.db;
    sb4.$eval(`fbDb = window.__db1B;`);
    resetIntervals();
    sb4.attachCloudSessionWatchers("HNI23");
    const retryEntry1B = capturedIntervals.find(x => x.ms === 6000);
    assert.ok(retryEntry1B);

    await sb4.pushDirtyChangesToCloud(true);
    sb4.cancelScheduledCloudPush();
    assert.deepEqual(sb4.readPendingPruneMonths(), [], "REPRO-1B: PENDING_MONTH_PRUNES_KEY phải được xóa sạch");
    assert.ok(sb4.$eval(`Number(db[${JSON.stringify(oldMk)}].prunedAt) > 0`), "REPRO-1B: phải đóng dấu prunedAt");
    assert.equal(sb4.$eval(`db[${JSON.stringify(oldMk)}].days[1].vals.bank[1]`), 100000, "REPRO-1B: giữ nguyên số ngân hàng máy B sửa");
    assert.equal(sb4.$eval(`db[${JSON.stringify(oldMk)}].days[1].dayLog.length`), 0, "REPRO-1B: dayLog trên máy phải được nén sạch");
    const cloudD1B = JSON.parse(rawDb1B.getAt(`stores/HNI23/months/${oldMk}/days/1`).payload);
    assert.equal(cloudD1B.vals.erp[0], 500000);
    assert.equal(cloudD1B.vals.bank[1], 100000, "REPRO-1B: Cloud phải giữ số máy B sửa");
    assert.equal(cloudD1B.locked, true);
    assert.equal(cloudD1B.hd098, null);
    assert.deepEqual(cloudD1B.sharedReports, {});
    assert.deepEqual(cloudD1B.cardPool, []);
    assert.deepEqual(cloudD1B.ckDvReport.items, []);
    assert.deepEqual(cloudD1B.calcLog, {});
    assert.deepEqual(cloudD1B.dayLog, [], "REPRO-1B: dayLog mới từ Cloud không được chặn finalizePendingPrunedMonths");
    assert.equal(rawDb1B.getAt(`stores/HNI23/months/${oldMk}/dayStaff`), null);
    assert.equal(rawDb1B.getAt(`stores/HNI23/months/${oldMk}/dayShared`), null);
    assert.equal(sb4.$eval(`collectCloudDirtyWork().dirtyDays.filter(x => x.mk === ${JSON.stringify(oldMk)}).length`), 0);

    metered1B.resetReads();
    for (let t = 0; t < 5; t++) await retryEntry1B.fn();
    assert.equal(metered1B.getReads(), 0, "REPRO-1B: cloudRetryInterval không được quay vòng sau khi nén xong");

    // Cũng kiểm tra đường applyRemoteDayNode (pullAllCloudToLocal trước khi push) khi locked: true gặp remote dayLog mới
    sb4.$eval(seedMonth(true));
    sb4.$eval(`fbDb = window.__failDb;`);
    sb4.markMonthBackedUp(oldMk);
    await sb4.pruneOldMonthData(oldMk, { silent: true });
    const rawPullMergeDb = makeMockFbDb({
      stores: {
        HNI23: {
          months: {
            [oldMk]: {
              meta: { payload: sb4.$eval(`cloudLastSyncedMap[${JSON.stringify(oldMk + "/meta")}]`), updatedAt: 100 },
              days: { "1": { payload: JSON.stringify(remoteConcurrentB), updatedAt: 400, locked: true } }
            }
          }
        }
      }
    });
    sb4.__pullMergeDb = rawPullMergeDb;
    sb4.$eval(`fbDb = window.__pullMergeDb;`);
    await sb4.pullAllCloudToLocal(true);
    sb4.cancelScheduledCloudPush();
    assert.equal(sb4.$eval(`db[${JSON.stringify(oldMk)}].days[1].vals.bank[1]`), 100000);
    assert.equal(sb4.$eval(`db[${JSON.stringify(oldMk)}].days[1].dayLog.length`), 0, "REPRO-1B: applyRemoteDayNode phải nén sạch dayLog trên tháng chờ nén");
    await sb4.pushDirtyChangesToCloud(true);
    sb4.cancelScheduledCloudPush();
    assert.deepEqual(sb4.readPendingPruneMonths(), []);
    assert.ok(sb4.$eval(`Number(db[${JSON.stringify(oldMk)}].prunedAt) > 0`));
    assert.deepEqual(JSON.parse(rawPullMergeDb.getAt(`stores/HNI23/months/${oldMk}/days/1`).payload).dayLog, []);
  } finally {
    sb4.$eval(`detachCloudListeners(); cancelScheduledCloudPush(); fbDb = null; cloudUser = null; cloudServerRole = null; cloudPendingDirtyKeys.clear(); localStorage.removeItem("hni23_pending_month_prunes_v1"); localStorage.removeItem("hni23_cloud_conflict_backups_v1");`);
    sb4.__clearTimers();
  }
});

test("Tier-5 Loop-4 (META_PUSHALL_CHECK): pushAllLocalToCloud đẩy meta cho tháng cũ trống đã sao lưu/nén với DEFAULT_STAFF", async () => {
  const sb4 = createM5Sandbox();
  try {
    const { oldMk } = setupLoop4PruneHelpers(sb4);
    const { ty, tm } = getVnToday(sb4);
    let oldY2 = ty, oldM2 = tm - 5;
    if (oldM2 <= 0) { oldM2 += 12; oldY2 -= 1; }
    const oldMk2 = `${oldY2}-${String(oldM2).padStart(2, "0")}`;

    sb4.$eval(`(() => {
      const mk1 = ${JSON.stringify(oldMk)};
      const mk2 = ${JSON.stringify(oldMk2)};
      const mkBase = {
        defaultSatSubmit: "Có",
        depositorKey: "toan",
        prevERP: 0,
        prevDV: 0,
        holidays: [],
        staff: JSON.parse(JSON.stringify(DEFAULT_STAFF)),
        mergeFrom: 1,
        mergeTo: 2,
        mergeSplitBM: null,
        mergeSplitDV: null,
        days: {}
      };
      db[mk1] = { ...JSON.parse(JSON.stringify(mkBase)), backedUpAt: 50, prunedAt: 100 };
      db[mk2] = { ...JSON.parse(JSON.stringify(mkBase)), staffReviewedAt: 200 };
      Object.keys(cloudLastSyncedMap).forEach(k => { delete cloudLastSyncedMap[k]; });
      cloudPendingDirtyKeys.clear();
      localStorage.removeItem("hni23_dirty_meta_months_v1");
      cloudUser = { uid: "u_mgr", email: "ql@hni23.vn" };
      cloudServerRole = "manager";
    })()`);
    const metaPushDb = makeMockFbDb({ stores: { HNI23: {} } });
    sb4.__metaPushDb = metaPushDb;
    sb4.$eval(`fbDb = window.__metaPushDb;`);
    await sb4.pushAllLocalToCloud();
    const pushedOldMeta = metaPushDb.getAt(`stores/HNI23/months/${oldMk}/meta`);
    assert.ok(pushedOldMeta && pushedOldMeta.payload, "META_PUSHALL_CHECK: pushAllLocalToCloud phải đẩy meta của tháng cũ đã sao lưu/nén");
    const parsedOldMeta = JSON.parse(pushedOldMeta.payload);
    assert.equal(parsedOldMeta.backedUpAt, 50);
    assert.equal(parsedOldMeta.prunedAt, 100);
    const pushedReviewedMeta = metaPushDb.getAt(`stores/HNI23/months/${oldMk2}/meta`);
    assert.ok(pushedReviewedMeta && JSON.parse(pushedReviewedMeta.payload).staffReviewedAt === 200);
    assert.deepEqual(JSON.parse(sb4.$eval(`JSON.stringify(collectCloudDirtyWork().dirtyMetas.map(it => it.key))`)), [], "META_PUSHALL_CHECK: sau pushAllLocalToCloud không được còn dirtyMetas");
  } finally {
    sb4.$eval(`fbDb = null; cloudUser = null; cloudServerRole = null; cloudPendingDirtyKeys.clear();`);
    sb4.__clearTimers();
  }
});

test("Tier-5 Loop-5 (Finding 1): mergeDayCardsAndReports giữ tổng/count/uploadedAt/fileName mới hơn & manualExcluded khi local nén ckDvReport (push-first & pull-first)", async () => {
  const sb5 = createM5Sandbox();
  try {
    const { oldMk, k1, seedMonth } = setupLoop4PruneHelpers(sb5);
    sb5.__failDb = { ref: () => ({ once: async () => ({ val: () => null }), update: async () => { throw new Error("network_down"); } }) };

    const makeBaseDay = () => `{
      ${seedMonth(true)}
      const d = db[${JSON.stringify(oldMk)}].days[1];
      d.ckDvReport = {
        total: 350000,
        count: 2,
        fileName: "ck_goc.xlsx",
        uploadedAt: 50,
        items: [
          { date: "01/08", counterAcc: "", ref: "R1", desc: "CK1", amount: 200000 },
          { date: "01/08", counterAcc: "", ref: "R2", desc: "CK2_ToExcludeByB", amount: 150000 }
        ],
        excludedItems: [
          { date: "01/08", counterAcc: "", ref: "MA", desc: "ManualKeepA", amount: 10000, manualExcluded: true },
          { date: "01/08", counterAcc: "", ref: "AD", desc: "AutoDrop", amount: 5000, manualExcluded: false }
        ],
        excludedTotal: 15000
      };
      cloudLastSyncedMap[${JSON.stringify(k1)}] = JSON.stringify(extractDayForCloud(d));
    }`;

    const runScenario = async (mode) => {
      sb5.$eval(makeBaseDay());
      const remoteDayB = JSON.parse(sb5.$eval(`cloudLastSyncedMap[${JSON.stringify(k1)}]`));
      const r2Id = sb5.$eval(`(() => {
        const items = db[${JSON.stringify(oldMk)}].days[1].ckDvReport.items;
        return buildCkItemIdMap(items).get(items[1]);
      })()`);
      sb5.__rDayB = remoteDayB;
      const exclRes = sb5.$eval(`excludeCkDvItemFromDay(window.__rDayB, ${JSON.stringify(r2Id)}, "Khách chuyển nhầm", "QL_B")`);
      assert.equal(exclRes.ok, true);
      assert.equal(remoteDayB.ckDvReport.total, 200000);
      assert.equal(remoteDayB.ckDvReport.count, 1);

      // Máy A nén ngoại tuyến (items -> [], pruned -> true, uploadedAt vẫn 50)
      sb5.$eval(`fbDb = window.__failDb;`);
      sb5.markMonthBackedUp(oldMk);
      await sb5.pruneOldMonthData(oldMk, { silent: true });

      const rawDb = makeMockFbDb({
        stores: {
          HNI23: {
            months: {
              [oldMk]: {
                meta: { payload: sb5.$eval(`cloudLastSyncedMap[${JSON.stringify(oldMk + "/meta")}]`), updatedAt: 100 },
                days: { "1": { payload: JSON.stringify(remoteDayB), updatedAt: 500, locked: true } }
              }
            }
          }
        }
      });
      sb5.__l5Db = rawDb;
      sb5.$eval(`fbDb = window.__l5Db;`);
      if (mode === "pull-first") {
        await sb5.pullAllCloudToLocal(true);
        sb5.cancelScheduledCloudPush();
      }
      await sb5.pushDirtyChangesToCloud(true);
      sb5.cancelScheduledCloudPush();

      assert.deepEqual(sb5.readPendingPruneMonths(), [], `${mode}: PENDING_MONTH_PRUNES_KEY phải được xóa`);
      const cloudDay = JSON.parse(rawDb.getAt(`stores/HNI23/months/${oldMk}/days/1`).payload);
      assert.equal(cloudDay.ckDvReport.pruned, true);
      assert.deepEqual(cloudDay.ckDvReport.items, []);
      assert.equal(cloudDay.ckDvReport.total, 200000, `${mode}: không được mất total mới của Cloud`);
      assert.equal(cloudDay.ckDvReport.count, 1, `${mode}: không được mất count mới của Cloud`);
      assert.equal(cloudDay.ckDvReport.uploadedAt, remoteDayB.ckDvReport.uploadedAt, `${mode}: phải giữ uploadedAt mới hơn`);
      assert.equal(cloudDay.ckDvReport.fileName, "ck_goc.xlsx");
      const manualDescs = cloudDay.ckDvReport.excludedItems.map(x => x.desc).sort();
      assert.deepEqual(manualDescs, ["CK2_ToExcludeByB", "ManualKeepA"], `${mode}: phải giữ cả 2 manualExcluded`);
      assert.equal(cloudDay.ckDvReport.excludedTotal, 160000, `${mode}: excludedTotal = 10000 + 150000 (không tính AutoDrop đã nén)`);
      const localDay = sb5.$eval(`db[${JSON.stringify(oldMk)}].days[1]`);
      assert.equal(localDay.ckDvReport.total, 200000);
      assert.equal(localDay.ckDvReport.excludedTotal, 160000);
      assert.deepEqual(localDay.ckDvReport.excludedItems.map(x => x.desc).sort(), ["CK2_ToExcludeByB", "ManualKeepA"]);
    };

    await runScenario("push-first");
    await runScenario("pull-first");

    // Kiểm tra trực tiếp mergeDayThreeWay khi local thêm manualExcluded L1 trước khi nén còn remote thêm manualExcluded R2 (rUp > lUp)
    const dBase = sb5.createEmptyDay();
    dBase.locked = true;
    dBase.ckDvReport = {
      total: 350000, count: 2, fileName: "ck1.xlsx", uploadedAt: 50,
      items: [{ date: "01/08", counterAcc: "", ref: "R1", desc: "A1", amount: 200000 }, { date: "01/08", counterAcc: "", ref: "R2", desc: "A2", amount: 150000 }],
      excludedItems: [{ date: "01/08", counterAcc: "", ref: "M0", desc: "Keep0", amount: 10000, manualExcluded: true }, { date: "01/08", counterAcc: "", ref: "AD", desc: "Auto", amount: 5000, manualExcluded: false }],
      excludedTotal: 15000
    };
    const dLocal = JSON.parse(JSON.stringify(dBase));
    dLocal.ckDvReport.excludedItems.push({ date: "01/08", counterAcc: "", ref: "ML", desc: "LocalMan", amount: 25000, manualExcluded: true });
    const dLocalPruned = sb5.stripDayHeavyDetails(dLocal).day;
    const dRemote = JSON.parse(JSON.stringify(dBase));
    dRemote.ckDvReport.total = 200000;
    dRemote.ckDvReport.count = 1;
    dRemote.ckDvReport.uploadedAt = 999;
    dRemote.ckDvReport.fileName = "ck2.xlsx";
    dRemote.ckDvReport.items = [{ date: "01/08", counterAcc: "", ref: "R1", desc: "A1", amount: 200000 }];
    dRemote.ckDvReport.excludedItems.push({ date: "01/08", counterAcc: "", ref: "MR", desc: "RemoteMan", amount: 150000, manualExcluded: true });
    dRemote.ckDvReport.excludedTotal = 165000;

    const mergedDirect = sb5.mergeDayThreeWay(dBase, dLocalPruned, dRemote, false, -1).merged;
    assert.equal(mergedDirect.ckDvReport.total, 200000);
    assert.equal(mergedDirect.ckDvReport.count, 1);
    assert.equal(mergedDirect.ckDvReport.fileName, "ck2.xlsx");
    assert.equal(mergedDirect.ckDvReport.uploadedAt, 999);
    assert.equal(mergedDirect.ckDvReport.pruned, true);
    assert.deepEqual(Array.from(mergedDirect.ckDvReport.items), []);
    assert.deepEqual(mergedDirect.ckDvReport.excludedItems.map(x => x.desc).sort(), ["Keep0", "LocalMan", "RemoteMan"]);
    assert.equal(mergedDirect.ckDvReport.excludedTotal, 185000);

    // hasManagerBusinessDayDiff(..., true) không được báo sai lệch kinh doanh khi chỉ khác excludedTotal do AutoDrop bị nén
    assert.equal(sb5.hasManagerBusinessDayDiff(sb5.stripDayHeavyDetails(dBase).day, dBase, true), false);
  } finally {
    sb5.$eval(`detachCloudListeners(); cancelScheduledCloudPush(); fbDb = null; cloudUser = null; cloudServerRole = null; cloudPendingDirtyKeys.clear(); localStorage.removeItem("hni23_pending_month_prunes_v1"); localStorage.removeItem("hni23_cloud_conflict_backups_v1");`);
    sb5.__clearTimers();
  }
});

test("Tier-5 Loop-5 (Finding 2): buildCompactDbForStorage giữ tháng DEFAULT_STAFF trống có backedUpAt/prunedAt/mergeFrom/mergeTo/mergeSplit* sau F5", async () => {
  const sb1 = createM5Sandbox();
  const sb2 = createM5Sandbox();
  try {
    const { ty, tm } = getVnToday(sb1);
    resetSandboxDayEnv(sb1, { year: ty, month: tm, day: 10 });
    sb1.saveCloudCfgToStorage({ apiKey: "AIzaSyValid123", databaseURL: "https://hni23-rtdb.asia-southeast1.firebasedatabase.app", storeId: "HNI23" });

    const shiftMk = (back) => {
      let y = ty, m = tm - back;
      while (m <= 0) { m += 12; y -= 1; }
      return `${y}-${String(m).padStart(2, "0")}`;
    };
    const mkPruned = shiftMk(4);
    const mkMerge = shiftMk(5);
    const mkSplitBM = shiftMk(6);
    const mkSplitDV = shiftMk(7);

    sb1.$eval(`(() => {
      const mkBase = {
        defaultSatSubmit: "Có",
        depositorKey: "toan",
        prevERP: 0,
        prevDV: 0,
        holidays: [],
        staff: JSON.parse(JSON.stringify(DEFAULT_STAFF)),
        mergeFrom: 1,
        mergeTo: 2,
        mergeSplitBM: null,
        mergeSplitDV: null,
        days: {}
      };
      db[${JSON.stringify(mkPruned)}] = { ...JSON.parse(JSON.stringify(mkBase)), backedUpAt: 1111, prunedAt: 2222 };
      db[${JSON.stringify(mkMerge)}] = { ...JSON.parse(JSON.stringify(mkBase)), mergeFrom: 5, mergeTo: 12 };
      db[${JSON.stringify(mkSplitBM)}] = { ...JSON.parse(JSON.stringify(mkBase)), mergeSplitBM: [1, 0, 0, 0, 0, 0, 0, 0, 0] };
      db[${JSON.stringify(mkSplitDV)}] = { ...JSON.parse(JSON.stringify(mkBase)), mergeSplitDV: [0, 2, 0, 0, 0, 0, 0, 0, 0] };
      Object.keys(cloudLastSyncedMap).forEach(k => { delete cloudLastSyncedMap[k]; });
      localStorage.removeItem("hni23_dirty_meta_months_v1");
      cloudUser = { uid: "u_mgr", email: "ql@hni23.vn" };
      cloudServerRole = "manager";
    })()`);

    const metaDb = makeMockFbDb({ stores: { HNI23: {} } });
    sb1.__metaDb2 = metaDb;
    sb1.$eval(`fbDb = window.__metaDb2;`);
    await sb1.pushAllLocalToCloud();
    assert.deepEqual(sb1.readPendingDirtyMetaMonths(), []);

    sb1.persistDbToLocalStorage();
    sb1.persistCloudBaseMap();

    // F5 reload sang sandbox mới sb2
    resetSandboxDayEnv(sb2, { year: ty, month: tm, day: 10 });
    for (let i = 0; i < sb1.localStorage.length; i++) {
      const k = sb1.localStorage.key(i);
      if (k) sb2.localStorage.setItem(k, sb1.localStorage.getItem(k));
    }
    sb2.$eval(`db = loadDB(); loadPersistedCloudBaseMap();`);

    assert.equal(sb2.$eval(`db[${JSON.stringify(mkPruned)}]?.backedUpAt`), 1111, "backedUpAt phải sống sót qua F5");
    assert.equal(sb2.$eval(`db[${JSON.stringify(mkPruned)}]?.prunedAt`), 2222, "prunedAt phải sống sót qua F5");
    assert.ok(sb2.$eval(`!!cloudLastSyncedMap[${JSON.stringify(mkPruned + "/meta")}]`), "baseline meta của tháng prunedAt phải sống sót qua F5");
    assert.equal(sb2.$eval(`db[${JSON.stringify(mkMerge)}]?.mergeFrom`), 5, "mergeFrom phải sống sót qua F5");
    assert.equal(sb2.$eval(`db[${JSON.stringify(mkMerge)}]?.mergeTo`), 12, "mergeTo phải sống sót qua F5");
    assert.ok(sb2.$eval(`!!cloudLastSyncedMap[${JSON.stringify(mkMerge + "/meta")}]`), "baseline meta của tháng mergeFrom/mergeTo phải sống sót qua F5");
    assert.deepEqual(Array.from(sb2.$eval(`db[${JSON.stringify(mkSplitBM)}]?.mergeSplitBM || []`)), [1, 0, 0, 0, 0, 0, 0, 0, 0]);
    assert.deepEqual(Array.from(sb2.$eval(`db[${JSON.stringify(mkSplitDV)}]?.mergeSplitDV || []`)), [0, 2, 0, 0, 0, 0, 0, 0, 0]);
  } finally {
    sb1.$eval(`fbDb = null; cloudUser = null; cloudServerRole = null;`);
    sb2.$eval(`fbDb = null; cloudUser = null; cloudServerRole = null;`);
    sb1.__clearTimers();
    sb2.__clearTimers();
  }
});

test("Tier-5 Loop-5 (Finding 6): stripDayHeavyDetails tính lại excludedTotal và restoreExcludedCkDvItemToDay giữ tổng/số lượng báo cáo đã nén", () => {
  const sb6 = createM5Sandbox();
  try {
    const d = sb6.createEmptyDay();
    d.ckDvReport = {
      total: 300000,
      count: 2,
      fileName: "ck.xlsx",
      uploadedAt: 100,
      items: [
        { date: "01/08", counterAcc: "", ref: "R1", desc: "CK1", amount: 200000 },
        { date: "01/08", counterAcc: "", ref: "R2", desc: "CK2", amount: 100000 }
      ],
      excludedItems: [
        { date: "01/08", counterAcc: "", ref: "M1", desc: "Manual 1", amount: 50000, manualExcluded: true },
        { date: "01/08", counterAcc: "", ref: "A1", desc: "Auto CRM", amount: 10000, manualExcluded: false },
        { date: "01/08", counterAcc: "", ref: "M2", desc: "Manual 2", amount: 20000, manualExcluded: true }
      ],
      excludedTotal: 80000
    };

    const pr = sb6.pruneDayHeavyDetails(d);
    const prunedDay = pr.day;
    assert.equal(prunedDay.ckDvReport.pruned, true);
    assert.deepEqual(Array.from(prunedDay.ckDvReport.items), []);
    assert.equal(prunedDay.ckDvReport.excludedItems.length, 2);
    assert.equal(prunedDay.ckDvReport.excludedTotal, 70000, "stripDayHeavyDetails phải trừ khoản auto bị xóa khỏi excludedTotal");

    const r1 = sb6.restoreExcludedCkDvItemToDay(prunedDay, 0);
    assert.equal(r1.ok, true);
    assert.equal(prunedDay.ckDvReport.total, 350000, "Khôi phục khoản từ báo cáo đã nén phải cộng vào rep.total (300k + 50k)");
    assert.equal(prunedDay.ckDvReport.count, 3, "Khôi phục khoản từ báo cáo đã nén phải tăng rep.count (2 + 1)");
    assert.equal(prunedDay.ckDvReport.excludedTotal, 20000);
    assert.equal(prunedDay.ckDvReport.pruned, true);

    const r2 = sb6.restoreExcludedCkDvItemToDay(prunedDay, 0);
    assert.equal(r2.ok, true);
    assert.equal(prunedDay.ckDvReport.total, 370000);
    assert.equal(prunedDay.ckDvReport.count, 4);
    assert.equal(prunedDay.ckDvReport.excludedTotal, 0);

    // Đưa lại khoản vừa khôi phục vào danh sách loại trừ trên báo cáo đã nén cũng phải giữ tổng khớp
    const idFirst = sb6.buildCkItemIdMap(prunedDay.ckDvReport.items).get(prunedDay.ckDvReport.items[0]);
    const exBack = sb6.excludeCkDvItemFromDay(prunedDay, idFirst, "Bỏ lại", "QL");
    assert.equal(exBack.ok, true);
    assert.equal(prunedDay.ckDvReport.total, 320000);
    assert.equal(prunedDay.ckDvReport.count, 3);
    assert.equal(prunedDay.ckDvReport.excludedTotal, 50000);
  } finally {
    sb6.__clearTimers();
  }
});

test("Tier-5 Loop-6 (REPRO-1 / Bug 1 / Bug 2 / Probe1B): mergeCkDvReportForManager gộp 3 chiều đối xứng không làm mất tổng hay loại trừ/khôi phục đồng thời và vẫn giữ thay thế file mới", () => {
  const sb6 = createM5Sandbox();
  try {
    const mkItem = (ref, desc, amount) => ({ date: "01/08", counterAcc: "", ref, desc, amount });

    // 1. Challenger 12 Bug 1: báo cáo đã nén + khôi phục RX; Local loại trừ RX, Remote khôi phục MA
    const b1 = sb6.createEmptyDay();
    b1.ckDvReport = {
      total: 300000, count: 2, fileName: "ck.xlsx", uploadedAt: 100, pruned: true,
      items: [mkItem("RX", "RestoredX", 100000)],
      excludedItems: [{ ...mkItem("MA", "ManualA", 50000), manualExcluded: true, reason: "old" }],
      excludedTotal: 50000
    };
    const r1 = JSON.parse(JSON.stringify(b1));
    assert.equal(sb6.restoreExcludedCkDvItemToDay(r1, 0).ok, true);
    r1.ckDvReport.uploadedAt = 200;
    const l1 = JSON.parse(JSON.stringify(b1));
    assert.equal(sb6.excludeCkDvItemFromDay(l1, sb6.buildCkItemIdMap(l1.ckDvReport.items).get(l1.ckDvReport.items[0]), "bo X", "QL1").ok, true);
    l1.ckDvReport.uploadedAt = 150;
    const m1 = sb6.mergeDayThreeWay(b1, l1, r1, false, -1).merged.ckDvReport;
    assert.equal(m1.total, 250000);
    assert.equal(m1.count, 2);
    assert.equal(m1.pruned, true);
    assert.equal(m1.excludedItems.length, 1);
    assert.equal(m1.excludedTotal, 100000);
    assert.deepEqual(m1.items.map(x => x.ref), ["MA"]);

    // 2. Challenger 12 Bug 2: hai bên đồng thời khôi phục hai khoản khác nhau (chưa nén & đã nén)
    const b2 = sb6.createEmptyDay();
    b2.ckDvReport = {
      total: 200000, count: 1, fileName: "ck.xlsx", uploadedAt: 100,
      items: [mkItem("R1", "Keep", 200000)],
      excludedItems: [
        { ...mkItem("MA", "ManualA", 50000), manualExcluded: true, reason: "r1" },
        { ...mkItem("MB", "ManualB", 60000), manualExcluded: true, reason: "r2" }
      ],
      excludedTotal: 110000
    };
    const l2 = JSON.parse(JSON.stringify(b2)); sb6.restoreExcludedCkDvItemToDay(l2, 0); l2.ckDvReport.uploadedAt = 150;
    const r2 = JSON.parse(JSON.stringify(b2)); sb6.restoreExcludedCkDvItemToDay(r2, 1); r2.ckDvReport.uploadedAt = 200;
    const m2 = sb6.mergeDayThreeWay(b2, l2, r2, false, -1).merged.ckDvReport;
    assert.equal(m2.total, 310000);
    assert.equal(m2.count, 3);
    assert.equal(m2.excludedItems.length, 0);
    assert.deepEqual(m2.items.map(x => x.ref).sort(), ["MA", "MB", "R1"]);

    const b2p = JSON.parse(JSON.stringify(b2));
    b2p.ckDvReport.pruned = true; b2p.ckDvReport.items = []; b2p.ckDvReport.total = 300000; b2p.ckDvReport.count = 2;
    const l2p = JSON.parse(JSON.stringify(b2p)); sb6.restoreExcludedCkDvItemToDay(l2p, 0); l2p.ckDvReport.uploadedAt = 150;
    const r2p = JSON.parse(JSON.stringify(b2p)); sb6.restoreExcludedCkDvItemToDay(r2p, 1); r2p.ckDvReport.uploadedAt = 200;
    const m2p = sb6.mergeDayThreeWay(b2p, l2p, r2p, false, -1).merged.ckDvReport;
    assert.equal(m2p.total, 410000);
    assert.equal(m2p.count, 4);
    assert.equal(m2p.excludedItems.length, 0);
    assert.equal(m2p.pruned, true);

    // 3. Challenger 11 REPRO-1: F1-ATK-1, F1-ATK-2, F1-ATK-3, same-ms rUp === lUp, & Reviewer 5 Probe1B
    const bA = sb6.createEmptyDay();
    bA.ckDvReport = {
      total: 350000, count: 2, fileName: "ck.xlsx", uploadedAt: 50,
      items: [mkItem("R1", "CK1", 200000), mkItem("R2", "CK2", 150000)],
      excludedItems: [
        { ...mkItem("M0", "Keep0", 10000), manualExcluded: true, reason: "k" },
        { ...mkItem("AD", "Auto", 5000), manualExcluded: false }
      ],
      excludedTotal: 15000
    };
    const lAtk1 = JSON.parse(JSON.stringify(bA));
    sb6.excludeCkDvItemFromDay(lAtk1, sb6.buildCkItemIdMap(lAtk1.ckDvReport.items).get(lAtk1.ckDvReport.items[1]), "bo2", "QL_A");
    lAtk1.ckDvReport.uploadedAt = 700;
    const lAtk1Pruned = sb6.stripDayHeavyDetails(lAtk1).day;
    const rAtk1 = JSON.parse(JSON.stringify(bA));
    sb6.excludeCkDvItemFromDay(rAtk1, sb6.buildCkItemIdMap(rAtk1.ckDvReport.items).get(rAtk1.ckDvReport.items[0]), "bo1", "QL_B");
    rAtk1.ckDvReport.uploadedAt = 600;

    // F1-ATK-1 (lUp > rUp & localJustPruned) + Probe1B
    const resAtk1 = sb6.mergeDayThreeWay(bA, lAtk1Pruned, rAtk1, false, -1).merged.ckDvReport;
    assert.equal(resAtk1.total, 0);
    assert.equal(resAtk1.count, 0);
    assert.equal(resAtk1.pruned, true);
    assert.deepEqual(Array.from(resAtk1.items), []);
    assert.equal(resAtk1.excludedTotal, 360000);

    // F1-ATK-2 (unpruned restore + remote exclude)
    const lAtk2 = JSON.parse(JSON.stringify(bA));
    sb6.restoreExcludedCkDvItemToDay(lAtk2, 0);
    lAtk2.ckDvReport.uploadedAt = 600;
    const rAtk2 = JSON.parse(JSON.stringify(bA));
    sb6.excludeCkDvItemFromDay(rAtk2, sb6.buildCkItemIdMap(rAtk2.ckDvReport.items).get(rAtk2.ckDvReport.items[1]), "bo2", "QL_B");
    rAtk2.ckDvReport.uploadedAt = 700;
    const resAtk2 = sb6.mergeDayThreeWay(bA, lAtk2, rAtk2, false, -1).merged.ckDvReport;
    assert.equal(resAtk2.total, 210000);
    assert.equal(resAtk2.count, 2);
    assert.deepEqual(resAtk2.items.map(x => x.desc).sort(), ["CK1", "Keep0"]);
    assert.equal(resAtk2.excludedItems.length, 2);

    // F1-ATK-3 (remote already pruned rUp > lUp, local exclude + prune)
    const rAtk3 = sb6.stripDayHeavyDetails(rAtk1).day;
    rAtk3.ckDvReport.uploadedAt = 800;
    const lAtk3 = JSON.parse(JSON.stringify(lAtk1Pruned));
    lAtk3.ckDvReport.uploadedAt = 650;
    const resAtk3 = sb6.mergeDayThreeWay(bA, lAtk3, rAtk3, false, -1).merged.ckDvReport;
    assert.equal(resAtk3.total, 0);
    assert.equal(resAtk3.count, 0);
    assert.equal(resAtk3.excludedTotal, 360000);

    // Same-ms rUp === lUp (excluded khác nhau & loại trừ trùng 1 khoản chỉ trừ 1 lần)
    const lEq = JSON.parse(JSON.stringify(bA));
    sb6.excludeCkDvItemFromDay(lEq, sb6.buildCkItemIdMap(lEq.ckDvReport.items).get(lEq.ckDvReport.items[1]), "bo2", "QL_A");
    lEq.ckDvReport.uploadedAt = 500;
    const rEq = JSON.parse(JSON.stringify(bA));
    sb6.excludeCkDvItemFromDay(rEq, sb6.buildCkItemIdMap(rEq.ckDvReport.items).get(rEq.ckDvReport.items[0]), "bo1", "QL_B");
    rEq.ckDvReport.uploadedAt = 500;
    const resEq = sb6.mergeDayThreeWay(bA, lEq, rEq, false, -1).merged.ckDvReport;
    assert.equal(resEq.total, 0);
    assert.equal(resEq.count, 0);
    assert.equal(resEq.excludedTotal, 365000);

    // Cả hai cùng loại trừ đúng 1 khoản R1 -> chỉ trừ 200000 đúng 1 lần
    const lDupEx = JSON.parse(JSON.stringify(bA));
    sb6.excludeCkDvItemFromDay(lDupEx, sb6.buildCkItemIdMap(lDupEx.ckDvReport.items).get(lDupEx.ckDvReport.items[0]), "L", "QL_A");
    lDupEx.ckDvReport.uploadedAt = 500;
    const rDupEx = JSON.parse(JSON.stringify(bA));
    sb6.excludeCkDvItemFromDay(rDupEx, sb6.buildCkItemIdMap(rDupEx.ckDvReport.items).get(rDupEx.ckDvReport.items[0]), "R", "QL_B");
    rDupEx.ckDvReport.uploadedAt = 500;
    const resDupEx = sb6.mergeDayThreeWay(bA, lDupEx, rDupEx, false, -1).merged.ckDvReport;
    assert.equal(resDupEx.total, 150000);
    assert.equal(resDupEx.count, 1);

    // 4. Nạp file mới thay hẳn (!pruned, fileName mới): bản uploadedAt mới hơn vẫn thắng trọn vẹn
    const rNewFile = {
      total: 900000, count: 1, fileName: "ck_moi.xlsx", uploadedAt: 999,
      items: [mkItem("NEW1", "Moi", 900000)], excludedItems: [], excludedTotal: 0
    };
    const resReplace = sb6.mergeDayThreeWay(bA, lAtk2, { ...sb6.createEmptyDay(), ckDvReport: rNewFile }, false, -1).merged.ckDvReport;
    assert.equal(resReplace.fileName, "ck_moi.xlsx");
    assert.equal(resReplace.total, 900000);
    assert.equal(resReplace.count, 1);
  } finally {
    sb6.__clearTimers();
  }
});

test("Tier-5 Loop-6 (Bug 3): dedupeCkDvReportItems giữ nguyên tổng & số lượng đã nén khi gỡ khoản trùng trên báo cáo pruned", () => {
  const sb6 = createM5Sandbox();
  try {
    const dPruned = sb6.createEmptyDay();
    dPruned.ckDvReport = {
      total: 300000,
      count: 3,
      fileName: "ck.xlsx",
      uploadedAt: 100,
      pruned: true,
      items: [
        { date: "01/08", counterAcc: "", ref: "FT999999", desc: "Dup1", amount: 50000 },
        { date: "01/08", counterAcc: "", ref: "FT999999", desc: "Dup2", amount: 50000 }
      ],
      excludedItems: [],
      excludedTotal: 0
    };
    const res = sb6.dedupeCkDvReportItems(dPruned);
    assert.equal(res.removed, 1);
    assert.equal(res.removedAmt, 50000);
    assert.equal(dPruned.ckDvReport.total, 250000, "Phải giữ 200.000đ đã nén + 50.000đ còn lại");
    assert.equal(dPruned.ckDvReport.count, 2, "Phải giữ 1 khoản đã nén + 1 khoản giữ lại");
    assert.equal(dPruned.ckDvReport.items.length, 1);

    // Báo cáo chưa nén vẫn tính từ kept như bình thường
    const dUnpruned = sb6.createEmptyDay();
    dUnpruned.ckDvReport = {
      total: 100000,
      count: 2,
      fileName: "ck.xlsx",
      uploadedAt: 100,
      items: [
        { date: "01/08", counterAcc: "", ref: "FT888888", desc: "Dup1", amount: 50000 },
        { date: "01/08", counterAcc: "", ref: "FT888888", desc: "Dup2", amount: 50000 }
      ],
      excludedItems: [],
      excludedTotal: 0
    };
    const res2 = sb6.dedupeCkDvReportItems(dUnpruned);
    assert.equal(res2.removed, 1);
    assert.equal(dUnpruned.ckDvReport.total, 50000);
    assert.equal(dUnpruned.ckDvReport.count, 1);
  } finally {
    sb6.__clearTimers();
  }
});

test("Tier-5 Loop-6 (Challenger 13 REPRO-1A/1B/1C + P1C_DIFF_DESC): mergeCkDvReportForManager xử lý dedupe khác desc/TKĐƯ, báo cáo đã nén, thay file mới và trùng excludedItems", () => {
  const sb6 = createM5Sandbox();
  try {
    const mkItem = (ref, desc, amount, counterAcc = "") => ({ date: "01/08", counterAcc, ref, desc, amount });

    // REPRO-1A_1: unpruned diff-counterAcc dedupe vs remote exclude
    const b1 = sb6.createEmptyDay();
    b1.ckDvReport = { total: 200000, count: 3, fileName: "ck.xlsx", uploadedAt: 100, items: [mkItem("FT999999", "CK1", 50000, "TK1"), mkItem("FT999999", "CK1", 50000, "TK2"), mkItem("FT333333", "Keep", 100000)], excludedItems: [], excludedTotal: 0 };
    const l1 = JSON.parse(JSON.stringify(b1)); sb6.dedupeCkDvReportItems(l1);
    const r1 = JSON.parse(JSON.stringify(b1)); sb6.excludeCkDvItemFromDay(r1, sb6.buildCkItemIdMap(r1.ckDvReport.items).get(r1.ckDvReport.items[2]), "bo", "QL_B"); r1.ckDvReport.uploadedAt = 200;
    const m1 = sb6.mergeDayThreeWay(b1, l1, r1, false, -1).merged.ckDvReport;
    assert.equal(m1.total, 50000);
    assert.equal(m1.count, 1);
    assert.equal(m1.items.length, 1);
    assert.equal(m1.excludedItems.length, 1);

    // ATK-1.1B: local diff-desc dedupe (lUp=300) vs remote restore (rUp=200)
    const b1b = sb6.createEmptyDay();
    b1b.ckDvReport = { total: 150000, count: 3, fileName: "ck.xlsx", uploadedAt: 100, items: [mkItem("FT999999", "CK1", 50000, "TK1"), mkItem("FT999999", "CK2", 50000, "TK2"), mkItem("FT333333", "Keep", 50000)], excludedItems: [{ ...mkItem("MA", "ManualA", 30000), manualExcluded: true, reason: "r" }], excludedTotal: 30000 };
    const l1b = JSON.parse(JSON.stringify(b1b)); sb6.dedupeCkDvReportItems(l1b); l1b.ckDvReport.uploadedAt = 300;
    const r1b = JSON.parse(JSON.stringify(b1b)); sb6.restoreExcludedCkDvItemToDay(r1b, 0); r1b.ckDvReport.uploadedAt = 200;
    const m1b = sb6.mergeDayThreeWay(b1b, l1b, r1b, false, -1).merged.ckDvReport;
    assert.equal(m1b.total, 130000);
    assert.equal(m1b.count, 3);
    assert.equal(m1b.excludedItems.length, 0);

    // Reviewer 6 P1C_DIFF_DESC: unpruned diff-desc dedupe vs remote exclude (rUp > lUp)
    const b1c = sb6.createEmptyDay();
    b1c.ckDvReport = { total: 300000, count: 3, fileName: "ck.xlsx", uploadedAt: 100, items: [mkItem("FT111111", "DupA", 50000), mkItem("FT111111", "DupB", 50000), mkItem("R3", "Keep", 200000)], excludedItems: [], excludedTotal: 0 };
    const l1c = JSON.parse(JSON.stringify(b1c)); sb6.dedupeCkDvReportItems(l1c);
    const r1c = JSON.parse(JSON.stringify(b1c)); sb6.excludeCkDvItemFromDay(r1c, sb6.buildCkItemIdMap(r1c.ckDvReport.items).get(r1c.ckDvReport.items[2]), "bo", "QL"); r1c.ckDvReport.uploadedAt = 200;
    const m1c = sb6.mergeDayThreeWay(b1c, l1c, r1c, false, -1).merged.ckDvReport;
    assert.equal(m1c.total, 50000);
    assert.equal(m1c.count, 1);
    assert.deepEqual(m1c.items.map(x => x.desc), ["DupA"]);
    assert.deepEqual(m1c.excludedItems.map(x => x.desc), ["Keep"]);

    // REPRO-1A_2: pruned same-sigEx & diff-desc dedupe vs remote restore
    for (const d2Label of ["Dup", "Dup2"]) {
      const b2 = sb6.createEmptyDay();
      b2.ckDvReport = { total: 300000, count: 3, fileName: "ck.xlsx", uploadedAt: 100, pruned: true, items: [mkItem("FT999999", "Dup", 50000), mkItem("FT999999", d2Label, 50000)], excludedItems: [{ ...mkItem("MA", "ManualA", 60000), manualExcluded: true, reason: "r" }], excludedTotal: 60000 };
      const l2 = JSON.parse(JSON.stringify(b2)); sb6.dedupeCkDvReportItems(l2);
      const r2 = JSON.parse(JSON.stringify(b2)); sb6.restoreExcludedCkDvItemToDay(r2, 0); r2.ckDvReport.uploadedAt = 200;
      const m2 = sb6.mergeDayThreeWay(b2, l2, r2, false, -1).merged.ckDvReport;
      assert.equal(m2.total, 310000);
      assert.equal(m2.count, 3);
      assert.equal(m2.items.length, 2);
      assert.equal(m2.excludedItems.length, 0);
    }

    // REPRO-1A_3: local prune vs remote dedupe (6+ char ref)
    const b3 = sb6.createEmptyDay();
    b3.ckDvReport = { total: 100000, count: 2, fileName: "ck.xlsx", uploadedAt: 100, items: [mkItem("FT123456", "Dup", 50000), mkItem("FT123456", "Dup", 50000)], excludedItems: [], excludedTotal: 0 };
    const l3 = sb6.stripDayHeavyDetails(JSON.parse(JSON.stringify(b3))).day;
    const r3 = JSON.parse(JSON.stringify(b3)); sb6.dedupeCkDvReportItems(r3);
    const m3 = sb6.mergeDayThreeWay(b3, l3, r3, false, -1).merged.ckDvReport;
    assert.equal(m3.total, 50000);
    assert.equal(m3.count, 1);
    assert.equal(m3.pruned, true);

    // REPRO-1B_1 (ATK-1.3C): fresh unpruned upload supersedes pruned base + concurrent restore
    const b4 = sb6.createEmptyDay();
    b4.ckDvReport = { total: 200000, count: 1, fileName: "ck_old.xlsx", uploadedAt: 100, pruned: true, items: [], excludedItems: [{ ...mkItem("MA", "ManualA", 50000), manualExcluded: true, reason: "r" }], excludedTotal: 50000 };
    const l4 = JSON.parse(JSON.stringify(b4)); sb6.restoreExcludedCkDvItemToDay(l4, 0); l4.ckDvReport.uploadedAt = 200;
    const r4 = sb6.createEmptyDay();
    r4.ckDvReport = { total: 900000, count: 1, fileName: "ck_new.xlsx", uploadedAt: 500, pruned: false, items: [mkItem("NEW1", "Fresh", 900000)], excludedItems: [], excludedTotal: 0 };
    const m4 = sb6.mergeDayThreeWay(b4, l4, r4, false, -1).merged.ckDvReport;
    assert.equal(m4.pruned, false);
    assert.equal(m4.items.length, 1);
    assert.equal(m4.total, 900000);

    // REPRO-1B_2 (ATK-1.3D): fresh replacement upload does not inherit excludedItems from obsolete old file
    const b5 = sb6.createEmptyDay();
    b5.ckDvReport = { total: 350000, count: 2, fileName: "ck_old.xlsx", uploadedAt: 100, items: [mkItem("R1", "Old1", 200000), mkItem("R2", "Old2", 150000)], excludedItems: [], excludedTotal: 0 };
    const l5 = JSON.parse(JSON.stringify(b5)); sb6.excludeCkDvItemFromDay(l5, sb6.buildCkItemIdMap(l5.ckDvReport.items).get(l5.ckDvReport.items[0]), "bo", "QL1"); l5.ckDvReport.uploadedAt = 200;
    const l5p = sb6.stripDayHeavyDetails(l5).day;
    const r5 = sb6.createEmptyDay();
    r5.ckDvReport = { total: 900000, count: 1, fileName: "ck_new.xlsx", uploadedAt: 500, items: [mkItem("NEW1", "Fresh", 900000)], excludedItems: [], excludedTotal: 0 };
    const m5 = sb6.mergeDayThreeWay(b5, l5p, r5, false, -1).merged.ckDvReport;
    assert.equal(m5.fileName, "ck_new.xlsx");
    assert.equal(m5.total, 900000);
    assert.equal(m5.excludedItems.length, 0);
    assert.equal(m5.excludedTotal, 0);

    // REPRO-1C_1 (ATK-1.2): duplicate sigEx in manualExcluded restored concurrently on different reasons
    const b6 = sb6.createEmptyDay();
    b6.ckDvReport = { total: 200000, count: 1, fileName: "ck.xlsx", uploadedAt: 100, items: [mkItem("R1", "Main", 200000)], excludedItems: [{ ...mkItem("", "Dup", 50000), manualExcluded: true, reason: "rA" }, { ...mkItem("", "Dup", 50000), manualExcluded: true, reason: "rB" }], excludedTotal: 100000 };
    const l6 = JSON.parse(JSON.stringify(b6)); sb6.restoreExcludedCkDvItemToDay(l6, 0); l6.ckDvReport.uploadedAt = 150;
    const r6 = JSON.parse(JSON.stringify(b6)); sb6.restoreExcludedCkDvItemToDay(r6, 1); r6.ckDvReport.uploadedAt = 200;
    const m6 = sb6.mergeDayThreeWay(b6, l6, r6, false, -1).merged.ckDvReport;
    assert.equal(m6.total, 300000);
    assert.equal(m6.count, 3);
    assert.equal(m6.excludedItems.length, 0);

    // REPRO-1C_2: same-fileName re-upload increasing duplicate item multiplicity vs concurrent exclude
    const b7 = sb6.createEmptyDay();
    b7.ckDvReport = { total: 80000, count: 2, fileName: "ck.xlsx", uploadedAt: 100, items: [mkItem("", "Nop", 50000), mkItem("R2", "Keep", 30000)], excludedItems: [], excludedTotal: 0 };
    const l7 = JSON.parse(JSON.stringify(b7)); sb6.excludeCkDvItemFromDay(l7, sb6.buildCkItemIdMap(l7.ckDvReport.items).get(l7.ckDvReport.items[1]), "bo", "QL1"); l7.ckDvReport.uploadedAt = 200;
    const r7 = sb6.createEmptyDay();
    r7.ckDvReport = { total: 130000, count: 3, fileName: "ck.xlsx", uploadedAt: 500, items: [mkItem("", "Nop", 50000), mkItem("", "Nop", 50000), mkItem("R2", "Keep", 30000)], excludedItems: [], excludedTotal: 0 };
    const m7 = sb6.mergeDayThreeWay(b7, l7, r7, false, -1).merged.ckDvReport;
    assert.ok(m7.total >= 100000);
    assert.equal(m7.total, 130000);
    assert.equal(m7.count, 3);
  } finally {
    sb6.__clearTimers();
  }
});

test("Tier-5 Loop-8 (Challenger 15 REPRO-1A..1D, REPRO-2 & Challenger 16 REPRO-3): merge pruned gộp thêm, multi-group pre-prune dedupe, dedupe-vs-exclude, same-file disjoint replace, cardPool 3-way/overlay sync & Escape modal stack", () => {
  const sb8 = createM5Sandbox();
  try {
    const mkItem = (ref, desc, amount, counterAcc = "") => ({ date: "01/08", counterAcc, ref, desc, amount });

    // C15 REPRO-1A (ATK-B3a & ATK-B3b): pruned [Gộp thêm] vs concurrent restore / exclude (both directions)
    const b3a = sb8.createEmptyDay();
    b3a.ckDvReport = {
      total: 500000, count: 3, fileName: "ck_old.xlsx", uploadedAt: 100, pruned: true,
      items: [], excludedItems: [{ ...mkItem("MA", "ManualA", 50000), manualExcluded: true, reason: "r" }], excludedTotal: 50000
    };
    const l3a = JSON.parse(JSON.stringify(b3a));
    l3a.ckDvReport = {
      total: 600000, count: 4, fileName: "ck_old.xlsx + extra.csv", uploadedAt: 500, pruned: true,
      items: [mkItem("FT900001", "Extra1", 100000)],
      excludedItems: JSON.parse(JSON.stringify(b3a.ckDvReport.excludedItems)), excludedTotal: 50000
    };
    const r3a = JSON.parse(JSON.stringify(b3a));
    sb8.restoreExcludedCkDvItemToDay(r3a, 0);
    r3a.ckDvReport.uploadedAt = 200;
    const m3a = sb8.mergeDayThreeWay(b3a, l3a, r3a, false, -1).merged.ckDvReport;
    assert.equal(m3a.total, 650000);
    assert.equal(m3a.count, 5);
    assert.equal(m3a.excludedItems.length, 0);
    assert.equal(m3a.pruned, true);
    // Symmetric direction (remote uploaded supplemental, local restored MA)
    const m3aSym = sb8.mergeDayThreeWay(b3a, r3a, l3a, false, -1).merged.ckDvReport;
    assert.equal(m3aSym.total, 650000);
    assert.equal(m3aSym.count, 5);
    assert.equal(m3aSym.excludedItems.length, 0);

    const b3b = sb8.createEmptyDay();
    b3b.ckDvReport = {
      total: 500000, count: 3, fileName: "ck_old.xlsx", uploadedAt: 100, pruned: true,
      items: [mkItem("RX", "RestoredX", 50000)], excludedItems: [], excludedTotal: 0
    };
    const l3b = JSON.parse(JSON.stringify(b3b));
    l3b.ckDvReport = {
      total: 600000, count: 4, fileName: "ck_old.xlsx + extra.csv", uploadedAt: 500, pruned: true,
      items: [mkItem("FT900001", "Extra1", 100000)], excludedItems: [], excludedTotal: 0
    };
    const r3b = JSON.parse(JSON.stringify(b3b));
    sb8.excludeCkDvItemFromDay(r3b, sb8.buildCkItemIdMap(r3b.ckDvReport.items).get(r3b.ckDvReport.items[0]), "bo", "QL");
    r3b.ckDvReport.uploadedAt = 200;
    const m3b = sb8.mergeDayThreeWay(b3b, l3b, r3b, false, -1).merged.ckDvReport;
    assert.equal(m3b.total, 550000);
    assert.equal(m3b.count, 3);
    assert.equal(m3b.excludedItems.length, 1);
    assert.equal(m3b.excludedTotal, 50000);
    assert.equal(m3b.pruned, true);

    // C15 REPRO-1B (ATK-B1): multi-group pre-prune dedupe when Remote excluded one twin
    const b1b = sb8.createEmptyDay();
    b1b.ckDvReport = {
      total: 160000, count: 4, fileName: "ck.xlsx", uploadedAt: 100,
      items: [mkItem("FT111111", "A", 50000, "TK1"), mkItem("FT111111", "B", 50000, "TK2"), mkItem("FT222222", "C", 30000, "TK1"), mkItem("FT222222", "D", 30000, "TK2")],
      excludedItems: [], excludedTotal: 0
    };
    const l1b = JSON.parse(JSON.stringify(b1b)); sb8.dedupeCkDvReportItems(l1b);
    const l1bp = sb8.stripDayHeavyDetails(l1b).day;
    const r1b = JSON.parse(JSON.stringify(b1b));
    sb8.excludeCkDvItemFromDay(r1b, sb8.buildCkItemIdMap(r1b.ckDvReport.items).get(r1b.ckDvReport.items[0]), "bo", "QL");
    r1b.ckDvReport.uploadedAt = 200;
    const m1b = sb8.mergeDayThreeWay(b1b, l1bp, r1b, false, -1).merged.ckDvReport;
    assert.equal(m1b.total, 80000);
    assert.equal(m1b.count, 2);
    assert.equal(m1b.excludedItems.length, 1);
    assert.equal(m1b.pruned, true);

    // C15 REPRO-1C (ATK-B2): Local dedupes B while Remote manually excludes A -> B survives
    const b1c = sb8.createEmptyDay();
    b1c.ckDvReport = {
      total: 100000, count: 2, fileName: "ck.xlsx", uploadedAt: 100,
      items: [mkItem("FT111111", "A", 50000, "TK1"), mkItem("FT111111", "B", 50000, "TK2")],
      excludedItems: [], excludedTotal: 0
    };
    const l1c = JSON.parse(JSON.stringify(b1c)); sb8.dedupeCkDvReportItems(l1c);
    const r1c = JSON.parse(JSON.stringify(b1c));
    sb8.excludeCkDvItemFromDay(r1c, sb8.buildCkItemIdMap(r1c.ckDvReport.items).get(r1c.ckDvReport.items[0]), "bo", "QL");
    r1c.ckDvReport.uploadedAt = 200;
    const m1c = sb8.mergeDayThreeWay(b1c, l1c, r1c, false, -1).merged.ckDvReport;
    assert.equal(m1c.total, 50000);
    assert.equal(m1c.count, 1);
    assert.deepEqual(Array.from(m1c.items.map(x => x.desc)), ["B"]);
    assert.deepEqual(Array.from(m1c.excludedItems.map(x => x.desc)), ["A"]);

    // C15 REPRO-1D (ATK-B4): same-fileName completely disjoint replacement upload vs pruned local
    const b1d = sb8.createEmptyDay();
    b1d.ckDvReport = {
      total: 350000, count: 2, fileName: "SaoKe.xlsx", uploadedAt: 100,
      items: [mkItem("OLD1", "Old1", 200000), mkItem("OLD2", "Old2", 150000)], excludedItems: [], excludedTotal: 0
    };
    const l1d = JSON.parse(JSON.stringify(b1d));
    sb8.excludeCkDvItemFromDay(l1d, sb8.buildCkItemIdMap(l1d.ckDvReport.items).get(l1d.ckDvReport.items[0]), "bo", "QL");
    l1d.ckDvReport.uploadedAt = 200;
    const l1dp = sb8.stripDayHeavyDetails(l1d).day;
    const r1d = JSON.parse(JSON.stringify(b1d));
    r1d.ckDvReport = {
      total: 900000, count: 1, fileName: "SaoKe.xlsx", uploadedAt: 500,
      items: [mkItem("NEW1", "NewA", 900000)], excludedItems: [], excludedTotal: 0
    };
    const m1d = sb8.mergeDayThreeWay(b1d, l1dp, r1d, false, -1).merged.ckDvReport;
    assert.equal(m1d.total, 900000);
    assert.equal(m1d.count, 1);
    assert.equal(m1d.pruned, false);
    assert.equal(m1d.items.length, 1);
    assert.equal(m1d.excludedItems.length, 0);

    // C15 REPRO-2 (ATK-E1): cardPool owner/ownerName preserved in 3-way day merge, shared slice merge & applySharedOverlayToDay
    const b2 = sb8.createEmptyDay();
    b2.vals.onepay[0] = 120000;
    b2.cardItems = [{ id: "cid_1", key: "onepay", staffIdx: 0, amount: 120000, detail: "ONEPAY" }];
    b2.cardPool = [{ id: "cid_1", key: "onepay", owner: 0, ownerName: "NV1", amount: 120000, detail: "ONEPAY" }];
    const l2 = JSON.parse(JSON.stringify(b2));
    l2.vals.onepay[0] = 0; l2.vals.onepay[1] = 120000;
    l2.cardItems[0].staffIdx = 1;
    l2.cardPool[0].owner = 1; l2.cardPool[0].ownerName = "Lan";
    const r2 = JSON.parse(JSON.stringify(b2));
    r2.vals.erp[2] = 500000;
    r2.cardPool.push({ id: "cid_2", key: "vnpay", owner: 2, ownerName: "Mai", amount: 80000, detail: "VNPAY" });
    const m2 = sb8.mergeDayThreeWay(b2, l2, r2, false, -1).merged;
    assert.equal(m2.cardItems[0].staffIdx, 1);
    assert.equal(m2.cardPool.find(x => x.id === "cid_1").owner, 1);
    assert.equal(m2.cardPool.find(x => x.id === "cid_1").ownerName, "Lan");
    assert.ok(m2.cardPool.some(x => x.id === "cid_2"));
    const s2 = sb8.mergeSharedDaySliceThreeWay(b2, l2, r2, false, -1).merged;
    assert.equal(s2.cardPool.find(x => x.id === "cid_1").owner, 1);
    assert.equal(s2.cardPool.find(x => x.id === "cid_1").ownerName, "Lan");
    const ovDay = JSON.parse(JSON.stringify(b2));
    const ovRes = sb8.applySharedOverlayToDay(ovDay, {
      payload: JSON.stringify({ cardPool: l2.cardPool, cardItems: l2.cardItems }),
      byManager: true, updatedAt: 999
    });
    assert.equal(ovRes.applied, true);
    assert.equal(ovRes.day.cardPool[0].owner, 1);
    assert.equal(ovRes.day.cardPool[0].ownerName, "Lan");

    // C16 REPRO-3: Escape closes stacked #regionResetPwModal before #cloudSyncModal and closes 4 standalone modals
    sb8.document.getElementById("cloudSyncModal").classList.add("open");
    sb8.document.getElementById("regionResetPwModal").classList.add("open");
    sb8.document.dispatchEvent(new sb8.KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    assert.equal(sb8.document.getElementById("regionResetPwModal").classList.contains("open"), false);
    assert.equal(sb8.document.getElementById("cloudSyncModal").classList.contains("open"), true);
    sb8.document.dispatchEvent(new sb8.KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    assert.equal(sb8.document.getElementById("cloudSyncModal").classList.contains("open"), false);

    for (const [openFn, id] of [
      ["openBankReconcileModal", "bankReconcileModal"],
      ["openCardReconcileModal", "cardReconcileModal"],
      ["openConflictCenter", "conflictCenterModal"]
    ]) {
      sb8[openFn]();
      assert.equal(sb8.document.getElementById(id).classList.contains("open"), true);
      sb8.document.dispatchEvent(new sb8.KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
      assert.equal(sb8.document.getElementById(id).classList.contains("open"), false, `Escape must close ${id}`);
    }
    sb8.$eval(`{
      let el = document.getElementById("monthStaffReviewModal");
      if (!el) { el = document.createElement("div"); el.id = "monthStaffReviewModal"; el.className = "modal-backdrop no-print"; document.body.appendChild(el); }
      el.classList.add("open");
    }`);
    sb8.document.dispatchEvent(new sb8.KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    assert.equal(sb8.document.getElementById("monthStaffReviewModal").classList.contains("open"), false);
  } finally {
    sb8.__clearTimers();
  }
});

test("Tier-5 Loop-9 (C17 REPRO-1..3 & C18 REPRO-2/3/4A): ckDv restore-then-dedupe, pruned gộp thêm + items[], cardItems/vals concurrent reassign & poolOnly claim, Escape z-index stack & Excel audit split parity", () => {
  const sb9 = createM5Sandbox();
  try {
    const mk = (ref, desc, amount, counterAcc = "TK1") => ({ date: "01/08", counterAcc, ref, desc, amount });

    // 1. C18 REPRO-2: pruned [Gộp thêm] vs concurrent restore preserves items[] in both directions & timestamp orders; concurrent dual [Gộp thêm] merges non-overlapping items
    const bPruned = sb9.createEmptyDay();
    bPruned.ckDvReport = {
      total: 500000, count: 3, fileName: "ck_old.xlsx", uploadedAt: 100, pruned: true, items: [],
      excludedItems: [{ ...mk("RX", "RestoredX", 50000, ""), manualExcluded: true, reason: "r" }], excludedTotal: 50000
    };
    for (const [upApp, upRest] of [[500, 200], [200, 500]]) {
      const lApp = JSON.parse(JSON.stringify(bPruned));
      lApp.ckDvReport = {
        total: 600000, count: 4, fileName: "ck_old.xlsx + extra.csv", uploadedAt: upApp, pruned: true,
        items: [mk("FT900001", "Extra1", 100000, "")],
        excludedItems: JSON.parse(JSON.stringify(bPruned.ckDvReport.excludedItems)), excludedTotal: 50000
      };
      const rRest = JSON.parse(JSON.stringify(bPruned));
      sb9.restoreExcludedCkDvItemToDay(rRest, 0);
      rRest.ckDvReport.uploadedAt = upRest;
      for (const [a, b] of [[lApp, rRest], [rRest, lApp]]) {
        const res = sb9.mergeDayThreeWay(bPruned, a, b, false, -1).merged.ckDvReport;
        assert.equal(res.total, 650000);
        assert.equal(res.count, 5);
        assert.equal(res.pruned, true);
        assert.equal(res.excludedItems.length, 0);
        assert.deepEqual(Array.from(res.items.map(x => x.ref)).sort(), ["FT900001", "RX"]);
      }
    }

    const lDual1 = JSON.parse(JSON.stringify(bPruned));
    lDual1.ckDvReport = {
      total: 600000, count: 4, fileName: "ck_old.xlsx + extra1.csv", uploadedAt: 400, pruned: true,
      items: [mk("FT1", "E1", 100000, "")],
      excludedItems: JSON.parse(JSON.stringify(bPruned.ckDvReport.excludedItems)), excludedTotal: 50000
    };
    const rDual2 = JSON.parse(JSON.stringify(bPruned));
    rDual2.ckDvReport = {
      total: 700000, count: 4, fileName: "ck_old.xlsx + extra2.csv", uploadedAt: 500, pruned: true,
      items: [mk("FT2", "E2", 200000, "")],
      excludedItems: JSON.parse(JSON.stringify(bPruned.ckDvReport.excludedItems)), excludedTotal: 50000
    };
    const mDual = sb9.mergeDayThreeWay(bPruned, lDual1, rDual2, false, -1).merged.ckDvReport;
    assert.equal(mDual.total, 800000);
    assert.equal(mDual.count, 5);
    assert.equal(mDual.pruned, true);
    assert.deepEqual(Array.from(mDual.items.map(x => x.ref)).sort(), ["FT1", "FT2"]);

    const lDualOverlap = JSON.parse(JSON.stringify(bPruned));
    lDualOverlap.ckDvReport = {
      total: 800000, count: 5, fileName: "ck_old.xlsx + extra_ov.csv", uploadedAt: 600, pruned: true,
      items: [mk("FT1", "E1", 100000, ""), mk("FT2", "E2", 200000, "")],
      excludedItems: JSON.parse(JSON.stringify(bPruned.ckDvReport.excludedItems)), excludedTotal: 50000
    };
    const mDualOv = sb9.mergeDayThreeWay(bPruned, lDualOverlap, rDual2, false, -1).merged.ckDvReport;
    assert.equal(mDualOv.total, 800000);
    assert.equal(mDualOv.count, 5);
    assert.deepEqual(Array.from(mDualOv.items.map(x => x.ref)).sort(), ["FT1", "FT2"]);

    // 2. C17 REPRO-1: restore-then-dedupe never resurrects deduped duplicate (unpruned, pruned, swapped & identical-sig)
    for (const sameSig of [false, true]) {
      for (const prunedSide of [false, true]) {
        const bRd = sb9.createEmptyDay();
        const itA = mk("FT111111", "A", 50000, "TK1");
        const itB = sameSig ? mk("FT111111", "A", 50000, "TK1") : mk("FT111111", "B", 50000, "TK2");
        const itC = mk("FT222222", "C", 30000, "TK1");
        bRd.ckDvReport = {
          total: 80000, count: 2, fileName: "ck.xlsx", uploadedAt: 100,
          items: [itA, itC],
          excludedItems: [{ ...itB, manualExcluded: true, reason: "r", excludedAt: 101 }], excludedTotal: 50000
        };
        let lRd = JSON.parse(JSON.stringify(bRd));
        sb9.restoreExcludedCkDvItemToDay(lRd, 0);
        sb9.dedupeCkDvReportItems(lRd);
        if (prunedSide) lRd = sb9.stripDayHeavyDetails(lRd).day;
        const rRd = JSON.parse(JSON.stringify(bRd));
        sb9.excludeCkDvItemFromDay(rRd, sb9.buildCkItemIdMap(rRd.ckDvReport.items).get(rRd.ckDvReport.items[1]), "rC", "QL");
        for (const [sL, sR] of [[lRd, rRd], [rRd, lRd]]) {
          const merged = sb9.mergeDayThreeWay(bRd, sL, sR, false, -1).merged.ckDvReport;
          assert.equal(merged.total, 50000, `sameSig=${sameSig}, pruned=${prunedSide}`);
          assert.equal(merged.count, 1);
          assert.equal(merged.pruned, prunedSide);
          assert.deepEqual(Array.from(merged.items.map(x => x.desc)), prunedSide ? [] : ["A"]);
          assert.deepEqual(Array.from(merged.excludedItems.map(x => x.desc)), ["C"]);
        }
      }
    }

    // Dual restore-then-dedupe (one unpruned, one pruned) stays consistent at 80000 / 2
    const bRdDual = sb9.createEmptyDay();
    bRdDual.ckDvReport = {
      total: 80000, count: 2, fileName: "ck.xlsx", uploadedAt: 100,
      items: [mk("FT111111", "A", 50000, "TK1"), mk("FT222222", "C", 30000, "TK1")],
      excludedItems: [{ ...mk("FT111111", "B", 50000, "TK2"), manualExcluded: true, reason: "r", excludedAt: 101 }], excludedTotal: 50000
    };
    const lRdUnp = JSON.parse(JSON.stringify(bRdDual));
    sb9.restoreExcludedCkDvItemToDay(lRdUnp, 0); sb9.dedupeCkDvReportItems(lRdUnp);
    const rRdPruned = sb9.stripDayHeavyDetails(JSON.parse(JSON.stringify(lRdUnp))).day;
    const mRdDual = sb9.mergeDayThreeWay(bRdDual, lRdUnp, rRdPruned, false, -1).merged.ckDvReport;
    assert.equal(mRdDual.total, 80000);
    assert.equal(mRdDual.count, 2);
    assert.equal(mRdDual.excludedItems.length, 0);

    // 3. C17 REPRO-2: concurrent card reassign & poolOnly claim approval deducts losing slot's vals and clears splitBM/splitDV
    const bCard = sb9.createEmptyDay();
    bCard.vals.onepay = [120000, 0, 0, 0, 0, 0, 0, 0, 0];
    bCard.cardItems = [{ id: "cid_1", key: "onepay", staffIdx: 0, amount: 120000, detail: "OnePay" }];
    bCard.cardPool = [{ id: "cid_1", key: "onepay", owner: 0, ownerName: "NV1", amount: 120000, detail: "OnePay" }];
    const lCard1 = JSON.parse(JSON.stringify(bCard));
    lCard1.vals.onepay[0] = 0; lCard1.vals.onepay[1] = 120000;
    lCard1.cardItems[0].staffIdx = 1; lCard1.cardPool[0].owner = 1; lCard1.cardPool[0].ownerName = "NV2";
    lCard1.splitBM = [1,0,0,0,0,0,0,0,0]; lCard1.splitDV = [0,1,0,0,0,0,0,0,0];
    const rCard2 = JSON.parse(JSON.stringify(bCard));
    rCard2.vals.onepay[0] = 0; rCard2.vals.onepay[2] = 120000;
    rCard2.cardItems[0].staffIdx = 2; rCard2.cardPool[0].owner = 2; rCard2.cardPool[0].ownerName = "NV3";
    const mCardRe = sb9.mergeDayThreeWay(bCard, lCard1, rCard2, false, -1).merged;
    assert.deepEqual(Array.from(mCardRe.vals.onepay.slice(0, 3)), [0, 120000, 0]);
    assert.deepEqual(Array.from(mCardRe.cardItems, x => [x.id, x.staffIdx, x.amount]), [["cid_1", 1, 120000]]);
    assert.equal(mCardRe.cardPool[0].owner, 1);
    assert.equal(mCardRe.splitBM, null);
    assert.equal(mCardRe.splitDV, null);

    // Lower-index unmodified slot (2 -> 1 vs 2 -> 0) also deducts slot 0
    const bCardLow = sb9.createEmptyDay();
    bCardLow.vals.onepay = [0, 0, 120000, 0, 0, 0, 0, 0, 0];
    bCardLow.cardItems = [{ id: "cid_1", key: "onepay", staffIdx: 2, amount: 120000, detail: "OnePay" }];
    bCardLow.cardPool = [{ id: "cid_1", key: "onepay", owner: 2, ownerName: "NV3", amount: 120000, detail: "OnePay" }];
    const lLow = JSON.parse(JSON.stringify(bCardLow));
    lLow.vals.onepay[2] = 0; lLow.vals.onepay[1] = 120000; lLow.cardItems[0].staffIdx = 1; lLow.cardPool[0].owner = 1;
    const rLow = JSON.parse(JSON.stringify(bCardLow));
    rLow.vals.onepay[2] = 0; rLow.vals.onepay[0] = 120000; rLow.cardItems[0].staffIdx = 0; rLow.cardPool[0].owner = 0;
    const mLow = sb9.mergeDayThreeWay(bCardLow, lLow, rLow, false, -1).merged;
    assert.deepEqual(Array.from(mLow.vals.onepay.slice(0, 3)), [0, 120000, 0]);

    // Concurrent poolOnly claim approval
    const bPool = sb9.createEmptyDay();
    bPool.cardPool = [{ id: "cid_1", key: "onepay", owner: -1, ownerName: "", amount: 120000, detail: "OnePay" }];
    bPool.cardClaims[1] = [{ id: "cid_1", from: -1, ts: 100 }];
    bPool.cardClaims[2] = [{ id: "cid_1", from: -1, ts: 110 }];
    const lPool = JSON.parse(JSON.stringify(bPool));
    lPool.vals.onepay[1] = 120000; lPool.cardItems = [{ id: "cid_1", key: "onepay", staffIdx: 1, amount: 120000, detail: "OnePay" }];
    lPool.cardPool[0].owner = 1; lPool.cardPool[0].ownerName = "NV2"; lPool.cardClaims[1] = []; lPool.cardClaims[2] = [];
    const rPool = JSON.parse(JSON.stringify(bPool));
    rPool.vals.onepay[2] = 120000; rPool.cardItems = [{ id: "cid_1", key: "onepay", staffIdx: 2, amount: 120000, detail: "OnePay" }];
    rPool.cardPool[0].owner = 2; rPool.cardPool[0].ownerName = "NV3"; rPool.cardClaims[1] = []; rPool.cardClaims[2] = [];
    const mPool = sb9.mergeDayThreeWay(bPool, lPool, rPool, false, -1).merged;
    assert.deepEqual(Array.from(mPool.vals.onepay.slice(0, 3)), [0, 120000, 0]);
    assert.deepEqual(Array.from(mPool.cardItems, x => [x.id, x.staffIdx, x.amount]), [["cid_1", 1, 120000]]);
    assert.equal(mPool.cardPool[0].owner, 1);

    // Staff strict mode: remote Manager moved cid_1 0 -> 1 while Staff 0 added cid_2 -> Staff 0 must not steal cid_1 or double-count vals
    const bStf = sb9.createEmptyDay();
    bStf.vals.onepay = [120000, 0, 0, 0, 0, 0, 0, 0, 0];
    bStf.cardItems = [{ id: "cid_1", key: "onepay", staffIdx: 0, amount: 120000, detail: "OnePay" }];
    const lStf = JSON.parse(JSON.stringify(bStf));
    lStf.vals.onepay[0] = 200000;
    lStf.cardItems.push({ id: "cid_2", key: "onepay", staffIdx: 0, amount: 80000, detail: "OnePay2" });
    const rStf = JSON.parse(JSON.stringify(bStf));
    rStf.vals.onepay[0] = 0; rStf.vals.onepay[1] = 120000;
    rStf.cardItems[0].staffIdx = 1;
    const mStf = sb9.mergeDayThreeWay(bStf, lStf, rStf, true, 0).merged;
    assert.deepEqual(Array.from(mStf.vals.onepay.slice(0, 2)), [80000, 120000]);
    assert.deepEqual(Array.from(mStf.cardItems, x => [x.id, x.staffIdx]).sort(), [["cid_1", 1], ["cid_2", 0]]);

    // 4. C17/C18 REPRO-3: Escape closes #cloudActionPwModal / #staffErpUnlockModal BEFORE #monthBackupModal
    resetSandboxDayEnv(sb9, { day: 5, month: 8, year: 2026 });
    sb9.$eval(`{ ensureMonth("2026-07").days[1].vals.erp[0] = 100000; const sl = generateSecureSalt(); saveStaffAuthConfig({ salt: sl, hash: hashStaffPassword("123456", sl), hint: "" }); }`);
    sb9.openMonthBackupModal();
    sb9.downloadMonthBackup("2026-07");
    assert.equal(sb9.document.getElementById("monthBackupModal").classList.contains("open"), true);
    assert.equal(sb9.document.getElementById("cloudActionPwModal").classList.contains("open"), true);
    sb9.document.dispatchEvent(new sb9.KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    assert.equal(sb9.document.getElementById("cloudActionPwModal").classList.contains("open"), false);
    assert.equal(sb9.document.getElementById("monthBackupModal").classList.contains("open"), true);
    sb9.document.getElementById("staffErpUnlockModal").classList.add("open");
    sb9.document.dispatchEvent(new sb9.KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    assert.equal(sb9.document.getElementById("staffErpUnlockModal").classList.contains("open"), false);
    assert.equal(sb9.document.getElementById("monthBackupModal").classList.contains("open"), true);
    sb9.document.dispatchEvent(new sb9.KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    assert.equal(sb9.document.getElementById("monthBackupModal").classList.contains("open"), false);

    // 5. C18 REPRO-4A: exportExcelOfflineVerified matches renderAuditView split status on carried 0-sales & debtMerged days
    const mEx = resetSandboxDayEnv(sb9, { day: 6, month: 12, year: 2026 });
    mEx.defaultSatSubmit = "Không";
    mEx.days[4].vals.erp[0] = 100000; mEx.days[4].staffDenoms[0] = [0,0,1,0,0,0,0,0,0];
    mEx.days[6].debtMerge = "on";
    mEx.days[6].splitDV = [0,0,1,0,0,0,0,0,0];
    sb9.$eval(`dbDataRevision++; calcDayRenderCache = null;`);
    let capturedXml = "";
    const origDl = sb9.downloadBlobFile;
    sb9.downloadBlobFile = (content) => { capturedXml = String(content || ""); };
    try {
      sb9.exportExcelOfflineVerified();
    } finally {
      sb9.downloadBlobFile = origDl;
    }
    const row4 = capturedXml.match(/<Row><Cell><Data ss:Type="String">Ngày 4<\/Data><\/Cell>.*?<\/Row>/)?.[0] || "";
    const row5 = capturedXml.match(/<Row><Cell><Data ss:Type="String">Ngày 5<\/Data><\/Cell>.*?<\/Row>/)?.[0] || "";
    const row6 = capturedXml.match(/<Row><Cell><Data ss:Type="String">Ngày 6<\/Data><\/Cell>.*?<\/Row>/)?.[0] || "";
    assert.ok(row4.includes(">Gộp N6<"), "Day 4 carried status in Excel must show Gộp N6");
    assert.ok(row5.includes(">Gộp N6<"), "Day 5 carried status in Excel must show Gộp N6");
    assert.ok(row6.includes(">Lệch kê<"), "Day 6 debtMerged with broken split must show Lệch kê in Excel");
  } finally {
    sb9.__clearTimers();
  }
});

test("Tier-5 Loop-10 (R9 BLOCKING, C19 REPRO-1..7, C20 REPRO-2/3B): ckDv swap/restore/dedupe/append/pruned/disjoint merges, card slot reassignment/refunds & importJsonModal openSeq", async () => {
  const sb10 = createM5Sandbox();
  try {
    const mk = (ref, desc, amount, counterAcc = "TK1") => ({ date: "01/08", counterAcc, ref, desc, amount });

    // 1. R9 BLOCKING: PROBE_SWAP, PROBE_A, PROBE_A_PRUNED, PROBE_B, PROBE_B2
    const bSwap = sb10.createEmptyDay();
    bSwap.ckDvReport = {
      total: 50000, count: 1, fileName: "ck.xlsx", uploadedAt: 100,
      items: [mk("FT111111", "A", 50000, "TK1")],
      excludedItems: [{ ...mk("FT111111", "B", 50000, "TK2"), manualExcluded: true, reason: "r", excludedAt: 101 }],
      excludedTotal: 50000
    };
    const lSwap = JSON.parse(JSON.stringify(bSwap));
    sb10.restoreExcludedCkDvItemToDay(lSwap, 0);
    sb10.excludeCkDvItemFromDay(lSwap, sb10.buildCkItemIdMap(lSwap.ckDvReport.items).get(lSwap.ckDvReport.items[0]), "swapA", "QL");
    for (const [s1, s2] of [[lSwap, bSwap], [bSwap, lSwap]]) {
      const mSwap = sb10.mergeDayThreeWay(bSwap, s1, s2, false, -1).merged.ckDvReport;
      assert.equal(mSwap.total, 50000);
      assert.equal(mSwap.count, 1);
      assert.deepEqual(Array.from(mSwap.items.map(x => x.desc)), ["B"]);
      assert.deepEqual(Array.from(mSwap.excludedItems.map(x => x.desc)), ["A"]);
    }

    const bA = sb10.createEmptyDay();
    bA.ckDvReport = {
      total: 100000, count: 2, fileName: "ck.xlsx", uploadedAt: 100,
      items: [mk("FT111111", "A1", 50000, "TK1"), mk("FT111111", "A2", 50000, "TK1")],
      excludedItems: [{ ...mk("FT111111", "B", 50000, "TK2"), manualExcluded: true, reason: "r", excludedAt: 101 }],
      excludedTotal: 50000
    };
    const lA = JSON.parse(JSON.stringify(bA));
    sb10.restoreExcludedCkDvItemToDay(lA, 0);
    sb10.excludeCkDvItemFromDay(lA, sb10.buildCkItemIdMap(lA.ckDvReport.items).get(lA.ckDvReport.items[0]), "swapA1", "QL");
    const lAPruned = sb10.stripDayHeavyDetails(JSON.parse(JSON.stringify(lA))).day;
    const mA = sb10.mergeDayThreeWay(bA, lA, bA, false, -1).merged.ckDvReport;
    assert.equal(mA.total, 100000);
    assert.equal(mA.count, 2);
    assert.deepEqual(Array.from(mA.items.map(x => x.desc)).sort(), ["A2", "B"]);
    assert.deepEqual(Array.from(mA.excludedItems.map(x => x.desc)), ["A1"]);
    const mAP = sb10.mergeDayThreeWay(bA, lAPruned, bA, false, -1).merged.ckDvReport;
    assert.equal(mAP.total, 100000);
    assert.equal(mAP.count, 2);
    assert.equal(mAP.pruned, true);
    assert.deepEqual(Array.from(mAP.excludedItems.map(x => x.desc)), ["A1"]);

    const lB = JSON.parse(JSON.stringify(lA));
    sb10.dedupeCkDvReportItems(lB);
    const lBPruned = sb10.stripDayHeavyDetails(JSON.parse(JSON.stringify(lB))).day;
    const rB = JSON.parse(JSON.stringify(bA));
    sb10.restoreExcludedCkDvItemToDay(rB, 0);
    for (const sideL of [lB, lBPruned]) {
      for (const [s1, s2] of [[sideL, rB], [rB, sideL]]) {
        const mB = sb10.mergeDayThreeWay(bA, s1, s2, false, -1).merged.ckDvReport;
        assert.equal(mB.total, 50000);
        assert.equal(mB.count, 1);
        assert.deepEqual(Array.from(mB.excludedItems.map(x => x.desc)), ["A1"]);
        if (!sideL.ckDvReport.pruned) assert.deepEqual(Array.from(mB.items.map(x => x.desc)), ["A2"]);
      }
    }

    // 2. C19 REPRO-1 (unit): mergeStaffSlotSliceThreeWay, applyStaffSlotOverlayToDay, buildDayFromPublicAndSlotProjection
    const baseDay = sb10.createEmptyDay();
    baseDay.vals.onepay = [120000, 0, 0, 0, 0, 0, 0, 0, 0];
    baseDay.cardItems = [{ id: "cid_1", key: "onepay", staffIdx: 0, amount: 120000, detail: "MP001" }];
    baseDay.cardPool = [{ id: "cid_1", key: "onepay", owner: 0, ownerName: "An", amount: 120000, detail: "MP001" }];
    const baseSlot0 = sb10.extractStaffSlotSlice(baseDay, 0);
    const staffCard = JSON.parse(JSON.stringify(baseSlot0));
    staffCard.vals.onepay = 200000;
    staffCard.cardItems.push({ id: "cid_2", key: "onepay", staffIdx: 0, amount: 80000, detail: "MP002" });
    const staffNoteOnly = JSON.parse(JSON.stringify(baseSlot0));
    staffNoteOnly.staffNote = "hello note";
    const mgrDay = JSON.parse(JSON.stringify(baseDay));
    mgrDay.vals.onepay = [0, 120000, 0, 0, 0, 0, 0, 0, 0];
    mgrDay.cardItems[0].staffIdx = 1;
    mgrDay.cardPool[0].owner = 1;
    mgrDay.slotMergedAt = { "0": 5000, "1": 5000 };
    const mgrSlot0 = sb10.extractStaffSlotSlice(mgrDay, 0);

    const mSlotCard = sb10.mergeStaffSlotSliceThreeWay(baseSlot0, staffCard, mgrSlot0, 0);
    assert.equal(mSlotCard.vals.onepay, 80000);
    assert.deepEqual(Array.from(mSlotCard.cardItems.map(x => x.id)), ["cid_2"]);
    const ovCard = sb10.applyStaffSlotOverlayToDay(mgrDay, 0, { payload: JSON.stringify(staffCard), updatedAt: 6000 });
    assert.deepEqual(Array.from(ovCard.day.vals.onepay.slice(0, 2)), [80000, 120000]);
    assert.deepEqual(Array.from(ovCard.day.cardItems.map(x => [x.id, x.staffIdx])).sort(), [["cid_1", 1], ["cid_2", 0]]);

    const mSlotNote = sb10.mergeStaffSlotSliceThreeWay(baseSlot0, staffNoteOnly, mgrSlot0, 0);
    assert.equal(mSlotNote.vals.onepay || 0, 0);
    assert.equal(mSlotNote.cardItems.length, 0);
    assert.equal(mSlotNote.staffNote, "hello note");
    const ovStaleNote = sb10.applyStaffSlotOverlayToDay(mgrDay, 0, { payload: JSON.stringify({ slot: 0, vals: {}, cardItems: [{ id: "cid_1", key: "onepay", staffIdx: 0, amount: 120000 }] }), updatedAt: 6000 });
    assert.deepEqual(Array.from(ovStaleNote.day.vals.onepay.slice(0, 2)), [0, 120000]);
    assert.deepEqual(Array.from(ovStaleNote.day.cardItems.map(x => [x.id, x.staffIdx])), [["cid_1", 1]]);

    const rebuiltProj = sb10.buildDayFromPublicAndSlotProjection(sb10.extractDayPublicForCloud(mgrDay), staffCard, 0);
    assert.deepEqual(Array.from(rebuiltProj.vals.onepay.slice(0, 2)), [80000, 0]);
    assert.deepEqual(Array.from(rebuiltProj.cardItems.map(x => [x.id, x.staffIdx])).sort(), [["cid_1", 1], ["cid_2", 0]]);

    // 3. C19 REPRO-2 / C20 REPRO-2: unpruned [Gộp thêm] vs concurrent restore / exclude / dedupe in both timestamp & arg orders
    const bUnp = sb10.createEmptyDay();
    bUnp.ckDvReport = {
      total: 100000, count: 1, fileName: "ck.xlsx", uploadedAt: 100, pruned: false,
      items: [mk("FT0", "B0", 100000)],
      excludedItems: [{ ...mk("RX", "RestoredX", 50000), manualExcluded: true, reason: "r", excludedAt: 101 }],
      excludedTotal: 50000
    };
    for (const [upApp, upMan] of [[400, 500], [500, 200]]) {
      const lApp = JSON.parse(JSON.stringify(bUnp));
      lApp.ckDvReport = { ...JSON.parse(JSON.stringify(bUnp.ckDvReport)), total: 300000, count: 2, fileName: "ck.xlsx + extra1.csv", uploadedAt: upApp, items: [mk("FT0", "B0", 100000), mk("FT1", "E1", 200000)] };
      const rRest = JSON.parse(JSON.stringify(bUnp));
      sb10.restoreExcludedCkDvItemToDay(rRest, 0);
      rRest.ckDvReport.uploadedAt = upMan;
      for (const [s1, s2] of [[lApp, rRest], [rRest, lApp]]) {
        const res = sb10.mergeDayThreeWay(bUnp, s1, s2, false, -1).merged.ckDvReport;
        assert.equal(res.total, 350000);
        assert.equal(res.count, 3);
        assert.equal(res.fileName, "ck.xlsx + extra1.csv");
        assert.deepEqual(Array.from(res.items.map(x => x.ref)).sort(), ["FT0", "FT1", "RX"]);
        assert.equal(res.excludedItems.length, 0);
      }
      const rExcl = JSON.parse(JSON.stringify(bUnp));
      sb10.excludeCkDvItemFromDay(rExcl, sb10.buildCkItemIdMap(rExcl.ckDvReport.items).get(rExcl.ckDvReport.items[0]), "bo", "QL");
      rExcl.ckDvReport.uploadedAt = upMan;
      for (const [s1, s2] of [[lApp, rExcl], [rExcl, lApp]]) {
        const res = sb10.mergeDayThreeWay(bUnp, s1, s2, false, -1).merged.ckDvReport;
        assert.equal(res.total, 200000);
        assert.equal(res.count, 1);
        assert.equal(res.fileName, "ck.xlsx + extra1.csv");
        assert.deepEqual(Array.from(res.items.map(x => x.ref)), ["FT1"]);
        assert.deepEqual(Array.from(res.excludedItems.map(x => x.ref)).sort(), ["FT0", "RX"]);
      }
    }
    const bUnpDed = sb10.createEmptyDay();
    bUnpDed.ckDvReport = { total: 200000, count: 2, fileName: "ck.xlsx", uploadedAt: 100, pruned: false, items: [mk("FT000001", "A1", 100000), mk("FT000001", "A2", 100000)], excludedItems: [], excludedTotal: 0 };
    const lAppDed = JSON.parse(JSON.stringify(bUnpDed));
    lAppDed.ckDvReport = { ...JSON.parse(JSON.stringify(bUnpDed.ckDvReport)), total: 500000, count: 3, fileName: "ck.xlsx + extra.csv", uploadedAt: 400, items: [...bUnpDed.ckDvReport.items, mk("FT999999", "New", 300000)] };
    const rDedUnp = JSON.parse(JSON.stringify(bUnpDed));
    sb10.dedupeCkDvReportItems(rDedUnp);
    rDedUnp.ckDvReport.uploadedAt = 500;
    for (const [s1, s2] of [[lAppDed, rDedUnp], [rDedUnp, lAppDed]]) {
      const mDed = sb10.mergeDayThreeWay(bUnpDed, s1, s2, false, -1).merged.ckDvReport;
      assert.equal(mDed.total, 400000);
      assert.equal(mDed.count, 2);
      assert.equal(mDed.fileName, "ck.xlsx + extra.csv");
      assert.deepEqual(Array.from(mDed.items.map(x => x.ref)).sort(), ["FT000001", "FT999999"]);
    }

    // 4. C19 REPRO-3..7: ATK_A2, ATK_A7, ATK_A5, ATK_A3, ATK_A8, ATK_A4, ATK_B2
    const bA2 = sb10.createEmptyDay();
    bA2.ckDvReport = { total: 80000, count: 2, fileName: "ck.xlsx", uploadedAt: 100, items: [mk("FT111111", "A", 50000, "TK1"), mk("FT222222", "C", 30000, "TK1")], excludedItems: [{ ...mk("FT111111", "B", 50000, "TK2"), manualExcluded: true, reason: "r", excludedAt: 101 }], excludedTotal: 50000 };
    const lA2 = JSON.parse(JSON.stringify(bA2));
    sb10.restoreExcludedCkDvItemToDay(lA2, 0);
    sb10.excludeCkDvItemFromDay(lA2, sb10.buildCkItemIdMap(lA2.ckDvReport.items).get(lA2.ckDvReport.items[0]), "swapA", "QL1");
    const rA2 = JSON.parse(JSON.stringify(bA2));
    sb10.excludeCkDvItemFromDay(rA2, sb10.buildCkItemIdMap(rA2.ckDvReport.items).get(rA2.ckDvReport.items[1]), "boC", "QL2");
    const mA2 = sb10.mergeDayThreeWay(bA2, lA2, rA2, false, -1).merged.ckDvReport;
    assert.equal(mA2.total, 50000);
    assert.equal(mA2.count, 1);
    assert.deepEqual(Array.from(mA2.items.map(x => x.desc)), ["B"]);
    assert.deepEqual(Array.from(mA2.excludedItems.map(x => x.desc)).sort(), ["A", "C"]);

    const bA7 = sb10.createEmptyDay();
    bA7.ckDvReport = { total: 500000, count: 3, fileName: "ck_old.xlsx", uploadedAt: 100, pruned: true, items: [], excludedItems: [], excludedTotal: 0 };
    const lA7 = JSON.parse(JSON.stringify(bA7));
    lA7.ckDvReport = { total: 500000, count: 3, fileName: "ck_old.xlsx + e1.csv", uploadedAt: 400, pruned: true, items: [], excludedItems: [{ ...mk("FT111111", "E1", 100000), manualExcluded: true, reason: "x", excludedAt: 401 }], excludedTotal: 100000 };
    const rA7 = JSON.parse(JSON.stringify(bA7));
    rA7.ckDvReport = { total: 700000, count: 4, fileName: "ck_old.xlsx + e2.csv", uploadedAt: 500, pruned: true, items: [mk("FT222222", "E2", 200000)], excludedItems: [], excludedTotal: 0 };
    for (const [s1, s2] of [[lA7, rA7], [rA7, lA7]]) {
      const mA7 = sb10.mergeDayThreeWay(bA7, s1, s2, false, -1).merged.ckDvReport;
      assert.equal(mA7.total, 700000);
      assert.equal(mA7.count, 4);
    }

    const bA5 = sb10.createEmptyDay();
    bA5.ckDvReport = { total: 630000, count: 6, fileName: "ck.xlsx", uploadedAt: 100, pruned: true, items: [mk("FT111111", "A", 50000), mk("FT111111", "B", 50000, "TK2"), mk("FT222222", "C", 30000)], excludedItems: [], excludedTotal: 0 };
    const lA5 = JSON.parse(JSON.stringify(bA5));
    sb10.excludeCkDvItemFromDay(lA5, sb10.buildCkItemIdMap(lA5.ckDvReport.items).get(lA5.ckDvReport.items[1]), "boB", "QL");
    const rA5 = JSON.parse(JSON.stringify(bA5));
    rA5.ckDvReport = { total: 680000, count: 6, fileName: "ck.xlsx + e2.csv", uploadedAt: 500, pruned: true, items: [mk("FT111111", "A", 50000), mk("FT222222", "C", 30000), mk("FT999999", "E2", 100000)], excludedItems: [], excludedTotal: 0 };
    for (const [s1, s2] of [[lA5, rA5], [rA5, lA5]]) {
      const mA5 = sb10.mergeDayThreeWay(bA5, s1, s2, false, -1).merged.ckDvReport;
      assert.equal(mA5.total, 680000);
      assert.equal(mA5.count, 6);
    }

    const bA3 = sb10.createEmptyDay();
    bA3.ckDvReport = { total: 500000, count: 3, fileName: "ck_old.xlsx", uploadedAt: 100, pruned: true, items: [], excludedItems: [{ date: "01/08", counterAcc: "", ref: "", desc: "NopQuay", amount: 50000, manualExcluded: true, reason: "r1", excludedAt: 101 }], excludedTotal: 50000 };
    const lA3 = JSON.parse(JSON.stringify(bA3));
    lA3.ckDvReport = { total: 200000, count: 1, fileName: "ck_new.xlsx", uploadedAt: 200, pruned: false, items: [mk("FT888888", "NEW1", 200000)], excludedItems: [], excludedTotal: 0 };
    const rA3 = JSON.parse(JSON.stringify(bA3));
    rA3.ckDvReport.uploadedAt = 500;
    rA3.ckDvReport.excludedItems[0].reason = "r2";
    for (const [s1, s2] of [[lA3, rA3], [rA3, lA3]]) {
      const mA3 = sb10.mergeDayThreeWay(bA3, s1, s2, false, -1).merged.ckDvReport;
      assert.equal(mA3.total, 500000);
      assert.equal(mA3.count, 3);
      assert.equal(mA3.items.length, 0);
      assert.deepEqual(Array.from(mA3.excludedItems.map(x => [x.desc, x.reason])), [["NopQuay", "r2"]]);
    }

    const bA8 = sb10.createEmptyDay();
    bA8.ckDvReport = { total: 80000, count: 2, fileName: "ck.xlsx", uploadedAt: 100, items: [mk("FT111111", "A", 50000, "TK1"), mk("FT222222", "C", 30000, "TK1")], excludedItems: [{ ...mk("FT111111", "B", 50000, "TK2"), manualExcluded: true, reason: "r", excludedAt: 101 }], excludedTotal: 50000 };
    let lA8 = JSON.parse(JSON.stringify(bA8));
    sb10.restoreExcludedCkDvItemToDay(lA8, 0);
    sb10.dedupeCkDvReportItems(lA8);
    lA8 = sb10.stripDayHeavyDetails(lA8).day;
    const rA8 = JSON.parse(JSON.stringify(bA8));
    sb10.excludeCkDvItemFromDay(rA8, sb10.buildCkItemIdMap(rA8.ckDvReport.items).get(rA8.ckDvReport.items[0]), "boA", "QL");
    const mA8 = sb10.mergeDayThreeWay(bA8, lA8, rA8, false, -1).merged.ckDvReport;
    assert.equal(mA8.total, 30000);
    assert.equal(mA8.count, 1);
    assert.equal(mA8.pruned, true);

    const fn140 = "a".repeat(140);
    const bA4 = sb10.createEmptyDay();
    bA4.ckDvReport = { total: 500000, count: 3, fileName: fn140, uploadedAt: 100, pruned: true, items: [], excludedItems: [], excludedTotal: 0 };
    const lA4 = JSON.parse(JSON.stringify(bA4));
    lA4.ckDvReport = { total: 600000, count: 4, fileName: fn140, uploadedAt: 150, pruned: true, items: [mk("FT900001", "E1", 100000)], excludedItems: [], excludedTotal: 0 };
    const rA4 = JSON.parse(JSON.stringify(bA4));
    rA4.ckDvReport.uploadedAt = 200;
    const mA4 = sb10.mergeDayThreeWay(bA4, lA4, rA4, false, -1).merged.ckDvReport;
    assert.equal(mA4.total, 600000);
    assert.equal(mA4.count, 4);
    assert.deepEqual(Array.from(mA4.items.map(x => x.ref)), ["FT900001"]);

    const bB2 = sb10.createEmptyDay();
    bB2.vals.onepay = [120000, 0, -50000, 0, 0, 0, 0, 0, 0];
    bB2.cardItems = [{ id: "cid_1", key: "onepay", staffIdx: 0, amount: 120000, detail: "OP1" }, { id: "cid_ref", key: "onepay", staffIdx: 2, amount: -50000, detail: "Refund" }];
    const lB2 = JSON.parse(JSON.stringify(bB2));
    lB2.vals.onepay[0] = 0; lB2.vals.onepay[1] = 120000; lB2.cardItems[0].staffIdx = 1;
    const rB2 = JSON.parse(JSON.stringify(bB2));
    rB2.vals.onepay[0] = 0; rB2.vals.onepay[2] = 70000; rB2.cardItems[0].staffIdx = 2;
    const mB2 = sb10.mergeDayThreeWay(bB2, lB2, rB2, false, -1).merged;
    assert.deepEqual(Array.from(mB2.vals.onepay.slice(0, 3)), [0, 120000, -50000]);

    // 5. C20 REPRO-3B: closing or reopening #importJsonModal mid-read aborts FileReader.onload before uiConfirm
    resetSandboxDayEnv(sb10, { day: 5, month: 8, year: 2026 });
    let jsonConfirms = 0;
    const origUiConfirm = sb10.uiConfirm;
    sb10.uiConfirm = async () => { jsonConfirms++; return false; };
    try {
      sb10.openImportJsonModal();
      const validSnap = JSON.stringify({ __hni23_snapshot: true, savedAt: Date.now(), db: sb10.$eval("db") });
      sb10.processJsonFileObject(new sb10.File([validSnap], "snap.json"));
      sb10.closeImportJsonModal();
      await new Promise(r => setTimeout(r, 60));
      assert.equal(jsonConfirms, 0);

      sb10.openImportJsonModal();
      sb10.processJsonFileObject(new sb10.File([validSnap], "snap2.json"));
      sb10.closeImportJsonModal();
      sb10.openImportJsonModal();
      await new Promise(r => setTimeout(r, 60));
      assert.equal(jsonConfirms, 0);
      sb10.closeImportJsonModal();
    } finally {
      sb10.uiConfirm = origUiConfirm;
    }
  } finally {
    sb10.__clearTimers();
  }
});

test("Tier-5 Loop-11 (C21 REPRO-1..3 & R10 §5 #1/#2): 3-way claim set merge, card swap/replace/add vs vals reconciliation, pruned/140-char ckDv merges & dedupe+exclude", () => {
  const sb11 = createM5Sandbox();
  try {
    const mk = (ref, desc, amount, counterAcc = "TK1") => ({ date: "06/12", counterAcc, ref, desc, amount });

    // 1. C21 REPRO-1: 3-way set merge on cardClaims[s] and ckClaims[s] across mergeStaffSlotSliceThreeWay & mergeDayThreeWay
    const bCl = sb11.createEmptyDay();
    bCl.cardItems = [
      { id: "cid_p", key: "payoo", staffIdx: 0, amount: 1390000, detail: "PayooP" },
      { id: "cid_q", key: "payoo", staffIdx: 1, amount: 250000, detail: "PayooQ" }
    ];
    bCl.cardClaims[4] = [{ id: "cid_p", from: 0, ts: 100 }];
    bCl.ckClaims[4] = ["1mqoxic33gdv0"];
    const lCl = JSON.parse(JSON.stringify(bCl));
    lCl.cardClaims[4].push({ id: "cid_q", from: 1, ts: 200 });
    lCl.ckClaims[4].push("2mqoxic33gdv1");
    lCl.vals.cuoc[4] = 200000;
    const rCl = JSON.parse(JSON.stringify(bCl));
    rCl.cardClaims[4] = [];
    rCl.ckClaims[4] = [];
    rCl.ckClaims[0] = ["1mqoxic33gdv0"];

    const mSlCl = sb11.mergeStaffSlotSliceThreeWay(
      sb11.extractStaffSlotSlice(bCl, 4),
      sb11.extractStaffSlotSlice(lCl, 4),
      sb11.extractStaffSlotSlice(rCl, 4),
      4
    );
    assert.deepEqual(Array.from(mSlCl.cardClaims, x => x.id), ["cid_q"]);
    assert.deepEqual(Array.from(mSlCl.ckClaims), ["2mqoxic33gdv1"]);

    const mDayCl = sb11.mergeDayThreeWay(bCl, lCl, rCl, true, 4).merged;
    assert.deepEqual(Array.from(mDayCl.cardClaims[4], x => x.id), ["cid_q"]);
    assert.deepEqual(Array.from(mDayCl.ckClaims[4]), ["2mqoxic33gdv1"]);
    assert.deepEqual(Array.from(mDayCl.ckClaims[0]), ["1mqoxic33gdv0"]);

    // Staff touched only cuoc after Manager rejected/reassigned -> zero claim resurrection
    const lOnlyCuoc = JSON.parse(JSON.stringify(bCl));
    lOnlyCuoc.vals.cuoc[4] = 200000;
    const mSlOnlyCuoc = sb11.mergeStaffSlotSliceThreeWay(
      sb11.extractStaffSlotSlice(bCl, 4),
      sb11.extractStaffSlotSlice(lOnlyCuoc, 4),
      sb11.extractStaffSlotSlice(rCl, 4),
      4
    );
    assert.deepEqual(Array.from(mSlOnlyCuoc.cardClaims), []);
    assert.deepEqual(Array.from(mSlOnlyCuoc.ckClaims), []);

    // 2. C21 REPRO-2: ATK_CARD1 (equal-amount swap vs Staff add), ATK_CARD2 (same-sum replace vs move), ATK_MGR_SWAP_VS_MGR_ADD_CARD
    const bSw = sb11.createEmptyDay();
    bSw.vals.payoo = [100000, 0, 0, 0, 100000, 0, 0, 0, 0];
    bSw.cardItems = [
      { id: "MP_B", key: "payoo", staffIdx: 0, amount: 100000, detail: "B" },
      { id: "MP_A", key: "payoo", staffIdx: 4, amount: 100000, detail: "A" }
    ];
    const lSw = JSON.parse(JSON.stringify(bSw));
    lSw.vals.payoo[4] = 150000;
    lSw.cardItems.push({ id: "MP_C", key: "payoo", staffIdx: 4, amount: 50000, detail: "C" });
    const rSw = JSON.parse(JSON.stringify(bSw));
    rSw.cardItems = [
      { id: "MP_A", key: "payoo", staffIdx: 0, amount: 100000, detail: "A" },
      { id: "MP_B", key: "payoo", staffIdx: 4, amount: 100000, detail: "B" }
    ];
    const mSlSw = sb11.mergeStaffSlotSliceThreeWay(sb11.extractStaffSlotSlice(bSw, 4), sb11.extractStaffSlotSlice(lSw, 4), sb11.extractStaffSlotSlice(rSw, 4), 4);
    assert.equal(mSlSw.vals.payoo, 150000);
    assert.deepEqual(Array.from(mSlSw.cardItems, x => x.id).sort(), ["MP_B", "MP_C"]);
    const mDaySw = sb11.mergeDayThreeWay(bSw, lSw, rSw, true, 4).merged;
    assert.deepEqual(Array.from(mDaySw.vals.payoo).filter((_, i) => i === 0 || i === 4), [100000, 150000]);
    assert.deepEqual(Array.from(mDaySw.cardItems, x => [x.id, x.staffIdx]).sort(), [["MP_A", 0], ["MP_B", 4], ["MP_C", 4]]);

    const bRep = sb11.createEmptyDay();
    bRep.vals.onepay = [200000, 0, 0, 0, 0, 0, 0, 0, 0];
    bRep.cardItems = [
      { id: "cid_0", key: "onepay", staffIdx: 0, amount: 80000, detail: "0" },
      { id: "cid_1", key: "onepay", staffIdx: 0, amount: 120000, detail: "1" }
    ];
    const lRep = JSON.parse(JSON.stringify(bRep));
    lRep.cardItems = [
      { id: "cid_1", key: "onepay", staffIdx: 0, amount: 120000, detail: "1" },
      { id: "cid_2", key: "onepay", staffIdx: 0, amount: 80000, detail: "2" }
    ];
    const rRep = JSON.parse(JSON.stringify(bRep));
    rRep.vals.onepay = [120000, 80000, 0, 0, 0, 0, 0, 0, 0];
    rRep.cardItems = [
      { id: "cid_0", key: "onepay", staffIdx: 1, amount: 80000, detail: "0" },
      { id: "cid_1", key: "onepay", staffIdx: 0, amount: 120000, detail: "1" }
    ];
    const mSlRep = sb11.mergeStaffSlotSliceThreeWay(sb11.extractStaffSlotSlice(bRep, 0), sb11.extractStaffSlotSlice(lRep, 0), sb11.extractStaffSlotSlice(rRep, 0), 0);
    assert.equal(mSlRep.vals.onepay, 200000);
    assert.deepEqual(Array.from(mSlRep.cardItems, x => x.id).sort(), ["cid_1", "cid_2"]);

    // ATK_MGR_SWAP_VS_MGR_ADD_CARD + negative refund + non-card manual delta
    const bMgr = sb11.createEmptyDay();
    bMgr.vals.onepay = [120000, 100000, -50000, 0, 0, 0, 0, 0, 0];
    bMgr.cardItems = [
      { id: "cid_0", key: "onepay", staffIdx: 0, amount: 100000, detail: "0" },
      { id: "cid_3", key: "onepay", staffIdx: 1, amount: 100000, detail: "3" },
      { id: "cid_ref", key: "onepay", staffIdx: 2, amount: -50000, detail: "Ref" }
    ];
    const lMgrSwap = JSON.parse(JSON.stringify(bMgr));
    lMgrSwap.cardItems = [
      { id: "cid_0", key: "onepay", staffIdx: 1, amount: 100000, detail: "0" },
      { id: "cid_3", key: "onepay", staffIdx: 0, amount: 100000, detail: "3" },
      { id: "cid_ref", key: "onepay", staffIdx: 2, amount: -50000, detail: "Ref" }
    ];
    const rMgrAdd = JSON.parse(JSON.stringify(bMgr));
    rMgrAdd.vals.onepay[0] = 175000; // +50k card +5k manual non-card
    rMgrAdd.cardItems.push({ id: "cid_2", key: "onepay", staffIdx: 0, amount: 50000, detail: "2" });
    for (const [s1, s2] of [[lMgrSwap, rMgrAdd], [rMgrAdd, lMgrSwap]]) {
      const mMgr = sb11.mergeDayThreeWay(bMgr, s1, s2, false, -1).merged;
      assert.deepEqual(Array.from(mMgr.vals.onepay.slice(0, 3)), [175000, 100000, -50000]);
      assert.deepEqual(Array.from(mMgr.cardItems, x => [x.id, x.staffIdx]).sort(), [["cid_0", 1], ["cid_2", 0], ["cid_3", 0], ["cid_ref", 2]]);
    }

    // 3. C21 REPRO-3 & R10 §5 #1/#2
    // ATK_CK1: pruned [Gộp thêm] vs unpruned [Gộp thêm] in both timestamp & arg orders, plus dual-pruned
    const bCk1 = sb11.createEmptyDay();
    bCk1.ckDvReport = { total: 100000, count: 1, fileName: "ck.xlsx", uploadedAt: 100, pruned: false, items: [mk("FT0", "B0", 100000)], excludedItems: [], excludedTotal: 0 };
    for (const [up1, up2] of [[200, 500], [500, 200]]) {
      const l1 = JSON.parse(JSON.stringify(bCk1));
      l1.ckDvReport = { total: 300000, count: 2, fileName: "ck.xlsx + extra1.csv", uploadedAt: up1, pruned: true, items: [], excludedItems: [], excludedTotal: 0 };
      const r1 = JSON.parse(JSON.stringify(bCk1));
      r1.ckDvReport = { total: 250000, count: 2, fileName: "ck.xlsx + extra2.csv", uploadedAt: up2, pruned: false, items: [mk("FT0", "B0", 100000), mk("FT2", "E2", 150000)], excludedItems: [], excludedTotal: 0 };
      for (const [s1, s2] of [[l1, r1], [r1, l1]]) {
        const res = sb11.mergeDayThreeWay(bCk1, s1, s2, false, -1).merged.ckDvReport;
        assert.equal(res.total, 450000);
        assert.equal(res.count, 3);
        assert.equal(res.pruned, true);
      }
      const r1p = sb11.stripDayHeavyDetails(JSON.parse(JSON.stringify(r1))).day;
      r1p.ckDvReport.uploadedAt = up2;
      for (const [s1, s2] of [[l1, r1p], [r1p, l1]]) {
        const resP = sb11.mergeDayThreeWay(bCk1, s1, s2, false, -1).merged.ckDvReport;
        assert.equal(resP.total, 450000);
        assert.equal(resP.count, 3);
        assert.equal(resP.pruned, true);
      }
    }

    // ATK_CK6: unpruned [Gộp thêm] vs pruned dedupe (and idempotence when append side already deduped)
    const bCk6 = sb11.createEmptyDay();
    bCk6.ckDvReport = { total: 200000, count: 2, fileName: "ck.xlsx", uploadedAt: 100, pruned: false, items: [mk("FT000001", "A1", 100000), mk("FT000001", "A2", 100000)], excludedItems: [], excludedTotal: 0 };
    const lCk6 = JSON.parse(JSON.stringify(bCk6));
    lCk6.ckDvReport = { total: 500000, count: 3, fileName: "ck.xlsx + extra.csv", uploadedAt: 400, pruned: false, items: [...bCk6.ckDvReport.items, mk("FT999999", "E", 300000)], excludedItems: [], excludedTotal: 0 };
    const rCk6 = JSON.parse(JSON.stringify(bCk6));
    sb11.dedupeCkDvReportItems(rCk6);
    const rCk6p = sb11.stripDayHeavyDetails(rCk6).day;
    rCk6p.ckDvReport.uploadedAt = 500;
    for (const [s1, s2] of [[lCk6, rCk6p], [rCk6p, lCk6]]) {
      const m6 = sb11.mergeDayThreeWay(bCk6, s1, s2, false, -1).merged.ckDvReport;
      assert.equal(m6.total, 400000);
      assert.equal(m6.count, 2);
      assert.equal(m6.pruned, true);
    }
    const lCk6Ded = JSON.parse(JSON.stringify(bCk6));
    sb11.dedupeCkDvReportItems(lCk6Ded);
    lCk6Ded.ckDvReport.items.push(mk("FT999999", "E", 300000));
    lCk6Ded.ckDvReport.total = 400000; lCk6Ded.ckDvReport.count = 2;
    lCk6Ded.ckDvReport.fileName = "ck.xlsx + extra.csv"; lCk6Ded.ckDvReport.uploadedAt = 400;
    assert.equal(sb11.mergeDayThreeWay(bCk6, lCk6Ded, rCk6p, false, -1).merged.ckDvReport.total, 400000, "No double-dedupe when append side already deduped");

    // ATK_CK5A & ATK_CK5B & R10 §5 #2: 140-char fileName append + exclude / prune
    const fn140 = "a".repeat(140);
    const bCk5 = sb11.createEmptyDay();
    bCk5.ckDvReport = { total: 150000, count: 2, fileName: fn140, uploadedAt: 100, pruned: false, items: [mk("FT0", "B0", 100000), mk("FT1", "B1", 50000)], excludedItems: [], excludedTotal: 0 };
    const lCk5a = JSON.parse(JSON.stringify(bCk5));
    lCk5a.ckDvReport.items.push(mk("FT999999", "E", 200000));
    lCk5a.ckDvReport.total = 350000; lCk5a.ckDvReport.count = 3;
    sb11.excludeCkDvItemFromDay(lCk5a, sb11.buildCkItemIdMap(lCk5a.ckDvReport.items).get(lCk5a.ckDvReport.items[0]), "boB0", "QL");
    lCk5a.ckDvReport.uploadedAt = 400;
    const rCk5 = JSON.parse(JSON.stringify(bCk5));
    rCk5.ckDvReport.uploadedAt = 500;
    assert.equal(sb11.isCkDvSideAppend(bCk5.ckDvReport, lCk5a.ckDvReport), true);
    const mCk5a = sb11.mergeDayThreeWay(bCk5, lCk5a, rCk5, false, -1).merged.ckDvReport;
    assert.equal(mCk5a.total, 250000);
    assert.equal(mCk5a.count, 2);

    const lCk5b = JSON.parse(JSON.stringify(bCk5));
    lCk5b.ckDvReport.items.push(mk("FT999999", "E", 200000));
    lCk5b.ckDvReport.total = 350000; lCk5b.ckDvReport.count = 3;
    const lCk5bp = sb11.stripDayHeavyDetails(lCk5b).day;
    lCk5bp.ckDvReport.uploadedAt = 400;
    assert.equal(sb11.isCkDvReportSideUpload(bCk5.ckDvReport, lCk5bp.ckDvReport), true);
    assert.equal(sb11.isCkDvSideAppend(bCk5.ckDvReport, lCk5bp.ckDvReport), true);
    const mCk5b = sb11.mergeDayThreeWay(bCk5, lCk5bp, rCk5, false, -1).merged.ckDvReport;
    assert.equal(mCk5b.total, 350000);
    assert.equal(mCk5b.count, 3);
    assert.equal(mCk5b.pruned, true);

    // ATK_CK_PRUNED_SAME_FILENAME_REPLACE
    const bPr = sb11.createEmptyDay();
    bPr.ckDvReport = { total: 500000, count: 3, fileName: "ck.xlsx", uploadedAt: 100, pruned: true, items: [], excludedItems: [{ date: "06/12", counterAcc: "", ref: "", desc: "OldEx", amount: 50000, manualExcluded: true, reason: "r1", excludedAt: 101 }], excludedTotal: 50000 };
    const lPr = JSON.parse(JSON.stringify(bPr));
    lPr.ckDvReport = { total: 200000, count: 1, fileName: "ck.xlsx", uploadedAt: 500, pruned: false, items: [mk("FT9", "NEW9", 200000)], excludedItems: [], excludedTotal: 0 };
    const rPr = JSON.parse(JSON.stringify(bPr));
    rPr.ckDvReport.uploadedAt = 200;
    rPr.ckDvReport.excludedItems[0].reason = "r2";
    for (const [s1, s2] of [[lPr, rPr], [rPr, lPr]]) {
      const mPr = sb11.mergeDayThreeWay(bPr, s1, s2, false, -1).merged.ckDvReport;
      assert.equal(mPr.total, 200000);
      assert.equal(mPr.count, 1);
      assert.equal(mPr.excludedItems.length, 0);
    }

    // R10 §5 #1: dedupe + exclude last copy when base.excludedItems already has a txK twin (unpruned & pruned)
    const bR10 = sb11.createEmptyDay();
    bR10.ckDvReport = {
      total: 130000, count: 3, fileName: "ck.xlsx", uploadedAt: 100, pruned: false,
      items: [mk("FT111111", "A1", 50000, "TK1"), mk("FT111111", "A2", 50000, "TK1"), mk("FT222222", "C", 30000, "TK1")],
      excludedItems: [{ ...mk("FT111111", "B0", 50000, "TK2"), manualExcluded: true, reason: "oldB0", excludedAt: 90 }],
      excludedTotal: 50000
    };
    const lR10 = JSON.parse(JSON.stringify(bR10));
    sb11.dedupeCkDvReportItems(lR10);
    sb11.excludeCkDvItemFromDay(lR10, sb11.buildCkItemIdMap(lR10.ckDvReport.items).get(lR10.ckDvReport.items[0]), "boA1", "QL1");
    assert.equal(sb11.isCkDvReportSideUpload(bR10.ckDvReport, lR10.ckDvReport), false);
    const rR10 = JSON.parse(JSON.stringify(bR10));
    sb11.excludeCkDvItemFromDay(rR10, sb11.buildCkItemIdMap(rR10.ckDvReport.items).get(rR10.ckDvReport.items[2]), "boC", "QL2");
    for (const [s1, s2] of [[lR10, rR10], [rR10, lR10]]) {
      const mR10 = sb11.mergeDayThreeWay(bR10, s1, s2, false, -1).merged.ckDvReport;
      assert.equal(mR10.total, 0);
      assert.equal(mR10.count, 0);
      assert.deepEqual(Array.from(mR10.items), []);
      assert.deepEqual(Array.from(mR10.excludedItems, x => x.desc).sort(), ["A1", "B0", "C"]);
    }
    const lR10p = sb11.stripDayHeavyDetails(JSON.parse(JSON.stringify(lR10))).day;
    const rR10App = JSON.parse(JSON.stringify(bR10));
    rR10App.ckDvReport.items.push(mk("FT999999", "E", 200000));
    rR10App.ckDvReport.total = 330000; rR10App.ckDvReport.count = 4;
    rR10App.ckDvReport.fileName = "ck.xlsx + e.csv"; rR10App.ckDvReport.uploadedAt = 400;
    const mR10PrApp = sb11.mergeDayThreeWay(bR10, rR10App, lR10p, false, -1).merged.ckDvReport;
    assert.equal(mR10PrApp.total, 230000);
    assert.equal(mR10PrApp.count, 2);
  } finally {
    sb11.__clearTimers();
  }
});

test("Tier-5 Loop-12 (C23 Bug1/2, R11 Finding1/2, C24 Bug1..7, Probe 1..3): holistic ckDvReport pTx/repId merge, post-prune reupload dedupe & positional #k ckClaims/vals reconciliation", async () => {
  const sb12 = createM5Sandbox();
  try {
    const mk = (ref, desc, amount, counterAcc = "TK1") => ({ date: "06/12", counterAcc, ref, desc, amount });

    // 1. 138 & 139-char filename [Gộp thêm] vs concurrent exclude/restore (unpruned & pruned, both orders)
    for (const fnLen of [138, 139]) {
      const fn = `${"a".repeat(fnLen - 5)}.xlsx`;
      assert.equal(fn.length, fnLen);
      const bLen = sb12.createEmptyDay();
      bLen.ckDvReport = {
        total: 150000, count: 2, fileName: fn, uploadedAt: 100,
        items: [mk("FT000001", "Base1", 100000), mk("FT000002", "Base2", 50000)],
        excludedItems: [{ ...mk("FT000009", "Ex0", 40000), manualExcluded: true, reason: "r", excludedAt: 90 }],
        excludedTotal: 40000
      };
      const lApp = JSON.parse(JSON.stringify(bLen));
      lApp.ckDvReport.items.push(mk("FT000003", "Extra", 200000));
      lApp.ckDvReport.total = 350000; lApp.ckDvReport.count = 3;
      lApp.ckDvReport.fileName = `${fn} + extra.csv`.slice(0, 140);
      lApp.ckDvReport.uploadedAt = 400;
      const rExcl = JSON.parse(JSON.stringify(bLen));
      sb12.excludeCkDvItemFromDay(rExcl, sb12.buildCkItemIdMap(rExcl.ckDvReport.items).get(rExcl.ckDvReport.items[1]), "bo2", "QL");
      rExcl.ckDvReport.uploadedAt = 200;
      assert.equal(sb12.isCkDvSideAppend(bLen.ckDvReport, lApp.ckDvReport), true);
      const lAppPruned = sb12.stripDayHeavyDetails(JSON.parse(JSON.stringify(lApp))).day;
      for (const sideApp of [lApp, lAppPruned]) {
        for (const [s1, s2] of [[sideApp, rExcl], [rExcl, sideApp]]) {
          const m = sb12.mergeDayThreeWay(bLen, s1, s2, false, -1).merged.ckDvReport;
          assert.equal(m.total, 300000, `fnLen=${fnLen}`);
          assert.equal(m.count, 2);
          assert.equal(m.excludedItems.length, 2);
        }
      }
    }

    // 2. Dual pruned [Gộp thêm] with overlapping tx across DIFFERENT filenames (e1.csv vs e2.csv -> pTx prevents double count, plus no-ref overlap)
    const bOv = sb12.createEmptyDay();
    bOv.ckDvReport = { total: 100000, count: 1, fileName: "ck.xlsx", uploadedAt: 100, repId: "r_base1", items: [mk("FT000001", "Base1", 100000)], excludedItems: [], excludedTotal: 0 };
    const lOv = JSON.parse(JSON.stringify(bOv));
    lOv.ckDvReport.items.push(mk("FT888888", "Ov", 200000), mk("", "NoRefOv", 70000));
    lOv.ckDvReport.total = 370000; lOv.ckDvReport.count = 3; lOv.ckDvReport.fileName = "ck.xlsx + e1.csv"; lOv.ckDvReport.uploadedAt = 300;
    const lOvP = sb12.stripDayHeavyDetails(lOv).day;
    const rOv = JSON.parse(JSON.stringify(bOv));
    rOv.ckDvReport.items.push(mk("FT888888", "OvDiffDesc", 200000), mk("", "NoRefOv", 70000), mk("FT999999", "UniqueR", 120000));
    rOv.ckDvReport.total = 490000; rOv.ckDvReport.count = 4; rOv.ckDvReport.fileName = "ck.xlsx + e2.csv"; rOv.ckDvReport.uploadedAt = 400;
    const rOvP = sb12.stripDayHeavyDetails(rOv).day;
    assert.ok(lOvP.ckDvReport.pTx && rOvP.ckDvReport.pTx);
    assert.equal(sb12.hasManagerBusinessDayDiff(lOvP, lOv, true), false);
    for (const [s1, s2] of [[lOvP, rOvP], [rOvP, lOvP]]) {
      const mOv = sb12.mergeDayThreeWay(bOv, s1, s2, false, -1).merged.ckDvReport;
      assert.equal(mOv.total, 490000);
      assert.equal(mOv.count, 4);
      assert.equal(mOv.pruned, true);
      assert.equal(sb12.parseCkDvPTx(mOv.pTx).length, 4);
    }

    // 3. C24 Bug 5 & Bug 6: repId disambiguation + same-filename [Thay hẳn] vs concurrent reason edit on pruned base (zero phantom 550k)
    const bBug6 = sb12.createEmptyDay();
    bBug6.ckDvReport = {
      total: 500000, count: 3, fileName: "ck.xlsx", uploadedAt: 100, repId: "rep_old1", pruned: true, items: [],
      pTx: sb12.serializeCkDvPTx([mk("FT100001", "P1", 200000), mk("FT100002", "P2", 200000), mk("FT100003", "P3", 100000)].map(sb12.ckDvItemToken)),
      excludedItems: [{ ...mk("FT000050", "EX0", 50000), manualExcluded: true, reason: "r1", excludedAt: 90 }],
      excludedTotal: 50000
    };
    const lRepSame = JSON.parse(JSON.stringify(bBug6));
    lRepSame.ckDvReport = { total: 250000, count: 2, fileName: "ck.xlsx", uploadedAt: 200, pruned: false, items: [mk("FT000050", "EX0", 50000), mk("FT000099", "FT9", 200000)], excludedItems: [], excludedTotal: 0 };
    const rEditReason = JSON.parse(JSON.stringify(bBug6));
    rEditReason.ckDvReport.uploadedAt = 500; rEditReason.ckDvReport.excludedItems[0].reason = "r2";
    assert.equal(sb12.isCkDvSideReplace(bBug6.ckDvReport, lRepSame.ckDvReport), true);
    const mBug6RWin = sb12.mergeDayThreeWay(bBug6, lRepSame, rEditReason, false, -1).merged.ckDvReport;
    assert.equal(mBug6RWin.total, 500000);
    assert.equal(mBug6RWin.count, 3);
    assert.equal(mBug6RWin.excludedItems[0].reason, "r2");
    lRepSame.ckDvReport.uploadedAt = 700; lRepSame.ckDvReport.repId = "rep_new2";
    const mBug6LWin = sb12.mergeDayThreeWay(bBug6, lRepSame, rEditReason, false, -1).merged.ckDvReport;
    assert.equal(mBug6LWin.total, 250000);
    assert.equal(mBug6LWin.count, 2);
    assert.equal(mBug6LWin.repId, "rep_new2");

    // 4. C24 Bug 3 / Probe 3: 140-char dual [Gộp thêm] where one side also deduped (-200k + 200k = 0 net delta) + pruned
    const fn140 = `${"b".repeat(135)}.xlsx`;
    const bP3 = sb12.createEmptyDay();
    bP3.ckDvReport = { total: 400000, count: 2, fileName: fn140, uploadedAt: 100, items: [mk("FT200002", "D1", 200000, "TK1"), mk("FT200002", "D2", 200000, "TK2")], excludedItems: [], excludedTotal: 0 };
    const lP3 = JSON.parse(JSON.stringify(bP3));
    sb12.dedupeCkDvReportItems(lP3);
    lP3.ckDvReport.items.push(mk("FT300003", "AddL", 200000));
    lP3.ckDvReport.total = 400000; lP3.ckDvReport.count = 2; lP3.ckDvReport.uploadedAt = 300;
    const lP3p = sb12.stripDayHeavyDetails(lP3).day;
    const rP3 = JSON.parse(JSON.stringify(bP3));
    rP3.ckDvReport.items.push(mk("FT400004", "AddR", 150000));
    rP3.ckDvReport.total = 550000; rP3.ckDvReport.count = 3; rP3.ckDvReport.uploadedAt = 400;
    assert.equal(sb12.isCkDvSideAppend(bP3.ckDvReport, lP3p.ckDvReport), true);
    for (const [s1, s2] of [[lP3p, rP3], [rP3, lP3p]]) {
      const mP3 = sb12.mergeDayThreeWay(bP3, s1, s2, false, -1).merged.ckDvReport;
      assert.equal(mP3.total, 550000);
      assert.equal(mP3.count, 3);
      assert.equal(mP3.pruned, true);
    }

    // 5. R11 Finding 2 (Probe 1 & Probe 2): dedupe + exclude(A1) vs [Gộp thêm](E) + exclude(A1) (unpruned & pruned, symmetric)
    const bPr1 = sb12.createEmptyDay();
    bPr1.ckDvReport = {
      total: 130000, count: 3, fileName: "ck.xlsx", uploadedAt: 100,
      items: [mk("FT111111", "A1", 50000, "TK1"), mk("FT111111", "A2", 50000, "TK2"), mk("FT222222", "C", 30000, "TK1")],
      excludedItems: [], excludedTotal: 0
    };
    const lPr1 = JSON.parse(JSON.stringify(bPr1));
    sb12.dedupeCkDvReportItems(lPr1);
    sb12.excludeCkDvItemFromDay(lPr1, sb12.buildCkItemIdMap(lPr1.ckDvReport.items).get(lPr1.ckDvReport.items[0]), "boA1", "QL1");
    lPr1.ckDvReport.uploadedAt = 200;
    const lPr1p = sb12.stripDayHeavyDetails(JSON.parse(JSON.stringify(lPr1))).day;
    const rPr1 = JSON.parse(JSON.stringify(bPr1));
    sb12.excludeCkDvItemFromDay(rPr1, sb12.buildCkItemIdMap(rPr1.ckDvReport.items).get(rPr1.ckDvReport.items[0]), "boA1", "QL2");
    rPr1.ckDvReport.items.push(mk("FT333333", "E", 200000));
    rPr1.ckDvReport.total = 280000; rPr1.ckDvReport.count = 3;
    rPr1.ckDvReport.fileName = "ck.xlsx + e.csv"; rPr1.ckDvReport.uploadedAt = 300;
    for (const sideL of [lPr1, lPr1p]) {
      for (const [s1, s2] of [[sideL, rPr1], [rPr1, sideL]]) {
        const m = sb12.mergeDayThreeWay(bPr1, s1, s2, false, -1).merged.ckDvReport;
        assert.equal(m.total, 230000, `pruned=${!!sideL.ckDvReport.pruned}`);
        assert.equal(m.count, 2);
        assert.deepEqual(Array.from(m.excludedItems, x => x.desc), ["A1"]);
      }
    }

    // 6. 140-char same-filename [Thay hẳn] replacement (no repId) is NOT misclassified as append
    const b140Rep = sb12.createEmptyDay();
    b140Rep.ckDvReport = { total: 100000, count: 1, fileName: fn140, uploadedAt: 100, items: [mk("FT111111", "Old", 100000)], excludedItems: [], excludedTotal: 0 };
    const r140Rep = { total: 900000, count: 1, fileName: fn140, uploadedAt: 200, items: [mk("FT999999", "New", 900000)], excludedItems: [], excludedTotal: 0 };
    assert.equal(sb12.isCkDvSideAppend(b140Rep.ckDvReport, r140Rep), false);
    assert.equal(sb12.isCkDvSideReplace(b140Rep.ckDvReport, r140Rep), true);

    // 7. Post-prune re-upload dedupe via processUploadedReport (reconciled_only + partial new adds only 1)
    const { td, tm, ty, ddmmyyyy } = getVnToday(sb12);
    const mEnv = resetSandboxDayEnv(sb12, { day: td, month: tm, year: ty });
    const tsv1 = [
      "Ngày giao dịch\tGhi có\tTài khoản đối ứng\tBút toán\tMô tả",
      `${ddmmyyyy} 09:00\t100,000\t111\tFT777771\tFirst`,
      `${ddmmyyyy} 09:05\t200,000\t111\tFT777772\tSecond`
    ].join("\n");
    vm.runInContext(`uploadContext = { day: ${td}, type: "ck_dv", fileName: "post_prune.xlsx", fromFile: true };`, sb12);
    sb12.document.getElementById("reportPasteArea").value = tsv1;
    await sb12.processUploadedReport();
    assert.ok(mEnv.days[td].ckDvReport.repId);
    mEnv.days[td] = sb12.stripDayHeavyDetails(mEnv.days[td]).day;
    assert.ok(mEnv.days[td].ckDvReport.pTx);
    const origConfirm12 = sb12.uiConfirm;
    try {
      sb12.uiConfirm = async () => true;
      vm.runInContext(`uploadContext = { day: ${td}, type: "ck_dv", fileName: "post_prune.xlsx", fromFile: true }; lastUploadCommitOutcome = "none";`, sb12);
      sb12.document.getElementById("reportPasteArea").value = tsv1;
      await sb12.processUploadedReport();
      assert.equal(vm.runInContext("lastUploadCommitOutcome", sb12), "reconciled_only");
      assert.equal(mEnv.days[td].ckDvReport.total, 300000);
      assert.equal(mEnv.days[td].ckDvReport.count, 2);

      const tsv2 = `${tsv1}\n${ddmmyyyy} 09:10\t50,000\t111\tFT777773\tThird`;
      vm.runInContext(`uploadContext = { day: ${td}, type: "ck_dv", fileName: "extra.xlsx", fromFile: true }; lastUploadCommitOutcome = "none";`, sb12);
      sb12.document.getElementById("reportPasteArea").value = tsv2;
      await sb12.processUploadedReport();
      assert.equal(mEnv.days[td].ckDvReport.total, 350000);
      assert.equal(mEnv.days[td].ckDvReport.count, 3);
      assert.equal(mEnv.days[td].ckDvReport.items.length, 1);
    } finally {
      sb12.uiConfirm = origConfirm12;
    }

    // 8. C23 Bug 1 (ATK_1A/1B): remote.slotMergedAt[4] > local.slotMergedAt[4] never resurrects rejected cardClaims or reassigned ckClaims
    const bA1 = sb12.createEmptyDay();
    bA1.ckDvReport = { total: 450000, count: 1, fileName: "ck.xlsx", uploadedAt: 100, items: [mk("FT_CK1", "CK1", 450000)], excludedItems: [], excludedTotal: 0 };
    const idA1 = sb12.buildCkItemIdMap(bA1.ckDvReport.items).get(bA1.ckDvReport.items[0]);
    bA1.ckClaims[4] = [idA1]; bA1.vals.ck_dv[4] = 450000;
    bA1.cardClaims[4] = [{ id: "cid_p", from: 0, ts: 100 }];
    bA1.slotMergedAt = { "4": 1000 };
    const lA1 = JSON.parse(JSON.stringify(bA1));
    lA1.cardClaims[4] = []; lA1.ckClaims[4] = []; lA1.ckClaims[0] = [idA1];
    lA1.vals.ck_dv[4] = 0; lA1.vals.ck_dv[0] = 450000;
    const rA1 = JSON.parse(JSON.stringify(bA1));
    rA1.vals.cuoc[4] = 200000; rA1.slotMergedAt["4"] = 3000;
    const mA1 = sb12.mergeDayThreeWay(bA1, lA1, rA1, false, -1).merged;
    assert.deepEqual(Array.from(mA1.cardClaims[4]), []);
    assert.deepEqual(Array.from(mA1.ckClaims[4]), []);
    assert.deepEqual(Array.from(mA1.ckClaims[0]), [idA1]);
    assert.equal(mA1.vals.ck_dv[0], 450000);
    assert.equal(mA1.vals.ck_dv[4], 0);
    assert.equal(mA1.vals.cuoc[4], 200000);

    // 9. C23 Bug 2 (ATK_2A..2D) & R11 Finding 1 (non-claim delta + splitBM/splitDV invalidation)
    const bA2 = sb12.createEmptyDay();
    const itCk1 = mk("FT_A2_1", "CK1", 450000), itCk2 = mk("FT_A2_2", "CK2", 300000);
    bA2.ckDvReport = { total: 750000, count: 2, fileName: "ck.xlsx", uploadedAt: 100, items: [itCk1, itCk2], excludedItems: [], excludedTotal: 0 };
    const idMapA2 = sb12.buildCkItemIdMap(bA2.ckDvReport.items);
    const id2_1 = idMapA2.get(itCk1), id2_2 = idMapA2.get(itCk2);
    bA2.ckClaims[4] = [id2_1]; bA2.vals.ck_dv[4] = 450000;

    // ATK_2A: Staff offline adds ck2 (+300k, lVal=750k), Manager reassigns ck1 4->0 (rVal[4]=0, rVal[0]=450k)
    const l2A = JSON.parse(JSON.stringify(bA2)); l2A.ckClaims[4] = [id2_1, id2_2]; l2A.vals.ck_dv[4] = 750000;
    const r2A = JSON.parse(JSON.stringify(bA2)); r2A.ckClaims[4] = []; r2A.ckClaims[0] = [id2_1]; r2A.vals.ck_dv[4] = 0; r2A.vals.ck_dv[0] = 450000;
    r2A.splitBM = [1, 0, 0, 0, 0, 0, 0, 0, 0]; r2A.splitDV = [1, 0, 0, 0, 0, 0, 0, 0, 0];
    const m2A = sb12.mergeDayThreeWay(bA2, l2A, r2A, true, 4).merged;
    assert.deepEqual(Array.from(m2A.ckClaims[4]), [id2_2]);
    assert.equal(m2A.vals.ck_dv[4], 300000);
    assert.equal(m2A.vals.ck_dv[0], 450000);
    assert.equal(m2A.splitBM, null);
    assert.equal(m2A.splitDV, null);

    // ATK_2B: Staff unchecks ck1 (0) vs Manager assigns ck2 (750k) -> 300k
    const l2B = JSON.parse(JSON.stringify(bA2)); l2B.ckClaims[4] = []; l2B.vals.ck_dv[4] = 0;
    const r2B = JSON.parse(JSON.stringify(bA2)); r2B.ckClaims[4] = [id2_1, id2_2]; r2B.vals.ck_dv[4] = 750000;
    const m2B = sb12.mergeDayThreeWay(bA2, l2B, r2B, true, 4).merged;
    assert.deepEqual(Array.from(m2B.ckClaims[4]), [id2_2]);
    assert.equal(m2B.vals.ck_dv[4], 300000);

    // ATK_2C/2D + R11 Finding 1 manual non-claim delta (+50k)
    const b2C = JSON.parse(JSON.stringify(bA2)); b2C.ckClaims[4] = []; b2C.vals.ck_dv[4] = 0;
    const l2C = JSON.parse(JSON.stringify(b2C)); l2C.ckClaims[4] = [id2_1]; l2C.vals.ck_dv[4] = 500000; // 450k claim + 50k manual
    const r2C = JSON.parse(JSON.stringify(b2C)); r2C.ckClaims[4] = [id2_2]; r2C.vals.ck_dv[4] = 300000;
    const m2C = sb12.mergeDayThreeWay(b2C, l2C, r2C, true, 4).merged;
    assert.deepEqual(Array.from(m2C.ckClaims[4]).sort(), [id2_1, id2_2].sort());
    assert.equal(m2C.vals.ck_dv[4], 800000);

    // 10. C24 Bug 7 (REPRO_E2E_CKORPHAN, 3-copy collision avoidance, concurrent uncheck, dedupe twin remap, excluded drop)
    const itSame1 = mk("123", "Same", 100000), itSame2 = mk("123", "Same", 100000), itSame3 = mk("123", "Same", 100000);
    const bOrph = sb12.createEmptyDay();
    bOrph.ckDvReport = { total: 200000, count: 2, fileName: "ck.xlsx", uploadedAt: 100, items: [itSame1, itSame2], excludedItems: [], excludedTotal: 0 };
    const idMapOrph = sb12.buildCkItemIdMap(bOrph.ckDvReport.items);
    const idSame1 = idMapOrph.get(itSame1), idSame2 = idMapOrph.get(itSame2);
    assert.equal(idSame2, `${idSame1}#2`);
    const lOrph = JSON.parse(JSON.stringify(bOrph)); lOrph.ckClaims[4] = [idSame2]; lOrph.vals.ck_dv[4] = 100000;
    const rOrph = JSON.parse(JSON.stringify(bOrph));
    sb12.excludeCkDvItemFromDay(rOrph, idSame1, "bo1", "QL");
    const mOrph = sb12.mergeDayThreeWay(bOrph, lOrph, rOrph, true, 4).merged;
    assert.deepEqual(Array.from(mOrph.ckClaims[4]), [idSame1]);
    assert.equal(mOrph.vals.ck_dv[4], 100000);

    // Concurrent uncheck when row 1 excluded: Staff unchecked #2 while Manager excluded row 1 (shifting #2 -> #1) -> []
    const bUnch = JSON.parse(JSON.stringify(bOrph)); bUnch.ckClaims[4] = [idSame2]; bUnch.vals.ck_dv[4] = 100000;
    const lUnch = JSON.parse(JSON.stringify(bUnch)); lUnch.ckClaims[4] = []; lUnch.vals.ck_dv[4] = 0;
    const rUnch = JSON.parse(JSON.stringify(bUnch)); sb12.excludeCkDvItemFromDay(rUnch, idSame1, "bo1", "QL");
    const mUnch = sb12.mergeDayThreeWay(bUnch, lUnch, rUnch, true, 4).merged;
    assert.deepEqual(Array.from(mUnch.ckClaims[4]), []);
    assert.equal(mUnch.vals.ck_dv[4], 0);

    // 3-copy collision avoidance: slot 0 owns #1, Manager excludes #2, offline Staff 4 claims #3 -> slot 0 stays #1, slot 4 gets #2
    const b3C = sb12.createEmptyDay();
    b3C.ckDvReport = { total: 300000, count: 3, fileName: "ck.xlsx", uploadedAt: 100, items: [itSame1, itSame2, itSame3], excludedItems: [], excludedTotal: 0 };
    const idMap3C = sb12.buildCkItemIdMap(b3C.ckDvReport.items);
    const id3_1 = idMap3C.get(itSame1), id3_2 = idMap3C.get(itSame2), id3_3 = idMap3C.get(itSame3);
    b3C.ckClaims[0] = [id3_1]; b3C.vals.ck_dv[0] = 100000;
    const l3C = JSON.parse(JSON.stringify(b3C)); l3C.ckClaims[4] = [id3_3]; l3C.vals.ck_dv[4] = 100000;
    const r3C = JSON.parse(JSON.stringify(b3C)); sb12.excludeCkDvItemFromDay(r3C, id3_2, "bo2", "QL");
    const m3C = sb12.mergeDayThreeWay(b3C, l3C, r3C, true, 4).merged;
    assert.deepEqual(Array.from(m3C.ckClaims[0]), [id3_1]);
    assert.deepEqual(Array.from(m3C.ckClaims[4]), [id3_2]);
    assert.equal(m3C.vals.ck_dv[4], 100000);

    // Dedupe twin remap: [A1(FT111111, desc A1), A2(FT111111, desc A2)], Manager dedupes A2 while Staff claims A2 -> remaps to A1
    const bDed = sb12.createEmptyDay();
    const dIt1 = mk("FT111111", "A1", 100000, "TK1"), dIt2 = mk("FT111111", "A2", 100000, "TK2");
    bDed.ckDvReport = { total: 200000, count: 2, fileName: "ck.xlsx", uploadedAt: 100, items: [dIt1, dIt2], excludedItems: [], excludedTotal: 0 };
    const idDed1 = sb12.buildCkItemIdMap(bDed.ckDvReport.items).get(dIt1);
    const idDed2 = sb12.buildCkItemIdMap(bDed.ckDvReport.items).get(dIt2);
    const lDed = JSON.parse(JSON.stringify(bDed)); lDed.ckClaims[4] = [idDed2]; lDed.vals.ck_dv[4] = 100000;
    const rDed = JSON.parse(JSON.stringify(bDed)); sb12.dedupeCkDvReportItems(rDed);
    const mDed = sb12.mergeDayThreeWay(bDed, lDed, rDed, true, 4).merged;
    assert.deepEqual(Array.from(mDed.ckClaims[4]), [idDed1]);
    assert.equal(mDed.vals.ck_dv[4], 100000);

    // Excluded unique item drop: Manager excludes FT9 while Staff offline claimed FT9 -> dropped cleanly
    const bEx = sb12.createEmptyDay();
    const itEx = mk("FT999000", "Uniq", 150000);
    bEx.ckDvReport = { total: 150000, count: 1, fileName: "ck.xlsx", uploadedAt: 100, items: [itEx], excludedItems: [], excludedTotal: 0 };
    const idEx = sb12.buildCkItemIdMap(bEx.ckDvReport.items).get(itEx);
    const lEx = JSON.parse(JSON.stringify(bEx)); lEx.ckClaims[4] = [idEx]; lEx.vals.ck_dv[4] = 150000;
    const rEx = JSON.parse(JSON.stringify(bEx)); sb12.excludeCkDvItemFromDay(rEx, idEx, "boUniq", "QL");
    const mEx = sb12.mergeDayThreeWay(bEx, lEx, rEx, true, 4).merged;
    assert.deepEqual(Array.from(mEx.ckClaims[4]), []);
    assert.equal(mEx.vals.ck_dv[4], 0);

    // 11. T6-10 race fix: remote dayStaff slice still carries stale #2 while remote dayPublic only has 1 item -> rNon must stay 0 (100k, not 200k)
    const bSl = sb12.extractStaffSlotSlice(bOrph, 4);
    const lSl = sb12.extractStaffSlotSlice(lOrph, 4);
    const rSl = sb12.extractStaffSlotSlice(lOrph, 4); // remote dayStaff/6/4 from staff's first push before dayPublic arrived
    const mSl = sb12.mergeStaffSlotSliceThreeWay(bSl, lSl, rSl, 4, [], {
      base: bOrph.ckDvReport,
      local: lOrph.ckDvReport,
      remote: rOrph.ckDvReport
    });
    assert.deepEqual(Array.from(mSl.ckClaims), [idSame1]);
    assert.equal(mSl.vals.ck_dv, 100000);

    // Also when base/local/remote all already moved an excluded item to excludedItems while rSlice still carries stale claim idEx
    const rExDay = JSON.parse(JSON.stringify(rEx));
    rExDay.ckClaims[4] = [idEx]; rExDay.vals.ck_dv[4] = 150000;
    const mExStale = sb12.mergeDayThreeWay(rEx, rEx, rExDay, true, 4).merged;
    assert.deepEqual(Array.from(mExStale.ckClaims[4]), []);
    assert.equal(mExStale.vals.ck_dv[4], 0);
  } finally {
    sb12.__clearTimers();
  }
});

test("Tier-5 Loop-13 (C26 Bugs 1-4, RC_E, RC_F, R12 Probe E, fuzzer edge cases): đối xứng 4 chiều L<->R x lUp<->rUp cho mọi tác vụ ckDvReport", () => {
  const sb13 = createM5Sandbox();
  try {
    const mk = (ref, desc, amount, counterAcc = "TK1") => ({ date: "06/12", counterAcc, ref, desc, amount });
    const runAll4 = (b, l, r, checkFn) => {
      for (const [lu, ru] of [[200, 500], [500, 200]]) {
        const lc = JSON.parse(JSON.stringify(l)), rc = JSON.parse(JSON.stringify(r));
        lc.uploadedAt = lu; rc.uploadedAt = ru;
        for (const [s1, s2, tag] of [[lc, rc, `LR@${lu}-${ru}`], [rc, lc, `RL@${lu}-${ru}`]]) {
          const m = sb13.mergeCkDvReportForManager(b, s1, s2).ckDvReport;
          checkFn(m, tag);
        }
      }
    };

    // Repro 1A (C24 Bug 5): exclude + dedupe + restore vs exclude(Short)
    const b1A = {
      total: 130000, count: 3, fileName: "ck.xlsx", uploadedAt: 100,
      items: [mk("FT000000", "Short", 30000), mk("FT100001", "D1a", 50000, "TK1"), mk("FT100001", "D1b", 50000, "TK2")],
      excludedItems: [{ ...mk("FT100001", "D1ex", 50000, "TK3"), manualExcluded: true, reason: "r", excludedAt: 90 }],
      excludedTotal: 50000
    };
    const d1AL = { ckDvReport: JSON.parse(JSON.stringify(b1A)) };
    sb13.excludeCkDvItemFromDay(d1AL, sb13.buildCkItemIdMap(d1AL.ckDvReport.items).get(d1AL.ckDvReport.items[1]), "bo1", "QL");
    sb13.dedupeCkDvReportItems(d1AL);
    sb13.restoreExcludedCkDvItemToDay(d1AL, 0);
    const d1AR = { ckDvReport: JSON.parse(JSON.stringify(b1A)) };
    sb13.excludeCkDvItemFromDay(d1AR, sb13.buildCkItemIdMap(d1AR.ckDvReport.items).get(d1AR.ckDvReport.items[0]), "boS", "QL");
    runAll4(b1A, d1AL.ckDvReport, d1AR.ckDvReport, (m, tag) => {
      assert.equal(m.total, 100000, tag);
      assert.equal(m.count, 2, tag);
      assert.deepEqual(Array.from(m.excludedItems, x => x.desc), ["Short"], tag);
    });

    // Repro 1B: pruned base + [Gộp thêm] auto-dedupe on excludedItems vs [Gộp thêm] + exclude
    const b1B0 = sb13.createEmptyDay();
    b1B0.ckDvReport = {
      total: 1000000, count: 5, fileName: "ck.xlsx", uploadedAt: 100,
      items: [mk("FT100001", "A", 100000), mk("FT100002", "B", 150000), mk("FT100003", "C", 150000), mk("FT100005", "Tx5a", 300000, "TK1"), mk("FT100005", "Tx5b", 300000, "TK2")],
      excludedItems: [{ ...mk("FT100005", "Tx5ex1", 300000, "TK3"), manualExcluded: true, reason: "r1", excludedAt: 80 }, { ...mk("FT100005", "Tx5ex2", 300000, "TK4"), manualExcluded: true, reason: "r2", excludedAt: 85 }],
      excludedTotal: 600000
    };
    const b1BP = sb13.stripDayHeavyDetails(JSON.parse(JSON.stringify(b1B0))).day.ckDvReport;
    const d1BL = { ckDvReport: JSON.parse(JSON.stringify(b1BP)) };
    d1BL.ckDvReport.items.push(mk("FT200002", "App2", 180000));
    d1BL.ckDvReport.total = 1180000; d1BL.ckDvReport.count = 6; d1BL.ckDvReport.fileName = "ck.xlsx + l.csv";
    sb13.excludeCkDvItemFromDay(d1BL, sb13.buildCkItemIdMap(d1BL.ckDvReport.items).get(d1BL.ckDvReport.items[0]), "bo2", "QL");
    const d1BR = { ckDvReport: JSON.parse(JSON.stringify(b1BP)) };
    sb13.dedupeCkDvReportItems(d1BR);
    d1BR.ckDvReport.items.push(mk("FT200001", "App1", 120000));
    d1BR.ckDvReport.total = 1120000; d1BR.ckDvReport.count = 6; d1BR.ckDvReport.fileName = "ck.xlsx + r.csv";
    runAll4(b1BP, d1BL.ckDvReport, d1BR.ckDvReport, (m, tag) => {
      assert.equal(m.total, 1120000, tag);
      assert.equal(m.count, 6, tag);
      assert.equal(m.pruned, true, tag);
    });

    // Repro 2A & 2B: exclude + dedupe(excludedItems) vs unmodified peer (unpruned & pruned)
    const b2 = {
      total: 250000, count: 2, fileName: "ck.xlsx", uploadedAt: 100,
      items: [mk("FT400004", "Tx4a", 200000), mk("FT100001", "Tx1a", 50000, "TK1")],
      excludedItems: [{ ...mk("FT100001", "Tx1b", 50000, "TK2"), manualExcluded: true, reason: "r", excludedAt: 90 }],
      excludedTotal: 50000
    };
    const d2L = { ckDvReport: JSON.parse(JSON.stringify(b2)) };
    sb13.excludeCkDvItemFromDay(d2L, sb13.buildCkItemIdMap(d2L.ckDvReport.items).get(d2L.ckDvReport.items[0]), "bo4", "QL");
    sb13.excludeCkDvItemFromDay(d2L, sb13.buildCkItemIdMap(d2L.ckDvReport.items).get(d2L.ckDvReport.items[0]), "bo1", "QL");
    sb13.dedupeCkDvReportItems(d2L);
    const d2Lp = sb13.stripDayHeavyDetails({ ckDvReport: JSON.parse(JSON.stringify(d2L.ckDvReport)) }).day.ckDvReport;
    for (const s2L of [d2L.ckDvReport, d2Lp]) {
      runAll4(b2, s2L, JSON.parse(JSON.stringify(b2)), (m, tag) => {
        assert.equal(m.total, 0, tag);
        assert.equal(m.count, 0, tag);
        assert.deepEqual(Array.from(m.items), [], tag);
        assert.ok(!m.pTx, tag);
      });
    }

    // Repro 3A & 3B: concurrent dedupe vs exclude on duplicate txK twins (unpruned & pruned)
    const b3 = {
      total: 300000, count: 3, fileName: "ck.xlsx", uploadedAt: 100,
      items: [mk("FT100001", "Tx1a", 50000, "TK1"), mk("FT400004", "Tx4b", 200000), mk("FT100001", "Tx1c", 50000, "TK3")],
      excludedItems: [], excludedTotal: 0
    };
    const d3L = { ckDvReport: JSON.parse(JSON.stringify(b3)) }; sb13.dedupeCkDvReportItems(d3L);
    const d3Lp = sb13.stripDayHeavyDetails({ ckDvReport: JSON.parse(JSON.stringify(d3L.ckDvReport)) }).day.ckDvReport;
    const d3R = { ckDvReport: JSON.parse(JSON.stringify(b3)) };
    sb13.excludeCkDvItemFromDay(d3R, sb13.buildCkItemIdMap(d3R.ckDvReport.items).get(d3R.ckDvReport.items[0]), "bo1a", "QL");
    const d3Rp = sb13.stripDayHeavyDetails({ ckDvReport: JSON.parse(JSON.stringify(d3R.ckDvReport)) }).day.ckDvReport;
    for (const [sL, sR] of [[d3L.ckDvReport, d3R.ckDvReport], [d3Lp, d3R.ckDvReport], [d3L.ckDvReport, d3Rp], [d3Lp, d3Rp]]) {
      runAll4(b3, sL, sR, (m, tag) => {
        assert.equal(m.total, 250000, tag);
        assert.equal(m.count, 2, tag);
        assert.deepEqual(Array.from(m.excludedItems, x => x.desc), ["Tx1a"], tag);
      });
    }

    // RC_E: exclude(Tx4a) + restore(Tx4b) vs restore(Tx4b) + dedupe + exclude(Tx1c) + prune
    const bE = {
      total: 400000, count: 3, fileName: "ck.xlsx", uploadedAt: 100,
      items: [mk("FT400004", "Tx4a", 200000, "TK1"), mk("FT100001", "Tx1c", 100000, "TK1"), mk("FT999999", "Keep", 100000, "TK1")],
      excludedItems: [{ ...mk("FT400004", "Tx4b", 200000, "TK2"), manualExcluded: true, reason: "r", excludedAt: 90 }],
      excludedTotal: 200000
    };
    const dLE = { ckDvReport: JSON.parse(JSON.stringify(bE)) };
    sb13.excludeCkDvItemFromDay(dLE, sb13.buildCkItemIdMap(dLE.ckDvReport.items).get(dLE.ckDvReport.items[0]), "bo4a", "QL");
    sb13.restoreExcludedCkDvItemToDay(dLE, 0);
    const dRE = { ckDvReport: JSON.parse(JSON.stringify(bE)) };
    sb13.restoreExcludedCkDvItemToDay(dRE, 0);
    sb13.dedupeCkDvReportItems(dRE);
    sb13.excludeCkDvItemFromDay(dRE, sb13.buildCkItemIdMap(dRE.ckDvReport.items).get(dRE.ckDvReport.items[1]), "bo1c", "QL");
    const dREp = sb13.stripDayHeavyDetails({ ckDvReport: JSON.parse(JSON.stringify(dRE.ckDvReport)) }).day.ckDvReport;
    runAll4(bE, dLE.ckDvReport, dREp, (m, tag) => {
      assert.equal(m.total, 300000, tag);
      assert.equal(m.count, 2, tag);
      assert.equal(m.pruned, true, tag);
    });

    // Repro 4 (Probe E): handcrafted/legacy pruned without pTx same-suffix vs unpruned & dual handcrafted pruned
    const b4 = { total: 100000, count: 1, fileName: "ck.xlsx", uploadedAt: 100, items: [mk("FT000001", "Base", 100000)], excludedItems: [], excludedTotal: 0 };
    const l4Hand = { total: 300000, count: 2, fileName: "ck.xlsx + e1.csv", uploadedAt: 200, items: [], excludedItems: [], excludedTotal: 0, pruned: true };
    const r4Hand = { total: 300000, count: 2, fileName: "ck.xlsx + e1.csv", uploadedAt: 500, items: [], excludedItems: [], excludedTotal: 0, pruned: true };
    const r4Unp = { total: 300000, count: 2, fileName: "ck.xlsx + e1.csv", uploadedAt: 500, items: [mk("FT000001", "Base", 100000), mk("FT111111", "OvR", 200000)], excludedItems: [], excludedTotal: 0, pruned: false };
    runAll4(b4, l4Hand, r4Unp, (m, tag) => {
      assert.equal(m.total, 300000, tag);
      assert.equal(m.count, 2, tag);
      assert.equal(m.pruned, true, tag);
    });
    runAll4(b4, l4Hand, r4Hand, (m, tag) => {
      assert.equal(m.total, 300000, tag);
      assert.equal(m.count, 2, tag);
      assert.equal(m.pruned, true, tag);
    });

    // RC_F (Caveat 1): duplicate no-ref AppNoRef x2 + exclude 1 vs append AppNoRef x1
    const bF = { total: 270000, count: 2, fileName: "ck.xlsx", uploadedAt: 100, items: [mk("FT111111", "Base", 210000), mk("FT222222", "B2", 60000)], excludedItems: [], excludedTotal: 0 };
    const lF = { total: 330000, count: 3, fileName: "ck.xlsx + a.csv", uploadedAt: 200, items: [mk("FT111111", "Base", 210000), mk("FT222222", "B2", 60000), mk("", "AppNoRef", 60000)], excludedItems: [{ ...mk("", "AppNoRef", 60000), manualExcluded: true, reason: "r", excludedAt: 150 }], excludedTotal: 60000 };
    const rF = { total: 330000, count: 3, fileName: "ck.xlsx + b.csv", uploadedAt: 500, items: [mk("FT111111", "Base", 210000), mk("FT222222", "B2", 60000), mk("", "AppNoRef", 60000)], excludedItems: [], excludedTotal: 0 };
    runAll4(bF, lF, rF, (m, tag) => {
      assert.equal(m.total, 330000, tag);
      assert.equal(m.count, 3, tag);
    });

    // Fuzzer-surfaced invariants: T=34 (pTx cleared when all tokens excluded) & T=486 (dedupe vs exclude+restore)
    const b34 = { total: 130000, count: 2, fileName: "ck.xlsx", uploadedAt: 100, items: [mk("FT100003", "Tx3a", 80000), mk("FT100001", "Tx1a", 50000)], excludedItems: [], excludedTotal: 0 };
    const l34 = sb13.stripDayHeavyDetails({ ckDvReport: JSON.parse(JSON.stringify(b34)) }).day.ckDvReport;
    const dR34 = { ckDvReport: JSON.parse(JSON.stringify(b34)) };
    sb13.excludeCkDvItemFromDay(dR34, sb13.buildCkItemIdMap(dR34.ckDvReport.items).get(dR34.ckDvReport.items[0]), "bo", "QL");
    sb13.excludeCkDvItemFromDay(dR34, sb13.buildCkItemIdMap(dR34.ckDvReport.items).get(dR34.ckDvReport.items[0]), "bo", "QL");
    runAll4(b34, l34, dR34.ckDvReport, (m, tag) => {
      assert.equal(m.total, 0, tag);
      assert.equal(m.count, 0, tag);
      assert.ok(!m.pTx, tag);
    });

    const b486 = {
      total: 290000, count: 3, fileName: "ck.xlsx", uploadedAt: 100,
      items: [mk("FT100001", "Tx1a", 50000), mk("FT100002", "Tx2a", 120000, "TK1"), mk("FT100002", "Tx2b", 120000, "TK2")],
      excludedItems: [{ ...mk("FT100002", "Tx2b", 120000, "TK2"), manualExcluded: true, reason: "b", excludedAt: 50 }],
      excludedTotal: 120000
    };
    const dL486 = { ckDvReport: JSON.parse(JSON.stringify(b486)) }; sb13.dedupeCkDvReportItems(dL486);
    const dR486 = { ckDvReport: JSON.parse(JSON.stringify(b486)) };
    sb13.excludeCkDvItemFromDay(dR486, sb13.buildCkItemIdMap(dR486.ckDvReport.items).get(dR486.ckDvReport.items[1]), "bo", "QL");
    sb13.restoreExcludedCkDvItemToDay(dR486, 0);
    const dR486p = sb13.stripDayHeavyDetails({ ckDvReport: JSON.parse(JSON.stringify(dR486.ckDvReport)) }).day.ckDvReport;
    runAll4(b486, dL486.ckDvReport, dR486p, (m, tag) => {
      assert.equal(m.total, 170000, tag);
      assert.equal(m.count, 2, tag);
      assert.equal(sb13.parseCkDvPTx(m.pTx).length, 2, tag);
    });
  } finally {
    sb13.__clearTimers();
  }
});

test("Tier-5 Loop-14 (R13 Finding 1, C28 Bugs 1-4, C27 Bug 2 + Caveat 3, Order-Independent ckDv Fuzzer): mọi tổ hợp tuần tự & hoán đổi 4 chiều + post-prune CK claims", async () => {
  const sb14 = createM5Sandbox();
  try {
    const mk = (ref, desc, amount, counterAcc = "TK1") => ({ date: "06/12", counterAcc, ref, desc, amount });
    const canonReport = (r, ignoreReasonText) => !r ? null : ({
      total: Number(r.total) || 0,
      count: Number(r.count) || 0,
      fileName: String(r.fileName || ""),
      pruned: !!r.pruned,
      pTx: String(r.pTx || ""),
      repId: String(r.repId || ""),
      items: (r.items || []).map(x => `${x.date || ""}|${x.counterAcc || ""}|${x.ref || ""}|${x.desc || ""}|${Number(x.amount) || 0}`),
      excludedTotal: Number(r.excludedTotal) || 0,
      excludedItems: (r.excludedItems || []).map(x => ({
        date: x.date || "", counterAcc: x.counterAcc || "", ref: x.ref || "", desc: x.desc || "", amount: Number(x.amount) || 0,
        manualExcluded: !!x.manualExcluded, ...(x.crm ? { crm: true } : {}),
        ...(ignoreReasonText ? {} : { reason: x.reason || "", excludedBy: x.excludedBy || "", excludedAt: Number(x.excludedAt) || 0 })
      }))
    });
    const checkAll4 = (b, l, r, label, ignoreReasonText = false) => {
      const runs = [];
      for (const [lu, ru] of [[200, 500], [500, 200], [300, 300]]) {
        const lc = { ...JSON.parse(JSON.stringify(l)), uploadedAt: lu };
        const rc = { ...JSON.parse(JSON.stringify(r)), uploadedAt: ru };
        const mLR = sb14.mergeCkDvReportForManager(b, lc, rc).ckDvReport;
        const mRL = sb14.mergeCkDvReportForManager(b, rc, lc).ckDvReport;
        assert.deepEqual(canonReport(mLR, false), canonReport(mRL, false), `${label} LR!=RL @${lu}-${ru}`);
        runs.push(mLR);
      }
      const ref0 = canonReport(runs[0], ignoreReasonText);
      runs.slice(1).forEach((m, i) => assert.deepEqual(canonReport(m, ignoreReasonText), ref0, `${label} ts-flip idx=${i + 1}`));
      assert.deepEqual(canonReport(sb14.mergeCkDvReportForManager(b, l, l).ckDvReport, false), canonReport(sb14.sanitizeCkDvReportObj(l), false), `${label} idempotence`);
      return runs[0];
    };

    // 1. R13 Finding 1: pruned report with >= 3 copies of txH (Trials 1694, 2110, 2156 + minimal)
    const bR13Min = {
      total: 200000, count: 3, fileName: "ck.xlsx", uploadedAt: 100, pruned: true, items: [],
      pTx: sb14.serializeCkDvPTx([mk("FT100001", "T1a", 50000), mk("FT100001", "T1b", 50000, "TK2"), mk("FT900009", "K", 100000)].map(sb14.ckDvItemToken)),
      excludedItems: [
        { ...mk("FT100001", "T1c", 50000, "TK3"), manualExcluded: true, reason: "r1", excludedAt: 80 },
        { ...mk("FT100001", "T1d", 50000, "TK4"), manualExcluded: true, reason: "r2", excludedAt: 85 }
      ],
      excludedTotal: 100000
    };
    const dLMin = { ckDvReport: JSON.parse(JSON.stringify(bR13Min)) };
    sb14.dedupeCkDvReportItems(dLMin);
    assert.equal(sb14.isCkDvReportSideUpload(bR13Min, dLMin.ckDvReport), false);
    const dRMin = { ckDvReport: JSON.parse(JSON.stringify(bR13Min)) };
    dRMin.ckDvReport.items.push(mk("FT600006", "A6", 140000));
    dRMin.ckDvReport.total = 340000; dRMin.ckDvReport.count = 4; dRMin.ckDvReport.fileName = "ck.xlsx + r.csv";
    const mMin = checkAll4(bR13Min, dLMin.ckDvReport, dRMin.ckDvReport, "R13_min");
    assert.equal(mMin.total, 340000); assert.equal(mMin.count, 4); assert.equal(mMin.excludedItems.length, 1);

    const b2110 = {
      total: 220000, count: 3, fileName: "ck.xlsx", uploadedAt: 100, pruned: true, items: [],
      pTx: sb14.serializeCkDvPTx([mk("FT100001", "T1p1", 50000), mk("FT100001", "T1p2", 50000, "TK2"), mk("FT900001", "K1", 120000)].map(sb14.ckDvItemToken)),
      excludedItems: [
        { ...mk("FT100001", "T1a", 50000, "TK3"), manualExcluded: true, reason: "r1", excludedAt: 80 },
        { ...mk("FT100001", "T1b", 50000, "TK4"), manualExcluded: true, reason: "r2", excludedAt: 85 }
      ],
      excludedTotal: 100000
    };
    const dL2110 = { ckDvReport: JSON.parse(JSON.stringify(b2110)) }; sb14.dedupeCkDvReportItems(dL2110);
    const dR2110 = { ckDvReport: JSON.parse(JSON.stringify(b2110)) }; sb14.restoreExcludedCkDvItemToDay(dR2110, 0); sb14.dedupeCkDvReportItems(dR2110);
    const m2110 = checkAll4(b2110, dL2110.ckDvReport, dR2110.ckDvReport, "R13_2110");
    assert.equal(m2110.total, 270000); assert.equal(m2110.count, 4);

    // 2. C28 Bugs 1, 3, 4: NEW_BUG_C / t=24, t=647, V3, HYP_1 & converse
    const bNewC = {
      total: 250000, count: 4, fileName: "ck.xlsx", uploadedAt: 100,
      items: [mk("FT100001", "A2", 50000, "TK2"), mk("FT100001", "A3", 50000, "TK3"), mk("FT100001", "A4", 50000, "TK4"), mk("FT100002", "G1", 100000)],
      excludedItems: [{ ...mk("FT100001", "A1", 50000), manualExcluded: true, reason: "r1", excludedAt: 90 }],
      excludedTotal: 50000
    };
    let dLNewC = { ckDvReport: JSON.parse(JSON.stringify(bNewC)) };
    sb14.excludeCkDvItemFromDay(dLNewC, sb14.buildCkItemIdMap(dLNewC.ckDvReport.items).get(dLNewC.ckDvReport.items[0]), "dropA2", "QL");
    dLNewC = sb14.stripDayHeavyDetails(dLNewC).day;
    sb14.dedupeCkDvReportItems(dLNewC);
    const dRNewC = { ckDvReport: JSON.parse(JSON.stringify(bNewC)) };
    dRNewC.ckDvReport.items.push(mk("FT200001", "F1", 150000));
    dRNewC.ckDvReport.total = 400000; dRNewC.ckDvReport.count = 5; dRNewC.ckDvReport.fileName = "ck.xlsx + r.csv";
    const mNewC = checkAll4(bNewC, dLNewC.ckDvReport, dRNewC.ckDvReport, "C28_NEW_BUG_C");
    assert.equal(mNewC.total, 350000); assert.equal(mNewC.count, 4); assert.equal(mNewC.pruned, true);

    const bV3 = {
      total: 220000, count: 3, fileName: "ck.xlsx", uploadedAt: 100,
      items: [mk("FT100001", "A3", 50000, "TK3"), mk("FT100001", "A4", 50000, "TK4"), mk("FT100002", "B", 120000)],
      excludedItems: [{ ...mk("FT100001", "A2", 50000, "TK2"), manualExcluded: true, reason: "r", excludedAt: 80 }],
      excludedTotal: 50000
    };
    const dLV3 = { ckDvReport: JSON.parse(JSON.stringify(bV3)) };
    sb14.excludeCkDvItemFromDay(dLV3, sb14.buildCkItemIdMap(dLV3.ckDvReport.items).get(dLV3.ckDvReport.items[0]), "ex3", "QL");
    sb14.excludeCkDvItemFromDay(dLV3, sb14.buildCkItemIdMap(dLV3.ckDvReport.items).get(dLV3.ckDvReport.items[0]), "ex4", "QL");
    sb14.dedupeCkDvReportItems(dLV3);
    dLV3.ckDvReport.items.push(mk("FT200001", "F1", 100000));
    dLV3.ckDvReport.total = 220000; dLV3.ckDvReport.count = 2; dLV3.ckDvReport.fileName = "ck.xlsx + l.csv";
    const dRV3 = { ckDvReport: JSON.parse(JSON.stringify(bV3)) };
    sb14.dedupeCkDvReportItems(dRV3); sb14.restoreExcludedCkDvItemToDay(dRV3, 0);
    dRV3.ckDvReport.items.push(mk("FT200002", "G1", 200000));
    dRV3.ckDvReport.total = 420000; dRV3.ckDvReport.count = 4; dRV3.ckDvReport.fileName = "ck.xlsx + r.csv";
    const mV3 = checkAll4(bV3, dLV3.ckDvReport, dRV3.ckDvReport, "C28_V3");
    assert.equal(mV3.total, 420000); assert.equal(mV3.count, 3);

    const bHyp = {
      total: 100000, count: 1, fileName: "ck.xlsx", uploadedAt: 100,
      items: [mk("FT000001", "Base", 100000)],
      excludedItems: [{ ...mk("FT000002", "M", 50000), manualExcluded: true, reason: "r", excludedAt: 80 }],
      excludedTotal: 50000
    };
    const lHyp = { total: 350000, count: 3, fileName: "ck.xlsx + e1.csv", uploadedAt: 200, items: [mk("FT000001", "Base", 100000), mk("FT000002", "M", 50000), mk("FT111111", "Ov", 200000)], excludedItems: [], excludedTotal: 0 };
    const rHyp = { total: 300000, count: 2, fileName: "ck.xlsx + e1.csv", uploadedAt: 500, pruned: true, items: [], excludedItems: [{ ...mk("FT000002", "M", 50000), manualExcluded: true, reason: "r", excludedAt: 80 }], excludedTotal: 50000 };
    const mHyp = checkAll4(bHyp, lHyp, rHyp, "C28_HYP1");
    assert.equal(mHyp.total, 350000); assert.equal(mHyp.count, 3); assert.equal(mHyp.pruned, true); assert.equal(mHyp.excludedItems.length, 0);

    // 3. C28 Bug 2: fnLen = 138, 139, 140 CRM-only vs normal [Gộp thêm] via processUploadedReport
    const { td, tm, ty, ddmmyyyy } = getVnToday(sb14);
    const origConfirm14 = sb14.uiConfirm;
    sb14.uiConfirm = async () => true;
    try {
      for (const fnLen of [138, 139, 140]) {
        const mEnv = resetSandboxDayEnv(sb14, { day: td, month: tm, year: ty });
        const fn = `${"a".repeat(fnLen - 5)}.xlsx`;
        vm.runInContext(`uploadContext = { day: ${td}, type: "ck_dv", fileName: ${JSON.stringify(fn)}, fromFile: true };`, sb14);
        sb14.document.getElementById("reportPasteArea").value = `Ngày giao dịch\tGhi có\tTài khoản đối ứng\tBút toán\tMô tả\n${ddmmyyyy} 09:00\t100,000\t111\tFT000001\tBase1`;
        await sb14.processUploadedReport();
        mEnv.days[td].ckDvReport.excludedItems.push({ ...mk("M00001", "M1", 50000), manualExcluded: true, reason: "m1", excludedAt: 90 });
        mEnv.days[td].ckDvReport.excludedTotal = 50000;
        const bDay = sb14.stripDayHeavyDetails(JSON.parse(JSON.stringify(mEnv.days[td]))).day;

        mEnv.days[td] = JSON.parse(JSON.stringify(bDay));
        vm.runInContext(`uploadContext = { day: ${td}, type: "ck_dv", fileName: "crm.xlsx", fromFile: true };`, sb14);
        sb14.document.getElementById("reportPasteArea").value = `Ngày giao dịch\tGhi có\tTài khoản đối ứng\tBút toán\tMô tả\n${ddmmyyyy} 09:10\t75,000\t101001001815018\tTT900001\tNOP CRM`;
        await sb14.processUploadedReport();
        const lCrm = JSON.parse(JSON.stringify(mEnv.days[td].ckDvReport));

        mEnv.days[td] = JSON.parse(JSON.stringify(bDay));
        vm.runInContext(`uploadContext = { day: ${td}, type: "ck_dv", fileName: "norm.xlsx", fromFile: true };`, sb14);
        sb14.document.getElementById("reportPasteArea").value = `Ngày giao dịch\tGhi có\tTài khoản đối ứng\tBút toán\tMô tả\n${ddmmyyyy} 09:15\t200,000\t111\tFT222222\tAdd2`;
        await sb14.processUploadedReport();
        const rNorm = JSON.parse(JSON.stringify(mEnv.days[td].ckDvReport));

        assert.equal(sb14.isCkDvSideReplace(bDay.ckDvReport, lCrm), false);
        assert.equal(sb14.isCkDvSideReplace(bDay.ckDvReport, rNorm), false);
        const mB = checkAll4(bDay.ckDvReport, lCrm, rNorm, `BUG_B_${fnLen}`);
        assert.equal(mB.total, 300000); assert.equal(mB.count, 2); assert.equal(mB.pruned, true); assert.equal(mB.excludedItems.length, 2);
      }
    } finally {
      sb14.uiConfirm = origConfirm14;
    }

    // 4. C27 Bug 2 + Caveat 3: post-prune [Gộp thêm] CK claims, singleExcl, twin #2->#1 & pre-prune twin preservation
    const pruneTs = 1796526000000;
    const itA = mk("FT_PP1", "PP1", 200000), itB = mk("FT_PP2", "PP2", 300000);
    const bPP = sb14.createEmptyDay();
    bPP.ckDvReport = {
      total: 950000, count: 5, fileName: "old.xlsx + add.xlsx", uploadedAt: pruneTs + 2000,
      items: [itA, itB], excludedItems: [], excludedTotal: 0, pruned: true, repId: "r_pp",
      pTx: sb14.serializeCkDvPTx([mk("FT_OLD", "Old", 450000)].map(sb14.ckDvItemToken))
    };
    const idMapPP = sb14.buildCkItemIdMap(bPP.ckDvReport.items);
    const idA = idMapPP.get(itA), idB = idMapPP.get(itB);
    bPP.ckClaims[4] = [idA]; bPP.vals.ck_dv[4] = 250000;
    const lPP = JSON.parse(JSON.stringify(bPP)); lPP.ckClaims[4] = [idA, idB]; lPP.vals.ck_dv[4] = 550000;
    const rPP = JSON.parse(JSON.stringify(bPP)); rPP.ckClaims[4] = []; rPP.ckClaims[0] = [idA]; rPP.vals.ck_dv[4] = 50000; rPP.vals.ck_dv[0] = 200000;
    for (const [s1, s2, stf, sl] of [[lPP, rPP, true, 4], [lPP, rPP, false, -1], [rPP, lPP, false, -1]]) {
      const m = sb14.mergeDayThreeWay(bPP, s1, s2, stf, sl).merged;
      assert.deepEqual(Array.from(m.ckClaims[4]), [idB]);
      assert.equal(m.vals.ck_dv[4], 350000);
      assert.equal(m.vals.ck_dv[0], 200000);
    }

    const itSing = mk("FT_SINGLE", "Single", 200000);
    const bSing = sb14.createEmptyDay();
    bSing.ckDvReport = { ...JSON.parse(JSON.stringify(bPP.ckDvReport)), total: 650000, count: 4, items: [itSing] };
    const idSing = sb14.buildCkItemIdMap(bSing.ckDvReport.items).get(itSing);
    const lSing = JSON.parse(JSON.stringify(bSing)); lSing.ckClaims[4] = [idSing]; lSing.vals.ck_dv[4] = 200000;
    const rSing = JSON.parse(JSON.stringify(bSing)); sb14.excludeCkDvItemFromDay(rSing, idSing, "bo", "QL");
    for (const [s1, s2] of [[lSing, rSing], [rSing, lSing]]) {
      const mS = sb14.mergeDayThreeWay(bSing, s1, s2, false, -1).merged;
      assert.deepEqual(Array.from(mS.ckClaims[4]), []);
      assert.equal(mS.vals.ck_dv[4], 0);
    }

    const x1 = mk("FT_CV3", "TwinX", 150000), x2 = mk("FT_CV3", "TwinX", 150000);
    const xId = sb14.ckItemBaseId(x2);
    const dCav = sb14.createEmptyDay();
    dCav.ckDvReport = {
      total: 150000, count: 1, fileName: "old.xlsx", uploadedAt: pruneTs - 1000,
      items: [], pTx: sb14.serializeCkDvPTx([sb14.ckDvItemToken(x2)]),
      excludedItems: [{ ...x1, manualExcluded: true, reason: "pre", excludedAt: pruneTs - 2000 }],
      excludedTotal: 150000, pruned: true, repId: "r_cv3"
    };
    dCav.ckClaims[4] = [xId]; dCav.vals.ck_dv[4] = 150000;
    assert.equal(sb14.hasActiveUnprunedCkDvItems(dCav.ckDvReport), false);
    const ovCav0 = sb14.applyStaffSlotOverlayToDay(JSON.parse(JSON.stringify(dCav)), 4, { payload: JSON.stringify(sb14.extractStaffSlotSlice(dCav, 4)), updatedAt: pruneTs + 100 });
    assert.deepEqual(Array.from(ovCav0.day.ckClaims[4]), [xId]);
    const yIt = mk("FT_Y_ADD", "YAdd", 100000);
    const dCavY = JSON.parse(JSON.stringify(dCav));
    dCavY.ckDvReport.items = [yIt]; dCavY.ckDvReport.total = 250000; dCavY.ckDvReport.count = 2; dCavY.ckDvReport.uploadedAt = pruneTs + 500;
    const yId = sb14.buildCkItemIdMap(dCavY.ckDvReport.items).get(yIt);
    const lCavY = JSON.parse(JSON.stringify(dCavY)); lCavY.ckClaims[4] = [xId, yId]; lCavY.vals.ck_dv[4] = 250000;
    const ovCavY = sb14.applyStaffSlotOverlayToDay(JSON.parse(JSON.stringify(dCavY)), 4, { payload: JSON.stringify(sb14.extractStaffSlotSlice(lCavY, 4)), updatedAt: pruneTs + 600 });
    assert.deepEqual(Array.from(ovCavY.day.ckClaims[4]), [xId, yId]);

    // 5. Permanent deterministic multi-step sequence + timestamp-flip fuzzer (strict + LWW reason edits)
    const TX_POOL = [
      () => mk("FT100001", "T1_A", 50000, "TK1"), () => mk("FT100001", "T1_B", 50000, "TK2"),
      () => mk("FT100001", "T1_A", 50000, "TK1"), () => mk("FT100002", "T2_A", 120000, "TK1"),
      () => mk("", "NoRef_X", 70000, "TK1"), () => mk("FT300003", "T3_K", 200000, "TK1")
    ];
    const APP_POOL = [
      () => mk("FT500005", "App5", 110000, "TK9"), () => mk("FT600006", "App6", 140000, "TK9"),
      () => mk("", "AppNoRef", 60000, "TK8")
    ];
    for (const [seed, trials, allowReasonEdit] of [[20261217, 1500, false], [987654321, 1500, true]]) {
      let s = seed >>> 0;
      const rnd = () => { s = (s * 1664525 + 1013904223) >>> 0; return s / 4294967296; };
      const pick = (a) => a[Math.floor(rnd() * a.length)];
      const rInt = (lo, hi) => lo + Math.floor(rnd() * (hi - lo + 1));
      for (let t = 0; t < trials; t++) {
        const bItems = Array.from({ length: rInt(1, 4) }, () => pick(TX_POOL)());
        const bMan = Array.from({ length: rInt(0, 2) }, (_, idx) => ({ ...pick(TX_POOL)(), manualExcluded: true, reason: `bR${idx}`, excludedBy: "QL0", excludedAt: 50 + idx }));
        const fnLen = pick([7, 138, 139, 140]);
        let bDay = {
          ckDvReport: sb14.sanitizeCkDvReportObj({
            total: bItems.reduce((a, x) => a + x.amount, 0), count: bItems.length,
            fileName: fnLen === 7 ? "ck.xlsx" : `${"a".repeat(fnLen - 5)}.xlsx`,
            uploadedAt: 100, items: bItems, excludedItems: bMan,
            excludedTotal: bMan.reduce((a, x) => a + x.amount, 0), pruned: false,
            ...(rnd() < 0.7 ? { repId: `r_${t % 11}` } : {})
          })
        };
        if (rnd() < 0.45) {
          bDay = sb14.stripDayHeavyDetails(bDay).day;
          if (rnd() < 0.35) { const p = pick(APP_POOL)(); bDay.ckDvReport.items.push(p); bDay.ckDvReport.total += p.amount; bDay.ckDvReport.count += 1; }
        }
        const evolve = (tag) => {
          let d = JSON.parse(JSON.stringify(bDay));
          for (let st = 0; st < rInt(1, 4); st++) {
            const rep = d.ckDvReport;
            const op = pick(["excl", "rest", "dedupe", "app", "app_crm", "prune", ...(allowReasonEdit ? ["edit_reason"] : [])]);
            if (op === "excl" && rep.items.length > 0) {
              const id = sb14.buildCkItemIdMap(rep.items).get(rep.items[rInt(0, rep.items.length - 1)]);
              const exR = sb14.excludeCkDvItemFromDay(d, id, allowReasonEdit ? `${tag}_r_${st}` : "bo", allowReasonEdit ? `QL_${tag}` : "QL");
              if (!allowReasonEdit && exR.ok && exR.item) exR.item.excludedAt = 150;
            } else if (op === "rest") {
              const mIdxs = rep.excludedItems.map((x, i) => x.manualExcluded ? i : -1).filter(i => i >= 0);
              if (mIdxs.length) sb14.restoreExcludedCkDvItemToDay(d, pick(mIdxs));
            } else if (op === "dedupe") {
              sb14.dedupeCkDvReportItems(d);
            } else if (op === "app") {
              const cand = pick(APP_POOL)();
              const exist = new Set([...rep.items.map(x => x.ref).filter(r => r.length >= 6), ...rep.excludedItems.map(x => x.ref).filter(r => r.length >= 6), ...(rep.pruned ? sb14.parseCkDvPTx(rep.pTx).map(x => x.txH) : [])]);
              if (!cand.ref || (!exist.has(cand.ref) && !exist.has(sb14.ckDvItemToken(cand).txH))) {
                rep.items.push(cand); rep.total += cand.amount; rep.count += 1; rep.fileName = `${rep.fileName} + ${tag}_${st}.csv`.slice(0, 140);
              }
            } else if (op === "app_crm") {
              const crm = { ...mk(`TT${tag}${st}00`, "CRM", 60000, "101001001815018"), crm: true };
              if (!rep.excludedItems.some(x => x.ref === crm.ref)) { rep.excludedItems.push(crm); rep.excludedTotal += crm.amount; rep.fileName = `${rep.fileName} + crm.csv`.slice(0, 140); }
            } else if (op === "prune") {
              d = sb14.stripDayHeavyDetails(d).day;
            } else if (op === "edit_reason") {
              const mIdxs = rep.excludedItems.map((x, i) => x.manualExcluded ? i : -1).filter(i => i >= 0);
              if (mIdxs.length) rep.excludedItems[pick(mIdxs)].reason = `edit_${tag}_${st}`;
            }
          }
          return sb14.sanitizeCkDvReportObj(d.ckDvReport);
        };
        checkAll4(bDay.ckDvReport, evolve("L"), evolve("R"), `fuzz_${seed}_t=${t}`, allowReasonEdit);
      }
    }
  } finally {
    sb14.__clearTimers();
  }
});

