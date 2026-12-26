"use strict";
// V28.0: ngày trước còn mở mà sửa số thì công nợ của ngày nghỉ đã khóa sổ không được đổi âm thầm.
// @seams requireStaffPwForCloud, uiConfirm
const test = require("node:test");
const assert = require("node:assert/strict");
const { makeKit } = require("./helpers/app-kit.js");

const kit = makeKit();
const { sb, ev } = kit;
test.after(() => kit.done());
const flush = () => new Promise(r => setTimeout(r, 0));

// Tháng 12/2026: 12 là Thứ bảy (không nộp), 13 là Chủ nhật đã khóa sổ, gộp công nợ và đã chia tờ. Thứ bảy còn mở.
function openMonth(role = "region") {
  kit.reset({ year: 2026, month: 12, day: 12 });
  ev(`{ const m = ensureMonth(); m.days = {}; m.holidays = []; m.defaultSatSubmit = "Không"; m.prevERP = 0; m.prevDV = 0; ensureMonth(); saveDB("2026-12/day/13");
    m.days[12].vals.bank[0] = 0; m.days[12].vals.thukhac_erp[0] = 5000000; m.days[12].staffDenoms[0] = [10,0,0,0,0,0,0,0,0];
    m.days[13].vals.thukhac_erp[0] = 2000000; m.days[13].staffDenoms[0] = [4,0,0,0,0,0,0,0,0];
    Object.assign(m.days[13], { locked: true, debtMerge: "on", splitBM: [14,0,0,0,0,0,0,0,0], splitDV: Array(9).fill(0) }); }`);
  kit.login(role);
  sb.renderApp();
}
const debt = () => ev("calcDay(13).totalDebtERP");
const locked = () => ev("!!ensureMonth().days[13].locked");
/** Chạy fn với hộp hỏi trả lời sẵn; trả về các câu đã hỏi. */
async function asked(answer, fn) {
  const msgs = [];
  await kit.stub({ uiConfirm: async (m) => { msgs.push(String(m)); return answer; }, requireStaffPwForCloud: (_l, cb) => cb() }, async () => { fn(); await flush(); await flush(); });
  return msgs;
}

test("Sửa Thứ bảy còn mở: app báo số cũ, số mới của Chủ nhật đã khóa; đồng ý thì mở khóa và chia tờ lại", async () => {
  openMonth();
  assert.equal(debt(), 7000000);
  const msgs = await asked(true, () => sb.updVal(12, "thukhac_erp", 0, 9000000));
  assert.equal(msgs.length, 1);
  assert.match(msgs[0], /Ngày 13: ERP 7\.000\.000đ → 11\.000\.000đ/);
  assert.equal(locked(), false);
  assert.equal(ev("ensureMonth().days[13].splitBM"), null);
});

test("Chọn Để sau: ngày vẫn khóa, các ô sửa tiếp theo chỉ nhắc, không hỏi lại từng ô", async () => {
  openMonth();
  const a = await asked(false, () => sb.updVal(12, "thukhac_erp", 0, 9000000));
  sb.renderApp();
  const b = await asked(false, () => sb.updVal(12, "thukhac_erp", 0, 9500000));
  assert.deepEqual([a.length, b.length, locked()], [1, 0, true]);
});

test("Đếm lại tờ tiền Thứ bảy cũng được hỏi, vì giấy nộp Chủ nhật gộp cả tờ tiền đó", async () => {
  openMonth();
  const msgs = await asked(true, () => sb.updStaffDenom(12, 0, 0, 12));
  assert.equal(msgs.length, 1);
  assert.match(msgs[0], /số tờ tiền phải nộp đã đổi/);
});

test("Mở hộp mật khẩu: người dùng đã bấm sang ô khác thì con trỏ không bị kéo về ô đầu", async () => {
  const box = { contains: () => true };
  const mk = () => ({ tagName: "INPUT", n: 0, closest: () => box, focus() { this.n++; } });
  const first = mk(), second = mk();
  const doc = sb.document, oldGet = doc.getElementById, oldActive = Object.getOwnPropertyDescriptor(doc, "activeElement");
  try {
    doc.getElementById = (id) => id === "o-dau" ? first : oldGet.call(doc, id);
    Object.defineProperty(doc, "activeElement", { configurable: true, value: second });
    sb.focusSoon("o-dau", 0); await new Promise(r => setTimeout(r, 5));
    assert.equal(first.n, 0);
    Object.defineProperty(doc, "activeElement", { configurable: true, value: null });
    sb.focusSoon("o-dau", 0); await new Promise(r => setTimeout(r, 5));
    assert.equal(first.n, 1);
  } finally {
    doc.getElementById = oldGet;
    if (oldActive) Object.defineProperty(doc, "activeElement", oldActive); else delete doc.activeElement;
  }
});

test("Không hỏi khi sửa ngày không dính tới ngày đã khóa, khi chỉ sửa ghi chú, hoặc khi là nhân viên", async () => {
  openMonth();
  const other = await asked(true, () => { sb.updVal(15, "thukhac_erp", 0, 100000); sb.updDayMeta(12, "note", "ghi chú"); });
  assert.deepEqual([other.length, locked()], [0, true]);
  openMonth("staff");
  const staff = await asked(true, () => ev(`ensureMonth().days[12].vals.thukhac_erp[0] = 1; saveDB("2026-12/day/12")`));
  assert.equal(staff.length, 0);
});
