#!/usr/bin/env python3
"""
Tier 3: Cross-Feature Pairwise & Multi-Feature Combination E2E Tests (30 checks).
Strictly opaque-box browser UI interactions via Playwright.
"""

from __future__ import annotations

import json
import re
from typing import Callable

from harness import (
    BASELINE_DIR,
    EDGE_DIR,
    HNI23Harness,
    PageSession,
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


def _setup_day(h: HNI23Harness, day: int = 1, *, viewport: tuple[int, int] = (1366, 860), has_touch: bool = False) -> PageSession:
    s = h.open_session(mode="offline", viewport=viewport, has_touch=has_touch)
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


def t3_01(h: HNI23Harness) -> None:
    # Full 4-file smart drop -> golden calcDay(1) & optimalSplit
    s = _setup_day(h, 1)
    try:
        golden = load_golden()["day1"]
        s.upload_smart_files([
            BASELINE_DIR / "baseline_erp_per_staff_20261201.xlsx",
            BASELINE_DIR / "baseline_card_20261201.xlsx",
            BASELINE_DIR / "baseline_bccs2_20261201.xlsx",
            BASELINE_DIR / "baseline_ck_dv_20261201.xlsx",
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
        kpi = s.read_kpi_strip_text()
        assert "36.765.000" in kpi and "13.205.000" in kpi and "49.970.000" in kpi
        bm = [int(s.page.locator(f"input[data-fid='sp-1-bm-{k}']").input_value()) for k in range(9)]
        dv = [int(s.page.locator(f"input[data-fid='sp-1-dv-{k}']").input_value()) for k in range(9)]
        assert bm == golden["calcDay"]["splitBM"] and dv == golden["calcDay"]["splitDV"]
        s.assert_no_runtime_errors()
    finally:
        s.close()


def t3_02(h: HNI23Harness) -> None:
    # Unknown staff assigned day-only in BCCS2 -> subsequent Card upload matches dayStaffOverrides
    s = _setup_day(h, 5)
    try:
        b_buf = make_in_memory_xlsx([
            (1, {"A": "Từ ngày:", "B": "05/12/2026"}),
            (2, {"A": "TT", "B": "Mã hàng", "C": "Mặt hàng", "G": "Số lượng", "H": "Đơn giá", "K": "Tiền có VAT"}),
            (3, {"A": "2200240005 | SUPPORT1_HNI - Nguyễn Hỗ Trợ", "G": 1, "K": 50000}),
            (4, {"A": "CTV/ĐL làm dịch vụ", "G": 1, "K": 50000}),
            (5, {"A": "1", "B": "DS_DD", "C": "Đổi SIM", "G": 1, "H": 50000, "K": 50000}),
        ], filename="bccs_unk.xlsx")
        s.upload_smart_files([b_buf])
        s.page.locator("#extraStaffModal.open").wait_for(state="visible", timeout=4000)
        s.page.locator("#extraStaffTbody select").first.select_option("6")
        s.page.locator("#btnConfirmExtraStaff").click()
        s.accept_dialog()

        c_buf = make_in_memory_xlsx([
            (1, {"A": "BÁO CÁO THANH TOÁN THẺ"}),
            (2, {"A": "NGÀY", "B": "THU NGÂN", "C": "LOẠI THẺ", "D": "TIỀN THU", "E": "TIỀN CHI"}),
            (3, {"A": "05/12/2026", "B": "999988-Nguyễn Hỗ Trợ", "C": "Payoo", "D": 850000, "E": 0}),
        ], filename="card_unk_match.xlsx")
        s.upload_smart_files([c_buf])
        s.accept_dialog()
        assert parse_money_vn(s.read_sec1_cell(5, "payoo", 6)) == 850000
        s.assert_no_runtime_errors()
    finally:
        s.close()


def t3_03(h: HNI23Harness) -> None:
    # Card Lên hộ claim changes bmCash/staffChot/staffDiff -> Manager approves -> permanent
    ns = h.server.create_ns("t3_03")
    _seed_cloud_roles(ns)
    mgr = h.open_session(mode="cloud_gate", ns=ns)
    staff = h.open_session(mode="cloud_gate", ns=ns)
    try:
        mgr.cloud_login("ql.toan@hni23.vn", "Manager123")
        mgr.select_date(2026, 12, 6)
        e_buf = make_in_memory_xlsx([
            (1, {"A": "Từ ngày", "B": ": 06/12/2026"}),
            (2, {"A": "STT", "B": "MÃ NHÂN VIÊN", "C": "HỌ TÊN NHÂN VIÊN", "D": "DOANH SỐ BÁN"}),
            (3, {"A": 1, "B": "849901", "C": "Đinh Thanh Phương", "D": 2000000}),
        ], filename="erp_06.xlsx")
        c_buf = make_in_memory_xlsx([
            (1, {"A": "BÁO CÁO THANH TOÁN THẺ"}),
            (2, {"A": "NGÀY", "B": "THU NGÂN", "C": "LOẠI THẺ", "D": "TIỀN THU", "E": "TIỀN CHI"}),
            (3, {"A": "06/12/2026", "B": "700101-Nguyễn Thu Trang", "C": "MB QR Code", "D": 500000, "E": 0}),
        ], filename="card_06.xlsx")
        mgr.upload_smart_files([e_buf, c_buf])
        mgr.close_batch_summary_modal()
        mgr.page.wait_for_timeout(500)

        staff.cloud_login("nv.phuong@hni23.vn", "Staff1234")
        staff.staff_unlock("849901")
        staff.select_date(2026, 12, 6)
        staff.pull_shared_if_needed()
        staff.open_card_pick_modal()
        staff.page.locator("#cardPickTbody input[type='checkbox']").first.check()
        staff.page.locator("#cardPickModal button:has-text('Đóng')").first.click()
        # Phuong staffChot drops from 2,000,000 -> 1,500,000
        assert "1.500.000" in staff.page.locator(".staff-denom-card").first.inner_text()
        staff.page.wait_for_timeout(700)

        mgr.open_card_pick_modal()
        mgr.page.locator("#cardPickTbody button:has-text('Duyệt')").first.wait_for(state="visible", timeout=5000)
        mgr.page.locator("#cardPickTbody button:has-text('Duyệt')").first.click()
        mgr.accept_dialog()
        mgr.page.locator("#cardPickModal button:has-text('Đóng')").first.click()
        assert parse_money_vn(mgr.read_sec1_cell(6, "mb_qr_code", 4)) == 500000
        mgr.assert_no_runtime_errors()
        staff.assert_no_runtime_errors()
    finally:
        mgr.close()
        staff.close()
        h.server.drop_ns(ns.ns)


def t3_04(h: HNI23Harness) -> None:
    # CK DV manual reduction clears ckClaims -> Ctrl+Z restores both ck_dv and ckClaims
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
        s.accept_dialog()
        assert parse_money_vn(s.read_sec1_cell(1, "ck_dv", 1)) == 500000
        s.page.locator("body").click(position={"x": 5, "y": 5})
        s.page.keyboard.press("Control+z")
        s.page.wait_for_timeout(120)
        assert parse_money_vn(s.read_sec1_cell(1, "ck_dv", 1)) == 1190000
        s.page.locator("button.ckdv-ro-badge").click()
        s.page.locator("#ckDvDetailModal.open").wait_for(state="visible", timeout=3000)
        s.page.locator("#ckDvDetailSearch").fill("FT26023365867950")
        s.page.wait_for_timeout(180)
        assert "Dũng" in s.page.locator("#ckDvDetailTbody .ck-claim-chip").first.inner_text()
        s.page.locator("#ckDvDetailModal .btn-white:has-text('Đóng')").first.click()
        s.assert_no_runtime_errors()
    finally:
        s.close()


def t3_05(h: HNI23Harness) -> None:
    # BCCS2 CCQ (45k) + sibling SME + N/A qty -> assign CCQ -> HD 098 excludes SME, zero NaN, downloads .xlsx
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
        dl_path, _ = s.capture_download(lambda: s.page.locator("button.hd098-main").click())
        parsed = parse_hd098_xlsx(dl_path)
        assert "MS_CN_APP" not in parsed["shared_strings"]
        for row in parsed["rows"][1:]:
            for cell in row.values():
                assert "NaN" not in str(cell["v"])
        s.assert_no_runtime_errors()
    finally:
        s.close()


def t3_06(h: HNI23Harness) -> None:
    # edge_ck_dv_crm_dup_debits.xlsx auto-writes CRM note -> Ctrl+K search "CRM" -> jump -> lock day
    s = _setup_day(h, 5)
    try:
        s.upload_smart_files([EDGE_DIR / "edge_ck_dv_crm_dup_debits.xlsx"])
        s.accept_dialog()
        s.close_ck_dv_modal_if_open()
        s.select_date(2026, 12, 1)
        s.page.keyboard.press("Control+k")
        s.page.locator("#monthSearchModal.open").wait_for(state="visible", timeout=3000)
        s.page.locator("#monthSearchInput").fill("CRM")
        s.page.locator("button.ms-cat-btn[data-mscat='note']").click()
        s.page.wait_for_timeout(160)
        assert "5.000K" in s.page.locator("#monthSearchResultsBox").inner_text()
        s.page.locator("#monthSearchResultsBox button:has-text('Mở')").first.click()
        assert "05/12/2026" in s.page.locator("#dayUploadBar").inner_text()
        s.lock_day()
        assert "Đã khóa ngày" in s.page.locator("#dayUploadBar").inner_text()
        s.assert_no_runtime_errors()
    finally:
        s.close()


def t3_07(h: HNI23Harness) -> None:
    # Mục I edit invalidates splitBM/splitDV & mergeSplitBM/mergeSplitDV
    s = _setup_day(h, 5)
    try:
        s.enter_sec1_cell(5, "erp", 0, "1000000")
        s.enter_denom(5, 0, 0, 2)
        s.expand_section("sec3")
        assert int(s.page.locator("input[data-fid='sp-5-bm-0']").input_value()) == 2
        s.enter_sec1_cell(5, "erp", 0, "500000")
        s.enter_sec1_cell(5, "dv098", 0, "500000")
        s.expand_section("sec3")
        assert int(s.page.locator("input[data-fid='sp-5-bm-0']").input_value()) == 1
        assert int(s.page.locator("input[data-fid='sp-5-dv-0']").input_value()) == 1
        s.assert_no_runtime_errors()
    finally:
        s.close()


def t3_08(h: HNI23Harness) -> None:
    # Custom depositor -> Mục V preview -> @media print -> exportExcelOffline
    s = _setup_day(h, 1)
    try:
        s.enter_sec1_cell(1, "erp", 0, "2000000")
        s.enter_denom(1, 0, 0, 4)
        s.page.locator("#print-zone button:has-text('Thêm / sửa')").click()
        s.page.locator("#depInpName").fill("Trần Custom MB")
        s.page.locator("#depInpIdNo").fill("001090112233")
        s.page.locator("#depInpDate").fill("20/05/2024")
        s.page.locator("#btnDepSave").click()
        s.page.locator("#depositorManagerModal button:has-text('Đóng')").first.click()
        assert "TRẦN CUSTOM MB" in s.page.locator("#print-zone").inner_text()
        s.page.emulate_media(media="print")
        assert s.page.locator(".mb-form1111-sheet").count() == 2
        s.page.emulate_media(media="screen")
        s.open_feature_group("bk")
        dl_path, _ = s.capture_download(lambda: s.page.locator("#ddGroup-bk button:has-text('Xuất Excel')").click())
        assert "2000000" in parse_spreadsheetml_xls(dl_path)["raw_text"]
        s.assert_no_runtime_errors()
    finally:
        s.close()


def t3_09(h: HNI23Harness) -> None:
    # Merge Nộp gộp Days 5..6 image.png parity + print CSS
    s = _setup_day(h, 5)
    try:
        img = load_golden()["image_png_merge"]
        s.enter_sec1_cell(5, "erp", 0, "73940000")
        s.select_date(2026, 12, 6)
        s.enter_sec1_cell(6, "dv098", 0, "53965482")
        for k, qty in enumerate(img["availDenoms"]):
            if qty:
                s.enter_denom(6, 0, k, qty)
        s.page.locator("#btnFeatureMenu").click()
        s.page.locator("#ddItemMerge").click()
        mf = s.page.locator("input[data-fid='merge-from']")
        mf.fill("5")
        mf.press("Tab")
        mt = s.page.locator("input[data-fid='merge-to']")
        mt.fill("6")
        mt.press("Tab")
        s.page.locator("#print-zone select").select_option("thang")
        assert "PHẠM VĂN THẮNG" in s.page.locator("#print-zone").inner_text()
        assert [int(s.page.locator(f"input[data-fid='msp-bm-{k}']").input_value()) for k in range(9)] == img["splitBM"]
        assert [int(s.page.locator(f"input[data-fid='msp-dv-{k}']").input_value()) for k in range(9)] == img["splitDV"]
        s.page.locator("button:has-text('In 2 Phiếu Gộp MB')").click()
        assert s.get_print_calls() == 1
        s.assert_no_runtime_errors()
    finally:
        s.close()


def t3_10(h: HNI23Harness) -> None:
    # Fri revenue -> Sat satSubmit Không -> Có updates Sun N-2 debt ('dồn nợ sang CN') & Audit 31N / Summary
    s = _setup_day(h, 4)  # Friday Dec 4
    try:
        s.enter_sec1_cell(4, "erp", 0, "10000000")
        s.select_date(2026, 12, 5)  # Saturday Dec 5
        s.page.locator("#sec4-card select").select_option("Không")
        s.select_date(2026, 12, 6)  # Sunday Dec 6 carries Fri debt in N-2
        assert parse_money_vn(s.page.locator("input[data-fid='debt-6-n2_erp']").input_value()) == 10000000
        s.select_date(2026, 12, 5)
        s.page.locator("#sec4-card select").select_option("Có")
        s.select_date(2026, 12, 6)  # Saturday submitted -> Sunday N-2 resets to 0
        assert parse_money_vn(s.page.locator("input[data-fid='debt-6-n2_erp']").input_value()) == 0
        s.page.locator("#btnFeatureMenu").click()
        s.page.locator("#ddItemAudit").click()
        s.page.locator("#app .audit-table").wait_for(state="visible", timeout=5000)  # V25.4: màn hình ở khối tải lười
        assert "10.000.000" in s.page.locator("#app").inner_text()
        s.assert_no_runtime_errors()
    finally:
        s.close()


def t3_11(h: HNI23Harness) -> None:
    # Staff pulls shared report, enters denoms with minor diff, confirms close with reason -> Manager sees reason
    ns = h.server.create_ns("t3_11")
    _seed_cloud_roles(ns)
    mgr = h.open_session(mode="cloud_gate", ns=ns)
    staff = h.open_session(mode="cloud_gate", ns=ns)
    try:
        mgr.cloud_login("ql.toan@hni23.vn", "Manager123")
        mgr.select_date(2026, 12, 6)
        buf = make_in_memory_xlsx([
            (1, {"A": "Từ ngày", "B": ": 06/12/2026"}),
            (2, {"A": "STT", "B": "MÃ NHÂN VIÊN", "C": "HỌ TÊN NHÂN VIÊN", "D": "DOANH SỐ BÁN"}),
            (3, {"A": 1, "B": "849901", "C": "Đinh Thanh Phương", "D": 1505000}),
        ], filename="erp_diff_06.xlsx")
        mgr.upload_smart_files([buf])
        mgr.accept_dialog()
        mgr.page.wait_for_timeout(500)

        staff.cloud_login("nv.phuong@hni23.vn", "Staff1234")
        staff.staff_unlock("849901")
        staff.select_date(2026, 12, 6)
        staff.pull_shared_if_needed()
        staff.enter_denom(6, 4, 0, 3)  # 1,500,000 vs 1,505,000 (diff -5k)
        staff.page.locator("#staffConfirmFab").click()
        staff.page.locator("#staffDiffReasonModal.open").wait_for(state="visible", timeout=3000)
        staff.page.locator("input[name='staffDiffReasonKind'][value='khac']").check()
        staff.page.locator("#staffDiffReasonInput").fill("Chênh lệch tiền lẻ 5k")
        staff.page.locator("#btnStaffDiffReasonOk").click()
        # V13.2: nút "Xác nhận chốt tiền & in phiếu" mở thẳng phiếu in; đóng phiếu = kết thúc phiên không in.
        staff.page.locator("#staffSlipModal.open").wait_for(state="visible", timeout=3000)
        staff.page.locator("#staffSlipModal button:has-text('Đóng')").first.click()
        staff.page.wait_for_timeout(700)

        mgr.page.wait_for_function("() => document.body.innerText.includes('Chênh lệch tiền lẻ 5k')", timeout=6000)
        mgr.page.locator("#mgrReceiptFab").click()
        mgr.page.locator("#mgrReceiptModal.open").wait_for(state="visible", timeout=3000)
        assert "Chênh lệch tiền lẻ 5k" in mgr.page.locator("#mgrReceiptModal").inner_text()
        for _ in range(3):
            if not mgr.page.locator("#mgrReceiptModal.open").is_visible():
                break
            try:
                mgr.page.locator("#mgrReceiptModal button:has-text('Đóng')").first.click(timeout=2500)
                break
            except Exception:
                mgr.page.wait_for_timeout(120)
        mgr.assert_no_runtime_errors()
        staff.assert_no_runtime_errors()
    finally:
        mgr.close()
        staff.close()
        h.server.drop_ns(ns.ns)


def t3_12(h: HNI23Harness) -> None:
    # Manager locks Day 1 & receives cash -> exports Handover Excel verifying V9.0 split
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
        s.page.locator("#mgrReceiptFab").click()
        s.page.locator("#mgrReceiptModal.open").wait_for(state="visible", timeout=3000)
        # First click arms #btnRcCommit when staff have not confirmed yet; second click commits & locks day
        s.page.locator("#btnRcCommit").click()
        s.page.locator("#btnRcCommit").click()
        s.page.locator("#mgrReceiptModal.open").wait_for(state="hidden", timeout=4000)
        assert "Đã khóa ngày" in s.page.locator("#dayUploadBar").inner_text()
        s.page.locator("button:has-text('In & Báo cáo')").click()
        s.page.locator("#dayPrintMenu button:has-text('Biên bản bàn giao ca')").click()
        s.page.locator("#btnHoModeAll").click()
        dl_path, _ = s.capture_download(lambda: s.page.locator("#btnExportHandoverExcel").click())
        raw = parse_spreadsheetml_xls(dl_path)["raw_text"]
        assert "36550000" in raw and "13420000" in raw
        s.page.locator("#handoverModal button:has-text('Đóng')").first.click()
        s.assert_no_runtime_errors()
    finally:
        s.close()


def t3_13(h: HNI23Harness) -> None:
    # Pinned personal Staff confirms close -> Có, in phiếu -> Ca 1 + Manager -> afterprint auto-signs-out
    ns = h.server.create_ns("t3_13")
    _seed_cloud_roles(ns, staff_slot="4")  # Pinned slot 4 (Phương)
    s = h.open_session(mode="cloud_gate", ns=ns)
    try:
        s.cloud_login("nv.phuong@hni23.vn", "Staff1234")
        # Pinned personal staff skips #staffErpUnlockModal
        s.select_date(2026, 12, 6)
        s.enter_sec1_cell(6, "cuoc", 4, "1000000")
        s.enter_denom(6, 4, 0, 2)
        s.page.locator("#staffConfirmFab").click()
        s.accept_dialog()
        s.page.locator("#askPrintSlipModal.open #btnAskPrintYes").click()
        s.page.locator("#staffSlipModal.open").wait_for(state="visible", timeout=8000)
        s.page.locator("#ssShiftSel").select_option("ca1")
        s.page.locator("#ssManagerSel").select_option("Lê Ngọc Toán")
        s.page.locator("#staffSlipModal button:has-text('In Phiếu Chốt Tiền')").click()
        # afterprint fires in 30ms -> auto-signs-out pinned personal staff back to #cloudLoginGate!
        s.page.wait_for_function("() => document.body.classList.contains('cloud-gate-locked')", timeout=6000)
        s.assert_no_runtime_errors()
    finally:
        s.close()
        h.server.drop_ns(ns.ns)


def t3_14(h: HNI23Harness) -> None:
    # edge_xss_depositor_backup.json restore -> exportWebNetlifyHTML -> zero XSS & zero leaked PII
    ns = h.server.create_ns("t3_14")
    _seed_cloud_roles(ns)
    s = h.open_session(mode="cloud_gate", ns=ns)
    try:
        s.cloud_login("admin@hni23.vn", "Admin1234")
        s.open_feature_group("bk")
        s.page.locator("#ddGroup-bk button:has-text('Khôi phục dữ liệu')").click()
        s.page.locator("#importJsonModal.open").wait_for(state="visible", timeout=10000)
        with s.page.expect_download(timeout=15000):
            s.page.locator("#importJsonInput").set_input_files(str(EDGE_DIR / "edge_xss_depositor_backup.json"))
            s.accept_dialog(timeout_ms=15000)
        s.accept_dialog(timeout_ms=15000)
        s.page.locator("#print-zone button:has-text('Thêm / sửa')").click()
        s.page.locator("#depositorManagerModal.open").wait_for(state="visible", timeout=8000)
        assert s.page.locator("#depositorListBox [data-dep-id]").count() >= 1
        s.page.locator("#depositorManagerModal button:has-text('Đóng')").first.click()

        downloads: list[str] = []

        def on_dl(dl):
            dl.save_as(str(s.tmp_dir / dl.suggested_filename))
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
        assert len(downloads) == 14 and set(downloads) == set(HNI_PWA_FILES_ALL), downloads
        exp_html = (s.tmp_dir / "index.html").read_text(encoding="utf-8")
        assert '"db":{}' in exp_html or '"db": {}' in exp_html
        s.assert_no_runtime_errors()
    finally:
        s.close()
        h.server.drop_ns(ns.ns)


def t3_15(h: HNI23Harness) -> None:
    # Staff Ctrl+Z after Manager modified other slot on same day -> only Staff's slot reverts
    ns = h.server.create_ns("t3_15")
    _seed_cloud_roles(ns)
    mgr = h.open_session(mode="cloud_gate", ns=ns)
    staff = h.open_session(mode="cloud_gate", ns=ns)
    try:
        mgr.cloud_login("ql.toan@hni23.vn", "Manager123")
        mgr.select_date(2026, 12, 6)
        staff.cloud_login("nv.phuong@hni23.vn", "Staff1234")
        staff.staff_unlock("849901")
        staff.select_date(2026, 12, 6)
        staff.wait_cloud_synced(timeout_ms=15000)
        mgr.wait_cloud_synced(timeout_ms=15000)

        staff.enter_sec1_cell(6, "cuoc", 4, "1000000")
        staff.enter_sec1_cell(6, "cuoc", 4, "2000000")
        staff.wait_cloud_synced(timeout_ms=15000)
        mgr.page.wait_for_function(
            "() => (document.querySelector(\"input[data-fid='v-6-cuoc-4']\")?.value || '').includes('2.000.000')",
            timeout=12000,
        )

        mgr.enter_sec1_cell(6, "erp", 0, "8000000")
        mgr.page.locator("body").click(position={"x": 5, "y": 5})
        mgr.wait_cloud_synced(timeout_ms=15000)
        staff.page.wait_for_timeout(400)
        staff.wait_cloud_synced(timeout_ms=15000)

        staff.page.locator("body").click(position={"x": 5, "y": 5})
        staff.page.keyboard.press("Control+z")
        staff.wait_cloud_synced(timeout_ms=15000)
        mgr.page.wait_for_function(
            "() => (document.querySelector(\"input[data-fid='v-6-cuoc-4']\")?.value || '').includes('1.000.000')",
            timeout=15000,
        )
        mgr.wait_cloud_synced(timeout_ms=15000)
        assert parse_money_vn(staff.read_sec1_cell(6, "cuoc", 4)) == 1000000
        assert parse_money_vn(mgr.read_sec1_cell(6, "erp", 0)) == 8000000
        mgr.assert_no_runtime_errors()
        staff.assert_no_runtime_errors()
    finally:
        mgr.close()
        staff.close()
        h.server.drop_ns(ns.ns)


def t3_16(h: HNI23Harness) -> None:
    # M2-C2: Shared counter Staff A edits slot 4 offline/delayed -> Đổi NV -> Staff B edits slot 0 -> network restores -> BOTH persist
    ns = h.server.create_ns("t3_16")
    _seed_cloud_roles(ns, staff_slot="*")
    s = h.open_session(mode="cloud_gate", ns=ns, allow_offline_errors=True)
    try:
        s.cloud_login("nv.phuong@hni23.vn", "Staff1234")
        s.staff_unlock("849901")
        s.select_date(2026, 12, 6)
        s.context.set_offline(True)
        s.page.evaluate("() => window.dispatchEvent(new Event('offline'))")
        s.enter_sec1_cell(6, "cuoc", 4, "1550000")
        s.page.locator(".staff-status-strip button:has-text('Đổi NV')").click()
        s.staff_unlock("700102")
        s.select_date(2026, 12, 6)
        s.enter_sec1_cell(6, "cuoc", 0, "2650000")
        s.context.set_offline(False)
        s.page.evaluate("() => window.dispatchEvent(new Event('online'))")
        for _ in range(100):
            n4_now = ns.get_tree("stores/HNI23/months/2026-12/dayStaff/6/4")
            n0_now = ns.get_tree("stores/HNI23/months/2026-12/dayStaff/6/0")
            if n4_now is not None and n0_now is not None:
                break
            s.page.wait_for_timeout(150)
        s.wait_cloud_synced(timeout_ms=15000)
        n4 = ns.get_tree("stores/HNI23/months/2026-12/dayStaff/6/4")
        n0 = ns.get_tree("stores/HNI23/months/2026-12/dayStaff/6/0")
        assert n4 and json.loads(n4["payload"])["vals"]["cuoc"] == 1550000, f"Lost offline Staff A edit: {n4}"
        assert n0 and json.loads(n0["payload"])["vals"]["cuoc"] == 2650000, f"Lost offline Staff B edit: {n0}"
        s.assert_no_runtime_errors()
    finally:
        s.close()
        h.server.drop_ns(ns.ns)


def t3_17(h: HNI23Harness) -> None:
    # Race M2-C3 + M2-C4
    ns = h.server.create_ns("t3_17")
    _seed_cloud_roles(ns)
    mgr = h.open_session(mode="cloud_gate", ns=ns)
    staff = h.open_session(mode="cloud_gate", ns=ns)
    try:
        mgr.cloud_login("ql.toan@hni23.vn", "Manager123")
        mgr.select_date(2026, 12, 6)
        mgr.enter_sec1_cell(6, "erp", 0, "9000000")
        mgr.wait_cloud_synced(timeout_ms=15000)
        staff.cloud_login("nv.phuong@hni23.vn", "Staff1234")
        staff.staff_unlock("849901")
        staff.select_date(2026, 12, 6)
        staff.wait_cloud_synced(timeout_ms=15000)
        mgr.page.wait_for_timeout(300)
        mgr.wait_cloud_synced(timeout_ms=15000)

        # Open #clearDataModal cleanly before starting the delayed Staff push race
        # so remote renderApp() cannot detach #dayClearMenu mid-click.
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
            raise AssertionError("#clearDataModal failed to open before concurrent delete race")
        mgr.page.locator("#btnConfirmClearData").wait_for(state="visible", timeout=6000)
        mgr.page.locator("#btnConfirmClearData").click(timeout=10000)
        mgr.wait_dialog(timeout_ms=15000)

        ns.set_delay("dayStaff/6/", 2.5)
        staff.enter_sec1_cell(6, "cuoc", 4, "1200000")
        mgr.page.wait_for_timeout(350)
        mgr.accept_dialog(timeout_ms=15000)
        for _ in range(160):
            if mgr.ns.get_tree("stores/HNI23/months/2026-12/dayPublic/6") is None:
                break
            mgr.page.wait_for_timeout(50)
        ns.set_delay("dayStaff/6/", 0.0)
        mgr.wait_cloud_synced(timeout_ms=15000)
        staff.wait_cloud_synced(timeout_ms=15000)
        for _ in range(100):
            d6_now = mgr.ns.get_tree("stores/HNI23/months/2026-12/days/6")
            dp6_now = mgr.ns.get_tree("stores/HNI23/months/2026-12/dayPublic/6")
            if d6_now is None and dp6_now is None:
                break
            mgr.page.wait_for_timeout(100)
        mgr.page.wait_for_timeout(600)
        staff.wait_cloud_synced(timeout_ms=15000)
        mgr.wait_cloud_synced(timeout_ms=15000)
        day6 = mgr.ns.get_tree("stores/HNI23/months/2026-12/days/6")
        if day6 is not None:
            trail = [
                (seq, path.rsplit("/2026-12/", 1)[-1], kind, (val or {}).get("updatedBy") if isinstance(val, dict) else None)
                for seq, path, kind, val in mgr.ns.events
                if "/2026-12/" in path and "/6" in path and "daySlots/" not in path
            ]
            raise AssertionError(f"Day 6 was recreated after Manager delete; event trail: {trail}")
        assert parse_money_vn(mgr.read_sec1_cell(6, "erp", 0)) == 0
        mgr.assert_no_runtime_errors()
        staff.assert_no_runtime_errors()
    finally:
        mgr.close()
        staff.close()
        h.server.drop_ns(ns.ns)


def t3_18(h: HNI23Harness) -> None:
    # M2-C1 Region Admin resetCurrentMonth on active Cloud month
    ns = h.server.create_ns("t3_18")
    _seed_cloud_roles(ns)
    s = h.open_session(mode="cloud_gate", ns=ns)
    try:
        s.cloud_login("admin@hni23.vn", "Admin1234")
        s.select_date(2026, 12, 1)
        s.enter_sec1_cell(1, "erp", 0, "1000000")
        s.wait_cloud_synced(timeout_ms=15000)
        s.open_feature_group("clean")
        s.page.locator("#ddGroup-clean button:has-text('Xóa dữ liệu tháng')").click()
        s.page.locator("#resetMonthPwInput").fill("Admin1234")
        s.page.locator("#resetMonthPwModal button:has-text('Xác nhận')").click()
        with s.page.expect_download(timeout=15000):
            s.fill_prompt_dialog("XOA", timeout_ms=15000)
        s.accept_dialog(timeout_ms=15000)
        s.wait_cloud_synced(timeout_ms=15000)
        m_tree = ns.get_tree("stores/HNI23/months/2026-12")
        assert not (m_tree and m_tree.get("days")), f"C1 fail: days still present {m_tree}"
        s.assert_no_runtime_errors()
    finally:
        s.close()
        h.server.drop_ns(ns.ns)


def t3_19(h: HNI23Harness) -> None:
    # M2-S2#8 Late Submit: Manager locks Day 6 while Staff offline -> Staff edits & reconnects -> lateSubmits -> #lateSubmitChip -> Manager approves
    ns = h.server.create_ns("t3_19")
    _seed_cloud_roles(ns)
    mgr = h.open_session(mode="cloud_gate", ns=ns)
    staff = h.open_session(mode="cloud_gate", ns=ns, allow_http_403=True, allow_offline_errors=True)
    try:
        mgr.cloud_login("ql.toan@hni23.vn", "Manager123")
        mgr.select_date(2026, 12, 6)
        staff.cloud_login("nv.phuong@hni23.vn", "Staff1234")
        staff.staff_unlock("849901")
        staff.select_date(2026, 12, 6)

        staff.context.set_offline(True)
        staff.page.evaluate("() => window.dispatchEvent(new Event('offline'))")
        staff.enter_sec1_cell(6, "cuoc", 4, "1900000")
        staff.enter_denom(6, 4, 0, 4)
        mgr.page.locator("button:has-text('Khóa ngày')").click()
        mgr.page.locator("button:has-text('Đã khóa ngày')").wait_for(state="visible", timeout=6000)
        mgr.wait_cloud_synced(timeout_ms=15000)

        staff.context.set_offline(False)
        staff.page.evaluate("() => window.dispatchEvent(new Event('online'))")
        mgr.page.locator("#lateSubmitChip").wait_for(state="visible", timeout=8000)
        mgr.page.locator("#lateSubmitChip").click()
        mgr.page.locator("#lateSubmitModal.open").wait_for(state="visible", timeout=8000)
        assert "2.000.000" in mgr.page.locator("#lateSubmitModal").inner_text()
        dl_path, _ = mgr.capture_download(lambda: mgr.page.locator("#lateSubmitModal button:has-text('Tải')").first.click())
        assert "1900000" in dl_path.read_text(encoding="utf-8")
        mgr.page.locator("#lateSubmitModal button:has-text('Đã xử lý')").first.click()
        mgr.accept_dialog()
        mgr.page.wait_for_function("() => !document.getElementById('lateSubmitChip')", timeout=6000)
        assert mgr.page.locator("#lateSubmitChip").count() == 0
        mgr.assert_no_runtime_errors()
        staff.assert_no_runtime_errors()
    finally:
        mgr.close()
        staff.close()
        h.server.drop_ns(ns.ns)


def t3_20(h: HNI23Harness) -> None:
    # M2-S2#8 Preview Sandbox: Manager has dirty edit or exits preview -> real db unchanged & pending dirty flushes to Cloud
    ns = h.server.create_ns("t3_20")
    _seed_cloud_roles(ns)
    mgr = h.open_session(mode="cloud_gate", ns=ns)
    try:
        mgr.cloud_login("ql.toan@hni23.vn", "Manager123")
        mgr.select_date(2026, 12, 6)
        mgr.enter_sec1_cell(6, "erp", 0, "5123000")
        # Immediately enter preview staff sandbox before debounce finishes
        mgr.open_feature_group("sec")
        mgr.page.locator("#btnPreviewStaffMenu").click()
        if mgr.page.locator("#staffErpUnlockModal.open").is_visible():
            mgr.staff_unlock("849901")
        mgr.select_date(2026, 12, 6)
        mgr.enter_sec1_cell(6, "cuoc", 4, "9999999")
        mgr.page.locator("#previewStaffBanner button:has-text('Thoát xem thử')").click()
        mgr.page.wait_for_timeout(1200)
        assert parse_money_vn(mgr.read_sec1_cell(6, "erp", 0)) == 5123000
        assert parse_money_vn(mgr.read_sec1_cell(6, "cuoc", 4)) == 0
        d6_cloud = ns.get_tree("stores/HNI23/months/2026-12/days/6")
        assert d6_cloud and json.loads(d6_cloud["payload"])["vals"]["erp"][0] == 5123000
        mgr.assert_no_runtime_errors()
    finally:
        mgr.close()
        h.server.drop_ns(ns.ns)


def t3_21(h: HNI23Harness) -> None:
    # Act-As-Staff + image_2.png values (Manager imports reports, switches Act-As-Staff Phương, enters denoms, confirms)
    ns = h.server.create_ns("t3_21")
    _seed_cloud_roles(ns)
    mgr = h.open_session(mode="cloud_gate", ns=ns)
    try:
        img2 = load_golden()["image_2_png_day6_phuong"]
        mgr.cloud_login("ql.toan@hni23.vn", "Manager123")
        mgr.select_date(2026, 12, 6)
        mgr.enter_sec1_cell(6, "erp", 4, str(img2["erp"]))
        mgr.enter_sec1_cell(6, "mb_qr_code", 4, str(img2["mb_qr_code"]))
        mgr.enter_sec1_cell(6, "dv098", 4, str(img2["dv098"]))
        mgr.page.locator("#btnHeaderActAs").click()
        mgr.page.locator("#actAsStaffModal.open").wait_for(state="visible", timeout=3000)
        mgr.page.locator("#actAsStaffModal button:has-text('Phương')").click()
        for k, qty in enumerate(img2["staffDenoms"]):
            if qty:
                mgr.enter_denom(6, 4, k, qty)
        mgr.page.locator("#staffConfirmFab").click()
        mgr.accept_dialog()
        mgr.page.locator("#askPrintSlipModal.open #btnAskPrintNo").click()
        # endStaffSession() automatically exits Act-As-Staff back to Manager view
        mgr.page.locator("#btnHeaderBackMgr").wait_for(state="hidden", timeout=4000)
        mgr.wait_cloud_synced(timeout_ms=15000)
        assert parse_money_vn(mgr.read_sec1_cell(6, "erp", 4)) == img2["erp"]
        d6 = ns.get_tree("stores/HNI23/months/2026-12/days/6")
        assert d6 and json.loads(d6["payload"])["vals"]["dv098"][4] == img2["dv098"]
        mgr.assert_no_runtime_errors()
    finally:
        mgr.close()
        h.server.drop_ns(ns.ns)


def t3_22(h: HNI23Harness) -> None:
    # Admin issues temp code & kicks active Staff -> kicked tab signs out; temp login opens #forceChangePwModal
    ns = h.server.create_ns("t3_22")
    _seed_cloud_roles(ns)
    admin: PageSession | None = h.open_session(mode="cloud_gate", ns=ns)
    staff: PageSession | None = h.open_session(mode="cloud_gate", ns=ns)
    try:
        staff.cloud_login("nv.phuong@hni23.vn", "Staff1234")
        staff.staff_unlock("849901")
        staff.wait_cloud_synced(timeout_ms=15000)

        admin.cloud_login("admin@hni23.vn", "Admin1234")
        admin.page.locator("#btnCloudSync").click(timeout=15000)
        admin.unlock_cloud_setup_tab(timeout_ms=15000)
        admin.page.wait_for_function("() => document.getElementById('regionRolesList')?.innerText.includes('nv.phuong')", timeout=15000)
        row = admin.page.locator("#regionRolesList tr:has-text('nv.phuong')")
        row.locator("button:has-text('Mã tạm')").click(timeout=15000)
        admin.accept_dialog(timeout_ms=15000)
        temp_msg = admin.accept_dialog(timeout_ms=15000)
        m_code = re.search(r"\b([A-Z0-9]{8})\b", temp_msg)
        assert m_code, f"Temp code not found in msg: {temp_msg}"
        temp_code = m_code.group(1)

        # Kicked staff session auto-signs-out to #cloudLoginGate
        staff.page.wait_for_function("() => document.body.classList.contains('cloud-gate-locked')", timeout=12000)
        staff.drain_dialogs(timeout_ms=15000)
        admin.assert_no_runtime_errors()
        staff.close()
        staff = None
        admin.close()
        admin = None

        # Login with username + temp_code -> #forceChangePwModal appears
        staff2 = h.open_session(mode="cloud_gate", ns=ns, cloud_config_overrides={"gatewayUrl": f"/__mock_gateway__/{ns.ns}"})
        try:
            staff2.cloud_login("nv.phuong", temp_code)
            staff2.page.locator("#forceChangePwModal.open").wait_for(state="visible", timeout=10000)
            staff2.page.wait_for_function("() => !document.body.classList.contains('app-just-unlocked')", timeout=10000)
            staff2.page.wait_for_timeout(280)
            staff2.page.locator("#fcpNew").fill("NewStaffPw99")
            staff2.page.locator("#fcpNew2").fill("NewStaffPw99")
            staff2.page.locator("#forceChangePwModal button:has-text('Lưu')").click(timeout=15000)
            staff2.accept_dialog(timeout_ms=15000)
            staff2.assert_no_runtime_errors()
        finally:
            staff2.close()
    finally:
        if admin is not None:
            admin.close()
        if staff is not None:
            staff.close()
        h.server.drop_ns(ns.ns)


def t3_23(h: HNI23Harness) -> None:
    # openCloudAuditLog filters & CSV export
    ns = h.server.create_ns("t3_23")
    _seed_cloud_roles(ns)
    s = h.open_session(mode="cloud_gate", ns=ns)
    try:
        s.cloud_login("admin@hni23.vn", "Admin1234")
        s.select_date(2026, 12, 1)
        s.enter_sec1_cell(1, "erp", 0, "2000000")
        s.lock_day()
        s.wait_cloud_synced(timeout_ms=15000)
        s.page.locator("#btnCloudSync").click(timeout=15000)
        s.page.locator("#cloudSyncModal.open").wait_for(state="visible", timeout=10000)
        s.page.wait_for_timeout(260)
        s.page.locator("#cloudConnectedActionsBox button:has-text('Nhật ký thao tác')").click(timeout=15000)
        s.page.locator("#auditLogModal.open").wait_for(state="visible", timeout=12000)
        s.page.wait_for_timeout(260)
        s.page.locator("#auditSearchInput").fill("Khóa")
        s.page.wait_for_timeout(120)
        assert "Khóa" in s.page.locator("#auditLogTableWrap").inner_text()
        dl_path, fname = s.capture_download(lambda: s.page.locator("#auditLogModal button:has-text('CSV')").click(timeout=15000), timeout_ms=15000)
        assert fname.endswith(".csv") and dl_path.read_text(encoding="utf-8-sig").strip()
        s.page.locator("#auditLogModal button:has-text('Đóng')").first.click(timeout=15000)
        s.assert_no_runtime_errors()
    finally:
        s.close()
        h.server.drop_ns(ns.ns)


def t3_24(h: HNI23Harness) -> None:
    # 7-day Cloud backup create & restore
    ns = h.server.create_ns("t3_24")
    _seed_cloud_roles(ns)
    s = h.open_session(mode="cloud_gate", ns=ns)
    try:
        s.cloud_login("admin@hni23.vn", "Admin1234")
        s.select_date(2026, 12, 1)
        s.enter_sec1_cell(1, "erp", 0, "7654000")
        s.wait_cloud_synced(timeout_ms=15000)
        s.page.locator("#btnCloudSync").click(timeout=15000)
        s.page.locator("#cloudSyncModal.open").wait_for(state="visible", timeout=10000)
        s.page.wait_for_timeout(260)
        s.page.locator("#cloudConnectedActionsBox button:has-text('Sao lưu Cloud 7 ngày')").click(timeout=15000)
        s.page.locator("#cloudBackupModal.open").wait_for(state="visible", timeout=10000)
        s.page.wait_for_timeout(260)
        s.page.locator("#cloudBackupModal button:has-text('Sao lưu ngay bây giờ')").click(timeout=15000)
        s.page.locator("#cloudBackupModal table.rr-table").wait_for(state="visible", timeout=12000)
        s.page.locator("#cloudBackupModal button:has-text('Đóng')").first.click(timeout=15000)
        s.page.locator("#cloudSyncModal button:has-text('Đóng')").first.click(timeout=15000)

        s.enter_sec1_cell(1, "erp", 0, "100000")
        s.wait_cloud_synced(timeout_ms=15000)
        s.page.locator("#btnCloudSync").click(timeout=15000)
        s.page.locator("#cloudSyncModal.open").wait_for(state="visible", timeout=10000)
        s.page.wait_for_timeout(260)
        s.page.locator("#cloudConnectedActionsBox button:has-text('Sao lưu Cloud 7 ngày')").click(timeout=15000)
        s.page.locator("#cloudBackupModal.open").wait_for(state="visible", timeout=10000)
        s.page.wait_for_timeout(260)
        s.page.locator("#cloudBackupModal button:has-text('Khôi phục')").first.click(timeout=15000)
        with s.page.expect_download(timeout=15000):
            s.accept_dialog(timeout_ms=15000)
        s.accept_dialog(timeout_ms=15000)
        assert parse_money_vn(s.read_sec1_cell(1, "erp", 0)) == 7654000
        s.assert_no_runtime_errors()
    finally:
        s.close()
        h.server.drop_ns(ns.ns)


def t3_25(h: HNI23Harness) -> None:
    # exportWebNetlifyHTML (14-file Web PWA bundle) + toroi.b64 opens cleanly
    ns = h.server.create_ns("t3_25")
    _seed_cloud_roles(ns)
    s = h.open_session(mode="cloud_gate", ns=ns)
    try:
        s.cloud_login("admin@hni23.vn", "Admin1234")
        downloads: list[str] = []

        def on_dl(dl):
            dl.save_as(str(s.tmp_dir / dl.suggested_filename))
            downloads.append(dl.suggested_filename)

        s.page.on("download", on_dl)
        try:
            s.page.locator("#btnCloudSync").click()
            s.page.locator("#cloudConnectedActionsBox button:has-text('Tải bộ file đưa lên Web')").click()
            s.page.wait_for_function("() => document.querySelectorAll('.hni-dlg-bd').length > 0", timeout=40000)
            s.accept_dialog()
            s.page.locator("#cloudSyncModal button:has-text('Đóng')").first.click()
            s.page.wait_for_timeout(300)
        finally:
            try:
                s.page.remove_listener("download", on_dl)
            except Exception:
                pass
        assert len(downloads) == 14 and set(downloads) == set(HNI_PWA_FILES_ALL), (
            f"Expected exact 14 HNI_PWA_FILES, got {len(downloads)}: {downloads}"
        )
        for asset in ("html2canvas.min.js", "chunk-reports.js", "chunk-export.js", "chunk-admin.js"):
            assert (s.tmp_dir / asset).stat().st_size > 0, f"Empty exported asset {asset}"
        exp_html = (s.tmp_dir / "index.html").read_text(encoding="utf-8")
        assert ('"db":{}' in exp_html or '"db": {}' in exp_html) and '"requireCloudLogin":true' in exp_html
        assert "@font-face" in (s.tmp_dir / "hni-fonts.css").read_text(encoding="utf-8")
        assert "window.__HNI_TOROI_B64" in (s.tmp_dir / "toroi.b64").read_text(encoding="utf-8")
        s.page.locator("#btnFeatureMenu").click()
        s.page.locator("#ddItemToRoi").click()
        s.page.locator("#toRoiOverlay.open").wait_for(state="visible", timeout=10000)
        s.page.wait_for_function("() => Boolean(document.querySelector('#toRoiFrameHost iframe'))", timeout=10000)
        s.page.frame_locator("#toRoiFrameHost iframe").locator("#drop").wait_for(state="visible", timeout=15000)
        s.page.keyboard.press("Escape")
        s.page.locator("#toRoiOverlay.open").wait_for(state="hidden", timeout=5000)
        s.assert_no_runtime_errors()
    finally:
        s.close()
        h.server.drop_ns(ns.ns)


def t3_26(h: HNI23Harness) -> None:
    # Prune >3 months preserves vals/denoms/locked 100% while stripping raw sharedReports/cardPool/hd098
    s = _setup_day(h, 1)
    try:
        s.select_date(2026, 6, 1)
        s.configure_hni23_staff()
        s.upload_smart_files([BASELINE_DIR / "baseline_bccs2_20261201.xlsx", BASELINE_DIR / "baseline_card_20261201.xlsx"])
        s.accept_dialog()
        s.accept_dialog()
        s.close_batch_summary_modal()
        s.enter_denom(1, 0, 0, 7)
        s.lock_day()

        s.select_date(2026, 12, 1)
        s.open_feature_group("bk")
        s.page.locator("#ddGroup-bk button:has-text('Sao lưu theo tháng')").click()
        s.page.locator("#monthBackupModal.open").wait_for(state="visible", timeout=8000)
        with s.page.expect_download(timeout=15000):
            s.page.locator("#monthBackupModal tr:has-text('06/2026') button:has-text('Tải')").click()
        s.page.locator("#monthBackupModal tr:has-text('06/2026') button:has-text('Nén')").click()
        s.accept_dialog()
        s.page.wait_for_timeout(150)
        s.page.locator("#monthBackupModal button:has-text('Đóng')").first.click()

        s.select_date(2026, 6, 1)
        assert parse_money_vn(s.read_sec1_cell(1, "dv098", 0)) == 285000
        assert s.page.locator("input[data-fid='sd-1-0-0']").input_value() == "7"
        assert "Đã khóa ngày" in s.page.locator("#dayUploadBar").inner_text()
        assert s.page.locator("button.hd098-main").count() == 0
        s.assert_no_runtime_errors()
    finally:
        s.close()


def t3_27(h: HNI23Harness) -> None:
    # Offline Password + Daily DDMM + Lock + reload rate limit persistence
    s = h.open_session(mode="offline")
    try:
        s.open_feature_group("sec")
        s.page.locator("#btnPwManage").click()
        if not s.page.locator("#pwDailyChk").is_checked():
            s.page.locator("#pwDailyChk").check()
        s.page.locator("#pwModal button:has-text('Lưu mật khẩu')").click()
        s.accept_dialog()
        s.page.locator("#btnLockNow").click()
        s.page.wait_for_function("() => document.body.classList.contains('app-locked')", timeout=3000)
        for _ in range(5):
            s.page.locator("#unlockPwInput").fill("0000")
            s.page.locator("#unlockBtn").click()
            s.page.wait_for_timeout(40)
        s.page.reload(wait_until="domcontentloaded")
        s.wait_ready()
        assert "app-locked" in (s.page.locator("body").get_attribute("class") or "")
        s.page.locator("#unlockBtn").click()
        assert "đợi" in s.page.locator("#unlockErr").inner_text().lower()
        s.assert_no_runtime_errors()
    finally:
        s.close()


def t3_28(h: HNI23Harness) -> None:
    # Mobile 375x812 full overlay sweep: audit -> day-1 (#btnHdrBack + #mgrSessionChip + #mgrReceiptFab + #lateSubmitChip)
    ns = h.server.create_ns("t3_28")
    _seed_cloud_roles(ns)
    ns.seed_tree("stores/HNI23/lateSubmits/k1", {"ts": {".sv": "timestamp"}, "by": "nv.phuong@hni23.vn", "mk": "2026-12", "dk": "1", "slot": 4, "reason": "Test mobile", "payload": "{}"})
    s = h.open_session(mode="cloud_gate", ns=ns, viewport=(375, 812), has_touch=True)
    try:
        s.cloud_login("ql.toan@hni23.vn", "Manager123")
        s.select_date(2026, 12, 1)
        s.enter_sec1_cell(1, "erp", 0, "1000000")
        s.page.locator("#btnFeatureMenu").click()
        s.page.locator("#ddItemAudit").click()
        s.select_date(2026, 12, 1)
        s.page.locator("#lateSubmitChip").wait_for(state="visible", timeout=5000)
        metrics = s.page.evaluate("""() => {
            const docOv = document.documentElement.scrollWidth > window.innerWidth;
            const chip = document.getElementById('lateSubmitChip').getBoundingClientRect();
            const fab = document.getElementById('mgrReceiptFab').getBoundingClientRect();
            const back = document.getElementById('btnHdrBack').getBoundingClientRect();
            const inpFs = parseFloat(getComputedStyle(document.querySelector("input[data-fid='v-1-erp-0']")).fontSize);
            return {
                docOv,
                inpFs,
                chip: { left: chip.left, top: chip.top, right: chip.right, bottom: chip.bottom },
                fab: { left: fab.left, top: fab.top, right: fab.right, bottom: fab.bottom },
                back: { left: back.left, top: back.top, right: back.right, bottom: back.bottom }
            };
        }""")
        assert not metrics["docOv"], f"Horizontal overflow on 375x812: {metrics}"
        assert metrics["inpFs"] >= 12.0, f"Primary input font size < 12px: {metrics['inpFs']}"
        assert not rects_overlap(metrics["chip"], metrics["fab"]), f"Chip/FAB overlap on 375x812: {metrics}"
        assert not rects_overlap(metrics["back"], metrics["fab"]), f"Back/FAB overlap on 375x812: {metrics}"
        s.assert_no_runtime_errors()
    finally:
        s.close()
        h.server.drop_ns(ns.ns)


def t3_29(h: HNI23Harness) -> None:
    # F2+F3+F5+F6: Mixed-format batch (UTF-16LE CSV + SpreadsheetML XML + HTML-as-.xls) with VN numbers & auto-date detection
    s = _setup_day(h, 5)
    try:
        html_bccs = (
            "<html><body><table>"
            "<tr><td>Từ ngày:</td><td>05/12/2026</td></tr>"
            "<tr><th>TT</th><th>Mã hàng</th><th>Mặt hàng</th><th>Số lượng</th><th>Đơn giá</th><th>Tiền có VAT</th></tr>"
            "<tr><td>2200240005 | PHUONGNV02_HNI_NVBH_DLXNK - Đinh Thanh Phương</td><td></td><td></td><td>1</td><td></td><td>500.000đ</td></tr>"
            "<tr><td>CTV/ĐL làm dịch vụ</td><td></td><td></td><td>1</td><td></td><td>500.000đ</td></tr>"
            "<tr><td>1</td><td>DS_DD</td><td>Đổi SIM</td><td>1</td><td>500.000đ</td><td>500.000đ</td></tr>"
            "<tr><td>BankPlus thu tiền KH tại quầy</td><td></td><td></td><td>1</td><td></td><td>1.250.000 VNĐ</td></tr>"
            "</table></body></html>"
        ).encode("utf-8")
        bccs_path = s.tmp_dir / "bccs2_20261205.xls"
        bccs_path.write_bytes(html_bccs)
        s.upload_smart_files([
            EDGE_DIR / "edge_csv_utf16le.csv",
            EDGE_DIR / "edge_spreadsheetml.xls",
            bccs_path,
        ])
        s.close_batch_summary_modal()
        assert parse_money_vn(s.read_sec1_cell(5, "payoo", 2)) == 1390000
        assert parse_money_vn(s.read_sec1_cell(5, "erp", 2)) == 4200000
        assert parse_money_vn(s.read_sec1_cell(5, "dv098", 4)) == 500000
        assert parse_money_vn(s.read_sec1_cell(5, "bank", 4)) == 1250000
        s.assert_no_runtime_errors()
    finally:
        s.close()


def t3_30(h: HNI23Harness) -> None:
    # F10+F13: Product summary ERP reconciliation combined with BCCS2 BankPlus + CCQ assignment
    s = _setup_day(h, 1)
    try:
        bccs_ccq_d1 = make_in_memory_xlsx([
            (1, {"A": "Từ ngày:", "B": "01/12/2026"}),
            (2, {"A": "TT", "B": "Mã hàng", "C": "Mặt hàng", "G": "Số lượng", "H": "Đơn giá", "K": "Tiền có VAT"}),
            (3, {"A": "2200240005 | PHUONGNV02_HNI_NVBH_DLXNK - Đinh Thanh Phương", "G": 1, "K": 145000}),
            (4, {"A": "CTV/ĐL làm dịch vụ", "G": 1, "K": 100000}),
            (5, {"A": "1", "B": "DS_DD", "C": "Đổi SIM", "G": 1, "H": 100000, "K": 100000}),
            (6, {"A": "BankPlus thu tiền KH tại quầy", "G": 1, "K": 250000}),
            (7, {"A": "Chuyển chủ quyền không cấp SIM", "G": 1, "K": 45000}),
        ], filename="bccs_ccq_20261201.xlsx")
        bccs_ccq_path = s.tmp_dir / bccs_ccq_d1["name"]
        bccs_ccq_path.write_bytes(bccs_ccq_d1["buffer"])
        s.upload_smart_files([
            BASELINE_DIR / "baseline_erp_per_staff_20261201.xlsx",
            BASELINE_DIR / "baseline_card_20261201.xlsx",
            BASELINE_DIR / "baseline_erp_product_summary_20261201.xlsx",
            bccs_ccq_path,
        ])
        s.page.locator("#bccsCcqModal.open").wait_for(state="visible", timeout=8000)
        s.page.locator("#bccsCcqTbody input[type='checkbox']").first.check()
        s.page.locator("#bccsCcqTbody select").first.select_option("4")
        s.page.locator("#btnApplyBccsCcq").click()
        s.page.locator("#bccsCcqModal.open").wait_for(state="hidden", timeout=4000)
        s.page.locator("#importBatchSummaryModal.open").wait_for(state="visible", timeout=10000)
        dets = s.page.locator("#importBatchSummaryModal .ibs-det")
        for i in range(dets.count()):
            if dets.nth(i).get_attribute("open") is None:
                dets.nth(i).locator("summary").click()
        ibs_txt = s.page.locator("#importBatchSummaryModal").inner_text()
        assert "459.785.000" in ibs_txt and "36.765.000" in ibs_txt, ibs_txt
        s.close_batch_summary_modal()
        assert parse_money_vn(s.read_sec1_cell(1, "dv098", 4)) == 145000
        assert parse_money_vn(s.read_sec1_cell(1, "bank", 4)) == 250000
        kpi = s.read_kpi_strip_text()
        assert "36.765.000" in kpi
        s.assert_no_runtime_errors()
    finally:
        s.close()


def get_checks() -> list[CheckTuple]:
    return [
        ("T3-01", "F1+F4+F9+F11+F13+F15+F18+F19", "Full 4-file smart drop -> golden calcDay(1) & optimalSplit", t3_01),
        ("T3-02", "F8+F7+F11+F13", "Unknown staff assigned day-only in BCCS2 -> Card auto-matches", t3_02),
        ("T3-03", "F11+F12+F18", "Card Lên hộ claim -> temp adj -> Manager approves permanent", t3_03),
        ("T3-04", "F15+F16+F18", "CK DV reduction clears claims -> Ctrl+Z restores value & claims", t3_04),
        ("T3-05", "F13+F14+F21", "BCCS2 CCQ + sibling SME + N/A qty -> HD 098 excludes SME & zero NaN", t3_05),
        ("T3-06", "F15+F20+F22", "CRM auto-note -> Ctrl+K search CRM -> jump -> lock day", t3_06),
        ("T3-07", "F18+F19+F20", "Mục I edits invalidate and recalculate Mục III/V optimal split", t3_07),
        ("T3-08", "F19+F20+F21", "Custom depositor -> Mục V -> print media -> Excel offline consistency", t3_08),
        ("T3-09", "F19+F21", "Merge Nộp gộp Days 5..6 image.png parity & print", t3_09),
        ("T3-10", "F20+F22+F18", "Saturday satSubmit Không -> Có updates Sunday & Audit/Summary", t3_10),
        ("T3-11", "F17+F24+F18", "Staff shared pull -> denom diff reason -> Manager sees in #mgrReceiptModal", t3_11),
        ("T3-12", "F21+F24", "Manager locks Day 1, receives cash & exports V9.0 Handover Excel", t3_12),
        ("T3-13", "F21+F23+F24", "Pinned personal Staff confirms close -> prints slip -> auto-signs-out", t3_13),
        ("T3-14", "F21+F20+F23", "XSS backup restore -> exportWebNetlifyHTML -> zero XSS & zero PII leak", t3_14),
        ("T3-15", "F24+F16", "Staff Ctrl+Z after Manager edit reverts Staff slot only", t3_15),
        ("T3-16", "F24", "Shared counter Staff A -> B switch offline -> reconnect persists both (M2-C2)", t3_16),
        ("T3-17", "F24", "Concurrent Staff edit vs Manager delete day race (M2-C3/C4)", t3_17),
        ("T3-18", "F24+F21", "Region Admin resetCurrentMonth deletes Cloud month cleanly (M2-C1)", t3_18),
        ("T3-19", "F24", "Late submit after lock -> #lateSubmitChip -> Manager approves (M2-S2#8)", t3_19),
        ("T3-20", "F24", "Manager Staff Preview sandbox exit keeps real db & flushes dirty (M2-S2#8)", t3_20),
        ("T3-21", "F24", "Act-As-Staff Phương image_2.png values -> confirms -> exits to Manager", t3_21),
        ("T3-22", "F23+F24", "Admin issues temp code & kicks active Staff -> #forceChangePwModal", t3_22),
        ("T3-23", "F22+F23+F24", "Cloud Audit Log search filters & CSV export", t3_23),
        ("T3-24", "F24+F21", "7-day Cloud backup creation & restore", t3_24),
        ("T3-25", "F25+F24", "Export Web PWA 14-file bundle & launch Toroi overlay", t3_25),
        ("T3-26", "F21", "Prune >3 months strips raw reports while keeping vals/denoms/locked", t3_26),
        ("T3-27", "F18+F23+F25", "Daily DDMM lock + 5-fail rate limit survives reload", t3_27),
        ("T3-28", "F22+F23", "Mobile 375x812 overlay sweep (#btnHdrBack + #lateSubmitChip + #mgrReceiptFab)", t3_28),
        ("T3-29", "F2+F3+F5+F6", "Multi-format mixed batch (UTF-16LE CSV + SpreadsheetML + HTML .xls) VN numbers & date detection", t3_29),
        ("T3-30", "F10+F13", "Product summary ERP reconciliation combined with BCCS2 BankPlus & CCQ assignment", t3_30),
    ]
