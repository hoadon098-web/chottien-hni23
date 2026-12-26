#!/usr/bin/env python3
"""
Tier 2: Boundary, Negative, Error-Handling, Security & RBAC E2E Tests (125 checks: 5 per feature F1..F25).
Strictly opaque-box browser UI interactions via Playwright.
"""

from __future__ import annotations

import json
import re
from pathlib import Path
from typing import Callable

from harness import (
    BASELINE_DIR,
    CPY_ROOT,
    EDGE_DIR,
    HNI23Harness,
    PageSession,
    load_golden,
    make_in_memory_xlsx,
    parse_hd098_xlsx,
    parse_money_vn,
    rects_overlap,
)

CheckTuple = tuple[str, str, str, Callable[[HNI23Harness], None]]

HNI_PWA_FILES_ALL = (
    "index.html",
    "app-core.js",
    "sw.js",
    "manifest.webmanifest",
    "icon-192.png",
    "icon-512.png",
    "icon-maskable-512.png",
    "apple-touch-icon.png",
    "toroi.b64",
    "hni-fonts.css",
    "html2canvas.min.js",
    "chunk-reports.js",
    "chunk-export.js",
    "chunk-admin.js",
    "chunk-setup.js",
)


def _setup_day(h: HNI23Harness, day: int = 1, *, mode: str = "offline", viewport: tuple[int, int] = (1366, 860), has_touch: bool = False) -> PageSession:
    s = h.open_session(mode=mode, viewport=viewport, has_touch=has_touch)
    s.configure_hni23_staff()
    s.select_date(2026, 12, day)
    return s


def _seed_cloud_roles(ns, *, include_staff: bool = True, staff_slot: str = "*", staff_role: str = "staff") -> dict[str, str]:
    admin_uid = ns.seed_user("admin@hni23.vn", "Admin1234", role="region", display_name="admin — Region Admin")
    mgr_uid = ns.seed_user("ql.toan@hni23.vn", "Manager123", role="manager", display_name="ql.toan — Lê Ngọc Toán")
    staff_uid = ""
    if include_staff:
        staff_uid = ns.seed_user("nv.phuong@hni23.vn", "Staff1234", role=staff_role, staff_slot=staff_slot, display_name="nv.phuong — Đinh Thanh Phương")
    golden = load_golden()
    staff_meta = [{"name": x["name"], "erpCode": x["erpCode"], "bccs": x["bccs"]} for x in golden["store"]["staff"]] + [
        {"name": f"NV{i+1}", "erpCode": "", "bccs": ""} for i in range(5, 9)
    ]
    meta_obj = {
        "staff": staff_meta,
        "defaultSatSubmit": "Có",
        "depositorKey": "toan",
        "prevERP": 0,
        "prevDV": 0,
        "holidays": [],
        "mergeFrom": 1,
        "mergeTo": 1,
        "staffReviewedAt": 1796551200000,
    }
    ns.seed_tree("stores/HNI23/months/2026-12/meta", {"payload": json.dumps(meta_obj, ensure_ascii=False), "updatedAt": {".sv": "timestamp"}, "updatedBy": "admin@hni23.vn", "clientId": "seed"})
    ns.seed_tree("stores/HNI23/months/2026-12/metaStaff", {"payload": json.dumps({"staff": staff_meta, "defaultSatSubmit": "Có", "holidays": []}, ensure_ascii=False), "updatedAt": {".sv": "timestamp"}, "updatedBy": "admin@hni23.vn", "clientId": "seed"})
    return {"admin_uid": admin_uid, "mgr_uid": mgr_uid, "staff_uid": staff_uid}


# ==================== F1: ZIP / .xlsx Unpacker Boundaries ====================

def t2_f1_01(h: HNI23Harness) -> None:
    s = _setup_day(h, 5)
    try:
        s.upload_smart_files([EDGE_DIR / "edge_corrupt_zip.xlsx"])
        msg = s.accept_dialog()
        assert "hợp lệ" in msg.lower() or "zip" in msg.lower() or "lỗi" in msg.lower()
        s.assert_no_runtime_errors()
    finally:
        s.close()


def t2_f1_02(h: HNI23Harness) -> None:
    # M1-F1a: time-only formats 45/46/47 and custom 168 hh:mm:ss MUST NOT turn 25000 into 10/06/1968
    s = _setup_day(h, 5)
    try:
        s.upload_single_report("erp", EDGE_DIR / "edge_time_only_serials.xlsx", auto_import=False)
        ta = s.page.locator("#reportPasteArea").input_value()
        assert "10/06/1968" not in ta, f"Time-only serial misclassified as date 10/06/1968 in TSV: {ta}"
        assert "25000" in ta and "0.5" in ta
        s.page.locator("#btnManualImportReport").click()
        msg = s.accept_dialog()
        assert "50.000" in msg
        assert parse_money_vn(s.read_sec1_cell(5, "erp", 0)) == 25000
        assert parse_money_vn(s.read_sec1_cell(5, "erp", 1)) == 25000
        s.assert_no_runtime_errors()
    finally:
        s.close()


def t2_f1_03(h: HNI23Harness) -> None:
    # Multi-letter column references AA, AB
    s = _setup_day(h, 5)
    try:
        buf = make_in_memory_xlsx([
            (1, {"A": "Từ ngày", "B": ": 05/12/2026"}),
            (2, {"A": "STT", "B": "MÃ NHÂN VIÊN", "C": "HỌ TÊN NHÂN VIÊN", "AA": "SL XUẤT", "AB": "DOANH SỐ BÁN"}),
            (3, {"A": 1, "B": "700102", "C": "Lê Ngọc Toán", "AA": 2, "AB": 3300000}),
        ], filename="sparse_aa_ab.xlsx")
        s.upload_smart_files([buf])
        s.accept_dialog()
        assert parse_money_vn(s.read_sec1_cell(5, "erp", 0)) == 3300000
        s.assert_no_runtime_errors()
    finally:
        s.close()


def t2_f1_04(h: HNI23Harness) -> None:
    # <rPh> ruby phonetic tags stripped from sharedStrings and inlineStr
    s = _setup_day(h, 5)
    try:
        buf = make_in_memory_xlsx([
            (1, {"A": "Từ ngày", "B": ": 05/12/2026"}),
            (2, {"A": "STT", "B": "MÃ NHÂN VIÊN", "C": "HỌ TÊN NHÂN VIÊN", "D": "DOANH SỐ BÁN"}),
            (3, {"A": 1, "B": ("RPH_SHARED", "700102", "RUBY"), "C": ("INLINE_RPH", "Lê Ngọc Toán", "FURIGANA"), "D": 2400000}),
        ], filename="ruby_rph.xlsx")
        s.upload_smart_files([buf])
        s.accept_dialog()
        assert parse_money_vn(s.read_sec1_cell(5, "erp", 0)) == 2400000
        s.assert_no_runtime_errors()
    finally:
        s.close()


def t2_f1_05(h: HNI23Harness) -> None:
    # Empty worksheet rejected cleanly without crash
    s = _setup_day(h, 5)
    try:
        buf = make_in_memory_xlsx([], filename="empty_ws.xlsx")
        s.upload_single_report("erp", buf)
        s.page.wait_for_function(
            "() => Boolean(document.querySelector('.hni-dlg-bd')) || (document.getElementById('modalLog')?.innerText || '').trim().length > 0",
            timeout=15000,
        )
        # Either #modalLog or alert reports no data
        if s.has_dialog():
            s.accept_dialog()
        else:
            log_txt = s.page.locator("#modalLog").inner_text()
            assert log_txt.strip() != ""
            s.page.locator("#uploadModal button:has-text('Đóng')").first.click()
        s.assert_no_runtime_errors()
    finally:
        s.close()


# ==================== F2: Multi-Format Report Reader Boundaries ====================

def t2_f2_01(h: HNI23Harness) -> None:
    s = _setup_day(h, 5)
    try:
        s.upload_smart_files([EDGE_DIR / "edge_legacy_ole2.xls"])
        msg = s.accept_dialog()
        assert "ole2" in msg.lower() or "97-2003" in msg.lower() or "lỗi" in msg.lower()
        s.assert_no_runtime_errors()
    finally:
        s.close()


def t2_f2_02(h: HNI23Harness) -> None:
    s = _setup_day(h, 5)
    try:
        s.upload_smart_files([EDGE_DIR / "edge_csv_utf16be.csv"])
        msg = s.accept_dialog()
        assert "2.500.000" in msg
        assert parse_money_vn(s.read_sec1_cell(5, "mb_qr_code", 1)) == 2500000
        s.assert_no_runtime_errors()
    finally:
        s.close()


def t2_f2_03(h: HNI23Harness) -> None:
    s = _setup_day(h, 5)
    try:
        s.upload_smart_files([EDGE_DIR / "edge_xss_depositor_backup.json", BASELINE_DIR / "baseline_erp_per_staff_20261201.xlsx"])
        # Wait for cold chunk-reports.js + xlsx parse to open either mismatch confirm dialog or batch summary
        s.page.wait_for_function(
            "() => Boolean(document.querySelector('.hni-dlg-bd, #importBatchSummaryModal.open'))",
            timeout=15000,
        )
        if s.has_dialog():
            s.cancel_dialog()  # cancel day 1 vs day 5 mismatch if triggered
        s.page.locator("#importBatchSummaryModal.open").wait_for(state="visible", timeout=25000)
        txt = s.page.locator("#importBatchSummaryModal").inner_text()
        assert "JSON" in txt
        s.close_batch_summary_modal()
        s.assert_no_runtime_errors()
    finally:
        s.close()


def t2_f2_04(h: HNI23Harness) -> None:
    s = _setup_day(h, 5)
    try:
        s.page.locator("button:has-text('Nạp lẻ')").click()
        s.page.locator("#dayUploadMenu button[data-upload-type='erp']").click()
        s.page.locator("#reportPasteArea").fill("   ")
        s.page.locator("#btnManualImportReport").click()
        msg = s.accept_dialog()
        assert "Chưa có dữ liệu" in msg
        s.page.locator("#uploadModal button:has-text('Đóng')").first.click()
        s.assert_no_runtime_errors()
    finally:
        s.close()


def t2_f2_05(h: HNI23Harness) -> None:
    s = _setup_day(h, 5)
    try:
        lines = ["BÁO CÁO THANH TOÁN THẺ", "NGÀY,MÃ PHIẾU,SIÊU THỊ,THU NGÂN,KHÁCH HÀNG,HĐ CÀ THẺ,LOẠI THẺ,TIỀN THU,TIỀN CHI"]
        for i in range(450):
            lines.append(f"05/12/2026,P{i},HNI23,700102-Lê Ngọc Toán,Khach {i},FT{i},MB QR Code,10000,0")
        csv_bytes = ("\n".join(lines) + "\n").encode("utf-8")
        assert len(csv_bytes) > 35000
        s.upload_smart_files([{"name": "large_card.csv", "mimeType": "text/csv", "buffer": csv_bytes}])
        msg = s.accept_dialog()
        assert "4.500.000" in msg
        s.assert_no_runtime_errors()
    finally:
        s.close()


# ==================== F3: Line Splitter & VN Number Parser Boundaries ====================

def t2_f3_01(h: HNI23Harness) -> None:
    s = _setup_day(h, 5)
    try:
        paste = "Từ ngày: 05/12/2026\nSTT\tMÃ NHÂN VIÊN\tHỌ TÊN NHÂN VIÊN\tNGÀY\tDOANH SỐ BÁN\n1\t700102\tLê Ngọc Toán\t05/12/2026\t1.000.000\n"
        s.page.locator("button:has-text('Nạp lẻ')").click()
        s.page.locator("#dayUploadMenu button[data-upload-type='erp']").click()
        s.page.locator("#reportPasteArea").fill(paste)
        s.page.locator("#btnManualImportReport").click()
        s.accept_dialog()
        assert parse_money_vn(s.read_sec1_cell(5, "erp", 0)) == 1000000
        s.assert_no_runtime_errors()
    finally:
        s.close()


def t2_f3_02(h: HNI23Harness) -> None:
    s = _setup_day(h, 5)
    try:
        paste = "Từ ngày: 05/12/2026\nSTT\tMÃ NHÂN VIÊN\tHỌ TÊN NHÂN VIÊN\tDOANH SỐ BÁN\n1\t700102\tLê Ngọc Toán\t500.000\n"
        s.page.locator("button:has-text('Nạp lẻ')").click()
        s.page.locator("#dayUploadMenu button[data-upload-type='erp']").click()
        s.page.locator("#reportPasteArea").fill(paste)
        s.page.locator("#btnManualImportReport").click()
        s.accept_dialog()
        assert parse_money_vn(s.read_sec1_cell(5, "erp", 0)) == 500000
        s.assert_no_runtime_errors()
    finally:
        s.close()


def t2_f3_03(h: HNI23Harness) -> None:
    s = _setup_day(h, 5)
    try:
        paste = "Từ ngày: 05/12/2026\nSTT\tMÃ NHÂN VIÊN\tHỌ TÊN NHÂN VIÊN\tDOANH SỐ BÁN\n1\t700102\tLê Ngọc Toán\t1\u00a0500\u202f000\n2\t700104\tChu Việt Dũng\t\u200b250\u00a0000 đ\n"
        s.page.locator("button:has-text('Nạp lẻ')").click()
        s.page.locator("#dayUploadMenu button[data-upload-type='erp']").click()
        s.page.locator("#reportPasteArea").fill(paste)
        s.page.locator("#btnManualImportReport").click()
        s.accept_dialog()
        assert parse_money_vn(s.read_sec1_cell(5, "erp", 0)) == 1500000
        assert parse_money_vn(s.read_sec1_cell(5, "erp", 1)) == 250000
        s.assert_no_runtime_errors()
    finally:
        s.close()


def t2_f3_04(h: HNI23Harness) -> None:
    s = _setup_day(h, 5)
    try:
        paste = "Từ ngày: 05/12/2026\nSTT\tMÃ NHÂN VIÊN\tHỌ TÊN NHÂN VIÊN\tDOANH SỐ BÁN\n1\t700102\tLê Ngọc Toán\t9.999.999.999.999.999\n2\t700104\tChu Việt Dũng\tInfinity\n"
        s.page.locator("button:has-text('Nạp lẻ')").click()
        s.page.locator("#dayUploadMenu button[data-upload-type='erp']").click()
        s.page.locator("#reportPasteArea").fill(paste)
        s.page.locator("#btnManualImportReport").click()
        s.accept_dialog()
        val0 = parse_money_vn(s.read_sec1_cell(5, "erp", 0))
        val1 = parse_money_vn(s.read_sec1_cell(5, "erp", 1))
        assert abs(val0) <= 1000000000000
        assert val1 == 0
        s.assert_no_runtime_errors()
    finally:
        s.close()


def t2_f3_05(h: HNI23Harness) -> None:
    s = _setup_day(h, 5)
    try:
        malformed_csv = 'NGÀY,MÃ PHIẾU,THU NGÂN,LOẠI THẺ,TIỀN THU\n05/12/2026,P1,"700102-Lê Ngọc Toán,MB QR Code,500000\n'
        s.upload_smart_files([{"name": "malformed_quotes.csv", "mimeType": "text/csv", "buffer": malformed_csv.encode("utf-8")}])
        s.drain_dialogs()
        s.assert_no_runtime_errors()
    finally:
        s.close()


# ==================== F4: Report Type Auto-Detector Boundaries ====================

def t2_f4_01(h: HNI23Harness) -> None:
    s = _setup_day(h, 5)
    try:
        s.upload_smart_files([{"name": "random_note.txt", "mimeType": "text/plain", "buffer": b"hello world\nno report headers here"}])
        msg = s.accept_dialog()
        assert "chưa tự nhận diện" in msg.lower() or "không" in msg.lower()
        s.assert_no_runtime_errors()
    finally:
        s.close()


def t2_f4_02(h: HNI23Harness) -> None:
    s = _setup_day(h, 1)
    try:
        # Both per-staff & product summary start with ERP headers, must NOT misclassify product summary as per-staff
        s.upload_smart_files([BASELINE_DIR / "baseline_erp_product_summary_20261201.xlsx"])
        msg = s.accept_dialog()
        assert "TỔNG HỢP BÁN HÀNG" in msg.upper()
        assert parse_money_vn(s.read_sec1_cell(1, "erp", 0)) == 0
        s.assert_no_runtime_errors()
    finally:
        s.close()


def t2_f4_03(h: HNI23Harness) -> None:
    s = _setup_day(h, 5)
    try:
        csv_ws = "  NGÀY  ,  THU NGÂN  ,  LOẠI THẺ  ,  TIỀN THU  ,  TIỀN CHI  \n05/12/2026,700102-Lê Ngọc Toán,VNPay,750000,0\n"
        s.upload_smart_files([{"name": "card_spaces.csv", "mimeType": "text/csv", "buffer": csv_ws.encode("utf-8")}])
        s.accept_dialog()
        assert parse_money_vn(s.read_sec1_cell(5, "vnpay", 0)) == 750000
        s.assert_no_runtime_errors()
    finally:
        s.close()


def t2_f4_04(h: HNI23Harness) -> None:
    s = _setup_day(h, 5)
    try:
        buf = make_in_memory_xlsx([
            (1, {"A": "Từ ngày:", "B": "05/12/2026"}),
            (2, {"A": "TT", "B": "Mã hàng", "C": "Mặt hàng", "G": "Số lượng", "H": "Đơn giá", "K": "Tiền có VAT"}),
            (3, {"A": "2200240005 | TOANLN4_HNI_PTST_DLXNK - Lê Ngọc Toán", "G": 1, "K": 45000}),
            (4, {"A": "CTV/ĐL làm dịch vụ", "G": 1, "K": 45000}),
            (5, {"A": "1", "B": "DS_DD", "C": "Đổi SIM", "G": 1, "H": 45000, "K": 45000}),
        ], filename="bccs_no_sys_col.xlsx")
        s.upload_smart_files([buf])
        s.accept_dialog()
        assert parse_money_vn(s.read_sec1_cell(5, "dv098", 0)) == 45000
        s.assert_no_runtime_errors()
    finally:
        s.close()


def t2_f4_05(h: HNI23Harness) -> None:
    s = _setup_day(h, 5)
    try:
        bad_ck = "Ngày giao dịch\tBút toán\tMô tả\tSố tiền\n05/12/2026\tFT123\tTest\t50000\n"
        s.upload_single_report("ck_dv", {"name": "bad_ck.tsv", "mimeType": "text/tab-separated-values", "buffer": bad_ck.encode("utf-8")})
        msg = s.accept_dialog()
        assert "ghi có" in msg.lower() or "không" in msg.lower()
        s.page.locator("#uploadModal button:has-text('Đóng')").first.click()
        s.assert_no_runtime_errors()
    finally:
        s.close()


# ==================== F5: Report Date Auto-Detector Boundaries ====================

def t2_f5_01(h: HNI23Harness) -> None:
    s = _setup_day(h, 5)
    try:
        buf = make_in_memory_xlsx([
            (1, {"A": "Từ ngày", "B": ": 31/02/2026"}),
            (2, {"A": "STT", "B": "MÃ NHÂN VIÊN", "C": "HỌ TÊN NHÂN VIÊN", "D": "DOANH SỐ BÁN"}),
            (3, {"A": 1, "B": "700102", "C": "Lê Ngọc Toán", "D": 900000}),
        ], filename="erp_bad_date.xlsx")
        s.upload_smart_files([buf])
        # Impossible 31/02/2026 must NOT trigger false date mismatch dialog
        msg = s.accept_dialog()
        assert "LỆCH NGÀY" not in msg.upper()
        assert parse_money_vn(s.read_sec1_cell(5, "erp", 0)) == 900000
        s.assert_no_runtime_errors()
    finally:
        s.close()


def t2_f5_02(h: HNI23Harness) -> None:
    # M1-F5c: multi-day span Từ ngày 01/12/2026 -> Đến ngày 05/12/2026 must emit range warning
    s = _setup_day(h, 1)
    try:
        s.upload_smart_files([EDGE_DIR / "edge_multiday_range.xlsx"])
        msg = s.accept_dialog()
        if "LỆCH NGÀY" in msg.upper() and s.has_dialog():
            msg = s.accept_dialog()
        assert "nhiều ngày" in msg.lower() or "01/12" in msg and "05/12" in msg, f"Expected multi-day range warning, got: {msg}"
        s.assert_no_runtime_errors()
    finally:
        s.close()


def t2_f5_03(h: HNI23Harness) -> None:
    s = _setup_day(h, 2)
    try:
        s.upload_smart_files([BASELINE_DIR / "baseline_erp_per_staff_20261201.xlsx"])
        warn = s.cancel_dialog()
        assert "LỆCH NGÀY" in warn.upper()
        assert parse_money_vn(s.read_sec1_cell(2, "erp", 0)) == 0
        s.assert_no_runtime_errors()
    finally:
        s.close()


def t2_f5_04(h: HNI23Harness) -> None:
    s = _setup_day(h, 1)
    try:
        # Card with tx date 01/12/2026 and Ngay in bao cao 06/12/2026 -> imports cleanly on Day 1 with NO mismatch
        s.upload_smart_files([BASELINE_DIR / "baseline_card_20261201.xlsx"])
        msg = s.accept_dialog()
        assert "LỆCH NGÀY" not in msg.upper() and "423.020.000" in msg
        s.assert_no_runtime_errors()
    finally:
        s.close()


def t2_f5_05(h: HNI23Harness) -> None:
    s = _setup_day(h, 4)
    try:
        buf = make_in_memory_xlsx([
            (1, {"A": "STT", "B": "MÃ NHÂN VIÊN", "C": "HỌ TÊN NHÂN VIÊN", "D": "DOANH SỐ BÁN"}),
            (2, {"A": 1, "B": "700102", "C": "Lê Ngọc Toán", "D": 650000}),
        ], filename="no_date_anywhere.xlsx")
        s.upload_smart_files([buf])
        msg = s.accept_dialog()
        assert "LỆCH NGÀY" not in msg.upper()
        assert parse_money_vn(s.read_sec1_cell(4, "erp", 0)) == 650000
        s.assert_no_runtime_errors()
    finally:
        s.close()


# ==================== F6: Smart Multi-File Drop & Batch Summary Boundaries ====================

def t2_f6_01(h: HNI23Harness) -> None:
    # M1-F6: Duplicate identical CK DV re-import in smart batch -> reconciled_only (NOT err) and suppresses #ckDvDetailModal
    s = _setup_day(h, 1)
    try:
        s.upload_smart_files([BASELINE_DIR / "baseline_ck_dv_20261201.xlsx"])
        s.accept_dialog()
        s.close_ck_dv_modal_if_open()

        s.upload_smart_files([BASELINE_DIR / "baseline_erp_per_staff_20261201.xlsx", BASELINE_DIR / "baseline_ck_dv_20261201.xlsx"])
        s.accept_dialog("Gộp thêm")
        s.page.locator("#importBatchSummaryModal.open").wait_for(state="visible", timeout=25000)
        assert not s.page.locator("#ckDvDetailModal.open").is_visible(), "#ckDvDetailModal should stay closed during batch!"
        err_badges = s.page.locator("#importBatchSummaryModal [data-status='err']").count()
        assert err_badges == 0, f"Duplicate CK DV in batch must not be marked error! {s.page.locator('#importBatchSummaryModal').inner_text()}"
        s.close_batch_summary_modal()
        s.assert_no_runtime_errors()
    finally:
        s.close()


def t2_f6_02(h: HNI23Harness) -> None:
    s = _setup_day(h, 1)
    try:
        s.upload_smart_files([BASELINE_DIR / "baseline_erp_per_staff_20261201.xlsx", EDGE_DIR / "edge_corrupt_zip.xlsx"])
        s.page.locator("#importBatchSummaryModal.open").wait_for(state="visible", timeout=25000)
        assert parse_money_vn(s.read_sec1_cell(1, "erp", 0)) == 5430000
        assert s.page.locator("#importBatchSummaryModal .ibs-row.is-err").count() >= 1
        s.close_batch_summary_modal()
        s.assert_no_runtime_errors()
    finally:
        s.close()


def t2_f6_03(h: HNI23Harness) -> None:
    s = _setup_day(h, 1)
    try:
        s.page.locator("button:has-text('Khóa ngày')").click()
        s.upload_smart_files([BASELINE_DIR / "baseline_erp_per_staff_20261201.xlsx"])
        msg = s.accept_dialog()
        assert "khóa" in msg.lower()
        assert parse_money_vn(s.read_sec1_cell(1, "erp", 0)) == 0
        s.assert_no_runtime_errors()
    finally:
        s.close()


def t2_f6_04(h: HNI23Harness) -> None:
    ns = h.server.create_ns("t2_f6_04")
    _seed_cloud_roles(ns)
    s = h.open_session(mode="cloud_gate", ns=ns)
    try:
        s.cloud_login("nv.phuong@hni23.vn", "Staff1234")
        s.staff_unlock("849901")
        s.select_date(2026, 12, 1)  # Today is Dec 6 -> Dec 1 is day - 5 (older than yesterday)
        s.upload_smart_files([BASELINE_DIR / "baseline_erp_per_staff_20261201.xlsx"])
        msg = s.accept_dialog()
        # V19.0: NV chỉ sửa được hôm nay trước 23h -> "Ngày đã qua — ... chỉ được chỉnh sửa ngày hôm nay"
        low = msg.lower()
        assert "khóa" in low or "hôm qua" in low or "không" in low or "ngày đã qua" in low, f"Hộp thoại chặn NV nạp ngày cũ: {msg!r}"
        s.assert_no_runtime_errors()
    finally:
        s.close()
        h.server.drop_ns(ns.ns)


def t2_f6_05(h: HNI23Harness) -> None:
    s = _setup_day(h, 1)
    try:
        s.upload_smart_files([BASELINE_DIR / "baseline_erp_per_staff_20261201.xlsx", EDGE_DIR / "edge_date_compact_20261205.xlsx"])
        # Wait for cold chunk-reports.js + xlsx parse to raise mismatch dialog on File 2 or batch summary
        s.page.wait_for_function(
            "() => Boolean(document.querySelector('.hni-dlg-bd, #importBatchSummaryModal.open'))",
            timeout=15000,
        )
        # Cancel date mismatch on edge_date_compact_20261205 (05/12 != 01/12) if detected
        if s.has_dialog():
            s.cancel_dialog()
        s.page.locator("#importBatchSummaryModal.open").wait_for(state="visible", timeout=25000)
        assert parse_money_vn(s.read_sec1_cell(1, "erp", 0)) == 5430000
        s.close_batch_summary_modal()
        s.assert_no_runtime_errors()
    finally:
        s.close()


# ==================== F7: Multi-Strategy Staff Matcher Boundaries ====================

def t2_f7_01(h: HNI23Harness) -> None:
    # Must NOT false-match 700102 inside phone number 0970010201 or 12-digit invoice ID
    s = _setup_day(h, 5)
    try:
        buf = make_in_memory_xlsx([
            (1, {"A": "Từ ngày", "B": ": 05/12/2026"}),
            (2, {"A": "STT", "B": "MÃ NHÂN VIÊN", "C": "HỌ TÊN NHÂN VIÊN", "D": "DOANH SỐ BÁN"}),
            (3, {"A": 1, "B": "0970010201", "C": "Khách Lạ 999", "D": 500000}),
        ], filename="no_substr_match.xlsx")
        s.upload_smart_files([buf])
        s.page.locator("#extraStaffModal.open").wait_for(state="visible", timeout=4000)
        s.page.locator("#extraStaffModal button:has-text('Hủy nạp')").click()
        assert parse_money_vn(s.read_sec1_cell(5, "erp", 0)) == 0
        s.assert_no_runtime_errors()
    finally:
        s.close()


def t2_f7_02(h: HNI23Harness) -> None:
    s = h.open_session(mode="offline")
    try:
        roster = [
            {"name": "Hùng A", "erpCode": "711111", "bccs": ""},
            {"name": "Hùng B", "erpCode": "722222", "bccs": ""},
        ]
        s.configure_staff_via_ui(roster)
        s.select_date(2026, 12, 5)
        buf = make_in_memory_xlsx([
            (1, {"A": "Từ ngày", "B": ": 05/12/2026"}),
            (2, {"A": "STT", "B": "MÃ NHÂN VIÊN", "C": "HỌ TÊN NHÂN VIÊN", "D": "DOANH SỐ BÁN"}),
            (3, {"A": 1, "B": "722222", "C": "Nguyễn Hùng B", "D": 800000}),
        ], filename="disambig.xlsx")
        s.upload_smart_files([buf])
        s.accept_dialog()
        assert parse_money_vn(s.read_sec1_cell(5, "erp", 0)) == 0
        assert parse_money_vn(s.read_sec1_cell(5, "erp", 1)) == 800000
        s.assert_no_runtime_errors()
    finally:
        s.close()


def t2_f7_03(h: HNI23Harness) -> None:
    s = h.open_session(mode="offline")
    try:
        s.configure_staff_via_ui([{"name": "Toán", "erpCode": "700102, 999001", "bccs": ""}])
        s.select_date(2026, 12, 5)
        buf = make_in_memory_xlsx([
            (1, {"A": "Từ ngày", "B": ": 05/12/2026"}),
            (2, {"A": "STT", "B": "MÃ NHÂN VIÊN", "C": "HỌ TÊN NHÂN VIÊN", "D": "DOANH SỐ BÁN"}),
            (3, {"A": 1, "B": "999001", "C": "Lê Ngọc Toán", "D": 950000}),
        ], filename="multi_code.xlsx")
        s.upload_smart_files([buf])
        s.accept_dialog()
        assert parse_money_vn(s.read_sec1_cell(5, "erp", 0)) == 950000
        s.assert_no_runtime_errors()
    finally:
        s.close()


def t2_f7_04(h: HNI23Harness) -> None:
    s = _setup_day(h, 5)
    try:
        buf = make_in_memory_xlsx([
            (1, {"A": "Từ ngày", "B": ": 05/12/2026"}),
            (2, {"A": "STT", "B": "MÃ NHÂN VIÊN", "C": "HỌ TÊN NHÂN VIÊN", "D": "DOANH SỐ BÁN"}),
            (3, {"A": 1, "B": "  700102  ", "C": "  Lê  Ngọc  Toán ", "D": 400000}),
        ], filename="ws_padded.xlsx")
        s.upload_smart_files([buf])
        s.accept_dialog()
        assert parse_money_vn(s.read_sec1_cell(5, "erp", 0)) == 400000
        s.assert_no_runtime_errors()
    finally:
        s.close()


def t2_f7_05(h: HNI23Harness) -> None:
    s = _setup_day(h, 5)
    try:
        buf = make_in_memory_xlsx([
            (1, {"A": "Từ ngày", "B": ": 05/12/2026"}),
            (2, {"A": "STT", "B": "MÃ NHÂN VIÊN", "C": "HỌ TÊN NHÂN VIÊN", "D": "DOANH SỐ BÁN"}),
            (3, {"A": 1, "B": "   ", "C": "   ", "D": 400000}),
        ], filename="empty_staff.xlsx")
        s.upload_smart_files([buf])
        s.drain_dialogs()
        assert parse_money_vn(s.read_sec1_cell(5, "erp", 0)) == 0
        s.assert_no_runtime_errors()
    finally:
        s.close()


# ==================== F8: Unknown Staff Extractor Boundaries ====================

def t2_f8_01(h: HNI23Harness) -> None:
    # M1-F8: BCCS2 null - null with non-zero 25,000 MUST NOT open #extraStaffModal
    s = _setup_day(h, 5)
    try:
        s.upload_smart_files([EDGE_DIR / "edge_bccs2_edges.xlsx"])
        assert not s.page.locator("#extraStaffModal.open").is_visible(), "null - null placeholder must not trigger #extraStaffModal!"
        s.accept_dialog()
        if s.page.locator("#bccsCcqModal.open").is_visible():
            s.page.locator("#bccsCcqModal button:has-text('Để sau')").click()
        s.assert_no_runtime_errors()
    finally:
        s.close()


def t2_f8_02(h: HNI23Harness) -> None:
    # Staff Cloud role: #extraStaffModal hides #chkSaveExtraToConfig
    ns = h.server.create_ns("t2_f8_02")
    _seed_cloud_roles(ns)
    s = h.open_session(mode="cloud_gate", ns=ns)
    try:
        s.cloud_login("nv.phuong@hni23.vn", "Staff1234")
        s.staff_unlock("849901")
        s.select_date(2026, 12, 6)
        buf = make_in_memory_xlsx([
            (1, {"A": "Từ ngày", "B": ": 06/12/2026"}),
            (2, {"A": "STT", "B": "MÃ NHÂN VIÊN", "C": "HỌ TÊN NHÂN VIÊN", "D": "DOANH SỐ BÁN"}),
            (3, {"A": 1, "B": "998800", "C": "Nhân Viên Mới", "D": 500000}),
        ], filename="staff_no_save_cfg.xlsx")
        s.upload_smart_files([buf])
        s.page.wait_for_function(
            "() => Boolean(document.querySelector('.hni-dlg-bd, #extraStaffModal.open'))",
            timeout=15000,
        )
        # Staff mode suppresses #extraStaffModal and alerts without assigning extra staff
        assert not s.page.locator("#extraStaffModal.open").is_visible(), "Staff mode must not open #extraStaffModal"
        s.accept_dialog("không tìm thấy dữ liệu")
        assert not s.page.locator("#extraStaffModal.open").is_visible()
        s.assert_no_runtime_errors()
    finally:
        s.close()
        h.server.drop_ns(ns.ns)


def t2_f8_03(h: HNI23Harness) -> None:
    s = _setup_day(h, 5)
    try:
        buf = make_in_memory_xlsx([
            (1, {"A": "Từ ngày", "B": ": 05/12/2026"}),
            (2, {"A": "STT", "B": "MÃ NHÂN VIÊN", "C": "HỌ TÊN NHÂN VIÊN", "D": "DOANH SỐ BÁN"}),
            (3, {"A": 1, "B": "990011", "C": "Người A", "D": 500000}),
            (4, {"A": 2, "B": "990012", "C": "Người B", "D": 600000}),
        ], filename="two_same_slot.xlsx")
        s.upload_smart_files([buf])
        s.page.locator("#extraStaffModal.open").wait_for(state="visible", timeout=8000)
        sels = s.page.locator("#extraStaffTbody select")
        sels.nth(0).select_option("6")
        sels.nth(1).select_option("6")
        s.page.locator("#chkSaveExtraToConfig").check()
        s.page.locator("#btnConfirmExtraStaff").click()
        msg = s.accept_dialog()
        assert "cùng" in msg.lower() or "trùng" in msg.lower(), f"Unexpected duplicate-slot msg: {msg}"
        s.page.locator("#extraStaffModal button:has-text('Hủy nạp')").click()
        s.assert_no_runtime_errors()
    finally:
        s.close()


def t2_f8_04(h: HNI23Harness) -> None:
    s = _setup_day(h, 5)
    try:
        buf = make_in_memory_xlsx([
            (1, {"A": "Từ ngày", "B": ": 05/12/2026"}),
            (2, {"A": "STT", "B": "MÃ NHÂN VIÊN", "C": "HỌ TÊN NHÂN VIÊN", "D": "DOANH SỐ BÁN"}),
            (3, {"A": 1, "B": "998877", "C": "Người Hủy", "D": 3000000}),
        ], filename="cancel_extra.xlsx")
        s.upload_smart_files([buf])
        s.page.locator("#extraStaffModal.open").wait_for(state="visible", timeout=4000)
        s.page.locator("#extraStaffModal button:has-text('Hủy nạp')").click()
        assert "Người Hủy" not in s.page.locator("#sec1-table").inner_text()
        s.assert_no_runtime_errors()
    finally:
        s.close()


def t2_f8_05(h: HNI23Harness) -> None:
    s = _setup_day(h, 5)
    try:
        buf = make_in_memory_xlsx([
            (1, {"A": "Từ ngày", "B": ": 05/12/2026"}),
            (2, {"A": "STT", "B": "MÃ NHÂN VIÊN", "C": "HỌ TÊN NHÂN VIÊN", "D": "DOANH SỐ BÁN"}),
            (3, {"A": 1, "B": "998877", "C": "Tạm Ngày 5", "D": 2000000}),
        ], filename="clear_ov.xlsx")
        s.upload_smart_files([buf])
        s.page.locator("#extraStaffModal.open").wait_for(state="visible", timeout=4000)
        s.page.locator("#extraStaffTbody select").first.select_option("6")
        s.page.locator("#btnConfirmExtraStaff").click()
        s.accept_dialog()
        s.page.locator("button:has-text('Xóa ▾')").click()
        s.page.locator("#dayClearMenu button:has-text('Xóa toàn bộ')").click()
        s.page.locator("#btnConfirmClearData").click()
        s.accept_dialog()
        assert "Tạm Ngày 5" not in s.page.locator("#sec1-table thead").inner_text()
        s.assert_no_runtime_errors()
    finally:
        s.close()


# ==================== F9: Per-Staff ERP Sales Parser Boundaries ====================

def t2_f9_01(h: HNI23Harness) -> None:
    s = _setup_day(h, 5)
    try:
        buf = make_in_memory_xlsx([
            (1, {"A": "Từ ngày", "B": ": 05/12/2026"}),
            (2, {"A": "STT", "B": "MÃ NHÂN VIÊN", "C": "HỌ TÊN NHÂN VIÊN", "D": "DOANH SỐ BÁN"}),
            (3, {"A": 1, "B": "700102", "C": "Lê Ngọc Toán", "D": 0}),
        ], filename="erp_zero.xlsx")
        s.upload_smart_files([buf])
        s.accept_dialog()
        assert parse_money_vn(s.read_sec1_cell(5, "erp", 0)) == 0
        s.assert_no_runtime_errors()
    finally:
        s.close()


def t2_f9_02(h: HNI23Harness) -> None:
    s = _setup_day(h, 5)
    try:
        s.upload_single_report("erp", {"name": "no_hdr.csv", "mimeType": "text/csv", "buffer": "A,B,C\n1,2,3\n".encode("utf-8")})
        s.drain_dialogs()
        assert parse_money_vn(s.read_sec1_cell(5, "erp", 0)) == 0
        s.assert_no_runtime_errors()
    finally:
        s.close()


def t2_f9_03(h: HNI23Harness) -> None:
    s = _setup_day(h, 5)
    try:
        buf = make_in_memory_xlsx([
            (1, {"A": "Từ ngày", "B": ": 05/12/2026"}),
            (2, {"A": "STT", "B": "MÃ NHÂN VIÊN", "C": "HỌ TÊN NHÂN VIÊN", "D": "DOANH SỐ BÁN"}),
            (3, {"A": 1, "B": "700102", "C": "Lê Ngọc Toán", "D": -1200000}),
        ], filename="erp_neg.xlsx")
        s.upload_smart_files([buf])
        s.accept_dialog()
        assert parse_money_vn(s.read_sec1_cell(5, "erp", 0)) == -1200000
        s.assert_no_runtime_errors()
    finally:
        s.close()


def t2_f9_04(h: HNI23Harness) -> None:
    s = _setup_day(h, 1)
    try:
        s.upload_smart_files([BASELINE_DIR / "baseline_erp_per_staff_20261201.xlsx"])
        s.accept_dialog()
        sw = s.page.locator("button.rep-switch").first
        if "is-open" in (sw.get_attribute("class") or ""):
            sw.click()
        s.page.reload(wait_until="domcontentloaded")
        s.wait_ready()
        s.select_date(2026, 12, 1)
        assert s.page.locator("input[data-fid='v-1-erp-0']").is_disabled()
        s.assert_no_runtime_errors()
    finally:
        s.close()


def t2_f9_05(h: HNI23Harness) -> None:
    ns = h.server.create_ns("t2_f9_05")
    _seed_cloud_roles(ns)
    s = h.open_session(mode="cloud_gate", ns=ns)
    try:
        s.cloud_login("nv.phuong@hni23.vn", "Staff1234")
        s.staff_unlock("849901")
        s.select_date(2026, 12, 6)
        buf = make_in_memory_xlsx([
            (1, {"A": "Từ ngày", "B": ": 06/12/2026"}),
            (2, {"A": "STT", "B": "MÃ NHÂN VIÊN", "C": "HỌ TÊN NHÂN VIÊN", "D": "DOANH SỐ BÁN"}),
            (3, {"A": 1, "B": "849901", "C": "Đinh Thanh Phương", "D": 1739000}),
            (4, {"A": 2, "B": "700102", "C": "Lê Ngọc Toán", "D": 9999000}),
        ], filename="erp_staff_only.xlsx")
        s.upload_smart_files([buf])
        s.accept_dialog()
        assert parse_money_vn(s.read_sec1_cell(6, "erp", 4)) == 1739000
        assert s.page.locator("input[data-fid='v-6-erp-0']").count() == 0
        s.assert_no_runtime_errors()
    finally:
        s.close()
        h.server.drop_ns(ns.ns)


# ==================== F10: Product Summary ERP Boundaries ====================

def t2_f10_01(h: HNI23Harness) -> None:
    # M1-F10: In Manager Staff Preview (or Act-As-Staff), product summary MUST NOT leak store-wide 459.785.000 total!
    s = _setup_day(h, 1)
    try:
        s.open_feature_group("sec")
        s.page.locator("#btnPreviewStaffMenu").click()
        s.page.wait_for_timeout(120)
        # In preview staff mode, unlock Phương (849901) if prompted
        if s.page.locator("#staffErpUnlockModal.open").is_visible():
            s.staff_unlock("849901")
        s.select_date(2026, 12, 1)
        s.upload_smart_files([BASELINE_DIR / "baseline_erp_product_summary_20261201.xlsx"])
        msg = s.accept_dialog()
        assert "459.785.000" not in msg, f"Store-wide total leaked in Staff mode! Got: {msg}"
        s.assert_no_runtime_errors()
    finally:
        s.close()


def t2_f10_02(h: HNI23Harness) -> None:
    s = _setup_day(h, 5)
    try:
        buf = make_in_memory_xlsx([
            (1, {"A": "BÁO CÁO TỔNG HỢP BÁN HÀNG"}),
            (2, {"A": "Từ ngày", "B": ": 05/12/2026 00:00"}),
            (3, {"A": "STT", "B": "MÃ SẢN PHẨM", "C": "TÊN SẢN PHẨM", "D": "SL XUẤT", "E": "SL TRẢ", "F": "DOANH THU"}),
            (4, {"A": 1, "B": "SP1", "C": "AirPods 5", "D": 1, "E": 1, "F": 0}),
            (5, {"C": "Tổng cộng", "D": 1, "E": 1, "F": 0}),
        ], filename="prod_return_only.xlsx")
        s.upload_smart_files([buf])
        msg = s.accept_dialog()
        assert "0" in msg
        s.assert_no_runtime_errors()
    finally:
        s.close()


def t2_f10_03(h: HNI23Harness) -> None:
    s = _setup_day(h, 5)
    try:
        buf = make_in_memory_xlsx([
            (1, {"A": "BÁO CÁO TỔNG HỢP BÁN HÀNG"}),
            (2, {"A": "Từ ngày", "B": ": 05/12/2026 00:00"}),
            (3, {"A": "STT", "B": "MÃ SẢN PHẨM", "C": "TÊN SẢN PHẨM", "D": "SL XUẤT", "E": "SL TRẢ", "F": "DOANH THU"}),
            (4, {"A": 1, "B": "SP1", "C": "Cáp sạc", "D": 2, "E": 0, "F": 450000}),
            (5, {"A": 2, "B": "SP2", "C": "Ốp lưng", "D": 1, "E": 0, "F": 290000}),
        ], filename="prod_no_footer.xlsx")
        s.upload_smart_files([buf])
        msg = s.accept_dialog()
        assert "740.000" in msg
        s.assert_no_runtime_errors()
    finally:
        s.close()


def t2_f10_04(h: HNI23Harness) -> None:
    s = _setup_day(h, 1)
    try:
        s.page.locator("button:has-text('Khóa ngày')").click()
        s.upload_smart_files([BASELINE_DIR / "baseline_erp_product_summary_20261201.xlsx"])
        msg = s.accept_dialog()
        assert "khóa" in msg.lower()
        s.assert_no_runtime_errors()
    finally:
        s.close()


def t2_f10_05(h: HNI23Harness) -> None:
    s = _setup_day(h, 5)
    try:
        buf = make_in_memory_xlsx([
            (1, {"A": "BÁO CÁO TỔNG HỢP BÁN HÀNG"}),
            (2, {"A": "Từ ngày", "B": ": 05/12/2026 00:00"}),
            (3, {"A": "STT", "B": "MÃ SẢN PHẨM", "C": "TÊN SẢN PHẨM", "D": "SL XUẤT", "E": "SL TRẢ", "F": "DOANH THU"}),
        ], filename="prod_empty_rows.xlsx")
        s.upload_smart_files([buf])
        s.drain_dialogs()
        s.assert_no_runtime_errors()
    finally:
        s.close()


# ==================== F11: Card Payment Parser Boundaries ====================

def t2_f11_01(h: HNI23Harness) -> None:
    # M1-F11: >165 char SIÊU THỊ must NOT truncate HĐ CÀ THẺ (FT_LONG_STORE_180_REF) or LOẠI THẺ (MB QR Code)
    s = _setup_day(h, 5)
    try:
        s.upload_smart_files([EDGE_DIR / "edge_card_long_store_split_dup.xlsx"])
        s.accept_dialog()
        s.page.locator("button.btn-detail-badge[data-act-click*=\"'mb_qr_code',0\"]").click()
        s.page.locator("#cardDetailModal.open").wait_for(state="visible", timeout=3000)
        s.page.locator("#cardDetailSearch").fill("FT_LONG_STORE_180_REF")
        s.page.wait_for_timeout(160)
        tbody = s.page.locator("#cardDetailTbody").inner_text()
        assert "FT_LONG_STORE_180_REF" in tbody and "MB QR Code" in tbody, f"Long store name truncated ref/type: {tbody}"
        s.page.locator("#cardDetailModal button:has-text('Đóng')").first.click()
        s.assert_no_runtime_errors()
    finally:
        s.close()


def t2_f11_02(h: HNI23Harness) -> None:
    # Split payment same MÃ PHIẾU -> Payoo 10M + MB QR 5M both kept
    s = _setup_day(h, 5)
    try:
        s.upload_smart_files([EDGE_DIR / "edge_card_long_store_split_dup.xlsx"])
        s.accept_dialog()
        assert parse_money_vn(s.read_sec1_cell(5, "payoo", 1)) == 10000000
        assert parse_money_vn(s.read_sec1_cell(5, "mb_qr_code", 1)) == 5000000
        s.assert_no_runtime_errors()
    finally:
        s.close()


def t2_f11_03(h: HNI23Harness) -> None:
    # Twin identical rows -> both preserved totaling 1,000,000 for Trang
    s = _setup_day(h, 5)
    try:
        s.upload_smart_files([EDGE_DIR / "edge_card_long_store_split_dup.xlsx"])
        s.accept_dialog()
        assert parse_money_vn(s.read_sec1_cell(5, "mb_qr_code", 2)) == 1000000
        s.page.locator("button.btn-detail-badge[data-act-click*=\"'mb_qr_code',2\"]").click()
        assert s.page.locator("#cardDetailTbody tr").count() == 2
        s.page.locator("#cardDetailModal button:has-text('Đóng')").first.click()
        s.assert_no_runtime_errors()
    finally:
        s.close()


def t2_f11_04(h: HNI23Harness) -> None:
    # Refund row TIỀN CHI = 200,000 -> net -200,000 for Đức Anh
    s = _setup_day(h, 5)
    try:
        s.upload_smart_files([EDGE_DIR / "edge_card_long_store_split_dup.xlsx"])
        s.accept_dialog()
        assert parse_money_vn(s.read_sec1_cell(5, "mb_qr_code", 3)) == -200000
        s.assert_no_runtime_errors()
    finally:
        s.close()


def t2_f11_05(h: HNI23Harness) -> None:
    s = _setup_day(h, 5)
    try:
        buf = make_in_memory_xlsx([
            (1, {"A": "BÁO CÁO THANH TOÁN THẺ"}),
            (2, {"A": "NGÀY", "B": "THU NGÂN", "C": "LOẠI THẺ", "D": "TIỀN THU", "E": "TIỀN CHI"}),
            (3, {"A": "05/12/2026", "B": "700102-Lê Ngọc Toán", "C": "UNKNOWN_CARD_XYZ", "D": 500000, "E": 0}),
            (4, {"A": "05/12/2026", "B": "700102-Lê Ngọc Toán", "C": "Payoo", "D": 300000, "E": 0}),
        ], filename="unmapped_card.xlsx")
        s.upload_smart_files([buf])
        s.accept_dialog()
        assert parse_money_vn(s.read_sec1_cell(5, "payoo", 0)) == 300000
        s.assert_no_runtime_errors()
    finally:
        s.close()


# ==================== F12: Card Reassignment Boundaries ====================

def t2_f12_01(h: HNI23Harness) -> None:
    s = _setup_day(h, 1)
    try:
        s.upload_smart_files([BASELINE_DIR / "baseline_card_20261201.xlsx"])
        s.accept_dialog()
        s.lock_day()
        s.page.locator("button.btn-detail-badge[data-act-click*=\"'payoo',2\"]").click()
        s.page.locator("#cardDetailModal.open").wait_for(state="visible", timeout=3000)
        assert s.page.locator("#cardDetailTbody select").first.is_disabled()
        s.page.locator("#cardDetailModal button:has-text('Đóng')").first.click()
        s.assert_no_runtime_errors()
    finally:
        s.close()


def t2_f12_02(h: HNI23Harness) -> None:
    ns = h.server.create_ns("t2_f12_02")
    _seed_cloud_roles(ns)
    mgr = h.open_session(mode="cloud_gate", ns=ns)
    staff = h.open_session(mode="cloud_gate", ns=ns)
    try:
        mgr.cloud_login("ql.toan@hni23.vn", "Manager123")
        mgr.select_date(2026, 12, 6)
        buf = make_in_memory_xlsx([
            (1, {"A": "BÁO CÁO THANH TOÁN THẺ"}),
            (2, {"A": "NGÀY", "B": "THU NGÂN", "C": "LOẠI THẺ", "D": "TIỀN THU", "E": "TIỀN CHI"}),
            (3, {"A": "06/12/2026", "B": "849901-Đinh Thanh Phương", "C": "MB QR Code", "D": 499000, "E": 0}),
        ], filename="card_0612.xlsx")
        mgr.upload_smart_files([buf])
        mgr.accept_dialog()
        mgr.wait_cloud_synced(timeout_ms=15000)

        staff.cloud_login("nv.phuong@hni23.vn", "Staff1234")
        staff.staff_unlock("849901")
        staff.select_date(2026, 12, 6)
        staff.page.locator("button.shared-pull-btn").click()
        staff.accept_dialog()
        staff.page.locator("button.btn-detail-badge").first.click()
        staff.page.locator("#cardDetailModal.open").wait_for(state="visible", timeout=3000)
        assert "chỉ xem" in staff.page.locator("#cardDetailSub").inner_text().lower()
        assert staff.page.locator("#cardDetailTbody select").first.is_disabled()
        assert staff.page.locator("#cardDetailTbody button").first.is_disabled()
        staff.page.locator("#cardDetailModal button:has-text('Đóng')").first.click()
        mgr.assert_no_runtime_errors()
        staff.assert_no_runtime_errors()
    finally:
        mgr.close()
        staff.close()
        h.server.drop_ns(ns.ns)


def t2_f12_03(h: HNI23Harness) -> None:
    ns = h.server.create_ns("t2_f12_03")
    _seed_cloud_roles(ns)
    mgr = h.open_session(mode="cloud_gate", ns=ns)
    s1 = h.open_session(mode="cloud_gate", ns=ns)
    s2 = h.open_session(mode="cloud_gate", ns=ns)
    try:
        mgr.cloud_login("ql.toan@hni23.vn", "Manager123")
        mgr.select_date(2026, 12, 6)
        buf = make_in_memory_xlsx([
            (1, {"A": "BÁO CÁO THANH TOÁN THẺ"}),
            (2, {"A": "NGÀY", "B": "THU NGÂN", "C": "LOẠI THẺ", "D": "TIỀN THU", "E": "TIỀN CHI"}),
            (3, {"A": "06/12/2026", "B": "700101-Nguyễn Thu Trang", "C": "Payoo", "D": 1390000, "E": 0}),
        ], filename="card_dup_claim.xlsx")
        mgr.upload_smart_files([buf])
        mgr.accept_dialog()
        mgr.wait_cloud_synced(timeout_ms=15000)

        s1.cloud_login("nv.phuong@hni23.vn", "Staff1234")
        s1.staff_unlock("849901")
        s1.select_date(2026, 12, 6)
        s1.pull_shared_if_needed()
        s1.open_card_pick_modal()
        s1.page.locator("#cardPickTbody input[type='checkbox']").first.check()
        s1.page.locator("#cardPickModal button:has-text('Đóng')").first.click()
        s1.page.locator("#cardPickModal.open").wait_for(state="hidden", timeout=5000)
        s1.wait_cloud_synced(timeout_ms=15000)

        s2.cloud_login("nv.phuong@hni23.vn", "Staff1234")
        s2.staff_unlock("700102")
        s2.select_date(2026, 12, 6)
        s2.pull_shared_if_needed()
        s2.open_card_pick_modal()
        s2.page.locator("#cardPickTbody input[type='checkbox']").first.check()
        s2.accept_dialog()
        s2.page.locator("#cardPickModal button:has-text('Đóng')").first.click()
        s2.page.locator("#cardPickModal.open").wait_for(state="hidden", timeout=5000)
        s2.wait_cloud_synced(timeout_ms=15000)

        mgr.open_card_pick_modal()
        mgr.page.wait_for_function("() => document.getElementById('cardPickTbody')?.innerText.includes('trùng') || document.getElementById('cardPickFooter')?.innerText.includes('2 NV')", timeout=5000)
        assert "trùng" in mgr.page.locator("#cardPickTbody").inner_text() or "2 NV cùng xin" in mgr.page.locator("#cardPickFooter").inner_text()
        mgr.page.locator("#cardPickModal button:has-text('Đóng')").first.click()
        mgr.assert_no_runtime_errors()
        s1.assert_no_runtime_errors()
        s2.assert_no_runtime_errors()
    finally:
        mgr.close()
        s1.close()
        s2.close()
        h.server.drop_ns(ns.ns)


def t2_f12_04(h: HNI23Harness) -> None:
    ns = h.server.create_ns("t2_f12_04")
    _seed_cloud_roles(ns)
    mgr = h.open_session(mode="cloud_gate", ns=ns)
    staff = h.open_session(mode="cloud_gate", ns=ns)
    try:
        mgr.cloud_login("ql.toan@hni23.vn", "Manager123")
        mgr.select_date(2026, 12, 6)
        buf = make_in_memory_xlsx([
            (1, {"A": "BÁO CÁO THANH TOÁN THẺ"}),
            (2, {"A": "NGÀY", "B": "THU NGÂN", "C": "LOẠI THẺ", "D": "TIỀN THU", "E": "TIỀN CHI"}),
            (3, {"A": "06/12/2026", "B": "700101-Nguyễn Thu Trang", "C": "Payoo", "D": 1390000, "E": 0}),
        ], filename="card_zero_sum.xlsx")
        mgr.upload_smart_files([buf])
        mgr.accept_dialog()
        mgr.wait_cloud_synced(timeout_ms=15000)

        staff.cloud_login("nv.phuong@hni23.vn", "Staff1234")
        staff.staff_unlock("849901")
        staff.select_date(2026, 12, 6)
        staff.pull_shared_if_needed()
        staff.open_card_pick_modal()
        staff.page.locator("#cardPickTbody input[type='checkbox']").first.check()
        staff.page.locator("#cardPickModal button:has-text('Đóng')").first.click()
        staff.page.locator("#cardPickModal.open").wait_for(state="hidden", timeout=5000)
        staff.wait_cloud_synced(timeout_ms=15000)

        # Store-wide Payoo total in KPI / Section I remains 1,390,000 (zero-sum across staff)
        assert parse_money_vn(mgr.read_sec1_row_total("Payoo")) == 1390000
        mgr.assert_no_runtime_errors()
        staff.assert_no_runtime_errors()
    finally:
        mgr.close()
        staff.close()
        h.server.drop_ns(ns.ns)


def t2_f12_05(h: HNI23Harness) -> None:
    s = _setup_day(h, 1)
    try:
        s.upload_smart_files([BASELINE_DIR / "baseline_card_20261201.xlsx"])
        s.accept_dialog()
        s.page.locator("button.btn-detail-badge[data-act-click*=\"'payoo',2\"]").click()
        s.page.locator("#cardDetailTbody select").first.select_option("0")
        s.page.locator("#cardDetailTbody button:has-text('Gán')").first.click()
        s.page.locator("#cardDetailModal button:has-text('Đóng')").first.click()
        assert parse_money_vn(s.read_sec1_cell(1, "payoo", 0)) == 1390000
        # Re-upload different Card file replacing items
        buf2 = make_in_memory_xlsx([
            (1, {"A": "BÁO CÁO THANH TOÁN THẺ"}),
            (2, {"A": "NGÀY", "B": "THU NGÂN", "C": "LOẠI THẺ", "D": "TIỀN THU", "E": "TIỀN CHI"}),
            (3, {"A": "01/12/2026", "B": "700104-Chu Việt Dũng", "C": "VNPay", "D": 2000000, "E": 0}),
        ], filename="card_replace.xlsx")
        s.upload_smart_files([buf2])
        s.page.locator("#managerReconcileModal.open").wait_for(state="visible", timeout=4000)
        s.page.locator("#managerReconcileModal button:has-text('Chọn tất cả')").click()
        s.page.locator("#btnApplyManagerReconcile").click()
        s.accept_dialog()
        assert parse_money_vn(s.read_sec1_cell(1, "payoo", 0)) == 0
        s.assert_no_runtime_errors()
    finally:
        s.close()


# ==================== F13: BCCS2 & CCQ Boundaries ====================

def t2_f13_01(h: HNI23Harness) -> None:
    # M1-F13: Partial reconcile on BCCS2 must preserve existing bccsCcqItems!
    s = _setup_day(h, 5)
    try:
        s.upload_smart_files([EDGE_DIR / "edge_bccs2_edges.xlsx"])
        s.accept_dialog()
        s.page.locator("#bccsCcqModal.open").wait_for(state="visible", timeout=4000)
        s.page.locator("#bccsCcqTbody input[type='checkbox']").first.check()
        s.page.locator("#bccsCcqTbody select").first.select_option("4")
        s.page.locator("#btnApplyBccsCcq").click()
        s.page.locator("#bccsCcqModal.open").wait_for(state="hidden", timeout=3000)
        assert parse_money_vn(s.read_sec1_cell(5, "dv098", 4)) == 145000

        # Manually alter Toán (0) dv098 so re-upload triggers #managerReconcileModal, apply ONLY Toán (leave Phương unchecked)
        s.enter_sec1_cell(5, "dv098", 0, "999000")
        s.upload_smart_files([EDGE_DIR / "edge_bccs2_edges.xlsx"])
        s.page.locator("#managerReconcileModal.open").wait_for(state="visible", timeout=4000)
        s.page.locator("#managerReconcileModal button:has-text('Bỏ chọn')").click()
        s.page.locator("#managerReconcileTbody input[type='checkbox']").first.check()
        s.page.locator("#btnApplyManagerReconcile").click()
        s.accept_dialog()
        assert s.page.locator("button.ccq-dv-badge").count() >= 1, "Existing bccsCcqItems were wiped by partial reconcile!"
        s.assert_no_runtime_errors()
    finally:
        s.close()


def t2_f13_02(h: HNI23Harness) -> None:
    s = _setup_day(h, 5)
    try:
        s.enter_sec1_cell(5, "bank", 0, "5000000")
        s.upload_smart_files([EDGE_DIR / "edge_bccs2_edges.xlsx"])
        s.accept_dialog()
        if s.page.locator("#bccsCcqModal.open").is_visible():
            s.page.locator("#bccsCcqModal button:has-text('Để sau')").click()
        assert parse_money_vn(s.read_sec1_cell(5, "bank", 0)) == 5000000
        s.assert_no_runtime_errors()
    finally:
        s.close()


def t2_f13_03(h: HNI23Harness) -> None:
    # M1-F13 Cloud concurrent CCQ: assigning CCQ must not double-count dv098 across Manager + Staff sync
    ns = h.server.create_ns("t2_f13_03")
    _seed_cloud_roles(ns)
    mgr = h.open_session(mode="cloud_gate", ns=ns)
    staff = h.open_session(mode="cloud_gate", ns=ns)
    try:
        mgr.cloud_login("ql.toan@hni23.vn", "Manager123")
        mgr.select_date(2026, 12, 6)
        buf = make_in_memory_xlsx([
            (1, {"A": "Từ ngày:", "B": "06/12/2026"}),
            (2, {"A": "TT", "B": "Mã hàng", "C": "Mặt hàng", "G": "Số lượng", "H": "Đơn giá", "K": "Tiền có VAT"}),
            (3, {"A": "2200240005 | PHUONGNV02_HNI_NVBH_DLXNK - Đinh Thanh Phương", "G": 2, "K": 145000}),
            (4, {"A": "CTV/ĐL làm dịch vụ", "G": 1, "K": 100000}),
            (5, {"A": "1", "B": "DS_DD", "C": "Đổi SIM", "G": 1, "H": 100000, "K": 100000}),
            (6, {"A": "2", "B": "CCQ_KSIM", "C": "Chuyển chủ quyền không cấp SIM", "G": 1, "H": 45000, "K": 45000}),
        ], filename="bccs_ccq_0612.xlsx")
        mgr.upload_smart_files([buf])
        mgr.accept_dialog()
        mgr.page.locator("#bccsCcqModal.open button:has-text('Để sau')").click()
        mgr.page.locator("#bccsCcqModal.open").wait_for(state="hidden", timeout=5000)
        mgr.wait_cloud_synced(timeout_ms=15000)

        staff.cloud_login("nv.phuong@hni23.vn", "Staff1234")
        staff.staff_unlock("849901")
        staff.select_date(2026, 12, 6)
        staff.pull_shared_if_needed()
        if not staff.page.locator("#bccsCcqModal.open").is_visible() and staff.page.locator("button.ccq-dv-badge").count() > 0:
            staff.page.locator("button.ccq-dv-badge").click()
        staff.page.locator("#bccsCcqModal.open").wait_for(state="visible", timeout=3000)
        staff.page.locator("#bccsCcqTbody input[type='checkbox']").first.check()
        staff.page.locator("#btnApplyBccsCcq").click()
        staff.page.locator("#bccsCcqModal.open").wait_for(state="hidden", timeout=3000)
        staff.wait_cloud_synced(timeout_ms=15000)
        assert parse_money_vn(staff.read_sec1_cell(6, "dv098", 4)) == 145000
        mgr.assert_no_runtime_errors()
        staff.assert_no_runtime_errors()
    finally:
        mgr.close()
        staff.close()
        h.server.drop_ns(ns.ns)


def t2_f13_04(h: HNI23Harness) -> None:
    s = _setup_day(h, 5)
    try:
        s.upload_smart_files([EDGE_DIR / "edge_bccs2_edges.xlsx"])
        s.accept_dialog()
        s.page.locator("#bccsCcqModal.open button:has-text('Để sau')").click()
        s.lock_day()
        s.page.locator("button.ccq-dv-badge").click()
        assert s.page.locator("#bccsCcqTbody input[type='checkbox']").first.is_disabled()
        s.page.locator("#bccsCcqModal button:has-text('Để sau')").click()
        s.assert_no_runtime_errors()
    finally:
        s.close()


def t2_f13_05(h: HNI23Harness) -> None:
    s = _setup_day(h, 1)
    try:
        s.upload_smart_files([BASELINE_DIR / "baseline_bccs2_20261201.xlsx"])
        s.accept_dialog()
        assert parse_money_vn(s.read_sec1_row_total("DV 098")) == 1675000
        s.assert_no_runtime_errors()
    finally:
        s.close()


# ==================== F14: Hóa đơn 098 Boundaries ====================

def t2_f14_01(h: HNI23Harness) -> None:
    # M1-F14: Blank / N/A qty MUST produce <v>0</v>, NEVER <v>NaN</v>
    s = _setup_day(h, 5)
    try:
        s.upload_smart_files([EDGE_DIR / "edge_bccs2_edges.xlsx"])
        s.accept_dialog()
        if s.page.locator("#bccsCcqModal.open").is_visible():
            s.page.locator("#bccsCcqModal button:has-text('Để sau')").click()
        dl_path, _ = s.capture_download(lambda: s.page.locator("button.hd098-main").click())
        parsed = parse_hd098_xlsx(dl_path)
        for row in parsed["rows"][1:]:
            for col, cell in row.items():
                assert "NaN" not in str(cell["v"]), f"Found NaN in HD 098 cell {col}: {cell}"
        s.assert_no_runtime_errors()
    finally:
        s.close()


def t2_f14_02(h: HNI23Harness) -> None:
    # M1-F14: XML 1.0 illegal control chars (\x07, \x1f) MUST be stripped before writing sharedStrings.xml
    s = _setup_day(h, 5)
    try:
        csv_ctrl = (
            "BÁO CÁO DOANH THU THEO LOẠI HÀNG\n"
            "Từ ngày:,05/12/2026\n"
            "TT,Mã hàng,Mặt hàng,Số lượng,Đơn giá,Tiền có VAT\n"
            "2200240005 | TOANLN4_HNI_PTST_DLXNK - Lê Ngọc Toán,,,2,,50000\n"
            "CTV/ĐL làm dịch vụ,,,2,,50000\n"
            "1,SIMT_Multi_4G,Sim\x07 trắng\x1f multi 4G,2,25000,50000\n"
        ).encode("utf-8")
        s.page.locator("#btnFeatureMenu").click()
        # Open HD098 modal via Day checklist pill
        s.page.locator("body").click(position={"x": 5, "y": 5})
        s.page.locator("button.chk-pill:has-text('HĐ 098')").click()
        s.page.locator("#hd098Modal.open").wait_for(state="visible", timeout=8000)
        s.page.locator("#hd098Input").set_input_files({"name": "bccs_ctrl.csv", "mimeType": "text/csv", "buffer": csv_ctrl})
        s.page.wait_for_timeout(180)
        dl_path, _ = s.capture_download(lambda: s.page.locator("#btnHd098Download").click())
        parsed = parse_hd098_xlsx(dl_path)  # ET.fromstring raises ParseError if \x07/\x1f leaked!
        assert any("Sim trắng multi 4G" in ss for ss in parsed["shared_strings"]), f"Got ss={parsed['shared_strings']}"
        s.page.locator("#hd098Modal button:has-text('Đóng')").first.click()
        s.assert_no_runtime_errors()
    finally:
        s.close()


def t2_f14_03(h: HNI23Harness) -> None:
    # M1-F14: Sibling non-098 Dịch vụ SME (500,000) MUST NOT leak into HD 098
    s = _setup_day(h, 5)
    try:
        s.upload_smart_files([EDGE_DIR / "edge_bccs2_edges.xlsx"])
        s.accept_dialog()
        if s.page.locator("#bccsCcqModal.open").is_visible():
            s.page.locator("#bccsCcqModal button:has-text('Để sau')").click()
        dl_path, _ = s.capture_download(lambda: s.page.locator("button.hd098-main").click())
        parsed = parse_hd098_xlsx(dl_path)
        assert "MS_CN_APP" not in parsed["shared_strings"], "Sibling Dịch vụ SME leaked into HD 098!"
        total_h = sum(int(round(float(r["H"]["v"]))) for r in parsed["rows"][1:])
        assert total_h == 100000 + 80000 + 20000 + 25000, f"Unexpected HD 098 total {total_h} (SME 500k leaked?)"
        s.assert_no_runtime_errors()
    finally:
        s.close()


def t2_f14_04(h: HNI23Harness) -> None:
    # Phí phục vụ qty=50000 price=1 coerced to qty=1
    s = _setup_day(h, 5)
    try:
        s.upload_smart_files([EDGE_DIR / "edge_bccs2_edges.xlsx"])
        s.accept_dialog()
        if s.page.locator("#bccsCcqModal.open").is_visible():
            s.page.locator("#bccsCcqModal button:has-text('Để sau')").click()
        dl_path, _ = s.capture_download(lambda: s.page.locator("button.hd098-main").click())
        parsed = parse_hd098_xlsx(dl_path)
        pv_rows = [r for r in parsed["rows"][1:] if r["A"]["v"] == "Phí phục vụ"]
        assert len(pv_rows) == 1 and float(pv_rows[0]["C"]["v"]) == 1.0
        s.assert_no_runtime_errors()
    finally:
        s.close()


def t2_f14_05(h: HNI23Harness) -> None:
    s = _setup_day(h, 5)
    try:
        s.page.locator("button.chk-pill:has-text('HĐ 098')").click()
        s.page.locator("#hd098Modal.open").wait_for(state="visible", timeout=8000)
        assert s.page.locator("#btnHd098Download").is_disabled()
        s.page.locator("#hd098Modal button:has-text('Đóng')").first.click()
        s.assert_no_runtime_errors()
    finally:
        s.close()


# ==================== F15: CK DV Boundaries ====================

def t2_f15_01(h: HNI23Harness) -> None:
    # M1-F15: Re-importing duplicate CK DV items persists state across reload()
    s = _setup_day(h, 1)
    try:
        s.upload_smart_files([BASELINE_DIR / "baseline_ck_dv_20261201.xlsx"])
        s.accept_dialog()
        s.close_ck_dv_modal_if_open()
        # Re-upload same file in merge mode -> 0 new items -> reconciled_only toast
        s.upload_smart_files([BASELINE_DIR / "baseline_ck_dv_20261201.xlsx"])
        s.accept_dialog("Gộp thêm")
        s.page.wait_for_timeout(150)
        toast_txt = s.page.locator("#hniToast").inner_text()
        assert "đã có đủ" in toast_txt.lower() or "không cần nạp lại" in toast_txt.lower(), f"Unexpected toast: {toast_txt}"
        s.page.reload(wait_until="domcontentloaded")
        s.wait_ready()
        s.select_date(2026, 12, 1)
        assert "3.764.000" in s.page.locator("button.ckdv-ro-badge").get_attribute("title") or "14" in s.page.locator("button.ckdv-ro-badge").inner_text()
        s.assert_no_runtime_errors()
    finally:
        s.close()


def t2_f15_02(h: HNI23Harness) -> None:
    ns = h.server.create_ns("t2_f15_02")
    _seed_cloud_roles(ns)
    mgr = h.open_session(mode="cloud_gate", ns=ns)
    staff = h.open_session(mode="cloud_gate", ns=ns)
    try:
        mgr.cloud_login("ql.toan@hni23.vn", "Manager123")
        mgr.select_date(2026, 12, 6)
        buf1 = make_in_memory_xlsx([
            (1, {"A": "Từ ngày: 06/12/2026 00:00  Đến ngày: 06/12/2026 23:59"}),
            (2, {"A": "Ngày giao dịch", "D": "Ghi nợ", "E": "Ghi có", "G": "Tài khoản đối ứng", "H": "Bút toán", "I": "Mô tả"}),
            (3, {"A": "06/12/2026 10:00", "D": "0", "E": "100,000", "G": "111", "H": "FT_OLD_1", "I": "GD1"}),
        ], filename="ck1.xlsx")
        mgr.upload_smart_files([buf1])
        mgr.accept_dialog()
        mgr.close_ck_dv_modal_if_open()
        mgr.page.wait_for_timeout(1500)

        staff.cloud_login("nv.phuong@hni23.vn", "Staff1234")
        staff.staff_unlock("849901")
        staff.select_date(2026, 12, 6)
        buf2 = make_in_memory_xlsx([
            (1, {"A": "Từ ngày: 06/12/2026 00:00  Đến ngày: 06/12/2026 23:59"}),
            (2, {"A": "Ngày giao dịch", "D": "Ghi nợ", "E": "Ghi có", "G": "Tài khoản đối ứng", "H": "Bút toán", "I": "Mô tả"}),
            (3, {"A": "06/12/2026 11:00", "D": "0", "E": "200,000", "G": "222", "H": "FT_NEW_2", "I": "GD2"}),
        ], filename="ck2.xlsx")
        staff.upload_smart_files([buf2])
        # Staff auto-merges without "Thay hẳn" confirm and shows merged total in #hniToast & badge
        staff.page.wait_for_timeout(200)
        assert not staff.has_dialog(), f"Staff should not get Thay hẳn dialog: {staff.wait_dialog()}"
        toast_txt = staff.page.locator("#hniToast").inner_text()
        badge_txt = staff.page.locator("button.ckdv-ro-badge").inner_text()
        assert "300.000" in toast_txt or "0/2" in badge_txt, f"Unexpected merge result toast={toast_txt!r} badge={badge_txt!r}"
        mgr.assert_no_runtime_errors()
        staff.assert_no_runtime_errors()
    finally:
        mgr.close()
        staff.close()
        h.server.drop_ns(ns.ns)


def t2_f15_03(h: HNI23Harness) -> None:
    s = _setup_day(h, 5)
    try:
        buf = make_in_memory_xlsx([
            (1, {"A": "Từ ngày: 05/12/2026"}),
            (2, {"A": "Ngày giao dịch", "D": "Ghi nợ", "E": "Ghi có", "G": "Tài khoản đối ứng", "H": "Bút toán", "I": "Mô tả"}),
            (3, {"A": "05/12/2026 09:00", "D": "0", "E": "999,000", "G": "", "H": "  tt26335020565201 ", "I": "NOP QUAY"}),
            (4, {"A": "05/12/2026 10:00", "D": "0", "E": "50,000", "G": "123", "H": "FT999", "I": "CK"}),
        ], filename="ck_tt_ws.xlsx")
        s.upload_smart_files([buf])
        s.accept_dialog()
        s.open_ck_dv_modal()
        assert "50.000" in s.page.locator("#ckDvDetailFooterInfo").inner_text()
        assert "999.000" in s.page.locator("#ckDvExcludedBox").inner_text()
        s.close_ck_dv_modal_if_open()
        s.assert_no_runtime_errors()
    finally:
        s.close()


def t2_f15_04(h: HNI23Harness) -> None:
    s = _setup_day(h, 1)
    try:
        s.upload_smart_files([BASELINE_DIR / "baseline_ck_dv_20261201.xlsx"])
        s.accept_dialog()
        s.open_ck_dv_modal()
        s.page.locator("#ckDvDetailSearch").fill("FT26023365867950")
        s.page.wait_for_timeout(160)
        sel = s.page.locator("#ckDvDetailTbody select").first
        sel.select_option("1")
        s.page.wait_for_timeout(100)
        # Slot 1 is already assigned to this item, so option value="1" must not be selectable again
        assert s.page.locator("#ckDvDetailTbody select").first.locator("option[value='1']").count() == 0
        s.close_ck_dv_modal_if_open()
        assert parse_money_vn(s.read_sec1_cell(1, "ck_dv", 1)) == 1190000
        s.assert_no_runtime_errors()
    finally:
        s.close()


def t2_f15_05(h: HNI23Harness) -> None:
    ns = h.server.create_ns("t2_f15_05")
    _seed_cloud_roles(ns)
    mgr = h.open_session(mode="cloud_gate", ns=ns)
    s1 = h.open_session(mode="cloud_gate", ns=ns)
    s2 = h.open_session(mode="cloud_gate", ns=ns)
    try:
        mgr.cloud_login("ql.toan@hni23.vn", "Manager123")
        mgr.select_date(2026, 12, 6)
        buf = make_in_memory_xlsx([
            (1, {"A": "Từ ngày: 06/12/2026"}),
            (2, {"A": "Ngày giao dịch", "D": "Ghi nợ", "E": "Ghi có", "G": "Tài khoản đối ứng", "H": "Bút toán", "I": "Mô tả"}),
            (3, {"A": "06/12/2026 10:00", "D": "0", "E": "300,000", "G": "111", "H": "FT_DUP_CK", "I": "CK"}),
        ], filename="ck_dup_claim.xlsx")
        mgr.upload_smart_files([buf])
        mgr.accept_dialog()
        mgr.close_ck_dv_modal_if_open()
        mgr.wait_cloud_synced(timeout_ms=15000)

        s1.cloud_login("nv.phuong@hni23.vn", "Staff1234")
        s1.staff_unlock("849901")
        s1.select_date(2026, 12, 6)
        s1.page.locator("button.ckdv-ro-badge").click()
        s1.page.locator("#ckDvDetailTbody input[type='checkbox']").first.check()
        s1.page.locator("#ckDvDetailModal .btn-white:has-text('Đóng')").first.click()
        s1.page.locator("#ckDvDetailModal.open").wait_for(state="hidden", timeout=5000)
        s1.wait_cloud_synced(timeout_ms=15000)

        s2.cloud_login("nv.phuong@hni23.vn", "Staff1234")
        s2.staff_unlock("700102")
        s2.select_date(2026, 12, 6)
        s2.pull_shared_if_needed()
        s2.page.locator("button.ckdv-ro-badge").click()
        s2.page.locator("#ckDvDetailTbody input[type='checkbox']").first.check()
        s2.accept_dialog()
        s2.page.locator("#ckDvDetailModal .btn-white:has-text('Đóng')").first.click()
        s2.page.locator("#ckDvDetailModal.open").wait_for(state="hidden", timeout=5000)
        s2.wait_cloud_synced(timeout_ms=15000)

        mgr.page.locator("button.ckdv-ro-badge").click()
        mgr.page.wait_for_function(
            "() => (document.getElementById('ckDvDetailTbody')?.innerText || '').includes('Trùng') && (document.getElementById('ckDvDetailFooterInfo')?.innerText || '').includes('2 NV cùng chọn')",
            timeout=5000,
        )
        assert mgr.page.locator("#ckDvDetailTbody .ck-dup-flag").count() == 1
        assert "2 NV cùng chọn" in mgr.page.locator("#ckDvDetailFooterInfo").inner_text()
        mgr.page.locator("#ckDvDetailModal .btn-white:has-text('Đóng')").first.click()
        mgr.assert_no_runtime_errors()
        s1.assert_no_runtime_errors()
        s2.assert_no_runtime_errors()
    finally:
        mgr.close()
        s1.close()
        s2.close()
        h.server.drop_ns(ns.ns)


# ==================== F16: Reconcile & Undo Boundaries ====================

def t2_f16_01(h: HNI23Harness) -> None:
    s = _setup_day(h, 1)
    try:
        s.upload_smart_files([BASELINE_DIR / "baseline_erp_per_staff_20261201.xlsx"])
        s.accept_dialog()
        s.lock_day()
        assert s.page.locator(".undo-banner button").is_disabled()
        s.assert_no_runtime_errors()
    finally:
        s.close()


def t2_f16_02(h: HNI23Harness) -> None:
    # Staff Ctrl+Z reverts ONLY own slot without clobbering colleague
    ns = h.server.create_ns("t2_f16_02")
    _seed_cloud_roles(ns)
    mgr = h.open_session(mode="cloud_gate", ns=ns)
    staff = h.open_session(mode="cloud_gate", ns=ns)
    try:
        mgr.cloud_login("ql.toan@hni23.vn", "Manager123")
        mgr.select_date(2026, 12, 6)
        mgr.enter_sec1_cell(6, "erp", 0, "7770000")
        mgr.wait_cloud_synced(timeout_ms=15000)

        staff.cloud_login("nv.phuong@hni23.vn", "Staff1234")
        staff.staff_unlock("849901")
        staff.select_date(2026, 12, 6)
        staff.enter_sec1_cell(6, "cuoc", 4, "1110000")
        staff.enter_sec1_cell(6, "cuoc", 4, "2220000")
        staff.page.locator("body").click(position={"x": 5, "y": 5})
        staff.page.keyboard.press("Control+z")
        staff.wait_cloud_synced(timeout_ms=15000)
        assert parse_money_vn(staff.read_sec1_cell(6, "cuoc", 4)) == 1110000
        assert parse_money_vn(mgr.read_sec1_cell(6, "erp", 0)) == 7770000
        mgr.assert_no_runtime_errors()
        staff.assert_no_runtime_errors()
    finally:
        mgr.close()
        staff.close()
        h.server.drop_ns(ns.ns)


def t2_f16_03(h: HNI23Harness) -> None:
    s = _setup_day(h, 1)
    try:
        s.open_feature_group("cfg")
        s.page.locator("#ddItemStaff").click()
        s.page.locator("#staffPopupContent tbody tr").first.locator("input").first.fill("Toán Đã Sửa")
        s.page.locator("#staffPopupContent tbody tr").first.locator("input").first.dispatch_event("change")
        s.page.locator("#staffPopupBackdrop button:has-text('Đóng')").first.click()
        assert "Toán Đã Sửa" in s.page.locator("#sec1-table thead").inner_text()
        s.page.keyboard.press("Control+z")
        s.page.wait_for_timeout(120)
        assert "Toán Đã Sửa" not in s.page.locator("#sec1-table thead").inner_text()
        s.assert_no_runtime_errors()
    finally:
        s.close()


def t2_f16_04(h: HNI23Harness) -> None:
    s = _setup_day(h, 1)
    try:
        s.enter_sec1_cell(1, "erp", 0, "555000")
        s.upload_smart_files([BASELINE_DIR / "baseline_erp_per_staff_20261201.xlsx"])
        s.page.locator("#managerReconcileModal.open button:has-text('Chỉ xem')").click()
        assert parse_money_vn(s.read_sec1_cell(1, "erp", 0)) == 555000
        s.assert_no_runtime_errors()
    finally:
        s.close()


def t2_f16_05(h: HNI23Harness) -> None:
    s = _setup_day(h, 1)
    try:
        s.enter_sec1_cell(1, "erp", 0, "1234000")
        s.page.locator("button:has-text('Xóa ▾')").click()
        s.page.locator("#dayClearMenu button:has-text('Xóa toàn bộ')").click()
        s.page.locator("#btnConfirmClearData").click()
        s.accept_dialog()
        assert parse_money_vn(s.read_sec1_cell(1, "erp", 0)) == 0
        s.page.keyboard.press("Control+z")
        s.page.wait_for_timeout(120)
        assert parse_money_vn(s.read_sec1_cell(1, "erp", 0)) == 1234000
        s.assert_no_runtime_errors()
    finally:
        s.close()


# ==================== F17: Shared Reports Boundaries ====================

def t2_f17_01(h: HNI23Harness) -> None:
    # M1-F17: Staff uploading ERP report with 0 rows for herself MUST still save sharedReports.erp for colleagues!
    ns = h.server.create_ns("t2_f17_01")
    _seed_cloud_roles(ns)
    s1 = h.open_session(mode="cloud_gate", ns=ns)
    try:
        s1.cloud_login("nv.phuong@hni23.vn", "Staff1234")
        s1.staff_unlock("849901")
        s1.select_date(2026, 12, 6)
        buf = make_in_memory_xlsx([
            (1, {"A": "Từ ngày", "B": ": 06/12/2026"}),
            (2, {"A": "STT", "B": "MÃ NHÂN VIÊN", "C": "HỌ TÊN NHÂN VIÊN", "D": "DOANH SỐ BÁN"}),
            (3, {"A": 1, "B": "700102", "C": "Lê Ngọc Toán", "D": 2000000}),
        ], filename="erp_no_phuong.xlsx")
        s1.upload_smart_files([buf])
        s1.accept_dialog()
        s1.wait_cloud_synced(timeout_ms=15000)
        sh = ns.get_tree("stores/HNI23/months/2026-12/dayShared/6")
        assert sh and "payload" in sh, f"dayShared/6 not saved when Staff uploaded colleague-only report! {sh}"
        pl = json.loads(sh["payload"])
        assert pl.get("sharedReports", {}).get("erp", {}).get("text"), f"sharedReports.erp missing! {pl}"
        s1.assert_no_runtime_errors()
    finally:
        s1.close()
        h.server.drop_ns(ns.ns)


def t2_f17_02(h: HNI23Harness) -> None:
    # Expired sharedReports (>15 min) rejected cleanly
    ns = h.server.create_ns("t2_f17_02")
    _seed_cloud_roles(ns)
    old_ts = ns.now_ms() - 25 * 60 * 1000
    sh_payload = {"sharedReports": {"erp": {"text": "Từ ngày: 06/12/2026\nSTT\tMÃ NHÂN VIÊN\tHỌ TÊN NHÂN VIÊN\tDOANH SỐ BÁN\n1\t849901\tĐinh Thanh Phương\t1739000", "fileName": "old.xlsx", "uploadedAt": old_ts, "by": "Quản lý"}}}
    ns.seed_tree("stores/HNI23/months/2026-12/dayShared/6", {"payload": json.dumps(sh_payload), "updatedAt": old_ts, "updatedBy": "admin@hni23.vn", "clientId": "seed"})
    s = h.open_session(mode="cloud_gate", ns=ns)
    try:
        s.cloud_login("nv.phuong@hni23.vn", "Staff1234")
        s.staff_unlock("849901")
        s.select_date(2026, 12, 6)
        assert s.page.locator("button.shared-pull-btn").count() == 0
        assert parse_money_vn(s.read_sec1_cell(6, "erp", 4)) == 0
        s.assert_no_runtime_errors()
    finally:
        s.close()
        h.server.drop_ns(ns.ns)


def t2_f17_03(h: HNI23Harness) -> None:
    # Oversized >120KB report skipped from sharedReports cleanly without RTDB error
    ns = h.server.create_ns("t2_f17_03")
    _seed_cloud_roles(ns)
    mgr = h.open_session(mode="cloud_gate", ns=ns)
    try:
        mgr.cloud_login("ql.toan@hni23.vn", "Manager123")
        mgr.select_date(2026, 12, 6)
        rows = ["BÁO CÁO DOANH SỐ BÁN HÀNG THEO NHÂN VIÊN", "Từ ngày: 06/12/2026", "STT\tMÃ NHÂN VIÊN\tHỌ TÊN NHÂN VIÊN\tDOANH SỐ BÁN"]
        rows.append("1\t700102\tLê Ngọc Toán\t500000")
        pad = "X" * 180
        for i in range(750):
            rows.append(f"# Ghi chú kiểm tra dòng {i:04d} {pad}")
        tsv_big = "\n".join(rows).encode("utf-8")
        assert len(tsv_big) > 125000
        mgr.upload_smart_files([{"name": "huge_erp.tsv", "mimeType": "text/tab-separated-values", "buffer": tsv_big}])
        mgr.accept_dialog()
        mgr.wait_cloud_synced(timeout_ms=15000)
        dp = ns.get_tree("stores/HNI23/months/2026-12/dayPublic/6")
        assert dp and "payload" in dp, f"Expected dayPublic/6 synced, got {dp}"
        pl = json.loads(dp["payload"])
        assert "erp" not in (pl.get("sharedReports") or {}), pl
        sh = ns.get_tree("stores/HNI23/months/2026-12/dayShared/6")
        if sh and "payload" in sh:
            pl_sh = json.loads(sh["payload"])
            assert "erp" not in (pl_sh.get("sharedReports") or {}), pl_sh
        mgr.assert_no_runtime_errors()
    finally:
        mgr.close()
        h.server.drop_ns(ns.ns)


def t2_f17_04(h: HNI23Harness) -> None:
    ns = h.server.create_ns("t2_f17_04")
    _seed_cloud_roles(ns)
    mgr = h.open_session(mode="cloud_gate", ns=ns)
    staff = h.open_session(mode="cloud_gate", ns=ns)
    try:
        mgr.cloud_login("ql.toan@hni23.vn", "Manager123")
        mgr.select_date(2026, 12, 6)
        buf = make_in_memory_xlsx([
            (1, {"A": "Từ ngày", "B": ": 06/12/2026"}),
            (2, {"A": "STT", "B": "MÃ NHÂN VIÊN", "C": "HỌ TÊN NHÂN VIÊN", "D": "DOANH SỐ BÁN"}),
            (3, {"A": 1, "B": "849901", "C": "Đinh Thanh Phương", "D": 1739000}),
        ], filename="erp_lock.xlsx")
        mgr.upload_smart_files([buf])
        mgr.accept_dialog()
        mgr.lock_day()
        mgr.wait_cloud_synced(timeout_ms=15000)

        staff.cloud_login("nv.phuong@hni23.vn", "Staff1234")
        staff.staff_unlock("849901")
        staff.select_date(2026, 12, 6)
        staff.wait_cloud_synced(timeout_ms=15000)
        btn = staff.page.locator("button.shared-pull-btn")
        btn.wait_for(state="visible", timeout=8000)
        assert btn.count() > 0 and btn.is_disabled()
        mgr.assert_no_runtime_errors()
        staff.assert_no_runtime_errors()
    finally:
        mgr.close()
        staff.close()
        h.server.drop_ns(ns.ns)


def t2_f17_05(h: HNI23Harness) -> None:
    ns = h.server.create_ns("t2_f17_05")
    _seed_cloud_roles(ns)
    mgr = h.open_session(mode="cloud_gate", ns=ns)
    staff = h.open_session(mode="cloud_gate", ns=ns)
    try:
        mgr.cloud_login("ql.toan@hni23.vn", "Manager123")
        mgr.select_date(2026, 12, 6)
        buf = make_in_memory_xlsx([
            (1, {"A": "Từ ngày", "B": ": 06/12/2026"}),
            (2, {"A": "STT", "B": "MÃ NHÂN VIÊN", "C": "HỌ TÊN NHÂN VIÊN", "D": "DOANH SỐ BÁN"}),
            (3, {"A": 1, "B": "849901", "C": "Đinh Thanh Phương", "D": 1739000}),
        ], filename="erp_idem.xlsx")
        mgr.upload_smart_files([buf])
        mgr.accept_dialog()
        mgr.wait_cloud_synced(timeout_ms=15000)

        staff.cloud_login("nv.phuong@hni23.vn", "Staff1234")
        staff.staff_unlock("849901")
        staff.select_date(2026, 12, 6)
        staff.page.locator("button.shared-pull-btn").click()
        staff.accept_dialog()
        staff.page.locator("button.shared-pull-btn").click()
        staff.accept_dialog()
        assert parse_money_vn(staff.read_sec1_cell(6, "erp", 4)) == 1739000
        mgr.assert_no_runtime_errors()
        staff.assert_no_runtime_errors()
    finally:
        mgr.close()
        staff.close()
        h.server.drop_ns(ns.ns)


# ==================== F18: Daily Cash Settlement Boundaries ====================

def t2_f18_01(h: HNI23Harness) -> None:
    s = _setup_day(h, 1)
    try:
        s.enter_sec1_cell(1, "erp", 0, "500000")
        for bad in ("100/0", "50k+", "*35k", "75.0000"):
            inp = s.page.locator("input[data-fid='v-1-erp-0']")
            inp.click()
            inp.fill(bad)
            inp.press("Enter")
            s.page.wait_for_timeout(40)
            assert parse_money_vn(s.read_sec1_cell(1, "erp", 0)) == 500000, f"Invalid calc '{bad}' mutated value!"
        s.assert_no_runtime_errors()
    finally:
        s.close()


def t2_f18_02(h: HNI23Harness) -> None:
    s = _setup_day(h, 1)
    try:
        s.enter_sec1_cell(1, "erp", 0, "500000")
        inp = s.page.locator("input[data-fid='v-1-erp-0']")
        inp.click()
        inp.fill("999000+1")
        inp.press("Escape")
        inp.press("Tab")
        s.page.wait_for_timeout(40)
        assert parse_money_vn(s.read_sec1_cell(1, "erp", 0)) == 500000
        s.assert_no_runtime_errors()
    finally:
        s.close()


def t2_f18_03(h: HNI23Harness) -> None:
    s = _setup_day(h, 1)
    try:
        s.upload_smart_files([BASELINE_DIR / "baseline_ck_dv_20261201.xlsx"])
        s.accept_dialog()
        s.open_ck_dv_modal()
        s.page.locator("#ckDvDetailSearch").fill("FT26023365867950")
        s.page.wait_for_timeout(160)
        s.page.locator("#ckDvDetailTbody select").first.select_option("1")
        s.close_ck_dv_modal_if_open()
        assert parse_money_vn(s.read_sec1_cell(1, "ck_dv", 1)) == 1190000
        s.enter_sec1_cell(1, "ck_dv", 1, "500000", trigger="Tab")
        s.accept_dialog()  # confirm clearing ckClaims
        assert parse_money_vn(s.read_sec1_cell(1, "ck_dv", 1)) == 500000
        s.assert_no_runtime_errors()
    finally:
        s.close()


def t2_f18_04(h: HNI23Harness) -> None:
    s = _setup_day(h, 1)
    try:
        s.page.locator("button:has-text('Khóa ngày')").click()
        assert s.page.locator("input[data-fid='v-1-erp-0']").is_disabled()
        s.assert_no_runtime_errors()
    finally:
        s.close()


def t2_f18_05(h: HNI23Harness) -> None:
    ns = h.server.create_ns("t2_f18_05")
    _seed_cloud_roles(ns)
    s = h.open_session(mode="cloud_gate", ns=ns)
    try:
        s.cloud_login("nv.phuong@hni23.vn", "Staff1234")
        s.staff_unlock("849901")
        s.select_date(2026, 12, 6)
        s._ensure_sec1_row_visible("v-6-cuoc-4")
        assert not s.page.locator("input[data-fid='v-6-cuoc-4']").is_disabled()
        assert s.page.locator("input[data-fid='v-6-erp-4']").is_disabled()
        assert s.page.locator("input[data-fid='v-6-ck_dv-4']").is_disabled()
        s.assert_no_runtime_errors()
    finally:
        s.close()
        h.server.drop_ns(ns.ns)


# ==================== F19: Banknote Tally & Split Boundaries ====================

def t2_f19_01(h: HNI23Harness) -> None:
    # M3-S2#7: UI denom mask caps >99999 & non-digits, and JSON import sanitize clamps [-5, 123456, 10.5, 1e6]
    s = _setup_day(h, 1)
    try:
        s.enter_denom(1, 0, 0, 999999)
        assert s.page.locator("input[data-fid='sd-1-0-0']").input_value() == "99999"
        inp = s.page.locator("input[data-fid='sd-1-0-1']")
        inp.click()
        inp.fill("abc")
        inp.press("Enter")
        assert inp.input_value() == "0"

        golden = load_golden()
        staff_meta = [{"name": x["name"], "erpCode": x["erpCode"], "bccs": x["bccs"]} for x in golden["store"]["staff"]] + [
            {"name": f"NV{i+1}", "erpCode": "", "bccs": ""} for i in range(5, 9)
        ]
        snap = {
            "__hni23_snapshot": True,
            "__hni23_month_backup": True,
            "version": "V12.0",
            "savedAt": 1796551200000,
            "db": {
                "2026-12": {
                    "staff": staff_meta,
                    "staffReviewedAt": 1796551200000,
                    "days": {
                        "1": {
                            "staffDenoms": [[-5, 123456, 10.5, 1e6, 0, 0, 0, 0, 0]] + [[0] * 9 for _ in range(8)]
                        }
                    },
                }
            },
        }
        s.open_feature_group("bk")
        s.page.locator("#ddGroup-bk button:has-text('Khôi phục dữ liệu')").click()
        s.page.locator("#importJsonModal.open").wait_for(state="visible", timeout=3000)
        with s.page.expect_download(timeout=8000):
            s.page.locator("#importJsonInput").set_input_files(
                {"name": "clamp_denoms.json", "mimeType": "application/json", "buffer": json.dumps(snap).encode("utf-8")}
            )
            s.accept_dialog()
        s.accept_dialog()
        s.dismiss_staff_review_if_open()
        s.select_date(2026, 12, 1)
        s.expand_section("sec2")
        assert s.page.locator("input[data-fid='sd-1-0-0']").input_value() == "0"
        assert s.page.locator("input[data-fid='sd-1-0-1']").input_value() == "99999"
        assert s.page.locator("input[data-fid='sd-1-0-2']").input_value() == "10"
        assert s.page.locator("input[data-fid='sd-1-0-3']").input_value() == "99999"
        s.assert_no_runtime_errors()
    finally:
        s.close()


def t2_f19_02(h: HNI23Harness) -> None:
    s = _setup_day(h, 1)
    try:
        s.enter_sec1_cell(1, "erp", 0, "1000000")
        s.enter_denom(1, 0, 0, 1)  # 500k avail < 1M target
        s.expand_section("sec3")
        assert s.page.locator(".diff-warn-bar").count() >= 1
        s.assert_no_runtime_errors()
    finally:
        s.close()


def t2_f19_03(h: HNI23Harness) -> None:
    s = _setup_day(h, 1)
    try:
        s.page.locator("#btnFeatureMenu").click()
        s.page.locator("#ddItemMerge").click()
        mf = s.page.locator("input[data-fid='merge-from']")
        mf.fill("10")
        mf.press("Tab")
        s.page.wait_for_timeout(60)
        assert int(s.page.locator("input[data-fid='merge-to']").input_value()) >= 10
        s.assert_no_runtime_errors()
    finally:
        s.close()


def t2_f19_04(h: HNI23Harness) -> None:
    s = _setup_day(h, 1)
    try:
        s.select_date(2026, 2, 1)
        inv31 = s.page.locator("#tabsBar button.day-pill.invalid-day:has-text('31')")
        assert inv31.is_disabled()
        assert "không tồn tại" in (inv31.get_attribute("title") or "").lower()
        s.page.locator("#btnFeatureMenu").click()
        s.page.locator("#ddItemMerge").click()
        mf = s.page.locator("input[data-fid='merge-from']")
        mf.fill("28")
        mf.press("Tab")
        mt = s.page.locator("input[data-fid='merge-to']")
        mt.fill("31")
        mt.press("Tab")
        s.page.wait_for_timeout(60)
        assert s.page.locator("input[data-fid='merge-to']").input_value() == "28"
        s.assert_no_runtime_errors()
    finally:
        s.close()


def t2_f19_05(h: HNI23Harness) -> None:
    s = _setup_day(h, 1)
    try:
        s.enter_denom(1, 0, 0, 5)
        s.page.locator(".staff-denom-card").first.locator("button.btn-clear-denom").click()
        s.cancel_dialog()
        assert s.page.locator("input[data-fid='sd-1-0-0']").input_value() == "5"
        s.assert_no_runtime_errors()
    finally:
        s.close()


# ==================== F20: Rolling Debt & Form 1111 Boundaries ====================

def t2_f20_01(h: HNI23Harness) -> None:
    # M3-C5: XSS customDepositors ID sanitized via cleanIdStr and rendered safely via data-dep-id
    s = h.open_session(mode="offline")
    try:
        s.open_feature_group("bk")
        s.page.locator("#ddGroup-bk button:has-text('Khôi phục dữ liệu')").click()
        s.page.locator("#importJsonModal.open").wait_for(state="visible", timeout=10000)
        with s.page.expect_download(timeout=15000):
            s.page.locator("#importJsonInput").set_input_files(str(EDGE_DIR / "edge_xss_depositor_backup.json"))
            s.accept_dialog(timeout_ms=15000)
        s.accept_dialog(timeout_ms=15000)
        s.page.locator("#print-zone button:has-text('Thêm / sửa')").click()
        s.page.locator("#depositorManagerModal.open").wait_for(state="visible", timeout=8000)
        # Check for data-dep-id attributes (M3-C5) and zero inline JS ID injection
        box_html = s.page.locator("#depositorListBox").inner_html()
        assert "window.__xssFired=1;//" not in box_html, f"Unsanitized XSS depositor ID in DOM: {box_html}"
        assert s.page.locator("#depositorListBox [data-dep-id]").count() >= 1, "Expected data-dep-id attribute in depositor list!"
        s.page.locator("#depositorListBox button:has-text('Sửa')").first.click()
        s.page.locator("#depositorManagerModal button:has-text('Đóng')").first.click()
        s.assert_no_runtime_errors()
    finally:
        s.close()


def t2_f20_02(h: HNI23Harness) -> None:
    s = _setup_day(h, 1)
    try:
        s.open_feature_group("cfg")
        s.page.locator("#ddItemMonthCfg").click()
        inps = s.page.locator("#monthSettingsModal input.calc-input")
        inps.nth(0).fill("7500000")
        inps.nth(0).press("Enter")
        inps.nth(1).fill("1200000")
        inps.nth(1).press("Enter")
        hol_inp = s.page.locator("#monthSettingsModal input[data-act-change*='updHolidays']")
        hol_inp.fill("1")
        hol_inp.dispatch_event("change")
        s.page.locator("#monthSettingsModal button:has-text('Xong')").click()
        assert parse_money_vn(s.page.locator("input[data-fid='debt-1-n1_erp']").input_value()) == 7500000
        assert parse_money_vn(s.page.locator("input[data-fid='debt-1-n1_dv']").input_value()) == 1200000
        s.assert_no_runtime_errors()
    finally:
        s.close()


def t2_f20_03(h: HNI23Harness) -> None:
    s = _setup_day(h, 1)
    try:
        s.page.locator("#print-zone button:has-text('Thêm / sửa')").click()
        s.page.locator("#depInpName").fill("Test CCCD Ngắn")
        s.page.locator("#depInpIdNo").fill("12345")
        s.page.locator("#depInpDate").fill("10/10/2024")
        s.page.locator("#btnDepSave").click()
        warn = s.cancel_dialog()
        assert "12" in warn or "CCCD" in warn
        s.page.locator("#depositorManagerModal button:has-text('Đóng')").first.click()
        s.assert_no_runtime_errors()
    finally:
        s.close()


def t2_f20_04(h: HNI23Harness) -> None:
    s = _setup_day(h, 1)
    try:
        s.page.locator("#print-zone button:has-text('Thêm / sửa')").click()
        s.page.locator("#depositorManagerModal.open").wait_for(state="visible", timeout=3000)
        if s.page.locator("#btnDepCancelEdit").is_visible():
            s.page.locator("#btnDepCancelEdit").click()
        s.page.locator("#depInpName").fill("Người Xóa")
        s.page.locator("#depInpIdNo").fill("001095001122")
        s.page.locator("#depInpDate").fill("15/08/2024")
        s.page.locator("#btnDepSave").click()
        s.page.locator("#depositorListBox button:has-text('Xóa')").first.click()
        s.accept_dialog()
        s.page.locator("#depositorManagerModal button:has-text('Đóng')").first.click()
        s.page.emulate_media(media="print")
        assert "LÊ NGỌC TOÁN" in s.page.locator("#print-zone").inner_text()
        s.assert_no_runtime_errors()
    finally:
        s.close()


def t2_f20_05(h: HNI23Harness) -> None:
    s = _setup_day(h, 1)
    try:
        s.page.emulate_media(media="print")
        assert "Không đồng" in s.page.locator(".f11-live-words").first.inner_text()
        s.page.emulate_media(media="screen")
        s.enter_sec1_cell(1, "erp", 0, "1050000000")
        s.enter_denom(1, 0, 0, 2100)
        s.page.emulate_media(media="print")
        assert "Một tỷ" in s.page.locator(".f11-live-words").first.inner_text()
        s.assert_no_runtime_errors()
    finally:
        s.close()


# ==================== F21: Exports, Backup & Reset Boundaries ====================

def t2_f21_01(h: HNI23Harness) -> None:
    # M2-C1: Cloud finishResetMonth on Region Admin deletes RTDB month branches cleanly & does NOT push 31 empty days
    ns = h.server.create_ns("t2_f21_01")
    _seed_cloud_roles(ns)
    s = h.open_session(mode="cloud_gate", ns=ns)
    try:
        s.cloud_login("admin@hni23.vn", "Admin1234")
        s.select_date(2026, 12, 1)
        s.enter_sec1_cell(1, "erp", 0, "5000000")
        s.wait_cloud_synced(timeout_ms=15000)
        assert ns.get_tree("stores/HNI23/months/2026-12/days/1") is not None

        s.open_feature_group("clean")
        s.page.locator("#ddGroup-clean button:has-text('Xóa dữ liệu tháng')").click()
        s.page.locator("#resetMonthPwModal.open").wait_for(state="visible", timeout=10000)
        s.page.locator("#resetMonthPwInput").fill("Admin1234")
        s.page.locator("#resetMonthPwModal button:has-text('Xác nhận')").click()
        with s.page.expect_download(timeout=15000):
            s.fill_prompt_dialog("XOA", timeout_ms=15000)
        s.accept_dialog(timeout_ms=15000)
        s.wait_cloud_synced(timeout_ms=15000)
        m_tree = ns.get_tree("stores/HNI23/months/2026-12")
        assert not (m_tree and m_tree.get("days")), f"Cloud month days were not deleted on reset! {m_tree}"
        s.assert_no_runtime_errors()
    finally:
        s.close()
        h.server.drop_ns(ns.ns)


def t2_f21_02(h: HNI23Harness) -> None:
    # M2-C7: buildCleanPortableHTMLString via exportWebNetlifyHTML scrubs all residual PII selectors
    ns = h.server.create_ns("t2_f21_02")
    _seed_cloud_roles(ns)
    s = h.open_session(mode="cloud_gate", ns=ns)
    try:
        s.cloud_login("admin@hni23.vn", "Admin1234")
        s.select_date(2026, 12, 1)
        # Populate #clearStaffSel DOM by opening #clearDataModal and closing it
        s.page.locator("button:has-text('Xóa ▾')").click()
        s.page.locator("#dayClearMenu button:has-text('Xóa dữ liệu 1 nhân viên')").click()
        s.page.locator("#clearDataModal.open").wait_for(state="visible", timeout=3000)
        s.page.locator("#clearDataModal button:has-text('Hủy')").click()
        # Populate #depFormHeading by adding a custom depositor and opening edit mode
        s.page.locator("#print-zone button:has-text('Thêm / sửa')").click()
        s.page.locator("#depositorManagerModal.open").wait_for(state="visible", timeout=3000)
        s.page.locator("#depInpName").fill("Nguyễn Kiểm Thử")
        s.page.locator("#depInpIdNo").fill("001099000111")
        s.page.locator("#depInpDate").fill("01/01/2020")
        s.page.locator("#btnDepSave").click()
        s.page.locator("#depositorListBox button:has-text('Sửa')").first.click()
        s.page.locator("#depositorManagerModal button:has-text('Đóng')").first.click()

        downloads: list[str] = []

        def on_dl(dl):
            p = s.tmp_dir / dl.suggested_filename
            dl.save_as(str(p))
            downloads.append(dl.suggested_filename)

        s.page.on("download", on_dl)
        try:
            s.page.locator("#btnCloudSync").click()
            s.page.locator("#cloudConnectedActionsBox button:has-text('Tải bộ file đưa lên Web')").click()
            s.page.wait_for_function("() => document.querySelectorAll('.hni-dlg-bd').length > 0", timeout=40000)
            s.accept_dialog()
            s.page.wait_for_timeout(300)
        finally:
            try:
                s.page.remove_listener("download", on_dl)
            except Exception:
                pass
        assert len(downloads) == 15 and set(downloads) == set(HNI_PWA_FILES_ALL), f"Expected exact 15 HNI_PWA_FILES, got {downloads}"
        html_out = (s.tmp_dir / "index.html").read_text(encoding="utf-8")
        # Extract #clearStaffSel innerHTML and #depFormHeading from exported index.html
        m_sel = re.search(r'<select[^>]*id="clearStaffSel"[^>]*>(.*?)</select>', html_out, re.S)
        assert m_sel is not None and m_sel.group(1).strip() == "", f"#clearStaffSel leaked residual staff options in exported HTML: {m_sel.group(1) if m_sel else None}"
        assert "Nguyễn Kiểm Thử" not in html_out, "Residual depositor name leaked in exported portable HTML!"
        s.assert_no_runtime_errors()
    finally:
        s.close()
        h.server.drop_ns(ns.ns)


def t2_f21_03(h: HNI23Harness) -> None:
    s = _setup_day(h, 1)
    try:
        s.open_feature_group("bk")
        s.page.locator("#ddGroup-bk button:has-text('Khôi phục dữ liệu')").click()
        s.page.locator("#importJsonModal.open").wait_for(state="visible", timeout=3000)
        s.page.locator("#importJsonInput").set_input_files({"name": "bad.json", "mimeType": "application/json", "buffer": b"{corrupt json!!"})
        msg = s.accept_dialog()
        assert "lỗi" in msg.lower() or "hỏng" in msg.lower() or "không hợp lệ" in msg.lower()
        s.page.locator("#importJsonModal button:has-text('Đóng')").first.click()
        s.assert_no_runtime_errors()
    finally:
        s.close()


def t2_f21_04(h: HNI23Harness) -> None:
    # Prune old month (>3 months) via #monthBackupModal strips heavy raw reports while preserving vals/denoms
    s = _setup_day(h, 1)
    try:
        s.select_date(2026, 6, 1)
        s.configure_hni23_staff()
        s.upload_smart_files([BASELINE_DIR / "baseline_card_20261201.xlsx"])
        s.accept_dialog()  # confirm Dec 1 vs June 1
        s.accept_dialog()
        s.enter_denom(1, 0, 0, 5)
        s.select_date(2026, 12, 1)
        s.open_feature_group("bk")
        s.page.locator("#ddGroup-bk button:has-text('Sao lưu theo tháng')").click()
        s.page.locator("#monthBackupModal.open").wait_for(state="visible", timeout=8000)
        # Backup June 2026 first, then prune
        with s.page.expect_download(timeout=15000):
            s.page.locator("#monthBackupModal tr:has-text('06/2026') button:has-text('Tải')").click()
        s.page.locator("#monthBackupModal tr:has-text('06/2026') button:has-text('Nén')").click()
        s.accept_dialog()
        s.page.wait_for_timeout(150)
        assert "Đã nén gọn" in s.page.locator("#monthBackupModal").inner_text()
        s.page.locator("#monthBackupModal button:has-text('Đóng')").first.click()
        s.select_date(2026, 6, 1)
        assert parse_money_vn(s.read_sec1_cell(1, "mb_qr_code", 0)) == 3430000
        assert s.page.locator("input[data-fid='sd-1-0-0']").input_value() == "5"
        s.assert_no_runtime_errors()
    finally:
        s.close()


def t2_f21_05(h: HNI23Harness) -> None:
    s = _setup_day(h, 1)
    try:
        s.expand_section("sec2")
        s.page.locator(".staff-denom-card").first.locator("button.btn-print-staff-slip").click()
        s.page.locator("#staffSlipModal.open").wait_for(state="visible", timeout=3000)
        s.page.locator("#staffSlipModal button:has-text('Xuất Excel Phiếu NV')").click()
        msg = s.accept_dialog()
        assert "ca" in msg.lower() or "quản lý" in msg.lower()
        s.page.locator("#staffSlipModal button:has-text('Đóng')").first.click()
        s.assert_no_runtime_errors()
    finally:
        s.close()


# ==================== F22: Search & UI Navigation Boundaries ====================

def t2_f22_01(h: HNI23Harness) -> None:
    s = _setup_day(h, 1)
    try:
        s.page.keyboard.press("Control+k")
        s.page.locator("#monthSearchModal.open").wait_for(state="visible", timeout=8000)
        s.page.locator("#monthSearchInput").fill("NONEXISTENT_XYZ_999999")
        s.page.wait_for_timeout(160)
        assert "Không tìm thấy" in s.page.locator("#monthSearchResultsBox").inner_text()
        s.page.keyboard.press("Escape")
        s.assert_no_runtime_errors()
    finally:
        s.close()


def t2_f22_02(h: HNI23Harness) -> None:
    s = _setup_day(h, 1)
    try:
        s.page.locator("#inpYear").fill("26")
        s.page.locator("#inpYear").dispatch_event("change")
        assert s.page.locator("#inpYear").input_value() == "2026"
        s.page.locator("#inpYear").fill("1985")
        s.page.locator("#inpYear").dispatch_event("change")
        assert int(s.page.locator("#inpYear").input_value()) >= 2000
        s.assert_no_runtime_errors()
    finally:
        s.close()


def t2_f22_03(h: HNI23Harness) -> None:
    ns = h.server.create_ns("t2_f22_03")
    _seed_cloud_roles(ns)
    s = h.open_session(mode="cloud_gate", ns=ns)
    try:
        s.cloud_login("nv.phuong@hni23.vn", "Staff1234")
        s.staff_unlock("849901")
        assert not s.page.locator("#btnHeaderSummary").is_visible()
        assert not s.page.locator("#ddItemAudit").is_visible()
        assert not s.page.locator("#ddItemMerge").is_visible()
        s.assert_no_runtime_errors()
    finally:
        s.close()
        h.server.drop_ns(ns.ns)


def t2_f22_04(h: HNI23Harness) -> None:
    # M3-U4: Tablet <=860px .tabs-bar must scroll horizontally (flex nowrap, overflow-x auto) without wrapping/clipping
    s = _setup_day(h, 1, viewport=(860, 800))
    try:
        metrics = s.page.evaluate("""() => {
            const tb = document.getElementById('tabsBar');
            const cs = getComputedStyle(tb);
            const pills = Array.from(tb.querySelectorAll('.day-pill'));
            const tops = pills.map(p => Math.round(p.getBoundingClientRect().top));
            const topSpread = tops.length ? (Math.max(...tops) - Math.min(...tops)) : 0;
            const dz = document.querySelector('.day-inline-dropzone');
            const dzCs = dz ? getComputedStyle(dz) : null;
            return {
                display: cs.display,
                flexWrap: cs.flexWrap,
                overflowX: cs.overflowX,
                scrollW: tb.scrollWidth,
                clientW: tb.clientWidth,
                topSpread,
                dzDisplay: dzCs ? dzCs.display : '',
                docOverflow: document.documentElement.scrollWidth > window.innerWidth
            };
        }""")
        assert metrics["display"] == "flex" and metrics["flexWrap"] == "nowrap" and metrics["topSpread"] <= 4 and metrics["scrollW"] > metrics["clientW"], f"U4 tabs-bar fail: {metrics}"
        assert not metrics["docOverflow"], f"Horizontal overflow at 860x800: {metrics}"
        s.assert_no_runtime_errors()
    finally:
        s.close()


def t2_f22_05(h: HNI23Harness) -> None:
    s = _setup_day(h, 1)
    try:
        s.page.locator("button[data-act-click*='openCalendarNavModal']").click()
        s.page.locator("#calendarNavModal.open").wait_for(state="visible", timeout=3000)
        s.page.locator("#calInpYear").fill("25")
        s.page.locator("#calInpYear").dispatch_event("change")
        assert s.page.locator("#calInpYear").input_value() == "2025"
        s.page.locator("#calendarNavModal button:has-text('Đóng')").first.click()
        s.assert_no_runtime_errors()
    finally:
        s.close()


# ==================== F23: Auth & Mobile Positioning Boundaries ====================

def t2_f23_01(h: HNI23Harness) -> None:
    # M3-S2#6: <6 char password rejected in #pwModal & #staffPwModal AND labels say "tối thiểu 6 ký tự"
    s = h.open_session(mode="offline")
    try:
        s.open_feature_group("sec")
        s.page.locator("#btnPwManage").click()
        s.page.locator("#pwModal.open").wait_for(state="visible", timeout=3000)
        if s.page.locator("#pwDailyChk").is_checked():
            s.page.locator("#pwDailyChk").uncheck()
        assert "tối thiểu 6 ký tự" in s.page.locator("#pwNewLabel").inner_text()
        s.page.locator("#pwNewInput").fill("12345")
        s.page.locator("#pwConfirmInput").fill("12345")
        s.page.locator("#pwModal button:has-text('Lưu mật khẩu')").click()
        assert "6" in s.page.locator("#pwModalMsg").inner_text()
        s.page.locator("#pwModal button:has-text('Đóng')").first.click()

        s.open_feature_group("cfg")
        s.page.locator("#ddItemStaff").click()
        s.page.locator("#staffPopupContent button[data-act-click*='openStaffPwModal']").click()
        assert "tối thiểu 6 ký tự" in s.page.locator("#staffPwModal").inner_text()
        s.page.locator("#staffPwNewInput").fill("12345")
        s.page.locator("#staffPwConfirmInput").fill("12345")
        s.page.locator("#staffPwModal button:has-text('Lưu mật khẩu')").click()
        assert "6" in s.page.locator("#staffPwModalMsg").inner_text()
        s.page.locator("#staffPwModal button:has-text('Đóng')").first.click()
        s.page.locator("#staffPopupBackdrop button:has-text('Đóng')").first.click()
        s.assert_no_runtime_errors()
    finally:
        s.close()


def t2_f23_02(h: HNI23Harness) -> None:
    # 5 wrong unlock attempts trigger persisted 30s rate-limit surviving reload()
    s = h.open_session(mode="offline")
    try:
        s.open_feature_group("sec")
        s.page.locator("#btnPwManage").click()
        if s.page.locator("#pwDailyChk").is_checked():
            s.page.locator("#pwDailyChk").uncheck()
        s.page.locator("#pwNewInput").fill("ValidPw123")
        s.page.locator("#pwConfirmInput").fill("ValidPw123")
        s.page.locator("#pwModal button:has-text('Lưu mật khẩu')").click()
        s.accept_dialog()
        s.page.locator("#btnLockNow").click()
        s.page.wait_for_function("() => document.body.classList.contains('app-locked')", timeout=3000)
        for _ in range(5):
            s.page.locator("#unlockPwInput").fill("WrongPw999")
            s.page.locator("#unlockBtn").click()
            s.page.wait_for_timeout(40)
        assert "30 giây" in s.page.locator("#unlockErr").inner_text()
        s.page.reload(wait_until="domcontentloaded")
        s.wait_ready()
        s.page.locator("#unlockPwInput").fill("ValidPw123")
        s.page.locator("#unlockBtn").click()
        assert "đợi" in s.page.locator("#unlockErr").inner_text().lower()
        s.assert_no_runtime_errors()
    finally:
        s.close()


def t2_f23_03(h: HNI23Harness) -> None:
    s = h.open_session(mode="offline")
    try:
        s.open_feature_group("sec")
        s.page.locator("#btnPwManage").click()
        if not s.page.locator("#pwDailyChk").is_checked():
            s.page.locator("#pwDailyChk").check()
        s.page.locator("#pwModal button:has-text('Lưu mật khẩu')").click()
        s.accept_dialog()
        ddmm = s.page.evaluate("""() => {
            const parts = new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Ho_Chi_Minh', day: '2-digit', month: '2-digit' }).format(new Date()).split('/');
            return parts[0] + parts[1];
        }""")
        s.page.locator("#btnLockNow").click()
        s.page.wait_for_function("() => document.body.classList.contains('app-locked')", timeout=3000)
        s.page.locator("#unlockPwInput").fill("9999")
        s.page.locator("#unlockBtn").click()
        assert "không đúng" in s.page.locator("#unlockErr").inner_text().lower()
        s.page.locator("#unlockPwInput").fill(ddmm)
        s.page.locator("#unlockBtn").click()
        s.page.wait_for_function("() => !document.body.classList.contains('app-locked')", timeout=4000)
        s.assert_no_runtime_errors()
    finally:
        s.close()


def t2_f23_04(h: HNI23Harness) -> None:
    # M3-U3: On 375x812, #mgrSessionChip MUST NOT collide with #btnHdrBack or #mgrReceiptFab
    s = _setup_day(h, 1, viewport=(375, 812), has_touch=True)
    try:
        s.open_feature_group("cfg")
        s.page.locator("#ddItemStaff").click()
        s.page.locator("#staffPopupContent button[data-act-click*='openStaffPwModal']").click()
        s.page.locator("#staffPwNewInput").fill("MgrPw123")
        s.page.locator("#staffPwConfirmInput").fill("MgrPw123")
        s.page.locator("#staffPwModal button:has-text('Lưu mật khẩu')").click()
        s.accept_dialog()
        s.page.locator("#staffPopupBackdrop button:has-text('Đóng')").first.click()

        # Enter 1M on Day 1 so #mgrReceiptFab renders, navigate audit -> day-1 so #btnHdrBack is visible, then unlock 15m manager session
        s.enter_sec1_cell(1, "cuoc", 0, "1000000")
        s.page.locator("#btnFeatureMenu").click()
        s.page.locator("#ddItemAudit").click()
        s.select_date(2026, 12, 1)
        s.open_feature_group("sec")
        s.page.locator("#btnManagerSession").click()
        s.page.locator("#cloudActionPwModal.open").wait_for(state="visible", timeout=3000)
        s.page.locator("#cloudActionPwInput").fill("MgrPw123")
        s.page.locator("#cloudActionPwModal button:has-text('Xác nhận')").click()
        s.page.locator("#mgrSessionChip").wait_for(state="visible", timeout=3000)

        boxes = s.page.evaluate("""() => {
            const chip = document.getElementById('mgrSessionChip').getBoundingClientRect();
            const back = document.getElementById('btnHdrBack').getBoundingClientRect();
            const fabEl = document.getElementById('mgrReceiptFab');
            const fab = (fabEl && getComputedStyle(fabEl).display !== 'none') ? fabEl.getBoundingClientRect() : null;
            return {
                chip: { left: chip.left, top: chip.top, right: chip.right, bottom: chip.bottom },
                back: { left: back.left, top: back.top, right: back.right, bottom: back.bottom },
                fab: fab ? { left: fab.left, top: fab.top, right: fab.right, bottom: fab.bottom } : null
            };
        }""")
        assert not rects_overlap(boxes["chip"], boxes["back"]), f"U3 #mgrSessionChip overlaps #btnHdrBack: {boxes}"
        assert boxes["fab"], f"Expected #mgrReceiptFab visible: {boxes}"
        assert not rects_overlap(boxes["chip"], boxes["fab"]), f"U3 #mgrSessionChip overlaps #mgrReceiptFab: {boxes}"
        s.assert_no_runtime_errors()
    finally:
        s.close()


def t2_f23_05(h: HNI23Harness) -> None:
    # Local Server Mode /api/load and /api/save persistence
    h.server.local_api_enabled = True
    h.server.local_api_snapshot = None
    try:
        s = _setup_day(h, 1)
        try:
            assert "LOCAL SERVER" in s.page.locator("#folderStatusBar").inner_text()
            s.enter_sec1_cell(1, "erp", 0, "4321000")
            for _ in range(25):
                if h.server.local_api_snapshot and "4321000" in json.dumps(h.server.local_api_snapshot):
                    break
                s.page.wait_for_timeout(100)
            assert h.server.local_api_snapshot is not None
        finally:
            s.close()
        s2 = h.open_session(mode="offline")
        try:
            s2.select_date(2026, 12, 1)
            assert parse_money_vn(s2.read_sec1_cell(1, "erp", 0)) == 4321000
            s2.assert_no_runtime_errors()
        finally:
            s2.close()
    finally:
        h.server.local_api_enabled = False
        h.server.local_api_snapshot = None


# ==================== F24: Cloud Sync, RBAC & Rules Boundaries ====================

def t2_f24_01(h: HNI23Harness) -> None:
    # M2-C6: Login gate MUST stay locked (.cloud-gate-locked) while roles/$uid fetch hangs/slow!
    ns = h.server.create_ns("t2_f24_01")
    _seed_cloud_roles(ns)
    ns.set_delay("roles/", 1.8)
    s = h.open_session(mode="cloud_gate", ns=ns)
    try:
        s.page.locator("#gateFormBox").wait_for(state="visible", timeout=10000)
        s.page.locator("#gateCloudEmail").fill("nv.phuong@hni23.vn")
        s.page.locator("#gateCloudPassword").fill("Staff1234")
        s.page.locator("#gateCloudBtn").click(timeout=10000)
        s.page.wait_for_timeout(700)
        # While roles/$uid fetch is still pending, gate MUST remain locked and #app must remain empty
        assert "cloud-gate-locked" in (s.page.locator("body").get_attribute("class") or ""), "C6 fail: unlocked before roles/$uid finished!"
        assert s.page.locator("#app").inner_html().strip() == "", "C6 fail: #app rendered before role verification!"
        s.page.wait_for_function("() => !document.body.classList.contains('cloud-gate-locked')", timeout=15000)
        s.staff_unlock("849901")
        s.assert_no_runtime_errors()
    finally:
        s.close()
        h.server.drop_ns(ns.ns)


def t2_f24_02(h: HNI23Harness) -> None:
    # off:staff locked account auto-signs-out; normal staff blocked on day - 2 and day + 1
    ns = h.server.create_ns("t2_f24_02")
    _seed_cloud_roles(ns, staff_role="off:staff")
    s = h.open_session(mode="cloud_gate", ns=ns, allow_http_403=True)
    try:
        s.cloud_login("nv.phuong@hni23.vn", "Staff1234", expect_locked=True)
        assert "TẠM KHÓA" in s.page.locator("#gateCloudErr").inner_text().upper()
    finally:
        s.close()
        h.server.drop_ns(ns.ns)

    ns2 = h.server.create_ns("t2_f24_02b")
    _seed_cloud_roles(ns2)
    s2 = h.open_session(mode="cloud_gate", ns=ns2)
    try:
        s2.cloud_login("nv.phuong@hni23.vn", "Staff1234")
        s2.staff_unlock("849901")
        t_y, t_m, t_d = s2.page.evaluate(
            "() => { const d = new Date(Date.now() + 7 * 3600000); return [d.getUTCFullYear(), d.getUTCMonth() + 1, d.getUTCDate()]; }"
        )
        if f"{t_y}-{t_m:02d}" != "2026-12":
            t_y, t_m, t_d = 2026, 12, 6
        s2.select_date(t_y, t_m, t_d)
        s2._ensure_sec1_row_visible(f"v-{t_d}-cuoc-4")
        assert not s2.page.locator(f"input[data-fid='v-{t_d}-cuoc-4']").is_disabled()
        if t_d >= 3:
            s2.select_date(t_y, t_m, t_d - 2)
            s2._ensure_sec1_row_visible(f"v-{t_d - 2}-cuoc-4")
            assert s2.page.locator(f"input[data-fid='v-{t_d - 2}-cuoc-4']").is_disabled()
        if t_d <= 30:
            s2.select_date(t_y, t_m, t_d + 1)
            s2._ensure_sec1_row_visible(f"v-{t_d + 1}-cuoc-4")
            assert s2.page.locator(f"input[data-fid='v-{t_d + 1}-cuoc-4']").is_disabled()
        s2.assert_no_runtime_errors()
    finally:
        s2.close()
        h.server.drop_ns(ns2.ns)


def t2_f24_03(h: HNI23Harness) -> None:
    # M2-C2: Shared-counter Staff A -> Staff B switch preserves Staff A pending slot edits on Cloud!
    ns = h.server.create_ns("t2_f24_03")
    _seed_cloud_roles(ns, staff_slot="*")
    s = h.open_session(mode="cloud_gate", ns=ns)
    try:
        s.cloud_login("nv.phuong@hni23.vn", "Staff1234")
        s.staff_unlock("849901")  # Staff A: Phương (slot 4)
        s.select_date(2026, 12, 6)
        # Throttle dayStaff write slightly so switch happens before debounce fires
        ns.set_delay("dayStaff/", 0.4)
        s.enter_sec1_cell(6, "cuoc", 4, "3330000")
        # Immediately switch staff via UI button ("Đổi NV") to Toán (slot 0)
        s.page.locator(".staff-status-strip button:has-text('Đổi NV')").click()
        s.staff_unlock("700102")
        s.select_date(2026, 12, 6)
        s.enter_sec1_cell(6, "cuoc", 0, "4440000")
        ns.set_delay("dayStaff/", 0.0)
        s.wait_cloud_synced(timeout_ms=15000)
        s.page.wait_for_timeout(150)
        s.wait_cloud_synced(timeout_ms=15000)
        slot4_node = ns.get_tree("stores/HNI23/months/2026-12/dayStaff/6/4")
        slot0_node = ns.get_tree("stores/HNI23/months/2026-12/dayStaff/6/0")
        assert slot4_node and json.loads(slot4_node["payload"]).get("vals", {}).get("cuoc") == 3330000, f"M2-C2 lost Staff A edit! {slot4_node}"
        assert slot0_node and json.loads(slot0_node["payload"]).get("vals", {}).get("cuoc") == 4440000, f"Staff B edit missing! {slot0_node}"
        s.assert_no_runtime_errors()
    finally:
        s.close()
        h.server.drop_ns(ns.ns)


def t2_f24_04(h: HNI23Harness) -> None:
    # M2-C3 + M2-C4: daySlots/dayPublic queued during cloudInFlightKeys & child_removed clears caches
    ns = h.server.create_ns("t2_f24_04")
    _seed_cloud_roles(ns)
    mgr = h.open_session(mode="cloud_gate", ns=ns)
    staff = h.open_session(mode="cloud_gate", ns=ns)
    try:
        mgr.cloud_login("ql.toan@hni23.vn", "Manager123")
        mgr.select_date(2026, 12, 6)
        mgr.enter_sec1_cell(6, "erp", 0, "1000000")
        mgr.wait_cloud_synced(timeout_ms=15000)

        staff.cloud_login("nv.phuong@hni23.vn", "Staff1234")
        staff.staff_unlock("849901")
        staff.select_date(2026, 12, 6)
        staff.wait_cloud_synced(timeout_ms=15000)
        mgr.wait_cloud_synced(timeout_ms=15000)
        # C3: Staff edits slot 4 while dayStaff write is delayed (cloudInFlightKeys active) and Manager updates Day 6 note concurrently
        ns.set_delay("dayStaff/6/", 0.9)
        staff.enter_sec1_cell(6, "cuoc", 4, "2500000")
        staff.page.locator("body").click(position={"x": 5, "y": 5})
        mgr.page.locator("textarea[data-fid='meta-6-note']").fill("Remote note update")
        mgr.page.locator("textarea[data-fid='meta-6-note']").dispatch_event("change")
        mgr.page.wait_for_timeout(1300)
        ns.set_delay("dayStaff/6/", 0.0)
        staff.wait_cloud_synced(timeout_ms=15000)
        mgr.page.wait_for_timeout(300)
        mgr.wait_cloud_synced(timeout_ms=15000)
        assert parse_money_vn(staff.read_sec1_cell(6, "cuoc", 4)) == 2500000

        # C4: Manager clears Day 6 -> child_removed clears Staff caches -> Manager re-creates Day 6 -> Staff receives new value cleanly
        clear_modal = mgr.page.locator("#clearDataModal.open")
        clear_menu = mgr.page.locator("#dayClearMenu")
        last_open_err: Exception | None = None
        for _ in range(5):
            if clear_modal.is_visible():
                break
            try:
                if not clear_menu.is_visible():
                    mgr.page.locator("button:has-text('Xóa ▾')").click(timeout=4000)
                    clear_menu.wait_for(state="visible", timeout=2000)
                clear_menu.locator("button:has-text('Xóa toàn bộ')").click(timeout=3000)
                clear_modal.wait_for(state="visible", timeout=3000)
                break
            except Exception as exc:
                last_open_err = exc
                mgr.page.wait_for_timeout(150)
        if not clear_modal.is_visible():
            if last_open_err is not None:
                raise last_open_err
            raise AssertionError("#clearDataModal failed to open in T2-F24-04")
        mgr.page.locator("#btnConfirmClearData").wait_for(state="visible", timeout=6000)
        mgr.page.locator("#btnConfirmClearData").click(timeout=10000)
        mgr.accept_dialog(timeout_ms=15000)
        mgr.wait_cloud_synced(timeout_ms=15000)
        staff.page.wait_for_function(
            """() => {
                const inp = document.querySelector("input[data-fid='v-6-cuoc-4']");
                return !inp || inp.value === '0';
            }""",
            timeout=15000,
        )
        assert parse_money_vn(staff.read_sec1_cell(6, "cuoc", 4)) == 0, "C4 fail: stale Staff value remained after child_removed!"
        mgr.assert_no_runtime_errors()
        staff.assert_no_runtime_errors()
    finally:
        mgr.close()
        staff.close()
        h.server.drop_ns(ns.ns)


def t2_f24_05(h: HNI23Harness) -> None:
    # M2-C9: Verify src/firebase.rules.json backups/$day & backupIndex/$day require createdAt.isNumber() && <= now + 5000
    rules = json.loads((CPY_ROOT / "src" / "firebase.rules.json").read_text(encoding="utf-8"))
    store_rules = rules["rules"]["stores"]["$storeId"]
    b_val = store_rules["backups"]["$day"][".validate"]
    bi_val = store_rules["backupIndex"]["$day"][".validate"]
    assert "createdAt" in b_val and "isNumber()" in b_val and "now" in b_val, f"M2-C9 backups/$day/.validate missing createdAt check: {b_val}"
    assert "createdAt" in bi_val and "isNumber()" in bi_val and "now" in bi_val, f"M2-C9 backupIndex/$day/.validate missing createdAt check: {bi_val}"


# ==================== F25: PWA, SW, Toroi & RBAC Boundaries ====================

def t2_f25_01(h: HNI23Harness) -> None:
    # sw.js MUST skip caching ?vcheck= requests
    s = h.open_session(mode="offline", service_workers="allow")
    try:
        res = s.page.evaluate("""async () => {
            await navigator.serviceWorker.register('./sw.js', { updateViaCache: 'none' });
            await navigator.serviceWorker.ready;
            await fetch('./index.html?vcheck=12345');
            const keys = await caches.keys();
            const hits = [];
            for (const k of keys) {
                const c = await caches.open(k);
                const cachedKeys = (await c.keys()).map(r => r.url);
                hits.push(...cachedKeys.filter(u => u.includes('vcheck')));
            }
            return hits;
        }""")
        assert res == [], f"sw.js cached vcheck URL: {res}"
        s.assert_no_runtime_errors()
    finally:
        s.close()


def t2_f25_02(h: HNI23Harness) -> None:
    # sw.js returns cached ./ on 500 error during navigation (tested via SW script cache contract)
    sw_txt = (h.web_dir / "sw.js").read_text(encoding="utf-8")
    assert "res.status >= 500" in sw_txt and 'c.match("./")' in sw_txt
    s = h.open_session(mode="offline", service_workers="allow")
    try:
        ok = s.page.evaluate("""async () => {
            await navigator.serviceWorker.register('./sw.js', { updateViaCache: 'none' });
            await navigator.serviceWorker.ready;
            const keys = await caches.keys();
            const shellKey = keys.find(k => k.indexOf('hni23-') === 0);
            if (!shellKey) return false;
            const c = await caches.open(shellKey);
            const hit = await c.match('./');
            return Boolean(hit && hit.ok);
        }""")
        assert ok
        s.assert_no_runtime_errors()
    finally:
        s.close()


def t2_f25_03(h: HNI23Harness) -> None:
    s = h.open_session(mode="offline")
    try:
        s.page.locator("#btnFeatureMenu").click()
        s.page.locator("#ddItemToRoi").click()
        s.page.locator("#toRoiOverlay.open").wait_for(state="visible", timeout=4000)
        # Forged postMessage from wrong type/source must NOT crash or close overlay
        s.page.evaluate("""() => {
            window.postMessage({ type: 'hni23-toroi-evil', cmd: 'close' }, '*');
            window.postMessage('not_an_object', '*');
        }""")
        s.page.wait_for_timeout(150)
        assert s.page.locator("#toRoiOverlay.open").is_visible()
        s.page.keyboard.press("Escape")
        s.assert_no_runtime_errors()
    finally:
        s.close()


def t2_f25_04(h: HNI23Harness) -> None:
    # Offline/aborted Firebase SDK on Cloud Gate shows clean error in #gateCloudErr without uncaught pageerror
    s = h.open_session(mode="cloud_gate", offline_network=True, allow_offline_errors=True)
    try:
        s.page.locator("#gateFormBox").wait_for(state="visible", timeout=5000)
        s.page.locator("#gateCloudEmail").fill("admin@hni23.vn")
        s.page.locator("#gateCloudPassword").fill("Admin1234")
        s.page.locator("#gateCloudBtn").click()
        s.page.wait_for_function("() => (document.getElementById('gateCloudErr')?.textContent || '').trim().length > 0", timeout=5000)
        assert not s.page_errors, f"Offline SDK produced pageerror: {s.page_errors}"
    finally:
        s.close()


def t2_f25_05(h: HNI23Harness) -> None:
    # Non-region Manager & Staff MUST NOT see or run exportWebNetlifyHTML
    ns = h.server.create_ns("t2_f25_05")
    _seed_cloud_roles(ns)
    mgr = h.open_session(mode="cloud_gate", ns=ns)
    staff = h.open_session(mode="cloud_gate", ns=ns)
    try:
        mgr.cloud_login("ql.toan@hni23.vn", "Manager123")
        mgr.page.locator("#btnCloudSync").click()
        assert not mgr.page.locator("#cloudConnectedActionsBox button:has-text('Tải bộ file đưa lên Web')").is_visible()
        mgr.page.locator("#cloudSyncModal button:has-text('Đóng')").first.click()

        staff.cloud_login("nv.phuong@hni23.vn", "Staff1234")
        staff.staff_unlock("849901")
        staff.page.locator("#btnCloudSync").click()
        assert not staff.page.locator("#cloudConnectedActionsBox button:has-text('Tải bộ file đưa lên Web')").is_visible()
        staff.page.locator("#cloudSyncModal button:has-text('Đóng')").first.click()
        mgr.assert_no_runtime_errors()
        staff.assert_no_runtime_errors()
    finally:
        mgr.close()
        staff.close()
        h.server.drop_ns(ns.ns)


def get_checks() -> list[CheckTuple]:
    return [
        # F1
        ("T2-F1-01", "F1", "Reject corrupt/truncated ZIP .xlsx without crash", t2_f1_01),
        ("T2-F1-02", "F1", "Time-only numFmts 45/46/47 and custom hh:mm:ss do not convert 25000 to date (M1-F1a)", t2_f1_02),
        ("T2-F1-03", "F1", "Parse sparse multi-letter column letters AA, AB", t2_f1_03),
        ("T2-F1-04", "F1", "Strip <rPh> ruby phonetic tags from sharedStrings & inlineStr", t2_f1_04),
        ("T2-F1-05", "F1", "Empty worksheet handled cleanly without pageerror", t2_f1_05),
        # F2
        ("T2-F2-01", "F2", "Reject legacy binary OLE2 .xls with clear error", t2_f2_01),
        ("T2-F2-02", "F2", "Import UTF-16BE CSV with FE FF BOM", t2_f2_02),
        ("T2-F2-03", "F2", "Reject .json inside smart drop batch cleanly", t2_f2_03),
        ("T2-F2-04", "F2", "Empty paste area shows warning without crash", t2_f2_04),
        ("T2-F2-05", "F2", "Large >35KB 450-row CSV imports cleanly", t2_f2_05),
        # F3
        ("T2-F3-01", "F3", "Date strings in ERP table not parsed as monetary values", t2_f3_01),
        ("T2-F3-02", "F3", "VN dot-thousands 500.000 parsed as 500000 not 500", t2_f3_02),
        ("T2-F3-03", "F3", "NBSP and zero-width Unicode whitespace parsed cleanly", t2_f3_03),
        ("T2-F3-04", "F3", "Infinity and >1000 ty clamped within safe money bounds", t2_f3_04),
        ("T2-F3-05", "F3", "Unclosed CSV quotes do not hang browser", t2_f3_05),
        # F4
        ("T2-F4-01", "F4", "Unrecognized file alerts user without modifying table", t2_f4_01),
        ("T2-F4-02", "F4", "Product summary not misclassified as per-staff ERP", t2_f4_02),
        ("T2-F4-03", "F4", "Card CSV with padded column headers still detected", t2_f4_03),
        ("T2-F4-04", "F4", "BCCS2 missing optional Hệ thống column still parsed", t2_f4_04),
        ("T2-F4-05", "F4", "CK DV missing Ghi có header rejected cleanly", t2_f4_05),
        # F5
        ("T2-F5-01", "F5", "Impossible date 31/02/2026 ignored without false mismatch", t2_f5_01),
        ("T2-F5-02", "F5", "Multi-day range report triggers span warning (M1-F5c)", t2_f5_02),
        ("T2-F5-03", "F5", "Cancelling date mismatch warning aborts import cleanly", t2_f5_03),
        ("T2-F5-04", "F5", "Transaction date overrides Ngay in bao cao on Day 1", t2_f5_04),
        ("T2-F5-05", "F5", "Dateless report imports to active day without false warning", t2_f5_05),
        # F6
        ("T2-F6-01", "F6", "Duplicate CK DV in smart batch marks reconciled_only & suppresses modal (M1-F6)", t2_f6_01),
        ("T2-F6-02", "F6", "Mixed valid + corrupt ZIP batch commits valid & flags error", t2_f6_02),
        ("T2-F6-03", "F6", "Locked day blocks smart multi-file upload", t2_f6_03),
        ("T2-F6-04", "F6", "Staff role blocked from uploading to day - 2", t2_f6_04),
        ("T2-F6-05", "F6", "Cancelling mismatch mid-batch skips that file only", t2_f6_05),
        # F7
        ("T2-F7-01", "F7", "No substring false-match of erpCode inside phone number", t2_f7_01),
        ("T2-F7-02", "F7", "Disambiguate duplicate short names by erpCode", t2_f7_02),
        ("T2-F7-03", "F7", "Comma-separated multi-erpCode matches secondary code", t2_f7_03),
        ("T2-F7-04", "F7", "Whitespace-padded erpCode and full name match cleanly", t2_f7_04),
        ("T2-F7-05", "F7", "Blank staff cells never assign to slot 0", t2_f7_05),
        # F8
        ("T2-F8-01", "F8", "BCCS2 null - null non-zero placeholder ignored (M1-F8)", t2_f8_01),
        ("T2-F8-02", "F8", "Staff Cloud role cannot save unknown staff to month config", t2_f8_02),
        ("T2-F8-03", "F8", "Prevent assigning two unknown employees to same slot", t2_f8_03),
        ("T2-F8-04", "F8", "Cancel #extraStaffModal leaves table untouched", t2_f8_04),
        ("T2-F8-05", "F8", "Clearing day removes dayStaffOverrides", t2_f8_05),
        # F9
        ("T2-F9-01", "F9", "Zero ERP row leaves cell at 0 cleanly", t2_f9_01),
        ("T2-F9-02", "F9", "Missing DOANH SỐ BÁN header leaves ERP untouched", t2_f9_02),
        ("T2-F9-03", "F9", "Return-only negative ERP amount parsed as negative", t2_f9_03),
        ("T2-F9-04", "F9", "Dòng BC lock state persists across page reload", t2_f9_04),
        ("T2-F9-05", "F9", "Staff role ERP import applies own slot only", t2_f9_05),
        # F10
        ("T2-F10-01", "F10", "Product summary hides store-wide 459.785.000 total in Staff view (M1-F10)", t2_f10_01),
        ("T2-F10-02", "F10", "Product summary handles SL TRẢ=1, DOANH THU=0", t2_f10_02),
        ("T2-F10-03", "F10", "Product summary sums rows when Tổng cộng footer missing", t2_f10_03),
        ("T2-F10-04", "F10", "Locked day blocks product summary upload", t2_f10_04),
        ("T2-F10-05", "F10", "Empty product summary rows handled safely", t2_f10_05),
        # F11
        ("T2-F11-01", "F11", ">165-char store name keeps HĐ CÀ THẺ & LOẠI THẺ in detail (M1-F11)", t2_f11_01),
        ("T2-F11-02", "F11", "Split payment same MÃ PHIẾU keeps Payoo & MB QR separate", t2_f11_02),
        ("T2-F11-03", "F11", "Identical twin card rows keep both items totaling 1M", t2_f11_03),
        ("T2-F11-04", "F11", "Refund row TIỀN CHI = 200k nets -200k", t2_f11_04),
        ("T2-F11-05", "F11", "Unmapped card type skipped without breaking valid rows", t2_f11_05),
        # F12
        ("T2-F12-01", "F12", "Locked day disables card reassignment selects", t2_f12_01),
        ("T2-F12-02", "F12", "Staff #cardDetailModal is strictly read-only", t2_f12_02),
        ("T2-F12-03", "F12", "Two staff claiming same card item flagged as duplicate", t2_f12_03),
        ("T2-F12-04", "F12", "Pending card claims preserve store-wide zero-sum invariant", t2_f12_04),
        ("T2-F12-05", "F12", "Re-importing replacement Card report clears stale items", t2_f12_05),
        # F13
        ("T2-F13-01", "F13", "Partial reconcile on BCCS2 preserves existing bccsCcqItems (M1-F13)", t2_f13_01),
        ("T2-F13-02", "F13", "Re-import BCCS2 without BankPlus preserves manual bank values", t2_f13_02),
        ("T2-F13-03", "F13", "Cloud CCQ assignment avoids double-counting dv098", t2_f13_03),
        ("T2-F13-04", "F13", "Locked day disables CCQ checkboxes", t2_f13_04),
        ("T2-F13-05", "F13", "Zero-value BCCS2 lines do not distort dv098", t2_f13_05),
        # F14
        ("T2-F14-01", "F14", "Blank/N/A qty emits 0 and never NaN in HD 098 .xlsx (M1-F14)", t2_f14_01),
        ("T2-F14-02", "F14", "Strip XML 1.0 control chars in HD 098 sharedStrings (M1-F14)", t2_f14_02),
        ("T2-F14-03", "F14", "Sibling Dịch vụ SME 500k excluded from HD 098 (M1-F14)", t2_f14_03),
        ("T2-F14-04", "F14", "Phí phục vụ qty=50000 price=1 coerced to qty=1", t2_f14_04),
        ("T2-F14-05", "F14", "Download button disabled when no 098 lines exist", t2_f14_05),
        # F15
        ("T2-F15-01", "F15", "Duplicate CK DV re-import persists clean state across reload (M1-F15)", t2_f15_01),
        ("T2-F15-02", "F15", "Staff CK DV upload auto-merges without Thay hẳn replace", t2_f15_02),
        ("T2-F15-03", "F15", "Whitespace/lowercase tt... counter deposit excluded", t2_f15_03),
        ("T2-F15-04", "F15", "Same slot cannot double-claim same CK DV item", t2_f15_04),
        ("T2-F15-05", "F15", "Two staff claiming same CK item flagged as duplicate", t2_f15_05),
        # F16
        ("T2-F16-01", "F16", "Locked day disables .undo-banner button", t2_f16_01),
        ("T2-F16-02", "F16", "Staff Ctrl+Z reverts own slot without affecting colleague", t2_f16_02),
        ("T2-F16-03", "F16", "Meta scope Ctrl+Z restores m.staff changes", t2_f16_03),
        ("T2-F16-04", "F16", "Cancelling reconcile preserves manual table", t2_f16_04),
        ("T2-F16-05", "F16", "Ctrl+Z restores cleared day data", t2_f16_05),
        # F17
        ("T2-F17-01", "F17", "Staff 0-row ERP upload still saves sharedReports.erp (M1-F17)", t2_f17_01),
        ("T2-F17-02", "F17", "Expired >15min sharedReports blocked from Staff pull", t2_f17_02),
        ("T2-F17-03", "F17", "Oversized >120KB report omitted from dayShared", t2_f17_03),
        ("T2-F17-04", "F17", "Locked day blocks Staff shared pull", t2_f17_04),
        ("T2-F17-05", "F17", "Repeated shared pull is idempotent", t2_f17_05),
        # F18
        ("T2-F18-01", "F18", "Reject invalid quick-calc expressions keeping prior value", t2_f18_01),
        ("T2-F18-02", "F18", "Escape inside quick-calc reverts formula", t2_f18_02),
        ("T2-F18-03", "F18", "Reducing ck_dv below ckClaims prompts and clears claims", t2_f18_03),
        ("T2-F18-04", "F18", "Locked day disables all #sec1-table inputs", t2_f18_04),
        ("T2-F18-05", "F18", "Staff role unlocks cuoc while disabling restricted rows like erp & ck_dv", t2_f18_05),
        # F19
        ("T2-F19-01", "F19", "Denom inputs clamp -5->0, >99999->99999, 10.5->10, 1e6->99999 (M3-S2#7)", t2_f19_01),
        ("T2-F19-02", "F19", "Avail < target shows diff warning banner", t2_f19_02),
        ("T2-F19-03", "F19", "mergeFrom > mergeTo clamps mergeTo cleanly", t2_f19_03),
        ("T2-F19-04", "F19", "Invalid day 31 in Feb shows KHÔNG TỒN TẠI", t2_f19_04),
        ("T2-F19-05", "F19", "Cancelling staffDenoms clear preserves bills", t2_f19_05),
        # F20
        ("T2-F20-01", "F20", "Sanitize XSS customDepositors ID & render via data-dep-id (M3-C5)", t2_f20_01),
        ("T2-F20-02", "F20", "Day 1 off-day reads prevERP/prevDV into rolling debt", t2_f20_02),
        ("T2-F20-03", "F20", "Short CCCD warns user before saving", t2_f20_03),
        ("T2-F20-04", "F20", "Deleting selected depositor falls back to toan", t2_f20_04),
        ("T2-F20-05", "F20", "Zero and >1 tỷ Vietnamese words formatting", t2_f20_05),
        # F21
        ("T2-F21-01", "F21", "Cloud Region Admin resetCurrentMonth deletes RTDB month cleanly (M2-C1)", t2_f21_01),
        ("T2-F21-02", "F21", "buildCleanPortableHTMLString scrubs residual #clearStaffSel PII (M2-C7)", t2_f21_02),
        ("T2-F21-03", "F21", "importJSON rejects malformed JSON without crash", t2_f21_03),
        ("T2-F21-04", "F21", "Prune old month strips heavy reports while keeping vals/denoms", t2_f21_04),
        ("T2-F21-05", "F21", "exportStaffSlipExcel blocks when shift or manager unselected", t2_f21_05),
        # F22
        ("T2-F22-01", "F22", "Ctrl+K Search with 0 matches shows empty state", t2_f22_01),
        ("T2-F22-02", "F22", "inpYear normalizes 2-digit year 26 -> 2026 & clamps <2000", t2_f22_02),
        ("T2-F22-03", "F22", "Staff role blocked from Summary, Audit & Merge views", t2_f22_03),
        ("T2-F22-04", "F22", "Tablet 860x800 .tabs-bar horizontal flex scroll & zero overflow (M3-U4)", t2_f22_04),
        ("T2-F22-05", "F22", "Calendar modal year normalizes 2-digit year 25 -> 2025", t2_f22_05),
        # F23
        ("T2-F23-01", "F23", "#pwModal & #staffPwModal reject <6 chars & labels show tối thiểu 6 ký tự (M3-S2#6)", t2_f23_01),
        ("T2-F23-02", "F23", "5 wrong unlock attempts trigger persisted 30s lockout across reload", t2_f23_02),
        ("T2-F23-03", "F23", "Daily DDMM password mode accepts today DDMM & rejects wrong", t2_f23_03),
        ("T2-F23-04", "F23", "375x812 #mgrSessionChip vs #btnHdrBack & FAB zero collision (M3-U3)", t2_f23_04),
        ("T2-F23-05", "F23", "Local Server /api/load & /api/save restores state after reload", t2_f23_05),
        # F24
        ("T2-F24-01", "F24", "Cloud Gate stays .cloud-gate-locked while roles/$uid check hangs (M2-C6)", t2_f24_01),
        ("T2-F24-02", "F24", "off:staff auto-signs-out; normal staff blocked on day-2 & day+1", t2_f24_02),
        ("T2-F24-03", "F24", "Shared-counter Staff A -> B switch preserves Staff A pending edits (M2-C2)", t2_f24_03),
        ("T2-F24-04", "F24", "cloudInFlightKeys & child_removed cache cleanup (M2-C3 & M2-C4)", t2_f24_04),
        ("T2-F24-05", "F24", "firebase.rules.json backups/$day validates createdAt <= now + 5000 (M2-C9)", t2_f24_05),
        # F25
        ("T2-F25-01", "F25", "Service Worker skips caching ?vcheck= requests", t2_f25_01),
        ("T2-F25-02", "F25", "Service Worker caches ./ fallback for offline/500 responses", t2_f25_02),
        ("T2-F25-03", "F25", "Toroi overlay ignores malformed/foreign postMessage events", t2_f25_03),
        ("T2-F25-04", "F25", "Offline aborted Firebase SDK shows clean error in #gateCloudErr", t2_f25_04),
        ("T2-F25-05", "F25", "exportWebNetlifyHTML hidden/blocked for non-region Manager & Staff", t2_f25_05),
    ]
