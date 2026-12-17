#!/usr/bin/env python3
"""
Tier 4: Realistic End-to-End Store Shift & Responsive Scenarios (14 scenarios).
Strictly opaque-box browser UI interactions via Playwright.
"""

from __future__ import annotations

import hashlib
import json
import re
from typing import Callable

from harness import (
    BASELINE_DIR,
    EDGE_DIR,
    HNI23Harness,
    PageSession,
    UPLOAD_DIR,
    contrast_ratio,
    load_golden,
    make_in_memory_xlsx,
    parse_hd098_xlsx,
    parse_money_vn,
    parse_spreadsheetml_xls,
    rects_overlap,
)

CheckTuple = tuple[str, str, str, Callable[[HNI23Harness], None]]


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


def t4_01(h: HNI23Harness) -> None:
    # Full Store Day 1 End-to-End Closing using real read-only /home/antigravity/upload/*.xlsx + per-staff ERP baseline
    s = _setup_day(h, 1)
    upload_pairs = [
        (UPLOAD_DIR / "Báo_cáo_thanh_toán_thẻ.xlsx", BASELINE_DIR / "baseline_card_20261201.xlsx"),
        (UPLOAD_DIR / "BCCS2_REPORT_SALE_DOANHTHU_XNK_20261206_(1).xlsx", BASELINE_DIR / "baseline_bccs2_20261201.xlsx"),
        (UPLOAD_DIR / "Bao_cao_chi_tiet_so_du_tai_khoan_ngan_hang_cua_sieu_thi_06122026_095841.xlsx", BASELINE_DIR / "baseline_ck_dv_20261201.xlsx"),
        (UPLOAD_DIR / "Tổng_hợp_bán_hàng.xlsx", BASELINE_DIR / "baseline_erp_product_summary_20261201.xlsx"),
    ]
    upload_files = [real_p if real_p.is_file() else base_p for real_p, base_p in upload_pairs]
    pre_hashes = {p: hashlib.sha256(p.read_bytes()).hexdigest() for p in upload_files}
    try:
        golden = load_golden()["day1"]
        s.upload_smart_files([BASELINE_DIR / "baseline_erp_per_staff_20261201.xlsx", *upload_files])
        s.close_batch_summary_modal()
        for slot, val in enumerate(golden["inputs"]["ck_dv"][:5]):
            if val:
                s.enter_sec1_cell(1, "ck_dv", slot, str(val))
        for slot in range(5):
            for k, qty in enumerate(golden["inputs"]["staffDenoms"][slot]):
                if qty:
                    s.enter_denom(1, slot, k, qty)

        kpi = s.read_kpi_strip_text()
        assert "36.765.000" in kpi and "13.205.000" in kpi and "49.970.000" in kpi

        hd_path, hd_name = s.capture_download(lambda: s.page.locator("button.hd098-main").click())
        assert hd_name == golden["hd098"]["fileName"]
        hd_parsed = parse_hd098_xlsx(hd_path)
        assert sum(int(round(float(r["H"]["v"]))) for r in hd_parsed["rows"][1:]) == 1675000

        s.page.locator("button:has-text('In & Báo cáo')").click()
        s.page.locator("#dayPrintMenu button:has-text('Biên bản bàn giao ca')").click()
        s.page.locator("#btnHoModeAll").click()
        ho_path, _ = s.capture_download(lambda: s.page.locator("#btnExportHandoverExcel").click())
        ho_raw = parse_spreadsheetml_xls(ho_path)["raw_text"]
        assert "36550000" in ho_raw and "13420000" in ho_raw
        s.page.locator("#handoverModal button:has-text('Đóng')").first.click()

        s.page.locator("#print-zone button:has-text('In giấy nộp tiền')").click()
        assert s.get_print_calls() == 1

        s.open_feature_group("bk")
        m_path, _ = s.capture_download(lambda: s.page.locator("#ddGroup-bk button:has-text('Xuất Excel')").click())
        m_parsed = parse_spreadsheetml_xls(m_path)
        assert len(m_parsed["sheets"]) == 32

        s.lock_day()
        assert "Đã khóa ngày" in s.page.locator("#dayUploadBar").inner_text()
        s.assert_no_runtime_errors()
        for p, h0 in pre_hashes.items():
            assert hashlib.sha256(p.read_bytes()).hexdigest() == h0, f"Read-only upload file mutated: {p}"
    finally:
        s.close()


def t4_02(h: HNI23Harness) -> None:
    # Shared-Counter Kiosk Multi-Staff Shift
    ns = h.server.create_ns("t4_02")
    _seed_cloud_roles(ns, staff_slot="*")
    kiosk = h.open_session(mode="cloud_gate", ns=ns)
    mgr = h.open_session(mode="cloud_gate", ns=ns)
    try:
        mgr.cloud_login("ql.toan@hni23.vn", "Manager123")
        mgr.select_date(2026, 12, 6)
        e_buf = make_in_memory_xlsx([
            (1, {"A": "Từ ngày", "B": ": 06/12/2026"}),
            (2, {"A": "STT", "B": "MÃ NHÂN VIÊN", "C": "HỌ TÊN NHÂN VIÊN", "D": "DOANH SỐ BÁN"}),
            (3, {"A": 1, "B": "849901", "C": "Đinh Thanh Phương", "D": 2000000}),
            (4, {"A": 2, "B": "700101", "C": "Nguyễn Thu Trang", "D": 3000000}),
        ], filename="kiosk_erp.xlsx")
        mgr.upload_smart_files([e_buf])
        mgr.accept_dialog()
        mgr.wait_cloud_synced(timeout_ms=15000)

        kiosk.cloud_login("nv.phuong@hni23.vn", "Staff1234")
        kiosk.staff_unlock("849901")
        kiosk.select_date(2026, 12, 6)
        kiosk.pull_shared_if_needed()
        kiosk.page.wait_for_function("() => document.body.innerText.includes('2.000.000')", timeout=8000)
        kiosk.enter_denom(6, 4, 0, 4)  # 2,000,000
        kiosk.wait_cloud_synced(timeout_ms=15000)
        kiosk.page.locator("#staffConfirmFab").click()
        kiosk.accept_dialog("XÁC NHẬN ĐÃ CHỐT TIỀN", timeout_ms=15000)
        kiosk.page.locator("#askPrintSlipModal.open").wait_for(state="visible", timeout=15000)
        kiosk.page.locator("#askPrintSlipModal.open #btnAskPrintNo").click(timeout=15000)
        kiosk.page.locator("#askPrintSlipModal.open").wait_for(state="hidden", timeout=5000)
        kiosk.wait_cloud_synced(timeout_ms=15000)

        mgr.page.wait_for_function(
            "() => Array.from(document.querySelectorAll('#sec1-table tr.row-staff-confirm td')).filter(el => (el.textContent || '').includes('✓')).length >= 1",
            timeout=10000,
        )
        mgr.page.wait_for_timeout(1500)

        # #btnAskPrintNo ends Staff A's session automatically and reopens #staffErpUnlockModal for Trang (700101)
        kiosk.staff_unlock("700101")
        kiosk.select_date(2026, 12, 6)
        kiosk.pull_shared_if_needed()
        kiosk.page.wait_for_function("() => document.body.innerText.includes('3.000.000')", timeout=8000)
        kiosk.enter_denom(6, 2, 0, 6)  # 3,000,000
        kiosk.wait_cloud_synced(timeout_ms=15000)
        kiosk.page.locator("#staffConfirmFab").click()
        kiosk.accept_dialog("XÁC NHẬN ĐÃ CHỐT TIỀN", timeout_ms=15000)
        kiosk.page.locator("#askPrintSlipModal.open").wait_for(state="visible", timeout=15000)
        kiosk.page.locator("#askPrintSlipModal.open #btnAskPrintNo").click(timeout=15000)
        kiosk.page.locator("#askPrintSlipModal.open").wait_for(state="hidden", timeout=5000)
        kiosk.wait_cloud_synced(timeout_ms=15000)

        mgr.page.wait_for_function(
            "() => document.body.innerText.includes('2.000.000') && document.body.innerText.includes('3.000.000') && Array.from(document.querySelectorAll('#sec1-table tr.row-staff-confirm td')).filter(el => (el.textContent || '').includes('✓')).length >= 2",
            timeout=12000,
        )
        assert mgr.page.locator("#sec1-table tr.row-staff-confirm td:has-text('✓')").count() >= 2
        mgr.assert_no_runtime_errors()
        kiosk.assert_no_runtime_errors()
    finally:
        kiosk.close()
        mgr.close()
        h.server.drop_ns(ns.ns)


def t4_03(h: HNI23Harness) -> None:
    # Pinned Personal Staff Shift + Print Auto-Sign-Out (image_2.png parity)
    ns = h.server.create_ns("t4_03")
    _seed_cloud_roles(ns, staff_slot="4")
    s = h.open_session(mode="cloud_gate", ns=ns)
    try:
        img2 = load_golden()["image_2_png_day6_phuong"]
        e_buf = make_in_memory_xlsx([
            (1, {"A": "Từ ngày", "B": ": 06/12/2026"}),
            (2, {"A": "STT", "B": "MÃ NHÂN VIÊN", "C": "HỌ TÊN NHÂN VIÊN", "D": "DOANH SỐ BÁN"}),
            (3, {"A": 1, "B": "849901", "C": "Đinh Thanh Phương", "D": img2["erp"]}),
        ], filename="erp_p_06.xlsx")
        c_buf = make_in_memory_xlsx([
            (1, {"A": "BÁO CÁO THANH TOÁN THẺ"}),
            (2, {"A": "NGÀY", "B": "THU NGÂN", "C": "LOẠI THẺ", "D": "TIỀN THU", "E": "TIỀN CHI"}),
            (3, {"A": "06/12/2026", "B": "849901-Đinh Thanh Phương", "C": "MB QR Code", "D": img2["mb_qr_code"], "E": 0}),
        ], filename="card_p_06.xlsx")
        b_buf = make_in_memory_xlsx([
            (1, {"A": "Từ ngày:", "B": "06/12/2026"}),
            (2, {"A": "TT", "B": "Mã hàng", "C": "Mặt hàng", "G": "Số lượng", "H": "Đơn giá", "K": "Tiền có VAT"}),
            (3, {"A": "2200240005 | PHUONGNV02_HNI_NVBH_DLXNK - Đinh Thanh Phương", "G": 1, "K": img2["dv098"]}),
            (4, {"A": "CTV/ĐL làm dịch vụ", "G": 1, "K": img2["dv098"]}),
            (5, {"A": "1", "B": "DS_DD", "C": "Đổi SIM", "G": 1, "H": img2["dv098"], "K": img2["dv098"]}),
        ], filename="bccs_p_06.xlsx")
        s.cloud_login("nv.phuong@hni23.vn", "Staff1234")
        s.select_date(2026, 12, 6)
        s.upload_smart_files([e_buf, c_buf, b_buf])
        s.close_batch_summary_modal()
        for k, qty in enumerate(img2["staffDenoms"]):
            if qty:
                s.enter_denom(6, 4, k, qty)
        assert "15.960.000" in s.page.locator(".staff-denom-card").first.inner_text()
        s.page.locator("#staffConfirmFab").click()
        s.accept_dialog()
        s.page.locator("#askPrintSlipModal.open #btnAskPrintYes").click()
        s.page.locator("#ssShiftSel").select_option("ca1")
        s.page.locator("#ssManagerSel").select_option("Lê Ngọc Toán")
        s.page.locator("#staffSlipModal button:has-text('In Phiếu Chốt Tiền')").click()
        s.page.wait_for_function("() => document.body.classList.contains('cloud-gate-locked')", timeout=6000)
        s.assert_no_runtime_errors()
    finally:
        s.close()
        h.server.drop_ns(ns.ns)


def t4_04(h: HNI23Harness) -> None:
    # Weekend Rolling Debt & Saturday Merge (image.png parity)
    s = _setup_day(h, 5)  # Dec 5 = Sat
    try:
        img = load_golden()["image_png_merge"]
        s.enter_sec1_cell(5, "erp", 0, "73940000")
        s.page.locator("#sec4-card select").select_option("Không")
        s.select_date(2026, 12, 6)  # Dec 6 = Sun (automatically off-day)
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
        assert [int(s.page.locator(f"input[data-fid='msp-bm-{k}']").input_value()) for k in range(9)] == img["splitBM"]
        assert [int(s.page.locator(f"input[data-fid='msp-dv-{k}']").input_value()) for k in range(9)] == img["splitDV"]
        s.page.emulate_media(media="print")
        pz = s.page.locator("#print-zone").inner_text()
        assert img["wordsBM_ngan"] in pz and img["wordsDV_ngan"] in pz
        s.assert_no_runtime_errors()
    finally:
        s.close()


def t4_05(h: HNI23Harness) -> None:
    # Cross-Staff Card Claim Dispute & CK DV Claim/Exclude
    ns = h.server.create_ns("t4_05")
    _seed_cloud_roles(ns)
    mgr = h.open_session(mode="cloud_gate", ns=ns)
    s1 = h.open_session(mode="cloud_gate", ns=ns)
    s2 = h.open_session(mode="cloud_gate", ns=ns)
    try:
        mgr.cloud_login("ql.toan@hni23.vn", "Manager123")
        mgr.select_date(2026, 12, 6)
        c_buf = make_in_memory_xlsx([
            (1, {"A": "BÁO CÁO THANH TOÁN THẺ"}),
            (2, {"A": "NGÀY", "B": "THU NGÂN", "C": "LOẠI THẺ", "D": "TIỀN THU", "E": "TIỀN CHI"}),
            (3, {"A": "06/12/2026", "B": "700101-Nguyễn Thu Trang", "C": "Payoo", "D": 1390000, "E": 0}),
        ], filename="card_dispute.xlsx")
        ck_buf = make_in_memory_xlsx([
            (1, {"A": "Từ ngày: 06/12/2026"}),
            (2, {"A": "Ngày giao dịch", "D": "Ghi nợ", "E": "Ghi có", "G": "Tài khoản đối ứng", "H": "Bút toán", "I": "Mô tả"}),
            (3, {"A": "06/12/2026 10:00", "D": "0", "E": "450,000", "G": "111", "H": "FT_DISPUTE_1", "I": "CK"}),
        ], filename="ck_dispute.xlsx")
        mgr.upload_smart_files([c_buf, ck_buf])
        mgr.close_batch_summary_modal()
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
        s2.accept_dialog()  # confirm disputed claim against Phuong
        s2.page.locator("#cardPickModal button:has-text('Đóng')").first.click()
        s2.page.locator("#cardPickModal.open").wait_for(state="hidden", timeout=5000)
        s2.wait_cloud_synced(timeout_ms=15000)

        mgr.open_card_pick_modal()
        # Approve s1 (Phương) claim -> transfers 1.39M to Phương
        mgr.page.locator("#cardPickTbody button:has-text('Duyệt')").first.wait_for(state="visible", timeout=5000)
        mgr.page.locator("#cardPickTbody button:has-text('Duyệt')").first.click()
        mgr.accept_dialog()
        mgr.page.locator("#cardPickModal button:has-text('Đóng')").first.click()
        assert parse_money_vn(mgr.read_sec1_cell(6, "payoo", 4)) == 1390000
        mgr.assert_no_runtime_errors()
        s1.assert_no_runtime_errors()
        s2.assert_no_runtime_errors()
    finally:
        mgr.close()
        s1.close()
        s2.close()
        h.server.drop_ns(ns.ns)


def t4_06(h: HNI23Harness) -> None:
    # Offline Drop-Out & Late-Submission Recovery
    ns = h.server.create_ns("t4_06")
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
        staff.enter_sec1_cell(6, "cuoc", 4, "15960000")
        staff.enter_denom(6, 4, 0, 32)
        mgr.page.locator("button:has-text('Khóa ngày')").click()
        mgr.page.locator("button:has-text('Đã khóa ngày')").wait_for(state="visible", timeout=6000)
        mgr.wait_cloud_synced(timeout_ms=15000)

        staff.context.set_offline(False)
        staff.page.evaluate("() => window.dispatchEvent(new Event('online'))")
        mgr.page.locator("#lateSubmitChip").wait_for(state="visible", timeout=8000)
        mgr.page.locator("#lateSubmitChip").click()
        mgr.page.locator("#lateSubmitModal.open").wait_for(state="visible", timeout=8000)
        assert "16.000.000" in mgr.page.locator("#lateSubmitModal").inner_text()
        dl_path, _ = mgr.capture_download(lambda: mgr.page.locator("#lateSubmitModal button:has-text('Tải')").first.click())
        assert "15960000" in dl_path.read_text(encoding="utf-8")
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


def t4_07(h: HNI23Harness) -> None:
    # Manager Staff-Preview Sandbox vs Act-As-Staff Switch
    ns = h.server.create_ns("t4_07")
    _seed_cloud_roles(ns)
    mgr = h.open_session(mode="cloud_gate", ns=ns)
    try:
        mgr.cloud_login("ql.toan@hni23.vn", "Manager123")
        mgr.select_date(2026, 12, 6)
        mgr.open_feature_group("sec")
        mgr.page.locator("#btnPreviewStaffMenu").click()
        if mgr.page.locator("#staffErpUnlockModal.open").is_visible():
            mgr.staff_unlock("849901")
        mgr.select_date(2026, 12, 6)
        mgr.enter_sec1_cell(6, "cuoc", 4, "7777000")
        mgr.page.locator("#previewStaffBanner button:has-text('Thoát xem thử')").click()
        assert parse_money_vn(mgr.read_sec1_cell(6, "cuoc", 4)) == 0

        mgr.page.locator("#btnHeaderActAs").click()
        mgr.page.locator("#actAsStaffModal button:has-text('Phương')").click()
        mgr.enter_sec1_cell(6, "cuoc", 4, "1234000")
        mgr.page.locator("#btnHeaderBackMgr").click()
        mgr.page.locator("#btnHeaderBackMgr").wait_for(state="hidden", timeout=4000)
        mgr.wait_cloud_synced(timeout_ms=15000)
        assert parse_money_vn(mgr.read_sec1_cell(6, "cuoc", 4)) == 1234000
        mgr.assert_no_runtime_errors()
    finally:
        mgr.close()
        h.server.drop_ns(ns.ns)


def t4_08(h: HNI23Harness) -> None:
    # Multi-Month Rollover & Old-Month Pruning
    s = _setup_day(h, 1)
    try:
        s.select_date(2026, 6, 1)
        s.configure_hni23_staff()
        s.upload_smart_files([BASELINE_DIR / "baseline_card_20261201.xlsx"])
        s.accept_dialog()  # confirm Dec 1 vs June 1 date mismatch
        s.accept_dialog()  # accept card import summary
        s.enter_denom(1, 0, 0, 3)

        s.select_date(2026, 10, 31)
        s.enter_sec1_cell(31, "erp", 0, "5000000")
        s.select_date(2026, 11, 1)  # Nov 1, 2026 is Sunday (off-day) -> carries prevERP into N-1
        s.open_feature_group("cfg")
        s.page.locator("#ddItemMonthCfg").click()
        s.page.locator("#monthSettingsModal button:has-text('Tự lấy tồn cuối tháng trước')").click()
        s.page.wait_for_timeout(120)
        s.page.locator("#monthSettingsModal button:has-text('Xong')").click()
        assert parse_money_vn(s.page.locator("input[data-fid='debt-1-n1_erp']").input_value()) == 5000000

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
        assert parse_money_vn(s.read_sec1_cell(1, "mb_qr_code", 0)) == 3430000
        s.assert_no_runtime_errors()
    finally:
        s.close()


def t4_09(h: HNI23Harness) -> None:
    # Region Admin User Lifecycle & Emergency Recovery
    ns = h.server.create_ns("t4_09")
    _seed_cloud_roles(ns)
    admin = h.open_session(mode="cloud_gate", ns=ns)
    try:
        admin.cloud_login("admin@hni23.vn", "Admin1234")
        admin.select_date(2026, 12, 1)
        admin.enter_sec1_cell(1, "erp", 0, "6500000")
        admin.wait_cloud_synced(timeout_ms=15000)

        admin.page.locator("#btnCloudSync").click()
        admin.page.locator("#cloudConnectedActionsBox button:has-text('Sao lưu Cloud 7 ngày')").click()
        admin.page.locator("#cloudBackupModal.open").wait_for(state="visible", timeout=10000)
        admin.page.locator("#cloudBackupModal button:has-text('Sao lưu ngay bây giờ')").click()
        admin.page.locator("#cloudBackupModal table.rr-table").wait_for(state="visible", timeout=10000)
        admin.page.locator("#cloudBackupModal button:has-text('Đóng')").first.click()

        admin.unlock_cloud_setup_tab()
        admin.page.locator("#rrNewUser").fill("nv.life")
        admin.page.locator("#rrNewPw").fill("LifePass123")
        admin.page.locator("#rrNewName").fill("NV Lifecycle")
        admin.page.locator("#regionRolesCard button:has-text('Tạo & cấp quyền')").click()
        admin.accept_dialog()
        admin.accept_dialog()

        admin.page.locator("#regionRolesList tr:has-text('nv.life') button:has-text('Tạm khóa')").click()
        admin.accept_dialog()
        admin.page.locator("#regionRolesList tr:has-text('nv.life') button:has-text('Mở khóa')").click()
        admin.accept_dialog()
        admin.page.locator("#cloudSyncModal button:has-text('Đóng')").first.click()

        # Reset month & restore from 7-day backup
        admin.open_feature_group("clean")
        admin.page.locator("#ddGroup-clean button:has-text('Xóa dữ liệu tháng')").click()
        admin.page.locator("#resetMonthPwModal.open").wait_for(state="visible", timeout=10000)
        admin.page.locator("#resetMonthPwInput").fill("Admin1234")
        admin.page.locator("#resetMonthPwModal button:has-text('Xác nhận')").click()
        with admin.page.expect_download(timeout=15000):
            admin.fill_prompt_dialog("XOA", timeout_ms=15000)
        admin.accept_dialog(timeout_ms=15000)
        admin.wait_cloud_synced(timeout_ms=15000)
        assert parse_money_vn(admin.read_sec1_cell(1, "erp", 0)) == 0

        admin.page.locator("#btnCloudSync").click()
        admin.page.locator("#cloudConnectedActionsBox button:has-text('Sao lưu Cloud 7 ngày')").click()
        admin.page.locator("#cloudBackupModal.open").wait_for(state="visible", timeout=10000)
        admin.page.locator("#cloudBackupModal button:has-text('Khôi phục')").first.click()
        with admin.page.expect_download(timeout=15000):
            admin.accept_dialog(timeout_ms=15000)
        admin.accept_dialog(timeout_ms=15000)
        admin.wait_cloud_synced(timeout_ms=15000)
        assert parse_money_vn(admin.read_sec1_cell(1, "erp", 0)) == 6500000
        admin.assert_no_runtime_errors()
    finally:
        admin.close()
        h.server.drop_ns(ns.ns)


def t4_10(h: HNI23Harness) -> None:
    # PWA Installability, Service Worker Cache & Toroi Pricebook Launch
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
                hasFonts: Boolean(await f.match('./hni-fonts.css')),
            };
        }""")
        s.page.wait_for_function("() => Boolean(navigator.serviceWorker.controller)", timeout=8000)
        assert res.get("hasRoot") and res.get("hasManifest"), res
        assert res.get("hasChunkReports") and res.get("hasChunkExport") and res.get("hasChunkAdmin"), res
        assert not res.get("hasToroiInShell"), f"toroi.b64 should NOT be precached in hni23-* shell: {res}"
        assert res.get("hasFonts"), res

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
        assert extras_res.get("hasToroi"), f"Expected toroi.b64 cached in hni-extras-* after launch: {extras_res}"
        s.assert_no_runtime_errors()
    finally:
        s.close()


def t4_11(h: HNI23Harness) -> None:
    # Responsive Viewport Sweep across 1366x860, 768x1024, 375x812
    for vp, touch in [((1366, 860), False), ((768, 1024), True), ((375, 812), True)]:
        ns = h.server.create_ns(f"t4_11_{vp[0]}")
        _seed_cloud_roles(ns)
        ns.seed_tree("stores/HNI23/lateSubmits/k1", {"ts": {".sv": "timestamp"}, "by": "nv.phuong@hni23.vn", "mk": "2026-12", "dk": "1", "slot": 4, "reason": "Viewport check", "payload": "{}"})
        s = h.open_session(mode="cloud_gate", ns=ns, viewport=vp, has_touch=touch)
        try:
            s.cloud_login("ql.toan@hni23.vn", "Manager123")
            s.select_date(2026, 12, 1)
            s.enter_sec1_cell(1, "erp", 0, "1000000")
            s.page.locator("#lateSubmitChip").wait_for(state="visible", timeout=5000)
            s.page.locator("#mgrReceiptFab svg.ui-ico").wait_for(state="visible", timeout=5000)
            m = s.page.evaluate("""() => {
                const docOv = document.documentElement.scrollWidth > window.innerWidth;
                const tb = document.getElementById('tabsBar');
                const tbCs = getComputedStyle(tb);
                const chip = document.getElementById('lateSubmitChip').getBoundingClientRect();
                const fab = document.getElementById('mgrReceiptFab').getBoundingClientRect();
                const inpFs = parseFloat(getComputedStyle(document.querySelector("input[data-fid='v-1-erp-0']")).fontSize);
                const ico = document.querySelector('#mgrReceiptFab .ui-ico');
                return {
                    docOv,
                    inpFs,
                    tbDisp: tbCs.display,
                    chip: { left: chip.left, top: chip.top, right: chip.right, bottom: chip.bottom },
                    fab: { left: fab.left, top: fab.top, right: fab.right, bottom: fab.bottom },
                    fabBg: getComputedStyle(document.getElementById('mgrReceiptFab')).backgroundColor,
                    icoFg: ico ? getComputedStyle(ico).color : ''
                };
            }""")
            assert not m["docOv"], f"Overflow at {vp}: {m}"
            assert m["inpFs"] >= 12.0, f"Input font < 12px at {vp}: {m['inpFs']}"
            assert not rects_overlap(m["chip"], m["fab"]), f"Chip/FAB overlap at {vp}: {m}"
            assert m["icoFg"], f"Expected #mgrReceiptFab .ui-ico rendered at {vp}: {m}"
            assert contrast_ratio(m["icoFg"], m["fabBg"]) >= 4.5, f"FAB contrast fail at {vp}"
            if vp[0] <= 860:
                assert m["tbDisp"] == "flex", f"Tablet tabsBar display fail at {vp}: {m['tbDisp']}"
            s.assert_no_runtime_errors()
        finally:
            s.close()
            h.server.drop_ns(ns.ns)


def t4_12(h: HNI23Harness) -> None:
    # Malicious / Corrupt Input & Security Audit
    ns = h.server.create_ns("t4_12")
    _seed_cloud_roles(ns)
    s = h.open_session(mode="cloud_gate", ns=ns)
    try:
        s.cloud_login("admin@hni23.vn", "Admin1234")
        s.select_date(2026, 12, 1)
        s.upload_smart_files([EDGE_DIR / "edge_legacy_ole2.xls", EDGE_DIR / "edge_corrupt_zip.xlsx"])
        s.close_batch_summary_modal()

        s.open_feature_group("bk")
        s.page.locator("#ddGroup-bk button:has-text('Khôi phục dữ liệu')").click()
        s.page.locator("#importJsonModal.open").wait_for(state="visible", timeout=10000)
        with s.page.expect_download(timeout=15000):
            s.page.locator("#importJsonInput").set_input_files(str(EDGE_DIR / "edge_xss_depositor_backup.json"))
            s.accept_dialog(timeout_ms=15000)
        s.accept_dialog(timeout_ms=15000)

        s.page.locator("#print-zone button:has-text('Thêm / sửa')").click()
        s.page.locator("#depositorManagerModal.open").wait_for(state="visible", timeout=8000)
        assert "window.__xssFired=1;//" not in s.page.locator("#depositorListBox").inner_html()
        s.page.locator("#depositorManagerModal button:has-text('Đóng')").first.click()
        s.assert_no_runtime_errors()
    finally:
        s.close()
        h.server.drop_ns(ns.ns)


def t4_13(h: HNI23Harness) -> None:
    # Month Backup & Portable Migration across fresh Context
    s1 = _setup_day(h, 1)
    try:
        s1.enter_sec1_cell(1, "erp", 0, "12345000")
        s1.enter_denom(1, 0, 0, 20)
        s1.open_feature_group("bk")
        dl_path, _ = s1.capture_download(lambda: s1.page.locator("#ddGroup-bk button:has-text('Sao lưu dự phòng')").click())
        s1.assert_no_runtime_errors()
    finally:
        s1.close()

    s2 = h.open_session(mode="offline")
    try:
        s2.open_feature_group("bk")
        s2.page.locator("#ddGroup-bk button:has-text('Khôi phục dữ liệu')").click()
        s2.page.locator("#importJsonModal.open").wait_for(state="visible", timeout=10000)
        with s2.page.expect_download(timeout=15000):
            s2.page.locator("#importJsonInput").set_input_files(str(dl_path))
            s2.accept_dialog(timeout_ms=15000)
        s2.accept_dialog(timeout_ms=15000)
        s2.select_date(2026, 12, 1)
        assert parse_money_vn(s2.read_sec1_cell(1, "erp", 0)) == 12345000
        assert s2.page.locator("input[data-fid='sd-1-0-0']").input_value() == "20"
        s2.assert_no_runtime_errors()
    finally:
        s2.close()


def t4_14(h: HNI23Harness) -> None:
    # Keyboard-Only Power User Workflow
    s = _setup_day(h, 1)
    try:
        s.upload_smart_files([BASELINE_DIR / "baseline_bccs2_20261201.xlsx", BASELINE_DIR / "baseline_card_20261201.xlsx"])
        s.close_batch_summary_modal()
        # Alt+H downloads HD 098
        dl_path, fname = s.capture_download(lambda: s.page.keyboard.press("Alt+h"))
        assert fname == "LAP_HD_098_01.12.2026.xlsx" and dl_path.exists()
        # Enter navigation & Ctrl+Z / Ctrl+Y
        s.enter_sec1_cell(1, "erp", 0, "1000000")
        s.enter_sec1_cell(1, "erp", 0, "2000000")
        s.page.locator("body").click(position={"x": 5, "y": 5})
        s.page.keyboard.press("Control+z")
        s.page.wait_for_timeout(80)
        assert parse_money_vn(s.read_sec1_cell(1, "erp", 0)) == 1000000
        s.page.keyboard.press("Control+y")
        s.page.wait_for_timeout(80)
        assert parse_money_vn(s.read_sec1_cell(1, "erp", 0)) == 2000000
        # Alt+ArrowRight -> Day 2, Alt+ArrowLeft -> Day 1
        s.page.keyboard.press("Alt+ArrowRight")
        assert "02/12/2026" in s.page.locator("#dayUploadBar").inner_text()
        s.page.keyboard.press("Alt+ArrowLeft")
        assert "01/12/2026" in s.page.locator("#dayUploadBar").inner_text()
        # Ctrl+K Search + Esc
        s.page.keyboard.press("Control+k")
        s.page.locator("#monthSearchModal.open").wait_for(state="visible", timeout=3000)
        s.page.locator("#monthSearchInput").fill("vnpay")
        s.page.wait_for_timeout(160)
        assert "10.000.000" in s.page.locator("#monthSearchResultsBox").inner_text()
        s.page.keyboard.press("Escape")
        assert not s.page.locator("#monthSearchModal.open").is_visible()
        s.assert_no_runtime_errors()
    finally:
        s.close()


def get_checks() -> list[CheckTuple]:
    return [
        ("T4-01", "F1,F2,F3,F4,F5,F6,F7,F8,F9,F10,F11,F12,F13,F14,F15,F16,F17,F18,F19,F20,F21,F22", "Full Store Day 1 End-to-End Closing (49.97M, HD 098, Handover, Form 1111, Month .xls, Lock)", t4_01),
        ("T4-02", "F17+F24", "Shared-Counter Kiosk Multi-Staff Shift (Staff A -> Staff B)", t4_02),
        ("T4-03", "F18+F19+F21+F24", "Pinned Personal Staff Shift + Print Auto-Sign-Out (image_2.png parity)", t4_03),
        ("T4-04", "F19+F20", "Weekend Rolling Debt & Saturday Merge (image.png parity)", t4_04),
        ("T4-05", "F11+F12+F15+F24", "Cross-Staff Card Claim Dispute & CK DV Handling", t4_05),
        ("T4-06", "F23+F24", "Offline Drop-Out & Late-Submission Recovery (#lateSubmitChip)", t4_06),
        ("T4-07", "F24+F10", "Manager Staff-Preview Sandbox vs Act-As-Staff Switch", t4_07),
        ("T4-08", "F20+F21", "Multi-Month Rollover & Old-Month Pruning", t4_08),
        ("T4-09", "F24+F21", "Region Admin User Lifecycle & 7-Day Cloud Backup Recovery", t4_09),
        ("T4-10", "F25", "PWA Installability, Service Worker Cache & Toroi Pricebook Launch", t4_10),
        ("T4-11", "F22+F23", "Responsive Viewport Sweep (1366x860, 768x1024, 375x812)", t4_11),
        ("T4-12", "F1+F2+F20+F23+F24", "Malicious / Corrupt Input & Security Audit", t4_12),
        ("T4-13", "F21", "Month Backup & Portable Migration Across Browser Contexts", t4_13),
        ("T4-14", "F14+F16+F18+F22", "Keyboard-Only Power User Workflow", t4_14),
    ]
