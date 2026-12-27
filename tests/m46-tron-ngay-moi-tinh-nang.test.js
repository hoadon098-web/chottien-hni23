"use strict";
// V28.4: chạy thử trọn ngày và mọi tính năng, mỗi lỗi tìm được có một bài giữ.
const test = require("node:test");
const assert = require("node:assert/strict");
const { makeKit } = require("./helpers/app-kit.js");

const kit = makeKit();
const { sb, ev } = kit;
test.after(() => kit.done());

/** Ngày n của tháng 12/2026: ERP, dịch vụ, số tờ 100.000đ, tiền nộp trước trong ngày. */
const put = (n, erp, dv, t100, nopE = 0, nopD = 0) => ev(`{ const d = ensureMonth().days[${n}]; d.vals.erp[0] = ${erp}; d.vals.dv098[0] = ${dv}; d.staffDenoms[0][2] = ${t100}; d.nopDay_ERP = ${nopE}; d.nopDay_DV = ${nopD}; saveDB("2026-12/day/${n}"); }`);
const kpi = (from, to) => [...ev(`renderSummaryViewCore({ from: ${from}, to: ${to} })`).matchAll(/class="sk-val[^>]*>([^<]*)đ</g)].slice(0, 2).map(m => Number(m[1].replace(/[^\d-]/g, "")));

test("Tổng tháng xem từ giữa chuỗi ngày gộp: tiền nộp trước trong ngày không cộng hai lần, bên âm được bù trừ", () => {
  kit.reset({ year: 2026, month: 12, day: 21 });
  ev(`ensureMonth().defaultSatSubmit = "Không"`);
  put(19, 1000000, 500000, 15);
  put(20, 2000000, 1000000, 30, 400000, 100000);
  put(21, 3000000, 1000000, 40);
  assert.equal(JSON.stringify(ev("calcDay(20).debtChainAll")), "[18,19,20]");
  assert.deepEqual(kpi(19, 21), [6000000, 2500000]);
  assert.deepEqual(kpi(20, 21), [5000000, 2000000]);
  put(20, 2000000, -500000, 15);
  assert.deepEqual(kpi(20, 21), [4500000, 1000000]);
});

test("Cuối tháng gộp sang giấy nộp đầu tháng sau: Check 31 ngày và Excel ghi đúng Gộp N1/1, không báo Khớp", () => {
  kit.reset({ year: 2026, month: 12, day: 31 });
  put(31, 4000000, 1000000, 50);
  ev(`currentYear = 2027; currentMonth = 1; currentTab = "day-1"; ensureMonth().prevERP = 4000000; ensureMonth().prevDV = 1000000;`);
  sb.markDayHoliday(1);
  ev(`{ const d = ensureMonth().days[1]; d.vals.erp[0] = 1000000; d.staffDenoms[0][2] = 10; saveDB("2027-01/day/1"); }`);
  assert.equal(ev("calcDay(1).debtMerged"), true);
  ev(`currentYear = 2026; currentMonth = 12; currentTab = "audit";`);
  assert.equal(sb.getDebtCarriedLabels()[31], "Gộp N1/1");
  const row = sb.renderAuditView().split("<tr").find(r => /Ngày 31\b|>31</.test(r)) || "";
  assert.match(row, /Gộp N1\/1/);
  assert.doesNotMatch(row, /✓ Khớp/);
});

test("Đầu tháng bấm Dùng lại nhân sự tháng trước: Hoàn tác lấy lại được danh sách vừa bị thay", () => {
  kit.reset({ year: 2027, month: 1, day: 1 });
  ev(`currentYear = 2026; currentMonth = 12; ensureMonth(); currentYear = 2027; currentMonth = 1; ensureMonth(); ensureMonth().staff[0].name = "Nhân viên mới"; undoHistoryStack.length = 0;`);
  const ten = () => ev("ensureMonth().staff[0].name");
  sb.confirmMonthStaffSame();
  assert.notEqual(ten(), "Nhân viên mới");
  sb.performAppUndo();
  assert.equal(ten(), "Nhân viên mới");
});
