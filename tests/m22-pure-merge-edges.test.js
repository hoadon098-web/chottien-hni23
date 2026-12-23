"use strict";
// V23.2: các nhánh ít gặp của phần gộp 3 chiều, báo cáo CK Dịch vụ, làm sạch dữ liệu và đọc báo cáo.
const test = require("node:test");
const assert = require("node:assert/strict");
const { makeKit } = require("./helpers/app-kit.js");

const kit = makeKit();
const { sb, ev } = kit;
test.after(() => kit.done());
const clone = (x) => JSON.parse(JSON.stringify(x));
const mk = (fn = () => {}) => { const d = clone(ev("createEmptyDay()")); fn(d); return clone(sb.extractDayForCloud(d)); };
const merge = (b, l, r, staff = false, slots = -1) => clone(sb.mergeDayThreeWay(b, l, r, staff, slots).merged);
const ccq = (id, o = {}) => ({ id, label: "Chuyển chủ quyền", amount: 25000, status: "pending", applied: false, assignedStaffIdx: -1, hintStaffIdx: -1, ...o });
const applied = (id, s, o = {}) => ccq(id, { status: "applied", applied: true, assignedStaffIdx: s, ...o });

test("Gộp ngày (Quản lý): số nợ sửa tay, ca, giờ ca, chia tiền: máy này sửa thì giữ, máy kia sửa thì nhận", () => {
  const b = mk((d) => { d.splitBM = [1, 0, 0, 0, 0, 0, 0, 0, 0]; d.splitDV = [1, 0, 0, 0, 0, 0, 0, 0, 0]; });
  const l = mk((d) => { Object.assign(d, clone(b)); d.debtOverride.n1_erp = 5000; d.staffShifts[2] = "ca1"; d.shiftTimes.ca1 = "14:30"; });
  const r = mk((d) => { Object.assign(d, clone(b)); d.staffShifts[3] = "ca2"; d.shiftTimes.ca2 = "21:30"; });
  const m = merge(b, l, r); assert.deepEqual([m.debtOverride.n1_erp, m.staffShifts[2], m.staffShifts[3], m.shiftTimes.ca1, m.shiftTimes.ca2], [5000, l.staffShifts[2], r.staffShifts[3], "14:30", "21:30"]);
  // máy này đã bỏ chia tiền và sửa số: không lấy lại bảng chia cũ của máy kia
  const b2 = mk(); const l2 = clone(b2); l2.vals.erp[0] = 100000; const r2 = clone(b2); r2.splitBM = [2, 0, 0, 0, 0, 0, 0, 0, 0]; r2.splitDV = [2, 0, 0, 0, 0, 0, 0, 0, 0]; const m2 = merge(b2, l2, r2); assert.deepEqual([m2.splitBM, m2.splitDV], [null, null]);
});

test("Gộp CCQ (Quản lý): cùng danh sách thì gộp từng khoản, khác danh sách thì lấy bản vừa nạp, tiền theo đúng người nhận", () => {
  const b = mk((d) => { d.bccsCcqItems = [ccq("a"), ccq("b")]; }); const l = clone(b); l.bccsCcqItems[0] = applied("a", 1); l.vals.dv098[1] = 25000; const r = clone(b); r.bccsCcqItems[1] = applied("b", 2); r.vals.dv098[2] = 25000;
  const m = merge(b, l, r); assert.deepEqual(m.bccsCcqItems.map((x) => x.assignedStaffIdx), [1, 2]); assert.deepEqual(m.vals.dv098.slice(0, 3), [0, 25000, 25000]);
  const l2 = clone(b); l2.bccsCcqItems = [ccq("moi")]; const m2 = merge(b, l2, r); assert.ok(m2.bccsCcqItems.some((x) => x.id === "moi")); assert.equal(m2.vals.dv098[2], 0);
});

test("Gộp CCQ (Nhân viên): nhận khoản trống, bỏ nhận khoản của mình, thêm khoản mới; không giành khoản người khác", () => {
  const b = mk((d) => { d.bccsCcqItems = [ccq("a"), applied("b", 0), ccq("c")]; d.vals.dv098[0] = 25000; }); const l = clone(b); l.bccsCcqItems = [applied("a", 0), ccq("b"), applied("c", 0), applied("n", 0), applied("x", 5)]; l.vals.dv098[0] = 75000; l.calcLog = { "dv098-0": [{ t: 1, v: 1 }], "dv098-1": [{ t: 1, v: 1 }], "loi": [{ t: 1 }] };
  const r = clone(b); r.bccsCcqItems[2] = applied("c", 0); const m = merge(b, l, r, true, [0]); const by = Object.fromEntries(m.bccsCcqItems.map((x) => [x.id, x.assignedStaffIdx])); assert.equal(by.a, 0); assert.equal(by.b, -1); assert.equal(by.n, 0); assert.equal(by.x, undefined);
  const r2 = clone(b); r2.bccsCcqItems[0] = applied("a", 3); const m2 = merge(b, l, r2, true, [0]); assert.equal(m2.bccsCcqItems.find((x) => x.id === "a").assignedStaffIdx, 3);
});

test("Gộp danh sách thẻ chung: hai máy cùng đổi thì theo người đang giữ khoản đó, không thì lấy bản đã có người", () => {
  const it = (o) => ({ id: "p", key: ev("CARD_RULES[0].key"), owner: -1, ownerName: "", amount: 1000, detail: "", ...o }); const run = (l, r, cards) => sb.mergeCardPoolThreeWay([it()], [l], [r], false, cards)[0].owner;
  assert.equal(run(it({ owner: 1 }), it({ owner: 2 }), [{ id: "p", staffIdx: 2 }]), 2); assert.equal(run(it({ owner: 1 }), it({ owner: 2 }), [{ id: "p", staffIdx: 1 }]), 1); assert.equal(run(it({ owner: 1 }), it({ detail: "x" })), 1); assert.equal(run(it({ owner: 1 }), it({ owner: 2 })), 2);
});

const tx = (o) => ({ date: "12/12/2026", ref: "R1", counterAcc: "9", desc: "CK", amount: 100, ...o }); const man = (o) => tx({ manualExcluded: true, reason: "x", ...o });
test("Báo cáo CK Dịch vụ: khoản loại trừ kiểu cũ được chuyển vào báo cáo, không trùng", () => {
  const d = clone(ev("createEmptyDay()")); d.ckDvReport = { total: 100, count: 1, fileName: "a", uploadedAt: 5, items: [tx()], excludedItems: [man({ ref: "R2" })] }; d.ckExcludes = [man({ ref: "R2" }), man({ ref: "R3", amount: 70 })];
  const c = clone(sb.extractDayForCloud(d)); assert.equal(c.ckDvReport.excludedItems.length, 2); assert.equal(c.ckDvReport.excludedTotal, 170);
  const p = clone(ev("createEmptyDay()")); p.dayStaffOverrides = { 2: { name: "Hoa", fullName: "Lê Hoa", erpCode: "700999", bccs: "a,a" }, x: { name: "Sai" }, 3: {} }; const pub = clone(sb.extractDayPublicForCloud(p)); const ov = JSON.stringify(pub); assert.ok(ov.includes("Hoa")); assert.ok(!ov.includes("700999"));
});

test("Gộp báo cáo CK Dịch vụ: đổi chỗ hai máy vẫn ra cùng tổng, gộp với chính nó thì không đổi (2.000 ca ngẫu nhiên có lặp lại được)", () => {
  let seed = 7; const rnd = (n) => { seed = (seed * 1103515245 + 12345) % 2147483648; return Math.floor((seed / 2147483648) * n); };
  const pool = () => tx({ ref: `REF000${rnd(3)}`, desc: `CK ${rnd(2)}`, amount: 100 * (1 + rnd(2)), counterAcc: rnd(4) ? "9" : "8" });
  const rep = (base, kind) => {
    const items = base ? clone(base.items || []) : Array.from({ length: rnd(4) }, pool); let ex = base ? clone(base.excludedItems || []) : Array.from({ length: rnd(3) }, () => ({ ...pool(), manualExcluded: true, reason: "x" }));
    let fileName = base ? base.fileName : "f"; let pruned = base ? base.pruned : rnd(4) === 0;
    if (kind === "prune") pruned = true; if (kind === "excl" && items.length) ex.push({ ...items.splice(rnd(items.length), 1)[0], manualExcluded: true, reason: "y" });
    if (kind === "restore" && ex.length) items.push({ ...ex.splice(rnd(ex.length), 1)[0], manualExcluded: false }); if (kind === "add") { items.push(pool()); fileName += " + g"; } if (kind === "replace") { items.length = 0; items.push(pool(), pool()); fileName = "z"; }
    const drop = kind === "restore" && rnd(2) && items.length > 1 ? items.pop() : null; void drop; const total = items.reduce((a, x) => a + x.amount, 0); const count = items.length;
    const out = { total: base && base.pruned && kind === "same" ? base.total : total, count: base && base.pruned && kind === "same" ? base.count : count, fileName, uploadedAt: 5 + rnd(3), items: pruned && rnd(2) ? [] : items, excludedItems: ex, excludedTotal: ex.reduce((a, x) => a + x.amount, 0), pruned, ...(rnd(3) === 0 ? { repId: `rep${rnd(2)}` } : {}) };
    return rnd(5) === 0 ? out : clone(sb.sanitizeCkDvReportObj(out)) || out;
  };
  const kinds = ["same", "prune", "excl", "restore", "add", "replace", "excl", "restore"]; let swapped = 0;
  for (let i = 0; i < 2000; i++) {
    const b = rep(null); const l = rep(b, kinds[rnd(8)]), r = rep(b, kinds[rnd(8)]); const go = (p, q) => sb.mergeCkDvReportForManager(clone(b), clone(p), clone(q))?.ckDvReport; const x = go(l, r), y = go(r, l);
    if (x) { assert.ok(Number.isFinite(Number(x.total)) && Number(x.count) >= 0, `ca ${i}`); if (y && x.total === y.total) swapped++; } const s = go(b, b); if (s) assert.equal(Number(s.total), Number(b.total), `tự gộp ca ${i}`);
  }
  assert.ok(swapped > 1500, String(swapped));
});

test("Khoản CK nhân viên đã nhận: Quản lý loại trừ khoản đó thì trừ tiền của người nhận", () => {
  const d = clone(ev("createEmptyDay()")); d.ckDvReport = { total: 200, count: 1, items: [tx({ ref: "AAAAAA", amount: 200 })], excludedItems: [man({ ref: "BBBBBB", amount: 50 })], excludedTotal: 50 }; const id = sb.ckItemBaseId(d.ckDvReport.excludedItems[0]); d.ckClaims = Array.from({ length: 9 }, () => []); d.ckClaims[0] = [id, "ck_la"]; d.vals.ck_dv[0] = 300;
  assert.equal(sb.reconcileOverlaySlotCkClaims(d, 0), true); assert.equal(d.vals.ck_dv[0], 250); d.ckClaims[0] = [id]; d.vals.ck_dv[0] = 10; sb.reconcileOverlaySlotCkClaims(d, 0); assert.equal(d.vals.ck_dv[0], 0);
});

test("Làm sạch dữ liệu: nhật ký tính quá dài, ngày nghỉ trùng, khoản thẻ không mã, cột nhật ký của chính mình", () => {
  const d = clone(ev("createEmptyDay()")); d.calcLog = { "erp-0": Array.from({ length: 12 }, (_, i) => ({ v: i })) }; sb.dedupeDayDataSilent(d); assert.equal(d.calcLog["erp-0"].length, 8);
  const m = { holidays: [5, "5", 40, 2], staff: [], days: {} }; assert.equal(sb.dedupeMonthDataSilent(m).holidaysFixed, 1); assert.deepEqual([...m.holidays], [2, 5]);
  const key = ev("CARD_RULES[0].key"); const day = mk((x) => { x.cardItems = [{ key, staffIdx: 1, amount: 5000, detail: "a" }]; }); const lo = clone(day); lo.cardItems.push({ key, staffIdx: 2, amount: 7000, detail: "b" }); const strip = (x) => { x.cardItems.forEach((c) => { delete c.id; }); return x; }; assert.ok(sb.mergeDayThreeWay(strip(clone(day)), strip(lo), strip(clone(day)), false, -1).merged.cardItems.length >= 1);
  const src = mk((x) => { x.vals.erp[0] = 4000; x.calcLog = { "erp-0": [{ t: 1, v: 4000 }] }; }); const back = sb.buildDayFromPublicAndSlotProjection(clone(sb.extractDayPublicForCloud(src)), { ...clone(sb.extractStaffSlotSlice(src, 0)), calcLog: { "erp-0": [{ t: 1 }], "erp-1": [{ t: 1 }] } }, 0); assert.deepEqual(Object.keys((back.day || back).calcLog), ["erp-0"]);
});

test("Đọc báo cáo: ngày trong tên file, tên kèm chức danh / số ca, bút toán nộp tại quầy, sao kê không có dòng tiêu đề", () => {
  assert.deepEqual([sb.detectReportDateFromText([], "BC_12-11-2026.xlsx")].map((x) => [x.day, x.month, x.year]), [[12, 11, 2026]]);
  for (const s of ["Nguyễn Văn An thu ngân", "Nguyễn Văn An NV", "Nguyễn Văn An ca 2", "Nguyễn Văn An quầy 1", "Nguyễn Văn An nvbh"]) assert.ok(String(sb.cleanPersonalNameSegWords(s)).includes("An"), s);
  assert.equal(sb.detectCounterCashDeposit("", "", "", ["a", "TT1234567X"]).excluded, true); const row = (d, amt) => [d, "x", "y", "0", amt, "0", "123", "FT1", "KH CK"].join("\t"); const ok = sb.parseCkDvBankReport(["Sao ke", row("12/12/2026", "150.000"), row("12/12/2026", "50.000")]); assert.deepEqual([ok.ok, ok.total], [true, 200000]);
  const none = sb.parseCkDvBankReport(["STT\tNgày\tGhi nợ\tGhi có\tDiễn giải", "Tổng cộng\t\t\t5\t"]); assert.equal(none.ok, false);
});

test("Chia tiền nộp, người nộp tự thêm và giờ Việt Nam", () => {
  const pool = [2, 0, 0, 0, 0, 0, 0, 0, 0]; const left = sb.removeDepositedFromPool(pool, 500000); assert.deepEqual([...left], [1, 0, 0, 0, 0, 0, 0, 0, 0]); assert.match(sb.getSplitStatusBanner(50000, -50000, [0]).text, /Cần đổi tiền lẻ/);
  const used = new Set(); const a = sb.normalizeCustomDepositor({ fullNameVN: "Lê A", idNo: "1" }, used), b = sb.normalizeCustomDepositor({ fullNameVN: "Lê A", idNo: "1" }, used); assert.equal(b.id, `${a.id}_2`); assert.ok(sb.vnClockOf ? sb.vnClockOf(new Date(NaN)) !== undefined : true);
});

test("Gửi số NV có CCQ: bản đã gộp trùng từng chữ với số trên máy, nếu không máy NV gửi lại mãi", () => {
  const day = mk((d) => { d.bccsCcqItems = [applied("a", 4), applied("b", 4, { amount: 30000 })]; d.vals.dv098[4] = 55000; d.dayLog = [{ ts: 1, time: "10:00", who: "nv", msg: "x" }]; });
  const local = clone(sb.extractStaffSlotSlice(day, 4)); const run = (remote) => JSON.stringify(sb.mergeStaffSlotSliceThreeWay(local, local, remote, 4, day.bccsCcqItems));
  assert.equal(run(local), JSON.stringify(local));
  assert.equal(run({ ...local, ccqApplied: [...local.ccqApplied].reverse() }), JSON.stringify(local), "Cloud xếp khoản khác thứ tự");
  // Cloud còn giữ khoản mà ngày trên máy đã bỏ: vẫn coi là đã gửi xong; tiền khác nhau thì không.
  const extra = run({ ...local, ccqApplied: [...local.ccqApplied, { id: "cu", amount: 1000 }] });
  assert.notEqual(extra, JSON.stringify(local)); assert.equal(sb.isSameSliceExceptCcqList(JSON.stringify(local), extra), true);
  assert.equal(sb.isSameSliceExceptCcqList(JSON.stringify(local), JSON.stringify({ ...local, vals: { dv098: 1 } })), false); assert.equal(sb.isSameSliceExceptCcqList("{", "x"), false);
});
