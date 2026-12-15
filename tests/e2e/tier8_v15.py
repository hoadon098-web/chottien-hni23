#!/usr/bin/env python3
"""
Tier 8: luồng V15.x trên giao diện thật (smoke, chạy mỗi PR).
  F29 — Tổng tháng chọn khoảng ngày (Từ ngày / Đến ngày, nút Cả tháng)
  F30 — Đối chiếu số liệu: nạp sao kê MB thật (ẩn danh) + báo cáo thanh toán thẻ thật (ẩn danh)
File mẫu: tests/fixtures/real_anon/ (xem tests/fixtures/anonymize_real_reports.py).
"""

from __future__ import annotations

import re
from typing import Callable

from harness import FIXTURES_DIR, HNI23Harness, PageSession

CheckTuple = tuple[str, str, str, Callable[[HNI23Harness], None]]

REAL_ANON = FIXTURES_DIR / "real_anon"
BANK_NAME = "Bao_cao_chi_tiet_so_du_tai_khoan_ngan_hang_cua_sieu_thi_12122026.xlsx"
CARD_FILE = REAL_ANON / "Báo_cáo_thanh_toán_thẻ_01-12122026.xlsx"


def _manager_day12(h: HNI23Harness) -> PageSession:
    s = h.open_session(mode="offline")
    s.configure_hni23_staff()
    s.select_date(2026, 12, 12)
    return s


def _summary_erp(s: PageSession) -> str:
    html = s.page.locator("#summaryPopupBackdrop").inner_html()
    m = re.search(r"Tổng doanh thu ERP</div>\s*<div class=\"sk-val\">([^<]*) đ", html)
    return m.group(1) if m else ""


def t8_01(h: HNI23Harness) -> None:
    # Tổng tháng: chọn 04 → 05 chỉ cộng 2 ngày; bấm "Cả tháng" cộng lại đủ
    s = _manager_day12(h)
    try:
        s.page.evaluate("""() => {
          const m = HNI.ensureMonth();
          m.days[3].vals.erp[0] = 1110000;
          m.days[4].vals.erp[0] = 2220000;
          m.days[5].vals.erp[0] = 4440000;
          HNI.dbDataRevision++; HNI.calcDayRenderCache = null;
        }""")
        s.page.locator("#btnHeaderSummary").click()
        s.page.locator("#summaryPopupBackdrop.open").wait_for(state="visible", timeout=4000)
        s.page.locator("#summaryRangeFrom").select_option("4")
        s.page.locator("#summaryRangeTo").select_option("5")
        s.page.wait_for_timeout(150)
        assert _summary_erp(s) == "6.660.000", _summary_erp(s)
        assert "04" in s.page.locator("#summaryRangeLabel").inner_text()
        s.page.locator("#summaryPopupBackdrop button:has-text('Cả tháng')").first.click()
        s.page.wait_for_timeout(150)
        assert _summary_erp(s) == "7.770.000", _summary_erp(s)
        assert "cả tháng 12/2026" in s.page.locator("#summaryRangeLabel").inner_text()
    finally:
        s.close()


def t8_02(h: HNI23Harness) -> None:
    # Đối chiếu số liệu: nạp 2 sao kê MB + báo cáo thẻ cả tháng qua nút trong menu
    s = _manager_day12(h)
    try:
        s.open_feature_group("rec")
        s.page.locator("#ddItemBankReconcile").click()
        s.page.locator("#bankReconcileModal.open").wait_for(state="visible", timeout=4000)
        s.page.locator("#bankReconcileFileInput").set_input_files([
            str(REAL_ANON / "tk_ban_may" / BANK_NAME),
            str(REAL_ANON / "tk_dich_vu" / BANK_NAME),
        ])
        s.page.wait_for_function("() => HNI.bankRecPendingFiles.length === 2", timeout=8000)
        body = s.page.locator("#bankReconcileBody").inner_text() if s.page.locator("#bankReconcileBody").count() else s.page.locator("#bankReconcileModal").inner_text()
        assert "CHƯA CHẮC" in body, "TK bán máy cùng kiểu tên file phải báo chưa chắc"
        s.page.locator("#bankReconcileModal button:has-text('Lưu & đối chiếu')").first.click()
        s.page.wait_for_function("() => (HNI.ensureMonth().bankDeps || {}).items && HNI.ensureMonth().bankDeps.items.length === 25", timeout=8000)
        assert s.page.locator("#bankReconcileTable").count() == 1
        s.page.evaluate("() => HNI.closeBankReconcileModal()")

        s.open_feature_group("rec")
        s.page.locator("#ddItemCardReconcile").click()
        s.page.locator("#cardReconcileModal.open").wait_for(state="visible", timeout=4000)
        s.page.locator("#cardReconcileFileInput").set_input_files(str(CARD_FILE))
        s.page.wait_for_function("() => HNI.cardRecData && HNI.cardRecData.rows && HNI.cardRecData.rows.length === 172", timeout=8000)
        rep = s.page.evaluate("() => HNI.computeCardReconcileForCurrentMonth().totals.rep")
        assert rep == 1717216120, rep
        cases = s.page.locator("#cardRecCases")
        cases.wait_for(state="visible", timeout=4000)
        assert cases.locator("[data-card-case='notEntered']").count() >= 1, "App chưa nhập thẻ -> có nhóm 'chưa nhập'"
        assert "Kredivo" in s.page.locator("#cardReconcileBody").inner_text() or s.page.evaluate(
            "() => HNI.cardRecData.rows.some(r => r.key === 'kredivo_online')")
    finally:
        s.close()


def get_checks() -> list[CheckTuple]:
    return [
        ("T8-01", "F29", "Tổng tháng chọn khoảng ngày 04→05 rồi Cả tháng trên giao diện", t8_01),
        ("T8-02", "F30", "Đối chiếu số liệu: nạp sao kê MB 2 TK + báo cáo thẻ cả tháng (file thật ẩn danh)", t8_02),
    ]
