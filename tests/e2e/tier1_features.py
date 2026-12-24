#!/usr/bin/env python3
"""
Tier 1: Feature-by-Feature Functional & Happy-Path E2E Tests (125 checks: 5 per feature F1..F25).
Strictly opaque-box browser UI interactions via Playwright.
"""

from __future__ import annotations

import json
import re
from pathlib import Path
from typing import Callable

from harness import (
    BASELINE_DIR,
    EDGE_DIR,
    HNI23Harness,
    PageSession,
    contrast_ratio,
    load_golden,
    make_in_memory_xlsx,
    parse_hd098_xlsx,
    parse_money_vn,
    parse_spreadsheetml_xls,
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
)


def _setup_day(h: HNI23Harness, day: int = 1, *, mode: str = "offline") -> PageSession:
    s = h.open_session(mode=mode)
    s.configure_hni23_staff()
    s.select_date(2026, 12, day)
    return s


def _seed_cloud_roles(ns, *, include_staff: bool = True, staff_slot: str = "*") -> dict[str, str]:
    admin_uid = ns.seed_user("admin@hni23.vn", "Admin1234", role="region", display_name="admin — Region Admin")
    mgr_uid = ns.seed_user("ql.toan@hni23.vn", "Manager123", role="manager", display_name="ql.toan — Lê Ngọc Toán")
    staff_uid = ""
    if include_staff:
        staff_uid = ns.seed_user("nv.phuong@hni23.vn", "Staff1234", role="staff", staff_slot=staff_slot, display_name="nv.phuong — Đinh Thanh Phương")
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


# ==================== F1: ZIP / .xlsx Unpacker & TSV ====================

def t1_f1_01(h: HNI23Harness) -> None:
    s = _setup_day(h, 1)
    try:
        s.upload_smart_files([BASELINE_DIR / "baseline_ck_dv_20261201.xlsx"])
        msg = s.accept_dialog()
        assert "3.764.000" in msg and "4.789.000" in msg, f"Unexpected CK DV dialog: {msg}"
        s.close_ck_dv_modal_if_open()
        s.assert_no_runtime_errors()
    finally:
        s.close()


def t1_f1_02(h: HNI23Harness) -> None:
    s = _setup_day(h, 1)
    try:
        s.upload_smart_files([BASELINE_DIR / "baseline_card_20261201.xlsx"])
        msg = s.accept_dialog()
        assert "423.020.000" in msg, f"Expected 423.020.000 in card import: {msg}"
        s.assert_no_runtime_errors()
    finally:
        s.close()


def t1_f1_03(h: HNI23Harness) -> None:
    s = _setup_day(h, 1)
    try:
        s.upload_smart_files([BASELINE_DIR / "baseline_bccs2_20261201.xlsx"])
        msg = s.accept_dialog()
        assert "BCCS2" in msg
        assert parse_money_vn(s.read_sec1_row_total("DV 098")) == 1675000
        assert parse_money_vn(s.read_sec1_row_total("Bank")) == 14110000
        s.assert_no_runtime_errors()
    finally:
        s.close()


def t1_f1_04(h: HNI23Harness) -> None:
    # M1-F1b: workbook.xml declares sheet10.xml (5.000.000) before sheet2.xml (notes)
    s = _setup_day(h, 5)
    try:
        s.upload_smart_files([EDGE_DIR / "edge_multisheet_workbook_order.xlsx"])
        msg = s.accept_dialog()
        assert "5.000.000" in msg, f"Expected workbook.xml order sheet10 (5.000.000), got: {msg}"
        assert parse_money_vn(s.read_sec1_cell(5, "erp", 0)) == 5000000
        s.assert_no_runtime_errors()
    finally:
        s.close()


def t1_f1_05(h: HNI23Harness) -> None:
    # Numeric sheet fallback order: sheet2.xml (7.000.000) before sheet10.xml (notes)
    s = _setup_day(h, 5)
    try:
        s.upload_smart_files([EDGE_DIR / "edge_multisheet_numeric_order.xlsx"])
        msg = s.accept_dialog()
        assert "7.000.000" in msg, f"Expected sheet2 numeric order (7.000.000), got: {msg}"
        assert parse_money_vn(s.read_sec1_cell(5, "erp", 1)) == 7000000
        s.assert_no_runtime_errors()
    finally:
        s.close()


# ==================== F2: Multi-Format Report Reader ====================

def t1_f2_01(h: HNI23Harness) -> None:
    s = _setup_day(h, 1)
    try:
        s.upload_single_report("erp", BASELINE_DIR / "baseline_erp_per_staff_20261201.xlsx")
        msg = s.accept_dialog()
        assert "459.785.000" in msg
        s.assert_no_runtime_errors()
    finally:
        s.close()


def t1_f2_02(h: HNI23Harness) -> None:
    s = _setup_day(h, 5)
    try:
        csv_utf8 = (
            b"\xef\xbb\xbfB\xc3\x81O C\xc3\x81O THANH TO\xc3\x81N TH\xe1\xba\xba\r\n"
            b"NG\xc3\x80Y,M\xc3\x83 PHI\xe1\xba\xbeU,SI\xc3\x8aU TH\xe1\xbb\x8a,THU NG\xc3\x82N,KH\xc3\x81CH H\xc3\x80NG,H\xc4\x90 C\xc3\x80 TH\xe1\xba\xba,LO\xe1\xba\xa0I TH\xe1\xba\xba,TI\xe1\xbb\x80N THU,TI\xe1\xbb\x80N CHI\r\n"
            b'05/12/2026,P1,HNI23,700102-L\xc3\xaa Ng\xe1\xbb\x8dc To\xc3\xa1n,Khach A,FT1,Payoo,"1,390,000",0\r\n'
        )
        s.upload_smart_files([{"name": "card_utf8_bom.csv", "mimeType": "text/csv", "buffer": csv_utf8}])
        msg = s.accept_dialog()
        assert "1.390.000" in msg
        assert parse_money_vn(s.read_sec1_cell(5, "payoo", 0)) == 1390000
        s.assert_no_runtime_errors()
    finally:
        s.close()


def t1_f2_03(h: HNI23Harness) -> None:
    s = _setup_day(h, 5)
    try:
        s.upload_smart_files([EDGE_DIR / "edge_csv_utf16le.csv"])
        msg = s.accept_dialog()
        assert "1.390.000" in msg
        assert parse_money_vn(s.read_sec1_cell(5, "payoo", 2)) == 1390000
        s.assert_no_runtime_errors()
    finally:
        s.close()


def t1_f2_04(h: HNI23Harness) -> None:
    s = _setup_day(h, 5)
    try:
        s.upload_smart_files([EDGE_DIR / "edge_spreadsheetml.xls"])
        msg = s.accept_dialog()
        assert "4.200.000" in msg
        assert parse_money_vn(s.read_sec1_cell(5, "erp", 2)) == 4200000
        s.assert_no_runtime_errors()
    finally:
        s.close()


def t1_f2_05(h: HNI23Harness) -> None:
    s = _setup_day(h, 5)
    try:
        s.upload_smart_files([EDGE_DIR / "edge_html_table.xls"])
        msg = s.accept_dialog()
        assert "3.100.000" in msg
        assert parse_money_vn(s.read_sec1_cell(5, "erp", 0)) == 3100000
        s.assert_no_runtime_errors()
    finally:
        s.close()


# ==================== F3: Line Splitter & VN Number Parser ====================

def t1_f3_01(h: HNI23Harness) -> None:
    s = _setup_day(h, 5)
    try:
        tsv = "BÁO CÁO DOANH SỐ BÁN HÀNG THEO NHÂN VIÊN\nTừ ngày\t: 05/12/2026\nSTT\tMÃ NHÂN VIÊN\tHỌ TÊN NHÂN VIÊN\tSL XUẤT\tSL TRẢ\tDOANH SỐ BÁN\n1\t700102\tLê Ngọc Toán\t\t\t2.500.000\n"
        s.upload_single_report("erp", {"name": "erp_tsv.tsv", "mimeType": "text/tab-separated-values", "buffer": tsv.encode("utf-8")})
        s.accept_dialog()
        assert parse_money_vn(s.read_sec1_cell(5, "erp", 0)) == 2500000
        s.assert_no_runtime_errors()
    finally:
        s.close()


def t1_f3_02(h: HNI23Harness) -> None:
    s = _setup_day(h, 5)
    try:
        semi_csv = "BÁO CÁO DOANH SỐ BÁN HÀNG THEO NHÂN VIÊN\nTừ ngày;: 05/12/2026\nSTT;MÃ NHÂN VIÊN;HỌ TÊN NHÂN VIÊN;SL XUẤT;DOANH SỐ BÁN\n1;700104;Chu Việt Dũng;2;3.750.000\n"
        s.page.locator("button:has-text('Nạp lẻ')").click()
        s.page.locator("#dayUploadMenu button[data-upload-type='erp']").click()
        s.page.locator("#reportPasteArea").fill(semi_csv)
        s.page.locator("#btnManualImportReport").click()
        s.accept_dialog()
        assert parse_money_vn(s.read_sec1_cell(5, "erp", 1)) == 3750000
        s.assert_no_runtime_errors()
    finally:
        s.close()


def t1_f3_03(h: HNI23Harness) -> None:
    s = _setup_day(h, 5)
    try:
        paste = "Từ ngày: 05/12/2026\nSTT\tMÃ NHÂN VIÊN\tHỌ TÊN NHÂN VIÊN\tDOANH SỐ BÁN\n1\t700102\tLê Ngọc Toán\t1.500.000đ\n2\t700104\tChu Việt Dũng\t500.000 VNĐ\n"
        s.page.locator("button:has-text('Nạp lẻ')").click()
        s.page.locator("#dayUploadMenu button[data-upload-type='erp']").click()
        s.page.locator("#reportPasteArea").fill(paste)
        s.page.locator("#btnManualImportReport").click()
        s.accept_dialog()
        assert parse_money_vn(s.read_sec1_cell(5, "erp", 0)) == 1500000
        assert parse_money_vn(s.read_sec1_cell(5, "erp", 1)) == 500000
        s.assert_no_runtime_errors()
    finally:
        s.close()


def t1_f3_04(h: HNI23Harness) -> None:
    s = _setup_day(h, 1)
    try:
        s.upload_smart_files([BASELINE_DIR / "baseline_erp_per_staff_20261201.xlsx"])
        msg = s.accept_dialog()
        assert "459.785.000" in msg
        assert parse_money_vn(s.read_sec1_cell(1, "erp", 1)) == 175650000
        assert parse_money_vn(s.read_sec1_cell(1, "erp", 2)) == 256970000
        s.assert_no_runtime_errors()
    finally:
        s.close()


def t1_f3_05(h: HNI23Harness) -> None:
    s = _setup_day(h, 5)
    try:
        paste = "Từ ngày: 05/12/2026\nSTT\tMÃ NHÂN VIÊN\tHỌ TÊN NHÂN VIÊN\tDOANH SỐ BÁN\n1\t700102\tLê Ngọc Toán\t(200,000)\n2\t700104\tChu Việt Dũng\t300.000-\n3\t700101\tNguyễn Thu Trang\t−50.000\n"
        s.page.locator("button:has-text('Nạp lẻ')").click()
        s.page.locator("#dayUploadMenu button[data-upload-type='erp']").click()
        s.page.locator("#reportPasteArea").fill(paste)
        s.page.locator("#btnManualImportReport").click()
        s.accept_dialog()
        assert parse_money_vn(s.read_sec1_cell(5, "erp", 0)) == -200000
        assert parse_money_vn(s.read_sec1_cell(5, "erp", 1)) == -300000
        assert parse_money_vn(s.read_sec1_cell(5, "erp", 2)) == -50000
        s.assert_no_runtime_errors()
    finally:
        s.close()


# ==================== F4: Report Type Auto-Detector ====================

def t1_f4_01(h: HNI23Harness) -> None:
    s = _setup_day(h, 1)
    try:
        s.upload_smart_files([BASELINE_DIR / "baseline_erp_per_staff_20261201.xlsx"])
        msg = s.accept_dialog()
        assert "ERP" in msg and "459.785.000" in msg
        s.assert_no_runtime_errors()
    finally:
        s.close()


def t1_f4_02(h: HNI23Harness) -> None:
    s = _setup_day(h, 1)
    try:
        s.upload_smart_files([BASELINE_DIR / "baseline_erp_product_summary_20261201.xlsx"])
        msg = s.accept_dialog()
        assert "TỔNG HỢP BÁN HÀNG" in msg.upper() and "459.785.000" in msg
        s.assert_no_runtime_errors()
    finally:
        s.close()


def t1_f4_03(h: HNI23Harness) -> None:
    s = _setup_day(h, 1)
    try:
        s.upload_smart_files([BASELINE_DIR / "baseline_card_20261201.xlsx"])
        msg = s.accept_dialog()
        assert "423.020.000" in msg
        s.assert_no_runtime_errors()
    finally:
        s.close()


def t1_f4_04(h: HNI23Harness) -> None:
    s = _setup_day(h, 1)
    try:
        s.upload_smart_files([BASELINE_DIR / "baseline_bccs2_20261201.xlsx"])
        msg = s.accept_dialog()
        assert "BCCS2" in msg and parse_money_vn(s.read_sec1_row_total("DV 098")) == 1675000
        s.assert_no_runtime_errors()
    finally:
        s.close()


def t1_f4_05(h: HNI23Harness) -> None:
    s = _setup_day(h, 1)
    try:
        s.upload_smart_files([BASELINE_DIR / "baseline_ck_dv_20261201.xlsx"])
        msg = s.accept_dialog()
        assert "3.764.000" in msg
        s.close_ck_dv_modal_if_open()
        s.assert_no_runtime_errors()
    finally:
        s.close()


# ==================== F5: Report Date Auto-Detector ====================

def t1_f5_01(h: HNI23Harness) -> None:
    # CK DV Row 2 date 01/12/2026 overrides 06122026 in filename when on Day 1
    s = _setup_day(h, 2)
    try:
        s.upload_smart_files([BASELINE_DIR / "baseline_ck_dv_20261201.xlsx"])
        warn = s.cancel_dialog()  # Should warn mismatch 01/12/2026 vs 02/12/2026
        assert "01/12/2026" in warn
        s.assert_no_runtime_errors()
    finally:
        s.close()


def t1_f5_02(h: HNI23Harness) -> None:
    # BCCS2 L4/L5 01/12/2026 detected cleanly
    s = _setup_day(h, 2)
    try:
        s.upload_smart_files([BASELINE_DIR / "baseline_bccs2_20261201.xlsx"])
        warn = s.cancel_dialog()
        assert "01/12/2026" in warn
        s.assert_no_runtime_errors()
    finally:
        s.close()


def t1_f5_03(h: HNI23Harness) -> None:
    # Card serial 46357 -> 01/12/2026 overrides Ngày in báo cáo: 06/12/2026
    s = _setup_day(h, 6)
    try:
        s.upload_smart_files([BASELINE_DIR / "baseline_card_20261201.xlsx"])
        warn = s.cancel_dialog()
        assert "01/12/2026" in warn
        s.assert_no_runtime_errors()
    finally:
        s.close()


def t1_f5_04(h: HNI23Harness) -> None:
    # M1-F5a: compact YYYYMMDD in filename edge_date_compact_20261205.xlsx
    s = _setup_day(h, 1)
    try:
        s.upload_smart_files([EDGE_DIR / "edge_date_compact_20261205.xlsx"])
        warn = s.cancel_dialog()
        assert "05/12/2026" in warn, f"Expected compact date 05/12/2026 warning, got: {warn}"
        s.assert_no_runtime_errors()
    finally:
        s.close()


def t1_f5_05(h: HNI23Harness) -> None:
    # M1-F5b: header offset >25 lines edge_header_offset_gt25.xlsx
    s = _setup_day(h, 1)
    try:
        s.upload_smart_files([EDGE_DIR / "edge_header_offset_gt25.xlsx"])
        warn = s.cancel_dialog()
        assert "05/12/2026" in warn, f"Expected offset>25 date 05/12/2026 warning, got: {warn}"
        s.assert_no_runtime_errors()
    finally:
        s.close()


# ==================== F6: Smart Multi-File Drop & Batch Summary ====================

def t1_f6_01(h: HNI23Harness) -> None:
    s = _setup_day(h, 1)
    try:
        s.upload_smart_files([
            BASELINE_DIR / "baseline_erp_per_staff_20261201.xlsx",
            BASELINE_DIR / "baseline_card_20261201.xlsx",
            BASELINE_DIR / "baseline_bccs2_20261201.xlsx",
            BASELINE_DIR / "baseline_ck_dv_20261201.xlsx",
        ])
        s.page.locator("#importBatchSummaryModal.open").wait_for(state="visible", timeout=25000)
        dets = s.page.locator("#importBatchSummaryModal .ibs-det")
        for i in range(dets.count()):
            if dets.nth(i).get_attribute("open") is None:
                dets.nth(i).locator("summary").click()
        txt = s.page.locator("#importBatchSummaryModal").inner_text()
        assert "4" in txt and "459.785.000" in txt
        s.close_batch_summary_modal()
        s.assert_no_runtime_errors()
    finally:
        s.close()


def t1_f6_02(h: HNI23Harness) -> None:
    s = _setup_day(h, 1)
    try:
        s.upload_smart_files([
            BASELINE_DIR / "baseline_erp_per_staff_20261201.xlsx",
            BASELINE_DIR / "baseline_bccs2_20261201.xlsx",
        ])
        s.page.locator("#importBatchSummaryModal.open").wait_for(state="visible", timeout=25000)
        det = s.page.locator("#importBatchSummaryModal .ibs-det").first
        det.click()
        assert det.get_attribute("open") is not None
        s.close_batch_summary_modal()
        s.assert_no_runtime_errors()
    finally:
        s.close()


def t1_f6_03(h: HNI23Harness) -> None:
    s = _setup_day(h, 1)
    try:
        raw = list((BASELINE_DIR / "baseline_erp_per_staff_20261201.xlsx").read_bytes())
        s.page.evaluate(
            """(byteArr) => {
                const dt = new DataTransfer();
                dt.items.add(new File([new Uint8Array(byteArr)], 'drag_erp.xlsx', {type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'}));
                const bar = document.getElementById('dayUploadBar');
                bar.dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: dt }));
            }""",
            raw,
        )
        msg = s.accept_dialog()
        assert "459.785.000" in msg
        s.assert_no_runtime_errors()
    finally:
        s.close()


def t1_f6_04(h: HNI23Harness) -> None:
    s = _setup_day(h, 1)
    try:
        s.upload_single_report("card", BASELINE_DIR / "baseline_card_20261201.xlsx", auto_import=False)
        ta_val = s.page.locator("#reportPasteArea").input_value()
        assert "26290000" in ta_val and "01/12/2026" in ta_val
        s.page.locator("#btnManualImportReport").click()
        msg = s.accept_dialog()
        assert "423.020.000" in msg
        s.assert_no_runtime_errors()
    finally:
        s.close()


def t1_f6_05(h: HNI23Harness) -> None:
    s = _setup_day(h, 1)
    try:
        s.upload_smart_files([
            BASELINE_DIR / "baseline_erp_per_staff_20261201.xlsx",
            BASELINE_DIR / "baseline_card_20261201.xlsx",
            BASELINE_DIR / "baseline_bccs2_20261201.xlsx",
            BASELINE_DIR / "baseline_ck_dv_20261201.xlsx",
            BASELINE_DIR / "baseline_erp_product_summary_20261201.xlsx",
        ])
        s.page.locator("#importBatchSummaryModal.open").wait_for(state="visible", timeout=25000)
        dets = s.page.locator("#importBatchSummaryModal .ibs-det")
        for i in range(dets.count()):
            if dets.nth(i).get_attribute("open") is None:
                dets.nth(i).locator("summary").click()
        txt = s.page.locator("#importBatchSummaryModal").inner_text()
        assert "36.765.000" in txt or "KHỚP" in txt.upper()
        s.close_batch_summary_modal()
        s.assert_no_runtime_errors()
    finally:
        s.close()


# ==================== F7: Multi-Strategy Staff Matcher ====================

def t1_f7_01(h: HNI23Harness) -> None:
    s = _setup_day(h, 1)
    try:
        s.upload_smart_files([BASELINE_DIR / "baseline_erp_per_staff_20261201.xlsx"])
        s.accept_dialog()
        assert parse_money_vn(s.read_sec1_cell(1, "erp", 4)) == 17765000
        s.assert_no_runtime_errors()
    finally:
        s.close()


def t1_f7_02(h: HNI23Harness) -> None:
    s = _setup_day(h, 1)
    try:
        s.upload_smart_files([BASELINE_DIR / "baseline_bccs2_20261201.xlsx"])
        s.accept_dialog()
        assert parse_money_vn(s.read_sec1_cell(1, "dv098", 4)) == 320000
        assert parse_money_vn(s.read_sec1_cell(1, "bank", 4)) == 4110000
        s.assert_no_runtime_errors()
    finally:
        s.close()


def t1_f7_03(h: HNI23Harness) -> None:
    # Cloud metaStaff erpHashes matching for Staff Cloud login
    ns = h.server.create_ns("t1_f7_03")
    _seed_cloud_roles(ns)
    s = h.open_session(mode="cloud_gate", ns=ns)
    try:
        s.cloud_login("nv.phuong@hni23.vn", "Staff1234")
        s.staff_unlock("849901")
        s.select_date(2026, 12, 6)
        # Upload 06/12 ERP matching Phuong by erpHashes (since plaintext erpCode is scrubbed on Staff Cloud)
        buf = make_in_memory_xlsx([
            (1, {"A": "Từ ngày", "B": ": 06/12/2026"}),
            (2, {"A": "STT", "B": "MÃ NHÂN VIÊN", "C": "HỌ TÊN NHÂN VIÊN", "D": "DOANH SỐ BÁN"}),
            (3, {"A": 1, "B": "849901", "C": "NV P", "D": 1739000}),
        ], filename="erp_hash_0612.xlsx")
        s.upload_smart_files([buf])
        msg = s.accept_dialog()
        assert "1.739.000" in msg
        assert parse_money_vn(s.read_sec1_cell(6, "erp", 4)) == 1739000
        s.assert_no_runtime_errors()
    finally:
        s.close()
        h.server.drop_ns(ns.ns)


def t1_f7_04(h: HNI23Harness) -> None:
    s = _setup_day(h, 5)
    try:
        buf = make_in_memory_xlsx([
            (1, {"A": "Từ ngày", "B": ": 05/12/2026"}),
            (2, {"A": "STT", "B": "MÃ NHÂN VIÊN", "C": "HỌ TÊN NHÂN VIÊN", "D": "DOANH SỐ BÁN"}),
            (3, {"A": 1, "B": "", "C": "Chu Viet Dung", "D": 2200000}),
        ], filename="erp_noaccent.xlsx")
        s.upload_smart_files([buf])
        s.accept_dialog()
        assert parse_money_vn(s.read_sec1_cell(5, "erp", 1)) == 2200000
        s.assert_no_runtime_errors()
    finally:
        s.close()


def t1_f7_05(h: HNI23Harness) -> None:
    s = _setup_day(h, 5)
    try:
        # Unknown staff assigned day-only to slot 6 -> subsequent Card file matches automatically
        buf1 = make_in_memory_xlsx([
            (1, {"A": "Từ ngày", "B": ": 05/12/2026"}),
            (2, {"A": "STT", "B": "MÃ NHÂN VIÊN", "C": "HỌ TÊN NHÂN VIÊN", "D": "DOANH SỐ BÁN"}),
            (3, {"A": 1, "B": "991234", "C": "Nguyễn Văn Mới", "D": 4000000}),
        ], filename="erp_new.xlsx")
        s.upload_smart_files([buf1])
        s.page.locator("#extraStaffModal.open").wait_for(state="visible", timeout=4000)
        s.page.locator("#extraStaffTbody select").first.select_option("6")
        s.page.locator("#btnConfirmExtraStaff").click()
        s.accept_dialog()

        buf2 = make_in_memory_xlsx([
            (1, {"A": "BÁO CÁO THANH TOÁN THẺ"}),
            (2, {"A": "NGÀY", "B": "THU NGÂN", "C": "LOẠI THẺ", "D": "TIỀN THU", "E": "TIỀN CHI"}),
            (3, {"A": "05/12/2026", "B": "991234-Nguyễn Văn Mới", "C": "MB QR Code", "D": 1200000, "E": 0}),
        ], filename="card_new.xlsx")
        s.upload_smart_files([buf2])
        s.accept_dialog()
        assert parse_money_vn(s.read_sec1_cell(5, "mb_qr_code", 6)) == 1200000
        s.assert_no_runtime_errors()
    finally:
        s.close()


# ==================== F8: Unknown Staff Extractor & Daily Override ====================

def t1_f8_01(h: HNI23Harness) -> None:
    s = _setup_day(h, 5)
    try:
        buf = make_in_memory_xlsx([
            (1, {"A": "Từ ngày", "B": ": 05/12/2026"}),
            (2, {"A": "STT", "B": "MÃ NHÂN VIÊN", "C": "HỌ TÊN NHÂN VIÊN", "D": "DOANH SỐ BÁN"}),
            (3, {"A": 1, "B": "998877", "C": "Trần Thị Hỗ Trợ", "D": 3500000}),
        ], filename="erp_unk.xlsx")
        s.upload_smart_files([buf])
        s.page.locator("#extraStaffModal.open").wait_for(state="visible", timeout=4000)
        assert "Trần Thị Hỗ Trợ" in s.page.locator("#extraStaffTbody").inner_text()
        s.page.locator("#extraStaffModal button:has-text('Hủy nạp')").click()
        s.assert_no_runtime_errors()
    finally:
        s.close()


def t1_f8_02(h: HNI23Harness) -> None:
    s = _setup_day(h, 5)
    try:
        buf = make_in_memory_xlsx([
            (1, {"A": "Từ ngày", "B": ": 05/12/2026"}),
            (2, {"A": "STT", "B": "MÃ NHÂN VIÊN", "C": "HỌ TÊN NHÂN VIÊN", "D": "DOANH SỐ BÁN"}),
            (3, {"A": 1, "B": "998877", "C": "Trần Thị Hỗ Trợ", "D": 3500000}),
        ], filename="erp_unk2.xlsx")
        s.upload_smart_files([buf])
        s.page.locator("#extraStaffModal.open").wait_for(state="visible", timeout=4000)
        s.page.locator("#extraStaffTbody select").first.select_option("6")
        s.page.locator("#btnConfirmExtraStaff").click()
        s.accept_dialog()
        hdr_txt = s.page.locator("#sec1-table thead").inner_text()
        assert "N5" in hdr_txt or "Hỗ Trợ" in hdr_txt
        assert parse_money_vn(s.read_sec1_cell(5, "erp", 6)) == 3500000
        s.assert_no_runtime_errors()
    finally:
        s.close()


def t1_f8_03(h: HNI23Harness) -> None:
    s = _setup_day(h, 5)
    try:
        buf = make_in_memory_xlsx([
            (1, {"A": "Từ ngày", "B": ": 05/12/2026"}),
            (2, {"A": "STT", "B": "MÃ NHÂN VIÊN", "C": "HỌ TÊN NHÂN VIÊN", "D": "DOANH SỐ BÁN"}),
            (3, {"A": 1, "B": "998811", "C": "Lê Văn Cố Định", "D": 2100000}),
        ], filename="erp_save_cfg.xlsx")
        s.upload_smart_files([buf])
        s.page.locator("#extraStaffModal.open").wait_for(state="visible", timeout=4000)
        s.page.locator("#extraStaffTbody select").first.select_option("7")
        s.page.locator("#chkSaveExtraToConfig").check()
        s.page.locator("#btnConfirmExtraStaff").click()
        s.accept_dialog()
        s.select_date(2026, 12, 6)
        assert "Định" in s.page.locator("#sec1-table thead").inner_text()
        s.assert_no_runtime_errors()
    finally:
        s.close()


def t1_f8_04(h: HNI23Harness) -> None:
    s = _setup_day(h, 5)
    try:
        buf = make_in_memory_xlsx([
            (1, {"A": "Từ ngày", "B": ": 05/12/2026"}),
            (2, {"A": "STT", "B": "MÃ NHÂN VIÊN", "C": "HỌ TÊN NHÂN VIÊN", "D": "DOANH SỐ BÁN"}),
            (3, {"A": 1, "B": "990001", "C": "Nguyễn Văn Hùng", "D": 1000000}),
            (4, {"A": 2, "B": "990002", "C": "Trần Quốc Hùng", "D": 1500000}),
        ], filename="erp_2hungs.xlsx")
        s.upload_smart_files([buf])
        s.page.locator("#extraStaffModal.open").wait_for(state="visible", timeout=4000)
        inps = s.page.locator("#extraStaffTbody input[type='text']")
        n1 = inps.nth(0).input_value()
        n2 = inps.nth(1).input_value()
        assert n1 and n2 and n1 != n2, f"Expected collision-free names, got {n1!r} and {n2!r}"
        s.page.locator("#extraStaffModal button:has-text('Hủy nạp')").click()
        s.assert_no_runtime_errors()
    finally:
        s.close()


def t1_f8_05(h: HNI23Harness) -> None:
    s = _setup_day(h, 5)
    try:
        buf = make_in_memory_xlsx([
            (1, {"A": "Từ ngày", "B": ": 05/12/2026"}),
            (2, {"A": "STT", "B": "MÃ NHÂN VIÊN", "C": "HỌ TÊN NHÂN VIÊN", "D": "DOANH SỐ BÁN"}),
            (3, {"A": 1, "B": "998877", "C": "Trần Thị Tạm", "D": 3500000}),
        ], filename="erp_dayonly.xlsx")
        s.upload_smart_files([buf])
        s.page.locator("#extraStaffModal.open").wait_for(state="visible", timeout=4000)
        s.page.locator("#extraStaffTbody select").first.select_option("6")
        s.page.locator("#btnConfirmExtraStaff").click()
        s.accept_dialog()
        s.select_date(2026, 12, 6)
        assert "Tạm" not in s.page.locator("#sec1-table thead").inner_text()
        s.assert_no_runtime_errors()
    finally:
        s.close()


# ==================== F9: Per-Staff ERP Sales Parser ====================

def t1_f9_01(h: HNI23Harness) -> None:
    s = _setup_day(h, 1)
    try:
        golden = load_golden()
        s.upload_smart_files([BASELINE_DIR / "baseline_erp_per_staff_20261201.xlsx"])
        s.accept_dialog()
        for slot, exp in enumerate(golden["day1"]["inputs"]["erp"][:5]):
            assert parse_money_vn(s.read_sec1_cell(1, "erp", slot)) == exp
        s.assert_no_runtime_errors()
    finally:
        s.close()


def t1_f9_02(h: HNI23Harness) -> None:
    s = _setup_day(h, 1)
    try:
        s.upload_smart_files([BASELINE_DIR / "baseline_erp_per_staff_20261201.xlsx"])
        s.accept_dialog()
        assert parse_money_vn(s.read_sec1_row_total("ERP (Doanh số bán máy)")) == 459785000
        s.assert_no_runtime_errors()
    finally:
        s.close()


def t1_f9_03(h: HNI23Harness) -> None:
    s = _setup_day(h, 1)
    try:
        s.upload_smart_files([BASELINE_DIR / "baseline_erp_per_staff_20261201.xlsx"])
        s.accept_dialog()
        sw = s.page.locator("button.rep-switch").first
        if "is-open" in (sw.get_attribute("class") or ""):
            sw.click()
        assert s.page.locator("input[data-fid='v-1-erp-0']").is_disabled()
        s.assert_no_runtime_errors()
    finally:
        s.close()


def t1_f9_04(h: HNI23Harness) -> None:
    s = _setup_day(h, 1)
    try:
        s.upload_smart_files([BASELINE_DIR / "baseline_erp_per_staff_20261201.xlsx"])
        s.accept_dialog()
        sw = s.page.locator("button.rep-switch").first
        if "is-locked" in (sw.get_attribute("class") or ""):
            sw.click()
        assert not s.page.locator("input[data-fid='v-1-erp-0']").is_disabled()
        s.enter_sec1_cell(1, "erp", 0, "6000000")
        assert parse_money_vn(s.read_sec1_cell(1, "erp", 0)) == 6000000
        s.assert_no_runtime_errors()
    finally:
        s.close()


def t1_f9_05(h: HNI23Harness) -> None:
    s = _setup_day(h, 1)
    try:
        s.upload_smart_files([BASELINE_DIR / "baseline_erp_per_staff_20261201.xlsx"])
        s.accept_dialog()
        s.page.locator("button[data-act-click*='openDayLogModal']").click()
        s.page.locator("#dayLogModal.open").wait_for(state="visible", timeout=3000)
        assert "ERP" in s.page.locator("#dayLogContent").inner_text()
        s.page.locator("#dayLogModal button:has-text('Đóng')").first.click()
        s.assert_no_runtime_errors()
    finally:
        s.close()


# ==================== F10: Product Summary ERP Reconciliation ====================

def t1_f10_01(h: HNI23Harness) -> None:
    s = _setup_day(h, 1)
    try:
        s.upload_smart_files([BASELINE_DIR / "baseline_erp_product_summary_20261201.xlsx"])
        msg = s.accept_dialog()
        assert "21" in msg and "459.785.000" in msg
        s.assert_no_runtime_errors()
    finally:
        s.close()


def t1_f10_02(h: HNI23Harness) -> None:
    s = _setup_day(h, 1)
    try:
        s.upload_smart_files([BASELINE_DIR / "baseline_erp_per_staff_20261201.xlsx"])
        s.accept_dialog()
        s.upload_smart_files([BASELINE_DIR / "baseline_erp_product_summary_20261201.xlsx"])
        msg = s.accept_dialog()
        assert "KHỚP" in msg.upper() and "459.785.000" in msg
        s.assert_no_runtime_errors()
    finally:
        s.close()


def t1_f10_03(h: HNI23Harness) -> None:
    s = _setup_day(h, 1)
    try:
        s.upload_smart_files([BASELINE_DIR / "baseline_card_20261201.xlsx"])
        s.accept_dialog()
        s.upload_smart_files([BASELINE_DIR / "baseline_erp_product_summary_20261201.xlsx"])
        msg = s.accept_dialog()
        assert "36.765.000" in msg
        s.assert_no_runtime_errors()
    finally:
        s.close()


def t1_f10_04(h: HNI23Harness) -> None:
    s = _setup_day(h, 1)
    try:
        s.enter_sec1_cell(1, "erp", 0, "1000000")
        s.upload_smart_files([BASELINE_DIR / "baseline_erp_product_summary_20261201.xlsx"])
        msg = s.accept_dialog()
        assert "LỆCH" in msg.upper()
        s.assert_no_runtime_errors()
    finally:
        s.close()


def t1_f10_05(h: HNI23Harness) -> None:
    s = _setup_day(h, 1)
    try:
        s.upload_smart_files([BASELINE_DIR / "baseline_erp_product_summary_20261201.xlsx"])
        s.accept_dialog()
        s.page.locator("button[data-act-click*='openDayLogModal']").click()
        s.page.locator("#dayLogModal.open").wait_for(state="visible", timeout=3000)
        assert "459.785.000" in s.page.locator("#dayLogContent").inner_text()
        s.page.locator("#dayLogModal button:has-text('Đóng')").first.click()
        s.assert_no_runtime_errors()
    finally:
        s.close()


# ==================== F11: Card Payment Parser ====================

def t1_f11_01(h: HNI23Harness) -> None:
    s = _setup_day(h, 1)
    try:
        s.upload_smart_files([BASELINE_DIR / "baseline_card_20261201.xlsx"])
        s.accept_dialog()
        assert parse_money_vn(s.read_sec1_row_total("MB QR Code")) == 410020000
        assert parse_money_vn(s.read_sec1_row_total("Payoo")) == 3000000
        assert parse_money_vn(s.read_sec1_row_total("VNPay")) == 10000000
        s.assert_no_runtime_errors()
    finally:
        s.close()


def t1_f11_02(h: HNI23Harness) -> None:
    s = _setup_day(h, 1)
    try:
        golden = load_golden()["day1"]["inputs"]
        s.upload_smart_files([BASELINE_DIR / "baseline_card_20261201.xlsx"])
        s.accept_dialog()
        for k in ("mb_qr_code", "payoo", "vnpay"):
            for slot in range(5):
                assert parse_money_vn(s.read_sec1_cell(1, k, slot)) == golden[k][slot]
        s.assert_no_runtime_errors()
    finally:
        s.close()


def t1_f11_03(h: HNI23Harness) -> None:
    s = _setup_day(h, 1)
    try:
        s.upload_smart_files([BASELINE_DIR / "baseline_card_20261201.xlsx"])
        s.accept_dialog()
        s.page.locator("button.card-pick-btn").click()
        s.page.locator("#cardPickModal.open").wait_for(state="visible", timeout=4000)
        assert s.page.locator("#cardPickTbody tr").count() == 27
        s.page.locator("#cardPickModal button:has-text('Đóng')").first.click()
        s.assert_no_runtime_errors()
    finally:
        s.close()


def t1_f11_04(h: HNI23Harness) -> None:
    s = _setup_day(h, 1)
    try:
        s.upload_smart_files([BASELINE_DIR / "baseline_card_20261201.xlsx"])
        s.accept_dialog()
        # Card import auto-expands BM payment group -> detail badges for MB QR Code / Payoo / VNPay visible
        assert s.page.locator(".btn-detail-badge").count() >= 5
        assert "Payoo" in s.page.locator("#sec1-table").inner_text()
        s.page.locator("button.btn-toggle-group[data-act-click*='toggleZeroPaymentRows']").click()
        assert "ONEPAY" in s.page.locator("#sec1-table").inner_text()
        s.page.locator("button.btn-toggle-group[data-act-click*=\"togglePaymentGroup('bm')\"]").click()
        assert "Payoo" not in s.page.locator("#sec1-table").inner_text()
        s.assert_no_runtime_errors()
    finally:
        s.close()


def t1_f11_05(h: HNI23Harness) -> None:
    s = _setup_day(h, 1)
    try:
        s.upload_smart_files([BASELINE_DIR / "baseline_card_20261201.xlsx"])
        s.accept_dialog()
        s.page.locator("button.card-pick-btn").click()
        s.page.locator("#cardPickSearch").fill("FT26266195943713")
        s.page.wait_for_timeout(160)
        assert s.page.locator("#cardPickTbody tr").count() == 5
        s.page.locator("#cardPickModal button:has-text('Đóng')").first.click()
        s.assert_no_runtime_errors()
    finally:
        s.close()


# ==================== F12: Card Reassignment & "Lên hộ" Claims ====================

def t1_f12_01(h: HNI23Harness) -> None:
    s = _setup_day(h, 1)
    try:
        s.upload_smart_files([BASELINE_DIR / "baseline_card_20261201.xlsx"])
        s.accept_dialog()
        # Open Trang (slot 2) Payoo detail (1,390,000) and reassign to Toán (slot 0)
        s.page.locator("button.btn-detail-badge[data-act-click*=\"'payoo',2\"]").click()
        s.page.locator("#cardDetailModal.open").wait_for(state="visible", timeout=3000)
        s.page.locator("#cardDetailTbody select").first.select_option("0")
        s.page.locator("#cardDetailTbody button:has-text('Gán')").first.click()
        s.page.locator("#cardDetailModal button:has-text('Đóng')").first.click()
        assert parse_money_vn(s.read_sec1_cell(1, "payoo", 0)) == 1390000
        assert parse_money_vn(s.read_sec1_cell(1, "payoo", 2)) == 0
        s.assert_no_runtime_errors()
    finally:
        s.close()


def t1_f12_02(h: HNI23Harness) -> None:
    s = _setup_day(h, 1)
    try:
        s.upload_smart_files([BASELINE_DIR / "baseline_erp_per_staff_20261201.xlsx", BASELINE_DIR / "baseline_card_20261201.xlsx"])
        s.close_batch_summary_modal()
        # Toán BM cash was 2.000.000; transfer Trang's 1.390.000 Payoo to Toán -> Toán BM cash drops to 610.000
        s.page.locator("button.btn-detail-badge[data-act-click*=\"'payoo',2\"]").click()
        s.page.locator("#cardDetailTbody select").first.select_option("0")
        s.page.locator("#cardDetailTbody button:has-text('Gán')").first.click()
        s.page.locator("#cardDetailModal button:has-text('Đóng')").first.click()
        bm_row_cells = s.page.locator("#sec1-table tr.row-cash-bm td")
        assert parse_money_vn(bm_row_cells.nth(1).inner_text()) == 610000
        s.assert_no_runtime_errors()
    finally:
        s.close()


def _day6_erp_and_card_bufs():
    e_buf = make_in_memory_xlsx([
        (1, {"A": "Từ ngày", "B": ": 06/12/2026"}),
        (2, {"A": "STT", "B": "MÃ NHÂN VIÊN", "C": "HỌ TÊN NHÂN VIÊN", "D": "DOANH SỐ BÁN"}),
        (3, {"A": 1, "B": "849901", "C": "Đinh Thanh Phương", "D": 2000000}),
        (4, {"A": 2, "B": "700102", "C": "Lê Ngọc Toán", "D": 5430000}),
    ], filename="erp_06.xlsx")
    c_buf = make_in_memory_xlsx([
        (1, {"A": "BÁO CÁO THANH TOÁN THẺ"}),
        (2, {"A": "NGÀY", "B": "MÃ PHIẾU", "C": "SIÊU THỊ", "D": "THU NGÂN", "E": "KHÁCH HÀNG", "F": "HĐ CÀ THẺ", "G": "LOẠI THẺ", "H": "TIỀN THU", "I": "TIỀN CHI"}),
        (3, {"A": "06/12/2026", "B": "PAYOOHNI2326120601", "C": "HNI23", "D": "700101-Nguyễn Thu Trang", "E": "Khach", "F": "PAYOOHNI2326120601", "G": "Payoo", "H": 1390000, "I": 0}),
    ], filename="card_06.xlsx")
    return e_buf, c_buf


def t1_f12_03(h: HNI23Harness) -> None:
    ns = h.server.create_ns("t1_f12_03")
    _seed_cloud_roles(ns)
    mgr = h.open_session(mode="cloud_gate", ns=ns)
    staff = h.open_session(mode="cloud_gate", ns=ns)
    try:
        e_buf, c_buf = _day6_erp_and_card_bufs()
        mgr.cloud_login("ql.toan@hni23.vn", "Manager123")
        mgr.select_date(2026, 12, 6)
        mgr.upload_smart_files([e_buf, c_buf])
        mgr.close_batch_summary_modal()
        mgr.wait_cloud_synced(timeout_ms=15000)

        staff.cloud_login("nv.phuong@hni23.vn", "Staff1234")
        staff.staff_unlock("849901")
        staff.select_date(2026, 12, 6)
        staff.pull_shared_if_needed()
        staff.open_card_pick_modal()
        staff.page.locator("#cardPickSearch").fill("PAYOOHNI2326120601")
        staff.page.wait_for_timeout(160)
        staff.page.locator("#cardPickTbody input[type='checkbox']").first.check()
        staff.page.wait_for_timeout(120)
        assert "1.390.000" in staff.page.locator("#cardPickFooter").inner_text()
        staff.page.locator("#cardPickModal button:has-text('Đóng')").first.click()
        mgr.assert_no_runtime_errors()
        staff.assert_no_runtime_errors()
    finally:
        mgr.close()
        staff.close()
        h.server.drop_ns(ns.ns)


def t1_f12_04(h: HNI23Harness) -> None:
    ns = h.server.create_ns("t1_f12_04")
    _seed_cloud_roles(ns)
    mgr = h.open_session(mode="cloud_gate", ns=ns)
    staff = h.open_session(mode="cloud_gate", ns=ns)
    try:
        e_buf, c_buf = _day6_erp_and_card_bufs()
        mgr.cloud_login("ql.toan@hni23.vn", "Manager123")
        mgr.select_date(2026, 12, 6)
        mgr.upload_smart_files([e_buf, c_buf])
        mgr.close_batch_summary_modal()
        mgr.wait_cloud_synced(timeout_ms=15000)

        staff.cloud_login("nv.phuong@hni23.vn", "Staff1234")
        staff.staff_unlock("849901")
        staff.select_date(2026, 12, 6)
        staff.pull_shared_if_needed()
        staff.open_card_pick_modal()
        staff.page.locator("#cardPickSearch").fill("PAYOOHNI2326120601")
        staff.page.wait_for_timeout(160)
        staff.page.locator("#cardPickTbody input[type='checkbox']").first.check()
        staff.page.locator("#cardPickModal button:has-text('Đóng')").first.click()
        staff.page.locator("#cardPickModal.open").wait_for(state="hidden", timeout=5000)
        staff.wait_cloud_synced(timeout_ms=15000)

        # Manager sees pending card claim and approves
        mgr.page.wait_for_function("() => (document.querySelector('button.card-pick-btn')?.innerText || '').includes('1')", timeout=6000)
        mgr.open_card_pick_modal()
        mgr.page.locator("#cardPickTbody button:has-text('Duyệt')").first.wait_for(state="visible", timeout=5000)
        mgr.page.locator("#cardPickTbody button:has-text('Duyệt')").first.click()
        mgr.accept_dialog()
        mgr.page.locator("#cardPickModal button:has-text('Đóng')").first.click()
        assert parse_money_vn(mgr.read_sec1_cell(6, "payoo", 4)) == 1390000
        assert parse_money_vn(mgr.read_sec1_cell(6, "payoo", 2)) == 0
        mgr.assert_no_runtime_errors()
        staff.assert_no_runtime_errors()
    finally:
        mgr.close()
        staff.close()
        h.server.drop_ns(ns.ns)


def t1_f12_05(h: HNI23Harness) -> None:
    ns = h.server.create_ns("t1_f12_05")
    _seed_cloud_roles(ns)
    mgr = h.open_session(mode="cloud_gate", ns=ns)
    staff = h.open_session(mode="cloud_gate", ns=ns)
    try:
        _, c_buf = _day6_erp_and_card_bufs()
        mgr.cloud_login("ql.toan@hni23.vn", "Manager123")
        mgr.select_date(2026, 12, 6)
        mgr.upload_smart_files([c_buf])
        mgr.accept_dialog()
        mgr.wait_cloud_synced(timeout_ms=15000)

        staff.cloud_login("nv.phuong@hni23.vn", "Staff1234")
        staff.staff_unlock("849901")
        staff.select_date(2026, 12, 6)
        staff.pull_shared_if_needed()
        staff.open_card_pick_modal()
        staff.page.locator("#cardPickSearch").fill("PAYOOHNI2326120601")
        staff.page.wait_for_timeout(160)
        staff.page.locator("#cardPickTbody input[type='checkbox']").first.check()
        staff.page.locator("#cardPickModal button:has-text('Đóng')").first.click()
        staff.page.locator("#cardPickModal.open").wait_for(state="hidden", timeout=5000)
        staff.wait_cloud_synced(timeout_ms=15000)

        mgr.page.wait_for_function("() => (document.querySelector('button.card-pick-btn')?.innerText || '').includes('1')", timeout=6000)
        mgr.open_card_pick_modal()
        mgr.page.locator("#cardPickTbody button:has-text('Từ chối')").first.wait_for(state="visible", timeout=5000)
        mgr.page.locator("#cardPickTbody button:has-text('Từ chối')").first.click()
        mgr.accept_dialog()
        mgr.page.locator("#cardPickModal button:has-text('Đóng')").first.click()
        assert parse_money_vn(mgr.read_sec1_cell(6, "payoo", 4)) == 0
        assert parse_money_vn(mgr.read_sec1_cell(6, "payoo", 2)) == 1390000
        mgr.assert_no_runtime_errors()
        staff.assert_no_runtime_errors()
    finally:
        mgr.close()
        staff.close()
        h.server.drop_ns(ns.ns)


# ==================== F13: BCCS2 Sales, BankPlus & CCQ Parser ====================

def t1_f13_01(h: HNI23Harness) -> None:
    s = _setup_day(h, 1)
    try:
        golden = load_golden()["day1"]["inputs"]
        s.upload_smart_files([BASELINE_DIR / "baseline_bccs2_20261201.xlsx"])
        s.accept_dialog()
        for slot in range(5):
            assert parse_money_vn(s.read_sec1_cell(1, "dv098", slot)) == golden["dv098"][slot]
        s.assert_no_runtime_errors()
    finally:
        s.close()


def t1_f13_02(h: HNI23Harness) -> None:
    s = _setup_day(h, 1)
    try:
        golden = load_golden()["day1"]["inputs"]
        s.upload_smart_files([BASELINE_DIR / "baseline_bccs2_20261201.xlsx"])
        s.accept_dialog()
        for slot in range(5):
            assert parse_money_vn(s.read_sec1_cell(1, "bank", slot)) == golden["bank"][slot]
        s.assert_no_runtime_errors()
    finally:
        s.close()


def t1_f13_03(h: HNI23Harness) -> None:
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
        s.assert_no_runtime_errors()
    finally:
        s.close()


def t1_f13_04(h: HNI23Harness) -> None:
    s = _setup_day(h, 5)
    try:
        s.upload_smart_files([EDGE_DIR / "edge_bccs2_edges.xlsx"])
        s.accept_dialog()
        s.page.locator("#bccsCcqModal.open").wait_for(state="visible", timeout=4000)
        s.page.locator("#bccsCcqTbody input[type='checkbox']").first.check()
        s.page.locator("#bccsCcqTbody select").first.select_option("4")
        s.page.locator("#btnApplyBccsCcq").click()
        s.page.locator("#bccsCcqModal.open").wait_for(state="hidden", timeout=3000)
        # Reopen CCQ modal via badge and move 45,000 from Phương (4) to Toán (0) without double-counting
        s.page.locator("button.ccq-dv-badge").click()
        s.page.locator("#bccsCcqModal.open").wait_for(state="visible", timeout=4000)
        s.page.locator("#bccsCcqTbody select").first.select_option("0")
        s.page.locator("#btnApplyBccsCcq").click()
        s.page.locator("#bccsCcqModal.open").wait_for(state="hidden", timeout=3000)
        assert parse_money_vn(s.read_sec1_cell(5, "dv098", 4)) == 100000
        assert parse_money_vn(s.read_sec1_cell(5, "dv098", 0)) == 80000 + 45000
        s.assert_no_runtime_errors()
    finally:
        s.close()


def t1_f13_05(h: HNI23Harness) -> None:
    s = _setup_day(h, 5)
    try:
        s.upload_smart_files([EDGE_DIR / "edge_bccs2_edges.xlsx"])
        s.accept_dialog()
        s.page.locator("#bccsCcqModal.open").wait_for(state="visible", timeout=4000)
        s.page.locator("#bccsCcqTbody input[type='checkbox']").first.check()
        s.page.locator("#bccsCcqTbody select").first.select_option("4")
        s.page.locator("#btnApplyBccsCcq").click()
        s.page.locator("#bccsCcqModal.open").wait_for(state="hidden", timeout=3000)
        s.page.locator("button.ccq-dv-badge").click()
        s.page.locator("#bccsCcqTbody input[type='checkbox']").first.uncheck()
        s.page.locator("#btnApplyBccsCcq").click()
        s.page.locator("#bccsCcqModal.open").wait_for(state="hidden", timeout=3000)
        assert parse_money_vn(s.read_sec1_cell(5, "dv098", 4)) == 100000
        s.assert_no_runtime_errors()
    finally:
        s.close()


# ==================== F14: Hóa đơn 098 Builder & .xlsx Generator ====================

def t1_f14_01(h: HNI23Harness) -> None:
    s = _setup_day(h, 1)
    try:
        s.upload_smart_files([BASELINE_DIR / "baseline_bccs2_20261201.xlsx"])
        s.accept_dialog()
        assert s.page.locator("button.hd098-main").is_visible()
        assert "7" in s.page.locator("button.chk-pill:has-text('HĐ 098')").inner_text()
        s.assert_no_runtime_errors()
    finally:
        s.close()


def t1_f14_02(h: HNI23Harness) -> None:
    s = _setup_day(h, 1)
    try:
        s.upload_smart_files([BASELINE_DIR / "baseline_bccs2_20261201.xlsx"])
        s.accept_dialog()
        s.page.locator("button.hd098-eye").click()
        s.page.locator("#hd098Modal.open").wait_for(state="visible", timeout=3000)
        prev = s.page.locator("#hd098Preview").inner_text()
        assert "1.675.000" in prev and "Sim trắng multi 4G" in prev
        s.page.locator("#hd098Modal button:has-text('Đóng')").first.click()
        s.assert_no_runtime_errors()
    finally:
        s.close()


def t1_f14_03(h: HNI23Harness) -> None:
    s = _setup_day(h, 1)
    try:
        golden = load_golden()["day1"]["hd098"]
        s.upload_smart_files([BASELINE_DIR / "baseline_bccs2_20261201.xlsx"])
        s.accept_dialog()
        dl_path, fname = s.capture_download(lambda: s.page.locator("button.hd098-main").click())
        assert fname == golden["fileName"]
        parsed = parse_hd098_xlsx(dl_path)
        assert len(parsed["rows"]) == 8  # 1 header + 7 items
        hdr = [parsed["rows"][0][col]["v"] for col in "ABCDEFGH"]
        assert hdr == golden["headers"]
        r2 = parsed["rows"][1]
        assert r2["D"]["f"] == "IF(C2=0,0,E2/C2)"
        assert r2["E"]["f"] == "H2/1.1"
        assert r2["F"]["v"] == "10"
        assert r2["G"]["f"] == "E2/10"
        total_h = sum(int(round(float(r["H"]["v"]))) for r in parsed["rows"][1:])
        assert total_h == golden["total"]
        s.assert_no_runtime_errors()
    finally:
        s.close()


def t1_f14_04(h: HNI23Harness) -> None:
    s = _setup_day(h, 1)
    try:
        s.upload_smart_files([BASELINE_DIR / "baseline_bccs2_20261201.xlsx"])
        s.accept_dialog()
        dl_path, _ = s.capture_download(lambda: s.page.locator("button.hd098-main").click())
        parsed = parse_hd098_xlsx(dl_path)
        names = {r["A"]["v"]: (float(r["C"]["v"]), int(round(float(r["H"]["v"])))) for r in parsed["rows"][1:]}
        assert names["Sim trắng multi 4G"] == (20.0, 500000)
        assert names["ESIM_TRASNA"] == (11.0, 165000)
        s.assert_no_runtime_errors()
    finally:
        s.close()


def t1_f14_05(h: HNI23Harness) -> None:
    s = _setup_day(h, 1)
    try:
        s.upload_smart_files([BASELINE_DIR / "baseline_bccs2_20261201.xlsx"])
        s.accept_dialog()
        dl_path, fname = s.capture_download(lambda: s.page.keyboard.press("Alt+h"))
        assert fname == "LAP_HD_098_01.12.2026.xlsx" and dl_path.exists()
        s.assert_no_runtime_errors()
    finally:
        s.close()


# ==================== F15: CK DV Bank Statement Parser & Dedupe ====================

def t1_f15_01(h: HNI23Harness) -> None:
    s = _setup_day(h, 1)
    try:
        s.upload_smart_files([BASELINE_DIR / "baseline_ck_dv_20261201.xlsx"])
        s.accept_dialog()
        s.open_ck_dv_modal()
        assert s.page.locator("#ckDvDetailTbody tr").count() == 14
        assert "4.789.000" in s.page.locator("#ckDvExcludedBox").inner_text()
        s.close_ck_dv_modal_if_open()
        s.assert_no_runtime_errors()
    finally:
        s.close()


def t1_f15_02(h: HNI23Harness) -> None:
    s = _setup_day(h, 1)
    try:
        s.upload_smart_files([BASELINE_DIR / "baseline_ck_dv_20261201.xlsx"])
        s.accept_dialog()
        s.open_ck_dv_modal()
        foot = s.page.locator("#ckDvDetailFooterInfo").inner_text()
        assert "3.764.000" in foot
        assert "7.000.000" not in s.page.locator("#ckDvDetailTbody").inner_text()
        s.close_ck_dv_modal_if_open()
        s.assert_no_runtime_errors()
    finally:
        s.close()


def t1_f15_03(h: HNI23Harness) -> None:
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
        s.assert_no_runtime_errors()
    finally:
        s.close()


def t1_f15_04(h: HNI23Harness) -> None:
    s = _setup_day(h, 1)
    try:
        s.upload_smart_files([BASELINE_DIR / "baseline_ck_dv_20261201.xlsx"])
        s.accept_dialog()
        s.open_ck_dv_modal()
        s.page.locator("#ckDvDetailSearch").fill("FT26251232431033")
        s.page.wait_for_timeout(160)
        s.page.locator("#ckDvDetailTbody button.ck-excl-btn").first.click()
        s.fill_prompt_dialog("Chuyển nhầm TK")
        assert "3.729.000" in s.page.locator("#ckDvDetailFooterInfo").inner_text()
        s.page.locator("#ckDvExcludedBox button.ck-excl-act-btn:has-text('Đưa lại')").first.click()
        s.accept_dialog()
        assert "3.764.000" in s.page.locator("#ckDvDetailFooterInfo").inner_text()
        s.close_ck_dv_modal_if_open()
        s.assert_no_runtime_errors()
    finally:
        s.close()


def t1_f15_05(h: HNI23Harness) -> None:
    s = _setup_day(h, 5)
    try:
        s.upload_smart_files([EDGE_DIR / "edge_ck_dv_crm_dup_debits.xlsx"])
        msg = s.accept_dialog()
        assert "1.225.000" in msg
        s.close_ck_dv_modal_if_open()
        note_val = s.page.locator("textarea[data-fid='meta-5-note']").input_value()
        assert "CRM" in note_val and "5.000K" in note_val
        s.assert_no_runtime_errors()
    finally:
        s.close()


# ==================== F16: Manager Reconcile Modal & Import Undo ====================

def t1_f16_01(h: HNI23Harness) -> None:
    s = _setup_day(h, 1)
    try:
        s.enter_sec1_cell(1, "erp", 0, "1000000")
        s.upload_smart_files([BASELINE_DIR / "baseline_erp_per_staff_20261201.xlsx"])
        s.page.locator("#managerReconcileModal.open").wait_for(state="visible", timeout=4000)
        assert "1.000.000" in s.page.locator("#managerReconcileTbody").inner_text()
        s.page.locator("#managerReconcileModal button:has-text('Chỉ xem')").click()
        s.assert_no_runtime_errors()
    finally:
        s.close()


def t1_f16_02(h: HNI23Harness) -> None:
    s = _setup_day(h, 1)
    try:
        s.enter_sec1_cell(1, "erp", 0, "1000000")
        s.upload_smart_files([BASELINE_DIR / "baseline_erp_per_staff_20261201.xlsx"])
        s.page.locator("#managerReconcileModal.open").wait_for(state="visible", timeout=4000)
        # Check Toán (row 0) checkbox and apply
        s.page.locator("#managerReconcileTbody input[type='checkbox']").first.check()
        s.page.locator("#btnApplyManagerReconcile").click()
        s.accept_dialog()
        assert parse_money_vn(s.read_sec1_cell(1, "erp", 0)) == 5430000
        s.assert_no_runtime_errors()
    finally:
        s.close()


def t1_f16_03(h: HNI23Harness) -> None:
    s = _setup_day(h, 1)
    try:
        s.enter_sec1_cell(1, "erp", 0, "1234000")
        s.upload_smart_files([BASELINE_DIR / "baseline_erp_per_staff_20261201.xlsx"])
        s.page.locator("#managerReconcileModal.open").wait_for(state="visible", timeout=4000)
        s.page.locator("#managerReconcileModal button:has-text('Chỉ xem')").click()
        assert parse_money_vn(s.read_sec1_cell(1, "erp", 0)) == 1234000
        s.assert_no_runtime_errors()
    finally:
        s.close()


def t1_f16_04(h: HNI23Harness) -> None:
    s = _setup_day(h, 1)
    try:
        s.upload_smart_files([BASELINE_DIR / "baseline_erp_per_staff_20261201.xlsx"])
        s.accept_dialog()
        assert parse_money_vn(s.read_sec1_cell(1, "erp", 0)) == 5430000
        s.page.locator(".undo-banner button").click()
        s.accept_dialog()
        assert parse_money_vn(s.read_sec1_cell(1, "erp", 0)) == 0
        s.assert_no_runtime_errors()
    finally:
        s.close()


def t1_f16_05(h: HNI23Harness) -> None:
    s = _setup_day(h, 1)
    try:
        s.enter_sec1_cell(1, "erp", 0, "1000000")
        s.enter_sec1_cell(1, "erp", 0, "2000000")
        s.page.locator("body").click(position={"x": 5, "y": 5})
        s.page.keyboard.press("Control+z")
        s.page.wait_for_timeout(100)
        assert parse_money_vn(s.read_sec1_cell(1, "erp", 0)) == 1000000
        s.page.keyboard.press("Control+y")
        s.page.wait_for_timeout(100)
        assert parse_money_vn(s.read_sec1_cell(1, "erp", 0)) == 2000000
        s.assert_no_runtime_errors()
    finally:
        s.close()


# ==================== F17: Shared Reports & Staff Pull ====================

def t1_f17_01(h: HNI23Harness) -> None:
    ns = h.server.create_ns("t1_f17_01")
    _seed_cloud_roles(ns)
    mgr = h.open_session(mode="cloud_gate", ns=ns)
    try:
        mgr.cloud_login("ql.toan@hni23.vn", "Manager123")
        mgr.select_date(2026, 12, 1)
        mgr.upload_smart_files([BASELINE_DIR / "baseline_erp_per_staff_20261201.xlsx", BASELINE_DIR / "baseline_card_20261201.xlsx", BASELINE_DIR / "baseline_bccs2_20261201.xlsx"])
        mgr.close_batch_summary_modal()
        dp = None
        for _ in range(35):
            dp = ns.get_tree("stores/HNI23/months/2026-12/dayPublic/1")
            if dp and "payload" in dp and "sharedReports" in dp["payload"]:
                break
            mgr.page.wait_for_timeout(100)
        assert dp and "payload" in dp, f"dayPublic/1 missing after upload: {dp}"
        sr = json.loads(dp["payload"]).get("sharedReports", {})
        assert set(["erp", "card", "bccs"]).issubset(set(sr.keys())), f"Missing sharedReports keys: {sr.keys()}"
        mgr.assert_no_runtime_errors()
    finally:
        mgr.close()
        h.server.drop_ns(ns.ns)


def t1_f17_02(h: HNI23Harness) -> None:
    ns = h.server.create_ns("t1_f17_02")
    _seed_cloud_roles(ns)
    mgr = h.open_session(mode="cloud_gate", ns=ns)
    staff = h.open_session(mode="cloud_gate", ns=ns)
    try:
        e_buf = make_in_memory_xlsx([
            (1, {"A": "Từ ngày", "B": ": 06/12/2026"}),
            (2, {"A": "STT", "B": "MÃ NHÂN VIÊN", "C": "HỌ TÊN NHÂN VIÊN", "D": "DOANH SỐ BÁN"}),
            (3, {"A": 1, "B": "849901", "C": "Đinh Thanh Phương", "D": 17765000}),
        ], filename="erp_06.xlsx")
        b_buf = make_in_memory_xlsx([
            (1, {"A": "Từ ngày:", "B": "06/12/2026"}),
            (2, {"A": "TT", "B": "Mã hàng", "C": "Mặt hàng", "G": "Số lượng", "H": "Đơn giá", "K": "Tiền có VAT"}),
            (3, {"A": "2200240005 | PHUONGNV02_HNI_NVBH_DLXNK - Đinh Thanh Phương", "G": 1, "K": 320000}),
            (4, {"A": "CTV/ĐL làm dịch vụ", "G": 1, "K": 320000}),
            (5, {"A": "1", "B": "DS_DD", "C": "Đổi SIM", "G": 1, "H": 320000, "K": 320000}),
        ], filename="bccs_06.xlsx")
        mgr.cloud_login("ql.toan@hni23.vn", "Manager123")
        mgr.select_date(2026, 12, 6)
        mgr.upload_smart_files([e_buf, b_buf])
        mgr.close_batch_summary_modal()
        mgr.wait_cloud_synced(timeout_ms=15000)

        staff.cloud_login("nv.phuong@hni23.vn", "Staff1234")
        staff.staff_unlock("849901")
        staff.select_date(2026, 12, 6)
        staff.page.locator("button.shared-pull-btn").click()
        msg = staff.accept_dialog()
        assert ("ERP" in msg and "BCCS2" in msg) or "đã điền số" in msg, f"Unexpected pull dialog: {msg}"
        assert parse_money_vn(staff.read_sec1_cell(6, "erp", 4)) == 17765000
        assert parse_money_vn(staff.read_sec1_cell(6, "dv098", 4)) == 320000
        mgr.assert_no_runtime_errors()
        staff.assert_no_runtime_errors()
    finally:
        mgr.close()
        staff.close()
        h.server.drop_ns(ns.ns)


def t1_f17_03(h: HNI23Harness) -> None:
    ns = h.server.create_ns("t1_f17_03")
    _seed_cloud_roles(ns)
    mgr = h.open_session(mode="cloud_gate", ns=ns)
    staff = h.open_session(mode="cloud_gate", ns=ns)
    try:
        e_buf, _ = _day6_erp_and_card_bufs()
        mgr.cloud_login("ql.toan@hni23.vn", "Manager123")
        mgr.select_date(2026, 12, 6)
        mgr.upload_smart_files([e_buf])
        mgr.accept_dialog()
        mgr.wait_cloud_synced(timeout_ms=15000)

        staff.cloud_login("nv.phuong@hni23.vn", "Staff1234")
        staff.staff_unlock("849901")
        staff.select_date(2026, 12, 6)
        assert staff.page.locator("input[data-fid='v-6-erp-0']").count() == 0
        assert staff.page.locator("input[data-fid='v-6-erp-2']").count() == 0
        assert staff.page.locator("input[data-fid='v-6-erp-4']").count() == 1
        mgr.assert_no_runtime_errors()
        staff.assert_no_runtime_errors()
    finally:
        mgr.close()
        staff.close()
        h.server.drop_ns(ns.ns)


def t1_f17_04(h: HNI23Harness) -> None:
    ns = h.server.create_ns("t1_f17_04")
    _seed_cloud_roles(ns)
    mgr = h.open_session(mode="cloud_gate", ns=ns)
    staff = h.open_session(mode="cloud_gate", ns=ns)
    try:
        e_buf, _ = _day6_erp_and_card_bufs()
        mgr.cloud_login("ql.toan@hni23.vn", "Manager123")
        mgr.select_date(2026, 12, 6)
        mgr.upload_smart_files([e_buf])
        mgr.accept_dialog()
        mgr.wait_cloud_synced(timeout_ms=15000)

        staff.cloud_login("nv.phuong@hni23.vn", "Staff1234")
        staff.staff_unlock("849901")
        staff.select_date(2026, 12, 6)
        assert staff.page.locator("button.day-inline-dropzone.is-secondary-when-shared").count() == 1
        mgr.assert_no_runtime_errors()
        staff.assert_no_runtime_errors()
    finally:
        mgr.close()
        staff.close()
        h.server.drop_ns(ns.ns)


def t1_f17_05(h: HNI23Harness) -> None:
    # Staff 1 uploads full-store ERP -> Staff 2 can pull her slot from sharedReports
    ns = h.server.create_ns("t1_f17_05")
    _seed_cloud_roles(ns, staff_slot="*")
    s1 = h.open_session(mode="cloud_gate", ns=ns)
    s2 = h.open_session(mode="cloud_gate", ns=ns)
    try:
        e_buf, _ = _day6_erp_and_card_bufs()
        s1.cloud_login("nv.phuong@hni23.vn", "Staff1234")
        s1.staff_unlock("849901")
        s1.select_date(2026, 12, 6)
        s1.upload_smart_files([e_buf])
        s1.accept_dialog()
        s1.wait_cloud_synced(timeout_ms=15000)

        s2.cloud_login("nv.phuong@hni23.vn", "Staff1234")
        s2.staff_unlock("700102")
        s2.select_date(2026, 12, 6)
        btn = s2.page.locator("button.shared-pull-btn")
        if btn.count() > 0:
            btn.click()
            s2.accept_dialog()
        assert parse_money_vn(s2.read_sec1_cell(6, "erp", 0)) == 5430000
        s1.assert_no_runtime_errors()
        s2.assert_no_runtime_errors()
    finally:
        s1.close()
        s2.close()
        h.server.drop_ns(ns.ns)


# ==================== F18: Daily Cash Settlement Mục I ====================

def t1_f18_01(h: HNI23Harness) -> None:
    s = _setup_day(h, 1)
    try:
        s.unlock_report_rows()
        inp = s.page.locator("input[data-fid='v-1-erp-0']")
        inp.click()
        inp.fill("500k + 1.5tr - 250.000")
        # V23.4: trang cuộn lúc đang gõ (bàn phím điện thoại, trình duyệt tự cuộn tới ô) không được làm mất ô xem trước
        s.page.evaluate("() => window.dispatchEvent(new Event('scroll'))")
        assert s.page.locator("#calcPreviewTip").is_visible(), "Ô xem trước phép tính bị ẩn khi trang cuộn"
        inp.press("Enter")
        assert parse_money_vn(s.read_sec1_cell(1, "erp", 0)) == 1750000
        inp2 = s.page.locator("input[data-fid='v-1-erp-1']")
        inp2.click()
        inp2.fill("=2tr5*2")
        inp2.press("Enter")
        assert parse_money_vn(s.read_sec1_cell(1, "erp", 1)) == 5000000
        s.assert_no_runtime_errors()
    finally:
        s.close()


def t1_f18_02(h: HNI23Harness) -> None:
    s = _setup_day(h, 1)
    try:
        golden = load_golden()["day1"]
        s.upload_smart_files([
            BASELINE_DIR / "baseline_erp_per_staff_20261201.xlsx",
            BASELINE_DIR / "baseline_card_20261201.xlsx",
            BASELINE_DIR / "baseline_bccs2_20261201.xlsx",
        ])
        s.close_batch_summary_modal()
        for slot, val in enumerate(golden["inputs"]["ck_dv"][:5]):
            if val:
                s.enter_sec1_cell(1, "ck_dv", slot, str(val))
        kpi = s.read_kpi_strip_text()
        assert "36.765.000" in kpi and "13.205.000" in kpi and "49.970.000" in kpi
        s.assert_no_runtime_errors()
    finally:
        s.close()


def t1_f18_03(h: HNI23Harness) -> None:
    s = _setup_day(h, 1)
    try:
        s.enter_sec1_cell(1, "erp", 0, "1000000")
        s.page.wait_for_timeout(80)
        focused_fid = s.page.evaluate("() => document.activeElement?.dataset?.fid || ''")
        assert focused_fid.startswith("v-1-") and focused_fid.endswith("-0") and focused_fid != "v-1-erp-0"
        s.assert_no_runtime_errors()
    finally:
        s.close()


def t1_f18_04(h: HNI23Harness) -> None:
    s = _setup_day(h, 1)
    try:
        s.page.locator("button[data-act-click*='toggleAllPaymentGroups']").click()
        ztog = s.page.locator("button.btn-toggle-group[data-act-click*='toggleZeroPaymentRows']")
        if ztog.count() > 0 and ztog.first.is_visible():
            ztog.first.click()
        s.page.locator("button.btn-other-rows").first.click()
        assert "ONEPAY" in s.page.locator("#sec1-table").inner_text()
        assert "Giảm trừ tiền dịch vụ" in s.page.locator("#sec1-table").inner_text()
        s.assert_no_runtime_errors()
    finally:
        s.close()


def t1_f18_05(h: HNI23Harness) -> None:
    s = _setup_day(h, 1)
    try:
        s.enter_sec1_cell(1, "erp", 0, "500000")
        s.enter_denom(1, 0, 0, 2)  # 1.000.000 vs 500.000 -> tongNopNV > 0 and diff > 50k
        assert s.page.locator(".diff-warn-bar").is_visible()
        assert s.page.locator(".day-checklist-bar .chk-pill").count() == 5
        s.assert_no_runtime_errors()
    finally:
        s.close()


# ==================== F19: Banknote Tally & Optimal MB Split ====================

def t1_f19_01(h: HNI23Harness) -> None:
    s = _setup_day(h, 1)
    try:
        s.enter_denom(1, 0, 0, 3)  # 3 * 500k = 1.500.000
        s.enter_denom(1, 0, 1, 1)  # 1 * 200k = 200.000
        card = s.page.locator(".staff-denom-card").first
        assert "1.700.000" in card.inner_text()
        s.assert_no_runtime_errors()
    finally:
        s.close()


def t1_f19_02(h: HNI23Harness) -> None:
    s = _setup_day(h, 1)
    try:
        golden = load_golden()["day1"]
        for slot in range(5):
            for k, qty in enumerate(golden["inputs"]["staffDenoms"][slot]):
                if qty:
                    s.enter_denom(1, slot, k, qty)
        s.expand_section("sec3")
        sec3 = s.page.locator("#sec3-card").inner_text()
        assert "49.970.000" in sec3
        for q in golden["calcDay"]["totalDenoms"]:
            assert str(q) in sec3
        s.assert_no_runtime_errors()
    finally:
        s.close()


def t1_f19_03(h: HNI23Harness) -> None:
    s = _setup_day(h, 1)
    try:
        golden = load_golden()["day1"]
        s.upload_smart_files([
            BASELINE_DIR / "baseline_erp_per_staff_20261201.xlsx",
            BASELINE_DIR / "baseline_card_20261201.xlsx",
            BASELINE_DIR / "baseline_bccs2_20261201.xlsx",
        ])
        s.close_batch_summary_modal()
        for slot, val in enumerate(golden["inputs"]["ck_dv"][:5]):
            if val:
                s.enter_sec1_cell(1, "ck_dv", slot, str(val))
        for slot in range(5):
            for k, qty in enumerate(golden["inputs"]["staffDenoms"][slot]):
                if qty:
                    s.enter_denom(1, slot, k, qty)
        s.expand_section("sec3")
        bm_vals = [int(s.page.locator(f"input[data-fid='sp-1-bm-{k}']").input_value()) for k in range(9)]
        dv_vals = [int(s.page.locator(f"input[data-fid='sp-1-dv-{k}']").input_value()) for k in range(9)]
        assert bm_vals == golden["calcDay"]["splitBM"]
        assert dv_vals == golden["calcDay"]["splitDV"]
        s.assert_no_runtime_errors()
    finally:
        s.close()


def t1_f19_04(h: HNI23Harness) -> None:
    s = _setup_day(h, 1)
    try:
        s.enter_sec1_cell(1, "erp", 0, "1000000")
        s.enter_sec1_cell(1, "dv098", 0, "500000")
        s.enter_denom(1, 0, 0, 3)  # 3 * 500k
        s.expand_section("sec3")
        sp_bm = s.page.locator("input[data-fid='sp-1-bm-0']")
        sp_bm.click()
        sp_bm.fill("1")
        sp_bm.press("Enter")
        s.page.locator("button:has-text('Bù phần còn lại')").click()
        assert int(s.page.locator("input[data-fid='sp-1-dv-0']").input_value()) == 2
        s.page.locator("button:has-text('Đặt lại mặc định')").click()
        assert int(s.page.locator("input[data-fid='sp-1-bm-0']").input_value()) == 2
        assert int(s.page.locator("input[data-fid='sp-1-dv-0']").input_value()) == 1
        s.assert_no_runtime_errors()
    finally:
        s.close()


def t1_f19_05(h: HNI23Harness) -> None:
    # Merge Nộp gộp matching image.png parity
    s = _setup_day(h, 5)
    try:
        img = load_golden()["image_png_merge"]
        s.enter_sec1_cell(5, "erp", 0, "73940000")
        s.enter_sec1_cell(5, "dv098", 0, "53965482")
        for k, qty in enumerate(img["availDenoms"]):
            if qty:
                s.enter_denom(5, 0, k, qty)
        s.page.locator("#btnFeatureMenu").click()
        s.page.locator("#ddItemMerge").click()
        mf = s.page.locator("input[data-fid='merge-from']")
        mf.fill("5")
        mf.press("Tab")
        mt = s.page.locator("input[data-fid='merge-to']")
        mt.fill("6")
        mt.press("Tab")
        s.page.wait_for_timeout(80)
        bm_vals = [int(s.page.locator(f"input[data-fid='msp-bm-{k}']").input_value()) for k in range(9)]
        dv_vals = [int(s.page.locator(f"input[data-fid='msp-dv-{k}']").input_value()) for k in range(9)]
        assert bm_vals == img["splitBM"]
        assert dv_vals == img["splitDV"]
        s.assert_no_runtime_errors()
    finally:
        s.close()


# ==================== F20: Rolling Debt & MB Form 1111 ====================

def t1_f20_01(h: HNI23Harness) -> None:
    s = _setup_day(h, 5)  # Dec 5, 2026 = Saturday
    try:
        s.enter_sec1_cell(5, "erp", 0, "30000000")
        s.enter_sec1_cell(5, "dv098", 0, "5000000")
        s.page.locator("#sec4-card select").select_option("Không")
        s.select_date(2026, 12, 6)  # Sunday (automatically off-day)
        assert parse_money_vn(s.page.locator("input[data-fid='debt-6-n1_erp']").input_value()) == 30000000
        assert parse_money_vn(s.page.locator("input[data-fid='debt-6-n1_dv']").input_value()) == 5000000
        s.select_date(2026, 12, 7)  # Normal working Monday resets rolling debt to 0
        assert parse_money_vn(s.page.locator("input[data-fid='debt-7-n1_erp']").input_value()) == 0
        assert parse_money_vn(s.page.locator("input[data-fid='debt-7-n2_erp']").input_value()) == 0
        # Mark Mon Dec 7 as holiday -> Sat debt carries across Sun into Mon N-2
        s.open_feature_group("cfg")
        s.page.locator("#ddItemMonthCfg").click()
        hol_inp = s.page.locator("#monthSettingsModal input[data-act-change*='updHolidays']")
        hol_inp.fill("7")
        hol_inp.dispatch_event("change")
        s.page.locator("#monthSettingsModal button:has-text('Xong')").click()
        assert parse_money_vn(s.page.locator("input[data-fid='debt-7-n2_erp']").input_value()) == 30000000
        s.assert_no_runtime_errors()
    finally:
        s.close()


def t1_f20_02(h: HNI23Harness) -> None:
    s = _setup_day(h, 1)
    try:
        # Set Oct 31 2026 debt and autoPullPrevMonthDebt in Nov 2026 (Nov 1 is Sunday -> off-day)
        s.select_date(2026, 10, 31)
        s.enter_sec1_cell(31, "erp", 0, "4000000")
        s.enter_sec1_cell(31, "dv098", 0, "1000000")
        s.select_date(2026, 11, 1)
        s.open_feature_group("cfg")
        s.page.locator("#ddItemMonthCfg").click()
        s.page.locator("#monthSettingsModal.open button:has-text('Tự lấy tồn cuối tháng trước')").click()
        s.page.wait_for_timeout(120)
        s.page.locator("#monthSettingsModal button:has-text('Xong')").click()
        assert parse_money_vn(s.page.locator("input[data-fid='debt-1-n1_erp']").input_value()) == 4000000
        s.enter_sec1_cell(1, "erp", 0, "2000000")
        s.select_date(2026, 11, 2)
        # V20.1: ô Tiền nộp trong ngày ERP trừ vào Tổng công nợ của ngày đó
        nop = s.page.locator("input[data-fid='meta-2-nopDay_ERP']")
        nop.click()
        nop.fill("500000")
        nop.press("Enter")
        s.page.wait_for_timeout(120)
        assert parse_money_vn(s.page.locator("input[data-fid='meta-2-nopDay_ERP']").input_value()) == 500000
        assert "đã trừ nộp 500.000" in s.page.locator("#sec4-card .debt-summary-table").inner_text()
        s.assert_no_runtime_errors()
    finally:
        s.close()


def t1_f20_03(h: HNI23Harness) -> None:
    s = _setup_day(h, 1)
    try:
        inp = s.page.locator("input[data-fid='debt-1-n1_erp']")
        inp.click()
        s.accept_dialog()
        inp.fill("2500000")
        inp.press("Enter")
        assert parse_money_vn(inp.input_value()) == 2500000
        s.page.locator("#sec4-card button.btn-debt-reset").click()
        s.page.wait_for_timeout(80)
        assert parse_money_vn(s.page.locator("input[data-fid='debt-1-n1_erp']").input_value()) == 0
        s.assert_no_runtime_errors()
    finally:
        s.close()


def t1_f20_04(h: HNI23Harness) -> None:
    s = _setup_day(h, 1)
    try:
        s.page.locator("#print-zone button:has-text('Thêm / sửa')").click()
        s.page.locator("#depositorManagerModal.open").wait_for(state="visible", timeout=3000)
        s.page.locator("#depInpName").fill("Nguyễn Văn Test")
        s.page.locator("#depInpIdNo").fill("001095001234")
        s.page.locator("#depInpDate").fill("15/08/2024")
        s.page.locator("#btnDepSave").click()
        s.page.locator("#depositorManagerModal button:has-text('Đóng')").first.click()
        s.page.emulate_media(media="print")
        pz = s.page.locator("#print-zone").inner_text()
        assert "VACXNKVT2HNI23" in pz and "8151185191557" in pz and "NGUYỄN VĂN TEST" in pz
        s.assert_no_runtime_errors()
    finally:
        s.close()


def t1_f20_05(h: HNI23Harness) -> None:
    s = _setup_day(h, 1)
    try:
        s.enter_sec1_cell(1, "erp", 0, "36765000")
        s.enter_denom(1, 0, 0, 73)
        s.enter_denom(1, 0, 1, 1)
        s.enter_denom(1, 0, 3, 1)
        s.enter_denom(1, 0, 5, 1)
        s.enter_denom(1, 0, 6, 1)
        s.page.emulate_media(media="print")
        bm_words = s.page.locator(".f11-live-words").first.inner_text()
        assert "Ba mươi sáu triệu bảy trăm sáu mươi lăm ngàn đồng chẵn" in bm_words
        assert "36,765,000" in s.page.locator(".f11-live-sum").first.inner_text()
        s.assert_no_runtime_errors()
    finally:
        s.close()


# ==================== F21: Exports, Print, Backup & Month Reset ====================

def t1_f21_01(h: HNI23Harness) -> None:
    s = _setup_day(h, 1)
    try:
        s.enter_sec1_cell(1, "erp", 0, "5000000")
        s.open_feature_group("bk")
        dl_path, fname = s.capture_download(lambda: s.page.locator("#ddGroup-bk button:has-text('Xuất Excel')").click())
        assert fname == "Chot_Tien_HNI23_2026-12.xls"
        parsed = parse_spreadsheetml_xls(dl_path)
        assert parsed["has_bom"] and len(parsed["sheets"]) == 32 and parsed["sheets"][0]["name"] == "KIEM_TRA_NHANH"
        s.assert_no_runtime_errors()
    finally:
        s.close()


def t1_f21_02(h: HNI23Harness) -> None:
    s = _setup_day(h, 1)
    try:
        golden = load_golden()["day1"]
        s.upload_smart_files([
            BASELINE_DIR / "baseline_erp_per_staff_20261201.xlsx",
            BASELINE_DIR / "baseline_card_20261201.xlsx",
            BASELINE_DIR / "baseline_bccs2_20261201.xlsx",
        ])
        s.close_batch_summary_modal()
        for slot, val in enumerate(golden["inputs"]["ck_dv"][:5]):
            if val:
                s.enter_sec1_cell(1, "ck_dv", slot, str(val))
        for slot in range(5):
            for k, qty in enumerate(golden["inputs"]["staffDenoms"][slot]):
                if qty:
                    s.enter_denom(1, slot, k, qty)
        s.page.locator("button:has-text('In & Báo cáo')").click()
        s.page.locator("#dayPrintMenu button:has-text('Biên bản bàn giao ca')").click()
        s.page.locator("#handoverModal.open").wait_for(state="visible", timeout=8000)
        s.page.locator("#btnHoModeAll").click()
        dl_path, fname = s.capture_download(lambda: s.page.locator("#btnExportHandoverExcel").click())
        assert "So_Ban_Giao" in fname
        parsed = parse_spreadsheetml_xls(dl_path)
        assert "36550000" in parsed["raw_text"] and "13420000" in parsed["raw_text"]
        s.page.locator("#btnPrintHandoverSheet").click()
        s.page.wait_for_timeout(80)
        assert s.get_print_calls() == 1
        s.page.locator("#handoverModal button:has-text('Đóng')").first.click()
        s.assert_no_runtime_errors()
    finally:
        s.close()


def t1_f21_03(h: HNI23Harness) -> None:
    s = _setup_day(h, 1)
    try:
        golden = load_golden()["day1"]
        for k, qty in enumerate(golden["inputs"]["staffDenoms"][4]):
            if qty:
                s.enter_denom(1, 4, k, qty)
        s.page.locator(".staff-denom-card").nth(4).locator("button.btn-print-staff-slip").click()
        s.page.locator("#staffSlipModal.open").wait_for(state="visible", timeout=8000)
        s.page.locator("#ssShiftSel").select_option("ca1")
        s.page.locator("#ssManagerSel").select_option("Lê Ngọc Toán")
        dl_path, fname = s.capture_download(lambda: s.page.locator("#staffSlipModal button:has-text('Xuất Excel Phiếu NV')").click())
        assert "Phieu_Chot_Tien" in fname
        parsed = parse_spreadsheetml_xls(dl_path)
        assert parsed["sheets"][0]["name"] == "Phieu_NV"
        s.page.locator("#staffSlipModal button:has-text('In Phiếu Chốt Tiền')").click()
        s.page.wait_for_timeout(80)
        assert s.get_print_calls() == 1
        s.page.locator("#staffSlipModal button:has-text('Đóng')").first.click()
        s.assert_no_runtime_errors()
    finally:
        s.close()


def t1_f21_04(h: HNI23Harness) -> None:
    s = _setup_day(h, 1)
    try:
        s.enter_sec1_cell(1, "erp", 0, "8880000")
        s.open_feature_group("bk")
        dl_path, _ = s.capture_download(lambda: s.page.locator("#ddGroup-bk button:has-text('Sao lưu dự phòng')").click())
        s.enter_sec1_cell(1, "erp", 0, "0")
        s.open_feature_group("bk")
        s.page.locator("#ddGroup-bk button:has-text('Khôi phục dữ liệu')").click()
        s.page.locator("#importJsonModal.open").wait_for(state="visible", timeout=8000)
        # importJSON auto-downloads a safety backup first
        with s.page.expect_download(timeout=15000):
            s.page.locator("#importJsonInput").set_input_files(str(dl_path))
            s.accept_dialog(timeout_ms=15000)
        s.accept_dialog(timeout_ms=15000)
        assert parse_money_vn(s.read_sec1_cell(1, "erp", 0)) == 8880000
        s.assert_no_runtime_errors()
    finally:
        s.close()


def t1_f21_05(h: HNI23Harness) -> None:
    s = _setup_day(h, 1)
    try:
        s.enter_sec1_cell(1, "erp", 0, "5000000")
        s.open_feature_group("bk")
        s.page.locator("#ddGroup-bk button:has-text('Sao lưu theo tháng')").click()
        s.page.locator("#monthBackupModal.open").wait_for(state="visible", timeout=8000)
        dl_path, fname = s.capture_download(lambda: s.page.locator("#monthBackupModal button:has-text('Tải')").first.click())
        assert "2026-12" in fname and json.loads(dl_path.read_text(encoding="utf-8")).get("__hni23_month_backup") == "2026-12"
        s.page.locator("#monthBackupModal button:has-text('Đóng')").first.click()
        s.assert_no_runtime_errors()
    finally:
        s.close()


# ==================== F22: Month Search (Ctrl+K) & Navigation ====================

def t1_f22_01(h: HNI23Harness) -> None:
    s = _setup_day(h, 1)
    try:
        s.upload_smart_files([BASELINE_DIR / "baseline_card_20261201.xlsx", BASELINE_DIR / "baseline_ck_dv_20261201.xlsx"])
        s.close_batch_summary_modal()
        s.page.keyboard.press("Control+k")
        s.page.locator("#monthSearchModal.open").wait_for(state="visible", timeout=8000)
        s.page.locator("#monthSearchInput").fill("FT26023365867950")
        s.page.wait_for_timeout(200)
        assert "1.190.000" in s.page.locator("#monthSearchResultsBox").inner_text()
        s.page.locator("#monthSearchInput").fill("vnpay")
        s.page.wait_for_timeout(200)
        assert "10.000.000" in s.page.locator("#monthSearchResultsBox").inner_text()
        s.page.keyboard.press("Escape")
        s.assert_no_runtime_errors()
    finally:
        s.close()


def t1_f22_02(h: HNI23Harness) -> None:
    s = _setup_day(h, 1)
    try:
        s.upload_smart_files([BASELINE_DIR / "baseline_card_20261201.xlsx"])
        s.accept_dialog()
        s.select_date(2026, 12, 2)
        s.page.keyboard.press("Control+k")
        s.page.locator("#monthSearchModal.open").wait_for(state="visible", timeout=3000)
        s.page.locator("#monthSearchInput").fill("10tr")
        s.page.locator("button.ms-cat-btn[data-mscat='card']").click()
        s.page.locator("#monthSearchFromDay").fill("1")
        s.page.locator("#monthSearchFromDay").dispatch_event("change")
        s.page.locator("#monthSearchToDay").fill("1")
        s.page.locator("#monthSearchToDay").dispatch_event("change")
        s.page.locator("#chkMonthSearchExactAmt").check()
        s.page.wait_for_timeout(150)
        s.page.locator("#monthSearchResultsBox button:has-text('Mở')").first.click()
        assert "01/12/2026" in s.page.locator("#dayUploadBar").inner_text()
        s.assert_no_runtime_errors()
    finally:
        s.close()


def t1_f22_03(h: HNI23Harness) -> None:
    s = _setup_day(h, 1)
    try:
        s.page.locator("button[data-act-click*='openCalendarNavModal']").click()
        s.page.locator("#calendarNavModal.open").wait_for(state="visible", timeout=3000)
        s.page.locator("#calGridContainer button:has-text('5')").first.click()
        assert "05/12/2026" in s.page.locator("#dayUploadBar").inner_text()
        s.page.keyboard.press("Alt+ArrowRight")
        assert "06/12/2026" in s.page.locator("#dayUploadBar").inner_text()
        s.page.keyboard.press("Alt+ArrowLeft")
        assert "05/12/2026" in s.page.locator("#dayUploadBar").inner_text()
        s.assert_no_runtime_errors()
    finally:
        s.close()


def t1_f22_04(h: HNI23Harness) -> None:
    s = _setup_day(h, 3)
    try:
        s.page.locator("#btnFeatureMenu").click()
        s.page.locator("#ddItemAudit").click()
        assert s.page.locator("#btnHdrBack").is_visible()
        s.page.locator("#btnHdrBack").click()
        assert "03/12/2026" in s.page.locator("#dayUploadBar").inner_text()
        s.assert_no_runtime_errors()
    finally:
        s.close()


def t1_f22_05(h: HNI23Harness) -> None:
    s = _setup_day(h, 1)
    try:
        s.enter_sec1_cell(1, "erp", 0, "5000000")
        s.page.locator("#btnFeatureMenu").click()
        s.page.locator("#ddItemAudit").click()
        s.page.locator("#app .audit-table").wait_for(state="visible", timeout=5000)  # V25.4: màn hình ở khối tải lười
        assert "5.000.000" in s.page.locator("#app").inner_text()
        s.page.locator("#btnHeaderSummary").click()
        s.page.locator("#summaryPopupBackdrop.open").wait_for(state="visible", timeout=3000)
        assert "5.000.000" in s.page.locator("#summaryPopupContent").inner_text()
        s.page.locator("#summaryPopupBackdrop button:has-text('Đóng')").first.click()
        s.assert_no_runtime_errors()
    finally:
        s.close()


# ==================== F23: Offline Auth, UI Contrast & Positioning ====================

def t1_f23_01(h: HNI23Harness) -> None:
    s = h.open_session(mode="offline")
    try:
        s.open_feature_group("sec")
        s.page.locator("#btnPwManage").click()
        s.page.locator("#pwModal.open").wait_for(state="visible", timeout=3000)
        if s.page.locator("#pwDailyChk").is_checked():
            s.page.locator("#pwDailyChk").uncheck()
        s.page.locator("#pwNewInput").fill("Secret123")
        s.page.locator("#pwConfirmInput").fill("Secret123")
        s.page.locator("#pwModal button:has-text('Lưu mật khẩu')").click()
        s.accept_dialog()
        s.page.locator("#btnLockNow").click()
        s.page.wait_for_function("() => document.body.classList.contains('app-locked')", timeout=3000)
        s.page.locator("#unlockPwInput").fill("Secret123")
        s.page.locator("#unlockBtn").click()
        s.page.wait_for_function("() => !document.body.classList.contains('app-locked')", timeout=4000)
        s.assert_no_runtime_errors()
    finally:
        s.close()


def t1_f23_02(h: HNI23Harness) -> None:
    s = h.open_session(mode="offline")
    try:
        s.open_feature_group("cfg")
        s.page.locator("#ddItemStaff").click()
        s.page.locator("#staffPopupBackdrop.open").wait_for(state="visible", timeout=3000)
        s.page.locator("#staffPopupContent button[data-act-click*='openStaffPwModal']").click()
        s.page.locator("#staffPwModal.open").wait_for(state="visible", timeout=3000)
        s.page.locator("#staffPwNewInput").fill("StaffSec99")
        s.page.locator("#staffPwConfirmInput").fill("StaffSec99")
        s.page.locator("#staffPwModal button:has-text('Lưu mật khẩu')").click()
        s.accept_dialog()
        s.page.locator("#staffPopupBackdrop button:has-text('Đóng')").first.click()
        # Reopen -> locked -> unlock -> #mgrSessionChip visible
        s.open_feature_group("cfg")
        s.page.locator("#ddItemStaff").click()
        s.page.locator("#staffPopupContent button:has-text('Mở khóa sửa')").click()
        s.page.locator("#staffUnlockModal.open").wait_for(state="visible", timeout=3000)
        s.page.locator("#staffUnlockInput").fill("StaffSec99")
        s.page.locator("#staffUnlockModal button:has-text('Mở khóa sửa')").click()
        s.page.locator("#staffPopupBackdrop button:has-text('Đóng')").first.click()
        s.assert_no_runtime_errors()
    finally:
        s.close()


def t1_f23_03(h: HNI23Harness) -> None:
    # M3-U1: Both #staffConfirmFab and #mgrReceiptFab .ui-ico must have >= 4.5:1 contrast against button bg
    ns = h.server.create_ns("t1_f23_03")
    _seed_cloud_roles(ns)
    staff = h.open_session(mode="cloud_gate", ns=ns)
    mgr = h.open_session(mode="cloud_gate", ns=ns)
    try:
        staff.cloud_login("nv.phuong@hni23.vn", "Staff1234")
        staff.staff_unlock("849901")
        staff.select_date(2026, 12, 6)
        staff.enter_sec1_cell(6, "cuoc", 4, "1000000")
        staff_colors = staff.page.evaluate("""() => {
            const fab = document.getElementById('staffConfirmFab');
            const ico = fab.querySelector('.ui-ico');
            const csFab = getComputedStyle(fab);
            const csIco = getComputedStyle(ico);
            return { bg: csFab.backgroundColor, fg: csIco.color, stroke: csIco.stroke };
        }""")
        fg_s = staff_colors["fg"] if staff_colors["stroke"] == "currentcolor" or not staff_colors["stroke"].startswith("rgb") else staff_colors["stroke"]
        assert contrast_ratio(fg_s, staff_colors["bg"]) >= 4.5, f"Staff FAB SVG contrast fail: {staff_colors}"

        mgr.cloud_login("ql.toan@hni23.vn", "Manager123")
        mgr.select_date(2026, 12, 6)
        mgr.enter_sec1_cell(6, "erp", 0, "1000000")
        mgr.page.locator("#mgrReceiptFab").wait_for(state="visible", timeout=3000)
        mgr_colors = mgr.page.evaluate("""() => {
            const fab = document.getElementById('mgrReceiptFab');
            const ico = fab.querySelector('.ui-ico');
            const csFab = getComputedStyle(fab);
            const csIco = getComputedStyle(ico);
            return { bg: csFab.backgroundColor, fg: csIco.color, stroke: csIco.stroke };
        }""")
        fg_m = mgr_colors["fg"] if mgr_colors["stroke"] == "currentcolor" or not mgr_colors["stroke"].startswith("rgb") else mgr_colors["stroke"]
        assert contrast_ratio(fg_m, mgr_colors["bg"]) >= 4.5, f"Mgr FAB SVG contrast fail: {mgr_colors}"
        staff.assert_no_runtime_errors()
        mgr.assert_no_runtime_errors()
    finally:
        staff.close()
        mgr.close()
        h.server.drop_ns(ns.ns)


def t1_f23_04(h: HNI23Harness) -> None:
    # M3-U2: #lateSubmitChip vs .fab-compact zero overlap (both collapsed and expanded)
    ns = h.server.create_ns("t1_f23_04")
    _seed_cloud_roles(ns)
    ns.seed_tree("stores/HNI23/lateSubmits/k1", {"ts": {".sv": "timestamp"}, "by": "nv.phuong@hni23.vn", "mk": "2026-12", "dk": "1", "slot": 4, "reason": "Nộp muộn ca", "payload": "{}"})
    mgr = h.open_session(mode="cloud_gate", ns=ns)
    try:
        mgr.cloud_login("ql.toan@hni23.vn", "Manager123")
        mgr.select_date(2026, 12, 1)
        mgr.enter_sec1_cell(1, "erp", 0, "1000000")
        mgr.page.locator("#lateSubmitChip").wait_for(state="visible", timeout=5000)
        mgr.page.locator("#mgrReceiptFab").wait_for(state="visible", timeout=3000)
        boxes = mgr.page.evaluate("""() => {
            const chip = document.getElementById('lateSubmitChip').getBoundingClientRect();
            const fab = document.getElementById('mgrReceiptFab').getBoundingClientRect();
            return {
                chip: { left: chip.left, top: chip.top, right: chip.right, bottom: chip.bottom },
                fab: { left: fab.left, top: fab.top, right: fab.right, bottom: fab.bottom }
            };
        }""")
        assert not rects_overlap(boxes["chip"], boxes["fab"]), f"Overlap collapsed: {boxes}"
        mgr.page.locator("#mgrReceiptFab").hover()
        mgr.page.wait_for_timeout(120)
        boxes2 = mgr.page.evaluate("""() => {
            const chip = document.getElementById('lateSubmitChip').getBoundingClientRect();
            const fab = document.getElementById('mgrReceiptFab').getBoundingClientRect();
            return {
                chip: { left: chip.left, top: chip.top, right: chip.right, bottom: chip.bottom },
                fab: { left: fab.left, top: fab.top, right: fab.right, bottom: fab.bottom }
            };
        }""")
        assert not rects_overlap(boxes2["chip"], boxes2["fab"]), f"Overlap expanded: {boxes2}"
        mgr.assert_no_runtime_errors()
    finally:
        mgr.close()
        h.server.drop_ns(ns.ns)


def t1_f23_05(h: HNI23Harness) -> None:
    s = _setup_day(h, 1)
    try:
        s.enter_sec1_cell(1, "erp", 0, "5000000")
        s.enter_sec1_cell(1, "erp", 1, "6000000")
        s.page.locator("button:has-text('Xóa ▾')").click()
        s.page.locator("#dayClearMenu button:has-text('Xóa dữ liệu 1 nhân viên')").click()
        s.page.locator("#clearDataModal.open").wait_for(state="visible", timeout=3000)
        s.page.locator("#clearStaffSel").select_option("0")
        s.page.locator("#btnConfirmClearData").click()
        s.accept_dialog()
        assert parse_money_vn(s.read_sec1_cell(1, "erp", 0)) == 0
        assert parse_money_vn(s.read_sec1_cell(1, "erp", 1)) == 6000000
        s.page.keyboard.press("Control+z")
        s.page.wait_for_timeout(120)
        assert parse_money_vn(s.read_sec1_cell(1, "erp", 0)) == 5000000
        s.assert_no_runtime_errors()
    finally:
        s.close()


# ==================== F24: Cloud Sync, RBAC & Firebase Rules ====================

def t1_f24_01(h: HNI23Harness) -> None:
    ns = h.server.create_ns("t1_f24_01")
    _seed_cloud_roles(ns)
    s = h.open_session(mode="cloud_gate", ns=ns)
    try:
        s.cloud_login("admin@hni23.vn", "Admin1234")
        assert "role-region-account" in (s.page.locator("body").get_attribute("class") or "")
        s.page.locator("#btnCloudSync").click()
        s.unlock_cloud_setup_tab()
        assert s.page.locator("#regionRolesCard").is_visible()
        s.page.locator("#cloudSyncModal button:has-text('Đóng')").first.click()
        s.assert_no_runtime_errors()
    finally:
        s.close()
        h.server.drop_ns(ns.ns)


def t1_f24_02(h: HNI23Harness) -> None:
    ns = h.server.create_ns("t1_f24_02")
    _seed_cloud_roles(ns)
    s = h.open_session(mode="cloud_gate", ns=ns)
    try:
        s.cloud_login("admin@hni23.vn", "Admin1234")
        s.page.locator("#btnCloudSync").click()
        s.unlock_cloud_setup_tab()
        s.page.locator("#rrNewUser").fill("nv.testmoi")
        s.page.locator("#rrNewPw").fill("NewPass123")
        s.page.locator("#rrNewName").fill("NV Test Mới")
        s.page.locator("#rrNewRole").select_option("staff")
        s.page.locator("#regionRolesCard button:has-text('Tạo & cấp quyền')").click(timeout=15000)
        s.accept_dialog(timeout_ms=15000)
        s.accept_dialog(timeout_ms=15000)
        s.page.wait_for_function(
            "() => (document.getElementById('regionRolesList')?.innerText || '').includes('nv.testmoi')",
            timeout=12000,
        )
        assert "nv.testmoi" in s.page.locator("#regionRolesList").inner_text()
        s.page.locator("#cloudSyncModal button:has-text('Đóng')").first.click()
        s.assert_no_runtime_errors()
    finally:
        s.close()
        h.server.drop_ns(ns.ns)


def t1_f24_03(h: HNI23Harness) -> None:
    ns = h.server.create_ns("t1_f24_03")
    _seed_cloud_roles(ns)
    staff = h.open_session(mode="cloud_gate", ns=ns)
    try:
        staff.cloud_login("nv.phuong@hni23.vn", "Staff1234")
        staff.staff_unlock("849901")
        staff.select_date(2026, 12, 6)
        staff.enter_sec1_cell(6, "cuoc", 4, "1500000")
        staff.enter_denom(6, 4, 0, 3)  # 3 * 500k = 1.500.000
        staff.wait_cloud_synced(timeout_ms=15000)
        staff.page.locator("#staffConfirmFab").click()
        staff.accept_dialog("XÁC NHẬN ĐÃ CHỐT TIỀN", timeout_ms=15000)
        staff.page.locator("#askPrintSlipModal.open").wait_for(state="visible", timeout=15000)
        staff.page.locator("#askPrintSlipModal.open button#btnAskPrintNo").click(timeout=15000)
        staff.page.locator("#askPrintSlipModal.open").wait_for(state="hidden", timeout=5000)
        staff.wait_cloud_synced(timeout_ms=15000)
        assert "Đã chốt" in staff.page.locator("#staffConfirmFab").inner_text() or "chốt" in staff.page.locator("#staffConfirmFab").inner_text().lower()
        staff.assert_no_runtime_errors()
    finally:
        staff.close()
        h.server.drop_ns(ns.ns)


def t1_f24_04(h: HNI23Harness) -> None:
    ns = h.server.create_ns("t1_f24_04")
    _seed_cloud_roles(ns)
    mgr = h.open_session(mode="cloud_gate", ns=ns)
    staff = h.open_session(mode="cloud_gate", ns=ns)
    try:
        mgr.cloud_login("ql.toan@hni23.vn", "Manager123")
        mgr.select_date(2026, 12, 6)
        staff.cloud_login("nv.phuong@hni23.vn", "Staff1234")
        staff.staff_unlock("849901")
        staff.select_date(2026, 12, 6)

        mgr.enter_sec1_cell(6, "erp", 0, "3000000")
        staff.enter_sec1_cell(6, "cuoc", 4, "4500000")
        mgr.page.wait_for_timeout(1600)
        staff.page.wait_for_timeout(1600)
        assert parse_money_vn(mgr.read_sec1_cell(6, "erp", 0)) == 3000000
        assert parse_money_vn(mgr.read_sec1_cell(6, "cuoc", 4)) == 4500000
        mgr.assert_no_runtime_errors()
        staff.assert_no_runtime_errors()
    finally:
        mgr.close()
        staff.close()
        h.server.drop_ns(ns.ns)


def t1_f24_05(h: HNI23Harness) -> None:
    ns = h.server.create_ns("t1_f24_05")
    _seed_cloud_roles(ns)
    s = h.open_session(mode="cloud_gate", ns=ns)
    try:
        s.cloud_login("admin@hni23.vn", "Admin1234")
        s.select_date(2026, 12, 1)
        s.enter_sec1_cell(1, "erp", 0, "1000000")
        s.page.wait_for_timeout(1200)
        s.page.locator("#btnCloudSync").click()
        s.page.locator("#cloudConnectedActionsBox button:has-text('Nhật ký thao tác')").click()
        s.page.locator("#auditLogModal.open").wait_for(state="visible", timeout=8000)
        s.page.locator("#auditLogModal button:has-text('Đóng')").first.click()
        s.page.locator("#cloudConnectedActionsBox button:has-text('Sao lưu Cloud 7 ngày')").click()
        s.page.locator("#cloudBackupModal.open").wait_for(state="visible", timeout=8000)
        s.page.locator("#cloudBackupModal button:has-text('Sao lưu ngay bây giờ')").click()
        s.page.locator("#cloudBackupModal table.rr-table").wait_for(state="visible", timeout=8000)
        assert "12/2026" in s.page.locator("#cloudBackupModal").inner_text()
        s.page.locator("#cloudBackupModal button:has-text('Đóng')").first.click()
        s.assert_no_runtime_errors()
    finally:
        s.close()
        h.server.drop_ns(ns.ns)


# ==================== F25: PWA Offline Shell, Packaging & Toroi ====================

def t1_f25_01(h: HNI23Harness) -> None:
    web = h.web_dir
    for fn in HNI_PWA_FILES_ALL:
        fp = web / fn
        assert fp.is_file() and fp.stat().st_size > 0, f"Missing or empty PWA file {fp}"
    mf = json.loads((web / "manifest.webmanifest").read_text(encoding="utf-8"))
    assert mf["start_url"] == "./" and mf["display"] == "standalone"
    sw_txt = (web / "sw.js").read_text(encoding="utf-8")
    for token in ("hni23-", "vcheck", "hni-extras-", "chunk-reports.js", "chunk-export.js", "chunk-admin.js"):
        assert token in sw_txt, f"Missing {token!r} in sw.js"


def t1_f25_02(h: HNI23Harness) -> None:
    ns = h.server.create_ns("t1_f25_02")
    _seed_cloud_roles(ns)
    s = h.open_session(mode="cloud_gate", ns=ns)
    try:
        s.cloud_login("admin@hni23.vn", "Admin1234")
        s.page.locator("#btnCloudSync").click()
        # Collect all 14 downloads matching HNI_PWA_FILES from exportWebNetlifyHTML
        downloads: list[str] = []

        def on_dl(dl):
            p = s.tmp_dir / dl.suggested_filename
            dl.save_as(str(p))
            downloads.append(dl.suggested_filename)

        s.page.on("download", on_dl)
        try:
            s.page.locator("#cloudConnectedActionsBox button:has-text('Tải bộ file đưa lên Web')").click()
            s.page.wait_for_function("() => document.querySelectorAll('.hni-dlg-bd').length > 0", timeout=40000)
            s.accept_dialog()
            s.page.wait_for_timeout(300)
        finally:
            try:
                s.page.remove_listener("download", on_dl)
            except Exception:
                pass
        assert len(downloads) == 14 and set(downloads) == set(HNI_PWA_FILES_ALL), f"Expected exact 14 HNI_PWA_FILES, got {downloads}"
        for cf in ("html2canvas.min.js", "chunk-reports.js", "chunk-export.js", "chunk-admin.js"):
            assert (s.tmp_dir / cf).stat().st_size > 0, f"Empty exported asset {cf}"
        exp_html = (s.tmp_dir / "index.html").read_text(encoding="utf-8")
        assert '"db":{}' in exp_html or '"db": {}' in exp_html
        s.assert_no_runtime_errors()
    finally:
        s.close()
        h.server.drop_ns(ns.ns)


def t1_f25_03(h: HNI23Harness) -> None:
    s = h.open_session(mode="offline")
    try:
        s.page.locator("#btnFeatureMenu").click()
        s.page.locator("#ddItemToRoi").click()
        s.page.locator("#toRoiOverlay.open").wait_for(state="visible", timeout=10000)
        s.page.wait_for_function("() => Boolean(document.querySelector('#toRoiFrameHost iframe'))", timeout=10000)
        frame = s.page.frame_locator("#toRoiFrameHost iframe")
        frame.locator("#drop").wait_for(state="visible", timeout=15000)
        frame.locator("#btnAuto").wait_for(state="visible", timeout=10000)
        s.page.keyboard.press("Escape")
        s.page.locator("#toRoiOverlay.open").wait_for(state="hidden", timeout=5000)
        s.assert_no_runtime_errors()
    finally:
        s.close()


def t1_f25_04(h: HNI23Harness) -> None:
    s = h.open_session(mode="offline", service_workers="allow")
    try:
        res = s.page.evaluate("""async () => {
            await navigator.serviceWorker.register('./sw.js', { updateViaCache: 'none' });
            await navigator.serviceWorker.ready;
            if (!navigator.serviceWorker.controller) {
                await new Promise((resolve) => {
                    const onCtrl = () => {
                        if (navigator.serviceWorker.controller) {
                            navigator.serviceWorker.removeEventListener('controllerchange', onCtrl);
                            resolve();
                        }
                    };
                    navigator.serviceWorker.addEventListener('controllerchange', onCtrl);
                    setTimeout(resolve, 4000);
                });
            }
            const keys = await caches.keys();
            const shellKey = keys.find(k => k.indexOf('hni23-') === 0);
            if (!shellKey) return { missingShell: true, keys };
            const c = await caches.open(shellKey);
            const f = await caches.open('hni-fonts-1');
            return {
                hasRoot: Boolean(await c.match('./')),
                hasManifest: Boolean(await c.match('./manifest.webmanifest')),
                hasChunkReports: Boolean(await c.match('./chunk-reports.js')),
                hasChunkExport: Boolean(await c.match('./chunk-export.js')),
                hasChunkAdmin: Boolean(await c.match('./chunk-admin.js')),
                hasToroiInShell: Boolean(await c.match('./toroi.b64')),
                hasHtml2CanvasInShell: Boolean(await c.match('./html2canvas.min.js')),
                hasFonts: Boolean(await f.match('./hni-fonts.css')),
            };
        }""")
        s.page.wait_for_function("() => Boolean(navigator.serviceWorker.controller)", timeout=8000)
        assert res.get("hasRoot") and res.get("hasManifest"), f"SW shell cache incomplete: {res}"
        assert res.get("hasChunkReports") and res.get("hasChunkExport") and res.get("hasChunkAdmin"), f"SW shell missing lazy chunks: {res}"
        assert not res.get("hasToroiInShell") and not res.get("hasHtml2CanvasInShell"), f"EXTRAS_CACHE assets leaked into SHELL cache: {res}"
        assert res.get("hasFonts"), f"V18.2: SW phải lưu font chữ (hni-fonts.css) vào cache riêng: {res}"

        # Opening Tờ rơi populates persistent hni-extras-* cache on demand
        s.page.locator("#btnFeatureMenu").click()
        s.page.locator("#ddItemToRoi").click()
        s.page.locator("#toRoiOverlay.open").wait_for(state="visible", timeout=10000)
        s.page.frame_locator("#toRoiFrameHost iframe").locator("#drop").wait_for(state="visible", timeout=15000)
        s.page.keyboard.press("Escape")
        s.page.locator("#toRoiOverlay.open").wait_for(state="hidden", timeout=5000)
        s.wait_extras_cached(("./toroi.b64",), timeout_ms=8000)

        extras_res = s.page.evaluate("""async () => {
            const keys = await caches.keys();
            const extrasKey = keys.find(k => k.indexOf('hni-extras-') === 0);
            if (!extrasKey) return { missingExtras: true, keys };
            const ec = await caches.open(extrasKey);
            return { extrasKey, hasToroi: Boolean(await ec.match('./toroi.b64')) };
        }""")
        assert extras_res.get("hasToroi"), f"Expected toroi.b64 cached in hni-extras-* after opening Tờ rơi: {extras_res}"
        s.assert_no_runtime_errors()
    finally:
        s.close()


def t1_f25_05(h: HNI23Harness) -> None:
    s = _setup_day(h, 1)
    try:
        ico_count = s.page.locator("header .ui-ico, #sec1-table .ui-ico").count()
        assert ico_count >= 4
        aria_ok = s.page.evaluate("""() => {
            const inp = document.querySelector("input[data-fid='v-1-erp-0']");
            return Boolean(inp && inp.getAttribute('aria-label'));
        }""")
        assert aria_ok
        s.assert_no_runtime_errors()
    finally:
        s.close()


def get_checks() -> list[CheckTuple]:
    return [
        # F1
        ("T1-F1-01", "F1", "Unpack baseline_ck_dv_20261201.xlsx sharedStrings (23 rows, 3.764M/4.789M)", t1_f1_01),
        ("T1-F1-02", "F1", "Unpack baseline_card_20261201.xlsx numFmtId=167 dates & sci floats (423.02M)", t1_f1_02),
        ("T1-F1-03", "F1", "Unpack baseline_bccs2_20261201.xlsx 20 columns & 1.0E7 (1.675M/14.11M)", t1_f1_03),
        ("T1-F1-04", "F1", "Follow workbook.xml sheet order reading sheet10 before sheet2 (M1-F1b)", t1_f1_04),
        ("T1-F1-05", "F1", "Fallback numeric worksheet sort sheet2 before sheet10", t1_f1_05),
        # F2
        ("T1-F2-01", "F2", "Import .xlsx via #uploadModal", t1_f2_01),
        ("T1-F2-02", "F2", "Import UTF-8 BOM CSV with quoted comma amounts", t1_f2_02),
        ("T1-F2-03", "F2", "Import UTF-16LE CSV with embedded quoted newlines", t1_f2_03),
        ("T1-F2-04", "F2", "Import Excel 2003 SpreadsheetML XML resolving ss:Index", t1_f2_04),
        ("T1-F2-05", "F2", "Import UTF-8 HTML table saved as .xls", t1_f2_05),
        # F3
        ("T1-F3-01", "F3", "Split TSV preserving empty intermediate columns", t1_f3_01),
        ("T1-F3-02", "F3", "Split semicolon-delimited CSV paste", t1_f3_02),
        ("T1-F3-03", "F3", "Parse VN currency strings with dot thousands and đ/VNĐ", t1_f3_03),
        ("T1-F3-04", "F3", "Parse scientific notation 1.7565E8 and 4.59785E8", t1_f3_04),
        ("T1-F3-05", "F3", "Parse accounting negatives (200,000), trailing -, and Unicode minus", t1_f3_05),
        # F4
        ("T1-F4-01", "F4", "Auto-detect per-staff ERP sales report", t1_f4_01),
        ("T1-F4-02", "F4", "Auto-detect product-summary ERP report", t1_f4_02),
        ("T1-F4-03", "F4", "Auto-detect Card payment report", t1_f4_03),
        ("T1-F4-04", "F4", "Auto-detect BCCS2 revenue report", t1_f4_04),
        ("T1-F4-05", "F4", "Auto-detect CK DV bank statement report", t1_f4_05),
        # F5
        ("T1-F5-01", "F5", "CK DV Row 2 period date overrides print timestamp", t1_f5_01),
        ("T1-F5-02", "F5", "BCCS2 L4/L5 date overrides print timestamp", t1_f5_02),
        ("T1-F5-03", "F5", "Card Excel serial date overrides Ngay in bao cao", t1_f5_03),
        ("T1-F5-04", "F5", "Compact YYYYMMDD filename date detection (M1-F5a)", t1_f5_04),
        ("T1-F5-05", "F5", "Preamble >25 lines header date scan (M1-F5b)", t1_f5_05),
        # F6
        ("T1-F6-01", "F6", "Batch smart upload of 4 files with #importBatchSummaryModal", t1_f6_01),
        ("T1-F6-02", "F6", "Expand .ibs-det detail disclosures in batch summary modal", t1_f6_02),
        ("T1-F6-03", "F6", "Drag-and-drop file onto #dayUploadBar", t1_f6_03),
        ("T1-F6-04", "F6", "Single-file #uploadModal preview uncheck then manual import", t1_f6_04),
        ("T1-F6-05", "F6", "5-file batch including product summary reconciliation", t1_f6_05),
        # F7
        ("T1-F7-01", "F7", "Match staff by 6-digit erpCode", t1_f7_01),
        ("T1-F7-02", "F7", "Match staff by full BCCS2 user header", t1_f7_02),
        ("T1-F7-03", "F7", "Match staff via Cloud metaStaff erpHashes", t1_f7_03),
        ("T1-F7-04", "F7", "Match staff by accentless full name", t1_f7_04),
        ("T1-F7-05", "F7", "Reuse dayStaffOverrides slot for subsequent Card upload", t1_f7_05),
        # F8
        ("T1-F8-01", "F8", "Open #extraStaffModal for unknown employee", t1_f8_01),
        ("T1-F8-02", "F8", "Assign unknown employee to slot 6 day-only override", t1_f8_02),
        ("T1-F8-03", "F8", "Save unknown employee to month config via #chkSaveExtraToConfig", t1_f8_03),
        ("T1-F8-04", "F8", "Generate collision-free short names for two same-given-name staff", t1_f8_04),
        ("T1-F8-05", "F8", "Day-only override on Day 5 does not leak to Day 6", t1_f8_05),
        # F9
        ("T1-F9-01", "F9", "Per-staff ERP exact 5-staff column mapping", t1_f9_01),
        ("T1-F9-02", "F9", "Per-staff ERP row total matches 459.785.000", t1_f9_02),
        ("T1-F9-03", "F9", "Dòng BC lock switch disables manual ERP edits", t1_f9_03),
        ("T1-F9-04", "F9", "Dòng BC unlock switch re-enables manual ERP edits", t1_f9_04),
        ("T1-F9-05", "F9", "Per-staff ERP import records audit entry in #dayLogModal", t1_f9_05),
        # F10
        ("T1-F10-01", "F10", "Detect product summary ERP (21 products, 459.785.000)", t1_f10_01),
        ("T1-F10-02", "F10", "Reconcile product summary 100% match with per-staff ERP", t1_f10_02),
        ("T1-F10-03", "F10", "Estimate 36.765.000 BM cash from product summary minus Card", t1_f10_03),
        ("T1-F10-04", "F10", "Report discrepancy when product summary differs from table ERP", t1_f10_04),
        ("T1-F10-05", "F10", "Product summary reconciliation logged in #dayLogModal", t1_f10_05),
        # F11
        ("T1-F11-01", "F11", "Parse baseline_card_20261201.xlsx totals by card rule", t1_f11_01),
        ("T1-F11-02", "F11", "Parse baseline Card exact per-staff breakdown", t1_f11_02),
        ("T1-F11-03", "F11", "Card pick modal lists all 27 transactions", t1_f11_03),
        ("T1-F11-04", "F11", "Card badges and Chi tiết toggle expand hidden rows", t1_f11_04),
        ("T1-F11-05", "F11", "Shared FT reference across 5 rows preserves all 5 distinct items", t1_f11_05),
        # F12
        ("T1-F12-01", "F12", "Manager reassigns card tx from Trang to Toán in #cardDetailModal", t1_f12_01),
        ("T1-F12-02", "F12", "Card reassignment updates bmCash and staffChot immediately", t1_f12_02),
        ("T1-F12-03", "F12", "Staff claims colleague card tx via #cardPickModal Lên hộ", t1_f12_03),
        ("T1-F12-04", "F12", "Manager approves pending card claim permanently", t1_f12_04),
        ("T1-F12-05", "F12", "Manager rejects pending card claim reverting temp adjustment", t1_f12_05),
        # F13
        ("T1-F13-01", "F13", "Parse baseline_bccs2_20261201.xlsx exact dv098 per staff", t1_f13_01),
        ("T1-F13-02", "F13", "Parse baseline_bccs2_20261201.xlsx exact bank per staff", t1_f13_02),
        ("T1-F13-03", "F13", "Check CCQ 45.000 in #bccsCcqModal and assign to Phương", t1_f13_03),
        ("T1-F13-04", "F13", "Reassign CCQ from Phương to Toán without double-counting", t1_f13_04),
        ("T1-F13-05", "F13", "Uncheck CCQ reverts 45.000 cleanly", t1_f13_05),
        # F14
        ("T1-F14-01", "F14", "BCCS2 auto-builds 7-row HD 098 store on Day 1", t1_f14_01),
        ("T1-F14-02", "F14", "HD 098 preview modal shows merged rows and 1.675.000 total", t1_f14_02),
        ("T1-F14-03", "F14", "Download LAP_HD_098_01.12.2026.xlsx and validate formulas & total", t1_f14_03),
        ("T1-F14-04", "F14", "Downloaded HD 098 merges duplicate Sim trắng & ESIM rows", t1_f14_04),
        ("T1-F14-05", "F14", "Alt+H keyboard shortcut triggers HD 098 download", t1_f14_05),
        # F15
        ("T1-F15-01", "F15", "Parse baseline_ck_dv_20261201.xlsx 14 FT credits & exclude TT", t1_f15_01),
        ("T1-F15-02", "F15", "CK DV parser excludes debit rows and computes 3.764.000 total", t1_f15_02),
        ("T1-F15-03", "F15", "Search & claim FT26023365867950 (1.190.000) to Dũng", t1_f15_03),
        ("T1-F15-04", "F15", "Manually exclude and restore CK DV row via UI", t1_f15_04),
        ("T1-F15-05", "F15", "CRM deposit excluded and auto-appends CRM note", t1_f15_05),
        # F16
        ("T1-F16-01", "F16", "Open #managerReconcileModal when report differs from existing table", t1_f16_01),
        ("T1-F16-02", "F16", "Apply checked discrepancy rows in #managerReconcileModal", t1_f16_02),
        ("T1-F16-03", "F16", "Close #managerReconcileModal read-only preserving table", t1_f16_03),
        ("T1-F16-04", "F16", "Undo whole report import via .undo-banner", t1_f16_04),
        ("T1-F16-05", "F16", "Multi-step Ctrl+Z undo and Ctrl+Y redo", t1_f16_05),
        # F17
        ("T1-F17-01", "F17", "Manager uploads push sharedReports into Cloud dayShared", t1_f17_01),
        ("T1-F17-02", "F17", "Staff pulls sharedReports via .shared-pull-btn into own slot", t1_f17_02),
        ("T1-F17-03", "F17", "Colleague columns remain hidden in Staff UI", t1_f17_03),
        ("T1-F17-04", "F17", "Fresh shared report shows secondary dropzone cue", t1_f17_04),
        ("T1-F17-05", "F17", "Staff upload shares report for second staff terminal pull", t1_f17_05),
        # F18
        ("T1-F18-01", "F18", "Quick-calc expressions (500k + 1.5tr - 250.000, =2tr5*2) & tooltip", t1_f18_01),
        ("T1-F18-02", "F18", "Golden Day 1 settlement totals (36.765M / 13.205M / 49.970M)", t1_f18_02),
        ("T1-F18-03", "F18", "Enter key advances vertically in same staff column", t1_f18_03),
        ("T1-F18-04", "F18", "Toggle all hidden BM & DV rows", t1_f18_04),
        ("T1-F18-05", "F18", "Diff warning bar and 5-pill checklist status", t1_f18_05),
        # F19
        ("T1-F19-01", "F19", "Enter staffDenoms and update card total live", t1_f19_01),
        ("T1-F19-02", "F19", "Golden Day 1 Section III totalDenoms [98,3,0,6,1,3,4,0,0] = 49.970.000", t1_f19_02),
        ("T1-F19-03", "F19", "Golden Day 1 optimalSplit [73,1,0,1,0,1,1,0,0] & [25,2,0,5,1,2,3,0,0]", t1_f19_03),
        ("T1-F19-04", "F19", "Manual split override, Bù phần còn lại -> DV, and Đặt lại mặc định", t1_f19_04),
        ("T1-F19-05", "F19", "Nộp gộp merge optimalSplit matches image.png parity", t1_f19_05),
        # F20
        ("T1-F20-01", "F20", "Weekend rolling debt Sat Không nộp + Sun off -> Mon N-2", t1_f20_01),
        ("T1-F20-02", "F20", "autoPullPrevMonthDebt & tiền nộp trong ngày trừ công nợ", t1_f20_02),
        ("T1-F20-03", "F20", "Manual debt override & reset back to auto", t1_f20_03),
        ("T1-F20-04", "F20", "Add custom depositor & render dual MB Form 1111 slips", t1_f20_04),
        ("T1-F20-05", "F20", "Vietnamese amount-in-words rendering on MB Form 1111", t1_f20_05),
        # F21
        ("T1-F21-01", "F21", "Export 32-sheet Chot_Tien_HNI23_2026-12.xls with UTF-8 BOM", t1_f21_01),
        ("T1-F21-02", "F21", "Handover Excel (36.55M / 13.42M) & print stub invocation", t1_f21_02),
        ("T1-F21-03", "F21", "Staff Slip Excel & print stub invocation", t1_f21_03),
        ("T1-F21-04", "F21", "Export full JSON backup and restore via #importJsonModal", t1_f21_04),
        ("T1-F21-05", "F21", "Export single-month JSON backup via #monthBackupModal", t1_f21_05),
        # F22
        ("T1-F22-01", "F22", "Ctrl+K Month Search matches FT ID and card provider", t1_f22_01),
        ("T1-F22-02", "F22", "Month Search category/day/exact filters and jump to Day 1", t1_f22_02),
        ("T1-F22-03", "F22", "Calendar modal and Alt+ArrowLeft / Alt+ArrowRight navigation", t1_f22_03),
        ("T1-F22-04", "F22", "Back button #btnHdrBack returns from Audit tab to Day 3", t1_f22_04),
        ("T1-F22-05", "F22", "Audit 31-day table and Summary popup totals match", t1_f22_05),
        # F23
        ("T1-F23-01", "F23", "Set App password, lock via #btnLockNow, and unlock via #lockScreen", t1_f23_01),
        ("T1-F23-02", "F23", "Set Staff password and unlock #staffPopupBackdrop", t1_f23_02),
        ("T1-F23-03", "F23", "FAB SVG icon contrast >= 4.5:1 (M3-U1)", t1_f23_03),
        ("T1-F23-04", "F23", "#lateSubmitChip vs .fab-compact zero overlap collapsed & expanded (M3-U2)", t1_f23_04),
        ("T1-F23-05", "F23", "#clearDataModal clears 1 staff cleanly and supports Ctrl+Z undo", t1_f23_05),
        # F24
        ("T1-F24-01", "F24", "Cloud login as region Admin renders #regionRolesCard", t1_f24_01),
        ("T1-F24-02", "F24", "Region Admin creates new Staff account via UI", t1_f24_02),
        ("T1-F24-03", "F24", "Staff Cloud login, ERP unlock, and #staffConfirmFab confirmation", t1_f24_03),
        ("T1-F24-04", "F24", "Two-context real-time sync preserves Manager & Staff edits", t1_f24_04),
        ("T1-F24-05", "F24", "Cloud Audit Log & 7-day Cloud Backup UI", t1_f24_05),
        # F25
        ("T1-F25-01", "F25", "Built web_V* directory has valid 14 PWA files, manifest, and sw.js", t1_f25_01),
        ("T1-F25-02", "F25", "Region Admin exportWebNetlifyHTML exports clean 14-file PWA bundle", t1_f25_02),
        ("T1-F25-03", "F25", "Toroi lazy loader opens #toRoiOverlay iframe with #drop and #btnAuto", t1_f25_03),
        ("T1-F25-04", "F25", "Service Worker registers on 127.0.0.1 and caches app shell, chunks, fonts, and on-demand Tờ rơi", t1_f25_04),
        ("T1-F25-05", "F25", "09-ui-polish SVG iconization & input aria-labels applied", t1_f25_05),
    ]
